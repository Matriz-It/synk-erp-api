import { registerAs } from '@nestjs/config';

export default registerAs('app', () => ({
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: parseInt(process.env.APP_PORT ?? '3000', 10),
  secret: process.env.APP_SECRET ?? 'fallback_secret',
  /** Endereço público da API, com o prefixo /api/v1 (usado nos webhooks). */
  url: (
    process.env.APP_URL ??
    'https://synk-erp-api-production-4c418180.up.railway.app/api/v1'
  ).replace(/\/+$/, ''),

  jwt: {
    accessSecret: process.env.JWT_ACCESS_SECRET ?? 'access_secret',
    accessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN ?? '15m',
    refreshSecret: process.env.JWT_REFRESH_SECRET ?? 'refresh_secret',
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN ?? '7d',
  },

  mail: {
    host: process.env.MAIL_HOST ?? 'smtp.mailtrap.io',
    port: parseInt(process.env.MAIL_PORT ?? '587', 10),
    user: process.env.MAIL_USER ?? '',
    pass: process.env.MAIL_PASS ?? '',
    from: process.env.MAIL_FROM ?? 'noreply@synkerp.com',
  },

  totp: {
    appName: process.env.TOTP_APP_NAME ?? 'SynkERP',
  },

  tokens: {
    inviteTtlHours: parseInt(process.env.INVITE_TOKEN_TTL_HOURS ?? '48', 10),
    resetTtlHours: parseInt(process.env.RESET_TOKEN_TTL_HOURS ?? '2', 10),
  },

  billing: {
    adminSecret:
      process.env.BILLING_ADMIN_SECRET ?? 'change_me_billing_admin_secret',
  },

  /**
   * Painel do dono da plataforma (/admin no front). Sem as três variáveis
   * o painel fica desligado — não há valor padrão de propósito.
   */
  platformAdmin: {
    email: process.env.ADMIN_EMAIL ?? '',
    password: process.env.ADMIN_PASSWORD ?? '',
    jwtSecret: process.env.ADMIN_JWT_SECRET ?? '',
    sessionHours: parseInt(process.env.ADMIN_SESSION_HOURS ?? '8', 10),
  },

  /** Endereço público do front, para onde voltam os fluxos de login de marketplaces. */
  frontUrl: (
    process.env.FRONT_URL ??
    process.env.CORS_ORIGIN?.split(',')[0] ??
    'http://localhost:3001'
  ).replace(/\/+$/, ''),

  /** App do Synk no DevCenter do Mercado Livre. Sem as três, a conexão fica desligada. */
  mercadoLivre: {
    clientId: (process.env.ML_CLIENT_ID ?? '').trim(),
    clientSecret: (process.env.ML_CLIENT_SECRET ?? '').trim(),
    redirectUri: (process.env.ML_REDIRECT_URI ?? '').trim(),
  },

  mercadopago: {
    accessToken: process.env.MP_ACCESS_TOKEN ?? '',
    webhookSecret: process.env.MP_WEBHOOK_SECRET ?? '',
  },
}));
