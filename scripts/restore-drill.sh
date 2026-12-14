#!/usr/bin/env bash
set -euo pipefail

# F0-09 / WS0: Automated restore drill.
# Restores the latest restic snapshot into a temporary isolated database,
# verifies core table counts, latest migration in drizzle.__drizzle_migrations,
# and `app` role append-only grants, and records RTO.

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

START_EPOCH="$(date +%s)"
START_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

WORK_DIR="$(mktemp -d)"
chmod 700 "$WORK_DIR"
cleanup() {
  docker exec "$DB_CONTAINER" psql -U "$POSTGRES_USER" -d postgres \
    -c "DROP DATABASE IF EXISTS ${TEMP_DB};" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

echo "[restore-drill] Started at ${START_ISO} (container=${DB_CONTAINER}, temp_db=${TEMP_DB})"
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

echo "[restore-drill] Verifying core table row counts..."
docker exec "$DB_CONTAINER" psql -U "$POSTGRES_USER" -d "$TEMP_DB" -v ON_ERROR_STOP=1 <<'EOSQL'
SELECT 'unit' AS table_name, COUNT(*) AS row_count FROM unit
UNION ALL
SELECT 'product' AS table_name, COUNT(*) AS row_count FROM product
UNION ALL
SELECT 'order' AS table_name, COUNT(*) AS row_count FROM "order"
UNION ALL
SELECT 'payment' AS table_name, COUNT(*) AS row_count FROM payment
UNION ALL
SELECT 'refund' AS table_name, COUNT(*) AS row_count FROM refund
UNION ALL
SELECT 'audit_log' AS table_name, COUNT(*) AS row_count FROM audit_log
UNION ALL
SELECT 'domain_event' AS table_name, COUNT(*) AS row_count FROM domain_event;
EOSQL

echo "[restore-drill] Verifying latest migration in drizzle.__drizzle_migrations..."
JOURNAL_FILE="${JOURNAL_FILE:-/opt/santaluzia/drizzle/meta/_journal.json}"
if [[ ! -f "$JOURNAL_FILE" && -f "drizzle/meta/_journal.json" ]]; then
  JOURNAL_FILE="drizzle/meta/_journal.json"
fi

EXPECTED_MIGRATIONS="${EXPECTED_MIGRATIONS:-0}"
if [[ "$EXPECTED_MIGRATIONS" == "0" && -f "$JOURNAL_FILE" ]]; then
  if command -v node >/dev/null 2>&1; then
    EXPECTED_MIGRATIONS="$(node -e 'const fs=require("node:fs"); console.log(JSON.parse(fs.readFileSync(process.argv[1],"utf8")).entries.length);' "$JOURNAL_FILE")"
  else
    EXPECTED_MIGRATIONS="$(grep -c '"idx":' "$JOURNAL_FILE")"
  fi
fi

docker exec "$DB_CONTAINER" psql -U "$POSTGRES_USER" -d "$TEMP_DB" -v ON_ERROR_STOP=1 -v expected_migrations="$EXPECTED_MIGRATIONS" <<'EOSQL'
SELECT set_config('restore_drill.expected_migrations', :'expected_migrations', false);
DO $$
DECLARE
  mig_count integer;
  expected_count integer := COALESCE(NULLIF(current_setting('restore_drill.expected_migrations', true), '')::integer, 0);
  last_id integer;
  last_hash text;
  last_created bigint;
BEGIN
  SELECT COUNT(*) INTO mig_count FROM drizzle.__drizzle_migrations;
  IF mig_count = 0 THEN
    RAISE EXCEPTION 'drizzle.__drizzle_migrations is empty';
  END IF;
  IF expected_count > 0 AND mig_count < expected_count THEN
    RAISE EXCEPTION 'Migration lag detected: restored % migrations, expected at least % per _journal.json', mig_count, expected_count;
  END IF;
  SELECT id, hash, created_at INTO last_id, last_hash, last_created
  FROM drizzle.__drizzle_migrations
  ORDER BY created_at DESC, id DESC
  LIMIT 1;
  RAISE NOTICE 'Migrations applied: % (expected >= %), latest id=%, hash=%, created_at=%', mig_count, expected_count, last_id, last_hash, last_created;
END
$$;
EOSQL

echo "[restore-drill] Verifying app role grants (DELETE denied on append-only tables)..."
docker exec "$DB_CONTAINER" psql -U "$POSTGRES_USER" -d "$TEMP_DB" -v ON_ERROR_STOP=1 <<'EOSQL'
DO $$
DECLARE
  tbl text;
  protected_tables text[] := ARRAY['audit_log', 'domain_event', 'payment', 'payment_event', 'refund'];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
    RAISE EXCEPTION 'Role app does not exist in target Postgres instance';
  END IF;
  FOREACH tbl IN ARRAY protected_tables LOOP
    IF has_table_privilege('app', format('public.%I', tbl), 'DELETE') THEN
      RAISE EXCEPTION 'SECURITY FAILURE: role app has DELETE privilege on %', tbl;
    END IF;
  END LOOP;
  RAISE NOTICE 'OK: role app has DELETE denied on all append-only/payment tables';
END
$$;
EOSQL

END_EPOCH="$(date +%s)"
END_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
RTO_SECONDS=$((END_EPOCH - START_EPOCH))

echo "[restore-drill] PASSED at ${END_ISO}. Recorded RTO: ${RTO_SECONDS}s."
