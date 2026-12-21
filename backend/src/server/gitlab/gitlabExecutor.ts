import crypto from 'node:crypto';
import { validateBranchTarget } from '@/domain/state-machine/workflowMachine';
import { redactSecretsInText } from '@/server/security/secretVault';
import {
  computeLineDiff,
  isSafeRepoPath,
  type CommittedFileSummary,
  type GithubExecutionResult,
  type GithubMergeExecutionResult,
  type PlannedFileEdit,
  type RepoBranchInfo,
  type RepoFileContent,
  type RepoTreeResult,
} from '@/server/github/gitExecutor';

const GITLAB_FETCH_TIMEOUT_MS = 15_000;
const GITLAB_READ_CACHE_TTL_MS = 45_000;
const DEFAULT_GITLAB_BASE_URL = 'https://gitlab.com';

const GITLAB_URL_SUBPATHS = new Set([
  '-',
  'tree',
  'blob',
  'branches',
  'commits',
  'commit',
  'merge_requests',
  'issues',
  'pipelines',
  'releases',
  'settings',
  'wikis',
  'compare',
]);

interface CachedGitlabTreeEntry {
  expiresAt: number;
  value: RepoTreeResult;
}

interface CachedGitlabFileEntry {
  expiresAt: number;
  value: RepoFileContent;
}

const gitlabTreeCache = new Map<string, CachedGitlabTreeEntry>();
const gitlabFileCache = new Map<string, CachedGitlabFileEntry>();

function isTestRuntimeEnv(): boolean {
  return process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
}

function tokenFingerprint(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex').slice(0, 8);
}

function shouldUseReadCache(options?: { bypassCache?: boolean; forceCacheInTest?: boolean }): boolean {
  if (options?.bypassCache) return false;
  if (options?.forceCacheInTest) return true;
  return !isTestRuntimeEnv();
}

export function invalidateGitlabReadCache(repoPath?: string): void {
  if (!repoPath) {
    gitlabTreeCache.clear();
    gitlabFileCache.clear();
    return;
  }
  const clean = normalizeGitlabRepoSlug(repoPath).repoPath.toLowerCase();
  for (const key of gitlabTreeCache.keys()) {
    if (key.toLowerCase().includes(`|${clean}@`)) {
      gitlabTreeCache.delete(key);
    }
  }
  for (const key of gitlabFileCache.keys()) {
    if (key.toLowerCase().includes(`|${clean}@`)) {
      gitlabFileCache.delete(key);
    }
  }
}

