import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { IsCnpj } from '../../../common/validators/cpf-cnpj.validator';
import { NFeModalidadeFrete, OrderStatus } from '../../../core/enums/enums';

const LABEL_MODELS = [
  'etiqueta',
  'etiqueta_declaracao',
  'etiqueta_danfe',
  'etiqueta_danfe_declaracao',
] as const;

export class ContentDeclarationDto {
  @IsOptional() @IsString() @MaxLength(100) tradeName?: string | null;
  @IsOptional() @IsCnpj() cnpj?: string | null;
  @IsOptional()
  @Matches(/^\d{5}-?\d{3}$/, { message: 'CEP inválido' })
  cep?: string | null;
}

/**
 * Todos os campos são opcionais: só o que vier é alterado. Para limpar um
 * campo anulável, envie `null`.
 */
export class IntegrationSettingsDto {
  // ── Estoque e preço ──
  @IsOptional() @IsBoolean() syncStock?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000)
  stockSafetyMargin?: number;

  @IsOptional() @IsBoolean() syncPrices?: boolean;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-90)
  @Max(500)
  priceAdjustmentPercent?: number;

  // ── Pedidos ──
  @IsOptional() @IsBoolean() importOrders?: boolean;

  /** Validado contra a lista da loja no service */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  importStatuses?: string[];

  @IsOptional() @IsBoolean() closeOrder?: boolean;

  @IsOptional()
  @IsEnum(OrderStatus)
  orderStatusOnImport?: OrderStatus | null;

  @IsOptional()
  @IsEnum(OrderStatus)
  orderStatusOnInvoice?: OrderStatus | null;

  @IsOptional() @IsBoolean() considerShipping?: boolean;
  @IsOptional() @IsBoolean() shippingAsSurcharge?: boolean;
  @IsOptional() @IsBoolean() considerDiscounts?: boolean;

  @IsOptional()
  @IsUUID()
  sellerUserId?: string | null;

  // ── Financeiro ──
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  marketplaceCommissionPercent?: number | null;

  @IsOptional() @IsBoolean() deductFeesFromFinance?: boolean;

  // ── Nota fiscal ──
  @IsOptional() @IsBoolean() autoIssueNfe?: boolean;
  @IsOptional() @IsBoolean() sendInvoiceToMarketplace?: boolean;

  @IsOptional()
  @IsEnum(NFeModalidadeFrete)
  freightModality?: NFeModalidadeFrete | null;

  // ── Expedição ──
  @IsOptional()
  @IsString()
  @MaxLength(120)
  carrier?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(999)
  defaultVolumes?: number | null;

  @IsOptional()
  @IsIn(LABEL_MODELS)
  labelModel?: (typeof LABEL_MODELS)[number];

  @IsOptional()
  @ValidateNested()
  @Type(() => ContentDeclarationDto)
  contentDeclaration?: ContentDeclarationDto;
}
