import crypto from 'node:crypto';
import type { ContractKind } from '@/domain/contracts/schemas';
import { validateContract } from '@/domain/contracts/schemas';
import type {
  AgentId,
  ApprovalType,
  EventLevel,
  PriorityLevel,
  ProjectIntegrationConfig,
  RiskLevel,
  TicketCategory,
  UserRole,
  WorkflowState,
} from '@/domain/models/types';
import { OUT_OF_SCOPE_CATEGORIES } from '@/domain/models/types';
import {
  canTransition,
  checkLoopLimit,
  validateBranchTarget,
} from '@/domain/state-machine/workflowMachine';
import { dbQuery, isDatabaseConfigured, withTransaction } from '@/server/db/pool';

export interface DbRepoRecord {
  id: string;
  projectId: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  protectedBranches: string[];
  connectionState: string;
  lastSyncedAt: string;
}

export interface DbProjectRecord {
  id: string;
  tenantId: string;
  projectKey: string;
  name: string;
  description: string;
  techStack: string[];
  ticketSystem: 'Jira' | 'Azure DevOps' | 'Linear';
  ticketSystemState: string;
  repositories: DbRepoRecord[];
  readiness: Record<string, boolean>;
  workflowSettings: {
    autoMergeToDevelop: boolean;
    maxParallelTickets: number;
    diffBudgetFiles: number;
    diffBudgetLines: number;
    coverageThreshold: number;
    shadowMode: boolean;
  };
  integrationConfig: ProjectIntegrationConfig;
  contextDocs: {
    claudeMd?: string;
    architectureSummary?: string;
    businessRules?: string;
    testingGuide?: string;
    lessonsLearned?: string;
  };
  environment: 'demo' | 'prod';
  createdAt: string;
}

export interface DbTicketRecord {
  id: string;
  tenantId: string;
  projectId: string;
  repositoryName: string;
  ticketKey: string;
  title: string;
  description: string;
  category: TicketCategory;
  priority: PriorityLevel;
  risk: RiskLevel;
  reporter: string;
  assignee: string;
  aiEligible: boolean;
  outOfAutonomousScope: boolean;
  targetBranch: string;
  state: WorkflowState;
  currentAgent: AgentId | null;
  branch: string | null;
  headSha: string | null;
  pullRequestNumber: number | null;
  loopCount: number;
  maxLoops: number;
  estimatedCostUsd: number;
  expectedBehaviour: string;
  rawAcceptanceCriteria: string[];
  relevantModules: string[];
  escalationSummary: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DbTransitionRecord {
  id: string;
  ticketId: string;
  fromState: WorkflowState | null;
  toState: WorkflowState;
  reason: string;
  actor: string;
  idempotencyKey: string | null;
  createdAt: string;
}

export interface DbContractRecord {
  id: string;
  ticketId: string;
  agentId: AgentId;
  contractKind: ContractKind;
  version: number;
  headSha: string | null;
  payload: unknown;
  createdAt: string;
}

export interface DbAgentRunRecord {
  id: string;
  tenantId: string;
  ticketId: string;
  ticketKey: string;
  agentId: AgentId;
  stage: WorkflowState;
  status: 'Idle' | 'Queued' | 'Running' | 'Waiting' | 'Completed' | 'Failed' | 'Escalated' | 'Cancelled';
  model: string;
  turnsUsed: number;
  maxTurns: number;
  inputTokens: number;
  outputTokens: number;
  tokensUsed: number;
  estimatedCostUsd: number;
  inputSummary: string;
  outputSummary: string | null;
  errorMessage: string | null;
  retryCount: number;
  logs: string[];
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
}

export interface DbApprovalRecord {
  id: string;
  tenantId: string;
  ticketId: string;
  ticketKey: string;
  ticketTitle: string;
  approvalType: ApprovalType;
  risk: RiskLevel;
  requestingAgent: string;
  reason: string;
  artifacts: string[];
  assignedApprover: string;
  allowedRoles: UserRole[];
  status: 'Pending' | 'Approved' | 'Rejected' | 'Info Requested';
  decidedBy: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  submittedAt: string;
}

export interface DbAuditEventRecord {
  id: string;
  tenantId: string;
  ticketId: string | null;
  ticketKey: string | null;
  agentId: string | null;
  level: EventLevel;
  summary: string;
  technicalLog: string | null;
  createdAt: string;
}

export interface TenantBudgetSummary {
  tenantId: string;
  monthlyBudgetUsd: number;
  perTicketLimitUsd: number;
  perStageLimitUsd: number;
  currentMonthSpendUsd: number;
  remainingUsd: number;
  utilizationPct: number;
  budgetHardStop: boolean;
  hardStopped: boolean;
  globalKillSwitch: boolean;
}

export interface CreateProjectInput {
  projectKey: string;
  name: string;
  description?: string;
  techStack?: string[];
  ticketSystem?: 'Jira' | 'Azure DevOps' | 'Linear';
  repoFullName?: string;
  readiness?: Record<string, boolean>;
  workflowSettings?: Partial<DbProjectRecord['workflowSettings']>;
  integrationConfig?: Partial<ProjectIntegrationConfig>;
  contextDocs?: DbProjectRecord['contextDocs'];
}

export interface CreateTicketInput {
  projectId?: string;
  ticketKey?: string;
  title: string;
  description: string;
  category?: TicketCategory;
  priority?: PriorityLevel;
  risk?: RiskLevel;
  repositoryName?: string;
  targetBranch?: string;
  expectedBehaviour?: string;
  rawAcceptanceCriteria?: string[];
  relevantModules?: string[];
}

// =============================================================================
// In-Memory Fallback Store (Active only when DATABASE_URL is not configured)
// Keeps unit tests & zero-setup mode fast and functional without Postgres.
// =============================================================================
interface MemoryStore {
  projects: DbProjectRecord[];
  tickets: DbTicketRecord[];
  transitions: DbTransitionRecord[];
  contracts: DbContractRecord[];
  agentRuns: DbAgentRunRecord[];
  approvals: DbApprovalRecord[];
  events: DbAuditEventRecord[];
  deliveries: Set<string>;
  monthlySpendUsd: number;
  killSwitch: boolean;
}

function createMemoryStore(): MemoryStore {
  const now = new Date().toISOString();
  return {
    projects: [
      {
        id: 'proj-msp-core',
        tenantId: 'tenant-msp-default',
        projectKey: 'MSP',
        name: 'MSP Core Delivery Platform',
        description: 'Default workspace project (in-memory fallback mode).',
        techStack: ['TypeScript', 'Next.js', 'PostgreSQL', 'Docker', 'Kubernetes'],
        ticketSystem: 'Jira',
        ticketSystemState: 'Not connected',
        repositories: [],
        readiness: {
          rootClaudeMd: true,
          moduleDocs: true,
          architectureDocs: true,
          adrs: false,
          businessRules: true,
          testingGuide: true,
          gitBranchProtection: true,
          agentPermissions: true,
        },
        workflowSettings: {
          autoMergeToDevelop: true,
          maxParallelTickets: 2,
          diffBudgetFiles: 25,
          diffBudgetLines: 800,
          coverageThreshold: 0.8,
          shadowMode: false,
        },
        integrationConfig: {
          githubRepo: 'your-org/msp-core-api',
          githubWebhookSecret: 'msp-demo-github-secret',
          jiraSiteUrl: '',
          jiraProjectKey: 'MSP',
          jiraWebhookSecret: 'msp-demo-jira-secret',
          aiProvider: 'inherit',
        },
        contextDocs: {},
        environment: 'prod',
        createdAt: now,
      },
    ],
    tickets: [
      {
        id: 'tkt-msp-1001',
        tenantId: 'tenant-msp-default',
        projectId: 'proj-msp-core',
        repositoryName: 'your-org/msp-core-api',
        ticketKey: 'MSP-1001',
        title: 'Add rate limiting header to public health check endpoint',
        description: 'Return X-RateLimit-Remaining header on /api/health responses.',
        category: 'Small feature',
        priority: 'Medium',
        risk: 'low',
        reporter: 'Workspace Admin',
        assignee: 'MSP AI Pipeline',
        aiEligible: true,
        outOfAutonomousScope: false,
        targetBranch: 'develop',
        state: 'NEW',
        currentAgent: null,
        branch: null,
        headSha: null,
        pullRequestNumber: null,
        loopCount: 0,
        maxLoops: 3,
        estimatedCostUsd: 0,
        expectedBehaviour: 'GET /api/health returns 200 with X-RateLimit-Remaining header.',
        rawAcceptanceCriteria: ['GET /api/health returns HTTP 200 with rate limit header'],
        relevantModules: ['src/app/api/health'],
        escalationSummary: null,
        createdAt: now,
        updatedAt: now,
      },
    ],
    transitions: [
      {
        id: 'tr-msp-1001-init',
        ticketId: 'tkt-msp-1001',
        fromState: null,
        toState: 'NEW',
        reason: 'Initial ticket created.',
        actor: 'System Bootstrap',
        idempotencyKey: 'seed:MSP-1001:NEW',
        createdAt: now,
      },
    ],
    contracts: [],
    agentRuns: [],
    approvals: [],
    events: [
      {
        id: 'evt-init-1',
        tenantId: 'tenant-msp-default',
        ticketId: 'tkt-msp-1001',
        ticketKey: 'MSP-1001',
        agentId: 'Orchestrator',
        level: 'INFO',
        summary: 'Backend initialized in in-memory fallback mode (set DATABASE_URL for PostgreSQL).',
        technicalLog: null,
        createdAt: now,
      },
    ],
    deliveries: new Set<string>(),
    monthlySpendUsd: 0,
    killSwitch: false,
  };
}

declare global {
  // eslint-disable-next-line no-var
  var __mspMemoryStore: MemoryStore | undefined;
}

function getMemoryStore(): MemoryStore {
  if (!globalThis.__mspMemoryStore) {
    globalThis.__mspMemoryStore = createMemoryStore();
  }
  return globalThis.__mspMemoryStore;
}

export function resetMemoryStoreForTest(): void {
  globalThis.__mspMemoryStore = createMemoryStore();
}

// =============================================================================
// Row Mappers (PostgreSQL snake_case -> Domain camelCase)
// =============================================================================
const DEFAULT_WORKFLOW_SETTINGS: DbProjectRecord['workflowSettings'] = {
  autoMergeToDevelop: true,
  maxParallelTickets: 2,
  diffBudgetFiles: 25,
  diffBudgetLines: 800,
  coverageThreshold: 0.8,
  shadowMode: false,
};

let branchConstraintsUpgraded = false;

async function ensureFlexibleBranchConstraints(): Promise<void> {
  if (branchConstraintsUpgraded || !isDatabaseConfigured()) return;
  branchConstraintsUpgraded = true;
  try {
    await dbQuery(`
      ALTER TABLE repositories DROP CONSTRAINT IF EXISTS repositories_default_branch_check;
      ALTER TABLE repositories ADD CONSTRAINT repositories_default_branch_check
        CHECK (length(trim(default_branch)) > 0 AND lower(trim(default_branch)) NOT IN ('master', 'main'));
      ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_target_branch_check;
      ALTER TABLE tickets ADD CONSTRAINT tickets_target_branch_check
        CHECK (length(trim(target_branch)) > 0 AND lower(trim(target_branch)) NOT IN ('master', 'main'));
    `);
  } catch {
    // Non-fatal if DB user lacks DDL privileges or constraints already updated
  }
}

export function normalizeProjectBranches(params: {
  workingBranch?: string;
  protectedBranch?: string;
}): { workingBranch: string; protectedBranch: string } {
  const protectedBranch = (params.protectedBranch || 'master').trim() || 'master';
  const workingBranch = (params.workingBranch || 'develop').trim() || 'develop';
  const workLower = workingBranch.toLowerCase();
  const protLower = protectedBranch.toLowerCase();

  if (workLower === 'master' || workLower === 'main' || workLower === protLower) {
    throw new Error(
      `Working target branch ("${workingBranch}") cannot be the protected master branch ("${protectedBranch}") or master/main. Choose a separate working branch (e.g. develop, dev, staging).`
    );
  }
  return { workingBranch, protectedBranch };
}

function mapProjectRow(
  r: Record<string, unknown>,
  repos: DbRepoRecord[] = []
): DbProjectRecord {
  const wf = (r.workflow_settings && typeof r.workflow_settings === 'object'
    ? r.workflow_settings
    : {}) as Partial<DbProjectRecord['workflowSettings']>;
  const readiness = (r.readiness && typeof r.readiness === 'object'
    ? r.readiness
    : {}) as Record<string, boolean>;
  const rawDocs = (r.context_docs && typeof r.context_docs === 'object'
    ? r.context_docs
    : {}) as Record<string, unknown>;

  const storedInt = (rawDocs.__integration && typeof rawDocs.__integration === 'object'
    ? rawDocs.__integration
    : {}) as Partial<ProjectIntegrationConfig>;

  const { __integration: _ignored, ...cleanDocs } = rawDocs;
  void _ignored;

  const projectKey = String(r.project_key);
  const defaultRepo =
    repos[0]?.fullName ||
    (process.env.GITHUB_ORG && process.env.GITHUB_REPO
      ? `${process.env.GITHUB_ORG}/${process.env.GITHUB_REPO}`
      : '');

  const workingBranch =
    storedInt.workingBranch?.trim() ||
    repos[0]?.defaultBranch?.trim() ||
    'develop';
  const protectedBranch =
    storedInt.protectedBranch?.trim() ||
    repos[0]?.protectedBranches?.find((b) => b.toLowerCase() !== workingBranch.toLowerCase()) ||
    'master';

  const integrationConfig: ProjectIntegrationConfig = {
    githubRepo: storedInt.githubRepo || defaultRepo,
    githubWebhookSecret:
      storedInt.githubWebhookSecret ||
      process.env.GITHUB_WEBHOOK_SECRET ||
      `whsec_gh_${projectKey.toLowerCase()}`,
    jiraSiteUrl: storedInt.jiraSiteUrl || (process.env.JIRA_BASE_URL || '').trim(),
    jiraProjectKey: storedInt.jiraProjectKey || projectKey,
    jiraWebhookSecret:
      storedInt.jiraWebhookSecret ||
      process.env.JIRA_WEBHOOK_SECRET ||
      `whsec_jira_${projectKey.toLowerCase()}`,
    aiProvider: storedInt.aiProvider || 'inherit',
    workingBranch,
    protectedBranch,
  };

  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    projectKey,
    name: String(r.name),
    description: String(r.description ?? ''),
    techStack: Array.isArray(r.tech_stack) ? (r.tech_stack as string[]) : [],
    ticketSystem: (r.ticket_system as DbProjectRecord['ticketSystem']) || 'Jira',
    ticketSystemState: String(r.ticket_system_state ?? 'Not connected'),
    repositories: repos,
    readiness,
    workflowSettings: { ...DEFAULT_WORKFLOW_SETTINGS, ...wf },
    integrationConfig,
    contextDocs: cleanDocs as DbProjectRecord['contextDocs'],
    environment: (r.environment as 'demo' | 'prod') || 'prod',
    createdAt: new Date(String(r.created_at)).toISOString(),
  };
}

