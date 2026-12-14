<!-- docs/security/checklist-fase-2.md -->
# Checklist — gate da Fase 2 (executar em staging)

## Catálogo e medicamentos
- [ ] Amostra real do Trier importada **sem ajuste além do mapeamento**; relatório de erros arquivado (sem dados da amostra no repositório)
- [ ] Categorias vendáveis aprovadas pelo RT e marcadas por um admin
- [ ] Auditoria SQL abaixo sem pendências (cada linha de #2 revisada pelo farmacêutico; resultado anexado)
- [ ] 10 a 15 produtos reais publicados com foto; texto sem alegação terapêutica (revisão do RT)

```sql
-- 1) Publicados fora da allowlist (esperado: 0 linhas)
SELECT p.id, p.name FROM product p JOIN category c ON c.id = p.category_id
WHERE p.status = 'published' AND (c.sellable = false OR c.published = false);

-- 2) Publicados com sinais de medicamento (revisar cada linha)
SELECT id, name FROM product
WHERE status = 'published'
  AND immutable_unaccent(lower(name || ' ' || coalesce(description, '')))
      ~ '\m(comprimid|capsula|xarope|gotas|ampola|injet|supositor|antibiot|anti-inflamat|analges|tarja|controlad|receita)|\d+\s?(mg|mcg|ui)\M';

-- 3) Quarentenados/arquivados que apareçam no sitemap (compare com a lista)
SELECT count(*) FROM product WHERE status IN ('quarantined','archived');
```
```bash
BASE=https://staging.EXEMPLO.com.br
curl -s "$BASE/sitemap.xml" | grep -c "/produtos/"   # deve igualar o nº de publicados visíveis
```

## Estoque
- [ ] Contagem inicial feita pela loja na página "Revisão de estoque" (data e responsável)
- [ ] Nenhuma tela pública exibe número de estoque (HTML e `self.__next_f`)
- [ ] Desempenho: revisão de 5.000 produtos ≤ 400 ms p95; seed removido (`--purge`)

## Vitrine e SEO
- [ ] `store.enabled` desligado → 404 na vitrine; ligado só com a guarda de prontidão verde
- [ ] Editar preço reflete na página em ≤ 60 s
- [ ] Lighthouse mobile (manual) nas 3 páginas principais, notas registradas
- [ ] Landing idêntica ao baseline

## Legal
- [ ] Textos aprovados pelo jurídico; PR com `CONTENT_VERSION` e `STATUS = 'approved'` mergeado; versões na configuração iguais
- [ ] Política de trocas publicada
- [ ] Tabela de cookies confere com o navegador (DevTools)

## Operação
- [ ] Imagem implantada com todas as migrations até a última entrada de `drizzle/meta/_journal.json` aplicadas pela imagem `tools`
- [ ] Backup horário + noturno (incluindo volume de uploads) ativo e restore drill do mês aprovado
