-- =============================================================================
-- MSP AI WORKSPACE — Idempotent Bootstrap Seed (Safe to re-run)
-- Creates only the required default tenant and admin membership (zero dummy projects/tickets).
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
  10.00,
  0.50,
  0.35
)
ON CONFLICT (id) DO NOTHING;

-- Default admin user (credentials managed via ENV/CLI in production)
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

COMMIT;
