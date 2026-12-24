import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Várias contas por loja: remove a unicidade (empresa, loja), adiciona nome
 * e ativo por conta e passa a impedir só a mesma conta da loja duas vezes.
 */
export class MarketplaceIntegrationsMultiAccount1798000000000 implements MigrationInterface {
  name = 'MarketplaceIntegrationsMultiAccount1798000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "marketplace_integrations" DROP CONSTRAINT IF EXISTS "UQ_marketplace_integrations_tenant_provider"`,
    );
    await queryRunner.query(
      `ALTER TABLE "marketplace_integrations" ADD COLUMN IF NOT EXISTS "description" character varying(100) NOT NULL DEFAULT ''`,
    );
    await queryRunner.query(
      `ALTER TABLE "marketplace_integrations" ADD COLUMN IF NOT EXISTS "active" boolean NOT NULL DEFAULT true`,
    );
    await queryRunner.query(`
      UPDATE "marketplace_integrations" SET "description" = CASE "provider"
        WHEN 'mercado_livre' THEN 'Mercado Livre'
        WHEN 'shopee'        THEN 'Shopee'
        WHEN 'tiktok_shop'   THEN 'TikTok Shop'
      END
      WHERE "description" = ''
    `);
    // Os padrões passam a ser aplicados pela API (variam por loja)
    await queryRunner.query(
      `ALTER TABLE "marketplace_integrations" ALTER COLUMN "settings" SET DEFAULT '{}'`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_marketplace_integrations_tenant" ON "marketplace_integrations" ("tenant_id")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_marketplace_integrations_shop" ON "marketplace_integrations" ("tenant_id", "provider", "external_shop_id") WHERE "external_shop_id" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_marketplace_integrations_shop"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_marketplace_integrations_tenant"`,
    );
    await queryRunner.query(
      `ALTER TABLE "marketplace_integrations" DROP COLUMN IF EXISTS "active"`,
    );
    await queryRunner.query(
      `ALTER TABLE "marketplace_integrations" DROP COLUMN IF EXISTS "description"`,
    );
    // Só volta a unicidade (empresa, loja) se não houver contas repetidas
    await queryRunner.query(`
      DO $$ BEGIN
        ALTER TABLE "marketplace_integrations"
          ADD CONSTRAINT "UQ_marketplace_integrations_tenant_provider" UNIQUE ("tenant_id", "provider");
      EXCEPTION WHEN unique_violation THEN NULL;
      END $$
    `);
  }
}
