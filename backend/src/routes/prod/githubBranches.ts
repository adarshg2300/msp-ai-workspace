import { assertAuthorized } from '@/domain/permissions/rbac';
import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import { listRepoBranches } from '@/server/github/gitExecutor';
import {
  isLikelyGitlabToken,
  isLikelyGitlabUrl,
  listGitlabRepoBranches,
  normalizeGitlabRepoSlug,
} from '@/server/gitlab/gitlabExecutor';
import {
  getDecryptedRepoToken,
  getProjectDecryptedSecrets,
  listProjects,
} from '@/server/repositories/mspRepository';
import { isMaskedSecretPlaceholder, redactSecretsInText } from '@/server/security/secretVault';

function cleanSecretInput(raw?: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed || isMaskedSecretPlaceholder(trimmed)) return '';
  return trimmed;
}

async function resolveAndListBranches(params: {
  repo?: string;
  repoId?: string;
  projectId?: string;
  tenantId: string;
  githubToken?: string;
  gitProvider?: 'github' | 'gitlab';
  gitlabBaseUrl?: string;
  search?: string;
}) {
  let projectSecrets = null;
  let matchedRepo: {
    id: string;
    fullName: string;
    gitProvider?: 'github' | 'gitlab';
    gitlabBaseUrl?: string;
    hasTokenOverride?: boolean;
  } | null = null;
  let repoTokenOverride = '';

  if (params.projectId) {
    projectSecrets = await getProjectDecryptedSecrets(params.tenantId, params.projectId).catch(
      () => null
    );
    const projects = await listProjects(params.tenantId).catch(() => []);
    const project = projects.find(
      (p) => p.id === params.projectId || p.projectKey.toLowerCase() === params.projectId!.toLowerCase()
    );
    if (project && project.repositories.length > 0) {
      if (params.repoId) {
        matchedRepo = project.repositories.find((r) => r.id === params.repoId) || null;
      }
      if (!matchedRepo && params.repo) {
        const cleanParam = params.repo.trim().toLowerCase();
        const normalizedGlParam = normalizeGitlabRepoSlug(params.repo).repoPath.toLowerCase();
        matchedRepo =
          project.repositories.find((r) => {
            const fn = r.fullName.trim().toLowerCase();
            return fn === cleanParam || (normalizedGlParam && fn === normalizedGlParam);
          }) || null;
      }
      if (!matchedRepo && !params.repo) {
        matchedRepo = project.repositories.find((r) => r.isDefault) || project.repositories[0] || null;
      }
      if (matchedRepo?.hasTokenOverride) {
        repoTokenOverride = await getDecryptedRepoToken(
          params.tenantId,
          project.id,
          matchedRepo.id
        ).catch(() => '');
      }
    }
  }

  const defaultOwner = (process.env.GITHUB_ORG || '').trim();
  const envRepo =
    defaultOwner && process.env.GITHUB_REPO
      ? `${defaultOwner}/${process.env.GITHUB_REPO.trim()}`
      : '';
  const repo = (
    params.repo ||
    matchedRepo?.fullName ||
    projectSecrets?.githubRepo ||
    envRepo ||
    ''
  ).trim();
  const explicitToken = cleanSecretInput(params.githubToken);
  const token = (explicitToken || repoTokenOverride || projectSecrets?.githubToken || '').trim() || undefined;
  const provider =
    params.gitProvider ||
    (isLikelyGitlabUrl(repo) ? 'gitlab' : undefined) ||
    (isLikelyGitlabToken(token) ? 'gitlab' : undefined) ||
    matchedRepo?.gitProvider ||
    projectSecrets?.gitProvider ||
    'github';

  if (provider === 'gitlab') {
    const baseUrl =
      (
        params.gitlabBaseUrl ||
        matchedRepo?.gitlabBaseUrl ||
        projectSecrets?.gitlabBaseUrl ||
        process.env.GITLAB_URL ||
        ''
      ).trim() || undefined;
    return listGitlabRepoBranches(repo, token, baseUrl, { search: params.search });
  }

  const repoOwner = repo.includes('/') ? repo.split('/')[0].trim() : defaultOwner;
  return listRepoBranches(repo, repoOwner, token);
}

export async function GET(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const repoParam = (url.searchParams.get('repo') || '').trim();
    const repoIdParam = (url.searchParams.get('repoId') || '').trim();
    const projectIdParam = (url.searchParams.get('projectId') || '').trim();
    const providerParam = (url.searchParams.get('gitProvider') || '').trim().toLowerCase();
    const gitlabBaseUrlParam = (url.searchParams.get('gitlabBaseUrl') || '').trim();
    const searchParam = (url.searchParams.get('search') || '').trim();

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
      repoId: repoIdParam || undefined,
      projectId: projectIdParam || undefined,
      tenantId,
      gitProvider: providerParam === 'gitlab' ? 'gitlab' : providerParam === 'github' ? 'github' : undefined,
      gitlabBaseUrl: gitlabBaseUrlParam || undefined,
      search: searchParam || undefined,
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
    repoId?: string;
    projectId?: string;
    githubToken?: string;
    gitProvider?: 'github' | 'gitlab';
    gitlabBaseUrl?: string;
    search?: string;
  } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  const transientToken = cleanSecretInput(typeof body.githubToken === 'string' ? body.githubToken : '');
  try {
    const result = await resolveAndListBranches({
      repo: typeof body.repo === 'string' ? body.repo.trim() : '',
      repoId: typeof body.repoId === 'string' ? body.repoId.trim() : undefined,
      projectId: typeof body.projectId === 'string' ? body.projectId.trim() : undefined,
      tenantId: auth.ctx.tenantId,
      githubToken: transientToken || undefined,
      gitProvider: body.gitProvider === 'gitlab' || body.gitProvider === 'github' ? body.gitProvider : undefined,
      gitlabBaseUrl: typeof body.gitlabBaseUrl === 'string' ? body.gitlabBaseUrl.trim() : undefined,
      search: typeof body.search === 'string' ? body.search.trim() : undefined,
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
