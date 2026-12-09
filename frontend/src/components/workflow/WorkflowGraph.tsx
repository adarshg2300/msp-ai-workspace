'use client';

import React from 'react';
import {
  AlertOctagon,
  ArrowDown,
  ArrowRight,
  Bot,
  CheckCircle2,
  GitBranch,
  HelpCircle,
  Lock,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type { Ticket, WorkflowState } from '@/domain/models/types';
import { STAGE_HINTS, SYSTEM_BADGE_STYLES } from '@/lib/constants/stageHints';
import { cn } from '@/lib/utils/format';

interface WorkflowGraphProps {
  ticket: Ticket;
  selectedStage: WorkflowState;
  onSelectStage: (stage: WorkflowState) => void;
  showHints?: boolean;
}

const CORE_PIPELINE: Array<{
  state: WorkflowState;
  label: string;
  agentTag: string;
  borderAccent: string;
}> = [
  { state: 'NEW', label: 'NEW', agentTag: 'Orchestrator', borderAccent: 'border-slate-400' },
  { state: 'ANALYZING', label: 'ANALYZING', agentTag: 'A1 · Read-Only', borderAccent: 'border-blue-500' },
  { state: 'READY_FOR_DEV', label: 'READY_FOR_DEV', agentTag: 'Module Locks', borderAccent: 'border-slate-400' },
  { state: 'DEVELOPING', label: 'DEVELOPING', agentTag: 'A2 · Code + Tests', borderAccent: 'border-emerald-600' },
  { state: 'CI', label: 'CI', agentTag: 'Build · Lint · SAST', borderAccent: 'border-sky-500' },
  { state: 'TESTING', label: 'TESTING', agentTag: 'A3 · All Suites', borderAccent: 'border-pink-600' },
  { state: 'IN_REVIEW', label: 'IN_REVIEW', agentTag: 'A4 · Standards', borderAccent: 'border-violet-600' },
  { state: 'VERIFIED', label: 'VERIFIED', agentTag: 'SHA Parity OK', borderAccent: 'border-emerald-500' },
  { state: 'MERGING', label: 'MERGING', agentTag: 'A5 · Develop Only', borderAccent: 'border-amber-500' },
  { state: 'MERGED_TO_DEVELOP', label: 'MERGED_TO_DEVELOP', agentTag: 'Done in develop', borderAccent: 'border-emerald-600' },
];

export function WorkflowGraph({
  ticket,
  selectedStage,
  onSelectStage,
  showHints = true,
}: WorkflowGraphProps) {
  const visitedStates = new Set<WorkflowState>(ticket.transitions.map((t) => t.to));
  visitedStates.add(ticket.state);

  const isStageActive = (s: WorkflowState) => ticket.state === s;
  const isStageVisited = (s: WorkflowState) => visitedStates.has(s);

  const renderNode = (
    state: WorkflowState,
    label: string,
    sublabel: string,
    style: 'core' | 'branch' | 'human' | 'error',
    accentBorder?: string
  ) => {
    const active = isStageActive(state);
    const visited = isStageVisited(state);
    const selected = selectedStage === state;
    const stageSystems = STAGE_HINTS[state]?.systemsUsed ?? [];

    return (
      <button
        type="button"
        data-testid={`workflow-node-${state}`}
        onClick={() => onSelectStage(state)}
        className={cn(
          'relative flex w-full flex-col items-start rounded-lg border-2 px-3 py-2 text-left transition-all',
          style === 'branch' && 'border-dashed',
          active
            ? 'bg-amber-50 shadow-md ring-2 ring-amber-400 ring-offset-1'
            : visited
            ? 'bg-white shadow-sm'
            : 'bg-surface-50 opacity-75 hover:opacity-100',
          selected && !active && 'ring-2 ring-blue-400 ring-offset-1',
          accentBorder
            ? accentBorder
            : style === 'human'
            ? 'border-red-400'
            : style === 'error'
            ? 'border-red-500'
            : 'border-slate-300'
        )}
      >
        <div className="flex w-full items-center justify-between gap-1.5">
          <span className="font-mono text-[11px] font-extrabold tracking-tight text-ink-900">
            {label}
          </span>
          {active ? (
            <span className="h-2.5 w-2.5 rounded-full bg-amber-500 animate-ping" />
          ) : visited ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
          ) : null}
        </div>
        <span className="mt-0.5 text-[10px] font-medium text-ink-500">{sublabel}</span>
        {showHints && stageSystems.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {stageSystems.slice(0, 3).map((sys) => (
              <span
                key={`${state}-${sys.system}`}
                className={cn(
                  'rounded border px-1 py-0 font-mono text-[9px] font-bold leading-4',
                  SYSTEM_BADGE_STYLES[sys.system]
                )}
              >
                {sys.system}
              </span>
            ))}
          </div>
        )}
      </button>
    );
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-card sm:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
        <div>
          <h2 className="text-sm font-bold text-ink-900">
            Interactive Ticket State Machine &amp; Feedback Loops
          </h2>
          <p className="text-xs text-ink-500">
            Click any stage to inspect contracts, timing, agent logs, and transitions. Testing (A3) always runs before Code Review (A4).
          </p>
        </div>

        {/* Shared 3-Loop Counter Badge */}
        <div
          data-testid="loop-counter-badge"
          className={cn(
            'flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-bold',
            ticket.loopCount >= ticket.maxLoops
              ? 'border-red-300 bg-red-50 text-red-700'
              : ticket.loopCount > 0
              ? 'border-amber-300 bg-amber-50 text-amber-800'
              : 'border-slate-200 bg-surface-50 text-ink-700'
          )}
        >
          <RotateCcw className="h-3.5 w-3.5" />
          <span>
            Return Trips to A2: <span className="font-mono">{ticket.loopCount} / {ticket.maxLoops}</span>
          </span>
        </div>
      </div>

      {/* Three-column Responsive Pipeline Diagram matching PDF Figure 1 & Figure 2 */}
      <div className="grid gap-4 lg:grid-cols-12">
        {/* Left Column: Feedback Loops (CHANGES_REQUESTED + SPEC_APPROVAL + REJECTED) */}
        <div className="space-y-3 lg:col-span-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-ink-500">
            Human Gates &amp; Review Loop
          </div>

          <div className="rounded-lg border border-red-200 bg-red-50/40 p-3">
            <div className="mb-2 flex items-center gap-1.5 text-[11px] font-bold text-red-800">
              <ShieldAlert className="h-3.5 w-3.5" />
              High-Risk Spec Gate
            </div>
            {renderNode('SPEC_APPROVAL', 'SPEC_APPROVAL', 'Human Approval', 'human', 'border-red-400')}
            <div className="my-1.5 flex items-center justify-center text-[10px] font-medium text-red-600">
              <ArrowDown className="h-3 w-3" /> rejected
            </div>
            {renderNode('REJECTED', 'REJECTED', 'Spec Rejected (Terminal)', 'branch', 'border-red-300')}
          </div>

          <div className="rounded-lg border border-violet-200 bg-violet-50/40 p-3">
            <div className="mb-2 flex items-center gap-1.5 text-[11px] font-bold text-violet-800">
              <RotateCcw className="h-3.5 w-3.5" />
              Review Feedback Loop
            </div>
            {renderNode('CHANGES_REQUESTED', 'CHANGES_REQUESTED', 'A4 Blocking Findings -> A2', 'branch', 'border-violet-400')}
            <p className="mt-2 text-[10px] leading-snug text-violet-900/80">
              Any new A2 commit restarts CI → A3 Testing → A4 Review in order. Counts toward 3-trip cap.
            </p>
          </div>
        </div>

        {/* Center Column: Canonical Spine (NEW -> MERGED_TO_DEVELOP -> Human-Only Master Barrier) */}
        <div className="space-y-2 lg:col-span-6">
          <div className="text-[11px] font-bold uppercase tracking-wider text-ink-500">
            Deterministic Orchestrator Spine
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            {CORE_PIPELINE.map((item, idx) => {
              const active = isStageActive(item.state);
              const visited = isStageVisited(item.state);
              return (
                <div key={item.state} className="flex items-center gap-1.5">
                  <div className="flex-1">
                    {renderNode(item.state, `${idx + 1}. ${item.label}`, item.agentTag, 'core', item.borderAccent)}
                  </div>
                  {idx < CORE_PIPELINE.length - 1 && (
                    <ArrowRight
                      className={cn(
                        'hidden h-4 w-4 shrink-0 sm:block',
                        active
                          ? 'text-amber-500 animate-pulse'
                          : visited
                          ? 'text-emerald-500'
                          : 'text-slate-300'
                      )}
                    />
                  )}
                </div>
              );
            })}
          </div>

          {/* Human-Only Release Barrier: develop -> master */}
          <div className="mt-3 rounded-lg border-2 border-dashed border-red-300 bg-red-50/60 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Lock className="h-4 w-4 text-red-600" />
                <div>
                  <div className="text-xs font-extrabold text-red-900">
                    HUMAN-ONLY RELEASE GATE: develop → master
                  </div>
                  <div className="text-[11px] text-red-800">
                    4-layer technical barrier: GitHub ruleset + A5 script + guard-branches.sh + token scope. AI cannot merge to master.
                  </div>
                </div>
              </div>
              <span className="inline-flex items-center gap-1 rounded bg-red-100 px-2 py-0.5 font-mono text-[10px] font-bold text-red-800">
                <GitBranch className="h-3 w-3" /> master protected
              </span>
            </div>
          </div>
        </div>

        {/* Right Column: Clarification, Test Failure, Escalation & Kill Switch */}
        <div className="space-y-3 lg:col-span-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-ink-500">
            Clarification, Failures &amp; Handoffs
          </div>

          <div className="rounded-lg border border-amber-200 bg-amber-50/40 p-3">
            <div className="mb-2 flex items-center gap-1.5 text-[11px] font-bold text-amber-900">
              <HelpCircle className="h-3.5 w-3.5" />
              Clarification Loop
            </div>
            {renderNode('NEEDS_INFO', 'NEEDS_INFO', 'Awaiting Reporter Answers', 'branch', 'border-amber-400')}
            <div className="my-1.5 flex items-center justify-center text-[10px] font-medium text-amber-800">
              <ArrowDown className="h-3 w-3" /> no reply in 72h
            </div>
            {renderNode('STALLED', 'STALLED', '72h Timeout Reached', 'branch', 'border-slate-400')}
          </div>

          <div className="rounded-lg border border-pink-200 bg-pink-50/40 p-3">
            <div className="mb-2 flex items-center gap-1.5 text-[11px] font-bold text-pink-800">
              <Bot className="h-3.5 w-3.5" />
              Testing Feedback Loop
            </div>
            {renderNode('TESTS_FAILED', 'TESTS_FAILED', 'A3 Failures / Gaps -> A2', 'branch', 'border-pink-400')}
          </div>

          <div className="rounded-lg border border-red-200 bg-red-50/40 p-3">
            <div className="mb-2 flex items-center gap-1.5 text-[11px] font-bold text-red-800">
              <AlertOctagon className="h-3.5 w-3.5" />
              Escalation &amp; Kill Switch
            </div>
            <div className="space-y-2">
              {renderNode('ESCALATED', 'ESCALATED', 'Loop 3 / Security / Budget', 'error', 'border-red-500')}
              {renderNode('STOPPED', 'STOPPED', 'ai:stop Kill Switch', 'branch', 'border-slate-500')}
            </div>
          </div>
        </div>
      </div>

      {/* Legend */}
      <div className="mt-4 flex flex-wrap items-center gap-4 border-t border-slate-100 pt-3 text-[11px] text-ink-500">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-amber-500" /> Current Active State
        </span>
        <span className="inline-flex items-center gap-1.5">
          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" /> Completed / Visited
        </span>
        <span className="inline-flex items-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5 text-red-500" /> Human Decision Gate
        </span>
        <span className="inline-flex items-center gap-1.5">
          <XCircle className="h-3.5 w-3.5 text-slate-400" /> Dashed = Waiting / Failure / Loop
        </span>
      </div>
    </div>
  );
}
