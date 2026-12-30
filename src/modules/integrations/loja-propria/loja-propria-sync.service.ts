import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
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
import { OrdersService } from '../../orders/orders.service';
import { ProductMovement } from '../../products/entities/product-movement.entity';
import { Product } from '../../products/entities/product.entity';
import {
  DEFAULT_INTEGRATION_SETTINGS,
  IntegrationSettings,
  MarketplaceIntegration,
} from '../entities/marketplace-integration.entity';
import {
  MarketplaceLink,
  MarketplaceLinkKind,
} from '../entities/marketplace-link.entity';
import { MarketplaceNotification } from '../entities/marketplace-notification.entity';
import {
  StockResult,
  StoreApi,
  StoreApiError,
  StoreOrder,
  StorePage,
  StoreProduct,
} from './loja-propria-http';
import { LojaPropriaService } from './loja-propria.service';

/** Uma só sincronização por vez (workers e importação manual) */
const SYNC_LOCK_KEY = 7_340_001;
const MAX_ATTEMPTS = 10;
const STOCK_BATCH = 500;
const PRICE_BATCH = 30;

export type StockSource = 'store' | 'synk';

export interface ProductImportSummary {
  /** Produtos ativos ou inativos na loja (sem os excluídos) */
  storeProducts: number;
  kits: number;
  /** Produtos vinculados a um produto do Synk */
  linked: number;
  /** Criados no Synk nesta importação */
  created: number;
  /** Já existiam no Synk e tiveram o saldo trocado pelo da loja */
  stockAdjusted: number;
  /** SKUs com mais de um produto no Synk (maiúsculas/minúsculas) */
  conflicts: string[];
  errors: { sku: string; message: string }[];
  /** A loja passou a mostrar "Estoque gerenciado pelo Synk" */
  stockManaged: boolean;
  /** Problema ao enviar o estoque ou ligar o controle na loja */
  stockError: string | null;
  /** Mercado Livre: anúncios no Full (estoque no armazém do ML) */
  full?: number;
}

/** Erro de regra (dado inconsistente): a mensagem vai para o usuário */
class SyncError extends Error {}
/** Mais de um produto do Synk com o mesmo SKU (só muda maiúsculas) */
class SkuConflictError extends SyncError {
  constructor(readonly sku: string) {
    super(
      `Há mais de um produto com o SKU ${sku} no Synk. Deixe só um e sincronize de novo.`,
    );
  }
}

const money = (v: string | number | null | undefined): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;
const keyOf = (sku: string) => sku.trim().toLowerCase();
const brDate = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Sao_Paulo',
      }).format(new Date(iso))
    : null;
const brl = (v: number) =>
  v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const PAYMENT_METHODS: Record<string, string> = {
  pix: 'pix',
  credit_card: 'cartao_credito',
  debit_card: 'cartao_debito',
  boleto: 'boleto',
};

/**
 * Sincronização com o site próprio. O Synk é o dono do estoque:
 * - produtos da loja são vinculados (ou criados) no Synk pelo SKU;
 * - o saldo do Synk vai para a loja sempre que muda (e o preço, se ligado);
 * - pedidos da loja entram como pedidos de venda e baixam o estoque do Synk;
 * - mudanças de cadastro na loja voltam para o Synk.
 *
 * Avisos da loja chegam pela fila (`marketplace_notifications`); uma
 * conferência periódica com `updatedSince` cobre avisos perdidos.
 */
