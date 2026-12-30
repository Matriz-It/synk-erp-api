import { PartialType } from '@nestjs/mapped-types';
import {
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

const rate = () => [
  IsOptional(),
  IsNumber({ maxDecimalPlaces: 2 }),
  Min(0),
  Max(100),
];
function Rate(): PropertyDecorator {
  return (target, key) => rate().forEach((d) => d(target, key));
}

export class CreateTaxClassDto {
  @IsString()
  @IsNotEmpty({ message: 'Informe o nome da classe' })
  @MaxLength(100)
  nome: string;

  @IsIn(['simples', 'normal'])
  regime: 'simples' | 'normal';

  @IsOptional() @IsString() @MaxLength(60) naturezaOperacao?: string;

  @IsOptional()
  @Matches(/^\d{4}$/, { message: 'CFOP tem 4 dígitos' })
  cfopEstadual?: string;
  @IsOptional()
  @Matches(/^\d{4}$/, { message: 'CFOP tem 4 dígitos' })
  cfopInterestadual?: string;
  @IsOptional()
  @Matches(/^[0-8]$/, { message: 'Origem: 0 a 8' })
  origem?: string;
  @IsOptional()
  @Matches(/^\d{2,3}$/, { message: 'CST/CSOSN do ICMS inválido' })
  icmsCst?: string;
  @Rate() icmsAliquota?: number;
  @IsOptional()
  @Matches(/^\d{2}$/, { message: 'CST do PIS inválido' })
  pisCst?: string;
  @Rate() pisAliquota?: number;
  @IsOptional()
  @Matches(/^\d{2}$/, { message: 'CST do COFINS inválido' })
  cofinsCst?: string;
  @Rate() cofinsAliquota?: number;

  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== '')
  @Matches(/^\d{2}$/, { message: 'CST do IPI inválido' })
  ipiCst?: string | null;

  @Rate() ipiAliquota?: number;

  @IsOptional() @IsString() @MaxLength(2000) infoComplementar?: string | null;
}

export class UpdateTaxClassDto extends PartialType(CreateTaxClassDto) {}
