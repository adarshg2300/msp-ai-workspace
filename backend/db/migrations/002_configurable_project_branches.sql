-- =============================================================================
-- Migration 002: Allow Per-Project Configurable Working Target Branch
-- Still enforces at DB level that autonomous tickets & repo working branches
-- can NEVER target master or main directly.
-- =============================================================================

ALTER TABLE repositories
  DROP CONSTRAINT IF EXISTS repositories_default_branch_check;

ALTER TABLE repositories
  ADD CONSTRAINT repositories_default_branch_check
  CHECK (length(trim(default_branch)) > 0 AND lower(trim(default_branch)) NOT IN ('master', 'main'));

ALTER TABLE tickets
  DROP CONSTRAINT IF EXISTS tickets_target_branch_check;

ALTER TABLE tickets
  ADD CONSTRAINT tickets_target_branch_check
  CHECK (length(trim(target_branch)) > 0 AND lower(trim(target_branch)) NOT IN ('master', 'main'));

INSERT INTO schema_migrations (version)
VALUES ('002_configurable_project_branches')
ON CONFLICT (version) DO NOTHING;
