import type {
  ImplementationReport,
  MergeResult,
  RequirementSpec,
  ReviewReport,
  TestReport,
} from '@/domain/contracts/schemas';
import type { Ticket } from '@/domain/models/types';
import { evaluateMergeGates } from '@/domain/state-machine/workflowMachine';

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 28);
}

export function buildRequirementSpec(
  ticket: Ticket,
  options: {
    version: number;
    needsClarification?: boolean;
    answersProvided?: Record<string, string>;
    highRisk?: boolean;
  }
): RequirementSpec {
  const now = new Date().toISOString();
  const isAndroid = ticket.projectId === 'proj-android';
  const isPayments = ticket.projectId === 'proj-payments';

  const defaultAffected = isAndroid
    ? [
        { path: 'app/src/main/ui/login/LoginScreen.kt', module: 'auth-ui', reason: 'Add Forgot Password entry & OTP modal trigger' },
        { path: 'app/src/main/ui/login/ForgotPasswordViewModel.kt', module: 'auth-ui', reason: 'Manage OTP countdown, retry state, and password update' },
        { path: 'app/src/main/data/auth/AuthRepository.kt', module: 'auth-data', reason: 'Verify OTP token and submit reset request via Retrofit' },
      ]
    : isPayments
    ? [
        { path: 'services/payments/gateway_client.py', module: 'payments', reason: 'Configure bounded timeouts and idempotent retry policy' },
        { path: 'services/payments/schemas.py', module: 'payments', reason: 'Validate payload fields and error response codes' },
        { path: 'tests/payments/test_gateway_timeout.py', module: 'payments', reason: 'Regression and boundary test coverage' },
      ]
    : [
        { path: 'services/tickets/sla.py', module: 'tickets-sla', reason: 'Compute tenant-timezone-aware SLA breach status' },
        { path: 'src/components/TicketRowBadge.tsx', module: 'dashboard-ui', reason: 'Render red SLA breach badge when past deadline' },
        { path: 'tests/test_sla.py', module: 'tickets-sla', reason: 'Verify exact deadline boundary and tenant timezone rules' },
      ];

  const baseCriteria =
    ticket.rawAcceptanceCriteria.length > 0
      ? ticket.rawAcceptanceCriteria.map((text, idx) => ({
          id: `AC${idx + 1}`,
          given: `an authorized user in ${ticket.repositoryName}`,
          when: text,
          then: ticket.expectedBehaviour || 'the system completes the action safely and updates state consistently',
        }))
      : isAndroid
      ? [
          {
            id: 'AC1',
            given: 'a user has requested a password reset with a registered email',
            when: 'the user enters a valid 6-digit OTP within the 5-minute expiry window',
            then: 'the password reset form becomes available and accepts a compliant new password',
          },
          {
            id: 'AC2',
            given: 'a user submits an expired or invalid OTP',
            when: 'AuthRepository verifies the OTP response',
            then: 'password reset is blocked and a clear error state is shown with rate-limited retry',
          },
        ]
      : isPayments
      ? [
          {
            id: 'AC1',
            given: 'a payment authorization call experiences upstream latency above 4.5s',
            when: 'the gateway client retries with the same idempotency key',
            then: 'no duplicate charge is created and the client returns a structured retryable response',
          },
          {
            id: 'AC2',
            given: 'a payment request exceeds max retry attempts',
            when: 'the circuit breaker opens',
            then: 'the API returns HTTP 503 with correlation ID and emits an OpenTelemetry span',
          },
        ]
      : [
          {
            id: 'AC1',
            given: 'a ticket is at or past its tenant-timezone SLA deadline',
            when: 'the ticket dashboard loads',
            then: 'the row displays a red SLA breach badge without leaking other tenant records',
          },
          {
            id: 'AC2',
            given: 'a ticket has more than 15 minutes remaining before SLA deadline',
            when: 'the dashboard renders',
            then: 'no breach alert badge is displayed',
          },
        ];

  if (options.needsClarification) {
    return {
      ticket: ticket.key,
      version: options.version,
      status: 'NEEDS_INFO',
      clarity_score: 0.46,
      risk: options.highRisk ? 'high' : ticket.risk,
      risk_reasons: options.highRisk
        ? ['Touches security/authentication or payment isolation boundaries']
        : ['Missing timezone and exact boundary definitions'],
      summary: `Preliminary analysis for "${ticket.title}". Clarification needed before development can start.`,
      acceptance_criteria: baseCriteria.slice(0, 1),
      affected: defaultAffected,
      business_rules_checked: [
        'docs/business-rules.md: Tenant SLA calculations must respect per-tenant timezone',
        'CLAUDE.md: No direct pushes to develop or master; unit tests required per AC',
      ],
      implementation_outline: [
        'Pending reporter clarification on exact boundary and notification scope.',
      ],
      test_plan: [
        'Unit tests covering each finalized acceptance criterion',
        'Integration test verifying tenant isolation and API contract',
      ],
      out_of_scope: ['Email/SMS notification dispatch', 'Database schema migrations', 'Production deployment'],
      open_questions: [
        {
          id: 'q1',
          number: 1,
          category: 'edge_cases',
          question: 'Should a ticket exactly at the deadline timestamp (now == deadline) be marked as breached (<=) or still within SLA (<)?',
        },
        {
          id: 'q2',
          number: 2,
          category: 'scope',
          question: 'Should SLA breach evaluation use each MSP tenant configured timezone from TenantSettings, or UTC?',
        },
        {
          id: 'q3',
          number: 3,
          category: 'non_functional',
          question: 'Are outbound email notifications required in this ticket, or strictly the in-app dashboard badge?',
        },
      ],
      generated_at: now,
    };
  }

  const answerSummary = options.answersProvided
    ? Object.values(options.answersProvided)
        .filter(Boolean)
        .join(' | ')
    : '';

  return {
    ticket: ticket.key,
    version: options.version,
    status: 'READY',
    clarity_score: options.version > 1 ? 0.96 : 0.92,
    risk: options.highRisk ? 'high' : ticket.risk,
    risk_reasons: options.highRisk
      ? [
          'Modifies authentication / payment or tenant isolation logic (High Risk per Approval Matrix Section 8.2)',
          'Requires Human spec approval, QA sign-off, and Human Code Reviewer sign-off',
        ]
      : ['Scoped change within single module boundary; covered by existing test suite'],
    summary: answerSummary
      ? `${ticket.title} — Clarified with reporter answers: ${answerSummary}`
      : `${ticket.title} — Structured specification verified against CLAUDE.md, module guides, and business-rules.md.`,
    acceptance_criteria: baseCriteria,
    affected: defaultAffected,
    business_rules_checked: [
      'CLAUDE.md (L1): Follows module architecture, strict typing, and zero unrelated refactors',
      'docs/business-rules.md (L4): Tenant isolation & SLA invariants verified',
      'docs/testing-guide.md (L4): At least 1 named unit test per acceptance criterion',
    ],
    implementation_outline: [
      `Create branch ai/${ticket.key}-${slugify(ticket.title)} from latest develop`,
      `Update ${defaultAffected[0].path} and ${defaultAffected[1]?.path ?? 'service layer'} per spec`,
      'Add unit tests mapped 1:1 to acceptance criteria + edge cases',
      'Verify formatter, linter, typecheck, and local unit tests before opening draft PR',
    ],
    test_plan: [
      `Unit: test_ac1_${slugify(ticket.title).replace(/-/g, '_')} + boundary & error paths`,
      'Integration: API & repository contract tests in isolated Testcontainers environment',
      'E2E: Affected user workflow verified via Playwright MCP',
    ],
    out_of_scope: [
      'Database migrations (outside autonomous first-release scope)',
      'Infrastructure / Terraform / CI workflow modifications',
      'Merging or deploying to master branch',
    ],
    open_questions: [],
    generated_at: now,
  };
}

