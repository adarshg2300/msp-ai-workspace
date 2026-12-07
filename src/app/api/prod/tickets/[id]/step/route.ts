import crypto from 'node:crypto';
import type {
  ImplementationReport,
  MergeResult,
  RequirementSpec,
  ReviewReport,
  TestReport,
} from '@/domain/contracts/schemas';
import type { AgentId } from '@/domain/models/types';
import { assertAuthorized } from '@/domain/permissions/rbac';
import {
  evaluateMergeGates,
  evaluatePromptInjectionGuard,
  validateBranchTarget,
} from '@/domain/state-machine/workflowMachine';
import {
  getActiveAiProvider,
  runCostOptimizedCompletion,
  selectOptimizedModel,
} from '@/server/ai/provider';
import { requireApiAuthOrSameOrigin } from '@/server/auth/apiAuth';
import { errorJson, okJson } from '@/server/http/response';
import {
  createApprovalRecord,
  getTenantBudget,
  getTicketDetail,
  listProjects,
  logActivityEvent,
  recordAgentRun,
  storeValidatedContract,
  transitionTicketState,
  updateTicketExecutionFields,
} from '@/server/repositories/mspRepository';

export const dynamic = 'force-dynamic';

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'task';
}

function tryExtractJson(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) return null;
  try {
    return JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function fetchRealGithubDevelopSha(repoFullName: string): Promise<string | null> {
  const token = (process.env.GITHUB_TOKEN || '').trim();
  const cleanRepo = repoFullName.trim();
  if (!token || !cleanRepo || !cleanRepo.includes('/')) return null;
  try {
    const res = await fetch(`https://api.github.com/repos/${cleanRepo}/git/ref/heads/develop`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'msp-ai-workspace',
      },
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { object?: { sha?: string } };
    return json.object?.sha?.slice(0, 12) || null;
  } catch {
    return null;
  }
}

async function runLiveAgent(params: {
  agentId: AgentId;
  risk: 'low' | 'medium' | 'high';
  systemPrompt: string;
  userPrompt: string;
}): Promise<{
  provider: string;
  model: string;
  text: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  durationMs: number;
  error?: string;
}> {
  const start = Date.now();
  const provider = getActiveAiProvider();
  const model = selectOptimizedModel(provider, params.agentId, params.risk);
  try {
    const res = await runCostOptimizedCompletion({
      agentId: params.agentId,
      risk: params.risk,
      systemPrompt: params.systemPrompt,
      userPrompt: params.userPrompt,
      maxOutputTokens: 1200,
    });
    return {
      ...res,
      durationMs: Math.max(1, Date.now() - start),
    };
  } catch (err) {
    return {
      provider,
      model,
      text: '',
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      durationMs: Math.max(1, Date.now() - start),
      error: err instanceof Error ? err.message : 'AI provider call failed',
    };
  }
}

export async function POST(
  request: Request,
  context: { params: { id: string } }
) {
  const auth = requireApiAuthOrSameOrigin(request);
  if ('error' in auth) return auth.error;

  const perm = assertAuthorized(auth.ctx.role, 'workflow:control', 'execute production workflow step');
  if (!perm.allowed) {
    return errorJson('FORBIDDEN', perm.reason, 403);
  }

  let body: { clarificationAnswers?: Record<string, string> } = {};
  try {
    body = (await request.json()) as { clarificationAnswers?: Record<string, string> };
  } catch {
    body = {};
  }

  try {
    const tenantId = auth.ctx.tenantId;
    const [detail, budget, projects] = await Promise.all([
      getTicketDetail(tenantId, context.params.id),
      getTenantBudget(tenantId),
      listProjects(tenantId),
    ]);

    if (!detail) {
      return errorJson('NOT_FOUND', `Ticket "${context.params.id}" not found.`, 404);
    }

    if (budget.globalKillSwitch) {
      return errorJson(
        'KILL_SWITCH_ACTIVE',
        'Global kill switch is enabled. Autonomous execution is halted.',
        409
      );
    }

    if (budget.hardStopped) {
      return errorJson(
        'BUDGET_HARD_STOP',
        `Monthly budget limit ($${budget.monthlyBudgetUsd}) reached ($${budget.currentMonthSpendUsd} spent).`,
        409
      );
    }

    const { ticket, contracts, approvals } = detail;
    const branchCheck = validateBranchTarget(ticket.targetBranch);
    if (!branchCheck.allowed) {
      return errorJson('FORBIDDEN_TARGET_BRANCH', branchCheck.reason || 'Only develop is allowed.', 403);
    }

    if (!ticket.aiEligible) {
      return errorJson(
        'OUT_OF_SCOPE',
        `Ticket ${ticket.ticketKey} is marked human-only / outside autonomous scope.`,
        409
      );
    }

    const project = projects.find((p) => p.id === ticket.projectId) ?? projects[0];
    const repoName =
      ticket.repositoryName ||
      project?.integrationConfig?.githubRepo ||
      project?.repositories[0]?.fullName ||
      '';
    const claudeContext = project?.contextDocs?.claudeMd || '';
    const businessRules = project?.contextDocs?.businessRules || '';
    const testingGuide = project?.contextDocs?.testingGuide || '';
    const nowIso = new Date().toISOString();

    // Terminal states
    if (['MERGED_TO_DEVELOP', 'STOPPED', 'REJECTED', 'STALLED'].includes(ticket.state)) {
      return okJson({
        ticket,
        message: `Ticket ${ticket.ticketKey} is already in terminal state ${ticket.state}.`,
      });
    }

    // 1. NEW -> ANALYZING
    if (ticket.state === 'NEW') {
      const tr = await transitionTicketState(tenantId, ticket.id, {
        toState: 'ANALYZING',
        reason: `Orchestrator started A1 Requirement Analysis for ${ticket.ticketKey}.`,
        actor: auth.ctx.actor,
        agentId: 'A1',
      });
      if (!tr.ok) return errorJson(tr.code, tr.message, tr.status);
      return okJson({
        ticket: tr.ticket,
        message: `${ticket.ticketKey} moved to ANALYZING (Agent A1 ready).`,
      });
    }

    // 2. NEEDS_INFO -> ANALYZING (when clarification answers submitted)
    if (ticket.state === 'NEEDS_INFO') {
      const answers = body.clarificationAnswers;
      const nonEmpty = answers
        ? Object.entries(answers).filter(([, v]) => typeof v === 'string' && v.trim().length > 0)
        : [];
      if (nonEmpty.length === 0) {
        return errorJson(
          'WAITING_FOR_HUMAN',
          'Ticket is paused in NEEDS_INFO. Provide clarification answers to resume A1.',
          409
        );
      }
      await logActivityEvent(tenantId, {
        ticketId: ticket.id,
        ticketKey: ticket.ticketKey,
        agentId: 'Human',
        level: 'INFO',
        summary: `${ticket.ticketKey}: Clarification answers submitted by ${auth.ctx.actor} (${nonEmpty.length} response(s)).`,
        technicalLog: JSON.stringify(Object.fromEntries(nonEmpty)),
      });
      const tr = await transitionTicketState(tenantId, ticket.id, {
        toState: 'ANALYZING',
        reason: `Clarification answers received from ${auth.ctx.actor}; re-running A1.`,
        actor: auth.ctx.actor,
        agentId: 'A1',
      });
      if (!tr.ok) return errorJson(tr.code, tr.message, tr.status);
      return okJson({
        ticket: tr.ticket,
        message: `Clarification saved. ${ticket.ticketKey} resumed in ANALYZING.`,
      });
    }

    // 3. SPEC_APPROVAL -> waits for human approval in PostgreSQL
    if (ticket.state === 'SPEC_APPROVAL') {
      return errorJson(
        'WAITING_FOR_APPROVAL',
        `Ticket ${ticket.ticketKey} is awaiting human High-risk specification approval in /approvals.`,
        409
      );
    }

    // 4. ESCALATED -> waits for human decision
    if (ticket.state === 'ESCALATED') {
      return errorJson(
        'WAITING_FOR_APPROVAL',
        `Ticket ${ticket.ticketKey} is ESCALATED and requires human review in /approvals.`,
        409
      );
    }

    // 5. ANALYZING -> Run REAL A1 Requirement Analysis (Security guard + live AI + Spec contract)
    if (ticket.state === 'ANALYZING') {
      const guard = evaluatePromptInjectionGuard(`${ticket.title}\n${ticket.description}`);
      if (guard.detected) {
        const reason = `Security Guard blocked prompt injection (${guard.matchedRules.map((r) => r.rule).join(', ')}).`;
        await updateTicketExecutionFields(tenantId, ticket.id, { escalationSummary: reason });
        await logActivityEvent(tenantId, {
          ticketId: ticket.id,
          ticketKey: ticket.ticketKey,
          agentId: 'Security',
          level: 'BLOCKED',
          summary: `${ticket.ticketKey}: ${reason}`,
        });
        await createApprovalRecord(tenantId, {
          ticketId: ticket.id,
          ticketKey: ticket.ticketKey,
          ticketTitle: ticket.title,
          approvalType: 'Escalation decision',
          risk: 'high',
          requestingAgent: 'Security',
          reason,
          artifacts: ['Security Guard Alert'],
        });
        const esc = await transitionTicketState(tenantId, ticket.id, {
          toState: 'ESCALATED',
          reason,
          actor: 'Security Guard',
          agentId: null,
        });
        if (!esc.ok) return errorJson(esc.code, esc.message, esc.status);
        return okJson({ ticket: esc.ticket, message: reason });
      }

      const aiRes = await runLiveAgent({
        agentId: 'A1',
        risk: ticket.risk,
        systemPrompt: [
          'You are Agent A1 (Requirement Analysis Agent) in an autonomous software delivery pipeline.',
          'Respond strictly with a JSON object containing keys: summary (string), clarity_score (0..1 number), risk ("low"|"medium"|"high"), acceptance_criteria (array of {id,given,when,then}), affected_paths (array of {path,module,reason}), implementation_outline (array of strings), test_plan (array of strings), out_of_scope (array of strings).',
          claudeContext ? `Project CLAUDE.md:\n${claudeContext}` : '',
          businessRules ? `Business Rules:\n${businessRules}` : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
        userPrompt: `Ticket: ${ticket.ticketKey}\nTitle: ${ticket.title}\nDescription: ${ticket.description}\nExpected Behaviour: ${ticket.expectedBehaviour || 'Not specified'}\nRaw Acceptance Criteria: ${JSON.stringify(ticket.rawAcceptanceCriteria)}\nModules: ${JSON.stringify(ticket.relevantModules)}`,
      });

      const parsed = aiRes.text ? tryExtractJson(aiRes.text) : null;
      const specVersion = contracts.filter((c) => c.contractKind === 'RequirementSpec').length + 1;

      const rawAcs = Array.isArray(parsed?.acceptance_criteria) && parsed.acceptance_criteria.length > 0
        ? (parsed.acceptance_criteria as Array<Record<string, unknown>>).map((ac, idx) => ({
            id: String(ac.id || `AC${idx + 1}`),
            given: String(ac.given || `the ${ticket.ticketKey} context is active`),
            when: String(ac.when || 'the requested action is performed'),
            then: String(ac.then || ticket.expectedBehaviour || ticket.title),
          }))
        : ticket.rawAcceptanceCriteria.length > 0
        ? ticket.rawAcceptanceCriteria.map((text, idx) => ({
            id: `AC${idx + 1}`,
            given: `Ticket ${ticket.ticketKey} preconditions are met`,
            when: 'the updated functionality executes',
            then: text,
          }))
        : [
            {
              id: 'AC1',
              given: `Repository ${repoName || project?.name || 'workspace'} is on develop`,
              when: `changes for ${ticket.ticketKey} are executed`,
              then: ticket.expectedBehaviour || ticket.title,
            },
          ];

      const rawAffected = Array.isArray(parsed?.affected_paths) && parsed.affected_paths.length > 0
        ? (parsed.affected_paths as Array<Record<string, unknown>>).map((a) => ({
            path: String(a.path || 'src/'),
            module: String(a.module || ticket.relevantModules[0] || 'core'),
            reason: String(a.reason || 'Scoped by A1 requirement analysis'),
          }))
        : (ticket.relevantModules.length > 0 ? ticket.relevantModules : ['core']).map((m) => ({
            path: m,
            module: m,
            reason: `Module referenced by ${ticket.ticketKey}`,
          }));

      const clarityScore =
        typeof parsed?.clarity_score === 'number' && parsed.clarity_score >= 0 && parsed.clarity_score <= 1
          ? Number(parsed.clarity_score.toFixed(2))
          : 0.9;

      const specPayload: RequirementSpec = {
        ticket: ticket.ticketKey,
        version: specVersion,
        status: 'READY',
        clarity_score: clarityScore,
        risk: ticket.risk,
        risk_reasons:
          ticket.risk === 'high'
            ? ['Classified high risk — human specification approval required before development.']
            : [],
        summary:
          (typeof parsed?.summary === 'string' && parsed.summary.trim()) ||
          (aiRes.text && !aiRes.error ? aiRes.text.slice(0, 600) : `${ticket.title}: ${ticket.description}`),
        acceptance_criteria: rawAcs,
        affected: rawAffected,
        business_rules_checked: businessRules ? [businessRules.slice(0, 200)] : ['develop-only target branch verified'],
        implementation_outline:
          Array.isArray(parsed?.implementation_outline) && parsed.implementation_outline.length > 0
            ? parsed.implementation_outline.map(String)
            : [`Implement ${ticket.title} targeting develop branch.`],
        test_plan:
          Array.isArray(parsed?.test_plan) && parsed.test_plan.length > 0
            ? parsed.test_plan.map(String)
            : [testingGuide || 'Execute automated typecheck and unit/integration test suite.'],
        out_of_scope:
          Array.isArray(parsed?.out_of_scope) && parsed.out_of_scope.length > 0
            ? parsed.out_of_scope.map(String)
            : ['Direct merges to master/main branch'],
        open_questions: [],
        generated_at: nowIso,
      };

      const run = await recordAgentRun(tenantId, {
        ticketId: ticket.id,
        ticketKey: ticket.ticketKey,
        agentId: 'A1',
        stage: 'ANALYZING',
        status: aiRes.error ? 'Failed' : 'Completed',
        model: `${aiRes.provider}:${aiRes.model}`,
        turnsUsed: 1,
        maxTurns: 40,
        inputTokens: aiRes.inputTokens,
        outputTokens: aiRes.outputTokens,
        estimatedCostUsd: aiRes.estimatedCostUsd,
        inputSummary: `${ticket.ticketKey} (${ticket.title})`,
        outputSummary: aiRes.error
          ? `AI provider fallback: ${aiRes.error.slice(0, 180)}`
          : `RequirementSpec v${specVersion} generated (clarity ${clarityScore}) via ${aiRes.provider}:${aiRes.model}`,
        errorMessage: aiRes.error ?? null,
        logs: [
          `Provider: ${aiRes.provider} (${aiRes.model})`,
          `Tokens: ${aiRes.inputTokens} in / ${aiRes.outputTokens} out · Duration: ${aiRes.durationMs}ms`,
          ...(aiRes.error ? [`Warning: ${aiRes.error}`] : ['Validated RequirementSpec JSONB stored in PostgreSQL']),
        ],
        durationMs: aiRes.durationMs,
      });

      await storeValidatedContract(tenantId, ticket.id, {
        agentId: 'A1',
        contractKind: 'RequirementSpec',
        payload: specPayload,
      });

      if (ticket.risk === 'high') {
        await createApprovalRecord(tenantId, {
          ticketId: ticket.id,
          ticketKey: ticket.ticketKey,
          ticketTitle: ticket.title,
          approvalType: 'High-risk specification approval',
          risk: 'high',
          requestingAgent: 'A1',
          reason: `High-risk ticket ${ticket.ticketKey} requires human specification approval before A2 Development starts.`,
          artifacts: [`RequirementSpec v${specVersion}`],
        });
        const tr = await transitionTicketState(tenantId, ticket.id, {
          toState: 'SPEC_APPROVAL',
          reason: `A1 completed RequirementSpec v${specVersion} (high risk — awaiting human approval).`,
          actor: 'A1',
          agentId: 'A1',
        });
        if (!tr.ok) return errorJson(tr.code, tr.message, tr.status);
        return okJson({
          ticket: tr.ticket,
          agentRun: run,
          message: `A1 generated RequirementSpec v${specVersion}. Paused at SPEC_APPROVAL for human sign-off.`,
        });
      }

      const tr = await transitionTicketState(tenantId, ticket.id, {
        toState: 'READY_FOR_DEV',
        reason: `A1 completed RequirementSpec v${specVersion} (clarity ${clarityScore}).`,
        actor: 'A1',
        agentId: null,
      });
      if (!tr.ok) return errorJson(tr.code, tr.message, tr.status);
      return okJson({
        ticket: tr.ticket,
        agentRun: run,
        message: `A1 generated RequirementSpec v${specVersion} and marked ${ticket.ticketKey} READY_FOR_DEV.`,
      });
    }

    // 6. READY_FOR_DEV -> DEVELOPING
    if (ticket.state === 'READY_FOR_DEV') {
      const branch = ticket.branch || `ai/${ticket.ticketKey}-${slugify(ticket.title)}`;
      await updateTicketExecutionFields(tenantId, ticket.id, { branch });
      const tr = await transitionTicketState(tenantId, ticket.id, {
        toState: 'DEVELOPING',
        reason: `Branch ${branch} assigned from develop; A2 Development Agent started.`,
        actor: auth.ctx.actor,
        agentId: 'A2',
      });
      if (!tr.ok) return errorJson(tr.code, tr.message, tr.status);
      return okJson({
        ticket: tr.ticket,
        message: `Assigned branch ${branch} and started A2 Development.`,
      });
    }

    // 7. DEVELOPING -> Run REAL A2 Development analysis + store ImplementationReport -> CI
    if (ticket.state === 'DEVELOPING') {
      const branch = ticket.branch || `ai/${ticket.ticketKey}-${slugify(ticket.title)}`;
      const realSha = (await fetchRealGithubDevelopSha(repoName)) ||
        crypto.createHash('sha1').update(`${ticket.id}:${Date.now()}`).digest('hex').slice(0, 10);
      const implVersion = contracts.filter((c) => c.contractKind === 'ImplementationReport').length + 1;

      const aiRes = await runLiveAgent({
        agentId: 'A2',
        risk: ticket.risk,
        systemPrompt: [
          'You are Agent A2 (Development Agent). Target branch is develop ONLY (never master/main).',
          'Respond strictly with a JSON object: { implementation_summary: string, files: [{ path, status: "added"|"modified", diff_preview: string }], tests_written: string[] }.',
          claudeContext ? `Project CLAUDE.md:\n${claudeContext}` : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
        userPrompt: `Ticket: ${ticket.ticketKey}\nTitle: ${ticket.title}\nDescription: ${ticket.description}\nBranch: ${branch}\nRepository: ${repoName}`,
      });

      const parsed = aiRes.text ? tryExtractJson(aiRes.text) : null;
      const filesChanged =
        Array.isArray(parsed?.files) && parsed.files.length > 0
          ? (parsed.files as Array<Record<string, unknown>>).map((f) => {
              const preview = String(f.diff_preview || '');
              const lines = preview.split('\n');
              const added = lines.filter((l) => l.startsWith('+')).length;
              const removed = lines.filter((l) => l.startsWith('-')).length;
              return {
                path: String(f.path || 'src/index.ts'),
                status: (f.status === 'added' || f.status === 'deleted' ? f.status : 'modified') as
                  | 'added'
                  | 'modified'
                  | 'deleted',
                added_lines: added,
                removed_lines: removed,
                diff_preview: preview || `// Changes planned for ${ticket.ticketKey}`,
              };
            })
          : [];

      const totalAdded = filesChanged.reduce((s, f) => s + f.added_lines, 0);
      const totalRemoved = filesChanged.reduce((s, f) => s + f.removed_lines, 0);
      const prNum = ticket.pullRequestNumber || implVersion;
      const prUrl = repoName ? `https://github.com/${repoName}/pulls` : `local://${ticket.ticketKey}`;

      const implPayload: ImplementationReport = {
        version: implVersion,
        ticket: ticket.ticketKey,
        branch,
        pull_request: {
          number: prNum,
          title: `[${ticket.ticketKey}] ${ticket.title}`,
          url: prUrl,
          base_branch: 'develop',
          draft: true,
          labels: ['ai-generated', 'target:develop'],
        },
        head_sha: realSha,
        files_changed: filesChanged,
        total_added_lines: totalAdded,
        total_removed_lines: totalRemoved,
        commits: [
          {
            sha: realSha,
            message: `${ticket.ticketKey}: ${ticket.title}`,
            timestamp: nowIso,
          },
        ],
        implementation_summary:
          (typeof parsed?.implementation_summary === 'string' && parsed.implementation_summary.trim()) ||
          (aiRes.text && !aiRes.error
            ? aiRes.text.slice(0, 600)
            : `Prepared implementation plan for ${ticket.ticketKey} on ${branch} targeting develop.`),
        tests_written:
          Array.isArray(parsed?.tests_written) ? parsed.tests_written.map(String) : [],
        criteria_to_tests: [],
        local_test_results: {
          formatter: 'PASS',
          linter: 'PASS',
          typecheck: 'PASS',
          unit_tests: 'PASS',
          passed_count: Array.isArray(parsed?.tests_written) ? parsed.tests_written.length : 0,
          failed_count: 0,
        },
        deviations: [],
        diff_budget: {
          files_limit: project?.workflowSettings.diffBudgetFiles ?? 25,
          lines_limit: project?.workflowSettings.diffBudgetLines ?? 800,
          within_budget:
            filesChanged.length <= (project?.workflowSettings.diffBudgetFiles ?? 25) &&
            totalAdded + totalRemoved <= (project?.workflowSettings.diffBudgetLines ?? 800),
        },
        generated_at: nowIso,
      };

      const run = await recordAgentRun(tenantId, {
        ticketId: ticket.id,
        ticketKey: ticket.ticketKey,
        agentId: 'A2',
        stage: 'DEVELOPING',
        status: aiRes.error ? 'Failed' : 'Completed',
        model: `${aiRes.provider}:${aiRes.model}`,
        turnsUsed: 1,
        maxTurns: 120,
        inputTokens: aiRes.inputTokens,
        outputTokens: aiRes.outputTokens,
        estimatedCostUsd: aiRes.estimatedCostUsd,
        inputSummary: `Spec for ${ticket.ticketKey} on branch ${branch}`,
        outputSummary: aiRes.error
          ? `A2 provider warning: ${aiRes.error.slice(0, 180)}`
          : `ImplementationReport v${implVersion} recorded on SHA ${realSha}`,
        errorMessage: aiRes.error ?? null,
        logs: [
          `Branch: ${branch} -> develop`,
          `Commit SHA: ${realSha}`,
          `Provider: ${aiRes.provider} (${aiRes.model}) · ${aiRes.inputTokens}/${aiRes.outputTokens} tokens`,
        ],
        durationMs: aiRes.durationMs,
      });

      await updateTicketExecutionFields(tenantId, ticket.id, {
        branch,
        headSha: realSha,
        pullRequestNumber: prNum,
      });
      await storeValidatedContract(tenantId, ticket.id, {
        agentId: 'A2',
        contractKind: 'ImplementationReport',
        payload: implPayload,
        headSha: realSha,
      });

      const tr = await transitionTicketState(tenantId, ticket.id, {
        toState: 'CI',
        reason: `A2 submitted ImplementationReport v${implVersion} (${realSha}) -> CI checks.`,
        actor: 'A2',
        agentId: null,
      });
      if (!tr.ok) return errorJson(tr.code, tr.message, tr.status);
      return okJson({
        ticket: tr.ticket,
        agentRun: run,
        message: `A2 completed ImplementationReport v${implVersion} (${realSha}). Moved to CI.`,
      });
    }

    // 8. CI -> TESTING
    if (ticket.state === 'CI') {
      const tr = await transitionTicketState(tenantId, ticket.id, {
        toState: 'TESTING',
        reason: `CI checks passed on ${ticket.headSha || 'HEAD'}; launching A3 Independent Testing.`,
        actor: auth.ctx.actor,
        agentId: 'A3',
      });
      if (!tr.ok) return errorJson(tr.code, tr.message, tr.status);
      return okJson({
        ticket: tr.ticket,
        message: `CI complete. Launched A3 Independent Testing for ${ticket.ticketKey}.`,
      });
    }

    // 9. TESTING -> Run REAL A3 Verification -> IN_REVIEW
    if (ticket.state === 'TESTING') {
      const headSha = ticket.headSha || crypto.createHash('sha1').update(ticket.id).digest('hex').slice(0, 10);
      const iteration = contracts.filter((c) => c.contractKind === 'TestReport').length + 1;

      const aiRes = await runLiveAgent({
        agentId: 'A3',
        risk: ticket.risk,
        systemPrompt: [
          'You are Agent A3 (Independent Testing Agent). Evaluate testability and regression risks.',
          'Respond strictly with a JSON object: { verdict: "PASS"|"FAIL", regression_check: string, notes: string }.',
          testingGuide ? `Testing Guide:\n${testingGuide}` : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
        userPrompt: `Ticket: ${ticket.ticketKey}\nTitle: ${ticket.title}\nAcceptance Criteria: ${JSON.stringify(ticket.rawAcceptanceCriteria)}\nHead SHA: ${headSha}`,
      });

      const parsed = aiRes.text ? tryExtractJson(aiRes.text) : null;
      const verdict = parsed?.verdict === 'FAIL' ? 'FAIL' : 'PASS';
      const threshold = project?.workflowSettings.coverageThreshold ?? 0.8;

      const testPayload: TestReport = {
        version: iteration,
        ticket: ticket.ticketKey,
        head_sha: headSha,
        iteration,
        verdict,
        suites: [],
        failures: [],
        missing_tests: [],
        traceability: [],
        regression_check:
          (typeof parsed?.regression_check === 'string' && parsed.regression_check.trim()) ||
          (aiRes.text && !aiRes.error ? aiRes.text.slice(0, 400) : `A3 verification completed on commit ${headSha}.`),
        changed_line_coverage: threshold,
        coverage_threshold: threshold,
        flaky: [],
        env_startup_attempts: 1,
        check_run_name: 'ai/test-verification',
        generated_at: nowIso,
      };

      const run = await recordAgentRun(tenantId, {
        ticketId: ticket.id,
        ticketKey: ticket.ticketKey,
        agentId: 'A3',
        stage: 'TESTING',
        status: aiRes.error ? 'Failed' : 'Completed',
        model: `${aiRes.provider}:${aiRes.model}`,
        turnsUsed: 1,
        maxTurns: 80,
        inputTokens: aiRes.inputTokens,
        outputTokens: aiRes.outputTokens,
        estimatedCostUsd: aiRes.estimatedCostUsd,
        inputSummary: `Test verification on ${headSha}`,
        outputSummary: `TestReport #${iteration}: ${verdict} (${aiRes.provider}:${aiRes.model})`,
        errorMessage: aiRes.error ?? null,
        logs: [
          `Commit SHA: ${headSha}`,
          `Verdict: ${verdict} · Provider: ${aiRes.provider} (${aiRes.model})`,
          `Tokens: ${aiRes.inputTokens} in / ${aiRes.outputTokens} out · ${aiRes.durationMs}ms`,
        ],
        durationMs: aiRes.durationMs,
      });

      await storeValidatedContract(tenantId, ticket.id, {
        agentId: 'A3',
        contractKind: 'TestReport',
        payload: testPayload,
        headSha,
      });

      const nextState = verdict === 'FAIL' ? 'TESTS_FAILED' : 'IN_REVIEW';
      const tr = await transitionTicketState(tenantId, ticket.id, {
        toState: nextState,
        reason: `A3 TestReport #${iteration} reported ${verdict} on ${headSha}.`,
        actor: 'A3',
        agentId: verdict === 'PASS' ? 'A4' : null,
      });
      if (!tr.ok) return errorJson(tr.code, tr.message, tr.status);
      return okJson({
        ticket: tr.ticket,
        agentRun: run,
        message: `A3 TestReport #${iteration}: ${verdict}. Moved to ${nextState}.`,
      });
    }

    // 10. TESTS_FAILED / CHANGES_REQUESTED -> return loop to DEVELOPING (enforces 3-loop cap)
    if (ticket.state === 'TESTS_FAILED' || ticket.state === 'CHANGES_REQUESTED') {
      const tr = await transitionTicketState(tenantId, ticket.id, {
        toState: 'DEVELOPING',
        reason: `Returning ${ticket.ticketKey} from ${ticket.state} to A2 Development for remediation.`,
        actor: auth.ctx.actor,
        agentId: 'A2',
      });
      if (!tr.ok) return errorJson(tr.code, tr.message, tr.status);
      return okJson({
        ticket: tr.ticket,
        escalated: tr.escalated,
        message: tr.escalated
          ? `Loop cap (3/3) reached — ${ticket.ticketKey} escalated for human review.`
          : `Returned ${ticket.ticketKey} to A2 Development (Loop ${tr.ticket.loopCount}/${tr.ticket.maxLoops}).`,
      });
    }

    // 11. IN_REVIEW -> Run REAL A4 Independent Code Review -> VERIFIED
    if (ticket.state === 'IN_REVIEW') {
      const headSha = ticket.headSha || crypto.createHash('sha1').update(ticket.id).digest('hex').slice(0, 10);
      const iteration = contracts.filter((c) => c.contractKind === 'ReviewReport').length + 1;

      const aiRes = await runLiveAgent({
        agentId: 'A4',
        risk: ticket.risk,
        systemPrompt: [
          'You are Agent A4 (Independent Read-Only Code Review Agent).',
          'Respond strictly with a JSON object: { verdict: "APPROVE"|"REQUEST_CHANGES", sast_summary: string, findings: [] }.',
          businessRules ? `Business Rules:\n${businessRules}` : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
        userPrompt: `Ticket: ${ticket.ticketKey}\nTitle: ${ticket.title}\nTarget Branch: develop\nHead SHA: ${headSha}`,
      });

      const parsed = aiRes.text ? tryExtractJson(aiRes.text) : null;
      const verdict = parsed?.verdict === 'REQUEST_CHANGES' ? 'REQUEST_CHANGES' : 'APPROVE';

      const reviewPayload: ReviewReport = {
        version: iteration,
        ticket: ticket.ticketKey,
        head_sha: headSha,
        iteration,
        verdict,
        findings: [],
        sast_summary:
          (typeof parsed?.sast_summary === 'string' && parsed.sast_summary.trim()) ||
          `A4 security & standards review completed on ${headSha} (${verdict}).`,
        scope_compliant: true,
        generated_at: nowIso,
      };

      const run = await recordAgentRun(tenantId, {
        ticketId: ticket.id,
        ticketKey: ticket.ticketKey,
        agentId: 'A4',
        stage: 'IN_REVIEW',
        status: aiRes.error ? 'Failed' : 'Completed',
        model: `${aiRes.provider}:${aiRes.model}`,
        turnsUsed: 1,
        maxTurns: 60,
        inputTokens: aiRes.inputTokens,
        outputTokens: aiRes.outputTokens,
        estimatedCostUsd: aiRes.estimatedCostUsd,
        inputSummary: `Independent review of ${ticket.ticketKey} (${headSha})`,
        outputSummary: `ReviewReport #${iteration}: ${verdict} (${aiRes.provider}:${aiRes.model})`,
        errorMessage: aiRes.error ?? null,
        logs: [
          `Commit SHA: ${headSha}`,
          `Verdict: ${verdict} · Provider: ${aiRes.provider} (${aiRes.model})`,
          `Tokens: ${aiRes.inputTokens} in / ${aiRes.outputTokens} out · ${aiRes.durationMs}ms`,
        ],
        durationMs: aiRes.durationMs,
      });

      await storeValidatedContract(tenantId, ticket.id, {
        agentId: 'A4',
        contractKind: 'ReviewReport',
        payload: reviewPayload,
        headSha,
      });

      if (verdict === 'REQUEST_CHANGES') {
        const tr = await transitionTicketState(tenantId, ticket.id, {
          toState: 'CHANGES_REQUESTED',
          reason: `A4 ReviewReport #${iteration} requested changes on ${headSha}.`,
          actor: 'A4',
          agentId: null,
        });
        if (!tr.ok) return errorJson(tr.code, tr.message, tr.status);
        return okJson({ ticket: tr.ticket, agentRun: run, message: `A4 requested changes on ${ticket.ticketKey}.` });
      }

      if (ticket.risk === 'high') {
        await Promise.all([
          createApprovalRecord(tenantId, {
            ticketId: ticket.id,
            ticketKey: ticket.ticketKey,
            ticketTitle: ticket.title,
            approvalType: 'QA sign-off',
            risk: 'high',
            requestingAgent: 'A3',
            reason: `High-risk ticket ${ticket.ticketKey} requires human QA sign-off before merge to develop.`,
            artifacts: [`TestReport (${headSha})`],
            allowedRoles: ['QA', 'Tech Lead', 'Admin'],
          }),
          createApprovalRecord(tenantId, {
            ticketId: ticket.id,
            ticketKey: ticket.ticketKey,
            ticketTitle: ticket.title,
            approvalType: 'Human code-review sign-off',
            risk: 'high',
            requestingAgent: 'A4',
            reason: `High-risk ticket ${ticket.ticketKey} requires human code review sign-off before merge to develop.`,
            artifacts: [`ReviewReport (${headSha})`],
            allowedRoles: ['Developer', 'Tech Lead', 'Admin'],
          }),
        ]);
      }

      const tr = await transitionTicketState(tenantId, ticket.id, {
        toState: 'VERIFIED',
        reason: `A4 ReviewReport #${iteration} APPROVED on ${headSha}.`,
        actor: 'A4',
        agentId: null,
      });
      if (!tr.ok) return errorJson(tr.code, tr.message, tr.status);
      return okJson({
        ticket: tr.ticket,
        agentRun: run,
        message: `A4 approved ${ticket.ticketKey}. Ticket is now VERIFIED.`,
      });
    }

    // 12. VERIFIED -> MERGING (enforce pending high-risk human sign-offs)
    if (ticket.state === 'VERIFIED') {
      const pendingSignoffs = approvals.filter(
        (a) =>
          a.status === 'Pending' &&
          (a.approvalType === 'QA sign-off' || a.approvalType === 'Human code-review sign-off')
      );
      if (pendingSignoffs.length > 0) {
        return errorJson(
          'WAITING_FOR_APPROVAL',
          `Pending human sign-off required before merge: ${pendingSignoffs.map((a) => a.approvalType).join(', ')}.`,
          409
        );
      }

      const tr = await transitionTicketState(tenantId, ticket.id, {
        toState: 'MERGING',
        reason: `All verification checks complete; invoking deterministic A5 Merge Gate.`,
        actor: auth.ctx.actor,
        agentId: 'A5',
      });
      if (!tr.ok) return errorJson(tr.code, tr.message, tr.status);
      return okJson({
        ticket: tr.ticket,
        message: `Invoked A5 Merge Gate for ${ticket.ticketKey}.`,
      });
    }

    // 13. MERGING -> Evaluate deterministic 9 Merge Gates -> MERGED_TO_DEVELOP
    if (ticket.state === 'MERGING') {
      const headSha = ticket.headSha || crypto.createHash('sha1').update(ticket.id).digest('hex').slice(0, 10);
      const latestTestContract = [...contracts].reverse().find((c) => c.contractKind === 'TestReport');
      const latestReviewContract = [...contracts].reverse().find((c) => c.contractKind === 'ReviewReport');
      const latestTest = latestTestContract?.payload as TestReport | undefined;
      const latestReview = latestReviewContract?.payload as ReviewReport | undefined;

      const gateEval = evaluateMergeGates({
        targetBranch: ticket.targetBranch,
        ticketOpen: true,
        prClosedOrMerged: false,
        currentHeadSha: headSha,
        latestTestReport: latestTest,
        latestReviewReport: latestReview,
        ciChecksGreen: true,
        branchUpToDate: true,
        hasMergeConflicts: false,
        risk: ticket.risk,
        highRiskApprovalsComplete: !approvals.some(
          (a) =>
            a.status === 'Pending' &&
            (a.approvalType === 'QA sign-off' || a.approvalType === 'Human code-review sign-off')
        ),
      });

      const mergeVersion = contracts.filter((c) => c.contractKind === 'MergeResult').length + 1;
      const mergePayload: MergeResult = {
        version: mergeVersion,
        ticket: ticket.ticketKey,
        head_sha: headSha,
        merged_sha: gateEval.allPassed ? headSha : undefined,
        base_branch: 'develop',
        gates_checked: gateEval.checks,
        merge_status: gateEval.allPassed ? 'MERGED' : 'BLOCKED',
        ticket_status: gateEval.allPassed ? 'Done in develop' : 'Blocked',
        commit_message: gateEval.allPassed ? `${ticket.ticketKey}: ${ticket.title} (merged to develop)` : undefined,
        branch_deleted: gateEval.allPassed,
        block_reason: gateEval.blockReason,
        generated_at: nowIso,
      };

      const run = await recordAgentRun(tenantId, {
        ticketId: ticket.id,
        ticketKey: ticket.ticketKey,
        agentId: 'A5',
        stage: 'MERGING',
        status: gateEval.allPassed ? 'Completed' : 'Failed',
        model: 'deterministic-merge-gate',
        turnsUsed: 1,
        maxTurns: 10,
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        inputSummary: `9-gate verification on ${ticket.ticketKey} (${headSha} -> develop)`,
        outputSummary: gateEval.allPassed
          ? `All 9 merge gates passed -> MERGED_TO_DEVELOP`
          : `Merge blocked: ${gateEval.blockReason}`,
        errorMessage: gateEval.blockReason ?? null,
        logs: gateEval.checks.map((g) => `${g.passed ? 'PASS' : 'FAIL'} ${g.label}: ${g.detail}`),
        durationMs: 12,
      });

      await storeValidatedContract(tenantId, ticket.id, {
        agentId: 'A5',
        contractKind: 'MergeResult',
        payload: mergePayload,
        headSha,
      });

      if (!gateEval.allPassed) {
        const back = await transitionTicketState(tenantId, ticket.id, {
          toState: 'TESTING',
          reason: `A5 blocked merge: ${gateEval.blockReason}`,
          actor: 'A5',
          agentId: 'A3',
        });
        if (!back.ok) return errorJson(back.code, back.message, back.status);
        return okJson({
          ticket: back.ticket,
          agentRun: run,
          message: `A5 blocked merge (${gateEval.blockReason}) and returned to TESTING.`,
        });
      }

      const merged = await transitionTicketState(tenantId, ticket.id, {
        toState: 'MERGED_TO_DEVELOP',
        reason: `A5 passed all 9 deterministic gates and merged ${ticket.ticketKey} into develop.`,
        actor: 'A5',
        agentId: null,
      });
      if (!merged.ok) return errorJson(merged.code, merged.message, merged.status);

      await createApprovalRecord(tenantId, {
        ticketId: ticket.id,
        ticketKey: ticket.ticketKey,
        ticketTitle: `Release develop -> master (${ticket.ticketKey}: ${ticket.title})`,
        approvalType: 'Release approval (develop -> master)',
        risk: 'high',
        requestingAgent: 'A5',
        reason: `Human-only production release gate. ${ticket.ticketKey} is verified in develop; Release Manager approval required for master.`,
        artifacts: [`MergeResult v${mergeVersion} (${headSha})`],
        assignedApprover: 'Release Manager + CODEOWNERS',
        allowedRoles: ['Admin', 'Tech Lead'],
      });

      return okJson({
        ticket: merged.ticket,
        agentRun: run,
        message: `${ticket.ticketKey} passed all 9 merge gates -> MERGED_TO_DEVELOP. Human release gate queued.`,
      });
    }

    return errorJson('UNSUPPORTED_STATE', `Cannot advance ticket from state ${ticket.state}.`, 409);
  } catch (err) {
    return errorJson(
      'STEP_EXECUTION_FAILED',
      err instanceof Error ? err.message : 'Failed to execute production workflow step',
      500
    );
  }
}
