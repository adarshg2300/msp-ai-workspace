import crypto from 'node:crypto';
import type { ContractKind } from '@/domain/contracts/schemas';
import { validateContract } from '@/domain/contracts/schemas';
import type {
  AgentId,
  AiProviderChoice,
  ApprovalType,
  EventLevel,
  GitProviderChoice,
  PriorityLevel,
  ProjectAiKeyProfile,
  ProjectIntegrationConfig,
  RepositoryInput,
  RepositoryRole,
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
import { normalizeGithubRepoSlug } from '@/server/github/gitExecutor';
import {
  isLikelyGitlabUrl,
  normalizeGitlabBaseUrl,
  normalizeGitlabRepoSlug,
  resolveGitlabBaseUrl,
} from '@/server/gitlab/gitlabExecutor';
import {
  decryptSecret,
  encryptSecret,
  generateRandomSecret,
  isMaskedSecretPlaceholder,
  maskSecret,
  validateExternalHttpsUrl,
} from '@/server/security/secretVault';
import { resetProjectMemoryForTest } from '@/server/ai/projectMemory';
import {
  getActiveRepositories,
  getRepoPrimaryProtectedBranch,
  normalizeRepoIdentifier,
  resolveTicketRepository,
} from '@/server/workflow/repoRouter';

interface StoredProjectAiKey {
  id: string;
  label: string;
  provider: AiProviderChoice;
  model: string;
  apiKey?: string;
}

export interface DecryptedProjectAiKey {
  id: string;
  label: string;
  provider: AiProviderChoice;
  model: string;
  apiKey: string;
}

interface StoredProjectIntegration {
  gitProvider?: GitProviderChoice;
  gitlabBaseUrl?: string;
  githubRepo: string;
  githubWebhookSecret?: string;
  githubToken?: string;
  jiraSiteUrl: string;
  jiraProjectKey: string;
  jiraWebhookSecret?: string;
  jiraEmail?: string;
  jiraApiToken?: string;
  aiProvider: 'inherit' | 'none' | 'gemini' | 'groq' | 'anthropic';
  aiModel?: string;
  aiApiKey?: string;
  aiApiKeys?: StoredProjectAiKey[];
  activeAiKeyId?: string;
  aiAutoFallback?: boolean;
  workingBranch: string;
  protectedBranch: string;
}

export interface DecryptedProjectSecrets {
  projectId: string;
  projectKey: string;
  gitProvider: GitProviderChoice;
  gitlabBaseUrl: string;
  githubRepo: string;
  githubToken: string;
  githubWebhookSecret: string;
  jiraSiteUrl: string;
  jiraProjectKey: string;
  jiraEmail: string;
  jiraApiToken: string;
  jiraWebhookSecret: string;
  aiProvider: 'inherit' | 'none' | 'gemini' | 'groq' | 'anthropic';
  aiModel: string;
  aiApiKey: string;
  aiApiKeys: DecryptedProjectAiKey[];
  activeAiKeyId?: string;
  aiAutoFallback: boolean;
  workingBranch: string;
  protectedBranch: string;
}

export interface DbRepoRecord {
  id: string;
  projectId: string;
  name: string;
  fullName: string;
  role: RepositoryRole;
  label: string;
  gitProvider: GitProviderChoice;
  gitlabBaseUrl: string;
  hasTokenOverride: boolean;
  tokenOverrideMask?: string;
  routingTags: string[];
  techStack: string[];
  testCommand: string;
  description: string;
  isDefault: boolean;
  isActive: boolean;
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
  repositoryId: string | null;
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
  cachedTokens?: number;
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
  /** Optional multi-repository list (web, mobile, backend, shared, etc.) configured during project setup */
  repositories?: RepositoryInput[];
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
  repositoryId?: string;
  repositoryName?: string;
  /** Allows Jira sync/webhook to save an ambiguous multi-repo ticket without guessing so A1 pauses in NEEDS_INFO */
  allowUnresolvedRepo?: boolean;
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
  projectSecrets: Record<string, StoredProjectIntegration>;
  /** Encrypted per-repository PAT overrides keyed by repository.id */
  repoSecrets: Record<string, string>;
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

function resolveSecretUpdate(
  incoming: string | undefined,
  clearFlag: boolean | undefined,
  existingEncrypted: string | undefined
): string | undefined {
  if (clearFlag) return undefined;
  if (typeof incoming === 'string') {
    const clean = incoming.trim();
    if (!clean || isMaskedSecretPlaceholder(clean)) {
      return existingEncrypted;
    }
    return encryptSecret(clean);
  }
  return existingEncrypted;
}

function resolveWebhookSecretUpdate(
  kind: 'gh' | 'jira',
  projectKey: string,
  incoming: string | undefined,
  rotateFlag: boolean | undefined,
  existingEncrypted: string | undefined,
  generateIfMissing: boolean
): string | undefined {
  if (rotateFlag) {
    return encryptSecret(generateRandomSecret(kind, projectKey));
  }
  if (typeof incoming === 'string') {
    const clean = incoming.trim();
    if (clean && !isMaskedSecretPlaceholder(clean)) {
      return encryptSecret(clean);
    }
  }
  if (existingEncrypted) return existingEncrypted;
  return generateIfMissing ? encryptSecret(generateRandomSecret(kind, projectKey)) : undefined;
}

const AI_PROVIDER_LABELS: Record<AiProviderChoice, string> = {
  gemini: 'Gemini',
  groq: 'Groq',
  anthropic: 'Claude',
};

function isAiProviderChoice(value: unknown): value is AiProviderChoice {
  return value === 'gemini' || value === 'groq' || value === 'anthropic';
}

function inferProviderFromApiKey(rawKey?: string): AiProviderChoice | null {
  const clean = (rawKey || '').trim();
  if (!clean) return null;
  if (clean.startsWith('AIza')) return 'gemini';
  if (clean.startsWith('gsk_')) return 'groq';
  if (clean.startsWith('sk-ant-')) return 'anthropic';
  return null;
}

function normalizeExistingStoredAiKeys(
  stored?: Partial<StoredProjectIntegration>
): StoredProjectAiKey[] {
  if (Array.isArray(stored?.aiApiKeys) && stored.aiApiKeys.length > 0) {
    return stored.aiApiKeys
      .filter((item): item is StoredProjectAiKey => Boolean(item && typeof item === 'object'))
      .map((item, idx) => {
        const provider: AiProviderChoice = isAiProviderChoice(item.provider)
          ? item.provider
          : 'gemini';
        return {
          id: (item.id || '').trim() || `llm-${idx + 1}`,
          label: (item.label || '').trim() || `${AI_PROVIDER_LABELS[provider]} Key ${idx + 1}`,
          provider,
          model: (item.model || '').trim(),
          apiKey: item.apiKey,
        };
      });
  }

  // Migrate legacy single aiApiKey into a virtual primary profile so users can switch/manage it
  if (stored?.aiApiKey) {
    const plain = decryptSecret(stored.aiApiKey);
    if (plain) {
      const provider: AiProviderChoice = isAiProviderChoice(stored.aiProvider)
        ? stored.aiProvider
        : inferProviderFromApiKey(plain) || 'gemini';
      return [
        {
          id: 'llm-primary',
          label: `${AI_PROVIDER_LABELS[provider]} Primary`,
          provider,
          model: (stored.aiModel || '').trim(),
          apiKey: stored.aiApiKey,
        },
      ];
    }
  }

  return [];
}

function sanitizeIntegrationConfig(
  stored: Partial<StoredProjectIntegration>,
  projectKey: string,
  defaultRepo = '',
  repos: DbRepoRecord[] = []
): ProjectIntegrationConfig {
  const workingBranch =
    stored.workingBranch?.trim() ||
    repos[0]?.defaultBranch?.trim() ||
    'develop';
  const protectedBranch =
    stored.protectedBranch?.trim() ||
    repos[0]?.protectedBranches?.find((b) => b.toLowerCase() !== workingBranch.toLowerCase()) ||
    'master';

  const ghTokenPlain = decryptSecret(stored.githubToken);
  const jiraTokenPlain = decryptSecret(stored.jiraApiToken);
  const ghWhPlain = decryptSecret(stored.githubWebhookSecret);
  const jiraWhPlain = decryptSecret(stored.jiraWebhookSecret);

  const storedKeys = normalizeExistingStoredAiKeys(stored);
  const sanitizedAiKeys: ProjectAiKeyProfile[] = storedKeys.map((entry) => {
    const plain = decryptSecret(entry.apiKey);
    return {
      id: entry.id,
      label: entry.label,
      provider: entry.provider,
      model: entry.model || '',
      hasApiKey: Boolean(plain),
      apiKeyMask: maskSecret(plain),
    };
  });

  const resolvedActiveKeyId =
    stored.activeAiKeyId && storedKeys.some((k) => k.id === stored.activeAiKeyId)
      ? stored.activeAiKeyId
      : !stored.aiApiKeys && storedKeys.length === 1 && stored.aiProvider !== 'none'
      ? storedKeys[0].id
      : undefined;

  const activeStoredEntry = resolvedActiveKeyId
    ? storedKeys.find((k) => k.id === resolvedActiveKeyId)
    : undefined;
  const activeKeyPlain = activeStoredEntry
    ? decryptSecret(activeStoredEntry.apiKey)
    : decryptSecret(stored.aiApiKey);

  const resolvedGitProvider: GitProviderChoice =
    stored.gitProvider === 'gitlab' || isLikelyGitlabUrl(stored.githubRepo || '')
      ? 'gitlab'
      : 'github';

  return {
    gitProvider: resolvedGitProvider,
    gitlabBaseUrl:
      resolvedGitProvider === 'gitlab'
        ? normalizeGitlabBaseUrl(stored.gitlabBaseUrl)
        : stored.gitlabBaseUrl || '',
    githubRepo: stored.githubRepo || defaultRepo,
    githubWebhookSecret: '',
    hasGithubWebhookSecret: Boolean(ghWhPlain),
    githubWebhookSecretMask: maskSecret(ghWhPlain),
    hasGithubToken: Boolean(ghTokenPlain),
    githubTokenMask: maskSecret(ghTokenPlain),

    jiraSiteUrl: stored.jiraSiteUrl || (process.env.JIRA_BASE_URL || '').trim(),
    jiraProjectKey: stored.jiraProjectKey || projectKey,
    jiraWebhookSecret: '',
    hasJiraWebhookSecret: Boolean(jiraWhPlain),
    jiraWebhookSecretMask: maskSecret(jiraWhPlain),
    jiraEmail: stored.jiraEmail || '',
    hasJiraApiToken: Boolean(jiraTokenPlain),
    jiraApiTokenMask: maskSecret(jiraTokenPlain),

    aiProvider: activeStoredEntry ? activeStoredEntry.provider : stored.aiProvider || 'inherit',
    aiModel: activeStoredEntry ? activeStoredEntry.model || '' : stored.aiModel || '',
    hasAiApiKey: Boolean(activeKeyPlain),
    aiApiKeyMask: maskSecret(activeKeyPlain),
    aiApiKeys: sanitizedAiKeys,
    activeAiKeyId: resolvedActiveKeyId,
    aiAutoFallback: Boolean(stored.aiAutoFallback),

    workingBranch,
    protectedBranch,
  };
}

function resolveMultiAiIntegration(params: {
  incoming: Partial<ProjectIntegrationConfig>;
  existing?: StoredProjectIntegration;
  isCreate: boolean;
}): {
  aiProvider: StoredProjectIntegration['aiProvider'];
  aiModel: string;
  aiApiKey?: string;
  aiApiKeys: StoredProjectAiKey[];
  activeAiKeyId?: string;
  aiAutoFallback: boolean;
} {
  const { incoming, existing, isCreate } = params;
  const existingKeys = normalizeExistingStoredAiKeys(existing);
  const existingKeyById = new Map(existingKeys.map((k) => [k.id, k]));
  const aiAutoFallback =
    incoming.aiAutoFallback !== undefined
      ? Boolean(incoming.aiAutoFallback)
      : Boolean(existing?.aiAutoFallback);

  // Case 1: Caller explicitly provided the aiApiKeys array (multi-key management UI / API)
  if (Array.isArray(incoming.aiApiKeys)) {
    const seenIds = new Set<string>();
    const nextKeys: StoredProjectAiKey[] = [];

    for (const rawItem of incoming.aiApiKeys.slice(0, 20)) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const rawId = typeof rawItem.id === 'string' ? rawItem.id.trim() : '';
      const existingEntry = rawId ? existingKeyById.get(rawId) : undefined;
      const rawKey = typeof rawItem.apiKey === 'string' ? rawItem.apiKey.trim() : '';
      const hasNewRawKey = Boolean(rawKey && !isMaskedSecretPlaceholder(rawKey));
      const encryptedKey = hasNewRawKey ? encryptSecret(rawKey) : existingEntry?.apiKey;
      const labelTrimmed = typeof rawItem.label === 'string' ? rawItem.label.trim() : '';
      const modelTrimmed = typeof rawItem.model === 'string' ? rawItem.model.trim() : '';

      // Skip completely empty placeholder rows that have no key, label, or model
      if (!encryptedKey && !labelTrimmed && !modelTrimmed) {
        continue;
      }

      const provider: AiProviderChoice = isAiProviderChoice(rawItem.provider)
        ? rawItem.provider
        : inferProviderFromApiKey(rawKey) || existingEntry?.provider || 'gemini';

      let id = rawId || `llm-${crypto.randomUUID().slice(0, 8)}`;
      if (seenIds.has(id)) {
        id = `llm-${crypto.randomUUID().slice(0, 8)}`;
      }
      seenIds.add(id);

      nextKeys.push({
        id,
        label: labelTrimmed || `${AI_PROVIDER_LABELS[provider]} Key ${nextKeys.length + 1}`,
        provider,
        model: modelTrimmed,
        apiKey: encryptedKey,
      });
    }

    let activeAiKeyId: string | undefined;
    if (incoming.activeAiKeyId !== undefined) {
      const requestedId = incoming.activeAiKeyId.trim();
      if (requestedId && nextKeys.some((k) => k.id === requestedId)) {
        activeAiKeyId = requestedId;
      } else {
        activeAiKeyId = undefined;
      }
    } else if (incoming.aiProvider === 'none' || incoming.aiProvider === 'inherit') {
      activeAiKeyId = undefined;
    } else if (existing?.activeAiKeyId && nextKeys.some((k) => k.id === existing.activeAiKeyId)) {
      activeAiKeyId = existing.activeAiKeyId;
    } else if (nextKeys.length > 0) {
      activeAiKeyId = (nextKeys.find((k) => Boolean(k.apiKey)) ?? nextKeys[0]).id;
    }

    const activeEntry = activeAiKeyId ? nextKeys.find((k) => k.id === activeAiKeyId) : undefined;
    if (activeEntry) {
      return {
        aiProvider: activeEntry.provider,
        aiModel: activeEntry.model,
        aiApiKey: activeEntry.apiKey,
        aiApiKeys: nextKeys,
        activeAiKeyId: activeEntry.id,
        aiAutoFallback,
      };
    }

    const fallbackProvider =
      incoming.aiProvider === 'none' || incoming.aiProvider === 'inherit'
        ? incoming.aiProvider
        : incoming.aiProvider ??
          (existing?.aiProvider === 'none' ? 'none' : 'inherit');
    const fallbackModel =
      incoming.aiModel !== undefined ? incoming.aiModel.trim() : '';

    return {
      aiProvider: fallbackProvider,
      aiModel: fallbackModel,
      aiApiKey: undefined,
      aiApiKeys: nextKeys,
      activeAiKeyId: undefined,
      aiAutoFallback,
    };
  }

  // Case 2: Quick active-key switch (activeAiKeyId passed without rewriting full aiApiKeys array)
  if (incoming.activeAiKeyId !== undefined) {
    const requestedId = incoming.activeAiKeyId.trim();
    if (!requestedId) {
      const nextProvider =
        incoming.aiProvider === 'none' || incoming.aiProvider === 'inherit'
          ? incoming.aiProvider
          : 'inherit';
      const nextModel = incoming.aiModel !== undefined ? incoming.aiModel.trim() : '';
      return {
        aiProvider: nextProvider,
        aiModel: nextModel,
        aiApiKey: undefined,
        aiApiKeys: existingKeys,
        activeAiKeyId: undefined,
        aiAutoFallback,
      };
    }

    const target = existingKeys.find((k) => k.id === requestedId);
    if (!target) {
      throw new Error(`Invalid activeAiKeyId "${requestedId}": saved LLM key not found.`);
    }

    const updatedKeys = existingKeys.map((k) =>
      k.id === target.id && incoming.aiModel !== undefined
        ? { ...k, model: incoming.aiModel.trim() }
        : k
    );
    const updatedTarget = updatedKeys.find((k) => k.id === target.id)!;

    return {
      aiProvider: updatedTarget.provider,
      aiModel: updatedTarget.model,
      aiApiKey: updatedTarget.apiKey,
      aiApiKeys: updatedKeys,
      activeAiKeyId: updatedTarget.id,
      aiAutoFallback,
    };
  }

  // Case 3: Legacy single-key API / EscalationModelSwitchBox / partial PATCH
  const rawIncomingKey = typeof incoming.aiApiKey === 'string' ? incoming.aiApiKey.trim() : '';
  const hasNewIncomingKey = Boolean(rawIncomingKey && !isMaskedSecretPlaceholder(rawIncomingKey));
  const aiProvider = incoming.aiProvider ?? existing?.aiProvider ?? 'inherit';
  const aiModel =
    incoming.aiModel !== undefined ? incoming.aiModel.trim() : existing?.aiModel?.trim() || '';
  const resolvedAiKey = resolveSecretUpdate(
    incoming.aiApiKey,
    incoming.clearAiApiKey,
    existing?.aiApiKey
  );

  // Explicit switch to inherit or none preserves saved keys while deactivating them
  if (incoming.aiProvider === 'inherit' || incoming.aiProvider === 'none') {
    return {
      aiProvider: incoming.aiProvider,
      aiModel,
      aiApiKey: incoming.clearAiApiKey ? undefined : undefined,
      aiApiKeys: existingKeys,
      activeAiKeyId: undefined,
      aiAutoFallback,
    };
  }

  if (incoming.clearAiApiKey) {
    const activeId = existing?.activeAiKeyId;
    const nextKeys = activeId
      ? existingKeys.filter((k) => k.id !== activeId)
      : existingKeys.length === 1 && existingKeys[0].id === 'llm-primary'
      ? []
      : existingKeys;
    return {
      aiProvider,
      aiModel,
      aiApiKey: undefined,
      aiApiKeys: nextKeys,
      activeAiKeyId: undefined,
      aiAutoFallback,
    };
  }

  if (hasNewIncomingKey && resolvedAiKey) {
    const keyProvider: AiProviderChoice = isAiProviderChoice(aiProvider)
      ? aiProvider
      : inferProviderFromApiKey(rawIncomingKey) || 'gemini';

    if (isCreate || existingKeys.length === 0) {
      const entry: StoredProjectAiKey = {
        id: 'llm-primary',
        label: `${AI_PROVIDER_LABELS[keyProvider]} Primary`,
        provider: keyProvider,
        model: aiModel,
        apiKey: resolvedAiKey,
      };
      return {
        aiProvider: isAiProviderChoice(aiProvider) ? aiProvider : keyProvider,
        aiModel,
        aiApiKey: resolvedAiKey,
        aiApiKeys: [entry],
        activeAiKeyId: entry.id,
        aiAutoFallback,
      };
    }

    // Adding/switching via legacy field or EscalationModelSwitchBox: preserve all previous keys!
    const newEntry: StoredProjectAiKey = {
      id: `llm-${crypto.randomUUID().slice(0, 8)}`,
      label: `${AI_PROVIDER_LABELS[keyProvider]} Key ${existingKeys.length + 1}`,
      provider: keyProvider,
      model: aiModel,
      apiKey: resolvedAiKey,
    };
    return {
      aiProvider: keyProvider,
      aiModel,
      aiApiKey: resolvedAiKey,
      aiApiKeys: [...existingKeys, newEntry],
      activeAiKeyId: newEntry.id,
      aiAutoFallback,
    };
  }

  // Partial update (e.g. changing aiModel or aiProvider without passing a new key)
  const existingActiveId =
    existing?.activeAiKeyId && existingKeys.some((k) => k.id === existing.activeAiKeyId)
      ? existing.activeAiKeyId
      : existingKeys.length === 1 && existingKeys[0].id === 'llm-primary'
      ? existingKeys[0].id
      : undefined;

  if (existingActiveId) {
    const activeEntry = existingKeys.find((k) => k.id === existingActiveId)!;
    // If provider changed to a different provider than the active key, check if another saved key matches
    if (
      incoming.aiProvider &&
      isAiProviderChoice(incoming.aiProvider) &&
      incoming.aiProvider !== activeEntry.provider
    ) {
      const matchingKey = existingKeys.find((k) => k.provider === incoming.aiProvider);
      if (matchingKey) {
        const updatedKeys = existingKeys.map((k) =>
          k.id === matchingKey.id && incoming.aiModel !== undefined
            ? { ...k, model: aiModel }
            : k
        );
        const target = updatedKeys.find((k) => k.id === matchingKey.id)!;
        return {
          aiProvider: target.provider,
          aiModel: target.model,
          aiApiKey: target.apiKey,
          aiApiKeys: updatedKeys,
          activeAiKeyId: target.id,
          aiAutoFallback,
        };
      }
      // Provider switched to one without a saved key -> use env key for that provider, preserve saved keys
      return {
        aiProvider: incoming.aiProvider,
        aiModel,
        aiApiKey: undefined,
        aiApiKeys: existingKeys,
        activeAiKeyId: undefined,
        aiAutoFallback,
      };
    }

    // Update model on the active key entry if aiModel was changed
    const updatedKeys = existingKeys.map((k) =>
      k.id === existingActiveId && incoming.aiModel !== undefined
        ? { ...k, model: aiModel }
        : k
    );
    const updatedActive = updatedKeys.find((k) => k.id === existingActiveId)!;
    return {
      aiProvider: updatedActive.provider,
      aiModel: updatedActive.model,
      aiApiKey: updatedActive.apiKey,
      aiApiKeys: updatedKeys,
      activeAiKeyId: updatedActive.id,
      aiAutoFallback,
    };
  }

  return {
    aiProvider,
    aiModel,
    aiApiKey: resolvedAiKey,
    aiApiKeys: existingKeys,
    activeAiKeyId: undefined,
    aiAutoFallback,
  };
}

function buildStoredIntegration(params: {
  projectKey: string;
  incoming?: Partial<ProjectIntegrationConfig>;
  existing?: StoredProjectIntegration;
  isCreate: boolean;
}): StoredProjectIntegration {
  const { projectKey, incoming = {}, existing, isCreate } = params;
  const { workingBranch, protectedBranch } = normalizeProjectBranches({
    workingBranch: incoming.workingBranch ?? existing?.workingBranch,
    protectedBranch: incoming.protectedBranch ?? existing?.protectedBranch,
  });

  const rawGithubRepo = (incoming.githubRepo ?? existing?.githubRepo ?? '').trim();
  const gitProvider: GitProviderChoice =
    incoming.gitProvider === 'gitlab'
      ? 'gitlab'
      : incoming.gitProvider === 'github'
      ? 'github'
      : isLikelyGitlabUrl(rawGithubRepo)
      ? 'gitlab'
      : existing?.gitProvider === 'gitlab'
      ? 'gitlab'
      : 'github';

  let githubRepo = rawGithubRepo;
  let gitlabBaseUrl = (incoming.gitlabBaseUrl ?? existing?.gitlabBaseUrl ?? '').trim();
  if (gitProvider === 'gitlab') {
    const parsedGl = normalizeGitlabRepoSlug(rawGithubRepo, '', gitlabBaseUrl);
    githubRepo = parsedGl.repoPath || rawGithubRepo;
    gitlabBaseUrl = resolveGitlabBaseUrl(gitlabBaseUrl, parsedGl.detectedBaseUrl);
    if (gitlabBaseUrl) {
      const glUrlCheck = validateExternalHttpsUrl(gitlabBaseUrl);
      if (!glUrlCheck.ok) {
        throw new Error(glUrlCheck.error);
      }
      gitlabBaseUrl = glUrlCheck.normalized;
    }
  } else {
    githubRepo =
      normalizeGithubRepoSlug(rawGithubRepo, (process.env.GITHUB_ORG || '').trim()) || rawGithubRepo;
  }

  const rawJiraUrl =
    incoming.jiraSiteUrl !== undefined
      ? incoming.jiraSiteUrl.trim()
      : existing?.jiraSiteUrl !== undefined
      ? existing.jiraSiteUrl.trim()
      : isCreate
      ? (process.env.JIRA_BASE_URL || '').trim()
      : '';

  const urlCheck = validateExternalHttpsUrl(rawJiraUrl);
  if (!urlCheck.ok) {
    throw new Error(urlCheck.error);
  }

  const jiraProjectKey =
    (incoming.jiraProjectKey ?? existing?.jiraProjectKey ?? projectKey).trim().toUpperCase() ||
    projectKey;

  const jiraEmail =
    incoming.jiraEmail !== undefined
      ? incoming.jiraEmail.trim()
      : existing?.jiraEmail?.trim() || '';

  const aiResolved = resolveMultiAiIntegration({ incoming, existing, isCreate });

  return {
    gitProvider,
    gitlabBaseUrl: gitProvider === 'gitlab' ? gitlabBaseUrl : '',
    githubRepo,
    githubWebhookSecret: resolveWebhookSecretUpdate(
      'gh',
      projectKey,
      incoming.githubWebhookSecret,
      incoming.rotateGithubWebhookSecret,
      existing?.githubWebhookSecret,
      isCreate
    ),
    githubToken: resolveSecretUpdate(
      incoming.githubToken,
      incoming.clearGithubToken,
      existing?.githubToken
    ),
    jiraSiteUrl: urlCheck.normalized,
    jiraProjectKey,
    jiraWebhookSecret: resolveWebhookSecretUpdate(
      'jira',
      projectKey,
      incoming.jiraWebhookSecret,
      incoming.rotateJiraWebhookSecret,
      existing?.jiraWebhookSecret,
      isCreate
    ),
    jiraEmail,
    jiraApiToken: resolveSecretUpdate(
      incoming.jiraApiToken,
      incoming.clearJiraApiToken,
      existing?.jiraApiToken
    ),
    aiProvider: aiResolved.aiProvider,
    aiModel: aiResolved.aiModel,
    aiApiKey: aiResolved.aiApiKey,
    aiApiKeys: aiResolved.aiApiKeys,
    activeAiKeyId: aiResolved.activeAiKeyId,
    aiAutoFallback: aiResolved.aiAutoFallback,
    workingBranch,
    protectedBranch,
  };
}

function createMemoryStore(): MemoryStore {
  const now = new Date().toISOString();
  const envRepo =
    process.env.GITHUB_ORG && process.env.GITHUB_REPO
      ? `${process.env.GITHUB_ORG.trim()}/${process.env.GITHUB_REPO.trim()}`
      : '';
  const isTestEnv = process.env.NODE_ENV === 'test';
  const seedGhSecret = isTestEnv
    ? process.env.GITHUB_WEBHOOK_SECRET || 'msp-demo-github-secret'
    : process.env.GITHUB_WEBHOOK_SECRET || generateRandomSecret('gh', 'MSP');
  const seedJiraSecret = isTestEnv
    ? process.env.JIRA_WEBHOOK_SECRET || 'msp-demo-jira-secret'
    : process.env.JIRA_WEBHOOK_SECRET || generateRandomSecret('jira', 'MSP');

  const seedStoredInt: StoredProjectIntegration = {
    githubRepo: envRepo,
    githubWebhookSecret: encryptSecret(seedGhSecret),
    jiraSiteUrl: (process.env.JIRA_BASE_URL || '').trim(),
    jiraProjectKey: 'MSP',
    jiraWebhookSecret: encryptSecret(seedJiraSecret),
    jiraEmail: (process.env.JIRA_EMAIL || '').trim(),
    aiProvider: 'inherit',
    aiModel: '',
    workingBranch: 'develop',
    protectedBranch: 'master',
  };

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
        integrationConfig: sanitizeIntegrationConfig(seedStoredInt, 'MSP', envRepo),
        contextDocs: {},
        environment: 'prod',
        createdAt: now,
      },
    ],
    projectSecrets: {
      'proj-msp-core': seedStoredInt,
    },
    repoSecrets: {},
    tickets: [
      {
        id: 'tkt-msp-1001',
        tenantId: 'tenant-msp-default',
        projectId: 'proj-msp-core',
        repositoryId: null,
        repositoryName: envRepo,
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
  resetProjectMemoryForTest();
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
let schemaUpgradeInFlight: Promise<void> | null = null;

async function ensureFlexibleBranchConstraints(): Promise<void> {
  if (branchConstraintsUpgraded || !isDatabaseConfigured()) return;
  if (schemaUpgradeInFlight) {
    await schemaUpgradeInFlight;
    return;
  }

  schemaUpgradeInFlight = (async () => {
    // 1. Flexible branch check constraints (Migration 002)
    try {
      await dbQuery(`
        ALTER TABLE repositories DROP CONSTRAINT IF EXISTS repositories_default_branch_check;
        ALTER TABLE repositories ADD CONSTRAINT repositories_default_branch_check
          CHECK (length(trim(default_branch)) > 0 AND lower(trim(default_branch)) NOT IN ('master', 'main'));
      `);
    } catch {
      // Non-fatal if already updated or lacking DDL privileges
    }

    try {
      await dbQuery(`
        ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_target_branch_check;
        ALTER TABLE tickets ADD CONSTRAINT tickets_target_branch_check
          CHECK (length(trim(target_branch)) > 0 AND lower(trim(target_branch)) NOT IN ('master', 'main'));
      `);
    } catch {
      // Non-fatal
    }

    // 2. Multi-repository columns on repositories table (Migration 004) — MUST run independently
    let reposUpgraded = false;
    try {
      await dbQuery(`
        ALTER TABLE repositories
          ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'other',
          ADD COLUMN IF NOT EXISTS label TEXT NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS git_provider TEXT NOT NULL DEFAULT 'github',
          ADD COLUMN IF NOT EXISTS gitlab_base_url TEXT NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS encrypted_token TEXT,
          ADD COLUMN IF NOT EXISTS routing_tags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
          ADD COLUMN IF NOT EXISTS tech_stack TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
          ADD COLUMN IF NOT EXISTS test_command TEXT NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
      `);
      reposUpgraded = true;
    } catch (err) {
      console.warn(
        '[msp-schema] Failed to upgrade repositories table:',
        err instanceof Error ? err.message : err
      );
    }

    // 3. Agent Memory & Clarifications tables (Migration 003) + repo-scoped knowledge cards (Migration 004)
    try {
      await dbQuery(`
        CREATE TABLE IF NOT EXISTS project_repo_indexes (
          id                     TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
          tenant_id              TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
          project_id             TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          repository_name        TEXT NOT NULL,
          branch                 TEXT NOT NULL DEFAULT 'develop',
          last_indexed_sha       TEXT NOT NULL DEFAULT '',
          framework_summary      TEXT NOT NULL DEFAULT '',
          architecture_blueprint TEXT NOT NULL DEFAULT '',
          file_summaries         JSONB NOT NULL DEFAULT '{}'::jsonb,
          total_files            INTEGER NOT NULL DEFAULT 0 CHECK (total_files >= 0),
          indexed_files          INTEGER NOT NULL DEFAULT 0 CHECK (indexed_files >= 0),
          delta_updates_count    INTEGER NOT NULL DEFAULT 0 CHECK (delta_updates_count >= 0),
          tokens_saved_estimate  INTEGER NOT NULL DEFAULT 0 CHECK (tokens_saved_estimate >= 0),
          created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (tenant_id, project_id, repository_name)
        );
      `);
      await dbQuery(`
        CREATE TABLE IF NOT EXISTS project_knowledge_cards (
          id                 TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
          tenant_id          TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
          project_id         TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          repository_id      TEXT REFERENCES repositories(id) ON DELETE SET NULL,
          card_type          TEXT NOT NULL CHECK (card_type IN (
            'human_rule', 'bug_pattern', 'review_lesson', 'test_lesson',
            'architecture_fact', 'doc_reference', 'anti_pattern'
          )),
          module_tag         TEXT NOT NULL DEFAULT 'general',
          topic_key          TEXT NOT NULL DEFAULT 'general',
          title              TEXT NOT NULL,
          content            TEXT NOT NULL,
          related_files      TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
          source_ticket_key  TEXT,
          source_type        TEXT NOT NULL DEFAULT 'manual' CHECK (source_type IN (
            'human_clarification', 'a1_spec', 'a3_test', 'a4_review',
            'a5_merge', 'approval_rejection', 'uploaded_doc', 'manual'
          )),
          content_hash       TEXT NOT NULL,
          confidence         NUMERIC(4, 3) NOT NULL DEFAULT 0.800 CHECK (confidence >= 0 AND confidence <= 1),
          hit_count          INTEGER NOT NULL DEFAULT 1 CHECK (hit_count >= 1),
          status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'archived')),
          superseded_by      TEXT,
          created_by         TEXT NOT NULL DEFAULT 'system',
          created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await dbQuery(`
        ALTER TABLE project_knowledge_cards
          ADD COLUMN IF NOT EXISTS repository_id TEXT REFERENCES repositories(id) ON DELETE SET NULL;
      `);
      await dbQuery(`
        CREATE TABLE IF NOT EXISTS ticket_clarifications (
          id                     TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
          tenant_id              TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
          ticket_id              TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
          project_id             TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          spec_version           INTEGER NOT NULL DEFAULT 1 CHECK (spec_version >= 1),
          questions              JSONB NOT NULL DEFAULT '[]'::jsonb,
          answers                JSONB NOT NULL DEFAULT '{}'::jsonb,
          attachments            JSONB NOT NULL DEFAULT '[]'::jsonb,
          reference_links        TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
          additional_notes       TEXT NOT NULL DEFAULT '',
          saved_as_project_rules BOOLEAN NOT NULL DEFAULT FALSE,
          answered_by            TEXT NOT NULL DEFAULT 'Human',
          created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
    } catch (err) {
      console.warn(
        '[msp-schema] Memory tables upgrade warning:',
        err instanceof Error ? err.message : err
      );
    }

    if (reposUpgraded) {
      branchConstraintsUpgraded = true;
    }
  })().finally(() => {
    schemaUpgradeInFlight = null;
  });

  await schemaUpgradeInFlight;
}

const VALID_REPO_ROLES: RepositoryRole[] = ['web', 'mobile', 'backend', 'shared', 'infra', 'other'];

function normalizeRepoRole(raw?: string): RepositoryRole {
  const clean = (raw || 'other').trim().toLowerCase() as RepositoryRole;
  return VALID_REPO_ROLES.includes(clean) ? clean : 'other';
}

function normalizeStringList(items?: string[]): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

interface NormalizedRepoPayload {
  id: string;
  name: string;
  fullName: string;
  role: RepositoryRole;
  label: string;
  gitProvider: GitProviderChoice;
  gitlabBaseUrl: string;
  encryptedToken?: string;
  hasTokenOverride: boolean;
  tokenOverrideMask?: string;
  routingTags: string[];
  techStack: string[];
  testCommand: string;
  description: string;
  isDefault: boolean;
  isActive: boolean;
  workingBranch: string;
  protectedBranch: string;
  protectedBranches: string[];
}

function normalizeAndValidateRepositoryInput(params: {
  input: RepositoryInput;
  projectDefaults: {
    gitProvider: GitProviderChoice;
    gitlabBaseUrl: string;
    workingBranch: string;
    protectedBranch: string;
    techStack?: string[];
  };
  existingEncryptedToken?: string;
}): NormalizedRepoPayload {
  const { input, projectDefaults, existingEncryptedToken } = params;
  const rawFull = (input.fullName || '').trim();
  if (!rawFull) {
    throw new Error('Repository fullName (owner/repo or URL) is required.');
  }

  const gitProvider: GitProviderChoice =
    input.gitProvider === 'gitlab' ||
    (!input.gitProvider && (isLikelyGitlabUrl(rawFull) || projectDefaults.gitProvider === 'gitlab'))
      ? 'gitlab'
      : 'github';

  let fullName = rawFull;
  let gitlabBaseUrl = '';
  if (gitProvider === 'gitlab') {
    const explicitBase = (input.gitlabBaseUrl || projectDefaults.gitlabBaseUrl || '').trim();
    const parsed = normalizeGitlabRepoSlug(rawFull, '', explicitBase);
    fullName = parsed.repoPath || rawFull;
    const rawBase = resolveGitlabBaseUrl(explicitBase, parsed.detectedBaseUrl);
    if (rawBase) {
      const check = validateExternalHttpsUrl(rawBase);
      if (!check.ok) {
        throw new Error(`Invalid GitLab Base URL for "${fullName}": ${check.error}`);
      }
      gitlabBaseUrl = normalizeGitlabBaseUrl(check.normalized);
    } else {
      gitlabBaseUrl = 'https://gitlab.com';
    }
    if (!fullName || (!fullName.includes('/') && !/^\d+$/.test(fullName))) {
      throw new Error(`Invalid GitLab repository path "${rawFull}". Expected group/project.`);
    }
  } else {
    const normalized = normalizeGithubRepoSlug(rawFull);
    if (!normalized || !normalized.includes('/')) {
      throw new Error(`Invalid GitHub repository "${rawFull}". Expected owner/repo format.`);
    }
    fullName = normalized;
  }

  const { workingBranch, protectedBranch } = normalizeProjectBranches({
    workingBranch: input.workingBranch ?? projectDefaults.workingBranch ?? 'develop',
    protectedBranch: input.protectedBranch ?? projectDefaults.protectedBranch ?? 'master',
  });

  const protectedBranches = Array.from(new Set([protectedBranch, 'master', 'main', workingBranch]));
  const encryptedToken = resolveSecretUpdate(
    input.gitToken,
    input.clearGitToken,
    existingEncryptedToken
  );
  const decryptedOverride = decryptSecret(encryptedToken);

  const shortName = (input.name?.trim() || fullName.split('/').pop() || fullName).trim();
  const role = normalizeRepoRole(input.role);
  const label = (input.label || '').trim();
  const routingTags = normalizeStringList(input.routingTags);
  const techStack = normalizeStringList(input.techStack ?? projectDefaults.techStack);

  return {
    id: input.id?.trim() || `repo-${crypto.randomUUID().slice(0, 8)}`,
    name: shortName,
    fullName,
    role,
    label,
    gitProvider,
    gitlabBaseUrl,
    encryptedToken,
    hasTokenOverride: Boolean(decryptedOverride),
    tokenOverrideMask: decryptedOverride ? maskSecret(decryptedOverride) : undefined,
    routingTags,
    techStack,
    testCommand: (input.testCommand || '').trim(),
    description: (input.description || '').trim(),
    isDefault: Boolean(input.isDefault),
    isActive: input.isActive !== false,
    workingBranch,
    protectedBranch,
    protectedBranches,
  };
}

function mapRepoRow(r: Record<string, unknown>): DbRepoRecord {
  const rawEncToken = typeof r.encrypted_token === 'string' ? r.encrypted_token : undefined;
  const decryptedToken = decryptSecret(rawEncToken);
  return {
    id: String(r.id),
    projectId: String(r.project_id),
    name: String(r.name),
    fullName: String(r.full_name),
    role: normalizeRepoRole(r.role ? String(r.role) : 'other'),
    label: String(r.label ?? ''),
    gitProvider: String(r.git_provider || 'github') === 'gitlab' ? 'gitlab' : 'github',
    gitlabBaseUrl: String(r.gitlab_base_url ?? ''),
    hasTokenOverride: Boolean(decryptedToken),
    tokenOverrideMask: decryptedToken ? maskSecret(decryptedToken) : undefined,
    routingTags: Array.isArray(r.routing_tags) ? (r.routing_tags as string[]) : [],
    techStack: Array.isArray(r.tech_stack) ? (r.tech_stack as string[]) : [],
    testCommand: String(r.test_command ?? ''),
    description: String(r.description ?? ''),
    isDefault: Boolean(r.is_default),
    isActive: r.is_active === undefined ? true : Boolean(r.is_active),
    defaultBranch: String(r.default_branch || 'develop'),
    protectedBranches: Array.isArray(r.protected_branches)
      ? (r.protected_branches as string[])
      : ['master', 'main', 'develop'],
    connectionState: String(r.connection_state ?? 'Connected'),
    lastSyncedAt: new Date(String(r.last_synced_at ?? r.created_at ?? new Date().toISOString())).toISOString(),
  };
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
    : {}) as Partial<StoredProjectIntegration>;

  const { __integration: _ignored, ...cleanDocs } = rawDocs;
  void _ignored;

  const projectKey = String(r.project_key);
  const primaryRepo =
    repos.find((repo) => repo.isDefault && repo.isActive !== false) ??
    repos.find((repo) => repo.isActive !== false) ??
    repos[0];
  const defaultRepo =
    primaryRepo?.fullName ||
    (process.env.GITHUB_ORG && process.env.GITHUB_REPO
      ? `${process.env.GITHUB_ORG}/${process.env.GITHUB_REPO}`
      : '');

  const integrationConfig = sanitizeIntegrationConfig(storedInt, projectKey, defaultRepo, repos);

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
    repositoryId: r.repository_id ? String(r.repository_id) : null,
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
  await ensureFlexibleBranchConstraints();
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
      `SELECT id, project_id, name, full_name, role, label, git_provider, gitlab_base_url,
              encrypted_token, routing_tags, tech_stack, test_command, description,
              is_default, is_active, default_branch, protected_branches,
              connection_state, last_synced_at, created_at
       FROM repositories
       WHERE tenant_id = $1
       ORDER BY is_default DESC, created_at ASC`,
      [tenantId]
    ),
  ]);

  const reposByProject = new Map<string, DbRepoRecord[]>();
  for (const r of repoRes.rows) {
    const pid = String(r.project_id);
    const list = reposByProject.get(pid) ?? [];
    list.push(mapRepoRow(r));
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
  const key = input.projectKey.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'TASK';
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

  const firstInputRepo = Array.isArray(input.repositories) && input.repositories.length > 0
    ? input.repositories.find((r) => r.isDefault) ?? input.repositories[0]
    : undefined;
  const rawRepoFullName = (
    firstInputRepo?.fullName ||
    input.integrationConfig?.githubRepo ||
    input.repoFullName ||
    ''
  ).trim();
  const storedIntegration = buildStoredIntegration({
    projectKey: key,
    incoming: {
      ...(input.integrationConfig ?? {}),
      githubRepo: rawRepoFullName,
      workingBranch: input.integrationConfig?.workingBranch || firstInputRepo?.workingBranch,
      protectedBranch: input.integrationConfig?.protectedBranch || firstInputRepo?.protectedBranch,
      gitProvider: input.integrationConfig?.gitProvider || firstInputRepo?.gitProvider,
      gitlabBaseUrl: input.integrationConfig?.gitlabBaseUrl || firstInputRepo?.gitlabBaseUrl,
    },
    isCreate: true,
  });

  const { workingBranch, protectedBranch } = storedIntegration;
  const projectDefaults = {
    gitProvider: storedIntegration.gitProvider || 'github',
    gitlabBaseUrl: storedIntegration.gitlabBaseUrl || '',
    workingBranch,
    protectedBranch,
    techStack,
  };

  // Build normalized repository list (multi-repo or legacy single repo)
  const rawRepoInputs: RepositoryInput[] =
    Array.isArray(input.repositories) && input.repositories.length > 0
      ? input.repositories.filter((r) => Boolean(r?.fullName?.trim()))
      : storedIntegration.githubRepo
      ? [
          {
            fullName: storedIntegration.githubRepo,
            role: 'other',
            gitProvider: storedIntegration.gitProvider || 'github',
            gitlabBaseUrl: storedIntegration.gitlabBaseUrl,
            workingBranch,
            protectedBranch,
            techStack,
            isDefault: true,
            isActive: true,
          },
        ]
      : [];

  const normalizedRepos: NormalizedRepoPayload[] = [];
  const seenRepoSlugs = new Set<string>();
  for (const repoIn of rawRepoInputs) {
    const normalized = normalizeAndValidateRepositoryInput({
      input: repoIn,
      projectDefaults,
    });
    const dedupKey = normalizeRepoIdentifier(normalized.fullName);
    if (seenRepoSlugs.has(dedupKey)) {
      throw new Error(
        `Duplicate repository "${normalized.fullName}" in project setup. Each repository in a project must be unique.`
      );
    }
    seenRepoSlugs.add(dedupKey);
    normalizedRepos.push(normalized);
  }

  // Ensure exactly one default repository when at least one repo exists
  if (normalizedRepos.length > 0 && !normalizedRepos.some((r) => r.isDefault)) {
    normalizedRepos[0].isDefault = true;
  }

  const primaryNormalizedRepo =
    normalizedRepos.find((r) => r.isDefault) ?? normalizedRepos[0];
  if (primaryNormalizedRepo) {
    storedIntegration.githubRepo = primaryNormalizedRepo.fullName;
    storedIntegration.workingBranch = primaryNormalizedRepo.workingBranch;
    storedIntegration.protectedBranch = primaryNormalizedRepo.protectedBranch;
  }

  const hasProjectGitToken = Boolean(
    decryptSecret(storedIntegration.githubToken) ||
      process.env.GITHUB_TOKEN?.trim() ||
      process.env.GITLAB_TOKEN?.trim()
  );

  const now = new Date().toISOString();
  const dbRepoRecords: DbRepoRecord[] = normalizedRepos.map((nr) => ({
    id: nr.id,
    projectId: id,
    name: nr.name,
    fullName: nr.fullName,
    role: nr.role,
    label: nr.label,
    gitProvider: nr.gitProvider,
    gitlabBaseUrl: nr.gitlabBaseUrl,
    hasTokenOverride: nr.hasTokenOverride,
    tokenOverrideMask: nr.tokenOverrideMask,
    routingTags: nr.routingTags,
    techStack: nr.techStack,
    testCommand: nr.testCommand,
    description: nr.description,
    isDefault: nr.isDefault,
    isActive: nr.isActive,
    defaultBranch: nr.workingBranch,
    protectedBranches: nr.protectedBranches,
    connectionState:
      nr.hasTokenOverride || hasProjectGitToken ? 'Connected' : 'Authentication required',
    lastSyncedAt: now,
  }));

  const sanitizedConfig = sanitizeIntegrationConfig(
    storedIntegration,
    key,
    storedIntegration.githubRepo,
    dbRepoRecords
  );

  const persistedContextDocs = {
    ...contextDocs,
    __integration: storedIntegration,
  };
  const jiraConnected = Boolean(
    storedIntegration.jiraSiteUrl &&
      (storedIntegration.jiraEmail || process.env.JIRA_EMAIL) &&
      (decryptSecret(storedIntegration.jiraApiToken) || process.env.JIRA_API_TOKEN)
  );
  const ticketSystemState = ticketSystem === 'Jira' && jiraConnected ? 'Connected' : 'Not connected';

  if (!isDatabaseConfigured()) {
    const record: DbProjectRecord = {
      id,
      tenantId,
      projectKey: key,
      name: input.name.trim(),
      description: input.description?.trim() ?? '',
      techStack,
      ticketSystem,
      ticketSystemState,
      repositories: dbRepoRecords,
      readiness,
      workflowSettings,
      integrationConfig: sanitizedConfig,
      contextDocs,
      environment: 'prod',
      createdAt: now,
    };
    const mem = getMemoryStore();
    mem.projects.unshift(record);
    mem.projectSecrets[id] = storedIntegration;
    for (const nr of normalizedRepos) {
      if (nr.encryptedToken) {
        mem.repoSecrets[nr.id] = nr.encryptedToken;
      }
    }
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
    for (const nr of normalizedRepos) {
      const repoConnState =
        nr.hasTokenOverride || hasProjectGitToken ? 'Connected' : 'Authentication required';
      const repoRow = await client.query(
        `INSERT INTO repositories (
          id, tenant_id, project_id, name, full_name, role, label, git_provider, gitlab_base_url,
          encrypted_token, routing_tags, tech_stack, test_command, description,
          is_default, is_active, default_branch, protected_branches, connection_state, last_synced_at
        )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, NOW())
         ON CONFLICT (tenant_id, full_name) DO UPDATE
         SET project_id = EXCLUDED.project_id,
             name = EXCLUDED.name,
             role = EXCLUDED.role,
             label = EXCLUDED.label,
             git_provider = EXCLUDED.git_provider,
             gitlab_base_url = EXCLUDED.gitlab_base_url,
             encrypted_token = COALESCE(EXCLUDED.encrypted_token, repositories.encrypted_token),
             routing_tags = EXCLUDED.routing_tags,
             tech_stack = EXCLUDED.tech_stack,
             test_command = EXCLUDED.test_command,
             description = EXCLUDED.description,
             is_default = EXCLUDED.is_default,
             is_active = EXCLUDED.is_active,
             default_branch = EXCLUDED.default_branch,
             protected_branches = EXCLUDED.protected_branches,
             connection_state = EXCLUDED.connection_state,
             last_synced_at = NOW()
         RETURNING id, project_id, name, full_name, role, label, git_provider, gitlab_base_url,
                   encrypted_token, routing_tags, tech_stack, test_command, description,
                   is_default, is_active, default_branch, protected_branches,
                   connection_state, last_synced_at, created_at`,
        [
          nr.id,
          tenantId,
          id,
          nr.name,
          nr.fullName,
          nr.role,
          nr.label,
          nr.gitProvider,
          nr.gitlabBaseUrl,
          nr.encryptedToken ?? null,
          nr.routingTags,
          nr.techStack,
          nr.testCommand,
          nr.description,
          nr.isDefault,
          nr.isActive,
          nr.workingBranch,
          nr.protectedBranches,
          repoConnState,
        ]
      );
      createdRepos.push(mapRepoRow(repoRow.rows[0]));
    }

    await client.query(
      `INSERT INTO activity_events (tenant_id, agent_id, level, summary)
       VALUES ($1, 'Orchestrator', 'SUCCESS', $2)`,
      [
        tenantId,
        `Project "${input.name.trim()}" (${key}) created with ${createdRepos.length} repository(ies) (encrypted vault active).`,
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

export async function getProjectByRepo(
  tenantId: string,
  repoFullName: string
): Promise<DbProjectRecord | null> {
  const normalizedGh = normalizeGithubRepoSlug(repoFullName);
  const normalizedGl = normalizeGitlabRepoSlug(repoFullName).repoPath;
  const targets = new Set(
    [normalizedGh, normalizedGl, repoFullName.trim()]
      .filter(Boolean)
      .map((s) => s.toLowerCase())
  );
  if (targets.size === 0) return null;
  const projects = await listProjects(tenantId);
  return (
    projects.find((p) => {
      const candidates = [
        p.integrationConfig.githubRepo,
        normalizeGithubRepoSlug(p.integrationConfig.githubRepo),
        normalizeGitlabRepoSlug(p.integrationConfig.githubRepo).repoPath,
        ...p.repositories.flatMap((r) => [
          r.fullName,
          normalizeGithubRepoSlug(r.fullName),
          normalizeGitlabRepoSlug(r.fullName).repoPath,
        ]),
      ]
        .filter(Boolean)
        .map((s) => s.toLowerCase());
      return candidates.some((c) => targets.has(c));
    }) ?? null
  );
}

async function getRawStoredProjectIntegration(
  tenantId: string,
  projectIdOrKey: string
): Promise<{
  projectId: string;
  projectKey: string;
  stored: StoredProjectIntegration;
  contextDocs: Record<string, unknown>;
} | null> {
  const needle = projectIdOrKey.trim();
  if (!needle) return null;

  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    const target = mem.projects.find(
      (p) =>
        p.tenantId === tenantId &&
        (p.id === needle || p.projectKey.toUpperCase() === needle.toUpperCase())
    );
    if (!target) return null;
    const raw = mem.projectSecrets[target.id] ?? {
      gitProvider: target.integrationConfig.gitProvider || 'github',
      gitlabBaseUrl: target.integrationConfig.gitlabBaseUrl || '',
      githubRepo: target.integrationConfig.githubRepo,
      jiraSiteUrl: target.integrationConfig.jiraSiteUrl,
      jiraProjectKey: target.integrationConfig.jiraProjectKey,
      jiraEmail: target.integrationConfig.jiraEmail || '',
      aiProvider: target.integrationConfig.aiProvider || 'inherit',
      aiModel: target.integrationConfig.aiModel || '',
      aiApiKeys: [],
      activeAiKeyId: target.integrationConfig.activeAiKeyId,
      aiAutoFallback: Boolean(target.integrationConfig.aiAutoFallback),
      workingBranch: target.integrationConfig.workingBranch || 'develop',
      protectedBranch: target.integrationConfig.protectedBranch || 'master',
    };
    return {
      projectId: target.id,
      projectKey: target.projectKey,
      stored: raw,
      contextDocs: target.contextDocs as Record<string, unknown>,
    };
  }

  const res = await dbQuery(
    `SELECT id, project_key, context_docs
     FROM projects
     WHERE tenant_id = $1 AND (id = $2 OR UPPER(project_key) = UPPER($2))
     LIMIT 1`,
    [tenantId, needle]
  );
  if (res.rows.length === 0) return null;
  const row = res.rows[0];
  const rawDocs = (row.context_docs && typeof row.context_docs === 'object'
    ? row.context_docs
    : {}) as Record<string, unknown>;
  const rawInt = (rawDocs.__integration && typeof rawDocs.__integration === 'object'
    ? rawDocs.__integration
    : {}) as Partial<StoredProjectIntegration>;

  const { __integration: _ignored, ...cleanDocs } = rawDocs;
  void _ignored;

  return {
    projectId: String(row.id),
    projectKey: String(row.project_key),
    stored: {
      gitProvider: rawInt.gitProvider === 'gitlab' ? 'gitlab' : 'github',
      gitlabBaseUrl: rawInt.gitlabBaseUrl || '',
      githubRepo: rawInt.githubRepo || '',
      githubWebhookSecret: rawInt.githubWebhookSecret,
      githubToken: rawInt.githubToken,
      jiraSiteUrl: rawInt.jiraSiteUrl || '',
      jiraProjectKey: rawInt.jiraProjectKey || String(row.project_key),
      jiraWebhookSecret: rawInt.jiraWebhookSecret,
      jiraEmail: rawInt.jiraEmail || '',
      jiraApiToken: rawInt.jiraApiToken,
      aiProvider: rawInt.aiProvider || 'inherit',
      aiModel: rawInt.aiModel || '',
      aiApiKey: rawInt.aiApiKey,
      aiApiKeys: Array.isArray(rawInt.aiApiKeys) ? rawInt.aiApiKeys : undefined,
      activeAiKeyId: rawInt.activeAiKeyId,
      aiAutoFallback: Boolean(rawInt.aiAutoFallback),
      workingBranch: rawInt.workingBranch || 'develop',
      protectedBranch: rawInt.protectedBranch || 'master',
    },
    contextDocs: cleanDocs,
  };
}

/**
 * Server-only helper that decrypts stored project secrets for live API execution.
 * NEVER return the output of this function directly in list/status HTTP responses.
 */
export async function getProjectDecryptedSecrets(
  tenantId: string,
  projectIdOrKey: string
): Promise<DecryptedProjectSecrets | null> {
  const raw = await getRawStoredProjectIntegration(tenantId, projectIdOrKey);
  if (!raw) return null;
  const s = raw.stored;
  const storedKeys = normalizeExistingStoredAiKeys(s);
  const decryptedAiKeys: DecryptedProjectAiKey[] = storedKeys.map((k) => ({
    id: k.id,
    label: k.label,
    provider: k.provider,
    model: k.model || '',
    apiKey: decryptSecret(k.apiKey),
  }));
  const resolvedActiveKeyId =
    s.activeAiKeyId && decryptedAiKeys.some((k) => k.id === s.activeAiKeyId)
      ? s.activeAiKeyId
      : !s.aiApiKeys && decryptedAiKeys.length === 1 && s.aiProvider !== 'none'
      ? decryptedAiKeys[0].id
      : undefined;
  const activeKey = resolvedActiveKeyId
    ? decryptedAiKeys.find((k) => k.id === resolvedActiveKeyId)
    : undefined;

  const resolvedGitProvider: GitProviderChoice =
    s.gitProvider === 'gitlab' || isLikelyGitlabUrl(s.githubRepo || '') ? 'gitlab' : 'github';

  return {
    projectId: raw.projectId,
    projectKey: raw.projectKey,
    gitProvider: resolvedGitProvider,
    gitlabBaseUrl:
      resolvedGitProvider === 'gitlab' ? normalizeGitlabBaseUrl(s.gitlabBaseUrl) : '',
    githubRepo: s.githubRepo || '',
    githubToken: decryptSecret(s.githubToken),
    githubWebhookSecret: decryptSecret(s.githubWebhookSecret),
    jiraSiteUrl: s.jiraSiteUrl || '',
    jiraProjectKey: s.jiraProjectKey || raw.projectKey,
    jiraEmail: s.jiraEmail || '',
    jiraApiToken: decryptSecret(s.jiraApiToken),
    jiraWebhookSecret: decryptSecret(s.jiraWebhookSecret),
    aiProvider: activeKey ? activeKey.provider : s.aiProvider || 'inherit',
    aiModel: activeKey ? activeKey.model : s.aiModel || '',
    aiApiKey: activeKey ? activeKey.apiKey : decryptSecret(s.aiApiKey),
    aiApiKeys: decryptedAiKeys,
    activeAiKeyId: resolvedActiveKeyId,
    aiAutoFallback: Boolean(s.aiAutoFallback),
    workingBranch: s.workingBranch || 'develop',
    protectedBranch: s.protectedBranch || 'master',
  };
}

/**
 * On-demand reveal for webhook HMAC secrets ONLY (never PATs/API keys). Logs an audit event.
 */
export async function revealProjectWebhookSecret(
  tenantId: string,
  projectIdOrKey: string,
  kind: 'github' | 'jira',
  actor = 'Workspace Admin'
): Promise<{ projectKey: string; secret: string } | null> {
  const secrets = await getProjectDecryptedSecrets(tenantId, projectIdOrKey);
  if (!secrets) return null;
  const secret = kind === 'github' ? secrets.githubWebhookSecret : secrets.jiraWebhookSecret;
  await logActivityEvent(tenantId, {
    ticketKey: secrets.projectKey,
    agentId: 'Security',
    level: 'INFO',
    summary: `Webhook secret (${kind.toUpperCase()}) viewed for project ${secrets.projectKey} by ${actor}.`,
  }).catch(() => {});
  return { projectKey: secrets.projectKey, secret };
}

/**
 * Rotates a project's GitHub or Jira webhook HMAC secret to a fresh CSPRNG random secret.
 */
export async function rotateProjectWebhookSecret(
  tenantId: string,
  projectIdOrKey: string,
  kind: 'github' | 'jira',
  actor = 'Workspace Admin'
): Promise<{ project: DbProjectRecord; secret: string } | null> {
  const existing = (await listProjects(tenantId)).find(
    (p) =>
      p.id === projectIdOrKey || p.projectKey.toUpperCase() === projectIdOrKey.trim().toUpperCase()
  );
  if (!existing) return null;

  const updated = await updateProjectIntegration(
    tenantId,
    existing.id,
    kind === 'github'
      ? { rotateGithubWebhookSecret: true }
      : { rotateJiraWebhookSecret: true }
  );
  if (!updated) return null;

  const decrypted = await getProjectDecryptedSecrets(tenantId, updated.id);
  const newSecret =
    kind === 'github'
      ? decrypted?.githubWebhookSecret || ''
      : decrypted?.jiraWebhookSecret || '';

  await logActivityEvent(tenantId, {
    ticketKey: updated.projectKey,
    agentId: 'Security',
    level: 'SUCCESS',
    summary: `Rotated ${kind.toUpperCase()} webhook secret for project ${updated.projectKey} by ${actor}.`,
  }).catch(() => {});

  return { project: updated, secret: newSecret };
}

export async function updateProjectIntegration(
  tenantId: string,
  projectId: string,
  updates: Partial<ProjectIntegrationConfig>
): Promise<DbProjectRecord | null> {
  await ensureFlexibleBranchConstraints();
  const existing = (await listProjects(tenantId)).find((p) => p.id === projectId);
  const rawExisting = await getRawStoredProjectIntegration(tenantId, projectId);
  if (!existing || !rawExisting) return null;

  const nextStored = buildStoredIntegration({
    projectKey: existing.projectKey,
    incoming: updates,
    existing: rawExisting.stored,
    isCreate: false,
  });

  const { workingBranch, protectedBranch } = nextStored;
  const protectedList = Array.from(new Set([protectedBranch, 'master', 'main', workingBranch]));
  const sanitizedConfig = sanitizeIntegrationConfig(
    nextStored,
    existing.projectKey,
    nextStored.githubRepo,
    existing.repositories
  );

  const jiraConnected = Boolean(
    nextStored.jiraSiteUrl &&
      (nextStored.jiraEmail || process.env.JIRA_EMAIL) &&
      (decryptSecret(nextStored.jiraApiToken) || process.env.JIRA_API_TOKEN)
  );
  const nextTicketSystemState =
    existing.ticketSystem === 'Jira'
      ? jiraConnected
        ? 'Connected'
        : nextStored.jiraSiteUrl
        ? 'Authentication required'
        : 'Not connected'
      : existing.ticketSystemState;

  const isMultiRepo = existing.repositories.length > 1;
  const hasProjectGitToken = Boolean(
    sanitizedConfig.hasGithubToken ||
      process.env.GITHUB_TOKEN?.trim() ||
      process.env.GITLAB_TOKEN?.trim()
  );

  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    mem.projectSecrets[projectId] = nextStored;
    existing.integrationConfig = sanitizedConfig;
    existing.ticketSystemState = nextTicketSystemState;
    if (isMultiRepo) {
      // Preserve individual repository names, roles, and per-repo branch policies on multi-repo projects!
      existing.repositories = existing.repositories.map((repo) => ({
        ...repo,
        connectionState:
          repo.hasTokenOverride || hasProjectGitToken ? 'Connected' : 'Authentication required',
      }));
    } else {
      existing.repositories = existing.repositories.map((repo) => ({
        ...repo,
        name: nextStored.githubRepo
          ? nextStored.githubRepo.split('/').pop() || nextStored.githubRepo
          : repo.name,
        fullName: nextStored.githubRepo || repo.fullName,
        defaultBranch: workingBranch,
        protectedBranches: protectedList,
        connectionState:
          repo.hasTokenOverride || hasProjectGitToken ? 'Connected' : 'Authentication required',
      }));
    }
    return existing;
  }

  return withTransaction(async (client) => {
    const nextDocs = {
      ...rawExisting.contextDocs,
      __integration: nextStored,
    };
    const res = await client.query(
      `UPDATE projects
       SET context_docs = $1::jsonb,
           ticket_system_state = $2
       WHERE tenant_id = $3 AND id = $4
       RETURNING id, tenant_id, project_key, name, description, tech_stack,
                 ticket_system, ticket_system_state, readiness, workflow_settings,
                 context_docs, environment, created_at`,
      [JSON.stringify(nextDocs), nextTicketSystemState, tenantId, projectId]
    );

    const repoConnState = hasProjectGitToken ? 'Connected' : 'Authentication required';

    if (isMultiRepo) {
      // Update connection_state only for repos without a per-repo token override; do NOT clobber per-repo branches/names
      await client.query(
        `UPDATE repositories
         SET connection_state = CASE WHEN encrypted_token IS NOT NULL THEN 'Connected' ELSE $1 END
         WHERE tenant_id = $2 AND project_id = $3`,
        [repoConnState, tenantId, projectId]
      );
    } else if (nextStored.githubRepo) {
      const shortName = nextStored.githubRepo.split('/').pop() || nextStored.githubRepo;
      const repoId = existing.repositories[0]?.id || `repo-${crypto.randomUUID().slice(0, 8)}`;
      await client.query(
        `INSERT INTO repositories (id, tenant_id, project_id, name, full_name, git_provider, gitlab_base_url, default_branch, protected_branches, connection_state, is_default, is_active, last_synced_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, TRUE, TRUE, NOW())
         ON CONFLICT (tenant_id, full_name) DO UPDATE
         SET project_id = EXCLUDED.project_id,
             git_provider = EXCLUDED.git_provider,
             gitlab_base_url = EXCLUDED.gitlab_base_url,
             default_branch = EXCLUDED.default_branch,
             protected_branches = EXCLUDED.protected_branches,
             connection_state = EXCLUDED.connection_state,
             last_synced_at = NOW()`,
        [
          repoId,
          tenantId,
          projectId,
          shortName,
          nextStored.githubRepo,
          nextStored.gitProvider || 'github',
          nextStored.gitlabBaseUrl || '',
          workingBranch,
          protectedList,
          repoConnState,
        ]
      );
    } else {
      await client.query(
        `UPDATE repositories
         SET default_branch = $1, protected_branches = $2, connection_state = $3
         WHERE tenant_id = $4 AND project_id = $5`,
        [workingBranch, protectedList, repoConnState, tenantId, projectId]
      );
    }

    await client.query(
      `INSERT INTO activity_events (tenant_id, agent_id, level, summary)
       VALUES ($1, 'Orchestrator', 'INFO', $2)`,
      [
        tenantId,
        `Updated encrypted credentials & branches for project ${existing.projectKey} (working: ${workingBranch}, protected master: ${protectedBranch}).`,
      ]
    );

    const updatedList = await listProjects(tenantId);
    return updatedList.find((p) => p.id === projectId) ?? mapProjectRow(res.rows[0], existing.repositories);
  });
}

// =============================================================================
// Multi-Repository Management CRUD & Per-Repo Secret Resolution
// =============================================================================

export async function addProjectRepository(
  tenantId: string,
  projectId: string,
  input: RepositoryInput,
  actor = 'Workspace Admin'
): Promise<{ project: DbProjectRecord; repository: DbRepoRecord } | null> {
  await ensureFlexibleBranchConstraints();
  const existing = (await listProjects(tenantId)).find((p) => p.id === projectId);
  if (!existing) return null;

  const projectDefaults = {
    gitProvider: existing.integrationConfig.gitProvider || 'github',
    gitlabBaseUrl: existing.integrationConfig.gitlabBaseUrl || '',
    workingBranch: existing.integrationConfig.workingBranch || 'develop',
    protectedBranch: existing.integrationConfig.protectedBranch || 'master',
    techStack: existing.techStack,
  };

  const nr = normalizeAndValidateRepositoryInput({
    input,
    projectDefaults,
  });

  const duplicate = existing.repositories.find(
    (r) => normalizeRepoIdentifier(r.fullName) === normalizeRepoIdentifier(nr.fullName)
  );
  if (duplicate) {
    throw new Error(
      `Repository "${nr.fullName}" is already registered on project "${existing.projectKey}".`
    );
  }

  const hasProjectGitToken = Boolean(
    existing.integrationConfig.hasGithubToken ||
      process.env.GITHUB_TOKEN?.trim() ||
      process.env.GITLAB_TOKEN?.trim()
  );
  const connState =
    nr.hasTokenOverride || hasProjectGitToken ? 'Connected' : 'Authentication required';
  const isDefault = nr.isDefault || existing.repositories.length === 0;
  const now = new Date().toISOString();

  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    if (isDefault) {
      for (const r of existing.repositories) r.isDefault = false;
    }
    const newRepo: DbRepoRecord = {
      id: nr.id,
      projectId,
      name: nr.name,
      fullName: nr.fullName,
      role: nr.role,
      label: nr.label,
      gitProvider: nr.gitProvider,
      gitlabBaseUrl: nr.gitlabBaseUrl,
      hasTokenOverride: nr.hasTokenOverride,
      tokenOverrideMask: nr.tokenOverrideMask,
      routingTags: nr.routingTags,
      techStack: nr.techStack,
      testCommand: nr.testCommand,
      description: nr.description,
      isDefault,
      isActive: nr.isActive,
      defaultBranch: nr.workingBranch,
      protectedBranches: nr.protectedBranches,
      connectionState: connState,
      lastSyncedAt: now,
    };
    existing.repositories.push(newRepo);
    if (nr.encryptedToken) {
      mem.repoSecrets[newRepo.id] = nr.encryptedToken;
    }
    if (!existing.integrationConfig.githubRepo || isDefault) {
      existing.integrationConfig.githubRepo = newRepo.fullName;
    }
    mem.events.unshift({
      id: `evt-${crypto.randomUUID().slice(0, 8)}`,
      tenantId,
      ticketId: null,
      ticketKey: existing.projectKey,
      agentId: 'Orchestrator',
      level: 'SUCCESS',
      summary: `Added [${newRepo.role.toUpperCase()}] repository "${newRepo.fullName}" (branch: ${newRepo.defaultBranch}) to project ${existing.projectKey} by ${actor}.`,
      technicalLog: null,
      createdAt: now,
    });
    return { project: existing, repository: newRepo };
  }

  return withTransaction(async (client) => {
    if (isDefault) {
      await client.query(
        `UPDATE repositories SET is_default = FALSE WHERE tenant_id = $1 AND project_id = $2`,
        [tenantId, projectId]
      );
    }
    const rowRes = await client.query(
      `INSERT INTO repositories (
        id, tenant_id, project_id, name, full_name, role, label, git_provider, gitlab_base_url,
        encrypted_token, routing_tags, tech_stack, test_command, description,
        is_default, is_active, default_branch, protected_branches, connection_state, last_synced_at
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, NOW())
       RETURNING id, project_id, name, full_name, role, label, git_provider, gitlab_base_url,
                 encrypted_token, routing_tags, tech_stack, test_command, description,
                 is_default, is_active, default_branch, protected_branches,
                 connection_state, last_synced_at, created_at`,
      [
        nr.id,
        tenantId,
        projectId,
        nr.name,
        nr.fullName,
        nr.role,
        nr.label,
        nr.gitProvider,
        nr.gitlabBaseUrl,
        nr.encryptedToken ?? null,
        nr.routingTags,
        nr.techStack,
        nr.testCommand,
        nr.description,
        isDefault,
        nr.isActive,
        nr.workingBranch,
        nr.protectedBranches,
        connState,
      ]
    );
    const createdRepo = mapRepoRow(rowRes.rows[0]);
    await client.query(
      `INSERT INTO activity_events (tenant_id, ticket_key, agent_id, level, summary)
       VALUES ($1, $2, 'Orchestrator', 'SUCCESS', $3)`,
      [
        tenantId,
        existing.projectKey,
        `Added [${createdRepo.role.toUpperCase()}] repository "${createdRepo.fullName}" (branch: ${createdRepo.defaultBranch}) to project ${existing.projectKey} by ${actor}.`,
      ]
    );
    const updatedList = await listProjects(tenantId);
    const updatedProject = updatedList.find((p) => p.id === projectId) ?? {
      ...existing,
      repositories: [...existing.repositories, createdRepo],
    };
    return { project: updatedProject, repository: createdRepo };
  });
}

export async function updateProjectRepository(
  tenantId: string,
  projectId: string,
  repoId: string,
  updates: Partial<RepositoryInput>,
  actor = 'Workspace Admin'
): Promise<{ project: DbProjectRecord; repository: DbRepoRecord } | null> {
  await ensureFlexibleBranchConstraints();
  const existing = (await listProjects(tenantId)).find((p) => p.id === projectId);
  if (!existing) return null;
  const targetRepo = existing.repositories.find((r) => r.id === repoId);
  if (!targetRepo) return null;

  let existingEncryptedToken: string | undefined;
  if (!isDatabaseConfigured()) {
    existingEncryptedToken = getMemoryStore().repoSecrets[repoId];
  } else {
    const tokRes = await dbQuery(
      `SELECT encrypted_token FROM repositories WHERE tenant_id = $1 AND project_id = $2 AND id = $3 LIMIT 1`,
      [tenantId, projectId, repoId]
    );
    existingEncryptedToken =
      typeof tokRes.rows[0]?.encrypted_token === 'string'
        ? tokRes.rows[0].encrypted_token
        : undefined;
  }

  const currentProtected = getRepoPrimaryProtectedBranch(
    targetRepo,
    existing.integrationConfig.protectedBranch || 'master'
  );
  const mergedInput: RepositoryInput = {
    id: targetRepo.id,
    fullName: updates.fullName ?? targetRepo.fullName,
    name: updates.name ?? targetRepo.name,
    role: updates.role ?? targetRepo.role,
    label: updates.label ?? targetRepo.label,
    gitProvider: updates.gitProvider ?? targetRepo.gitProvider,
    gitlabBaseUrl: updates.gitlabBaseUrl ?? targetRepo.gitlabBaseUrl,
    gitToken: updates.gitToken,
    clearGitToken: updates.clearGitToken,
    workingBranch: updates.workingBranch ?? targetRepo.defaultBranch,
    protectedBranch: updates.protectedBranch ?? currentProtected,
    routingTags: updates.routingTags ?? targetRepo.routingTags,
    techStack: updates.techStack ?? targetRepo.techStack,
    testCommand: updates.testCommand ?? targetRepo.testCommand,
    description: updates.description ?? targetRepo.description,
    isDefault: updates.isDefault ?? targetRepo.isDefault,
    isActive: updates.isActive ?? targetRepo.isActive,
  };

  const nr = normalizeAndValidateRepositoryInput({
    input: mergedInput,
    projectDefaults: {
      gitProvider: existing.integrationConfig.gitProvider || 'github',
      gitlabBaseUrl: existing.integrationConfig.gitlabBaseUrl || '',
      workingBranch: existing.integrationConfig.workingBranch || 'develop',
      protectedBranch: existing.integrationConfig.protectedBranch || 'master',
      techStack: existing.techStack,
    },
    existingEncryptedToken,
  });

  const duplicate = existing.repositories.find(
    (r) =>
      r.id !== repoId &&
      normalizeRepoIdentifier(r.fullName) === normalizeRepoIdentifier(nr.fullName)
  );
  if (duplicate) {
    throw new Error(
      `Another repository "${nr.fullName}" already exists on project "${existing.projectKey}".`
    );
  }

  const hasProjectGitToken = Boolean(
    existing.integrationConfig.hasGithubToken ||
      process.env.GITHUB_TOKEN?.trim() ||
      process.env.GITLAB_TOKEN?.trim()
  );
  const connState =
    nr.hasTokenOverride || hasProjectGitToken ? 'Connected' : 'Authentication required';
  const now = new Date().toISOString();

  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    if (nr.isDefault) {
      for (const r of existing.repositories) r.isDefault = false;
    }
    const updatedRepo: DbRepoRecord = {
      ...targetRepo,
      name: nr.name,
      fullName: nr.fullName,
      role: nr.role,
      label: nr.label,
      gitProvider: nr.gitProvider,
      gitlabBaseUrl: nr.gitlabBaseUrl,
      hasTokenOverride: nr.hasTokenOverride,
      tokenOverrideMask: nr.tokenOverrideMask,
      routingTags: nr.routingTags,
      techStack: nr.techStack,
      testCommand: nr.testCommand,
      description: nr.description,
      isDefault: nr.isDefault,
      isActive: nr.isActive,
      defaultBranch: nr.workingBranch,
      protectedBranches: nr.protectedBranches,
      connectionState: connState,
      lastSyncedAt: now,
    };
    existing.repositories = existing.repositories.map((r) => (r.id === repoId ? updatedRepo : r));
    if (nr.encryptedToken) {
      mem.repoSecrets[repoId] = nr.encryptedToken;
    } else {
      delete mem.repoSecrets[repoId];
    }
    mem.events.unshift({
      id: `evt-${crypto.randomUUID().slice(0, 8)}`,
      tenantId,
      ticketId: null,
      ticketKey: existing.projectKey,
      agentId: 'Orchestrator',
      level: 'INFO',
      summary: `Updated [${updatedRepo.role.toUpperCase()}] repository "${updatedRepo.fullName}" (branch: ${updatedRepo.defaultBranch}) by ${actor}.`,
      technicalLog: null,
      createdAt: now,
    });
    return { project: existing, repository: updatedRepo };
  }

  return withTransaction(async (client) => {
    if (nr.isDefault) {
      await client.query(
        `UPDATE repositories SET is_default = FALSE WHERE tenant_id = $1 AND project_id = $2 AND id <> $3`,
        [tenantId, projectId, repoId]
      );
    }
    const rowRes = await client.query(
      `UPDATE repositories
       SET name = $1,
           full_name = $2,
           role = $3,
           label = $4,
           git_provider = $5,
           gitlab_base_url = $6,
           encrypted_token = $7,
           routing_tags = $8,
           tech_stack = $9,
           test_command = $10,
           description = $11,
           is_default = $12,
           is_active = $13,
           default_branch = $14,
           protected_branches = $15,
           connection_state = $16,
           last_synced_at = NOW()
       WHERE tenant_id = $17 AND project_id = $18 AND id = $19
       RETURNING id, project_id, name, full_name, role, label, git_provider, gitlab_base_url,
                 encrypted_token, routing_tags, tech_stack, test_command, description,
                 is_default, is_active, default_branch, protected_branches,
                 connection_state, last_synced_at, created_at`,
      [
        nr.name,
        nr.fullName,
        nr.role,
        nr.label,
        nr.gitProvider,
        nr.gitlabBaseUrl,
        nr.encryptedToken ?? null,
        nr.routingTags,
        nr.techStack,
        nr.testCommand,
        nr.description,
        nr.isDefault,
        nr.isActive,
        nr.workingBranch,
        nr.protectedBranches,
        connState,
        tenantId,
        projectId,
        repoId,
      ]
    );
    const updatedRepo = mapRepoRow(rowRes.rows[0]);
    await client.query(
      `INSERT INTO activity_events (tenant_id, ticket_key, agent_id, level, summary)
       VALUES ($1, $2, 'Orchestrator', 'INFO', $3)`,
      [
        tenantId,
        existing.projectKey,
        `Updated [${updatedRepo.role.toUpperCase()}] repository "${updatedRepo.fullName}" (branch: ${updatedRepo.defaultBranch}) by ${actor}.`,
      ]
    );
    const updatedList = await listProjects(tenantId);
    const updatedProject = updatedList.find((p) => p.id === projectId) ?? existing;
    return { project: updatedProject, repository: updatedRepo };
  });
}

export async function deleteOrArchiveProjectRepository(
  tenantId: string,
  projectId: string,
  repoId: string,
  options: { archiveOnly?: boolean; actor?: string } = {}
): Promise<
  | { ok: true; action: 'deleted' | 'archived'; project: DbProjectRecord }
  | { ok: false; code: string; message: string; status: number }
> {
  await ensureFlexibleBranchConstraints();
  const existing = (await listProjects(tenantId)).find((p) => p.id === projectId);
  if (!existing) {
    return { ok: false, code: 'NOT_FOUND', message: `Project "${projectId}" not found.`, status: 404 };
  }
  const targetRepo = existing.repositories.find((r) => r.id === repoId);
  if (!targetRepo) {
    return { ok: false, code: 'NOT_FOUND', message: `Repository "${repoId}" not found.`, status: 404 };
  }

  const actor = options.actor || 'Workspace Admin';
  const terminalStates = new Set<WorkflowState>(['MERGED_TO_DEVELOP', 'STOPPED', 'REJECTED', 'STALLED']);

  // Check if active (non-terminal) tickets reference this repository
  const tickets = await listTickets(tenantId, { limit: 200 });
  const activeLinkedTickets = tickets.filter(
    (t) =>
      t.projectId === projectId &&
      !terminalStates.has(t.state) &&
      (t.repositoryId === repoId ||
        normalizeRepoIdentifier(t.repositoryName) === normalizeRepoIdentifier(targetRepo.fullName))
  );

  if (!options.archiveOnly && activeLinkedTickets.length > 0) {
    return {
      ok: false,
      code: 'REPO_HAS_ACTIVE_TICKETS',
      message: `Cannot hard-delete repository "${targetRepo.fullName}" because ${activeLinkedTickets.length} active ticket(s) (${activeLinkedTickets
        .slice(0, 3)
        .map((t) => t.ticketKey)
        .join(', ')}) are still running on it. Archive the repository instead or finish/stop active tickets first.`,
      status: 409,
    };
  }

  if (options.archiveOnly) {
    const updated = await updateProjectRepository(
      tenantId,
      projectId,
      repoId,
      { isActive: false, isDefault: false },
      actor
    );
    if (!updated) {
      return { ok: false, code: 'NOT_FOUND', message: 'Repository not found.', status: 404 };
    }
    return { ok: true, action: 'archived', project: updated.project };
  }

  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    existing.repositories = existing.repositories.filter((r) => r.id !== repoId);
    delete mem.repoSecrets[repoId];
    if (existing.repositories.length > 0 && !existing.repositories.some((r) => r.isDefault)) {
      const firstActive = getActiveRepositories(existing.repositories)[0] ?? existing.repositories[0];
      if (firstActive) firstActive.isDefault = true;
    }
    mem.events.unshift({
      id: `evt-${crypto.randomUUID().slice(0, 8)}`,
      tenantId,
      ticketId: null,
      ticketKey: existing.projectKey,
      agentId: 'Orchestrator',
      level: 'WARNING',
      summary: `Removed repository "${targetRepo.fullName}" from project ${existing.projectKey} by ${actor}.`,
      technicalLog: null,
      createdAt: new Date().toISOString(),
    });
    return { ok: true, action: 'deleted', project: existing };
  }

  await withTransaction(async (client) => {
    await client.query(
      `DELETE FROM repositories WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
      [tenantId, projectId, repoId]
    );
    await client.query(
      `INSERT INTO activity_events (tenant_id, ticket_key, agent_id, level, summary)
       VALUES ($1, $2, 'Orchestrator', 'WARNING', $3)`,
      [
        tenantId,
        existing.projectKey,
        `Removed repository "${targetRepo.fullName}" from project ${existing.projectKey} by ${actor}.`,
      ]
    );
  });

  const refreshed = (await listProjects(tenantId)).find((p) => p.id === projectId) ?? {
    ...existing,
    repositories: existing.repositories.filter((r) => r.id !== repoId),
  };
  return { ok: true, action: 'deleted', project: refreshed };
}

export async function getDecryptedRepoToken(
  tenantId: string,
  projectId: string,
  repoId?: string | null
): Promise<string> {
  if (repoId) {
    if (!isDatabaseConfigured()) {
      const enc = getMemoryStore().repoSecrets[repoId];
      const dec = decryptSecret(enc);
      if (dec) return dec;
    } else {
      const res = await dbQuery(
        `SELECT encrypted_token FROM repositories WHERE tenant_id = $1 AND project_id = $2 AND id = $3 LIMIT 1`,
        [tenantId, projectId, repoId]
      ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
      const raw = typeof res.rows[0]?.encrypted_token === 'string' ? res.rows[0].encrypted_token : undefined;
      const dec = decryptSecret(raw);
      if (dec) return dec;
    }
  }
  const projectSecrets = await getProjectDecryptedSecrets(tenantId, projectId);
  return projectSecrets?.githubToken || '';
}

const PRE_DEV_REPO_CHANGE_STATES = new Set<WorkflowState>([
  'NEW',
  'ANALYZING',
  'NEEDS_INFO',
  'SPEC_APPROVAL',
  'READY_FOR_DEV',
]);

/**
 * Assigns or changes a ticket's target repository ONLY before DEVELOPING starts.
 * Once A2 has branched/committed code (DEVELOPING or later), repository_id is IMMUTABLE
 * to guarantee zero cross-repo commits or PR SHA mismatches.
 */
export async function assignTicketRepository(
  tenantId: string,
  ticketIdOrKey: string,
  repositoryId: string,
  actor = 'Workspace Admin'
): Promise<
  | { ok: true; ticket: DbTicketRecord; repository: DbRepoRecord }
  | { ok: false; code: string; message: string; status: number }
> {
  await ensureFlexibleBranchConstraints();
  const detail = await getTicketDetail(tenantId, ticketIdOrKey);
  if (!detail) {
    return { ok: false, code: 'NOT_FOUND', message: `Ticket "${ticketIdOrKey}" not found.`, status: 404 };
  }
  const { ticket } = detail;
  if (!PRE_DEV_REPO_CHANGE_STATES.has(ticket.state)) {
    return {
      ok: false,
      code: 'REPO_LOCKED_AFTER_DEV',
      message: `Cannot change repository for ${ticket.ticketKey} while in state "${ticket.state}". Repository is locked once development starts to prevent wrong-repo commits.`,
      status: 409,
    };
  }

  const project = (await listProjects(tenantId)).find((p) => p.id === ticket.projectId);
  if (!project) {
    return { ok: false, code: 'NOT_FOUND', message: 'Parent project not found.', status: 404 };
  }
  const repo = project.repositories.find((r) => r.id === repositoryId);
  if (!repo) {
    return {
      ok: false,
      code: 'INVALID_REPOSITORY',
      message: `Repository "${repositoryId}" does not belong to project "${project.projectKey}".`,
      status: 400,
    };
  }
  if (repo.isActive === false) {
    return {
      ok: false,
      code: 'REPOSITORY_ARCHIVED',
      message: `Repository "${repo.fullName}" is archived and cannot receive new tasks.`,
      status: 400,
    };
  }

  const nextBranch = (repo.defaultBranch || 'develop').trim();
  const primaryProtected = getRepoPrimaryProtectedBranch(
    repo,
    project.integrationConfig.protectedBranch || 'master'
  );
  const branchCheck = validateBranchTarget(nextBranch, {
    allowedTargetBranch: nextBranch,
    protectedBranch: primaryProtected,
  });
  if (!branchCheck.allowed) {
    return {
      ok: false,
      code: 'FORBIDDEN_TARGET_BRANCH',
      message: branchCheck.reason || `Branch "${nextBranch}" is not allowed.`,
      status: 403,
    };
  }

  const now = new Date().toISOString();
  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    const target = mem.tickets.find((t) => t.id === ticket.id);
    if (!target) {
      return { ok: false, code: 'NOT_FOUND', message: 'Ticket not found.', status: 404 };
    }
    target.repositoryId = repo.id;
    target.repositoryName = repo.fullName;
    target.targetBranch = nextBranch;
    target.updatedAt = now;
    mem.events.unshift({
      id: `evt-${crypto.randomUUID().slice(0, 8)}`,
      tenantId,
      ticketId: ticket.id,
      ticketKey: ticket.ticketKey,
      agentId: 'Orchestrator',
      level: 'SUCCESS',
      summary: `Locked ${ticket.ticketKey} target repository to [${repo.role.toUpperCase()}] ${repo.fullName} (branch: ${nextBranch}) by ${actor}.`,
      technicalLog: null,
      createdAt: now,
    });
    return { ok: true, ticket: target, repository: repo };
  }

  const updated = await withTransaction(async (client) => {
    const res = await client.query(
      `UPDATE tickets
       SET repository_id = $1,
           repository_name = $2,
           target_branch = $3,
           updated_at = NOW()
       WHERE tenant_id = $4 AND id = $5
       RETURNING *`,
      [repo.id, repo.fullName, nextBranch, tenantId, ticket.id]
    );
    await client.query(
      `INSERT INTO activity_events (tenant_id, ticket_id, ticket_key, agent_id, level, summary)
       VALUES ($1, $2, $3, 'Orchestrator', 'SUCCESS', $4)`,
      [
        tenantId,
        ticket.id,
        ticket.ticketKey,
        `Locked ${ticket.ticketKey} target repository to [${repo.role.toUpperCase()}] ${repo.fullName} (branch: ${nextBranch}) by ${actor}.`,
      ]
    );
    return mapTicketRow(res.rows[0]);
  });

  return { ok: true, ticket: updated, repository: repo };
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
    delete mem.projectSecrets[target.id];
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
  const projectId = input.projectId || matchedProject?.id;
  if (!projectId) {
    return {
      ok: false,
      code: 'NO_PROJECT_CONFIGURED',
      message: 'No project configured yet. Add a GitHub project on /projects first.',
      status: 400,
    };
  }

  // Resolve target repository safely (NEVER silently pick repositories[0] on multi-repo projects!)
  const repoResolution = resolveTicketRepository(matchedProject, {
    repositoryId: input.repositoryId,
    repositoryName: input.repositoryName,
  });

  if (repoResolution.reason === 'AMBIGUOUS_MULTI_REPO' && !input.allowUnresolvedRepo) {
    const candidateNames = repoResolution.candidates
      .map((r) => `[${(r.role || 'repo').toUpperCase()}] ${r.fullName}`)
      .join(', ');
    return {
      ok: false,
      code: 'REPOSITORY_REQUIRED',
      message: `Project "${matchedProject?.projectKey || projectId}" has multiple repositories (${candidateNames}). Select an explicit target repository before creating the ticket.`,
      status: 400,
    };
  }

  if (repoResolution.repo && repoResolution.repo.isActive === false) {
    return {
      ok: false,
      code: 'REPOSITORY_ARCHIVED',
      message: `Repository "${repoResolution.repo.fullName}" is archived and cannot receive new tickets.`,
      status: 400,
    };
  }

  const selectedRepo = repoResolution.repo;
  const repoWorkingBranch =
    selectedRepo?.defaultBranch?.trim() ||
    matchedProject?.integrationConfig.workingBranch?.trim() ||
    matchedProject?.repositories[0]?.defaultBranch?.trim() ||
    'develop';
  const repoProtectedBranch = selectedRepo
    ? getRepoPrimaryProtectedBranch(
        selectedRepo,
        matchedProject?.integrationConfig.protectedBranch?.trim() || 'master'
      )
    : matchedProject?.integrationConfig.protectedBranch?.trim() || 'master';

  const targetBranch = (input.targetBranch || repoWorkingBranch || 'develop').trim();
  const branchCheck = validateBranchTarget(targetBranch, {
    allowedTargetBranch: repoWorkingBranch,
    protectedBranch: repoProtectedBranch,
  });
  if (!branchCheck.allowed) {
    return {
      ok: false,
      code: 'FORBIDDEN_TARGET_BRANCH',
      message:
        branchCheck.reason ||
        `Only "${repoWorkingBranch}" branch is permitted for autonomous tickets on this repository.`,
      status: 403,
    };
  }

  const category: TicketCategory = input.category ?? 'Bug fix';
  const outOfScope = OUT_OF_SCOPE_CATEGORIES.includes(category);
  const id = `tkt-${crypto.randomUUID().slice(0, 8)}`;
  const keyPrefix = (matchedProject?.projectKey || 'TASK').toUpperCase().replace(/[^A-Z0-9]/g, '') || 'TASK';
  const ticketKey =
    input.ticketKey?.trim().toUpperCase() || `${keyPrefix}-${Math.floor(1100 + Math.random() * 8800)}`;

  const resolvedRepoId = selectedRepo?.id ?? null;
  const resolvedRepoName =
    selectedRepo?.fullName ||
    (repoResolution.isMultiRepo && input.allowUnresolvedRepo
      ? ''
      : input.repositoryName?.trim() ||
        matchedProject?.integrationConfig.githubRepo?.trim() ||
        matchedProject?.repositories[0]?.fullName?.trim() ||
        '');
  const now = new Date().toISOString();

  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    const ticket: DbTicketRecord = {
      id,
      tenantId,
      projectId,
      repositoryId: resolvedRepoId,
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
        : resolvedRepoName
        ? `Ticket ${ticketKey} created for ${resolvedRepoName} targeting ${targetBranch} branch.`
        : `Ticket ${ticketKey} created (target repository pending human confirmation in NEEDS_INFO).`,
      technicalLog: null,
      createdAt: now,
    });
    return { ok: true, ticket };
  }

  const created = await withTransaction(async (client) => {
    const res = await client.query(
      `INSERT INTO tickets (
        id, tenant_id, project_id, repository_id, repository_name, ticket_key, title, description,
        category, priority, risk, reporter, assignee, ai_eligible, out_of_autonomous_scope,
        target_branch, state, expected_behaviour, raw_acceptance_criteria, relevant_modules
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8,
        $9, $10, $11, $12, $13, $14, $15,
        $16, 'NEW', $17, $18::jsonb, $19
      )
      RETURNING *`,
      [
        id,
        tenantId,
        projectId,
        resolvedRepoId,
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

export function resolveEscalationResumeState(
  detail: {
    transitions: DbTransitionRecord[];
    agentRuns: DbAgentRunRecord[];
    contracts: DbContractRecord[];
  },
  requestedState?: WorkflowState
): { state: WorkflowState; agentId: AgentId } {
  const STATE_AGENT: Record<string, AgentId> = {
    ANALYZING: 'A1',
    DEVELOPING: 'A2',
    TESTING: 'A3',
    IN_REVIEW: 'A4',
    MERGING: 'A5',
  };
  if (requestedState && STATE_AGENT[requestedState]) {
    return { state: requestedState, agentId: STATE_AGENT[requestedState] };
  }

  for (let i = detail.transitions.length - 1; i >= 0; i--) {
    const tr = detail.transitions[i];
    if (tr.toState === 'ESCALATED' && tr.fromState && STATE_AGENT[tr.fromState]) {
      return { state: tr.fromState, agentId: STATE_AGENT[tr.fromState] };
    }
    if (
      tr.toState === 'ESCALATED' &&
      (tr.fromState === 'TESTS_FAILED' || tr.fromState === 'CHANGES_REQUESTED')
    ) {
      return { state: 'DEVELOPING', agentId: 'A2' };
    }
  }

  for (let i = detail.agentRuns.length - 1; i >= 0; i--) {
    const run = detail.agentRuns[i];
    if (run.status === 'Failed' || run.status === 'Escalated') {
      const targetState: WorkflowState =
        run.agentId === 'A1'
          ? 'ANALYZING'
          : run.agentId === 'A3'
          ? 'TESTING'
          : run.agentId === 'A4'
          ? 'IN_REVIEW'
          : run.agentId === 'A5'
          ? 'MERGING'
          : 'DEVELOPING';
      return { state: targetState, agentId: run.agentId };
    }
  }

  const hasSpec = detail.contracts.some((c) => c.contractKind === 'RequirementSpec');
  return hasSpec ? { state: 'DEVELOPING', agentId: 'A2' } : { state: 'ANALYZING', agentId: 'A1' };
}

export async function decideApprovalRecord(
  tenantId: string,
  approvalId: string,
  params: {
    decision: 'Approved' | 'Rejected' | 'Info Requested';
    reason: string;
    actor: string;
    role: UserRole;
    retryState?: WorkflowState;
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
      const resume = resolveEscalationResumeState(detail, params.retryState);
      await updateTicketExecutionFields(tenantId, ticket.id, { escalationSummary: null }).catch(() => {});
      await transitionTicketState(tenantId, ticket.id, {
        toState: resume.state,
        reason: `Escalation resolved by ${params.actor}: ${params.reason}`,
        actor: params.actor,
        agentId: resume.agentId,
      });
    } else if (
      params.decision === 'Rejected' &&
      ['SPEC_APPROVAL', 'ANALYZING', 'NEEDS_INFO', 'ESCALATED'].includes(ticket.state)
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

export interface EscalationAiConfigInput {
  aiProvider?: 'inherit' | 'none' | 'gemini' | 'groq' | 'anthropic';
  aiModel?: string;
  aiApiKey?: string;
  activeAiKeyId?: string;
}

export function hasAiConfigUpdates(aiConfig?: EscalationAiConfigInput | null): boolean {
  if (!aiConfig) return false;
  return Boolean(
    (aiConfig.activeAiKeyId !== undefined && aiConfig.activeAiKeyId.trim()) ||
      (aiConfig.aiProvider && aiConfig.aiProvider.trim()) ||
      (aiConfig.aiModel !== undefined && aiConfig.aiModel.trim()) ||
      (aiConfig.aiApiKey && aiConfig.aiApiKey.trim())
  );
}

export async function applyProjectAiOverride(
  tenantId: string,
  projectId: string | null | undefined,
  aiConfig?: EscalationAiConfigInput | null
): Promise<DbProjectRecord | null> {
  if (!projectId || !hasAiConfigUpdates(aiConfig)) return null;
  const patch: Partial<ProjectIntegrationConfig> = {};
  const hasNewKey = Boolean(aiConfig!.aiApiKey && aiConfig!.aiApiKey.trim());
  if (!hasNewKey && aiConfig!.activeAiKeyId !== undefined && aiConfig!.activeAiKeyId.trim()) {
    patch.activeAiKeyId = aiConfig!.activeAiKeyId.trim();
  }
  if (aiConfig!.aiProvider) patch.aiProvider = aiConfig!.aiProvider;
  if (aiConfig!.aiModel !== undefined) patch.aiModel = aiConfig!.aiModel.trim();
  if (hasNewKey) patch.aiApiKey = aiConfig!.aiApiKey!.trim();
  return updateProjectIntegration(tenantId, projectId, patch);
}

export async function retryEscalatedTicket(
  tenantId: string,
  ticketIdOrKey: string,
  params: {
    actor: string;
    role: UserRole;
    reason?: string;
    retryState?: WorkflowState;
    aiConfig?: EscalationAiConfigInput | null;
  }
): Promise<
  | {
      ok: true;
      ticket: DbTicketRecord;
      resumedState: WorkflowState;
      projectUpdated: boolean;
    }
  | { ok: false; code: string; message: string; status: number }
> {
  const detail = await getTicketDetail(tenantId, ticketIdOrKey);
  if (!detail) {
    return { ok: false, code: 'NOT_FOUND', message: `Ticket "${ticketIdOrKey}" not found.`, status: 404 };
  }

  const { ticket, approvals } = detail;
  if (!['ESCALATED', 'STALLED', 'TESTS_FAILED', 'CHANGES_REQUESTED'].includes(ticket.state)) {
    return {
      ok: false,
      code: 'INVALID_STATE',
      message: `Ticket ${ticket.ticketKey} is in "${ticket.state}" and does not require escalation retry.`,
      status: 409,
    };
  }

  let projectUpdated = false;
  if (hasAiConfigUpdates(params.aiConfig) && ticket.projectId) {
    const updatedProj = await applyProjectAiOverride(tenantId, ticket.projectId, params.aiConfig);
    projectUpdated = Boolean(updatedProj);
  }

  const reasonText =
    params.reason?.trim() ||
    (projectUpdated
      ? 'Updated AI model/API configuration and retried workflow.'
      : 'Manual retry requested by human operator.');

  const pendingEsc = approvals.find(
    (a) => a.status === 'Pending' && a.approvalType === 'Escalation decision'
  );
  if (pendingEsc && ticket.state === 'ESCALATED') {
    const decided = await decideApprovalRecord(tenantId, pendingEsc.id, {
      decision: 'Approved',
      reason: reasonText,
      actor: params.actor,
      role: params.role,
      retryState: params.retryState,
    });
    if (!decided.ok) return decided;
    const afterDetail = await getTicketDetail(tenantId, ticket.id);
    const updatedTicket = afterDetail?.ticket ?? ticket;
    return {
      ok: true,
      ticket: updatedTicket,
      resumedState: updatedTicket.state,
      projectUpdated,
    };
  }

  const resume =
    ticket.state === 'TESTS_FAILED' || ticket.state === 'CHANGES_REQUESTED'
      ? { state: 'DEVELOPING' as WorkflowState, agentId: 'A2' as AgentId }
      : ticket.state === 'STALLED'
      ? { state: 'ANALYZING' as WorkflowState, agentId: 'A1' as AgentId }
      : resolveEscalationResumeState(detail, params.retryState);

  await updateTicketExecutionFields(tenantId, ticket.id, { escalationSummary: null }).catch(() => {});
  const tr = await transitionTicketState(tenantId, ticket.id, {
    toState: resume.state,
    reason: reasonText,
    actor: params.actor,
    agentId: resume.agentId,
  });
  if (!tr.ok) return tr;
  return {
    ok: true,
    ticket: tr.ticket,
    resumedState: resume.state,
    projectUpdated,
  };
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
    cachedTokens?: number;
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
  const cachedTokens = Math.max(0, Math.floor(params.cachedTokens ?? 0));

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
      cachedTokens,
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
        turns_used, max_turns, input_tokens, output_tokens, cached_tokens, estimated_cost_usd,
        input_summary, output_summary, error_message, logs, started_at, ended_at, duration_ms
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8,
        $9, $10, $11, $12, $13, $14,
        $15, $16, $17, $18::jsonb, $19::timestamptz, NOW(), $20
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
        cachedTokens,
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
  source: 'jira' | 'github' | 'gitlab' | 'linear' | 'ado' | 'slack';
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

export async function getProjectTicketMetrics(
  tenantId: string,
  projectId: string
): Promise<{
  ticketsAnalyzed: number;
  clarificationsTriggered: number;
  clarityScores: number[];
  firstPassMergedCount: number;
  totalCompletedOrActiveAfterA1: number;
  totalInputTokens: number;
  totalCachedTokens: number;
  totalEstimatedCostUsd: number;
  earlyClarificationFlags: boolean[];
  recentClarificationFlags: boolean[];
}> {
  if (!isDatabaseConfigured()) {
    const mem = getMemoryStore();
    const projectTickets = mem.tickets
      .filter((t) => t.tenantId === tenantId && t.projectId === projectId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const ticketIds = new Set(projectTickets.map((t) => t.id));
    const runs = mem.agentRuns.filter((r) => r.tenantId === tenantId && ticketIds.has(r.ticketId));
    const specs = mem.contracts.filter(
      (c) => ticketIds.has(c.ticketId) && c.contractKind === 'RequirementSpec'
    );

    const specsByTicket = new Map<string, Array<{ status?: string; clarity_score?: number }>>();
    for (const s of specs) {
      const list = specsByTicket.get(s.ticketId) || [];
      list.push((s.payload || {}) as { status?: string; clarity_score?: number });
      specsByTicket.set(s.ticketId, list);
    }

    const clarityScores: number[] = [];
    const clarificationFlags: boolean[] = [];
    let clarificationsTriggered = 0;
    let firstPassMergedCount = 0;
    let totalCompletedOrActiveAfterA1 = 0;

    for (const t of projectTickets) {
      const tSpecs = specsByTicket.get(t.id) || [];
      if (tSpecs.length > 0) {
        const latest = tSpecs[tSpecs.length - 1];
        if (typeof latest.clarity_score === 'number') clarityScores.push(latest.clarity_score);
        const neededInfo = tSpecs.some((sp) => sp.status === 'NEEDS_INFO') || t.state === 'NEEDS_INFO';
        if (neededInfo) clarificationsTriggered += 1;
        clarificationFlags.push(neededInfo);
      }
      if (!['NEW', 'ANALYZING', 'NEEDS_INFO'].includes(t.state)) {
        totalCompletedOrActiveAfterA1 += 1;
        if (t.state === 'MERGED_TO_DEVELOP' && t.loopCount === 0) {
          firstPassMergedCount += 1;
        }
      }
    }

    const mid = Math.max(1, Math.floor(clarificationFlags.length / 2));
    return {
      ticketsAnalyzed: specsByTicket.size,
      clarificationsTriggered,
      clarityScores,
      firstPassMergedCount,
      totalCompletedOrActiveAfterA1,
      totalInputTokens: runs.reduce((s, r) => s + r.inputTokens, 0),
      totalCachedTokens: runs.reduce((s, r) => s + (r.cachedTokens ?? 0), 0),
      totalEstimatedCostUsd: runs.reduce((s, r) => s + r.estimatedCostUsd, 0),
      earlyClarificationFlags: clarificationFlags.slice(0, mid),
      recentClarificationFlags: clarificationFlags.slice(mid),
    };
  }

  const [ticketsRes, runsRes, specsRes] = await Promise.all([
    dbQuery(
      `SELECT id, state, loop_count, created_at
       FROM tickets
       WHERE tenant_id = $1 AND project_id = $2
       ORDER BY created_at ASC`,
      [tenantId, projectId]
    ),
    dbQuery(
      `SELECT COALESCE(SUM(ar.input_tokens), 0) AS total_in,
              COALESCE(SUM(ar.cached_tokens), 0) AS total_cached,
              COALESCE(SUM(ar.estimated_cost_usd), 0) AS total_cost
       FROM agent_runs ar
       JOIN tickets t ON t.id = ar.ticket_id
       WHERE ar.tenant_id = $1 AND t.project_id = $2`,
      [tenantId, projectId]
    ),
    dbQuery(
      `SELECT ac.ticket_id, ac.payload->>'status' AS spec_status,
              (ac.payload->>'clarity_score')::numeric AS clarity_score,
              ac.version
       FROM agent_contracts ac
       JOIN tickets t ON t.id = ac.ticket_id
       WHERE ac.tenant_id = $1 AND t.project_id = $2 AND ac.contract_kind = 'RequirementSpec'
       ORDER BY ac.version ASC`,
      [tenantId, projectId]
    ),
  ]);

  const specsByTicket = new Map<string, Array<{ status: string; clarity: number | null }>>();
  for (const row of specsRes.rows) {
    const tid = String(row.ticket_id);
    const list = specsByTicket.get(tid) || [];
    list.push({
      status: String(row.spec_status || 'READY'),
      clarity: row.clarity_score !== null && row.clarity_score !== undefined ? Number(row.clarity_score) : null,
    });
    specsByTicket.set(tid, list);
  }

  const clarityScores: number[] = [];
  const clarificationFlags: boolean[] = [];
  let clarificationsTriggered = 0;
  let firstPassMergedCount = 0;
  let totalCompletedOrActiveAfterA1 = 0;

  for (const row of ticketsRes.rows) {
    const tid = String(row.id);
    const state = String(row.state);
    const loopCount = Number(row.loop_count ?? 0);
    const tSpecs = specsByTicket.get(tid) || [];
    if (tSpecs.length > 0) {
      const latest = tSpecs[tSpecs.length - 1];
      if (latest.clarity !== null && Number.isFinite(latest.clarity)) {
        clarityScores.push(latest.clarity);
      }
      const neededInfo = tSpecs.some((sp) => sp.status === 'NEEDS_INFO') || state === 'NEEDS_INFO';
      if (neededInfo) clarificationsTriggered += 1;
      clarificationFlags.push(neededInfo);
    }
    if (!['NEW', 'ANALYZING', 'NEEDS_INFO'].includes(state)) {
      totalCompletedOrActiveAfterA1 += 1;
      if (state === 'MERGED_TO_DEVELOP' && loopCount === 0) {
        firstPassMergedCount += 1;
      }
    }
  }

  const runRow = runsRes.rows[0] as Record<string, unknown> | undefined;
  const mid = Math.max(1, Math.floor(clarificationFlags.length / 2));

  return {
    ticketsAnalyzed: specsByTicket.size,
    clarificationsTriggered,
    clarityScores,
    firstPassMergedCount,
    totalCompletedOrActiveAfterA1,
    totalInputTokens: Number(runRow?.total_in ?? 0),
    totalCachedTokens: Number(runRow?.total_cached ?? 0),
    totalEstimatedCostUsd: Number(runRow?.total_cost ?? 0),
    earlyClarificationFlags: clarificationFlags.slice(0, mid),
    recentClarificationFlags: clarificationFlags.slice(mid),
  };
}

