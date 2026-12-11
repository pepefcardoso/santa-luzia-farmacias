<!-- docs/ops/pilot-log-template.md -->
# Registro do Piloto V1 — Unidade Morrotes (Template)

> **Privacidade (LGPD):** nunca registre nome completo, telefone, e-mail ou CPF de clientes neste log. Use apenas o número público do pedido (`SL-XXXXXX`).
> **Meta V1:** 10 pedidos reais de ponta a ponta em Morrotes · **Mediana de confirmação ≤ 60 min úteis** (teto **p90 ≤ 120 min úteis**) · zero retrabalho no Trier · zero item indisponível descoberto apenas na retirada.

## Metadados do piloto

- **Unidade:** Morrotes (`morrotes`)
- **Início:** `YYYY-MM-DD`
- **Encerramento:** `YYYY-MM-DD`
- **Responsável operacional:** `__________`
- **Plantão técnico:** Dono do repositório

## Planilha de pedidos do piloto

| # | Pedido (`SL-...`) | Data/Hora criação (BRT) | Tempo até confirmação (min úteis) | Itens ajustados? (S/N + motivo) | Divergência de estoque? (S/N + detalhe) | Retrabalho no Trier? (S/N + detalhe) | Problemas de UX / observações | Status final |
|---|---|---|---|---|---|---|---|---|
| 1 | | | | | | | | |
| 2 | | | | | | | | |
| 3 | | | | | | | | |
| 4 | | | | | | | | |
| 5 | | | | | | | | |
| 6 | | | | | | | | |
| 7 | | | | | | | | |
| 8 | | | | | | | | |
| 9 | | | | | | | | |
| 10 | | | | | | | | |

## Resumo de métricas (preencher ao final dos 10 pedidos)

- **Total de pedidos concluídos:** `__/10`
- **Mediana de tempo de confirmação (min úteis):** `____` (meta: ≤ 60 min úteis)
- **Percentil 90 (p90) de confirmação (min úteis):** `____` (teto: ≤ 120 min úteis)
- **Pedidos lançados no Trier sem retrabalho:** `__/10` (meta: 10/10)
- **Pedidos com divergência de estoque descoberta na retirada:** `__` (meta: 0)
- **Incidentes de PII / logs / GlitchTip:** `__` (meta: 0)
- **Decisão pós-piloto:** [ ] Manter meta 60 min úteis · [ ] Revisitar meta para 15 min úteis · [ ] Abrir KM 60 · [ ] Linkar loja na landing
