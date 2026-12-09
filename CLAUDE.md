# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

MSP AI Workspace: a Next.js 14 (App Router, TypeScript, Tailwind) app that models a multi-agent AI software-delivery pipeline (A1 Requirements → A2 Development → CI → A3 Testing → A4 Code Review → A5 Merge). One codebase holds the frontend, the backend API routes, and the PostgreSQL data layer. It runs in two modes:

- **Demo mode**: everything is simulated in the browser by a deterministic engine and persisted to `localStorage`.
- **Prod mode**: the UI calls `/api/prod/*` routes, which persist to PostgreSQL and can call real GitHub, Jira, and LLM APIs.

## Commands

```bash
npm install
npm run dev              # Next dev server on :3000
npm run typecheck        # tsc --noEmit
npm run lint             # next lint
npm test                 # Vitest: src/tests/unit + src/tests/integration
npm run test:e2e         # Playwright; its webServer runs `npm run start`, so run `npm run build` first
npm run build && npm start

# Single test file / single test
npx vitest run src/tests/unit/gitExecutor.test.ts
npx vitest run -t "Workflow State Machine"
npx playwright test -g "<test title>"

# Database (reads DATABASE_URL from env or .env)
npm run db:migrate       # applies db/migrations/*.sql in order
npm run db:seed          # migrate + db/seed/*.sql

# Infra
npm run docker:up        # Postgres 16 + app via docker-compose (`bash scripts/docker-up.sh --with-gui` adds Adminer on :8080)
npm run docker:down
npm run k8s:deploy       # kind cluster + manifests in k8s/
npm run verify:live      # curl smoke test of the live backend
```

`./dev.sh [dev|start|test]` does the same jobs with a bundled Node in `.tools/node/bin` and Playwright browsers in `.playwright-browsers`. Copy `.env.example` to `.env` for config.

## Architecture

### Layers (`src/`)
- `app/`: the route pages are thin wrappers around `features/<area>/components/*View.tsx`. `app/api/**/route.ts` is the backend.
- `features/`, `components/`: UI. `components/layout/AppShell.tsx` holds the navigation, the mode, tenant and role switchers, and toasts.
- `hooks/useWorkspace.tsx`: the one central React store (context) for the whole UI. It owns `appMode` (`demo` | `prod`), the auto-playback loop, and `localStorage` persistence, and it branches every action on `appMode`. In prod mode it polls `/api/prod/status` and calls `/api/prod/tickets/[id]/step`, `/stop`, `/sync-jira`, and so on. If the DB is reachable and the user hasn't picked a mode, it switches to prod automatically (`NEXT_PUBLIC_DEFAULT_APP_MODE=prod` sets the default). Every entity has an `environment` field (`demo`/`prod`), and views filter on it.
- `domain/`: pure logic that both modes share, with no I/O:
  - `state-machine/workflowMachine.ts`: the canonical states, `ALLOWED_TRANSITIONS`, `canTransition`, `evaluateMergeGates`, `validateBranchTarget`, `checkLoopLimit`, `evaluatePromptInjectionGuard`.
  - `contracts/schemas.ts`: Zod schemas for the 5 agent output contracts (`RequirementSpec`, `ImplementationReport`, `TestReport`, `ReviewReport`, `MergeResult`).
  - `permissions/rbac.ts`: the RBAC matrix (`assertAuthorized(role, permission)`) and `assertTenantAccess`.
  - `models/types.ts`: the shared domain types.
