<!-- docs/specs/F2-06-importacao-e-quarentena.md -->
# F2-06 — Importação CSV/XLSX com validação, quarentena e confirmação
Fase: 2 · Depende de: F2-04 · Tamanho: L · Protegido: não · ADRs: 002, 006

## Objetivo
Cadastrar e atualizar milhares de produtos a partir da exportação do Trier (ou planilha), sem deixar medicamento passar e sem tocar no estoque por padrão.

## Escopo
- Tabelas `import_batch`, `import_row` (`data-model.md`) + migration única. Dependência de CSV (ex.: `csv-parse`); **XLSX só se a amostra real for XLSX** (então adicionar leitor mantido, justificando segurança e manutenção). Lint: leitores só em `modules/catalog/**`.
- Fluxo em `/admin/produtos/importar` (gerente/admin): **upload** (≤ 10 MB, ≤ 20.000 linhas) → detecção de codificação (UTF-8/Latin-1), delimitador (`;`, `,`, tab) e decimal brasileiro (`R$ 1.234,56` → centavos) → **mapeamento de colunas** (reutiliza `catalog.importMapping`) → **validação** (prévia: novos, atualizados, inalterados, erros, quarentena, avisos) → **aplicar** (lotes transacionais, idempotente por hash do lote).
- Campos: `name`, `ean`, `sku`, `trier_code`, `price`, `category` (mapa categoria externa → interna), `brand`, `description`, e opcionais de risco (`active_ingredient`, `ms_registration`, `department`, `tarja`). Chave de upsert: `trier_code` > `ean` > `sku`; ambiguidade (casa com 2 produtos) vira erro da linha.
- **Quarentena**: linha com campo de risco preenchido, categoria fora da allowlist ou `scanText` com sinais cria/mantém o produto como `quarantined` (nunca publicado). Aprovar/rejeitar na tela `/admin/produtos/quarentena` (farmacêutico/admin; rejeitar arquiva). Aprovado vira `draft`.
- **Política de atualização**: produtos novos entram como `draft` (publicação é manual); em existentes, **preço** é atualizado por padrão; nome/descrição só se marcados. Variação de preço > 50% gera aviso e exige "aplicar mesmo assim".
- **Estoque**: **não é importado por padrão** (o estoque da Trier está incorreto). Opção explícita "importar estoque" por unidade, desmarcada, com confirmação; grava via `applyStockBatch` (`IMPORT`).
- Auditoria do lote (quem, arquivo, estatísticas). Sem dados do arquivo no log.
- Fixtures **sintéticas**: UTF-8 `,`; Latin-1 `;` com vírgula decimal; arquivo com medicamentos, EAN inválido, linhas duplicadas.

## Fora de escopo
Importação de imagens; desfazer lote (correção manual via edição); sincronização periódica (Fase 5).

## Critérios de aceite
- **AC-1** Fixture Latin-1 com `;` e `12,90` importa preço 1290 centavos.
- **AC-2** Linha com `active_ingredient` preenchido → `quarantined`; não aparece em nenhuma consulta pública.
- **AC-3** Reaplicar o mesmo lote não cria nem altera nada (idempotência).
- **AC-4** EAN/`trier_code` repetido no arquivo ou ambíguo → linha em erro, restante aplica.
- **AC-5** Sem a opção "importar estoque", nenhum `stock_movement` é criado.
- **AC-6** Variação de preço > 50% sem confirmação não é aplicada.
- **AC-7** Atendente é negado; gerente importa; só farmacêutico/admin aprova quarentena.
- **AC-8** Arquivo acima do limite, com tipo inesperado ou com fórmula de planilha (`=`, `+`, `@`, `-` no início) é tratado como texto/rejeitado conforme o caso (sem injeção em exportações futuras).
- **AC-9** 5.000 linhas validam em ≤ 10 s e aplicam em ≤ 30 s (registrar medição).