function mapTicketRow(r: Record<string, unknown>): DbTicketRecord {
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    projectId: String(r.project_id),
    repositoryName: String(r.repository_name ?? ''),
    ticketKey: String(r.ticket_key),
    title: String(r.title),
    description: String(r.description ?? ''),
    category: (r.category as TicketCategory) || 'Bug fix',
    priority: (r.priority as PriorityLevel) || 'Medium',
    risk: (r.risk as RiskLevel) || 'low',
    reporter: String(r.reporter ?? 'system'),
    assignee: String(r.assignee ?? 'MSP AI Pipeline'),
    aiEligible: Boolean(r.ai_eligible),
    outOfAutonomousScope: Boolean(r.out_of_autonomous_scope),
    targetBranch: String(r.target_branch || 'develop'),
    state: r.state as WorkflowState,
    currentAgent: (r.current_agent as AgentId | null) ?? null,
    branch: (r.branch as string | null) ?? null,
    headSha: (r.head_sha as string | null) ?? null,
    pullRequestNumber: r.pull_request_number != null ? Number(r.pull_request_number) : null,
    loopCount: Number(r.loop_count ?? 0),
    maxLoops: Number(r.max_loops ?? 3),
    estimatedCostUsd: Number(r.estimated_cost_usd ?? 0),
    expectedBehaviour: String(r.expected_behaviour ?? ''),
    rawAcceptanceCriteria: Array.isArray(r.raw_acceptance_criteria)
      ? (r.raw_acceptance_criteria as string[])
      : [],
    relevantModules: Array.isArray(r.relevant_modules) ? (r.relevant_modules as string[]) : [],
    escalationSummary: (r.escalation_summary as string | null) ?? null,
    createdAt: new Date(String(r.created_at)).toISOString(),
    updatedAt: new Date(String(r.updated_at)).toISOString(),
  };
}

// =============================================================================
// Repository Functions
// =============================================================================

