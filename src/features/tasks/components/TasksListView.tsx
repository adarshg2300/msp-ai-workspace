'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Filter,
  Plus,
  Search,
  ShieldAlert,
  Workflow,
} from 'lucide-react';
import type { PriorityLevel, RiskLevel, WorkflowState } from '@/domain/models/types';
import { useWorkspace } from '@/hooks/useWorkspace';
import { formatCurrency, formatDateTime } from '@/lib/utils/format';
import {
  PriorityBadge,
  RiskBadge,
  WorkflowStateBadge,
} from '@/components/shared/StatusBadges';

const PAGE_SIZE = 6;

export function TasksListView() {
  const { tenantTickets, tenantProjects, selectActiveTicket } = useWorkspace();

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
        <Link
          href="/tasks/new"
          data-testid="tasks-create-btn"
          className="inline-flex items-center gap-1.5 self-start rounded-lg bg-amber-400 px-4 py-2 text-xs font-bold text-ink-900 shadow-sm hover:bg-amber-500"
        >
          <Plus className="h-4 w-4 stroke-[2.5]" />
          Create New Task
        </Link>
      </div>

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
                <th className="px-4 py-3">State</th>
                <th className="px-4 py-3">Risk</th>
                <th className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('priority')}
                    className="inline-flex items-center gap-1 hover:text-ink-900"
                  >
                    Priority <ArrowUpDown className="h-3 w-3" />
                  </button>
                </th>
                <th className="px-4 py-3">Loops</th>
                <th className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('cost')}
                    className="inline-flex items-center gap-1 hover:text-ink-900"
                  >
                    Est. Cost <ArrowUpDown className="h-3 w-3" />
                  </button>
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
              {paginated.map((ticket) => (
                <tr key={ticket.id} className="hover:bg-surface-50">
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Link
                        href={`/tasks/${ticket.id}`}
                        className="font-mono font-bold text-ink-900 hover:text-blue-600"
                      >
                        {ticket.key}
                      </Link>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-ink-600">
                        {ticket.category}
                      </span>
                      {ticket.outOfAutonomousScope && (
                        <span className="inline-flex items-center gap-1 rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-bold text-red-700">
                          <ShieldAlert className="h-3 w-3" /> Outside Autonomous Scope
                        </span>
                      )}
                    </div>
                    <Link
                      href={`/tasks/${ticket.id}`}
                      className="mt-1 block max-w-sm truncate font-semibold text-ink-800 hover:text-blue-600"
                    >
                      {ticket.title}
                    </Link>
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-ink-600">{ticket.repositoryName}</td>
                  <td className="px-4 py-3">
                    <WorkflowStateBadge state={ticket.state} />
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
                    </div>
                  </td>
                </tr>
              ))}
              {paginated.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-xs text-ink-500">
                    <Filter className="mx-auto h-5 w-5 text-ink-400" />
                    <p className="mt-2 font-semibold text-ink-700">No tickets match the current filters.</p>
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
