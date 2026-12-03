<!-- docs/specs/F2-08-paginas-legais-e-prontidao.md -->
# F2-08 — Páginas legais, rodapé regulatório e checklist de prontidão
Fase: 2 · Depende de: F2-01, F2-07 · Tamanho: M · Protegido: não · ADRs: 006

## Objetivo
Publicar os textos legais com dados da loja e impedir que a loja seja ligada sem os requisitos mínimos.

## Escopo
- Páginas em `(site)`/`(loja)`: `/privacidade`, `/termos`, `/trocas-e-devolucoes`, `/sobre-a-loja-online` (razão social, CNPJ, endereço das unidades, farmacêutico RT/CRF, AFE e licença, canais de contato, encarregado de dados). Conteúdo em componentes TSX (`app/(site)/legal/_content/`), **sem renderizador de Markdown**; dados variáveis vêm de `store.legal.*` e `unit_profile`.
- **Modelos de texto** em `docs/legal/templates/` (privacidade, termos, trocas/arrependimento, aviso "não vendemos medicamentos pelo site"), marcados **"MODELO — revisão jurídica obrigatória"**, com `[[PREENCHER]]` onde falta definição. Servem de rascunho; não são aconselhamento jurídico.
- Os componentes mostram o conteúdo aprovado; enquanto houver `[[PREENCHER]]`, a página fica `noindex` e exibe aviso interno (só para equipe logada).
- Rodapé do `(loja)` com dados legais e links. `legal.*Version` governam o `consent` (substitui `LEGAL_VERSIONS` da F1-08).
- **Guarda de prontidão**: `setSetting('store.enabled', true)` falha listando o que falta: dados legais completos, versões dos textos, ≥ 1 unidade com perfil/horário completos, ≥ 1 categoria vendável, ≥ 1 produto publicado com imagem, SMTP configurado (por env), pelo menos 1 admin com 2FA.
- Painel "Prontidão" em `/admin/configuracoes` com os itens em verde/vermelho.
- `docs/design/consent-policy.md`: regra para trackers (banner de consentimento + ADR antes de adicionar qualquer tracker opcional; nenhum evento com nome de produto).
- Sitemap inclui as páginas legais.

## Fora de escopo
Banner de cookies (não há tracker opcional hoje), aceite recorrente de nova versão de termos.

## Critérios de aceite
- **AC-1** Com campos legais vazios, ligar `store.enabled` é recusado com a lista de pendências (teste).
- **AC-2** Com tudo completo, liga; remover um dado legal não derruba a loja já ligada, mas o painel sinaliza (decisão registrada).
- **AC-3** Páginas legais renderizam razão social, CNPJ, RT e CRF vindos do banco.
- **AC-4** Página com `[[PREENCHER]]` remanescente é `noindex` e não aparece no sitemap.
- **AC-5** `consent` gravado no cadastro usa a versão vigente da configuração.
- **AC-6** Axe sem violações sérias.

## Ações humanas
Texto de privacidade, termos e **trocas/arrependimento** (jurídico/contador); validar com o RT a página "sobre a loja online". **A política de trocas publicada é pré-requisito do piloto (D-8).**
