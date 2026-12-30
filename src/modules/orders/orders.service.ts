import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import {
  FinanceStatus,
  MovementType,
  OrderStatus,
} from '../../core/enums/enums';
import { Client } from '../clients/entities/client.entity';
import { ProductMovement } from '../products/entities/product-movement.entity';
import { Product } from '../products/entities/product.entity';
import { Receivable } from '../receivables/entities/receivable.entity';
import { Service } from '../services/entities/service.entity';
import { UsersService } from '../users/users.service';
import { CreateOrderDto, CreateOrderItemDto } from './dto/create-order.dto';
import { ListOrdersDto } from './dto/list-orders.dto';
import { UpdateOrderDto } from './dto/update-order.dto';
import { OrderItem } from './entities/order-item.entity';
import { Order } from './entities/order.entity';
import { PlansService } from '../plans/plans.service';
import {
  OrderChannelData,
  OrderStage,
  ORDER_STAGES,
  stageOf,
} from './channel-data';

/** Pedido vindo de um canal de venda, já com os itens resolvidos para produtos do Synk. */
export interface ChannelOrderInput {
  integrationId: string;
  /** Nome do canal (ex.: "Líriou") */
  label: string;
  /** Número do pedido no canal */
  externalNumber: string;
  clientId: string | null;
  status: OrderStatus;
  /** Conta a receber já nasce paga */
  pago: boolean;
  /**
   * Não gera saída de estoque ao concluir: a venda já está no saldo que o
   * Synk recebeu do canal (ex.: paga antes da primeira sincronização).
   */
  skipStock?: boolean;
  obs: string;
  descontoGlobal: number;
  formaPagamento: string | null;
  dataPagamento: string | null;
  /** Dados do canal (envio, comprador…): liga o pedido ao fluxo de expedição */
  channelData?: OrderChannelData | null;
  items: {
    productId: string;
    nome: string;
    sku: string;
    preco: number;
    qtd: number;
    desconto: number;
  }[];
}

/** Data de hoje (YYYY-MM-DD) no fuso de Brasília */
const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(
    new Date(),
  );

@Injectable()
export class OrdersService {
  constructor(
    @InjectRepository(Order) private readonly orderRepo: Repository<Order>,
    @InjectRepository(OrderItem)
    private readonly itemRepo: Repository<OrderItem>,
    @InjectRepository(Product)
    private readonly productRepo: Repository<Product>,
    @InjectRepository(Client) private readonly clientRepo: Repository<Client>,
    @InjectRepository(Receivable)
    private readonly receivableRepo: Repository<Receivable>,
    @InjectRepository(ProductMovement)
    private readonly movementRepo: Repository<ProductMovement>,
    @InjectRepository(Service)
    private readonly serviceRepo: Repository<Service>,
    private readonly usersService: UsersService,
    private readonly plans: PlansService,
  ) {}

  // Resolve o snapshot (nome/sku/preço) de um item — produto ou serviço
  private async resolveItemSnap(tenantId: string, item: CreateOrderItemDto) {
    if (!item.productId === !item.serviceId) {
      throw new BadRequestException(
        'Cada item deve ter productId ou serviceId',
      );
    }

    if (item.productId) {
      const product = await this.productRepo.findOneBy({
        id: item.productId,
        tenantId,
      });
      if (!product)
        throw new NotFoundException(
          `Produto não encontrado: ${item.productId}`,
        );
      return {
        productId: product.id,
        serviceId: null,
        nome: product.nome,
        sku: product.sku,
        preco: product.preco,
      };
    }

    const service = await this.serviceRepo.findOneBy({
      id: item.serviceId!,
      tenantId,
    });
    if (!service)
      throw new NotFoundException(`Serviço não encontrado: ${item.serviceId}`);
    return {
      productId: null,
      serviceId: service.id,
      nome: service.nome,
      sku: service.codigo,
      preco: service.preco,
    };
  }

