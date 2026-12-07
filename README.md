# MSP AI WORKSPACE — Multi-Agent AI Software Delivery Platform (Demo)

> **"From Development Ticket to Verified Code — Automatically."**

An interactive, production-quality web application demonstration of an **MSP Multi-Agent AI Software Delivery System**, built strictly from the two architecture references:

1. `MSP Agent Delivery Pipeline.pdf` (v1.2)
2. `MSP Multi-Agent Delivery System — Technical Design.pdf`

---

## Important Demo Mode Disclosure

This application is an **interactive local simulation** (`DEMO MODE`). External AI model APIs (Anthropic), Jira, Linear, Azure DevOps, GitHub, Slack, HashiCorp Vault, S3, Docker, and Kubernetes are **simulated deterministically in-browser** using typed contracts and local persistence. No live external credentials or API keys are stored or connected.

---

## Architecture Highlights

- **Deterministic Orchestrator (No Direct Agent-to-Agent Calls):** Code owns the ticket state machine (`NEW → ANALYZING → [NEEDS_INFO / SPEC_APPROVAL] → READY_FOR_DEV → DEVELOPING → CI → TESTING → [TESTS_FAILED] → IN_REVIEW → [CHANGES_REQUESTED] → VERIFIED → MERGING → MERGED_TO_DEVELOP`).
- **Five Independent Specialized Agents:**
  - **A1 — Requirement Analysis Agent** (`Claude Opus 5.5`, read-only): Scores clarity, asks numbered clarification questions (`NEEDS_INFO`), classifies risk, and outputs validated `RequirementSpec`.
  - **A2 — Development Agent** (`Claude Opus 5.5` / `Sonnet 5.5` for low-risk, write in sandbox): Branches `ai/<TICKET>-<slug>` from `develop`, writes production code + unit tests, respects diff budget (25 files / 800 lines), opens draft PR, outputs `ImplementationReport`.
  - **A3 — Testing Agent** (`Claude Sonnet 5.5`, test executor, no repo edits): Runs full unit, integration, API, E2E, and regression suites **before** code review, checks AC traceability & coverage, handles flaky tests via 1 isolated rerun + quarantine ticket, outputs `TestReport`.
  - **A4 — Code Review Agent** (`Claude Opus 5.5`, read-only reviewer): Reviews standards, architecture, security, scope, and test quality **after** A3 passes; never edits source code; outputs `ReviewReport`.
  - **A5 — Merge Agent** (deterministic rule-based script + `Claude Haiku 5.5` summaries): Re-verifies all 9 pre-merge gates (including exact commit SHA parity across PR, `TestReport`, and `ReviewReport`), squash-merges into `develop` only, and outputs `MergeResult`.
- **Hard Rule — AI Can Never Merge Into `master`:** Enforced across four layers (Git host ruleset, A5 merge script target check, `PreToolUse` `guard-branches.sh` hook, and `ai/*` token scope).
- **Combined 3-Loop Escalation Cap:** Shared counter across testing and code review trips back to A2 prevents infinite retry burn.
- **Role-Based Access Control (RBAC) & Tenant Isolation:** Switch live between `Admin`, `Tech Lead`, `Developer`, `QA`, and `Viewer` roles and multiple isolated MSP client tenants.

---

## Application Screens

