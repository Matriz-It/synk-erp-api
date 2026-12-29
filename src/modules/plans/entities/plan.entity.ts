import { Column, Entity } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

const money = {
  to: (v: number | null) => v,
  from: (v: string | null) => (v === null ? null : parseFloat(v)),
};

/** Limites de uso. `null` = ilimitado. */
export interface PlanLimits {
  ordersPerMonth: number | null;
  marketplaceStores: number | null;
  companies: number | null;
  subaccounts: number | null;
  mediaStorageMb: number | null;
  nfeStorageMb: number | null;
}

export const LIMIT_KEYS: (keyof PlanLimits)[] = [
  'ordersPerMonth',
  'marketplaceStores',
  'companies',
  'subaccounts',
  'mediaStorageMb',
  'nfeStorageMb',
];

/**
 * Plano de assinatura, editável pelo painel admin. Os preços são "por mês"
 * em cada ciclo; `null` = ciclo não oferecido naquele plano.
 */
@Entity('plans')
export class Plan extends BaseEntity {
  /** Identificador fixo (gratuito, avancado…). Não muda depois de criado. */
  @Column({ type: 'varchar', length: 40, unique: true })
  code: string;

  @Column({ type: 'varchar', length: 60 })
  name: string;

  @Column({ type: 'varchar', length: 160, default: '' })
  description: string;

  @Column({ type: 'int', name: 'sort_order', default: 0 })
  sortOrder: number;

  /** Aparece para contratação (landing e tela de plano). */
  @Column({ type: 'boolean', default: true })
  active: boolean;

  /** Selo "Mais popular". */
  @Column({ type: 'boolean', default: false })
  highlight: boolean;

  /** Sob orçamento: sem preço público, contratação pelo time comercial. */
  @Column({ type: 'boolean', name: 'is_custom', default: false })
  isCustom: boolean;

  @Column({
    type: 'decimal',
    precision: 12,
    scale: 2,
    name: 'price_monthly',
    nullable: true,
    transformer: money,
  })
  priceMonthly: number | null;

  @Column({
    type: 'decimal',
    precision: 12,
    scale: 2,
    name: 'price_semiannual',
    nullable: true,
    transformer: money,
  })
  priceSemiannual: number | null;

  @Column({
    type: 'decimal',
    precision: 12,
    scale: 2,
    name: 'price_annual',
    nullable: true,
    transformer: money,
  })
  priceAnnual: number | null;

  @Column({ type: 'jsonb', default: () => `'{}'` })
  limits: Partial<PlanLimits>;

  /** Itens extras exibidos na lista do plano (ex.: "Gerente de conta dedicado"). */
  @Column({ type: 'jsonb', default: () => `'[]'` })
  features: string[];
}
