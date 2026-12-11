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
4. **Arquivos de ambiente na VPS** (fora do Git):
   - `/opt/santaluzia/.env` (produção)
   - `/opt/santaluzia/.env.staging` (staging, incluindo `STAGING_BASIC_AUTH_USERS` gerado com `htpasswd -nbB`)
5. **GitHub Environments e Secrets**:
   - Criar environments `staging` e `production` (em `production`, ativar *Required reviewers*).
   - Configurar secrets: `VPS_HOST`, `VPS_DEPLOY_USER`, `VPS_DEPLOY_SSH_KEY`, `VPS_KNOWN_HOSTS`.

## Rollback

- **Automático**: se o container `web` não ficar `healthy` em até 60 s após o deploy, `scripts/deploy.sh` restaura automaticamente a imagem anterior e falha o job.
- **Manual**:
  ```bash
  /opt/santaluzia/scripts/deploy.sh production ghcr.io/pepefcardoso/santa-luzia-farmacias:<SHA_ANTERIOR>
  ```
- **Rollback de banco**: migrations são forward-only; para reverter esquema destrutivo, restaurar o dump pré-deploy gerado automaticamente em `/opt/santaluzia/backups/pre-deploy/` antes das migrations (ver `docs/ops/backup.md` e `docs/runbooks/restore-drill.md`).
