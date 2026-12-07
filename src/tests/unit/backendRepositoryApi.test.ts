import { beforeEach, describe, expect, it } from 'vitest';
import { GET as getBudget } from '@/app/api/budget/route';
import { GET as getAudit } from '@/app/api/audit/route';
import { GET as getProjects, POST as postProject } from '@/app/api/projects/route';
import { GET as getTickets, POST as postTicket } from '@/app/api/tickets/route';
import { GET as getTicketById } from '@/app/api/tickets/[id]/route';
import { POST as postTransition } from '@/app/api/tickets/[id]/transition/route';
import { POST as postContract } from '@/app/api/tickets/[id]/contracts/route';
import { POST as postApprovalDecide } from '@/app/api/approvals/[id]/decide/route';
import { GET as getProdStatus } from '@/app/api/prod/status/route';
import { POST as postProdStep } from '@/app/api/prod/tickets/[id]/step/route';
import { POST as postProdStop } from '@/app/api/prod/tickets/[id]/stop/route';
import { resetMemoryStoreForTest } from '@/server/repositories/mspRepository';
import { createInitialSeedState } from '@/services/storage/seed';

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
    const seed = createInitialSeedState();
    const validSpec = seed.tickets.find((t) => t.requirementSpecs.length > 0)!.requirementSpecs[0];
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
});
