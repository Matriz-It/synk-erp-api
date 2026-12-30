import {
  Column,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Tenant } from '../../tenants/entities/tenant.entity';

export interface FiscalSettingsData {
  /** Emitir a NF-e sozinho quando o pedido do canal for pago */
  autoIssueOnPaid: boolean;
  /** Enviar o XML da NF-e ao marketplace (libera a etiqueta no ML) */
  sendToMarketplace: boolean;
  /** Mandar o DANFE por e-mail ao comprador */
  emailBuyer: boolean;
  /** Formato do DANFE */
  danfeFormat: 'retrato' | 'simplificado';
  /** Texto padrão das informações complementares */
  defaultInfo: string;
  /** Não emitir para pedidos com valor abaixo de (0 = sem limite) */
  minOrderValue: number;
}

export const DEFAULT_FISCAL_SETTINGS: FiscalSettingsData = {
  autoIssueOnPaid: false,
  sendToMarketplace: true,
  emailBuyer: false,
  danfeFormat: 'simplificado',
  defaultInfo: '',
  minOrderValue: 0,
};

/** Configuração geral da emissão, uma por grupo de empresas. */
@Entity('fiscal_settings')
export class FiscalSettings {
  @PrimaryColumn({ type: 'uuid', name: 'group_id' })
  groupId: string;

  @OneToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'group_id',
    foreignKeyConstraintName: 'FK_fiscal_settings_group',
  })
  group: Tenant;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt: Date;

  @Column({ type: 'jsonb', default: () => "'{}'" })
  settings: Partial<FiscalSettingsData>;
}
