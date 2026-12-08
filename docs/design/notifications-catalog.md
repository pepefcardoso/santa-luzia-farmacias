<!-- docs/design/notifications-catalog.md -->
# Catálogo de notificações

Regras: PT-BR, texto simples + HTML mínimo com escape; **sem nome de produto** no e-mail/WhatsApp (só número do pedido, valores e link);
sem PII de terceiros; links de acesso minted **no envio** (ADR-010); remetente `MAIL_FROM`; rodapé com dados legais da loja (`store.legal.*`).
Envio via outbox com `dedupe_key` (`<template>:<aggregateId>:<revision|n>`) para não duplicar.

| Template | Destinatário | Gatilho | Fase | Link |
|---|---|---|---|---|
| `auth.verify_email` | cliente | cadastro/reenvio | 1 | verificação |
| `auth.reset_password` | cliente | solicitação | 1 | reset |
| `staff.invite` | equipe | convite | 1 | aceite do convite |
| `order.received` | cliente | pedido criado | 3a | `view` |
| `order.staff_new` | e-mails da unidade (`orders.notifyEmails`) | pedido criado | 3a | painel |
| `order.sla_breach` | gerente da unidade | SLA de confirmação estourado | 3a | painel |
| `order.confirmed_pay_at_store` | cliente | confirmação (paga na loja) | 3a | `view` |
| `order.payment_link` | cliente | confirmação (online) / reenvio | 3b | `pay` + `view` |
| `order.adjusted` | cliente | revisão (itens reduzidos) | 3a | `view`/`pay` |
| `order.rejected` | cliente | recusa | 3a | — |
| `order.paid` | cliente | pagamento confirmado | 3b | `view` |
| `order.ready` | cliente | pronto para retirada | 3a | `view` |
| `order.out_for_delivery` | cliente | saiu para entrega | 3d | `view` |
| `order.rescheduled` | cliente | janela de entrega alterada | 3d | `view` |
| `order.expired` | cliente | expirou | 3a | — |
| `order.cancelled` | cliente | cancelado | 3a | `view` |
| `order.refund_done` | cliente | reembolso concluído | 3b | `view` |
| `privacy.request_received` / `privacy.request_done` | titular | pedido LGPD | 3a | — |

WhatsApp (3a): **botão manual** `wa.me/<telefone>?text=…` com número do pedido e link; o token é minted ao clicar e a ação é auditada
(`payment_link.minted`, canal `whatsapp`). API automática do WhatsApp fica para a Fase 4.
Alerta interno de pedido novo: e-mail (`order.staff_new`), título/som no painel aberto (polling 15 s) e, opcional (F3a-08), Web Push (`notifications.send_push`, enfileirado na mesma transição transacional `INITIAL→PENDING_CONFIRMATION` com payload `{ orderId, unitId }` sem PII; destinatários ativos resolvidos no envio por unidade em `staff_unit` + `admin`, payload exibido apenas `"Novo pedido <número>"` e nome da unidade).