  async list(tenantId: string, query: ListOrdersDto) {
    const qb = this.orderRepo
      .createQueryBuilder('o')
      .leftJoinAndSelect('o.client', 'client')
      .where('o.tenant_id = :tenantId', { tenantId })
      .orderBy('o.numero', 'DESC');

    if (query.status) {
      qb.andWhere('o.status = :status', { status: query.status });
    }
    if (query.etapa) {
      qb.andWhere('o.etapa = :etapa', { etapa: query.etapa });
    }

    if (query.search) {
      const q = query.search.toLowerCase();
      qb.andWhere(
        `(LOWER(client.razaoSocial) LIKE :q OR CAST(o.numero AS TEXT) LIKE :q
          OR LOWER(COALESCE(o.origin_number, '')) LIKE :q
          OR LOWER(COALESCE(o.channel_data->'buyer'->>'name', '')) LIKE :q
          OR LOWER(COALESCE(o.channel_data->'buyer'->>'nickname', '')) LIKE :q
          OR LOWER(COALESCE(o.channel_data->'shipment'->>'trackingNumber', '')) LIKE :q)`,
        { q: `%${q}%` },
      );
    }

    const orders = await qb.getMany();

    await Promise.all(
      orders.map(async (o) => {
        o.items = await this.itemRepo.findBy({ orderId: o.id });
      }),
    );

    return orders.map((o) => this.mapOrder(o));
  }

  /** Quantidade de pedidos em cada etapa do fluxo de expedição. */
  async stageCounts(tenantId: string): Promise<Record<OrderStage, number>> {
    const rows: { etapa: OrderStage; n: string }[] = await this.orderRepo.query(
      `SELECT etapa, COUNT(*) AS n FROM orders
        WHERE tenant_id = $1 AND etapa IS NOT NULL GROUP BY etapa`,
      [tenantId],
    );
    const counts = Object.fromEntries(
      ORDER_STAGES.map((s) => [s, 0]),
    ) as Record<OrderStage, number>;
    for (const r of rows) counts[r.etapa] = parseInt(r.n, 10);
    return counts;
  }

  /** Tira o pedido de "Para reservar": o usuário confirmou que tem a mercadoria. */
  async releaseStockHold(tenantId: string, id: string) {
    const order = await this.orderRepo.findOneBy({ id, tenantId });
    if (!order) throw new NotFoundException('Pedido não encontrado');
    if (!order.channelData)
      throw new BadRequestException('Este pedido não está no fluxo de envio.');
    order.channelData = { ...order.channelData, stockReleased: true };
    order.etapa = stageOf(
      order.channelData,
      order.status === OrderStatus.CANCELADO,
    );
    await this.orderRepo.save(order);
    return this.findOne(id, tenantId);
  }

  /**
   * Atualiza os dados do canal de um pedido (ex.: o envio mudou) e recalcula
   * a etapa, dentro da transação do chamador.
   */
  async updateChannelData(
    em: EntityManager,
    tenantId: string,
    orderId: string,
    patch: Partial<OrderChannelData>,
  ): Promise<void> {
    const repo = em.getRepository(Order);
    const order = await repo.findOneBy({ id: orderId, tenantId });
    if (!order?.channelData) return;
    order.channelData = { ...order.channelData, ...patch };
    order.etapa = stageOf(
      order.channelData,
      order.status === OrderStatus.CANCELADO,
    );
    await repo.save(order);
  }

  async create(tenantId: string, dto: CreateOrderDto) {
    await this.plans.assertWithinLimit(tenantId, 'ordersPerMonth');
    // clientId é opcional — venda rápida permite "Consumidor Final" sem vínculo
    const client = dto.clientId
      ? await this.clientRepo.findOneBy({ id: dto.clientId, tenantId })
      : null;
    if (dto.clientId && !client)
      throw new NotFoundException('Cliente não encontrado');

    const snaps = await Promise.all(
      dto.items.map((item) => this.resolveItemSnap(tenantId, item)),
    );

    const result = await this.orderRepo.query(
      `SELECT COALESCE(MAX(numero), 999) + 1 AS next FROM orders WHERE tenant_id = $1`,
      [tenantId],
    );
    const numero = parseInt(result[0].next as string, 10);
    const status = dto.status ?? OrderStatus.PENDENTE;

    const order = await this.orderRepo.save(
      this.orderRepo.create({
        numero,
        clientId: dto.clientId ?? null,
        status,
        obs: dto.obs?.trim() || null,
        descontoGlobal: dto.descontoGlobal ?? 0,
        formaPagamento: dto.formaPagamento?.trim() || null,
        dataPagamento: dto.dataPagamento || null,
        tenantId,
      }),
    );

    order.items = await Promise.all(
      dto.items.map((item, idx) => {
        const snap = snaps[idx];
        return this.itemRepo.save(
          this.itemRepo.create({
            orderId: order.id,
            productId: snap.productId,
            serviceId: snap.serviceId,
            nome: snap.nome,
            sku: snap.sku,
            preco: snap.preco,
            qtd: item.qtd,
            desconto: item.desconto ?? 0,
          }),
        );
      }),
    );

    if (client) order.client = client;

    // Gera conta a receber, saída de estoque e atualiza totais do cliente se já nasce concluído
    if (status === OrderStatus.CONCLUIDO) {
      await this.gerarContaReceber(order, client, tenantId, dto.pago);
      await this.gerarMovimentacaoSaida(order, tenantId, '');
      await this.atualizarTotaisCliente(order.clientId, tenantId);
    }

    return this.mapOrder(order);
  }

