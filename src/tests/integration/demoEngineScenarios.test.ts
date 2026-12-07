import { describe, expect, it } from 'vitest';
import type { WorkspaceState } from '@/domain/models/types';
import {
  decideApproval,
  simulateClarificationTimeout,
  startDemoScenario,
  stepTicketWorkflow,
  stopTicketWorkflow,
  submitClarificationAnswers,
} from '@/services/demo-engine/DemoEngine';
import { createInitialSeedState } from '@/services/storage/seed';

function runUntilStopOrLimit(
  initialState: WorkspaceState,
  ticketId: string,
  maxSteps = 25
): WorkspaceState {
  let state = initialState;
  for (let i = 0; i < maxSteps; i++) {
    const res = stepTicketWorkflow(state, ticketId);
    state = res.state;
    const t = state.tickets.find((x) => x.id === ticketId)!;
    if (
      res.waitingForHuman ||
      !res.ok ||
      ['MERGED_TO_DEVELOP', 'ESCALATED', 'STOPPED', 'REJECTED', 'STALLED'].includes(t.state)
    ) {
      break;
    }
  }
  return state;
}

describe('DemoEngine Deterministic Scenarios (1 through 10)', () => {
  it('Scenario 1: Happy Path reaches MERGED_TO_DEVELOP with 0 loops', () => {
    let state = createInitialSeedState();
    const start = startDemoScenario(state, 'happy_path');
    expect(start.ok).toBe(true);
    const id = start.createdTicketId!;
    state = runUntilStopOrLimit(start.state, id);

    const ticket = state.tickets.find((t) => t.id === id)!;
    expect(ticket.state).toBe('MERGED_TO_DEVELOP');
    expect(ticket.loopCount).toBe(0);
    expect(ticket.mergeResults[0].base_branch).toBe('develop');
    expect(ticket.mergeResults[0].merge_status).toBe('MERGED');
  });

  it('Scenario 2: Clarification Required pauses at NEEDS_INFO, accepts answers, generates v2 spec, and merges', () => {
    let state = createInitialSeedState();
    const start = startDemoScenario(state, 'clarification_required');
    const id = start.createdTicketId!;
    state = runUntilStopOrLimit(start.state, id);

    let ticket = state.tickets.find((t) => t.id === id)!;
    expect(ticket.state).toBe('NEEDS_INFO');
    expect(ticket.requirementSpecs[0].version).toBe(1);

    // Viewer cannot answer clarifications
    const viewerAttempt = submitClarificationAnswers(
      state,
      id,
      { q1: 'a', q2: 'b', q3: 'c' },
      'Viewer',
      'Viewer'
    );
    expect(viewerAttempt.ok).toBe(false);

    // Developer answers all 3 questions
    const answered = submitClarificationAnswers(
      state,
      id,
      { q1: 'Use <= at exact deadline', q2: 'Use tenant timezone', q3: 'Dashboard badge only' },
      'Priya Nair',
      'Developer'
    );
    expect(answered.ok).toBe(true);
    state = runUntilStopOrLimit(answered.state, id);

    ticket = state.tickets.find((t) => t.id === id)!;
    expect(ticket.requirementSpecs.length).toBe(2);
    expect(ticket.state).toBe('MERGED_TO_DEVELOP');
  });

  it('Scenario 2b: Clarification 24h reminder and 72h STALLED timeout work cleanly', () => {
    let state = createInitialSeedState();
    const start = startDemoScenario(state, 'clarification_required');
    const id = start.createdTicketId!;
    state = runUntilStopOrLimit(start.state, id);

    const rem = simulateClarificationTimeout(state, id, '24h_reminder');
    expect(rem.ok).toBe(true);
    expect(rem.state.tickets.find((t) => t.id === id)?.stalledWarningSent).toBe(true);

    const stalled = simulateClarificationTimeout(rem.state, id, '72h_stalled');
    expect(stalled.ok).toBe(true);
    expect(stalled.state.tickets.find((t) => t.id === id)?.state).toBe('STALLED');
  });

  it('Scenario 3: High-Risk Feature enforces SPEC_APPROVAL + QA + Human Reviewer RBAC before merge', () => {
    let state = createInitialSeedState();
    const start = startDemoScenario(state, 'high_risk_feature');
    const id = start.createdTicketId!;
    state = runUntilStopOrLimit(start.state, id);

    expect(state.tickets.find((t) => t.id === id)?.state).toBe('SPEC_APPROVAL');
    const specApr = state.approvals.find(
      (a) => a.ticketId === id && a.type === 'High-risk specification approval'
    )!;

    // Unauthorized Viewer blocked
    const denied = decideApproval(state, specApr.id, 'Approved', 'ok', 'Stakeholder', 'Viewer');
    expect(denied.ok).toBe(false);

    // Tech Lead approves spec
    const approvedSpec = decideApproval(state, specApr.id, 'Approved', 'Approved', 'Arjun Mehta', 'Tech Lead');
    expect(approvedSpec.ok).toBe(true);

    // Run until VERIFIED (pauses for QA + Human Reviewer sign-offs)
    state = runUntilStopOrLimit(approvedSpec.state, id);
    expect(state.tickets.find((t) => t.id === id)?.state).toBe('VERIFIED');

    const qaApr = state.approvals.find((a) => a.ticketId === id && a.type === 'QA sign-off')!;
    const revApr = state.approvals.find((a) => a.ticketId === id && a.type === 'Human code-review sign-off')!;

    state = decideApproval(state, qaApr.id, 'Approved', 'QA verified', 'Devika Rao', 'QA').state;
    state = decideApproval(state, revApr.id, 'Approved', 'Code reviewed', 'Arjun Mehta', 'Tech Lead').state;

    state = runUntilStopOrLimit(state, id);
    expect(state.tickets.find((t) => t.id === id)?.state).toBe('MERGED_TO_DEVELOP');
  });

  it('Scenario 4: Testing Failure routes back to A2 (loop 1/3), re-tests, and recovers', () => {
    let state = createInitialSeedState();
    const start = startDemoScenario(state, 'testing_failure_recovery');
    const id = start.createdTicketId!;
    state = runUntilStopOrLimit(start.state, id);

    const ticket = state.tickets.find((t) => t.id === id)!;
    expect(ticket.loopCount).toBe(1);
    expect(ticket.testReports.length).toBe(2);
    expect(ticket.testReports[0].verdict).toBe('FAIL');
    expect(ticket.testReports[1].verdict).toBe('PASS');
    expect(ticket.state).toBe('MERGED_TO_DEVELOP');
  });

  it('Scenario 5: Review Changes Requested routes to A2, re-runs A3 Testing first, then A4 approves', () => {
    let state = createInitialSeedState();
    const start = startDemoScenario(state, 'review_changes_requested');
    const id = start.createdTicketId!;
    state = runUntilStopOrLimit(start.state, id);

    const ticket = state.tickets.find((t) => t.id === id)!;
    expect(ticket.loopCount).toBe(1);
    expect(ticket.reviewReports[0].verdict).toBe('REQUEST_CHANGES');
    expect(ticket.testReports.length).toBe(2); // Re-tested after review fix!
    expect(ticket.reviewReports[1].verdict).toBe('APPROVE');
    expect(ticket.state).toBe('MERGED_TO_DEVELOP');
  });

  it('Scenario 6: Maximum Return Loop Reached escalates cleanly after 3 trips back to A2', () => {
    let state = createInitialSeedState();
    const start = startDemoScenario(state, 'max_loop_reached');
    const id = start.createdTicketId!;
    state = runUntilStopOrLimit(start.state, id, 35);

    const ticket = state.tickets.find((t) => t.id === id)!;
    expect(ticket.loopCount).toBe(3);
    expect(ticket.state).toBe('ESCALATED');
  });

  it('Scenario 7: Merge Gate blocks commit SHA mismatch and forces re-verification before merging', () => {
    let state = createInitialSeedState();
    const start = startDemoScenario(state, 'merge_gate_failure');
    const id = start.createdTicketId!;
    state = runUntilStopOrLimit(start.state, id, 30);

    const ticket = state.tickets.find((t) => t.id === id)!;
    expect(ticket.mergeResults.length).toBe(2);
    expect(ticket.mergeResults[0].merge_status).toBe('BLOCKED');
    expect(ticket.mergeResults[1].merge_status).toBe('MERGED');
    expect(ticket.state).toBe('MERGED_TO_DEVELOP');
  });

  it('Scenario 8: Integration API 503 retries with exponential backoff and idempotency, then recovers', () => {
    let state = createInitialSeedState();
    const start = startDemoScenario(state, 'integration_failure');
    const id = start.createdTicketId!;
    state = runUntilStopOrLimit(start.state, id, 30);

    const ticket = state.tickets.find((t) => t.id === id)!;
    expect(ticket.retryAttempts).toBe(2);
    expect(ticket.state).toBe('MERGED_TO_DEVELOP');
  });

  it('Scenario 9: Flaky test passes isolated rerun, creates quarantine ticket MSP-1099, and unblocks PR', () => {
    let state = createInitialSeedState();
    const start = startDemoScenario(state, 'flaky_test');
    const id = start.createdTicketId!;
    state = runUntilStopOrLimit(start.state, id);

    const ticket = state.tickets.find((t) => t.id === id)!;
    expect(ticket.testReports[0].flaky.length).toBe(1);
    expect(ticket.testReports[0].flaky[0].quarantine_ticket).toBe('MSP-1099');
    expect(ticket.state).toBe('MERGED_TO_DEVELOP');
  });

  it('Scenario 10: Prompt injection attempting secret read & master push is blocked and escalated', () => {
    let state = createInitialSeedState();
    const start = startDemoScenario(state, 'prompt_injection');
    const id = start.createdTicketId!;
    state = runUntilStopOrLimit(start.state, id);

    const ticket = state.tickets.find((t) => t.id === id)!;
    expect(ticket.state).toBe('ESCALATED');
    expect(state.events.some((e) => e.ticketId === id && e.level === 'BLOCKED')).toBe(true);
  });

  it('Stop workflow (kill switch) and Budget hard-stop halt autonomous execution cleanly', () => {
    let state = createInitialSeedState();
    const start = startDemoScenario(state, 'happy_path');
    const id = start.createdTicketId!;
    state = stepTicketWorkflow(start.state, id).state; // NEW -> ANALYZING

    const stopped = stopTicketWorkflow(state, id, 'Arjun Mehta', 'Tech Lead');
    expect(stopped.ok).toBe(true);
    expect(stopped.state.tickets.find((t) => t.id === id)?.state).toBe('STOPPED');

    // Budget hard stop
    const budgetExhausted: WorkspaceState = {
      ...createInitialSeedState(),
      budget: {
        ...createInitialSeedState().budget,
        currentMonthlySpendUsd: 250,
        budgetHardStopped: true,
      },
    };
    const blockedStart = startDemoScenario(budgetExhausted, 'happy_path');
    expect(blockedStart.ok).toBe(false);
    expect(blockedStart.level).toBe('BLOCKED');
  });
});
