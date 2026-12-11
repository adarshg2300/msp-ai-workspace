'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  GitBranch,
  GitPullRequest,
  Loader2,
  Lock,
  PanelRightOpen,
  Pause,
  Play,
  Send,
  ShieldAlert,
  Square,
  StepForward,
  XCircle,
} from 'lucide-react';
import type { WorkflowState } from '@/domain/models/types';
import { useWorkspace } from '@/hooks/useWorkspace';
import { useLiveExecutionTiming } from '@/hooks/useLiveExecutionTiming';
import { AGENT_DEFINITIONS } from '@/lib/constants/agents';
import { cn, formatCurrency, formatDateTime, formatDurationMs, formatTimeShort } from '@/lib/utils/format';
import { computeTaskProgress } from '@/lib/utils/taskProgress';
import { WorkflowGraph } from '@/components/workflow/WorkflowGraph';
import {
  EventLevelBadge,
  PriorityBadge,
  RiskBadge,
  WorkflowStateBadge,
} from '@/components/shared/StatusBadges';

const TABS = [
  'Overview',
  'Workflow',
  'Requirements',
  'Agent Activity',
  'Code Changes',
  'Testing',
  'Code Review',
  'Pull Request',
  'Audit History',
] as const;

type TabName = (typeof TABS)[number];

