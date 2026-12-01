<!-- docs/specs/_TEMPLATE.md -->

# <ID> — <Título>

Fase: <n> · Depende de: <ids> · Tamanho: S|M|L · Protegido: sim|não · ADRs: <n>

## Objetivo

Uma frase: resultado observável.

## Escopo

- ...

## Fora de escopo

- ...

## Modelo de dados / contratos

Tabelas/colunas, DTOs Zod, rotas, eventos. "Nenhum" se não houver.

## Critérios de aceite

- **AC-1** Dado … Quando … Então …
- **AC-2** …
  (Cada AC mapeia para ≥1 teste nomeado com o ID.)

## Plano de testes

Unit · Integração (Postgres real) · E2E · Segurança (IDOR, permissão, rate limit) · Fixtures sintéticas.

## Checklist de segurança / LGPD

- [ ] Autorização em policy (negativo testado) - [ ] Zod nas bordas - [ ] Sem PII em logs/URLs
- [ ] Auditoria de ação sensível - [ ] Idempotência onde há efeito externo

## Rollout e rollback

Flag/configuração, migration (expand/contract), backup antes do deploy, como reverter.

## Configurações entregues (ADR-005)

Chaves novas, escopo, papel mínimo. "Nenhuma" se não houver.

## Ações humanas

Itens que o agente não pode fazer (DNS, segredos, contratos, revisão regulatória).

## Dúvidas abertas

(O agente preenche no PR; não inventar requisito.)
