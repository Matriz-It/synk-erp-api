import { IsNotEmpty, IsString } from 'class-validator';

export class ParseBoletoDto {
  @IsString() @IsNotEmpty() codigoBarras: string;
}
