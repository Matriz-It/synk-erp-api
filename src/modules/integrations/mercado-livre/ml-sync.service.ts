import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { MARKETPLACE_CATALOG } from '../../../core/constants/marketplace.constants';
import {
  ClienteTipo,
  IntegrationStatus,
  MarketplaceProvider,
  MovementType,
  OrderStatus,
  ProductCategory,
} from '../../../core/enums/enums';
import { Client } from '../../clients/entities/client.entity';
import { OrderChannelData, stageOf } from '../../orders/channel-data';
import { OrdersService } from '../../orders/orders.service';
import { ProductMovement } from '../../products/entities/product-movement.entity';
import { Product } from '../../products/entities/product.entity';
import {
  DEFAULT_INTEGRATION_SETTINGS,
  IntegrationSettings,
  MarketplaceIntegration,
} from '../entities/marketplace-integration.entity';
import {
  ListingMeta,
  MarketplaceLink,
  MarketplaceLinkKind,
} from '../entities/marketplace-link.entity';
import { MarketplaceNotification } from '../entities/marketplace-notification.entity';
import type {
  ProductImportSummary,
  StockSource,
} from '../loja-propria/loja-propria-sync.service';
import { MlClientService } from './ml-client.service';
import { MlApiError } from './ml-http';
import type {
  MlBillingInfo,
  MlItem,
  MlItemSearch,
  MlMultigetEntry,
  MlOrder,
  MlOrderItem,
  MlOrderSearch,
  MlShipment,
  MlVariation,
} from './ml-types';

/** Uma sincronização do ML por vez (entre instâncias da API) */
const SYNC_LOCK_KEY = 7_340_002;
const MAX_ATTEMPTS = 10;
/** Anúncios (ou variações) com estoque a enviar por rodada */
const STOCK_BATCH = 200;
/** Pedidos antigos trazidos na primeira sincronização (só os ainda em andamento) */
const BACKFILL_DAYS = 30;
const LIVE_STATUSES = ['active', 'paused'];

const money = (v: number | string | null | undefined): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};
const keyOf = (s: string) => s.trim().toLowerCase();
const brDate = (iso: string | null | undefined) =>
  iso
    ? new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Sao_Paulo',
      }).format(new Date(iso))
    : null;
const brl = (v: number) =>
  v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
/** Data no formato aceito pelos filtros de busca do ML */
const mlDate = (d: Date) => d.toISOString().replace('Z', '-00:00');

const PAYMENT_METHODS: Record<string, string> = {
  credit_card: 'cartao_credito',
  debit_card: 'cartao_debito',
  prepaid_card: 'cartao_debito',
  ticket: 'boleto',
  bank_transfer: 'pix',
  account_money: 'transferencia',
};

/** Erro de regra: a mensagem vai para o usuário */
class SyncError extends Error {}
class SkuConflictError extends SyncError {
  constructor(readonly sku: string) {
    super(
      `Há mais de um produto com o SKU ${sku} no Synk. Deixe só um e sincronize de novo.`,
    );
  }
}

/** Unidade vendável de um anúncio: o anúncio sem variação, ou cada variação */
interface ListingUnit {
  key: string;
  itemId: string;
  variationId: string | null;
  sku: string | null;
  title: string;
  variation: string | null;
  available: number;
  price: number;
  picture: string | null;
  meta: ListingMeta;
}

/**
 * Sincronização com o Mercado Livre. O Synk é o dono do estoque:
 * - cada anúncio (ou variação) é vinculado a um produto do Synk pelo SKU,
 *   criando o produto quando não existe;
 * - o saldo do Synk vai para os anúncios sempre que muda (menos no Full,
 *   cujo estoque fica no armazém do ML);
 * - vendas pagas entram como pedidos de venda, baixam o estoque e seguem o
 *   fluxo de expedição (emitir, imprimir etiqueta, retirada, enviado…).
 *
 * Os avisos do ML chegam pela fila (`marketplace_notifications`); uma
 * conferência periódica cobre avisos perdidos.
 */
