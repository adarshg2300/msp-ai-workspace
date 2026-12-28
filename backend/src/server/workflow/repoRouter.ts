import type { ClarificationQuestion } from '@/domain/contracts/schemas';
import type { RepositoryRole } from '@/domain/models/types';
import { normalizeGithubRepoSlug } from '@/server/github/gitExecutor';
import { normalizeGitlabRepoSlug } from '@/server/gitlab/gitlabExecutor';

export interface RoutableRepo {
  id: string;
  name: string;
  fullName: string;
  role?: RepositoryRole;
  label?: string;
  gitProvider?: 'github' | 'gitlab';
  gitlabBaseUrl?: string;
  defaultBranch: string;
  protectedBranches: string[];
  routingTags?: string[];
  techStack?: string[];
  testCommand?: string;
  description?: string;
  isDefault?: boolean;
  isActive?: boolean;
}

export interface RoutableProject {
  id: string;
  projectKey: string;
  name: string;
  repositories: RoutableRepo[];
  integrationConfig?: {
    githubRepo?: string;
    workingBranch?: string;
    protectedBranch?: string;
  };
}

export interface RoutableTicketRef {
  repositoryId?: string | null;
  repositoryName?: string | null;
  title?: string;
  description?: string;
  expectedBehaviour?: string;
  rawAcceptanceCriteria?: string[];
  relevantModules?: string[];
}

export interface ResolveTicketRepoResult<T extends RoutableRepo = RoutableRepo> {
  resolved: boolean;
  repo: T | null;
  isMultiRepo: boolean;
  candidates: T[];
  reason:
    | 'MATCHED_BY_ID'
    | 'MATCHED_BY_NAME'
    | 'SINGLE_REPO_DEFAULT'
    | 'LEGACY_INTEGRATION_REPO'
    | 'AMBIGUOUS_MULTI_REPO'
    | 'NO_REPO_CONFIGURED';
}

export interface IncomingTicketRoutingInput {
  title: string;
  description?: string;
  labels?: string[];
  components?: string[];
  customRepoHint?: string;
}

export interface IncomingTicketRoutingResult<T extends RoutableRepo = RoutableRepo> {
  matched: boolean;
  repo: T | null;
  ambiguous: boolean;
  crossRepoDetected: boolean;
  confidence: number;
  matchedRepos: T[];
  reason: string;
}

export interface RepoSanityCheckResult<T extends RoutableRepo = RoutableRepo> {
  mismatch: boolean;
  suggestedRepo: T | null;
  mismatchReason: string | null;
  crossRepoWarning: boolean;
  involvedRepos: T[];
  splitSuggestion: string | null;
}

const ROLE_VOCABULARY: Record<RepositoryRole, string[]> = {
  web: [
    'web',
    'webapp',
    'web app',
    'frontend',
    'front-end',
    'react',
    'next.js',
    'nextjs',
    'vue',
    'nuxt',
    'angular',
    'svelte',
    'tailwind',
    'css',
    'scss',
    'html',
    'browser',
    'dom',
    'navbar',
    'sidebar',
    'webpage',
    'landing page',
    'admin panel',
    'web ui',
  ],
  mobile: [
    'mobile',
    'ios',
    'android',
    'flutter',
    'dart',
    'react native',
    'react-native',
    'swift',
    'swiftui',
    'kotlin',
    'jetpack compose',
    'xcode',
    'gradle',
    'apk',
    'ipa',
    'app store',
    'play store',
    'push notification',
    'deep link',
    'deeplink',
    'biometric',
    'faceid',
    'mobile app',
  ],
  backend: [
    'backend',
    'back-end',
    'api',
    'rest api',
    'endpoint',
    'graphql',
    'server',
    'microservice',
    'database',
    'postgres',
    'postgresql',
    'mysql',
    'mongodb',
    'redis',
    'sql',
    'prisma',
    'typeorm',
    'express',
    'nestjs',
    'fastapi',
    'django',
    'spring boot',
    'webhook',
    'cron',
    'queue',
    'worker',
    'jwt',
    'middleware',
  ],
  shared: ['shared', 'sdk', 'common', 'design system', 'ui kit', 'types', 'package', 'library'],
  infra: ['infra', 'infrastructure', 'terraform', 'kubernetes', 'k8s', 'helm', 'docker', 'ci/cd', 'pipeline', 'devops'],
  other: [],
};

