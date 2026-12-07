'use client';

import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ArrowRightLeft,
  Bot,
  Box,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileCode2,
  FolderGit2,
  GitPullRequest,
  Inbox,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type { Project, Ticket, WorkflowState } from '@/domain/models/types';
import { AGENT_DEFINITIONS } from '@/lib/constants/agents';
import { STAGE_HINTS, SYSTEM_BADGE_STYLES } from '@/lib/constants/stageHints';
import { cn } from '@/lib/utils/format';

interface StepExecutionStoryboardProps {
  ticket: Ticket;
  project?: Project;
  stage: WorkflowState;
}

export function getNextStepDescriptor(ticket: Ticket): {
  buttonLabel: string;
  incomingCall: string;
  decisionSummary: string;
  isHumanWaiting: boolean;
  isTerminal: boolean;
} {
  switch (ticket.state) {
    case 'NEW':
      return {
        buttonLabel: 'Complete Step & Start A1 Analyst',
        incomingCall: 'Incoming Jira Webhook (jira:issue_created) with label ai-eligible received by FastAPI Gateway.',
        decisionSummary: 'Ticket is valid & AI-eligible → Orchestrator launches independent A1 Requirement Analysis Agent.',
        isHumanWaiting: false,
        isTerminal: false,
      };
    case 'ANALYZING':
      return {
        buttonLabel: 'Complete A1 Analysis & Move Next',
        incomingCall: `Orchestrator launched A1 container with ${ticket.key} + ${ticket.repositoryName}/CLAUDE.md.`,
        decisionSummary:
          'A1 validates clarity & risk → moves to NEEDS_INFO (if unclear), SPEC_APPROVAL (if high risk), ESCALATED (if prompt injection), or READY_FOR_DEV (if clear).',
        isHumanWaiting: false,
        isTerminal: false,
      };
    case 'NEEDS_INFO':
      return {
        buttonLabel: 'Waiting for Answers Above',
        incomingCall: 'A1 returned RequirementSpec with status="NEEDS_INFO" and numbered clarifying questions.',
        decisionSummary: 'Development (A2) is blocked → once you answer the questions above, A1 re-runs to generate Spec v2.',
        isHumanWaiting: true,
        isTerminal: false,
      };
    case 'SPEC_APPROVAL':
      return {
        buttonLabel: 'Waiting for Spec Approval Above',
        incomingCall: 'A1 classified this ticket as HIGH RISK (auth / payments / tenant isolation).',
        decisionSummary: 'Human approval required → click Approve above to unlock READY_FOR_DEV, or Reject to terminate safely.',
        isHumanWaiting: true,
        isTerminal: false,
      };
    case 'READY_FOR_DEV':
      return {
        buttonLabel: 'Acquire Module Locks & Launch A2 Developer',
        incomingCall: 'Validated RequirementSpec (status="READY") stored in Orchestrator database.',
        decisionSummary: 'No blocked-by tickets & module locks acquired → Orchestrator boots isolated A2 Development sandbox.',
        isHumanWaiting: false,
        isTerminal: false,
      };
    case 'DEVELOPING':
      return {
        buttonLabel: 'Complete A2 Coding & Open Draft PR to CI',
        incomingCall:
          ticket.loopCount > 0
            ? `Orchestrator passed failure/review feedback (Return Trip ${ticket.loopCount}/${ticket.maxLoops}) to a fresh A2 sandbox.`
            : 'Orchestrator passed approved RequirementSpec to A2 sandbox branched from latest develop.',
        decisionSummary: 'A2 writes code + unit tests, passes local checks, opens Draft PR → Orchestrator triggers automated CI.',
        isHumanWaiting: false,
        isTerminal: false,
      };
    case 'CI':
      return {
        buttonLabel: 'Complete CI Checks & Launch A3 Testing',
        incomingCall: `GitHub Actions triggered by PR #${ticket.pullRequestNumber ?? '—'} on commit ${ticket.headSha ?? '—'}.`,
        decisionSummary: 'Build, linter, Semgrep SAST, Trivy & gitleaks passed → Orchestrator ALWAYS runs A3 Testing BEFORE Code Review.',
        isHumanWaiting: false,
        isTerminal: false,
      };
    case 'TESTING':
      return {
        buttonLabel: 'Complete A3 Test Suites & Move Next',
        incomingCall: `Orchestrator launched isolated A3 Testing container with Spec + PR commit ${ticket.headSha ?? '—'}.`,
        decisionSummary: 'If all suites PASS → moves to A4 Code Review. If real failure → moves to TESTS_FAILED (never reviewed until fixed).',
        isHumanWaiting: false,
        isTerminal: false,
      };
    case 'TESTS_FAILED':
      return {
        buttonLabel:
          ticket.loopCount >= ticket.maxLoops
            ? 'Loop Cap 3/3 Reached → Escalate'
            : `Send Test Failure Back to A2 (Loop ${ticket.loopCount + 1}/${ticket.maxLoops})`,
        incomingCall: 'A3 Testing Agent returned TestReport verdict="FAIL" with exact error & likely cause.',
        decisionSummary:
          ticket.loopCount >= ticket.maxLoops
            ? 'Combined return-loop limit (3/3) reached → Orchestrator halts autonomous retries and ESCALATES to human lead.'
            : 'Under 3-loop cap → Orchestrator routes TestReport back to A2 Development to commit a fix and re-test.',
        isHumanWaiting: false,
        isTerminal: false,
      };
    case 'IN_REVIEW':
      return {
        buttonLabel: 'Complete A4 Code Review & Move Next',
        incomingCall: `A3 reported PASS on commit ${ticket.headSha ?? '—'} → Orchestrator launched independent A4 Code Review Agent.`,
        decisionSummary: 'If 0 blocking issues → VERIFIED. If blocking issue found → CHANGES_REQUESTED (back to A2, then re-tested).',
        isHumanWaiting: false,
        isTerminal: false,
      };
    case 'CHANGES_REQUESTED':
      return {
        buttonLabel:
          ticket.loopCount >= ticket.maxLoops
            ? 'Loop Cap 3/3 Reached → Escalate'
            : `Send Review Findings Back to A2 (Loop ${ticket.loopCount + 1}/${ticket.maxLoops})`,
        incomingCall: 'A4 Code Review returned verdict="REQUEST_CHANGES" with file:line findings (A4 never edits code).',
        decisionSummary: 'Orchestrator routes findings to A2 Development → new commit MUST pass CI + A3 Testing again before A4 re-reviews.',
        isHumanWaiting: false,
        isTerminal: false,
      };
    case 'VERIFIED':
      return {
        buttonLabel: 'Invoke A5 Deterministic Merge Gate',
        incomingCall: `Both A3 TestReport (PASS) and A4 ReviewReport (APPROVE) verified on commit ${ticket.headSha ?? '—'}.`,
        decisionSummary: 'All verification artifacts aligned → Orchestrator invokes deterministic A5 Merge Gatekeeper (develop only).',
        isHumanWaiting: false,
        isTerminal: false,
      };
    case 'MERGING':
      return {
        buttonLabel: 'Execute 9 Merge Gates & Squash-Merge to develop',
        incomingCall: `A5 Merge Script re-checking all 9 pre-merge conditions on PR #${ticket.pullRequestNumber ?? '—'} (SHA ${ticket.headSha ?? '—'}).`,
        decisionSummary:
          'If all 9 gates pass → squash-merges into develop & closes ticket. If SHA drifted → BLOCKS merge and returns to A3 Testing.',
        isHumanWaiting: false,
        isTerminal: false,
      };
    case 'MERGED_TO_DEVELOP':
      return {
        buttonLabel: 'Workflow Complete — Merged in develop',
        incomingCall: 'A5 squash-merged verified commit into develop, deleted feature branch, and updated Jira to Done in develop.',
        decisionSummary: 'End of autonomous pipeline! Production release (develop → master) is queued strictly for human release approval.',
        isHumanWaiting: false,
        isTerminal: true,
      };
    case 'ESCALATED':
      return {
        buttonLabel: 'Escalated — Act on Human Decision Above',
        incomingCall: 'Orchestrator halted autonomous loop (3/3 return cap or security/prompt-injection block).',
        decisionSummary: 'All work & diagnostics preserved. Approve recovery retry or hand off to human engineer above.',
        isHumanWaiting: true,
        isTerminal: false,
      };
    default:
      return {
        buttonLabel: `Workflow ${ticket.state}`,
        incomingCall: `Workflow reached ${ticket.state}.`,
        decisionSummary: 'Click Restart or choose another scenario to run again.',
        isHumanWaiting: false,
        isTerminal: true,
      };
  }
}

