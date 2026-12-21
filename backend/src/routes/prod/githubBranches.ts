import { assertAuthorized } from '@/domain/permissions/rbac';
import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { listRepoBranches } from '@/server/github/gitExecutor';
import { isLikelyGitlabUrl, listGitlabRepoBranches } from '@/server/gitlab/gitlabExecutor';
import { getProjectDecryptedSecrets } from '@/server/repositories/mspRepository';
import { redactSecretsInText } from '@/server/security/secretVault';

async function resolveAndListBranches(params: {
  repo?: string;
  projectId?: string;
  tenantId: string;
  githubToken?: string;
  gitProvider?: 'github' | 'gitlab';
  gitlabBaseUrl?: string;
}) {
  let projectSecrets = null;
  if (params.projectId) {
    projectSecrets = await getProjectDecryptedSecrets(params.tenantId, params.projectId).catch(
      () => null
    );
  }

  const defaultOwner = (process.env.GITHUB_ORG || '').trim();
  const envRepo =
    defaultOwner && process.env.GITHUB_REPO
      ? `${defaultOwner}/${process.env.GITHUB_REPO.trim()}`
      : '';
  const repo = (params.repo || projectSecrets?.githubRepo || envRepo || '').trim();
  const token = (params.githubToken || projectSecrets?.githubToken || '').trim() || undefined;
  const provider =
    params.gitProvider ||
    (isLikelyGitlabUrl(repo) ? 'gitlab' : undefined) ||
    projectSecrets?.gitProvider ||
    'github';

  if (provider === 'gitlab') {
    const baseUrl =
      (params.gitlabBaseUrl || projectSecrets?.gitlabBaseUrl || process.env.GITLAB_URL || '').trim() ||
      undefined;
    return listGitlabRepoBranches(repo, token, baseUrl);
  }

  const repoOwner = repo.includes('/') ? repo.split('/')[0].trim() : defaultOwner;
  return listRepoBranches(repo, repoOwner, token);
}

export async function GET(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const repoParam = (url.searchParams.get('repo') || '').trim();
    const projectIdParam = (url.searchParams.get('projectId') || '').trim();
    const providerParam = (url.searchParams.get('gitProvider') || '').trim().toLowerCase();
    const gitlabBaseUrlParam = (url.searchParams.get('gitlabBaseUrl') || '').trim();

    let tenantId = 'tenant-msp-default';
    if (projectIdParam) {
      const auth = requireApiAuthOrSameOrigin(request);
      if ('error' in auth) return auth.error;
      const perm = assertAuthorized(auth.ctx.role, 'settings:edit', 'inspect project repository branches');
      if (!perm.allowed) return errorJson('FORBIDDEN', perm.reason, 403);
      tenantId = auth.ctx.tenantId;
    }

    const result = await resolveAndListBranches({
      repo: repoParam,
      projectId: projectIdParam || undefined,
      tenantId,
      gitProvider: providerParam === 'gitlab' ? 'gitlab' : providerParam === 'github' ? 'github' : undefined,
      gitlabBaseUrl: gitlabBaseUrlParam || undefined,
    });
    return okJson(result);
  } catch (err) {
    return errorJson(
      'GITHUB_BRANCHES_ERROR',
      redactSecretsInText(
        err instanceof Error ? err.message : 'Failed to load repository branches'
      ),
      500
    );
  }
}

export async function POST(request: Request): Promise<Response> {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'settings:edit', 'inspect repository branches');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  let body: {
    repo?: string;
    projectId?: string;
    githubToken?: string;
    gitProvider?: 'github' | 'gitlab';
    gitlabBaseUrl?: string;
  } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  const transientToken = typeof body.githubToken === 'string' ? body.githubToken.trim() : '';
  try {
    const result = await resolveAndListBranches({
      repo: typeof body.repo === 'string' ? body.repo.trim() : '',
      projectId: typeof body.projectId === 'string' ? body.projectId.trim() : undefined,
      tenantId: auth.ctx.tenantId,
      githubToken: transientToken || undefined,
      gitProvider: body.gitProvider === 'gitlab' || body.gitProvider === 'github' ? body.gitProvider : undefined,
      gitlabBaseUrl: typeof body.gitlabBaseUrl === 'string' ? body.gitlabBaseUrl.trim() : undefined,
    });
    return okJson(result);
  } catch (err) {
    return errorJson(
      'GITHUB_BRANCHES_ERROR',
      redactSecretsInText(
        err instanceof Error ? err.message : 'Failed to load repository branches',
        [transientToken]
      ),
      500
    );
  }
}
