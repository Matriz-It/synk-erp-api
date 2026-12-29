export const ML_API_URL = 'https://api.mercadolibre.com';
/** Tela de autorização do Mercado Livre Brasil */
export const ML_AUTH_URL = 'https://auth.mercadolivre.com.br/authorization';

const TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 3;

/** Erro devolvido pela API do Mercado Livre (status HTTP + corpo). */
export class MlApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
    readonly body: unknown,
  ) {
    super(message);
    this.name = 'MlApiError';
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * `fetch` para a API do ML com tempo limite e repetição em 429/5xx e falhas
 * de rede (espera crescente, respeitando `Retry-After`). Erros 4xx sobem na
 * hora como MlApiError.
 */
export async function mlFetchJson<T>(
  url: string,
  init: RequestInit = {},
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, {
        ...init,
        headers: { Accept: 'application/json', ...init.headers },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      lastError = err;
      if (attempt < MAX_ATTEMPTS) await sleep(500 * 2 ** attempt);
      continue;
    }

    const text = await res.text();
    const body: unknown = text ? safeJson(text) : null;
    if (res.ok) return body as T;

    const error = toMlError(res.status, body);
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt === MAX_ATTEMPTS) throw error;
    lastError = error;
    const retryAfter = Number(res.headers.get('retry-after'));
    await sleep(retryAfter > 0 ? retryAfter * 1000 : 500 * 2 ** attempt);
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function toMlError(status: number, body: unknown): MlApiError {
  const b = (typeof body === 'object' && body) || {};
  const code = 'error' in b && typeof b.error === 'string' ? b.error : null;
  const message =
    'message' in b && typeof b.message === 'string'
      ? b.message
      : `Mercado Livre respondeu ${status}`;
  return new MlApiError(status, code, message, body);
}