export function normalizeGitlabBaseUrl(input?: string): string {
  const raw = (input || process.env.GITLAB_URL || DEFAULT_GITLAB_BASE_URL).trim();
  if (!raw) return DEFAULT_GITLAB_BASE_URL;
  const withProto = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const u = new URL(withProto);
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`.replace(/\/api\/v4$/i, '');
  } catch {
    return DEFAULT_GITLAB_BASE_URL;
  }
}

export function isLikelyGitlabUrl(input: string): boolean {
  const lower = (input || '').trim().toLowerCase();
  if (!lower) return false;
  return (
    lower.includes('gitlab.com') ||
    /(?:https?:\/\/|git@)[^/\s]*gitlab[^/\s]*[:/]/i.test(lower) ||
    lower.includes('/-/merge_requests') ||
    lower.includes('/-/tree/')
  );
}

/**
 * Normalizes any GitLab repository input:
 * - https://gitlab.com/group/subgroup/repo(.git)(/-/tree/develop)
 * - https://gitlab.company.com/team/app
 * - git@gitlab.com:group/subgroup/repo.git
 * - group/repo or group/subgroup/repo
 * Preserves nested GitLab subgroups (2+ path segments).
 */
export function normalizeGitlabRepoSlug(
  input: string,
  defaultNamespace = ''
): { repoPath: string; detectedBaseUrl?: string } {
  const trimmed = (input || '').trim();
  if (!trimmed) return { repoPath: '' };

  const cleanDefaultNs = (defaultNamespace || '').trim().replace(/^\/+|\/+$/g, '');

  // 1. HTTPS / HTTP URL
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const baseUrl = `${u.protocol}//${u.host}`;
      const rawSegments = u.pathname
        .split('/')
        .map((s) => s.trim())
        .filter(Boolean);
      const pathSegments: string[] = [];
      for (const seg of rawSegments) {
        if (GITLAB_URL_SUBPATHS.has(seg.toLowerCase())) break;
        pathSegments.push(seg);
      }
      if (pathSegments.length < 2) return { repoPath: '', detectedBaseUrl: baseUrl };
      pathSegments[pathSegments.length - 1] = pathSegments[pathSegments.length - 1].replace(/\.git$/i, '');
      if (pathSegments.some((s) => !s || !/^[A-Za-z0-9._-]+$/.test(s))) {
        return { repoPath: '', detectedBaseUrl: baseUrl };
      }
      return { repoPath: pathSegments.join('/'), detectedBaseUrl: baseUrl };
    } catch {
      return { repoPath: '' };
    }
  }

  // 2. SSH URL: git@gitlab.com:group/subgroup/repo.git or ssh://git@host/group/repo.git
  const sshMatch = trimmed.match(/^(?:ssh:\/\/)?git@([^:/\s]+)[:/]([^\s?#]+)$/i);
  if (sshMatch) {
    const host = sshMatch[1];
    const rest = sshMatch[2].replace(/\.git$/i, '');
    const parts = rest.split('/').map((s) => s.trim()).filter(Boolean);
    if (parts.length < 2 || parts.some((s) => !/^[A-Za-z0-9._-]+$/.test(s))) {
      return { repoPath: '', detectedBaseUrl: `https://${host}` };
    }
    return { repoPath: parts.join('/'), detectedBaseUrl: `https://${host}` };
  }

  // 3. Plain namespace/project or group/subgroup/project
  const withoutQuery = trimmed.split(/[?#]/)[0].trim();
  const hasTrailingSlash = withoutQuery.endsWith('/');
  const rawParts = withoutQuery
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);

  if (rawParts.length === 0) return { repoPath: '' };

  if (rawParts.length === 1) {
    if (hasTrailingSlash || !cleanDefaultNs) return { repoPath: '' };
    const project = rawParts[0].replace(/\.git$/i, '');
    if (!/^[A-Za-z0-9._-]+$/.test(project)) return { repoPath: '' };
    return { repoPath: `${cleanDefaultNs}/${project}` };
  }

  const cleanParts: string[] = [];
  for (const seg of rawParts) {
    if (GITLAB_URL_SUBPATHS.has(seg.toLowerCase())) break;
    cleanParts.push(seg);
  }
  if (cleanParts.length < 2) return { repoPath: '' };
  cleanParts[cleanParts.length - 1] = cleanParts[cleanParts.length - 1].replace(/\.git$/i, '');
  if (cleanParts.some((s) => !s || !/^[A-Za-z0-9._-]+$/.test(s))) {
    return { repoPath: '' };
  }
  return { repoPath: cleanParts.join('/') };
}

function getGitlabToken(overrideToken?: string): string {
  return (overrideToken || process.env.GITLAB_TOKEN || '').trim();
}

function gitlabHeaders(token: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': 'msp-ai-workspace',
  };
  if (token) {
    headers['PRIVATE-TOKEN'] = token;
  }
  return headers;
}

async function fetchGitlab(
  url: string,
  init: RequestInit = {},
  timeoutMs = GITLAB_FETCH_TIMEOUT_MS
): Promise<Response> {
  if (init.signal) return fetch(url, init);
  const signal =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(timeoutMs)
      : undefined;
  return fetch(url, signal ? { ...init, signal } : init);
}

function parseGitlabErrorMessage(bodyText: string): string {
  const trimmed = (bodyText || '').trim();
  if (!trimmed) return 'Unknown error';
  try {
    const parsed = JSON.parse(trimmed) as { message?: unknown; error?: unknown };
    if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim();
    if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error.trim();
    if (parsed.message && typeof parsed.message === 'object') {
      return JSON.stringify(parsed.message).slice(0, 200);
    }
  } catch {
    // plain text fallback
  }
  return trimmed.slice(0, 200);
}

function encodeProjectId(repoPath: string): string {
  return encodeURIComponent(repoPath);
}

export async function verifyGitlabCredentials(params: {
  gitlabToken?: string;
  repoFullName?: string;
  baseUrl?: string;
}): Promise<{
  ok: boolean;
  status: number;
  message: string;
  login?: string;
  repo?: string;
  permissions?: { push?: boolean; pull?: boolean; admin?: boolean };
}> {
  const parsed = normalizeGitlabRepoSlug(params.repoFullName || '');
  const baseUrl = normalizeGitlabBaseUrl(params.baseUrl || parsed.detectedBaseUrl);
  const token = getGitlabToken(params.gitlabToken);

  if (!token) {
    return {
      ok: false,
      status: 400,
      message: 'No GitLab Access Token provided. Enter a Personal or Project Access Token (glpat-...) with api scope.',
    };
  }

  let username: string | undefined;
  try {
    const userRes = await fetchGitlab(`${baseUrl}/api/v4/user`, {
      headers: gitlabHeaders(token),
    });
    if (userRes.ok) {
      const userData = (await userRes.json()) as { username?: string };
      username = userData.username;
    } else if (userRes.status === 401) {
      const body = parseGitlabErrorMessage(await userRes.text());
      return {
        ok: false,
        status: 401,
        message: redactSecretsInText(`GitLab token rejected (${body}). Check your glpat token.`, [token]),
      };
    }
  } catch (err) {
    return {
      ok: false,
      status: 502,
      message: redactSecretsInText(
        `Unable to reach GitLab at ${baseUrl}: ${err instanceof Error ? err.message : 'network error'}`,
        [token]
      ),
    };
  }

  if (!parsed.repoPath) {
    return {
      ok: true,
      status: 200,
      login: username,
      message: username
        ? `GitLab token verified for @${username} (${baseUrl}). Enter group/project to verify repository permissions.`
        : `GitLab token accepted by ${baseUrl}. Enter group/project to verify repository permissions.`,
    };
  }

  try {
    const projRes = await fetchGitlab(
      `${baseUrl}/api/v4/projects/${encodeProjectId(parsed.repoPath)}`,
      { headers: gitlabHeaders(token) }
    );
    if (!projRes.ok) {
      const msg = parseGitlabErrorMessage(await projRes.text());
      return {
        ok: false,
        status: projRes.status,
        login: username,
        repo: parsed.repoPath,
        message: redactSecretsInText(
          `GitLab project "${parsed.repoPath}" returned HTTP ${projRes.status}: ${msg}`,
          [token]
        ),
      };
    }

    const proj = (await projRes.json()) as {
      path_with_namespace?: string;
      permissions?: {
        project_access?: { access_level?: number } | null;
        group_access?: { access_level?: number } | null;
      };
    };
    const accessLevel = Math.max(
      proj.permissions?.project_access?.access_level ?? 0,
      proj.permissions?.group_access?.access_level ?? 0
    );
    // GitLab access levels: 10=Guest, 20=Reporter, 30=Developer (push), 40=Maintainer, 50=Owner
    const canPush = accessLevel >= 30 || accessLevel === 0; // project access tokens may omit permissions block
    const isAdmin = accessLevel >= 40;
    const resolvedPath = proj.path_with_namespace || parsed.repoPath;

    return {
      ok: true,
      status: 200,
      login: username,
      repo: resolvedPath,
      permissions: { pull: true, push: canPush, admin: isAdmin },
      message: username
        ? `Connected to GitLab (${resolvedPath}) as @${username}${accessLevel ? ` (level ${accessLevel})` : ''}.`
        : `Connected to GitLab project ${resolvedPath} (${baseUrl}).`,
    };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      login: username,
      repo: parsed.repoPath,
      message: redactSecretsInText(
        `GitLab project check failed: ${err instanceof Error ? err.message : 'network error'}`,
        [token]
      ),
    };
  }
}

export async function listGitlabRepoBranches(
  repoFullName: string,
  overrideToken?: string,
  baseUrlInput?: string
): Promise<{
  ok: boolean;
  repo: string;
  defaultBranch?: string;
  branches: RepoBranchInfo[];
  source: 'gitlab-live' | 'fallback';
  error?: string;
}> {
  const parsed = normalizeGitlabRepoSlug(repoFullName);
  const baseUrl = normalizeGitlabBaseUrl(baseUrlInput || parsed.detectedBaseUrl);
  const token = getGitlabToken(overrideToken);

  if (!parsed.repoPath) {
    return {
      ok: false,
      repo: repoFullName,
      branches: [
        { name: 'main', protected: true },
        { name: 'develop', protected: false },
      ],
      source: 'fallback',
      error: 'Enter a valid GitLab repository path like group/project or full GitLab URL.',
    };
  }

  try {
    const encoded = encodeProjectId(parsed.repoPath);
    const [projRes, branchRes] = await Promise.all([
      fetchGitlab(`${baseUrl}/api/v4/projects/${encoded}`, { headers: gitlabHeaders(token) }),
      fetchGitlab(`${baseUrl}/api/v4/projects/${encoded}/repository/branches?per_page=100`, {
        headers: gitlabHeaders(token),
      }),
    ]);

    if (!branchRes.ok) {
      const msg = parseGitlabErrorMessage(await branchRes.text());
      return {
        ok: false,
        repo: parsed.repoPath,
        branches: [
          { name: 'main', protected: true },
          { name: 'develop', protected: false },
        ],
        source: 'fallback',
        error: redactSecretsInText(`GitLab branches HTTP ${branchRes.status}: ${msg}`, [token]),
      };
    }

    let defaultBranch: string | undefined;
    if (projRes.ok) {
      const proj = (await projRes.json()) as { default_branch?: string };
      defaultBranch = proj.default_branch;
    }

    const rawBranches = (await branchRes.json()) as Array<{
      name: string;
      protected?: boolean;
      commit?: { id?: string };
    }>;

    const branches: RepoBranchInfo[] = (Array.isArray(rawBranches) ? rawBranches : []).map((b) => ({
      name: b.name,
      protected: Boolean(b.protected),
      sha: b.commit?.id,
    }));

    return {
      ok: true,
      repo: parsed.repoPath,
      defaultBranch,
      branches,
      source: 'gitlab-live',
    };
  } catch (err) {
    return {
      ok: false,
      repo: parsed.repoPath,
      branches: [
        { name: 'main', protected: true },
        { name: 'develop', protected: false },
      ],
      source: 'fallback',
      error: redactSecretsInText(
        err instanceof Error ? err.message : 'Failed to load GitLab branches',
        [token]
      ),
    };
  }
}

export async function listGitlabRepoFilesWithFallback(
  repoFullName: string,
  preferredRefs: string[],
  overrideToken?: string,
  options?: { bypassCache?: boolean; forceCacheInTest?: boolean; baseUrl?: string }
): Promise<RepoTreeResult> {
  const parsed = normalizeGitlabRepoSlug(repoFullName);
  const baseUrl = normalizeGitlabBaseUrl(options?.baseUrl || parsed.detectedBaseUrl);
  const token = getGitlabToken(overrideToken);

  if (!parsed.repoPath || !token) {
    return {
      files: [],
      resolvedRef: preferredRefs[0] || 'develop',
      error: !parsed.repoPath ? 'Invalid GitLab repository path.' : 'GitLab token not configured.',
    };
  }

  const refs = Array.from(new Set(preferredRefs.map((r) => r.trim()).filter(Boolean)));
  if (refs.length === 0) refs.push('develop', 'main', 'master');

  const encoded = encodeProjectId(parsed.repoPath);
  const useCache = shouldUseReadCache(options);
  let lastError = '';

  for (const ref of refs) {
    const cacheKey = `${baseUrl}|${tokenFingerprint(token)}|${parsed.repoPath.toLowerCase()}@${ref}`;
    if (useCache) {
      const hit = gitlabTreeCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        return hit.value;
      }
    }

    try {
      const files: string[] = [];
      let truncated = false;
      for (let page = 1; page <= 5; page++) {
        const res = await fetchGitlab(
          `${baseUrl}/api/v4/projects/${encoded}/repository/tree?recursive=true&per_page=100&page=${page}&ref=${encodeURIComponent(ref)}`,
          { headers: gitlabHeaders(token) }
        );
        if (!res.ok) {
          lastError = `HTTP ${res.status}: ${parseGitlabErrorMessage(await res.text())}`;
          files.length = 0;
          break;
        }
        const entries = (await res.json()) as Array<{ type?: string; path?: string }>;
        if (!Array.isArray(entries) || entries.length === 0) break;
        for (const item of entries) {
          if (item.type === 'blob' && item.path) {
            files.push(item.path);
          }
        }
        const nextPage = res.headers.get('x-next-page');
        if (!nextPage || nextPage === '0') break;
        if (page === 5) truncated = true;
      }

      if (files.length > 0) {
        const result: RepoTreeResult = { files, resolvedRef: ref, truncated };
        if (useCache) {
          gitlabTreeCache.set(cacheKey, {
            expiresAt: Date.now() + GITLAB_READ_CACHE_TTL_MS,
            value: result,
          });
        }
        return result;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'GitLab tree fetch failed';
    }
  }

  return {
    files: [],
    resolvedRef: refs[0],
    error: redactSecretsInText(lastError || 'Could not read GitLab repository tree', [token]),
  };
}

export async function fetchGitlabRepoFileContent(
  repoFullName: string,
  filePath: string,
  ref = 'develop',
  overrideToken?: string,
  options?: { bypassCache?: boolean; forceCacheInTest?: boolean; baseUrl?: string }
): Promise<RepoFileContent | null> {
  const parsed = normalizeGitlabRepoSlug(repoFullName);
  const baseUrl = normalizeGitlabBaseUrl(options?.baseUrl || parsed.detectedBaseUrl);
  const token = getGitlabToken(overrideToken);
  if (!parsed.repoPath || !token || !filePath) return null;

  const cleanPath = filePath.replace(/^\/+/, '');
  const useCache = shouldUseReadCache(options);
  const cacheKey = `${baseUrl}|${tokenFingerprint(token)}|${parsed.repoPath.toLowerCase()}@${ref}:${cleanPath}`;

  if (useCache) {
    const hit = gitlabFileCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return hit.value;
    }
  }

  try {
    const res = await fetchGitlab(
      `${baseUrl}/api/v4/projects/${encodeProjectId(parsed.repoPath)}/repository/files/${encodeURIComponent(cleanPath)}?ref=${encodeURIComponent(ref)}`,
      { headers: gitlabHeaders(token) }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      file_path?: string;
      blob_id?: string;
      last_commit_id?: string;
      content?: string;
      encoding?: string;
    };
    const content =
      data.encoding === 'base64' && typeof data.content === 'string'
        ? Buffer.from(data.content, 'base64').toString('utf8')
        : data.content || '';
    const fileObj: RepoFileContent = {
      path: data.file_path || cleanPath,
      sha: data.blob_id || data.last_commit_id || '',
      content,
    };
    if (useCache) {
      gitlabFileCache.set(cacheKey, {
        expiresAt: Date.now() + GITLAB_READ_CACHE_TTL_MS,
        value: fileObj,
      });
    }
    return fileObj;
  } catch {
    return null;
  }
}

