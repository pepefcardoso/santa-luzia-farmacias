<!-- docs/design/phase-1-3-overview.md -->
# Fases 1 a 3 — visão geral

Documento de referência para todas as specs F1-xx, F2-xx, F3-xx. Em conflito: spec > ADR > este documento > AGENTS.md.
Estado de partida: Fase 0 concluída (CI, staging, backup, observabilidade, `audit_log` e `domain_event` append-only, roles `app`/`migrator`).

## Premissas adotadas (contestar antes da spec indicada)

| ID | Decisão | Vale a partir de |
|---|---|---|
| D-1 | Retirada **sem janela de horário** na 3a: a loja avisa "pronto" e o pedido fica reservado até `orders.pickupHoldHours`. Janela de horário só existe na entrega (3d). | F3a-01 |
| D-2 | Cliente convidado acompanha o pedido por **link seguro** (token com escopo `view`) e por e-mails. Conta é opcional. | F3a-02 |
| D-3 | **Preço único** por produto (não por unidade) na V1. Estoque é por unidade. | F2-02 |
| D-4 | **Carrinho no navegador** (localStorage). Não há tabela de carrinho. Toda cotação é refeita no servidor. | F3a-03 |
| D-5 | Tela mínima de clientes (gerente/admin) e processamento de pedidos LGPD entram na 3a. **Relatórios ficam fora da V1.** | F3a-07 |
| D-6 | **Dois realms de autenticação** (cliente e equipe), com tabelas, cookies e políticas separadas (ADR-009). | F1-03 |
| D-7 | Jobs usam **fila própria em Postgres** (`job` + `FOR UPDATE SKIP LOCKED`, sem pg-boss) e rodam **no processo do web** (`instrumentation.ts`), com flag `WORKER_ENABLED`. O container `worker` está na rede `internal`, sem saída para a internet (ADR-012). | F3-00 |
| D-8 | Texto de arrependimento/troca vem da farmácia/jurídico. **Bloqueia o piloto**, não o desenvolvimento. | F2-08 |
| D-9 | Provedor de pagamento do piloto = o primeiro homologado. Os dois adapters são construídos; o outro fica atrás de configuração. | F3b-03/04 |
| D-10 | Imagens em volume local (`/app/uploads`) servidas por rota própria `/media` (ADR-013). | F2-03 |
| D-11 | Catálogo vendável = categorias marcadas `sellable` por admin. Não há seed de categorias em produção. | F2-02 |

## Estado real do repositório (conferido no zip da Fase 0) e o que isso exige

1. **Schema Drizzle é um arquivo só** (`lib/db/schema.ts`; `drizzle.config.ts` aponta só para ele) e `lib/` **não pode** importar `modules/`. Solução (F1-00): `drizzle.config.ts` com `schema: ["./lib/db/schema.ts", "./modules/*/schema.ts"]` e regra de lint que permite `schema.ts` importar `schema.ts` de outro módulo (só para FKs, grafo sem ciclos abaixo). Tabelas de plataforma compartilhadas (`unit`, `rate_limit`) ficam em `lib/db/schema.ts`.
2. **`app/` só importa `commands|queries|dto` de módulos.** Logo: o handler do Better Auth, `getActor()` e as checagens de capacidade para a UI são reexportados por `commands.ts`/`queries.ts` do módulo `identity`.
3. **`proxy.ts` e `instrumentation.ts` estão fora do `boundaries/include`** (só `app`, `lib`, `modules`). Mantê-los mínimos e sem importar `modules/`.
4. **O container `worker` está na rede `internal` (`internal: true`)**: sem saída para a internet. Por isso D-7.
5. **Dockerfile**: o volume `/app/uploads` precisa existir com dono `nextjs:nodejs` (F2-03 altera o Dockerfile). Next standalone não serve arquivos novos de `public/` em runtime.
6. **Dependências hoje**: só `drizzle-orm`, `pg`, `pino`, `zod`, `next`, `react`. Cada spec que adiciona dependência declara qual, e o agente justifica no PR (AGENTS.md).
7. **`README.md` cita pnpm 12; o `packageManager` é `pnpm@10.28.2`.** Corrigir em F1-00.
8. **A landing não tem trackers** (nenhum gtag/pixel no código). Banner de consentimento só é necessário se algum tracker opcional for adicionado (F2-08).
9. **Reutilizar**: `lib/money.ts` (`Cents`), `lib/result.ts`, `lib/time.ts` (`Clock`, fuso), `lib/logger.ts` (redact), `lib/observability.ts`, `lib/env.ts` (`parseRequiredEnv` para validar env por feature).
10. **Dados das unidades** (nome, endereço, telefone, coordenadas, horários) já existem em `lib/data.ts` e no JSON-LD de `app/layout.tsx`. KM 60: seg–sáb 08–12 e 13:30–20; Morrotes: seg–sex 08–12 e 13:30–18:30, sáb 08–12. Servem de seed de referência (F2-01).

## Grafo de módulos (dependência de schema, sem ciclos)

```
lib/db/schema.ts  (audit_log, domain_event, unit, rate_limit)
 ├─ identity      (→ unit)
 ├─ settings      (→ unit)
 ├─ catalog       (—)
 │    ├─ inventory   (→ catalog, unit)
 │    └─ orders      (→ catalog, identity, unit)
 │         ├─ payments     (→ orders)
 │         └─ fulfillment  (→ orders, unit)
 ├─ notifications (→ identity)
 ├─ jobs          (fila; ver ADR-012)
 └─ privacy       (→ identity)   # pedidos de LGPD e consentimentos
```

Dependência de **comandos** (runtime): orders → inventory, payments, fulfillment, notifications; identity → notifications; qualquer módulo → `lib/db/audit`.

## Ordem de execução e paralelismo

```
Fase 1:  F1-00 → F1-01 → F1-02 → F1-03 → F1-04 → F1-05 → F1-06 → F1-07 → F1-08
Fase 2:  F2-01 → F2-02 → (F2-03 ∥ F2-04) → F2-05 → F2-06 → F2-07 → F2-08
Fase 3a: F3-00 → F3a-01 → F3a-02 → F3a-03 → F3a-04 → F3a-05 → F3a-06 → F3a-07 → (F3a-08 opcional) → piloto
Fase 3b: F3b-01 → F3b-02 → (F3b-03 ∥ F3b-04) → F3b-05 → piloto
Fase 3c: F3c-01 → (F3c-02 ∥ F3c-03)
Fase 3d: F3d-01 → F3d-02 → F3d-03 → F3d-04 → piloto
```
Paralelo (∥) = PRs independentes, sem tocar os mesmos arquivos. **Uma migration por PR**; PRs paralelos com migration são serializados no merge (o segundo regenera a migration após rebase).

## Glossário
- **Actor**: identidade autenticada (equipe ou cliente) usada por commands/queries.
- **Realm**: conjunto isolado de autenticação (cliente | equipe).
- **Unit**: loja física (KM 60, Morrotes). `unit.slug`: `km60`, `morrotes`.
- **Reserva**: bloqueio temporário de estoque (não altera `on_hand`).
- **Trilho fiscal**: `NOT_ENTERED → ENTERED → INVOICED`, preenchido à mão (ADR-002).
- **Link de acesso**: token de 256 bits, só o hash no banco, para ver/pagar um pedido (ADR-010).
