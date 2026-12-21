import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postProdProject, GET as getProdProjects } from '@/routes/prod/projects';
import { PATCH as patchProdProject } from '@/routes/prod/projectById';
import { GET as getProdStatus } from '@/routes/prod/status';
import { POST as postProdGithubBranches } from '@/routes/prod/githubBranches';
import { POST as postProdIntegrationsTest } from '@/routes/prod/integrationsTest';
import {
  postGenerateSecret,
  postRevealProjectSecret,
  postRotateProjectSecret,
} from '@/routes/prod/secrets';
import { POST as postProdTicket } from '@/routes/prod/tickets';
import { POST as postProdStep } from '@/routes/prod/ticketStep';
import { POST as postGithubWebhook } from '@/routes/webhooks/github';
import { POST as postJiraWebhook } from '@/routes/webhooks/jira';
import { computeHmacSha256, clearDeliveryCacheForTest } from '@/server/webhooks/verifySignature';
import {
  decryptSecret,
  encryptSecret,
  generateRandomSecret,
  getVaultSecurityStatus,
  redactSecretsInText,
  validateExternalHttpsUrl,
} from '@/server/security/secretVault';
import {
  listAuditEvents,
  resetMemoryStoreForTest,
} from '@/server/repositories/mspRepository';

const SAME_ORIGIN_HEADERS = {
  'Content-Type': 'application/json',
  'Sec-Fetch-Site': 'same-origin',
};

