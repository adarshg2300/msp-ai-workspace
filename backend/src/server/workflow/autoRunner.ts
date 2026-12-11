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
  currentState?: string;
  currentAgent?: string | null;
  currentPhase?: string;
  stageStartedAt?: string;
  estimatedStageSec?: number;
  estimatedTotalRemainingSec?: number;
}

interface AutoRunnerEntry extends AutoRunSnapshot {
  cancelRequested: boolean;
  completionPromise?: Promise<void>;
}

const TERMINAL_STATES = new Set(['MERGED_TO_DEVELOP', 'STOPPED', 'REJECTED', 'STALLED']);
const HUMAN_WAIT_STATES = new Set(['NEEDS_INFO', 'SPEC_APPROVAL', 'ESCALATED']);
const RETENTION_MS = 10 * 60_000;

interface StageEstimateMeta {
  agent: string | null;
  phase: string;
  stageSec: number;
  remainingSec: number;
}

const PIPELINE_TIMING_SEQUENCE: Array<{
  state: string;
  agent: string | null;
  phase: string;
  stageSec: number;
}> = [
  { state: 'NEW', agent: null, phase: 'Initializing ticket intake...', stageSec: 1 },
  { state: 'ANALYZING', agent: 'A1', phase: 'Agent A1 loading repository context...', stageSec: 8 },
  { state: 'READY_FOR_DEV', agent: 'A2', phase: 'Preparing A2 development branch...', stageSec: 1 },
  { state: 'DEVELOPING', agent: 'A2', phase: 'Agent A2 loading files & generating code...', stageSec: 14 },
  { state: 'CI', agent: null, phase: 'Running CI build & validation checks...', stageSec: 1 },
  { state: 'TESTING', agent: 'A3', phase: 'Agent A3 verifying code diff & ACs...', stageSec: 7 },
  { state: 'TESTS_FAILED', agent: 'A2', phase: 'Returning failed tests to A2...', stageSec: 1 },
  { state: 'IN_REVIEW', agent: 'A4', phase: 'Agent A4 reviewing PR & security...', stageSec: 7 },
  { state: 'CHANGES_REQUESTED', agent: 'A2', phase: 'Returning requested review fixes to A2...', stageSec: 1 },
  { state: 'VERIFIED', agent: 'A5', phase: 'Checking sign-offs & preparing merge...', stageSec: 1 },
  { state: 'MERGING', agent: 'A5', phase: 'Agent A5 evaluating 9 merge gates...', stageSec: 3 },
];

