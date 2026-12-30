Você vai trabalhar no projeto da Líriou: `liriou-nest` (API NestJS + TypeORM + Postgres) e, só onde for preciso, `liriou-lp` (loja e painel admin em Next 16). O objetivo é preparar a Líriou para ser integrada ao **Synk**, um ERP (também NestJS) que vai ser o dono do estoque e gerenciar produtos e pedidos da loja, como Pluggar e UpSeller fazem com marketplaces.

Você constrói só o lado da Líriou. O lado do Synk será feito em outro projeto, seguindo exatamente o contrato descrito abaixo. Por isso, **não mude nomes de rotas, campos, cabeçalhos ou formatos** sem me avisar.

## Antes de codar

1. Leia o código de `products`, `kits`/`kit_compositions`, grupos de produto, `stock_movements`, `orders`, `payments` (webhook do Mercado Pago), `media`, autenticação do admin e as configurações do app (prefixo global, CORS, throttler, migrations).
2. Me devolva um plano curto: o que vai criar, quais tabelas e migrations, e qualquer ponto do contrato que não encaixe no modelo atual (por exemplo, se kit tem estoque próprio). Espere minha confirmação antes de implementar.

## Decisões já tomadas

- **O Synk é o dono do estoque.** Quando a integração estiver ativa, o estoque fica somente leitura no painel da Líriou, com o aviso "Estoque gerenciado pelo Synk". O Synk envia o saldo absoluto de cada SKU.
- **Cada produto da Líriou (cada cor) é um produto no Synk, casado pelo SKU.** O SKU precisa ser único e não vazio. Se houver SKUs repetidos ou vazios hoje, me avise.
- **Nome, preço, preço "de", descrição e ativo** podem ser editados nos dois lados; vale a última alteração. Campos de vitrine (slug, selo, cor em hex, foto de hover, grupos) continuam só na Líriou.
- **Frete e etiqueta continuam na Líriou (Frenet).**
- **A API de integração precisa ser genérica e documentada**, porque outras lojas poderão implementá-la depois.

## Entrega 1 — A venda passa a baixar o estoque (vale mesmo sem integração)

Hoje o carrinho só confere o saldo, e o estoque só muda por lançamento manual. Corrija isso:

- **Reserva ao criar o pedido** (`aguardando_pagamento`): disponível = saldo − reservado. O carrinho e o checkout usam o disponível.
- **Baixa ao confirmar o pagamento** (`pago`, pelo webhook do Mercado Pago): converte a reserva em saída.
- **Devolução** ao cancelar ou quando o pagamento expirar ou for recusado: libera a reserva, ou devolve o saldo se já tinha baixado.
- **Kits** reservam e baixam os componentes, na quantidade de cada composição. O disponível do kit é o mínimo de (disponível do componente ÷ quantidade).
- Tudo grava em `stock_movements` com tipo e motivo ("Pedido nº X"). É preciso ser **idempotente**: o mesmo webhook do Mercado Pago chegando duas vezes não pode baixar duas vezes.
- Use transação com lock na linha do produto (`pessimistic_write`) para que dois pedidos simultâneos não vendam a mesma última peça.

## Entrega 2 — Chave de integração

- Tabela `integration_api_keys`: id, nome, prefixo visível (ex.: `lir_live_ab12`), hash SHA-256 da chave, permissões, `last_used_at`, `revoked_at`, `created_at`.
- Formato da chave: `lir_live_` + 32 bytes aleatórios em base64url. **Ela é mostrada uma única vez**, ao gerar; o banco guarda só o hash.
- Guard próprio para as rotas `/integration/v1/*`: `Authorization: Bearer <chave>`, separado do login do admin. A chave inválida ou revogada recebe 401. Aplique um limite de requisições com o `@nestjs/throttler` (ex.: 120 por minuto por chave).
- Tela no admin, **Configurações → Integrações**: gerar chave, revogar, ver o último uso e o status dos webhooks (entrega 4).

