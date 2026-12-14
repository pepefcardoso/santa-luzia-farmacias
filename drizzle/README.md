<!-- drizzle/README.md -->
# Migrations Drizzle

- Todas as migrations são **forward-only** (invariante 9 do `AGENTS.md`): nunca edite uma migration já aplicada.
- Valide integridade com `pnpm db:check` (executado também na CI).

## Nota sobre a ausência de `drizzle/meta/0016_snapshot.json`

A migration `0016_f3a_06_order_access_token_delete_grant.sql` é uma migration SQL customizada (`drizzle-kit generate --custom`) que aplica apenas `GRANT DELETE ON TABLE "order_access_token" TO app` sem alterar o esquema relacional Drizzle. Por design do `drizzle-kit`, migrations customizadas não geram arquivo `*_snapshot.json`; por isso `0017_snapshot.json` encadeia seu `prevId` diretamente ao `id` de `0015_snapshot.json` e `pnpm db:check` valida o histórico sem erros.
