# Checklist: integração com site próprio (Líriou)

> Data: 28/12/2026 · Site: https://liriou.vercel.app · Código: `workspace/liriou/liriou-nest` (API) e `liriou-lp` (loja)
> Escopo: o que fazer no Synk **e** na Líriou para gerenciar anúncios, estoque unificado e pedidos da loja pelo Synk, como Pluggar e UpSeller fazem com marketplaces.

## Como ler este documento

- **Legenda:** ✅ já existe · 🟡 existe em parte · ⬜ falta fazer.
- **Onde:** **Synk** = `synk-erp-api` / `synk-erp` · **Líriou** = `liriou-nest` (a loja `liriou-lp` quase não muda).
- **Prioridade:** **P0** = sem isso não integra · **P1** = uso diário · **P2** = controle total.

## Resumo

A Líriou tem a mesma base técnica do Synk (NestJS + TypeORM + Postgres, Next 16) e já tem painel próprio com produtos, kits, grupos de cores, estoque com histórico, pedidos, Mercado Pago, frete e etiqueta pela Frenet, cupons e avaliações. **Não tem nenhuma porta de entrada para outro sistema**: o admin só aceita login de um usuário administrador e não avisa ninguém quando algo acontece.

Diferente do Mercado Livre, aqui **nós controlamos os dois lados**. Por isso a integração é: criar na Líriou uma **API de integração** (chave de acesso + rotas + avisos por webhook) e, no Synk, um **conector "Loja própria"** que usa essa API.

**Regra central (igual Pluggar/UpSeller): o Synk é o dono do estoque.** Toda venda, de qualquer canal, baixa o estoque no Synk, e o Synk envia o saldo novo para todos os canais (Líriou, Mercado Livre…). O painel da Líriou passa a mostrar o estoque como "gerenciado pelo Synk".

Três achados no código da Líriou que precisam ser resolvidos antes:

1. **A venda não baixa o estoque.** O carrinho confere o saldo, mas nem o pedido nem o pagamento confirmado descontam nada (`orders`, `payments`): o estoque só muda por lançamento manual. Hoje é possível vender mais do que existe, e o filtro "Só disponíveis" fica errado depois das vendas.
2. **Cada cor é um produto separado** (com SKU próprio), agrupado por "grupos de produto". Isso combina com o Synk, que não tem variações: **1 produto da Líriou = 1 produto do Synk, casados pelo SKU**.
3. **Kits** (`kit`, `kit_compositions`) precisam baixar o estoque dos componentes. O Synk já tem composição (`product_components`).

O trabalho do Synk aqui **é o mesmo núcleo** da integração com o Mercado Livre (vínculos, log, fila, estoque unificado, pedidos por canal). Como controlamos a Líriou, ela é o melhor lugar para construir e testar esse núcleo primeiro, e o Mercado Livre reaproveita depois.

---

## Fase 0 — Decisões (antes de codar)

| | Decisão | Recomendação |
|---|---|---|
| ⬜ | Quem é o dono do estoque | **Synk.** O painel da Líriou fica só leitura para estoque depois de conectar |
| ⬜ | Quem é o dono do cadastro (nome, preço, fotos) | **Os dois editam, o último vence**, com aviso de mudança vindo da Líriou. Campos de vitrine (slug, selo, cor em hex, foto de hover, grupos) continuam só na Líriou |
| ⬜ | Quando a venda baixa o estoque | **Reservar ao criar o pedido e confirmar no pagamento**; devolver se cancelar ou o pagamento expirar. Evita vender a mesma peça duas vezes durante o Pix |
| ⬜ | Quem gera etiqueta e frete | **Continua na Líriou (Frenet)** no começo; o Synk mostra o envio e o rastreio. Levar para o Synk depois, junto com a expedição do ML |
| ⬜ | Só a Líriou ou qualquer site | Fazer o contrato da API **genérico e documentado** ("API Synk para lojas próprias"), para outro cliente com site próprio poder implementar. A Líriou é a primeira |

## Fase 1 — Preparar a Líriou (P0)