## Entrega 3 — API de integração (`/integration/v1`, dentro do prefixo global atual, se houver)

### Convenções
- JSON em camelCase; datas em ISO 8601 UTC; **valores em reais como string com 2 casas** (`"129.90"`); pesos em gramas e medidas em centímetros (inteiros).
- Listas usam `?page=1&limit=100` (máximo 200), ordenadas por `updatedAt` crescente e depois `id`. Resposta: `{ "data": [...], "page": 1, "limit": 100, "total": 532 }`.
- `?updatedSince=<ISO>` filtra por `updatedAt >= updatedSince`. Inclua os registros excluídos (soft delete) com `deletedAt` preenchido.
- Erros: `{ "error": { "code": "SKU_NOT_FOUND", "message": "texto legível" } }`, com o status HTTP correto.

### Rotas
| Método e rota | Uso |
|---|---|
| `GET /integration/v1/store` | Testar conexão: `{ "name", "apiVersion": "1", "currency": "BRL", "stockManagedExternally": bool }` |
| `GET /integration/v1/products` | Produtos (inclui inativos e excluídos) |
| `GET /integration/v1/products/:sku` | Um produto |
| `PATCH /integration/v1/products/:sku` | Altera `name`, `description`, `price`, `compareAtPrice`, `active` (todos opcionais) |
| `PUT /integration/v1/stock` | Saldo absoluto em lote |
| `GET /integration/v1/orders` | Pedidos, com filtro opcional `?status=` |
| `GET /integration/v1/orders/:id` | Um pedido |
| `POST /integration/v1/orders/:id/fulfillment` | Nota fiscal, envio, rastreio e entrega informados pelo Synk |
| `PUT /integration/v1/webhook` | O Synk registra a URL e o segredo dos webhooks |
| `POST /integration/v1/webhook/test` | Envia um evento `ping` para a URL registrada |
| `PUT /integration/v1/settings` | `{ "stockManagedExternally": true }`: liga o estoque somente leitura |

### Produto
```json
{
  "id": "uuid", "sku": "SCR-ROSA", "name": "Scrunchie Rosa", "description": "...",
  "price": "29.90", "compareAtPrice": "39.90", "active": true,
  "color": { "name": "Rosa", "hex": "#F4A7B9" }, "group": { "id": "uuid", "name": "Scrunchies" },
  "images": [{ "url": "https://...", "position": 1 }],
  "weightGrams": 50, "dimensionsCm": { "length": 10, "width": 10, "height": 3 },
  "stock": { "onHand": 12, "reserved": 2, "available": 10 },
  "isKit": false, "kitComponents": [{ "sku": "SCR-AZUL", "quantity": 1 }],
  "createdAt": "...", "updatedAt": "...", "deletedAt": null
}
```

### Estoque
Requisição com o cabeçalho `Idempotency-Key: <uuid>`. A mesma chave repetida em até 24 h devolve a resposta original sem aplicar de novo.
```json
{ "items": [{ "sku": "SCR-ROSA", "quantity": 15 }] }
```
Resposta, item a item (um SKU com erro não derruba os outros):
```json
{ "results": [{ "sku": "SCR-ROSA", "status": "updated", "onHand": 15, "available": 13 }] }
```
`status`: `updated` | `unchanged` | `not_found` | `is_kit` (kit não recebe saldo direto). A quantidade é o **saldo físico** (`onHand`); as reservas continuam valendo. Cada ajuste gera um movimento "Ajuste pelo Synk".

