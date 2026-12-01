<!-- docs/specs/F0-09-backup-e-restauracao.md -->

# F0-09 — Backup e teste de restauração

Fase: 0 · Depende de: F0-07, F0-08 · Tamanho: M · Protegido: sim · ADRs: 001

## Objetivo

Backup noturno criptografado e fora da VPS, com restauração comprovada.

## Escopo

- Container/cron: `pg_dump -Fc` + volume de imagens → `restic` (repositório criptografado) em Backblaze B2 ou Cloudflare R2.
- Retenção 7 diários / 4 semanais / 6 mensais. Senha do restic em secret.
- `scripts/restore-drill.sh`: restaura o último backup em banco temporário e confere contagens/consistência.
- Alerta de falha/ausência (ping de heartbeat para o Uptime Kuma).
- `docs/ops/backup.md`: RPO inicial 24 h; drill mensal obrigatório; avaliar arquivamento de WAL antes do gate da 3b.

## Fora de escopo

WAL/PITR.

## Critérios de aceite

- **AC-1** Backup completa e aparece no repositório restic.
- **AC-2** `restore-drill.sh` passa no staging com dados sintéticos.
- **AC-3** Backup que não roda por 26 h gera alerta.
- **AC-4** Repositório não é legível sem a senha (teste manual documentado).

## Ações humanas

Criar bucket, chaves de acesso e guardar a senha do restic fora da VPS.
