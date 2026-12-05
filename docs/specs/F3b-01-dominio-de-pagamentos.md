<!-- docs/specs/F3b-01-dominio-de-pagamentos.md -->
# F3b-01 — Domínio de pagamentos, interface de provedor e fakes
Fase: 3b · Depende de: F3a-07 · Tamanho: L · Protegido: sim (`modules/payments`) · ADRs: 004, 007

## Objetivo
Núcleo de pagamentos independente de provedor, com máquina de estados, idempotência, caixa de entrada de eventos e fakes que permitem testar tudo sem sandbox.

## Escopo
- Tabelas `payment`, `payment_event` (UNIQUE `(provider, event_id)`), `refund` e enums (`data-model.md`). Migration única com grants.
- `provider.ts`: interface `PaymentProvider` — `createPix`, `createCardCharge(token)` (implementada na 3c), `getPayment`, `refund`, `verifyWebhook`, `parseWebhook`, `capabilities`. Tipos de DTO externos **ficam em `providers/<nome>/`** (lint: ajustar `no-restricted-imports` em `eslint.config.mjs` para não isentar todo `modules/payments/**` — somente `providers/registry.ts` ou `providers/index.ts` pode ser importado de fora de `providers/`, com teste em `tests/lint/architecture-rules.test.ts`).
- `state-machine.ts` (pagamento): `PENDING → IN_REVIEW | PAID | FAILED | EXPIRED | CANCELLED`; `IN_REVIEW → PAID | FAILED`; `PAID → PARTIALLY_REFUNDED | REFUNDED`; `PARTIALLY_REFUNDED → REFUNDED`. Estados terminais não voltam.
- `commands.ts`: `createPixPayment(orderId)` (só pedido `AWAITING_PAYMENT`; valor = total do pedido; `idempotency_key = order:<id>:pix:<n>`; no máximo **um** Pix `PENDING` por pedido), `handleProviderEvent(provider, rawBody, headers)` (verifica autenticidade → grava `payment_event` → enfileira `payments.process_event`), `processEvent` (confirma com `getPayment`; atualiza o pagamento; se `PAID` e valor == total → `orders.markPaid` idempotente), `getPaymentStatus` (para a UI).
- **Regras de divergência**: valor pago ≠ total → **não** transiciona o pedido; marca `needs_review = true` e `review_reason` em `payment`, emite `payment.needs_review` e alerta o gerente. Pagamento confirmado para pedido já `PAID`/`EXPIRED`/`CANCELLED` → cria `refund` `requested` (valor integral), marca `needs_review = true` + `review_reason` e alerta (tratado na F3b-05).
- `registry.ts`: provedor por método via `payments.pix.provider` / `payments.card.provider`; credenciais só de env, validadas **apenas** para provedores habilitados.
- **Fakes** em `providers/fake/` (Pix controlável: gerar, pagar, expirar, falhar, evento duplicado, evento fora de ordem) e `paymentProviderContract()`: suíte de contrato que todo adapter deve passar.
- Bloco **Pagamentos** em `/admin/configuracoes` (admin): métodos habilitados, provedor, `payments.pixTtlMinutes`, indicador "credenciais configuradas" (sem exibir valores).

## Fora de escopo
Adapters reais, página de pagamento, reembolso (F3b-02…05), cartão.

## Critérios de aceite
- **AC-1** `paymentProviderContract()` verde para o fake.
- **AC-2** Tabela de estados: transições fora da lista lançam erro; estados terminais não mudam.
- **AC-3** `createPixPayment` com a mesma chave devolve o mesmo pagamento; segundo Pix `PENDING` para o mesmo pedido é recusado (o anterior precisa expirar/cancelar).
- **AC-4** Evento com o mesmo `(provider, event_id)` processado duas vezes altera o estado uma só vez.
- **AC-5** Webhook com autenticidade inválida é rejeitado (401) e **não** grava evento.
- **AC-6** Evento "pago" só vira `PAID` se `getPayment` confirmar (fake retorna pendente → permanece pendente).
- **AC-7** Valor divergente → pedido não é marcado como pago; `needs_review` registrado.
- **AC-8** Pagamento para pedido expirado/cancelado gera `refund` `requested`.
- **AC-9** Lint: tipos de DTO de PagBank/Cielo importados fora de `providers/` falham.
- **AC-10** Nenhum PAN/CVV/token de cartão/segredo em `payment_event.payload`, log ou fixture (varredura).

## Checklist de segurança
- [ ] Webhook = gatilho, `getPayment` confirma  - [ ] Idempotência  - [ ] Payload mínimo salvo  - [ ] Segredos só em env