export async function getTenantBudget(tenantId: string): Promise<TenantBudgetSummary> {
  const defaultMonthly = Number(process.env.MONTHLY_BUDGET_USD || 10);
  const defaultPerTicket = Number(process.env.PER_TICKET_LIMIT_USD || 0.5);
  const defaultHardStop = (process.env.BUDGET_HARD_STOP || 'true').toLowerCase() !== 'false';

  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    const remaining = Math.max(0, Number((defaultMonthly - mem.monthlySpendUsd).toFixed(4)));
    const util = defaultMonthly > 0 ? Number(((mem.monthlySpendUsd / defaultMonthly) * 100).toFixed(2)) : 0;
    return {
      tenantId,
      monthlyBudgetUsd: defaultMonthly,
      perTicketLimitUsd: defaultPerTicket,
      perStageLimitUsd: 0.35,
      currentMonthSpendUsd: mem.monthlySpendUsd,
      remainingUsd: remaining,
      utilizationPct: util,
      budgetHardStop: defaultHardStop,
      hardStopped: defaultHardStop && mem.monthlySpendUsd >= defaultMonthly,
      globalKillSwitch: mem.killSwitch,
    };
  }

  const res = await dbQuery(
    `SELECT id, monthly_budget_usd, per_ticket_limit_usd, per_stage_limit_usd,
            current_month_spend_usd, budget_hard_stop, global_kill_switch
     FROM tenants WHERE id = $1`,
    [tenantId]
  );

  if (res.rows.length === 0) {
    return {
      tenantId,
      monthlyBudgetUsd: defaultMonthly,
      perTicketLimitUsd: defaultPerTicket,
      perStageLimitUsd: 0.35,
      currentMonthSpendUsd: 0,
      remainingUsd: defaultMonthly,
      utilizationPct: 0,
      budgetHardStop: defaultHardStop,
      hardStopped: false,
      globalKillSwitch: false,
    };
  }

  const row = res.rows[0];
  const monthly = Number(row.monthly_budget_usd);
  const spend = Number(row.current_month_spend_usd);
  const hardStop = Boolean(row.budget_hard_stop);
  return {
    tenantId,
    monthlyBudgetUsd: monthly,
    perTicketLimitUsd: Number(row.per_ticket_limit_usd),
    perStageLimitUsd: Number(row.per_stage_limit_usd),
    currentMonthSpendUsd: spend,
    remainingUsd: Math.max(0, Number((monthly - spend).toFixed(4))),
    utilizationPct: monthly > 0 ? Number(((spend / monthly) * 100).toFixed(2)) : 0,
    budgetHardStop: hardStop,
    hardStopped: hardStop && spend >= monthly,
    globalKillSwitch: Boolean(row.global_kill_switch),
  };
}

export async function listProjects(tenantId: string): Promise<DbProjectRecord[]> {
  if (!isDatabaseConfigured()) {
    return getMemoryStore().projects.filter((p) => p.tenantId === tenantId);
  }
  const [projRes, repoRes] = await Promise.all([
    dbQuery(
      `SELECT id, tenant_id, project_key, name, description, tech_stack,
              ticket_system, ticket_system_state, readiness, workflow_settings,
              context_docs, environment, created_at
       FROM projects
       WHERE tenant_id = $1
       ORDER BY created_at DESC`,
      [tenantId]
    ),
    dbQuery(
      `SELECT id, project_id, name, full_name, default_branch, protected_branches,
              connection_state, last_synced_at, created_at
       FROM repositories
       WHERE tenant_id = $1`,
      [tenantId]
    ),
  ]);

  const reposByProject = new Map<string, DbRepoRecord[]>();
  for (const r of repoRes.rows) {
    const pid = String(r.project_id);
    const list = reposByProject.get(pid) ?? [];
    list.push({
      id: String(r.id),
      projectId: pid,
      name: String(r.name),
      fullName: String(r.full_name),
      defaultBranch: String(r.default_branch || 'develop'),
      protectedBranches: Array.isArray(r.protected_branches)
        ? (r.protected_branches as string[])
        : ['master', 'main', 'develop'],
      connectionState: String(r.connection_state ?? 'Connected'),
      lastSyncedAt: new Date(String(r.last_synced_at ?? r.created_at)).toISOString(),
    });
    reposByProject.set(pid, list);
  }

  return projRes.rows.map((r) => mapProjectRow(r, reposByProject.get(String(r.id)) ?? []));
}

export async function createProject(
  tenantId: string,
  input: CreateProjectInput
): Promise<DbProjectRecord> {
  await ensureFlexibleBranchConstraints();
  const id = `proj-${crypto.randomUUID().slice(0, 8)}`;
  const key = input.projectKey.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'MSP';
  const techStack = input.techStack ?? ['TypeScript', 'PostgreSQL'];
  const ticketSystem = input.ticketSystem ?? 'Jira';
  const readiness = input.readiness ?? {
    rootClaudeMd: true,
    moduleDocs: true,
    architectureDocs: Boolean(input.description?.trim()),
    adrs: false,
    businessRules: Boolean(input.contextDocs?.businessRules?.trim()),
    testingGuide: Boolean(input.contextDocs?.testingGuide?.trim()),
    gitBranchProtection: true,
    agentPermissions: true,
  };
  const workflowSettings: DbProjectRecord['workflowSettings'] = {
    ...DEFAULT_WORKFLOW_SETTINGS,
    ...(input.workflowSettings ?? {}),
  };
  const contextDocs = input.contextDocs ?? {};
  const repoFullName = (input.integrationConfig?.githubRepo || input.repoFullName || '').trim();
  const { workingBranch, protectedBranch } = normalizeProjectBranches({
    workingBranch: input.integrationConfig?.workingBranch,
    protectedBranch: input.integrationConfig?.protectedBranch,
  });
  const protectedList = Array.from(new Set([protectedBranch, 'master', 'main', workingBranch]));

  const integrationConfig: ProjectIntegrationConfig = {
    githubRepo: repoFullName,
    githubWebhookSecret:
      input.integrationConfig?.githubWebhookSecret?.trim() ||
      `whsec_gh_${key.toLowerCase()}_${crypto.randomBytes(10).toString('hex')}`,
    jiraSiteUrl:
      input.integrationConfig?.jiraSiteUrl?.trim().replace(/\/+$/, '') ||
      (process.env.JIRA_BASE_URL || '').trim(),
    jiraProjectKey: input.integrationConfig?.jiraProjectKey?.trim().toUpperCase() || key,
    jiraWebhookSecret:
      input.integrationConfig?.jiraWebhookSecret?.trim() ||
      `whsec_jira_${key.toLowerCase()}_${crypto.randomBytes(10).toString('hex')}`,
    aiProvider: input.integrationConfig?.aiProvider || 'inherit',
    workingBranch,
    protectedBranch,
  };
  const persistedContextDocs = {
    ...contextDocs,
    __integration: integrationConfig,
  };
  const now = new Date().toISOString();
  const jiraConnected = Boolean(integrationConfig.jiraSiteUrl || process.env.JIRA_BASE_URL);
  const ticketSystemState = ticketSystem === 'Jira' && jiraConnected ? 'Connected' : 'Not connected';

  if (!isDatabaseConfigured()) {
    const repos: DbRepoRecord[] = repoFullName
      ? [
          {
            id: `repo-${crypto.randomUUID().slice(0, 8)}`,
            projectId: id,
            name: repoFullName.split('/').pop() || repoFullName,
            fullName: repoFullName,
            defaultBranch: workingBranch,
            protectedBranches: protectedList,
            connectionState: 'Connected',
            lastSyncedAt: now,
          },
        ]
      : [];
    const record: DbProjectRecord = {
      id,
      tenantId,
      projectKey: key,
      name: input.name.trim(),
      description: input.description?.trim() ?? '',
      techStack,
      ticketSystem,
      ticketSystemState,
      repositories: repos,
      readiness,
      workflowSettings,
      integrationConfig,
      contextDocs,
      environment: 'prod',
      createdAt: now,
    };
    getMemoryStore().projects.unshift(record);
    return record;
  }

  return withTransaction(async (client) => {
    const res = await client.query(
      `INSERT INTO projects (
        id, tenant_id, project_key, name, description, tech_stack,
        ticket_system, ticket_system_state, readiness, workflow_settings, context_docs, environment
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb, 'prod')
       RETURNING id, tenant_id, project_key, name, description, tech_stack,
                 ticket_system, ticket_system_state, readiness, workflow_settings,
                 context_docs, environment, created_at`,
      [
        id,
        tenantId,
        key,
        input.name.trim(),
        input.description?.trim() ?? '',
        techStack,
        ticketSystem,
        ticketSystemState,
        JSON.stringify(readiness),
        JSON.stringify(workflowSettings),
        JSON.stringify(persistedContextDocs),
      ]
    );

    const createdRepos: DbRepoRecord[] = [];
    if (repoFullName) {
      const repoId = `repo-${crypto.randomUUID().slice(0, 8)}`;
      const shortName = repoFullName.split('/').pop() || repoFullName;
      await client.query(
        `INSERT INTO repositories (id, tenant_id, project_id, name, full_name, default_branch, protected_branches, connection_state, last_synced_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'Connected', NOW())
         ON CONFLICT (tenant_id, full_name) DO UPDATE
         SET project_id = EXCLUDED.project_id,
             default_branch = EXCLUDED.default_branch,
             protected_branches = EXCLUDED.protected_branches,
             connection_state = 'Connected',
             last_synced_at = NOW()`,
        [repoId, tenantId, id, shortName, repoFullName, workingBranch, protectedList]
      );
      createdRepos.push({
        id: repoId,
        projectId: id,
        name: shortName,
        fullName: repoFullName,
        defaultBranch: workingBranch,
        protectedBranches: protectedList,
        connectionState: 'Connected',
        lastSyncedAt: now,
      });
    }

    await client.query(
      `INSERT INTO activity_events (tenant_id, agent_id, level, summary)
       VALUES ($1, 'Orchestrator', 'SUCCESS', $2)`,
      [
        tenantId,
        `Project "${input.name.trim()}" (${key}) created (working branch: ${workingBranch}, protected master: ${protectedBranch}).`,
      ]
    );

    return mapProjectRow(res.rows[0], createdRepos);
  });
}

export async function getProjectByKey(
  tenantId: string,
  projectKey: string
): Promise<DbProjectRecord | null> {
  const normalized = projectKey.trim().toUpperCase();
  if (!normalized) return null;
  const projects = await listProjects(tenantId);
  return (
    projects.find(
      (p) =>
        p.projectKey.toUpperCase() === normalized ||
        p.integrationConfig.jiraProjectKey.toUpperCase() === normalized
    ) ?? null
  );
}

