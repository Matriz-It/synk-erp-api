import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  BLOQUEIO_APOS_ATRASO_DIAS,
  CYCLE_MONTHS,
} from '../../core/constants/billing.constants';
import { FaturaStatus } from '../../core/enums/enums';
import { MercadoPagoService } from '../mercadopago/mercadopago.service';
import { PlansService, type EffectivePlan } from '../plans/plans.service';
import { Tenant } from '../tenants/entities/tenant.entity';
import { MarcarPagoDto } from './dto/marcar-pago.dto';
import { PagarFaturaDto } from './dto/pagar-fatura.dto';
import { UpdatePlanoDto } from './dto/update-plano.dto';
import { Fatura } from './entities/fatura.entity';

@Injectable()
export class FaturasService {
  constructor(
    @InjectRepository(Fatura)
    private readonly repo: Repository<Fatura>,
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    private readonly mercadoPago: MercadoPagoService,
    private readonly plans: PlansService,
  ) {}

  async list(tenantId: string) {
    const faturas = await this.repo.find({
      where: { tenantId },
      order: { numero: 'DESC' },
    });
    return faturas.map((f) => this.mapFatura(f));
  }

  /**
   * Bloqueia só depois de BLOQUEIO_APOS_ATRASO_DIAS dias de atraso — antes disso a fatura
   * fica visível como vencida, mas o sistema continua liberado. Empresas filhas seguem a
   * situação da principal; empresas isentas nunca bloqueiam.
   */
  async isBlocked(tenantId: string): Promise<boolean> {
    const root = await this.rootOf(tenantId);
    if (!root || root.billingExempt) return false;

    const cutoff = this.addDays(this.today(), -BLOQUEIO_APOS_ATRASO_DIAS);
    const overdue = await this.repo
      .createQueryBuilder('f')
      .where('f.tenant_id = :tenantId', { tenantId: root.id })
      .andWhere('f.status = :st', { st: FaturaStatus.PENDENTE })
      .andWhere('f.vencimento <= :cutoff', { cutoff })
      .getCount();
    return overdue > 0;
  }

  async getStatus(tenantId: string) {
    const root = await this.rootOf(tenantId);
    const [blocked, faturaAtual] = await Promise.all([
      this.isBlocked(tenantId),
      root
        ? this.repo.findOne({
            where: { tenantId: root.id, status: FaturaStatus.PENDENTE },
            order: { vencimento: 'ASC' },
          })
        : null,
    ]);

    const trialEndsAt = root?.trialEndsAt ?? null;
    const trialDaysLeft = trialEndsAt
      ? Math.max(
          0,
          Math.ceil(
            (trialEndsAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000),
          ),
        )
      : null;

    return {
      blocked,
      trialEndsAt: trialEndsAt ? trialEndsAt.toISOString() : null,
      trialDaysLeft,
      faturaAtual: faturaAtual ? this.mapFatura(faturaAtual) : null,
    };
  }

  async marcarPago(
    id: string,
    dto: MarcarPagoDto,
    mpTags?: { mpPaymentId?: string },
  ) {
    const fatura = await this.repo.findOneBy({ id });
    if (!fatura) throw new NotFoundException('Fatura não encontrada');
    if (fatura.status === FaturaStatus.PAGO) return this.mapFatura(fatura);

    fatura.status = FaturaStatus.PAGO;
    fatura.pagoEm = dto.pagoEm ?? this.today();
    fatura.valorPago = dto.valorPago ?? fatura.valor;
    if (mpTags?.mpPaymentId) fatura.mpPaymentId = mpTags.mpPaymentId;
    const paga = await this.repo.save(fatura);

    // Ao baixar, gera a fatura do próximo ciclo com o plano e o preço atuais da
    // empresa (não os da fatura paga), para refletir troca de plano ou de ciclo.
    const eff = await this.plans.effective(fatura.tenantId);
    if (!eff.billable || eff.root.id !== fatura.tenantId)
      return this.mapFatura(paga);

    const hasPending = await this.repo.exists({
      where: { tenantId: fatura.tenantId, status: FaturaStatus.PENDENTE },
    });
    if (hasPending) return this.mapFatura(paga);

    const proxima = await this.repo.save(
      this.buildFatura(
        eff,
        await this.nextNumero(fatura.tenantId),
        this.addDays(fatura.cicloFim, 1),
      ),
    );
    return { ...this.mapFatura(paga), proxima: this.mapFatura(proxima) };
  }

