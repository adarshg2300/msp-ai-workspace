import type { PriorityLevel, TicketCategory } from '@/domain/models/types';
import {
  extractJiraRequirementSections,
  parseJiraDescription,
} from '@/server/jira/adfParser';
import {
  createTicket,
  getProjectDecryptedSecrets,
  getTicketDetail,
  listProjects,
} from '@/server/repositories/mspRepository';
import { redactSecretsInText, validateExternalHttpsUrl } from '@/server/security/secretVault';
import { scheduleTicketAutoRun } from '@/server/workflow/autoRunner';
import { routeIncomingTicketToRepository } from '@/server/workflow/repoRouter';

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
  intervalMs: Number(process.env.JIRA_AUTO_SYNC_INTERVAL_MS || 20_000),
  syncing: false,
  lastSyncedAt: null,
  lastImportedCount: 0,
  lastScanned: 0,
  lastError: null,
};

let autoSyncTimer: ReturnType<typeof setInterval> | null = null;
let inflightSync: Promise<JiraSyncResult | JiraSyncFailure> | null = null;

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

export async function isAnyJiraConfigured(tenantId = 'tenant-msp-default'): Promise<boolean> {
  if (isJiraConfigured()) return true;
  const projects = await listProjects(tenantId).catch(() => []);
  const globalUrl = (process.env.JIRA_BASE_URL || '').trim();
  const globalEmail = (process.env.JIRA_EMAIL || '').trim();
  const globalToken = (process.env.JIRA_API_TOKEN || '').trim();

  for (const p of projects) {
    if (p.ticketSystem !== 'Jira') continue;
    const site = (p.integrationConfig.jiraSiteUrl || globalUrl).trim();
    const email = (p.integrationConfig.jiraEmail || globalEmail).trim();
    const hasToken = Boolean(p.integrationConfig.hasJiraApiToken || globalToken);
    if (site && email && hasToken) return true;
  }
  return false;
}

export function getJiraAutoSyncStatus(hasProjectJira = false): JiraAutoSyncStatus {
  return {
    ...autoSyncState,
    enabled:
      (isJiraConfigured() || hasProjectJira) &&
      process.env.JIRA_AUTO_SYNC_ENABLED !== 'false',
  };
}

