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

/**
 * Resolves the effective GitLab base URL without letting the default `https://gitlab.com`
 * override a self-hosted host explicitly embedded in a pasted repository URL.
 * Preserves subpath mounts (e.g. `https://git.company.com/gitlab`) when hosts match.
 */
export function resolveGitlabBaseUrl(explicitBaseUrl?: string, detectedBaseUrl?: string): string {
  const explicitRaw = (explicitBaseUrl || '').trim();
  const detectedRaw = (detectedBaseUrl || '').trim();

  if (detectedRaw) {
    const normalizedDetected = normalizeGitlabBaseUrl(detectedRaw);
    if (!explicitRaw) {
      return normalizedDetected;
    }
    const normalizedExplicit = normalizeGitlabBaseUrl(explicitRaw);
    try {
      const expUrl = new URL(normalizedExplicit);
      const detUrl = new URL(normalizedDetected);
      if (expUrl.host.toLowerCase() === detUrl.host.toLowerCase()) {
        // Same host: prefer whichever carries a subpath prefix (e.g. /gitlab)
        const expPath = expUrl.pathname.replace(/\/+$/, '');
        const detPath = detUrl.pathname.replace(/\/+$/, '');
        return expPath.length >= detPath.length ? normalizedExplicit : normalizedDetected;
      }
      // Explicit repo URL points to a different host than the default/stale baseUrl — trust the repo URL host
      return normalizedDetected;
    } catch {
      return normalizedDetected;
    }
  }

  return normalizeGitlabBaseUrl(explicitRaw);
}

export function isLikelyGitlabToken(token?: string): boolean {
  const clean = (token || '').trim().replace(/^Bearer\s+/i, '').trim();
  return /^glpat-[A-Za-z0-9_-]{6,}/i.test(clean);
}

export function isLikelyGitlabUrl(input: string): boolean {
  const lower = (input || '').trim().toLowerCase();
  if (!lower) return false;
  return (
    lower.includes('gitlab.com') ||
    /^(?:https?:\/\/|ssh:\/\/(?:git@)?|git@)?[^/\s]*gitlab[^/\s]*[:/]/i.test(lower) ||
    lower.includes('/-/merge_requests') ||
    lower.includes('/-/tree/') ||
    lower.includes('/-/blob/') ||
    lower.includes('/-/branches')
  );
}

const GITLAB_SEGMENT_RE = /^[A-Za-z0-9._+-]+$/;

function looksLikeHostSegment(segment: string, baseUrlHint?: string): boolean {
  const lower = segment.trim().toLowerCase();
  if (!lower || !lower.includes('.')) return false;
  if (lower.includes('gitlab')) return true;
  if (baseUrlHint) {
    try {
      const hintHost = new URL(normalizeGitlabBaseUrl(baseUrlHint)).host.toLowerCase();
      if (hintHost === lower) return true;
    } catch {
      // ignore invalid hint
    }
  }
  return /\.(com|org|net|io|dev|co|in|ai|cloud|app|tech|local|internal)(:\d+)?$/i.test(lower);
}

function extractGitlabPathSegments(rawSegments: string[]): string[] {
  const pathSegments: string[] = [];
  for (const rawSeg of rawSegments) {
    let seg = rawSeg;
    try {
      seg = decodeURIComponent(rawSeg);
    } catch {
      seg = rawSeg;
    }
    const lower = seg.toLowerCase();
    // `-` is always GitLab's explicit subpath separator (`/-/tree/...`, `/-/branches`, etc.)
    if (lower === '-') break;
    // Bare subpath keywords (`tree`, `blob`, `issues`, etc.) only end the repo path once we already have group/project
    if (pathSegments.length >= 2 && GITLAB_URL_SUBPATHS.has(lower)) break;
    pathSegments.push(seg);
  }
  return pathSegments;
}

