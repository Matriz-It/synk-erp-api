/**
 * Etapa do pedido no fluxo de expedição (pedidos de canais com envio):
 * - `reservar`: falta estoque no Synk para separar;
 * - `emitir`: o canal espera a NF-e para liberar a etiqueta;
 * - `enviar`: em preparação / etiqueta ainda não liberada;
 * - `imprimir`: etiqueta pronta para imprimir;
 * - `retirada`: etiqueta impressa, aguardando coleta ou postagem;
 * - `full`: o próprio canal separa e envia (Mercado Livre Full);
 * - `enviado`, `entregue`, `cancelado`.
 */
export const ORDER_STAGES = [
  'reservar',
  'emitir',
  'enviar',
  'imprimir',
  'retirada',
  'full',
  'enviado',
  'entregue',
  'cancelado',
] as const;
export type OrderStage = (typeof ORDER_STAGES)[number];

/** Dados do pedido como vieram do canal (para a tela de pedidos). */
export interface OrderChannelData {
  provider: string;
  /** Id do pedido no canal */
  orderId: string;
  /** Carrinho: pedidos da mesma compra */
  packId?: string | null;
  status?: string | null;
  buyer?: {
    name?: string | null;
    nickname?: string | null;
    document?: string | null;
  };
  city?: string | null;
  state?: string | null;
  paidAt?: string | null;
  items?: {
    title: string;
    sku: string | null;
    variation?: string | null;
    quantity: number;
    unitPrice: number;
    thumbnail?: string | null;
    listingId?: string | null;
  }[];
  total?: number;
  /** Tarifa de venda do canal (soma dos itens) */
  saleFee?: number;
  /** Frete pago pelo comprador */
  shippingPaid?: number;
  shipment?: {
    id: string;
    status?: string | null;
    substatus?: string | null;
    /** fulfillment (Full), self_service (Flex), drop_off, xd_drop_off, cross_docking… */
    logisticType?: string | null;
    mode?: string | null;
    trackingNumber?: string | null;
    method?: string | null;
    /** Prazo para despachar */
    handlingLimit?: string | null;
    updatedAt?: string | null;
  } | null;
  /** Itens sem saldo suficiente no Synk quando o pedido entrou */
  stockShort?: { sku: string; missing: number }[];
  /** Usuário liberou a reserva manualmente */
  stockReleased?: boolean;
  url?: string | null;
}

const PICKUP_SUBSTATUSES = new Set([
  'printed',
  'in_pickup_list',
  'ready_for_pickup',
  'ready_for_dropoff',
  'dropped_off',
  'picked_up',
  'in_hub',
  'in_packing_list',
  'packed',
  'ready_to_pack',
]);
const SHIPPED_STATUSES = new Set(['shipped', 'not_delivered']);

/**
 * Etapa do pedido no fluxo a partir do status do pedido e do envio no canal.
 * `cancelled` = o pedido foi cancelado no Synk ou no canal.
 */
export function stageOf(
  data: OrderChannelData,
  cancelled: boolean,
): OrderStage {
  const s = data.shipment;
  if (cancelled || data.status === 'cancelled' || s?.status === 'cancelled')
    return 'cancelado';
  if (s?.status === 'delivered') return 'entregue';
  if (s && SHIPPED_STATUSES.has(s.status ?? '')) return 'enviado';
  if (s?.logisticType === 'fulfillment') return 'full';

  let stage: OrderStage = 'enviar';
  if (s?.status === 'ready_to_ship') {
    const sub = s.substatus ?? '';
    if (sub === 'invoice_pending') stage = 'emitir';
    else if (sub === 'buffered') stage = 'enviar';
    else if (PICKUP_SUBSTATUSES.has(sub)) stage = 'retirada';
    else stage = 'imprimir';
  }

  const held =
    !!data.stockShort?.length &&
    !data.stockReleased &&
    (stage === 'enviar' || stage === 'emitir' || stage === 'imprimir');
  return held ? 'reservar' : stage;
}
