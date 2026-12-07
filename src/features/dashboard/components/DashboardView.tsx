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
  GitMerge,
  ListTodo,
  Lock,
  Plus,
  RefreshCw,
  Workflow,
} from 'lucide-react';
import { useWorkspace } from '@/hooks/useWorkspace';
import { formatCurrency } from '@/lib/utils/format';
import { PriorityBadge, RiskBadge, WorkflowStateBadge } from '@/components/shared/StatusBadges';
import { InfoTooltip } from '@/components/shared/InfoTooltip';

export function DashboardView() {
  const {
    state,
    prodLive,
    prodActionLoading,
    tenantTickets,
    tenantProjects,
    tenantApprovals,
    selectScenario,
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

  return (
    <div className="mx-auto max-w-6xl space-y-8">
      {/* Clean, Restrained Header Hero */}
      <div className="flex flex-col justify-between gap-5 border-b border-neutral-200 pb-7 lg:flex-row lg:items-end">
        <div className="max-w-2xl">
          <div className="inline-flex items-center gap-2 rounded-full border border-neutral-200 bg-white px-3 py-1 text-[11px] font-medium text-neutral-600">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isProd
                  ? prodLive.database.connected
                    ? 'bg-emerald-600'
                    : 'bg-blue-600'
                  : 'bg-emerald-500'
              }`}
            />
            {isProd
              ? prodLive.database.connected
                ? `Live Production · PostgreSQL (${prodLive.database.latencyMs ?? 0}ms)`
                : 'Live Production Workspace'
              : 'Interactive Sandbox Workspace'}
          </div>
          <h1 className="mt-3 text-2xl font-bold tracking-tight text-neutral-900 sm:text-3xl">
            From Ticket to Verified Code in <code className="font-mono text-emerald-700">develop</code>.
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-neutral-600">
            Five independent AI agents move eligible tasks from Jira to tested, reviewed pull requests. Each agent runs in its own isolated container with a fresh context window — and only humans can release to <code className="font-mono text-rose-700">master</code>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href="/workflow"
            data-testid="dashboard-open-workflow-btn"
            className="inline-flex items-center gap-2 rounded-lg bg-neutral-900 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-neutral-800"
          >
            <Workflow className="h-4 w-4" />
            Open Live Pipeline
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
          {isProd && prodLive.jira.connected && (
            <button
              type="button"
              disabled={prodActionLoading}
              onClick={() => void syncJiraTickets()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${prodActionLoading ? 'animate-spin' : ''}`} />
              Sync Jira Issues
            </button>
          )}
          <Link
            href="/guide"
            className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-4 py-2.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
          >
            <BookOpen className="h-4 w-4 text-blue-600" />
            Setup Guide
          </Link>
        </div>
      </div>

      {/* Clean 4-Metric Strip */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <MetricTile
          label="Projects Onboarded"
          value={metrics.projects}
          href="/projects"
          tooltip={{
            title: 'Projects Onboarded',
            description: 'Total repositories configured with CLAUDE.md architecture context, diff limits, test commands, and dedicated GitHub/Jira webhooks.',
          }}
        />
        <MetricTile
          label="Active Tickets"
          value={metrics.active}
          href="/workflow"
          tooltip={{
            title: 'Active AI Pipeline Tickets',
            description: 'AI-eligible tasks currently progressing through A1 (Spec), A2 (Code), CI, A3 (Tests), A4 (Review), or A5 (Merge Gate).',
          }}
        />
        <MetricTile
          label="Pending Approvals"
          value={metrics.pendingApprovals}
          href="/approvals"
          tooltip={{
            title: 'Pending Human Approvals',
            description: 'High-risk spec sign-offs, QA/review gates, or 3-loop escalations waiting for a human engineer decision before resuming.',
          }}
        />
        <MetricTile
          label="Merged to develop"
          value={metrics.merged}
          href="/tasks"
          testId="kpi-merged-count"
          tooltip={{
            title: 'Verified Merges to develop',
            description: 'Tickets that passed all 9 deterministic A5 merge gates and merged into develop. Production releases to master are always human-controlled.',
          }}
        />
      </div>

      {/* Clear 3-Step "How You Use This Platform" */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-neutral-900">How to Use MSP Delivery</h2>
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
            <h3 className="mt-3 text-sm font-bold text-neutral-900">Create or Sync a Task</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-neutral-600">
              Create a development ticket in the 4-step wizard, sync live issues from Jira Cloud, or trigger tasks via authenticated webhooks.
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
            <h3 className="mt-3 text-sm font-bold text-neutral-900">Run 5 Independent Agents</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-neutral-600">
              Track A1 (Spec) → A2 (Code) → A3 (Tests First) → A4 (Review) → A5 (Merge Gate) with real PostgreSQL persistence and approval gates.
            </p>
            <div className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-neutral-900 group-hover:text-blue-600">
              Run Live Pipeline <ArrowRight className="h-3.5 w-3.5" />
            </div>
          </Link>
        </div>
      </section>

      {/* Live Infrastructure & Budget Telemetry (Prod Mode) OR Demo Scenarios (Demo Mode) */}
      {isProd ? (
        <section className="rounded-xl border border-neutral-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-100 pb-4">
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 text-emerald-600" />
              <div>
                <h2 className="text-sm font-bold text-neutral-900">Live Production Telemetry</h2>
                <p className="text-xs text-neutral-500">
                  Real-time status from PostgreSQL, AI engine, GitHub, Jira, and cost guardrails.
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

          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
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
                  description="Live connection status for GitHub (repos, branches, PRs) and Jira Cloud (issue sync and webhooks)."
                />
              </div>
              <div className="mt-1 font-bold text-neutral-900">
                {prodLive.github.connected ? 'GitHub Live' : 'GitHub Pending'} ·{' '}
                {prodLive.jira.connected ? 'Jira Live' : 'Jira Pending'}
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
              <p className="text-xs text-neutral-500">Jump straight into the step-by-step pipeline</p>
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

      {/* Clean Recent Tickets Table */}
      <section className="rounded-xl border border-neutral-200 bg-white">
        <div className="flex items-center justify-between border-b border-neutral-100 px-5 py-4">
          <div className="flex items-center gap-2">
            <GitMerge className="h-4 w-4 text-neutral-500" />
            <h2 className="text-sm font-bold text-neutral-900">
              {isProd ? 'Production Tickets' : 'Recent Tickets'}
            </h2>
          </div>
          <Link href="/tasks" className="text-xs font-semibold text-blue-600 hover:underline">
            View all ({tenantTickets.length}) →
          </Link>
        </div>
        {tenantTickets.length === 0 ? (
          <div className="px-5 py-10 text-center text-xs text-neutral-500">
            <p className="font-semibold text-neutral-800">
              {isProd ? 'No production tickets yet.' : 'No tickets in this workspace yet.'}
            </p>
            <p className="mt-1">
              {isProd
                ? 'Onboard your real project first, then create or import a task to run it through the 5-agent pipeline.'
                : 'Create a task or run a scenario from the Live Pipeline.'}
            </p>
            <div className="mt-4 flex justify-center gap-2">
              <Link
                href="/projects"
                className="rounded-lg border border-neutral-300 bg-white px-3.5 py-2 font-semibold text-neutral-800 hover:bg-neutral-50"
              >
                Add Project
              </Link>
              <Link
                href="/tasks/new"
                className="rounded-lg bg-neutral-900 px-3.5 py-2 font-semibold text-white hover:bg-neutral-800"
              >
                + Create Task
              </Link>
            </div>
          </div>
        ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-neutral-100 bg-neutral-50 text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
              <tr>
                <th className="px-5 py-2.5">Ticket</th>
                <th className="px-4 py-2.5">Current Stage</th>
                <th className="px-4 py-2.5">Risk</th>
                <th className="px-4 py-2.5">Priority</th>
                <th className="px-4 py-2.5 text-right">Loops</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {tenantTickets.slice(0, 6).map((ticket) => (
                <tr key={ticket.id} className="hover:bg-neutral-50/80">
                  <td className="px-5 py-3">
                    <Link href={`/tasks/${ticket.id}`} className="group block">
                      <span className="font-mono font-bold text-neutral-900 group-hover:text-blue-600">
                        {ticket.key}
                      </span>
                      <span className="ml-2 font-medium text-neutral-700">{ticket.title}</span>
                    </Link>
                  </td>
                  <td className="px-4 py-3">
                    <WorkflowStateBadge state={ticket.state} />
                  </td>
                  <td className="px-4 py-3">
                    <RiskBadge risk={ticket.risk} />
                  </td>
                  <td className="px-4 py-3">
                    <PriorityBadge priority={ticket.priority} />
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-neutral-600">
                    {ticket.loopCount}/{ticket.maxLoops}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        )}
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
