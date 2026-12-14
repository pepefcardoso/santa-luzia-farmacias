<!-- docs/ops/deploy.md -->

# Deploy, Staging e Rollback (F0-08)

## Visão geral

- **Staging** (`https://staging.santaluziafarmacias.com.br`): implantado automaticamente a cada merge na `main`. Protegido por Basic Auth no Traefik e `X-Robots-Tag: noindex, nofollow, noarchive`. Usa banco, volume e segredos separados (`.env.staging`) e dados sintéticos.
- **Produção** (`https://santaluziafarmacias.com.br`): exige aprovação manual no GitHub Environment `production`.
- **Migrations**: sempre forward-only, executadas com a role `migrator` **antes** de subir a nova versão da aplicação.

## Pré-requisitos humanos na VPS

1. **Firewall (UFW)**: liberar apenas portas `22/tcp`, `80/tcp` e `443/tcp`. Nunca expor porta `5432`.
2. **DNS**: apontar registro `A` de `staging.santaluziafarmacias.com.br` para o IP da VPS.
3. **Chave SSH restrita** (usuário `deploy` no grupo `docker`):
   Em `~/.ssh/authorized_keys`:
   ```text
   command="/opt/santaluzia/scripts/deploy.sh ${SSH_ORIGINAL_COMMAND}",no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty ssh-ed25519 <CHAVE_PUBLICA>
   ```
4. **Arquivos de ambiente na VPS** (fora do Git, `chmod 0600`):
   - `/opt/santaluzia/.env` (produção — apenas `web`; **nunca** conter `DATABASE_MIGRATOR_URL`, `POSTGRES_PASSWORD` ou `APP_DB_PASSWORD`)
   - `/opt/santaluzia/.env.tools` (produção — `db` e `tools`: `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`, `DATABASE_MIGRATOR_URL`, `DATABASE_URL`)
   - `/opt/santaluzia/.env.staging` (staging — apenas `web`, incluindo `STAGING_BASIC_AUTH_USERS` gerado com `htpasswd -nbB`)
   - `/opt/santaluzia/.env.staging.tools` (staging — `db` e `tools`)
   - O `scripts/deploy.sh` passa `--env-file <web> --env-file <tools>` ao `docker compose`, garantindo que o `web` não receba credenciais de migração/administração do banco (F1-09 AC-4).
5. **Sincronização de arquivos de operação**:
   - A cada deploy, `scripts/deploy.sh` sincroniza `docker-compose.yml`, `compose.*.yaml`, `scripts/` e `docker/` diretamente da imagem `tools` do commit implantado para `/opt/santaluzia`, evitando drift entre o repositório e a VPS.
6. **GitHub Environments e Secrets**:
   - Criar environments `staging` e `production` (em `production`, ativar *Required reviewers*).
   - Configurar secrets: `VPS_HOST`, `VPS_DEPLOY_USER`, `VPS_DEPLOY_SSH_KEY`, `VPS_KNOWN_HOSTS`.

## Rollback

- **Dump pré-deploy obrigatório**: antes de rodar `pnpm db:migrate`, `scripts/deploy.sh` executa `pg_dump -Fc` em `/opt/santaluzia/backups/pre-deploy/pre-deploy-<env>-<timestamp>.dump` (mantendo os 5 últimos). Se o dump falhar, o deploy é abortado antes das migrations.
- **Automático**: se o container `web` não ficar `healthy` em até 60 s após o deploy, `scripts/deploy.sh` restaura automaticamente a imagem anterior e falha o job.
- **Manual**:
  ```bash
  /opt/santaluzia/scripts/deploy.sh production ghcr.io/pepefcardoso/santa-luzia-farmacias:<SHA_ANTERIOR>
  ```
- **Rollback de banco**: migrations são forward-only; para reverter esquema destrutivo, restaurar o dump pré-deploy gerado automaticamente em `/opt/santaluzia/backups/pre-deploy/` antes das migrations (ver `docs/ops/backup.md` e `docs/runbooks/restore-drill.md`).
