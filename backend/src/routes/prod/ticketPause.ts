import { assertAuthorized } from '@/domain/permissions/rbac';
import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { pauseTicketAutoRun } from '@/server/workflow/autoRunner';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { params: { id: string } }
) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'workflow:control', 'pause production workflow');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  const snapshot = await pauseTicketAutoRun(context.params.id, auth.ctx.tenantId);
  return okJson({
    paused: Boolean(snapshot),
    autoRun: snapshot,
  });
}
