import { describe, expect, it, vi } from 'vitest';
import {
  buildDeterministicCommentEdit,
  executeGithubBranchCommitAndPr,
  findMatchingRepoFiles,
  mergeGithubPullRequestToDevelop,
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
});