export function TaskDetailView() {
  const params = useParams();
  const ticketId = typeof params?.id === 'string' ? params.id : '';
  const {
    state,
    prodActionLoading,
    tenantTickets,
    tenantProjects,
    tenantApprovals,
    tenantEvents,
    autoRun,
    startAutoRun,
    pauseAutoRun,
    resumeAutoRun,
    openTaskTracker,
    runNextStep,
    stopWorkflow,
    answerClarification,
    selectActiveTicket,
  } = useWorkspace();
  const isProd = state.appMode === 'prod';

  const ticket = useMemo(
    () => tenantTickets.find((t) => t.id === ticketId),
    [tenantTickets, ticketId]
  );

  const ticketProject = useMemo(
    () => (ticket ? tenantProjects.find((p) => p.id === ticket.projectId) : undefined),
    [ticket, tenantProjects]
  );
  const protectedBranch = ticketProject?.integrationConfig?.protectedBranch || 'master';

  const [activeTab, setActiveTab] = useState<TabName>('Overview');
  const [selectedStage, setSelectedStage] = useState<WorkflowState>(ticket?.state ?? 'NEW');
  const [expandedFiles, setExpandedFiles] = useState<Record<string, boolean>>({});
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const timing = useLiveExecutionTiming(ticket, autoRun);

  if (!ticket) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center shadow-card">
        <ShieldAlert className="mx-auto h-8 w-8 text-amber-500" />
        <h1 className="mt-3 text-base font-bold text-ink-900">
          {isProd ? 'Ticket Not Found in PostgreSQL' : 'Ticket Not Found in Active Tenant'}
        </h1>
        <p className="mt-1 text-xs text-ink-600">
          {isProd
            ? 'This ticket does not exist in your live production workspace or was deleted.'
            : 'This ticket either does not exist or belongs to a different isolated MSP tenant namespace.'}
        </p>
        <Link
          href="/tasks"
          className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-4 py-2 text-xs font-bold text-ink-900"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Return to Tasks
        </Link>
      </div>
    );
  }

  const latestSpec = ticket.requirementSpecs[ticket.requirementSpecs.length - 1];
  const latestImpl = ticket.implementationReports[ticket.implementationReports.length - 1];
  const latestTest = ticket.testReports[ticket.testReports.length - 1];
  const latestReview = ticket.reviewReports[ticket.reviewReports.length - 1];
  const latestMerge = ticket.mergeResults[ticket.mergeResults.length - 1];
  const relatedEvents = tenantEvents.filter((e) => e.ticketId === ticket.id);
  const progress = computeTaskProgress(
    ticket,
    tenantApprovals.filter((a) => a.ticketId === ticket.id),
    ticketProject
  );
  const isRunning = autoRun.ticketId === ticket.id && autoRun.status === 'running';
  const isPaused = autoRun.ticketId === ticket.id && autoRun.status === 'paused';

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <Link
              href="/tasks"
              className="inline-flex items-center gap-1 text-xs font-semibold text-ink-500 hover:text-ink-900"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Back to Tasks
            </Link>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="font-mono text-base font-extrabold text-ink-900">{ticket.key}</span>
              <WorkflowStateBadge state={ticket.state} />
              <RiskBadge risk={ticket.risk} />
              <PriorityBadge priority={ticket.priority} />
              {isRunning && (
                <span className="inline-flex items-center gap-1 rounded-full bg-blue-600 px-2 py-0.5 font-mono text-[10px] font-bold text-white">
                  <Loader2 className="h-3 w-3 animate-spin" /> AUTO-RUNNING
                </span>
              )}
              {isPaused && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-900">
                  <Pause className="h-3 w-3" /> PAUSED
                </span>
              )}
              {(isRunning || timing.elapsedSec > 0) && (
                <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
                  <Clock className="h-3 w-3 text-blue-600" />
                  {timing.elapsedLabel}
                  {isRunning && timing.remainingLabel ? ` · ${timing.remainingLabel}` : ''}
                </span>
              )}
            </div>
            <h1 className="mt-1.5 text-xl font-extrabold text-ink-900">{ticket.title}</h1>
            <p className="mt-1 max-w-3xl text-xs text-ink-600">{ticket.description}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {ticket.aiEligible && !progress.isTerminal && (
              isRunning ? (
                <button
                  type="button"
                  onClick={pauseAutoRun}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-bold text-white hover:bg-amber-600"
                >
                  <Pause className="h-3.5 w-3.5" /> Pause Auto
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isProd && prodActionLoading}
                  onClick={() =>
                    isPaused ? resumeAutoRun(ticket.id) : startAutoRun(ticket.id)
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  {isPaused ? 'Resume Auto' : 'Start Auto'}
                </button>
              )
            )}
            {ticket.aiEligible && (
              <>
                <button
                  type="button"
                  disabled={progress.isTerminal || isRunning || (isProd && prodActionLoading)}
                  onClick={() => runNextStep(ticket.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 py-2 text-xs font-bold text-ink-900 hover:bg-amber-500 disabled:opacity-50"
                >
                  <StepForward className="h-3.5 w-3.5" />
                  {isProd && prodActionLoading ? 'Running...' : 'Run Next Step'}
                </button>
                <button
                  type="button"
                  disabled={isProd && prodActionLoading}
                  onClick={() => stopWorkflow(ticket.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-100 disabled:opacity-50"
                >
                  <Square className="h-3 w-3 fill-current" /> Stop
                </button>
                <Link
                  href="/workflow"
                  onClick={() => selectActiveTicket(ticket.id)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-ink-700 hover:bg-surface-50"
                >
                  Open in Live Pipeline
                </Link>
              </>
            )}
            <button
              type="button"
              onClick={() => openTaskTracker(ticket.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-bold text-blue-900 hover:bg-blue-100"
            >
              <PanelRightOpen className="h-3.5 w-3.5" /> Track Side UI
            </button>
          </div>
        </div>

        {/* Live Progress & Pass/Fail Strip */}
        <div className="mt-4 space-y-2 rounded-lg border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-[220px] flex-1 items-center gap-3">
              <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-200">
                <div
                  className={cn(
                    'h-full rounded-full transition-all duration-300',
                    progress.isMerged
                      ? 'bg-emerald-500'
                      : progress.hasFailure
                      ? 'bg-rose-500'
                      : 'bg-blue-600'
                  )}
                  style={{ width: `${Math.max(6, progress.percent)}%` }}
                />
              </div>
              <span className="font-mono text-[11px] font-bold text-ink-800">
                {progress.percent}% · Step {progress.currentStepNum}/{progress.totalSteps} ({progress.currentStageTitle})
              </span>
            </div>
            <div className="flex items-center gap-2 font-mono text-[11px]">
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-bold text-emerald-800">
                ✓ {progress.passedChecks} Pass
              </span>
              <span
                className={cn(
                  'rounded-full px-2 py-0.5 font-bold',
                  progress.failedChecks > 0
                    ? 'bg-rose-100 text-rose-800'
                    : 'bg-slate-200 text-slate-600'
                )}
              >
                ✕ {progress.failedChecks} Fail
              </span>
              <span className="rounded-full bg-slate-200 px-2 py-0.5 text-slate-700">
                {progress.pendingChecks} Pending
              </span>
            </div>
          </div>
          {progress.hasFailure && progress.failureReason ? (
            <div className="rounded border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-medium text-rose-800">
              {progress.failureReason}
            </div>
          ) : (
            timing.phaseText &&
            isRunning && (
              <div className="text-[11px] font-medium text-blue-800">{timing.phaseText}</div>
            )
          )}
        </div>

        {/* 9 Tabs Navigation */}
        <div
          role="tablist"
          aria-label="Ticket Detail Sections"
          className="mt-5 flex gap-1 overflow-x-auto border-t border-slate-200 pt-3"
        >
          {TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={activeTab === tab}
              data-testid={`task-tab-${tab.toLowerCase().replace(/\s+/g, '-')}`}
              onClick={() => setActiveTab(tab)}
              className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                activeTab === tab
                  ? 'bg-ink-900 text-white'
                  : 'text-ink-600 hover:bg-surface-100 hover:text-ink-900'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {/* Tab 1: Overview */}
      {activeTab === 'Overview' && (
        <div className="grid gap-5 lg:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card lg:col-span-2">
            <h2 className="text-sm font-bold text-ink-900">Ticket Metadata &amp; Lifecycle Summary</h2>
            <dl className="mt-4 grid gap-4 text-xs sm:grid-cols-2">
              <MetaField label="Ticket ID" value={ticket.key} mono />
              <MetaField label="Repository" value={ticket.repositoryName || 'Not assigned'} mono />
              <MetaField label="Current Branch" value={ticket.branch ?? 'Not branched yet'} mono />
              <MetaField label="Current Commit SHA" value={ticket.headSha ?? '—'} mono />
              <MetaField
                label="Target Branch"
                value={`${ticket.targetBranch || 'develop'} (${protectedBranch} protected)`}
                mono
              />
              <MetaField
                label="Current Agent"
                value={ticket.currentAgent ? `${ticket.currentAgent} — ${AGENT_DEFINITIONS[ticket.currentAgent].name}` : 'None (Idle / Complete)'}
              />
              <MetaField label="Started At" value={formatDateTime(ticket.startedAt)} />
              <MetaField label="Updated At" value={formatDateTime(ticket.updatedAt)} />
              <MetaField label="Return Loops" value={`${ticket.loopCount} / ${ticket.maxLoops} combined trips`} mono />
              <MetaField
                label={isProd ? 'Actual Usage Cost' : 'Estimated Usage Cost (Simulated)'}
                value={formatCurrency(ticket.estimatedCostUsd)}
                mono
              />
              <MetaField label="Reporter" value={ticket.reporter} />
              <MetaField label="Category" value={ticket.category} />
            </dl>
            {ticket.escalationSummary && (
              <div className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-900">
                <strong className="block">Escalation Summary:</strong>
                {ticket.escalationSummary}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card">
            <h2 className="text-sm font-bold text-ink-900">Expected Behaviour &amp; Scope</h2>
            <p className="mt-2 text-xs leading-relaxed text-ink-600">{ticket.expectedBehaviour}</p>
            <div className="mt-4">
              <div className="text-xs font-bold text-ink-800">Relevant Modules</div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {ticket.relevantModules.map((m) => (
                  <span key={m} className="rounded bg-surface-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-ink-700">
                    {m}
                  </span>
                ))}
              </div>
            </div>
            {ticket.outOfAutonomousScope && (
              <div className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                <strong>Out of Autonomous Scope:</strong> This category is excluded from autonomous first-release delivery.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 2: Workflow */}
      {activeTab === 'Workflow' && (
        <WorkflowGraph
          ticket={ticket}
          selectedStage={selectedStage}
          onSelectStage={setSelectedStage}
        />
      )}

      {/* Tab 3: Requirements */}
      {activeTab === 'Requirements' && (
        <div className="space-y-4">
          {ticket.state === 'NEEDS_INFO' && latestSpec && (
            <div className="rounded-xl border-2 border-amber-300 bg-amber-50/70 p-5">
              <h3 className="text-sm font-bold text-amber-950">Pending A1 Clarification Questions</h3>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  answerClarification(ticket.id, answers);
                }}
                className="mt-3 space-y-3"
              >
                {latestSpec.open_questions.map((q) => (
                  <div key={q.id} className="rounded-lg border border-amber-200 bg-white p-3">
                    <label className="block text-xs font-bold text-ink-900">
                      Q{q.number}. {q.question}
                    </label>
                    <input
                      type="text"
                      value={answers[q.id] ?? ''}
                      onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
                      placeholder="Provide answer..."
                      className="mt-1.5 w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                    />
                  </div>
                ))}
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-4 py-2 text-xs font-bold text-ink-900"
                >
                  <Send className="h-3.5 w-3.5" /> Submit Answers &amp; Re-run A1
                </button>
              </form>
            </div>
          )}

          {ticket.requirementSpecs.length === 0 ? (
            <EmptyTabState message="RequirementSpec has not been generated yet. Advance the workflow to run A1 Requirement Analysis Agent." />
          ) : (
            [...ticket.requirementSpecs].reverse().map((spec) => (
              <div key={spec.version} className="rounded-xl border border-slate-200 bg-white p-5 shadow-card">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                  <div>
                    <span className="font-mono text-xs font-extrabold text-blue-700">
                      RequirementSpec v{spec.version}
                    </span>
                    <span className="ml-2 rounded bg-surface-100 px-2 py-0.5 font-mono text-[11px] font-bold">
                      status: {spec.status}
                    </span>
                    <span className="ml-2 text-xs text-ink-600">
                      Clarity Score: <strong>{spec.clarity_score}</strong>
                    </span>
                  </div>
                  <RiskBadge risk={spec.risk} />
                </div>
                <p className="mt-3 text-xs text-ink-700">{spec.summary}</p>

                <div className="mt-4 grid gap-4 md:grid-cols-2">
                  <div>
                    <h4 className="text-xs font-bold text-ink-900">Acceptance Criteria (Given / When / Then)</h4>
                    <div className="mt-2 space-y-2">
                      {spec.acceptance_criteria.map((ac) => (
                        <div key={ac.id} className="rounded-lg border border-slate-200 bg-surface-50 p-3 text-xs">
                          <div className="font-mono font-bold text-blue-700">{ac.id}</div>
                          <div><strong>Given</strong> {ac.given}</div>
                          <div><strong>When</strong> {ac.when}</div>
                          <div><strong>Then</strong> {ac.then}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-3">
                    <div>
                      <h4 className="text-xs font-bold text-ink-900">Affected Files</h4>
                      <ul className="mt-1.5 space-y-1 text-xs text-ink-700">
                        {spec.affected.map((f) => (
                          <li key={f.path} className="font-mono text-[11px]">
                            • <strong>{f.path}</strong> — <span className="font-sans text-ink-500">{f.reason}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-ink-900">Test Plan</h4>
                      <ul className="mt-1 list-disc pl-4 text-xs text-ink-700">
                        {spec.test_plan.map((tp, i) => (
                          <li key={i}>{tp}</li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-ink-900">Out of Scope</h4>
                      <ul className="mt-1 list-disc pl-4 text-xs text-ink-600">
                        {spec.out_of_scope.map((o, i) => (
                          <li key={i}>{o}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Tab 4: Agent Activity */}
      {activeTab === 'Agent Activity' && (
        <div className="space-y-3">
          {ticket.agentRuns.length === 0 ? (
            <EmptyTabState message="No agent runs recorded for this ticket yet." />
          ) : (
            ticket.agentRuns.map((run) => (
              <div key={run.id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-card">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-ink-900 px-2 py-0.5 font-mono text-xs font-bold text-amber-400">
                      {run.agentId}
                    </span>
                    <span className="text-sm font-bold text-ink-900">
                      {AGENT_DEFINITIONS[run.agentId].name}
                    </span>
                    <span className="rounded border border-slate-200 bg-surface-50 px-2 py-0.5 text-[11px] font-semibold text-ink-700">
                      {run.status}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 font-mono text-[11px] text-ink-500">
                    <span>{run.model}</span>
                    <span>{formatDurationMs(run.durationMs)}</span>
                    <span>{formatCurrency(run.estimatedCostUsd)}</span>
                  </div>
                </div>
                <p className="mt-2 text-xs text-ink-700">
                  <strong>Output:</strong> {run.outputSummary ?? 'Running...'}
                </p>
                <div className="mt-2 rounded-lg bg-slate-900 p-3 font-mono text-[11px] text-slate-200">
                  {run.logs.map((l, i) => (
                    <div key={i}>• {l}</div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Tab 5: Code Changes */}
      {activeTab === 'Code Changes' && (
        <div className="space-y-4">
          {!latestImpl ? (
            <EmptyTabState message="No code changes generated yet. A2 Development Agent runs after READY_FOR_DEV." />
          ) : (
            <>
              <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-ink-900">
                      ImplementationReport v{latestImpl.version} · Branch{' '}
                      <code className="rounded bg-surface-100 px-1.5 py-0.5 font-mono text-xs">
                        {latestImpl.branch}
                      </code>
                    </h3>
                    <p className="mt-1 text-xs text-ink-600">{latestImpl.implementation_summary}</p>
                  </div>
                  <div className="flex items-center gap-2 font-mono text-xs">
                    <span className="rounded bg-emerald-50 px-2 py-1 font-bold text-emerald-700">
                      +{latestImpl.total_added_lines}
                    </span>
                    <span className="rounded bg-red-50 px-2 py-1 font-bold text-red-700">
                      -{latestImpl.total_removed_lines}
                    </span>
                    <span className="rounded border border-slate-200 bg-surface-50 px-2 py-1 text-ink-700">
                      Budget: {latestImpl.files_changed.length}/{latestImpl.diff_budget.files_limit} files
                    </span>
                  </div>
                </div>

                <div className="mt-4 space-y-2">
                  {latestImpl.files_changed.map((file) => {
                    const expanded = expandedFiles[file.path] ?? true;
                    return (
                      <div key={file.path} className="overflow-hidden rounded-lg border border-slate-200">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedFiles((prev) => ({ ...prev, [file.path]: !expanded }))
                          }
                          className="flex w-full items-center justify-between bg-surface-50 px-3 py-2 text-left text-xs font-semibold text-ink-900 hover:bg-surface-100"
                        >
                          <span className="flex items-center gap-2 font-mono">
                            {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                            {file.path}
                            <span className="rounded bg-white px-1.5 py-0.5 text-[10px] uppercase text-ink-500">
                              {file.status}
                            </span>
                          </span>
                          <span className="font-mono text-[11px]">
                            <span className="text-emerald-700">+{file.added_lines}</span>{' '}
                            <span className="text-red-700">-{file.removed_lines}</span>
                          </span>
                        </button>
                        {expanded && (
                          <pre className="overflow-x-auto bg-white p-3 font-mono text-[11px] leading-relaxed">
                            {file.diff_preview.split('\n').map((line, i) => (
                              <div
                                key={i}
                                className={
                                  line.startsWith('+')
                                    ? 'code-diff-add px-1'
                                    : line.startsWith('-')
                                    ? 'code-diff-remove px-1'
                                    : 'text-ink-700 px-1'
                                }
                              >
                                {line}
                              </div>
                            ))}
                          </pre>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Tab 6: Testing */}
      {activeTab === 'Testing' && (
        <div className="space-y-4">
          {ticket.testReports.length === 0 ? (
            <EmptyTabState message="No TestReport recorded yet. A3 Testing Agent executes after CI passes and before Code Review." />
          ) : (
            [...ticket.testReports].reverse().map((tr) => (
              <div key={`${tr.iteration}-${tr.head_sha}`} className="rounded-xl border border-slate-200 bg-white p-5 shadow-card">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                  <div>
                    <span className="text-sm font-bold text-ink-900">
                      TestReport #{tr.iteration} · Commit{' '}
                      <code className="font-mono text-xs">{tr.head_sha}</code>
                    </span>
                    <span className="ml-2 text-xs text-ink-500">
                      Changed-Line Coverage: <strong>{Math.round(tr.changed_line_coverage * 100)}%</strong> (threshold {Math.round(tr.coverage_threshold * 100)}%)
                    </span>
                  </div>
                  <span
                    className={`rounded-md px-2.5 py-1 font-mono text-xs font-extrabold ${
                      tr.verdict === 'PASS' ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'
                    }`}
                  >
                    {tr.verdict}
                  </span>
                </div>

                <div className="mt-4 grid gap-3 sm:grid-cols-4">
                  {tr.suites.map((s) => (
                    <div key={s.name} className="rounded-lg border border-slate-200 bg-surface-50 p-3">
                      <div className="text-[11px] font-bold uppercase text-ink-500">{s.name} suite</div>
                      <div className="mt-1 font-mono text-sm font-extrabold text-ink-900">
                        <span className="text-emerald-700">{s.passed} passed</span>
                        {s.failed > 0 && <span className="ml-2 text-red-600">{s.failed} failed</span>}
                      </div>
                    </div>
                  ))}
                </div>

                {tr.failures.length > 0 && (
                  <div className="mt-4 space-y-2">
                    <h4 className="text-xs font-bold text-red-800">Test Failures</h4>
                    {tr.failures.map((f, i) => (
                      <div key={i} className="rounded-lg border border-red-200 bg-red-50/70 p-3 text-xs">
                        <div className="font-mono font-bold text-red-900">{f.test}</div>
                        <div className="mt-1 font-mono text-[11px] text-red-800">{f.error}</div>
                        <div className="mt-1 text-ink-700">
                          <strong>Location:</strong> <code>{f.file}</code> · <strong>Likely cause:</strong> {f.likely_cause}
                        </div>
                        <div className="mt-0.5 text-ink-800">
                          <strong>Suggested fix:</strong> {f.suggested_fix}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {tr.flaky.length > 0 && (
                  <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                    <div className="font-bold">Flaky Tests Detected &amp; Isolated (Policy Applied)</div>
                    {tr.flaky.map((fl, i) => (
                      <div key={i} className="mt-1">
                        <code>{fl.test}</code> passed isolated rerun → marked flaky, quarantine ticket{' '}
                        <strong>{fl.quarantine_ticket}</strong> opened, PR not blocked.
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* Tab 7: Code Review */}
      {activeTab === 'Code Review' && (
        <div className="space-y-4">
          {ticket.reviewReports.length === 0 ? (
            <EmptyTabState message="No ReviewReport recorded yet. A4 Code Review Agent runs strictly after A3 Testing Agent reports PASS." />
          ) : (
            [...ticket.reviewReports].reverse().map((rr) => (
              <div key={`${rr.iteration}-${rr.head_sha}`} className="rounded-xl border border-slate-200 bg-white p-5 shadow-card">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                  <div>
                    <span className="text-sm font-bold text-ink-900">
                      ReviewReport #{rr.iteration} · Commit <code className="font-mono text-xs">{rr.head_sha}</code>
                    </span>
                    <div className="mt-0.5 text-xs text-ink-500">{rr.sast_summary}</div>
                  </div>
                  <span
                    className={`rounded-md px-2.5 py-1 font-mono text-xs font-extrabold ${
                      rr.verdict === 'APPROVE' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'
                    }`}
                  >
                    {rr.verdict}
                  </span>
                </div>

                {rr.findings.length === 0 ? (
                  <p className="mt-3 flex items-center gap-2 text-xs font-semibold text-emerald-700">
                    <CheckCircle2 className="h-4 w-4" /> Zero blocking or non-blocking findings. Coding standards, security, and test quality verified.
                  </p>
                ) : (
                  <div className="mt-3 space-y-2.5">
                    {rr.findings.map((f) => (
                      <div
                        key={f.id}
                        className={`rounded-lg border p-3 text-xs ${
                          f.severity === 'blocking'
                            ? 'border-red-200 bg-red-50/60'
                            : 'border-slate-200 bg-surface-50'
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-extrabold uppercase ${
                              f.severity === 'blocking'
                                ? 'bg-red-600 text-white'
                                : 'bg-slate-200 text-ink-700'
                            }`}
                          >
                            {f.severity}
                          </span>
                          <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-ink-600">
                            {f.category}
                          </span>
                          <span className="font-mono text-[11px] font-bold text-ink-900">
                            {f.file}:{f.line}
                          </span>
                        </div>
                        <p className="mt-1.5 font-medium text-ink-900">{f.issue}</p>
                        {f.fix_hint && (
                          <p className="mt-1 text-ink-600">
                            <strong>Suggested resolution:</strong> {f.fix_hint}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* Tab 8: Pull Request & A5 Merge Gate */}
      {activeTab === 'Pull Request' && (
        <div className="space-y-4">
          {!latestImpl ? (
            <EmptyTabState message="Pull Request has not been opened yet." />
          ) : (
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
                <div className="flex items-center gap-2.5">
                  <GitPullRequest className="h-5 w-5 text-emerald-600" />
                  <div>
                    <h3 className="text-sm font-extrabold text-ink-900">
                      PR #{latestImpl.pull_request.number} — {latestImpl.pull_request.title}
                    </h3>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[11px] text-ink-600">
                      <span>{latestImpl.branch}</span>
                      <span>→</span>
                      <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-bold text-emerald-800">
                        {latestImpl.pull_request.base_branch || ticket.targetBranch || 'develop'}
                      </span>
                      <span>· Head SHA: <strong>{ticket.headSha}</strong></span>
                    </div>
                  </div>
                </div>
                <span className="rounded-md border border-slate-200 bg-surface-50 px-2.5 py-1 text-xs font-bold text-ink-800">
                  PR Status: {ticket.pullRequestStatus ?? 'Draft'}
                </span>
              </div>

              {latestMerge && (
                <div className="mt-4">
                  <h4 className="text-xs font-bold uppercase tracking-wide text-ink-500">
                    A5 Deterministic Merge Gate Checklist ({latestMerge.merge_status})
                  </h4>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    {latestMerge.gates_checked.map((g) => (
                      <div
                        key={g.id}
                        className={`flex items-start gap-2 rounded-lg border p-2.5 text-xs ${
                          g.passed
                            ? 'border-emerald-200 bg-emerald-50/50'
                            : 'border-red-200 bg-red-50/60'
                        }`}
                      >
                        {g.passed ? (
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                        ) : (
                          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                        )}
                        <div>
                          <div className="font-bold text-ink-900">{g.label}</div>
                          <div className="text-[11px] text-ink-600">{g.detail}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="mt-4 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50/50 p-3 text-xs text-red-900">
                <Lock className="h-4 w-4 shrink-0 text-red-600" />
                <span>
                  <strong>Master Branch Protection:</strong> Even after A5 merges this PR into{' '}
                  <code>{latestImpl.pull_request.base_branch || ticket.targetBranch || 'develop'}</code>, releasing to{' '}
                  <code>{protectedBranch}</code> is physically blocked for all AI bots and requires human Release Manager + CODEOWNERS approval.
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab 9: Audit History */}
      {activeTab === 'Audit History' && (
        <div className="grid gap-5 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card">
            <h3 className="text-sm font-bold text-ink-900">State Machine Transitions</h3>
            <div className="mt-3 space-y-2.5">
              {ticket.transitions.map((tr) => (
                <div key={tr.id} className="rounded-lg border border-slate-200 bg-surface-50 p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-ink-900">
                      {tr.from ?? 'INIT'} → {tr.to}
                    </span>
                    <span className="font-mono text-[10px] text-ink-500">
                      {formatTimeShort(tr.timestamp)}
                    </span>
                  </div>
                  <p className="mt-1 text-ink-700">{tr.reason}</p>
                  <div className="mt-1 text-[10px] text-ink-500">
                    Actor: <strong>{tr.actor}</strong>
                    {tr.idempotencyKey && ` · Idempotency: ${tr.idempotencyKey}`}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card">
            <h3 className="text-sm font-bold text-ink-900">Linked Platform Events</h3>
            <div className="mt-3 space-y-2.5">
              {relatedEvents.map((ev) => (
                <div key={ev.id} className="rounded-lg border border-slate-200 bg-surface-50 p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <EventLevelBadge level={ev.level} />
                    <span className="font-mono text-[10px] text-ink-500">{formatTimeShort(ev.timestamp)}</span>
                  </div>
                  <p className="mt-1 font-medium text-ink-800">{ev.summary}</p>
                  {ev.technicalLog && (
                    <p className="mt-1 font-mono text-[10px] text-ink-500">{ev.technicalLog}</p>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function MetaField({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-lg border border-slate-100 bg-surface-50 p-2.5">
      <dt className="text-[11px] font-semibold text-ink-500">{label}</dt>
      <dd className={`mt-0.5 text-xs font-bold text-ink-900 ${mono ? 'font-mono' : ''}`}>{value}</dd>
    </div>
  );
}

function EmptyTabState({ message }: { message: string }) {
  return (
    <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-xs text-ink-500">
      <AlertTriangle className="mx-auto h-6 w-6 text-slate-400" />
      <p className="mt-2 font-semibold text-ink-700">{message}</p>
    </div>
  );
}
