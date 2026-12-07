-- =============================================================================
-- MSP AI WORKSPACE — Production PostgreSQL Schema (Migration 001)
-- Compatible with PostgreSQL 15 / 16 (Local Docker, Neon, Supabase, RDS, K8s)
-- Design goals:
--   1. Multi-tenant isolation (tenant_id indexed on every entity)
--   2. Database-level guardrails (target_branch = 'develop', loop cap, valid states)
--   3. Validated JSONB contracts for A1-A5 (RequirementSpec..MergeResult)
--   4. Durable webhook deduplication & idempotent state transitions
--   5. Cost & token accounting (including prompt cache hits) for budget hard-stops
-- =============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -----------------------------------------------------------------------------
-- 0. Migration Tracking
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schema_migrations (
  version       TEXT PRIMARY KEY,
  applied_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------------------------------------
-- 1. Tenants (MSP Client Organizations)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tenants (
  id                       TEXT PRIMARY KEY,
  slug                     TEXT NOT NULL UNIQUE,
  name                     TEXT NOT NULL,
  k8s_namespace            TEXT NOT NULL,
  vault_path               TEXT NOT NULL DEFAULT 'env://local',
  db_schema                TEXT NOT NULL DEFAULT 'public',
  s3_prefix                TEXT NOT NULL DEFAULT 'local://artifacts',
  region                   TEXT NOT NULL DEFAULT 'ap-south-1',
  monthly_budget_usd       NUMERIC(10, 2) NOT NULL DEFAULT 25.00 CHECK (monthly_budget_usd >= 0),
  per_ticket_limit_usd     NUMERIC(10, 2) NOT NULL DEFAULT 1.50 CHECK (per_ticket_limit_usd >= 0),
  per_stage_limit_usd      NUMERIC(10, 2) NOT NULL DEFAULT 0.50 CHECK (per_stage_limit_usd >= 0),
  current_month_spend_usd  NUMERIC(10, 4) NOT NULL DEFAULT 0.0000 CHECK (current_month_spend_usd >= 0),
  budget_hard_stop         BOOLEAN NOT NULL DEFAULT TRUE,
  global_kill_switch       BOOLEAN NOT NULL DEFAULT FALSE,
  settings                 JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------------------------------------
-- 2. Users & Multi-Tenant RBAC Memberships
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id             TEXT PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE,
  name           TEXT NOT NULL,
  password_hash  TEXT NOT NULL,
  default_role   TEXT NOT NULL CHECK (default_role IN ('Admin', 'Tech Lead', 'Developer', 'QA', 'Viewer')),
  active         BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tenant_memberships (
  tenant_id   TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        TEXT NOT NULL CHECK (role IN ('Admin', 'Tech Lead', 'Developer', 'QA', 'Viewer')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, user_id)
);

-- -----------------------------------------------------------------------------
-- 3. Projects & Repositories
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS projects (
  id                   TEXT PRIMARY KEY,
  tenant_id            TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_key          TEXT NOT NULL,
  name                 TEXT NOT NULL,
  description          TEXT NOT NULL DEFAULT '',
  tech_stack           TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ticket_system        TEXT NOT NULL DEFAULT 'Jira' CHECK (ticket_system IN ('Jira', 'Azure DevOps', 'Linear')),
  ticket_system_state  TEXT NOT NULL DEFAULT 'Not connected',
  readiness            JSONB NOT NULL DEFAULT '{}'::jsonb,
  workflow_settings    JSONB NOT NULL DEFAULT '{
    "autoMergeToDevelop": true,
    "maxParallelTickets": 2,
    "diffBudgetFiles": 25,
    "diffBudgetLines": 800,
    "coverageThreshold": 0.8,
    "shadowMode": false
  }'::jsonb,
  context_docs         JSONB NOT NULL DEFAULT '{}'::jsonb,
  environment          TEXT NOT NULL DEFAULT 'prod' CHECK (environment IN ('demo', 'prod')),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, project_key)
);

