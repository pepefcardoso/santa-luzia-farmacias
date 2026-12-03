<!-- docs/specs/F1-09-imagem-de-ferramentas.md -->
# F1-09 — Imagem de ferramentas (migrations e scripts em produção)
Fase: 1 · Depende de: F1-04 · Tamanho: M · Protegido: sim (Dockerfile, compose, scripts, .github) · ADRs: 001

## Objetivo
Rodar migrations e scripts administrativos em produção com a credencial `migrator` **fora** do container web.

## Escopo
- Dockerfile: novo estágio `tools` (a partir de `builder`, com `pnpm`, `drizzle-kit`, `tsx`, `drizzle/`, `scripts/`, usuário não-root), sem `EXPOSE` e sem `CMD` de servidor.
- Compose (produção e staging): serviço `tools` com `profiles: ["tools"]`, rede `internal`, `env_file` próprio (`.env.tools`: `DATABASE_MIGRATOR_URL`, `DATABASE_URL`, `AUTH_STAFF_SECRET`, `NEXT_PUBLIC_APP_URL`, `SMTP_*`).
- **`DATABASE_MIGRATOR_URL` sai do env do `web`.** O `.env` do web passa a ter só `DATABASE_URL` (role `app`) e os segredos de runtime.
- `scripts/deploy.sh`: migrations por `docker compose --profile tools run --rm tools pnpm db:migrate`; falha aborta o deploy antes de trocar o tráfego.
- CI (`docker-build`): construir também `--target tools`; publicar `<sha>-tools` junto da imagem web.
- `docs/ops/runbook-scripts.md`: como rodar `staff:create-admin` e migrations em staging e produção; `db:bootstrap` e `db:seed` **nunca** em produção.

## Critérios de aceite
- **AC-1** `docker build --target tools` passa e a imagem contém `pnpm`, `drizzle-kit`, `tsx`, `drizzle/` e `scripts/`.
- **AC-2** Em staging, `docker compose --profile tools run --rm tools pnpm db:migrate` aplica as migrations e propaga o código de saída.
- **AC-3** Migration que falha aborta o `deploy.sh` e o `web` anterior continua no ar.
- **AC-4** `docker compose exec web env` não contém `DATABASE_MIGRATOR_URL` nem credenciais de superusuário do Postgres.
- **AC-5** `docker compose --profile tools run --rm tools pnpm staff:create-admin --email <e-mail>` imprime o link de convite em staging.
- **AC-6** O serviço `tools` não sobe com `docker compose up` (só com o profile).

## Ações humanas
Criar `.env.tools` na VPS (staging e produção), rotacionar a senha do `migrator` se o `.env` atual já esteve no `web`, e executar o runbook.
