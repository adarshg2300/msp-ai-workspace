import type { WorkflowState } from '@/domain/models/types';
import { assertAuthorized } from '@/domain/permissions/rbac';
import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import {
  applyProjectAiOverride,
  decideApprovalRecord,
  getTicketDetail,
  hasAiConfigUpdates,
  listApprovals,
  type EscalationAiConfigInput,
} from '@/server/repositories/mspRepository';
import { scheduleTicketAutoRun } from '@/server/workflow/autoRunner';
import { distillKnowledgeFromApprovalRejection } from '@/server/ai/projectMemory';

export const dynamic = 'force-dynamic';

const VALID_DECISIONS = new Set(['Approved', 'Rejected', 'Info Requested']);

export async function POST(
  request: Request,
  context: { params: { id: string } }
) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  let body: {
    decision?: 'Approved' | 'Rejected' | 'Info Requested';
    reason?: string;
    retryState?: WorkflowState;
    aiConfig?: EscalationAiConfigInput;
  };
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
    let projectUpdated = false;
    if (body.decision === 'Approved' && hasAiConfigUpdates(body.aiConfig)) {
      const perm = assertAuthorized(
        auth.ctx.role,
        'settings:edit',
        'update project AI model/API configuration'
      );
      if (!perm.allowed) {
        return errorJson('FORBIDDEN', perm.reason, 403);
      }
      const approval = (await listApprovals(auth.ctx.tenantId)).find(
        (a) => a.id === context.params.id
      );
      if (approval) {
        const detail = await getTicketDetail(auth.ctx.tenantId, approval.ticketId).catch(() => null);
        if (detail?.ticket.projectId) {
          const updatedProj = await applyProjectAiOverride(
            auth.ctx.tenantId,
            detail.ticket.projectId,
            body.aiConfig
          );
          projectUpdated = Boolean(updatedProj);
        }
      }
    }

    const result = await decideApprovalRecord(auth.ctx.tenantId, context.params.id, {
      decision: body.decision,
      reason: body.reason.trim(),
      actor: auth.ctx.actor,
      role: auth.ctx.role,
      retryState: body.retryState,
    });
    if (!result.ok) {
      return errorJson(result.code, result.message, result.status);
    }

    if (body.decision === 'Rejected') {
      const rejectedDetail = await getTicketDetail(
        auth.ctx.tenantId,
        result.approval.ticketId
      ).catch(() => null);
      if (rejectedDetail?.ticket.projectId) {
        await distillKnowledgeFromApprovalRejection({
          tenantId: auth.ctx.tenantId,
          projectId: rejectedDetail.ticket.projectId,
          ticketKey: rejectedDetail.ticket.ticketKey,
          ticketTitle: rejectedDetail.ticket.title,
          reason: body.reason.trim(),
          actor: auth.ctx.actor,
          relatedFiles: rejectedDetail.ticket.relevantModules || [],
        }).catch(() => 0);
      }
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
        [
          'ANALYZING',
          'READY_FOR_DEV',
          'DEVELOPING',
          'TESTING',
          'IN_REVIEW',
          'VERIFIED',
          'MERGING',
        ].includes(detail.ticket.state)
      ) {
        await scheduleTicketAutoRun(auth.ctx.tenantId, detail.ticket.id, {
          actor: auth.ctx.actor,
        });
      }
    }

    return okJson({ approval: result.approval, projectUpdated });
  } catch (err) {
    return errorJson(
      'APPROVAL_DECISION_FAILED',
      err instanceof Error ? err.message : 'Failed to record approval decision',
      500
    );
  }
}
