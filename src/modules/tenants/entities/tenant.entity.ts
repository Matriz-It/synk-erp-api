import { Column, Entity, Index, OneToMany } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import {
  BillingCycle,
  TenantSegment,
  TenantStatus,
} from '../../../core/enums/enums';
import type { PlanLimits } from '../../plans/entities/plan.entity';
import { User } from '../../users/entities/user.entity';

@Entity('tenants')
export class Tenant extends BaseEntity {
  @Column({ length: 100 })
  name: string;

  @Column({ type: 'varchar', unique: true, length: 18, nullable: true })
  document: string | null;

  @Column({ type: 'enum', enum: TenantSegment, nullable: true })
  segmento: TenantSegment | null;

  /** Código do plano (tabela `plans`). Empresas filhas usam o plano da principal. */
  @Column({
    type: 'varchar',
    length: 40,
    name: 'plan_code',
    default: 'gratuito',
  })
  planCode: string;

  @Column({
    type: 'enum',
    enum: BillingCycle,
    name: 'billing_cycle',
    default: BillingCycle.MENSAL,
  })
  billingCycle: BillingCycle;

  /** Preço negociado (por mês). Substitui o preço do plano quando preenchido. */
  @Column({
    type: 'decimal',
    precision: 12,
    scale: 2,
    name: 'custom_monthly_price',
    nullable: true,
    transformer: {
      to: (v: number | null) => v,
      from: (v: string | null) => (v === null ? null : parseFloat(v)),
    },
  })
  customMonthlyPrice: number | null;

  /** Limites negociados. Cada chave preenchida substitui a do plano. */
  @Column({ type: 'jsonb', name: 'custom_limits', nullable: true })
  customLimits: Partial<PlanLimits> | null;

  /** Isenta de cobrança (contas de teste, parceiros): nunca gera fatura nem bloqueia. */
  @Column({ type: 'boolean', name: 'billing_exempt', default: false })
  billingExempt: boolean;

  /**
   * Empresa principal da assinatura. Empresas criadas pelo seletor de empresa
   * ficam ligadas à principal: usam o plano, os limites e a cobrança dela.
   */
  @Index('IDX_tenants_parent')
  @Column({ type: 'uuid', name: 'parent_tenant_id', nullable: true })
  parentTenantId: string | null;

  @Column({ type: 'enum', enum: TenantStatus, default: TenantStatus.ACTIVE })
  status: TenantStatus;

  @Column({ type: 'timestamptz', name: 'trial_ends_at', nullable: true })
  trialEndsAt: Date | null;

  @OneToMany(() => User, (user) => user.tenant)
  users: User[];
}