export function normalizeRepoIdentifier(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (/gitlab/i.test(trimmed)) {
    return normalizeGitlabRepoSlug(trimmed).repoPath.toLowerCase();
  }
  const gh = normalizeGithubRepoSlug(trimmed);
  return (gh || trimmed).replace(/^\/+|\/+$/g, '').toLowerCase();
}

export function getActiveRepositories<T extends RoutableRepo>(repos: T[]): T[] {
  return (repos || []).filter((r) => r && r.isActive !== false);
}

export function isMultiRepoProject(project?: { repositories?: RoutableRepo[] } | null): boolean {
  if (!project?.repositories) return false;
  return getActiveRepositories(project.repositories).length > 1;
}

export function formatRepoChoiceLabel(repo: RoutableRepo): string {
  const roleTag = (repo.role && repo.role !== 'other' ? repo.role : 'repo').toUpperCase();
  const display = repo.label?.trim() ? `${repo.label.trim()} (${repo.fullName})` : repo.fullName;
  return `[${roleTag}] ${display} -> branch: ${repo.defaultBranch || 'develop'}`;
}

export function getRepoPrimaryProtectedBranch(repo?: RoutableRepo | null, fallback = 'master'): string {
  if (!repo) return fallback;
  const preferred = (repo.protectedBranches || []).find((b) => {
    const lower = b.trim().toLowerCase();
    return lower === 'master' || lower === 'main';
  });
  if (preferred) return preferred;
  const firstNonWorking = (repo.protectedBranches || []).find(
    (b) => b.trim().toLowerCase() !== (repo.defaultBranch || 'develop').trim().toLowerCase()
  );
  return firstNonWorking || fallback;
}

/**
 * Resolves the exact target repository for a ticket.
 * CRITICAL SAFETY INVARIANT:
 * On a multi-repo project (>1 active repository), NEVER silently default to repositories[0].
 * If the ticket has no explicit repositoryId or matching repositoryName, returns resolved=false
 * with reason='AMBIGUOUS_MULTI_REPO' so execution fails closed into NEEDS_INFO.
 */
