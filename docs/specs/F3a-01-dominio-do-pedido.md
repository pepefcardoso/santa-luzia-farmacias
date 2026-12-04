<!-- docs/specs/F3a-01-dominio-do-pedido.md -->
# F3a-01 — Domínio do pedido (modelo, máquina de estados, comandos)
Fase: 3a · Depende de: F2-04, F3-00 · Tamanho: L · Protegido: sim (`state-machine.ts`) · ADRs: 007, 011 · Leia `docs/design/order-lifecycle.md`

## Objetivo
Núcleo do pedido testado exaustivamente, sem UI: criar, confirmar, ajustar, separar, concluir, cancelar e expirar com reserva/baixa de estoque corretas.

## Escopo
- Tabelas `order`, `order_item`, `order_revision` (append-only), `order_status_history` (append-only), sequence `order_number_seq`; enums `order_status`, `fulfillment_type`, `payment_mode`, `fiscal_status`. Migration única com grants.
- `state-machine.ts` (puro): tabela de transições de `order-lifecycle.md`, `canTransition(from, to, ctx)`, `nextStatuses(status, ctx)`.
- `commands.ts`: `createOrder` (recebe linhas já cotadas, `idempotency_key`; valida e recalcula totais em centavos; copia nome/EAN/`trier_code`/preço; número `SL-` + 6 dígitos; **sem reserva**), `confirmOrder` (reserva via `inventory.reserve`; define `expires_at`; `payment_mode`), `rejectOrder`, `reviseOrder` (só reduz; grava `order_revision`; refaz reserva se confirmado), `startPreparing`, `markReady` (`commitReservation`), `markOutForDelivery`, `completeOrder` (exige recebimento registrado se `pay_at_store`), `cancelOrder` (`returnStock?`), `expireOrder`, `reopenOrder`, `markPaid` (para o módulo de pagamentos). Todas dentro de `withTransaction`, via `transitionOrder` (`UPDATE ... WHERE status = esperado`).
- `policies.ts`: unidade e papel por transição (`cancel paid` e `reopen` = gerente/admin).
- `settings`: registrar todas as chaves `orders.*` e `checkout.enabled` do catálogo (UI na F3a-04).
- `queries.ts`: leituras básicas para o painel (lista por unidade/status, detalhe).
- Cada transição emite `domain_event` e grava `order_status_history`; **sem PII no payload** (ids e valores).

## Fora de escopo
Telas, e-mails (F3a-02 liga as notificações às transições), pagamento online, entrega (campos existem; fluxo na 3d).

## Critérios de aceite
- **AC-1** Teste exaustivo: todo par (de, para) fora da tabela lança `InvalidTransition`; todo par permitido funciona com o contexto correto.
- **AC-2** `createOrder` repetido com a mesma `idempotency_key` devolve o mesmo pedido sem duplicar itens.
- **AC-3** Totais: `Σ line_total + frete − desconto = total` e valores inteiros (teste de propriedade com `fast-check` ou equivalente, se aprovado como dev dependency, ou geração manual).
- **AC-4** `confirmOrder` sem saldo mantém o pedido em `PENDING_CONFIRMATION` e retorna os itens sem saldo; nenhuma reserva parcial fica gravada.
- **AC-5** Duas confirmações concorrentes: uma vence, a outra recebe `StaleTransition`; só uma reserva existe.
- **AC-6** `reviseOrder` rejeita aumento de quantidade, item novo ou total maior; grava revisão e libera a diferença reservada.
- **AC-7** `markReady` baixa `on_hand` nas quantidades finais (`ORDER_PICKED`) e fecha a reserva; `cancelOrder` antes disso só libera.
- **AC-8** `cancelOrder` após `markReady` com `returnStock = true` grava `ORDER_RETURNED`.
- **AC-9** `completeOrder` em `pay_at_store` sem recebimento registrado falha.
- **AC-10** Autorização: atendente da unidade B não opera pedido da A; cancelar pago exige gerente.
- **AC-11** `order_status_history` e `order_revision` são append-only para a role `app`.
- **AC-12** `expireOrder` é idempotente e libera reserva.

## Checklist de segurança
- [ ] Preço copiado (invariante 8)  - [ ] Estoque só via ledger  - [ ] Sem PII em eventos  - [ ] Transição só pela máquina de estados

## Entrada e segurança de `createOrder`
- Recebe **apenas** `{ unitId, fulfillmentType, paymentMode, contact, note?, items: [{ productId, quantity }], idempotencyKey }`. **Preço, nome e totais nunca vêm do chamador**: o comando lê dentro da transação (`catalog.queries.getProductsForOrder(ids, clock.now())`, preço efetivo com promoção vigente) e copia nome/EAN/`trier_code`/preço para `order_item`.
- Valida: produto publicado e em categoria vendável; `quantity` 1…`max_per_cart`; disponibilidade da unidade ≠ `out` (rótulo, sem reservar); `checkout.enabled` da unidade e `orders.*` lidos com `fresh: true`.
- **3a:** apenas `fulfillmentType = 'pickup'`. `delivery` é recusado até a 3d. `paymentMode = 'online'` é recusado até a 3b (`PaymentMethodUnavailable`). `discount_cents` e `shipping_cents` ficam 0.
- **Idempotência escopada:** `idempotency_key` + `request_hash` (HMAC do payload normalizado). Mesma chave e mesmo hash → devolve o mesmo pedido; mesma chave com hash diferente → `IdempotencyConflict`. Unique em `(idempotency_key)`; a resposta de repetição nunca revela outro pedido.
- `public_id`: 16 bytes aleatórios em base64url (**nunca sequencial**). `number` (`SL-000123`, sequence) **jamais** serve de credencial em rota pública; teste de fonte proíbe consultar pedido só pelo `number` fora do painel.