function getBasePathPrefixSegments(baseUrlHint?: string, expectedHost?: string): string[] {
  if (!baseUrlHint?.trim()) return [];
  try {
    const u = new URL(normalizeGitlabBaseUrl(baseUrlHint));
    if (expectedHost && u.host.toLowerCase() !== expectedHost.toLowerCase()) {
      return [];
    }
    return u.pathname
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Normalizes any GitLab repository input:
 * - https://gitlab.com/group/subgroup/repo(.git)(/-/tree/develop)
 * - https://gitlab.company.com/team/app
 * - https://git.company.com/gitlab/team/app (with baseUrlHint=https://git.company.com/gitlab)
 * - gitlab.com/group/repo or gitlab.company.com/group/repo (schemeless)
 * - git@gitlab.com:group/subgroup/repo.git or ssh://git@host:port/group/repo.git
 * - group/repo or group/subgroup/repo
 * - 12345678 (numeric GitLab project ID)
 * Preserves nested GitLab subgroups (2+ path segments).
 */
export function normalizeGitlabRepoSlug(
  input: string,
  defaultNamespace = '',
  baseUrlHint = ''
): { repoPath: string; detectedBaseUrl?: string } {
  const trimmed = (input || '').trim();
  if (!trimmed) return { repoPath: '' };

  // 0. Pure numeric GitLab Project ID (valid in GitLab API v4 `/api/v4/projects/:id`)
  if (/^\d+$/.test(trimmed)) {
    return { repoPath: trimmed };
  }

  const cleanDefaultNs = (defaultNamespace || '').trim().replace(/^\/+|\/+$/g, '');

  // 1. HTTPS / HTTP URL
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      let baseUrl = `${u.protocol}//${u.host}`;
      let rawSegments = u.pathname
        .split('/')
        .map((s) => s.trim())
        .filter(Boolean);

      // Strip self-hosted subpath prefix (e.g. /gitlab) when baseUrlHint shares the same host
      const prefixSegs = getBasePathPrefixSegments(baseUrlHint, u.host);
      if (
        prefixSegs.length > 0 &&
        rawSegments.length >= prefixSegs.length + 2 &&
        prefixSegs.every((seg, i) => rawSegments[i].toLowerCase() === seg.toLowerCase())
      ) {
        rawSegments = rawSegments.slice(prefixSegs.length);
        baseUrl = `${baseUrl}/${prefixSegs.join('/')}`;
      }

      const pathSegments = extractGitlabPathSegments(rawSegments);
      if (pathSegments.length < 2) return { repoPath: '', detectedBaseUrl: baseUrl };
      pathSegments[pathSegments.length - 1] = pathSegments[pathSegments.length - 1].replace(/\.git$/i, '');
      if (pathSegments.some((s) => !s || !GITLAB_SEGMENT_RE.test(s))) {
        return { repoPath: '', detectedBaseUrl: baseUrl };
      }
      return { repoPath: pathSegments.join('/'), detectedBaseUrl: baseUrl };
    } catch {
      return { repoPath: '' };
    }
  }

  // 2. SSH URL: git@gitlab.com:group/subgroup/repo.git or ssh://git@host[:port]/group/repo.git
  const sshMatch = trimmed.match(/^(?:ssh:\/\/)?git@([^:/\s]+)(?::\d+)?[:/]([^\s?#]+)$/i);
  if (sshMatch) {
    const host = sshMatch[1];
    const rest = sshMatch[2].replace(/\.git$/i, '');
    const parts = extractGitlabPathSegments(
      rest.split('/').map((s) => s.trim()).filter(Boolean)
    );
    if (parts.length < 2 || parts.some((s) => !GITLAB_SEGMENT_RE.test(s))) {
      return { repoPath: '', detectedBaseUrl: `https://${host}` };
    }
    return { repoPath: parts.join('/'), detectedBaseUrl: `https://${host}` };
  }

  // 3. Plain namespace/project, group/subgroup/project, or schemeless host/group/project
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
    if (!GITLAB_SEGMENT_RE.test(project)) return { repoPath: '' };
    return { repoPath: `${cleanDefaultNs}/${project}` };
  }

  // Handle schemeless URLs like `gitlab.com/group/project` or `gitlab.company.com/group/sub/project`
  let detectedBaseUrl: string | undefined;
  let pathInputParts = rawParts;
  if (rawParts.length >= 3 && looksLikeHostSegment(rawParts[0], baseUrlHint)) {
    const host = rawParts[0];
    detectedBaseUrl = `https://${host}`;
    pathInputParts = rawParts.slice(1);
    const prefixSegs = getBasePathPrefixSegments(baseUrlHint, host);
    if (
      prefixSegs.length > 0 &&
      pathInputParts.length >= prefixSegs.length + 2 &&
      prefixSegs.every((seg, i) => pathInputParts[i].toLowerCase() === seg.toLowerCase())
    ) {
      pathInputParts = pathInputParts.slice(prefixSegs.length);
      detectedBaseUrl = `${detectedBaseUrl}/${prefixSegs.join('/')}`;
    }
  }

  const cleanParts = extractGitlabPathSegments(pathInputParts);
  if (cleanParts.length < 2) {
    return detectedBaseUrl ? { repoPath: '', detectedBaseUrl } : { repoPath: '' };
  }
  cleanParts[cleanParts.length - 1] = cleanParts[cleanParts.length - 1].replace(/\.git$/i, '');
  if (cleanParts.some((s) => !s || !GITLAB_SEGMENT_RE.test(s))) {
    return detectedBaseUrl ? { repoPath: '', detectedBaseUrl } : { repoPath: '' };
  }
  return detectedBaseUrl
    ? { repoPath: cleanParts.join('/'), detectedBaseUrl }
    : { repoPath: cleanParts.join('/') };
}

function getGitlabToken(overrideToken?: string): string {
  const raw = (overrideToken || process.env.GITLAB_TOKEN || '').trim();
  return raw.replace(/^Bearer\s+/i, '').trim();
}

type GitlabAuthMode = 'private-token' | 'bearer' | 'none';

function gitlabHeaders(
  token: string,
  authMode: GitlabAuthMode = token ? 'private-token' : 'none'
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': 'msp-ai-workspace',
  };
  if (token && authMode === 'private-token') {
    headers['PRIVATE-TOKEN'] = token;
  } else if (token && authMode === 'bearer') {
    headers.Authorization = `Bearer ${token}`;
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

/**
 * Performs a GitLab API v4 request using PRIVATE-TOKEN by default, automatically retrying
 * with `Authorization: Bearer` on 401 so OAuth2 tokens and reverse-proxy setups work cleanly.
 */
async function fetchGitlabAuthed(
  url: string,
  token: string,
  init: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> } = {},
  preferredMode: GitlabAuthMode = token ? 'private-token' : 'none'
): Promise<{ res: Response; authMode: GitlabAuthMode }> {
  const baseHeaders = gitlabHeaders(token, preferredMode);
  const res = await fetchGitlab(url, {
    ...init,
    headers: { ...baseHeaders, ...(init.headers || {}) },
  });

  if (token && preferredMode === 'private-token' && res.status === 401) {
    const bearerRes = await fetchGitlab(url, {
      ...init,
      headers: { ...gitlabHeaders(token, 'bearer'), ...(init.headers || {}) },
    });
    if (bearerRes.status !== 401) {
      return { res: bearerRes, authMode: 'bearer' };
    }
    return { res: bearerRes, authMode: 'private-token' };
  }

  return { res, authMode: preferredMode };
}

function looksLikeHtmlBody(text: string, contentType?: string | null): boolean {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('text/html')) return true;
  const trimmed = (text || '').trim();
  return /^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed);
}

