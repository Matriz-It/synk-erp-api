import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Configurações fiscais do grupo de empresas (vale para todas as empresas):
 * - contas de NF-e (um CNPJ emissor cada), com série, certificado A1 e
 *   endereço;
 * - classes de impostos (regras fiscais padrão da emissão);
 * - lojas associadas a cada conta (contas de integração e as vendas feitas
 *   no próprio Synk de cada empresa);
 * - configuração geral da emissão.
 *
 * O grupo é a empresa principal (`tenants.parent_tenant_id` nulo).
 */
export class FiscalAccounts1804000000000 implements MigrationInterface {
  name = 'FiscalAccounts1804000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "tax_classes" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "group_id" uuid NOT NULL,
        "codigo" SERIAL,
        "nome" character varying(100) NOT NULL,
        "regime" character varying(20) NOT NULL DEFAULT 'simples',
        "natureza_operacao" character varying(60) NOT NULL DEFAULT 'Venda de mercadoria',
        "cfop_estadual" character varying(4) NOT NULL DEFAULT '5102',
        "cfop_interestadual" character varying(4) NOT NULL DEFAULT '6102',
        "origem" character varying(1) NOT NULL DEFAULT '0',
        "icms_cst" character varying(3) NOT NULL DEFAULT '102',
        "icms_aliquota" numeric(5,2) NOT NULL DEFAULT 0,
        "pis_cst" character varying(2) NOT NULL DEFAULT '49',
        "pis_aliquota" numeric(5,2) NOT NULL DEFAULT 0,
        "cofins_cst" character varying(2) NOT NULL DEFAULT '49',
        "cofins_aliquota" numeric(5,2) NOT NULL DEFAULT 0,
        "ipi_cst" character varying(2),
        "ipi_aliquota" numeric(5,2) NOT NULL DEFAULT 0,
        "info_complementar" text,
        CONSTRAINT "PK_tax_classes" PRIMARY KEY ("id"),
        CONSTRAINT "FK_tax_classes_group" FOREIGN KEY ("group_id") REFERENCES "tenants"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_tax_classes_group" ON "tax_classes" ("group_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "fiscal_accounts" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "group_id" uuid NOT NULL,
        "company_id" uuid,
        "razao_social" character varying(150) NOT NULL,
        "nome_fantasia" character varying(150),
        "cnpj" character varying(14) NOT NULL,
        "tipo" character varying(10) NOT NULL DEFAULT 'matriz',
        "crt" character varying(2) NOT NULL DEFAULT '1',
        "ie" character varying(20) NOT NULL,
        "im" character varying(20),
        "email" character varying(150) NOT NULL,
        "telefone" character varying(20),
        "logo" text,
        "ibs_cbs" boolean NOT NULL DEFAULT false,
        "cep" character varying(9) NOT NULL DEFAULT '',
        "logradouro" character varying(150) NOT NULL DEFAULT '',
        "numero" character varying(20) NOT NULL DEFAULT '',
        "complemento" character varying(100),
        "bairro" character varying(100) NOT NULL DEFAULT '',
        "cidade" character varying(100) NOT NULL DEFAULT '',
        "uf" character varying(2) NOT NULL DEFAULT '',
        "codigo_municipio" character varying(7),
        "ambiente" character varying(12) NOT NULL DEFAULT 'homologacao',
        "nfe_serie" integer NOT NULL DEFAULT 1,
        "nfe_proximo_numero" integer NOT NULL DEFAULT 1,
        "nfce_serie" integer NOT NULL DEFAULT 1,
        "nfce_proximo_numero" integer NOT NULL DEFAULT 1,
        "nfce_csc_id" character varying(10),
        "nfce_csc" text,
        "cert_pfx" text,
        "cert_password" text,
        "cert_subject" character varying(255),
        "cert_cnpj" character varying(14),
        "cert_valid_from" TIMESTAMP WITH TIME ZONE,
        "cert_valid_to" TIMESTAMP WITH TIME ZONE,
        "default_tax_class_id" uuid,
        "active" boolean NOT NULL DEFAULT true,
        CONSTRAINT "PK_fiscal_accounts" PRIMARY KEY ("id"),
        CONSTRAINT "FK_fiscal_accounts_group" FOREIGN KEY ("group_id") REFERENCES "tenants"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_fiscal_accounts_company" FOREIGN KEY ("company_id") REFERENCES "tenants"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_fiscal_accounts_tax_class" FOREIGN KEY ("default_tax_class_id") REFERENCES "tax_classes"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_fiscal_accounts_cnpj" ON "fiscal_accounts" ("group_id", "cnpj")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "fiscal_store_links" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "fiscal_account_id" uuid NOT NULL,
        "integration_id" uuid,
        "company_id" uuid,
        "product_value" character varying(20) NOT NULL DEFAULT 'nfe_total',
        CONSTRAINT "PK_fiscal_store_links" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_fiscal_store_links_target" CHECK (("integration_id" IS NULL) <> ("company_id" IS NULL)),
        CONSTRAINT "FK_fiscal_store_links_account" FOREIGN KEY ("fiscal_account_id") REFERENCES "fiscal_accounts"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_fiscal_store_links_integration" FOREIGN KEY ("integration_id") REFERENCES "marketplace_integrations"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_fiscal_store_links_company" FOREIGN KEY ("company_id") REFERENCES "tenants"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_fiscal_store_links_integration" ON "fiscal_store_links" ("integration_id") WHERE "integration_id" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_fiscal_store_links_company" ON "fiscal_store_links" ("company_id") WHERE "company_id" IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "fiscal_settings" (
        "group_id" uuid NOT NULL,
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "settings" jsonb NOT NULL DEFAULT '{}',
        CONSTRAINT "PK_fiscal_settings" PRIMARY KEY ("group_id"),
        CONSTRAINT "FK_fiscal_settings_group" FOREIGN KEY ("group_id") REFERENCES "tenants"("id") ON DELETE CASCADE
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "fiscal_settings"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "fiscal_store_links"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "fiscal_accounts"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "tax_classes"`);
  }
}
