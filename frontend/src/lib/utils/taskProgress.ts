import type {
  AgentId,
  AgentRunRecord,
  ApprovalRequest,
  Project,
  Ticket,
  WorkflowState,
} from '@/domain/models/types';
import { validateBranchTarget } from '@/domain/state-machine/workflowMachine';

export type StageTrackStatus = 'PASS' | 'FAIL' | 'RUNNING' | 'ACTION' | 'STOPPED' | 'PENDING';

export interface CheckItem {
  id: string;
  label: string;
  status: 'PASS' | 'FAIL' | 'PENDING' | 'RUNNING';
  detail: string;
}

export interface StageTrackEntry {
  id: string;
  stepNum: number;
  title: string;
  agent: string;
  status: StageTrackStatus;
  summary: string;
  checks: CheckItem[];
}

export interface TaskProgressSnapshot {
  currentStepNum: number;
  totalSteps: number;
  percent: number;
  currentStageTitle: string;
  isTerminal: boolean;
  isMerged: boolean;
  isWaitingHuman: boolean;
  hasFailure: boolean;
  failedStageId?: string;
  failureReason?: string;
  passedChecks: number;
  failedChecks: number;
  pendingChecks: number;
  stages: StageTrackEntry[];
}

const STATE_TO_STEP_INDEX: Record<WorkflowState, number> = {
  NEW: 0,
  ANALYZING: 1,
  NEEDS_INFO: 1,
  SPEC_APPROVAL: 1,
  READY_FOR_DEV: 1,
  STALLED: 1,
  REJECTED: 1,
  DEVELOPING: 2,
  CI: 3,
  TESTING: 4,
  TESTS_FAILED: 4,
  IN_REVIEW: 5,
  CHANGES_REQUESTED: 5,
  VERIFIED: 5,
  MERGING: 6,
  MERGED_TO_DEVELOP: 7,
  ESCALATED: 1,
  STOPPED: 0,
};

const AGENT_TO_STEP_INDEX: Record<AgentId, number> = {
  A1: 1,
  A2: 2,
  A3: 4,
  A4: 5,
  A5: 6,
};

const REMAINING_STAGE_SEC: Record<WorkflowState, number> = {
  NEW: 43,
  ANALYZING: 42,
  NEEDS_INFO: 35,
  SPEC_APPROVAL: 34,
  READY_FOR_DEV: 34,
  DEVELOPING: 33,
  CI: 19,
  TESTING: 18,
  TESTS_FAILED: 34,
  IN_REVIEW: 11,
  CHANGES_REQUESTED: 34,
  VERIFIED: 4,
  MERGING: 3,
  MERGED_TO_DEVELOP: 0,
  ESCALATED: 0,
  STALLED: 0,
  STOPPED: 0,
  REJECTED: 0,
};

export function estimateRemainingPipelineSeconds(state: WorkflowState): number {
  return REMAINING_STAGE_SEC[state] ?? 0;
}

export function formatDurationCompact(totalSeconds: number): string {
  const sec = Math.max(0, Math.round(totalSeconds));
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem === 0 ? `${mins}m` : `${mins}m ${rem}s`;
}

function getLatestAgentRun(runs: AgentRunRecord[] | undefined, agentId: AgentId): AgentRunRecord | undefined {
  if (!runs || runs.length === 0) return undefined;
  for (let i = runs.length - 1; i >= 0; i--) {
    if (runs[i].agentId === agentId) return runs[i];
  }
  return undefined;
}

function isRunFailed(run: AgentRunRecord | undefined): boolean {
  return Boolean(run && (run.status === 'Failed' || run.status === 'Escalated'));
}

