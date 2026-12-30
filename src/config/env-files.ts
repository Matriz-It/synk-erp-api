/**
 * Arquivos de ambiente, em ordem de prioridade (o primeiro que definir uma
 * variável vence; variáveis já definidas no processo vencem todos):
 * - `ENV_FILE` escolhe o arquivo (ex.: `ENV_FILE=.env.prd` para rodar uma
 *   migration local contra a produção);
 * - sem ele, `NODE_ENV=production` usa `.env.prd` e o resto usa `.env.dev`;
 * - `.env` fica como reserva.
 *
 * Na Railway não há arquivo: as variáveis vêm do painel.
 */
export function envFiles(): string[] {
  const chosen =
    process.env.ENV_FILE?.trim() ||
    (process.env.NODE_ENV === 'production' ? '.env.prd' : '.env.dev');
  return [...new Set([chosen, '.env'])];
}
