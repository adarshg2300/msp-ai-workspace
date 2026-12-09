import { redactSecretsInText } from '@/server/security/secretVault';

export interface RepoFileContent {
  path: string;
  sha: string;
  content: string;
}

export interface PlannedFileEdit {
  path: string;
  action: 'modify' | 'create';
  oldContent: string;
  newContent: string;
  summary: string;
}

export interface CommittedFileSummary {
  path: string;
  status: 'added' | 'modified';
  added_lines: number;
  removed_lines: number;
  diff_preview: string;
  commitSha: string;
  commitUrl: string;
}

export interface RepoBranchInfo {
  name: string;
  protected: boolean;
  sha?: string;
}

export interface GithubExecutionResult {
  ok: boolean;
  repo: string;
  branch: string;
  baseBranch: string;
  headSha: string;
  prNumber?: number;
  prUrl?: string;
  prTitle?: string;
  prBody?: string;
  filesCommitted: CommittedFileSummary[];
  logs: string[];
  error?: string;
}

export interface GithubMergeExecutionResult {
  ok: boolean;
  mergedSha?: string;
  prUrl?: string;
  branchDeleted: boolean;
  alreadyMerged?: boolean;
  logs: string[];
  error?: string;
}

function getGithubToken(overrideToken?: string): string {
  return (overrideToken || process.env.GITHUB_TOKEN || '').trim();
}

function githubHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'msp-ai-workspace',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

function githubPublicHeaders(): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'msp-ai-workspace',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

const GITHUB_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const GITHUB_URL_SUBPATHS = new Set([
  'tree',
  'blob',
  'branches',
  'commits',
  'commit',
  'pulls',
  'pull',
  'issues',
  'actions',
  'releases',
  'settings',
  'wiki',
  'graphs',
  'network',
  'security',
  'pulse',
  'compare',
]);

/**
 * Normalizes any GitHub repository input (owner/repo, full HTTPS URL, URL with /tree/... or
 * trailing slash, SSH git@github.com:owner/repo.git, or accidental pre-filled owner + pasted URL)
 * into canonical `owner/repo` format. Returns `""` when invalid or incomplete.
 */
export function normalizeGithubRepoSlug(input: string, defaultOwner = ''): string {
  const trimmed = (input || '').trim();
  if (!trimmed) return '';

  const cleanDefaultOwner = (defaultOwner || '').trim().replace(/^\/+|\/+$/g, '');

  // 1. Extract owner/repo from any GitHub HTTPS/SSH URL anywhere in the string
  const ghMatch = trimmed.match(
    /(?:https?:\/\/|ssh:\/\/(?:git@)?|git@)?(?:www\.)?github\.com[:/]([^\s?#]+)/i
  );
  if (ghMatch && ghMatch[1]) {
    const parts = ghMatch[1]
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length < 2) return '';
    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/i, '');
    if (!owner || !repo || !GITHUB_SEGMENT_RE.test(owner) || !GITHUB_SEGMENT_RE.test(repo)) {
      return '';
    }
    return `${owner}/${repo}`;
  }

  // 2. Plain owner/repo or repo-only input (strip query/hash)
  const withoutQuery = trimmed.split(/[?#]/)[0].trim();
  if (!withoutQuery) return '';

  const hasTrailingSlash = withoutQuery.endsWith('/');
  const rawParts = withoutQuery
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);

  if (rawParts.length === 0) return '';

  // Single segment like "my-org/" is incomplete (user hasn't typed repo yet)
  if (rawParts.length === 1) {
    if (hasTrailingSlash || !cleanDefaultOwner) return '';
    const repo = rawParts[0].replace(/\.git$/i, '');
    if (!GITHUB_SEGMENT_RE.test(cleanDefaultOwner) || !GITHUB_SEGMENT_RE.test(repo)) {
      return '';
    }
    return `${cleanDefaultOwner}/${repo}`;
  }

  let owner = rawParts[0];
  let repo = rawParts[1];
  if (rawParts.length >= 3) {
    const firstLower = rawParts[0].toLowerCase();
    const secondLower = rawParts[1].toLowerCase();
    const thirdLower = rawParts[2].toLowerCase();
    const isSubpath = GITHUB_URL_SUBPATHS.has(thirdLower);
    if (
      !isSubpath &&
      ((cleanDefaultOwner && firstLower === cleanDefaultOwner.toLowerCase()) ||
        firstLower === secondLower)
    ) {
      owner = rawParts[1];
      repo = rawParts[2];
    }
  }

  repo = repo.replace(/\.git$/i, '');
  if (!owner || !repo || !GITHUB_SEGMENT_RE.test(owner) || !GITHUB_SEGMENT_RE.test(repo)) {
    return '';
  }

  return `${owner}/${repo}`;
}

function parseGithubErrorMessage(bodyText: string): string {
  const trimmed = (bodyText || '').trim();
  if (!trimmed) return 'Unknown error';
  try {
    const parsed = JSON.parse(trimmed) as { message?: string };
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      return parsed.message.trim();
    }
  } catch {
    // plain text error
  }
  return trimmed.slice(0, 140);
}

