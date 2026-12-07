# MSP AI WORKSPACE — Architecture & Production Migration Guide

## 1. Alignment With Source Design Documents

This web application implements the interactive domain model, state machine, contracts, and guardrails specified in:
- **MSP Agent Delivery Pipeline (v1.2)**
- **MSP Multi-Agent Delivery System — Technical Design**

### Preserved Non-Negotiable Invariants
1. **Deterministic Orchestrator Ownership:** `src/domain/state-machine/workflowMachine.ts` defines the canonical state graph and `ALLOWED_TRANSITIONS`. Agents cannot invoke each other or mutate state transitions directly.
2. **Test-First Verification (v1.2):** `DEVELOPING → CI → TESTING → IN_REVIEW` is strictly enforced (`canTransition('DEVELOPING', 'IN_REVIEW') === false`). Any new commit from A2 resets verification and must pass A3 Testing before A4 Code Review runs again.
3. **Typed, Validated JSON Contracts:** `src/domain/contracts/schemas.ts` enforces runtime Zod schemas for `RequirementSpec`, `ImplementationReport`, `TestReport`, `ReviewReport`, and `MergeResult`. `MergeResult.base_branch` is strictly typed as literal `'develop'`.
4. **Four-Layer Master Branch Protection:**
   - Layer 1: Git host ruleset (`master` requires human CODEOWNERS approval, no bot bypass)
   - Layer 2: `validateBranchTarget()` & `evaluateMergeGates()` reject any target other than `develop`
   - Layer 3: `evaluatePromptInjectionGuard()` models `.claude/settings.json` deny rules and `.claude/hooks/guard-branches.sh` exit code 2
   - Layer 4: Role-scoped GitHub Apps (`msp-ai-developer` scoped exclusively to `ai/*`)
5. **Combined 3-Loop Escalation Cap:** `checkLoopLimit()` tracks shared return trips across `TESTS_FAILED` and `CHANGES_REQUESTED` (initial development attempt = 0; max 3 return trips) plus early escalation on repeated identical findings.
6. **First-Release Scope Boundaries:** Database migrations, infrastructure changes, production deployments, and incident response are explicitly flagged out of autonomous scope in `src/lib/validation/taskValidation.ts`.
7. **Multi-Tenant MSP Isolation:** Every entity (`Project`, `Ticket`, `ApprovalRequest`, `ActivityEvent`) carries a `tenantId` validated via `assertTenantAccess()`.

---

## 2. Clean Layered Folder Structure

```text
src/
├── app/                     # Next.js App Router pages (11 routes)
│   ├── dashboard/           # Live KPI dashboard & Recharts analytics
│   ├── workflow/            # Interactive WorkflowGraph + Simulation Studio
│   ├── tasks/               # Ticket directory, /tasks/new 4-step wizard, /tasks/[id] 9-tab view
│   ├── agents/              # Five Agent Center + 7-Layer Context
│   ├── approvals/           # RBAC-enforced Human Approval Center
│   ├── projects/            # Projects, repos, module locks, 8-item readiness checklist
│   ├── audit/               # Separated user summaries & technical logs
│   ├── analytics/           # Simulated cost tracking & hard-stop guardrails
│   ├── integrations/        # 11-platform integration & adapter registry
│   └── settings/            # Workspace, Team, Agents, Workflow, Budget, Security Kill Switch
├── components/
│   ├── layout/AppShell.tsx  # Persistent DEMO MODE banner, tenant/role switchers, nav, toasts
│   ├── workflow/            # Interactive WorkflowGraph component
│   └── shared/              # Badges, GlossaryTooltip, HowItWorksModal, ErrorBoundary
├── domain/
│   ├── contracts/           # Zod schemas & TypeScript contracts (5 agent contracts)
│   ├── models/              # Domain types for tenants, tickets, agents, approvals, state
│   ├── state-machine/       # Transitions, merge gate evaluator, loop/diff caps, injection guard
│   └── permissions/         # RBAC matrix & tenant isolation assertions
├── services/
│   ├── demo-engine/         # Deterministic DemoEngine state reducer (10 scenarios + custom tickets)
│   ├── mock-agents/         # Realistic Kotlin/Python/TS contract & diff builders
│   ├── mock-integrations/   # TicketAdapter & GitAdapter interfaces + Demo implementations
│   ├── event-stream/        # Typed local pub/sub event bus (SSE/WebSocket ready)
│   └── storage/             # Seed data & versioned localStorage persistence with cross-tab sync
├── hooks/
│   └── useWorkspace.tsx     # Centralized React state store, auto-playback loop, persistence
├── lib/
│   ├── constants/           # Agent definitions, context layers, glossary, 10 scenarios metadata
│   ├── validation/          # Task creation edge-case validator
│   └── utils/               # Formatting & semantic styling helpers
└── tests/
    ├── unit/                # State machine, RBAC, validation, Zod contract tests (Vitest)
    ├── integration/         # Full 10-scenario DemoEngine verification (Vitest)
    └── e2e/                 # All 10 Playwright browser acceptance journeys
```

---

## 3. Mock vs. Production Integration Matrix

| Subsystem | Demo Implementation (Current) | Target Production Implementation |
| :--- | :--- | :--- |
| **Orchestration** | `DemoEngine.ts` pure deterministic state machine + React interval timer | Temporal workflows (`TicketWorkflow`) with durable timers (24h/72h) & human signals |
| **Agent Runtime** | `contractFactory.ts` generating schema-validated mock contracts | Python **Claude Agent SDK** inside ephemeral **Kubernetes Jobs** (`EKS/AKS/GKE`) |
| **Models** | Labelled tiers (`Opus 5.5`, `Sonnet 5.5`, `Haiku 5.5`) with simulated cost estimates | Anthropic API / AWS Bedrock / Google Vertex AI with prompt caching |
| **State & Artifacts** | Versioned `localStorage` + cross-tab `storage` sync | **PostgreSQL** (`ticket_runs`, `transitions`, `contracts` JSONB, `module_locks`, `approvals`) + **S3** (1-year retention) |
| **Ticket System** | `DemoTicketAdapter` implementing `TicketAdapter` | FastAPI Webhook Gateway + Jira/Linear/ADO REST adapters + Atlassian MCP |
| **Git Host** | `DemoGitAdapter` implementing `GitAdapter` | 4 role-scoped **GitHub Apps** (`msp-ai-developer`, `tester`, `reviewer`, `merger`) + GitHub MCP |
| **Live Updates** | `WorkspaceEventBus` local pub/sub | Server-Sent Events (SSE) or WebSocket gateway backed by Temporal/Postgres |
| **Secrets & Auth** | Simulated RBAC role switcher (`Admin`..`Viewer`); zero real credentials | OIDC/SSO + backend JWT verification + **HashiCorp Vault** dynamic per-run injection |
| **Observability** | In-app Audit Log + Analytics dashboard | OpenTelemetry → Grafana (Prometheus/Loki/Tempo) + self-hosted **Langfuse** |
