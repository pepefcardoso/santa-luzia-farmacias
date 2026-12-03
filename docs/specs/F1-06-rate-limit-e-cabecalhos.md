<!-- docs/specs/F1-06-rate-limit-e-cabecalhos.md -->
# F1-06 — Rate limit, IP do cliente e cabeçalhos de segurança
Fase: 1 · Depende de: F1-05 · Tamanho: M · Protegido: sim (`proxy.ts`, `next.config.ts`, `lib/rate-limit.ts`) · ADRs: 009, 010

## Objetivo
Limitar abuso em autenticação e formulários públicos e endurecer cabeçalhos/CSP sem quebrar a landing.

## Escopo
- `lib/client-ip.ts` + `docs/ops/client-ip.md` (como obter o IP real atrás do Traefik; **validar em staging** com `X-Forwarded-For` forjado).
- **Aplicar `consume` nas Server Actions** do cliente (entrar 5/min por IP+e-mail, cadastrar 3/min por IP, redefinir/verificar 3/h por e-mail) e da equipe (somando o IP ao bloqueio por e-mail). O limitador da biblioteca não cobre `auth.api`.
- Nas rotas HTTP que sobram no handler, configurar o Better Auth com `trustedProxies` ou `ipAddressHeaders` conforme o Traefik: por padrão ele lê o `X-Forwarded-For`, que o cliente pode enviar sozinho.
- Cabeçalhos: base em `next.config.ts` (`nosniff`, `frame-ancestors 'none'`, `Referrer-Policy`, `Permissions-Policy`); **CSP com nonce** em `proxy.ts` para `/admin`, `/conta`, `/pagar`, `/pedido`, `/checkout`. Rotas públicas estáticas mantêm CSP base. Documentar em `docs/ops/security-headers.md` **qual camada (Traefik ou app) define cada cabeçalho** para evitar duplicidade.
- Padrão de resposta 429 com `Retry-After`; mensagem PT-BR genérica.

## Fora de escopo
Rate limit de checkout/links de acesso (nas specs de cada fluxo, usando `consume`).

## Critérios de aceite
- **AC-1** `lib/client-ip.ts` ignora `X-Forwarded-For` forjado fora da cadeia confiável do Traefik.
- **AC-2** 6ª tentativa na Server Action de login do cliente no minuto → 429; após a janela, volta a permitir.
- **AC-3** E2E: páginas de `/admin/login` e `/conta/entrar` carregam sem violações de CSP (listener `securitypolicyviolation` vazio) e o HTML traz `nonce`.
- **AC-4** Landing continua idêntica ao baseline visual e funcional (Playwright) com os novos cabeçalhos.
- **AC-5** Resposta de `/api/auth/*` com `Cache-Control: no-store`.
- **AC-6** Teste de cabeçalhos: `nosniff`, `frame-ancestors`, `Referrer-Policy` presentes em rotas públicas e sensíveis.

## Checklist de segurança
- [ ] IP forjado não burla limite  - [ ] CSP sem `unsafe-eval`  - [ ] `unsafe-inline` nas rotas estáticas registrado como risco aceito (ou resolvido)

## Rollout e rollback
CSP primeiro em **Report-Only** em staging por uma semana (se possível), depois enforce. Rollback: reverter o header no `proxy.ts`.
