import { describe, expect, it } from 'vitest';
import { computeTaskProgress } from '@/lib/utils/taskProgress';
import { startDemoScenario, stepTicketWorkflow } from '@/services/demo-engine/DemoEngine';
import { createInitialSeedState } from '@/services/storage/seed';

describe('computeTaskProgress (Human Task Tracker & Pass/Fail status)', () => {
  it('computes 100% pass snapshot for a completed MERGED_TO_DEVELOP ticket', () => {
    let state = startDemoScenario(createInitialSeedState(), 'happy_path').state;
    const ticketId = state.simulation.activeTicketId!;
    for (let i = 0; i < 10; i++) {
      state = stepTicketWorkflow(state, ticketId).state;
    }
    const mergedTicket = state.tickets.find((t) => t.id === ticketId)!;
    expect(mergedTicket.state).toBe('MERGED_TO_DEVELOP');

    const snap = computeTaskProgress(mergedTicket, []);
    expect(snap.isMerged).toBe(true);
    expect(snap.isTerminal).toBe(true);
    expect(snap.percent).toBe(100);
    expect(snap.currentStepNum).toBe(7);
    expect(snap.passedChecks).toBeGreaterThan(15);
    expect(snap.failedChecks).toBe(0);
    expect(snap.stages.every((s) => s.status === 'PASS')).toBe(true);
  });

  it('flags human action needed for NEEDS_INFO tickets', () => {
    const seed = createInitialSeedState();
    const base = seed.tickets[0];
    const needsInfoTicket = { ...base, state: 'NEEDS_INFO' as const };

    const snap = computeTaskProgress(needsInfoTicket, []);
    expect(snap.isWaitingHuman).toBe(true);
    expect(snap.isTerminal).toBe(false);
    const a1 = snap.stages.find((s) => s.id === 'a1');
    expect(a1?.status).toBe('ACTION');
  });

  it('flags failure status accurately for TESTS_FAILED tickets', () => {
    const seed = createInitialSeedState();
    const base = seed.tickets[0];
    const failedTicket = { ...base, state: 'TESTS_FAILED' as const };

    const snap = computeTaskProgress(failedTicket, []);
    expect(snap.hasFailure).toBe(true);
    const a3 = snap.stages.find((s) => s.id === 'a3');
    expect(a3?.status).toBe('FAIL');
  });
});
