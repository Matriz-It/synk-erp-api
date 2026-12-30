import { IsIn } from 'class-validator';

/** Primeira sincronização de produtos com o site próprio. */
export class SyncProductsDto {
  /**
   * Saldo dos produtos que já existem nos dois lados:
   * `store` = usa o da loja; `synk` = mantém o do Synk e envia para a loja.
   */
  @IsIn(['store', 'synk'])
  stockSource: 'store' | 'synk';
}
