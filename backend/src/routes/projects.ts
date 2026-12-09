import { assertAuthorized } from '@/domain/permissions/rbac';
import { extractRequestContext, requireApiAuth } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { createProject, deleteProject, listProjects } from '@/server/repositories/mspRepository';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const ctx = extractRequestContext(request);
    const projects = await listProjects(ctx.tenantId);
    return okJson({ tenantId: ctx.tenantId, count: projects.length, projects });
  } catch (err) {
    return errorJson(
      'DB_ERROR',
      err instanceof Error ? err.message : 'Failed to load projects',
      500
    );
  }
}

export async function POST(request: Request) {
  const auth = requireApiAuth(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'settings:edit', 'create project');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  let body: {
    projectKey?: string;
    name?: string;
    description?: string;
    techStack?: string[];
    ticketSystem?: 'Jira' | 'Azure DevOps' | 'Linear';
    repoFullName?: string;
  };
  try {
    body = await request.json();
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  if (!body.projectKey?.trim() || !body.name?.trim()) {
    return errorJson('VALIDATION_ERROR', 'projectKey and name are required.', 400);
  }

  try {
    const project = await createProject(auth.ctx.tenantId, {
      projectKey: body.projectKey,
      name: body.name,
      description: body.description,
      techStack: body.techStack,
      ticketSystem: body.ticketSystem,
      repoFullName: body.repoFullName,
    });
    return okJson({ project }, 201);
  } catch (err) {
    return errorJson(
      'CREATE_PROJECT_FAILED',
      err instanceof Error ? err.message : 'Failed to create project',
      500
    );
  }
}

export async function DELETE(
  request: Request,
  context: { params: { id: string } }
) {
  const auth = requireApiAuth(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'settings:edit', 'delete project');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  try {
    const res = await deleteProject(auth.ctx.tenantId, context.params.id);
    if (!res.deleted) {
      return errorJson('NOT_FOUND', `Project "${context.params.id}" not found.`, 404);
    }
    return okJson({ deleted: true, id: res.id ?? context.params.id, projectKey: res.projectKey, name: res.name });
  } catch (err) {
    return errorJson(
      'DELETE_PROJECT_FAILED',
      err instanceof Error ? err.message : 'Failed to delete project',
      500
    );
  }
}
