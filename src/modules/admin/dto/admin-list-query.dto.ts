import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const TENANT_BILLING_STATES = [
  'trial',
  'em_dia',
  'vencida',
  'bloqueada',
  'gratuito',
  'isenta',
  'inativa',
] as const;
export type TenantBillingState = (typeof TENANT_BILLING_STATES)[number];

export const ADMIN_FATURA_FILTERS = [
  'pendente',
  'vencida',
  'pago',
  'cancelado',
] as const;

class PagedQuery {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number;
}

export class AdminUsersQueryDto extends PagedQuery {}

export class AdminTenantsQueryDto extends PagedQuery {
  @IsOptional()
  @IsIn(TENANT_BILLING_STATES)
  state?: TenantBillingState;
}

export class AdminFaturasQueryDto extends PagedQuery {
  @IsOptional()
  @IsIn(ADMIN_FATURA_FILTERS)
  status?: (typeof ADMIN_FATURA_FILTERS)[number];
}
