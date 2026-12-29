import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import {
  BLOQUEIO_APOS_ATRASO_DIAS,
  CYCLE_MONTHS,
  DEFAULT_PLAN_CODE,
} from '../../core/constants/billing.constants';
import {
  BillingCycle,
  FaturaStatus,
  TenantStatus,
  UserRole,
  UserStatus,
} from '../../core/enums/enums';
import { Fatura } from '../faturas/entities/fatura.entity';
import { FaturasService } from '../faturas/faturas.service';
import { MarcarPagoDto } from '../faturas/dto/marcar-pago.dto';
import { CreatePlanDto, UpdatePlanDto } from '../plans/dto/plan.dto';
import { UpdateTenantBillingDto } from '../plans/dto/tenant-billing.dto';
import {
  LIMIT_KEYS,
  Plan,
  type PlanLimits,
} from '../plans/entities/plan.entity';
import { PlansService } from '../plans/plans.service';
import { Tenant } from '../tenants/entities/tenant.entity';
import { UserTenant } from '../tenants/entities/user-tenant.entity';
import { User } from '../users/entities/user.entity';
import {
  PLATFORM_ADMIN_SCOPE,
  isAdminConfigured,
  safeEqual,
  type PlatformAdminConfig,
} from './admin-session';
import {
  TENANT_BILLING_STATES,
  type AdminFaturasQueryDto,
  type AdminTenantsQueryDto,
  type AdminUsersQueryDto,
  type TenantBillingState,
} from './dto/admin-list-query.dto';
import type { AdminLoginDto } from './dto/admin-login.dto';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_PAGE_SIZE = 25;
const CHART_MONTHS = 6;

/** Estados que contam como assinatura paga (entram no MRR). */
const PAYING_STATES: TenantBillingState[] = ['em_dia', 'vencida'];

export interface TenantSnapshot {
  id: string;
  name: string;
  document: string | null;
  segmento: string | null;
  planCode: string;
  planName: string;
  billingCycle: BillingCycle;
  /** Preço efetivo por mês (0 nas filhas: a cobrança é na principal). */
  planPrice: number;
  negotiatedPrice: boolean;
  billingExempt: boolean;
  /** Empresa principal, quando esta é uma filha. */
  parent: { id: string; name: string } | null;
  /** Empresas incluídas no plano desta (só na principal) */
  children: { id: string; name: string }[];
  status: TenantStatus;
  state: TenantBillingState;
  trialEndsAt: string | null;
  createdAt: string;
  users: number;
  owner: { name: string; email: string } | null;
  pendingAmount: number;
  /** Vencimento da fatura pendente mais antiga. */
  oldestDue: string | null;
  overdueDays: number;
  lastPaymentAt: string | null;
  lastPaymentValue: number | null;
}

