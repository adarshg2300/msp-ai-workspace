import { getTicketDetail, type DbTicketRecord } from '@/server/repositories/mspRepository';
import { executeProdTicketStep } from '@/server/workflow/stepExecutor';

export type BackendAutoRunStatus =
  | 'running'
  | 'paused'
  | 'waiting_human'
  | 'completed'
  | 'stopped'
  | 'error';

export interface AutoRunSnapshot {
  ticketId: string;
  tenantId: string;
  ticketKey: string;
  status: BackendAutoRunStatus;
  stepsExecuted: number;
  lastMessage: string;
  startedAt: string;
  updatedAt: string;
}

interface AutoRunnerEntry extends AutoRunSnapshot {
  cancelRequested: boolean;
  completionPromise?: Promise<void>;
}

const TERMINAL_STATES = new Set(['MERGED_TO_DEVELOP', 'STOPPED', 'REJECTED', 'STALLED']);
const HUMAN_WAIT_STATES = new Set(['NEEDS_INFO', 'SPEC_APPROVAL', 'ESCALATED']);
const RETENTION_MS = 10 * 60_000;

const autoRunners = new Map<string, AutoRunnerEntry>();
const activeExecutingIds = new Set<string>();
const queuedJobs: Array<{ tenantId: string; ticketId: string; actor: string }> = [];

function isTestRuntime(): boolean {
  return process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
}

function toSnapshot(entry: AutoRunnerEntry): AutoRunSnapshot {
  return {
    ticketId: entry.ticketId,
    tenantId: entry.tenantId,
    ticketKey: entry.ticketKey,
    status: entry.status,
    stepsExecuted: entry.stepsExecuted,
    lastMessage: entry.lastMessage,
    startedAt: entry.startedAt,
    updatedAt: entry.updatedAt,
  };
}

function getMaxParallelRuns(): number {
  const raw = Number(process.env.MSP_MAX_PARALLEL_TICKETS || 2);
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 2;
}

function pruneOldEntries(): void {
  const cutoff = Date.now() - RETENTION_MS;
  for (const [id, entry] of autoRunners.entries()) {
    if (entry.status !== 'running' && Date.parse(entry.updatedAt) < cutoff) {
      autoRunners.delete(id);
    }
  }
}

async function runTicketPipelineLoop(
  tenantId: string,
  ticketId: string,
  actor: string
): Promise<void> {
  const entry = autoRunners.get(ticketId);
  if (!entry) return;

  const stepPauseMs = isTestRuntime() ? 5 : 250;

  try {
    while (!entry.cancelRequested) {
      const stepRes = await executeProdTicketStep({
        tenantId,
        ticketIdOrKey: ticketId,
        actor,
      });

      if (entry.cancelRequested) {
        if (entry.status !== 'stopped') {
          entry.status = 'paused';
          entry.lastMessage = 'Paused by operator.';
          entry.updatedAt = new Date().toISOString();
        }
        break;
      }

      if (!stepRes.ok) {
        const isHumanWait =
          stepRes.code === 'WAITING_FOR_HUMAN' || stepRes.code === 'WAITING_FOR_APPROVAL';
        entry.status = isHumanWait ? 'waiting_human' : 'error';
        entry.lastMessage = stepRes.message;
        entry.updatedAt = new Date().toISOString();
        break;
      }

      entry.stepsExecuted += 1;
      const nextTicket = stepRes.data.ticket as DbTicketRecord | undefined;
      const nextState = nextTicket?.state;
      entry.lastMessage = String(
        stepRes.data.message || `Advanced ${entry.ticketKey} to ${nextState ?? 'next stage'}.`
      );
      entry.updatedAt = new Date().toISOString();

      if (nextState && TERMINAL_STATES.has(nextState)) {
        entry.status = nextState === 'MERGED_TO_DEVELOP' ? 'completed' : 'stopped';
        break;
      }

      if (nextState && HUMAN_WAIT_STATES.has(nextState)) {
        entry.status = 'waiting_human';
        break;
      }

      if (nextState === 'VERIFIED') {
        const detail = await getTicketDetail(tenantId, ticketId);
        const pendingSignoffs = (detail?.approvals || []).some(
          (a) =>
            a.status === 'Pending' &&
            (a.approvalType === 'QA sign-off' ||
              a.approvalType === 'Human code-review sign-off')
        );
        if (pendingSignoffs) {
          entry.status = 'waiting_human';
          entry.lastMessage = `Awaiting human QA & code-review sign-off for ${entry.ticketKey}.`;
          entry.updatedAt = new Date().toISOString();
          break;
        }
      }

      await new Promise((resolve) => setTimeout(resolve, stepPauseMs));
    }
  } catch (err) {
    if (!entry.cancelRequested) {
      entry.status = 'error';
      entry.lastMessage =
        err instanceof Error ? err.message : 'Unexpected auto-runner execution error.';
      entry.updatedAt = new Date().toISOString();
    }
  } finally {
    activeExecutingIds.delete(ticketId);
    pumpAutoRunQueue();
  }
}

function pumpAutoRunQueue(): void {
  const maxParallel = getMaxParallelRuns();
  while (activeExecutingIds.size < maxParallel && queuedJobs.length > 0) {
    const job = queuedJobs.shift();
    if (!job) break;
    const entry = autoRunners.get(job.ticketId);
    if (!entry || entry.cancelRequested || entry.status !== 'running') continue;
    if (activeExecutingIds.has(job.ticketId)) continue;

    activeExecutingIds.add(job.ticketId);
    entry.completionPromise = runTicketPipelineLoop(job.tenantId, job.ticketId, job.actor);
  }
}

