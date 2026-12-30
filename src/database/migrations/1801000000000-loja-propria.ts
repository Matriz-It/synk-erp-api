import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Canal "Site próprio" (ex.: Líriou): a conexão é por URL da API da loja +
 * chave de integração (guardada em access_token), e a loja assina os
 * webhooks com um segredo gerado pelo Synk.
 */
export class LojaPropria1801000000000 implements MigrationInterface {
  name = 'LojaPropria1801000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."marketplace_provider_enum" ADD VALUE IF NOT EXISTS 'loja_propria'`,
    );
    await queryRunner.query(
      `ALTER TABLE "marketplace_integrations" ADD COLUMN IF NOT EXISTS "api_url" character varying(500)`,
    );
    await queryRunner.query(
      `ALTER TABLE "marketplace_integrations" ADD COLUMN IF NOT EXISTS "webhook_secret" text`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // O Postgres não remove valores de enum: 'loja_propria' continua no tipo.
    await queryRunner.query(
      `DELETE FROM "marketplace_notifications" WHERE "provider" = 'loja_propria'`,
    );
    await queryRunner.query(
      `DELETE FROM "marketplace_integrations" WHERE "provider" = 'loja_propria'`,
    );
    await queryRunner.query(
      `ALTER TABLE "marketplace_integrations" DROP COLUMN IF EXISTS "webhook_secret"`,
    );
    await queryRunner.query(
      `ALTER TABLE "marketplace_integrations" DROP COLUMN IF EXISTS "api_url"`,
    );
  }
}