export function StepExecutionStoryboard({
  ticket,
  project,
  stage,
}: StepExecutionStoryboardProps) {
  const [showTechnicalDrawer, setShowTechnicalDrawer] = useState(false);

  const hint = STAGE_HINTS[stage];
  const agentMeta = hint.agentId ? AGENT_DEFINITIONS[hint.agentId] : null;
  const descriptor = getNextStepDescriptor(ticket);

  const latestSpec = ticket.requirementSpecs[ticket.requirementSpecs.length - 1];
  const latestImpl = ticket.implementationReports[ticket.implementationReports.length - 1];
  const latestTest = ticket.testReports[ticket.testReports.length - 1];
  const latestReview = ticket.reviewReports[ticket.reviewReports.length - 1];
  const latestMerge = ticket.mergeResults[ticket.mergeResults.length - 1];

  const activeJsonContract = (() => {
    if (['NEW', 'ANALYZING', 'NEEDS_INFO', 'SPEC_APPROVAL', 'READY_FOR_DEV'].includes(stage) && latestSpec) {
      return { name: `RequirementSpec v${latestSpec.version}`, payload: latestSpec };
    }
    if (['DEVELOPING', 'CI'].includes(stage) && latestImpl) {
      return { name: `ImplementationReport v${latestImpl.version}`, payload: latestImpl };
    }
    if (['TESTING', 'TESTS_FAILED'].includes(stage) && latestTest) {
      return { name: `TestReport #${latestTest.iteration}`, payload: latestTest };
    }
    if (['IN_REVIEW', 'CHANGES_REQUESTED', 'VERIFIED'].includes(stage) && latestReview) {
      return { name: `ReviewReport #${latestReview.iteration}`, payload: latestReview };
    }
    if (['MERGING', 'MERGED_TO_DEVELOP'].includes(stage) && latestMerge) {
      return { name: `MergeResult v${latestMerge.version}`, payload: latestMerge };
    }
    return null;
  })();

  return (
    <div
      data-testid="live-stage-guide"
      className="rounded-2xl border border-slate-200 bg-white p-5 shadow-card sm:p-6"
    >
      {/* Top Story Headline */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-ink-900 px-3 py-1 font-mono text-[11px] font-bold text-amber-400">
              STAGE: {stage}
            </span>
            <span className="rounded-full border border-slate-200 bg-surface-50 px-3 py-1 text-xs font-bold text-ink-800">
              {hint.actorLabel}
            </span>
            {agentMeta && (
              <span className="rounded-full border border-violet-200 bg-violet-50 px-2.5 py-1 font-mono text-[11px] font-bold text-violet-800">
                {agentMeta.model}
              </span>
            )}
          </div>
          <h2 className="mt-2.5 text-base font-extrabold tracking-tight text-ink-900 sm:text-lg">
            {hint.headline}
          </h2>
        </div>

        {/* Independence Pill */}
        <div className="inline-flex items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3.5 py-2 text-xs font-semibold text-indigo-950">
          <Box className="h-4 w-4 shrink-0 text-indigo-600" />
          <span>
            <strong>Independent Execution:</strong> Fresh context window — agents never call each other directly
          </span>
        </div>
      </div>

      {/* 3-Column Visual Execution Flow: 1. Trigger/Call -> 2. Independent Agent Work -> 3. Output & Next Decision */}
      <div className="mt-5 grid gap-4 lg:grid-cols-3">
        {/* COLUMN 1: INCOMING CALL & PROJECT CONTEXT */}
        <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-surface-50/80 p-4">
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-blue-600 font-mono text-xs font-extrabold text-white">
                1
              </span>
              <h3 className="text-xs font-extrabold uppercase tracking-wide text-ink-900">
                Incoming Call / Input
              </h3>
            </div>

            <div className="rounded-lg border border-blue-200 bg-white p-3 text-xs leading-relaxed text-ink-800">
              <div className="flex items-center gap-1.5 text-[11px] font-bold text-blue-800">
                <Inbox className="h-3.5 w-3.5" /> What Triggered This Step
              </div>
              <p className="mt-1">{descriptor.incomingCall}</p>
            </div>

            {/* Project Context Loaded */}
            <div className="rounded-lg border border-emerald-200 bg-white p-3 text-xs">
              <div className="flex items-center justify-between gap-1">
                <span className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-800">
                  <FolderGit2 className="h-3.5 w-3.5" /> Project Context Loaded
                </span>
                <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-700">
                  {project?.key ?? 'REPO'}
                </span>
              </div>
              <div className="mt-1 text-[11px] font-bold text-ink-900">
                {project?.name ?? ticket.repositoryName}
              </div>
              <p className="mt-1 line-clamp-3 text-[11px] leading-snug text-ink-600">
                {project?.contextPreview?.businessRules ??
                  'Loaded repo CLAUDE.md, module guides, business rules & testing guide.'}
              </p>
            </div>
          </div>

          {/* Systems / Tools Used Pills */}
          <div className="mt-3 border-t border-slate-200 pt-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-ink-500">
              Tools &amp; Services Called Here
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {hint.systemsUsed.map((sys) => (
                <span
                  key={`${sys.system}-${sys.shortLabel}`}
                  title={sys.detail}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[10px] font-bold',
                    SYSTEM_BADGE_STYLES[sys.system]
                  )}
                >
                  {sys.system}: {sys.shortLabel}
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* COLUMN 2: HOW THIS INDEPENDENT AGENT EXECUTES */}
        <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-surface-50/80 p-4">
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-violet-600 font-mono text-xs font-extrabold text-white">
                2
              </span>
              <h3 className="text-xs font-extrabold uppercase tracking-wide text-ink-900">
                How Agent Executes Independently
              </h3>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-3">
              <ol className="space-y-2 text-xs leading-snug text-ink-700">
                {hint.howItWorks.map((step, i) => (
                  <li key={i} className="flex items-start gap-2">
                    <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-amber-100 font-mono text-[10px] font-extrabold text-amber-900">
                      {i + 1}
                    </span>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
            </div>

            <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-2.5 text-[11px] leading-snug text-indigo-950">
              <div className="flex items-center gap-1 font-bold text-indigo-900">
                <Bot className="h-3.5 w-3.5 text-indigo-600" /> Why Independent?
              </div>
              <p className="mt-0.5">{hint.agentIsolationDetail}</p>
            </div>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2 border-t border-slate-200 pt-3 text-[11px]">
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-2">
              <div className="flex items-center gap-1 font-bold text-emerald-900">
                <ShieldCheck className="h-3 w-3 text-emerald-600" /> Owns
              </div>
              <p className="mt-0.5 line-clamp-2 text-emerald-950">{hint.responsibility}</p>
            </div>
            <div className="rounded-lg border border-red-200 bg-red-50/60 p-2">
              <div className="flex items-center gap-1 font-bold text-red-900">
                <XCircle className="h-3 w-3 text-red-600" /> Never Does
              </div>
              <p className="mt-0.5 line-clamp-2 text-red-950">{hint.neverDoes}</p>
            </div>
          </div>
        </div>

        {/* COLUMN 3: AGENT OUTPUT & NEXT ACTION DECISION */}
        <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-surface-50/80 p-4">
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-600 font-mono text-xs font-extrabold text-white">
                3
              </span>
              <h3 className="text-xs font-extrabold uppercase tracking-wide text-ink-900">
                Agent Response &amp; Next Decision
              </h3>
            </div>

            {/* Live Structured Output Card */}
            <div className="rounded-lg border border-slate-200 bg-white p-3 text-xs">
              {stage === 'ESCALATED' ? (
                <div className="space-y-1.5 text-red-900">
                  <div className="flex items-center gap-1.5 font-bold text-red-700">
                    <ShieldAlert className="h-4 w-4" /> Escalated / Blocked
                  </div>
                  <p className="text-[11px] leading-snug">
                    {ticket.escalationSummary || 'Autonomous execution stopped safely for human handoff.'}
                  </p>
                </div>
              ) : ['DEVELOPING', 'CI'].includes(stage) && latestImpl ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-900">
                      <GitPullRequest className="h-3 w-3" /> PR #{latestImpl.pull_request.number} → develop
                    </span>
                    <span className="font-mono text-[10px] font-bold text-emerald-700">
                      +{latestImpl.total_added_lines}
                    </span>
                    <span className="font-mono text-[10px] font-bold text-red-700">
                      -{latestImpl.total_removed_lines}
                    </span>
                  </div>
                  <p className="text-[11px] text-ink-700">{latestImpl.implementation_summary}</p>
                  <pre className="max-h-24 overflow-auto rounded bg-slate-900 p-2 font-mono text-[10px] text-emerald-300">
                    {latestImpl.files_changed[0]?.diff_preview}
                  </pre>
                </div>
              ) : ['TESTING', 'TESTS_FAILED'].includes(stage) && latestTest ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] font-bold">TestReport #{latestTest.iteration}</span>
                    <span
                      className={`rounded px-2 py-0.5 font-mono text-[10px] font-extrabold ${
                        latestTest.verdict === 'PASS' ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'
                      }`}
                    >
                      {latestTest.verdict}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 text-[10px]">
                    {latestTest.suites.map((s) => (
                      <div key={s.name} className="rounded bg-surface-50 px-2 py-1 font-mono">
                        <strong>{s.name}:</strong> {s.passed}✓ {s.failed > 0 ? `${s.failed}✗` : ''}
                      </div>
                    ))}
                  </div>
                  {latestTest.failures[0] && (
                    <div className="rounded border border-red-200 bg-red-50 p-2 text-[11px] text-red-900">
                      <div className="font-mono font-bold">{latestTest.failures[0].test}</div>
                      <div className="mt-0.5">Cause: {latestTest.failures[0].likely_cause}</div>
                    </div>
                  )}
                  {latestTest.flaky[0] && (
                    <div className="rounded border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-950">
                      Flaky test quarantined ({latestTest.flaky[0].quarantine_ticket}) — PR unblocked!
                    </div>
                  )}
                </div>
              ) : ['IN_REVIEW', 'CHANGES_REQUESTED', 'VERIFIED'].includes(stage) && latestReview ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] font-bold">ReviewReport #{latestReview.iteration}</span>
                    <span
                      className={`rounded px-2 py-0.5 font-mono text-[10px] font-extrabold ${
                        latestReview.verdict === 'APPROVE' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'
                      }`}
                    >
                      {latestReview.verdict}
                    </span>
                  </div>
                  {latestReview.findings[0] ? (
                    <div className="rounded border border-red-200 bg-red-50/70 p-2 text-[11px] text-red-950">
                      <div className="font-mono font-bold">
                        [{latestReview.findings[0].severity.toUpperCase()}] {latestReview.findings[0].file}:{latestReview.findings[0].line}
                      </div>
                      <div className="mt-0.5">{latestReview.findings[0].issue}</div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700">
                      <CheckCircle2 className="h-4 w-4" /> Approved with 0 blocking findings.
                    </div>
                  )}
                </div>
              ) : ['MERGING', 'MERGED_TO_DEVELOP'].includes(stage) && latestMerge ? (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] font-bold">9-Gate Verification</span>
                    <span
                      className={`rounded px-2 py-0.5 font-mono text-[10px] font-extrabold ${
                        latestMerge.merge_status === 'MERGED' ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'
                      }`}
                    >
                      {latestMerge.merge_status}
                    </span>
                  </div>
                  <div className="space-y-1 text-[10px]">
                    {latestMerge.gates_checked.slice(0, 5).map((g) => (
                      <div key={g.id} className="flex items-center gap-1.5">
                        {g.passed ? (
                          <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-600" />
                        ) : (
                          <XCircle className="h-3 w-3 shrink-0 text-red-600" />
                        )}
                        <span className="truncate">{g.label}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : latestSpec ? (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-blue-100 px-2 py-0.5 font-mono text-[10px] font-bold text-blue-900">
                      Spec v{latestSpec.version} · {latestSpec.status}
                    </span>
                    <span className="font-mono text-[10px] font-bold text-ink-700">
                      clarity {latestSpec.clarity_score}
                    </span>
                  </div>
                  <p className="line-clamp-3 text-[11px] text-ink-700">{latestSpec.summary}</p>
                  {latestSpec.open_questions.length > 0 && (
                    <div className="rounded bg-amber-50 p-2 text-[11px] font-semibold text-amber-900">
                      A1 posted {latestSpec.open_questions.length} clarifying questions — answer above to continue!
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex items-center gap-2 py-2 text-[11px] text-ink-500">
                  <Sparkles className="h-4 w-4 text-amber-500" />
                  <span>Click the yellow <strong>Next Step</strong> button above to execute this step and see the live output.</span>
                </div>
              )}
            </div>
          </div>

          {/* Decision Callout: Based on output -> Next action */}
          <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50/90 p-3 text-xs text-amber-950">
            <div className="flex items-center gap-1.5 text-[11px] font-extrabold text-amber-900">
              <ArrowRight className="h-3.5 w-3.5" />
              Next Action Based on Output
            </div>
            <p className="mt-1 text-[11px] leading-snug font-medium">{descriptor.decisionSummary}</p>
          </div>
        </div>
      </div>

      {/* Collapsible Technical Drawer: Real Production Replacement + Raw JSON Contract */}
      <div className="mt-4 border-t border-slate-100 pt-3">
        <button
          type="button"
          onClick={() => setShowTechnicalDrawer((o) => !o)}
          className="inline-flex items-center gap-1.5 text-xs font-bold text-ink-600 hover:text-ink-900"
        >
          <ArrowRightLeft className="h-3.5 w-3.5 text-amber-600" />
          <span>
            {showTechnicalDrawer ? 'Hide' : 'Show'} Real Production Replacement Guide &amp; Raw JSON Contract
          </span>
          {showTechnicalDrawer ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>

        {showTechnicalDrawer && (
          <div className="mt-3 grid gap-4 lg:grid-cols-2">
            {/* Real Production Replacement */}
            <div className="space-y-2 rounded-xl border border-slate-200 bg-surface-50 p-3.5 text-xs">
              <div className="font-extrabold text-ink-900">
                Demo Mode → Real Production Replacement
              </div>
              {hint.productionReplacement.map((swap, i) => (
                <div key={i} className="space-y-1 rounded-lg border border-slate-200 bg-white p-3 text-[11px]">
                  <div>
                    <strong className="text-amber-800">Demo Now:</strong>{' '}
                    <span className="font-mono text-ink-700">{swap.demoNow}</span>
                  </div>
                  <div>
                    <strong className="text-emerald-800">Real Prod:</strong>{' '}
                    <span className="font-mono font-semibold text-ink-900">{swap.realProduction}</span>
                  </div>
                  <div>
                    <strong className="text-blue-800">How to Replace:</strong>{' '}
                    <span className="text-ink-700">{swap.howToReplace}</span>
                  </div>
                </div>
              ))}
              <div className="flex items-start gap-1.5 rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 text-[11px] text-amber-950">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                <span>
                  <strong>Failure Policy:</strong> {hint.failureBehavior}
                </span>
              </div>
            </div>

            {/* Raw JSON Contract */}
            <div className="rounded-xl border border-slate-200 bg-surface-50 p-3.5 text-xs">
              <div className="flex items-center gap-1.5 font-extrabold text-ink-900">
                <FileCode2 className="h-3.5 w-3.5 text-blue-600" />
                {activeJsonContract
                  ? `Validated JSON Contract (${activeJsonContract.name})`
                  : 'Validated JSON Contract (Generated once agent completes)'}
              </div>
              <pre className="mt-2 max-h-56 overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-[10px] leading-relaxed text-emerald-300">
                {activeJsonContract
                  ? JSON.stringify(activeJsonContract.payload, null, 2)
                  : '// Click "Complete Step & Move Next" to see this agent write its validated JSON contract.'}
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
