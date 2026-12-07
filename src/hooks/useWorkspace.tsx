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
  Ticket,
  ToastNotification,
  UserRole,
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
import { createInitialSeedState } from '@/services/storage/seed';

const DEFAULT_PROD_LIVE: ProdLiveSnapshot = {
  loaded: false,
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
  answerClarification: (ticketId: string, answers: Record<string, string>) => EngineActionResult;
  triggerClarificationTimer: (ticketId: string, mode: '24h_reminder' | '72h_stalled') => EngineActionResult;
  actOnApproval: (
    approvalId: string,
    decision: 'Approved' | 'Rejected' | 'Info Requested',
    reason: string
  ) => EngineActionResult;
  reassignApproval: (approvalId: string, newApprover: string) => void;
  createTask: (input: CreateTaskInput) => EngineActionResult;
  // Production live actions
  deleteProdTicket: (ticketId: string) => Promise<{ ok: boolean; message: string }>;
  syncJiraTickets: (projectKey?: string) => Promise<{
    ok: boolean;
    message: string;
    importedCount?: number;
    scanned?: number;
  }>;
  // Projects, Integrations, Settings, Budget
  createDemoProject: (project: Omit<Project, 'id' | 'tenantId'>) => { ok: boolean; message: string };
  toggleIntegration: (integrationId: string, nextState: IntegrationConnectionState) => { ok: boolean; message: string };
  updateSettings: (updater: (prev: WorkspaceSettings) => WorkspaceSettings) => { ok: boolean; message: string };
  updateBudget: (updates: Partial<WorkspaceState['budget']>) => { ok: boolean; message: string };
  resetBudgetHardStop: () => { ok: boolean; message: string };
  toggleKillSwitch: (enabled: boolean) => { ok: boolean; message: string };
  toggleAgentEnabled: (agentId: AgentId, enabled: boolean) => { ok: boolean; message: string };
  refreshProdStatus: () => Promise<void>;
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
  const [toasts, setToasts] = useState<ToastNotification[]>([]);
  const stateRef = useRef(state);
  stateRef.current = state;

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
  const refreshProdStatus = useCallback(async () => {
    if (typeof window === 'undefined') return;
    try {
      const res = await fetch('/api/prod/status', { cache: 'no-store' });
      if (!res.ok) return;
      const json = await res.json();
      if (!json?.ok || !json?.data) return;

      const live = json.data.liveIntegrations;
      const db = json.data.database;
      const dbConnected = Boolean(db?.connected);
      const liveBudget = json.data.budget ?? null;

      setProdLive({
        loaded: true,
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
          connected: Boolean(live?.jiraConnected),
          webhookConfigured: Boolean(live?.jiraWebhookConfigured),
        },
        budget: liveBudget,
      });

      // Only hydrate live DB rows when real PostgreSQL or live integrations are active
      if (!dbConnected && !live?.aiConfigured && !live?.githubConnected && !live?.jiraConnected) {
        return;
      }

      const liveProjects: Project[] = (json.data.projects || []).map((p: Record<string, unknown>) => {
        const rawInt = (p.integrationConfig && typeof p.integrationConfig === 'object'
          ? p.integrationConfig
          : undefined) as Project['integrationConfig'] | undefined;

        const dbRepos = Array.isArray(p.repositories)
          ? (p.repositories as Array<Record<string, unknown>>).map((r) => ({
              id: String(r.id),
              name: String(r.name),
              fullName: String(r.fullName),
              defaultBranch: 'develop' as const,
              protectedBranches: Array.isArray(r.protectedBranches)
                ? (r.protectedBranches as string[])
                : ['develop', 'master', 'main'],
              connectionState: normalizeConnectionState(r.connectionState, true),
              lastSyncedAt: String(r.lastSyncedAt || new Date().toISOString()),
              activeModuleLocks: [],
            }))
          : [];

        const repoFromInt = rawInt?.githubRepo?.trim();
        const resolvedRepos =
          dbRepos.length > 0
            ? dbRepos
            : repoFromInt
            ? [
                {
                  id: `repo-${String(p.id)}`,
                  name: repoFromInt.split('/').pop() || repoFromInt,
                  fullName: repoFromInt,
                  defaultBranch: 'develop' as const,
                  protectedBranches: ['develop', 'master', 'main'],
                  connectionState: 'Connected' as const,
                  lastSyncedAt: new Date().toISOString(),
                  activeModuleLocks: [],
                },
              ]
            : live?.githubConnected
            ? [
                {
                  id: `repo-${String(p.id)}`,
                  name: String(live.githubRepo),
                  fullName: `${live.githubOrg}/${live.githubRepo}`,
                  defaultBranch: 'develop' as const,
                  protectedBranches: ['develop', 'master', 'main'],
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

        return {
          id: String(t.id),
          tenantId: String(t.tenantId || 'tenant-msp-default'),
          environment: 'prod' as const,
          key: String(t.ticketKey),
          title: String(t.title),
          description: String(t.description || ''),
          category: (t.category as Ticket['category']) || 'Bug fix',
          projectId: String(t.projectId || ''),
          repositoryId: `repo-${String(t.projectId || '')}`,
          repositoryName: String(t.repositoryName || ''),
          priority: (t.priority as Ticket['priority']) || 'Medium',
          risk: (t.risk as Ticket['risk']) || 'low',
          reporter: String(t.reporter || 'Workspace Admin'),
          assignee: String(t.assignee || 'MSP AI Pipeline'),
          aiEligible: Boolean(t.aiEligible ?? true),
          outOfAutonomousScope: Boolean(t.outOfAutonomousScope ?? false),
          targetBranch: 'develop' as const,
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
    } catch {
      // Ignore network errors in offline/test environments
    }
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    refreshProdStatus();
  }, [hydrated, state.appMode, refreshProdStatus]);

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
      if (res.ok && autoStart) {
        const nextState: WorkspaceState = {
          ...res.state,
          simulation: {
            ...res.state.simulation,
            mode: 'auto',
            playbackState: 'running',
          },
        };
        setState(nextState);
        notify('INFO', 'Auto Playback Started', res.message);
        return { ...res, state: nextState };
      }
      setState(res.state);
      notify(res.level, res.ok ? 'Scenario Ready' : 'Cannot Start Scenario', res.message);
      return res;
    },
    [notify]
  );

  const selectActiveTicket = useCallback((ticketId: string) => {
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
    async (ticketId: string, clarificationAnswers?: Record<string, string>) => {
      setProdActionLoading(true);
      try {
        const res = await fetch(`/api/prod/tickets/${encodeURIComponent(ticketId)}/step`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(clarificationAnswers ? { clarificationAnswers } : {}),
        });
        const json = await res.json();
        if (!res.ok || !json?.ok) {
          notify('BLOCKED', 'Step Blocked', json?.error?.message || 'Could not execute workflow step.');
        } else {
          notify('SUCCESS', 'Live Step Persisted', json.data?.message || 'Workflow advanced in PostgreSQL.');
        }
        await refreshProdStatus();
      } catch (err) {
        notify('ERROR', 'Execution Error', err instanceof Error ? err.message : 'Network error calling live backend.');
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

  const startAutoPlayback = useCallback(
    (ticketId?: string) => {
      if (stateRef.current.appMode === 'prod') return;
      setState((prev) => {
        const targetId = ticketId ?? prev.simulation.activeTicketId;
        if (!targetId) return prev;
        return {
          ...prev,
          simulation: {
            ...prev.simulation,
            activeTicketId: targetId,
            mode: 'auto',
            playbackState: 'running',
          },
        };
      });
      notify('INFO', 'Auto Playback Running', 'Orchestrator advancing workflow automatically.');
    },
    [notify]
  );

  const pausePlayback = useCallback(() => {
    setState((prev) => ({
      ...prev,
      simulation: { ...prev.simulation, playbackState: 'paused' },
    }));
    notify('INFO', 'Simulation Paused', 'Playback paused. Use Run Next Step or Resume.');
  }, [notify]);

  const resumePlayback = useCallback(() => {
    setState((prev) => ({
      ...prev,
      simulation: { ...prev.simulation, mode: 'auto', playbackState: 'running' },
    }));
    notify('INFO', 'Simulation Resumed', 'Automatic playback resumed.');
  }, [notify]);

  const stopWorkflow = useCallback(
    (ticketId?: string, reason?: string): EngineActionResult => {
      const current = stateRef.current;
      const targetId = ticketId ?? current.simulation.activeTicketId;
      if (!targetId) {
        return { state: current, ok: false, level: 'WARNING', message: 'No active ticket selected.' };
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
    const fresh = createInitialSeedState();
    setState(fresh);
    notify('INFO', 'Demo Reset', 'Workspace restored to initial seeded demo dataset.');
  }, [notify, refreshProdStatus]);

  const answerClarification = useCallback(
    (ticketId: string, answers: Record<string, string>): EngineActionResult => {
      const current = stateRef.current;
      if (current.appMode === 'prod') {
        void executeProdStep(ticketId, answers);
        return { state: current, ok: true, level: 'INFO', message: 'Submitting clarification answers to PostgreSQL...' };
      }
      const res = submitClarificationAnswers(
        current,
        ticketId,
        answers,
        current.currentUserName,
        current.currentUserRole
      );
      setState(res.state);
      notify(res.level, res.ok ? 'Clarification Submitted' : 'Clarification Error', res.message);
      return res;
    },
    [executeProdStep, notify]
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
      reason: string
    ): EngineActionResult => {
      const current = stateRef.current;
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
          }),
        })
          .then(async (res) => {
            const json = await res.json();
            if (!res.ok || !json?.ok) {
              notify('BLOCKED', 'Approval Failed', json?.error?.message || 'Could not record approval decision.');
            } else {
              notify('SUCCESS', `Approval ${decision}`, 'Decision persisted to PostgreSQL.');
            }
            await refreshProdStatus();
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
      notify(res.level, res.ok ? `Approval ${decision}` : 'Authorization / Validation Blocked', res.message);
      return res;
    },
    [notify, refreshProdStatus]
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
    async (projectKey?: string) => {
      setProdActionLoading(true);
      try {
        const res = await fetch('/api/prod/tickets/sync-jira', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(projectKey ? { projectKey } : {}),
        });
        const json = await res.json();
        if (!res.ok || !json?.ok) {
          const msg = json?.error?.message || 'Jira sync failed.';
          notify('WARNING', 'Jira Sync Notice', msg);
          return { ok: false, message: msg };
        }
        await refreshProdStatus();
        const importedCount = Number(json.data?.importedCount ?? 0);
        const scanned = Number(json.data?.scanned ?? 0);
        const msg =
          importedCount > 0
            ? `Imported ${importedCount} new issue(s) from Jira Cloud (scanned ${scanned}).`
            : `Scanned ${scanned} Jira issue(s) — all already up to date in PostgreSQL.`;
        notify('SUCCESS', 'Jira Sync Complete', msg);
        return { ok: true, message: msg, importedCount, scanned };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Network error syncing Jira.';
        notify('ERROR', 'Jira Sync Failed', msg);
        return { ok: false, message: msg };
      } finally {
        setProdActionLoading(false);
      }
    },
    [notify, refreshProdStatus]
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
    [notify]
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
    reassignApproval,
    createTask,
    deleteProdTicket,
    syncJiraTickets,
    createDemoProject,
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
