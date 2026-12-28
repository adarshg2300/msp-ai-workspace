import { z } from 'zod';

export const AcceptanceCriterionSchema = z.object({
  id: z.string().min(1),
  given: z.string().min(1),
  when: z.string().min(1),
  then: z.string().min(1),
});

export const AffectedFileSchema = z.object({
  path: z.string().min(1),
  module: z.string().min(1),
  reason: z.string().min(1),
});

export const ClarificationQuestionSchema = z.object({
  id: z.string().min(1),
  number: z.number().int().positive(),
  question: z.string().min(1),
  category: z.enum(['goal', 'acceptance_criteria', 'scope', 'edge_cases', 'non_functional', 'test_approach']),
  suggested_options: z.array(z.string()).optional(),
  needs_reference: z.enum(['none', 'doc', 'pdf', 'url', 'schema']).optional(),
  reason: z.string().optional(),
  answer: z.string().optional(),
  answeredAt: z.string().optional(),
  answeredBy: z.string().optional(),
});

export const ClarificationAttachmentSummarySchema = z.object({
  name: z.string().min(1),
  kind: z.enum(['pdf', 'doc', 'url']),
  summary: z.string(),
  url: z.string().optional(),
  char_count: z.number().int().nonnegative().optional(),
});

export const RequirementSpecSchema = z.object({
  ticket: z.string().min(1),
  version: z.number().int().positive(),
  status: z.enum(['READY', 'NEEDS_INFO']),
  clarity_score: z.number().min(0).max(1),
  confidence_breakdown: z
    .object({
      requirement: z.number().min(0).max(1),
      backend_impact: z.number().min(0).max(1),
      file_certainty: z.number().min(0).max(1),
    })
    .optional(),
  ambiguities: z.array(z.string()).optional(),
  change_scope: z.enum(['small_safe', 'backend_contract_change', 'high_risk']).optional(),
  knowledge_cards_used: z.array(z.string()).optional(),
  clarification_attachments: z.array(ClarificationAttachmentSummarySchema).optional(),
  risk: z.enum(['low', 'medium', 'high']),
  risk_reasons: z.array(z.string()).default([]),
  summary: z.string().min(1),
  acceptance_criteria: z.array(AcceptanceCriterionSchema),
  affected: z.array(AffectedFileSchema),
  business_rules_checked: z.array(z.string()).default([]),
  implementation_outline: z.array(z.string()).default([]),
  test_plan: z.array(z.string()),
  out_of_scope: z.array(z.string()).default([]),
  open_questions: z.array(ClarificationQuestionSchema).default([]),
  generated_at: z.string(),
});

export const FileChangeSchema = z.object({
  path: z.string().min(1),
  status: z.enum(['added', 'modified', 'deleted']),
  added_lines: z.number().int().nonnegative(),
  removed_lines: z.number().int().nonnegative(),
  diff_preview: z.string(),
});

export const ImplementationReportSchema = z.object({
  version: z.number().int().positive().default(1),
  ticket: z.string().min(1),
  branch: z.string().regex(/^ai\/.+/, 'Development branches must follow ai/<TICKET>-<slug>'),
  pull_request: z.object({
    number: z.number().int().positive(),
    title: z.string().min(1),
    url: z.string().min(1),
    base_branch: z
      .string()
      .min(1)
      .refine(
        (b) => !['master', 'main'].includes(b.trim().toLowerCase()),
        'Autonomous PRs cannot target master/main'
      ),
    draft: z.boolean(),
    labels: z.array(z.string()),
  }),
  head_sha: z.string().min(7),
  files_changed: z.array(FileChangeSchema),
  total_added_lines: z.number().int().nonnegative(),
  total_removed_lines: z.number().int().nonnegative(),
  commits: z.array(
    z.object({
      sha: z.string().min(7),
      message: z.string().min(1),
      timestamp: z.string(),
    })
  ),
  implementation_summary: z.string().min(1),
  tests_written: z.array(z.string()),
  criteria_to_tests: z.array(
    z.object({
      criterion_id: z.string(),
      test_name: z.string(),
    })
  ),
  local_test_results: z.object({
    formatter: z.enum(['PASS', 'FAIL']),
    linter: z.enum(['PASS', 'FAIL']),
    typecheck: z.enum(['PASS', 'FAIL']),
    unit_tests: z.enum(['PASS', 'FAIL']),
    passed_count: z.number().int().nonnegative(),
    failed_count: z.number().int().nonnegative(),
  }),
  deviations: z.array(z.string()).default([]),
  diff_budget: z.object({
    files_limit: z.number().int().positive(),
    lines_limit: z.number().int().positive(),
    within_budget: z.boolean(),
  }),
  generated_at: z.string(),
});

export const TestSuiteResultSchema = z.object({
  name: z.enum(['unit', 'integration', 'api', 'e2e', 'regression']),
  passed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative().default(0),
  duration_ms: z.number().int().nonnegative().default(0),
});

