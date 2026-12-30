export enum PurchaseOrderStatus {
  RASCUNHO = 'rascunho',
  PENDENTE = 'pendente',
  APROVADO = 'aprovado',
  RECEBIDO = 'recebido',
  CANCELADO = 'cancelado',
}

export enum FinanceStatus {
  ABERTO = 'aberto',
  PAGO = 'pago',
  CANCELADO = 'cancelado',
}

export enum BillOrigin {
  MANUAL = 'manual',
  BOLETO = 'boleto',
}

export enum OrderStatus {
  PENDENTE = 'pendente',
  EM_ANDAMENTO = 'em_andamento',
  ENTREGUE = 'entregue',
  CONCLUIDO = 'concluido',
  /** Cancelado no canal de venda (ex.: loja própria) depois de importado */
  CANCELADO = 'cancelado',
}

export enum QuoteStatus {
  RASCUNHO = 'rascunho',
  PENDENTE = 'pendente',
  APROVADO = 'aprovado',
  CANCELADO = 'cancelado',
  CONCLUIDO = 'concluido',
}

export enum ClienteTipo {
  PJ = 'PJ',
  PF = 'PF',
}

export enum ProductCategory {
  ALIMENTOS = 'alimentos',
  BEBIDAS = 'bebidas',
  LIMPEZA = 'limpeza',
  ELETRONICOS = 'eletronicos',
  PAPELARIA = 'papelaria',
  OUTROS = 'outros',
}

export enum MovementType {
  ENTRADA = 'entrada',
  SAIDA = 'saida',
}

export enum UserRole {
  PROPRIETARIO = 'proprietario',
  ADMIN = 'admin',
  FINANCEIRO = 'financeiro',
  VENDEDOR = 'vendedor',
  USER = 'user',
}

export enum UserStatus {
  ACTIVE = 'active',
  INACTIVE = 'inactive',
}

export enum TenantSegment {
  COMERCIO = 'comercio',
  INDUSTRIA = 'industria',
  SERVICOS = 'servicos',
  ECOMMERCE = 'ecommerce',
  LOGISTICA = 'logistica',
  OUTROS = 'outros',
}

/** Ciclo de cobrança da assinatura. O preço do plano é sempre guardado "por mês". */
export enum BillingCycle {
  MENSAL = 'mensal',
  SEMESTRAL = 'semestral',
  ANUAL = 'anual',
}

export enum TenantStatus {
  ACTIVE = 'active',
  INACTIVE = 'inactive',
  SUSPENDED = 'suspended',
}

export enum FaturaStatus {
  PENDENTE = 'pendente',
  PAGO = 'pago',
  CANCELADO = 'cancelado',
}

export enum NFeStatus {
  RASCUNHO = 'rascunho',
  AUTORIZADA = 'autorizada',
  REJEITADA = 'rejeitada',
  CANCELADA = 'cancelada',
}

export enum NFeModalidadeFrete {
  EMITENTE = '0',
  DESTINATARIO = '1',
  TERCEIROS = '2',
  PROPRIO_REMETENTE = '3',
  PROPRIO_DESTINATARIO = '4',
  SEM_FRETE = '9',
}

export enum MarketplaceProvider {
  MERCADO_LIVRE = 'mercado_livre',
  SHOPEE = 'shopee',
  TIKTOK_SHOP = 'tiktok_shop',
  /** Site próprio da empresa que implementa a API Synk para lojas próprias (ex.: Líriou) */
  LOJA_PROPRIA = 'loja_propria',
}

export enum IntegrationStatus {
  DISCONNECTED = 'disconnected',
  CONNECTED = 'connected',
  ERROR = 'error',
}
