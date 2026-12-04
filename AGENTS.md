<!-- AGENTS.md -->

# AGENTS.md — Santa Luzia Farmácias

Regras para agentes de IA. Leia inteiro antes de qualquer tarefa.
Precedência em conflito: spec da tarefa > ADRs (`docs/adr`) > este arquivo > convenções do framework.

## Projeto

Site institucional + loja online (retirada/entrega só em Tubarão-SC) de 2 unidades.
V1 vende **apenas** perfumaria, cosméticos, higiene e fraldas. **Medicamentos nunca entram** (ADR-006).
O app é o sistema de registro (ADR-002). O Trier (PDV/NF) é operado manualmente pelas atendentes.

## Stack

Next 16 (App Router; `proxy.ts` substitui `middleware.ts`), React 19, TypeScript strict, Tailwind 4, pnpm,
PostgreSQL 17, Drizzle, Better Auth, Zod, pg-boss, Vitest, Playwright. Sem Redis.
Dois realms de autenticação (ADR-009).
Deploy: Docker + Traefik em VPS própria (8 GB).
APIs do Next mudam entre versões (ex.: `params` assíncrono). Confira a doc da versão instalada, não a memória.

## Idioma e formatos

- Código, identificadores, commits e logs: inglês. UI, e-mails e docs: PT-BR.
- Banco em `timestamptz` (UTC). Exibição em `America/Sao_Paulo`, locale `pt-BR`.
- Dinheiro: inteiro em centavos (`lib/money.ts`). Nunca `number` decimal/float para valores.

## Comandos (criados na spec F0-02)

```bash
pnpm dev            # servidor local
pnpm check          # typecheck + lint + boundaries + unit  (OBRIGATÓRIO antes de abrir PR)
pnpm test:int       # integração (Postgres real)
pnpm test:e2e       # Playwright
pnpm db:generate    # gera migration SQL a partir do schema
pnpm db:migrate     # aplica migrations
```

## Estrutura

```
app/(site)|(loja)|(conta)|(admin)   rotas finas, sem regra de negócio
app/api/{health,webhooks/<provider>,integration/v1}
modules/<domínio>/{schema,queries,commands,policies,dto,events}.ts + *.test.ts
modules/integrations/<provider>/    ÚNICO lugar que conhece DTOs externos (Trier, gateways)
lib/                                env, db, logger, money, result, time (não importa de modules/)
docs/  drizzle/  tests/{integration,e2e,lint}
```

Domínios: identity, catalog, inventory, orders, payments, fulfillment, settings, audit, notifications, jobs, privacy.

## Regras de dependência (impostas por lint)

- `app/` importa de `modules/*` apenas `commands`, `queries`, `dto`.
- Módulo importa de outro módulo apenas `commands`/`queries`/`dto`/`events` exportados. `schema.ts` é privado.
- `schema.ts` pode importar `schema.ts` de outro módulo **somente** para FKs; o grafo é acíclico (`docs/design/phase-1-3-overview.md`). Bibliotecas de infraestrutura só podem ser importadas pelo módulo dono (tabela no `eslint.config.mjs`).
- Tipos/DTOs de Trier, PagBank e Cielo não saem de `modules/integrations/**` e `modules/payments/providers/**`.
- `process.env` só em `lib/env.ts`. Tudo que toca banco/segredo importa `server-only`.

## Invariantes (violar = rejeição do PR)

1. Autorização em `policies.ts`, checada em **todo** command/query. `proxy.ts` só redireciona; não é fronteira de segurança.
2. Toda entrada externa (form, action, webhook, query string, CSV) passa por Zod.
3. Mutações de UI via Server Actions. Route Handlers só em: `api/health`, `api/webhooks/*`, `api/integration/v1/*`, `api/auth/*`, `acesso/[token]`, `media/*`.
4. Escrita de estoque **somente** por `applyStock()` (ADR-008). Leitura/escrita de configuração **somente** por `getSetting()`/`setSetting()` (ADR-005).
5. Estado de pedido e de pagamento só muda por funções da máquina de estados; transição inválida lança erro.
6. Comandos que criam cobrança, pedido ou enviam algo externo são idempotentes (chave de idempotência ou unique).
7. Webhook de pagamento é gatilho: confirmar com `getPayment` antes de marcar `PAID`. Evento duplicado é no-op.
8. Preço do item é copiado para `order_item` no momento do pedido. Nunca recalcular pedido antigo com preço atual.
9. Migration aplicada nunca é editada. Mudança destrutiva segue expand/contract. Máx. 1 migration por PR.
10. Cartão nunca toca o servidor (somente token do provedor). Nenhum PAN/CVV em log, banco ou fixture.
11. Medicamentos: só categorias da allowlist são publicáveis. Itens suspeitos vão para quarentena (ADR-006).
12. Nada de PII em logs (`pino` com redact), em analytics/pixels, em URLs ou em mensagens de erro ao cliente.
13. Token de acesso/cookie de pedido em claro nunca é persistido nem logado (ADR-010).
14. Server Action de equipe usa `withStaffAction`; de cliente, `withCustomerAction`. Nenhuma action lê sessão por conta própria.
15. Dado por unidade é sempre filtrado por `unitId` autorizado (`authorize(actor, action, { unitId })`).
16. Migration cria as tabelas **e** os grants da role `app`; tabelas append-only recebem `REVOKE` + trigger.

