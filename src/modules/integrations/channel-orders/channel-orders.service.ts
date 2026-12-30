import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { MarketplaceProvider } from '../../../core/enums/enums';
import { Order } from '../../orders/entities/order.entity';
import { MarketplaceIntegration } from '../entities/marketplace-integration.entity';
import { MlApiError } from '../mercado-livre/ml-http';
import { MlSyncService } from '../mercado-livre/ml-sync.service';

/** Ações sobre pedidos que vieram de um canal: etiquetas e atualização. */
@Injectable()
export class ChannelOrdersService {
  constructor(
    @InjectRepository(Order) private readonly orders: Repository<Order>,
    @InjectRepository(MarketplaceIntegration)
    private readonly integrations: Repository<MarketplaceIntegration>,
    private readonly mlSync: MlSyncService,
  ) {}

  /** Etiquetas de envio dos pedidos (uma conta do ML por vez). */
  async labels(tenantId: string, orderIds: string[], format: 'pdf' | 'zpl') {
    const orders = await this.orders.findBy({ tenantId, id: In(orderIds) });
    if (orders.length !== new Set(orderIds).size)
      throw new NotFoundException('Pedido não encontrado');

    const accounts = new Set(orders.map((o) => o.originIntegrationId));
    if (accounts.size > 1 || accounts.has(null))
      throw new BadRequestException(
        'Selecione pedidos de uma mesma conta do Mercado Livre por vez.',
      );
    const row = await this.ownedMlAccount(tenantId, [...accounts][0]!);

    const shipments = orders.map((o) => o.channelData?.shipment);
    const missing = orders.filter((_, i) => !shipments[i]?.id);
    if (missing.length)
      throw new BadRequestException(
        `O pedido #${missing[0].numero} não tem envio pelo Mercado Envios.`,
      );
    const notReady = orders.filter(
      (o) => !['imprimir', 'retirada'].includes(o.etapa ?? ''),
    );
    if (notReady.length)
      throw new BadRequestException(
        `A etiqueta do pedido #${notReady[0].numero} ainda não está liberada pelo Mercado Livre.`,
      );

    try {
      const file = await this.mlSync.labels(
        row,
        shipments.map((s) => s!.id),
        format,
      );
      const ext = file.contentType.includes('pdf')
        ? 'pdf'
        : file.contentType.includes('zip')
          ? 'zip'
          : 'txt';
      return {
        fileName: `etiquetas-${new Date().toISOString().slice(0, 10)}.${ext}`,
        contentType: file.contentType,
        base64: file.data.toString('base64'),
      };
    } catch (err) {
      if (err instanceof MlApiError)
        throw new BadRequestException(
          `O Mercado Livre não liberou a etiqueta: ${err.message}`,
        );
      throw err;
    }
  }

  /** Busca de novo o pedido no canal (status, envio, rastreio). */
  async refresh(tenantId: string, orderId: string) {
    const order = await this.orders.findOneBy({ tenantId, id: orderId });
    if (!order?.originIntegrationId || !order.channelData)
      throw new NotFoundException('Pedido do canal não encontrado');
    const row = await this.ownedMlAccount(tenantId, order.originIntegrationId);
    await this.mlSync.refreshOrder(row, order.channelData.orderId);
    return { ok: true };
  }

  private async ownedMlAccount(tenantId: string, id: string) {
    const row = await this.integrations.findOneBy({ id, tenantId });
    if (!row || row.provider !== MarketplaceProvider.MERCADO_LIVRE)
      throw new BadRequestException(
        'Etiquetas e atualização estão disponíveis para pedidos do Mercado Livre.',
      );
    return row;
  }
}
