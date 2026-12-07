import type { AgentId, WorkflowState } from '@/domain/models/types';

export type ExternalSystemTag =
  | 'Jira'
  | 'GitHub'
  | 'LLM'
  | 'Temporal'
  | 'Sandbox'
  | 'CI'
  | 'Slack'
  | 'Vault'
  | 'PostgreSQL';

export interface SystemUsageHint {
  system: ExternalSystemTag;
  shortLabel: string;
  detail: string;
}

export interface ProductionSwapMapping {
  demoNow: string;
  realProduction: string;
  howToReplace: string;
}

export interface StageGuideMetadata {
  state: WorkflowState;
  actorLabel: string;
  agentId?: AgentId;
  headline: string;
  howItWorks: string[];
  responsibility: string;
  neverDoes: string;
  agentIsolationDetail: string;
  systemsUsed: SystemUsageHint[];
  failureBehavior: string;
  humanActionHint: string;
  productionReplacement: ProductionSwapMapping[];
}

export const SYSTEM_BADGE_STYLES: Record<ExternalSystemTag, string> = {
  Jira: 'bg-blue-50 text-blue-700 border-blue-200',
  GitHub: 'bg-slate-900 text-white border-slate-800',
  LLM: 'bg-violet-50 text-violet-800 border-violet-200',
  Temporal: 'bg-amber-50 text-amber-900 border-amber-200',
  Sandbox: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  CI: 'bg-sky-50 text-sky-800 border-sky-200',
  Slack: 'bg-pink-50 text-pink-800 border-pink-200',
  Vault: 'bg-orange-50 text-orange-800 border-orange-200',
  PostgreSQL: 'bg-indigo-50 text-indigo-800 border-indigo-200',
};

