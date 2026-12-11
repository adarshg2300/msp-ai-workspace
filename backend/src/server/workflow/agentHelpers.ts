import type { FileChange } from '@/domain/contracts/schemas';
import type { TicketCategory } from '@/domain/models/types';
import {
  extractLocalImportsFromContent,
  fetchRepoFileContent,
  findMatchingRepoFiles,
  isSafeRepoPath,
  listRepoFilesWithFallback,
  selectCompactRepoTree,
  selectKeyRepoContextFiles,
  type RepoFileContent,
} from '@/server/github/gitExecutor';

export type JsonExtractionResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; reason: string };

function extractBalancedJsonObject(text: string): { jsonSlice: string | null; unclosed: boolean } {
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start !== -1) {
          return { jsonSlice: text.slice(start, i + 1), unclosed: false };
        }
      }
    }
  }

  return { jsonSlice: null, unclosed: start !== -1 && (depth > 0 || inString) };
}

/**
 * Robustly extracts a JSON object from LLM responses, handling outer markdown fences
 * even when code strings inside the JSON contain backticks, and detects truncated JSON.
 */
export function extractJsonObject(raw: string): JsonExtractionResult {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    return { ok: false, reason: 'Empty response from AI provider' };
  }

  const tryParse = (candidate: string): Record<string, unknown> | null => {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // try trailing comma cleanup
      try {
        const cleaned = candidate.replace(/,\s*([}\]])/g, '$1');
        const parsed = JSON.parse(cleaned) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
    return null;
  };

  const direct = tryParse(trimmed);
  if (direct) return { ok: true, data: direct };

  // Strip only the OUTER markdown code fence (last closing fence, not first inner fence)
  let candidate = trimmed;
  const openFence = candidate.match(/^```(?:json)?\s*\r?\n?/i);
  if (openFence) {
    candidate = candidate.slice(openFence[0].length);
    const lastFenceIdx = candidate.lastIndexOf('```');
    if (lastFenceIdx !== -1) {
      candidate = candidate.slice(0, lastFenceIdx).trim();
    }
    const unfenced = tryParse(candidate);
    if (unfenced) return { ok: true, data: unfenced };
  }

  const balanced = extractBalancedJsonObject(candidate);
  if (balanced.jsonSlice) {
    const parsedBalanced = tryParse(balanced.jsonSlice);
    if (parsedBalanced) return { ok: true, data: parsedBalanced };
    return { ok: false, reason: 'JSON syntax error inside response object' };
  }

  return {
    ok: false,
    reason: balanced.unclosed
      ? 'Truncated JSON response (unclosed brace or string, likely hit output token limit)'
      : 'No JSON object found in AI response',
  };
}

export function isDocumentationPath(filePath: string): boolean {
  const normalized = filePath.trim().replace(/^\/+/, '').toLowerCase();
  return (
    normalized.startsWith('docs/ai-changes/') ||
    /\.(md|mdx|txt|rst)$/i.test(normalized)
  );
}

const STUB_PLACEHOLDER_PATTERNS = [
  /\/\/\s*\.\.\.\s*(?:existing|rest\s+of|remaining|other|unchanged)/i,
  /\/\*\s*\.\.\.\s*(?:existing|rest\s+of|remaining|other|unchanged)/i,
  /#\s*\.\.\.\s*(?:existing|rest\s+of|remaining|other|unchanged)/i,
];

/**
 * Detects unsafe full-file replacements where an LLM replaced an existing file
 * with placeholder comments or severely truncated content.
 */
export function detectUnsafeFullFileOverwrite(
  oldContent: string,
  newContent: string
): string | null {
  if (!oldContent) return null;
  const oldLines = oldContent.split('\n').length;
  const newLines = newContent.split('\n').length;

  for (const pat of STUB_PLACEHOLDER_PATTERNS) {
    if (pat.test(newContent) && !pat.test(oldContent)) {
      return 'Full-file replacement contains placeholder truncation comment (e.g. "// ... existing code")';
    }
  }

  if (oldLines > 35 && newLines < Math.max(8, Math.floor(oldLines * 0.3))) {
    return `Full-file replacement shrank file from ${oldLines} lines to ${newLines} lines without using targeted patches`;
  }

  return null;
}

export interface RepoContextLoadResult {
  repoFiles: string[];
  resolvedRef: string;
  treeError?: string;
  compactTree: string[];
  matchedPaths: string[];
  fetchedFiles: RepoFileContent[];
}

/**
 * Loads the repository tree (with fallback refs) and intelligently fetches:
 * 1. Explicit priority paths (from A1 or ticket)
 * 2. Plain-English QA keyword-matched files
 * 3. Project config / entry / styling files (package.json, next.config.*, layout, globals.css)
 * 4. 1-hop static local imports discovered inside fetched files (e.g., `@/data/profile`, `./Icons`)
 * 5. Remaining source files on small repos so agents have complete architecture visibility
 */
