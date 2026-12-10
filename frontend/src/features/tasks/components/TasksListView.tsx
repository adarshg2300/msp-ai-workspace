'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Filter,
  Loader2,
  PanelRightOpen,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  Workflow,
} from 'lucide-react';
import type { PriorityLevel, RiskLevel, WorkflowState } from '@/domain/models/types';
import { useWorkspace } from '@/hooks/useWorkspace';
import { cn, formatCurrency, formatDateTime } from '@/lib/utils/format';
import { computeTaskProgress } from '@/lib/utils/taskProgress';
import {
  PriorityBadge,
  RiskBadge,
  WorkflowStateBadge,
} from '@/components/shared/StatusBadges';
import { InfoTooltip } from '@/components/shared/InfoTooltip';

const PAGE_SIZE = 6;

export function TasksListView() {
  const {
    state,
    tenantTickets,
    tenantProjects,
    tenantApprovals,
    autoRun,
    backendAutoRuns,
    selectActiveTicket,
    startAutoRun,
    pauseAutoRun,
    resumeAutoRun,
    openTaskTracker,
    refreshProdStatus,
  } = useWorkspace();
  const isProd = state.appMode === 'prod';

  const [syncingJira, setSyncingJira] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const handleSyncFromJira = async () => {
    setSyncingJira(true);
    setSyncMessage(null);
    try {
      const res = await fetch('/api/prod/tickets/sync-jira', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (!res.ok || !json?.ok) {
        setSyncMessage(json?.error?.message || 'Jira sync failed.');
      } else {
        const d = json.data;
        setSyncMessage(
          d.importedCount > 0
            ? `Synced ${d.importedCount} new issue(s) from Jira Cloud (${d.importedKeys.join(', ')}).`
            : `Scanned ${d.scanned} Jira issue(s) — all already up to date.`
        );
        await refreshProdStatus();
      }
    } catch (err) {
      setSyncMessage(err instanceof Error ? err.message : 'Network error syncing Jira.');
    } finally {
      setSyncingJira(false);
    }
  };

  const handleDeleteTicket = async (ticketId: string) => {
    setDeletingId(ticketId);
    try {
      const res = await fetch(`/api/prod/tickets/${encodeURIComponent(ticketId)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        await refreshProdStatus();
      }
    } finally {
      setDeletingId(null);
    }
  };

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<WorkflowState | 'ALL'>('ALL');
  const [riskFilter, setRiskFilter] = useState<RiskLevel | 'ALL'>('ALL');
  const [priorityFilter, setPriorityFilter] = useState<PriorityLevel | 'ALL'>('ALL');
  const [repoFilter, setRepoFilter] = useState<string>('ALL');
  const [assigneeFilter, setAssigneeFilter] = useState<string>('ALL');
  const [dateRange, setDateRange] = useState<'ALL' | '24H' | '7D'>('ALL');
  const [sortBy, setSortBy] = useState<'updatedAt' | 'priority' | 'cost'>('updatedAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);

  const repositories = useMemo(
    () => Array.from(new Set(tenantTickets.map((t) => t.repositoryName))),
    [tenantTickets]
  );

  const assignees = useMemo(
    () => Array.from(new Set(tenantTickets.map((t) => t.assignee))),
    [tenantTickets]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const nowMs = Date.now();
    const priorityRank: Record<PriorityLevel, number> = {
      Critical: 4,
      High: 3,
      Medium: 2,
      Low: 1,
    };

    const list = tenantTickets.filter((t) => {
      if (
        q &&
        !t.key.toLowerCase().includes(q) &&
        !t.title.toLowerCase().includes(q) &&
        !t.description.toLowerCase().includes(q) &&
        !t.category.toLowerCase().includes(q)
      ) {
        return false;
      }
      if (statusFilter !== 'ALL' && t.state !== statusFilter) return false;
      if (riskFilter !== 'ALL' && t.risk !== riskFilter) return false;
      if (priorityFilter !== 'ALL' && t.priority !== priorityFilter) return false;
      if (repoFilter !== 'ALL' && t.repositoryName !== repoFilter) return false;
      if (assigneeFilter !== 'ALL' && t.assignee !== assigneeFilter) return false;
      if (dateRange !== 'ALL') {
        const ageMs = nowMs - new Date(t.createdAt).getTime();
        const limit = dateRange === '24H' ? 86400000 : 7 * 86400000;
        if (ageMs > limit) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'updatedAt') {
        cmp = new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime();
      } else if (sortBy === 'priority') {
        cmp = priorityRank[a.priority] - priorityRank[b.priority];
      } else {
        cmp = a.estimatedCostUsd - b.estimatedCostUsd;
      }
      return sortDir === 'desc' ? -cmp : cmp;
    });

    return list;
  }, [
    tenantTickets,
    search,
    statusFilter,
    riskFilter,
    priorityFilter,
    repoFilter,
    assigneeFilter,
    dateRange,
    sortBy,
    sortDir,
  ]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginated = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const toggleSort = (col: typeof sortBy) => {
    if (sortBy === col) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortBy(col);
      setSortDir('desc');
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-ink-900">Tasks &amp; Tickets</h1>
          <p className="text-xs text-ink-500">
            Manage AI-eligible software tickets and human-only out-of-scope tasks across {tenantProjects.length} projects.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start">
          {isProd && (
            <button
              type="button"
              disabled={syncingJira}
              onClick={handleSyncFromJira}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-ink-800 hover:bg-surface-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncingJira ? 'animate-spin' : ''}`} />
              {syncingJira ? 'Syncing Jira...' : 'Sync from Jira'}
            </button>
          )}
          <Link
            href="/tasks/new"
            data-testid="tasks-create-btn"
            className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-4 py-2 text-xs font-bold text-white shadow-sm hover:bg-neutral-800"
          >
            <Plus className="h-4 w-4 stroke-[2.5]" />
            Create New Task
          </Link>
        </div>
      </div>

      {syncMessage && (
        <div className="rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-semibold text-blue-900">
          {syncMessage}
        </div>
      )}

      {/* Filters Bar */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-card">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
          <div className="relative sm:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-ink-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search key, title, category..."
              aria-label="Search tickets"
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-8 pr-3 text-xs text-ink-900"
            />
          </div>

          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as WorkflowState | 'ALL');
              setPage(1);
            }}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-ink-800"
          >
            <option value="ALL">All Statuses</option>
            <option value="NEW">NEW</option>
            <option value="ANALYZING">ANALYZING</option>
            <option value="NEEDS_INFO">NEEDS_INFO</option>
            <option value="SPEC_APPROVAL">SPEC_APPROVAL</option>
            <option value="DEVELOPING">DEVELOPING</option>
            <option value="TESTING">TESTING</option>
            <option value="IN_REVIEW">IN_REVIEW</option>
            <option value="MERGED_TO_DEVELOP">MERGED_TO_DEVELOP</option>
            <option value="ESCALATED">ESCALATED</option>
            <option value="STALLED">STALLED</option>
            <option value="STOPPED">STOPPED</option>
          </select>

          <select
            aria-label="Filter by risk"
            value={riskFilter}
            onChange={(e) => {
              setRiskFilter(e.target.value as RiskLevel | 'ALL');
              setPage(1);
            }}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-ink-800"
          >
            <option value="ALL">All Risks</option>
            <option value="low">Low Risk</option>
            <option value="medium">Medium Risk</option>
            <option value="high">High Risk</option>
          </select>

          <select
            aria-label="Filter by priority"
            value={priorityFilter}
            onChange={(e) => {
              setPriorityFilter(e.target.value as PriorityLevel | 'ALL');
              setPage(1);
            }}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-ink-800"
          >
            <option value="ALL">All Priorities</option>
            <option value="Critical">Critical</option>
            <option value="High">High</option>
            <option value="Medium">Medium</option>
            <option value="Low">Low</option>
          </select>

          <select
            aria-label="Filter by repository"
            value={repoFilter}
            onChange={(e) => {
              setRepoFilter(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-ink-800"
          >
            <option value="ALL">All Repositories</option>
            {repositories.map((repo) => (
              <option key={repo} value={repo}>
                {repo}
              </option>
            ))}
          </select>

          <div className="flex gap-2">
            <select
              aria-label="Filter by assignee"
              value={assigneeFilter}
              onChange={(e) => {
                setAssigneeFilter(e.target.value);
                setPage(1);
              }}
              className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-medium text-ink-800"
            >
              <option value="ALL">All Assignees</option>
              {assignees.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by date"
              value={dateRange}
              onChange={(e) => setDateRange(e.target.value as 'ALL' | '24H' | '7D')}
              className="rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-medium text-ink-800"
            >
              <option value="ALL">Any Date</option>
              <option value="24H">24h</option>
              <option value="7D">7d</option>
            </select>
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-card">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-surface-50 text-[11px] font-semibold uppercase tracking-wide text-ink-500">
              <tr>
                <th className="px-4 py-3">Ticket &amp; Category</th>
                <th className="px-4 py-3">Repository</th>
                <th className="px-4 py-3">
                  <span className="inline-flex items-center">
                    State
                    <InfoTooltip
                      title="Workflow State"
                      description="Current stage in the deterministic state machine: NEW → ANALYZING (A1) → DEVELOPING (A2) → CI → TESTING (A3) → IN_REVIEW (A4) → MERGED_TO_DEVELOP (A5)."
                      side="bottom"
                    />
                  </span>
                </th>
                <th className="px-4 py-3">
                  <span className="inline-flex items-center">
                    Risk
                    <InfoTooltip
                      title="Risk Classification"
                      description="Low and Medium risk tickets can merge autonomously to develop after passing all checks. High risk (auth, billing, tenant isolation) requires explicit human Spec, QA, and Code Review approvals."
                      side="bottom"
                    />
                  </span>
                </th>
                <th className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('priority')}
                    className="inline-flex items-center gap-1 hover:text-ink-900"
                  >
                    Priority <ArrowUpDown className="h-3 w-3" />
                  </button>
                </th>
                <th className="px-4 py-3">
                  <span className="inline-flex items-center">
                    Loops
                    <InfoTooltip
                      title="Shared Retry Loop Counter"
                      description="Counts how many times A3 (Testing) or A4 (Code Review) sent the PR back to A2 for fixes. Capped at 3 loops total — exceeding 3 automatically escalates to a human engineer."
                      side="bottom"
                    />
                  </span>
                </th>
                <th className="px-4 py-3">
                  <span className="inline-flex items-center">
                    <button
                      type="button"
                      onClick={() => toggleSort('cost')}
                      className="inline-flex items-center gap-1 hover:text-ink-900"
                    >
                      Est. Cost <ArrowUpDown className="h-3 w-3" />
                    </button>
                    <InfoTooltip
                      title="AI Token Cost"
                      description="Cumulative LLM token spend recorded across all agent executions (A1–A5) for this ticket, tracked against your monthly hard-stop budget."
                      side="bottom"
                    />
                  </span>
                </th>
                <th className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('updatedAt')}
                    className="inline-flex items-center gap-1 hover:text-ink-900"
                  >
                    Updated <ArrowUpDown className="h-3 w-3" />
                  </button>
                </th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginated.map((ticket) => {
                const ticketProject = tenantProjects.find((p) => p.id === ticket.projectId);
                const progress = computeTaskProgress(
                  ticket,
                  tenantApprovals.filter((a) => a.ticketId === ticket.id),
                  ticketProject
                );
                const isRunning =
                  (autoRun.ticketId === ticket.id && autoRun.status === 'running') ||
                  backendAutoRuns.some((r) => r.ticketId === ticket.id && r.status === 'running');
                const isPaused = autoRun.ticketId === ticket.id && autoRun.status === 'paused';

                return (
                <tr key={ticket.id} className="hover:bg-surface-50">
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openTaskTracker(ticket.id)}
                        className="font-mono font-bold text-ink-900 hover:text-blue-600"
                      >
                        {ticket.key}
                      </button>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-ink-600">
                        {ticket.category}
                      </span>
                      {isRunning && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-1.5 py-0.5 font-mono text-[9px] font-bold text-blue-800">
                          <Loader2 className="h-2.5 w-2.5 animate-spin" /> RUNNING
                        </span>
                      )}
                      {ticket.outOfAutonomousScope && (
                        <span className="inline-flex items-center gap-1 rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-bold text-red-700">
                          <ShieldAlert className="h-3 w-3" /> Outside Autonomous Scope
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => openTaskTracker(ticket.id)}
                      className="mt-1 block max-w-sm truncate text-left font-semibold text-ink-800 hover:text-blue-600"
                    >
                      {ticket.title}
                    </button>
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-ink-600">{ticket.repositoryName}</td>
                  <td className="px-4 py-3">
                    <div className="space-y-1.5">
                      <WorkflowStateBadge state={ticket.state} />
                      <div className="flex items-center gap-1.5">
                        <div className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-200">
                          <div
                            className={cn(
                              'h-full rounded-full transition-all',
                              progress.isMerged
                                ? 'bg-emerald-500'
                                : progress.hasFailure
                                ? 'bg-rose-500'
                                : 'bg-blue-600'
                            )}
                            style={{ width: `${Math.max(8, progress.percent)}%` }}
                          />
                        </div>
                        <span className="font-mono text-[10px] font-semibold text-ink-500">
                          {progress.currentStepNum}/{progress.totalSteps}
                        </span>
                        <span className="font-mono text-[10px] font-bold text-emerald-700">
                          ✓{progress.passedChecks}
                        </span>
                        {progress.failedChecks > 0 && (
                          <span className="font-mono text-[10px] font-bold text-rose-700">
                            ✕{progress.failedChecks}
                          </span>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <RiskBadge risk={ticket.risk} />
                  </td>
                  <td className="px-4 py-3">
                    <PriorityBadge priority={ticket.priority} />
                  </td>
                  <td className="px-4 py-3 font-mono text-ink-700">
                    {ticket.loopCount}/{ticket.maxLoops}
                  </td>
                  <td className="px-4 py-3 font-mono font-medium text-ink-800">
                    {formatCurrency(ticket.estimatedCostUsd)}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap text-ink-500">
                    {formatDateTime(ticket.updatedAt)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      {ticket.aiEligible && !progress.isTerminal && (
                        isRunning ? (
                          <button
                            type="button"
                            onClick={pauseAutoRun}
                            title="Pause automatic execution"
                            className="inline-flex items-center gap-1 rounded-md bg-amber-500 px-2 py-1 text-[11px] font-bold text-white hover:bg-amber-600"
                          >
                            <Pause className="h-3 w-3" /> Pause
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              isPaused ? resumeAutoRun(ticket.id) : startAutoRun(ticket.id)
                            }
                            title="Start automatic step execution"
                            className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-emerald-700"
                          >
                            <Play className="h-3 w-3 fill-current" /> {isPaused ? 'Resume' : 'Start'}
                          </button>
                        )
                      )}
                      <button
                        type="button"
                        data-testid={`tasks-track-btn-${ticket.id}`}
                        onClick={() => openTaskTracker(ticket.id)}
                        title="Open Human Task Detail & Pass/Fail Side UI"
                        className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-bold text-blue-900 hover:bg-blue-100"
                      >
                        <PanelRightOpen className="h-3 w-3" /> Track
                      </button>
                      <Link
                        href={`/tasks/${ticket.id}`}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-ink-700 hover:bg-slate-100"
                      >
                        Details <ExternalLink className="h-3 w-3" />
                      </Link>
                      {ticket.aiEligible && (
                        <Link
                          href="/workflow"
                          onClick={() => selectActiveTicket(ticket.id)}
                          className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-1 text-[11px] font-bold text-amber-900 hover:bg-amber-200"
                        >
                          <Workflow className="h-3 w-3" /> Graph
                        </Link>
                      )}
                      {isProd && (
                        <button
                          type="button"
                          disabled={deletingId === ticket.id}
                          onClick={() => handleDeleteTicket(ticket.id)}
                          title="Delete ticket from PostgreSQL"
                          className="inline-flex items-center rounded-md border border-red-200 bg-red-50 p-1 text-red-700 hover:bg-red-100 disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
                );
              })}
              {paginated.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-xs text-ink-500">
                    <Filter className="mx-auto h-5 w-5 text-ink-400" />
                    <p className="mt-2 font-semibold text-ink-700">
                      {isProd && tenantTickets.length === 0
                        ? 'No tasks yet. Create a task manually or click "Sync from Jira" above.'
                        : 'No tickets match the current filters.'}
                    </p>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs text-ink-600">
          <span>
            Showing <strong>{paginated.length}</strong> of <strong>{filtered.length}</strong> tickets
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" /> Prev
            </button>
            <span className="font-mono text-[11px]">
              Page {safePage} / {totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40"
            >
              Next <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
