import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Conexão real com o Mercado Livre:
 * - um vendedor da loja só pode estar ligado a uma conta do Synk (antes a
 *   unicidade era por empresa);
 * - tabela de notificações recebidas (webhooks), que serve de fila.
 */
export class MercadoLivreOauth1800000000000 implements MigrationInterface {
  name = 'MercadoLivreOauth1800000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."UQ_marketplace_integrations_shop"`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_marketplace_integrations_shop" ON "marketplace_integrations" ("provider", "external_shop_id") WHERE "external_shop_id" IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE "marketplace_notifications" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "provider" "public"."marketplace_provider_enum" NOT NULL,
        "external_id" character varying(100),
        "topic" character varying(60) NOT NULL,
        "resource" character varying(255) NOT NULL,
        "external_user_id" character varying(100) NOT NULL,
        "integration_id" uuid,
        "payload" jsonb NOT NULL,
        "received_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "processed_at" TIMESTAMP WITH TIME ZONE,
        "attempts" integer NOT NULL DEFAULT 0,
        "last_error" text,
        CONSTRAINT "PK_marketplace_notifications" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_marketplace_notifications_pending" ON "marketplace_notifications" ("received_at") WHERE "processed_at" IS NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_marketplace_notifications_external" ON "marketplace_notifications" ("provider", "external_id") WHERE "external_id" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "marketplace_notifications"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."UQ_marketplace_integrations_shop"`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_marketplace_integrations_shop" ON "marketplace_integrations" ("tenant_id", "provider", "external_shop_id") WHERE "external_shop_id" IS NOT NULL`,
    );
  }
}
