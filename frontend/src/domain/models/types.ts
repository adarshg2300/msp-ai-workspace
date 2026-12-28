import type {
  ImplementationReport,
  MergeResult,
  RequirementSpec,
  ReviewReport,
  TestReport,
} from '@/domain/contracts/schemas';

export type WorkflowState =
  | 'NEW'
  | 'ANALYZING'
  | 'NEEDS_INFO'
  | 'SPEC_APPROVAL'
  | 'READY_FOR_DEV'
  | 'DEVELOPING'
  | 'CI'
  | 'TESTING'
  | 'TESTS_FAILED'
  | 'IN_REVIEW'
  | 'CHANGES_REQUESTED'
  | 'VERIFIED'
  | 'MERGING'
  | 'MERGED_TO_DEVELOP'
  | 'ESCALATED'
  | 'STALLED'
  | 'STOPPED'
  | 'REJECTED';

export type AgentId = 'A1' | 'A2' | 'A3' | 'A4' | 'A5';

export type AgentStatus =
  | 'Idle'
  | 'Queued'
  | 'Running'
  | 'Waiting'
  | 'Completed'
  | 'Failed'
  | 'Escalated'
  | 'Cancelled';

export type UserRole = 'Admin' | 'Tech Lead' | 'Developer' | 'QA' | 'Viewer';

export type RiskLevel = 'low' | 'medium' | 'high';

export type PriorityLevel = 'Low' | 'Medium' | 'High' | 'Critical';

export type TicketCategory =
  | 'Bug fix'
  | 'Small feature'
  | 'UI improvement'
  | 'API change'
  | 'Performance improvement'
  | 'Security-related task'
  | 'Documentation task'
  | 'Database migration'
  | 'Infrastructure change'
  | 'Production deployment'
  | 'Incident response';

export const AUTONOMOUS_ELIGIBLE_CATEGORIES: TicketCategory[] = [
  'Bug fix',
  'Small feature',
  'UI improvement',
  'API change',
  'Performance improvement',
  'Security-related task',
  'Documentation task',
];

export const OUT_OF_SCOPE_CATEGORIES: TicketCategory[] = [
  'Database migration',
  'Infrastructure change',
  'Production deployment',
  'Incident response',
];

export type DemoScenarioId =
  | 'happy_path'
  | 'clarification_required'
  | 'high_risk_feature'
  | 'testing_failure_recovery'
  | 'review_changes_requested'
  | 'max_loop_reached'
  | 'merge_gate_failure'
  | 'integration_failure'
  | 'flaky_test'
  | 'prompt_injection';

export type IntegrationConnectionState =
  | 'Connected'
  | 'Connected (demo)'
  | 'Not connected'
  | 'Authentication required'
  | 'Connection expired'
  | 'Connection error';

export interface Tenant {
  id: string;
  name: string;
  namespace: string;
  vaultPath: string;
  dbSchema: string;
  s3Prefix: string;
  region: string;
}

export interface ProjectReadiness {
  rootClaudeMd: boolean;
  moduleDocs: boolean;
  architectureDocs: boolean;
  adrs: boolean;
  businessRules: boolean;
  testingGuide: boolean;
  gitBranchProtection: boolean;
  agentPermissions: boolean;
}

export type RepositoryRole = 'web' | 'mobile' | 'backend' | 'shared' | 'infra' | 'other';

export interface Repository {
  id: string;
  name: string;
  fullName: string;
  /** Logical layer/role inside a multi-repo project (web, mobile, backend, shared, infra, other) */
  role?: RepositoryRole;
  /** Human-readable display label (e.g. "Customer Web App", "iOS & Android", "Core API") */
  label?: string;
  /** Per-repo Git host provider (inherits project default when omitted) */
  gitProvider?: GitProviderChoice;
  /** Per-repo GitLab base URL override for self-hosted/GitLab.com repos */
  gitlabBaseUrl?: string;
  /** Read-only indicator that a per-repo encrypted PAT override is stored */
  hasTokenOverride?: boolean;
  /** Read-only masked suffix for per-repo PAT override */
  tokenOverrideMask?: string;
  /** Jira components / labels / keywords used for deterministic ticket routing */
  routingTags?: string[];
  /** Repo-specific tech stack (e.g. ["Flutter", "Dart"] vs ["Node.js", "PostgreSQL"]) */
  techStack?: string[];
  /** Repo-specific test command (e.g. "npm test", "flutter test", "pytest") */
  testCommand?: string;
  /** Short repo scope description to help A1 verify ticket-to-repo alignment */
  description?: string;
  /** Marks primary/default repository (used for UI summaries; never overrides ambiguity gate) */
  isDefault?: boolean;
  /** Soft-archive flag; archived repos remain visible on historical tickets but cannot receive new tickets */
  isActive?: boolean;
  defaultBranch: string;
  protectedBranches: string[];
  connectionState: IntegrationConnectionState;
  lastSyncedAt: string;
  activeModuleLocks: Array<{
    module: string;
    ticketKey: string;
    expiresAt: string;
  }>;
}

