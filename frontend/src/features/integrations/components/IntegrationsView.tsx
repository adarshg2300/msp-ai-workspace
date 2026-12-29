'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  Dices,
  Eye,
  EyeOff,
  FolderGit2,
  GitBranch,
  KeyRound,
  Lock,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Ticket,
  Webhook,
  XCircle,
} from 'lucide-react';
import type { IntegrationConnectionState, ProjectIntegrationConfig } from '@/domain/models/types';
import { useWorkspace } from '@/hooks/useWorkspace';
import { formatDateTime } from '@/lib/utils/format';
import {
  detectGitlabUrlInfo,
  resolveFrontendGitlabBaseUrl,
} from '@/lib/utils/github';
import { generateClientRandomSecret, type ClientSecretKind } from '@/lib/utils/secrets';
import { WebhookSimulator } from '@/components/integrations/WebhookSimulator';
import { InfoTooltip } from '@/components/shared/InfoTooltip';
import {
  ProjectCredentialsFields,
  buildAiPayloadFromDraft,
  buildCredentialsDraftFromSaved,
  type ProjectCredentialsDraft,
} from '@/components/shared/ProjectCredentialsFields';

interface LiveProjectSummary {
  id: string;
  projectKey: string;
  name: string;
  ticketSystem: string;
  ticketSystemState: string;
  integrationConfig: ProjectIntegrationConfig;
}

interface LiveProdStatus {
  database: {
    mode: string;
    connected: boolean;
    latencyMs: number | null;
  };
  security?: {
    encryptionAlgorithm: 'AES-256-GCM';
    encryptionConfigured: boolean;
    encryptionSource: 'MSP_ENCRYPTION_KEY' | 'MSP_API_KEY' | 'ephemeral';
    usingWeakDefaultKey: boolean;
    apiKeyConfigured: boolean;
  };
  liveIntegrations: {
    aiProvider: string;
    aiModel: string;
    aiConfigured: boolean;
    githubOrg: string;
    githubRepo: string;
    githubConnected: boolean;
    githubWebhookConfigured: boolean;
    jiraSiteUrl: string;
    jiraConnected: boolean;
    jiraWebhookConfigured: boolean;
  };
  counts: {
    projects: number;
    tickets: number;
    events: number;
  };
  projects: LiveProjectSummary[];
  events: Array<{
    id: string;
    level: string;
    ticketKey: string | null;
    summary: string;
    createdAt: string;
  }>;
}

