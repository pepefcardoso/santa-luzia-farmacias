<!-- docs/adr/008-ledger-de-estoque.md -->

# ADR-008 — Ledger de estoque e página de revisão

Status: Aceito · 2026-11-30

## Decisão

- `stock_level(unit_id, product_id, on_hand >= 0, version, counted_at, updated_by)` e `stock_movement` append-only
  (delta, antes/depois, motivo `MANUAL_EDIT|REVIEW_PAGE|IMPORT|ORDER_PICKED|ORDER_RETURNED`, referência, usuário, nota).
- **`applyStock()` é o único escritor.** Formulário do produto e página de revisão usam o mesmo comando; lint e teste proíbem outros caminhos.
- `disponível = on_hand − reservado − margem`. Reserva na confirmação do pedido; libera em pagamento/expiração/cancelamento.
  Baixa de `on_hand` quando o pedido vai a `READY|OUT_FOR_DELIVERY`. Cancelamento posterior pergunta se devolve ao estoque.
- Cliente vê "Disponível", "Últimas unidades" ou "Indisponível", nunca o número. Máx. por carrinho = `min(disponível, limite do produto)`.
- Cadastro do produto: aba "Estoque" (campo por unidade + últimos movimentos).
- **Página "Revisão de estoque"**: seletor de unidade; todos os produtos paginados no servidor; colunas foto, nome, EAN/SKU, categoria,
  estoque (input), reservado, disponível, última revisão, "Conferido". Filtros: busca, categoria, sem estoque, baixo, não revisado há N dias, alterados.
  Edição por teclado; alterações pendentes preservadas entre páginas; barra "N alterações — Salvar todos / Descartar"; aviso ao sair.
  Salvar envia só linhas alteradas, em lotes transacionais (ex.: 200).
- Concorrência otimista por linha (`WHERE version = :loaded`). Conflito retorna o valor atual; usuário escolhe "aplicar mesmo assim".
- Confirmação para queda > `stock.bigChangeConfirmPct` ou zerar item com muito estoque. Valida inteiro ≥ 0.
- Exportar CSV na revisão. Importar contagem fica para depois.

## Consequências

Estoque confiável depende de disciplina operacional; `reviewStaleDays` e o filtro "não revisado" tornam isso visível.
