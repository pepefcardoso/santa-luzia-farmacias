<!-- docs/specs/F2-07-vitrine-publica.md -->
# F2-07 — Vitrine pública (listagem, busca, produto, SEO)
Fase: 2 · Depende de: F2-03, F2-04 · Tamanho: L · Protegido: não · ADRs: 006, 011

## Objetivo
Catálogo público rápido e indexável, atrás da flag `store.enabled`, sem alterar a landing.

## Escopo
- Rotas em `app/(loja)/`: `/produtos` (listagem com filtros de categoria/marca, ordenação, paginação de 24), `/produtos/c/[slug]`, `/produtos/[slug]`, `/busca?q=`. **URLs não dependem da unidade**; a disponibilidade aparece por unidade.
- Gate: com `store.enabled = false` todas as rotas respondem 404 (nenhum link, nenhum item no sitemap). Staging liga a flag.
- Somente `status = published` em categoria publicada e vendável. Consultas públicas em `modules/catalog/queries.ts` (read model dedicado, sem campos internos).
- **Disponibilidade** por unidade via `getAvailabilityMap`: "Disponível", "Últimas unidades" ou "Indisponível". **Nunca o número.** Seletor de unidade (cookie `sl_unit`, sem PII, validado contra unidades ativas) com sugestão da unidade mais próxima por texto (sem geolocalização).
- Preço com promoção vigente (relógio injetável): preço riscado + preço atual; `formatBrl`.
- **Sem checkout nesta spec:** botão "Consultar no WhatsApp" por unidade (link de `lib/data.ts` com texto contendo nome do produto) enquanto `checkout.enabled` estiver desligado. O botão de carrinho entra na F3a-02.
- **Busca**: `websearch_to_tsquery('portuguese', immutable_unaccent(q))` com fallback por similaridade (`pg_trgm`) para erro de digitação; `q` ≤ 80 caracteres; rate limit 60/min/IP; página de busca `noindex`.
- **SEO**: `generateMetadata`, canonical, `BreadcrumbList` e JSON-LD `Product` (`offers` em BRL, `availability` InStock se qualquer unidade tem, senão OutOfStock) — JSON-LD sem texto livre do usuário. `app/sitemap.ts` passa a listar produtos/categorias publicados (consulta ao banco, cache de 1 h). `robots.ts`: bloquear `/busca`.
- **Cache**: ISR de 60 s + `revalidateTag` ao publicar/editar produto, preço, imagem e estoque.
- Layout `(loja)` com cabeçalho/rodapé próprios (rodapé com dados legais na F2-08). **Não** alterar o baseline visual da landing.
- Desempenho: imagens com `width`/`height`, `loading="lazy"` (a primeira `eager`), Lighthouse CI mobile com meta ≥ 90 (aviso, não bloqueante, até estabilizar).

## Fora de escopo
Carrinho, favoritos, avaliações, filtros por preço, páginas de marca.

## Critérios de aceite
- **AC-1** Com a flag desligada, `/produtos` e `/produtos/[slug]` → 404 e o sitemap não lista a loja.
- **AC-2** Produto em rascunho, quarentena, arquivado ou de categoria não vendável nunca aparece em listagem, busca, página, sitemap ou JSON-LD (teste de integração por status).
- **AC-3** Nenhuma resposta pública contém o número de estoque (varredura do HTML/JSON de uma página com estoque 7).
- **AC-4** Busca "agua micelar" encontra "Água micelar"; "shampo" encontra "Shampoo" (trigram).
- **AC-5** Promoção fora da janela não aparece (relógio fixo).
- **AC-6** JSON-LD `Product` válido (teste de schema) e escapado.
- **AC-7** Landing inalterada (baseline Playwright).
- **AC-8** `q` com 200 caracteres ou 61ª requisição/min → 400/429.
- **AC-9** Editar o preço revalida a página (teste do tag de revalidação).
- **AC-10** Axe sem violações sérias nas 3 páginas principais.

