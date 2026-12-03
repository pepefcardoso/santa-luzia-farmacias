<!-- docs/specs/F1-01-base-de-dados-e-auditoria.md -->
# F1-01 — Base de dados: transações, auditoria, unidades e harness
Fase: 1 · Depende de: F1-00 · Tamanho: M · Protegido: sim (`lib/db`, `drizzle`) · ADRs: 002, 005

## Objetivo
Camada comum que todos os módulos usam: executor transacional tipado, escrita de auditoria/eventos, tabela `unit` e helpers de teste de integração.

## Escopo
- `lib/db/types.ts`: `DbExecutor` (`AppDatabase` ou o `tx` do `db.transaction`). `lib/db/transaction.ts`: `withTransaction(fn, { db? })`.
- `lib/db/audit.ts`: `recordAudit(exec, { actor, action, entityType, entityId, unitId?, payload })` e `emitDomainEvent(exec, { type, aggregateType, aggregateId, payload })`. Ambos exigem `DbExecutor` (para participar da transação do chamador). **Rejeita payload com chave sensível** (reusar o padrão de `lib/observability.ts`: email, phone, cpf, password, token, address, cep…).
- **Migration** (uma): `audit_log.unit_id uuid null` (+ índice `(unit_id, created_at)`); tabela `unit` em `lib/db/schema.ts` com `INSERT ... ON CONFLICT DO NOTHING` de `km60` ("Unidade KM 60", "KM 60") e `morrotes` ("Unidade Morrotes", "Morrotes"); grants à role `app` (SELECT em `unit`; INSERT em `audit_log` mantém-se).
- Padrão de **injeção de dependências** em commands/queries: último parâmetro opcional `deps?: { db?: DbExecutor; clock?: Clock }` (usa `getDb()` e `systemClock` por padrão). Documentar em `docs/design/code-patterns.md` (curto).
- Harness de integração (`tests/integration/helpers.ts`): `resetDatabase(ctx)` (TRUNCATE via role `migrator` de todas as tabelas públicas exceto `unit` e controle do Drizzle), fábricas sintéticas (`makeUnit`, depois por módulo), relógio fixo.

## Fora de escopo
Tabelas de domínio; viewer de auditoria (F1-07).

## Critérios de aceite
- **AC-1** `recordAudit` dentro de `withTransaction` é revertido junto com a transação quando ela falha (teste de integração).
- **AC-2** `recordAudit` com `payload: { email: "x" }` lança erro e não grava.
- **AC-3** Role `app` ainda não consegue UPDATE/DELETE em `audit_log`/`domain_event` (teste existente continua verde) e INSERT com `unit_id` funciona.
- **AC-4** `unit` contém exatamente `km60` e `morrotes` após `migrate`; rodar a migration duas vezes não duplica.
- **AC-5** `resetDatabase` limpa tabelas de teste mas preserva `unit`.

## Checklist de segurança / LGPD
- [ ] Sem PII em `audit_log.payload` (AC-2)  - [ ] Grants mínimos  - [ ] Migration única

## Rollout e rollback
Backup antes do deploy (script já existente). Migration só adiciona (expand).