| | Item | Detalhe |
|---|---|---|
| ⬜ | **Baixar estoque na venda** | Reserva na criação do pedido, baixa no `pago` (webhook do Mercado Pago), devolução no `cancelado`/expirado. Grava em `stock_movements` com o motivo (pedido nº X). Kits baixam os componentes |
| ⬜ | Chave de integração | Tabela `api_keys` (hash da chave, nome, permissões, último uso). Tela no admin para gerar e revogar. A chave aparece uma vez só |
| ⬜ | Guard de chave | `Authorization: Bearer <chave>` nas rotas `/integration/v1/*`, separado do login do admin. Limite de requisições (o `@nestjs/throttler` já está instalado) |
| ⬜ | `GET /integration/v1/store` | Nome da loja e versão da API: o Synk usa para "testar conexão" |
| ⬜ | `GET /integration/v1/products` | Paginado, com `updated_since`, incluindo inativos e excluídos (soft delete). Campos: id, SKU, nome, descrição, preço, preço "de", cor, fotos, peso e medidas, ativo, estoque, kit |
| ⬜ | `PUT /integration/v1/stock` | Define o saldo **absoluto** por SKU (em lote). Gera movimento "ajuste pelo Synk". Aceita `Idempotency-Key` para não aplicar duas vezes |
| ⬜ | `PATCH /integration/v1/products/:sku` | Preço, preço "de", nome, descrição, ativo |
| ⬜ | `GET /integration/v1/orders` | Paginado, com `updated_since` e status. Itens com SKU, cliente (nome, CPF, e-mail, telefone), endereço, frete, cupom, desconto, totais, pagamento |
| ⬜ | `POST /integration/v1/orders/:id/fulfillment` | O Synk informa nota fiscal (chave/DANFE), envio, rastreio e entregue |
| ⬜ | **Webhooks de saída** | Tabela de saída (`outbox`) + envio com repetição: `order.created`, `order.paid`, `order.cancelled`, `product.updated`, `product.deleted`. Assinatura HMAC-SHA256 no cabeçalho com segredo próprio |
| ⬜ | Estoque só leitura quando conectado | O formulário de produto e o lançamento manual mostram "Estoque gerenciado pelo Synk" (opção ligada pela integração) |

## Fase 2 — Conector "Loja própria" no Synk (P0)

| | Item | Detalhe |
|---|---|---|
| ✅ | Tela de integrações com várias contas | Já existe (estilo UpSeller) |
| ✅ | Novo canal `loja_propria` | No catálogo de lojas (`marketplace.constants.ts`) com os status da Líriou (`aguardando_pagamento`, `pago`, `cancelado`) |
| ✅ | Formulário de conexão | URL da API da loja + chave de integração (em vez de login OAuth) + segredo dos webhooks gerado pelo Synk. Chave e segredo guardados criptografados (`SecretBox`) |
| ✅ | Testar conexão | Chama `/integration/v1/store` e mostra o nome da loja como "conectada" |
| ✅ | Receber webhooks | Rota `/integrations/loja_propria/webhooks/:contaId` confere o HMAC (e o horário) e grava em `marketplace_notifications`, sem repetir. O webhook é cadastrado na loja ao conectar, com um ping de teste |
| ⬜ | Vínculos (`marketplace_links`) | Conta + tipo (produto, pedido) + id na loja + id no Synk. **Compartilhado com o ML** |
| ⬜ | Processador da fila | Lê as notificações pendentes, processa por tipo, repete com espera em caso de erro. **Compartilhado com o ML** |
| ⬜ | Log de sincronização | O que foi enviado e recebido, com erro legível, na tela da conta. **Compartilhado com o ML** |
| ⬜ | Sincronização de segurança | Tarefa periódica que puxa produtos e pedidos com `updated_since`, caso algum webhook se perca |

## Fase 3 — Catálogo (P0/P1)

| P | | Item | Detalhe |
|---|---|---|---|
| P0 | ⬜ | Campos que faltam no produto do Synk | Preço de venda, preço "de", descrição, várias fotos, peso e medidas, ativo por canal. **Os mesmos que o ML exige** (EAN, marca e NCM entram junto) |
| P0 | ⬜ | Importar produtos da loja | Primeira carga: casa por SKU; o que não existir no Synk é criado (com foto, preço, peso e estoque atual da loja como saldo inicial) |
| P0 | ⬜ | Tela de vínculo | Lista do que casou, do que ficou sem par e de SKU repetido, com vínculo manual |
| P1 | ✅/⬜ | Kits | O Synk já tem composição; importar a composição dos kits da Líriou e usar no cálculo de estoque |
| P1 | ⬜ | Mudanças vindas da loja | `product.updated` atualiza nome, preço e fotos no Synk (se a decisão da fase 0 for "os dois editam") |

## Fase 4 — Estoque unificado (P0)

| | Item | Detalhe |
|---|---|---|
| 🟡 | Saldo e histórico no Synk | `products.qtd` e `product_movements` já existem |
| ⬜ | Envio do saldo para os canais | Toda mudança de estoque no Synk (venda de qualquer canal, compra, ajuste, produção) coloca na fila o novo saldo para **todos** os anúncios vinculados (Líriou, Mercado Livre…) |
| ⬜ | Estoque de segurança e preço por canal | As opções já existem na configuração da conta (`stockSafetyMargin`, `priceAdjustmentPercent`): aplicar no envio |
| ⬜ | Reserva | Pedido aguardando pagamento reserva; disponível = saldo − reservado |
| ⬜ | Conferência diária | Compara o saldo do Synk com o de cada canal e corrige ou avisa as diferenças |
| ⬜ | Tela "Estoque unificado" | Por produto: saldo, reservado, disponível, e o que está publicado em cada canal (Líriou, ML, ML Full) com status de sincronização |

