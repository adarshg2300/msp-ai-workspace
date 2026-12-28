import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routeRequest } from '@/index';
import { POST as postProdProject } from '@/routes/prod/projects';
import { POST as postProdTicket } from '@/routes/prod/tickets';
import { POST as postProdStep } from '@/routes/prod/ticketStep';
import {
  extractClarificationAttachment,
  extractTextFromPdfBuffer,
  selectRelevantDocumentSnippet,
} from '@/server/ai/documentExtractor';
import {
  distillKnowledgeFromApprovalRejection,
  distillKnowledgeFromMergedTicket,
  distillKnowledgeFromReviewReport,
  distillKnowledgeFromTestReport,
  listProjectKnowledgeCards,
  retrieveRelevantKnowledge,
  saveOrDeltaUpdateRepoIndex,
  upsertKnowledgeCard,
} from '@/server/ai/projectMemory';
import {
  extractFileSkeleton,
  formatTokenOptimizedRepoFilesForA1,
} from '@/server/ai/repoIndexer';
import { runCostOptimizedCompletion } from '@/server/ai/provider';
import { getTicketDetail, resetMemoryStoreForTest } from '@/server/repositories/mspRepository';
import { resetAutoRunnersForTest } from '@/server/workflow/autoRunner';

const SAME_ORIGIN_HEADERS = {
  'Content-Type': 'application/json',
  origin: 'http://localhost:3000',
};

function buildSyntheticPdfBase64(text: string): string {
  const contentStream = `BT /F1 12 Tf 72 720 Td (${text.replace(/[()\\]/g, '\\$&')}) Tj ET`;
  const compressed = zlib.deflateSync(Buffer.from(contentStream, 'latin1'));
  const header = Buffer.from('%PDF-1.4\n1 0 obj << /Filter /FlateDecode >>\nstream\n', 'latin1');
  const footer = Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1');
  return Buffer.concat([header, compressed, footer]).toString('base64');
}

