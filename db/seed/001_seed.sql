-- =============================================================================
-- MSP AI WORKSPACE — Idempotent Seed Data (Safe to re-run)
-- Creates a default tenant, admin user, starter project, repository, and ticket.
-- =============================================================================

BEGIN;

INSERT INTO tenants (
  id, slug, name, k8s_namespace, vault_path, db_schema, s3_prefix, region,
  monthly_budget_usd, per_ticket_limit_usd, per_stage_limit_usd
)
VALUES (
  'tenant-msp-default',
  'msp-default',
  'MSP Core Workspace',
  'msp-ai-workspace',
  'k8s-secret://msp-ai-workspace/msp-secrets',
  'public',
  'local://artifacts/msp-default',
  'ap-south-1',
  20.00,
  1.00,
  0.35
)
ON CONFLICT (id) DO NOTHING;

-- Default admin user (password should be changed via ENV/CLI in production)
-- Hash is SHA-256 placeholder for local dev bootstrap only
INSERT INTO users (id, email, name, password_hash, default_role, active)
VALUES (
  'user-admin-1',
  'admin@msp.local',
  'Workspace Admin',
  'bootstrap-change-me',
  'Admin',
  TRUE
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO tenant_memberships (tenant_id, user_id, role)
VALUES ('tenant-msp-default', 'user-admin-1', 'Admin')
ON CONFLICT (tenant_id, user_id) DO NOTHING;

INSERT INTO projects (
  id, tenant_id, project_key, name, description, tech_stack,
  ticket_system, ticket_system_state, environment
)
VALUES (
  'proj-msp-core',
  'tenant-msp-default',
  'MSP',
  'MSP Core Delivery Platform',
  'Primary repository onboarded to the 5-agent autonomous delivery pipeline.',
  ARRAY['TypeScript', 'Next.js', 'PostgreSQL', 'Docker', 'Kubernetes'],
  'Jira',
  'Not connected',
  'prod'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO repositories (
  id, tenant_id, project_id, name, full_name, default_branch,
  protected_branches, connection_state
)
VALUES (
  'repo-msp-core',
  'tenant-msp-default',
  'proj-msp-core',
  'msp-core-api',
  'your-org/msp-core-api',
  'develop',
  ARRAY['master', 'main', 'release/*'],
  'Not connected'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO tickets (
  id, tenant_id, project_id, repository_id, repository_name, ticket_key,
  title, description, category, priority, risk, reporter, assignee,
  target_branch, state, expected_behaviour, raw_acceptance_criteria,
  relevant_modules, environment
)
VALUES (
  'tkt-msp-1001',
  'tenant-msp-default',
  'proj-msp-core',
  'repo-msp-core',
  'your-org/msp-core-api',
  'MSP-1001',
  'Add rate limiting header to public health check endpoint',
  'Return X-RateLimit-Remaining header on /api/health responses with unit test coverage.',
  'Small feature',
  'Medium',
  'low',
  'Workspace Admin',
  'MSP AI Pipeline',
  'develop',
  'NEW',
  'GET /api/health includes X-RateLimit-Remaining header and returns HTTP 200.',
  '["Given a GET /api/health request, when processed, then response status is 200 and includes X-RateLimit-Remaining."]'::jsonb,
  ARRAY['src/app/api/health'],
  'prod'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO workflow_transitions (
  id, tenant_id, ticket_id, from_state, to_state, reason, actor, idempotency_key
)
VALUES (
  'tr-msp-1001-init',
  'tenant-msp-default',
  'tkt-msp-1001',
  NULL,
  'NEW',
  'Ticket seeded into PostgreSQL backend.',
  'System Bootstrap',
  'seed:MSP-1001:NEW'
)
ON CONFLICT (idempotency_key) DO NOTHING;

COMMIT;
