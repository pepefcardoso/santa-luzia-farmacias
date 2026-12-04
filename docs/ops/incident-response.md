<!-- docs/ops/incident-response.md -->
# Plano de resposta a incidentes de segurança (rascunho — F1-07)

## 1. Papéis e decisão

- **Responsável técnico (deploy/contenção)**: administrador do servidor/VPS.
- **Responsável pela farmácia / encarregado (DPO/jurídico)**: aprova comunicações a titulares e à ANPD.

## 2. Classificação rápida

- **Severidade Alta**: comprometimento de conta de equipe, vazamento de dados pessoais (PII), acesso indevido ao banco/VPS, alteração não autorizada de preços/pagamentos.
- **Severidade Média**: abuso/força bruta persistente, exposição acidental de link de acesso a pedido, erro de configuração de cabeçalhos/CSP.

## 3. Contenção imediata

1. **Conta de equipe comprometida**:
   - Desativar o colaborador em `/admin/equipe` (revoga todas as sessões imediatamente).
   - Se for suspeita generalizada, rotacionar `AUTH_STAFF_SECRET` (e/ou `AUTH_CUSTOMER_SECRET`) no `.env` da VPS e reiniciar o container `web` — invalida todas as sessões ativas.
2. **Isolamento de emergência**:
   - Ativar modo manutenção / kill switch da unidade ou desativar o checkout.
   - Se o incidente envolver o banco, tirar backup imediato (preservação forense) antes de qualquer correção.
3. **Preservação de evidências**:
   - Exportar registros relevantes de `audit_log` (append-only) e logs estruturados (`pino` / GlitchTip).

## 4. Investigação e erradicação

- Identificar vetor (conta, token, rota, dependência) usando `audit_log` e logs sem expor PII.
- Aplicar correção em branch, passar CI (`pnpm check`, `test:int`, `test:e2e`), fazer deploy e confirmar em staging/produção.

## 5. Comunicação (LGPD / ANPD)

- Registrar data/hora da detecção, escopo dos dados afetados, medidas de contenção e ações preventivas.
- **Prazo vigente da ANPD e comunicação aos titulares**: confirmar com o jurídico/contador da farmácia antes de qualquer notificação oficial (regra geral LGPD Art. 48 / Resolução CD/ANPD nº 15/2024: 3 dias úteis, sujeito a validação jurídica).
