<!-- docs/adr/014-corte-v1-e-politica-de-flags.md -->

# ADR-014 — Corte da V1 e política de feature flags

Status: Aceito · 2026-12-11 · Complementa ADR-004, ADR-005 e ADR-007

## Contexto

O código das Fases 1, 2, 3a, 3b, 3c e 3d já reside no monolito modular, porém o lançamento inicial exige risco operacional mínimo: validar catálogo, estoque manual, confirmação pela equipe, lançamento no Trier e experiência do cliente antes de expor cobrança online, antifraude/3DS ou logística de entrega.

## Decisão

1. **Corte da V1 = Fase 3a apenas (retirada em loja com pagamento na retirada):**
   - Modalidade única na V1: `pickup` com `paymentMode = "pay_at_store"`.
   - **Unidade piloto:** **Morrotes** (`morrotes`). A unidade **KM 60** (`km60`) permanece com `checkout.enabled = false` até conclusão e avaliação do piloto em Morrotes.
2. **Recursos pós-V1 embarcam desligados atrás de feature flags em `app_setting` (ADR-005):**
   - `payments.pix.enabled = false` (Fase 3b)
   - `payments.card.enabled = false` (Fase 3c)
   - `delivery.enabled = false` por unidade (Fase 3d)
   - O painel de prontidão (`/admin/configuracoes?aba=prontidao`) exibe essas flags como **"Desligado por design"** na V1, sem bloquear a ativação de `store.enabled`.
3. **Política de SLA de confirmação na V1:**
   - Meta inicial de confirmação pela loja: **60 minutos úteis** (alerta inicial à unidade aos **30 min úteis**, escalação aos **60 min úteis**, calculados pelos horários reais da unidade via `lib/business-hours.ts`).
   - Textos voltados ao cliente prometem sempre **"em até 1 hora útil"** (nunca prazo menor).
   - A meta de 15 min úteis só será reavaliada após os dados reais do piloto em Morrotes.
4. **Kill switch operacional:**
   - `checkout.enabled = false` por unidade (recuo imediato para novos pedidos mantendo vitrine/acompanhamento).
   - Em releases pós-V1, cada capacidade tem sua própria flag de recuo imediato (`payments.pix.enabled`, `payments.card.enabled`, `delivery.enabled`).

## Consequências

- `+` Lançamento rápido e seguro em Morrotes sem dependência de homologação bancária, antifraude/3DS, WAL/PITR (pré-requisito da 3b) ou faixas de entrega.
- `+` Código das fases seguintes permanece compilado, testado na CI e pronto para ativação progressiva sem branches de longa duração.
- `−` Exige disciplina de testes cobrindo a matriz de flags (tudo desligado, Pix ligado, entrega ligada) para garantir que recursos desligados não vazem na UI, em links ou em jobs.

## Alternativas rejeitadas

- **Remover o código de 3b/3c/3d em branch separada:** alto custo de manutenção/merge e risco de regressão silenciosa.
- **Lançar V1 já com Pix e entrega nas duas unidades:** amplia simultaneamente riscos financeiros, logísticos e operacionais sem dados de operação real.

## Adendo — Risco aceito no piloto fechado (2026-12-14)

- **Contexto:** durante o piloto fechado da unidade Morrotes, `store.enabled = true` e `checkout.enabled = true` (apenas em `morrotes`), sem bloqueio por convite ou senha na vitrine pública (apenas ausência de link público na landing e exclusão de indexação/sitemap conforme FX5).
- **Risco aceito:** qualquer pessoa que receba ou conheça a URL direta da loja pode concluir um pedido de retirada em Morrotes enquanto `store.enabled = true`.
- **Mitigação e gatilho de revisão:** registrar a contagem diária de pedidos do piloto em `docs/ops/pilot-log-template.md`; caso o volume acumulado atinja **15 pedidos** antes do encerramento formal do piloto, pausar ou revisar imediatamente a continuidade com a direção (incluindo eventual acionamento do kill switch `checkout.enabled = false` em Morrotes).
