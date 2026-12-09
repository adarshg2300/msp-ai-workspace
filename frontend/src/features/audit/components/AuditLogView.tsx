'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Check,
  Copy,
  ExternalLink,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import type { EventLevel } from '@/domain/models/types';
import { useWorkspace } from '@/hooks/useWorkspace';
import { formatTimeShort } from '@/lib/utils/format';
import { EventLevelBadge } from '@/components/shared/StatusBadges';
import { InfoTooltip } from '@/components/shared/InfoTooltip';

export function AuditLogView() {
  const { state, tenantEvents, refreshProdStatus } = useWorkspace();
  const isProd = state.appMode === 'prod';

  const [agentFilter, setAgentFilter] = useState<string>('ALL');
  const [levelFilter, setLevelFilter] = useState<EventLevel | 'ALL'>('ALL');
  const [search, setSearch] = useState('');
  const [showTechnicalLogs, setShowTechnicalLogs] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tenantEvents.filter((e) => {
      if (agentFilter !== 'ALL' && (e.agentId ?? 'System') !== agentFilter) return false;
      if (levelFilter !== 'ALL' && e.level !== levelFilter) return false;
      if (
        q &&
        !e.summary.toLowerCase().includes(q) &&
        !(e.technicalLog ?? '').toLowerCase().includes(q) &&
        !(e.ticketKey ?? '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [tenantEvents, agentFilter, levelFilter, search]);

  const handleCopy = (evt: (typeof tenantEvents)[number]) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(JSON.stringify(evt, null, 2)).catch(() => {});
    }
    setCopiedId(evt.id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-ink-900">
            Live Agent Activity &amp; Audit Trail
          </h1>
          <p className="text-xs text-ink-500">
            {isProd
              ? 'Live PostgreSQL audit ledger of every webhook, state transition, approval, and agent run. Secrets and tokens are never logged.'
              : 'Immutable, write-protected audit records. Secrets, tokens, and PII are never logged.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isProd && (
            <button
              type="button"
              disabled={refreshing}
              onClick={async () => {
                setRefreshing(true);
                try {
                  await refreshProdStatus();
                } finally {
                  setRefreshing(false);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-ink-700 hover:bg-surface-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          )}
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800">
            <ShieldCheck className="h-4 w-4" /> Secret Redaction Active
            <InfoTooltip
              title="Automatic Secret Redaction"
              description="API keys, GitHub/Jira tokens, webhook secrets, bearer headers, and credentials are stripped before any event is written to the PostgreSQL audit ledger."
              side="bottom"
            />
          </span>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-card">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-ink-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search summaries, ticket keys, technical logs..."
            aria-label="Search audit events"
            className="w-full rounded-lg border border-slate-300 py-2 pl-8 pr-3 text-xs"
          />
        </div>

        <select
          aria-label="Filter by actor or agent"
          value={agentFilter}
          onChange={(e) => setAgentFilter(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold"
        >
          <option value="ALL">All Agents / Actors</option>
          <option value="A1">A1 Requirement</option>
          <option value="A2">A2 Development</option>
          <option value="A3">A3 Testing</option>
          <option value="A4">A4 Code Review</option>
          <option value="A5">A5 Merge</option>
          <option value="Orchestrator">Orchestrator</option>
          <option value="Security">Security Guard</option>
          <option value="Human">Human</option>
        </select>

        <select
          aria-label="Filter by severity"
          value={levelFilter}
          onChange={(e) => setLevelFilter(e.target.value as EventLevel | 'ALL')}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold"
        >
          <option value="ALL">All Severities</option>
          <option value="INFO">INFO</option>
          <option value="SUCCESS">SUCCESS</option>
          <option value="WARNING">WARNING</option>
          <option value="ERROR">ERROR</option>
          <option value="BLOCKED">BLOCKED</option>
        </select>

        <label className="inline-flex items-center gap-2 text-xs font-semibold text-ink-700">
          <input
            type="checkbox"
            checked={showTechnicalLogs}
            onChange={(e) => setShowTechnicalLogs(e.target.checked)}
            className="accent-amber-500"
          />
          <span>Show Technical Logs</span>
          <InfoTooltip
            title="Raw Technical Logs"
            description="Shows low-level execution metadata such as webhook signatures verified, commit SHAs, model IDs, and deterministic gate checks beneath each human-readable summary."
          />
        </label>
      </div>

      {/* Event Stream */}
      <div className="space-y-2.5">
        {filtered.map((evt) => (
          <div key={evt.id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs font-semibold text-ink-500">
                  {formatTimeShort(evt.timestamp)}
                </span>
                <EventLevelBadge level={evt.level} />
                <span className="rounded bg-surface-100 px-2 py-0.5 font-mono text-[11px] font-bold text-ink-800">
                  {evt.agentId ?? 'System'}
                </span>
                {evt.ticketKey && evt.ticketId && (
                  <Link
                    href={`/tasks/${evt.ticketId}`}
                    className="inline-flex items-center gap-1 font-mono text-xs font-bold text-blue-700 hover:underline"
                  >
                    {evt.ticketKey} <ExternalLink className="h-3 w-3" />
                  </Link>
                )}
                {evt.artifactRef && (
                  <span className="rounded border border-slate-200 bg-surface-50 px-2 py-0.5 font-mono text-[10px] text-ink-600">
                    {evt.artifactRef}
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => handleCopy(evt)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-ink-600 hover:bg-surface-50"
              >
                {copiedId === evt.id ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-600" /> Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" /> Copy JSON
                  </>
                )}
              </button>
            </div>

            {/* User-facing summary */}
            <p className="mt-2 text-xs font-semibold text-ink-900">{evt.summary}</p>

            {/* Technical Execution Log separated cleanly */}
            {showTechnicalLogs && evt.technicalLog && (
              <div className="mt-2 flex items-start gap-2 rounded-lg bg-slate-900 px-3 py-2 font-mono text-[11px] text-slate-200">
                <Terminal className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span className="break-all">{evt.technicalLog}</span>
              </div>
            )}
          </div>
        ))}
        {filtered.length === 0 && (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-xs text-ink-500">
            No audit events match your filter criteria.
          </div>
        )}
      </div>
    </div>
  );
}
