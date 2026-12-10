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
});