export function resolveTicketRepository<T extends RoutableRepo>(
  project: (Omit<RoutableProject, 'repositories'> & { repositories: T[] }) | null | undefined,
  ticket: RoutableTicketRef
): ResolveTicketRepoResult<T> {
  const allRepos = project?.repositories ?? [];
  const activeRepos = getActiveRepositories(allRepos);
  const multi = activeRepos.length > 1;

  // 1. Explicit repositoryId match (includes archived repos so historical tickets still resolve)
  const wantedId = (ticket.repositoryId || '').trim();
  if (wantedId) {
    const byId = allRepos.find((r) => r.id === wantedId);
    if (byId) {
      return {
        resolved: true,
        repo: byId,
        isMultiRepo: multi,
        candidates: activeRepos,
        reason: 'MATCHED_BY_ID',
      };
    }
  }

  // 2. Explicit repositoryName match (normalized fullName or short name)
  const wantedName = normalizeRepoIdentifier(ticket.repositoryName || '');
  if (wantedName) {
    const byFull = allRepos.find(
      (r) =>
        normalizeRepoIdentifier(r.fullName) === wantedName ||
        r.name.trim().toLowerCase() === wantedName
    );
    if (byFull) {
      return {
        resolved: true,
        repo: byFull,
        isMultiRepo: multi,
        candidates: activeRepos,
        reason: 'MATCHED_BY_NAME',
      };
    }
  }

  // 3. Single-repo project backward compatibility
  if (activeRepos.length === 1) {
    return {
      resolved: true,
      repo: activeRepos[0],
      isMultiRepo: false,
      candidates: activeRepos,
      reason: 'SINGLE_REPO_DEFAULT',
    };
  }

  // 4. Multi-repo project with missing/invalid repo -> FAIL CLOSED!
  if (multi) {
    return {
      resolved: false,
      repo: null,
      isMultiRepo: true,
      candidates: activeRepos,
      reason: 'AMBIGUOUS_MULTI_REPO',
    };
  }

  return {
    resolved: false,
    repo: null,
    isMultiRepo: false,
    candidates: [],
    reason: 'NO_REPO_CONFIGURED',
  };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsWholePhrase(haystackLower: string, phrase: string): boolean {
  const clean = phrase.trim().toLowerCase();
  if (!clean) return false;
  if (clean.length <= 2) {
    const re = new RegExp(`(^|[^a-z0-9])${escapeRegex(clean)}([^a-z0-9]|$)`, 'i');
    return re.test(haystackLower);
  }
  const re = new RegExp(`(^|[^a-z0-9])${escapeRegex(clean)}([^a-z0-9]|$)`, 'i');
  return re.test(haystackLower);
}

function scoreRepoAgainstText(repo: RoutableRepo, textLower: string): { score: number; matchedSignals: string[] } {
  const matchedSignals = new Set<string>();
  let score = 0;

  // Exact fullName or short repo name mention is a strong signal
  if (repo.fullName && textLower.includes(repo.fullName.toLowerCase())) {
    score += 4;
    matchedSignals.add(repo.fullName);
  } else if (repo.name && repo.name.length >= 3 && containsWholePhrase(textLower, repo.name)) {
    score += 3;
    matchedSignals.add(repo.name);
  }

  if (repo.label && repo.label.length >= 3 && containsWholePhrase(textLower, repo.label)) {
    score += 3;
    matchedSignals.add(repo.label);
  }

  for (const tag of repo.routingTags || []) {
    const clean = tag.trim().toLowerCase();
    if (clean.length >= 2 && containsWholePhrase(textLower, clean)) {
      score += 2;
      matchedSignals.add(clean);
    }
  }

  for (const tech of repo.techStack || []) {
    const clean = tech.trim().toLowerCase();
    if (clean.length >= 2 && containsWholePhrase(textLower, clean)) {
      score += 2;
      matchedSignals.add(clean);
    }
  }

  const role = repo.role || 'other';
  const vocab = ROLE_VOCABULARY[role] || [];
  let vocabHits = 0;
  for (const word of vocab) {
    if (containsWholePhrase(textLower, word)) {
      vocabHits += 1;
      matchedSignals.add(word);
      if (vocabHits >= 3) break;
    }
  }
  score += vocabHits * 1.5;

  return { score, matchedSignals: Array.from(matchedSignals) };
}

function matchesExplicitTag(repo: RoutableRepo, rawToken: string): boolean {
  const token = rawToken.trim().toLowerCase();
  if (!token) return false;
  const cleaned = token.replace(/^(repo|service|layer|app):/i, '').trim();
  if (!cleaned) return false;

  const candidates = new Set<string>(
    [
      repo.id,
      repo.name,
      repo.fullName,
      normalizeRepoIdentifier(repo.fullName),
      repo.label || '',
      repo.role && repo.role !== 'other' ? repo.role : '',
      ...(repo.routingTags || []),
    ]
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );

  return candidates.has(cleaned) || candidates.has(token);
}

/**
 * Deterministically routes an incoming Jira ticket (sync or webhook) to a repository.
 * Fails closed (ambiguous=true, repo=null) when multiple active repos exist and signals
 * are missing, weak, or tied across multiple layers.
 */
export function routeIncomingTicketToRepository<T extends RoutableRepo>(
  project: (Omit<RoutableProject, 'repositories'> & { repositories: T[] }) | null | undefined,
  input: IncomingTicketRoutingInput
): IncomingTicketRoutingResult<T> {
  const activeRepos = getActiveRepositories(project?.repositories ?? []);
  if (activeRepos.length === 0) {
    return {
      matched: false,
      repo: null,
      ambiguous: false,
      crossRepoDetected: false,
      confidence: 0,
      matchedRepos: [],
      reason: 'No active repositories configured on project.',
    };
  }

  if (activeRepos.length === 1) {
    return {
      matched: true,
      repo: activeRepos[0],
      ambiguous: false,
      crossRepoDetected: false,
      confidence: 1,
      matchedRepos: [activeRepos[0]],
      reason: `Single active repository "${activeRepos[0].fullName}" selected automatically.`,
    };
  }

  // Priority 1: Explicit Jira component / label / custom repo hint match
  const explicitTokens = [
    ...(input.customRepoHint ? [input.customRepoHint] : []),
    ...(input.components || []),
    ...(input.labels || []),
  ]
    .map((t) => String(t || '').trim())
    .filter(Boolean);

  if (explicitTokens.length > 0) {
    const explicitlyMatched = activeRepos.filter((repo) =>
      explicitTokens.some((tok) => matchesExplicitTag(repo, tok))
    );
    if (explicitlyMatched.length === 1) {
      return {
        matched: true,
        repo: explicitlyMatched[0],
        ambiguous: false,
        crossRepoDetected: false,
        confidence: 0.98,
        matchedRepos: explicitlyMatched,
        reason: `Deterministic Jira tag/component match -> "${explicitlyMatched[0].fullName}".`,
      };
    }
    if (explicitlyMatched.length > 1) {
      return {
        matched: false,
        repo: null,
        ambiguous: true,
        crossRepoDetected: true,
        confidence: 0.4,
        matchedRepos: explicitlyMatched,
        reason: `Multiple repositories matched Jira tags/components (${explicitlyMatched
          .map((r) => r.fullName)
          .join(', ')}). Confirm single target repository or split into repo-scoped tickets.`,
      };
    }
  }

  // Priority 2: Text & tech-stack signal scoring
  const combinedText = `${input.title || ''}\n${input.description || ''}`.toLowerCase();
  const scored = activeRepos
    .map((repo) => ({
      repo,
      ...scoreRepoAgainstText(repo, combinedText),
    }))
    .sort((a, b) => b.score - a.score);

  const top = scored[0];
  const second = scored[1];

  // Both top repos have meaningful signals -> likely cross-repo or ambiguous
  if (top && second && top.score >= 2.5 && second.score >= 2.5 && top.score - second.score < 2.5) {
    return {
      matched: false,
      repo: null,
      ambiguous: true,
      crossRepoDetected: true,
      confidence: 0.45,
      matchedRepos: [top.repo, second.repo],
      reason: `Ticket references multiple layers (${top.repo.fullName} & ${second.repo.fullName}). Pausing for human confirmation to prevent wrong-repo edits.`,
    };
  }

  if (top && top.score >= 3 && (!second || top.score - second.score >= 2)) {
    return {
      matched: true,
      repo: top.repo,
      ambiguous: false,
      crossRepoDetected: false,
      confidence: Math.min(0.92, 0.72 + top.score * 0.04),
      matchedRepos: [top.repo],
      reason: `High-confidence repository signal match (${top.matchedSignals.slice(0, 4).join(', ')}) -> "${top.repo.fullName}".`,
    };
  }

  // Fail closed: do NOT guess repositories[0]
  return {
    matched: false,
    repo: null,
    ambiguous: true,
    crossRepoDetected: false,
    confidence: 0.25,
    matchedRepos: activeRepos,
    reason: `Could not unambiguously map ticket to one of ${activeRepos.length} repositories (${activeRepos
      .map((r) => `${(r.role || 'repo').toUpperCase()}:${r.name}`)
      .join(', ')}). Human confirmation required in NEEDS_INFO.`,
  };
}

/**
 * A1 Pre-Flight Sanity Check on multi-repo projects:
 * 1. Detects when a ticket's requirements strongly belong to a DIFFERENT repository
 *    than the currently assigned one (mismatch guard).
 * 2. Detects when a single ticket spans multiple repositories (cross-repo split warning).
 */
export function detectRepoMismatchAndCrossRepoScope<T extends RoutableRepo>(
  project: (Omit<RoutableProject, 'repositories'> & { repositories: T[] }) | null | undefined,
  selectedRepo: T | null | undefined,
  ticket: RoutableTicketRef
): RepoSanityCheckResult<T> {
  const activeRepos = getActiveRepositories(project?.repositories ?? []);
  if (!selectedRepo || activeRepos.length <= 1) {
    return {
      mismatch: false,
      suggestedRepo: null,
      mismatchReason: null,
      crossRepoWarning: false,
      involvedRepos: selectedRepo ? [selectedRepo] : [],
      splitSuggestion: null,
    };
  }

  const text = [
    ticket.title || '',
    ticket.description || '',
    ticket.expectedBehaviour || '',
    ...(ticket.rawAcceptanceCriteria || []),
    ...(ticket.relevantModules || []),
  ]
    .join('\n')
    .toLowerCase();

  const scored = activeRepos
    .map((repo) => ({
      repo,
      ...scoreRepoAgainstText(repo, text),
    }))
    .sort((a, b) => b.score - a.score);

  const selectedScore = scored.find((s) => s.repo.id === selectedRepo.id);
  const strongestOther = scored.find((s) => s.repo.id !== selectedRepo.id);

  // Guard 1: Selected repo has ZERO signals while another repo has strong clear signals (>= 3)
  if (selectedScore && strongestOther && selectedScore.score === 0 && strongestOther.score >= 3) {
    return {
      mismatch: true,
      suggestedRepo: strongestOther.repo,
      mismatchReason: `Selected repository is "${formatRepoChoiceLabel(selectedRepo)}", but ticket signals (${strongestOther.matchedSignals
        .slice(0, 4)
        .join(', ')}) strongly match "${formatRepoChoiceLabel(strongestOther.repo)}". Confirm the correct target repository before A2 edits code.`,
      crossRepoWarning: false,
      involvedRepos: [selectedRepo, strongestOther.repo],
      splitSuggestion: null,
    };
  }

  // Guard 2: Ticket has strong signals across 2+ repositories (cross-repo scope)
  const strongOthers = scored.filter((s) => s.repo.id !== selectedRepo.id && s.score >= 3);
  if (selectedScore && selectedScore.score >= 2 && strongOthers.length > 0) {
    const involved = [selectedRepo, ...strongOthers.map((s) => s.repo)];
    const splitPlan = involved
      .map(
        (r, i) =>
          `${i + 1}. [${(r.role || 'repo').toUpperCase()}] ${r.fullName} (branch: ${r.defaultBranch || 'develop'})`
      )
      .join(' -> ');
    return {
      mismatch: false,
      suggestedRepo: null,
      mismatchReason: null,
      crossRepoWarning: true,
      involvedRepos: involved,
      splitSuggestion: `Cross-repo scope detected across ${involved.length} repositories. Recommended pattern: keep 1 PR per repo and create linked repo-scoped tickets in order: ${splitPlan}. Current ticket will ONLY modify "${selectedRepo.fullName}".`,
    };
  }

  return {
    mismatch: false,
    suggestedRepo: null,
    mismatchReason: null,
    crossRepoWarning: false,
    involvedRepos: [selectedRepo],
    splitSuggestion: null,
  };
}

/**
 * Parses a human's clarification response (index "1", role "web", short name, fullName, or repo ID)
 * to resolve the chosen repository on a multi-repo project.
 */
export function parseRepositorySelectionFromAnswer<T extends RoutableRepo>(
  project: (Omit<RoutableProject, 'repositories'> & { repositories: T[] }) | null | undefined,
  rawAnswer: string
): T | null {
  const answer = (rawAnswer || '').trim();
  if (!answer) return null;
  const activeRepos = getActiveRepositories(project?.repositories ?? []);
  if (activeRepos.length === 0) return null;

  // Numeric selection ("1", "2", "#2", "option 1")
  const numMatch = answer.match(/^(?:#|option\s*)?(\d+)$/i);
  if (numMatch) {
    const idx = Number(numMatch[1]) - 1;
    if (idx >= 0 && idx < activeRepos.length) {
      return activeRepos[idx];
    }
  }

  const lower = answer.toLowerCase();
  const normalized = normalizeRepoIdentifier(answer);

  // Direct ID / fullName / name / label match
  const exact = activeRepos.find(
    (r) =>
      r.id.toLowerCase() === lower ||
      normalizeRepoIdentifier(r.fullName) === normalized ||
      r.name.toLowerCase() === lower ||
      (r.label && r.label.toLowerCase() === lower)
  );
  if (exact) return exact;

  // Substring match against fullName / name / role / routingTags (only if unique!)
  const partial = activeRepos.filter(
    (r) =>
      lower.includes(r.fullName.toLowerCase()) ||
      (r.name.length >= 3 && containsWholePhrase(lower, r.name)) ||
      (r.role && r.role !== 'other' && containsWholePhrase(lower, r.role)) ||
      (r.label && r.label.length >= 3 && containsWholePhrase(lower, r.label)) ||
      (r.routingTags || []).some((t) => t.length >= 2 && containsWholePhrase(lower, t))
  );
  if (partial.length === 1) {
    return partial[0];
  }

  return null;
}

export function buildMultiRepoClarificationQuestion(
  candidates: RoutableRepo[],
  mode: 'missing' | 'mismatch',
  mismatchDetail?: string
): ClarificationQuestion {
  const options = candidates.map((repo) => formatRepoChoiceLabel(repo));
  const choices = options.map((opt, idx) => `(${idx + 1}) ${opt}`).join(' | ');
  if (mode === 'mismatch') {
    return {
      id: 'Q_TARGET_REPO',
      number: 1,
      question: `Repository mismatch warning: ${mismatchDetail || 'Selected repo does not match ticket signals.'} Please confirm which repository should be modified: ${choices}`,
      category: 'scope',
      suggested_options: options,
      needs_reference: 'none',
      reason: 'Prevents Agent A2 from committing changes into the wrong repository in a multi-repo project.',
    };
  }
  return {
    id: 'Q_TARGET_REPO',
    number: 1,
    question: `This project has multiple repositories. Which repository should this ticket modify? ${choices}`,
    category: 'scope',
    suggested_options: options,
    needs_reference: 'none',
    reason: 'Explicit target repository confirmation is mandatory before A1/A2 scans or modifies code on multi-repo projects.',
  };
}
