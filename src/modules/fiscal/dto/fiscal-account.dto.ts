import { PartialType } from '@nestjs/mapped-types';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { IsCnpj } from '../../../common/validators/cpf-cnpj.validator';

export class CreateFiscalAccountDto {
  @IsString()
  @IsNotEmpty({ message: 'Informe o nome da empresa' })
  @MaxLength(150)
  razaoSocial: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  nomeFantasia?: string | null;

  @IsCnpj({ message: 'CNPJ inválido' })
  cnpj: string;

  @IsIn(['matriz', 'filial'])
  tipo: 'matriz' | 'filial';

  @IsIn(['1', '2', '3', '4'], { message: 'Escolha o tipo de tributação (CRT)' })
  crt: '1' | '2' | '3' | '4';

  /** Dígitos ou "ISENTO" */
  @Matches(/^(ISENTO|\d{2,14})$/i, {
    message: 'IE inválida: use só números ou ISENTO',
  })
  ie: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  im?: string | null;

  @IsEmail({}, { message: 'E-mail inválido' })
  @MaxLength(150)
  email: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  telefone?: string | null;

  /** data URL de JPG/PNG até ~200 KB */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Matches(/^data:image\/(png|jpe?g);base64,/, {
    message: 'Logo: use JPG ou PNG',
  })
  @MaxLength(280_000, { message: 'Logo: até 200 KB' })
  logo?: string | null;

  @IsOptional()
  @IsBoolean()
  ibsCbs?: boolean;

  @IsOptional() @IsString() @MaxLength(9) cep?: string;
  @IsOptional() @IsString() @MaxLength(150) logradouro?: string;
  @IsOptional() @IsString() @MaxLength(20) numero?: string;
  @IsOptional() @IsString() @MaxLength(100) complemento?: string | null;
  @IsOptional() @IsString() @MaxLength(100) bairro?: string;
  @IsOptional() @IsString() @MaxLength(100) cidade?: string;

  @IsOptional()
  @Matches(/^([A-Z]{2})?$/, { message: 'UF inválida' })
  uf?: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== '')
  @Matches(/^\d{7}$/, { message: 'Código do município (IBGE) tem 7 dígitos' })
  codigoMunicipio?: string | null;

  @IsOptional()
  @IsIn(['homologacao', 'producao'])
  ambiente?: 'homologacao' | 'producao';

  @IsOptional() @IsInt() @Min(0) @Max(999) nfeSerie?: number;
  @IsOptional() @IsInt() @Min(1) @Max(999_999_999) nfeProximoNumero?: number;
  @IsOptional() @IsInt() @Min(0) @Max(999) nfceSerie?: number;
  @IsOptional() @IsInt() @Min(1) @Max(999_999_999) nfceProximoNumero?: number;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  nfceCscId?: string | null;

  /** Só escrita: nunca volta nas respostas */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  nfceCsc?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  defaultTaxClassId?: string | null;

  /** Empresa do Synk deste CNPJ */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  companyId?: string | null;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class UpdateFiscalAccountDto extends PartialType(
  CreateFiscalAccountDto,
) {}

export class CertificateDto {
  /** Arquivo .pfx/.p12 em base64 */
  @IsString()
  @IsNotEmpty({ message: 'Envie o arquivo do certificado' })
  @MaxLength(100_000, {
    message: 'Arquivo grande demais para um certificado A1',
  })
  pfxBase64: string;

  @IsString()
  @IsNotEmpty({ message: 'Informe a senha do certificado' })
  @MaxLength(100)
  password: string;
}
