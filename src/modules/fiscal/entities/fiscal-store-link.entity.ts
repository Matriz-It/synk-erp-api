import { Check, Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { MarketplaceIntegration } from '../../integrations/entities/marketplace-integration.entity';
import { Tenant } from '../../tenants/entities/tenant.entity';
import { FiscalAccount } from './fiscal-account.entity';

/**
 * Valor dos produtos na NF-e:
 * - nfe_total: valor pago pelo comprador (com descontos), igual ao total do pedido;
 * - listing: preço do anúncio, sem descontos;
 * - product: preço do cadastro do produto no Synk.
 */
export type ProductValueMode = 'nfe_total' | 'listing' | 'product';

/**
 * Loja associada a uma conta da nota fiscal: uma conta de integração, ou as
 * vendas feitas no próprio Synk por uma empresa ("Loja padrão").
 */
@Entity('fiscal_store_links')
@Check(
  'CHK_fiscal_store_links_target',
  '("integration_id" IS NULL) <> ("company_id" IS NULL)',
)
@Index('UQ_fiscal_store_links_integration', ['integrationId'], {
  unique: true,
  where: '"integration_id" IS NOT NULL',
})
@Index('UQ_fiscal_store_links_company', ['companyId'], {
  unique: true,
  where: '"company_id" IS NOT NULL',
})
export class FiscalStoreLink extends BaseEntity {
  @Column({ type: 'uuid', name: 'fiscal_account_id' })
  fiscalAccountId: string;

  @ManyToOne(() => FiscalAccount, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'fiscal_account_id',
    foreignKeyConstraintName: 'FK_fiscal_store_links_account',
  })
  fiscalAccount: FiscalAccount;

  @Column({ type: 'uuid', name: 'integration_id', nullable: true })
  integrationId: string | null;

  @ManyToOne(() => MarketplaceIntegration, {
    onDelete: 'CASCADE',
    nullable: true,
  })
  @JoinColumn({
    name: 'integration_id',
    foreignKeyConstraintName: 'FK_fiscal_store_links_integration',
  })
  integration: MarketplaceIntegration | null;

  @Column({ type: 'uuid', name: 'company_id', nullable: true })
  companyId: string | null;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({
    name: 'company_id',
    foreignKeyConstraintName: 'FK_fiscal_store_links_company',
  })
  company: Tenant | null;

  @Column({
    type: 'varchar',
    length: 20,
    name: 'product_value',
    default: 'nfe_total',
  })
  productValue: ProductValueMode;
}
