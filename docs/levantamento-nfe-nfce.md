# Levantamento fiscal: NF-e (pendências) e NFC-e (o que falta)

> Data: 23/12/2026 · Escopo: `synk-erp-api` e `synk-erp`, só leitura, nenhum código alterado.

## Resumo

**Hoje o Synk só cadastra rascunhos de NF-e. Nenhuma nota é transmitida à SEFAZ e nenhuma tem validade fiscal.** Não há geração de XML, assinatura digital, comunicação com a SEFAZ nem DANFE. O botão "Emitir NF-e" só salva o rascunho, e o "Gerar NF-e" do pedido mostra o aviso "em breve".

A NFC-e (modelo 65) usa praticamente o mesmo mecanismo de emissão da NF-e (modelo 55): XML, assinatura, SEFAZ e eventos. Por isso o caminho mais curto para as duas é **construir uma única camada de emissão que atenda os modelos 55 e 65**, e não uma depois da outra.

Antes de começar a NFC-e, há uma decisão de negócio a confirmar com o contador do cliente: **vendas de e-commerce e marketplace normalmente exigem NF-e (modelo 55), não NFC-e.** A NFC-e é voltada para a venda presencial (ou entrega em domicílio) ao consumidor final, dentro do mesmo estado. Ver a [seção 4](#4-nfc-e-modelo-65).

---

## 1. O que já existe

| Parte | Onde | Situação |
|---|---|---|
| Cadastro de NF-e (CRUD) | `modules/nfe/` na API | Funciona: criar, listar, ver, editar e excluir rascunho |
| Itens e vencimentos (duplicatas) | `nfe-item.entity.ts`, `nfe-vencimento.entity.ts` | Funciona |
| Tela de listagem e formulário de nova NF-e | `synk-erp/src/components/nfe/nfe-view.tsx` (1.194 linhas) | Lista e cria. Não abre detalhe, não edita e não exclui |
| Configuração fiscal da empresa | `tenant_configs`: CRT, série, ambiente, CFOP/CST padrão, alíquotas ICMS/IBS/CBS | Salva, mas **a emissão não usa** |
| Certificado A1 (.pfx) | `tenant_configs.certificado_base64` / `certificado_senha` | Upload funciona; armazenamento inseguro (ver 2.1) |
| Campos de chave de acesso e protocolo | `nfes.chave_acesso`, `nfes.protocolo` | Existem, nunca são preenchidos |
| Status | `rascunho`, `autorizada`, `rejeitada`, `cancelada` | Só `rascunho` é usado de fato |

**Não existe:** biblioteca de NF-e/SEFAZ, geração ou assinatura de XML, DANFE, eventos (cancelamento, carta de correção), inutilização, contingência, ligação Pedido → NF-e, NFC-e e PDV.

---

## 2. Pendências da NF-e

### 2.1 Bugs e riscos no que já existe

| # | Problema | Onde | Impacto |
|---|---|---|---|
| 1 | **A API aceita `status` livre** no criar e no editar. Qualquer chamada pode gravar uma nota como `autorizada` sem passar pela SEFAZ | `nfe.service.ts` (`create`: `status: dto.status`; `update`: aceita `dto.status`), `create-nfe.dto.ts` | Alto: falsificação de status |
| 2 | **Senha e arquivo do certificado em texto puro** no banco | `tenant-config.entity.ts` (`certificado_senha` varchar) | Alto: quem acessar o banco consegue assinar notas em nome do cliente |
| 3 | **Certificado não é validado no upload**: não confere a senha, a validade nem se o CNPJ do certificado é o da empresa | `tenant-config.service.ts` | Médio: o erro só aparece na hora de emitir |
| 4 | **A validade do certificado nunca é salva**: é digitada à mão e o `saveCertificado` não envia `certificadoValidade` | `empresa-view.tsx` (`saveCertificado`) | Médio: não dá para avisar que o certificado vai vencer |
| 5 | **Numeração com `MAX(numero)+1`**: ignora a série, não usa a `serieNfe` da configuração, sofre condição de corrida e não tem restrição de unicidade `(tenant, modelo, série, número)` | `nfe.service.ts` (`create`), migration `1778783518829-nfe.ts` | Alto: duas notas com o mesmo número são rejeitadas pela SEFAZ |
| 6 | O número é atribuído **já no rascunho**. Na SEFAZ, número pulado precisa ser inutilizado | `nfe.service.ts` | Médio |
| 7 | **O total da nota soma as bases de IBS e CBS**, e o campo `valorCBS` recebe a *base* do CBS | `nfe-view.tsx` (`totalNF` soma `baseIBSn + baseCBSn`; payload `valorCBS: baseCBSn`) | Alto: total errado |
| 8 | **Totais calculados só no front**; a API grava `valorTotal`, ICMS etc. sem recalcular | `nfe.service.ts` | Alto: XML com totais inconsistentes é rejeitado |
| 9 | **CFOP 5102, CST 00 e ICMS 18% fixos** no front. Ignoram a configuração da empresa, a operação interestadual (6xxx) e o Simples Nacional (que usa CSOSN, não CST) | `nfe-view.tsx` (`addItem`, `cfopPadrao: '5102'`) | Alto: imposto errado |
| 10 | O editar não valida se o novo `clientId` é da mesma empresa | `nfe.service.ts` (`update`) | Médio: referência a cliente de outra empresa |
| 11 | Nota, itens e vencimentos são gravados **sem transação** | `nfe.service.ts` (`create`/`update`) | Baixo: rascunho incompleto se algo falhar no meio |
| 12 | Botão **"Emitir NF-e" só salva rascunho**, e o **"Ver" não tem ação**. Não há tela de detalhe, edição nem exclusão | `nfe-view.tsx` | Usabilidade: engana o usuário |
| 13 | "Gerar NF-e" no pedido só mostra "em breve" | `novo-pedido.tsx` | Funcionalidade ausente |
| 14 | `finalidade` é texto (`NORMAL`, `DEVOLUÇÃO`), mas a SEFAZ usa código (`finNFe` 1–4). Devolução e complementar exigem **nota referenciada** (`NFref`), que não existe | `nfes.finalidade` | Bloqueia devolução |
| 15 | `data_emissao` é só data (`varchar(10)`). O XML exige data e hora com fuso (`dhEmi`) | `nfe.entity.ts` | Ajuste simples |

### 2.2 Dados fiscais que faltam no cadastro

Sem estes dados não é possível montar um XML válido.

**Produto** (`products`): hoje só tem SKU, nome, categoria, preço e quantidade.
- NCM (obrigatório), CEST (quando houver substituição tributária), GTIN/EAN (ou "SEM GTIN")
- Unidade comercial e unidade tributável, origem da mercadoria (0–8)
- Regras de tributação: CFOP, CST/CSOSN, PIS/COFINS, IPI, ou um "perfil fiscal" que agrupe essas regras
- A quantidade (`qtd`) é inteira. Produtos vendidos a granel precisam de decimal

**Cliente** (`clients`):
- Inscrição Estadual e indicador de contribuinte (`indIEDest`: contribuinte, isento ou não contribuinte)
- Código IBGE do município e país
- Hoje o cliente é obrigatório na nota. Na NFC-e o destinatário é opcional (ver seção 4)

**Empresa** (`tenant_configs`):
- Código IBGE do município
- CSC e ID do CSC (para NFC-e)
- Série e numeração separadas por modelo (55 e 65)

**Nota** (`nfes`) e item (`nfe_items`):
- Tipo de operação (entrada/saída), destino da operação (interna, interestadual ou exterior), consumidor final, presença do comprador
- **Formas de pagamento** (`detPag`): obrigatório no layout 4.00, inclusive na NF-e. Hoje só existem os vencimentos
- Item: PIS, COFINS e IPI (CST, base, alíquota e valor), CSOSN para o Simples, FCP, ICMS-ST e DIFAL (venda interestadual a não contribuinte, comum no e-commerce)
- Retorno da SEFAZ: código e motivo da resposta (`cStat`/`xMotivo`), recibo, XML autorizado e dados do cancelamento

### 2.3 Reforma tributária (IBS/CBS)

O cabeçalho da nota já tem campos de base e valor de IBS e CBS. O layout novo pede esses dados **por item**: grupo IBS/CBS com CST e classificação tributária (`cClassTrib`), além dos totais. **Confirme com o contador o cronograma e as notas técnicas vigentes (série NT 2025.002)** antes de implementar, porque a obrigatoriedade dos grupos muda ano a ano durante a transição.

---

## 3. Decisão de arquitetura: emissão própria ou API de terceiros

| | Emissão própria | API de emissão (ex.: Focus NFe, Nuvem Fiscal, NFE.io, PlugNotas) |
|---|---|---|
| O que construímos | XML, assinatura XMLDSig, webservices SOAP de cada UF, contingência, DANFE, guarda dos XMLs, atualização a cada nota técnica | Montar o JSON da nota, chamar a API e receber webhooks |
| Prazo até a primeira nota autorizada | Meses | Semanas |
| Custo | Desenvolvimento e manutenção contínua | Mensalidade e/ou valor por nota |
| Risco | Alto: cada UF tem particularidades e as notas técnicas mudam com frequência | Baixo: o fornecedor absorve as mudanças |
| Aproveita o certificado do cliente | Sim | Sim (upload do A1 na API) |

**Recomendação:** começar com uma API de emissão, atrás de uma interface própria (`FiscalProvider`), para poder trocar de fornecedor ou internalizar depois sem mexer no resto do sistema. Isso vale para NF-e e NFC-e ao mesmo tempo. Comparem preço por nota, UFs atendidas, suporte a NFC-e, IBS/CBS e webhooks.

---

## 4. NFC-e (modelo 65)

### Antes de começar: validar a necessidade
- A NFC-e serve para **venda ao consumidor final, presencial ou com entrega em domicílio, dentro do estado**.
- Venda pela internet e marketplace (Mercado Livre, Shopee, TikTok Shop), venda interestadual e venda para empresa com IE **pedem NF-e (modelo 55)**.
- Para o cliente de e-commerce e logística, confirmar com o contador **em quais vendas a NFC-e será usada** (loja física? balcão?). A resposta define se a prioridade é a NFC-e ou a NF-e.

### O que a NFC-e reaproveita da NF-e
Toda a camada de emissão: XML, assinatura, autorização, consulta, cancelamento, inutilização e guarda do XML. Por isso ela entra **depois** da camada de emissão, e não no lugar dela.

### O que é específico da NFC-e
- **CSC (Código de Segurança do Contribuinte) e ID do CSC**, gerados no portal da SEFAZ da UF depois do **credenciamento da empresa para NFC-e**
- **QR Code** e URL de consulta, na versão exigida pela UF
- **DANFE NFC-e**: cupom de 80 mm/58 mm, com QR Code, para impressão térmica ou envio por e-mail/WhatsApp
- **Destinatário opcional**: CPF/CNPJ só quando o consumidor pedir ou quando a regra da UF exigir (as regras de valor variam por estado)
- Indicadores fixos: consumidor final e operação presencial (ou entrega em domicílio)
- **Pagamento obrigatório e detalhado**: dinheiro, PIX, cartão etc., com troco. No cartão via TEF/POS, também a credenciadora e a autorização
- **Contingência offline própria** (emite primeiro e transmite depois, dentro do prazo da UF)
- Série e numeração próprias, separadas da NF-e
- Prazo de cancelamento curto, definido pela UF

### Onde a NFC-e entra no sistema
- **Pedidos:** já existe o caminho "venda de porta → Concluir sem NF-e" (`novo-pedido.tsx`), e `orders.client_id` aceita pedido sem cliente. Esse é o ponto natural para um botão **"Concluir com NFC-e"**.
- O pedido já tem `formaPagamento`, mas como texto livre. Precisa virar a lista de formas de pagamento da SEFAZ (`tPag`), com valor e troco.
- **PDV:** não existe. Uma tela de caixa (busca por código de barras, pagamento, impressão do cupom) é a evolução natural, mas pode ficar para uma segunda fase.

---

## 5. Próximos passos

### Fase 0: decisões (antes de codar)
- [ ] Confirmar com o contador do cliente onde a NFC-e será usada e se a NF-e de e-commerce é a prioridade
- [ ] Decidir entre emissão própria e API de terceiros (recomendado: API, atrás de uma interface `FiscalProvider`)
- [ ] Levantar UFs, regime tributário (Simples, Presumido ou Real) e produtos típicos dos clientes. Isso define CST/CSOSN, ST e DIFAL
- [ ] Credenciar a empresa do cliente para NFC-e na SEFAZ da UF e gerar o CSC de homologação

### Fase 1: corrigir a base atual
- [ ] Remover `status` do DTO de criação/edição: o status só muda pelo fluxo de emissão (2.1 #1)
- [ ] Criptografar o certificado e a senha (AES-256-GCM, chave em variável de ambiente) (#2)
- [ ] Validar o .pfx no upload: senha, validade e CNPJ. Ler a validade do arquivo e alertar perto do vencimento (#3, #4)
- [ ] Numeração por `(tenant, modelo, série)` com sequência transacional e restrição de unicidade. Atribuir o número só na transmissão (#5, #6)
- [ ] Corrigir o total com IBS/CBS e o campo `valorCBS` (#7)
- [ ] Recalcular os totais na API e rejeitar divergência (#8)
- [ ] Usar a configuração fiscal da empresa como padrão e escolher CST ou CSOSN conforme o CRT (#9)
- [ ] Validar o cliente da empresa no editar e usar transação (#10, #11)
- [ ] Tela de detalhe, edição e exclusão de rascunho. Renomear "Emitir" para "Salvar" até existir a emissão (#12)

### Fase 2: cadastro fiscal
- [ ] Produto: NCM, CEST, GTIN, unidade, origem e perfil fiscal (CFOP, CST/CSOSN, PIS/COFINS, IPI)
- [ ] Cliente: IE, `indIEDest`, código IBGE do município (preenchido pelo CEP) e país
- [ ] Empresa: código IBGE, CSC/ID CSC, série e numeração por modelo
- [ ] Nota: formas de pagamento (`detPag`), finalidade como código, nota referenciada, `dhEmi` com hora e fuso
- [ ] Grupos IBS/CBS por item, conforme a NT vigente

### Fase 3: emissão de NF-e (homologação)
- [ ] Interface `FiscalProvider` e primeira implementação (API escolhida)
- [ ] Mapear a nota do Synk para o formato do provedor: emitir, consultar, receber webhook de autorização ou rejeição
- [ ] Guardar o XML autorizado (por 5 anos, como exige a lei) e gerar ou baixar o DANFE em PDF
- [ ] Exibir rejeições da SEFAZ de forma legível na tela, com o código e o motivo
- [ ] Bloquear a emissão em produção enquanto `ambienteNfe = homologacao`

### Fase 4: eventos
- [ ] Cancelamento (com justificativa e prazo)
- [ ] Carta de correção (CC-e)
- [ ] Inutilização de faixa de numeração
- [ ] Envio do XML e do DANFE por e-mail ao destinatário

### Fase 5: NFC-e
- [ ] Modelo 65 no `FiscalProvider`: CSC, QR Code e destinatário opcional
- [ ] Formas de pagamento estruturadas no pedido (`tPag`, valor, troco, dados do cartão)
- [ ] Botão "Concluir com NFC-e" no pedido de venda de porta
- [ ] DANFE NFC-e (cupom 80/58 mm) para impressão e envio por WhatsApp/e-mail
- [ ] Contingência offline
- [ ] (Fase seguinte) Tela de PDV / caixa

### Fase 6: integrações
- [ ] Pedido → NF-e com os dados do pedido já preenchidos ("Gerar NF-e" de verdade)
- [ ] Marketplaces: usar a opção `autoIssueNfe` do painel de Integrações para emitir a NF-e do pedido importado e enviar a chave de acesso à loja
- [ ] Baixa de estoque e lançamento em Contas a Receber a partir da nota autorizada