  /** A própria empresa troca de plano/ciclo (só para cima — reduzir é com o suporte). */
  async updatePlano(tenantId: string, dto: UpdatePlanoDto) {
    const tenant = await this.tenantRepo.findOneBy({ id: tenantId });
    if (!tenant) throw new NotFoundException('Empresa não encontrada');
    if (tenant.parentTenantId) {
      throw new ForbiddenException(
        'O plano desta empresa é gerenciado pela empresa principal.',
      );
    }

    const plan = await this.plans.getByCode(dto.plan);
    if (!plan.active || plan.isCustom) {
      throw new BadRequestException(
        'Este plano não está disponível para contratação direta.',
      );
    }
    if (this.plans.priceFor(plan, dto.cycle) === null) {
      throw new BadRequestException(
        'Este ciclo de pagamento não está disponível neste plano.',
      );
    }

    const current = await this.plans.effectiveFor(tenant);
    if (plan.sortOrder < current.plan.sortOrder) {
      throw new BadRequestException(
        'Para reduzir o plano, fale com o suporte.',
      );
    }

    await this.tenantRepo.update(
      { id: tenantId },
      {
        planCode: plan.code,
        billingCycle: dto.cycle,
        customMonthlyPrice: null,
        customLimits: null,
      },
    );

    const fatura = await this.syncPending(tenantId, { createIfMissing: true });
    return { plan: plan.code, cycle: dto.cycle, fatura };
  }

  /**
   * Deixa as faturas pendentes coerentes com a assinatura atual da empresa
   * principal. Sem cobrança (gratuito/isenta): cancela as pendentes. Com
   * cobrança: atualiza valor e ciclo da pendente e, com `createIfMissing`,
   * cria uma se não houver.
   */
  async syncPending(
    tenantId: string,
    opts: { createIfMissing?: boolean } = {},
  ) {
    const eff = await this.plans.effective(tenantId);
    const rootId = eff.root.id;
    const pending = await this.repo.find({
      where: { tenantId: rootId, status: FaturaStatus.PENDENTE },
      order: { vencimento: 'ASC' },
    });

    if (!eff.billable) {
      for (const f of pending) f.status = FaturaStatus.CANCELADO;
      await this.repo.save(pending);
      return null;
    }

    if (pending.length > 0) {
      const months = CYCLE_MONTHS[eff.cycle];
      for (const f of pending) {
        f.valor = this.round(eff.monthlyPrice * months);
        f.planCode = eff.plan.code;
        f.billingCycle = eff.cycle;
        f.cicloFim = this.cycleEnd(f.cicloInicio, months);
      }
      const saved = await this.repo.save(pending);
      return this.mapFatura(saved[0]);
    }
    if (!opts.createIfMissing) return null;

    // Primeira cobrança: começa no fim do teste (se ainda estiver em teste) ou hoje.
    const today = this.today();
    const trialEnd = eff.root.trialEndsAt
      ? eff.root.trialEndsAt.toISOString().split('T')[0]
      : null;
    const inicio = trialEnd && trialEnd > today ? trialEnd : today;
    const criada = await this.repo.save(
      this.buildFatura(eff, await this.nextNumero(rootId), inicio),
    );
    return this.mapFatura(criada);
  }

  /** Paga uma fatura específica via Mercado Pago (PIX, boleto ou cartão). */
  async pagar(id: string, tenantId: string, dto: PagarFaturaDto) {
    const fatura = await this.repo.findOneBy({ id, tenantId });
    if (!fatura) throw new NotFoundException('Fatura não encontrada');
    if (fatura.status !== FaturaStatus.PENDENTE) {
      throw new ConflictException('Fatura já paga ou cancelada');
    }

    const resposta = await this.mercadoPago.createPayment({
      transactionAmount: fatura.valor, // nunca confiar em valor vindo do cliente
      description: `Synk ERP — Fatura #${fatura.numero}`,
      paymentMethodId: dto.paymentMethodId,
      token: dto.token,
      installments: dto.installments,
      issuerId: dto.issuerId,
      payerEmail: dto.payerEmail,
      payerIdentification: dto.payerIdentification,
      externalReference: fatura.id,
      idempotencyKey: fatura.id,
    });

    const mpPaymentId = resposta.id ? String(resposta.id) : null;
    if (mpPaymentId) {
      fatura.mpPaymentId = mpPaymentId;
      await this.repo.save(fatura);
    }

    const faturaFinal =
      resposta.status === 'approved'
        ? await this.marcarPago(
            fatura.id,
            { valorPago: resposta.transaction_amount },
            { mpPaymentId: mpPaymentId ?? undefined },
          )
        : this.mapFatura(fatura);

    const transactionData = resposta.point_of_interaction?.transaction_data;
    const transactionDetails = resposta.transaction_details;

    return {
      status: resposta.status ?? 'pending',
      statusDetail: resposta.status_detail,
      mpPaymentId,
      pix: transactionData?.qr_code
        ? {
            qrCode: transactionData.qr_code,
            qrCodeBase64: transactionData.qr_code_base64 ?? null,
          }
        : undefined,
      boleto:
        transactionDetails?.digitable_line ||
        transactionDetails?.external_resource_url
          ? {
              barcode: transactionDetails?.barcode?.content,
              digitableLine: transactionDetails?.digitable_line,
              url: transactionDetails?.external_resource_url,
            }
          : undefined,
      fatura: faturaFinal,
    };
  }

