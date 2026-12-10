import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { decideApprovalRecord, getTicketDetail } from '@/server/repositories/mspRepository';
import { scheduleTicketAutoRun } from '@/server/workflow/autoRunner';

export const dynamic = 'force-dynamic';

const VALID_DECISIONS = new Set(['Approved', 'Rejected', 'Info Requested']);

export async function POST(
  request: Request,
  context: { params: { id: string } }
) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  let body: { decision?: 'Approved' | 'Rejected' | 'Info Requested'; reason?: string };
  try {
    body = await request.json();
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  if (!body.decision || !VALID_DECISIONS.has(body.decision) || !body.reason?.trim()) {
    return errorJson(
      'VALIDATION_ERROR',
      'decision (Approved|Rejected|Info Requested) and reason are required.',
      400
    );
  }

  try {
    const result = await decideApprovalRecord(auth.ctx.tenantId, context.params.id, {
      decision: body.decision,
      reason: body.reason.trim(),
      actor: auth.ctx.actor,
      role: auth.ctx.role,
    });
    if (!result.ok) {
      return errorJson(result.code, result.message, result.status);
    }

    if (body.decision === 'Approved') {
      const detail = await getTicketDetail(auth.ctx.tenantId, result.approval.ticketId).catch(
        () => null
      );
      const hasPending = Boolean(detail?.approvals.some((a) => a.status === 'Pending'));
      if (
        detail &&
        !hasPending &&
        detail.ticket.aiEligible &&
        ['READY_FOR_DEV', 'DEVELOPING', 'VERIFIED'].includes(detail.ticket.state)
      ) {
        await scheduleTicketAutoRun(auth.ctx.tenantId, detail.ticket.id, {
          actor: auth.ctx.actor,
        });
      }
    }

    return okJson({ approval: result.approval });
  } catch (err) {
    return errorJson(
      'APPROVAL_DECISION_FAILED',
      err instanceof Error ? err.message : 'Failed to record approval decision',
      500
    );
  }
}
