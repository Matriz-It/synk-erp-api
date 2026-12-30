import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { DEFAULT_PLAN_CODE } from '../../core/constants/billing.constants';
import { BillingCycle, UserRole } from '../../core/enums/enums';
import { MarketplaceIntegration } from '../integrations/entities/marketplace-integration.entity';
import { Order } from '../orders/entities/order.entity';
import { Tenant } from '../tenants/entities/tenant.entity';
import { User } from '../users/entities/user.entity';
import { LIMIT_KEYS, Plan, type PlanLimits } from './entities/plan.entity';
import { DEFAULT_PLANS } from './plans.seed';

/** Limites que o sistema consegue medir e bloquear hoje. */
export type EnforcedLimit =
  | 'ordersPerMonth'
  | 'marketplaceStores'
  | 'companies'
  | 'subaccounts';

/** [singular, plural] de cada limite, para as mensagens de bloqueio. */
const LIMIT_LABEL: Record<EnforcedLimit, [string, string]> = {
  ordersPerMonth: ['pedido por mês', 'pedidos por mês'],
  marketplaceStores: ['loja de marketplace', 'lojas de marketplace'],
  companies: ['empresa (CNPJ)', 'empresas (CNPJ)'],
  subaccounts: ['subconta', 'subcontas'],
};

const CYCLE_PRICE_FIELD = {
  [BillingCycle.MENSAL]: 'priceMonthly',
  [BillingCycle.SEMESTRAL]: 'priceSemiannual',
  [BillingCycle.ANUAL]: 'priceAnnual',
} as const satisfies Record<BillingCycle, keyof Plan>;

export interface PlanView {
  code: string;
  name: string;
  description: string;
  sortOrder: number;
  active: boolean;
  highlight: boolean;
  isCustom: boolean;
  /** Preço por mês em cada ciclo; null = ciclo não oferecido. */
  prices: Record<BillingCycle, number | null>;
  limits: PlanLimits;
  features: string[];
}

export interface Usage {
  ordersPerMonth: number;
  marketplaceStores: number;
  companies: number;
  subaccounts: number;
}

export interface EffectivePlan {
  tenant: Tenant;
  /** Empresa dona da assinatura (a própria, ou a principal se for filha). */
  root: Tenant;
  /** Principal + filhas: tudo que divide o mesmo plano. */
  groupIds: string[];
  plan: Plan;
  limits: PlanLimits;
  cycle: BillingCycle;
  /** Preço efetivo por mês (negociado ou do plano). */
  monthlyPrice: number;
  /** Gera fatura: não é isenta e tem preço maior que zero. */
  billable: boolean;
}

@Injectable()
export class PlansService implements OnModuleInit {
  private readonly logger = new Logger(PlansService.name);

  constructor(
    @InjectRepository(Plan) private readonly planRepo: Repository<Plan>,
    @InjectRepository(Tenant) private readonly tenantRepo: Repository<Tenant>,
    @InjectRepository(User) private readonly userRepo: Repository<User>,
    @InjectRepository(Order) private readonly orderRepo: Repository<Order>,
    @InjectRepository(MarketplaceIntegration)
    private readonly integrationRepo: Repository<MarketplaceIntegration>,
  ) {}

  /**
   * Garante os planos iniciais num banco novo. Em produção a migration já os
   * cria; em desenvolvimento (synchronize) a tabela nasce vazia.
   */
  async onModuleInit(): Promise<void> {
    try {
      if ((await this.planRepo.count()) > 0) return;
      await this.planRepo.save(
        DEFAULT_PLANS.map((p) => this.planRepo.create(p)),
      );
      this.logger.log(`${DEFAULT_PLANS.length} planos iniciais criados.`);
    } catch (err) {
      this.logger.warn(
        `Não foi possível criar os planos iniciais: ${String(err)}`,
      );
    }
  }

  // ── Catálogo ─────────────────────────────────────────────────────────────

  listActive(): Promise<Plan[]> {
    return this.planRepo.find({
      where: { active: true },
      order: { sortOrder: 'ASC', createdAt: 'ASC' },
    });
  }

  listAll(): Promise<Plan[]> {
    return this.planRepo.find({
      order: { sortOrder: 'ASC', createdAt: 'ASC' },
    });
  }

  async getByCode(code: string): Promise<Plan> {
    const plan = await this.planRepo.findOneBy({ code });
    if (!plan) throw new NotFoundException('Plano não encontrado');
    return plan;
  }

  priceFor(plan: Plan, cycle: BillingCycle): number | null {
    return plan[CYCLE_PRICE_FIELD[cycle]];
  }

  offeredCycles(plan: Plan): BillingCycle[] {
    return Object.values(BillingCycle).filter(
      (c) => this.priceFor(plan, c) !== null,
    );
  }

  toView(plan: Plan): PlanView {
    return {
      code: plan.code,
      name: plan.name,
      description: plan.description,
      sortOrder: plan.sortOrder,
      active: plan.active,
      highlight: plan.highlight,
      isCustom: plan.isCustom,
      prices: {
        [BillingCycle.MENSAL]: plan.priceMonthly,
        [BillingCycle.SEMESTRAL]: plan.priceSemiannual,
        [BillingCycle.ANUAL]: plan.priceAnnual,
      },
      limits: this.fillLimits(plan.limits),
      features: plan.features ?? [],
    };
  }

