<!-- docs/runbooks/restore-drill.md -->
# Runbook — Restore Drill do Backup PostgreSQL (F3b-05 AC-9)

Pré-requisito obrigatório do gate da Fase 3b antes de abrir o piloto com pagamento online.
Este procedimento é **manual/humano** e deve ser executado em um ambiente isolado (staging ou banco temporário descartável) — **nunca** sobrescrever o banco de produção.

## Objetivo

Validar que os backups criptografados do PostgreSQL 17 armazenados no bucket externo (B2/R2) podem ser baixados, descriptografados, restaurados do zero e verificados integralmente dentro do RTO esperado.

## Pré-requisitos

- Acesso ao bucket de backups (credenciais somente leitura para o drill) e chave de descriptografia do backup.
- Host de staging ou container PostgreSQL 17 limpo e isolado (sem tráfego de clientes, sem worker apontando para provedores reais).
- Variáveis `DATABASE_MIGRATOR_URL` e `DATABASE_URL` apontando exclusivamente para o banco temporário do drill.

## Passo a passo

1. **Selecionar o backup mais recente**
   - Baixar o arquivo de dump criptografado mais recente do bucket externo (B2/R2) e o respectivo arquivo de checksum (SHA-256).
   - Validar o checksum (`sha256sum -c`).
2. **Descriptografar em diretório temporário seguro**
   - Descriptografar o arquivo em diretório com permissão `0700` (nunca em `/tmp` compartilhado nem dentro do repositório).
3. **Provisionar banco limpo**
   - Criar um banco vazio (ex.: `santa_luzia_drill`) e garantir as roles `migrator` e `app` com `docker/db/init/01-roles.sh`.
4. **Restaurar o dump**
   - Registrar o horário de início (`t0`).
   - Executar `pg_restore --no-owner --role=migrator --dbname="$DRILL_MIGRATOR_URL" <arquivo.dump>` (ou `psql` se dump SQL).
   - Registrar o horário de término (`t1`) e calcular o tempo total (`RTO = t1 - t0`).
5. **Verificações obrigatórias de integridade**
   - Confirmar que a tabela `__drizzle_migrations` contém a última migration aplicada em produção (incluindo `0019_f3b_05_reconciliation_and_refunds.sql`).
   - Conferir contagens básicas (`unit`, `product`, `order`, `payment`, `refund`, `audit_log`, `domain_event`).
   - Confirmar permissões da role `app` (ex.: `DELETE` negado em `audit_log`, `domain_event`, `payment`, `payment_event`, `refund`).
   - Subir a aplicação em staging apontando para o banco restaurado com `WORKER_ENABLED=false` e verificar `GET /api/health` retornando `200`.
6. **Limpeza**
   - Remover o dump descriptografado (`shred -u` ou `rm`) e destruir o banco temporário `santa_luzia_drill`.
7. **Registrar a execução abaixo** (e na descrição do PR / checklist do gate da Fase 3b).

## Registro de execuções (AC-9)

| Data (YYYY-MM-DD) | Responsável | Backup restaurado (timestamp UTC) | RTO | Resultado | Observações |
|---|---|---|---|---|---|
| _pendente_ | _pendente_ | _pendente_ | _pendente_ | _pendente_ | Executar antes do piloto da Fase 3b |