export function buildImplementationReport(
  ticket: Ticket,
  options: {
    iteration: number;
    headSha: string;
    prNumber: number;
    fixSummary?: string;
    isBugFix?: boolean;
  }
): ImplementationReport {
  const now = new Date().toISOString();
  const branch = `ai/${ticket.key}-${slugify(ticket.title)}`;
  const isAndroid = ticket.projectId === 'proj-android';
  const isPayments = ticket.projectId === 'proj-payments';

  const filesChanged = isAndroid
    ? [
        {
          path: 'app/src/main/ui/login/LoginScreen.kt',
          status: 'modified' as const,
          added_lines: 34,
          removed_lines: 6,
          diff_preview: `@@ -84,6 +84,18 @@ fun LoginScreen(viewModel: LoginViewModel) {\n+    TextButton(onClick = { onForgotPasswordClick() }) {\n+        Text("Forgot Password?")\n+    }\n+    if (uiState.showOtpSheet) {\n+        OtpVerificationModal(state = uiState.otpState, onSubmit = viewModel::verifyOtp)\n+    }`,
        },
        {
          path: 'app/src/main/ui/login/ForgotPasswordViewModel.kt',
          status: 'added' as const,
          added_lines: 78,
          removed_lines: 0,
          diff_preview: `@@ -0,0 +1,22 @@\n+class ForgotPasswordViewModel(private val authRepo: AuthRepository) : ViewModel() {\n+    fun verifyOtp(email: String, code: String) = viewModelScope.launch {\n+        val res = authRepo.verifyOtp(email, code)\n+        _state.update { it.copy(canResetPassword = res.verified && !res.expired) }\n+    }\n+}`,
        },
        {
          path: 'app/src/main/data/auth/AuthRepository.kt',
          status: 'modified' as const,
          added_lines: options.iteration > 1 ? 42 : 28,
          removed_lines: 4,
          diff_preview:
            options.iteration > 1
              ? `@@ -112,4 +112,15 @@ class AuthRepository {\n     suspend fun verifyOtp(email: String, otp: String): OtpVerificationResult {\n-        return api.verifyOtp(email, otp)\n+        val response = api.verifyOtp(email, otp)\n+        require(response.verified && response.expiresAt > clock.now()) {\n+            "OTP verification invalid or expired"\n+        }\n+        return response\n     }\n }`
              : `@@ -112,4 +112,11 @@ class AuthRepository {\n     suspend fun verifyOtp(email: String, otp: String): OtpVerificationResult {\n+        return api.verifyOtp(email, otp)\n     }\n }`,
        },
        {
          path: 'app/src/test/data/auth/AuthRepositoryTest.kt',
          status: 'added' as const,
          added_lines: 64,
          removed_lines: 0,
          diff_preview: `@@ -0,0 +1,18 @@\n+@Test fun test_ac1_valid_otp_enables_reset_form() {\n+    val result = repo.verifyOtp("alex@acme.test", "482910")\n+    assertTrue(result.verified)\n+}\n+@Test fun test_ac2_expired_otp_rejected() {\n+    assertFailsWith<IllegalArgumentException> { repo.verifyOtp("alex@acme.test", "000000") }\n+}`,
        },
      ]
    : isPayments
    ? [
        {
          path: 'services/payments/gateway_client.py',
          status: 'modified' as const,
          added_lines: options.iteration > 1 ? 52 : 38,
          removed_lines: 9,
          diff_preview:
            options.iteration > 1
              ? `@@ -41,9 +41,18 @@ async def authorize_payment(req: PaymentRequest, idempotency_key: str):\n-    if elapsed < DEADLINE_SECONDS:\n+    if elapsed <= DEADLINE_SECONDS:\n+        return await _execute_with_retry(req, idempotency_key=idempotency_key, max_attempts=3)\n+    raise GatewayTimeoutError(correlation_id=req.correlation_id)`
              : `@@ -41,9 +41,14 @@ async def authorize_payment(req: PaymentRequest, idempotency_key: str):\n+    if elapsed < DEADLINE_SECONDS:\n+        return await _execute_with_retry(req, idempotency_key=idempotency_key, max_attempts=3)`,
        },
        {
          path: 'tests/payments/test_gateway_timeout.py',
          status: 'added' as const,
          added_lines: 71,
          removed_lines: 0,
          diff_preview: `@@ -0,0 +1,16 @@\n+def test_ac1_timeout_retry_preserves_idempotency():\n+    resp = authorize_payment(sample_req, idempotency_key="idem-1031")\n+    assert resp.charge_count == 1\n+def test_ac2_circuit_breaker_returns_503():\n+    assert resp.status_code == 503`,
        },
      ]
    : [
        {
          path: 'services/tickets/sla.py',
          status: 'modified' as const,
          added_lines: options.iteration > 1 ? 46 : 31,
          removed_lines: 5,
          diff_preview:
            options.iteration > 1
              ? `@@ -42,5 +42,14 @@ def is_sla_breached(ticket: TicketRecord, tenant: TenantConfig) -> bool:\n-    return datetime.now() > ticket.sla_deadline\n+    now_local = to_tenant_tz(utc_now(), tenant.timezone)\n+    deadline_local = to_tenant_tz(ticket.sla_deadline, tenant.timezone)\n+    return now_local >= deadline_local`
              : `@@ -42,5 +42,10 @@ def is_sla_breached(ticket: TicketRecord, tenant: TenantConfig) -> bool:\n+    return datetime.now() > ticket.sla_deadline`,
        },
        {
          path: 'src/components/TicketRowBadge.tsx',
          status: 'modified' as const,
          added_lines: 29,
          removed_lines: 3,
          diff_preview: `@@ -18,3 +18,12 @@ export function TicketRowBadge({ breached }: { breached: boolean }) {\n+  if (!breached) return null;\n+  return <span className="badge-danger">SLA Breached</span>;\n }`,
        },
        {
          path: 'tests/test_sla.py',
          status: 'added' as const,
          added_lines: 58,
          removed_lines: 0,
          diff_preview: `@@ -0,0 +1,14 @@\n+def test_ac1_breach_badge_shown():\n+    assert is_sla_breached(past_deadline_ticket, tenant_ist) is True\n+def test_ac1_breach_at_exact_deadline():\n+    assert is_sla_breached(exact_deadline_ticket, tenant_ist) is True`,
        },
      ];

  const totalAdded = filesChanged.reduce((acc, f) => acc + f.added_lines, 0);
  const totalRemoved = filesChanged.reduce((acc, f) => acc + f.removed_lines, 0);

  const commits = [
    {
      sha: options.headSha,
      message:
        options.iteration === 1
          ? `feat(${ticket.relevantModules[0] || 'core'}): ${ticket.title.toLowerCase()} [${ticket.key}]`
          : `fix(${ticket.relevantModules[0] || 'core'}): ${options.fixSummary || 'address verification feedback'} [${ticket.key}]`,
      timestamp: now,
    },
  ];

  const criteria = ticket.requirementSpecs[ticket.requirementSpecs.length - 1]?.acceptance_criteria ?? [];

  return {
    version: options.iteration,
    ticket: ticket.key,
    branch,
    pull_request: {
      number: options.prNumber,
      title: `[${ticket.key}] ${ticket.title}`,
      url: `https://github.demo.local/${ticket.repositoryName}/pull/${options.prNumber}`,
      base_branch: ticket.targetBranch || 'develop',
      draft: true,
      labels: ['ai-generated', `target:${ticket.targetBranch || 'develop'}`, `risk:${ticket.risk}`],
    },
    head_sha: options.headSha,
    files_changed: filesChanged,
    total_added_lines: totalAdded,
    total_removed_lines: totalRemoved,
    commits,
    implementation_summary:
      options.iteration === 1
        ? `Implemented "${ticket.title}" on NEW branch ${branch} targeting ${ticket.targetBranch || 'develop'} with unit tests mapped to all acceptance criteria.`
        : `Iteration ${options.iteration}: ${options.fixSummary || 'Applied targeted fix from verification feedback'} and pushed new commit ${options.headSha}.`,
    tests_written: isAndroid
      ? ['test_ac1_valid_otp_enables_reset_form', 'test_ac2_expired_otp_rejected']
      : isPayments
      ? ['test_ac1_timeout_retry_preserves_idempotency', 'test_ac2_circuit_breaker_returns_503']
      : ['test_ac1_breach_badge_shown', 'test_ac1_breach_at_exact_deadline'],
    criteria_to_tests: criteria.map((ac, i) => ({
      criterion_id: ac.id,
      test_name:
        i === 0
          ? isAndroid
            ? 'test_ac1_valid_otp_enables_reset_form'
            : isPayments
            ? 'test_ac1_timeout_retry_preserves_idempotency'
            : 'test_ac1_breach_badge_shown'
          : isAndroid
          ? 'test_ac2_expired_otp_rejected'
          : isPayments
          ? 'test_ac2_circuit_breaker_returns_503'
          : 'test_ac1_breach_at_exact_deadline',
    })),
    local_test_results: {
      formatter: 'PASS',
      linter: 'PASS',
      typecheck: 'PASS',
      unit_tests: 'PASS',
      passed_count: 18,
      failed_count: 0,
    },
    deviations: [],
    diff_budget: {
      files_limit: 25,
      lines_limit: 800,
      within_budget: filesChanged.length <= 25 && totalAdded + totalRemoved <= 800,
    },
    generated_at: now,
  };
}

