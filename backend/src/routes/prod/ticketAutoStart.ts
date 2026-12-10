import { assertAuthorized } from '@/domain/permissions/rbac';
import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { getTicketDetail } from '@/server/repositories/mspRepository';
import { scheduleTicketAutoRun } from '@/server/workflow/autoRunner';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { params: { id: string } }
) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'workflow:control', 'auto-start production workflow');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  const detail = await getTicketDetail(auth.ctx.tenantId, context.params.id);
  if (!detail) {
    return errorJson('NOT_FOUND', `Ticket "${context.params.id}" not found.`, 404);
  }

  const runRes = await scheduleTicketAutoRun(auth.ctx.tenantId, detail.ticket.id, {
    actor: auth.ctx.actor,
  });

  if (!runRes.started) {
    return okJson({
      started: false,
      alreadyRunning: false,
      reason: runRes.reason ?? 'not_eligible',
      ticket: detail.ticket,
      autoRun: runRes.autoRun ?? null,
    });
  }

  return okJson({
    started: true,
    alreadyRunning: runRes.alreadyRunning,
    ticket: detail.ticket,
    autoRun: runRes.autoRun ?? null,
  });
}
