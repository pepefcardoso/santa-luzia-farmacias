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
