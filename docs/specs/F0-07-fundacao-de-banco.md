<!-- docs/specs/F0-07-fundacao-de-banco.md -->

# F0-07 — Fundação de banco

Fase: 0 · Depende de: F0-04, F0-06 · Tamanho: L · Protegido: sim (drizzle, lib/db) · ADRs: 001, 002

## Objetivo

Drizzle configurado, duas roles de banco, tabelas de auditoria/eventos append-only e harness de teste de integração.

## Escopo

- `lib/db/client.ts` (server-only, pool máx. 10, timeout), `lib/db/schema.ts` (barrel), `drizzle.config.ts`, pasta `drizzle/` com SQL versionado.
- Roles: `app` (DML) e `migrator` (DDL); script de init SQL em `docker/db/init/`. A aplicação em runtime usa só `app`.
- Migration 0001: `audit_log` e `domain_event` (PK uuid, `created_at timestamptz`, payload `jsonb`) **append-only**:
  `REVOKE UPDATE, DELETE, TRUNCATE` da role `app` + trigger que bloqueia UPDATE/DELETE.
- `/api/health?deep=1` consulta `select 1` com timeout curto.
- `tests/integration/setup.ts`: Postgres de serviço na CI e Testcontainers local; isolamento por transação/schema; `pnpm test:int`.
- Seed sintético (`scripts/seed.ts`), recusa rodar com `NODE_ENV=production`.
- CI: `drizzle-kit check` para detectar drift.

## Fora de escopo

Tabelas de domínio (produto, pedido).

## Critérios de aceite

- **AC-1** Migrations aplicam do zero e `drizzle-kit check` não aponta drift.
- **AC-2** Com a role `app`, UPDATE/DELETE em `audit_log` e `domain_event` falha com permissão negada (teste).
- **AC-3** A aplicação não consegue DDL com a role `app` (teste).
- **AC-4** `/api/health?deep=1` retorna 503 quando o banco está indisponível.
- **AC-5** Seed recusa rodar em produção.

## Rollout e rollback

Backup antes do deploy; migration inicial só adiciona objetos (reversão = restore ou drop manual documentado).