export const STAGE_HINTS: Record<WorkflowState, StageGuideMetadata> = {
  NEW: {
    state: 'NEW',
    actorLabel: 'Deterministic Orchestrator (No LLM)',
    headline: 'Jira ticket received via webhook and durable workflow initialized.',
    howItWorks: [
      'Jira sends jira:issue_created webhook when a ticket has label ai-eligible (or user imports Jira JSON / story here).',
      'FastAPI Webhook Gateway verifies HMAC signature and drops duplicate deliveries.',
      'Temporal starts one durable TicketWorkflow per ticket and records state in PostgreSQL.',
    ],
    responsibility: 'Owns ticket lifecycle, deduplication, and deterministic state transitions.',
    neverDoes: 'Never runs LLM reasoning here or lets agents call each other directly.',
    agentIsolationDetail: 'No agent container is running yet. Orchestrator code validates payload & initializes isolated tenant workflow ID: ticket-{tenant}-{KEY}.',
    systemsUsed: [
      { system: 'Jira', shortLabel: 'Jira Webhook', detail: 'jira:issue_created filtered by ai-eligible label' },
      { system: 'Temporal', shortLabel: 'Temporal', detail: 'Starts durable TicketWorkflow with fixed idempotency ID' },
      { system: 'PostgreSQL', shortLabel: 'Postgres', detail: 'Inserts ticket_runs row and initial transition audit' },
    ],
    failureBehavior: 'Duplicate webhooks are safely ignored via workflow ID; API failures retry up to 5 times with exponential backoff.',
    humanActionHint: 'Click "Run Next Step" or "Play Auto" to dispatch this ticket to A1 Requirement Analysis Agent.',
    productionReplacement: [
      {
        demoNow: 'TicketInputImporter / Wizard -> localStorage state',
        realProduction: 'FastAPI Webhook Gateway (/webhooks/jira/{tenant}) + Temporal Client',
        howToReplace: 'Point Jira/Linear/ADO webhook to FastAPI gateway; verify shared HMAC secret; call temporal.start_workflow("TicketWorkflow", id=f"ticket-{tenant}-{key}").',
      },
    ],
  },
  ANALYZING: {
    state: 'ANALYZING',
    actorLabel: 'A1 — Requirement Analysis Agent (Read-Only)',
    agentId: 'A1',
    headline: 'Claude Opus 5.5 inspects the ticket, particular project context (L1–L7), and business rules to draft RequirementSpec.',
    howItWorks: [
      'Boots a fresh isolated K8s Job container with the target project repo cloned read-only.',
      'Loads THIS project’s /CLAUDE.md (L1), <module>/CLAUDE.md (L2), .claude/agents/analyst.md (L3), docs/business-rules.md & ADRs (L4).',
      'Reads Jira ticket + attachments via Atlassian MCP, scores clarity (0.0–1.0), classifies risk, and writes validated .agent/analyst-out.json (RequirementSpec).',
    ],
    responsibility: 'Convert ambiguous requests into testable Given/When/Then acceptance criteria + test plan.',
    neverDoes: 'No Edit, Write, or Bash shell access — cannot modify any code or push git branches.',
    agentIsolationDetail: 'Separate Claude Agent SDK session (max_turns=40, permission_mode="default", tools=[Read, Grep, Glob, mcp__jira]). Fresh context window; outputs validated by Pydantic/Zod before next step.',
    systemsUsed: [
      { system: 'LLM', shortLabel: 'Claude Opus 5.5', detail: 'Deep reasoning for ambiguity detection, risk scoring & Given/When/Then criteria' },
      { system: 'Jira', shortLabel: 'Jira MCP', detail: 'Reads ticket details/links & posts clarifying questions or spec summary' },
      { system: 'GitHub', shortLabel: 'Repo Read-Only', detail: 'Clones project repo read-only to identify affected files & modules' },
      { system: 'Vault', shortLabel: 'Vault Token', detail: 'Injects short-lived read-only credentials per sandbox run' },
    ],
    failureBehavior: 'If RequirementSpec fails schema validation: 1 retry with validation errors, then escalates. Prompt injections are blocked immediately.',
    humanActionHint: 'Watch A1 score clarity & risk — if info is missing it pauses at NEEDS_INFO; if high-risk it pauses at SPEC_APPROVAL.',
    productionReplacement: [
      {
        demoNow: 'contractFactory.buildRequirementSpec() deterministic mock',
        realProduction: 'Claude Agent SDK (claude-opus-5-5) inside K8s Job + Atlassian MCP',
        howToReplace: 'Run sandbox/runner.py with AGENT_ROLE=analyst, setting_sources=["project"] so project CLAUDE.md + hooks load automatically, validate .agent/analyst-out.json with Pydantic.',
      },
    ],
  },
  NEEDS_INFO: {
    state: 'NEEDS_INFO',
    actorLabel: 'Human Reporter (Clarification Required)',
    agentId: 'A1',
    headline: 'A1 found missing/ambiguous requirements and posted numbered questions on the Jira ticket.',
    howItWorks: [
      'A1 posts one structured comment with numbered questions via Atlassian MCP and applies label ai:needs-info.',
      'Orchestrator pauses the Temporal workflow — Development Agent (A2) is strictly blocked from starting.',
      'When reporter replies, Jira comment_created webhook signals Temporal to re-run A1 and generate Spec v2.',
    ],
    responsibility: 'Reporter answers open questions so requirements are unambiguous before coding starts.',
    neverDoes: 'A2 Development Agent is NEVER allowed to guess requirements or start on an incomplete spec.',
    agentIsolationDetail: 'A1 container has already terminated (zero idle compute cost!). Temporal durably persists workflow state while waiting up to 72 hours.',
    systemsUsed: [
      { system: 'Jira', shortLabel: 'Jira Comment + Label', detail: 'Adds ai:needs-info label & listens for reporter comment_created webhook' },
      { system: 'Temporal', shortLabel: '24h / 72h Timers', detail: 'Durable wait condition: 24h reminder, 72h auto-STALLED timeout' },
      { system: 'Slack', shortLabel: 'Slack Reminder', detail: 'Notifies reporter if unanswered after 24 hours' },
    ],
    failureBehavior: 'If reporter stays silent for 72 hours, Temporal transitions the ticket cleanly to STALLED.',
    humanActionHint: 'Answer all numbered questions in the yellow Clarification Panel above (or click "Fill Realistic Demo Answers") and submit!',
    productionReplacement: [
      {
        demoNow: 'In-browser Clarification Form -> DemoEngine.submitClarificationAnswers()',
        realProduction: 'Jira comment_created webhook -> Temporal signal("reporter_replied", text)',
        howToReplace: 'Webhook gateway ignores bot comments and forwards human replies as Temporal signals, waking up A1 with the Q&A thread.',
      },
    ],
  },
  SPEC_APPROVAL: {
    state: 'SPEC_APPROVAL',
    actorLabel: 'Human Reviewer (High-Risk Gate)',
    agentId: 'A1',
    headline: 'High-risk change (auth, payments, or tenant isolation) requires human sign-off before coding.',
    howItWorks: [
      'A1 classified risk=high and wrote RequirementSpec JSON.',
      'Orchestrator sends an interactive approval card and queues the request in the Human Approval Center.',
      'Workflow stays paused until a human approves or rejects the specification.',
    ],
    responsibility: 'Human reviewer verifies scope, security boundaries, and acceptance criteria before A2 runs.',
    neverDoes: 'AI agents cannot self-approve high-risk specifications.',
    agentIsolationDetail: 'Workflow paused durably in Temporal waiting on human signal spec_decision(approved: bool). Zero agent containers running.',
    systemsUsed: [
      { system: 'Slack', shortLabel: 'Slack Approval Card', detail: 'Interactive Approve / Reject button sends Temporal spec_decision signal' },
      { system: 'Jira', shortLabel: 'Jira Label Signal', detail: 'Also accepts ai:spec-approved label from a human reviewer' },
      { system: 'Temporal', shortLabel: 'Human Signal Wait', detail: 'Workflow stays durably paused until spec_decision arrives' },
    ],
    failureBehavior: 'If rejected (with mandatory reason), workflow terminates cleanly in REJECTED without touching any code.',
    humanActionHint: 'Use the Human Approval Panel above to Approve or Reject this high-risk specification.',
    productionReplacement: [
      {
        demoNow: 'Inline Human Approval Panel',
        realProduction: 'Slack Interactive Buttons / Jira Label -> Temporal signal("spec_decision")',
        howToReplace: 'Verify Slack signing secret in FastAPI gateway before sending spec_decision signal.',
      },
    ],
  },
  READY_FOR_DEV: {
    state: 'READY_FOR_DEV',
    actorLabel: 'Deterministic Orchestrator (Dependency & Lock Check)',
    headline: 'Specification approved! Orchestrator verifies ticket dependencies and acquires module locks.',
    howItWorks: [
      'Checks Jira blocked-by links to confirm all prerequisite tickets are already merged into develop.',
      'Acquires exclusive leases in PostgreSQL module_locks for A1 affected modules to prevent branch conflicts.',
      'Checks tenant concurrency limit (2–3 tickets in flight per repo) before launching A2 sandbox.',
    ],
    responsibility: 'Prevent parallel AI branches from colliding on the same code modules.',
    neverDoes: 'Never launches conflicting edits on the same module simultaneously.',
    agentIsolationDetail: 'Pure orchestrator code executing a PostgreSQL transaction on module_locks(tenant, repo, module).',
    systemsUsed: [
      { system: 'PostgreSQL', shortLabel: 'Module Locks', detail: 'Transactional lease on (tenant, repo, module) in PostgreSQL' },
      { system: 'Temporal', shortLabel: 'Queue Scheduler', detail: 'Enforces max parallel tickets per repository' },
      { system: 'Jira', shortLabel: 'Status -> In Progress', detail: 'Orchestrator REST call transitions Jira status' },
    ],
    failureBehavior: 'If a blocker is still open or module is locked, ticket safely waits in READY_FOR_DEV.',
    humanActionHint: 'Click "Run Next Step" to lease module locks and launch A2 Development Agent in an ephemeral sandbox.',
    productionReplacement: [
      {
        demoNow: 'In-memory state transition READY_FOR_DEV -> DEVELOPING',
        realProduction: 'PostgreSQL transactional module_locks + Jira REST transition',
        howToReplace: 'Insert lease rows with expires_at in PostgreSQL before launching K8s Job for A2.',
      },
    ],
  },
  DEVELOPING: {
    state: 'DEVELOPING',
    actorLabel: 'A2 — Development Agent (Write in Sandbox)',
    agentId: 'A2',
    headline: 'Claude Opus 5.5 (or Sonnet 5.5 for low risk) writes production code + unit tests and opens a Draft PR to develop.',
    howItWorks: [
      'Spins up a fresh non-root Kubernetes Job sandbox cloned from latest develop.',
      'Creates feature branch ai/<TICKET>-<slug>, implements code + at least 1 unit test per acceptance criterion.',
      'Runs formatter, linter, typechecker, and local unit tests; pushes branch via msp-ai-developer and opens Draft PR targeting develop.',
    ],
    responsibility: 'Own production code + unit tests in the same PR while respecting the 25-file / 800-line diff budget.',
    neverDoes: 'Never pushes to develop or master, never weakens existing tests, never edits CI/infra/CODEOWNERS/.env.',
    agentIsolationDetail: 'Separate Claude Agent SDK session (max_turns=120, permission_mode="acceptEdits", allowlisted Bash only). Receives ONLY L1–L5 project context + RequirementSpec (+ TestReport/ReviewReport on retry).',
    systemsUsed: [
      { system: 'LLM', shortLabel: 'Claude Opus / Sonnet 5.5', detail: 'Plans implementation, edits code, writes unit tests & ImplementationReport' },
      { system: 'Sandbox', shortLabel: 'K8s Ephemeral Job', detail: 'Isolated container with egress restricted & PreToolUse guard-branches.sh hook' },
      { system: 'GitHub', shortLabel: 'msp-ai-developer App', detail: 'Token scoped ONLY to ai/* branches; opens Draft PR targeting develop' },
      { system: 'Vault', shortLabel: '1h Scoped Token', detail: 'Short-lived installation token injected at runtime' },
    ],
    failureBehavior: 'Exceeding diff budget (25 files / 800 lines) escalates; GitHub/LLM 503 errors retry up to 5x with exponential backoff & idempotency keys.',
    humanActionHint: 'Inspect A2 generated files, commits, and code diffs in the Live Agent Response card below!',
    productionReplacement: [
      {
        demoNow: 'contractFactory.buildImplementationReport() simulated diffs',
        realProduction: 'Claude Agent SDK in ephemeral K8s Job + msp-ai-developer GitHub App',
        howToReplace: 'Launch K8s Job with project Docker toolchain image, mount Vault 1h GitHub App token scoped to ai/*, enforce .claude/settings.json + guard-branches.sh.',
      },
    ],
  },
  CI: {
    state: 'CI',
    actorLabel: 'Automated CI Pipeline (Deterministic Tools)',
    headline: 'GitHub Actions runs build, linter, Semgrep SAST, Trivy dependency scan, and gitleaks secret scan.',
    howItWorks: [
      'Deterministic CI verifies compilation, formatting, and static linting.',
      'Semgrep scans for security anti-patterns; Trivy checks dependencies; gitleaks blocks any leaked secrets.',
      'Only after CI turns green does Orchestrator launch A3 Testing Agent.',
    ],
    responsibility: 'Fast, deterministic security & build gate complementing AI reasoning.',
    neverDoes: 'Does not invoke LLM reasoning — 100% rule-based scanners.',
    agentIsolationDetail: 'Runs on GitHub Actions / CI runners completely independent of agent sandboxes. Results feed A4 Code Review and block A5 on high-severity findings.',
    systemsUsed: [
      { system: 'CI', shortLabel: 'Semgrep · Trivy · gitleaks', detail: 'Automated SAST, CVE dependency scan, and secret leak scanner' },
      { system: 'GitHub', shortLabel: 'GitHub Actions', detail: 'Reports required status checks on PR head SHA' },
      { system: 'Temporal', shortLabel: 'CI Gate', detail: 'Waits for green check_suite before dispatching A3' },
    ],
    failureBehavior: 'Build, lint, or high-severity SAST failure blocks progression and routes diagnostics back to A2.',
    humanActionHint: 'Click "Run Next Step" to complete CI checks and trigger A3 Testing Agent BEFORE Code Review.',
    productionReplacement: [
      {
        demoNow: 'Simulated CI status transition',
        realProduction: 'GitHub Actions workflow + Semgrep + Trivy + gitleaks check_suite webhook',
        howToReplace: 'Receive GitHub check_suite webhook in FastAPI gateway or poll GitAdapter.branch_status() until required CI checks are green.',
      },
    ],
  },
  TESTING: {
    state: 'TESTING',
    actorLabel: 'A3 — Testing Agent (Runs BEFORE Code Review)',
    agentId: 'A3',
    headline: 'Claude Sonnet 5.5 boots isolated Testcontainers + Playwright and runs ALL test suites before review.',
    howItWorks: [
      'Starts a fresh context window (zero A2 developer transcript bias) and clean Testcontainers DB/stubs.',
      'Runs full unit suite (catch regressions), affected integration/API suites, and Playwright UI E2E flows.',
      'Verifies 100% AC traceability and changed-line coverage (>=80%); posts GitHub check run ai/test-verification.',
    ],
    responsibility: 'Authoritatively prove the code works BEFORE spending A4 review effort.',
    neverDoes: 'NEVER edits production code or commits missing tests — routes gaps back to A2.',
    agentIsolationDetail: 'Fresh Claude Agent SDK session (claude-sonnet-5-5, max_turns=80, NO Edit/Write tools). Never reads A2 reasoning transcript — receives ONLY RequirementSpec + PR head SHA.',
    systemsUsed: [
      { system: 'LLM', shortLabel: 'Claude Sonnet 5.5', detail: 'Runs test tools, diagnoses root cause of failures & produces TestReport JSON' },
      { system: 'Sandbox', shortLabel: 'Testcontainers + Playwright', detail: 'Isolated test databases, stubbed external APIs & headless browser MCP' },
      { system: 'GitHub', shortLabel: 'msp-ai-tester App', detail: 'Posts ai/test-verification Check Run (read-only repo access)' },
      { system: 'Jira', shortLabel: 'Jira Test Summary', detail: 'Orchestrator posts pass/fail counts & check link to ticket' },
    ],
    failureBehavior: 'Failing test is retried ONCE in isolation: if it passes -> marked flaky & separate quarantine ticket opened (PR unblocked). Real failure -> TESTS_FAILED -> back to A2. Env startup fails twice -> escalated as infra issue.',
    humanActionHint: 'Watch how A3 catches failures, isolates flaky tests, or hands a green TestReport to A4 Code Review!',
    productionReplacement: [
      {
        demoNow: 'contractFactory.buildTestReport() simulated suites',
        realProduction: 'Claude Agent SDK (Sonnet 5.5) + Testcontainers + Playwright MCP + msp-ai-tester GitHub App',
        howToReplace: 'Launch isolated K8s Job for AGENT_ROLE=tester; execute project commands from docs/testing-guide.md; post GitHub Check Run ai/test-verification.',
      },
    ],
  },
  TESTS_FAILED: {
    state: 'TESTS_FAILED',
    actorLabel: 'Orchestrator Feedback Router (Testing Failure Loop)',
    agentId: 'A3',
    headline: 'A3 Testing Agent reported FAIL — Code Review is skipped and ticket routes back to A2 Development.',
    howItWorks: [
      'Orchestrator increments the shared return-loop counter (max 3 trips across testing + review).',
      'Attaches structured TestReport failure diagnostics (test name, error, file, likely cause, suggested fix).',
      'Routes back to A2 Development; the new commit MUST pass CI and A3 Testing again before A4 ever runs.',
    ],
    responsibility: 'Keep feedback deterministic and enforce the hard 3-loop escalation ceiling.',
    neverDoes: 'Never lets A4 review broken code and never loops infinitely past 3 return trips.',
    agentIsolationDetail: 'Orchestrator writes failing TestReport into ticket dossier (L6) and passes it as fresh structured input to a brand-new A2 Development sandbox.',
    systemsUsed: [
      { system: 'Temporal', shortLabel: 'Loop Counter (max 3)', detail: 'Shared cap across TESTS_FAILED and CHANGES_REQUESTED' },
      { system: 'PostgreSQL', shortLabel: 'TestReport JSONB', detail: 'Persists failing TestReport in ticket dossier L6' },
      { system: 'Jira', shortLabel: 'Failure Comment', detail: 'Posts failing test count and link for human visibility' },
    ],
    failureBehavior: 'If loop count reaches 3/3 (or identical failure repeats), workflow halts and transitions to ESCALATED.',
    humanActionHint: 'Inspect the exact failing test and likely cause in the Agent Response below, then continue to watch A2 fix it (or escalate at 3/3)!',
    productionReplacement: [
      {
        demoNow: 'DemoEngine loop counter check + transition to DEVELOPING/ESCALATED',
        realProduction: 'Temporal TicketWorkflow for attempt in range(MAX_LOOPS + 1) loop',
        howToReplace: 'Handled directly inside orchestrator/workflows/ticket_workflow.py with durable state history.',
      },
    ],
  },
  IN_REVIEW: {
    state: 'IN_REVIEW',
    actorLabel: 'A4 — Code Review Agent (Read-Only Reviewer)',
    agentId: 'A4',
    headline: 'Claude Opus 5.5 independently inspects code standards, architecture, security & test quality after A3 PASS.',
    howItWorks: [
      'Starts fresh without A2 developer reasoning so it evaluates code objectively.',
      'Reads PR diff, RequirementSpec, CLAUDE.md, SAST results, and unit tests (reads tests, does not execute them).',
      'Anchors every blocking or non-blocking finding to exact file & line and posts PR review via msp-ai-reviewer.',
    ],
    responsibility: 'Enforce coding standards, layering, security validation, scope compliance, and test readability.',
    neverDoes: 'NEVER edits code itself and NEVER runs test suites.',
    agentIsolationDetail: 'Separate Claude Agent SDK session (claude-opus-5-5, max_turns=60, NO Edit/Write tools). Separate GitHub App identity (msp-ai-reviewer) so A2 can never approve its own PR.',
    systemsUsed: [
      { system: 'LLM', shortLabel: 'Claude Opus 5.5', detail: 'High-precision security, architecture & scope compliance reviewer' },
      { system: 'GitHub', shortLabel: 'msp-ai-reviewer App', detail: 'Separate bot identity posts APPROVE or REQUEST_CHANGES inline review' },
      { system: 'CI', shortLabel: 'SAST Input', detail: 'Consumes Semgrep & Trivy static scan output during review' },
    ],
    failureBehavior: 'Any blocking finding transitions to CHANGES_REQUESTED -> back to A2 -> must pass A3 Testing again on new SHA.',
    humanActionHint: 'Watch A4 either APPROVE the PR or raise a blocking security/architecture finding anchored to file:line.',
    productionReplacement: [
      {
        demoNow: 'contractFactory.buildReviewReport() mock findings',
        realProduction: 'Claude Agent SDK (Opus 5.5) + msp-ai-reviewer GitHub App (PR review comments)',
        howToReplace: 'Run AGENT_ROLE=reviewer with Read/Grep/Glob + mcp__github__create_pull_request_review; validate .agent/reviewer-out.json.',
      },
    ],
  },
  CHANGES_REQUESTED: {
    state: 'CHANGES_REQUESTED',
    actorLabel: 'Orchestrator Feedback Router (Review Loop)',
    agentId: 'A4',
    headline: 'A4 Code Review flagged blocking finding(s) — returning PR to A2 Development for fixes.',
    howItWorks: [
      'A4 never modifies source code; it outputs structured ReviewReport findings with file, line, and fix_hint.',
      'Orchestrator increments the shared return-loop counter (max 3 total trips to A2).',
      'After A2 commits the fix, verification restarts from CI → A3 Testing → A4 Review on the new head SHA.',
    ],
    responsibility: 'Guarantee every review fix is re-tested before re-review and merge.',
    neverDoes: 'Never skips A3 Testing after a code review fix commit.',
    agentIsolationDetail: 'ReviewReport JSON is passed to a fresh A2 Development container. Any resulting commit produces a new head_sha, automatically invalidating prior TestReport & ReviewReport.',
    systemsUsed: [
      { system: 'GitHub', shortLabel: 'PR Inline Comments', detail: 'Review findings anchored directly to file & line numbers' },
      { system: 'Temporal', shortLabel: 'Shared Loop Cap', detail: 'Counts against the 3-trip limit shared with testing failures' },
    ],
    failureBehavior: 'Exceeding 3 combined trips or repeating the exact same finding triggers early ESCALATED handoff.',
    humanActionHint: 'Inspect A4 blocking findings below, then continue to watch A2 fix the bug and re-run testing first!',
    productionReplacement: [
      {
        demoNow: 'DemoEngine routing CHANGES_REQUESTED -> DEVELOPING',
        realProduction: 'Temporal TicketWorkflow passing ReviewReport contract into next A2 activity',
        howToReplace: 'Orchestrator passes ReviewReport JSONB as feedback payload to run_agent("developer", ...).',
      },
    ],
  },
  VERIFIED: {
    state: 'VERIFIED',
    actorLabel: 'Orchestrator (Pre-Merge Verification Checkpoint)',
    headline: 'Both A3 TestReport (PASS) and A4 ReviewReport (APPROVE) confirmed on the current commit SHA.',
    howItWorks: [
      'Confirms A3 PASS and A4 APPROVE exist for the latest PR head commit.',
      'For HIGH-RISK tickets, pauses until human QA sign-off AND human code-review sign-off are approved in Approval Center.',
      'Once all risk-based sign-offs are complete, invokes A5 Merge Agent.',
    ],
    responsibility: 'Enforce the Approval Matrix (§8.2) before allowing A5 to touch the merge gate.',
    neverDoes: 'Never bypasses human QA or human reviewer gates on high-risk changes.',
    agentIsolationDetail: 'Orchestrator gate verifying PostgreSQL approvals table before invoking deterministic A5 merge activity.',
    systemsUsed: [
      { system: 'Temporal', shortLabel: 'Gate Coordinator', detail: 'Verifies required human sign-offs on high-risk tickets' },
      { system: 'Slack', shortLabel: 'High-Risk Sign-offs', detail: 'Requests QA & Human Reviewer approvals when risk=high' },
    ],
    failureBehavior: 'If a new commit drifts onto the PR now, A5 will detect the SHA mismatch and block merge.',
    humanActionHint: 'If this is a high-risk ticket, approve pending QA & Human Reviewer gates above; otherwise continue to invoke A5 Merge Gatekeeper.',
    productionReplacement: [
      {
        demoNow: 'In-browser Approval Center checks',
        realProduction: 'PostgreSQL approvals table + Slack interactive callbacks',
        howToReplace: 'Require rows in approvals(kind="qa_signoff") and approvals(kind="human_review") for risk="high".',
      },
    ],
  },
  MERGING: {
    state: 'MERGING',
    actorLabel: 'A5 — Deterministic Merge Gatekeeper (develop only)',
    agentId: 'A5',
    headline: 'Rule-based merge script re-checks all 9 pre-merge gates at merge time before squash-merging to develop.',
    howItWorks: [
      'Deterministic code (NOT an LLM!) checks: base=develop, open ticket, TestReport=PASS, ReviewReport=APPROVE, exact SHA match across all 3, green CI, branch up-to-date, zero conflicts, and required approvals.',
      'Uses msp-ai-merger GitHub App to squash-merge into develop and delete the ai/* branch.',
      'Uses Claude Haiku 5.5 only for writing the clean conventional commit summary & Jira completion note.',
    ],
    responsibility: 'Zero-bypass merge verification into develop only.',
    neverDoes: 'Technically IMPOSSIBLE to merge into master/main, force-push, or override branch protection.',
    agentIsolationDetail: 'Runs as a deterministic Python Temporal activity (orchestrator/activities/merge.py) using explicit if/raise GateFailed checks — never relies on LLM judgement for merge decisions.',
    systemsUsed: [
      { system: 'GitHub', shortLabel: 'msp-ai-merger App', detail: 'Squash-merges into develop only; rulesets deny master access' },
      { system: 'LLM', shortLabel: 'Claude Haiku 5.5 (Text Only)', detail: 'Drafts conventional commit & ticket summary; merge decision is 100% code' },
      { system: 'Jira', shortLabel: 'REST -> Done in develop', detail: 'Orchestrator moves ticket status and posts merge summary' },
    ],
    failureBehavior: 'If PR head SHA drifted after testing/review, A5 deterministically BLOCKS merge and returns the PR to A3 Testing to re-verify.',
    humanActionHint: 'Watch all 9 deterministic gate checks execute — if SHA drifted (Scenario 7), A5 blocks merge automatically!',
    productionReplacement: [
      {
        demoNow: 'workflowMachine.evaluateMergeGates() + DemoGitAdapter.merge()',
        realProduction: 'orchestrator/activities/merge.py + GitHub REST Squash Merge (msp-ai-merger App)',
        howToReplace: 'Call GitHub REST API with msp-ai-merger installation token; assert pr.base_branch == "develop" and pr.head_sha == tested_sha == reviewed_sha.',
      },
    ],
  },
  MERGED_TO_DEVELOP: {
    state: 'MERGED_TO_DEVELOP',
    actorLabel: 'Completed in develop (Master Release = Human Only)',
    agentId: 'A5',
    headline: 'Verified code squash-merged into develop! Ticket is Done in develop and Release Approval is queued for humans.',
    howItWorks: [
      'Feature branch deleted automatically; MergeResult JSON archived to PostgreSQL & S3 (1-year audit retention).',
      'Jira ticket transitioned to "Done in develop" with full traceability links.',
      'A human-only Release Approval (develop -> master) is created for Release Manager + CODEOWNERS.',
    ],
    responsibility: 'Provide full audit traceability from ticket to commit SHA to agent run.',
    neverDoes: 'NEVER deploys to production or merges develop -> master autonomously.',
    agentIsolationDetail: 'All temporary containers destroyed, module locks released in PostgreSQL, transcripts & diffs archived immutably in S3.',
    systemsUsed: [
      { system: 'GitHub', shortLabel: 'Merged -> develop', detail: 'Squash commit landed on develop; master remains locked to humans' },
      { system: 'Jira', shortLabel: 'Done in develop', detail: 'Ticket closed in develop with summary comment' },
      { system: 'PostgreSQL', shortLabel: '1-Year Audit Trail', detail: 'All contracts, transitions, diffs & test logs archived' },
    ],
    failureBehavior: 'If a post-merge regression is detected on develop, platform creates an automatic revert PR, reopens the ticket, and proposes a new agent-lessons.md rule.',
    humanActionHint: 'Complete! Inspect all 9 tabs in "Full Ticket Detail" or try any Failure Case / Jira Import above.',
    productionReplacement: [
      {
        demoNow: 'Local browser persistence + Human Approval Center release card',
        realProduction: 'PostgreSQL + S3 1-year bucket + GitHub Human-Only Release PR (develop -> master)',
        howToReplace: 'Archive full OpenTelemetry/Langfuse trace links & S3 logs; Release Manager + CODEOWNERS approve release PR to master.',
      },
    ],
  },
  ESCALATED: {
    state: 'ESCALATED',
    actorLabel: 'Human Reviewer (Escalation Handoff)',
    headline: 'Autonomous execution halted safely and escalated for human review with full diagnostic summary.',
    howItWorks: [
      'Triggered by 3/3 return-loop cap, prompt-injection security block, budget/diff cap, or test infra failure.',
      'Orchestrator applies Jira label ai:escalated and sends an alert with full diagnostics.',
      'Preserves all completed artifacts and creates an Escalation Decision in Human Approval Center.',
    ],
    responsibility: 'Human engineer decides whether to authorize a targeted retry or take over manually.',
    neverDoes: 'Never retries infinitely or silently drops a failed workflow.',
    agentIsolationDetail: 'Autonomous loop terminated cleanly; all sandboxes destroyed; immutable security/failure audit written.',
    systemsUsed: [
      { system: 'Slack', shortLabel: 'Escalation Alert', detail: 'Sends ticket, stage, attempts, blocker & contract links' },
      { system: 'Jira', shortLabel: 'Label ai:escalated', detail: 'Flags ticket for human engineering handoff' },
      { system: 'PostgreSQL', shortLabel: 'Immutable Audit', detail: 'Records exact failure / security block reason' },
    ],
    failureBehavior: 'Remains safely paused until a human decides in Approval Center.',
    humanActionHint: 'Act on the Escalation Decision above (Approve to authorize recovery retry, or Reject with reason for manual takeover).',
    productionReplacement: [
      {
        demoNow: 'In-app Escalation Approval Request + Audit event',
        realProduction: 'Slack On-Call Alert + Jira ai:escalated + PagerDuty/Opsgenie optional hook',
        howToReplace: 'Call escalate() Temporal activity to post Slack blocks with links to PR, TestReport, ReviewReport & Langfuse trace.',
      },
    ],
  },
  STALLED: {
    state: 'STALLED',
    actorLabel: 'Reporter / Project Manager',
    headline: 'Workflow stalled after 72 hours with no reply to A1 clarification questions.',
    howItWorks: [
      'Temporal 24-hour reminder fired first; after 72 hours total silence, wait_condition timed out.',
      'Workflow transitioned cleanly to STALLED without wasting compute or guessing requirements.',
    ],
    responsibility: 'Reopen once reporter provides missing requirements.',
    neverDoes: 'Never proceeds to development with unresolved questions.',
    agentIsolationDetail: 'Durable Temporal timer closed workflow cleanly with zero wasted LLM tokens.',
    systemsUsed: [
      { system: 'Temporal', shortLabel: '72h Durable Timer', detail: 'Timeout expired cleanly' },
      { system: 'Jira', shortLabel: 'Status STALLED', detail: 'Updated ticket label & notified PM' },
    ],
    failureBehavior: 'Safe pause state; zero LLM tokens consumed while waiting.',
    humanActionHint: 'Restart the scenario or select another demo scenario above to continue exploring.',
    productionReplacement: [
      {
        demoNow: 'Simulated 72h STALLED timer button',
        realProduction: 'Temporal wait_condition(..., timeout=timedelta(hours=72))',
        howToReplace: 'Native Temporal durable timer requires zero cron polling.',
      },
    ],
  },
  STOPPED: {
    state: 'STOPPED',
    actorLabel: 'Human Operator (Kill Switch)',
    headline: 'Workflow explicitly halted via ai:stop kill switch and handed off to humans.',
    howItWorks: [
      'Human operator triggered Stop / label ai:stop.',
      'Temporal stop() signal cancelled pending activities while preserving complete audit history.',
    ],
    responsibility: 'Immediate operator override at any point in the delivery pipeline.',
    neverDoes: 'Never resumes autonomously after kill switch.',
    agentIsolationDetail: 'Any running K8s Job sandbox receives SIGTERM and module locks are immediately released.',
    systemsUsed: [
      { system: 'Jira', shortLabel: 'Label ai:stop', detail: 'Kill switch label synced with orchestrator' },
      { system: 'Temporal', shortLabel: 'stop() Signal', detail: 'Clean cancellation preserving audit records' },
    ],
    failureBehavior: 'Terminal safe stop.',
    humanActionHint: 'Click "Restart" or pick any scenario above to run a new workflow.',
    productionReplacement: [
      {
        demoNow: 'Stop button -> DemoEngine.stopTicketWorkflow()',
        realProduction: 'Jira label ai:stop webhook -> Temporal signal("stop")',
        howToReplace: 'Webhook gateway translates ai:stop label addition into Temporal workflow cancellation signal.',
      },
    ],
  },
  REJECTED: {
    state: 'REJECTED',
    actorLabel: 'Human Reviewer (Spec Rejected)',
    headline: 'High-risk specification was rejected during human review in SPEC_APPROVAL.',
    howItWorks: [
      'Human reviewer recorded mandatory rejection reason in Approval Center.',
      'Workflow terminated cleanly before A2 Development ever touched the repository.',
    ],
    responsibility: 'Prevent unapproved high-risk work from entering engineering sandboxes.',
    neverDoes: 'Never creates branches or PRs for rejected specifications.',
    agentIsolationDetail: 'Terminated before A2 container creation; zero git mutations occurred.',
    systemsUsed: [
      { system: 'Jira', shortLabel: 'Rejection Reason Logged', detail: 'Audit comment posted to ticket' },
      { system: 'Temporal', shortLabel: 'spec_decision(false)', detail: 'Cleanly terminated workflow' },
    ],
    failureBehavior: 'Terminal outcome; zero code changes made.',
    humanActionHint: 'Pick any scenario above to start another workflow run.',
    productionReplacement: [
      {
        demoNow: 'Approval Center Reject -> REJECTED',
        realProduction: 'Slack/Jira Rejection Signal -> Temporal clean termination',
        howToReplace: 'Record decision and reason in PostgreSQL approvals table and post comment to Jira.',
      },
    ],
  },
};
