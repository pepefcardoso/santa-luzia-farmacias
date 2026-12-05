<!-- docs/specs/F3a-06-jobs-do-ciclo-de-vida.md -->
# F3a-06 — Jobs do ciclo de vida do pedido
Fase: 3a · Depende de: F3a-05 · Tamanho: M · Protegido: não · ADRs: 011, 012

## Objetivo
Expirar, alertar e limpar automaticamente, sem decisões perigosas sem humano.

## Escopo
Handlers registrados em `app/_composition/jobs.ts` (todos idempotentes, com relógio injetável e singleton):
- `orders.expire_pending` (1 min): `PENDING_CONFIRMATION` mais antigo que `orders.pendingExpiryHours` (contado em **minutos úteis**) → `EXPIRED` + `order.expired`.
- `orders.expire_reservations` (1 min): `AWAITING_PAYMENT` e `CONFIRMED_PAY_AT_STORE` com `expires_at` vencido → `EXPIRED`, libera reserva (também chama `inventory.expireReservations` como rede de segurança), e-mail ao cliente.
- `orders.sla_alerts` (5 min): `PENDING_CONFIRMATION` acima de `orders.confirmationSlaMinutes` úteis → e-mail `order.sla_breach` ao gerente da unidade, **uma vez** por pedido (dedupe por evento `order.sla_breached`).
- `orders.pickup_hold` (15 min): pedido `READY` após `orders.pickupHoldHours`: se `pay_at_store` (não pago) → `CANCELLED` com motivo `no_show` e devolve estoque; se **pago** → apenas alerta ao gerente (nunca cancela/estorna sozinho).
- `privacy.purge_cpf` (diário): zera `invoice_cpf_enc` de pedidos finalizados/cancelados há mais de `privacy.cpfRetentionDays`; auditoria com a contagem.
- `maintenance.cleanup` (diário): tokens de acesso vencidos há > 30 dias, jobs concluídos/falhos há > 90 dias (e-mails usam a fila `job`, sem tabela `email_outbox` — `data-model.md`), janelas antigas do rate limit, `import_row` com mais de 30 dias.
  - **Mídia órfã:** remove de `UPLOADS_DIR` arquivos `{hash}-{320|640|1200}.webp` sem linha em `product_image` e com `mtime` > 7 dias. Percorre em lotes, tolera arquivo ausente e registra a contagem.
- Tela `/admin/sistema/jobs` mostra a última execução de cada um.

## Fora de escopo
Expiração de pagamentos Pix (F3b), cancelamento automático de pedido pago.

## Critérios de aceite
- **AC-1** Com relógio fixo, pedido pendente além do limite expira; dentro do limite não (inclui virada de dia/almoço em minutos úteis).
- **AC-2** Reserva vencida é liberada e o estoque disponível volta; reexecutar o job não altera nada.
- **AC-3** SLA estourado gera **um** e-mail; execuções seguintes não repetem.
- **AC-4** `READY` não pago após a retenção → `CANCELLED/no_show` com estoque devolvido; `READY` **pago** → só alerta (pedido permanece).
- **AC-5** `purge_cpf` apaga apenas pedidos fora do prazo e registra auditoria sem o CPF.
- **AC-6** Falha em um pedido não interrompe o lote (erros isolados e registrados).
- **AC-7** Dois jobs simultâneos do mesmo tipo não processam o mesmo pedido duas vezes (concorrência).
- **AC-8** Arquivo órfão antigo é removido; recente ou referenciado permanece; reexecutar é idempotente.

## Checklist de segurança
- [ ] Sem PII em payload de job/log  - [ ] Nada de cancelar/estornar pedido pago automaticamente
