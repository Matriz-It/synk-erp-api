import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { isIP } from 'net';
import { Not, QueryFailedError, Repository } from 'typeorm';
import { SecretBox } from '../../../common/crypto/secret-box';
import {
  IntegrationStatus,
  MarketplaceProvider,
} from '../../../core/enums/enums';
import { MarketplaceIntegration } from '../entities/marketplace-integration.entity';
import { MarketplaceNotification } from '../entities/marketplace-notification.entity';
import {
  StoreApi,
  StoreApiError,
  StoreInfo,
  WebhookTestResult,
  storeRequest,
} from './loja-propria-http';

export const STORE_REAUTH_MESSAGE =
  'A chave de integração foi revogada ou é inválida. Gere uma nova no painel do site e conecte de novo.';

/** Diferença máxima aceita entre o horário do webhook e o nosso */
const WEBHOOK_TOLERANCE_S = 300;

export interface StoreConnectResult {
  row: MarketplaceIntegration;
  storeName: string;
  /** Conectou, mas algo pede atenção (ex.: webhook não entregue) */
  warning: string | null;
}

export interface StoreWebhookHeaders {
  event?: string;
  delivery?: string;
  timestamp?: string;
  signature?: string;
}

@Injectable()
export class LojaPropriaService {
  private readonly logger = new Logger(LojaPropriaService.name);
  private readonly keyBox: SecretBox;
  private readonly webhookBox: SecretBox;
  private readonly isProd: boolean;

  constructor(
    private readonly config: ConfigService,
    @InjectRepository(MarketplaceIntegration)
    private readonly repo: Repository<MarketplaceIntegration>,
    @InjectRepository(MarketplaceNotification)
    private readonly notifications: Repository<MarketplaceNotification>,
  ) {
    const secret = this.config.getOrThrow<string>('app.secret');
    this.keyBox = new SecretBox(secret, 'store-api-key');
    this.webhookBox = new SecretBox(secret, 'store-webhook-secret');
    this.isProd = this.config.get<string>('app.nodeEnv') === 'production';
  }

  // ── Conexão ─────────────────────────────────────────────────

  /**
   * Confere a URL e a chave na loja (`GET /store`), guarda a conexão e
   * cadastra o webhook do Synk na loja, com um segredo novo.
   */
  async connect(
    row: MarketplaceIntegration,
    rawUrl: string,
    rawKey: string,
  ): Promise<StoreConnectResult> {
    const apiUrl = this.normalizeApiUrl(rawUrl);
    const apiKey = rawKey.trim();

    let store: StoreInfo;
    try {
      store = await storeRequest<StoreInfo>(apiUrl, apiKey, 'GET', '/store');
    } catch (err) {
      throw new BadRequestException(this.describe(err));
    }
    if (typeof store?.name !== 'string' || store.apiVersion !== '1') {
      throw new BadRequestException(
        'A URL respondeu, mas não é a API de integração v1 da loja.',
      );
    }

    const shopId = new URL(apiUrl).host;
    await this.assertNotLinkedElsewhere(row.id, shopId);

    const webhookSecret = randomBytes(32).toString('base64url');
    Object.assign(row, {
      status: IntegrationStatus.CONNECTED,
      apiUrl,
      accessToken: this.keyBox.seal(apiKey),
      webhookSecret: this.webhookBox.seal(webhookSecret),
      refreshToken: null,
      tokenExpiresAt: null,
      externalShopId: shopId,
      shopName: store.name.slice(0, 150),
      connectedAt: new Date(),
      lastError: null,
    });
    try {
      // Salva antes de cadastrar o webhook: o ping de teste já chega
      // assinado com o segredo novo.
      await this.repo.save(row);
    } catch (err) {
      const code =
        err instanceof QueryFailedError
          ? (err.driverError as { code?: string }).code
          : undefined;
      if (code === '23505')
        throw new BadRequestException(
          'Esta loja já está conectada a outra conta do Synk.',
        );
      throw err;
    }

    const warning = await this.registerWebhook(
      row,
      apiUrl,
      apiKey,
      webhookSecret,
    );
    if (warning) {
      row.lastError = warning;
      await this.repo.update(row.id, { lastError: warning });
    }
    return { row, storeName: store.name, warning };
  }

