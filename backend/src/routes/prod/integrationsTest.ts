import { assertAuthorized } from '@/domain/permissions/rbac';
import { verifyAiCredentials, type AiProviderKind } from '@/server/ai/provider';
import { checkRateLimit, requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { verifyGithubCredentials } from '@/server/github/gitExecutor';
import {
  isLikelyGitlabToken,
  isLikelyGitlabUrl,
  normalizeGitlabRepoSlug,
  verifyGitlabCredentials,
} from '@/server/gitlab/gitlabExecutor';
import { errorJson, okJson } from '@/server/http/response';
import { verifyJiraCredentials } from '@/server/jira/syncService';
import {
  getDecryptedRepoToken,
  getProjectDecryptedSecrets,
  listProjects,
} from '@/server/repositories/mspRepository';
import { isMaskedSecretPlaceholder, redactSecretsInText } from '@/server/security/secretVault';

export const dynamic = 'force-dynamic';

interface IntegrationTestBody {
  kind?: 'github' | 'gitlab' | 'jira' | 'ai';
  projectId?: string;
  repoId?: string;
  gitProvider?: 'github' | 'gitlab';
  gitlabBaseUrl?: string;
  githubRepo?: string;
  githubToken?: string;
  clearGithubToken?: boolean;
  jiraSiteUrl?: string;
  jiraEmail?: string;
  jiraApiToken?: string;
  jiraProjectKey?: string;
  aiKeyId?: string;
  aiProvider?: AiProviderKind | 'inherit';
  aiModel?: string;
  aiApiKey?: string;
}

function cleanSecretInput(raw?: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed || isMaskedSecretPlaceholder(trimmed)) return '';
  return trimmed;
}

/**
 * Tests GitHub, GitLab, Jira, or AI credentials live against the upstream API without persisting them
 * or echoing raw secrets back in HTTP responses. Falls back to saved per-project encrypted
 * secrets when `projectId` is supplied and a token input is omitted/masked.
 */
