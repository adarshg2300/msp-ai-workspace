'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ImplementationReport,
  MergeResult,
  RequirementSpec,
  ReviewReport,
  TestReport,
} from '@/domain/contracts/schemas';
import type {
  AgentId,
  AgentRunRecord,
  AppMode,
  ApprovalRequest,
  DemoScenarioId,
  EventLevel,
  IntegrationConnectionState,
  ProdConnectionConfig,
  ProdLiveSnapshot,
  Project,
  Repository,
  RepositoryInput,
  RepositoryRole,
  Ticket,
  ToastNotification,
  UserRole,
  WorkflowState,
  WorkspaceSettings,
  WorkspaceState,
} from '@/domain/models/types';
import { assertAuthorized } from '@/domain/permissions/rbac';
import type { CreateTaskInput } from '@/lib/validation/taskValidation';
import {
  createTicketFromWizard,
  decideApproval,
  simulateClarificationTimeout,
  startDemoScenario,
  stepTicketWorkflow,
  stopTicketWorkflow,
  submitClarificationAnswers,
  type EngineActionResult,
} from '@/services/demo-engine/DemoEngine';
import { workspaceEventBus } from '@/services/event-stream/eventBus';
import {
  clearWorkspaceState,
  loadWorkspaceState,
  saveWorkspaceState,
  STORAGE_KEY,
} from '@/services/storage/persistence';
import { isTerminalAutoRunStatus } from '@/lib/utils/taskExecutionPopup';
import { createInitialSeedState } from '@/services/storage/seed';

const DEFAULT_APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION || '2.1.0';

const DEFAULT_PROD_LIVE: ProdLiveSnapshot = {
  loaded: false,
  build: {
    version: DEFAULT_APP_VERSION,
    commit: null,
    shortCommit: null,
    branch: null,
    startedAt: null,
  },
  database: { mode: 'checking', connected: false, latencyMs: null },
  ai: {
    provider: 'none',
    model: 'not-configured',
    configured: false,
    agentModels: {
      A1: 'not-configured',
      A2: 'not-configured',
      A3: 'not-configured',
      A4: 'not-configured',
      A5: 'deterministic-merge-gate',
    },
  },
  github: { org: '', repo: '', connected: false, webhookConfigured: false },
  jira: { siteUrl: '', connected: false, webhookConfigured: false },
  security: {
    encryptionAlgorithm: 'AES-256-GCM',
    encryptionConfigured: false,
    encryptionSource: 'ephemeral',
    usingWeakDefaultKey: false,
    apiKeyConfigured: false,
  },
  budget: null,
};

function getInitialAppMode(): AppMode {
  return process.env.NEXT_PUBLIC_DEFAULT_APP_MODE === 'prod' ? 'prod' : 'demo';
}

function createBootState(): WorkspaceState {
  const base = createInitialSeedState();
  const initialMode = getInitialAppMode();
  return {
    ...base,
    appMode: initialMode,
    appModeExplicit: false,
    simulation:
      initialMode === 'prod'
        ? { ...base.simulation, activeTicketId: null, playbackState: 'idle' }
        : base.simulation,
  };
}

export type AutoRunStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'waiting_human'
  | 'completed'
  | 'stopped'
  | 'error';

export interface AutoRunState {
  ticketId: string | null;
  status: AutoRunStatus;
  lastMessage: string | null;
  stepsExecuted: number;
  startedAt: string | null;
  updatedAt?: string | null;
  currentState?: string | null;
  currentAgent?: string | null;
  currentPhase?: string | null;
  stageStartedAt?: string | null;
  estimatedStageSec?: number | null;
  estimatedTotalRemainingSec?: number | null;
}

export interface TaskCreatedPopupInfo {
  ticketId: string;
  ticketKey: string;
  title: string;
  autoStarted: boolean;
  syncedToJira?: boolean;
  jiraIssueUrl?: string | null;
  jiraSyncNotice?: string | null;
}

const DEFAULT_AUTO_RUN: AutoRunState = {
  ticketId: null,
  status: 'idle',
  lastMessage: null,
  stepsExecuted: 0,
  startedAt: null,
};

const TERMINAL_WORKFLOW_STATES = new Set(['MERGED_TO_DEVELOP', 'STOPPED', 'REJECTED', 'STALLED']);
const HUMAN_WAIT_STATES = new Set(['NEEDS_INFO', 'SPEC_APPROVAL', 'ESCALATED']);

export interface EscalationAiOverride {
  aiProvider?: 'inherit' | 'none' | 'gemini' | 'groq' | 'anthropic';
  aiModel?: string;
  aiApiKey?: string;
  activeAiKeyId?: string;
}

export interface ClarificationAttachmentInput {
  name: string;
  mimeType?: string;
  contentBase64?: string;
  textContent?: string;
}

export interface ClarificationSubmitOptions {
  attachments?: ClarificationAttachmentInput[];
  links?: string[];
  additionalNotes?: string;
  saveAsProjectRule?: boolean;
  selectedRepositoryId?: string;
}

interface WorkspaceContextValue {
  state: WorkspaceState;
  hydrated: boolean;
  prodLive: ProdLiveSnapshot;
  prodActionLoading: boolean;
  tenantTickets: Ticket[];
  tenantProjects: Project[];
  tenantApprovals: WorkspaceState['approvals'];
  tenantEvents: WorkspaceState['events'];
  activeTicket: Ticket | null;
  toasts: ToastNotification[];
  dismissToast: (id: string) => void;
  // Auto-run & Human Task Tracker Side UI
  autoRun: AutoRunState;
  backendAutoRuns: AutoRunState[];
  autoLaunching: boolean;
  jiraAutoSyncing: boolean;
  trackerTicketId: string | null;
  taskCreatedPopup: TaskCreatedPopupInfo | null;
  dismissedPopupTicketId: string | null;
  clarificationModalTicketId: string | null;
  openClarificationModal: (ticketId: string) => void;
  dismissClarificationModal: () => void;
  startAutoRun: (ticketId?: string, preloadedAutoRun?: Partial<AutoRunState>) => void;
  startAutoPipeline: (ticketId?: string) => Promise<void>;
  pauseAutoRun: () => void;
  resumeAutoRun: (ticketId?: string) => void;
  stopAutoRun: () => void;
  openTaskTracker: (ticketId: string) => void;
  closeTaskTracker: () => void;
  showTaskCreatedPopup: (info: TaskCreatedPopupInfo) => void;
  dismissTaskCreatedPopup: (ticketId?: string) => void;
  // Mode, Role & Tenant
  setAppMode: (mode: AppMode) => void;
  updateProdConfig: (updates: Partial<ProdConnectionConfig>) => void;
  setRole: (role: UserRole) => void;
  setActiveTenant: (tenantId: string) => void;
  // Workflow / Simulation Engine controls
  selectScenario: (scenarioId: DemoScenarioId, autoStart?: boolean) => EngineActionResult;
  selectActiveTicket: (ticketId: string) => void;
  setSimulationMode: (mode: 'step' | 'auto') => void;
  setSimulationSpeed: (speedMs: number) => void;
  runNextStep: (ticketId?: string) => EngineActionResult;
  startAutoPlayback: (ticketId?: string) => void;
  pausePlayback: () => void;
  resumePlayback: () => void;
  stopWorkflow: (ticketId?: string, reason?: string) => EngineActionResult;
  restartScenario: () => EngineActionResult;
  resetDemoWorkspace: () => void;
  // Interactions
  answerClarification: (
    ticketId: string,
    answers: Record<string, string>,
    options?: ClarificationSubmitOptions
  ) => EngineActionResult;
  triggerClarificationTimer: (ticketId: string, mode: '24h_reminder' | '72h_stalled') => EngineActionResult;
  actOnApproval: (
    approvalId: string,
    decision: 'Approved' | 'Rejected' | 'Info Requested',
    reason: string,
    options?: {
      autoContinue?: boolean;
      retryState?: WorkflowState;
      aiConfig?: EscalationAiOverride;
    }
  ) => EngineActionResult;
  retryEscalatedTicket: (
    ticketId: string,
    params?: {
      reason?: string;
      retryState?: WorkflowState;
      aiConfig?: EscalationAiOverride;
    }
  ) => Promise<{ ok: boolean; message: string }>;
  reassignApproval: (approvalId: string, newApprover: string) => void;
  createTask: (input: CreateTaskInput) => EngineActionResult;
  // Production live actions
  deleteProdTicket: (ticketId: string) => Promise<{ ok: boolean; message: string }>;
  syncJiraTickets: (
    projectKey?: string,
    options?: { silent?: boolean }
  ) => Promise<{
    ok: boolean;
    message: string;
    importedCount?: number;
    scanned?: number;
    importedKeys?: string[];
    importedTicketIds?: string[];
  }>;
  // Projects, Integrations, Settings, Budget
  createDemoProject: (project: Omit<Project, 'id' | 'tenantId'>) => { ok: boolean; message: string };
  deleteProject: (projectId: string) => Promise<{ ok: boolean; message: string }>;
  addProjectRepository: (
    projectId: string,
    repo: RepositoryInput
  ) => Promise<{ ok: boolean; message: string; repository?: Repository }>;
  updateProjectRepository: (
    projectId: string,
    repoId: string,
    updates: Partial<RepositoryInput>
  ) => Promise<{ ok: boolean; message: string; repository?: Repository }>;
  removeProjectRepository: (
    projectId: string,
    repoId: string,
    options?: { archiveOnly?: boolean }
  ) => Promise<{ ok: boolean; message: string; action?: 'deleted' | 'archived' }>;
  updateProjectBranches: (
    projectId: string,
    branches: { workingBranch: string; protectedBranch: string }
  ) => Promise<{ ok: boolean; message: string }>;
  switchProjectAiKey: (
    projectId: string,
    options: {
      activeAiKeyId?: string;
      aiProvider?: 'inherit' | 'none' | 'gemini' | 'groq' | 'anthropic';
      aiAutoFallback?: boolean;
    }
  ) => Promise<{ ok: boolean; message: string }>;
  toggleIntegration: (integrationId: string, nextState: IntegrationConnectionState) => { ok: boolean; message: string };
  updateSettings: (updater: (prev: WorkspaceSettings) => WorkspaceSettings) => { ok: boolean; message: string };
  updateBudget: (updates: Partial<WorkspaceState['budget']>) => { ok: boolean; message: string };
  resetBudgetHardStop: () => { ok: boolean; message: string };
  toggleKillSwitch: (enabled: boolean) => { ok: boolean; message: string };
  toggleAgentEnabled: (agentId: AgentId, enabled: boolean) => { ok: boolean; message: string };
  refreshProdStatus: () => Promise<{ tickets: Ticket[]; jiraConnected: boolean } | null>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

function normalizeConnectionState(raw: unknown, fallbackConnected: boolean): IntegrationConnectionState {
  const s = String(raw || '').trim();
  if (s === 'Connected' || s === 'Connected (demo)') return 'Connected';
  if (s === 'Authentication required') return 'Authentication required';
  if (s === 'Connection expired') return 'Connection expired';
  if (s === 'Connection error') return 'Connection error';
  return fallbackConnected ? 'Connected' : 'Not connected';
}

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<WorkspaceState>(() => createBootState());
  const [hydrated, setHydrated] = useState(false);
  const [prodLive, setProdLive] = useState<ProdLiveSnapshot>(DEFAULT_PROD_LIVE);
  const [prodActionLoading, setProdActionLoading] = useState(false);
  const [autoLaunching, setAutoLaunching] = useState(false);
  const [jiraAutoSyncing, setJiraAutoSyncing] = useState(false);
  const [toasts, setToasts] = useState<ToastNotification[]>([]);
  const [autoRun, setAutoRun] = useState<AutoRunState>(DEFAULT_AUTO_RUN);
  const [backendAutoRuns, setBackendAutoRuns] = useState<AutoRunState[]>([]);
  const [trackerTicketId, setTrackerTicketId] = useState<string | null>(null);
  const [taskCreatedPopup, setTaskCreatedPopup] = useState<TaskCreatedPopupInfo | null>(null);
  const [dismissedPopupTicketId, setDismissedPopupTicketId] = useState<string | null>(null);
  const [clarificationModalTicketId, setClarificationModalTicketId] = useState<string | null>(null);
  const autoOpenedClarificationKeysRef = useRef<Set<string>>(new Set());

  const stateRef = useRef(state);
  stateRef.current = state;
  const prodLiveRef = useRef(prodLive);
  prodLiveRef.current = prodLive;
  const autoRunRef = useRef(autoRun);
  autoRunRef.current = autoRun;
  const taskCreatedPopupRef = useRef(taskCreatedPopup);
  taskCreatedPopupRef.current = taskCreatedPopup;
  const dismissedPopupTicketIdRef = useRef(dismissedPopupTicketId);
  dismissedPopupTicketIdRef.current = dismissedPopupTicketId;
  const autoRunBusyRef = useRef(false);
  const backendDrivenRef = useRef(false);
  const localPauseOverrideRef = useRef<{ ticketId: string; untilMs: number } | null>(null);
  const lastNotifiedBackendStateRef = useRef<Record<string, string>>({});
  const jiraAutoSyncedOnBootRef = useRef(false);

  const openClarificationModal = useCallback((ticketId: string) => {
    setClarificationModalTicketId(ticketId);
  }, []);

  const dismissClarificationModal = useCallback(() => {
    setClarificationModalTicketId(null);
  }, []);

  // Automatically open the Human Clarification Popup when a Production ticket pauses in NEEDS_INFO
  useEffect(() => {
    if (state.appMode !== 'prod') return;
    const needsInfoTicket = state.tickets.find(
      (t) => t.tenantId === state.activeTenantId && t.state === 'NEEDS_INFO'
    );
    if (!needsInfoTicket) return;
    const latestSpec = needsInfoTicket.requirementSpecs[needsInfoTicket.requirementSpecs.length - 1];
    const key = `${needsInfoTicket.id}:v${latestSpec?.version ?? 1}`;
    if (!autoOpenedClarificationKeysRef.current.has(key)) {
      autoOpenedClarificationKeysRef.current.add(key);
      setClarificationModalTicketId(needsInfoTicket.id);
    }
  }, [state.appMode, state.activeTenantId, state.tickets]);

