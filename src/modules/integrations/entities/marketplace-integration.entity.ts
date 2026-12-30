import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import {
  IntegrationStatus,
  MarketplaceProvider,
  NFeModalidadeFrete,
  OrderStatus,
} from '../../../core/enums/enums';
import { Tenant } from '../../tenants/entities/tenant.entity';

export type LabelModel =
  | 'etiqueta'
  | 'etiqueta_declaracao'
  | 'etiqueta_danfe'
  | 'etiqueta_danfe_declaracao';

/** Configuração de uma conta de loja. Fica num jsonb para evoluir sem migration. */
export interface IntegrationSettings {
  // ── Estoque e preço ──
  /** Envia o estoque do ERP para a loja */
  syncStock: boolean;
  /** Unidades retidas: a loja recebe (estoque − margem) */
  stockSafetyMargin: number;
  /** Envia o preço do ERP para a loja */
  syncPrices: boolean;
  /** Ajuste percentual sobre o preço do ERP (ex: 10 = +10%) */
  priceAdjustmentPercent: number;

  // ── Pedidos ──
  /** Importa os pedidos da loja para Vendas > Pedidos */
  importOrders: boolean;
  /** Status de pedido da loja que disparam a importação */
  importStatuses: string[];
  /** Conclui o pedido de venda no ERP automaticamente ao importar */
  closeOrder: boolean;
  /** Status do pedido no ERP ao entrar (null = padrão do sistema) */
  orderStatusOnImport: OrderStatus | null;
  /** Status do pedido no ERP depois de faturado */
  orderStatusOnInvoice: OrderStatus | null;
  /** Leva o valor do frete para o pedido de venda */
  considerShipping: boolean;
  /** Lança o frete como acréscimo no pedido */
  shippingAsSurcharge: boolean;
  /** Leva descontos e acréscimos da loja para o pedido de venda */
  considerDiscounts: boolean;
  /** Usuário registrado como vendedor dos pedidos importados */
  sellerUserId: string | null;

  // ── Financeiro ──
  /** Comissão cobrada pela loja (%), usada quando a loja não informa a tarifa */
  marketplaceCommissionPercent: number | null;
  /** Desconta tarifas e comissão do valor lançado em Contas a Receber */
  deductFeesFromFinance: boolean;

  // ── Nota fiscal ──
  /** Emite a NF-e automaticamente quando o pedido é importado */
  autoIssueNfe: boolean;
  /** Envia a NF-e (chave/XML) de volta para a loja */
  sendInvoiceToMarketplace: boolean;
  /** Modalidade de frete usada na NF-e */
  freightModality: NFeModalidadeFrete | null;

  // ── Expedição ──
  carrier: string | null;
  defaultVolumes: number | null;
  labelModel: LabelModel;
  /** Remetente impresso na declaração de conteúdo (vazio = dados da empresa) */
  contentDeclaration: {
    tradeName: string | null;
    cnpj: string | null;
    cep: string | null;
  };
}

export const DEFAULT_INTEGRATION_SETTINGS: IntegrationSettings = {
  syncStock: true,
  stockSafetyMargin: 0,
  syncPrices: false,
  priceAdjustmentPercent: 0,

  importOrders: true,
  importStatuses: [],
  closeOrder: true,
  orderStatusOnImport: null,
  orderStatusOnInvoice: null,
  considerShipping: true,
  shippingAsSurcharge: false,
  considerDiscounts: true,
  sellerUserId: null,

  marketplaceCommissionPercent: null,
  deductFeesFromFinance: false,

  autoIssueNfe: false,
  sendInvoiceToMarketplace: false,
  freightModality: null,

  carrier: null,
  defaultVolumes: null,
  labelModel: 'etiqueta_declaracao',
  contentDeclaration: { tradeName: null, cnpj: null, cep: null },
};

/**
 * Uma conta de loja conectada a uma empresa. Uma empresa pode ter várias
 * contas da mesma loja (ex: duas contas do Mercado Livre).
 *
 * As credenciais do app (client id/secret, partner key) são do Synk e ficam
 * em variáveis de ambiente. Por conta guardamos só os tokens do OAuth,
 * criptografados (SecretBox) e nunca devolvidos pela API (`select: false`).
 */
@Entity('marketplace_integrations')
@Index('IDX_marketplace_integrations_tenant', ['tenantId'])
/** Uma conta da loja (ex.: um vendedor do Mercado Livre) só pode estar ligada a uma conta do Synk. */
@Index('UQ_marketplace_integrations_shop', ['provider', 'externalShopId'], {
  unique: true,
  where: '"external_shop_id" IS NOT NULL',
})
export class MarketplaceIntegration extends BaseEntity {
  @Column({ type: 'uuid', name: 'tenant_id' })
  tenantId: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenant_id' })
  tenant: Tenant;

  @Column({
    type: 'enum',
    enum: MarketplaceProvider,
    enumName: 'marketplace_provider_enum',
  })
  provider: MarketplaceProvider;

  /** Nome da conta, definido pelo usuário (ex: "MAX PLUSS") */
  @Column({ type: 'varchar', length: 100, default: '' })
  description: string;

  /** Conta pausada não importa pedidos nem sincroniza */
  @Column({ type: 'boolean', default: true })
  active: boolean;

  @Column({
    type: 'enum',
    enum: IntegrationStatus,
    enumName: 'marketplace_integration_status_enum',
    default: IntegrationStatus.DISCONNECTED,
  })
  status: IntegrationStatus;

  @Column({ type: 'varchar', length: 150, name: 'shop_name', nullable: true })
  shopName: string | null;

  /** ID do vendedor/loja na plataforma ("Código da integração") */
  @Column({
    type: 'varchar',
    length: 100,
    name: 'external_shop_id',
    nullable: true,
  })
  externalShopId: string | null;

  @Column({ type: 'text', name: 'access_token', nullable: true, select: false })
  accessToken: string | null;

  @Column({
    type: 'text',
    name: 'refresh_token',
    nullable: true,
    select: false,
  })
  refreshToken: string | null;

  @Column({
    type: 'timestamptz',
    name: 'token_expires_at',
    nullable: true,
    select: false,
  })
  tokenExpiresAt: Date | null;

  /** Site próprio: URL base da API de integração da loja (ex.: https://…/api/v1/integration/v1) */
  @Column({ type: 'varchar', length: 500, name: 'api_url', nullable: true })
  apiUrl: string | null;

  /** Site próprio: segredo que a loja usa para assinar os webhooks (criptografado) */
  @Column({
    type: 'text',
    name: 'webhook_secret',
    nullable: true,
    select: false,
  })
  webhookSecret: string | null;

  @Column({ type: 'jsonb', default: () => `'{}'` })
  settings: Partial<IntegrationSettings>;

  /** Cursores da conferência periódica (maior `updatedAt` já visto no canal) */
  @Column({ type: 'jsonb', name: 'sync_state', default: () => `'{}'` })
  syncState: {
    ordersSince?: string;
    productsSince?: string;
    /** Primeira sincronização de produtos feita: pedidos e estoque passam a sincronizar */
    productsImportedAt?: string;
    /** De onde veio o saldo na primeira sincronização */
    stockSource?: 'store' | 'synk';
  };

  @Column({ type: 'timestamptz', name: 'connected_at', nullable: true })
  connectedAt: Date | null;

  @Column({ type: 'timestamptz', name: 'last_sync_at', nullable: true })
  lastSyncAt: Date | null;

  @Column({ type: 'text', name: 'last_error', nullable: true })
  lastError: string | null;
}
