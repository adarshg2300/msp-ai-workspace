import { assertAuthorized } from '@/domain/permissions/rbac';
import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { executeProdTicketStep } from '@/server/workflow/stepExecutor';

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

  let body: { clarificationAnswers?: Record<string, string> } = {};
  try {
    body = (await request.json()) as { clarificationAnswers?: Record<string, string> };
  } catch {
    body = {};
  }

  const result = await executeProdTicketStep({
    tenantId: auth.ctx.tenantId,
    ticketIdOrKey: context.params.id,
    actor: auth.ctx.actor,
    clarificationAnswers: body.clarificationAnswers,
  });

  if (!result.ok) {
    return errorJson(result.code, result.message, result.status);
  }

  return okJson(result.data);
}