export function estimateStageTiming(state: string): StageEstimateMeta {
  const idx = PIPELINE_TIMING_SEQUENCE.findIndex((s) => s.state === state);
  if (idx === -1) {
    return {
      agent: null,
      phase: `Processing ${state}...`,
      stageSec: 4,
      remainingSec: 10,
    };
  }
  const current = PIPELINE_TIMING_SEQUENCE[idx];
  // Do not double-count retry transition states (`TESTS_FAILED` / `CHANGES_REQUESTED`) on normal path
  const remainingSec = PIPELINE_TIMING_SEQUENCE.slice(idx)
    .filter((s) => s.state === state || (s.state !== 'TESTS_FAILED' && s.state !== 'CHANGES_REQUESTED'))
    .reduce((acc, s) => acc + s.stageSec, 0);
  return {
    agent: current.agent,
    phase: current.phase,
    stageSec: current.stageSec,
    remainingSec,
  };
}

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
    currentState: entry.currentState,
    currentAgent: entry.currentAgent,
    currentPhase: entry.currentPhase,
    stageStartedAt: entry.stageStartedAt,
    estimatedStageSec: entry.estimatedStageSec,
    estimatedTotalRemainingSec: entry.estimatedTotalRemainingSec,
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

  const stepPauseMs = isTestRuntime() ? 5 : 40;

  try {
    while (!entry.cancelRequested) {
      const preDetail = await getTicketDetail(tenantId, ticketId).catch(() => null);
      if (preDetail?.ticket) {
        const meta = estimateStageTiming(preDetail.ticket.state);
        const stageNow = new Date().toISOString();
        entry.currentState = preDetail.ticket.state;
        entry.currentAgent = meta.agent;
        entry.currentPhase = meta.phase;
        entry.lastMessage = meta.phase;
        entry.stageStartedAt = stageNow;
        entry.estimatedStageSec = meta.stageSec;
        entry.estimatedTotalRemainingSec = meta.remainingSec;
        entry.updatedAt = stageNow;
      }

      const stepRes = await executeProdTicketStep({
        tenantId,
        ticketIdOrKey: ticketId,
        actor,
        onProgress: (phase) => {
          if (entry.cancelRequested || entry.status !== 'running') return;
          entry.currentPhase = phase;
          entry.lastMessage = phase;
          entry.updatedAt = new Date().toISOString();
        },
      });

      if (entry.cancelRequested) {
        if (entry.status !== 'stopped') {
          entry.status = 'paused';
          entry.currentPhase = 'Paused by operator';
          entry.estimatedStageSec = 0;
          entry.estimatedTotalRemainingSec = 0;
          entry.lastMessage = 'Paused by operator.';
          entry.updatedAt = new Date().toISOString();
        }
        break;
      }

      if (!stepRes.ok) {
        const isHumanWait =
          stepRes.code === 'WAITING_FOR_HUMAN' || stepRes.code === 'WAITING_FOR_APPROVAL';
        entry.status = isHumanWait ? 'waiting_human' : 'error';
        entry.currentPhase = isHumanWait ? 'Waiting for human approval/input' : 'Execution failed';
        entry.estimatedStageSec = 0;
        entry.estimatedTotalRemainingSec = 0;
        entry.lastMessage = stepRes.message;
        entry.updatedAt = new Date().toISOString();
        break;
      }

      entry.stepsExecuted += 1;
      const nextTicket = stepRes.data.ticket as DbTicketRecord | undefined;
      const nextState = nextTicket?.state;
      entry.currentState = nextState ?? entry.currentState;
      entry.lastMessage = String(
        stepRes.data.message || `Advanced ${entry.ticketKey} to ${nextState ?? 'next stage'}.`
      );
      entry.updatedAt = new Date().toISOString();

      if (nextState && TERMINAL_STATES.has(nextState)) {
        entry.status = nextState === 'MERGED_TO_DEVELOP' ? 'completed' : 'stopped';
        entry.currentAgent = null;
        entry.currentPhase = nextState === 'MERGED_TO_DEVELOP' ? 'Merged & completed' : `Stopped (${nextState})`;
        entry.estimatedStageSec = 0;
        entry.estimatedTotalRemainingSec = 0;
        break;
      }

      if (nextState && HUMAN_WAIT_STATES.has(nextState)) {
        entry.status = nextState === 'ESCALATED' ? 'waiting_human' : 'waiting_human';
        entry.currentAgent = null;
        entry.currentPhase =
          nextState === 'ESCALATED' ? 'Escalated — human intervention required' : `Waiting for human (${nextState})`;
        entry.estimatedStageSec = 0;
        entry.estimatedTotalRemainingSec = 0;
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
          entry.currentAgent = null;
          entry.currentPhase = 'Waiting for human QA & code-review sign-off';
          entry.estimatedStageSec = 0;
          entry.estimatedTotalRemainingSec = 0;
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
      entry.currentPhase = 'Unexpected execution error';
      entry.estimatedStageSec = 0;
      entry.estimatedTotalRemainingSec = 0;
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
  const initialMeta = estimateStageTiming(ticket.state);
  const entry: AutoRunnerEntry = {
    ticketId: ticket.id,
    tenantId,
    ticketKey: ticket.ticketKey,
    status: 'running',
    stepsExecuted: existing?.stepsExecuted ?? 0,
    lastMessage: initialMeta.phase || `Auto-running live pipeline (A1 → A5) for ${ticket.ticketKey}...`,
    startedAt: existing?.startedAt ?? now,
    updatedAt: now,
    currentState: ticket.state,
    currentAgent: initialMeta.agent,
    currentPhase: initialMeta.phase,
    stageStartedAt: now,
    estimatedStageSec: initialMeta.stageSec,
    estimatedTotalRemainingSec: initialMeta.remainingSec,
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
