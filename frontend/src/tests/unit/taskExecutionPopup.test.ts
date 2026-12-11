import { describe, expect, it } from 'vitest';
import {
  isTerminalAutoRunStatus,
  resolveTaskExecutionPopupTicketId,
  type PopupAutoRunStatus,
} from '@/lib/utils/taskExecutionPopup';

describe('taskExecutionPopup visibility & dismissal state', () => {
  it('identifies terminal auto-run statuses accurately', () => {
    expect(isTerminalAutoRunStatus('completed')).toBe(true);
    expect(isTerminalAutoRunStatus('stopped')).toBe(true);
    expect(isTerminalAutoRunStatus('error')).toBe(true);

    expect(isTerminalAutoRunStatus('idle')).toBe(false);
    expect(isTerminalAutoRunStatus('running')).toBe(false);
    expect(isTerminalAutoRunStatus('paused')).toBe(false);
    expect(isTerminalAutoRunStatus('waiting_human')).toBe(false);
  });

  it('shows popup for newly created ticket when auto-run is idle', () => {
    expect(
      resolveTaskExecutionPopupTicketId({
        taskCreatedTicketId: 'ticket-1',
        autoRunTicketId: null,
        autoRunStatus: 'idle',
        dismissedTicketId: null,
        trackerTicketId: null,
      })
    ).toBe('ticket-1');
  });

  it('hides popup once dismissed across every auto-run status (running, completed, stopped, paused, waiting_human, error)', () => {
    const statuses: PopupAutoRunStatus[] = [
      'running',
      'paused',
      'waiting_human',
      'completed',
      'stopped',
      'error',
    ];

    for (const status of statuses) {
      expect(
        resolveTaskExecutionPopupTicketId({
          taskCreatedTicketId: null,
          autoRunTicketId: 'ticket-dap-5',
          autoRunStatus: status,
          dismissedTicketId: 'ticket-dap-5',
          trackerTicketId: null,
        })
      ).toBeNull();
    }
  });

  it('hides popup when tracker drawer is open for the same ticket', () => {
    expect(
      resolveTaskExecutionPopupTicketId({
        taskCreatedTicketId: null,
        autoRunTicketId: 'ticket-1',
        autoRunStatus: 'running',
        dismissedTicketId: null,
        trackerTicketId: 'ticket-1',
      })
    ).toBeNull();
  });

  it('shows popup for a different ticket even if an earlier ticket was dismissed', () => {
    expect(
      resolveTaskExecutionPopupTicketId({
        taskCreatedTicketId: null,
        autoRunTicketId: 'ticket-2',
        autoRunStatus: 'running',
        dismissedTicketId: 'ticket-1',
        trackerTicketId: null,
      })
    ).toBe('ticket-2');
  });

  it('prefers taskCreatedTicketId over autoRunTicketId unless dismissed', () => {
    expect(
      resolveTaskExecutionPopupTicketId({
        taskCreatedTicketId: 'ticket-new',
        autoRunTicketId: 'ticket-old',
        autoRunStatus: 'completed',
        dismissedTicketId: null,
        trackerTicketId: null,
      })
    ).toBe('ticket-new');
  });
});
