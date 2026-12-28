'use client';

import React, { useMemo } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  PanelRightOpen,
  Pause,
  Play,
  Sparkles,
  Square,
  X,
  XCircle,
} from 'lucide-react';
import { useWorkspace } from '@/hooks/useWorkspace';
import { useLiveExecutionTiming } from '@/hooks/useLiveExecutionTiming';
import { resolveTaskExecutionPopupTicketId } from '@/lib/utils/taskExecutionPopup';
import { computeTaskProgress } from '@/lib/utils/taskProgress';
import { cn } from '@/lib/utils/format';
import { AppinventivIcon } from '@/components/shared/AppinventivBrand';

export function TaskExecutionPopup() {
  const {
    state,
    tenantTickets,
    tenantProjects,
    tenantApprovals,
    autoRun,
    trackerTicketId,
    taskCreatedPopup,
    dismissedPopupTicketId,
    startAutoRun,
    pauseAutoRun,
    resumeAutoRun,
    openTaskTracker,
    openClarificationModal,
    dismissTaskCreatedPopup,
  } = useWorkspace();

  const targetTicketId = resolveTaskExecutionPopupTicketId({
    taskCreatedTicketId: taskCreatedPopup?.ticketId,
    autoRunTicketId: autoRun.ticketId,
    autoRunStatus: autoRun.status,
    dismissedTicketId: dismissedPopupTicketId,
    trackerTicketId,
  });

  const ticket = useMemo(
    () =>
      targetTicketId
        ? tenantTickets.find((t) => t.id === targetTicketId) ??
          state.tickets.find((t) => t.id === targetTicketId) ??
          null
        : null,
    [targetTicketId, tenantTickets, state.tickets]
  );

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

  const progress = useMemo(
    () => (ticket ? computeTaskProgress(ticket, ticketApprovals, ticketProject) : null),
    [ticket, ticketApprovals, ticketProject]
  );

  const timing = useLiveExecutionTiming(ticket, autoRun);

  if (!targetTicketId || !ticket || !progress) return null;

  const isRunning = autoRun.ticketId === ticket.id && autoRun.status === 'running';
  const isPaused = autoRun.ticketId === ticket.id && autoRun.status === 'paused';
  const isWaitingHuman =
    (autoRun.ticketId === ticket.id && autoRun.status === 'waiting_human') ||
    progress.isWaitingHuman;
  const isCompleted =
    (autoRun.ticketId === ticket.id && autoRun.status === 'completed') || progress.isMerged;
  const isError = autoRun.ticketId === ticket.id && autoRun.status === 'error';

  const handleDismiss = () => {
    dismissTaskCreatedPopup(ticket.id);
  };

  return (
    <div
      data-testid="task-execution-popup"
      role="status"
      aria-live="polite"
      className="pointer-events-auto fixed bottom-5 left-5 z-40 w-[calc(100vw-2.5rem)] max-w-md overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-2xl ring-1 ring-black/5"
    >
      {/* Top Colored Accent Bar */}
      <div
        className={cn(
          'h-1.5 w-full transition-colors',
          isCompleted
            ? 'bg-emerald-500'
            : isError || progress.hasFailure
            ? 'bg-rose-500'
            : isWaitingHuman
            ? 'bg-amber-500'
            : isRunning
            ? 'bg-blue-600'
            : isPaused
            ? 'bg-amber-400'
            : 'bg-neutral-900'
        )}
      />

      <div className="p-4">
        {/* Header Row */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <AppinventivIcon size={20} className="rounded-md p-0.5 ring-[#0092FF]/20" />
              {isRunning ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-2 py-0.5 font-mono text-[10px] font-bold text-blue-800">
                  <Loader2 className="h-3 w-3 animate-spin" /> AUTO-RUNNING
                </span>
              ) : isCompleted ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-800">
                  <CheckCircle2 className="h-3 w-3" /> ALL STEPS PASSED
                </span>
              ) : isError || (progress.hasFailure && !isWaitingHuman) ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 font-mono text-[10px] font-bold text-rose-800">
                  <XCircle className="h-3 w-3" /> FAILED / BLOCKED
                </span>
              ) : isWaitingHuman ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-900">
                  <AlertTriangle className="h-3 w-3" /> {progress.hasFailure ? 'ESCALATED' : 'HUMAN ACTION NEEDED'}
                </span>
              ) : isPaused ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-900">
                  <Pause className="h-3 w-3" /> PAUSED
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-neutral-100 px-2 py-0.5 font-mono text-[10px] font-bold text-neutral-800">
                  <Sparkles className="h-3 w-3" /> TASK CREATED
                </span>
              )}
              <span className="font-mono text-[11px] font-extrabold text-neutral-900">
                {ticket.key}
              </span>
              <span className="font-mono text-[10px] text-neutral-500">
                Step {progress.currentStepNum}/{progress.totalSteps}
              </span>
              {(isRunning || timing.elapsedSec > 0) && (
                <span
                  data-testid="popup-live-timing"
                  className="inline-flex items-center gap-1 rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-neutral-700"
                >
                  <Clock className="h-2.5 w-2.5 text-blue-600" />
                  {timing.elapsedLabel}
                  {isRunning && timing.remainingLabel ? ` · ${timing.remainingLabel}` : ''}
                </span>
              )}
            </div>

            <div className="mt-1.5 truncate text-xs font-bold text-neutral-900">
              {ticket.key}: {ticket.title}
            </div>
          </div>

          <button
            type="button"
            data-testid="popup-dismiss-btn"
            onClick={handleDismiss}
            aria-label="Dismiss task popup"
            className="shrink-0 rounded-lg p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Visual 7-Stage Segmented Progress */}
        <div className="mt-3">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-semibold text-neutral-700">{progress.currentStageTitle}</span>
            <span className="font-mono font-bold text-neutral-900">{progress.percent}%</span>
          </div>
          <div className="mt-1.5 grid grid-cols-7 gap-1">
            {progress.stages.map((st) => (
              <div
                key={st.id}
                title={`${st.stepNum}. ${st.title} (${st.status})`}
                className={cn(
                  'h-1.5 rounded-full transition-all',
                  st.status === 'PASS'
                    ? 'bg-emerald-500'
                    : st.status === 'FAIL'
                    ? 'bg-rose-500'
                    : st.status === 'RUNNING'
                    ? 'bg-blue-500 animate-pulse'
                    : st.status === 'ACTION'
                    ? 'bg-amber-500'
                    : 'bg-neutral-200'
                )}
              />
            ))}
          </div>
        </div>

        {/* Pass / Fail Mini Strip + Status Text */}
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex items-center gap-2 font-mono">
            <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 font-bold text-emerald-700">
              ✓ {progress.passedChecks} Pass
            </span>
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-bold',
                progress.failedChecks > 0
                  ? 'bg-rose-50 text-rose-700'
                  : 'bg-neutral-100 text-neutral-500'
              )}
            >
              ✕ {progress.failedChecks} Fail
            </span>
            <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-neutral-600">
              {progress.pendingChecks} Pending
            </span>
          </div>

          {taskCreatedPopup?.jiraIssueUrl && (
            <a
              href={taskCreatedPopup.jiraIssueUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-blue-600 hover:underline"
            >
              Jira <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>

        {progress.hasFailure && progress.failureReason ? (
          <p className="mt-2 line-clamp-2 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-medium text-rose-800">
            {progress.failureReason}
          </p>
        ) : (
          timing.phaseText && (
            <p className="mt-2 line-clamp-2 rounded-lg bg-neutral-50 px-2.5 py-1.5 text-[11px] text-neutral-600">
              {timing.phaseText}
            </p>
          )
        )}

        {/* Controls Row */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-neutral-100 pt-3">
          <div className="flex items-center gap-1.5">
            {ticket.state === 'NEEDS_INFO' && (
              <button
                type="button"
                data-testid="popup-clarify-btn"
                onClick={() => openClarificationModal(ticket.id)}
                className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-600"
              >
                <AlertTriangle className="h-3.5 w-3.5" /> Clarify Now
              </button>
            )}
            {ticket.aiEligible && !progress.isTerminal && ticket.state !== 'NEEDS_INFO' && (
              isRunning ? (
                <button
                  type="button"
                  data-testid="popup-pause-btn"
                  onClick={pauseAutoRun}
                  className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-600"
                >
                  <Pause className="h-3.5 w-3.5" /> Pause
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="popup-start-btn"
                  onClick={() => (isPaused ? resumeAutoRun(ticket.id) : startAutoRun(ticket.id))}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  {isPaused ? 'Resume' : 'Start Auto'}
                </button>
              )
            )}
            {progress.isTerminal && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-neutral-500">
                {progress.isMerged ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Square className="h-3 w-3 text-rose-500" />
                )}
                {ticket.state}
              </span>
            )}
          </div>

          <button
            type="button"
            data-testid="popup-open-tracker-btn"
            onClick={() => openTaskTracker(ticket.id)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-neutral-800"
          >
            <PanelRightOpen className="h-3.5 w-3.5" />
            Track Details
          </button>
        </div>
      </div>
    </div>
  );
}
