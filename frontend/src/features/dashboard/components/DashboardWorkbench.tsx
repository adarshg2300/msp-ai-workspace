'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Code2,
  Copy,
  ExternalLink,
  FileCode2,
  FileText,
  GitBranch,
  GitMerge,
  GitPullRequest,
  Loader2,
  PanelRightOpen,
  Pause,
  Play,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  StepForward,
  TestTube2,
  XCircle,
} from 'lucide-react';
import { useWorkspace } from '@/hooks/useWorkspace';
import { useLiveExecutionTiming } from '@/hooks/useLiveExecutionTiming';
import { computeTaskProgress } from '@/lib/utils/taskProgress';
import { cn, formatCurrency, formatDurationMs, formatTimeShort } from '@/lib/utils/format';
import {
  EventLevelBadge,
  PriorityBadge,
  RiskBadge,
  WorkflowStateBadge,
} from '@/components/shared/StatusBadges';

type WorkbenchTab = 'code' | 'spec' | 'tests' | 'merge';

export function DashboardWorkbench() {
  const {
    state,
    prodLive,
    prodActionLoading,
    tenantTickets,
    tenantProjects,
    tenantApprovals,
    tenantEvents,
    activeTicket,
    autoRun,
    backendAutoRuns,
    autoLaunching,
    selectActiveTicket,
    startAutoPipeline,
    startAutoRun,
    pauseAutoRun,
    resumeAutoRun,
    runNextStep,
    stopWorkflow,
    actOnApproval,
    answerClarification,
    openTaskTracker,
  } = useWorkspace();

  const isProd = state.appMode === 'prod';
  const [selectedId, setSelectedId] = useState<string | null>(activeTicket?.id ?? null);
  const [activeTab, setActiveTab] = useState<WorkbenchTab>('code');
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  const [clarificationInputs, setClarificationInputs] = useState<Record<string, string>>({});
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  // Keep selected ticket synced with activeTicket / autoRun ticket
  useEffect(() => {
    if (autoRun.status === 'running' && autoRun.ticketId) {
      setSelectedId(autoRun.ticketId);
      return;
    }
    if (selectedId && tenantTickets.some((t) => t.id === selectedId)) return;
    if (activeTicket) {
      setSelectedId(activeTicket.id);
    } else if (tenantTickets[0]) {
      setSelectedId(tenantTickets[0].id);
    } else {
      setSelectedId(null);
    }
  }, [autoRun.status, autoRun.ticketId, activeTicket, tenantTickets, selectedId]);

  const selectedTicket = useMemo(
    () =>
      tenantTickets.find((t) => t.id === selectedId) ??
      activeTicket ??
      tenantTickets[0] ??
      null,
    [tenantTickets, selectedId, activeTicket]
  );

  // Auto-switch tab to best relevant generated artifact as pipeline advances
  useEffect(() => {
    if (!selectedTicket) return;
    if (selectedTicket.implementationReports.length > 0) {
      if (selectedTicket.state === 'MERGED_TO_DEVELOP' || selectedTicket.state === 'MERGING') {
        // Keep user's tab unless nothing else
      }
    } else if (selectedTicket.requirementSpecs.length > 0 && activeTab === 'code') {
      // Show spec automatically once A1 finishes if A2 hasn't produced code yet
    }
  }, [selectedTicket?.id, selectedTicket?.state, selectedTicket?.implementationReports.length, selectedTicket?.requirementSpecs.length, activeTab]);

  const allPendingApprovals = useMemo(
    () => tenantApprovals.filter((a) => a.status === 'Pending'),
    [tenantApprovals]
  );

  const selectedApprovals = useMemo(
    () => (selectedTicket ? tenantApprovals.filter((a) => a.ticketId === selectedTicket.id) : []),
    [selectedTicket, tenantApprovals]
  );

  const selectedPendingApprovals = useMemo(
    () => selectedApprovals.filter((a) => a.status === 'Pending'),
    [selectedApprovals]
  );

  const selectedEvents = useMemo(
    () => (selectedTicket ? tenantEvents.filter((e) => e.ticketId === selectedTicket.id).slice(0, 20) : []),
    [selectedTicket, tenantEvents]
  );

  const selectedProject = useMemo(
    () =>
      selectedTicket
        ? tenantProjects.find((p) => p.id === selectedTicket.projectId)
        : undefined,
    [selectedTicket, tenantProjects]
  );

  const progress = useMemo(
    () =>
      selectedTicket
        ? computeTaskProgress(selectedTicket, selectedApprovals, selectedProject)
        : null,
    [selectedTicket, selectedApprovals, selectedProject]
  );

  const timing = useLiveExecutionTiming(selectedTicket, autoRun);

  const latestSpec = selectedTicket?.requirementSpecs[selectedTicket.requirementSpecs.length - 1];
  const latestImpl =
    selectedTicket?.implementationReports[selectedTicket.implementationReports.length - 1];
  const latestTest = selectedTicket?.testReports[selectedTicket.testReports.length - 1];
  const latestReview = selectedTicket?.reviewReports[selectedTicket.reviewReports.length - 1];
  const latestMerge = selectedTicket?.mergeResults[selectedTicket.mergeResults.length - 1];

  const isSelectedRunning = Boolean(
    selectedTicket && autoRun.ticketId === selectedTicket.id && autoRun.status === 'running'
  );
  const isSelectedPaused = Boolean(
    selectedTicket && autoRun.ticketId === selectedTicket.id && autoRun.status === 'paused'
  );
  const isSelectedWaitingHuman = Boolean(
    selectedTicket &&
      ((autoRun.ticketId === selectedTicket.id && autoRun.status === 'waiting_human') ||
        progress?.isWaitingHuman)
  );

  const handleSelectTicket = (id: string) => {
    setSelectedId(id);
    selectActiveTicket(id);
  };

  const handleCopyCode = (path: string, content: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(content);
      setCopiedPath(path);
      setTimeout(() => setCopiedPath((prev) => (prev === path ? null : prev)), 1800);
    }
  };

  const handleClarificationSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTicket) return;
    const res = answerClarification(selectedTicket.id, clarificationInputs);
    if (res.ok) setClarificationInputs({});
  };

  return (
    <div data-testid="dashboard-workbench" className="space-y-6">
      {/* Global Pending Approvals Action Bar — Approve/Reject ANY pending ticket right on Dashboard */}
      {allPendingApprovals.length > 0 && (
        <section
          data-testid="dashboard-pending-approvals"
          className="rounded-xl border-2 border-amber-300 bg-amber-50/90 p-4 shadow-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600" />
              <h2 className="text-xs font-extrabold uppercase tracking-wide text-amber-950">
                Pending Approvals ({allPendingApprovals.length}) — Approve &amp; Continue Right Here
              </h2>
            </div>
            <Link
              href="/approvals"
              className="text-[11px] font-semibold text-amber-900 underline hover:text-amber-700"
            >
              Open Full Approval Center →
            </Link>
          </div>

          <div className="mt-3 grid gap-3 md:grid-cols-2">
            {allPendingApprovals.map((apr) => (
              <div
                key={apr.id}
                data-testid={`dashboard-approval-card-${apr.id}`}
                className="rounded-lg border border-amber-200 bg-white p-3.5 shadow-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleSelectTicket(apr.ticketId)}
                        className="rounded bg-neutral-900 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white hover:bg-blue-600"
                      >
                        {apr.ticketKey}
                      </button>
                      <span className="text-xs font-bold text-neutral-900">{apr.type}</span>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-neutral-600">
                      {apr.reason}
                    </p>
                    {apr.artifacts.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {apr.artifacts.map((art) => (
                          <span
                            key={art}
                            className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[10px] text-neutral-600"
                          >
                            {art}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <RiskBadge risk={apr.risk} />
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid={`dashboard-approve-btn-${apr.id}`}
                    disabled={isProd && prodActionLoading}
                    onClick={() => {
                      handleSelectTicket(apr.ticketId);
                      actOnApproval(
                        apr.id,
                        'Approved',
                        'Approved directly from Dashboard Workbench',
                        { autoContinue: true }
                      );
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Approve &amp; Continue
                  </button>
                  <input
                    type="text"
                    value={rejectReasons[apr.id] ?? ''}
                    onChange={(e) =>
                      setRejectReasons((prev) => ({ ...prev, [apr.id]: e.target.value }))
                    }
                    placeholder="Rejection reason..."
                    className="min-w-[130px] flex-1 rounded-lg border border-neutral-300 px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    data-testid={`dashboard-reject-btn-${apr.id}`}
                    disabled={isProd && prodActionLoading}
                    onClick={() =>
                      actOnApproval(apr.id, 'Rejected', rejectReasons[apr.id] ?? '')
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Main Split Section: Live Tickets Queue + Generated Code / Spec / Approve / Merge Workbench */}
      <section className="overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-100 px-5 py-4">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-emerald-600" />
            <div>
              <h2 className="text-sm font-bold text-neutral-900">
                {isProd
                  ? 'Live Auto-Synced Tickets & Generated Code Workbench'
                  : 'Generated Pipeline & Code Workbench'}
              </h2>
              <p className="text-[11px] text-neutral-500">
                Select any ticket to run auto-pipeline, inspect generated specs &amp; code diffs, approve gates, and merge to <code className="font-mono">{selectedTicket?.targetBranch || 'develop'}</code> right here.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={autoLaunching || (isProd && prodActionLoading && autoRun.status !== 'running')}
              onClick={() =>
                autoRun.status === 'running' ? pauseAutoRun() : void startAutoPipeline()
              }
              className={cn(
                'inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-bold text-white shadow-sm transition disabled:opacity-50',
                autoRun.status === 'running'
                  ? 'bg-amber-500 hover:bg-amber-600'
                  : 'bg-emerald-600 hover:bg-emerald-700'
              )}
            >
              {autoLaunching ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Syncing &amp; Starting...
                </>
              ) : autoRun.status === 'running' ? (
                <>
                  <Pause className="h-3.5 w-3.5" /> Pause Auto
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5 fill-current" /> Start Auto
                </>
              )}
            </button>
            <Link href="/tasks" className="text-xs font-semibold text-blue-600 hover:underline">
              All Tasks ({tenantTickets.length}) →
            </Link>
          </div>
        </div>

        {tenantTickets.length === 0 ? (
          <div className="px-5 py-10 text-center text-xs text-neutral-500">
            <p className="font-semibold text-neutral-800">
              {isProd ? 'No production tickets synced yet.' : 'No tickets in this workspace yet.'}
            </p>
            <p className="mt-1">
              {isProd && prodLive.jira.connected
                ? 'Click "Start Auto" above to auto-sync issues from Jira Cloud and run the 5-agent pipeline automatically.'
                : 'Click "Start Auto" to launch a ticket automatically, or create one manually.'}
            </p>
            <div className="mt-4 flex justify-center gap-2">
              <button
                type="button"
                onClick={() => void startAutoPipeline()}
                disabled={autoLaunching}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                {isProd && prodLive.jira.connected ? 'Start Auto (Sync Jira & Run)' : 'Start Auto'}
              </button>
              <Link
                href="/tasks/new"
                className="rounded-lg border border-neutral-300 bg-white px-3.5 py-2 font-semibold text-neutral-800 hover:bg-neutral-50"
              >
                + Create Task
              </Link>
            </div>
          </div>
        ) : (
          <div className="grid lg:grid-cols-12">
            {/* Left Column: Selectable Ticket Queue with Per-Ticket Auto Controls */}
            <div className="border-b border-neutral-100 lg:col-span-4 lg:border-b-0 lg:border-r">
              <div className="flex items-center justify-between border-b border-neutral-100 bg-neutral-50/80 px-4 py-2.5 text-[11px] font-bold uppercase tracking-wide text-neutral-500">
                <span>Tickets ({tenantTickets.length})</span>
                <span>Stage &amp; Auto</span>
              </div>
              <div className="max-h-[640px] divide-y divide-neutral-100 overflow-y-auto">
                {tenantTickets.slice(0, 12).map((ticket) => {
                  const isSelected = selectedTicket?.id === ticket.id;
                  const tApprovals = tenantApprovals.filter((a) => a.ticketId === ticket.id);
                  const tProject = tenantProjects.find((p) => p.id === ticket.projectId);
                  const tProgress = computeTaskProgress(ticket, tApprovals, tProject);
                  const tRunning =
                    (autoRun.ticketId === ticket.id && autoRun.status === 'running') ||
                    backendAutoRuns.some((r) => r.ticketId === ticket.id && r.status === 'running');
                  const tPaused =
                    autoRun.ticketId === ticket.id && autoRun.status === 'paused';
                  const pendingCount = tApprovals.filter((a) => a.status === 'Pending').length;

                  return (
                    <div
                      key={ticket.id}
                      onClick={() => handleSelectTicket(ticket.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') handleSelectTicket(ticket.id);
                      }}
                      data-testid={`dashboard-ticket-item-${ticket.key}`}
                      className={cn(
                        'cursor-pointer px-4 py-3 transition',
                        isSelected
                          ? 'bg-blue-50/70 ring-1 ring-inset ring-blue-200'
                          : 'hover:bg-neutral-50'
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-xs font-extrabold text-neutral-900">
                              {ticket.key}
                            </span>
                            <WorkflowStateBadge state={ticket.state} />
                            {pendingCount > 0 && (
                              <span className="rounded-full bg-amber-100 px-1.5 py-0.5 font-mono text-[9px] font-bold text-amber-900">
                                {pendingCount} APPROVAL
                              </span>
                            )}
                          </div>
                          <p className="mt-1 line-clamp-1 text-xs font-semibold text-neutral-800">
                            {ticket.title}
                          </p>
                        </div>
                        <span className="shrink-0 font-mono text-[11px] font-bold text-neutral-500">
                          {tProgress.percent}%
                        </span>
                      </div>

                      {/* Mini progress bar */}
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-neutral-100">
                        <div
                          className={cn(
                            'h-full rounded-full transition-all',
                            tProgress.isMerged
                              ? 'bg-emerald-500'
                              : tProgress.hasFailure
                              ? 'bg-rose-500'
                              : tProgress.isWaitingHuman
                              ? 'bg-amber-500'
                              : tRunning
                              ? 'bg-blue-600'
                              : 'bg-neutral-800'
                          )}
                          style={{ width: `${tProgress.percent}%` }}
                        />
                      </div>

                      <div className="mt-2 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-[10px] text-neutral-500">
                          <RiskBadge risk={ticket.risk} />
                          <span className="font-mono">
                            {ticket.implementationReports.length > 0
                              ? `${ticket.implementationReports[ticket.implementationReports.length - 1].files_changed.length} file(s)`
                              : `Loop ${ticket.loopCount}/${ticket.maxLoops}`}
                          </span>
                        </div>

                        <div
                          className="flex items-center gap-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {ticket.aiEligible && !tProgress.isTerminal && (
                            tRunning ? (
                              <button
                                type="button"
                                onClick={pauseAutoRun}
                                className="inline-flex items-center gap-1 rounded bg-amber-500 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-amber-600"
                              >
                                <Pause className="h-2.5 w-2.5" /> Pause
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  handleSelectTicket(ticket.id);
                                  if (tPaused) resumeAutoRun(ticket.id);
                                  else startAutoRun(ticket.id);
                                }}
                                className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-emerald-700"
                              >
                                <Play className="h-2.5 w-2.5 fill-current" />
                                {tPaused ? 'Resume' : 'Auto'}
                              </button>
                            )
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right Column: All-in-One Generated Output, Code Diff, Approval & Controls Workbench */}
            <div className="lg:col-span-8">
              {selectedTicket && progress ? (
                <div className="flex h-full flex-col">
                  {/* Selected Ticket Header & Execution Controls */}
                  <div className="border-b border-neutral-100 bg-neutral-50/50 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            data-testid="dashboard-selected-ticket-key"
                            className="rounded bg-neutral-900 px-2 py-0.5 font-mono text-[11px] font-bold text-white"
                          >
                            {selectedTicket.key}
                          </span>
                          <WorkflowStateBadge state={selectedTicket.state} />
                          <RiskBadge risk={selectedTicket.risk} />
                          <PriorityBadge priority={selectedTicket.priority} />
                          {isSelectedRunning && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-blue-600 px-2 py-0.5 font-mono text-[10px] font-bold text-white">
                              <Loader2 className="h-3 w-3 animate-spin" /> AUTO-RUNNING
                            </span>
                          )}
                          {isSelectedWaitingHuman && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500 px-2 py-0.5 font-mono text-[10px] font-bold text-white">
                              <AlertTriangle className="h-3 w-3" /> APPROVAL / ACTION NEEDED
                            </span>
                          )}
                        </div>
                        <h3 className="mt-1.5 text-sm font-extrabold text-neutral-900">
                          {selectedTicket.title}
                        </h3>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-neutral-500">
                          <span className="inline-flex items-center gap-1 font-mono text-emerald-700">
                            <GitBranch className="h-3 w-3" />
                            {selectedTicket.branch
                              ? `${selectedTicket.branch} → ${selectedTicket.targetBranch || 'develop'}`
                              : `New ai/* → ${selectedTicket.targetBranch || 'develop'}`}
                          </span>
                          {latestImpl?.pull_request && (
                            <a
                              href={latestImpl.pull_request.url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 font-mono font-semibold text-blue-600 hover:underline"
                            >
                              <GitPullRequest className="h-3 w-3" />
                              PR #{latestImpl.pull_request.number}
                              <ExternalLink className="h-2.5 w-2.5" />
                            </a>
                          )}
                          {selectedTicket.headSha && (
                            <span className="font-mono text-neutral-600">
                              SHA: {selectedTicket.headSha.slice(0, 10)}
                            </span>
                          )}
                          <span className="font-mono">
                            Cost: {formatCurrency(selectedTicket.estimatedCostUsd)}
                          </span>
                        </div>
                      </div>

                      {/* Controls right inside the Workbench */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {selectedTicket.aiEligible && !progress.isTerminal && (
                          <>
                            {isSelectedRunning ? (
                              <button
                                type="button"
                                onClick={pauseAutoRun}
                                className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-600"
                              >
                                <Pause className="h-3.5 w-3.5" /> Pause
                              </button>
                            ) : (
                              <button
                                type="button"
                                data-testid="dashboard-workbench-start-auto"
                                disabled={isProd && prodActionLoading}
                                onClick={() =>
                                  isSelectedPaused
                                    ? resumeAutoRun(selectedTicket.id)
                                    : startAutoRun(selectedTicket.id)
                                }
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                              >
                                <Play className="h-3.5 w-3.5 fill-current" />
                                {isSelectedPaused ? 'Resume Auto' : 'Start Auto'}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isSelectedRunning || (isProd && prodActionLoading)}
                              onClick={() => runNextStep(selectedTicket.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-50 disabled:opacity-40"
                            >
                              <StepForward className="h-3.5 w-3.5" /> 1 Step
                            </button>
                            <button
                              type="button"
                              disabled={isProd && prodActionLoading}
                              onClick={() => stopWorkflow(selectedTicket.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-40"
                            >
                              <Square className="h-3 w-3 fill-current" /> Stop
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => openTaskTracker(selectedTicket.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-neutral-700 hover:bg-neutral-50"
                        >
                          <PanelRightOpen className="h-3.5 w-3.5" /> Track
                        </button>
                      </div>
                    </div>

                    {/* 7-Stage Progress Bar */}
                    <div className="mt-3.5 grid grid-cols-7 gap-1.5">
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

                    {((isSelectedRunning || timing.elapsedSec > 0) ||
                      (progress.hasFailure && progress.failureReason) ||
                      timing.phaseText) && (
                      <div className="mt-2.5 space-y-1.5">
                        {(isSelectedRunning || timing.elapsedSec > 0) && (
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <span className="inline-flex items-center gap-1 rounded bg-neutral-100 px-2 py-0.5 font-mono font-semibold text-neutral-700">
                              <Clock className="h-3 w-3 text-blue-600" />
                              Elapsed {timing.elapsedLabel}
                              {isSelectedRunning && timing.remainingLabel
                                ? ` · ${timing.remainingLabel}`
                                : ''}
                            </span>
                            <span className="font-mono text-[10px] text-neutral-500">
                              Step {progress.currentStepNum}/{progress.totalSteps} · ✓ {progress.passedChecks} / ✕ {progress.failedChecks}
                            </span>
                          </div>
                        )}
                        {progress.hasFailure && progress.failureReason ? (
                          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-[11px] font-medium text-rose-800">
                            {progress.failureReason}
                          </div>
                        ) : (
                          timing.phaseText && (
                            <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-1.5 text-[11px] font-medium text-blue-900">
                              {timing.phaseText}
                            </div>
                          )
                        )}
                      </div>
                    )}
                  </div>

                  {/* Inline Clarification Form (when selected ticket is NEEDS_INFO) */}
                  {selectedTicket.state === 'NEEDS_INFO' &&
                    latestSpec &&
                    latestSpec.open_questions.length > 0 && (
                      <div className="border-b border-amber-200 bg-amber-50 p-4">
                        <div className="flex items-center gap-1.5 text-xs font-extrabold text-amber-950">
                          <AlertTriangle className="h-4 w-4 text-amber-600" />
                          Clarification Required — Answer Here to Continue Code Generation
                        </div>
                        <form onSubmit={handleClarificationSubmit} className="mt-2.5 space-y-2">
                          {latestSpec.open_questions.map((q) => (
                            <div key={q.id} className="rounded-lg border border-amber-200 bg-white p-2.5">
                              <label className="block text-[11px] font-bold text-neutral-900">
                                {q.number}. {q.question}
                              </label>
                              <input
                                type="text"
                                required
                                value={clarificationInputs[q.id] ?? ''}
                                onChange={(e) =>
                                  setClarificationInputs((prev) => ({
                                    ...prev,
                                    [q.id]: e.target.value,
                                  }))
                                }
                                placeholder="Enter clarification answer..."
                                className="mt-1.5 w-full rounded border border-neutral-300 px-2.5 py-1.5 text-xs"
                              />
                            </div>
                          ))}
                          <button
                            type="submit"
                            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-amber-700"
                          >
                            <Send className="h-3.5 w-3.5" /> Submit Answers &amp; Continue
                          </button>
                        </form>
                      </div>
                    )}

                  {/* Inline Ticket Pending Approval Banner (for selected ticket) */}
                  {selectedPendingApprovals.length > 0 && (
                    <div className="border-b border-amber-200 bg-amber-50/70 px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs font-bold text-amber-950">
                          Awaiting approval on {selectedTicket.key}:{' '}
                          {selectedPendingApprovals.map((a) => a.type).join(', ')}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            for (const apr of selectedPendingApprovals) {
                              actOnApproval(
                                apr.id,
                                'Approved',
                                'Approved via Dashboard Workbench',
                                { autoContinue: true }
                              );
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 text-xs font-bold text-white hover:bg-emerald-700"
                        >
                          <Check className="h-3.5 w-3.5" /> Approve All &amp; Auto-Continue
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Generated Output Sub-Tabs */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-100 px-4 py-2.5">
                    <div className="inline-flex flex-wrap rounded-lg border border-neutral-200 bg-neutral-100 p-0.5 text-xs">
                      <button
                        type="button"
                        data-testid="dashboard-tab-code"
                        onClick={() => setActiveTab('code')}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition',
                          activeTab === 'code'
                            ? 'bg-white text-neutral-900 shadow-sm'
                            : 'text-neutral-600 hover:text-neutral-900'
                        )}
                      >
                        <Code2 className="h-3.5 w-3.5" />
                        Code &amp; PR ({latestImpl?.files_changed.length ?? 0})
                      </button>
                      <button
                        type="button"
                        data-testid="dashboard-tab-spec"
                        onClick={() => setActiveTab('spec')}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition',
                          activeTab === 'spec'
                            ? 'bg-white text-neutral-900 shadow-sm'
                            : 'text-neutral-600 hover:text-neutral-900'
                        )}
                      >
                        <FileText className="h-3.5 w-3.5" />
                        Spec (A1)
                      </button>
                      <button
                        type="button"
                        data-testid="dashboard-tab-tests"
                        onClick={() => setActiveTab('tests')}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition',
                          activeTab === 'tests'
                            ? 'bg-white text-neutral-900 shadow-sm'
                            : 'text-neutral-600 hover:text-neutral-900'
                        )}
                      >
                        <TestTube2 className="h-3.5 w-3.5" />
                        Tests &amp; Review
                      </button>
                      <button
                        type="button"
                        data-testid="dashboard-tab-merge"
                        onClick={() => setActiveTab('merge')}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition',
                          activeTab === 'merge'
                            ? 'bg-white text-neutral-900 shadow-sm'
                            : 'text-neutral-600 hover:text-neutral-900'
                        )}
                      >
                        <GitMerge className="h-3.5 w-3.5" />
                        Merge Gate &amp; Logs
                      </button>
                    </div>

                    <Link
                      href={`/tasks/${selectedTicket.id}`}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-neutral-500 hover:text-neutral-900"
                    >
                      Full Task Page <ExternalLink className="h-3 w-3" />
                    </Link>
                  </div>

                  {/* Tab Content Area */}
                  <div className="max-h-[480px] flex-1 space-y-4 overflow-y-auto p-4">
                    {/* TAB 1: GENERATED CODE & PR (A2) */}
                    {activeTab === 'code' && (
                      latestImpl ? (
                        <div className="space-y-4">
                          {/* Summary & PR Strip */}
                          <div className="rounded-lg border border-neutral-200 bg-neutral-50/70 p-3.5 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="font-bold text-neutral-900">
                                {latestImpl.pull_request.title}
                              </div>
                              <div className="flex items-center gap-2 font-mono text-[11px]">
                                <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-bold text-emerald-800">
                                  +{latestImpl.total_added_lines}
                                </span>
                                <span className="rounded bg-rose-100 px-1.5 py-0.5 font-bold text-rose-800">
                                  -{latestImpl.total_removed_lines}
                                </span>
                                <span className="rounded bg-neutral-200 px-1.5 py-0.5 text-neutral-700">
                                  {latestImpl.branch} → {latestImpl.pull_request.base_branch || selectedTicket.targetBranch || 'develop'}
                                </span>
                              </div>
                            </div>
                            <p className="mt-1.5 leading-relaxed text-neutral-600">
                              {latestImpl.implementation_summary}
                            </p>
                          </div>

                          {/* Generated Files & Code Diffs */}
                          {latestImpl.files_changed.length > 0 ? (
                            <div className="space-y-3">
                              {latestImpl.files_changed.map((file) => (
                                <div
                                  key={file.path}
                                  className="overflow-hidden rounded-lg border border-neutral-200 bg-white"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-200 bg-neutral-50 px-3.5 py-2 text-xs">
                                    <div className="flex items-center gap-2 font-mono font-bold text-neutral-900">
                                      <FileCode2 className="h-3.5 w-3.5 text-blue-600" />
                                      <span>{file.path}</span>
                                      <span className="rounded bg-neutral-200 px-1.5 py-0.5 text-[10px] uppercase text-neutral-700">
                                        {file.status}
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-2 font-mono text-[11px]">
                                      <span className="text-emerald-700">+{file.added_lines}</span>
                                      <span className="text-rose-700">-{file.removed_lines}</span>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleCopyCode(file.path, file.diff_preview)
                                        }
                                        className="inline-flex items-center gap-1 rounded border border-neutral-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-neutral-700 hover:bg-neutral-100"
                                      >
                                        <Copy className="h-3 w-3" />
                                        {copiedPath === file.path ? 'Copied' : 'Copy'}
                                      </button>
                                    </div>
                                  </div>
                                  <pre className="max-h-72 overflow-x-auto bg-neutral-950 p-3.5 font-mono text-[11px] leading-relaxed text-neutral-100">
                                    {file.diff_preview.split('\n').map((line, idx) => (
                                      <div
                                        key={idx}
                                        className={cn(
                                          'px-1',
                                          line.startsWith('+')
                                            ? 'bg-emerald-950/60 text-emerald-300'
                                            : line.startsWith('-')
                                            ? 'bg-rose-950/60 text-rose-300'
                                            : 'text-neutral-300'
                                        )}
                                      >
                                        {line || ' '}
                                      </div>
                                    ))}
                                  </pre>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <div className="rounded-lg border border-dashed border-neutral-300 p-6 text-center text-xs text-neutral-500">
                              Implementation recorded without file diffs yet.
                            </div>
                          )}

                          {/* Tests Written */}
                          {latestImpl.tests_written.length > 0 && (
                            <div className="rounded-lg border border-neutral-200 bg-white p-3.5 text-xs">
                              <div className="font-bold text-neutral-900">
                                Unit / Verification Tests Generated ({latestImpl.tests_written.length})
                              </div>
                              <ul className="mt-2 space-y-1 text-[11px] text-neutral-700">
                                {latestImpl.tests_written.map((t, i) => (
                                  <li key={i} className="flex items-start gap-1.5">
                                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                                    <span className="font-mono">{t}</span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="rounded-xl border border-dashed border-neutral-300 bg-neutral-50/60 p-8 text-center">
                          <Code2 className="mx-auto h-7 w-7 text-neutral-400" />
                          <div className="mt-2 text-xs font-bold text-neutral-900">
                            Code &amp; PR Not Generated Yet ({selectedTicket.state})
                          </div>
                          <p className="mt-1 text-[11px] text-neutral-500">
                            Click &ldquo;Start Auto&rdquo; to automatically run A1 Requirement Spec → A2 Code Generation &amp; PR targeting <code className="font-mono">{selectedTicket.targetBranch || 'develop'}</code>.
                          </p>
                          {selectedTicket.aiEligible && !progress.isTerminal && !isSelectedRunning && (
                            <button
                              type="button"
                              onClick={() => startAutoRun(selectedTicket.id)}
                              className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700"
                            >
                              <Play className="h-3.5 w-3.5 fill-current" /> Start Auto &amp; Generate Code
                            </button>
                          )}
                        </div>
                      )
                    )}

                    {/* TAB 2: REQUIREMENT SPEC (A1) */}
                    {activeTab === 'spec' && (
                      latestSpec ? (
                        <div className="space-y-3 text-xs">
                          <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-3.5">
                            <div className="flex items-center justify-between">
                              <span className="font-bold text-neutral-900">
                                RequirementSpec v{latestSpec.version} ({latestSpec.status})
                              </span>
                              <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-800">
                                Clarity {Math.round(latestSpec.clarity_score * 100)}%
                              </span>
                            </div>
                            <p className="mt-1.5 leading-relaxed text-neutral-700">
                              {latestSpec.summary}
                            </p>
                          </div>

                          <div className="rounded-lg border border-neutral-200 bg-white p-3.5">
                            <div className="font-bold text-neutral-900">
                              Acceptance Criteria ({latestSpec.acceptance_criteria.length})
                            </div>
                            <div className="mt-2 space-y-2">
                              {latestSpec.acceptance_criteria.map((ac) => (
                                <div
                                  key={ac.id}
                                  className="rounded-md border border-neutral-100 bg-neutral-50 p-2.5 text-[11px]"
                                >
                                  <span className="font-mono font-bold text-blue-700">{ac.id}</span>
                                  <div className="mt-0.5 text-neutral-700">
                                    <strong>GIVEN</strong> {ac.given} · <strong>WHEN</strong> {ac.when} ·{' '}
                                    <strong>THEN</strong> {ac.then}
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>

                          {latestSpec.implementation_outline.length > 0 && (
                            <div className="rounded-lg border border-neutral-200 bg-white p-3.5">
                              <div className="font-bold text-neutral-900">Implementation Outline</div>
                              <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[11px] text-neutral-700">
                                {latestSpec.implementation_outline.map((step, i) => (
                                  <li key={i}>{step}</li>
                                ))}
                              </ol>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="rounded-xl border border-dashed border-neutral-300 p-8 text-center text-xs text-neutral-500">
                          A1 RequirementSpec will appear here once analysis completes.
                        </div>
                      )
                    )}

                    {/* TAB 3: TESTS (A3) & CODE REVIEW (A4) */}
                    {activeTab === 'tests' && (
                      <div className="space-y-4 text-xs">
                        {/* A3 Test Report */}
                        <div className="rounded-lg border border-neutral-200 bg-white p-3.5">
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-neutral-900">
                              A3 Independent Testing Report
                            </span>
                            {latestTest && (
                              <span
                                className={cn(
                                  'rounded-full px-2 py-0.5 font-mono text-[10px] font-bold',
                                  latestTest.verdict === 'PASS'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-rose-100 text-rose-800'
                                )}
                              >
                                {latestTest.verdict} · {Math.round(latestTest.changed_line_coverage * 100)}% cov
                              </span>
                            )}
                          </div>
                          {latestTest ? (
                            <div className="mt-2 space-y-2 text-[11px]">
                              <p className="text-neutral-600">{latestTest.regression_check}</p>
                              {latestTest.suites.length > 0 && (
                                <div className="grid gap-2 sm:grid-cols-2">
                                  {latestTest.suites.map((s) => (
                                    <div
                                      key={s.name}
                                      className="flex items-center justify-between rounded border border-neutral-100 bg-neutral-50 px-2.5 py-1.5 font-mono"
                                    >
                                      <span className="uppercase font-bold text-neutral-700">
                                        {s.name}
                                      </span>
                                      <span>
                                        <span className="text-emerald-700">{s.passed} pass</span> /{' '}
                                        <span className={s.failed > 0 ? 'text-rose-700 font-bold' : 'text-neutral-400'}>
                                          {s.failed} fail
                                        </span>
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              )}
                              {latestTest.failures.length > 0 && (
                                <div className="space-y-1.5 rounded border border-rose-200 bg-rose-50 p-2.5">
                                  {latestTest.failures.map((f, idx) => (
                                    <div key={idx} className="rounded bg-white p-2">
                                      <div className="font-mono font-bold text-rose-800">{f.test}</div>
                                      <div className="text-rose-700">{f.error}</div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          ) : (
                            <p className="mt-1.5 text-[11px] text-neutral-500">
                              Pending A3 Independent Testing execution.
                            </p>
                          )}
                        </div>

                        {/* A4 Review Report */}
                        <div className="rounded-lg border border-neutral-200 bg-white p-3.5">
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-neutral-900">
                              A4 Independent Code Review
                            </span>
                            {latestReview && (
                              <span
                                className={cn(
                                  'rounded-full px-2 py-0.5 font-mono text-[10px] font-bold',
                                  latestReview.verdict === 'APPROVE'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-amber-100 text-amber-900'
                                )}
                              >
                                {latestReview.verdict}
                              </span>
                            )}
                          </div>
                          {latestReview ? (
                            <div className="mt-2 space-y-2 text-[11px]">
                              <p className="text-neutral-600">{latestReview.sast_summary}</p>
                              {latestReview.findings.length > 0 && (
                                <div className="space-y-1.5">
                                  {latestReview.findings.map((f) => (
                                    <div
                                      key={f.id}
                                      className="rounded border border-neutral-200 bg-neutral-50 p-2"
                                    >
                                      <div className="flex items-center justify-between font-mono font-bold">
                                        <span>
                                          {f.file}:{f.line}
                                        </span>
                                        <span
                                          className={
                                            f.severity === 'blocking'
                                              ? 'text-rose-700'
                                              : 'text-amber-700'
                                          }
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
                          ) : (
                            <p className="mt-1.5 text-[11px] text-neutral-500">
                              Pending A4 Independent Code Review execution.
                            </p>
                          )}
                        </div>
                      </div>
                    )}

                    {/* TAB 4: MERGE GATE (A5) & LIVE LOGS */}
                    {activeTab === 'merge' && (
                      <div className="space-y-4 text-xs">
                        {latestMerge ? (
                          <div className="rounded-lg border border-neutral-200 bg-white p-3.5">
                            <div className="flex items-center justify-between">
                              <span className="inline-flex items-center gap-1.5 font-bold text-neutral-900">
                                <ShieldCheck className="h-4 w-4 text-emerald-600" />
                                A5 Merge Gate ({latestMerge.merge_status} → {latestMerge.base_branch})
                              </span>
                              {latestMerge.merged_sha && (
                                <span className="font-mono text-[10px] text-neutral-500">
                                  SHA {latestMerge.merged_sha.slice(0, 10)}
                                </span>
                              )}
                            </div>
                            <div className="mt-2.5 grid gap-1.5 sm:grid-cols-2">
                              {latestMerge.gates_checked.map((g) => (
                                <div
                                  key={g.id}
                                  className="flex items-center justify-between rounded border border-neutral-100 bg-neutral-50 px-2.5 py-1.5 text-[11px]"
                                >
                                  <span className="truncate font-medium text-neutral-800">
                                    {g.label}
                                  </span>
                                  <span
                                    className={cn(
                                      'ml-2 shrink-0 rounded px-1.5 py-0.5 font-mono text-[9px] font-bold',
                                      g.passed
                                        ? 'bg-emerald-100 text-emerald-800'
                                        : 'bg-rose-100 text-rose-800'
                                    )}
                                  >
                                    {g.passed ? 'PASS' : 'FAIL'}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        ) : (
                          <div className="rounded-lg border border-dashed border-neutral-200 p-4 text-center text-[11px] text-neutral-500">
                            9 deterministic A5 merge gates will run once tests and review pass.
                          </div>
                        )}

                        {/* Recent Agent Runs & Events */}
                        <div className="rounded-lg border border-neutral-200 bg-white p-3.5">
                          <div className="flex items-center gap-1.5 font-bold text-neutral-900">
                            <Activity className="h-3.5 w-3.5 text-blue-600" />
                            Agent Runs ({selectedTicket.agentRuns.length}) &amp; Activity Log
                          </div>
                          <div className="mt-2 space-y-1.5">
                            {selectedTicket.agentRuns.slice(-5).reverse().map((run) => (
                              <div
                                key={run.id}
                                className="flex flex-wrap items-center justify-between gap-2 rounded border border-neutral-100 bg-neutral-50 px-2.5 py-1.5 text-[11px]"
                              >
                                <div className="min-w-0">
                                  <span className="font-mono font-bold text-neutral-900">
                                    {run.agentId}
                                  </span>
                                  <span className="ml-2 text-neutral-600">
                                    {run.outputSummary || run.inputSummary}
                                  </span>
                                </div>
                                <span className="font-mono text-[10px] text-neutral-500">
                                  {run.durationMs ? formatDurationMs(run.durationMs) : '—'} ·{' '}
                                  {run.status}
                                </span>
                              </div>
                            ))}
                            {selectedEvents.slice(0, 8).map((ev) => (
                              <div
                                key={ev.id}
                                className="flex items-start justify-between gap-2 rounded border border-neutral-100 px-2.5 py-1.5 text-[11px]"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <EventLevelBadge level={ev.level} />
                                  <span className="truncate text-neutral-700">{ev.summary}</span>
                                </div>
                                <span className="shrink-0 font-mono text-[10px] text-neutral-400">
                                  {formatTimeShort(ev.timestamp)}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex h-full items-center justify-center p-10 text-xs text-neutral-500">
                  Select a ticket on the left to inspect its generated code, spec, and approvals.
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