export interface RepositoryInput {
  id?: string;
  fullName: string;
  name?: string;
  role?: RepositoryRole;
  label?: string;
  gitProvider?: GitProviderChoice;
  gitlabBaseUrl?: string;
  /** Write-only optional per-repo PAT override (AES-256-GCM encrypted at rest) */
  gitToken?: string;
  clearGitToken?: boolean;
  workingBranch?: string;
  protectedBranch?: string;
  routingTags?: string[];
  techStack?: string[];
  testCommand?: string;
  description?: string;
  isDefault?: boolean;
  isActive?: boolean;
}

export type AiProviderChoice = 'gemini' | 'groq' | 'anthropic';

export interface ProjectAiKeyProfile {
  /** Stable unique ID (e.g. "llm-1a2b3c4d") */
  id: string;
  /** User-friendly label (e.g. "Gemini Primary", "Groq Backup", "Claude Pro") */
  label: string;
  /** LLM provider for this key */
  provider: AiProviderChoice;
  /** Optional custom model slug for this key/profile */
  model?: string;
  /** Write-only on create/update; NEVER returned raw in read/list/status responses */
  apiKey?: string;
  /** Read-only indicator that an encrypted key is stored */
  hasApiKey?: boolean;
  /** Read-only masked suffix (e.g. "••••4k9z") */
  apiKeyMask?: string;
}

export type GitProviderChoice = 'github' | 'gitlab';

export interface ProjectIntegrationConfig {
  /** Git host provider for this project (default: 'github') */
  gitProvider?: GitProviderChoice;
  /** GitLab base URL for GitLab.com or self-hosted instances (e.g. https://gitlab.com) */
  gitlabBaseUrl?: string;
  githubRepo: string;
  /** Write-only / on-demand reveal; never returned raw in read/status list responses */
  githubWebhookSecret?: string;
  hasGithubWebhookSecret?: boolean;
  githubWebhookSecretMask?: string;
  rotateGithubWebhookSecret?: boolean;
  /** Write-only on create/update; never returned raw in read responses */
  githubToken?: string;
  hasGithubToken?: boolean;
  githubTokenMask?: string;
  clearGithubToken?: boolean;

  jiraSiteUrl: string;
  jiraProjectKey: string;
  /** Write-only / on-demand reveal; never returned raw in read/status list responses */
  jiraWebhookSecret?: string;
  hasJiraWebhookSecret?: boolean;
  jiraWebhookSecretMask?: string;
  rotateJiraWebhookSecret?: boolean;
  jiraEmail?: string;
  /** Write-only on create/update; never returned raw in read responses */
  jiraApiToken?: string;
  hasJiraApiToken?: boolean;
  jiraApiTokenMask?: string;
  clearJiraApiToken?: boolean;

  aiProvider: 'inherit' | 'none' | 'gemini' | 'groq' | 'anthropic';
  aiModel?: string;
  /** Write-only on create/update; never returned raw in read responses */
  aiApiKey?: string;
  hasAiApiKey?: boolean;
  aiApiKeyMask?: string;
  clearAiApiKey?: boolean;

  /** Multiple per-project LLM API keys/profiles (write-only apiKey, AES-256-GCM encrypted at rest) */
  aiApiKeys?: ProjectAiKeyProfile[];
  /** ID of the currently active LLM key profile from aiApiKeys (empty = inherit/legacy mode) */
  activeAiKeyId?: string;
  /** When true, automatically fall back to remaining saved LLM keys if active key fails */
  aiAutoFallback?: boolean;

  /** Selected working/target branch where AI creates feature branches from and opens/merges PRs into (default: 'develop'). */
  workingBranch?: string;
  /** Selected master/production protected branch that AI agents must NEVER target directly (default: 'master'). */
  protectedBranch?: string;
}

