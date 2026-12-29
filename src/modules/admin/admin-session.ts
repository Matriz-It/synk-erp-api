import { createHash, timingSafeEqual } from 'crypto';

/** Escopo gravado no token do painel — impede que um token de tenant passe pelo guard. */
export const PLATFORM_ADMIN_SCOPE = 'platform_admin';

export interface PlatformAdminConfig {
  email: string;
  password: string;
  jwtSecret: string;
  sessionHours: number;
}

export interface PlatformAdminToken {
  sub: string;
  scope: typeof PLATFORM_ADMIN_SCOPE;
}

export function isAdminConfigured(cfg: PlatformAdminConfig): boolean {
  return !!cfg.email && !!cfg.password && cfg.jwtSecret.length >= 32;
}

/** Comparação em tempo constante (o hash iguala o tamanho das entradas). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}
