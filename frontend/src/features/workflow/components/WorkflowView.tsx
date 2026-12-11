'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  FastForward,
  FileCode2,
  FolderGit2,
  GitPullRequest,
  Loader2,
  Lock,
  PanelRightOpen,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Square,
  Upload,
  XCircle,
} from 'lucide-react';
import type { DemoScenarioId, WorkflowState } from '@/domain/models/types';
import { useWorkspace } from '@/hooks/useWorkspace';
import { useLiveExecutionTiming } from '@/hooks/useLiveExecutionTiming';
import { AGENT_DEFINITIONS, DEMO_SCENARIOS } from '@/lib/constants/agents';
import { STAGE_HINTS, SYSTEM_BADGE_STYLES } from '@/lib/constants/stageHints';
import { cn, formatTimeShort } from '@/lib/utils/format';
import { computeTaskProgress } from '@/lib/utils/taskProgress';
import { getNextStepDescriptor } from '@/components/workflow/StepExecutionStoryboard';
import { TicketInputImporter } from '@/components/workflow/TicketInputImporter';
import { WorkflowGraph } from '@/components/workflow/WorkflowGraph';
import { EscalationModelSwitchBox } from '@/components/workflow/EscalationModelSwitchBox';
import { RiskBadge, WorkflowStateBadge } from '@/components/shared/StatusBadges';
import { InfoTooltip } from '@/components/shared/InfoTooltip';

interface PipelineStepDef {
  id: string;
  stepNum: number;
  title: string;
  agentLabel: string;
  model: string;
  isolationNote?: string;
  states: WorkflowState[];
  tools: string[];
}

const PIPELINE_STEPS: PipelineStepDef[] = [
  {
    id: 'intake',
    stepNum: 1,
    title: 'Ticket Intake',
    agentLabel: 'Webhook Gateway',
    model: 'Deterministic',
    states: ['NEW'],
    tools: ['Jira Webhook', 'Temporal'],
  },
  {
    id: 'a1',
    stepNum: 2,
    title: 'Requirement Analysis',
    agentLabel: 'Agent A1 · Read-Only',
    model: 'Claude Opus 5.5',
    isolationNote: 'Fresh Sandbox #1 · Zero code edit access',
    states: ['ANALYZING', 'NEEDS_INFO', 'SPEC_APPROVAL', 'READY_FOR_DEV', 'STALLED', 'REJECTED'],
    tools: ['Jira MCP', 'CLAUDE.md'],
  },
  {
    id: 'a2',
    stepNum: 3,
    title: 'Development & Unit Tests',
    agentLabel: 'Agent A2 · Sandbox Write',
    model: 'Claude Opus 5.5',
    isolationNote: 'Fresh Sandbox #2 · Reads Spec JSON only',
    states: ['DEVELOPING'],
    tools: ['GitHub ai/*', 'Draft PR'],
  },
  {
    id: 'ci',
    stepNum: 4,
    title: 'Automated CI & Security',
    agentLabel: 'CI Pipeline',
    model: 'Deterministic',
    states: ['CI'],
    tools: ['Build', 'Semgrep', 'gitleaks'],
  },
  {
    id: 'a3',
    stepNum: 5,
    title: 'Independent Testing',
    agentLabel: 'Agent A3 · Runs Before Review',
    model: 'Claude Sonnet 5.5',
    isolationNote: 'Fresh Sandbox #3 · No A2 chat history',
    states: ['TESTING', 'TESTS_FAILED'],
    tools: ['Testcontainers', 'Playwright'],
  },
  {
    id: 'a4',
    stepNum: 6,
    title: 'Independent Code Review',
    agentLabel: 'Agent A4 · Read-Only Reviewer',
    model: 'Claude Opus 5.5',
    isolationNote: 'Fresh Sandbox #4 · Never edits code',
    states: ['IN_REVIEW', 'CHANGES_REQUESTED', 'VERIFIED'],
    tools: ['PR Diff', 'SAST'],
  },
  {
    id: 'a5',
    stepNum: 7,
    title: 'Merge Gate → develop',
    agentLabel: 'Agent A5 · 9 Rule Checks',
    model: 'Rule Script + Haiku',
    isolationNote: 'Deterministic code · master forbidden',
    states: ['MERGING', 'MERGED_TO_DEVELOP'],
    tools: ['9 Gates', 'develop only'],
  },
];