export const TestFailureSchema = z.object({
  test: z.string().min(1),
  error: z.string().min(1),
  file: z.string().min(1),
  likely_cause: z.string().min(1),
  suggested_fix: z.string().min(1),
  criterion_affected: z.string().optional(),
});

export const TestReportSchema = z.object({
  version: z.number().int().positive().default(1),
  ticket: z.string().min(1),
  head_sha: z.string().min(7),
  iteration: z.number().int().positive(),
  verdict: z.enum(['PASS', 'FAIL']),
  suites: z.array(TestSuiteResultSchema),
  failures: z.array(TestFailureSchema).default([]),
  missing_tests: z.array(z.string()).default([]),
  traceability: z.array(
    z.object({
      criterion: z.string(),
      tests: z.array(z.string()),
      passed: z.boolean(),
    })
  ),
  regression_check: z.string(),
  changed_line_coverage: z.number().min(0).max(1),
  coverage_threshold: z.number().min(0).max(1).default(0.8),
  flaky: z.array(
    z.object({
      test: z.string(),
      initial_error: z.string(),
      isolated_rerun: z.enum(['PASS', 'FAIL']),
      quarantine_ticket: z.string().optional(),
    })
  ).default([]),
  env_startup_attempts: z.number().int().positive().default(1),
  check_run_name: z.string().default('ai/test-verification'),
  generated_at: z.string(),
});

export const ReviewFindingSchema = z.object({
  id: z.string().min(1),
  severity: z.enum(['blocking', 'non-blocking']),
  category: z.enum([
    'standards',
    'architecture',
    'best-practice',
    'security',
    'performance',
    'scope',
    'test-quality',
  ]),
  file: z.string().min(1),
  line: z.number().int().positive(),
  issue: z.string().min(1),
  fix_hint: z.string().default(''),
  resolved: z.boolean().default(false),
});

export const ReviewReportSchema = z.object({
  version: z.number().int().positive().default(1),
  ticket: z.string().min(1),
  head_sha: z.string().min(7),
  iteration: z.number().int().positive(),
  verdict: z.enum(['APPROVE', 'REQUEST_CHANGES']),
  findings: z.array(ReviewFindingSchema).default([]),
  sast_summary: z.string().default('Semgrep & Trivy: 0 high-severity findings'),
  scope_compliant: z.boolean().default(true),
  generated_at: z.string(),
});

export const MergeGateCheckSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  passed: z.boolean(),
  detail: z.string().min(1),
});

export const MergeResultSchema = z.object({
  version: z.number().int().positive().default(1),
  ticket: z.string().min(1),
  head_sha: z.string().min(7),
  merged_sha: z.string().optional(),
  base_branch: z
    .string()
    .min(1)
    .refine(
      (b) => !['master', 'main'].includes(b.trim().toLowerCase()),
      'Autonomous merges cannot target master/main'
    ),
  gates_checked: z.array(MergeGateCheckSchema),
  merge_status: z.enum(['MERGED', 'BLOCKED']),
  ticket_status: z.enum(['Done in develop', 'Blocked', 'Escalated']),
  commit_message: z.string().optional(),
  branch_deleted: z.boolean().default(false),
  block_reason: z.string().optional(),
  generated_at: z.string(),
});

export type AcceptanceCriterion = z.infer<typeof AcceptanceCriterionSchema>;
export type AffectedFile = z.infer<typeof AffectedFileSchema>;
export type ClarificationQuestion = z.infer<typeof ClarificationQuestionSchema>;
export type RequirementSpec = z.infer<typeof RequirementSpecSchema>;
export type FileChange = z.infer<typeof FileChangeSchema>;
export type ImplementationReport = z.infer<typeof ImplementationReportSchema>;
export type TestSuiteResult = z.infer<typeof TestSuiteResultSchema>;
export type TestFailure = z.infer<typeof TestFailureSchema>;
export type TestReport = z.infer<typeof TestReportSchema>;
export type ReviewFinding = z.infer<typeof ReviewFindingSchema>;
export type ReviewReport = z.infer<typeof ReviewReportSchema>;
export type MergeGateCheck = z.infer<typeof MergeGateCheckSchema>;
export type MergeResult = z.infer<typeof MergeResultSchema>;

export type ContractKind =
  | 'RequirementSpec'
  | 'ImplementationReport'
  | 'TestReport'
  | 'ReviewReport'
  | 'MergeResult';

export function validateContract<T>(
  kind: ContractKind,
  payload: unknown
): { valid: true; data: T } | { valid: false; errors: string[] } {
  const schemaMap: Record<ContractKind, z.ZodTypeAny> = {
    RequirementSpec: RequirementSpecSchema,
    ImplementationReport: ImplementationReportSchema,
    TestReport: TestReportSchema,
    ReviewReport: ReviewReportSchema,
    MergeResult: MergeResultSchema,
  };

  const result = schemaMap[kind].safeParse(payload);
  if (result.success) {
    return { valid: true, data: result.data as T };
  }
  return {
    valid: false,
    errors: result.error.issues.map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`),
  };
}
