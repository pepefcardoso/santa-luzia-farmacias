<!-- docs/adr/016-backup-rpo-rto-e-plano-wal.md -->

# ADR-016 — Política de backup V1 (RPO 1 h / RTO 4 h) e plano WAL/PITR pré-3b

Status: Aceito · 2026-12-11 · Complementa ADR-001, ADR-013 e F0-09

## Contexto

A aplicação roda em VPS dedicada na **Contabo** com PostgreSQL 17 em container (`pg_data`) e mídia de produtos em volume local (`app_uploads`). Na V1 não há cobrança online (apenas pedidos de retirada com pagamento na loja), portanto perda máxima de até 1 hora de dados é operacionalmente recuperável. Antes de ativar pagamentos online (Fase 3b — Pix), perder até 1 hora de transações financeiras não é aceitável.

## Decisão

1. **Objetivos de recuperação na V1 (retirada com pagamento na loja):**
   - **RPO V1:** **≤ 1 hora**.
   - **RTO V1:** **≤ 4 horas**.
2. **Camadas de backup na V1:**
   - **Horário (DB apenas):** `scripts/backup.sh hourly` via cron (`15 * * * *`), executando `pg_dump -Fc` e enviando snapshot criptografado (`restic`) para bucket externo (B2/R2), com heartbeat dedicado no Uptime Kuma (`BACKUP_HOURLY_HEARTBEAT_URL`, intervalo 2 h).
   - **Noturno completo (DB + uploads):** `scripts/backup.sh nightly` via cron (`0 3 * * *`), incluindo `/var/lib/docker/volumes/santaluzia-prod_app_uploads/_data` (falha ruidosamente sem heartbeat se o diretório estiver ausente), retenção `48 hourly / 7 daily / 4 weekly / 6 monthly`, `restic check` e heartbeat dedicado (`BACKUP_NIGHTLY_HEARTBEAT_URL`, intervalo 26 h).
   - **Pré-deploy obrigatório:** `scripts/deploy.sh` executa `pg_dump -Fc` local antes de rodar `pnpm db:migrate` e aborta o deploy se o dump falhar (retém os 5 últimos).
3. **Verificação contínua (restore drill):**
   - `scripts/restore-drill.sh` (mensal obrigatório + antes de migrations destrutivas) restaura o último snapshot em banco temporário, valida contagens (`unit`, `product`, `order`, `payment`, `refund`, `audit_log`, `domain_event`), última migration em `drizzle.__drizzle_migrations`, revogação de `DELETE` da role `app` e registra o RTO.
4. **Evolução obrigatória antes da Fase 3b (Pix):**
   - Implementar arquivamento contínuo de WAL + PITR (**spec `F3b-06`**) com **RPO ≤ 15 minutos** e drill de restauração point-in-time aprovado como gate bloqueante para ligar `payments.pix.enabled`.

## Consequências

- `+` Reduz o RPO inicial de 24 h para 1 h na V1 sem adicionar complexidade de pgBackRest/WAL-G antes do primeiro pedido real.
- `+` Garante proteção contra perda de imagens (`UPLOADS_DIR` validado) e contra migrations com defeito (dump pré-deploy).
- `−` Janela residual de até 1 h de dados na V1; explicitamente bloqueada para pagamentos online até conclusão de `F3b-06`.

## Alternativas rejeitadas

- **Manter apenas dump noturno (RPO 24 h) na V1:** perder um dia inteiro de pedidos/estoque em caso de falha da VPS é inaceitável mesmo no piloto.
- **Implementar WAL archiving/PITR já na V1:** atrasa o piloto em Morrotes sem necessidade financeira imediata, já que não há cobrança online na V1.
