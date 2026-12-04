<!-- docs/specs/F2-02-catalogo.md -->
# F2-02 — Catálogo: categorias, marcas e produtos
Fase: 2 · Depende de: F2-01 · Tamanho: L · Protegido: não · ADRs: 006

## Objetivo
CRUD de catálogo com regras de publicação que impedem a entrada de medicamentos.

## Escopo
- `modules/catalog`: tabelas `category`, `brand`, `product` (`data-model.md`) + migration única com: extensões `unaccent` e `pg_trgm`, função SQL **imutável** `immutable_unaccent`, coluna `search_vector` gerada **só do próprio produto** (nome peso A, descrição peso B, pois coluna gerada não referencia outra tabela), índices GIN/trigram e uniques parciais (`ean`, `sku`, `trier_code`). Filtro por marca é por `brand_id`. EAN/SKU: consulta por igualdade (índice), fora do vetor.
- **Preço no rascunho:** `price_cents` nasce `0`. Farmacêutico cria/edita sem preço (`product.edit`); **preço só por `product.price`** (gerente/admin). Publicar exige `price_cents > 0`.
- **Autorização por campo:** schemas Zod `.strict()` por ação (`product.edit` não aceita `price_cents`/`promo_*`/`status`). Campo extra é erro, não ignorado.
- **Edição de produto publicado:** alterar nome, descrição ou categoria **reavalia** as regras de publicação (inclui `scanText` e `requires_review`). Se falhar, o produto volta a `draft` com auditoria; não fica publicado com texto novo não revisado.
- **Slug imutável depois da primeira publicação.**
- **Sem DELETE de produto** (a migration faz `REVOKE DELETE ON product FROM app`; arquivar).
- **Cache:** comandos chamam `invalidateCatalogCache()` (no-op hoje; a F2-07 liga as tags).
- Regras de domínio (puras e testadas): `slugify` (sem acento, único com sufixo), `isValidGtin` (GTIN-8/12/13/14 com dígito verificador; guardar só dígitos, **como texto**), preço/promoção (`promo < price`, janela coerente, tudo em centavos).
- **Publicação** (`publishProduct`): exige nome ≥ 3, descrição ≥ 30 caracteres, preço > 0, categoria `sellable` e publicada (e, após a F2-03, ≥ 1 imagem). Categoria com `requires_review` ou texto com sinais de medicamento (`medicine-signals.ts`, compartilhado com a F2-06) **só pode ser publicada por farmacêutico/admin** (ação `product.publish_review_required`).
- `medicine-signals.ts`: `scanText(text)` → lista de sinais (ex.: `mg|mcg|ui`, comprimido, cápsula, xarope, gotas, ampola, injetável, antibiótico, anti-inflamatório, analgésico, tarja, controlado, receita, "cura", "trata", "previne", "diagnóstico"). Não sinaliza `ml`/`g` (cosméticos). Testes com ≥ 15 exemplos positivos e ≥ 15 negativos (shampoo 400 ml, perfume 100 ml, creme 200 g).
- Categorias: no máximo 2 níveis; só admin marca `sellable`/`requires_review`. Sem seed de categorias em produção; seed sintético só em dev.
- Telas: `/admin/produtos` (busca, filtros de status/categoria/marca, paginação), `/admin/produtos/novo`, `/admin/produtos/[id]` (aba **Dados**; abas Imagens e Estoque entram nas F2-03/F2-04), `/admin/categorias`, `/admin/marcas`. Alterar preço exige gerente/admin (`product.price`), com auditoria antes/depois.
- Despublicar/arquivar nunca apaga; produto arquivado some da vitrine e das listas operacionais.

## Fora de escopo
Imagens, estoque, importação, vitrine pública.

## Critérios de aceite
- **AC-1** Publicar em categoria não vendável é recusado com mensagem clara (teste).
- **AC-2** Texto "Xarope para tosse 120 mg" exige farmacêutico/admin; gerente é negado (teste de matriz).
- **AC-3** `scanText` não sinaliza "Shampoo 400 ml", "Perfume 100 ml", "Creme hidratante 200 g".
- **AC-4** EAN inválido (dígito verificador) é rejeitado; EAN com zero à esquerda é preservado.
- **AC-5** `ean`/`sku`/`trier_code` duplicados são rejeitados (constraint + mensagem).
- **AC-6** Promoção com preço ≥ preço normal ou datas invertidas é rejeitada; `price_cents` não aceita decimal.
- **AC-7** Alterar preço grava auditoria com antes/depois; atendente é negado.
- **AC-8** `slugify("Água micelar Café")` → `agua-micelar-cafe`; colisão gera `-2`.
- **AC-9** Busca por nome acentuado/sem acento retorna o mesmo produto (consulta `search_vector`).
- **AC-10** Farmacêutico enviando `price_cents` em `updateProduct` é rejeitado.
- **AC-11** Editar descrição de produto publicado para "Xarope 120 mg" o devolve a `draft`.
- **AC-12** Produto arquivado não é publicável sem desarquivar antes (transição explícita).

## Checklist de segurança
- [ ] Zod nas actions  - [ ] Matriz respeitada  - [ ] Sem HTML cru na descrição (texto puro; quebras de linha viram parágrafos no render)

## Rollout e rollback
Migration só adiciona. Extensões: confirmar que `migrator` pode criá-las em staging/produção antes do merge.
