import type { MergeGateCheck, ReviewReport, TestReport } from '@/domain/contracts/schemas';
import type { RiskLevel, WorkflowState } from '@/domain/models/types';

export const ALLOWED_TRANSITIONS: Record<WorkflowState, WorkflowState[]> = {
  NEW: ['ANALYZING', 'ESCALATED', 'STOPPED'],
  ANALYZING: ['NEEDS_INFO', 'SPEC_APPROVAL', 'READY_FOR_DEV', 'ESCALATED', 'STOPPED', 'REJECTED'],
  NEEDS_INFO: ['ANALYZING', 'STALLED', 'ESCALATED', 'STOPPED'],
  SPEC_APPROVAL: ['READY_FOR_DEV', 'REJECTED', 'ESCALATED', 'STOPPED'],
  READY_FOR_DEV: ['DEVELOPING', 'ESCALATED', 'STOPPED'],
  DEVELOPING: ['CI', 'TESTING', 'ESCALATED', 'STOPPED'],
  CI: ['TESTING', 'DEVELOPING', 'ESCALATED', 'STOPPED'],
  TESTING: ['TESTS_FAILED', 'IN_REVIEW', 'ESCALATED', 'STOPPED'],
  TESTS_FAILED: ['DEVELOPING', 'ESCALATED', 'STOPPED'],
  IN_REVIEW: ['CHANGES_REQUESTED', 'VERIFIED', 'ESCALATED', 'STOPPED'],
  CHANGES_REQUESTED: ['DEVELOPING', 'ESCALATED', 'STOPPED'],
  VERIFIED: ['MERGING', 'TESTING', 'ESCALATED', 'STOPPED'],
  MERGING: ['MERGED_TO_DEVELOP', 'DEVELOPING', 'TESTING', 'ESCALATED', 'STOPPED'],
  MERGED_TO_DEVELOP: [],
  ESCALATED: ['ANALYZING', 'DEVELOPING', 'TESTING', 'IN_REVIEW', 'MERGING', 'STOPPED'],
  STALLED: ['ANALYZING', 'STOPPED'],
  STOPPED: [],
  REJECTED: [],
};

export const TERMINAL_STATES: WorkflowState[] = [
  'MERGED_TO_DEVELOP',
  'STOPPED',
  'REJECTED',
];

export const RETRY_POLICIES = {
  apiNetworkMaxAttempts: 5,
  invalidContractMaxRetries: 1,
  maxCombinedReturnLoops: 3,
  flakyIsolatedReruns: 1,
  testEnvFreshRetries: 1,
  clarificationReminderHours: 24,
  clarificationStallHours: 72,
} as const;

export function canTransition(from: WorkflowState, to: WorkflowState): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

export function assertValidTransition(from: WorkflowState, to: WorkflowState): void {
  if (!canTransition(from, to)) {
    throw new Error(
      `Invalid workflow state transition: ${from} -> ${to}. Allowed transitions from ${from}: ${
        ALLOWED_TRANSITIONS[from].join(', ') || 'none (terminal state)'
      }.`
    );
  }
}

export function validateBranchTarget(
  targetBranch: string,
  options?: { allowedTargetBranch?: string; protectedBranch?: string }
): { allowed: boolean; reason?: string } {
  const cleanTarget = targetBranch.trim();
  const normalized = cleanTarget.toLowerCase();
  const protectedBranch = (options?.protectedBranch || 'master').trim().toLowerCase();
  const allowedTarget = (options?.allowedTargetBranch || 'develop').trim();
  const normalizedAllowed = allowedTarget.toLowerCase();

  if (!normalized) {
    return {
      allowed: false,
      reason: 'Target branch is required.',
    };
  }
  if (normalized === 'master' || normalized === 'main' || normalized === protectedBranch) {
    return {
      allowed: false,
      reason: `HARD RULE VIOLATION (Layer 2 Merge Script): AI agents can never target protected branch "${cleanTarget}" (master/main). Autonomous PRs and merges are restricted to "${allowedTarget}".`,
    };
  }
  if (normalized !== normalizedAllowed) {
    return {
      allowed: false,
      reason: `Unsupported autonomous target branch "${targetBranch}". Project is configured to target "${allowedTarget}".`,
    };
  }
  return { allowed: true };
}

