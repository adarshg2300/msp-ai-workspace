import type { PriorityLevel, TicketCategory } from '@/domain/models/types';
import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import {
  createTicket,
  getTicketDetail,
  listProjects,
} from '@/server/repositories/mspRepository';

export const dynamic = 'force-dynamic';

function extractAdfText(desc: unknown, fallback: string): string {
  if (typeof desc === 'string' && desc.trim()) return desc.trim();
  if (desc && typeof desc === 'object') {
    try {
      const matches = Array.from(JSON.stringify(desc).matchAll(/"text":"([^"]+)"/g)).map(
        (m) => m[1]
      );
      if (matches.length > 0) return matches.join(' ');
    } catch {
      // fall through
    }
  }
  return fallback;
}

function mapJiraPriority(name?: string): PriorityLevel {
  const n = (name || '').toLowerCase();
  if (n.includes('highest') || n.includes('critical') || n.includes('blocker')) return 'Critical';
  if (n.includes('high')) return 'High';
  if (n.includes('low')) return 'Low';
  return 'Medium';
}

function mapJiraIssueType(name?: string): TicketCategory {
  const n = (name || '').toLowerCase();
  if (n.includes('bug')) return 'Bug fix';
  if (n.includes('doc')) return 'Documentation task';
  if (n.includes('security')) return 'Security-related task';
  return 'Small feature';
}

/**
 * Pulls live issues from Jira Cloud REST API v3 and imports any missing ones
 * into PostgreSQL, routed to their matching project & repository.
 */
export async function POST(request: Request) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const email = (process.env.JIRA_EMAIL || '').trim();
  const token = (process.env.JIRA_API_TOKEN || '').trim();
  const globalBaseUrl = (process.env.JIRA_BASE_URL || '').trim().replace(/\/+$/, '');

  if (!globalBaseUrl || !email || !token) {
    return errorJson(
      'JIRA_NOT_CONFIGURED',
      'Jira credentials (JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN) are not configured on the backend.',
      400
    );
  }

  let body: { projectKey?: string } = {};
  try {
    body = (await request.json()) as { projectKey?: string };
  } catch {
    body = {};
  }

  try {
    const projects = await listProjects(auth.ctx.tenantId);
    const requestedKey = body.projectKey?.trim().toUpperCase();
    const matchedProj = requestedKey
      ? projects.find(
          (p) =>
            p.projectKey.toUpperCase() === requestedKey ||
            p.integrationConfig.jiraProjectKey.toUpperCase() === requestedKey
        )
      : null;

    const baseUrl = (matchedProj?.integrationConfig.jiraSiteUrl || globalBaseUrl).replace(/\/+$/, '');
    const jql = requestedKey
      ? `project = "${requestedKey}" ORDER BY updated DESC`
      : 'ORDER BY updated DESC';

    const authHeader = Buffer.from(`${email}:${token}`).toString('base64');
    const searchRes = await fetch(`${baseUrl}/rest/api/3/search/jql`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${authHeader}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jql,
        maxResults: 25,
        fields: ['summary', 'description', 'priority', 'issuetype', 'project', 'reporter', 'labels'],
      }),
    });

    if (!searchRes.ok) {
      const errText = await searchRes.text();
      return errorJson('JIRA_SYNC_ERROR', `Jira API error (${searchRes.status}): ${errText.slice(0, 200)}`, 502);
    }

    const searchJson = (await searchRes.json()) as {
      issues?: Array<{
        key: string;
        fields?: {
          summary?: string;
          description?: unknown;
          priority?: { name?: string };
          issuetype?: { name?: string };
          project?: { key?: string };
          reporter?: { displayName?: string };
        };
      }>;
    };

    const issues = searchJson.issues ?? [];
    let importedCount = 0;
    let skippedCount = 0;
    const importedKeys: string[] = [];

    for (const issue of issues) {
      const existing = await getTicketDetail(auth.ctx.tenantId, issue.key);
      if (existing) {
        skippedCount += 1;
        continue;
      }

      const issueProjKey = (issue.fields?.project?.key || issue.key.split('-')[0] || '').toUpperCase();
      const targetProject =
        projects.find(
          (p) =>
            p.projectKey.toUpperCase() === issueProjKey ||
            p.integrationConfig.jiraProjectKey.toUpperCase() === issueProjKey
        ) || projects[0];

      const created = await createTicket(
        auth.ctx.tenantId,
        issue.fields?.reporter?.displayName || 'Jira Cloud Sync',
        {
          projectId: targetProject?.id,
          ticketKey: issue.key,
          title: issue.fields?.summary || `Jira Issue ${issue.key}`,
          description: extractAdfText(
            issue.fields?.description,
            `Synced from Jira Cloud (${baseUrl}/browse/${issue.key}).`
          ),
          category: mapJiraIssueType(issue.fields?.issuetype?.name),
          priority: mapJiraPriority(issue.fields?.priority?.name),
          risk: 'low',
          repositoryName:
            targetProject?.integrationConfig.githubRepo ||
            targetProject?.repositories[0]?.fullName ||
            `${process.env.GITHUB_ORG || ''}/${process.env.GITHUB_REPO || ''}`,
          targetBranch: 'develop',
        }
      );

      if (created.ok) {
        importedCount += 1;
        importedKeys.push(issue.key);
      }
    }

    return okJson({
      scanned: issues.length,
      importedCount,
      skippedCount,
      importedKeys,
    });
  } catch (err) {
    return errorJson(
      'JIRA_SYNC_FAILED',
      err instanceof Error ? err.message : 'Failed to sync issues from Jira',
      500
    );
  }
}
