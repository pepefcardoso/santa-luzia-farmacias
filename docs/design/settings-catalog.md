<!-- docs/design/settings-catalog.md -->
# Catálogo de configurações (ADR-005)

Cada chave existe em `modules/settings/registry.ts` com schema Zod, default, escopo, papel mínimo e flag `sensitive`.
Segredos **nunca** entram aqui (env). Papel mínimo: A = attendant, P = pharmacist, M = manager, D = admin (cada papel inclui os superiores).
Escopo `unit` = valor por unidade com fallback para o global quando aplicável.

| Chave | Tipo / default | Escopo | Edita | Fase |
|---|---|---|---|---|
| `store.enabled` | bool, `false` | global | D | 2 |
| `store.noticeBanner` | string ≤ 200 \| null | global | M | 2 |
| `store.legal.*` (razão social, CNPJ, AFE, licença sanitária, RT nome/CRF, e-mail do encarregado) | strings | global | D | 2 |
| `legal.termsVersion`, `legal.privacyVersion`, `legal.returnsVersion` | string | global | D | 2 |
| `checkout.enabled` | bool, `false` | unit | M | 3a |
| `unit.temporarilyClosed` | bool, `false` | unit | A | 2 |
| `stock.lowThreshold` | int, `3` | global | M | 2 |
| `stock.safetyMargin` | int, `0` | global | M | 2 |
| `stock.reviewStaleDays` | int, `30` | global | M | 2 |
| `stock.bigChangeConfirmPct` | int, `50` | global | M | 2 |
| `orders.minAmountCents` | int, `0` | unit | M | 3a |
| `orders.maxItemsPerOrder` | int, `30` | global | M | 3a |
| `orders.maxOpenPerCustomer` | int, `3` | global | M | 3a |
| `orders.confirmationMode` | `manual`\|`auto`, `manual` | global | D | 3a |
| `orders.confirmationSlaMinutes` | int, `60` | unit | M | 3a |
| `orders.pendingExpiryHours` | int, `12` | global | M | 3a |
| `orders.paymentLinkTtlMinutes` | int, `120` | global | M | 3b |
| `orders.pickupHoldHours` | int, `48` | unit | M | 3a |
| `orders.notifyEmails` | string[] | unit | M | 3a |
| `privacy.cpfRetentionDays` | int, `30` | global | D | 3a |
| `payments.pix.enabled` / `payments.card.enabled` | bool, `false` | global | D | 3b/3c |
| `payments.pix.provider` / `payments.card.provider` | `pagbank`\|`cielo`, `pagbank` | global | D | 3b/3c |
| `payments.pixTtlMinutes` | int, `30` | global | D | 3b |
| `payments.card.maxInstallments` | int, `3` | global | D | 3c |
| `payments.card.minInstallmentCents` | int, `2000` | global | D | 3c |
| `payments.card.statementDescriptor` | string ≤ 13 | global | D | 3c |
| `catalog.importMapping` | jsonb | global | M | 2 |
| `delivery.enabled` | bool, `false` | unit | M | 3d |
| `delivery.allowedIbgeCodes` | string[], `["4218707"]` (Tubarão; **confirmar**) | global | D | 3d |
| `delivery.maxDistanceM` | int | unit | M | 3d |
| `delivery.freeAboveCents` | int \| null | unit | M | 3d |
| `delivery.minFeeCents` | int | unit | M | 3d |
| `delivery.leadTimeMinutes` | int, `90` | unit | M | 3d |
| `delivery.cutoffMinutes` | int, `30` | unit | M | 3d |
| `delivery.distanceProvider` | `ors`\|`google`, `ors` | global | D | 3d |
| `delivery.approxMarginM` | int, `500` | global | M | 3d |

Estruturas relacionais (não são `app_setting`): `unit_profile`, `unit_hours`, `unit_closure` (F2-01), `delivery_fee_band`, `delivery_slot_rule` (F3d-01).
Regras: toda escrita valida o schema, usa `version` otimista, grava `audit_log` com antes/depois (valores `sensitive` mascarados) e invalida o cache por tag.
Teste de registro: toda chave tem schema, default, papel mínimo e (se `unit`) fallback definido.
