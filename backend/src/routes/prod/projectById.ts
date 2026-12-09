import type { ProjectIntegrationConfig } from '@/domain/models/types';
import { assertAuthorized } from '@/domain/permissions/rbac';
import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import {
  deleteProject,
  updateProjectIntegration,
} from '@/server/repositories/mspRepository';

export const dynamic = 'force-dynamic';

export async function PATCH(
  request: Request,
  context: { params: { id: string } }
) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'settings:edit', 'update project integrations');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  let body: { integrationConfig?: Partial<ProjectIntegrationConfig> };
  try {
    body = await request.json();
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  try {
    const updated = await updateProjectIntegration(
      auth.ctx.tenantId,
      context.params.id,
      body.integrationConfig ?? {}
    );
    if (!updated) {
      return errorJson('NOT_FOUND', `Project "${context.params.id}" not found.`, 404);
    }
    return okJson({ project: updated });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to update project integrations';
    const lower = msg.toLowerCase();
    const isValidation =
      lower.includes('working target branch') ||
      lower.includes('must use https') ||
      lower.includes('private') ||
      lower.includes('not allowed') ||
      lower.includes('invalid');
    const isMissingVaultKey = msg.includes('MSP_ENCRYPTION_KEY');
    return errorJson(
      isValidation
        ? 'INVALID_PROJECT_CONFIG'
        : isMissingVaultKey
        ? 'VAULT_KEY_MISSING'
        : 'UPDATE_PROJECT_FAILED',
      msg,
      isValidation ? 400 : 500
    );
  }
}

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
    return okJson({
      deleted: true,
      id: res.id ?? context.params.id,
      projectKey: res.projectKey,
      name: res.name,
    });
  } catch (err) {
    return errorJson(
      'DELETE_PROJECT_FAILED',
      err instanceof Error ? err.message : 'Failed to delete project',
      500
    );
  }
}
