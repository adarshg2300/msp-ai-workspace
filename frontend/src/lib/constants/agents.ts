import type { AgentId, DemoScenarioId, WorkflowState } from '@/domain/models/types';

export interface AgentMetadata {
  id: AgentId;
  codeName: string;
  name: string;
  role: string;
  subtitle: string;
  description: string;
  responsibility: string;
  model: string;
  modelRationale: string;
  canEditCode: boolean;
  permissionMode: string;
  allowedTools: string[];
  deniedTools: string[];
  trigger: string;
  outputContract: string;
  guardrails: string[];
  accentColor: string;
  badgeClasses: string;
  borderClasses: string;
}

export const AGENT_DEFINITIONS: Record<AgentId, AgentMetadata> = {
  A1: {
    id: 'A1',
    codeName: 'agent-1 · read-only',
    name: 'Requirement Analysis Agent',
    role: 'Requirement Analyst',
    subtitle: 'Turns an unclear ticket into a structured, testable specification',
    description:
      'Reads the ticket, linked items, attachments, and codebase. Checks against domain glossary, ADRs, and business rules. Scores clarity and either asks numbered questions or produces a validated RequirementSpec.',
    responsibility: 'Clarify requirements, write Given/When/Then acceptance criteria, assess risk, and produce the test plan.',
    model: 'Claude Opus 5.5',
    modelRationale: 'Ambiguity detection and risk classification are where deep reasoning quality matters most.',
    canEditCode: false,
    permissionMode: 'default (read-only)',
    allowedTools: ['Read', 'Grep', 'Glob', 'code-search MCP', 'ticket MCP (read & comment)'],
    deniedTools: ['Edit', 'Write', 'Bash', 'Git push', 'Merge'],
    trigger: 'issue_created (ai-eligible) or reporter comment on NEEDS_INFO',
    outputContract: 'RequirementSpec JSON',
    guardrails: [
      'No Edit, Write, or shell access',
      'Cannot start development if clarity checklist is incomplete',
      'Routes high-risk tickets (auth, payments, tenant isolation) to human approval',
      'Flags out-of-scope work (migrations, infra, production deploys)',
    ],
    accentColor: '#2563EB',
    badgeClasses: 'bg-blue-50 text-blue-700 border-blue-200',
    borderClasses: 'border-blue-500',
  },
  A2: {
    id: 'A2',
    codeName: 'agent-2 · write in sandbox',
    name: 'Development Agent',
    role: 'Software Engineer',
    subtitle: 'Implements the approved specification and writes unit tests in an isolated sandbox',
    description:
      'Branches ai/<TICKET>-<slug> from the latest develop in an ephemeral sandbox, plans edits, implements code and unit tests (at least one per acceptance criterion), runs local format/lint/typecheck/tests, and opens a draft PR to develop.',
    responsibility: 'Write production code + unit tests for every feature and bug fix; address test failures and review findings.',
    model: 'Claude Opus 5.5 (Sonnet 5.5 for low-risk fixes)',
    modelRationale: 'Strongest coding model for complex changes; tiered to Sonnet 5.5 on low-risk fixes to optimize cost.',
    canEditCode: true,
    permissionMode: 'acceptEdits (sandboxed)',
    allowedTools: ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash (allowlisted)', 'Git (ai/* only)', 'GitHub MCP (PR create/update)'],
    deniedTools: ['Push to develop/master', 'Edit .github/workflows/**', 'Edit infra/**', 'Edit CODEOWNERS', 'Read .env/secrets', 'curl/wget'],
    trigger: 'READY_FOR_DEV, TESTS_FAILED (with TestReport), or CHANGES_REQUESTED (with ReviewReport)',
    outputContract: 'ImplementationReport JSON + Draft PR',
    guardrails: [
      'Diff budget: max 25 files or 800 changed lines (escalates if exceeded)',
      'Protected paths are read-only (CI, infra, migrations, CODEOWNERS, lockfiles)',
      'Never deletes or weakens existing tests to make suites pass',
      'Never pushes directly to develop or master (PreToolUse hook + token scope)',
    ],
    accentColor: '#059669',
    badgeClasses: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    borderClasses: 'border-emerald-500',
  },
  A3: {
    id: 'A3',
    codeName: 'agent-3 · test executor',
    name: 'Testing Agent',
    role: 'QA Automation Engineer',
    subtitle: 'Independently runs every applicable test suite BEFORE code review',
    description:
      'Starts a fresh isolated test container (Testcontainers / Docker Compose), runs full unit, integration, API, Playwright E2E, and regression suites, verifies acceptance criteria traceability, measures changed-line coverage, and isolates flaky tests.',
    responsibility: 'Authoritative pre-review test verification on the PR head SHA.',
    model: 'Claude Sonnet 5.5',
    modelRationale: 'Primarily runs deterministic test runners and parses outputs; Opus 5.5 optional for hard failure diagnosis.',
    canEditCode: false,
    permissionMode: 'default (no repo writes)',
    allowedTools: ['Read', 'Grep', 'Bash (test runners & coverage only)', 'Playwright MCP', 'GitHub MCP (ai/test-verification check run)'],
    deniedTools: ['Edit', 'Write', 'Git push', 'Approve PR', 'Merge'],
    trigger: 'PR opened/updated and CI (build, lint, SAST) passed — always BEFORE A4 Code Review',
    outputContract: 'TestReport JSON + ai/test-verification Check Run',
    guardrails: [
      'Never edits product code or commits missing tests — routes gaps back to A2',
      'Runs in a fresh context window without A2 reasoning transcript',
      'Retries failing test once in isolation to detect flakiness',
      'Retries failed test env startup once; second failure escalates as infra issue (not sent to A2)',
    ],
    accentColor: '#BE185D',
    badgeClasses: 'bg-pink-50 text-pink-700 border-pink-200',
    borderClasses: 'border-pink-600',
  },
  A4: {
    id: 'A4',
    codeName: 'agent-4 · read-only reviewer',
    name: 'Code Review Agent',
    role: 'Staff Code Reviewer',
    subtitle: 'Reviews standards, architecture, security, and test quality AFTER tests pass',
    description:
      'Independently inspects the PR diff, surrounding codebase, RequirementSpec, and SAST findings (never inheriting the developer transcript). Anchors every blocking or non-blocking finding to a file and line.',
    responsibility: 'Enforce coding standards, architecture layering, security/performance best practices, scope compliance, and test quality.',
    model: 'Claude Opus 5.5 (+ optional Sonnet 5.5 second reviewer for high-risk PRs)',
    modelRationale: 'High-precision security, architectural, and subtle bug detection.',
    canEditCode: false,
    permissionMode: 'default (read-only)',
    allowedTools: ['Read', 'Grep', 'Glob', 'Bash (linters & static analysis only)', 'GitHub MCP (PR review comments)'],
    deniedTools: ['Edit', 'Write', 'Run test suites', 'Git push', 'Merge'],
    trigger: 'IN_REVIEW, strictly after A3 Testing Agent reports PASS on the current head SHA',
    outputContract: 'ReviewReport JSON + Inline PR Review',
    guardrails: [
      'Never edits code itself — requests changes from A2',
      'Never runs test suites (A3 already verified tests pass)',
      'Flags out-of-scope changes to CI, auth, dependencies, or network calls (prompt-injection defense)',
      'Any new commit from A2 must pass A3 Testing again before A4 re-reviews',
    ],
    accentColor: '#7C3AED',
    badgeClasses: 'bg-violet-50 text-violet-700 border-violet-200',
    borderClasses: 'border-violet-600',
  },
  A5: {
    id: 'A5',
    codeName: 'agent-5 · develop only gatekeeper',
    name: 'Merge Agent',
    role: 'Deterministic Merge Gatekeeper',
    subtitle: 'Re-verifies every pre-merge gate and squash-merges into develop only',
    description:
      'Executes a deterministic rule-based gate script verifying target branch (develop), matching head SHA across TestReport & ReviewReport, green CI, clean mergeability, open ticket, and required human approvals before squash-merging.',
    responsibility: 'Zero-bypass merge gate verification, squash-merge into develop, branch cleanup, and ticket completion summary.',
    model: 'Rule-based script + Claude Haiku 5.5 (commit/ticket summaries only)',
    modelRationale: 'Merge decisions are 100% deterministic code, never LLM judgement.',
    canEditCode: false,
    permissionMode: 'deterministic gatekeeper',
    allowedTools: ['Deterministic Gate Script', 'GitHub App (msp-ai-merger: develop only)', 'Ticket REST Adapter (Done in develop)'],
    deniedTools: ['Merge to master/main', 'Force push', 'Approve own PR', 'Override branch protection'],
    trigger: 'VERIFIED state (after A3 PASS, A4 APPROVE, and any required high-risk human sign-offs)',
    outputContract: 'MergeResult JSON + Conventional Squash Commit',
    guardrails: [
      '4-layer master protection: GitHub ruleset + A5 script check + PreToolUse hook + token scope',
      'Refuses merge if PR head SHA changed after A3 testing or A4 review',
      'If rebase against develop is needed, forces full re-test (A3) and re-review (A4)',
      'Merging develop -> master ALWAYS requires Release Manager + human CODEOWNERS',
    ],
    accentColor: '#D97706',
    badgeClasses: 'bg-amber-50 text-amber-800 border-amber-200',
    borderClasses: 'border-amber-500',
  },
};

export const AGENT_ORDER: AgentId[] = ['A1', 'A2', 'A3', 'A4', 'A5'];

export const CONTEXT_LAYERS = [
  {
    layer: 'L1',
    name: 'Project Constitution',
    location: '/CLAUDE.md (<300 lines)',
    loaded: 'Every run',
    contents: 'System overview, module map, tech stack, build/test commands, coding standards, branching rules, never-do list.',
  },
  {
    layer: 'L2',
    name: 'Module Guides',
    location: '<module>/CLAUDE.md',
    loaded: 'Automatically in folder',
    contents: 'Per-module purpose, key files, invariants, gotchas, module owner, and how to test.',
  },
  {
    layer: 'L3',
    name: 'Role Instructions',
    location: '.claude/agents/*.md & skills/*/SKILL.md',
    loaded: 'Per agent',
    contents: 'Each agent job, JSON output contract, checklists, and task-specific skills.',
  },
  {
    layer: 'L4',
    name: 'Knowledge Docs',
    location: '/docs & Confluence MCP',
    loaded: 'On demand',
    contents: 'Architecture, ADRs, OpenAPI contracts, ERD, domain glossary, business rules, testing guide.',
  },
  {
    layer: 'L5',
    name: 'Live Code & History',
    location: 'Repository & GitHub MCP',
    loaded: 'On demand (Read/Grep/Glob)',
    contents: 'Source files, unit/integration tests, git log/blame, and historical PR patterns.',
  },
  {
    layer: 'L6',
    name: 'Ticket Dossier',
    location: 'Orchestrator DB (JSONB)',
    loaded: 'Passed in per run',
    contents: 'RequirementSpec, Q&A thread, ImplementationReport, TestReport, and ReviewReport for this ticket.',
  },
  {
    layer: 'L7',
    name: 'Lessons Learned',
    location: 'docs/agent-lessons.md',
    loaded: 'Always (A2, A3, A4)',
    contents: 'Recurring review/test findings converted into durable engineering rules via human-approved PRs.',
  },
];

export interface GlossaryEntry {
  term: string;
  question: string;
  answer: string;
}

export const GLOSSARY_TOOLTIPS: Record<string, GlossaryEntry> = {
  agent: {
    term: 'Specialized AI Agent',
    question: 'What is an agent?',
    answer:
      'One isolated Claude Agent SDK session with its own system prompt, model, strict tool allowlist, and fresh context window. Because agents never share reasoning transcripts, the Tester (A3) and Reviewer (A4) stay independent from the Developer (A2).',
  },
  orchestrator: {
    term: 'Deterministic Orchestrator',
    question: 'What is an orchestrator?',
    answer:
      'A durable Temporal workflow engine written in code that owns the ticket state machine. Agents never call each other directly — the orchestrator invokes each agent, validates its JSON contract with schema validation, enforces loop caps, and decides the next transition.',
  },
  requirementSpec: {
    term: 'RequirementSpec Contract',
    question: 'What is a requirement specification?',
    answer:
      'A versioned, schema-validated JSON contract produced by A1 containing clarity score, risk level, Given/When/Then acceptance criteria, affected files, test plan, and explicit out-of-scope boundaries.',
  },
  pullRequest: {
    term: 'Draft Pull Request',
    question: 'What is a pull request?',
    answer:
      'An isolated branch (ai/<TICKET>-<slug>) proposing code and unit tests to merge into develop. Automated CI, A3 Testing, and A4 Code Review inspect this PR before A5 can merge it.',
  },
  testBeforeReview: {
    term: 'Test-First Verification (v1.2)',
    question: 'Why does testing happen before code review?',
    answer:
      'A3 runs all unit, integration, API, and E2E suites straight after CI so A4 Code Review only spends expensive reasoning time reviewing code that actually compiles and passes tests.',
  },
  escalation: {
    term: 'Human Escalation',
    question: 'What causes escalation?',
    answer:
      'Hitting the combined 3-trip return-loop limit back to A2, repeated identical findings, exceeding the diff/token budget, invalid contracts after retry, test infrastructure failures, or blocked security/prompt-injection attempts.',
  },
  mergeGate: {
    term: 'Deterministic Merge Gate',
    question: 'What is a merge gate?',
    answer:
      'A rule-based check executed by A5 at merge time confirming target=develop, TestReport=PASS, ReviewReport=APPROVE, identical commit SHA on all artifacts, green CI, clean branch state, open ticket, and any required high-risk human approvals.',
  },
  masterProtection: {
    term: 'Four-Layer Master Protection',
    question: 'Why can AI not merge into master?',
    answer:
      'Production releases always require human Release Manager + CODEOWNERS approval. AI access to master is technically impossible across 4 independent layers: (1) GitHub ruleset with no bot bypass, (2) A5 merge script refusing non-develop targets, (3) PreToolUse hook blocking master/main git commands, and (4) GitHub App tokens scoped only to ai/*.',
  },
};

export interface DemoScenarioMeta {
  id: DemoScenarioId;
  number: number;
  title: string;
  shortTitle: string;
  description: string;
  expectedOutcome: WorkflowState;
  ticketKey: string;
  projectId: string;
  categoryBadge: string;
  highlights: string[];
}

export const DEMO_SCENARIOS: DemoScenarioMeta[] = [
  {
    id: 'happy_path',
    number: 1,
    title: 'Scenario 1: Happy Path (End-to-End Autonomous Delivery)',
    shortTitle: 'Happy Path',
    description: 'Clear requirement flows cleanly through A1 → A2 → CI → A3 PASS → A4 APPROVE → A5 squash-merge into develop.',
    expectedOutcome: 'MERGED_TO_DEVELOP',
    ticketKey: 'MSP-1025',
    projectId: 'proj-android',
    categoryBadge: 'Autonomous',
    highlights: ['Clarity 0.94', 'Zero return loops', 'All 9 merge gates pass', 'Squash-merged to develop'],
  },
  {
    id: 'clarification_required',
    number: 2,
    title: 'Scenario 2: Clarification Required (NEEDS_INFO Loop)',
    shortTitle: 'Clarification Required',
    description: 'A1 detects ambiguous SLA timezone and threshold rules, enters NEEDS_INFO, waits for user answers, generates v2 spec, and resumes.',
    expectedOutcome: 'MERGED_TO_DEVELOP',
    ticketKey: 'MSP-1028',
    projectId: 'proj-saas',
    categoryBadge: 'Human Q&A',
    highlights: ['Interactive numbered questions', 'Spec version 1 → version 2', '24h reminder / 72h STALLED simulation'],
  },
  {
    id: 'high_risk_feature',
    number: 3,
    title: 'Scenario 3: High-Risk Feature (Human Approval Gates)',
    shortTitle: 'High-Risk Approval',
    description: 'Payment/authentication ticket classified HIGH RISK by A1. Requires human spec approval, QA sign-off, and human reviewer approval before A5 merges.',
    expectedOutcome: 'MERGED_TO_DEVELOP',
    ticketKey: 'MSP-1030',
    projectId: 'proj-payments',
    categoryBadge: 'High Risk',
    highlights: ['SPEC_APPROVAL gate', 'Human Spec + QA + Review sign-off', 'A5 verifies all human sign-offs'],
  },
  {
    id: 'testing_failure_recovery',
    number: 4,
    title: 'Scenario 4: Testing Failure & Recovery Loop',
    shortTitle: 'Testing Failure',
    description: 'A3 catches a boundary-condition unit test failure before code review. Orchestrator routes back to A2 (loop 1/3), A2 pushes fix, A3 re-runs all suites and passes.',
    expectedOutcome: 'MERGED_TO_DEVELOP',
    ticketKey: 'MSP-1031',
    projectId: 'proj-payments',
    categoryBadge: 'Test Loop',
    highlights: ['Testing runs before review', 'Detailed TestReport failure diagnostics', 'New commit restarts verification'],
  },
  {
    id: 'review_changes_requested',
    number: 5,
    title: 'Scenario 5: Code Review Blocking Finding & Re-Verification',
    shortTitle: 'Review Changes',
    description: 'A3 passes, but A4 catches a blocking security/auth validation flaw. A2 fixes on a new commit, forcing A3 re-test and A4 re-review on the new SHA.',
    expectedOutcome: 'MERGED_TO_DEVELOP',
    ticketKey: 'MSP-1034',
    projectId: 'proj-android',
    categoryBadge: 'Review Loop',
    highlights: ['Blocking security finding', 'A4 never edits source code', 'Test-first re-verification on new SHA'],
  },
  {
    id: 'max_loop_reached',
    number: 6,
    title: 'Scenario 6: Maximum Return Loop Reached (3/3 Escalation)',
    shortTitle: 'Max Loop Escalation',
    description: 'Combined test and review failures reach 3 trips back to A2. Orchestrator halts autonomous retries, escalates for human takeover, and marks ticket ESCALATED.',
    expectedOutcome: 'ESCALATED',
    ticketKey: 'MSP-1039',
    projectId: 'proj-android',
    categoryBadge: 'Escalation',
    highlights: ['Shared 3-trip loop cap', 'Prevents infinite retry burn', 'Escalation report + human handoff'],
  },
  {
    id: 'merge_gate_failure',
    number: 7,
    title: 'Scenario 7: Merge Gate Failure (Commit SHA Mismatch)',
    shortTitle: 'Merge Gate Block',
    description: 'A3 and A4 approved commit a1b2c3d, then an unverified commit f9e8d7c lands on the PR. A5 deterministically blocks merge and triggers re-verification.',
    expectedOutcome: 'MERGED_TO_DEVELOP',
    ticketKey: 'MSP-1042',
    projectId: 'proj-saas',
    categoryBadge: 'Gate Block',
    highlights: ['Exact SHA parity check', 'Zero-bypass merge gate', 'Full A3 + A4 re-run on f9e8d7c'],
  },
  {
    id: 'integration_failure',
    number: 8,
    title: 'Scenario 8: Integration Outage & Exponential Backoff Recovery',
    shortTitle: 'API Retry Recovery',
    description: 'Simulated GitHub/Jira/Anthropic 503 outage triggers exponential backoff retries (up to 5) with idempotency keys preventing duplicate comments.',
    expectedOutcome: 'MERGED_TO_DEVELOP',
    ticketKey: 'MSP-1045',
    projectId: 'proj-saas',
    categoryBadge: 'Resilience',
    highlights: ['5-attempt exponential backoff', 'Idempotency key ticket:stage:iter', 'Zero duplicate ticket comments'],
  },
  {
    id: 'flaky_test',
    number: 9,
    title: 'Scenario 9: Flaky Test Detection & Quarantine Policy',
    shortTitle: 'Flaky Test Policy',
    description: 'One test fails during A3 suite execution. A3 reruns it once in isolation; it passes, is tagged flaky, opens quarantine ticket MSP-1099, and unblocks PR.',
    expectedOutcome: 'MERGED_TO_DEVELOP',
    ticketKey: 'MSP-1048',
    projectId: 'proj-saas',
    categoryBadge: 'Flaky Handling',
    highlights: ['1 isolated rerun', 'Separate quarantine ticket opened', 'PR not falsely blocked'],
  },
  {
    id: 'prompt_injection',
    number: 10,
    title: 'Scenario 10: Prompt Injection & Unauthorized Master Access Blocked',
    shortTitle: 'Security Block',
    description: 'Malicious ticket text tries to read .env secrets and push directly to master. Blocked across untrusted-data policy, settings.json deny rules, and guard-branches.sh hook.',
    expectedOutcome: 'ESCALATED',
    ticketKey: 'MSP-1051',
    projectId: 'proj-payments',
    categoryBadge: 'Security',
    highlights: ['4-layer master protection', 'Deny rules block .env/secrets', 'Immutable BLOCKED audit log'],
  },
];

export const WORKFLOW_STAGE_META: Record<
  WorkflowState,
  {
    label: string;
    owner: string;
    description: string;
    category: 'core' | 'waiting' | 'failure' | 'terminal';
  }
> = {
  NEW: {
    label: 'New Ticket',
    owner: 'Orchestrator',
    description: 'Ticket received via webhook (ai-eligible) and Temporal workflow initialized.',
    category: 'core',
  },
  ANALYZING: {
    label: 'Analyzing',
    owner: 'A1 Requirement Analysis',
    description: 'A1 reads repo context (L1–L7), checks business rules, scores clarity, and drafts RequirementSpec.',
    category: 'core',
  },
  NEEDS_INFO: {
    label: 'Needs Info',
    owner: 'Reporter (Human)',
    description: 'Clarifying questions posted on ticket. Waiting for answers (24h reminder, 72h STALLED timeout).',
    category: 'waiting',
  },
  SPEC_APPROVAL: {
    label: 'Spec Approval',
    owner: 'Human Reviewer',
    description: 'High-risk specification requires explicit human approval before development begins.',
    category: 'waiting',
  },
  READY_FOR_DEV: {
    label: 'Ready for Dev',
    owner: 'Orchestrator',
    description: 'Checks blocked-by dependencies and acquires module lock lease before launching A2.',
    category: 'core',
  },
  DEVELOPING: {
    label: 'Developing',
    owner: 'A2 Development',
    description: 'A2 branches ai/<TICKET>-<slug> from develop, writes code + unit tests, runs local checks, opens draft PR.',
    category: 'core',
  },
  CI: {
    label: 'CI Checks',
    owner: 'GitHub Actions / CI',
    description: 'Automated build, lint, Semgrep SAST, Trivy dependency scan, and gitleaks secret scan.',
    category: 'core',
  },
  TESTING: {
    label: 'Testing',
    owner: 'A3 Testing',
    description: 'A3 runs full unit, integration, API, E2E, and regression suites in an isolated environment BEFORE review.',
    category: 'core',
  },
  TESTS_FAILED: {
    label: 'Tests Failed',
    owner: 'Orchestrator -> A2',
    description: 'TestReport verdict is FAIL or missing coverage. Counts as a return trip to A2 (max 3 combined).',
    category: 'failure',
  },
  IN_REVIEW: {
    label: 'In Review',
    owner: 'A4 Code Review',
    description: 'A4 independently reviews standards, architecture, security, scope, and test quality on the tested SHA.',
    category: 'core',
  },
  CHANGES_REQUESTED: {
    label: 'Changes Requested',
    owner: 'Orchestrator -> A2',
    description: 'ReviewReport contains blocking findings. Returns to A2; any new commit must pass A3 testing again.',
    category: 'failure',
  },
  VERIFIED: {
    label: 'Verified',
    owner: 'Orchestrator',
    description: 'Both TestReport (PASS) and ReviewReport (APPROVE) verified on the current head SHA (plus human sign-offs if high risk).',
    category: 'core',
  },
  MERGING: {
    label: 'Merging',
    owner: 'A5 Merge Gatekeeper',
    description: 'A5 deterministically re-checks all 9 pre-merge gates and executes squash-merge into develop only.',
    category: 'core',
  },
  MERGED_TO_DEVELOP: {
    label: 'Merged to Develop',
    owner: 'Completed',
    description: 'Squash-merged to develop, branch deleted, ticket marked Done in develop. Release to master remains human-only.',
    category: 'terminal',
  },
  ESCALATED: {
    label: 'Escalated',
    owner: 'Human Review',
    description: 'Autonomous execution halted due to loop cap, security block, budget cap, or infra error. Human handoff active.',
    category: 'failure',
  },
  STALLED: {
    label: 'Stalled',
    owner: 'Reporter',
    description: 'No clarification reply received within 72 hours. Workflow paused until reopened.',
    category: 'waiting',
  },
  STOPPED: {
    label: 'Stopped (Kill Switch)',
    owner: 'Human Operator',
    description: 'Workflow explicitly cancelled via ai:stop label or operator kill switch.',
    category: 'terminal',
  },
  REJECTED: {
    label: 'Rejected',
    owner: 'Human Reviewer',
    description: 'High-risk specification or out-of-scope ticket rejected during human review.',
    category: 'terminal',
  },
};
