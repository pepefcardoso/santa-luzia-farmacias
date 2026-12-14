#!/usr/bin/env bash
set -euo pipefail

# F0-08 / WS0: VPS deployment script invoked via SSH forced-command.
# Usage: scripts/deploy.sh <staging|production> <ghcr-image-tag>
#
# In ~/.ssh/authorized_keys on the VPS, restrict the deploy key:
#   command="/opt/santaluzia/scripts/deploy.sh ${SSH_ORIGINAL_COMMAND}",no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty ssh-ed25519 ...

ENVIRONMENT="${1:-}"
NEW_IMAGE="${2:-}"

if [[ "$ENVIRONMENT" != "staging" && "$ENVIRONMENT" != "production" ]]; then
  echo "ERROR: environment must be 'staging' or 'production'" >&2
  exit 1
fi

if [[ ! "$NEW_IMAGE" =~ ^ghcr\.io/[a-z0-9._-]+/[a-z0-9._-]+:[a-zA-Z0-9._-]+$ ]]; then
  echo "ERROR: invalid GHCR image tag format: $NEW_IMAGE" >&2
  exit 1
fi

APP_DIR="${APP_DIR:-/opt/santaluzia}"
cd "$APP_DIR"

if [[ "$ENVIRONMENT" == "staging" ]]; then
  COMPOSE_FILES=(-f docker-compose.yml -f compose.staging.yaml)
  ENV_FILE=".env.staging"
  TOOLS_ENV_FILE=".env.staging.tools"
  WEB_CONTAINER="santaluzia-staging-web"
  DB_CONTAINER="santaluzia-staging-db"
  PROJECT_NAME="santaluzia-staging"
else
  COMPOSE_FILES=(-f docker-compose.yml)
  ENV_FILE=".env"
  TOOLS_ENV_FILE=".env.tools"
  WEB_CONTAINER="santaluzia-web"
  DB_CONTAINER="santaluzia-db"
  PROJECT_NAME="santaluzia-prod"
fi

if [[ ! -f "$ENV_FILE" ]]; then
  echo "ERROR: missing env file $ENV_FILE" >&2
  exit 1
fi

if [[ ! -f "$TOOLS_ENV_FILE" ]]; then
  echo "ERROR: missing tools env file $TOOLS_ENV_FILE" >&2
  exit 1
fi

# Pass both web env file and tools env file so Compose interpolates POSTGRES_PASSWORD/APP_DB_PASSWORD
# from .env.tools/.env.staging.tools without ever placing them in .env/.env.staging (F1-09 AC-4).
COMPOSE_ARGS=(-p "$PROJECT_NAME" --env-file "$ENV_FILE" --env-file "$TOOLS_ENV_FILE" "${COMPOSE_FILES[@]}")

# Capture previous image for automatic rollback
PREVIOUS_IMAGE="$(docker inspect --format='{{.Config.Image}}' "$WEB_CONTAINER" 2>/dev/null || true)"
TOOLS_IMAGE="${NEW_IMAGE}-tools"
echo "[deploy] Environment=$ENVIRONMENT PreviousImage=${PREVIOUS_IMAGE:-none} NewImage=$NEW_IMAGE ToolsImage=$TOOLS_IMAGE"

echo "[deploy] Pulling $NEW_IMAGE and $TOOLS_IMAGE..."
docker pull "$NEW_IMAGE"
docker pull "$TOOLS_IMAGE"

# Sync compose files, scripts/, and docker/ from the exact tools image being deployed to prevent VPS drift.
echo "[deploy] Syncing compose files, scripts/, and docker/ from $TOOLS_IMAGE to $APP_DIR..."
SYNC_TMP="$(mktemp -d)"
SYNC_CID="$(docker create "$TOOLS_IMAGE")"
cleanup_sync() {
  docker rm -f "$SYNC_CID" >/dev/null 2>&1 || true
  rm -rf "$SYNC_TMP"
}
trap cleanup_sync EXIT

docker cp "$SYNC_CID:/app/docker-compose.yml" "$SYNC_TMP/docker-compose.yml"
for compose_extra in compose.staging.yaml compose.backup.yaml compose.observability.yaml; do
  docker cp "$SYNC_CID:/app/$compose_extra" "$SYNC_TMP/$compose_extra" 2>/dev/null || true
done
docker cp "$SYNC_CID:/app/scripts" "$SYNC_TMP/scripts"
docker cp "$SYNC_CID:/app/docker" "$SYNC_TMP/docker"

cp -f "$SYNC_TMP/docker-compose.yml" "$APP_DIR/docker-compose.yml"
for compose_extra in compose.staging.yaml compose.backup.yaml compose.observability.yaml; do
  if [[ -f "$SYNC_TMP/$compose_extra" ]]; then
    cp -f "$SYNC_TMP/$compose_extra" "$APP_DIR/$compose_extra"
  fi
done
rm -rf "$APP_DIR/scripts" "$APP_DIR/docker"
cp -a "$SYNC_TMP/scripts" "$APP_DIR/scripts"
cp -a "$SYNC_TMP/docker" "$APP_DIR/docker"
chmod +x "$APP_DIR/scripts/"*.sh

cleanup_sync
trap - EXIT

echo "[deploy] Ensuring database is up and healthy..."
APP_IMAGE="$NEW_IMAGE" TOOLS_IMAGE="$TOOLS_IMAGE" docker compose "${COMPOSE_ARGS[@]}" up -d db

