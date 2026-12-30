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
