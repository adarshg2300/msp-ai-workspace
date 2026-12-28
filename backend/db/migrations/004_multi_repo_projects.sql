-- =============================================================================
-- Migration 004: Multi-Repository Project Support & Repo-Scoped Knowledge Cards
-- Enables a single project to manage multiple typed repositories (web, mobile,
-- backend, shared, infra, other) with per-repo branch policies, optional token
-- overrides, Jira routing tags, and repo-scoped knowledge cards.
-- =============================================================================

BEGIN;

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

ALTER TABLE repositories
  DROP CONSTRAINT IF EXISTS repositories_role_check;

ALTER TABLE repositories
  ADD CONSTRAINT repositories_role_check
  CHECK (role IN ('web', 'mobile', 'backend', 'shared', 'infra', 'other'));

ALTER TABLE repositories
  DROP CONSTRAINT IF EXISTS repositories_git_provider_check;

ALTER TABLE repositories
  ADD CONSTRAINT repositories_git_provider_check
  CHECK (git_provider IN ('github', 'gitlab'));

CREATE INDEX IF NOT EXISTS idx_repositories_project_active
  ON repositories(tenant_id, project_id, is_active);

-- Optional repo scoping on knowledge cards:
-- NULL repository_id = project-wide rule (applies to all repos)
-- non-NULL repository_id = repo-specific rule (isolated to that repo only)
ALTER TABLE project_knowledge_cards
  ADD COLUMN IF NOT EXISTS repository_id TEXT REFERENCES repositories(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_knowledge_cards_project_repo
  ON project_knowledge_cards(tenant_id, project_id, repository_id);

INSERT INTO schema_migrations (version)
VALUES ('004_multi_repo_projects')
ON CONFLICT (version) DO NOTHING;

COMMIT;