- `services/`: the **demo-only** simulation. `demo-engine/DemoEngine.ts` is the deterministic reducer behind 10 scenarios, `mock-agents/contractFactory.ts` builds fake contracts, `mock-integrations/adapters.ts` holds the Ticket/Git adapter interfaces, and `storage/seed.ts` and `persistence.ts` hold the seed data and versioned `localStorage`.
- `server/`: server-only code that the API routes use:
  - `db/pool.ts`: a global `pg` Pool, `dbQuery`, `withTransaction`. `isDatabaseConfigured()` checks `DATABASE_URL`.
  - `repositories/mspRepository.ts`: all data access. **Each function has two paths**: SQL when `DATABASE_URL` is set, and an in-memory store otherwise (`resetMemoryStoreForTest()` resets it in tests). When you change a repository function, update both paths.
  - `github/gitExecutor.ts`: calls the GitHub REST API with `GITHUB_TOKEN` to list and read repo files, create an `ai/<KEY>-<slug>` branch from `develop`, commit, open a PR, and merge it. The merge only goes ahead if the PR base is `develop`.
  - `ai/provider.ts`: `AI_PROVIDER` = `none` | `gemini` | `groq` | `anthropic`. `selectOptimizedModel(provider, agentId, risk)` and `runCostOptimizedCompletion` enforce the budget (`MONTHLY_BUDGET_USD`, `PER_TICKET_LIMIT_USD`, `BUDGET_HARD_STOP`).
  - `auth/apiAuth.ts`: the request context comes from the `x-tenant-id`, `x-user-role`, and `x-actor-name` headers. `requireApiAuth` checks `MSP_API_KEY` (`x-api-key` or Bearer). `requireApiAuthOrSameOrigin` also lets same-origin browser calls through, and the `/api/prod/*` routes use it.
  - `webhooks/verifySignature.ts`: HMAC checks for `/api/webhooks/{jira,github}`. Deliveries are deduplicated through the `webhook_deliveries` table.
  - `http/response.ts`: the `okJson` / `errorJson(code, message, status)` response helpers that every route uses.

### Prod pipeline driver
`src/app/api/prod/tickets/[id]/step/route.ts` is the real orchestrator. Each POST advances a ticket **one state** with a big `if (ticket.state === ...)` chain. Agents run as LLM calls when a provider is configured. Otherwise, or when the LLM call fails, they fall back to deterministic output. One example: A2 builds a comment edit and writes a `docs/ai-changes/<KEY>.md` note into the target repo. Contracts are Zod-validated and stored through `storeValidatedContract`, and every state change goes through `transitionTicketState`. Agents never call each other: only this route and the demo engine change state.

### API surface
- `/api/tickets`, `/api/projects`, `/api/approvals`, `/api/audit`, `/api/budget`, `/api/agents`, `/api/contracts/validate`, `/api/health`: the generic REST backend, protected by API key.
- `/api/prod/*`: endpoints for the UI in prod mode.
- The OpenAPI spec lives in `src/lib/openapi/spec.ts` (served at `/api/openapi`, UI at `/api-docs`). `docs/openapi.json` is a copy of it. Update the spec when you add or change routes.

### Database
The schema is `db/migrations/001_initial_schema.sql`, with tables tenants, users, tenant_memberships, projects, repositories, tickets, module_locks, workflow_transitions, agent_contracts (JSONB + GIN), agent_runs, approvals, activity_events, webhook_deliveries, and integrations. docker-compose mounts the migration and seed files as Postgres init scripts. Add new migrations as numbered files (`002_*.sql`). `scripts/migrate.mjs` applies them in sorted order.

## Invariants (enforced in code, the DB, and tests: don't weaken them)
- AI only ever targets `develop`. The DB has `CHECK (target_branch = 'develop')`, `CHECK (default_branch = 'develop')`, and `CHECK (branch ~ '^ai/.+')`. `MergeResult.base_branch` is the literal `'develop'`. `gitExecutor` refuses to push or merge to `main`, `master`, or `develop` directly. Only humans release `develop` → `master`.
- Testing comes before review: `DEVELOPING → CI → TESTING → IN_REVIEW`. Any new A2 commit resets verification, and the merge gates require the same commit SHA across the PR, the TestReport, and the ReviewReport.
- One loop counter covers both `TESTS_FAILED` and `CHANGES_REQUESTED`, capped at 3 return trips. Past the cap the ticket goes to `ESCALATED`.
- Every entity carries a `tenantId`. Scope your queries by tenant.
- If you add a workflow state, update `workflowMachine.ts`, the `tickets.state` CHECK in SQL, DemoEngine, and the step route together.

## Tests
- `src/tests/unit/`: state machine and RBAC, the repository and API routes (in-memory store, routes called directly), gitExecutor (with `fetch` mocked), task progress.
- `src/tests/integration/demoEngineScenarios.test.ts`: all 10 demo scenarios end to end through DemoEngine.
- `src/tests/e2e/`: Playwright against a production build on 127.0.0.1:3000.
- Vitest runs in the `node` environment with globals and the `@` → `src` alias.

## Notes
- `/settings` and `/analytics` are gone. `src/middleware.ts` redirects them to `/dashboard` and normalizes casing and trailing slashes on routes. The README still lists them.
- `next.config.mjs` uses `output: 'standalone'`, which the Docker image and the k8s/Render deploys (`render.yaml`) depend on.
