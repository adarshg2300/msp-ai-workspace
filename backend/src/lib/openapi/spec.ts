/**
 * Complete OpenAPI 3.0.3 (Swagger) specification for MSP AI WORKSPACE APIs
 * with explicit request payload schemas and response schemas for every endpoint.
 * Served dynamically at GET /api/openapi and rendered interactively at /api-docs.
 */

const WORKFLOW_STATES = [
  'NEW',
  'ANALYZING',
  'NEEDS_INFO',
  'SPEC_APPROVAL',
  'READY_FOR_DEV',
  'DEVELOPING',
  'CI',
  'TESTING',
  'TESTS_FAILED',
  'IN_REVIEW',
  'CHANGES_REQUESTED',
  'VERIFIED',
  'MERGING',
  'MERGED_TO_DEVELOP',
  'ESCALATED',
  'STALLED',
  'STOPPED',
  'REJECTED',
] as const;

const AGENT_IDS = ['A1', 'A2', 'A3', 'A4', 'A5'] as const;
const AGENT_STATUSES = [
  'Idle',
  'Queued',
  'Running',
  'Waiting',
  'Completed',
  'Failed',
  'Escalated',
  'Cancelled',
] as const;
const CONTRACT_KINDS = [
  'RequirementSpec',
  'ImplementationReport',
  'TestReport',
  'ReviewReport',
  'MergeResult',
] as const;
const USER_ROLES = ['Admin', 'Tech Lead', 'Developer', 'QA', 'Viewer'] as const;
const RISK_LEVELS = ['low', 'medium', 'high'] as const;
const PRIORITY_LEVELS = ['Low', 'Medium', 'High', 'Critical'] as const;
const TICKET_CATEGORIES = [
  'Bug fix',
  'Small feature',
  'UI improvement',
  'API change',
  'Performance improvement',
  'Security-related task',
  'Documentation task',
  'Database migration',
  'Infrastructure change',
  'Production deployment',
  'Incident response',
] as const;
const APPROVAL_TYPES = [
  'High-Risk Spec Approval',
  'QA Sign-Off',
  'Human Code Review',
  'Escalated Ticket Resolution',
  'Release Gate (develop -> master)',
] as const;

const commonContextHeaders = [
  { $ref: '#/components/parameters/TenantIdHeader' },
  { $ref: '#/components/parameters/UserRoleHeader' },
  { $ref: '#/components/parameters/ActorNameHeader' },
];

const authSecurity = [{ ApiKeyAuth: [] }, { BearerAuth: [] }];

function okEnvelopeRef(schemaName: string, exampleData?: unknown) {
  return {
    'application/json': {
      schema: {
        type: 'object',
        required: ['ok', 'timestamp', 'data'],
        properties: {
          ok: { type: 'boolean', example: true },
          timestamp: { type: 'string', format: 'date-time', example: '2026-12-08T09:00:00.000Z' },
          data: { $ref: `#/components/schemas/${schemaName}` },
        },
      },
      ...(exampleData !== undefined
        ? {
            example: {
              ok: true,
              timestamp: '2026-12-08T09:00:00.000Z',
              data: exampleData,
            },
          }
        : {}),
    },
  };
}

function errResponse(description: string, code: string, message: string, details?: unknown) {
  return {
    description,
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ErrorResponse' },
        example: {
          ok: false,
          timestamp: '2026-12-08T09:00:00.000Z',
          error: {
            code,
            message,
            ...(details !== undefined ? { details } : {}),
          },
        },
      },
    },
  };
}

