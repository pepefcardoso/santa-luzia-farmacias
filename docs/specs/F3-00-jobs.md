<!-- docs/specs/F3-00-jobs.md -->
# F3-00 — Infraestrutura de jobs (fila própria em Postgres)
Fase: 3a · Depende de: F1-06 · Tamanho: L · Protegido: sim (`instrumentation.ts`, `drizzle`) · ADRs: 012

## Escopo
- Tabela `job(id uuid, name, data jsonb, status 'pending'|'running'|'done'|'failed', priority int default 0, run_at timestamptz, attempts int default 0, max_attempts int default 3, locked_at, locked_by, last_error_code, dedupe_key text unique null, created_at, finished_at)` + índice parcial `(run_at) WHERE status = 'pending'`; grants DML à role `app`; migration única. Sem pg-boss.
- `modules/jobs`: `enqueue(exec, name, data, { dedupeKey?, runAt?, maxAttempts?, priority? })` (valida o payload com o schema Zod registrado para o nome e com `assertNoSensitiveKeys`), `registerHandler(name, schema, handler, { timeoutMs })`, `runOnce({ clock, workerId })` (um ciclo de polling, usado nos testes), `startWorker()/stopWorker()`, `getJobStats()`.
- Polling a cada 2 s (re-poll imediato se encontrou trabalho), até 4 jobs concorrentes por processo. Seleção: `UPDATE job SET status='running', locked_at=now(), locked_by=$w, attempts=attempts+1 WHERE id IN (SELECT id FROM job WHERE status='pending' AND run_at <= now() ORDER BY priority DESC, run_at LIMIT n FOR UPDATE SKIP LOCKED) RETURNING *`.
- Falha: reagenda com `run_at = now + min(10s * 2^attempts, 15 min)` até `max_attempts`; então `failed`, `captureServerException` (tag do job) e visível na tela. Timeout do handler por job. **Reclaim:** jobs `running` com `locked_at` mais antigo que 2× o timeout voltam a `pending` (processo morreu).
- Agendador: definições `{ name, every: '1m' }` ou `{ name, dailyAt: '03:00' }` (America/Sao_Paulo); a cada 15 s calcula o slot atual e faz `INSERT ... ON CONFLICT (dedupe_key) DO NOTHING` com `dedupe_key = nome@<início do slot ISO>`. Sem backfill de slots perdidos.
- Retenção: `done` apagado após 7 dias e `failed` após 30, pelo `maintenance.cleanup` (F3a-06); até lá, um job interno simples.
- `instrumentation.ts` (mínimo): `NEXT_RUNTIME === 'nodejs'`, `WORKER_ENABLED=true`, `NODE_ENV !== 'test'` → `app/_composition/jobs.ts` → `startJobs()` uma única vez (singleton global, seguro com HMR); `SIGTERM` → `stopWorker({ timeout })` gracioso.
- Jobs iniciais: `maintenance.rate_limit_cleanup` (horário) e `maintenance.heartbeat` (1 min). `/api/health?deep=1` reporta `jobs: ok|degraded` (idade do pending mais antigo > 5 min); **não** derruba o health. `/admin/sistema/jobs` (admin) mostra pendentes, em execução, falhos e última execução por nome.

## Critérios de aceite
- **AC-1** `jobQueueContract()` (enqueue, dedupe, retry, schedule, stop) verde.
- **AC-2** **Atomicidade:** `enqueue(tx, ...)` com rollback da transação não deixa job.
- **AC-3** 50 jobs e 3 workers concorrentes: cada job executa **exatamente uma vez**.
- **AC-4** Falha reagenda com backoff (relógio injetado) e, ao esgotar, fica `failed` e aciona `captureServerException` (spy).
- **AC-5** Job `running` cujo `locked_at` expirou volta a `pending` e é reexecutado; um job lento dentro do timeout não é reclamado.
- **AC-6** Dois ticks do agendador no mesmo slot geram **1** job; slot seguinte gera outro.
- **AC-7** `enqueue` com chave sensível (`email`, `token`) ou valor de e-mail é rejeitado.
- **AC-8** Payload que não passa no schema do nome é rejeitado no enqueue.
- **AC-9** `NODE_ENV=test` não inicia worker nem agendador.
- **AC-10** `SIGTERM` espera handlers em andamento (timeout) e não perde jobs.
- **AC-11** Health deep mostra `degraded` com pending envelhecido, sem 503.
- **AC-12** DDL com a role `app` continua falhando; o worker funciona só com DML.

## Checklist de segurança
- [ ] Sem DDL em runtime  - [ ] Payload sem PII/token  - [ ] Tela de jobs só admin  - [ ] `locked_by` sem dado pessoal