export interface Project {
  id: string;
  tenantId: string;
  key: string;
  name: string;
  description: string;
  techStack: string[];
  ticketSystem: 'Jira' | 'Azure DevOps' | 'Linear';
  ticketSystemState: IntegrationConnectionState;
  repositories: Repository[];
  readiness: ProjectReadiness;
  workflowSettings: {
    autoMergeToDevelop: boolean;
    maxParallelTickets: number;
    diffBudgetFiles: number;
    diffBudgetLines: number;
    coverageThreshold: number;
    shadowMode: boolean;
  };
  integrationConfig?: ProjectIntegrationConfig;
  contextPreview?: {
    claudeMd: string;
    architectureSummary: string;
    businessRules: string;
    testingGuide: string;
    lessonsLearned: string;
  };
  environment?: AppMode;
}

export interface WorkflowTransition {
  id: string;
  from: WorkflowState | null;
  to: WorkflowState;
  reason: string;
  actor: string;
  timestamp: string;
  idempotencyKey?: string;
}

export interface AgentRunRecord {
  id: string;
  ticketId: string;
  ticketKey: string;
  agentId: AgentId;
  stage: WorkflowState;
  status: AgentStatus;
  model: string;
  startedAt: string;
  endedAt?: string;
  durationMs?: number;
  turnsUsed: number;
  maxTurns: number;
  tokensUsed: number;
  estimatedCostUsd: number;
  inputSummary: string;
  outputSummary?: string;
  error?: string;
  retryCount: number;
  logs: string[];
}

export type ApprovalType =
  | 'High-risk specification approval'
  | 'QA sign-off'
  | 'Human code-review sign-off'
  | 'Escalation decision'
  | 'Release approval (develop -> master)';

export interface ApprovalRequest {
  id: string;
  tenantId: string;
  environment?: AppMode;
  ticketId: string;
  ticketKey: string;
  ticketTitle: string;
  type: ApprovalType;
  risk: RiskLevel;
  requestingAgent: AgentId | 'Orchestrator';
  reason: string;
  artifacts: string[];
  submittedAt: string;
  assignedApprover: string;
  allowedRoles: UserRole[];
  status: 'Pending' | 'Approved' | 'Rejected' | 'Info Requested';
  decidedBy?: string;
  decidedAt?: string;
  decisionReason?: string;
}

export type EventLevel = 'INFO' | 'SUCCESS' | 'WARNING' | 'ERROR' | 'BLOCKED';

export interface ActivityEvent {
  id: string;
  tenantId: string;
  environment?: AppMode;
  ticketId?: string;
  ticketKey?: string;
  agentId?: AgentId | 'Orchestrator' | 'Security' | 'Human';
  level: EventLevel;
  timestamp: string;
  summary: string;
  technicalLog?: string;
  artifactRef?: string;
  idempotencyKey?: string;
}

export interface Ticket {
  id: string;
  tenantId: string;
  environment?: AppMode;
  key: string;
  title: string;
  description: string;
  category: TicketCategory;
  projectId: string;
  repositoryId: string;
  repositoryName: string;
  priority: PriorityLevel;
  risk: RiskLevel;
  reporter: string;
  assignee: string;
  aiEligible: boolean;
  outOfAutonomousScope: boolean;
  targetBranch: string;
  scenarioId: DemoScenarioId;
  state: WorkflowState;
  currentAgent: AgentId | null;
  branch?: string;
  headSha?: string;
  pullRequestNumber?: number;
  pullRequestStatus?: 'Draft' | 'Open' | 'Merged' | 'Closed';
  loopCount: number;
  maxLoops: number;
  blockedBy?: string[];
  expectedBehaviour: string;
  rawAcceptanceCriteria: string[];
  relevantModules: string[];
  technicalNotes?: string;
  referenceLinks: string[];
  attachments: Array<{ name: string; type: string; sizeKb: number }>;
  requirementSpecs: RequirementSpec[];
  implementationReports: ImplementationReport[];
  testReports: TestReport[];
  reviewReports: ReviewReport[];
  mergeResults: MergeResult[];
  transitions: WorkflowTransition[];
  agentRuns: AgentRunRecord[];
  estimatedCostUsd: number;
  createdAt: string;
  updatedAt: string;
  startedAt: string;
  completedAt?: string;
  stalledWarningSent?: boolean;
  escalationSummary?: string;
  simulationStepIndex: number;
  ciStatus?: 'Pending' | 'Running' | 'Passed' | 'Failed';
  retryAttempts?: number;
}

export interface IntegrationItem {
  id: string;
  name: string;
  category: 'Ticket System' | 'Git Host' | 'Notifications' | 'AI Runtime' | 'Security & Storage';
  connectionState: IntegrationConnectionState;
  permissions: string[];
  webhookHealth: 'Healthy (simulated)' | 'Degraded (simulated)' | 'Disconnected' | 'Not applicable';
  lastSyncAt: string;
  configValid: boolean;
  errorMessage?: string;
  adapterInterface: string;
  description: string;
}