export function buildTestReport(
  ticket: Ticket,
  options: {
    headSha: string;
    iteration: number;
    verdict: 'PASS' | 'FAIL';
    flaky?: boolean;
    failureDetail?: {
      test: string;
      error: string;
      file: string;
      likely_cause: string;
      suggested_fix: string;
      criterion_affected?: string;
    };
  }
): TestReport {
  const now = new Date().toISOString();
  const criteria = ticket.requirementSpecs[ticket.requirementSpecs.length - 1]?.acceptance_criteria ?? [
    { id: 'AC1', given: '', when: '', then: '' },
  ];

  const unitFailed = options.verdict === 'FAIL' ? 1 : 0;

  return {
    version: options.iteration,
    ticket: ticket.key,
    head_sha: options.headSha,
    iteration: options.iteration,
    verdict: options.verdict,
    suites: [
      { name: 'unit', passed: 412, failed: unitFailed, skipped: 0, duration_ms: 14200 },
      { name: 'integration', passed: 38, failed: 0, skipped: 0, duration_ms: 21400 },
      { name: 'api', passed: 24, failed: 0, skipped: 0, duration_ms: 8900 },
      { name: 'e2e', passed: 6, failed: 0, skipped: 0, duration_ms: 18500 },
    ],
    failures:
      options.verdict === 'FAIL'
        ? [
            options.failureDetail ?? {
              test: 'tests/payments/test_gateway_timeout.py::test_ac1_exact_deadline_boundary',
              error: 'AssertionError: expected breached/timeout=True at exact boundary (4500ms)',
              file: 'services/payments/gateway_client.py:44',
              likely_cause: 'Boundary comparison uses strict < instead of <= at deadline threshold.',
              suggested_fix: 'Update boundary check to <= DEADLINE_SECONDS and re-run local unit tests.',
              criterion_affected: 'AC1',
            },
          ]
        : [],
    missing_tests: [],
    traceability: criteria.map((ac) => ({
      criterion: ac.id,
      tests: [`test_${ac.id.toLowerCase()}_verified`],
      passed: options.verdict === 'PASS' || ac.id !== 'AC1',
    })),
    regression_check:
      ticket.category === 'Bug fix'
        ? options.verdict === 'PASS'
          ? 'Verified: regression test failed on base develop commit and passed on PR head SHA'
          : 'Failed: regression assertion did not pass on boundary input'
        : 'n/a (feature ticket)',
    changed_line_coverage: options.verdict === 'PASS' ? 0.91 : 0.86,
    coverage_threshold: 0.8,
    flaky: options.flaky
      ? [
          {
            test: 'e2e/subscription-badge.spec.ts::shows_expiry_tooltip_on_hover',
            initial_error: 'TimeoutError: tooltip animation took 210ms > 150ms assertion window',
            isolated_rerun: 'PASS',
            quarantine_ticket: 'MSP-1099',
          },
        ]
      : [],
    env_startup_attempts: 1,
    check_run_name: 'ai/test-verification',
    generated_at: now,
  };
}

