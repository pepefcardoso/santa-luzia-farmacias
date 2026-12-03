<!-- docs/specs/F3d-01-configuracao-de-entrega.md -->
# F3d-01 — Configuração de entrega: faixas de frete e janelas
Fase: 3d · Depende de: F3b-05 · Tamanho: M · Protegido: não · ADRs: 005

## Objetivo
Gerente configura frete por distância e janelas de entrega, com funções puras testadas.

## Escopo
- Tabelas `delivery_fee_band`, `delivery_slot_rule` (`data-model.md`) + migration única; módulo `fulfillment`.
- Bloco **Entrega** em `/admin/configuracoes` (gerente da unidade/admin): `delivery.enabled`, `delivery.maxDistanceM`, `delivery.minFeeCents`, `delivery.freeAboveCents`, `delivery.leadTimeMinutes`, `delivery.cutoffMinutes`, `delivery.allowedIbgeCodes` (admin), faixas (distância máx. → valor), regras de janela (dia da semana, início/fim, duração do slot, capacidade).
- Validações: faixas crescentes, sem lacunas até `maxDistanceM`; janelas dentro do horário da unidade (aviso, não bloqueio); capacidade ≥ 1.
- Funções puras (`fulfillment/pricing.ts`, `fulfillment/slots.ts`): `feeForDistance(bands, distanceM, subtotalCents, settings)` e `generateSlots({ hours, closures, rules, bookings, now, leadTimeMinutes, cutoffMinutes, horizonDays: 7 })`.

## Fora de escopo
Cálculo de distância (F3d-02), seleção no checkout (F3d-03).

## Critérios de aceite
- **AC-1** Faixas sobrepostas, decrescentes ou com lacuna são rejeitadas.
- **AC-2** `feeForDistance`: distância exatamente no limite da faixa cai nela (inclusivo); acima de `maxDistanceM` → inelegível; subtotal ≥ `freeAboveCents` → 0; respeita `minFeeCents`.
- **AC-3** `generateSlots` exclui: passado, dentro do `leadTime`, após o `cutoff` do dia, fora do horário/feriado, slots lotados; fuso correto (relógio fixo).
- **AC-4** Capacidade 2 com 2 reservas → slot indisponível; com 1 → disponível.
- **AC-5** Permissões: atendente sem acesso; gerente só da própria unidade (IDOR).
- **AC-6** Auditoria de alterações com antes/depois.

## Configurações entregues
Todas as `delivery.*` do catálogo.