echo "[deploy] Waiting for $DB_CONTAINER to become healthy..."
DB_HEALTHY=false
for _ in $(seq 1 30); do
  DB_STATUS="$(docker inspect --format='{{.State.Health.Status}}' "$DB_CONTAINER" 2>/dev/null || echo "starting")"
  if [[ "$DB_STATUS" == "healthy" ]]; then
    DB_HEALTHY=true
    break
  fi
  sleep 2
done
if [[ "$DB_HEALTHY" != "true" ]]; then
  echo "ERROR: $DB_CONTAINER did not become healthy; aborting deploy." >&2
  exit 1
fi

# Idempotently enforce `app` role query/idle-tx timeouts on existing DB volumes
# (Postgres only runs /docker-entrypoint-initdb.d on fresh volumes — WS1).
echo "[deploy] Ensuring app role timeouts (15s statement / 30s idle-in-tx) on $DB_CONTAINER..."
docker exec -i "$DB_CONTAINER" sh -c 'psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-migrator}" -d "${POSTGRES_DB:-santaluzia}"' <<'EOSQL'
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
    ALTER ROLE app SET statement_timeout = '15s';
    ALTER ROLE app SET idle_in_transaction_session_timeout = '30s';
  END IF;
END
$$;
EOSQL

# Take pre-deploy pg_dump BEFORE running migrations (abort deploy on failure).
PRE_DEPLOY_BACKUP_DIR="${PRE_DEPLOY_BACKUP_DIR:-$APP_DIR/backups/pre-deploy}"
mkdir -p "$PRE_DEPLOY_BACKUP_DIR"
chmod 700 "$PRE_DEPLOY_BACKUP_DIR"
PRE_DEPLOY_DUMP="${PRE_DEPLOY_BACKUP_DIR}/pre-deploy-${ENVIRONMENT}-$(date -u +%Y%m%dT%H%M%SZ).dump"

echo "[deploy] Taking pre-deploy pg_dump to $PRE_DEPLOY_DUMP..."
if ! docker exec "$DB_CONTAINER" sh -c 'pg_dump -U "${POSTGRES_USER:-migrator}" -d "${POSTGRES_DB:-santaluzia}" -Fc' > "$PRE_DEPLOY_DUMP"; then
  rm -f "$PRE_DEPLOY_DUMP"
  echo "ERROR: Pre-deploy pg_dump failed; aborting deploy before migrations." >&2
  exit 1
fi
if [[ ! -s "$PRE_DEPLOY_DUMP" ]]; then
  rm -f "$PRE_DEPLOY_DUMP"
  echo "ERROR: Pre-deploy pg_dump produced an empty file; aborting deploy before migrations." >&2
  exit 1
fi
chmod 600 "$PRE_DEPLOY_DUMP"

# Keep the 5 most recent pre-deploy dumps for this environment.
mapfile -t OLD_DUMPS < <(
  find "$PRE_DEPLOY_BACKUP_DIR" -maxdepth 1 -type f -name "pre-deploy-${ENVIRONMENT}-*.dump" -printf '%T@ %p\n' \
    | sort -rn \
    | awk 'NR > 5 {print $2}'
)
if [[ ${#OLD_DUMPS[@]} -gt 0 ]]; then
  rm -f "${OLD_DUMPS[@]}"
fi

echo "[deploy] Running forward-only migrations with tools image (migrator role) BEFORE starting new web..."
# Migrations run using DATABASE_MIGRATOR_URL from .env.tools / .env.staging.tools (never present in web)
APP_IMAGE="$NEW_IMAGE" TOOLS_IMAGE="$TOOLS_IMAGE" docker compose "${COMPOSE_ARGS[@]}" \
  --profile tools run --rm tools pnpm db:migrate || {
    echo "ERROR: Migration failed; aborting deploy before switching traffic. Pre-deploy dump: $PRE_DEPLOY_DUMP" >&2
    exit 1
  }

echo "[deploy] Starting new web container..."
APP_IMAGE="$NEW_IMAGE" TOOLS_IMAGE="$TOOLS_IMAGE" docker compose "${COMPOSE_ARGS[@]}" up -d --no-build web

echo "[deploy] Waiting for $WEB_CONTAINER to become healthy..."
HEALTHY=false
for _ in $(seq 1 30); do
  STATUS="$(docker inspect --format='{{.State.Health.Status}}' "$WEB_CONTAINER" 2>/dev/null || echo "starting")"
  if [[ "$STATUS" == "healthy" ]]; then
    HEALTHY=true
    break
  fi
  sleep 2
done

if [[ "$HEALTHY" != "true" ]]; then
  echo "ERROR: $WEB_CONTAINER failed healthcheck! Initiating automatic rollback..." >&2
  if [[ -n "$PREVIOUS_IMAGE" ]]; then
    APP_IMAGE="$PREVIOUS_IMAGE" TOOLS_IMAGE="$TOOLS_IMAGE" docker compose "${COMPOSE_ARGS[@]}" up -d --no-build web
    echo "[deploy] Rolled back to $PREVIOUS_IMAGE." >&2
  fi
  exit 1
fi

echo "[deploy] $ENVIRONMENT successfully deployed and healthy ($NEW_IMAGE)."