export function buildReviewReport(
  ticket: Ticket,
  options: {
    headSha: string;
    iteration: number;
    verdict: 'APPROVE' | 'REQUEST_CHANGES';
    blockingIssue?: {
      file: string;
      line: number;
      category: 'security' | 'architecture' | 'best-practice' | 'standards';
      issue: string;
      fix_hint: string;
    };
  }
): ReviewReport {
  const now = new Date().toISOString();

  if (options.verdict === 'REQUEST_CHANGES') {
    const blocking = options.blockingIssue ?? {
      file: 'app/src/main/data/auth/AuthRepository.kt',
      line: 114,
      category: 'security' as const,
      issue: 'OTP verification response is not validated for verified flag and expiry before allowing password reset.',
      fix_hint: 'Validate response.verified && response.expiresAt > clock.now() and throw IllegalArgumentException on failure.',
    };

    return {
      version: options.iteration,
      ticket: ticket.key,
      head_sha: options.headSha,
      iteration: options.iteration,
      verdict: 'REQUEST_CHANGES',
      findings: [
        {
          id: `f-${options.iteration}-1`,
          severity: 'blocking',
          category: blocking.category,
          file: blocking.file,
          line: blocking.line,
          issue: blocking.issue,
          fix_hint: blocking.fix_hint,
          resolved: false,
        },
        {
          id: `f-${options.iteration}-2`,
          severity: 'non-blocking',
          category: 'standards',
          file: blocking.file,
          line: Math.max(1, blocking.line - 12),
          issue: 'Helper method name does not follow verb_noun project convention in CLAUDE.md.',
          fix_hint: 'Rename helper to match verb_noun convention when convenient.',
          resolved: false,
        },
      ],
      sast_summary: 'Semgrep: 1 medium warning correlated with finding f-1; Trivy & gitleaks: clean.',
      scope_compliant: true,
      generated_at: now,
    };
  }

  return {
    version: options.iteration,
    ticket: ticket.key,
    head_sha: options.headSha,
    iteration: options.iteration,
    verdict: 'APPROVE',
    findings:
      options.iteration > 1
        ? [
            {
              id: `f-${options.iteration}-resolved`,
              severity: 'non-blocking',
              category: 'standards',
              file: ticket.implementationReports[ticket.implementationReports.length - 1]?.files_changed[0]?.path || 'src/index.ts',
              line: 12,
              issue: 'Previous blocking finding verified resolved on current commit SHA.',
              fix_hint: 'No further action needed.',
              resolved: true,
            },
          ]
        : [],
    sast_summary: 'Semgrep SAST, Trivy dependency scan, and gitleaks secret scan: 0 blocking issues.',
    scope_compliant: true,
    generated_at: now,
  };
}

