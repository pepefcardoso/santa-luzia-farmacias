<!-- docs/ops/observability.md -->

# Observabilidade Básica (F0-10)

## Ferramentas self-hosted (sem PII para terceiros no exterior)

- **GlitchTip** (`https://glitchtip.santaluziafarmacias.com.br`): rastreamento de erros compatível com SDK Sentry. Registro público desativado (`ENABLE_USER_REGISTRATION=false`), retenção de **30 dias** (`GLITCHTIP_MAX_EVENT_LIFE_DAYS=30`).
- **Uptime Kuma** (`https://status.santaluziafarmacias.com.br`): monitoramento de disponibilidade e heartbeats.
- Ambas as interfaces ficam atrás de autenticação própria e emitem `X-Robots-Tag: noindex, nofollow, noarchive` via Traefik (AC-3).

## Monitores obrigatórios no Uptime Kuma

1. **Landing / Web**: `GET https://santaluziafarmacias.com.br/` (intervalo 60 s, alerta após 2 falhas consecutivas).
2. **Saúde profunda (App + Banco)**: `GET https://santaluziafarmacias.com.br/api/health?deep=1` (intervalo 60 s, espera HTTP 200; falha do banco retorna 503 e dispara alerta — AC-2).
3. **Heartbeat do Backup**: monitor tipo **Push** com intervalo de **26 horas** (acionado por `scripts/backup.sh` via `BACKUP_HEARTBEAT_URL`).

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
