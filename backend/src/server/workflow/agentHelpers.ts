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
import {
  fetchGitlabRepoFileContent,
  listGitlabRepoFilesWithFallback,
} from '@/server/gitlab/gitlabExecutor';

export type JsonExtractionResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; reason: string };

function extractAllBalancedJsonObjects(text: string): { slices: string[]; unclosed: boolean } {
  const slices: string[] = [];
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
          slices.push(text.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }

  return { slices, unclosed: start !== -1 && (depth > 0 || inString) };
}

const VALID_SIMPLE_JSON_ESCAPES = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't']);
const HEX_4_RE = /^[0-9a-fA-F]{4}$/;

/**
 * Safely repairs common LLM JSON formatting issues without corrupting code strings:
 * - Escapes raw unescaped control chars (\n, \r, \t, <0x20) inside strings
 * - Doubles invalid backslash escapes inside strings (\', \`, \$, \s, \d, \w, \., etc.)
 * - Strips JS-style // and /* comments ONLY outside strings
 * - Removes trailing commas before } or ] ONLY outside strings
 */
function sanitizeJsonCandidate(input: string): string {
  const out: string[] = [];
  let inString = false;
  const len = input.length;

  for (let i = 0; i < len; i++) {
    const ch = input[i];

    if (inString) {
      if (ch === '\\') {
        const next = input[i + 1];
        if (next === undefined) {
          out.push('\\\\');
          continue;
        }
        if (VALID_SIMPLE_JSON_ESCAPES.has(next)) {
          out.push('\\', next);
          i += 1;
          continue;
        }
        if (next === 'u' && HEX_4_RE.test(input.slice(i + 2, i + 6))) {
          out.push(input.slice(i, i + 6));
          i += 5;
          continue;
        }
        // Invalid JSON escape (e.g. \', \`, \$, \s, \d, \w, \., malformed \u) -> double the backslash
        out.push('\\\\');
        continue;
      }

      if (ch === '"') {
        inString = false;
        out.push(ch);
        continue;
      }

      const code = ch.charCodeAt(0);
      if (ch === '\n') {
        out.push('\\n');
      } else if (ch === '\r') {
        out.push('\\r');
      } else if (ch === '\t') {
        out.push('\\t');
      } else if (code < 0x20) {
        out.push(`\\u${code.toString(16).padStart(4, '0')}`);
      } else {
        out.push(ch);
      }
      continue;
    }

    // Outside strings
    if (ch === '"') {
      inString = true;
      out.push(ch);
      continue;
    }

    // Strip single-line // comments outside strings
    if (ch === '/' && input[i + 1] === '/') {
      i += 2;
      while (i < len && input[i] !== '\n' && input[i] !== '\r') i += 1;
      if (i < len) out.push(input[i]);
      continue;
    }

    // Strip block /* ... */ comments outside strings
    if (ch === '/' && input[i + 1] === '*') {
      i += 2;
      while (i < len - 1 && !(input[i] === '*' && input[i + 1] === '/')) i += 1;
      i += 1;
      continue;
    }

    // Skip trailing commas before } or ] outside strings
    if (ch === ',') {
      let j = i + 1;
      while (j < len) {
        const w = input[j];
        if (w === ' ' || w === '\t' || w === '\r' || w === '\n') {
          j += 1;
          continue;
        }
        if (w === '/' && input[j + 1] === '/') {
          j += 2;
          while (j < len && input[j] !== '\n' && input[j] !== '\r') j += 1;
          continue;
        }
        if (w === '/' && input[j + 1] === '*') {
          j += 2;
          while (j < len - 1 && !(input[j] === '*' && input[j + 1] === '/')) j += 1;
          j += 2;
          continue;
        }
        break;
      }
      if (j < len && (input[j] === '}' || input[j] === ']')) {
        continue;
      }
    }

    out.push(ch);
  }

  return out.join('');
}

function skipWs(text: string, from: number): number {
  let j = from;
  while (j < text.length) {
    const ch = text[j];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      j += 1;
    } else {
      break;
    }
  }
  return j;
}

