import { assertAuthorized } from '@/domain/permissions/rbac';
import { verifyAiCredentials, type AiProviderKind } from '@/server/ai/provider';
import { checkRateLimit, requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { verifyGithubCredentials } from '@/server/github/gitExecutor';
import { verifyGitlabCredentials } from '@/server/gitlab/gitlabExecutor';
import { errorJson, okJson } from '@/server/http/response';
import { verifyJiraCredentials } from '@/server/jira/syncService';
import { getProjectDecryptedSecrets } from '@/server/repositories/mspRepository';
import { isMaskedSecretPlaceholder, redactSecretsInText } from '@/server/security/secretVault';

export const dynamic = 'force-dynamic';

interface IntegrationTestBody {
  kind?: 'github' | 'gitlab' | 'jira' | 'ai';
  projectId?: string;
  gitProvider?: 'github' | 'gitlab';
  gitlabBaseUrl?: string;
  githubRepo?: string;
  githubToken?: string;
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

  const projectSecrets = body.projectId?.trim()
    ? await getProjectDecryptedSecrets(auth.ctx.tenantId, body.projectId.trim()).catch(() => null)
    : null;

  const extraSecrets = [
    cleanSecretInput(body.githubToken),
    cleanSecretInput(body.jiraApiToken),
    cleanSecretInput(body.aiApiKey),
    projectSecrets?.githubToken,
    projectSecrets?.jiraApiToken,
    projectSecrets?.aiApiKey,
    ...(projectSecrets?.aiApiKeys?.map((k) => k.apiKey) ?? []),
  ];

  try {
    const resolvedGitProvider =
      kind === 'gitlab'
        ? 'gitlab'
        : body.gitProvider || projectSecrets?.gitProvider || 'github';

    if (kind === 'gitlab' || (kind === 'github' && resolvedGitProvider === 'gitlab')) {
      const repoFullName = (
        body.githubRepo ||
        projectSecrets?.githubRepo ||
        process.env.GITLAB_PROJECT ||
        ''
      ).trim();
      const token =
        cleanSecretInput(body.githubToken) ||
        projectSecrets?.githubToken ||
        (process.env.GITLAB_TOKEN || '').trim() ||
        undefined;
      const baseUrl = (
        body.gitlabBaseUrl ||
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
      const repoFullName = (body.githubRepo || projectSecrets?.githubRepo || '').trim();
      const token =
        cleanSecretInput(body.githubToken) ||
        projectSecrets?.githubToken ||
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
