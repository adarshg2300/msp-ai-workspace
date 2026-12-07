import type { WorkspaceState } from '@/domain/models/types';

export const STORAGE_KEY = 'msp_ai_workspace_state_v1';
export const CURRENT_SCHEMA_VERSION = 1;

export interface PersistenceResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

export function loadWorkspaceState(): PersistenceResult<WorkspaceState> {
  if (typeof window === 'undefined') {
    return { ok: false, error: 'SSR environment' };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { ok: false, error: 'No saved state found' };
    }
    const parsed = JSON.parse(raw) as WorkspaceState;
    if (!parsed || parsed.version !== CURRENT_SCHEMA_VERSION || !Array.isArray(parsed.tickets)) {
      return { ok: false, error: 'Incompatible saved state version; resetting to seed.' };
    }
    return { ok: true, data: parsed };
  } catch (err) {
    return {
      ok: false,
      error: `Failed to read persisted workspace state: ${err instanceof Error ? err.message : 'Unknown error'}`,
    };
  }
}

export function saveWorkspaceState(state: WorkspaceState): PersistenceResult<void> {
  if (typeof window === 'undefined') {
    return { ok: true };
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: `Local storage write failed (quota or privacy mode): ${err instanceof Error ? err.message : 'Unknown error'}`,
    };
  }
}

export function clearWorkspaceState(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore storage errors on reset
  }
}
