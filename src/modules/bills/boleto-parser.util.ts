const BANCOS: Record<string, string> = {
  '001': 'Banco do Brasil',
  '033': 'Santander',
  '041': 'Banrisul',
  '077': 'Banco Inter',
  '104': 'Caixa Econômica Federal',
  '121': 'Banco Agibank',
  '197': 'Stone',
  '208': 'BTG Pactual',
  '212': 'Banco Original',
  '237': 'Bradesco',
  '260': 'Nubank',
  '290': 'PagSeguro',
  '336': 'C6 Bank',
  '341': 'Itaú',
  '380': 'PicPay',
  '422': 'Banco Safra',
  '655': 'Banco Votorantim',
  '707': 'Banco Daycoval',
  '748': 'Sicredi',
  '756': 'Sicoob',
};

// Base clássica (Circular BACEN 2926): fator 0000 = 1997-10-07. Estourou o limite de
// 4 dígitos (fator 9999) em 2025-02-21 — desde então a FEBRABAN reiniciou a contagem
// em fator 1000 = 2025-02-22 ("nova base"). O mesmo valor numérico de fator pode
// corresponder a datas bem diferentes dependendo de qual base o boleto usa, e o
// código de barras não informa qual delas foi usada — por isso calculamos as duas
// possibilidades e ficamos com a que cai mais perto de hoje (dentro de uma janela
// plausível); fora dela, devolvemos null e deixamos o usuário preencher.
const BASE_ANTIGA_MS = Date.UTC(1997, 9, 7);
const BASE_NOVA_MS = Date.UTC(2025, 1, 22);
const FATOR_INICIAL_BASE_NOVA = 1000;
const JANELA_PLAUSIVEL_MS = 3 * 365 * 24 * 60 * 60 * 1000; // ~3 anos para cada lado de hoje

function fatorParaVencimento(fatorVencimento: number): string | null {
  if (fatorVencimento <= 0) return null;

  const candidatos = [
    new Date(BASE_ANTIGA_MS + fatorVencimento * 86400000),
    new Date(
      BASE_NOVA_MS + (fatorVencimento - FATOR_INICIAL_BASE_NOVA) * 86400000,
    ),
  ];

  const agora = Date.now();
  let melhor: Date | null = null;
  let melhorDistancia = Infinity;
  for (const candidato of candidatos) {
    const distancia = Math.abs(candidato.getTime() - agora);
    if (distancia < JANELA_PLAUSIVEL_MS && distancia < melhorDistancia) {
      melhor = candidato;
      melhorDistancia = distancia;
    }
  }

  return melhor ? melhor.toISOString().split('T')[0] : null;
}

export interface BoletoParseado {
  codigoBarras: string;
  banco: string;
  bancoNome: string;
  valor: number;
  vencimento: string | null;
}

/**
 * Calcula o DV geral do código de barras (posição 5, base 11, pesos 2-9 cíclicos
 * da direita para a esquerda sobre os outros 43 dígitos).
 */
function calcularDvGeral(digitos43: string): number {
  const pesos = [2, 3, 4, 5, 6, 7, 8, 9];
  let soma = 0;
  let pesoIdx = 0;
  for (let i = digitos43.length - 1; i >= 0; i--) {
    soma += Number(digitos43[i]) * pesos[pesoIdx];
    pesoIdx = (pesoIdx + 1) % pesos.length;
  }
  const resto = soma % 11;
  if (resto === 0 || resto === 1 || resto === 10) return 1;
  return 11 - resto;
}

export function parseBoletoBarcode(raw: string): BoletoParseado {
  const codigoBarras = raw.replace(/\D/g, '');
  if (codigoBarras.length !== 44) {
    throw new Error('Código de barras inválido: deve ter 44 dígitos');
  }

  const banco = codigoBarras.slice(0, 3);
  const dvInformado = Number(codigoBarras[4]);
  const semDv = codigoBarras.slice(0, 4) + codigoBarras.slice(5);
  const dvCalculado = calcularDvGeral(semDv);
  if (dvCalculado !== dvInformado) {
    throw new Error(
      'Código de barras inválido: dígito verificador não confere',
    );
  }

  const fatorVencimento = Number(codigoBarras.slice(5, 9));
  const valor = Number(codigoBarras.slice(9, 19)) / 100;
  const vencimento = fatorParaVencimento(fatorVencimento);

  return {
    codigoBarras,
    banco,
    bancoNome: BANCOS[banco] ?? `Banco ${banco}`,
    valor,
    vencimento,
  };
}