function isValidPostClosingBrace(text: string, braceIdx: number): boolean {
  const after = skipWs(text, braceIdx + 1);
  if (after >= text.length) return true;
  const ch = text[after];
  return ch === ',' || ch === '}' || ch === ']';
}

function looksLikeObjectKeyAt(text: string, quoteIdx: number): boolean {
  if (text[quoteIdx] !== '"') return false;
  let k = quoteIdx + 1;
  while (k < text.length) {
    const ch = text[k];
    if (ch === '\\') {
      k += 2;
      continue;
    }
    if (ch === '\n' || ch === '\r') return false;
    if (ch === '"') {
      const afterKey = skipWs(text, k + 1);
      return text[afterKey] === ':';
    }
    k += 1;
  }
  return false;
}

function looksLikeJsonValueStart(text: string, idx: number): boolean {
  if (idx >= text.length) return false;
  const ch = text[idx];
  if (ch === '"' || ch === '{' || ch === '[' || ch === '-' || (ch >= '0' && ch <= '9')) {
    return true;
  }
  return (
    text.startsWith('true', idx) ||
    text.startsWith('false', idx) ||
    text.startsWith('null', idx)
  );
}

/**
 * Fallback repair pass for LLM code-in-JSON outputs where interior double quotes
 * (e.g., JSX `className="card"` or `import Link from "next/link"`) were left unescaped.
 * Uses container-aware lookahead so only non-closing quotes inside string values are escaped.
 */
function repairUnescapedInteriorQuotes(input: string): string {
  type Container =
    | { kind: 'object'; phase: 'key_or_end' | 'colon' | 'value' | 'comma_or_end' }
    | { kind: 'array'; phase: 'value_or_end' | 'comma_or_end' };

  const stack: Container[] = [];
  const out: string[] = [];
  const len = input.length;
  let i = 0;

  while (i < len) {
    const ch = input[i];
    const top = stack[stack.length - 1];

    if (ch === '"') {
      const isKey = top?.kind === 'object' && top.phase === 'key_or_end';
      const isObjVal = top?.kind === 'object' && top.phase === 'value';
      const isArrVal = top?.kind === 'array' && top.phase === 'value_or_end';

      out.push('"');
      i += 1;

      while (i < len) {
        const sCh = input[i];
        if (sCh === '\\') {
          const next = input[i + 1];
          if (next === undefined) {
            out.push('\\\\');
            i += 1;
            break;
          }
          if (VALID_SIMPLE_JSON_ESCAPES.has(next)) {
            out.push('\\', next);
            i += 2;
            continue;
          }
          if (next === 'u' && HEX_4_RE.test(input.slice(i + 2, i + 6))) {
            out.push(input.slice(i, i + 6));
            i += 6;
            continue;
          }
          out.push('\\\\');
          i += 1;
          continue;
        }

        if (sCh === '"') {
          const nextIdx = skipWs(input, i + 1);
          const nextCh = input[nextIdx];
          let isClosing = false;

          if (isKey) {
            isClosing = nextCh === ':';
          } else if (isObjVal) {
            if (nextIdx >= len) {
              isClosing = true;
            } else if (nextCh === '}' && isValidPostClosingBrace(input, nextIdx)) {
              isClosing = true;
            } else if (nextCh === ',') {
              const afterComma = skipWs(input, nextIdx + 1);
              isClosing =
                (input[afterComma] === '}' && isValidPostClosingBrace(input, afterComma)) ||
                looksLikeObjectKeyAt(input, afterComma);
            }
          } else if (isArrVal) {
            if (nextIdx >= len) {
              isClosing = true;
            } else if (nextCh === ']' && isValidPostClosingBrace(input, nextIdx)) {
              isClosing = true;
            } else if (nextCh === ',') {
              const afterComma = skipWs(input, nextIdx + 1);
              isClosing =
                (input[afterComma] === ']' && isValidPostClosingBrace(input, afterComma)) ||
                looksLikeJsonValueStart(input, afterComma);
            }
          } else {
            isClosing =
              nextIdx >= len || nextCh === ',' || nextCh === '}' || nextCh === ']' || nextCh === ':';
          }

          if (isClosing) {
            out.push('"');
            i += 1;
            break;
          }
          out.push('\\"');
          i += 1;
          continue;
        }

        const code = sCh.charCodeAt(0);
        if (sCh === '\n') out.push('\\n');
        else if (sCh === '\r') out.push('\\r');
        else if (sCh === '\t') out.push('\\t');
        else if (code < 0x20) out.push(`\\u${code.toString(16).padStart(4, '0')}`);
        else out.push(sCh);
        i += 1;
      }

      if (top) {
        if (top.kind === 'object') {
          top.phase = isKey ? 'colon' : 'comma_or_end';
        } else {
          top.phase = 'comma_or_end';
        }
      }
      continue;
    }

    if (ch === '{') {
      if (top) {
        if (top.kind === 'object' && top.phase === 'value') top.phase = 'comma_or_end';
        else if (top.kind === 'array' && top.phase === 'value_or_end') top.phase = 'comma_or_end';
      }
      stack.push({ kind: 'object', phase: 'key_or_end' });
    } else if (ch === '[') {
      if (top) {
        if (top.kind === 'object' && top.phase === 'value') top.phase = 'comma_or_end';
        else if (top.kind === 'array' && top.phase === 'value_or_end') top.phase = 'comma_or_end';
      }
      stack.push({ kind: 'array', phase: 'value_or_end' });
    } else if (ch === '}' || ch === ']') {
      stack.pop();
    } else if (ch === ':' && top?.kind === 'object') {
      top.phase = 'value';
    } else if (ch === ',' && top) {
      top.phase = top.kind === 'object' ? 'key_or_end' : 'value_or_end';
    } else if (
      top &&
      ch !== ' ' &&
      ch !== '\t' &&
      ch !== '\r' &&
      ch !== '\n' &&
      ((top.kind === 'object' && top.phase === 'value') ||
        (top.kind === 'array' && top.phase === 'value_or_end'))
    ) {
      top.phase = 'comma_or_end';
    }

    out.push(ch);
    i += 1;
  }

  return sanitizeJsonCandidate(out.join(''));
}

