#!/usr/bin/env bash
set -euo pipefail

# F0-08: VPS deployment script invoked via SSH forced-command.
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
  WEB_CONTAINER="santaluzia-staging-web"
  PROJECT_NAME="santaluzia-staging"
else
  COMPOSE_FILES=(-f docker-compose.yml)
  ENV_FILE=".env"
  WEB_CONTAINER="santaluzia-web"
  PROJECT_NAME="santaluzia-prod"
fi

if [[ ! -f "$ENV_FILE" ]]; then
  echo "ERROR: missing env file $ENV_FILE" >&2
  exit 1
fi

# Capture previous image for automatic rollback
PREVIOUS_IMAGE="$(docker inspect --format='{{.Config.Image}}' "$WEB_CONTAINER" 2>/dev/null || true)"
TOOLS_IMAGE="${NEW_IMAGE}-tools"
echo "[deploy] Environment=$ENVIRONMENT PreviousImage=${PREVIOUS_IMAGE:-none} NewImage=$NEW_IMAGE ToolsImage=$TOOLS_IMAGE"

echo "[deploy] Pulling $NEW_IMAGE and $TOOLS_IMAGE..."
docker pull "$NEW_IMAGE"
docker pull "$TOOLS_IMAGE"

echo "[deploy] Ensuring database is up and healthy..."
APP_IMAGE="$NEW_IMAGE" TOOLS_IMAGE="$TOOLS_IMAGE" docker compose -p "$PROJECT_NAME" --env-file "$ENV_FILE" "${COMPOSE_FILES[@]}" up -d db

echo "[deploy] Running forward-only migrations with tools image (migrator role) BEFORE starting new web..."
# Migrations run using DATABASE_MIGRATOR_URL from .env.tools / .env.staging.tools (never present in web)
APP_IMAGE="$NEW_IMAGE" TOOLS_IMAGE="$TOOLS_IMAGE" docker compose -p "$PROJECT_NAME" --env-file "$ENV_FILE" "${COMPOSE_FILES[@]}" \
  --profile tools run --rm tools pnpm db:migrate || {
    echo "ERROR: Migration failed; aborting deploy before switching traffic." >&2
    exit 1
  }

echo "[deploy] Starting new web container..."
APP_IMAGE="$NEW_IMAGE" docker compose -p "$PROJECT_NAME" --env-file "$ENV_FILE" "${COMPOSE_FILES[@]}" up -d --no-build web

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
    APP_IMAGE="$PREVIOUS_IMAGE" docker compose -p "$PROJECT_NAME" --env-file "$ENV_FILE" "${COMPOSE_FILES[@]}" up -d --no-build web
    echo "[deploy] Rolled back to $PREVIOUS_IMAGE." >&2
  fi
  exit 1
fi

echo "[deploy] $ENVIRONMENT successfully deployed and healthy ($NEW_IMAGE)."
