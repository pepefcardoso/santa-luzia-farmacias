<!-- docs/specs/F3c-05-antifraude-e-3ds.md -->

# F3c-05 — Antifraude e Autenticação 3DS 2.0 (PagBank)

> **Status: PROPOSTA — AGUARDANDO APROVAÇÃO HUMANA. NÃO IMPLEMENTAR ANTES DA APROVAÇÃO EXPLÍCITA DO DONO DO REPOSITÓRIO.**
> Fase: 3c (pós-V1, flag `payments.card.enabled = false`) · Depende de: F3c-01, F3c-02, F3b-05 · Tamanho: M · Protegido: sim (`modules/payments/**`, `modules/orders/state-machine.ts`, `docs/security/**`, `proxy.ts`) · ADRs: 004, 014

## Objetivo

Adicionar proteção contra fraude e transferência de responsabilidade (*liability shift*) em transações de cartão de crédito online por meio da autenticação **3D Secure 2.0 (3DS)** do **PagBank** (provedor alvo) e do tratamento completo de revisão antifraude (`IN_ANALYSIS` → `IN_REVIEW`), sem expor dados sensíveis de cartão (PAN/CVV) ao servidor da aplicação.

## Pesquisa da documentação oficial (PagBank — `developer.pagbank.com.br`)

1. **Sessão 3DS (servidor):** o back-end cria uma sessão 3DS na API do PagBank (`POST /checkout-sdk/sessions` ou endpoint vigente da API de Sessão 3DS no ambiente ativo) usando `PAGBANK_TOKEN` e retorna apenas o `session` opaco de curta duração para a página `/pagar/[publicId]`.
2. **SDK JavaScript oficial no navegador:**
   - Script: `https://assets.pagseguro.com.br/checkout-sdk-js/rc/dist/browser/pagseguro.min.js` (avaliar self-host + hash/SRI ou `nonce` + CSP estrita apenas em `/pagar/*`).
   - Inicialização: `window.PagSeguro.setUp({ session, env })`.
   - Autenticação 3DS: `await window.PagSeguro.authenticate3DS({ amount, card, customer, billingAddress, shippingAddress, dataOnly: false })` — executa fluxo silencioso (*frictionless*) ou abre o desafio do emissor (*challenge* via SMS/push/app) e retorna `{ id: "3DS_...", status, authenticationStatus }`.
   - Criptografia do cartão: `window.PagSeguro.encryptCard({ publicKey, holder, number, expMonth, expYear, securityCode })` (RSA com `PAGBANK_PUBLIC_KEY`).
3. **Cobrança na Orders API (`POST /orders`, servidor):**
   - Enviar o cartão criptografado (`card.encrypted`) **e** `payment_method.authentication_method: { type: "THREEDS", id: "<3DS_ID>" }`.
   - O servidor **nunca** recebe PAN, CVV, validade ou nome impresso em texto claro (invariante 10).
4. **Antifraude nativo e estado `IN_ANALYSIS`:**
   - O motor antifraude do PagBank pode responder `IN_ANALYSIS`, sinalizando revisão assíncrona.
   - O desfecho (`PAID` ou `DECLINED`/`CANCELED`) chega via webhook e é obrigatoriamente confirmado por `getPayment` antes de transicionar o pagamento/pedido (invariante 7).

## Contrato de domínio e impacto na máquina de estados

- **Entrada de `startCardPaymentAction` (Zod `.strict()`):** adicionar campo opcional/obrigatório (conforme flag `payments.card.require3ds`, padrão `true` na Fase 3c) `threeDsAuthId: z.string().trim().min(8).max(128)`. Rejeitar qualquer campo de cartão em claro.
- **Máquina de estados de pagamento (`modules/payments/state-machine.ts`):**
  - `PENDING → IN_REVIEW` (quando PagBank retornar `IN_ANALYSIS`).
  - `IN_REVIEW → PAID` (via webhook confirmado por `getPayment` ou job de reconciliação).
  - `IN_REVIEW → FAILED | CANCELLED` (quando antifraude recusar).
