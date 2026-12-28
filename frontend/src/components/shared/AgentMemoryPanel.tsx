'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Brain,
  CheckCircle2,
  Database,
  FileText,
  Layers,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  TrendingDown,
  Upload,
  Zap,
} from 'lucide-react';
import { useWorkspace } from '@/hooks/useWorkspace';
import { cn, formatCurrency } from '@/lib/utils/format';

type KnowledgeCardType =
  | 'human_rule'
  | 'bug_pattern'
  | 'review_lesson'
  | 'test_lesson'
  | 'architecture_fact'
  | 'doc_reference'
  | 'anti_pattern';

interface KnowledgeCardItem {
  id: string;
  cardType: KnowledgeCardType;
  moduleTag: string;
  title: string;
  content: string;
  relatedFiles: string[];
  sourceTicketKey: string | null;
  sourceType: string;
  confidence: number;
  hitCount: number;
  createdBy: string;
  updatedAt: string;
}

interface MemoryTelemetryResponse {
  projectId: string;
  projectKey: string;
  projectName: string;
  cards: KnowledgeCardItem[];
  telemetry: {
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
  };
}

const CARD_TYPE_META: Record<
  KnowledgeCardType,
  { label: string; badgeClass: string }
> = {
  human_rule: { label: 'Human Rule', badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  anti_pattern: { label: 'Anti-Pattern', badgeClass: 'bg-rose-100 text-rose-800 border-rose-200' },
  bug_pattern: { label: 'Bug Pattern', badgeClass: 'bg-amber-100 text-amber-900 border-amber-200' },
  review_lesson: { label: 'Review Lesson', badgeClass: 'bg-purple-100 text-purple-800 border-purple-200' },
  test_lesson: { label: 'Test Lesson', badgeClass: 'bg-indigo-100 text-indigo-800 border-indigo-200' },
  doc_reference: { label: 'Doc / PDF Ref', badgeClass: 'bg-sky-100 text-sky-800 border-sky-200' },
  architecture_fact: { label: 'Architecture', badgeClass: 'bg-neutral-100 text-neutral-800 border-neutral-200' },
};

const DEMO_CARDS: KnowledgeCardItem[] = [
  {
    id: 'demo-kc-1',
    cardType: 'human_rule',
    moduleTag: 'backend/routes',
    title: 'Soft Delete Convention',
    content: 'Never run hard DELETE on business tables; always set deleted_at timestamp and filter active rows.',
    relatedFiles: ['backend/src/server/repositories/mspRepository.ts'],
    sourceTicketKey: 'MSP-102',
    sourceType: 'human_clarification',
    confidence: 0.96,
    hitCount: 4,
    createdBy: 'Tech Lead',
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'demo-kc-2',
    cardType: 'anti_pattern',
    moduleTag: 'backend/auth',
    title: 'Avoid mutating req.body directly without Zod validation',
    content: 'All backend POST/PATCH endpoints must validate payloads using Zod schemas before repository writes.',
    relatedFiles: ['backend/src/domain/contracts/schemas.ts'],
    sourceTicketKey: 'MSP-108',
    sourceType: 'a4_review',
    confidence: 0.92,
    hitCount: 3,
    createdBy: 'A4',
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'demo-kc-3',
    cardType: 'bug_pattern',
    moduleTag: 'backend/workflow',
    title: 'Bug Fix Pattern: Retry transient 503 with backoff',
    content: 'Transient AI 503/429 responses should use exponential retry before escalating to human review.',
    relatedFiles: ['backend/src/server/ai/provider.ts'],
    sourceTicketKey: 'MSP-114',
    sourceType: 'a5_merge',
    confidence: 0.89,
    hitCount: 2,
    createdBy: 'A5',
    updatedAt: new Date().toISOString(),
  },
];

export function AgentMemoryPanel() {
  const { state, tenantProjects, tenantTickets } = useWorkspace();
  const isProd = state.appMode === 'prod';

  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [memoryData, setMemoryData] = useState<MemoryTelemetryResponse | null>(null);
  const [demoCards, setDemoCards] = useState<KnowledgeCardItem[]>(DEMO_CARDS);
  const [loading, setLoading] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [filterType, setFilterType] = useState<'all' | KnowledgeCardType>('all');
  const [showBlueprint, setShowBlueprint] = useState(false);
  const [showTrainForm, setShowTrainForm] = useState(false);

  // Train form state
  const [trainTitle, setTrainTitle] = useState('');
  const [trainContent, setTrainContent] = useState('');
  const [trainType, setTrainType] = useState<KnowledgeCardType>('human_rule');
  const [trainModule, setTrainModule] = useState('');
  const [trainUrl, setTrainUrl] = useState('');
  const [trainFile, setTrainFile] = useState<{
    name: string;
    mimeType: string;
    contentBase64?: string;
    textContent?: string;
  } | null>(null);
  const [trainSubmitting, setTrainSubmitting] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const trainFileRef = useRef<HTMLInputElement | null>(null);

  const effectiveProjectId = useMemo(() => {
    if (selectedProjectId && tenantProjects.some((p) => p.id === selectedProjectId)) {
      return selectedProjectId;
    }
    return tenantProjects[0]?.id || '';
  }, [selectedProjectId, tenantProjects]);

  const selectedProject = useMemo(
    () => tenantProjects.find((p) => p.id === effectiveProjectId) ?? tenantProjects[0] ?? null,
    [tenantProjects, effectiveProjectId]
  );

  const fetchMemory = useCallback(async () => {
    if (!isProd || !effectiveProjectId) return;
    setLoading(true);
    try {
      const res = await fetch(
        `/api/prod/projects/${encodeURIComponent(effectiveProjectId)}/memory`,
        { cache: 'no-store' }
      );
      const json = await res.json();
      if (res.ok && json?.ok && json?.data) {
        setMemoryData(json.data as MemoryTelemetryResponse);
      }
    } catch {
      // keep previous snapshot silently
    } finally {
      setLoading(false);
    }
  }, [isProd, effectiveProjectId]);

  useEffect(() => {
    void fetchMemory();
  }, [fetchMemory, tenantTickets.length]);

  const handleTrainFileSelect = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      setStatusNotice('File exceeds 4 MB limit.');
      return;
    }
    const lower = file.name.toLowerCase();
    const isText =
      lower.endsWith('.md') ||
      lower.endsWith('.txt') ||
      lower.endsWith('.json') ||
      lower.endsWith('.yaml') ||
      lower.endsWith('.yml') ||
      file.type.startsWith('text/');

    if (isText) {
      const textContent = await file.text();
      setTrainFile({ name: file.name, mimeType: file.type || 'text/plain', textContent });
    } else {
      const contentBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read file'));
        reader.readAsDataURL(file);
      });
      setTrainFile({
        name: file.name,
        mimeType: file.type || 'application/pdf',
        contentBase64,
      });
    }
    if (!trainTitle) setTrainTitle(file.name);
  };

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trainTitle.trim() && !trainFile && !trainUrl.trim()) {
      setStatusNotice('Enter a rule title + guidance, or attach a PDF/doc or URL.');
      return;
    }

    if (!isProd) {
      const newDemoCard: KnowledgeCardItem = {
        id: `demo-kc-${Date.now()}`,
        cardType: trainFile || trainUrl ? 'doc_reference' : trainType,
        moduleTag: trainModule.trim() || 'general',
        title: trainTitle.trim() || trainFile?.name || trainUrl.trim(),
        content:
          trainContent.trim() ||
          (trainFile ? `Indexed reference document: ${trainFile.name}` : `Reference URL: ${trainUrl}`),
        relatedFiles: [],
        sourceTicketKey: null,
        sourceType: trainFile || trainUrl ? 'uploaded_doc' : 'manual',
        confidence: 0.95,
        hitCount: 1,
        createdBy: state.currentUserName,
        updatedAt: new Date().toISOString(),
      };
      setDemoCards((prev) => [newDemoCard, ...prev]);
      setTrainTitle('');
      setTrainContent('');
      setTrainModule('');
      setTrainUrl('');
      setTrainFile(null);
      setShowTrainForm(false);
      setStatusNotice('Saved to Demo Project Memory (A1 & A2 will reuse this rule).');
      return;
    }

    if (!effectiveProjectId) return;
    setTrainSubmitting(true);
    setStatusNotice(null);
    try {
      const res = await fetch(
        `/api/prod/projects/${encodeURIComponent(effectiveProjectId)}/memory/cards`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            cardType: trainType,
            moduleTag: trainModule.trim() || undefined,
            title: trainTitle.trim() || undefined,
            content: trainContent.trim() || undefined,
            attachment: trainFile || undefined,
            referenceUrl: trainUrl.trim() || undefined,
          }),
        }
      );
      const json = await res.json();
      if (!res.ok || !json?.ok) {
        setStatusNotice(json?.error?.message || 'Could not save knowledge card.');
      } else {
        const action = String(json.data?.action || 'inserted');
        setStatusNotice(
          action === 'deduplicated'
            ? 'Similar rule already existed — deduplicated & boosted confidence (no duplicate added!).'
            : action === 'superseded'
            ? 'Updated existing rule & superseded older version.'
            : 'New project knowledge card saved & active for A1/A2/A4.'
        );
        setTrainTitle('');
        setTrainContent('');
        setTrainModule('');
        setTrainUrl('');
        setTrainFile(null);
        setShowTrainForm(false);
        await fetchMemory();
      }
    } catch {
      setStatusNotice('Network error saving project knowledge card.');
    } finally {
      setTrainSubmitting(false);
    }
  };

  const handleArchiveCard = async (cardId: string) => {
    if (!isProd) {
      setDemoCards((prev) => prev.filter((c) => c.id !== cardId));
      return;
    }
    if (!effectiveProjectId) return;
    await fetch(
      `/api/prod/projects/${encodeURIComponent(effectiveProjectId)}/memory/cards/${encodeURIComponent(cardId)}`,
      { method: 'DELETE' }
    );
    await fetchMemory();
  };

  const handleReindex = async () => {
    if (!isProd || !effectiveProjectId) return;
    setReindexing(true);
    setStatusNotice(null);
    try {
      const res = await fetch(
        `/api/prod/projects/${encodeURIComponent(effectiveProjectId)}/memory/reindex`,
        { method: 'POST' }
      );
      const json = await res.json();
      if (!res.ok || !json?.ok) {
        setStatusNotice(json?.error?.message || 'Could not refresh Repo Blueprint.');
      } else {
        setStatusNotice(
          json.data?.cacheHit
            ? 'Repo Blueprint is already up-to-date (SHA cache hit — 0 tokens spent).'
            : `Repo Blueprint refreshed (${json.data?.deltaFilesUpdated ?? 0} file summaries updated, 0 LLM tokens spent).`
        );
        await fetchMemory();
      }
    } finally {
      setReindexing(false);
    }
  };

  const activeCards = isProd ? memoryData?.cards ?? [] : demoCards;
  const filteredCards = useMemo(
    () =>
      filterType === 'all'
        ? activeCards
        : activeCards.filter((c) => c.cardType === filterType),
    [activeCards, filterType]
  );

  const telemetry = useMemo(() => {
    if (isProd && memoryData?.telemetry) return memoryData.telemetry;
    const dedupHits = demoCards.reduce((s, c) => s + Math.max(0, c.hitCount - 1), 0);
    return {
      totalCards: demoCards.length,
      activeCards: demoCards.length,
      supersededCards: 0,
      dedupHitsSaved: dedupHits,
      cardsByType: {
        human_rule: demoCards.filter((c) => c.cardType === 'human_rule').length,
        bug_pattern: demoCards.filter((c) => c.cardType === 'bug_pattern').length,
        review_lesson: demoCards.filter((c) => c.cardType === 'review_lesson').length,
        test_lesson: demoCards.filter((c) => c.cardType === 'test_lesson').length,
        architecture_fact: demoCards.filter((c) => c.cardType === 'architecture_fact').length,
        doc_reference: demoCards.filter((c) => c.cardType === 'doc_reference').length,
        anti_pattern: demoCards.filter((c) => c.cardType === 'anti_pattern').length,
      },
      repoIndex: {
        indexed: true,
        repositoryName: selectedProject?.repositories[0]?.fullName || 'msp/workspace',
        branch: selectedProject?.repositories[0]?.defaultBranch || 'develop',
        lastIndexedSha: 'cached-demo',
        frameworkSummary: (selectedProject?.techStack || ['Next.js', 'TypeScript', 'PostgreSQL']).join(', '),
        architectureBlueprint: 'Cached repo architecture map + file skeletons active (~70% input token savings per ticket).',
        totalFiles: 64,
        indexedFiles: 22,
        deltaUpdatesCount: 3,
        tokensSavedEstimate: 18400,
        updatedAt: new Date().toISOString(),
      },
      learningMetrics: {
        ticketsAnalyzed: Math.max(tenantTickets.length, 4),
        clarificationsTriggered: tenantTickets.filter((t) => t.state === 'NEEDS_INFO').length,
        clarificationRatePercent: 25,
        avgClarityScore: 0.91,
        firstPassAccuracyPercent: 86,
        totalInputTokens: 28400,
        totalCachedTokens: 16200,
        cacheHitPercent: 57,
        estimatedTokensSaved: 34600,
        totalEstimatedCostUsd: state.budget.currentMonthlySpendUsd,
        earlyClarificationRatePercent: 50,
        recentClarificationRatePercent: 15,
      },
    };
  }, [isProd, memoryData, demoCards, selectedProject, tenantTickets, state.budget.currentMonthlySpendUsd]);

  if (tenantProjects.length === 0) return null;

  return (
    <section
      data-testid="agent-memory-panel"
      className="rounded-2xl border border-neutral-200 bg-white p-5 shadow-card sm:p-6"
    >
      {/* Header Row */}
      <div className="flex flex-col justify-between gap-3 border-b border-neutral-100 pb-4 sm:flex-row sm:items-center">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[#EFF8FF] text-[#0077DB]">
              <Brain className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-base font-bold text-neutral-900">
                A1 Incremental Memory &amp; Token Efficiency
              </h2>
              <p className="text-xs text-neutral-500">
                Self-growing project knowledge base, SHA-cached repo blueprint, and deduplicated learning across tickets.
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {tenantProjects.length > 1 && (
            <select
              value={effectiveProjectId}
              onChange={(e) => setSelectedProjectId(e.target.value)}
              className="rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-neutral-700"
            >
              {tenantProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.key} · {p.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => setShowTrainForm((v) => !v)}
            data-testid="toggle-train-memory-btn"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#07162E] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#0077DB]"
          >
            <Plus className="h-3.5 w-3.5" />
            Train A1 (Rule / PDF / Link)
          </button>
          {isProd && (
            <button
              type="button"
              disabled={reindexing || loading}
              onClick={() => void handleReindex()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', (reindexing || loading) && 'animate-spin')} />
              {reindexing ? 'Indexing...' : 'Delta Re-Index'}
            </button>
          )}
        </div>
      </div>

      {statusNotice && (
        <div className="mt-3 flex items-center justify-between rounded-xl border border-blue-200 bg-blue-50/70 px-3.5 py-2 text-xs font-medium text-blue-900">
          <span>{statusNotice}</span>
          <button
            type="button"
            onClick={() => setStatusNotice(null)}
            className="ml-2 text-blue-600 hover:text-blue-900"
          >
            ×
          </button>
        </div>
      )}

      {/* 4 Phase-4 Telemetry KPIs */}
      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-neutral-200/80 bg-neutral-50/60 p-3.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-neutral-500">
            <span>Learned Memory Cards</span>
            <BookOpen className="h-3.5 w-3.5 text-[#0092FF]" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-xl font-bold text-neutral-900">{telemetry.activeCards}</span>
            <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-800">
              {telemetry.dedupHitsSaved} dedup hits
            </span>
          </div>
          <p className="mt-1 text-[11px] text-neutral-500">
            {telemetry.supersededCards} updated · zero duplicate clutter
          </p>
        </div>

        <div className="rounded-xl border border-neutral-200/80 bg-neutral-50/60 p-3.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-neutral-500">
            <span>Avg Clarity &amp; Accuracy</span>
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-xl font-bold text-neutral-900">
              {Math.round(telemetry.learningMetrics.avgClarityScore * 100)}%
            </span>
            <span className="font-mono text-[11px] font-semibold text-emerald-700">
              {telemetry.learningMetrics.firstPassAccuracyPercent}% 1st-pass
            </span>
          </div>
          <p className="mt-1 text-[11px] text-neutral-500">
            {telemetry.learningMetrics.ticketsAnalyzed} ticket(s) analyzed
          </p>
        </div>

        <div className="rounded-xl border border-neutral-200/80 bg-neutral-50/60 p-3.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-neutral-500">
            <span>Human Popup Trend</span>
            <TrendingDown className="h-3.5 w-3.5 text-amber-600" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-xl font-bold text-neutral-900">
              {telemetry.learningMetrics.clarificationRatePercent}%
            </span>
            <span className="font-mono text-[10px] text-neutral-600">
              early {telemetry.learningMetrics.earlyClarificationRatePercent}% → now{' '}
              {telemetry.learningMetrics.recentClarificationRatePercent}%
            </span>
          </div>
          <p className="mt-1 text-[11px] text-neutral-500">
            {telemetry.learningMetrics.clarificationsTriggered} doubt(s) caught before wrong code
          </p>
        </div>

        <div className="rounded-xl border border-neutral-200/80 bg-neutral-50/60 p-3.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-neutral-500">
            <span>Tokens Saved &amp; Cache</span>
            <Zap className="h-3.5 w-3.5 text-[#0092FF]" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-xl font-bold text-neutral-900">
              ~{(telemetry.learningMetrics.estimatedTokensSaved / 1000).toFixed(1)}k
            </span>
            <span className="rounded-full bg-blue-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-blue-800">
              {telemetry.learningMetrics.cacheHitPercent}% cache hit
            </span>
          </div>
          <p className="mt-1 text-[11px] text-neutral-500">
            Spend: {formatCurrency(telemetry.learningMetrics.totalEstimatedCostUsd)}
          </p>
        </div>
      </div>

      {/* Cached Repo Blueprint Strip */}
      <div className="mt-4 rounded-xl border border-neutral-200 bg-slate-50/70 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Database className="h-3.5 w-3.5 text-[#0077DB]" />
            <span className="font-bold text-neutral-900">SHA-Cached Repo Blueprint:</span>
            <span className="font-mono text-[11px] text-neutral-700">
              {telemetry.repoIndex.repositoryName || selectedProject?.name}@{telemetry.repoIndex.branch}
            </span>
            <span className="rounded-full bg-white px-2 py-0.5 font-mono text-[10px] font-semibold text-neutral-700 ring-1 ring-neutral-200">
              {telemetry.repoIndex.indexedFiles}/{telemetry.repoIndex.totalFiles} files indexed ·{' '}
              {telemetry.repoIndex.deltaUpdatesCount} delta sync(s)
            </span>
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-700">
              Stack: {telemetry.repoIndex.frameworkSummary}
            </span>
          </div>
          {telemetry.repoIndex.architectureBlueprint && (
            <button
              type="button"
              onClick={() => setShowBlueprint((v) => !v)}
              className="text-[11px] font-semibold text-[#0077DB] hover:underline"
            >
              {showBlueprint ? 'Hide Blueprint' : 'View Blueprint'}
            </button>
          )}
        </div>
        {showBlueprint && telemetry.repoIndex.architectureBlueprint && (
          <pre className="mt-2.5 max-h-44 overflow-auto rounded-lg bg-[#07162E] p-3 font-mono text-[11px] leading-relaxed text-slate-200">
            {telemetry.repoIndex.architectureBlueprint}
          </pre>
        )}
      </div>

      {/* Direct Train A1 Form (Rule / PDF / Reference Link) */}
      {showTrainForm && (
        <form
          onSubmit={handleAddRule}
          data-testid="train-memory-form"
          className="mt-4 space-y-3 rounded-xl border border-[#0092FF]/30 bg-[#EFF8FF]/50 p-4"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-bold text-[#07162E]">
              <Sparkles className="h-3.5 w-3.5 text-[#0092FF]" />
              Add Permanent Rule, Backend Convention, PDF/Doc, or Reference Link
            </div>
            <button
              type="button"
              onClick={() => setShowTrainForm(false)}
              className="text-xs text-neutral-500 hover:text-neutral-900"
            >
              Cancel
            </button>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-3">
            <input
              type="text"
              value={trainTitle}
              onChange={(e) => setTrainTitle(e.target.value)}
              placeholder="Rule / Pattern Title (e.g., Auth JWT Rule)"
              className="rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs"
            />
            <select
              value={trainType}
              onChange={(e) => setTrainType(e.target.value as KnowledgeCardType)}
              className="rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs font-medium"
            >
              {Object.entries(CARD_TYPE_META).map(([k, m]) => (
                <option key={k} value={k}>
                  {m.label}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={trainModule}
              onChange={(e) => setTrainModule(e.target.value)}
              placeholder="Module tag (e.g., backend/orders)"
              className="rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs"
            />
          </div>
          <textarea
            rows={2}
            value={trainContent}
            onChange={(e) => setTrainContent(e.target.value)}
            placeholder="Describe the exact rule, backend convention, or bug fix pattern A1/A2 should always follow..."
            className="w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs"
          />
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-1 items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5">
              <Link2 className="h-3.5 w-3.5 text-neutral-400" />
              <input
                type="url"
                value={trainUrl}
                onChange={(e) => setTrainUrl(e.target.value)}
                placeholder="Optional doc / Swagger / Confluence URL..."
                className="w-full bg-transparent text-xs focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => trainFileRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-700 hover:bg-neutral-50"
            >
              <Upload className="h-3.5 w-3.5" />
              {trainFile ? trainFile.name.slice(0, 22) : 'Attach PDF / Doc'}
            </button>
            <input
              ref={trainFileRef}
              type="file"
              accept=".pdf,.md,.txt,.json,.yaml,.yml"
              onChange={(e) => {
                void handleTrainFileSelect(e.target.files);
                e.target.value = '';
              }}
              className="hidden"
            />
            <button
              type="submit"
              disabled={trainSubmitting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#07162E] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#0077DB] disabled:opacity-50"
            >
              {trainSubmitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
              Save to Memory
            </button>
          </div>
        </form>
      )}

      {/* Filter Pills + Knowledge Cards List */}
      <div className="mt-4">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setFilterType('all')}
            className={cn(
              'rounded-full px-2.5 py-1 text-[11px] font-semibold transition',
              filterType === 'all'
                ? 'bg-[#07162E] text-white'
                : 'bg-neutral-100 text-neutral-600 hover:bg-neutral-200'
            )}
          >
            All ({activeCards.length})
          </button>
          {(Object.keys(CARD_TYPE_META) as KnowledgeCardType[]).map((typeKey) => {
            const count = activeCards.filter((c) => c.cardType === typeKey).length;
            if (count === 0) return null;
            return (
              <button
                key={typeKey}
                type="button"
                onClick={() => setFilterType(typeKey)}
                className={cn(
                  'rounded-full px-2.5 py-1 text-[11px] font-semibold transition',
                  filterType === typeKey
                    ? 'bg-[#0077DB] text-white'
                    : 'bg-neutral-100 text-neutral-600 hover:bg-neutral-200'
                )}
              >
                {CARD_TYPE_META[typeKey].label} ({count})
              </button>
            );
          })}
        </div>

        {filteredCards.length === 0 ? (
          <div className="mt-3 rounded-xl border border-dashed border-neutral-200 p-5 text-center text-xs text-neutral-500">
            <Layers className="mx-auto h-5 w-5 text-neutral-300" />
            <p className="mt-1.5 font-medium text-neutral-700">No project knowledge cards yet.</p>
            <p className="mt-0.5">
              As A1 resolves clarifications, A3/A4 catch issues, and A5 merges PRs — or when you add a rule/PDF above — project memory grows automatically without duplicates.
            </p>
          </div>
        ) : (
          <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
            {filteredCards.slice(0, 8).map((card) => {
              const meta = CARD_TYPE_META[card.cardType] || CARD_TYPE_META.architecture_fact;
              return (
                <div
                  key={card.id}
                  className="group flex flex-col justify-between rounded-xl border border-neutral-200/90 bg-white p-3.5 transition hover:border-[#0092FF]/40"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={cn(
                            'rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold',
                            meta.badgeClass
                          )}
                        >
                          {meta.label}
                        </span>
                        <span className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[10px] text-neutral-600">
                          {card.moduleTag}
                        </span>
                        {card.sourceTicketKey && (
                          <span className="font-mono text-[10px] font-semibold text-neutral-500">
                            {card.sourceTicketKey}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleArchiveCard(card.id)}
                        title="Archive knowledge card"
                        className="rounded p-1 text-neutral-400 opacity-0 transition hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <h3 className="mt-1.5 text-xs font-bold text-neutral-900">{card.title}</h3>
                    <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-neutral-600">
                      {card.content}
                    </p>
                  </div>

                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-neutral-100 pt-2 text-[10px] text-neutral-500">
                    <span className="inline-flex items-center gap-1 font-mono">
                      {card.cardType === 'anti_pattern' ? (
                        <ShieldAlert className="h-3 w-3 text-rose-500" />
                      ) : card.cardType === 'doc_reference' ? (
                        <FileText className="h-3 w-3 text-sky-500" />
                      ) : (
                        <CheckCircle2 className="h-3 w-3 text-emerald-500" />
                      )}
                      conf {Math.round(card.confidence * 100)}% · hits {card.hitCount}x
                    </span>
                    {card.relatedFiles.length > 0 && (
                      <span className="max-w-[190px] truncate font-mono text-neutral-400">
                        {card.relatedFiles[0]}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