## Banco
- CHECKs: `quantity >= 0 AND quantity <= original_quantity`; `line_total_cents = unit_price_cents * quantity`; `total_cents = subtotal_cents + shipping_cents - discount_cents`; `refunded_cents <= total_cents`; valores ≥ 0.
- `contact_email` normalizado (minúsculas) com índice; índices `(unit_id, status, created_at DESC)` e `(customer_id)`.
- `REVOKE DELETE` em `order` e `order_item`; `order_revision` e `order_status_history` append-only.

## Locks e ordem
- Todo comando começa com `SELECT ... FOR UPDATE` na linha do pedido, valida o status esperado e só depois toca o estoque (ordem: pedido → produtos por `product_id`). `transitionOrder` ainda usa `UPDATE ... WHERE status = esperado`.

## Estoque (mudanças no ledger, protegido)
- Nova `extendReservation(exec, { referenceType, referenceId, expiresAt })`. `startPreparing` estende a reserva para `now + 7 dias`, para o job de expiração e a rede de segurança do ledger **não** liberarem estoque de pedido em separação. `markPaid` (3b) faz o mesmo.
- `markReady`/`markOutForDelivery` usam `commitReservation` e **nunca falham por saldo**: o retorno `shortfall` vai para a resposta e para `order_status_history.note` (código `shortfall`, sem PII).
- `cancelOrder` com `returnStock = true` em `READY`/`OUT_FOR_DELIVERY` devolve via `applyStock` (`ORDER_RETURNED`) nas quantidades finais.

## Revisão (ajuste que só reduz)
- Permitida **somente** em `PENDING_CONFIRMATION` e `PREPARING`; nunca em `AWAITING_PAYMENT`/`PAID`/`CONFIRMED_PAY_AT_STORE`. Recebe `{ adjustments: [{ itemId, newQuantity }], reasonCode, expectedRevision }`. Sem item novo, sem aumento, sem desconto manual. Total zero → erro `EmptyOrder` (usar recusar/cancelar).
- Em `PREPARING`, chama `inventory.adjustReservation` (só reduz). O evento `order.revised` leva `refundDeltaCents` (a 3b gera o reembolso parcial).
- Motivos como **código enumerado** (`out_of_stock`, `damaged`, `customer_request`, `other`) + nota opcional ≤ 200 caracteres (fica só em `order_status_history`/`order_revision`; **nunca** em evento, auditoria ou log).

## Autorização
- Use os nomes de ação **existentes** em `permissions.ts` (`order.confirm_or_adjust`, `order.update_fulfillment`, `order.cancel_paid`, `order.reopen_expired`, `order.record_store_payment`, `order.view_unit`, `order.create`).
- Carregar o pedido e só depois `authorize(actor, action, { unitId: order.unit_id })`. Staff de outra unidade recebe **`NotFound`** (não `Forbidden`), para a UI responder 404.
- `OrderActor` = `staff | customer | system`. Cliente só cancela em `PENDING_CONFIRMATION` e só o próprio pedido; o ator por token entra na F3a-02.

## Leituras
- `listOrders({ unitId, group, cursor, query })` e `getOrderDetail(number)` com autorização. Nenhum DTO sai de `queries.ts` sem passar por `authorize`.
- Fábricas de teste (`makeOrder`) em `tests/integration/helpers.ts` para as specs seguintes.

## ACs adicionais
- **AC-13** Não existe forma de passar preço/nome/total em `createOrder` (o tipo não tem os campos; teste de tipo).
- **AC-14** Mesma `idempotencyKey` com itens diferentes → `IdempotencyConflict`; mesma chave e mesmo payload → mesmo pedido.
- **AC-15** `public_id` tem ≥ 128 bits de entropia e não é derivável do `number`.
- **AC-16** `startPreparing` estende a reserva; `expireReservations` rodando 30 dias depois **não** libera a reserva de pedido `PREPARING`.
- **AC-17** `markReady` com `on_hand` menor que a reserva conclui, baixa até 0, registra `shortfall` na história e devolve o aviso.
- **AC-18** `reviseOrder` em `AWAITING_PAYMENT`, `PAID`, `READY` ou `CONFIRMED_PAY_AT_STORE` é recusado.
- **AC-19** Revisão que zera todos os itens → `EmptyOrder`.
- **AC-20** Corrida `reviseOrder` × `markReady` (Promise.all): só um vence e a reserva fica consistente.
- **AC-21** Atendente de outra unidade recebe `NotFound` (não `Forbidden`) em qualquer comando e consulta.
- **AC-22** `createOrder` com `fulfillmentType = 'delivery'` ou `paymentMode = 'online'` é recusado na 3a.
- **AC-23** CHECKs de total e quantidade impedem gravação inconsistente mesmo por SQL direto (teste com a role `migrator`).
- **AC-24** `domain_event` e `audit_log` de pedido nunca contêm nome, e-mail, telefone ou nota (varredura).