export async function hasOpenGitlabMergeRequestForBranch(
  repoFullName: string,
  branch: string,
  overrideToken?: string,
  baseUrlInput?: string
): Promise<boolean> {
  const parsed = normalizeGitlabRepoSlug(repoFullName);
  const baseUrl = normalizeGitlabBaseUrl(baseUrlInput || parsed.detectedBaseUrl);
  const token = getGitlabToken(overrideToken);
  if (!parsed.repoPath || !token || !branch) return false;

  try {
    const res = await fetchGitlab(
      `${baseUrl}/api/v4/projects/${encodeProjectId(parsed.repoPath)}/merge_requests?state=opened&source_branch=${encodeURIComponent(branch)}`,
      { headers: gitlabHeaders(token) }
    );
    if (!res.ok) return false;
    const list = (await res.json()) as Array<{ iid?: number }>;
    return Array.isArray(list) && list.length > 0;
  } catch {
    return false;
  }
}

export async function executeGitlabBranchCommitAndMr(params: {
  repoFullName: string;
  ticketKey: string;
  title: string;
  branchName: string;
  targetBranch?: string;
  protectedBranch?: string;
  edits: PlannedFileEdit[];
  prBody: string;
  commitMessagePrefix?: string;
  githubToken?: string;
  baseUrl?: string;
}): Promise<GithubExecutionResult> {
  const logs: string[] = [];
  const parsed = normalizeGitlabRepoSlug(params.repoFullName);
  const baseUrl = normalizeGitlabBaseUrl(params.baseUrl || parsed.detectedBaseUrl);
  const token = getGitlabToken(params.githubToken);
  const targetBranch = (params.targetBranch || 'develop').trim() || 'develop';
  const protectedBranch = (params.protectedBranch || 'master').trim() || 'master';

  const branchCheck = validateBranchTarget(targetBranch, {
    allowedTargetBranch: targetBranch,
    protectedBranch,
  });
  if (!branchCheck.allowed) {
    return {
      ok: false,
      repo: parsed.repoPath || params.repoFullName,
      branch: params.branchName,
      baseBranch: targetBranch,
      headSha: '',
      filesCommitted: [],
      logs: [`BLOCKED: ${branchCheck.reason}`],
      error: branchCheck.reason,
    };
  }

  if (!params.branchName.startsWith('ai/')) {
    return {
      ok: false,
      repo: parsed.repoPath || params.repoFullName,
      branch: params.branchName,
      baseBranch: targetBranch,
      headSha: '',
      filesCommitted: [],
      logs: [`BLOCKED: Feature branch "${params.branchName}" must start with "ai/".`],
      error: `Feature branch "${params.branchName}" must start with "ai/".`,
    };
  }

  if (!parsed.repoPath || !token) {
    return {
      ok: false,
      repo: parsed.repoPath || params.repoFullName,
      branch: params.branchName,
      baseBranch: targetBranch,
      headSha: '',
      filesCommitted: [],
      logs: ['GitLab repository path or access token is missing.'],
      error: 'GitLab repository path or access token is missing.',
    };
  }

  const safeEdits = params.edits.filter((e) => isSafeRepoPath(e.path));
  if (safeEdits.length === 0) {
    return {
      ok: false,
      repo: parsed.repoPath,
      branch: params.branchName,
      baseBranch: targetBranch,
      headSha: '',
      filesCommitted: [],
      logs: ['No safe repository file edits to commit.'],
      error: 'No safe repository file edits to commit.',
    };
  }

  const encoded = encodeProjectId(parsed.repoPath);
  const headers = gitlabHeaders(token);

  try {
    // 1. Check if feature branch exists; if not, create it from targetBranch (or default fallback)
    const branchCheckRes = await fetchGitlab(
      `${baseUrl}/api/v4/projects/${encoded}/repository/branches/${encodeURIComponent(params.branchName)}`,
      { headers }
    );

    if (!branchCheckRes.ok) {
      let baseRefToUse = targetBranch;
      const targetCheck = await fetchGitlab(
        `${baseUrl}/api/v4/projects/${encoded}/repository/branches/${encodeURIComponent(targetBranch)}`,
        { headers }
      );
      if (!targetCheck.ok) {
        // Ensure target working branch exists from default branch before branching ai/*
        const projRes = await fetchGitlab(`${baseUrl}/api/v4/projects/${encoded}`, { headers });
        const projData = projRes.ok ? ((await projRes.json()) as { default_branch?: string }) : {};
        const fallbackRef = projData.default_branch || 'main';
        const createTargetRes = await fetchGitlab(
          `${baseUrl}/api/v4/projects/${encoded}/repository/branches`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({ branch: targetBranch, ref: fallbackRef }),
          }
        );
        if (createTargetRes.ok) {
          logs.push(`Created working branch "${targetBranch}" from "${fallbackRef}" on GitLab.`);
        } else {
          baseRefToUse = fallbackRef;
        }
      }

      const createBranchRes = await fetchGitlab(
        `${baseUrl}/api/v4/projects/${encoded}/repository/branches`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ branch: params.branchName, ref: baseRefToUse }),
        }
      );
      if (!createBranchRes.ok) {
        const msg = parseGitlabErrorMessage(await createBranchRes.text());
        return {
          ok: false,
          repo: parsed.repoPath,
          branch: params.branchName,
          baseBranch: targetBranch,
          headSha: '',
          filesCommitted: [],
          logs,
          error: redactSecretsInText(`Failed to create GitLab branch "${params.branchName}": ${msg}`, [token]),
        };
      }
      logs.push(`Created GitLab branch "${params.branchName}" from "${baseRefToUse}".`);
    } else {
      logs.push(`Reusing existing GitLab branch "${params.branchName}".`);
    }

    // 2. Build atomic multi-file commit actions via GitLab Commits API
    const actions: Array<{ action: 'create' | 'update'; file_path: string; content: string }> = [];
    const diffSummaries: Array<{
      edit: PlannedFileEdit;
      status: 'added' | 'modified';
      diff: ReturnType<typeof computeLineDiff>;
    }> = [];

    for (const edit of safeEdits) {
      const cleanPath = edit.path.replace(/^\/+/, '');
      const existingOnBranch = await fetchGitlabRepoFileContent(
        parsed.repoPath,
        cleanPath,
        params.branchName,
        token,
        { bypassCache: true, baseUrl }
      );
      const glAction: 'create' | 'update' = existingOnBranch ? 'update' : 'create';
      const oldContent = existingOnBranch ? existingOnBranch.content : edit.oldContent || '';
      const diff = computeLineDiff(oldContent, edit.newContent);
      actions.push({
        action: glAction,
        file_path: cleanPath,
        content: edit.newContent,
      });
      diffSummaries.push({
        edit: { ...edit, path: cleanPath },
        status: glAction === 'create' ? 'added' : 'modified',
        diff,
      });
    }

    const commitMsg = `${params.commitMessagePrefix || params.ticketKey}: ${params.title}`;
    const commitRes = await fetchGitlab(
      `${baseUrl}/api/v4/projects/${encoded}/repository/commits`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          branch: params.branchName,
          commit_message: commitMsg,
          actions,
        }),
      }
    );

    if (!commitRes.ok) {
      const msg = parseGitlabErrorMessage(await commitRes.text());
      return {
        ok: false,
        repo: parsed.repoPath,
        branch: params.branchName,
        baseBranch: targetBranch,
        headSha: '',
        filesCommitted: [],
        logs,
        error: redactSecretsInText(`GitLab commit failed (HTTP ${commitRes.status}): ${msg}`, [token]),
      };
    }

    const commitData = (await commitRes.json()) as { id?: string; web_url?: string };
    const headSha = commitData.id || '';
    const commitUrl = commitData.web_url || `${baseUrl}/${parsed.repoPath}/-/commit/${headSha}`;
    logs.push(`Committed ${actions.length} file(s) to GitLab ${params.branchName} (${headSha.slice(0, 8)}).`);
    invalidateGitlabReadCache(parsed.repoPath);

    const filesCommitted: CommittedFileSummary[] = diffSummaries.map(({ edit, status, diff }) => ({
      path: edit.path,
      status,
      added_lines: diff.added,
      removed_lines: diff.removed,
      diff_preview: diff.preview,
      commitSha: headSha,
      commitUrl,
    }));

    // 3. Open or update GitLab Merge Request targeting targetBranch
    const mrTitle = `${params.ticketKey}: ${params.title}`;
    let mrNumber: number | undefined;
    let mrUrl: string | undefined;

    const existingMrRes = await fetchGitlab(
      `${baseUrl}/api/v4/projects/${encoded}/merge_requests?state=opened&source_branch=${encodeURIComponent(params.branchName)}`,
      { headers }
    );
    const existingMrs = existingMrRes.ok
      ? ((await existingMrRes.json()) as Array<{ iid?: number; web_url?: string }>)
      : [];

    if (Array.isArray(existingMrs) && existingMrs.length > 0 && existingMrs[0].iid) {
      mrNumber = existingMrs[0].iid;
      mrUrl = existingMrs[0].web_url;
      await fetchGitlab(
        `${baseUrl}/api/v4/projects/${encoded}/merge_requests/${mrNumber}`,
        {
          method: 'PUT',
          headers,
          body: JSON.stringify({
            title: mrTitle,
            description: params.prBody,
            target_branch: targetBranch,
          }),
        }
      ).catch(() => {});
      logs.push(`Updated existing GitLab MR !${mrNumber} → ${targetBranch}.`);
    } else {
      const createMrRes = await fetchGitlab(
        `${baseUrl}/api/v4/projects/${encoded}/merge_requests`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            source_branch: params.branchName,
            target_branch: targetBranch,
            title: mrTitle,
            description: params.prBody,
            remove_source_branch: true,
          }),
        }
      );
      if (createMrRes.ok) {
        const mr = (await createMrRes.json()) as { iid?: number; web_url?: string };
        mrNumber = mr.iid;
        mrUrl = mr.web_url;
        logs.push(`Opened GitLab MR !${mrNumber} (${params.branchName} → ${targetBranch}).`);
      } else {
        const msg = parseGitlabErrorMessage(await createMrRes.text());
        logs.push(`Warning: GitLab MR creation returned HTTP ${createMrRes.status}: ${msg}`);
      }
    }

    return {
      ok: true,
      repo: parsed.repoPath,
      branch: params.branchName,
      baseBranch: targetBranch,
      headSha,
      prNumber: mrNumber,
      prUrl: mrUrl,
      prTitle: mrTitle,
      prBody: params.prBody,
      filesCommitted,
      logs,
    };
  } catch (err) {
    return {
      ok: false,
      repo: parsed.repoPath,
      branch: params.branchName,
      baseBranch: targetBranch,
      headSha: '',
      filesCommitted: [],
      logs,
      error: redactSecretsInText(
        err instanceof Error ? err.message : 'GitLab commit/MR execution failed',
        [token]
      ),
    };
  }
}

