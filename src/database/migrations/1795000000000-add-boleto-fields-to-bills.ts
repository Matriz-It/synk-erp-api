import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddBoletoFieldsToBills1795000000000 implements MigrationInterface {
  name = 'AddBoletoFieldsToBills1795000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DO $$ BEGIN
         CREATE TYPE "public"."bills_origem_enum" AS ENUM('manual', 'boleto');
       EXCEPTION WHEN duplicate_object THEN NULL;
       END $$`,
    );
    await queryRunner.query(
      `ALTER TABLE "bills" ADD COLUMN IF NOT EXISTS "codigo_barras" character varying(44)`,
    );
    await queryRunner.query(
      `ALTER TABLE "bills" ADD COLUMN IF NOT EXISTS "banco" character varying(3)`,
    );
    await queryRunner.query(
      `ALTER TABLE "bills" ADD COLUMN IF NOT EXISTS "origem" "public"."bills_origem_enum" NOT NULL DEFAULT 'manual'`,
    );
    await queryRunner.query(
      `DO $$ BEGIN
         ALTER TABLE "bills" ADD CONSTRAINT "UQ_bills_codigo_barras_tenant" UNIQUE ("codigo_barras", "tenant_id");
       EXCEPTION WHEN duplicate_object THEN NULL;
       END $$`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "bills" DROP CONSTRAINT IF EXISTS "UQ_bills_codigo_barras_tenant"`,
    );
    await queryRunner.query(`ALTER TABLE "bills" DROP COLUMN IF EXISTS "origem"`);
    await queryRunner.query(`ALTER TABLE "bills" DROP COLUMN IF EXISTS "banco"`);
    await queryRunner.query(`ALTER TABLE "bills" DROP COLUMN IF EXISTS "codigo_barras"`);
    await queryRunner.query(`DROP TYPE IF EXISTS "public"."bills_origem_enum"`);
  }
}