  async findOne(id: string, tenantId: string) {
    const order = await this.orderRepo.findOne({
      where: { id, tenantId },
      relations: ['client', 'items'],
    });
    if (!order) throw new NotFoundException('Pedido não encontrado');
    return {
      ...this.mapOrder(order),
      items: order.items.map((i) => this.mapItem(i)),
    };
  }

  async update(id: string, tenantId: string, dto: UpdateOrderDto, userId = '') {
    const order = await this.orderRepo.findOneBy({ id, tenantId });
    if (!order) throw new NotFoundException('Pedido não encontrado');
    if (order.status === OrderStatus.CANCELADO)
      throw new BadRequestException('Pedido cancelado não pode ser alterado');
    if (dto.status === OrderStatus.CANCELADO)
      throw new BadRequestException(
        'O cancelamento só acontece pelo canal de venda do pedido',
      );

    const wasNotConcluido = order.status !== OrderStatus.CONCLUIDO;

    if (dto.status !== undefined) {
      if (dto.status === OrderStatus.CONCLUIDO && wasNotConcluido) {
        order.concluidoEm = new Date().toISOString().split('T')[0];
      }
      order.status = dto.status;
    }
    if (dto.obs !== undefined) order.obs = dto.obs.trim() || null;
    if (dto.descontoGlobal !== undefined)
      order.descontoGlobal = dto.descontoGlobal;
    if (dto.formaPagamento !== undefined)
      order.formaPagamento = dto.formaPagamento?.trim() || null;
    if (dto.dataPagamento !== undefined)
      order.dataPagamento = dto.dataPagamento || null;

    const saved = await this.orderRepo.save(order);

    if (dto.items && dto.items.length > 0) {
      const snaps = await Promise.all(
        dto.items.map((item) => this.resolveItemSnap(tenantId, item)),
      );

      await this.itemRepo.delete({ orderId: id });

      saved.items = await Promise.all(
        dto.items.map((item, idx) => {
          const snap = snaps[idx];
          return this.itemRepo.save(
            this.itemRepo.create({
              orderId: saved.id,
              productId: snap.productId,
              serviceId: snap.serviceId,
              nome: snap.nome,
              sku: snap.sku,
              preco: snap.preco,
              qtd: item.qtd,
              desconto: item.desconto ?? 0,
            }),
          );
        }),
      );
    } else {
      saved.items = await this.itemRepo.findBy({ orderId: id });
    }

    saved.client = saved.clientId
      ? ((await this.clientRepo.findOneBy({ id: saved.clientId })) ??
        (undefined as any))
      : null;

    // Gera conta a receber, saída de estoque e atualiza totais do cliente ao concluir
    if (dto.status === OrderStatus.CONCLUIDO && wasNotConcluido) {
      await this.gerarContaReceber(saved, saved.client, tenantId, dto.pago);
      await this.gerarMovimentacaoSaida(saved, tenantId, userId);
      await this.atualizarTotaisCliente(saved.clientId, tenantId);
    }

    return this.mapOrder(saved);
  }

  async remove(id: string, tenantId: string) {
    const order = await this.orderRepo.findOneBy({ id, tenantId });
    if (!order) throw new NotFoundException('Pedido não encontrado');
    if (order.status !== OrderStatus.PENDENTE) {
      throw new BadRequestException(
        'Apenas pedidos com status "pendente" podem ser excluídos',
      );
    }
    await this.orderRepo.remove(order);
  }