function resolveStoppedOrEscalatedIdx(ticket: Ticket): number {
  const transitions = ticket.transitions ?? [];
  for (let i = transitions.length - 1; i >= 0; i--) {
    const tr = transitions[i];
    if (tr.to === ticket.state && tr.from && tr.from !== ticket.state) {
      return STATE_TO_STEP_INDEX[tr.from] ?? 1;
    }
  }

  const runs = ticket.agentRuns ?? [];
  for (let i = runs.length - 1; i >= 0; i--) {
    if (runs[i].status === 'Failed' || runs[i].status === 'Escalated') {
      return AGENT_TO_STEP_INDEX[runs[i].agentId];
    }
  }

  if (ticket.currentAgent && AGENT_TO_STEP_INDEX[ticket.currentAgent] !== undefined) {
    return AGENT_TO_STEP_INDEX[ticket.currentAgent];
  }

  const latestSpec = ticket.requirementSpecs[ticket.requirementSpecs.length - 1];
  const latestImpl = ticket.implementationReports[ticket.implementationReports.length - 1];
  const latestTest = ticket.testReports[ticket.testReports.length - 1];
  const latestReview = ticket.reviewReports[ticket.reviewReports.length - 1];
  const latestMerge = ticket.mergeResults[ticket.mergeResults.length - 1];

  if (latestMerge) return 6;
  if (latestReview) return 5;
  if (latestTest) return 4;
  if (latestImpl) return 2;
  if (latestSpec) return ticket.state === 'ESCALATED' ? 2 : 1;
  return ticket.state === 'STOPPED' ? 0 : 1;
}

