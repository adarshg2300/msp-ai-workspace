'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  FileText,
  GitBranch,
  GitPullRequest,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Send,
  ShieldCheck,
  Square,
  StepForward,
  Workflow,
  X,
  XCircle,
} from 'lucide-react';
import { useWorkspace } from '@/hooks/useWorkspace';
import { useLiveExecutionTiming } from '@/hooks/useLiveExecutionTiming';
import { computeTaskProgress, type StageTrackStatus } from '@/lib/utils/taskProgress';
import { EscalationModelSwitchBox } from '@/components/workflow/EscalationModelSwitchBox';
import { cn, formatCurrency, formatDateTime, formatDurationMs, formatTimeShort } from '@/lib/utils/format';
import {
  EventLevelBadge,
  PriorityBadge,
  RiskBadge,
  WorkflowStateBadge,
} from '@/components/shared/StatusBadges';

type DrawerTab = 'track' | 'details' | 'logs';
type CheckFilter = 'all' | 'pass' | 'fail' | 'pending';

function StageStatusBadge({ status }: { status: StageTrackStatus }) {
  switch (status) {
    case 'PASS':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-800">
          <CheckCircle2 className="h-3 w-3" /> PASS
        </span>
      );
    case 'FAIL':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 font-mono text-[10px] font-bold text-rose-800">
          <XCircle className="h-3 w-3" /> FAIL
        </span>
      );
    case 'RUNNING':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-2 py-0.5 font-mono text-[10px] font-bold text-blue-800">
          <Loader2 className="h-3 w-3 animate-spin" /> RUNNING
        </span>
      );
    case 'ACTION':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-900">
          <AlertTriangle className="h-3 w-3" /> HUMAN ACTION
        </span>
      );
    case 'STOPPED':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 font-mono text-[10px] font-bold text-rose-700">
          <Square className="h-2.5 w-2.5 fill-current" /> STOPPED
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-neutral-100 px-2 py-0.5 font-mono text-[10px] font-semibold text-neutral-500">
          <Clock className="h-3 w-3" /> PENDING
        </span>
      );
  }
}