  // ── Pedidos vindos de canais de venda (loja própria, marketplaces) ──

  /**
   * Cria um pedido importado de um canal, dentro da transação do chamador.
   * Itens já resolvidos (produto, preço e desconto do canal). Nascendo
   * concluído, gera conta a receber, saída de estoque e totais do cliente,
   * como um pedido concluído no Synk.
   */
  async createFromChannel(
    em: EntityManager,
    tenantId: string,
    input: ChannelOrderInput,
  ): Promise<Order> {
    await this.plans.assertWithinLimit(tenantId, 'ordersPerMonth');

    // Serializa a numeração dos pedidos da empresa até o fim da transação
    await em.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
      `orders:${tenantId}`,
    ]);
    const result: { next: string }[] = await em.query(
      `SELECT COALESCE(MAX(numero), 999) + 1 AS next FROM orders WHERE tenant_id = $1`,
      [tenantId],
    );
    const numero = parseInt(result[0].next, 10);
    const concluded = input.status === OrderStatus.CONCLUIDO;

    const orderRepo = em.getRepository(Order);
    const itemRepo = em.getRepository(OrderItem);
    const order = await orderRepo.save(
      orderRepo.create({
        numero,
        clientId: input.clientId,
        status: input.status,
        obs: input.obs || null,
        descontoGlobal: input.descontoGlobal,
        formaPagamento: input.formaPagamento,
        dataPagamento: input.dataPagamento,
        concluidoEm: concluded ? today() : null,
        originIntegrationId: input.integrationId,
        originLabel: input.label.slice(0, 100),
        originNumber: input.externalNumber.slice(0, 60),
        channelData: input.channelData ?? null,
        tenantId,
      }),
    );
    order.items = await itemRepo.save(
      input.items.map((i) =>
        itemRepo.create({
          orderId: order.id,
          productId: i.productId,
          serviceId: null,
          nome: i.nome.slice(0, 150),
          sku: i.sku.slice(0, 50),
          preco: i.preco,
          qtd: i.qtd,
          desconto: i.desconto,
        }),
      ),
    );

    if (input.channelData) {
      // Falta saldo para separar? O pedido entra em "Para reservar"
      if (concluded && !input.skipStock)
        input.channelData.stockShort = await this.stockShortfall(
          em,
          tenantId,
          input.items,
        );
      order.channelData = input.channelData;
      order.etapa = stageOf(input.channelData, false);
      await orderRepo.save(order);
    }

    if (concluded)
      await this.concludeEffects(
        em,
        order,
        tenantId,
        input.pago,
        input.skipStock ?? false,
      );
    return order;
  }

  /** Itens cujo saldo no Synk não cobre o pedido (antes da baixa). */
  private async stockShortfall(
    em: EntityManager,
    tenantId: string,
    items: ChannelOrderInput['items'],
  ): Promise<{ sku: string; missing: number }[]> {
    const need = new Map<string, { sku: string; qtd: number }>();
    for (const i of items) {
      const cur = need.get(i.productId);
      need.set(i.productId, { sku: i.sku, qtd: (cur?.qtd ?? 0) + i.qtd });
    }
    const short: { sku: string; missing: number }[] = [];
    for (const [productId, n] of need) {
      const product = await em
        .getRepository(Product)
        .findOneBy({ id: productId, tenantId });
      const missing = n.qtd - Math.max(0, product?.qtd ?? 0);
      if (missing > 0) short.push({ sku: n.sku, missing });
    }
    return short;
  }

  /** Conclui um pedido do canal (ex.: o pagamento foi confirmado depois). */
  async concludeFromChannel(
    em: EntityManager,
    tenantId: string,
    orderId: string,
    pago: boolean,
    dataPagamento: string | null,
  ): Promise<void> {
    const order = await em
      .getRepository(Order)
      .findOneBy({ id: orderId, tenantId });
    if (
      !order ||
      order.status === OrderStatus.CONCLUIDO ||
      order.status === OrderStatus.CANCELADO
    )
      return;
    order.status = OrderStatus.CONCLUIDO;
    order.concluidoEm = today();
    if (dataPagamento) order.dataPagamento = dataPagamento;
    await em.getRepository(Order).save(order);
    await this.concludeEffects(em, order, tenantId, pago, false);
  }

  /**
   * Cancela um pedido do canal. Se já estava concluído, devolve o estoque e
   * cancela a conta a receber.
   */
  async cancelFromChannel(
    em: EntityManager,
    tenantId: string,
    orderId: string,
    motivo: string,
  ): Promise<void> {
    const orderRepo = em.getRepository(Order);
    const order = await orderRepo.findOneBy({ id: orderId, tenantId });
    if (!order || order.status === OrderStatus.CANCELADO) return;
    const wasConcluded = order.status === OrderStatus.CONCLUIDO;
    order.status = OrderStatus.CANCELADO;
    if (order.channelData) order.etapa = 'cancelado';
    await orderRepo.save(order);
    if (!wasConcluded) return;

    // Devolve exatamente o que saiu do estoque quando o pedido foi concluído
    const movRepo = em.getRepository(ProductMovement);
    const saidas = await movRepo
      .createQueryBuilder('m')
      .innerJoin(Product, 'p', 'p.id = m.product_id')
      .where('p.tenant_id = :tenantId', { tenantId })
      .andWhere('m.tipo = :tipo', { tipo: MovementType.SAIDA })
      .andWhere('m.motivo = :motivo', {
        motivo: `Pedido de Venda #${order.numero} — concluído`,
      })
      .getMany();
    for (const saida of saidas) {
      const product = await em
        .getRepository(Product)
        .createQueryBuilder('p')
        .setLock('pessimistic_write')
        .where('p.id = :id', { id: saida.productId })
        .getOne();
      if (!product) continue;
      product.qtd += saida.qtd;
      await em.getRepository(Product).save(product);
      await movRepo.save(
        movRepo.create({
          tipo: MovementType.ENTRADA,
          qtd: saida.qtd,
          motivo:
            `Pedido de Venda #${order.numero} cancelado — ${motivo}`.slice(
              0,
              200,
            ),
          saldoApos: product.qtd,
          operador: 'Sistema',
          productId: product.id,
          userId: 'sistema',
        }),
      );
    }
    await em
      .getRepository(Receivable)
      .update(
        { tenantId, descricao: `Pedido de Venda #${order.numero}` },
        { status: FinanceStatus.CANCELADO },
      );
    await this.atualizarTotaisCliente(order.clientId, tenantId, em);
  }

  private async concludeEffects(
    em: EntityManager,
    order: Order,
    tenantId: string,
    pago: boolean,
    skipStock: boolean,
  ) {
    const client = order.clientId
      ? await em.getRepository(Client).findOneBy({ id: order.clientId })
      : null;
    await this.gerarContaReceber(order, client, tenantId, pago, em);
    if (!skipStock) await this.gerarMovimentacaoSaida(order, tenantId, '', em);
    await this.atualizarTotaisCliente(order.clientId, tenantId, em);
  }

  // ── Atualização de totais do cliente ────────────────────────────

  private async atualizarTotaisCliente(
    clientId: string | null,
    tenantId: string,
    em: EntityManager = this.orderRepo.manager,
  ): Promise<void> {
    if (!clientId) return; // venda rápida sem cliente vinculado
    // Recalcula a partir de todos os pedidos CONCLUÍDOS do cliente (fonte de verdade)
    const result = await em.query(
      `SELECT
         COUNT(o.id)::int AS total_pedidos,
         COALESCE(SUM(
           (SELECT COALESCE(SUM(i.preco * i.qtd - i.desconto), 0)
            FROM order_items i WHERE i.order_id = o.id)
           - o.desconto_global
         ), 0)::numeric AS total_gasto
       FROM orders o
       WHERE o.client_id = $1
         AND o.tenant_id = $2
         AND o.status = 'concluido'`,
      [clientId, tenantId],
    );

    const { total_pedidos, total_gasto } = result[0];
    await em.getRepository(Client).update(
      { id: clientId, tenantId },
      {
        totalPedidos: parseInt(total_pedidos, 10),
        totalGasto: parseFloat(total_gasto),
      },
    );
  }

  // ── Saída automática de estoque ao concluir pedido ──────────────

  private async gerarMovimentacaoSaida(
    order: Order,
    tenantId: string,
    userId: string,
    em: EntityManager = this.orderRepo.manager,
  ): Promise<void> {
    const items = order.items?.length
      ? order.items
      : await em.getRepository(OrderItem).findBy({ orderId: order.id });

    const operador = userId
      ? await this.usersService
          .findById(userId)
          .then((u) => u?.name ?? u?.email ?? 'Sistema')
      : 'Sistema';

    for (const item of items) {
      if (!item.productId) continue; // serviços não movimentam estoque
      const product = await em.getRepository(Product).findOneBy({
        id: item.productId,
        tenantId,
      });
      if (!product) continue;

      const saldoApos = Math.max(0, product.qtd - item.qtd);

      await em.getRepository(ProductMovement).save(
        em.getRepository(ProductMovement).create({
          tipo: MovementType.SAIDA,
          qtd: item.qtd,
          motivo: `Pedido de Venda #${order.numero} — concluído`,
          saldoApos,
          operador,
          productId: product.id,
          userId: userId || 'sistema',
        }),
      );

      product.qtd = saldoApos;
      await em.getRepository(Product).save(product);
    }
  }

  // ── Geração automática de Conta a Receber ───────────────────────

  private async gerarContaReceber(
    order: Order,
    client: Client | null | undefined,
    tenantId: string,
    pago = false,
    em: EntityManager = this.orderRepo.manager,
  ): Promise<void> {
    const descricao = `Pedido de Venda #${order.numero}`;
    const receivableRepo = em.getRepository(Receivable);

    // Não duplica se já existe uma conta para este pedido
    const existente = await receivableRepo.findOne({
      where: { tenantId, descricao },
    });
    if (existente) return;

    const items = order.items?.length
      ? order.items
      : await em.getRepository(OrderItem).findBy({ orderId: order.id });

    const subtotal = items.reduce((acc, i) => acc + i.preco * i.qtd, 0);
    const descontosItem = items.reduce((acc, i) => acc + i.desconto, 0);
    const total = Math.max(
      0,
      subtotal - descontosItem - (order.descontoGlobal ?? 0),
    );

    if (total <= 0) return;

    const hoje = new Date().toISOString().split('T')[0];
    const vencimento =
      order.dataPagamento ??
      (pago
        ? hoje
        : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
            .toISOString()
            .split('T')[0]);

    const numResult = await receivableRepo.query(
      `SELECT COALESCE(MAX(numero), 0) + 1 AS next FROM receivables WHERE tenant_id = $1`,
      [tenantId],
    );
    const numero = parseInt(numResult[0].next, 10);

    await receivableRepo.save(
      receivableRepo.create({
        numero,
        parceiro: client?.razaoSocial ?? 'Não informado',
        descricao,
        valor: total,
        vencimento,
        status: pago ? FinanceStatus.PAGO : FinanceStatus.ABERTO,
        categoria: 'clientes',
        obs: order.obs,
        tenantId,
        // Se pago, registra data e valor recebido imediatamente
        ...(pago && {
          pagoEm: order.dataPagamento ?? hoje,
          valorPago: total,
        }),
      }),
    );
  }

  // ── Mappers ──────────────────────────────────────────────────────

  private mapOrder(order: Order) {
    const items = order.items ?? [];
    const subtotal = items.reduce((acc, i) => acc + i.preco * i.qtd, 0);
    const descontosItem = items.reduce((acc, i) => acc + i.desconto, 0);
    const desconto = descontosItem + order.descontoGlobal;
    const total = Math.max(0, subtotal - desconto);

    return {
      id: order.id,
      numero: order.numero,
      cliente: order.client?.razaoSocial ?? '',
      clienteId: order.clientId,
      status: order.status,
      itens: items.length,
      subtotal,
      desconto,
      total,
      criadoEm: order.createdAt.toISOString().split('T')[0],
      obs: order.obs ?? '',
      formaPagamento: order.formaPagamento ?? null,
      dataPagamento: order.dataPagamento ?? null,
      origem: order.originLabel
        ? { canal: order.originLabel, numero: order.originNumber }
        : null,
      etapa: order.etapa ?? null,
      canal: order.channelData ?? null,
    };
  }

  private mapItem(i: OrderItem) {
    return {
      id: i.id,
      productId: i.productId,
      serviceId: i.serviceId,
      tipo: i.serviceId ? 'servico' : 'produto',
      nome: i.nome,
      sku: i.sku,
      preco: i.preco,
      qtd: i.qtd,
      desconto: i.desconto,
      total: i.preco * i.qtd - i.desconto,
    };
  }
}
