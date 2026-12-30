import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Sincronização com o Mercado Livre e fluxo de pedidos dos canais:
 * - dados do anúncio no vínculo (`marketplace_links.meta`);
 * - etapa do pedido no fluxo de expedição (reservar, emitir, enviar,
 *   imprimir, retirada, enviado…) e os dados do canal (comprador, envio,
 *   rastreio, itens como vieram).
 */
export class MlSync1803000000000 implements MigrationInterface {
  name = 'MlSync1803000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "marketplace_links"
        ADD COLUMN IF NOT EXISTS "meta" jsonb NOT NULL DEFAULT '{}'
    `);
    await queryRunner.query(`
      ALTER TABLE "orders"
        ADD COLUMN IF NOT EXISTS "etapa" character varying(20),
        ADD COLUMN IF NOT EXISTS "channel_data" jsonb
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_orders_tenant_etapa" ON "orders" ("tenant_id", "etapa")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_orders_tenant_etapa"`);
    await queryRunner.query(`
      ALTER TABLE "orders" DROP COLUMN IF EXISTS "channel_data", DROP COLUMN IF EXISTS "etapa"
    `);
    await queryRunner.query(
      `ALTER TABLE "marketplace_links" DROP COLUMN IF EXISTS "meta"`,
    );
  }
}
