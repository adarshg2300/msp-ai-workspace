import { expect, test, type Page } from '@playwright/test';

async function advanceSteps(page: Page, count: number) {
  for (let i = 0; i < count; i++) {
    await page.getByTestId('run-next-step-btn').click();
  }
}

test.describe('MSP AI WORKSPACE — End-to-End Acceptance Suite', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/workflow');
    await page.evaluate(() => window.localStorage.clear());
    await page.reload();
    await expect(page.getByTestId('demo-mode-banner')).toBeVisible();
  });

  test('1. Happy path completes step-by-step into MERGED_TO_DEVELOP', async ({ page }) => {
    await page.getByTestId('start-scenario-btn').click();
    await advanceSteps(page, 9);
    await expect(page.getByTestId('workflow-node-MERGED_TO_DEVELOP')).toHaveClass(/ring-amber-400/);
  });

  test('2. Clarification flow pauses at NEEDS_INFO, accepts user answers, and merges', async ({ page }) => {
    await page.getByTestId('scenario-selector').selectOption('clarification_required');
    await advanceSteps(page, 2);
    await expect(page.getByTestId('clarification-panel')).toBeVisible();

    await page.getByTestId('fill-answers-btn').click();
    await page.getByTestId('submit-clarifications-btn').click();

    await expect(page.getByTestId('workflow-node-READY_FOR_DEV')).toHaveClass(/ring-amber-400/);
    await advanceSteps(page, 7);
    await expect(page.getByTestId('workflow-node-MERGED_TO_DEVELOP')).toHaveClass(/ring-amber-400/);
  });

  test('3. High-risk approval flows smoothly through spec, QA, and human review sign-off', async ({ page }) => {
    await page.getByTestId('scenario-selector').selectOption('high_risk_feature');
    await advanceSteps(page, 2);
    await expect(page.getByTestId('inline-approval-panel')).toBeVisible();

    await page.getByTestId('inline-approve-high-risk-specification-approval').click();
    await expect(page.getByTestId('workflow-node-READY_FOR_DEV')).toHaveClass(/ring-amber-400/);

    await advanceSteps(page, 5);
    await expect(page.getByTestId('workflow-node-VERIFIED')).toHaveClass(/ring-amber-400/);

    await page.getByTestId('inline-approve-qa-sign-off').click();
    await page.getByTestId('inline-approve-human-code-review-sign-off').click();

    await advanceSteps(page, 2);
    await expect(page.getByTestId('workflow-node-MERGED_TO_DEVELOP')).toHaveClass(/ring-amber-400/);
  });

  test('4. Testing failure routes back to A2 (loop 1/3), recovers, and merges', async ({ page }) => {
    await page.getByTestId('scenario-selector').selectOption('testing_failure_recovery');
    await advanceSteps(page, 6);
    await expect(page.getByTestId('workflow-node-TESTS_FAILED')).toHaveClass(/ring-amber-400/);

    await advanceSteps(page, 1);
    await expect(page.getByTestId('loop-counter-badge')).toContainText('1 / 3');

    await advanceSteps(page, 6);
    await expect(page.getByTestId('workflow-node-MERGED_TO_DEVELOP')).toHaveClass(/ring-amber-400/);
  });

  test('5. Review changes requested routes back to A2, re-runs tests first, and merges', async ({ page }) => {
    await page.getByTestId('scenario-selector').selectOption('review_changes_requested');
    await advanceSteps(page, 7);
    await expect(page.getByTestId('workflow-node-CHANGES_REQUESTED')).toHaveClass(/ring-amber-400/);

    await advanceSteps(page, 1);
    await expect(page.getByTestId('loop-counter-badge')).toContainText('1 / 3');

    await advanceSteps(page, 6);
    await expect(page.getByTestId('workflow-node-MERGED_TO_DEVELOP')).toHaveClass(/ring-amber-400/);
  });

  test('6. Maximum loop escalation halts at 3/3 trips and marks ESCALATED', async ({ page }) => {
    await page.getByTestId('scenario-selector').selectOption('max_loop_reached');
    await advanceSteps(page, 22);
    await expect(page.getByTestId('loop-counter-badge')).toContainText('3 / 3');
    await expect(page.getByTestId('workflow-node-ESCALATED')).toHaveClass(/ring-amber-400/);
  });

  test('7. Merge gate failure blocks commit SHA mismatch and forces re-verification', async ({ page }) => {
    await page.getByTestId('scenario-selector').selectOption('merge_gate_failure');
    await advanceSteps(page, 9);
    await expect(page.getByTestId('workflow-node-TESTING')).toHaveClass(/ring-amber-400/);
    await advanceSteps(page, 4);
    await expect(page.getByTestId('workflow-node-MERGED_TO_DEVELOP')).toHaveClass(/ring-amber-400/);
  });

  test('8. Approval Center approves cleanly and requires reason on rejection', async ({ page }) => {
    await page.goto('/approvals');
    // Reject without reason is prevented cleanly
    await page.getByTestId('reject-btn-apr-1030-spec').click();
    await expect(page.getByTestId('approval-status-apr-1030-spec')).toHaveText('Pending');

    // Approve works smoothly with 1 click (no permission friction)
    await page.getByTestId('approve-btn-apr-1030-spec').click();
    await expect(page.getByTestId('approval-status-apr-1030-spec')).toHaveText('Approved');
  });

  test('9. Stop workflow transitions active ticket cleanly to STOPPED', async ({ page }) => {
    await page.getByTestId('start-scenario-btn').click();
    await advanceSteps(page, 2);
    await page.getByTestId('stop-workflow-btn').click();
    await expect(page.getByTestId('workflow-node-STOPPED')).toHaveClass(/ring-amber-400/);
  });

  test('10. Browser refresh during an active simulation preserves ticket state', async ({ page }) => {
    await page.getByTestId('start-scenario-btn').click();
    const ticketKey = await page.getByTestId('active-ticket-key').textContent();
    await advanceSteps(page, 3);
    await expect(page.getByTestId('workflow-node-DEVELOPING')).toHaveClass(/ring-amber-400/);

    await page.reload();
    await expect(page.getByTestId('active-ticket-key')).toHaveText(ticketKey ?? '');
    await expect(page.getByTestId('workflow-node-DEVELOPING')).toHaveClass(/ring-amber-400/);
  });

  test('11. All streamlined pages load cleanly, Task Wizard & Jira JSON Importer work without auto-play', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    const routes = [
      '/dashboard',
      '/projects',
      '/tasks',
      '/tasks/tkt-1025',
      '/agents',
      '/approvals',
      '/integrations',
      '/guide',
      '/audit',
    ];
    for (const route of routes) {
      await page.goto(route);
      await expect(page.getByTestId('demo-mode-banner')).toBeVisible();
    }

    // Verify 1-screen QA Quick Create Task form
    await page.goto('/tasks/new');
    await page.getByTestId('wizard-title-input').fill('Add retry telemetry counter for checkout');
    await page.getByTestId('wizard-description-input').fill('Emit an OpenTelemetry counter whenever payment authorization retries execute.');
    await page.getByTestId('wizard-submit-btn').click();

    await expect(page).toHaveURL(/\/workflow/);
    await expect(page.getByText('Add retry telemetry counter for checkout', { exact: true })).toBeVisible();
    await expect(page.getByTestId('live-stage-guide')).toBeVisible();

    // Verify Direct Jira / JSON Importer modal
    await page.getByTestId('open-importer-btn').click();
    await page.getByTestId('importer-launch-btn').click();
    await expect(
      page.getByText('Add real-time webhook retry status badge on order dashboard', { exact: true })
    ).toBeVisible();

    // Verify Prompt Injection Security Block
    await page.getByTestId('quick-scenario-prompt_injection').click();
    await advanceSteps(page, 2);
    await expect(page.getByTestId('workflow-node-ESCALATED')).toHaveClass(/ring-amber-400/);
    expect(errors).toEqual([]);
  });

  test('12. Webhook Simulator verifies valid delivery, deduplication, bot loop filter, and 401 signature block', async ({ page }) => {
    await page.goto('/integrations');
    await expect(page.getByTestId('webhook-simulator')).toBeVisible();

    await page.getByTestId('fire-webhook-btn').click();
    await expect(page.getByTestId('webhook-trace-item').first()).toContainText('HTTP 200 · ACCEPTED');

    await page.getByTestId('fire-duplicate-webhook-btn').click();
    await expect(page.getByTestId('webhook-trace-item').first()).toContainText('HTTP 200 · DEDUPLICATED');

    await page.getByTestId('webhook-preset-jira_bot_comment').click();
    await page.getByTestId('fire-webhook-btn').click();
    await expect(page.getByTestId('webhook-trace-item').first()).toContainText('IGNORED_BOT');

    await page.getByTestId('tamper-signature-checkbox').check();
    await page.getByTestId('fire-webhook-btn').click();
    await expect(page.getByTestId('webhook-trace-item').first()).toContainText('HTTP 401 · REJECTED_401');
  });

  test('13. Demo | Prod mode toggle hides all dummy data in Prod, saves credentials, and onboards real project', async ({ page }) => {
    await page.getByTestId('mode-toggle-prod').click();
    await expect(page).toHaveURL(/\/guide/);
    await expect(page.getByText('Readiness: 0/4')).toBeVisible();

    // Verify Prod mode has ZERO dummy data on /projects and /workflow before onboarding
    await page.goto('/projects');
    await expect(page.getByTestId('projects-empty-state')).toBeVisible();
    await page.goto('/workflow');
    await expect(page.getByTestId('workflow-empty-state')).toBeVisible();

    // Configure credentials and onboard a real project in Setup Guide
    await page.goto('/guide');
    await page.getByPlaceholder('sk-ant-api03-...').fill('sk-ant-api03-demo-verification-key');
    await page.getByTestId('save-prod-claude-btn').click();

    await page.getByPlaceholder('acme-corp').fill('acme-prod');
    await page.getByPlaceholder('checkout-api').fill('billing-core');
    await page.getByTestId('save-prod-github-btn').click();

    await page.getByPlaceholder('https://org.atlassian.net').fill('https://acme-prod.atlassian.net');
    await page.getByPlaceholder('MSP').fill('BILL');
    await page.getByTestId('save-prod-jira-btn').click();

    await expect(page.getByText('Readiness: 4/4')).toBeVisible();

    await page.getByTestId('onboard-real-project-btn').click();
    await expect(page).toHaveURL(/\/projects/);
    await expect(page.getByText('billing-core (Real Setup)').first()).toBeVisible();

    await page.getByTestId('mode-toggle-demo').click();
    await expect(page.getByTestId('demo-mode-banner')).toContainText('DEMO MODE');
  });

  test('14. Next.js API routes, route metadata titles, and Edge Middleware URL normalization work', async ({ page, request }) => {
    const health = await request.get('/api/health');
    expect(health.status()).toBe(200);
    const healthJson = await health.json();
    expect(healthJson.ok).toBe(true);
    expect(healthJson.data.architecture.agents).toEqual(['A1', 'A2', 'A3', 'A4', 'A5']);

    const agents = await request.get('/api/agents');
    expect(agents.status()).toBe(200);
    const agentsJson = await agents.json();
    expect(agentsJson.data.agents).toHaveLength(5);

    // Edge Middleware auto-normalizes trailing whitespace URL instead of 404
    await page.goto('/workflow%20');
    await expect(page).toHaveURL(/\/workflow$/);
    await expect(page).toHaveTitle(/Live Pipeline \| MSP AI WORKSPACE/);

    await page.goto('/guide');
    await expect(page).toHaveTitle(/Setup Guide \| MSP AI WORKSPACE/);
  });

  test('15. Auto-start on task creation, Pause/Resume auto-run, live popup, and Human Task Detail Side Tracker work', async ({ page }) => {
    await page.goto('/tasks/new');
    await page.getByTestId('wizard-title-input').fill('Show confirmation popup on Demo to Prod switch');
    await page.getByTestId('wizard-description-input').fill('Display a centered confirmation modal whenever a user switches from Demo mode to Prod mode.');
    await expect(page.getByTestId('wizard-autostart-checkbox')).toBeChecked();
    await page.getByTestId('wizard-submit-btn').click();

    await expect(page).toHaveURL(/\/workflow/);
    await expect(page.getByTestId('task-execution-popup')).toBeVisible();
    await expect(page.getByTestId('auto-run-pause-btn')).toBeVisible();

    // Pause auto-run cleanly
    await page.getByTestId('auto-run-pause-btn').click();
    await expect(page.getByTestId('auto-run-paused-badge')).toBeVisible();
    await expect(page.getByTestId('auto-run-start-btn')).toBeVisible();

    // Open Human Task Detail & Live Tracking Side UI
    await page.getByTestId('open-task-tracker-btn').click();
    await expect(page.getByTestId('task-tracker-drawer')).toBeVisible();
    await expect(page.getByTestId('tracker-stage-intake')).toBeVisible();
    await expect(page.getByTestId('tracker-stage-a1')).toBeVisible();
    await expect(page.getByTestId('tracker-stage-a5')).toBeVisible();

    // Resume from inside the side tracker and close
    await page.getByTestId('tracker-start-btn').click();
    await expect(page.getByTestId('tracker-pause-btn')).toBeVisible();
    await page.getByTestId('tracker-pause-btn').click();
    await page.getByTestId('close-task-tracker-btn').click();
    await expect(page.getByTestId('task-tracker-drawer')).not.toBeVisible();
  });

  test('16. Dashboard Workbench runs Start Auto, approves inline, and displays generated code, specs, tests, and merge gates', async ({ page }) => {
    await page.goto('/dashboard');
    await expect(page.getByTestId('dashboard-workbench')).toBeVisible();
    await expect(page.getByTestId('dashboard-start-auto-btn')).toBeVisible();

    // Pending approval is actionable directly on Dashboard
    await expect(page.getByTestId('dashboard-pending-approvals')).toBeVisible();
    await page.getByTestId('dashboard-approve-btn-apr-1030-spec').click();

    // Approving with autoContinue starts auto-run on the dashboard
    await expect(page.getByTestId('dashboard-pause-auto-btn')).toBeVisible();
    await page.getByTestId('dashboard-pause-auto-btn').click();
    await expect(page.getByTestId('dashboard-start-auto-btn')).toBeVisible();

    // Inspect generated Code & PR, Spec, Tests & Review, and Merge Gate tabs right on Dashboard
    await page.getByTestId('dashboard-tab-code').click();
    await page.getByTestId('dashboard-tab-spec').click();
    await expect(page.getByText('RequirementSpec')).toBeVisible();
    await page.getByTestId('dashboard-tab-tests').click();
    await expect(page.getByText('A3 Independent Testing Report')).toBeVisible();
    await page.getByTestId('dashboard-tab-merge').click();
    await expect(page.getByText('Agent Runs')).toBeVisible();
  });

  test('17. Project branch selection (Protected Master + Working Target Branch) updates PR target end-to-end', async ({ page }) => {
    await page.goto('/dashboard');
    await expect(page.getByTestId('dashboard-branch-policy')).toBeVisible();

    // Open inline branch configurator on Dashboard
    await page.getByTestId('toggle-branch-editor-btn').click();
    await page.getByTestId('select-protected-branch').selectOption('main');
    await page.getByTestId('select-working-branch').selectOption('staging');
    await page.getByTestId('save-branch-policy-btn').click();

    // Verify updated branch badges right on Dashboard
    await expect(page.getByTestId('dashboard-branch-policy')).toContainText('Master: main');
    await expect(page.getByTestId('dashboard-branch-policy')).toContainText('Target: staging');

    // Verify persistence across page navigation to /projects
    await page.goto('/projects');
    await expect(page.getByTestId('project-branch-policy')).toContainText('Master: main');
    await expect(page.getByTestId('project-branch-policy')).toContainText('Target: staging');
  });

  test('18. Dynamic per-project PATs/API keys, CSPRNG random secret setup, hints, and secret reveal/rotate work in UI', async ({ page }) => {
    await page.getByTestId('mode-toggle-prod').click();
    await expect(page).toHaveURL(/\/guide/);

    // 1. Integrations Vault: CSPRNG random secret key generator produces fresh encryption & API keys
    await page.goto('/integrations');
    await expect(page.getByText(/Encryption Vault \(AES-256-GCM\)/i)).toBeVisible();
    await page.getByRole('button', { name: 'Generate Vault Master Key' }).click();
    await expect(page.getByText(/msp_enc_[0-9a-f]{64}/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Copy .env Line' })).toBeVisible();

    // 2. Projects: Add Project modal renders dynamic per-project PAT, Jira, AI, and Generate Random controls
    await page.goto('/projects');
    await page.getByRole('button', { name: 'Add Project' }).first().click();

    await page.getByPlaceholder('e.g., My AI Project or Payments API').fill('Vault E2E Service');
    await page.getByPlaceholder('e.g., PAY').fill('VAULT');
    await page.getByPlaceholder('owner/my-repo').fill('acme-org/vault-e2e-service');

    const rawPat = 'ghp_E2eSecretPat9876543210abcd';
    const rawAiKey = 'AIzaSyE2eSecretGeminiKey12345';
    await page.getByPlaceholder(/github_pat_\.\.\./).fill(rawPat);
    await page.getByPlaceholder(/AIza\.\.\. \/ gsk_\.\.\./).fill(rawAiKey);

    // Generate random GitHub webhook secret from inline CSPRNG button
    await page.getByRole('button', { name: /Generate Random/i }).first().click();
    const ghSecInput = page.getByPlaceholder(/auto-generate CSPRNG secret/i);
    await expect(ghSecInput).toHaveValue(/^whsec_gh_vault_/);

    await page.getByRole('button', { name: 'Save Project' }).click();

    // 3. Created project displays write-only masked badges & never exposes raw PAT / AI key in DOM
    await expect(page.getByText('Vault E2E Service').first()).toBeVisible();
    await expect(page.getByText(/GitHub PAT: Encrypted/)).toBeVisible();
    await expect(page.getByText(/Random Webhook Secrets Generated for VAULT/)).toBeVisible();
    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toContain(rawPat);
    expect(bodyText).not.toContain(rawAiKey);

    // 4. Edit Keys modal preserves encrypted status badges
    await page.getByTestId('edit-project-keys-btn').click();
    await expect(page.getByTestId('edit-project-keys-modal')).toBeVisible();
    await expect(page.getByTestId('edit-project-keys-modal').getByText(/Encrypted \(/).first()).toBeVisible();
    await page.getByTestId('edit-project-keys-modal').getByRole('button', { name: 'Cancel' }).click();

    // 5. Integrations page supports on-demand webhook secret Reveal & Rotate
    await page.goto('/integrations');
    await expect(page.getByText('VAULT').first()).toBeVisible();
    await page.getByTestId('reveal-gh-secret-VAULT').click();
    const secretBox = page.getByText(/^whsec_gh_vault_[0-9a-f]{48}$/);
    await expect(secretBox).toBeVisible();
    const initialSecret = (await secretBox.innerText()).trim();
    await page.getByTestId('rotate-gh-secret-VAULT').click();
    await expect(page.getByText(/^whsec_gh_vault_[0-9a-f]{48}$/)).toBeVisible();
    await expect(page.getByText(/^whsec_gh_vault_[0-9a-f]{48}$/)).not.toHaveText(initialSecret);

    // Clean up project from MemoryStore
    await page.goto('/projects');
    await page.getByText('Vault E2E Service').first().click();
    await page.getByTestId('delete-selected-project-btn').click();
    await page.getByTestId('confirm-delete-project-btn').click();
    await expect(page.getByRole('heading', { name: 'Vault E2E Service' })).toHaveCount(0);
    await expect(page.getByText('Project Deleted')).toBeVisible();
  });

  test('19. TaskExecutionPopup dismisses cleanly while auto-running, when escalated, and after ALL STEPS PASSED', async ({ page }) => {
    await page.goto('/tasks/new');
    await page.getByTestId('wizard-title-input').fill('Verify floating task execution popup dismisses cleanly');
    await page.getByTestId('wizard-description-input').fill('Ensure clicking the X button closes the floating popup both during auto-run and after completion.');
    await page.getByTestId('wizard-submit-btn').click();

    await expect(page).toHaveURL(/\/workflow/);
    const popup = page.getByTestId('task-execution-popup');
    await expect(popup).toBeVisible();
    await expect(popup).toContainText('AUTO-RUNNING');

    // 1. Dismissing while actively running closes the popup without stopping background auto-run
    await page.getByTestId('popup-dismiss-btn').click();
    await expect(popup).not.toBeVisible();
    await expect(page.getByTestId('auto-run-pause-btn')).toBeVisible();

    // 2. Explicitly restarting auto-run brings the popup back; escalated state also dismisses cleanly
    await page.getByTestId('auto-run-pause-btn').click();
    await expect(page.getByTestId('auto-run-start-btn')).toBeVisible();
    await page.getByTestId('auto-run-start-btn').click();
    await expect(popup).toBeVisible();
    await expect(popup).toContainText('ESCALATED', { timeout: 15000 });
    await page.getByTestId('popup-dismiss-btn').click();
    await expect(popup).not.toBeVisible();

    // 3. After happy_path completes (ALL STEPS PASSED), dismissing closes the popup permanently
    await page.getByTestId('quick-scenario-happy_path').click();
    await page.getByTestId('auto-run-start-btn').click();
    await expect(popup).toContainText('ALL STEPS PASSED', { timeout: 25000 });
    await page.getByTestId('popup-dismiss-btn').click();
    await expect(popup).not.toBeVisible();

    // Wait briefly to confirm it does not reappear or get stuck on "Auto-run stopped."
    await page.waitForTimeout(500);
    await expect(popup).not.toBeVisible();
  });

  test('20. Prod mode popup stays dismissed after ALL STEPS PASSED even when backend status polls retain the completed run', async ({ page }) => {
    let phase: 'running' | 'completed' = 'running';

    await page.route('**/api/prod/status', async (route) => {
      const nowIso = new Date().toISOString();
      const isCompleted = phase === 'completed';
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          data: {
            database: { mode: 'postgres', connected: true, latencyMs: 4 },
            security: {
              encryptionAlgorithm: 'AES-256-GCM',
              encryptionConfigured: true,
              encryptionSource: 'MSP_ENCRYPTION_KEY',
              usingWeakDefaultKey: false,
              apiKeyConfigured: false,
            },
            liveIntegrations: {
              aiProvider: 'gemini',
              aiModel: 'gemini-2.5-flash',
              aiConfigured: true,
              agentModels: {
                A1: 'gemini-2.5-flash',
                A2: 'gemini-2.5-flash',
                A3: 'gemini-2.5-flash',
                A4: 'gemini-2.5-flash',
                A5: 'deterministic-merge-gate',
              },
              githubOrg: 'acme-org',
              githubRepo: 'dap-app',
              githubConnected: true,
              githubWebhookConfigured: true,
              jiraSiteUrl: 'https://acme.atlassian.net',
              jiraConnected: false,
              jiraWebhookConfigured: true,
              records: [],
            },
            budget: null,
            counts: { projects: 1, tickets: 1, approvals: 0, pendingApprovals: 0, agentRuns: 0, events: 0 },
            projects: [
              {
                id: 'proj-dap',
                tenantId: 'tenant-msp-default',
                projectKey: 'DAP',
                name: 'DAP App',
                description: 'DAP production project',
                techStack: ['Next.js', 'TypeScript'],
                ticketSystem: 'Jira',
                ticketSystemState: 'Connected',
                integrationConfig: {
                  githubRepo: 'acme-org/dap-app',
                  workingBranch: 'dev',
                  protectedBranch: 'main',
                },
                repositories: [
                  {
                    id: 'repo-dap',
                    name: 'dap-app',
                    fullName: 'acme-org/dap-app',
                    defaultBranch: 'dev',
                    protectedBranches: ['main', 'master', 'dev'],
                    connectionState: 'Connected',
                    lastSyncedAt: nowIso,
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
              },
            ],
            tickets: [
              {
                id: 'dap-5-id',
                tenantId: 'tenant-msp-default',
                ticketKey: 'DAP-5',
                title: 'Create new Project Details page on clicking "View Project"',
                description: 'Create project details page.',
                category: 'Feature',
                projectId: 'proj-dap',
                repositoryName: 'acme-org/dap-app',
                priority: 'High',
                risk: 'low',
                reporter: 'Admin',
                assignee: 'MSP AI Pipeline',
                aiEligible: true,
                outOfAutonomousScope: false,
                targetBranch: 'dev',
                state: isCompleted ? 'MERGED_TO_DEVELOP' : 'MERGING',
                currentAgent: isCompleted ? null : 'A5',
                loopCount: 0,
                maxLoops: 3,
                expectedBehaviour: 'Navigate to project details page.',
                rawAcceptanceCriteria: ['View Project opens project details page'],
                relevantModules: ['frontend'],
                contracts: [],
                transitions: [],
                agentRuns: [],
                estimatedCostUsd: 0.01,
                createdAt: nowIso,
                updatedAt: nowIso,
              },
            ],
            approvals: [],
            agentRuns: [],
            events: [],
            autoRunTickets: [
              {
                ticketId: 'dap-5-id',
                tenantId: 'tenant-msp-default',
                ticketKey: 'DAP-5',
                status: isCompleted ? 'completed' : 'running',
                stepsExecuted: isCompleted ? 7 : 6,
                lastMessage: isCompleted ? 'Merged DAP-5 into dev.' : 'Agent A5 evaluating 9 merge gates...',
                currentState: isCompleted ? 'MERGED_TO_DEVELOP' : 'MERGING',
                currentAgent: isCompleted ? null : 'A5',
                currentPhase: isCompleted ? 'Merged & completed' : 'Agent A5 evaluating 9 merge gates...',
                startedAt: nowIso,
                updatedAt: nowIso,
                stageStartedAt: nowIso,
                estimatedStageSec: isCompleted ? 0 : 3,
                estimatedTotalRemainingSec: isCompleted ? 0 : 3,
              },
            ],
          },
        }),
      });
    });

    await page.getByTestId('mode-toggle-prod').click();
    const popup = page.getByTestId('task-execution-popup');
    await expect(popup).toBeVisible();
    await expect(popup).toContainText('DAP-5');

    // Transition backend run to completed (MERGED_TO_DEVELOP)
    phase = 'completed';
    await expect(popup).toContainText('ALL STEPS PASSED', { timeout: 10000 });
    await expect(popup).toContainText('MERGED_TO_DEVELOP');

    // Dismiss the completed popup; it must close immediately and never turn into "Auto-run stopped."
    await page.getByTestId('popup-dismiss-btn').click();
    await expect(popup).not.toBeVisible();

    // Even when backend /api/prod/status is polled again and still retains DAP-5 as completed, popup stays closed
    await page.getByRole('button', { name: 'Refresh Live' }).click();
    await page.waitForTimeout(400);
    await expect(popup).not.toBeVisible();
  });
});
