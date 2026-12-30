import {
  BadRequestException,
  Injectable,
  NotFoundException,
  NotImplementedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  MARKETPLACE_CATALOG,
  MarketplaceCatalogEntry,
} from '../../core/constants/marketplace.constants';
import { IntegrationStatus, MarketplaceProvider } from '../../core/enums/enums';
import { User } from '../users/entities/user.entity';
import { IntegrationSettingsDto } from './dto/integration-settings.dto';
import {
  CreateIntegrationDto,
  UpdateIntegrationDto,
} from './dto/save-integration.dto';
import { PlansService } from '../plans/plans.service';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { MlAuthService } from './mercado-livre/ml-auth.service';
import { MlSyncService } from './mercado-livre/ml-sync.service';
import { LojaPropriaService } from './loja-propria/loja-propria.service';
import {
  LojaPropriaSyncService,
  ProductImportSummary,
  StockSource,
} from './loja-propria/loja-propria-sync.service';
import { MarketplaceLink } from './entities/marketplace-link.entity';
import {
  DEFAULT_INTEGRATION_SETTINGS,
  IntegrationSettings,
  MarketplaceIntegration,
} from './entities/marketplace-integration.entity';

export interface IntegrationView {
  id: string;
  /** Empresa do grupo dona da loja */
  companyId: string;
  provider: MarketplaceProvider;
  description: string;
  active: boolean;
  status: IntegrationStatus;
  shopName: string | null;
  /** ID do vendedor/loja na plataforma ("Código da integração") */
  externalShopId: string | null;
  /** Site próprio: URL da API da loja */
  apiUrl: string | null;
  /** Produtos da loja vinculados a produtos do Synk */
  linkedProducts: number;
  /** Quando a primeira sincronização de produtos foi feita (null = ainda não) */
  productsSyncedAt: string | null;
  settings: IntegrationSettings;
  connectedAt: Date | null;
  lastSyncAt: Date | null;
  lastError: string | null;
  createdAt: Date;
}

const digitsOrNull = (v: string | null | undefined) =>
  v ? v.replace(/\D/g, '') || null : null;
const trimOrNull = (v: string | null | undefined) => v?.trim() || null;

@Injectable()
export class IntegrationsService {
  constructor(
    @InjectRepository(MarketplaceIntegration)
    private readonly repo: Repository<MarketplaceIntegration>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly plans: PlansService,
    private readonly mlAuth: MlAuthService,
    private readonly lojaPropria: LojaPropriaService,
    private readonly lojaPropriaSync: LojaPropriaSyncService,
    private readonly mlSync: MlSyncService,
    @InjectRepository(MarketplaceLink)
    private readonly links: Repository<MarketplaceLink>,
  ) {}

  /** Lojas suportadas e as contas de todas as empresas do grupo. */
  async list(tenantId: string) {
    const { companies } = await this.plans.groupOf(tenantId);
    const ids = companies.map((c) => c.id);
    const rows = await this.repo.find({
      where: { tenantId: In(ids) },
      order: { createdAt: 'ASC' },
    });
    const counts: { id: string; n: number }[] = await this.links
      .createQueryBuilder('l')
      .select('l.integration_id', 'id')
      .addSelect('COUNT(*)::int', 'n')
      .where('l.tenant_id IN (:...ids)', { ids })
      .andWhere(`l.kind IN ('product', 'listing')`)
      .groupBy('l.integration_id')
      .getRawMany();
    const linked = new Map(counts.map((c) => [c.id, c.n]));
    return {
      catalog: Object.values(MARKETPLACE_CATALOG),
      companies,
      accounts: rows.map((r) => this.toView(r, linked.get(r.id) ?? 0)),
    };
  }

  async create(
    tenantId: string,
    dto: CreateIntegrationDto,
  ): Promise<IntegrationView> {
    await this.plans.assertWithinLimit(tenantId, 'marketplaceStores');
    let companyId = tenantId;
    if (dto.companyId && dto.companyId !== tenantId) {
      const { companies } = await this.plans.groupOf(tenantId);
      if (!companies.some((c) => c.id === dto.companyId))
        throw new BadRequestException('Empresa não encontrada no seu grupo.');
      companyId = dto.companyId;
    }
    const settings = await this.mergeSettings(
      companyId,
      dto.provider,
      {},
      dto.settings,
    );
    const row = this.repo.create({
      tenantId: companyId,
      provider: dto.provider,
      description: dto.description.trim(),
      active: dto.active ?? true,
      settings,
    });
    return this.view(await this.repo.save(row));
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateIntegrationDto,
  ): Promise<IntegrationView> {
    const row = await this.findOwned(tenantId, id);
    if (dto.description !== undefined) row.description = dto.description.trim();
    if (dto.active !== undefined) row.active = dto.active;
    if (dto.settings) {
      row.settings = await this.mergeSettings(
        row.tenantId,
        row.provider,
        row.settings,
        dto.settings,
      );
    }
    return this.view(await this.repo.save(row));
  }