describe('All 4 Phases: A1 Doubt Gate, Human Clarification Popup, Incremental Repo Blueprint, Self-Growing Memory & Telemetry', () => {
  beforeEach(() => {
    delete process.env.DATABASE_URL;
    delete process.env.MSP_API_KEY;
    delete process.env.AI_PROVIDER;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.GITHUB_TOKEN;
    resetAutoRunnersForTest();
    resetMemoryStoreForTest();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAutoRunnersForTest();
  });

  it('Phase 1 & 2: extracts compressed PDF text, trims to relevant snippet, and skeletonizes large secondary files (~70% token savings)', () => {
    const pdfB64 = buildSyntheticPdfBase64(
      'Orders API Contract: PATCH /api/orders/:id MUST use soft delete via deleted_at column.'
    );
    const extractedText = extractTextFromPdfBuffer(Buffer.from(pdfB64, 'base64'));
    expect(extractedText).toContain('Orders API Contract');
    expect(extractedText).toContain('deleted_at');

    const att = extractClarificationAttachment(
      { name: 'orders-spec.pdf', mimeType: 'application/pdf', contentBase64: pdfB64 },
      'orders soft delete api'
    );
    expect(att?.kind).toBe('pdf');
    expect(att?.summary).toContain('deleted_at');

    // Huge doc trimming keeps only relevant snippet within token cap
    const hugeDoc = [
      'Unrelated intro paragraph about office lunch menus and holiday schedules '.repeat(25),
      'CRITICAL BACKEND RULE: All refund endpoints must be idempotent using idempotency_key header and PostgreSQL transactions.',
      'More unrelated appendix notes about marketing campaigns '.repeat(30),
    ].join('\n\n');
    const snippet = selectRelevantDocumentSnippet(hugeDoc, 'refund endpoint idempotency backend', 400);
    expect(snippet.length).toBeLessThanOrEqual(400);
    expect(snippet).toContain('idempotency_key');

    // File skeletonizer compresses large backend route file while preserving routes, exports & SQL tables
    const bigRouteFile = [
      'import { dbQuery } from "@/server/db/pool";',
      'export interface OrderPayload { id: string; status: string; }',
      'export async function GET(req: Request) {',
      ...Array.from({ length: 80 }, (_, i) => `  const helperStep${i} = ${i} * 2;`),
      '  return new Response("ok");',
      '}',
      'export async function POST(req: Request) {',
      '  // CREATE TABLE orders (id TEXT PRIMARY KEY);',
      ...Array.from({ length: 60 }, (_, i) => `  const postStep${i} = ${i};`),
      '  return new Response("created");',
      '}',
    ].join('\n');

    const sk = extractFileSkeleton('backend/src/routes/orders.ts', bigRouteFile, 800);
    expect(sk.exports).toContain('OrderPayload');
    expect(sk.exports).toContain('GET');
    expect(sk.routes).toContain('GET');
    expect(sk.tables).toContain('orders');
    expect(sk.charsSaved).toBeGreaterThan(bigRouteFile.length * 0.6);

    const formatted = formatTokenOptimizedRepoFilesForA1([
      { path: 'src/a.ts', content: 'export const a = 1;\n'.repeat(100), sha: '1' },
      { path: 'src/b.ts', content: 'export const b = 2;\n'.repeat(100), sha: '2' },
      { path: 'src/c.ts', content: 'export const c = 3;\n'.repeat(100), sha: '3' },
      { path: 'backend/src/routes/orders.ts', content: bigRouteFile, sha: '4' },
    ]);
    expect(formatted.skeletonCount).toBe(1);
    expect(formatted.estimatedTokensSaved).toBeGreaterThan(500);
    expect(formatted.formatted).toContain('FILE SKELETON: backend/src/routes/orders.ts');
  });

  it('Phase 2 & 3: deduplicates repeated rules, supersedes updated rules, caches repo blueprint by SHA, and distills closed-loop lessons', async () => {
    const tenantId = 'tenant-1';
    const projectId = 'proj-mem-1';

    // 1. Insert new human rule
    const first = await upsertKnowledgeCard({
      tenantId,
      projectId,
      cardType: 'human_rule',
      moduleTag: 'backend/orders',
      topicKey: 'soft-delete',
      title: 'Soft delete convention for orders table',
      content: 'Always use deleted_at timestamp for orders table deletions instead of hard DELETE.',
      relatedFiles: ['backend/src/routes/orders.ts'],
      sourceType: 'human_clarification',
      createdBy: 'Tech Lead',
    });
    expect(first.action).toBe('inserted');
    expect(first.card.hitCount).toBe(1);

    // 2. Same / near-duplicate rule -> deduplicated (no duplicate row created!)
    const dup = await upsertKnowledgeCard({
      tenantId,
      projectId,
      cardType: 'human_rule',
      moduleTag: 'backend/orders',
      topicKey: 'soft-delete',
      title: 'Soft delete convention for orders table',
      content: 'Always use deleted_at timestamp for orders table deletions instead of hard DELETE.',
      relatedFiles: ['backend/src/server/repositories/ordersRepo.ts'],
      sourceType: 'human_clarification',
      createdBy: 'Developer',
    });
    expect(dup.action).toBe('deduplicated');
    expect(dup.card.id).toBe(first.card.id);
    expect(dup.card.hitCount).toBe(2);
    expect(dup.card.confidence).toBeGreaterThan(first.card.confidence);
    expect(dup.card.relatedFiles).toContain('backend/src/server/repositories/ordersRepo.ts');

    // 3. Updated rule on same topic_key + module -> supersedes old version cleanly
    const updated = await upsertKnowledgeCard({
      tenantId,
      projectId,
      cardType: 'human_rule',
      moduleTag: 'backend/orders',
      topicKey: 'soft-delete',
      title: 'Soft delete convention for orders table',
      content:
        'Updated policy: set archived_at AND audit_reason columns on orders deletion and emit webhook event.',
      relatedFiles: ['backend/src/routes/orders.ts'],
      sourceType: 'human_clarification',
      createdBy: 'Admin',
    });
    expect(updated.action).toBe('superseded');
    expect(updated.supersededCardId).toBe(first.card.id);

    const activeCards = await listProjectKnowledgeCards(tenantId, projectId, { status: 'active' });
    expect(activeCards).toHaveLength(1);
    expect(activeCards[0].id).toBe(updated.card.id);

    // 4. Closed-loop distillers (A3 test failure, A4 review finding, A5 merge, Human rejection)
    await distillKnowledgeFromTestReport({
      tenantId,
      projectId,
      ticketKey: 'ORD-12',
      report: {
        version: 1,
        ticket: 'ORD-12',
        head_sha: 'abcdef1234',
        iteration: 1,
        verdict: 'FAIL',
        suites: [{ name: 'unit', passed: 4, failed: 1, skipped: 0, duration_ms: 120 }],
        failures: [
          {
            test: 'handles null customerId',
            error: 'TypeError: Cannot read properties of null',
            file: 'backend/src/routes/orders.ts',
            likely_cause: 'Missing null guard on customerId lookup',
            suggested_fix: 'Validate customerId with Zod before querying DB',
          },
        ],
        missing_tests: [],
        traceability: [],
        regression_check: '1 failed',
        changed_line_coverage: 0.65,
        coverage_threshold: 0.8,
        flaky: [],
        env_startup_attempts: 1,
        check_run_name: 'ai/test-verification',
        generated_at: new Date().toISOString(),
      },
    });

    await distillKnowledgeFromReviewReport({
      tenantId,
      projectId,
      ticketKey: 'ORD-12',
      report: {
        version: 1,
        ticket: 'ORD-12',
        head_sha: 'abcdef1234',
        iteration: 1,
        verdict: 'REQUEST_CHANGES',
        findings: [
          {
            id: 'F1',
            severity: 'blocking',
            category: 'security',
            file: 'backend/src/routes/orders.ts',
            line: 42,
            issue: 'SQL interpolation detected in filter query',
            fix_hint: 'Use parameterized $1/$2 placeholders in dbQuery',
            resolved: false,
          },
        ],
        sast_summary: '1 blocking finding',
        scope_compliant: true,
        generated_at: new Date().toISOString(),
      },
    });

    await distillKnowledgeFromMergedTicket({
      tenantId,
      projectId,
      ticketKey: 'ORD-12',
      ticketTitle: 'Fix null customerId crash on orders endpoint',
      ticketCategory: 'Bug fix',
      impl: {
        version: 1,
        ticket: 'ORD-12',
        branch: 'ai/ORD-12-fix-orders',
        pull_request: {
          number: 5,
          title: 'Fix ORD-12',
          url: 'https://github.com/org/repo/pull/5',
          base_branch: 'develop',
          draft: false,
          labels: ['ai-generated'],
        },
        head_sha: 'abcdef1234',
        files_changed: [
          {
            path: 'backend/src/routes/orders.ts',
            status: 'modified',
            added_lines: 12,
            removed_lines: 3,
            diff_preview: '+ zod validation',
          },
        ],
        total_added_lines: 12,
        total_removed_lines: 3,
        commits: [],
        implementation_summary: 'Added Zod null guard and parameterized query in orders route.',
        tests_written: ['orders.test.ts'],
        criteria_to_tests: [],
        local_test_results: {
          formatter: 'PASS',
          linter: 'PASS',
          typecheck: 'PASS',
          unit_tests: 'PASS',
          passed_count: 5,
          failed_count: 0,
        },
        deviations: [],
        diff_budget: { files_limit: 25, lines_limit: 800, within_budget: true },
        generated_at: new Date().toISOString(),
      },
    });

    await distillKnowledgeFromApprovalRejection({
      tenantId,
      projectId,
      ticketKey: 'ORD-13',
      ticketTitle: 'Allow bulk delete orders',
      reason: 'Bulk deletes must require Admin role and never delete invoiced orders',
      actor: 'Tech Lead',
      relatedFiles: ['backend/src/routes/orders.ts'],
    });

    const retrieved = await retrieveRelevantKnowledge({
      tenantId,
      projectId,
      queryText: 'Update orders route delete endpoint and customerId validation',
      moduleHints: ['backend/orders'],
      limit: 5,
    });
    expect(retrieved.cards.length).toBeGreaterThanOrEqual(4);
    expect(retrieved.promptBlock).toContain('LEARNED PROJECT MEMORY');
    expect(retrieved.promptBlock).toContain('parameterized');

    // 5. SHA-cached Repo Blueprint index
    const idx1 = await saveOrDeltaUpdateRepoIndex({
      tenantId,
      projectId,
      repositoryName: 'org/orders-api',
      branch: 'develop',
      headSha: 'sha-11111111',
      repoFiles: ['package.json', 'backend/src/routes/orders.ts'],
      fetchedFiles: [
        { path: 'package.json', content: '{"dependencies":{"express":"4.19.0","pg":"8.12.0"}}', sha: 'p1' },
        { path: 'backend/src/routes/orders.ts', content: 'export async function GET() {}', sha: 'r1' },
      ],
    });
    expect(idx1.cacheHit).toBe(false);
    expect(idx1.snapshot.frameworkSummary).toContain('Express');
    expect(idx1.snapshot.frameworkSummary).toContain('PostgreSQL');

    const idx2 = await saveOrDeltaUpdateRepoIndex({
      tenantId,
      projectId,
      repositoryName: 'org/orders-api',
      branch: 'develop',
      headSha: 'sha-11111111',
      repoFiles: ['package.json', 'backend/src/routes/orders.ts'],
      fetchedFiles: [],
    });
    expect(idx2.cacheHit).toBe(true);
    expect(idx2.snapshot.tokensSavedEstimate).toBeGreaterThan(0);
  });

  it('Phase 2: provider sends Anthropic ephemeral cache_control for staticContextPrefix and discounts cached read tokens by 90%', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: '{"ok":true}' }],
          usage: {
            input_tokens: 10_000,
            cache_read_input_tokens: 8_000,
            output_tokens: 500,
          },
        }),
        { status: 200 }
      );
    });

    const res = await runCostOptimizedCompletion({
      agentId: 'A1',
      risk: 'low',
      providerOverride: 'anthropic',
      apiKeyOverride: 'sk-ant-test-key',
      systemPrompt: 'You are Agent A1.',
      staticContextPrefix: 'CACHED REPO BLUEPRINT + PERMANENT PROJECT RULES',
      userPrompt: 'Ticket ORD-99',
    });

    const systemBlocks = (capturedBody as { system?: Array<{ text: string; cache_control?: { type: string } }> } | null)?.system;
    expect(systemBlocks).toHaveLength(2);
    expect(systemBlocks?.[1].text).toContain('CACHED REPO BLUEPRINT');
    expect(systemBlocks?.[1].cache_control?.type).toBe('ephemeral');
    expect(res.cachedTokens).toBe(8000);
    // Fresh 2000 * $3/M ($0.006) + Cached 8000 * $0.3/M ($0.0024) + Out 500 * $15/M ($0.0075) = $0.0159
    expect(res.estimatedCostUsd).toBe(0.0159);
  });

  it('Phase 1, 3 & 4 E2E: A1 pauses in NEEDS_INFO on doubt, accepts human answers + PDF + link, learns permanent rules, resumes in Delta Mode, and exposes telemetry API', async () => {
    // Create project with Gemini AI key configured
    const projRes = await postProdProject(
      new Request('http://localhost:4000/api/prod/projects', {
        method: 'POST',
        headers: { ...SAME_ORIGIN_HEADERS, 'x-user-role': 'Admin' },
        body: JSON.stringify({
          projectKey: 'MEM',
          name: 'Orders Backend',
          integrationConfig: {
            githubRepo: '',
            aiProvider: 'gemini',
            aiApiKey: 'AIzaTestKey123456',
            workingBranch: 'develop',
            protectedBranch: 'master',
          },
        }),
      })
    );
    expect(projRes.status).toBe(201);
    const projJson = (await projRes.json()) as { data: { project: { id: string } } };
    const projectId = projJson.data.project.id;

    // Create ambiguous backend ticket
    const tickRes = await postProdTicket(
      new Request('http://localhost:4000/api/prod/tickets', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          projectId,
          title: 'Update invoice cancellation flow',
          description: 'Handle invoice cancellation cleanly in backend.',
          category: 'Backend API',
          risk: 'low',
        }),
      })
    );
    const tickJson = (await tickRes.json()) as { data: { ticket: { id: string; ticketKey: string } } };
    const ticketId = tickJson.data.ticket.id;

    // Mock Gemini: Call 1 returns low clarity + open_questions -> triggers NEEDS_INFO!
    // Call 2 (Delta Re-run after human popup) sees human answers + PDF snippet + learned memory -> READY!
    const seenPrompts: string[] = [];
    let callNum = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('generativelanguage.googleapis.com')) {
        callNum += 1;
        const body = JSON.parse(String(init?.body || '{}')) as {
          systemInstruction?: { parts?: Array<{ text?: string }> };
          contents?: Array<{ parts?: Array<{ text?: string }> }>;
        };
        const fullPrompt = `${body.systemInstruction?.parts?.[0]?.text || ''}\n---\n${body.contents?.[0]?.parts?.[0]?.text || ''}`;
        seenPrompts.push(fullPrompt);

        if (callNum === 1) {
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  finishReason: 'STOP',
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          status: 'NEEDS_INFO',
                          needs_clarification: true,
                          summary: 'Invoice cancellation policy and refund side-effect are unspecified.',
                          clarity_score: 0.58,
                          confidence_breakdown: {
                            requirement: 0.52,
                            backend_impact: 0.6,
                            file_certainty: 0.75,
                          },
                          ambiguities: [
                            'Should cancelled invoices soft-delete or transition status to VOID?',
                          ],
                          change_scope: 'backend_contract_change',
                          risk: 'low',
                          acceptance_criteria: [],
                          affected_paths: [
                            { path: 'backend/src/routes/invoices.ts', action: 'modify', module: 'invoices', reason: 'Invoice endpoint' },
                          ],
                          implementation_outline: [],
                          test_plan: [],
                          out_of_scope: [],
                          open_questions: [
                            {
                              id: 'Q1',
                              number: 1,
                              question: 'Should invoice cancellation set status=VOID or hard-delete the row?',
                              category: 'acceptance_criteria',
                              suggested_options: ['Set status=VOID (soft cancel)', 'Hard delete row'],
                              needs_reference: 'pdf',
                              reason: 'Prevents breaking billing ledger integrity',
                            },
                          ],
                        }),
                      },
                    ],
                  },
                },
              ],
              usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 220, cachedContentTokenCount: 200 },
            }),
            { status: 200 }
          );
        }

        // Call 2 (after human clarification popup): returns READY spec!
        return new Response(
          JSON.stringify({
            candidates: [
              {
                finishReason: 'STOP',
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        status: 'READY',
                        needs_clarification: false,
                        summary: 'Set invoice status to VOID with cancelled_at timestamp per Billing PDF.',
                        clarity_score: 0.94,
                        confidence_breakdown: {
                          requirement: 0.96,
                          backend_impact: 0.92,
                          file_certainty: 0.94,
                        },
                        ambiguities: [],
                        change_scope: 'small_safe',
                        risk: 'low',
                        acceptance_criteria: [
                          {
                            id: 'AC1',
                            given: 'An unpaid invoice exists',
                            when: 'POST /api/invoices/:id/cancel is called',
                            then: 'Invoice status transitions to VOID and cancelled_at is recorded',
                          },
                        ],
                        affected_paths: [
                          { path: 'backend/src/routes/invoices.ts', action: 'modify', module: 'invoices', reason: 'Add VOID transition' },
                        ],
                        implementation_outline: ['Update invoices route to set status=VOID'],
                        test_plan: ['Unit test VOID transition'],
                        out_of_scope: ['Paid invoice refunds'],
                        open_questions: [],
                      }),
                    },
                  ],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 420, candidatesTokenCount: 200, cachedContentTokenCount: 260 },
          }),
          { status: 200 }
        );
      }
      return new Response('Not found', { status: 404 });
    });

    // Step 1: NEW -> ANALYZING
    const s1 = await postProdStep(
      new Request(`http://localhost:4000/api/prod/tickets/${ticketId}/step`, {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({}),
      }),
      { params: { id: ticketId } }
    );
    expect(s1.status).toBe(200);

    // Step 2: ANALYZING -> A1 detects doubt -> pauses in NEEDS_INFO!
    const s2 = await postProdStep(
      new Request(`http://localhost:4000/api/prod/tickets/${ticketId}/step`, {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({}),
      }),
      { params: { id: ticketId } }
    );
    const s2Json = (await s2.json()) as { data: { ticket: { state: string }; spec: { status: string; open_questions: Array<{ id: string; suggested_options?: string[]; needs_reference?: string }> } } };
    expect(s2.status).toBe(200);
    expect(s2Json.data.ticket.state).toBe('NEEDS_INFO');
    expect(s2Json.data.spec.status).toBe('NEEDS_INFO');
    expect(s2Json.data.spec.open_questions[0].suggested_options).toContain('Set status=VOID (soft cancel)');
    expect(s2Json.data.spec.open_questions[0].needs_reference).toBe('pdf');

    // Step 3: Human responds via Clarification Popup with answer + PDF attachment + reference link + saveAsProjectRule=true
    const pdfB64 = buildSyntheticPdfBase64(
      'Billing Spec PDF: Cancelled invoices must always set status=VOID and record cancelled_at.'
    );
    const s3 = await postProdStep(
      new Request(`http://localhost:4000/api/prod/tickets/${ticketId}/step`, {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          clarificationAnswers: { Q1: 'Set status=VOID (soft cancel)' },
          clarificationAttachments: [
            { name: 'billing-policy.pdf', mimeType: 'application/pdf', contentBase64: pdfB64 },
          ],
          clarificationLinks: ['https://docs.company.internal/billing-void-spec'],
          additionalNotes: 'Keep this a small backend change in invoices.ts only.',
          saveAsProjectRule: true,
        }),
      }),
      { params: { id: ticketId } }
    );
    const s3Json = (await s3.json()) as { data: { ticket: { state: string }; rulesLearned: number; attachmentsExtracted: number } };
    expect(s3.status).toBe(200);
    expect(s3Json.data.ticket.state).toBe('ANALYZING');
    expect(s3Json.data.rulesLearned).toBeGreaterThanOrEqual(3);
    expect(s3Json.data.attachmentsExtracted).toBe(2);

    // Step 4: A1 Delta Re-run receives human answers, extracted PDF snippet, and learned memory -> READY_FOR_DEV!
    const s4 = await postProdStep(
      new Request(`http://localhost:4000/api/prod/tickets/${ticketId}/step`, {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({}),
      }),
      { params: { id: ticketId } }
    );
    const s4Json = (await s4.json()) as { data: { ticket: { state: string } } };
    expect(s4.status).toBe(200);
    expect(s4Json.data.ticket.state).toBe('READY_FOR_DEV');

    // Verify Call 2 prompt received DELTA RE-RUN MODE + human answers + PDF text + LEARNED PROJECT MEMORY
    expect(seenPrompts[1]).toContain('DELTA RE-RUN MODE');
    expect(seenPrompts[1]).toContain('Set status=VOID (soft cancel)');
    expect(seenPrompts[1]).toContain('Billing Spec PDF');
    expect(seenPrompts[1]).toContain('LEARNED PROJECT MEMORY');

    const detail = await getTicketDetail('tenant-msp-default', ticketId);
    const latestSpec = detail?.contracts.filter((c) => c.contractKind === 'RequirementSpec').pop()?.payload as {
      status: string;
      clarity_score: number;
      knowledge_cards_used?: string[];
      clarification_attachments?: Array<{ name: string }>;
    };
    expect(latestSpec.status).toBe('READY');
    expect(latestSpec.clarity_score).toBe(0.94);
    expect((latestSpec.knowledge_cards_used || []).length).toBeGreaterThan(0);
    expect(latestSpec.clarification_attachments?.some((a) => a.name === 'billing-policy.pdf')).toBe(true);

    // Phase 4: Verify Memory & Telemetry HTTP API via routeRequest
    const memRes = await routeRequest(
      new Request(`http://localhost:4000/api/prod/projects/${projectId}/memory`, {
        method: 'GET',
        headers: SAME_ORIGIN_HEADERS,
      })
    );
    expect(memRes.status).toBe(200);
    const memJson = (await memRes.json()) as {
      ok: boolean;
      data: {
        cards: Array<{ id: string }>;
        telemetry: {
          activeCards: number;
          learningMetrics: {
            ticketsAnalyzed: number;
            clarificationsTriggered: number;
            totalCachedTokens: number;
            cacheHitPercent: number;
          };
        };
      };
    };
    expect(memJson.ok).toBe(true);
    expect(memJson.data.telemetry.activeCards).toBeGreaterThanOrEqual(3);
    expect(memJson.data.telemetry.learningMetrics.ticketsAnalyzed).toBe(1);
    expect(memJson.data.telemetry.learningMetrics.clarificationsTriggered).toBe(1);
    expect(memJson.data.telemetry.learningMetrics.totalCachedTokens).toBe(460);
    expect(memJson.data.telemetry.learningMetrics.cacheHitPercent).toBeGreaterThan(40);

    // Train via POST /memory/cards and verify dedup + DELETE archive
    const addRes = await routeRequest(
      new Request(`http://localhost:4000/api/prod/projects/${projectId}/memory/cards`, {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          title: 'Always return RFC7807 error shape',
          content: 'Backend errors must return { ok: false, error: { code, message } }.',
          cardType: 'human_rule',
          moduleTag: 'backend/http',
        }),
      })
    );
    expect(addRes.status).toBe(201);
    const addJson = (await addRes.json()) as { data: { action: string; card: { id: string } } };
    expect(addJson.data.action).toBe('inserted');

    const delRes = await routeRequest(
      new Request(
        `http://localhost:4000/api/prod/projects/${projectId}/memory/cards/${addJson.data.card.id}`,
        { method: 'DELETE', headers: SAME_ORIGIN_HEADERS }
      )
    );
    expect(delRes.status).toBe(200);
  });
});