export function TaskTrackerDrawer() {
  const {
    state,
    prodActionLoading,
    tenantTickets,
    tenantProjects,
    tenantApprovals,
    tenantEvents,
    autoRun,
    trackerTicketId,
    closeTaskTracker,
    startAutoRun,
    pauseAutoRun,
    resumeAutoRun,
    runNextStep,
    stopWorkflow,
    selectActiveTicket,
    answerClarification,
    actOnApproval,
    refreshProdStatus,
  } = useWorkspace();

  const isProd = state.appMode === 'prod';

  const ticket = useMemo(
    () =>
      trackerTicketId
        ? tenantTickets.find((t) => t.id === trackerTicketId) ??
          state.tickets.find((t) => t.id === trackerTicketId) ??
          null
        : null,
    [trackerTicketId, tenantTickets, state.tickets]
  );

  const [activeTab, setActiveTab] = useState<DrawerTab>('track');
  const [checkFilter, setCheckFilter] = useState<CheckFilter>('all');
  const [expandedStages, setExpandedStages] = useState<Record<string, boolean>>({});
  const [clarificationAnswers, setClarificationAnswers] = useState<Record<string, string>>({});
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!trackerTicketId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeTaskTracker();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [trackerTicketId, closeTaskTracker]);

  const ticketApprovals = useMemo(
    () => (ticket ? tenantApprovals.filter((a) => a.ticketId === ticket.id) : []),
    [ticket, tenantApprovals]
  );

  const ticketProject = useMemo(
    () =>
      ticket
        ? tenantProjects.find((p) => p.id === ticket.projectId) ??
          state.projects.find((p) => p.id === ticket.projectId)
        : undefined,
    [ticket, tenantProjects, state.projects]
  );

  const pendingApprovals = useMemo(
    () => ticketApprovals.filter((a) => a.status === 'Pending'),
    [ticketApprovals]
  );

  const ticketEvents = useMemo(
    () => (ticket ? tenantEvents.filter((e) => e.ticketId === ticket.id).slice(0, 40) : []),
    [ticket, tenantEvents]
  );

  const progress = useMemo(
    () => (ticket ? computeTaskProgress(ticket, ticketApprovals, ticketProject) : null),
    [ticket, ticketApprovals, ticketProject]
  );

  const timing = useLiveExecutionTiming(ticket, autoRun);

  if (!trackerTicketId || !ticket || !progress) return null;

  const isThisAutoRunning = autoRun.ticketId === ticket.id && autoRun.status === 'running';
  const isThisPaused = autoRun.ticketId === ticket.id && autoRun.status === 'paused';
  const isThisWaitingHuman =
    (autoRun.ticketId === ticket.id && autoRun.status === 'waiting_human') || progress.isWaitingHuman;

  const latestSpec = ticket.requirementSpecs[ticket.requirementSpecs.length - 1];
  const latestTest = ticket.testReports[ticket.testReports.length - 1];
  const latestReview = ticket.reviewReports[ticket.reviewReports.length - 1];

  const toggleStage = (stageId: string) => {
    setExpandedStages((prev) => ({
      ...prev,
      [stageId]: !(prev[stageId] ?? isStageDefaultExpanded(stageId)),
    }));
  };

  const isStageDefaultExpanded = (stageId: string) => {
    const st = progress.stages.find((s) => s.id === stageId);
    if (!st) return false;
    return st.status === 'RUNNING' || st.status === 'FAIL' || st.status === 'ACTION';
  };

  const handleClarificationSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const res = answerClarification(ticket.id, clarificationAnswers);
    if (res.ok) setClarificationAnswers({});
  };

  return (
    <div
      data-testid="task-tracker-drawer"
      role="dialog"
      aria-modal="true"
      aria-label={`Human Task Tracker for ${ticket.key}`}
      className="fixed inset-0 z-50 flex justify-end"
    >
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-neutral-950/35 backdrop-blur-[1px] transition-opacity"
        onClick={closeTaskTracker}
      />

      {/* Slide-over Panel */}
      <aside className="relative z-10 flex h-full w-full max-w-2xl flex-col border-l border-neutral-200 bg-[#FAFAFA] shadow-2xl">
        {/* Top Sticky Header */}
        <div className="border-b border-neutral-200 bg-white px-5 py-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded bg-neutral-900 px-2 py-0.5 font-mono text-[11px] font-bold text-white">
                  {ticket.key}
                </span>
                <span
                  className={cn(
                    'rounded-full px-2 py-0.5 font-mono text-[10px] font-bold uppercase',
                    isProd ? 'bg-emerald-100 text-emerald-800' : 'bg-neutral-100 text-neutral-700'
                  )}
                >
                  {isProd ? 'PROD LIVE' : 'DEMO'}
                </span>
                <WorkflowStateBadge state={ticket.state} />
                <RiskBadge risk={ticket.risk} />
                <PriorityBadge priority={ticket.priority} />
              </div>
              <h2 className="mt-2 truncate text-base font-extrabold text-neutral-900">
                {ticket.title}
              </h2>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-neutral-500">
                <span className="font-mono">{ticket.repositoryName || 'No repository'}</span>
                <span>·</span>
                <span className="inline-flex items-center gap-1 font-mono text-emerald-700">
                  <GitBranch className="h-3 w-3" /> {ticket.branch || `${ticket.targetBranch || 'develop'} (target)`}
                </span>
                {ticket.pullRequestNumber && (
                  <>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1 font-mono text-blue-700">
                      <GitPullRequest className="h-3 w-3" /> PR #{ticket.pullRequestNumber}
                    </span>
                  </>
                )}
              </p>
            </div>
            <button
              type="button"
              data-testid="close-task-tracker-btn"
              onClick={closeTaskTracker}
              aria-label="Close task tracker"
              className="rounded-lg border border-neutral-200 p-1.5 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Live Execution Controls Bar */}
          <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-neutral-200 bg-neutral-50 p-2.5">
            <div className="flex items-center gap-2 text-xs">
              {isThisAutoRunning ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-600 px-2.5 py-1 font-mono text-[10px] font-bold text-white">
                  <Loader2 className="h-3 w-3 animate-spin" /> AUTO-RUNNING
                </span>
              ) : isThisWaitingHuman ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500 px-2.5 py-1 font-mono text-[10px] font-bold text-white">
                  <AlertTriangle className="h-3 w-3" /> WAITING HUMAN
                </span>
              ) : isThisPaused ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-2.5 py-1 font-mono text-[10px] font-bold text-amber-900">
                  <Pause className="h-3 w-3" /> PAUSED
                </span>
              ) : progress.isMerged ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-2.5 py-1 font-mono text-[10px] font-bold text-white">
                  <CheckCircle2 className="h-3 w-3" /> COMPLETED
                </span>
              ) : progress.isTerminal ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-600 px-2.5 py-1 font-mono text-[10px] font-bold text-white">
                  <Square className="h-2.5 w-2.5 fill-current" /> {ticket.state}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-neutral-200 px-2.5 py-1 font-mono text-[10px] font-bold text-neutral-700">
                  READY
                </span>
              )}
              <span className="text-[11px] font-medium text-neutral-600">
                Step {progress.currentStepNum}/{progress.totalSteps} · {progress.currentStageTitle}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {ticket.aiEligible && !progress.isTerminal && (
                <>
                  {isThisAutoRunning ? (
                    <button
                      type="button"
                      data-testid="tracker-pause-btn"
                      onClick={pauseAutoRun}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-white shadow-sm hover:bg-amber-600"
                    >
                      <Pause className="h-3.5 w-3.5" /> Pause
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid="tracker-start-btn"
                      disabled={isProd && prodActionLoading}
                      onClick={() =>
                        isThisPaused ? resumeAutoRun(ticket.id) : startAutoRun(ticket.id)
                      }
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
                    >
                      <Play className="h-3.5 w-3.5 fill-current" />
                      {isThisPaused ? 'Resume Auto' : 'Start Auto'}
                    </button>
                  )}

                  <button
                    type="button"
                    data-testid="tracker-step-btn"
                    disabled={isThisAutoRunning || (isProd && prodActionLoading)}
                    onClick={() => runNextStep(ticket.id)}
                    title="Execute 1 step manually"
                    className="inline-flex items-center gap-1 rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-100 disabled:opacity-40"
                  >
                    <StepForward className="h-3.5 w-3.5" /> 1 Step
                  </button>

                  <button
                    type="button"
                    data-testid="tracker-stop-btn"
                    disabled={isProd && prodActionLoading}
                    onClick={() => stopWorkflow(ticket.id)}
                    title="Stop task workflow"
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                  >
                    <Square className="h-3 w-3 fill-current" /> Stop
                  </button>
                </>
              )}

              {isProd && (
                <button
                  type="button"
                  onClick={() => void refreshProdStatus()}
                  title="Refresh live status from PostgreSQL"
                  className="rounded-lg border border-neutral-200 bg-white p-1.5 text-neutral-600 hover:bg-neutral-100"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', prodActionLoading && 'animate-spin')} />
                </button>
              )}
            </div>
          </div>

          {/* Drawer Navigation Tabs */}
          <div className="mt-3 flex items-center justify-between gap-2">
            <div className="inline-flex rounded-lg border border-neutral-200 bg-neutral-100 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setActiveTab('track')}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition',
                  activeTab === 'track'
                    ? 'bg-white text-neutral-900 shadow-sm'
                    : 'text-neutral-600 hover:text-neutral-900'
                )}
              >
                <ShieldCheck className="h-3.5 w-3.5" /> Track &amp; Pass/Fail
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('details')}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition',
                  activeTab === 'details'
                    ? 'bg-white text-neutral-900 shadow-sm'
                    : 'text-neutral-600 hover:text-neutral-900'
                )}
              >
                <FileText className="h-3.5 w-3.5" /> Task Details
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('logs')}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition',
                  activeTab === 'logs'
                    ? 'bg-white text-neutral-900 shadow-sm'
                    : 'text-neutral-600 hover:text-neutral-900'
                )}
              >
                <Activity className="h-3.5 w-3.5" /> Logs ({ticketEvents.length})
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <Link
                href="/workflow"
                onClick={() => {
                  selectActiveTicket(ticket.id);
                  closeTaskTracker();
                }}
                className="inline-flex items-center gap-1 rounded-md border border-neutral-200 bg-white px-2 py-1 text-[11px] font-semibold text-neutral-700 hover:bg-neutral-50"
              >
                <Workflow className="h-3 w-3" /> Pipeline
              </Link>
              <Link
                href={`/tasks/${ticket.id}`}
                onClick={closeTaskTracker}
                className="inline-flex items-center gap-1 rounded-md border border-neutral-200 bg-white px-2 py-1 text-[11px] font-semibold text-neutral-700 hover:bg-neutral-50"
              >
                Full Page <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Progress Overview Card (always visible on Track tab) */}
          {activeTab === 'track' && (
            <>
              <div className="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-neutral-900">
                    Live Execution Progress ({progress.percent}%)
                  </span>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-neutral-500">
                    {(isThisAutoRunning || timing.elapsedSec > 0) && (
                      <span className="inline-flex items-center gap-1 rounded bg-neutral-100 px-2 py-0.5 font-semibold text-neutral-700">
                        <Clock className="h-3 w-3 text-blue-600" />
                        {timing.elapsedLabel}
                        {isThisAutoRunning && timing.remainingLabel
                          ? ` · ${timing.remainingLabel}`
                          : ''}
                      </span>
                    )}
                    <span>
                      Loops {ticket.loopCount}/{ticket.maxLoops} · {formatCurrency(ticket.estimatedCostUsd)}
                    </span>
                  </div>
                </div>

                {/* 7-Stage Segmented Bar */}
                <div className="mt-2.5 grid grid-cols-7 gap-1.5">
                  {progress.stages.map((st) => (
                    <div key={st.id} className="space-y-1">
                      <div
                        title={`${st.stepNum}. ${st.title} (${st.status})`}
                        className={cn(
                          'h-2 rounded-full transition-all',
                          st.status === 'PASS'
                            ? 'bg-emerald-500'
                            : st.status === 'FAIL'
                            ? 'bg-rose-500'
                            : st.status === 'RUNNING'
                            ? 'bg-blue-500 animate-pulse'
                            : st.status === 'ACTION'
                            ? 'bg-amber-500'
                            : st.status === 'STOPPED'
                            ? 'bg-rose-300'
                            : 'bg-neutral-200'
                        )}
                      />
                      <div className="truncate text-center font-mono text-[9px] font-semibold text-neutral-500">
                        {st.id.toUpperCase()}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Pass / Fail / Pending Summary Pills */}
                <div className="mt-3.5 grid grid-cols-3 gap-2">
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-center">
                    <div className="font-mono text-base font-extrabold text-emerald-700">
                      {progress.passedChecks}
                    </div>
                    <div className="text-[10px] font-bold uppercase tracking-wide text-emerald-800">
                      Passed
                    </div>
                  </div>
                  <div className="rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-2 text-center">
                    <div className="font-mono text-base font-extrabold text-rose-700">
                      {progress.failedChecks}
                    </div>
                    <div className="text-[10px] font-bold uppercase tracking-wide text-rose-800">
                      Failed
                    </div>
                  </div>
                  <div className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-center">
                    <div className="font-mono text-base font-extrabold text-neutral-700">
                      {progress.pendingChecks}
                    </div>
                    <div className="text-[10px] font-bold uppercase tracking-wide text-neutral-600">
                      Pending / Active
                    </div>
                  </div>
                </div>

                {progress.hasFailure && progress.failureReason ? (
                  <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] font-medium text-rose-800">
                    <strong className="font-semibold">Failure / Escalation:</strong> {progress.failureReason}
                  </div>
                ) : (
                  timing.phaseText && (
                    <div className="mt-3 rounded-lg border border-blue-200 bg-blue-50/60 px-3 py-2 text-[11px] text-blue-900">
                      <strong className="font-semibold">Latest Status:</strong> {timing.phaseText}
                    </div>
                  )
                )}
              </div>

              {/* Inline Human Action: Clarification Questions (NEEDS_INFO) */}
              {ticket.state === 'NEEDS_INFO' && latestSpec && latestSpec.open_questions.length > 0 && (
                <div className="rounded-xl border-2 border-amber-300 bg-amber-50 p-4">
                  <div className="flex items-center gap-2 text-xs font-extrabold text-amber-950">
                    <AlertTriangle className="h-4 w-4 text-amber-600" />
                    Human Clarification Required (A1 Paused)
                  </div>
                  <p className="mt-1 text-[11px] text-amber-900">
                    Answer the questions below to automatically continue the pipeline.
                  </p>
                  <form onSubmit={handleClarificationSubmit} className="mt-3 space-y-2.5">
                    {latestSpec.open_questions.map((q) => (
                      <div key={q.id} className="rounded-lg border border-amber-200 bg-white p-2.5">
                        <label className="block text-[11px] font-bold text-neutral-900">
                          {q.number}. {q.question}
                        </label>
                        <input
                          type="text"
                          required
                          value={clarificationAnswers[q.id] ?? ''}
                          onChange={(e) =>
                            setClarificationAnswers((prev) => ({
                              ...prev,
                              [q.id]: e.target.value,
                            }))
                          }
                          placeholder="Type your answer..."
                          className="mt-1.5 w-full rounded-md border border-neutral-300 px-2.5 py-1.5 text-xs"
                        />
                      </div>
                    ))}
                    <button
                      type="submit"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-bold text-white hover:bg-amber-600"
                    >
                      <Send className="h-3.5 w-3.5" /> Submit Answers &amp; Continue
                    </button>
                  </form>
                </div>
              )}

              {/* Inline Human Action: Escalation Recovery & Pending Approvals */}
              {(ticket.state === 'ESCALATED' || pendingApprovals.length > 0) && (
                <div className="rounded-xl border-2 border-amber-300 bg-amber-50 p-4 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-extrabold text-amber-950">
                    <AlertTriangle className="h-4 w-4 text-amber-600" />
                    {ticket.state === 'ESCALATED'
                      ? 'Escalated — Switch AI Model / Key & Retry'
                      : `Pending Human Approval (${pendingApprovals.length})`}
                  </div>
                  {ticket.state === 'ESCALATED' && (
                    <EscalationModelSwitchBox
                      ticket={ticket}
                      project={ticketProject}
                      approval={pendingApprovals.find((a) => a.type === 'Escalation decision')}
                      compact
                    />
                  )}
                  {pendingApprovals.map((apr) => {
                    const isEscalationCard =
                      ticket.state === 'ESCALATED' && apr.type === 'Escalation decision';
                    return (
                      <div key={apr.id} className="rounded-lg border border-amber-200 bg-white p-3">
                        <div className="text-xs font-bold text-neutral-900">{apr.type}</div>
                        <p className="mt-0.5 text-[11px] text-neutral-600">{apr.reason}</p>
                        <div className="mt-2.5 flex flex-wrap items-center gap-2">
                          {!isEscalationCard && (
                            <button
                              type="button"
                              onClick={() =>
                                actOnApproval(apr.id, 'Approved', 'Approved via Human Task Tracker')
                              }
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
                            >
                              <Check className="h-3.5 w-3.5" /> Approve
                            </button>
                          )}
                          <input
                            type="text"
                            value={rejectReasons[apr.id] ?? ''}
                            onChange={(e) =>
                              setRejectReasons((prev) => ({ ...prev, [apr.id]: e.target.value }))
                            }
                            placeholder="Rejection reason..."
                            className="flex-1 rounded-lg border border-neutral-300 px-2.5 py-1.5 text-xs"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              actOnApproval(apr.id, 'Rejected', rejectReasons[apr.id] ?? '')
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100"
                          >
                            <XCircle className="h-3.5 w-3.5" /> Reject
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Filter Bar for Stage Checks */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-neutral-600">
                  Stage-by-Stage Tracking &amp; Checks
                </h3>
                <div className="inline-flex rounded-lg border border-neutral-200 bg-white p-0.5 text-[11px]">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'pass', label: `Pass (${progress.passedChecks})` },
                      { id: 'fail', label: `Fail (${progress.failedChecks})` },
                      { id: 'pending', label: `Pending (${progress.pendingChecks})` },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setCheckFilter(f.id)}
                      className={cn(
                        'rounded-md px-2 py-1 font-semibold transition',
                        checkFilter === f.id
                          ? 'bg-neutral-900 text-white'
                          : 'text-neutral-600 hover:text-neutral-900'
                      )}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Stage Accordion List */}
              <div className="space-y-2.5">
                {progress.stages.map((st) => {
                  const filteredChecks = st.checks.filter((c) => {
                    if (checkFilter === 'all') return true;
                    if (checkFilter === 'pass') return c.status === 'PASS';
                    if (checkFilter === 'fail') return c.status === 'FAIL';
                    return c.status === 'PENDING' || c.status === 'RUNNING';
                  });

                  if (checkFilter !== 'all' && filteredChecks.length === 0) return null;

                  const isOpen = expandedStages[st.id] ?? isStageDefaultExpanded(st.id);

                  return (
                    <div
                      key={st.id}
                      data-testid={`tracker-stage-${st.id}`}
                      className={cn(
                        'overflow-hidden rounded-xl border bg-white transition',
                        st.status === 'FAIL'
                          ? 'border-rose-300'
                          : st.status === 'ACTION'
                          ? 'border-amber-300'
                          : st.status === 'RUNNING'
                          ? 'border-blue-300 ring-1 ring-blue-100'
                          : st.status === 'PASS'
                          ? 'border-emerald-200'
                          : 'border-neutral-200'
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => toggleStage(st.id)}
                        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-neutral-50/70"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span
                            className={cn(
                              'flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-bold',
                              st.status === 'PASS'
                                ? 'bg-emerald-600 text-white'
                                : st.status === 'FAIL'
                                ? 'bg-rose-600 text-white'
                                : st.status === 'RUNNING'
                                ? 'bg-blue-600 text-white'
                                : st.status === 'ACTION'
                                ? 'bg-amber-500 text-white'
                                : 'bg-neutral-200 text-neutral-600'
                            )}
                          >
                            {st.status === 'PASS' ? (
                              <Check className="h-3.5 w-3.5 stroke-[2.5]" />
                            ) : (
                              st.stepNum
                            )}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-xs font-bold text-neutral-900">
                                {st.title}
                              </span>
                              <span className="font-mono text-[10px] text-neutral-400">
                                {st.agent}
                              </span>
                            </div>
                            <p className="truncate text-[11px] text-neutral-500">{st.summary}</p>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <StageStatusBadge status={st.status} />
                          {isOpen ? (
                            <ChevronDown className="h-4 w-4 text-neutral-400" />
                          ) : (
                            <ChevronRight className="h-4 w-4 text-neutral-400" />
                          )}
                        </div>
                      </button>

                      {isOpen && (
                        <div className="border-t border-neutral-100 bg-neutral-50/60 px-4 py-3 space-y-2">
                          {filteredChecks.map((check) => (
                            <div
                              key={check.id}
                              className="flex items-start justify-between gap-2 rounded-lg border border-neutral-200/80 bg-white px-3 py-2 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="font-semibold text-neutral-900">{check.label}</div>
                                <div className="mt-0.5 text-[11px] text-neutral-500">{check.detail}</div>
                              </div>
                              <span
                                className={cn(
                                  'shrink-0 rounded-full px-2 py-0.5 font-mono text-[10px] font-bold',
                                  check.status === 'PASS'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : check.status === 'FAIL'
                                    ? 'bg-rose-100 text-rose-800'
                                    : check.status === 'RUNNING'
                                    ? 'bg-blue-100 text-blue-800'
                                    : 'bg-neutral-100 text-neutral-500'
                                )}
                              >
                                {check.status}
                              </span>
                            </div>
                          ))}

                          {/* Show concrete test failures if A3 failed */}
                          {st.id === 'a3' && latestTest && latestTest.failures.length > 0 && (
                            <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 space-y-2">
                              <div className="text-[11px] font-extrabold text-rose-900">
                                Test Failures ({latestTest.failures.length})
                              </div>
                              {latestTest.failures.map((f, idx) => (
                                <div key={idx} className="rounded bg-white p-2 text-[11px] text-rose-950">
                                  <div className="font-mono font-bold">{f.test}</div>
                                  <div className="text-rose-700">{f.error}</div>
                                  <div className="mt-0.5 font-mono text-[10px] text-neutral-500">
                                    {f.file} · Fix: {f.suggested_fix}
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}

                          {/* Show concrete review findings if A4 has findings */}
                          {st.id === 'a4' && latestReview && latestReview.findings.length > 0 && (
                            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-2">
                              <div className="text-[11px] font-extrabold text-amber-950">
                                Review Findings ({latestReview.findings.length})
                              </div>
                              {latestReview.findings.map((f) => (
                                <div key={f.id} className="rounded bg-white p-2 text-[11px]">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-mono font-bold text-neutral-900">
                                      {f.file}:{f.line}
                                    </span>
                                    <span
                                      className={cn(
                                        'rounded px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase',
                                        f.severity === 'blocking'
                                          ? 'bg-rose-100 text-rose-800'
                                          : 'bg-amber-100 text-amber-800'
                                      )}
                                    >
                                      {f.severity}
                                    </span>
                                  </div>
                                  <p className="mt-0.5 text-neutral-700">{f.issue}</p>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {/* Tab 2: Full Human Task Details */}
          {activeTab === 'details' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-neutral-200 bg-white p-4">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-neutral-500">
                  Description
                </h3>
                <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-neutral-800">
                  {ticket.description}
                </p>

                {ticket.expectedBehaviour && (
                  <>
                    <h4 className="mt-4 text-xs font-extrabold uppercase tracking-wider text-neutral-500">
                      Expected Behaviour
                    </h4>
                    <p className="mt-1.5 text-xs leading-relaxed text-neutral-700">
                      {ticket.expectedBehaviour}
                    </p>
                  </>
                )}

                {ticket.rawAcceptanceCriteria.length > 0 && (
                  <>
                    <h4 className="mt-4 text-xs font-extrabold uppercase tracking-wider text-neutral-500">
                      Acceptance Criteria ({ticket.rawAcceptanceCriteria.length})
                    </h4>
                    <ul className="mt-1.5 space-y-1.5 text-xs text-neutral-800">
                      {ticket.rawAcceptanceCriteria.map((ac, i) => (
                        <li
                          key={i}
                          className="rounded-lg border border-neutral-100 bg-neutral-50 px-3 py-2"
                        >
                          <span className="mr-1.5 font-mono font-bold text-neutral-500">
                            AC{i + 1}:
                          </span>
                          {ac}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>

              <div className="rounded-xl border border-neutral-200 bg-white p-4">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-neutral-500">
                  Metadata &amp; Modules
                </h3>
                <dl className="mt-3 grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <dt className="text-[11px] text-neutral-500">Category</dt>
                    <dd className="font-semibold text-neutral-900">{ticket.category}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-neutral-500">Reporter</dt>
                    <dd className="font-semibold text-neutral-900">{ticket.reporter}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-neutral-500">Target Branch</dt>
                    <dd className="font-mono font-semibold text-emerald-700">
                      {ticket.targetBranch} (locked)
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-neutral-500">Commit SHA</dt>
                    <dd className="font-mono font-semibold text-neutral-900">
                      {ticket.headSha || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-neutral-500">Created</dt>
                    <dd className="text-neutral-800">{formatDateTime(ticket.createdAt)}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-neutral-500">Updated</dt>
                    <dd className="text-neutral-800">{formatDateTime(ticket.updatedAt)}</dd>
                  </div>
                </dl>
                {ticket.relevantModules.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {ticket.relevantModules.map((mod) => (
                      <span
                        key={mod}
                        className="rounded bg-neutral-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-neutral-700"
                      >
                        {mod}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Agent Runs History */}
              <div className="rounded-xl border border-neutral-200 bg-white p-4">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-neutral-500">
                  Agent Execution Runs ({ticket.agentRuns.length})
                </h3>
                {ticket.agentRuns.length === 0 ? (
                  <p className="mt-2 text-xs text-neutral-500">No agent runs recorded yet.</p>
                ) : (
                  <div className="mt-3 space-y-2">
                    {ticket.agentRuns.map((run) => (
                      <div
                        key={run.id}
                        className="rounded-lg border border-neutral-200 bg-neutral-50/70 p-2.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-bold text-neutral-900">
                            {run.agentId} · {run.stage}
                          </span>
                          <span
                            className={cn(
                              'rounded-full px-2 py-0.5 font-mono text-[10px] font-bold',
                              run.status === 'Completed'
                                ? 'bg-emerald-100 text-emerald-800'
                                : run.status === 'Failed' || run.status === 'Escalated' || run.status === 'Cancelled'
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-blue-100 text-blue-800'
                            )}
                          >
                            {run.status}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-neutral-700">{run.outputSummary}</p>
                        <div className="mt-1 flex flex-wrap gap-3 font-mono text-[10px] text-neutral-500">
                          <span>{run.model}</span>
                          <span>{formatDurationMs(run.durationMs)}</span>
                          <span>{formatCurrency(run.estimatedCostUsd)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Tab 3: Live Audit & Event Feed */}
          {activeTab === 'logs' && (
            <div className="rounded-xl border border-neutral-200 bg-white p-4">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-neutral-500">
                Live Execution Logs ({ticketEvents.length})
              </h3>
              {ticketEvents.length === 0 ? (
                <p className="mt-3 text-xs text-neutral-500">No events logged for this task yet.</p>
              ) : (
                <div className="mt-3 space-y-2">
                  {ticketEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="rounded-lg border border-neutral-200/80 bg-neutral-50/60 p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <EventLevelBadge level={ev.level} />
                          <span className="font-mono text-[10px] font-bold text-neutral-700">
                            {ev.agentId}
                          </span>
                        </div>
                        <span className="font-mono text-[10px] text-neutral-400">
                          {formatTimeShort(ev.timestamp)}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-neutral-800">{ev.summary}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
