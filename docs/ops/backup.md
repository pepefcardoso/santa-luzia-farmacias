<!-- docs/ops/backup.md -->

# Backup e Restauração (F0-09)

## Política e objetivos

- **RPO V1**: **1 hora** (dump horário do banco via `scripts/backup.sh hourly`) · **RTO V1**: **4 horas**.
- **Noturno completo** (`scripts/backup.sh nightly`, 03:00 `America/Sao_Paulo`): dump lógico do PostgreSQL (`pg_dump -Fc`) + volume de uploads (`/var/lib/docker/volumes/santaluzia-prod_app_uploads/_data`), enviados para repositório **restic criptografado** fora da VPS (Backblaze B2 ou Cloudflare R2). Falha ruidosamente (exit != 0 e sem heartbeat) se `UPLOADS_DIR` não existir.
- **Pré-deploy**: `scripts/deploy.sh` gera dump lógico antes de aplicar migrations e aborta o deploy se falhar.
- **Retenção**: 48 horários, 7 diários, 4 semanais e 6 mensais (`restic forget --prune`, executado no job noturno).
- **Monitoramento**: dois monitores tipo **Push** no Uptime Kuma — `BACKUP_HOURLY_HEARTBEAT_URL` (intervalo 2 h) e `BACKUP_NIGHTLY_HEARTBEAT_URL` (intervalo 26 h). Ausência de execução dispara alerta automático (AC-3).
- **Evolução pré-3b**: arquivamento contínuo de WAL / PITR (RPO ≤ 15 min) antes de habilitar pagamentos online (Pix).

## Pré-requisitos humanos

1. Criar bucket privado no Backblaze B2 ou Cloudflare R2 com chave de acesso dedicada (mínimo privilégio).
2. Gerar senha forte para `RESTIC_PASSWORD` e guardá-la em cofre de senhas **fora da VPS**.
3. Criar `/opt/santaluzia/.env.backup` na VPS com permissão `0600` (incluindo `BACKUP_HOURLY_HEARTBEAT_URL` e `BACKUP_NIGHTLY_HEARTBEAT_URL`).
4. Agendar no cron do host:
   - Horário (banco): `15 * * * * /opt/santaluzia/scripts/backup.sh hourly`
   - Noturno completo (banco + uploads): `0 3 * * * /opt/santaluzia/scripts/backup.sh nightly`

## Drill mensal obrigatório

Executar pelo menos uma vez por mês em staging (e antes de qualquer migration destrutiva):

```bash
/opt/santaluzia/scripts/restore-drill.sh
```

O script restaura o snapshot mais recente em um banco temporário (`restore_drill_<timestamp>`), valida a existência e contagem das tabelas principais e remove o banco temporário ao concluir.

## Verificação de criptografia (AC-4)

Para comprovar que o repositório não é legível sem a senha:

```bash
RESTIC_PASSWORD="senha-errada" restic -r "$RESTIC_REPOSITORY" snapshots
# Esperado: Fatal: wrong password or no key found
```
