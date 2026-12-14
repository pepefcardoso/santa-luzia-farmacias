<!-- docs/ops/runbook-scripts.md -->
# Runbook: migrations e scripts administrativos via imagem `tools` (F1-09)

## Princípio de menor privilégio

- O container `web` (exposto à internet) usa **somente** `.env` (produção) ou `.env.staging` (staging) com `DATABASE_URL` da role `app` (DML apenas). **`DATABASE_MIGRATOR_URL` nunca entra no `.env` do `web`.**
- O serviço `tools` (`profiles: ["tools"]`, rede `internal`) usa `.env.tools` (produção) ou `.env.staging.tools` (staging) contendo:
  - `DATABASE_MIGRATOR_URL` (role `migrator`, DDL)
  - `DATABASE_URL` (role `app`)
  - `AUTH_STAFF_SECRET`
  - `NEXT_PUBLIC_APP_URL`
  - `SMTP_*` / `MAIL_FROM`

> **Atenção:** `pnpm db:bootstrap` e `pnpm db:seed` são **exclusivos de desenvolvimento/CI** e **nunca** devem ser executados em produção.

## Aplicar migrations

### Staging
```bash
docker compose -p santaluzia-staging --env-file .env.staging --env-file .env.staging.tools \
  -f docker-compose.yml -f compose.staging.yaml \
  --profile tools run --rm tools pnpm db:migrate
```

### Produção
```bash
docker compose -p santaluzia-prod --env-file .env --env-file .env.tools \
  -f docker-compose.yml \
  --profile tools run --rm tools pnpm db:migrate
```

## Criar o primeiro administrador (`staff:create-admin`)

O script roda com a role `app` (`DATABASE_URL`) e imprime o link de convite **uma única vez** no stdout:

### Staging
```bash
docker compose -p santaluzia-staging --env-file .env.staging --env-file .env.staging.tools \
  -f docker-compose.yml -f compose.staging.yaml \
  --profile tools run --rm tools pnpm staff:create-admin --email admin@santaluziafarmacias.com.br
```

### Produção
```bash
docker compose -p santaluzia-prod --env-file .env --env-file .env.tools \
  -f docker-compose.yml \
  --profile tools run --rm tools pnpm staff:create-admin --email admin@santaluziafarmacias.com.br
```

## Verificação pós-deploy

Confirme que o container `web` não carrega credenciais de migração:
```bash
docker compose -p santaluzia-staging exec web env | grep -i migrator || echo "OK: sem DATABASE_MIGRATOR_URL no web"
```