## Renderização e cache (regras duras)
- **O build não tem banco.** Não usar `generateStaticParams` com consultas. As páginas são geradas sob demanda (ISR) e `pnpm build` precisa passar **sem** `DATABASE_URL`. `app/sitemap.ts` consulta o banco, então é `force-dynamic`.
- **Nenhuma página pública chama `cookies()` ou `headers()`.** Isso torna a rota dinâmica e derruba o ISR. O seletor de unidade é **100% cliente** (cookie `sl_unit` lido e escrito só no navegador); o servidor renderiza o rótulo das **duas** unidades no HTML.
- **`/produtos/[slug]`** usa ISR (`revalidate = 60`). **Listagens e categorias** leem `searchParams` (dinâmicas): o cache fica nas **consultas** com tags (`catalog`, `product:<slug>`, `availability:<unitId>`), não na página.
- Parâmetros normalizados **antes** da consulta: `sort` ∈ enum; `page` inteiro 1…200 (fora disso, 404); `categoria`/`marca` só se existirem; parâmetros desconhecidos ignorados. **Busca (`q`) não passa por cache** (consulta direta, com rate limit).
- **Tags de invalidação:** extrair o helper `invalidateTags` do módulo `settings` para `lib/cache-tags.ts` (usa `updateTag` em Server Action e `revalidateTag(tag, { expire: 0 })` no restante, sem lançar). `invalidateCatalogCache()` e os comandos de estoque (`applyStock`, `commitReservation`, `releaseReservation`) o chamam com as tags corretas.
- **`/busca`** é dinâmica; para o rate limit precisa do IP confiável, então **acrescentar `/busca/:path*` ao matcher do `proxy.ts`** (ele só repassa `x-sl-client-ip` ali). Limite 60/min por `rateLimitIpKey(ip)`; `q` ≤ 80 caracteres, controles removidos.

## Read model e vazamento
- Consulta pública com **colunas explícitas**: nada de `trier_code`, `sku`, `created_by`, `reviewed_by`, `quarantine_reason` nem `status` cru. Categoria só `published && sellable`.
- **O número de estoque nunca entra em props de componentes** (nem de server para client): o payload RSC vai embutido no HTML. A varredura do AC-3 olha o HTML completo, incluindo `self.__next_f`.
- Produto indisponível nas duas unidades continua visível (rótulo "Indisponível"), com `availability: OutOfStock` no JSON-LD.

## Busca
- Consulta `websearch_to_tsquery('portuguese', immutable_unaccent(q))` ordenada por `ts_rank`; fallback por similaridade **com a mesma expressão do índice trigram** (conferir o índice criado na F2-02) usando o operador `%`/`word_similarity`; `EXPLAIN` no PR provando uso de índice com 5.000 produtos; máx. 24 resultados.

## SEO e marcação
- `JsonLd` como **único** componente com `dangerouslySetInnerHTML` na vitrine (reaproveitar o do layout se já existir): `JSON.stringify` com `<` → `\u003c`. Teste com nome de produto `</script><script>alert(1)</script>`.
- Listagem com filtros/ordenação/paginação: `canonical` para a URL base, `noindex` quando há `sort`/filtro. Categoria sem produtos publicados: `noindex`.
- Sitemap só inclui produtos/categorias visíveis e só quando `store.enabled`.
- Link do WhatsApp: mapear `slug` da unidade (`km60`/`morrotes`) ↔ `UnitId` de `lib/data.ts` em **uma** constante com teste; texto só com o nome público do produto.
- **Não adicionar `@lhci/cli`** (árvore de dependências pesada). Rodar o Lighthouse do Chrome manualmente nas páginas principais e registrar as notas no PR (meta ≥ 90 mobile, informativa).

## ACs adicionais
- **AC-11** `pnpm build` passa sem `DATABASE_URL`.
- **AC-12** Teste de fonte: nenhum arquivo de `app/(loja)` ou `app/(site)` chama `cookies()`/`headers()` (exceto `/busca`).
- **AC-13** Produto com estoque 7: nem o HTML nem o payload RSC contêm `7` associado a estoque (varredura por chave de objeto `onHand`/`stock`/`quantity`).
- **AC-14** Editar o preço e despublicar chamam `invalidateCatalogCache` com as tags esperadas (teste com spy).
- **AC-15** `/busca` com IP forjado em `x-sl-client-ip` não zera o limite (o proxy sobrescreve).
- **AC-16** Produto `quarantined`/`archived`/`draft` → 404 e ausente do sitemap, do JSON-LD e da busca.
- **AC-17** JSON-LD com nome malicioso não quebra o HTML (teste do `</script>`).
- **AC-18** Alternar `unit.temporarilyClosed` mostra o aviso na página em até 60 s (ISR) sem afetar o checkout, que decide por leitura `fresh`.
- **AC-19** 1.000 combinações de `page`/`q` aleatórias não criam mais de N entradas de cache (listagem normalizada) e `q` nunca é cacheada.

## Checklist de segurança
- [ ] Read model sem campos internos  - [ ] Rate limit na busca  - [ ] Cookie `sl_unit` validado  - [ ] Sem número de estoque
