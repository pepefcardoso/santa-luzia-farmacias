<!-- docs/ops/incident-response.md -->
# Plano de Resposta a Incidentes de Segurança e Operação

Status: **Ativo (V1)** · Revisão obrigatória antes de cada fase pós-V1.

## 1. Papéis, plantão e decisão

| Papel | Responsável | Escopo |
|---|---|---|
| **Plantão técnico / resposta e contenção** | Dono do repositório (administrador da VPS e deploy) | Contenção técnica, kill switch, rotação de segredos, rollback, preservação de evidências e correção |
| **Responsável operacional da unidade** | Gerência da unidade (Morrotes na V1) | Comunicação com atendentes, pausa operacional e validação de pedidos afetados |
| **Responsável legal / Encarregado (DPO)** | Direção da farmácia + jurídico/DPO (`[[PREENCHER]]`) | Aprovação de comunicações a titulares e à ANPD (LGPD) |

### Contatos de emergência (preencher fora do Git / cofre seguro)

| Papel | Nome | Telefone / WhatsApp | E-mail |
|---|---|---|---|
| Plantão técnico | Dono do repositório | `[[PREENCHER no cofre]]` | `[[PREENCHER no cofre]]` |
| Gerência Morrotes | `[[PREENCHER no cofre]]` | `[[PREENCHER no cofre]]` | `[[PREENCHER no cofre]]` |
| DPO / Jurídico | `[[PREENCHER no cofre]]` | `[[PREENCHER no cofre]]` | `store.legal.dpoEmail` |

## 2. Classificação e SLAs de resposta

| Severidade | Exemplos | SLA de resposta (horário comercial) | SLA fora do expediente |
|---|---|---|---|
| **SEV-1 (Crítica)** | Comprometimento de conta de equipe, vazamento de PII, acesso indevido à VPS/banco, indisponibilidade total com pedidos em curso, adulteração de preços/pagamentos | **≤ 30 minutos** | Melhor esforço; formalmente no próximo dia útil (kill switch imediato assim que detectado) |
| **SEV-2 (Alta)** | Falha persistente de envio de e-mails (SES), fila de jobs travada, falha de backup noturno/horário, abuso/força bruta persistente | **≤ 30 minutos** | Próximo dia útil |
| **SEV-3 (Média)** | Exposição acidental de link de acesso a pedido, erro de configuração de cabeçalhos/CSP, degradação localizada sem perda de dados | **≤ 4 horas úteis** | Próximo dia útil |

## 3. Contenção imediata

1. **Kill switch operacional**:
   - Desligar `checkout.enabled = false` para a unidade afetada (ex.: Morrotes) em `/admin/configuracoes` ou desligar `store.enabled = false` em caso de incidente global.
   - Em releases pós-V1, desligar isoladamente `payments.pix.enabled`, `payments.card.enabled` ou `delivery.enabled`.
2. **Conta de equipe comprometida**:
   - Desativar o colaborador em `/admin/equipe` (revoga todas as sessões imediatamente).
   - Se houver suspeita generalizada, rotacionar `AUTH_STAFF_SECRET` (e/ou `AUTH_CUSTOMER_SECRET` / `ORDER_ACCESS_COOKIE_SECRET`) no `.env` da VPS e reiniciar o container `web` — invalida todas as sessões ativas.
3. **Incidente envolvendo banco ou VPS**:
   - Executar `pg_dump` imediato para preservação forense antes de qualquer restauração ou alteração.
   - Se necessário, restaurar a partir do dump pré-deploy (`/opt/santaluzia/backups/pre-deploy/`) ou do último snapshot restic (`docs/runbooks/restore-drill.md`, RTO V1 ≤ 4 h).
4. **Preservação de evidências**:
   - Exportar registros relevantes de `audit_log` (append-only) e logs estruturados (`pino` / GlitchTip), garantindo ausência de PII ao compartilhar relatórios.

## 4. Investigação e erradicação

- Identificar o vetor (conta, token, rota, dependência, configuração) usando `audit_log` e logs sem expor PII.
- Aplicar correção em branch dedicada, passar CI (`pnpm check`, `pnpm test:int`, `pnpm test:e2e`), validar em staging e implantar em produção.

## 5. Comunicação (LGPD / ANPD)

- Registrar data/hora da detecção, escopo dos dados afetados, medidas de contenção e ações preventivas.
- **Prazo vigente da ANPD e comunicação aos titulares**: confirmar com o jurídico/DPO da farmácia antes de qualquer notificação oficial (regra geral LGPD Art. 48 / Resolução CD/ANPD nº 15/2024: 3 dias úteis, sujeito a validação jurídica).

## 6. Template de pós-incidente (post-mortem)

```markdown
# Pós-incidente — INC-YYYY-MM-DD-01

- **Severidade:** SEV-1 | SEV-2 | SEV-3
- **Detectado em (UTC / BRT):**
- **Contido em (UTC / BRT):**
- **Resolvido em (UTC / BRT):**
- **Responsável:**

## Resumo e impacto
- Unidades/clientes afetados (sem PII):
- Impacto em pedidos / dados pessoais:

## Linha do tempo
- HH:MM — Detecção (fonte: Uptime Kuma / GlitchTip / loja)
- HH:MM — Contenção (ex.: `checkout.enabled=false`)
- HH:MM — Correção implantada e validada

## Causa raiz
- ...

## Ações preventivas
| Ação | Responsável | Prazo | PR/Issue |
|---|---|---|---|
| ... | ... | ... | ... |
```
