import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { BillingCycle } from '../../../core/enums/enums';
import { PlanLimitsDto } from './plan.dto';

/** Ajustes de assinatura de uma empresa, feitos pelo painel admin. */
export class UpdateTenantBillingDto {
  @IsOptional() @IsString() @MaxLength(40) planCode?: string;

  @IsOptional() @IsEnum(BillingCycle) billingCycle?: BillingCycle;

  /** Preço negociado por mês; null volta ao preço do plano. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1_000_000)
  customMonthlyPrice?: number | null;

  /** Limites negociados; null volta aos limites do plano. */
  @IsOptional()
  @ValidateNested()
  @Type(() => PlanLimitsDto)
  customLimits?: PlanLimitsDto | null;

  @IsOptional() @IsBoolean() billingExempt?: boolean;

  /** Fim do período de teste (ISO). null encerra o teste. */
  @IsOptional() @IsISO8601() trialEndsAt?: string | null;
}