## Protocolo do agente

1. Leia a spec e os ADRs citados. Escreva no PR um plano de 3–6 linhas antes de codar.
2. Implemente **somente** o escopo da spec. Não refatore fora do escopo. Não adicione requisito.
3. Domínio primeiro com testes; cada critério de aceite mapeia para ≥1 teste (nomeie o teste com o ID do critério).
4. Rode `pnpm check`; rode também `test:int`/`test:e2e` quando a spec exigir.
5. Preencha o template de PR. Se algo estiver ambíguo ou faltar dado: **pare**, descreva em "Dúvidas" no PR e não invente.
6. PR ≤ ~400 linhas de diff, uma spec por PR, branch `feat/<id>-<slug>`, commits convencionais (`feat:`, `fix:`, `chore:`).
7. Nunca faça push na `main`. Nunca desative regra de lint/teste para passar. Nunca use `any` nem `@ts-ignore` sem comentário justificado.

## Caminhos protegidos (revisão humana obrigatória; rotule o PR `needs-human`)

`modules/identity/**`, `modules/payments/**`, `drizzle/**`, `lib/db/**`, `.github/**`, `Dockerfile`, `compose*.y*ml`, `docker/**`, `scripts/**`, `AGENTS.md`, `docs/adr/**`, `docs/security/**`, `.env*`, `eslint.config.mjs`, `drizzle.config.ts`, `next.config.ts`, `proxy.ts`, `instrumentation.ts`, `lib/crypto.ts`, `lib/rate-limit.ts`, `modules/orders/state-machine.ts`, `modules/inventory/ledger.ts`.

## Proibido

- Dados reais, segredos ou acesso a produção. Fixtures só sintéticas.
- Commitar `docs/integrations/trier/vendor/` (PDFs da Trier) ou qualquer token.
- Adicionar dependência sem justificar no PR (necessidade, alternativa nativa, tamanho, licença, manutenção). Versão fixa exata **publicada há pelo menos 14 dias** (conferir com `npm view <pkg> time`). Não adicionar `@types/*` sem confirmar que o pacote não traz tipos próprios.
- `dangerouslySetInnerHTML` com conteúdo que não seja constante do código (JSON-LD com nonce é a exceção).
- Mock de banco em teste de integração. Teste com relógio real: congele o tempo.
- Criar mocks de `getDb()` em testes de módulo; usar banco real.
- Ler `process.env` ou cookies de sessão fora dos pontos oficiais.

## Segurança e LGPD (resumo)

- Staff: convite, 2FA TOTP obrigatório, sem login social. Cliente: e-mail verificado; checkout como convidado permitido.
- Respostas de login/reset sem enumeração de conta. Rate limit em login, checkout, link de pagamento.
- Coletar o mínimo: sem CPF por padrão (opcional no pedido, cifrado, apagado após N dias). Sem upload de receita.
- Todo acesso/alteração sensível grava `audit_log`. Teste de IDOR em toda rota com ID.

## Definition of Done

- [ ] Critérios de aceite cobertos por testes verdes localmente e na CI
- [ ] `pnpm check` verde, sem warnings novos
- [ ] Sem violação de invariantes ou de caminhos protegidos sem rótulo
- [ ] Docs/ADR/spec atualizados quando o comportamento mudou
- [ ] Migration reversível por restore (backup antes do deploy) e revisada
- [ ] Checklist de segurança da spec preenchido
