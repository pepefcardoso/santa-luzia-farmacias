<!-- docs/specs/F3b-06-wal-archiving-e-pitr.md -->

# F3b-06 — Arquivamento Contínuo de WAL e Drill de PITR (RPO ≤ 15 min)

> **Status: PROPOSTA — PRÉ-REQUISITO BLOQUEANTE PARA HABILITAR PIX (`payments.pix.enabled = true`).**
> Fase: 3b (pós-V1) · Depende de: F0-09, ADR-016 · Tamanho: M · Protegido: sim (`docker/db/**`, `docker-compose.yml`, `compose.backup.yaml`, `scripts/**`, `docs/runbooks/**`) · ADRs: 001, 016

## Objetivo

Reduzir o RPO do PostgreSQL 17 de **1 hora (V1)** para **≤ 15 minutos** por meio de arquivamento contínuo de WAL (*Write-Ahead Logging*) criptografado em armazenamento externo (Backblaze B2 ou Cloudflare R2) e comprovar recuperação *Point-in-Time Recovery* (PITR) em drill automatizado antes de processar pagamentos Pix em produção.

## Escopo

1. **Arquivamento contínuo de WAL (PostgreSQL 17):**
   - Configurar `archive_mode = on`, `archive_timeout = 600` (10 min máximo por segmento WAL, garantindo folga operacional abaixo do RPO de 15 min) e `archive_command` em `docker/db/postgresql.conf` usando ferramenta dedicada com criptografia em repouso (avaliar **WAL-G** ou **pgBackRest** — justificar a escolha e fixar imagem/binário por versão + digest no PR).
   - Destino: prefixo/bucket dedicado e isolado do repositório `restic` de uploads, com credenciais separadas (mínimo privilégio, retenção mínima de 7 dias de basebackups + WAL contínuo).
   - Manter o backup de `app_uploads` via `restic` (noturno) e o `pg_dump` pré-deploy no `scripts/deploy.sh`.
2. **Segurança e isolamento de rede:**
   - Garantir que credenciais de escrita do bucket WAL nunca fiquem em `.env` do container `web` (somente no container/serviço de DB/backup).
   - Criptografia ponta a ponta (chave armazenada em cofre fora da VPS).
3. **Observabilidade e alertas:**
   - Monitorar `pg_stat_archiver` (`failed_count`, idade do último WAL arquivado `now() - last_archived_time`) e fila pendente (`pg_wal/archive_status/*.ready`) com alerta no Uptime Kuma **antes** de estourar o RPO de 15 min:
     - alerta quando `now() - last_archived_time > 12 minutos` (crítico em `≥ 15 minutos`, com escrita/atividade no banco); ou
     - qualquer arquivo `.ready` pendente em `pg_wal/archive_status` há mais de **5 minutos**; ou
     - `failed_count` aumentar.
   - Alerta de espaço em disco para `pg_wal` (evitar travamento do Postgres caso o bucket fique inacessível).
4. **Script e runbook de PITR Drill (`scripts/pitr-drill.sh` + `docs/runbooks/pitr-drill.md`):**
   - Inserir marcador sintético `T1` em banco de staging, esperar arquivamento de WAL, inserir alteração destrutiva simulada `T2`, executar restauração PITR para `recovery_target_time = T1 + 1s` em container PostgreSQL 17 isolado.
   - Validar que o marcador `T1` existe, `T2` **não** existe, última migration e grants da role `app` (`DELETE` negado nas tabelas append-only/pagamento) estão íntegros, e registrar RTO.

## Critérios de aceite

- **AC-1** `archive_mode = on` e `archive_timeout = 600` ativos; segmentos WAL arquivados e criptografados no bucket externo garantindo RPO ≤ 15 min.
- **AC-2** Credenciais do bucket WAL ausentes do ambiente do container `web` (`docker compose config`).
- **AC-3** `scripts/pitr-drill.sh` restaura com sucesso até o timestamp alvo (`T1` presente, `T2` ausente), valida grants da role `app` e registra RTO ≤ 4 h.
- **AC-4** Falha simulada ou paralisação do arquivamento de WAL dispara alerta monitorável antes de violar o RPO de 15 min (`pg_stat_archiver.failed_count > 0`, idade > 12 min ou `.ready` pendente > 5 min) sem silenciar erros.
- **AC-5** `docs/ops/backup.md` e `docs/runbooks/pitr-drill.md` atualizados com registro da primeira execução humana em staging.

## Ações humanas

Provisionar bucket/prefixo dedicado (com lifecycle/versioning), gerar chave de criptografia no cofre externo, executar e assinar o primeiro PITR drill em staging antes de ligar `payments.pix.enabled = true`.
