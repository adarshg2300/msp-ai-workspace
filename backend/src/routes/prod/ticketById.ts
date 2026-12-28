import { assertAuthorized } from '@/domain/permissions/rbac';
import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { assignTicketRepository, deleteTicket } from '@/server/repositories/mspRepository';

export const dynamic = 'force-dynamic';

export async function PATCH_REPOSITORY(
  request: Request,
  context: { params: { id: string } }
) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'ticket:create', 'assign ticket repository');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  let body: { repositoryId?: string };
  try {
    body = (await request.json()) as { repositoryId?: string };
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  if (!body.repositoryId?.trim()) {
    return errorJson('VALIDATION_ERROR', 'repositoryId is required.', 400);
  }

  try {
    const res = await assignTicketRepository(
      auth.ctx.tenantId,
      context.params.id,
      body.repositoryId.trim(),
      auth.ctx.actor
    );
    if (!res.ok) {
      return errorJson(res.code, res.message, res.status);
    }
    return okJson({ ticket: res.ticket, repository: res.repository });
  } catch (err) {
    return errorJson(
      'ASSIGN_REPO_FAILED',
      err instanceof Error ? err.message : 'Failed to assign ticket repository',
      500
    );
  }
}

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
