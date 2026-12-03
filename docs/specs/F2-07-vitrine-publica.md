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

## Checklist de segurança
- [ ] Read model sem campos internos  - [ ] Rate limit na busca  - [ ] Cookie `sl_unit` validado  - [ ] Sem número de estoque
