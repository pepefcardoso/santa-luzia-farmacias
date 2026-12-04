<!-- docs/specs/F1-00-ajustes-de-fundacao.md -->
# F1-00 — Ajustes de fundação para as Fases 1–3
Fase: 1 · Depende de: Fase 0 · Tamanho: M · Protegido: sim (AGENTS.md, ADRs, eslint, drizzle) · ADRs: 009–013 · **Revisão humana obrigatória**

## Objetivo
Adotar os documentos das Fases 1–3 e remover os dois bloqueios técnicos do repositório: schema Drizzle em arquivo único e ausência de regra para FKs entre módulos.

## Escopo
1. **Adotar documentos** deste pacote: `docs/design/*`, `docs/adr/009–013` + `README`, `docs/security/permissions.md`, `docs/ROADMAP.md`, `docs/specs/*`.
2. **AGENTS.md** (patch abaixo).
3. **`drizzle.config.ts`**: `schema: ["./lib/db/schema.ts", "./modules/*/schema.ts"]`. Conferir que `pnpm db:generate` não gera migration e que `pnpm db:check` passa.
4. **ESLint** (`eslint.config.mjs`): política nova em `boundaries/dependencies` permitindo que arquivos `schema.ts` de módulo importem `schema.ts` de outro módulo (e de `lib/db/schema`). Nenhum outro arquivo ganha esse direito. Incluir regra de **encapsulamento de bibliotecas** (`no-restricted-imports`) em formato tabela no próprio arquivo, vazia hoje; cada spec acrescenta sua linha (ex.: `better-auth` → `modules/identity/**`).
5. **Testes de lint** (`tests/lint/architecture-rules.test.ts`): `schema.ts` → `schema.ts` de outro módulo = permitido; `commands.ts` → `schema.ts` de outro módulo = proibido (já existe); import de biblioteca encapsulada fora do módulo = proibido (com fixture).
6. **Teste de grafo** `tests/lint/schema-graph.test.ts`: lê `modules/*/schema.ts`, extrai imports de outros módulos e falha se houver **ciclo** (passa com zero módulos).
7. `README.md`: corrigir a versão do pnpm (`packageManager` é a fonte), listar `docs/design/`. `.github/CODEOWNERS` com os novos caminhos protegidos.
8. `.env.example`: criar seções comentadas por feature (auth, e-mail, mídia, jobs, pagamentos, entrega) **sem valores reais**, marcando o que é segredo.

## Fora de escopo
Qualquer tabela, rota ou dependência de runtime.

## Patch do AGENTS.md (aplicar literalmente)
- **Stack:** acrescentar "Dois realms de autenticação (ADR-009)".
- **Domínios:** `identity, catalog, inventory, orders, payments, fulfillment, settings, audit, notifications, jobs, privacy`.
- **Regras de dependência:** acrescentar "`schema.ts` pode importar `schema.ts` de outro módulo **somente** para FKs; o grafo é acíclico (`docs/design/phase-1-3-overview.md`). Bibliotecas de infraestrutura só podem ser importadas pelo módulo dono (tabela no `eslint.config.mjs`)."
- **Invariante 3 →** "Mutações de UI via Server Actions. Route Handlers só em: `api/health`, `api/webhooks/*`, `api/integration/v1/*`, `api/auth/*`, `acesso/[token]`, `media/*`."
- **Novas invariantes:**
  13. Token de acesso/cookie de pedido em claro nunca é persistido nem logado (ADR-010).
  14. Server Action de equipe usa `withStaffAction`; de cliente, `withCustomerAction`. Nenhuma action lê sessão por conta própria.
  15. Dado por unidade é sempre filtrado por `unitId` autorizado (`authorize(actor, action, { unitId })`).
  16. Migration cria as tabelas **e** os grants da role `app`; tabelas append-only recebem `REVOKE` + trigger.
- **Caminhos protegidos (acrescentar):** `eslint.config.mjs`, `drizzle.config.ts`, `next.config.ts`, `proxy.ts`, `instrumentation.ts`, `lib/crypto.ts`, `lib/rate-limit.ts`, `modules/orders/state-machine.ts`, `modules/inventory/ledger.ts`.
- **Proibido (acrescentar):** "criar mocks de `getDb()` em testes de módulo; usar banco real", "ler `process.env` ou cookies de sessão fora dos pontos oficiais".

## Critérios de aceite
- **AC-1** `pnpm check`, `pnpm db:check` e `pnpm db:generate` (sem diff) verdes.
- **AC-2** Teste de lint: schema→schema permitido; commands→schema de outro módulo, proibido.
- **AC-3** Teste de ciclo: falha com fixture cíclica, passa sem ciclo.
- **AC-4** Importar uma biblioteca encapsulada fora do módulo dono é erro de lint (fixture).
- **AC-5** `.env.example` não contém segredos reais (gitleaks verde).

## Ações humanas
Revisar e aplicar o patch do AGENTS.md; atualizar a lista do CODEOWNERS (`@OWNER` real).
