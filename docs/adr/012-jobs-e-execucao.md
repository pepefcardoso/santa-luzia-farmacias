<!-- docs/adr/012-jobs-e-execucao.md -->
# ADR-012 — Jobs: fila própria em Postgres, execução no processo do web
Status: Aceito · 2026-12-02 · Estende ADR-001 (substitui a versão anterior, que previa pg-boss)

## Contexto
O compose coloca `worker` na rede `internal` (sem saída para a internet) e a role `app` não tem DDL. O pg-boss exige `CREATE` para o schema e usa DDL (tabelas de partição) ao criar filas. Um job enfileirado por outra conexão também não participa da transação do pedido.

## Decisão
- Tabela `job` + interface `JobQueue` em `modules/jobs`, com `FOR UPDATE SKIP LOCKED`, retry com backoff, expiração de bloqueio e agendamento por "slot" determinístico (`dedupe_key = nome@inicio-do-slot`). **Sem dependência externa, sem DDL em runtime.**
- `enqueue(exec, ...)` aceita o `tx` do chamador: pedido e job comitam juntos ou nenhum dos dois.
- Handlers rodam no processo do web, iniciados em `instrumentation.ts` (`WORKER_ENABLED`, padrão ligado). O container `worker` segue em `profiles`, desligado.
- Payload validado por Zod por nome de job e barrado por `assertNoSensitiveKeys` (sem PII nem token).

## Consequências
+ Atomicidade com os dados do domínio; nada novo para operar; testável com relógio injetado.
− Manutenção própria do código da fila; 1 réplica (sem escala horizontal sem revisar o scheduler). Se a necessidade crescer, a interface permite trocar por pg-boss (via CLI no deploy) sem mudar os chamadores.
