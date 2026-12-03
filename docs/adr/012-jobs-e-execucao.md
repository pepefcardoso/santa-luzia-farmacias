<!-- docs/adr/012-jobs-e-execucao.md -->
# ADR-012 — Jobs: fila em Postgres, execução no processo do web
Status: Aceito · 2026-12-01 · Estende ADR-001

## Contexto
O compose coloca `worker` na rede `internal` (`internal: true`), **sem saída para a internet** (SMTP, gateways, geocoding). O banco só aceita DML para a role `app`.

## Decisão
- Interface própria `JobQueue` (`enqueue`, `schedule`, `handle`) em `modules/jobs`. Backend padrão: **pg-boss** em Postgres.
- Handlers rodam no processo do web, iniciados em `instrumentation.ts` quando `WORKER_ENABLED=true` (padrão ligado). O container `worker` continua `profiles: ["worker"]`, desligado.
- **Privilégio mínimo:** o schema do pg-boss é criado pelo `migrator` (migration/etapa de deploy) e a aplicação roda com `migrate: false` e sem DDL. Se a versão instalada não permitir isso, o agente **para e registra**; o plano B aprovado é uma fila própria (`job` com `FOR UPDATE SKIP LOCKED`) atrás da mesma interface, sem mudar os chamadores.
- Jobs idempotentes, com `dedupe_key`; retries com backoff; falha final gera alerta (GlitchTip) e linha visível no admin.

## Consequências
+ Sem Redis, sem container extra; infraestrutura simples para 1 instância. − Reiniciar o web reinicia o consumo; não escalar horizontalmente sem revisar (1 réplica).
Separar em container próprio no futuro exige rede com saída e bundle do worker.
