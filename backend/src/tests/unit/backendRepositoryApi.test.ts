import { beforeEach, describe, expect, it } from 'vitest';
import { GET as getBudget } from '@/routes/budget';
import { GET as getAudit } from '@/routes/audit';
import { GET as getProjects, POST as postProject } from '@/routes/projects';
import { GET as getTickets, POST as postTicket } from '@/routes/tickets';
import { GET as getTicketById } from '@/routes/ticketById';
import { POST as postTransition } from '@/routes/ticketTransition';
import { POST as postContract } from '@/routes/ticketContracts';
import { POST as postApprovalDecide } from '@/routes/approvalDecide';
import { GET as getProdStatus } from '@/routes/prod/status';
import { POST as postProdStep } from '@/routes/prod/ticketStep';
import { POST as postProdStop } from '@/routes/prod/ticketStop';
import { resetMemoryStoreForTest } from '@/server/repositories/mspRepository';
import type { RequirementSpec } from '@/domain/contracts/schemas';

const SAMPLE_VALID_SPEC: RequirementSpec = {
  ticket: 'MSP-1001',
  version: 1,
  status: 'READY',
  clarity_score: 0.94,
  risk: 'low',
  risk_reasons: [],
  summary: 'Add health latency field to API response on develop.',
  acceptance_criteria: [
    {
      id: 'AC1',
      given: 'the backend API is running',
      when: 'GET /api/health is called',
      then: 'response includes database.latencyMs',
    },
  ],
  affected: [{ path: 'backend/src/routes/health.ts', module: 'health', reason: 'Expose latency metric' }],
  business_rules_checked: ['develop-only target branch verified'],
  implementation_outline: ['Return latencyMs in health response'],
  test_plan: ['Verify /api/health returns numeric latency'],
  out_of_scope: ['Direct merges to master/main'],
  open_questions: [],
  generated_at: new Date().toISOString(),
};

