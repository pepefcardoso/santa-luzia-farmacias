<!-- docs/specs/F3b-05-webhooks-reconciliacao-e-reembolso.md -->
# F3b-05 — Reconciliação, expiração e reembolsos
Fase: 3b · Depende de: F3b-03, F3b-04 · Tamanho: L · Protegido: sim · ADRs: 004, 011

## Objetivo
Nenhum pagamento fica "perdido" e o dinheiro devolvido sempre bate com o pedido.

## Escopo
- Jobs: `payments.process_event` (retry), `payments.reconcile` (5 min: pagamentos `PENDING`/`IN_REVIEW` com mais de 2 min são consultados no provedor e atualizados — cobre webhook perdido), `payments.expire` (Pix passado de `pix_expires_at` → confirma uma vez com o provedor e então `EXPIRED`), `payments.process_refund`.
- **Reembolsos**: `requestRefund(orderId, amountCents, reason)` (gerente/admin; total ou parcial; limite = pago − já reembolsado), idempotente por `refund.id`; `process_refund` chama `provider.refund`, atualiza `refund`/`payment`/`order.refunded_cents`; pedido `CANCELLED` com reembolso total concluído → `REFUNDED`; e-mail `order.refund_done`.
- **Origens automáticas de reembolso `requested`**: cancelamento de pedido pago, ajuste que reduz total de pedido já pago (diferença), pagamento tardio/duplicado/em pedido encerrado.
- **Painel**: no detalhe do pedido, bloco Pagamento (tentativas, estados, reembolsos, "Reembolsar", "Tentar novamente"); página `/admin/pagamentos/pendencias` (gerente/admin): reembolsos `requested` > 15 min, `failed`, pagamentos `needs_review`.
- Alertas por e-mail ao gerente para reembolso `failed` e pagamento `needs_review`.
- Auditoria de todas as ações; sem PII no payload.

## Critérios de aceite
- **AC-1** Webhook perdido: pagamento fica `PENDING`; `reconcile` consulta o fake, vê `PAID` e conclui o pedido.
- **AC-2** `expire` não marca `EXPIRED` se o provedor informa pago (corrida entre expirar e pagar).
- **AC-3** Reembolso acima do saldo reembolsável é recusado; parcial + restante = total e vira `REFUNDED`.
- **AC-4** Retry do job de reembolso não reembolsa duas vezes (idempotência + verificação no provedor).
- **AC-5** Cancelar pedido pago cria reembolso integral e, ao concluir, pedido `REFUNDED` e `refunded_cents = total`.
- **AC-6** Ajuste que reduz R$ 10 num pedido pago gera reembolso parcial de 1000 centavos.
- **AC-7** Atendente não solicita reembolso (matriz); gerente da unidade A não reembolsa pedido da B.
- **AC-8** Falha de reembolso aparece em `/admin/pagamentos/pendencias` e envia alerta.
- **AC-9** Restore drill do backup executado antes do piloto (item do gate; registrar data).

## Checklist de segurança
- [ ] Reembolso só por gerente/admin  - [ ] Idempotência  - [ ] Auditoria  - [ ] Conciliação manual possível (exportar pendências na tela)
