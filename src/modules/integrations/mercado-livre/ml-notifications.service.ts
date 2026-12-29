import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { MarketplaceProvider } from '../../../core/enums/enums';
import { MarketplaceIntegration } from '../entities/marketplace-integration.entity';
import { MarketplaceNotification } from '../entities/marketplace-notification.entity';

/**
 * Recebe as notificações do Mercado Livre e as guarda para processamento.
 *
 * O ML espera resposta rápida e reenvia o que não recebeu 200; por isso aqui
 * só validamos e gravamos. O processamento de cada tópico (pedidos,
 * anúncios, perguntas…) lê a tabela depois.
 */
@Injectable()
export class MlNotificationsService {
  private readonly logger = new Logger(MlNotificationsService.name);

  constructor(
    private readonly config: ConfigService,
    @InjectRepository(MarketplaceNotification)
    private readonly repo: Repository<MarketplaceNotification>,
    @InjectRepository(MarketplaceIntegration)
    private readonly integrations: Repository<MarketplaceIntegration>,
  ) {}

  async receive(body: Record<string, unknown>): Promise<void> {
    const topic = str(body.topic);
    const resource = str(body.resource);
    const userId = str(body.user_id);
    const appId = str(body.application_id);
    if (!topic || !resource || !userId) return;

    // Notificação de outro app (ou forjada): ignora sem erro
    const clientId = this.config.get<string>('app.mercadoLivre.clientId');
    if (!clientId || appId !== clientId) {
      this.logger.warn(`Notificação ML ignorada: application_id ${appId}`);
      return;
    }

    const integration = await this.integrations.findOne({
      select: { id: true },
      where: {
        provider: MarketplaceProvider.MERCADO_LIVRE,
        externalShopId: userId,
      },
    });

    await this.repo
      .createQueryBuilder()
      .insert()
      .values(
        this.repo.create({
          provider: MarketplaceProvider.MERCADO_LIVRE,
          externalId: str(body._id),
          topic: topic.slice(0, 60),
          resource: resource.slice(0, 255),
          externalUserId: userId,
          integrationId: integration?.id ?? null,
          payload: body,
        }),
      )
      .orIgnore()
      .execute();
  }
}

function str(v: unknown): string | null {
  if (typeof v === 'string' && v) return v;
  if (typeof v === 'number') return String(v);
  return null;
}
