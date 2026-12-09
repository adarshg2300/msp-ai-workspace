import type { PriorityLevel, TicketCategory } from '@/domain/models/types';
import {
  createTicket,
  getTicketDetail,
  listProjects,
} from '@/server/repositories/mspRepository';

export interface JiraSyncResult {
  ok: true;
  jql: string;
  scanned: number;
  importedCount: number;
  skippedCount: number;
  importedKeys: string[];
  importedTicketIds: string[];
  failedKeys?: string[];
}

export interface JiraSyncFailure {
  ok: false;
  code: string;
  message: string;
  status: number;
}

export interface JiraAutoSyncStatus {
  enabled: boolean;
  intervalMs: number;
  syncing: boolean;
  lastSyncedAt: string | null;
  lastImportedCount: number;
  lastScanned: number;
  lastError: string | null;
}

const autoSyncState: JiraAutoSyncStatus = {
  enabled: false,
  intervalMs: Number(process.env.JIRA_AUTO_SYNC_INTERVAL_MS || 45_000),
  syncing: false,
  lastSyncedAt: null,
  lastImportedCount: 0,
  lastScanned: 0,
  lastError: null,
};

let autoSyncTimer: ReturnType<typeof setInterval> | null = null;
let inflightSync: Promise<JiraSyncResult | JiraSyncFailure> | null = null;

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

export function isJiraConfigured(): boolean {
  return Boolean(
    (process.env.JIRA_BASE_URL || '').trim() &&
      (process.env.JIRA_EMAIL || '').trim() &&
      (process.env.JIRA_API_TOKEN || '').trim()
  );
}

export function getJiraAutoSyncStatus(): JiraAutoSyncStatus {
  return {
    ...autoSyncState,
    enabled:
      isJiraConfigured() &&
      process.env.JIRA_AUTO_SYNC_ENABLED !== 'false',
  };
}

/**
 * Pulls live issues from Jira Cloud REST API v3 and imports any missing ones
 * into PostgreSQL (or memory store), routed to their matching project & repository.
 */