  // ── Plano de uma empresa ─────────────────────────────────────────────────

  async effective(tenantId: string): Promise<EffectivePlan> {
    const tenant = await this.tenantRepo.findOneBy({ id: tenantId });
    if (!tenant) throw new NotFoundException('Empresa não encontrada');
    return this.effectiveFor(tenant);
  }

  /**
   * Empresas do grupo (principal + filhas), na ordem: principal primeiro.
   * Configurações de grupo (integrações, fiscal) ficam na principal.
   */
  async groupOf(tenantId: string): Promise<{
    rootId: string;
    companies: { id: string; name: string; document: string | null }[];
  }> {
    const tenant = await this.tenantRepo.findOneBy({ id: tenantId });
    if (!tenant) throw new NotFoundException('Empresa não encontrada');
    const rootId = tenant.parentTenantId ?? tenant.id;
    const rows = await this.tenantRepo.find({
      where: [{ id: rootId }, { parentTenantId: rootId }],
      select: { id: true, name: true, document: true, createdAt: true },
      order: { createdAt: 'ASC' },
    });
    const companies = rows
      .sort((a, b) => (a.id === rootId ? -1 : b.id === rootId ? 1 : 0))
      .map((t) => ({ id: t.id, name: t.name, document: t.document }));
    return { rootId, companies };
  }

  async effectiveFor(tenant: Tenant): Promise<EffectivePlan> {
    const root =
      (tenant.parentTenantId &&
        (await this.tenantRepo.findOneBy({ id: tenant.parentTenantId }))) ||
      tenant;

    const [plan, children] = await Promise.all([
      this.planFor(root.planCode),
      this.tenantRepo.find({
        where: { parentTenantId: root.id },
        select: { id: true },
      }),
    ]);

    const monthlyPrice = this.monthlyPriceFor(root, plan);
    return {
      tenant,
      root,
      groupIds: [root.id, ...children.map((c) => c.id)],
      plan,
      limits: this.fillLimits({ ...plan.limits, ...(root.customLimits ?? {}) }),
      cycle: root.billingCycle,
      monthlyPrice,
      billable: !root.billingExempt && monthlyPrice > 0,
    };
  }

  /** Preço por mês de uma empresa principal: negociado ou do plano no ciclo dela. */
  monthlyPriceFor(root: Tenant, plan: Plan): number {
    if (root.customMonthlyPrice !== null) return root.customMonthlyPrice;
    const inCycle = this.priceFor(plan, root.billingCycle);
    if (inCycle !== null) return inCycle;
    const firstOffered = this.offeredCycles(plan)[0];
    return firstOffered ? (this.priceFor(plan, firstOffered) ?? 0) : 0;
  }

  async usage(eff: EffectivePlan): Promise<Usage> {
    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);
    const tenantId = In(eff.groupIds);

    const [ordersPerMonth, marketplaceStores, subaccounts] = await Promise.all([
      this.orderRepo.count({
        where: { tenantId, createdAt: MoreThanOrEqual(monthStart) },
      }),
      this.integrationRepo.count({ where: { tenantId } }),
      this.userRepo.count({
        where: { tenantId, role: Not(UserRole.PROPRIETARIO) },
      }),
    ]);
    return {
      ordersPerMonth,
      marketplaceStores,
      companies: eff.groupIds.length,
      subaccounts,
    };
  }

  /**
   * Bloqueia a criação quando o grupo da empresa já está no limite do plano.
   * Mensagem pronta para a tela.
   */
  async assertWithinLimit(tenantId: string, key: EnforcedLimit): Promise<void> {
    const eff = await this.effective(tenantId);
    const limit = eff.limits[key];
    if (limit === null) return;
    const used = (await this.usage(eff))[key];
    if (used >= limit) {
      const [singular, plural] = LIMIT_LABEL[key];
      const what =
        limit === 0
          ? `não inclui ${plural}`
          : `permite até ${limit.toLocaleString('pt-BR')} ${limit === 1 ? singular : plural}`;
      throw new ForbiddenException(
        `Seu plano ${eff.plan.name} ${what}. Faça upgrade em Configurações → Plano.`,
      );
    }
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  fillLimits(partial: Partial<PlanLimits> | null | undefined): PlanLimits {
    return Object.fromEntries(
      LIMIT_KEYS.map((k) => [k, partial?.[k] ?? null]),
    ) as unknown as PlanLimits;
  }

  /** Plano pelo código, com recuo para o gratuito (ex.: plano apagado). */
  private async planFor(code: string): Promise<Plan> {
    const plan =
      (await this.planRepo.findOneBy({ code })) ??
      (await this.planRepo.findOneBy({ code: DEFAULT_PLAN_CODE }));
    if (plan) return plan;
    // Tabela vazia (migration não rodou): sem limites e sem cobrança.
    return this.planRepo.create({
      code,
      name: code,
      description: '',
      priceMonthly: 0,
      priceSemiannual: null,
      priceAnnual: null,
      limits: {},
      features: [],
    });
  }
}
