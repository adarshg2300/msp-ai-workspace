'use client';

import React from 'react';
import type { EventLevel, PriorityLevel, RiskLevel, WorkflowState } from '@/domain/models/types';
import {
  cn,
  getEventLevelClasses,
  getPriorityClasses,
  getRiskClasses,
  getWorkflowStateClasses,
} from '@/lib/utils/format';

export function WorkflowStateBadge({ state, className }: { state: WorkflowState; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-semibold tracking-tight whitespace-nowrap',
        getWorkflowStateClasses(state),
        className
      )}
    >
      <span
        className={cn(
          'h-1.5 w-1.5 rounded-full',
          state === 'MERGED_TO_DEVELOP' || state === 'VERIFIED'
            ? 'bg-emerald-500'
            : state === 'ESCALATED' || state === 'TESTS_FAILED' || state === 'CHANGES_REQUESTED' || state === 'REJECTED'
            ? 'bg-red-500'
            : state === 'NEEDS_INFO' || state === 'SPEC_APPROVAL' || state === 'STALLED'
            ? 'bg-amber-500'
            : state === 'STOPPED'
            ? 'bg-slate-400'
            : 'bg-blue-500 animate-pulse'
        )}
      />
      {state}
    </span>
  );
}

export function RiskBadge({ risk, className }: { risk: RiskLevel; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide',
        getRiskClasses(risk),
        className
      )}
    >
      {risk} risk
    </span>
  );
}

export function PriorityBadge({ priority, className }: { priority: PriorityLevel; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium',
        getPriorityClasses(priority),
        className
      )}
    >
      {priority}
    </span>
  );
}

export function EventLevelBadge({ level, className }: { level: EventLevel; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase',
        getEventLevelClasses(level),
        className
      )}
    >
      {level}
    </span>
  );
}
