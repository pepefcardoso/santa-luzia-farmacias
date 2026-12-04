<!-- docs/specs/F1-05-autorizacao.md -->
# F1-05 — Autorização: Actor, matriz, escopo de unidade, wrappers e IDOR
Fase: 1 · Depende de: F1-03, F1-04 · Tamanho: L · Protegido: sim (`identity`) · ADRs: 009

## Objetivo
Uma única fonte de decisão de acesso, testada célula a célula contra `docs/security/permissions.md`.

## Escopo
- `modules/identity/permissions.ts`: `Action` (um ID por linha da matriz, em inglês, ex.: `product.edit`, `stock.edit`, `order.confirm`), `ROW_LABEL_TO_ACTION` (rótulo do markdown → `Action`) e `MATRIX[Action][Role|'anon'|'customer'] = 'allow'|'unit'|'own'|'deny'`.
- `Actor` (união): `staff { id, role, unitIds, isAdmin }`, `customer { id }`, `anon`. (O ator por token de pedido entra na F3a-05.)
- `queries.ts`: `getStaffActor()`, `getCustomerActor()`, `authorize(actor, action, ctx?: { unitId?, ownerId? })` → `Result<void, Forbidden>`, `getCapabilities(actor)` (lista de ações para esconder menus; **não** é segurança).
- `commands.ts`: `withStaffAction(action, schema, handler)` e `withCustomerAction(schema, handler)`: obtém o Actor, valida com Zod, autoriza (incl. unidade), executa, captura exceções e devolve `Result` serializável (sem stack/PII), grava auditoria de ações marcadas como sensíveis.
- `withPublicAction(schema, handler, { rateLimit?: { key, limit, windowSeconds } })`: para actions anônimas. Valida Zod, aplica `consume` (quando configurado), normaliza erros e nunca expõe detalhe interno. As actions de login/cadastro/redefinição (cliente e equipe) são migradas para ele.
- Teste de fonte: **toda** função exportada de `app/**/actions.ts` é criada por `withStaffAction`, `withCustomerAction` ou `withPublicAction`.
- **Teste de paridade** `permissions.test.ts`: lê `docs/security/permissions.md` (via `fs`), monta a matriz e compara com `MATRIX`; falha se houver linha sem ação, ação sem linha ou célula divergente. Também testa: ação desconhecida = negada; `unit` exige `unitId` pertencente ao ator; `admin` vale para qualquer unidade.
- Harness de **IDOR** (`tests/integration/idor.ts`): `expectForbidden(run, actors)` para cenários "cliente A × recurso de B" e "staff unidade X × unidade Y". Documentar uso em `docs/design/code-patterns.md`.
- Regra de lint: arquivos em `app/**/actions.ts` não podem importar `better-auth` nem ler cookies de sessão (usar apenas wrappers).

## Fora de escopo
Policies de domínio específicas (cada módulo escreve as suas nas respectivas fases usando `authorize`).

## Critérios de aceite
- **AC-1** Teste de paridade verde e **falha** ao alterar uma célula do markdown (teste com cópia modificada).
- **AC-2** Atendente da unidade A é negado em ação `U` com `unitId` da unidade B; permitido na A.
- **AC-3** `withStaffAction` sem sessão → `Forbidden`/não autenticado; com `needs_2fa_enrollment` → negado.
- **AC-4** Erro lançado dentro do handler vira `err` sem stack e sem mensagem original ao cliente.
- **AC-5** `getCapabilities` para cada papel bate com a matriz.
- **AC-6** Ação sensível gera `audit_log` com `unit_id` quando aplicável.
- **AC-7** O teste de fonte reprova uma action exportada "crua" (fixture).
- **AC-8** A action de ativação do 2FA ignora qualquer `staffId` do formulário e usa o da sessão (teste: enviar o id de outro usuário não altera o 2FA dele).
- **AC-9** `withPublicAction` com `consume` lançando erro → resposta de negação genérica e o handler **não** executa.
- **AC-10** A linha "Flags" gera duas ações; gerente não altera `store.enabled` e altera `checkout.enabled` só da própria unidade.

## Checklist de segurança
- [ ] Deny-by-default  - [ ] Sem leitura de sessão fora dos wrappers (lint)  - [ ] Respostas sem detalhe interno
