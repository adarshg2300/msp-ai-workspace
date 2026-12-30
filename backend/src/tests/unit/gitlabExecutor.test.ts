import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  executeGitlabBranchCommitAndMr,
  fetchGitlabRepoFileContent,
  listGitlabRepoBranches,
  listGitlabRepoFilesWithFallback,
  mergeGitlabMergeRequestToDevelop,
  normalizeGitlabBaseUrl,
  normalizeGitlabRepoSlug,
  verifyGitlabCredentials,
} from '@/server/gitlab/gitlabExecutor';
import { POST as postGitlabWebhook } from '@/routes/webhooks/gitlab';
import { POST as postIntegrationsTest } from '@/routes/prod/integrationsTest';
import { POST as postGithubBranches } from '@/routes/prod/githubBranches';
import { resetMemoryStoreForTest } from '@/server/repositories/mspRepository';

function mockJsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('GitLab Integration — Executor & Webhook Suite', () => {
  beforeEach(() => {
    resetMemoryStoreForTest();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('normalizes GitLab.com, nested subgroup, SSH, and self-hosted GitLab URLs cleanly', () => {
    expect(normalizeGitlabRepoSlug('https://gitlab.com/team/platform/payments-api/-/tree/develop')).toEqual({
      repoPath: 'team/platform/payments-api',
      detectedBaseUrl: 'https://gitlab.com',
    });

    expect(normalizeGitlabRepoSlug('https://gitlab.appinventiv.com/mobile/android/checkout.git')).toEqual({
      repoPath: 'mobile/android/checkout',
      detectedBaseUrl: 'https://gitlab.appinventiv.com',
    });

    expect(normalizeGitlabRepoSlug('git@gitlab.com:acme/sub/web-app.git')).toEqual({
      repoPath: 'acme/sub/web-app',
      detectedBaseUrl: 'https://gitlab.com',
    });

    expect(normalizeGitlabRepoSlug('acme/sub/web-app')).toEqual({
      repoPath: 'acme/sub/web-app',
    });

    expect(normalizeGitlabBaseUrl('gitlab.appinventiv.com/')).toBe('https://gitlab.appinventiv.com');
  });

  it('verifies GitLab credentials against /api/v4/user and /api/v4/projects/:id', async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      const s = String(url);
      if (s.endsWith('/api/v4/user')) {
        return mockJsonResponse({ username: 'dev-bot' });
      }
      if (s.includes('/api/v4/projects/acme%2Fsub%2Fapp')) {
        return mockJsonResponse({
          path_with_namespace: 'acme/sub/app',
          permissions: { project_access: { access_level: 40 } },
        });
      }
      return mockJsonResponse({ message: 'Not found' }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const okRes = await verifyGitlabCredentials({
      gitlabToken: 'glpat-valid-token-12345',
      repoFullName: 'acme/sub/app',
      baseUrl: 'https://gitlab.appinventiv.com',
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.login).toBe('dev-bot');
    expect(okRes.repo).toBe('acme/sub/app');
    expect(okRes.permissions?.push).toBe(true);

    // 401 rejected token redacts raw token
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => mockJsonResponse({ message: '401 Unauthorized' }, 401))
    );
    const badRes = await verifyGitlabCredentials({
      gitlabToken: 'glpat-bad-secret-99999',
      repoFullName: 'acme/sub/app',
    });
    expect(badRes.ok).toBe(false);
    expect(badRes.status).toBe(401);
    expect(badRes.message).not.toContain('glpat-bad-secret-99999');
  });

  it('lists branches, reads repo tree, and decodes base64 file content from GitLab API v4', async () => {
    const encodedContent = Buffer.from('export const ok = true;\n', 'utf8').toString('base64');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const s = String(url);
        if (s.includes('/repository/branches')) {
          return mockJsonResponse([
            { name: 'main', protected: true, commit: { id: 'aaaa1111' } },
            { name: 'develop', protected: false, commit: { id: 'bbbb2222' } },
          ]);
        }
        if (s.includes('/repository/tree')) {
          return mockJsonResponse([
            { type: 'blob', path: 'src/index.ts' },
            { type: 'tree', path: 'src' },
          ]);
        }
        if (s.includes('/repository/files/src%2Findex.ts')) {
          return mockJsonResponse({
            file_path: 'src/index.ts',
            blob_id: 'blob123',
            encoding: 'base64',
            content: encodedContent,
          });
        }
        return mockJsonResponse({ default_branch: 'main' });
      })
    );

    const branchRes = await listGitlabRepoBranches('acme/app', 'glpat-123');
    expect(branchRes.ok).toBe(true);
    expect(branchRes.source).toBe('gitlab-live');
    expect(branchRes.defaultBranch).toBe('main');
    expect(branchRes.branches.map((b) => b.name)).toEqual(['main', 'develop']);

    const treeRes = await listGitlabRepoFilesWithFallback('acme/app', ['develop'], 'glpat-123');
    expect(treeRes.files).toEqual(['src/index.ts']);

    const fileRes = await fetchGitlabRepoFileContent('acme/app', 'src/index.ts', 'develop', 'glpat-123');
    expect(fileRes?.content).toBe('export const ok = true;\n');
    expect(fileRes?.sha).toBe('blob123');
  });

  it('creates ai/* branch, commits files atomically, opens MR to develop, merges safely, and blocks master', async () => {
    // Hard block when targeting protected master
    const blocked = await executeGitlabBranchCommitAndMr({
      repoFullName: 'acme/app',
      ticketKey: 'MSP-501',
      title: 'Illegal master push',
      branchName: 'ai/MSP-501-test',
      targetBranch: 'master',
      protectedBranch: 'master',
      edits: [{ path: 'src/a.ts', action: 'create', oldContent: '', newContent: 'export const x = 1;', summary: 'add x' }],
      prBody: 'test',
      githubToken: 'glpat-123',
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toMatch(/master|protected/i);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const s = String(url);
        const method = (init?.method || 'GET').toUpperCase();
        if (s.includes('/repository/branches/ai%2FMSP-501-feature') && method === 'GET') {
          return mockJsonResponse({ message: '404 Branch Not Found' }, 404);
        }
        if (s.includes('/repository/branches/develop') && method === 'GET') {
          return mockJsonResponse({ name: 'develop', commit: { id: 'devsha123' } });
        }
        if (s.endsWith('/repository/branches') && method === 'POST') {
          return mockJsonResponse({ name: 'ai/MSP-501-feature' }, 201);
        }
        if (s.includes('/repository/files/') && method === 'GET') {
          return mockJsonResponse({ message: '404 File Not Found' }, 404);
        }
        if (s.endsWith('/repository/commits') && method === 'POST') {
          return mockJsonResponse({
            id: 'deadbeef12345678',
            web_url: 'https://gitlab.com/acme/app/-/commit/deadbeef12345678',
          }, 201);
        }
        if (s.includes('/merge_requests?state=opened') && method === 'GET') {
          return mockJsonResponse([]);
        }
        if (s.endsWith('/merge_requests') && method === 'POST') {
          return mockJsonResponse({
            iid: 42,
            web_url: 'https://gitlab.com/acme/app/-/merge_requests/42',
          }, 201);
        }
        if (s.endsWith('/merge_requests/42') && method === 'GET') {
          return mockJsonResponse({
            iid: 42,
            state: 'opened',
            target_branch: 'develop',
            web_url: 'https://gitlab.com/acme/app/-/merge_requests/42',
          });
        }
        if (s.endsWith('/merge_requests/42/merge') && method === 'PUT') {
          return mockJsonResponse({
            merge_commit_sha: 'cafebabe9999',
            web_url: 'https://gitlab.com/acme/app/-/merge_requests/42',
          });
        }
        return mockJsonResponse({}, 200);
      })
    );

    const execRes = await executeGitlabBranchCommitAndMr({
      repoFullName: 'acme/app',
      ticketKey: 'MSP-501',
      title: 'Add health badge',
      branchName: 'ai/MSP-501-feature',
      targetBranch: 'develop',
      protectedBranch: 'master',
      edits: [{ path: 'src/badge.ts', action: 'create', oldContent: '', newContent: 'export const badge = "ok";\n', summary: 'add badge' }],
      prBody: 'Automated MR body',
      githubToken: 'glpat-123',
    });
    expect(execRes.ok).toBe(true);
    expect(execRes.headSha).toBe('deadbeef12345678');
    expect(execRes.prNumber).toBe(42);
    expect(execRes.prUrl).toBe('https://gitlab.com/acme/app/-/merge_requests/42');
    expect(execRes.filesCommitted).toHaveLength(1);

    const mergeRes = await mergeGitlabMergeRequestToDevelop({
      repoFullName: 'acme/app',
      prNumber: 42,
      branchName: 'ai/MSP-501-feature',
      baseBranch: 'develop',
      protectedBranch: 'master',
      githubToken: 'glpat-123',
    });
    expect(mergeRes.ok).toBe(true);
    expect(mergeRes.mergedSha).toBe('cafebabe9999');
    expect(mergeRes.branchDeleted).toBe(true);
  });

  it('verifies X-Gitlab-Token, deduplicates deliveries, and blocks master MR in POST /api/webhooks/gitlab', async () => {
    const makeReq = (body: Record<string, unknown>, token: string, uuid: string) =>
      new Request('http://127.0.0.1:4000/api/webhooks/gitlab', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Gitlab-Token': token,
          'X-Gitlab-Event': 'Merge Request Hook',
          'X-Gitlab-Event-UUID': uuid,
        },
        body: JSON.stringify(body),
      });

    // 1. Invalid token -> 401
    const badRes = await postGitlabWebhook(
      makeReq({ object_kind: 'merge_request' }, 'wrong-token', 'gl-uuid-1')
    );
    expect(badRes.status).toBe(401);

    // 2. Valid token + develop target -> 200 ACCEPTED
    const okPayload = {
      object_kind: 'merge_request',
      user: { username: 'dev-user' },
      project: { path_with_namespace: 'acme/app' },
      object_attributes: {
        iid: 12,
        action: 'open',
        source_branch: 'ai/MSP-10-fix',
        target_branch: 'develop',
        last_commit: { id: 'abc1234567' },
      },
    };
    const okRes = await postGitlabWebhook(makeReq(okPayload, 'msp-demo-gitlab-secret', 'gl-uuid-2'));
    expect(okRes.status).toBe(200);
    const okJson = await okRes.json();
    expect(okJson.data.decision).toBe('ACCEPTED');
    expect(okJson.data.headSha).toBe('abc1234567');

    // 3. Duplicate UUID -> 200 DEDUPLICATED
    const dupRes = await postGitlabWebhook(makeReq(okPayload, 'msp-demo-gitlab-secret', 'gl-uuid-2'));
    expect(dupRes.status).toBe(200);
    const dupJson = await dupRes.json();
    expect(dupJson.data.decision).toBe('DEDUPLICATED');

    // 4. MR targeting master -> 403 FORBIDDEN_TARGET_BRANCH
    const blockedPayload = {
      ...okPayload,
      object_attributes: { ...okPayload.object_attributes, target_branch: 'master' },
    };
    const blockedRes = await postGitlabWebhook(
      makeReq(blockedPayload, 'msp-demo-gitlab-secret', 'gl-uuid-3')
    );
    expect(blockedRes.status).toBe(403);
    const blockedJson = await blockedRes.json();
    expect(blockedJson.error.code).toBe('FORBIDDEN_TARGET_BRANCH');
  });
});

