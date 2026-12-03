<!-- docs/specs/F2-04-ledger-de-estoque.md -->
# F2-04 — Ledger de estoque, reservas e aba de estoque do produto
Fase: 2 · Depende de: F2-02 · Tamanho: L · Protegido: sim (`modules/inventory/ledger.ts`) · ADRs: 008, 011

## Objetivo
Estoque manual por unidade com histórico imutável, reservas seguras contra venda dupla e disponibilidade calculada.

## Escopo
- `modules/inventory`: tabelas `stock_level`, `stock_movement` (append-only), `stock_reservation` (`data-model.md`). Migration única (trigger append-only reaproveita `prevent_append_only_mutation()`; grants da role `app`).
- `ledger.ts` (**único escritor**): `applyStock(exec, { unitId, productId, newOnHand | delta, expectedVersion?, reason, note?, actor })`, `applyStockBatch`, `reserve(exec, { unitId, referenceType, referenceId, lines, expiresAt })` (lock de linha `FOR UPDATE`; falha com lista de itens sem saldo), `releaseReservation`, `commitReservation` (baixa `on_hand` + movimento `ORDER_PICKED` + reserva `committed`), `expireReservations(now)`.
- Funções puras: `computeAvailability({ onHand, reserved, margin, lowThreshold })` → `available | low | out`. Reserva de staff ignora a margem; a **vitrine** a aplica.
- `queries.ts`: `getStock(productId)`, `getAvailabilityMap(unitId, productIds)` (para a vitrine; **nunca expõe número**), `listMovements(productId, unitId, cursor)`.
- Aba **Estoque** em `/admin/produtos/[id]`: um campo por unidade autorizada, nota opcional, `version` otimista, últimos 20 movimentos. Concurso: conflito mostra o valor atual.
- Bloco **Estoque** em `/admin/configuracoes`: `stock.lowThreshold`, `stock.safetyMargin`, `stock.reviewStaleDays`, `stock.bigChangeConfirmPct`.
- Teste de fonte `tests/lint/stock-writes.test.ts`: falha se `.insert/.update/.delete` em `stock_level`/`stock_movement`/`stock_reservation` aparecer fora de `ledger.ts`, e também reprova SQL cru (`sql\`...\``) que mencione `stock_level`/`stock_movement`/`stock_reservation` fora do ledger.
- **Linha ausente = estoque 0, versão 0.** `applyStock` faz `INSERT ... ON CONFLICT DO NOTHING` e depois `SELECT ... FOR UPDATE`; `expectedVersion = 0` vale para a primeira gravação. `reserve` num produto sem linha falha com "sem saldo".
- **Reserva vencida não conta.** `reservado` = soma das reservas `active` com `expires_at > agora`. `reserve` ignora as vencidas; `commitReservation` numa reserva vencida falha. O job de expiração só limpa o estado.
- **`adjustReservation(exec, { referenceType, referenceId, lines })`** só **reduz** quantidades (linha pode ir a 0), nunca aumenta nem adiciona produto. Usada pela revisão do pedido na F3a-01.
- **Ordem de travas:** `reserve`/`commit`/`adjust` travam as linhas de `stock_level` em ordem determinística (por `product_id`) para não gerar deadlock com várias linhas.
- **Constraints no banco:** `CHECK (on_hand >= 0)`, `CHECK (qty > 0)` em reservas, `CHECK (after = before + delta)` em movimentos; índice parcial `stock_reservation (unit_id, product_id) WHERE status = 'active'`; índice `stock_movement (product_id, unit_id, created_at DESC)`.
- **Grants:** `stock_movement` só SELECT/INSERT para a role `app`; `REVOKE DELETE` em `stock_level`.
- **`commitReservation` nunca falha por saldo.** Se `on_hand < qty`, grava `after = 0` e `delta = -before` (mantém `after = before + delta`), motivo `ORDER_PICKED`, `note = 'shortfall:<qty_faltante>'`, e devolve `{ shortfall: [{ productId, missing }] }` para a UI avisar. Só falha se a reserva estiver vencida, encerrada ou inexistente.
- **`applyStock` abaixo do reservado é permitido** (a contagem física manda) e devolve `{ warnings: [{ code: 'reserved_exceeds_on_hand', reservedQty }] }`; a UI mostra o alerta.
- `newOnHand` e `delta` validados por Zod: inteiro, `0 ≤ newOnHand ≤ 100000` (evita overflow e erro de digitação como `99999999999`).

## Fora de escopo
Página de revisão (F2-05), importação de estoque (F2-06), uso por pedidos (3a).

## Critérios de aceite
- **AC-1** `applyStock` que resultaria em estoque negativo é rejeitado; nada é gravado.
- **AC-2** Cada alteração grava exatamente 1 `stock_movement` com `before`, `after`, motivo e ator; UPDATE/DELETE no movimento falham para a role `app`.
- **AC-3** 20 reservas concorrentes de 1 unidade sobre `on_hand = 10` → exatamente 10 sucessos (`Promise.all`).
- **AC-4** `commitReservation` baixa `on_hand` na quantidade final e grava `ORDER_PICKED`; `releaseReservation` não altera `on_hand`.
- **AC-5** `expireReservations` libera só as vencidas (relógio fixo).
- **AC-6** `expectedVersion` desatualizada devolve conflito com o valor atual e não grava.
- **AC-7** Atendente da unidade A é negado ao editar o estoque da B (IDOR).
- **AC-8** `computeAvailability`: `onHand 5, reserved 2, margin 1, low 3` → `low`; `onHand 1, margin 1` → `out`.
- **AC-9** O teste de fonte reprova um `update(stockLevel)` fora do ledger (fixture).
- **AC-10** Duas reservas concorrentes com as mesmas 2 linhas em ordem oposta (Promise.all, 20 pares) terminam sem deadlock e sem estoque negativo.
- **AC-11** Reserva vencida não reduz a disponibilidade; `commit` dela falha; reserva válida reduz.
- **AC-12** `adjustReservation` que tenta aumentar uma quantidade é rejeitado; reduzir libera a diferença.
- **AC-13** Primeira gravação de estoque com `expectedVersion = 0` funciona; repeti-la com `0` devolve conflito.
- **AC-14** Commit com `on_hand = 1` e reserva de 3 baixa para 0, grava `delta = -1`, nota `shortfall:2` e retorna o aviso.
- **AC-15** `applyStock(on_hand = 1)` com 3 reservados é gravado e devolve `reserved_exceeds_on_hand`.
- **AC-16** `applyStock(100001)` e `applyStock(-1)` são rejeitados.

## Checklist de segurança
- [ ] Único escritor  - [ ] Append-only  - [ ] Autorização por unidade  - [ ] Número de estoque não exposto ao público
