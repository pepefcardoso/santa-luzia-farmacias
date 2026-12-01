<!-- docs/ops/backup.md -->

# Backup e Restauração (F0-09)

## Política e objetivos

- **RPO inicial**: 24 horas (backup noturno via cron/systemd timer às 03:00 `America/Sao_Paulo`).
- **Escopo**: dump lógico do PostgreSQL (`pg_dump -Fc`) + volume de uploads/imagens, enviados para repositório **restic criptografado** fora da VPS (Backblaze B2 ou Cloudflare R2).
- **Retenção**: 7 diários, 4 semanais e 6 mensais (`restic forget --prune`).
- **Monitoramento**: `scripts/backup.sh` envia ping de heartbeat ao Uptime Kuma ao final com sucesso. Monitor configurado com intervalo de **26 horas** — ausência de execução dispara alerta automático (AC-3).
- **Evolução futura**: avaliar arquivamento contínuo de WAL / PITR antes do gate da Fase 3b (pagamentos).

## Pré-requisitos humanos

1. Criar bucket privado no Backblaze B2 ou Cloudflare R2 com chave de acesso dedicada (mínimo privilégio).
2. Gerar senha forte para `RESTIC_PASSWORD` e guardá-la em cofre de senhas **fora da VPS**.
3. Criar `/opt/santaluzia/.env.backup` na VPS com permissão `0600`.
4. Agendar `/opt/santaluzia/scripts/backup.sh` no cron do host (`0 3 * * *`).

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
