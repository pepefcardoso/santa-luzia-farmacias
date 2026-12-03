<!-- docs/specs/F3-00-jobs.md -->
# F3-00 — Infraestrutura de jobs
Fase: 3a · Depende de: F1-06 · Tamanho: L · Protegido: sim (`instrumentation.ts`, `lib/db`, `drizzle`) · ADRs: 012

## Objetivo
Executar tarefas agendadas e em segundo plano com retry, sem Redis e sem DDL em runtime.

## Escopo
- Módulo `modules/jobs`: interface `JobQueue` (`enqueue(name, data, { dedupeKey?, runAt?, retry? })`, `schedule(name, cron)`, `handle(name, handler)`, `start()`, `stop()`), `getJobStats()`.
- **Spike obrigatório (registrar em `docs/adr/012` como nota):** rodar `pg-boss` (dependência com versão fixa; lint: só em `modules/jobs/**`) com a role `app` **sem DDL**: schema criado pelo `migrator` (migration/etapa de deploy), aplicação com a migração automática desligada e privilégios `USAGE`/DML no schema dele. Se não for viável, **parar e registrar em "Dúvidas"**; o plano B aprovado é uma fila própria (`job` com `FOR UPDATE SKIP LOCKED`) atrás da mesma interface.
- `instrumentation.ts` (mínimo): se `NEXT_RUNTIME === 'nodejs'`, `WORKER_ENABLED=true` e `NODE_ENV !== 'test'`, importa `app/_composition/jobs.ts` e chama `startJobs()` **uma única vez** (singleton global, seguro com HMR). `SIGTERM` → `stop` gracioso.
- `app/_composition/jobs.ts`: registra handlers de todos os módulos (as specs seguintes acrescentam as suas linhas).
- Retry com backoff exponencial (3 tentativas); falha final → `captureServerException` com tag do job. Jobs idempotentes e com chave de singleton.
- Jobs iniciais: `maintenance.rate_limit_cleanup` (horário) e `maintenance.heartbeat` (por minuto). `/api/health?deep=1` informa `jobs: ok|degraded` (idade do job pendente mais antigo > 5 min = `degraded`; **não** derruba o health).
- `/admin/sistema/jobs` (admin): última execução, falhas e pendências por job (somente leitura).
- Env: `WORKER_ENABLED` (padrão `true`). Compose: manter `worker` em `profiles` (desligado) e documentar por que (rede `internal` sem saída).

## Fora de escopo
Handlers de negócio (specs seguintes), container de worker separado.

## Critérios de aceite
- **AC-1** Contrato `jobQueueContract()` verde para o backend adotado (enqueue, dedupe, retry, schedule, stop).
- **AC-2** A aplicação com a role `app` inicia a fila e processa um job (teste de integração); DDL com `app` continua falhando.
- **AC-3** `enqueue` com a mesma `dedupeKey` não duplica.
- **AC-4** Falha em todas as tentativas aciona `captureServerException` (spy) e aparece na tela de jobs.
- **AC-5** Em `NODE_ENV=test` nenhum job inicia automaticamente.
- **AC-6** `SIGTERM` finaliza handlers em andamento (timeout configurável) sem perder jobs.
- **AC-7** Health deep reporta `degraded` com job pendente envelhecido, sem retornar 503.

## Checklist de segurança
- [ ] Sem DDL em runtime  - [ ] Payload de job sem PII/token  - [ ] Tela de jobs só admin
