import { getActiveAiProvider } from '@/server/ai/provider';
import { checkDatabaseHealth } from '@/server/db/pool';
import { okJson } from '@/server/http/response';
import { getJiraAutoSyncStatus } from '@/server/jira/syncService';
import { getBuildInfo } from '@/server/runtime/buildInfo';

export async function GET(): Promise<Response> {
  const database = await checkDatabaseHealth();
  const build = getBuildInfo();

  return okJson({
    service: 'msp-ai-workspace-backend',
    status: database.mode === 'postgresql' && !database.connected ? 'degraded' : 'healthy',
    version: build.version,
    renderCommit: build.commit,
    build,
    database,
    aiProvider: getActiveAiProvider(),
    jiraAutoSync: getJiraAutoSyncStatus(),
    architecture: {
      framework: 'Standalone Node.js Backend API + PostgreSQL 16 (Decoupled from Frontend)',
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
      'GET /api/prod/status',
      'POST /api/prod/tickets/sync-jira',
      'POST /api/prod/tickets/:id/step',
      'POST /api/prod/tickets/:id/auto-start',
      'POST /api/prod/tickets/:id/pause',
      'POST /api/prod/tickets/:id/retry',
      'POST /api/prod/tickets/:id/stop',
      'POST /api/webhooks/jira',
      'POST /api/webhooks/github',
      'POST /api/webhooks/gitlab',
    ],
  });
}