## Ajustes de escopo
- **Só CSV nesta spec.** XLSX entra em spec própria quando a amostra real existir (se for XLSX).
- **Upload ≤ 5 MB e ≤ 20.000 linhas** (o corpo máximo das Server Actions é 6 MB). 1 arquivo por requisição, validado (tamanho/tipo) antes de ler.
- **Codificação:** remover BOM; tentar UTF-8 estrito (`TextDecoder` com `fatal: true`) e, se falhar, `windows-1252`. Delimitador detectado por contagem na 1ª linha (`;`, `,`, tab).
- **Preço sem ponto flutuante:** converter texto → centavos por aritmética de string. Regra: se qualquer valor da coluna tem `,`, o formato é pt-BR (`.` milhar, `,` decimal); senão, `.` é decimal. Mais de 2 casas decimais, negativo ou ambíguo → erro da linha. `0` é aceito (produto nasce em `draft`).
- **Minimização:** `import_row.raw` guarda **apenas as colunas mapeadas** (nunca a linha inteira). Auditoria do lote leva só estatísticas e o hash do arquivo (sem nome de arquivo nem valores). `import_row` com mais de 30 dias é apagado pelo `maintenance.cleanup` (F3a-06).
- **Mapeamento de categoria** é uma etapa do assistente: valores distintos da coluna de categoria externa → categoria interna ou "ignorar linhas". Linha com categoria sem mapeamento é **erro**.
- **Máquina de estados do lote:** `uploaded → mapped → validated → applied | failed`, persistida no banco (recarregar a página não perde o progresso). `applied` só por `UPDATE ... WHERE status = 'validated' RETURNING` (aplicação dupla impossível). Um lote `applying` por vez (advisory lock).
- **Aplicação atômica:** **uma transação** para o lote inteiro (≤ 20.000 linhas). Falha no meio não aplica nada. O plano é calculado em memória (produtos existentes carregados em mapas por `trier_code`/`ean`/`sku`) e gravado em lotes de INSERT/UPDATE.
- **Concorrência com edição manual:** a validação guarda `updated_at` do produto alvo; na aplicação, linha cujo produto mudou depois da prévia é **pulada como `stale`** e reportada.
- **Quarentena:** produto `quarantined` nunca aparece em vitrine, busca, sitemap, revisão de estoque nem em contagens públicas. Se a atualização de um produto **já publicado** passar a acionar sinais (nome/descrição), ele vai para `quarantined` com auditoria. Produto aprovado pelo farmacêutico (`reviewed_by`) não volta à quarentena em importações seguintes, a menos que nome/descrição mudem **e** a opção "atualizar nome/descrição" esteja marcada.
- **Estoque:** só com "importar estoque" marcado, por unidade, e **o ator precisa de `stock.edit` na unidade de cada coluna** (gerente da unidade A não importa estoque da B). Grava via `applyStockBatch` (`IMPORT`), exibe contagem e aviso `reserved_exceeds_on_hand`.
- **Limites por campo:** nome ≤ 200, descrição ≤ 4.000, SKU ≤ 64, `trier_code` inteiro positivo, EAN validado por GTIN.
- **Relatório de erros** baixável em CSV (linha, campo, motivo) reutilizando `modules/inventory/csv.ts` (neutraliza `=`, `+`, `-`, `@`).
- Matriz: `catalog.import_csv` = gerente/admin; aprovar quarentena = farmacêutico/admin.

## ACs adicionais
- **AC-10** Arquivo UTF-8 com BOM e arquivo Latin-1 produzem os mesmos nomes acentuados.
- **AC-11** `R$ 1.234,56`, `1234,5`, `1234.56` (arquivo sem vírgula) → 123456, 123450, 123456; `12,345` e `-1` → erro.
- **AC-12** Falha injetada na linha 15.000 não grava nenhuma linha (transação única).
- **AC-13** Duas aplicações simultâneas do mesmo lote: uma aplica, a outra recebe "lote já aplicado".
- **AC-14** Produto editado à mão entre prévia e aplicação é pulado como `stale`; os demais aplicam.
- **AC-15** Gerente da unidade A com coluna de estoque da unidade B → recusado.
- **AC-16** Atualização que adiciona "comprimido" ao nome de produto publicado o leva a `quarantined` (auditado) e some da vitrine.
- **AC-17** Linhas da importação com campo de risco preenchido nunca criam produto `published`.
- **AC-18** `import_row.raw` não contém colunas fora do mapeamento (teste com coluna extra "telefone").
- **AC-19** Arquivo de 5,1 MB ou com 20.001 linhas é recusado antes de processar.
- **AC-20** Reimportar a linha de um produto rejeitado não cria produto nem o altera e aparece como `skipped` no relatório.

## Checklist de segurança / LGPD
- [ ] Sem dado pessoal no arquivo (aviso na tela)  - [ ] Zod por linha  - [ ] Limites de tamanho  - [ ] Auditoria

## Ações humanas
Fornecer a amostra real (gate da Fase 2: o mapeador deve importá-la sem ajustes manuais além do mapeamento).
