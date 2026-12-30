import {
  Column,
  Entity,
  Generated,
  Index,
  JoinColumn,
  ManyToOne,
} from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Tenant } from '../../tenants/entities/tenant.entity';
import { decimal } from './decimal';

export type TaxRegime = 'simples' | 'normal';

/** Regras fiscais padrão de uma emissão (CFOP, CST/CSOSN, alíquotas). */
@Entity('tax_classes')
@Index('IDX_tax_classes_group', ['groupId'])
export class TaxClass extends BaseEntity {
  /** Empresa principal do grupo */
  @Column({ type: 'uuid', name: 'group_id' })
  groupId: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'group_id',
    foreignKeyConstraintName: 'FK_tax_classes_group',
  })
  group: Tenant;

  /** Código curto exibido na tela */
  @Column({ type: 'int' })
  @Generated('increment')
  codigo: number;

  @Column({ type: 'varchar', length: 100 })
  nome: string;

  @Column({ type: 'varchar', length: 20, default: 'simples' })
  regime: TaxRegime;

  @Column({
    type: 'varchar',
    length: 60,
    name: 'natureza_operacao',
    default: 'Venda de mercadoria',
  })
  naturezaOperacao: string;

  @Column({
    type: 'varchar',
    length: 4,
    name: 'cfop_estadual',
    default: '5102',
  })
  cfopEstadual: string;

  @Column({
    type: 'varchar',
    length: 4,
    name: 'cfop_interestadual',
    default: '6102',
  })
  cfopInterestadual: string;

  @Column({ type: 'varchar', length: 1, default: '0' })
  origem: string;

  /** CSOSN (Simples) ou CST do ICMS */
  @Column({ type: 'varchar', length: 3, name: 'icms_cst', default: '102' })
  icmsCst: string;

  @Column({
    type: 'decimal',
    precision: 5,
    scale: 2,
    name: 'icms_aliquota',
    default: 0,
    transformer: decimal,
  })
  icmsAliquota: number;

  @Column({ type: 'varchar', length: 2, name: 'pis_cst', default: '49' })
  pisCst: string;

  @Column({
    type: 'decimal',
    precision: 5,
    scale: 2,
    name: 'pis_aliquota',
    default: 0,
    transformer: decimal,
  })
  pisAliquota: number;

  @Column({ type: 'varchar', length: 2, name: 'cofins_cst', default: '49' })
  cofinsCst: string;

  @Column({
    type: 'decimal',
    precision: 5,
    scale: 2,
    name: 'cofins_aliquota',
    default: 0,
    transformer: decimal,
  })
  cofinsAliquota: number;

  @Column({ type: 'varchar', length: 2, name: 'ipi_cst', nullable: true })
  ipiCst: string | null;

  @Column({
    type: 'decimal',
    precision: 5,
    scale: 2,
    name: 'ipi_aliquota',
    default: 0,
    transformer: decimal,
  })
  ipiAliquota: number;

  @Column({ type: 'text', name: 'info_complementar', nullable: true })
  infoComplementar: string | null;
}
