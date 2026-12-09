#!/usr/bin/env bash
# =============================================================================
# MSP AI WORKSPACE — One-Command Local Docker Stack Launcher
# Works BOTH with `docker compose` (v2) AND plain `docker` CLI fallback!
# Pass `--with-gui` to also launch Adminer DB browser at http://localhost:8080
# =============================================================================
set -euo pipefail

cd "$(dirname "$0")/.."

WITH_GUI=false
if [ "${1:-}" = "--with-gui" ]; then
  WITH_GUI=true
fi

if [ ! -f .env ]; then
  echo "📝 Creating .env from .env.example..."
  cp .env.example .env
fi

# Load .env variables cleanly for host-side interpolation
set -a
# shellcheck disable=SC1091
source .env
set +a

# Prefer docker compose v2 if installed
if docker compose version >/dev/null 2>&1; then
  echo "🐳 Starting MSP Backend + PostgreSQL 16 via docker compose..."
  if [ "$WITH_GUI" = true ]; then
    docker compose --profile tools up -d --build
  else
    docker compose up -d --build
  fi
  echo "✅ Running at http://localhost:${APP_PORT:-3000} (API Health: http://localhost:${APP_PORT:-3000}/api/health)"
  exit 0
fi

echo "ℹ️  docker compose plugin not found — using built-in plain docker CLI..."

NETWORK_NAME="msp-net"
PG_CONTAINER="msp-postgres"
APP_CONTAINER="msp-backend-app"
GUI_CONTAINER="msp-db-adminer"
PG_VOLUME="msp_pg_data"

PG_DB="${POSTGRES_DB:-msp_workspace}"
PG_USER="${POSTGRES_USER:-msp_admin}"
PG_PASS="${POSTGRES_PASSWORD:-msp_local_dev_pass}"
PG_PORT="${POSTGRES_PORT:-5432}"
APP_HOST_PORT="${APP_PORT:-3000}"

docker network inspect "$NETWORK_NAME" >/dev/null 2>&1 || docker network create "$NETWORK_NAME"
docker volume inspect "$PG_VOLUME" >/dev/null 2>&1 || docker volume create "$PG_VOLUME"

if ! docker ps -a --format '{{.Names}}' | grep -qx "$PG_CONTAINER"; then
  echo "🐘 Starting PostgreSQL 16 Alpine..."
  docker run -d \
    --name "$PG_CONTAINER" \
    --network "$NETWORK_NAME" \
    --restart unless-stopped \
    --memory 256m \
    -p "${PG_PORT}:5432" \
    -e "POSTGRES_DB=${PG_DB}" \
    -e "POSTGRES_USER=${PG_USER}" \
    -e "POSTGRES_PASSWORD=${PG_PASS}" \
    -v "$PG_VOLUME:/var/lib/postgresql/data" \
    -v "$PWD/backend/db/migrations/001_initial_schema.sql:/docker-entrypoint-initdb.d/01_schema.sql:ro" \
    -v "$PWD/backend/db/migrations/002_configurable_project_branches.sql:/docker-entrypoint-initdb.d/02_branches.sql:ro" \
    -v "$PWD/backend/db/seed/001_seed.sql:/docker-entrypoint-initdb.d/03_seed.sql:ro" \
    postgres:16-alpine \
    postgres -c shared_buffers=64MB -c effective_cache_size=192MB -c max_connections=50
else
  docker start "$PG_CONTAINER" >/dev/null
fi

echo "⏳ Waiting for PostgreSQL to become ready..."
for _ in $(seq 1 30); do
  if docker exec "$PG_CONTAINER" pg_isready -U "$PG_USER" -d "$PG_DB" >/dev/null 2>&1; then
    echo "✅ PostgreSQL is healthy!"
    break
  fi
  sleep 1
done

echo "🏗️  Building optimized MSP Backend Docker image..."
docker build -t msp-ai-workspace:latest .

docker rm -f "$APP_CONTAINER" >/dev/null 2>&1 || true
echo "🚀 Starting MSP Backend Container on port ${APP_HOST_PORT}..."
docker run -d \
  --name "$APP_CONTAINER" \
  --network "$NETWORK_NAME" \
  --restart unless-stopped \
  --memory 512m \
  --env-file .env \
  -p "${APP_HOST_PORT}:3000" \
  -e NODE_ENV=production \
  -e "DATABASE_URL=postgresql://${PG_USER}:${PG_PASS}@${PG_CONTAINER}:5432/${PG_DB}" \
  msp-ai-workspace:latest

if [ "$WITH_GUI" = true ]; then
  docker rm -f "$GUI_CONTAINER" >/dev/null 2>&1 || true
  echo "🖥️  Starting Adminer DB GUI on http://localhost:8080..."
  docker run -d \
    --name "$GUI_CONTAINER" \
    --network "$NETWORK_NAME" \
    --restart unless-stopped \
    --memory 64m \
    -p 8080:8080 \
    -e "ADMINER_DEFAULT_SERVER=${PG_CONTAINER}" \
    adminer:4.8.1-standalone >/dev/null
fi

echo ""
echo "✅ MSP Backend + PostgreSQL 16 are UP!"
echo "   Web UI:     http://localhost:${APP_HOST_PORT}"
echo "   API Health: http://localhost:${APP_HOST_PORT}/api/health"
echo "   Postgres:   postgresql://${PG_USER}:${PG_PASS}@localhost:${PG_PORT}/${PG_DB}"
if [ "$WITH_GUI" = true ]; then
  echo "   DB GUI:     http://localhost:8080 (Server: ${PG_CONTAINER}, User: ${PG_USER}, DB: ${PG_DB})"
fi
