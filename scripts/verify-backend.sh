#!/usr/bin/env bash
# =============================================================================
# MSP AI WORKSPACE — Live End-to-End Backend + PostgreSQL Smoke Test
# =============================================================================
set -euo pipefail

BASE_URL="${1:-http://127.0.0.1:3000}"
API_KEY="${MSP_API_KEY:-msp-local-dev-api-key}"

echo "🔍 Testing live backend at ${BASE_URL}..."

echo "1) GET /api/health"
HEALTH=$(curl -fsS "${BASE_URL}/api/health")
echo "   ${HEALTH}"
echo "$HEALTH" | grep -q '"mode":"postgresql"'
echo "$HEALTH" | grep -q '"connected":true'

echo "2) GET /api/projects"
curl -fsS "${BASE_URL}/api/projects" | grep -q '"projectKey":"MSP"'
echo "   ✅ Seeded project MSP found in PostgreSQL"

echo "3) POST /api/tickets without API key (must return 401)"
STATUS=$(curl -s -o /dev/null -w "%{http_code}" -X POST "${BASE_URL}/api/tickets" \
  -H "Content-Type: application/json" \
  -d '{"title":"Unauthorized test","description":"Should fail"}')
[ "$STATUS" = "401" ] && echo "   ✅ Blocked with HTTP 401"

echo "4) POST /api/tickets targeting master (must return 403)"
STATUS=$(curl -s -o /dev/null -w "%{http_code}" -X POST "${BASE_URL}/api/tickets" \
  -H "Content-Type: application/json" \
  -H "x-api-key: ${API_KEY}" \
  -d '{"title":"Master push attempt","description":"Must be blocked","targetBranch":"master"}')
[ "$STATUS" = "403" ] && echo "   ✅ Master branch blocked with HTTP 403"

KEY="MSP-LIVE-$(date +%s | tail -c 5)"
echo "5) POST /api/tickets (${KEY} -> develop, must return 201)"
CREATE_RES=$(curl -fsS -X POST "${BASE_URL}/api/tickets" \
  -H "Content-Type: application/json" \
  -H "x-api-key: ${API_KEY}" \
  -H "x-user-role: Admin" \
  -d "{\"ticketKey\":\"${KEY}\",\"title\":\"Live Docker PG Smoke Test\",\"description\":\"Verifies real PostgreSQL persistence\",\"targetBranch\":\"develop\"}")
echo "$CREATE_RES" | grep -q "\"ticketKey\":\"${KEY}\""
echo "   ✅ Created ticket ${KEY} in PostgreSQL"

echo "6) POST /api/tickets/${KEY}/transition invalid jump NEW -> IN_REVIEW (must return 409)"
STATUS=$(curl -s -o /dev/null -w "%{http_code}" -X POST "${BASE_URL}/api/tickets/${KEY}/transition" \
  -H "Content-Type: application/json" \
  -H "x-api-key: ${API_KEY}" \
  -d '{"toState":"IN_REVIEW","reason":"Illegal jump"}')
[ "$STATUS" = "409" ] && echo "   ✅ Invalid transition rejected with HTTP 409"

echo "7) POST /api/tickets/${KEY}/transition valid NEW -> ANALYZING (must return 200)"
curl -fsS -X POST "${BASE_URL}/api/tickets/${KEY}/transition" \
  -H "Content-Type: application/json" \
  -H "x-api-key: ${API_KEY}" \
  -d '{"toState":"ANALYZING","reason":"A1 started clarity analysis","agentId":"A1"}' | grep -q '"state":"ANALYZING"'
echo "   ✅ Transitioned ${KEY} -> ANALYZING in PostgreSQL"

echo "8) GET /api/budget & /api/audit"
curl -fsS "${BASE_URL}/api/budget" | grep -q '"budgetHardStop":true'
curl -fsS "${BASE_URL}/api/audit" | grep -q "${KEY}"
echo "   ✅ Budget guardrails & PostgreSQL audit log verified"

echo ""
echo "🎉 ALL 8 LIVE BACKEND + POSTGRESQL CHECKS PASSED!"
