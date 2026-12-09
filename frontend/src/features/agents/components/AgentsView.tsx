'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Bot,
  CheckCircle2,
  Clock,
  ExternalLink,
  Layers,
  Lock,
  ShieldCheck,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { AgentId, AgentStatus } from '@/domain/models/types';
import { useWorkspace } from '@/hooks/useWorkspace';
import { AGENT_DEFINITIONS, AGENT_ORDER, CONTEXT_LAYERS } from '@/lib/constants/agents';
import { cn, formatCurrency, formatDurationMs, formatTimeShort } from '@/lib/utils/format';
import { GlossaryTooltip } from '@/components/shared/GlossaryTooltip';
import { InfoTooltip } from '@/components/shared/InfoTooltip';

export function AgentsView() {
  const { state, prodLive, tenantTickets } = useWorkspace();
  const isProd = state.appMode === 'prod';
  const [selectedAgent, setSelectedAgent] = useState<AgentId>('A1');

  const getDisplayModel = (id: AgentId) => {
    if (!isProd) return AGENT_DEFINITIONS[id].model;
    if (id === 'A5') return 'Deterministic + ' + (prodLive.ai.agentModels.A5 || prodLive.ai.model);
    return prodLive.ai.configured
      ? `${prodLive.ai.provider.toUpperCase()} · ${prodLive.ai.agentModels[id] || prodLive.ai.model}`
      : 'AI Not Configured';
  };

  const agentStats = useMemo(() => {
    const allRuns = tenantTickets.flatMap((t) => t.agentRuns);
    return AGENT_ORDER.reduce((acc, id) => {
      const runs = allRuns.filter((r) => r.agentId === id);
      const lastRun = runs[runs.length - 1];
      const activeTicketForAgent = tenantTickets.find((t) => t.currentAgent === id);

      let currentStatus: AgentStatus = 'Idle';
      if (!state.settings.agentSettings[id].enabled) {
        currentStatus = 'Cancelled';
      } else if (activeTicketForAgent) {
        if (activeTicketForAgent.state === 'NEEDS_INFO' || activeTicketForAgent.state === 'SPEC_APPROVAL') {
          currentStatus = 'Waiting';
        } else {
          currentStatus = 'Running';
        }
      } else if (lastRun) {
        currentStatus = lastRun.status;
      }

      acc[id] = {
        currentStatus,
        activeTicket: activeTicketForAgent,
        lastRun,
        totalRuns: runs.length,
        totalCost: Number(runs.reduce((s, r) => s + r.estimatedCostUsd, 0).toFixed(4)),
        runs: [...runs].reverse(),
      };
      return acc;
    }, {} as Record<AgentId, {
      currentStatus: AgentStatus;
      activeTicket?: (typeof tenantTickets)[number];
      lastRun?: (typeof tenantTickets)[number]['agentRuns'][number];
      totalRuns: number;
      totalCost: number;
      runs: (typeof tenantTickets)[number]['agentRuns'];
    }>);
  }, [tenantTickets, state.settings.agentSettings]);

  const meta = AGENT_DEFINITIONS[selectedAgent];
  const stats = agentStats[selectedAgent];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-extrabold tracking-tight text-ink-900">Five Agent Center</h1>
            <GlossaryTooltip topicKey="agent" label="Why 5 independent agents?" />
          </div>
          <p className="mt-0.5 text-xs text-ink-500">
            {isProd
              ? `Live agent telemetry from PostgreSQL · Active AI Engine: ${
                  prodLive.ai.configured
                    ? `${prodLive.ai.provider.toUpperCase()} (${prodLive.ai.model})`
                    : 'Not configured'
                }.`
              : 'Each agent runs in its own isolated sandbox with a fresh context window, strict tool allowlist, and typed JSON output contract.'}
          </p>
        </div>
        <Link
          href="/workflow"
          className="rounded-lg bg-amber-400 px-3.5 py-2 text-xs font-bold text-ink-900 hover:bg-amber-500"
        >
          Open Live Pipeline
        </Link>
      </div>

      {/* 5 Agent Cards Grid */}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
        {AGENT_ORDER.map((id) => {
          const def = AGENT_DEFINITIONS[id];
          const st = agentStats[id];
          const selected = selectedAgent === id;
          const displayModel = getDisplayModel(id);
          return (
            <div
              key={id}
              role="button"
              tabIndex={0}
              data-testid={`agent-card-${id}`}
              onClick={() => setSelectedAgent(id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSelectedAgent(id);
                }
              }}
              className={cn(
                'flex cursor-pointer flex-col rounded-xl border-2 bg-white p-4 text-left shadow-card transition',
                selected ? `${def.borderClasses} ring-2 ring-amber-300/60` : 'border-slate-200 hover:border-slate-300'
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className={cn('rounded border px-2 py-0.5 font-mono text-xs font-extrabold', def.badgeClasses)}>
                  {def.id}
                </span>
                <AgentStatusPill status={st.currentStatus} />
              </div>

              <h2 className="mt-2.5 text-sm font-extrabold text-ink-900">{def.name}</h2>
              <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-ink-600">{def.subtitle}</p>

              <div className="mt-3 space-y-1 border-t border-slate-100 pt-2.5 text-[11px] text-ink-500">
                <div className="flex items-center justify-between gap-2">
                  <span>Model</span>
                  <span className="truncate font-mono font-semibold text-ink-800 max-w-[130px]" title={displayModel}>
                    {isProd ? prodLive.ai.agentModels[id] || displayModel : `${def.model.split(' ')[0]} ${def.model.split(' ')[1]}`}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center">
                    Code Access
                    <InfoTooltip
                      title="Sandbox Code Access"
                      description="Only A2 (Development) has Sandbox Write access to edit files on an ai/* branch. A1, A3, A4, and A5 are strictly Read-Only so reviewers and testers cannot silently alter code."
                    />
                  </span>
                  <span className="font-semibold text-ink-800">{def.canEditCode ? 'Sandbox Write' : 'Read-Only'}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span>Executions</span>
                  <span className="font-mono font-bold text-ink-900">{st.totalRuns}</span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Selected Agent Deep-Dive Panel */}
      <div className="grid gap-6 xl:grid-cols-12">
        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-card xl:col-span-7">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
            <div>
              <div className="flex items-center gap-2">
                <span className={cn('rounded border px-2 py-0.5 font-mono text-xs font-extrabold', meta.badgeClasses)}>
                  {meta.id} · {meta.codeName}
                </span>
                <AgentStatusPill status={stats.currentStatus} />
              </div>
              <h2 className="mt-2 text-lg font-extrabold text-ink-900">{meta.name}</h2>
              <p className="mt-1 text-xs leading-relaxed text-ink-600">{meta.description}</p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-surface-50 px-3 py-2 text-right">
              <div className="text-[10px] font-semibold uppercase text-ink-500">
                {isProd ? 'Live Cumulative Cost' : 'Est. Cumulative Cost'}
              </div>
              <div className="font-mono text-sm font-extrabold text-ink-900">
                {formatCurrency(stats.totalCost)}
              </div>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-slate-200 bg-surface-50 p-3">
              <div className="text-[11px] font-bold text-ink-500">Primary Responsibility</div>
              <p className="mt-1 text-xs font-medium text-ink-900">{meta.responsibility}</p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-surface-50 p-3">
              <div className="text-[11px] font-bold text-ink-500">Orchestrator Trigger</div>
              <p className="mt-1 font-mono text-[11px] font-medium text-ink-900">{meta.trigger}</p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-surface-50 p-3">
              <div className="text-[11px] font-bold text-ink-500">Active Model &amp; Rationale</div>
              <p className="mt-1 font-mono text-xs font-bold text-ink-900">{getDisplayModel(selectedAgent)}</p>
              <p className="mt-0.5 text-[11px] text-ink-600">{meta.modelRationale}</p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-surface-50 p-3">
              <div className="flex items-center text-[11px] font-bold text-ink-500">
                Output Contract &amp; Current Ticket
                <InfoTooltip
                  title="Typed JSON Output Contract"
                  description="Schema-validated JSON artifact emitted by this agent and saved to PostgreSQL. The next agent reads only this structured contract — never previous chat logs."
                />
              </div>
              <p className="mt-1 font-mono text-xs font-bold text-blue-700">{meta.outputContract}</p>
              <p className="mt-0.5 text-[11px] text-ink-600">
                Active Ticket:{' '}
                {stats.activeTicket ? (
                  <Link href={`/tasks/${stats.activeTicket.id}`} className="font-mono font-bold text-blue-600 hover:underline">
                    {stats.activeTicket.key}
                  </Link>
                ) : (
                  'None (Idle)'
                )}
              </p>
            </div>
          </div>

          {/* Permissions: Allowed vs Denied */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-3.5">
              <h3 className="flex items-center gap-1.5 text-xs font-bold text-emerald-900">
                <Wrench className="h-3.5 w-3.5 text-emerald-600" /> Allowed Tools ({meta.permissionMode})
                <InfoTooltip
                  title="Least-Privilege Tool Allowlist"
                  description="Strict set of MCP tools and permissions granted inside this agent's sandbox. Anything outside this list cannot be called."
                />
              </h3>
              <ul className="mt-2 space-y-1 text-xs text-emerald-950">
                {meta.allowedTools.map((tool) => (
                  <li key={tool} className="flex items-center gap-1.5">
                    <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-600" />
                    <span className="font-mono text-[11px]">{tool}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-lg border border-red-200 bg-red-50/40 p-3.5">
              <h3 className="flex items-center gap-1.5 text-xs font-bold text-red-900">
                <Lock className="h-3.5 w-3.5 text-red-600" /> Explicitly Denied Capabilities
                <InfoTooltip
                  title="Hard-Blocked Capabilities"
                  description="Actions enforced as impossible for this agent at the sandbox and GitHub policy level — such as pushing to master or modifying production code during review."
                />
              </h3>
              <ul className="mt-2 space-y-1 text-xs text-red-950">
                {meta.deniedTools.map((tool) => (
                  <li key={tool} className="flex items-center gap-1.5">
                    <XCircle className="h-3 w-3 shrink-0 text-red-600" />
                    <span className="font-mono text-[11px]">{tool}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* Guardrails */}
          <div className="rounded-lg border border-slate-200 p-3.5">
            <h3 className="flex items-center gap-1.5 text-xs font-bold text-ink-900">
              <ShieldCheck className="h-4 w-4 text-blue-600" /> Enforced Safety Guardrails
            </h3>
            <ul className="mt-2 space-y-1.5 text-xs text-ink-700">
              {meta.guardrails.map((g, i) => (
                <li key={i}>• {g}</li>
              ))}
            </ul>
          </div>
        </div>

        {/* Recent Executions for Selected Agent */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card xl:col-span-5">
          <div className="mb-3 flex items-center justify-between border-b border-slate-200 pb-3">
            <div>
              <h3 className="text-sm font-bold text-ink-900">{meta.id} Recent Sandbox Executions</h3>
              <p className="text-xs text-ink-500">Latest validated outputs and logs</p>
            </div>
            <Terminal className="h-4 w-4 text-ink-400" />
          </div>

          <div className="max-h-[520px] space-y-3 overflow-y-auto pr-1">
            {stats.runs.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 p-8 text-center text-xs text-ink-500">
                <Bot className="mx-auto h-6 w-6 text-slate-400" />
                <p className="mt-2">No executions recorded for {meta.id} in the active tenant yet.</p>
              </div>
            ) : (
              stats.runs.map((run) => (
                <div key={run.id} className="rounded-lg border border-slate-200 bg-surface-50 p-3.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <Link
                      href={`/tasks/${run.ticketId}`}
                      className="inline-flex items-center gap-1 font-mono font-bold text-blue-700 hover:underline"
                    >
                      {run.ticketKey} <ExternalLink className="h-3 w-3" />
                    </Link>
                    <AgentStatusPill status={run.status} />
                  </div>
                  <div className="mt-1.5 font-medium text-ink-900">{run.outputSummary ?? 'Running...'}</div>
                  {run.error && (
                    <div className="mt-1 rounded bg-red-50 px-2 py-1 text-[11px] font-semibold text-red-700">
                      Error: {run.error}
                    </div>
                  )}
                  <div className="mt-2 flex flex-wrap items-center gap-3 font-mono text-[10px] text-ink-500">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3" /> {formatDurationMs(run.durationMs)}
                    </span>
                    <span>turns: {run.turnsUsed}/{run.maxTurns}</span>
                    <span>cost: {formatCurrency(run.estimatedCostUsd)}</span>
                    <span suppressHydrationWarning>{formatTimeShort(run.startedAt)}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* 7-Layer Shared Project Context (PDF Section 5 / 04) */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card">
        <div className="mb-3 flex items-center gap-2">
          <Layers className="h-4 w-4 text-amber-600" />
          <h2 className="text-sm font-bold text-ink-900">
            Shared 7-Layer Project Context (Loaded Consistently Across A1–A5)
          </h2>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
          {CONTEXT_LAYERS.map((layer) => (
            <div key={layer.layer} className="rounded-lg border border-slate-200 bg-surface-50 p-3">
              <div className="flex items-center justify-between">
                <span className="rounded bg-ink-900 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-400">
                  {layer.layer}
                </span>
                <span className="text-[10px] font-semibold text-blue-700">{layer.loaded}</span>
              </div>
              <div className="mt-1.5 text-xs font-bold text-ink-900">{layer.name}</div>
              <div className="mt-0.5 truncate font-mono text-[10px] text-ink-500" title={layer.location}>
                {layer.location}
              </div>
              <p className="mt-1.5 text-[11px] leading-snug text-ink-600">{layer.contents}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function AgentStatusPill({ status }: { status: AgentStatus }) {
  const styles: Record<AgentStatus, string> = {
    Idle: 'bg-slate-100 text-slate-600',
    Queued: 'bg-blue-50 text-blue-700',
    Running: 'bg-blue-100 text-blue-800',
    Waiting: 'bg-amber-100 text-amber-800',
    Completed: 'bg-emerald-100 text-emerald-800',
    Failed: 'bg-red-100 text-red-700',
    Escalated: 'bg-red-100 text-red-800',
    Cancelled: 'bg-slate-200 text-slate-700',
  };
  return (
    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${styles[status]}`}>
      {status}
    </span>
  );
}
