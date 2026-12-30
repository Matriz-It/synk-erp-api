import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Tenant } from '../../tenants/entities/tenant.entity';
import { MarketplaceIntegration } from './marketplace-integration.entity';

export type MarketplaceLinkKind = 'product' | 'order';

const decimalOrNull = {
  to: (v: number | null) => v,
  from: (v: string | null) => (v === null ? null : parseFloat(v)),
};

/**
 * Vínculo entre um registro do canal de venda (produto pelo SKU, pedido pelo
 * id) e o registro do Synk. Guarda também o último estoque e preço enviados,
 * para o envio só acontecer quando o valor do Synk mudar.
 */
@Entity('marketplace_links')
@Index(
  'UQ_marketplace_links_external',
  ['integrationId', 'kind', 'externalKey'],
  {
    unique: true,
  },
)
@Index('IDX_marketplace_links_internal', ['kind', 'internalId'])
export class MarketplaceLink extends BaseEntity {
  @Column({ type: 'uuid', name: 'tenant_id' })
  tenantId: string;

  @Column({ type: 'uuid', name: 'integration_id' })
  integrationId: string;

  @ManyToOne(() => MarketplaceIntegration, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'integration_id',
    foreignKeyConstraintName: 'FK_marketplace_links_integration',
  })
  integration: MarketplaceIntegration;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'tenant_id',
    foreignKeyConstraintName: 'FK_marketplace_links_tenant',
  })
  tenant: Tenant;

  @Column({ type: 'varchar', length: 20 })
  kind: MarketplaceLinkKind;

  /** Identificador no canal, como veio (SKU do produto, id do pedido) */
  @Column({ type: 'varchar', length: 100, name: 'external_id' })
  externalId: string;

  /** `externalId` em minúsculas: o SKU da loja não diferencia maiúsculas */
  @Column({ type: 'varchar', length: 100, name: 'external_key' })
  externalKey: string;

  /** Outro identificador útil do canal (ex.: id do produto, número do pedido) */
  @Column({
    type: 'varchar',
    length: 100,
    name: 'external_ref',
    nullable: true,
  })
  externalRef: string | null;

  /** Produto ou pedido do Synk */
  @Column({ type: 'uuid', name: 'internal_id' })
  internalId: string;

  @Column({ type: 'int', name: 'last_sent_qty', nullable: true })
  lastSentQty: number | null;

  @Column({
    type: 'decimal',
    precision: 12,
    scale: 2,
    name: 'last_sent_price',
    nullable: true,
    transformer: decimalOrNull,
  })
  lastSentPrice: number | null;

  @Column({ type: 'timestamptz', name: 'last_synced_at', nullable: true })
  lastSyncedAt: Date | null;

  @Column({ type: 'text', name: 'last_error', nullable: true })
  lastError: string | null;
}
