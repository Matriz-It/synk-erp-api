import { MarketplaceIntegration } from '../../integrations/entities/marketplace-integration.entity';
import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
} from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { OrderStatus } from '../../../core/enums/enums';
import { Client } from '../../clients/entities/client.entity';
import { Tenant } from '../../tenants/entities/tenant.entity';
import { OrderItem } from './order-item.entity';
import type { OrderChannelData, OrderStage } from '../channel-data';

@Entity('orders')
@Index('IDX_orders_tenant_etapa', ['tenantId', 'etapa'])
export class Order extends BaseEntity {
  @Column()
  numero: number;

  @Column({ name: 'client_id', nullable: true, type: 'uuid' })
  clientId: string | null;

  @ManyToOne(() => Client, { nullable: true })
  @JoinColumn({ name: 'client_id' })
  client: Client;

  @Column({ type: 'enum', enum: OrderStatus, default: OrderStatus.PENDENTE })
  status: OrderStatus;

  @Column({ type: 'text', nullable: true })
  obs: string | null;

  @Column({
    name: 'desconto_global',
    type: 'decimal',
    precision: 12,
    scale: 2,
    default: 0,
    transformer: { to: (v: number) => v, from: (v: string) => parseFloat(v) },
  })
  descontoGlobal: number;

  @Column({
    type: 'varchar',
    name: 'forma_pagamento',
    length: 50,
    nullable: true,
  })
  formaPagamento: string | null;

  @Column({
    type: 'varchar',
    name: 'data_pagamento',
    length: 10,
    nullable: true,
  })
  dataPagamento: string | null;

  @Column({ type: 'varchar', name: 'concluido_em', length: 10, nullable: true })
  concluidoEm: string | null;

  /** Canal de venda de onde o pedido veio (null = criado no Synk) */
  @Column({ name: 'origin_integration_id', type: 'uuid', nullable: true })
  originIntegrationId: string | null;

  @ManyToOne(() => MarketplaceIntegration, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({
    name: 'origin_integration_id',
    foreignKeyConstraintName: 'FK_orders_origin_integration',
  })
  originIntegration: MarketplaceIntegration | null;

  /** Nome do canal no momento da importação (ex.: "Líriou") */
  @Column({
    name: 'origin_label',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  originLabel: string | null;

  /** Número do pedido no canal (o que o cliente vê) */
  @Column({
    name: 'origin_number',
    type: 'varchar',
    length: 60,
    nullable: true,
  })
  originNumber: string | null;

  /** Etapa no fluxo de expedição (só pedidos de canais com envio) */
  @Column({ type: 'varchar', length: 20, nullable: true })
  etapa: OrderStage | null;

  /** Dados do canal: comprador, envio, rastreio, itens como vieram */
  @Column({ name: 'channel_data', type: 'jsonb', nullable: true })
  channelData: OrderChannelData | null;

  @Column({ name: 'tenant_id' })
  tenantId: string;

  @ManyToOne(() => Tenant)
  @JoinColumn({ name: 'tenant_id' })
  tenant: Tenant;

  @OneToMany(() => OrderItem, (item) => item.order, { cascade: true })
  items: OrderItem[];
}
