<!-- docs/adr/005-configuracoes-em-banco.md -->

# ADR-005 — Configurações em banco com registro tipado

Status: Aceito · 2026-11-30

## Decisão

- Relacional para o estruturado: `unit`, `unit_hours`, `unit_closure`, `delivery_fee_band`, `delivery_slot_rule`.
- `app_setting(key, scope, scope_id, value jsonb, version, updated_by, updated_at)` para flags e políticas.
- Registro em código `modules/settings/registry.ts`: cada chave tem schema Zod, default, escopo (`global|unit`), papel mínimo, `sensitive`.
  Teste garante que toda chave tem schema, default e permissão na matriz.
- Leitura por `getSetting()` com cache por tag (invalidado na escrita). Escrita valida, usa versão otimista e grava `audit_log` (antes/depois).
- **Segredos nunca ficam no banco/tela.** Tokens de gateway/SMTP em env/Docker secrets; a tela só indica "configurado".
- Cada spec entrega seu bloco de configuração (sem tela sem uso).

## Chaves previstas

Loja/legal; unidades e horários; flags (`store.enabled`, `checkout.enabled[unit]`, `unit.temporarilyClosed`);
`orders.*` (`confirmationMode`, `confirmationSlaMinutes`, `paymentLinkTtlMinutes`, mínimo, TTL de reserva, limite por cliente);
`payments.*` (provedores, métodos, parcelas, `pixTtlMinutes`); `delivery.*` (cidade, raio, faixas, slots);
`stock.*` (`lowThreshold`, `safetyMargin`, `reviewStaleDays`, `bigChangeConfirmPct`); notificações.
