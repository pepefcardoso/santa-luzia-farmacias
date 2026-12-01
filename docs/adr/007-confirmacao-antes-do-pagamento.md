<!-- docs/adr/007-confirmacao-antes-do-pagamento.md -->

# ADR-007 — Confirmação da loja antes do pagamento + link de pagamento

Status: Aceito · 2026-11-30

## Decisão

Fluxo: `PENDING_CONFIRMATION → (confirma | ajusta | recusa) → AWAITING_PAYMENT | CONFIRMED_PAY_AT_STORE → PAID → PREPARING → READY | OUT_FOR_DELIVERY → COMPLETED`.
Saídas: `REJECTED`, `EXPIRED`, `CANCELLED`, `REFUNDED`. Trilho fiscal separado (ADR-002).

- Pedido pendente não reserva estoque nem cobra. Confirmar reserva estoque.
- **Ajuste só reduz o total** (remover item, baixar quantidade, desconto). Gera `order_revision` (antes/depois) e notifica o cliente.
- Dois prazos: validade do link (= duração da reserva) e validade de cada Pix (curta, regenerável enquanto o link valer).
- Link de pagamento: token de 256 bits, **só o hash** no banco, uso único por pedido, expira, revogável, rate limit.
  Rota troca o token por cookie assinado de curta duração e redireciona para `/pagar/<id público>`.
  `Referrer-Policy: no-referrer`, `noindex`, token fora de logs/analytics, endereço mascarado na página.
- Envio: e-mail automático; WhatsApp por botão manual `wa.me` (texto com número do pedido e link, **sem nome de item**).
  WhatsApp Cloud API automática fica para a Fase 4; APIs não oficiais são proibidas.
- Expediente: pedido fora do horário mostra "será confirmado a partir de …"; alerta ao gerente após `orders.confirmationSlaMinutes`.
- `orders.confirmationMode = manual | auto` (padrão `manual`).

## Consequências

- Menos estorno por falta de item. − Espera adicional para o cliente (mitigada por SLA e alertas).
