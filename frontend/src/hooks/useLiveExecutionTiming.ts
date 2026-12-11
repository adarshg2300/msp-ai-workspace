'use client';

import { useEffect, useState } from 'react';
import type { Ticket } from '@/domain/models/types';
import type { AutoRunState } from '@/hooks/useWorkspace';
import {
  estimateRemainingPipelineSeconds,
  formatDurationCompact,
} from '@/lib/utils/taskProgress';

export interface LiveExecutionTiming {
  isRunning: boolean;
  elapsedSec: number;
  elapsedLabel: string;
  remainingSec: number;
  remainingLabel: string;
  phaseText: string | null;
}

/**
 * Shared 1-second timer and ETA formatter for active auto-run tickets across popup,
 * drawer, workflow view, dashboard workbench, and task detail views.
 */
export function useLiveExecutionTiming(
  ticket: Ticket | null | undefined,
  autoRun: AutoRunState
): LiveExecutionTiming {
  const isRunning = Boolean(
    ticket && autoRun.ticketId === ticket.id && autoRun.status === 'running'
  );
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!isRunning) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1_000);
    return () => window.clearInterval(id);
  }, [isRunning, autoRun.ticketId, autoRun.stageStartedAt]);

  if (!ticket) {
    return {
      isRunning: false,
      elapsedSec: 0,
      elapsedLabel: '0s',
      remainingSec: 0,
      remainingLabel: '',
      phaseText: null,
    };
  }

  const startStr =
    (autoRun.ticketId === ticket.id ? autoRun.startedAt : null) || ticket.startedAt;
  const startMs = startStr ? Date.parse(startStr) : NaN;
  const endMs =
    !isRunning && ticket.completedAt
      ? Date.parse(ticket.completedAt)
      : !isRunning && (ticket.state === 'ESCALATED' || ticket.state === 'STOPPED')
      ? Date.parse(ticket.updatedAt)
      : nowMs;

  const elapsedSec = Number.isFinite(startMs) && Number.isFinite(endMs)
    ? Math.max(0, Math.floor((endMs - startMs) / 1000))
    : 0;

  let remainingSec = 0;
  let remainingLabel = '';
  if (isRunning) {
    const stageStartMs = autoRun.stageStartedAt ? Date.parse(autoRun.stageStartedAt) : NaN;
    const stageElapsedSec = Number.isFinite(stageStartMs)
      ? Math.max(0, Math.floor((nowMs - stageStartMs) / 1000))
      : 0;
    const nominalRemaining =
      autoRun.estimatedTotalRemainingSec ?? estimateRemainingPipelineSeconds(ticket.state);
    remainingSec = Math.max(2, nominalRemaining - stageElapsedSec);
    remainingLabel =
      nominalRemaining - stageElapsedSec <= 2
        ? 'Finalizing step...'
        : `~${formatDurationCompact(remainingSec)} left`;
  }

  const phaseText =
    autoRun.ticketId === ticket.id
      ? autoRun.currentPhase || autoRun.lastMessage
      : null;

  return {
    isRunning,
    elapsedSec,
    elapsedLabel: formatDurationCompact(elapsedSec),
    remainingSec,
    remainingLabel,
    phaseText,
  };
}