export function computeTaskProgress(
  ticket: Ticket,
  ticketApprovals: ApprovalRequest[] = [],
  project?: Project
): TaskProgressSnapshot {
  const latestSpec = ticket.requirementSpecs[ticket.requirementSpecs.length - 1];
  const latestImpl = ticket.implementationReports[ticket.implementationReports.length - 1];
  const latestTest = ticket.testReports[ticket.testReports.length - 1];
  const latestReview = ticket.reviewReports[ticket.reviewReports.length - 1];
  const latestMerge = ticket.mergeResults[ticket.mergeResults.length - 1];

  const latestA1Run = getLatestAgentRun(ticket.agentRuns, 'A1');
  const latestA2Run = getLatestAgentRun(ticket.agentRuns, 'A2');
  const latestA3Run = getLatestAgentRun(ticket.agentRuns, 'A3');
  const latestA4Run = getLatestAgentRun(ticket.agentRuns, 'A4');
  const latestA5Run = getLatestAgentRun(ticket.agentRuns, 'A5');

  const rawTargetBranch = (ticket.targetBranch || '').trim();
  const projectWorkingBranch = (
    project?.integrationConfig?.workingBranch ||
    project?.repositories[0]?.defaultBranch ||
    rawTargetBranch ||
    'develop'
  ).trim();
  const protectedBranch = (project?.integrationConfig?.protectedBranch || 'master').trim();
  const targetBranch = rawTargetBranch || projectWorkingBranch;
  const branchCheck = validateBranchTarget(rawTargetBranch, {
    allowedTargetBranch: project ? projectWorkingBranch : targetBranch,
    protectedBranch,
  });
  const branchAllowed = branchCheck.allowed;
  const protectedLabel =
    protectedBranch.toLowerCase() === 'master'
      ? 'master/main'
      : protectedBranch.toLowerCase() === 'main'
      ? 'main/master'
      : `${protectedBranch}/master/main`;

  const isMerged = ticket.state === 'MERGED_TO_DEVELOP';
  const isStopped = ticket.state === 'STOPPED';
  const isEscalated = ticket.state === 'ESCALATED';
  const isRejected = ticket.state === 'REJECTED';
  const isStalled = ticket.state === 'STALLED';
  const isTerminal = isMerged || isStopped || isRejected || isStalled;

  const pendingApprovals = ticketApprovals.filter((a) => a.status === 'Pending');
  const isWaitingHuman =
    ticket.state === 'NEEDS_INFO' ||
    ticket.state === 'SPEC_APPROVAL' ||
    isEscalated ||
    (ticket.state === 'VERIFIED' && pendingApprovals.length > 0);

  const escalatedFromIdx = isEscalated || isStopped ? resolveStoppedOrEscalatedIdx(ticket) : -1;
  const activeIdx =
    isEscalated || isStopped ? escalatedFromIdx : (STATE_TO_STEP_INDEX[ticket.state] ?? 0);

  // Stage 1: Intake
  const intakePassed = ticket.state !== 'NEW' || Boolean(latestSpec);
  const intakeStage: StageTrackEntry = {
    id: 'intake',
    stepNum: 1,
    title: 'Ticket Intake & Guardrails',
    agent: 'Orchestrator',
    status:
      isStopped && !intakePassed
        ? 'STOPPED'
        : !branchAllowed
        ? 'FAIL'
        : intakePassed
        ? 'PASS'
        : 'RUNNING',
    summary: intakePassed
      ? `Validated ${ticket.key} (${ticket.category}, ${ticket.risk.toUpperCase()} risk) -> target ${targetBranch}`
      : `Queued in NEW state — ready to launch A1 Requirement Analysis`,
    checks: [
      {
        id: 'branch-lock',
        label: `Target Branch Guardrail (${targetBranch || 'working'} only)`,
        status: branchAllowed ? 'PASS' : 'FAIL',
        detail: branchAllowed
          ? `Locked to ${targetBranch}; ${protectedLabel} forbidden`
          : branchCheck.reason || `Invalid branch: ${ticket.targetBranch || 'empty'}`,
      },
      {
        id: 'ai-scope',
        label: 'Autonomous Scope Eligibility',
        status: ticket.aiEligible && !ticket.outOfAutonomousScope ? 'PASS' : 'FAIL',
        detail:
          ticket.aiEligible && !ticket.outOfAutonomousScope
            ? `Eligible (${ticket.category})`
            : 'Human-only / out of autonomous scope',
      },
    ],
  };

  // Stage 2: A1 Requirement Analysis
  const a1RunFailed = isRunFailed(latestA1Run);
  const reachedPastA1 = [
    'READY_FOR_DEV',
    'DEVELOPING',
    'CI',
    'TESTING',
    'TESTS_FAILED',
    'IN_REVIEW',
    'CHANGES_REQUESTED',
    'VERIFIED',
    'MERGING',
  ].includes(ticket.state);

  let a1Status: StageTrackStatus = 'PENDING';
  if (ticket.state === 'NEEDS_INFO' || ticket.state === 'SPEC_APPROVAL') {
    a1Status = 'ACTION';
  } else if (ticket.state === 'REJECTED' || ticket.state === 'STALLED') {
    a1Status = 'FAIL';
  } else if (a1RunFailed && !latestSpec) {
    a1Status = 'FAIL';
  } else if (isEscalated && escalatedFromIdx === 1 && latestSpec?.status !== 'READY') {
    a1Status = 'FAIL';
  } else if (
    isMerged ||
    reachedPastA1 ||
    (latestSpec?.status === 'READY' && !a1RunFailed) ||
    Boolean(latestImpl || latestTest || latestReview || latestMerge)
  ) {
    a1Status = 'PASS';
  } else if (isEscalated && escalatedFromIdx === 1) {
    a1Status = 'FAIL';
  } else if (ticket.state === 'ANALYZING') {
    a1Status = 'RUNNING';
  } else if (isStopped && (latestSpec || escalatedFromIdx === 1)) {
    a1Status = 'STOPPED';
  }

  const a1Checks: CheckItem[] = latestSpec
    ? [
        {
          id: 'spec-clarity',
          label: `Clarity Score (${Math.round(latestSpec.clarity_score * 100)}%)`,
          status: latestSpec.status === 'READY' ? 'PASS' : 'FAIL',
          detail:
            latestSpec.status === 'READY'
              ? `Spec v${latestSpec.version} READY with ${latestSpec.acceptance_criteria.length} AC(s)`
              : `NEEDS_INFO — ${latestSpec.open_questions.length} open question(s) waiting for human`,
        },
        {
          id: 'spec-ac',
          label: 'Structured Acceptance Criteria',
          status: latestSpec.acceptance_criteria.length > 0 ? 'PASS' : 'PENDING',
          detail: `${latestSpec.acceptance_criteria.length} testable Given/When/Then criteria mapped`,
        },
      ]
    : [
        {
          id: a1Status === 'FAIL' ? 'a1-error' : 'spec-pending',
          label: a1Status === 'FAIL' ? 'A1 Analysis Error' : 'RequirementSpec JSON Contract',
          status: a1Status === 'FAIL' ? 'FAIL' : ticket.state === 'ANALYZING' ? 'RUNNING' : 'PENDING',
          detail:
            a1Status === 'FAIL'
              ? latestA1Run?.error || ticket.escalationSummary || 'Agent A1 escalated during analysis'
              : ticket.state === 'ANALYZING'
              ? 'Agent A1 analyzing ticket and CLAUDE.md...'
              : 'Waiting for A1',
        },
      ];

  const a1Stage: StageTrackEntry = {
    id: 'a1',
    stepNum: 2,
    title: 'Requirement Analysis',
    agent: 'Agent A1',
    status: a1Status,
    summary:
      a1Status === 'FAIL' && !latestSpec
        ? latestA1Run?.error || ticket.escalationSummary || 'Agent A1 failed before producing RequirementSpec'
        : latestSpec
        ? `Spec v${latestSpec.version} · Clarity ${Math.round(latestSpec.clarity_score * 100)}% · ${latestSpec.acceptance_criteria.length} ACs`
        : ticket.state === 'ANALYZING'
        ? 'Analyzing requirements, modules & risk...'
        : 'Pending Agent A1',
    checks: a1Checks,
  };

  // Stage 3: A2 Development
  const a2RunFailed = isRunFailed(latestA2Run);
  const reachedPastA2 = [
    'CI',
    'TESTING',
    'TESTS_FAILED',
    'IN_REVIEW',
    'CHANGES_REQUESTED',
    'VERIFIED',
    'MERGING',
  ].includes(ticket.state);

  let a2Status: StageTrackStatus = 'PENDING';
  if (a2RunFailed || (isEscalated && escalatedFromIdx === 2)) {
    a2Status = 'FAIL';
  } else if (ticket.state === 'DEVELOPING') {
    a2Status = 'RUNNING';
  } else if (
    isMerged ||
    reachedPastA2 ||
    (Boolean(latestImpl) && !isStopped && !isEscalated) ||
    Boolean(latestTest || latestReview || latestMerge)
  ) {
    a2Status = 'PASS';
  } else if (isStopped && (latestImpl || escalatedFromIdx === 2)) {
    a2Status = 'STOPPED';
  }

  const a2Checks: CheckItem[] =
    a2Status === 'FAIL' && a2RunFailed
      ? [
          {
            id: 'a2-error',
            label: 'A2 Code Generation & Commit',
            status: 'FAIL',
            detail:
              latestA2Run?.error ||
              latestA2Run?.outputSummary ||
              ticket.escalationSummary ||
              'Agent A2 failed to produce valid code changes',
          },
        ]
      : latestImpl
      ? [
          {
            id: 'a2-fmt',
            label: 'Formatter',
            status: latestImpl.local_test_results.formatter === 'PASS' ? 'PASS' : 'FAIL',
            detail: latestImpl.local_test_results.formatter,
          },
          {
            id: 'a2-lint',
            label: 'Linter',
            status: latestImpl.local_test_results.linter === 'PASS' ? 'PASS' : 'FAIL',
            detail: latestImpl.local_test_results.linter,
          },
          {
            id: 'a2-type',
            label: 'Typecheck',
            status: latestImpl.local_test_results.typecheck === 'PASS' ? 'PASS' : 'FAIL',
            detail: latestImpl.local_test_results.typecheck,
          },
          {
            id: 'a2-unit',
            label: 'Local Unit Tests',
            status: latestImpl.local_test_results.unit_tests === 'PASS' ? 'PASS' : 'FAIL',
            detail: `${latestImpl.local_test_results.passed_count} passed, ${latestImpl.local_test_results.failed_count} failed`,
          },
          {
            id: 'a2-diff',
            label: 'Diff Budget Guard',
            status: latestImpl.diff_budget.within_budget ? 'PASS' : 'FAIL',
            detail: `${latestImpl.files_changed.length} files (+${latestImpl.total_added_lines}/-${latestImpl.total_removed_lines} lines)`,
          },
        ]
      : [
          {
            id: 'a2-pending',
            label: 'Branch & Draft PR Creation',
            status:
              a2Status === 'FAIL'
                ? 'FAIL'
                : ticket.state === 'DEVELOPING'
                ? 'RUNNING'
                : 'PENDING',
            detail:
              a2Status === 'FAIL'
                ? ticket.escalationSummary || 'Agent A2 escalated before committing PR'
                : ticket.state === 'DEVELOPING'
                ? 'Agent A2 implementing code & unit tests...'
                : 'Waiting for A2',
          },
        ];

  const a2Stage: StageTrackEntry = {
    id: 'a2',
    stepNum: 3,
    title: 'Development & Unit Tests',
    agent: 'Agent A2',
    status: a2Status,
    summary:
      a2Status === 'FAIL'
        ? latestA2Run?.error || ticket.escalationSummary || 'Agent A2 failed during development'
        : latestImpl
        ? `Branch ${latestImpl.branch} · PR #${latestImpl.pull_request.number} · ${latestImpl.files_changed.length} files changed`
        : ticket.state === 'DEVELOPING'
        ? 'Writing implementation & opening GitHub PR...'
        : 'Pending Agent A2',
    checks: a2Checks,
  };

  // Stage 4: Automated CI & Security
  const reachedPastCi = [
    'TESTING',
    'TESTS_FAILED',
    'IN_REVIEW',
    'CHANGES_REQUESTED',
    'VERIFIED',
    'MERGING',
  ].includes(ticket.state);

  let ciStatus: StageTrackStatus = 'PENDING';
  if (ticket.ciStatus === 'Failed' || (isEscalated && escalatedFromIdx === 3)) {
    ciStatus = 'FAIL';
  } else if (
    isMerged ||
    ticket.ciStatus === 'Passed' ||
    reachedPastCi ||
    Boolean(latestTest || latestReview || latestMerge)
  ) {
    ciStatus = 'PASS';
  } else if (ticket.state === 'CI' || ticket.ciStatus === 'Running') {
    ciStatus = 'RUNNING';
  } else if (isStopped && escalatedFromIdx >= 3) {
    ciStatus = 'STOPPED';
  }

  const ciStage: StageTrackEntry = {
    id: 'ci',
    stepNum: 4,
    title: 'Automated CI & Security',
    agent: 'CI Pipeline',
    status: ciStatus,
    summary:
      ciStatus === 'PASS'
        ? 'Build, lint, Semgrep SAST, and gitleaks all green'
        : ciStatus === 'FAIL'
        ? 'CI check failed — requires fix in A2'
        : ciStatus === 'RUNNING'
        ? 'Running build, static analysis & secret scanning...'
        : 'Pending CI run',
    checks: [
      {
        id: 'ci-build',
        label: 'Build & Static Checks',
        status: ciStatus === 'PASS' ? 'PASS' : ciStatus === 'FAIL' ? 'FAIL' : ciStatus === 'RUNNING' ? 'RUNNING' : 'PENDING',
        detail: `CI Status: ${ticket.ciStatus || (ciStatus === 'PASS' ? 'Passed' : 'Pending')}`,
      },
      {
        id: 'ci-sec',
        label: 'Semgrep SAST & gitleaks Secret Scan',
        status: ciStatus === 'PASS' ? 'PASS' : ciStatus === 'FAIL' ? 'FAIL' : ciStatus === 'RUNNING' ? 'RUNNING' : 'PENDING',
        detail: ciStatus === 'PASS' ? '0 high-severity vulnerabilities, 0 leaked secrets' : 'Queued for security scan',
      },
    ],
  };

  // Stage 5: A3 Independent Testing
  const a3RunFailed = isRunFailed(latestA3Run);
  const reachedPastA3 = ['IN_REVIEW', 'CHANGES_REQUESTED', 'VERIFIED', 'MERGING'].includes(
    ticket.state
  );

  let a3Status: StageTrackStatus = 'PENDING';
  if (
    ticket.state === 'TESTS_FAILED' ||
    a3RunFailed ||
    (isEscalated && escalatedFromIdx === 4) ||
    latestTest?.verdict === 'FAIL'
  ) {
    a3Status = 'FAIL';
  } else if (ticket.state === 'TESTING') {
    a3Status = 'RUNNING';
  } else if (
    isMerged ||
    latestTest?.verdict === 'PASS' ||
    reachedPastA3 ||
    Boolean(latestReview || latestMerge)
  ) {
    a3Status = 'PASS';
  } else if (isStopped && (latestTest || escalatedFromIdx === 4)) {
    a3Status = 'STOPPED';
  }

  const a3Checks: CheckItem[] = latestTest
    ? [
        ...latestTest.suites.map((suite) => ({
          id: `suite-${suite.name}`,
          label: `${suite.name.toUpperCase()} Test Suite`,
          status: (suite.failed === 0 ? 'PASS' : 'FAIL') as 'PASS' | 'FAIL',
          detail: `${suite.passed} passed, ${suite.failed} failed${suite.skipped ? `, ${suite.skipped} skipped` : ''}`,
        })),
        {
          id: 'a3-coverage',
          label: 'Changed-Line Coverage',
          status: latestTest.changed_line_coverage >= latestTest.coverage_threshold ? 'PASS' : 'FAIL',
          detail: `${Math.round(latestTest.changed_line_coverage * 100)}% (min ${Math.round(latestTest.coverage_threshold * 100)}%)`,
        },
        ...latestTest.traceability.map((tr, i) => ({
          id: `trace-${i}`,
          label: `AC Trace: ${tr.criterion}`,
          status: (tr.passed ? 'PASS' : 'FAIL') as 'PASS' | 'FAIL',
          detail: tr.tests.length > 0 ? tr.tests.join(', ') : tr.passed ? 'Verified' : 'Failed',
        })),
      ]
    : [
        {
          id: a3Status === 'FAIL' ? 'a3-error' : 'a3-pending',
          label: a3Status === 'FAIL' ? 'A3 Testing Failure' : 'Independent Test Execution',
          status: a3Status === 'FAIL' ? 'FAIL' : ticket.state === 'TESTING' ? 'RUNNING' : 'PENDING',
          detail:
            a3Status === 'FAIL'
              ? latestA3Run?.error || ticket.escalationSummary || 'Agent A3 tests failed'
              : ticket.state === 'TESTING'
              ? 'Agent A3 verifying code diff & acceptance criteria...'
              : 'Waiting for A3',
        },
      ];

  const a3Stage: StageTrackEntry = {
    id: 'a3',
    stepNum: 5,
    title: 'Independent Testing',
    agent: 'Agent A3',
    status: a3Status,
    summary:
      a3Status === 'FAIL' && !latestTest
        ? latestA3Run?.error || ticket.escalationSummary || 'Agent A3 failed during testing'
        : latestTest
        ? `Verdict: ${latestTest.verdict} (Iter #${latestTest.iteration}) · Coverage ${Math.round(latestTest.changed_line_coverage * 100)}%${
            latestTest.failures.length > 0 ? ` · ${latestTest.failures.length} failure(s)` : ''
          }`
        : ticket.state === 'TESTING'
        ? 'Executing independent verification...'
        : 'Pending Agent A3',
    checks: a3Checks,
  };

  // Stage 6: A4 Independent Code Review
  const a4RunFailed = isRunFailed(latestA4Run);
  const reachedPastA4 = ['VERIFIED', 'MERGING'].includes(ticket.state);

  let a4Status: StageTrackStatus = 'PENDING';
  if (
    ticket.state === 'CHANGES_REQUESTED' ||
    a4RunFailed ||
    latestReview?.verdict === 'REQUEST_CHANGES'
  ) {
    a4Status = 'FAIL';
  } else if (ticket.state === 'VERIFIED' && pendingApprovals.length > 0) {
    a4Status = 'ACTION';
  } else if (isEscalated && escalatedFromIdx === 5) {
    a4Status = pendingApprovals.length > 0 && !a4RunFailed ? 'ACTION' : 'FAIL';
  } else if (ticket.state === 'IN_REVIEW') {
    a4Status = 'RUNNING';
  } else if (
    isMerged ||
    latestReview?.verdict === 'APPROVE' ||
    reachedPastA4 ||
    Boolean(latestMerge)
  ) {
    a4Status = 'PASS';
  } else if (isStopped && (latestReview || escalatedFromIdx === 5)) {
    a4Status = 'STOPPED';
  }

  const a4Checks: CheckItem[] = latestReview
    ? [
        {
          id: 'a4-verdict',
          label: 'Code Review Verdict',
          status: latestReview.verdict === 'APPROVE' ? 'PASS' : 'FAIL',
          detail: `${latestReview.verdict} (Iteration #${latestReview.iteration})`,
        },
        {
          id: 'a4-scope',
          label: 'Scope & Architecture Compliance',
          status: latestReview.scope_compliant ? 'PASS' : 'FAIL',
          detail: latestReview.sast_summary,
        },
        {
          id: 'a4-findings',
          label: 'Blocking Review Findings',
          status:
            latestReview.findings.filter((f) => f.severity === 'blocking' && !f.resolved).length === 0
              ? 'PASS'
              : 'FAIL',
          detail: `${latestReview.findings.filter((f) => f.severity === 'blocking' && !f.resolved).length} unresolved blocking, ${latestReview.findings.length} total`,
        },
      ]
    : [
        {
          id: a4Status === 'FAIL' ? 'a4-error' : 'a4-pending',
          label: a4Status === 'FAIL' ? 'A4 Review Error' : 'Independent PR Diff & SAST Review',
          status: a4Status === 'FAIL' ? 'FAIL' : ticket.state === 'IN_REVIEW' ? 'RUNNING' : 'PENDING',
          detail:
            a4Status === 'FAIL'
              ? latestA4Run?.error || ticket.escalationSummary || 'Agent A4 review failed'
              : ticket.state === 'IN_REVIEW'
              ? 'Agent A4 reviewing diff & security...'
              : 'Waiting for A4',
        },
      ];

  const a4Stage: StageTrackEntry = {
    id: 'a4',
    stepNum: 6,
    title: 'Independent Code Review',
    agent: 'Agent A4',
    status: a4Status,
    summary:
      a4Status === 'FAIL' && !latestReview
        ? latestA4Run?.error || ticket.escalationSummary || 'Agent A4 failed during review'
        : latestReview
        ? `${latestReview.verdict} · ${latestReview.findings.length} finding(s) · ${
            latestReview.scope_compliant ? 'Scope compliant' : 'Scope violation'
          }`
        : ticket.state === 'IN_REVIEW'
        ? 'Reviewing PR diff, standards, and security...'
        : 'Pending Agent A4',
    checks: a4Checks,
  };

  // Stage 7: A5 Merge Gate (9 Rules)
  const a5RunFailed = isRunFailed(latestA5Run);
  let a5Status: StageTrackStatus = 'PENDING';
  if (isMerged) {
    a5Status = 'PASS';
  } else if (
    latestMerge?.merge_status === 'BLOCKED' ||
    a5RunFailed ||
    (isEscalated && escalatedFromIdx === 6)
  ) {
    a5Status = 'FAIL';
  } else if (ticket.state === 'MERGING') {
    a5Status = 'RUNNING';
  } else if (isStopped && (latestMerge || escalatedFromIdx === 6)) {
    a5Status = 'STOPPED';
  }

  const a5Checks: CheckItem[] = latestMerge
    ? latestMerge.gates_checked.map((g) => ({
        id: `gate-${g.id}`,
        label: g.label,
        status: g.passed ? 'PASS' : 'FAIL',
        detail: g.detail,
      }))
    : [
        {
          id: a5Status === 'FAIL' ? 'a5-error' : 'a5-pending',
          label: a5Status === 'FAIL' ? 'A5 Merge Gate Error' : `9 Deterministic Merge Gates → ${targetBranch}`,
          status: a5Status === 'FAIL' ? 'FAIL' : ticket.state === 'MERGING' ? 'RUNNING' : 'PENDING',
          detail:
            a5Status === 'FAIL'
              ? latestA5Run?.error || ticket.escalationSummary || 'Agent A5 merge blocked'
              : ticket.state === 'MERGING'
              ? 'Verifying all 9 deterministic gates...'
              : `Waiting for A5 Merge Gate (${targetBranch} only)`,
        },
      ];

  const a5PassedCount = latestMerge ? latestMerge.gates_checked.filter((g) => g.passed).length : 0;
  const a5TotalCount = latestMerge ? latestMerge.gates_checked.length : 9;

  const a5Stage: StageTrackEntry = {
    id: 'a5',
    stepNum: 7,
    title: `Merge Gate → ${targetBranch}`,
    agent: 'Agent A5',
    status: a5Status,
    summary:
      a5Status === 'FAIL' && !latestMerge
        ? latestA5Run?.error || ticket.escalationSummary || 'Agent A5 merge blocked'
        : latestMerge
        ? `${latestMerge.merge_status} · ${a5PassedCount}/${a5TotalCount} gates passed${
            latestMerge.block_reason ? ` · ${latestMerge.block_reason}` : ''
          }`
        : ticket.state === 'MERGING'
        ? 'Evaluating all 9 deterministic merge gates...'
        : 'Pending Agent A5',
    checks: a5Checks,
  };

  const stages = [intakeStage, a1Stage, a2Stage, ciStage, a3Stage, a4Stage, a5Stage];

  let passedChecks = 0;
  let failedChecks = 0;
  let pendingChecks = 0;
  for (const st of stages) {
    for (const c of st.checks) {
      if (c.status === 'PASS') passedChecks += 1;
      else if (c.status === 'FAIL') failedChecks += 1;
      else pendingChecks += 1;
    }
  }

  const firstFailedStage = stages.find((s) => s.status === 'FAIL');
  const latestFailedRun = [...(ticket.agentRuns ?? [])]
    .reverse()
    .find((r) => r.status === 'Failed' || r.status === 'Escalated');

  const hasFailure =
    Boolean(firstFailedStage) ||
    failedChecks > 0 ||
    ticket.state === 'TESTS_FAILED' ||
    ticket.state === 'CHANGES_REQUESTED' ||
    ticket.state === 'REJECTED' ||
    isEscalated;

  const failureReason = hasFailure
    ? latestFailedRun?.error ||
      ticket.escalationSummary ||
      firstFailedStage?.summary ||
      (isEscalated ? 'Pipeline escalated — review required' : undefined)
    : undefined;

  const completedStages = stages.filter((s) => s.status === 'PASS').length;
  const percent = isMerged ? 100 : Math.min(95, Math.round((completedStages / stages.length) * 100));
  const currentStepNum = isMerged ? 7 : Math.min(7, activeIdx + 1);
  const currentStageObj = stages[Math.min(stages.length - 1, activeIdx)];

  return {
    currentStepNum,
    totalSteps: stages.length,
    percent,
    currentStageTitle: isMerged ? `Merged to ${targetBranch}` : currentStageObj?.title ?? ticket.state,
    isTerminal,
    isMerged,
    isWaitingHuman,
    hasFailure,
    failedStageId: firstFailedStage?.id,
    failureReason,
    passedChecks,
    failedChecks,
    pendingChecks,
    stages,
  };
}