export async function loadRepoContextForTicket(params: {
  repoName: string;
  candidateRefs: string[];
  githubToken: string;
  searchHintText: string;
  priorityPaths?: string[];
  maxFiles?: number;
  maxTotalChars?: number;
  perFileCharsCap?: number;
  maxTreeEntries?: number;
  concurrency?: number;
  onProgress?: (phase: string) => void;
}): Promise<RepoContextLoadResult> {
  const maxFiles = params.maxFiles ?? 12;
  const maxTotalChars = params.maxTotalChars ?? 60_000;
  const perFileCharsCap = params.perFileCharsCap ?? 16_000;
  const maxTreeEntries = params.maxTreeEntries ?? 240;
  const concurrency = Math.min(Math.max(1, params.concurrency ?? 5), 8);

  if (!params.githubToken || !params.repoName.includes('/')) {
    return {
      repoFiles: [],
      resolvedRef: params.candidateRefs[0] || '',
      compactTree: [],
      matchedPaths: [],
      fetchedFiles: [],
    };
  }

  params.onProgress?.('Scanning repository file tree...');
  const treeRes = await listRepoFilesWithFallback(
    params.repoName,
    params.candidateRefs,
    params.githubToken
  );
  const repoFiles = treeRes.files;
  const resolvedRef = treeRes.resolvedRef || params.candidateRefs[0] || 'develop';
  const compactTree = selectCompactRepoTree(repoFiles, maxTreeEntries);

  if (repoFiles.length === 0) {
    return {
      repoFiles,
      resolvedRef,
      treeError: treeRes.error,
      compactTree,
      matchedPaths: [],
      fetchedFiles: [],
    };
  }

  const existingSet = new Set(repoFiles);
  const validPriorityPaths = (params.priorityPaths || []).filter(
    (p) => existingSet.has(p) && isSafeRepoPath(p)
  );
  const keywordMatched = findMatchingRepoFiles(
    repoFiles,
    params.searchHintText,
    6,
    validPriorityPaths
  );
  const keyContextFiles = selectKeyRepoContextFiles(repoFiles);

  const queue: string[] = [];
  const queuedSet = new Set<string>();
  const enqueue = (filePath: string, front = false): void => {
    if (!existingSet.has(filePath) || !isSafeRepoPath(filePath) || queuedSet.has(filePath)) return;
    queuedSet.add(filePath);
    if (front) queue.unshift(filePath);
    else queue.push(filePath);
  };

  for (const p of validPriorityPaths) enqueue(p);
  for (const p of keywordMatched) enqueue(p);
  for (const p of keyContextFiles) enqueue(p);

  // On compact repositories (<= 35 source files), include remaining source files so agents never miss context
  const compactSourceFiles = compactTree.filter(
    (p) => /\.(tsx|ts|jsx|js|mjs|css|scss|py|go|java|kt)$/i.test(p)
  );
  if (compactSourceFiles.length <= 35) {
    for (const p of compactSourceFiles) enqueue(p);
  }

  const fetchedFiles: RepoFileContent[] = [];
  const fetchedSet = new Set<string>();
  let totalChars = 0;

  while (queue.length > 0 && fetchedFiles.length < maxFiles && totalChars < maxTotalChars) {
    const remainingSlots = maxFiles - fetchedFiles.length;
    const batchSize = Math.min(concurrency, remainingSlots);
    const batchPaths: string[] = [];
    while (batchPaths.length < batchSize && queue.length > 0) {
      const nextPath = queue.shift()!;
      if (!fetchedSet.has(nextPath)) {
        batchPaths.push(nextPath);
      }
    }
    if (batchPaths.length === 0) break;

    params.onProgress?.(
      `Reading ${batchPaths.length} repository file${batchPaths.length > 1 ? 's' : ''} (${fetchedFiles.length}/${Math.min(maxFiles, fetchedFiles.length + batchPaths.length + queue.length)})...`
    );

    const results = await Promise.all(
      batchPaths.map((filePath) =>
        fetchRepoFileContent(params.repoName, filePath, resolvedRef, params.githubToken)
      )
    );

    const discoveredImports: string[] = [];
    for (const fc of results) {
      if (!fc || fetchedSet.has(fc.path)) continue;
      if (fetchedFiles.length >= maxFiles || totalChars >= maxTotalChars) break;

      fetchedSet.add(fc.path);
      fetchedFiles.push(fc);
      totalChars += Math.min(fc.content.length, perFileCharsCap);

      // Follow 1-hop static local imports (put ahead of generic fallback files)
      const localImports = extractLocalImportsFromContent(fc.path, fc.content, repoFiles);
      for (const imp of localImports) {
        if (!fetchedSet.has(imp) && !queuedSet.has(imp)) {
          discoveredImports.push(imp);
        }
      }
    }

    for (let idx = discoveredImports.length - 1; idx >= 0; idx--) {
      enqueue(discoveredImports[idx], true);
    }
  }

  return {
    repoFiles,
    resolvedRef,
    treeError: treeRes.error,
    compactTree,
    matchedPaths: keywordMatched,
    fetchedFiles,
  };
}

export function validateImplementationArtifacts(params: {
  filesChanged: FileChange[];
  ticketCategory: TicketCategory | string;
  aiActive: boolean;
  fileContents?: Array<{ path: string; content: string }>;
}): { valid: boolean; issues: string[] } {
  const issues: string[] = [];
  const isDocTask = params.ticketCategory === 'Documentation task';

  if (params.aiActive && !isDocTask) {
    const codeFiles = params.filesChanged.filter((f) => !isDocumentationPath(f.path));
    if (codeFiles.length === 0) {
      issues.push(
        'Missing source code implementation: diff contains no code/config changes (only documentation or empty diff).'
      );
    }
  }

  for (const file of params.fileContents || []) {
    if (file.path.toLowerCase().endsWith('.json')) {
      try {
        JSON.parse(file.content);
      } catch (err) {
        issues.push(
          `Invalid JSON syntax in ${file.path}: ${err instanceof Error ? err.message : 'parse error'}`
        );
      }
    }
    for (const pat of STUB_PLACEHOLDER_PATTERNS) {
      if (pat.test(file.content)) {
        issues.push(`Unfinished stub placeholder detected in ${file.path}`);
        break;
      }
    }
  }

  return {
    valid: issues.length === 0,
    issues,
  };
}
