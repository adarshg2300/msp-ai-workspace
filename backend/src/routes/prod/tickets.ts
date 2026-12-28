import type { PriorityLevel, RiskLevel, TicketCategory } from '@/domain/models/types';
import { assertAuthorized } from '@/domain/permissions/rbac';
import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import {
  createTicket,
  getProjectDecryptedSecrets,
  listProjects,
} from '@/server/repositories/mspRepository';
import { redactSecretsInText, validateExternalHttpsUrl } from '@/server/security/secretVault';
import { scheduleTicketAutoRun } from '@/server/workflow/autoRunner';

export const dynamic = 'force-dynamic';

interface ProdCreateTicketBody {
  projectId?: string;
  projectKey?: string;
  ticketKey?: string;
  title?: string;
  description?: string;
  category?: TicketCategory;
  priority?: PriorityLevel;
  risk?: RiskLevel;
  repositoryId?: string;
  repositoryName?: string;
  targetBranch?: string;
  expectedBehaviour?: string;
  rawAcceptanceCriteria?: string[];
  relevantModules?: string[];
  syncToJira?: boolean;
  jiraIssueType?: string;
  autoStart?: boolean;
}

async function tryCreateJiraIssue(params: {
  siteUrl: string;
  email?: string;
  apiToken?: string;
  projectKey: string;
  title: string;
  description: string;
  issueType?: string;
}): Promise<{ ok: true; key: string; url: string } | { ok: false; reason: string }> {
  const email = (params.email || process.env.JIRA_EMAIL || '').trim();
  const token = (params.apiToken || process.env.JIRA_API_TOKEN || '').trim();
  const rawBaseUrl = (params.siteUrl || process.env.JIRA_BASE_URL || '').trim().replace(/\/+$/, '');

  if (!rawBaseUrl || !email || !token) {
    return { ok: false, reason: 'Jira credentials not configured for this project or environment.' };
  }

  const urlCheck = validateExternalHttpsUrl(rawBaseUrl);
  if (!urlCheck.ok) {
    return { ok: false, reason: urlCheck.error };
  }
  const baseUrl = urlCheck.normalized;

  const auth = Buffer.from(`${email}:${token}`).toString('base64');
  const issueTypeName = params.issueType || 'Task';

  try {
    const res = await fetch(`${baseUrl}/rest/api/3/issue`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fields: {
          project: { key: params.projectKey },
          summary: params.title,
          issuetype: { name: issueTypeName },
          description: {
            type: 'doc',
            version: 1,
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: params.description }],
              },
            ],
          },
          labels: ['ai-eligible'],
        },
      }),
    });

    const json = (await res.json()) as {
      key?: string;
      errorMessages?: string[];
      errors?: Record<string, string>;
    };

    if (!res.ok || !json.key) {
      const errDetail = redactSecretsInText(
        json.errorMessages?.join('; ') ||
          Object.values(json.errors || {}).join('; ') ||
          `HTTP ${res.status}`,
        [token, email]
      );
      return { ok: false, reason: errDetail };
    }

    return {
      ok: true,
      key: json.key,
      url: `${baseUrl}/browse/${json.key}`,
    };
  } catch (err) {
    return {
      ok: false,
      reason: redactSecretsInText(
        err instanceof Error ? err.message : 'Jira network error',
        [token, email]
      ),
    };
  }
}

