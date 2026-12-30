import { Injectable } from '@nestjs/common';
import { MlAuthService } from './ml-auth.service';
import { ML_API_URL, MlApiError, mlFetchJson } from './ml-http';

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

/**
 * Chamadas autenticadas à API do Mercado Livre em nome de uma conta
 * conectada. Cuida do token (renova antes de vencer e uma vez após 401).
 *
 * Uso: `ml.get<Item>(integrationId, '/items/MLB123')`.
 */
@Injectable()
export class MlClientService {
  constructor(private readonly auth: MlAuthService) {}

  get<T>(
    integrationId: string,
    path: string,
    query?: Record<string, string | number>,
  ) {
    return this.request<T>(integrationId, 'GET', path, undefined, query);
  }

  post<T>(integrationId: string, path: string, body?: unknown) {
    return this.request<T>(integrationId, 'POST', path, body);
  }

  put<T>(integrationId: string, path: string, body?: unknown) {
    return this.request<T>(integrationId, 'PUT', path, body);
  }

  /**
   * Baixa um arquivo (ex.: etiquetas em PDF/ZPL). Mesmo cuidado com o token;
   * erros 4xx/5xx sobem como MlApiError.
   */
  async download(
    integrationId: string,
    path: string,
    query?: Record<string, string | number>,
  ): Promise<{ data: Buffer; contentType: string }> {
    const url = new URL(path, ML_API_URL);
    for (const [k, v] of Object.entries(query ?? {}))
      url.searchParams.set(k, String(v));

    const call = async (token: string) => {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) {
        const text = await res.text();
        let body: unknown = text;
        try {
          body = JSON.parse(text);
        } catch {
          /* texto puro */
        }
        const b = (typeof body === 'object' && body) || {};
        const message =
          'message' in b && typeof b.message === 'string'
            ? b.message
            : `Mercado Livre respondeu ${res.status}`;
        const code =
          'error' in b && typeof b.error === 'string' ? b.error : null;
        throw new MlApiError(res.status, code, message, body);
      }
      return {
        data: Buffer.from(await res.arrayBuffer()),
        contentType:
          res.headers.get('content-type') ?? 'application/octet-stream',
      };
    };

    const token = await this.auth.accessToken(integrationId);
    try {
      return await call(token);
    } catch (err) {
      if (!isTokenRejected(err)) throw err;
      return call(await this.auth.accessToken(integrationId, true));
    }
  }

  async request<T>(
    integrationId: string,
    method: Method,
    path: string,
    body?: unknown,
    query?: Record<string, string | number>,
  ): Promise<T> {
    const url = new URL(path, ML_API_URL);
    for (const [k, v] of Object.entries(query ?? {}))
      url.searchParams.set(k, String(v));

    const call = (token: string) =>
      mlFetchJson<T>(url.toString(), {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });

    const token = await this.auth.accessToken(integrationId);
    try {
      return await call(token);
    } catch (err) {
      if (!isTokenRejected(err)) throw err;
      return call(await this.auth.accessToken(integrationId, true));
    }
  }
}

/**
 * Token recusado: 401, ou o 403 "policy returned UNAUTHORIZED" que o ML
 * devolve para token inválido/revogado. Outros 403 são falta de permissão.
 */
function isTokenRejected(err: unknown): boolean {
  if (!(err instanceof MlApiError)) return false;
  return (
    err.status === 401 ||
    (err.status === 403 && /policy returned UNAUTHORIZED/i.test(err.message))
  );
}
