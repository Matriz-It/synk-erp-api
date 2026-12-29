import { BillingCycle } from '../enums/enums';

/** Dias de tolerância após o vencimento antes de bloquear o acesso ao sistema. */
export const BLOQUEIO_APOS_ATRASO_DIAS = 15;

/** Plano em que toda empresa nova começa (gratuito para sempre). */
export const DEFAULT_PLAN_CODE = 'gratuito';

/** Quantos meses cada ciclo cobre. */
export const CYCLE_MONTHS: Record<BillingCycle, number> = {
  [BillingCycle.MENSAL]: 1,
  [BillingCycle.SEMESTRAL]: 6,
  [BillingCycle.ANUAL]: 12,
};
