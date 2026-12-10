import { assertAuthorized } from '@/domain/permissions/rbac';
import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { transitionTicketState } from '@/server/repositories/mspRepository';
import { cancelTicketAutoRun } from '@/server/workflow/autoRunner';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { params: { id: string } }
) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'workflow:control', 'stop production workflow');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  let body: { reason?: string } = {};
  try {
    body = (await request.json()) as { reason?: string };
  } catch {
    body = {};
  }

  try {
    await cancelTicketAutoRun(context.params.id, auth.ctx.tenantId);
    const result = await transitionTicketState(auth.ctx.tenantId, context.params.id, {
      toState: 'STOPPED',
      reason: body.reason?.trim() || `Workflow stopped manually by ${auth.ctx.actor}.`,
      actor: auth.ctx.actor,
      agentId: null,
    });

    if (!result.ok) {
      return errorJson(result.code, result.message, result.status);
    }

    return okJson({ ticket: result.ticket });
  } catch (err) {
    return errorJson(
      'STOP_WORKFLOW_FAILED',
      err instanceof Error ? err.message : 'Failed to stop workflow',
      500
    );
  }
}
