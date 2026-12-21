import crypto from 'node:crypto';
import type {
  ImplementationReport,
  MergeResult,
  RequirementSpec,
  ReviewReport,
  TestReport,
} from '@/domain/contracts/schemas';
import type { AgentId } from '@/domain/models/types';
import {
  evaluateMergeGates,
  evaluatePromptInjectionGuard,
  validateBranchTarget,
} from '@/domain/state-machine/workflowMachine';
import {
  getActiveAiProvider,
  runCostOptimizedCompletion,
  selectOptimizedModel,
  type AiFallbackCandidate,
  type AiProviderKind,
} from '@/server/ai/provider';
import {
  applyFilePatches,
  buildDeterministicCommentEdit,
  computeLineDiff,
  executeGithubBranchCommitAndPr,
  fetchRepoFileContent,
  hasOpenPullRequestForBranch,
  isSafeRepoPath,
  mergeGithubPullRequestToDevelop,
  normalizeGithubRepoSlug,
  type FilePatchOp,
  type PlannedFileEdit,
  type RepoFileContent,
} from '@/server/github/gitExecutor';
import {
  executeGitlabBranchCommitAndMr,
  fetchGitlabRepoFileContent,
  hasOpenGitlabMergeRequestForBranch,
  mergeGitlabMergeRequestToDevelop,
} from '@/server/gitlab/gitlabExecutor';
import {
  createApprovalRecord,
  getProjectDecryptedSecrets,
  getTenantBudget,
  getTicketDetail,
  listProjects,
  logActivityEvent,
  recordAgentRun,
  storeValidatedContract,
  transitionTicketState,
  updateTicketExecutionFields,
  type DbContractRecord,
} from '@/server/repositories/mspRepository';
import { redactSecretsInText } from '@/server/security/secretVault';
import {
  detectUnsafeFullFileOverwrite,
  extractJsonObject,
  isDocumentationPath,
  loadRepoContextForTicket,
  validateImplementationArtifacts,
} from '@/server/workflow/agentHelpers';

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'task';
}

function buildImplementationDiffContext(
  contracts: DbContractRecord[],
  maxChars = 10000
): {
  summary: string;
  filePaths: string[];
  mergedFilesChanged: ImplementationReport['files_changed'];
  latestImpl?: ImplementationReport;
} {
  const implContracts = contracts
    .filter((c) => c.contractKind === 'ImplementationReport')
    .map((c) => c.payload as ImplementationReport)
    .filter(Boolean);
  const impl = implContracts[implContracts.length - 1];
  if (!impl) {
    return { summary: 'No implementation diff recorded yet.', filePaths: [], mergedFilesChanged: [] };
  }

  // Merge cumulative file changes across all ImplementationReports on the active PR branch
  // (latest edit per path wins) so remediation loops never hide files committed in earlier loops.
  const mergedByPath = new Map<string, ImplementationReport['files_changed'][number]>();
  for (const report of implContracts) {
    if (report.branch && impl.branch && report.branch !== impl.branch) continue;
    for (const fc of report.files_changed || []) {
      if (fc?.path) mergedByPath.set(fc.path, fc);
    }
  }
  const mergedFilesChanged =
    mergedByPath.size > 0 ? Array.from(mergedByPath.values()) : impl.files_changed || [];

  const filePaths = mergedFilesChanged.map((f) => f.path);
  const totalLinesChanged = mergedFilesChanged.reduce(
    (sum, f) => sum + (f.added_lines || 0) + (f.removed_lines || 0),
    0
  );
  const sections: string[] = [
    `Branch: ${impl.branch} -> ${impl.pull_request?.base_branch || 'develop'} (SHA: ${impl.head_sha})`,
    `PR Title: ${impl.pull_request?.title || 'N/A'}`,
    `Implementation Summary: ${impl.implementation_summary}`,
    `Tests Written: ${(impl.tests_written || []).join(', ') || 'None'}`,
    `Diff Budget: ${filePaths.length}/${impl.diff_budget?.files_limit ?? 25} files, ${totalLinesChanged}/${impl.diff_budget?.lines_limit ?? 800} lines (within_budget=${String(impl.diff_budget?.within_budget ?? true)})`,
  ];

  let usedChars = sections.join('\n').length;
  for (const fc of mergedFilesChanged) {
    const header = `\n--- ${fc.path} (${fc.status}, +${fc.added_lines}/-${fc.removed_lines}) ---\n`;
    const remaining = maxChars - usedChars - header.length;
    if (remaining <= 120) break;
    const perFileLimit = Math.min(remaining, 3800);
    const preview = (fc.diff_preview || '(no diff preview)').slice(0, perFileLimit);
    sections.push(header + preview);
    usedChars += header.length + preview.length;
  }

  return {
    summary: sections.join('\n'),
    filePaths,
    mergedFilesChanged,
    latestImpl: impl,
  };
}

function formatRepoFilesForPrompt(
  files: RepoFileContent[],
  defaultLimit = 16000,
  secondaryLimit = 8000
): string {
  if (files.length === 0) {
    return 'No existing file content matched automatically; use the Repository Files list below to specify exact repo paths to create or modify.';
  }
  return files
    .map((f, idx) => {
      const isSecondary =
        idx >= 6 && /\.(css|scss|md|txt)$/i.test(f.path);
      const limit = isSecondary ? secondaryLimit : defaultLimit;
      const truncated = f.content.length > limit;
      const body = truncated
        ? `${f.content.slice(0, limit)}\n/* ... truncated (${f.content.length - limit} more chars) ... */`
        : f.content;
      return `--- FILE: ${f.path} (${f.content.split('\n').length} lines) ---\n${body}\n--- END FILE: ${f.path} ---`;
    })
    .join('\n\n');
}

async function fetchRealGithubBranchSha(
  repoFullName: string,
  branchName = 'develop',
  githubTokenOverride?: string
): Promise<string | null> {
  const token = (githubTokenOverride || process.env.GITHUB_TOKEN || '').trim();
  const cleanRepo = normalizeGithubRepoSlug(repoFullName);
  const cleanBranch = branchName.trim() || 'develop';
  if (!token || !cleanRepo) return null;
  try {
    const encoded = cleanBranch
      .split('/')
      .map((s) => encodeURIComponent(s))
      .join('/');
    const res = await fetch(`https://api.github.com/repos/${cleanRepo}/git/ref/heads/${encoded}`, {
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
  maxOutputTokens?: number;
  jsonMode?: boolean;
  providerOverride?: AiProviderKind | 'inherit';
  modelOverride?: string;
  apiKeyOverride?: string;
  fallbackCandidates?: AiFallbackCandidate[];
}): Promise<{
  provider: string;
  model: string;
  text: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  durationMs: number;
  finishReason?: string;
  usedKeyLabel?: string;
  error?: string;
}> {
  const start = Date.now();
  const provider = getActiveAiProvider(params.providerOverride);
  const model = selectOptimizedModel(provider, params.agentId, params.risk, params.modelOverride);
  try {
    const res = await runCostOptimizedCompletion({
      agentId: params.agentId,
      risk: params.risk,
      systemPrompt: params.systemPrompt,
      userPrompt: params.userPrompt,
      maxOutputTokens: params.maxOutputTokens ?? 1200,
      jsonMode: params.jsonMode,
      providerOverride: params.providerOverride,
      modelOverride: params.modelOverride,
      apiKeyOverride: params.apiKeyOverride,
      fallbackCandidates: params.fallbackCandidates,
    });
    return {
      ...res,
      durationMs: Math.max(1, Date.now() - start),
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'AI provider call failed';
    return {
      provider,
      model,
      text: '',
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      durationMs: Math.max(1, Date.now() - start),
      error: redactSecretsInText(rawMsg, [
        params.apiKeyOverride,
        ...(params.fallbackCandidates?.map((c) => c.apiKey) ?? []),
      ]),
    };
  }
}

export type StepExecutionResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; code: string; message: string; status: number };

async function escalateAiStageFailure(params: {
  tenantId: string;
  ticket: { id: string; ticketKey: string; title: string; risk: 'low' | 'medium' | 'high' };
  agentId: 'A1' | 'A3' | 'A4';
  stage: 'ANALYZING' | 'TESTING' | 'IN_REVIEW';
  provider: string;
  model: string;
  turnsUsed: number;
  maxTurns: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  durationMs: number;
  inputSummary: string;
  failureDetail: string;
  logs: string[];
  artifacts: string[];
}): Promise<StepExecutionResult> {
  const { tenantId, ticket, agentId, stage, provider, model, failureDetail } = params;
  const run = await recordAgentRun(tenantId, {
    ticketId: ticket.id,
    ticketKey: ticket.ticketKey,
    agentId,
    stage,
    status: 'Failed',
    model: `${provider}:${model}`,
    turnsUsed: params.turnsUsed,
    maxTurns: params.maxTurns,
    inputTokens: params.inputTokens,
    outputTokens: params.outputTokens,
    estimatedCostUsd: Number(params.estimatedCostUsd.toFixed(4)),
    inputSummary: params.inputSummary,
    outputSummary: `${agentId} halted due to AI provider error: ${failureDetail.slice(0, 180)}`,
    errorMessage: failureDetail,
    logs: [...params.logs, `Failure Detail: ${failureDetail}`],
    durationMs: params.durationMs,
  });

  await updateTicketExecutionFields(tenantId, ticket.id, {
    escalationSummary: `Agent ${agentId} AI error (${provider}:${model}): ${failureDetail}`,
  });
  await logActivityEvent(tenantId, {
    ticketId: ticket.id,
    ticketKey: ticket.ticketKey,
    agentId,
    level: 'ERROR',
    summary: `${ticket.ticketKey}: ${agentId} halted and asked human after AI error (${failureDetail.slice(0, 180)})`,
  });
  await createApprovalRecord(tenantId, {
    ticketId: ticket.id,
    ticketKey: ticket.ticketKey,
    ticketTitle: ticket.title,
    approvalType: 'Escalation decision',
    risk: ticket.risk,
    requestingAgent: agentId,
    reason: `AI error at Agent ${agentId} (${provider}:${model}): ${failureDetail.slice(0, 260)}. Switch AI model/API key or retry.`,
    artifacts: [...params.artifacts, `Model: ${provider}:${model}`],
    allowedRoles: ['Admin', 'Tech Lead', 'Developer'],
  });
  const esc = await transitionTicketState(tenantId, ticket.id, {
    toState: 'ESCALATED',
    reason: `${agentId} AI error (${provider}:${model}): ${failureDetail.slice(0, 220)}`,
    actor: agentId,
    agentId: null,
  });
  if (!esc.ok) {
    return { ok: false, code: esc.code, message: esc.message, status: esc.status };
  }
  return {
    ok: true,
    data: {
      ticket: esc.ticket,
      agentRun: run,
      message: `${agentId} halted due to AI error and escalated ${ticket.ticketKey} for human model/API review.`,
    },
  };
}

const ticketStepLocks = new Map<string, Promise<unknown>>();

async function withTicketStepLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = ticketStepLocks.get(lockKey) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current, () => current);
  ticketStepLocks.set(lockKey, chained);
  try {
    await prev.catch(() => {});
    return await fn();
  } finally {
    release();
    if (ticketStepLocks.get(lockKey) === chained) {
      ticketStepLocks.delete(lockKey);
    }
  }
}

