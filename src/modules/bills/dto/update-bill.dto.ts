import {
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Length,
} from 'class-validator';
import { Type } from 'class-transformer';
import { FinanceStatus } from '../../../core/enums/enums';

export class UpdateBillDto {
  @IsOptional() @IsString() @IsNotEmpty() parceiro?: string;
  @IsOptional() @IsString() @IsNotEmpty() descricao?: string;
  @IsOptional() @IsNumber() @IsPositive() @Type(() => Number) valor?: number;
  @IsOptional() @IsString() @IsNotEmpty() vencimento?: string;
  @IsOptional() @IsEnum(FinanceStatus) status?: FinanceStatus;
  @IsOptional() @IsString() categoria?: string;
  @IsOptional() @IsString() obs?: string;
  @IsOptional() @IsBoolean() fixa?: boolean;
  @IsOptional() @IsString() @Length(44, 44) codigoBarras?: string;
  @IsOptional() @IsString() banco?: string;
}
