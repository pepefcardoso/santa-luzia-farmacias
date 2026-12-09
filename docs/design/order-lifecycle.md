<!-- docs/design/order-lifecycle.md -->
# Ciclo de vida do pedido (ADR-007, ADR-011)

Fonte única das transições: `modules/orders/state-machine.ts` (protegido). Toda mudança de status passa por `transitionOrder()`, que valida,
grava `order_status_history`, emite `domain_event` e aciona efeitos colaterais dentro da **mesma transação**. Transição fora da tabela lança erro.

## Transições

| De | Para | Quem/gatilho | Condições | Efeitos |
|---|---|---|---|---|
| (criação) | PENDING_CONFIRMATION | cliente (checkout) | cotação válida, unidade aberta e com checkout ligado | e-mail "recebido", alerta à unidade; **sem reserva** |
| PENDING_CONFIRMATION | AWAITING_PAYMENT | staff confirma (online) | reserva bem-sucedida | reserva ativa até `expires_at`; e-mail com link de pagamento (token minted no envio) |
| PENDING_CONFIRMATION | CONFIRMED_PAY_AT_STORE | staff confirma (paga na loja, só retirada) | reserva bem-sucedida | reserva até `expires_at` (prazo de retirada) |
| PENDING_CONFIRMATION | REJECTED | staff recusa | motivo obrigatório | e-mail ao cliente |
| PENDING_CONFIRMATION | CANCELLED | cliente cancela | — | — |
| PENDING_CONFIRMATION | EXPIRED | job | sem resposta em `orders.pendingExpiryHours` | e-mail ao cliente |
| AWAITING_PAYMENT | PAID | pagamento confirmado (`getPayment`) | valor == total | `paid_at`; e-mail "pagamento recebido" |
| AWAITING_PAYMENT | EXPIRED | job | link/reserva vencidos | libera reserva; e-mail |
| AWAITING_PAYMENT | CANCELLED | staff/cliente | — | libera reserva; cancela cobrança pendente |
| CONFIRMED_PAY_AT_STORE | PREPARING | staff | — | — |
| CONFIRMED_PAY_AT_STORE | EXPIRED / CANCELLED | job / staff | — | libera reserva |
| PAID | PREPARING | staff | — | — |
| PAID | CANCELLED | gerente | motivo obrigatório | libera reserva; cria reembolso total |
| PREPARING | READY (retirada) | staff | todos itens tratados | **baixa de estoque** (`ORDER_PICKED`), reserva `committed`; e-mail "pronto" |
| PREPARING | OUT_FOR_DELIVERY (entrega) | staff | idem | idem; e-mail "saiu para entrega" |
| PREPARING | CANCELLED | gerente | motivo | libera reserva; reembolso se pago |
| READY | COMPLETED | staff | se `pay_at_store`: registrar recebimento (forma + valor) | `completed_at` |
| READY | CANCELLED | staff/job | no-show após `orders.pickupHoldHours` | pergunta devolver estoque (`ORDER_RETURNED`); reembolso se pago |
| OUT_FOR_DELIVERY | COMPLETED / CANCELLED | staff | — | idem |
| CANCELLED | REFUNDED | sistema | todos os reembolsos `done` | `refunded_cents == total` |

Estados terminais: `COMPLETED`, `REJECTED`, `EXPIRED`, `REFUNDED`. `EXPIRED` reabre apenas por gerente (`PENDING_CONFIRMATION`→ nova confirmação, refazendo a reserva).

## Reserva e estoque
- Reservar na confirmação: `on_hand − reservado ≥ qtd` (a margem `stock.safetyMargin` vale só para a vitrine). Falha → lista de itens sem saldo; a loja ajusta (reduz) e tenta de novo.
- `expires_at` do pedido = fim da reserva: `AWAITING_PAYMENT` usa `orders.paymentLinkTtlMinutes`; `CONFIRMED_PAY_AT_STORE` usa `orders.pickupHoldHours`.
- Baixa de `on_hand` apenas ao sair de PREPARING (itens realmente separados, com as quantidades finais).

## Revisão (ajuste que só reduz)
- Permitida em `PENDING_CONFIRMATION` e `PREPARING`. Regras: nenhum item aumenta; nenhum item novo; `total_depois ≤ total_antes`; motivo por item (`unavailable_reason`).
- Grava `order_revision` (antes/depois), incrementa `order.revision`, notifica o cliente.
- Pedido **já pago**: a diferença vira `refund` com status `requested` (processado na 3b). Pedido não pago: o link de pagamento passa a refletir o novo total.
- Revisão após a confirmação refaz a reserva dos itens reduzidos (libera a diferença).

## Concorrência e idempotência
- `transitionOrder` usa `UPDATE ... WHERE id = $1 AND status = $expected` e verifica 1 linha afetada; senão erro `StaleTransition`.
- Checkout idempotente por `idempotency_key` (gerado no cliente por tentativa; unique). Repetir devolve o mesmo pedido.
- Jobs de expiração são idempotentes (checam status atual).

## SLAs e alertas (configuráveis)
`orders.confirmationSlaMinutes` (alerta ao gerente), `orders.pendingExpiryHours`, `orders.paymentLinkTtlMinutes`, `orders.pickupHoldHours`.
Fora do expediente da unidade, o SLA só conta o tempo de funcionamento (função pura `businessMinutesBetween(unitHours, closures, a, b)` com testes).

## Eventos de domínio (`domain_event`)
`order.created`, `order.confirmed`, `order.rejected`, `order.revised`, `order.paid`, `order.status_changed`, `order.cancelled`, `order.refunded`, `order.fiscal_updated`, `order.delivery_attempt_failed`, `order.rescheduled`.
Payload mínimo (ids, datas/janelas, contadores e valores, sem PII e sem texto livre). Servem à auditoria, aos jobs de notificação e, no futuro, ao conector Trier (Fase 5).

## Trilho fiscal (independente)
`NOT_ENTERED → ENTERED` (atendente informa nº da venda no Trier) `→ INVOICED` (informa nº da NF e, opcionalmente, a chave). Não bloqueia o fulfillment.
Permite voltar de `ENTERED` para `NOT_ENTERED` e de `INVOICED` para `ENTERED` (correção), com auditoria.

## Notas de entrega (Fase 3d)
- **Frete fixo desde a criação**: ajustes que reduzem itens não recalculam o frete (recalcular poderia aumentar o total e violaria "só reduz"). Cancelamento reembolsa também o frete.
- **Janela de entrega** é reservada de forma provisória no pedido e liberada em rejeição, expiração ou cancelamento.
- **Tentativa de entrega falha** não muda o status: gera nota e evento `order.delivery_attempt_failed`; o pedido segue `OUT_FOR_DELIVERY` até concluir ou cancelar.
- Pedido de **entrega** exige pagamento online; usa `OUT_FOR_DELIVERY` em vez de `READY`.