export function WorkflowView() {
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
    autoLaunching,
    startAutoRun,
    startAutoPipeline,
    pauseAutoRun,
    resumeAutoRun,
    openTaskTracker,
    selectScenario,
    selectActiveTicket,
    runNextStep,
    stopWorkflow,
    restartScenario,
    answerClarification,
    triggerClarificationTimer,
    actOnApproval,
    syncJiraTickets,
    refreshProdStatus,
  } = useWorkspace();
  const isProd = state.appMode === 'prod';

  const pipelineSteps = useMemo(() => {
    if (!isProd) return PIPELINE_STEPS;
    const m = prodLive.ai.agentModels;
    const prefix = prodLive.ai.configured ? `${prodLive.ai.provider}:` : '';
    return PIPELINE_STEPS.map((step) => {
      if (step.id === 'a1') return { ...step, model: prodLive.ai.configured ? `${prefix}${m.A1}` : 'AI Not Configured' };
      if (step.id === 'a2') return { ...step, model: prodLive.ai.configured ? `${prefix}${m.A2}` : 'AI Not Configured' };
      if (step.id === 'a3') return { ...step, model: prodLive.ai.configured ? `${prefix}${m.A3}` : 'AI Not Configured' };
      if (step.id === 'a4') return { ...step, model: prodLive.ai.configured ? `${prefix}${m.A4}` : 'AI Not Configured' };
      if (step.id === 'a5') return { ...step, model: 'Deterministic 9-Gate Script' };
      return step;
    });
  }, [isProd, prodLive.ai]);

  const [selectedStage, setSelectedStage] = useState<WorkflowState>(activeTicket?.state ?? 'NEW');
  const [isExecuting, setIsExecuting] = useState(false);
  const [clarificationInputs, setClarificationInputs] = useState<Record<string, string>>({});
  const [rejectReason, setRejectReason] = useState('');
  const [importerOpen, setImporterOpen] = useState(false);
  const [showExtraDetails, setShowExtraDetails] = useState(false);

  const clarificationRef = useRef<HTMLDivElement | null>(null);
  const approvalRef = useRef<HTMLDivElement | null>(null);
  const execTimerRef = useRef<number | null>(null);

  const activeProject = useMemo(
    () => tenantProjects.find((p) => p.id === activeTicket?.projectId),
    [tenantProjects, activeTicket?.projectId]
  );

  useEffect(() => {
    return () => {
      if (execTimerRef.current) window.clearTimeout(execTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!activeTicket) return;
    setSelectedStage(activeTicket.state);
    if (activeTicket.state === 'NEEDS_INFO') {
      clarificationRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (activeTicket.state === 'SPEC_APPROVAL' || activeTicket.state === 'ESCALATED') {
      approvalRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeTicket?.id, activeTicket?.state]);

  const ticketApprovals = useMemo(
    () =>
      activeTicket
        ? tenantApprovals.filter((a) => a.ticketId === activeTicket.id && a.status === 'Pending')
        : [],
    [activeTicket, tenantApprovals]
  );

  const ticketEvents = useMemo(
    () =>
      activeTicket
        ? tenantEvents.filter((e) => e.ticketId === activeTicket.id).slice(0, 10)
        : [],
    [activeTicket, tenantEvents]
  );

  const latestSpec = activeTicket?.requirementSpecs[activeTicket.requirementSpecs.length - 1];
  const latestImpl = activeTicket?.implementationReports[activeTicket.implementationReports.length - 1];
  const latestTest = activeTicket?.testReports[activeTicket.testReports.length - 1];
  const latestReview = activeTicket?.reviewReports[activeTicket.reviewReports.length - 1];
  const latestMerge = activeTicket?.mergeResults[activeTicket.mergeResults.length - 1];

  const nextDescriptor = activeTicket ? getNextStepDescriptor(activeTicket) : null;
  const stageHint = STAGE_HINTS[selectedStage];
  const agentMeta = stageHint.agentId ? AGENT_DEFINITIONS[stageHint.agentId] : null;
  const displayStageModel = useMemo(() => {
    if (!agentMeta || !stageHint.agentId) return null;
    if (!isProd) return agentMeta.model;
    if (stageHint.agentId === 'A5') return 'Deterministic 9-Gate Script';
    return prodLive.ai.configured
      ? `${prodLive.ai.provider}:${prodLive.ai.agentModels[stageHint.agentId]}`
      : 'AI Not Configured';
  }, [agentMeta, stageHint.agentId, isProd, prodLive.ai]);

  const activeProgress = useMemo(
    () =>
      activeTicket
        ? computeTaskProgress(
            activeTicket,
            tenantApprovals.filter((a) => a.ticketId === activeTicket.id),
            activeProject
          )
        : null,
    [activeTicket, tenantApprovals, activeProject]
  );

  const timing = useLiveExecutionTiming(activeTicket, autoRun);

  const activeStepIdx = useMemo(() => {
    if (!activeTicket) return 0;
    if (activeProgress) {
      return Math.max(0, Math.min(pipelineSteps.length - 1, activeProgress.currentStepNum - 1));
    }
    const idx = pipelineSteps.findIndex((s) => s.states.includes(activeTicket.state));
    return idx >= 0 ? idx : 0;
  }, [activeTicket, activeProgress, pipelineSteps]);

  const isThisAutoRunning = Boolean(
    activeTicket && autoRun.ticketId === activeTicket.id && autoRun.status === 'running'
  );
  const isThisPaused = Boolean(
    activeTicket && autoRun.ticketId === activeTicket.id && autoRun.status === 'paused'
  );

  const handleNextStepClick = () => {
    if (!activeTicket) return;
    if (execTimerRef.current) window.clearTimeout(execTimerRef.current);
    setIsExecuting(true);
    runNextStep(activeTicket.id);
    execTimerRef.current = window.setTimeout(() => {
      setIsExecuting(false);
    }, 220);
  };

  const handleFillRealisticAnswers = () => {
    if (!latestSpec) return;
    const preset: Record<string, string> = {};
    latestSpec.open_questions.forEach((q) => {
      if (q.number === 1) preset[q.id] = 'Mark breached at exact deadline (now >= deadline).';
      else if (q.number === 2) preset[q.id] = 'Use each client tenant configured timezone.';
      else preset[q.id] = 'Dashboard badge only; email notifications are out of scope.';
    });
    setClarificationInputs(preset);
  };

  const handleSubmitClarification = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTicket) return;
    const res = answerClarification(activeTicket.id, clarificationInputs);
    if (res.ok) setClarificationInputs({});
  };

  const activeJsonContract = useMemo(() => {
    if (['NEW', 'ANALYZING', 'NEEDS_INFO', 'SPEC_APPROVAL', 'READY_FOR_DEV'].includes(selectedStage) && latestSpec) {
      return { name: `RequirementSpec v${latestSpec.version}`, payload: latestSpec };
    }
    if (['DEVELOPING', 'CI'].includes(selectedStage) && latestImpl) {
      return { name: `ImplementationReport v${latestImpl.version}`, payload: latestImpl };
    }
    if (['TESTING', 'TESTS_FAILED'].includes(selectedStage) && latestTest) {
      return { name: `TestReport #${latestTest.iteration}`, payload: latestTest };
    }
    if (['IN_REVIEW', 'CHANGES_REQUESTED', 'VERIFIED'].includes(selectedStage) && latestReview) {
      return { name: `ReviewReport #${latestReview.iteration}`, payload: latestReview };
    }
    if (['MERGING', 'MERGED_TO_DEVELOP'].includes(selectedStage) && latestMerge) {
      return { name: `MergeResult v${latestMerge.version}`, payload: latestMerge };
    }
    return null;
  }, [selectedStage, latestSpec, latestImpl, latestTest, latestReview, latestMerge]);

  const stepBusy = isExecuting || (isProd && prodActionLoading);

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      {/* Clean Page Header & Quick Controls */}
      <div className="flex flex-col justify-between gap-4 border-b border-neutral-200 pb-5 lg:flex-row lg:items-end">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-neutral-900">
            Live Delivery Pipeline
          </h1>
          <p className="mt-1 text-sm text-neutral-600">
            {isProd
              ? 'Execute live PostgreSQL + AI agent steps across A1–A5 with full audit persistence.'
              : 'Click Next Step to complete each stage and watch the next independent agent take over.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={autoLaunching || (isProd && prodActionLoading && autoRun.status !== 'running')}
            onClick={() =>
              autoRun.status === 'running' ? pauseAutoRun() : void startAutoPipeline()
            }
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold text-white shadow-sm transition disabled:opacity-50',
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
                <Play className="h-3.5 w-3.5 fill-current" />
                {isProd && prodLive.jira.connected ? 'Start Auto (Sync Jira)' : 'Start Auto'}
              </>
            )}
          </button>
          {isProd && prodLive.jira.connected && (
            <button
              type="button"
              disabled={prodActionLoading}
              onClick={() => void syncJiraTickets()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-50"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', prodActionLoading && 'animate-spin')} />
              Sync Jira
            </button>
          )}
          <button
            type="button"
            data-testid="open-importer-btn"
            onClick={() => setImporterOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3.5 py-2 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
          >
            <Upload className="h-3.5 w-3.5" />
            Import Jira / JSON
          </button>
          <Link
            href="/tasks/new"
            className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3.5 py-2 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
          >
            <Plus className="h-3.5 w-3.5" /> New Task
          </Link>
        </div>
      </div>

      {/* Compact Scenario & Ticket Selector Bar (Demo scenarios hidden in Prod mode) */}
      {state.appMode === 'demo' ? (
        <div className="flex flex-col gap-3 rounded-xl border border-neutral-200 bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-neutral-500">Scenario:</span>
              <select
                id="scenario-selector"
                data-testid="scenario-selector"
                value={state.simulation.scenarioId}
                onChange={(e) => selectScenario(e.target.value as DemoScenarioId, false)}
                className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-1.5 text-xs font-semibold text-neutral-900"
              >
                {DEMO_SCENARIOS.map((sc) => (
                  <option key={sc.id} value={sc.id}>
                    #{sc.number} {sc.shortTitle}
                  </option>
                ))}
              </select>
              <button
                type="button"
                data-testid="start-scenario-btn"
                onClick={() => selectScenario(state.simulation.scenarioId, false)}
                className="rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
              >
                Start Fresh
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-neutral-500">Ticket:</span>
              <select
                id="active-ticket-selector"
                data-testid="active-ticket-selector"
                value={activeTicket?.id ?? ''}
                onChange={(e) => selectActiveTicket(e.target.value)}
                className="max-w-xs rounded-lg border border-neutral-200 bg-neutral-50 px-2.5 py-1.5 text-xs font-semibold text-neutral-900"
              >
                {tenantTickets.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.key} · {t.state} · {t.title.slice(0, 36)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Clean 1-Click Scenario Pills */}
          <div className="flex flex-wrap gap-1.5 border-t border-neutral-100 pt-3">
            {DEMO_SCENARIOS.map((sc) => {
              const isSelected = state.simulation.scenarioId === sc.id;
              const isFailure = [
                'testing_failure_recovery',
                'review_changes_requested',
                'max_loop_reached',
                'merge_gate_failure',
                'integration_failure',
                'flaky_test',
                'prompt_injection',
              ].includes(sc.id);
              const isHuman = ['clarification_required', 'high_risk_feature'].includes(sc.id);
              return (
                <button
                  key={sc.id}
                  type="button"
                  data-testid={`quick-scenario-${sc.id}`}
                  onClick={() => selectScenario(sc.id, false)}
                  className={cn(
                    'rounded-md border px-2.5 py-1 text-[11px] font-medium transition',
                    isSelected
                      ? 'border-neutral-900 bg-neutral-900 text-white'
                      : isFailure
                      ? 'border-rose-200 bg-rose-50/40 text-rose-800 hover:bg-rose-50'
                      : isHuman
                      ? 'border-amber-200 bg-amber-50/40 text-amber-900 hover:bg-amber-50'
                      : 'border-emerald-200 bg-emerald-50/40 text-emerald-800 hover:bg-emerald-50'
                  )}
                >
                  {sc.number}. {sc.shortTitle}
                </button>
              );
            })}
          </div>
        </div>
      ) : tenantTickets.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-200 bg-white p-4">
          <span className="text-xs font-semibold text-blue-900">
            Production Pipeline — Showing your real tasks only ({tenantTickets.length})
          </span>
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-neutral-500">Task:</span>
            <select
              id="active-ticket-selector"
              data-testid="active-ticket-selector"
              value={activeTicket?.id ?? ''}
              onChange={(e) => selectActiveTicket(e.target.value)}
              className="max-w-xs rounded-lg border border-neutral-200 bg-neutral-50 px-2.5 py-1.5 text-xs font-semibold text-neutral-900"
            >
              {tenantTickets.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.key} · {t.state} · {t.title.slice(0, 36)}
                </option>
              ))}
            </select>
          </div>
        </div>
      ) : null}

      {/* Clean Prod Empty State when zero production tasks exist */}
      {!activeTicket && (
        <div
          data-testid="workflow-empty-state"
          className="rounded-2xl border border-dashed border-neutral-300 bg-white p-12 text-center"
        >
          <FolderGit2 className="mx-auto h-8 w-8 text-neutral-400" />
          <h2 className="mt-3 text-base font-bold text-neutral-900">
            {state.appMode === 'prod'
              ? 'No production tasks running yet'
              : 'No active ticket selected'}
          </h2>
          <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-neutral-500">
            {state.appMode === 'prod'
              ? 'Production Mode contains zero dummy data. Connect Jira, GitHub & Claude in the Setup Guide, add your real project, and create or import a task to execute the 5-agent pipeline.'
              : 'Create a task or import a Jira user story to start stepping through the 5-agent pipeline.'}
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            {state.appMode === 'prod' && (
              <Link
                href="/guide"
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
              >
                Open Setup Guide <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            )}
            <Link
              href="/projects"
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-4 py-2 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
            >
              Add Project
            </Link>
            <Link
              href="/tasks/new"
              className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-4 py-2 text-xs font-semibold text-white hover:bg-neutral-800"
            >
              <Plus className="h-3.5 w-3.5" /> Create Task
            </Link>
          </div>
        </div>
      )}

      {/* MAIN CLEAN SPLIT WORKSPACE: Left = Visual Running/Done Step Rail | Right = Focused Active Step */}
      {activeTicket && nextDescriptor && (
        <div className="grid gap-6 lg:grid-cols-12">
          {/* LEFT: Unmistakable Step-by-Step Execution Rail */}
          <div className="rounded-xl border border-neutral-200 bg-white p-4 lg:col-span-4">
            <div className="flex items-center justify-between border-b border-neutral-100 pb-3">
              <div>
                <h2 className="flex items-center text-xs font-bold uppercase tracking-wider text-neutral-500">
                  Execution Progress
                  <InfoTooltip
                    title="Isolated 5-Agent Execution"
                    description="Each agent (A1–A5) runs in a separate sandbox with zero shared chat memory. Agents only pass validated JSON contracts between steps so testing (A3) and code review (A4) stay completely independent."
                  />
                </h2>
                <p className="mt-0.5 text-[11px] text-neutral-500">
                  Every agent runs in its own isolated sandbox
                </p>
              </div>
              <span className="rounded-md bg-neutral-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-neutral-700">
                Step {Math.min(7, activeStepIdx + 1)}/7
              </span>
            </div>

            <div className="mt-3 space-y-1">
              {pipelineSteps.map((step, idx) => {
                const stepStage = activeProgress?.stages.find((st) => st.id === step.id);
                const stageStatus = stepStage?.status ?? 'PENDING';
                const isCompleted = stageStatus === 'PASS';
                const isFailureLoop = stageStatus === 'FAIL';
                const isHumanWaiting = stageStatus === 'ACTION';
                const isStoppedStep = stageStatus === 'STOPPED';
                const isCurrent =
                  stageStatus === 'RUNNING' ||
                  (idx === activeStepIdx && !isCompleted && !isFailureLoop && !isHumanWaiting && !isStoppedStep);

                return (
                  <React.Fragment key={step.id}>
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedStage(
                          step.states.includes(activeTicket.state)
                            ? activeTicket.state
                            : (isFailureLoop || isHumanWaiting) && activeTicket.state === 'ESCALATED'
                            ? 'ESCALATED'
                            : step.states[0]
                        )
                      }
                      className={cn(
                        'flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-all',
                        isFailureLoop
                          ? 'border-rose-300 bg-rose-50/70 ring-1 ring-rose-200'
                          : isHumanWaiting
                          ? 'border-amber-300 bg-amber-50/70 ring-1 ring-amber-200'
                          : isStoppedStep
                          ? 'border-rose-200 bg-rose-50/40'
                          : isCurrent
                          ? 'border-blue-400 bg-blue-50/60 ring-1 ring-blue-200'
                          : isCompleted
                          ? 'border-neutral-100 bg-white hover:bg-neutral-50'
                          : 'border-transparent bg-transparent opacity-60 hover:opacity-90'
                      )}
                    >
                      {/* Status Indicator Circle */}
                      <div className="mt-0.5 shrink-0">
                        {isCompleted ? (
                          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-600 text-white">
                            <Check className="h-3.5 w-3.5 stroke-[2.5]" />
                          </span>
                        ) : isFailureLoop ? (
                          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-rose-600 text-white">
                            <XCircle className="h-3.5 w-3.5" />
                          </span>
                        ) : isHumanWaiting ? (
                          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-amber-500 text-white">
                            <AlertTriangle className="h-3.5 w-3.5" />
                          </span>
                        ) : isStoppedStep ? (
                          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-rose-300 text-rose-900">
                            <Square className="h-3 w-3 fill-current" />
                          </span>
                        ) : isCurrent ? (
                          <span className="relative flex h-6 w-6 items-center justify-center rounded-full bg-blue-600 text-white">
                            {isExecuting ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <span className="h-2 w-2 rounded-full bg-white animate-pulse" />
                            )}
                          </span>
                        ) : (
                          <span className="flex h-6 w-6 items-center justify-center rounded-full border border-neutral-300 bg-white font-mono text-[11px] font-semibold text-neutral-500">
                            {step.stepNum}
                          </span>
                        )}
                      </div>

                      {/* Step Copy */}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-bold text-neutral-900">
                            {step.title}
                          </span>
                          {isCompleted && (
                            <span className="shrink-0 font-mono text-[10px] font-bold text-emerald-700">
                              DONE
                            </span>
                          )}
                          {isStoppedStep && (
                            <span className="shrink-0 rounded-full bg-rose-200 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-rose-900">
                              STOPPED
                            </span>
                          )}
                          {(isCurrent || isFailureLoop || isHumanWaiting) && !isCompleted && (
                            <span
                              className={cn(
                                'shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase',
                                isFailureLoop
                                  ? 'bg-rose-600 text-white'
                                  : isHumanWaiting
                                  ? 'bg-amber-500 text-white'
                                  : 'bg-blue-600 text-white'
                              )}
                            >
                              {isFailureLoop
                                ? activeTicket.state === 'TESTS_FAILED' ||
                                  activeTicket.state === 'CHANGES_REQUESTED'
                                  ? 'LOOP BACK'
                                  : 'FAILED'
                                : isHumanWaiting
                                ? 'ACTION'
                                : 'RUNNING'}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[11px] text-neutral-600">
                          {step.agentLabel} · <span className="font-mono text-[10px]">{step.model}</span>
                        </div>
                        {isFailureLoop && stepStage?.summary ? (
                          <div className="mt-1 line-clamp-2 text-[10px] font-medium text-rose-700">
                            {stepStage.summary}
                          </div>
                        ) : (
                          step.isolationNote && (
                            <div className="mt-1 text-[10px] font-medium text-neutral-500">
                              {step.isolationNote}
                            </div>
                          )
                        )}
                      </div>
                    </button>

                    {/* Clean Independent Handoff Connector between steps */}
                    {idx < PIPELINE_STEPS.length - 1 && (
                      <div className="flex items-center gap-2 pl-6 py-0.5">
                        <div className="h-3.5 w-px bg-neutral-200" />
                        <span className="font-mono text-[9px] text-neutral-400">
                          validated JSON handoff
                        </span>
                      </div>
                    )}
                  </React.Fragment>
                );
              })}
            </div>

            {/* Master Branch Hard Rule Footnote */}
            <div className="mt-4 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50/50 px-3 py-2 text-[11px] text-rose-900">
              <Lock className="h-3.5 w-3.5 shrink-0 text-rose-600" />
              <span>
                Merges end at <strong>{activeTicket.targetBranch || 'develop'}</strong>.{' '}
                <strong>{activeProject?.integrationConfig?.protectedBranch || 'master'}</strong> requires human release.
              </span>
            </div>
          </div>

          {/* RIGHT: Clean Focused Workspace for the Active Step */}
          <div className="space-y-5 lg:col-span-8">
            {/* Primary Action Card */}
            <div className="rounded-xl border border-neutral-200 bg-white p-5">
              <div className="flex flex-col gap-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      data-testid="active-ticket-key"
                      className="font-mono text-xs font-bold text-neutral-900"
                    >
                      {activeTicket.key}
                    </span>
                    <WorkflowStateBadge state={activeTicket.state} />
                    <RiskBadge risk={activeTicket.risk} />
                    {isThisAutoRunning && (
                      <span
                        data-testid="auto-run-active-badge"
                        className="inline-flex items-center gap-1 rounded-full bg-blue-600 px-2 py-0.5 font-mono text-[10px] font-bold text-white"
                      >
                        <Loader2 className="h-3 w-3 animate-spin" /> AUTO-RUNNING
                      </span>
                    )}
                    {isThisPaused && (
                      <span
                        data-testid="auto-run-paused-badge"
                        className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-900"
                      >
                        <Pause className="h-3 w-3" /> PAUSED
                      </span>
                    )}
                    {(isThisAutoRunning || timing.elapsedSec > 0) && (
                      <span
                        data-testid="workflow-live-timing"
                        className="inline-flex items-center gap-1 rounded-full bg-neutral-100 px-2 py-0.5 font-mono text-[10px] font-semibold text-neutral-700"
                      >
                        <Clock className="h-3 w-3 text-blue-600" />
                        {timing.elapsedLabel}
                        {isThisAutoRunning && timing.remainingLabel
                          ? ` · ${timing.remainingLabel}`
                          : ''}
                      </span>
                    )}
                    <span className="inline-flex items-center font-mono text-[11px] text-neutral-500">
                      Loops {activeTicket.loopCount}/{activeTicket.maxLoops}
                      <InfoTooltip
                        title="Shared Retry Loop Cap"
                        description="Tracks how many times A3 (Testing) or A4 (Code Review) returned this PR to A2 for fixes. After 3 total loops, autonomous execution stops and escalates to a human engineer."
                      />
                    </span>
                  </div>
                  <h2 className="mt-2 text-lg font-bold tracking-tight text-neutral-900">
                    {activeTicket.title}
                  </h2>
                  <p className="mt-0.5 text-xs text-neutral-500">
                    Project: <strong className="text-neutral-800">{activeProject?.name ?? activeTicket.repositoryName}</strong>
                    {activeTicket.headSha && (
                      <>
                        {' · '}Commit <code className="font-mono font-semibold text-neutral-800">{activeTicket.headSha}</code>
                      </>
                    )}
                  </p>
                </div>

                {/* Auto-Run + Manual Step + Side Tracker Controls */}
                <div className="flex flex-wrap items-center gap-2">
                  {activeTicket.aiEligible && !nextDescriptor.isTerminal && (
                    isThisAutoRunning ? (
                      <button
                        type="button"
                        data-testid="auto-run-pause-btn"
                        onClick={pauseAutoRun}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-amber-600"
                      >
                        <Pause className="h-3.5 w-3.5" />
                        <span>Pause</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-testid="auto-run-start-btn"
                        disabled={stepBusy}
                        onClick={() =>
                          isThisPaused ? resumeAutoRun(activeTicket.id) : startAutoRun(activeTicket.id)
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-emerald-700 disabled:opacity-50"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" />
                        <span>{isThisPaused ? 'Resume Auto' : 'Start Auto'}</span>
                      </button>
                    )
                  )}

                  <button
                    type="button"
                    data-testid="run-next-step-btn"
                    disabled={nextDescriptor.isTerminal || stepBusy}
                    onClick={handleNextStepClick}
                    className="inline-flex items-center gap-2 rounded-lg bg-neutral-900 px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-emerald-600"
                  >
                    {stepBusy ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>{isProd ? 'Running Live Agent...' : 'Completing Step...'}</span>
                      </>
                    ) : (
                      <>
                        <span>{nextDescriptor.buttonLabel}</span>
                        {!nextDescriptor.isTerminal && <ArrowRight className="h-3.5 w-3.5" />}
                        {activeTicket.state === 'MERGED_TO_DEVELOP' && <CheckCircle2 className="h-3.5 w-3.5" />}
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    data-testid="open-task-tracker-btn"
                    onClick={() => openTaskTracker(activeTicket.id)}
                    title="Open Human Task Detail & Pass/Fail Side Tracker"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2.5 text-xs font-bold text-blue-900 hover:bg-blue-100"
                  >
                    <PanelRightOpen className="h-3.5 w-3.5" />
                    <span>Track Side UI</span>
                  </button>

                  {isProd ? (
                    <button
                      type="button"
                      onClick={() => void refreshProdStatus()}
                      title="Refresh live state from PostgreSQL"
                      className="rounded-lg border border-neutral-200 bg-white p-2.5 text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900"
                    >
                      <RefreshCw className={cn('h-3.5 w-3.5', prodActionLoading && 'animate-spin')} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={restartScenario}
                      title="Restart scenario"
                      className="rounded-lg border border-neutral-200 bg-white p-2.5 text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                  )}

                  <button
                    type="button"
                    data-testid="stop-workflow-btn"
                    disabled={stepBusy}
                    onClick={() => stopWorkflow(activeTicket.id)}
                    title="Stop workflow"
                    className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                  </button>
                </div>
              </div>

              {/* Live Progress & Pass/Fail Summary Strip */}
              {activeProgress && (
                <div className="mt-4 space-y-2 border-t border-neutral-100 pt-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-[200px] flex-1 items-center gap-3">
                      <div className="h-2 flex-1 overflow-hidden rounded-full bg-neutral-100">
                        <div
                          className={cn(
                            'h-full rounded-full transition-all duration-300',
                            activeProgress.isMerged
                              ? 'bg-emerald-500'
                              : activeProgress.hasFailure
                              ? 'bg-rose-500'
                              : 'bg-blue-600'
                          )}
                          style={{ width: `${Math.max(6, activeProgress.percent)}%` }}
                        />
                      </div>
                      <span className="font-mono text-[11px] font-bold text-neutral-700">
                        {activeProgress.percent}% · Step {activeProgress.currentStepNum}/{activeProgress.totalSteps}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 font-mono text-[11px]">
                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-bold text-emerald-700">
                        ✓ {activeProgress.passedChecks} Pass
                      </span>
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 font-bold',
                          activeProgress.failedChecks > 0
                            ? 'bg-rose-50 text-rose-700'
                            : 'bg-neutral-100 text-neutral-500'
                        )}
                      >
                        ✕ {activeProgress.failedChecks} Fail
                      </span>
                      <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-neutral-600">
                        {activeProgress.pendingChecks} Pending
                      </span>
                    </div>
                  </div>
                  {activeProgress.hasFailure && activeProgress.failureReason ? (
                    <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-[11px] font-medium text-rose-800">
                      <strong className="font-semibold">Failure / Escalation:</strong> {activeProgress.failureReason}
                    </div>
                  ) : (
                    timing.phaseText &&
                    (isThisAutoRunning || isThisPaused) && (
                      <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-1.5 text-[11px] font-medium text-blue-900">
                        {timing.phaseText}
                      </div>
                    )
                  )}
                </div>
              )}
            </div>

            {/* INLINE CLARIFICATION Q&A (only when NEEDS_INFO) */}
            {activeTicket.state === 'NEEDS_INFO' && latestSpec && (
              <div
                ref={clarificationRef}
                data-testid="clarification-panel"
                className="scroll-mt-24 rounded-xl border border-amber-300 bg-amber-50/70 p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="flex items-center gap-2 text-sm font-bold text-amber-950">
                      <AlertTriangle className="h-4 w-4 text-amber-600" />
                      A1 Needs Clarification Before Development Can Start
                    </h3>
                    <p className="mt-0.5 text-xs text-amber-900/80">
                      Clarity score: <strong>{latestSpec.clarity_score}</strong>. Answer these questions to generate Spec v2.
                    </p>
                  </div>
                  {!isProd && (
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        data-testid="fill-answers-btn"
                        onClick={handleFillRealisticAnswers}
                        className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 hover:bg-amber-100"
                      >
                        Auto-Fill Answers
                      </button>
                      <button
                        type="button"
                        onClick={() => triggerClarificationTimer(activeTicket.id, '24h_reminder')}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-amber-900"
                      >
                        <Clock className="h-3 w-3" /> 24h Reminder
                      </button>
                      <button
                        type="button"
                        onClick={() => triggerClarificationTimer(activeTicket.id, '72h_stalled')}
                        className="inline-flex items-center gap-1 rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-neutral-700"
                      >
                        <FastForward className="h-3 w-3" /> 72h Stalled
                      </button>
                    </div>
                  )}
                </div>

                <form onSubmit={handleSubmitClarification} className="mt-4 space-y-2.5">
                  {latestSpec.open_questions.map((q) => (
                    <div key={q.id} className="rounded-lg border border-amber-200 bg-white p-3">
                      <label htmlFor={`clarify-${q.id}`} className="block text-xs font-semibold text-neutral-900">
                        {q.number}. {q.question}
                      </label>
                      <input
                        id={`clarify-${q.id}`}
                        data-testid={`clarify-input-${q.number}`}
                        type="text"
                        value={clarificationInputs[q.id] ?? ''}
                        onChange={(e) =>
                          setClarificationInputs((prev) => ({ ...prev, [q.id]: e.target.value }))
                        }
                        placeholder="Type answer..."
                        className="mt-1.5 w-full rounded-md border border-neutral-200 px-3 py-1.5 text-xs"
                      />
                    </div>
                  ))}
                  <div className="flex justify-end pt-1">
                    <button
                      type="submit"
                      data-testid="submit-clarifications-btn"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-4 py-2 text-xs font-semibold text-white hover:bg-neutral-800"
                    >
                      <Send className="h-3.5 w-3.5" /> Submit Answers &amp; Resume A1
                    </button>
                  </div>
                </form>
              </div>
            )}

            {/* INLINE HUMAN APPROVAL / ESCALATION RECOVERY */}
            {(activeTicket.state === 'ESCALATED' || ticketApprovals.length > 0) && (
              <div
                ref={approvalRef}
                data-testid="inline-approval-panel"
                className="scroll-mt-24 rounded-xl border border-rose-200 bg-rose-50/50 p-5"
              >
                <div className="flex items-center gap-2 text-sm font-bold text-rose-900">
                  <ShieldAlert className="h-4 w-4 text-rose-600" />
                  {activeTicket.state === 'ESCALATED'
                    ? 'Escalated to Human — Switch AI Model / Key & Retry'
                    : `Human Approval Required (${ticketApprovals.length})`}
                </div>
                <div className="mt-3 space-y-2.5">
                  {activeTicket.state === 'ESCALATED' && (
                    <EscalationModelSwitchBox
                      ticket={activeTicket}
                      project={activeProject}
                      approval={ticketApprovals.find((a) => a.type === 'Escalation decision')}
                    />
                  )}
                  {ticketApprovals.map((apr) => {
                    const isEscalationCard =
                      activeTicket.state === 'ESCALATED' && apr.type === 'Escalation decision';
                    return (
                      <div key={apr.id} className="rounded-lg border border-rose-200 bg-white p-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <div className="text-xs font-bold text-neutral-900">{apr.type}</div>
                            <p className="mt-0.5 text-xs text-neutral-600">{apr.reason}</p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            {!isEscalationCard && (
                              <button
                                type="button"
                                data-testid={`inline-approve-${apr.type.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
                                onClick={() => actOnApproval(apr.id, 'Approved', 'Approved in Live Pipeline')}
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                              </button>
                            )}
                            <input
                              type="text"
                              value={rejectReason}
                              onChange={(e) => setRejectReason(e.target.value)}
                              placeholder="Reason to reject..."
                              className="w-36 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const res = actOnApproval(apr.id, 'Rejected', rejectReason);
                                if (res.ok) setRejectReason('');
                              }}
                              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                            >
                              Reject
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* CLEAN FOCUSED AGENT CARD (De-cluttered, Scannable, Clear Independence) */}
            <div
              data-testid="live-stage-guide"
              className="rounded-xl border border-neutral-200 bg-white p-5 space-y-4"
            >
              {/* Agent Independence Header */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-100 pb-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-bold text-blue-700">
                      {selectedStage}
                    </span>
                    <span className="text-xs font-semibold text-neutral-900">
                      {stageHint.actorLabel}
                    </span>
                    {displayStageModel && (
                      <span className="rounded bg-neutral-100 px-2 py-0.5 font-mono text-[10px] font-semibold text-neutral-700">
                        {displayStageModel}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-neutral-600">{stageHint.headline}</p>
                </div>
                <div className="flex flex-wrap gap-1">
                  {stageHint.systemsUsed.slice(0, 3).map((sys) => (
                    <span
                      key={`${sys.system}-${sys.shortLabel}`}
                      className={cn(
                        'rounded border px-2 py-0.5 font-mono text-[10px] font-semibold',
                        SYSTEM_BADGE_STYLES[sys.system]
                      )}
                    >
                      {sys.system}
                    </span>
                  ))}
                </div>
              </div>

              {/* Concise 2-Column Split: How Agent Runs Independently vs Live Result */}
              <div className="grid gap-4 md:grid-cols-2">
                {/* Left: Input -> Execution -> Next Decision */}
                <div className="space-y-3 text-xs">
                  <div className="rounded-lg bg-neutral-50 p-3">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-neutral-500">
                      1. Triggered By
                    </div>
                    <p className="mt-1 leading-relaxed text-neutral-800">{nextDescriptor.incomingCall}</p>
                  </div>

                  <div className="rounded-lg bg-neutral-50 p-3">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-neutral-500">
                      2. Independent Sandbox Execution
                    </div>
                    <p className="mt-1 text-[11px] text-neutral-600">{stageHint.agentIsolationDetail}</p>
                    <ul className="mt-2 space-y-1 text-[11px] text-neutral-800">
                      {stageHint.howItWorks.map((line, i) => (
                        <li key={i}>• {line}</li>
                      ))}
                    </ul>
                  </div>

                  <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-3">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-blue-800">
                      3. Next Step Based on Output
                    </div>
                    <p className="mt-1 leading-relaxed text-blue-950">{nextDescriptor.decisionSummary}</p>
                  </div>
                </div>

                {/* Right: Clean Live Agent Output */}
                <div className="flex flex-col justify-between rounded-lg border border-neutral-200 bg-neutral-50/50 p-4 text-xs">
                  <div>
                    <div className="flex items-center justify-between border-b border-neutral-200/80 pb-2">
                      <span className="font-semibold text-neutral-900">Agent Response Output</span>
                      <Link
                        href={`/tasks/${activeTicket.id}`}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-600 hover:underline"
                      >
                        Full 9-Tab Report <ExternalLink className="h-3 w-3" />
                      </Link>
                    </div>

                    <div className="mt-3 space-y-2.5">
                      {selectedStage === 'ESCALATED' ? (
                        <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-rose-900">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="font-bold">Escalated / Halted for Human Takeover</div>
                            <button
                              type="button"
                              onClick={() =>
                                approvalRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                              }
                              className="rounded-md bg-rose-600 px-2.5 py-1 text-[10px] font-bold text-white hover:bg-rose-700"
                            >
                              Switch AI Model / Retry ↑
                            </button>
                          </div>
                          <p className="mt-1 text-[11px]">
                            {activeTicket.escalationSummary || 'Autonomous execution stopped for human takeover.'}
                          </p>
                        </div>
                      ) : ['DEVELOPING', 'CI'].includes(selectedStage) && latestImpl ? (
                        <>
                          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                            <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-2 py-0.5 font-bold text-emerald-900">
                              <GitPullRequest className="h-3 w-3" /> PR #{latestImpl.pull_request.number} → develop
                            </span>
                            <span className="text-emerald-700 font-bold">+{latestImpl.total_added_lines}</span>
                            <span className="text-rose-700 font-bold">-{latestImpl.total_removed_lines}</span>
                          </div>
                          <p className="text-[11px] text-neutral-700">{latestImpl.implementation_summary}</p>
                          <pre className="max-h-36 overflow-auto rounded-lg bg-neutral-950 p-2.5 font-mono text-[10px] text-emerald-300">
                            {latestImpl.files_changed[0]?.diff_preview}
                          </pre>
                        </>
                      ) : ['TESTING', 'TESTS_FAILED'].includes(selectedStage) && latestTest ? (
                        <>
                          <div className="flex items-center justify-between">
                            <span className="font-mono font-semibold">TestReport #{latestTest.iteration}</span>
                            <span
                              className={cn(
                                'rounded px-2 py-0.5 font-mono text-[10px] font-bold',
                                latestTest.verdict === 'PASS'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-rose-100 text-rose-800'
                              )}
                            >
                              {latestTest.verdict}
                            </span>
                          </div>
                          <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
                            {latestTest.suites.map((s) => (
                              <div key={s.name} className="rounded border border-neutral-200 bg-white px-2.5 py-1.5">
                                {s.name}: <span className="text-emerald-700 font-bold">{s.passed}✓</span>{' '}
                                {s.failed > 0 && <span className="text-rose-600 font-bold">{s.failed}✗</span>}
                              </div>
                            ))}
                          </div>
                          {latestTest.failures[0] && (
                            <div className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-[11px] text-rose-900">
                              <div className="font-mono font-bold">{latestTest.failures[0].test}</div>
                              <div className="mt-0.5">Cause: {latestTest.failures[0].likely_cause}</div>
                            </div>
                          )}
                          {latestTest.flaky[0] && (
                            <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-950">
                              Flaky test passed isolated rerun → opened quarantine ticket <strong>{latestTest.flaky[0].quarantine_ticket}</strong>.
                            </div>
                          )}
                        </>
                      ) : ['IN_REVIEW', 'CHANGES_REQUESTED', 'VERIFIED'].includes(selectedStage) && latestReview ? (
                        <>
                          <div className="flex items-center justify-between">
                            <span className="font-mono font-semibold">ReviewReport #{latestReview.iteration}</span>
                            <span
                              className={cn(
                                'rounded px-2 py-0.5 font-mono text-[10px] font-bold',
                                latestReview.verdict === 'APPROVE'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-amber-100 text-amber-900'
                              )}
                            >
                              {latestReview.verdict}
                            </span>
                          </div>
                          {latestReview.findings[0] ? (
                            <div className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-[11px] text-rose-950">
                              <div className="font-mono font-bold">
                                [{latestReview.findings[0].severity}] {latestReview.findings[0].file}:{latestReview.findings[0].line}
                              </div>
                              <p className="mt-0.5">{latestReview.findings[0].issue}</p>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 font-semibold text-emerald-800">
                              <CheckCircle2 className="h-4 w-4" /> Approved — 0 blocking issues.
                            </div>
                          )}
                        </>
                      ) : ['MERGING', 'MERGED_TO_DEVELOP'].includes(selectedStage) && latestMerge ? (
                        <>
                          <div className="flex items-center justify-between">
                            <span className="font-mono font-semibold">9 Deterministic Merge Gates</span>
                            <span
                              className={cn(
                                'rounded px-2 py-0.5 font-mono text-[10px] font-bold',
                                latestMerge.merge_status === 'MERGED'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-rose-100 text-rose-800'
                              )}
                            >
                              {latestMerge.merge_status}
                            </span>
                          </div>
                          <div className="space-y-1 text-[11px]">
                            {latestMerge.gates_checked.slice(0, 6).map((g) => (
                              <div key={g.id} className="flex items-center gap-1.5">
                                {g.passed ? (
                                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                                ) : (
                                  <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-600" />
                                )}
                                <span className="truncate">{g.label}</span>
                              </div>
                            ))}
                          </div>
                        </>
                      ) : latestSpec ? (
                        <>
                          <div className="flex items-center gap-2 font-mono text-[11px]">
                            <span className="rounded bg-blue-100 px-2 py-0.5 font-bold text-blue-900">
                              Spec v{latestSpec.version} · {latestSpec.status}
                            </span>
                            <span className="text-neutral-600">Clarity {latestSpec.clarity_score}</span>
                          </div>
                          <p className="text-[11px] leading-relaxed text-neutral-700">{latestSpec.summary}</p>
                          {latestSpec.acceptance_criteria[0] && (
                            <div className="rounded border border-neutral-200 bg-white p-2.5 text-[11px] text-neutral-700">
                              <strong className="font-mono text-blue-700">AC1:</strong> Given{' '}
                              {latestSpec.acceptance_criteria[0].given}, when {latestSpec.acceptance_criteria[0].when}, then{' '}
                              {latestSpec.acceptance_criteria[0].then}.
                            </div>
                          )}
                        </>
                      ) : (
                        <div className="rounded-lg border border-dashed border-neutral-300 bg-white p-4 text-neutral-500">
                          Click <strong>{nextDescriptor.buttonLabel}</strong> above to execute this step and inspect the live output.
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Active Project Context Footer */}
                  <div className="mt-4 flex items-center justify-between border-t border-neutral-200 pt-2.5 text-[11px] text-neutral-500">
                    <span className="inline-flex items-center gap-1 truncate">
                      <FolderGit2 className="h-3.5 w-3.5 text-emerald-600" />
                      Context: <strong className="text-neutral-800">{activeProject?.name ?? activeTicket.repositoryName}</strong>
                    </span>
                    <div className="inline-flex shrink-0 items-center">
                      <button
                        type="button"
                        onClick={() => setShowExtraDetails((v) => !v)}
                        className="inline-flex items-center gap-1 font-semibold text-neutral-700 hover:text-neutral-900"
                      >
                        <FileCode2 className="h-3.5 w-3.5" />
                        {state.appMode === 'prod'
                          ? showExtraDetails
                            ? 'Hide JSON Contract'
                            : 'JSON Contract'
                          : showExtraDetails
                          ? 'Hide JSON & Prod Swap'
                          : 'JSON & Prod Swap'}
                        {showExtraDetails ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                      </button>
                      <InfoTooltip
                        title="Validated JSON Handoff Contract"
                        description="Inspect the exact structured JSON artifact (RequirementSpec, ImplementationReport, TestReport, ReviewReport, or MergeResult) passed to the next isolated agent."
                        side="left"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Optional Collapsible Raw JSON (+ Production Swap only in Sandbox) */}
              {showExtraDetails && (
                <div
                  className={cn(
                    'grid gap-4 border-t border-neutral-100 pt-4',
                    state.appMode === 'prod' ? 'grid-cols-1' : 'md:grid-cols-2'
                  )}
                >
                  {state.appMode !== 'prod' && (
                    <div className="space-y-2 text-xs">
                      <div className="font-semibold text-neutral-900">Production Runtime Mapping</div>
                      {stageHint.productionReplacement.map((swap, i) => (
                        <div key={i} className="space-y-1 rounded-lg border border-neutral-200 bg-neutral-50 p-3 text-[11px]">
                          <div><strong>Local:</strong> <span className="font-mono">{swap.demoNow}</span></div>
                          <div><strong>Production:</strong> <span className="font-mono text-emerald-800">{swap.realProduction}</span></div>
                          <div className="text-neutral-600">{swap.howToReplace}</div>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="text-xs">
                    <div className="font-semibold text-neutral-900">
                      {activeJsonContract ? `Validated Contract: ${activeJsonContract.name}` : 'Validated JSON Contract'}
                    </div>
                    <pre className="mt-1.5 max-h-48 overflow-auto rounded-lg bg-neutral-950 p-3 font-mono text-[10px] text-emerald-300">
                      {activeJsonContract
                        ? JSON.stringify(activeJsonContract.payload, null, 2)
                        : '// Advance this step to generate the validated JSON contract.'}
                    </pre>
                  </div>
                </div>
              )}
            </div>

            {/* Compact Recent Activity Strip */}
            {ticketEvents.length > 0 && (
              <div className="rounded-xl border border-neutral-200 bg-white p-4">
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span className="font-semibold text-neutral-900">Latest Transitions</span>
                  <Link href="/audit" className="font-medium text-blue-600 hover:underline">
                    Full Audit Log
                  </Link>
                </div>
                <div className="space-y-1.5">
                  {ticketEvents.slice(0, 3).map((evt) => (
                    <div key={evt.id} className="flex items-center justify-between gap-3 text-xs text-neutral-700">
                      <span className="truncate">
                        <strong className="font-mono text-[11px] text-neutral-900">{evt.agentId}:</strong> {evt.summary}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-neutral-400">
                        {formatTimeShort(evt.timestamp)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Full 2D Interactive State Machine Graph (Always available cleanly below the fold) */}
      {activeTicket && (
        <WorkflowGraph
          ticket={activeTicket}
          selectedStage={selectedStage}
          onSelectStage={setSelectedStage}
          showHints={false}
        />
      )}

      {/* Direct Jira / JSON / User Story Importer Modal */}
      <TicketInputImporter open={importerOpen} onClose={() => setImporterOpen(false)} />
    </div>
  );
}
