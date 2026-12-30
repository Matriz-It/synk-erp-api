import {
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class FiscalSettingsDto {
  @IsOptional() @IsBoolean() autoIssueOnPaid?: boolean;
  @IsOptional() @IsBoolean() sendToMarketplace?: boolean;
  @IsOptional() @IsBoolean() emailBuyer?: boolean;
  @IsOptional() @IsIn(['retrato', 'simplificado']) danfeFormat?:
    | 'retrato'
    | 'simplificado';
  @IsOptional() @IsString() @MaxLength(2000) defaultInfo?: string;
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1_000_000)
  minOrderValue?: number;
}
