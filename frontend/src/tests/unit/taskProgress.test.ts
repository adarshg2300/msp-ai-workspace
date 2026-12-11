import { describe, expect, it } from 'vitest';
import {
  computeTaskProgress,
  estimateRemainingPipelineSeconds,
  formatDurationCompact,
} from '@/lib/utils/taskProgress';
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

  it('passes Target Branch Guardrail for custom project working branch such as dev and updates stage labels', () => {
    const seed = createInitialSeedState();
    const baseProject = seed.projects[0];
    const customProject = {
      ...baseProject,
      integrationConfig: {
        githubRepo: 'acme/app',
        githubWebhookSecret: '',
        jiraSiteUrl: '',
        jiraProjectKey: 'DAP',
        jiraWebhookSecret: '',
        aiProvider: 'inherit' as const,
        workingBranch: 'dev',
        protectedBranch: 'main',
      },
      repositories: [
        {
          ...baseProject.repositories[0],
          defaultBranch: 'dev',
          protectedBranches: ['main', 'master', 'dev'],
        },
      ],
    };

    let state = startDemoScenario(seed, 'happy_path').state;
    const ticketId = state.simulation.activeTicketId!;
    state = {
      ...state,
      tickets: state.tickets.map((t) =>
        t.id === ticketId ? { ...t, key: 'DAP-1', targetBranch: 'dev' } : t
      ),
    };
    for (let i = 0; i < 10; i++) {
      state = stepTicketWorkflow(state, ticketId).state;
    }
    const devTicket = state.tickets.find((t) => t.id === ticketId)!;

    const snap = computeTaskProgress(devTicket, [], customProject);
    const intake = snap.stages.find((s) => s.id === 'intake')!;
    const branchCheck = intake.checks.find((c) => c.id === 'branch-lock')!;

    expect(intake.status).toBe('PASS');
    expect(intake.summary).toContain('-> target dev');
    expect(branchCheck.status).toBe('PASS');
    expect(branchCheck.label).toContain('dev only');
    expect(branchCheck.detail).toContain('Locked to dev');
    expect(snap.failedChecks).toBe(0);
    expect(snap.currentStageTitle).toBe('Merged to dev');
  });

  it('fails Target Branch Guardrail when ticket targets master/main or mismatches project working branch', () => {
    const seed = createInitialSeedState();
    const baseTicket = seed.tickets[0];
    const baseProject = seed.projects[0];

    const masterSnap = computeTaskProgress(
      { ...baseTicket, targetBranch: 'master', state: 'ANALYZING' },
      []
    );
    const masterIntake = masterSnap.stages.find((s) => s.id === 'intake')!;
    expect(masterIntake.status).toBe('FAIL');
    expect(masterIntake.checks.find((c) => c.id === 'branch-lock')?.status).toBe('FAIL');

    const customProject = {
      ...baseProject,
      integrationConfig: {
        githubRepo: 'acme/app',
        githubWebhookSecret: '',
        jiraSiteUrl: '',
        jiraProjectKey: 'DAP',
        jiraWebhookSecret: '',
        aiProvider: 'inherit' as const,
        workingBranch: 'dev',
        protectedBranch: 'main',
      },
      repositories: [
        {
          ...baseProject.repositories[0],
          defaultBranch: 'dev',
          protectedBranches: ['main', 'master', 'dev'],
        },
      ],
    };
    const mismatchSnap = computeTaskProgress(
      { ...baseTicket, targetBranch: 'develop', state: 'ANALYZING' },
      [],
      customProject
    );
    expect(mismatchSnap.stages.find((s) => s.id === 'intake')?.status).toBe('FAIL');
  });

  it('marks only Agent A2 as FAIL when escalating from DEVELOPING -> ESCALATED (leaving CI/A3/A4/A5 PENDING)', () => {
    let simState = startDemoScenario(createInitialSeedState(), 'happy_path').state;
    const ticketId = simState.simulation.activeTicketId!;
    simState = stepTicketWorkflow(simState, ticketId).state; // NEW -> ANALYZING
    simState = stepTicketWorkflow(simState, ticketId).state; // ANALYZING -> READY_FOR_DEV
    const a2FailedBase = simState.tickets.find((t) => t.id === ticketId)!;

    const escalatedTicket = {
      ...a2FailedBase,
      state: 'ESCALATED' as const,
      currentAgent: null,
      ciStatus: 'Pending' as const,
      escalationSummary: 'Agent A2 could not produce valid code edits: JSON output truncated',
      requirementSpecs: a2FailedBase.requirementSpecs,
      implementationReports: [],
      testReports: [],
      reviewReports: [],
      mergeResults: [],
      transitions: [
        {
          id: 'tr-1',
          from: 'NEW' as const,
          to: 'ANALYZING' as const,
          reason: 'Start',
          actor: 'Auto',
          timestamp: '2026-01-01T00:00:01Z',
        },
        {
          id: 'tr-2',
          from: 'ANALYZING' as const,
          to: 'READY_FOR_DEV' as const,
          reason: 'Spec ready',
          actor: 'A1',
          timestamp: '2026-01-01T00:00:05Z',
        },
        {
          id: 'tr-3',
          from: 'READY_FOR_DEV' as const,
          to: 'DEVELOPING' as const,
          reason: 'Dev started',
          actor: 'A2',
          timestamp: '2026-01-01T00:00:06Z',
        },
        {
          id: 'tr-4',
          from: 'DEVELOPING' as const,
          to: 'ESCALATED' as const,
          reason: 'A2 failed to generate valid code changes',
          actor: 'A2',
          timestamp: '2026-01-01T00:00:20Z',
        },
      ],
      agentRuns: [
        {
          id: 'run-a1',
          ticketId: a2FailedBase.id,
          ticketKey: a2FailedBase.key,
          agentId: 'A1' as const,
          stage: 'ANALYZING' as const,
          status: 'Completed' as const,
          model: 'gemini-2.5-flash',
          startedAt: '2026-01-01T00:00:01Z',
          endedAt: '2026-01-01T00:00:05Z',
          turnsUsed: 1,
          maxTurns: 4,
          tokensUsed: 900,
          estimatedCostUsd: 0,
          inputSummary: 'spec',
          retryCount: 0,
          logs: [],
        },
        {
          id: 'run-a2',
          ticketId: a2FailedBase.id,
          ticketKey: a2FailedBase.key,
          agentId: 'A2' as const,
          stage: 'DEVELOPING' as const,
          status: 'Failed' as const,
          model: 'gemini-2.5-flash',
          startedAt: '2026-01-01T00:00:06Z',
          endedAt: '2026-01-01T00:00:20Z',
          turnsUsed: 2,
          maxTurns: 4,
          tokensUsed: 3200,
          estimatedCostUsd: 0,
          inputSummary: 'code',
          error: 'Agent A2 JSON output truncated (MAX_TOKENS)',
          retryCount: 1,
          logs: [],
        },
      ],
    };

    const snap = computeTaskProgress(escalatedTicket, []);
    expect(snap.hasFailure).toBe(true);
    expect(snap.failedStageId).toBe('a2');
    expect(snap.failureReason).toContain('MAX_TOKENS');
    expect(snap.currentStepNum).toBe(3);
    expect(snap.percent).toBe(29);
    expect(snap.stages.find((s) => s.id === 'intake')?.status).toBe('PASS');
    expect(snap.stages.find((s) => s.id === 'a1')?.status).toBe('PASS');
    expect(snap.stages.find((s) => s.id === 'a2')?.status).toBe('FAIL');
    expect(snap.stages.find((s) => s.id === 'ci')?.status).toBe('PENDING');
    expect(snap.stages.find((s) => s.id === 'a3')?.status).toBe('PENDING');
    expect(snap.stages.find((s) => s.id === 'a4')?.status).toBe('PENDING');
    expect(snap.stages.find((s) => s.id === 'a5')?.status).toBe('PENDING');
  });

  it('marks Agent A1 as FAIL without marking downstream stages PASS when escalating from ANALYZING', () => {
    const seed = createInitialSeedState();
    const base = seed.tickets[0];
    const a1Failed = {
      ...base,
      state: 'ESCALATED' as const,
      ciStatus: 'Pending' as const,
      escalationSummary: 'Prompt injection blocked by Security Guard',
      requirementSpecs: [],
      implementationReports: [],
      testReports: [],
      reviewReports: [],
      mergeResults: [],
      transitions: [
        {
          id: 'tr-1',
          from: 'ANALYZING' as const,
          to: 'ESCALATED' as const,
          reason: 'Security escalation',
          actor: 'Security Guard',
          timestamp: '2026-01-01T00:00:05Z',
        },
      ],
      agentRuns: [],
    };

    const snap = computeTaskProgress(a1Failed, []);
    expect(snap.hasFailure).toBe(true);
    expect(snap.failedStageId).toBe('a1');
    expect(snap.currentStepNum).toBe(2);
    expect(snap.stages.find((s) => s.id === 'a1')?.status).toBe('FAIL');
    expect(snap.stages.find((s) => s.id === 'a2')?.status).toBe('PENDING');
    expect(snap.stages.find((s) => s.id === 'ci')?.status).toBe('PENDING');
  });

  it('formats elapsed/remaining durations and pipeline ETA monotonically', () => {
    expect(formatDurationCompact(42)).toBe('42s');
    expect(formatDurationCompact(60)).toBe('1m');
    expect(formatDurationCompact(85)).toBe('1m 25s');
    expect(estimateRemainingPipelineSeconds('NEW')).toBeGreaterThan(
      estimateRemainingPipelineSeconds('DEVELOPING')
    );
    expect(estimateRemainingPipelineSeconds('DEVELOPING')).toBeGreaterThan(
      estimateRemainingPipelineSeconds('MERGING')
    );
    expect(estimateRemainingPipelineSeconds('MERGED_TO_DEVELOP')).toBe(0);
  });
});