@Injectable()
export class AdminService {
  constructor(
    @InjectRepository(Tenant) private readonly tenantRepo: Repository<Tenant>,
    @InjectRepository(User) private readonly userRepo: Repository<User>,
    @InjectRepository(Fatura) private readonly faturaRepo: Repository<Fatura>,
    @InjectRepository(UserTenant)
    private readonly membershipRepo: Repository<UserTenant>,
    @InjectRepository(Plan) private readonly planRepo: Repository<Plan>,
    private readonly faturas: FaturasService,
    private readonly plans: PlansService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  // ── Login ────────────────────────────────────────────────────────────────

  async login(dto: AdminLoginDto) {
    const cfg =
      this.config.getOrThrow<PlatformAdminConfig>('app.platformAdmin');
    if (!isAdminConfigured(cfg)) {
      throw new ServiceUnavailableException(
        'Painel admin não configurado no servidor.',
      );
    }

    // As duas comparações rodam sempre, para não vazar qual campo errou pelo tempo.
    const emailOk = safeEqual(
      dto.email.trim().toLowerCase(),
      cfg.email.trim().toLowerCase(),
    );
    const passwordOk = safeEqual(dto.password, cfg.password);
    if (!emailOk || !passwordOk) {
      throw new UnauthorizedException('E-mail ou senha inválidos.');
    }

    const expiresIn = Math.max(1, cfg.sessionHours) * 3600;
    const token = await this.jwt.signAsync(
      { sub: 'platform-admin', scope: PLATFORM_ADMIN_SCOPE },
      { secret: cfg.jwtSecret, expiresIn },
    );
    return {
      token,
      expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    };
  }

  // ── Visão geral ──────────────────────────────────────────────────────────

  async overview() {
    const today = this.today();
    const monthStart = `${today.slice(0, 7)}-01`;
    const prevMonthStart = this.shiftMonth(monthStart, -1);
    const chartStart = this.shiftMonth(monthStart, -(CHART_MONTHS - 1));

    const [
      { snapshots, pending, plans },
      usersTotal,
      usersActive,
      revenueRows,
      signupRows,
      recentPayments,
    ] = await Promise.all([
      this.tenantSnapshots(),
      this.userRepo.count(),
      this.userRepo.count({ where: { status: UserStatus.ACTIVE } }),
      this.faturaRepo
        .createQueryBuilder('f')
        .select('substring(f.pago_em, 1, 7)', 'month')
        .addSelect('COALESCE(SUM(COALESCE(f.valor_pago, f.valor)), 0)', 'total')
        .addSelect('COUNT(*)::int', 'count')
        .where('f.status = :st', { st: FaturaStatus.PAGO })
        .andWhere('f.pago_em >= :from', { from: chartStart })
        .groupBy('month')
        .getRawMany<{ month: string; total: string; count: number }>(),
      this.tenantRepo
        .createQueryBuilder('t')
        .select(`to_char(t.created_at, 'YYYY-MM')`, 'month')
        .addSelect('COUNT(*)::int', 'count')
        .where('t.created_at >= :from', { from: chartStart })
        .groupBy('month')
        .getRawMany<{ month: string; count: number }>(),
      this.faturaRepo.find({
        where: { status: FaturaStatus.PAGO },
        relations: { tenant: true },
        order: { pagoEm: 'DESC', updatedAt: 'DESC' },
        take: 8,
      }),
    ]);

    const byState = Object.fromEntries(
      TENANT_BILLING_STATES.map((s) => [
        s,
        snapshots.filter((t) => t.state === s).length,
      ]),
    ) as Record<TenantBillingState, number>;

    // Só empresas principais: as filhas estão incluídas no plano da principal.
    const roots = snapshots.filter((t) => !t.parent && t.state !== 'inativa');
    const paying = roots.filter((t) => PAYING_STATES.includes(t.state));
    const byPlan = plans.map((p) => {
      const ofPlan = paying.filter((t) => t.planCode === p.code);
      return {
        plan: p.code,
        name: p.name,
        active: p.active,
        tenants: roots.filter((t) => t.planCode === p.code).length,
        paying: ofPlan.length,
        revenue: this.round(ofPlan.reduce((acc, t) => acc + t.planPrice, 0)),
      };
    });

    const sum = (list: Fatura[]) =>
      this.round(list.reduce((acc, f) => acc + f.valor, 0));
    const overdue = pending.filter((f) => f.vencimento < today);
    const upcoming = pending.filter((f) => f.vencimento >= today);

    const revenueByMonth = new Map(revenueRows.map((r) => [r.month, r]));
    const signupsByMonth = new Map(signupRows.map((r) => [r.month, r.count]));
    const months = Array.from({ length: CHART_MONTHS }, (_, i) =>
      this.shiftMonth(chartStart, i).slice(0, 7),
    );
    const monthly = months.map((month) => ({
      month,
      revenue: this.round(Number(revenueByMonth.get(month)?.total ?? 0)),
      payments: revenueByMonth.get(month)?.count ?? 0,
      signups: signupsByMonth.get(month) ?? 0,
    }));

    const currentMonth = monthStart.slice(0, 7);
    const previousMonth = prevMonthStart.slice(0, 7);

    return {
      generatedAt: new Date().toISOString(),
      tenants: { total: snapshots.length, byState },
      users: { total: usersTotal, active: usersActive },
      mrr: this.round(paying.reduce((acc, t) => acc + t.planPrice, 0)),
      /** Quanto entraria por mês se todos os trials virassem assinatura. */
      trialPotential: this.round(
        roots
          .filter((t) => t.state === 'trial')
          .reduce((acc, t) => acc + t.planPrice, 0),
      ),
      revenue: {
        currentMonth:
          monthly.find((m) => m.month === currentMonth)?.revenue ?? 0,
        previousMonth:
          monthly.find((m) => m.month === previousMonth)?.revenue ?? 0,
      },
      receivables: {
        upcoming: { count: upcoming.length, amount: sum(upcoming) },
        overdue: { count: overdue.length, amount: sum(overdue) },
      },
      byPlan,
      monthly,
      recentPayments: recentPayments.map((f) => ({
        id: f.id,
        numero: f.numero,
        tenant: { id: f.tenantId, name: f.tenant?.name ?? '—' },
        pagoEm: f.pagoEm,
        valor: f.valorPago ?? f.valor,
        viaMercadoPago: !!f.mpPaymentId,
      })),
      attention: snapshots
        .filter((t) => t.state === 'vencida' || t.state === 'bloqueada')
        .sort((a, b) => b.overdueDays - a.overdueDays)
        .slice(0, 8),
      recentTenants: snapshots.slice(0, 6),
    };
  }

  // ── Empresas ─────────────────────────────────────────────────────────────

  async listTenants(query: AdminTenantsQueryDto) {
    const { snapshots } = await this.tenantSnapshots();
    const q = query.q?.trim().toLowerCase();
    const matching = q
      ? snapshots.filter((t) =>
          [t.name, t.document, t.owner?.name, t.owner?.email].some((v) =>
            v?.toLowerCase().includes(q),
          ),
        )
      : snapshots;

    const counts = Object.fromEntries(
      TENANT_BILLING_STATES.map((s) => [
        s,
        matching.filter((t) => t.state === s).length,
      ]),
    ) as Record<TenantBillingState, number>;

    const filtered = query.state
      ? matching.filter((t) => t.state === query.state)
      : matching;
    const { page, pageSize, skip } = this.paging(query);

    return {
      items: filtered.slice(skip, skip + pageSize),
      total: filtered.length,
      page,
      pageSize,
      counts: { all: matching.length, ...counts },
    };
  }

  // ── Usuários ─────────────────────────────────────────────────────────────

  async listUsers(query: AdminUsersQueryDto) {
    const { page, pageSize, skip } = this.paging(query);
    const qb = this.userRepo
      .createQueryBuilder('u')
      .leftJoinAndSelect('u.tenant', 't')
      .orderBy('u.createdAt', 'DESC')
      .skip(skip)
      .take(pageSize);

    const q = query.q?.trim();
    if (q) {
      qb.where('(u.name ILIKE :q OR u.email ILIKE :q OR t.name ILIKE :q)', {
        q: `%${this.escapeLike(q)}%`,
      });
    }

    const [users, total] = await qb.getManyAndCount();

    const extra = users.length
      ? await this.membershipRepo
          .createQueryBuilder('m')
          .select('m.user_id', 'userId')
          .addSelect('COUNT(*)::int', 'count')
          .where('m.user_id IN (:...ids)', { ids: users.map((u) => u.id) })
          .groupBy('m.user_id')
          .getRawMany<{ userId: string; count: number }>()
      : [];
    const extraByUser = new Map(extra.map((e) => [e.userId, e.count]));

    return {
      // Mapeamento explícito: senha e refresh token nunca saem daqui.
      items: users.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        status: u.status,
        createdAt: u.createdAt.toISOString(),
        tenant: u.tenant ? { id: u.tenant.id, name: u.tenant.name } : null,
        extraCompanies: extraByUser.get(u.id) ?? 0,
      })),
      total,
      page,
      pageSize,
    };
  }

  // ── Faturas ──────────────────────────────────────────────────────────────

  async listFaturas(query: AdminFaturasQueryDto) {
    const today = this.today();
    const { page, pageSize, skip } = this.paging(query);
    const q = query.q?.trim();

    const base = () => {
      const qb = this.faturaRepo
        .createQueryBuilder('f')
        .leftJoinAndSelect('f.tenant', 't');
      if (q) {
        qb.andWhere('t.name ILIKE :q', { q: `%${this.escapeLike(q)}%` });
      }
      return qb;
    };
    const applyStatus = (
      qb: ReturnType<typeof base>,
      status: AdminFaturasQueryDto['status'],
    ) => {
      switch (status) {
        case 'pendente':
          return qb
            .andWhere('f.status = :st', { st: FaturaStatus.PENDENTE })
            .andWhere('f.vencimento >= :today', { today });
        case 'vencida':
          return qb
            .andWhere('f.status = :st', { st: FaturaStatus.PENDENTE })
            .andWhere('f.vencimento < :today', { today });
        case 'pago':
          return qb.andWhere('f.status = :st', { st: FaturaStatus.PAGO });
        case 'cancelado':
          return qb.andWhere('f.status = :st', { st: FaturaStatus.CANCELADO });
        default:
          return qb;
      }
    };

    const listQb = applyStatus(base(), query.status);
    if (query.status === 'pago') listQb.orderBy('f.pagoEm', 'DESC');
    else if (query.status === 'pendente' || query.status === 'vencida')
      listQb.orderBy('f.vencimento', 'ASC');
    else listQb.orderBy('f.vencimento', 'DESC');
    listQb.addOrderBy('f.numero', 'DESC').skip(skip).take(pageSize);

    const [[faturas, total], all, pendente, vencida, pago, cancelado] =
      await Promise.all([
        listQb.getManyAndCount(),
        base().getCount(),
        applyStatus(base(), 'pendente').getCount(),
        applyStatus(base(), 'vencida').getCount(),
        applyStatus(base(), 'pago').getCount(),
        applyStatus(base(), 'cancelado').getCount(),
      ]);

    return {
      items: faturas.map((f) => ({
        id: f.id,
        numero: f.numero,
        tenant: { id: f.tenantId, name: f.tenant?.name ?? '—' },
        cicloInicio: f.cicloInicio,
        cicloFim: f.cicloFim,
        vencimento: f.vencimento,
        valor: f.valor,
        status: f.status,
        overdueDays:
          f.status === FaturaStatus.PENDENTE && f.vencimento < today
            ? this.daysBetween(f.vencimento, today)
            : 0,
        pagoEm: f.pagoEm,
        valorPago: f.valorPago,
        viaMercadoPago: !!f.mpPaymentId,
      })),
      total,
      page,
      pageSize,
      counts: { all, pendente, vencida, pago, cancelado },
    };
  }

  marcarPago(id: string, dto: MarcarPagoDto) {
    return this.faturas.marcarPago(id, dto);
  }

  // ── Planos ───────────────────────────────────────────────────────────────

  async listPlans() {
    const [plans, counts] = await Promise.all([
      this.plans.listAll(),
      this.tenantRepo
        .createQueryBuilder('t')
        .select('t.plan_code', 'code')
        .addSelect('COUNT(*)::int', 'count')
        .where('t.parent_tenant_id IS NULL')
        .groupBy('t.plan_code')
        .getRawMany<{ code: string; count: number }>(),
    ]);
    const byCode = new Map(counts.map((c) => [c.code, c.count]));
    return plans.map((p) => ({
      ...this.plans.toView(p),
      tenants: byCode.get(p.code) ?? 0,
    }));
  }

  async createPlan(dto: CreatePlanDto) {
    if (!dto.name?.trim()) {
      throw new BadRequestException('Informe o nome do plano.');
    }
    if (await this.planRepo.existsBy({ code: dto.code })) {
      throw new ConflictException('Já existe um plano com esse código.');
    }
    const plan = this.planRepo.create({
      code: dto.code,
      name: dto.name.trim(),
      description: '',
      limits: {},
      features: [],
      priceMonthly: null,
      priceSemiannual: null,
      priceAnnual: null,
    });
    this.applyPlan(plan, dto);
    return this.plans.toView(await this.planRepo.save(plan));
  }

  async updatePlan(code: string, dto: UpdatePlanDto) {
    const plan = await this.plans.getByCode(code);
    this.applyPlan(plan, dto);
    if (plan.code === DEFAULT_PLAN_CODE && (!plan.active || plan.isCustom)) {
      throw new BadRequestException(
        'O plano gratuito é o plano de entrada das empresas novas: ele precisa continuar ativo.',
      );
    }
    const saved = await this.planRepo.save(plan);

    // Faturas pendentes de quem paga o preço de tabela passam a usar o preço novo.
    const affected = await this.tenantRepo.find({
      where: {
        planCode: code,
        parentTenantId: IsNull(),
        customMonthlyPrice: IsNull(),
      },
      select: { id: true },
    });
    for (const t of affected) await this.faturas.syncPending(t.id);

    return this.plans.toView(saved);
  }

  private applyPlan(plan: Plan, dto: UpdatePlanDto) {
    if (dto.name !== undefined) plan.name = dto.name.trim();
    if (dto.description !== undefined)
      plan.description = dto.description.trim();
    if (dto.sortOrder !== undefined) plan.sortOrder = dto.sortOrder;
    if (dto.active !== undefined) plan.active = dto.active;
    if (dto.highlight !== undefined) plan.highlight = dto.highlight;
    if (dto.isCustom !== undefined) plan.isCustom = dto.isCustom;
    if (dto.priceMonthly !== undefined) plan.priceMonthly = dto.priceMonthly;
    if (dto.priceSemiannual !== undefined)
      plan.priceSemiannual = dto.priceSemiannual;
    if (dto.priceAnnual !== undefined) plan.priceAnnual = dto.priceAnnual;
    if (dto.limits !== undefined)
      plan.limits = this.plans.fillLimits(dto.limits);
    if (dto.features !== undefined) {
      plan.features = dto.features.map((f) => f.trim()).filter(Boolean);
    }
  }

  // ── Empresa: detalhe e assinatura ────────────────────────────────────────

  async getTenant(id: string) {
    const tenant = await this.tenantRepo.findOneBy({ id });
    if (!tenant) throw new NotFoundException('Empresa não encontrada');

    const [{ snapshots }, eff, plans] = await Promise.all([
      this.tenantSnapshots(),
      this.plans.effectiveFor(tenant),
      this.plans.listAll(),
    ]);
    const [usage, faturas] = await Promise.all([
      this.plans.usage(eff),
      this.faturaRepo.find({
        where: { tenantId: eff.root.id },
        order: { numero: 'DESC' },
        take: 24,
      }),
    ]);
    const snapshot = snapshots.find((t) => t.id === id)!;
    const today = this.today();

    return {
      tenant: snapshot,
      group: snapshots
        .filter((t) => t.id === eff.root.id || t.parent?.id === eff.root.id)
        .map((t) => ({ id: t.id, name: t.name, isRoot: !t.parent })),
      subscription: {
        planCode: eff.root.planCode,
        billingCycle: eff.root.billingCycle,
        customMonthlyPrice: eff.root.customMonthlyPrice,
        customLimits: eff.root.customLimits,
        billingExempt: eff.root.billingExempt,
        trialEndsAt: eff.root.trialEndsAt?.toISOString() ?? null,
        monthlyPrice: eff.monthlyPrice,
        cycleTotal: this.round(eff.monthlyPrice * CYCLE_MONTHS[eff.cycle]),
      },
      plan: this.plans.toView(eff.plan),
      limits: eff.limits,
      usage,
      faturas: faturas.map((f) => ({
        id: f.id,
        numero: f.numero,
        cicloInicio: f.cicloInicio,
        cicloFim: f.cicloFim,
        vencimento: f.vencimento,
        valor: f.valor,
        status: f.status,
        overdueDays:
          f.status === FaturaStatus.PENDENTE && f.vencimento < today
            ? this.daysBetween(f.vencimento, today)
            : 0,
        pagoEm: f.pagoEm,
        valorPago: f.valorPago,
        planCode: f.planCode,
        billingCycle: f.billingCycle,
        viaMercadoPago: !!f.mpPaymentId,
      })),
      plans: plans.map((p) => this.plans.toView(p)),
    };
  }

  async updateTenantBilling(id: string, dto: UpdateTenantBillingDto) {
    const tenant = await this.tenantRepo.findOneBy({ id });
    if (!tenant) throw new NotFoundException('Empresa não encontrada');
    if (tenant.parentTenantId) {
      throw new BadRequestException(
        'Esta empresa usa o plano da empresa principal: ajuste a assinatura por lá.',
      );
    }

    if (dto.planCode !== undefined) {
      tenant.planCode = (await this.plans.getByCode(dto.planCode)).code;
    }
    if (dto.billingCycle !== undefined) tenant.billingCycle = dto.billingCycle;
    if (dto.customMonthlyPrice !== undefined) {
      tenant.customMonthlyPrice = dto.customMonthlyPrice;
    }
    if (dto.customLimits !== undefined) {
      tenant.customLimits = this.onlyGivenLimits(dto.customLimits);
    }
    if (dto.billingExempt !== undefined)
      tenant.billingExempt = dto.billingExempt;
    if (dto.trialEndsAt !== undefined) {
      tenant.trialEndsAt = dto.trialEndsAt ? new Date(dto.trialEndsAt) : null;
    }
    await this.tenantRepo.save(tenant);
    await this.faturas.syncPending(id, { createIfMissing: true });
    return this.getTenant(id);
  }

  /** Guarda só as chaves enviadas (null = ilimitado); nenhuma = usa o plano. */
  private onlyGivenLimits(
    limits: Partial<PlanLimits> | null,
  ): Partial<PlanLimits> | null {
    if (!limits) return null;
    const given = Object.fromEntries(
      LIMIT_KEYS.filter((k) => limits[k] !== undefined).map((k) => [
        k,
        limits[k],
      ]),
    ) as Partial<PlanLimits>;
    return Object.keys(given).length ? given : null;
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  private async tenantSnapshots(): Promise<{
    snapshots: TenantSnapshot[];
    pending: Fatura[];
    plans: Plan[];
  }> {
    const [
      tenants,
      userCounts,
      memberCounts,
      owners,
      pending,
      lastPaid,
      plans,
    ] = await Promise.all([
      this.tenantRepo.find({ order: { createdAt: 'DESC' } }),
      this.userRepo
        .createQueryBuilder('u')
        .select('u.tenant_id', 'tenantId')
        .addSelect('COUNT(*)::int', 'count')
        .groupBy('u.tenant_id')
        .getRawMany<{ tenantId: string; count: number }>(),
      this.membershipRepo
        .createQueryBuilder('m')
        .select('m.tenant_id', 'tenantId')
        .addSelect('COUNT(*)::int', 'count')
        .groupBy('m.tenant_id')
        .getRawMany<{ tenantId: string; count: number }>(),
      this.userRepo.find({
        where: { role: UserRole.PROPRIETARIO },
        select: { id: true, name: true, email: true, tenantId: true },
        order: { createdAt: 'ASC' },
      }),
      this.faturaRepo.find({
        where: { status: FaturaStatus.PENDENTE },
        order: { vencimento: 'ASC' },
      }),
      this.faturaRepo
        .createQueryBuilder('f')
        .distinctOn(['f.tenant_id'])
        .where('f.status = :st', { st: FaturaStatus.PAGO })
        .orderBy('f.tenant_id')
        .addOrderBy('f.pago_em', 'DESC')
        .getMany(),
      this.plans.listAll(),
    ]);

    const today = this.today();
    const blockCutoff = this.addDays(today, -BLOQUEIO_APOS_ATRASO_DIAS);
    const now = Date.now();

    const users = new Map(userCounts.map((r) => [r.tenantId, r.count]));
    const members = new Map(memberCounts.map((r) => [r.tenantId, r.count]));
    const ownerByTenant = new Map<string, { name: string; email: string }>();
    for (const o of owners) {
      if (!ownerByTenant.has(o.tenantId)) {
        ownerByTenant.set(o.tenantId, { name: o.name, email: o.email });
      }
    }
    const pendingByTenant = new Map<string, Fatura[]>();
    for (const f of pending) {
      const list = pendingByTenant.get(f.tenantId) ?? [];
      list.push(f);
      pendingByTenant.set(f.tenantId, list);
    }
    const lastPaidByTenant = new Map(lastPaid.map((f) => [f.tenantId, f]));
    const byId = new Map(tenants.map((t) => [t.id, t]));
    const planByCode = new Map(plans.map((p) => [p.code, p]));
    const fallbackPlan = planByCode.get(DEFAULT_PLAN_CODE);

    const snapshots = tenants.map((t): TenantSnapshot => {
      // Filhas seguem a principal em plano, cobrança e situação.
      const parent = t.parentTenantId
        ? (byId.get(t.parentTenantId) ?? null)
        : null;
      const root = parent ?? t;
      const plan = planByCode.get(root.planCode) ?? fallbackPlan;
      const monthlyPrice = plan ? this.plans.monthlyPriceFor(root, plan) : 0;

      const open = pendingByTenant.get(root.id) ?? [];
      const oldest = open[0] ?? null;
      const paid = lastPaidByTenant.get(root.id) ?? null;

      let state: TenantBillingState;
      if (t.status !== TenantStatus.ACTIVE) state = 'inativa';
      else if (root.billingExempt) state = 'isenta';
      else if (oldest && oldest.vencimento <= blockCutoff) state = 'bloqueada';
      else if (oldest && oldest.vencimento < today) state = 'vencida';
      else if (root.trialEndsAt && root.trialEndsAt.getTime() > now)
        state = 'trial';
      else if (monthlyPrice === 0) state = 'gratuito';
      else state = 'em_dia';

      return {
        id: t.id,
        name: t.name,
        document: t.document,
        segmento: t.segmento,
        planCode: root.planCode,
        planName: plan?.name ?? root.planCode,
        billingCycle: root.billingCycle,
        planPrice: parent ? 0 : monthlyPrice,
        negotiatedPrice: root.customMonthlyPrice !== null,
        billingExempt: root.billingExempt,
        parent: parent ? { id: parent.id, name: parent.name } : null,
        children: parent
          ? []
          : tenants
              .filter((c) => c.parentTenantId === t.id)
              .map((c) => ({ id: c.id, name: c.name })),
        status: t.status,
        state,
        trialEndsAt: t.trialEndsAt ? t.trialEndsAt.toISOString() : null,
        createdAt: t.createdAt.toISOString(),
        users: (users.get(t.id) ?? 0) + (members.get(t.id) ?? 0),
        owner: ownerByTenant.get(t.id) ?? ownerByTenant.get(root.id) ?? null,
        pendingAmount: parent
          ? 0
          : this.round(open.reduce((acc, f) => acc + f.valor, 0)),
        oldestDue: oldest?.vencimento ?? null,
        overdueDays:
          oldest && oldest.vencimento < today
            ? this.daysBetween(oldest.vencimento, today)
            : 0,
        lastPaymentAt: paid?.pagoEm ?? null,
        lastPaymentValue: paid ? (paid.valorPago ?? paid.valor) : null,
      };
    });

    return { snapshots, pending, plans };
  }

  private paging(query: { page?: number; pageSize?: number }) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
    return { page, pageSize, skip: (page - 1) * pageSize };
  }

  private escapeLike(value: string) {
    return value.replace(/[\\%_]/g, (c) => `\\${c}`);
  }

  private today() {
    return new Date().toISOString().split('T')[0];
  }

  private addDays(date: string, days: number) {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().split('T')[0];
  }

  /** `date` precisa ser o dia 1 do mês. */
  private shiftMonth(date: string, months: number) {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + months);
    return d.toISOString().split('T')[0];
  }

  private daysBetween(from: string, to: string) {
    return Math.round(
      (new Date(`${to}T00:00:00Z`).getTime() -
        new Date(`${from}T00:00:00Z`).getTime()) /
        DAY_MS,
    );
  }

  private round(value: number) {
    return Math.round(value * 100) / 100;
  }
}
