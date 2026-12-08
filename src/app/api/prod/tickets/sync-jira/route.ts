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
    const jiraFilterKey = (
      matchedProj?.integrationConfig.jiraProjectKey?.trim() ||
      requestedKey ||
      ''
    )
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '');

    const initialJql = jiraFilterKey
      ? `project = "${jiraFilterKey}" ORDER BY updated DESC`
      : 'updated >= -90d ORDER BY updated DESC';

    const authHeader = Buffer.from(`${email}:${token}`).toString('base64');
    const jiraHeaders = {
      Authorization: `Basic ${authHeader}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };

    const runJqlSearch = (jqlQuery: string) =>
      fetch(`${baseUrl}/rest/api/3/search/jql`, {
        method: 'POST',
        headers: jiraHeaders,
        body: JSON.stringify({
          jql: jqlQuery,
          maxResults: 25,
          fields: [
            'key',
            'summary',
            'description',
            'priority',
            'issuetype',
            'project',
            'reporter',
            'labels',
          ],
        }),
      });

    let activeJql = initialJql;
    let searchRes = await runJqlSearch(activeJql);

    // Fallback: if Jira Cloud rejects a date-only query as unbounded, discover accessible Jira projects and bound with project IN (...)
    if (!searchRes.ok && searchRes.status === 400 && !jiraFilterKey) {
      const firstErrText = await searchRes.text();
      if (firstErrText.toLowerCase().includes('unbounded')) {
        const discoveredKeys = new Set<string>();
        try {
          const projRes = await fetch(`${baseUrl}/rest/api/3/project/search?maxResults=50`, {
            method: 'GET',
            headers: {
              Authorization: `Basic ${authHeader}`,
              Accept: 'application/json',
            },
          });
          if (projRes.ok) {
            const projJson = (await projRes.json()) as {
              values?: Array<{ key?: string }>;
            };
            for (const p of projJson.values ?? []) {
              const clean = p.key?.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
              if (clean) discoveredKeys.add(clean);
            }
          }
        } catch {
          // fall back to locally configured Jira project keys
        }

        if (discoveredKeys.size === 0) {
          for (const p of projects) {
            const clean = (p.integrationConfig.jiraProjectKey || p.projectKey || '')
              .trim()
              .toUpperCase()
              .replace(/[^A-Z0-9_-]/g, '');
            if (clean) discoveredKeys.add(clean);
          }
        }

        if (discoveredKeys.size > 0) {
          const keyList = Array.from(discoveredKeys)
            .map((k) => `"${k}"`)
            .join(', ');
          activeJql = `project IN (${keyList}) ORDER BY updated DESC`;
          searchRes = await runJqlSearch(activeJql);
        } else {
          return errorJson(
            'JIRA_SYNC_ERROR',
            `Jira API error (400): ${firstErrText.slice(0, 200)}`,
            502
          );
        }
      } else {
        return errorJson(
          'JIRA_SYNC_ERROR',
          `Jira API error (400): ${firstErrText.slice(0, 200)}`,
          502
        );
      }
    }

    if (!searchRes.ok) {
      const errText = await searchRes.text();
      return errorJson('JIRA_SYNC_ERROR', `Jira API error (${searchRes.status}): ${errText.slice(0, 200)}`, 502);
    }

    const searchJson = (await searchRes.json()) as {
      issues?: Array<{
        key?: string;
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
    const failedKeys: string[] = [];

    for (const issue of issues) {
      const issueKey = issue.key?.trim().toUpperCase();
      if (!issueKey) continue;

      const existing = await getTicketDetail(auth.ctx.tenantId, issueKey);
      if (existing) {
        skippedCount += 1;
        continue;
      }

      const issueProjKey = (issue.fields?.project?.key || issueKey.split('-')[0] || '').toUpperCase();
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
          ticketKey: issueKey,
          title: issue.fields?.summary || `Jira Issue ${issueKey}`,
          description: extractAdfText(
            issue.fields?.description,
            `Synced from Jira Cloud (${baseUrl}/browse/${issueKey}).`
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
        importedKeys.push(issueKey);
      } else {
        failedKeys.push(`${issueKey} (${created.message})`);
      }
    }

    return okJson({
      jql: activeJql,
      scanned: issues.length,
      importedCount,
      skippedCount,
      importedKeys,
      ...(failedKeys.length > 0 ? { failedKeys } : {}),
    });
  } catch (err) {
    return errorJson(
      'JIRA_SYNC_FAILED',
      err instanceof Error ? err.message : 'Failed to sync issues from Jira',
      500
    );
  }
}
