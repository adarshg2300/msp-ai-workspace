import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getHealth } from '@/routes/health';
import { GET as getAgents } from '@/routes/agents';
import { POST as validateContractRoute } from '@/routes/contractsValidate';
import { POST as syncJiraRoute } from '@/routes/prod/syncJira';
import { POST as jiraWebhook } from '@/routes/webhooks/jira';
import { POST as githubWebhook } from '@/routes/webhooks/github';
import {
  clearDeliveryCacheForTest,
  computeHmacSha256,
  verifyHmacSha256,
} from '@/server/webhooks/verifySignature';
import type { RequirementSpec } from '@/domain/contracts/schemas';

const SAMPLE_VALID_SPEC: RequirementSpec = {
  ticket: 'MSP-1001',
  version: 1,
  status: 'READY',
  clarity_score: 0.92,
  risk: 'low',
  risk_reasons: [],
  summary: 'Sample valid requirement spec for contract validation test.',
  acceptance_criteria: [
    {
      id: 'AC1',
      given: 'an active workspace',
      when: 'contract validation runs',
      then: 'valid spec passes Zod validation',
    },
  ],
  affected: [{ path: 'backend/src/routes/health.ts', module: 'health', reason: 'Test target' }],
  business_rules_checked: ['develop-only target branch verified'],
  implementation_outline: ['Validate payload'],
  test_plan: ['Run unit test'],
  out_of_scope: ['Direct merges to master'],
  open_questions: [],
  generated_at: new Date().toISOString(),
};

