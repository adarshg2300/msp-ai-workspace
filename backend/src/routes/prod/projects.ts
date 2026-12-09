import { assertAuthorized } from '@/domain/permissions/rbac';
import { extractRequestContext, requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import {
  createProject,
  getProjectDecryptedSecrets,
  listProjects,
  type CreateProjectInput,
} from '@/server/repositories/mspRepository';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const ctx = extractRequestContext(request);
    const projects = await listProjects(ctx.tenantId);
    return okJson({ count: projects.length, projects });
  } catch (err) {
    return errorJson(
      'DB_ERROR',
      err instanceof Error ? err.message : 'Failed to list projects',
      500
    );
  }
}

export async function POST(request: Request) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'settings:edit', 'create production project');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  let body: CreateProjectInput;
  try {
    body = (await request.json()) as CreateProjectInput;
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  if (!body.projectKey?.trim() || !body.name?.trim()) {
    return errorJson('VALIDATION_ERROR', 'projectKey and name are required.', 400);
  }

  try {
    const project = await createProject(auth.ctx.tenantId, body);
    const secrets = await getProjectDecryptedSecrets(auth.ctx.tenantId, project.id).catch(() => null);
    return okJson(
      {
        project,
        createdSecrets: secrets
          ? {
              githubWebhookSecret: secrets.githubWebhookSecret,
              jiraWebhookSecret: secrets.jiraWebhookSecret,
            }
          : undefined,
      },
      201
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to create project';
    const lower = msg.toLowerCase();
    const isDuplicate = lower.includes('unique') || lower.includes('duplicate');
    const isValidation =
      lower.includes('working target branch') ||
      lower.includes('must use https') ||
      lower.includes('private') ||
      lower.includes('not allowed') ||
      lower.includes('invalid');
    const isMissingVaultKey = msg.includes('MSP_ENCRYPTION_KEY');
    return errorJson(
      isDuplicate
        ? 'DUPLICATE_PROJECT_KEY'
        : isValidation
        ? 'INVALID_PROJECT_CONFIG'
        : isMissingVaultKey
        ? 'VAULT_KEY_MISSING'
        : 'CREATE_PROJECT_FAILED',
      isDuplicate
        ? `Project key "${body.projectKey.trim().toUpperCase()}" already exists. Choose a unique key.`
        : msg,
      isDuplicate ? 409 : isValidation ? 400 : 500
    );
  }
}