describe('AES-256-GCM Secret Vault, Per-Project Dynamic Credentials & Security Controls', () => {
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    MSP_ENCRYPTION_KEY: process.env.MSP_ENCRYPTION_KEY,
    MSP_ENCRYPTION_KEY_PREVIOUS: process.env.MSP_ENCRYPTION_KEY_PREVIOUS,
    MSP_API_KEY: process.env.MSP_API_KEY,
    AI_PROVIDER: process.env.AI_PROVIDER,
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GITHUB_WEBHOOK_SECRET: process.env.GITHUB_WEBHOOK_SECRET,
    JIRA_WEBHOOK_SECRET: process.env.JIRA_WEBHOOK_SECRET,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  };

  beforeEach(() => {
    delete process.env.DATABASE_URL;
    process.env.MSP_ENCRYPTION_KEY =
      'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
    delete process.env.MSP_ENCRYPTION_KEY_PREVIOUS;
    delete process.env.MSP_API_KEY;
    delete process.env.AI_PROVIDER;
    delete process.env.GITHUB_TOKEN;
    delete process.env.GITHUB_WEBHOOK_SECRET;
    delete process.env.JIRA_WEBHOOK_SECRET;
    delete process.env.GEMINI_API_KEY;
    clearDeliveryCacheForTest();
    resetMemoryStoreForTest();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('encrypts/decrypts with AES-256-GCM, rejects tampered ciphertext, and supports zero-downtime key rotation', () => {
    const plain = 'github_pat_11ABC_super_secret_token_xyz';
    const enc1 = encryptSecret(plain);
    const enc2 = encryptSecret(plain);

    expect(enc1).toBeDefined();
    expect(enc2).toBeDefined();
    expect(enc1).toMatch(/^enc:v1:/);
    // Fresh 96-bit IV guarantees non-deterministic ciphertext
    expect(enc1).not.toBe(enc2);
    expect(decryptSecret(enc1)).toBe(plain);
    expect(decryptSecret(enc2)).toBe(plain);

    // Tamper last characters of ciphertext -> GCM auth tag check MUST fail closed ('')
    const tampered = `${enc1!.slice(0, -2)}00`;
    expect(decryptSecret(tampered)).toBe('');

    // Key rotation: rotate MSP_ENCRYPTION_KEY while keeping old key in MSP_ENCRYPTION_KEY_PREVIOUS
    const oldKey = process.env.MSP_ENCRYPTION_KEY!;
    const newKey = generateRandomSecret('enc');
    process.env.MSP_ENCRYPTION_KEY_PREVIOUS = oldKey;
    process.env.MSP_ENCRYPTION_KEY = newKey;
    expect(decryptSecret(enc1)).toBe(plain);
    const reEncrypted = encryptSecret(plain);
    expect(decryptSecret(reEncrypted)).toBe(plain);
  });

  it('generates distinct CSPRNG random secrets and accurately reports vault security posture', () => {
    const g1 = generateRandomSecret('gh', 'PAY');
    const g2 = generateRandomSecret('gh', 'PAY');
    const j1 = generateRandomSecret('jira', 'BILL');
    const a1 = generateRandomSecret('api');
    const e1 = generateRandomSecret('enc');

    expect(g1).toMatch(/^whsec_gh_pay_[0-9a-f]{48}$/);
    expect(g2).not.toBe(g1);
    expect(j1).toMatch(/^whsec_jira_bill_[0-9a-f]{48}$/);
    expect(a1).toMatch(/^msp_api_[0-9a-f]{48}$/);
    expect(e1).toMatch(/^msp_enc_[0-9a-f]{64}$/);

    const strongStatus = getVaultSecurityStatus();
    expect(strongStatus.encryptionAlgorithm).toBe('AES-256-GCM');
    expect(strongStatus.encryptionConfigured).toBe(true);
    expect(strongStatus.encryptionSource).toBe('MSP_ENCRYPTION_KEY');
    expect(strongStatus.usingWeakDefaultKey).toBe(false);

    process.env.MSP_ENCRYPTION_KEY = 'msp-local-dev-api-key';
    expect(getVaultSecurityStatus().usingWeakDefaultKey).toBe(true);
  });

  it('enforces SSRF protection on external URLs and redacts all secret formats from error logs', () => {
    expect(validateExternalHttpsUrl('https://acme-team.atlassian.net/')).toEqual({
      ok: true,
      normalized: 'https://acme-team.atlassian.net',
    });
    expect(validateExternalHttpsUrl('http://acme-team.atlassian.net').ok).toBe(false);
    expect(validateExternalHttpsUrl('https://localhost:8080').ok).toBe(false);
    expect(validateExternalHttpsUrl('https://127.0.0.1/rest').ok).toBe(false);
    expect(validateExternalHttpsUrl('https://169.254.169.254/latest/meta-data').ok).toBe(false);
    expect(validateExternalHttpsUrl('https://10.0.1.25').ok).toBe(false);
    expect(validateExternalHttpsUrl('https://user:pass@acme.atlassian.net').ok).toBe(false);

    const customSecret = 'my_custom_long_secret_token_998877';
    const rawLog =
      'Failed push github_pat_11XYZ9876543210abcdef Bearer topsecret123 AIzaSyDummyKey1234567890 ' +
      `and ${customSecret}`;
    const safe = redactSecretsInText(rawLog, [customSecret]);
    expect(safe).not.toContain('github_pat_11XYZ');
    expect(safe).not.toContain('topsecret123');
    expect(safe).not.toContain('AIzaSyDummyKey');
    expect(safe).not.toContain(customSecret);
    expect(safe).toContain('[REDACTED]');
  });

  it('stores per-project tokens write-only (never leaks in reads), preserves on partial PATCH, and supports clear flags', async () => {
    const ghPat = 'ghp_ProjectAlphaSuperSecretPat123456';
    const jiraTok = 'ATATT3xAlphaJiraSecretToken987654';
    const aiKey = 'AIzaSyAlphaGeminiSecretKey654321';

    const createRes = await postProdProject(
      new Request('http://localhost:3000/api/prod/projects', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          projectKey: 'PAY',
          name: 'Payments Core',
          repoFullName: 'acme-org/payments-api',
          integrationConfig: {
            githubRepo: 'acme-org/payments-api',
            githubToken: ghPat,
            jiraSiteUrl: 'https://pay-team.atlassian.net',
            jiraProjectKey: 'PAY',
            jiraEmail: 'pay-bot@acme.io',
            jiraApiToken: jiraTok,
            aiProvider: 'gemini',
            aiModel: 'gemini-2.5-flash',
            aiApiKey: aiKey,
          },
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const createJson = await createRes.json();
    const project = createJson.data.project;

    // Auto-generated webhook secrets returned once on creation
    expect(createJson.data.createdSecrets.githubWebhookSecret).toMatch(/^whsec_gh_pay_/);
    expect(createJson.data.createdSecrets.jiraWebhookSecret).toMatch(/^whsec_jira_pay_/);

    // Read endpoints must NEVER expose raw PATs, Jira tokens, AI keys, or raw webhook secrets
    const serializedCreateProject = JSON.stringify(project);
    expect(serializedCreateProject).not.toContain(ghPat);
    expect(serializedCreateProject).not.toContain(jiraTok);
    expect(serializedCreateProject).not.toContain(aiKey);
    expect(serializedCreateProject).not.toContain(createJson.data.createdSecrets.githubWebhookSecret);

    expect(project.integrationConfig.hasGithubToken).toBe(true);
    expect(project.integrationConfig.hasJiraApiToken).toBe(true);
    expect(project.integrationConfig.hasAiApiKey).toBe(true);
    expect(project.integrationConfig.hasGithubWebhookSecret).toBe(true);

    const listRes = await getProdProjects(new Request('http://localhost:3000/api/prod/projects'));
    const listText = await listRes.text();
    expect(listText).not.toContain(ghPat);
    expect(listText).not.toContain(jiraTok);
    expect(listText).not.toContain(aiKey);

    const statusRes = await getProdStatus(new Request('http://localhost:3000/api/prod/status'));
    const statusJson = await statusRes.json();
    expect(statusJson.data.security.encryptionAlgorithm).toBe('AES-256-GCM');
    expect(statusJson.data.liveIntegrations.githubConnected).toBe(true);
    expect(statusJson.data.liveIntegrations.jiraConnected).toBe(true);
    expect(statusJson.data.liveIntegrations.aiConfigured).toBe(true);
    const statusText = JSON.stringify(statusJson);
    expect(statusText).not.toContain(ghPat);
    expect(statusText).not.toContain(jiraTok);
    expect(statusText).not.toContain(aiKey);

    // Partial PATCH only changing aiModel preserves all encrypted tokens
    const patchRes = await patchProdProject(
      new Request(`http://localhost:3000/api/prod/projects/${project.id}`, {
        method: 'PATCH',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          integrationConfig: { aiModel: 'gemini-2.5-pro' },
        }),
      }),
      { params: { id: project.id } }
    );
    expect(patchRes.status).toBe(200);
    const patchJson = await patchRes.json();
    expect(patchJson.data.project.integrationConfig.aiModel).toBe('gemini-2.5-pro');
    expect(patchJson.data.project.integrationConfig.hasGithubToken).toBe(true);
    expect(patchJson.data.project.integrationConfig.hasJiraApiToken).toBe(true);
    expect(patchJson.data.project.integrationConfig.hasAiApiKey).toBe(true);

    // SSRF PATCH rejection -> 400
    const ssrfRes = await patchProdProject(
      new Request(`http://localhost:3000/api/prod/projects/${project.id}`, {
        method: 'PATCH',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          integrationConfig: { jiraSiteUrl: 'http://169.254.169.254/latest' },
        }),
      }),
      { params: { id: project.id } }
    );
    expect(ssrfRes.status).toBe(400);

    // Clear GitHub token flag works cleanly
    const clearRes = await patchProdProject(
      new Request(`http://localhost:3000/api/prod/projects/${project.id}`, {
        method: 'PATCH',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({ integrationConfig: { clearGithubToken: true } }),
      }),
      { params: { id: project.id } }
    );
    expect((await clearRes.json()).data.project.integrationConfig.hasGithubToken).toBe(false);
  });

  it('supports CSPRNG secret generation, audited webhook reveal/rotation, and strict per-project HMAC isolation', async () => {
    process.env.MSP_API_KEY = 'msp_api_test_guard_9988776655443322';
    // Reject unauthenticated external callers when MSP_API_KEY is configured
    const unauthGen = await postGenerateSecret(
      new Request('http://localhost:3000/api/prod/secrets/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'api' }),
      })
    );
    expect(unauthGen.status).toBe(401);

    // Reject Viewer RBAC role even on same-origin
    const viewerGen = await postGenerateSecret(
      new Request('http://localhost:3000/api/prod/secrets/generate', {
        method: 'POST',
        headers: { ...SAME_ORIGIN_HEADERS, 'x-user-role': 'Viewer' },
        body: JSON.stringify({ kind: 'api' }),
      })
    );
    expect(viewerGen.status).toBe(403);

    // Same-origin CSPRNG secret generation for Admin
    const okGen = await postGenerateSecret(
      new Request('http://localhost:3000/api/prod/secrets/generate', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({ kind: 'enc' }),
      })
    );
    expect(okGen.status).toBe(200);
    expect((await okGen.json()).data.secret).toMatch(/^msp_enc_[0-9a-f]{64}$/);

    // Create two isolated projects with distinct secrets
    const p1Res = await postProdProject(
      new Request('http://localhost:3000/api/prod/projects', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          projectKey: 'ALPHA',
          name: 'Alpha Repo',
          repoFullName: 'acme-org/alpha-app',
        }),
      })
    );
    const p1 = (await p1Res.json()).data;

    const p2Res = await postProdProject(
      new Request('http://localhost:3000/api/prod/projects', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          projectKey: 'BETA',
          name: 'Beta Repo',
          repoFullName: 'acme-org/beta-app',
        }),
      })
    );
    const p2 = (await p2Res.json()).data;

    // Webhook reveal works ONLY for webhook secrets and creates an audit log
    const badReveal = await postRevealProjectSecret(
      new Request(`http://localhost:3000/api/prod/projects/${p1.project.id}/secrets/reveal`, {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({ kind: 'githubToken' }),
      }),
      { params: { id: p1.project.id } }
    );
    expect(badReveal.status).toBe(400);

    const revRes = await postRevealProjectSecret(
      new Request(`http://localhost:3000/api/prod/projects/${p1.project.id}/secrets/reveal`, {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({ kind: 'github' }),
      }),
      { params: { id: p1.project.id } }
    );
    expect(revRes.status).toBe(200);
    expect((await revRes.json()).data.secret).toBe(p1.createdSecrets.githubWebhookSecret);

    const events = await listAuditEvents('tenant-msp-default', 20);
    expect(events.some((e) => e.summary.includes('Webhook secret (GITHUB) viewed'))).toBe(true);

    // Webhook signed with Alpha secret against Beta repo MUST fail 401
    const betaPayload = JSON.stringify({
      action: 'opened',
      repository: { full_name: 'acme-org/beta-app' },
      pull_request: {
        number: 12,
        base: { ref: 'develop' },
        head: { ref: 'ai/BETA-12', sha: 'deadbeef1234' },
      },
    });
    const wrongSigRes = await postGithubWebhook(
      new Request('http://localhost:3000/api/webhooks/github', {
        method: 'POST',
        headers: {
          'x-github-event': 'pull_request',
          'x-github-delivery': 'gh-wrong-sig-1',
          'x-hub-signature-256': computeHmacSha256(
            betaPayload,
            p1.createdSecrets.githubWebhookSecret
          ),
        },
        body: betaPayload,
      })
    );
    expect(wrongSigRes.status).toBe(401);

    // Signed with Beta secret matches repo without ?project= param and returns 200
    const rightSigRes = await postGithubWebhook(
      new Request('http://localhost:3000/api/webhooks/github', {
        method: 'POST',
        headers: {
          'x-github-event': 'pull_request',
          'x-github-delivery': 'gh-beta-ok-1',
          'x-hub-signature-256': computeHmacSha256(
            betaPayload,
            p2.createdSecrets.githubWebhookSecret
          ),
        },
        body: betaPayload,
      })
    );
    expect(rightSigRes.status).toBe(200);

    // Rotate Beta secret -> old secret rejected 401, new secret accepted 200
    const rotRes = await postRotateProjectSecret(
      new Request(`http://localhost:3000/api/prod/projects/${p2.project.id}/secrets/rotate`, {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({ kind: 'github' }),
      }),
      { params: { id: p2.project.id } }
    );
    const rotatedSecret = (await rotRes.json()).data.secret;
    expect(rotatedSecret).not.toBe(p2.createdSecrets.githubWebhookSecret);

    const staleRes = await postGithubWebhook(
      new Request('http://localhost:3000/api/webhooks/github', {
        method: 'POST',
        headers: {
          'x-github-event': 'pull_request',
          'x-github-delivery': 'gh-beta-stale-1',
          'x-hub-signature-256': computeHmacSha256(
            betaPayload,
            p2.createdSecrets.githubWebhookSecret
          ),
        },
        body: betaPayload,
      })
    );
    expect(staleRes.status).toBe(401);

    const freshRes = await postGithubWebhook(
      new Request('http://localhost:3000/api/webhooks/github', {
        method: 'POST',
        headers: {
          'x-github-event': 'pull_request',
          'x-github-delivery': 'gh-beta-fresh-1',
          'x-hub-signature-256': computeHmacSha256(betaPayload, rotatedSecret),
        },
        body: betaPayload,
      })
    );
    expect(freshRes.status).toBe(200);

    // Outside NODE_ENV=test, webhooks without configured secret must reject (verified via Jira route)
    const origNodeEnv = process.env.NODE_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    try {
      const noSecretJira = await postJiraWebhook(
        new Request('http://localhost:3000/api/webhooks/jira', {
          method: 'POST',
          headers: { 'x-jira-signature': 'sha256=anything' },
          body: JSON.stringify({ webhookEvent: 'jira:issue_created' }),
        })
      );
      expect(noSecretJira.status).toBe(401);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = origNodeEnv;
    }
  });

  it('routes live verification tests and A1 execution using each project own decrypted GitHub, Jira & Gemini credentials', async () => {
    const capturedCalls: Array<{ url: string; headers: Record<string, string> }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const hdrObj: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => {
        hdrObj[k.toLowerCase()] = v;
      });
      capturedCalls.push({ url, headers: hdrObj });

      if (url === 'https://api.github.com/user') {
        return Response.json({ login: 'proj-bot' });
      }
      if (url === 'https://api.github.com/repos/org-a/service-a') {
        return Response.json({ default_branch: 'main', permissions: { push: true } });
      }
      if (url.startsWith('https://api.github.com/repos/org-a/service-a/branches')) {
        return Response.json([{ name: 'main', protected: true }, { name: 'develop', protected: false }]);
      }
      if (url.includes('/git/trees/')) {
        return Response.json({ tree: [{ path: 'src/index.ts', type: 'blob' }] });
      }
      if (url === 'https://org-a.atlassian.net/rest/api/3/myself') {
        return Response.json({ displayName: 'Jira Bot A' });
      }
      if (url === 'https://org-a.atlassian.net/rest/api/3/project/SRVA') {
        return Response.json({ key: 'SRVA' });
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        return Response.json({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      summary: 'Analyzed with per-project Gemini key',
                      clarity_score: 0.95,
                      risk: 'low',
                      acceptance_criteria: [
                        { id: 'AC1', given: 'project keys set', when: 'A1 runs', then: 'uses isolated keys' },
                      ],
                      affected_paths: [{ path: 'src/index.ts', module: 'core', reason: 'Entrypoint' }],
                      implementation_outline: ['Update src/index.ts'],
                      test_plan: ['Verify AC1'],
                      out_of_scope: [],
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50 },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const pRes = await postProdProject(
      new Request('http://localhost:3000/api/prod/projects', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          projectKey: 'SRVA',
          name: 'Service A',
          repoFullName: 'org-a/service-a',
          integrationConfig: {
            githubRepo: 'org-a/service-a',
            githubToken: 'ghp_ProjectSpecificPatForServiceA',
            jiraSiteUrl: 'https://org-a.atlassian.net',
            jiraProjectKey: 'SRVA',
            jiraEmail: 'bot-a@org.io',
            jiraApiToken: 'ATATT3xServiceAJiraToken',
            aiProvider: 'gemini',
            aiModel: 'gemini-2.5-flash',
            aiApiKey: 'AIzaSyServiceAGeminiKeyOnly',
          },
        }),
      })
    );
    const project = (await pRes.json()).data.project;

    // 1. Live integration test endpoints use project's decrypted credentials cleanly
    const ghTest = await postProdIntegrationsTest(
      new Request('http://localhost:3000/api/prod/integrations/test', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({ kind: 'github', projectId: project.id }),
      })
    );
    expect((await ghTest.json()).data.ok).toBe(true);
    expect(
      capturedCalls.some(
        (c) =>
          c.url === 'https://api.github.com/repos/org-a/service-a' &&
          c.headers.authorization === 'Bearer ghp_ProjectSpecificPatForServiceA'
      )
    ).toBe(true);

    const jiraTest = await postProdIntegrationsTest(
      new Request('http://localhost:3000/api/prod/integrations/test', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({ kind: 'jira', projectId: project.id }),
      })
    );
    expect((await jiraTest.json()).data.ok).toBe(true);

    const aiTest = await postProdIntegrationsTest(
      new Request('http://localhost:3000/api/prod/integrations/test', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({ kind: 'ai', projectId: project.id }),
      })
    );
    expect((await aiTest.json()).data.ok).toBe(true);

    // Ensure Gemini key is passed in x-goog-api-key header, NEVER exposed in URL query string
    const geminiCall = capturedCalls.find((c) =>
      c.url.includes('generativelanguage.googleapis.com')
    );
    expect(geminiCall).toBeDefined();
    expect(geminiCall!.headers['x-goog-api-key']).toBe('AIzaSyServiceAGeminiKeyOnly');
    expect(geminiCall!.url).not.toContain('AIzaSyServiceAGeminiKeyOnly');

    // 2. POST branches loads branches with transient token without exposing it in URL
    const brRes = await postProdGithubBranches(
      new Request('http://localhost:3000/api/prod/github/branches', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          repo: 'org-a/service-a',
          githubToken: 'ghp_TransientBranchCheckToken',
        }),
      })
    );
    expect(brRes.status).toBe(200);
    expect(
      capturedCalls.some(
        (c) =>
          c.url.includes('/branches') &&
          c.headers.authorization === 'Bearer ghp_TransientBranchCheckToken'
      )
    ).toBe(true);

    // 3. Create ticket + run A1 step -> uses project-level PAT + Gemini key even with zero global env tokens
    const tktRes = await postProdTicket(
      new Request('http://localhost:3000/api/prod/tickets', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          projectKey: 'SRVA',
          title: 'Use per-project AI and GitHub keys',
          description: 'Ensure A1 scans tree and completes with project key.',
        }),
      })
    );
    const ticket = (await tktRes.json()).data.ticket;

    // Step NEW -> ANALYZING
    await postProdStep(
      new Request(`http://localhost:3000/api/prod/tickets/${ticket.id}/step`, {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({}),
      }),
      { params: { id: ticket.id } }
    );
    // Step ANALYZING -> A1 runs using org-a's PAT and Gemini key
    capturedCalls.length = 0;
    const stepRes = await postProdStep(
      new Request(`http://localhost:3000/api/prod/tickets/${ticket.id}/step`, {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({}),
      }),
      { params: { id: ticket.id } }
    );
    expect(stepRes.status).toBe(200);
    expect(
      capturedCalls.some(
        (c) =>
          c.url.includes('/git/trees/') &&
          c.headers.authorization === 'Bearer ghp_ProjectSpecificPatForServiceA'
      )
    ).toBe(true);
    expect(
      capturedCalls.some(
        (c) =>
          c.url.includes('generativelanguage.googleapis.com') &&
          c.headers['x-goog-api-key'] === 'AIzaSyServiceAGeminiKeyOnly'
      )
    ).toBe(true);
  });

  it('supports multiple encrypted LLM API keys per project, instant active-key switching, per-key verify, and auto-fallback', async () => {
    const geminiKey = 'AIzaSyMultiKeyGeminiPrimary11111';
    const groqKey = 'gsk_MultiKeyGroqBackup22222222222';
    const claudeKey = 'sk-ant-MultiKeyClaudePro33333333';

    // 1. Create project with 3 distinct LLM API keys
    const createRes = await postProdProject(
      new Request('http://localhost:3000/api/prod/projects', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          projectKey: 'MULTI',
          name: 'Multi-LLM Workspace',
          repoFullName: 'acme-org/multi-llm',
          integrationConfig: {
            githubRepo: 'acme-org/multi-llm',
            aiApiKeys: [
              {
                id: 'key-gem',
                label: 'Gemini Primary',
                provider: 'gemini',
                model: 'gemini-3.5-flash',
                apiKey: geminiKey,
              },
              {
                id: 'key-groq',
                label: 'Groq Backup',
                provider: 'groq',
                model: 'llama-3.3-70b-versatile',
                apiKey: groqKey,
              },
              {
                id: 'key-claude',
                label: 'Claude Pro',
                provider: 'anthropic',
                model: 'claude-sonnet-4-6',
                apiKey: claudeKey,
              },
            ],
            activeAiKeyId: 'key-gem',
            aiAutoFallback: true,
          },
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const createdJson = await createRes.json();
    const project = createdJson.data.project;

    // Raw keys must NEVER leak in HTTP response
    const serialized = JSON.stringify(project);
    expect(serialized).not.toContain(geminiKey);
    expect(serialized).not.toContain(groqKey);
    expect(serialized).not.toContain(claudeKey);

    expect(project.integrationConfig.activeAiKeyId).toBe('key-gem');
    expect(project.integrationConfig.aiProvider).toBe('gemini');
    expect(project.integrationConfig.aiModel).toBe('gemini-3.5-flash');
    expect(project.integrationConfig.hasAiApiKey).toBe(true);
    expect(project.integrationConfig.aiAutoFallback).toBe(true);
    expect(project.integrationConfig.aiApiKeys).toHaveLength(3);
    expect(project.integrationConfig.aiApiKeys.every((k: { hasApiKey?: boolean }) => k.hasApiKey)).toBe(true);

    // 2. Instant 1-click switch to Groq Backup via PATCH { activeAiKeyId }
    const switchGroqRes = await patchProdProject(
      new Request(`http://localhost:3000/api/prod/projects/${project.id}`, {
        method: 'PATCH',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          integrationConfig: { activeAiKeyId: 'key-groq' },
        }),
      }),
      { params: { id: project.id } }
    );
    expect(switchGroqRes.status).toBe(200);
    const switchedGroq = (await switchGroqRes.json()).data.project;
    expect(switchedGroq.integrationConfig.activeAiKeyId).toBe('key-groq');
    expect(switchedGroq.integrationConfig.aiProvider).toBe('groq');
    expect(switchedGroq.integrationConfig.aiModel).toBe('llama-3.3-70b-versatile');
    expect(switchedGroq.integrationConfig.aiApiKeys).toHaveLength(3);

    // 3. Switch temporarily to Global Env -> preserves all 3 saved keys
    const switchEnvRes = await patchProdProject(
      new Request(`http://localhost:3000/api/prod/projects/${project.id}`, {
        method: 'PATCH',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          integrationConfig: { activeAiKeyId: '', aiProvider: 'inherit' },
        }),
      }),
      { params: { id: project.id } }
    );
    expect(switchEnvRes.status).toBe(200);
    const switchedEnv = (await switchEnvRes.json()).data.project;
    expect(switchedEnv.integrationConfig.activeAiKeyId).toBeUndefined();
    expect(switchedEnv.integrationConfig.aiProvider).toBe('inherit');
    expect(switchedEnv.integrationConfig.aiApiKeys).toHaveLength(3);

    // 4. Switch back to Gemini Primary & edit label without re-entering keys (preserves secrets!)
    const editMetaRes = await patchProdProject(
      new Request(`http://localhost:3000/api/prod/projects/${project.id}`, {
        method: 'PATCH',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          integrationConfig: {
            aiApiKeys: [
              { id: 'key-gem', label: 'Gemini Renamed', provider: 'gemini', model: 'gemini-3.5-flash' },
              { id: 'key-groq', label: 'Groq Backup', provider: 'groq', model: 'llama-3.3-70b-versatile' },
              { id: 'key-claude', label: 'Claude Pro', provider: 'anthropic', model: 'claude-sonnet-4-6' },
            ],
            activeAiKeyId: 'key-gem',
          },
        }),
      }),
      { params: { id: project.id } }
    );
    expect(editMetaRes.status).toBe(200);
    const editedProj = (await editMetaRes.json()).data.project;
    expect(editedProj.integrationConfig.aiApiKeys[0].label).toBe('Gemini Renamed');
    expect(editedProj.integrationConfig.aiApiKeys[0].hasApiKey).toBe(true);
    expect(editedProj.integrationConfig.aiApiKeys[1].hasApiKey).toBe(true);
    expect(editedProj.integrationConfig.aiApiKeys[2].hasApiKey).toBe(true);

    // 5. Verify individual saved key via /api/prod/integrations/test using aiKeyId
    const seenHeaders: Array<{ url: string; auth?: string; xApiKey?: string; xGoog?: string }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const h = new Headers(init?.headers);
      seenHeaders.push({
        url,
        auth: h.get('authorization') || undefined,
        xApiKey: h.get('x-api-key') || undefined,
        xGoog: h.get('x-goog-api-key') || undefined,
      });

      if (url.includes('api.anthropic.com')) {
        return new Response(
          JSON.stringify({
            content: [{ type: 'text', text: 'OK' }],
            usage: { input_tokens: 5, output_tokens: 2 },
            stop_reason: 'end_turn',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('generativelanguage.googleapis.com')) {
        // Simulate Gemini quota exceeded (429) to test auto-fallback!
        return new Response(`Quota exceeded for key ${geminiKey}`, { status: 429 });
      }

      if (url.includes('api.groq.com')) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    summary: 'Fallback Groq A1 spec succeeded',
                    acceptance_criteria: ['AC1'],
                    affected_modules: ['src/app.ts'],
                    risk_level: 'low',
                    needs_clarification: false,
                    clarification_questions: [],
                  }),
                },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 20, completion_tokens: 30 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response('{}', { status: 200 });
    });

    const verifyClaudeRes = await postProdIntegrationsTest(
      new Request('http://localhost:3000/api/prod/integrations/test', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          kind: 'ai',
          projectId: project.id,
          aiKeyId: 'key-claude',
        }),
      })
    );
    expect(verifyClaudeRes.status).toBe(200);
    const verifyClaudeJson = await verifyClaudeRes.json();
    expect(verifyClaudeJson.data.ok).toBe(true);
    expect(
      seenHeaders.some(
        (c) => c.url.includes('api.anthropic.com') && c.xApiKey === claudeKey
      )
    ).toBe(true);

    // 6. Auto-fallback: Active key is Gemini (returns 429) -> automatically falls back to Groq Backup and succeeds!
    const tktRes = await postProdTicket(
      new Request('http://localhost:3000/api/prod/tickets', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          projectKey: 'MULTI',
          title: 'Verify multi-key auto-fallback on quota error',
          description: 'When Gemini hits 429, Groq Backup should automatically handle A1.',
        }),
      })
    );
    const ticket = (await tktRes.json()).data.ticket;

    await postProdStep(
      new Request(`http://localhost:3000/api/prod/tickets/${ticket.id}/step`, {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({}),
      }),
      { params: { id: ticket.id } }
    );

    seenHeaders.length = 0;
    const stepRes = await postProdStep(
      new Request(`http://localhost:3000/api/prod/tickets/${ticket.id}/step`, {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({}),
      }),
      { params: { id: ticket.id } }
    );
    expect(stepRes.status).toBe(200);
    const stepJson = await stepRes.json();
    expect(stepJson.data.ticket.state).toBe('READY_FOR_DEV');
    expect(seenHeaders.some((c) => c.xGoog === geminiKey)).toBe(true);
    expect(seenHeaders.some((c) => c.auth === `Bearer ${groqKey}`)).toBe(true);
  });
});
