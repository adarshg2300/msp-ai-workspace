import { describe, expect, it } from 'vitest';
import type { Project } from '@/domain/models/types';
import { validateCreateTaskInput, type CreateTaskInput } from '@/lib/validation/taskValidation';

const multiRepoProject: Project = {
  id: 'proj-multi-1',
  tenantId: 'tenant-1',
  key: 'SHOP',
  name: 'Shop Platform',
  description: 'Multi-repo commerce project',
  techStack: ['Next.js', 'Flutter', 'Node.js'],
  ticketSystem: 'Jira',
  ticketSystemState: 'Connected',
  repositories: [
    {
      id: 'repo-web',
      name: 'shop-web',
      fullName: 'acme/shop-web',
      role: 'web',
      label: 'Web Frontend',
      defaultBranch: 'develop',
      protectedBranches: ['main', 'master', 'develop'],
      connectionState: 'Connected',
      isActive: true,
      isDefault: true,
      lastSyncedAt: new Date().toISOString(),
      activeModuleLocks: [],
    },
    {
      id: 'repo-mobile',
      name: 'shop-mobile',
      fullName: 'acme/shop-mobile',
      role: 'mobile',
      label: 'Mobile App',
      defaultBranch: 'dev-mobile',
      protectedBranches: ['main', 'master', 'dev-mobile'],
      connectionState: 'Connected',
      isActive: true,
      lastSyncedAt: new Date().toISOString(),
      activeModuleLocks: [],
    },
    {
      id: 'repo-legacy',
      name: 'shop-legacy',
      fullName: 'acme/shop-legacy',
      role: 'other',
      label: 'Archived Legacy Repo',
      defaultBranch: 'develop',
      protectedBranches: ['main', 'master', 'develop'],
      connectionState: 'Connected',
      isActive: false,
      lastSyncedAt: new Date().toISOString(),
      activeModuleLocks: [],
    },
  ],
  readiness: {
    rootClaudeMd: true,
    moduleDocs: true,
    architectureDocs: true,
    adrs: true,
    businessRules: true,
    testingGuide: true,
    gitBranchProtection: true,
    agentPermissions: true,
  },
  workflowSettings: {
    autoMergeToDevelop: true,
    maxParallelTickets: 2,
    diffBudgetFiles: 25,
    diffBudgetLines: 800,
    coverageThreshold: 0.8,
    shadowMode: false,
  },
  integrationConfig: {
    githubRepo: 'acme/shop-web',
    jiraSiteUrl: 'https://acme.atlassian.net',
    jiraProjectKey: 'SHOP',
    aiProvider: 'inherit',
    workingBranch: 'develop',
    protectedBranch: 'main',
  },
};

function makeBaseInput(overrides: Partial<CreateTaskInput> = {}): CreateTaskInput {
  return {
    title: 'Fix push notification deep link routing',
    description: 'Deep links from push notifications should navigate directly to the order detail screen.',
    category: 'Bug fix',
    projectId: multiRepoProject.id,
    repositoryId: '',
    priority: 'High',
    reporter: 'QA Engineer',
    expectedBehaviour: 'Tapping notification opens order screen.',
    acceptanceCriteria: ['Notification opens order screen when app is backgrounded'],
    relevantModules: [],
    technicalNotes: '',
    referenceLinks: [],
    attachments: [],
    aiEligible: true,
    riskReview: 'low',
    targetBranch: 'develop',
    scenarioId: 'happy_path',
    runIntegrationTests: true,
    runE2eTests: true,
    ...overrides,
  };
}

describe('Multi-Repository Task Validation Guardrails', () => {
  it('blocks ticket creation on multi-repo projects when no repository is explicitly selected', () => {
    const result = validateCreateTaskInput(makeBaseInput({ repositoryId: '' }), [multiRepoProject], []);
    expect(result.valid).toBe(false);
    expect(result.errors.repositoryId).toMatch(/multiple repositories/i);
  });

  it('blocks selecting an archived repository', () => {
    const result = validateCreateTaskInput(
      makeBaseInput({ repositoryId: 'repo-legacy', targetBranch: 'develop' }),
      [multiRepoProject],
      []
    );
    expect(result.valid).toBe(false);
    expect(result.errors.repositoryId).toMatch(/archived/i);
  });

  it('validates targetBranch against the selected repository working branch', () => {
    const wrongBranch = validateCreateTaskInput(
      makeBaseInput({ repositoryId: 'repo-mobile', targetBranch: 'develop' }),
      [multiRepoProject],
      []
    );
    expect(wrongBranch.valid).toBe(false);
    expect(wrongBranch.errors.targetBranch).toBeTruthy();

    const valid = validateCreateTaskInput(
      makeBaseInput({ repositoryId: 'repo-mobile', targetBranch: 'dev-mobile' }),
      [multiRepoProject],
      []
    );
    expect(valid.valid).toBe(true);
    expect(Object.keys(valid.errors)).toHaveLength(0);
  });
});
