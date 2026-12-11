<!-- docs/ops/security-headers.md -->
# Cabeçalhos de segurança e CSP — divisão Traefik × App (F1-06)

## Responsabilidade por camada

| Cabeçalho | Camada dona | Escopo / Observação |
|---|---|---|
| `Strict-Transport-Security` (HSTS) | **Traefik** | TLS termina no Traefik; o app não envia HSTS. |
| `X-Content-Type-Options: nosniff` | **App** (`next.config.ts` + `proxy.ts`) | Evitar duplicação no middleware do Traefik. |
| `Referrer-Policy: strict-origin-when-cross-origin` | **App** | Rotas `/acesso/[token]` e `/pagar/*` sobrescrevem para `no-referrer` (F3a-02 / F3b-02). |
| `Permissions-Policy` | **App** | `camera=(), microphone=(), geolocation=(), interest-cohort=()` |
| `X-Frame-Options: DENY` | **App** | Complementa `frame-ancestors 'none'`. |
| `Content-Security-Policy` / `Content-Security-Policy-Report-Only` | **App** | Controlado por `CSP_MODE=report-only\|enforce` (padrão `enforce`). |
| `Cache-Control: no-store` | **App** | Aplicado em `/api/auth/*` (`next.config.ts` e handlers). |

## Inventário de origens externas (auditado em `app/` e `next.config.ts`)

- `img-src`: `'self' data:` (QR codes de `QrPopover.tsx` e do Pix são gerados localmente como `data:image/svg+xml;base64,...`, sem origem externa).
- `font-src`: `'self'` (`next/font` auto-hospedado).
- `connect-src`: `'self'`.
- `frame-src`: `'none'`.
- `object-src`: `'none'`, `base-uri`: `'self'`, `form-action`: `'self'`, `frame-ancestors`: `'none'`.

## Rotas sensíveis vs. rotas públicas estáticas

- **Rotas dinâmicas sensíveis** (`/admin/**`, `/conta/**`, `/pagar/**`, `/pedido/**`, `/checkout/**`): `proxy.ts` gera um `nonce` aleatório de 128 bits por requisição, injeta `x-nonce` para o Next 16 anexar nos `<script>` de hidratação e envia `script-src 'self' 'nonce-<nonce>' 'strict-dynamic'` (sem `unsafe-inline` em `script-src` e sem `unsafe-eval`).
- **Rotas públicas estáticas/ISR** (landing `/`, vitrine): `next.config.ts` envia CSP base sem `unsafe-eval`. **Risco aceito documentado**: `script-src 'self' 'unsafe-inline'` nas páginas estáticas para compatibilidade com a hidratação estática do Next.js (sem trackers externos; JSON-LD é bloco de dados).

## Rollout em staging

1. Defina `CSP_MODE=report-only` no `.env` de staging por 1 semana e monitore violações.
2. Após zerar violações, altere para `CSP_MODE=enforce` (sem novo deploy de código; `enforce` é o padrão em produção).
3. Confira com `curl -sI https://<staging>/` e `curl -sI https://<staging>/admin/login` que nenhum cabeçalho sai duplicado entre Traefik e App.

## Configuração de borda (Traefik) e HSTS Preload (WS1)

- O template de referência da camada Traefik vive em `docker/traefik/dynamic.yml` (copiar para o diretório de configuração dinâmica do Traefik na VPS).
- **Sem duplicação de cabeçalhos**: o middleware `security-headers@file` no Traefik envia **exclusivamente** `Strict-Transport-Security` (`max-age=63072000; includeSubDomains`). Todos os demais cabeçalhos (`CSP`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `X-Frame-Options`, `Cache-Control`) pertencem ao App (`next.config.ts` e `proxy.ts`).
- **Decisão sobre HSTS Preload**: `stsPreload: false` na V1. Só habilitar preload após 90 dias de HTTPS estável em todos os subdomínios (`santaluziafarmacias.com.br`, `www`, `staging`, `status`, `glitchtip`, `mail`) com aprovação explícita do responsável.
- **Rate limiting na borda (defesa em profundidade)**: além do rate limit em PostgreSQL no App, `docker/traefik/dynamic.yml` define middlewares de borda para:
  - `/api/auth` (`rl-auth@file`: 20 req/min, burst 40)
  - `/admin/login` (`rl-admin-login@file`: 10 req/min, burst 20)
  - `/api/webhooks` (`rl-webhooks@file`: 60 req/min, burst 120)
