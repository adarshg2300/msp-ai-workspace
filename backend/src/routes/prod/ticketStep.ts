import type { RawClarificationAttachment } from '@/server/ai/documentExtractor';
import { assertAuthorized } from '@/domain/permissions/rbac';
import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { executeProdTicketStep } from '@/server/workflow/stepExecutor';

interface StepRequestBody {
  clarificationAnswers?: Record<string, string>;
  clarificationAttachments?: RawClarificationAttachment[];
  clarificationLinks?: string[];
  additionalNotes?: string;
  saveAsProjectRule?: boolean;
  selectedRepositoryId?: string;
}

export async function POST(
  request: Request,
  context: { params: { id: string } }
) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'workflow:control', 'execute production workflow step');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  let body: StepRequestBody = {};
  try {
    body = (await request.json()) as StepRequestBody;
  } catch {
    body = {};
  }

  const result = await executeProdTicketStep({
    tenantId: auth.ctx.tenantId,
    ticketIdOrKey: context.params.id,
    actor: auth.ctx.actor,
    clarificationAnswers: body.clarificationAnswers,
    clarificationAttachments: body.clarificationAttachments,
    clarificationLinks: body.clarificationLinks,
    additionalNotes: body.additionalNotes,
    saveAsProjectRule: body.saveAsProjectRule,
    selectedRepositoryId: body.selectedRepositoryId,
  });

  if (!result.ok) {
    return errorJson(result.code, result.message, result.status);
  }

  return okJson(result.data);
}