export async function syncJiraIssuesForTenant(
  tenantId: string,
  options?: { projectKey?: string }
): Promise<JiraSyncResult | JiraSyncFailure> {
  if (inflightSync) {
    return inflightSync;
  }

  const run = async (): Promise<JiraSyncResult | JiraSyncFailure> => {
    const email = (process.env.JIRA_EMAIL || '').trim();
    const token = (process.env.JIRA_API_TOKEN || '').trim();
    const globalBaseUrl = (process.env.JIRA_BASE_URL || '').trim().replace(/\/+$/, '');

    if (!globalBaseUrl || !email || !token) {
      return {
        ok: false,
        code: 'JIRA_NOT_CONFIGURED',
        message:
          'Jira credentials (JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN) are not configured on the backend.',
        status: 400,
      };
    }

    autoSyncState.syncing = true;
    try {
      const projects = await listProjects(tenantId);
      if (projects.length === 0) {
        autoSyncState.lastSyncedAt = new Date().toISOString();
        autoSyncState.lastImportedCount = 0;
        autoSyncState.lastScanned = 0;
        autoSyncState.lastError = null;
        return {
          ok: true,
          jql: '',
          scanned: 0,
          importedCount: 0,
          skippedCount: 0,
          importedKeys: [],
          importedTicketIds: [],
        };
      }
      const requestedKey = options?.projectKey?.trim().toUpperCase();
      const matchedProj = requestedKey
        ? projects.find(
            (p) =>
              p.projectKey.toUpperCase() === requestedKey ||
              p.integrationConfig.jiraProjectKey.toUpperCase() === requestedKey
          )
        : null;

      const baseUrl = (matchedProj?.integrationConfig.jiraSiteUrl || globalBaseUrl).replace(
        /\/+$/,
        ''
      );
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
            const msg = `Jira API error (400): ${firstErrText.slice(0, 200)}`;
            autoSyncState.lastError = msg;
            return { ok: false, code: 'JIRA_SYNC_ERROR', message: msg, status: 502 };
          }
        } else {
          const msg = `Jira API error (400): ${firstErrText.slice(0, 200)}`;
          autoSyncState.lastError = msg;
          return { ok: false, code: 'JIRA_SYNC_ERROR', message: msg, status: 502 };
        }
      }

      if (!searchRes.ok) {
        const errText = await searchRes.text();
        const msg = `Jira API error (${searchRes.status}): ${errText.slice(0, 200)}`;
        autoSyncState.lastError = msg;
        return { ok: false, code: 'JIRA_SYNC_ERROR', message: msg, status: 502 };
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
      const importedTicketIds: string[] = [];
      const failedKeys: string[] = [];

      for (const issue of issues) {
        const issueKey = issue.key?.trim().toUpperCase();
        if (!issueKey) continue;

        const existing = await getTicketDetail(tenantId, issueKey);
        if (existing) {
          skippedCount += 1;
          continue;
        }

        const issueProjKey = (
          issue.fields?.project?.key ||
          issueKey.split('-')[0] ||
          ''
        ).toUpperCase();
        const targetProject =
          projects.find(
            (p) =>
              p.projectKey.toUpperCase() === issueProjKey ||
              p.integrationConfig.jiraProjectKey.toUpperCase() === issueProjKey
          ) || projects[0];

        const created = await createTicket(
          tenantId,
          issue.fields?.reporter?.displayName || 'Jira Cloud Auto-Sync',
          {
            projectId: targetProject?.id,
            ticketKey: issueKey,
            title: issue.fields?.summary || `Jira Issue ${issueKey}`,
            description: extractAdfText(
              issue.fields?.description,
              `Synced automatically from Jira Cloud (${baseUrl}/browse/${issueKey}).`
            ),
            category: mapJiraIssueType(issue.fields?.issuetype?.name),
            priority: mapJiraPriority(issue.fields?.priority?.name),
            risk: 'low',
            repositoryName:
              targetProject?.integrationConfig.githubRepo ||
              targetProject?.repositories[0]?.fullName ||
              `${process.env.GITHUB_ORG || ''}/${process.env.GITHUB_REPO || ''}`,
            targetBranch: targetProject?.integrationConfig.workingBranch?.trim() || 'develop',
          }
        );

        if (created.ok) {
          importedCount += 1;
          importedKeys.push(issueKey);
          importedTicketIds.push(created.ticket.id);
        } else {
          failedKeys.push(`${issueKey} (${created.message})`);
        }
      }

      autoSyncState.lastSyncedAt = new Date().toISOString();
      autoSyncState.lastImportedCount = importedCount;
      autoSyncState.lastScanned = issues.length;
      autoSyncState.lastError = null;

      return {
        ok: true,
        jql: activeJql,
        scanned: issues.length,
        importedCount,
        skippedCount,
        importedKeys,
        importedTicketIds,
        ...(failedKeys.length > 0 ? { failedKeys } : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to sync issues from Jira';
      autoSyncState.lastError = msg;
      return { ok: false, code: 'JIRA_SYNC_FAILED', message: msg, status: 500 };
    } finally {
      autoSyncState.syncing = false;
    }
  };

  inflightSync = run().finally(() => {
    inflightSync = null;
  });

  return inflightSync;
}

/**
 * Starts a clean background poller on the standalone backend server so Jira tickets
 * automatically appear in PostgreSQL without requiring manual task creation or clicking Sync.
 */
export function startJiraAutoSyncPoller(tenantId = 'tenant-msp-default'): void {
  if (autoSyncTimer) return;
  if (process.env.JIRA_AUTO_SYNC_ENABLED === 'false') return;
  if (!isJiraConfigured()) return;

  const intervalMs = Math.max(15_000, Number(process.env.JIRA_AUTO_SYNC_INTERVAL_MS || 45_000));
  autoSyncState.enabled = true;
  autoSyncState.intervalMs = intervalMs;

  // Initial sync shortly after backend boot
  setTimeout(() => {
    void syncJiraIssuesForTenant(tenantId).then((res) => {
      if (res.ok && res.importedCount > 0) {
        console.log(
          `[msp-backend][jira-auto-sync] Boot sync imported ${res.importedCount} issue(s): ${res.importedKeys.join(', ')}`
        );
      }
    });
  }, 3_000);

  autoSyncTimer = setInterval(() => {
    if (!isJiraConfigured()) return;
    void syncJiraIssuesForTenant(tenantId).then((res) => {
      if (res.ok && res.importedCount > 0) {
        console.log(
          `[msp-backend][jira-auto-sync] Imported ${res.importedCount} new Jira issue(s): ${res.importedKeys.join(', ')}`
        );
      }
    });
  }, intervalMs);

  // Do not block process exit
  if (typeof autoSyncTimer.unref === 'function') {
    autoSyncTimer.unref();
  }
}
