import type { WorkflowState } from '@/domain/models/types';
import { assertAuthorized } from '@/domain/permissions/rbac';
import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import {
  hasAiConfigUpdates,
  retryEscalatedTicket,
  type EscalationAiConfigInput,
} from '@/server/repositories/mspRepository';
import { scheduleTicketAutoRun } from '@/server/workflow/autoRunner';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { params: { id: string } }
) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const controlPerm = assertAuthorized(
    auth.ctx.role,
    'workflow:control',
    'retry escalated ticket'
  );
  if (!controlPerm.allowed) {
    return errorJson('FORBIDDEN', controlPerm.reason, 403);
  }

  let body: {
    reason?: string;
    retryState?: WorkflowState;
    aiConfig?: EscalationAiConfigInput;
    autoStart?: boolean;
  } = {};
  try {
    const raw = await request.text();
    if (raw.trim()) body = JSON.parse(raw);
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  if (hasAiConfigUpdates(body.aiConfig)) {
    const settingsPerm = assertAuthorized(
      auth.ctx.role,
      'settings:edit',
      'update project AI model/API configuration'
    );
    if (!settingsPerm.allowed) {
      return errorJson('FORBIDDEN', settingsPerm.reason, 403);
    }
  }

  try {
    const result = await retryEscalatedTicket(auth.ctx.tenantId, context.params.id, {
      actor: auth.ctx.actor,
      role: auth.ctx.role,
      reason: body.reason,
      retryState: body.retryState,
      aiConfig: body.aiConfig,
    });
    if (!result.ok) {
      return errorJson(result.code, result.message, result.status);
    }

    const autoRunRes =
      body.autoStart !== false && result.ticket.aiEligible
        ? await scheduleTicketAutoRun(auth.ctx.tenantId, result.ticket.id, {
            actor: auth.ctx.actor,
          })
        : { started: false, autoRun: undefined };

    return okJson({
      ticket: result.ticket,
      resumedState: result.resumedState,
      projectUpdated: result.projectUpdated,
      autoStarted: autoRunRes.started,
      autoRun: autoRunRes.autoRun ?? null,
    });
  } catch (err) {
    return errorJson(
      'TICKET_RETRY_FAILED',
      err instanceof Error ? err.message : 'Failed to retry ticket',
      500
    );
  }
}
