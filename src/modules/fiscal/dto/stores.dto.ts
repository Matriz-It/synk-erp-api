import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsUUID,
  ValidateNested,
} from 'class-validator';

export class StoreLinkDto {
  @IsOptional()
  @IsUUID()
  integrationId?: string;

  /** Vendas feitas no Synk por esta empresa */
  @IsOptional()
  @IsUUID()
  companyId?: string;

  @IsIn(['nfe_total', 'listing', 'product'])
  productValue: 'nfe_total' | 'listing' | 'product';
}

export class SetStoresDto {
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => StoreLinkDto)
  stores: StoreLinkDto[];
}