async function safeParseGitlabJson<T>(
  res: Response
): Promise<{ ok: true; data: T } | { ok: false; isHtml: boolean; rawText: string; message: string }> {
  const rawText = await res.text();
  const isHtml = looksLikeHtmlBody(rawText, res.headers?.get?.('content-type'));
  if (isHtml) {
    return {
      ok: false,
      isHtml: true,
      rawText,
      message: 'Received HTML page instead of GitLab API v4 JSON (check GitLab Instance URL or SSO login redirect).',
    };
  }
  try {
    const data = JSON.parse(rawText) as T;
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      isHtml: false,
      rawText,
      message: parseGitlabErrorMessage(rawText),
    };
  }
}

function parseGitlabErrorMessage(bodyText: string): string {
  const trimmed = (bodyText || '').trim();
  if (!trimmed) return 'Unknown error';
  if (looksLikeHtmlBody(trimmed)) {
    return 'GitLab returned an HTML page instead of API JSON (verify GitLab Instance URL and token).';
  }
  try {
    const parsed = JSON.parse(trimmed) as {
      message?: unknown;
      error?: unknown;
      error_description?: unknown;
    };
    if (typeof parsed.error_description === 'string' && parsed.error_description.trim()) {
      return parsed.error_description.trim();
    }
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

interface GitlabProjectRecord {
  id?: number;
  name?: string;
  name_with_namespace?: string;
  path?: string;
  path_with_namespace?: string;
  default_branch?: string;
  empty_repo?: boolean;
  repository_access_level?: string;
  permissions?: {
    project_access?: { access_level?: number } | null;
    group_access?: { access_level?: number } | null;
  };
}

function normalizeDisplayPath(input?: string): string {
  return (input || '')
    .replace(/\s*\/\s*/g, '/')
    .trim()
    .toLowerCase();
}

function findMatchingGitlabProject(
  candidates: GitlabProjectRecord[],
  repoPath: string
): { project: GitlabProjectRecord; resolvedFromAlias: boolean } | null {
  const targetLower = repoPath.toLowerCase();
  const exact = candidates.find(
    (p) => p.id && (p.path_with_namespace || '').toLowerCase() === targetLower
  );
  if (exact) return { project: exact, resolvedFromAlias: false };

  const segments = repoPath.split('/').filter(Boolean);
  if (segments.length < 2) return null;
  const namespaceLower = segments.slice(0, -1).join('/').toLowerCase();
  const slugLower = segments[segments.length - 1].toLowerCase();

  const inNamespace = candidates.filter((p) => {
    const full = (p.path_with_namespace || '').toLowerCase();
    return Boolean(p.id) && full.startsWith(`${namespaceLower}/`);
  });

  // 1. Unique subgroup match inside the same namespace (e.g. msp-automation/frontend/web for msp-automation/web)
  const subgroupMatches = inNamespace.filter(
    (p) => (p.path || '').trim().toLowerCase() === slugLower
  );
  if (subgroupMatches.length === 1) {
    return { project: subgroupMatches[0], resolvedFromAlias: true };
  }

  // 2. Unique display-name match inside the same namespace (e.g. Display Name "WEB" with URL slug msp-automation/msp-web)
  const displayNameMatches = inNamespace.filter(
    (p) => (p.name || '').trim().toLowerCase() === slugLower
  );
  if (displayNameMatches.length === 1) {
    return { project: displayNameMatches[0], resolvedFromAlias: true };
  }

  // 3. Unique name_with_namespace match (ignoring spaces around `/`)
  const fullDisplayMatches = candidates.filter(
    (p) => Boolean(p.id) && normalizeDisplayPath(p.name_with_namespace) === targetLower
  );
  if (fullDisplayMatches.length === 1) {
    return { project: fullDisplayMatches[0], resolvedFromAlias: true };
  }

  return null;
}

/**
 * Resolves a GitLab project by encoded path (`group%2Fproject`), and if a reverse proxy,
 * subgroup, display-name mismatch, or casing difference causes HTTP 404 on `%2F`, falls back
 * to group project listing (`include_subgroups=true`) and membership-scoped search to resolve
 * its numeric project ID or return actionable accessible-project suggestions.
 */
async function resolveGitlabProject(params: {
  baseUrl: string;
  repoPath: string;
  token: string;
  authMode?: GitlabAuthMode;
  skipDirect?: boolean;
  directError?: { status: number; message: string; isHtml?: boolean };
}): Promise<
  | {
      ok: true;
      project: GitlabProjectRecord;
      projectIdForApi: string;
      authMode: GitlabAuthMode;
      resolvedFromAlias?: boolean;
    }
  | {
      ok: false;
      status: number;
      message: string;
      isHtml?: boolean;
      authMode: GitlabAuthMode;
      suggestedRepos?: string[];
      singleRepoTokenHint?: string;
    }
> {
  const { baseUrl, repoPath, token } = params;
  const directEncoded = encodeProjectId(repoPath);
  let activeAuthMode: GitlabAuthMode = params.authMode ?? (token ? 'private-token' : 'none');
  let directStatus = params.directError?.status ?? 404;
  let directErrMsg = params.directError?.message ?? '404 Project Not Found';
  let directIsHtml = params.directError?.isHtml ?? false;

  if (!params.skipDirect) {
    const direct = await fetchGitlabAuthed(
      `${baseUrl}/api/v4/projects/${directEncoded}`,
      token,
      {},
      activeAuthMode
    );
    activeAuthMode = direct.authMode;

    if (direct.res.ok) {
      const parsed = await safeParseGitlabJson<GitlabProjectRecord>(direct.res);
      if (!parsed.ok) {
        return {
          ok: false,
          status: 502,
          isHtml: parsed.isHtml,
          message: parsed.message,
          authMode: direct.authMode,
        };
      }
      const idForApi = parsed.data.id ? String(parsed.data.id) : directEncoded;
      return {
        ok: true,
        project: parsed.data,
        projectIdForApi: idForApi,
        authMode: direct.authMode,
      };
    }

    const directErrText = await direct.res.text();
    directStatus = direct.res.status;
    directErrMsg = parseGitlabErrorMessage(directErrText);
    directIsHtml = looksLikeHtmlBody(directErrText, direct.res.headers?.get?.('content-type'));
  }

  // Fallback for reverse proxies (`%2F`), casing differences, subgroups, or Display Name vs URL slug mismatch
  if (directStatus === 404 && repoPath.includes('/')) {
    const segments = repoPath.split('/').filter(Boolean);
    const projectSlug = segments[segments.length - 1] || repoPath;
    const namespace = segments.slice(0, -1).join('/');
    const namespaceLower = namespace.toLowerCase();

    const candidateMap = new Map<string, GitlabProjectRecord>();
    const addCandidates = (list: GitlabProjectRecord[]) => {
      for (const p of list) {
        const key = p.id ? `id:${p.id}` : (p.path_with_namespace || '').toLowerCase();
        if (key && !candidateMap.has(key)) {
          candidateMap.set(key, p);
        }
      }
    };

    try {
      const searchUrl = token
        ? `${baseUrl}/api/v4/projects?search=${encodeURIComponent(projectSlug)}&membership=true&per_page=50`
        : `${baseUrl}/api/v4/projects?search=${encodeURIComponent(projectSlug)}&per_page=20`;
      const groupUrl = `${baseUrl}/api/v4/groups/${encodeURIComponent(namespace)}/projects?include_subgroups=true&per_page=100`;

      const [groupCall, searchCall] = await Promise.all([
        fetchGitlabAuthed(groupUrl, token, {}, activeAuthMode).catch(() => null),
        fetchGitlabAuthed(searchUrl, token, {}, activeAuthMode).catch(() => null),
      ]);

      if (groupCall?.res.ok) {
        activeAuthMode = groupCall.authMode;
        const groupParsed = await safeParseGitlabJson<GitlabProjectRecord[]>(groupCall.res);
        if (groupParsed.ok && Array.isArray(groupParsed.data)) {
          addCandidates(groupParsed.data);
        }
      }

      if (searchCall?.res.ok) {
        activeAuthMode = searchCall.authMode;
        const searchParsed = await safeParseGitlabJson<GitlabProjectRecord[]>(searchCall.res);
        if (searchParsed.ok && Array.isArray(searchParsed.data)) {
          addCandidates(searchParsed.data);
        }
      }

      const candidates = Array.from(candidateMap.values());
      const matched = findMatchingGitlabProject(candidates, repoPath);
      if (matched && matched.project.id) {
        return {
          ok: true,
          project: matched.project,
          projectIdForApi: String(matched.project.id),
          authMode: activeAuthMode,
          resolvedFromAlias: matched.resolvedFromAlias,
        };
      }

      // If still not found and authenticated, inspect token's accessible projects to give exact diagnostics
      let membershipList: GitlabProjectRecord[] = [];
      if (token) {
        const memCall = await fetchGitlabAuthed(
          `${baseUrl}/api/v4/projects?membership=true&per_page=25`,
          token,
          {},
          activeAuthMode
        ).catch(() => null);
        if (memCall?.res.ok) {
          activeAuthMode = memCall.authMode;
          const memParsed = await safeParseGitlabJson<GitlabProjectRecord[]>(memCall.res);
          if (memParsed.ok && Array.isArray(memParsed.data)) {
            membershipList = memParsed.data;
            addCandidates(membershipList);
            const lateMatch = findMatchingGitlabProject(Array.from(candidateMap.values()), repoPath);
            if (lateMatch && lateMatch.project.id) {
              return {
                ok: true,
                project: lateMatch.project,
                projectIdForApi: String(lateMatch.project.id),
                authMode: activeAuthMode,
                resolvedFromAlias: lateMatch.resolvedFromAlias,
              };
            }
          }
        }
      }

      const allPaths = Array.from(candidateMap.values())
        .map((p) => (p.path_with_namespace || '').trim())
        .filter(Boolean);
      const sameNamespacePaths = allPaths.filter((p) =>
        p.toLowerCase().startsWith(`${namespaceLower}/`)
      );
      const otherPaths = allPaths.filter(
        (p) => !p.toLowerCase().startsWith(`${namespaceLower}/`)
      );
      const suggestedRepos = [...sameNamespacePaths, ...otherPaths].slice(0, 8);

      // Detect single-repo Project Access Token (token can only see 1 project, e.g. msp-automation/mobility)
      let singleRepoTokenHint: string | undefined;
      if (token && membershipList.length === 1 && membershipList[0].path_with_namespace) {
        const onlyPath = membershipList[0].path_with_namespace;
        if (onlyPath.toLowerCase() !== repoPath.toLowerCase()) {
          singleRepoTokenHint = `This token only has access to "${onlyPath}" (likely a single-project GitLab Access Token). Use a Group Access Token for "${namespace}", a Personal Access Token (PAT), or add a per-repo token for "${repoPath}".`;
        }
      }

      if (singleRepoTokenHint || suggestedRepos.length > 0) {
        const detail = singleRepoTokenHint
          ? `${directErrMsg}. ${singleRepoTokenHint}`
          : `${directErrMsg}. Accessible projects found: ${suggestedRepos.slice(0, 6).join(', ')}.`;
        return {
          ok: false,
          status: directStatus,
          isHtml: directIsHtml,
          message: detail,
          authMode: activeAuthMode,
          suggestedRepos,
          singleRepoTokenHint,
        };
      }
    } catch {
      // fall through to original 404 response
    }
  }

  return {
    ok: false,
    status: directStatus,
    isHtml: directIsHtml,
    message: directErrMsg,
    authMode: activeAuthMode,
  };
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
  const parsed = normalizeGitlabRepoSlug(params.repoFullName || '', '', params.baseUrl || '');
  const baseUrl = resolveGitlabBaseUrl(params.baseUrl, parsed.detectedBaseUrl);
  const token = getGitlabToken(params.gitlabToken);

  if (!token) {
    return {
      ok: false,
      status: 400,
      message: 'No GitLab Access Token provided. Enter a Personal or Project Access Token (glpat-...) with api scope.',
    };
  }

  let username: string | undefined;
  let workingAuthMode: GitlabAuthMode = 'private-token';
  let tokenMetaOk = false;
  let tokenScopes: string[] = [];
  let tokenName: string | undefined;
  let userCheckError: { status: number; message: string } | null = null;

  try {
    const userCall = await fetchGitlabAuthed(`${baseUrl}/api/v4/user`, token);
    workingAuthMode = userCall.authMode;

    if (userCall.res.ok) {
      const userParsed = await safeParseGitlabJson<{ username?: string }>(userCall.res);
      if (!userParsed.ok) {
        return {
          ok: false,
          status: 502,
          message: redactSecretsInText(
            `GitLab at ${baseUrl} did not return valid API JSON: ${userParsed.message}`,
            [token]
          ),
        };
      }
      username = userParsed.data.username;
      tokenMetaOk = true;
    } else if (userCall.res.status === 401) {
      const body = parseGitlabErrorMessage(await userCall.res.text());
      return {
        ok: false,
        status: 401,
        message: redactSecretsInText(
          `GitLab token rejected by ${baseUrl} (${body}). Check that the token is active and belongs to ${baseUrl}.`,
          [token]
        ),
      };
    } else {
      const errMsg = parseGitlabErrorMessage(await userCall.res.text());
      userCheckError = { status: userCall.res.status, message: errMsg };

      // Project/Group Access Tokens or `read_api`-only tokens may get 403 on `/api/v4/user`
      // Verify via `/api/v4/personal_access_tokens/self` (supported by GitLab for PATs + Project/Group tokens)
      if (userCall.res.status === 403) {
        const selfCall = await fetchGitlabAuthed(
          `${baseUrl}/api/v4/personal_access_tokens/self`,
          token,
          {},
          workingAuthMode
        ).catch(() => null);
        if (selfCall?.res.ok) {
          const selfParsed = await safeParseGitlabJson<{
            name?: string;
            scopes?: string[];
            active?: boolean;
            revoked?: boolean;
          }>(selfCall.res);
          if (selfParsed.ok) {
            if (selfParsed.data.revoked || selfParsed.data.active === false) {
              return {
                ok: false,
                status: 401,
                message: `GitLab token "${selfParsed.data.name || 'token'}" is revoked or inactive on ${baseUrl}.`,
              };
            }
            tokenMetaOk = true;
            tokenName = selfParsed.data.name;
            tokenScopes = Array.isArray(selfParsed.data.scopes) ? selfParsed.data.scopes : [];
          }
        }
      }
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
    if (!tokenMetaOk) {
      return {
        ok: false,
        status: userCheckError?.status || 502,
        message: redactSecretsInText(
          userCheckError?.status === 403
            ? `GitLab token on ${baseUrl} lacks required API scope (${userCheckError.message}). Enable "api" (or "read_api") + "write_repository" scopes.`
            : `GitLab verification failed at ${baseUrl} (HTTP ${userCheckError?.status || 502}): ${userCheckError?.message || 'Unexpected response'}. Check GitLab Instance URL.`,
          [token]
        ),
      };
    }

    const scopeNote =
      tokenScopes.length > 0 ? ` [scopes: ${tokenScopes.join(', ')}]` : '';
    return {
      ok: true,
      status: 200,
      login: username || tokenName,
      message: username
        ? `GitLab token verified for @${username} (${baseUrl}). Enter group/project to verify repository permissions.`
        : `GitLab token${tokenName ? ` "${tokenName}"` : ''} verified on ${baseUrl}${scopeNote}. Enter group/project to verify repository permissions.`,
    };
  }

  try {
    const resolved = await resolveGitlabProject({
      baseUrl,
      repoPath: parsed.repoPath,
      token,
      authMode: workingAuthMode,
    });

    if (!resolved.ok) {
      const hint =
        resolved.status === 403
          ? ' Token may be missing "api" or "read_api" scope.'
          : resolved.status === 404
          ? ` Verify the full path (including subgroups) exists on ${baseUrl} and that this token has access to the project.`
          : '';
      return {
        ok: false,
        status: resolved.status,
        login: username || tokenName,
        repo: parsed.repoPath,
        message: redactSecretsInText(
          `GitLab project "${parsed.repoPath}" on ${baseUrl} returned HTTP ${resolved.status}: ${resolved.message}.${hint}`,
          [token]
        ),
      };
    }

    const proj = resolved.project;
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
      login: username || tokenName,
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
      login: username || tokenName,
      repo: parsed.repoPath,
      message: redactSecretsInText(
        `GitLab project check failed: ${err instanceof Error ? err.message : 'network error'}`,
        [token]
      ),
    };
  }
}

const DEFAULT_GITLAB_FALLBACK_BRANCHES: RepoBranchInfo[] = [
  { name: 'main', protected: true },
  { name: 'master', protected: true },
  { name: 'develop', protected: false },
  { name: 'dev', protected: false },
  { name: 'staging', protected: false },
];

export async function listGitlabRepoBranches(
  repoFullName: string,
  overrideToken?: string,
  baseUrlInput?: string,
  options?: { search?: string }
): Promise<{
  ok: boolean;
  connected: boolean;
  repo: string;
  defaultBranch?: string;
  branches: RepoBranchInfo[];
  source: 'gitlab-live' | 'fallback';
  warning?: string;
  error?: string;
  suggestedRepos?: string[];
  singleRepoTokenHint?: string;
}> {
  const parsed = normalizeGitlabRepoSlug(repoFullName, '', baseUrlInput || '');
  const baseUrl = resolveGitlabBaseUrl(baseUrlInput, parsed.detectedBaseUrl);
  const token = getGitlabToken(overrideToken);
  const searchQuery = (options?.search || '').trim();

  if (!parsed.repoPath) {
    return {
      ok: false,
      connected: false,
      repo: repoFullName,
      branches: DEFAULT_GITLAB_FALLBACK_BRANCHES,
      source: 'fallback',
      error: 'Enter a valid GitLab repository path like group/project, group/subgroup/project, or full GitLab URL.',
    };
  }

  const buildBranchUrl = (projectIdForApi: string) => {
    const qs = new URLSearchParams({ per_page: '100' });
    if (searchQuery) qs.set('search', searchQuery);
    return `${baseUrl}/api/v4/projects/${projectIdForApi}/repository/branches?${qs.toString()}`;
  };

  try {
    let projectIdForApi = encodeProjectId(parsed.repoPath);
    let defaultBranch: string | undefined;
    let resolvedRepoPath = parsed.repoPath;
    let workingAuthMode: GitlabAuthMode = token ? 'private-token' : 'none';
    let warning: string | undefined;
    let projectFound = false;
    let isEmptyRepo = false;
    let suggestedRepos: string[] | undefined;
    let singleRepoTokenHint: string | undefined;
    let resolvedErrMsg: string | undefined;

    // 1. Fetch project metadata + branches in parallel first (fast path)
    const [projCall, branchCallInitial] = await Promise.all([
      fetchGitlabAuthed(`${baseUrl}/api/v4/projects/${projectIdForApi}`, token, {}, workingAuthMode),
      fetchGitlabAuthed(buildBranchUrl(projectIdForApi), token, {}, workingAuthMode),
    ]);

    let branchRes = branchCallInitial.res;
    workingAuthMode = branchCallInitial.authMode;

    if (projCall.res.ok) {
      const projParsed = await safeParseGitlabJson<GitlabProjectRecord>(projCall.res);
      if (projParsed.ok) {
        projectFound = true;
        defaultBranch = projParsed.data.default_branch;
        isEmptyRepo = Boolean(projParsed.data.empty_repo);
        if (projParsed.data.path_with_namespace) {
          resolvedRepoPath = projParsed.data.path_with_namespace;
        }
        if (projParsed.data.id) {
          const numericId = String(projParsed.data.id);
          projectIdForApi = numericId;
          // If encoded path failed on branches but project metadata succeeded, retry branches using numeric ID
          if (!branchRes.ok && branchRes.status === 404) {
            const retryById = await fetchGitlabAuthed(
              buildBranchUrl(numericId),
              token,
              {},
              projCall.authMode
            );
            branchRes = retryById.res;
            workingAuthMode = retryById.authMode;
          }
        }
      }
    }

    // 2. If `%2F`-encoded path returned 404, resolve via group listing (with subgroups) & membership-scoped search
    if (!branchRes.ok && branchRes.status === 404 && !projectFound && parsed.repoPath.includes('/')) {
      const projErrText = !projCall.res.ok ? await projCall.res.text().catch(() => '') : '';
      const resolved = await resolveGitlabProject({
        baseUrl,
        repoPath: parsed.repoPath,
        token,
        authMode: workingAuthMode,
        skipDirect: !projCall.res.ok && projCall.res.status === 404,
        directError: {
          status: projCall.res.status || 404,
          message: parseGitlabErrorMessage(projErrText) || '404 Project Not Found',
        },
      });
      if (resolved.ok) {
        projectFound = true;
        isEmptyRepo = Boolean(resolved.project.empty_repo);
        projectIdForApi = resolved.projectIdForApi;
        defaultBranch = resolved.project.default_branch || defaultBranch;
        resolvedRepoPath = resolved.project.path_with_namespace || resolvedRepoPath;
        workingAuthMode = resolved.authMode;
        if (
          resolved.resolvedFromAlias &&
          resolvedRepoPath.toLowerCase() !== parsed.repoPath.toLowerCase()
        ) {
          warning = `Matched GitLab project "${resolvedRepoPath}" for "${parsed.repoPath}".`;
        }
        const retryBranch = await fetchGitlabAuthed(
          buildBranchUrl(projectIdForApi),
          token,
          {},
          workingAuthMode
        );
        branchRes = retryBranch.res;
      } else {
        suggestedRepos = resolved.suggestedRepos;
        singleRepoTokenHint = resolved.singleRepoTokenHint;
        resolvedErrMsg = resolved.message;
      }
    }

    // Handle freshly initialized GitLab repos with zero commits cleanly
    if (!branchRes.ok && branchRes.status === 404 && projectFound && isEmptyRepo) {
      const resolvedDefault = defaultBranch || 'main';
      return {
        ok: true,
        connected: true,
        repo: resolvedRepoPath,
        defaultBranch: resolvedDefault,
        branches: searchQuery ? [] : [{ name: resolvedDefault, protected: true }],
        source: 'gitlab-live',
        warning: warning || 'Repository has no commits yet; showing its default branch.',
      };
    }

    // 3. If authenticated request failed (401/403/404), retry unauthenticated so public GitLab repos still load
    if (!branchRes.ok && token && [401, 403, 404].includes(branchRes.status)) {
      const authStatus = branchRes.status;
      const authErrMsg = parseGitlabErrorMessage(await branchRes.text());
      const [pubProjRes, pubBranchRes] = await Promise.all([
        fetchGitlab(`${baseUrl}/api/v4/projects/${projectIdForApi}`, {
          headers: gitlabHeaders('', 'none'),
        }),
        fetchGitlab(buildBranchUrl(projectIdForApi), {
          headers: gitlabHeaders('', 'none'),
        }),
      ]);

      if (pubBranchRes.ok) {
        branchRes = pubBranchRes;
        if (pubProjRes.ok) {
          const pubProjParsed = await safeParseGitlabJson<GitlabProjectRecord>(pubProjRes);
          if (pubProjParsed.ok) {
            defaultBranch = pubProjParsed.data.default_branch || defaultBranch;
            resolvedRepoPath = pubProjParsed.data.path_with_namespace || resolvedRepoPath;
          }
        }
        warning =
          authStatus === 401
            ? `Loaded via public GitLab API (configured GitLab token returned 401 on ${baseUrl} — refresh token before running AI MRs).`
            : `Loaded via public GitLab API (configured GitLab token returned ${authStatus} for ${resolvedRepoPath} — grant api/write_repository access before running AI MRs).`;
      } else {
        const hint =
          authStatus === 401
            ? `GitLab token unauthorized (401) on ${baseUrl}: ${authErrMsg}. Check your GitLab Access Token.`
            : authStatus === 403
            ? `GitLab token forbidden (403) on ${baseUrl}: ${authErrMsg}. Ensure token has "api" or "read_api" scope.`
            : projectFound
            ? `GitLab project "${resolvedRepoPath}" was found on ${baseUrl}, but its branches returned HTTP ${authStatus} (${authErrMsg}). Verify the repository is enabled and token has "read_api" or "api" scope.`
            : singleRepoTokenHint
            ? `GitLab project "${parsed.repoPath}" returned 404 on ${baseUrl}. ${singleRepoTokenHint}`
            : suggestedRepos && suggestedRepos.length > 0
            ? `GitLab project "${parsed.repoPath}" not found on ${baseUrl}. Accessible projects found: ${suggestedRepos.slice(0, 6).join(', ')}.`
            : `GitLab repository "${parsed.repoPath}" not found on ${baseUrl} (HTTP 404: ${resolvedErrMsg || authErrMsg}), or token lacks access to this private repo.`;
        return {
          ok: false,
          connected: false,
          repo: parsed.repoPath,
          branches: DEFAULT_GITLAB_FALLBACK_BRANCHES,
          source: 'fallback',
          error: redactSecretsInText(hint, [token]),
          ...(suggestedRepos && suggestedRepos.length > 0 ? { suggestedRepos } : {}),
          ...(singleRepoTokenHint ? { singleRepoTokenHint } : {}),
        };
      }
    }

    if (!branchRes.ok) {
      const msg = parseGitlabErrorMessage(await branchRes.text());
      const hint =
        branchRes.status === 404
          ? projectFound
            ? `GitLab project "${resolvedRepoPath}" was found on ${baseUrl}, but its branches returned 404 (${msg}).`
            : singleRepoTokenHint
            ? `GitLab project "${parsed.repoPath}" returned 404 on ${baseUrl}. ${singleRepoTokenHint}`
            : suggestedRepos && suggestedRepos.length > 0
            ? `GitLab project "${parsed.repoPath}" not found on ${baseUrl}. Accessible projects found: ${suggestedRepos.slice(0, 6).join(', ')}.`
            : token
            ? `GitLab project "${parsed.repoPath}" not found on ${baseUrl} (404: ${resolvedErrMsg || msg}), or token lacks access.`
            : `GitLab project "${parsed.repoPath}" not found on public ${baseUrl} (404: ${msg}) — if private, enter your GitLab Access Token first.`
          : branchRes.status === 401
          ? `GitLab authentication required (401) on ${baseUrl}: ${msg}. Enter a valid GitLab Access Token.`
          : `GitLab branches HTTP ${branchRes.status} on ${baseUrl}: ${msg}`;
      return {
        ok: false,
        connected: false,
        repo: parsed.repoPath,
        branches: DEFAULT_GITLAB_FALLBACK_BRANCHES,
        source: 'fallback',
        error: redactSecretsInText(hint, [token]),
        ...(suggestedRepos && suggestedRepos.length > 0 ? { suggestedRepos } : {}),
        ...(singleRepoTokenHint ? { singleRepoTokenHint } : {}),
      };
    }

    const parsedBranches = await safeParseGitlabJson<
      Array<{
        name?: string;
        protected?: boolean;
        commit?: { id?: string };
      }>
    >(branchRes);

    if (!parsedBranches.ok || !Array.isArray(parsedBranches.data)) {
      return {
        ok: false,
        connected: false,
        repo: resolvedRepoPath,
        branches: DEFAULT_GITLAB_FALLBACK_BRANCHES,
        source: 'fallback',
        error: redactSecretsInText(
          `GitLab branches at ${baseUrl} did not return a branch list: ${!parsedBranches.ok ? parsedBranches.message : 'unexpected payload'}`,
          [token]
        ),
      };
    }

    const branches: RepoBranchInfo[] = parsedBranches.data
      .filter((b) => typeof b.name === 'string' && b.name.trim().length > 0)
      .map((b) => {
        const name = b.name!.trim();
        return {
          name,
          protected: Boolean(b.protected || ['main', 'master'].includes(name.toLowerCase())),
          sha: b.commit?.id,
        };
      });

    if (!token && !warning) {
      warning = 'Loaded via public GitLab API (add a GitLab Access Token for private repos and AI MR execution).';
    }

    const resolvedDefault = defaultBranch || branches[0]?.name || 'main';
    const finalBranches =
      branches.length > 0
        ? branches
        : searchQuery
        ? []
        : [{ name: resolvedDefault, protected: true }];

    return {
      ok: true,
      connected: true,
      repo: resolvedRepoPath,
      defaultBranch: resolvedDefault,
      branches: finalBranches,
      source: 'gitlab-live',
      warning:
        branches.length === 0 && !searchQuery
          ? warning || 'Repository has no commits yet; showing its default branch.'
          : warning,
    };
  } catch (err) {
    return {
      ok: false,
      connected: false,
      repo: parsed.repoPath,
      branches: DEFAULT_GITLAB_FALLBACK_BRANCHES,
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
  const parsed = normalizeGitlabRepoSlug(repoFullName, '', options?.baseUrl || '');
  const baseUrl = resolveGitlabBaseUrl(options?.baseUrl, parsed.detectedBaseUrl);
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
  const parsed = normalizeGitlabRepoSlug(repoFullName, '', options?.baseUrl || '');
  const baseUrl = resolveGitlabBaseUrl(options?.baseUrl, parsed.detectedBaseUrl);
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
  const parsed = normalizeGitlabRepoSlug(repoFullName, '', baseUrlInput || '');
  const baseUrl = resolveGitlabBaseUrl(baseUrlInput, parsed.detectedBaseUrl);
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
  const parsed = normalizeGitlabRepoSlug(params.repoFullName, '', params.baseUrl || '');
  const baseUrl = resolveGitlabBaseUrl(params.baseUrl, parsed.detectedBaseUrl);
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
  const parsed = normalizeGitlabRepoSlug(params.repoFullName, '', params.baseUrl || '');
  const baseUrl = resolveGitlabBaseUrl(params.baseUrl, parsed.detectedBaseUrl);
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