### Pedido
```json
{
  "id": "uuid", "number": "1024", "status": "pago",
  "createdAt": "...", "paidAt": "...", "cancelledAt": null, "updatedAt": "...",
  "customer": { "name": "...", "document": "12345678900", "email": "...", "phone": "..." },
  "shippingAddress": { "zipCode": "...", "street": "...", "number": "...", "complement": "...", "district": "...", "city": "...", "state": "SP" },
  "items": [{ "sku": "SCR-ROSA", "name": "Scrunchie Rosa", "quantity": 2, "unitPrice": "29.90", "total": "59.80", "isKit": false }],
  "subtotal": "59.80", "discount": "5.98", "coupon": { "code": "BEMVINDA10" },
  "shipping": { "price": "18.50", "service": "PAC", "carrier": "Correios", "trackingCode": null, "labelUrl": null },
  "total": "72.32",
  "payment": { "provider": "mercadopago", "method": "pix", "status": "approved", "externalId": "...", "fee": "0.72", "installments": 1 },
  "fulfillment": null
}
```
`status` usa os valores atuais da Líriou (`aguardando_pagamento`, `pago`, `cancelado`). Se houver outros, inclua-os e me avise.

### Fulfillment
Todos os blocos são opcionais e cumulativos. Mostre esses dados em "Meus pedidos" na loja e no admin.
```json
{
  "invoice": { "key": "44 dígitos", "number": "123", "series": "1", "pdfUrl": "https://...", "issuedAt": "..." },
  "shipment": { "carrier": "Correios", "trackingCode": "AA123456789BR", "trackingUrl": "https://...", "shippedAt": "..." },
  "deliveredAt": null
}
```

## Entrega 4 — Webhooks de saída

- O Synk registra a URL e o segredo com `PUT /integration/v1/webhook`, no corpo `{ "url": "https://...", "secret": "..." }`. Guarde o segredo criptografado (AES-256-GCM com uma chave do `.env`).
- Use uma tabela **outbox** (`integration_webhook_deliveries`) gravada **na mesma transação** da mudança, e um worker que envia e repete em caso de falha. A espera cresce a cada tentativa: 1 min, 5 min, 30 min, 2 h, 6 h e 24 h. Depois disso o evento fica como falho, com um botão "reenviar" no admin. Só uma resposta 2xx conta como entregue; o timeout é de 10 s.
- Eventos: `order.created`, `order.paid`, `order.cancelled`, `order.updated`, `product.created`, `product.updated`, `product.deleted`, `stock.changed` e `ping`. **Não emita `stock.changed` nem `product.updated` para mudanças feitas pela própria API de integração**, para não criar um loop com o Synk.
- Corpo: `{ "id": "uuid do evento", "event": "order.paid", "createdAt": "...", "data": { ...o objeto completo, no mesmo formato da API } }`.
- Cabeçalhos:
  - `X-Liriou-Event: order.paid`
  - `X-Liriou-Delivery: <id do evento>` (o mesmo id em todas as tentativas)
  - `X-Liriou-Timestamp: <unix em segundos>`
  - `X-Liriou-Signature: sha256=<hex do HMAC-SHA256 de "<timestamp>.<corpo cru>" com o segredo>`

## Entrega 5 — Estoque somente leitura

Com `stockManagedExternally = true`, o formulário de produto e o lançamento manual de estoque no admin ficam bloqueados, com o aviso "Estoque gerenciado pelo Synk". A API do admin também recusa a alteração. As vendas da loja continuam reservando e baixando normalmente.

## Regras gerais

- Não quebre o fluxo atual da loja: carrinho, checkout, Mercado Pago, Frenet, cupons e avaliações.
- Crie migrations para tudo (nada de `synchronize` em produção) e variáveis novas no `.env.example`.
- Valide entradas com DTOs (`class-validator`). Nunca registre em log a chave ou o segredo.
- Escreva testes para: baixa, reserva e devolução de estoque (incluindo kits e webhook duplicado), o guard de chave, o idempotency do `PUT /stock` e a assinatura do webhook.
- Documente o contrato em `docs/api-integracao-v1.md`, com exemplos de requisição e resposta e a forma de verificar a assinatura. Esse arquivo é o que vou entregar para o time do Synk.
- No final, me diga o que foi feito, como gerar a chave em produção e qualquer ponto em que você precisou fugir deste contrato.