export async function updateProjectIntegration(
  tenantId: string,
  projectId: string,
  updates: Partial<ProjectIntegrationConfig>
): Promise<DbProjectRecord | null> {
  await ensureFlexibleBranchConstraints();
  const existing = (await listProjects(tenantId)).find((p) => p.id === projectId);
  if (!existing) return null;

  const { workingBranch, protectedBranch } = normalizeProjectBranches({
    workingBranch: updates.workingBranch ?? existing.integrationConfig.workingBranch,
    protectedBranch: updates.protectedBranch ?? existing.integrationConfig.protectedBranch,
  });
  const protectedList = Array.from(new Set([protectedBranch, 'master', 'main', workingBranch]));

  const merged: ProjectIntegrationConfig = {
    ...existing.integrationConfig,
    ...updates,
    jiraSiteUrl: (updates.jiraSiteUrl ?? existing.integrationConfig.jiraSiteUrl)
      .trim()
      .replace(/\/+$/, ''),
    githubRepo: (updates.githubRepo ?? existing.integrationConfig.githubRepo).trim(),
    workingBranch,
    protectedBranch,
  };

  if (!isDatabaseConfigured()) {
    existing.integrationConfig = merged;
    existing.repositories = existing.repositories.map((repo) => ({
      ...repo,
      defaultBranch: workingBranch,
      protectedBranches: protectedList,
    }));
    return existing;
  }

  return withTransaction(async (client) => {
    const nextDocs = {
      ...existing.contextDocs,
      __integration: merged,
    };
    const res = await client.query(
      `UPDATE projects
       SET context_docs = $1::jsonb,
           ticket_system_state = $2
       WHERE tenant_id = $3 AND id = $4
       RETURNING id, tenant_id, project_key, name, description, tech_stack,
                 ticket_system, ticket_system_state, readiness, workflow_settings,
                 context_docs, environment, created_at`,
      [
        JSON.stringify(nextDocs),
        merged.jiraSiteUrl ? 'Connected' : existing.ticketSystemState,
        tenantId,
        projectId,
      ]
    );

    if (merged.githubRepo) {
      const shortName = merged.githubRepo.split('/').pop() || merged.githubRepo;
      const repoId = `repo-${crypto.randomUUID().slice(0, 8)}`;
      await client.query(
        `INSERT INTO repositories (id, tenant_id, project_id, name, full_name, default_branch, protected_branches, connection_state, last_synced_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'Connected', NOW())
         ON CONFLICT (tenant_id, full_name) DO UPDATE
         SET project_id = EXCLUDED.project_id,
             default_branch = EXCLUDED.default_branch,
             protected_branches = EXCLUDED.protected_branches,
             connection_state = 'Connected',
             last_synced_at = NOW()`,
        [repoId, tenantId, projectId, shortName, merged.githubRepo, workingBranch, protectedList]
      );
    } else {
      await client.query(
        `UPDATE repositories
         SET default_branch = $1, protected_branches = $2
         WHERE tenant_id = $3 AND project_id = $4`,
        [workingBranch, protectedList, tenantId, projectId]
      );
    }

    await client.query(
      `INSERT INTO activity_events (tenant_id, agent_id, level, summary)
       VALUES ($1, 'Orchestrator', 'INFO', $2)`,
      [
        tenantId,
        `Updated integrations & branches for project ${existing.projectKey} (working: ${workingBranch}, protected master: ${protectedBranch}).`,
      ]
    );

    const updatedList = await listProjects(tenantId);
    return updatedList.find((p) => p.id === projectId) ?? mapProjectRow(res.rows[0], existing.repositories);
  });
}

export async function deleteProject(
  tenantId: string,
  projectIdOrKey: string
): Promise<{ deleted: boolean; id?: string; projectKey?: string; name?: string }> {
  const needle = projectIdOrKey.trim();
  if (!needle) return { deleted: false };

  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    const target = mem.projects.find(
      (p) =>
        p.tenantId === tenantId &&
        (p.id === needle || p.projectKey.toUpperCase() === needle.toUpperCase())
    );
    if (!target) return { deleted: false };

    mem.projects = mem.projects.filter((p) => p.id !== target.id);
    const removedTicketIds = new Set(
      mem.tickets
        .filter((t) => t.tenantId === tenantId && t.projectId === target.id)
        .map((t) => t.id)
    );
    mem.tickets = mem.tickets.filter((t) => !removedTicketIds.has(t.id));
    mem.approvals = mem.approvals.filter((a) => !removedTicketIds.has(a.ticketId));
    mem.agentRuns = mem.agentRuns.filter((r) => !removedTicketIds.has(r.ticketId));
    mem.contracts = mem.contracts.filter((c) => !removedTicketIds.has(c.ticketId));
    mem.transitions = mem.transitions.filter((tr) => !removedTicketIds.has(tr.ticketId));
    mem.events.unshift({
      id: `evt-${crypto.randomUUID().slice(0, 8)}`,
      tenantId,
      ticketId: null,
      ticketKey: null,
      agentId: 'Orchestrator',
      level: 'INFO',
      summary: `Project "${target.name}" (${target.projectKey}) deleted.`,
      technicalLog: null,
      createdAt: new Date().toISOString(),
    });
    return { deleted: true, id: target.id, projectKey: target.projectKey, name: target.name };
  }

  const res = await dbQuery(
    `DELETE FROM projects
     WHERE tenant_id = $1
       AND (id = $2 OR UPPER(project_key) = UPPER($2))
     RETURNING id, project_key, name`,
    [tenantId, needle]
  );
  if (res.rows.length > 0) {
    const r = res.rows[0];
    await dbQuery(
      `INSERT INTO activity_events (tenant_id, agent_id, level, summary)
       VALUES ($1, 'Orchestrator', 'INFO', $2)`,
      [tenantId, `Project "${String(r.name)}" (${String(r.project_key)}) removed from Production.`]
    ).catch(() => {});
    return {
      deleted: true,
      id: String(r.id),
      projectKey: String(r.project_key),
      name: String(r.name),
    };
  }
  return { deleted: false };
}

export async function listTickets(
  tenantId: string,
  filters?: { state?: string; risk?: string; search?: string; limit?: number }
): Promise<DbTicketRecord[]> {
  const limit = Math.min(Math.max(filters?.limit ?? 50, 1), 200);

  if (!isDatabaseConfigured()) {
    return getMemoryStore()
      .tickets.filter((t) => {
        if (t.tenantId !== tenantId) return false;
        if (filters?.state && t.state !== filters.state) return false;
        if (filters?.risk && t.risk !== filters.risk) return false;
        if (filters?.search) {
          const q = filters.search.toLowerCase();
          if (
            !t.title.toLowerCase().includes(q) &&
            !t.ticketKey.toLowerCase().includes(q) &&
            !t.description.toLowerCase().includes(q)
          ) {
            return false;
          }
        }
        return true;
      })
      .slice(0, limit);
  }

  const conditions: string[] = ['tenant_id = $1'];
  const values: unknown[] = [tenantId];

  if (filters?.state) {
    values.push(filters.state);
    conditions.push(`state = $${values.length}`);
  }
  if (filters?.risk) {
    values.push(filters.risk);
    conditions.push(`risk = $${values.length}`);
  }
  if (filters?.search) {
    values.push(`%${filters.search}%`);
    conditions.push(`(title ILIKE $${values.length} OR ticket_key ILIKE $${values.length})`);
  }

  values.push(limit);

  const res = await dbQuery(
    `SELECT * FROM tickets
     WHERE ${conditions.join(' AND ')}
     ORDER BY updated_at DESC
     LIMIT $${values.length}`,
    values
  );

  return res.rows.map((r) => mapTicketRow(r));
}

function mapAgentRunRow(r: Record<string, unknown>): DbAgentRunRecord {
  const inputTokens = Number(r.input_tokens ?? 0);
  const outputTokens = Number(r.output_tokens ?? 0);
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    ticketId: String(r.ticket_id),
    ticketKey: String(r.ticket_key),
    agentId: r.agent_id as AgentId,
    stage: r.stage as WorkflowState,
    status: r.status as DbAgentRunRecord['status'],
    model: String(r.model),
    turnsUsed: Number(r.turns_used ?? 0),
    maxTurns: Number(r.max_turns ?? 12),
    inputTokens,
    outputTokens,
    tokensUsed: inputTokens + outputTokens,
    estimatedCostUsd: Number(r.estimated_cost_usd ?? 0),
    inputSummary: String(r.input_summary ?? ''),
    outputSummary: (r.output_summary as string | null) ?? null,
    errorMessage: (r.error_message as string | null) ?? null,
    retryCount: Number(r.retry_count ?? 0),
    logs: Array.isArray(r.logs) ? (r.logs as string[]) : [],
    startedAt: new Date(String(r.started_at)).toISOString(),
    endedAt: r.ended_at ? new Date(String(r.ended_at)).toISOString() : null,
    durationMs: r.duration_ms != null ? Number(r.duration_ms) : null,
  };
}

