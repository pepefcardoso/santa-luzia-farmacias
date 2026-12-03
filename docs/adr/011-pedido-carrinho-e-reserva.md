<!-- docs/adr/011-pedido-carrinho-e-reserva.md -->
# ADR-011 — Pedido: carrinho no cliente, reserva na confirmação, baixa na separação
Status: Aceito · 2026-12-01 · Estende ADR-007/008

## Decisão
- Carrinho em `localStorage` (por unidade). O servidor **recotiza** preço, promoção, disponibilidade e limite a cada visualização e no checkout; o pedido copia os preços (invariante 8).
- Sem reserva de estoque até a loja confirmar. A confirmação reserva; o pagamento, a expiração ou o cancelamento encerram a reserva.
- `on_hand` só baixa na saída de PREPARING (itens separados). Cancelamento posterior pergunta se devolve ao estoque.
- Estado do pedido: máquina de estados central (`modules/orders/state-machine.ts`, protegido), transição por `UPDATE ... WHERE status = esperado`.
- Ajuste só reduz o total; gera `order_revision`. Diferença já paga vira reembolso `requested`.
- Preço único por produto (D-3). Dois trilhos de status: fulfillment e fiscal.

## Consequências
+ Sem tabela de carrinho nem PII adicional; menos bloqueio de estoque por pedidos abandonados.
− Carrinho não acompanha o cliente entre dispositivos (fora da V1). Dois clientes podem pedir o último item; vence quem for confirmado primeiro.
Detalhes: `docs/design/order-lifecycle.md`.
