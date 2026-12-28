import type { AgentId } from '@/domain/models/types';
import { getActiveAiProvider, selectOptimizedModel } from '@/server/ai/provider';
import { extractRequestContext } from '@/server/auth/apiAuth';
import { checkDatabaseHealth, dbQuery, isDatabaseConfigured } from '@/server/db/pool';
import { errorJson, okJson } from '@/server/http/response';
import { getJiraAutoSyncStatus } from '@/server/jira/syncService';
import {
  getTenantBudget,
  listAgentRuns,
  listApprovals,
  listAuditEvents,
  listContractsForTenant,
  listProjects,
  listTickets,
  listTransitionsForTenant,
  type DbAgentRunRecord,
  type DbContractRecord,
  type DbTransitionRecord,
} from '@/server/repositories/mspRepository';
import { getBuildInfo } from '@/server/runtime/buildInfo';
import { getVaultSecurityStatus } from '@/server/security/secretVault';
import { getAutoRunSnapshots } from '@/server/workflow/autoRunner';

export const dynamic = 'force-dynamic';

/**
 * Exposes live, non-secret production integration health + ALL real PostgreSQL entities
 * (projects, tickets with transitions/contracts/agentRuns, approvals, audit events, budget)
 * so every page in Production Mode reflects 100% real live data with zero dummy data.
 */
export async function GET(request: Request) {
  try {
    const ctx = extractRequestContext(request);
    const database = await checkDatabaseHealth();
    const security = getVaultSecurityStatus();
    const aiProvider = getActiveAiProvider();

    const envAiConfigured =
      (aiProvider === 'gemini' && Boolean(process.env.GEMINI_API_KEY?.trim())) ||
      (aiProvider === 'groq' && Boolean(process.env.GROQ_API_KEY?.trim())) ||
      (aiProvider === 'anthropic' && Boolean(process.env.ANTHROPIC_API_KEY?.trim()));

    const agentModels: Record<AgentId, string> = {
      A1: selectOptimizedModel(aiProvider, 'A1', 'medium'),
      A2: selectOptimizedModel(aiProvider, 'A2', 'medium'),
      A3: selectOptimizedModel(aiProvider, 'A3', 'medium'),
      A4: selectOptimizedModel(aiProvider, 'A4', 'medium'),
      A5: selectOptimizedModel(aiProvider, 'A5', 'low'),
    };

    const githubOrg = (process.env.GITHUB_ORG || '').trim();
    const githubRepo = (process.env.GITHUB_REPO || '').trim();
    const envGithubConnected = Boolean(githubOrg && githubRepo && process.env.GITHUB_TOKEN?.trim());
    const envGithubWebhookConfigured = Boolean(process.env.GITHUB_WEBHOOK_SECRET?.trim());

    const jiraSiteUrl = (process.env.JIRA_BASE_URL || '').trim();
    const envJiraConnected = Boolean(
      jiraSiteUrl && process.env.JIRA_EMAIL?.trim() && process.env.JIRA_API_TOKEN?.trim()
    );
    const envJiraWebhookConfigured = Boolean(process.env.JIRA_WEBHOOK_SECRET?.trim());

    const [projects, tickets, events, approvals, agentRuns, transitions, contracts, budget] =
      await Promise.all([
        listProjects(ctx.tenantId),
        listTickets(ctx.tenantId, { limit: 100 }),
        listAuditEvents(ctx.tenantId, 100),
        listApprovals(ctx.tenantId),
        listAgentRuns(ctx.tenantId, 150),
        listTransitionsForTenant(ctx.tenantId, 500),
        listContractsForTenant(ctx.tenantId, 500),
        getTenantBudget(ctx.tenantId),
      ]);

    const hasProjectAi = projects.some((p) =>
      Boolean(
        p.integrationConfig?.hasAiApiKey ||
          p.integrationConfig?.aiApiKeys?.some((k) => Boolean(k.hasApiKey))
      )
    );
    const hasProjectGithub = projects.some((p) =>
      Boolean(
        p.integrationConfig?.githubRepo &&
          (p.integrationConfig?.hasGithubToken || process.env.GITHUB_TOKEN?.trim())
      )
    );
    const hasProjectGithubWebhook = projects.some((p) =>
      Boolean(p.integrationConfig?.hasGithubWebhookSecret)
    );
    const hasProjectJira = projects.some((p) =>
      Boolean(
        p.integrationConfig?.jiraSiteUrl &&
          p.integrationConfig?.jiraEmail &&
          (p.integrationConfig?.hasJiraApiToken || process.env.JIRA_API_TOKEN?.trim())
      )
    );
    const hasProjectJiraWebhook = projects.some((p) =>
      Boolean(p.integrationConfig?.hasJiraWebhookSecret)
    );

    const aiConfigured = envAiConfigured || hasProjectAi;
    const githubConnected = envGithubConnected || hasProjectGithub;
    const githubWebhookConfigured = envGithubWebhookConfigured || hasProjectGithubWebhook;
    const jiraConnected = envJiraConnected || hasProjectJira;
    const jiraWebhookConfigured = envJiraWebhookConfigured || hasProjectJiraWebhook;

    const transitionsByTicket = new Map<string, DbTransitionRecord[]>();
    for (const tr of transitions) {
      const list = transitionsByTicket.get(tr.ticketId) ?? [];
      list.push(tr);
      transitionsByTicket.set(tr.ticketId, list);
    }

    const contractsByTicket = new Map<string, DbContractRecord[]>();
    for (const ct of contracts) {
      const list = contractsByTicket.get(ct.ticketId) ?? [];
      list.push(ct);
      contractsByTicket.set(ct.ticketId, list);
    }

    const runsByTicket = new Map<string, DbAgentRunRecord[]>();
    for (const run of agentRuns) {
      const list = runsByTicket.get(run.ticketId) ?? [];
      list.push(run);
      runsByTicket.set(run.ticketId, list);
    }

    const hydratedTickets = tickets.map((t) => ({
      ...t,
      transitions: transitionsByTicket.get(t.id) ?? [],
      contracts: contractsByTicket.get(t.id) ?? [],
      agentRuns: runsByTicket.get(t.id) ?? [],
    }));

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
      build: getBuildInfo(),
      database,
      security,
      liveIntegrations: {
        aiProvider,
        aiModel: selectOptimizedModel(aiProvider, 'A1', 'low'),
        aiConfigured,
        agentModels,
        githubOrg,
        githubRepo,
        githubConnected,
        githubWebhookConfigured,
        jiraSiteUrl,
        jiraConnected,
        jiraWebhookConfigured,
        jiraAutoSync: getJiraAutoSyncStatus(hasProjectJira),
        records: integrations,
      },
      budget,
      counts: {
        projects: projects.length,
        tickets: tickets.length,
        approvals: approvals.length,
        pendingApprovals: approvals.filter((a) => a.status === 'Pending').length,
        agentRuns: agentRuns.length,
        events: events.length,
      },
      projects,
      tickets: hydratedTickets,
      approvals,
      agentRuns,
      events,
      autoRunTickets: getAutoRunSnapshots(ctx.tenantId),
    });
  } catch (err) {
    return errorJson(
      'PROD_STATUS_ERROR',
      err instanceof Error ? err.message : 'Failed to load live production status',
      500
    );
  }
}
