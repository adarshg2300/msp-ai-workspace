import { getActiveAiProvider, selectOptimizedModel } from '@/server/ai/provider';
import { extractRequestContext } from '@/server/auth/apiAuth';
import { checkDatabaseHealth, dbQuery, isDatabaseConfigured } from '@/server/db/pool';
import { errorJson, okJson } from '@/server/http/response';
import {
  listAuditEvents,
  listProjects,
  listTickets,
} from '@/server/repositories/mspRepository';

export const dynamic = 'force-dynamic';

/**
 * Exposes live, non-secret production integration health + real PostgreSQL entities
 * so the frontend Prod Mode reflects real connected services without exposing keys.
 */
export async function GET(request: Request) {
  try {
    const ctx = extractRequestContext(request);
    const database = await checkDatabaseHealth();
    const aiProvider = getActiveAiProvider();

    const aiConfigured =
      (aiProvider === 'gemini' && Boolean(process.env.GEMINI_API_KEY?.trim())) ||
      (aiProvider === 'groq' && Boolean(process.env.GROQ_API_KEY?.trim())) ||
      (aiProvider === 'anthropic' && Boolean(process.env.ANTHROPIC_API_KEY?.trim()));

    const githubOrg = (process.env.GITHUB_ORG || '').trim();
    const githubRepo = (process.env.GITHUB_REPO || '').trim();
    const githubConnected = Boolean(githubOrg && githubRepo && process.env.GITHUB_TOKEN?.trim());
    const githubWebhookConfigured = Boolean(process.env.GITHUB_WEBHOOK_SECRET?.trim());

    const jiraSiteUrl = (process.env.JIRA_BASE_URL || '').trim();
    const jiraConnected = Boolean(
      jiraSiteUrl && process.env.JIRA_EMAIL?.trim() && process.env.JIRA_API_TOKEN?.trim()
    );
    const jiraWebhookConfigured = Boolean(process.env.JIRA_WEBHOOK_SECRET?.trim());

    const [projects, tickets, events] = await Promise.all([
      listProjects(ctx.tenantId),
      listTickets(ctx.tenantId, { limit: 100 }),
      listAuditEvents(ctx.tenantId, 100),
    ]);

    let integrations: Array<{
      provider: string;
      name: string;
      connectionState: string;
      webhookHealth: string;
      lastSyncAt: string | null;
    }> = [];

    if (isDatabaseConfigured()) {
      const intRes = await dbQuery(
        `SELECT provider, name, connection_state, webhook_health, last_sync_at
         FROM integrations WHERE tenant_id = $1 ORDER BY provider ASC`,
        [ctx.tenantId]
      ).catch(() => ({ rows: [] as Record<string, unknown>[] }));

      integrations = intRes.rows.map((r) => ({
        provider: String(r.provider),
        name: String(r.name),
        connectionState: String(r.connection_state),
        webhookHealth: String(r.webhook_health),
        lastSyncAt: r.last_sync_at ? new Date(String(r.last_sync_at)).toISOString() : null,
      }));
    }

    return okJson({
      database,
      liveIntegrations: {
        aiProvider,
        aiModel: selectOptimizedModel(aiProvider, 'A1', 'low'),
        aiConfigured,
        githubOrg,
        githubRepo,
        githubConnected,
        githubWebhookConfigured,
        jiraSiteUrl,
        jiraConnected,
        jiraWebhookConfigured,
        records: integrations,
      },
      counts: {
        projects: projects.length,
        tickets: tickets.length,
        events: events.length,
      },
      projects,
      tickets,
      events,
    });
  } catch (err) {
    return errorJson(
      'PROD_STATUS_ERROR',
      err instanceof Error ? err.message : 'Failed to load live production status',
      500
    );
  }
}
