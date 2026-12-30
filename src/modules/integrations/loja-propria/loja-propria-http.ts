/**
 * Cliente HTTP da "API Synk para lojas próprias" (contrato v1, implementado
 * primeiro pela Líriou). Erros da loja vêm como
 * `{ "error": { "code", "message", "fields"? } }`.
 */

const TIMEOUT_MS = 15_000;

export class StoreApiError extends Error {
  constructor(
    /** 0 = a loja não respondeu (rede, DNS, timeout) */
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Formato de `GET /store` */
export interface StoreInfo {
  name: string;
  apiVersion: string;
  currency: string;
  stockManagedExternally: boolean;
}

export interface WebhookTestResult {
  id: string;
  delivered: boolean;
  statusCode: number | null;
  error: string | null;
}

export async function storeRequest<T>(
  baseUrl: string,
  apiKey: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  path: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
        'User-Agent': 'Synk-ERP/1',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...extraHeaders,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new StoreApiError(
      0,
      'UNREACHABLE',
      'A loja não respondeu. Confira a URL da API.',
    );
  }

  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // corpo não é JSON (ex.: página de erro do provedor)
  }

  if (!res.ok) {
    const err = (json as { error?: { code?: string; message?: string } })
      ?.error;
    throw new StoreApiError(
      res.status,
      err?.code ?? `HTTP_${res.status}`,
      err?.message ?? `A loja respondeu com erro ${res.status}.`,
    );
  }
  if (json === null) {
    throw new StoreApiError(
      res.status,
      'INVALID_RESPONSE',
      'A URL respondeu, mas não parece ser a API de integração da loja.',
    );
  }
  return json as T;
}

// ── Formatos do contrato v1 ─────────────────────────────────────

export interface StorePage<T> {
  data: T[];
  page: number;
  limit: number;
  total: number;
}

export interface StoreProduct {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  /** Reais em texto, ex.: "129.90" */
  price: string;
  compareAtPrice: string | null;
  active: boolean;
  images: { url: string; position: number }[];
  weightGrams: number | null;
  stock: { onHand: number; reserved: number; available: number };
  isKit: boolean;
  updatedAt: string;
  deletedAt: string | null;
}

export interface StoreOrderItem {
  sku: string;
  name: string;
  quantity: number;
  unitPrice: string;
  total: string;
  isKit: boolean;
  /** Peças que saem do estoque; quantidade por kit */
  kitComponents: { sku: string; name: string; quantity: number }[];
}

export type StoreOrderStatus = 'aguardando_pagamento' | 'pago' | 'cancelado';

export interface StoreOrder {
  id: string;
  number: string;
  status: StoreOrderStatus;
  createdAt: string;
  paidAt: string | null;
  cancelledAt: string | null;
  updatedAt: string;
  cancellation: { source: string; reason: string | null } | null;
  customer: {
    name: string;
    document: string | null;
    email: string | null;
    phone: string | null;
  };
  shippingAddress: {
    zipCode: string;
    street: string;
    number: string;
    complement: string | null;
    district: string;
    city: string;
    state: string;
  } | null;
  items: StoreOrderItem[];
  subtotal: string;
  discount: string;
  coupon: { code: string } | null;
  shipping: {
    price: string;
    service: string | null;
    carrier: string | null;
  } | null;
  total: string;
  payment: {
    method: string;
    status: string;
    installments: number | null;
  } | null;
}

export interface StockResult {
  sku: string;
  status: 'updated' | 'unchanged' | 'not_found' | 'is_kit';
  onHand?: number;
  available?: number;
}

/** Chamada autenticada à API de uma loja já conectada */
export type StoreApi = <T>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) => Promise<T>;
