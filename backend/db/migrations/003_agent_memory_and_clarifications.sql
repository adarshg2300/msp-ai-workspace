-- =============================================================================
-- Migration 003: Incremental Project Memory, Repo Blueprint Index,
--                Human Clarification History & Token/Accuracy Telemetry
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Project Repo Indexes (Git-SHA Cached Architecture Blueprint + File Summaries)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS project_repo_indexes (
  id                     TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tenant_id              TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id             TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  repository_name        TEXT NOT NULL,
  branch                 TEXT NOT NULL DEFAULT 'develop',
  last_indexed_sha       TEXT NOT NULL DEFAULT '',
  framework_summary      TEXT NOT NULL DEFAULT '',
  architecture_blueprint TEXT NOT NULL DEFAULT '',
  file_summaries         JSONB NOT NULL DEFAULT '{}'::jsonb,
  total_files            INTEGER NOT NULL DEFAULT 0 CHECK (total_files >= 0),
  indexed_files          INTEGER NOT NULL DEFAULT 0 CHECK (indexed_files >= 0),
  delta_updates_count    INTEGER NOT NULL DEFAULT 0 CHECK (delta_updates_count >= 0),
  tokens_saved_estimate  INTEGER NOT NULL DEFAULT 0 CHECK (tokens_saved_estimate >= 0),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, project_id, repository_name)
);

CREATE INDEX IF NOT EXISTS idx_repo_indexes_project
  ON project_repo_indexes(tenant_id, project_id);

-- -----------------------------------------------------------------------------
-- 2. Project Knowledge Cards (Self-Growing, Deduplicated Project Brain)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS project_knowledge_cards (
  id                 TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tenant_id          TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id         TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  card_type          TEXT NOT NULL CHECK (card_type IN (
    'human_rule',
    'bug_pattern',
    'review_lesson',
    'test_lesson',
    'architecture_fact',
    'doc_reference',
    'anti_pattern'
  )),
  module_tag         TEXT NOT NULL DEFAULT 'general',
  topic_key          TEXT NOT NULL DEFAULT 'general',
  title              TEXT NOT NULL,
  content            TEXT NOT NULL,
  related_files      TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  source_ticket_key  TEXT,
  source_type        TEXT NOT NULL DEFAULT 'manual' CHECK (source_type IN (
    'human_clarification',
    'a1_spec',
    'a3_test',
    'a4_review',
    'a5_merge',
    'approval_rejection',
    'uploaded_doc',
    'manual'
  )),
  content_hash       TEXT NOT NULL,
  confidence         NUMERIC(4, 3) NOT NULL DEFAULT 0.800 CHECK (confidence >= 0 AND confidence <= 1),
  hit_count          INTEGER NOT NULL DEFAULT 1 CHECK (hit_count >= 1),
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'archived')),
  superseded_by      TEXT,
  created_by         TEXT NOT NULL DEFAULT 'system',
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_knowledge_cards_project_status
  ON project_knowledge_cards(tenant_id, project_id, status);
CREATE INDEX IF NOT EXISTS idx_knowledge_cards_module
  ON project_knowledge_cards(tenant_id, project_id, module_tag);
CREATE INDEX IF NOT EXISTS idx_knowledge_cards_hash
  ON project_knowledge_cards(tenant_id, project_id, content_hash);

-- -----------------------------------------------------------------------------
-- 3. Ticket Clarifications (Human-in-the-Loop Q&A + Extracted PDF/Doc/URL Refs)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ticket_clarifications (
  id                     TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tenant_id              TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ticket_id              TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  project_id             TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  spec_version           INTEGER NOT NULL DEFAULT 1 CHECK (spec_version >= 1),
  questions              JSONB NOT NULL DEFAULT '[]'::jsonb,
  answers                JSONB NOT NULL DEFAULT '{}'::jsonb,
  attachments            JSONB NOT NULL DEFAULT '[]'::jsonb,
  reference_links        TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  additional_notes       TEXT NOT NULL DEFAULT '',
  saved_as_project_rules BOOLEAN NOT NULL DEFAULT FALSE,
  answered_by            TEXT NOT NULL DEFAULT 'Human',
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ticket_clarifications_ticket
  ON ticket_clarifications(tenant_id, ticket_id, created_at DESC);

INSERT INTO schema_migrations (version)
VALUES ('003_agent_memory_and_clarifications')
ON CONFLICT (version) DO NOTHING;

COMMIT;