export async function getTicketDetail(
  tenantId: string,
  idOrKey: string
): Promise<{
  ticket: DbTicketRecord;
  transitions: DbTransitionRecord[];
  contracts: DbContractRecord[];
  agentRuns: DbAgentRunRecord[];
  approvals: DbApprovalRecord[];
} | null> {
  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    const ticket = mem.tickets.find(
      (t) => t.tenantId === tenantId && (t.id === idOrKey || t.ticketKey === idOrKey)
    );
    if (!ticket) return null;
    return {
      ticket,
      transitions: mem.transitions.filter((tr) => tr.ticketId === ticket.id),
      contracts: mem.contracts.filter((c) => c.ticketId === ticket.id),
      agentRuns: mem.agentRuns.filter((r) => r.ticketId === ticket.id),
      approvals: mem.approvals.filter((a) => a.ticketId === ticket.id),
    };
  }

  const ticketRes = await dbQuery(
    `SELECT * FROM tickets WHERE tenant_id = $1 AND (id = $2 OR ticket_key = $2) LIMIT 1`,
    [tenantId, idOrKey]
  );
  if (ticketRes.rows.length === 0) return null;
  const ticket = mapTicketRow(ticketRes.rows[0]);

  const [trRes, ctRes, runRes, apRes] = await Promise.all([
    dbQuery(
      `SELECT id, ticket_id, from_state, to_state, reason, actor, idempotency_key, created_at
       FROM workflow_transitions WHERE ticket_id = $1 ORDER BY created_at ASC`,
      [ticket.id]
    ),
    dbQuery(
      `SELECT id, ticket_id, agent_id, contract_kind, version, head_sha, payload, created_at
       FROM agent_contracts WHERE ticket_id = $1 ORDER BY created_at ASC`,
      [ticket.id]
    ),
    dbQuery(
      `SELECT * FROM agent_runs WHERE ticket_id = $1 ORDER BY started_at ASC`,
      [ticket.id]
    ),
    dbQuery(
      `SELECT * FROM approvals WHERE ticket_id = $1 ORDER BY submitted_at DESC`,
      [ticket.id]
    ),
  ]);

  return {
    ticket,
    transitions: trRes.rows.map((r) => ({
      id: String(r.id),
      ticketId: String(r.ticket_id),
      fromState: (r.from_state as WorkflowState | null) ?? null,
      toState: r.to_state as WorkflowState,
      reason: String(r.reason),
      actor: String(r.actor),
      idempotencyKey: (r.idempotency_key as string | null) ?? null,
      createdAt: new Date(String(r.created_at)).toISOString(),
    })),
    contracts: ctRes.rows.map((r) => ({
      id: String(r.id),
      ticketId: String(r.ticket_id),
      agentId: r.agent_id as AgentId,
      contractKind: r.contract_kind as ContractKind,
      version: Number(r.version),
      headSha: (r.head_sha as string | null) ?? null,
      payload: r.payload,
      createdAt: new Date(String(r.created_at)).toISOString(),
    })),
    agentRuns: runRes.rows.map((r) => mapAgentRunRow(r)),
    approvals: apRes.rows.map((r) => ({
      id: String(r.id),
      tenantId: String(r.tenant_id),
      ticketId: String(r.ticket_id),
      ticketKey: String(r.ticket_key),
      ticketTitle: String(r.ticket_title),
      approvalType: r.approval_type as ApprovalType,
      risk: r.risk as RiskLevel,
      requestingAgent: String(r.requesting_agent),
      reason: String(r.reason),
      artifacts: Array.isArray(r.artifacts) ? (r.artifacts as string[]) : [],
      assignedApprover: String(r.assigned_approver),
      allowedRoles: (r.allowed_roles as UserRole[]) || ['Admin', 'Tech Lead'],
      status: r.status as DbApprovalRecord['status'],
      decidedBy: (r.decided_by as string | null) ?? null,
      decidedAt: r.decided_at ? new Date(String(r.decided_at)).toISOString() : null,
      decisionReason: (r.decision_reason as string | null) ?? null,
      submittedAt: new Date(String(r.submitted_at)).toISOString(),
    })),
  };
}

export async function createTicket(
  tenantId: string,
  actor: string,
  input: CreateTicketInput
): Promise<{ ok: true; ticket: DbTicketRecord } | { ok: false; code: string; message: string; status: number }> {
  await ensureFlexibleBranchConstraints();
  const projects = await listProjects(tenantId);
  const matchedProject =
    (input.projectId ? projects.find((p) => p.id === input.projectId) : undefined) ?? projects[0];
  const projectWorkingBranch =
    matchedProject?.integrationConfig.workingBranch?.trim() ||
    matchedProject?.repositories[0]?.defaultBranch?.trim() ||
    'develop';
  const projectProtectedBranch =
    matchedProject?.integrationConfig.protectedBranch?.trim() || 'master';

  const targetBranch = (input.targetBranch || projectWorkingBranch || 'develop').trim();
  const branchCheck = validateBranchTarget(targetBranch, {
    allowedTargetBranch: projectWorkingBranch,
    protectedBranch: projectProtectedBranch,
  });
  if (!branchCheck.allowed) {
    return {
      ok: false,
      code: 'FORBIDDEN_TARGET_BRANCH',
      message:
        branchCheck.reason ||
        `Only "${projectWorkingBranch}" branch is permitted for autonomous tickets on this project.`,
      status: 403,
    };
  }

  const category: TicketCategory = input.category ?? 'Bug fix';
  const outOfScope = OUT_OF_SCOPE_CATEGORIES.includes(category);
  const id = `tkt-${crypto.randomUUID().slice(0, 8)}`;
  const projectId = input.projectId || matchedProject?.id;
  if (!projectId) {
    return {
      ok: false,
      code: 'NO_PROJECT_CONFIGURED',
      message: 'No project configured yet. Add a GitHub project on /projects first.',
      status: 400,
    };
  }
  const keyPrefix = (matchedProject?.projectKey || 'TASK').toUpperCase().replace(/[^A-Z0-9]/g, '') || 'TASK';
  const ticketKey =
    input.ticketKey?.trim().toUpperCase() || `${keyPrefix}-${Math.floor(1100 + Math.random() * 8800)}`;
  const resolvedRepoName =
    input.repositoryName?.trim() ||
    matchedProject?.integrationConfig.githubRepo?.trim() ||
    matchedProject?.repositories[0]?.fullName?.trim() ||
    '';
  const now = new Date().toISOString();

  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    const ticket: DbTicketRecord = {
      id,
      tenantId,
      projectId,
      repositoryName: resolvedRepoName,
      ticketKey,
      title: input.title.trim(),
      description: input.description.trim(),
      category,
      priority: input.priority ?? 'Medium',
      risk: input.risk ?? 'low',
      reporter: actor,
      assignee: outOfScope ? 'Human Engineering' : 'MSP AI Pipeline',
      aiEligible: !outOfScope,
      outOfAutonomousScope: outOfScope,
      targetBranch,
      state: 'NEW',
      currentAgent: null,
      branch: null,
      headSha: null,
      pullRequestNumber: null,
      loopCount: 0,
      maxLoops: 3,
      estimatedCostUsd: 0,
      expectedBehaviour: input.expectedBehaviour?.trim() || '',
      rawAcceptanceCriteria: input.rawAcceptanceCriteria ?? [],
      relevantModules: input.relevantModules ?? [],
      escalationSummary: null,
      createdAt: now,
      updatedAt: now,
    };
    mem.tickets.unshift(ticket);
    mem.transitions.push({
      id: `tr-${crypto.randomUUID().slice(0, 8)}`,
      ticketId: id,
      fromState: null,
      toState: 'NEW',
      reason: 'Ticket created via REST API.',
      actor,
      idempotencyKey: `create:${ticketKey}:NEW`,
      createdAt: now,
    });
    mem.events.unshift({
      id: `evt-${crypto.randomUUID().slice(0, 8)}`,
      tenantId,
      ticketId: id,
      ticketKey,
      agentId: 'Orchestrator',
      level: outOfScope ? 'WARNING' : 'SUCCESS',
      summary: outOfScope
        ? `Ticket ${ticketKey} created and flagged out of autonomous scope (${category}).`
        : `Ticket ${ticketKey} created targeting ${targetBranch} branch.`,
      technicalLog: null,
      createdAt: now,
    });
    return { ok: true, ticket };
  }

  const created = await withTransaction(async (client) => {
    const res = await client.query(
      `INSERT INTO tickets (
        id, tenant_id, project_id, repository_name, ticket_key, title, description,
        category, priority, risk, reporter, assignee, ai_eligible, out_of_autonomous_scope,
        target_branch, state, expected_behaviour, raw_acceptance_criteria, relevant_modules
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10, $11, $12, $13, $14,
        $15, 'NEW', $16, $17::jsonb, $18
      )
      RETURNING *`,
      [
        id,
        tenantId,
        projectId,
        resolvedRepoName,
        ticketKey,
        input.title.trim(),
        input.description.trim(),
        category,
        input.priority ?? 'Medium',
        input.risk ?? 'low',
        actor,
        outOfScope ? 'Human Engineering' : 'MSP AI Pipeline',
        !outOfScope,
        outOfScope,
        targetBranch,
        input.expectedBehaviour?.trim() || '',
        JSON.stringify(input.rawAcceptanceCriteria ?? []),
        input.relevantModules ?? [],
      ]
    );

    await client.query(
      `INSERT INTO workflow_transitions (tenant_id, ticket_id, from_state, to_state, reason, actor, idempotency_key)
       VALUES ($1, $2, NULL, 'NEW', 'Ticket created via REST API.', $3, $4)`,
      [tenantId, id, actor, `create:${tenantId}:${ticketKey}:NEW`]
    );

    await client.query(
      `INSERT INTO activity_events (tenant_id, ticket_id, ticket_key, agent_id, level, summary)
       VALUES ($1, $2, $3, 'Orchestrator', $4, $5)`,
      [
        tenantId,
        id,
        ticketKey,
        outOfScope ? 'WARNING' : 'SUCCESS',
        outOfScope
          ? `Ticket ${ticketKey} created and flagged out of autonomous scope (${category}).`
          : `Ticket ${ticketKey} created targeting ${targetBranch} branch.`,
      ]
    );

    return mapTicketRow(res.rows[0]);
  });

  return { ok: true, ticket: created };
}

