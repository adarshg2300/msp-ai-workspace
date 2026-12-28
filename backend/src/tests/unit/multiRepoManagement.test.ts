import { beforeEach, describe, expect, it } from 'vitest';
import { POST as postProjectRepository } from '@/routes/prod/projectRepositories';
import {
  addProjectRepository,
  assignTicketRepository,
  createProject,
  createTicket,
  deleteOrArchiveProjectRepository,
  getDecryptedRepoToken,
  resetMemoryStoreForTest,
  transitionTicketState,
  updateProjectIntegration,
} from '@/server/repositories/mspRepository';
import {
  retrieveRelevantKnowledge,
  upsertKnowledgeCard,
} from '@/server/ai/projectMemory';
import {
  detectRepoMismatchAndCrossRepoScope,
  routeIncomingTicketToRepository,
} from '@/server/workflow/repoRouter';
import { executeProdTicketStep } from '@/server/workflow/stepExecutor';

const TENANT = 'tenant-msp-default';

function makeAuthHeaders(role = 'Admin'): Record<string, string> {
  return {
    'content-type': 'application/json',
    'x-tenant-id': TENANT,
    'x-user-role': role,
    'x-actor-name': 'Test Architect',
    origin: 'http://localhost:3000',
    host: 'localhost:3000',
  };
}