describe('Standalone Backend API Routes & Server Webhook Security', () => {
  beforeEach(() => {
    clearDeliveryCacheForTest();
  });

  it('GET /api/health returns healthy architecture metadata', async () => {
    const res = await getHealth();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data.status).toBe('healthy');
    expect(body.data.architecture.agents).toEqual(['A1', 'A2', 'A3', 'A4', 'A5']);
  });

  it('GET /api/agents exposes all 5 independent agents and invariants', async () => {
    const res = await getAgents();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data.agents).toHaveLength(5);
    expect(body.data.invariants.testingBeforeReview).toBe(true);
    expect(body.data.invariants.allowedAutonomousTargetBranch).toBe('develop');
  });

  it('POST /api/contracts/validate accepts valid RequirementSpec and rejects invalid payload', async () => {
    const validSpec = SAMPLE_VALID_SPEC;

    const validReq = new Request('http://localhost:3000/api/contracts/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contract: 'RequirementSpec', payload: validSpec }),
    });
    const validRes = await validateContractRoute(validReq);
    expect(validRes.status).toBe(200);

    const invalidReq = new Request('http://localhost:3000/api/contracts/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contract: 'RequirementSpec', payload: { ticket: '' } }),
    });
    const invalidRes = await validateContractRoute(invalidReq);
    expect(invalidRes.status).toBe(422);
  });

  it('POST /api/webhooks/jira verifies HMAC, deduplicates retries, and ignores self-authored bot events', async () => {
    const secret = 'msp-demo-jira-secret';
    const raw = JSON.stringify({
      webhookEvent: 'jira:issue_created',
      deliveryId: 'dlv-unit-001',
      issue: { key: 'MSP-2001', fields: { labels: ['ai-eligible'] } },
      user: { displayName: 'Priya Nair' },
    });
    const sig = computeHmacSha256(raw, secret);
    expect(verifyHmacSha256(raw, sig, secret)).toBe(true);

    // 1. Invalid signature -> 401
    const badRes = await jiraWebhook(
      new Request('http://localhost:3000/api/webhooks/jira', {
        method: 'POST',
        headers: { 'x-jira-signature': 'sha256=tampered' },
        body: raw,
      })
    );
    expect(badRes.status).toBe(401);

    // 2. Valid signature -> 200 ACCEPTED
    const okRes = await jiraWebhook(
      new Request('http://localhost:3000/api/webhooks/jira', {
        method: 'POST',
        headers: { 'x-jira-signature': sig },
        body: raw,
      })
    );
    expect(okRes.status).toBe(200);
    expect((await okRes.json()).data.decision).toBe('ACCEPTED');

    // 3. Duplicate delivery -> 200 DEDUPLICATED
    const dupRes = await jiraWebhook(
      new Request('http://localhost:3000/api/webhooks/jira', {
        method: 'POST',
        headers: { 'x-jira-signature': sig },
        body: raw,
      })
    );
    expect(dupRes.status).toBe(200);
    expect((await dupRes.json()).data.decision).toBe('DEDUPLICATED');

    // 4. Bot loop prevention -> 200 IGNORED_BOT
    const botRaw = JSON.stringify({
      webhookEvent: 'comment_created',
      deliveryId: 'dlv-unit-bot',
      issue: { key: 'MSP-2001' },
      comment: { author: { displayName: 'msp-ai-bot' } },
    });
    const botSig = computeHmacSha256(botRaw, secret);
    const botRes = await jiraWebhook(
      new Request('http://localhost:3000/api/webhooks/jira', {
        method: 'POST',
        headers: { 'x-jira-signature': botSig },
        body: botRaw,
      })
    );
    expect(botRes.status).toBe(200);
    expect((await botRes.json()).data.decision).toBe('IGNORED_BOT');
  });

  it('POST /api/webhooks/github blocks pull requests targeting master and allows develop', async () => {
    const secret = 'msp-demo-github-secret';
    const masterPayload = JSON.stringify({
      action: 'opened',
      repository: { full_name: 'acme/api' },
      pull_request: { number: 99, base: { ref: 'master' }, head: { ref: 'ai/MSP-99', sha: 'abc1234' } },
    });
    const masterRes = await githubWebhook(
      new Request('http://localhost:3000/api/webhooks/github', {
        method: 'POST',
        headers: {
          'x-github-event': 'pull_request',
          'x-github-delivery': 'gh-master-1',
          'x-hub-signature-256': computeHmacSha256(masterPayload, secret),
        },
        body: masterPayload,
      })
    );
    expect(masterRes.status).toBe(403);

    const developPayload = JSON.stringify({
      action: 'opened',
      repository: { full_name: 'acme/api' },
      pull_request: { number: 100, base: { ref: 'develop' }, head: { ref: 'ai/MSP-100', sha: 'def5678' } },
    });
    const developRes = await githubWebhook(
      new Request('http://localhost:3000/api/webhooks/github', {
        method: 'POST',
        headers: {
          'x-github-event': 'pull_request',
          'x-github-delivery': 'gh-dev-1',
          'x-hub-signature-256': computeHmacSha256(developPayload, secret),
        },
        body: developPayload,
      })
    );
    expect(developRes.status).toBe(200);
    expect((await developRes.json()).data.decision).toBe('ACCEPTED');
  });

  it('POST /api/prod/tickets/sync-jira sends bounded JQL and falls back to discovered Jira project keys on 400 unbounded error', async () => {
    const prevBase = process.env.JIRA_BASE_URL;
    const prevEmail = process.env.JIRA_EMAIL;
    const prevToken = process.env.JIRA_API_TOKEN;
    process.env.JIRA_BASE_URL = 'https://example.atlassian.net';
    process.env.JIRA_EMAIL = 'bot@example.com';
    process.env.JIRA_API_TOKEN = 'test-token';

    const capturedBodies: Array<{ jql?: string; fields?: string[] }> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/rest/api/3/search/jql')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { jql?: string; fields?: string[] };
        capturedBodies.push(parsed);
        // First call simulates a strict Jira instance returning 400 Unbounded
        if (capturedBodies.length === 1) {
          return new Response(
            JSON.stringify({
              errorMessages: [
                'Unbounded JQL queries are not allowed here. Please add a search restriction to your query.',
              ],
              errors: {},
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            issues: [
              {
                key: 'KAN-42',
                fields: {
                  summary: 'Live Jira Task Test',
                  description: 'Created in Jira Cloud',
                  priority: { name: 'High' },
                  issuetype: { name: 'Task' },
                  project: { key: 'KAN' },
                  reporter: { displayName: 'Adarsh' },
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/rest/api/3/project/search')) {
        return new Response(
          JSON.stringify({ values: [{ key: 'KAN' }, { key: 'MSP' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response('Not found', { status: 404 });
    });

    try {
      const res = await syncJiraRoute(
        new Request('http://localhost:3000/api/prod/tickets/sync-jira', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            origin: 'http://localhost:3000',
          },
          body: JSON.stringify({}),
        })
      );

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.data.importedCount).toBe(1);
      expect(body.data.importedKeys).toEqual(['KAN-42']);
      expect(capturedBodies).toHaveLength(2);
      expect(capturedBodies[0].jql).toBe('updated >= -90d ORDER BY updated DESC');
      expect(capturedBodies[0].fields).toContain('key');
      expect(capturedBodies[1].jql).toBe('project IN ("KAN", "MSP") ORDER BY updated DESC');
    } finally {
      fetchSpy.mockRestore();
      if (prevBase === undefined) delete process.env.JIRA_BASE_URL;
      else process.env.JIRA_BASE_URL = prevBase;
      if (prevEmail === undefined) delete process.env.JIRA_EMAIL;
      else process.env.JIRA_EMAIL = prevEmail;
      if (prevToken === undefined) delete process.env.JIRA_API_TOKEN;
      else process.env.JIRA_API_TOKEN = prevToken;
    }
  });
});