  /** Faz a fatura pendente do tenant vencer hoje (ou cria uma) — fallback de ops pra travar o acesso manualmente. */
  async forcarVencimentoImediato(tenantId: string): Promise<void> {
    const today = this.today();
    const pendente = await this.repo.findOne({
      where: { tenantId, status: FaturaStatus.PENDENTE },
    });
    if (pendente) {
      if (pendente.vencimento > today) {
        pendente.vencimento = today;
        await this.repo.save(pendente);
      }
      return;
    }

    const eff = await this.plans.effective(tenantId);
    if (!eff.billable) return;
    await this.repo.save(
      this.buildFatura(eff, await this.nextNumero(eff.root.id), today),
    );
  }

  /** Gera a primeira fatura das empresas principais pagantes cujo teste acabou e que ainda não têm nenhuma. */
  async gerarFaturasIniciais(): Promise<number> {
    const tenants = await this.tenantRepo
      .createQueryBuilder('t')
      .where('t.trial_ends_at IS NOT NULL AND t.trial_ends_at <= NOW()')
      .andWhere('t.parent_tenant_id IS NULL')
      .andWhere('t.billing_exempt = false')
      .andWhere('NOT EXISTS (SELECT 1 FROM faturas f WHERE f.tenant_id = t.id)')
      .getMany();

    let geradas = 0;
    for (const t of tenants) {
      const eff = await this.plans.effectiveFor(t);
      if (!eff.billable) continue;
      const inicio = t.trialEndsAt!.toISOString().split('T')[0];
      await this.repo.save(this.buildFatura(eff, 1, inicio));
      geradas++;
    }
    return geradas;
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  private buildFatura(
    eff: EffectivePlan,
    numero: number,
    cicloInicio: string,
  ): Fatura {
    const months = CYCLE_MONTHS[eff.cycle];
    return this.repo.create({
      numero,
      cicloInicio,
      cicloFim: this.cycleEnd(cicloInicio, months),
      vencimento: cicloInicio,
      valor: this.round(eff.monthlyPrice * months),
      status: FaturaStatus.PENDENTE,
      tenantId: eff.root.id,
      planCode: eff.plan.code,
      billingCycle: eff.cycle,
    });
  }

  private async rootOf(tenantId: string): Promise<Tenant | null> {
    const tenant = await this.tenantRepo.findOneBy({ id: tenantId });
    if (!tenant?.parentTenantId) return tenant;
    return (
      (await this.tenantRepo.findOneBy({ id: tenant.parentTenantId })) ?? tenant
    );
  }

  private async nextNumero(tenantId: string): Promise<number> {
    const result: { next: string }[] = await this.repo.query(
      `SELECT COALESCE(MAX(numero), 0) + 1 AS next FROM faturas WHERE tenant_id = $1`,
      [tenantId],
    );
    return parseInt(result[0].next, 10);
  }

  private today(): string {
    return new Date().toISOString().split('T')[0];
  }

  /** Soma dias a uma data YYYY-MM-DD (UTC, evita bug de fuso). */
  private addDays(dateStr: string, days: number): string {
    const [y, m, d] = dateStr.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().split('T')[0];
  }

  /** Último dia do ciclo: início + N meses − 1 dia (31/01 + 1 mês → 27/02 ou 28/02). */
  private cycleEnd(inicio: string, months: number): string {
    const [y, m, d] = inicio.split('-').map(Number);
    const lastDayOfTarget = new Date(
      Date.UTC(y, m - 1 + months + 1, 0),
    ).getUTCDate();
    const end = new Date(
      Date.UTC(y, m - 1 + months, Math.min(d, lastDayOfTarget)),
    );
    return this.addDays(end.toISOString().split('T')[0], -1);
  }

  private round(value: number): number {
    return Math.round(value * 100) / 100;
  }

  private mapFatura(f: Fatura) {
    return {
      id: f.id,
      numero: f.numero,
      cicloInicio: f.cicloInicio,
      cicloFim: f.cicloFim,
      vencimento: f.vencimento,
      valor: f.valor,
      status: f.status,
      pagoEm: f.pagoEm ?? undefined,
      valorPago: f.valorPago ?? undefined,
      planCode: f.planCode ?? undefined,
      billingCycle: f.billingCycle ?? undefined,
      criadoEm: f.createdAt.toISOString().split('T')[0],
    };
  }
}