export function buildMergeResult(
  ticket: Ticket,
  options: {
    currentHeadSha: string;
    latestTestReport?: TestReport;
    latestReviewReport?: ReviewReport;
    highRiskApprovalsComplete: boolean;
    ciChecksGreen?: boolean;
    branchUpToDate?: boolean;
    hasMergeConflicts?: boolean;
  }
): MergeResult {
  const now = new Date().toISOString();
  const effectiveTarget = ticket.targetBranch || 'develop';
  const evaluation = evaluateMergeGates({
    targetBranch: effectiveTarget,
    expectedTargetBranch: effectiveTarget,
    ticketOpen: ticket.state !== 'STOPPED' && ticket.state !== 'REJECTED',
    prClosedOrMerged: ticket.pullRequestStatus === 'Closed' || ticket.pullRequestStatus === 'Merged',
    currentHeadSha: options.currentHeadSha,
    latestTestReport: options.latestTestReport,
    latestReviewReport: options.latestReviewReport,
    ciChecksGreen: options.ciChecksGreen ?? true,
    branchUpToDate: options.branchUpToDate ?? true,
    hasMergeConflicts: options.hasMergeConflicts ?? false,
    risk: ticket.risk,
    highRiskApprovalsComplete: options.highRiskApprovalsComplete,
  });

  if (!evaluation.allPassed) {
    return {
      version: ticket.mergeResults.length + 1,
      ticket: ticket.key,
      head_sha: options.currentHeadSha,
      base_branch: effectiveTarget,
      gates_checked: evaluation.checks,
      merge_status: 'BLOCKED',
      ticket_status: 'Blocked',
      branch_deleted: false,
      block_reason: evaluation.blockReason,
      generated_at: now,
    };
  }

  return {
    version: ticket.mergeResults.length + 1,
    ticket: ticket.key,
    head_sha: options.currentHeadSha,
    merged_sha: `sq${options.currentHeadSha.slice(0, 5)}`,
    base_branch: effectiveTarget,
    gates_checked: evaluation.checks,
    merge_status: 'MERGED',
    ticket_status: 'Done in develop',
    commit_message: `feat(${ticket.relevantModules[0] || 'core'}): ${ticket.title} [${ticket.key}]`,
    branch_deleted: true,
    generated_at: now,
  };
}
