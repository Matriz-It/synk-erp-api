import type { PlanLimits } from './entities/plan.entity';

export interface PlanSeed {
  code: string;
  name: string;
  description: string;
  sortOrder: number;
  highlight: boolean;
  isCustom: boolean;
  priceMonthly: number | null;
  priceSemiannual: number | null;
  priceAnnual: number | null;
  limits: PlanLimits;
  features: string[];
}

const MB = 1;
const GB = 1024;

/**
 * Planos iniciais. Depois de criados, tudo é editado pelo painel admin
 * (/admin/planos) — mudar este arquivo não altera planos que já existem.
 * Preços são "por mês" em cada ciclo; null = ciclo não oferecido.
 */
export const DEFAULT_PLANS: PlanSeed[] = [
  {
    code: 'gratuito',
    name: 'Gratuito',
    description: 'Para quem está começando a vender',
    sortOrder: 0,
    highlight: false,
    isCustom: false,
    priceMonthly: 0,
    priceSemiannual: null,
    priceAnnual: null,
    limits: {
      ordersPerMonth: 600,
      marketplaceStores: 2,
      companies: 1,
      subaccounts: 0,
      mediaStorageMb: 500 * MB,
      nfeStorageMb: 100 * MB,
    },
    features: [],
  },
  {
    code: 'avancado',
    name: 'Avançado',
    description: 'Para aumentar as vendas da loja',
    sortOrder: 10,
    highlight: true,
    isCustom: false,
    priceMonthly: null,
    priceSemiannual: 359,
    priceAnnual: 329,
    limits: {
      ordersPerMonth: 6000,
      marketplaceStores: 15,
      companies: 8,
      subaccounts: 12,
      mediaStorageMb: 5 * GB,
      nfeStorageMb: 2 * GB,
    },
    features: [],
  },
  {
    code: 'profissional',
    name: 'Profissional',
    description: 'Para escalar a operação da equipe',
    sortOrder: 20,
    highlight: false,
    isCustom: false,
    priceMonthly: null,
    priceSemiannual: null,
    priceAnnual: 549,
    limits: {
      ordersPerMonth: 20000,
      marketplaceStores: 50,
      companies: 15,
      subaccounts: 30,
      mediaStorageMb: 15 * GB,
      nfeStorageMb: 6 * GB,
    },
    features: [],
  },
  {
    code: 'empresarial',
    name: 'Empresarial',
    description: 'Para quem passa de 20 mil pedidos por mês',
    sortOrder: 30,
    highlight: false,
    isCustom: false,
    priceMonthly: null,
    priceSemiannual: null,
    priceAnnual: 1249,
    limits: {
      ordersPerMonth: 90000,
      marketplaceStores: 200,
      companies: 50,
      subaccounts: 100,
      mediaStorageMb: 30 * GB,
      nfeStorageMb: 20 * GB,
    },
    features: [],
  },
  {
    code: 'personalizado',
    name: 'Personalizado',
    description:
      'Para operações acima de 90 mil pedidos por mês ou com necessidades específicas',
    sortOrder: 40,
    highlight: false,
    isCustom: true,
    priceMonthly: null,
    priceSemiannual: null,
    priceAnnual: null,
    limits: {
      ordersPerMonth: null,
      marketplaceStores: null,
      companies: null,
      subaccounts: null,
      mediaStorageMb: null,
      nfeStorageMb: null,
    },
    features: [
      'Análise da operação e solução sob medida para lojas, pedidos, CNPJs e equipe',
      'Gerente de conta dedicado',
      'Suporte personalizado 1 a 1',
    ],
  },
];
