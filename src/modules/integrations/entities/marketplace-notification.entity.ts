import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { MarketplaceProvider } from '../../../core/enums/enums';

/**
 * Notificação recebida de um marketplace (webhook), guardada antes de
 * qualquer processamento. Serve de fila: o processamento lê as pendentes
 * (`processed_at` nulo), e nada se perde se o processamento falhar ou ainda
 * não existir para aquele tópico.
 */
@Entity('marketplace_notifications')
@Index('IDX_marketplace_notifications_pending', ['receivedAt'], {
  where: '"processed_at" IS NULL',
})
@Index('UQ_marketplace_notifications_external', ['provider', 'externalId'], {
  unique: true,
  where: '"external_id" IS NOT NULL',
})
export class MarketplaceNotification {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({
    type: 'enum',
    enum: MarketplaceProvider,
    enumName: 'marketplace_provider_enum',
  })
  provider: MarketplaceProvider;

  /** ID da notificação na plataforma (evita guardar a mesma duas vezes) */
  @Column({ type: 'varchar', length: 100, name: 'external_id', nullable: true })
  externalId: string | null;

  /** Ex.: orders_v2, items, questions, shipments, messages, claims */
  @Column({ type: 'varchar', length: 60 })
  topic: string;

  /** Recurso a consultar (ex.: /orders/123) */
  @Column({ type: 'varchar', length: 255 })
  resource: string;

  /** ID do vendedor na plataforma */
  @Column({ type: 'varchar', length: 100, name: 'external_user_id' })
  externalUserId: string;

  /** Conta do Synk dona do vendedor (null = vendedor não conectado) */
  @Column({ type: 'uuid', name: 'integration_id', nullable: true })
  integrationId: string | null;

  @Column({ type: 'jsonb' })
  payload: object;

  @CreateDateColumn({ type: 'timestamptz', name: 'received_at' })
  receivedAt: Date;

  @Column({ type: 'timestamptz', name: 'processed_at', nullable: true })
  processedAt: Date | null;

  @Column({ type: 'int', default: 0 })
  attempts: number;

  /** Depois de uma falha, só tenta de novo a partir daqui */
  @Column({ type: 'timestamptz', name: 'next_attempt_at', nullable: true })
  nextAttemptAt: Date | null;

  @Column({ type: 'text', name: 'last_error', nullable: true })
  lastError: string | null;
}
