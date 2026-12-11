import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST as postProdProject } from '@/routes/prod/projects';
import { POST as postProdTicket } from '@/routes/prod/tickets';
import { GET as getProdStatus } from '@/routes/prod/status';
import { POST as postProdAutoStart } from '@/routes/prod/ticketAutoStart';
import { POST as postProdPause } from '@/routes/prod/ticketPause';
import { getTicketDetail, resetMemoryStoreForTest } from '@/server/repositories/mspRepository';
import {
  estimateStageTiming,
  getAutoRunSnapshots,
  pauseTicketAutoRun,
  resetAutoRunnersForTest,
  scheduleTicketAutoRun,
  waitForTicketAutoRun,
} from '@/server/workflow/autoRunner';
import { executeProdTicketStep } from '@/server/workflow/stepExecutor';

const SAME_ORIGIN_HEADERS = {
  'Content-Type': 'application/json',
  origin: 'http://localhost:3000',
};

describe('Backend Auto-Runner, Per-Ticket Step Lock & Auto-Start Endpoints', () => {
  beforeEach(() => {
    delete process.env.DATABASE_URL;
    delete process.env.MSP_API_KEY;
    delete process.env.AI_PROVIDER;
    resetAutoRunnersForTest();
    resetMemoryStoreForTest();
  });

  afterEach(() => {
    resetAutoRunnersForTest();
  });

  it('automatically runs a low-risk ticket on custom working branch (dev) from NEW to MERGED_TO_DEVELOP', async () => {
    const projRes = await postProdProject(
      new Request('http://localhost:3000/api/prod/projects', {
        method: 'POST',
        headers: { ...SAME_ORIGIN_HEADERS, 'x-user-role': 'Admin' },
        body: JSON.stringify({
          projectKey: 'DAP',
          name: 'Dev Branch App',
          integrationConfig: {
            githubRepo: 'acme/dev-app',
            workingBranch: 'dev',
            protectedBranch: 'main',
          },
        }),
      })
    );
    expect(projRes.status).toBe(201);
    const project = (await projRes.json()).data.project;

    const tktRes = await postProdTicket(
      new Request('http://localhost:3000/api/prod/tickets', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          projectId: project.id,
          ticketKey: 'DAP-1',
          title: 'Add health check uptime field',
          description: 'Expose process uptime seconds in /api/health payload.',
          risk: 'low',
          targetBranch: 'dev',
        }),
      })
    );
    expect(tktRes.status).toBe(201);
    const createdTicket = (await tktRes.json()).data.ticket;
    expect(createdTicket.targetBranch).toBe('dev');

    const run = await scheduleTicketAutoRun('tenant-msp-default', createdTicket.id, {
      actor: 'Auto-Sync',
      forceInTest: true,
    });
    expect(run.started).toBe(true);
    expect(run.autoRun?.status).toBe('running');

    await waitForTicketAutoRun(createdTicket.id);

    const detail = await getTicketDetail('tenant-msp-default', createdTicket.id);
    expect(detail?.ticket.state).toBe('MERGED_TO_DEVELOP');
    expect(detail?.contracts.length).toBe(5);

    const snapshots = getAutoRunSnapshots('tenant-msp-default');
    const snap = snapshots.find((s) => s.ticketId === createdTicket.id);
    expect(snap?.status).toBe('completed');
    expect(snap?.stepsExecuted).toBe(9);
  });

  it('pauses automatically at SPEC_APPROVAL for high-risk tickets', async () => {
    const tktRes = await postProdTicket(
      new Request('http://localhost:3000/api/prod/tickets', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          ticketKey: 'SEC-50',
          title: 'Rotate JWT signing keys',
          description: 'Update JWT verification keys across auth gateway.',
          risk: 'high',
        }),
      })
    );
    const created = (await tktRes.json()).data.ticket;

    await scheduleTicketAutoRun('tenant-msp-default', created.id, {
      actor: 'Auto-Runner',
      forceInTest: true,
    });
    await waitForTicketAutoRun(created.id);

    const detail = await getTicketDetail('tenant-msp-default', created.id);
    expect(detail?.ticket.state).toBe('SPEC_APPROVAL');
    const snap = getAutoRunSnapshots('tenant-msp-default').find((s) => s.ticketId === created.id);
    expect(snap?.status).toBe('waiting_human');
  });

  it('serializes concurrent step calls on the same ticket via per-ticket lock without state conflicts', async () => {
    const [r1, r2] = await Promise.all([
      executeProdTicketStep({
        tenantId: 'tenant-msp-default',
        ticketIdOrKey: 'MSP-1001',
        actor: 'Caller-1',
      }),
      executeProdTicketStep({
        tenantId: 'tenant-msp-default',
        ticketIdOrKey: 'MSP-1001',
        actor: 'Caller-2',
      }),
    ]);

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    const detail = await getTicketDetail('tenant-msp-default', 'MSP-1001');
    expect(detail?.ticket.state).toBe('READY_FOR_DEV');
    expect(detail?.contracts.some((c) => c.contractKind === 'RequirementSpec')).toBe(true);
  });

  it('supports pause, status snapshots, and auto-start HTTP endpoints cleanly', async () => {
    await scheduleTicketAutoRun('tenant-msp-default', 'tkt-msp-1001', {
      actor: 'Test Operator',
      forceInTest: true,
    });
    const paused = await pauseTicketAutoRun('tkt-msp-1001', 'tenant-msp-default');
    expect(paused?.status).toBe('paused');

    const statusRes = await getProdStatus(new Request('http://localhost:3000/api/prod/status'));
    expect(statusRes.status).toBe(200);
    const statusJson = await statusRes.json();
    expect(Array.isArray(statusJson.data.autoRunTickets)).toBe(true);

    const autoStartRes = await postProdAutoStart(
      new Request('http://localhost:3000/api/prod/tickets/MSP-1001/auto-start', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
      }),
      { params: { id: 'MSP-1001' } }
    );
    expect(autoStartRes.status).toBe(200);

    const pauseRouteRes = await postProdPause(
      new Request('http://localhost:3000/api/prod/tickets/MSP-1001/pause', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
      }),
      { params: { id: 'MSP-1001' } }
    );
    expect(pauseRouteRes.status).toBe(200);
  });

  it('populates live sub-phase, currentAgent, and monotonically decreasing ETA estimates across pipeline stages', async () => {
    const newEst = estimateStageTiming('NEW');
    const a1Est = estimateStageTiming('ANALYZING');
    const devEst = estimateStageTiming('DEVELOPING');
    const testEst = estimateStageTiming('TESTING');
    const mergeEst = estimateStageTiming('MERGING');

    expect(newEst.remainingSec).toBeGreaterThan(a1Est.remainingSec);
    expect(a1Est.remainingSec).toBeGreaterThan(devEst.remainingSec);
    expect(devEst.remainingSec).toBeGreaterThan(testEst.remainingSec);
    expect(testEst.remainingSec).toBeGreaterThan(mergeEst.remainingSec);
    expect(devEst.agent).toBe('A2');

    const projRes = await postProdProject(
      new Request('http://localhost:3000/api/prod/projects', {
        method: 'POST',
        headers: { ...SAME_ORIGIN_HEADERS, 'x-user-role': 'Admin' },
        body: JSON.stringify({
          projectKey: 'TIM',
          name: 'Timing App',
          integrationConfig: { githubRepo: 'acme/timing', workingBranch: 'develop', protectedBranch: 'main' },
        }),
      })
    );
    const project = (await projRes.json()).data.project;

    const tktRes = await postProdTicket(
      new Request('http://localhost:3000/api/prod/tickets', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          projectId: project.id,
          ticketKey: 'TIM-1',
          title: 'Track live timing',
          description: 'Expose phase and ETA during run.',
          risk: 'low',
        }),
      })
    );
    const createdTicket = (await tktRes.json()).data.ticket;

    const run = await scheduleTicketAutoRun('tenant-msp-default', createdTicket.id, {
      actor: 'Auto-Runner',
      forceInTest: true,
    });
    expect(run.autoRun?.currentState).toBe('NEW');
    expect(run.autoRun?.estimatedTotalRemainingSec).toBe(newEst.remainingSec);
    expect(typeof run.autoRun?.stageStartedAt).toBe('string');

    await waitForTicketAutoRun(createdTicket.id);

    const finalSnap = getAutoRunSnapshots('tenant-msp-default').find(
      (s) => s.ticketId === createdTicket.id
    );
    expect(finalSnap?.status).toBe('completed');
    expect(finalSnap?.currentState).toBe('MERGED_TO_DEVELOP');
    expect(finalSnap?.estimatedTotalRemainingSec).toBe(0);
    expect(finalSnap?.currentPhase).toMatch(/Merged/i);
  });
});
