<!-- docs/specs/F0-04-env-logger-health.md -->

# F0-04 — Env validado, logger e health

Fase: 0 · Depende de: F0-02 · Tamanho: S · Protegido: não · ADRs: 001

## Objetivo

Aplicação falha cedo com env inválido, loga sem PII e expõe health.

## Escopo

- `lib/env.ts` (Zod, `server-only`): separa env de servidor e público; erro lista **nomes** das variáveis inválidas, nunca os valores. `.env.example` completo e comentado.
- `lib/logger.ts` (pino, JSON em produção) com `redact` para `email`, `phone`, `cpf`, `password`, `authorization`, `cookie`, `token`, `*.address*`.
- `app/api/health/route.ts`: `GET` → `{ status: "ok", version, commit }`, `Cache-Control: no-store`. Preparado para `?deep=1` (DB na F0-07).
- Atualizar healthcheck do compose para `/api/health` (leve).

## Fora de escopo

Conexão com banco.

## Critérios de aceite

- **AC-1** Sem variável obrigatória, o processo encerra com mensagem legível sem expor valores.
- **AC-2** Logger redige todos os campos listados (teste com objeto sintético).
- **AC-3** Health retorna 200 e não vaza dados internos.
