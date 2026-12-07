import type { AgentId, WorkflowState } from '@/domain/models/types';
import { assertAuthorized } from '@/domain/permissions/rbac';
import { requireApiAuth } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { transitionTicketState } from '@/server/repositories/mspRepository';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { params: { id: string } }
) {
  const auth = requireApiAuth(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'workflow:control', 'transition ticket');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  let body: {
    toState?: WorkflowState;
    reason?: string;
    agentId?: AgentId | null;
    idempotencyKey?: string;
  };
  try {
    body = await request.json();
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  if (!body.toState || !body.reason?.trim()) {
    return errorJson('VALIDATION_ERROR', 'toState and reason are required.', 400);
  }

  try {
    const result = await transitionTicketState(auth.ctx.tenantId, context.params.id, {
      toState: body.toState,
      reason: body.reason.trim(),
      actor: auth.ctx.actor,
      agentId: body.agentId ?? null,
      idempotencyKey: body.idempotencyKey,
    });
    if (!result.ok) {
      return errorJson(result.code, result.message, result.status);
    }
    return okJson({ ticket: result.ticket, escalated: Boolean(result.escalated) });
  } catch (err) {
    return errorJson(
      'TRANSITION_FAILED',
      err instanceof Error ? err.message : 'Failed to transition ticket',
      500
    );
  }
}