@Injectable()
export class LojaPropriaSyncService {
  private readonly logger = new Logger(LojaPropriaSyncService.name);
  private busy = false;

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(MarketplaceIntegration)
    private readonly integrations: Repository<MarketplaceIntegration>,
    @InjectRepository(MarketplaceLink)
    private readonly links: Repository<MarketplaceLink>,
    @InjectRepository(MarketplaceNotification)
    private readonly notifications: Repository<MarketplaceNotification>,
    private readonly store: LojaPropriaService,
    private readonly orders: OrdersService,
  ) {}

  // ── Importação de produtos (primeira sincronização) ─────────

  /**
   * Vincula os produtos da loja aos do Synk pelo SKU, criando os que faltam.
   * `stockSource` decide o saldo dos produtos que já existiam nos dois lados.
   * Ao fim, envia o estoque do Synk e liga "Estoque gerenciado pelo Synk".
   */
  async importProducts(
    row: MarketplaceIntegration,
    stockSource: StockSource,
  ): Promise<ProductImportSummary> {
    if (row.status !== IntegrationStatus.CONNECTED)
      throw new BadRequestException('Conecte a loja antes de sincronizar.');

    return this.withLock(
      async () => {
        const call = await this.store.api(row.id);
        let all: StoreProduct[];
        try {
          all = await this.fetchAll<StoreProduct>(call, '/products');
        } catch (err) {
          throw new BadRequestException(this.store.errorMessage(err));
        }

        // A listagem da loja traz também os excluídos (deletedAt): esses não entram
        const live = all.filter((p) => !p.deletedAt);
        const summary: ProductImportSummary = {
          storeProducts: live.length,
          kits: 0,
          linked: 0,
          created: 0,
          stockAdjusted: 0,
          conflicts: [],
          errors: [],
          stockManaged: false,
          stockError: null,
        };
        const label = this.labelOf(row);

        for (const p of live) {
          if (p.isKit) {
            summary.kits++;
            continue;
          }
          try {
            await this.ds.transaction(async (em) => {
              const result = await this.linkStoreProduct(
                em,
                row,
                label,
                p,
                stockSource,
              );
              summary.linked++;
              if (result === 'created') summary.created++;
              if (result === 'adjusted') summary.stockAdjusted++;
            });
          } catch (err) {
            if (err instanceof SkuConflictError) summary.conflicts.push(p.sku);
            else
              summary.errors.push({ sku: p.sku, message: this.messageOf(err) });
          }
        }

        const maxUpdated = all.reduce(
          (m, p) => (p.updatedAt > m ? p.updatedAt : m),
          row.syncState?.productsSince ?? '',
        );
        const now = new Date();
        await this.integrations.update(row.id, {
          lastSyncAt: now,
          syncState: {
            ...row.syncState,
            productsSince: maxUpdated || now.toISOString(),
            ordersSince:
              row.syncState?.ordersSince ??
              (row.connectedAt ?? now).toISOString(),
            productsImportedAt: now.toISOString(),
            stockSource,
          },
        });

        if (this.settingsOf(row).syncStock) {
          try {
            await this.pushStock(row.id, true);
            await this.store.setStockManaged(row.id, true);
            summary.stockManaged = true;
          } catch (err) {
            summary.stockError = this.messageOf(err);
          }
        }
        return summary;
      },
      { wait: true },
    ) as Promise<ProductImportSummary>;
  }

  /**
   * Vincula um produto da loja: pelo vínculo existente, pelo SKU no Synk, ou
   * criando o produto no Synk com o saldo da loja.
   */
  private async linkStoreProduct(
    em: EntityManager,
    row: MarketplaceIntegration,
    label: string,
    p: StoreProduct,
    stockSource: StockSource,
  ): Promise<'linked' | 'created' | 'adjusted'> {
    const onHand = Math.max(0, p.stock?.onHand ?? 0);
    let link = await this.findLink(em, row.id, 'product', p.sku);
    let product = link
      ? await em.getRepository(Product).findOneBy({ id: link.internalId })
      : null;

    if (!product) {
      const matches = await this.findProductsBySku(em, row.tenantId, p.sku);
      if (matches.length > 1) throw new SkuConflictError(p.sku);
      product = matches[0] ?? null;
    }

    let result: 'linked' | 'created' | 'adjusted' = 'linked';
    let lastSentQty: number | null;
    if (!product) {
      product = await this.createProduct(em, row.tenantId, label, p, onHand);
      result = 'created';
      lastSentQty = onHand;
    } else if (stockSource === 'store') {
      if (product.qtd !== onHand) {
        await this.setQtd(
          em,
          product,
          onHand,
          `Saldo importado da loja ${label}`,
        );
        result = 'adjusted';
      }
      lastSentQty = onHand;
    } else {
      // O saldo do Synk vale: força o envio
      lastSentQty = null;
    }

    link = await this.saveLink(em, row, 'product', p.sku, product.id, {
      externalRef: p.id,
      lastSentQty,
      lastSentPrice: money(p.price),
      lastError: null,
      lastSyncedAt: new Date(),
    });
    return result;
  }

  // ── Workers ─────────────────────────────────────────────────

  /** Processa os avisos da fila e envia estoque e preços que mudaram. */
  @Interval('loja-propria-sync', 15_000)
  async tick(): Promise<void> {
    await this.withLock(async () => {
      await this.processNotifications();
      await this.pushStock();
      await this.pushPrices();
    });
  }

  /** Conferência: busca pedidos e produtos alterados, caso algum aviso se perca. */
  @Interval('loja-propria-poll', 300_000)
  async poll(): Promise<void> {
    await this.withLock(async () => {
      const rows = await this.activeIntegrations();
      for (const row of rows) await this.pollIntegration(row);
    });
  }

  private async pollIntegration(row: MarketplaceIntegration) {
    let call: StoreApi;
    try {
      call = await this.store.api(row.id);
    } catch {
      return;
    }
    const state = { ...row.syncState };
    try {
      const since =
        state.ordersSince ?? (row.connectedAt ?? new Date()).toISOString();
      const orders = await this.fetchAll<StoreOrder>(
        call,
        '/orders',
        `&updatedSince=${encodeURIComponent(since)}`,
      );
      // O cursor não passa de um pedido com erro: ele volta na próxima rodada
      let failed = false;
      for (const o of orders) {
        try {
          await this.applyOrder(row, call, o);
        } catch (err) {
          failed = true;
          await this.reportError(
            row.id,
            `Pedido ${o.number}: ${this.messageOf(err)}`,
          );
        }
        if (!failed && o.updatedAt > (state.ordersSince ?? ''))
          state.ordersSince = o.updatedAt;
      }

      if (state.productsSince) {
        const products = await this.fetchAll<StoreProduct>(
          call,
          '/products',
          `&updatedSince=${encodeURIComponent(state.productsSince)}`,
        );
        let productFailed = false;
        for (const p of products) {
          try {
            await this.applyProduct(row, call, p);
          } catch (err) {
            productFailed = true;
            await this.reportError(
              row.id,
              `Produto ${p.sku}: ${this.messageOf(err)}`,
            );
          }
          if (!productFailed && p.updatedAt > state.productsSince)
            state.productsSince = p.updatedAt;
        }
      }
    } catch (err) {
      await this.reportError(row.id, this.messageOf(err));
    }
    await this.integrations.update(row.id, {
      syncState: { ...row.syncState, ...state },
      lastSyncAt: new Date(),
    });
  }

  // ── Fila de avisos ──────────────────────────────────────────

  private async processNotifications() {
    const pending = await this.notifications
      .createQueryBuilder('n')
      .innerJoin(MarketplaceIntegration, 'i', 'i.id = n.integration_id')
      .where('n.provider = :provider', {
        provider: MarketplaceProvider.LOJA_PROPRIA,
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
    const apis = new Map<string, StoreApi>();
    for (const n of pending) {
      const id = n.integrationId!;
      try {
        if (!rows.has(id)) {
          rows.set(id, await this.integrations.findOneByOrFail({ id }));
          apis.set(id, await this.store.api(id));
        }
        await this.handleNotification(rows.get(id)!, apis.get(id)!, n);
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
    call: StoreApi,
    n: MarketplaceNotification,
  ) {
    const data = (n.payload as { data?: Record<string, unknown> }).data ?? {};

    if (n.topic.startsWith('order.')) {
      const id = typeof data.id === 'string' ? data.id : null;
      if (!id) return;
      // Estado atual: o aviso pode ser antigo ou chegar fora de ordem
      const order = await call<StoreOrder>(
        'GET',
        `/orders/${encodeURIComponent(id)}`,
      );
      await this.applyOrder(row, call, order);
      return;
    }

    if (n.topic.startsWith('product.')) {
      const sku = typeof data.sku === 'string' ? data.sku : null;
      if (!sku) return;
      if (n.topic === 'product.deleted') {
        await this.unlinkProduct(row.id, sku);
        return;
      }
      let product: StoreProduct;
      try {
        product = await call<StoreProduct>(
          'GET',
          `/products/${encodeURIComponent(sku)}`,
        );
      } catch (err) {
        if (err instanceof StoreApiError && err.status === 404) {
          await this.unlinkProduct(row.id, sku);
          return;
        }
        throw err;
      }
      await this.applyProduct(row, call, product);
    }
    // stock.changed e ping: o estoque é do Synk; nada a fazer
  }

  // ── Produtos vindos da loja ─────────────────────────────────

  private async applyProduct(
    row: MarketplaceIntegration,
    call: StoreApi,
    p: StoreProduct,
  ) {
    if (p.deletedAt) {
      await this.unlinkProduct(row.id, p.sku);
      return;
    }
    if (p.isKit) return;
    const settings = this.settingsOf(row);

    await this.ds.transaction(async (em) => {
      const link = await this.findLink(em, row.id, 'product', p.sku);
      const product = link
        ? await em.getRepository(Product).findOneBy({ id: link.internalId })
        : null;
      if (!link || !product) {
        // Produto novo na loja: vincula ou cria no Synk (saldo do Synk vale)
        await this.linkStoreProduct(em, row, this.labelOf(row), p, 'synk');
        return;
      }

      // Cadastro: vale a última alteração (nome, foto e, sem ajuste, preço)
      product.nome = p.name.slice(0, 150);
      product.foto = this.mainImage(p) ?? product.foto;
      const price = money(p.price);
      if (!settings.priceAdjustmentPercent && price > 0) {
        product.preco = price;
        link.lastSentPrice = price;
      }
      await em.getRepository(Product).save(product);
      link.externalRef = p.id;
      link.lastSyncedAt = new Date();
      await em.getRepository(MarketplaceLink).save(link);
    });
  }

  private async unlinkProduct(integrationId: string, sku: string) {
    await this.links.delete({
      integrationId,
      kind: 'product',
      externalKey: keyOf(sku),
    });
  }

  // ── Pedidos vindos da loja ──────────────────────────────────

  private async applyOrder(
    row: MarketplaceIntegration,
    call: StoreApi,
    o: StoreOrder,
  ) {
    const settings = this.settingsOf(row);
    if (!settings.importOrders) return;
    const label = this.labelOf(row);

    await this.ds.transaction(async (em) => {
      const link = await this.findLink(em, row.id, 'order', o.id);

      if (link) {
        if (o.status === 'cancelado') {
          await this.orders.cancelFromChannel(
            em,
            row.tenantId,
            link.internalId,
            `cancelado na loja ${label}`,
          );
        } else if (o.status === 'pago' && settings.closeOrder) {
          await this.orders.concludeFromChannel(
            em,
            row.tenantId,
            link.internalId,
            true,
            brDate(o.paidAt),
          );
        }
        link.lastSyncedAt = new Date();
        await em.getRepository(MarketplaceLink).save(link);
        return;
      }

      if (o.status === 'cancelado') return;
      if (!settings.importStatuses.includes(o.status)) return;

      const paid = o.status === 'pago';
      const status =
        paid && settings.closeOrder
          ? OrderStatus.CONCLUIDO
          : (settings.orderStatusOnImport ?? OrderStatus.PENDENTE);
      // Pago antes da primeira sincronização com o saldo da loja: a venda já
      // está no saldo que o Synk importou, não baixa de novo
      const importedAt = row.syncState?.productsImportedAt;
      const skipStock =
        row.syncState?.stockSource !== 'synk' &&
        !!importedAt &&
        !!o.paidAt &&
        o.paidAt < importedAt;
      const deducts = status === OrderStatus.CONCLUIDO && !skipStock;

      const items = await this.resolveItems(em, row, call, o, paid && deducts);
      const clientId = await this.upsertClient(em, row.tenantId, o);
      const order = await this.orders.createFromChannel(em, row.tenantId, {
        integrationId: row.id,
        label,
        externalNumber: o.number,
        clientId,
        status,
        pago: paid,
        skipStock,
        obs: this.orderNotes(o, label),
        descontoGlobal: settings.considerDiscounts ? money(o.discount) : 0,
        formaPagamento: o.payment?.method
          ? (PAYMENT_METHODS[o.payment.method] ?? null)
          : null,
        dataPagamento: paid ? brDate(o.paidAt) : null,
        items,
      });
      await this.saveLink(em, row, 'order', o.id, order.id, {
        externalRef: o.number,
        lastSyncedAt: new Date(),
      });
    });
  }

  /**
   * Itens do pedido como produtos do Synk. Kits viram as peças que saem do
   * estoque, com o valor do kit repartido pelo preço de cada peça.
   */
  private async resolveItems(
    em: EntityManager,
    row: MarketplaceIntegration,
    call: StoreApi,
    o: StoreOrder,
    storeAlreadyDeducted: boolean,
  ) {
    // Quantidade de cada SKU neste pedido (para criar produto com o saldo certo)
    const qtyBySku = new Map<string, number>();
    const add = (sku: string, q: number) =>
      qtyBySku.set(keyOf(sku), (qtyBySku.get(keyOf(sku)) ?? 0) + q);
    for (const item of o.items) {
      if (item.isKit)
        for (const c of item.kitComponents ?? [])
          add(c.sku, c.quantity * item.quantity);
      else add(item.sku, item.quantity);
    }
    const extra = (sku: string) =>
      storeAlreadyDeducted ? (qtyBySku.get(keyOf(sku)) ?? 0) : 0;

    const lines: {
      productId: string;
      nome: string;
      sku: string;
      preco: number;
      qtd: number;
      desconto: number;
    }[] = [];

    for (const item of o.items) {
      if (!item.isKit) {
        const product = await this.resolveSku(
          em,
          row,
          call,
          item.sku,
          extra(item.sku),
        );
        const preco = money(item.unitPrice);
        lines.push({
          productId: product.id,
          nome: item.name,
          sku: product.sku,
          preco,
          qtd: item.quantity,
          desconto: Math.max(
            0,
            round2(preco * item.quantity - money(item.total)),
          ),
        });
        continue;
      }

      const comps = item.kitComponents ?? [];
      if (!comps.length)
        throw new SyncError(`O kit ${item.sku} veio sem as peças no pedido.`);
      const products: Product[] = [];
      for (const c of comps)
        products.push(
          await this.resolveSku(em, row, call, c.sku, extra(c.sku)),
        );

      // Reparte o valor do kit em centavos, proporcional ao preço das peças
      const totalCents = Math.round(money(item.total) * 100);
      const weights = comps.map(
        (c, i) => Math.max(products[i].preco, 0.01) * c.quantity,
      );
      const sumW = weights.reduce((a, b) => a + b, 0);
      let given = 0;
      comps.forEach((c, i) => {
        const cents =
          i === comps.length - 1
            ? totalCents - given
            : Math.round((totalCents * weights[i]) / sumW);
        given += cents;
        const qtd = c.quantity * item.quantity;
        const preco = Math.ceil(cents / qtd) / 100;
        lines.push({
          productId: products[i].id,
          nome: `${c.name} · ${item.name}`,
          sku: products[i].sku,
          preco,
          qtd,
          desconto: round2(preco * qtd - cents / 100),
        });
      });
    }
    return lines;
  }

  /** Produto do Synk de um SKU da loja: pelo vínculo, pelo SKU ou criando. */
  private async resolveSku(
    em: EntityManager,
    row: MarketplaceIntegration,
    call: StoreApi,
    sku: string,
    extraQty: number,
  ): Promise<Product> {
    const link = await this.findLink(em, row.id, 'product', sku);
    if (link) {
      const linked = await em
        .getRepository(Product)
        .findOneBy({ id: link.internalId });
      if (linked) return linked;
    }

    const matches = await this.findProductsBySku(em, row.tenantId, sku);
    if (matches.length > 1) throw new SkuConflictError(sku);
    if (matches.length === 1) {
      await this.saveLink(em, row, 'product', sku, matches[0].id, {
        lastSentQty: null,
        lastSyncedAt: new Date(),
      });
      return matches[0];
    }

    let p: StoreProduct;
    try {
      p = await call<StoreProduct>(
        'GET',
        `/products/${encodeURIComponent(sku)}`,
      );
    } catch (err) {
      if (err instanceof StoreApiError && err.status === 404)
        throw new SyncError(`O SKU ${sku} não existe no Synk nem na loja.`);
      throw err;
    }
    if (p.isKit) throw new SyncError(`O SKU ${sku} é um kit na loja.`);
    // A loja já baixou a venda; o pedido concluído no Synk baixa de novo
    const onHand = Math.max(0, p.stock?.onHand ?? 0);
    const product = await this.createProduct(
      em,
      row.tenantId,
      this.labelOf(row),
      p,
      onHand + extraQty,
    );
    await this.saveLink(em, row, 'product', p.sku, product.id, {
      externalRef: p.id,
      lastSentQty: onHand,
      lastSentPrice: money(p.price),
      lastSyncedAt: new Date(),
    });
    return product;
  }

  private async upsertClient(
    em: EntityManager,
    tenantId: string,
    o: StoreOrder,
  ): Promise<string | null> {
    const doc = (o.customer?.document ?? '').replace(/\D/g, '');
    if (doc.length !== 11 && doc.length !== 14) return null;
    const repo = em.getRepository(Client);
    const a = o.shippingAddress;
    const cepDigits = (a?.zipCode ?? '').replace(/\D/g, '');
    const address = a
      ? {
          cep:
            cepDigits.length === 8
              ? `${cepDigits.slice(0, 5)}-${cepDigits.slice(5)}`
              : cepDigits.slice(0, 9),
          logradouro: (a.street ?? '').slice(0, 150),
          numero: (a.number ?? '').slice(0, 20) || 'S/N',
          complemento: a.complement?.slice(0, 100) || null,
          bairro: (a.district ?? '').slice(0, 100),
          cidade: (a.city ?? '').slice(0, 100),
          uf: (a.state ?? '').slice(0, 2).toUpperCase(),
        }
      : null;
    const contact = {
      ...(o.customer.email ? { email: o.customer.email.slice(0, 100) } : {}),
      ...(o.customer.phone ? { telefone: o.customer.phone.slice(0, 20) } : {}),
    };

    const existing = await repo.findOneBy({ tenantId, documento: doc });
    if (existing) {
      Object.assign(existing, contact, address ?? {});
      await repo.save(existing);
      return existing.id;
    }
    const created = await repo.save(
      repo.create({
        tipo: doc.length === 11 ? ClienteTipo.PF : ClienteTipo.PJ,
        razaoSocial: (o.customer.name || 'Cliente da loja').slice(0, 150),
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
        ...contact,
        ...(address ?? {}),
        tenantId,
      }),
    );
    return created.id;
  }

  private orderNotes(o: StoreOrder, label: string): string {
    const parts = [`Pedido #${o.number} da loja ${label}`];
    if (o.shipping && money(o.shipping.price) > 0)
      parts.push(
        `Frete ${[o.shipping.carrier, o.shipping.service].filter(Boolean).join(' ')} ${brl(money(o.shipping.price))}`.replace(
          /\s+/g,
          ' ',
        ),
      );
    if (o.coupon?.code) parts.push(`Cupom ${o.coupon.code}`);
    parts.push(`Total pago na loja ${brl(money(o.total))}`);
    return parts.join(' · ');
  }

  // ── Envio de estoque e preço ────────────────────────────────

  /**
   * Envia à loja o saldo dos produtos vinculados que mudou desde o último
   * envio (saldo − estoque de segurança).
   */
  private async pushStock(onlyIntegration?: string, throwOnError = false) {
    const rows: {
      id: string;
      sku: string;
      integrationId: string;
      desired: number;
    }[] = await this.ds.query(
      `SELECT l.id, l.external_id AS sku, l.integration_id AS "integrationId",
                GREATEST(p.qtd - COALESCE((i.settings->>'stockSafetyMargin')::int, 0), 0) AS desired
           FROM marketplace_links l
           JOIN products p ON p.id = l.internal_id
           JOIN marketplace_integrations i ON i.id = l.integration_id
          WHERE l.kind = 'product'
            AND i.provider = 'loja_propria' AND i.status = 'connected' AND i.active = true
            AND COALESCE((i.settings->>'syncStock')::boolean, true)
            AND (i.sync_state->>'productsImportedAt') IS NOT NULL
            AND l.last_sent_qty IS DISTINCT FROM
                GREATEST(p.qtd - COALESCE((i.settings->>'stockSafetyMargin')::int, 0), 0)
            ${onlyIntegration ? 'AND l.integration_id = $1' : ''}
          ORDER BY l.integration_id
          LIMIT 5000`,
      onlyIntegration ? [onlyIntegration] : [],
    );

    const byIntegration = new Map<string, typeof rows>();
    for (const r of rows)
      byIntegration.set(r.integrationId, [
        ...(byIntegration.get(r.integrationId) ?? []),
        r,
      ]);

    for (const [integrationId, list] of byIntegration) {
      try {
        const call = await this.store.api(integrationId);
        for (let i = 0; i < list.length; i += STOCK_BATCH) {
          const chunk = list.slice(i, i + STOCK_BATCH);
          const res = await call<{ results: StockResult[] }>(
            'PUT',
            '/stock',
            {
              items: chunk.map((r) => ({
                sku: r.sku,
                quantity: Number(r.desired),
              })),
            },
            { 'Idempotency-Key': randomUUID() },
          );
          const results = new Map(res.results.map((x) => [keyOf(x.sku), x]));
          for (const r of chunk) {
            const result = results.get(keyOf(r.sku));
            if (!result) continue;
            await this.links.update(r.id, {
              lastSentQty: Number(r.desired),
              lastSyncedAt: new Date(),
              lastError:
                result.status === 'not_found'
                  ? 'O SKU não existe mais na loja.'
                  : result.status === 'is_kit'
                    ? 'Na loja é um kit: o estoque vem das peças.'
                    : null,
            });
          }
        }
      } catch (err) {
        if (throwOnError) throw err;
        await this.reportError(
          integrationId,
          `Envio de estoque: ${this.messageOf(err)}`,
        );
      }
    }
  }

  /** Envia à loja o preço do Synk (com o ajuste da conta) que mudou. */
  private async pushPrices() {
    const rows: {
      id: string;
      sku: string;
      integrationId: string;
      desired: string;
    }[] = await this.ds.query(
      `SELECT l.id, l.external_id AS sku, l.integration_id AS "integrationId",
                ROUND(p.preco * (1 + COALESCE((i.settings->>'priceAdjustmentPercent')::numeric, 0) / 100), 2) AS desired
           FROM marketplace_links l
           JOIN products p ON p.id = l.internal_id
           JOIN marketplace_integrations i ON i.id = l.integration_id
          WHERE l.kind = 'product'
            AND i.provider = 'loja_propria' AND i.status = 'connected' AND i.active = true
            AND COALESCE((i.settings->>'syncPrices')::boolean, false)
            AND (i.sync_state->>'productsImportedAt') IS NOT NULL
            AND l.last_sent_price IS DISTINCT FROM
                ROUND(p.preco * (1 + COALESCE((i.settings->>'priceAdjustmentPercent')::numeric, 0) / 100), 2)
          LIMIT ${PRICE_BATCH}`,
    );

    const apis = new Map<string, StoreApi>();
    for (const r of rows) {
      const desired = Number(r.desired);
      try {
        if (!apis.has(r.integrationId))
          apis.set(r.integrationId, await this.store.api(r.integrationId));
        if (desired <= 0) {
          await this.links.update(r.id, {
            lastSentPrice: desired,
            lastError: 'Preço zerado no Synk: não enviado à loja.',
          });
          continue;
        }
        await apis.get(r.integrationId)!(
          'PATCH',
          `/products/${encodeURIComponent(r.sku)}`,
          { price: desired.toFixed(2) },
        );
        await this.links.update(r.id, {
          lastSentPrice: desired,
          lastSyncedAt: new Date(),
          lastError: null,
        });
      } catch (err) {
        if (
          err instanceof StoreApiError &&
          err.status >= 400 &&
          err.status < 500 &&
          err.status !== 401 &&
          err.status !== 429
        ) {
          // Recusado pela loja (ex.: preço "de" menor): não insiste até o preço mudar
          await this.links.update(r.id, {
            lastSentPrice: desired,
            lastError: `Preço não aceito pela loja: ${err.message}`,
          });
        } else {
          await this.reportError(
            r.integrationId,
            `Envio de preço: ${this.messageOf(err)}`,
          );
        }
      }
    }
  }

  // ── Apoio ───────────────────────────────────────────────────

  private async createProduct(
    em: EntityManager,
    tenantId: string,
    label: string,
    p: StoreProduct,
    qtd: number,
  ): Promise<Product> {
    if (p.sku.length > 50)
      throw new SyncError(
        `O SKU ${p.sku} tem mais de 50 caracteres (limite do Synk).`,
      );
    const repo = em.getRepository(Product);
    const product = await repo.save(
      repo.create({
        sku: p.sku,
        nome: p.name.slice(0, 150),
        categoria: ProductCategory.OUTROS,
        preco: money(p.price),
        precoCusto: null,
        qtd,
        qtdMin: 0,
        foto: this.mainImage(p),
        ativo: p.active,
        isMateriaPrima: false,
        tenantId,
      }),
    );
    if (qtd > 0) {
      await em.getRepository(ProductMovement).save(
        em.getRepository(ProductMovement).create({
          tipo: MovementType.ENTRADA,
          qtd,
          motivo: `Estoque inicial importado da loja ${label}`.slice(0, 200),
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
      });
    Object.assign(link, patch, {
      externalId: externalId.slice(0, 100),
      internalId,
    });
    return repo.save(link);
  }

  private async fetchAll<T>(
    call: StoreApi,
    path: string,
    query = '',
  ): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; page <= 500; page++) {
      const res = await call<StorePage<T>>(
        'GET',
        `${path}?limit=200&page=${page}${query}`,
      );
      all.push(...res.data);
      if (!res.data.length || page * res.limit >= res.total) break;
    }
    return all;
  }

  private activeIntegrations() {
    return this.integrations
      .createQueryBuilder('i')
      .where('i.provider = :provider', {
        provider: MarketplaceProvider.LOJA_PROPRIA,
      })
      .andWhere(`i.status = 'connected' AND i.active = true`)
      .andWhere(`(i.sync_state->>'productsImportedAt') IS NOT NULL`)
      .getMany();
  }

  private settingsOf(row: MarketplaceIntegration): IntegrationSettings {
    return {
      ...DEFAULT_INTEGRATION_SETTINGS,
      importStatuses: [
        ...MARKETPLACE_CATALOG[MarketplaceProvider.LOJA_PROPRIA]
          .defaultImportStatuses,
      ],
      ...row.settings,
    };
  }

  private labelOf(row: MarketplaceIntegration) {
    return row.shopName || row.description || 'Site próprio';
  }

  private mainImage(p: StoreProduct): string | null {
    const img = [...(p.images ?? [])].sort(
      (a, b) => a.position - b.position,
    )[0];
    return img?.url ?? null;
  }

  private topicLabel(topic: string) {
    return topic.startsWith('order.')
      ? 'Pedido'
      : topic.startsWith('product.')
        ? 'Produto'
        : topic;
  }

  private messageOf(err: unknown): string {
    if (err instanceof SyncError) return err.message;
    if (err instanceof StoreApiError || err instanceof BadRequestException)
      return err instanceof StoreApiError
        ? this.store.errorMessage(err)
        : err.message;
    if (err instanceof Error && /limite|plano/i.test(err.message))
      return err.message;
    this.logger.error(err);
    return 'Erro inesperado na sincronização.';
  }

  /** Mostra o erro na conta (sem apagar o aviso de chave revogada). */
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

  /**
   * Roda `fn` com o lock de sincronização do banco (vale entre instâncias).
   * Sem `wait`, desiste se outro processo estiver sincronizando.
   */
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
        const locked = res[0]?.locked;
        if (!locked) return undefined;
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
