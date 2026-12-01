<!-- docs/specs/F0-10-observabilidade-basica.md -->

# F0-10 — Observabilidade básica

Fase: 0 · Depende de: F0-06, F0-08 · Tamanho: M · Protegido: sim · ADRs: 001

## Objetivo

Erros e indisponibilidade visíveis sem enviar PII a terceiros no exterior.

## Escopo

- GlitchTip self-hosted (Compose próprio, limite de memória) e SDK compatível com Sentry no app, com `beforeSend` removendo PII (e-mail, telefone, endereço, cookies, corpo de request).
- Uptime Kuma monitorando `/`, `/api/health?deep=1` e o heartbeat do backup, com alerta por e-mail/Telegram.
- Rastreamento desativado por padrão em staging de dados sintéticos apenas se necessário. Sem analytics de terceiros nesta spec.
- `docs/ops/observability.md`: onde olhar, como silenciar, retenção (30 dias).

## Fora de escopo

Métricas de negócio, Umami.

## Critérios de aceite

- **AC-1** Erro forçado em staging aparece no GlitchTip sem campos de PII (teste com payload sintético).
- **AC-2** Derrubar o banco em staging dispara alerta do Uptime Kuma.
- **AC-3** Interfaces administrativas atrás de autenticação e fora do índice de busca.

## Ações humanas

Subdomínios, DNS e credenciais de notificação.