  const notify = useCallback((level: EventLevel, title: string, message: string) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [{ id, level, title, message, createdAt: new Date().toISOString() }, ...prev].slice(0, 4));
    workspaceEventBus.emit({ type: 'NOTIFICATION', level, title, message });
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const openTaskTracker = useCallback((ticketId: string) => {
    setTrackerTicketId(ticketId);
  }, []);

  const closeTaskTracker = useCallback(() => {
    setTrackerTicketId(null);
  }, []);

  const clearPopupDismissal = useCallback(() => {
    dismissedPopupTicketIdRef.current = null;
    setDismissedPopupTicketId(null);
  }, []);

  const showTaskCreatedPopup = useCallback(
    (info: TaskCreatedPopupInfo) => {
      clearPopupDismissal();
      taskCreatedPopupRef.current = info;
      setTaskCreatedPopup(info);
      setAutoRun((prev) =>
        prev.ticketId && prev.ticketId !== info.ticketId && isTerminalAutoRunStatus(prev.status)
          ? DEFAULT_AUTO_RUN
          : prev
      );
    },
    [clearPopupDismissal]
  );

  const dismissTaskCreatedPopup = useCallback((ticketId?: string) => {
    const targetId =
      ticketId ?? taskCreatedPopupRef.current?.ticketId ?? autoRunRef.current.ticketId;
    taskCreatedPopupRef.current = null;
    setTaskCreatedPopup(null);
    if (targetId) {
      dismissedPopupTicketIdRef.current = targetId;
      setDismissedPopupTicketId(targetId);
    }
    if (isTerminalAutoRunStatus(autoRunRef.current.status)) {
      autoRunRef.current = DEFAULT_AUTO_RUN;
    }
    setAutoRun((prev) =>
      prev.ticketId && isTerminalAutoRunStatus(prev.status) ? DEFAULT_AUTO_RUN : prev
    );
  }, []);

  // Hydrate from localStorage on mount & ensure backward compatibility
  useEffect(() => {
    const loaded = loadWorkspaceState();
    const defaultMode = getInitialAppMode();
    if (loaded.ok && loaded.data) {
      const defaults = createBootState();
      setState({
        ...defaults,
        ...loaded.data,
        appMode: loaded.data.appMode ?? defaultMode,
        appModeExplicit: Boolean(loaded.data.appModeExplicit),
        prodConfig: { ...defaults.prodConfig, ...(loaded.data.prodConfig ?? {}) },
        currentUserRole: 'Admin',
      });
    }
    setHydrated(true);

    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue) as WorkspaceState;
          if (parsed && Array.isArray(parsed.tickets)) {
            const defaults = createBootState();
            setState({
              ...defaults,
              ...parsed,
              appMode: parsed.appMode ?? defaultMode,
              appModeExplicit: Boolean(parsed.appModeExplicit),
              prodConfig: { ...defaults.prodConfig, ...(parsed.prodConfig ?? {}) },
              currentUserRole: 'Admin',
            });
          }
        } catch {
          // ignore malformed storage sync
        }
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Persist whenever state changes after hydration
  useEffect(() => {
    if (!hydrated) return;
    const saved = saveWorkspaceState(state);
    if (!saved.ok && saved.error) {
      notify('WARNING', 'Persistence Notice', saved.error);
    }
  }, [state, hydrated, notify]);