function encodeRepoPath(filePath: string): string {
  return filePath
    .replace(/^\/+/, '')
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

const PROTECTED_PATH_PATTERNS = [
  /^\.env(\.|$)/i,
  /^\.git\//i,
  /^package-lock\.json$/i,
  /^yarn\.lock$/i,
  /^pnpm-lock\.yaml$/i,
];

export function isSafeRepoPath(filePath: string): boolean {
  const clean = filePath.trim().replace(/^\/+/, '');
  if (!clean || clean.includes('..') || clean.includes('\\')) return false;
  return !PROTECTED_PATH_PATTERNS.some((re) => re.test(clean));
}

const DEFAULT_FALLBACK_BRANCHES: RepoBranchInfo[] = [
  { name: 'main', protected: true },
  { name: 'master', protected: true },
  { name: 'develop', protected: false },
  { name: 'dev', protected: false },
  { name: 'staging', protected: false },
];

export async function listRepoBranches(
  repoFullName: string,
  defaultOwner = '',
  githubTokenOverride = ''
): Promise<{
  repo: string;
  connected: boolean;
  defaultBranch: string;
  branches: RepoBranchInfo[];
  source: 'github' | 'fallback';
  warning?: string;
  error?: string;
}> {
  const token = getGithubToken(githubTokenOverride);
  const repo = normalizeGithubRepoSlug(repoFullName, defaultOwner);

  if (!repo) {
    return {
      repo: repoFullName.trim(),
      connected: false,
      defaultBranch: 'main',
      branches: DEFAULT_FALLBACK_BRANCHES,
      source: 'fallback',
      error: `Invalid GitHub repository "${repoFullName.trim() || '(empty)'}". Enter owner/repo or a full https://github.com/owner/repo URL.`,
    };
  }

  const [owner, repoName] = repo.split('/');
  const repoPath = `${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}`;
  const repoUrl = `https://api.github.com/repos/${repoPath}`;
  const branchesUrl = `https://api.github.com/repos/${repoPath}/branches?per_page=100`;

  const fetchPair = async (hdrs: Record<string, string>) =>
    Promise.all([
      fetch(repoUrl, { headers: hdrs, cache: 'no-store' }),
      fetch(branchesUrl, { headers: hdrs, cache: 'no-store' }),
    ]);

  try {
    let repoRes: Response;
    let branchesRes: Response;
    let warning: string | undefined;

    if (token) {
      [repoRes, branchesRes] = await fetchPair(githubHeaders(token));

      // If configured PAT fails with 401/403/404 (e.g. fine-grained PAT scoped to another repo,
      // or expired token), retry unauthenticated so public repos still load live branches.
      if (!branchesRes.ok && [401, 403, 404].includes(branchesRes.status)) {
        const authStatus = branchesRes.status;
        const authErrMsg = redactSecretsInText(
          parseGithubErrorMessage(await branchesRes.text()),
          [token]
        );
        const [pubRepoRes, pubBranchesRes] = await fetchPair(githubPublicHeaders());

        if (pubBranchesRes.ok) {
          repoRes = pubRepoRes;
          branchesRes = pubBranchesRes;
          warning =
            authStatus === 401
              ? 'Loaded via public GitHub API (configured GitHub token returned 401 — refresh token before running AI PRs).'
              : `Loaded via public GitHub API (configured GitHub token lacks access to ${repo} — grant access in your PAT before running AI PRs).`;
        } else {
          const errorDetail =
            authStatus === 404
              ? `Repository "${repo}" not found on GitHub, or GitHub token does not have access to this private repo. Verify owner/repo and PAT repository permissions.`
              : authStatus === 401
              ? `GitHub token unauthorized (401): ${authErrMsg}. Check your project GitHub Access Token.`
              : `GitHub branches fetch failed (${authStatus}): ${authErrMsg}`;
          return {
            repo,
            connected: false,
            defaultBranch: 'main',
            branches: DEFAULT_FALLBACK_BRANCHES,
            source: 'fallback',
            error: errorDetail,
          };
        }
      }
    } else {
      [repoRes, branchesRes] = await fetchPair(githubPublicHeaders());
      if (branchesRes.ok) {
        warning =
          'Loaded via public GitHub API (add a GitHub Access Token for private repos and AI PR execution).';
      }
    }

    if (!branchesRes.ok) {
      const errMsg = redactSecretsInText(
        parseGithubErrorMessage(await branchesRes.text()),
        [token]
      );
      const errorDetail =
        branchesRes.status === 404
          ? token
            ? `Repository "${repo}" not found on GitHub, or GitHub token lacks access to this private repo.`
            : `Repository "${repo}" not found on public GitHub (or it is private — add a GitHub Access Token to access private repositories).`
          : `GitHub branches fetch failed (${branchesRes.status}): ${errMsg}`;
      return {
        repo,
        connected: false,
        defaultBranch: 'main',
        branches: DEFAULT_FALLBACK_BRANCHES,
        source: 'fallback',
        error: errorDetail,
      };
    }

    const repoJson = repoRes.ok
      ? ((await repoRes.json()) as { default_branch?: string })
      : {};
    const branchesJson = (await branchesRes.json()) as Array<{
      name?: string;
      protected?: boolean;
      commit?: { sha?: string };
    }>;

    const branches: RepoBranchInfo[] = branchesJson
      .filter((b) => typeof b.name === 'string' && b.name.trim().length > 0)
      .map((b) => ({
        name: b.name!.trim(),
        protected: Boolean(
          b.protected || ['main', 'master'].includes(b.name!.trim().toLowerCase())
        ),
        sha: b.commit?.sha?.slice(0, 12),
      }));

    const resolvedDefault = repoJson.default_branch || branches[0]?.name || 'main';
    const finalBranches =
      branches.length > 0 ? branches : [{ name: resolvedDefault, protected: true }];

    return {
      repo,
      connected: true,
      defaultBranch: resolvedDefault,
      branches: finalBranches,
      source: 'github',
      warning:
        branches.length === 0
          ? warning || 'Repository has no commits yet; showing its default branch.'
          : warning,
    };
  } catch (err) {
    return {
      repo,
      connected: false,
      defaultBranch: 'main',
      branches: DEFAULT_FALLBACK_BRANCHES,
      source: 'fallback',
      error: redactSecretsInText(
        err instanceof Error ? err.message : 'GitHub network error',
        [token]
      ),
    };
  }
}

export async function verifyGithubCredentials(params: {
  githubToken?: string;
  repoFullName?: string;
  defaultOwner?: string;
}): Promise<{
  ok: boolean;
  message: string;
  username?: string;
  repo?: string;
  hasPushAccess?: boolean;
  scopes?: string[];
}> {
  const token = getGithubToken(params.githubToken);
  if (!token) {
    return {
      ok: false,
      message: 'No GitHub Access Token provided or configured on backend.',
    };
  }

  try {
    const userRes = await fetch('https://api.github.com/user', {
      headers: githubHeaders(token),
      cache: 'no-store',
    });

    const scopesHeader = userRes.headers.get('x-oauth-scopes') || '';
    const scopes = scopesHeader
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    // Fine-grained PATs may not always expose /user read permission, so allow 200 or check repo directly
    let username: string | undefined;
    if (userRes.ok) {
      const userJson = (await userRes.json()) as { login?: string };
      username = userJson.login;
    } else if (userRes.status === 401) {
      const errMsg = redactSecretsInText(parseGithubErrorMessage(await userRes.text()), [token]);
      return {
        ok: false,
        message: `GitHub token rejected (401 Unauthorized): ${errMsg}`,
      };
    }

    const repo = params.repoFullName
      ? normalizeGithubRepoSlug(params.repoFullName, params.defaultOwner || '')
      : '';

    if (repo) {
      const [owner, repoName] = repo.split('/');
      const repoRes = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}`,
        { headers: githubHeaders(token), cache: 'no-store' }
      );
      if (!repoRes.ok) {
        const errMsg = redactSecretsInText(parseGithubErrorMessage(await repoRes.text()), [token]);
        return {
          ok: false,
          username,
          repo,
          message:
            repoRes.status === 404
              ? `Token valid${username ? ` (@${username})` : ''}, but repo "${repo}" was not found or PAT lacks access to it.`
              : `Repo check failed (${repoRes.status}): ${errMsg}`,
        };
      }
      const repoJson = (await repoRes.json()) as {
        full_name?: string;
        private?: boolean;
        permissions?: { push?: boolean; pull?: boolean; admin?: boolean };
      };
      const hasPush = repoJson.permissions?.push;
      const permNote =
        hasPush === true
          ? 'write/push access verified'
          : hasPush === false
          ? 'WARNING: read-only access (grant Contents & Pull Requests Write permission to open PRs)'
          : 'repository access verified';
      return {
        ok: hasPush !== false,
        username,
        repo: repoJson.full_name || repo,
        hasPushAccess: hasPush,
        scopes,
        message: `Connected${username ? ` as @${username}` : ''} · ${repoJson.full_name || repo} (${repoJson.private ? 'private' : 'public'}, ${permNote}).`,
      };
    }

    if (username) {
      return {
        ok: true,
        username,
        scopes,
        message: `GitHub token verified for @${username}${scopes.length > 0 ? ` (scopes: ${scopes.join(', ')})` : ''}.`,
      };
    }

    return {
      ok: false,
      message: 'Token could not read /user; enter owner/repo as well to verify fine-grained PAT repository access.',
    };
  } catch (err) {
    return {
      ok: false,
      message: redactSecretsInText(
        err instanceof Error ? err.message : 'GitHub verification request failed.',
        [token]
      ),
    };
  }
}

export async function listRepoFiles(
  repoFullName: string,
  ref = 'develop',
  githubTokenOverride = ''
): Promise<string[]> {
  const token = getGithubToken(githubTokenOverride);
  const repo = normalizeGithubRepoSlug(repoFullName);
  if (!token || !repo) return [];

  const res = await fetch(
    `https://api.github.com/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
    {
      headers: githubHeaders(token),
      cache: 'no-store',
    }
  );
  if (!res.ok) return [];

  const json = (await res.json()) as {
    tree?: Array<{ path?: string; type?: string }>;
  };

  return (json.tree ?? [])
    .filter((entry) => entry.type === 'blob' && typeof entry.path === 'string')
    .map((entry) => entry.path as string)
    .filter((p) => !p.startsWith('node_modules/') && !p.startsWith('.next/'));
}

export async function fetchRepoFileContent(
  repoFullName: string,
  filePath: string,
  ref = 'develop',
  githubTokenOverride = ''
): Promise<RepoFileContent | null> {
  const token = getGithubToken(githubTokenOverride);
  const repo = normalizeGithubRepoSlug(repoFullName);
  if (!token || !repo || !isSafeRepoPath(filePath)) return null;

  const res = await fetch(
    `https://api.github.com/repos/${repo}/contents/${encodeRepoPath(filePath)}?ref=${encodeURIComponent(ref)}`,
    {
      headers: githubHeaders(token),
      cache: 'no-store',
    }
  );
  if (!res.ok) return null;

  const json = (await res.json()) as {
    path?: string;
    sha?: string;
    content?: string;
    encoding?: string;
  };
  if (!json.sha || typeof json.content !== 'string') return null;

  const decoded =
    json.encoding === 'base64'
      ? Buffer.from(json.content.replace(/\n/g, ''), 'base64').toString('utf8')
      : json.content;

  return {
    path: json.path || filePath,
    sha: json.sha,
    content: decoded,
  };
}

function normalizeExtStem(filename: string): string {
  return filename
    .toLowerCase()
    .replace(/\.(tsx|ts|jsx|js|mjs|cjs|py|go|java|kt|rb|rs|php|cs|vue|svelte)$/, '');
}

const BINARY_OR_NOISE_EXT = /\.(png|jpe?g|gif|svg|ico|webp|woff2?|ttf|eot|mp4|mp3|zip|tar|gz|pdf|map|lock)$/i;
const SOURCE_DIR_PREFIXES = ['src/', 'app/', 'backend/', 'frontend/', 'lib/', 'api/', 'server/', 'client/', 'packages/', 'services/', 'components/', 'pages/', 'routes/', 'controllers/', 'models/'];

/**
 * Selects a compact, token-efficient list of source files from a repository tree
 * so Agent A1 can accurately map plain-English QA tickets to real repo paths without blowing up token cost.
 */
export function selectCompactRepoTree(repoFiles: string[], maxEntries = 180): string[] {
  const cleaned = repoFiles.filter((p) => {
    if (!isSafeRepoPath(p)) return false;
    if (BINARY_OR_NOISE_EXT.test(p)) return false;
    if (
      p.startsWith('node_modules/') ||
      p.startsWith('.next/') ||
      p.startsWith('dist/') ||
      p.startsWith('build/') ||
      p.startsWith('coverage/') ||
      p.startsWith('.git/')
    ) {
      return false;
    }
    return true;
  });

  const prioritized = [...cleaned].sort((a, b) => {
    const aSrc = SOURCE_DIR_PREFIXES.some((pref) => a.toLowerCase().startsWith(pref)) ? 0 : 1;
    const bSrc = SOURCE_DIR_PREFIXES.some((pref) => b.toLowerCase().startsWith(pref)) ? 0 : 1;
    if (aSrc !== bSrc) return aSrc - bSrc;
    const aDepth = a.split('/').length;
    const bDepth = b.split('/').length;
    if (aDepth !== bDepth) return aDepth - bDepth;
    return a.localeCompare(b);
  });

  return prioritized.slice(0, maxEntries);
}

const QA_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'when', 'then', 'into', 'have', 'should',
  'must', 'need', 'needs', 'make', 'made', 'work', 'working', 'works', 'issue', 'bug', 'fix',
  'fixed', 'add', 'added', 'adding', 'update', 'updated', 'updating', 'change', 'changes',
  'remove', 'delete', 'create', 'new', 'user', 'users', 'page', 'screen', 'button', 'click',
  'clicking', 'after', 'before', 'also', 'only', 'just', 'like', 'some', 'more', 'very',
  'please', 'check', 'ensure', 'error', 'fails', 'failing', 'not', 'does', 'doesnt', 'cant',
  'expected', 'actual', 'behaviour', 'behavior', 'ticket', 'task', 'feature', 'small', 'high',
  'low', 'medium', 'core', 'develop', 'main', 'master', 'branch', 'github', 'jira', 'repo',
  'code', 'file', 'files', 'data', 'test', 'tests', 'testing', 'show', 'showing', 'display',
]);

