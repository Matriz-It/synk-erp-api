import { MigrationInterface, QueryRunner } from 'typeorm';
import { DEFAULT_PLANS } from '../../modules/plans/plans.seed';

/**
 * Planos editáveis pelo painel admin.
 *
 * - Cria a tabela `plans` com os planos iniciais (Gratuito, Avançado,
 *   Profissional, Empresarial, Personalizado).
 * - `tenants.plan` (enum fixo) vira `plan_code` + ciclo de cobrança, preço e
 *   limites negociados, isenção e empresa principal.
 * - Empresas existentes mantêm o valor que pagavam: pro → Avançado a R$ 80,
 *   business → Profissional a R$ 189, personalizado → Personalizado a R$ 349
 *   (preço negociado, ajustável no admin).
 * - Empresas criadas pelo seletor viram filhas da empresa de origem do dono.
 */
export class PlansCatalog1799000000000 implements MigrationInterface {
  name = 'PlansCatalog1799000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // ── plans ──────────────────────────────────────────────────────────────
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "plans" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "code" character varying(40) NOT NULL,
        "name" character varying(60) NOT NULL,
        "description" character varying(160) NOT NULL DEFAULT '',
        "sort_order" integer NOT NULL DEFAULT 0,
        "active" boolean NOT NULL DEFAULT true,
        "highlight" boolean NOT NULL DEFAULT false,
        "is_custom" boolean NOT NULL DEFAULT false,
        "price_monthly" numeric(12,2),
        "price_semiannual" numeric(12,2),
        "price_annual" numeric(12,2),
        "limits" jsonb NOT NULL DEFAULT '{}',
        "features" jsonb NOT NULL DEFAULT '[]',
        CONSTRAINT "UQ_plans_code" UNIQUE ("code"),
        CONSTRAINT "PK_plans" PRIMARY KEY ("id")
      )
    `);
    for (const p of DEFAULT_PLANS) {
      await queryRunner.query(
        `INSERT INTO "plans" ("code","name","description","sort_order","highlight","is_custom",
           "price_monthly","price_semiannual","price_annual","limits","features")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb)
         ON CONFLICT ("code") DO NOTHING`,
        [
          p.code,
          p.name,
          p.description,
          p.sortOrder,
          p.highlight,
          p.isCustom,
          p.priceMonthly,
          p.priceSemiannual,
          p.priceAnnual,
          JSON.stringify(p.limits),
          JSON.stringify(p.features),
        ],
      );
    }

    // ── enum de ciclo ──────────────────────────────────────────────────────
    for (const type of [
      'tenants_billing_cycle_enum',
      'faturas_billing_cycle_enum',
    ]) {
      await queryRunner.query(`
        DO $$ BEGIN
          CREATE TYPE "public"."${type}" AS ENUM ('mensal', 'semestral', 'anual');
        EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      `);
    }

    // ── tenants ────────────────────────────────────────────────────────────
    await queryRunner.query(`
      ALTER TABLE "tenants"
        ADD COLUMN IF NOT EXISTS "plan_code" character varying(40) NOT NULL DEFAULT 'gratuito',
        ADD COLUMN IF NOT EXISTS "billing_cycle" "public"."tenants_billing_cycle_enum" NOT NULL DEFAULT 'mensal',
        ADD COLUMN IF NOT EXISTS "custom_monthly_price" numeric(12,2),
        ADD COLUMN IF NOT EXISTS "custom_limits" jsonb,
        ADD COLUMN IF NOT EXISTS "billing_exempt" boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "parent_tenant_id" uuid
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_tenants_parent" ON "tenants" ("parent_tenant_id")`,
    );

    const hasOldPlan = await queryRunner.hasColumn('tenants', 'plan');
    if (hasOldPlan) {
      // Mantém o valor que cada empresa já pagava, como preço negociado.
      await queryRunner.query(`
        UPDATE "tenants" SET
          "plan_code" = CASE "plan"::text
            WHEN 'pro' THEN 'avancado'
            WHEN 'business' THEN 'profissional'
            WHEN 'personalizado' THEN 'personalizado'
            ELSE 'gratuito' END,
          "custom_monthly_price" = CASE "plan"::text
            WHEN 'pro' THEN 80
            WHEN 'business' THEN 189
            WHEN 'personalizado' THEN 349
            ELSE NULL END
      `);
      await queryRunner.query(`ALTER TABLE "tenants" DROP COLUMN "plan"`);
      await queryRunner.query(
        `DROP TYPE IF EXISTS "public"."tenants_plan_enum"`,
      );
    }

    // Empresas criadas pelo seletor: filhas da empresa de origem de quem criou.
    await queryRunner.query(`
      UPDATE "tenants" t SET "parent_tenant_id" = u."tenant_id"
      FROM "user_tenants" ut
      JOIN "users" u ON u."id" = ut."user_id"
      WHERE ut."tenant_id" = t."id"
        AND ut."role"::text = 'proprietario'
        AND u."tenant_id" <> t."id"
        AND t."parent_tenant_id" IS NULL
    `);

    // ── faturas ────────────────────────────────────────────────────────────
    await queryRunner.query(`
      ALTER TABLE "faturas"
        ADD COLUMN IF NOT EXISTS "plan_code" character varying(40),
        ADD COLUMN IF NOT EXISTS "billing_cycle" "public"."faturas_billing_cycle_enum"
    `);
    // Filhas não são cobradas: a cobrança fica na principal.
    await queryRunner.query(`
      UPDATE "faturas" SET "status" = 'cancelado'
      WHERE "status" = 'pendente'
        AND "tenant_id" IN (SELECT "id" FROM "tenants" WHERE "parent_tenant_id" IS NOT NULL)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "faturas" DROP COLUMN IF EXISTS "billing_cycle", DROP COLUMN IF EXISTS "plan_code"
    `);

    await queryRunner.query(`
      DO $$ BEGIN
        CREATE TYPE "public"."tenants_plan_enum" AS ENUM ('pro', 'business', 'personalizado');
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);
    await queryRunner.query(`
      ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "plan" "public"."tenants_plan_enum" NOT NULL DEFAULT 'pro'
    `);
    await queryRunner.query(`
      UPDATE "tenants" SET "plan" = (CASE "plan_code"
        WHEN 'profissional' THEN 'business'
        WHEN 'empresarial' THEN 'business'
        WHEN 'personalizado' THEN 'personalizado'
        ELSE 'pro' END)::"public"."tenants_plan_enum"
    `);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_tenants_parent"`);
    await queryRunner.query(`
      ALTER TABLE "tenants"
        DROP COLUMN IF EXISTS "parent_tenant_id",
        DROP COLUMN IF EXISTS "billing_exempt",
        DROP COLUMN IF EXISTS "custom_limits",
        DROP COLUMN IF EXISTS "custom_monthly_price",
        DROP COLUMN IF EXISTS "billing_cycle",
        DROP COLUMN IF EXISTS "plan_code"
    `);
    await queryRunner.query(
      `DROP TYPE IF EXISTS "public"."faturas_billing_cycle_enum"`,
    );
    await queryRunner.query(
      `DROP TYPE IF EXISTS "public"."tenants_billing_cycle_enum"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "plans"`);
  }
}