function extractFencedCandidates(text: string): string[] {
  const candidates: string[] = [];

  // 1. Fence starting at beginning (strip only OUTER fence via lastIndexOf so inner ``` stay intact)
  const leadingFence = text.match(/^```(?:json)?\s*\r?\n?/i);
  if (leadingFence) {
    let body = text.slice(leadingFence[0].length);
    const lastFenceIdx = body.lastIndexOf('```');
    if (lastFenceIdx !== -1) {
      body = body.slice(0, lastFenceIdx).trim();
    }
    if (body) candidates.push(body);
  }

  // 2. Any ```json fence anywhere after intro prose (slice to LAST closing ```)
  const jsonFenceRe = /```json\s*\r?\n?/gi;
  let m: RegExpExecArray | null;
  while ((m = jsonFenceRe.exec(text)) !== null) {
    let body = text.slice(m.index + m[0].length);
    const lastFenceIdx = body.lastIndexOf('```');
    if (lastFenceIdx !== -1) {
      body = body.slice(0, lastFenceIdx).trim();
    }
    if (body && !candidates.includes(body)) {
      candidates.push(body);
    }
  }

  return candidates;
}

/**
 * Robustly extracts a JSON object from LLM responses, handling:
 * - Outer or prose-prefixed markdown fences (even when code inside JSON contains backticks)
 * - Multiple `{...}` snippets in prose before the real JSON payload
 * - Unescaped control characters, invalid backslash escapes (\', \s, \d, \$, etc.), JS comments, trailing commas
 * - Unescaped interior double quotes in JSX/TSX/HTML code strings
 * - Accurate detection of truncated JSON (output token limit)
 */