export async function mergeGitlabMergeRequestToDevelop(params: {
  repoFullName: string;
  prNumber: number;
  branchName?: string | null;
  baseBranch?: string;
  protectedBranch?: string;
  commitTitle?: string;
  githubToken?: string;
  baseUrl?: string;
}): Promise<GithubMergeExecutionResult> {
  const logs: string[] = [];
  const parsed = normalizeGitlabRepoSlug(params.repoFullName);
  const baseUrl = normalizeGitlabBaseUrl(params.baseUrl || parsed.detectedBaseUrl);
  const token = getGitlabToken(params.githubToken);
  const targetBranch = (params.baseBranch || 'develop').trim() || 'develop';
  const protectedBranch = (params.protectedBranch || 'master').trim() || 'master';

  const branchCheck = validateBranchTarget(targetBranch, {
    allowedTargetBranch: targetBranch,
    protectedBranch,
  });
  if (!branchCheck.allowed) {
    return {
      ok: false,
      branchDeleted: false,
      logs: [`BLOCKED: ${branchCheck.reason}`],
      error: branchCheck.reason,
    };
  }

  if (!parsed.repoPath || !token) {
    return {
      ok: false,
      branchDeleted: false,
      logs: ['GitLab repository path or token is missing.'],
      error: 'GitLab repository path or token is missing.',
    };
  }

  const encoded = encodeProjectId(parsed.repoPath);
  const headers = gitlabHeaders(token);

  try {
    const mrRes = await fetchGitlab(
      `${baseUrl}/api/v4/projects/${encoded}/merge_requests/${params.prNumber}`,
      { headers }
    );
    if (!mrRes.ok) {
      const msg = parseGitlabErrorMessage(await mrRes.text());
      return {
        ok: false,
        branchDeleted: false,
        logs,
        error: redactSecretsInText(`GitLab MR !${params.prNumber} fetch failed: ${msg}`, [token]),
      };
    }

    const mr = (await mrRes.json()) as {
      state?: string;
      target_branch?: string;
      web_url?: string;
      merge_commit_sha?: string;
      squash_commit_sha?: string;
    };

    const actualTarget = mr.target_branch || targetBranch;
    const actualCheck = validateBranchTarget(actualTarget, {
      allowedTargetBranch: targetBranch,
      protectedBranch,
    });
    if (!actualCheck.allowed) {
      return {
        ok: false,
        prUrl: mr.web_url,
        branchDeleted: false,
        logs: [`BLOCKED: MR !${params.prNumber} targets forbidden branch "${actualTarget}".`],
        error: actualCheck.reason,
      };
    }

    if (mr.state === 'merged') {
      return {
        ok: true,
        mergedSha: mr.merge_commit_sha || mr.squash_commit_sha,
        prUrl: mr.web_url,
        branchDeleted: true,
        alreadyMerged: true,
        logs: [`GitLab MR !${params.prNumber} was already merged into ${actualTarget}.`],
      };
    }

    const mergeRes = await fetchGitlab(
      `${baseUrl}/api/v4/projects/${encoded}/merge_requests/${params.prNumber}/merge`,
      {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          squash: true,
          should_remove_source_branch: true,
          ...(params.commitTitle ? { squash_commit_message: params.commitTitle } : {}),
        }),
      }
    );

    if (!mergeRes.ok) {
      const msg = parseGitlabErrorMessage(await mergeRes.text());
      return {
        ok: false,
        prUrl: mr.web_url,
        branchDeleted: false,
        logs,
        error: redactSecretsInText(`GitLab MR !${params.prNumber} merge failed: ${msg}`, [token]),
      };
    }

    const merged = (await mergeRes.json()) as {
      merge_commit_sha?: string;
      squash_commit_sha?: string;
      web_url?: string;
    };
    invalidateGitlabReadCache(parsed.repoPath);

    return {
      ok: true,
      mergedSha: merged.merge_commit_sha || merged.squash_commit_sha,
      prUrl: merged.web_url || mr.web_url,
      branchDeleted: true,
      logs: [
        `Merged GitLab MR !${params.prNumber} into ${actualTarget} and removed branch ${params.branchName}.`,
      ],
    };
  } catch (err) {
    return {
      ok: false,
      branchDeleted: false,
      logs,
      error: redactSecretsInText(
        err instanceof Error ? err.message : 'GitLab merge failed',
        [token]
      ),
    };
  }
}