CREATE INDEX IF NOT EXISTS idx_projects_tenant ON projects(tenant_id);

CREATE TABLE IF NOT EXISTS repositories (
  id                  TEXT PRIMARY KEY,
  tenant_id           TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name                TEXT NOT NULL,
  full_name           TEXT NOT NULL,
  default_branch      TEXT NOT NULL DEFAULT 'develop' CHECK (default_branch = 'develop'),
  protected_branches  TEXT[] NOT NULL DEFAULT ARRAY['master', 'main', 'release/*']::TEXT[],
  connection_state    TEXT NOT NULL DEFAULT 'Not connected',
  last_synced_at      TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, full_name)
);

CREATE INDEX IF NOT EXISTS idx_repositories_project ON repositories(project_id);

-- -----------------------------------------------------------------------------
-- 4. Tickets (Core State Machine Entity)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tickets (
  id                       TEXT PRIMARY KEY,
  tenant_id                TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id               TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  repository_id            TEXT REFERENCES repositories(id) ON DELETE SET NULL,
  repository_name          TEXT NOT NULL DEFAULT '',
  ticket_key               TEXT NOT NULL,
  title                    TEXT NOT NULL,
  description              TEXT NOT NULL DEFAULT '',
  category                 TEXT NOT NULL DEFAULT 'Bug fix',
  priority                 TEXT NOT NULL DEFAULT 'Medium' CHECK (priority IN ('Low', 'Medium', 'High', 'Critical')),
  risk                     TEXT NOT NULL DEFAULT 'low' CHECK (risk IN ('low', 'medium', 'high')),
  reporter                 TEXT NOT NULL DEFAULT 'system',
  assignee                 TEXT NOT NULL DEFAULT 'MSP AI Pipeline',
  ai_eligible              BOOLEAN NOT NULL DEFAULT TRUE,
  out_of_autonomous_scope  BOOLEAN NOT NULL DEFAULT FALSE,
  -- Hard DB-level guardrail: Autonomous target branch MUST ALWAYS be 'develop'
  target_branch            TEXT NOT NULL DEFAULT 'develop' CHECK (target_branch = 'develop'),
  state                    TEXT NOT NULL DEFAULT 'NEW' CHECK (state IN (
    'NEW', 'ANALYZING', 'NEEDS_INFO', 'SPEC_APPROVAL', 'READY_FOR_DEV',
    'DEVELOPING', 'CI', 'TESTING', 'TESTS_FAILED', 'IN_REVIEW',
    'CHANGES_REQUESTED', 'VERIFIED', 'MERGING', 'MERGED_TO_DEVELOP',
    'ESCALATED', 'STALLED', 'STOPPED', 'REJECTED'
  )),
  current_agent            TEXT CHECK (current_agent IS NULL OR current_agent IN ('A1', 'A2', 'A3', 'A4', 'A5')),
  branch                   TEXT CHECK (branch IS NULL OR branch ~ '^ai/.+'),
  head_sha                 TEXT,
  pull_request_number      INTEGER,
  pull_request_status      TEXT CHECK (pull_request_status IS NULL OR pull_request_status IN ('Draft', 'Open', 'Merged', 'Closed')),
  loop_count               INTEGER NOT NULL DEFAULT 0 CHECK (loop_count >= 0),
  max_loops                INTEGER NOT NULL DEFAULT 3 CHECK (max_loops >= 1 AND max_loops <= 5),
  ci_status                TEXT CHECK (ci_status IS NULL OR ci_status IN ('Pending', 'Running', 'Passed', 'Failed')),
  expected_behaviour       TEXT NOT NULL DEFAULT '',
  raw_acceptance_criteria  JSONB NOT NULL DEFAULT '[]'::jsonb,
  relevant_modules         TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  technical_notes          TEXT,
  reference_links          TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  escalation_summary       TEXT,
  estimated_cost_usd       NUMERIC(10, 4) NOT NULL DEFAULT 0.0000,
  environment              TEXT NOT NULL DEFAULT 'prod' CHECK (environment IN ('demo', 'prod')),
  started_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at             TIMESTAMPTZ,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, ticket_key)
);

