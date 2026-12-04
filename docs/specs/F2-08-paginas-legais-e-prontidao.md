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

## Versão do texto = versão da configuração
- Cada documento (`terms`, `privacy`, `returns`) exporta do próprio componente `CONTENT_VERSION` e `STATUS` (`'draft' | 'approved'`). A configuração `legal.*Version` precisa **ser igual** a `CONTENT_VERSION`, e o status ser `approved`, para a loja poder ligar. Assim o consentimento nunca referencia um texto diferente do publicado. Mudar o texto exige PR (nova `CONTENT_VERSION`) e depois atualizar a configuração.
- Cadastro e checkout passam a ler as versões por `getSetting(..., { fresh: true })`; `LEGAL_VERSIONS = draft-0` (F1-08) é removido.

## Páginas
- Todas com ISR/tags de `settings` (sem `cookies()`/`headers()`), `noindex` enquanto `STATUS = 'draft'` ou houver `[[PREENCHER]]`; só entram no sitemap quando `approved`.
- Política de privacidade deve trazer: quem é o controlador, dados coletados por finalidade e base legal, **operadores reais** (hospedagem, SMTP, gateways quando habilitados, provedor de rotas na 3d, GlitchTip próprio), retenção, direitos e **canal do encarregado**, e uma **tabela de cookies derivada de `lib/auth-constants.ts`** (`slc`, `sls`, `sl_unit`, `sl_oa`, `sl_admin_unit`, finalidade e duração). Teste: todo cookie definido no código aparece na tabela.
- Modelos em `docs/legal/templates/` são **estruturais**: títulos, checklist do que a loja precisa definir e `[[CONFIRMAR COM JURÍDICO]]` onde houver afirmação legal (prazos, artigos de lei). Nenhuma citação legal inventada; no máximo referências que a própria loja informar.
- `/sobre-a-loja-online`: razão social, CNPJ, endereços das unidades, farmacêutico RT (nome, CRF, UF), AFE, licença sanitária (número e validade), canais de contato, encarregado. O RT confirma com a vigilância sanitária o que mais precisa constar.

## Guarda de prontidão (`setSetting('store.enabled', true)`)
Falha listando o que falta:
1. Dados legais completos; **CNPJ válido** (aceitar também o CNPJ alfanumérico do novo formato da Receita; confirmar o algoritmo na norma) e e-mail do encarregado.
2. `legal.*Version` = `CONTENT_VERSION` e `STATUS = approved` para os 3 documentos.
3. Pelo menos 1 unidade com perfil, telefone/WhatsApp e horários completos.
4. Pelo menos 1 categoria `sellable`.
5. Pelo menos 1 produto publicado com imagem.
6. SMTP configurado por env (função `isMailConfigured()`, sem enviar).
7. Pelo menos 1 admin ativo com 2FA.
- **Aviso, não bloqueio:** `CSP_MODE` diferente de `enforce`, sem backup recente registrado.
- Painel "Prontidão" em `/admin/configuracoes` mostra cada item (verde/vermelho) com link para onde corrigir. Se um dado legal for apagado com a loja ligada, a loja continua ligada e o painel mostra alerta vermelho (decisão registrada).

## ACs adicionais
- **AC-7** Versão configurada diferente de `CONTENT_VERSION` bloqueia ligar a loja.
- **AC-8** CNPJ numérico e alfanumérico válidos passam; com DV errado, falha (testes de `lib/cnpj.ts`).
- **AC-9** Todo cookie definido por `auth-constants` e pelo seletor de unidade aparece na tabela da política.
- **AC-10** Cadastro grava `terms_version`/`privacy_version` iguais às versões da configuração no momento do aceite.
- **AC-11** Página `draft` ausente do sitemap e com `noindex`; `approved` presente.

## Ações humanas
Texto de privacidade, termos e **trocas/arrependimento** (jurídico/contador); validar com o RT a página "sobre a loja online". **A política de trocas publicada é pré-requisito do piloto (D-8).**