export async function verifyJiraCredentials(params: {
  siteUrl: string;
  email: string;
  apiToken: string;
  projectKey?: string;
}): Promise<{
  ok: boolean;
  message: string;
  displayName?: string;
  projectFound?: boolean;
}> {
  const urlCheck = validateExternalHttpsUrl(params.siteUrl);
  if (!urlCheck.ok) {
    return { ok: false, message: urlCheck.error };
  }
  const baseUrl = urlCheck.normalized;
  const email = (params.email || '').trim();
  const token = (params.apiToken || '').trim();

  if (!baseUrl || !email || !token) {
    return {
      ok: false,
      message: 'Jira Site URL, Jira Email, and Jira API Token are all required.',
    };
  }

  const authHeader = Buffer.from(`${email}:${token}`).toString('base64');
  const headers = {
    Authorization: `Basic ${authHeader}`,
    Accept: 'application/json',
  };

  try {
    const meRes = await fetch(`${baseUrl}/rest/api/3/myself`, { headers, cache: 'no-store' });
    if (!meRes.ok) {
      const errText = redactSecretsInText(await meRes.text(), [token, email]);
      return {
        ok: false,
        message: `Jira authentication failed (${meRes.status}): ${errText.slice(0, 180)}`,
      };
    }
    const meJson = (await meRes.json()) as { displayName?: string; emailAddress?: string };
    const displayName = meJson.displayName || meJson.emailAddress || email;

    const cleanKey = (params.projectKey || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (cleanKey) {
      const projRes = await fetch(
        `${baseUrl}/rest/api/3/project/${encodeURIComponent(cleanKey)}`,
        { headers, cache: 'no-store' }
      );
      if (!projRes.ok) {
        return {
          ok: false,
          displayName,
          projectFound: false,
          message: `Authenticated as ${displayName}, but Jira project "${cleanKey}" was not found or is inaccessible (${projRes.status}).`,
        };
      }
      return {
        ok: true,
        displayName,
        projectFound: true,
        message: `Connected as ${displayName} · Jira project "${cleanKey}" verified.`,
      };
    }

    return {
      ok: true,
      displayName,
      message: `Connected to Jira Cloud as ${displayName}.`,
    };
  } catch (err) {
    return {
      ok: false,
      message: redactSecretsInText(
        err instanceof Error ? err.message : 'Jira network verification error.',
        [token, email]
      ),
    };
  }
}

interface ResolvedJiraCreds {
  baseUrl: string;
  email: string;
  token: string;
  jiraFilterKey: string;
  projectIds: string[];
}

/**
 * Pulls live issues from Jira Cloud REST API v3 and imports any missing ones
 * into PostgreSQL (or memory store), routed to their matching project & repository.
 * Supports per-project Jira Site URL, Email, and API Token with fallback to global env.
 */
export async function syncJiraIssuesForTenant(
  tenantId: string,
  options?: { projectKey?: string }
): Promise<JiraSyncResult | JiraSyncFailure> {
  if (inflightSync) {
    return inflightSync;
  }

  const run = async (): Promise<JiraSyncResult | JiraSyncFailure> => {
    const globalEmail = (process.env.JIRA_EMAIL || '').trim();
    const globalToken = (process.env.JIRA_API_TOKEN || '').trim();
    const globalBaseUrl = (process.env.JIRA_BASE_URL || '').trim().replace(/\/+$/, '');

    autoSyncState.syncing = true;
    try {
      const projects = await listProjects(tenantId);
      if (projects.length === 0) {
        if (!globalBaseUrl || !globalEmail || !globalToken) {
          return {
            ok: false,
            code: 'JIRA_NOT_CONFIGURED',
            message:
              'Add a project and configure Jira credentials (per-project in UI or global JIRA_BASE_URL / JIRA_EMAIL / JIRA_API_TOKEN).',
            status: 400,
          };
        }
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
      const targetProjects = requestedKey
        ? projects.filter(
            (p) =>
              p.projectKey.toUpperCase() === requestedKey ||
              p.integrationConfig.jiraProjectKey.toUpperCase() === requestedKey
          )
        : projects.filter((p) => p.ticketSystem === 'Jira');

      const scopedProjects = targetProjects.length > 0 ? targetProjects : projects;

      // Resolve credentials per project and group identical credential tuples
      const credGroups = new Map<string, ResolvedJiraCreds>();
      for (const proj of scopedProjects) {
        const secrets = await getProjectDecryptedSecrets(tenantId, proj.id);
        const rawUrl = (secrets?.jiraSiteUrl || proj.integrationConfig.jiraSiteUrl || globalBaseUrl)
          .trim()
          .replace(/\/+$/, '');
        const email = (secrets?.jiraEmail || globalEmail).trim();
        const token = (secrets?.jiraApiToken || globalToken).trim();

        if (!rawUrl || !email || !token) continue;
        const urlCheck = validateExternalHttpsUrl(rawUrl);
        if (!urlCheck.ok) {
          return { ok: false, code: 'INVALID_JIRA_URL', message: urlCheck.error, status: 400 };
        }

        const filterKey = requestedKey
          ? (secrets?.jiraProjectKey || proj.integrationConfig.jiraProjectKey || requestedKey)
              .trim()
              .toUpperCase()
              .replace(/[^A-Z0-9_-]/g, '')
          : '';

        const groupKey = `${urlCheck.normalized}::${email}::${token}::${filterKey}`;
        const existing = credGroups.get(groupKey);
        if (existing) {
          existing.projectIds.push(proj.id);
        } else {
          credGroups.set(groupKey, {
            baseUrl: urlCheck.normalized,
            email,
            token,
            jiraFilterKey: filterKey,
            projectIds: [proj.id],
          });
        }
      }

      if (credGroups.size === 0) {
        return {
          ok: false,
          code: 'JIRA_NOT_CONFIGURED',
          message:
            'Jira credentials (Site URL, Email, API Token) are not configured for this project or backend environment.',
          status: 400,
        };
      }

      const multipleDistinctGroups = credGroups.size > 1;
      let totalScanned = 0;
      let totalImported = 0;
      let totalSkipped = 0;
      const allImportedKeys: string[] = [];
      const allImportedTicketIds: string[] = [];
      const allFailedKeys: string[] = [];
      const executedJqls: string[] = [];

      for (const group of credGroups.values()) {
        const { baseUrl, email, token } = group;
        const groupProjects = projects.filter((p) => group.projectIds.includes(p.id));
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
                'components',
              ],
            }),
          });

        // If syncing multiple distinct Jira accounts/sites, scope JQL to the group's Jira project keys
        const groupProjectKeys = Array.from(
          new Set(
            groupProjects
              .map((p) =>
                (p.integrationConfig.jiraProjectKey || p.projectKey || '')
                  .trim()
                  .toUpperCase()
                  .replace(/[^A-Z0-9_-]/g, '')
              )
              .filter(Boolean)
          )
        );

        let initialJql = 'updated >= -90d ORDER BY updated DESC';
        if (group.jiraFilterKey) {
          initialJql = `project = "${group.jiraFilterKey}" ORDER BY updated DESC`;
        } else if (multipleDistinctGroups && groupProjectKeys.length > 0) {
          const list = groupProjectKeys.map((k) => `"${k}"`).join(', ');
          initialJql = `project IN (${list}) ORDER BY updated DESC`;
        }

        let activeJql = initialJql;
        let searchRes = await runJqlSearch(activeJql);

        // Fallback: if Jira Cloud rejects a date-only query as unbounded, discover accessible Jira projects and bound with project IN (...)
        if (!searchRes.ok && searchRes.status === 400 && !group.jiraFilterKey) {
          const firstErrText = redactSecretsInText(await searchRes.text(), [token, email]);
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
              for (const k of groupProjectKeys) discoveredKeys.add(k);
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
          const errText = redactSecretsInText(await searchRes.text(), [token, email]);
          const msg = `Jira API error (${searchRes.status}): ${errText.slice(0, 200)}`;
          autoSyncState.lastError = msg;
          return { ok: false, code: 'JIRA_SYNC_ERROR', message: msg, status: 502 };
        }

        executedJqls.push(activeJql);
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
              labels?: string[];
              components?: Array<{ name?: string }>;
            };
          }>;
        };

        const issues = searchJson.issues ?? [];
        totalScanned += issues.length;

        for (const issue of issues) {
          const issueKey = issue.key?.trim().toUpperCase();
          if (!issueKey) continue;

          const existing = await getTicketDetail(tenantId, issueKey);
          if (existing) {
            totalSkipped += 1;
            continue;
          }

          const issueProjKey = (
            issue.fields?.project?.key ||
            issueKey.split('-')[0] ||
            ''
          ).toUpperCase();
          const targetProject =
            groupProjects.find(
              (p) =>
                p.projectKey.toUpperCase() === issueProjKey ||
                p.integrationConfig.jiraProjectKey.toUpperCase() === issueProjKey
            ) ||
            projects.find(
              (p) =>
                p.projectKey.toUpperCase() === issueProjKey ||
                p.integrationConfig.jiraProjectKey.toUpperCase() === issueProjKey
            ) ||
            groupProjects[0] ||
            projects[0];

          const envRepo =
            process.env.GITHUB_ORG && process.env.GITHUB_REPO
              ? `${process.env.GITHUB_ORG}/${process.env.GITHUB_REPO}`
              : '';

          const parsedDesc = parseJiraDescription(
            issue.fields?.description,
            `Synced automatically from Jira Cloud (${baseUrl}/browse/${issueKey}).`
          );
          const sections = extractJiraRequirementSections(parsedDesc);
          const issueTitle = issue.fields?.summary || `Jira Issue ${issueKey}`;
          const issueLabels = Array.isArray(issue.fields?.labels) ? issue.fields.labels : [];
          const issueComponents = Array.isArray(issue.fields?.components)
            ? issue.fields.components.map((c) => c?.name || '').filter(Boolean)
            : [];

          const routing = routeIncomingTicketToRepository(targetProject, {
            title: issueTitle,
            description: sections.description,
            labels: issueLabels,
            components: issueComponents,
          });

          const routedRepo = routing.matched ? routing.repo : null;
          const isAmbiguousMultiRepo = routing.ambiguous;

          const created = await createTicket(
            tenantId,
            issue.fields?.reporter?.displayName || 'Jira Cloud Auto-Sync',
            {
              projectId: targetProject?.id,
              ticketKey: issueKey,
              title: issueTitle,
              description: sections.description,
              expectedBehaviour: sections.expectedBehaviour || undefined,
              rawAcceptanceCriteria:
                sections.rawAcceptanceCriteria.length > 0
                  ? sections.rawAcceptanceCriteria
                  : undefined,
              category: mapJiraIssueType(issue.fields?.issuetype?.name),
              priority: mapJiraPriority(issue.fields?.priority?.name),
              risk: 'low',
              repositoryId: routedRepo?.id,
              repositoryName: isAmbiguousMultiRepo
                ? ''
                : routedRepo?.fullName ||
                  targetProject?.integrationConfig.githubRepo ||
                  targetProject?.repositories[0]?.fullName ||
                  envRepo,
              allowUnresolvedRepo: isAmbiguousMultiRepo,
              targetBranch:
                routedRepo?.defaultBranch?.trim() ||
                targetProject?.integrationConfig.workingBranch?.trim() ||
                'develop',
            }
          );

          if (created.ok) {
            totalImported += 1;
            allImportedKeys.push(issueKey);
            allImportedTicketIds.push(created.ticket.id);
            if (created.ticket.aiEligible) {
              await scheduleTicketAutoRun(tenantId, created.ticket.id, {
                actor: 'Jira Auto-Sync',
              });
            }
          } else {
            allFailedKeys.push(`${issueKey} (${created.message})`);
          }
        }
      }

      autoSyncState.lastSyncedAt = new Date().toISOString();
      autoSyncState.lastImportedCount = totalImported;
      autoSyncState.lastScanned = totalScanned;
      autoSyncState.lastError = null;

      return {
        ok: true,
        jql: executedJqls[0] || '',
        scanned: totalScanned,
        importedCount: totalImported,
        skippedCount: totalSkipped,
        importedKeys: allImportedKeys,
        importedTicketIds: allImportedTicketIds,
        ...(allFailedKeys.length > 0 ? { failedKeys: allFailedKeys } : {}),
      };
    } catch (err) {
      const msg = redactSecretsInText(
        err instanceof Error ? err.message : 'Failed to sync issues from Jira',
        [globalToken, globalEmail]
      );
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
 * automatically appear in PostgreSQL and auto-start for BOTH env-configured and UI-configured projects.
 */
export function startJiraAutoSyncPoller(tenantId = 'tenant-msp-default'): void {
  if (autoSyncTimer) return;
  if (process.env.JIRA_AUTO_SYNC_ENABLED === 'false') return;

  const intervalMs = Math.max(10_000, Number(process.env.JIRA_AUTO_SYNC_INTERVAL_MS || 20_000));
  autoSyncState.intervalMs = intervalMs;

  // Initial sync shortly after backend boot (only runs network calls if Jira is configured)
  setTimeout(() => {
    void isAnyJiraConfigured(tenantId).then((configured) => {
      autoSyncState.enabled = configured;
      if (!configured) return;
      return syncJiraIssuesForTenant(tenantId).then((res) => {
        if (res.ok && res.importedCount > 0) {
          console.log(
            `[msp-backend][jira-auto-sync] Boot sync imported & auto-started ${res.importedCount} issue(s): ${res.importedKeys.join(', ')}`
          );
        }
      });
    });
  }, 3_000);

  autoSyncTimer = setInterval(() => {
    void isAnyJiraConfigured(tenantId).then((configured) => {
      autoSyncState.enabled = configured;
      if (!configured) return;
      return syncJiraIssuesForTenant(tenantId).then((res) => {
        if (res.ok && res.importedCount > 0) {
          console.log(
            `[msp-backend][jira-auto-sync] Imported & auto-started ${res.importedCount} new Jira issue(s): ${res.importedKeys.join(', ')}`
          );
        }
      });
    });
  }, intervalMs);

  // Do not block process exit
  if (typeof autoSyncTimer.unref === 'function') {
    autoSyncTimer.unref();
  }
}