CREATE INDEX IF NOT EXISTS idx_tickets_tenant_state ON tickets(tenant_id, state);
CREATE INDEX IF NOT EXISTS idx_tickets_project ON tickets(project_id);
CREATE INDEX IF NOT EXISTS idx_tickets_updated_at ON tickets(updated_at DESC);

-- -----------------------------------------------------------------------------
-- 5. Module Locks (Prevent Parallel Agent Conflicts on Same Code Module)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS module_locks (
  id             TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tenant_id      TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  repository_id  TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  module_path    TEXT NOT NULL,
  ticket_id      TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  ticket_key     TEXT NOT NULL,
  locked_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at     TIMESTAMPTZ NOT NULL,
  UNIQUE (repository_id, module_path)
);

CREATE INDEX IF NOT EXISTS idx_module_locks_expires ON module_locks(expires_at);

-- -----------------------------------------------------------------------------
-- 6. Workflow Transitions (Immutable State Machine Ledger)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS workflow_transitions (
  id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tenant_id        TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ticket_id        TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  from_state       TEXT,
  to_state         TEXT NOT NULL,
  reason           TEXT NOT NULL,
  actor            TEXT NOT NULL,
  idempotency_key  TEXT UNIQUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_transitions_ticket ON workflow_transitions(ticket_id, created_at ASC);

-- -----------------------------------------------------------------------------
-- 7. Agent Contracts (Versioned JSONB Outputs for A1-A5)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS agent_contracts (
  id             TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tenant_id      TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ticket_id      TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  agent_id       TEXT NOT NULL CHECK (agent_id IN ('A1', 'A2', 'A3', 'A4', 'A5')),
  contract_kind  TEXT NOT NULL CHECK (contract_kind IN (
    'RequirementSpec', 'ImplementationReport', 'TestReport', 'ReviewReport', 'MergeResult'
  )),
  version        INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  head_sha       TEXT,
  payload        JSONB NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (ticket_id, contract_kind, version)
);

CREATE INDEX IF NOT EXISTS idx_contracts_ticket_kind ON agent_contracts(ticket_id, contract_kind);
CREATE INDEX IF NOT EXISTS idx_contracts_payload_gin ON agent_contracts USING GIN (payload jsonb_path_ops);

-- -----------------------------------------------------------------------------
-- 8. Agent Runs (Execution Telemetry, Token & Cost Accounting)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS agent_runs (
  id                  TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tenant_id           TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ticket_id           TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  ticket_key          TEXT NOT NULL,
  agent_id            TEXT NOT NULL CHECK (agent_id IN ('A1', 'A2', 'A3', 'A4', 'A5')),
  stage               TEXT NOT NULL,
  status              TEXT NOT NULL CHECK (status IN (
    'Idle', 'Queued', 'Running', 'Waiting', 'Completed', 'Failed', 'Escalated', 'Cancelled'
  )),
  model               TEXT NOT NULL,
  turns_used          INTEGER NOT NULL DEFAULT 0,
  max_turns           INTEGER NOT NULL DEFAULT 12,
  input_tokens        INTEGER NOT NULL DEFAULT 0,
  output_tokens       INTEGER NOT NULL DEFAULT 0,
  cached_tokens       INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd  NUMERIC(10, 4) NOT NULL DEFAULT 0.0000,
  input_summary       TEXT NOT NULL DEFAULT '',
  output_summary      TEXT,
  error_message       TEXT,
  retry_count         INTEGER NOT NULL DEFAULT 0,
  logs                JSONB NOT NULL DEFAULT '[]'::jsonb,
  started_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at            TIMESTAMPTZ,
  duration_ms         INTEGER
);

CREATE INDEX IF NOT EXISTS idx_agent_runs_ticket ON agent_runs(ticket_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_runs_tenant_date ON agent_runs(tenant_id, started_at DESC);

-- -----------------------------------------------------------------------------
-- 9. Human Approvals (RBAC-Enforced Gates)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS approvals (
  id                 TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tenant_id          TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ticket_id          TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  ticket_key         TEXT NOT NULL,
  ticket_title       TEXT NOT NULL,
  approval_type      TEXT NOT NULL CHECK (approval_type IN (
    'High-risk specification approval',
    'QA sign-off',
    'Human code-review sign-off',
    'Escalation decision',
    'Release approval (develop -> master)'
  )),
  risk               TEXT NOT NULL CHECK (risk IN ('low', 'medium', 'high')),
  requesting_agent   TEXT NOT NULL,
  reason             TEXT NOT NULL,
  artifacts          TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  assigned_approver  TEXT NOT NULL,
  allowed_roles      TEXT[] NOT NULL,
  status             TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Info Requested')),
  decided_by         TEXT,
  decided_at         TIMESTAMPTZ,
  decision_reason    TEXT,
  submitted_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_approvals_tenant_status ON approvals(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_approvals_ticket ON approvals(ticket_id);

-- -----------------------------------------------------------------------------
-- 10. Activity & Audit Events (Immutable Audit Stream)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS activity_events (
  id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tenant_id        TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ticket_id        TEXT REFERENCES tickets(id) ON DELETE SET NULL,
  ticket_key       TEXT,
  agent_id         TEXT,
  level            TEXT NOT NULL CHECK (level IN ('INFO', 'SUCCESS', 'WARNING', 'ERROR', 'BLOCKED')),
  summary          TEXT NOT NULL,
  technical_log    TEXT,
  artifact_ref     TEXT,
  idempotency_key  TEXT UNIQUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_events_tenant_time ON activity_events(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_ticket ON activity_events(ticket_id);

-- -----------------------------------------------------------------------------
-- 11. Durable Webhook Deliveries (Idempotency & Replay Protection)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  delivery_key   TEXT PRIMARY KEY,
  source         TEXT NOT NULL CHECK (source IN ('jira', 'github', 'linear', 'ado', 'slack')),
  event_type     TEXT NOT NULL,
  decision       TEXT NOT NULL,
  payload_hash   TEXT NOT NULL,
  received_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at     TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days')
);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_expires ON webhook_deliveries(expires_at);

-- -----------------------------------------------------------------------------
-- 12. Per-Tenant Integration Metadata (Secrets live in ENV / K8s Secret / Vault)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS integrations (
  id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tenant_id         TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider          TEXT NOT NULL,
  name              TEXT NOT NULL,
  category          TEXT NOT NULL,
  connection_state  TEXT NOT NULL DEFAULT 'Not connected',
  webhook_health    TEXT NOT NULL DEFAULT 'Disconnected',
  config            JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_sync_at      TIMESTAMPTZ,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, provider)
);

-- -----------------------------------------------------------------------------
-- 13. Auto-update `updated_at` Trigger
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_tenants_updated ON tenants;
CREATE TRIGGER trg_tenants_updated BEFORE UPDATE ON tenants FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_users_updated ON users;
CREATE TRIGGER trg_users_updated BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_projects_updated ON projects;
CREATE TRIGGER trg_projects_updated BEFORE UPDATE ON projects FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_tickets_updated ON tickets;
CREATE TRIGGER trg_tickets_updated BEFORE UPDATE ON tickets FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_integrations_updated ON integrations;
CREATE TRIGGER trg_integrations_updated BEFORE UPDATE ON integrations FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO schema_migrations (version)
VALUES ('001_initial_schema')
ON CONFLICT (version) DO NOTHING;

COMMIT;
