import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postJiraWebhook } from '@/routes/webhooks/jira';
import {
  clearJiraCommentCacheForTest,
  isMspBotCommentBody,
  MSP_BOT_COMMENT_MARKER,
  postJiraNeedsInfoComment,
} from '@/server/jira/commentService';
import {
  createProject,
  createTicket,
  getTicketDetail,
  resetMemoryStoreForTest,
} from '@/server/repositories/mspRepository';
import {
  clearDeliveryCacheForTest,
  computeHmacSha256,
} from '@/server/webhooks/verifySignature';
import { executeProdTicketStep } from '@/server/workflow/stepExecutor';

const TENANT = 'tenant-msp-default';

describe('Jira Auto-Comment on NEEDS_INFO & 2-Way Comment Resume', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    delete process.env.DATABASE_URL;
    resetMemoryStoreForTest();
    clearJiraCommentCacheForTest();
    clearDeliveryCacheForTest();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  async function setupJiraMultiRepoProject() {
    return createProject(TENANT, {
      projectKey: 'SHOP',
      name: 'Shop Multi-Repo',
      ticketSystem: 'Jira',
      integrationConfig: {
        jiraSiteUrl: 'https://acme-shop.atlassian.net',
        jiraProjectKey: 'SHOP',
        jiraEmail: 'qa-bot@acme.com',
        jiraApiToken: 'jira_secret_token_abc123456',
        jiraWebhookSecret: 'shop-jira-webhook-secret',
        aiProvider: 'none',
      },
      repositories: [
        {
          fullName: 'acme/shop-web',
          role: 'web',
          label: 'Web Frontend',
          workingBranch: 'develop',
          protectedBranch: 'main',
          routingTags: ['web', 'frontend'],
          techStack: ['Next.js', 'React'],
          isDefault: true,
        },
        {
          fullName: 'acme/shop-mobile',
          role: 'mobile',
          label: 'Mobile App',
          workingBranch: 'dev-mobile',
          protectedBranch: 'main',
          routingTags: ['mobile', 'ios', 'android'],
          techStack: ['Flutter', 'Dart'],
        },
      ],
    });
  }

  it('automatically posts a structured ADF clarification comment on Jira when a ticket pauses in NEEDS_INFO', async () => {
    const project = await setupJiraMultiRepoProject();
    const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      fetchCalls.push({ url, init });
      return new Response(JSON.stringify({ id: '90012' }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const created = await createTicket(TENANT, 'Jira Auto-Sync', {
      projectId: project.id,
      ticketKey: 'SHOP-101',
      title: 'Fix checkout discount display',
      description: 'Discount amount is truncated on checkout summary.',
      allowUnresolvedRepo: true,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // Step 1: NEW -> ANALYZING
    await executeProdTicketStep({ tenantId: TENANT, ticketIdOrKey: created.ticket.id, actor: 'Orchestrator' });

    // Step 2: ANALYZING -> NEEDS_INFO (unresolved multi-repo) -> auto-comments on Jira!
    const step2 = await executeProdTicketStep({
      tenantId: TENANT,
      ticketIdOrKey: created.ticket.id,
      actor: 'Orchestrator',
    });
    expect(step2.ok).toBe(true);
    if (!step2.ok) return;

    expect((step2.data.ticket as { state: string }).state).toBe('NEEDS_INFO');
    expect(step2.data.jiraCommentPosted).toBe(true);
    expect(String(step2.data.jiraCommentUrl)).toContain('SHOP-101?focusedCommentId=90012');

    const jiraCall = fetchCalls.find((c) => c.url.includes('/rest/api/3/issue/SHOP-101/comment'));
    expect(jiraCall).toBeTruthy();
    expect(jiraCall?.init?.method).toBe('POST');

    const authHeader = (jiraCall?.init?.headers as Record<string, string>)?.Authorization;
    expect(authHeader).toBe(
      `Basic ${Buffer.from('qa-bot@acme.com:jira_secret_token_abc123456').toString('base64')}`
    );

    const parsedBody = JSON.parse(String(jiraCall?.init?.body || '{}')) as { body: unknown };
    expect(isMspBotCommentBody(parsedBody.body)).toBe(true);
    expect(JSON.stringify(parsedBody.body)).toContain(MSP_BOT_COMMENT_MARKER);
    expect(JSON.stringify(parsedBody.body)).toContain('acme/shop-web');
    expect(JSON.stringify(parsedBody.body)).toContain('acme/shop-mobile');
  });

  it('deduplicates Jira clarification comments for the same specVersion and stays non-blocking on Jira 503 outage', async () => {
    const project = await setupJiraMultiRepoProject();
    let callCount = 0;

    globalThis.fetch = vi.fn(async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response(JSON.stringify({ id: '77701' }), { status: 201 });
      }
      return new Response('Jira 503 Service Unavailable for qa-bot@acme.com', { status: 503 });
    }) as unknown as typeof fetch;

    const first = await postJiraNeedsInfoComment({
      tenantId: TENANT,
      ticketId: 'tkt-1',
      ticketKey: 'SHOP-202',
      project,
      specVersion: 1,
      headline: 'Clarification Needed',
      summary: 'Need exact API error code for expired promo.',
      questions: [
        {
          id: 'Q1',
          number: 1,
          question: 'Should expired promo codes return HTTP 400 or 422?',
          category: 'acceptance_criteria',
        },
      ],
    });
    expect(first.posted).toBe(true);
    expect(callCount).toBe(1);

    // Same specVersion -> deduplicated (no second HTTP call)
    const dup = await postJiraNeedsInfoComment({
      tenantId: TENANT,
      ticketId: 'tkt-1',
      ticketKey: 'SHOP-202',
      project,
      specVersion: 1,
      headline: 'Clarification Needed',
      summary: 'Need exact API error code for expired promo.',
      questions: [
        {
          id: 'Q1',
          number: 1,
          question: 'Should expired promo codes return HTTP 400 or 422?',
          category: 'acceptance_criteria',
        },
      ],
    });
    expect(dup.posted).toBe(false);
    expect(dup.deduplicated).toBe(true);
    expect(callCount).toBe(1);

    // Next specVersion hitting Jira 503 -> returns ok=false gracefully with secrets redacted
    const failed = await postJiraNeedsInfoComment({
      tenantId: TENANT,
      ticketId: 'tkt-1',
      ticketKey: 'SHOP-202',
      project,
      specVersion: 2,
      headline: 'Clarification Needed v2',
      summary: 'Follow-up question.',
      questions: [
        {
          id: 'Q2',
          number: 1,
          question: 'Should coupon codes be case-insensitive?',
          category: 'edge_cases',
        },
      ],
    });
    expect(failed.ok).toBe(false);
    expect(failed.posted).toBe(false);
    expect(failed.reason).not.toContain('qa-bot@acme.com');
    expect(failed.reason).not.toContain('jira_secret_token_abc123456');
  });

  it('ignores self-authored [MSP-AI-BOT] Jira comments in webhook and auto-resumes NEEDS_INFO when a human replies on Jira', async () => {
    const project = await setupJiraMultiRepoProject();
    const mobileRepo = project.repositories.find((r) => r.role === 'mobile')!;

    // Silence outbound Jira comment fetch during NEEDS_INFO pause
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ id: '991' }), { status: 201 })) as unknown as typeof fetch;

    const created = await createTicket(TENANT, 'Jira Webhook', {
      projectId: project.id,
      ticketKey: 'SHOP-303',
      title: 'Fix login spinner',
      description: 'Spinner never hides after timeout.',
      allowUnresolvedRepo: true,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    await executeProdTicketStep({ tenantId: TENANT, ticketIdOrKey: created.ticket.id, actor: 'Orchestrator' });
    await executeProdTicketStep({ tenantId: TENANT, ticketIdOrKey: created.ticket.id, actor: 'Orchestrator' });

    // 1. Self-authored bot comment posted under a human Jira user's name MUST be ignored (no infinite loop!)
    const botBodyStr = JSON.stringify({
      webhookEvent: 'comment_created',
      deliveryId: 'deliv-bot-1',
      issue: { key: 'SHOP-303', fields: { project: { key: 'SHOP' } } },
      comment: {
        author: { displayName: 'Priya Sharma' },
        body: `${MSP_BOT_COMMENT_MARKER} Clarification Needed Before AI Writes Code (NEEDS_INFO)`,
      },
    });
    const botRes = await postJiraWebhook(
      new Request('http://localhost:3000/api/webhooks/jira?project=SHOP', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-jira-signature': computeHmacSha256(botBodyStr, 'shop-jira-webhook-secret'),
        },
        body: botBodyStr,
      })
    );
    const botJson = await botRes.json();
    expect(botJson.data.decision).toBe('IGNORED_BOT');

    // 2. Real human reply on Jira naming the mobile repo -> locks repo & resumes ticket to ANALYZING!
    const humanBodyStr = JSON.stringify({
      webhookEvent: 'comment_created',
      deliveryId: 'deliv-human-2',
      issue: { key: 'SHOP-303', fields: { project: { key: 'SHOP' } } },
      comment: {
        author: { displayName: 'Priya Sharma' },
        body: '1: Please apply this fix in acme/shop-mobile (Flutter app) and hide spinner after 10s timeout.',
      },
    });
    const humanRes = await postJiraWebhook(
      new Request('http://localhost:3000/api/webhooks/jira?project=SHOP', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-jira-signature': computeHmacSha256(humanBodyStr, 'shop-jira-webhook-secret'),
        },
        body: humanBodyStr,
      })
    );
    const humanJson = await humanRes.json();
    expect(humanJson.ok).toBe(true);
    expect(humanJson.data.action).toBe('CLARIFICATION_RESUMED');
    expect(humanJson.data.clarificationResumed).toBe(true);

    const updated = await getTicketDetail(TENANT, created.ticket.id);
    expect(updated?.ticket.state).toBe('ANALYZING');
    expect(updated?.ticket.repositoryId).toBe(mobileRepo.id);
    expect(updated?.ticket.repositoryName).toBe('acme/shop-mobile');
    expect(updated?.ticket.targetBranch).toBe('dev-mobile');
  });
});
