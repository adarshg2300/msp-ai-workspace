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