function splitIdentifierWords(segment: string): string[] {
  return segment
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !QA_STOPWORDS.has(w));
}

/**
 * Matches repository file paths for a ticket using:
 * 1. Exact paths identified by Agent A1 (priorityPaths)
 * 2. Direct path / filename / directory segment references in ticket text
 * 3. Plain-English QA domain keywords matched against file stems & folder names
 */
export function findMatchingRepoFiles(
  repoFiles: string[],
  ticketText: string,
  maxMatches = 3,
  priorityPaths: string[] = []
): string[] {
  if (repoFiles.length === 0) return [];
  if (!ticketText.trim() && priorityPaths.length === 0) return [];

  const lowerText = ticketText.toLowerCase();
  const rawTokens = lowerText
    .split(/[\s,;:()[\]{}"'`]+/)
    .map((t) => t.replace(/^\/+|\/+$/g, ''))
    .filter((t) => t.length >= 2);

  const segmentTokens = new Set<string>();
  const fileLikeTokens = new Set<string>();
  const domainKeywords = new Set<string>();

  for (const tok of rawTokens) {
    if (tok.includes('.')) {
      fileLikeTokens.add(tok);
      const base = tok.split('/').pop();
      if (base) fileLikeTokens.add(base);
    }
    for (const seg of tok.split('/')) {
      if (seg.length >= 2) segmentTokens.add(seg);
      for (const word of splitIdentifierWords(seg)) {
        domainKeywords.add(word);
      }
    }
  }

  const normalizedPriority = new Set(
    priorityPaths.map((p) => p.trim().replace(/^\/+/, '').toLowerCase()).filter(Boolean)
  );

  const scored: Array<{ path: string; score: number }> = [];

  for (const repoPath of repoFiles) {
    if (!isSafeRepoPath(repoPath) || BINARY_OR_NOISE_EXT.test(repoPath)) continue;
    const lowerPath = repoPath.toLowerCase();
    const parts = lowerPath.split('/');
    const basename = parts[parts.length - 1] || '';
    const baseStem = normalizeExtStem(basename);
    const dirParts = parts.slice(0, -1);

    let score = 0;

    // 0. Exact real path explicitly selected by Agent A1
    if (normalizedPriority.has(lowerPath)) {
      score += 2000;
    }

    // 1. Direct full path substring match
    if (lowerText && lowerText.includes(lowerPath)) {
      score += 1000;
    }

    // 2. Basename exact or JS/TS stem match
    let matchedBasename = false;
    if (fileLikeTokens.has(basename)) {
      score += 120;
      matchedBasename = true;
    } else {
      for (const ft of fileLikeTokens) {
        const ftBase = ft.split('/').pop() || ft;
        if (
          /\.(tsx|ts|jsx|js|mjs|cjs)$/.test(ftBase) &&
          /\.(tsx|ts|jsx|js|mjs|cjs)$/.test(basename) &&
          normalizeExtStem(ftBase) === baseStem
        ) {
          score += 95;
          matchedBasename = true;
          break;
        }
      }
    }

    // 3. Directory segment overlap (deeper segments weighted higher)
    let matchedDirs = 0;
    for (let i = 0; i < dirParts.length; i++) {
      const seg = dirParts[i];
      if (segmentTokens.has(seg)) {
        matchedDirs += 1;
        // Weight deeper (more specific) directories higher than generic "src" or "app"
        const depthBonus = seg === 'src' || seg === 'app' ? 15 : 25 + i * 10;
        score += depthBonus;
      }
    }

    // 4. Plain-English QA domain keyword matching against file stem & folder names
    const pathStemWords = new Set(splitIdentifierWords(baseStem));
    const pathDirWords = new Set(dirParts.flatMap((d) => splitIdentifierWords(d)));
    let stemKeywordHits = 0;
    let dirKeywordHits = 0;

    for (const kw of domainKeywords) {
      if (pathStemWords.has(kw)) {
        stemKeywordHits += 1;
        score += 55;
      } else if (baseStem.length >= 4 && kw.length >= 4 && (baseStem.includes(kw) || kw.includes(baseStem))) {
        stemKeywordHits += 1;
        score += 35;
      }
      if (pathDirWords.has(kw)) {
        dirKeywordHits += 1;
        score += 30;
      }
    }

    // Penalize test files slightly unless ticket explicitly mentions test/spec
    if (
      (lowerPath.includes('.test.') || lowerPath.includes('.spec.') || lowerPath.includes('/tests/')) &&
      !lowerText.includes('test') &&
      !lowerText.includes('spec')
    ) {
      score = Math.max(0, score - 25);
    }

    // Require high confidence: A1 priority OR exact path OR (basename + >=1 dir) OR (>=3 dirs) OR strong QA keyword match
    const qualified =
      score >= 1000 ||
      (matchedBasename && matchedDirs >= 1) ||
      (matchedBasename && dirParts.length === 0) ||
      matchedDirs >= 3 ||
      (stemKeywordHits >= 1 && (stemKeywordHits + dirKeywordHits >= 2 || score >= 55));

    if (qualified) {
      scored.push({ path: repoPath, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.path.length - b.path.length);
  return scored.slice(0, maxMatches).map((s) => s.path);
}

export interface FilePatchOp {
  search: string;
  replace: string;
}

export interface ApplyPatchesResult {
  ok: boolean;
  content: string;
  appliedCount: number;
  failedPatches: string[];
}

/**
 * Applies targeted search/replace patches onto an existing file cleanly.
 * Preserves all untouched lines (preventing truncation on large files) and cuts A2 output token cost.
 */
export function applyFilePatches(
  originalContent: string,
  patches: FilePatchOp[]
): ApplyPatchesResult {
  if (!Array.isArray(patches) || patches.length === 0) {
    return { ok: false, content: originalContent, appliedCount: 0, failedPatches: ['No patches provided'] };
  }

  let current = originalContent.replace(/\r\n/g, '\n');
  let appliedCount = 0;
  const failedPatches: string[] = [];

  for (let i = 0; i < patches.length; i++) {
    const rawSearch = typeof patches[i]?.search === 'string' ? patches[i].search.replace(/\r\n/g, '\n') : '';
    const rawReplace = typeof patches[i]?.replace === 'string' ? patches[i].replace.replace(/\r\n/g, '\n') : '';

    if (!rawSearch.trim()) {
      failedPatches.push(`Patch #${i + 1}: empty search block`);
      continue;
    }

    // 1. Exact substring match
    const exactIdx = current.indexOf(rawSearch);
    if (exactIdx !== -1) {
      current = current.slice(0, exactIdx) + rawReplace + current.slice(exactIdx + rawSearch.length);
      appliedCount += 1;
      continue;
    }

    // 2. Whitespace-trimmed line-block match (handles indentation drift cleanly)
    const currentLines = current.split('\n');
    const searchLines = rawSearch.split('\n').map((l) => l.trim());
    while (searchLines.length > 0 && searchLines[0] === '') searchLines.shift();
    while (searchLines.length > 0 && searchLines[searchLines.length - 1] === '') searchLines.pop();

    let matchedStart = -1;
    if (searchLines.length > 0 && searchLines.length <= currentLines.length) {
      for (let start = 0; start <= currentLines.length - searchLines.length; start++) {
        let allMatch = true;
        for (let offset = 0; offset < searchLines.length; offset++) {
          if (currentLines[start + offset].trim() !== searchLines[offset]) {
            allMatch = false;
            break;
          }
        }
        if (allMatch) {
          matchedStart = start;
          break;
        }
      }
    }

    if (matchedStart !== -1) {
      const replacementLines = rawReplace.split('\n');
      currentLines.splice(matchedStart, searchLines.length, ...replacementLines);
      current = currentLines.join('\n');
      appliedCount += 1;
    } else {
      failedPatches.push(`Patch #${i + 1}: search block not found ("${rawSearch.trim().slice(0, 60)}")`);
    }
  }

  return {
    ok: appliedCount > 0 && failedPatches.length === 0,
    content: current,
    appliedCount,
    failedPatches,
  };
}

function formatCommentLine(filePath: string, commentText: string): string {
  const clean = commentText.replace(/\r?\n/g, ' ').trim();
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  if (['py', 'sh', 'bash', 'yml', 'yaml', 'toml', 'rb'].includes(ext)) {
    return `# ${clean}`;
  }
  if (['sql'].includes(ext)) {
    return `-- ${clean}`;
  }
  if (['css', 'scss'].includes(ext)) {
    return `/* ${clean} */`;
  }
  if (['html', 'xml', 'md'].includes(ext)) {
    return `<!-- ${clean} -->`;
  }
  return `// ${clean}`;
}

/**
 * Extracts explicit comment-addition instructions cleanly when AI is unavailable
 * (e.g., `Add "This is for testing" comment in src/app/api/agents/route.ts`).
 */
export function buildDeterministicCommentEdit(
  ticketText: string,
  targetFile: RepoFileContent
): PlannedFileEdit | null {
  if (!/\bcomment\b/i.test(ticketText)) return null;

  const quotedMatch =
    ticketText.match(/"([^"\n]{2,200})"/) ||
    ticketText.match(/'([^'\n]{2,200})'/) ||
    ticketText.match(/`([^`\n]{2,200})`/);

  if (!quotedMatch) return null;

  const commentText = quotedMatch[1].trim();
  if (!commentText) return null;

  const commentLine = formatCommentLine(targetFile.path, commentText);
  if (targetFile.content.includes(commentLine)) {
    return {
      path: targetFile.path,
      action: 'modify',
      oldContent: targetFile.content,
      newContent: targetFile.content,
      summary: `Comment "${commentText}" already present in ${targetFile.path}.`,
    };
  }

  const placeAtBottom = /\b(bottom|end of( the)? file|footer)\b/i.test(ticketText);
  let newContent: string;

  if (placeAtBottom) {
    const trailing = targetFile.content.endsWith('\n') ? '' : '\n';
    newContent = `${targetFile.content}${trailing}${commentLine}\n`;
  } else {
    const lines = targetFile.content.split('\n');
    const firstLine = lines[0]?.trim() || '';
    if (
      firstLine.startsWith('#!') ||
      firstLine === "'use client';" ||
      firstLine === '"use client";' ||
      firstLine === "'use server';" ||
      firstLine === '"use server";'
    ) {
      lines.splice(1, 0, commentLine);
      newContent = lines.join('\n');
    } else {
      newContent = `${commentLine}\n${targetFile.content}`;
    }
  }

  return {
    path: targetFile.path,
    action: 'modify',
    oldContent: targetFile.content,
    newContent,
    summary: `Added comment "${commentText}" to ${targetFile.path}.`,
  };
}

export function computeLineDiff(
  oldContent: string,
  newContent: string
): { added: number; removed: number; preview: string } {
  const oldLines = oldContent ? oldContent.split('\n') : [];
  const newLines = newContent ? newContent.split('\n') : [];

  const oldSet = new Set(oldLines);
  const newSet = new Set(newLines);

  const removedLines = oldLines.filter((l) => !newSet.has(l));
  const addedLines = newLines.filter((l) => !oldSet.has(l));

  const previewLines: string[] = [];
  for (const l of removedLines.slice(0, 12)) {
    previewLines.push(`- ${l}`);
  }
  for (const l of addedLines.slice(0, 20)) {
    previewLines.push(`+ ${l}`);
  }

  return {
    added: addedLines.length,
    removed: removedLines.length,
    preview: previewLines.join('\n') || '// No line delta',
  };
}

/**
 * Creates a NEW feature branch off the project's configured target working branch (`baseBranch`),
 * commits all planned file edits via GitHub REST API, and opens (or updates) a Pull Request
 * targeting `baseBranch` ONLY (never `protectedBranch` / `master` / `main`), with complete
 * PR title and rich structured description.
 */
export async function executeGithubBranchCommitAndPr(params: {
  repoFullName: string;
  branchName: string;
  baseBranch?: string;
  protectedBranch?: string;
  githubToken?: string;
  ticketKey: string;
  ticketTitle: string;
  ticketDescription: string;
  expectedBehaviour?: string;
  acceptanceCriteria?: string[];
  specSummary?: string;
  edits: PlannedFileEdit[];
}): Promise<GithubExecutionResult> {
  const token = getGithubToken(params.githubToken);
  const repo = normalizeGithubRepoSlug(params.repoFullName) || params.repoFullName.trim();
  const baseBranch = (params.baseBranch || 'develop').trim();
  const protectedBranch = (params.protectedBranch || 'master').trim();
  let branch = params.branchName.trim();
  const logs: string[] = [];

  const normalizedBase = baseBranch.toLowerCase();
  const normalizedProtected = protectedBranch.toLowerCase();

  if (!token) {
    return {
      ok: false,
      repo,
      branch,
      baseBranch,
      headSha: '',
      filesCommitted: [],
      logs: ['GitHub Access Token is not configured for this project or backend environment.'],
      error: 'GitHub Access Token is not configured.',
    };
  }

  if (!repo.includes('/')) {
    return {
      ok: false,
      repo,
      branch,
      baseBranch,
      headSha: '',
      filesCommitted: [],
      logs: [`Invalid repository name "${repo}". Expected "owner/repo".`],
      error: `Invalid repository name "${repo}".`,
    };
  }

  if (
    !baseBranch ||
    normalizedBase === 'main' ||
    normalizedBase === 'master' ||
    normalizedBase === normalizedProtected
  ) {
    return {
      ok: false,
      repo,
      branch,
      baseBranch,
      headSha: '',
      filesCommitted: [],
      logs: [
        `BLOCKED: Target branch "${baseBranch}" is protected (master/main/${protectedBranch}). Autonomous PRs cannot target protected branches.`,
      ],
      error: `Target branch "${baseBranch}" is protected. Select a non-master working branch.`,
    };
  }

  if (
    !branch ||
    branch.toLowerCase() === 'main' ||
    branch.toLowerCase() === 'master' ||
    branch.toLowerCase() === normalizedProtected ||
    branch.toLowerCase() === normalizedBase
  ) {
    return {
      ok: false,
      repo,
      branch,
      baseBranch,
      headSha: '',
      filesCommitted: [],
      logs: [`Refused to commit directly to protected/base branch "${branch}".`],
      error: `Direct commits to protected/base branch "${branch}" are forbidden. A new feature branch must be created.`,
    };
  }

  const headers = githubHeaders(token);

  // 1. Fetch baseBranch HEAD SHA (bootstrap baseBranch from protectedBranch/main/master if it does not exist yet)
  let baseSha = '';
  const baseRes = await fetch(
    `https://api.github.com/repos/${repo}/git/ref/heads/${encodeRepoPath(baseBranch)}`,
    { headers, cache: 'no-store' }
  );

  if (baseRes.ok) {
    const baseJson = (await baseRes.json()) as { object?: { sha?: string } };
    baseSha = baseJson.object?.sha || '';
  } else if (baseRes.status === 404) {
    const fallbackRefs = Array.from(new Set([protectedBranch, 'main', 'master', 'develop']));
    for (const refName of fallbackRefs) {
      if (!refName || refName === baseBranch) continue;
      const fbRes = await fetch(
        `https://api.github.com/repos/${repo}/git/ref/heads/${encodeRepoPath(refName)}`,
        { headers, cache: 'no-store' }
      );
      if (fbRes.ok) {
        const fbJson = (await fbRes.json()) as { object?: { sha?: string } };
        const fbSha = fbJson.object?.sha || '';
        if (fbSha) {
          const createBaseRes = await fetch(`https://api.github.com/repos/${repo}/git/refs`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              ref: `refs/heads/${baseBranch}`,
              sha: fbSha,
            }),
          });
          if (createBaseRes.ok || createBaseRes.status === 422) {
            baseSha = fbSha;
            logs.push(`Bootstrapped target branch ${baseBranch} from ${refName} (${fbSha.slice(0, 12)})`);
            break;
          }
        }
      }
    }
  } else {
    const errText = redactSecretsInText(await baseRes.text(), [token]);
    return {
      ok: false,
      repo,
      branch,
      baseBranch,
      headSha: '',
      filesCommitted: [],
      logs: [`Failed to read target branch "${baseBranch}" ref (${baseRes.status}): ${errText.slice(0, 180)}`],
      error: `Could not read target branch "${baseBranch}" on ${repo} (${baseRes.status}).`,
    };
  }

  if (!baseSha) {
    return {
      ok: false,
      repo,
      branch,
      baseBranch,
      headSha: '',
      filesCommitted: [],
      logs: [`Target branch "${baseBranch}" not found and could not be initialized.`],
      error: `Target branch "${baseBranch}" SHA missing on ${repo}.`,
    };
  }
  logs.push(`Base ${baseBranch} HEAD: ${baseSha.slice(0, 12)}`);

  // 2. Always ensure a clean NEW feature branch created off `baseBranch`
  const owner = repo.split('/')[0];
  let prNumber: number | undefined;
  let prUrl: string | undefined;

  const createBranchRef = async (candidateBranch: string) =>
    fetch(`https://api.github.com/repos/${repo}/git/refs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ref: `refs/heads/${candidateBranch}`,
        sha: baseSha,
      }),
    });

  let createRefRes = await createBranchRef(branch);
  if (createRefRes.ok) {
    logs.push(`Created NEW GitHub branch ${branch} off ${baseBranch}`);
  } else if (createRefRes.status === 422) {
    // Check whether an open PR already exists for this branch -> baseBranch; if not, create a brand-new unique branch
    const existingPrCheck = await fetch(
      `https://api.github.com/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}&base=${encodeURIComponent(baseBranch)}`,
      { headers, cache: 'no-store' }
    );
    const openPrs = existingPrCheck.ok
      ? ((await existingPrCheck.json()) as Array<{ number?: number; html_url?: string }>)
      : [];

    if (openPrs.length > 0 && openPrs[0].number) {
      prNumber = openPrs[0].number;
      prUrl = openPrs[0].html_url;
      logs.push(`Reusing active feature branch ${branch} with open PR #${prNumber} -> ${baseBranch}`);
    } else {
      const freshBranch = `${branch}-${Date.now().toString(36).slice(-4)}`;
      const freshRes = await createBranchRef(freshBranch);
      if (freshRes.ok) {
        branch = freshBranch;
        logs.push(`Created fresh NEW GitHub branch ${branch} off ${baseBranch}`);
      } else {
        logs.push(`Reusing existing GitHub branch ${branch}`);
      }
    }
  } else {
    const errText = redactSecretsInText(await createRefRes.text(), [token]);
    return {
      ok: false,
      repo,
      branch,
      baseBranch,
      headSha: baseSha,
      filesCommitted: [],
      logs: [...logs, `Branch creation failed (${createRefRes.status}): ${errText.slice(0, 200)}`],
      error: `GitHub branch creation failed (${createRefRes.status}): ${errText.slice(0, 160)}`,
    };
  }

  // 3. Commit each file edit directly to the new feature branch
  const filesCommitted: CommittedFileSummary[] = [];
  let latestCommitSha = baseSha;

  for (const edit of params.edits) {
    if (!isSafeRepoPath(edit.path)) {
      logs.push(`Skipped protected path: ${edit.path}`);
      continue;
    }

    const existingOnBranch = await fetchRepoFileContent(repo, edit.path, branch, token);
    const oldContent = existingOnBranch?.content ?? edit.oldContent ?? '';
    if (existingOnBranch && existingOnBranch.content === edit.newContent) {
      logs.push(`No diff on ${edit.path} (already up to date on ${branch})`);
      continue;
    }

    const commitMessage = `${params.ticketKey}: ${edit.summary || params.ticketTitle}`.slice(0, 120);
    const putRes = await fetch(
      `https://api.github.com/repos/${repo}/contents/${encodeRepoPath(edit.path)}`,
      {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          message: commitMessage,
          content: Buffer.from(edit.newContent, 'utf8').toString('base64'),
          branch,
          ...(existingOnBranch?.sha ? { sha: existingOnBranch.sha } : {}),
        }),
      }
    );

    if (!putRes.ok) {
      const errText = redactSecretsInText(await putRes.text(), [token]);
      return {
        ok: false,
        repo,
        branch,
        baseBranch,
        headSha: latestCommitSha,
        filesCommitted,
        logs: [...logs, `Commit failed on ${edit.path} (${putRes.status}): ${errText.slice(0, 200)}`],
        error: `GitHub commit failed on ${edit.path} (${putRes.status}): ${errText.slice(0, 160)}`,
      };
    }

    const putJson = (await putRes.json()) as {
      commit?: { sha?: string; html_url?: string };
    };
    const commitSha = putJson.commit?.sha || latestCommitSha;
    const commitUrl =
      putJson.commit?.html_url || `https://github.com/${repo}/commit/${commitSha}`;
    latestCommitSha = commitSha;

    const diff = computeLineDiff(oldContent, edit.newContent);
    filesCommitted.push({
      path: edit.path,
      status: existingOnBranch ? 'modified' : 'added',
      added_lines: diff.added,
      removed_lines: diff.removed,
      diff_preview: diff.preview,
      commitSha,
      commitUrl,
    });
    logs.push(`Committed ${edit.path} -> ${commitSha.slice(0, 12)} (+${diff.added}/-${diff.removed})`);
  }

  // 4. Build rich PR Title & Description and open (or update) PR targeting `baseBranch` ONLY
  const prTitle = `[${params.ticketKey}] ${params.ticketTitle}`.slice(0, 120);
  const prBody = [
    `## ${params.ticketKey}: ${params.ticketTitle}`,
    '',
    '### Description',
    params.ticketDescription || params.ticketTitle,
    '',
    ...(params.expectedBehaviour?.trim()
      ? ['### Expected Behaviour', params.expectedBehaviour.trim(), '']
      : []),
    ...(params.specSummary?.trim()
      ? ['### Requirement Specification Summary (Agent A1)', params.specSummary.trim(), '']
      : []),
    ...(params.acceptanceCriteria && params.acceptanceCriteria.length > 0
      ? [
          '### Acceptance Criteria',
          ...params.acceptanceCriteria.map((ac) => `- [x] ${ac}`),
          '',
        ]
      : []),
    '### Branch & Guardrail Info',
    `- **Feature Branch (New):** \`${branch}\``,
    `- **Target Branch:** \`${baseBranch}\``,
    `- **Protected Master Branch:** \`${protectedBranch}\` *(human-only release — never modified directly by AI)*`,
    '',
    '### Files Changed',
    ...(filesCommitted.length > 0
      ? filesCommitted.map(
          (f) =>
            `- \`${f.path}\` (${f.status}, +${f.added_lines}/-${f.removed_lines}) — commit \`${f.commitSha.slice(0, 10)}\``
        )
      : ['- _No new file diff committed in this iteration_']),
    '',
    '_Generated automatically by MSP AI Workspace (Agent A2)._',
  ].join('\n');

  if (!prNumber) {
    const listPrRes = await fetch(
      `https://api.github.com/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}&base=${encodeURIComponent(baseBranch)}`,
      { headers, cache: 'no-store' }
    );
    if (listPrRes.ok) {
      const openPrs = (await listPrRes.json()) as Array<{ number?: number; html_url?: string }>;
      if (openPrs.length > 0 && openPrs[0].number) {
        prNumber = openPrs[0].number;
        prUrl = openPrs[0].html_url;
      }
    }
  }

  if (prNumber) {
    // Ensure PR title and description are always synced & up to date
    const patchRes = await fetch(`https://api.github.com/repos/${repo}/pulls/${prNumber}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ title: prTitle, body: prBody }),
    });
    if (patchRes.ok) {
      logs.push(`Updated PR #${prNumber} title & description targeting ${baseBranch}`);
    }
  } else if (latestCommitSha !== baseSha) {
    const createPrRes = await fetch(`https://api.github.com/repos/${repo}/pulls`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: prTitle,
        head: branch,
        base: baseBranch,
        body: prBody,
        draft: false,
      }),
    });

    if (createPrRes.ok) {
      const prJson = (await createPrRes.json()) as { number?: number; html_url?: string };
      prNumber = prJson.number;
      prUrl = prJson.html_url;
      logs.push(`Opened GitHub PR #${prNumber} (${branch} -> ${baseBranch}): ${prUrl}`);
    } else {
      const errText = redactSecretsInText(await createPrRes.text(), [token]);
      logs.push(`PR creation warning (${createPrRes.status}): ${errText.slice(0, 180)}`);
    }
  }

  return {
    ok: true,
    repo,
    branch,
    baseBranch,
    headSha: latestCommitSha,
    prNumber,
    prUrl,
    prTitle,
    prBody,
    filesCommitted,
    logs,
  };
}