  async remove(tenantId: string, id: string): Promise<void> {
    const row = await this.findOwned(tenantId, id);
    if (
      row.provider === MarketplaceProvider.LOJA_PROPRIA &&
      row.status !== IntegrationStatus.DISCONNECTED
    ) {
      await this.lojaPropria.setStockManaged(row.id, false).catch(() => {});
    }
    await this.repo.remove(row);
  }

  /** Inicia a conexão da conta com a loja (OAuth): devolve a URL de login da loja. */
  async connect(
    tenantId: string,
    id: string,
    userId: string,
  ): Promise<{ authorizationUrl: string }> {
    const row = await this.findOwned(tenantId, id);
    if (row.provider === MarketplaceProvider.MERCADO_LIVRE) {
      return { authorizationUrl: this.mlAuth.authorizationUrl(row, userId) };
    }
    if (row.provider === MarketplaceProvider.LOJA_PROPRIA) {
      throw new BadRequestException(
        'Site próprio conecta com a URL da API e a chave de integração da loja.',
      );
    }
    throw new NotImplementedException(
      `A conexão com ${MARKETPLACE_CATALOG[row.provider].name} ainda não está disponível.`,
    );
  }

  /** Conclui o login no Mercado Livre (chamado pelo front ao voltar do ML). */
  async completeMercadoLivre(
    user: AuthUser,
    code: string,
    state: string,
  ): Promise<IntegrationView> {
    const { companies } = await this.plans.groupOf(user.tenantId);
    const row = await this.mlAuth.complete(
      companies.map((c) => c.id),
      user.id,
      code,
      state,
    );
    return this.view(row);
  }

  /** Conecta um site próprio pela URL da API e pela chave de integração da loja. */
  async connectStore(
    tenantId: string,
    id: string,
    apiUrl: string,
    apiKey: string,
  ): Promise<{
    account: IntegrationView;
    storeName: string;
    warning: string | null;
  }> {
    const row = await this.findOwned(tenantId, id);
    if (row.provider !== MarketplaceProvider.LOJA_PROPRIA) {
      throw new BadRequestException('Esta conta não é de site próprio.');
    }
    const result = await this.lojaPropria.connect(row, apiUrl, apiKey);
    return {
      account: await this.view(result.row),
      storeName: result.storeName,
      warning: result.warning,
    };
  }

  /** Primeira sincronização (ou nova conferência) de produtos/anúncios. */
  async syncProducts(
    tenantId: string,
    id: string,
    stockSource: StockSource,
  ): Promise<{ account: IntegrationView; summary: ProductImportSummary }> {
    const row = await this.findOwned(tenantId, id);
    let summary: ProductImportSummary;
    if (row.provider === MarketplaceProvider.LOJA_PROPRIA)
      summary = await this.lojaPropriaSync.importProducts(row, stockSource);
    else if (row.provider === MarketplaceProvider.MERCADO_LIVRE)
      summary = await this.mlSync.importListings(row, stockSource);
    else
      throw new BadRequestException(
        `A sincronização com ${MARKETPLACE_CATALOG[row.provider].name} ainda não está disponível.`,
      );
    return {
      account: await this.view(await this.findOwned(tenantId, id)),
      summary,
    };
  }

  /** Desconecta: apaga os tokens e mantém a configuração da conta. */
  async disconnect(tenantId: string, id: string): Promise<IntegrationView> {
    const row = await this.findOwned(tenantId, id);
    if (
      row.provider === MarketplaceProvider.LOJA_PROPRIA &&
      row.status !== IntegrationStatus.DISCONNECTED
    ) {
      // Devolve o controle do estoque ao painel da loja (melhor esforço)
      await this.lojaPropria.setStockManaged(row.id, false).catch(() => {});
    }
    Object.assign(row, {
      status: IntegrationStatus.DISCONNECTED,
      accessToken: null,
      refreshToken: null,
      tokenExpiresAt: null,
      webhookSecret: null,
      externalShopId: null,
      shopName: null,
      connectedAt: null,
      lastError: null,
    });
    return this.view(await this.repo.save(row));
  }