  /** Cadastra o webhook e manda um ping. Devolve um aviso se algo falhar. */
  private async registerWebhook(
    row: MarketplaceIntegration,
    apiUrl: string,
    apiKey: string,
    secret: string,
  ): Promise<string | null> {
    const base = this.config.getOrThrow<string>('app.url');
    if (!base.startsWith('https://')) {
      return 'Conectada sem avisos automáticos: a API do Synk não tem um endereço https público (APP_URL).';
    }
    const url = `${base}/integrations/loja_propria/webhooks/${row.id}`;
    try {
      await storeRequest(apiUrl, apiKey, 'PUT', '/webhook', { url, secret });
      const test = await storeRequest<WebhookTestResult>(
        apiUrl,
        apiKey,
        'POST',
        '/webhook/test',
      );
      if (!test.delivered) {
        const why = test.statusCode
          ? `resposta ${test.statusCode}`
          : (test.error ?? 'sem resposta');
        return `A loja não conseguiu entregar o aviso de teste ao Synk (${why}). Confira o APP_URL da API.`;
      }
      return null;
    } catch (err) {
      return `Conectada, mas o cadastro dos avisos automáticos falhou: ${this.describe(err)}`;
    }
  }

  // ── Chamadas à loja conectada ───────────────────────────────

  /**
   * Cliente autenticado da loja. Uma resposta 401 marca a conta com erro
   * ("reconectar"), porque a chave foi revogada.
   */
  async api(integrationId: string): Promise<StoreApi> {
    const row = await this.repo.findOne({
      where: { id: integrationId, provider: MarketplaceProvider.LOJA_PROPRIA },
      select: { id: true, status: true, apiUrl: true, accessToken: true },
    });
    const key = row?.accessToken ? this.keyBox.open(row.accessToken) : null;
    if (!row?.apiUrl || !key || row.status === IntegrationStatus.DISCONNECTED)
      throw new BadRequestException('Conecte a loja antes de sincronizar.');
    const apiUrl = row.apiUrl;

    return async <T>(
      method: 'GET' | 'POST' | 'PUT' | 'PATCH',
      path: string,
      body?: unknown,
      headers?: Record<string, string>,
    ): Promise<T> => {
      try {
        return await storeRequest<T>(apiUrl, key, method, path, body, headers);
      } catch (err) {
        if (err instanceof StoreApiError && err.status === 401) {
          await this.repo.update(integrationId, {
            status: IntegrationStatus.ERROR,
            lastError: STORE_REAUTH_MESSAGE,
          });
        }
        throw err;
      }
    };
  }

  /** Liga/desliga na loja o aviso "Estoque gerenciado pelo Synk". */
  async setStockManaged(integrationId: string, value: boolean): Promise<void> {
    const call = await this.api(integrationId);
    await call('PUT', '/settings', { stockManagedExternally: value });
  }

  /** Mensagem legível de um erro da loja */
  errorMessage(err: unknown): string {
    return this.describe(err);
  }

  // ── Webhooks recebidos ──────────────────────────────────────