export async function deleteTicket(
  tenantId: string,
  ticketIdOrKey: string
): Promise<{ deleted: boolean }> {
  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    const before = mem.tickets.length;
    mem.tickets = mem.tickets.filter(
      (t) => !(t.tenantId === tenantId && (t.id === ticketIdOrKey || t.ticketKey === ticketIdOrKey))
    );
    return { deleted: mem.tickets.length < before };
  }

  const res = await dbQuery(
    `DELETE FROM tickets WHERE tenant_id = $1 AND (id = $2 OR ticket_key = $2) RETURNING ticket_key`,
    [tenantId, ticketIdOrKey]
  );
  if (res.rows.length > 0) {
    await dbQuery(
      `INSERT INTO activity_events (tenant_id, agent_id, level, summary)
       VALUES ($1, 'Orchestrator', 'INFO', $2)`,
      [tenantId, `Ticket ${String(res.rows[0].ticket_key)} deleted from Production.`]
    ).catch(() => {});
  }
  return { deleted: res.rows.length > 0 };
}

export async function transitionTicketState(
  tenantId: string,
  idOrKey: string,
  params: {
    toState: WorkflowState;
    reason: string;
    actor: string;
    agentId?: AgentId | null;
    idempotencyKey?: string;
  }
): Promise<
  | { ok: true; ticket: DbTicketRecord; escalated?: boolean }
  | { ok: false; code: string; message: string; status: number }
> {
  const detail = await getTicketDetail(tenantId, idOrKey);
  if (!detail) {
    return { ok: false, code: 'NOT_FOUND', message: `Ticket "${idOrKey}" not found.`, status: 404 };
  }

  const { ticket } = detail;
  if (!canTransition(ticket.state, params.toState)) {
    return {
      ok: false,
      code: 'INVALID_TRANSITION',
      message: `Transition ${ticket.state} -> ${params.toState} is forbidden by the deterministic state machine.`,
      status: 409,
    };
  }

  let nextState: WorkflowState = params.toState;
  let nextLoopCount = ticket.loopCount;
  let reason = params.reason;
  let escalated = false;

  // Enforce combined 3-loop escalation cap on return trips back to DEVELOPING
  if (
    (ticket.state === 'TESTS_FAILED' || ticket.state === 'CHANGES_REQUESTED') &&
    params.toState === 'DEVELOPING'
  ) {
    const loopCheck = checkLoopLimit({
      currentLoops: ticket.loopCount,
      maxLoops: ticket.maxLoops,
    });
    if (loopCheck.exceeded) {
      nextState = 'ESCALATED';
      reason = loopCheck.reason || 'Max 3-loop limit reached; escalated to Tech Lead.';
      escalated = true;
    } else {
      nextLoopCount = loopCheck.nextLoopCount;
    }
  }

  const now = new Date().toISOString();

  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    if (
      params.idempotencyKey &&
      mem.transitions.some((tr) => tr.idempotencyKey === params.idempotencyKey)
    ) {
      return { ok: true, ticket };
    }
    const fromState = ticket.state;
    ticket.state = nextState;
    ticket.loopCount = nextLoopCount;
    ticket.currentAgent = params.agentId ?? null;
    ticket.updatedAt = now;
    if (escalated) {
      ticket.escalationSummary = reason;
    }
    mem.transitions.push({
      id: `tr-${crypto.randomUUID().slice(0, 8)}`,
      ticketId: ticket.id,
      fromState,
      toState: nextState,
      reason,
      actor: params.actor,
      idempotencyKey: params.idempotencyKey ?? null,
      createdAt: now,
    });
    mem.events.unshift({
      id: `evt-${crypto.randomUUID().slice(0, 8)}`,
      tenantId,
      ticketId: ticket.id,
      ticketKey: ticket.ticketKey,
      agentId: params.agentId ?? 'Orchestrator',
      level: escalated ? 'WARNING' : 'INFO',
      summary: `${ticket.ticketKey}: ${fromState} -> ${nextState} (${reason})`,
      technicalLog: null,
      createdAt: now,
    });
    return { ok: true, ticket, escalated };
  }

  const updated = await withTransaction(async (client) => {
    if (params.idempotencyKey) {
      const dup = await client.query(
        `SELECT id FROM workflow_transitions WHERE idempotency_key = $1 LIMIT 1`,
        [params.idempotencyKey]
      );
      if (dup.rows.length > 0) {
        return ticket;
      }
    }

    const res = await client.query(
      `UPDATE tickets
       SET state = $1,
           loop_count = $2,
           current_agent = $3,
           escalation_summary = COALESCE($4, escalation_summary),
           completed_at = CASE WHEN $1 IN ('MERGED_TO_DEVELOP', 'STOPPED', 'REJECTED') THEN NOW() ELSE completed_at END
       WHERE id = $5 AND tenant_id = $6
       RETURNING *`,
      [
        nextState,
        nextLoopCount,
        params.agentId ?? null,
        escalated ? reason : null,
        ticket.id,
        tenantId,
      ]
    );

    await client.query(
      `INSERT INTO workflow_transitions (tenant_id, ticket_id, from_state, to_state, reason, actor, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        tenantId,
        ticket.id,
        ticket.state,
        nextState,
        reason,
        params.actor,
        params.idempotencyKey ?? null,
      ]
    );

    await client.query(
      `INSERT INTO activity_events (tenant_id, ticket_id, ticket_key, agent_id, level, summary)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        tenantId,
        ticket.id,
        ticket.ticketKey,
        params.agentId ?? 'Orchestrator',
        escalated ? 'WARNING' : 'INFO',
        `${ticket.ticketKey}: ${ticket.state} -> ${nextState} (${reason})`,
      ]
    );

    return mapTicketRow(res.rows[0]);
  });

  return { ok: true, ticket: updated, escalated };
}

export async function storeValidatedContract(
  tenantId: string,
  idOrKey: string,
  params: {
    agentId: AgentId;
    contractKind: ContractKind;
    payload: unknown;
    headSha?: string | null;
  }
): Promise<
  | { ok: true; contract: DbContractRecord }
  | { ok: false; code: string; message: string; status: number; details?: string[] }
> {
  const validation = validateContract(params.contractKind, params.payload);
  if (!validation.valid) {
    return {
      ok: false,
      code: 'SCHEMA_VALIDATION_FAILED',
      message: `Invalid ${params.contractKind} payload.`,
      status: 422,
      details: validation.errors,
    };
  }

  const detail = await getTicketDetail(tenantId, idOrKey);
  if (!detail) {
    return { ok: false, code: 'NOT_FOUND', message: `Ticket "${idOrKey}" not found.`, status: 404 };
  }

  const existingOfKind = detail.contracts.filter((c) => c.contractKind === params.contractKind);
  const nextVersion = existingOfKind.length + 1;
  const now = new Date().toISOString();

  if (!isDatabaseConfigured()) {
    const record: DbContractRecord = {
      id: `ct-${crypto.randomUUID().slice(0, 8)}`,
      ticketId: detail.ticket.id,
      agentId: params.agentId,
      contractKind: params.contractKind,
      version: nextVersion,
      headSha: params.headSha ?? detail.ticket.headSha,
      payload: validation.data,
      createdAt: now,
    };
    getMemoryStore().contracts.push(record);
    return { ok: true, contract: record };
  }

  const res = await dbQuery(
    `INSERT INTO agent_contracts (tenant_id, ticket_id, agent_id, contract_kind, version, head_sha, payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
     RETURNING id, ticket_id, agent_id, contract_kind, version, head_sha, payload, created_at`,
    [
      tenantId,
      detail.ticket.id,
      params.agentId,
      params.contractKind,
      nextVersion,
      params.headSha ?? detail.ticket.headSha,
      JSON.stringify(validation.data),
    ]
  );

  const r = res.rows[0];
  return {
    ok: true,
    contract: {
      id: String(r.id),
      ticketId: String(r.ticket_id),
      agentId: r.agent_id as AgentId,
      contractKind: r.contract_kind as ContractKind,
      version: Number(r.version),
      headSha: (r.head_sha as string | null) ?? null,
      payload: r.payload,
      createdAt: new Date(String(r.created_at)).toISOString(),
    },
  };
}

