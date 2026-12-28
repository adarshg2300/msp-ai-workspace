import crypto from 'node:crypto';
import type {
  ClarificationQuestion,
  ImplementationReport,
  RequirementSpec,
  ReviewReport,
  TestReport,
} from '@/domain/contracts/schemas';
import { dbQuery, isDatabaseConfigured } from '@/server/db/pool';
import type { ExtractedAttachmentSummary } from '@/server/ai/documentExtractor';
import {
  buildArchitectureBlueprint,
  summarizeIndexedFile,
  type IndexedFileSummary,
  type RepoIndexSnapshot,
} from '@/server/ai/repoIndexer';
import type { RepoFileContent } from '@/server/github/gitExecutor';

export type KnowledgeCardType =
  | 'human_rule'
  | 'bug_pattern'
  | 'review_lesson'
  | 'test_lesson'
  | 'architecture_fact'
  | 'doc_reference'
  | 'anti_pattern';

export type KnowledgeSourceType =
  | 'human_clarification'
  | 'a1_spec'
  | 'a3_test'
  | 'a4_review'
  | 'a5_merge'
  | 'approval_rejection'
  | 'uploaded_doc'
  | 'manual';

export interface ProjectKnowledgeCard {
  id: string;
  tenantId: string;
  projectId: string;
  /** NULL = project-wide rule (applies to all repos); non-NULL = isolated to one repository */
  repositoryId?: string | null;
  cardType: KnowledgeCardType;
  moduleTag: string;
  topicKey: string;
  title: string;
  content: string;
  relatedFiles: string[];
  sourceTicketKey: string | null;
  sourceType: KnowledgeSourceType;
  contentHash: string;
  confidence: number;
  hitCount: number;
  status: 'active' | 'superseded' | 'archived';
  supersededBy: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface TicketClarificationRecord {
  id: string;
  tenantId: string;
  ticketId: string;
  projectId: string;
  specVersion: number;
  questions: ClarificationQuestion[];
  answers: Record<string, string>;
  attachments: ExtractedAttachmentSummary[];
  referenceLinks: string[];
  additionalNotes: string;
  savedAsProjectRules: boolean;
  answeredBy: string;
  createdAt: string;
}

export interface UpsertKnowledgeCardInput {
  tenantId: string;
  projectId: string;
  repositoryId?: string | null;
  cardType: KnowledgeCardType;
  moduleTag?: string;
  topicKey?: string;
  title: string;
  content: string;
  relatedFiles?: string[];
  sourceTicketKey?: string | null;
  sourceType: KnowledgeSourceType;
  confidence?: number;
  createdBy?: string;
}

export interface UpsertKnowledgeCardResult {
  action: 'inserted' | 'deduplicated' | 'superseded';
  card: ProjectKnowledgeCard;
  supersededCardId?: string;
}

export interface ProjectMemoryTelemetry {
  totalCards: number;
  activeCards: number;
  supersededCards: number;
  dedupHitsSaved: number;
  cardsByType: Record<KnowledgeCardType, number>;
  repoIndex: {
    indexed: boolean;
    repositoryName: string;
    branch: string;
    lastIndexedSha: string;
    frameworkSummary: string;
    architectureBlueprint: string;
    totalFiles: number;
    indexedFiles: number;
    deltaUpdatesCount: number;
    tokensSavedEstimate: number;
    updatedAt: string | null;
  };
  learningMetrics: {
    ticketsAnalyzed: number;
    clarificationsTriggered: number;
    clarificationRatePercent: number;
    avgClarityScore: number;
    firstPassAccuracyPercent: number;
    totalInputTokens: number;
    totalCachedTokens: number;
    cacheHitPercent: number;
    estimatedTokensSaved: number;
    totalEstimatedCostUsd: number;
    earlyClarificationRatePercent: number;
    recentClarificationRatePercent: number;
  };
}

interface MemoryStoreState {
  repoIndexes: Map<string, RepoIndexSnapshot & { tenantId: string }>;
  knowledgeCards: Map<string, ProjectKnowledgeCard>;
  clarifications: Map<string, TicketClarificationRecord[]>;
}

declare global {
  // eslint-disable-next-line no-var
  var __mspProjectMemoryStore: MemoryStoreState | undefined;
}

function getMemoryStore(): MemoryStoreState {
  if (!globalThis.__mspProjectMemoryStore) {
    globalThis.__mspProjectMemoryStore = {
      repoIndexes: new Map(),
      knowledgeCards: new Map(),
      clarifications: new Map(),
    };
  }
  return globalThis.__mspProjectMemoryStore;
}

export function resetProjectMemoryForTest(): void {
  globalThis.__mspProjectMemoryStore = {
    repoIndexes: new Map(),
    knowledgeCards: new Map(),
    clarifications: new Map(),
  };
}

function isMissingTableError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === '42P01' || code === '42703';
}

const MEMORY_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'will', 'should',
  'into', 'when', 'where', 'what', 'which', 'about', 'after', 'before', 'must',
  'always', 'never', 'make', 'sure', 'ticket', 'change', 'changes', 'update',
  'file', 'files', 'code', 'project',
]);

function normalizeTextForHash(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function tokenizeForSimilarity(text: string): Set<string> {
  const tokens = normalizeTextForHash(text)
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !MEMORY_STOP_WORDS.has(t));
  return new Set(tokens);
}

