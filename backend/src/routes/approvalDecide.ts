import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { decideApprovalRecord } from '@/server/repositories/mspRepository';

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
    return okJson({ approval: result.approval });
  } catch (err) {
    return errorJson(
      'APPROVAL_DECISION_FAILED',
      err instanceof Error ? err.message : 'Failed to record approval decision',
      500
    );
  }
}
