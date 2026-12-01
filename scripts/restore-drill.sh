#!/usr/bin/env bash
set -euo pipefail

# F0-09: Automated restore drill.
# Restores the latest restic snapshot into a temporary isolated database
# and verifies schema and row counts without touching production data.

ENV_FILE="${BACKUP_ENV_FILE:-/opt/santaluzia/.env.backup}"
if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY is required}"
: "${RESTIC_PASSWORD:?RESTIC_PASSWORD is required}"

DB_CONTAINER="${DB_CONTAINER:-santaluzia-staging-db}"
POSTGRES_USER="${POSTGRES_USER:-migrator}"
TEMP_DB="restore_drill_$(date +%s)"

WORK_DIR="$(mktemp -d)"
cleanup() {
  docker exec "$DB_CONTAINER" psql -U "$POSTGRES_USER" -d postgres \
    -c "DROP DATABASE IF EXISTS ${TEMP_DB};" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

echo "[restore-drill] Restoring latest snapshot from restic..."
restic restore latest --target "$WORK_DIR"

DUMP_FILE="$(find "$WORK_DIR" -name "db.dump" -type f | head -n 1)"
if [[ -z "$DUMP_FILE" || ! -s "$DUMP_FILE" ]]; then
  echo "ERROR: db.dump not found in latest restic snapshot." >&2
  exit 1
fi

echo "[restore-drill] Creating temporary database ${TEMP_DB} in ${DB_CONTAINER}..."
docker exec "$DB_CONTAINER" psql -U "$POSTGRES_USER" -d postgres \
  -c "CREATE DATABASE ${TEMP_DB};"

echo "[restore-drill] Running pg_restore into ${TEMP_DB}..."
docker exec -i "$DB_CONTAINER" pg_restore \
  -U "$POSTGRES_USER" \
  -d "$TEMP_DB" \
  --no-owner \
  --exit-on-error < "$DUMP_FILE"

echo "[restore-drill] Verifying core tables and row counts..."
docker exec "$DB_CONTAINER" psql -U "$POSTGRES_USER" -d "$TEMP_DB" -v ON_ERROR_STOP=1 <<'EOSQL'
SELECT 'audit_log' AS table_name, COUNT(*) AS row_count FROM audit_log
UNION ALL
SELECT 'domain_event' AS table_name, COUNT(*) AS row_count FROM domain_event;
EOSQL

echo "[restore-drill] PASSED: latest backup restored and verified cleanly."
