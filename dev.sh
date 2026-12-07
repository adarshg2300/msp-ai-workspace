#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$PWD/.tools/node/bin:$PATH"
export PLAYWRIGHT_BROWSERS_PATH="$PWD/.playwright-browsers"

if [ "${1:-dev}" = "start" ]; then
  npm run build && npm start
elif [ "${1:-dev}" = "test" ]; then
  npm run typecheck && npm test && npm run test:e2e
else
  npm run dev
fi