describe('Multi-Repository Project Management & Zero-Wrong-Change Guardrails', () => {
  beforeEach(() => {
    delete process.env.DATABASE_URL;
    resetMemoryStoreForTest();
  });

  async function createMultiRepoProject() {
    return createProject(TENANT, {
      projectKey: 'COMM',
      name: 'Commerce Suite',
      description: 'Multi-repo e-commerce platform (Web + Mobile + Backend)',
      techStack: ['Next.js', 'Flutter', 'Node.js', 'PostgreSQL'],
      integrationConfig: {
        githubToken: 'ghp_project_shared_token_1234567890',
        aiProvider: 'none',
      },
      repositories: [
        {
          fullName: 'acme/commerce-web',
          role: 'web',
          label: 'Customer Web App',
          workingBranch: 'develop',
          protectedBranch: 'main',
          routingTags: ['web', 'frontend'],
          techStack: ['Next.js', 'React', 'Tailwind'],
          testCommand: 'npm run test:web',
          isDefault: true,
        },
        {
          fullName: 'acme/commerce-mobile',
          role: 'mobile',
          label: 'iOS & Android App',
          workingBranch: 'dev-mobile',
          protectedBranch: 'main',
          routingTags: ['mobile', 'ios', 'android'],
          techStack: ['Flutter', 'Dart'],
          testCommand: 'flutter test',
          gitToken: 'ghp_mobile_override_secret_9876543210',
        },
        {
          fullName: 'acme/commerce-api',
          role: 'backend',
          label: 'Core Backend API',
          workingBranch: 'dev-api',
          protectedBranch: 'master',
          routingTags: ['backend', 'api'],
          techStack: ['Node.js', 'Express', 'PostgreSQL'],
          testCommand: 'npm run test:api',
        },
      ],
    });
  }

  it('creates a multi-repo project with per-repo branches, encrypted token override, and blocks duplicate/protected-branch setup mistakes', async () => {
    const project = await createMultiRepoProject();
    expect(project.repositories).toHaveLength(3);

    const web = project.repositories.find((r) => r.role === 'web')!;
    const mobile = project.repositories.find((r) => r.role === 'mobile')!;
    const api = project.repositories.find((r) => r.role === 'backend')!;

    expect(web.defaultBranch).toBe('develop');
    expect(mobile.defaultBranch).toBe('dev-mobile');
    expect(api.defaultBranch).toBe('dev-api');

    // Per-repo token override is masked in read responses and decrypted cleanly via vault helper
    expect(mobile.hasTokenOverride).toBe(true);
    expect(mobile.tokenOverrideMask).toContain('3210');
    expect(JSON.stringify(project)).not.toContain('ghp_mobile_override_secret_9876543210');

    const mobileTok = await getDecryptedRepoToken(TENANT, project.id, mobile.id);
    const webTok = await getDecryptedRepoToken(TENANT, project.id, web.id);
    expect(mobileTok).toBe('ghp_mobile_override_secret_9876543210');
    expect(webTok).toBe('ghp_project_shared_token_1234567890');

    // Reject duplicate repositories during setup
    await expect(
      createProject(TENANT, {
        projectKey: 'DUP',
        name: 'Duplicate Test',
        repositories: [
          { fullName: 'acme/same-repo', role: 'web', workingBranch: 'develop' },
          { fullName: 'https://github.com/acme/same-repo', role: 'backend', workingBranch: 'develop' },
        ],
      })
    ).rejects.toThrow(/duplicate repository/i);

    // Reject protected main/master as working branch on any repository
    await expect(
      createProject(TENANT, {
        projectKey: 'BADBR',
        name: 'Bad Branch Project',
        repositories: [
          { fullName: 'acme/web-ok', role: 'web', workingBranch: 'develop' },
          { fullName: 'acme/api-bad', role: 'backend', workingBranch: 'main', protectedBranch: 'main' },
        ],
      })
    ).rejects.toThrow(/cannot be the protected master branch/i);
  });

  it('preserves multi-repo names and per-repo branches when updating project-level credentials, and supports repo CRUD + safe delete guard', async () => {
    const project = await createMultiRepoProject();
    const apiRepo = project.repositories.find((r) => r.role === 'backend')!;

    // Updating project-level integration config must NOT clobber multi-repo names/branches
    const updatedProj = await updateProjectIntegration(TENANT, project.id, {
      jiraSiteUrl: 'https://acme.atlassian.net',
      jiraProjectKey: 'COMM',
    });
    expect(updatedProj?.repositories).toHaveLength(3);
    expect(updatedProj?.repositories.find((r) => r.role === 'mobile')?.defaultBranch).toBe('dev-mobile');
    expect(updatedProj?.repositories.find((r) => r.role === 'backend')?.fullName).toBe('acme/commerce-api');

    // Add a 4th shared SDK repository via REST endpoint
    const addRes = await postProjectRepository(
      new Request(`http://localhost:3000/api/prod/projects/${project.id}/repositories`, {
        method: 'POST',
        headers: makeAuthHeaders(),
        body: JSON.stringify({
          fullName: 'acme/commerce-sdk',
          role: 'shared',
          label: 'Shared Types SDK',
          workingBranch: 'dev-sdk',
          protectedBranch: 'main',
          routingTags: ['sdk', 'shared'],
        }),
      }),
      { params: { id: project.id } }
    );
    expect(addRes.status).toBe(201);
    const addJson = await addRes.json();
    expect(addJson.ok).toBe(true);
    expect(addJson.data.project.repositories).toHaveLength(4);

    // Create an active ticket on backend repo -> hard delete MUST be blocked (409), archive succeeds
    const tktRes = await createTicket(TENANT, 'QA', {
      projectId: project.id,
      repositoryId: apiRepo.id,
      targetBranch: 'dev-api',
      title: 'Fix payment webhook idempotency check',
      description: 'Ensure duplicate Stripe webhooks are ignored in PostgreSQL.',
    });
    expect(tktRes.ok).toBe(true);

    const delBlocked = await deleteOrArchiveProjectRepository(TENANT, project.id, apiRepo.id, {
      archiveOnly: false,
    });
    expect(delBlocked.ok).toBe(false);
    if (!delBlocked.ok) {
      expect(delBlocked.code).toBe('REPO_HAS_ACTIVE_TICKETS');
      expect(delBlocked.status).toBe(409);
    }

    const archived = await deleteOrArchiveProjectRepository(TENANT, project.id, apiRepo.id, {
      archiveOnly: true,
    });
    expect(archived.ok).toBe(true);
    if (archived.ok) {
      expect(archived.action).toBe('archived');
      expect(archived.project.repositories.find((r) => r.id === apiRepo.id)?.isActive).toBe(false);
    }
  });

  it('requires explicit repository on multi-repo ticket creation and enforces per-repo branch policy', async () => {
    const project = await createMultiRepoProject();
    const mobileRepo = project.repositories.find((r) => r.role === 'mobile')!;

    // Missing repo on multi-repo project -> rejected (never defaults to repositories[0])
    const missingRepoRes = await createTicket(TENANT, 'QA', {
      projectId: project.id,
      title: 'Update checkout flow',
      description: 'Update checkout button copy.',
    });
    expect(missingRepoRes.ok).toBe(false);
    if (!missingRepoRes.ok) {
      expect(missingRepoRes.code).toBe('REPOSITORY_REQUIRED');
      expect(missingRepoRes.status).toBe(400);
    }

    // Wrong working branch for mobile repo ('develop' instead of 'dev-mobile') -> rejected
    const wrongBranchRes = await createTicket(TENANT, 'QA', {
      projectId: project.id,
      repositoryId: mobileRepo.id,
      targetBranch: 'develop',
      title: 'Fix iOS biometric login',
      description: 'Handle FaceID cancellation gracefully.',
    });
    expect(wrongBranchRes.ok).toBe(false);
    if (!wrongBranchRes.ok) {
      expect(wrongBranchRes.code).toBe('FORBIDDEN_TARGET_BRANCH');
    }

    // Correct repo + mobile's working branch -> succeeds and locks repositoryId
    const validRes = await createTicket(TENANT, 'QA', {
      projectId: project.id,
      repositoryId: mobileRepo.id,
      targetBranch: 'dev-mobile',
      title: 'Fix iOS biometric login',
      description: 'Handle FaceID cancellation gracefully.',
    });
    expect(validRes.ok).toBe(true);
    if (validRes.ok) {
      expect(validRes.ticket.repositoryId).toBe(mobileRepo.id);
      expect(validRes.ticket.repositoryName).toBe('acme/commerce-mobile');
      expect(validRes.ticket.targetBranch).toBe('dev-mobile');
    }
  });

  it('deterministically routes Jira tickets by component/label and fails closed when ambiguous or cross-repo', async () => {
    const project = await createMultiRepoProject();

    // 1. Deterministic component match
    const mobileRoute = routeIncomingTicketToRepository(project, {
      title: 'Crash on startup',
      description: 'Users see a blank screen.',
      components: ['Mobile'],
    });
    expect(mobileRoute.matched).toBe(true);
    expect(mobileRoute.ambiguous).toBe(false);
    expect(mobileRoute.repo?.role).toBe('mobile');

    // 2. Ambiguous generic ticket -> fails closed (NEVER guesses web/repo[0])
    const vagueRoute = routeIncomingTicketToRepository(project, {
      title: 'Fix discount calculation bug',
      description: '10% promo code is not applied properly.',
    });
    expect(vagueRoute.matched).toBe(false);
    expect(vagueRoute.ambiguous).toBe(true);
    expect(vagueRoute.repo).toBeNull();

    // 3. Cross-repo ticket matching BOTH backend + web tags -> fails closed with crossRepoDetected
    const crossRoute = routeIncomingTicketToRepository(project, {
      title: 'Add coupon endpoint and display banner',
      description: 'Build POST /api/coupons endpoint in PostgreSQL and show React Tailwind banner.',
      labels: ['backend', 'web'],
    });
    expect(crossRoute.matched).toBe(false);
    expect(crossRoute.ambiguous).toBe(true);
    expect(crossRoute.crossRepoDetected).toBe(true);
  });

  it('pauses unresolved multi-repo ticket in NEEDS_INFO, locks repo on human clarification, and blocks repo changes after DEVELOPING starts', async () => {
    const project = await createMultiRepoProject();
    const webRepo = project.repositories.find((r) => r.role === 'web')!;
    const mobileRepo = project.repositories.find((r) => r.role === 'mobile')!;

    // Simulate ambiguous Jira import saved with allowUnresolvedRepo=true
    const created = await createTicket(TENANT, 'Jira Auto-Sync', {
      projectId: project.id,
      ticketKey: 'COMM-404',
      title: 'Fix promo banner alignment',
      description: 'Promo banner overlaps header text on small viewports.',
      allowUnresolvedRepo: true,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.ticket.repositoryId).toBeNull();

    // Step 1: NEW -> ANALYZING
    const step1 = await executeProdTicketStep({
      tenantId: TENANT,
      ticketIdOrKey: created.ticket.id,
      actor: 'Orchestrator',
    });
    expect(step1.ok).toBe(true);

    // Step 2: ANALYZING hits Multi-Repo Fail-Closed Gate -> pauses in NEEDS_INFO with Q_TARGET_REPO
    const step2 = await executeProdTicketStep({
      tenantId: TENANT,
      ticketIdOrKey: created.ticket.id,
      actor: 'Orchestrator',
    });
    expect(step2.ok).toBe(true);
    if (step2.ok) {
      const tkt = step2.data.ticket as { state: string };
      const spec = step2.data.spec as { open_questions: Array<{ id: string }> };
      expect(tkt.state).toBe('NEEDS_INFO');
      expect(spec.open_questions[0]?.id).toBe('Q_TARGET_REPO');
    }

    // Step 3: Human confirms target repo via selectedRepositoryId -> locks repo + branch and resumes ANALYZING
    const step3 = await executeProdTicketStep({
      tenantId: TENANT,
      ticketIdOrKey: created.ticket.id,
      actor: 'Tech Lead',
      selectedRepositoryId: webRepo.id,
    });
    expect(step3.ok).toBe(true);
    if (step3.ok) {
      const tkt = step3.data.ticket as { state: string; repositoryId: string; repositoryName: string };
      expect(tkt.state).toBe('ANALYZING');
      expect(tkt.repositoryId).toBe(webRepo.id);
      expect(tkt.repositoryName).toBe('acme/commerce-web');
    }

    // Move ticket to READY_FOR_DEV -> DEVELOPING, then verify repository is IMMUTABLE
    await transitionTicketState(TENANT, created.ticket.id, {
      toState: 'READY_FOR_DEV',
      reason: 'Spec ready',
      actor: 'A1',
      agentId: null,
    });
    await transitionTicketState(TENANT, created.ticket.id, {
      toState: 'DEVELOPING',
      reason: 'A2 started',
      actor: 'A2',
      agentId: 'A2',
    });

    const immutableRes = await assignTicketRepository(TENANT, created.ticket.id, mobileRepo.id, 'Admin');
    expect(immutableRes.ok).toBe(false);
    if (!immutableRes.ok) {
      expect(immutableRes.code).toBe('REPO_LOCKED_AFTER_DEV');
      expect(immutableRes.status).toBe(409);
    }
  });

  it('detects repo mismatch (mobile ticket assigned to backend repo) and pauses A1 in NEEDS_INFO before any code edit', async () => {
    const project = await createMultiRepoProject();
    const apiRepo = project.repositories.find((r) => r.role === 'backend')!;
    const mobileRepo = project.repositories.find((r) => r.role === 'mobile')!;

    const created = await createTicket(TENANT, 'QA', {
      projectId: project.id,
      repositoryId: apiRepo.id,
      targetBranch: 'dev-api',
      title: 'Fix Flutter iOS push notification crash on Android',
      description: 'Flutter Dart Firebase push notification handler crashes on iOS and Android devices.',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // Sanity check unit assertion
    const sanity = detectRepoMismatchAndCrossRepoScope(project, apiRepo, created.ticket);
    expect(sanity.mismatch).toBe(true);
    expect(sanity.suggestedRepo?.id).toBe(mobileRepo.id);

    // Step 1: NEW -> ANALYZING, Step 2: ANALYZING triggers mismatch guard -> NEEDS_INFO
    await executeProdTicketStep({ tenantId: TENANT, ticketIdOrKey: created.ticket.id, actor: 'Orchestrator' });
    const step2 = await executeProdTicketStep({
      tenantId: TENANT,
      ticketIdOrKey: created.ticket.id,
      actor: 'Orchestrator',
    });
    expect(step2.ok).toBe(true);
    if (step2.ok) {
      const tkt = step2.data.ticket as { state: string };
      expect(tkt.state).toBe('NEEDS_INFO');
      expect(String(step2.data.message)).toContain('acme/commerce-mobile');
    }
  });

  it('isolates repo-specific knowledge cards while keeping project-wide rules shared across all repositories', async () => {
    const project = await createMultiRepoProject();
    const webRepo = project.repositories.find((r) => r.role === 'web')!;
    const mobileRepo = project.repositories.find((r) => r.role === 'mobile')!;
    const apiRepo = project.repositories.find((r) => r.role === 'backend')!;

    // Project-wide rule (repositoryId = null)
    await upsertKnowledgeCard({
      tenantId: TENANT,
      projectId: project.id,
      repositoryId: null,
      cardType: 'human_rule',
      title: 'All prices must be stored in integer cents',
      content: 'Never use floating-point dollars for pricing across web, mobile, or backend.',
      sourceType: 'manual',
    });

    // Mobile-only rule
    await upsertKnowledgeCard({
      tenantId: TENANT,
      projectId: project.id,
      repositoryId: mobileRepo.id,
      cardType: 'human_rule',
      title: 'Use Riverpod for Flutter state management',
      content: 'All new Flutter mobile screens must use Riverpod providers instead of setState.',
      sourceType: 'manual',
    });

    // Backend retrieval sees project-wide rule, NOT Flutter mobile rule
    const apiMem = await retrieveRelevantKnowledge({
      tenantId: TENANT,
      projectId: project.id,
      repositoryId: apiRepo.id,
      queryText: 'Fix Flutter state management and pricing calculation',
      limit: 6,
    });
    expect(apiMem.cards.some((c) => c.title.includes('integer cents'))).toBe(true);
    expect(apiMem.cards.some((c) => c.title.includes('Riverpod'))).toBe(false);

    // Mobile retrieval sees BOTH project-wide rule AND Flutter mobile rule
    const mobileMem = await retrieveRelevantKnowledge({
      tenantId: TENANT,
      projectId: project.id,
      repositoryId: mobileRepo.id,
      queryText: 'Fix Flutter state management and pricing calculation',
      limit: 6,
    });
    expect(mobileMem.cards.some((c) => c.title.includes('integer cents'))).toBe(true);
    expect(mobileMem.cards.some((c) => c.title.includes('Riverpod'))).toBe(true);

    // Adding repo via helper also keeps web repo clean
    const added = await addProjectRepository(TENANT, project.id, {
      fullName: 'acme/commerce-infra',
      role: 'infra',
      workingBranch: 'dev-infra',
    });
    expect(added?.repository.role).toBe('infra');
    expect(webRepo.role).toBe('web');
  });
});
