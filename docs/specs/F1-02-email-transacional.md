<!-- docs/specs/F1-02-email-transacional.md -->
# F1-02 — E-mail transacional (transporte e templates de autenticação)
Fase: 1 · Depende de: F1-01 · Tamanho: M · Protegido: não (CI/compose são) · ADRs: 001

## Objetivo
Enviar e-mails de autenticação por SMTP (Mailpit em dev, provedor real em staging/produção) com templates seguros.

## Escopo
- Módulo `modules/notifications`: `EmailTransport` (interface), `SmtpTransport` (nodemailer), `MemoryTransport` (testes). `sendEmail({ to, template, data })` em `commands.ts` devolve `Result` (sem lançar para erro de entrega).
- Env (validado por `parseRequiredEnv`): `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER?`, `SMTP_PASS?`, `MAIL_FROM`, `MAIL_TRANSPORT = smtp|memory` (padrão `smtp`; `memory` só fora de produção). Dev padrão: Mailpit `127.0.0.1:1025`.
- Templates (texto + HTML mínimo gerado em código, **com escape de todo dado variável**): `auth.verify_email`, `auth.reset_password`, `staff.invite`, `staff.reset_password`. Layout comum com rodapé estático "Farmácias Santa Luzia — Tubarão/SC" (dados legais vindos de configuração entram na F2-01).
- Dependência: `nodemailer` (não há cliente SMTP no Node). Lint: `nodemailer` só em `modules/notifications/**`.
- **CI** (`.github/workflows/ci.yml`, protegido): adicionar service Mailpit aos jobs `integration` e (depois) `e2e`; variável `MAILPIT_URL`.

## Fora de escopo
Outbox/retry (F3a-05), templates de pedido, WhatsApp.

## Critérios de aceite
- **AC-1** Com `MemoryTransport`, `sendEmail` entrega a mensagem renderizada (assunto, texto e HTML).
- **AC-2** `name = '<script>alert(1)</script>'` aparece escapado no HTML (teste de template).
- **AC-3** Teste de integração com Mailpit (skip se `MAILPIT_URL` ausente) recebe a mensagem e encontra o link.
- **AC-4** Falha do SMTP devolve `err` e o log **não contém o endereço do destinatário** (teste com destino sintético e destination do pino capturado).
- **AC-5** `MAIL_TRANSPORT=memory` em `NODE_ENV=production` é rejeitado na validação de env.

## Checklist de segurança / LGPD
- [ ] Sem PII em logs  - [ ] Escape de HTML  - [ ] Links são montados por função única (`buildAppUrl`) a partir de `NEXT_PUBLIC_APP_URL`

## Ações humanas
Criar conta SMTP/domínio com SPF e DKIM; preencher `SMTP_*`/`MAIL_FROM` nos `.env` de staging e produção.
