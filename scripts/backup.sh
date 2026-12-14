#!/usr/bin/env bash
set -euo pipefail

# F0-09 / WS0: Encrypted backups to restic (B2/R2).
# Modes:
#   scripts/backup.sh nightly   (default) PostgreSQL custom dump + uploads volume + retention + check
#   scripts/backup.sh hourly    PostgreSQL custom dump only (RPO <= 1 h)
#
# Requires .env.backup (outside repo, chmod 0600) with:
#   RESTIC_REPOSITORY, RESTIC_PASSWORD, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY (R2/S3)
#   or B2_ACCOUNT_ID, B2_ACCOUNT_KEY (Backblaze B2),
#   PROJECT_NAME (default: santaluzia-prod),
#   POSTGRES_DB (default: santaluzia), POSTGRES_USER (default: migrator),
#   DB_CONTAINER (default: santaluzia-db),
#   UPLOADS_DIR (default: /var/lib/docker/volumes/${PROJECT_NAME}_app_uploads/_data),
#   BACKUP_NIGHTLY_HEARTBEAT_URL (or legacy BACKUP_HEARTBEAT_URL) — Uptime Kuma Push monitor (26 h),
#   BACKUP_HOURLY_HEARTBEAT_URL — Uptime Kuma Push monitor (2 h).

MODE="${1:-${BACKUP_MODE:-nightly}}"
if [[ "$MODE" != "nightly" && "$MODE" != "hourly" ]]; then
  echo "ERROR: backup mode must be 'nightly' or 'hourly' (got: $MODE)" >&2
  exit 1
fi

ENV_FILE="${BACKUP_ENV_FILE:-/opt/santaluzia/.env.backup}"
if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY is required}"
: "${RESTIC_PASSWORD:?RESTIC_PASSWORD is required}"

PROJECT_NAME="${PROJECT_NAME:-santaluzia-prod}"
DB_CONTAINER="${DB_CONTAINER:-santaluzia-db}"
POSTGRES_DB="${POSTGRES_DB:-santaluzia}"
POSTGRES_USER="${POSTGRES_USER:-migrator}"
UPLOADS_DIR="${UPLOADS_DIR:-/var/lib/docker/volumes/${PROJECT_NAME}_app_uploads/_data}"

if [[ "$MODE" == "nightly" && ! -d "$UPLOADS_DIR" ]]; then
  echo "ERROR: UPLOADS_DIR does not exist: $UPLOADS_DIR (aborting nightly backup without heartbeat)" >&2
  exit 1
fi

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

DUMP_FILE="${WORK_DIR}/db.dump"

echo "[backup:${MODE}] Dumping PostgreSQL database ${POSTGRES_DB} from ${DB_CONTAINER}..."
docker exec "$DB_CONTAINER" pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc > "$DUMP_FILE"

if [[ ! -s "$DUMP_FILE" ]]; then
  echo "ERROR: pg_dump produced an empty file." >&2
  exit 1
fi

BACKUP_TARGETS=("$DUMP_FILE")
if [[ "$MODE" == "nightly" ]]; then
  BACKUP_TARGETS+=("$UPLOADS_DIR")
fi

echo "[backup:${MODE}] Initializing restic repo if needed..."
restic snapshots >/dev/null 2>&1 || restic init

if [[ "$MODE" == "hourly" ]]; then
  echo "[backup:hourly] Uploading encrypted DB snapshot to restic..."
  restic backup --tag santaluzia --tag hourly "${BACKUP_TARGETS[@]}"

  HEARTBEAT_URL="${BACKUP_HOURLY_HEARTBEAT_URL:-}"
else
  echo "[backup:nightly] Uploading encrypted full snapshot (DB + uploads) to restic..."
  restic backup --tag santaluzia --tag daily "${BACKUP_TARGETS[@]}"

  echo "[backup:nightly] Applying retention policy (48 hourly / 7 daily / 4 weekly / 6 monthly)..."
  # Group by host,tags so mktemp dump paths still group together under `hourly` and `daily`.
  restic forget \
    --group-by host,tags \
    --keep-hourly 48 \
    --keep-daily 7 \
    --keep-weekly 4 \
    --keep-monthly 6 \
    --prune

  echo "[backup:nightly] Checking repository integrity (metadata)..."
  restic check

  HEARTBEAT_URL="${BACKUP_NIGHTLY_HEARTBEAT_URL:-${BACKUP_HEARTBEAT_URL:-}}"
fi

if [[ -n "$HEARTBEAT_URL" ]]; then
  echo "[backup:${MODE}] Sending heartbeat ping to Uptime Kuma..."
  curl -fsS --max-time 10 "${HEARTBEAT_URL}?status=up&msg=OK" >/dev/null
fi

echo "[backup:${MODE}] Completed successfully."
