<!-- docs/specs/F2-05-revisao-de-estoque.md -->
# F2-05 — Página "Revisão de estoque"
Fase: 2 · Depende de: F2-04 · Tamanho: L · Protegido: não · ADRs: 008

## Objetivo
Atendentes revisam o estoque de todos os produtos de uma unidade e salvam as alterações de uma vez.

## Escopo
- `/admin/estoque/revisao` com seletor de unidade (apenas as autorizadas). Lista **todos os produtos não arquivados**, paginada no servidor (50 por página), ordenada por nome.
- Colunas: foto (miniatura), nome, EAN/SKU, categoria, **estoque** (campo numérico, `inputmode="numeric"`), reservado, disponível, última revisão (data e quem), "Conferido".
- Filtros: busca (nome/EAN/SKU), categoria, sem estoque, estoque baixo (≤ `stock.lowThreshold`), não revisado há mais de `stock.reviewStaleDays`, alterados nesta sessão.
- **Edição em lote**: Tab/Enter desce para a próxima linha; alterações pendentes persistem entre páginas e filtros (estado no cliente por unidade; `sessionStorage` como proteção contra recarga); barra fixa "N alterações — **Salvar todos** / Descartar"; aviso ao sair com pendências; "marcar página como conferida".
- Ação `saveStockReview({ unitId, changes: [{ productId, newOnHand, loadedVersion }], reviewed: productId[], confirmedBig: productId[] })`: envia **apenas linhas alteradas**, em lotes transacionais de 200, via `applyStockBatch` (`REVIEW_PAGE`). Retorno por linha: `ok | conflict(valorAtual) | error`. Conflito não aborta as demais; a UI oferece "aplicar mesmo assim" (reenvia com a versão atual).
- **Confirmação de queda grande** (`stock.bigChangeConfirmPct`) ou zerar item com estoque relevante: pede confirmação no cliente **e** o servidor exige `confirmedBig`.
- **Exportar CSV** do filtro atual (Server Action devolve o texto; download no cliente).
- Layout em cartões no celular; contraste e foco AA.
- Script de seed sintético com 5.000 produtos para teste de desempenho (`scripts/seed-catalog.ts`, recusa produção, SKU com prefixo `SEED-`, opção `--purge`). **Não deixar dados sintéticos no staging do gate**: rode `--purge` ao final da medição.
- **Conflito por comparação, nunca por exceção.** Um erro SQL dentro da transação a aborta inteira (sem savepoint). Para cada linha, o servidor trava, **compara** `version` e só então grava; linha em conflito/erro de validação é pulada e reportada. Valida tudo (inteiro, faixa) **antes** de abrir a transação. Ordenar as linhas por `product_id` antes de travar.
- **"Conferido" sem alteração:** `markCounted(exec, { unitId, productIds, actor })` no `ledger.ts` atualiza `counted_at` e `counted_by` **sem** criar movimento. Migration (expand) acrescenta `stock_level.counted_by text`. Produto sem linha em `stock_level` ganha linha com `on_hand = 0` ao ser marcado.
- **Listagem:** `LEFT JOIN` de `product` × `stock_level` (por unidade) × soma de reservas ativas e não vencidas. Inclui `draft` e `published` (não `quarantined` nem `archived`). Paginação por cursor `(name, id)`. Nome de quem revisou vem de `identity/queries` em lote (`getStaffDisplayNames(ids)`), sem importar schema de outro módulo.
- **Exportar CSV sem injeção de fórmula:** célula que começa com `=`, `+`, `-` ou `@` recebe prefixo `'`. Teste com nome de produto `=HYPERLINK(...)`.
- **Rate limit** por ator: 30 salvamentos/min (`consume`). Lote ≤ 200 linhas por chamada; o cliente envia vários lotes em sequência e mantém pendentes só os que falharem.

## Fora de escopo
Importar contagem por CSV.

## Critérios de aceite
- **AC-1** Editar 3 linhas em páginas diferentes e salvar gera 3 movimentos `REVIEW_PAGE` e atualiza `counted_at` das marcadas.
- **AC-2** Linha alterada por outro usuário (versão diferente) volta como `conflict`; as demais são gravadas.
- **AC-3** Queda acima do limite sem `confirmedBig` é rejeitada no servidor.
- **AC-4** Atendente da unidade A não salva alterações na unidade B (IDOR).
- **AC-5** Valores inválidos (negativo, decimal, vazio) são rejeitados por linha, sem abortar o lote.
- **AC-6** Filtro "não revisado" retorna produtos com `counted_at` nulo ou antigo (relógio fixo).
- **AC-7** Com 5.000 produtos, a primeira página carrega em ≤ 400 ms p95 no staging (medição registrada).
- **AC-8** E2E (390×844 e desktop): editar, trocar de página, salvar tudo, ver sucesso.
- **AC-9** Reservado/disponível refletem reservas ativas.
- **AC-10** Lote de 200 linhas com 5 em conflito e 3 inválidas grava as 192 restantes e devolve o resultado por linha (sem abortar).
- **AC-11** Marcar "conferido" sem mudar o valor atualiza `counted_at`/`counted_by` e **não** cria `stock_movement`.
- **AC-12** Export com `=1+1` no nome sai como texto, sem fórmula.
- **AC-13** Produto sem linha de estoque aparece com 0, "nunca revisado", e entra no filtro "não revisado".
- **AC-14** Salvar com aviso de reserva acima do estoque devolve o alerta na linha.

## Checklist de segurança
- [ ] `withStaffAction`  - [ ] Escopo de unidade  - [ ] Zod por linha  - [ ] Limite de tamanho do lote (≤ 500 linhas por ação)