  /** Confere a assinatura e guarda o aviso na fila (`marketplace_notifications`). */
  async receive(
    integrationId: string,
    headers: StoreWebhookHeaders,
    rawBody: Buffer | undefined,
  ): Promise<void> {
    const row = await this.repo.findOne({
      where: { id: integrationId, provider: MarketplaceProvider.LOJA_PROPRIA },
      select: {
        id: true,
        tenantId: true,
        externalShopId: true,
        webhookSecret: true,
      },
    });
    const secret = row?.webhookSecret
      ? this.webhookBox.open(row.webhookSecret)
      : null;
    if (!row || !secret) throw new NotFoundException();
    if (!rawBody || !this.validSignature(secret, rawBody, headers)) {
      throw new UnauthorizedException('Assinatura inválida');
    }

    let body: { id?: string; event?: string; data?: Record<string, unknown> };
    try {
      body = JSON.parse(rawBody.toString('utf8')) as typeof body;
    } catch {
      throw new BadRequestException('Corpo inválido');
    }
    const event = String(headers.event ?? body.event ?? '').slice(0, 60);
    const deliveryId = String(headers.delivery ?? body.id ?? '').slice(0, 100);
    if (!event || !deliveryId)
      throw new BadRequestException('Aviso incompleto');
    if (event === 'ping') return;

    const data = body.data ?? {};
    const resource =
      typeof data.sku === 'string' && !event.startsWith('order.')
        ? `/products/${data.sku}`
        : typeof data.id === 'string'
          ? `/orders/${data.id}`
          : '/';

    await this.notifications
      .createQueryBuilder()
      .insert()
      .values(
        this.notifications.create({
          provider: MarketplaceProvider.LOJA_PROPRIA,
          externalId: deliveryId,
          topic: event,
          resource: resource.slice(0, 255),
          externalUserId: row.externalShopId ?? '',
          integrationId: row.id,
          payload: body,
        }),
      )
      .orIgnore()
      .execute();
  }

  private validSignature(
    secret: string,
    rawBody: Buffer,
    { timestamp, signature }: StoreWebhookHeaders,
  ): boolean {
    if (!timestamp || !/^\d+$/.test(timestamp)) return false;
    if (!signature?.startsWith('sha256=')) return false;
    if (Math.abs(Date.now() / 1000 - Number(timestamp)) > WEBHOOK_TOLERANCE_S)
      return false;
    const expected = createHmac('sha256', secret)
      .update(`${timestamp}.`)
      .update(rawBody)
      .digest();
    const received = Buffer.from(signature.slice('sha256='.length), 'hex');
    return (
      received.length === expected.length && timingSafeEqual(received, expected)
    );
  }

  // ── Internos ────────────────────────────────────────────────

  /**
   * Aceita a URL base com ou sem `/store` no fim. Em produção exige https e
   * recusa endereços internos (a URL é chamada pelo servidor do Synk).
   */
  private normalizeApiUrl(raw: string): string {
    let u: URL;
    try {
      u = new URL(raw.trim());
    } catch {
      throw new BadRequestException('URL da API inválida.');
    }
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const local =
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      isPrivateIp(host);
    if (this.isProd) {
      if (u.protocol !== 'https:')
        throw new BadRequestException(
          'A URL da API precisa começar com https://',
        );
      if (local)
        throw new BadRequestException('Use o endereço público da API da loja.');
    } else if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      throw new BadRequestException('URL da API inválida.');
    }
    if (u.username || u.password)
      throw new BadRequestException('Não coloque usuário e senha na URL.');
    const path = u.pathname.replace(/\/+$/, '').replace(/\/store$/, '');
    return `${u.origin}${path}`;
  }

  private async assertNotLinkedElsewhere(id: string, shopId: string) {
    const taken = await this.repo.existsBy({
      provider: MarketplaceProvider.LOJA_PROPRIA,
      externalShopId: shopId,
      id: Not(id),
    });
    if (taken)
      throw new BadRequestException(
        'Esta loja já está conectada a outra conta do Synk.',
      );
  }

  /** Mensagem para o usuário a partir de um erro da loja. */
  private describe(err: unknown): string {
    if (!(err instanceof StoreApiError)) {
      this.logger.error(err);
      return 'Erro inesperado ao falar com a loja.';
    }
    if (err.status === 401)
      return 'Chave de integração inválida ou revogada. Gere uma nova no painel da loja.';
    if (err.status === 404 && err.code.startsWith('HTTP_'))
      return 'A URL não aponta para a API de integração da loja. Ela costuma terminar em /integration/v1.';
    if (err.status === 429)
      return 'A loja recusou por excesso de requisições. Tente de novo em 1 minuto.';
    return err.message;
  }
}

function isPrivateIp(host: string): boolean {
  const v = isIP(host);
  if (v === 4) {
    const [a, b] = host.split('.').map(Number);
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (v === 6) {
    return (
      host === '::1' ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80') ||
      host.startsWith('::ffff:')
    );
  }
  return false;
}