export async function POST(request: Request): Promise<Response> {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(
    auth.ctx.role,
    'settings:edit',
    'verify integration credentials'
  );
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  const rl = checkRateLimit(`integrations-test:${auth.ctx.tenantId}:${auth.ctx.actor}`, 30, 60_000);
  if (!rl.allowed) {
    return errorJson('RATE_LIMITED', 'Too many credential test requests. Wait a moment.', 429);
  }

  let body: IntegrationTestBody;
  try {
    body = (await request.json()) as IntegrationTestBody;
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  const kind = body.kind;
  if (kind !== 'github' && kind !== 'gitlab' && kind !== 'jira' && kind !== 'ai') {
    return errorJson(
      'INVALID_TEST_KIND',
      'kind must be one of "github", "gitlab", "jira", or "ai".',
      400
    );
  }

  const projectId = body.projectId?.trim() || '';
  const projectSecrets = projectId
    ? await getProjectDecryptedSecrets(auth.ctx.tenantId, projectId).catch(() => null)
    : null;

  let matchedRepo: {
    id: string;
    fullName: string;
    gitProvider?: 'github' | 'gitlab';
    gitlabBaseUrl?: string;
    hasTokenOverride?: boolean;
  } | null = null;
  let repoTokenOverride = '';

  if (projectId && (kind === 'github' || kind === 'gitlab')) {
    const projects = await listProjects(auth.ctx.tenantId).catch(() => []);
    const project = projects.find(
      (p) => p.id === projectId || p.projectKey.toLowerCase() === projectId.toLowerCase()
    );
    if (project && project.repositories.length > 0) {
      if (body.repoId?.trim()) {
        matchedRepo = project.repositories.find((r) => r.id === body.repoId!.trim()) || null;
      }
      if (!matchedRepo && body.githubRepo?.trim()) {
        const raw = body.githubRepo.trim().toLowerCase();
        const normGl = normalizeGitlabRepoSlug(body.githubRepo).repoPath.toLowerCase();
        matchedRepo =
          project.repositories.find((r) => {
            const fn = r.fullName.trim().toLowerCase();
            return fn === raw || (normGl && fn === normGl);
          }) || null;
      }
      if (matchedRepo?.hasTokenOverride) {
        repoTokenOverride = await getDecryptedRepoToken(
          auth.ctx.tenantId,
          project.id,
          matchedRepo.id
        ).catch(() => '');
      }
    }
  }

  const explicitGitToken = cleanSecretInput(body.githubToken);
  const extraSecrets = [
    explicitGitToken,
    repoTokenOverride,
    cleanSecretInput(body.jiraApiToken),
    cleanSecretInput(body.aiApiKey),
    projectSecrets?.githubToken,
    projectSecrets?.jiraApiToken,
    projectSecrets?.aiApiKey,
    ...(projectSecrets?.aiApiKeys?.map((k) => k.apiKey) ?? []),
  ];

  try {
    const candidateRepo = (
      body.githubRepo ||
      matchedRepo?.fullName ||
      projectSecrets?.githubRepo ||
      ''
    ).trim();
    const resolvedGitProvider =
      kind === 'gitlab' ||
      body.gitProvider === 'gitlab' ||
      isLikelyGitlabUrl(candidateRepo) ||
      isLikelyGitlabToken(explicitGitToken) ||
      matchedRepo?.gitProvider === 'gitlab' ||
      (!body.gitProvider && projectSecrets?.gitProvider === 'gitlab')
        ? 'gitlab'
        : 'github';

    if (kind === 'gitlab' || (kind === 'github' && resolvedGitProvider === 'gitlab')) {
      const repoFullName = (
        candidateRepo ||
        process.env.GITLAB_PROJECT ||
        ''
      ).trim();
      const token =
        explicitGitToken ||
        repoTokenOverride ||
        (!body.clearGithubToken ? projectSecrets?.githubToken : undefined) ||
        (process.env.GITLAB_TOKEN || '').trim() ||
        undefined;
      const baseUrl = (
        body.gitlabBaseUrl ||
        matchedRepo?.gitlabBaseUrl ||
        projectSecrets?.gitlabBaseUrl ||
        process.env.GITLAB_URL ||
        ''
      ).trim() || undefined;

      const res = await verifyGitlabCredentials({
        gitlabToken: token,
        repoFullName,
        baseUrl,
      });
      return okJson({
        kind: 'gitlab',
        ...res,
        message: redactSecretsInText(res.message, extraSecrets),
      });
    }

    if (kind === 'github') {
      const repoFullName = candidateRepo;
      const token =
        explicitGitToken ||
        repoTokenOverride ||
        (!body.clearGithubToken ? projectSecrets?.githubToken : undefined) ||
        (process.env.GITHUB_TOKEN || '').trim() ||
        undefined;
      const defaultOwner = repoFullName.includes('/')
        ? repoFullName.split('/')[0].trim()
        : (process.env.GITHUB_ORG || '').trim();

      const res = await verifyGithubCredentials({
        githubToken: token,
        repoFullName,
        defaultOwner,
      });
      return okJson({
        kind,
        ...res,
        message: redactSecretsInText(res.message, extraSecrets),
      });
    }

    if (kind === 'jira') {
      const siteUrl = (
        body.jiraSiteUrl ||
        projectSecrets?.jiraSiteUrl ||
        process.env.JIRA_BASE_URL ||
        ''
      ).trim();
      const email = (
        body.jiraEmail ||
        projectSecrets?.jiraEmail ||
        process.env.JIRA_EMAIL ||
        ''
      ).trim();
      const apiToken =
        cleanSecretInput(body.jiraApiToken) ||
        projectSecrets?.jiraApiToken ||
        (process.env.JIRA_API_TOKEN || '').trim();
      const projectKey = (body.jiraProjectKey || projectSecrets?.jiraProjectKey || '').trim();

      const res = await verifyJiraCredentials({
        siteUrl,
        email,
        apiToken,
        projectKey: projectKey || undefined,
      });
      return okJson({
        kind,
        ...res,
        message: redactSecretsInText(res.message, extraSecrets),
      });
    }

    const matchedKeyEntry = body.aiKeyId?.trim()
      ? projectSecrets?.aiApiKeys?.find((k) => k.id === body.aiKeyId!.trim())
      : undefined;

    const aiProvider = (
      body.aiProvider ||
      matchedKeyEntry?.provider ||
      projectSecrets?.aiProvider ||
      'inherit'
    ) as AiProviderKind | 'inherit';
    const aiModel =
      (body.aiModel ?? matchedKeyEntry?.model ?? projectSecrets?.aiModel ?? '').trim() || undefined;
    const aiApiKey =
      cleanSecretInput(body.aiApiKey) ||
      matchedKeyEntry?.apiKey ||
      (!body.aiKeyId ? projectSecrets?.aiApiKey : undefined) ||
      undefined;

    const res = await verifyAiCredentials({
      provider: aiProvider,
      model: aiModel,
      apiKey: aiApiKey,
    });
    return okJson({
      kind,
      ...res,
      message: redactSecretsInText(res.message, extraSecrets),
    });
  } catch (err) {
    return errorJson(
      'INTEGRATION_TEST_FAILED',
      redactSecretsInText(
        err instanceof Error ? err.message : 'Credential verification failed.',
        extraSecrets
      ),
      500
    );
  }
}
