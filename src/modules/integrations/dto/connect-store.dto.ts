import { IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';

/** Conexão com um site próprio: URL da API de integração + chave gerada no painel da loja. */
export class ConnectStoreDto {
  @IsString()
  @IsNotEmpty({ message: 'Informe a URL da API da loja' })
  @MaxLength(500)
  apiUrl: string;

  @IsString()
  @MinLength(16, { message: 'Chave de integração inválida' })
  @MaxLength(300)
  apiKey: string;
}