export async function listApprovals(
  tenantId: string,
  status?: string
): Promise<DbApprovalRecord[]> {
  if (!isDatabaseConfigured()) {
    return getMemoryStore().approvals.filter(
      (a) => a.tenantId === tenantId && (!status || a.status === status)
    );
  }
  const values: unknown[] = [tenantId];
  let where = 'tenant_id = $1';
  if (status) {
    values.push(status);
    where += ` AND status = $2`;
  }
  const res = await dbQuery(
    `SELECT * FROM approvals WHERE ${where} ORDER BY submitted_at DESC LIMIT 100`,
    values
  );
  return res.rows.map((r) => ({
    id: String(r.id),
    tenantId: String(r.tenant_id),
    ticketId: String(r.ticket_id),
    ticketKey: String(r.ticket_key),
    ticketTitle: String(r.ticket_title),
    approvalType: r.approval_type as ApprovalType,
    risk: r.risk as RiskLevel,
    requestingAgent: String(r.requesting_agent),
    reason: String(r.reason),
    artifacts: Array.isArray(r.artifacts) ? (r.artifacts as string[]) : [],
    assignedApprover: String(r.assigned_approver),
    allowedRoles: (r.allowed_roles as UserRole[]) || ['Admin', 'Tech Lead'],
    status: r.status as DbApprovalRecord['status'],
    decidedBy: (r.decided_by as string | null) ?? null,
    decidedAt: r.decided_at ? new Date(String(r.decided_at)).toISOString() : null,
    decisionReason: (r.decision_reason as string | null) ?? null,
    submittedAt: new Date(String(r.submitted_at)).toISOString(),
  }));
}

export async function createApprovalRecord(
  tenantId: string,
  params: {
    ticketId: string;
    ticketKey: string;
    ticketTitle: string;
    approvalType: ApprovalType;
    risk: RiskLevel;
    requestingAgent: string;
    reason: string;
    artifacts?: string[];
    assignedApprover?: string;
    allowedRoles?: UserRole[];
  }
): Promise<DbApprovalRecord> {
  const id = `apr-${crypto.randomUUID().slice(0, 8)}`;
  const artifacts = params.artifacts ?? [];
  const assignedApprover = params.assignedApprover ?? 'Tech Lead / Admin';
  const allowedRoles: UserRole[] = params.allowedRoles ?? ['Admin', 'Tech Lead'];
  const now = new Date().toISOString();

  if (!isDatabaseConfigured()) {
    const record: DbApprovalRecord = {
      id,
      tenantId,
      ticketId: params.ticketId,
      ticketKey: params.ticketKey,
      ticketTitle: params.ticketTitle,
      approvalType: params.approvalType,
      risk: params.risk,
      requestingAgent: params.requestingAgent,
      reason: params.reason,
      artifacts,
      assignedApprover,
      allowedRoles,
      status: 'Pending',
      decidedBy: null,
      decidedAt: null,
      decisionReason: null,
      submittedAt: now,
    };
    getMemoryStore().approvals.unshift(record);
    return record;
  }

  const res = await dbQuery(
    `INSERT INTO approvals (
      id, tenant_id, ticket_id, ticket_key, ticket_title, approval_type,
      risk, requesting_agent, reason, artifacts, assigned_approver, allowed_roles, status
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'Pending')
    RETURNING *`,
    [
      id,
      tenantId,
      params.ticketId,
      params.ticketKey,
      params.ticketTitle,
      params.approvalType,
      params.risk,
      params.requestingAgent,
      params.reason,
      artifacts,
      assignedApprover,
      allowedRoles,
    ]
  );

  const r = res.rows[0];
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    ticketId: String(r.ticket_id),
    ticketKey: String(r.ticket_key),
    ticketTitle: String(r.ticket_title),
    approvalType: r.approval_type as ApprovalType,
    risk: r.risk as RiskLevel,
    requestingAgent: String(r.requesting_agent),
    reason: String(r.reason),
    artifacts: Array.isArray(r.artifacts) ? (r.artifacts as string[]) : [],
    assignedApprover: String(r.assigned_approver),
    allowedRoles: (r.allowed_roles as UserRole[]) || allowedRoles,
    status: r.status as DbApprovalRecord['status'],
    decidedBy: null,
    decidedAt: null,
    decisionReason: null,
    submittedAt: new Date(String(r.submitted_at)).toISOString(),
  };
}

export async function decideApprovalRecord(
  tenantId: string,
  approvalId: string,
  params: {
    decision: 'Approved' | 'Rejected' | 'Info Requested';
    reason: string;
    actor: string;
    role: UserRole;
  }
): Promise<
  | { ok: true; approval: DbApprovalRecord }
  | { ok: false; code: string; message: string; status: number }
> {
  const existing = (await listApprovals(tenantId)).find((a) => a.id === approvalId);
  if (!existing) {
    return { ok: false, code: 'NOT_FOUND', message: `Approval "${approvalId}" not found.`, status: 404 };
  }
  if (!existing.allowedRoles.includes(params.role)) {
    return {
      ok: false,
      code: 'FORBIDDEN_ROLE',
      message: `Role "${params.role}" is not authorized for "${existing.approvalType}". Allowed: ${existing.allowedRoles.join(', ')}.`,
      status: 403,
    };
  }

  const now = new Date().toISOString();
  let updatedApproval: DbApprovalRecord;

  if (!isDatabaseConfigured()) {
    existing.status = params.decision;
    existing.decidedBy = params.actor;
    existing.decidedAt = now;
    existing.decisionReason = params.reason;
    updatedApproval = existing;
  } else {
    const res = await dbQuery(
      `UPDATE approvals
       SET status = $1, decided_by = $2, decided_at = NOW(), decision_reason = $3
       WHERE id = $4 AND tenant_id = $5
       RETURNING *`,
      [params.decision, params.actor, params.reason, approvalId, tenantId]
    );
    const r = res.rows[0];
    updatedApproval = {
      ...existing,
      status: r.status as DbApprovalRecord['status'],
      decidedBy: String(r.decided_by),
      decidedAt: new Date(String(r.decided_at)).toISOString(),
      decisionReason: String(r.decision_reason),
    };
  }

  await logActivityEvent(tenantId, {
    ticketId: existing.ticketId,
    ticketKey: existing.ticketKey,
    agentId: 'Human',
    level: params.decision === 'Approved' ? 'SUCCESS' : params.decision === 'Rejected' ? 'WARNING' : 'INFO',
    summary: `${existing.ticketKey}: ${existing.approvalType} ${params.decision} by ${params.actor} (${params.reason})`,
  });

  // Automatically advance or reject the linked ticket when applicable
  const detail = await getTicketDetail(tenantId, existing.ticketId);
  if (detail) {
    const { ticket } = detail;
    if (
      params.decision === 'Approved' &&
      existing.approvalType === 'High-risk specification approval' &&
      ticket.state === 'SPEC_APPROVAL'
    ) {
      await transitionTicketState(tenantId, ticket.id, {
        toState: 'READY_FOR_DEV',
        reason: `Spec approved by ${params.actor}: ${params.reason}`,
        actor: params.actor,
        agentId: null,
      });
    } else if (
      params.decision === 'Approved' &&
      existing.approvalType === 'Escalation decision' &&
      ticket.state === 'ESCALATED'
    ) {
      await transitionTicketState(tenantId, ticket.id, {
        toState: 'DEVELOPING',
        reason: `Escalation resolved by ${params.actor}: ${params.reason}`,
        actor: params.actor,
        agentId: 'A2',
      });
    } else if (
      params.decision === 'Rejected' &&
      ['SPEC_APPROVAL', 'ANALYZING', 'NEEDS_INFO'].includes(ticket.state)
    ) {
      await transitionTicketState(tenantId, ticket.id, {
        toState: 'REJECTED',
        reason: `Rejected by ${params.actor}: ${params.reason}`,
        actor: params.actor,
        agentId: null,
      });
    }
  }

  return { ok: true, approval: updatedApproval };
}

export async function listAgentRuns(
  tenantId: string,
  limit = 100
): Promise<DbAgentRunRecord[]> {
  const safeLimit = Math.min(Math.max(limit, 1), 200);
  if (!isDatabaseConfigured()) {
    return getMemoryStore()
      .agentRuns.filter((r) => r.tenantId === tenantId)
      .slice(0, safeLimit);
  }
  const res = await dbQuery(
    `SELECT * FROM agent_runs WHERE tenant_id = $1 ORDER BY started_at DESC LIMIT $2`,
    [tenantId, safeLimit]
  );
  return res.rows.map((r) => mapAgentRunRow(r));
}

export async function listTransitionsForTenant(
  tenantId: string,
  limit = 500
): Promise<DbTransitionRecord[]> {
  if (!isDatabaseConfigured()) {
    return getMemoryStore().transitions.slice(0, limit);
  }
  const res = await dbQuery(
    `SELECT id, ticket_id, from_state, to_state, reason, actor, idempotency_key, created_at
     FROM workflow_transitions
     WHERE tenant_id = $1
     ORDER BY created_at ASC
     LIMIT $2`,
    [tenantId, limit]
  );
  return res.rows.map((r) => ({
    id: String(r.id),
    ticketId: String(r.ticket_id),
    fromState: (r.from_state as WorkflowState | null) ?? null,
    toState: r.to_state as WorkflowState,
    reason: String(r.reason),
    actor: String(r.actor),
    idempotencyKey: (r.idempotency_key as string | null) ?? null,
    createdAt: new Date(String(r.created_at)).toISOString(),
  }));
}

