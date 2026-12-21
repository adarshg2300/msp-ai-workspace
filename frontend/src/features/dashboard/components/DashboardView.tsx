'use client';

import React, { useMemo } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  BookOpen,
  Bot,
  CheckCircle2,
  Database,
  FolderGit2,
  ListTodo,
  Loader2,
  Lock,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Square,
  Workflow,
} from 'lucide-react';
import { useWorkspace } from '@/hooks/useWorkspace';
import { formatCurrency, formatTimeShort } from '@/lib/utils/format';
import { InfoTooltip } from '@/components/shared/InfoTooltip';
import { BranchPolicySelector } from '@/components/shared/BranchPolicySelector';
import { AppinventivIcon, AppinventivLogo } from '@/components/shared/AppinventivBrand';
import { DashboardWorkbench } from './DashboardWorkbench';

export function DashboardView() {
  const {
    state,
    prodLive,
    prodActionLoading,
    autoRun,
    autoLaunching,
    jiraAutoSyncing,
    tenantTickets,
    tenantProjects,
    tenantApprovals,
    selectScenario,
    startAutoPipeline,
    pauseAutoRun,
    stopWorkflow,
    syncJiraTickets,
  } = useWorkspace();

  const metrics = useMemo(() => {
    const active = tenantTickets.filter(
      (t) =>
        t.aiEligible &&
        !['MERGED_TO_DEVELOP', 'STOPPED', 'REJECTED', 'NEW'].includes(t.state)
    );
    const pendingApprovals = tenantApprovals.filter((a) => a.status === 'Pending').length;
    const merged = tenantTickets.filter((t) => t.state === 'MERGED_TO_DEVELOP').length;
    return {
      projects: tenantProjects.length,
      active: active.length,
      pendingApprovals,
      merged,
    };
  }, [tenantTickets, tenantProjects, tenantApprovals]);

  const isProd = state.appMode === 'prod';
  const isAutoRunning = autoRun.status === 'running';

  return (
    <div className="mx-auto max-w-6xl space-y-7">
      {/* Flagship Appinventiv Product Hero Banner */}
      <section
        data-testid="appinventiv-hero-banner"
        className="relative overflow-hidden rounded-2xl border border-[#0092FF]/25 bg-[#07162E] p-6 text-white shadow-elevated sm:p-7"
      >
        {/* Appinventiv Blue Ambient Glow & Engineering Grid */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage:
              'radial-gradient(circle at 8% 12%, rgba(0, 146, 255, 0.30), transparent 46%), radial-gradient(circle at 92% 85%, rgba(56, 189, 248, 0.20), transparent 44%), linear-gradient(rgba(255,255,255,0.03) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.03) 1px, transparent 1px)',
            backgroundSize: '100% 100%, 100% 100%, 34px 34px, 34px 34px',
          }}
        />

        {/* Subtle Oversized Appinventiv Icon Watermark */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-10 -top-10 hidden opacity-[0.07] sm:block"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/brand/appinventiv-icon.png"
            alt=""
            className="h-56 w-56 rounded-[2.5rem] object-contain"
          />
        </div>

        <div className="relative z-10 flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
          <div className="max-w-2xl">
            {/* Brand Lockup + Live Environment Badges */}
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="inline-flex items-center gap-2.5 rounded-xl border border-white/15 bg-white/[0.07] px-3 py-1.5 backdrop-blur-sm">
                <AppinventivLogo variant="light" height={20} />
                <span className="h-3.5 w-px bg-white/20" />
                <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-[#93CFFD]">
                  MSP AI SUITE
                </span>
              </div>

              <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.06] px-3 py-1 text-[11px] font-medium text-slate-200 backdrop-blur-sm">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    isProd
                      ? prodLive.database.connected
                        ? 'bg-emerald-400'
                        : 'bg-[#0092FF]'
                      : 'bg-emerald-400'
                  }`}
                />
                {isProd
                  ? prodLive.database.connected
                    ? `Live Production · PostgreSQL (${prodLive.database.latencyMs ?? 0}ms)`
                    : 'Live Production Workspace'
                  : 'Interactive Sandbox Workspace'}
              </div>

              {isProd && prodLive.jira.connected && (
                <div
                  data-testid="jira-autosync-badge"
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#0092FF]/40 bg-[#0092FF]/20 px-3 py-1 text-[11px] font-semibold text-[#DBEFFE]"
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      jiraAutoSyncing || prodLive.jira.autoSync?.syncing
                        ? 'bg-[#60B4FA] animate-ping'
                        : 'bg-emerald-400'
                    }`}
                  />
                  <span>
                    {jiraAutoSyncing || prodLive.jira.autoSync?.syncing
                      ? 'Jira Auto-Syncing...'
                      : 'Jira Auto-Sync ON'}
                    {prodLive.jira.autoSync?.lastSyncedAt
                      ? ` · ${formatTimeShort(prodLive.jira.autoSync.lastSyncedAt)}`
                      : ''}
                  </span>
                  <button
                    type="button"
                    title="Force immediate Jira sync now"
                    disabled={jiraAutoSyncing || prodActionLoading}
                    onClick={() => void syncJiraTickets()}
                    className="ml-0.5 rounded p-0.5 text-[#93CFFD] hover:bg-white/10 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${jiraAutoSyncing ? 'animate-spin' : ''}`}
                    />
                  </button>
                </div>
              )}
            </div>

            <h1 className="mt-4 text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
              From Ticket to Verified Code in{' '}
              <code className="rounded-lg border border-emerald-400/30 bg-emerald-500/15 px-2 py-0.5 font-mono text-emerald-300">
                develop
              </code>
              .
            </h1>
            <p className="mt-2.5 text-sm leading-relaxed text-slate-300">
              Engineered by <strong className="font-semibold text-white">Appinventiv</strong> — five independent AI agents automatically sync Jira tickets, author specs, write tested code &amp; PRs, and let you approve &amp; review everything right here.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {isAutoRunning ? (
              <>
                <button
                  type="button"
                  data-testid="dashboard-pause-auto-btn"
                  onClick={pauseAutoRun}
                  className="inline-flex items-center gap-2 rounded-xl bg-amber-500 px-4 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-amber-600"
                >
                  <Pause className="h-4 w-4" />
                  Pause Auto
                </button>
                {autoRun.ticketId && (
                  <button
                    type="button"
                    onClick={() => stopWorkflow(autoRun.ticketId!)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/40 bg-rose-500/20 px-3.5 py-2.5 text-xs font-bold text-rose-100 hover:bg-rose-500/30"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                    Stop
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                data-testid="dashboard-start-auto-btn"
                disabled={autoLaunching || (isProd && prodActionLoading)}
                onClick={() => void startAutoPipeline()}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-emerald-600 disabled:opacity-50"
              >
                {autoLaunching ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Syncing Jira &amp; Starting...
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4 fill-current" />
                    {isProd && prodLive.jira.connected
                      ? 'Start Auto (Sync Jira & Run)'
                      : 'Start Auto'}
                  </>
                )}
              </button>
            )}

            <Link
              href="/workflow"
              data-testid="dashboard-open-workflow-btn"
              className="inline-flex items-center gap-2 rounded-xl bg-[#0092FF] px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:bg-[#0077DB]"
            >
              <Workflow className="h-4 w-4" />
              Open Live Pipeline
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <Link
              href="/guide"
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/20 bg-white/10 px-4 py-2.5 text-xs font-semibold text-white backdrop-blur-sm transition hover:bg-white/20"
            >
              <BookOpen className="h-4 w-4 text-[#60B4FA]" />
              Setup Guide
            </Link>
          </div>
        </div>

        {/* Bottom Subtle Brand Capability Strip */}
        <div className="relative z-10 mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-3.5 text-[11px] text-slate-300">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="inline-flex items-center gap-1.5 font-medium text-white">
              <AppinventivIcon size={18} className="rounded-md p-0.5 ring-white/20" />
              Appinventiv AI Delivery Engine
            </span>
            <span className="text-white/25">·</span>
            <span>5 Isolated Agents (A1–A5)</span>
            <span className="hidden text-white/25 sm:inline">·</span>
            <span className="hidden sm:inline">9 Deterministic Merge Gates</span>
          </div>
          <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[#93CFFD]">
            master Protected · develop Auto-Merge
          </span>
        </div>
      </section>

      {/* Clean 4-Metric Strip */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <MetricTile
          label="Projects Onboarded"
          value={metrics.projects}
          href="/projects"
          tooltip={{
            title: 'Projects Onboarded',
            description:
              'Total repositories configured with CLAUDE.md architecture context, diff limits, test commands, and dedicated GitHub/Jira webhooks.',
          }}
        />
        <MetricTile
          label="Active Tickets"
          value={metrics.active}
          href="/workflow"
          tooltip={{
            title: 'Active AI Pipeline Tickets',
            description:
              'AI-eligible tasks currently progressing through A1 (Spec), A2 (Code), CI, A3 (Tests), A4 (Review), or A5 (Merge Gate).',
          }}
        />
        <MetricTile
          label="Pending Approvals"
          value={metrics.pendingApprovals}
          href="/approvals"
          tooltip={{
            title: 'Pending Human Approvals',
            description:
              'High-risk spec sign-offs, QA/review gates, or 3-loop escalations waiting for a human engineer decision before resuming.',
          }}
        />
        <MetricTile
          label="Merged to develop"
          value={metrics.merged}
          href="/tasks"
          testId="kpi-merged-count"
          tooltip={{
            title: 'Verified Merges to develop',
            description:
              'Tickets that passed all 9 deterministic A5 merge gates and merged into develop. Production releases to master are always human-controlled.',
          }}
        />
      </div>

      {/* Project Branch Policy Selector (Protected Master + Working Target PR Branch) */}
      {tenantProjects[0] && (
        <BranchPolicySelector project={tenantProjects[0]} compact />
      )}

      {/* All-in-One Dashboard Workbench: Approvals + Generated Code/Diffs + Spec + Tests + Merge Controls */}
      <DashboardWorkbench />

      {/* Live Infrastructure & Budget Telemetry (Prod Mode) OR Demo Scenarios (Demo Mode) */}
      {isProd ? (
        <section className="rounded-xl border border-neutral-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-100 pb-4">
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 text-emerald-600" />
              <div>
                <h2 className="text-sm font-bold text-neutral-900">Live Production Telemetry</h2>
                <p className="text-xs text-neutral-500">
                  Real-time status from separate Backend API, PostgreSQL, AI engine, GitHub, and automatic Jira sync.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Link
                href="/integrations"
                className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
              >
                Manage Webhooks
              </Link>
              <Link
                href="/projects"
                className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-neutral-800"
              >
                <FolderGit2 className="h-3.5 w-3.5" /> Manage Projects
              </Link>
            </div>
          </div>

          <div className="mt-4 grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg border border-neutral-200 bg-neutral-50/70 p-3">
              <div className="flex items-center text-[11px] font-medium text-neutral-500">
                Database
                <InfoTooltip
                  title="Live PostgreSQL Health"
                  description="Shows live database connectivity and query round-trip latency for all Production projects, tickets, and audit events."
                />
              </div>
              <div className="mt-1 font-bold text-neutral-900">
                {prodLive.database.connected
                  ? `PostgreSQL Live (${prodLive.database.latencyMs ?? 0}ms)`
                  : 'Not Connected'}
              </div>
            </div>
            <div className="rounded-lg border border-neutral-200 bg-neutral-50/70 p-3">
              <div className="flex items-center text-[11px] font-medium text-neutral-500">
                AI Model Engine
                <InfoTooltip
                  title="Configured AI Model"
                  description="Active LLM provider and default model running Agents A1–A4 in Production Mode."
                />
              </div>
              <div className="mt-1 truncate font-mono font-bold text-neutral-900">
                {prodLive.ai.configured
                  ? `${prodLive.ai.provider.toUpperCase()} · ${prodLive.ai.model}`
                  : 'Not Configured'}
              </div>
            </div>
            <div className="rounded-lg border border-neutral-200 bg-neutral-50/70 p-3">
              <div className="flex items-center text-[11px] font-medium text-neutral-500">
                GitHub &amp; Jira
                <InfoTooltip
                  title="External Integrations"
                  description="Live connection status for GitHub (repos, branches, PRs) and Jira Cloud (automatic background issue sync & webhooks)."
                />
              </div>
              <div className="mt-1 font-bold text-neutral-900">
                {prodLive.github.connected ? 'GitHub Live' : 'GitHub Pending'} ·{' '}
                {prodLive.jira.connected ? 'Jira Auto-Sync' : 'Jira Pending'}
              </div>
            </div>
            <div className="rounded-lg border border-neutral-200 bg-neutral-50/70 p-3">
              <div className="flex items-center text-[11px] font-medium text-neutral-500">
                Monthly Spend / Cap
                <InfoTooltip
                  title="Monthly AI Budget Hard-Stop"
                  description="Total LLM spend this month vs your hard-stop ceiling. If spend reaches the cap, agents pause automatically to prevent runaway API bills."
                />
              </div>
              <div className="mt-1 font-mono font-bold text-neutral-900">
                {prodLive.budget
                  ? `${formatCurrency(prodLive.budget.currentMonthSpendUsd)} / ${formatCurrency(prodLive.budget.monthlyBudgetUsd)}`
                  : '—'}
              </div>
            </div>
          </div>
        </section>
      ) : (
        <section className="rounded-xl border border-neutral-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-neutral-900">Try Any Delivery or Failure Scenario</h2>
              <p className="text-xs text-neutral-500">
                Launch straight into auto-execution or inspect step-by-step right here
              </p>
            </div>
            <Link href="/agents" className="text-xs font-semibold text-blue-600 hover:underline">
              See All 5 Agents →
            </Link>
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            {(
              [
                { id: 'happy_path', label: 'Happy Path (End-to-End)', style: 'border-emerald-200 bg-emerald-50/60 text-emerald-800 hover:bg-emerald-100' },
                { id: 'clarification_required', label: 'Clarification Q&A', style: 'border-amber-200 bg-amber-50/60 text-amber-900 hover:bg-amber-100' },
                { id: 'high_risk_feature', label: 'High-Risk Human Approval', style: 'border-amber-200 bg-amber-50/60 text-amber-900 hover:bg-amber-100' },
                { id: 'testing_failure_recovery', label: 'Test Failure & Recovery', style: 'border-rose-200 bg-rose-50/60 text-rose-800 hover:bg-rose-100' },
                { id: 'review_changes_requested', label: 'Code Review Blocking Bug', style: 'border-rose-200 bg-rose-50/60 text-rose-800 hover:bg-rose-100' },
                { id: 'max_loop_reached', label: '3-Loop Escalation', style: 'border-rose-200 bg-rose-50/60 text-rose-800 hover:bg-rose-100' },
                { id: 'merge_gate_failure', label: 'Commit SHA Mismatch Block', style: 'border-rose-200 bg-rose-50/60 text-rose-800 hover:bg-rose-100' },
                { id: 'prompt_injection', label: 'Prompt Injection Blocked', style: 'border-rose-200 bg-rose-50/60 text-rose-800 hover:bg-rose-100' },
              ] as const
            ).map((s) => (
              <Link
                key={s.id}
                href="/workflow"
                onClick={() => selectScenario(s.id, false)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${s.style}`}
              >
                {s.label}
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Clear 3-Step "How You Use This Platform" */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-neutral-900">How to Use Appinventiv MSP Delivery</h2>
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-neutral-500">
            <Lock className="h-3 w-3 text-rose-600" /> AI merges to develop only
          </span>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          <Link
            href="/projects"
            className="group rounded-xl border border-neutral-200 bg-white p-5 transition hover:border-neutral-300 hover:shadow-sm"
          >
            <div className="flex items-center justify-between text-xs font-semibold text-neutral-400">
              <span>01</span>
              <FolderGit2 className="h-4 w-4 text-neutral-700" />
            </div>
            <h3 className="mt-3 text-sm font-bold text-neutral-900">Add Project &amp; Context</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-neutral-600">
              Select a repository and configure its <code className="font-mono">CLAUDE.md</code>, business rules, and test commands so all 5 agents understand that exact codebase.
            </p>
            <div className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-neutral-900 group-hover:text-blue-600">
              Open Projects <ArrowRight className="h-3.5 w-3.5" />
            </div>
          </Link>

          <Link
            href="/tasks/new"
            className="group rounded-xl border border-neutral-200 bg-white p-5 transition hover:border-neutral-300 hover:shadow-sm"
          >
            <div className="flex items-center justify-between text-xs font-semibold text-neutral-400">
              <span>02</span>
              <ListTodo className="h-4 w-4 text-neutral-700" />
            </div>
            <h3 className="mt-3 text-sm font-bold text-neutral-900">Auto-Sync Jira or Create Task</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-neutral-600">
              Issues sync automatically from Jira Cloud in the background and on &ldquo;Start Auto&rdquo; — or create a custom task anytime in the 4-step wizard.
            </p>
            <div className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-neutral-900 group-hover:text-blue-600">
              Create New Task <Plus className="h-3.5 w-3.5" />
            </div>
          </Link>

          <Link
            href="/workflow"
            className="group rounded-xl border border-neutral-200 bg-white p-5 transition hover:border-neutral-300 hover:shadow-sm"
          >
            <div className="flex items-center justify-between text-xs font-semibold text-neutral-400">
              <span>03</span>
              <Bot className="h-4 w-4 text-neutral-700" />
            </div>
            <h3 className="mt-3 text-sm font-bold text-neutral-900">Review, Approve &amp; Merge</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-neutral-600">
              Inspect generated code diffs, approve high-risk gates, and track A1 → A5 right from this Dashboard or the dedicated Live Pipeline view.
            </p>
            <div className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-neutral-900 group-hover:text-blue-600">
              Run Live Pipeline <ArrowRight className="h-3.5 w-3.5" />
            </div>
          </Link>
        </div>
      </section>
    </div>
  );
}

function MetricTile({
  label,
  value,
  href,
  testId,
  tooltip,
}: {
  label: string;
  value: number;
  href: string;
  testId?: string;
  tooltip?: { title: string; description: string };
}) {
  return (
    <Link
      href={href}
      className="rounded-xl border border-neutral-200 bg-white p-4 transition hover:border-neutral-300"
    >
      <div className="flex items-center text-xs font-medium text-neutral-500">
        <span>{label}</span>
        {tooltip && (
          <InfoTooltip
            title={tooltip.title}
            description={tooltip.description}
            side="bottom"
          />
        )}
      </div>
      <div
        data-testid={testId}
        className="mt-1.5 flex items-baseline justify-between font-mono text-2xl font-bold text-neutral-900"
      >
        <span>{value}</span>
        <CheckCircle2 className="h-4 w-4 text-neutral-300" />
      </div>
    </Link>
  );
}