export function buildOpenApiSpec(currentOrigin?: string) {
  const servers: Array<{ url: string; description: string }> = [];

  if (currentOrigin) {
    servers.push({ url: currentOrigin, description: 'Current Server' });
  }
  const defaults = [
    { url: 'https://msp-ai-workspace.onrender.com', description: 'Production (Render)' },
    { url: 'http://localhost:3000', description: 'Local Next.js Dev Server' },
    { url: 'http://localhost:3001', description: 'Local Docker / Custom APP_PORT' },
  ];
  for (const srv of defaults) {
    if (!servers.some((s) => s.url === srv.url)) {
      servers.push(srv);
    }
  }

  return {
    openapi: '3.0.3',
    info: {
      title: 'MSP AI WORKSPACE — Complete REST & Webhook API',
      version: '1.0.0',
      description: [
        '## Overview',
        'Complete REST, Live Production Orchestration, and Webhook API for **MSP AI WORKSPACE** — a multi-agent AI software delivery platform controlled by a deterministic orchestrator.',
        '',
        '### Five Independent Agents (A1–A5)',
        '- **A1 — Requirement Analysis Agent:** Scores ticket clarity, asks clarification questions (`NEEDS_INFO`), classifies risk, and outputs `RequirementSpec`.',
        '- **A2 — Development Agent:** Creates `ai/<TICKET>-<slug>` branch from `develop`, implements code + unit tests within diff budget, opens draft PR, and outputs `ImplementationReport`.',
        '- **A3 — Testing Agent:** Runs unit, integration, API, E2E, and regression suites **before** code review and outputs `TestReport`.',
        '- **A4 — Code Review Agent:** Read-only architecture, security, standards, and test-quality review **after** A3 passes; outputs `ReviewReport`.',
        '- **A5 — Merge Agent:** Verifies all 9 pre-merge gates (including exact commit SHA parity), squash-merges into `develop` only, and outputs `MergeResult`.',
        '',
        '### Hard Safety & Governance Rules',
        '1. **Autonomous AI Can Never Merge Into `master` / `main`:** Enforced across API validation, DB CHECK constraints, webhook branch guards, and A5 merge gates.',
        '2. **Combined 3-Loop Escalation Cap:** Shared return counter across testing & review loops automatically escalates tickets to `ESCALATED` at 3/3.',
        '3. **Budget Hard-Stop & Kill Switch:** Monthly spend cap (`BUDGET_HARD_STOP=true`) and global kill switch immediately halt autonomous agent steps (`409 Conflict`).',
        '',
        '### Authentication & Multi-Tenant RBAC Headers',
        '- **API Key:** Pass `x-api-key: <MSP_API_KEY>` (configure `MSP_API_KEY` in `.env` or generate via `/integrations` Security Vault) OR `Authorization: Bearer <MSP_API_KEY>`.',
        '- **Same-Origin UI:** `/api/prod/*` and `/api/approvals/{id}/decide` allow either API key or same-origin browser UI requests (`Sec-Fetch-Site: same-origin`).',
        '- **Tenant & RBAC Headers:** `x-tenant-id` (default `tenant-msp-default`), `x-user-role` (`Admin`, `Tech Lead`, `Developer`, `QA`, `Viewer`), `x-actor-name` (audit log attribution).',
        '',
        '### Standard Response Envelope',
        '- **Success:** `{ "ok": true, "timestamp": "<ISO-8601>", "data": { ... } }`',
        '- **Error:** `{ "ok": false, "timestamp": "<ISO-8601>", "error": { "code": "...", "message": "...", "details": ... } }`',
      ].join('\n'),
    },
    servers,
    tags: [
      {
        name: 'System',
        description:
          'Service health checks, A1–A5 agent registry & state machine metadata, monthly AI budget telemetry, audit logs, and OpenAPI schema.',
      },
      {
        name: 'Projects',
        description: 'Core project & repository onboarding APIs (PostgreSQL-backed).',
      },
      {
        name: 'Tickets',
        description:
          'Ticket CRUD, full ticket detail hydration, deterministic state machine transitions, and Zod-validated versioned agent contracts.',
      },
      {
        name: 'Approvals',
        description:
          'RBAC-enforced human approval gates (High-Risk Spec Approval, QA Sign-Off, Human Code Review, Release Gate, Escalations).',
      },
      {
        name: 'Contracts',
        description: 'Dry-run Zod schema validation for A1–A5 agent JSON contracts without mutating DB state.',
      },
      {
        name: 'Production Live Mode',
        description:
          'Live production endpoints (/api/prod/*) powering real PostgreSQL persistence, live Gemini/Groq/Anthropic AI execution, GitHub branch verification, and Jira Cloud bidirectional sync.',
      },
      {
        name: 'Webhooks',
        description:
          'HMAC-SHA256 verified, idempotently deduplicated inbound webhook receivers for GitHub and Jira Cloud.',
      },
    ],
    components: {
      securitySchemes: {
        ApiKeyAuth: {
          type: 'apiKey',
          in: 'header',
          name: 'x-api-key',
          description: 'API key matching MSP_API_KEY configured in environment (generate a CSPRNG secret in Security Vault)',
        },
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'Alternative to x-api-key: Authorization: Bearer <MSP_API_KEY>',
        },
        GitHubWebhookSignature: {
          type: 'apiKey',
          in: 'header',
          name: 'x-hub-signature-256',
          description:
            'HMAC-SHA256 hex digest of raw request body prefixed with sha256= using project or global GITHUB_WEBHOOK_SECRET',
        },
        JiraWebhookSignature: {
          type: 'apiKey',
          in: 'header',
          name: 'x-jira-signature',
          description:
            'HMAC-SHA256 hex digest of raw request body using project or global JIRA_WEBHOOK_SECRET (x-hub-signature also accepted)',
        },
      },
      parameters: {
        TenantIdHeader: {
          name: 'x-tenant-id',
          in: 'header',
          required: false,
          schema: { type: 'string', default: 'tenant-msp-default' },
          description: 'Tenant identifier for strict multi-tenant data isolation.',
        },
        UserRoleHeader: {
          name: 'x-user-role',
          in: 'header',
          required: false,
          schema: { type: 'string', enum: [...USER_ROLES], default: 'Admin' },
          description: 'RBAC role evaluated against action permissions and approval gate allowedRoles.',
        },
        ActorNameHeader: {
          name: 'x-actor-name',
          in: 'header',
          required: false,
          schema: { type: 'string', default: 'Workspace Admin' },
          description: 'Human or service actor name recorded in workflow transitions, approvals, and audit events.',
        },
      },
      schemas: {
        // =====================================================================
        // 1. Common Error Envelope
        // =====================================================================
        ErrorResponse: {
          type: 'object',
          required: ['ok', 'timestamp', 'error'],
          properties: {
            ok: { type: 'boolean', example: false },
            timestamp: { type: 'string', format: 'date-time', example: '2026-12-08T09:00:00.000Z' },
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: { type: 'string', example: 'VALIDATION_ERROR' },
                message: { type: 'string', example: 'title and description are required.' },
                details: {
                  nullable: true,
                  description: 'Optional structured error metadata (e.g. Zod validation error list).',
                },
              },
            },
          },
        },

        // =====================================================================
        // 2. Domain & Database Entity Schemas
        // =====================================================================
        RepoRecord: {
          type: 'object',
          required: ['id', 'projectId', 'name', 'fullName', 'defaultBranch', 'protectedBranches', 'connectionState', 'lastSyncedAt'],
          properties: {
            id: { type: 'string', example: 'repo-msp-1' },
            projectId: { type: 'string', example: 'proj-msp-core' },
            name: { type: 'string', example: 'msp-ai-workspace' },
            fullName: { type: 'string', example: 'acme-org/msp-ai-workspace' },
            defaultBranch: { type: 'string', example: 'develop' },
            protectedBranches: { type: 'array', items: { type: 'string' }, example: ['master', 'main'] },
            connectionState: { type: 'string', example: 'Connected' },
            lastSyncedAt: { type: 'string', format: 'date-time' },
          },
        },
        ProjectWorkflowSettings: {
          type: 'object',
          properties: {
            autoMergeToDevelop: { type: 'boolean', example: true },
            maxParallelTickets: { type: 'integer', example: 3 },
            diffBudgetFiles: { type: 'integer', example: 25 },
            diffBudgetLines: { type: 'integer', example: 800 },
            coverageThreshold: { type: 'number', example: 0.8 },
            shadowMode: { type: 'boolean', example: false },
          },
        },
        ProjectIntegrationConfig: {
          type: 'object',
          properties: {
            githubRepo: { type: 'string', example: 'acme-org/msp-ai-workspace' },
            githubToken: { type: 'string', writeOnly: true, description: 'Per-project GitHub PAT (encrypted AES-256-GCM at rest; never returned in reads).' },
            hasGithubToken: { type: 'boolean', readOnly: true },
            githubTokenMask: { type: 'string', readOnly: true, example: '••••9f1a' },
            githubWebhookSecret: { type: 'string', writeOnly: true, description: 'Per-project GitHub webhook HMAC secret (CSPRNG auto-generated on create if omitted).' },
            hasGithubWebhookSecret: { type: 'boolean', readOnly: true },
            githubWebhookSecretMask: { type: 'string', readOnly: true, example: '••••a1b2' },
            jiraSiteUrl: { type: 'string', example: 'https://your-org.atlassian.net' },
            jiraProjectKey: { type: 'string', example: 'MSP' },
            jiraEmail: { type: 'string', example: 'ci-bot@example.com' },
            jiraApiToken: { type: 'string', writeOnly: true, description: 'Per-project Jira Cloud API token (encrypted AES-256-GCM at rest; write-only).' },
            hasJiraApiToken: { type: 'boolean', readOnly: true },
            jiraApiTokenMask: { type: 'string', readOnly: true, example: '••••8c4d' },
            jiraWebhookSecret: { type: 'string', writeOnly: true, description: 'Per-project Jira webhook HMAC secret (CSPRNG auto-generated on create if omitted).' },
            hasJiraWebhookSecret: { type: 'boolean', readOnly: true },
            jiraWebhookSecretMask: { type: 'string', readOnly: true, example: '••••e3f4' },
            aiProvider: { type: 'string', enum: ['inherit', 'gemini', 'groq', 'anthropic', 'none'], default: 'inherit' },
            aiModel: { type: 'string', example: 'gemini-2.5-flash' },
            aiApiKey: { type: 'string', writeOnly: true, description: 'Per-project AI provider key override (encrypted AES-256-GCM at rest; write-only).' },
            hasAiApiKey: { type: 'boolean', readOnly: true },
            aiApiKeyMask: { type: 'string', readOnly: true, example: '••••4k9z' },
            aiApiKeys: {
              type: 'array',
              description: 'Multiple per-project LLM API keys/profiles (write-only apiKey, AES-256-GCM encrypted at rest).',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string', example: 'llm-primary' },
                  label: { type: 'string', example: 'Gemini Primary' },
                  provider: { type: 'string', enum: ['gemini', 'groq', 'anthropic'] },
                  model: { type: 'string', example: 'gemini-3.5-flash' },
                  apiKey: { type: 'string', writeOnly: true },
                  hasApiKey: { type: 'boolean', readOnly: true },
                  apiKeyMask: { type: 'string', readOnly: true, example: '••••4k9z' },
                },
              },
            },
            activeAiKeyId: { type: 'string', description: 'ID of the currently active LLM key profile from aiApiKeys (empty string switches to inherit/none).' },
            aiAutoFallback: { type: 'boolean', default: false, description: 'When true, automatically try remaining saved LLM keys in order if the active key fails.' },
            workingBranch: { type: 'string', example: 'develop' },
            protectedBranch: { type: 'string', example: 'master' },
          },
        },
        ProjectContextDocs: {
          type: 'object',
          properties: {
            claudeMd: { type: 'string' },
            architectureSummary: { type: 'string' },
            businessRules: { type: 'string' },
            testingGuide: { type: 'string' },
            lessonsLearned: { type: 'string' },
          },
        },
        ProjectRecord: {
          type: 'object',
          required: ['id', 'tenantId', 'projectKey', 'name', 'ticketSystem', 'repositories', 'integrationConfig', 'environment', 'createdAt'],
          properties: {
            id: { type: 'string', example: 'proj-msp-core' },
            tenantId: { type: 'string', example: 'tenant-msp-default' },
            projectKey: { type: 'string', example: 'MSP' },
            name: { type: 'string', example: 'MSP Core Platform' },
            description: { type: 'string', example: 'Core multi-agent delivery workspace' },
            techStack: { type: 'array', items: { type: 'string' }, example: ['Next.js', 'PostgreSQL', 'TypeScript'] },
            ticketSystem: { type: 'string', enum: ['Jira', 'Azure DevOps', 'Linear'], example: 'Jira' },
            ticketSystemState: { type: 'string', example: 'Connected' },
            repositories: { type: 'array', items: { $ref: '#/components/schemas/RepoRecord' } },
            readiness: {
              type: 'object',
              additionalProperties: { type: 'boolean' },
              example: { developBranchProtected: true, ciChecksConfigured: true, testSuiteHealthy: true },
            },
            workflowSettings: { $ref: '#/components/schemas/ProjectWorkflowSettings' },
            integrationConfig: { $ref: '#/components/schemas/ProjectIntegrationConfig' },
            contextDocs: { $ref: '#/components/schemas/ProjectContextDocs' },
            environment: { type: 'string', enum: ['demo', 'prod'], example: 'prod' },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        TicketRecord: {
          type: 'object',
          required: ['id', 'tenantId', 'projectId', 'ticketKey', 'title', 'description', 'category', 'priority', 'risk', 'targetBranch', 'state', 'loopCount', 'maxLoops', 'createdAt', 'updatedAt'],
          properties: {
            id: { type: 'string', example: 'tkt-9f8e7d6c' },
            tenantId: { type: 'string', example: 'tenant-msp-default' },
            projectId: { type: 'string', example: 'proj-msp-core' },
            repositoryName: { type: 'string', example: 'acme-org/msp-ai-workspace' },
            ticketKey: { type: 'string', example: 'MSP-2001' },
            title: { type: 'string', example: 'Optimize invoice query index' },
            description: { type: 'string', example: 'Add composite index on tenant_id and created_at.' },
            category: { type: 'string', enum: [...TICKET_CATEGORIES], example: 'Performance improvement' },
            priority: { type: 'string', enum: [...PRIORITY_LEVELS], example: 'High' },
            risk: { type: 'string', enum: [...RISK_LEVELS], example: 'low' },
            reporter: { type: 'string', example: 'Workspace Admin' },
            assignee: { type: 'string', example: 'AI Orchestrator' },
            aiEligible: { type: 'boolean', example: true },
            outOfAutonomousScope: { type: 'boolean', example: false },
            targetBranch: { type: 'string', enum: ['develop'], example: 'develop' },
            state: { type: 'string', enum: [...WORKFLOW_STATES], example: 'NEW' },
            currentAgent: { type: 'string', enum: [...AGENT_IDS], nullable: true, example: 'A1' },
            branch: { type: 'string', nullable: true, example: 'ai/MSP-2001-optimize-invoice-index' },
            headSha: { type: 'string', nullable: true, example: 'a1b2c3d4e5f6' },
            pullRequestNumber: { type: 'integer', nullable: true, example: 42 },
            loopCount: { type: 'integer', example: 0 },
            maxLoops: { type: 'integer', example: 3 },
            estimatedCostUsd: { type: 'number', example: 0.012 },
            expectedBehaviour: { type: 'string', example: 'Invoice list query executes under 40ms p95.' },
            rawAcceptanceCriteria: { type: 'array', items: { type: 'string' } },
            relevantModules: { type: 'array', items: { type: 'string' } },
            escalationSummary: { type: 'string', nullable: true },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        TransitionRecord: {
          type: 'object',
          required: ['id', 'ticketId', 'toState', 'reason', 'actor', 'createdAt'],
          properties: {
            id: { type: 'string', example: 'tr-101' },
            ticketId: { type: 'string', example: 'tkt-9f8e7d6c' },
            fromState: { type: 'string', enum: [...WORKFLOW_STATES], nullable: true, example: 'NEW' },
            toState: { type: 'string', enum: [...WORKFLOW_STATES], example: 'ANALYZING' },
            reason: { type: 'string', example: 'A1 started requirement analysis' },
            actor: { type: 'string', example: 'Workspace Admin' },
            idempotencyKey: { type: 'string', nullable: true, example: 'MSP-2001:ANALYZING:1' },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        ContractRecord: {
          type: 'object',
          required: ['id', 'ticketId', 'agentId', 'contractKind', 'version', 'payload', 'createdAt'],
          properties: {
            id: { type: 'string', example: 'ct-101' },
            ticketId: { type: 'string', example: 'tkt-9f8e7d6c' },
            agentId: { type: 'string', enum: [...AGENT_IDS], example: 'A1' },
            contractKind: { type: 'string', enum: [...CONTRACT_KINDS], example: 'RequirementSpec' },
            version: { type: 'integer', example: 1 },
            headSha: { type: 'string', nullable: true, example: 'a1b2c3d4e5' },
            payload: { $ref: '#/components/schemas/AgentContractPayload' },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        AgentRunRecord: {
          type: 'object',
          required: ['id', 'tenantId', 'ticketId', 'ticketKey', 'agentId', 'stage', 'status', 'model', 'startedAt'],
          properties: {
            id: { type: 'string', example: 'run-501' },
            tenantId: { type: 'string', example: 'tenant-msp-default' },
            ticketId: { type: 'string', example: 'tkt-9f8e7d6c' },
            ticketKey: { type: 'string', example: 'MSP-2001' },
            agentId: { type: 'string', enum: [...AGENT_IDS], example: 'A1' },
            stage: { type: 'string', enum: [...WORKFLOW_STATES], example: 'ANALYZING' },
            status: { type: 'string', enum: [...AGENT_STATUSES], example: 'Completed' },
            model: { type: 'string', example: 'gemini-3.5-flash-lite' },
            turnsUsed: { type: 'integer', example: 1 },
            maxTurns: { type: 'integer', example: 8 },
            inputTokens: { type: 'integer', example: 980 },
            outputTokens: { type: 'integer', example: 440 },
            tokensUsed: { type: 'integer', example: 1420 },
            estimatedCostUsd: { type: 'number', example: 0.0002 },
            inputSummary: { type: 'string', example: 'Analyze ticket MSP-2001' },
            outputSummary: { type: 'string', nullable: true, example: 'Generated RequirementSpec v1 (clarity 0.94)' },
            errorMessage: { type: 'string', nullable: true },
            retryCount: { type: 'integer', example: 0 },
            logs: { type: 'array', items: { type: 'string' } },
            startedAt: { type: 'string', format: 'date-time' },
            endedAt: { type: 'string', format: 'date-time', nullable: true },
            durationMs: { type: 'integer', nullable: true, example: 842 },
          },
        },
        HydratedTicketRecord: {
          allOf: [
            { $ref: '#/components/schemas/TicketRecord' },
            {
              type: 'object',
              properties: {
                transitions: { type: 'array', items: { $ref: '#/components/schemas/TransitionRecord' } },
                contracts: { type: 'array', items: { $ref: '#/components/schemas/ContractRecord' } },
                agentRuns: { type: 'array', items: { $ref: '#/components/schemas/AgentRunRecord' } },
              },
            },
          ],
        },
        ApprovalRecord: {
          type: 'object',
          required: ['id', 'tenantId', 'ticketId', 'ticketKey', 'ticketTitle', 'approvalType', 'risk', 'allowedRoles', 'status', 'submittedAt'],
          properties: {
            id: { type: 'string', example: 'appr-101' },
            tenantId: { type: 'string', example: 'tenant-msp-default' },
            ticketId: { type: 'string', example: 'tkt-9f8e7d6c' },
            ticketKey: { type: 'string', example: 'MSP-2001' },
            ticketTitle: { type: 'string', example: 'Optimize invoice query index' },
            approvalType: { type: 'string', enum: [...APPROVAL_TYPES], example: 'High-Risk Spec Approval' },
            risk: { type: 'string', enum: [...RISK_LEVELS], example: 'high' },
            requestingAgent: { type: 'string', example: 'A1' },
            reason: { type: 'string', example: 'High-risk specification requires Tech Lead sign-off before A2 begins coding.' },
            artifacts: { type: 'array', items: { type: 'string' }, example: ['RequirementSpec v1'] },
            assignedApprover: { type: 'string', example: 'Tech Lead' },
            allowedRoles: { type: 'array', items: { type: 'string', enum: [...USER_ROLES] }, example: ['Admin', 'Tech Lead'] },
            status: { type: 'string', enum: ['Pending', 'Approved', 'Rejected', 'Info Requested'], example: 'Pending' },
            decidedBy: { type: 'string', nullable: true, example: 'Workspace Admin' },
            decidedAt: { type: 'string', format: 'date-time', nullable: true },
            decisionReason: { type: 'string', nullable: true, example: 'Reviewed architecture & rollback safety.' },
            submittedAt: { type: 'string', format: 'date-time' },
          },
        },
        AuditEventRecord: {
          type: 'object',
          required: ['id', 'tenantId', 'level', 'summary', 'createdAt'],
          properties: {
            id: { type: 'string', example: 'evt-101' },
            tenantId: { type: 'string', example: 'tenant-msp-default' },
            ticketId: { type: 'string', nullable: true, example: 'tkt-9f8e7d6c' },
            ticketKey: { type: 'string', nullable: true, example: 'MSP-2001' },
            agentId: { type: 'string', nullable: true, example: 'A1' },
            level: { type: 'string', enum: ['INFO', 'SUCCESS', 'WARNING', 'ERROR', 'BLOCKED'], example: 'SUCCESS' },
            summary: { type: 'string', example: 'RequirementSpec v1 generated with clarity score 0.94.' },
            technicalLog: { type: 'string', nullable: true, example: 'provider=gemini tokens=1420 cost=$0.0002' },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        BudgetSummary: {
          type: 'object',
          required: [
            'tenantId',
            'monthlyBudgetUsd',
            'perTicketLimitUsd',
            'perStageLimitUsd',
            'currentMonthSpendUsd',
            'remainingUsd',
            'utilizationPct',
            'budgetHardStop',
            'hardStopped',
            'globalKillSwitch',
          ],
          properties: {
            tenantId: { type: 'string', example: 'tenant-msp-default' },
            monthlyBudgetUsd: { type: 'number', example: 10 },
            perTicketLimitUsd: { type: 'number', example: 0.5 },
            perStageLimitUsd: { type: 'number', example: 0.25 },
            currentMonthSpendUsd: { type: 'number', example: 0.14 },
            remainingUsd: { type: 'number', example: 9.86 },
            utilizationPct: { type: 'number', example: 1.4 },
            budgetHardStop: { type: 'boolean', example: true },
            hardStopped: { type: 'boolean', example: false },
            globalKillSwitch: { type: 'boolean', example: false },
          },
        },

        // =====================================================================
        // 3. Five Zod-Validated Agent Contract Payload Schemas (A1–A5)
        // =====================================================================
        RequirementSpecContract: {
          type: 'object',
          description: 'A1 Requirement Analysis Agent output contract (validated by RequirementSpecSchema).',
          required: ['ticket', 'version', 'status', 'clarity_score', 'risk', 'summary', 'acceptance_criteria', 'affected', 'test_plan', 'generated_at'],
          properties: {
            ticket: { type: 'string', example: 'MSP-2001' },
            version: { type: 'integer', minimum: 1, example: 1 },
            status: { type: 'string', enum: ['READY', 'NEEDS_INFO'], example: 'READY' },
            clarity_score: { type: 'number', minimum: 0, maximum: 1, example: 0.94 },
            risk: { type: 'string', enum: [...RISK_LEVELS], example: 'low' },
            risk_reasons: { type: 'array', items: { type: 'string' }, example: [] },
            summary: { type: 'string', example: 'Add composite index on invoices(tenant_id, created_at).' },
            acceptance_criteria: {
              type: 'array',
              items: {
                type: 'object',
                required: ['id', 'given', 'when', 'then'],
                properties: {
                  id: { type: 'string', example: 'AC-1' },
                  given: { type: 'string', example: '100k invoice rows for a tenant' },
                  when: { type: 'string', example: 'listing invoices sorted by created_at' },
                  then: { type: 'string', example: 'query executes under 40ms using composite index' },
                },
              },
            },
            affected: {
              type: 'array',
              items: {
                type: 'object',
                required: ['path', 'module', 'reason'],
                properties: {
                  path: { type: 'string', example: 'db/migrations/002_invoice_index.sql' },
                  module: { type: 'string', example: 'db' },
                  reason: { type: 'string', example: 'Add composite index' },
                },
              },
            },
            business_rules_checked: { type: 'array', items: { type: 'string' } },
            implementation_outline: { type: 'array', items: { type: 'string' } },
            test_plan: { type: 'array', items: { type: 'string' } },
            out_of_scope: { type: 'array', items: { type: 'string' } },
            open_questions: {
              type: 'array',
              items: {
                type: 'object',
                required: ['id', 'number', 'question', 'category'],
                properties: {
                  id: { type: 'string', example: 'Q-1' },
                  number: { type: 'integer', minimum: 1, example: 1 },
                  question: { type: 'string', example: 'Should timestamps be normalized to UTC?' },
                  category: {
                    type: 'string',
                    enum: ['goal', 'acceptance_criteria', 'scope', 'edge_cases', 'non_functional', 'test_approach'],
                  },
                  answer: { type: 'string' },
                  answeredAt: { type: 'string', format: 'date-time' },
                  answeredBy: { type: 'string' },
                },
              },
            },
            generated_at: { type: 'string', format: 'date-time' },
          },
        },
        ImplementationReportContract: {
          type: 'object',
          description: 'A2 Development Agent output contract (validated by ImplementationReportSchema).',
          required: [
            'version',
            'ticket',
            'branch',
            'pull_request',
            'head_sha',
            'files_changed',
            'total_added_lines',
            'total_removed_lines',
            'commits',
            'implementation_summary',
            'tests_written',
            'criteria_to_tests',
            'local_test_results',
            'diff_budget',
            'generated_at',
          ],
          properties: {
            version: { type: 'integer', minimum: 1, example: 1 },
            ticket: { type: 'string', example: 'MSP-2001' },
            branch: { type: 'string', pattern: '^ai/.+', example: 'ai/MSP-2001-invoice-index' },
            pull_request: {
              type: 'object',
              required: ['number', 'title', 'url', 'base_branch', 'draft', 'labels'],
              properties: {
                number: { type: 'integer', minimum: 1, example: 42 },
                title: { type: 'string', example: 'feat(MSP-2001): optimize invoice query index' },
                url: { type: 'string', example: 'https://github.com/acme-org/msp-ai-workspace/pull/42' },
                base_branch: { type: 'string', enum: ['develop'], example: 'develop' },
                draft: { type: 'boolean', example: true },
                labels: { type: 'array', items: { type: 'string' }, example: ['ai-generated', 'msp'] },
              },
            },
            head_sha: { type: 'string', minLength: 7, example: 'a1b2c3d4e5' },
            files_changed: {
              type: 'array',
              items: {
                type: 'object',
                required: ['path', 'status', 'added_lines', 'removed_lines', 'diff_preview'],
                properties: {
                  path: { type: 'string', example: 'src/server/repositories/invoiceRepo.ts' },
                  status: { type: 'string', enum: ['added', 'modified', 'deleted'] },
                  added_lines: { type: 'integer', minimum: 0 },
                  removed_lines: { type: 'integer', minimum: 0 },
                  diff_preview: { type: 'string' },
                },
              },
            },
            total_added_lines: { type: 'integer', minimum: 0, example: 64 },
            total_removed_lines: { type: 'integer', minimum: 0, example: 8 },
            commits: {
              type: 'array',
              items: {
                type: 'object',
                required: ['sha', 'message', 'timestamp'],
                properties: {
                  sha: { type: 'string', minLength: 7, example: 'a1b2c3d4e5' },
                  message: { type: 'string', example: 'feat(MSP-2001): add composite index and unit tests' },
                  timestamp: { type: 'string', format: 'date-time' },
                },
              },
            },
            implementation_summary: { type: 'string' },
            tests_written: { type: 'array', items: { type: 'string' } },
            criteria_to_tests: {
              type: 'array',
              items: {
                type: 'object',
                required: ['criterion_id', 'test_name'],
                properties: {
                  criterion_id: { type: 'string', example: 'AC-1' },
                  test_name: { type: 'string', example: 'uses composite index for tenant invoice query' },
                },
              },
            },
            local_test_results: {
              type: 'object',
              required: ['formatter', 'linter', 'typecheck', 'unit_tests', 'passed_count', 'failed_count'],
              properties: {
                formatter: { type: 'string', enum: ['PASS', 'FAIL'] },
                linter: { type: 'string', enum: ['PASS', 'FAIL'] },
                typecheck: { type: 'string', enum: ['PASS', 'FAIL'] },
                unit_tests: { type: 'string', enum: ['PASS', 'FAIL'] },
                passed_count: { type: 'integer', minimum: 0 },
                failed_count: { type: 'integer', minimum: 0 },
              },
            },
            deviations: { type: 'array', items: { type: 'string' } },
            diff_budget: {
              type: 'object',
              required: ['files_limit', 'lines_limit', 'within_budget'],
              properties: {
                files_limit: { type: 'integer', example: 25 },
                lines_limit: { type: 'integer', example: 800 },
                within_budget: { type: 'boolean', example: true },
              },
            },
            generated_at: { type: 'string', format: 'date-time' },
          },
        },
        TestReportContract: {
          type: 'object',
          description: 'A3 Testing Agent output contract (validated by TestReportSchema).',
          required: ['version', 'ticket', 'head_sha', 'iteration', 'verdict', 'suites', 'traceability', 'regression_check', 'changed_line_coverage', 'generated_at'],
          properties: {
            version: { type: 'integer', minimum: 1, example: 1 },
            ticket: { type: 'string', example: 'MSP-2001' },
            head_sha: { type: 'string', minLength: 7, example: 'a1b2c3d4e5' },
            iteration: { type: 'integer', minimum: 1, example: 1 },
            verdict: { type: 'string', enum: ['PASS', 'FAIL'], example: 'PASS' },
            suites: {
              type: 'array',
              items: {
                type: 'object',
                required: ['name', 'passed', 'failed'],
                properties: {
                  name: { type: 'string', enum: ['unit', 'integration', 'api', 'e2e', 'regression'] },
                  passed: { type: 'integer', minimum: 0 },
                  failed: { type: 'integer', minimum: 0 },
                  skipped: { type: 'integer', minimum: 0 },
                  duration_ms: { type: 'integer', minimum: 0 },
                },
              },
            },
            failures: {
              type: 'array',
              items: {
                type: 'object',
                required: ['test', 'error', 'file', 'likely_cause', 'suggested_fix'],
                properties: {
                  test: { type: 'string' },
                  error: { type: 'string' },
                  file: { type: 'string' },
                  likely_cause: { type: 'string' },
                  suggested_fix: { type: 'string' },
                  criterion_affected: { type: 'string' },
                },
              },
            },
            missing_tests: { type: 'array', items: { type: 'string' } },
            traceability: {
              type: 'array',
              items: {
                type: 'object',
                required: ['criterion', 'tests', 'passed'],
                properties: {
                  criterion: { type: 'string', example: 'AC-1' },
                  tests: { type: 'array', items: { type: 'string' } },
                  passed: { type: 'boolean', example: true },
                },
              },
            },
            regression_check: { type: 'string', example: 'All 37 baseline tests passed with zero regressions.' },
            changed_line_coverage: { type: 'number', minimum: 0, maximum: 1, example: 0.92 },
            coverage_threshold: { type: 'number', minimum: 0, maximum: 1, example: 0.8 },
            flaky: {
              type: 'array',
              items: {
                type: 'object',
                required: ['test', 'initial_error', 'isolated_rerun'],
                properties: {
                  test: { type: 'string' },
                  initial_error: { type: 'string' },
                  isolated_rerun: { type: 'string', enum: ['PASS', 'FAIL'] },
                  quarantine_ticket: { type: 'string' },
                },
              },
            },
            env_startup_attempts: { type: 'integer', minimum: 1, example: 1 },
            check_run_name: { type: 'string', example: 'ai/test-verification' },
            generated_at: { type: 'string', format: 'date-time' },
          },
        },
        ReviewReportContract: {
          type: 'object',
          description: 'A4 Code Review Agent output contract (validated by ReviewReportSchema).',
          required: ['version', 'ticket', 'head_sha', 'iteration', 'verdict', 'findings', 'sast_summary', 'scope_compliant', 'generated_at'],
          properties: {
            version: { type: 'integer', minimum: 1, example: 1 },
            ticket: { type: 'string', example: 'MSP-2001' },
            head_sha: { type: 'string', minLength: 7, example: 'a1b2c3d4e5' },
            iteration: { type: 'integer', minimum: 1, example: 1 },
            verdict: { type: 'string', enum: ['APPROVE', 'REQUEST_CHANGES'], example: 'APPROVE' },
            findings: {
              type: 'array',
              items: {
                type: 'object',
                required: ['id', 'severity', 'category', 'file', 'line', 'issue'],
                properties: {
                  id: { type: 'string', example: 'REV-1' },
                  severity: { type: 'string', enum: ['blocking', 'non-blocking'] },
                  category: {
                    type: 'string',
                    enum: ['standards', 'architecture', 'best-practice', 'security', 'performance', 'scope', 'test-quality'],
                  },
                  file: { type: 'string' },
                  line: { type: 'integer', minimum: 1 },
                  issue: { type: 'string' },
                  fix_hint: { type: 'string' },
                  resolved: { type: 'boolean' },
                },
              },
            },
            sast_summary: { type: 'string', example: 'Semgrep & Trivy: 0 high-severity findings' },
            scope_compliant: { type: 'boolean', example: true },
            generated_at: { type: 'string', format: 'date-time' },
          },
        },
        MergeResultContract: {
          type: 'object',
          description: 'A5 Merge Agent output contract (validated by MergeResultSchema).',
          required: ['version', 'ticket', 'head_sha', 'base_branch', 'gates_checked', 'merge_status', 'ticket_status', 'branch_deleted', 'generated_at'],
          properties: {
            version: { type: 'integer', minimum: 1, example: 1 },
            ticket: { type: 'string', example: 'MSP-2001' },
            head_sha: { type: 'string', minLength: 7, example: 'a1b2c3d4e5' },
            merged_sha: { type: 'string', example: '99aa88bb77' },
            base_branch: { type: 'string', enum: ['develop'], example: 'develop' },
            gates_checked: {
              type: 'array',
              items: {
                type: 'object',
                required: ['id', 'label', 'passed', 'detail'],
                properties: {
                  id: { type: 'string', example: 'GATE-1' },
                  label: { type: 'string', example: 'Target branch is develop' },
                  passed: { type: 'boolean', example: true },
                  detail: { type: 'string', example: 'Verified base_branch === develop' },
                },
              },
            },
            merge_status: { type: 'string', enum: ['MERGED', 'BLOCKED'], example: 'MERGED' },
            ticket_status: { type: 'string', enum: ['Done in develop', 'Blocked', 'Escalated'], example: 'Done in develop' },
            commit_message: { type: 'string', example: 'feat(MSP-2001): optimize invoice query index (#42)' },
            branch_deleted: { type: 'boolean', example: true },
            block_reason: { type: 'string' },
            generated_at: { type: 'string', format: 'date-time' },
          },
        },
        AgentContractPayload: {
          oneOf: [
            { $ref: '#/components/schemas/RequirementSpecContract' },
            { $ref: '#/components/schemas/ImplementationReportContract' },
            { $ref: '#/components/schemas/TestReportContract' },
            { $ref: '#/components/schemas/ReviewReportContract' },
            { $ref: '#/components/schemas/MergeResultContract' },
          ],
        },

        // =====================================================================
        // 4. Request Payload Schemas
        // =====================================================================
        CreateProjectRequest: {
          type: 'object',
          required: ['projectKey', 'name'],
          properties: {
            projectKey: { type: 'string', example: 'PAY', description: 'Unique uppercase project key (matches Jira project key).' },
            name: { type: 'string', example: 'Payments Core', description: 'Human-readable project name.' },
            description: { type: 'string', example: 'Billing & invoice microservice' },
            techStack: { type: 'array', items: { type: 'string' }, example: ['Next.js', 'PostgreSQL', 'TypeScript'] },
            ticketSystem: { type: 'string', enum: ['Jira', 'Azure DevOps', 'Linear'], default: 'Jira' },
            repoFullName: { type: 'string', example: 'acme-org/msp-ai-workspace', description: 'GitHub org/repo slug.' },
            readiness: { type: 'object', additionalProperties: { type: 'boolean' } },
            workflowSettings: { $ref: '#/components/schemas/ProjectWorkflowSettings' },
            integrationConfig: { $ref: '#/components/schemas/ProjectIntegrationConfig' },
            contextDocs: { $ref: '#/components/schemas/ProjectContextDocs' },
          },
        },
        UpdateProjectIntegrationRequest: {
          type: 'object',
          required: ['integrationConfig'],
          properties: {
            integrationConfig: { $ref: '#/components/schemas/ProjectIntegrationConfig' },
          },
        },
        CreateTicketRequest: {
          type: 'object',
          required: ['title', 'description'],
          properties: {
            projectId: { type: 'string', example: 'proj-msp-core' },
            ticketKey: { type: 'string', example: 'MSP-2001', description: 'Optional custom ticket key; auto-generated if omitted.' },
            title: { type: 'string', example: 'Optimize invoice query index' },
            description: { type: 'string', example: 'Add composite index on tenant_id and created_at to speed up billing exports.' },
            category: { type: 'string', enum: [...TICKET_CATEGORIES], default: 'Small feature' },
            priority: { type: 'string', enum: [...PRIORITY_LEVELS], default: 'Medium' },
            risk: { type: 'string', enum: [...RISK_LEVELS], default: 'low' },
            repositoryName: { type: 'string', example: 'acme-org/msp-ai-workspace' },
            targetBranch: {
              type: 'string',
              enum: ['develop'],
              default: 'develop',
              description: 'Hard rule: autonomous AI can ONLY target develop. Sending master/main returns 403.',
            },
            expectedBehaviour: { type: 'string', example: 'Invoice list query executes under 40ms p95.' },
            rawAcceptanceCriteria: {
              type: 'array',
              items: { type: 'string' },
              example: ['Given 100k invoices, when filtering by tenant_id + created_at, then p95 latency < 40ms.'],
            },
            relevantModules: { type: 'array', items: { type: 'string' }, example: ['db/migrations', 'src/server/repositories'] },
          },
        },
        ProdCreateTicketRequest: {
          allOf: [
            { $ref: '#/components/schemas/CreateTicketRequest' },
            {
              type: 'object',
              properties: {
                projectKey: { type: 'string', example: 'MSP', description: 'Project key used to match project & Jira routing.' },
                syncToJira: {
                  type: 'boolean',
                  default: false,
                  description: 'When true and Jira is configured, creates a real issue in Jira Cloud (/rest/api/3/issue) and adopts its Jira key.',
                },
                jiraIssueType: { type: 'string', example: 'Task', description: 'Jira issue type override (Task, Bug, Story).' },
              },
            },
          ],
        },
        TransitionRequest: {
          type: 'object',
          required: ['toState', 'reason'],
          properties: {
            toState: { type: 'string', enum: [...WORKFLOW_STATES], example: 'ANALYZING' },
            reason: { type: 'string', example: 'A1 started requirement analysis' },
            agentId: { type: 'string', enum: [...AGENT_IDS], nullable: true, example: 'A1' },
            idempotencyKey: {
              type: 'string',
              example: 'MSP-2001:ANALYZING:1',
              description: 'Optional deduplication key preventing duplicate transition records on retry.',
            },
          },
        },
        SaveContractRequest: {
          type: 'object',
          required: ['agentId', 'contractKind', 'payload'],
          properties: {
            agentId: { type: 'string', enum: [...AGENT_IDS], example: 'A1' },
            contractKind: { type: 'string', enum: [...CONTRACT_KINDS], example: 'RequirementSpec' },
            headSha: { type: 'string', nullable: true, example: 'a1b2c3d', description: 'Git commit SHA associated with this contract.' },
            payload: { $ref: '#/components/schemas/AgentContractPayload' },
          },
        },
        ValidateContractRequest: {
          type: 'object',
          required: ['contract', 'payload'],
          properties: {
            contract: { type: 'string', enum: [...CONTRACT_KINDS], example: 'RequirementSpec' },
            payload: { $ref: '#/components/schemas/AgentContractPayload' },
          },
        },
        ApprovalDecisionRequest: {
          type: 'object',
          required: ['decision', 'reason'],
          properties: {
            decision: { type: 'string', enum: ['Approved', 'Rejected', 'Info Requested'], example: 'Approved' },
            reason: { type: 'string', example: 'Reviewed architecture, test coverage, and risk mitigation plan.' },
          },
        },
        SyncJiraRequest: {
          type: 'object',
          properties: {
            projectKey: {
              type: 'string',
              example: 'MSP',
              description: 'Optional Jira project key to filter JQL (`project = "MSP"`). Pulls all recent projects if omitted.',
            },
          },
        },
        ProdTicketStepRequest: {
          type: 'object',
          properties: {
            clarificationAnswers: {
              type: 'object',
              additionalProperties: { type: 'string' },
              description: 'Required when resuming a ticket in NEEDS_INFO state; maps question number/id to human answer.',
            },
          },
        },
        ProdTicketStopRequest: {
          type: 'object',
          properties: {
            reason: { type: 'string', example: 'Paused by Tech Lead for scope review.' },
          },
        },
        GitHubWebhookRequest: {
          type: 'object',
          properties: {
            action: { type: 'string', example: 'opened' },
            zen: { type: 'string', description: 'Present on GitHub ping events' },
            ref: { type: 'string', example: 'refs/heads/develop' },
            sender: {
              type: 'object',
              properties: { login: { type: 'string', example: 'acme-org' } },
            },
            repository: {
              type: 'object',
              properties: { full_name: { type: 'string', example: 'acme-org/msp-ai-workspace' } },
            },
            pull_request: {
              type: 'object',
              properties: {
                number: { type: 'integer', example: 42 },
                title: { type: 'string', example: 'feat(MSP-2001): add composite invoice index' },
                base: { type: 'object', properties: { ref: { type: 'string', example: 'develop' } } },
                head: {
                  type: 'object',
                  properties: {
                    ref: { type: 'string', example: 'ai/MSP-2001-invoice-index' },
                    sha: { type: 'string', example: 'a1b2c3d4e5f6' },
                  },
                },
              },
            },
            check_suite: {
              type: 'object',
              properties: {
                head_branch: { type: 'string', example: 'ai/MSP-2001-invoice-index' },
                head_sha: { type: 'string', example: 'a1b2c3d4e5f6' },
                conclusion: { type: 'string', example: 'success' },
              },
            },
          },
        },
        JiraWebhookRequest: {
          type: 'object',
          properties: {
            webhookEvent: { type: 'string', example: 'jira:issue_created' },
            deliveryId: { type: 'string', example: 'jira-del-001' },
            user: {
              type: 'object',
              properties: {
                displayName: { type: 'string', example: 'Adarsh Gupta' },
                accountId: { type: 'string' },
              },
            },
            actor: { type: 'object', properties: { displayName: { type: 'string' } } },
            comment: {
              type: 'object',
              properties: {
                author: { type: 'object', properties: { displayName: { type: 'string' } } },
              },
            },
            issue: {
              type: 'object',
              properties: {
                key: { type: 'string', example: 'MSP-204' },
                fields: {
                  type: 'object',
                  properties: {
                    summary: { type: 'string', example: 'Fix checkout pagination' },
                    description: { description: 'Plain text string or Atlassian Document Format (ADF) JSON object' },
                    labels: { type: 'array', items: { type: 'string' }, example: ['ai-eligible'] },
                    priority: { type: 'object', properties: { name: { type: 'string', example: 'High' } } },
                    project: { type: 'object', properties: { key: { type: 'string', example: 'MSP' } } },
                  },
                },
              },
            },
          },
        },

        // =====================================================================
        // 5. Response `data` Schemas (Exact per-endpoint response models)
        // =====================================================================
        HealthData: {
          type: 'object',
          required: ['service', 'status', 'database', 'aiProvider', 'architecture', 'endpoints'],
          properties: {
            service: { type: 'string', example: 'msp-ai-workspace' },
            status: { type: 'string', enum: ['healthy', 'degraded'], example: 'healthy' },
            database: {
              type: 'object',
              required: ['mode', 'connected'],
              properties: {
                mode: { type: 'string', enum: ['postgresql', 'memory-fallback'], example: 'postgresql' },
                connected: { type: 'boolean', example: true },
                latencyMs: { type: 'integer', nullable: true, example: 12 },
                error: { type: 'string', nullable: true },
              },
            },
            aiProvider: { type: 'string', enum: ['none', 'gemini', 'groq', 'anthropic'], example: 'gemini' },
            architecture: {
              type: 'object',
              properties: {
                framework: { type: 'string', example: 'Next.js 14 App Router + PostgreSQL 16' },
                agents: { type: 'array', items: { type: 'string', enum: [...AGENT_IDS] } },
                orchestration: { type: 'string' },
                mergePolicy: { type: 'string' },
                loopCap: { type: 'integer', example: 3 },
              },
            },
            endpoints: { type: 'array', items: { type: 'string' } },
          },
        },
        AgentsMetadataData: {
          type: 'object',
          required: ['agents', 'states', 'transitions', 'invariants'],
          properties: {
            agents: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string', enum: [...AGENT_IDS] },
                  name: { type: 'string' },
                  shortName: { type: 'string' },
                  model: { type: 'string' },
                  role: { type: 'string' },
                  allowedTools: { type: 'array', items: { type: 'string' } },
                  deniedTools: { type: 'array', items: { type: 'string' } },
                },
              },
            },
            states: {
              type: 'object',
              additionalProperties: {
                type: 'object',
                properties: {
                  label: { type: 'string' },
                  description: { type: 'string' },
                  owner: { type: 'string' },
                },
              },
            },
            transitions: {
              type: 'object',
              additionalProperties: { type: 'array', items: { type: 'string', enum: [...WORKFLOW_STATES] } },
            },
            invariants: {
              type: 'object',
              properties: {
                independentSandboxes: { type: 'boolean', example: true },
                testingBeforeReview: { type: 'boolean', example: true },
                maxCombinedReturnLoops: { type: 'integer', example: 3 },
                allowedAutonomousTargetBranch: { type: 'string', enum: ['develop'], example: 'develop' },
                masterProtected: { type: 'boolean', example: true },
              },
            },
          },
        },
        BudgetData: {
          allOf: [
            { $ref: '#/components/schemas/BudgetSummary' },
            {
              type: 'object',
              required: ['aiProvider', 'costOptimizationTips'],
              properties: {
                aiProvider: { type: 'string', enum: ['none', 'gemini', 'groq', 'anthropic'], example: 'gemini' },
                costOptimizationTips: { type: 'array', items: { type: 'string' } },
              },
            },
          ],
        },
        AuditListData: {
          type: 'object',
          required: ['tenantId', 'count', 'events'],
          properties: {
            tenantId: { type: 'string', example: 'tenant-msp-default' },
            count: { type: 'integer', example: 1 },
            events: { type: 'array', items: { $ref: '#/components/schemas/AuditEventRecord' } },
          },
        },
        ProjectListData: {
          type: 'object',
          required: ['count', 'projects'],
          properties: {
            tenantId: { type: 'string', example: 'tenant-msp-default' },
            count: { type: 'integer', example: 1 },
            projects: { type: 'array', items: { $ref: '#/components/schemas/ProjectRecord' } },
          },
        },
        ProjectItemData: {
          type: 'object',
          required: ['project'],
          properties: {
            project: { $ref: '#/components/schemas/ProjectRecord' },
          },
        },
        TicketListData: {
          type: 'object',
          required: ['tenantId', 'count', 'tickets'],
          properties: {
            tenantId: { type: 'string', example: 'tenant-msp-default' },
            count: { type: 'integer', example: 2 },
            tickets: { type: 'array', items: { $ref: '#/components/schemas/TicketRecord' } },
          },
        },
        TicketItemData: {
          type: 'object',
          required: ['ticket'],
          properties: {
            ticket: { $ref: '#/components/schemas/TicketRecord' },
          },
        },
        TicketDetailData: {
          type: 'object',
          required: ['ticket', 'transitions', 'contracts', 'agentRuns', 'approvals'],
          properties: {
            ticket: { $ref: '#/components/schemas/TicketRecord' },
            transitions: { type: 'array', items: { $ref: '#/components/schemas/TransitionRecord' } },
            contracts: { type: 'array', items: { $ref: '#/components/schemas/ContractRecord' } },
            agentRuns: { type: 'array', items: { $ref: '#/components/schemas/AgentRunRecord' } },
            approvals: { type: 'array', items: { $ref: '#/components/schemas/ApprovalRecord' } },
          },
        },
        TransitionData: {
          type: 'object',
          required: ['ticket', 'escalated'],
          properties: {
            ticket: { $ref: '#/components/schemas/TicketRecord' },
            escalated: { type: 'boolean', example: false },
          },
        },
        ContractItemData: {
          type: 'object',
          required: ['contract'],
          properties: {
            contract: { $ref: '#/components/schemas/ContractRecord' },
          },
        },
        ContractValidationData: {
          type: 'object',
          required: ['contract', 'valid', 'data'],
          properties: {
            contract: { type: 'string', enum: [...CONTRACT_KINDS], example: 'RequirementSpec' },
            valid: { type: 'boolean', example: true },
            data: { $ref: '#/components/schemas/AgentContractPayload' },
          },
        },
        ApprovalListData: {
          type: 'object',
          required: ['tenantId', 'count', 'approvals'],
          properties: {
            tenantId: { type: 'string', example: 'tenant-msp-default' },
            count: { type: 'integer', example: 1 },
            approvals: { type: 'array', items: { $ref: '#/components/schemas/ApprovalRecord' } },
          },
        },
        ApprovalItemData: {
          type: 'object',
          required: ['approval'],
          properties: {
            approval: { $ref: '#/components/schemas/ApprovalRecord' },
          },
        },
        ProdStatusData: {
          type: 'object',
          required: ['database', 'liveIntegrations', 'budget', 'counts', 'projects', 'tickets', 'approvals', 'agentRuns', 'events'],
          properties: {
            database: {
              type: 'object',
              properties: {
                mode: { type: 'string', enum: ['postgresql', 'memory-fallback'] },
                connected: { type: 'boolean' },
                latencyMs: { type: 'integer', nullable: true },
              },
            },
            liveIntegrations: {
              type: 'object',
              properties: {
                aiProvider: { type: 'string', enum: ['none', 'gemini', 'groq', 'anthropic'] },
                aiModel: { type: 'string', example: 'gemini-3.5-flash-lite' },
                aiConfigured: { type: 'boolean' },
                agentModels: {
                  type: 'object',
                  properties: {
                    A1: { type: 'string' },
                    A2: { type: 'string' },
                    A3: { type: 'string' },
                    A4: { type: 'string' },
                    A5: { type: 'string' },
                  },
                },
                githubOrg: { type: 'string', example: 'acme-org' },
                githubRepo: { type: 'string', example: 'msp-ai-workspace' },
                githubConnected: { type: 'boolean' },
                githubWebhookConfigured: { type: 'boolean' },
                jiraSiteUrl: { type: 'string', example: 'https://your-org.atlassian.net' },
                jiraConnected: { type: 'boolean' },
                jiraWebhookConfigured: { type: 'boolean' },
                records: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      provider: { type: 'string' },
                      name: { type: 'string' },
                      connectionState: { type: 'string' },
                      webhookHealth: { type: 'string' },
                      lastSyncAt: { type: 'string', format: 'date-time', nullable: true },
                    },
                  },
                },
              },
            },
            budget: { $ref: '#/components/schemas/BudgetSummary' },
            counts: {
              type: 'object',
              properties: {
                projects: { type: 'integer' },
                tickets: { type: 'integer' },
                approvals: { type: 'integer' },
                pendingApprovals: { type: 'integer' },
                agentRuns: { type: 'integer' },
                events: { type: 'integer' },
              },
            },
            projects: { type: 'array', items: { $ref: '#/components/schemas/ProjectRecord' } },
            tickets: { type: 'array', items: { $ref: '#/components/schemas/HydratedTicketRecord' } },
            approvals: { type: 'array', items: { $ref: '#/components/schemas/ApprovalRecord' } },
            agentRuns: { type: 'array', items: { $ref: '#/components/schemas/AgentRunRecord' } },
            events: { type: 'array', items: { $ref: '#/components/schemas/AuditEventRecord' } },
          },
        },
        ProdResetData: {
          type: 'object',
          required: ['cleaned', 'mode'],
          properties: {
            cleaned: { type: 'boolean', example: true },
            mode: { type: 'string', enum: ['postgresql', 'memory-fallback'], example: 'postgresql' },
            message: { type: 'string' },
            preserved: { type: 'array', items: { type: 'string' }, example: ['tenants', 'users', 'projects', 'repositories', 'integrations'] },
            deletedTickets: { type: 'integer', example: 3 },
            deletedTransitions: { type: 'integer', example: 14 },
            deletedContracts: { type: 'integer', example: 8 },
            deletedRuns: { type: 'integer', example: 8 },
            deletedApprovals: { type: 'integer', example: 1 },
            deletedEvents: { type: 'integer', example: 22 },
            deletedWebhookDeliveries: { type: 'integer', example: 4 },
            deletedModuleLocks: { type: 'integer', example: 0 },
          },
        },
        ProdCreateTicketData: {
          type: 'object',
          required: ['ticket'],
          properties: {
            ticket: { $ref: '#/components/schemas/TicketRecord' },
            jiraIssueUrl: { type: 'string', nullable: true, example: 'https://your-org.atlassian.net/browse/MSP-45' },
            jiraSyncNotice: { type: 'string', nullable: true },
          },
        },
        SyncJiraData: {
          type: 'object',
          required: ['scanned', 'importedCount', 'skippedCount', 'importedKeys'],
          properties: {
            scanned: { type: 'integer', example: 5 },
            importedCount: { type: 'integer', example: 2 },
            skippedCount: { type: 'integer', example: 3 },
            importedKeys: { type: 'array', items: { type: 'string' }, example: ['MSP-44', 'MSP-45'] },
          },
        },
        ProdTicketStepData: {
          type: 'object',
          required: ['ticket', 'message'],
          properties: {
            ticket: { $ref: '#/components/schemas/TicketRecord' },
            agentRun: { $ref: '#/components/schemas/AgentRunRecord' },
            escalated: { type: 'boolean', example: false },
            message: { type: 'string', example: 'A4 approved MSP-2001. Ticket is now VERIFIED.' },
          },
        },
        DeleteEntityData: {
          type: 'object',
          required: ['deleted', 'id'],
          properties: {
            deleted: { type: 'boolean', example: true },
            id: { type: 'string', example: 'MSP-2001' },
          },
        },
        GitHubWebhookData: {
          type: 'object',
          required: ['decision', 'deliveryId'],
          properties: {
            decision: { type: 'string', enum: ['ACCEPTED', 'DEDUPLICATED', 'IGNORED_BOT'], example: 'ACCEPTED' },
            deliveryId: { type: 'string', example: '72d3162e-cc78-11e3-81ab-4c9367dc0958' },
            event: { type: 'string', example: 'pull_request' },
            projectKey: { type: 'string', nullable: true, example: 'MSP' },
            repository: { type: 'string', example: 'acme-org/msp-ai-workspace' },
            headSha: { type: 'string', nullable: true, example: 'a1b2c3d4e5f6' },
            conclusion: { type: 'string', example: 'opened' },
            sender: { type: 'string' },
            message: { type: 'string' },
          },
        },
        JiraWebhookData: {
          type: 'object',
          required: ['decision', 'deliveryId'],
          properties: {
            decision: { type: 'string', enum: ['ACCEPTED', 'DEDUPLICATED', 'IGNORED_BOT'], example: 'ACCEPTED' },
            action: { type: 'string', enum: ['START_WORKFLOW', 'SIGNAL_TICKET', 'SIGNAL_STOP'], example: 'START_WORKFLOW' },
            deliveryId: { type: 'string', example: 'jira-del-001' },
            ticketKey: { type: 'string', example: 'MSP-204' },
            projectKey: { type: 'string', nullable: true, example: 'MSP' },
            event: { type: 'string', example: 'jira:issue_created' },
            syncedToDb: { type: 'boolean', example: true },
            temporalCommand: { type: 'string', example: 'start_workflow("TicketWorkflow", id="ticket-MSP-204")' },
            actor: { type: 'string' },
            message: { type: 'string' },
          },
        },
      },
    },
    paths: {
      '/api/health': {
        get: {
          tags: ['System'],
          summary: 'Service, PostgreSQL & AI provider health check',
          description: [
            '**What it does:** Checks live PostgreSQL connectivity + query latency, identifies the active AI provider (`gemini`, `groq`, `anthropic`, or `none`), and returns core platform invariants.',
            '',
            '**When to use:** Render / Docker / Kubernetes liveness & readiness probes, UptimeRobot keep-awake monitors, and quick deployment diagnostics.',
            '',
            '**Auth:** Public (no API key required).',
          ].join('\n'),
          responses: {
            '200': {
              description: 'Health status (`healthy` or `degraded` if PostgreSQL is configured but unreachable).',
              content: okEnvelopeRef('HealthData', {
                service: 'msp-ai-workspace',
                status: 'healthy',
                database: { mode: 'postgresql', connected: true, latencyMs: 12 },
                aiProvider: 'gemini',
                architecture: {
                  framework: 'Next.js 14 App Router + PostgreSQL 16',
                  agents: ['A1', 'A2', 'A3', 'A4', 'A5'],
                  orchestration: 'Deterministic state machine (Temporal-ready)',
                  mergePolicy: 'AI merges to develop only; master requires human approval',
                  loopCap: 3,
                },
                endpoints: ['GET /api/health', 'GET /api/tickets'],
              }),
            },
          },
        },
      },
      '/api/agents': {
        get: {
          tags: ['System'],
          summary: 'List A1–A5 agent definitions, workflow states & transitions',
          description: [
            '**What it does:** Returns metadata for all five independent agents (`A1`–`A5`), tool allow/deny policies, all 18 workflow states, valid state-machine transitions, and hard architectural invariants.',
            '',
            '**When to use:** Rendering the `/agents` center, building the `/workflow` state graph, or auditing autonomous safety boundaries.',
            '',
            '**Auth:** Public.',
          ].join('\n'),
          responses: {
            '200': {
              description: 'Agent catalog and deterministic state machine rules.',
              content: okEnvelopeRef('AgentsMetadataData', {
                agents: [{ id: 'A1', name: 'Requirement Analysis Agent', model: 'Claude Opus 5.5' }],
                states: { NEW: { label: 'New', owner: 'Orchestrator' } },
                transitions: { NEW: ['ANALYZING', 'REJECTED', 'STOPPED'] },
                invariants: {
                  independentSandboxes: true,
                  testingBeforeReview: true,
                  maxCombinedReturnLoops: 3,
                  allowedAutonomousTargetBranch: 'develop',
                  masterProtected: true,
                },
              }),
            },
          },
        },
      },
      '/api/budget': {
        get: {
          tags: ['System'],
          summary: 'Get tenant AI spend, monthly cap & hard-stop guardrails',
          description: [
            '**What it does:** Returns current month AI spend, configured monthly cap (`MONTHLY_BUDGET_USD`), per-ticket limit, `hardStopped` flag, global kill switch state, and active AI provider.',
            '',
            '**When to use:** Cost monitoring dashboards and pre-flight checks before triggering live AI agent steps.',
            '',
            '**Auth:** Optional `x-tenant-id` header (defaults to `tenant-msp-default`).',
          ].join('\n'),
          parameters: commonContextHeaders,
          responses: {
            '200': {
              description: 'Real-time budget telemetry for the tenant.',
              content: okEnvelopeRef('BudgetData', {
                tenantId: 'tenant-msp-default',
                monthlyBudgetUsd: 10,
                perTicketLimitUsd: 0.5,
                perStageLimitUsd: 0.25,
                currentMonthSpendUsd: 0.14,
                remainingUsd: 9.86,
                utilizationPct: 1.4,
                budgetHardStop: true,
                hardStopped: false,
                globalKillSwitch: false,
                aiProvider: 'gemini',
                costOptimizationTips: ['Keep BUDGET_HARD_STOP=true so monthly spend never crosses your cap.'],
              }),
            },
            '500': errResponse('Database query failed', 'DB_ERROR', 'Failed to load budget telemetry'),
          },
        },
      },
      '/api/audit': {
        get: {
          tags: ['System'],
          summary: 'List tenant audit trail & activity events',
          description: [
            '**What it does:** Fetches chronological audit records containing both human-readable `summary` text and `technicalLog` details for agent runs, approvals, state transitions, and blocked security attempts.',
            '',
            '**When to use:** Populating `/audit`, compliance checks, and incident debugging.',
          ].join('\n'),
          parameters: [
            ...commonContextHeaders,
            {
              name: 'limit',
              in: 'query',
              required: false,
              schema: { type: 'integer', default: 50, minimum: 1, maximum: 500 },
              description: 'Maximum number of recent audit events to return.',
            },
          ],
          responses: {
            '200': {
              description: 'List of audit events.',
              content: okEnvelopeRef('AuditListData', {
                tenantId: 'tenant-msp-default',
                count: 1,
                events: [
                  {
                    id: 'evt-1',
                    tenantId: 'tenant-msp-default',
                    ticketId: 'tkt-9f8e7d6c',
                    ticketKey: 'MSP-1001',
                    agentId: 'A1',
                    level: 'SUCCESS',
                    summary: 'RequirementSpec v1 generated with clarity score 0.92.',
                    technicalLog: 'provider=gemini tokens=1420 cost=$0.0002',
                    createdAt: '2026-12-08T09:00:00.000Z',
                  },
                ],
              }),
            },
            '500': errResponse('Database query failed', 'DB_ERROR', 'Failed to fetch audit events'),
          },
        },
      },
      '/api/openapi': {
        get: {
          tags: ['System'],
          summary: 'Download live OpenAPI 3.0.3 JSON specification',
          description: [
            '**What it does:** Dynamically returns this complete OpenAPI 3.0.3 JSON document with the active server origin prepended so Swagger UI "Try it out" targets the right host automatically.',
            '',
            '**When to use:** Importing into Postman, Insomnia, Swagger Editor, or powering `/api-docs`.',
          ].join('\n'),
          responses: {
            '200': {
              description: 'OpenAPI 3.0.3 JSON document.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['openapi', 'info', 'paths', 'components'],
                    properties: {
                      openapi: { type: 'string', example: '3.0.3' },
                      info: { type: 'object' },
                      servers: { type: 'array', items: { type: 'object' } },
                      paths: { type: 'object' },
                      components: { type: 'object' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/api/projects': {
        get: {
          tags: ['Projects'],
          summary: 'List all projects & connected repositories',
          description: [
            '**What it does:** Lists all projects belonging to the tenant along with their repositories (enforcing `defaultBranch: develop`), Phase 0 readiness checklist, workflow settings, and integration configs.',
            '',
            '**When to use:** Project selectors, onboarding screens, and CI automation lookups.',
          ].join('\n'),
          parameters: commonContextHeaders,
          responses: {
            '200': {
              description: 'Tenant project list.',
              content: okEnvelopeRef('ProjectListData'),
            },
            '500': errResponse('Database error', 'DB_ERROR', 'Failed to load projects'),
          },
        },
        post: {
          tags: ['Projects'],
          summary: 'Create a new project & repository record',
          description: [
            '**What it does:** Persists a new project and links its default `develop`-branch Git repository.',
            '',
            '**When to use:** Onboarding a new client repository or service via API/automation.',
            '',
            '**Auth & RBAC:** Requires `x-api-key` (or Bearer token) and `settings:edit` permission (`Admin` or `Tech Lead`).',
          ].join('\n'),
          security: authSecurity,
          parameters: commonContextHeaders,
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CreateProjectRequest' },
                example: {
                  projectKey: 'PAY',
                  name: 'Payments Core',
                  description: 'Billing & invoice microservice',
                  techStack: ['Next.js', 'PostgreSQL', 'TypeScript'],
                  ticketSystem: 'Jira',
                  repoFullName: 'acme-org/msp-ai-workspace',
                },
              },
            },
          },
          responses: {
            '201': {
              description: 'Project created successfully.',
              content: okEnvelopeRef('ProjectItemData'),
            },
            '400': errResponse('Missing required fields or invalid JSON', 'VALIDATION_ERROR', 'projectKey and name are required.'),
            '401': errResponse('Missing or invalid API key', 'UNAUTHORIZED', 'Missing or invalid X-API-Key / Authorization Bearer token.'),
            '403': errResponse('Insufficient RBAC permissions', 'FORBIDDEN', 'Role Viewer is not permitted to create project.'),
            '500': errResponse('Creation failed', 'CREATE_PROJECT_FAILED', 'Failed to create project'),
          },
        },
      },
      '/api/tickets': {
        get: {
          tags: ['Tickets'],
          summary: 'List tickets with state, risk & search filters',
          description: [
            '**What it does:** Queries tenant tickets from PostgreSQL (or in-memory fallback) with optional filtering by workflow state, risk level, search keyword, and result limit.',
            '',
            '**When to use:** Ticket tables (`/tasks`), dashboards, and external polling scripts.',
          ].join('\n'),
          parameters: [
            ...commonContextHeaders,
            { name: 'state', in: 'query', schema: { type: 'string', enum: [...WORKFLOW_STATES] }, description: 'Filter by workflow state (e.g. ANALYZING, TESTING).' },
            { name: 'risk', in: 'query', schema: { type: 'string', enum: [...RISK_LEVELS] }, description: 'Filter by risk level (low, medium, high).' },
            { name: 'search', in: 'query', schema: { type: 'string' }, description: 'Case-insensitive search across ticketKey and title.' },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 50, minimum: 1, maximum: 200 } },
          ],
          responses: {
            '200': {
              description: 'Filtered ticket collection.',
              content: okEnvelopeRef('TicketListData'),
            },
            '500': errResponse('Database error', 'DB_ERROR', 'Failed to fetch tickets'),
          },
        },
        post: {
          tags: ['Tickets'],
          summary: 'Create a new ticket (enforces develop-only target & rate limit)',
          description: [
            '**What it does:** Creates a new ticket in state `NEW` and records an initial audit event.',
            '',
            '**Guardrails & Rules:**',
            '- `targetBranch` **must** be `develop`; targeting `master` or `main` is rejected with `403`.',
            '- Rate limited to **60 requests / minute per tenant** (`429 RATE_LIMITED`).',
            '- Out-of-scope categories (e.g. `Database migration`, `Production deployment`) are automatically flagged `outOfAutonomousScope: true`.',
            '',
            '**Auth & RBAC:** Requires `x-api-key` + `ticket:create` permission.',
          ].join('\n'),
          security: authSecurity,
          parameters: commonContextHeaders,
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CreateTicketRequest' },
                example: {
                  ticketKey: 'MSP-2001',
                  title: 'Optimize invoice query index',
                  description: 'Add composite index on tenant_id and created_at to keep billing exports under 40ms.',
                  category: 'Performance improvement',
                  priority: 'High',
                  risk: 'low',
                  targetBranch: 'develop',
                  rawAcceptanceCriteria: ['p95 query time drops below 40ms for 100k rows'],
                },
              },
            },
          },
          responses: {
            '201': {
              description: 'Ticket created.',
              content: okEnvelopeRef('TicketItemData'),
            },
            '400': errResponse('Invalid payload', 'VALIDATION_ERROR', 'title and description are required.'),
            '401': errResponse('Unauthorized', 'UNAUTHORIZED', 'Missing or invalid X-API-Key / Authorization Bearer token.'),
            '403': errResponse('Forbidden role or non-develop target branch', 'FORBIDDEN', 'Autonomous AI may only target branch develop.'),
            '429': errResponse('Rate limit exceeded', 'RATE_LIMITED', 'Too many ticket creation requests. Try again shortly.'),
          },
        },
      },
      '/api/tickets/{id}': {
        get: {
          tags: ['Tickets'],
          summary: 'Get complete ticket detail (transitions, contracts, runs & approvals)',
          description: [
            '**What it does:** Loads a single ticket by UUID or `ticketKey` (e.g. `MSP-1001`) hydrated with its full transition history, stored versioned agent contracts (`RequirementSpec`–`MergeResult`), agent runs, and linked approvals.',
            '',
            '**When to use:** Rendering `/tasks/[id]` detail tabs and verifying commit SHA parity across agent outputs.',
          ].join('\n'),
          parameters: [
            ...commonContextHeaders,
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string' },
              example: 'MSP-1001',
              description: 'Ticket UUID or human-readable ticketKey (e.g. MSP-1001).',
            },
          ],
          responses: {
            '200': {
              description: 'Hydrated ticket detail object.',
              content: okEnvelopeRef('TicketDetailData'),
            },
            '404': errResponse('Ticket not found', 'NOT_FOUND', 'Ticket "MSP-9999" not found.'),
          },
        },
      },
      '/api/tickets/{id}/transition': {
        post: {
          tags: ['Tickets'],
          summary: 'Advance ticket through deterministic state machine',
          description: [
            '**What it does:** Validates and executes a single state transition on the ticket while appending an immutable row to `workflow_transitions`.',
            '',
            '**Guardrails & Rules:**',
            '- Enforces `ALLOWED_TRANSITIONS` — invalid state skips return `400/409`.',
            '- Tracks the combined **3-loop cap** across testing (`TESTS_FAILED`) and code review (`CHANGES_REQUESTED`) trips back to `DEVELOPING`. Hitting `3/3` automatically escalates to `ESCALATED` and returns `escalated: true`.',
            '- Supports `idempotencyKey` (`ticket:stage:iteration`) to guarantee safe retries without duplicate transitions.',
            '',
            '**Auth & RBAC:** Requires `x-api-key` + `workflow:control` permission.',
          ].join('\n'),
          security: authSecurity,
          parameters: [
            ...commonContextHeaders,
            { name: 'id', in: 'path', required: true, schema: { type: 'string' }, example: 'MSP-2001', description: 'Ticket UUID or ticketKey.' },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/TransitionRequest' },
                example: {
                  toState: 'ANALYZING',
                  reason: 'A1 Requirement Analysis Agent picked up ticket',
                  agentId: 'A1',
                  idempotencyKey: 'MSP-2001:ANALYZING:1',
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Transition applied (or auto-escalated at loop 3/3).',
              content: okEnvelopeRef('TransitionData'),
            },
            '400': errResponse('Validation or invalid transition', 'VALIDATION_ERROR', 'toState and reason are required.'),
            '401': errResponse('Unauthorized', 'UNAUTHORIZED', 'Missing or invalid X-API-Key / Authorization Bearer token.'),
            '403': errResponse('Forbidden', 'FORBIDDEN', 'Role Viewer cannot transition ticket.'),
            '404': errResponse('Ticket not found', 'NOT_FOUND', 'Ticket not found.'),
          },
        },
      },
      '/api/tickets/{id}/contracts': {
        post: {
          tags: ['Tickets'],
          summary: 'Validate & persist a versioned agent JSON contract on a ticket',
          description: [
            '**What it does:** Validates an agent payload against strict Zod schemas (`RequirementSpec`, `ImplementationReport`, `TestReport`, `ReviewReport`, or `MergeResult`) and stores it as a versioned JSONB row in `agent_contracts`.',
            '',
            '**When to use:** Called by autonomous agents (`A1`–`A5`) or orchestrator workers after each stage completes so downstream agents and A5 pre-merge SHA parity gates can inspect verified artifacts.',
            '',
            '**Auth & RBAC:** Requires `x-api-key` + `workflow:control` permission.',
          ].join('\n'),
          security: authSecurity,
          parameters: [
            ...commonContextHeaders,
            { name: 'id', in: 'path', required: true, schema: { type: 'string' }, example: 'MSP-2001', description: 'Ticket UUID or ticketKey.' },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/SaveContractRequest' },
                example: {
                  agentId: 'A1',
                  contractKind: 'RequirementSpec',
                  headSha: null,
                  payload: {
                    ticket: 'MSP-2001',
                    version: 1,
                    status: 'READY',
                    clarity_score: 0.94,
                    risk: 'low',
                    risk_reasons: [],
                    summary: 'Add composite index on invoices(tenant_id, created_at).',
                    acceptance_criteria: [
                      {
                        id: 'AC-1',
                        given: '100k invoice rows for a tenant',
                        when: 'listing invoices sorted by created_at',
                        then: 'query uses composite index and completes under 40ms',
                      },
                    ],
                    affected: [{ path: 'db/migrations/002_invoice_index.sql', module: 'db', reason: 'Add index' }],
                    business_rules_checked: ['Zero downtime concurrent index creation'],
                    implementation_outline: ['Create index migration', 'Add EXPLAIN query test'],
                    test_plan: ['Verify query plan uses idx_invoices_tenant_created'],
                    out_of_scope: ['Schema column drops'],
                    open_questions: [],
                    generated_at: '2026-12-08T09:00:00.000Z',
                  },
                },
              },
            },
          },
          responses: {
            '201': {
              description: 'Contract validated and stored.',
              content: okEnvelopeRef('ContractItemData'),
            },
            '400': errResponse('Invalid agentId or contractKind', 'VALIDATION_ERROR', 'agentId must be one of A1, A2, A3, A4, A5.'),
            '401': errResponse('Unauthorized', 'UNAUTHORIZED', 'Missing or invalid X-API-Key / Authorization Bearer token.'),
            '403': errResponse('Forbidden', 'FORBIDDEN', 'Role lacks workflow:control permission.'),
            '422': errResponse('Contract failed Zod schema validation', 'SCHEMA_VALIDATION_FAILED', 'Invalid RequirementSpec JSON contract.', ['clarity_score: Number must be <= 1']),
          },
        },
      },
      '/api/approvals': {
        get: {
          tags: ['Approvals'],
          summary: 'List human approval gates',
          description: [
            '**What it does:** Lists all human-in-the-loop approval gates (High-Risk Spec Approval, QA Sign-Off, Human Code Review, Release Gate, Escalations) with their allowed RBAC roles and decision history.',
            '',
            '**When to use:** Populating `/approvals` and checking whether a ticket is waiting on human sign-off.',
          ].join('\n'),
          parameters: [
            ...commonContextHeaders,
            {
              name: 'status',
              in: 'query',
              required: false,
              schema: { type: 'string', enum: ['Pending', 'Approved', 'Rejected', 'Info Requested'] },
              description: 'Optional status filter (e.g. Pending).',
            },
          ],
          responses: {
            '200': {
              description: 'Approval list.',
              content: okEnvelopeRef('ApprovalListData'),
            },
            '500': errResponse('Database error', 'DB_ERROR', 'Failed to load approvals'),
          },
        },
      },
      '/api/approvals/{id}/decide': {
        post: {
          tags: ['Approvals'],
          summary: 'Approve, reject, or request info on an approval gate',
          description: [
            '**What it does:** Records a human decision (`Approved`, `Rejected`, or `Info Requested`) along with mandatory justification `reason` and updates the linked ticket state when applicable.',
            '',
            '**RBAC Enforcement:** Checks caller `x-user-role` against the approval gate\'s `allowedRoles` (e.g. `Viewer` is blocked, QA sign-off requires `QA` or `Admin`).',
            '',
            '**Auth:** Accepts `x-api-key` / Bearer token OR same-origin browser UI requests.',
          ].join('\n'),
          security: authSecurity,
          parameters: [
            ...commonContextHeaders,
            { name: 'id', in: 'path', required: true, schema: { type: 'string' }, example: 'appr-101', description: 'Approval record ID.' },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ApprovalDecisionRequest' },
                examples: {
                  approve: {
                    summary: 'Approve high-risk spec',
                    value: { decision: 'Approved', reason: 'Architecture & security checklist verified.' },
                  },
                  reject: {
                    summary: 'Reject with feedback',
                    value: { decision: 'Rejected', reason: 'Missing rollback plan for billing webhook.' },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Approval decision persisted.',
              content: okEnvelopeRef('ApprovalItemData'),
            },
            '400': errResponse('Missing decision or reason', 'VALIDATION_ERROR', 'decision (Approved|Rejected|Info Requested) and reason are required.'),
            '401': errResponse('Unauthorized', 'UNAUTHORIZED', 'Missing or invalid X-API-Key / Authorization Bearer token.'),
            '403': errResponse('Role not permitted for this gate', 'FORBIDDEN', 'Role Developer is not allowed to decide this approval gate.'),
            '404': errResponse('Approval not found', 'NOT_FOUND', 'Approval record not found.'),
          },
        },
      },
      '/api/contracts/validate': {
        post: {
          tags: ['Contracts'],
          summary: 'Dry-run validate an agent JSON contract against Zod schemas',
          description: [
            '**What it does:** Validates any agent JSON contract (`RequirementSpec`, `ImplementationReport`, `TestReport`, `ReviewReport`, `MergeResult`) without touching the database.',
            '',
            '**When to use:** Local agent prompt testing, CI contract verification, and debugging schema mismatches before calling `POST /api/tickets/{id}/contracts`.',
            '',
            '**Auth:** Public (stateless validation).',
          ].join('\n'),
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ValidateContractRequest' },
                example: {
                  contract: 'RequirementSpec',
                  payload: {
                    ticket: 'MSP-2001',
                    version: 1,
                    status: 'READY',
                    clarity_score: 0.91,
                    risk: 'low',
                    risk_reasons: [],
                    summary: 'Optimize invoice listing query with composite index.',
                    acceptance_criteria: [
                      { id: 'AC-1', given: '100k rows', when: 'fetching page 1', then: 'responds under 40ms' },
                    ],
                    affected: [{ path: 'db/migrations/002_idx.sql', module: 'db', reason: 'Add index' }],
                    test_plan: ['Benchmark query plan'],
                    generated_at: '2026-12-08T09:00:00.000Z',
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Payload conforms to Zod contract schema.',
              content: okEnvelopeRef('ContractValidationData'),
            },
            '400': errResponse('Unknown contract type or invalid JSON', 'UNKNOWN_CONTRACT', 'contract must be one of: RequirementSpec, ImplementationReport, TestReport, ReviewReport, MergeResult'),
            '422': errResponse('Schema validation failed', 'SCHEMA_VALIDATION_FAILED', 'Invalid RequirementSpec JSON contract.', ['summary: Required']),
          },
        },
      },
      '/api/prod/status': {
        get: {
          tags: ['Production Live Mode'],
          summary: 'Get full live production workspace snapshot (DB + AI + GitHub + Jira)',
          description: [
            '**What it does:** Aggregates live PostgreSQL health, non-secret integration states (AI provider & per-agent models A1–A5, GitHub org/repo/webhook readiness, Jira site/webhook readiness), budget telemetry, entity counts, projects, hydrated tickets (with transitions, contracts, and agent runs), approvals, and audit events in a single call.',
            '',
            '**When to use:** Hydrating all screens in Live Production Mode without any mock/dummy data.',
          ].join('\n'),
          parameters: commonContextHeaders,
          responses: {
            '200': {
              description: 'Complete live workspace state.',
              content: okEnvelopeRef('ProdStatusData'),
            },
            '500': errResponse('Status query failed', 'PROD_STATUS_ERROR', 'Failed to load live production status'),
          },
        },
      },
      '/api/prod/reset': {
        post: {
          tags: ['Production Live Mode'],
          summary: 'Clean operational data while preserving projects & live integrations',
          description: [
            '**What it does:** Deletes operational tables (`tickets`, `workflow_transitions`, `agent_contracts`, `agent_runs`, `approvals`, `activity_events`, `webhook_deliveries`, `module_locks`) and resets `current_month_spend_usd = 0` inside a single SQL transaction, while keeping `tenants`, `users`, `projects`, `repositories`, and live GitHub/Jira `integrations` untouched.',
            '',
            '**When to use:** Clearing test/demo runs before going live with real client tickets.',
            '',
            '**Auth & RBAC:** Requires `x-api-key` + `settings:edit` permission.',
          ].join('\n'),
          security: authSecurity,
          parameters: commonContextHeaders,
          responses: {
            '200': {
              description: 'Operational data cleaned with deletion counts.',
              content: okEnvelopeRef('ProdResetData', {
                cleaned: true,
                mode: 'postgresql',
                preserved: ['tenants', 'users', 'projects', 'repositories', 'integrations'],
                deletedTickets: 3,
                deletedTransitions: 14,
                deletedContracts: 8,
                deletedRuns: 8,
                deletedApprovals: 1,
                deletedEvents: 22,
                deletedWebhookDeliveries: 4,
                deletedModuleLocks: 0,
              }),
            },
            '401': errResponse('Unauthorized', 'UNAUTHORIZED', 'Missing or invalid X-API-Key / Authorization Bearer token.'),
            '403': errResponse('Forbidden', 'FORBIDDEN', 'Role lacks settings:edit permission.'),
          },
        },
      },
      '/api/prod/github/branches': {
        get: {
          tags: ['Production Live Mode'],
          summary: 'Inspect GitHub repository branches (using saved project PAT if projectId is supplied)',
          security: authSecurity,
          parameters: [
            ...commonContextHeaders,
            { name: 'repo', in: 'query', schema: { type: 'string' }, example: 'acme-org/msp-ai-workspace' },
            { name: 'projectId', in: 'query', schema: { type: 'string' }, description: 'Optional project ID to inspect private repo branches using the encrypted project PAT.' },
          ],
          responses: {
            '200': { description: 'Branch list returned.' },
          },
        },
        post: {
          tags: ['Production Live Mode'],
          summary: 'Inspect GitHub repository branches using a transient or saved PAT without exposing it in URL query logs',
          security: authSecurity,
          parameters: commonContextHeaders,
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    repo: { type: 'string', example: 'acme-org/msp-ai-workspace' },
                    projectId: { type: 'string' },
                    githubToken: { type: 'string', writeOnly: true },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Branch list returned.' },
            '401': errResponse('Unauthorized', 'UNAUTHORIZED', 'Missing or invalid X-API-Key / Authorization Bearer token.'),
          },
        },
      },
      '/api/prod/secrets/generate': {
        post: {
          tags: ['Production Live Mode'],
          summary: 'Generate a CSPRNG random secret key (webhook HMAC, MSP_API_KEY, or MSP_ENCRYPTION_KEY)',
          description: 'Generates a cryptographically random 24- or 32-byte key on demand using Node CSPRNG. Master/API keys are never stored by the server.',
          security: authSecurity,
          parameters: commonContextHeaders,
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    kind: { type: 'string', enum: ['gh', 'jira', 'api', 'enc'], default: 'api' },
                    projectKey: { type: 'string', example: 'PAY' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'CSPRNG random secret generated.' },
            '401': errResponse('Unauthorized', 'UNAUTHORIZED', 'Missing or invalid X-API-Key / Authorization Bearer token.'),
          },
        },
      },
      '/api/prod/integrations/test': {
        post: {
          tags: ['Production Live Mode'],
          summary: 'Verify GitHub, Jira, or AI provider credentials live before or after saving',
          security: authSecurity,
          parameters: commonContextHeaders,
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['kind'],
                  properties: {
                    kind: { type: 'string', enum: ['github', 'jira', 'ai'] },
                    projectId: { type: 'string', description: 'Optional saved project ID to test encrypted stored credentials without re-entering tokens.' },
                    githubRepo: { type: 'string' },
                    githubToken: { type: 'string', writeOnly: true },
                    jiraSiteUrl: { type: 'string' },
                    jiraEmail: { type: 'string' },
                    jiraApiToken: { type: 'string', writeOnly: true },
                    jiraProjectKey: { type: 'string' },
                    aiKeyId: { type: 'string', description: 'Optional saved LLM key ID from project.integrationConfig.aiApiKeys to verify without re-entering the key.' },
                    aiProvider: { type: 'string', enum: ['inherit', 'gemini', 'groq', 'anthropic', 'none'] },
                    aiModel: { type: 'string' },
                    aiApiKey: { type: 'string', writeOnly: true },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Verification result (`ok`, sanitized `message`, and diagnostic metadata).' },
            '401': errResponse('Unauthorized', 'UNAUTHORIZED', 'Missing or invalid X-API-Key / Authorization Bearer token.'),
          },
        },
      },
      '/api/prod/projects': {
        get: {
          tags: ['Production Live Mode'],
          summary: 'List live production projects',
          description: '**What it does:** Returns all live projects configured in PostgreSQL for the tenant.',
          parameters: commonContextHeaders,
          responses: {
            '200': {
              description: 'Production projects list.',
              content: okEnvelopeRef('ProjectListData'),
            },
          },
        },
        post: {
          tags: ['Production Live Mode'],
          summary: 'Create a live production project',
          description: [
            '**What it does:** Creates a new production project in PostgreSQL and enforces unique uppercase `projectKey` (`409 DUPLICATE_PROJECT_KEY` on collision).',
            '',
            '**Auth & RBAC:** API key or same-origin UI + `settings:edit` permission.',
          ].join('\n'),
          security: authSecurity,
          parameters: commonContextHeaders,
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CreateProjectRequest' },
              },
            },
          },
          responses: {
            '201': {
              description: 'Production project created.',
              content: okEnvelopeRef('ProjectItemData'),
            },
            '400': errResponse('Validation error', 'VALIDATION_ERROR', 'projectKey and name are required.'),
            '401': errResponse('Unauthorized', 'UNAUTHORIZED', 'Missing or invalid X-API-Key / Authorization Bearer token.'),
            '403': errResponse('Forbidden', 'FORBIDDEN', 'Role lacks settings:edit permission.'),
            '409': errResponse('Duplicate project key', 'DUPLICATE_PROJECT_KEY', 'Project key "PAY" already exists. Choose a unique key.'),
          },
        },
      },
      '/api/prod/projects/{id}': {
        patch: {
          tags: ['Production Live Mode'],
          summary: 'Update per-project GitHub & Jira integration settings',
          description: [
            '**What it does:** Updates `integrationConfig` (`githubRepo`, `githubWebhookSecret`, `jiraSiteUrl`, `jiraProjectKey`, `jiraWebhookSecret`) for a specific project so multi-repo / multi-Jira-board routing works seamlessly.',
            '',
            '**Auth & RBAC:** API key or same-origin UI + `settings:edit` permission.',
          ].join('\n'),
          security: authSecurity,
          parameters: [
            ...commonContextHeaders,
            { name: 'id', in: 'path', required: true, schema: { type: 'string' }, example: 'proj-msp-core', description: 'Project ID or projectKey.' },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UpdateProjectIntegrationRequest' },
                example: {
                  integrationConfig: {
                    githubRepo: 'acme-org/msp-ai-workspace',
                    jiraSiteUrl: 'https://your-org.atlassian.net',
                    jiraProjectKey: 'MSP',
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Project integration updated.',
              content: okEnvelopeRef('ProjectItemData'),
            },
            '401': errResponse('Unauthorized', 'UNAUTHORIZED', 'Missing or invalid X-API-Key / Authorization Bearer token.'),
            '403': errResponse('Forbidden', 'FORBIDDEN', 'Role lacks settings:edit permission.'),
            '404': errResponse('Project not found', 'NOT_FOUND', 'Project "proj-missing" not found.'),
          },
        },
        delete: {
          tags: ['Production Live Mode'],
          summary: 'Delete a production project',
          description: [
            '**What it does:** Permanently removes a project from PostgreSQL.',
            '',
            '**Auth & RBAC:** API key or same-origin UI + `settings:edit` permission.',
          ].join('\n'),
          security: authSecurity,
          parameters: [
            ...commonContextHeaders,
            { name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: 'Project ID.' },
          ],
          responses: {
            '200': {
              description: 'Project deleted.',
              content: okEnvelopeRef('DeleteEntityData', { deleted: true, id: 'proj-123' }),
            },
            '401': errResponse('Unauthorized', 'UNAUTHORIZED', 'Missing or invalid X-API-Key / Authorization Bearer token.'),
            '403': errResponse('Forbidden', 'FORBIDDEN', 'Role lacks settings:edit permission.'),
            '404': errResponse('Project not found', 'NOT_FOUND', 'Project "proj-123" not found.'),
          },
        },
      },
      '/api/prod/projects/{id}/secrets/reveal': {
        post: {
          tags: ['Production Live Mode'],
          summary: 'Reveal a project webhook HMAC secret on demand (audits access)',
          description: 'Reveals only GitHub or Jira webhook signing secrets (`kind`: `"github"` | `"jira"`). GitHub PATs, Jira API tokens, and AI API keys are strictly write-only and cannot be revealed.',
          security: authSecurity,
          parameters: [
            ...commonContextHeaders,
            { name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: 'Project ID or projectKey.' },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['kind'],
                  properties: { kind: { type: 'string', enum: ['github', 'jira'] } },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Decrypted webhook HMAC secret returned with audit log recorded.' },
            '400': errResponse('Invalid secret kind', 'INVALID_SECRET_KIND', 'Only webhook secrets ("github" | "jira") can be revealed.'),
            '401': errResponse('Unauthorized', 'UNAUTHORIZED', 'Missing or invalid X-API-Key / Authorization Bearer token.'),
            '404': errResponse('Project not found', 'NOT_FOUND', 'Project not found.'),
          },
        },
      },
      '/api/prod/projects/{id}/secrets/rotate': {
        post: {
          tags: ['Production Live Mode'],
          summary: 'Rotate a project webhook HMAC secret to a fresh CSPRNG random secret',
          security: authSecurity,
          parameters: [
            ...commonContextHeaders,
            { name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: 'Project ID or projectKey.' },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['kind'],
                  properties: { kind: { type: 'string', enum: ['github', 'jira'] } },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Rotated webhook secret and updated sanitized project returned.' },
            '401': errResponse('Unauthorized', 'UNAUTHORIZED', 'Missing or invalid X-API-Key / Authorization Bearer token.'),
            '404': errResponse('Project not found', 'NOT_FOUND', 'Project not found.'),
          },
        },
      },
      '/api/prod/tickets': {
        post: {
          tags: ['Production Live Mode'],
          summary: 'Create a live ticket (with optional direct Jira Cloud issue creation)',
          description: [
            '**What it does:** Creates a real ticket in PostgreSQL routed to the matching project & GitHub repository. If `syncToJira: true` and Jira credentials are configured, it first creates a live issue in Jira Cloud (`POST /rest/api/3/issue`) and uses the returned Jira key (e.g. `MSP-45`).',
            '',
            '**When to use:** Creating live tasks from `/tasks/new` with two-way Jira sync.',
            '',
            '**Auth & RBAC:** API key or same-origin UI + `ticket:create` permission.',
          ].join('\n'),
          security: authSecurity,
          parameters: commonContextHeaders,
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ProdCreateTicketRequest' },
                example: {
                  projectKey: 'MSP',
                  title: 'Add CSV export to audit log table',
                  description: 'Allow Admins and Tech Leads to export filtered audit events as CSV.',
                  category: 'Small feature',
                  priority: 'Medium',
                  risk: 'low',
                  targetBranch: 'develop',
                  syncToJira: true,
                  jiraIssueType: 'Task',
                },
              },
            },
          },
          responses: {
            '201': {
              description: 'Live ticket created (with optional Jira URL/notice).',
              content: okEnvelopeRef('ProdCreateTicketData'),
            },
            '400': errResponse('Validation error', 'VALIDATION_ERROR', 'Title and description are required.'),
            '401': errResponse('Unauthorized', 'UNAUTHORIZED', 'Missing or invalid X-API-Key / Authorization Bearer token.'),
            '403': errResponse('Forbidden', 'FORBIDDEN', 'Role lacks ticket:create permission.'),
          },
        },
      },
      '/api/prod/tickets/sync-jira': {
        post: {
          tags: ['Production Live Mode'],
          summary: 'Pull latest live issues from Jira Cloud REST API v3 into PostgreSQL',
          description: [
            '**What it does:** Queries Jira Cloud (`/rest/api/3/search/jql`, up to 25 most recently updated issues) and imports any missing issues into PostgreSQL, routing each ticket to its matching project & repository.',
            '',
            '**When to use:** Initial board sync, manual "Sync Jira Now" button, or recovering missed webhooks.',
            '',
            '**Requires Env:** `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`.',
          ].join('\n'),
          security: authSecurity,
          parameters: commonContextHeaders,
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/SyncJiraRequest' },
                example: { projectKey: 'MSP' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Jira pull completed with scanned/imported/skipped counts.',
              content: okEnvelopeRef('SyncJiraData', {
                scanned: 5,
                importedCount: 2,
                skippedCount: 3,
                importedKeys: ['MSP-44', 'MSP-45'],
              }),
            },
            '400': errResponse('Jira not configured', 'JIRA_NOT_CONFIGURED', 'Jira credentials (JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN) are not configured on the backend.'),
            '401': errResponse('Unauthorized', 'UNAUTHORIZED', 'Missing or invalid X-API-Key / Authorization Bearer token.'),
            '502': errResponse('Upstream Jira API error', 'JIRA_SYNC_ERROR', 'Jira API error (401): Unauthorized'),
          },
        },
      },
      '/api/prod/tickets/{id}': {
        delete: {
          tags: ['Production Live Mode'],
          summary: 'Delete a live production ticket',
          description: [
            '**What it does:** Deletes a specific ticket and its cascaded records from PostgreSQL.',
            '',
            '**Auth & RBAC:** API key or same-origin UI + `ticket:create` permission.',
          ].join('\n'),
          security: authSecurity,
          parameters: [
            ...commonContextHeaders,
            { name: 'id', in: 'path', required: true, schema: { type: 'string' }, example: 'MSP-2001', description: 'Ticket UUID or ticketKey.' },
          ],
          responses: {
            '200': {
              description: 'Ticket deleted.',
              content: okEnvelopeRef('DeleteEntityData', { deleted: true, id: 'MSP-2001' }),
            },
            '401': errResponse('Unauthorized', 'UNAUTHORIZED', 'Missing or invalid X-API-Key / Authorization Bearer token.'),
            '403': errResponse('Forbidden', 'FORBIDDEN', 'Role lacks ticket:create permission.'),
            '404': errResponse('Ticket not found', 'NOT_FOUND', 'Ticket "MSP-2001" not found.'),
          },
        },
      },
      '/api/prod/tickets/{id}/step': {
        post: {
          tags: ['Production Live Mode'],
          summary: 'Execute the next live AI agent step (A1 → A2 → CI → A3 → A4 → A5)',
          description: [
            '**What it does:** The core live orchestration endpoint! Inspects the ticket\'s current state and executes the next autonomous agent stage:',
            '- `NEW` / `NEEDS_INFO` → runs **A1** (Requirement Analysis via configured Gemini/Groq/Anthropic provider) and saves `RequirementSpec`.',
            '- `READY_FOR_DEV` / `TESTS_FAILED` / `CHANGES_REQUESTED` → runs **A2** (checks real GitHub `develop` ref, drafts implementation + PR metadata) and saves `ImplementationReport`.',
            '- `CI` → runs **A3** (Testing & coverage verification) and saves `TestReport`.',
            '- `TESTING` → runs **A4** (Code & security review) and saves `ReviewReport`.',
            '- `VERIFIED` / `MERGING` → runs **A5** (9-gate pre-merge SHA verification & merge to `develop`) and saves `MergeResult`.',
            '',
            '**Guardrails:** Immediately blocks with `409` if `globalKillSwitch` is enabled or `monthlyBudgetUsd` hard-stop is reached. Records token counts and USD spend after every run.',
            '',
            '**Auth & RBAC:** API key or same-origin UI + `workflow:control` permission.',
          ].join('\n'),
          security: authSecurity,
          parameters: [
            ...commonContextHeaders,
            { name: 'id', in: 'path', required: true, schema: { type: 'string' }, example: 'MSP-2001', description: 'Ticket UUID or ticketKey.' },
          ],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ProdTicketStepRequest' },
                examples: {
                  normalStep: { summary: 'Advance to next stage (empty body)', value: {} },
                  answerClarifications: {
                    summary: 'Resume from NEEDS_INFO with answers',
                    value: {
                      clarificationAnswers: {
                        '1': 'Store timestamps in UTC ISO-8601 format.',
                        '2': 'Return HTTP 422 on invalid filter range.',
                      },
                    },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Agent step executed and persisted.',
              content: okEnvelopeRef('ProdTicketStepData'),
            },
            '401': errResponse('Unauthorized', 'UNAUTHORIZED', 'Missing or invalid X-API-Key / Authorization Bearer token.'),
            '403': errResponse('Forbidden', 'FORBIDDEN', 'Role lacks workflow:control permission.'),
            '404': errResponse('Ticket not found', 'NOT_FOUND', 'Ticket "MSP-2001" not found.'),
            '409': errResponse('Kill switch active, budget hard-stop reached, or unsupported state', 'BUDGET_HARD_STOP', 'Monthly budget limit ($10) reached ($10.02 spent).'),
          },
        },
      },
      '/api/prod/tickets/{id}/stop': {
        post: {
          tags: ['Production Live Mode'],
          summary: 'Manually stop an active ticket workflow',
          description: [
            '**What it does:** Immediately transitions an active ticket to `STOPPED` so no further autonomous agent steps execute.',
            '',
            '**When to use:** Emergency brake, scope changes, or human takeover.',
            '',
            '**Auth & RBAC:** API key or same-origin UI + `workflow:control` permission.',
          ].join('\n'),
          security: authSecurity,
          parameters: [
            ...commonContextHeaders,
            { name: 'id', in: 'path', required: true, schema: { type: 'string' }, example: 'MSP-2001', description: 'Ticket UUID or ticketKey.' },
          ],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ProdTicketStopRequest' },
                example: { reason: 'Paused by Tech Lead for scope review.' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Ticket transitioned to STOPPED.',
              content: okEnvelopeRef('TicketItemData'),
            },
            '401': errResponse('Unauthorized', 'UNAUTHORIZED', 'Missing or invalid X-API-Key / Authorization Bearer token.'),
            '403': errResponse('Forbidden', 'FORBIDDEN', 'Role lacks workflow:control permission.'),
            '404': errResponse('Ticket not found', 'NOT_FOUND', 'Ticket "MSP-2001" not found.'),
          },
        },
      },
      '/api/webhooks/github': {
        post: {
          tags: ['Webhooks'],
          summary: 'Inbound GitHub webhook receiver (HMAC-SHA256 + branch guard)',
          description: [
            '**What it does:** Receives GitHub repository webhook events (`ping`, `pull_request`, `check_suite`, `issue_comment`) and logs them into PostgreSQL.',
            '',
            '**Security & Idempotency Pipeline:**',
            '1. Verifies `X-Hub-Signature-256` HMAC-SHA256 signature against project-specific secret (via `?project=KEY`) or global `GITHUB_WEBHOOK_SECRET` (`401` on mismatch).',
            '2. Deduplicates `X-GitHub-Delivery` durably in `webhook_deliveries` (`decision: DEDUPLICATED`).',
            '3. Ignores self-authored bot `issue_comment` events to prevent infinite recursion (`decision: IGNORED_BOT`).',
            '4. **Layer-2 Branch Protection:** Blocks any PR whose `base.ref` is not `develop` (e.g. `master`/`main`) with `403 FORBIDDEN_TARGET_BRANCH` and writes a `Security` `BLOCKED` audit record.',
            '',
            '**Webhook URL to configure in GitHub:** `https://msp-ai-workspace.onrender.com/api/webhooks/github`',
          ].join('\n'),
          security: [{ GitHubWebhookSignature: [] }],
          parameters: [
            { name: 'project', in: 'query', required: false, schema: { type: 'string' }, example: 'MSP', description: 'Optional project key for per-project webhook secret lookup.' },
            { name: 'x-github-event', in: 'header', required: false, schema: { type: 'string', example: 'pull_request' } },
            { name: 'x-github-delivery', in: 'header', required: false, schema: { type: 'string', example: '72d3162e-cc78-11e3-81ab-4c9367dc0958' } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/GitHubWebhookRequest' },
                examples: {
                  validDevelopPr: {
                    summary: 'Valid PR targeting develop',
                    value: {
                      action: 'opened',
                      repository: { full_name: 'acme-org/msp-ai-workspace' },
                      sender: { login: 'acme-org' },
                      pull_request: {
                        number: 42,
                        title: 'feat(MSP-2001): add composite invoice index',
                        base: { ref: 'develop' },
                        head: { ref: 'ai/MSP-2001-invoice-index', sha: 'a1b2c3d4e5f6' },
                      },
                    },
                  },
                  blockedMasterPr: {
                    summary: 'Forbidden PR targeting master (returns 403)',
                    value: {
                      action: 'opened',
                      repository: { full_name: 'acme-org/msp-ai-workspace' },
                      sender: { login: 'acme-org' },
                      pull_request: {
                        number: 43,
                        title: 'direct push to master',
                        base: { ref: 'master' },
                        head: { ref: 'ai/MSP-2001-bad', sha: 'f9e8d7c6b5a4' },
                      },
                    },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Webhook processed (`ACCEPTED`, `DEDUPLICATED`, or `IGNORED_BOT`).',
              content: okEnvelopeRef('GitHubWebhookData', {
                decision: 'ACCEPTED',
                deliveryId: '72d3162e-cc78-11e3-81ab-4c9367dc0958',
                event: 'pull_request',
                projectKey: 'MSP',
                repository: 'acme-org/msp-ai-workspace',
                headSha: 'a1b2c3d4e5f6',
                conclusion: 'opened',
              }),
            },
            '400': errResponse('Invalid JSON body', 'INVALID_JSON', 'Webhook body must be valid JSON.'),
            '401': errResponse('HMAC verification failed', 'INVALID_SIGNATURE', 'HMAC-SHA256 verification failed on X-Hub-Signature-256 header.'),
            '403': errResponse('PR targets forbidden branch', 'FORBIDDEN_TARGET_BRANCH', 'AI cannot target branch "master". Only "develop" is allowed.'),
          },
        },
      },
      '/api/webhooks/jira': {
        post: {
          tags: ['Webhooks'],
          summary: 'Inbound Jira Cloud webhook receiver (HMAC-SHA256 + auto ticket import)',
          description: [
            '**What it does:** Receives Jira Cloud issue & comment webhooks, verifies HMAC-SHA256 (`X-Jira-Signature` / `X-Hub-Signature`), deduplicates deliveries, suppresses bot recursion, and **automatically imports new Jira issues into PostgreSQL** routed to their matching project & repository.',
            '',
            '**Label Controls:**',
            '- Label `ai:stop` → returns `action: SIGNAL_STOP` to halt workflow execution.',
            '- Label `ai-eligible` → returns `action: START_WORKFLOW` for autonomous pickup.',
            '',
            '**Webhook URL to configure in Jira Cloud:** `https://msp-ai-workspace.onrender.com/api/webhooks/jira`',
          ].join('\n'),
          security: [{ JiraWebhookSignature: [] }],
          parameters: [
            { name: 'project', in: 'query', required: false, schema: { type: 'string' }, example: 'MSP', description: 'Optional project key override (otherwise inferred from Jira issue key prefix).' },
            { name: 'x-atlassian-webhook-identifier', in: 'header', required: false, schema: { type: 'string', example: 'jira-del-20261208-01' } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/JiraWebhookRequest' },
                examples: {
                  issueCreated: {
                    summary: 'New ai-eligible Jira issue',
                    value: {
                      webhookEvent: 'jira:issue_created',
                      deliveryId: 'jira-del-001',
                      user: { displayName: 'Adarsh Gupta' },
                      issue: {
                        key: 'MSP-204',
                        fields: {
                          summary: 'Fix checkout pagination',
                          description: 'Page 2 repeats the last item from page 1 due to off-by-one offset.',
                          labels: ['ai-eligible'],
                          project: { key: 'MSP' },
                        },
                      },
                    },
                  },
                  emergencyStop: {
                    summary: 'Stop signal via ai:stop label',
                    value: {
                      webhookEvent: 'jira:issue_updated',
                      deliveryId: 'jira-del-002',
                      user: { displayName: 'Tech Lead' },
                      issue: {
                        key: 'MSP-204',
                        fields: {
                          summary: 'Fix checkout pagination',
                          labels: ['ai:stop'],
                          project: { key: 'MSP' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Webhook processed (`ACCEPTED`, `DEDUPLICATED`, or `IGNORED_BOT`).',
              content: okEnvelopeRef('JiraWebhookData', {
                decision: 'ACCEPTED',
                action: 'START_WORKFLOW',
                deliveryId: 'jira-del-001',
                ticketKey: 'MSP-204',
                projectKey: 'MSP',
                event: 'jira:issue_created',
                syncedToDb: true,
                temporalCommand: 'start_workflow("TicketWorkflow", id="ticket-MSP-204")',
              }),
            },
            '400': errResponse('Invalid JSON body', 'INVALID_JSON', 'Webhook body must be valid JSON.'),
            '401': errResponse('HMAC verification failed', 'INVALID_SIGNATURE', 'HMAC-SHA256 verification failed on X-Jira-Signature / X-Hub-Signature header.'),
          },
        },
      },
    },
  };
}