export function extractJsonObject(raw: string): JsonExtractionResult {
  const trimmed = (raw || '').replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return { ok: false, reason: 'Empty response from AI provider' };
  }

  let lastParseError = '';

  const parsePlainObject = (jsonText: string): Record<string, unknown> | null => {
    try {
      const parsed = JSON.parse(jsonText) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch (err) {
      if (err instanceof Error) {
        lastParseError = err.message;
      }
    }
    return null;
  };

  const tryParseWithRepair = (candidate: string): Record<string, unknown> | null => {
    const clean = candidate.trim();
    if (!clean) return null;

    // Pass 1: strict JSON.parse (zero modification to already-valid JSON)
    const strict = parsePlainObject(clean);
    if (strict) return strict;

    // Pass 2: safe sanitizer (raw control chars, invalid escapes, outside-string comments & trailing commas)
    const sanitized = sanitizeJsonCandidate(clean);
    if (sanitized !== clean) {
      const repaired = parsePlainObject(sanitized);
      if (repaired) return repaired;
    }

    // Pass 3: container-aware unescaped interior quote repair (JSX/TSX attributes & string literals)
    const quoteRepaired = repairUnescapedInteriorQuotes(sanitized);
    if (quoteRepaired !== sanitized) {
      const parsedRepaired = parsePlainObject(quoteRepaired);
      if (parsedRepaired) return parsedRepaired;
    }

    return null;
  };

  // 1. Direct parse/repair
  const direct = tryParseWithRepair(trimmed);
  if (direct) return { ok: true, data: direct };

  // 2. Markdown fenced candidates (leading or after intro prose)
  const fencedCandidates = extractFencedCandidates(trimmed);
  for (const fc of fencedCandidates) {
    const parsedFence = tryParseWithRepair(fc);
    if (parsedFence) return { ok: true, data: parsedFence };
  }

  // 3. Scan ALL balanced top-level `{...}` blocks (prefer largest first so prose `{slug}` never shadows real JSON)
  const primarySearchText = fencedCandidates[0] || trimmed;
  const balanced = extractAllBalancedJsonObjects(primarySearchText);
  const sortedSlices = [...balanced.slices].sort((a, b) => b.length - a.length);
  for (const slice of sortedSlices) {
    const parsedSlice = tryParseWithRepair(slice);
    if (parsedSlice) return { ok: true, data: parsedSlice };
  }

  // 4. Fallback: slice from first `{` to last `}` (recovers when an interior unescaped quote threw off brace balance)
  const firstBrace = primarySearchText.indexOf('{');
  const lastBrace = primarySearchText.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const span = primarySearchText.slice(firstBrace, lastBrace + 1);
    const parsedSpan = tryParseWithRepair(span);
    if (parsedSpan) return { ok: true, data: parsedSpan };
  }

  if (balanced.unclosed && sortedSlices.length === 0) {
    return {
      ok: false,
      reason: 'Truncated JSON response (unclosed brace or string, likely hit output token limit)',
    };
  }

  if (sortedSlices.length > 0 || (firstBrace !== -1 && lastBrace > firstBrace)) {
    const errSuffix = lastParseError ? `: ${lastParseError.slice(0, 140)}` : '';
    return { ok: false, reason: `JSON syntax error inside response object${errSuffix}` };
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
  gitProvider?: 'github' | 'gitlab';
  gitlabBaseUrl?: string;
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
  const isGitlab = params.gitProvider === 'gitlab';
  const treeRes = isGitlab
    ? await listGitlabRepoFilesWithFallback(
        params.repoName,
        params.candidateRefs,
        params.githubToken,
        { baseUrl: params.gitlabBaseUrl }
      )
    : await listRepoFilesWithFallback(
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
        isGitlab
          ? fetchGitlabRepoFileContent(params.repoName, filePath, resolvedRef, params.githubToken, {
              baseUrl: params.gitlabBaseUrl,
            })
          : fetchRepoFileContent(params.repoName, filePath, resolvedRef, params.githubToken)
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
