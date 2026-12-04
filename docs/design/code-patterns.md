<!-- docs/design/code-patterns.md -->
# Padrões de código (Fases 1–3)

Guia curto dos padrões comuns usados por todos os módulos de domínio.

## Injeção de dependências em commands e queries

Todo command ou query que acessa banco ou relógio recebe como **último parâmetro opcional** `deps?: CommandDeps` (de `@/lib/db/types`):

```ts
import { getDb } from "@/lib/db/client";
import type { CommandDeps } from "@/lib/db/types";
import { systemClock } from "@/lib/time";

export async function exampleCommand(
  actor: Actor,
  input: ExampleInput,
  deps?: CommandDeps,
) {
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  // ...
}
```

- Em produção, `deps` é omitido e usa `getDb()` e `systemClock`.
- Em transações compostas, passe `{ db: tx, clock }` para o command participar da mesma transação.
- Em testes de integração, passe `{ db: ctx.appDb, clock: createFixedClock("2026-12-01T12:00:00.000Z") }`. Nunca faça mock de `getDb()`.

## Transações, auditoria e eventos

- Use `withTransaction(async (tx) => { ... }, { db })` de `@/lib/db/transaction` para operações atômicas.
- `recordAudit(tx, { actor, action, entityType, entityId, unitId, payload })` e `emitDomainEvent(tx, { type, aggregateType, aggregateId, payload })` de `@/lib/db/audit` exigem `DbExecutor` para rodar dentro da mesma transação.
- Ambos rejeitam chaves sensíveis no `payload` (`email`, `phone`, `cpf`, `password`, `token`, `secret`, `address`, `cep`, etc.), inclusive em objetos aninhados.

## Harness de testes de integração

- `setupIntegrationDb()` (`tests/integration/setup.ts`) garante a role `app` e aplica as migrations.
- `resetDatabase(ctx)` (`tests/integration/helpers.ts`) faz `TRUNCATE ... RESTART IDENTITY CASCADE` via role `migrator` em todas as tabelas de `public`, preservando `unit` e o histórico do Drizzle.
- Fábricas sintéticas (`makeUnit`, `getSeededUnit` e fábricas futuras por módulo) vivem em `tests/integration/helpers.ts`.
- **Harness de IDOR** (`tests/integration/idor.ts`): use `expectForbidden(run, actors)` em toda rota/command com ID para verificar que cliente A não acessa recurso de cliente B e que staff da unidade X não acessa recurso da unidade Y.

## Wrappers de Server Actions (F1-05)

Toda função exportada de `app/**/actions.ts` deve ser criada por:
- `withStaffAction(action, schema, handler, options?)` — autentica equipe (rejeita sem 2FA), valida Zod, autoriza (incl. `unitId`) e audita ações sensíveis.
- `withCustomerAction(schema, handler)` — autentica cliente e valida Zod.
- `withPublicAction(schema, handler, { rateLimit? })` — valida Zod, aplica `consume` opcional e normaliza erros sem expor detalhes internos.
