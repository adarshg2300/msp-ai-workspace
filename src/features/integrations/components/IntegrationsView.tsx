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
  Eye,
  EyeOff,
  FolderGit2,
  GitBranch,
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
import { WebhookSimulator } from '@/components/integrations/WebhookSimulator';
import { InfoTooltip } from '@/components/shared/InfoTooltip';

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
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, boolean>>({});

  // Inline per-project integration editing
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<Partial<ProjectIntegrationConfig>>({});
  const [savingEdit, setSavingEdit] = useState(false);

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

  const startEditProject = (proj: LiveProjectSummary) => {
    setEditingProjectId(proj.id);
    setEditForm({ ...proj.integrationConfig });
    setExpandedProjects((prev) => ({ ...prev, [proj.id]: true }));
  };

  const saveEditProject = async (projectId: string) => {
    setSavingEdit(true);
    try {
      const res = await fetch(`/api/prod/projects/${encodeURIComponent(projectId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ integrationConfig: editForm }),
      });
      if (res.ok) {
        setEditingProjectId(null);
        await fetchLiveStatus();
      }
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
              Har project ka apna alag GitHub repo, Jira site, aur dedicated Webhook URL + secret configure kar sakte ho.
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

        {/* Section 2: Per-Project Expandable Integrations & Dedicated Webhooks */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-extrabold text-ink-900">
                Per-Project Integrations &amp; Dedicated Webhooks ({prodProjects.length})
              </h2>
              <p className="text-[11px] text-ink-500">
                Click any project row to expand its dedicated GitHub/Jira webhook URLs, secrets, and settings.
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
                No production projects yet. Create a project to generate its dedicated GitHub &amp; Jira webhooks.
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
                const ghUrl = `${origin}/api/webhooks/github?project=${encodeURIComponent(proj.projectKey)}`;
                const jiraUrl = `${origin}/api/webhooks/jira?project=${encodeURIComponent(proj.projectKey)}`;
                const ghSecretKey = `${proj.id}-gh`;
                const jiraSecretKey = `${proj.id}-jira`;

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
                          <div className="truncate text-sm font-extrabold text-ink-900">
                            {proj.name}
                          </div>
                          <div className="truncate font-mono text-[11px] text-ink-500">
                            {cfg.githubRepo || 'No repo set'} · {cfg.jiraSiteUrl || 'No Jira URL set'}
                          </div>
                        </div>
                      </button>

                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                          <Webhook className="h-3 w-3" /> Isolated Webhooks
                        </span>
                        <button
                          type="button"
                          onClick={() => startEditProject(proj)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold text-ink-700 hover:bg-surface-50"
                        >
                          <Pencil className="h-3 w-3" /> Edit
                        </button>
                      </div>
                    </div>

                    {/* Accordion Expanded Body */}
                    {isOpen && (
                      <div className="border-t border-slate-100 bg-surface-50/40 p-4">
                        {isEditing ? (
                          <div className="space-y-3 rounded-lg border border-blue-200 bg-white p-4 text-xs">
                            <div className="font-bold text-ink-900">
                              Edit Dedicated Integrations for {proj.projectKey}
                            </div>
                            <div className="grid gap-3 md:grid-cols-2">
                              <div>
                                <label className="flex items-center font-semibold text-ink-700">
                                  GitHub Repository (owner/repo)
                                  <InfoTooltip
                                    title="GitHub Repository Slug"
                                    description="Owner and repo name on GitHub where A2 creates branches and Draft PRs."
                                    example="your-org/your-repo"
                                  />
                                </label>
                                <input
                                  type="text"
                                  value={editForm.githubRepo ?? ''}
                                  onChange={(e) =>
                                    setEditForm((f) => ({ ...f, githubRepo: e.target.value }))
                                  }
                                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                                />
                              </div>
                              <div>
                                <label className="flex items-center font-semibold text-ink-700">
                                  GitHub Webhook Secret
                                  <InfoTooltip
                                    title="GitHub HMAC-SHA256 Secret"
                                    description="Paste this exact secret in GitHub Repo → Settings → Webhooks → Secret so incoming push/PR events are cryptographically verified."
                                  />
                                </label>
                                <input
                                  type="text"
                                  value={editForm.githubWebhookSecret ?? ''}
                                  onChange={(e) =>
                                    setEditForm((f) => ({ ...f, githubWebhookSecret: e.target.value }))
                                  }
                                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                                />
                              </div>
                              <div>
                                <label className="flex items-center font-semibold text-ink-700">
                                  Jira Site URL
                                  <InfoTooltip
                                    title="Atlassian Jira Site URL"
                                    description="Your Jira Cloud base URL used for 2-way issue sync and ticket deep links."
                                    example="https://your-team.atlassian.net"
                                  />
                                </label>
                                <input
                                  type="url"
                                  value={editForm.jiraSiteUrl ?? ''}
                                  onChange={(e) =>
                                    setEditForm((f) => ({ ...f, jiraSiteUrl: e.target.value }))
                                  }
                                  placeholder="https://your-site.atlassian.net"
                                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                                />
                              </div>
                              <div>
                                <label className="flex items-center font-semibold text-ink-700">
                                  Jira Webhook Secret
                                  <InfoTooltip
                                    title="Jira Webhook Auth Secret"
                                    description="Shared secret verified on incoming Jira Cloud webhooks (header X-MSP-Webhook-Secret or ?secret=...) to prevent spoofed ticket triggers."
                                  />
                                </label>
                                <input
                                  type="text"
                                  value={editForm.jiraWebhookSecret ?? ''}
                                  onChange={(e) =>
                                    setEditForm((f) => ({ ...f, jiraWebhookSecret: e.target.value }))
                                  }
                                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                                />
                              </div>
                            </div>
                            <div className="flex justify-end gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => setEditingProjectId(null)}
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
                                {savingEdit ? 'Saving...' : 'Save to PostgreSQL'}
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
                              <div className="mt-2 text-[11px] text-ink-600">
                                Repo: <span className="font-mono font-bold text-ink-900">{cfg.githubRepo || 'Not configured'}</span>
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
                                <div className="flex items-center justify-between">
                                  <span className="inline-flex items-center text-[10px] font-bold uppercase text-ink-500">
                                    Webhook Secret
                                    <InfoTooltip
                                      title="GitHub Webhook Secret"
                                      description="Paste this value into GitHub's Webhook Secret field. Click the eye icon to reveal or Copy to copy safely."
                                    />
                                  </span>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setRevealedSecrets((s) => ({ ...s, [ghSecretKey]: !s[ghSecretKey] }))
                                      }
                                      className="text-ink-500 hover:text-ink-900"
                                      aria-label="Toggle secret visibility"
                                    >
                                      {revealedSecrets[ghSecretKey] ? (
                                        <EyeOff className="h-3 w-3" />
                                      ) : (
                                        <Eye className="h-3 w-3" />
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => copyText(ghSecretKey, cfg.githubWebhookSecret)}
                                      className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-700 hover:underline"
                                    >
                                      {copiedId === ghSecretKey ? (
                                        <><Check className="h-3 w-3 text-emerald-600" /> Copied</>
                                      ) : (
                                        <><Copy className="h-3 w-3" /> Copy</>
                                      )}
                                    </button>
                                  </div>
                                </div>
                                <div className="mt-0.5 break-all font-mono text-[11px] text-ink-800">
                                  {revealedSecrets[ghSecretKey]
                                    ? cfg.githubWebhookSecret
                                    : `${cfg.githubWebhookSecret.slice(0, 12)}••••••••••••`}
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
                              <div className="mt-2 text-[11px] text-ink-600">
                                Site: <span className="font-mono font-bold text-ink-900">{cfg.jiraSiteUrl || 'Global Jira Site'}</span>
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
                                <div className="flex items-center justify-between">
                                  <span className="inline-flex items-center text-[10px] font-bold uppercase text-ink-500">
                                    Webhook Secret
                                    <InfoTooltip
                                      title="Jira Webhook Secret"
                                      description="Include this secret in your Jira webhook configuration (secret field or X-MSP-Webhook-Secret header) so unauthorized requests are rejected."
                                    />
                                  </span>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setRevealedSecrets((s) => ({ ...s, [jiraSecretKey]: !s[jiraSecretKey] }))
                                      }
                                      className="text-ink-500 hover:text-ink-900"
                                      aria-label="Toggle secret visibility"
                                    >
                                      {revealedSecrets[jiraSecretKey] ? (
                                        <EyeOff className="h-3 w-3" />
                                      ) : (
                                        <Eye className="h-3 w-3" />
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => copyText(jiraSecretKey, cfg.jiraWebhookSecret)}
                                      className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-700 hover:underline"
                                    >
                                      {copiedId === jiraSecretKey ? (
                                        <><Check className="h-3 w-3 text-emerald-600" /> Copied</>
                                      ) : (
                                        <><Copy className="h-3 w-3" /> Copy</>
                                      )}
                                    </button>
                                  </div>
                                </div>
                                <div className="mt-0.5 break-all font-mono text-[11px] text-ink-800">
                                  {revealedSecrets[jiraSecretKey]
                                    ? cfg.jiraWebhookSecret
                                    : `${cfg.jiraWebhookSecret.slice(0, 12)}••••••••••••`}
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
