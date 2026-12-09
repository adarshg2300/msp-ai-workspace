import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { EventLevel, PriorityLevel, RiskLevel, WorkflowState } from '@/domain/models/types';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatCurrency(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

export function formatTimeShort(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleTimeString('en-US', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function formatDateTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return iso;
  }
}

export function formatDurationMs(ms?: number): string {
  if (ms === undefined || ms === null) return '—';
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return `${mins}m ${rem}s`;
}

export function getWorkflowStateClasses(state: WorkflowState): string {
  switch (state) {
    case 'MERGED_TO_DEVELOP':
    case 'VERIFIED':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'NEEDS_INFO':
    case 'SPEC_APPROVAL':
    case 'STALLED':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'TESTS_FAILED':
    case 'CHANGES_REQUESTED':
    case 'ESCALATED':
    case 'REJECTED':
      return 'bg-red-50 text-red-700 border-red-200';
    case 'STOPPED':
      return 'bg-slate-100 text-slate-700 border-slate-300';
    case 'TESTING':
      return 'bg-pink-50 text-pink-700 border-pink-200';
    case 'IN_REVIEW':
      return 'bg-violet-50 text-violet-700 border-violet-200';
    case 'MERGING':
      return 'bg-amber-50 text-amber-800 border-amber-300';
    case 'DEVELOPING':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'ANALYZING':
    case 'CI':
    case 'READY_FOR_DEV':
    case 'NEW':
    default:
      return 'bg-blue-50 text-blue-700 border-blue-200';
  }
}

export function getRiskClasses(risk: RiskLevel): string {
  switch (risk) {
    case 'high':
      return 'bg-red-50 text-red-700 border-red-200';
    case 'medium':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'low':
    default:
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  }
}

export function getPriorityClasses(priority: PriorityLevel): string {
  switch (priority) {
    case 'Critical':
      return 'bg-red-50 text-red-700 border-red-200';
    case 'High':
      return 'bg-orange-50 text-orange-700 border-orange-200';
    case 'Medium':
      return 'bg-blue-50 text-blue-700 border-blue-200';
    case 'Low':
    default:
      return 'bg-slate-100 text-slate-600 border-slate-200';
  }
}

export function getEventLevelClasses(level: EventLevel): string {
  switch (level) {
    case 'SUCCESS':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'WARNING':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'ERROR':
      return 'bg-red-50 text-red-700 border-red-200';
    case 'BLOCKED':
      return 'bg-rose-100 text-rose-800 border-rose-300';
    case 'INFO':
    default:
      return 'bg-blue-50 text-blue-700 border-blue-200';
  }
}