- **Máquina de estados de pedido (`modules/orders/state-machine.ts`):**
  - Enquanto `payment.status === "IN_REVIEW"`, o pedido **permanece em `AWAITING_PAYMENT`** (a loja **não** inicia separação nem entrega o produto) e a reserva de estoque não é expirada prematuramente (estender TTL da reserva durante `IN_REVIEW`, com teto configurável, ex.: 24 h).
  - Transição `AWAITING_PAYMENT → PAID` ocorre **somente** quando `payment.status` atingir `PAID`.
  - Se `IN_REVIEW → FAILED`, o cliente recebe notificação genérica (sem motivo antifraude) e o pedido volta a aceitar nova tentativa (respeitando lockout de 3 falhas / 30 min) ou expira/cancela.
- **Painel `/admin/pagamentos/pendencias`:** exibir pagamentos em `IN_REVIEW` com alerta visual "Aguardando análise antifraude — não separar/entregar".

## Impacto PCI DSS / SAQ

- **Escopo esperado:** **SAQ A-EP** (a página `/pagar/[publicId]` hospeda campos HTML de cartão que são criptografados/autenticados no navegador pelo SDK do PagBank antes do envio).
- **Requisitos PCI DSS v4.0:** Req. 6.4.3 (inventário, autorização e integridade dos scripts carregados na página de pagamento) e Req. 11.6.1 (detecção de adulteração de scripts/cabeçalhos).
- **CSP em `/pagar/*`:** somente quando `payments.card.enabled = true` e `payments.card.provider = "pagbank"`, incluir estritamente as origens exigidas pelo SDK 3DS do PagBank (`script-src`, `connect-src`, `frame-src` para o desafio 3DS do emissor — documentar a lista exata confirmada em sandbox na `docs/security/pci.md` sem usar curingas amplos).
- **Alternativa de menor escopo PCI (a decidir antes da implementação):** avaliar se o PagBank Checkout Hospedado (redirect) reduz para SAQ A vs. manter página própria `/pagar/[publicId]` com SAQ A-EP.

## Custos e pré-requisitos comerciais (não inventar)

- Taxa adicional de 3DS e/ou antifraude por transação: **pendente de cotação comercial por escrito com o PagBank** (registrar no controle interno da farmácia antes de aprovar esta spec).
- Confirmar por escrito com o PagBank quais bandeiras/cartões têm *liability shift* garantido com 3DS 2.0 e qual o prazo máximo de análise de `IN_ANALYSIS`.

## Critérios de aceite (para a PR de implementação após aprovação)

- **AC-1** Sessão 3DS emitida exclusivamente no servidor; token `PAGBANK_TOKEN` nunca vaza ao cliente ou logs.
- **AC-2** Schema Zod `.strict()` aceita apenas `{ publicId, token, threeDsAuthId, installments, attemptId }` e rejeita PAN/CVV/expiry/holder.
- **AC-3** Pagamento `IN_ANALYSIS` transiciona para `IN_REVIEW`; pedido permanece em `AWAITING_PAYMENT` (impossível avançar para `PREPARING`/`READY`) e aparece em `/admin/pagamentos/pendencias`.
- **AC-4** Webhook + `getPayment` transicionam `IN_REVIEW → PAID` (e pedido → `PAID`) ou `IN_REVIEW → FAILED` de forma idempotente; eventos duplicados são no-op.
- **AC-5** Reserva de estoque não expira enquanto houver pagamento em `IN_REVIEW` dentro do teto configurado; job de reconciliação consulta `getPayment` periodicamente para `IN_REVIEW` sem webhook.
- **AC-6** Mensagens ao cliente em `IN_REVIEW` e recusa antifraude são genéricas em PT-BR (sem código interno do emissor/antifraude e sem PII).
- **AC-7** `docs/security/pci.md` atualizado com origens CSP exatas do 3DS e avaliação SAQ A-EP revisada por humano.
- **AC-8** Evidência manual em sandbox PagBank cobrindo: 3DS *frictionless* aprovado, 3DS *challenge* aprovado, 3DS recusado e `IN_ANALYSIS → PAID` / `FAILED`.