@Injectable()
export class MlSyncService {
  private readonly logger = new Logger(MlSyncService.name);
  private busy = false;

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(MarketplaceIntegration)
    private readonly integrations: Repository<MarketplaceIntegration>,
    @InjectRepository(MarketplaceLink)
    private readonly links: Repository<MarketplaceLink>,
    @InjectRepository(MarketplaceNotification)
    private readonly notifications: Repository<MarketplaceNotification>,
    private readonly ml: MlClientService,
    private readonly orders: OrdersService,
  ) {}

  // ── Importação de anúncios ──────────────────────────────────

  /**
   * Vincula os anúncios ativos e pausados aos produtos do Synk pelo SKU,
   * criando os que faltam. `stockSource` decide o saldo dos produtos que já
   * existiam no Synk. Ao fim, envia o estoque e traz os pedidos recentes que
   * ainda estão em andamento.
   */
  async importListings(
    row: MarketplaceIntegration,
    stockSource: StockSource,
  ): Promise<ProductImportSummary> {
    if (row.status !== IntegrationStatus.CONNECTED || !row.externalShopId)
      throw new BadRequestException(
        'Conecte a conta do Mercado Livre antes de sincronizar.',
      );

    const summary = (await this.withLock(
      async () => {
        let items: MlItem[];
        try {
          items = await this.fetchSellerItems(row);
        } catch (err) {
          throw new BadRequestException(this.messageOf(err));
        }

        const summary: ProductImportSummary = {
          storeProducts: 0,
          kits: 0,
          linked: 0,
          created: 0,
          stockAdjusted: 0,
          conflicts: [],
          errors: [],
          stockManaged: false,
          stockError: null,
          full: 0,
        };
        const adjusted = new Set<string>();

        for (const item of items) {
          for (const unit of this.unitsOf(item)) {
            summary.storeProducts++;
            if (unit.meta.full) summary.full = (summary.full ?? 0) + 1;
            try {
              await this.ds.transaction(async (em) => {
                const result = await this.linkUnit(
                  em,
                  row,
                  unit,
                  stockSource,
                  adjusted,
                );
                summary.linked++;
                if (result === 'created') summary.created++;
                if (result === 'adjusted') summary.stockAdjusted++;
              });
            } catch (err) {
              const label = unit.sku ?? unit.key;
              if (err instanceof SkuConflictError)
                summary.conflicts.push(label);
              else
                summary.errors.push({
                  sku: label,
                  message: this.messageOf(err),
                });
            }
          }
        }

        const now = new Date();
        const fresh = await this.integrations.findOneByOrFail({ id: row.id });
        await this.integrations.update(row.id, {
          lastSyncAt: now,
          syncState: {
            ...fresh.syncState,
            ordersSince:
              fresh.syncState?.ordersSince ??
              new Date(
                now.getTime() - BACKFILL_DAYS * 24 * 3600 * 1000,
              ).toISOString(),
            productsImportedAt:
              fresh.syncState?.productsImportedAt ?? now.toISOString(),
            stockSource,
          },
        });

        if (this.settingsOf(row).syncStock) {
          try {
            await this.pushStock(row.id, true);
            summary.stockManaged = true;
          } catch (err) {
            summary.stockError = this.messageOf(err);
          }
        }
        return summary;
      },
      { wait: true },
    )) as ProductImportSummary;

    // Pedidos recentes ainda em andamento: em segundo plano
    void this.withLock(
      async () => {
        const fresh = await this.integrations.findOneBy({ id: row.id });
        if (fresh) await this.pollIntegration(fresh);
      },
      { wait: true },
    ).catch((err) => this.logger.error(err));

    return summary;
  }

  /** Vincula uma unidade do anúncio a um produto do Synk (ou cria). */
  private async linkUnit(
    em: EntityManager,
    row: MarketplaceIntegration,
    unit: ListingUnit,
    stockSource: StockSource,
    adjusted: Set<string>,
  ): Promise<'linked' | 'created' | 'adjusted'> {
    const existing = await this.findLink(em, row.id, 'listing', unit.key);
    let product = existing
      ? await em.getRepository(Product).findOneBy({ id: existing.internalId })
      : null;
    if (!product && unit.sku) {
      const matches = await this.findProductsBySku(em, row.tenantId, unit.sku);
      if (matches.length > 1) throw new SkuConflictError(unit.sku);
      product = matches[0] ?? null;
    }

    const full = !!unit.meta.full;
    let result: 'linked' | 'created' | 'adjusted' = 'linked';
    let lastSentQty: number | null = full ? null : unit.available;
    if (!product) {
      product = await this.createProduct(
        em,
        row,
        unit,
        full ? 0 : unit.available,
      );
      result = 'created';
    } else if (stockSource === 'store' && !full) {
      // Mesmo produto em vários anúncios (Clássico + Premium): ajusta uma vez
      if (!adjusted.has(product.id) && product.qtd !== unit.available) {
        await this.setQtd(
          em,
          product,
          unit.available,
          `Saldo importado do Mercado Livre ${this.labelOf(row)}`,
        );
        result = 'adjusted';
      }
      adjusted.add(product.id);
    } else if (!full) {
      lastSentQty = null; // o saldo do Synk vale: força o envio
    }

    await this.saveLink(em, row, 'listing', unit.key, product.id, {
      externalRef: unit.itemId,
      lastSentQty,
      lastSentPrice: unit.price,
      lastError: null,
      lastSyncedAt: new Date(),
      meta: unit.meta,
    });
    return result;
  }

  // ── Workers ─────────────────────────────────────────────────

  /** Processa os avisos do ML e envia o estoque que mudou. */
  @Interval('ml-sync', 15_000)
  async tick(): Promise<void> {
    await this.withLock(async () => {
      await this.processNotifications();
      await this.pushStock();
    });
  }

  /** Conferência: pedidos alterados e envios em andamento, caso um aviso se perca. */
  @Interval('ml-poll', 300_000)
  async poll(): Promise<void> {
    await this.withLock(async () => {
      for (const row of await this.activeIntegrations())
        await this.pollIntegration(row);
    });
  }

  private async pollIntegration(row: MarketplaceIntegration) {
    if (!row.externalShopId || !row.syncState?.productsImportedAt) return;
    const state = { ...row.syncState };
    try {
      const since = new Date(
        state.ordersSince ?? row.connectedAt ?? Date.now(),
      );
      let failed = false;
      let maxUpdated = state.ordersSince ?? '';
      for (let offset = 0; offset < 2_000; offset += 50) {
        const page = await this.ml.get<MlOrderSearch>(
          row.id,
          '/orders/search',
          {
            seller: row.externalShopId,
            'order.date_last_updated.from': mlDate(since),
            sort: 'date_asc',
            limit: 50,
            offset,
          },
        );
        for (const o of page.results) {
          try {
            await this.applyOrder(row, o);
          } catch (err) {
            failed = true;
            await this.reportError(
              row.id,
              `Pedido ${o.id}: ${this.messageOf(err)}`,
            );
          }
          const updated = new Date(o.last_updated).toISOString();
          if (updated > maxUpdated) maxUpdated = updated;
        }
        if (offset + 50 >= page.paging.total || !page.results.length) break;
      }
      // O cursor não avança se algum pedido falhou: ele volta na próxima rodada
      if (!failed && maxUpdated) state.ordersSince = maxUpdated;

      await this.refreshOpenShipments(row);
    } catch (err) {
      await this.reportError(row.id, this.messageOf(err));
    }
    const fresh = await this.integrations.findOneBy({ id: row.id });
    await this.integrations.update(row.id, {
      syncState: { ...(fresh?.syncState ?? row.syncState), ...state },
      lastSyncAt: new Date(),
    });
  }

  /** Envios de pedidos em andamento sem atualização há mais de 30 min. */
  private async refreshOpenShipments(row: MarketplaceIntegration) {
    const open: { id: string; shipmentId: string }[] = await this.ds.query(
      `SELECT id, channel_data->'shipment'->>'id' AS "shipmentId"
         FROM orders
        WHERE origin_integration_id = $1
          AND etapa IN ('reservar','emitir','enviar','imprimir','retirada','full','enviado')
          AND channel_data->'shipment'->>'id' IS NOT NULL
          AND updated_at < now() - interval '30 minutes'
        ORDER BY updated_at ASC
        LIMIT 40`,
      [row.id],
    );
    for (const o of open) {
      try {
        await this.applyShipment(row, o.shipmentId);
      } catch (err) {
        await this.reportError(
          row.id,
          `Envio ${o.shipmentId}: ${this.messageOf(err)}`,
        );
      }
    }
  }

  // ── Fila de avisos ──────────────────────────────────────────

  private async processNotifications() {
    const pending = await this.notifications
      .createQueryBuilder('n')
      .innerJoin(MarketplaceIntegration, 'i', 'i.id = n.integration_id')
      .where('n.provider = :provider', {
        provider: MarketplaceProvider.MERCADO_LIVRE,
      })
      .andWhere('n.processed_at IS NULL')
      .andWhere('(n.next_attempt_at IS NULL OR n.next_attempt_at <= now())')
      .andWhere('n.attempts < :max', { max: MAX_ATTEMPTS })
      .andWhere(`i.status = 'connected' AND i.active = true`)
      .andWhere(`(i.sync_state->>'productsImportedAt') IS NOT NULL`)
      .orderBy('n.receivedAt', 'ASC')
      .limit(50)
      .getMany();
    if (!pending.length) return;

    const rows = new Map<string, MarketplaceIntegration>();
    // O ML manda vários avisos do mesmo recurso: processa cada um uma vez
    const done = new Set<string>();
    for (const n of pending) {
      const id = n.integrationId!;
      try {
        if (!rows.has(id))
          rows.set(id, await this.integrations.findOneByOrFail({ id }));
        const key = `${id}:${n.topic}:${n.resource}`;
        if (!done.has(key)) {
          await this.handleNotification(rows.get(id)!, n);
          done.add(key);
        }
        n.processedAt = new Date();
        n.lastError = null;
      } catch (err) {
        n.attempts += 1;
        n.lastError = this.messageOf(err);
        n.nextAttemptAt = new Date(Date.now() + 30_000 * 2 ** (n.attempts - 1));
        await this.reportError(
          id,
          `${this.topicLabel(n.topic)}: ${n.lastError}`,
        );
      }
      await this.notifications.save(n);
    }
  }

  private async handleNotification(
    row: MarketplaceIntegration,
    n: MarketplaceNotification,
  ) {
    const id = n.resource.split('/').filter(Boolean).pop() ?? '';
    if (!id) return;
    if (n.topic === 'orders_v2' || n.topic === 'orders') {
      const order = await this.ml.get<MlOrder>(row.id, `/orders/${id}`);
      await this.applyOrder(row, order);
    } else if (n.topic === 'shipments') {
      await this.applyShipment(row, id);
    } else if (n.topic === 'items') {
      await this.applyItem(row, id);
    }
    // questions, messages, claims…: ainda não tratados (ficam registrados)
  }

  // ── Anúncios alterados no ML ────────────────────────────────

  /** Anúncio criado ou alterado no ML: atualiza os vínculos (ou cria). */
  private async applyItem(row: MarketplaceIntegration, itemId: string) {
    const item = await this.ml.get<MlItem>(row.id, `/items/${itemId}`, {
      include_attributes: 'all',
    });
    const units = this.unitsOf(item);
    const keys = new Set(units.map((u) => keyOf(u.key)));

    await this.ds.transaction(async (em) => {
      // Variações apagadas ou anúncio encerrado: tira os vínculos
      const current = await em.getRepository(MarketplaceLink).findBy({
        integrationId: row.id,
        kind: 'listing',
        externalRef: item.id,
      });
      for (const link of current)
        if (!LIVE_STATUSES.includes(item.status) || !keys.has(link.externalKey))
          await em.getRepository(MarketplaceLink).remove(link);
      if (!LIVE_STATUSES.includes(item.status)) return;

      for (const unit of units) {
        const link = await this.findLink(em, row.id, 'listing', unit.key);
        if (!link) {
          await this.linkUnit(em, row, unit, 'synk', new Set());
          continue;
        }
        const wasFull = !!link.meta?.full;
        link.meta = unit.meta;
        link.lastSyncedAt = new Date();
        // Saiu do Full: o Synk volta a mandar o saldo
        if (wasFull && !unit.meta.full) link.lastSentQty = null;
        await em.getRepository(MarketplaceLink).save(link);
      }
    });
  }

  // ── Pedidos ─────────────────────────────────────────────────

  private async applyOrder(row: MarketplaceIntegration, o: MlOrder) {
    const settings = this.settingsOf(row);
    if (!settings.importOrders) return;
    const label = this.labelOf(row);
    const orderId = String(o.id);
    const cancelled = o.status === 'cancelled';
    const paid = o.status === 'paid' || o.status === 'partially_refunded';

    const existing = await this.findLink(
      this.ds.manager,
      row.id,
      'order',
      orderId,
    );
    if (existing) {
      await this.ds.transaction(async (em) => {
        if (cancelled) {
          await this.orders.cancelFromChannel(
            em,
            row.tenantId,
            existing.internalId,
            `cancelado no Mercado Livre ${label}`,
          );
        } else if (paid && settings.closeOrder) {
          await this.orders.concludeFromChannel(
            em,
            row.tenantId,
            existing.internalId,
            true,
            brDate(this.paidAt(o)),
          );
        }
        await this.orders.updateChannelData(
          em,
          row.tenantId,
          existing.internalId,
          {
            status: o.status,
            paidAt: this.paidAt(o),
          },
        );
        existing.lastSyncedAt = new Date();
        await em.getRepository(MarketplaceLink).save(existing);
      });
      if (o.shipping?.id)
        await this.syncShipment(
          row,
          existing.internalId,
          String(o.shipping.id),
        );
      return;
    }

    if (cancelled || !settings.importStatuses.includes(o.status)) return;

    const shipment = o.shipping?.id
      ? await this.fetchShipment(row, String(o.shipping.id))
      : null;
    const paidAt = this.paidAt(o);
    const importedAt = row.syncState?.productsImportedAt;
    const beforeSync = !!importedAt && !!paidAt && paidAt < importedAt;
    const full = shipment?.logistic_type === 'fulfillment';

    const channelData = this.channelDataOf(o, shipment);
    // Pedido antigo (da primeira sincronização) que já saiu: não entra
    if (beforeSync) {
      const stage = stageOf(channelData, false);
      if (stage === 'enviado' || stage === 'entregue' || stage === 'cancelado')
        return;
    }

    const status =
      paid && settings.closeOrder
        ? OrderStatus.CONCLUIDO
        : (settings.orderStatusOnImport ?? OrderStatus.PENDENTE);
    // Venda anterior à sincronização já está no saldo; no Full o estoque é do ML
    const skipStock = beforeSync || full;
    const deducts = status === OrderStatus.CONCLUIDO && !skipStock;
    const billing = await this.fetchBilling(row, orderId);

    await this.ds.transaction(async (em) => {
      const { lines: items, thumbnails } = await this.resolveItems(
        em,
        row,
        o,
        deducts,
      );
      channelData.items?.forEach((it, i) => (it.thumbnail = thumbnails[i]));
      const clientId = await this.upsertClient(
        em,
        row.tenantId,
        o,
        shipment,
        billing,
      );
      if (billing?.document && channelData.buyer)
        channelData.buyer.document = billing.document;
      const order = await this.orders.createFromChannel(em, row.tenantId, {
        integrationId: row.id,
        label,
        externalNumber: o.pack_id ? String(o.pack_id) : orderId,
        clientId,
        status,
        pago: paid,
        skipStock,
        obs: this.orderNotes(o, channelData, label),
        descontoGlobal: 0,
        formaPagamento: this.paymentMethod(o),
        dataPagamento: paid ? brDate(paidAt) : null,
        channelData,
        items,
      });
      await this.saveLink(em, row, 'order', orderId, order.id, {
        externalRef: o.pack_id ? String(o.pack_id) : null,
        lastSyncedAt: new Date(),
      });
      if (shipment)
        await this.saveLink(
          em,
          row,
          'shipment',
          String(shipment.id),
          order.id,
          {
            externalRef: orderId,
            lastSyncedAt: new Date(),
          },
        );
    });
  }

  /** Envio alterado: atualiza rastreio e etapa do pedido (ou importa o pedido). */
  private async applyShipment(row: MarketplaceIntegration, shipmentId: string) {
    const link = await this.findLink(
      this.ds.manager,
      row.id,
      'shipment',
      shipmentId,
    );
    const shipment = await this.fetchShipment(row, shipmentId);
    if (!link) {
      // Pedido ainda não importado (ou importado antes de ter envio): o
      // pedido traz o envio junto
      if (shipment.order_id) {
        const order = await this.ml.get<MlOrder>(
          row.id,
          `/orders/${shipment.order_id}`,
        );
        await this.applyOrder(row, order);
      }
      return;
    }
    await this.saveShipment(row, link.internalId, shipment);
  }

  /** Envio de um pedido já importado: vincula e atualiza. */
  private async syncShipment(
    row: MarketplaceIntegration,
    orderId: string,
    shipmentId: string,
  ) {
    const shipment = await this.fetchShipment(row, shipmentId);
    await this.saveShipment(row, orderId, shipment);
  }

  private async saveShipment(
    row: MarketplaceIntegration,
    orderId: string,
    shipment: MlShipment,
  ) {
    await this.ds.transaction(async (em) => {
      await this.orders.updateChannelData(em, row.tenantId, orderId, {
        shipment: this.shipmentData(shipment),
        ...this.placeOf(shipment),
      });
      await this.saveLink(em, row, 'shipment', String(shipment.id), orderId, {
        lastSyncedAt: new Date(),
      });
    });
  }

  /**
   * Itens do pedido como produtos do Synk: pelo vínculo do anúncio, pelo SKU
   * ou criando o produto.
   */
  private async resolveItems(
    em: EntityManager,
    row: MarketplaceIntegration,
    o: MlOrder,
    deducts: boolean,
  ) {
    const lines: {
      productId: string;
      nome: string;
      sku: string;
      preco: number;
      qtd: number;
      desconto: number;
    }[] = [];
    const thumbnails: (string | null)[] = [];
    for (const oi of o.order_items) {
      const { product, thumbnail } = await this.resolveOrderItem(
        em,
        row,
        oi,
        deducts,
      );
      thumbnails.push(thumbnail ?? product.foto ?? null);
      const variation = this.variationLabel(oi);
      lines.push({
        productId: product.id,
        nome: `${oi.item.title}${variation ? ` · ${variation}` : ''}`,
        sku: product.sku,
        preco: money(oi.unit_price),
        qtd: oi.quantity,
        desconto: 0,
      });
    }
    return { lines, thumbnails };
  }

  private async resolveOrderItem(
    em: EntityManager,
    row: MarketplaceIntegration,
    oi: MlOrderItem,
    deducts: boolean,
  ): Promise<{ product: Product; thumbnail: string | null }> {
    const variationId = oi.item.variation_id
      ? String(oi.item.variation_id)
      : null;
    const key = variationId ? `${oi.item.id}:${variationId}` : oi.item.id;
    const link = await this.findLink(em, row.id, 'listing', key);
    if (link) {
      const linked = await em
        .getRepository(Product)
        .findOneBy({ id: link.internalId });
      if (linked)
        return { product: linked, thumbnail: link.meta?.thumbnail ?? null };
    }

    // Anúncio ainda não vinculado: busca e vincula (ou cria o produto)
    const item = await this.ml.get<MlItem>(row.id, `/items/${oi.item.id}`, {
      include_attributes: 'all',
    });
    const unit =
      this.unitsOf(item).find((u) => keyOf(u.key) === keyOf(key)) ??
      this.unitsOf(item)[0];
    if (!unit)
      throw new SyncError(`O anúncio ${oi.item.id} não foi encontrado no ML.`);
    const sku = oi.item.seller_sku || unit.sku;
    if (sku) {
      const matches = await this.findProductsBySku(em, row.tenantId, sku);
      if (matches.length > 1) throw new SkuConflictError(sku);
      if (matches[0]) {
        await this.saveLink(em, row, 'listing', unit.key, matches[0].id, {
          externalRef: unit.itemId,
          lastSentQty: null,
          lastSyncedAt: new Date(),
          meta: unit.meta,
        });
        return { product: matches[0], thumbnail: unit.picture };
      }
    }
    // Novo no Synk com o saldo do anúncio; a venda já saiu dele no ML e sai
    // de novo aqui quando o pedido conclui
    const full = !!unit.meta.full;
    const qtd = full ? 0 : unit.available + (deducts ? oi.quantity : 0);
    const product = await this.createProduct(em, row, { ...unit, sku }, qtd);
    await this.saveLink(em, row, 'listing', unit.key, product.id, {
      externalRef: unit.itemId,
      lastSentQty: full ? null : unit.available,
      lastSentPrice: unit.price,
      lastSyncedAt: new Date(),
      meta: unit.meta,
    });
    return { product, thumbnail: unit.picture };
  }

  private channelDataOf(
    o: MlOrder,
    shipment: MlShipment | null,
  ): OrderChannelData {
    const fullName = [o.buyer.first_name, o.buyer.last_name]
      .filter(Boolean)
      .join(' ');
    return {
      provider: MarketplaceProvider.MERCADO_LIVRE,
      orderId: String(o.id),
      packId: o.pack_id ? String(o.pack_id) : null,
      status: o.status,
      buyer: {
        name: fullName || shipment?.receiver_address?.receiver_name || null,
        nickname: o.buyer.nickname ?? null,
      },
      ...(shipment ? this.placeOf(shipment) : {}),
      paidAt: this.paidAt(o),
      items: o.order_items.map((oi) => ({
        title: oi.item.title,
        sku: oi.item.seller_sku ?? oi.item.seller_custom_field ?? null,
        variation: this.variationLabel(oi),
        quantity: oi.quantity,
        unitPrice: money(oi.unit_price),
        listingId: oi.item.id,
        thumbnail: null,
      })),
      total: money(o.total_amount),
      saleFee: money(
        o.order_items.reduce(
          (a, oi) => a + (oi.sale_fee ?? 0) * oi.quantity,
          0,
        ),
      ),
      shippingPaid: money(
        (o.payments ?? [])
          .filter((p) => p.status === 'approved')
          .reduce((a, p) => a + (p.shipping_cost ?? 0), 0),
      ),
      shipment: shipment ? this.shipmentData(shipment) : null,
      url: `https://www.mercadolivre.com.br/vendas/${o.pack_id ?? o.id}/detalhe`,
    };
  }

  private shipmentData(
    s: MlShipment,
  ): NonNullable<OrderChannelData['shipment']> {
    return {
      id: String(s.id),
      status: s.status,
      substatus: s.substatus ?? null,
      logisticType: s.logistic_type ?? null,
      mode: s.mode ?? null,
      trackingNumber: s.tracking_number ?? null,
      method: s.shipping_option?.name ?? s.tracking_method ?? null,
      handlingLimit: s.shipping_option?.estimated_handling_limit?.date ?? null,
      updatedAt: s.last_updated ?? null,
    };
  }

  private placeOf(s: MlShipment) {
    const a = s.receiver_address;
    return {
      city: a?.city?.name ?? null,
      state: a?.state?.id?.replace(/^BR-/, '') ?? a?.state?.name ?? null,
    };
  }

  private async fetchShipment(row: MarketplaceIntegration, id: string) {
    return this.ml.get<MlShipment>(row.id, `/shipments/${id}`);
  }

  /** CPF/CNPJ do comprador (para a NF-e). Opcional: o ML pode não liberar. */
  private async fetchBilling(
    row: MarketplaceIntegration,
    orderId: string,
  ): Promise<{ document: string; name: string | null } | null> {
    try {
      const res = await this.ml.get<MlBillingInfo>(
        row.id,
        `/orders/${orderId}/billing_info`,
      );
      const doc = (res.billing_info?.doc_number ?? '').replace(/\D/g, '');
      if (doc.length !== 11 && doc.length !== 14) return null;
      const info = res.billing_info?.additional_info ?? [];
      const get = (t: string) => info.find((x) => x.type === t)?.value ?? null;
      const name =
        get('BUSINESS_NAME') ??
        ([get('FIRST_NAME'), get('LAST_NAME')].filter(Boolean).join(' ') ||
          null);
      return { document: doc, name };
    } catch {
      return null;
    }
  }

  private async upsertClient(
    em: EntityManager,
    tenantId: string,
    o: MlOrder,
    shipment: MlShipment | null,
    billing: { document: string; name: string | null } | null,
  ): Promise<string | null> {
    if (!billing) return null;
    const doc = billing.document;
    const repo = em.getRepository(Client);
    const a = shipment?.receiver_address;
    const cepDigits = (a?.zip_code ?? '').replace(/\D/g, '');
    const address = a
      ? {
          cep:
            cepDigits.length === 8
              ? `${cepDigits.slice(0, 5)}-${cepDigits.slice(5)}`
              : cepDigits.slice(0, 9),
          logradouro: (a.street_name ?? '').slice(0, 150),
          numero: (a.street_number ?? '').slice(0, 20) || 'S/N',
          complemento: a.comment?.slice(0, 100) || null,
          bairro: (a.neighborhood?.name ?? '').slice(0, 100),
          cidade: (a.city?.name ?? '').slice(0, 100),
          uf: (a.state?.id?.replace(/^BR-/, '') ?? '')
            .slice(0, 2)
            .toUpperCase(),
        }
      : null;

    const existing = await repo.findOneBy({ tenantId, documento: doc });
    if (existing) {
      if (address) Object.assign(existing, address);
      await repo.save(existing);
      return existing.id;
    }
    const name =
      billing.name ||
      [o.buyer.first_name, o.buyer.last_name].filter(Boolean).join(' ') ||
      o.buyer.nickname ||
      'Cliente Mercado Livre';
    const created = await repo.save(
      repo.create({
        tipo: doc.length === 11 ? ClienteTipo.PF : ClienteTipo.PJ,
        razaoSocial: name.slice(0, 150),
        nomeFantasia: null,
        documento: doc,
        email: null,
        telefone: null,
        ativo: true,
        cep: '',
        logradouro: '',
        numero: '',
        complemento: null,
        bairro: '',
        cidade: '',
        uf: '',
        ...(address ?? {}),
        tenantId,
      }),
    );
    return created.id;
  }

  private orderNotes(o: MlOrder, d: OrderChannelData, label: string): string {
    const parts = [`Pedido ${o.id} do Mercado Livre ${label}`];
    if (o.pack_id) parts.push(`Carrinho ${o.pack_id}`);
    if (d.saleFee) parts.push(`Tarifa de venda ${brl(d.saleFee)}`);
    if (d.shippingPaid)
      parts.push(`Frete pago pelo comprador ${brl(d.shippingPaid)}`);
    parts.push(`Total no ML ${brl(money(o.total_amount))}`);
    return parts.join(' · ');
  }

  private paidAt(o: MlOrder): string | null {
    const approved = (o.payments ?? [])
      .filter((p) => p.status === 'approved' && p.date_approved)
      .map((p) => new Date(p.date_approved!).toISOString())
      .sort();
    return (
      approved[0] ??
      (o.date_closed ? new Date(o.date_closed).toISOString() : null)
    );
  }

  private paymentMethod(o: MlOrder): string | null {
    const type = (o.payments ?? []).find(
      (p) => p.status === 'approved',
    )?.payment_type;
    return type ? (PAYMENT_METHODS[type] ?? null) : null;
  }

  private variationLabel(oi: MlOrderItem): string | null {
    const attrs = (oi.item.variation_attributes ?? [])
      .map((a) => a.value_name)
      .filter(Boolean);
    return attrs.length ? attrs.join(' / ') : null;
  }

  // ── Etiquetas ───────────────────────────────────────────────

  /** Etiquetas dos envios (PDF ou ZPL para impressora térmica). */
  async labels(
    row: MarketplaceIntegration,
    shipmentIds: string[],
    format: 'pdf' | 'zpl',
  ): Promise<{ data: Buffer; contentType: string }> {
    const file = await this.ml.download(row.id, '/shipment_labels', {
      shipment_ids: shipmentIds.join(','),
      response_type: format === 'zpl' ? 'zpl2' : 'pdf',
    });
    // O ML marca como impressa: atualiza a etapa logo
    void this.withLock(
      async () => {
        for (const id of shipmentIds)
          await this.applyShipment(row, id).catch(() => undefined);
      },
      { wait: true },
    ).catch(() => undefined);
    return file;
  }

  /** Atualiza o pedido com o estado atual no ML (botão "Atualizar"). */
  async refreshOrder(row: MarketplaceIntegration, mlOrderId: string) {
    const order = await this.ml.get<MlOrder>(row.id, `/orders/${mlOrderId}`);
    await this.applyOrder(row, order);
  }

  // ── Envio de estoque ────────────────────────────────────────

  /**
   * Envia aos anúncios o saldo do Synk que mudou desde o último envio
   * (saldo − estoque de segurança). Anúncios Full ficam de fora.
   */
  private async pushStock(onlyIntegration?: string, throwOnError = false) {
    const rows: {
      id: string;
      integrationId: string;
      itemId: string;
      variationId: string | null;
      desired: number;
    }[] = await this.ds.query(
      `SELECT l.id, l.integration_id AS "integrationId", l.external_ref AS "itemId",
              l.meta->>'variationId' AS "variationId",
              GREATEST(p.qtd - COALESCE((i.settings->>'stockSafetyMargin')::int, 0), 0) AS desired
         FROM marketplace_links l
         JOIN products p ON p.id = l.internal_id
         JOIN marketplace_integrations i ON i.id = l.integration_id
        WHERE l.kind = 'listing'
          AND COALESCE((l.meta->>'full')::boolean, false) = false
          AND i.provider = 'mercado_livre' AND i.status = 'connected' AND i.active = true
          AND COALESCE((i.settings->>'syncStock')::boolean, true)
          AND (i.sync_state->>'productsImportedAt') IS NOT NULL
          AND l.last_sent_qty IS DISTINCT FROM
              GREATEST(p.qtd - COALESCE((i.settings->>'stockSafetyMargin')::int, 0), 0)
          ${onlyIntegration ? 'AND l.integration_id = $1' : ''}
        ORDER BY l.integration_id, l.external_ref
        LIMIT ${onlyIntegration ? 5000 : STOCK_BATCH}`,
      onlyIntegration ? [onlyIntegration] : [],
    );

    // Agrupa por anúncio: variações vão juntas numa chamada
    const byItem = new Map<string, typeof rows>();
    for (const r of rows) {
      const k = `${r.integrationId}|${r.itemId}`;
      byItem.set(k, [...(byItem.get(k) ?? []), r]);
    }

    for (const list of byItem.values()) {
      const { integrationId, itemId } = list[0];
      try {
        const plain = list.find((r) => !r.variationId);
        if (plain) {
          await this.ml.put(integrationId, `/items/${itemId}`, {
            available_quantity: Number(plain.desired),
          });
        } else {
          // Manda todas as variações (as que não vão mudar, com o saldo atual)
          const item = await this.ml.get<MlItem>(
            integrationId,
            `/items/${itemId}`,
          );
          const desired = new Map(
            list.map((r) => [String(r.variationId), Number(r.desired)]),
          );
          await this.ml.put(integrationId, `/items/${itemId}`, {
            variations: (item.variations ?? []).map((v: MlVariation) => ({
              id: v.id,
              available_quantity:
                desired.get(String(v.id)) ?? v.available_quantity,
            })),
          });
        }
        for (const r of list)
          await this.links.update(r.id, {
            lastSentQty: Number(r.desired),
            lastSyncedAt: new Date(),
            lastError: null,
          });
      } catch (err) {
        if (throwOnError && !this.isRefusal(err)) throw err;
        if (this.isRefusal(err)) {
          // Recusado pelo ML (anúncio encerrado, em revisão…): não insiste até mudar
          for (const r of list)
            await this.links.update(r.id, {
              lastSentQty: Number(r.desired),
              lastError: `Estoque não aceito pelo ML: ${err.message}`,
            });
        } else {
          await this.reportError(
            integrationId,
            `Envio de estoque: ${this.messageOf(err)}`,
          );
        }
      }
    }
  }

  private isRefusal(err: unknown): err is MlApiError {
    return (
      err instanceof MlApiError &&
      err.status >= 400 &&
      err.status < 500 &&
      err.status !== 401 &&
      err.status !== 429
    );
  }

  // ── Leitura de anúncios ─────────────────────────────────────

  private async fetchSellerItems(
    row: MarketplaceIntegration,
  ): Promise<MlItem[]> {
    const ids: string[] = [];
    for (const status of LIVE_STATUSES) {
      let scrollId: string | null = null;
      for (let page = 0; page < 1_000; page++) {
        const res: MlItemSearch = await this.ml.get<MlItemSearch>(
          row.id,
          `/users/${row.externalShopId}/items/search`,
          {
            search_type: 'scan',
            status,
            limit: 100,
            ...(scrollId ? { scroll_id: scrollId } : {}),
          },
        );
        ids.push(...res.results);
        scrollId = res.scroll_id ?? null;
        if (!res.results.length || !scrollId) break;
      }
    }

    const items: MlItem[] = [];
    const unique = [...new Set(ids)];
    for (let i = 0; i < unique.length; i += 20) {
      const res = await this.ml.get<MlMultigetEntry<MlItem>[]>(
        row.id,
        '/items',
        {
          ids: unique.slice(i, i + 20).join(','),
          include_attributes: 'all',
        },
      );
      for (const e of res) if (e.code === 200) items.push(e.body);
    }
    return items;
  }

  /** Unidades vendáveis do anúncio (ele mesmo, ou cada variação). */
  private unitsOf(item: MlItem): ListingUnit[] {
    const full = item.shipping?.logistic_type === 'fulfillment';
    const pictureUrl = (id?: string) => {
      const pic = id
        ? item.pictures?.find((p) => p.id === id)
        : item.pictures?.[0];
      return (
        pic?.secure_url ??
        pic?.url ??
        item.secure_thumbnail ??
        item.thumbnail ??
        null
      );
    };
    const skuAttr = (attrs?: { id: string; value_name?: string | null }[]) =>
      attrs?.find((a) => a.id === 'SELLER_SKU')?.value_name?.trim() || null;
    const base = {
      itemId: item.id,
      status: item.status,
      permalink: item.permalink ?? null,
      listingType: item.listing_type_id ?? null,
      logisticType: item.shipping?.logistic_type ?? null,
      full,
    };

    if (!item.variations?.length) {
      const sku = item.seller_custom_field?.trim() || skuAttr(item.attributes);
      return [
        {
          key: item.id,
          itemId: item.id,
          variationId: null,
          sku,
          title: item.title,
          variation: null,
          available: Math.max(0, item.available_quantity ?? 0),
          price: money(item.price),
          picture: pictureUrl(),
          meta: {
            ...base,
            variationId: null,
            title: item.title,
            variation: null,
            sku,
            thumbnail: pictureUrl(),
            price: money(item.price),
          },
        },
      ];
    }

    return item.variations.map((v) => {
      const sku = v.seller_custom_field?.trim() || skuAttr(v.attributes);
      const variation =
        (v.attribute_combinations ?? [])
          .map((a) => a.value_name)
          .filter(Boolean)
          .join(' / ') || null;
      const price = money(v.price ?? item.price);
      const picture = pictureUrl(v.picture_ids?.[0]);
      return {
        key: `${item.id}:${v.id}`,
        itemId: item.id,
        variationId: String(v.id),
        sku,
        title: item.title,
        variation,
        available: Math.max(0, v.available_quantity ?? 0),
        price,
        picture,
        meta: {
          ...base,
          variationId: String(v.id),
          title: item.title,
          variation,
          sku,
          thumbnail: picture,
          price,
        },
      };
    });
  }

  // ── Apoio ───────────────────────────────────────────────────

  private async createProduct(
    em: EntityManager,
    row: MarketplaceIntegration,
    unit: ListingUnit,
    qtd: number,
  ): Promise<Product> {
    // Sem SKU no anúncio: usa o código do ML (dá para trocar depois no Synk)
    const sku = (unit.sku ?? unit.key.replace(':', '-')).slice(0, 50);
    const repo = em.getRepository(Product);
    const nome = `${unit.title}${unit.variation ? ` · ${unit.variation}` : ''}`;
    const product = await repo.save(
      repo.create({
        sku,
        nome: nome.slice(0, 150),
        categoria: ProductCategory.OUTROS,
        preco: unit.price,
        precoCusto: null,
        qtd,
        qtdMin: 0,
        foto: unit.picture,
        ativo: true,
        isMateriaPrima: false,
        tenantId: row.tenantId,
      }),
    );
    if (qtd > 0) {
      await em.getRepository(ProductMovement).save(
        em.getRepository(ProductMovement).create({
          tipo: MovementType.ENTRADA,
          qtd,
          motivo:
            `Estoque inicial importado do Mercado Livre ${this.labelOf(row)}`.slice(
              0,
              200,
            ),
          saldoApos: qtd,
          operador: 'Sistema',
          productId: product.id,
          userId: 'sistema',
        }),
      );
    }
    return product;
  }

  private async setQtd(
    em: EntityManager,
    product: Product,
    qtd: number,
    motivo: string,
  ) {
    const diff = qtd - product.qtd;
    if (diff === 0) return;
    await em.getRepository(ProductMovement).save(
      em.getRepository(ProductMovement).create({
        tipo: diff > 0 ? MovementType.ENTRADA : MovementType.SAIDA,
        qtd: Math.abs(diff),
        motivo: motivo.slice(0, 200),
        saldoApos: qtd,
        operador: 'Sistema',
        productId: product.id,
        userId: 'sistema',
      }),
    );
    product.qtd = qtd;
    await em.getRepository(Product).save(product);
  }

  private findProductsBySku(em: EntityManager, tenantId: string, sku: string) {
    return em
      .getRepository(Product)
      .createQueryBuilder('p')
      .where('p.tenant_id = :tenantId', { tenantId })
      .andWhere('lower(p.sku) = :key', { key: keyOf(sku) })
      .getMany();
  }

  private findLink(
    em: EntityManager,
    integrationId: string,
    kind: MarketplaceLinkKind,
    externalId: string,
  ) {
    return em
      .getRepository(MarketplaceLink)
      .findOneBy({ integrationId, kind, externalKey: keyOf(externalId) });
  }

  private async saveLink(
    em: EntityManager,
    row: MarketplaceIntegration,
    kind: MarketplaceLinkKind,
    externalId: string,
    internalId: string,
    patch: Partial<MarketplaceLink>,
  ): Promise<MarketplaceLink> {
    const repo = em.getRepository(MarketplaceLink);
    const link =
      (await this.findLink(em, row.id, kind, externalId)) ??
      repo.create({
        tenantId: row.tenantId,
        integrationId: row.id,
        kind,
        externalKey: keyOf(externalId),
        lastSentQty: null,
        lastSentPrice: null,
        externalRef: null,
        lastError: null,
        lastSyncedAt: null,
        meta: {},
      });
    Object.assign(link, patch, {
      externalId: externalId.slice(0, 100),
      internalId,
    });
    return repo.save(link);
  }

  private activeIntegrations() {
    return this.integrations
      .createQueryBuilder('i')
      .where('i.provider = :provider', {
        provider: MarketplaceProvider.MERCADO_LIVRE,
      })
      .andWhere(`i.status = 'connected' AND i.active = true`)
      .andWhere(`(i.sync_state->>'productsImportedAt') IS NOT NULL`)
      .getMany();
  }

  private settingsOf(row: MarketplaceIntegration): IntegrationSettings {
    return {
      ...DEFAULT_INTEGRATION_SETTINGS,
      importStatuses: [
        ...MARKETPLACE_CATALOG[MarketplaceProvider.MERCADO_LIVRE]
          .defaultImportStatuses,
      ],
      ...row.settings,
    };
  }

  private labelOf(row: MarketplaceIntegration) {
    return row.shopName || row.description || 'Mercado Livre';
  }

  private topicLabel(topic: string) {
    return (
      {
        orders_v2: 'Pedido',
        orders: 'Pedido',
        shipments: 'Envio',
        items: 'Anúncio',
      }[topic] ?? topic
    );
  }

  private messageOf(err: unknown): string {
    if (err instanceof SyncError) return err.message;
    if (err instanceof MlApiError) {
      if (err.status === 403)
        return 'O Mercado Livre negou o acesso. Confira as permissões do app e reconecte a conta.';
      return `Mercado Livre: ${err.message}`;
    }
    if (err instanceof BadRequestException) return err.message;
    if (err instanceof Error && /limite|plano/i.test(err.message))
      return err.message;
    this.logger.error(err);
    return 'Erro inesperado na sincronização.';
  }

  private async reportError(integrationId: string, message: string) {
    await this.integrations
      .createQueryBuilder()
      .update()
      .set({ lastError: message.slice(0, 500) })
      .where('id = :id AND status = :status', {
        id: integrationId,
        status: IntegrationStatus.CONNECTED,
      })
      .execute();
  }

  private async withLock<T>(
    fn: () => Promise<T>,
    opts: { wait?: boolean } = {},
  ): Promise<T | undefined> {
    if (!opts.wait && this.busy) return undefined;
    const qr = this.ds.createQueryRunner();
    await qr.connect();
    try {
      if (opts.wait) {
        await qr.query('SELECT pg_advisory_lock($1)', [SYNC_LOCK_KEY]);
      } else {
        const res = (await qr.query(
          'SELECT pg_try_advisory_lock($1) AS locked',
          [SYNC_LOCK_KEY],
        )) as { locked: boolean }[];
        if (!res[0]?.locked) return undefined;
      }
      if (!opts.wait) this.busy = true;
      try {
        return await fn();
      } finally {
        if (!opts.wait) this.busy = false;
        await qr.query('SELECT pg_advisory_unlock($1)', [SYNC_LOCK_KEY]);
      }
    } catch (err) {
      if (opts.wait) throw err;
      this.logger.error(err);
      return undefined;
    } finally {
      await qr.release();
    }
  }
}
