# MSP AI WORKSPACE — Complete Free-Tier Backend Setup Guide
*(PostgreSQL 16 + Docker + Kubernetes + Cost-Optimized REST API)*

---

## 1. System & Tool Requirements (100% Free)

| Tool | Purpose | Minimum Version | Free? |
| :--- | :--- | :--- | :--- |
| **Node.js + npm** | Backend runtime & migration runner (bundled in `.tools/node`) | Node 20+ | 100% Free |
| **Docker Engine** | Containers for Backend & PostgreSQL | Docker 24+ | 100% Free (Open Source) |
| **PostgreSQL 16** | Primary relational + JSONB database | PG 15 / 16 | 100% Free (Docker or Neon/Supabase) |
| **Kubernetes** | Orchestration, autoscaling, ephemeral agent sandboxes | `kind` / `k3s` / `minikube` | 100% Free locally or on Oracle Always-Free VM |
| **kubectl** | Kubernetes CLI | v1.28+ | 100% Free |

---

## 2. Where to Sign Up / Log In (Best $0 Free-Tier Stack)

You do **NOT** need AWS EKS ($73/mo control plane + nodes), RDS ($25+/mo), or Temporal Cloud ($200+/mo) to run a real production-grade backend. Use this exact **₹0 / $0 Optimized Stack**:

| Component | Recommended Free Platform | Login URL | What You Get FREE |
| :--- | :--- | :--- | :--- |
| **Source Code + Container Registry** | **GitHub + GHCR** | https://github.com | Unlimited repos, 2,000 CI minutes/mo, Free `ghcr.io` Docker image hosting |
| **Cloud PostgreSQL (Option A)** | **Neon** *(Recommended)* | https://console.neon.tech | Free PostgreSQL 16 (0.5 GB storage, auto-suspend when idle = $0!) |
| **Cloud PostgreSQL (Option B)** | **Supabase** | https://supabase.com | Free 500 MB Postgres + built-in SQL editor & Auth |
| **Self-Hosted Postgres (Option C)** | **Docker / K8s `postgres:16-alpine`** | Local / Own VM | Unlimited storage, 0 network latency, ~64 MB RAM |
| **Free Forever Cloud K8s Server** | **Oracle Cloud Always Free** | https://cloud.oracle.com | **4 ARM OCPUs + 24 GB RAM + 200 GB disk FOREVER FREE** — install `k3s` in 1 command! |
| **Zero-Config App Hosting (No K8s)** | **Render** or **Koyeb** | https://render.com | Free container hosting for small backends |
| **Free HTTPS / Tunnel (No LoadBalancer Bill)** | **Cloudflare Tunnel (`cloudflared`)** | https://dash.cloudflare.com | Free HTTPS + DDoS protection without paying $18/mo for a Cloud LoadBalancer! |
| **AI Models — Free Prototyping** | **Google AI Studio (Gemini)** | https://aistudio.google.com/apikey | Free API tier (`gemini-2.5-flash`) — set `AI_PROVIDER=gemini` |
| **AI Models — Ultra-Fast Free** | **Groq Cloud** | https://console.groq.com | Free tier Llama 3.3 70B — set `AI_PROVIDER=groq` |
| **AI Models — Paid Production** | **Anthropic Console** | https://console.anthropic.com | Pay-as-you-go Claude API (prepaid $5–$10 cap, NO auto-recharge) |
| **Ticket System** | **Jira Cloud Free** | https://www.atlassian.com/software/jira/free | Free up to 10 users + Webhooks |

> **Golden Billing Rule:** Never attach an uncapped credit card without a hard spending cap!
> - On **Anthropic**: Disable auto-reload and set a hard monthly spend limit ($5–$10).
> - In this backend: `BUDGET_HARD_STOP=true` + `MONTHLY_BUDGET_USD=10` blocks calls automatically before overspending.
> - On **Cloud K8s**: Avoid EKS/GKE/AKS ($73/mo control plane + $18/mo LoadBalancer). Use **`k3s` on Oracle Always-Free ARM VM + Cloudflare Tunnel = $0/month**.

---

## 3. PostgreSQL Database Schema Architecture

Defined in [`db/migrations/001_initial_schema.sql`](../db/migrations/001_initial_schema.sql) (12 production tables + auto `updated_at` triggers):

```mermaid
erDiagram
    tenants ||--o{ tenant_memberships : has
    users ||--o{ tenant_memberships : belongs_to
    tenants ||--o{ projects : owns
    projects ||--o{ repositories : contains
    projects ||--o{ tickets : tracks
    repositories ||--o{ module_locks : locks
    tickets ||--o{ module_locks : acquires
    tickets ||--o{ workflow_transitions : logs
    tickets ||--o{ agent_contracts : produces
    tickets ||--o{ agent_runs : executes
    tickets ||--o{ approvals : requires
    tenants ||--o{ activity_events : audits
    tenants ||--o{ integrations : connects
```

### Key Tables Explained

1. **`tenants`** — Multi-tenant isolation (`k8s_namespace`, `monthly_budget_usd`, `current_month_spend_usd`, `budget_hard_stop`, `global_kill_switch`).
2. **`users` & `tenant_memberships`** — RBAC roles (`Admin`, `Tech Lead`, `Developer`, `QA`, `Viewer`) scoped per tenant.
3. **`projects` & `repositories`** — Stores repo metadata with **DB-level `CHECK (default_branch = 'develop')`**.
4. **`tickets`** — Core state machine entity with DB-level constraints:
   - `CHECK (target_branch = 'develop')` (AI can **never** target `master`/`main`!)
   - `CHECK (branch IS NULL OR branch ~ '^ai/.+')`
   - `CHECK (state IN (...))` (all 18 valid workflow states)
   - `loop_count` & `max_loops` (3-loop cap)
