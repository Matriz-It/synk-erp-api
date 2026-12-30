import { MarketplaceProvider } from '../enums/enums';

export interface MarketplaceOrderStatus {
  value: string;
  label: string;
}

export interface MarketplaceCatalogEntry {
  provider: MarketplaceProvider;
  name: string;
  /** Status de pedido da loja que podem ser escolhidos para importação */
  orderStatuses: MarketplaceOrderStatus[];
  /** Status marcados por padrão numa conta nova */
  defaultImportStatuses: string[];
}

/**
 * Lojas suportadas e os status de pedido de cada uma, como as APIs das lojas
 * os devolvem. É a fonte única: a tela recebe esta lista pela API.
 */
export const MARKETPLACE_CATALOG: Record<
  MarketplaceProvider,
  MarketplaceCatalogEntry
> = {
  [MarketplaceProvider.MERCADO_LIVRE]: {
    provider: MarketplaceProvider.MERCADO_LIVRE,
    name: 'Mercado Livre',
    orderStatuses: [
      { value: 'confirmed', label: 'Confirmado' },
      { value: 'payment_in_process', label: 'Pagamento em processamento' },
      { value: 'partially_paid', label: 'Parcialmente pago' },
      { value: 'paid', label: 'Pago' },
      { value: 'partially_refunded', label: 'Parcialmente reembolsado' },
      { value: 'pending_cancel', label: 'Cancelamento pendente' },
      { value: 'cancelled', label: 'Cancelado' },
    ],
    defaultImportStatuses: ['paid'],
  },
  [MarketplaceProvider.SHOPEE]: {
    provider: MarketplaceProvider.SHOPEE,
    name: 'Shopee',
    orderStatuses: [
      { value: 'UNPAID', label: 'Aguardando pagamento' },
      { value: 'READY_TO_SHIP', label: 'Pronto para envio (pago)' },
      { value: 'PROCESSED', label: 'Processado / etiqueta gerada' },
      { value: 'INVOICE_PENDING', label: 'Nota fiscal pendente' },
      { value: 'RETRY_SHIP', label: 'Reenvio' },
      { value: 'SHIPPED', label: 'Enviado / em trânsito' },
      {
        value: 'TO_CONFIRM_RECEIVE',
        label: 'Aguardando confirmação de recebimento',
      },
      { value: 'COMPLETED', label: 'Concluído' },
      { value: 'IN_CANCEL', label: 'Solicitação de cancelamento' },
      { value: 'CANCELLED', label: 'Cancelado' },
      { value: 'TO_RETURN', label: 'Devolução' },
    ],
    defaultImportStatuses: ['READY_TO_SHIP', 'INVOICE_PENDING'],
  },
  [MarketplaceProvider.TIKTOK_SHOP]: {
    provider: MarketplaceProvider.TIKTOK_SHOP,
    name: 'TikTok Shop',
    orderStatuses: [
      { value: 'UNPAID', label: 'Aguardando pagamento' },
      { value: 'ON_HOLD', label: 'Em espera' },
      { value: 'AWAITING_SHIPMENT', label: 'Aguardando envio' },
      { value: 'PARTIALLY_SHIPPING', label: 'Envio parcial' },
      { value: 'AWAITING_COLLECTION', label: 'Aguardando coleta' },
      { value: 'IN_TRANSIT', label: 'Em trânsito' },
      { value: 'DELIVERED', label: 'Entregue' },
      { value: 'COMPLETED', label: 'Concluído' },
      { value: 'CANCELLED', label: 'Cancelado' },
    ],
    defaultImportStatuses: ['AWAITING_SHIPMENT'],
  },
  [MarketplaceProvider.LOJA_PROPRIA]: {
    provider: MarketplaceProvider.LOJA_PROPRIA,
    name: 'Site próprio',
    orderStatuses: [
      { value: 'aguardando_pagamento', label: 'Aguardando pagamento' },
      { value: 'pago', label: 'Pago' },
      { value: 'cancelado', label: 'Cancelado' },
    ],
    defaultImportStatuses: ['pago'],
  },
};