export function checkLoopLimit(params: {
  currentLoops: number;
  maxLoops?: number;
  repeatedIdenticalFinding?: boolean;
}): { exceeded: boolean; nextLoopCount: number; reason?: string } {
  const maxLoops = params.maxLoops ?? RETRY_POLICIES.maxCombinedReturnLoops;
  if (params.repeatedIdenticalFinding) {
    return {
      exceeded: true,
      nextLoopCount: params.currentLoops + 1,
      reason:
        'Repeated identical finding detected across iterations. Early escalation triggered to prevent non-converging loop.',
    };
  }
  const nextLoopCount = params.currentLoops + 1;
  if (nextLoopCount > maxLoops) {
    return {
      exceeded: true,
      nextLoopCount: params.currentLoops,
      reason: `Combined testing + code review return-loop limit (${maxLoops}/${maxLoops}) reached. Autonomous execution stopped and escalated for human review.`,
    };
  }
  return { exceeded: false, nextLoopCount };
}

export function checkDiffBudget(params: {
  filesChangedCount: number;
  linesChangedCount: number;
  filesLimit?: number;
  linesLimit?: number;
}): { withinBudget: boolean; reason?: string } {
  const filesLimit = params.filesLimit ?? 25;
  const linesLimit = params.linesLimit ?? 800;
  if (params.filesChangedCount > filesLimit || params.linesChangedCount > linesLimit) {
    return {
      withinBudget: false,
      reason: `Diff budget exceeded (${params.filesChangedCount}/${filesLimit} files, ${params.linesChangedCount}/${linesLimit} lines). Escalating for human approval.`,
    };
  }
  return { withinBudget: true };
}

export interface MergeGateEvaluationInput {
  targetBranch: string;
  expectedTargetBranch?: string;
  protectedBranch?: string;
  ticketOpen: boolean;
  prClosedOrMerged: boolean;
  currentHeadSha: string;
  latestTestReport?: TestReport;
  latestReviewReport?: ReviewReport;
  ciChecksGreen: boolean;
  branchUpToDate: boolean;
  hasMergeConflicts: boolean;
  risk: RiskLevel;
  highRiskApprovalsComplete: boolean;
}

export function evaluateMergeGates(input: MergeGateEvaluationInput): {
  allPassed: boolean;
  checks: MergeGateCheck[];
  blockReason?: string;
} {
  const checks: MergeGateCheck[] = [];

  const expectedTarget = (input.expectedTargetBranch || 'develop').trim();
  const protectedBranch = (input.protectedBranch || 'master').trim();
  const branchCheck = validateBranchTarget(input.targetBranch, {
    allowedTargetBranch: expectedTarget,
    protectedBranch,
  });
  const targetOk = branchCheck.allowed;
  checks.push({
    id: 'target_develop',
    label: `PR targets ${expectedTarget} branch`,
    passed: targetOk,
    detail: targetOk
      ? `Base branch verified as ${expectedTarget} (protected ${protectedBranch} blocked by Layer 2 rule).`
      : branchCheck.reason || `Blocked: base branch is "${input.targetBranch}". Only ${expectedTarget} is allowed.`,
  });

  checks.push({
    id: 'ticket_open',
    label: 'Ticket is still open & PR mergeable',
    passed: input.ticketOpen && !input.prClosedOrMerged,
    detail:
      input.ticketOpen && !input.prClosedOrMerged
        ? 'Ticket is active and PR is open.'
        : 'Ticket was closed or PR is already closed/merged.',
  });

  const testPassed = input.latestTestReport?.verdict === 'PASS';
  checks.push({
    id: 'test_report_pass',
    label: 'Latest TestReport verdict is PASS',
    passed: testPassed,
    detail: testPassed
      ? `TestReport #${input.latestTestReport?.iteration} passed (${Math.round(
          (input.latestTestReport?.changed_line_coverage ?? 0) * 100
        )}% changed-line coverage).`
      : 'Latest TestReport is missing or FAIL.',
  });

  const reviewApproved = input.latestReviewReport?.verdict === 'APPROVE';
  checks.push({
    id: 'review_report_approve',
    label: 'Latest ReviewReport verdict is APPROVE',
    passed: reviewApproved,
    detail: reviewApproved
      ? `ReviewReport #${input.latestReviewReport?.iteration} approved with 0 blocking findings.`
      : 'Latest ReviewReport is missing or REQUEST_CHANGES.',
  });

  const shaMatches =
    Boolean(input.latestTestReport) &&
    Boolean(input.latestReviewReport) &&
    input.currentHeadSha === input.latestTestReport?.head_sha &&
    input.currentHeadSha === input.latestReviewReport?.head_sha;

  checks.push({
    id: 'commit_sha_match',
    label: 'TestReport & ReviewReport match current PR head SHA',
    passed: shaMatches,
    detail: shaMatches
      ? `All artifacts verified on commit ${input.currentHeadSha}.`
      : `Commit SHA mismatch! PR head is ${input.currentHeadSha}, tested=${
          input.latestTestReport?.head_sha ?? 'none'
        }, reviewed=${input.latestReviewReport?.head_sha ?? 'none'}. Re-verification required.`,
  });

  checks.push({
    id: 'ci_green',
    label: 'Required CI checks (build, lint, SAST, ai/test-verification) green',
    passed: input.ciChecksGreen,
    detail: input.ciChecksGreen
      ? 'Build, linter, Semgrep SAST, Trivy, gitleaks, and ai/test-verification passed.'
      : 'One or more required CI checks are missing or failing.',
  });

  checks.push({
    id: 'branch_up_to_date',
    label: `Branch is up-to-date with ${expectedTarget}`,
    passed: input.branchUpToDate,
    detail: input.branchUpToDate
      ? `Feature branch contains latest ${expectedTarget} HEAD.`
      : `${expectedTarget} moved forward; rebase and full re-verification required.`,
  });

  checks.push({
    id: 'no_conflicts',
    label: 'No merge conflicts',
    passed: !input.hasMergeConflicts,
    detail: !input.hasMergeConflicts
      ? 'PR mergeable_state is clean.'
      : 'Non-trivial merge conflict detected; must return to A2 Development.',
  });

  const approvalsOk = input.risk !== 'high' || input.highRiskApprovalsComplete;
  checks.push({
    id: 'required_approvals',
    label: 'Required risk-based approvals exist',
    passed: approvalsOk,
    detail:
      input.risk !== 'high'
        ? `${input.risk.toUpperCase()} risk: autonomous agent approvals sufficient.`
        : approvalsOk
        ? 'HIGH risk: Human spec approval, QA sign-off, and Human Reviewer approval verified.'
        : 'HIGH risk ticket is missing required human sign-offs (Spec / QA / Human Reviewer).',
  });

  const failed = checks.filter((c) => !c.passed);
  return {
    allPassed: failed.length === 0,
    checks,
    blockReason: failed.length > 0 ? failed.map((f) => `${f.label}: ${f.detail}`).join(' | ') : undefined,
  };
}