  // Sync ALL real live integrations & PostgreSQL entities into Prod Mode slice
  const refreshProdStatus = useCallback(async (): Promise<{
    tickets: Ticket[];
    jiraConnected: boolean;
  } | null> => {
    if (typeof window === 'undefined') return null;
    try {
      const res = await fetch('/api/prod/status', { cache: 'no-store' });
      if (!res.ok) return null;
      const json = await res.json();
      if (!json?.ok || !json?.data) return null;

      const live = json.data.liveIntegrations;
      const db = json.data.database;
      const sec = json.data.security;
      const build = json.data.build;
      const dbConnected = Boolean(db?.connected);
      const liveBudget = json.data.budget ?? null;
      const jiraConnected = Boolean(live?.jiraConnected);

      setProdLive({
        loaded: true,
        build: {
          version:
            typeof build?.version === 'string' && build.version.trim()
              ? build.version.trim()
              : DEFAULT_APP_VERSION,
          commit: typeof build?.commit === 'string' && build.commit.trim() ? build.commit.trim() : null,
          shortCommit:
            typeof build?.shortCommit === 'string' && build.shortCommit.trim()
              ? build.shortCommit.trim()
              : typeof build?.commit === 'string' && build.commit.trim()
              ? build.commit.trim().slice(0, 7)
              : null,
          branch: typeof build?.branch === 'string' && build.branch.trim() ? build.branch.trim() : null,
          startedAt:
            typeof build?.startedAt === 'string' && build.startedAt.trim()
              ? build.startedAt.trim()
              : null,
        },
        database: {
          mode: String(db?.mode ?? 'memory-fallback'),
          connected: dbConnected,
          latencyMs: typeof db?.latencyMs === 'number' ? db.latencyMs : null,
        },
        ai: {
          provider: String(live?.aiProvider ?? 'none'),
          model: String(live?.aiModel ?? 'not-configured'),
          configured: Boolean(live?.aiConfigured),
          agentModels: live?.agentModels ?? DEFAULT_PROD_LIVE.ai.agentModels,
        },
        github: {
          org: String(live?.githubOrg ?? ''),
          repo: String(live?.githubRepo ?? ''),
          connected: Boolean(live?.githubConnected),
          webhookConfigured: Boolean(live?.githubWebhookConfigured),
        },
        jira: {
          siteUrl: String(live?.jiraSiteUrl ?? ''),
          connected: jiraConnected,
          webhookConfigured: Boolean(live?.jiraWebhookConfigured),
          autoSync: live?.jiraAutoSync ?? undefined,
        },
        security: {
          encryptionAlgorithm: 'AES-256-GCM',
          encryptionConfigured: Boolean(sec?.encryptionConfigured),
          encryptionSource:
            sec?.encryptionSource === 'MSP_ENCRYPTION_KEY' ||
            sec?.encryptionSource === 'MSP_API_KEY'
              ? sec.encryptionSource
              : 'ephemeral',
          usingWeakDefaultKey: Boolean(sec?.usingWeakDefaultKey),
          apiKeyConfigured: Boolean(sec?.apiKeyConfigured),
        },
        budget: liveBudget,
      });

      // Only hydrate live DB rows when real PostgreSQL or live integrations are active
      if (!dbConnected && !live?.aiConfigured && !live?.githubConnected && !jiraConnected) {
        return { tickets: [], jiraConnected: false };
      }

      const liveProjects: Project[] = (json.data.projects || []).map((p: Record<string, unknown>) => {
        const rawInt = (p.integrationConfig && typeof p.integrationConfig === 'object'
          ? p.integrationConfig
          : undefined) as Project['integrationConfig'] | undefined;

        const projectWorkingBranch =
          rawInt?.workingBranch?.trim() || 'develop';
        const projectProtectedBranch =
          rawInt?.protectedBranch?.trim() || 'master';
        const defaultProtectedList = Array.from(
          new Set([projectProtectedBranch, 'master', 'main', projectWorkingBranch])
        );

        const dbRepos: Repository[] = Array.isArray(p.repositories)
          ? (p.repositories as Array<Record<string, unknown>>).map((r) => ({
              id: String(r.id),
              name: String(r.name),
              fullName: String(r.fullName),
              role: (r.role as RepositoryRole | undefined) || 'other',
              label: typeof r.label === 'string' ? r.label : '',
              gitProvider: r.gitProvider === 'gitlab' ? 'gitlab' : 'github',
              gitlabBaseUrl: typeof r.gitlabBaseUrl === 'string' ? r.gitlabBaseUrl : '',
              hasTokenOverride: Boolean(r.hasTokenOverride),
              tokenOverrideMask:
                typeof r.tokenOverrideMask === 'string' ? r.tokenOverrideMask : undefined,
              routingTags: Array.isArray(r.routingTags) ? (r.routingTags as string[]) : [],
              techStack: Array.isArray(r.techStack) ? (r.techStack as string[]) : [],
              testCommand: typeof r.testCommand === 'string' ? r.testCommand : '',
              description: typeof r.description === 'string' ? r.description : '',
              isDefault: Boolean(r.isDefault),
              isActive: r.isActive === undefined ? true : Boolean(r.isActive),
              defaultBranch: String(r.defaultBranch || projectWorkingBranch),
              protectedBranches: Array.isArray(r.protectedBranches)
                ? (r.protectedBranches as string[])
                : defaultProtectedList,
              connectionState: normalizeConnectionState(r.connectionState, true),
              lastSyncedAt: String(r.lastSyncedAt || new Date().toISOString()),
              activeModuleLocks: [],
            }))
          : [];

        const repoFromInt = rawInt?.githubRepo?.trim();
        const resolvedRepos: Repository[] =
          dbRepos.length > 0
            ? dbRepos
            : repoFromInt
            ? [
                {
                  id: `repo-${String(p.id)}`,
                  name: repoFromInt.split('/').pop() || repoFromInt,
                  fullName: repoFromInt,
                  role: 'other',
                  isDefault: true,
                  isActive: true,
                  defaultBranch: projectWorkingBranch,
                  protectedBranches: defaultProtectedList,
                  connectionState: 'Connected' as const,
                  lastSyncedAt: new Date().toISOString(),
                  activeModuleLocks: [],
                },
              ]
            : live?.githubConnected && live?.githubOrg && live?.githubRepo
            ? [
                {
                  id: `repo-${String(p.id)}`,
                  name: String(live.githubRepo),
                  fullName: `${live.githubOrg}/${live.githubRepo}`,
                  role: 'other',
                  isDefault: true,
                  isActive: true,
                  defaultBranch: projectWorkingBranch,
                  protectedBranches: defaultProtectedList,
                  connectionState: 'Connected' as const,
                  lastSyncedAt: new Date().toISOString(),
                  activeModuleLocks: [],
                },
              ]
            : [];

        const rawReadiness = (p.readiness && typeof p.readiness === 'object'
          ? p.readiness
          : {}) as Partial<Project['readiness']>;
        const rawWf = (p.workflowSettings && typeof p.workflowSettings === 'object'
          ? p.workflowSettings
          : {}) as Partial<Project['workflowSettings']>;
        const rawCtx = (p.contextDocs && typeof p.contextDocs === 'object'
          ? p.contextDocs
          : undefined) as Project['contextPreview'] | undefined;

        const ticketConnected =
          Boolean(live?.jiraConnected) ||
          Boolean(rawInt?.jiraSiteUrl?.trim()) ||
          String(p.ticketSystemState || '') === 'Connected';

        return {
          id: String(p.id),
          tenantId: String(p.tenantId || 'tenant-msp-default'),
          environment: 'prod' as const,
          key: String(p.projectKey || ''),
          name: String(p.name || ''),
          description: String(p.description || ''),
          techStack: Array.isArray(p.techStack) ? (p.techStack as string[]) : [],
          ticketSystem: (p.ticketSystem as Project['ticketSystem']) || 'Jira',
          ticketSystemState: ticketConnected ? ('Connected' as const) : ('Not connected' as const),
          repositories: resolvedRepos,
          readiness: {
            rootClaudeMd: rawReadiness.rootClaudeMd ?? Boolean(rawCtx?.claudeMd),
            moduleDocs: rawReadiness.moduleDocs ?? false,
            architectureDocs: rawReadiness.architectureDocs ?? Boolean(rawCtx?.architectureSummary),
            adrs: rawReadiness.adrs ?? false,
            businessRules: rawReadiness.businessRules ?? Boolean(rawCtx?.businessRules),
            testingGuide: rawReadiness.testingGuide ?? Boolean(rawCtx?.testingGuide),
            gitBranchProtection: rawReadiness.gitBranchProtection ?? Boolean(live?.githubConnected),
            agentPermissions: rawReadiness.agentPermissions ?? true,
          },
          workflowSettings: {
            autoMergeToDevelop: rawWf.autoMergeToDevelop ?? true,
            maxParallelTickets: rawWf.maxParallelTickets ?? 2,
            diffBudgetFiles: rawWf.diffBudgetFiles ?? 25,
            diffBudgetLines: rawWf.diffBudgetLines ?? 800,
            coverageThreshold: rawWf.coverageThreshold ?? 0.8,
            shadowMode: rawWf.shadowMode ?? false,
          },
          integrationConfig: rawInt,
          contextPreview: rawCtx && Object.keys(rawCtx).length > 0 ? rawCtx : undefined,
        };
      });

      const liveTickets: Ticket[] = (json.data.tickets || []).map((t: Record<string, unknown>) => {
        const rawContracts = Array.isArray(t.contracts)
          ? (t.contracts as Array<{ contractKind?: string; payload?: unknown }>)
          : [];
        const requirementSpecs: RequirementSpec[] = [];
        const implementationReports: ImplementationReport[] = [];
        const testReports: TestReport[] = [];
        const reviewReports: ReviewReport[] = [];
        const mergeResults: MergeResult[] = [];

        for (const ct of rawContracts) {
          if (!ct?.payload) continue;
          if (ct.contractKind === 'RequirementSpec') requirementSpecs.push(ct.payload as RequirementSpec);
          else if (ct.contractKind === 'ImplementationReport') implementationReports.push(ct.payload as ImplementationReport);
          else if (ct.contractKind === 'TestReport') testReports.push(ct.payload as TestReport);
          else if (ct.contractKind === 'ReviewReport') reviewReports.push(ct.payload as ReviewReport);
          else if (ct.contractKind === 'MergeResult') mergeResults.push(ct.payload as MergeResult);
        }

        const rawTransitions = Array.isArray(t.transitions)
          ? (t.transitions as Array<Record<string, unknown>>).map((tr) => ({
              id: String(tr.id),
              from: (tr.fromState as Ticket['state'] | null) ?? null,
              to: tr.toState as Ticket['state'],
              reason: String(tr.reason || ''),
              actor: String(tr.actor || 'Orchestrator'),
              timestamp: String(tr.createdAt || new Date().toISOString()),
              idempotencyKey: (tr.idempotencyKey as string | undefined) || undefined,
            }))
          : [];

        const rawRuns: AgentRunRecord[] = Array.isArray(t.agentRuns)
          ? (t.agentRuns as Array<Record<string, unknown>>).map((r) => ({
              id: String(r.id),
              ticketId: String(r.ticketId),
              ticketKey: String(r.ticketKey),
              agentId: r.agentId as AgentId,
              stage: r.stage as Ticket['state'],
              status: r.status as AgentRunRecord['status'],
              model: String(r.model || ''),
              startedAt: String(r.startedAt || new Date().toISOString()),
              endedAt: (r.endedAt as string | undefined) || undefined,
              durationMs: r.durationMs != null ? Number(r.durationMs) : undefined,
              turnsUsed: Number(r.turnsUsed ?? 0),
              maxTurns: Number(r.maxTurns ?? 12),
              tokensUsed: Number(r.tokensUsed ?? (Number(r.inputTokens ?? 0) + Number(r.outputTokens ?? 0))),
              estimatedCostUsd: Number(r.estimatedCostUsd ?? 0),
              inputSummary: String(r.inputSummary || ''),
              outputSummary: (r.outputSummary as string | undefined) || undefined,
              error: (r.errorMessage as string | undefined) || undefined,
              retryCount: Number(r.retryCount ?? 0),
              logs: Array.isArray(r.logs) ? (r.logs as string[]) : [],
            }))
          : [];

        const matchedProj = liveProjects.find((lp) => lp.id === String(t.projectId || ''));
        const rawRepoName = String(t.repositoryName || '');
        const resolvedTicketRepoId =
          (typeof t.repositoryId === 'string' && t.repositoryId.trim()) ||
          matchedProj?.repositories.find(
            (r) =>
              rawRepoName &&
              (r.fullName.toLowerCase() === rawRepoName.toLowerCase() ||
                r.name.toLowerCase() === rawRepoName.toLowerCase())
          )?.id ||
          '';

        return {
          id: String(t.id),
          tenantId: String(t.tenantId || 'tenant-msp-default'),
          environment: 'prod' as const,
          key: String(t.ticketKey),
          title: String(t.title),
          description: String(t.description || ''),
          category: (t.category as Ticket['category']) || 'Bug fix',
          projectId: String(t.projectId || ''),
          repositoryId: resolvedTicketRepoId,
          repositoryName: rawRepoName,
          priority: (t.priority as Ticket['priority']) || 'Medium',
          risk: (t.risk as Ticket['risk']) || 'low',
          reporter: String(t.reporter || 'Workspace Admin'),
          assignee: String(t.assignee || 'MSP AI Pipeline'),
          aiEligible: Boolean(t.aiEligible ?? true),
          outOfAutonomousScope: Boolean(t.outOfAutonomousScope ?? false),
          targetBranch: String(t.targetBranch || 'develop'),
          scenarioId: 'happy_path' as const,
          state: (t.state as Ticket['state']) || 'NEW',
          currentAgent: (t.currentAgent as Ticket['currentAgent']) ?? null,
          branch: (t.branch as string | undefined) || undefined,
          headSha: (t.headSha as string | undefined) || undefined,
          pullRequestNumber: t.pullRequestNumber != null ? Number(t.pullRequestNumber) : undefined,
          pullRequestStatus:
            t.state === 'MERGED_TO_DEVELOP'
              ? 'Merged'
              : t.pullRequestNumber != null
              ? 'Open'
              : undefined,
          loopCount: Number(t.loopCount ?? 0),
          maxLoops: Number(t.maxLoops ?? 3),
          expectedBehaviour: String(t.expectedBehaviour || ''),
          rawAcceptanceCriteria: Array.isArray(t.rawAcceptanceCriteria)
            ? (t.rawAcceptanceCriteria as string[])
            : [],
          relevantModules: Array.isArray(t.relevantModules) ? (t.relevantModules as string[]) : [],
          referenceLinks: [],
          attachments: [],
          requirementSpecs,
          implementationReports,
          testReports,
          reviewReports,
          mergeResults,
          transitions: rawTransitions,
          agentRuns: rawRuns,
          escalationSummary: (t.escalationSummary as string | undefined) || undefined,
          estimatedCostUsd: Number(t.estimatedCostUsd ?? 0),
          createdAt: String(t.createdAt || new Date().toISOString()),
          updatedAt: String(t.updatedAt || new Date().toISOString()),
          startedAt: String(t.createdAt || new Date().toISOString()),
          simulationStepIndex: 0,
        };
      });

      const liveApprovals: ApprovalRequest[] = (json.data.approvals || []).map(
        (a: Record<string, unknown>) => ({
          id: String(a.id),
          tenantId: String(a.tenantId || 'tenant-msp-default'),
          environment: 'prod' as const,
          ticketId: String(a.ticketId),
          ticketKey: String(a.ticketKey),
          ticketTitle: String(a.ticketTitle),
          type: a.approvalType as ApprovalRequest['type'],
          risk: (a.risk as ApprovalRequest['risk']) || 'high',
          requestingAgent: (a.requestingAgent as ApprovalRequest['requestingAgent']) || 'Orchestrator',
          reason: String(a.reason || ''),
          artifacts: Array.isArray(a.artifacts) ? (a.artifacts as string[]) : [],
          submittedAt: String(a.submittedAt || new Date().toISOString()),
          assignedApprover: String(a.assignedApprover || 'Tech Lead / Admin'),
          allowedRoles: Array.isArray(a.allowedRoles)
            ? (a.allowedRoles as UserRole[])
            : ['Admin', 'Tech Lead'],
          status: (a.status as ApprovalRequest['status']) || 'Pending',
          decidedBy: (a.decidedBy as string | undefined) || undefined,
          decidedAt: (a.decidedAt as string | undefined) || undefined,
          decisionReason: (a.decisionReason as string | undefined) || undefined,
        })
      );

      const liveEvents = (json.data.events || []).map((e: Record<string, unknown>) => ({
        id: String(e.id),
        tenantId: String(e.tenantId || 'tenant-msp-default'),
        environment: 'prod' as const,
        ticketId: (e.ticketId as string | undefined) || undefined,
        ticketKey: (e.ticketKey as string | undefined) || undefined,
        agentId: (e.agentId as WorkspaceState['events'][number]['agentId']) || 'Orchestrator',
        level: (e.level as EventLevel) || 'INFO',
        timestamp: String(e.createdAt || new Date().toISOString()),
        summary: String(e.summary || ''),
        technicalLog: (e.technicalLog as string | undefined) || undefined,
      }));

      setState((prev) => {
        const shouldAutoSwitchToProd = dbConnected && !prev.appModeExplicit && prev.appMode !== 'prod';
        const nextMode: AppMode = shouldAutoSwitchToProd ? 'prod' : prev.appMode;
        const firstProjectKey = liveProjects[0]?.key || '';

        const nextActiveTicketId =
          nextMode === 'prod'
            ? liveTickets.some((t) => t.id === prev.simulation.activeTicketId)
              ? prev.simulation.activeTicketId
              : liveTickets[0]?.id ?? null
            : prev.simulation.activeTicketId;

        return {
          ...prev,
          appMode: nextMode,
          prodConfig: {
            ...prev.prodConfig,
            claudeKeyConfigured: Boolean(live?.aiConfigured),
            claudeKeyMasked: live?.aiConfigured
              ? `${live.aiProvider}:${live.aiModel} (live)`
              : '',
            githubOrg: live?.githubOrg || prev.prodConfig.githubOrg,
            githubRepo: live?.githubRepo || prev.prodConfig.githubRepo,
            githubAppsInstalled: Boolean(live?.githubConnected),
            masterProtectionVerified: Boolean(live?.githubConnected),
            jiraSiteUrl: live?.jiraSiteUrl || prev.prodConfig.jiraSiteUrl,
            jiraProjectKey: firstProjectKey || prev.prodConfig.jiraProjectKey,
            jiraWebhookConfigured: Boolean(live?.jiraWebhookConfigured),
          },
          projects: [
            ...prev.projects.filter((p) => (p.environment ?? 'demo') !== 'prod'),
            ...liveProjects,
          ],
          tickets: [
            ...prev.tickets.filter((t) => (t.environment ?? 'demo') !== 'prod'),
            ...liveTickets,
          ],
          approvals: [
            ...prev.approvals.filter((a) => (a.environment ?? 'demo') !== 'prod'),
            ...liveApprovals,
          ],
          events: [
            ...prev.events.filter((e) => (e.environment ?? 'demo') !== 'prod'),
            ...liveEvents,
          ],
          simulation: {
            ...prev.simulation,
            activeTicketId: nextActiveTicketId,
          },
        };
      });

      const rawAutoRuns = Array.isArray(json.data.autoRunTickets)
        ? (json.data.autoRunTickets as Array<Record<string, unknown>>)
        : [];
      const mappedAutoRuns: AutoRunState[] = rawAutoRuns.map((r) => ({
        ticketId: String(r.ticketId || ''),
        status: (r.status as AutoRunStatus) || 'idle',
        lastMessage: r.lastMessage ? String(r.lastMessage) : null,
        stepsExecuted: Number(r.stepsExecuted ?? 0),
        startedAt: r.startedAt ? String(r.startedAt) : null,
        updatedAt: r.updatedAt ? String(r.updatedAt) : null,
        currentState: r.currentState ? String(r.currentState) : null,
        currentAgent: r.currentAgent ? String(r.currentAgent) : null,
        currentPhase: r.currentPhase ? String(r.currentPhase) : null,
        stageStartedAt: r.stageStartedAt ? String(r.stageStartedAt) : null,
        estimatedStageSec:
          typeof r.estimatedStageSec === 'number' ? r.estimatedStageSec : null,
        estimatedTotalRemainingSec:
          typeof r.estimatedTotalRemainingSec === 'number'
            ? r.estimatedTotalRemainingSec
            : null,
      }));
      setBackendAutoRuns(mappedAutoRuns);

      const currentAuto = autoRunRef.current;
      const pauseOverride = localPauseOverrideRef.current;
      const isLocallyPausedRecently = Boolean(
        pauseOverride && Date.now() < pauseOverride.untilMs
      );
      const matchingBackend = currentAuto.ticketId
        ? mappedAutoRuns.find((r) => r.ticketId === currentAuto.ticketId)
        : undefined;
      const activeBackendRun = mappedAutoRuns.find((r) => r.status === 'running');
      const shouldPreferActiveBackendRun = Boolean(
        activeBackendRun &&
          activeBackendRun.ticketId !== currentAuto.ticketId &&
          isTerminalAutoRunStatus(currentAuto.status) &&
          (!matchingBackend || matchingBackend.status !== 'running')
      );

      if (
        matchingBackend &&
        !shouldPreferActiveBackendRun &&
        (!isLocallyPausedRecently || pauseOverride?.ticketId !== matchingBackend.ticketId)
      ) {
        if (
          matchingBackend.status === 'running' ||
          (currentAuto.status === 'running' && backendDrivenRef.current) ||
          (currentAuto.status !== 'paused' && matchingBackend.status !== 'paused')
        ) {
          if (matchingBackend.status === 'running') {
            backendDrivenRef.current = true;
          }
          setAutoRun(matchingBackend);
          if (matchingBackend.ticketId && matchingBackend.status !== 'running') {
            const ticketIdKey = matchingBackend.ticketId;
            const notifyKey = `${ticketIdKey}:${matchingBackend.status}`;
            if (lastNotifiedBackendStateRef.current[ticketIdKey] !== notifyKey) {
              lastNotifiedBackendStateRef.current[ticketIdKey] = notifyKey;
              if (matchingBackend.status === 'completed') {
                notify(
                  'SUCCESS',
                  'Task Completed!',
                  matchingBackend.lastMessage || 'All pipeline steps passed.'
                );
              } else if (matchingBackend.status === 'waiting_human') {
                notify(
                  'WARNING',
                  'Human Action Required',
                  matchingBackend.lastMessage || 'Awaiting human action.'
                );
              } else if (matchingBackend.status === 'error') {
                notify(
                  'ERROR',
                  'Pipeline Error',
                  matchingBackend.lastMessage || 'Execution encountered an error.'
                );
              }
            }
          }
        }
      } else if (currentAuto.status === 'running' && backendDrivenRef.current && currentAuto.ticketId) {
        const linkedTicket = liveTickets.find((item) => item.id === currentAuto.ticketId);
        if (linkedTicket) {
          if (TERMINAL_WORKFLOW_STATES.has(linkedTicket.state)) {
            setAutoRun((prev) => ({
              ...prev,
              status: linkedTicket.state === 'MERGED_TO_DEVELOP' ? 'completed' : 'stopped',
              estimatedStageSec: 0,
              estimatedTotalRemainingSec: 0,
              lastMessage:
                linkedTicket.state === 'MERGED_TO_DEVELOP'
                  ? `Merged ${linkedTicket.key} into ${linkedTicket.targetBranch}.`
                  : `Stopped in ${linkedTicket.state}.`,
            }));
          } else if (HUMAN_WAIT_STATES.has(linkedTicket.state)) {
            setAutoRun((prev) => ({
              ...prev,
              status: 'waiting_human',
              estimatedStageSec: 0,
              estimatedTotalRemainingSec: 0,
              lastMessage:
                linkedTicket.escalationSummary || `Waiting for human action (${linkedTicket.state}).`,
            }));
          }
        }
      } else if (
        activeBackendRun &&
        (currentAuto.status === 'idle' || isTerminalAutoRunStatus(currentAuto.status)) &&
        (!isLocallyPausedRecently || pauseOverride?.ticketId !== activeBackendRun.ticketId)
      ) {
        backendDrivenRef.current = true;
        setAutoRun(activeBackendRun);
        if (
          dismissedPopupTicketIdRef.current &&
          dismissedPopupTicketIdRef.current !== activeBackendRun.ticketId
        ) {
          clearPopupDismissal();
        }
        const runningTicket = liveTickets.find((item) => item.id === activeBackendRun.ticketId);
        if (
          runningTicket &&
          dismissedPopupTicketIdRef.current !== runningTicket.id &&
          lastNotifiedBackendStateRef.current[runningTicket.id] !== 'auto_started'
        ) {
          lastNotifiedBackendStateRef.current[runningTicket.id] = 'auto_started';
          setState((prev) => ({
            ...prev,
            simulation: {
              ...prev.simulation,
              activeTicketId: runningTicket.id,
              mode: 'auto',
              playbackState: 'running',
            },
          }));
          setTaskCreatedPopup({
            ticketId: runningTicket.id,
            ticketKey: runningTicket.key,
            title: runningTicket.title,
            autoStarted: true,
          });
        }
      }

      return { tickets: liveTickets, jiraConnected };
    } catch {
      // Ignore network errors in offline/test environments
      return null;
    }
  }, [clearPopupDismissal, notify]);

