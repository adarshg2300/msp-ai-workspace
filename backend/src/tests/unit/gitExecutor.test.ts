import { describe, expect, it, vi } from 'vitest';
import {
  applyFilePatches,
  buildDeterministicCommentEdit,
  executeGithubBranchCommitAndPr,
  findMatchingRepoFiles,
  listRepoBranches,
  mergeGithubPullRequestToDevelop,
  normalizeGithubRepoSlug,
  selectCompactRepoTree,
} from '@/server/github/gitExecutor';

describe('GitHub Real Execution Service (gitExecutor)', () => {
  it('fuzzy-matches repo paths even when ticket says route.js or reorders app/src', () => {
    const repoFiles = [
      'src/app/api/health/route.ts',
      'src/app/api/agents/route.ts',
      'src/app/api/tickets/route.ts',
      'src/features/dashboard/components/DashboardView.tsx',
    ];

    const match1 = findMatchingRepoFiles(
      repoFiles,
      'Add "This is for testing" comment in src/app/api/agents in route.js'
    );
    expect(match1[0]).toBe('src/app/api/agents/route.ts');

    const match2 = findMatchingRepoFiles(
      repoFiles,
      'In app/src/api/agents in route.js add the following comment. "This is for testing"'
    );
    expect(match2[0]).toBe('src/app/api/agents/route.ts');
  });

  it('builds a clean top-of-file comment edit and stays idempotent', () => {
    const file = {
      path: 'src/app/api/agents/route.ts',
      sha: 'abc123',
      content: "import { okJson } from '@/server/http/response';\nexport async function GET() {}\n",
    };

    const edit = buildDeterministicCommentEdit(
      'Add "This is for testing" comment in src/app/api/agents/route.ts on top of the file.',
      file
    );

    expect(edit).not.toBeNull();
    expect(edit!.newContent.startsWith('// This is for testing\n')).toBe(true);
    expect(edit!.newContent).toContain("import { okJson } from '@/server/http/response';");

    // Idempotent if already present
    const repeat = buildDeterministicCommentEdit('Add "This is for testing" comment', {
      ...file,
      content: edit!.newContent,
    });
    expect(repeat!.newContent).toBe(edit!.newContent);
  });

  it('creates branch off develop, commits file edit, opens PR targeting develop, and merges cleanly', async () => {
    const prevToken = process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = 'ghp_test_token';

    const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method || 'GET').toUpperCase();
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      calls.push({ method, url, body });

      if (method === 'GET' && url.endsWith('/git/ref/heads/develop')) {
        return new Response(JSON.stringify({ object: { sha: '1111111111111111111111111111111111111111' } }), {
          status: 200,
        });
      }
      if (method === 'POST' && url.endsWith('/git/refs')) {
        return new Response(JSON.stringify({ ref: 'refs/heads/ai/KAN-4-test' }), { status: 201 });
      }
      if (method === 'GET' && url.includes('/contents/src/app/api/agents/route.ts')) {
        return new Response(
          JSON.stringify({
            path: 'src/app/api/agents/route.ts',
            sha: 'blobsha123',
            encoding: 'base64',
            content: Buffer.from('export async function GET() {}\n', 'utf8').toString('base64'),
          }),
          { status: 200 }
        );
      }
      if (method === 'PUT' && url.includes('/contents/src/app/api/agents/route.ts')) {
        return new Response(
          JSON.stringify({
            commit: {
              sha: '2222222222222222222222222222222222222222',
              html_url: 'https://github.com/org/repo/commit/2222222222222222222222222222222222222222',
            },
          }),
          { status: 200 }
        );
      }
      if (method === 'GET' && url.includes('/pulls?state=open')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (method === 'POST' && url.endsWith('/pulls')) {
        return new Response(
          JSON.stringify({ number: 42, html_url: 'https://github.com/org/repo/pull/42' }),
          { status: 201 }
        );
      }
      if (method === 'GET' && url.endsWith('/pulls/42')) {
        return new Response(
          JSON.stringify({
            base: { ref: 'develop' },
            head: { ref: 'ai/KAN-4-test', sha: '2222222222222222222222222222222222222222' },
            merged: false,
            html_url: 'https://github.com/org/repo/pull/42',
          }),
          { status: 200 }
        );
      }
      if (method === 'PUT' && url.endsWith('/pulls/42/merge')) {
        return new Response(
          JSON.stringify({ sha: '3333333333333333333333333333333333333333', merged: true }),
          { status: 200 }
        );
      }
      if (method === 'DELETE' && url.includes('/git/refs/heads/')) {
        return new Response(null, { status: 204 });
      }
      return new Response('Not found', { status: 404 });
    });

    try {
      const execRes = await executeGithubBranchCommitAndPr({
        repoFullName: 'org/repo',
        branchName: 'ai/KAN-4-test',
        ticketKey: 'KAN-4',
        ticketTitle: 'Add testing comment',
        ticketDescription: 'Add "This is for testing" comment',
        edits: [
          {
            path: 'src/app/api/agents/route.ts',
            action: 'modify',
            oldContent: 'export async function GET() {}\n',
            newContent: '// This is for testing\nexport async function GET() {}\n',
            summary: 'Add testing comment',
          },
        ],
      });

      expect(execRes.ok).toBe(true);
      expect(execRes.prNumber).toBe(42);
      expect(execRes.headSha).toBe('2222222222222222222222222222222222222222');
      expect(execRes.filesCommitted).toHaveLength(1);
      expect(execRes.filesCommitted[0].added_lines).toBe(1);

      const prCall = calls.find((c) => c.method === 'POST' && c.url.endsWith('/pulls'));
      expect(prCall?.body?.base).toBe('develop');

      const mergeRes = await mergeGithubPullRequestToDevelop({
        repoFullName: 'org/repo',
        prNumber: 42,
        branchName: 'ai/KAN-4-test',
        commitTitle: 'KAN-4: Add testing comment',
      });
      expect(mergeRes.ok).toBe(true);
      expect(mergeRes.mergedSha).toBe('3333333333333333333333333333333333333333');
      expect(mergeRes.branchDeleted).toBe(true);
    } finally {
      fetchSpy.mockRestore();
      if (prevToken === undefined) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = prevToken;
    }
  });

  it('creates a NEW branch off selected working branch (staging), opens PR with rich title & description, and blocks protected master', async () => {
    const prevToken = process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = 'ghp_test_token';

    const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method || 'GET').toUpperCase();
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      calls.push({ method, url, body });

      if (method === 'GET' && url.endsWith('/git/ref/heads/staging')) {
        return new Response(JSON.stringify({ object: { sha: 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111' } }), {
          status: 200,
        });
      }
      if (method === 'POST' && url.endsWith('/git/refs')) {
        return new Response(JSON.stringify({ ref: body?.ref }), { status: 201 });
      }
      if (method === 'GET' && url.includes('/contents/docs/feature.md')) {
        return new Response('Not found', { status: 404 });
      }
      if (method === 'PUT' && url.includes('/contents/docs/feature.md')) {
        return new Response(
          JSON.stringify({
            commit: {
              sha: 'bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222',
              html_url: 'https://github.com/org/repo/commit/bbbb2222',
            },
          }),
          { status: 201 }
        );
      }
      if (method === 'GET' && url.includes('/pulls?state=open')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (method === 'POST' && url.endsWith('/pulls')) {
        return new Response(
          JSON.stringify({ number: 77, html_url: 'https://github.com/org/repo/pull/77' }),
          { status: 201 }
        );
      }
      return new Response('Not found', { status: 404 });
    });

    try {
      // Protected branch target must be strictly blocked
      const blocked = await executeGithubBranchCommitAndPr({
        repoFullName: 'org/repo',
        branchName: 'ai/KAN-99-blocked',
        baseBranch: 'main',
        protectedBranch: 'main',
        ticketKey: 'KAN-99',
        ticketTitle: 'Should fail on protected master',
        ticketDescription: 'Must never open PR targeting main',
        edits: [],
      });
      expect(blocked.ok).toBe(false);
      expect(blocked.error).toMatch(/protected/i);

      // Selected working branch (staging) creates NEW feature branch & PR with full title + description
      const okRes = await executeGithubBranchCommitAndPr({
        repoFullName: 'org/repo',
        branchName: 'ai/KAN-99-staging-feature',
        baseBranch: 'staging',
        protectedBranch: 'main',
        ticketKey: 'KAN-99',
        ticketTitle: 'Add billing export endpoint',
        ticketDescription: 'Export monthly billing ledger CSV for workspace admins.',
        expectedBehaviour: 'GET /api/billing/export returns valid CSV.',
        acceptanceCriteria: ['AC1: CSV includes header row and tenant rows'],
        specSummary: 'Scoped billing CSV export on staging branch.',
        edits: [
          {
            path: 'docs/feature.md',
            action: 'create',
            oldContent: '',
            newContent: '# Billing Export\nImplemented cleanly.\n',
            summary: 'Add billing export docs',
          },
        ],
      });

      expect(okRes.ok).toBe(true);
      expect(okRes.baseBranch).toBe('staging');
      expect(okRes.branch).toBe('ai/KAN-99-staging-feature');
      expect(okRes.prNumber).toBe(77);

      const prCall = calls.find((c) => c.method === 'POST' && c.url.endsWith('/pulls'));
      expect(prCall?.body?.base).toBe('staging');
      expect(prCall?.body?.head).toBe('ai/KAN-99-staging-feature');
      expect(prCall?.body?.title).toBe('[KAN-99] Add billing export endpoint');
      expect(String(prCall?.body?.body)).toContain('Export monthly billing ledger CSV');
      expect(String(prCall?.body?.body)).toContain('GET /api/billing/export returns valid CSV.');
      expect(String(prCall?.body?.body)).toContain('AC1: CSV includes header row');
      expect(String(prCall?.body?.body)).toContain('Target Branch:** `staging`');
      expect(String(prCall?.body?.body)).toContain('Protected Master Branch:** `main`');
    } finally {
      fetchSpy.mockRestore();
      if (prevToken === undefined) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = prevToken;
    }
  });

  it('discovers exact repo files from plain-English QA descriptions without file paths and respects A1 priorityPaths', () => {
    const repoFiles = [
      'node_modules/react/index.js',
      'public/logo.png',
      '.env.local',
      'src/features/checkout/CouponCalculator.ts',
      'src/features/checkout/CheckoutSummary.tsx',
      'src/features/auth/LoginForm.tsx',
      'src/server/billing/invoicePdf.ts',
      'README.md',
    ];

    const compact = selectCompactRepoTree(repoFiles, 20);
    expect(compact).not.toContain('node_modules/react/index.js');
    expect(compact).not.toContain('public/logo.png');
    expect(compact).not.toContain('.env.local');
    expect(compact[0]).toMatch(/^src\//);

    // QA writes plain English with NO file path at all
    const qaMatches = findMatchingRepoFiles(
      repoFiles,
      'Checkout coupon discount not applying on summary total',
      3
    );
    expect(qaMatches).toContain('src/features/checkout/CouponCalculator.ts');
    expect(qaMatches).toContain('src/features/checkout/CheckoutSummary.tsx');

    // A1 explicit priorityPaths always rank #1
    const prioritized = findMatchingRepoFiles(
      repoFiles,
      'Fix login validation',
      2,
      ['src/server/billing/invoicePdf.ts']
    );
    expect(prioritized[0]).toBe('src/server/billing/invoicePdf.ts');
  });

  it('applies targeted search/replace patches accurately without truncating untouched lines', () => {
    const largeFile = [
      'export function header() { return "keep-me-1"; }',
      'export function applyCoupon(total: number, pct: number) {',
      '  if (pct <= 0) return total;',
      '  return total;',
      '}',
      'export function footer() { return "keep-me-2"; }',
    ].join('\n');

    const res = applyFilePatches(largeFile, [
      {
        search: '  if (pct <= 0) return total;\n  return total;',
        replace: '  if (pct <= 0) return total;\n  return Number((total * (1 - pct / 100)).toFixed(2));',
      },
    ]);

    expect(res.ok).toBe(true);
    expect(res.appliedCount).toBe(1);
    expect(res.content).toContain('return "keep-me-1"');
    expect(res.content).toContain('return Number((total * (1 - pct / 100)).toFixed(2));');
    expect(res.content).toContain('return "keep-me-2"');

    // Non-matching patch fails cleanly without corrupting the file
    const bad = applyFilePatches(largeFile, [
      { search: 'nonExistentFunction()', replace: 'broken()' },
    ]);
    expect(bad.ok).toBe(false);
    expect(bad.failedPatches.length).toBe(1);
    expect(bad.content).toBe(largeFile);
  });

  it('normalizes messy GitHub URLs, SSH strings, trailing slashes, and pre-filled owner prefixes cleanly', () => {
    expect(normalizeGithubRepoSlug('owner/repo')).toBe('owner/repo');
    expect(normalizeGithubRepoSlug('owner/repo/')).toBe('owner/repo');
    expect(normalizeGithubRepoSlug('/owner/repo.git/')).toBe('owner/repo');
    expect(normalizeGithubRepoSlug('https://github.com/owner/repo')).toBe('owner/repo');
    expect(normalizeGithubRepoSlug('https://github.com/owner/repo/')).toBe('owner/repo');
    expect(normalizeGithubRepoSlug('https://www.github.com/owner/repo/tree/develop')).toBe('owner/repo');
    expect(normalizeGithubRepoSlug('https://github.com/owner/repo/branches?tab=all#top')).toBe('owner/repo');
    expect(normalizeGithubRepoSlug('github.com/owner/repo.git')).toBe('owner/repo');
    expect(normalizeGithubRepoSlug('git@github.com:owner/repo.git')).toBe('owner/repo');
    expect(normalizeGithubRepoSlug('adarshg2300/https://github.com/other/app/', 'adarshg2300')).toBe('other/app');
    expect(normalizeGithubRepoSlug('adarshg2300/other/app', 'adarshg2300')).toBe('other/app');
    expect(normalizeGithubRepoSlug('adarshg2300/adarshg2300/app', 'adarshg2300')).toBe('adarshg2300/app');
    expect(normalizeGithubRepoSlug('my-repo', 'adarshg2300')).toBe('adarshg2300/my-repo');
    // Incomplete or invalid slugs return empty string
    expect(normalizeGithubRepoSlug('adarshg2300/', 'adarshg2300')).toBe('');
    expect(normalizeGithubRepoSlug('https://github.com/only-owner/')).toBe('');
    expect(normalizeGithubRepoSlug('   ')).toBe('');
  });

  it('loads branches from normalized URLs and falls back to public GitHub API when PAT lacks repo access', async () => {
    const prevToken = process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = 'github_pat_scoped_to_other_repo';

    const requestedUrls: Array<{ url: string; hasAuth: boolean }> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const hasAuth = Boolean(headers.Authorization);
      requestedUrls.push({ url, hasAuth });

      // Simulate fine-grained PAT returning 404 for another public repo
      if (hasAuth) {
        return new Response(
          JSON.stringify({ message: 'Not Found', documentation_url: 'https://docs.github.com/rest', status: '404' }),
          { status: 404 }
        );
      }

      if (url === 'https://api.github.com/repos/other/public-app') {
        return new Response(JSON.stringify({ default_branch: 'main' }), { status: 200 });
      }
      if (url === 'https://api.github.com/repos/other/public-app/branches?per_page=100') {
        return new Response(
          JSON.stringify([
            { name: 'main', protected: true, commit: { sha: '1111111111111111' } },
            { name: 'develop', protected: false, commit: { sha: '2222222222222222' } },
          ]),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    });

    try {
      const res = await listRepoBranches(
        'adarshg2300/https://github.com/other/public-app/tree/develop/',
        'adarshg2300'
      );
      expect(res.source).toBe('github');
      expect(res.connected).toBe(true);
      expect(res.repo).toBe('other/public-app');
      expect(res.defaultBranch).toBe('main');
      expect(res.branches.map((b) => b.name)).toEqual(['main', 'develop']);
      expect(res.warning).toMatch(/public GitHub API/i);
      expect(
        requestedUrls.every(
          (r) =>
            r.url === 'https://api.github.com/repos/other/public-app' ||
            r.url === 'https://api.github.com/repos/other/public-app/branches?per_page=100'
        )
      ).toBe(true);

      // Incomplete slug fails fast without hitting GitHub API
      const prevCount = requestedUrls.length;
      const invalidRes = await listRepoBranches('adarshg2300/', 'adarshg2300');
      expect(invalidRes.source).toBe('fallback');
      expect(invalidRes.error).toMatch(/Invalid GitHub repository/i);
      expect(requestedUrls.length).toBe(prevCount);
    } finally {
      fetchSpy.mockRestore();
      if (prevToken === undefined) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = prevToken;
    }
  });
});