export async function scheduleTicketAutoRun(
  tenantId: string,
  ticketIdOrKey: string,
  options?: { actor?: string; forceInTest?: boolean }
): Promise<{
  started: boolean;
  alreadyRunning: boolean;
  reason?: string;
  autoRun?: AutoRunSnapshot;
}> {
  if (isTestRuntime() && !options?.forceInTest) {
    return { started: false, alreadyRunning: false, reason: 'skipped_in_test' };
  }
  if (process.env.MSP_AUTO_START_ON_CREATE === 'false' && !options?.forceInTest) {
    return { started: false, alreadyRunning: false, reason: 'disabled_by_env' };
  }

  pruneOldEntries();

  const detail = await getTicketDetail(tenantId, ticketIdOrKey);
  if (!detail) {
    return { started: false, alreadyRunning: false, reason: 'not_found' };
  }

  const { ticket, approvals } = detail;
  if (!ticket.aiEligible) {
    return { started: false, alreadyRunning: false, reason: 'out_of_scope' };
  }
  if (TERMINAL_STATES.has(ticket.state)) {
    return { started: false, alreadyRunning: false, reason: `terminal_${ticket.state}` };
  }
  if (HUMAN_WAIT_STATES.has(ticket.state)) {
    return { started: false, alreadyRunning: false, reason: `waiting_human_${ticket.state}` };
  }
  if (
    ticket.state === 'VERIFIED' &&
    approvals.some(
      (a) =>
        a.status === 'Pending' &&
        (a.approvalType === 'QA sign-off' || a.approvalType === 'Human code-review sign-off')
    )
  ) {
    return { started: false, alreadyRunning: false, reason: 'waiting_human_signoff' };
  }

  const existing = autoRunners.get(ticket.id);
  if (existing && existing.status === 'running' && !existing.cancelRequested) {
    return {
      started: true,
      alreadyRunning: true,
      autoRun: toSnapshot(existing),
    };
  }

  const now = new Date().toISOString();
  const entry: AutoRunnerEntry = {
    ticketId: ticket.id,
    tenantId,
    ticketKey: ticket.ticketKey,
    status: 'running',
    stepsExecuted: existing?.stepsExecuted ?? 0,
    lastMessage: `Auto-running live pipeline (A1 → A5) for ${ticket.ticketKey}...`,
    startedAt: existing?.startedAt ?? now,
    updatedAt: now,
    cancelRequested: false,
  };
  autoRunners.set(ticket.id, entry);

  const actor = options?.actor?.trim() || 'MSP Auto-Runner';
  if (!queuedJobs.some((j) => j.ticketId === ticket.id)) {
    queuedJobs.push({ tenantId, ticketId: ticket.id, actor });
  }

  // Defer pump slightly so caller HTTP handlers return 201/200 immediately while status already shows running
  const timer = setTimeout(() => {
    pumpAutoRunQueue();
  }, 15);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return {
    started: true,
    alreadyRunning: false,
    autoRun: toSnapshot(entry),
  };
}

async function resolveEntry(
  ticketIdOrKey: string,
  tenantId = 'tenant-msp-default'
): Promise<AutoRunnerEntry | undefined> {
  const direct = autoRunners.get(ticketIdOrKey);
  if (direct) return direct;
  const detail = await getTicketDetail(tenantId, ticketIdOrKey).catch(() => null);
  return detail ? autoRunners.get(detail.ticket.id) : undefined;
}

export async function pauseTicketAutoRun(
  ticketIdOrKey: string,
  tenantId = 'tenant-msp-default'
): Promise<AutoRunSnapshot | null> {
  const entry = await resolveEntry(ticketIdOrKey, tenantId);
  if (!entry) return null;
  entry.cancelRequested = true;
  if (entry.status === 'running') {
    entry.status = 'paused';
    entry.lastMessage = 'Paused by operator. Click Resume / Start to continue.';
    entry.updatedAt = new Date().toISOString();
  }
  const idx = queuedJobs.findIndex((j) => j.ticketId === entry.ticketId);
  if (idx >= 0) queuedJobs.splice(idx, 1);
  return toSnapshot(entry);
}

export async function cancelTicketAutoRun(
  ticketIdOrKey: string,
  tenantId = 'tenant-msp-default'
): Promise<AutoRunSnapshot | null> {
  const entry = await resolveEntry(ticketIdOrKey, tenantId);
  if (!entry) return null;
  entry.cancelRequested = true;
  entry.status = 'stopped';
  entry.lastMessage = 'Workflow stopped.';
  entry.updatedAt = new Date().toISOString();
  const idx = queuedJobs.findIndex((j) => j.ticketId === entry.ticketId);
  if (idx >= 0) queuedJobs.splice(idx, 1);
  return toSnapshot(entry);
}

export function getAutoRunSnapshots(tenantId: string): AutoRunSnapshot[] {
  pruneOldEntries();
  return Array.from(autoRunners.values())
    .filter((e) => e.tenantId === tenantId)
    .map(toSnapshot);
}

export async function waitForTicketAutoRun(ticketId: string): Promise<void> {
  const entry = autoRunners.get(ticketId);
  if (!entry) return;
  for (let i = 0; i < 200; i++) {
    if (entry.completionPromise) {
      await entry.completionPromise;
      return;
    }
    if (entry.status !== 'running') return;
    await new Promise((r) => setTimeout(r, 15));
  }
}

export function resetAutoRunnersForTest(): void {
  for (const entry of autoRunners.values()) {
    entry.cancelRequested = true;
  }
  autoRunners.clear();
  activeExecutingIds.clear();
  queuedJobs.length = 0;
}
