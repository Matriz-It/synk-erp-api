import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddMarketplaceIntegrations1797000000000 implements MigrationInterface {
  name = 'AddMarketplaceIntegrations1797000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DO $$ BEGIN
         CREATE TYPE "public"."marketplace_provider_enum" AS ENUM('mercado_livre', 'shopee', 'tiktok_shop');
       EXCEPTION WHEN duplicate_object THEN NULL;
       END $$`,
    );
    await queryRunner.query(
      `DO $$ BEGIN
         CREATE TYPE "public"."marketplace_integration_status_enum" AS ENUM('disconnected', 'connected', 'error');
       EXCEPTION WHEN duplicate_object THEN NULL;
       END $$`,
    );
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "marketplace_integrations" (
        "id"               uuid                     NOT NULL DEFAULT uuid_generate_v4(),
        "created_at"       TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at"       TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "tenant_id"        uuid                     NOT NULL,
        "provider"         "public"."marketplace_provider_enum" NOT NULL,
        "status"           "public"."marketplace_integration_status_enum" NOT NULL DEFAULT 'disconnected',
        "shop_name"        character varying(150),
        "external_shop_id" character varying(100),
        "access_token"     text,
        "refresh_token"    text,
        "token_expires_at" TIMESTAMP WITH TIME ZONE,
        "settings"         jsonb NOT NULL DEFAULT '{"importOrders":true,"syncStock":true,"syncPrices":false,"autoIssueNfe":false,"stockSafetyMargin":0,"priceAdjustmentPercent":0}',
        "connected_at"     TIMESTAMP WITH TIME ZONE,
        "last_sync_at"     TIMESTAMP WITH TIME ZONE,
        "last_error"       text,
        CONSTRAINT "PK_marketplace_integrations" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_marketplace_integrations_tenant_provider" UNIQUE ("tenant_id", "provider"),
        CONSTRAINT "FK_marketplace_integrations_tenant"
          FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "marketplace_integrations"`);
    await queryRunner.query(
      `DROP TYPE IF EXISTS "public"."marketplace_integration_status_enum"`,
    );
    await queryRunner.query(
      `DROP TYPE IF EXISTS "public"."marketplace_provider_enum"`,
    );
  }
}
