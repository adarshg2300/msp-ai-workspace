'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentId,
  AppMode,
  DemoScenarioId,
  EventLevel,
  IntegrationConnectionState,
  ProdConnectionConfig,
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

interface WorkspaceContextValue {
  state: WorkspaceState;
  hydrated: boolean;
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
  // Simulation Engine controls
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

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<WorkspaceState>(() => createInitialSeedState());
  const [hydrated, setHydrated] = useState(false);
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
    if (loaded.ok && loaded.data) {
      const defaults = createInitialSeedState();
      setState({
        ...defaults,
        ...loaded.data,
        appMode: loaded.data.appMode ?? 'demo',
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
            const defaults = createInitialSeedState();
            setState({
              ...defaults,
              ...parsed,
              appMode: parsed.appMode ?? 'demo',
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

  // Sync real live integrations & PostgreSQL entities into Prod Mode slice
  const refreshProdStatus = useCallback(async () => {
    if (typeof window === 'undefined') return;
    try {
      const res = await fetch('/api/prod/status', { cache: 'no-store' });
      if (!res.ok) return;
      const json = await res.json();
      if (!json?.ok || !json?.data) return;

      const live = json.data.liveIntegrations;
      const dbConnected = Boolean(json.data.database?.connected);
      if (!dbConnected && !live?.aiConfigured && !live?.githubConnected && !live?.jiraConnected) {
        return;
      }

      const liveProjects: Project[] = (json.data.projects || []).map((p: Record<string, unknown>) => {
        const dbRepos = Array.isArray(p.repositories)
          ? (p.repositories as Array<Record<string, unknown>>).map((r) => ({
              id: String(r.id),
              name: String(r.name),
              fullName: String(r.fullName),
              defaultBranch: 'develop' as const,
              protectedBranches: Array.isArray(r.protectedBranches)
                ? (r.protectedBranches as string[])
                : ['develop', 'master', 'main'],
              connectionState: 'Connected (demo)' as const,
              lastSyncedAt: String(r.lastSyncedAt || new Date().toISOString()),
              activeModuleLocks: [],
            }))
          : [];

        const fallbackRepos =
          dbRepos.length > 0
            ? dbRepos
            : live?.githubConnected
            ? [
                {
                  id: `repo-${String(p.id)}`,
                  name: String(live.githubRepo),
                  fullName: `${live.githubOrg}/${live.githubRepo}`,
                  defaultBranch: 'develop' as const,
                  protectedBranches: ['develop', 'master', 'main'],
                  connectionState: 'Connected (demo)' as const,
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

        const rawInt = (p.integrationConfig && typeof p.integrationConfig === 'object'
          ? p.integrationConfig
          : undefined) as Project['integrationConfig'] | undefined;

        return {
          id: String(p.id),
          tenantId: String(p.tenantId || 'tenant-msp-default'),
          environment: 'prod' as const,
          key: String(p.projectKey || 'MSP'),
          name: String(p.name || 'MSP Project'),
          description: String(p.description || ''),
          techStack: Array.isArray(p.techStack) ? (p.techStack as string[]) : [],
          ticketSystem: (p.ticketSystem as Project['ticketSystem']) || 'Jira',
          ticketSystemState: live?.jiraConnected ? 'Connected (demo)' : 'Not connected',
          repositories: fallbackRepos,
          readiness: {
            rootClaudeMd: rawReadiness.rootClaudeMd ?? true,
            moduleDocs: rawReadiness.moduleDocs ?? true,
            architectureDocs: rawReadiness.architectureDocs ?? true,
            adrs: rawReadiness.adrs ?? false,
            businessRules: rawReadiness.businessRules ?? true,
            testingGuide: rawReadiness.testingGuide ?? true,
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

      const liveTickets: Ticket[] = (json.data.tickets || []).map((t: Record<string, unknown>) => ({
        id: String(t.id),
        tenantId: String(t.tenantId || 'tenant-msp-default'),
        environment: 'prod' as const,
        key: String(t.ticketKey),
        title: String(t.title),
        description: String(t.description || ''),
        category: (t.category as Ticket['category']) || 'Bug fix',
        projectId: String(t.projectId || 'proj-msp-core'),
        repositoryId: `repo-${String(t.projectId || 'proj-msp-core')}`,
        repositoryName: String(t.repositoryName || `${live?.githubOrg || ''}/${live?.githubRepo || ''}`),
        priority: (t.priority as Ticket['priority']) || 'Medium',
        risk: (t.risk as Ticket['risk']) || 'low',
        reporter: String(t.reporter || 'Jira Webhook'),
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
        loopCount: Number(t.loopCount ?? 0),
        maxLoops: Number(t.maxLoops ?? 3),
        expectedBehaviour: String(t.expectedBehaviour || ''),
        rawAcceptanceCriteria: Array.isArray(t.rawAcceptanceCriteria)
          ? (t.rawAcceptanceCriteria as string[])
          : [],
        relevantModules: Array.isArray(t.relevantModules) ? (t.relevantModules as string[]) : [],
        referenceLinks: [],
        attachments: [],
        requirementSpecs: [],
        implementationReports: [],
        testReports: [],
        reviewReports: [],
        mergeResults: [],
        transitions: [],
        agentRuns: [],
        estimatedCostUsd: Number(t.estimatedCostUsd ?? 0),
        createdAt: String(t.createdAt || new Date().toISOString()),
        updatedAt: String(t.updatedAt || new Date().toISOString()),
        startedAt: String(t.createdAt || new Date().toISOString()),
        simulationStepIndex: 0,
      }));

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

      const hadSavedPref = Boolean(
        typeof window !== 'undefined' && window.localStorage.getItem(STORAGE_KEY)
      );
      const isLiveCloudBackend =
        dbConnected &&
        Boolean(live?.aiConfigured || live?.githubConnected || live?.jiraConnected);

      setState((prev) => ({
        ...prev,
        appMode: !hadSavedPref && isLiveCloudBackend ? 'prod' : prev.appMode,
        prodConfig: {
          ...prev.prodConfig,
          claudeKeyConfigured: Boolean(live?.aiConfigured || prev.prodConfig.claudeKeyConfigured),
          claudeKeyMasked: live?.aiConfigured
            ? `${live.aiProvider}:${live.aiModel} (live)`
            : prev.prodConfig.claudeKeyMasked,
          githubOrg: live?.githubOrg || prev.prodConfig.githubOrg,
          githubRepo: live?.githubRepo || prev.prodConfig.githubRepo,
          githubAppsInstalled: Boolean(live?.githubConnected || prev.prodConfig.githubAppsInstalled),
          masterProtectionVerified: Boolean(live?.githubConnected || prev.prodConfig.masterProtectionVerified),
          jiraSiteUrl: live?.jiraSiteUrl || prev.prodConfig.jiraSiteUrl,
          jiraProjectKey: prev.prodConfig.jiraProjectKey || (live?.jiraConnected ? 'KAN' : ''),
          jiraWebhookConfigured: Boolean(live?.jiraWebhookConfigured || prev.prodConfig.jiraWebhookConfigured),
        },
        projects: [
          ...prev.projects.filter((p) => (p.environment ?? 'demo') !== 'prod'),
          ...liveProjects,
        ],
        tickets: [
          ...prev.tickets.filter((t) => (t.environment ?? 'demo') !== 'prod'),
          ...liveTickets,
        ],
        events: [
          ...prev.events.filter((e) => (e.environment ?? 'demo') !== 'prod'),
          ...liveEvents,
        ],
      }));
    } catch {
      // Ignore network errors in offline/demo/test environments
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
      notify('INFO', 'Demo Role Switched', `Active role is now ${role} (${name}). Permissions updated immediately.`);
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

  const runNextStep = useCallback(
    (ticketId?: string): EngineActionResult => {
      const current = stateRef.current;
      const targetId = ticketId ?? current.simulation.activeTicketId;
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
    [notify]
  );

  const startAutoPlayback = useCallback(
    (ticketId?: string) => {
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
    [notify]
  );

  const restartScenario = useCallback((): EngineActionResult => {
    const scenarioId = stateRef.current.simulation.scenarioId;
    return selectScenario(scenarioId, false);
  }, [selectScenario]);

  const resetDemoWorkspace = useCallback(() => {
    clearWorkspaceState();
    const fresh = createInitialSeedState();
    setState(fresh);
    notify('INFO', 'Demo Reset', 'Workspace restored to initial seeded demo dataset.');
  }, [notify]);

  const answerClarification = useCallback(
    (ticketId: string, answers: Record<string, string>): EngineActionResult => {
      const current = stateRef.current;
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
    [notify]
  );

  const triggerClarificationTimer = useCallback(
    (ticketId: string, mode: '24h_reminder' | '72h_stalled'): EngineActionResult => {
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
    [notify]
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
                configValid: nextState === 'Connected (demo)',
                webhookHealth:
                  item.webhookHealth === 'Not applicable'
                    ? 'Not applicable'
                    : nextState === 'Connected (demo)'
                    ? 'Healthy (simulated)'
                    : 'Disconnected',
                lastSyncAt: nextState === 'Connected (demo)' ? new Date().toISOString() : item.lastSyncAt,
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
      notify('SUCCESS', 'Budget Policy Updated', 'Simulated spending guardrails updated.');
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
    notify('SUCCESS', 'Budget Reset', 'Simulated monthly spend reset to $0.00 and hard stop lifted.');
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
          : 'Autonomous demo workflows re-enabled.'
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
          simulation: {
            ...prev.simulation,
            activeTicketId: firstForMode?.id ?? null,
            playbackState: 'idle',
          },
        };
      });
      notify(
        'INFO',
        mode === 'prod' ? 'Production Mode Active (Clean Workspace)' : 'Demo Mode Active',
        mode === 'prod'
          ? 'Zero dummy data shown. Connect Jira, GitHub & Claude and add your own real project.'
          : 'Loaded simulated demo projects, tickets, and failure scenarios.'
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
      notify('SUCCESS', 'Production Config Saved', 'Updated local production setup profile (keys masked, never sent externally).');
    },
    [notify]
  );

  const value: WorkspaceContextValue = {
    state,
    hydrated,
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