export async function POST(request: Request) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'ticket:create', 'create production task');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  let body: ProdCreateTicketBody;
  try {
    body = (await request.json()) as ProdCreateTicketBody;
  } catch {
    return errorJson('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }

  if (!body.title?.trim() || !body.description?.trim()) {
    return errorJson('VALIDATION_ERROR', 'Title and description are required.', 400);
  }

  try {
    const projects = await listProjects(auth.ctx.tenantId);
    const project =
      projects.find((p) => p.id === body.projectId) ||
      projects.find((p) => p.projectKey.toUpperCase() === body.projectKey?.toUpperCase()) ||
      projects[0];

    const projectSecrets = project
      ? await getProjectDecryptedSecrets(auth.ctx.tenantId, project.id)
      : null;

    const projectKey =
      projectSecrets?.jiraProjectKey ||
      project?.integrationConfig.jiraProjectKey ||
      project?.projectKey ||
      'TASK';
    const jiraSiteUrl =
      projectSecrets?.jiraSiteUrl ||
      project?.integrationConfig.jiraSiteUrl ||
      process.env.JIRA_BASE_URL ||
      '';
    const activeRepos = (project?.repositories ?? []).filter((r) => r.isActive !== false);
    const isMultiRepo = activeRepos.length > 1;
    const explicitRepo =
      (body.repositoryId?.trim()
        ? project?.repositories.find((r) => r.id === body.repositoryId?.trim())
        : undefined) ??
      (body.repositoryName?.trim()
        ? project?.repositories.find(
            (r) =>
              r.fullName.toLowerCase() === body.repositoryName?.trim().toLowerCase() ||
              r.name.toLowerCase() === body.repositoryName?.trim().toLowerCase()
          )
        : undefined);
    const repoName =
      explicitRepo?.fullName ||
      body.repositoryName?.trim() ||
      (isMultiRepo
        ? ''
        : project?.integrationConfig.githubRepo ||
          project?.repositories[0]?.fullName ||
          '');
    const resolvedTargetBranch =
      body.targetBranch?.trim() ||
      explicitRepo?.defaultBranch?.trim() ||
      project?.integrationConfig.workingBranch?.trim() ||
      'develop';

    let finalTicketKey = body.ticketKey?.trim().toUpperCase() || '';
    let jiraIssueUrl: string | null = null;
    let jiraSyncNotice: string | null = null;

    if (body.syncToJira && project?.ticketSystem === 'Jira') {
      const jiraType = body.category === 'Bug fix' ? 'Bug' : 'Task';
      const jiraRes = await tryCreateJiraIssue({
        siteUrl: jiraSiteUrl,
        email: projectSecrets?.jiraEmail,
        apiToken: projectSecrets?.jiraApiToken,
        projectKey,
        title: body.title.trim(),
        description: [
          body.description.trim(),
          body.expectedBehaviour ? `\nExpected Behaviour:\n${body.expectedBehaviour.trim()}` : '',
          body.rawAcceptanceCriteria?.filter(Boolean).length
            ? `\nAcceptance Criteria:\n${body.rawAcceptanceCriteria
                .filter(Boolean)
                .map((c, i) => `${i + 1}. ${c}`)
                .join('\n')}`
            : '',
        ]
          .filter(Boolean)
          .join('\n'),
        issueType: body.jiraIssueType || jiraType,
      });

      if (jiraRes.ok) {
        finalTicketKey = jiraRes.key;
        jiraIssueUrl = jiraRes.url;
      } else {
        // Retry with "Task" if "Bug" issue type doesn't exist in that Jira board
        if (jiraType === 'Bug') {
          const fallbackRes = await tryCreateJiraIssue({
            siteUrl: jiraSiteUrl,
            email: projectSecrets?.jiraEmail,
            apiToken: projectSecrets?.jiraApiToken,
            projectKey,
            title: body.title.trim(),
            description: body.description.trim(),
            issueType: 'Task',
          });
          if (fallbackRes.ok) {
            finalTicketKey = fallbackRes.key;
            jiraIssueUrl = fallbackRes.url;
          } else {
            jiraSyncNotice = `Saved in PostgreSQL; Jira sync skipped (${fallbackRes.reason}).`;
          }
        } else {
          jiraSyncNotice = `Saved in PostgreSQL; Jira sync skipped (${jiraRes.reason}).`;
        }
      }
    }

    if (!finalTicketKey) {
      finalTicketKey = `${projectKey}-${Math.floor(100 + Math.random() * 899)}`;
    }

    const result = await createTicket(auth.ctx.tenantId, auth.ctx.actor, {
      projectId: project?.id,
      ticketKey: finalTicketKey,
      title: body.title.trim(),
      description: body.description.trim(),
      category: body.category ?? 'Small feature',
      priority: body.priority ?? 'Medium',
      risk: body.risk ?? 'low',
      repositoryId: explicitRepo?.id || body.repositoryId?.trim() || undefined,
      repositoryName: repoName,
      targetBranch: resolvedTargetBranch,
      expectedBehaviour: body.expectedBehaviour,
      rawAcceptanceCriteria: body.rawAcceptanceCriteria?.filter((c) => c.trim()),
      relevantModules: body.relevantModules?.filter((m) => m.trim()),
    });

    if (!result.ok) {
      return errorJson(result.code, result.message, result.status);
    }

    const shouldAutoStart = body.autoStart !== false && result.ticket.aiEligible;
    const autoRunRes = shouldAutoStart
      ? await scheduleTicketAutoRun(auth.ctx.tenantId, result.ticket.id, {
          actor: auth.ctx.actor,
        })
      : { started: false, autoRun: undefined };

    return okJson(
      {
        ticket: result.ticket,
        syncedToJira: Boolean(jiraIssueUrl),
        jiraIssueUrl,
        jiraSyncNotice,
        autoStarted: autoRunRes.started,
        autoRun: autoRunRes.autoRun ?? null,
      },
      201
    );
  } catch (err) {
    return errorJson(
      'CREATE_TICKET_FAILED',
      err instanceof Error ? err.message : 'Failed to create ticket',
      500
    );
  }
}
