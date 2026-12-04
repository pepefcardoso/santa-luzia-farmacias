<!-- docs/specs/F1-03-realm-do-cliente.md -->
# F1-03 — Realm do cliente (cadastro, login, verificação, redefinição)
Fase: 1 · Depende de: F1-02 · Tamanho: L · Protegido: sim (`modules/identity`, `proxy.ts`, CI) · ADRs: 009, 010

## Objetivo
Cliente cria conta com e-mail verificado, entra, sai e redefine a senha, sem vazar quais e-mails existem.

## Escopo
- Dependência: `better-auth` (versão fixa; checar compatibilidade com Next 16.3, Drizzle 0.45 e Zod 4 e registrar no PR). Lint: só em `modules/identity/**`.
- `modules/identity`: instância `customerAuth` (adapter Drizzle, `emailAndPassword` com verificação obrigatória, senha ≥ 10, cookie `__Secure-slc`/`slc`, sessão 14 dias, `basePath` `/api/auth/customer`). `schema.ts` com `customer_user` (+ `phone`, `anonymized_at`), `customer_session`, `customer_account`, `customer_verification`. Migration única com grants.
- Handler `app/api/auth/customer/[...all]/route.ts` via reexport em `modules/identity/commands.ts` (regra de boundaries).
- O handler `/api/auth/customer/[...all]` só expõe uma **allowlist** de caminhos (sessão, sair, verificar e-mail). Cadastro e redefinição passam **somente** pelas Server Actions.
- Páginas em `app/(conta)/conta/`: `entrar`, `cadastrar`, `esqueci-senha`, `redefinir-senha`, `verificar-email`; `app/(conta)/conta/page.tsx` mostra "Olá, <nome>" e botão sair (conteúdo real na F1-08). Mensagens PT-BR, formulários acessíveis, erros por campo.
- Server Actions finas chamam `commands` do identity (Zod nas bordas). **Respostas normalizadas**: cadastrar e redefinir devolvem a mesma mensagem genérica existindo ou não a conta.
- `proxy.ts` (novo, mínimo): redireciona `/conta/**` sem cookie para `/conta/entrar?next=<caminho>`, **exceto** as rotas públicas de autenticação. `next` aceita só caminho relativo iniciado em `/` e sem `//`. Constantes de cookie em `lib/auth-constants.ts` (lib não importa módulos).
- `.env.example`: `AUTH_CUSTOMER_SECRET` (≥ 32 caracteres, segredo).
- **CI**: job `e2e` ganha Postgres (com migrations) e Mailpit; `instrumentation`/env de teste definidos.

## Fora de escopo
Login social, 2FA do cliente, perfil/endereços (F1-08), autorização fina (F1-05), rate limit próprio (F1-06; usar o padrão da biblioteca até lá).

## Critérios de aceite
- **AC-1** E2E: cadastrar → e-mail no Mailpit → verificar → entrar → sair.
- **AC-2** Entrar sem verificar o e-mail é recusado com mensagem genérica de verificação pendente.
- **AC-3** Cadastrar com e-mail existente e com e-mail novo produz **a mesma resposta** (status e corpo) — teste de integração.
- **AC-3b** Chamar diretamente `/api/auth/customer/sign-up/email` e `/forget-password` (se não bloqueados) não distingue e-mail existente de novo; os caminhos fora da allowlist respondem 404.
- **AC-4** Redefinir senha: resposta idêntica para e-mail existente/inexistente; token usado uma vez; sessões antigas são revogadas após a troca.
- **AC-5** `/conta` sem sessão redireciona para `entrar?next=%2Fconta`; `next=https://evil.com` e `next=//evil.com` são descartados (teste).
- **AC-6** Cookie de sessão: `HttpOnly`, `SameSite=Lax`, `Secure` em produção, nome com prefixo (teste de e2e/integração em modo produção simulado).
- **AC-7** Nenhuma senha, token ou e-mail aparece em log (captura do logger).
- **AC-8** `pnpm lint` falha se `better-auth` for importado fora de `modules/identity` (fixture).

## Checklist de segurança / LGPD
- [ ] Anti-enumeração (AC-3/4)  - [ ] Cookies seguros  - [ ] Zod nas actions  - [ ] Sem PII em logs  - [ ] Auditoria de login/logout/reset (sem e-mail em claro: `actor_id`)

## Rollout e rollback
Rotas novas, sem link na landing. Migration só adiciona.

## Ações humanas
Gerar `AUTH_CUSTOMER_SECRET` por ambiente e colocá-lo nos `.env`.