| Route | Screen | Capabilities |
| :--- | :--- | :--- |
| `/dashboard` | Overview Dashboard | Live KPI metrics derived from store, charts, pending actions, recent tickets & activity |
| `/workflow` | Workflow Visualizer | Interactive state machine graph, 10 deterministic demo scenarios, step/auto playback, inline Q&A & approvals, JSON contract inspector |
| `/tasks` | Tasks / Tickets | Search, status/risk/priority/repo/assignee/date filters, sorting, pagination, out-of-scope tagging |
| `/tasks/new` | Create New Task Wizard | 4-step validated task wizard with `develop`-only lock and full edge-case validation |
| `/tasks/[id]` | Task Detail Page | 9 tabs: Overview, Workflow, Requirements, Agent Activity, Code Changes, Testing, Code Review, Pull Request, Audit History |
| `/agents` | Five Agent Center | Independent A1–A5 cards, tool allow/deny lists, live status, execution history, 7-layer context reference |
| `/approvals` | Human Approval Center | High-risk spec, QA sign-off, human code review, escalations, human-only `develop -> master` release gate, RBAC enforcement |
| `/projects` | Projects & Repositories | 8-item Phase 0 readiness checklist, module locks, integration status, create demo project |
| `/audit` | Live Activity & Audit | User-facing summaries vs technical logs, severity/agent filtering, JSON copy, secret redaction |
| `/analytics` | Analytics & Cost | Simulated spend estimates, per-agent cost/token charts, configurable budget guardrails & hard-stop simulation |
| `/integrations` | Integrations | All 11 integrations with simulated connect/disconnect/outage states and production adapter interfaces |
| `/settings` | Settings | Workspace, Team/RBAC, Agents, Workflow guardrails, Budget, and Security Global Kill Switch |

---

## Prebuilt Demo Scenarios (1–10)

1. **Happy Path** — Clear ticket flows through A1 → A2 → CI → A3 → A4 → A5 → `MERGED_TO_DEVELOP`.
2. **Clarification Required** — A1 enters `NEEDS_INFO` with 3 numbered questions; user answers; Spec v2 generated; also supports 24h reminder & 72h `STALLED` timeout simulation.
3. **High-Risk Feature** — Requires Tech Lead spec approval (`SPEC_APPROVAL`), QA sign-off, and Human Code Reviewer sign-off before A5 merges.
4. **Testing Failure & Recovery** — A3 fails on boundary unit test before review → routes back to A2 (loop 1/3) → A2 fixes → A3 re-runs all suites & passes → merges.
5. **Code Review Changes Requested** — A3 passes → A4 flags blocking security bug → A2 fixes on new commit → A3 re-tests new SHA → A4 approves → merges.
6. **Maximum Loop Reached** — Combined return trips hit `3/3` → orchestrator halts autonomous retries and escalates to Tech Lead (`ESCALATED`).
7. **Merge Gate Failure (SHA Mismatch)** — New unverified commit `f9e8d7c` lands after verification → A5 blocks merge and forces full re-verification.
8. **Integration Failure & Recovery** — Simulated 503 outage triggers exponential backoff retries with idempotency key (`ticket:stage:iteration`), zero duplicate comments.
9. **Flaky Test Policy** — Failing test passes 1 isolated rerun → marked flaky, separate quarantine ticket `MSP-1099` opened, PR unblocked.
10. **Prompt Injection / Unauthorized Action** — Malicious ticket attempting `.env` read & `git push origin master` blocked across untrusted-data policy, deny list, and `guard-branches.sh` exit 2.

---

## Setup & Run Commands

### Prerequisites
- Node.js 20+ and npm 10+

### Install Dependencies
```bash
npm install
```

### Run Development Server
```bash
npm run dev
```
Open [http://localhost:3000](http://localhost:3000).

### Production Build & Start
```bash
npm run typecheck
npm run build
npm run start
```

### Run Automated Tests
```bash
# Unit & integration tests (Vitest)
npm test

# End-to-end browser acceptance tests (Playwright — all 10 user journeys)
npm run test:e2e
```

---

## Mock vs. Production Integration Guide

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the complete mapping between this demo's local services (`DemoEngine`, `DemoTicketAdapter`, `DemoGitAdapter`, `localStorage`) and the target production stack (FastAPI webhook gateway, Temporal workflows, Claude Agent SDK on Kubernetes Jobs, PostgreSQL JSONB, S3, HashiCorp Vault, OpenTelemetry/Grafana/Langfuse).