5. **`module_locks`** — Unique constraint on `(repository_id, module_path)` prevents two parallel A2 agents from causing merge conflicts.
6. **`workflow_transitions`** — Immutable audit ledger of every state change with `idempotency_key UNIQUE`.
7. **`agent_contracts`** — Versioned Zod-validated **JSONB** payloads (`RequirementSpec`, `ImplementationReport`, `TestReport`, `ReviewReport`, `MergeResult`) with a **GIN index** for fast JSON queries.
8. **`agent_runs`** — Per-run telemetry (`input_tokens`, `output_tokens`, `cached_tokens`, `estimated_cost_usd`, `duration_ms`).
9. **`approvals`** — RBAC-enforced human gates (`allowed_roles TEXT[]`, decision audit trail).
10. **`activity_events`** — Separated human-readable `summary` + `technical_log`.
11. **`webhook_deliveries`** — Durable deduplication table (`delivery_key PRIMARY KEY`) replacing volatile in-memory caches.
12. **`integrations`** — Non-secret connector metadata (actual tokens live only in ENV / K8s Secrets).

---

## 4. Step-by-Step Setup & Commands

### Step 1: Configure Environment
```bash
cp .env.example .env
# Optional: generate a strong API key
openssl rand -hex 24
```

### Step 2: Run Full Stack Locally with Docker + PostgreSQL 16 (1 Command!)
```bash
npm run docker:up
# With visual DB browser (Adminer on http://localhost:8080):
bash scripts/docker-up.sh --with-gui
# Stop cleanly (preserves PostgreSQL volume):
npm run docker:down
```
- PostgreSQL 16 Alpine starts on `localhost:5432`, automatically creates all 15 tables and seeds `MSP-1001`.
- Backend starts on `http://localhost:3001` (or `APP_PORT` in `.env`).
- Adminer DB GUI starts on `http://localhost:8080` (`System: PostgreSQL`, `Server: msp-postgres`, `Username: msp_admin`, `Password: msp_local_dev_pass`, `Database: msp_workspace`).

### Step 3: Or Connect to Free Cloud PostgreSQL (Neon / Supabase)
1. Create a free database at https://console.neon.tech and copy the **Pooled Connection String**.
2. Put it into `.env`:
   ```env
   DATABASE_URL="postgresql://user:pass@ep-xxxx.aws.neon.tech/neondb?sslmode=require"
   ```
3. Run schema migration + seed:
   ```bash
   npm run db:seed
   ```
4. Start backend:
   ```bash
   ./dev.sh
   ```

### Step 4: Deploy to Free Kubernetes (`kind` locally or `k3s` on Oracle Free VM)
```bash
# Install kubectl + kind locally into .tools/bin (no sudo required):
npm run k8s:install-tools

# Deploy entire K8s stack (auto-creates kind cluster, loads images, deploys & migrates PG):
npm run k8s:deploy

# Access Kubernetes backend locally:
.tools/bin/kubectl -n msp-ai-workspace port-forward svc/msp-backend 3002:80
```

### Step 5: Test Live Backend APIs
```bash
# 1. Check live PostgreSQL health & latency
curl -s http://localhost:3000/api/health | jq

# 2. List tickets from PostgreSQL
curl -s http://localhost:3000/api/tickets | jq

# 3. Create a new ticket (enforces develop-only & API key)
curl -s -X POST http://localhost:3000/api/tickets \
  -H "Content-Type: application/json" \
  -H "x-api-key: msp-local-dev-api-key" \
  -H "x-user-role: Admin" \
  -d '{
    "ticketKey": "MSP-2001",
    "title": "Optimize invoice query index",
    "description": "Add composite index on tenant_id and created_at",
    "risk": "low",
    "targetBranch": "develop"
  }' | jq

# 4. Advance ticket through deterministic state machine
curl -s -X POST http://localhost:3000/api/tickets/MSP-2001/transition \
  -H "Content-Type: application/json" \
  -H "x-api-key: msp-local-dev-api-key" \
  -d '{"toState":"ANALYZING","reason":"A1 started analysis","agentId":"A1"}' | jq

# 5. Check real-time budget & cost guardrails
curl -s http://localhost:3000/api/budget | jq
```

---

## 5. Cost Optimization Playbook (Keep Billing Near $0)

1. **Tiny Docker Image (~140 MB):** `next.config.mjs` uses `output: 'standalone'` + multi-stage `node:20-alpine` build.
2. **Memory-Tuned PostgreSQL:** `shared_buffers=64MB`, `max_connections=50`, `PG_POOL_MAX=10` — runs comfortably in **256 MB RAM**.
3. **Zero Idle Agent Cost:** Kubernetes `k8s/05-agent-job-template.yaml` runs agents as **ephemeral Jobs** with `activeDeadlineSeconds: 600` and `ttlSecondsAfterFinished: 300` — pods vanish automatically after work finishes.
4. **HPA Scales Down to 1:** `minReplicas: 1`, `maxReplicas: 3`, plus `ResourceQuota` prevents accidental pod explosions.
5. **Free-First AI Routing (`src/server/ai/provider.ts`):**
   - Dev/Testing: `AI_PROVIDER=none` ($0.00) or `gemini` / `groq` ($0.00 free tiers).
   - Production Anthropic: Prompt Caching (`cache_control: ephemeral`) cuts repeated repo/CLAUDE.md token costs by **up to 90%**, and smart routing uses Haiku for summaries instead of Opus.
6. **Hard Budget Stop:** `BUDGET_HARD_STOP=true` + `MONTHLY_BUDGET_USD=10` ensures runaway loops can never burn your wallet.
