# Checklist: integração completa com o Mercado Livre

> Data: 28/12/2026 · App do Mercado Livre aprovado (modo produção) · Escopo: `synk-erp-api` e `synk-erp`
> Atualizado em 28/12/2026: fases 0 e 1 entregues (conexão da conta), falta testar com conta real após configurar o domínio público.

## Como ler este documento

- **Base:** o que a API do Mercado Livre permite fazer, comparado com o que ERPs do mercado oferecem (UpSeller, Bling, hubs). A Pluggar não publica a lista de recursos da integração dela, então **falta cruzar com as telas da Pluggar** que o cliente usa (ver [pendências](#pendencias-de-informacao)).
- **Legenda:** ✅ já existe · 🟡 existe em parte · ⬜ falta fazer.
- **Prioridade:** **P0** = sem isso a integração não funciona · **P1** = o que o cliente usa todo dia · **P2** = diferencial / controle total.
- As fases estão em ordem de dependência: cada uma usa o que a anterior entregou.

## Resumo

Hoje o Synk tem **a tela de integrações e o cadastro de contas** (várias contas por marketplace), mas **nenhuma comunicação real com o Mercado Livre**. O código não lê as chaves do app, não faz login no ML e não recebe notificações.

Para o cliente sair da Pluggar, o mínimo é as **fases 0 a 4**: conectar a conta, importar e casar anúncios com produtos, sincronizar estoque, receber pedidos e emitir NF-e e etiqueta. As fases 5 a 8 levam ao "controle total".

Dois bloqueios fora da integração:

1. **Cadastro de produto incompleto:** faltam campos que o ML exige para anunciar (EAN/GTIN, marca, peso e medidas, descrição, várias fotos, variações, NCM). Ver [fase 2](#fase-2-anuncios).
2. **NF-e ainda não é emitida de verdade** (ver `docs/levantamento-nfe-nfce.md`). Sem NF-e autorizada, não há etiqueta do Mercado Envios para a maioria dos vendedores. A emissão fiscal é pré-requisito da [fase 4](#fase-4-envios-etiquetas-e-nf-e).

---

## Fase 0 — Fundação (P0)

| | Item | Detalhe |
|---|---|---|
| ✅ | Variáveis no Railway | `ML_CLIENT_ID`, `ML_CLIENT_SECRET`, `ML_REDIRECT_URI` lidas pela API (`app.mercadoLivre`). Novo: `FRONT_URL`. Falta o **domínio público** da API |
| ✅ | Cliente HTTP do ML | `MlClientService` + `ml-http.ts`: token renovado antes de vencer e após 401/403 de token, repetição em 429/5xx/rede com espera e `Retry-After`, tempo limite de 20 s |
| 🟡 | Fila de tarefas em segundo plano | As notificações já são guardadas na tabela `marketplace_notifications` (pendentes = `processed_at` nulo). Falta o processador que lê a fila — entra com a fase 4 |
| ✅ | Criptografia dos tokens | AES-256-GCM (`common/crypto/secret-box.ts`), chave derivada do `APP_SECRET`. **Trocar o `APP_SECRET` obriga a reconectar as contas** |
| ⬜ | Log de sincronização | Tabela com cada evento (o quê, quando, sucesso/erro), visível na tela da integração. Alimenta `lastSyncAt` e `lastError`, que já existem. Entra com a fase 2 |
| ✅ | Vínculo externo genérico | `marketplace_links` com tipos `listing` (anúncio/variação), `order` e `shipment`, e os dados do anúncio em `meta` |

## Fase 1 — Conectar conta (P0)

| | Item | Detalhe |
|---|---|---|
| ✅ | Tela de integrações com várias contas | Layout estilo UpSeller, já pronto |
| ✅ | Botão "Conectar Mercado Livre" | Leva ao login do ML com PKCE e `state` criptografado (empresa, usuário, validade de 10 min) |
| ✅ | Rota de retorno (`/integrations/mercado_livre/callback`) | A API repassa para o front (`/dashboard/configuracoes/integracoes/mercado-livre/retorno`), que conclui com a sessão do usuário (`POST /integrations/mercado_livre/complete`): troca o código, busca `/users/me`, salva apelido e id do vendedor |
| ✅ | Renovação automática do token | Sob demanda, 10 min antes de vencer, com trava da linha (`SELECT … FOR UPDATE`). Só `invalid_grant` apaga os tokens; chave do app errada não desconecta ninguém |
| ✅ | Conta desconectada / reautorizar | Status "erro" com a mensagem para reconectar, mostrada na lista de contas |
| ✅ | Impedir a mesma conta ML em duas empresas | Verificação na conexão + índice único (`provider`, `external_shop_id`) |
| ✅ | Limite de lojas do plano | Já bloqueia no cadastro; precisa valer também na conexão |

## Fase 2 — Anúncios

**Pré-requisito no cadastro de produto** (hoje o produto tem só SKU, nome, categoria, custo, estoque e uma foto):

| | Campo | Por quê |
|---|---|---|
| ⬜ | Preço de venda (por canal) | Hoje só existe custo |
| ⬜ | EAN/GTIN, marca, modelo | Obrigatórios na maioria das categorias e para o catálogo |
| ⬜ | Peso e medidas da embalagem | Cálculo de frete do Mercado Envios |
| ⬜ | Descrição longa e várias fotos | O anúncio exige; fotos com fundo branco ajudam a qualidade |
| ⬜ | Variações (cor, tamanho…) com SKU próprio | Anúncios com variação são a maioria em moda e acessórios |
| ⬜ | NCM, origem, CEST | Para a NF-e da venda |

**Integração:**

| P | | Item | Detalhe |
|---|---|---|---|
| P0 | ✅ | Importar anúncios da conta | "Sincronizar anúncios": busca ativos e pausados (`search_type=scan`) e lê em lotes de 20 com `include_attributes=all`. Cada variação é uma unidade |
| P0 | 🟡 | Casar anúncio ↔ produto | ✅ Automático pelo SKU (`seller_custom_field` ou `SELLER_SKU`), inclusive por variação; sem produto no Synk, cria (sem SKU, usa o código MLB). ⬜ Tela para casar à mão |
| P1 | ⬜ | Lista de anúncios no Synk | Status, preço, estoque, vendas, tipo (Clássico/Premium), logística (Full/Flex/Coleta), saúde/qualidade |
| P1 | ⬜ | Editar anúncio | Preço, estoque, título, fotos, descrição (`/items/{id}/description`), pausar/ativar/encerrar |
| P1 | ⬜ | Edição em massa | Preço e estoque de vários anúncios de uma vez (planilha ou tela) |
| P1 | ⬜ | Criar anúncio a partir do produto | Sugestão de categoria (`/sites/MLB/domain_discovery/search`), atributos obrigatórios da categoria (`/categories/{id}/attributes`), envio de fotos, tipo de anúncio |
| P2 | ⬜ | Catálogo do ML | Associar ao produto de catálogo (`/products`), disputar a "ganhadora" do catálogo |
| P2 | ⬜ | Replicar anúncio entre contas | Copiar anúncios de uma conta ML para outra do mesmo cliente |
| P2 | ⬜ | Qualidade do anúncio | Mostrar pendências que o ML aponta (fotos, atributos, ficha técnica) |

## Fase 3 — Estoque e preço (P0/P1)

| P | | Item | Detalhe |
|---|---|---|---|
| P0 | ✅ | Estoque do Synk → ML | Fila a cada 15 s: só envia quando o saldo muda (`last_sent_qty`). Variações vão juntas no `PUT /items` (todas, para não apagar nenhuma). Recusas do ML ficam no vínculo sem repetir |
| P0 | ✅ | Baixa de estoque na venda ML | Venda paga vira pedido concluído e baixa o estoque. Full e vendas anteriores à sincronização não baixam |
| P1 | ✅/⬜ | Kits e composição | O Synk já tem `product_components`; falta usar no cálculo de estoque do anúncio (estoque do kit = menor componente) |
| P1 | ✅ | Estoque de segurança por canal | `stockSafetyMargin` da conta |
| P1 | 🟡 | Estoque Full separado | ✅ Anúncios Full são vinculados e não recebem saldo do Synk. ⬜ Ler o estoque do armazém Full e alertar |
| P1 | ⬜ | Flex + Full no mesmo anúncio | Se o Full zera, o ML pausa o anúncio mesmo com estoque Flex: tratar e avisar |
| P1 | ⬜ | Preço Synk → ML | Regra por canal (custo + margem + tarifa do ML + frete) |
| P2 | ⬜ | Calculadora de tarifas | Tarifa de venda por categoria e tipo de anúncio (`/sites/MLB/listing_prices`) para mostrar a margem real |

## Fase 4 — Pedidos (P0)

| P | | Item | Detalhe |
|---|---|---|---|
| P0 | 🟡 | Receber notificações | ✅ Fila processada a cada 15 s com nova tentativa espaçada: `orders_v2`, `shipments`, `items`. ⬜ `questions`, `messages`, `claims` |
| P0 | 🟡 | Recuperar notificações perdidas | ✅ Conferência a cada 5 min (`/orders/search` por data de atualização; o cursor só avança sem erro) e atualização dos envios em andamento. ⬜ `missed_feeds` e reimportação manual por período |
| P0 | ✅ | Importar pedido | Itens, preço, tarifa, frete, comprador, pagamento, envio, foto do anúncio |
| P0 | 🟡 | Carrinho (pack) | ✅ Nº do carrinho no pedido e selo "Carrinho". ⬜ Juntar os pedidos do carrinho numa expedição/NF-e |
| P0 | ✅ | Dados de faturamento do comprador | `billing_info`: com CPF/CNPJ cria/atualiza o cliente com o endereço de entrega |
| P0 | ✅ | Pedido no Synk ligado ao canal | `origin_*`, `etapa` e `channel_data` (comprador, envio, rastreio, logística, itens) |
| P0 | ✅ | Status sincronizado | Pago → concluído; cancelado → cancelado com estorno do estoque; envio → etapa (emitir, enviar, imprimir, retirada, full, enviado, entregue) |
| P0 | ✅ | Comprador como cliente | Quando o ML libera o documento; senão o comprador aparece no pedido |
| P1 | ✅ | Importar pedidos antigos | Na primeira sincronização: últimos 30 dias ainda não enviados, sem baixar estoque |
| P1 | ✅ | Tela de pedidos por canal | Vendas › Pedidos com barra de etapas (Para reservar, emitir, enviar, imprimir, retirada, Full, enviados, entregues, cancelados) e cartões no estilo UpSeller |
| P1 | 🟡 | Financeiro | ✅ Tarifa e frete no pedido. ⬜ Conta a receber pelo valor líquido e data de liberação do Mercado Pago (hoje entra pelo valor bruto) |

## Fase 5 — Envios, etiquetas e NF-e (P0/P1)

| P | | Item | Detalhe |
|---|---|---|---|
| P0 | ⬜ | **Emissão de NF-e real** | Ver `docs/levantamento-nfe-nfce.md`. Bloqueia esta fase |
| P0 | ⬜ | NF-e a partir do pedido ML | Um clique (e em lote) gera a NF-e com os dados do comprador e do produto |
| P0 | ⬜ | Enviar NF-e ao ML | Subir o XML no pack (`/packs/{id}/fiscal_documents`). O ML só libera a etiqueta depois disso |
| P0 | ✅ | Imprimir etiqueta | PDF ou ZPL (térmica), uma ou várias de uma vez (até 50). Depois de imprimir, o pedido vai para "Para retirada" |
| P1 | 🟡 | Fila de expedição | ✅ Etapas e "Liberar para envio" (Para reservar). ⬜ Lista de separação (picking) |
| P1 | ⬜ | Bipagem / conferência | Ler o código de barras para conferir o item antes de fechar o pacote |
| P1 | ✅ | Rastreio e status do envio | Rastreio, situação, prazo para despachar e contagem regressiva |
| P1 | ✅ | Tipos de logística | Coleta, Agência, Flex e Full identificados no pedido; Full só acompanha |
| P2 | ⬜ | Coleta agendada e romaneio | Lista do que vai na coleta do dia |

## Fase 6 — Atendimento (P1)

| P | | Item | Detalhe |
|---|---|---|---|
| P1 | ⬜ | Perguntas pré-venda | Listar e responder (`/questions/search`, `POST /answers`) de todas as contas numa caixa só, com tempo de resposta |
| P1 | ⬜ | Modelos de resposta | Respostas prontas com variáveis (nome, produto) |
| P2 | ⬜ | Resposta automática | Regras por palavra-chave e fora do horário comercial |
| P1 | ⬜ | Mensagens pós-venda | Conversa com o comprador por pedido (`/messages/packs/{pack}/sellers/{seller}`), anexos, mensagem automática na venda/envio |
| P1 | ⬜ | Reclamações e devoluções | Listar e acompanhar (`/post-purchase/v1/claims/search`), prazos, enviar evidências e mensagens, devoluções |
| P2 | ⬜ | Avaliações | Feedback do comprador (`orders feedback`) |
| P2 | ⬜ | Bloqueio de compradores | Lista de bloqueados |

## Fase 7 — Desempenho e reputação (P2)

| | Item | Detalhe |
|---|---|---|
| ⬜ | Reputação da conta | Termômetro, reclamações, atrasos e cancelamentos (`/users/{id}` → `seller_reputation`), com alerta quando piorar |
| ⬜ | Relatórios por canal | Vendas, ticket médio, margem real por anúncio/produto/conta (usa a tela `relatorios`, que já existe) |
| ⬜ | Visitas e conversão | `/visits/items` por anúncio |
| ⬜ | Curva ABC e produtos parados | Cruzando vendas ML com o estoque do Synk |

## Fase 8 — Promoções e publicidade (P2)

| | Item | Detalhe |
|---|---|---|
| ⬜ | Promoções do ML | Ver e aderir a campanhas, ofertas do dia, descontos próprios (`/seller-promotions`) |
| ⬜ | Sugestão de preço | Tópico `price_suggestion` do ML |
| ⬜ | Mercado Ads | Ver investimento e retorno das campanhas de produto patrocinado (se o app tiver a permissão) |

---

## Ordem sugerida de entrega

| Entrega | Conteúdo | Resultado para o cliente |
|---|---|---|
| 1 | Fases 0 e 1 | Conecta a conta ML e vê "conectado" no Synk |
| 2 | Fase 2 (importar e casar) + campos novos do produto | Vê todos os anúncios ligados aos produtos |
| 3 | Fase 3 (P0) + Fase 4 (P0) | Pedidos entram sozinhos e o estoque fica igual nos dois lados |
| 4 | Emissão de NF-e + Fase 5 (P0) | Fatura e imprime etiqueta sem sair do Synk — **ponto em que dá para largar a Pluggar** |
| 5 | Fase 6 + restante da Fase 5 | Atendimento e expedição completos |
| 6 | Fases 7 e 8 + P2 das fases anteriores | Controle total |

A mesma estrutura (cliente HTTP, fila, vínculos, notificações) serve depois para Shopee e TikTok Shop: as fases 0 e 4 são feitas uma vez e reaproveitadas.

## Pendências de informação

1. **Telas da Pluggar:** prints do menu e das telas de anúncios, pedidos, expedição e atendimento que o cliente usa hoje, para conferir se falta algo aqui e para priorizar o que ele mais usa.
2. **Logística do cliente:** usa Full, Flex, Coleta ou Agência? Quantos pedidos por dia? Isso define a ordem das fases 3 e 5.
3. **Domínio real da API** no Railway, para registrar as URLs de retorno e de notificações no DevCenter.
4. **Permissões do app no DevCenter:** conferir se estão marcadas as de anúncios, vendas, envios, comunicações (perguntas e mensagens), reclamações e promoções. Sem a permissão, a API recusa a chamada.
5. **Emissor de NF-e:** decidir entre emitir direto na SEFAZ ou usar um serviço intermediário (ver `docs/levantamento-nfe-nfce.md`). Bloqueia a entrega 4.
