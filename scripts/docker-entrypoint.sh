#!/bin/sh
set -e

export BACKEND_PORT="${BACKEND_PORT:-4000}"
export PORT="${PORT:-3000}"
export HOSTNAME="0.0.0.0"

if [ -n "${DATABASE_URL:-}" ] && [ -f /app/backend/scripts/migrate.mjs ]; then
  echo "[msp-container] Applying pending PostgreSQL migrations..."
  node /app/backend/scripts/migrate.mjs || echo "[msp-container] Migration script warning (non-fatal; runtime schema safeguard active)"
fi

echo "[msp-container] Starting standalone backend on :${BACKEND_PORT}..."
node /app/backend/dist/server.cjs &
BACKEND_PID=$!

# Wait briefly for backend health before launching frontend server
i=0
while [ "$i" -lt 30 ]; do
  if wget -q --spider "http://127.0.0.1:${BACKEND_PORT}/api/health" 2>/dev/null; then
    echo "[msp-container] Backend healthy on :${BACKEND_PORT}"
    break
  fi
  i=$((i + 1))
  sleep 0.5
done

echo "[msp-container] Starting frontend server on :${PORT}..."
if [ -f /app/frontend-server/frontend/server.js ]; then
  exec node /app/frontend-server/frontend/server.js
else
  exec node /app/frontend-server/server.js
fi
