import crypto from 'node:crypto';
import type { RepoFileContent } from '@/server/github/gitExecutor';
import { normalizeGithubRepoSlug } from '@/server/github/gitExecutor';

export interface IndexedFileSummary {
  path: string;
  summary: string;
  exports: string[];
  routes: string[];
  tables: string[];
  lineCount: number;
  skeletonHash: string;
  updatedAt: string;
}

export interface RepoIndexSnapshot {
  projectId: string;
  repositoryName: string;
  branch: string;
  lastIndexedSha: string;
  frameworkSummary: string;
  architectureBlueprint: string;
  fileSummaries: Record<string, IndexedFileSummary>;
  totalFiles: number;
  indexedFiles: number;
  deltaUpdatesCount: number;
  tokensSavedEstimate: number;
  updatedAt: string;
}

const ROUTE_REGEXES = [
  /\b(?:app|router)\.(get|post|put|patch|delete)\s*\(\s*['"`]([^'"`]+)['"`]/gi,
  /export\s+async\s+function\s+(GET|POST|PUT|PATCH|DELETE)\b/g,
  /pathname\s*===?\s*['"`](\/api\/[^'"`]+)['"`]/g,
  /@(?:Get|Post|Put|Patch|Delete|RequestMapping)\s*\(\s*['"`]?([^'"`\)]+)['"`]?\s*\)/g,
];

const EXPORT_REGEXES = [
  /export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|interface|type|enum)\s+([A-Za-z0-9_]+)/g,
  /^\s*def\s+([A-Za-z0-9_]+)\s*\(/gm,
  /^\s*class\s+([A-Za-z0-9_]+)/gm,
  /^\s*func\s+(?:\([^)]*\)\s*)?([A-Z][A-Za-z0-9_]*)\s*\(/gm,
];

const SQL_TABLE_REGEX = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([A-Za-z0-9_.]+)["`]?/gi;

function uniqueTop(items: string[], max: number): string[] {
  return Array.from(new Set(items.filter(Boolean))).slice(0, max);
}

/**
 * Extracts a compact structural skeleton (~70-85% fewer tokens than raw code)
 * preserving imports, exported symbols, API routes, types/interfaces, and DB tables.
 * Uses 0 LLM tokens.
 */
export function extractFileSkeleton(
  filePath: string,
  content: string,
  maxChars = 1200
): {
  skeleton: string;
  exports: string[];
  routes: string[];
  tables: string[];
  lineCount: number;
  charsSaved: number;
} {
  const lines = (content || '').split('\n');
  const lineCount = lines.length;

  const exportsFound: string[] = [];
  for (const re of EXPORT_REGEXES) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      if (m[1]) exportsFound.push(m[1]);
    }
  }

  const routesFound: string[] = [];
  for (const re of ROUTE_REGEXES) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      if (m[2]) routesFound.push(`${m[1].toUpperCase()} ${m[2]}`);
      else if (m[1]) routesFound.push(m[1]);
    }
  }

  const tablesFound: string[] = [];
  SQL_TABLE_REGEX.lastIndex = 0;
  let tm: RegExpExecArray | null;
  while ((tm = SQL_TABLE_REGEX.exec(content)) !== null) {
    if (tm[1]) tablesFound.push(tm[1]);
  }

  const exports = uniqueTop(exportsFound, 14);
  const routes = uniqueTop(routesFound, 12);
  const tables = uniqueTop(tablesFound, 12);

  // For package.json, keep dependencies & scripts only
  if (filePath.endsWith('package.json')) {
    try {
      const pkg = JSON.parse(content) as {
        name?: string;
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const compact = JSON.stringify(
        {
          name: pkg.name,
          scripts: pkg.scripts,
          dependencies: Object.keys(pkg.dependencies || {}),
          devDependencies: Object.keys(pkg.devDependencies || {}),
        },
        null,
        2
      ).slice(0, maxChars);
      return {
        skeleton: compact,
        exports,
        routes,
        tables,
        lineCount,
        charsSaved: Math.max(0, content.length - compact.length),
      };
    } catch {
      // fall through
    }
  }

  // Keep structural lines: imports, exports, signatures, routes, interfaces, schemas, SQL tables
  const structuralLines: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) continue;
    const isStructural =
      /^import\s+/.test(trimmed) ||
      /^export\s+/.test(trimmed) ||
      /^(?:async\s+)?function\s+/.test(trimmed) ||
      /^(?:interface|type|enum|class)\s+/.test(trimmed) ||
      /^(?:def|class|func|struct|CREATE TABLE|ALTER TABLE)\b/i.test(trimmed) ||
      /\.(?:get|post|put|patch|delete)\s*\(/i.test(trimmed) ||
      /pathname\s*===?/.test(trimmed) ||
      /Schema\s*=\s*z\.object/.test(trimmed);

    if (isStructural) {
      structuralLines.push(`${i + 1}: ${trimmed.slice(0, 140)}`);
    }
  }

  const headerParts: string[] = [];
  if (exports.length > 0) headerParts.push(`Exports: ${exports.join(', ')}`);
  if (routes.length > 0) headerParts.push(`Routes: ${routes.join(', ')}`);
  if (tables.length > 0) headerParts.push(`Tables: ${tables.join(', ')}`);

  let skeleton = [
    headerParts.length > 0 ? `// ${headerParts.join(' | ')}` : '',
    structuralLines.join('\n'),
  ]
    .filter(Boolean)
    .join('\n');

  if (!skeleton.trim()) {
    skeleton = content.slice(0, maxChars);
  } else if (skeleton.length > maxChars) {
    skeleton = `${skeleton.slice(0, maxChars - 24)}\n// ... skeleton trimmed`;
  }

  return {
    skeleton,
    exports,
    routes,
    tables,
    lineCount,
    charsSaved: Math.max(0, content.length - skeleton.length),
  };
}

export function summarizeIndexedFile(filePath: string, content: string): IndexedFileSummary {
  const sk = extractFileSkeleton(filePath, content, 600);
  const parts: string[] = [`${sk.lineCount}L`];
  if (sk.routes.length > 0) parts.push(`routes=[${sk.routes.slice(0, 4).join(', ')}]`);
  if (sk.tables.length > 0) parts.push(`tables=[${sk.tables.slice(0, 4).join(', ')}]`);
  if (sk.exports.length > 0) parts.push(`exports=[${sk.exports.slice(0, 5).join(', ')}]`);
  const summary = parts.join(' · ');
  const skeletonHash = crypto.createHash('sha1').update(sk.skeleton).digest('hex').slice(0, 12);

  return {
    path: filePath,
    summary,
    exports: sk.exports,
    routes: sk.routes,
    tables: sk.tables,
    lineCount: sk.lineCount,
    skeletonHash,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Infers framework, folder conventions, and backend/frontend structure deterministically (0 LLM tokens).
 */
export function buildArchitectureBlueprint(params: {
  repoName: string;
  branch: string;
  repoFiles: string[];
  fileSummaries: Record<string, IndexedFileSummary>;
  packageJsonContents?: string[];
}): { frameworkSummary: string; blueprint: string } {
  const files = params.repoFiles;
  const frameworks: string[] = [];

  for (const rawPkg of params.packageJsonContents || []) {
    try {
      const pkg = JSON.parse(rawPkg) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      if (allDeps.next) frameworks.push(`Next.js ${allDeps.next}`);
      else if (allDeps.react) frameworks.push(`React ${allDeps.react}`);
      if (allDeps.express) frameworks.push('Express');
      if (allDeps.fastify) frameworks.push('Fastify');
      if (allDeps['@nestjs/core']) frameworks.push('NestJS');
      if (allDeps.pg || allDeps.prisma || allDeps['@prisma/client']) frameworks.push('PostgreSQL');
      if (allDeps.mongoose || allDeps.mongodb) frameworks.push('MongoDB');
      if (allDeps.zod) frameworks.push('Zod');
      if (allDeps.tailwindcss) frameworks.push('TailwindCSS');
      if (allDeps.vitest) frameworks.push('Vitest');
      if (allDeps.jest) frameworks.push('Jest');
    } catch {
      // ignore invalid package.json
    }
  }

  if (files.some((f) => f.endsWith('.py'))) frameworks.push('Python');
  if (files.some((f) => f.endsWith('go.mod'))) frameworks.push('Go');
  if (files.some((f) => f.endsWith('pom.xml') || f.endsWith('build.gradle'))) frameworks.push('Java/JVM');
  if (files.some((f) => /src\/app\/.*page\.(tsx|jsx|ts|js)$/.test(f))) {
    frameworks.push('Next.js App Router');
  } else if (files.some((f) => /pages\/.*\.(tsx|jsx)$/.test(f))) {
    frameworks.push('Pages Router');
  }

  const topDirs = uniqueTop(
    files
      .map((f) => {
        const segs = f.split('/');
        return segs.length > 1 ? segs.slice(0, 2).join('/') : segs[0];
      })
      .filter((d) => !d.startsWith('.')),
    16
  );

  const routeFiles = files.filter((f) => /(?:routes?|controllers?|api\/|endpoints?)/i.test(f)).slice(0, 12);
  const schemaFiles = files.filter((f) => /(?:migrations?|\.sql$|schema|models?\/|prisma)/i.test(f)).slice(0, 8);
  const allTables = uniqueTop(
    Object.values(params.fileSummaries).flatMap((s) => s.tables),
    15
  );
  const allRoutes = uniqueTop(
    Object.values(params.fileSummaries).flatMap((s) => s.routes),
    15
  );

  const frameworkSummary = uniqueTop(frameworks, 10).join(', ') || 'General Repository';

  const lines: string[] = [
    `Repo: ${params.repoName || 'workspace'}@${params.branch} (${files.length} files)`,
    `Stack: ${frameworkSummary}`,
    topDirs.length > 0 ? `Key Folders: ${topDirs.join(', ')}` : '',
    routeFiles.length > 0 ? `Backend/API Paths: ${routeFiles.join(', ')}` : '',
    schemaFiles.length > 0 ? `Schema/Model Paths: ${schemaFiles.join(', ')}` : '',
    allTables.length > 0 ? `Known DB Tables: ${allTables.join(', ')}` : '',
    allRoutes.length > 0 ? `Known Endpoints: ${allRoutes.join(', ')}` : '',
  ].filter(Boolean);

  const topSummaries = Object.values(params.fileSummaries)
    .slice(0, 14)
    .map((s) => `- ${s.path}: ${s.summary}`);

  if (topSummaries.length > 0) {
    lines.push('Indexed Module Summaries:');
    lines.push(...topSummaries);
  }

  return {
    frameworkSummary,
    blueprint: lines.join('\n').slice(0, 2200),
  };
}

/**
 * Fetches only the list of files changed between two SHAs on GitHub/GitLab so
 * the repo index performs O(changed_files) delta refreshes instead of re-scanning everything.
 */
export async function fetchDeltaChangedPaths(params: {
  repoName: string;
  baseSha: string;
  headSha: string;
  token: string;
  gitProvider: 'github' | 'gitlab';
  gitlabBaseUrl?: string;
}): Promise<string[] | null> {
  if (!params.token || !params.baseSha || !params.headSha || params.baseSha === params.headSha) {
    return [];
  }
  try {
    if (params.gitProvider === 'gitlab') {
      const base = (params.gitlabBaseUrl || 'https://gitlab.com').replace(/\/+$/, '');
      const encoded = encodeURIComponent(params.repoName);
      const res = await fetch(
        `${base}/api/v4/projects/${encoded}/repository/compare?from=${encodeURIComponent(params.baseSha)}&to=${encodeURIComponent(params.headSha)}`,
        {
          headers: { 'PRIVATE-TOKEN': params.token },
          signal:
            typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
              ? AbortSignal.timeout(4000)
              : undefined,
        }
      );
      if (!res.ok) return null;
      const json = (await res.json()) as { diffs?: Array<{ new_path?: string; old_path?: string }> };
      return uniqueTop(
        (json.diffs || []).map((d) => d.new_path || d.old_path || '').filter(Boolean),
        40
      );
    }

    const slug = normalizeGithubRepoSlug(params.repoName);
    if (!slug) return null;
    const res = await fetch(
      `https://api.github.com/repos/${slug}/compare/${encodeURIComponent(params.baseSha)}...${encodeURIComponent(params.headSha)}`,
      {
        headers: {
          Authorization: `Bearer ${params.token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'msp-ai-workspace',
        },
        signal:
          typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(4000)
            : undefined,
      }
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { files?: Array<{ filename?: string }> };
    return uniqueTop((json.files || []).map((f) => f.filename || '').filter(Boolean), 40);
  } catch {
    return null;
  }
}

/**
 * Formats fetched repository files for A1 using full code for the top primary target files
 * and compact structural skeletons for secondary context files (~70% token reduction).
 */
export function formatTokenOptimizedRepoFilesForA1(
  files: RepoFileContent[],
  options?: {
    fullFileCount?: number;
    primaryCharLimit?: number;
    skeletonCharLimit?: number;
  }
): { formatted: string; estimatedTokensSaved: number; skeletonCount: number } {
  if (files.length === 0) {
    return {
      formatted:
        'No existing file content matched automatically; use the Repository Blueprint & Files list below to specify exact repo paths.',
      estimatedTokensSaved: 0,
      skeletonCount: 0,
    };
  }

  const fullFileCount = options?.fullFileCount ?? 3;
  const primaryCharLimit = options?.primaryCharLimit ?? 4500;
  const skeletonCharLimit = options?.skeletonCharLimit ?? 1100;

  let charsSavedTotal = 0;
  let skeletonCount = 0;

  const blocks = files.map((f, idx) => {
    const lineCount = f.content.split('\n').length;
    // Keep top primary files and small files (< 1400 chars) in full; skeletonize larger secondary files
    const useSkeleton = idx >= fullFileCount && f.content.length > 1400;
    if (useSkeleton) {
      skeletonCount += 1;
      const sk = extractFileSkeleton(f.path, f.content, skeletonCharLimit);
      charsSavedTotal += Math.max(0, Math.min(f.content.length, primaryCharLimit) - sk.skeleton.length);
      return `--- FILE SKELETON: ${f.path} (${lineCount} lines, compressed for token efficiency) ---\n${sk.skeleton}\n--- END SKELETON: ${f.path} ---`;
    }

    const truncated = f.content.length > primaryCharLimit;
    const body = truncated
      ? `${f.content.slice(0, primaryCharLimit)}\n/* ... truncated (${f.content.length - primaryCharLimit} more chars) ... */`
      : f.content;
    return `--- FILE: ${f.path} (${lineCount} lines) ---\n${body}\n--- END FILE: ${f.path} ---`;
  });

  return {
    formatted: blocks.join('\n\n'),
    estimatedTokensSaved: Math.round(charsSavedTotal / 4),
    skeletonCount,
  };
}