describe('Production Backend REST API (Tickets, Projects, Transitions, Contracts, Budget, RBAC)', () => {
  beforeEach(() => {
    delete process.env.DATABASE_URL;
    delete process.env.MSP_API_KEY;
    delete process.env.AI_PROVIDER;
    resetMemoryStoreForTest();
  });

  it('lists and creates projects with Admin RBAC, and blocks Viewer role', async () => {
    const listRes = await getProjects(new Request('http://localhost:3000/api/projects'));
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    expect(listBody.data.count).toBeGreaterThanOrEqual(1);

    const viewerRes = await postProject(
      new Request('http://localhost:3000/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-user-role': 'Viewer' },
        body: JSON.stringify({ projectKey: 'FIN', name: 'FinTech Service' }),
      })
    );
    expect(viewerRes.status).toBe(403);

    const adminRes = await postProject(
      new Request('http://localhost:3000/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-user-role': 'Admin' },
        body: JSON.stringify({
          projectKey: 'FIN',
          name: 'FinTech Service',
          repoFullName: 'acme/fintech-api',
        }),
      })
    );
    expect(adminRes.status).toBe(201);
    const created = await adminRes.json();
    expect(created.data.project.projectKey).toBe('FIN');
  });

  it('enforces API key authentication when MSP_API_KEY is configured', async () => {
    process.env.MSP_API_KEY = 'super-secret-key';

    const unauthRes = await postTicket(
      new Request('http://localhost:3000/api/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Fix bug', description: 'Details here' }),
      })
    );
    expect(unauthRes.status).toBe(401);

    const authRes = await postTicket(
      new Request('http://localhost:3000/api/tickets', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': 'super-secret-key',
        },
        body: JSON.stringify({ title: 'Fix bug', description: 'Details here' }),
      })
    );
    expect(authRes.status).toBe(201);
  });

  it('blocks tickets targeting master branch and allows develop branch', async () => {
    const masterRes = await postTicket(
      new Request('http://localhost:3000/api/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Deploy directly to master',
          description: 'Must be blocked by Layer 2 guardrail',
          targetBranch: 'master',
        }),
      })
    );
    expect(masterRes.status).toBe(403);

    const devRes = await postTicket(
      new Request('http://localhost:3000/api/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticketKey: 'MSP-5555',
          title: 'Add health latency field',
          description: 'Include DB latencyMs in health payload',
          targetBranch: 'develop',
        }),
      })
    );
    expect(devRes.status).toBe(201);

    const listRes = await getTickets(
      new Request('http://localhost:3000/api/tickets?search=MSP-5555')
    );
    const listBody = await listRes.json();
    expect(listBody.data.count).toBe(1);
    expect(listBody.data.tickets[0].targetBranch).toBe('develop');
  });

  it('enforces deterministic workflow transitions and stores Zod-validated contracts', async () => {
    // Forbidden jump NEW -> IN_REVIEW must return 409
    const badJump = await postTransition(
      new Request('http://localhost:3000/api/tickets/MSP-1001/transition', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toState: 'IN_REVIEW', reason: 'Try skipping A1/A2/A3' }),
      }),
      { params: { id: 'MSP-1001' } }
    );
    expect(badJump.status).toBe(409);

    // Valid transition NEW -> ANALYZING
    const okJump = await postTransition(
      new Request('http://localhost:3000/api/tickets/MSP-1001/transition', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          toState: 'ANALYZING',
          reason: 'A1 started requirement clarity analysis',
          agentId: 'A1',
        }),
      }),
      { params: { id: 'MSP-1001' } }
    );
    expect(okJump.status).toBe(200);
    expect((await okJump.json()).data.ticket.state).toBe('ANALYZING');

    // Store valid RequirementSpec contract
    const validSpec = SAMPLE_VALID_SPEC;
    const contractRes = await postContract(
      new Request('http://localhost:3000/api/tickets/MSP-1001/contracts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId: 'A1',
          contractKind: 'RequirementSpec',
          payload: validSpec,
        }),
      }),
      { params: { id: 'MSP-1001' } }
    );
    expect(contractRes.status).toBe(201);

    // Verify ticket detail includes transition + stored contract
    const detailRes = await getTicketById(
      new Request('http://localhost:3000/api/tickets/MSP-1001'),
      { params: { id: 'MSP-1001' } }
    );
    expect(detailRes.status).toBe(200);
    const detail = await detailRes.json();
    expect(detail.data.transitions).toHaveLength(2);
    expect(detail.data.contracts).toHaveLength(1);
  });

  it('exposes budget guardrails and tenant audit events', async () => {
    const budgetRes = await getBudget(new Request('http://localhost:3000/api/budget'));
    expect(budgetRes.status).toBe(200);
    const budget = await budgetRes.json();
    expect(budget.data.budgetHardStop).toBe(true);
    expect(budget.data.aiProvider).toBe('none');

    const auditRes = await getAudit(new Request('http://localhost:3000/api/audit'));
    expect(auditRes.status).toBe(200);
    const audit = await auditRes.json();
    expect(audit.data.events.length).toBeGreaterThanOrEqual(1);
  });

  it('executes full live production workflow steps, records agent runs/contracts/approvals, and hydrates /api/prod/status', async () => {
    // Advance low-risk ticket through all live stages to MERGED_TO_DEVELOP
    const stepIds = [
      'ANALYZING',
      'READY_FOR_DEV',
      'DEVELOPING',
      'CI',
      'TESTING',
      'IN_REVIEW',
      'VERIFIED',
      'MERGING',
      'MERGED_TO_DEVELOP',
    ];
    for (const expectedState of stepIds) {
      const res = await postProdStep(
        new Request('http://localhost:3000/api/prod/tickets/MSP-1001/step', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }),
        { params: { id: 'MSP-1001' } }
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.ticket.state).toBe(expectedState);
    }

    // Verify /api/prod/status returns hydrated transitions, contracts, agentRuns, approvals, and budget
    const statusRes = await getProdStatus(new Request('http://localhost:3000/api/prod/status'));
    expect(statusRes.status).toBe(200);
    const statusBody = await statusRes.json();
    expect(statusBody.data.budget).toBeTruthy();
    expect(statusBody.data.agentRuns.length).toBe(5);
    expect(statusBody.data.approvals.length).toBe(1);
    expect(statusBody.data.approvals[0].approvalType).toBe('Release approval (develop -> master)');
    const hydratedTicket = statusBody.data.tickets.find(
      (t: { ticketKey: string }) => t.ticketKey === 'MSP-1001'
    );
    expect(hydratedTicket.contracts.length).toBe(5);
    expect(hydratedTicket.agentRuns.length).toBe(5);
    expect(hydratedTicket.transitions.length).toBeGreaterThanOrEqual(9);
  });

  it('pauses high-risk production tickets at SPEC_APPROVAL, resumes on approval decision, and supports stop', async () => {
    const created = await postTicket(
      new Request('http://localhost:3000/api/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticketKey: 'PAY-901',
          title: 'Rotate payment signing key validation',
          description: 'Enforce strict key rotation validation on refund webhooks.',
          risk: 'high',
          targetBranch: 'develop',
        }),
      })
    );
    expect(created.status).toBe(201);

    // Step 1: NEW -> ANALYZING, Step 2: ANALYZING -> SPEC_APPROVAL (high risk)
    await postProdStep(
      new Request('http://localhost:3000/api/prod/tickets/PAY-901/step', { method: 'POST' }),
      { params: { id: 'PAY-901' } }
    );
    const specStep = await postProdStep(
      new Request('http://localhost:3000/api/prod/tickets/PAY-901/step', { method: 'POST' }),
      { params: { id: 'PAY-901' } }
    );
    expect(specStep.status).toBe(200);
    expect((await specStep.json()).data.ticket.state).toBe('SPEC_APPROVAL');

    // Approve via /api/approvals/:id/decide -> automatically transitions to READY_FOR_DEV
    const statusRes = await getProdStatus(new Request('http://localhost:3000/api/prod/status'));
    const statusJson = await statusRes.json();
    const specApproval = statusJson.data.approvals.find(
      (a: { ticketKey: string; approvalType: string }) =>
        a.ticketKey === 'PAY-901' && a.approvalType === 'High-risk specification approval'
    );
    expect(specApproval).toBeTruthy();

    const decideRes = await postApprovalDecide(
      new Request(`http://localhost:3000/api/approvals/${specApproval.id}/decide`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-user-role': 'Tech Lead' },
        body: JSON.stringify({ decision: 'Approved', reason: 'Reviewed security invariants' }),
      }),
      { params: { id: specApproval.id } }
    );
    expect(decideRes.status).toBe(200);

    const detailAfterApprove = await getTicketById(
      new Request('http://localhost:3000/api/tickets/PAY-901'),
      { params: { id: 'PAY-901' } }
    );
    expect((await detailAfterApprove.json()).data.ticket.state).toBe('READY_FOR_DEV');

    // Stop workflow persists STOPPED state
    const stopRes = await postProdStop(
      new Request('http://localhost:3000/api/prod/tickets/PAY-901/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Paused by operator' }),
      }),
      { params: { id: 'PAY-901' } }
    );
    expect(stopRes.status).toBe(200);
    expect((await stopRes.json()).data.ticket.state).toBe('STOPPED');
  });

  it('always generates non-empty A2 ImplementationReport files_changed diffs, A3 test suites, and jiraAutoSync telemetry', async () => {
    const created = await postTicket(
      new Request('http://localhost:4000/api/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticketKey: 'AUTO-77',
          title: 'Generate checkout metrics summary',
          description: 'Produce metrics summary endpoint on develop branch.',
          risk: 'low',
          targetBranch: 'develop',
        }),
      })
    );
    expect(created.status).toBe(201);

    // Advance NEW -> ANALYZING -> READY_FOR_DEV -> DEVELOPING -> CI -> TESTING -> IN_REVIEW
    for (let i = 0; i < 6; i++) {
      const stepRes = await postProdStep(
        new Request('http://localhost:4000/api/prod/tickets/AUTO-77/step', { method: 'POST' }),
        { params: { id: 'AUTO-77' } }
      );
      expect(stepRes.status).toBe(200);
    }

    const detailRes = await getTicketById(
      new Request('http://localhost:4000/api/tickets/AUTO-77'),
      { params: { id: 'AUTO-77' } }
    );
    const detail = await detailRes.json();
    const implContract = detail.data.contracts.find(
      (c: { contractKind: string }) => c.contractKind === 'ImplementationReport'
    );
    const testContract = detail.data.contracts.find(
      (c: { contractKind: string }) => c.contractKind === 'TestReport'
    );

    expect(implContract).toBeTruthy();
    expect(implContract.payload.files_changed.length).toBeGreaterThanOrEqual(1);
    expect(implContract.payload.files_changed[0].diff_preview.length).toBeGreaterThan(10);
    expect(implContract.payload.tests_written.length).toBeGreaterThanOrEqual(1);

    expect(testContract).toBeTruthy();
    expect(testContract.payload.suites.length).toBeGreaterThanOrEqual(1);

    const statusRes = await getProdStatus(new Request('http://localhost:4000/api/prod/status'));
    const statusJson = await statusRes.json();
    expect(statusJson.data.liveIntegrations.jiraAutoSync).toBeDefined();
    expect(typeof statusJson.data.liveIntegrations.jiraAutoSync.enabled).toBe('boolean');
  });

  it('persists per-project workingBranch/protectedBranch, creates NEW ai/* branch targeting it, and merges to selected target branch', async () => {
    const { POST: postProdProject } = await import('@/routes/prod/projects');
    const { PATCH: patchProdProject } = await import('@/routes/prod/projectById');

    // Reject invalid config where workingBranch is master/main
    const badProj = await postProdProject(
      new Request('http://localhost:4000/api/prod/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-user-role': 'Admin' },
        body: JSON.stringify({
          projectKey: 'BAD',
          name: 'Invalid Branch Project',
          integrationConfig: {
            githubRepo: 'acme/bad-repo',
            workingBranch: 'main',
            protectedBranch: 'main',
          },
        }),
      })
    );
    expect(badProj.status).toBe(400);

    // Create project with protectedBranch='main' and workingBranch='staging'
    const goodProjRes = await postProdProject(
      new Request('http://localhost:4000/api/prod/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-user-role': 'Admin' },
        body: JSON.stringify({
          projectKey: 'STG',
          name: 'Staging Pipeline App',
          integrationConfig: {
            githubRepo: 'acme/staging-app',
            workingBranch: 'staging',
            protectedBranch: 'main',
          },
        }),
      })
    );
    expect(goodProjRes.status).toBe(201);
    const createdProj = (await goodProjRes.json()).data.project;
    expect(createdProj.integrationConfig.workingBranch).toBe('staging');
    expect(createdProj.integrationConfig.protectedBranch).toBe('main');

    // Update project branches via PATCH to workingBranch='dev'
    const patchRes = await patchProdProject(
      new Request(`http://localhost:4000/api/prod/projects/${createdProj.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-user-role': 'Admin' },
        body: JSON.stringify({
          integrationConfig: { workingBranch: 'dev', protectedBranch: 'main' },
        }),
      }),
      { params: { id: createdProj.id } }
    );
    expect(patchRes.status).toBe(200);
    expect((await patchRes.json()).data.project.integrationConfig.workingBranch).toBe('dev');

    // Create ticket without specifying targetBranch -> automatically inherits 'dev'
    const ticketRes = await postTicket(
      new Request('http://localhost:4000/api/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: createdProj.id,
          ticketKey: 'STG-12',
          title: 'Add webhook retry counter',
          description: 'Track retry count per webhook delivery and expose it in status API.',
          risk: 'low',
        }),
      })
    );
    expect(ticketRes.status).toBe(201);
    const createdTicket = (await ticketRes.json()).data.ticket;
    expect(createdTicket.targetBranch).toBe('dev');

    // Run full pipeline A1 -> A2 -> CI -> A3 -> A4 -> A5
    for (let i = 0; i < 9; i++) {
      const stepRes = await postProdStep(
        new Request('http://localhost:4000/api/prod/tickets/STG-12/step', { method: 'POST' }),
        { params: { id: 'STG-12' } }
      );
      expect(stepRes.status).toBe(200);
    }

    const detail = (
      await (
        await getTicketById(new Request('http://localhost:4000/api/tickets/STG-12'), {
          params: { id: 'STG-12' },
        })
      ).json()
    ).data;

    expect(detail.ticket.state).toBe('MERGED_TO_DEVELOP');
    expect(detail.ticket.branch).toMatch(/^ai\/STG-12-/);
    const impl = detail.contracts.find(
      (c: { contractKind: string }) => c.contractKind === 'ImplementationReport'
    );
    const merge = detail.contracts.find(
      (c: { contractKind: string }) => c.contractKind === 'MergeResult'
    );
    expect(impl.payload.pull_request.base_branch).toBe('dev');
    expect(impl.payload.pull_request.title).toContain('[STG-12]');
    expect(merge.payload.base_branch).toBe('dev');
    expect(merge.payload.merge_status).toBe('MERGED');
  });

  it('deletes a project cleanly (cascading tickets) and supports onboarding a different GitHub project', async () => {
    const { POST: postProdProject } = await import('@/routes/prod/projects');
    const { DELETE: deleteProdProject } = await import('@/routes/prod/projectById');

    // Delete the default MSP project by key/id
    const delRes = await deleteProdProject(
      new Request('http://localhost:4000/api/prod/projects/proj-msp-core', {
        method: 'DELETE',
        headers: { 'x-user-role': 'Admin' },
      }),
      { params: { id: 'proj-msp-core' } }
    );
    expect(delRes.status).toBe(200);
    const delJson = await delRes.json();
    expect(delJson.data.deleted).toBe(true);
    expect(delJson.data.projectKey).toBe('MSP');

    // Confirm project list and tickets are empty
    const listAfterDel = await (await getProjects(new Request('http://localhost:4000/api/projects'))).json();
    expect(listAfterDel.data.projects).toHaveLength(0);

    // Creating a ticket when 0 projects exist returns clean 400 instead of falling back to deleted proj-msp-core
    const noProjTicket = await postTicket(
      new Request('http://localhost:4000/api/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Orphan ticket',
          description: 'Should fail cleanly when no project exists.',
        }),
      })
    );
    expect(noProjTicket.status).toBe(400);

    // Onboard a completely different GitHub repository
    const newProjRes = await postProdProject(
      new Request('http://localhost:4000/api/prod/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-user-role': 'Admin' },
        body: JSON.stringify({
          projectKey: 'SHOP',
          name: 'Shop Backend API',
          repoFullName: 'my-org/shop-backend',
          integrationConfig: {
            githubRepo: 'my-org/shop-backend',
            workingBranch: 'develop',
            protectedBranch: 'main',
          },
        }),
      })
    );
    expect(newProjRes.status).toBe(201);
    const shopProj = (await newProjRes.json()).data.project;

    const shopTicketRes = await postTicket(
      new Request('http://localhost:4000/api/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Add checkout tax calculation',
          description: 'Compute regional GST during checkout.',
        }),
      })
    );
    expect(shopTicketRes.status).toBe(201);
    const shopTicket = (await shopTicketRes.json()).data.ticket;
    expect(shopTicket.projectId).toBe(shopProj.id);
    expect(shopTicket.repositoryName).toBe('my-org/shop-backend');
    expect(shopTicket.ticketKey).toMatch(/^SHOP-/);
  });

  it('enforces per-ticket budget cap with audit event tracking before running another agent step', async () => {
    const { recordAgentRun } = await import('@/server/repositories/mspRepository');

    // Spend $1.60 on MSP-1001 (default perTicketLimitUsd is $1.50)
    await recordAgentRun('tenant-msp-default', {
      ticketId: 'tkt-msp-1001',
      ticketKey: 'MSP-1001',
      agentId: 'A2',
      stage: 'DEVELOPING',
      status: 'Completed',
      model: 'anthropic:claude-3-5-sonnet-latest',
      turnsUsed: 1,
      maxTurns: 40,
      inputTokens: 50000,
      outputTokens: 100000,
      estimatedCostUsd: 1.6,
      inputSummary: 'Simulated heavy run',
      outputSummary: 'Reached per-ticket limit',
      logs: ['Simulated budget spend'],
      durationMs: 500,
    });

    const stepRes = await postProdStep(
      new Request('http://localhost:4000/api/prod/tickets/MSP-1001/step', { method: 'POST' }),
      { params: { id: 'MSP-1001' } }
    );
    expect(stepRes.status).toBe(409);
    const stepJson = await stepRes.json();
    expect(stepJson.error.code).toBe('TICKET_BUDGET_LIMIT_REACHED');

    // Audit log records the BudgetGuard BLOCKED event so tracking is never missed
    const auditRes = await getAudit(new Request('http://localhost:4000/api/audit'));
    const auditJson = await auditRes.json();
    const blocked = auditJson.data.events.find(
      (e: { agentId?: string; level?: string; ticketKey?: string }) =>
        e.agentId === 'BudgetGuard' && e.level === 'BLOCKED' && e.ticketKey === 'MSP-1001'
    );
    expect(blocked).toBeTruthy();
  });
});
