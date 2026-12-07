import { assertAuthorized } from '@/domain/permissions/rbac';
import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { deleteProject } from '@/server/repositories/mspRepository';

export const dynamic = 'force-dynamic';

export async function DELETE(
  request: Request,
  context: { params: { id: string } }
) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'settings:edit', 'delete production project');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  try {
    const res = await deleteProject(auth.ctx.tenantId, context.params.id);
    if (!res.deleted) {
      return errorJson('NOT_FOUND', `Project "${context.params.id}" not found.`, 404);
    }
    return okJson({ deleted: true, id: context.params.id });
  } catch (err) {
    return errorJson(
      'DELETE_PROJECT_FAILED',
      err instanceof Error ? err.message : 'Failed to delete project',
      500
    );
  }
}
