<!-- docs/ops/ses-email.md -->
# Operação de E-mail Transacional — Amazon SES (`sa-east-1`) e Fallback Resend

Referência: **ADR-015**.

## 1. Arquitetura de envio

- **Provedor primário:** Amazon SES na região **`sa-east-1` (São Paulo)**.
- **Protocolo:** SMTP sobre porta **587 com STARTTLS** (`email-smtp.sa-east-1.amazonaws.com`).
- **Remetente dedicado:** subdomínio `mail.` (ex.: `Santa Luzia Farmácias <nao-responda@mail.santaluziafarmacias.com.br>`).
- **Fallback:** Resend (mesma interface SMTP via variáveis de ambiente, sem alteração de código).

## 2. Variáveis de ambiente (`.env` / `.env.staging`, fora do Git)

```dotenv
MAIL_TRANSPORT=smtp
SMTP_HOST=email-smtp.sa-east-1.amazonaws.com
SMTP_PORT=587
SMTP_SECURE=false          # STARTTLS na porta 587 (nodemailer negocia TLS obrigatório)
SMTP_USER=<SMTP_USERNAME_SES>
SMTP_PASS=<SMTP_PASSWORD_SES>
MAIL_FROM="Santa Luzia Farmácias <nao-responda@mail.santaluziafarmacias.com.br>"
```

> Em produção, a guarda de boot (`lib/env.ts` — `validateProductionBootEnv`) recusa iniciar o servidor se `MAIL_FROM`, `SMTP_HOST` ou `SMTP_PORT` estiverem ausentes (`SMTP_USER` e `SMTP_PASS` são opcionais no boot guard para permitir relays SMTP internos sem autenticação, mas obrigatórios para envio autenticado no Amazon SES).

## 3. Passo a passo de provisionamento no AWS SES (humano)

1. **Verificar identidade de domínio (`mail.santaluziafarmacias.com.br`)** no console AWS SES em `sa-east-1`:
   - Ativar **Easy DKIM (2048-bit)** e publicar os 3 registros `CNAME` no DNS.
   - Configurar **Custom MAIL FROM domain** (ex.: `bounce.mail.santaluziafarmacias.com.br`) com registros `MX` (`10 feedback-smtp.sa-east-1.amazonses.com`) e `TXT` (`v=spf1 include:amazonses.com ~all`).
2. **Publicar DMARC no DNS (`_dmarc.mail.santaluziafarmacias.com.br`):**
   - Fase 1 (piloto): `v=DMARC1; p=none; rua=mailto:<dmarc-reports>`
   - Fase 2 (após 2 semanas sem falhas legítimas): `v=DMARC1; p=quarantine; pct=100; rua=mailto:<dmarc-reports>`
   - Fase 3 (estabilizado): `v=DMARC1; p=reject; rua=mailto:<dmarc-reports>`
3. **Solicitar saída do SES Sandbox (Production Access):**
   - Informar caso de uso estritamente transacional (confirmação de cadastro, acompanhamento de pedido, alertas internos), sem listas compradas e sem marketing não solicitado.
   - Aguardar aprovação da AWS antes de iniciar o piloto em Morrotes.
4. **Gerar credenciais SMTP dedicadas** (*SMTP settings → Create SMTP credentials*) com permissão restrita `ses:SendRawEmail` para o domínio `mail.santaluziafarmacias.com.br`. Armazenar no cofre e configurar em `/opt/santaluzia/.env`.

## 4. Testes em desenvolvimento, staging e produção

- **Desenvolvimento / CI:** Mailpit local (`compose.dev.yaml` + `tests/integration/notifications-mailpit.test.ts`), validando envio real SMTP sem sair para a internet.
- **Staging:** usar Mailpit dedicado ou conta/identidade isolada no SES (em sandbox, apenas para e-mails verificados da equipe) — nunca enviar e-mails de teste de staging para clientes reais.
- **Produção (smoke pré-piloto):** disparar um e-mail de convite ou verificação para uma caixa controlada (Gmail/Outlook) e confirmar no cabeçalho recebido:
  - `SPF: PASS`
  - `DKIM: PASS` (`d=mail.santaluziafarmacias.com.br`)
  - `DMARC: PASS`

## 5. Monitoramento de bounces, complaints e fallback Resend

- **Account-level Suppression List:** manter habilitada para `BOUNCE` e `COMPLAINT` no SES.
- **Limites de saúde (console SES → Account Dashboard):**
  - Bounce rate: alerta interno em **≥ 2%**, limite AWS **5%**.
  - Complaint rate: alerta interno em **≥ 0,05%**, limite AWS **0,1%**.
- **Notificações SNS:** criar tópico SNS para eventos `Bounce` e `Complaint` encaminhado ao e-mail do plantão técnico.
- **Procedimento de fallback para Resend (se o SES ficar indisponível ou suspenso):**
  1. Verificar o mesmo subdomínio `mail.santaluziafarmacias.com.br` no painel da Resend (DKIM/SPF).
  2. Atualizar `SMTP_HOST=smtp.resend.com`, `SMTP_PORT=587`, `SMTP_USER=resend`, `SMTP_PASS=<RESEND_API_KEY>` em `/opt/santaluzia/.env`.
  3. Reiniciar o container `web` e validar envio de teste.