  const anyBackendAutoRunning = useMemo(
    () => backendAutoRuns.some((r) => r.status === 'running'),
    [backendAutoRuns]
  );

  useEffect(() => {
    if (!hydrated) return;
    refreshProdStatus();
    if (state.appMode !== 'prod') return;

    const pollMs =
      autoRun.status === 'running' || anyBackendAutoRunning ? 1_000 : 10_000;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshProdStatus();
      }
    }, pollMs);
    return () => window.clearInterval(timer);
  }, [hydrated, state.appMode, autoRun.status, anyBackendAutoRunning, refreshProdStatus]);

  const setRole = useCallback(
    (role: UserRole) => {
      const matchingUser = stateRef.current.users.find((u) => u.role === role);
      const name = matchingUser?.name ?? `${role} User`;
      setState((prev) => ({
        ...prev,
        currentUserRole: role,
        currentUserName: name,
      }));
      notify('INFO', 'Role Switched', `Active role is now ${role} (${name}). Permissions updated immediately.`);
    },
    [notify]
  );

  const setActiveTenant = useCallback(
    (tenantId: string) => {
      const tenant = stateRef.current.tenants.find((t) => t.id === tenantId);
      if (!tenant) return;
      setState((prev) => {
        const firstTicket = prev.tickets.find((t) => t.tenantId === tenantId);
        return {
          ...prev,
          activeTenantId: tenantId,
          simulation: {
            ...prev.simulation,
            activeTicketId: firstTicket?.id ?? null,
            playbackState: 'idle',
          },
        };
      });
      notify('INFO', 'Tenant Isolation Context Switched', `Namespace switched to ${tenant.name} (${tenant.namespace}).`);
    },
    [notify]
  );

  const selectScenario = useCallback(
    (scenarioId: DemoScenarioId, autoStart = false): EngineActionResult => {
      if (stateRef.current.appMode === 'prod') {
        return {
          state: stateRef.current,
          ok: false,
          level: 'INFO',
          message: 'Demo scenarios are disabled in Production Mode.',
        };
      }
      const res = startDemoScenario(stateRef.current, scenarioId);
      clearPopupDismissal();
      if (res.ok && autoStart) {
        const targetId = res.state.simulation.activeTicketId;
        const nextState: WorkspaceState = {
          ...res.state,
          simulation: {
            ...res.state.simulation,
            mode: 'auto',
            playbackState: 'running',
          },
        };
        setState(nextState);
        if (targetId) {
          setAutoRun({
            ticketId: targetId,
            status: 'running',
            lastMessage: 'Auto-running pipeline steps...',
            stepsExecuted: 0,
            startedAt: new Date().toISOString(),
          });
        }
        notify('INFO', 'Auto Playback Started', res.message);
        return { ...res, state: nextState };
      }
      setTaskCreatedPopup(null);
      setAutoRun(DEFAULT_AUTO_RUN);
      setState(res.state);
      notify(res.level, res.ok ? 'Scenario Ready' : 'Cannot Start Scenario', res.message);
      return res;
    },
    [clearPopupDismissal, notify]
  );

  const selectActiveTicket = useCallback((ticketId: string) => {
    setAutoRun((prev) =>
      prev.ticketId && prev.ticketId !== ticketId && prev.status === 'running'
        ? { ...prev, status: 'paused', lastMessage: 'Paused when switching active ticket.' }
        : prev
    );
    setState((prev) => {
      const ticket = prev.tickets.find((t) => t.id === ticketId);
      return {
        ...prev,
        simulation: {
          ...prev.simulation,
          activeTicketId: ticketId,
          scenarioId: ticket?.scenarioId ?? prev.simulation.scenarioId,
          playbackState: 'idle',
        },
      };
    });
  }, []);

  const setSimulationMode = useCallback((mode: 'step' | 'auto') => {
    setState((prev) => ({
      ...prev,
      simulation: {
        ...prev.simulation,
        mode,
        playbackState: mode === 'step' && prev.simulation.playbackState === 'running' ? 'paused' : prev.simulation.playbackState,
      },
    }));
  }, []);

  const setSimulationSpeed = useCallback((speedMs: number) => {
    const clamped = Math.min(8000, Math.max(800, speedMs));
    setState((prev) => ({
      ...prev,
      simulation: {
        ...prev.simulation,
        speedMs: clamped,
      },
    }));
  }, []);

  const executeProdStep = useCallback(
    async (
      ticketId: string,
      clarificationAnswers?: Record<string, string>,
      silentSuccessToast = false,
      clarificationOptions?: ClarificationSubmitOptions
    ): Promise<{ ok: boolean; ticketState?: string; errorCode?: string; message: string }> => {
      setProdActionLoading(true);
      try {
        const payload: Record<string, unknown> = {};
        if (clarificationAnswers) payload.clarificationAnswers = clarificationAnswers;
        if (clarificationOptions?.attachments?.length) {
          payload.clarificationAttachments = clarificationOptions.attachments;
        }
        if (clarificationOptions?.links?.length) {
          payload.clarificationLinks = clarificationOptions.links;
        }
        if (clarificationOptions?.additionalNotes?.trim()) {
          payload.additionalNotes = clarificationOptions.additionalNotes.trim();
        }
        if (typeof clarificationOptions?.saveAsProjectRule === 'boolean') {
          payload.saveAsProjectRule = clarificationOptions.saveAsProjectRule;
        }
        if (clarificationOptions?.selectedRepositoryId?.trim()) {
          payload.selectedRepositoryId = clarificationOptions.selectedRepositoryId.trim();
        }
        const res = await fetch(`/api/prod/tickets/${encodeURIComponent(ticketId)}/step`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const json = await res.json();
        await refreshProdStatus();
        if (!res.ok || !json?.ok) {
          const msg = json?.error?.message || 'Could not execute workflow step.';
          const errorCode = String(json?.error?.code || 'STEP_BLOCKED');
          notify('BLOCKED', 'Step Blocked', msg);
          return { ok: false, errorCode, message: msg };
        }
        const msg = String(json.data?.message || 'Workflow advanced in PostgreSQL.');
        const nextState = json.data?.ticket?.state ? String(json.data.ticket.state) : undefined;
        if (!silentSuccessToast) {
          notify('SUCCESS', 'Live Step Persisted', msg);
        }
        return { ok: true, ticketState: nextState, message: msg };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Network error calling live backend.';
        notify('ERROR', 'Execution Error', msg);
        return { ok: false, errorCode: 'NETWORK_ERROR', message: msg };
      } finally {
        setProdActionLoading(false);
      }
    },
    [notify, refreshProdStatus]
  );

  const runNextStep = useCallback(
    (ticketId?: string): EngineActionResult => {
      const current = stateRef.current;
      const targetId = ticketId ?? current.simulation.activeTicketId;
      if (current.appMode === 'prod') {
        if (!targetId) {
          notify('WARNING', 'No Task Selected', 'Select or create a production task first.');
          return { state: current, ok: false, level: 'WARNING', message: 'No active production task selected.' };
        }
        void executeProdStep(targetId);
        return { state: current, ok: true, level: 'INFO', message: 'Executing live workflow step...' };
      }

      if (!targetId) {
        const fallback = startDemoScenario(current, current.simulation.scenarioId);
        setState(fallback.state);
        return fallback;
      }
      const res = stepTicketWorkflow(current, targetId);
      setState(res.state);
      notify(res.level, res.ok ? 'Workflow Step Executed' : 'Action Blocked', res.message);
      return res;
    },
    [executeProdStep, notify]
  );

  const startAutoRun = useCallback(
    (ticketId?: string, preloadedAutoRun?: Partial<AutoRunState>) => {
      const current = stateRef.current;
      const targetId = ticketId ?? current.simulation.activeTicketId;
      if (!targetId) {
        notify('WARNING', 'No Task Selected', 'Select or create a task first to start auto-execution.');
        return;
      }

      localPauseOverrideRef.current = null;
      clearPopupDismissal();
      const isProdMode = current.appMode === 'prod';
      backendDrivenRef.current = isProdMode;

      const hasPreloadedRunning = Boolean(
        isProdMode &&
          preloadedAutoRun &&
          preloadedAutoRun.status === 'running' &&
          (!preloadedAutoRun.ticketId || preloadedAutoRun.ticketId === targetId)
      );

      setState((prev) => ({
        ...prev,
        simulation: {
          ...prev.simulation,
          activeTicketId: targetId,
          mode: 'auto',
          playbackState: 'running',
        },
      }));

      const nowIso = new Date().toISOString();
      setAutoRun({
        ticketId: targetId,
        status: 'running',
        lastMessage:
          preloadedAutoRun?.lastMessage ||
          (isProdMode
            ? 'Auto-running live pipeline steps (A1 → A5)...'
            : 'Auto-running pipeline steps (A1 → A5)...'),
        stepsExecuted: preloadedAutoRun?.stepsExecuted ?? 0,
        startedAt: preloadedAutoRun?.startedAt ?? nowIso,
        updatedAt: preloadedAutoRun?.updatedAt ?? nowIso,
        currentState: preloadedAutoRun?.currentState ?? null,
        currentAgent: preloadedAutoRun?.currentAgent ?? null,
        currentPhase: preloadedAutoRun?.currentPhase ?? null,
        stageStartedAt: preloadedAutoRun?.stageStartedAt ?? nowIso,
        estimatedStageSec: preloadedAutoRun?.estimatedStageSec ?? null,
        estimatedTotalRemainingSec: preloadedAutoRun?.estimatedTotalRemainingSec ?? null,
      });

      if (isProdMode) {
        if (hasPreloadedRunning) {
          void refreshProdStatus();
        } else {
          void fetch(`/api/prod/tickets/${encodeURIComponent(targetId)}/auto-start`, {
            method: 'POST',
          })
            .then(async (res) => {
              if (!res.ok) {
                if (res.status === 404) {
                  backendDrivenRef.current = false;
                  setAutoRun((prev) => ({
                    ...prev,
                    lastMessage: 'Running live pipeline steps (A1 → A5)...',
                  }));
                }
                return;
              }
              const json = await res.json().catch(() => null);
              if (json?.ok && json.data?.started === false) {
                const reason = String(json.data?.reason || '');
                if (reason.startsWith('waiting_human')) {
                  setAutoRun((prev) => ({
                    ...prev,
                    status: 'waiting_human',
                    estimatedStageSec: 0,
                    estimatedTotalRemainingSec: 0,
                    lastMessage: 'Waiting for human action before continuing.',
                  }));
                } else if (reason === 'skipped_in_test' || reason === 'disabled_by_env') {
                  backendDrivenRef.current = false;
                }
              }
              await refreshProdStatus();
            })
            .catch(() => {
              backendDrivenRef.current = false;
            });
        }
      }

      notify(
        'INFO',
        'Pipeline Auto-Run Started',
        'All steps will execute automatically. You can Pause or Stop anytime.'
      );
    },
    [clearPopupDismissal, notify, refreshProdStatus]
  );

  const pauseAutoRun = useCallback(() => {
    const activeTargetId = autoRunRef.current.ticketId;
    if (activeTargetId) {
      localPauseOverrideRef.current = {
        ticketId: activeTargetId,
        untilMs: Date.now() + 3000,
      };
    }
    setAutoRun((prev) =>
      prev.ticketId
        ? {
            ...prev,
            status: 'paused',
            lastMessage: 'Paused by user. Click Resume / Start to continue automatically.',
          }
        : prev
    );
    setState((prev) => ({
      ...prev,
      simulation: { ...prev.simulation, playbackState: 'paused' },
    }));
    if (stateRef.current.appMode === 'prod' && activeTargetId) {
      void fetch(`/api/prod/tickets/${encodeURIComponent(activeTargetId)}/pause`, {
        method: 'POST',
      })
        .then(() => refreshProdStatus())
        .catch(() => {});
    }
    notify('INFO', 'Pipeline Paused', 'Execution paused. Click Start / Resume or run single steps manually.');
  }, [notify, refreshProdStatus]);

  const resumeAutoRun = useCallback(
    (ticketId?: string) => {
      const targetId = ticketId ?? autoRunRef.current.ticketId ?? stateRef.current.simulation.activeTicketId;
      if (!targetId) {
        notify('WARNING', 'No Task Selected', 'Select a task to resume.');
        return;
      }
      localPauseOverrideRef.current = null;
      clearPopupDismissal();
      const isProdMode = stateRef.current.appMode === 'prod';
      backendDrivenRef.current = isProdMode;

      setState((prev) => ({
        ...prev,
        simulation: {
          ...prev.simulation,
          activeTicketId: targetId,
          mode: 'auto',
          playbackState: 'running',
        },
      }));
      setAutoRun((prev) => ({
        ticketId: targetId,
        status: 'running',
        lastMessage: 'Resumed automatic step execution...',
        stepsExecuted: prev.ticketId === targetId ? prev.stepsExecuted : 0,
        startedAt: prev.startedAt ?? new Date().toISOString(),
      }));

      if (isProdMode) {
        void fetch(`/api/prod/tickets/${encodeURIComponent(targetId)}/auto-start`, {
          method: 'POST',
        })
          .then(async (res) => {
            if (!res.ok && res.status === 404) {
              backendDrivenRef.current = false;
              return;
            }
            await refreshProdStatus();
          })
          .catch(() => {
            backendDrivenRef.current = false;
          });
      }

      notify('INFO', 'Pipeline Resumed', 'Continuing automatic step-by-step execution.');
    },
    [clearPopupDismissal, notify, refreshProdStatus]
  );

  const stopAutoRun = useCallback(() => {
    setAutoRun((prev) =>
      prev.ticketId && prev.status === 'running'
        ? { ...prev, status: 'stopped', lastMessage: 'Auto-run stopped.' }
        : DEFAULT_AUTO_RUN
    );
  }, []);

  const startAutoPlayback = useCallback(
    (ticketId?: string) => {
      startAutoRun(ticketId);
    },
    [startAutoRun]
  );

  const pausePlayback = useCallback(() => {
    pauseAutoRun();
  }, [pauseAutoRun]);

  const resumePlayback = useCallback(() => {
    resumeAutoRun();
  }, [resumeAutoRun]);

  // Autonomous Sequential Step Runner (supports BOTH Prod Mode fallback and Demo Mode)
  useEffect(() => {
    if (autoRun.status !== 'running' || !autoRun.ticketId) return;
    if (stateRef.current.appMode === 'prod' && backendDrivenRef.current) return;

    const targetTicketId = autoRun.ticketId;
    let cancelled = false;

    const delayMs =
      stateRef.current.appMode === 'prod'
        ? autoRun.stepsExecuted === 0
          ? 450
          : 950
        : autoRun.stepsExecuted === 0
        ? 550
        : Math.min(2000, Math.max(950, stateRef.current.simulation.speedMs || 1200));

    const timer = window.setTimeout(async () => {
      if (cancelled || autoRunBusyRef.current) return;
      if (autoRunRef.current.status !== 'running' || autoRunRef.current.ticketId !== targetTicketId) {
        return;
      }

      const current = stateRef.current;
      if (current.settings.securitySettings.globalKillSwitch) {
        setAutoRun((prev) => ({
          ...prev,
          status: 'paused',
          lastMessage: 'Paused: Global Kill Switch is active.',
        }));
        return;
      }

      const liveTicket = current.tickets.find((t) => t.id === targetTicketId);
      if (liveTicket) {
        if (TERMINAL_WORKFLOW_STATES.has(liveTicket.state)) {
          const isMerged = liveTicket.state === 'MERGED_TO_DEVELOP';
          setAutoRun((prev) => ({
            ...prev,
            status: isMerged ? 'completed' : 'stopped',
            lastMessage: isMerged
              ? `${liveTicket.key} completed all stages and merged to develop.`
              : `${liveTicket.key} reached terminal state ${liveTicket.state}.`,
          }));
          if (isMerged) {
            notify('SUCCESS', `${liveTicket.key} Completed`, 'All pipeline steps passed and merged to develop.');
          }
          return;
        }

        const hasPendingApprovals = current.approvals.some(
          (a) =>
            a.ticketId === targetTicketId &&
            a.status === 'Pending' &&
            (liveTicket.state === 'SPEC_APPROVAL' ||
              liveTicket.state === 'VERIFIED' ||
              liveTicket.state === 'ESCALATED')
        );

        if (HUMAN_WAIT_STATES.has(liveTicket.state) || hasPendingApprovals) {
          setAutoRun((prev) => ({
            ...prev,
            status: 'waiting_human',
            lastMessage: `Waiting for human action at ${liveTicket.state}.`,
          }));
          notify(
            'WARNING',
            `Human Action Needed (${liveTicket.key})`,
            `Pipeline paused at ${liveTicket.state}. Open Track Details or complete action inline to continue.`
          );
          return;
        }
      }

      autoRunBusyRef.current = true;
      try {
        if (current.appMode === 'prod') {
          const result = await executeProdStep(targetTicketId, undefined, true);
          if (cancelled || autoRunRef.current.status !== 'running') return;

          if (!result.ok) {
            const isHumanWait =
              result.errorCode === 'WAITING_FOR_HUMAN' ||
              result.errorCode === 'WAITING_FOR_APPROVAL';
            setAutoRun((prev) => ({
              ...prev,
              status: isHumanWait ? 'waiting_human' : 'error',
              lastMessage: result.message,
            }));
            return;
          }

          const nextSt = result.ticketState;
          if (nextSt && TERMINAL_WORKFLOW_STATES.has(nextSt)) {
            const isMerged = nextSt === 'MERGED_TO_DEVELOP';
            setAutoRun((prev) => ({
              ...prev,
              status: isMerged ? 'completed' : 'stopped',
              stepsExecuted: prev.stepsExecuted + 1,
              lastMessage: result.message,
            }));
            notify(
              isMerged ? 'SUCCESS' : 'WARNING',
              isMerged ? 'Task Completed!' : `Task ${nextSt}`,
              result.message
            );
            return;
          }

          if (nextSt && HUMAN_WAIT_STATES.has(nextSt)) {
            setAutoRun((prev) => ({
              ...prev,
              status: 'waiting_human',
              stepsExecuted: prev.stepsExecuted + 1,
              lastMessage: result.message,
            }));
            notify('WARNING', 'Human Action Required', result.message);
            return;
          }

          setAutoRun((prev) => ({
            ...prev,
            stepsExecuted: prev.stepsExecuted + 1,
            lastMessage: result.message,
          }));
        } else {
          const stepRes = stepTicketWorkflow(stateRef.current, targetTicketId);
          setState(stepRes.state);
          if (cancelled || autoRunRef.current.status !== 'running') return;

          const updatedTicket = stepRes.state.tickets.find((t) => t.id === targetTicketId);
          const nextSt = updatedTicket?.state;

          if (!stepRes.ok) {
            const isHumanWait = Boolean(nextSt && HUMAN_WAIT_STATES.has(nextSt)) ||
              stepRes.state.simulation.playbackState === 'waiting_human';
            setAutoRun((prev) => ({
              ...prev,
              status: isHumanWait ? 'waiting_human' : 'paused',
              lastMessage: stepRes.message,
            }));
            if (isHumanWait) {
              notify('WARNING', 'Human Action Required', stepRes.message);
            }
            return;
          }

          if (nextSt && TERMINAL_WORKFLOW_STATES.has(nextSt)) {
            const isMerged = nextSt === 'MERGED_TO_DEVELOP';
            setAutoRun((prev) => ({
              ...prev,
              status: isMerged ? 'completed' : 'stopped',
              stepsExecuted: prev.stepsExecuted + 1,
              lastMessage: stepRes.message,
            }));
            notify(
              isMerged ? 'SUCCESS' : 'WARNING',
              isMerged ? `${updatedTicket?.key ?? 'Task'} Merged to develop` : `Task ${nextSt}`,
              stepRes.message
            );
            return;
          }

          const hasPendingAfter = stepRes.state.approvals.some(
            (a) =>
              a.ticketId === targetTicketId &&
              a.status === 'Pending' &&
              (nextSt === 'SPEC_APPROVAL' || nextSt === 'VERIFIED' || nextSt === 'ESCALATED')
          );

          if ((nextSt && HUMAN_WAIT_STATES.has(nextSt)) || hasPendingAfter) {
            setAutoRun((prev) => ({
              ...prev,
              status: 'waiting_human',
              stepsExecuted: prev.stepsExecuted + 1,
              lastMessage: stepRes.message,
            }));
            notify('WARNING', 'Human Action Required', stepRes.message);
            return;
          }

          setAutoRun((prev) => ({
            ...prev,
            stepsExecuted: prev.stepsExecuted + 1,
            lastMessage: stepRes.message,
          }));
        }
      } finally {
        autoRunBusyRef.current = false;
      }
    }, delayMs);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [autoRun.status, autoRun.ticketId, autoRun.stepsExecuted, executeProdStep, notify]);

  const stopWorkflow = useCallback(
    (ticketId?: string, reason?: string): EngineActionResult => {
      const current = stateRef.current;
      const targetId = ticketId ?? current.simulation.activeTicketId;
      if (!targetId) {
        return { state: current, ok: false, level: 'WARNING', message: 'No active ticket selected.' };
      }

      if (autoRunRef.current.ticketId === targetId) {
        setAutoRun((prev) => ({
          ...prev,
          status: 'stopped',
          lastMessage: 'Workflow stopped by user.',
        }));
      }

      if (current.appMode === 'prod') {
        setProdActionLoading(true);
        void fetch(`/api/prod/tickets/${encodeURIComponent(targetId)}/stop`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason }),
        })
          .then(async (res) => {
            const json = await res.json();
            if (!res.ok || !json?.ok) {
              notify('BLOCKED', 'Stop Failed', json?.error?.message || 'Failed to stop workflow.');
            } else {
              notify('WARNING', 'Workflow Stopped', 'Ticket marked STOPPED in PostgreSQL.');
            }
            await refreshProdStatus();
          })
          .catch((err) => {
            notify('ERROR', 'Stop Error', err instanceof Error ? err.message : 'Network error stopping workflow.');
          })
          .finally(() => setProdActionLoading(false));

        return { state: current, ok: true, level: 'INFO', message: 'Stopping workflow in PostgreSQL...' };
      }

      const res = stopTicketWorkflow(
        current,
        targetId,
        current.currentUserName,
        current.currentUserRole,
        reason
      );
      setState(res.state);
      notify(res.level, res.ok ? 'Workflow Stopped' : 'Stop Blocked', res.message);
      return res;
    },
    [notify, refreshProdStatus]
  );

  const restartScenario = useCallback((): EngineActionResult => {
    if (stateRef.current.appMode === 'prod') {
      void refreshProdStatus();
      return { state: stateRef.current, ok: true, level: 'INFO', message: 'Refreshed live production data.' };
    }
    const scenarioId = stateRef.current.simulation.scenarioId;
    return selectScenario(scenarioId, false);
  }, [refreshProdStatus, selectScenario]);

  const resetDemoWorkspace = useCallback(() => {
    if (stateRef.current.appMode === 'prod') {
      void refreshProdStatus();
      notify('INFO', 'Live Data Refreshed', 'Synchronized latest projects, tickets, approvals, and events from PostgreSQL.');
      return;
    }
    clearWorkspaceState();
    setAutoRun(DEFAULT_AUTO_RUN);
    setTrackerTicketId(null);
    setTaskCreatedPopup(null);
    clearPopupDismissal();
    const fresh = createInitialSeedState();
    setState(fresh);
    notify('INFO', 'Demo Reset', 'Workspace restored to initial seeded demo dataset.');
  }, [clearPopupDismissal, notify, refreshProdStatus]);

  const answerClarification = useCallback(
    (
      ticketId: string,
      answers: Record<string, string>,
      options?: ClarificationSubmitOptions
    ): EngineActionResult => {
      const current = stateRef.current;
      const shouldResume =
        autoRunRef.current.ticketId === ticketId && autoRunRef.current.status === 'waiting_human';
      if (current.appMode === 'prod') {
        setClarificationModalTicketId(null);
        void executeProdStep(ticketId, answers, false, options).then((r) => {
          if (r.ok) {
            startAutoRun(ticketId);
          }
        });
        return {
          state: current,
          ok: true,
          level: 'INFO',
          message: 'Submitting clarification answers & references to PostgreSQL...',
        };
      }
      const enrichedAnswers: Record<string, string> = { ...answers };
      if (options?.additionalNotes?.trim() || options?.links?.length || options?.attachments?.length) {
        const refSummary = [
          options.additionalNotes?.trim() ? `Notes: ${options.additionalNotes.trim()}` : '',
          options.links?.length ? `Links: ${options.links.join(', ')}` : '',
          options.attachments?.length
            ? `Docs: ${options.attachments.map((a) => a.name).join(', ')}`
            : '',
        ]
          .filter(Boolean)
          .join(' | ');
        const firstKey = Object.keys(enrichedAnswers)[0];
        if (firstKey && refSummary) {
          enrichedAnswers[firstKey] = `${enrichedAnswers[firstKey]} (${refSummary})`;
        }
      }
      const res = submitClarificationAnswers(
        current,
        ticketId,
        enrichedAnswers,
        current.currentUserName,
        current.currentUserRole
      );
      setState(res.state);
      if (res.ok) {
        setClarificationModalTicketId(null);
      }
      if (res.ok && shouldResume) {
        setAutoRun((prev) => ({
          ...prev,
          status: 'running',
          stepsExecuted: prev.stepsExecuted + 1,
          lastMessage: 'Clarification received — resumed automatic execution.',
        }));
      }
      notify(res.level, res.ok ? 'Clarification Submitted' : 'Clarification Error', res.message);
      return res;
    },
    [executeProdStep, notify, startAutoRun]
  );

  const triggerClarificationTimer = useCallback(
    (ticketId: string, mode: '24h_reminder' | '72h_stalled'): EngineActionResult => {
      if (stateRef.current.appMode === 'prod') {
        return { state: stateRef.current, ok: false, level: 'INFO', message: 'Simulated timers are disabled in Production Mode.' };
      }
      const res = simulateClarificationTimeout(stateRef.current, ticketId, mode);
      setState(res.state);
      notify(res.level, mode === '24h_reminder' ? '24h Reminder Triggered' : '72h STALLED Timeout', res.message);
      return res;
    },
    [notify]
  );

  const actOnApproval = useCallback(
    (
      approvalId: string,
      decision: 'Approved' | 'Rejected' | 'Info Requested',
      reason: string,
      options?: {
        autoContinue?: boolean;
        retryState?: WorkflowState;
        aiConfig?: EscalationAiOverride;
      }
    ): EngineActionResult => {
      const current = stateRef.current;
      const targetApproval = current.approvals.find((a) => a.id === approvalId);
      const shouldResume =
        decision === 'Approved' &&
        targetApproval &&
        (Boolean(options?.autoContinue) ||
          (autoRunRef.current.ticketId === targetApproval.ticketId &&
            autoRunRef.current.status === 'waiting_human'));

      if (current.appMode === 'prod') {
        if (decision === 'Rejected' && !reason.trim()) {
          notify('BLOCKED', 'Reason Required', 'Provide a reason when rejecting an approval request.');
          return { state: current, ok: false, level: 'BLOCKED', message: 'Reason is required when rejecting.' };
        }
        setProdActionLoading(true);
        void fetch(`/api/approvals/${encodeURIComponent(approvalId)}/decide`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            decision,
            reason: reason.trim() || `${decision} via Production UI`,
            ...(options?.retryState ? { retryState: options.retryState } : {}),
            ...(options?.aiConfig ? { aiConfig: options.aiConfig } : {}),
          }),
        })
          .then(async (res) => {
            const json = await res.json();
            if (!res.ok || !json?.ok) {
              notify('BLOCKED', 'Approval Failed', json?.error?.message || 'Could not record approval decision.');
            } else {
              notify(
                'SUCCESS',
                `Approval ${decision}`,
                json?.data?.projectUpdated
                  ? 'Updated AI model/API config and persisted decision to PostgreSQL.'
                  : 'Decision persisted to PostgreSQL.'
              );
            }
            const refreshed = await refreshProdStatus();
            if (res.ok && json?.ok && shouldResume && targetApproval) {
              const updatedTicket = refreshed?.tickets.find((t) => t.id === targetApproval.ticketId);
              const isTerminal = updatedTicket && TERMINAL_WORKFLOW_STATES.has(updatedTicket.state);
              const remainingPending = stateRef.current.approvals.some(
                (a) =>
                  a.ticketId === targetApproval.ticketId &&
                  a.id !== approvalId &&
                  a.status === 'Pending'
              );
              if (!remainingPending && !isTerminal) {
                backendDrivenRef.current = true;
                setState((prev) => ({
                  ...prev,
                  simulation: {
                    ...prev.simulation,
                    activeTicketId: targetApproval.ticketId,
                    mode: 'auto',
                    playbackState: 'running',
                  },
                }));
                setAutoRun((prev) => ({
                  ticketId: targetApproval.ticketId,
                  status: 'running',
                  stepsExecuted:
                    prev.ticketId === targetApproval.ticketId ? prev.stepsExecuted + 1 : 0,
                  startedAt: prev.startedAt ?? new Date().toISOString(),
                  lastMessage: 'Approval granted — continuing automatic code & delivery pipeline...',
                }));
                void fetch(
                  `/api/prod/tickets/${encodeURIComponent(targetApproval.ticketId)}/auto-start`,
                  { method: 'POST' }
                )
                  .then(() => refreshProdStatus())
                  .catch(() => {});
              }
            }
          })
          .catch((err) => {
            notify('ERROR', 'Approval Error', err instanceof Error ? err.message : 'Network error recording approval.');
          })
          .finally(() => setProdActionLoading(false));

        return { state: current, ok: true, level: 'INFO', message: 'Recording decision in PostgreSQL...' };
      }

      const res = decideApproval(
        current,
        approvalId,
        decision,
        reason,
        current.currentUserName,
        current.currentUserRole
      );
      setState(res.state);
      if (res.ok && shouldResume && targetApproval) {
        const updatedTicket = res.state.tickets.find((t) => t.id === targetApproval.ticketId);
        const isTerminal = updatedTicket && TERMINAL_WORKFLOW_STATES.has(updatedTicket.state);
        const remainingPending = res.state.approvals.some(
          (a) => a.ticketId === targetApproval.ticketId && a.status === 'Pending'
        );
        if (!remainingPending && !isTerminal) {
          setState((prev) => ({
            ...prev,
            simulation: {
              ...prev.simulation,
              activeTicketId: targetApproval.ticketId,
              mode: 'auto',
              playbackState: 'running',
            },
          }));
          setAutoRun((prev) => ({
            ticketId: targetApproval.ticketId,
            status: 'running',
            stepsExecuted:
              prev.ticketId === targetApproval.ticketId ? prev.stepsExecuted + 1 : 0,
            startedAt: prev.startedAt ?? new Date().toISOString(),
            lastMessage: 'Approval granted — continuing automatic code & delivery pipeline...',
          }));
        }
      }
      notify(res.level, res.ok ? `Approval ${decision}` : 'Authorization / Validation Blocked', res.message);
      return res;
    },
    [notify, refreshProdStatus]
  );

  const retryEscalatedTicket = useCallback(
    async (
      ticketId: string,
      params?: {
        reason?: string;
        retryState?: WorkflowState;
        aiConfig?: EscalationAiOverride;
      }
    ): Promise<{ ok: boolean; message: string }> => {
      const current = stateRef.current;
      if (current.appMode !== 'prod') {
        const pending = current.approvals.find(
          (a) => a.ticketId === ticketId && a.status === 'Pending'
        );
        if (pending) {
          const r = actOnApproval(
            pending.id,
            'Approved',
            params?.reason || 'Retried escalated task',
            { autoContinue: true, retryState: params?.retryState }
          );
          if (r.ok) {
            clearPopupDismissal();
          }
          return { ok: r.ok, message: r.message };
        }
        return { ok: false, message: 'No pending escalation found in demo state.' };
      }

      setProdActionLoading(true);
      try {
        const res = await fetch(`/api/prod/tickets/${encodeURIComponent(ticketId)}/retry`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(params?.reason ? { reason: params.reason } : {}),
            ...(params?.retryState ? { retryState: params.retryState } : {}),
            ...(params?.aiConfig ? { aiConfig: params.aiConfig } : {}),
            autoStart: true,
          }),
        });
        const json = await res.json();
        if (!res.ok || !json?.ok) {
          const msg = json?.error?.message || 'Failed to retry escalated ticket.';
          notify('BLOCKED', 'Retry Failed', msg);
          return { ok: false, message: msg };
        }
        backendDrivenRef.current = true;
        clearPopupDismissal();
        const backendAuto = json.data?.autoRun as Partial<AutoRunState> | undefined;
        setState((prev) => ({
          ...prev,
          simulation: {
            ...prev.simulation,
            activeTicketId: ticketId,
            mode: 'auto',
            playbackState: 'running',
          },
        }));
        setAutoRun((prev) => ({
          ticketId,
          status: 'running',
          lastMessage:
            backendAuto?.lastMessage || `Resumed ticket at ${json.data?.resumedState || 'pipeline'}...`,
          stepsExecuted: backendAuto?.stepsExecuted ?? prev.stepsExecuted,
          startedAt: backendAuto?.startedAt ?? prev.startedAt ?? new Date().toISOString(),
          updatedAt: backendAuto?.updatedAt ?? new Date().toISOString(),
          currentState: backendAuto?.currentState ?? json.data?.resumedState ?? null,
          currentAgent: backendAuto?.currentAgent ?? null,
          currentPhase: backendAuto?.currentPhase ?? null,
          stageStartedAt: backendAuto?.stageStartedAt ?? new Date().toISOString(),
          estimatedStageSec: backendAuto?.estimatedStageSec ?? null,
          estimatedTotalRemainingSec: backendAuto?.estimatedTotalRemainingSec ?? null,
        }));
        await refreshProdStatus();
        const msg = json.data?.projectUpdated
          ? `Saved new AI config & resumed at ${json.data?.resumedState}.`
          : `Resumed ticket at ${json.data?.resumedState}.`;
        notify('SUCCESS', 'Pipeline Resumed', msg);
        return { ok: true, message: msg };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Network error retrying ticket.';
        notify('ERROR', 'Retry Error', msg);
        return { ok: false, message: msg };
      } finally {
        setProdActionLoading(false);
      }
    },
    [actOnApproval, clearPopupDismissal, notify, refreshProdStatus]
  );

  const reassignApproval = useCallback(
    (approvalId: string, newApprover: string) => {
      setState((prev) => ({
        ...prev,
        approvals: prev.approvals.map((a) =>
          a.id === approvalId ? { ...a, assignedApprover: newApprover } : a
        ),
      }));
      notify('INFO', 'Approver Reassigned', `Approval request reassigned to ${newApprover}.`);
    },
    [notify]
  );

  const createTask = useCallback(
    (input: CreateTaskInput): EngineActionResult => {
      const current = stateRef.current;
      const res = createTicketFromWizard(
        current,
        input,
        current.currentUserName,
        current.currentUserRole
      );
      setState(res.state);
      notify(res.level, res.ok ? 'Task Created' : 'Validation Failed', res.message);
      return res;
    },
    [notify]
  );

  const deleteProdTicket = useCallback(
    async (ticketId: string): Promise<{ ok: boolean; message: string }> => {
      setProdActionLoading(true);
      try {
        const res = await fetch(`/api/prod/tickets/${encodeURIComponent(ticketId)}`, {
          method: 'DELETE',
        });
        const json = await res.json();
        if (!res.ok || !json?.ok) {
          const msg = json?.error?.message || 'Failed to delete ticket.';
          notify('ERROR', 'Delete Failed', msg);
          return { ok: false, message: msg };
        }
        await refreshProdStatus();
        notify('INFO', 'Ticket Deleted', 'Removed ticket permanently from PostgreSQL.');
        return { ok: true, message: 'Ticket deleted.' };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Network error deleting ticket.';
        notify('ERROR', 'Delete Failed', msg);
        return { ok: false, message: msg };
      } finally {
        setProdActionLoading(false);
      }
    },
    [notify, refreshProdStatus]
  );

  const syncJiraTickets = useCallback(
    async (projectKey?: string, options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      setJiraAutoSyncing(true);
      if (!silent) setProdActionLoading(true);
      try {
        const res = await fetch('/api/prod/tickets/sync-jira', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(projectKey ? { projectKey } : {}),
        });
        const json = await res.json();
        if (!res.ok || !json?.ok) {
          const msg = json?.error?.message || 'Jira sync failed.';
          if (!silent) notify('WARNING', 'Jira Sync Notice', msg);
          return { ok: false, message: msg };
        }
        await refreshProdStatus();
        const importedCount = Number(json.data?.importedCount ?? 0);
        const scanned = Number(json.data?.scanned ?? 0);
        const importedKeys = Array.isArray(json.data?.importedKeys)
          ? (json.data.importedKeys as string[])
          : [];
        const importedTicketIds = Array.isArray(json.data?.importedTicketIds)
          ? (json.data.importedTicketIds as string[])
          : [];
        const msg =
          importedCount > 0
            ? `Auto-synced & started ${importedCount} new issue(s) from Jira Cloud (${importedKeys.join(', ')}).`
            : `Scanned ${scanned} Jira issue(s) — all already up to date in PostgreSQL.`;
        if (!silent || importedCount > 0) {
          notify('SUCCESS', importedCount > 0 ? 'Jira Auto-Synced & Started' : 'Jira Sync Complete', msg);
        }
        return { ok: true, message: msg, importedCount, scanned, importedKeys, importedTicketIds };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Network error syncing Jira.';
        if (!silent) notify('ERROR', 'Jira Sync Failed', msg);
        return { ok: false, message: msg };
      } finally {
        setJiraAutoSyncing(false);
        if (!silent) setProdActionLoading(false);
      }
    },
    [notify, refreshProdStatus]
  );

  // Automatic Jira Sync on Prod load + periodic background sync so Jira issues appear & auto-start without manual clicks
  useEffect(() => {
    if (!hydrated || state.appMode !== 'prod' || !prodLive.jira.connected) return;

    if (!jiraAutoSyncedOnBootRef.current) {
      jiraAutoSyncedOnBootRef.current = true;
      void syncJiraTickets(undefined, { silent: true });
    }

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !autoRunBusyRef.current) {
        void syncJiraTickets(undefined, { silent: true });
      }
    }, 20_000);

    return () => window.clearInterval(timer);
  }, [hydrated, state.appMode, prodLive.jira.connected, syncJiraTickets]);

  // One-click Start Auto Pipeline: auto-syncs Jira first (in Prod), selects newest/pending ticket, and auto-runs A1 -> A5!
  const startAutoPipeline = useCallback(
    async (explicitTicketId?: string) => {
      const current = stateRef.current;

      // If user clicked Start Auto on a specific ticket, launch immediately
      if (explicitTicketId) {
        startAutoRun(explicitTicketId);
        return;
      }

      setAutoLaunching(true);
      try {
        if (current.appMode === 'prod') {
          let newlyImportedId: string | undefined;

          // Step 1: Automatically sync Jira issues first (no manual Create Task / Sync click required)
          if (prodLiveRef.current.jira.connected) {
            const syncRes = await syncJiraTickets(undefined, { silent: true });
            if (syncRes.ok && syncRes.importedTicketIds && syncRes.importedTicketIds.length > 0) {
              newlyImportedId = syncRes.importedTicketIds[0];
            }
          }

          // Step 2: Refresh latest live tickets from backend
          const fresh = await refreshProdStatus();
          const prodTickets =
            fresh?.tickets ??
            stateRef.current.tickets.filter((t) => (t.environment ?? 'demo') === 'prod');

          // Step 3: Pick newly synced Jira ticket -> or active non-terminal -> or newest NEW/active eligible ticket
          const activeId = stateRef.current.simulation.activeTicketId;
          const candidate =
            (newlyImportedId ? prodTickets.find((t) => t.id === newlyImportedId) : undefined) ||
            prodTickets.find((t) => t.id === activeId && t.aiEligible && !TERMINAL_WORKFLOW_STATES.has(t.state)) ||
            prodTickets.find((t) => t.aiEligible && t.state === 'NEW') ||
            prodTickets.find((t) => t.aiEligible && !TERMINAL_WORKFLOW_STATES.has(t.state));

          if (!candidate) {
            notify(
              'INFO',
              'All Tickets Up to Date',
              prodLiveRef.current.jira.connected
                ? 'Synced Jira — no new pending tickets found. Add an issue in Jira or create a task to run the pipeline.'
                : 'No pending production tickets found. Connect Jira for auto-sync or create a task.'
            );
            return;
          }

          startAutoRun(candidate.id);
          return;
        }

        // Demo Mode: pick active non-terminal ticket, or next pending ticket, or launch happy_path automatically
        const demoTickets = current.tickets.filter(
          (t) => (t.environment ?? 'demo') === 'demo' && t.tenantId === current.activeTenantId
        );
        const activeId = current.simulation.activeTicketId;
        const candidate =
          demoTickets.find((t) => t.id === activeId && t.aiEligible && !TERMINAL_WORKFLOW_STATES.has(t.state)) ||
          demoTickets.find((t) => t.aiEligible && t.state === 'NEW') ||
          demoTickets.find((t) => t.aiEligible && !TERMINAL_WORKFLOW_STATES.has(t.state));

        if (candidate) {
          startAutoRun(candidate.id);
        } else {
          selectScenario('happy_path', true);
        }
      } finally {
        setAutoLaunching(false);
      }
    },
    [notify, refreshProdStatus, selectScenario, startAutoRun, syncJiraTickets]
  );

  const createDemoProject = useCallback(
    (project: Omit<Project, 'id' | 'tenantId'>) => {
      const targetEnv: AppMode = project.environment ?? stateRef.current.appMode;
      const newProject: Project = {
        ...project,
        id: `proj-${Date.now().toString(36)}`,
        tenantId: stateRef.current.activeTenantId,
        environment: targetEnv,
      };
      setState((prev) => ({
        ...prev,
        projects: [newProject, ...prev.projects],
      }));
      notify('SUCCESS', 'Project Created', `Added "${newProject.name}" with isolated CLAUDE.md context.`);
      return { ok: true, message: `Project ${newProject.name} created.` };
    },
    [notify]
  );

  const deleteProject = useCallback(
    async (projectId: string): Promise<{ ok: boolean; message: string }> => {
      const target = stateRef.current.projects.find((p) => p.id === projectId);
      const label = target ? `${target.name} (${target.key})` : projectId;

      if (stateRef.current.appMode === 'prod') {
        setProdActionLoading(true);
        try {
          const res = await fetch(`/api/prod/projects/${encodeURIComponent(projectId)}`, {
            method: 'DELETE',
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok || !json?.ok) {
            const msg = json?.error?.message || `Failed to delete project "${label}".`;
            notify('ERROR', 'Delete Project Failed', msg);
            return { ok: false, message: msg };
          }
          setState((prev) => {
            const removedTicketIds = new Set(
              prev.tickets.filter((t) => t.projectId === projectId).map((t) => t.id)
            );
            return {
              ...prev,
              projects: prev.projects.filter((p) => p.id !== projectId),
              tickets: prev.tickets.filter((t) => !removedTicketIds.has(t.id)),
              approvals: prev.approvals.filter((a) => !removedTicketIds.has(a.ticketId)),
            };
          });
          await refreshProdStatus();
          const msg = `Deleted project "${label}" and its synced tickets. You can now add another GitHub project.`;
          notify('SUCCESS', 'Project Deleted', msg);
          return { ok: true, message: msg };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Network error deleting project.';
          notify('ERROR', 'Delete Project Failed', msg);
          return { ok: false, message: msg };
        } finally {
          setProdActionLoading(false);
        }
      }

      setState((prev) => {
        const remainingProjects = prev.projects.filter((p) => p.id !== projectId);
        const removedTicketIds = new Set(
          prev.tickets.filter((t) => t.projectId === projectId).map((t) => t.id)
        );
        const remainingTickets = prev.tickets.filter((t) => !removedTicketIds.has(t.id));
        const remainingApprovals = prev.approvals.filter((a) => !removedTicketIds.has(a.ticketId));
        const activeDeleted =
          prev.simulation.activeTicketId && removedTicketIds.has(prev.simulation.activeTicketId);
        const nextActive = activeDeleted
          ? remainingTickets.find(
              (t) => t.tenantId === prev.activeTenantId && (t.environment ?? 'demo') === prev.appMode
            )?.id ?? null
          : prev.simulation.activeTicketId;
        return {
          ...prev,
          projects: remainingProjects,
          tickets: remainingTickets,
          approvals: remainingApprovals,
          simulation: {
            ...prev.simulation,
            activeTicketId: nextActive,
          },
        };
      });
      const msg = `Deleted project "${label}".`;
      notify('SUCCESS', 'Project Deleted', msg);
      return { ok: true, message: msg };
    },
    [notify, refreshProdStatus]
  );

  const addProjectRepository = useCallback(
    async (
      projectId: string,
      repo: RepositoryInput
    ): Promise<{ ok: boolean; message: string; repository?: Repository }> => {
      const current = stateRef.current;
      const perm = assertAuthorized(current.currentUserRole, 'settings:edit', 'add project repository');
      if (!perm.allowed) {
        notify('BLOCKED', 'Permission Denied', perm.reason);
        return { ok: false, message: perm.reason };
      }

      const fullName = (repo.fullName || '').trim();
      const workingBranch = (repo.workingBranch || 'develop').trim();
      const protectedBranch = (repo.protectedBranch || 'master').trim() || 'master';
      if (!fullName) {
        return { ok: false, message: 'Repository slug/URL is required.' };
      }
      if (
        ['master', 'main'].includes(workingBranch.toLowerCase()) ||
        workingBranch.toLowerCase() === protectedBranch.toLowerCase()
      ) {
        const msg = `Working branch ("${workingBranch}") cannot be master/main or equal to protected branch ("${protectedBranch}").`;
        notify('BLOCKED', 'Invalid Branch Policy', msg);
        return { ok: false, message: msg };
      }

      if (current.appMode === 'prod') {
        setProdActionLoading(true);
        try {
          const res = await fetch(
            `/api/prod/projects/${encodeURIComponent(projectId)}/repositories`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(repo),
            }
          );
          const json = await res.json().catch(() => ({}));
          if (!res.ok || !json?.ok) {
            const msg = json?.error?.message || 'Failed to add repository.';
            notify('ERROR', 'Add Repository Failed', msg);
            return { ok: false, message: msg };
          }
          await refreshProdStatus();
          const created = json.data?.repository as Repository | undefined;
          const msg = `Added repository "${created?.fullName || fullName}".`;
          notify('SUCCESS', 'Repository Added', msg);
          return { ok: true, message: msg, repository: created };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Network error adding repository.';
          notify('ERROR', 'Add Repository Failed', msg);
          return { ok: false, message: msg };
        } finally {
          setProdActionLoading(false);
        }
      }

      const targetProj = current.projects.find((p) => p.id === projectId);
      if (!targetProj) return { ok: false, message: 'Project not found.' };
      if (
        targetProj.repositories.some(
          (r) => r.fullName.toLowerCase() === fullName.toLowerCase()
        )
      ) {
        return { ok: false, message: `Repository "${fullName}" already exists on this project.` };
      }
      const shortName = repo.name?.trim() || fullName.split('/').pop() || fullName;
      const newRepo: Repository = {
        id: `repo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name: shortName,
        fullName,
        role: repo.role || 'other',
        label: repo.label?.trim() || '',
        gitProvider: repo.gitProvider || 'github',
        gitlabBaseUrl: repo.gitlabBaseUrl?.trim() || '',
        hasTokenOverride: Boolean(repo.gitToken?.trim()),
        routingTags: repo.routingTags || [],
        techStack: repo.techStack || [],
        testCommand: repo.testCommand?.trim() || '',
        description: repo.description?.trim() || '',
        isDefault: Boolean(repo.isDefault || targetProj.repositories.length === 0),
        isActive: true,
        defaultBranch: workingBranch,
        protectedBranches: Array.from(new Set([protectedBranch, 'master', 'main', workingBranch])),
        connectionState: 'Connected (demo)',
        lastSyncedAt: new Date().toISOString(),
        activeModuleLocks: [],
      };
      setState((prev) => ({
        ...prev,
        projects: prev.projects.map((p) =>
          p.id !== projectId
            ? p
            : {
                ...p,
                repositories: [
                  ...p.repositories.map((r) => (newRepo.isDefault ? { ...r, isDefault: false } : r)),
                  newRepo,
                ],
              }
        ),
      }));
      const msg = `Added repository "${newRepo.fullName}".`;
      notify('SUCCESS', 'Repository Added', msg);
      return { ok: true, message: msg, repository: newRepo };
    },
    [notify, refreshProdStatus]
  );

  const updateProjectRepository = useCallback(
    async (
      projectId: string,
      repoId: string,
      updates: Partial<RepositoryInput>
    ): Promise<{ ok: boolean; message: string; repository?: Repository }> => {
      const current = stateRef.current;
      const perm = assertAuthorized(current.currentUserRole, 'settings:edit', 'update project repository');
      if (!perm.allowed) {
        notify('BLOCKED', 'Permission Denied', perm.reason);
        return { ok: false, message: perm.reason };
      }

      if (current.appMode === 'prod') {
        setProdActionLoading(true);
        try {
          const res = await fetch(
            `/api/prod/projects/${encodeURIComponent(projectId)}/repositories/${encodeURIComponent(repoId)}`,
            {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(updates),
            }
          );
          const json = await res.json().catch(() => ({}));
          if (!res.ok || !json?.ok) {
            const msg = json?.error?.message || 'Failed to update repository.';
            notify('ERROR', 'Update Repository Failed', msg);
            return { ok: false, message: msg };
          }
          await refreshProdStatus();
          const updated = json.data?.repository as Repository | undefined;
          const msg = `Updated repository "${updated?.fullName || repoId}".`;
          notify('SUCCESS', 'Repository Updated', msg);
          return { ok: true, message: msg, repository: updated };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Network error updating repository.';
          notify('ERROR', 'Update Repository Failed', msg);
          return { ok: false, message: msg };
        } finally {
          setProdActionLoading(false);
        }
      }

      setState((prev) => ({
        ...prev,
        projects: prev.projects.map((p) => {
          if (p.id !== projectId) return p;
          return {
            ...p,
            repositories: p.repositories.map((r) => {
              if (r.id !== repoId) {
                return updates.isDefault ? { ...r, isDefault: false } : r;
              }
              const nextWorking = updates.workingBranch?.trim() || r.defaultBranch;
              const nextProt = updates.protectedBranch?.trim() || 'master';
              const nextFull = updates.fullName?.trim() || r.fullName;
              return {
                ...r,
                name: updates.name?.trim() || nextFull.split('/').pop() || r.name,
                fullName: nextFull,
                role: updates.role ?? r.role,
                label: updates.label ?? r.label,
                gitProvider: updates.gitProvider ?? r.gitProvider,
                gitlabBaseUrl: updates.gitlabBaseUrl ?? r.gitlabBaseUrl,
                routingTags: updates.routingTags ?? r.routingTags,
                techStack: updates.techStack ?? r.techStack,
                testCommand: updates.testCommand ?? r.testCommand,
                description: updates.description ?? r.description,
                isDefault: updates.isDefault ?? r.isDefault,
                isActive: updates.isActive ?? r.isActive,
                defaultBranch: nextWorking,
                protectedBranches: Array.from(
                  new Set([nextProt, 'master', 'main', nextWorking])
                ),
              };
            }),
          };
        }),
      }));
      const msg = 'Repository updated.';
      notify('SUCCESS', 'Repository Updated', msg);
      return { ok: true, message: msg };
    },
    [notify, refreshProdStatus]
  );

  const removeProjectRepository = useCallback(
    async (
      projectId: string,
      repoId: string,
      options?: { archiveOnly?: boolean }
    ): Promise<{ ok: boolean; message: string; action?: 'deleted' | 'archived' }> => {
      const current = stateRef.current;
      const perm = assertAuthorized(current.currentUserRole, 'settings:edit', 'remove project repository');
      if (!perm.allowed) {
        notify('BLOCKED', 'Permission Denied', perm.reason);
        return { ok: false, message: perm.reason };
      }

      if (current.appMode === 'prod') {
        setProdActionLoading(true);
        try {
          const qs = options?.archiveOnly ? '?archive=true' : '';
          const res = await fetch(
            `/api/prod/projects/${encodeURIComponent(projectId)}/repositories/${encodeURIComponent(repoId)}${qs}`,
            { method: 'DELETE' }
          );
          const json = await res.json().catch(() => ({}));
          if (!res.ok || !json?.ok) {
            const msg = json?.error?.message || 'Could not remove repository.';
            notify('BLOCKED', 'Repository Action Blocked', msg);
            return { ok: false, message: msg };
          }
          await refreshProdStatus();
          const action = (json.data?.action as 'deleted' | 'archived' | undefined) ?? 'deleted';
          const msg = action === 'archived' ? 'Repository archived.' : 'Repository removed.';
          notify('SUCCESS', action === 'archived' ? 'Repository Archived' : 'Repository Removed', msg);
          return { ok: true, message: msg, action };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Network error removing repository.';
          notify('ERROR', 'Remove Repository Failed', msg);
          return { ok: false, message: msg };
        } finally {
          setProdActionLoading(false);
        }
      }

      setState((prev) => ({
        ...prev,
        projects: prev.projects.map((p) => {
          if (p.id !== projectId) return p;
          if (options?.archiveOnly) {
            return {
              ...p,
              repositories: p.repositories.map((r) =>
                r.id === repoId ? { ...r, isActive: false, isDefault: false } : r
              ),
            };
          }
          return {
            ...p,
            repositories: p.repositories.filter((r) => r.id !== repoId),
          };
        }),
      }));
      const action = options?.archiveOnly ? 'archived' : 'deleted';
      const msg = action === 'archived' ? 'Repository archived.' : 'Repository removed.';
      notify('SUCCESS', action === 'archived' ? 'Repository Archived' : 'Repository Removed', msg);
      return { ok: true, message: msg, action };
    },
    [notify, refreshProdStatus]
  );

  const updateProjectBranches = useCallback(
    async (
      projectId: string,
      branches: { workingBranch: string; protectedBranch: string }
    ): Promise<{ ok: boolean; message: string }> => {
      const workingBranch = branches.workingBranch.trim();
      const protectedBranch = branches.protectedBranch.trim() || 'master';

      if (!workingBranch || !protectedBranch) {
        return { ok: false, message: 'Both working target branch and protected master branch are required.' };
      }
      if (
        ['master', 'main'].includes(workingBranch.toLowerCase()) ||
        workingBranch.toLowerCase() === protectedBranch.toLowerCase()
      ) {
        const msg = `Working branch ("${workingBranch}") cannot be master/main or equal to protected branch ("${protectedBranch}").`;
        notify('BLOCKED', 'Invalid Branch Selection', msg);
        return { ok: false, message: msg };
      }

      if (stateRef.current.appMode === 'prod') {
        setProdActionLoading(true);
        try {
          const res = await fetch(`/api/prod/projects/${encodeURIComponent(projectId)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              integrationConfig: {
                workingBranch,
                protectedBranch,
              },
            }),
          });
          const json = await res.json();
          if (!res.ok || !json?.ok) {
            const msg = json?.error?.message || 'Failed to update project branches.';
            notify('ERROR', 'Branch Update Failed', msg);
            return { ok: false, message: msg };
          }
          await refreshProdStatus();
          const msg = `Saved branch policy: NEW ai/* branch → PR to "${workingBranch}" (Master "${protectedBranch}" protected).`;
          notify('SUCCESS', 'Branch Policy Updated', msg);
          return { ok: true, message: msg };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Network error saving branches.';
          notify('ERROR', 'Branch Update Failed', msg);
          return { ok: false, message: msg };
        } finally {
          setProdActionLoading(false);
        }
      }

      // Demo Mode update
      const protectedList = Array.from(
        new Set([protectedBranch, 'master', 'main', workingBranch])
      );
      setState((prev) => ({
        ...prev,
        projects: prev.projects.map((p) =>
          p.id === projectId
            ? {
                ...p,
                integrationConfig: {
                  ...p.integrationConfig,
                  githubRepo: p.integrationConfig?.githubRepo || p.repositories[0]?.fullName || '',
                  githubWebhookSecret: p.integrationConfig?.githubWebhookSecret || '',
                  jiraSiteUrl: p.integrationConfig?.jiraSiteUrl || '',
                  jiraProjectKey: p.integrationConfig?.jiraProjectKey || p.key,
                  jiraWebhookSecret: p.integrationConfig?.jiraWebhookSecret || '',
                  aiProvider: p.integrationConfig?.aiProvider || 'inherit',
                  workingBranch,
                  protectedBranch,
                },
                repositories: p.repositories.map((r) => ({
                  ...r,
                  defaultBranch: workingBranch,
                  protectedBranches: protectedList,
                })),
              }
            : p
        ),
      }));
      const msg = `Saved branch policy: NEW ai/* branch → PR to "${workingBranch}" (Master "${protectedBranch}" protected).`;
      notify('SUCCESS', 'Branch Policy Updated', msg);
      return { ok: true, message: msg };
    },
    [notify, refreshProdStatus]
  );

  const switchProjectAiKey = useCallback(
    async (
      projectId: string,
      options: {
        activeAiKeyId?: string;
        aiProvider?: 'inherit' | 'none' | 'gemini' | 'groq' | 'anthropic';
        aiAutoFallback?: boolean;
      }
    ): Promise<{ ok: boolean; message: string }> => {
      if (stateRef.current.appMode === 'prod') {
        setProdActionLoading(true);
        try {
          const payload: Record<string, unknown> = {};
          if (options.activeAiKeyId !== undefined) payload.activeAiKeyId = options.activeAiKeyId;
          if (options.aiProvider !== undefined) payload.aiProvider = options.aiProvider;
          if (options.aiAutoFallback !== undefined) payload.aiAutoFallback = options.aiAutoFallback;

          const res = await fetch(`/api/prod/projects/${encodeURIComponent(projectId)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ integrationConfig: payload }),
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok || !json?.ok) {
            const msg = json?.error?.message || 'Failed to switch project LLM API key.';
            notify('ERROR', 'LLM Switch Failed', msg);
            return { ok: false, message: msg };
          }
          await refreshProdStatus();
          const updatedCfg = json.data?.project?.integrationConfig;
          const activeEntry = updatedCfg?.aiApiKeys?.find(
            (k: { id: string }) => k.id === updatedCfg?.activeAiKeyId
          );
          const msg =
            options.aiAutoFallback !== undefined && options.activeAiKeyId === undefined && options.aiProvider === undefined
              ? `Auto-fallback ${options.aiAutoFallback ? 'enabled' : 'disabled'} for project LLM keys.`
              : activeEntry
              ? `Switched active LLM to "${activeEntry.label}" (${String(activeEntry.provider).toUpperCase()}${activeEntry.model ? ` · ${activeEntry.model}` : ''}).`
              : updatedCfg?.aiProvider === 'none'
              ? 'Switched project to Deterministic Local ($0.00) mode.'
              : 'Switched project to Global Environment LLM key.';
          notify('SUCCESS', 'Active LLM Updated', msg);
          return { ok: true, message: msg };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Network error switching LLM key.';
          notify('ERROR', 'LLM Switch Error', msg);
          return { ok: false, message: msg };
        } finally {
          setProdActionLoading(false);
        }
      }

      // Demo Mode update
      let chosenMsg = 'Updated active LLM profile.';
      setState((prev) => ({
        ...prev,
        projects: prev.projects.map((p) => {
          if (p.id !== projectId) return p;
          const cfg = p.integrationConfig;
          const keys = cfg?.aiApiKeys ?? [];
          const nextFallback =
            options.aiAutoFallback !== undefined
              ? options.aiAutoFallback
              : Boolean(cfg?.aiAutoFallback);

          if (options.activeAiKeyId) {
            const found = keys.find((k) => k.id === options.activeAiKeyId);
            if (found) {
              chosenMsg = `Switched active LLM to "${found.label}" (${found.provider.toUpperCase()}${found.model ? ` · ${found.model}` : ''}).`;
              return {
                ...p,
                integrationConfig: {
                  githubRepo: cfg?.githubRepo || p.repositories[0]?.fullName || '',
                  jiraSiteUrl: cfg?.jiraSiteUrl || '',
                  jiraProjectKey: cfg?.jiraProjectKey || p.key,
                  ...cfg,
                  aiProvider: found.provider,
                  aiModel: found.model || '',
                  activeAiKeyId: found.id,
                  aiAutoFallback: nextFallback,
                },
              };
            }
          }

          const nextProvider =
            options.aiProvider ?? (options.activeAiKeyId === '' ? 'inherit' : cfg?.aiProvider || 'inherit');
          chosenMsg =
            options.aiAutoFallback !== undefined && options.activeAiKeyId === undefined && options.aiProvider === undefined
              ? `Auto-fallback ${nextFallback ? 'enabled' : 'disabled'} for project LLM keys.`
              : nextProvider === 'none'
              ? 'Switched project to Deterministic Local ($0.00) mode.'
              : 'Switched project to Global Environment LLM.';

          return {
            ...p,
            integrationConfig: {
              githubRepo: cfg?.githubRepo || p.repositories[0]?.fullName || '',
              jiraSiteUrl: cfg?.jiraSiteUrl || '',
              jiraProjectKey: cfg?.jiraProjectKey || p.key,
              ...cfg,
              aiProvider: nextProvider,
              activeAiKeyId: options.activeAiKeyId === '' ? undefined : cfg?.activeAiKeyId,
              aiAutoFallback: nextFallback,
            },
          };
        }),
      }));
      notify('SUCCESS', 'Active LLM Updated', chosenMsg);
      return { ok: true, message: chosenMsg };
    },
    [notify, refreshProdStatus]
  );

  const toggleIntegration = useCallback(
    (integrationId: string, nextState: IntegrationConnectionState) => {
      setState((prev) => ({
        ...prev,
        integrations: prev.integrations.map((item) =>
          item.id === integrationId
            ? {
                ...item,
                connectionState: nextState,
                configValid: nextState === 'Connected (demo)' || nextState === 'Connected',
                webhookHealth:
                  item.webhookHealth === 'Not applicable'
                    ? 'Not applicable'
                    : nextState === 'Connected (demo)' || nextState === 'Connected'
                    ? 'Healthy (simulated)'
                    : 'Disconnected',
                lastSyncAt:
                  nextState === 'Connected (demo)' || nextState === 'Connected'
                    ? new Date().toISOString()
                    : item.lastSyncAt,
                errorMessage:
                  nextState === 'Connection error'
                    ? 'Simulated webhook handshake failed (HTTP 503).'
                    : undefined,
              }
            : item
        ),
      }));
      notify('INFO', 'Integration Updated (Demo)', `Connection state changed to ${nextState}.`);
      return { ok: true, message: `Updated to ${nextState}` };
    },
    [notify]
  );

  const updateSettings = useCallback(
    (updater: (prev: WorkspaceSettings) => WorkspaceSettings) => {
      const auth = assertAuthorized(stateRef.current.currentUserRole, 'settings:edit', 'updating workspace settings');
      if (!auth.allowed) {
        notify('BLOCKED', 'Permission Denied', auth.reason);
        return { ok: false, message: auth.reason };
      }
      setState((prev) => ({ ...prev, settings: updater(prev.settings) }));
      notify('SUCCESS', 'Settings Saved', 'Workspace configuration updated and persisted.');
      return { ok: true, message: 'Settings updated.' };
    },
    [notify]
  );

  const updateBudget = useCallback(
    (updates: Partial<WorkspaceState['budget']>) => {
      const auth = assertAuthorized(stateRef.current.currentUserRole, 'budget:reset', 'adjusting cost budgets');
      if (!auth.allowed) {
        notify('BLOCKED', 'Permission Denied', auth.reason);
        return { ok: false, message: auth.reason };
      }
      setState((prev) => {
        const nextBudget = { ...prev.budget, ...updates };
        nextBudget.budgetHardStopped =
          nextBudget.hardStopEnabled && nextBudget.currentMonthlySpendUsd >= nextBudget.monthlyTenantLimitUsd;
        return { ...prev, budget: nextBudget };
      });
      notify('SUCCESS', 'Budget Policy Updated', 'Spending guardrails updated.');
      return { ok: true, message: 'Budget updated.' };
    },
    [notify]
  );

  const resetBudgetHardStop = useCallback(() => {
    const auth = assertAuthorized(stateRef.current.currentUserRole, 'budget:reset', 'resetting budget hard stop');
    if (!auth.allowed) {
      notify('BLOCKED', 'Permission Denied', auth.reason);
      return { ok: false, message: auth.reason };
    }
    setState((prev) => ({
      ...prev,
      budget: {
        ...prev.budget,
        currentMonthlySpendUsd: 0,
        budgetHardStopped: false,
      },
    }));
    notify('SUCCESS', 'Budget Reset', 'Monthly spend reset to $0.00 and hard stop lifted.');
    return { ok: true, message: 'Budget reset.' };
  }, [notify]);

  const toggleKillSwitch = useCallback(
    (enabled: boolean) => {
      const auth = assertAuthorized(stateRef.current.currentUserRole, 'security:kill_switch', 'toggling global kill switch');
      if (!auth.allowed) {
        notify('BLOCKED', 'Permission Denied', auth.reason);
        return { ok: false, message: auth.reason };
      }
      setState((prev) => ({
        ...prev,
        settings: {
          ...prev.settings,
          securitySettings: {
            ...prev.settings.securitySettings,
            globalKillSwitch: enabled,
          },
        },
        simulation: enabled ? { ...prev.simulation, playbackState: 'paused' } : prev.simulation,
      }));
      notify(
        enabled ? 'BLOCKED' : 'SUCCESS',
        enabled ? 'Global Kill Switch Engaged' : 'Kill Switch Released',
        enabled
          ? 'All new autonomous executions are halted immediately.'
          : 'Autonomous workflows re-enabled.'
      );
      return { ok: true, message: enabled ? 'Kill switch engaged.' : 'Kill switch released.' };
    },
    [notify]
  );

  const toggleAgentEnabled = useCallback(
    (agentId: AgentId, enabled: boolean) => {
      return updateSettings((prev) => ({
        ...prev,
        agentSettings: {
          ...prev.agentSettings,
          [agentId]: {
            ...prev.agentSettings[agentId],
            enabled,
          },
        },
      }));
    },
    [updateSettings]
  );

  const tenantTickets = useMemo(
    () =>
      state.tickets.filter(
        (t) =>
          (t.environment ?? 'demo') === state.appMode &&
          (state.appMode === 'prod' || t.tenantId === state.activeTenantId)
      ),
    [state.tickets, state.activeTenantId, state.appMode]
  );

  const tenantProjects = useMemo(
    () =>
      state.projects.filter(
        (p) =>
          (p.environment ?? 'demo') === state.appMode &&
          (state.appMode === 'prod' || p.tenantId === state.activeTenantId)
      ),
    [state.projects, state.activeTenantId, state.appMode]
  );

  const tenantApprovals = useMemo(
    () =>
      state.approvals.filter(
        (a) =>
          (a.environment ?? 'demo') === state.appMode &&
          (state.appMode === 'prod' || a.tenantId === state.activeTenantId)
      ),
    [state.approvals, state.activeTenantId, state.appMode]
  );

  const tenantEvents = useMemo(
    () =>
      state.events.filter(
        (e) =>
          (e.environment ?? 'demo') === state.appMode &&
          (state.appMode === 'prod' || e.tenantId === state.activeTenantId)
      ),
    [state.events, state.activeTenantId, state.appMode]
  );

  const activeTicket = useMemo(
    () =>
      tenantTickets.find((t) => t.id === state.simulation.activeTicketId) ??
      tenantTickets[0] ??
      null,
    [tenantTickets, state.simulation.activeTicketId]
  );

  const setAppMode = useCallback(
    (mode: AppMode) => {
      setAutoRun(DEFAULT_AUTO_RUN);
      setTrackerTicketId(null);
      setTaskCreatedPopup(null);
      clearPopupDismissal();
      setState((prev) => {
        const firstForMode = prev.tickets.find(
          (t) =>
            (t.environment ?? 'demo') === mode &&
            (mode === 'prod' || t.tenantId === prev.activeTenantId)
        );
        return {
          ...prev,
          appMode: mode,
          appModeExplicit: true,
          simulation: {
            ...prev.simulation,
            activeTicketId: firstForMode?.id ?? null,
            playbackState: 'idle',
          },
        };
      });
      notify(
        'INFO',
        mode === 'prod' ? 'Production Live Mode Active' : 'Demo Sandbox Active',
        mode === 'prod'
          ? 'Showing live PostgreSQL projects, tickets, approvals, agent runs, and webhooks only.'
          : 'Loaded local interactive sandbox simulation.'
      );
    },
    [clearPopupDismissal, notify]
  );

  const updateProdConfig = useCallback(
    (updates: Partial<ProdConnectionConfig>) => {
      setState((prev) => ({
        ...prev,
        prodConfig: { ...prev.prodConfig, ...updates },
      }));
      notify('SUCCESS', 'Production Config Saved', 'Updated production setup profile.');
    },
    [notify]
  );

  const value: WorkspaceContextValue = {
    state,
    hydrated,
    prodLive,
    prodActionLoading,
    tenantTickets,
    tenantProjects,
    tenantApprovals,
    tenantEvents,
    activeTicket,
    toasts,
    dismissToast,
    autoRun,
    backendAutoRuns,
    autoLaunching,
    jiraAutoSyncing,
    trackerTicketId,
    taskCreatedPopup,
    dismissedPopupTicketId,
    clarificationModalTicketId,
    openClarificationModal,
    dismissClarificationModal,
    startAutoRun,
    startAutoPipeline,
    pauseAutoRun,
    resumeAutoRun,
    stopAutoRun,
    openTaskTracker,
    closeTaskTracker,
    showTaskCreatedPopup,
    dismissTaskCreatedPopup,
    setAppMode,
    updateProdConfig,
    setRole,
    setActiveTenant,
    selectScenario,
    selectActiveTicket,
    setSimulationMode,
    setSimulationSpeed,
    runNextStep,
    startAutoPlayback,
    pausePlayback,
    resumePlayback,
    stopWorkflow,
    restartScenario,
    resetDemoWorkspace,
    answerClarification,
    triggerClarificationTimer,
    actOnApproval,
    retryEscalatedTicket,
    reassignApproval,
    createTask,
    deleteProdTicket,
    syncJiraTickets,
    createDemoProject,
    deleteProject,
    addProjectRepository,
    updateProjectRepository,
    removeProjectRepository,
    updateProjectBranches,
    switchProjectAiKey,
    toggleIntegration,
    updateSettings,
    updateBudget,
    resetBudgetHardStop,
    toggleKillSwitch,
    toggleAgentEnabled,
    refreshProdStatus,
  };

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error('useWorkspace must be used inside WorkspaceProvider');
  }
  return ctx;
}
