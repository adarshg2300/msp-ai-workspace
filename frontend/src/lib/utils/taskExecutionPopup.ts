export type PopupAutoRunStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'waiting_human'
  | 'completed'
  | 'stopped'
  | 'error';

/**
 * Returns true when an auto-run status represents a finished/halted execution
 * that will not advance further on its own.
 */
export function isTerminalAutoRunStatus(status: PopupAutoRunStatus): boolean {
  return status === 'completed' || status === 'stopped' || status === 'error';
}

/**
 * Resolves which ticket (if any) should currently be displayed in the floating
 * TaskExecutionPopup card, honoring explicit user dismissal and open side drawers.
 */
export function resolveTaskExecutionPopupTicketId(params: {
  taskCreatedTicketId: string | null | undefined;
  autoRunTicketId: string | null | undefined;
  autoRunStatus: PopupAutoRunStatus;
  dismissedTicketId: string | null | undefined;
  trackerTicketId: string | null | undefined;
}): string | null {
  const candidate =
    params.taskCreatedTicketId ??
    (params.autoRunStatus !== 'idle' ? params.autoRunTicketId ?? null : null);

  if (!candidate) return null;
  if (params.dismissedTicketId === candidate) return null;
  if (params.trackerTicketId === candidate) return null;
  return candidate;
}
