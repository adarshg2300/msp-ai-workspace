import { assertAuthorized } from '@/domain/permissions/rbac';
import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { deleteTicket } from '@/server/repositories/mspRepository';

export const dynamic = 'force-dynamic';

export async function DELETE(
  request: Request,
  context: { params: { id: string } }
) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'ticket:create', 'delete production ticket');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  try {
    const res = await deleteTicket(auth.ctx.tenantId, context.params.id);
    if (!res.deleted) {
      return errorJson('NOT_FOUND', `Ticket "${context.params.id}" not found.`, 404);
    }
    return okJson({ deleted: true, id: context.params.id });
  } catch (err) {
    return errorJson(
      'DELETE_TICKET_FAILED',
      err instanceof Error ? err.message : 'Failed to delete ticket',
      500
    );
  }
}