## Fase 5 — Pedidos (P0/P1)

| P | | Item | Detalhe |
|---|---|---|---|
| P0 | ⬜ | Pedido no Synk ligado ao canal | Canal, conta e nº do pedido na loja (mesma mudança necessária para o ML) |
| P0 | ⬜ | Importar pedido | `order.created`/`order.paid`: cria o pedido no Synk com itens pelo SKU, frete, cupom, desconto e totais. Seguindo as opções da conta (`importStatuses`, `considerShipping`, `considerDiscounts`, que já existem) |
| P0 | ⬜ | Baixa e devolução de estoque | Pago baixa, cancelado devolve, e o saldo novo vai para os outros canais |
| P0 | ⬜ | Cliente | Cria ou atualiza o cliente no Synk (nome, CPF, e-mail, telefone, endereço) |
| P1 | ⬜ | Financeiro | Lança em Contas a Receber o valor pago, com a tarifa do Mercado Pago se a loja informar |
| P1 | ⬜ | Status de volta para a loja | Faturado (chave da NF-e), enviado (rastreio) e entregue aparecem em "Meus pedidos" da loja |
| P1 | ⬜ | Tela de pedidos por canal | Filtro por canal (Líriou, ML) na tela de vendas |

## Fase 6 — Gerenciar anúncios pelo Synk (P1/P2)

| P | | Item | Detalhe |
|---|---|---|---|
| P1 | ⬜ | Tela "Anúncios" | Cada produto e onde está anunciado (Líriou, ML), com preço, estoque, status e último envio |
| P1 | ⬜ | Editar e pausar | Preço, preço "de", nome, descrição, ativar/pausar na loja a partir do Synk |
| P1 | ⬜ | Edição em massa | Preço e status de vários produtos de uma vez (ex.: +10% em todos os scrunchies) |
| P2 | ⬜ | Criar produto na loja pelo Synk | Precisa de `POST /integration/v1/products` com envio de fotos (a Líriou já tem o módulo `media`) |
| P2 | ⬜ | Publicar o mesmo produto na loja e no ML | Um cadastro no Synk, vários canais |

## Fase 7 — Expedição e nota fiscal (P1)

| | Item | Detalhe |
|---|---|---|
| ⬜ | **Emissão de NF-e** | Ver `docs/levantamento-nfe-nfce.md`. Bloqueia esta fase, como no ML |
| ⬜ | NF-e do pedido da loja | Gerada no Synk e enviada à loja (`fulfillment`) |
| ⬜ | Etiqueta | Fica na Líriou (Frenet). O Synk mostra o envio e pode disparar a geração por uma rota da API de integração |
| ⬜ | Fila de expedição única | Pedidos da Líriou e do ML juntos em separar → embalar → enviar (mesma tela da fase 5 do checklist do ML) |

## Fase 8 — Extras (P2)

| | Item | Detalhe |
|---|---|---|
| ⬜ | Relatórios por canal | Vendas, ticket médio e margem: Líriou × Mercado Livre |
| ⬜ | Cupons e promoções | Ver no Synk o desconto dado por cupom em cada pedido (já vem no pedido) |
| ⬜ | Clientes e recompra | Histórico de compras do cliente da loja no Synk |

---

## Ordem sugerida de entrega

| Entrega | Conteúdo | Resultado |
|---|---|---|
| 1 | Fase 1 (baixa de estoque na venda) | Corrige o risco de vender sem estoque na loja — vale mesmo sem integração |
| 2 | Fase 1 (API + chave + webhooks) + Fase 2 | Synk conectado à Líriou e testando a conexão |
| 3 | Fase 3 (importar e casar) + campos novos do produto | Todos os produtos da loja aparecem no Synk, vinculados |
| 4 | Fase 4 + Fase 5 (P0) | **Estoque unificado e pedidos entrando sozinhos** |
| 5 | Fase 6 (P1) + Fase 5 (P1) | Preço e status controlados pelo Synk, status do pedido de volta na loja |
| 6 | Fases 7 e 8 | Expedição, NF-e e relatórios |

As entregas 2 a 4 constroem o núcleo que o Mercado Livre também usa (vínculos, fila, log, estoque unificado, pedidos por canal). Depois delas, o ML precisa só da parte específica dele.

## Pendências de informação

1. As decisões da fase 0, principalmente quem é dono do estoque e quando a venda baixa o estoque.
2. A API da Líriou em produção (`liriou-api-production-….up.railway.app`) e a loja ficam como estão; a chave de integração é gerada no admin da Líriou depois da fase 1.
3. Se o estoque inicial da loja está correto hoje (ele será o saldo inicial no Synk na primeira importação).
