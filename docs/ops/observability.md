<!-- docs/ops/observability.md -->

# Observabilidade Básica (F0-10)

## Ferramentas self-hosted (sem PII para terceiros no exterior)

- **GlitchTip** (`https://glitchtip.santaluziafarmacias.com.br`): rastreamento de erros compatível com SDK Sentry. Registro público desativado (`ENABLE_USER_REGISTRATION=false`), retenção de **30 dias** (`GLITCHTIP_MAX_EVENT_LIFE_DAYS=30`).
- **Uptime Kuma** (`https://status.santaluziafarmacias.com.br`): monitoramento de disponibilidade e heartbeats.
- Ambas as interfaces ficam atrás de autenticação própria e emitem `X-Robots-Tag: noindex, nofollow, noarchive` via Traefik (AC-3).

## Monitores e alertas obrigatórios (F0-10 / WS1)

### Uptime Kuma
1. **Landing / Web**: `GET https://santaluziafarmacias.com.br/` (intervalo 60 s, alerta após 2 falhas consecutivas).
2. **Saúde profunda (App + Banco + Fila de jobs)**: `GET https://santaluziafarmacias.com.br/api/health?deep=1` (intervalo 60 s, espera HTTP 200 **e** JSON contendo `"status":"ok"`). Falha do banco retorna `503`; fila de jobs travada ou degradada retorna `200` com `"status":"degraded"` e `"checks":{"jobs":"degraded"}` — o monitor de palavra-chave/JSON dispara alerta sem derrubar o healthcheck do Docker.
3. **Heartbeat do Backup Horário (DB)**: monitor tipo **Push** com intervalo de **2 horas** (acionado por `scripts/backup.sh hourly` via `BACKUP_HOURLY_HEARTBEAT_URL`).
4. **Heartbeat do Backup Noturno (DB + uploads)**: monitor tipo **Push** com intervalo de **26 horas** (acionado por `scripts/backup.sh nightly` via `BACKUP_NIGHTLY_HEARTBEAT_URL`).
5. **Expiração de certificado TLS**: ativar *Certificate Expiry Notification* no Uptime Kuma para `santaluziafarmacias.com.br`, `staging.santaluziafarmacias.com.br`, `status.santaluziafarmacias.com.br` e `glitchtip.santaluziafarmacias.com.br` (alerta com 21, 14 e 7 dias antes do vencimento).
6. **Uso de disco da VPS e volumes Docker**: cron/script no host (ex.: a cada 15 min) verificando `df -P / /var/lib/docker` com push de heartbeat ao Uptime Kuma — falha/alerta se uso ≥ **80%** (aviso) ou ≥ **90%** (crítico), incluindo crescimento de `pg_data` e `app_uploads`.

### GlitchTip
7. **Pico de taxa de erros (error-rate spike)**: configurar regra de alerta no projeto do GlitchTip para disparar notificação quando ocorrerem ≥ **10 eventos em 5 minutos** (ou qualquer evento `level: fatal`), identificando a `release` (`APP_VERSION+APP_COMMIT_SHA`).

### Painel interno de jobs
8. Em caso de alerta de `jobs: "degraded"`, inspecionar `/admin/jobs` (dead-letter / fila presa / jobs com tentativas esgotadas) e logs estruturados (`pino`).

## Canais de alerta e silenciamento

- Configurar notificação por **e-mail** e/ou **Telegram** no Uptime Kuma e no GlitchTip.
- Para janelas de manutenção planejada (ex.: upgrade da VPS), usar *Maintenance Mode* no Uptime Kuma e silenciar alertas no projeto do GlitchTip; nunca desativar monitores permanentemente.

## Política de privacidade nos eventos (LGPD)

- Todo evento passa por `beforeSendScrubPii()` em `lib/observability.ts`, que remove e-mail, telefone, CPF, endereço, cookies, cabeçalhos `Authorization`, query strings e corpo de requisição antes do envio ao GlitchTip.
- Sem analytics ou pixels de terceiros nesta fase.

## Ações humanas

1. Criar subdomínios DNS `glitchtip.santaluziafarmacias.com.br` e `status.santaluziafarmacias.com.br`.
2. Criar `.env.observability` na VPS (`GLITCHTIP_DB_PASSWORD`, `SECRET_KEY`) e subir `docker/observability/compose.observability.yaml`.
3. Criar a conta administradora inicial do GlitchTip e do Uptime Kuma e configurar `SENTRY_DSN` em `.env` / `.env.staging`.
