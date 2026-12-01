<!-- docs/specs/F0-02-ferramentas-de-qualidade.md -->

# F0-02 — Ferramentas de qualidade

Fase: 0 · Depende de: F0-01 · Tamanho: M · Protegido: não · ADRs: 001

## Objetivo

Um comando (`pnpm check`) valida tipos, lint, fronteiras de módulos e testes unitários; regras da AGENTS.md são impostas por lint.

## Escopo

- `tsconfig`: `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`. Confirmar o alias `@/*` existente.
- Scripts: `typecheck`, `lint`, `test`, `test:int`, `test:e2e`, `check`.
- Vitest com dois projects (unit, integration). Playwright (chromium, `webServer`, baseURL).
- Regras de lint: `eslint-plugin-boundaries` (ou dependency-cruiser) com as regras da AGENTS.md;
  proibir `process.env` fora de `lib/env.ts`; proibir `any`; proibir import de `schema.ts` de outro módulo;
  proibir `dangerouslySetInnerHTML` (exceção documentada para JSON-LD).
- Estrutura vazia `modules/`, `tests/{integration,e2e,lint}` e `lib/{money,result,time}.ts` com testes
  (`money`: soma, multiplicação, arredondamento, formatação BRL, rejeita float).
- `lefthook`: pre-commit (lint dos staged + gitleaks).

## Fora de escopo

Qualquer regra de negócio.

## Critérios de aceite

- **AC-1** `pnpm check` verde no repositório limpo.
- **AC-2** Fixtures em `tests/lint/` que violam cada regra são reprovadas pelo lint (teste automatizado de regra).
- **AC-3** `lib/money.ts` nunca aceita número não inteiro (teste de propriedade).