export async function listContractsForTenant(
  tenantId: string,
  limit = 500
): Promise<DbContractRecord[]> {
  if (!isDatabaseConfigured()) {
    return getMemoryStore().contracts.slice(0, limit);
  }
  const res = await dbQuery(
    `SELECT id, ticket_id, agent_id, contract_kind, version, head_sha, payload, created_at
     FROM agent_contracts
     WHERE tenant_id = $1
     ORDER BY created_at ASC
     LIMIT $2`,
    [tenantId, limit]
  );
  return res.rows.map((r) => ({
    id: String(r.id),
    ticketId: String(r.ticket_id),
    agentId: r.agent_id as AgentId,
    contractKind: r.contract_kind as ContractKind,
    version: Number(r.version),
    headSha: (r.head_sha as string | null) ?? null,
    payload: r.payload,
    createdAt: new Date(String(r.created_at)).toISOString(),
  }));
}

export async function recordAgentRun(
  tenantId: string,
  params: {
    ticketId: string;
    ticketKey: string;
    agentId: AgentId;
    stage: WorkflowState;
    status: DbAgentRunRecord['status'];
    model: string;
    turnsUsed?: number;
    maxTurns?: number;
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
    inputSummary: string;
    outputSummary?: string | null;
    errorMessage?: string | null;
    logs?: string[];
    durationMs?: number;
  }
): Promise<DbAgentRunRecord> {
  const id = `run-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const durationMs = params.durationMs ?? 0;
  const startedAt = new Date(Date.now() - durationMs).toISOString();
  const logs = params.logs ?? [];
  const cost = Number(params.estimatedCostUsd.toFixed(4));

  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    const record: DbAgentRunRecord = {
      id,
      tenantId,
      ticketId: params.ticketId,
      ticketKey: params.ticketKey,
      agentId: params.agentId,
      stage: params.stage,
      status: params.status,
      model: params.model,
      turnsUsed: params.turnsUsed ?? 1,
      maxTurns: params.maxTurns ?? 12,
      inputTokens: params.inputTokens,
      outputTokens: params.outputTokens,
      tokensUsed: params.inputTokens + params.outputTokens,
      estimatedCostUsd: cost,
      inputSummary: params.inputSummary,
      outputSummary: params.outputSummary ?? null,
      errorMessage: params.errorMessage ?? null,
      retryCount: 0,
      logs,
      startedAt,
      endedAt: now,
      durationMs,
    };
    mem.agentRuns.unshift(record);
    mem.monthlySpendUsd = Number((mem.monthlySpendUsd + cost).toFixed(4));
    const t = mem.tickets.find((x) => x.id === params.ticketId);
    if (t) t.estimatedCostUsd = Number((t.estimatedCostUsd + cost).toFixed(4));
    return record;
  }

  return withTransaction(async (client) => {
    const res = await client.query(
      `INSERT INTO agent_runs (
        id, tenant_id, ticket_id, ticket_key, agent_id, stage, status, model,
        turns_used, max_turns, input_tokens, output_tokens, estimated_cost_usd,
        input_summary, output_summary, error_message, logs, started_at, ended_at, duration_ms
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8,
        $9, $10, $11, $12, $13,
        $14, $15, $16, $17::jsonb, $18::timestamptz, NOW(), $19
      )
      RETURNING *`,
      [
        id,
        tenantId,
        params.ticketId,
        params.ticketKey,
        params.agentId,
        params.stage,
        params.status,
        params.model,
        params.turnsUsed ?? 1,
        params.maxTurns ?? 12,
        params.inputTokens,
        params.outputTokens,
        cost,
        params.inputSummary,
        params.outputSummary ?? null,
        params.errorMessage ?? null,
        JSON.stringify(logs),
        startedAt,
        durationMs,
      ]
    );

    if (cost > 0) {
      await client.query(
        `UPDATE tickets SET estimated_cost_usd = estimated_cost_usd + $1 WHERE id = $2 AND tenant_id = $3`,
        [cost, params.ticketId, tenantId]
      );
      await client.query(
        `UPDATE tenants SET current_month_spend_usd = current_month_spend_usd + $1 WHERE id = $2`,
        [cost, tenantId]
      );
    }

    return mapAgentRunRow(res.rows[0]);
  });
}

export async function updateTicketExecutionFields(
  tenantId: string,
  ticketId: string,
  updates: {
    branch?: string | null;
    headSha?: string | null;
    pullRequestNumber?: number | null;
    escalationSummary?: string | null;
  }
): Promise<void> {
  if (!isDatabaseConfigured()) {
    const t = getMemoryStore().tickets.find((x) => x.tenantId === tenantId && x.id === ticketId);
    if (!t) return;
    if (updates.branch !== undefined) t.branch = updates.branch;
    if (updates.headSha !== undefined) t.headSha = updates.headSha;
    if (updates.pullRequestNumber !== undefined) t.pullRequestNumber = updates.pullRequestNumber;
    if (updates.escalationSummary !== undefined) t.escalationSummary = updates.escalationSummary;
    return;
  }

  await dbQuery(
    `UPDATE tickets
     SET branch = COALESCE($1, branch),
         head_sha = COALESCE($2, head_sha),
         pull_request_number = COALESCE($3, pull_request_number),
         escalation_summary = COALESCE($4, escalation_summary)
     WHERE id = $5 AND tenant_id = $6`,
    [
      updates.branch ?? null,
      updates.headSha ?? null,
      updates.pullRequestNumber ?? null,
      updates.escalationSummary ?? null,
      ticketId,
      tenantId,
    ]
  );
}

export async function logActivityEvent(
  tenantId: string,
  params: {
    ticketId?: string | null;
    ticketKey?: string | null;
    agentId?: string | null;
    level: EventLevel;
    summary: string;
    technicalLog?: string | null;
  }
): Promise<void> {
  if (!isDatabaseConfigured()) {
    getMemoryStore().events.unshift({
      id: `evt-${crypto.randomUUID().slice(0, 8)}`,
      tenantId,
      ticketId: params.ticketId ?? null,
      ticketKey: params.ticketKey ?? null,
      agentId: params.agentId ?? 'Orchestrator',
      level: params.level,
      summary: params.summary,
      technicalLog: params.technicalLog ?? null,
      createdAt: new Date().toISOString(),
    });
    return;
  }
  await dbQuery(
    `INSERT INTO activity_events (tenant_id, ticket_id, ticket_key, agent_id, level, summary, technical_log)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      tenantId,
      params.ticketId ?? null,
      params.ticketKey ?? null,
      params.agentId ?? 'Orchestrator',
      params.level,
      params.summary,
      params.technicalLog ?? null,
    ]
  );
}

export async function listAuditEvents(
  tenantId: string,
  limit = 50
): Promise<DbAuditEventRecord[]> {
  const safeLimit = Math.min(Math.max(limit, 1), 200);
  if (!isDatabaseConfigured()) {
    return getMemoryStore()
      .events.filter((e) => e.tenantId === tenantId)
      .slice(0, safeLimit);
  }
  const res = await dbQuery(
    `SELECT id, tenant_id, ticket_id, ticket_key, agent_id, level, summary, technical_log, created_at
     FROM activity_events
     WHERE tenant_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [tenantId, safeLimit]
  );
  return res.rows.map((r) => ({
    id: String(r.id),
    tenantId: String(r.tenant_id),
    ticketId: (r.ticket_id as string | null) ?? null,
    ticketKey: (r.ticket_key as string | null) ?? null,
    agentId: (r.agent_id as string | null) ?? null,
    level: r.level as EventLevel,
    summary: String(r.summary),
    technicalLog: (r.technical_log as string | null) ?? null,
    createdAt: new Date(String(r.created_at)).toISOString(),
  }));
}

/**
 * Durable PostgreSQL webhook deduplication (falls back cleanly when DATABASE_URL is unset).
 */
export async function recordWebhookDeliveryDurable(params: {
  deliveryKey: string;
  source: 'jira' | 'github' | 'linear' | 'ado' | 'slack';
  eventType: string;
  decision: string;
  rawBody: string;
}): Promise<{ duplicate: boolean; persistedToDb: boolean }> {
  if (!isDatabaseConfigured()) {
    return { duplicate: false, persistedToDb: false };
  }
  const payloadHash = crypto.createHash('sha256').update(params.rawBody, 'utf8').digest('hex');
  try {
    const res = await dbQuery(
      `INSERT INTO webhook_deliveries (delivery_key, source, event_type, decision, payload_hash)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (delivery_key) DO NOTHING
       RETURNING delivery_key`,
      [params.deliveryKey, params.source, params.eventType, params.decision, payloadHash]
    );
    return { duplicate: res.rows.length === 0, persistedToDb: true };
  } catch (err) {
    console.warn('[msp-db] Durable webhook dedup skipped:', err instanceof Error ? err.message : err);
    return { duplicate: false, persistedToDb: false };
  }
}