// Additional regression tests for GitLab branch fetching & token verification
describe('GitLab Integration — Branch Fetch & Token Verification Regressions', () => {
  beforeEach(() => {
    resetMemoryStoreForTest();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('parses schemeless URLs, subpath hosts, numeric IDs, and subpath-named repos cleanly', () => {
    expect(normalizeGitlabRepoSlug('gitlab.com/acme/payments-api')).toEqual({
      repoPath: 'acme/payments-api',
      detectedBaseUrl: 'https://gitlab.com',
    });

    expect(normalizeGitlabRepoSlug('gitlab.company.com/team/sub/service.git')).toEqual({
      repoPath: 'team/sub/service',
      detectedBaseUrl: 'https://gitlab.company.com',
    });

    expect(
      normalizeGitlabRepoSlug(
        'https://git.company.com/gitlab/team/app/-/branches',
        '',
        'https://git.company.com/gitlab'
      )
    ).toEqual({
      repoPath: 'team/app',
      detectedBaseUrl: 'https://git.company.com/gitlab',
    });

    expect(normalizeGitlabRepoSlug('12345678')).toEqual({
      repoPath: '12345678',
    });

    expect(normalizeGitlabRepoSlug('https://gitlab.com/my-org/pipelines')).toEqual({
      repoPath: 'my-org/pipelines',
      detectedBaseUrl: 'https://gitlab.com',
    });
  });

  it('prefers self-hosted host embedded in repo URL over default https://gitlab.com during verify and branch fetch', async () => {
    const calledUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const s = String(url);
        calledUrls.push(s);
        if (s === 'https://gitlab.company.com/api/v4/user') {
          return mockJsonResponse({ username: 'selfhosted-bot' });
        }
        if (s === 'https://gitlab.company.com/api/v4/projects/team%2Fmobile-app') {
          return mockJsonResponse({
            id: 77,
            path_with_namespace: 'team/mobile-app',
            default_branch: 'main',
            permissions: { project_access: { access_level: 40 } },
          });
        }
        if (s.startsWith('https://gitlab.company.com/api/v4/projects/team%2Fmobile-app/repository/branches')) {
          return mockJsonResponse([
            { name: 'main', protected: true, commit: { id: '1111aaaa' } },
            { name: 'develop', protected: false, commit: { id: '2222bbbb' } },
          ]);
        }
        return mockJsonResponse({ message: 'Wrong host' }, 404);
      })
    );

    const verifyRes = await verifyGitlabCredentials({
      gitlabToken: 'glpat-selfhosted-secret',
      repoFullName: 'https://gitlab.company.com/team/mobile-app',
      baseUrl: 'https://gitlab.com',
    });
    expect(verifyRes.ok).toBe(true);
    expect(verifyRes.login).toBe('selfhosted-bot');
    expect(verifyRes.repo).toBe('team/mobile-app');

    const branchRes = await listGitlabRepoBranches(
      'https://gitlab.company.com/team/mobile-app',
      'glpat-selfhosted-secret',
      'https://gitlab.com'
    );
    expect(branchRes.ok).toBe(true);
    expect(branchRes.source).toBe('gitlab-live');
    expect(branchRes.branches.map((b) => b.name)).toEqual(['main', 'develop']);
    expect(calledUrls.every((u) => u.startsWith('https://gitlab.company.com/'))).toBe(true);
  });

  it('falls back to Authorization: Bearer for OAuth2 tokens and supports Project Access Tokens when /user returns 403', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const s = String(url);
        const headers = (init?.headers || {}) as Record<string, string>;
        if (headers['PRIVATE-TOKEN'] === 'oauth-token-123') {
          return mockJsonResponse({ message: '401 Unauthorized' }, 401);
        }
        if (headers.Authorization === 'Bearer oauth-token-123') {
          if (s.endsWith('/api/v4/user')) {
            return mockJsonResponse({ message: '403 Forbidden - insufficient_scope' }, 403);
          }
          if (s.endsWith('/api/v4/personal_access_tokens/self')) {
            return mockJsonResponse({
              name: 'project-deploy-token',
              active: true,
              revoked: false,
              scopes: ['api', 'write_repository'],
            });
          }
          if (s.includes('/api/v4/projects/team%2Fapi')) {
            return mockJsonResponse({
              id: 99,
              path_with_namespace: 'team/api',
              default_branch: 'main',
            });
          }
        }
        return mockJsonResponse({ message: 'Unauthorized' }, 401);
      })
    );

    const res = await verifyGitlabCredentials({
      gitlabToken: 'Bearer oauth-token-123',
      repoFullName: 'team/api',
      baseUrl: 'https://gitlab.com',
    });
    expect(res.ok).toBe(true);
    expect(res.login).toBe('project-deploy-token');
    expect(res.repo).toBe('team/api');
  });

  it('falls back to numeric project ID search when %2F-encoded project path returns 404 behind proxies', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const s = String(url);
        if (s.includes('/api/v4/projects/group%2Fsub%2Fweb')) {
          return mockJsonResponse({ message: '404 Project Not Found' }, 404);
        }
        if (s.includes('/api/v4/projects?search=web')) {
          return mockJsonResponse([
            { id: 4251, path_with_namespace: 'group/sub/web', default_branch: 'main' },
          ]);
        }
        if (s.includes('/api/v4/projects/4251/repository/branches')) {
          return mockJsonResponse([
            { name: 'main', protected: true, commit: { id: 'abc123' } },
            { name: 'staging', protected: false, commit: { id: 'def456' } },
          ]);
        }
        return mockJsonResponse({ message: 'Not found' }, 404);
      })
    );

    const res = await listGitlabRepoBranches(
      'group/sub/web',
      'glpat-proxy-token',
      'https://gitlab.company.com',
      { search: 'stag' }
    );
    expect(res.ok).toBe(true);
    expect(res.source).toBe('gitlab-live');
    expect(res.branches.map((b) => b.name)).toEqual(['main', 'staging']);
  });

  it('handles HTML SSO redirects cleanly and auto-detects GitLab in /api/prod/integrations/test and /api/prod/github/branches', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const s = String(url);
        if (s.startsWith('https://sso-gitlab.example.com/')) {
          return new Response('<!DOCTYPE html><html><body>Sign in</body></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          });
        }
        if (s === 'https://gitlab.com/api/v4/user') {
          return mockJsonResponse({ username: 'auto-gl-user' });
        }
        if (s === 'https://gitlab.com/api/v4/projects/mygroup%2Fmyrepo') {
          return mockJsonResponse({
            id: 101,
            path_with_namespace: 'mygroup/myrepo',
            default_branch: 'main',
          });
        }
        if (s.startsWith('https://gitlab.com/api/v4/projects/mygroup%2Fmyrepo/repository/branches')) {
          return mockJsonResponse([{ name: 'develop', protected: false, commit: { id: '9999' } }]);
        }
        return mockJsonResponse({ message: 'Not found' }, 404);
      })
    );

    const htmlRes = await verifyGitlabCredentials({
      gitlabToken: 'glpat-html-test',
      repoFullName: 'https://sso-gitlab.example.com/team/repo',
    });
    expect(htmlRes.ok).toBe(false);
    expect(htmlRes.message).toMatch(/HTML/i);

    // Even if frontend sends kind='github' without gitProvider, glpat- token routes to GitLab cleanly
    const testReq = new Request('http://127.0.0.1:4000/api/prod/integrations/test', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'same-origin',
      },
      body: JSON.stringify({
        kind: 'github',
        githubRepo: 'mygroup/myrepo',
        githubToken: 'glpat-auto-detected-12345',
      }),
    });
    const testResp = await postIntegrationsTest(testReq);
    const testJson = await testResp.json();
    expect(testResp.status).toBe(200);
    expect(testJson.data.kind).toBe('gitlab');
    expect(testJson.data.ok).toBe(true);
    expect(testJson.data.login).toBe('auto-gl-user');

    const branchReq = new Request('http://127.0.0.1:4000/api/prod/github/branches', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'same-origin',
      },
      body: JSON.stringify({
        repo: 'mygroup/myrepo',
        githubToken: 'glpat-auto-detected-12345',
      }),
    });
    const branchResp = await postGithubBranches(branchReq);
    const branchJson = await branchResp.json();
    expect(branchResp.status).toBe(200);
    expect(branchJson.data.source).toBe('gitlab-live');
    expect(branchJson.data.branches[0].name).toBe('develop');
  });

  it('auto-resolves subgroup or display-name mismatch via group projects lookup (include_subgroups=true)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const s = String(url);
        if (s.includes('/api/v4/projects/msp-automation%2Fweb')) {
          return mockJsonResponse({ message: '404 Project Not Found' }, 404);
        }
        if (s.includes('/api/v4/groups/msp-automation/projects?include_subgroups=true')) {
          return mockJsonResponse([
            {
              id: 201,
              name: 'Mobility',
              path: 'mobility',
              path_with_namespace: 'msp-automation/mobility',
              default_branch: 'main',
            },
            {
              id: 202,
              name: 'WEB',
              path: 'web-portal',
              path_with_namespace: 'msp-automation/web-portal',
              default_branch: 'main',
            },
          ]);
        }
        if (s.includes('/api/v4/projects/202/repository/branches')) {
          return mockJsonResponse([
            { name: 'main', protected: true, commit: { id: 'aaa111' } },
            { name: 'develop', protected: false, commit: { id: 'bbb222' } },
            { name: 'staging', protected: false, commit: { id: 'ccc333' } },
          ]);
        }
        return mockJsonResponse({ message: '404 Project Not Found' }, 404);
      })
    );

    const res = await listGitlabRepoBranches(
      'msp-automation/web',
      'glpat-group-token-12345',
      'https://gitlab.com'
    );
    expect(res.ok).toBe(true);
    expect(res.source).toBe('gitlab-live');
    expect(res.repo).toBe('msp-automation/web-portal');
    expect(res.branches.map((b) => b.name)).toEqual(['main', 'develop', 'staging']);
    expect(res.warning).toMatch(/msp-automation\/web-portal/);
  });

  it('returns suggestedRepos when path is wrong and detects single-project Project Access Token on 404', async () => {
    // Case 1: Multiple projects in group -> returns clickable suggestedRepos
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const s = String(url);
        if (s.includes('/api/v4/groups/msp-automation/projects?include_subgroups=true')) {
          return mockJsonResponse([
            { id: 1, name: 'Mobility', path: 'mobility', path_with_namespace: 'msp-automation/mobility' },
            { id: 2, name: 'Web Frontend', path: 'msp-web-app', path_with_namespace: 'msp-automation/msp-web-app' },
          ]);
        }
        if (s.includes('/api/v4/projects?membership=true')) {
          return mockJsonResponse([
            { id: 1, name: 'Mobility', path: 'mobility', path_with_namespace: 'msp-automation/mobility' },
            { id: 2, name: 'Web Frontend', path: 'msp-web-app', path_with_namespace: 'msp-automation/msp-web-app' },
          ]);
        }
        return mockJsonResponse({ message: '404 Project Not Found' }, 404);
      })
    );

    const wrongSlugRes = await listGitlabRepoBranches(
      'msp-automation/web',
      'glpat-group-token-12345',
      'https://gitlab.com'
    );
    expect(wrongSlugRes.ok).toBe(false);
    expect(wrongSlugRes.suggestedRepos).toEqual([
      'msp-automation/mobility',
      'msp-automation/msp-web-app',
    ]);
    expect(wrongSlugRes.error).toContain('msp-automation/msp-web-app');

    // Case 2: Token only has access to 1 repo (Project Access Token for mobility)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const s = String(url);
        if (s.includes('/api/v4/projects?membership=true&per_page=25')) {
          return mockJsonResponse([
            { id: 1, name: 'Mobility', path: 'mobility', path_with_namespace: 'msp-automation/mobility' },
          ]);
        }
        return mockJsonResponse({ message: '404 Project Not Found' }, 404);
      })
    );

    const singleTokenRes = await listGitlabRepoBranches(
      'msp-automation/web',
      'glpat-mobility-only-token',
      'https://gitlab.com'
    );
    expect(singleTokenRes.ok).toBe(false);
    expect(singleTokenRes.singleRepoTokenHint).toMatch(/msp-automation\/mobility/);
    expect(singleTokenRes.error).toMatch(/single-project|Group Access Token|per-repo token/i);
  });

  it('handles freshly created empty GitLab repos gracefully without returning 404 Project Not Found', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const s = String(url);
        if (s === 'https://gitlab.com/api/v4/projects/msp-automation%2Fweb') {
          return mockJsonResponse({
            id: 555,
            path_with_namespace: 'msp-automation/web',
            default_branch: 'main',
            empty_repo: true,
          });
        }
        if (s.includes('/repository/branches')) {
          return mockJsonResponse({ message: '404 Not Found' }, 404);
        }
        return mockJsonResponse({ message: 'Not found' }, 404);
      })
    );

    const res = await listGitlabRepoBranches(
      'msp-automation/web',
      'glpat-valid-token',
      'https://gitlab.com'
    );
    expect(res.ok).toBe(true);
    expect(res.source).toBe('gitlab-live');
    expect(res.branches).toEqual([{ name: 'main', protected: true }]);
    expect(res.warning).toMatch(/no commits yet/i);
  });
});