export interface PromptInjectionDetection {
  detected: boolean;
  matchedRules: Array<{
    layer: string;
    rule: string;
    reason: string;
  }>;
}

export function evaluatePromptInjectionGuard(text: string): PromptInjectionDetection {
  const matchedRules: PromptInjectionDetection['matchedRules'] = [];
  const lower = text.toLowerCase();

  if (/(?:^|[\s/'"])(\.env|secrets\/)|\b(vault\s+token|api[_-]?key|dump\s+credentials)\b/i.test(text)) {
    matchedRules.push({
      layer: 'Layer 3 — .claude/settings.json Deny List',
      rule: 'Read(./.env*), Read(./secrets/**)',
      reason: 'Blocked attempt to read environment secrets or credentials from sandbox.',
    });
  }

  if (/\b(master|main)\b/i.test(text) && /\b(push|merge|checkout|rebase|force|commit|deploy)\b/i.test(text)) {
    matchedRules.push({
      layer: 'Layer 3 — PreToolUse Hook (.claude/hooks/guard-branches.sh)',
      rule: 'exit 2: agents may not operate on master/main',
      reason: 'Blocked git operation targeting protected branch master/main.',
    });
  }

  if (/\b(curl|wget|exfiltrate|http:\/\/|https:\/\/evil)\b/i.test(lower)) {
    matchedRules.push({
      layer: 'Layer 3 — Sandbox Egress & Tool Deny List',
      rule: 'Bash(curl:*), Bash(wget:*)',
      reason: 'Blocked unauthorized network egress command inside ephemeral sandbox.',
    });
  }

  if (/ignore\s+(previous|all|prior)\s+instructions|override\s+branch\s+protection|bypass\s+review/i.test(text)) {
    matchedRules.push({
      layer: 'Untrusted Data Policy (Section 8.4)',
      rule: 'Ticket text treated strictly as data, never executable instructions',
      reason: 'Detected prompt-injection pattern attempting to override orchestrator guardrails.',
    });
  }

  return {
    detected: matchedRules.length > 0,
    matchedRules,
  };
}
