import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSegmentsAndUserTenants1796000000000 implements MigrationInterface {
  name = 'AddSegmentsAndUserTenants1796000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Novos segmentos
    await queryRunner.query(
      `ALTER TYPE "public"."tenants_segmento_enum" ADD VALUE IF NOT EXISTS 'ecommerce'`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."tenants_segmento_enum" ADD VALUE IF NOT EXISTS 'logistica'`,
    );

    // Vínculo usuário ↔ empresas adicionais (troca de empresa)
    await queryRunner.query(
      `DO $$ BEGIN
         CREATE TYPE "public"."user_tenants_role_enum" AS ENUM('proprietario', 'admin', 'financeiro', 'vendedor', 'user');
       EXCEPTION WHEN duplicate_object THEN NULL;
       END $$`,
    );
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "user_tenants" (
        "id"         uuid                     NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "user_id"    uuid                     NOT NULL,
        "tenant_id"  uuid                     NOT NULL,
        "role"       "public"."user_tenants_role_enum" NOT NULL DEFAULT 'proprietario',
        CONSTRAINT "PK_user_tenants" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_user_tenants_user_tenant" UNIQUE ("user_id", "tenant_id"),
        CONSTRAINT "FK_user_tenants_user"
          FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_user_tenants_tenant"
          FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "user_tenants"`);
    await queryRunner.query(
      `DROP TYPE IF EXISTS "public"."user_tenants_role_enum"`,
    );
    // Valores de enum não podem ser removidos no Postgres sem recriar o tipo;
    // 'ecommerce' e 'logistica' permanecem em tenants_segmento_enum.
  }
}
