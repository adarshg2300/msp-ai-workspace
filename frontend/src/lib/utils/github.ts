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

/**
 * Detects whether a repository string looks like a GitLab URL (HTTPS, SSH, or schemeless)
 * and extracts its host base URL (e.g. `https://gitlab.company.com`) so self-hosted
 * GitLab instances are never accidentally overridden by `https://gitlab.com`.
 */
export function detectGitlabUrlInfo(input?: string): {
  isGitlab: boolean;
  detectedBaseUrl?: string;
} {
  const trimmed = (input || '').trim();
  if (!trimmed) return { isGitlab: false };

  // 1. HTTPS / HTTP URL
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const hostLower = u.host.toLowerCase();
      const isGithub = hostLower === 'github.com' || hostLower.endsWith('.github.com');
      const isGitlab =
        hostLower.includes('gitlab') ||
        trimmed.includes('/-/') ||
        (!isGithub && /git/i.test(hostLower) && !hostLower.includes('bitbucket'));
      return {
        isGitlab,
        detectedBaseUrl: `${u.protocol}//${u.host}`,
      };
    } catch {
      return { isGitlab: /gitlab/i.test(trimmed) };
    }
  }

  // 2. SSH URL: git@gitlab.company.com:group/repo.git
  const sshMatch = trimmed.match(/^(?:ssh:\/\/)?git@([^:/\s]+)(?::\d+)?[:/]/i);
  if (sshMatch) {
    const host = sshMatch[1];
    const hostLower = host.toLowerCase();
    const isGithub = hostLower === 'github.com' || hostLower.endsWith('.github.com');
    const isGitlab =
      hostLower.includes('gitlab') ||
      (!isGithub && /git/i.test(hostLower) && !hostLower.includes('bitbucket'));
    return { isGitlab, detectedBaseUrl: `https://${host}` };
  }

  // 3. Schemeless GitLab URL: gitlab.com/group/repo or gitlab.company.com/group/repo
  const schemelessMatch = trimmed.match(/^([A-Za-z0-9.-]*gitlab[A-Za-z0-9.-]*)\/(.+)$/i);
  if (schemelessMatch) {
    return { isGitlab: true, detectedBaseUrl: `https://${schemelessMatch[1]}` };
  }

  return {
    isGitlab: /gitlab/i.test(trimmed) || trimmed.includes('/-/'),
  };
}

/**
 * Resolves the effective GitLab Instance URL on the frontend without clobbering
 * a self-hosted host embedded in the repo URL with the default `https://gitlab.com`.
 */
export function resolveFrontendGitlabBaseUrl(
  explicitBaseUrl?: string,
  repoInput?: string
): string {
  const explicit = (explicitBaseUrl || '').trim().replace(/\/+$/, '');
  const { detectedBaseUrl } = detectGitlabUrlInfo(repoInput);
  if (detectedBaseUrl) {
    const cleanDetected = detectedBaseUrl.replace(/\/+$/, '');
    if (!explicit || explicit.toLowerCase() === 'https://gitlab.com') {
      return cleanDetected;
    }
    try {
      const expHost = new URL(explicit).host.toLowerCase();
      const detHost = new URL(cleanDetected).host.toLowerCase();
      if (expHost === detHost) {
        return explicit;
      }
      return cleanDetected;
    } catch {
      return cleanDetected;
    }
  }
  return explicit || 'https://gitlab.com';
}
