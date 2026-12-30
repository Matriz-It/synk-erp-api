import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes } from 'crypto';
import { DataSource, Not, Repository } from 'typeorm';
import { SecretBox } from '../../../common/crypto/secret-box';
import {
  IntegrationStatus,
  MarketplaceProvider,
} from '../../../core/enums/enums';
import { MarketplaceIntegration } from '../entities/marketplace-integration.entity';
import { ML_API_URL, ML_AUTH_URL, MlApiError, mlFetchJson } from './ml-http';

/** Dados guardados (criptografados) no `state` do OAuth. */
interface OAuthState {
  /** conta de integração */
  i: string;
  /** empresa */
  t: string;
  /** usuário que iniciou */
  u: string;
  /** PKCE code_verifier */
  v: string;
  /** expira em (ms) */
  e: number;
}

interface MlTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  scope: string;
  user_id: number;
  refresh_token: string;
}

interface MlUser {
  id: number;
  nickname: string;
  site_id: string;
}

const STATE_TTL_MS = 10 * 60 * 1000;
/** Renova o token quando faltar menos que isso para vencer */
const REFRESH_MARGIN_MS = 10 * 60 * 1000;

/** Mensagem gravada na conta quando o vendedor precisa autorizar de novo */
export const ML_REAUTH_MESSAGE =
  'O Mercado Livre não aceitou mais o acesso desta conta. Clique em Conectar para autorizar de novo.';

/**
 * Login (OAuth 2.0 + PKCE) e tokens das contas do Mercado Livre.
 *
 * Fluxo: `authorizationUrl` → vendedor entra no ML → ML devolve o navegador
 * para a API (`/integrations/mercado_livre/callback`) → a API repassa para o
 * front → o front, com a sessão do usuário, chama `complete`. Concluir pelo
 * front garante que o código só é usado por quem iniciou a conexão.
 *
 * O access token vale 6 h. O refresh token só pode ser usado uma vez: a
 * renovação trava a linha da conta para duas tarefas não renovarem juntas.
 */
@Injectable()
export class MlAuthService {
  private readonly logger = new Logger(MlAuthService.name);
  private readonly tokenBox: SecretBox;
  private readonly stateBox: SecretBox;