export function computeTokenJaccard(a: string, b: string): number {
  const setA = tokenizeForSimilarity(a);
  const setB = tokenizeForSimilarity(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function deriveTopicKey(title: string, moduleTag: string): string {
  const tokens = Array.from(tokenizeForSimilarity(title)).slice(0, 4);
  if (tokens.length === 0) return moduleTag || 'general';
  return tokens.join('-').slice(0, 60);
}

function deriveModuleTag(relatedFiles: string[], explicit?: string): string {
  if (explicit && explicit.trim()) return explicit.trim().toLowerCase().slice(0, 48);
  const first = relatedFiles[0] || '';
  if (!first) return 'general';
  const parts = first.split('/').filter(Boolean);
  if (parts.length >= 3 && ['src', 'backend', 'frontend', 'app', 'server'].includes(parts[0].toLowerCase())) {
    return parts.slice(0, 3).join('/').toLowerCase().slice(0, 48);
  }
  return parts.slice(0, 2).join('/').toLowerCase().slice(0, 48) || 'general';
}

function computeContentHash(moduleTag: string, title: string, content: string): string {
  const norm = `${moduleTag.toLowerCase()}::${normalizeTextForHash(title)}::${normalizeTextForHash(content)}`;
  return crypto.createHash('sha256').update(norm).digest('hex').slice(0, 24);
}

function mapCardRow(row: Record<string, unknown>): ProjectKnowledgeCard {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    projectId: String(row.project_id),
    repositoryId: row.repository_id ? String(row.repository_id) : null,
    cardType: row.card_type as KnowledgeCardType,
    moduleTag: String(row.module_tag || 'general'),
    topicKey: String(row.topic_key || 'general'),
    title: String(row.title || ''),
    content: String(row.content || ''),
    relatedFiles: Array.isArray(row.related_files) ? row.related_files.map(String) : [],
    sourceTicketKey: row.source_ticket_key ? String(row.source_ticket_key) : null,
    sourceType: (row.source_type as KnowledgeSourceType) || 'manual',
    contentHash: String(row.content_hash || ''),
    confidence: Number(row.confidence ?? 0.8),
    hitCount: Number(row.hit_count ?? 1),
    status: (row.status as 'active' | 'superseded' | 'archived') || 'active',
    supersededBy: row.superseded_by ? String(row.superseded_by) : null,
    createdBy: String(row.created_by || 'system'),
    createdAt: row.created_at ? new Date(String(row.created_at)).toISOString() : new Date().toISOString(),
    updatedAt: row.updated_at ? new Date(String(row.updated_at)).toISOString() : new Date().toISOString(),
  };
}

// =============================================================================
// 1. Project Knowledge Cards (Deduplicated Upsert + Hybrid Retrieval)
// =============================================================================

export async function listProjectKnowledgeCards(
  tenantId: string,
  projectId: string,
  options?: {
    status?: 'active' | 'superseded' | 'archived' | 'all';
    cardType?: KnowledgeCardType;
    /** When provided, returns project-wide cards (repositoryId=null) plus cards scoped to this repositoryId */
    repositoryId?: string | null;
  }
): Promise<ProjectKnowledgeCard[]> {
  const statusFilter = options?.status ?? 'active';
  const repoScope = options?.repositoryId ? options.repositoryId.trim() : '';

  if (isDatabaseConfigured()) {
    try {
      const clauses = ['tenant_id = $1', 'project_id = $2'];
      const values: unknown[] = [tenantId, projectId];
      if (statusFilter !== 'all') {
        values.push(statusFilter);
        clauses.push(`status = $${values.length}`);
      }
      if (options?.cardType) {
        values.push(options.cardType);
        clauses.push(`card_type = $${values.length}`);
      }
      if (repoScope) {
        values.push(repoScope);
        clauses.push(`(repository_id IS NULL OR repository_id = $${values.length})`);
      }
      const res = await dbQuery(
        `SELECT * FROM project_knowledge_cards
         WHERE ${clauses.join(' AND ')}
         ORDER BY confidence DESC, hit_count DESC, updated_at DESC
         LIMIT 250`,
        values
      );
      return res.rows.map((r) => mapCardRow(r as Record<string, unknown>));
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
    }
  }

  const store = getMemoryStore();
  return Array.from(store.knowledgeCards.values())
    .filter((c) => {
      if (c.tenantId !== tenantId || c.projectId !== projectId) return false;
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (options?.cardType && c.cardType !== options.cardType) return false;
      if (repoScope && c.repositoryId && c.repositoryId !== repoScope) return false;
      return true;
    })
    .sort((a, b) => b.confidence - a.confidence || b.hitCount - a.hitCount || b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * Inserts a knowledge card with smart deduplication & superseding:
 * - Same hash or >= 0.72 Jaccard similarity -> deduplicate (hit_count++, confidence boost)
 * - Same module + topic_key with updated content -> supersede old card & insert updated rule
 * - Brand new knowledge -> insert fresh card
 */
export async function upsertKnowledgeCard(
  input: UpsertKnowledgeCardInput
): Promise<UpsertKnowledgeCardResult> {
  const cleanTitle = input.title.trim().slice(0, 160);
  const cleanContent = input.content.trim().slice(0, 1200);
  const relatedFiles = Array.from(new Set((input.relatedFiles || []).filter(Boolean))).slice(0, 12);
  const moduleTag = deriveModuleTag(relatedFiles, input.moduleTag);
  const topicKey = (input.topicKey?.trim().toLowerCase() || deriveTopicKey(cleanTitle, moduleTag)).slice(0, 64);
  const normalizedRepoId = input.repositoryId?.trim() || null;
  const contentHash = computeContentHash(
    normalizedRepoId ? `${normalizedRepoId}:${moduleTag}` : moduleTag,
    cleanTitle,
    cleanContent
  );
  const baseConfidence = Math.min(1, Math.max(0.4, input.confidence ?? (input.cardType === 'human_rule' ? 0.92 : 0.78)));
  const nowIso = new Date().toISOString();

  const existingActive = (
    await listProjectKnowledgeCards(input.tenantId, input.projectId, {
      status: 'active',
    })
  ).filter((c) => (c.repositoryId || null) === normalizedRepoId);

  // Check exact hash or high similarity match (deduplicate instead of repeating same rule)
  const incomingCombined = `${cleanTitle} ${cleanContent}`;
  let bestDup: ProjectKnowledgeCard | null = null;
  let bestDupScore = 0;
  let supersedeCandidate: ProjectKnowledgeCard | null = null;

  for (const card of existingActive) {
    if (card.contentHash === contentHash) {
      bestDup = card;
      bestDupScore = 1;
      break;
    }
    const sim = computeTokenJaccard(incomingCombined, `${card.title} ${card.content}`);
    if (sim >= 0.72 && sim > bestDupScore) {
      bestDup = card;
      bestDupScore = sim;
    } else if (
      !supersedeCandidate &&
      card.cardType === input.cardType &&
      card.moduleTag === moduleTag &&
      card.topicKey === topicKey &&
      (topicKey !== 'general' || sim >= 0.25) &&
      sim < 0.72
    ) {
      supersedeCandidate = card;
    }
  }

  // Case 1: Deduplicate -> boost hit_count & confidence, merge related files
  if (bestDup) {
    const mergedFiles = Array.from(new Set([...bestDup.relatedFiles, ...relatedFiles])).slice(0, 15);
    const nextConfidence = Number(Math.min(1, bestDup.confidence + 0.04).toFixed(3));
    const nextHitCount = bestDup.hitCount + 1;

    if (isDatabaseConfigured()) {
      try {
        const res = await dbQuery(
          `UPDATE project_knowledge_cards
           SET hit_count = $1,
               confidence = $2,
               related_files = $3,
               updated_at = NOW()
           WHERE id = $4 AND tenant_id = $5
           RETURNING *`,
          [nextHitCount, nextConfidence, mergedFiles, bestDup.id, input.tenantId]
        );
        if (res.rows[0]) {
          return {
            action: 'deduplicated',
            card: mapCardRow(res.rows[0] as Record<string, unknown>),
          };
        }
      } catch (err) {
        if (!isMissingTableError(err)) throw err;
      }
    }

    const updated: ProjectKnowledgeCard = {
      ...bestDup,
      hitCount: nextHitCount,
      confidence: nextConfidence,
      relatedFiles: mergedFiles,
      updatedAt: nowIso,
    };
    getMemoryStore().knowledgeCards.set(updated.id, updated);
    return { action: 'deduplicated', card: updated };
  }

  // Case 2 / 3: Insert new card (and mark older conflicting card as superseded if matched)
  const newId = `kc-${crypto.randomUUID()}`;
  const newCard: ProjectKnowledgeCard = {
    id: newId,
    tenantId: input.tenantId,
    projectId: input.projectId,
    repositoryId: normalizedRepoId,
    cardType: input.cardType,
    moduleTag,
    topicKey,
    title: cleanTitle,
    content: cleanContent,
    relatedFiles,
    sourceTicketKey: input.sourceTicketKey ?? null,
    sourceType: input.sourceType,
    contentHash,
    confidence: Number(
      Math.min(1, supersedeCandidate ? Math.max(baseConfidence, supersedeCandidate.confidence + 0.03) : baseConfidence).toFixed(3)
    ),
    hitCount: 1,
    status: 'active',
    supersededBy: null,
    createdBy: input.createdBy || 'system',
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  if (isDatabaseConfigured()) {
    try {
      await dbQuery(
        `INSERT INTO project_knowledge_cards (
           id, tenant_id, project_id, repository_id, card_type, module_tag, topic_key, title, content,
           related_files, source_ticket_key, source_type, content_hash, confidence,
           hit_count, status, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,1,'active',$15)`,
        [
          newCard.id,
          newCard.tenantId,
          newCard.projectId,
          newCard.repositoryId ?? null,
          newCard.cardType,
          newCard.moduleTag,
          newCard.topicKey,
          newCard.title,
          newCard.content,
          newCard.relatedFiles,
          newCard.sourceTicketKey,
          newCard.sourceType,
          newCard.contentHash,
          newCard.confidence,
          newCard.createdBy,
        ]
      );
      if (supersedeCandidate) {
        await dbQuery(
          `UPDATE project_knowledge_cards
           SET status = 'superseded', superseded_by = $1, updated_at = NOW()
           WHERE id = $2 AND tenant_id = $3`,
          [newCard.id, supersedeCandidate.id, input.tenantId]
        );
      }
      return {
        action: supersedeCandidate ? 'superseded' : 'inserted',
        card: newCard,
        supersededCardId: supersedeCandidate?.id,
      };
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
    }
  }

  const store = getMemoryStore();
  if (supersedeCandidate) {
    store.knowledgeCards.set(supersedeCandidate.id, {
      ...supersedeCandidate,
      status: 'superseded',
      supersededBy: newCard.id,
      updatedAt: nowIso,
    });
  }
  store.knowledgeCards.set(newCard.id, newCard);

  return {
    action: supersedeCandidate ? 'superseded' : 'inserted',
    card: newCard,
    supersededCardId: supersedeCandidate?.id,
  };
}

export async function archiveKnowledgeCard(
  tenantId: string,
  projectId: string,
  cardId: string
): Promise<boolean> {
  if (isDatabaseConfigured()) {
    try {
      const res = await dbQuery(
        `UPDATE project_knowledge_cards
         SET status = 'archived', updated_at = NOW()
         WHERE id = $1 AND tenant_id = $2 AND project_id = $3
         RETURNING id`,
        [cardId, tenantId, projectId]
      );
      if (res.rows.length > 0) return true;
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
    }
  }

  const store = getMemoryStore();
  const existing = store.knowledgeCards.get(cardId);
  if (!existing || existing.tenantId !== tenantId || existing.projectId !== projectId) {
    return false;
  }
  store.knowledgeCards.set(cardId, {
    ...existing,
    status: 'archived',
    updatedAt: new Date().toISOString(),
  });
  return true;
}

const CARD_TYPE_PRIORITY: Record<KnowledgeCardType, number> = {
  human_rule: 1.55,
  anti_pattern: 1.45,
  doc_reference: 1.35,
  review_lesson: 1.25,
  bug_pattern: 1.2,
  test_lesson: 1.15,
  architecture_fact: 1.05,
};

/**
 * Retrieves ONLY the top-K most relevant learned knowledge cards for the current ticket
 * so A1/A2/A4 stay razor-sharp without bloating the prompt.
 * When repositoryId is passed, isolates repo-specific cards to that repo while keeping
 * project-wide cards (repositoryId=null) available to all repos.
 */
export async function retrieveRelevantKnowledge(params: {
  tenantId: string;
  projectId: string;
  repositoryId?: string | null;
  queryText: string;
  moduleHints?: string[];
  limit?: number;
}): Promise<{ cards: ProjectKnowledgeCard[]; promptBlock: string }> {
  const limit = params.limit ?? 6;
  const activeCards = await listProjectKnowledgeCards(params.tenantId, params.projectId, {
    status: 'active',
    repositoryId: params.repositoryId,
  });
  if (activeCards.length === 0) {
    return { cards: [], promptBlock: '' };
  }

  const queryTokens = tokenizeForSimilarity(params.queryText);
  const normalizedHints = (params.moduleHints || []).map((m) => m.toLowerCase());

  const scored = activeCards.map((card) => {
    const cardTokens = tokenizeForSimilarity(
      `${card.title} ${card.content} ${card.moduleTag} ${card.relatedFiles.join(' ')}`
    );
    let overlap = 0;
    for (const qt of queryTokens) {
      if (cardTokens.has(qt)) overlap += 1;
    }
    const moduleMatch =
      normalizedHints.some(
        (h) =>
          h &&
          (card.moduleTag.includes(h) ||
            card.relatedFiles.some((f) => f.toLowerCase().includes(h)))
      )
        ? 2.0
        : 0;
    const repoSpecificBoost = params.repositoryId && card.repositoryId === params.repositoryId ? 0.5 : 0;
    // Always surface high-confidence permanent human rules / anti-patterns even with light keyword overlap
    const baselineStanding =
      card.cardType === 'human_rule' || card.cardType === 'anti_pattern' ? 1.1 : 0.25;
    const priorityWeight = CARD_TYPE_PRIORITY[card.cardType] ?? 1.0;
    const score =
      (overlap * 2.2 + moduleMatch + baselineStanding + repoSpecificBoost) *
      priorityWeight *
      (0.6 + card.confidence * 0.4) *
      (1 + Math.log1p(card.hitCount) * 0.15);

    return { card, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const selected = scored.slice(0, limit).map((s) => s.card);

  const lines = selected.map((c) => {
    const tag = c.cardType.toUpperCase();
    const filesNote = c.relatedFiles.length > 0 ? ` [files: ${c.relatedFiles.slice(0, 3).join(', ')}]` : '';
    return `- [${tag} | conf=${c.confidence.toFixed(2)} | hits=${c.hitCount}] ${c.title}: ${c.content}${filesNote}`;
  });

  return {
    cards: selected,
    promptBlock: [
      `LEARNED PROJECT MEMORY (${selected.length}/${activeCards.length} most relevant rules & past lessons — strictly follow these to avoid repeating mistakes):`,
      ...lines,
    ].join('\n'),
  };
}

// =============================================================================
// 2. Cached Repo Blueprint (Git-SHA Delta Index)
// =============================================================================

function repoIndexKey(tenantId: string, projectId: string, repoName: string): string {
  return `${tenantId}::${projectId}::${repoName.toLowerCase()}`;
}

export async function listSiblingRepoBlueprints(
  tenantId: string,
  projectId: string,
  excludeRepoName?: string
): Promise<Array<{ repositoryName: string; frameworkSummary: string; architectureBlueprint: string }>> {
  const excluded = (excludeRepoName || '').trim().toLowerCase();
  if (isDatabaseConfigured()) {
    try {
      const res = await dbQuery(
        `SELECT repository_name, framework_summary, architecture_blueprint
         FROM project_repo_indexes
         WHERE tenant_id = $1 AND project_id = $2
         ORDER BY updated_at DESC
         LIMIT 6`,
        [tenantId, projectId]
      );
      return res.rows
        .map((r) => ({
          repositoryName: String(r.repository_name || ''),
          frameworkSummary: String(r.framework_summary || ''),
          architectureBlueprint: String(r.architecture_blueprint || ''),
        }))
        .filter((r) => r.repositoryName && r.repositoryName.toLowerCase() !== excluded && r.architectureBlueprint);
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
    }
  }

  const store = getMemoryStore();
  const out: Array<{ repositoryName: string; frameworkSummary: string; architectureBlueprint: string }> = [];
  for (const val of store.repoIndexes.values()) {
    if (val.tenantId !== tenantId || val.projectId !== projectId) continue;
    if (excluded && val.repositoryName.toLowerCase() === excluded) continue;
    if (!val.architectureBlueprint) continue;
    out.push({
      repositoryName: val.repositoryName,
      frameworkSummary: val.frameworkSummary,
      architectureBlueprint: val.architectureBlueprint,
    });
  }
  return out.slice(0, 4);
}

export async function getProjectRepoIndex(
  tenantId: string,
  projectId: string,
  repositoryName?: string
): Promise<RepoIndexSnapshot | null> {
  if (isDatabaseConfigured()) {
    try {
      const res = repositoryName
        ? await dbQuery(
            `SELECT * FROM project_repo_indexes
             WHERE tenant_id = $1 AND project_id = $2 AND repository_name = $3
             LIMIT 1`,
            [tenantId, projectId, repositoryName]
          )
        : await dbQuery(
            `SELECT * FROM project_repo_indexes
             WHERE tenant_id = $1 AND project_id = $2
             ORDER BY updated_at DESC
             LIMIT 1`,
            [tenantId, projectId]
          );
      const row = res.rows[0] as Record<string, unknown> | undefined;
      if (row) {
        return {
          projectId: String(row.project_id),
          repositoryName: String(row.repository_name),
          branch: String(row.branch || 'develop'),
          lastIndexedSha: String(row.last_indexed_sha || ''),
          frameworkSummary: String(row.framework_summary || ''),
          architectureBlueprint: String(row.architecture_blueprint || ''),
          fileSummaries:
            row.file_summaries && typeof row.file_summaries === 'object'
              ? (row.file_summaries as Record<string, IndexedFileSummary>)
              : {},
          totalFiles: Number(row.total_files ?? 0),
          indexedFiles: Number(row.indexed_files ?? 0),
          deltaUpdatesCount: Number(row.delta_updates_count ?? 0),
          tokensSavedEstimate: Number(row.tokens_saved_estimate ?? 0),
          updatedAt: row.updated_at ? new Date(String(row.updated_at)).toISOString() : new Date().toISOString(),
        };
      }
      return null;
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
    }
  }

  const store = getMemoryStore();
  if (repositoryName) {
    const found = store.repoIndexes.get(repoIndexKey(tenantId, projectId, repositoryName));
    return found ?? null;
  }
  for (const val of store.repoIndexes.values()) {
    if (val.tenantId === tenantId && val.projectId === projectId) return val;
  }
  return null;
}

export async function saveOrDeltaUpdateRepoIndex(params: {
  tenantId: string;
  projectId: string;
  repositoryName: string;
  branch: string;
  headSha?: string | null;
  repoFiles: string[];
  fetchedFiles: RepoFileContent[];
  tokensSavedThisRun?: number;
}): Promise<{ snapshot: RepoIndexSnapshot; cacheHit: boolean; deltaFilesUpdated: number }> {
  const repoName = params.repositoryName || 'workspace';
  const existing = await getProjectRepoIndex(params.tenantId, params.projectId, repoName);
  const headSha = (params.headSha || '').trim();
  const cacheHit = Boolean(existing && headSha && existing.lastIndexedSha === headSha);

  const mergedSummaries: Record<string, IndexedFileSummary> = {
    ...(existing?.fileSummaries || {}),
  };

  // Prune deleted files if full tree was provided
  if (params.repoFiles.length > 0) {
    const validSet = new Set(params.repoFiles);
    for (const key of Object.keys(mergedSummaries)) {
      if (!validSet.has(key)) delete mergedSummaries[key];
    }
  }

  let deltaFilesUpdated = 0;
  for (const f of params.fetchedFiles) {
    const nextSummary = summarizeIndexedFile(f.path, f.content);
    const prev = mergedSummaries[f.path];
    if (!prev || prev.skeletonHash !== nextSummary.skeletonHash) {
      mergedSummaries[f.path] = nextSummary;
      deltaFilesUpdated += 1;
    }
  }

  const pkgContents = params.fetchedFiles
    .filter((f) => f.path.endsWith('package.json'))
    .map((f) => f.content);

  const built = buildArchitectureBlueprint({
    repoName,
    branch: params.branch,
    repoFiles: params.repoFiles.length > 0 ? params.repoFiles : Object.keys(mergedSummaries),
    fileSummaries: mergedSummaries,
    packageJsonContents: pkgContents,
  });

  const nowIso = new Date().toISOString();
  const nextDeltaCount =
    (existing?.deltaUpdatesCount ?? 0) + (deltaFilesUpdated > 0 || !existing ? 1 : 0);
  const extraSaved =
    (params.tokensSavedThisRun ?? 0) +
    (cacheHit ? Math.min(2500, Object.keys(mergedSummaries).length * 90) : 0);

  const snapshot: RepoIndexSnapshot = {
    projectId: params.projectId,
    repositoryName: repoName,
    branch: params.branch,
    lastIndexedSha: headSha || existing?.lastIndexedSha || `tree-${params.repoFiles.length}`,
    frameworkSummary:
      pkgContents.length > 0 || !existing?.frameworkSummary
        ? built.frameworkSummary
        : existing.frameworkSummary,
    architectureBlueprint: built.blueprint,
    fileSummaries: mergedSummaries,
    totalFiles: params.repoFiles.length || existing?.totalFiles || Object.keys(mergedSummaries).length,
    indexedFiles: Object.keys(mergedSummaries).length,
    deltaUpdatesCount: nextDeltaCount,
    tokensSavedEstimate: (existing?.tokensSavedEstimate ?? 0) + extraSaved,
    updatedAt: nowIso,
  };

  if (isDatabaseConfigured()) {
    try {
      await dbQuery(
        `INSERT INTO project_repo_indexes (
           tenant_id, project_id, repository_name, branch, last_indexed_sha,
           framework_summary, architecture_blueprint, file_summaries,
           total_files, indexed_files, delta_updates_count, tokens_saved_estimate, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,NOW())
         ON CONFLICT (tenant_id, project_id, repository_name)
         DO UPDATE SET
           branch = EXCLUDED.branch,
           last_indexed_sha = EXCLUDED.last_indexed_sha,
           framework_summary = EXCLUDED.framework_summary,
           architecture_blueprint = EXCLUDED.architecture_blueprint,
           file_summaries = EXCLUDED.file_summaries,
           total_files = EXCLUDED.total_files,
           indexed_files = EXCLUDED.indexed_files,
           delta_updates_count = EXCLUDED.delta_updates_count,
           tokens_saved_estimate = EXCLUDED.tokens_saved_estimate,
           updated_at = NOW()`,
        [
          params.tenantId,
          params.projectId,
          snapshot.repositoryName,
          snapshot.branch,
          snapshot.lastIndexedSha,
          snapshot.frameworkSummary,
          snapshot.architectureBlueprint,
          JSON.stringify(snapshot.fileSummaries),
          snapshot.totalFiles,
          snapshot.indexedFiles,
          snapshot.deltaUpdatesCount,
          snapshot.tokensSavedEstimate,
        ]
      );
      return { snapshot, cacheHit, deltaFilesUpdated };
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
    }
  }

  getMemoryStore().repoIndexes.set(repoIndexKey(params.tenantId, params.projectId, repoName), {
    ...snapshot,
    tenantId: params.tenantId,
  });

  return { snapshot, cacheHit, deltaFilesUpdated };
}

// =============================================================================
// 3. Ticket Clarifications Persistence (Human Answers + PDF/Doc/URL Refs)
// =============================================================================

export async function recordTicketClarification(params: {
  tenantId: string;
  ticketId: string;
  projectId: string;
  specVersion: number;
  questions: ClarificationQuestion[];
  answers: Record<string, string>;
  attachments: ExtractedAttachmentSummary[];
  referenceLinks: string[];
  additionalNotes: string;
  savedAsProjectRules: boolean;
  answeredBy: string;
}): Promise<TicketClarificationRecord> {
  const rec: TicketClarificationRecord = {
    id: `clr-${crypto.randomUUID()}`,
    tenantId: params.tenantId,
    ticketId: params.ticketId,
    projectId: params.projectId,
    specVersion: params.specVersion,
    questions: params.questions,
    answers: params.answers,
    attachments: params.attachments,
    referenceLinks: params.referenceLinks,
    additionalNotes: params.additionalNotes,
    savedAsProjectRules: params.savedAsProjectRules,
    answeredBy: params.answeredBy,
    createdAt: new Date().toISOString(),
  };

  if (isDatabaseConfigured()) {
    try {
      await dbQuery(
        `INSERT INTO ticket_clarifications (
           id, tenant_id, ticket_id, project_id, spec_version,
           questions, answers, attachments, reference_links,
           additional_notes, saved_as_project_rules, answered_by
         ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11,$12)`,
        [
          rec.id,
          rec.tenantId,
          rec.ticketId,
          rec.projectId,
          rec.specVersion,
          JSON.stringify(rec.questions),
          JSON.stringify(rec.answers),
          JSON.stringify(rec.attachments),
          rec.referenceLinks,
          rec.additionalNotes,
          rec.savedAsProjectRules,
          rec.answeredBy,
        ]
      );
      return rec;
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
    }
  }

  const store = getMemoryStore();
  const key = `${params.tenantId}::${params.ticketId}`;
  const list = store.clarifications.get(key) || [];
  list.push(rec);
  store.clarifications.set(key, list);
  return rec;
}

export async function listTicketClarifications(
  tenantId: string,
  ticketId: string
): Promise<TicketClarificationRecord[]> {
  if (isDatabaseConfigured()) {
    try {
      const res = await dbQuery(
        `SELECT * FROM ticket_clarifications
         WHERE tenant_id = $1 AND ticket_id = $2
         ORDER BY created_at ASC`,
        [tenantId, ticketId]
      );
      return res.rows.map((r) => {
        const row = r as Record<string, unknown>;
        return {
          id: String(row.id),
          tenantId: String(row.tenant_id),
          ticketId: String(row.ticket_id),
          projectId: String(row.project_id),
          specVersion: Number(row.spec_version ?? 1),
          questions: Array.isArray(row.questions) ? (row.questions as ClarificationQuestion[]) : [],
          answers:
            row.answers && typeof row.answers === 'object'
              ? (row.answers as Record<string, string>)
              : {},
          attachments: Array.isArray(row.attachments)
            ? (row.attachments as ExtractedAttachmentSummary[])
            : [],
          referenceLinks: Array.isArray(row.reference_links) ? row.reference_links.map(String) : [],
          additionalNotes: String(row.additional_notes || ''),
          savedAsProjectRules: Boolean(row.saved_as_project_rules),
          answeredBy: String(row.answered_by || 'Human'),
          createdAt: row.created_at
            ? new Date(String(row.created_at)).toISOString()
            : new Date().toISOString(),
        };
      });
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
    }
  }

  return getMemoryStore().clarifications.get(`${tenantId}::${ticketId}`) || [];
}

// =============================================================================
// 4. Closed-Loop Automatic Distillers (0 Extra LLM Tokens!)
// =============================================================================

export async function distillKnowledgeFromClarification(params: {
  tenantId: string;
  projectId: string;
  repositoryId?: string | null;
  ticketKey: string;
  ticketTitle: string;
  moduleHints: string[];
  questions: ClarificationQuestion[];
  answers: Record<string, string>;
  attachments: ExtractedAttachmentSummary[];
  additionalNotes: string;
  saveAsProjectRules: boolean;
  actor: string;
}): Promise<number> {
  let savedCount = 0;
  const moduleTag = deriveModuleTag(params.moduleHints);

  if (params.saveAsProjectRules) {
    for (const q of params.questions) {
      if (q.id === 'Q_TARGET_REPO') continue;
      const ans = (params.answers[q.id] || '').trim();
      if (ans.length < 4) continue;
      await upsertKnowledgeCard({
        tenantId: params.tenantId,
        projectId: params.projectId,
        repositoryId: params.repositoryId ?? null,
        cardType: 'human_rule',
        moduleTag,
        title: `${(q.category || 'rule').replace(/_/g, ' ')}: ${q.question.slice(0, 90)}`,
        content: `Clarified rule for "${params.ticketTitle}": ${ans}`,
        relatedFiles: params.moduleHints,
        sourceTicketKey: params.ticketKey,
        sourceType: 'human_clarification',
        confidence: 0.94,
        createdBy: params.actor,
      });
      savedCount += 1;
    }

    if (params.additionalNotes.trim().length >= 8) {
      await upsertKnowledgeCard({
        tenantId: params.tenantId,
        projectId: params.projectId,
        repositoryId: params.repositoryId ?? null,
        cardType: 'human_rule',
        moduleTag,
        title: `Human guidance (${params.ticketKey})`,
        content: params.additionalNotes.trim().slice(0, 800),
        relatedFiles: params.moduleHints,
        sourceTicketKey: params.ticketKey,
        sourceType: 'human_clarification',
        confidence: 0.92,
        createdBy: params.actor,
      });
      savedCount += 1;
    }
  }

  // Always index uploaded reference docs/PDFs/links so future tickets don't ask for the same doc again
  for (const att of params.attachments) {
    if (!att.summary || att.summary.trim().length < 10) continue;
    await upsertKnowledgeCard({
      tenantId: params.tenantId,
      projectId: params.projectId,
      repositoryId: params.repositoryId ?? null,
      cardType: 'doc_reference',
      moduleTag,
      title: `Ref ${att.kind.toUpperCase()}: ${att.name}`,
      content: att.summary.slice(0, 900),
      relatedFiles: params.moduleHints,
      sourceTicketKey: params.ticketKey,
      sourceType: 'uploaded_doc',
      confidence: 0.9,
      createdBy: params.actor,
    });
    savedCount += 1;
  }

  return savedCount;
}

export async function distillKnowledgeFromTestReport(params: {
  tenantId: string;
  projectId: string;
  repositoryId?: string | null;
  ticketKey: string;
  report: TestReport;
}): Promise<number> {
  if (params.report.verdict !== 'FAIL' || params.report.failures.length === 0) return 0;
  let count = 0;
  for (const f of params.report.failures.slice(0, 3)) {
    await upsertKnowledgeCard({
      tenantId: params.tenantId,
      projectId: params.projectId,
      repositoryId: params.repositoryId ?? null,
      cardType: 'test_lesson',
      moduleTag: deriveModuleTag([f.file]),
      title: `Test lesson in ${f.file}: ${f.test.slice(0, 80)}`,
      content: `Failure: ${f.error.slice(0, 180)} | Cause: ${f.likely_cause.slice(0, 180)} | Fix: ${f.suggested_fix.slice(0, 220)}`,
      relatedFiles: [f.file],
      sourceTicketKey: params.ticketKey,
      sourceType: 'a3_test',
      confidence: 0.82,
      createdBy: 'A3',
    });
    count += 1;
  }
  return count;
}

export async function distillKnowledgeFromReviewReport(params: {
  tenantId: string;
  projectId: string;
  repositoryId?: string | null;
  ticketKey: string;
  report: ReviewReport;
}): Promise<number> {
  const blocking = params.report.findings.filter((f) => f.severity === 'blocking');
  if (blocking.length === 0) return 0;
  let count = 0;
  for (const f of blocking.slice(0, 3)) {
    const isSecurityOrStandards = f.category === 'security' || f.category === 'architecture';
    await upsertKnowledgeCard({
      tenantId: params.tenantId,
      projectId: params.projectId,
      repositoryId: params.repositoryId ?? null,
      cardType: isSecurityOrStandards ? 'anti_pattern' : 'review_lesson',
      moduleTag: deriveModuleTag([f.file]),
      title: `Review (${f.category}): ${f.issue.slice(0, 90)}`,
      content: `Avoid in ${f.file}: ${f.issue.slice(0, 240)}${f.fix_hint ? ` | Standard fix: ${f.fix_hint.slice(0, 220)}` : ''}`,
      relatedFiles: [f.file],
      sourceTicketKey: params.ticketKey,
      sourceType: 'a4_review',
      confidence: isSecurityOrStandards ? 0.9 : 0.84,
      createdBy: 'A4',
    });
    count += 1;
  }
  return count;
}

export async function distillKnowledgeFromMergedTicket(params: {
  tenantId: string;
  projectId: string;
  repositoryId?: string | null;
  ticketKey: string;
  ticketTitle: string;
  ticketCategory: string;
  spec?: RequirementSpec;
  impl?: ImplementationReport;
}): Promise<number> {
  const changedPaths = (params.impl?.files_changed || []).map((f) => f.path).filter(Boolean);
  if (changedPaths.length === 0 && !params.spec?.summary) return 0;

  const isBug = /bug|fix|incident|regression|error/i.test(params.ticketCategory) || /fix|bug/i.test(params.ticketTitle);
  await upsertKnowledgeCard({
    tenantId: params.tenantId,
    projectId: params.projectId,
    repositoryId: params.repositoryId ?? null,
    cardType: isBug ? 'bug_pattern' : 'architecture_fact',
    moduleTag: deriveModuleTag(changedPaths),
    title: `${isBug ? 'Bug Fix Pattern' : 'Implemented Feature'}: ${params.ticketTitle.slice(0, 95)}`,
    content: [
      params.impl?.implementation_summary || params.spec?.summary || params.ticketTitle,
      changedPaths.length > 0 ? `Touched files: ${changedPaths.slice(0, 6).join(', ')}` : '',
    ]
      .filter(Boolean)
      .join(' | ')
      .slice(0, 800),
    relatedFiles: changedPaths,
    sourceTicketKey: params.ticketKey,
    sourceType: 'a5_merge',
    confidence: 0.86,
    createdBy: 'A5',
  });
  return 1;
}

export async function distillKnowledgeFromApprovalRejection(params: {
  tenantId: string;
  projectId: string;
  ticketKey: string;
  ticketTitle: string;
  reason: string;
  actor: string;
  relatedFiles?: string[];
}): Promise<number> {
  if (!params.reason || params.reason.trim().length < 6) return 0;
  await upsertKnowledgeCard({
    tenantId: params.tenantId,
    projectId: params.projectId,
    cardType: 'anti_pattern',
    moduleTag: deriveModuleTag(params.relatedFiles || []),
    title: `Human Rejection Rule (${params.ticketKey}): ${params.ticketTitle.slice(0, 75)}`,
    content: `Rejected by ${params.actor}: ${params.reason.trim().slice(0, 600)}`,
    relatedFiles: params.relatedFiles || [],
    sourceTicketKey: params.ticketKey,
    sourceType: 'approval_rejection',
    confidence: 0.95,
    createdBy: params.actor,
  });
  return 1;
}

// =============================================================================
// 5. Phase 4 — Memory Health, Token Savings & Accuracy Telemetry
// =============================================================================

export async function getProjectMemorySnapshot(params: {
  tenantId: string;
  projectId: string;
  repositoryName?: string;
  projectTicketMetrics?: {
    ticketsAnalyzed: number;
    clarificationsTriggered: number;
    clarityScores: number[];
    firstPassMergedCount: number;
    totalCompletedOrActiveAfterA1: number;
    totalInputTokens: number;
    totalCachedTokens: number;
    totalEstimatedCostUsd: number;
    earlyClarificationFlags: boolean[];
    recentClarificationFlags: boolean[];
  };
}): Promise<{ cards: ProjectKnowledgeCard[]; telemetry: ProjectMemoryTelemetry }> {
  const allCards = await listProjectKnowledgeCards(params.tenantId, params.projectId, {
    status: 'all',
  });
  const activeCards = allCards.filter((c) => c.status === 'active');
  const supersededCards = allCards.filter((c) => c.status === 'superseded');
  const dedupHitsSaved = allCards.reduce((sum, c) => sum + Math.max(0, c.hitCount - 1), 0);

  const cardsByType: Record<KnowledgeCardType, number> = {
    human_rule: 0,
    bug_pattern: 0,
    review_lesson: 0,
    test_lesson: 0,
    architecture_fact: 0,
    doc_reference: 0,
    anti_pattern: 0,
  };
  for (const c of activeCards) {
    cardsByType[c.cardType] = (cardsByType[c.cardType] || 0) + 1;
  }

  const repoIdx = await getProjectRepoIndex(
    params.tenantId,
    params.projectId,
    params.repositoryName
  );

  const m = params.projectTicketMetrics;
  const ticketsAnalyzed = m?.ticketsAnalyzed ?? 0;
  const clarificationsTriggered = m?.clarificationsTriggered ?? 0;
  const clarificationRatePercent =
    ticketsAnalyzed > 0 ? Math.round((clarificationsTriggered / ticketsAnalyzed) * 100) : 0;
  const avgClarityScore =
    m && m.clarityScores.length > 0
      ? Number((m.clarityScores.reduce((a, b) => a + b, 0) / m.clarityScores.length).toFixed(2))
      : 0;
  const firstPassAccuracyPercent =
    m && m.totalCompletedOrActiveAfterA1 > 0
      ? Math.round((m.firstPassMergedCount / m.totalCompletedOrActiveAfterA1) * 100)
      : 0;
  const totalInputTokens = m?.totalInputTokens ?? 0;
  const totalCachedTokens = m?.totalCachedTokens ?? 0;
  const cacheHitPercent =
    totalInputTokens > 0 ? Math.round((totalCachedTokens / totalInputTokens) * 100) : 0;

  const pct = (flags: boolean[]): number =>
    flags.length > 0 ? Math.round((flags.filter(Boolean).length / flags.length) * 100) : 0;

  return {
    cards: activeCards,
    telemetry: {
      totalCards: allCards.length,
      activeCards: activeCards.length,
      supersededCards: supersededCards.length,
      dedupHitsSaved,
      cardsByType,
      repoIndex: {
        indexed: Boolean(repoIdx),
        repositoryName: repoIdx?.repositoryName || params.repositoryName || '',
        branch: repoIdx?.branch || 'develop',
        lastIndexedSha: repoIdx?.lastIndexedSha || '',
        frameworkSummary: repoIdx?.frameworkSummary || 'Not indexed yet',
        architectureBlueprint: repoIdx?.architectureBlueprint || '',
        totalFiles: repoIdx?.totalFiles ?? 0,
        indexedFiles: repoIdx?.indexedFiles ?? 0,
        deltaUpdatesCount: repoIdx?.deltaUpdatesCount ?? 0,
        tokensSavedEstimate: repoIdx?.tokensSavedEstimate ?? 0,
        updatedAt: repoIdx?.updatedAt ?? null,
      },
      learningMetrics: {
        ticketsAnalyzed,
        clarificationsTriggered,
        clarificationRatePercent,
        avgClarityScore,
        firstPassAccuracyPercent,
        totalInputTokens,
        totalCachedTokens,
        cacheHitPercent,
        estimatedTokensSaved: (repoIdx?.tokensSavedEstimate ?? 0) + totalCachedTokens,
        totalEstimatedCostUsd: Number((m?.totalEstimatedCostUsd ?? 0).toFixed(4)),
        earlyClarificationRatePercent: m ? pct(m.earlyClarificationFlags) : 0,
        recentClarificationRatePercent: m ? pct(m.recentClarificationFlags) : 0,
      },
    },
  };
}
