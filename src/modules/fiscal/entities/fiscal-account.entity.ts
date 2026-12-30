import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Tenant } from '../../tenants/entities/tenant.entity';
import { TaxClass } from './tax-class.entity';

export type FiscalCompanyType = 'matriz' | 'filial';
/** 1 Simples Nacional · 2 Simples com excesso de sublimite · 3 Regime normal · 4 MEI */
export type Crt = '1' | '2' | '3' | '4';
export type FiscalEnvironment = 'homologacao' | 'producao';

/** Conta da nota fiscal: um CNPJ emissor de NF-e/NFC-e do grupo. */
@Entity('fiscal_accounts')
@Index('UQ_fiscal_accounts_cnpj', ['groupId', 'cnpj'], { unique: true })
export class FiscalAccount extends BaseEntity {
  @Column({ type: 'uuid', name: 'group_id' })
  groupId: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'group_id',
    foreignKeyConstraintName: 'FK_fiscal_accounts_group',
  })
  group: Tenant;

  /** Empresa do Synk que corresponde a este CNPJ (opcional) */
  @Column({ type: 'uuid', name: 'company_id', nullable: true })
  companyId: string | null;

  @ManyToOne(() => Tenant, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({
    name: 'company_id',
    foreignKeyConstraintName: 'FK_fiscal_accounts_company',
  })
  company: Tenant | null;

  @Column({ type: 'varchar', length: 150, name: 'razao_social' })
  razaoSocial: string;

  @Column({
    type: 'varchar',
    length: 150,
    name: 'nome_fantasia',
    nullable: true,
  })
  nomeFantasia: string | null;

  /** Só dígitos */
  @Column({ type: 'varchar', length: 14 })
  cnpj: string;

  @Column({ type: 'varchar', length: 10, default: 'matriz' })
  tipo: FiscalCompanyType;

  @Column({ type: 'varchar', length: 2, default: '1' })
  crt: Crt;

  @Column({ type: 'varchar', length: 20 })
  ie: string;

  @Column({ type: 'varchar', length: 20, nullable: true })
  im: string | null;

  @Column({ type: 'varchar', length: 150 })
  email: string;

  @Column({ type: 'varchar', length: 20, nullable: true })
  telefone: string | null;

  /** Imagem em data URL (até ~200 KB) */
  @Column({ type: 'text', nullable: true, select: false })
  logo: string | null;

  /** Regime tributário IBS/CBS (reforma tributária) configurado */
  @Column({ type: 'boolean', name: 'ibs_cbs', default: false })
  ibsCbs: boolean;

  @Column({ type: 'varchar', length: 9, default: '' })
  cep: string;

  @Column({ type: 'varchar', length: 150, default: '' })
  logradouro: string;

  @Column({ type: 'varchar', length: 20, default: '' })
  numero: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  complemento: string | null;

  @Column({ type: 'varchar', length: 100, default: '' })
  bairro: string;

  @Column({ type: 'varchar', length: 100, default: '' })
  cidade: string;

  @Column({ type: 'varchar', length: 2, default: '' })
  uf: string;

  /** Código IBGE do município (7 dígitos) */
  @Column({
    type: 'varchar',
    length: 7,
    name: 'codigo_municipio',
    nullable: true,
  })
  codigoMunicipio: string | null;

  @Column({ type: 'varchar', length: 12, default: 'homologacao' })
  ambiente: FiscalEnvironment;

  @Column({ type: 'int', name: 'nfe_serie', default: 1 })
  nfeSerie: number;

  @Column({ type: 'int', name: 'nfe_proximo_numero', default: 1 })
  nfeProximoNumero: number;

  @Column({ type: 'int', name: 'nfce_serie', default: 1 })
  nfceSerie: number;

  @Column({ type: 'int', name: 'nfce_proximo_numero', default: 1 })
  nfceProximoNumero: number;

  @Column({ type: 'varchar', length: 10, name: 'nfce_csc_id', nullable: true })
  nfceCscId: string | null;

  /** CSC da NFC-e, criptografado */
  @Column({ type: 'text', name: 'nfce_csc', nullable: true, select: false })
  nfceCsc: string | null;

  /** Certificado A1 (.pfx em base64), criptografado */
  @Column({ type: 'text', name: 'cert_pfx', nullable: true, select: false })
  certPfx: string | null;

  /** Senha do certificado, criptografada */
  @Column({
    type: 'text',
    name: 'cert_password',
    nullable: true,
    select: false,
  })
  certPassword: string | null;

  @Column({
    type: 'varchar',
    length: 255,
    name: 'cert_subject',
    nullable: true,
  })
  certSubject: string | null;

  @Column({ type: 'varchar', length: 14, name: 'cert_cnpj', nullable: true })
  certCnpj: string | null;

  @Column({ type: 'timestamptz', name: 'cert_valid_from', nullable: true })
  certValidFrom: Date | null;

  @Column({ type: 'timestamptz', name: 'cert_valid_to', nullable: true })
  certValidTo: Date | null;

  @Column({ type: 'uuid', name: 'default_tax_class_id', nullable: true })
  defaultTaxClassId: string | null;

  @ManyToOne(() => TaxClass, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({
    name: 'default_tax_class_id',
    foreignKeyConstraintName: 'FK_fiscal_accounts_tax_class',
  })
  defaultTaxClass: TaxClass | null;

  @Column({ type: 'boolean', default: true })
  active: boolean;
}