export function IntegrationsView() {
  const { state, toggleIntegration, refreshProdStatus } = useWorkspace();
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [liveStatus, setLiveStatus] = useState<LiveProdStatus | null>(null);
  const [loadingLive, setLoadingLive] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Accordion expand/collapse state per project + activity section
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [activityExpanded, setActivityExpanded] = useState(true);
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, string>>({});
  const [secretActionKey, setSecretActionKey] = useState<string | null>(null);

  // Inline per-project integration editing
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<ProjectCredentialsDraft>({});
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Vault CSPRNG random key generator state (for MSP_ENCRYPTION_KEY, MSP_API_KEY, webhooks)
  const [vaultGenKind, setVaultGenKind] = useState<ClientSecretKind>('enc');
  const [vaultGenValue, setVaultGenValue] = useState<string | null>(null);
  const [vaultGenBusy, setVaultGenBusy] = useState(false);

  const fetchLiveStatus = useCallback(async () => {
    setLoadingLive(true);
    try {
      const res = await fetch('/api/prod/status', { cache: 'no-store' });
      if (res.ok) {
        const json = await res.json();
        if (json?.ok && json?.data) {
          const data = json.data as LiveProdStatus;
          setLiveStatus(data);
          // Expand the first project by default so user sees its dedicated webhooks cleanly
          if (data.projects?.length > 0) {
            setExpandedProjects((prev) =>
              Object.keys(prev).length > 0 ? prev : { [data.projects[0].id]: true }
            );
          }
        }
      }
      await refreshProdStatus();
    } finally {
      setLoadingLive(false);
    }
  }, [refreshProdStatus]);

  useEffect(() => {
    if (state.appMode === 'prod') {
      fetchLiveStatus();
    }
  }, [state.appMode, fetchLiveStatus]);

  const copyText = (id: string, value: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(value).catch(() => {});
    }
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const toggleProjectExpand = (id: string) => {
    setExpandedProjects((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const generateVaultKey = async (kind: ClientSecretKind) => {
    setVaultGenKind(kind);
    setVaultGenBusy(true);
    try {
      let generated = '';
      try {
        const res = await fetch('/api/prod/secrets/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind }),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && json?.ok && typeof json.data?.secret === 'string') {
          generated = json.data.secret;
        }
      } catch {
        // fallback to Web Crypto CSPRNG below
      }
      if (!generated) generated = generateClientRandomSecret(kind);
      setVaultGenValue(generated);
    } finally {
      setVaultGenBusy(false);
    }
  };

  const revealOrToggleWebhookSecret = async (projectId: string, kind: 'github' | 'jira') => {
    const key = `${projectId}:${kind}`;
    if (revealedSecrets[key]) {
      setRevealedSecrets((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      return;
    }
    setSecretActionKey(`reveal:${key}`);
    try {
      const res = await fetch(`/api/prod/projects/${encodeURIComponent(projectId)}/secrets/reveal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.ok && typeof json.data?.secret === 'string') {
        setRevealedSecrets((prev) => ({ ...prev, [key]: json.data.secret }));
      }
    } finally {
      setSecretActionKey(null);
    }
  };

  const copyWebhookSecret = async (copyId: string, projectId: string, kind: 'github' | 'jira') => {
    const key = `${projectId}:${kind}`;
    if (revealedSecrets[key]) {
      copyText(copyId, revealedSecrets[key]);
      return;
    }
    setSecretActionKey(`copy:${key}`);
    try {
      const res = await fetch(`/api/prod/projects/${encodeURIComponent(projectId)}/secrets/reveal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.ok && typeof json.data?.secret === 'string') {
        setRevealedSecrets((prev) => ({ ...prev, [key]: json.data.secret }));
        copyText(copyId, json.data.secret);
      }
    } finally {
      setSecretActionKey(null);
    }
  };

  const rotateProjectWebhookSecretAction = async (projectId: string, kind: 'github' | 'jira') => {
    const key = `${projectId}:${kind}`;
    setSecretActionKey(`rotate:${key}`);
    try {
      const res = await fetch(`/api/prod/projects/${encodeURIComponent(projectId)}/secrets/rotate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.ok && typeof json.data?.secret === 'string') {
        setRevealedSecrets((prev) => ({ ...prev, [key]: json.data.secret }));
        await fetchLiveStatus();
      }
    } finally {
      setSecretActionKey(null);
    }
  };

  const startEditProject = (proj: LiveProjectSummary) => {
    setEditingProjectId(proj.id);
    setEditError(null);
    setEditForm(buildCredentialsDraftFromSaved(proj.integrationConfig, '', proj.projectKey));
    setExpandedProjects((prev) => ({ ...prev, [proj.id]: true }));
  };

  const saveEditProject = async (projectId: string) => {
    setSavingEdit(true);
    setEditError(null);
    try {
      const aiPayload = buildAiPayloadFromDraft(editForm, true);
      const editUrlInfo = detectGitlabUrlInfo(editForm.githubRepo);
      const effectiveProvider =
        editForm.gitProvider === 'gitlab' || editUrlInfo.isGitlab ? 'gitlab' : 'github';
      const payload: Partial<ProjectIntegrationConfig> = {
        gitProvider: effectiveProvider,
        gitlabBaseUrl:
          effectiveProvider === 'gitlab'
            ? resolveFrontendGitlabBaseUrl(editForm.gitlabBaseUrl, editForm.githubRepo)
            : '',
        githubRepo: editForm.githubRepo?.trim() || '',
        jiraSiteUrl: editForm.jiraSiteUrl?.trim() || '',
        jiraProjectKey: editForm.jiraProjectKey?.trim() || '',
        jiraEmail: editForm.jiraEmail?.trim() || '',
        ...aiPayload,
        ...(editForm.githubToken?.trim() ? { githubToken: editForm.githubToken.trim() } : {}),
        ...(editForm.clearGithubToken ? { clearGithubToken: true } : {}),
        ...(editForm.githubWebhookSecret?.trim()
          ? { githubWebhookSecret: editForm.githubWebhookSecret.trim() }
          : {}),
        ...(editForm.rotateGithubWebhookSecret ? { rotateGithubWebhookSecret: true } : {}),
        ...(editForm.jiraApiToken?.trim() ? { jiraApiToken: editForm.jiraApiToken.trim() } : {}),
        ...(editForm.clearJiraApiToken ? { clearJiraApiToken: true } : {}),
        ...(editForm.jiraWebhookSecret?.trim()
          ? { jiraWebhookSecret: editForm.jiraWebhookSecret.trim() }
          : {}),
        ...(editForm.rotateJiraWebhookSecret ? { rotateJiraWebhookSecret: true } : {}),
      };

      const res = await fetch(`/api/prod/projects/${encodeURIComponent(projectId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ integrationConfig: payload }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.ok) {
        setEditingProjectId(null);
        await fetchLiveStatus();
      } else {
        setEditError(json?.error?.message || `Failed to save changes (HTTP ${res.status}).`);
      }
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Network error updating project config.');
    } finally {
      setSavingEdit(false);
    }
  };

  // =========================================================================
  // PRODUCTION MODE — Shared Infra + Per-Project Expandable Integrations & Webhooks
  // =========================================================================
  if (state.appMode === 'prod') {
    const origin =
      typeof window !== 'undefined' && window.location.origin
        ? window.location.origin
        : 'https://msp-ai-workspace.onrender.com';

    const live = liveStatus?.liveIntegrations;
    const db = liveStatus?.database;
    const prodProjects = liveStatus?.projects ?? [];

    return (
      <div className="space-y-6">
        {/* Clean Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-extrabold tracking-tight text-ink-900">
              Integrations &amp; Per-Project Webhooks
            </h1>
            <p className="text-xs text-ink-500">
              Configure a dedicated GitHub repository, Jira site, and per-project Webhook URL and secret for each project.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href="/projects"
              className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-neutral-800"
            >
              <Plus className="h-3.5 w-3.5" /> Add Project
            </Link>
            <button
              type="button"
              onClick={fetchLiveStatus}
              disabled={loadingLive}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-ink-700 hover:bg-surface-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingLive ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {/* Section 1: Shared Platform Infrastructure (Compact 2-Column) */}
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white p-4 shadow-card">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
                <Database className="h-4 w-4" />
              </div>
              <div>
                <div className="flex items-center text-sm font-extrabold text-ink-900">
                  PostgreSQL 16 Database
                  <InfoTooltip
                    title="PostgreSQL 16 Persistence"
                    description="Stores all live projects, tickets, JSON agent contracts, execution runs, human approvals, and immutable audit logs. Zero dummy data is used in Production Mode."
                  />
                </div>
                <div className="text-[11px] text-ink-500">
                  {liveStatus?.counts.projects ?? 0} project(s) · {liveStatus?.counts.tickets ?? 0} live ticket(s)
                </div>
              </div>
            </div>
            <span
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                db?.connected
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-amber-200 bg-amber-50 text-amber-800'
              }`}
            >
              <CheckCircle2 className="h-3 w-3" />
              {db?.connected ? `Connected (${db.latencyMs ?? 0}ms)` : loadingLive ? 'Checking...' : 'Not Connected'}
            </span>
          </div>

          <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white p-4 shadow-card">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
                <Bot className="h-4 w-4" />
              </div>
              <div>
                <div className="flex items-center text-sm font-extrabold text-ink-900">
                  AI Engine · {live?.aiConfigured ? live.aiProvider.toUpperCase() : 'NOT CONFIGURED'}
                  <InfoTooltip
                    title="Active LLM Engine & Budget Hard-Stop"
                    description="The live AI provider (Gemini, Groq, or Anthropic) powering Agents A1–A4. When Budget Hard-Stop is ON, agent execution automatically halts if monthly spend reaches your configured cap."
                    example="AI_PROVIDER=gemini | MONTHLY_BUDGET_USD=100"
                  />
                </div>
                <div className="font-mono text-[11px] text-ink-500">
                  {live?.aiConfigured
                    ? `${live.aiModel} · Budget Hard-Stop ON`
                    : 'Set AI_PROVIDER & API key in environment'}
                </div>
              </div>
            </div>
            <span
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                live?.aiConfigured
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-amber-200 bg-amber-50 text-amber-800'
              }`}
            >
              <ShieldCheck className="h-3 w-3" />
              {live?.aiConfigured ? 'Live Connected' : 'Not Configured'}
            </span>
          </div>
        </div>

        {/* Section 1.5: Cryptographic Security Vault & Random Secret Key Generator */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-card">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-sm font-extrabold text-ink-900">
                <Lock className="h-4 w-4 text-emerald-600" />
                <span>Encryption Vault ({liveStatus?.security?.encryptionAlgorithm ?? 'AES-256-GCM'}) &amp; Random Secret Key Setup</span>
                <InfoTooltip
                  title="Per-Project AES-256-GCM Vault & CSPRNG Generator"
                  description="All per-project GitHub PATs, Jira API tokens, AI keys, and webhook HMAC secrets are encrypted at rest using AES-256-GCM. Set MSP_ENCRYPTION_KEY (32-byte random hex) in .env / Render so secrets survive restarts across deployments."
                />
              </div>
              <p className="text-[11px] text-ink-600">
                Vault Key Source:{' '}
                <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono font-bold text-ink-900">
                  {liveStatus?.security?.encryptionSource === 'MSP_ENCRYPTION_KEY'
                    ? 'MSP_ENCRYPTION_KEY (Dedicated 256-bit Master Key)'
                    : liveStatus?.security?.encryptionSource === 'MSP_API_KEY'
                    ? 'Derived from MSP_API_KEY (Add dedicated MSP_ENCRYPTION_KEY for rotation safety)'
                    : 'Ephemeral Process Key (Set MSP_ENCRYPTION_KEY in .env so DB secrets persist across restarts)'}
                </code>
              </p>
              {liveStatus?.security?.usingWeakDefaultKey && (
                <div className="mt-1 inline-flex items-center gap-1.5 rounded border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-800">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  Placeholder encryption/API key detected — generate a fresh CSPRNG random key below and set it in `.env` / Render!
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <button
                type="button"
                disabled={vaultGenBusy}
                onClick={() => generateVaultKey('enc')}
                className="inline-flex items-center gap-1 rounded-lg bg-neutral-900 px-2.5 py-1.5 font-bold text-white hover:bg-neutral-800 disabled:opacity-50"
              >
                <Dices className="h-3.5 w-3.5" />
                Generate Vault Master Key
              </button>
              <button
                type="button"
                disabled={vaultGenBusy}
                onClick={() => generateVaultKey('api')}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-bold text-ink-800 hover:bg-surface-50 disabled:opacity-50"
              >
                <KeyRound className="h-3.5 w-3.5 text-blue-600" />
                Generate API Key
              </button>
              <button
                type="button"
                disabled={vaultGenBusy}
                onClick={() => generateVaultKey('gh')}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-bold text-ink-800 hover:bg-surface-50 disabled:opacity-50"
              >
                <Webhook className="h-3.5 w-3.5 text-emerald-600" />
                Random Webhook Secret
              </button>
            </div>
          </div>

          {vaultGenValue && (
            <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-emerald-950">
                  Fresh CSPRNG Random{' '}
                  {vaultGenKind === 'enc'
                    ? 'MSP_ENCRYPTION_KEY (256-bit hex)'
                    : vaultGenKind === 'api'
                    ? 'MSP_API_KEY (256-bit bearer secret)'
                    : 'Webhook HMAC-SHA256 Secret'}
                  :
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => copyText('vault-gen-raw', vaultGenValue)}
                    className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-white px-2 py-0.5 text-[11px] font-bold text-emerald-900 hover:bg-emerald-100"
                  >
                    {copiedId === 'vault-gen-raw' ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-600" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" /> Copy Secret
                      </>
                    )}
                  </button>
                  {(vaultGenKind === 'enc' || vaultGenKind === 'api') && (
                    <button
                      type="button"
                      onClick={() =>
                        copyText(
                          'vault-gen-env',
                          `${vaultGenKind === 'enc' ? 'MSP_ENCRYPTION_KEY' : 'MSP_API_KEY'}=${vaultGenValue}`
                        )
                      }
                      className="inline-flex items-center gap-1 rounded bg-emerald-700 px-2 py-0.5 text-[11px] font-bold text-white hover:bg-emerald-800"
                    >
                      {copiedId === 'vault-gen-env' ? 'Copied .env line!' : 'Copy .env Line'}
                    </button>
                  )}
                </div>
              </div>
              <div className="mt-1.5 break-all rounded border border-emerald-200 bg-white px-2.5 py-1.5 font-mono text-[11px] text-ink-900">
                {vaultGenValue}
              </div>
              <p className="mt-1 text-[10px] text-emerald-900">
                Hint: Server API generated &amp; returned this key once in memory without storing it. Paste vault keys into `.env` or your Render / Kubernetes secret store.
              </p>
            </div>
          )}
        </div>

        {/* Section 2: Per-Project Expandable Integrations & Dedicated Webhooks */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-extrabold text-ink-900">
                Per-Project Integrations, Tokens &amp; Dedicated Webhooks ({prodProjects.length})
              </h2>
              <p className="text-[11px] text-ink-500">
                Expand any project to configure isolated GitHub PATs, Jira tokens, AI keys, and on-demand webhook reveal/rotation.
              </p>
            </div>
            {prodProjects.length > 1 && (
              <div className="flex items-center gap-2 text-[11px] font-semibold">
                <button
                  type="button"
                  onClick={() =>
                    setExpandedProjects(
                      Object.fromEntries(prodProjects.map((p) => [p.id, true]))
                    )
                  }
                  className="text-blue-700 hover:underline"
                >
                  Expand All
                </button>
                <span className="text-slate-300">|</span>
                <button
                  type="button"
                  onClick={() => setExpandedProjects({})}
                  className="text-ink-600 hover:underline"
                >
                  Collapse All
                </button>
              </div>
            )}
          </div>

          {prodProjects.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center">
              <FolderGit2 className="mx-auto h-7 w-7 text-slate-400" />
              <p className="mt-2 text-xs font-semibold text-ink-700">
                No production projects yet. Create a project to configure isolated tokens and dedicated GitHub &amp; Jira webhooks.
              </p>
              <Link
                href="/projects"
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-neutral-800"
              >
                <Plus className="h-3.5 w-3.5" /> Add First Project
              </Link>
            </div>
          ) : (
            <div className="space-y-3">
              {prodProjects.map((proj) => {
                const isOpen = Boolean(expandedProjects[proj.id]);
                const isEditing = editingProjectId === proj.id;
                const cfg = proj.integrationConfig;
                const isGitlabProj = cfg.gitProvider === 'gitlab';
                const ghUrl = isGitlabProj
                  ? `${origin}/api/webhooks/gitlab?project=${encodeURIComponent(proj.projectKey)}`
                  : `${origin}/api/webhooks/github?project=${encodeURIComponent(proj.projectKey)}`;
                const jiraUrl = `${origin}/api/webhooks/jira?project=${encodeURIComponent(proj.projectKey)}`;
                const ghSecretKey = `${proj.id}:github`;
                const jiraSecretKey = `${proj.id}:jira`;
                const revealedGh = revealedSecrets[ghSecretKey];
                const revealedJira = revealedSecrets[jiraSecretKey];

                return (
                  <div
                    key={proj.id}
                    className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card"
                  >
                    {/* Accordion Header */}
                    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 hover:bg-surface-50/70">
                      <button
                        type="button"
                        onClick={() => toggleProjectExpand(proj.id)}
                        className="flex flex-1 items-center gap-3 text-left"
                      >
                        {isOpen ? (
                          <ChevronDown className="h-4 w-4 shrink-0 text-ink-500" />
                        ) : (
                          <ChevronRight className="h-4 w-4 shrink-0 text-ink-500" />
                        )}
                        <span className="rounded bg-ink-900 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-400">
                          {proj.projectKey}
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-extrabold text-ink-900">
                              {proj.name}
                            </span>
                            {isGitlabProj && (
                              <span className="rounded bg-orange-100 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-orange-800">
                                GitLab
                              </span>
                            )}
                          </div>
                          <div className="truncate font-mono text-[11px] text-ink-500">
                            {cfg.githubRepo || 'No repo set'} · {cfg.jiraSiteUrl || 'Global Jira / Not set'}
                          </div>
                        </div>
                      </button>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {cfg.hasGithubToken && (
                          <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[10px] font-bold text-ink-700">
                            <Lock className="h-2.5 w-2.5 text-emerald-600" />
                            {isGitlabProj ? 'GL Token' : 'GH PAT'} {cfg.githubTokenMask || ''}
                          </span>
                        )}
                        {cfg.hasJiraApiToken && (
                          <span className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 font-mono text-[10px] font-bold text-blue-800">
                            <Lock className="h-2.5 w-2.5" />
                            Jira Key {cfg.jiraApiTokenMask || ''}
                          </span>
                        )}
                        {(cfg.hasAiApiKey || (cfg.aiApiKeys?.length ?? 0) > 0) && (
                          <span className="inline-flex items-center gap-1 rounded-md border border-purple-200 bg-purple-50 px-2 py-0.5 font-mono text-[10px] font-bold text-purple-800">
                            <KeyRound className="h-2.5 w-2.5" />
                            AI {cfg.aiProvider?.toUpperCase()}
                            {(cfg.aiApiKeys?.length ?? 0) > 1
                              ? ` · ${cfg.aiApiKeys?.length} keys`
                              : ''}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                          <Webhook className="h-3 w-3" /> Isolated Webhooks
                        </span>
                        <button
                          type="button"
                          onClick={() => startEditProject(proj)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold text-ink-700 hover:bg-surface-50"
                        >
                          <Pencil className="h-3 w-3" /> Edit Keys &amp; Config
                        </button>
                      </div>
                    </div>

                    {/* Accordion Expanded Body */}
                    {isOpen && (
                      <div className="border-t border-slate-100 bg-surface-50/40 p-4">
                        {isEditing ? (
                          <div className="space-y-3 rounded-lg border border-blue-200 bg-white p-4 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="font-bold text-ink-900">
                                Edit Dedicated Keys, Tokens &amp; Integrations for {proj.projectKey}
                              </div>
                              <span className="font-mono text-[10px] text-emerald-700">
                                AES-256-GCM Encrypted at Rest
                              </span>
                            </div>
                            {editError && (
                              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
                                {editError}
                              </div>
                            )}
                            <ProjectCredentialsFields
                              draft={editForm}
                              onChange={(patch) => setEditForm((f) => ({ ...f, ...patch }))}
                              savedConfig={cfg}
                              projectId={proj.id}
                              projectKey={proj.projectKey}
                              isProd
                            />
                            <div className="flex justify-end gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingProjectId(null);
                                  setEditError(null);
                                }}
                                className="rounded-lg border border-slate-300 px-3 py-1.5 font-semibold"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={savingEdit}
                                onClick={() => saveEditProject(proj.id)}
                                className="inline-flex items-center gap-1 rounded-lg bg-neutral-900 px-3.5 py-1.5 font-bold text-white hover:bg-neutral-800 disabled:opacity-50"
                              >
                                <Save className="h-3.5 w-3.5" />
                                {savingEdit ? 'Encrypting & Saving...' : 'Save Encrypted Config'}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="grid gap-4 md:grid-cols-2">
                            {/* GitHub Webhook Card for this Project */}
                            <div className="rounded-lg border border-slate-200 bg-white p-3.5 text-xs">
                              <div className="flex items-center justify-between">
                                <span className="inline-flex items-center gap-1.5 font-bold text-ink-900">
                                  <GitBranch className="h-3.5 w-3.5 text-emerald-600" />
                                  GitHub Webhook ({proj.projectKey})
                                  <InfoTooltip
                                    title="Per-Project GitHub Webhook"
                                    description="Add this Payload URL & Secret in GitHub Repo → Settings → Webhooks (Content type: application/json). Enable Pull Requests, Pushes, and Check Suites so MSP tracks CI and PR events live."
                                  />
                                </span>
                                <span className="inline-flex items-center font-mono text-[10px] font-semibold text-emerald-700">
                                  HMAC-SHA256
                                  <InfoTooltip
                                    title="HMAC-SHA256 Verification"
                                    description="Every GitHub webhook request is verified against X-Hub-Signature-256 using this project's secret before being accepted."
                                    side="left"
                                  />
                                </span>
                              </div>
                              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-600">
                                <span>
                                  Repo: <span className="font-mono font-bold text-ink-900">{cfg.githubRepo || 'Not configured'}</span>
                                </span>
                                <span className="font-mono text-[10px] text-ink-500">
                                  {cfg.hasGithubToken ? `Project PAT (${cfg.githubTokenMask || 'Encrypted'})` : 'Using Global GITHUB_TOKEN'}
                                </span>
                              </div>

                              <div className="mt-2.5 rounded border border-slate-200 bg-surface-50 p-2">
                                <div className="flex items-center justify-between">
                                  <span className="inline-flex items-center text-[10px] font-bold uppercase text-ink-500">
                                    Payload URL
                                    <InfoTooltip
                                      title="GitHub Payload URL"
                                      description="Copy and paste this URL into your GitHub repository webhook settings. The ?project= query isolates events strictly to this project."
                                    />
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => copyText(`${proj.id}-gh-url`, ghUrl)}
                                    className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-700 hover:underline"
                                  >
                                    {copiedId === `${proj.id}-gh-url` ? (
                                      <><Check className="h-3 w-3 text-emerald-600" /> Copied</>
                                    ) : (
                                      <><Copy className="h-3 w-3" /> Copy</>
                                    )}
                                  </button>
                                </div>
                                <div className="mt-0.5 break-all font-mono text-[11px] text-blue-700">{ghUrl}</div>
                              </div>

                              <div className="mt-2 rounded border border-slate-200 bg-surface-50 p-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="inline-flex items-center text-[10px] font-bold uppercase text-ink-500">
                                    Webhook Secret
                                    <InfoTooltip
                                      title="Audited On-Demand Secret Reveal"
                                      description="Encrypted at rest. Clicking Reveal or Copy decrypts the HMAC secret on demand and logs an audit event. Rotate generates a new random secret immediately."
                                    />
                                  </span>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      data-testid={`reveal-gh-secret-${proj.projectKey}`}
                                      disabled={secretActionKey !== null}
                                      onClick={() => revealOrToggleWebhookSecret(proj.id, 'github')}
                                      className="inline-flex items-center gap-1 text-[10px] font-semibold text-ink-600 hover:text-ink-900 disabled:opacity-50"
                                      aria-label={
                                        revealedGh
                                          ? 'Hide GitHub webhook secret'
                                          : 'Reveal GitHub webhook secret'
                                      }
                                    >
                                      {revealedGh ? (
                                        <>
                                          <EyeOff className="h-3 w-3" /> Hide
                                        </>
                                      ) : (
                                        <>
                                          <Eye className="h-3 w-3" /> Reveal
                                        </>
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={secretActionKey !== null}
                                      onClick={() => copyWebhookSecret(`${proj.id}-gh-sec`, proj.id, 'github')}
                                      className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-700 hover:underline disabled:opacity-50"
                                    >
                                      {copiedId === `${proj.id}-gh-sec` ? (
                                        <><Check className="h-3 w-3 text-emerald-600" /> Copied</>
                                      ) : (
                                        <><Copy className="h-3 w-3" /> Copy</>
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      data-testid={`rotate-gh-secret-${proj.projectKey}`}
                                      disabled={secretActionKey !== null}
                                      onClick={() => rotateProjectWebhookSecretAction(proj.id, 'github')}
                                      className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 hover:underline disabled:opacity-50"
                                    >
                                      <Dices className="h-3 w-3" /> Rotate
                                    </button>
                                  </div>
                                </div>
                                <div className="mt-0.5 break-all font-mono text-[11px] text-ink-800">
                                  {revealedGh
                                    ? revealedGh
                                    : cfg.hasGithubWebhookSecret
                                    ? `${cfg.githubWebhookSecretMask || '••••••••••••'} (AES-256-GCM Encrypted)`
                                    : 'Global GITHUB_WEBHOOK_SECRET fallback'}
                                </div>
                              </div>
                            </div>

                            {/* Jira Webhook Card for this Project */}
                            <div className="rounded-lg border border-slate-200 bg-white p-3.5 text-xs">
                              <div className="flex items-center justify-between">
                                <span className="inline-flex items-center gap-1.5 font-bold text-ink-900">
                                  <Ticket className="h-3.5 w-3.5 text-blue-600" />
                                  {proj.ticketSystem} Webhook ({proj.projectKey})
                                  <InfoTooltip
                                    title="Per-Project Jira Webhook"
                                    description="Configure in Jira Settings → System → WebHooks. Whenever an issue in this Jira project is created or updated, Jira sends it here and MSP automatically imports it into PostgreSQL."
                                  />
                                </span>
                                <span className="inline-flex items-center font-mono text-[10px] font-semibold text-blue-700">
                                  JQL: project = {cfg.jiraProjectKey || proj.projectKey}
                                  <InfoTooltip
                                    title="Jira JQL Filter"
                                    description="Paste this JQL filter into your Jira Webhook configuration so only issues belonging to this exact Jira project trigger this endpoint."
                                    example={`project = ${cfg.jiraProjectKey || proj.projectKey}`}
                                    side="left"
                                  />
                                </span>
                              </div>
                              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-600">
                                <span>
                                  Site: <span className="font-mono font-bold text-ink-900">{cfg.jiraSiteUrl || 'Global Jira Site'}</span>
                                </span>
                                <span className="font-mono text-[10px] text-ink-500">
                                  {cfg.hasJiraApiToken ? `Project Token (${cfg.jiraApiTokenMask || 'Encrypted'})` : 'Global JIRA_API_TOKEN'}
                                </span>
                              </div>

                              <div className="mt-2.5 rounded border border-slate-200 bg-surface-50 p-2">
                                <div className="flex items-center justify-between">
                                  <span className="inline-flex items-center text-[10px] font-bold uppercase text-ink-500">
                                    Webhook URL
                                    <InfoTooltip
                                      title="Jira Webhook Endpoint"
                                      description="Paste this URL into Jira Cloud WebHooks (select Issue Created & Issue Updated events). The ?project= parameter routes tickets directly to this project."
                                    />
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => copyText(`${proj.id}-jira-url`, jiraUrl)}
                                    className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-700 hover:underline"
                                  >
                                    {copiedId === `${proj.id}-jira-url` ? (
                                      <><Check className="h-3 w-3 text-emerald-600" /> Copied</>
                                    ) : (
                                      <><Copy className="h-3 w-3" /> Copy</>
                                    )}
                                  </button>
                                </div>
                                <div className="mt-0.5 break-all font-mono text-[11px] text-blue-700">{jiraUrl}</div>
                              </div>

                              <div className="mt-2 rounded border border-slate-200 bg-surface-50 p-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="inline-flex items-center text-[10px] font-bold uppercase text-ink-500">
                                    Webhook Secret
                                    <InfoTooltip
                                      title="Audited Jira Secret Reveal"
                                      description="Include this secret in your Jira webhook X-Jira-Signature header verification. Click Reveal to decrypt or Rotate to generate a fresh random secret."
                                    />
                                  </span>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      data-testid={`reveal-jira-secret-${proj.projectKey}`}
                                      disabled={secretActionKey !== null}
                                      onClick={() => revealOrToggleWebhookSecret(proj.id, 'jira')}
                                      className="inline-flex items-center gap-1 text-[10px] font-semibold text-ink-600 hover:text-ink-900 disabled:opacity-50"
                                      aria-label={
                                        revealedJira
                                          ? 'Hide Jira webhook secret'
                                          : 'Reveal Jira webhook secret'
                                      }
                                    >
                                      {revealedJira ? (
                                        <>
                                          <EyeOff className="h-3 w-3" /> Hide
                                        </>
                                      ) : (
                                        <>
                                          <Eye className="h-3 w-3" /> Reveal
                                        </>
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={secretActionKey !== null}
                                      onClick={() => copyWebhookSecret(`${proj.id}-jira-sec`, proj.id, 'jira')}
                                      className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-700 hover:underline disabled:opacity-50"
                                    >
                                      {copiedId === `${proj.id}-jira-sec` ? (
                                        <><Check className="h-3 w-3 text-emerald-600" /> Copied</>
                                      ) : (
                                        <><Copy className="h-3 w-3" /> Copy</>
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      data-testid={`rotate-jira-secret-${proj.projectKey}`}
                                      disabled={secretActionKey !== null}
                                      onClick={() => rotateProjectWebhookSecretAction(proj.id, 'jira')}
                                      className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-700 hover:underline disabled:opacity-50"
                                    >
                                      <Dices className="h-3 w-3" /> Rotate
                                    </button>
                                  </div>
                                </div>
                                <div className="mt-0.5 break-all font-mono text-[11px] text-ink-800">
                                  {revealedJira
                                    ? revealedJira
                                    : cfg.hasJiraWebhookSecret
                                    ? `${cfg.jiraWebhookSecretMask || '••••••••••••'} (AES-256-GCM Encrypted)`
                                    : 'Global JIRA_WEBHOOK_SECRET fallback'}
                                </div>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Section 3: Collapsible Live Webhook Activity Feed */}
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
          <button
            type="button"
            onClick={() => setActivityExpanded((v) => !v)}
            className="flex w-full items-center justify-between px-5 py-3.5 text-left hover:bg-surface-50/70"
          >
            <div className="flex items-center gap-2">
              {activityExpanded ? (
                <ChevronDown className="h-4 w-4 text-ink-500" />
              ) : (
                <ChevronRight className="h-4 w-4 text-ink-500" />
              )}
              <span className="text-sm font-extrabold text-ink-900">
                Recent Live Webhook &amp; System Activity
              </span>
            </div>
            <span className="font-mono text-[11px] font-semibold text-ink-500">
              {liveStatus?.events.length ?? 0} event(s)
            </span>
          </button>

          {activityExpanded && (
            <div className="border-t border-slate-100 px-5 pb-4">
              {!liveStatus || liveStatus.events.length === 0 ? (
                <p className="py-5 text-center text-xs text-ink-500">
                  No webhook events yet. Trigger a GitHub push/PR or create a Jira ticket to see live events.
                </p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {liveStatus.events.slice(0, 10).map((ev) => (
                    <div key={ev.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                            ev.level === 'SUCCESS'
                              ? 'bg-emerald-50 text-emerald-700'
                              : ev.level === 'BLOCKED' || ev.level === 'ERROR'
                              ? 'bg-red-50 text-red-700'
                              : 'bg-blue-50 text-blue-700'
                          }`}
                        >
                          {ev.level}
                        </span>
                        {ev.ticketKey && (
                          <span className="rounded bg-ink-900 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-400">
                            {ev.ticketKey}
                          </span>
                        )}
                        <span className="text-ink-800">{ev.summary}</span>
                      </div>
                      <span className="font-mono text-[11px] text-ink-500">
                        {formatDateTime(ev.createdAt)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // DEMO MODE — Unchanged interactive simulator
  // =========================================================================
  const categories = ['ALL', 'Ticket System', 'Git Host', 'Notifications', 'AI Runtime', 'Security & Storage'];
  const items = state.integrations.filter(
    (item) => categoryFilter === 'ALL' || item.category === categoryFilter
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-ink-900">
            Integrations, Webhooks &amp; Adapter Registry
          </h1>
          <p className="text-xs text-ink-500">
            Test live simulated Jira/GitHub/Slack webhooks below, inspect connection states, and view production <code>TicketAdapter</code> / <code>GitAdapter</code> interfaces.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-900">
          <ShieldCheck className="h-4 w-4 text-amber-600" /> No Real External Credentials Stored
        </span>
      </div>

      <WebhookSimulator />

      <div className="flex flex-wrap gap-1.5">
        {categories.map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setCategoryFilter(cat)}
            className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
              categoryFilter === cat
                ? 'bg-ink-900 text-white'
                : 'border border-slate-200 bg-white text-ink-600 hover:bg-surface-50'
            }`}
          >
            {cat}
          </button>
        ))}
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {items.map((item) => {
          const isConnected = item.connectionState === 'Connected (demo)';
          return (
            <div
              key={item.id}
              className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 shadow-card"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-surface-100 text-ink-700">
                      <Plug className="h-4 w-4" />
                    </div>
                    <div>
                      <h2 className="text-sm font-extrabold text-ink-900">{item.name}</h2>
                      <span className="text-[11px] font-medium text-ink-500">{item.category}</span>
                    </div>
                  </div>
                  <StatusPill state={item.connectionState} />
                </div>

                <p className="mt-3 text-xs leading-relaxed text-ink-600">{item.description}</p>

                <div className="mt-3 rounded-lg border border-slate-100 bg-surface-50 p-2.5 text-[11px]">
                  <div className="flex items-center justify-between">
                    <span className="text-ink-500">Adapter Interface</span>
                    <span className="font-mono font-bold text-blue-700">{item.adapterInterface}</span>
                  </div>
                  <div className="mt-1 flex items-center justify-between">
                    <span className="text-ink-500">Webhook Health</span>
                    <span className="font-semibold text-ink-800">{item.webhookHealth}</span>
                  </div>
                  <div className="mt-1 flex items-center justify-between">
                    <span className="text-ink-500">Last Sync</span>
                    <span className="font-mono text-ink-700">
                      {item.lastSyncAt === 'Never' ? 'Never' : formatDateTime(item.lastSyncAt)}
                    </span>
                  </div>
                </div>

                {item.errorMessage && (
                  <div className="mt-2.5 flex items-start gap-1.5 rounded-lg border border-red-200 bg-red-50 p-2.5 text-[11px] text-red-800">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" />
                    <span>{item.errorMessage}</span>
                  </div>
                )}

                <div className="mt-3">
                  <div className="text-[11px] font-bold text-ink-700">Scoped Permissions (Least Privilege)</div>
                  <ul className="mt-1 space-y-1 text-[11px] text-ink-600">
                    {item.permissions.map((perm) => (
                      <li key={perm} className="flex items-center gap-1.5">
                        {item.configValid ? (
                          <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-600" />
                        ) : (
                          <XCircle className="h-3 w-3 shrink-0 text-slate-400" />
                        )}
                        <span>{perm}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                {isConnected ? (
                  <>
                    <button
                      type="button"
                      onClick={() => toggleIntegration(item.id, 'Not connected')}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-ink-700 hover:bg-surface-50"
                    >
                      Disconnect (Demo)
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleIntegration(item.id, 'Connection error')}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] font-bold text-red-700 hover:bg-red-100"
                    >
                      <RefreshCw className="h-3 w-3" /> Sim Outage
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => toggleIntegration(item.id, 'Connected (demo)')}
                    className="rounded-lg bg-amber-400 px-3.5 py-1.5 text-xs font-bold text-ink-900 hover:bg-amber-500"
                  >
                    Connect (Demo Mode)
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function StatusPill({ state }: { state: IntegrationConnectionState }) {
  const styles: Record<IntegrationConnectionState, string> = {
    Connected: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    'Connected (demo)': 'bg-emerald-50 text-emerald-700 border-emerald-200',
    'Not connected': 'bg-slate-100 text-slate-600 border-slate-200',
    'Authentication required': 'bg-amber-50 text-amber-800 border-amber-200',
    'Connection expired': 'bg-orange-50 text-orange-800 border-orange-200',
    'Connection error': 'bg-red-50 text-red-700 border-red-200',
  };
  return (
    <span className={`shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-bold ${styles[state]}`}>
      {state}
    </span>
  );
}
