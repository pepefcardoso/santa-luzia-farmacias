<!-- docs/ops/on-call.md -->
# Política de Plantão Técnico, SLA Operacional e Kill Switch (V1)

## 1. Plantão técnico

- **Responsável:** Dono do repositório (administrador da VPS Contabo, GitHub Actions e configurações de produção).
- **Horário comercial (seg–sex 08:00–18:30, sáb 08:00–12:00 `America/Sao_Paulo`):** tempo de resposta alvo **≤ 30 minutos** para alertas SEV-1/SEV-2 (indisponibilidade, erro crítico no GlitchTip, falha de backup, incidente de segurança).
- **Fora do expediente (noites, domingos e feriados):** atendimento no **próximo dia útil** (melhor esforço se detectado antes; kill switch pode ser acionado imediatamente por admin/gerente).

## 2. SLA operacional de confirmação de pedidos (V1)

- **Meta de confirmação pela loja:** **≤ 60 minutos úteis** (calculados sobre o horário real da unidade via `lib/business-hours.ts`, excluindo almoço, noites e feriados).
- **Alertas automáticos configurados em `app_setting`:**
  - **30 minutos úteis** (`orders.confirmationAlertMinutes`): alerta inicial à unidade (`orders.notifyEmails` + push opcional) e badge amarelo no `/admin/pedidos`.
  - **60 minutos úteis** (`orders.confirmationSlaMinutes`): escalação (`order.sla_breach`) e badge vermelho de SLA estourado no `/admin/pedidos`.
- **Teto de piloto (Morrotes):** mediana ≤ 60 min úteis e p90 ≤ 120 min úteis. A meta só será reduzida para 15 min úteis após análise dos dados reais do piloto.
- **Comunicação ao cliente:** sempre informar **"em até 1 hora útil"** (nunca prometer prazo menor).

## 3. Kill switch operacional

| Cenário | Ação imediata | Onde executar |
|---|---|---|
| Equipe da unidade sem capacidade ou incidente na unidade | Desligar `checkout.enabled = false` para a unidade (ex.: Morrotes) | `/admin/configuracoes` → Pedidos |
| Fechamento emergencial temporário da loja física | Ativar `unit.temporarilyClosed = true` na unidade | `/admin/configuracoes` → Unidades |
| Incidente global de segurança ou indisponibilidade grave | Desligar `store.enabled = false` (global) | `/admin/configuracoes` → Prontidão / Loja |
| Problema em pagamento online ou entrega (pós-V1) | Desligar `payments.pix.enabled`, `payments.card.enabled` ou `delivery.enabled` | `/admin/configuracoes` → Pagamentos / Entrega |

## 4. Escalonamento e resposta a incidentes

- Procedimento completo de contenção, preservação forense, comunicação LGPD/ANPD e template de post-mortem: ver `docs/ops/incident-response.md`.
- Backup e restauração de emergência (RPO V1 1 h / RTO 4 h): ver `docs/ops/backup.md` e `docs/runbooks/restore-drill.md`.
