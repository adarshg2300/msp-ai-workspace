import { getActiveAiProvider } from '@/server/ai/provider';
import { checkDatabaseHealth } from '@/server/db/pool';
import { okJson } from '@/server/http/response';

export const dynamic = 'force-dynamic';

export async function GET() {
  const database = await checkDatabaseHealth();

  return okJson({
    service: 'msp-ai-workspace',
    status: database.mode === 'postgresql' && !database.connected ? 'degraded' : 'healthy',
    database,
    aiProvider: getActiveAiProvider(),
    architecture: {
      framework: 'Next.js 14 App Router + PostgreSQL 16',
      agents: ['A1', 'A2', 'A3', 'A4', 'A5'],
      orchestration: 'Deterministic state machine (Temporal-ready)',
      mergePolicy: 'AI merges to develop only; master requires human approval',
      loopCap: 3,
    },
    endpoints: [
      'GET /api/health',
      'GET /api/agents',
      'GET /api/projects',
      'POST /api/projects',
      'GET /api/tickets',
      'POST /api/tickets',
      'GET /api/tickets/:id',
      'POST /api/tickets/:id/transition',
      'POST /api/tickets/:id/contracts',
      'GET /api/approvals',
      'POST /api/approvals/:id/decide',
      'GET /api/audit',
      'GET /api/budget',
      'POST /api/contracts/validate',
      'POST /api/webhooks/jira',
      'POST /api/webhooks/github',
    ],
  });
}
