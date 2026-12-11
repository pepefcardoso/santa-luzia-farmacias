<!-- docs/adr/015-smtp-amazon-ses-e-entregabilidade.md -->

# ADR-015 — E-mail transacional via Amazon SES (sa-east-1) e entregabilidade

Status: Aceito · 2026-12-11 · Complementa ADR-001 e F1-02

## Contexto

A loja depende de e-mail transacional confiável para verificação de conta, convites de equipe, confirmação de pedidos, alertas de SLA e solicitações LGPD. A aplicação já abstrai o envio via `nodemailer` em `modules/notifications/` (SMTP via env vars `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`).

## Decisão

1. **Provedor primário:** **Amazon SES** na região **`sa-east-1` (São Paulo)**, usando interface SMTP na porta **587 com STARTTLS** (`email-smtp.sa-east-1.amazonaws.com`).
2. **Provedor de fallback:** **Resend** (via SMTP ou troca de credenciais de ambiente, sem alteração de código da aplicação), acionável em caso de bloqueio de conta/reputação ou indisponibilidade prolongada do SES.
3. **Subdomínio dedicado de envio:** utilizar remetente em subdomínio **`mail.`** (ex.: `nao-responda@mail.santaluziafarmacias.com.br`), isolando a reputação do domínio raiz `santaluziafarmacias.com.br`.
4. **Autenticação DNS obrigatória:**
   - **SPF** (custom MAIL FROM em subdomínio dedicado do SES).
   - **DKIM** (Easy DKIM 2048 bits via 3 registros CNAME no DNS).
   - **DMARC** em rollout progressivo: iniciar em `v=DMARC1; p=none; rua=mailto:<dmarc-reports>` durante o piloto → evoluir para `p=quarantine` após 2 semanas sem falhas legítimas → `p=reject` após estabilização.
5. **Tratamento de bounces e reclamações (complaints):**
   - Monitorar taxa de bounce (< 5%) e complaint (< 0,1%) no console do SES (Account Dashboard / Virtual Deliverability Manager / SNS por e-mail para o plantão técnico).
   - Ativar *Account-level Suppression List* do SES para bloquear automaticamente hard bounces e complaints recorrentes sem exigir lógica adicional no app na V1.

## Consequências

- `+` Custo quase zero para o volume da V1, baixa latência (São Paulo — `sa-east-1`), alta reputação de entrega e nenhuma nova dependência npm (reutiliza `nodemailer` + STARTTLS 587).
- `+` Isolamento de reputação via subdomínio `mail.` protege o e-mail corporativo do domínio raiz.
- `−` Exige saída manual do sandbox do SES (aprovação AWS) e configuração manual de DNS antes do lançamento (ver `docs/ops/ses-email.md`).

## Alternativas rejeitadas

- **Servidor SMTP próprio (Postfix na VPS Contabo):** risco alto de IP em blocklist e custo operacional desproporcional para 1 pessoa.
- **Resend como primário:** mais simples de configurar inicialmente, porém custo por volume/limites do plano gratuito são mais restritivos que o SES; mantido como fallback documentado.
