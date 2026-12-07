import type { ActivityEvent, WorkflowState } from '@/domain/models/types';

export type StreamEventPayload =
  | { type: 'ACTIVITY'; event: ActivityEvent }
  | { type: 'STATE_CHANGE'; ticketId: string; ticketKey: string; from: WorkflowState | null; to: WorkflowState }
  | { type: 'NOTIFICATION'; level: ActivityEvent['level']; title: string; message: string };

type Listener = (payload: StreamEventPayload) => void;

/**
 * Local pub/sub event bus for live demo UI updates.
 * Designed with the same event envelope as future Server-Sent Events (SSE) / WebSocket streams.
 */
class WorkspaceEventBus {
  private listeners = new Set<Listener>();

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(payload: StreamEventPayload): void {
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(payload);
      } catch {
        // isolate subscriber errors
      }
    }
  }
}

export const workspaceEventBus = new WorkspaceEventBus();
