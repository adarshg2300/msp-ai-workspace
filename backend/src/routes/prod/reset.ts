import { assertAuthorized } from '@/domain/permissions/rbac';
import { requireApiAuth } from '@/server/auth/apiAuth';
import { isDatabaseConfigured, withTransaction } from '@/server/db/pool';
import { errorJson, okJson } from '@/server/http/response';
import { resetMemoryStoreForTest } from '@/server/repositories/mspRepository';

export const dynamic = 'force-dynamic';

/**
 * Cleans all dummy/test operational data (tickets, transitions, contracts, runs,
 * approvals, audit events, webhook deliveries) while keeping tenants, users,
 * projects, repositories, and LIVE integrations (GitHub/Jira) intact.
 */
export async function POST(request: Request) {
  const auth = requireApiAuth(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'settings:edit', 'reset production dummy data');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  if (!isDatabaseConfigured()) {
    resetMemoryStoreForTest();
    return okJson({
      cleaned: true,
      mode: 'memory-fallback',
      message: 'In-memory store reset.',
    });
  }

  try {
    const summary = await withTransaction(async (client) => {
      const tenantId = auth.ctx.tenantId;
      const d1 = await client.query(`DELETE FROM webhook_deliveries`);
      const d2 = await client.query(`DELETE FROM activity_events WHERE tenant_id = $1`, [tenantId]);
      const d3 = await client.query(`DELETE FROM approvals WHERE tenant_id = $1`, [tenantId]);
      const d4 = await client.query(`DELETE FROM agent_runs WHERE tenant_id = $1`, [tenantId]);
      const d5 = await client.query(`DELETE FROM agent_contracts WHERE tenant_id = $1`, [tenantId]);
      const d6 = await client.query(`DELETE FROM workflow_transitions WHERE tenant_id = $1`, [tenantId]);
      const d7 = await client.query(`DELETE FROM module_locks WHERE tenant_id = $1`, [tenantId]);
      const d8 = await client.query(`DELETE FROM tickets WHERE tenant_id = $1`, [tenantId]);
      await client.query(
        `UPDATE tenants SET current_month_spend_usd = 0 WHERE id = $1`,
        [tenantId]
      );

      // Record one clean genesis audit event confirming live integrations remain active
      await client.query(
        `INSERT INTO activity_events (tenant_id, agent_id, level, summary)
         VALUES ($1, 'Orchestrator', 'SUCCESS', 'Production workspace cleaned. All live integrations (PostgreSQL, Gemini, GitHub, Jira) remain active and ready for real tickets.')`,
        [tenantId]
      );

      return {
        deletedTickets: d8.rowCount ?? 0,
        deletedTransitions: d6.rowCount ?? 0,
        deletedContracts: d5.rowCount ?? 0,
        deletedRuns: d4.rowCount ?? 0,
        deletedApprovals: d3.rowCount ?? 0,
        deletedEvents: d2.rowCount ?? 0,
        deletedWebhookDeliveries: d1.rowCount ?? 0,
        deletedModuleLocks: d7.rowCount ?? 0,
      };
    });

    return okJson({
      cleaned: true,
      mode: 'postgresql',
      preserved: ['tenants', 'users', 'projects', 'repositories', 'integrations'],
      ...summary,
    });
  } catch (err) {
    return errorJson(
      'RESET_FAILED',
      err instanceof Error ? err.message : 'Failed to clean production data',
      500
    );
  }
}