  // ── Internos ──────────────────────────────────────────────────

  private async findOwned(
    tenantId: string,
    id: string,
  ): Promise<MarketplaceIntegration> {
    // Qualquer empresa do grupo: as integrações são do grupo todo
    const { companies } = await this.plans.groupOf(tenantId);
    const row = await this.repo.findOneBy({
      id,
      tenantId: In(companies.map((c) => c.id)),
    });
    if (!row) throw new NotFoundException('Conta de integração não encontrada');
    return row;
  }

  private defaultsFor(provider: MarketplaceProvider): IntegrationSettings {
    return {
      ...DEFAULT_INTEGRATION_SETTINGS,
      importStatuses: [...MARKETPLACE_CATALOG[provider].defaultImportStatuses],
      contentDeclaration: {
        ...DEFAULT_INTEGRATION_SETTINGS.contentDeclaration,
      },
    };
  }

  /** Padrões da loja ← configuração salva ← alterações, já validadas. */
  private async mergeSettings(
    tenantId: string,
    provider: MarketplaceProvider,
    current: Partial<IntegrationSettings>,
    patch?: IntegrationSettingsDto,
  ): Promise<IntegrationSettings> {
    const base = { ...this.defaultsFor(provider), ...current };
    if (!patch) return base;

    const { contentDeclaration, ...flat } = patch;
    const defined = Object.fromEntries(
      Object.entries(flat).filter(([, v]) => v !== undefined),
    ) as Partial<IntegrationSettings>;
    const merged: IntegrationSettings = { ...base, ...defined };

    if (contentDeclaration) {
      const cd = { ...base.contentDeclaration };
      if (contentDeclaration.tradeName !== undefined)
        cd.tradeName = trimOrNull(contentDeclaration.tradeName);
      if (contentDeclaration.cnpj !== undefined)
        cd.cnpj = digitsOrNull(contentDeclaration.cnpj);
      if (contentDeclaration.cep !== undefined)
        cd.cep = digitsOrNull(contentDeclaration.cep);
      merged.contentDeclaration = cd;
    }
    if (patch.carrier !== undefined) merged.carrier = trimOrNull(patch.carrier);

    this.assertStatuses(MARKETPLACE_CATALOG[provider], merged.importStatuses);
    if (patch.sellerUserId)
      await this.assertSeller(tenantId, patch.sellerUserId);

    return merged;
  }

  private assertStatuses(catalog: MarketplaceCatalogEntry, statuses: string[]) {
    const allowed = new Set(catalog.orderStatuses.map((s) => s.value));
    const invalid = statuses.filter((s) => !allowed.has(s));
    if (invalid.length)
      throw new BadRequestException(
        `Status inválido(s) para ${catalog.name}: ${invalid.join(', ')}`,
      );
  }

  private async assertSeller(tenantId: string, userId: string) {
    const exists = await this.userRepo.existsBy({ id: userId, tenantId });
    if (!exists)
      throw new BadRequestException('Vendedor não encontrado nesta empresa');
  }

  /** Visão da conta com a contagem de produtos vinculados */
  private async view(row: MarketplaceIntegration): Promise<IntegrationView> {
    const linked = await this.links.countBy({
      integrationId: row.id,
      kind: In(['product', 'listing']),
    });
    return this.toView(row, linked);
  }

  private toView(
    row: MarketplaceIntegration,
    linkedProducts = 0,
  ): IntegrationView {
    const defaults = this.defaultsFor(row.provider);
    return {
      id: row.id,
      companyId: row.tenantId,
      provider: row.provider,
      description: row.description,
      active: row.active,
      status: row.status,
      shopName: row.shopName ?? null,
      externalShopId: row.externalShopId ?? null,
      apiUrl: row.apiUrl ?? null,
      linkedProducts,
      productsSyncedAt: row.syncState?.productsImportedAt ?? null,
      settings: {
        ...defaults,
        ...row.settings,
        contentDeclaration: {
          ...defaults.contentDeclaration,
          ...(row.settings?.contentDeclaration ?? {}),
        },
      },
      connectedAt: row.connectedAt ?? null,
      lastSyncAt: row.lastSyncAt ?? null,
      lastError: row.lastError ?? null,
      createdAt: row.createdAt,
    };
  }
}
