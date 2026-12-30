import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { MarketplaceProvider } from '../../../core/enums/enums';
import { IntegrationSettingsDto } from './integration-settings.dto';

export class CreateIntegrationDto {
  @IsEnum(MarketplaceProvider)
  provider: MarketplaceProvider;

  @IsString()
  @IsNotEmpty({ message: 'Informe a descrição da conta' })
  @MaxLength(100)
  description: string;

  @IsOptional() @IsBoolean() active?: boolean;

  /** Empresa do grupo dona da loja (recebe pedidos e estoque). Padrão: a selecionada */
  @IsOptional()
  @IsUUID()
  companyId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => IntegrationSettingsDto)
  settings?: IntegrationSettingsDto;
}

export class UpdateIntegrationDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: 'Informe a descrição da conta' })
  @MaxLength(100)
  description?: string;

  @IsOptional() @IsBoolean() active?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => IntegrationSettingsDto)
  settings?: IntegrationSettingsDto;
}
