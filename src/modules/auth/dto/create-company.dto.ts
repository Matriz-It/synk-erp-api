import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { IsCnpj } from '../../../common/validators/cpf-cnpj.validator';
import { TenantSegment } from '../../../core/enums/enums';

export class CreateCompanyDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @IsOptional()
  @IsCnpj()
  document?: string;

  @IsEnum(TenantSegment)
  segmento: TenantSegment;
}
