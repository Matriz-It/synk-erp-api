import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Sincronização com canais de venda (primeiro o site próprio):
 * - vínculos entre produtos/pedidos do canal e do Synk (`marketplace_links`);
 * - origem do pedido (canal e número no canal) e status "cancelado";
 * - categoria "outros" para produtos importados;
 * - fila de avisos com nova tentativa espaçada e cursor de conferência.
 */
export class ChannelSync1802000000000 implements MigrationInterface {
  name = 'ChannelSync1802000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."orders_status_enum" ADD VALUE IF NOT EXISTS 'cancelado'`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."products_categoria_enum" ADD VALUE IF NOT EXISTS 'outros'`,
    );

    await queryRunner.query(`
      ALTER TABLE "orders"
        ADD COLUMN IF NOT EXISTS "origin_integration_id" uuid,
        ADD COLUMN IF NOT EXISTS "origin_label" character varying(100),
        ADD COLUMN IF NOT EXISTS "origin_number" character varying(60)
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        ALTER TABLE "orders" ADD CONSTRAINT "FK_orders_origin_integration"
          FOREIGN KEY ("origin_integration_id") REFERENCES "marketplace_integrations"("id") ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object THEN NULL; END $$
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "marketplace_links" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "tenant_id" uuid NOT NULL,
        "integration_id" uuid NOT NULL,
        "kind" character varying(20) NOT NULL,
        "external_id" character varying(100) NOT NULL,
        "external_key" character varying(100) NOT NULL,
        "external_ref" character varying(100),
        "internal_id" uuid NOT NULL,
        "last_sent_qty" integer,
        "last_sent_price" numeric(12,2),
        "last_synced_at" TIMESTAMP WITH TIME ZONE,
        "last_error" text,
        CONSTRAINT "PK_marketplace_links" PRIMARY KEY ("id"),
        CONSTRAINT "FK_marketplace_links_integration" FOREIGN KEY ("integration_id")
          REFERENCES "marketplace_integrations"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_marketplace_links_tenant" FOREIGN KEY ("tenant_id")
          REFERENCES "tenants"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_marketplace_links_external" ON "marketplace_links" ("integration_id", "kind", "external_key")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_marketplace_links_internal" ON "marketplace_links" ("kind", "internal_id")`,
    );

    await queryRunner.query(
      `ALTER TABLE "marketplace_notifications" ADD COLUMN IF NOT EXISTS "next_attempt_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "marketplace_integrations" ADD COLUMN IF NOT EXISTS "sync_state" jsonb NOT NULL DEFAULT '{}'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Os valores novos dos enums ('cancelado', 'outros') ficam: o Postgres não os remove.
    await queryRunner.query(
      `ALTER TABLE "marketplace_integrations" DROP COLUMN IF EXISTS "sync_state"`,
    );
    await queryRunner.query(
      `ALTER TABLE "marketplace_notifications" DROP COLUMN IF EXISTS "next_attempt_at"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "marketplace_links"`);
    await queryRunner.query(
      `ALTER TABLE "orders" DROP CONSTRAINT IF EXISTS "FK_orders_origin_integration"`,
    );
    await queryRunner.query(`
      ALTER TABLE "orders"
        DROP COLUMN IF EXISTS "origin_number",
        DROP COLUMN IF EXISTS "origin_label",
        DROP COLUMN IF EXISTS "origin_integration_id"
    `);
  }
}