export interface BudgetConfig {
  monthlyTenantLimitUsd: number;
  perTicketLimitUsd: number;
  perStageLimitUsd: number;
  perAgentTokenBudget: Record<AgentId, number>;
  warningThreshold50: number;
  warningThreshold80: number;
  hardStopEnabled: boolean;
  currentMonthlySpendUsd: number;
  budgetHardStopped: boolean;
}

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  tenantIds: string[];
  active: boolean;
}

export interface WorkspaceSettings {
  workspaceName: string;
  organization: string;
  timezone: string;
  defaultProjectId: string;
  agentSettings: Record<
    AgentId,
    {
      enabled: boolean;
      model: string;
      maxTurns: number;
      retryAttempts: number;
    }
  >;
  workflowSettings: {
    loopLimit: number;
    clarificationReminderHours: number;
    clarificationTimeoutHours: number;
    highRiskRequiresApproval: boolean;
    allowedCategories: TicketCategory[];
    maxParallelTickets: number;
    protectedBranches: string[];
  };
  securitySettings: {
    gitBranchProtectionActive: boolean;
    tenantIsolationEnforced: boolean;
    vaultSecretInjectionActive: boolean;
    auditRetentionDays: number;
    globalKillSwitch: boolean;
  };
}

export interface SimulationSession {
  activeTicketId: string | null;
  scenarioId: DemoScenarioId;
  mode: 'step' | 'auto';
  playbackState: 'idle' | 'running' | 'paused' | 'waiting_human' | 'completed' | 'stopped';
  speedMs: number;
  lastError?: string;
}

export interface ToastNotification {
  id: string;
  level: EventLevel;
  title: string;
  message: string;
  createdAt: string;
}

export type AppMode = 'demo' | 'prod';

export interface ProdConnectionConfig {
  claudeProvider: 'Anthropic API' | 'AWS Bedrock' | 'Google Vertex AI';
  claudeKeyConfigured: boolean;
  claudeKeyMasked: string;
  githubOrg: string;
  githubRepo: string;
  githubAppsInstalled: boolean;
  masterProtectionVerified: boolean;
  jiraSiteUrl: string;
  jiraProjectKey: string;
  jiraWebhookConfigured: boolean;
  slackConnected: boolean;
}

export interface ProdLiveSnapshot {
  loaded: boolean;
  build?: {
    version: string;
    commit: string | null;
    shortCommit: string | null;
    branch: string | null;
    startedAt: string | null;
  };
  database: {
    mode: string;
    connected: boolean;
    latencyMs: number | null;
  };
  ai: {
    provider: string;
    model: string;
    configured: boolean;
    agentModels: Record<AgentId, string>;
  };
  github: {
    org: string;
    repo: string;
    connected: boolean;
    webhookConfigured: boolean;
  };
  jira: {
    siteUrl: string;
    connected: boolean;
    webhookConfigured: boolean;
    autoSync?: {
      enabled: boolean;
      intervalMs: number;
      syncing: boolean;
      lastSyncedAt: string | null;
      lastImportedCount: number;
      lastScanned: number;
      lastError: string | null;
    };
  };
  security?: {
    encryptionAlgorithm: 'AES-256-GCM';
    encryptionConfigured: boolean;
    encryptionSource: 'MSP_ENCRYPTION_KEY' | 'MSP_API_KEY' | 'ephemeral';
    usingWeakDefaultKey: boolean;
    apiKeyConfigured: boolean;
  };
  budget: {
    monthlyBudgetUsd: number;
    perTicketLimitUsd: number;
    perStageLimitUsd: number;
    currentMonthSpendUsd: number;
    remainingUsd: number;
    utilizationPct: number;
    budgetHardStop: boolean;
    hardStopped: boolean;
    globalKillSwitch: boolean;
  } | null;
}

export interface WorkspaceState {
  version: number;
  appMode: AppMode;
  appModeExplicit?: boolean;
  prodConfig: ProdConnectionConfig;
  tenants: Tenant[];
  activeTenantId: string;
  currentUserRole: UserRole;
  currentUserName: string;
  users: UserProfile[];
  projects: Project[];
  tickets: Ticket[];
  approvals: ApprovalRequest[];
  events: ActivityEvent[];
  integrations: IntegrationItem[];
  budget: BudgetConfig;
  settings: WorkspaceSettings;
  simulation: SimulationSession;
  processedIdempotencyKeys: string[];
}