  constructor(
    private readonly config: ConfigService,
    @InjectRepository(MarketplaceIntegration)
    private readonly repo: Repository<MarketplaceIntegration>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {
    const secret = this.config.getOrThrow<string>('app.secret');
    this.tokenBox = new SecretBox(secret, 'marketplace-tokens');
    this.stateBox = new SecretBox(secret, 'marketplace-oauth-state');
  }

  // ── Conexão ─────────────────────────────────────────────────

  authorizationUrl(row: MarketplaceIntegration, userId: string): string {
    const { clientId, redirectUri } = this.app();
    const verifier = randomBytes(48).toString('base64url');
    const state: OAuthState = {
      i: row.id,
      t: row.tenantId,
      u: userId,
      v: verifier,
      e: Date.now() + STATE_TTL_MS,
    };
    const url = new URL(ML_AUTH_URL);
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      state: this.stateBox.seal(JSON.stringify(state)),
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    }).toString();
    return url.toString();
  }

  /** Troca o código pelos tokens e liga o vendedor à conta do Synk. */
  async complete(
    groupTenantIds: string[],
    userId: string,
    code: string,
    rawState: string,
  ): Promise<MarketplaceIntegration> {
    const state = this.readState(rawState);
    // A conta pode ser de qualquer empresa do grupo de quem está logado
    const tenantId = state.t;
    if (!groupTenantIds.includes(tenantId) || state.u !== userId) {
      throw new ForbiddenException(
        'Esta autorização foi iniciada por outro usuário ou outra empresa. Entre com a conta certa e conecte de novo.',
      );
    }
    const row = await this.repo.findOneBy({
      id: state.i,
      tenantId,
      provider: MarketplaceProvider.MERCADO_LIVRE,
    });
    if (!row) {
      throw new BadRequestException(
        'A conta de integração foi excluída antes de concluir a conexão.',
      );
    }

    const { clientId, clientSecret, redirectUri } = this.app();
    let tokens: MlTokenResponse;
    try {
      tokens = await this.tokenRequest({
        grant_type: 'authorization_code',
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
        code_verifier: state.v,
      });
    } catch (err) {
      this.logger.warn(`Troca de código ML falhou: ${String(err)}`);
      throw new BadRequestException(
        'O Mercado Livre recusou a autorização (código expirado ou já usado). Clique em Conectar e tente de novo.',
      );
    }

    const me = await mlFetchJson<MlUser>(`${ML_API_URL}/users/me`, {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    const sellerId = String(me.id);

    const other = await this.repo.findOne({
      where: {
        provider: MarketplaceProvider.MERCADO_LIVRE,
        externalShopId: sellerId,
        id: Not(row.id),
      },
    });
    if (other) {
      throw new ConflictException(
        other.tenantId === tenantId
          ? `A conta ${me.nickname} do Mercado Livre já está conectada em "${other.description}".`
          : `A conta ${me.nickname} do Mercado Livre já está conectada a outra empresa no Synk.`,
      );
    }

    Object.assign(row, {
      status: IntegrationStatus.CONNECTED,
      externalShopId: sellerId,
      shopName: me.nickname,
      connectedAt: new Date(),
      lastError: null,
    });
    this.applyTokens(row, tokens);
    return this.repo.save(row);
  }

  // ── Tokens ──────────────────────────────────────────────────

  /**
   * Access token válido da conta, renovando se estiver perto de vencer.
   * `force` renova mesmo dentro da validade (ex.: depois de um 401).
   */
  async accessToken(integrationId: string, force = false): Promise<string> {
    const current = await this.loadTokens(this.repo, integrationId);
    if (!force && current.token && !this.expiresSoon(current.expiresAt)) {
      return current.token;
    }
    return this.refresh(integrationId, force ? current.token : null);
  }

  private async refresh(
    integrationId: string,
    staleToken: string | null,
  ): Promise<string> {
    const token = await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(MarketplaceIntegration);
      // Trava a linha: quem chegar depois espera e reaproveita o token novo
      const row = await repo
        .createQueryBuilder('i')
        .setLock('pessimistic_write')
        .addSelect(['i.accessToken', 'i.refreshToken', 'i.tokenExpiresAt'])
        .where('i.id = :id', { id: integrationId })
        .getOne();
      if (!row || row.status === IntegrationStatus.DISCONNECTED) {
        throw new BadRequestException(
          'A conta do Mercado Livre não está conectada.',
        );
      }

      const current = row.accessToken
        ? this.tokenBox.open(row.accessToken)
        : null;
      const renewedMeanwhile = current && current !== staleToken;
      if (renewedMeanwhile && !this.expiresSoon(row.tokenExpiresAt)) {
        return current;
      }

      const refreshToken = row.refreshToken
        ? this.tokenBox.open(row.refreshToken)
        : null;
      if (!refreshToken) return this.markReauth(repo, row);

      const { clientId, clientSecret } = this.app();
      try {
        const tokens = await this.tokenRequest({
          grant_type: 'refresh_token',
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: refreshToken,
        });
        this.applyTokens(row, tokens);
        if (row.status === IntegrationStatus.ERROR) {
          row.status = IntegrationStatus.CONNECTED;
          row.lastError = null;
        }
        await repo.save(row);
        return tokens.access_token;
      } catch (err) {
        // invalid_grant = o vendedor revogou o acesso ou o refresh venceu.
        // Outros erros (ex.: invalid_client, chave do app errada no servidor)
        // não podem apagar os tokens: seriam todas as contas de uma vez.
        if (err instanceof MlApiError && err.code === 'invalid_grant') {
          return this.markReauth(repo, row);
        }
        if (err instanceof MlApiError && err.code === 'invalid_client') {
          this.logger.error(
            'ML recusou as credenciais do app (ML_CLIENT_ID / ML_CLIENT_SECRET)',
          );
          throw new ServiceUnavailableException(
            'Não foi possível falar com o Mercado Livre agora. Tente novamente em alguns minutos.',
          );
        }
        throw err;
      }
    });
    // null = precisa reconectar; o aviso foi gravado e a transação confirmada
    if (token === null) throw new BadRequestException(ML_REAUTH_MESSAGE);
    return token;
  }

  /** Marca a conta para reconectar (gravado na mesma transação, sem lançar erro). */
  private async markReauth(
    repo: Repository<MarketplaceIntegration>,
    row: MarketplaceIntegration,
  ): Promise<null> {
    row.status = IntegrationStatus.ERROR;
    row.lastError = ML_REAUTH_MESSAGE;
    row.accessToken = null;
    row.refreshToken = null;
    row.tokenExpiresAt = null;
    await repo.save(row);
    return null;
  }

  // ── Internos ────────────────────────────────────────────────

  /** Credenciais do app. Falha com mensagem clara se o servidor não tiver as variáveis. */
  app() {
    const ml = this.config.get<{
      clientId: string;
      clientSecret: string;
      redirectUri: string;
    }>('app.mercadoLivre');
    if (!ml?.clientId || !ml.clientSecret || !ml.redirectUri) {
      throw new ServiceUnavailableException(
        'A integração com o Mercado Livre ainda não foi configurada no servidor.',
      );
    }
    return ml;
  }

  private readState(raw: string): OAuthState {
    const json = this.stateBox.open(raw);
    const state = json ? (JSON.parse(json) as OAuthState) : null;
    if (!state || state.e < Date.now()) {
      throw new BadRequestException(
        'O link de autorização expirou. Clique em Conectar e tente de novo.',
      );
    }
    return state;
  }

  private tokenRequest(body: Record<string, string>) {
    return mlFetchJson<MlTokenResponse>(`${ML_API_URL}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body).toString(),
    });
  }

  private applyTokens(row: MarketplaceIntegration, t: MlTokenResponse) {
    row.accessToken = this.tokenBox.seal(t.access_token);
    row.refreshToken = this.tokenBox.seal(t.refresh_token);
    row.tokenExpiresAt = new Date(Date.now() + t.expires_in * 1000);
  }

  private async loadTokens(
    repo: Repository<MarketplaceIntegration>,
    id: string,
  ): Promise<{ token: string | null; expiresAt: Date | null }> {
    const row = await repo
      .createQueryBuilder('i')
      .addSelect(['i.accessToken', 'i.tokenExpiresAt'])
      .where('i.id = :id', { id })
      .getOne();
    return {
      token: row?.accessToken ? this.tokenBox.open(row.accessToken) : null,
      expiresAt: row?.tokenExpiresAt ?? null,
    };
  }

  private expiresSoon(expiresAt: Date | null): boolean {
    return !expiresAt || expiresAt.getTime() - Date.now() < REFRESH_MARGIN_MS;
  }
}