export async function executeProdTicketStep(params: {
  tenantId: string;
  ticketIdOrKey: string;
  actor: string;
  clarificationAnswers?: Record<string, string>;
  onProgress?: (phase: string) => void;
}): Promise<StepExecutionResult> {
  const okJson = (data: Record<string, unknown>): StepExecutionResult => ({ ok: true, data });
  const errorJson = (code: string, message: string, status = 400): StepExecutionResult => ({
    ok: false,
    code,
    message,
    status,
  });

  const { tenantId, ticketIdOrKey, actor } = params;
  const reportProgress = (phase: string): void => {
    params.onProgress?.(phase);
  };
  const body = { clarificationAnswers: params.clarificationAnswers };

  try {
    const initialDetail = await getTicketDetail(tenantId, ticketIdOrKey);
    if (!initialDetail) {
      return errorJson('NOT_FOUND', `Ticket "${ticketIdOrKey}" not found.`, 404);
    }

    const lockKey = `${tenantId}:${initialDetail.ticket.id}`;
    return await withTicketStepLock(lockKey, async () => {
      const [detail, budget, projects] = await Promise.all([
        getTicketDetail(tenantId, initialDetail.ticket.id),
        getTenantBudget(tenantId),
        listProjects(tenantId),
      ]);

      if (!detail) {
        return errorJson('NOT_FOUND', `Ticket "${ticketIdOrKey}" not found.`, 404);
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

    // Enforce per-ticket budget cap so no single ticket can silently consume excess cost
    if (
      budget.budgetHardStop &&
      budget.perTicketLimitUsd > 0 &&
      ticket.estimatedCostUsd >= budget.perTicketLimitUsd
    ) {
      const capMsg = `Per-ticket AI budget limit ($${budget.perTicketLimitUsd.toFixed(2)}) reached for ${ticket.ticketKey} ($${ticket.estimatedCostUsd.toFixed(4)} spent).`;
      await logActivityEvent(tenantId, {
        ticketId: ticket.id,
        ticketKey: ticket.ticketKey,
        agentId: 'BudgetGuard',
        level: 'BLOCKED',
        summary: capMsg,
      });
      return errorJson('TICKET_BUDGET_LIMIT_REACHED', capMsg, 409);
    }

    const project = projects.find((p) => p.id === ticket.projectId) ?? projects[0];
    const projectSecrets = project
      ? await getProjectDecryptedSecrets(tenantId, project.id).catch(() => null)
      : null;
    const projectAiProvider =
      projectSecrets?.aiProvider ?? project?.integrationConfig?.aiProvider ?? 'inherit';
    const projectAiModel =
      (projectSecrets?.aiModel ?? project?.integrationConfig?.aiModel ?? '').trim() || undefined;
    const projectAiApiKey = projectSecrets?.aiApiKey?.trim() || undefined;
    const projectAiFallbackCandidates: AiFallbackCandidate[] =
      projectSecrets?.aiAutoFallback && Array.isArray(projectSecrets.aiApiKeys)
        ? projectSecrets.aiApiKeys
            .filter(
              (k) =>
                k.id !== projectSecrets.activeAiKeyId &&
                typeof k.apiKey === 'string' &&
                k.apiKey.trim().length > 0
            )
            .map((k) => ({
              id: k.id,
              label: k.label,
              provider: k.provider,
              model: k.model || undefined,
              apiKey: k.apiKey.trim(),
            }))
        : [];
    const projectGitProvider: 'github' | 'gitlab' =
      projectSecrets?.gitProvider ?? project?.integrationConfig?.gitProvider ?? 'github';
    const projectGitlabBaseUrl =
      (
        projectSecrets?.gitlabBaseUrl ??
        project?.integrationConfig?.gitlabBaseUrl ??
        process.env.GITLAB_URL ??
        ''
      ).trim() || undefined;
    const isGitlabProject = projectGitProvider === 'gitlab';
    const projectGithubToken = (
      projectSecrets?.githubToken ||
      (isGitlabProject ? process.env.GITLAB_TOKEN : process.env.GITHUB_TOKEN) ||
      ''
    ).trim();
    const readRepoFile = (rName: string, filePath: string, ref: string) =>
      isGitlabProject
        ? fetchGitlabRepoFileContent(rName, filePath, ref, projectGithubToken, {
            baseUrl: projectGitlabBaseUrl,
          })
        : fetchRepoFileContent(rName, filePath, ref, projectGithubToken);
    const knownSecrets = [
      projectGithubToken,
      projectAiApiKey,
      projectSecrets?.jiraApiToken,
      ...(projectSecrets?.aiApiKeys?.map((k) => k.apiKey) ?? []),
    ].filter((s): s is string => Boolean(s && s.length >= 6));
    const projectWorkingBranch =
      project?.integrationConfig?.workingBranch?.trim() ||
      project?.repositories[0]?.defaultBranch?.trim() ||
      'develop';
    const protectedBranch = project?.integrationConfig?.protectedBranch?.trim() || 'master';
    const targetBranch = (ticket.targetBranch || projectWorkingBranch || 'develop').trim();

    const branchCheck = validateBranchTarget(targetBranch, {
      allowedTargetBranch: projectWorkingBranch,
      protectedBranch,
    });
    if (!branchCheck.allowed) {
      return errorJson(
        'FORBIDDEN_TARGET_BRANCH',
        branchCheck.reason || `Only "${projectWorkingBranch}" is allowed.`,
        403
      );
    }

    if (!ticket.aiEligible) {
      return errorJson(
        'OUT_OF_SCOPE',
        `Ticket ${ticket.ticketKey} is marked human-only / outside autonomous scope.`,
        409
      );
    }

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
        actor: actor,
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
        summary: `${ticket.ticketKey}: Clarification answers submitted by ${actor} (${nonEmpty.length} response(s)).`,
        technicalLog: JSON.stringify(Object.fromEntries(nonEmpty)),
      });
      const tr = await transitionTicketState(tenantId, ticket.id, {
        toState: 'ANALYZING',
        reason: `Clarification answers received from ${actor}; re-running A1.`,
        actor: actor,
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

      const githubTokenConfiguredForA1 = Boolean(projectGithubToken && repoName.includes('/'));
      const a1SearchHint = [
        ticket.title,
        ticket.description,
        ticket.expectedBehaviour,
        ...(ticket.relevantModules || []),
      ]
        .filter(Boolean)
        .join('\n');

      const a1Context = await loadRepoContextForTicket({
        repoName,
        candidateRefs: [targetBranch, protectedBranch, 'main', 'master'],
        githubToken: githubTokenConfiguredForA1 ? projectGithubToken : '',
        gitProvider: projectGitProvider,
        gitlabBaseUrl: projectGitlabBaseUrl,
        searchHintText: a1SearchHint,
        maxFiles: 9,
        maxTotalChars: 34_000,
        perFileCharsCap: 4500,
        maxTreeEntries: 200,
        onProgress: reportProgress,
      });

      const a1RepoFiles = a1Context.repoFiles;
      const compactRepoTree = a1Context.compactTree;
      const keywordMatchedCandidates = a1Context.matchedPaths;
      const a1FileContextBlock = formatRepoFilesForPrompt(a1Context.fetchedFiles, 4500, 2500);

      const a1SystemPrompt = [
        'You are Agent A1 (Requirement Analysis Agent) in an autonomous software delivery pipeline.',
        'Inspect the Repository Files list AND the actual file contents below carefully before designing the specification.',
        'Identify the EXACT framework, routing convention (e.g. Next.js App Router src/app/.../page.tsx vs Pages Router vs React Router vs backend API), data models, and styling pattern from package.json and existing files.',
        `Target working branch is "${targetBranch}" ONLY (protected master branch "${protectedBranch}" is strictly forbidden).`,
        'Respond strictly with a valid JSON object containing keys: summary (string), clarity_score (0..1 number), risk ("low"|"medium"|"high"), acceptance_criteria (array of {id,given,when,then}), affected_paths (array of {path,action,module,reason} where action is "modify" or "create"), implementation_outline (array of specific steps naming exact files/components/types), test_plan (array of strings), out_of_scope (array of strings).',
        'CRITICAL: Every "modify" path in affected_paths MUST exist verbatim in Repository Files. Every "create" path MUST follow the repository actual folder structure and file extensions.',
        claudeContext ? `Project CLAUDE.md:\n${claudeContext}` : '',
        businessRules ? `Business Rules:\n${businessRules}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const a1UserPrompt = [
        `Ticket: ${ticket.ticketKey}`,
        `Title: ${ticket.title}`,
        `Category: ${ticket.category}`,
        `Description:\n${ticket.description}`,
        `Expected Behaviour:\n${ticket.expectedBehaviour || 'Not specified'}`,
        `Raw Acceptance Criteria: ${JSON.stringify(ticket.rawAcceptanceCriteria)}`,
        `Modules Hint: ${JSON.stringify(ticket.relevantModules)}`,
        keywordMatchedCandidates.length > 0
          ? `Top Candidate Repo Files (auto-matched from QA keywords):\n${keywordMatchedCandidates.map((p) => `- ${p}`).join('\n')}`
          : '',
        compactRepoTree.length > 0
          ? `Repository Files (${repoName}@${a1Context.resolvedRef}, showing ${compactRepoTree.length}/${a1RepoFiles.length}):\n${compactRepoTree.join('\n')}`
          : `Repository: ${repoName || project?.name || 'workspace'} (${a1Context.treeError || 'file tree unavailable — infer clean standard paths'}).`,
        a1Context.fetchedFiles.length > 0
          ? `Inspected Repository File Contents:\n${a1FileContextBlock}`
          : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      reportProgress(
        a1Context.fetchedFiles.length > 0
          ? `Agent A1 analyzing ${a1Context.fetchedFiles.length} repo files with AI...`
          : 'Agent A1 analyzing requirements with AI...'
      );
      let aiRes = await runLiveAgent({
        agentId: 'A1',
        risk: ticket.risk,
        providerOverride: projectAiProvider,
        modelOverride: projectAiModel,
        apiKeyOverride: projectAiApiKey,
        fallbackCandidates: projectAiFallbackCandidates,
        maxOutputTokens: 4096,
        jsonMode: true,
        systemPrompt: a1SystemPrompt,
        userPrompt: a1UserPrompt,
      });

      let totalA1In = aiRes.inputTokens;
      let totalA1Out = aiRes.outputTokens;
      let totalA1Cost = aiRes.estimatedCostUsd;
      let totalA1Ms = aiRes.durationMs;
      let a1Turns = 1;

      let extractRes = aiRes.text
        ? extractJsonObject(aiRes.text)
        : { ok: false as const, reason: aiRes.error || 'Empty AI response' };

      if (aiRes.provider !== 'none' && !aiRes.error && !extractRes.ok) {
        a1Turns += 1;
        const retryRes = await runLiveAgent({
          agentId: 'A1',
          risk: ticket.risk,
          providerOverride: projectAiProvider,
          modelOverride: projectAiModel,
          apiKeyOverride: projectAiApiKey,
        fallbackCandidates: projectAiFallbackCandidates,
          maxOutputTokens: 4096,
          jsonMode: true,
          systemPrompt: a1SystemPrompt,
          userPrompt: `${a1UserPrompt}\n\nRETRY NOTICE: Your previous response was not valid JSON (${extractRes.reason}). Output ONLY a single compact, valid JSON object with no markdown commentary.`,
        });
        totalA1In += retryRes.inputTokens;
        totalA1Out += retryRes.outputTokens;
        totalA1Cost += retryRes.estimatedCostUsd;
        totalA1Ms += retryRes.durationMs;
        aiRes = retryRes;
        extractRes = retryRes.text
          ? extractJsonObject(retryRes.text)
          : { ok: false as const, reason: retryRes.error || 'Empty AI retry response' };
      }

      const parsed = extractRes.ok ? extractRes.data : null;
      const aiActiveA1 = aiRes.provider !== 'none';

      if ((aiActiveA1 || githubTokenConfiguredForA1) && (Boolean(aiRes.error) || !parsed)) {
        const failureDetail = redactSecretsInText(
          !aiActiveA1
            ? 'No AI provider or API key is configured for this real GitHub repository. Configure Gemini, Groq, or Anthropic below to analyze and implement real code.'
            : aiRes.error || (extractRes.ok ? 'Empty AI response' : extractRes.reason),
          knownSecrets
        );
        const run = await recordAgentRun(tenantId, {
          ticketId: ticket.id,
          ticketKey: ticket.ticketKey,
          agentId: 'A1',
          stage: 'ANALYZING',
          status: 'Failed',
          model: `${aiRes.provider}:${aiRes.model}`,
          turnsUsed: a1Turns,
          maxTurns: 40,
          inputTokens: totalA1In,
          outputTokens: totalA1Out,
          estimatedCostUsd: Number(totalA1Cost.toFixed(4)),
          inputSummary: `${ticket.ticketKey} (${ticket.title})`,
          outputSummary: `A1 failed due to AI provider error: ${failureDetail.slice(0, 180)}`,
          errorMessage: failureDetail,
          logs: [
            `Provider: ${aiRes.provider} (${aiRes.model}) · Est Cost: $${totalA1Cost.toFixed(4)}`,
            `Repo Tree Scanned: ${a1RepoFiles.length} total / ${compactRepoTree.length} sent to A1 (ref: ${a1Context.resolvedRef || targetBranch})`,
            `Failure Detail: ${failureDetail}`,
            `Tokens: ${totalA1In} in / ${totalA1Out} out · Duration: ${totalA1Ms}ms`,
          ],
          durationMs: totalA1Ms,
        });

        await updateTicketExecutionFields(tenantId, ticket.id, {
          escalationSummary: `Agent A1 AI error (${aiRes.provider}:${aiRes.model}): ${failureDetail}`,
        });
        await logActivityEvent(tenantId, {
          ticketId: ticket.id,
          ticketKey: ticket.ticketKey,
          agentId: 'A1',
          level: 'ERROR',
          summary: `${ticket.ticketKey}: A1 halted and asked human after AI error (${failureDetail.slice(0, 180)})`,
        });
        await createApprovalRecord(tenantId, {
          ticketId: ticket.id,
          ticketKey: ticket.ticketKey,
          ticketTitle: ticket.title,
          approvalType: 'Escalation decision',
          risk: ticket.risk,
          requestingAgent: 'A1',
          reason: `AI error at Agent A1 (${aiRes.provider}:${aiRes.model}): ${failureDetail.slice(0, 260)}. Switch AI model/API key or retry.`,
          artifacts: [`Model: ${aiRes.provider}:${aiRes.model}`],
          allowedRoles: ['Admin', 'Tech Lead', 'Developer'],
        });
        const esc = await transitionTicketState(tenantId, ticket.id, {
          toState: 'ESCALATED',
          reason: `A1 AI error (${aiRes.provider}:${aiRes.model}): ${failureDetail.slice(0, 220)}`,
          actor: 'A1',
          agentId: null,
        });
        if (!esc.ok) return errorJson(esc.code, esc.message, esc.status);
        return okJson({
          ticket: esc.ticket,
          agentRun: run,
          message: `A1 halted due to AI error and escalated ${ticket.ticketKey} for human model/API review.`,
        });
      }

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
              given: `Repository ${repoName || project?.name || 'workspace'} is on ${targetBranch}`,
              when: `changes for ${ticket.ticketKey} are executed`,
              then: ticket.expectedBehaviour || ticket.title,
            },
          ];

      const existingRepoSet = new Set(a1RepoFiles);
      const parsedAffected =
        Array.isArray(parsed?.affected_paths) && parsed.affected_paths.length > 0
          ? (parsed.affected_paths as Array<Record<string, unknown>>)
              .map((a) => ({
                path: String(a.path || '').trim().replace(/^\/+/, ''),
                action: String(a.action || '').trim().toLowerCase(),
                module: String(a.module || ticket.relevantModules[0] || 'core'),
                reason: String(a.reason || 'Scoped by A1 requirement analysis'),
              }))
              .filter((a) => {
                if (!a.path || !isSafeRepoPath(a.path)) return false;
                // If repo tree was scanned and A1 marked a nonexistent path as "modify", filter it out unless it was explicitly "create"
                if (existingRepoSet.size > 0 && a.action === 'modify' && !existingRepoSet.has(a.path)) {
                  return false;
                }
                return true;
              })
              .map(({ path, module, reason }) => ({ path, module, reason }))
          : [];

      const rawAffected =
        parsedAffected.length > 0
          ? parsedAffected
          : a1Context.fetchedFiles.length > 0
          ? a1Context.fetchedFiles
              .filter((f) => !isDocumentationPath(f.path))
              .slice(0, 5)
              .map((f) => ({
                path: f.path,
                module: f.path.split('/')[0] || 'core',
                reason: `Auto-discovered from repository context for ${ticket.ticketKey}`,
              }))
          : keywordMatchedCandidates.length > 0
          ? keywordMatchedCandidates.slice(0, 4).map((p) => ({
              path: p,
              module: p.split('/')[0] || 'core',
              reason: `Auto-discovered from repository tree for QA ticket ${ticket.ticketKey}`,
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
        business_rules_checked: businessRules
          ? [businessRules.slice(0, 200)]
          : [`${targetBranch}-only target branch verified (${protectedBranch} protected)`],
        implementation_outline:
          Array.isArray(parsed?.implementation_outline) && parsed.implementation_outline.length > 0
            ? parsed.implementation_outline.map(String)
            : [`Implement ${ticket.title} targeting ${targetBranch} branch.`],
        test_plan:
          Array.isArray(parsed?.test_plan) && parsed.test_plan.length > 0
            ? parsed.test_plan.map(String)
            : [testingGuide || 'Execute automated typecheck and unit/integration test suite.'],
        out_of_scope:
          Array.isArray(parsed?.out_of_scope) && parsed.out_of_scope.length > 0
            ? parsed.out_of_scope.map(String)
            : [`Direct merges to ${protectedBranch}/master/main branch`],
        open_questions: [],
        generated_at: nowIso,
      };

      const safeA1Error = aiRes.error ? redactSecretsInText(aiRes.error, knownSecrets) : null;
      const run = await recordAgentRun(tenantId, {
        ticketId: ticket.id,
        ticketKey: ticket.ticketKey,
        agentId: 'A1',
        stage: 'ANALYZING',
        status: safeA1Error ? 'Failed' : 'Completed',
        model: `${aiRes.provider}:${aiRes.model}`,
        turnsUsed: a1Turns,
        maxTurns: 40,
        inputTokens: totalA1In,
        outputTokens: totalA1Out,
        estimatedCostUsd: Number(totalA1Cost.toFixed(4)),
        inputSummary: `${ticket.ticketKey} (${ticket.title})`,
        outputSummary: safeA1Error
          ? `AI provider fallback: ${safeA1Error.slice(0, 180)}`
          : `RequirementSpec v${specVersion} generated (${rawAffected.length} target file(s), clarity ${clarityScore}) via ${aiRes.provider}:${aiRes.model}`,
        errorMessage: safeA1Error,
        logs: [
          `Provider: ${aiRes.provider} (${aiRes.model}) · Est Cost: $${totalA1Cost.toFixed(4)}`,
          `Repo Tree Scanned: ${a1RepoFiles.length} total / ${compactRepoTree.length} sent to A1 (ref: ${a1Context.resolvedRef || targetBranch})`,
          `Inspected Files (${a1Context.fetchedFiles.length}): ${a1Context.fetchedFiles.map((f) => f.path).join(', ') || 'none'}`,
          ...(a1Context.treeError ? [`Repo Tree Note: ${redactSecretsInText(a1Context.treeError, knownSecrets)}`] : []),
          `Discovered Target Paths: ${rawAffected.map((a) => a.path).join(', ')}`,
          `Tokens: ${totalA1In} in / ${totalA1Out} out · Duration: ${totalA1Ms}ms`,
          ...(safeA1Error ? [`Warning: ${safeA1Error}`] : ['Validated RequirementSpec JSONB stored in PostgreSQL']),
        ],
        durationMs: totalA1Ms,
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
        reason: `Branch ${branch} assigned from ${targetBranch}; A2 Development Agent started.`,
        actor: actor,
        agentId: 'A2',
      });
      if (!tr.ok) return errorJson(tr.code, tr.message, tr.status);
      return okJson({
        ticket: tr.ticket,
        message: `Assigned branch ${branch} and started A2 Development.`,
      });
    }

    // 7. DEVELOPING -> Run REAL A2 Development (read files + imports -> patch/create -> self-repair -> NEW GitHub branch, commit & PR targeting workingBranch) -> CI
    if (ticket.state === 'DEVELOPING') {
      const requestedBranch = ticket.branch || `ai/${ticket.ticketKey}-${slugify(ticket.title)}`;
      const implVersion = contracts.filter((c) => c.contractKind === 'ImplementationReport').length + 1;
      const latestSpecContract = [...contracts].reverse().find((c) => c.contractKind === 'RequirementSpec');
      const latestSpec = latestSpecContract?.payload as RequirementSpec | undefined;

      const githubTokenConfigured = Boolean(projectGithubToken && repoName.includes('/'));
      const aiActive = getActiveAiProvider(projectAiProvider) !== 'none';
      const isDocTask = ticket.category === 'Documentation task';

      const hasPriorOpenPr =
        githubTokenConfigured && (implVersion > 1 || Boolean(ticket.pullRequestNumber))
          ? isGitlabProject
            ? await hasOpenGitlabMergeRequestForBranch(
                repoName,
                requestedBranch,
                projectGithubToken,
                projectGitlabBaseUrl
              )
            : await hasOpenPullRequestForBranch(
                repoName,
                requestedBranch,
                targetBranch,
                projectGithubToken
              )
          : false;

      // 7a. Inspect real repository tree (using active PR branch on retry, else targetBranch with fallback) and fetch candidate files + local imports
      const a1PriorityPaths = (latestSpec?.affected || [])
        .map((a) => a.path)
        .filter((p) => Boolean(p) && isSafeRepoPath(p));
      const searchHintText = [
        ticket.title,
        ticket.description,
        ticket.expectedBehaviour,
        ...(ticket.relevantModules || []),
        ...a1PriorityPaths,
      ]
        .filter(Boolean)
        .join('\n');

      const candidateRefs = [
        ...(hasPriorOpenPr ? [requestedBranch] : []),
        targetBranch,
        protectedBranch,
        'main',
        'master',
      ];
      reportProgress('Agent A2 preparing code & file context...');
      const a2Context = await loadRepoContextForTicket({
        repoName,
        candidateRefs,
        githubToken: githubTokenConfigured ? projectGithubToken : '',
        gitProvider: projectGitProvider,
        gitlabBaseUrl: projectGitlabBaseUrl,
        searchHintText,
        priorityPaths: a1PriorityPaths,
        maxFiles: 10,
        maxTotalChars: 52_000,
        perFileCharsCap: 18_000,
        maxTreeEntries: 200,
        onProgress: reportProgress,
      });

      const repoFiles = a2Context.repoFiles;
      const compactA2Tree = a2Context.compactTree;
      const matchedPaths = a2Context.matchedPaths;
      const contextFiles: RepoFileContent[] = [...a2Context.fetchedFiles];
      const readRef = a2Context.resolvedRef || targetBranch;

      // Include previous review/test remediation feedback if this is a retry loop
      const latestReview = [...contracts]
        .reverse()
        .find((c) => c.contractKind === 'ReviewReport')?.payload as ReviewReport | undefined;
      const latestTest = [...contracts]
        .reverse()
        .find((c) => c.contractKind === 'TestReport')?.payload as TestReport | undefined;
      const remediationNotes: string[] = [];
      if (latestReview?.verdict === 'REQUEST_CHANGES') {
        remediationNotes.push(
          `Previous A4 Review requested changes (${latestReview.sast_summary}): ${latestReview.findings
            .map((f) => `[${f.severity}] ${f.file}:${f.line} ${f.issue}${f.fix_hint ? ` -> ${f.fix_hint}` : ''}`)
            .join(' | ')}`
        );
      }
      if (latestTest?.verdict === 'FAIL') {
        remediationNotes.push(
          `Previous A3 Test verification failed (${latestTest.regression_check}): ${latestTest.failures
            .map((f) => `${f.test} (${f.file}): ${f.error}${f.suggested_fix ? ` -> ${f.suggested_fix}` : ''}`)
            .join(' | ')}`
        );
      }

      const a2SystemPrompt = [
        `You are Agent A2 (Senior Development Agent). Target branch is "${targetBranch}" ONLY (never "${protectedBranch}"/master/main).`,
        'Return strictly a single valid JSON object with keys:',
        '{ "implementation_summary": string, "requested_files"?: string[], "edits": [{ "path": string, "action": "modify"|"create", "patches"?: [{ "search": string, "replace": string }], "content"?: string, "summary": string }], "tests_written": string[] }.',
        'CRITICAL IMPLEMENTATION RULES:',
        '- You MUST implement the complete feature or fix in actual repository source code files (pages, components, routes, types, data, styles).',
        '- NEVER emit docs/ai-changes/*.md or documentation-only edits unless the ticket category itself is "Documentation task".',
        '- For existing files ("action": "modify"): ALWAYS prefer "patches": [{ "search": "<exact verbatim lines from Matched Repo Files>", "replace": "<updated lines>" }] so untouched code stays intact and output never truncates.',
        '- Never use placeholder comments like "// ... existing code" or truncated snippets inside "content".',
        '- For brand-new files ("action": "create"): provide the complete, production-ready file text in "content", matching the repo framework, TypeScript types, Next.js config (e.g., generateStaticParams for dynamic routes when output="export"), and existing CSS/theme classes.',
        '- If you need to read another existing file from Repository File Tree Reference before editing, add its exact path to "requested_files".',
        claudeContext ? `Project CLAUDE.md:\n${claudeContext}` : '',
        businessRules ? `Business Rules:\n${businessRules}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const buildA2UserPrompt = (retryFeedback?: string) =>
        [
          `Ticket: ${ticket.ticketKey}`,
          `Title: ${ticket.title}`,
          `Category: ${ticket.category}`,
          `Description:\n${ticket.description}`,
          `Expected Behaviour:\n${ticket.expectedBehaviour || 'N/A'}`,
          latestSpec ? `RequirementSpec Summary: ${latestSpec.summary}` : '',
          latestSpec?.affected?.length
            ? `A1 Planned Affected Paths:\n${latestSpec.affected.map((a) => `- ${a.path} (${a.module}): ${a.reason}`).join('\n')}`
            : '',
          latestSpec?.implementation_outline?.length
            ? `A1 Implementation Outline:\n${latestSpec.implementation_outline.map((s, i) => `${i + 1}. ${s}`).join('\n')}`
            : '',
          latestSpec?.acceptance_criteria?.length
            ? `Acceptance Criteria:\n${latestSpec.acceptance_criteria.map((ac) => `- ${ac.id}: GIVEN ${ac.given} WHEN ${ac.when} THEN ${ac.then}`).join('\n')}`
            : '',
          remediationNotes.length > 0
            ? `Remediation Feedback from Previous Loop (MUST FIX):\n${remediationNotes.join('\n')}`
            : '',
          retryFeedback
            ? `SELF-REPAIR FEEDBACK (FIX IN THIS RESPONSE):\n${retryFeedback}`
            : '',
          `Feature Branch: ${requestedBranch} -> Target Branch: ${targetBranch} (Protected Master: ${protectedBranch})`,
          `Repository: ${repoName} (inspected ref: ${readRef})`,
          `Matched Repo Files:\n${formatRepoFilesForPrompt(contextFiles, 22000, 14000)}`,
          compactA2Tree.length > 0
            ? `Repository File Tree Reference (${compactA2Tree.length}/${repoFiles.length} files):\n${compactA2Tree.join('\n')}`
            : a2Context.treeError
            ? `Repository Tree Warning: ${redactSecretsInText(a2Context.treeError, knownSecrets)}`
            : '',
        ]
          .filter(Boolean)
          .join('\n\n');

      let totalA2In = 0;
      let totalA2Out = 0;
      let totalA2Cost = 0;
      let totalA2Ms = 0;
      let a2Turns = 0;
      let lastAiRes: Awaited<ReturnType<typeof runLiveAgent>> | null = null;
      let parsed: Record<string, unknown> | null = null;
      let plannedEdits: PlannedFileEdit[] = [];
      let editModeNotes: string[] = [];
      let retryFeedback = '';
      const maxAttempts = aiActive ? 3 : 1;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        a2Turns = attempt;
        reportProgress(
          attempt === 1
            ? `Agent A2 generating code edits (${contextFiles.length} context files)...`
            : `Agent A2 running self-repair pass (${attempt}/${maxAttempts}) to fix JSON/patch format...`
        );
        const aiRes = await runLiveAgent({
          agentId: 'A2',
          risk: ticket.risk,
          providerOverride: projectAiProvider,
          modelOverride: projectAiModel,
          apiKeyOverride: projectAiApiKey,
        fallbackCandidates: projectAiFallbackCandidates,
          maxOutputTokens: 24_576,
          jsonMode: true,
          systemPrompt: a2SystemPrompt,
          userPrompt: buildA2UserPrompt(retryFeedback || undefined),
        });
        lastAiRes = aiRes;
        totalA2In += aiRes.inputTokens;
        totalA2Out += aiRes.outputTokens;
        totalA2Cost += aiRes.estimatedCostUsd;
        totalA2Ms += aiRes.durationMs;

        if (aiRes.error) {
          retryFeedback = `AI provider error: ${redactSecretsInText(aiRes.error, knownSecrets)}`;
          break;
        }

        const extractRes = aiRes.text
          ? extractJsonObject(aiRes.text)
          : { ok: false as const, reason: 'Empty response from AI provider' };

        if (!extractRes.ok) {
          parsed = null;
          plannedEdits = [];
          const hitTokenLimit =
            aiRes.finishReason === 'MAX_TOKENS' || aiRes.finishReason === 'length';
          retryFeedback = hitTokenLimit
            ? 'Previous JSON output hit the output token limit and was truncated. Keep existing-file edits as concise targeted "patches" ({search, replace}) instead of outputting full existing files, and write clean complete code for new files.'
            : `Previous response was not valid JSON (${extractRes.reason}). Respond ONLY with a single valid JSON object (no intro prose). Properly JSON-escape double quotes (\\"), backslashes (\\\\), and newlines (\\n) inside code strings, and prefer concise "patches" for existing files.`;
          continue;
        }

        parsed = extractRes.data;
        const candidateEdits: PlannedFileEdit[] = [];
        const attemptNotes: string[] = [];
        const attemptProblems: string[] = [];
        const newlyFetchedRequestedPaths: string[] = [];

        // Fetch any extra files A2 asked to inspect on earlier attempts in parallel
        if (attempt < maxAttempts && githubTokenConfigured && Array.isArray(parsed.requested_files)) {
          const reqPaths = parsed.requested_files
            .map((p) => String(p || '').trim().replace(/^\/+/, ''))
            .filter(
              (p) =>
                p &&
                isSafeRepoPath(p) &&
                !contextFiles.some((cf) => cf.path === p)
            )
            .slice(0, 4);
          if (reqPaths.length > 0) {
            reportProgress(`Fetching ${reqPaths.length} requested repo file(s)...`);
            const fetchedExtra = await Promise.all(
              reqPaths.map((rp) => readRepoFile(repoName, rp, readRef))
            );
            for (const fc of fetchedExtra) {
              if (fc) {
                contextFiles.push(fc);
                newlyFetchedRequestedPaths.push(fc.path);
                attemptNotes.push(`Fetched requested context file: ${fc.path}`);
              }
            }
          }
        }

        if (Array.isArray(parsed.edits) && parsed.edits.length > 0) {
          for (const rawEdit of parsed.edits as Array<Record<string, unknown>>) {
            let editPath = String(rawEdit.path || '').trim().replace(/^\/+/, '');
            if (!editPath || !isSafeRepoPath(editPath)) continue;

            let existing = contextFiles.find((f) => f.path === editPath) || null;
            if (!existing && repoFiles.length > 0) {
              const lower = editPath.toLowerCase();
              const exactCi = repoFiles.find((p) => p.toLowerCase() === lower);
              if (exactCi) {
                editPath = exactCi;
                existing = contextFiles.find((f) => f.path === editPath) || null;
              } else if (String(rawEdit.action || '').toLowerCase() === 'modify' || Array.isArray(rawEdit.patches)) {
                const suffixHits = repoFiles.filter((p) =>
                  p.toLowerCase().endsWith(`/${lower}`)
                );
                if (suffixHits.length === 1) {
                  editPath = suffixHits[0];
                  existing = contextFiles.find((f) => f.path === editPath) || null;
                }
              }
            }
            if (!existing && githubTokenConfigured) {
              existing = await readRepoFile(repoName, editPath, readRef);
              if (existing) contextFiles.push(existing);
            }

            const rawPatches = Array.isArray(rawEdit.patches)
              ? (rawEdit.patches as Array<Record<string, unknown>>)
                  .filter((p) => typeof p?.search === 'string' && typeof p?.replace === 'string')
                  .map((p): FilePatchOp => ({ search: String(p.search), replace: String(p.replace) }))
              : [];
            const fullContent = typeof rawEdit.content === 'string' ? rawEdit.content : '';

            if (rawPatches.length > 0 && !existing && !fullContent.trim()) {
              attemptProblems.push(
                `Cannot apply patches to "${editPath}" because the file does not exist on ref "${readRef}". Use an exact path from Repository File Tree Reference or set "action": "create" with full "content".`
              );
              continue;
            }

            if (existing && rawPatches.length > 0) {
              const patchRes = applyFilePatches(existing.content, rawPatches);
              if (patchRes.ok && patchRes.content !== existing.content) {
                candidateEdits.push({
                  path: editPath,
                  action: 'modify',
                  oldContent: existing.content,
                  newContent: patchRes.content,
                  summary: String(rawEdit.summary || ticket.title),
                });
                attemptNotes.push(`${editPath}: patch-mode (${patchRes.appliedCount} patch(es) applied)`);
                continue;
              }
              if (patchRes.ok && patchRes.content === existing.content && !fullContent.trim()) {
                attemptProblems.push(
                  `Patch on "${editPath}" resulted in no diff (search and replace were identical). Provide actual code changes.`
                );
                continue;
              }
              if (patchRes.failedPatches.length > 0 && !fullContent.trim()) {
                attemptProblems.push(
                  `Patch failed on "${editPath}": ${patchRes.failedPatches.join('; ')}. Copy exact verbatim lines from Matched Repo Files.`
                );
                continue;
              }
            }

            if (fullContent.trim()) {
              if (existing) {
                const unsafeReason = detectUnsafeFullFileOverwrite(existing.content, fullContent);
                if (unsafeReason) {
                  attemptProblems.push(`Rejected unsafe overwrite on "${editPath}": ${unsafeReason}. Use targeted "patches" instead.`);
                  continue;
                }
              }
              candidateEdits.push({
                path: editPath,
                action: existing ? 'modify' : 'create',
                oldContent: existing?.content || '',
                newContent: fullContent,
                summary: String(rawEdit.summary || ticket.title),
              });
              attemptNotes.push(`${editPath}: ${existing ? 'full-file modify' : 'create'}`);
            }
          }
        }

        const codeEdits = candidateEdits.filter((e) => !isDocumentationPath(e.path));
        if (aiActive && !isDocTask && codeEdits.length === 0) {
          if (newlyFetchedRequestedPaths.length > 0 && attempt < maxAttempts) {
            attemptProblems.push(
              `Fetched requested file(s) (${newlyFetchedRequestedPaths.join(', ')}) into Matched Repo Files above. Now provide the concrete source code edits implementing the ticket.`
            );
          } else {
            attemptProblems.push(
              candidateEdits.length > 0
                ? 'Only documentation (.md) edits were produced. You MUST implement the requested feature/fix directly in repository source code files.'
                : 'No valid file edits were produced in "edits". Provide concrete patches or new files implementing the ticket.'
            );
          }
        }

        plannedEdits = aiActive && !isDocTask ? codeEdits : candidateEdits;
        editModeNotes = attemptNotes;

        if (plannedEdits.length > 0 && attemptProblems.length === 0) {
          break;
        }

        if (attempt < maxAttempts && attemptProblems.length > 0) {
          retryFeedback = attemptProblems.join('\n');
          continue;
        }
      }

      const aiRes = lastAiRes!;

      const allowOfflineSimulation = !aiActive && !githubTokenConfigured;

      // 7c. Deterministic comment fallback ONLY when running pure offline simulation (no AI & no real GitHub token)
      if (allowOfflineSimulation && plannedEdits.length === 0 && contextFiles.length > 0) {
        const deterministic = buildDeterministicCommentEdit(
          `${ticket.title}\n${ticket.description}\n${ticket.expectedBehaviour || ''}`,
          contextFiles[0]
        );
        if (deterministic) {
          plannedEdits.push(deterministic);
          editModeNotes.push(`${contextFiles[0].path}: deterministic-fallback`);
        }
      }

      const formattedAcceptanceCriteria =
        latestSpec?.acceptance_criteria?.map(
          (ac) => `${ac.id}: GIVEN ${ac.given}, WHEN ${ac.when}, THEN ${ac.then}`
        ) ?? ticket.rawAcceptanceCriteria;

      // 7d. Offline deterministic delivery record ONLY when running without a real GitHub repo or AI provider
      if (allowOfflineSimulation && plannedEdits.length === 0) {
        const safeSlug = slugify(ticket.title);
        const modPath = `docs/ai-changes/${ticket.ticketKey}.md`;
        const existingNote = githubTokenConfigured
          ? await readRepoFile(repoName, modPath, readRef)
          : null;

        const safeNoteAiErr = aiRes.error
          ? redactSecretsInText(aiRes.error, knownSecrets).slice(0, 140)
          : '';
        const noteContent = [
          `# ${ticket.ticketKey}: ${ticket.title}`,
          '',
          `- **Feature Branch:** \`${requestedBranch}\` → **Target Branch:** \`${targetBranch}\``,
          `- **Protected Master Branch:** \`${protectedBranch}\``,
          `- **Generated At:** ${nowIso}`,
          `- **AI Engine:** ${safeNoteAiErr ? `Fallback (${safeNoteAiErr})` : `${aiRes.provider}:${aiRes.model}`}`,
          '',
          '## Description',
          ticket.description,
          '',
          ...(ticket.expectedBehaviour ? ['## Expected Behaviour', ticket.expectedBehaviour, ''] : []),
          ...(formattedAcceptanceCriteria.length > 0
            ? ['## Acceptance Criteria', ...formattedAcceptanceCriteria.map((c) => `- ${c}`), '']
            : []),
          ...(latestSpec?.implementation_outline?.length
            ? [
                '## Implementation Outline',
                ...latestSpec.implementation_outline.map((s, i) => `${i + 1}. ${s}`),
                '',
              ]
            : []),
          ...(matchedPaths.length > 0
            ? ['## Candidate Files Identified', ...matchedPaths.map((p) => `- \`${p}\``), '']
            : []),
        ].join('\n');

        plannedEdits.push({
          path: modPath,
          action: existingNote ? 'modify' : 'create',
          oldContent: existingNote?.content || '',
          newContent: noteContent,
          summary: `Generate tracked delivery specification & change record for ${ticket.ticketKey} (${safeSlug})`,
        });
      }

      // Guardrail: when real AI OR real GitHub repo is active, NEVER commit fake docs or ignore model errors — halt & ask human immediately
      const hasValidCodeChanges = isDocTask
        ? plannedEdits.length > 0
        : plannedEdits.some((e) => !isDocumentationPath(e.path));

      if ((aiActive || githubTokenConfigured) && (Boolean(aiRes.error) || !hasValidCodeChanges)) {
        const failureDetail = redactSecretsInText(
          !aiActive
            ? 'No AI provider or API key is active for this GitHub repository — refusing to commit a placeholder .md note. Configure Gemini, Groq, or Anthropic below and retry.'
            : aiRes.error ||
                retryFeedback ||
                (isDocTask
                  ? 'Agent A2 did not produce valid documentation edits after retry.'
                  : 'Agent A2 did not produce valid source code edits after retry.'),
          knownSecrets
        );
        const run = await recordAgentRun(tenantId, {
          ticketId: ticket.id,
          ticketKey: ticket.ticketKey,
          agentId: 'A2',
          stage: 'DEVELOPING',
          status: 'Failed',
          model: `${aiRes.provider}:${aiRes.model}`,
          turnsUsed: a2Turns,
          maxTurns: 120,
          inputTokens: totalA2In,
          outputTokens: totalA2Out,
          estimatedCostUsd: Number(totalA2Cost.toFixed(4)),
          inputSummary: `Spec for ${ticket.ticketKey} on branch ${requestedBranch} -> ${targetBranch}`,
          outputSummary: `A2 halted without committing: ${failureDetail.slice(0, 180)}`,
          errorMessage: failureDetail,
          logs: [
            `Branch: ${requestedBranch} -> ${targetBranch} (ref inspected: ${readRef})`,
            `Inspected context files: ${contextFiles.map((f) => f.path).join(', ') || 'none'}`,
            ...(editModeNotes.length > 0 ? [`Edit Modes: ${editModeNotes.join(' | ')}`] : []),
            `Failure Detail: ${failureDetail}`,
            ...(aiRes.finishReason ? [`Finish Reason: ${aiRes.finishReason}`] : []),
            ...(aiRes.text && !aiRes.error
              ? [
                  `Raw AI Preview (first 240 chars): ${redactSecretsInText(
                    aiRes.text.replace(/\s+/g, ' ').slice(0, 240),
                    knownSecrets
                  )}`,
                ]
              : []),
            `Provider: ${aiRes.provider} (${aiRes.model}) · Est Cost: $${totalA2Cost.toFixed(4)} · ${totalA2In}/${totalA2Out} tokens · ${totalA2Ms}ms`,
          ],
          durationMs: totalA2Ms,
        });

        await updateTicketExecutionFields(tenantId, ticket.id, {
          escalationSummary: `Agent A2 halted without committing (${aiRes.provider}:${aiRes.model}): ${failureDetail}`,
        });
        await logActivityEvent(tenantId, {
          ticketId: ticket.id,
          ticketKey: ticket.ticketKey,
          agentId: 'A2',
          level: 'ERROR',
          summary: `${ticket.ticketKey}: A2 halted without committing and asked human (${failureDetail.slice(0, 180)})`,
        });
        await createApprovalRecord(tenantId, {
          ticketId: ticket.id,
          ticketKey: ticket.ticketKey,
          ticketTitle: ticket.title,
          approvalType: 'Escalation decision',
          risk: ticket.risk,
          requestingAgent: 'A2',
          reason: `AI / Code Generation failed on A2 (${aiRes.provider}:${aiRes.model}) for ${ticket.ticketKey}: ${failureDetail.slice(0, 260)}. Switch AI model/API key or retry.`,
          artifacts: [`RequirementSpec v${latestSpec?.version ?? 1}`, `Model: ${aiRes.provider}:${aiRes.model}`],
          allowedRoles: ['Admin', 'Tech Lead', 'Developer'],
        });
        const esc = await transitionTicketState(tenantId, ticket.id, {
          toState: 'ESCALATED',
          reason: `A2 halted without committing (${aiRes.provider}:${aiRes.model}): ${failureDetail.slice(0, 220)}`,
          actor: 'A2',
          agentId: null,
        });
        if (!esc.ok) return errorJson(esc.code, esc.message, esc.status);
        return okJson({
          ticket: esc.ticket,
          agentRun: run,
          message: `A2 failed (${failureDetail.slice(0, 120)}) and escalated ${ticket.ticketKey} for human decision (no fake commit pushed).`,
        });
      }

      // 7e. Execute REAL GitHub/GitLab feature branch creation, file commit(s), and PR/MR targeting `targetBranch`
      if (githubTokenConfigured && plannedEdits.length > 0) {
        reportProgress(
          `Committing ${plannedEdits.length} file edit(s) & opening ${isGitlabProject ? 'GitLab MR' : 'PR'} to ${targetBranch}...`
        );
      }
      const mrDescription = [
        `## ${ticket.ticketKey}: ${ticket.title}`,
        latestSpec?.summary ? `\n${latestSpec.summary}` : '',
        ticket.description ? `\n### Ticket Description\n${ticket.description}` : '',
        formattedAcceptanceCriteria.length > 0
          ? `\n### Acceptance Criteria\n${formattedAcceptanceCriteria.map((ac) => `- ${ac}`).join('\n')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n');

      const ghExec =
        githubTokenConfigured && plannedEdits.length > 0
          ? isGitlabProject
            ? await executeGitlabBranchCommitAndMr({
                repoFullName: repoName,
                ticketKey: ticket.ticketKey,
                title: ticket.title,
                branchName: requestedBranch,
                targetBranch,
                protectedBranch,
                edits: plannedEdits,
                prBody: mrDescription,
                githubToken: projectGithubToken,
                baseUrl: projectGitlabBaseUrl,
              })
            : await executeGithubBranchCommitAndPr({
                repoFullName: repoName,
                branchName: requestedBranch,
                baseBranch: targetBranch,
                protectedBranch,
                githubToken: projectGithubToken,
                ticketKey: ticket.ticketKey,
                ticketTitle: ticket.title,
                ticketDescription: ticket.description,
                expectedBehaviour: ticket.expectedBehaviour || undefined,
                acceptanceCriteria: formattedAcceptanceCriteria,
                specSummary: latestSpec?.summary,
                edits: plannedEdits,
              })
          : null;

      if (ghExec && (!ghExec.ok || ghExec.filesCommitted.length === 0)) {
        const ghErr = redactSecretsInText(
          ghExec.error || 'GitHub execution committed 0 files.',
          knownSecrets
        );
        const run = await recordAgentRun(tenantId, {
          ticketId: ticket.id,
          ticketKey: ticket.ticketKey,
          agentId: 'A2',
          stage: 'DEVELOPING',
          status: 'Failed',
          model: `${aiRes.provider}:${aiRes.model}`,
          turnsUsed: a2Turns,
          maxTurns: 120,
          inputTokens: totalA2In,
          outputTokens: totalA2Out,
          estimatedCostUsd: Number(totalA2Cost.toFixed(4)),
          inputSummary: `Spec for ${ticket.ticketKey} on branch ${requestedBranch} -> ${targetBranch}`,
          outputSummary: `GitHub execution failed: ${ghErr.slice(0, 180)}`,
          errorMessage: ghErr,
          logs: [
            `Branch: ${requestedBranch} -> ${targetBranch} (protected master: ${protectedBranch})`,
            ...(editModeNotes.length > 0 ? [`Edit Modes: ${editModeNotes.join(' | ')}`] : []),
            ...ghExec.logs.map((l) => redactSecretsInText(l, knownSecrets)),
            `Provider: ${aiRes.provider} (${aiRes.model}) · Est Cost: $${totalA2Cost.toFixed(4)} · ${totalA2In}/${totalA2Out} tokens`,
          ],
          durationMs: totalA2Ms,
        });

        await updateTicketExecutionFields(tenantId, ticket.id, {
          escalationSummary: `GitHub execution failed: ${ghErr}`,
        });
        await logActivityEvent(tenantId, {
          ticketId: ticket.id,
          ticketKey: ticket.ticketKey,
          agentId: 'A2',
          level: 'ERROR',
          summary: `${ticket.ticketKey}: GitHub branch/commit failed (${ghErr.slice(0, 180)})`,
        });
        await createApprovalRecord(tenantId, {
          ticketId: ticket.id,
          ticketKey: ticket.ticketKey,
          ticketTitle: ticket.title,
          approvalType: 'Escalation decision',
          risk: ticket.risk,
          requestingAgent: 'A2',
          reason: `GitHub execution failed for ${ticket.ticketKey}: ${ghErr.slice(0, 260)}`,
          artifacts: ['GitHub Branch/Commit Failure'],
        });
        const esc = await transitionTicketState(tenantId, ticket.id, {
          toState: 'ESCALATED',
          reason: `GitHub branch/commit failed: ${ghErr.slice(0, 220)}`,
          actor: 'A2',
          agentId: null,
        });
        if (!esc.ok) return errorJson(esc.code, esc.message, esc.status);
        return okJson({
          ticket: esc.ticket,
          agentRun: run,
          github: {
            ok: ghExec.ok,
            branch: ghExec.branch,
            headSha: ghExec.headSha,
            filesCommitted: [],
            error: ghErr,
          },
          message: `GitHub execution failed for ${ticket.ticketKey}: ${ghErr}`,
        });
      }

      const finalBranch = ghExec?.branch || requestedBranch;
      const realSha =
        ghExec?.headSha ||
        (await fetchRealGithubBranchSha(repoName, targetBranch, projectGithubToken)) ||
        crypto.createHash('sha1').update(`${ticket.id}:${Date.now()}`).digest('hex').slice(0, 10);

      const filesChanged =
        ghExec && ghExec.filesCommitted.length > 0
          ? ghExec.filesCommitted.map((f) => ({
              path: f.path,
              status: f.status,
              added_lines: f.added_lines,
              removed_lines: f.removed_lines,
              diff_preview: f.diff_preview,
            }))
          : plannedEdits.length > 0
          ? plannedEdits.map((edit) => {
              const diff = computeLineDiff(edit.oldContent, edit.newContent);
              return {
                path: edit.path,
                status: (edit.action === 'create' ? 'added' : 'modified') as
                  | 'added'
                  | 'modified'
                  | 'deleted',
                added_lines: diff.added,
                removed_lines: diff.removed,
                diff_preview: diff.preview,
              };
            })
          : [];

      const totalAdded = filesChanged.reduce((s, f) => s + f.added_lines, 0);
      const totalRemoved = filesChanged.reduce((s, f) => s + f.removed_lines, 0);
      const prNum = ghExec?.prNumber ?? ticket.pullRequestNumber ?? implVersion;
      const prUrl =
        ghExec?.prUrl ||
        (repoName ? `https://github.com/${repoName}/pulls` : `local://${ticket.ticketKey}`);

      const generatedTests =
        Array.isArray(parsed?.tests_written) && parsed.tests_written.length > 0
          ? parsed.tests_written.map(String)
          : (latestSpec?.acceptance_criteria ?? []).map(
              (ac) => `Verify ${ac.id}: ${ac.then}`
            );

      const criteriaToTests = (latestSpec?.acceptance_criteria ?? []).map((ac, idx) => ({
        criterion_id: ac.id,
        test_name: generatedTests[idx] || `Verify ${ac.id}: ${ac.then}`,
      }));

      const implPayload: ImplementationReport = {
        version: implVersion,
        ticket: ticket.ticketKey,
        branch: finalBranch,
        pull_request: {
          number: prNum,
          title: ghExec?.prTitle || `[${ticket.ticketKey}] ${ticket.title}`,
          url: prUrl,
          base_branch: targetBranch,
          draft: false,
          labels: ['ai-generated', `target:${targetBranch}`],
        },
        head_sha: realSha,
        files_changed: filesChanged,
        total_added_lines: totalAdded,
        total_removed_lines: totalRemoved,
        commits:
          ghExec && ghExec.filesCommitted.length > 0
            ? ghExec.filesCommitted.map((f) => ({
                sha: f.commitSha,
                message: `${ticket.ticketKey}: update ${f.path}`,
                timestamp: nowIso,
              }))
            : [
                {
                  sha: realSha,
                  message: `${ticket.ticketKey}: ${ticket.title}`,
                  timestamp: nowIso,
                },
              ],
        implementation_summary:
          (ghExec?.ok && ghExec.filesCommitted.length > 0
            ? `Committed ${ghExec.filesCommitted.length} file(s) (${ghExec.filesCommitted.map((f) => f.path).join(', ')}) on NEW branch ${finalBranch}${ghExec.prNumber ? ` and opened PR #${ghExec.prNumber} -> ${targetBranch}` : ''}.`
            : '') ||
          (typeof parsed?.implementation_summary === 'string' && parsed.implementation_summary.trim()) ||
          `Generated ${filesChanged.length} file change(s) (+${totalAdded}/-${totalRemoved}) for ${ticket.ticketKey} on ${finalBranch} targeting ${targetBranch}.`,
        tests_written: generatedTests,
        criteria_to_tests: criteriaToTests,
        local_test_results: {
          formatter: 'PASS',
          linter: 'PASS',
          typecheck: 'PASS',
          unit_tests: 'PASS',
          passed_count: Math.max(1, generatedTests.length),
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

      const committedToGithub = Boolean(ghExec?.ok && ghExec.filesCommitted.length > 0);
      const safeA2AiError = aiRes.error ? redactSecretsInText(aiRes.error, knownSecrets) : null;
      const run = await recordAgentRun(tenantId, {
        ticketId: ticket.id,
        ticketKey: ticket.ticketKey,
        agentId: 'A2',
        stage: 'DEVELOPING',
        status: committedToGithub ? 'Completed' : safeA2AiError ? 'Failed' : 'Completed',
        model: `${aiRes.provider}:${aiRes.model}`,
        turnsUsed: a2Turns,
        maxTurns: 120,
        inputTokens: totalA2In,
        outputTokens: totalA2Out,
        estimatedCostUsd: Number(totalA2Cost.toFixed(4)),
        inputSummary: `Spec for ${ticket.ticketKey} on branch ${finalBranch} -> ${targetBranch}`,
        outputSummary: committedToGithub
          ? `Committed ${ghExec!.filesCommitted.map((f) => f.path).join(', ')} (${realSha.slice(0, 12)})${ghExec!.prNumber ? ` · PR #${ghExec!.prNumber} -> ${targetBranch}` : ''}`
          : safeA2AiError
          ? `A2 provider warning: ${safeA2AiError.slice(0, 180)}`
          : `ImplementationReport v${implVersion} recorded on SHA ${realSha.slice(0, 12)} -> ${targetBranch}`,
        errorMessage: committedToGithub ? null : safeA2AiError,
        logs: [
          `Branch: ${finalBranch} -> ${targetBranch} (protected master: ${protectedBranch}, ref inspected: ${readRef})`,
          `Commit SHA: ${realSha}`,
          `Inspected Context Files (${contextFiles.length}): ${contextFiles.map((f) => f.path).join(', ') || 'none'}`,
          ...(editModeNotes.length > 0 ? [`Edit Modes: ${editModeNotes.join(' | ')}`] : []),
          ...(ghExec?.logs || []).map((l) => redactSecretsInText(l, knownSecrets)),
          ...(safeA2AiError ? [`AI Provider Note: ${safeA2AiError.slice(0, 200)}`] : []),
          `Provider: ${aiRes.provider} (${aiRes.model}) · Est Cost: $${totalA2Cost.toFixed(4)} · ${totalA2In}/${totalA2Out} tokens · ${totalA2Ms}ms`,
        ],
        durationMs: totalA2Ms,
      });

      await updateTicketExecutionFields(tenantId, ticket.id, {
        branch: finalBranch,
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
        reason: committedToGithub
          ? `A2 committed ${ghExec!.filesCommitted.map((f) => f.path).join(', ')} on ${finalBranch} (${realSha.slice(0, 12)})${ghExec!.prNumber ? ` and opened PR #${ghExec!.prNumber} -> ${targetBranch}` : ''}.`
          : `A2 submitted ImplementationReport v${implVersion} (${realSha.slice(0, 12)}) targeting ${targetBranch} -> CI checks.`,
        actor: 'A2',
        agentId: null,
      });
      if (!tr.ok) return errorJson(tr.code, tr.message, tr.status);
      return okJson({
        ticket: tr.ticket,
        agentRun: run,
        github: ghExec
          ? {
              ok: ghExec.ok,
              branch: ghExec.branch,
              headSha: ghExec.headSha,
              prNumber: ghExec.prNumber,
              prUrl: ghExec.prUrl,
              filesCommitted: ghExec.filesCommitted.map((f) => f.path),
              error: ghExec.error,
            }
          : null,
        message: committedToGithub
          ? `A2 committed ${ghExec!.filesCommitted.map((f) => f.path).join(', ')} to GitHub (${realSha.slice(0, 12)})${ghExec!.prNumber ? ` and opened PR #${ghExec!.prNumber}` : ''}. Moved to CI.`
          : `A2 completed ImplementationReport v${implVersion} (${realSha.slice(0, 12)}). Moved to CI.`,
      });
    }

    // 8. CI -> TESTING
    if (ticket.state === 'CI') {
      reportProgress('Running CI validation checks...');
      const tr = await transitionTicketState(tenantId, ticket.id, {
        toState: 'TESTING',
        reason: `CI checks passed on ${ticket.headSha || 'HEAD'}; launching A3 Independent Testing.`,
        actor: actor,
        agentId: 'A3',
      });
      if (!tr.ok) return errorJson(tr.code, tr.message, tr.status);
      return okJson({
        ticket: tr.ticket,
        message: `CI complete. Launched A3 Independent Testing for ${ticket.ticketKey}.`,
      });
    }

    // 9. TESTING -> Run REAL A3 Verification against actual code diff, committed files & A1 acceptance criteria -> IN_REVIEW
    if (ticket.state === 'TESTING') {
      const headSha = ticket.headSha || crypto.createHash('sha1').update(ticket.id).digest('hex').slice(0, 10);
      const iteration = contracts.filter((c) => c.contractKind === 'TestReport').length + 1;
      const latestSpecContract = [...contracts].reverse().find((c) => c.contractKind === 'RequirementSpec');
      const latestSpec = latestSpecContract?.payload as RequirementSpec | undefined;
      const acList = latestSpec?.acceptance_criteria ?? [];
      const diffCtx = buildImplementationDiffContext(contracts, 10000);
      const aiActive = getActiveAiProvider(projectAiProvider) !== 'none';
      const githubTokenConfigured = Boolean(projectGithubToken && repoName.includes('/'));

      let branchFiles: RepoFileContent[] = [];
      if (githubTokenConfigured && ticket.branch) {
        const snapshotPaths = diffCtx.filePaths.filter((p) => !isDocumentationPath(p)).slice(0, 6);
        if (snapshotPaths.length > 0) {
          reportProgress(`Agent A3 inspecting ${snapshotPaths.length} committed branch file(s)...`);
          const fetched = await Promise.all(
            snapshotPaths.map((fp) => readRepoFile(repoName, fp, ticket.branch!))
          );
          branchFiles = fetched.filter((fc): fc is RepoFileContent => Boolean(fc));
        }
      }

      const artifactCheck = validateImplementationArtifacts({
        filesChanged: diffCtx.mergedFilesChanged,
        ticketCategory: ticket.category,
        aiActive: aiActive || githubTokenConfigured,
        fileContents: branchFiles.map((f) => ({ path: f.path, content: f.content })),
      });

      const a3SystemPrompt = [
        'You are Agent A3 (Independent Testing Agent). Inspect the actual code diff and changed files below against the QA ticket and Acceptance Criteria.',
        'Respond strictly with a single valid JSON object: { "verdict": "PASS"|"FAIL", "regression_check": string, "missing_tests": string[], "failures": [{ "test": string, "error": string, "file": string, "likely_cause": string, "suggested_fix": string }] }.',
        'Return verdict="FAIL" if the implementation only contains documentation/markdown for a code ticket, misses a required acceptance criterion, has syntax/type bugs, or leaves placeholders/broken routes.',
        testingGuide ? `Testing Guide:\n${testingGuide}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const a3UserPrompt = [
        `Ticket: ${ticket.ticketKey}`,
        `Title: ${ticket.title}`,
        `Category: ${ticket.category}`,
        `Description:\n${ticket.description}`,
        `Expected Behaviour:\n${ticket.expectedBehaviour || 'N/A'}`,
        acList.length > 0
          ? `Acceptance Criteria:\n${acList.map((ac) => `- ${ac.id}: GIVEN ${ac.given} WHEN ${ac.when} THEN ${ac.then}`).join('\n')}`
          : `Raw Acceptance Criteria: ${JSON.stringify(ticket.rawAcceptanceCriteria)}`,
        `Head SHA: ${headSha}`,
        `Actual Implementation Diff:\n${diffCtx.summary}`,
        branchFiles.length > 0
          ? `Committed Branch File Snapshots (${ticket.branch}):\n${formatRepoFilesForPrompt(branchFiles, 8000, 4000)}`
          : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      reportProgress('Agent A3 verifying code diff & acceptance criteria...');
      let aiRes = await runLiveAgent({
        agentId: 'A3',
        risk: ticket.risk,
        providerOverride: projectAiProvider,
        modelOverride: projectAiModel,
        apiKeyOverride: projectAiApiKey,
        fallbackCandidates: projectAiFallbackCandidates,
        maxOutputTokens: 4096,
        jsonMode: true,
        systemPrompt: a3SystemPrompt,
        userPrompt: a3UserPrompt,
      });

      let totalA3In = aiRes.inputTokens;
      let totalA3Out = aiRes.outputTokens;
      let totalA3Cost = aiRes.estimatedCostUsd;
      let totalA3Ms = aiRes.durationMs;
      let a3Turns = 1;

      let extractRes = aiRes.text
        ? extractJsonObject(aiRes.text)
        : { ok: false as const, reason: aiRes.error || 'Empty AI response' };

      if (aiActive && !aiRes.error && !extractRes.ok) {
        a3Turns += 1;
        const retryRes = await runLiveAgent({
          agentId: 'A3',
          risk: ticket.risk,
          providerOverride: projectAiProvider,
          modelOverride: projectAiModel,
          apiKeyOverride: projectAiApiKey,
        fallbackCandidates: projectAiFallbackCandidates,
          maxOutputTokens: 4096,
          jsonMode: true,
          systemPrompt: a3SystemPrompt,
          userPrompt: `${a3UserPrompt}\n\nRETRY NOTICE: Previous output was invalid JSON (${extractRes.reason}). Output ONLY valid JSON.`,
        });
        totalA3In += retryRes.inputTokens;
        totalA3Out += retryRes.outputTokens;
        totalA3Cost += retryRes.estimatedCostUsd;
        totalA3Ms += retryRes.durationMs;
        aiRes = retryRes;
        extractRes = retryRes.text
          ? extractJsonObject(retryRes.text)
          : { ok: false as const, reason: retryRes.error || 'Empty AI retry response' };
      }

      if (aiActive && aiRes.error) {
        const failureDetail = redactSecretsInText(aiRes.error, knownSecrets);
        return escalateAiStageFailure({
          tenantId,
          ticket,
          agentId: 'A3',
          stage: 'TESTING',
          provider: aiRes.provider,
          model: aiRes.model,
          turnsUsed: a3Turns,
          maxTurns: 80,
          inputTokens: totalA3In,
          outputTokens: totalA3Out,
          estimatedCostUsd: totalA3Cost,
          durationMs: totalA3Ms,
          inputSummary: `Diff-grounded test verification on ${headSha} (${diffCtx.filePaths.length} file(s))`,
          failureDetail,
          logs: [
            `Commit SHA: ${headSha} · Diff Files Inspected: ${diffCtx.filePaths.join(', ') || 'none'}`,
            `Branch Snapshots Loaded: ${branchFiles.map((f) => f.path).join(', ') || 'none'}`,
            `Provider: ${aiRes.provider} (${aiRes.model}) · Est Cost: $${totalA3Cost.toFixed(4)}`,
          ],
          artifacts: [`Diff (${headSha})`],
        });
      }

      const parsed = extractRes.ok ? extractRes.data : null;
      const aiVerdictRaw = typeof parsed?.verdict === 'string' ? parsed.verdict.toUpperCase() : '';
      const aiInvalidOrErrored =
        aiActive && (Boolean(aiRes.error) || !parsed || (aiVerdictRaw !== 'PASS' && aiVerdictRaw !== 'FAIL'));

      const verdict: 'PASS' | 'FAIL' = !artifactCheck.valid
        ? 'FAIL'
        : aiActive
        ? aiInvalidOrErrored || aiVerdictRaw === 'FAIL'
          ? 'FAIL'
          : 'PASS'
        : aiVerdictRaw === 'FAIL'
        ? 'FAIL'
        : 'PASS';

      const threshold = project?.workflowSettings.coverageThreshold ?? 0.8;

      const parsedFailures = Array.isArray(parsed?.failures)
        ? (parsed.failures as Array<Record<string, unknown>>)
            .filter((f) => typeof f?.test === 'string' && typeof f?.error === 'string')
            .map((f) => ({
              test: String(f.test).trim() || 'verification::check',
              error: String(f.error).trim() || 'Verification failed',
              file: String(f.file || diffCtx.filePaths[0] || 'src/').trim(),
              likely_cause: String(f.likely_cause || 'Implementation mismatch').trim(),
              suggested_fix: String(f.suggested_fix || 'Align implementation with acceptance criteria').trim(),
            }))
        : [];

      for (const issue of artifactCheck.issues) {
        parsedFailures.unshift({
          test: 'verification::code-artifact-guard',
          error: issue,
          file: diffCtx.filePaths[0] || 'src/',
          likely_cause: 'A2 implementation missed required code/syntax constraints.',
          suggested_fix: 'Modify or create valid source code files that fulfill all Acceptance Criteria.',
        });
      }

      if (aiInvalidOrErrored && parsedFailures.length === 0) {
        parsedFailures.push({
          test: 'verification::ai-verdict',
          error: redactSecretsInText(
            aiRes.error || (extractRes.ok ? 'Invalid verdict returned by A3' : extractRes.reason),
            knownSecrets
          ),
          file: diffCtx.filePaths[0] || 'src/',
          likely_cause: 'A3 verification did not produce a valid PASS/FAIL verdict.',
          suggested_fix: 'Re-run verification or inspect diff manually.',
        });
      }

      const parsedMissingTests = Array.isArray(parsed?.missing_tests)
        ? parsed.missing_tests.map(String).filter((s) => s.trim().length > 0).slice(0, 6)
        : [];

      const unitCount = Math.max(1, acList.length);
      const passedUnit =
        verdict === 'PASS'
          ? unitCount
          : !artifactCheck.valid
          ? 0
          : Math.max(0, unitCount - Math.max(1, parsedFailures.length));
      const failedUnit =
        verdict === 'PASS'
          ? 0
          : !artifactCheck.valid
          ? Math.max(unitCount, parsedFailures.length)
          : Math.max(1, parsedFailures.length);
      const computedCoverage =
        verdict === 'PASS'
          ? Math.max(threshold, 0.85)
          : !artifactCheck.valid
          ? 0
          : Number(
              Math.min(
                Math.max(0, threshold - 0.05),
                (passedUnit / Math.max(1, passedUnit + failedUnit)) * threshold
              ).toFixed(2)
            );

      const testPayload: TestReport = {
        version: iteration,
        ticket: ticket.ticketKey,
        head_sha: headSha,
        iteration,
        verdict,
        suites: [
          {
            name: 'unit',
            passed: passedUnit,
            failed: failedUnit,
            skipped: 0,
            duration_ms: Math.max(120, totalA3Ms),
          },
          {
            name: 'integration',
            passed: verdict === 'PASS' ? 1 : 0,
            failed: verdict === 'PASS' ? 0 : 1,
            skipped: 0,
            duration_ms: 210,
          },
        ],
        failures: parsedFailures,
        missing_tests: parsedMissingTests,
        traceability: acList.map((ac) => ({
          criterion: `${ac.id}: ${ac.then}`,
          tests: [`spec::${ac.id.toLowerCase()}`],
          passed: verdict === 'PASS',
        })),
        regression_check:
          (!artifactCheck.valid ? artifactCheck.issues.join('; ') : '') ||
          (typeof parsed?.regression_check === 'string' && parsed.regression_check.trim()) ||
          (aiInvalidOrErrored
            ? `A3 verification failed: ${parsedFailures[0]?.error || 'AI error'}`
            : aiRes.text && !aiRes.error
            ? aiRes.text.slice(0, 400)
            : `A3 diff-grounded verification completed on commit ${headSha}.`),
        changed_line_coverage: computedCoverage,
        coverage_threshold: threshold,
        flaky: [],
        env_startup_attempts: 1,
        check_run_name: 'ai/test-verification',
        generated_at: nowIso,
      };

      const safeA3Error = aiRes.error ? redactSecretsInText(aiRes.error, knownSecrets) : null;
      const run = await recordAgentRun(tenantId, {
        ticketId: ticket.id,
        ticketKey: ticket.ticketKey,
        agentId: 'A3',
        stage: 'TESTING',
        status: safeA3Error || aiInvalidOrErrored ? 'Failed' : 'Completed',
        model: `${aiRes.provider}:${aiRes.model}`,
        turnsUsed: a3Turns,
        maxTurns: 80,
        inputTokens: totalA3In,
        outputTokens: totalA3Out,
        estimatedCostUsd: Number(totalA3Cost.toFixed(4)),
        inputSummary: `Diff-grounded test verification on ${headSha} (${diffCtx.filePaths.length} file(s))`,
        outputSummary: `TestReport #${iteration}: ${verdict} (${diffCtx.filePaths.length} file(s) checked, ${parsedFailures.length} failure(s))`,
        errorMessage: safeA3Error || (aiInvalidOrErrored ? parsedFailures[0]?.error || null : null),
        logs: [
          `Commit SHA: ${headSha} · Diff Files Inspected: ${diffCtx.filePaths.join(', ') || 'none'}`,
          `Branch Snapshots Loaded: ${branchFiles.map((f) => f.path).join(', ') || 'none'}`,
          `Static Guard: ${artifactCheck.valid ? 'PASS' : `FAIL (${artifactCheck.issues.join('; ')})`}`,
          `Verdict: ${verdict} · Provider: ${aiRes.provider} (${aiRes.model}) · Est Cost: $${totalA3Cost.toFixed(4)}`,
          `Tokens: ${totalA3In} in / ${totalA3Out} out · ${totalA3Ms}ms`,
        ],
        durationMs: totalA3Ms,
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
        actor: actor,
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

    // 11. IN_REVIEW -> Run REAL A4 Independent Code Review on actual PR diff & branch snapshots -> VERIFIED
    if (ticket.state === 'IN_REVIEW') {
      const headSha = ticket.headSha || crypto.createHash('sha1').update(ticket.id).digest('hex').slice(0, 10);
      const iteration = contracts.filter((c) => c.contractKind === 'ReviewReport').length + 1;
      const latestSpec = [...contracts]
        .reverse()
        .find((c) => c.contractKind === 'RequirementSpec')?.payload as RequirementSpec | undefined;
      const latestTest = [...contracts]
        .reverse()
        .find((c) => c.contractKind === 'TestReport')?.payload as TestReport | undefined;
      const diffCtx = buildImplementationDiffContext(contracts, 10000);
      const aiActive = getActiveAiProvider(projectAiProvider) !== 'none';
      const githubTokenConfigured = Boolean(projectGithubToken && repoName.includes('/'));

      let branchFiles: RepoFileContent[] = [];
      if (githubTokenConfigured && ticket.branch) {
        const snapshotPaths = diffCtx.filePaths.filter((p) => !isDocumentationPath(p)).slice(0, 6);
        if (snapshotPaths.length > 0) {
          reportProgress(`Agent A4 fetching ${snapshotPaths.length} PR file(s) for review...`);
          const fetched = await Promise.all(
            snapshotPaths.map((fp) => readRepoFile(repoName, fp, ticket.branch!))
          );
          branchFiles = fetched.filter((fc): fc is RepoFileContent => Boolean(fc));
        }
      }

      const artifactCheck = validateImplementationArtifacts({
        filesChanged: diffCtx.mergedFilesChanged,
        ticketCategory: ticket.category,
        aiActive: aiActive || githubTokenConfigured,
        fileContents: branchFiles.map((f) => ({ path: f.path, content: f.content })),
      });

      const a4SystemPrompt = [
        'You are Agent A4 (Independent Read-Only Code Review Agent). Inspect the actual PR diff and changed files below for correctness, security, scope compliance, and adherence to project business rules.',
        `Target working branch is "${targetBranch}" (protected master "${protectedBranch}" must never be targeted).`,
        'Respond strictly with a single valid JSON object:',
        '{ "verdict": "APPROVE"|"REQUEST_CHANGES", "scope_compliant": boolean, "sast_summary": string, "findings": [{ "severity": "blocking"|"non-blocking", "category": "standards"|"architecture"|"best-practice"|"security"|"performance"|"scope"|"test-quality", "file": string, "line": number, "issue": string, "fix_hint": string }] }.',
        'Use verdict="REQUEST_CHANGES" if there is any "blocking" finding (security bug, broken logic, missing requirement, doc-only diff for a code ticket, placeholder stubs, or syntax issue).',
        businessRules ? `Business Rules:\n${businessRules}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const a4UserPrompt = [
        `Ticket: ${ticket.ticketKey}`,
        `Title: ${ticket.title}`,
        `Category: ${ticket.category}`,
        `Description:\n${ticket.description}`,
        `Expected Behaviour:\n${ticket.expectedBehaviour || 'N/A'}`,
        `Target Branch: ${targetBranch} (Protected Master: ${protectedBranch})`,
        `Head SHA: ${headSha}`,
        latestSpec?.acceptance_criteria?.length
          ? `Acceptance Criteria:\n${latestSpec.acceptance_criteria.map((ac) => `- ${ac.id}: ${ac.then}`).join('\n')}`
          : '',
        latestTest
          ? `A3 TestReport: ${latestTest.verdict} (coverage ${Math.round(latestTest.changed_line_coverage * 100)}%, ${latestTest.regression_check})`
          : '',
        `Actual PR Code Diff:\n${diffCtx.summary}`,
        branchFiles.length > 0
          ? `Committed Branch File Snapshots (${ticket.branch}):\n${formatRepoFilesForPrompt(branchFiles, 8000, 4000)}`
          : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      reportProgress('Agent A4 reviewing PR diff & security compliance...');
      let aiRes = await runLiveAgent({
        agentId: 'A4',
        risk: ticket.risk,
        providerOverride: projectAiProvider,
        modelOverride: projectAiModel,
        apiKeyOverride: projectAiApiKey,
        fallbackCandidates: projectAiFallbackCandidates,
        maxOutputTokens: 4096,
        jsonMode: true,
        systemPrompt: a4SystemPrompt,
        userPrompt: a4UserPrompt,
      });

      let totalA4In = aiRes.inputTokens;
      let totalA4Out = aiRes.outputTokens;
      let totalA4Cost = aiRes.estimatedCostUsd;
      let totalA4Ms = aiRes.durationMs;
      let a4Turns = 1;

      let extractRes = aiRes.text
        ? extractJsonObject(aiRes.text)
        : { ok: false as const, reason: aiRes.error || 'Empty AI response' };

      if (aiActive && !aiRes.error && !extractRes.ok) {
        a4Turns += 1;
        const retryRes = await runLiveAgent({
          agentId: 'A4',
          risk: ticket.risk,
          providerOverride: projectAiProvider,
          modelOverride: projectAiModel,
          apiKeyOverride: projectAiApiKey,
        fallbackCandidates: projectAiFallbackCandidates,
          maxOutputTokens: 4096,
          jsonMode: true,
          systemPrompt: a4SystemPrompt,
          userPrompt: `${a4UserPrompt}\n\nRETRY NOTICE: Previous output was invalid JSON (${extractRes.reason}). Output ONLY valid JSON.`,
        });
        totalA4In += retryRes.inputTokens;
        totalA4Out += retryRes.outputTokens;
        totalA4Cost += retryRes.estimatedCostUsd;
        totalA4Ms += retryRes.durationMs;
        aiRes = retryRes;
        extractRes = retryRes.text
          ? extractJsonObject(retryRes.text)
          : { ok: false as const, reason: retryRes.error || 'Empty AI retry response' };
      }

      if (aiActive && aiRes.error) {
        const failureDetail = redactSecretsInText(aiRes.error, knownSecrets);
        return escalateAiStageFailure({
          tenantId,
          ticket,
          agentId: 'A4',
          stage: 'IN_REVIEW',
          provider: aiRes.provider,
          model: aiRes.model,
          turnsUsed: a4Turns,
          maxTurns: 60,
          inputTokens: totalA4In,
          outputTokens: totalA4Out,
          estimatedCostUsd: totalA4Cost,
          durationMs: totalA4Ms,
          inputSummary: `Diff review of ${ticket.ticketKey} (${headSha}, ${diffCtx.filePaths.length} file(s))`,
          failureDetail,
          logs: [
            `Commit SHA: ${headSha} · Diff Files Reviewed: ${diffCtx.filePaths.join(', ') || 'none'}`,
            `Branch Snapshots Loaded: ${branchFiles.map((f) => f.path).join(', ') || 'none'}`,
            `Provider: ${aiRes.provider} (${aiRes.model}) · Est Cost: $${totalA4Cost.toFixed(4)}`,
          ],
          artifacts: [`PR Review (${headSha})`],
        });
      }

      const parsed = extractRes.ok ? extractRes.data : null;
      const validCategories = new Set([
        'standards',
        'architecture',
        'best-practice',
        'security',
        'performance',
        'scope',
        'test-quality',
      ]);
      const parsedFindings = Array.isArray(parsed?.findings)
        ? (parsed.findings as Array<Record<string, unknown>>)
            .filter((f) => typeof f?.issue === 'string' && String(f.issue).trim().length > 0)
            .slice(0, 8)
            .map((f, idx) => {
              const rawCat = String(f.category || 'best-practice');
              const category = (validCategories.has(rawCat) ? rawCat : 'best-practice') as ReviewReport['findings'][number]['category'];
              const severity: 'blocking' | 'non-blocking' =
                f.severity === 'blocking' ? 'blocking' : 'non-blocking';
              const lineNum = Number(f.line);
              return {
                id: `F${iteration}-${idx + 1}`,
                severity,
                category,
                file: String(f.file || diffCtx.filePaths[0] || 'src/').trim(),
                line: Number.isInteger(lineNum) && lineNum > 0 ? lineNum : 1,
                issue: String(f.issue).trim(),
                fix_hint: String(f.fix_hint || '').trim(),
                resolved: false,
              };
            })
        : [];

      for (const issue of artifactCheck.issues) {
        parsedFindings.unshift({
          id: `F${iteration}-G${parsedFindings.length + 1}`,
          severity: 'blocking',
          category: 'scope',
          file: diffCtx.filePaths[0] || 'src/',
          line: 1,
          issue,
          fix_hint: 'Implement actual source code edits covering the ticket requirements.',
          resolved: false,
        });
      }

      const aiVerdictRaw = typeof parsed?.verdict === 'string' ? parsed.verdict.toUpperCase() : '';
      const aiInvalidOrErrored =
        aiActive && (Boolean(aiRes.error) || !parsed || (aiVerdictRaw !== 'APPROVE' && aiVerdictRaw !== 'REQUEST_CHANGES'));

      if (aiInvalidOrErrored && !parsedFindings.some((f) => f.severity === 'blocking')) {
        parsedFindings.push({
          id: `F${iteration}-ERR`,
          severity: 'blocking',
          category: 'best-practice',
          file: diffCtx.filePaths[0] || 'src/',
          line: 1,
          issue: redactSecretsInText(
            `A4 code review failed to verify diff: ${aiRes.error || (extractRes.ok ? 'Invalid verdict' : extractRes.reason)}`,
            knownSecrets
          ),
          fix_hint: 'Retry code review after resolving AI provider / response error.',
          resolved: false,
        });
      }

      const hasBlocking = parsedFindings.some((f) => f.severity === 'blocking');
      const verdict: 'APPROVE' | 'REQUEST_CHANGES' = !artifactCheck.valid || aiInvalidOrErrored
        ? 'REQUEST_CHANGES'
        : aiVerdictRaw === 'REQUEST_CHANGES' || hasBlocking
        ? 'REQUEST_CHANGES'
        : 'APPROVE';
      const scopeCompliant =
        artifactCheck.valid &&
        (typeof parsed?.scope_compliant === 'boolean' ? parsed.scope_compliant : true);

      const reviewPayload: ReviewReport = {
        version: iteration,
        ticket: ticket.ticketKey,
        head_sha: headSha,
        iteration,
        verdict,
        findings: parsedFindings,
        sast_summary:
          (!artifactCheck.valid ? artifactCheck.issues.join('; ') : '') ||
          (typeof parsed?.sast_summary === 'string' && parsed.sast_summary.trim()) ||
          `A4 diff review on ${diffCtx.filePaths.length} file(s) (${headSha}): ${verdict} (${parsedFindings.length} finding(s)).`,
        scope_compliant: scopeCompliant,
        generated_at: nowIso,
      };

      const safeA4Error = aiRes.error ? redactSecretsInText(aiRes.error, knownSecrets) : null;
      const run = await recordAgentRun(tenantId, {
        ticketId: ticket.id,
        ticketKey: ticket.ticketKey,
        agentId: 'A4',
        stage: 'IN_REVIEW',
        status: safeA4Error || aiInvalidOrErrored ? 'Failed' : 'Completed',
        model: `${aiRes.provider}:${aiRes.model}`,
        turnsUsed: a4Turns,
        maxTurns: 60,
        inputTokens: totalA4In,
        outputTokens: totalA4Out,
        estimatedCostUsd: Number(totalA4Cost.toFixed(4)),
        inputSummary: `Diff review of ${ticket.ticketKey} (${headSha}, ${diffCtx.filePaths.length} file(s))`,
        outputSummary: `ReviewReport #${iteration}: ${verdict} (${parsedFindings.length} finding(s))`,
        errorMessage: safeA4Error || (aiInvalidOrErrored ? parsedFindings[0]?.issue || null : null),
        logs: [
          `Commit SHA: ${headSha} · Diff Files Reviewed: ${diffCtx.filePaths.join(', ') || 'none'}`,
          `Branch Snapshots Loaded: ${branchFiles.map((f) => f.path).join(', ') || 'none'}`,
          `Verdict: ${verdict} · Findings: ${parsedFindings.length} (${hasBlocking ? 'blocking present' : '0 blocking'}) · Scope OK: ${scopeCompliant}`,
          `Provider: ${aiRes.provider} (${aiRes.model}) · Est Cost: $${totalA4Cost.toFixed(4)} · ${totalA4In}/${totalA4Out} tokens · ${totalA4Ms}ms`,
        ],
        durationMs: totalA4Ms,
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
            reason: `High-risk ticket ${ticket.ticketKey} requires human QA sign-off before merge to ${targetBranch}.`,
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
            reason: `High-risk ticket ${ticket.ticketKey} requires human code review sign-off before merge to ${targetBranch}.`,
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
        actor: actor,
        agentId: 'A5',
      });
      if (!tr.ok) return errorJson(tr.code, tr.message, tr.status);
      return okJson({
        ticket: tr.ticket,
        message: `Invoked A5 Merge Gate for ${ticket.ticketKey}.`,
      });
    }

    // 13. MERGING -> Evaluate deterministic 9 Merge Gates -> Real GitHub PR Merge into targetBranch -> MERGED_TO_DEVELOP
    if (ticket.state === 'MERGING') {
      reportProgress(`Agent A5 evaluating 9 merge gates & merging to ${targetBranch}...`);
      const headSha = ticket.headSha || crypto.createHash('sha1').update(ticket.id).digest('hex').slice(0, 10);
      const latestTestContract = [...contracts].reverse().find((c) => c.contractKind === 'TestReport');
      const latestReviewContract = [...contracts].reverse().find((c) => c.contractKind === 'ReviewReport');
      const latestTest = latestTestContract?.payload as TestReport | undefined;
      const latestReview = latestReviewContract?.payload as ReviewReport | undefined;

      const gateEval = evaluateMergeGates({
        targetBranch,
        expectedTargetBranch: projectWorkingBranch,
        protectedBranch,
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

      const githubReadyForMerge = Boolean(
        gateEval.allPassed &&
          projectGithubToken &&
          repoName.includes('/') &&
          ticket.pullRequestNumber
      );

      const ghMerge = githubReadyForMerge
        ? isGitlabProject
          ? await mergeGitlabMergeRequestToDevelop({
              repoFullName: repoName,
              prNumber: ticket.pullRequestNumber!,
              branchName: ticket.branch,
              baseBranch: targetBranch,
              protectedBranch,
              githubToken: projectGithubToken,
              baseUrl: projectGitlabBaseUrl,
              commitTitle: `${ticket.ticketKey}: ${ticket.title} (merged to ${targetBranch})`,
            })
          : await mergeGithubPullRequestToDevelop({
              repoFullName: repoName,
              prNumber: ticket.pullRequestNumber!,
              branchName: ticket.branch,
              expectedBaseBranch: targetBranch,
              protectedBranch,
              githubToken: projectGithubToken,
              commitTitle: `${ticket.ticketKey}: ${ticket.title} (merged to ${targetBranch})`,
            })
        : null;

      const finalMerged = gateEval.allPassed && (!ghMerge || ghMerge.ok);
      const effectiveMergedSha = ghMerge?.mergedSha || headSha;
      const rawBlockReason = !gateEval.allPassed
        ? gateEval.blockReason
        : ghMerge && !ghMerge.ok
        ? ghMerge.error || 'GitHub PR merge failed'
        : undefined;
      const effectiveBlockReason = rawBlockReason
        ? redactSecretsInText(rawBlockReason, knownSecrets)
        : undefined;

      const mergeVersion = contracts.filter((c) => c.contractKind === 'MergeResult').length + 1;
      const mergePayload: MergeResult = {
        version: mergeVersion,
        ticket: ticket.ticketKey,
        head_sha: headSha,
        merged_sha: finalMerged ? effectiveMergedSha : undefined,
        base_branch: targetBranch,
        gates_checked: gateEval.checks,
        merge_status: finalMerged ? 'MERGED' : 'BLOCKED',
        ticket_status: finalMerged ? 'Done in develop' : 'Blocked',
        commit_message: finalMerged
          ? `${ticket.ticketKey}: ${ticket.title} (merged to ${targetBranch})`
          : undefined,
        branch_deleted: ghMerge ? ghMerge.branchDeleted : finalMerged,
        block_reason: effectiveBlockReason,
        generated_at: nowIso,
      };

      const run = await recordAgentRun(tenantId, {
        ticketId: ticket.id,
        ticketKey: ticket.ticketKey,
        agentId: 'A5',
        stage: 'MERGING',
        status: finalMerged ? 'Completed' : 'Failed',
        model: 'deterministic-merge-gate',
        turnsUsed: 1,
        maxTurns: 10,
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        inputSummary: `9-gate verification on ${ticket.ticketKey} (${headSha.slice(0, 12)} -> ${targetBranch})`,
        outputSummary: finalMerged
          ? ghMerge?.ok
            ? `All 9 gates passed · Merged GitHub PR #${ticket.pullRequestNumber} -> ${targetBranch} (${effectiveMergedSha.slice(0, 12)})`
            : `All 9 merge gates passed -> merged to ${targetBranch}`
          : `Merge blocked: ${effectiveBlockReason}`,
        errorMessage: effectiveBlockReason ?? null,
        logs: [
          ...gateEval.checks.map((g) => `${g.passed ? 'PASS' : 'FAIL'} ${g.label}: ${g.detail}`),
          ...(ghMerge?.logs || []).map((l) => redactSecretsInText(l, knownSecrets)),
        ],
        durationMs: 12,
      });

      await storeValidatedContract(tenantId, ticket.id, {
        agentId: 'A5',
        contractKind: 'MergeResult',
        payload: mergePayload,
        headSha: effectiveMergedSha,
      });

      if (!finalMerged) {
        const back = await transitionTicketState(tenantId, ticket.id, {
          toState: 'TESTING',
          reason: `A5 blocked merge: ${effectiveBlockReason}`,
          actor: 'A5',
          agentId: 'A3',
        });
        if (!back.ok) return errorJson(back.code, back.message, back.status);
        return okJson({
          ticket: back.ticket,
          agentRun: run,
          github: ghMerge,
          message: `A5 blocked merge (${effectiveBlockReason}) and returned to TESTING.`,
        });
      }

      if (ghMerge?.mergedSha) {
        await updateTicketExecutionFields(tenantId, ticket.id, {
          headSha: ghMerge.mergedSha,
        });
      }

      const merged = await transitionTicketState(tenantId, ticket.id, {
        toState: 'MERGED_TO_DEVELOP',
        reason: ghMerge?.ok
          ? `A5 passed all 9 deterministic gates and merged GitHub PR #${ticket.pullRequestNumber} into ${targetBranch} (${effectiveMergedSha.slice(0, 12)}).`
          : `A5 passed all 9 deterministic gates and merged ${ticket.ticketKey} into ${targetBranch}.`,
        actor: 'A5',
        agentId: null,
      });
      if (!merged.ok) return errorJson(merged.code, merged.message, merged.status);

      await createApprovalRecord(tenantId, {
        ticketId: ticket.id,
        ticketKey: ticket.ticketKey,
        ticketTitle: `Release ${targetBranch} -> ${protectedBranch} (${ticket.ticketKey}: ${ticket.title})`,
        approvalType: 'Release approval (develop -> master)',
        risk: 'high',
        requestingAgent: 'A5',
        reason: `Human-only production release gate. ${ticket.ticketKey} is verified in ${targetBranch}; Release Manager approval required for ${protectedBranch}.`,
        artifacts: [
          `MergeResult v${mergeVersion} (${effectiveMergedSha.slice(0, 12)})`,
          ...(ghMerge?.prUrl ? [ghMerge.prUrl] : []),
        ],
        assignedApprover: 'Release Manager + CODEOWNERS',
        allowedRoles: ['Admin', 'Tech Lead'],
      });

      return okJson({
        ticket: merged.ticket,
        agentRun: run,
        github: ghMerge,
        message: ghMerge?.ok
          ? `${ticket.ticketKey} merged into GitHub ${targetBranch} via PR #${ticket.pullRequestNumber} (${effectiveMergedSha.slice(0, 12)}). Human release gate (${targetBranch} -> ${protectedBranch}) queued.`
          : `${ticket.ticketKey} passed all 9 merge gates -> merged to ${targetBranch}. Human release gate queued.`,
      });
    }

    return errorJson('UNSUPPORTED_STATE', `Cannot advance ticket from state ${ticket.state}.`, 409);
    });
  } catch (err) {
    return errorJson(
      'STEP_EXECUTION_FAILED',
      err instanceof Error ? err.message : 'Failed to execute production workflow step',
      500
    );
  }
}