/**
 * Merges a verified GitHub Pull Request into the project's configured target branch (`expectedBaseBranch`)
 * — NEVER into `protectedBranch`, `master`, or `main` — and cleans up the temporary feature branch.
 */
export async function mergeGithubPullRequestToDevelop(params: {
  repoFullName: string;
  prNumber: number;
  branchName?: string | null;
  expectedBaseBranch?: string;
  protectedBranch?: string;
  githubToken?: string;
  commitTitle: string;
}): Promise<GithubMergeExecutionResult> {
  const token = getGithubToken(params.githubToken);
  const repo = normalizeGithubRepoSlug(params.repoFullName) || params.repoFullName.trim();
  const expectedBase = (params.expectedBaseBranch || 'develop').trim();
  const protectedBranch = (params.protectedBranch || 'master').trim();
  const logs: string[] = [];

  if (!token || !repo.includes('/')) {
    return {
      ok: false,
      branchDeleted: false,
      logs: ['GitHub token or repository not configured for real PR merge.'],
      error: 'GitHub credentials missing.',
    };
  }

  const headers = githubHeaders(token);

  // 1. Verify PR exists and targets `expectedBase` (never protectedBranch/master/main)
  const prRes = await fetch(`https://api.github.com/repos/${repo}/pulls/${params.prNumber}`, {
    headers,
    cache: 'no-store',
  });
  if (!prRes.ok) {
    const errText = redactSecretsInText(await prRes.text(), [token]);
    return {
      ok: false,
      branchDeleted: false,
      logs: [`Could not load GitHub PR #${params.prNumber} (${prRes.status}): ${errText.slice(0, 160)}`],
      error: `GitHub PR #${params.prNumber} not found (${prRes.status}).`,
    };
  }

  const prJson = (await prRes.json()) as {
    base?: { ref?: string };
    head?: { ref?: string; sha?: string };
    merged?: boolean;
    merge_commit_sha?: string;
    html_url?: string;
  };

  const actualBase = (prJson.base?.ref || '').trim();
  const actualBaseLower = actualBase.toLowerCase();
  if (
    actualBase !== expectedBase ||
    actualBaseLower === 'master' ||
    actualBaseLower === 'main' ||
    actualBaseLower === protectedBranch.toLowerCase()
  ) {
    return {
      ok: false,
      prUrl: prJson.html_url,
      branchDeleted: false,
      logs: [
        `BLOCKED: PR #${params.prNumber} targets "${actualBase}", expected "${expectedBase}" (protected: "${protectedBranch}").`,
      ],
      error: `Security invariant violation: autonomous merge only allowed into "${expectedBase}" (never "${protectedBranch}"/master/main).`,
    };
  }

  if (prJson.merged) {
    logs.push(`PR #${params.prNumber} already merged into ${expectedBase} (${prJson.merge_commit_sha?.slice(0, 12)})`);
    return {
      ok: true,
      mergedSha: prJson.merge_commit_sha,
      prUrl: prJson.html_url,
      branchDeleted: false,
      alreadyMerged: true,
      logs,
    };
  }

  // 2. Squash-merge PR into expectedBase
  const mergeRes = await fetch(
    `https://api.github.com/repos/${repo}/pulls/${params.prNumber}/merge`,
    {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        commit_title: params.commitTitle.slice(0, 120),
        merge_method: 'squash',
      }),
    }
  );

  if (!mergeRes.ok) {
    const errText = redactSecretsInText(await mergeRes.text(), [token]);
    return {
      ok: false,
      prUrl: prJson.html_url,
      branchDeleted: false,
      logs: [`GitHub PR #${params.prNumber} merge failed (${mergeRes.status}): ${errText.slice(0, 200)}`],
      error: `GitHub PR merge failed (${mergeRes.status}): ${errText.slice(0, 160)}`,
    };
  }

  const mergeJson = (await mergeRes.json()) as { sha?: string; merged?: boolean };
  const mergedSha = mergeJson.sha || prJson.head?.sha;
  logs.push(`Merged GitHub PR #${params.prNumber} into ${expectedBase} -> ${mergedSha?.slice(0, 12)}`);

  // 3. Best-effort cleanup of merged feature branch
  let branchDeleted = false;
  const branchToDelete = params.branchName || prJson.head?.ref;
  if (
    branchToDelete &&
    branchToDelete !== expectedBase &&
    branchToDelete !== protectedBranch &&
    branchToDelete !== 'develop' &&
    branchToDelete !== 'main' &&
    branchToDelete !== 'master'
  ) {
    const delRes = await fetch(
      `https://api.github.com/repos/${repo}/git/refs/heads/${encodeRepoPath(branchToDelete)}`,
      { method: 'DELETE', headers }
    );
    if (delRes.ok || delRes.status === 204) {
      branchDeleted = true;
      logs.push(`Deleted merged feature branch ${branchToDelete}`);
    }
  }

  return {
    ok: true,
    mergedSha,
    prUrl: prJson.html_url,
    branchDeleted,
    logs,
  };
}
