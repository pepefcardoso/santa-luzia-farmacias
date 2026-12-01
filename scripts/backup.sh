#!/usr/bin/env bash
set -euo pipefail

# F0-09: Nightly encrypted backup (PostgreSQL custom format + uploads volume -> restic B2/R2).
# Requires .env.backup (outside repo) with:
#   RESTIC_REPOSITORY, RESTIC_PASSWORD, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY (R2/S3)
#   or B2_ACCOUNT_ID, B2_ACCOUNT_KEY (Backblaze B2),
#   POSTGRES_DB, POSTGRES_USER, DB_CONTAINER (default: santaluzia-db),
#   UPLOADS_DIR (default: /var/lib/docker/volumes/santaluzia-prod_app_uploads/_data),
#   BACKUP_HEARTBEAT_URL (Uptime Kuma Push monitor URL, optional)

ENV_FILE="${BACKUP_ENV_FILE:-/opt/santaluzia/.env.backup}"
if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY is required}"
: "${RESTIC_PASSWORD:?RESTIC_PASSWORD is required}"

DB_CONTAINER="${DB_CONTAINER:-santaluzia-db}"
POSTGRES_DB="${POSTGRES_DB:-santaluzia}"
POSTGRES_USER="${POSTGRES_USER:-migrator}"
UPLOADS_DIR="${UPLOADS_DIR:-/opt/santaluzia/uploads}"

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

DUMP_FILE="${WORK_DIR}/db.dump"

echo "[backup] Dumping PostgreSQL database ${POSTGRES_DB} from ${DB_CONTAINER}..."
docker exec "$DB_CONTAINER" pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc > "$DUMP_FILE"

if [[ ! -s "$DUMP_FILE" ]]; then
  echo "ERROR: pg_dump produced an empty file." >&2
  exit 1
fi

BACKUP_TARGETS=("$DUMP_FILE")
if [[ -d "$UPLOADS_DIR" ]]; then
  BACKUP_TARGETS+=("$UPLOADS_DIR")
fi

echo "[backup] Initializing restic repo if needed..."
restic snapshots >/dev/null 2>&1 || restic init

echo "[backup] Uploading encrypted snapshot to restic..."
restic backup --tag santaluzia --tag daily "${BACKUP_TARGETS[@]}"

echo "[backup] Applying retention policy (7 daily / 4 weekly / 6 monthly)..."
restic forget \
  --keep-daily 7 \
  --keep-weekly 4 \
  --keep-monthly 6 \
  --prune

echo "[backup] Checking repository integrity (metadata)..."
restic check

if [[ -n "${BACKUP_HEARTBEAT_URL:-}" ]]; then
  echo "[backup] Sending heartbeat ping to Uptime Kuma..."
  curl -fsS --max-time 10 "${BACKUP_HEARTBEAT_URL}?status=up&msg=OK" >/dev/null
fi

echo "[backup] Completed successfully."
