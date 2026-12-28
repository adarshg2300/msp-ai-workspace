import type { RepositoryInput } from '@/domain/models/types';
import { assertAuthorized } from '@/domain/permissions/rbac';
import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import {
  addProjectRepository,
  deleteOrArchiveProjectRepository,
  updateProjectRepository,
} from '@/server/repositories/mspRepository';

export const dynamic = 'force-dynamic';

function classifyRepoError(err: unknown): { code: string; message: string; status: number } {
  const msg = err instanceof Error ? err.message : 'Repository operation failed';
  const lower = msg.toLowerCase();
  if (lower.includes('duplicate') || lower.includes('already registered') || lower.includes('already exists') || lower.includes('unique')) {
    return { code: 'DUPLICATE_REPOSITORY', message: msg, status: 409 };
  }
  if (
    lower.includes('working target branch') ||
    lower.includes('invalid') ||
    lower.includes('required') ||
    lower.includes('must use https') ||
    lower.includes('private') ||
    lower.includes('not allowed')
  ) {
    return { code: 'INVALID_REPOSITORY_CONFIG', message: msg, status: 400 };
  }
  if (msg.includes('MSP_ENCRYPTION_KEY')) {
    return { code: 'VAULT_KEY_MISSING', message: msg, status: 500 };
  }
  return { code: 'REPOSITORY_OPERATION_FAILED', message: msg, status: 500 };
}

export async function POST(
  request: Request,
  context: { params: { id: string } }
) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'settings:edit', 'add project repository');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  let body: RepositoryInput;
  try {
    body = (await request.json()) as RepositoryInput;
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  if (!body?.fullName?.trim()) {
    return errorJson('VALIDATION_ERROR', 'Repository fullName (owner/repo) is required.', 400);
  }

  try {
    const result = await addProjectRepository(
      auth.ctx.tenantId,
      context.params.id,
      body,
      auth.ctx.actor
    );
    if (!result) {
      return errorJson('NOT_FOUND', `Project "${context.params.id}" not found.`, 404);
    }
    return okJson(result, 201);
  } catch (err) {
    const classified = classifyRepoError(err);
    return errorJson(classified.code, classified.message, classified.status);
  }
}

export async function PATCH(
  request: Request,
  context: { params: { id: string; repoId: string } }
) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'settings:edit', 'update project repository');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  let body: Partial<RepositoryInput>;
  try {
    body = (await request.json()) as Partial<RepositoryInput>;
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  try {
    const result = await updateProjectRepository(
      auth.ctx.tenantId,
      context.params.id,
      context.params.repoId,
      body,
      auth.ctx.actor
    );
    if (!result) {
      return errorJson(
        'NOT_FOUND',
        `Project "${context.params.id}" or repository "${context.params.repoId}" not found.`,
        404
      );
    }
    return okJson(result);
  } catch (err) {
    const classified = classifyRepoError(err);
    return errorJson(classified.code, classified.message, classified.status);
  }
}

export async function DELETE(
  request: Request,
  context: { params: { id: string; repoId: string } }
) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'settings:edit', 'delete or archive project repository');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  const url = new URL(request.url);
  const archiveOnly = url.searchParams.get('archive') === 'true' || url.searchParams.get('mode') === 'archive';

  try {
    const result = await deleteOrArchiveProjectRepository(
      auth.ctx.tenantId,
      context.params.id,
      context.params.repoId,
      { archiveOnly, actor: auth.ctx.actor }
    );
    if (!result.ok) {
      return errorJson(result.code, result.message, result.status);
    }
    return okJson({
      action: result.action,
      project: result.project,
    });
  } catch (err) {
    const classified = classifyRepoError(err);
    return errorJson(classified.code, classified.message, classified.status);
  }
}
