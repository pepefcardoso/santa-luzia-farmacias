<!-- docs/ops/delivery-bands.md -->
# Template de Faixas de Frete por Distância — 4 Faixas (Pós-V1)

> **Escopo:** pós-V1 (Fase 3d — `delivery.enabled = false` na V1).
> **Decisão autoritativa:** cada unidade utiliza **exatamente 4 faixas de distância** cadastradas no painel administrativo (`/admin/configuracoes?aba=entrega`).
> **Aviso:** os valores abaixo são **marcadores (`[[PREENCHER]]`)** a serem definidos pela direção da farmácia antes do piloto 3d. Nenhum valor de frete é inventado no repositório.

## Configuração por unidade (Morrotes / KM 60)

- **Município permitido:** Tubarão-SC (IBGE `4218707` — confirmar antes do piloto 3d).
- **Raio máximo (`delivery.maxDistanceM`):** igual ao `maxDistanceM` da Faixa 4.
- **Frete mínimo (`delivery.minFeeCents`):** `[[PREENCHER]]`.
- **Frete grátis acima de (`delivery.freeAboveCents`):** `[[PREENCHER ou desabilitado]]`.

### Tabela de 4 faixas (preencher por unidade antes do piloto 3d)

| Faixa | Distância máxima (`maxDistanceM`, em metros) | Valor do frete (`feeCents`, em R$) | Observação |
|---|---|---|---|
| Faixa 1 | `[[PREENCHER — ex.: até X m]]` | `[[PREENCHER — R$ __,__]]` | Raio mais próximo da unidade |
| Faixa 2 | `[[PREENCHER — até Y m]]` | `[[PREENCHER — R$ __,__]]` | Raio intermediário 1 |
| Faixa 3 | `[[PREENCHER — até Z m]]` | `[[PREENCHER — R$ __,__]]` | Raio intermediário 2 |
| Faixa 4 | `[[PREENCHER — até W m = raio máximo]]` | `[[PREENCHER — R$ __,__]]` | Limite máximo atendido em Tubarão-SC |

## Validação obrigatória antes de ligar `delivery.enabled`

- Conferir o cálculo de distância e enquadramento nas 4 faixas contra **20 endereços reais** de Tubarão-SC (comparando com o trajeto real do entregador), conforme `docs/ops/pilotos-3b-3c-3d.md`.
- Confirmar que endereços fora de Tubarão-SC ou acima da Faixa 4 são bloqueados no checkout.
