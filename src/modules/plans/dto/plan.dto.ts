import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

/** Cada limite: número inteiro ≥ 0, ou null = ilimitado. */
export class PlanLimitsDto {
  @IsOptional() @IsInt() @Min(0) ordersPerMonth?: number | null;
  @IsOptional() @IsInt() @Min(0) marketplaceStores?: number | null;
  @IsOptional() @IsInt() @Min(0) companies?: number | null;
  @IsOptional() @IsInt() @Min(0) subaccounts?: number | null;
  @IsOptional() @IsInt() @Min(0) mediaStorageMb?: number | null;
  @IsOptional() @IsInt() @Min(0) nfeStorageMb?: number | null;
}

const Price = () => (target: object, key: string) => {
  IsOptional()(target, key);
  IsNumber({ maxDecimalPlaces: 2 })(target, key);
  Min(0)(target, key);
  Max(1_000_000)(target, key);
};

export class UpdatePlanDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(60) name?: string;
  @IsOptional() @IsString() @MaxLength(160) description?: string;
  @IsOptional() @IsInt() @Min(0) @Max(9999) sortOrder?: number;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsBoolean() highlight?: boolean;
  @IsOptional() @IsBoolean() isCustom?: boolean;

  /** Preço por mês; null = ciclo não oferecido. */
  @Price() priceMonthly?: number | null;
  @Price() priceSemiannual?: number | null;
  @Price() priceAnnual?: number | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => PlanLimitsDto)
  limits?: PlanLimitsDto;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  features?: string[];
}

/** O nome é obrigatório na criação — conferido no serviço. */
export class CreatePlanDto extends UpdatePlanDto {
  @IsString()
  @Matches(/^[a-z0-9_]{2,40}$/, {
    message: 'Código: só letras minúsculas, números e _ (2 a 40 caracteres).',
  })
  code: string;
}
