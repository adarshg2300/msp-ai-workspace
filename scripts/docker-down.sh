#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if docker compose version >/dev/null 2>&1; then
  docker compose --profile tools down
else
  docker stop msp-backend-app msp-db-adminer msp-postgres 2>/dev/null || true
  docker rm msp-backend-app msp-db-adminer 2>/dev/null || true
fi
echo "🛑 MSP Docker stack stopped cleanly (PostgreSQL data volume preserved)."
