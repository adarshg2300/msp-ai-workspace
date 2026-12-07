'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Database,
  GitBranch,
  Plug,
  RefreshCw,
  ShieldCheck,
  Ticket,
  Webhook,
  XCircle,
} from 'lucide-react';
import type { IntegrationConnectionState } from '@/domain/models/types';
import { useWorkspace } from '@/hooks/useWorkspace';
import { formatDateTime } from '@/lib/utils/format';
import { WebhookSimulator } from '@/components/integrations/WebhookSimulator';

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
    records: Array<{
      provider: string;
      name: string;
      connectionState: string;
      webhookHealth: string;
      lastSyncAt: string | null;
    }>;
  };
  counts: {
    projects: number;
    tickets: number;
    events: number;
  };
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

  const fetchLiveStatus = useCallback(async () => {
    setLoadingLive(true);
    try {
      const res = await fetch('/api/prod/status', { cache: 'no-store' });
      if (res.ok) {
        const json = await res.json();
        if (json?.ok && json?.data) {
          setLiveStatus(json.data as LiveProdStatus);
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

  const copyUrl = (id: string, value: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(value).catch(() => {});
    }
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  // =========================================================================
  // PRODUCTION MODE — Clean, Real Live Connections & Webhooks Only
  // =========================================================================
  if (state.appMode === 'prod') {
    const origin =
      typeof window !== 'undefined' && window.location.origin
        ? window.location.origin
        : 'https://msp-ai-workspace.onrender.com';
    const githubWebhookUrl = `${origin}/api/webhooks/github`;
    const jiraWebhookUrl = `${origin}/api/webhooks/jira`;

    const live = liveStatus?.liveIntegrations;
    const db = liveStatus?.database;
    const ghRecord = live?.records.find((r) => r.provider === 'github');
    const jiraRecord = live?.records.find((r) => r.provider === 'jira');

    const connectedCards = [
      {
        id: 'postgres',
        title: 'PostgreSQL 16 Database',
        subtitle: 'Neon Cloud · Primary State & Audit Store',
        connected: Boolean(db?.connected),
        badge: db?.connected ? `Connected (${db.latencyMs ?? 0}ms)` : 'Disconnected',
        icon: Database,
        details: [
          { label: 'Engine', value: db?.mode === 'postgresql' ? 'PostgreSQL 16 (SSL)' : 'Memory Fallback' },
          { label: 'Active Projects', value: String(liveStatus?.counts.projects ?? 0) },
          { label: 'Live Tickets', value: String(liveStatus?.counts.tickets ?? 0) },
        ],
        webhookUrl: null as string | null,
      },
      {
        id: 'ai',
        title: 'AI Model Engine',
        subtitle: 'Free-Tier / Cost-Capped Agent Runtime',
        connected: Boolean(live?.aiConfigured),
        badge: live?.aiConfigured ? 'Connected' : 'Not Configured',
        icon: Bot,
        details: [
          { label: 'Provider', value: (live?.aiProvider || 'none').toUpperCase() },
          { label: 'Model', value: live?.aiModel || 'Not set' },
          { label: 'Budget Hard-Stop', value: 'Active' },
        ],
        webhookUrl: null as string | null,
      },
      {
        id: 'github',
        title: 'GitHub Repository & Webhook',
        subtitle: 'Source Control · develop-only AI Guardrail',
        connected: Boolean(live?.githubConnected),
        badge: live?.githubConnected ? 'Connected' : 'Not Connected',
        icon: GitBranch,
        details: [
          {
            label: 'Repository',
            value: live?.githubConnected ? `${live.githubOrg}/${live.githubRepo}` : 'Not set',
          },
          {
            label: 'Webhook Security',
            value: live?.githubWebhookConfigured ? 'HMAC-SHA256 Active' : 'Secret Missing',
          },
          {
            label: 'Last Sync',
            value: ghRecord?.lastSyncAt ? formatDateTime(ghRecord.lastSyncAt) : 'Active',
          },
        ],
        webhookUrl: githubWebhookUrl,
      },
      {
        id: 'jira',
        title: 'Jira Cloud & Webhook',
        subtitle: 'Issue Intake · Auto-Sync to PostgreSQL',
        connected: Boolean(live?.jiraConnected),
        badge: live?.jiraConnected ? 'Connected' : 'Not Connected',
        icon: Ticket,
        details: [
          { label: 'Site URL', value: live?.jiraSiteUrl || 'Not set' },
          {
            label: 'Webhook Security',
            value: live?.jiraWebhookConfigured ? 'HMAC-SHA256 Active' : 'Secret Missing',
          },
          {
            label: 'Last Sync',
            value: jiraRecord?.lastSyncAt ? formatDateTime(jiraRecord.lastSyncAt) : 'Active',
          },
        ],
        webhookUrl: jiraWebhookUrl,
      },
    ];

    const connectedCount = connectedCards.filter((c) => c.connected).length;

    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-extrabold tracking-tight text-ink-900">
              Connected Services &amp; Live Webhooks
            </h1>
            <p className="text-xs text-ink-500">
              Live production status of your connected database, AI engine, GitHub, and Jira webhooks.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800">
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
              {connectedCount}/4 Live Connected
            </span>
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

        {/* 4 Live Production Integration Cards */}
        <div className="grid gap-4 md:grid-cols-2">
          {connectedCards.map((card) => {
            const Icon = card.icon;
            return (
              <div
                key={card.id}
                className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 shadow-card"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div
                        className={`flex h-9 w-9 items-center justify-center rounded-lg ${
                          card.connected
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-slate-100 text-slate-500'
                        }`}
                      >
                        <Icon className="h-4 w-4" />
                      </div>
                      <div>
                        <h2 className="text-sm font-extrabold text-ink-900">{card.title}</h2>
                        <span className="text-[11px] text-ink-500">{card.subtitle}</span>
                      </div>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                        card.connected
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                          : 'border-slate-200 bg-slate-100 text-slate-600'
                      }`}
                    >
                      {card.connected ? (
                        <CheckCircle2 className="h-3 w-3" />
                      ) : (
                        <XCircle className="h-3 w-3" />
                      )}
                      {card.badge}
                    </span>
                  </div>

                  <div className="mt-4 space-y-1.5 rounded-lg border border-slate-100 bg-surface-50 p-3 text-xs">
                    {card.details.map((row) => (
                      <div key={row.label} className="flex items-center justify-between gap-2">
                        <span className="text-ink-500">{row.label}</span>
                        <span className="truncate font-mono font-semibold text-ink-900">
                          {row.value}
                        </span>
                      </div>
                    ))}
                  </div>

                  {card.webhookUrl && (
                    <div className="mt-3 rounded-lg border border-slate-200 bg-white p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-ink-700">
                          <Webhook className="h-3.5 w-3.5 text-blue-600" />
                          Live Webhook Endpoint
                        </span>
                        <button
                          type="button"
                          onClick={() => copyUrl(card.id, card.webhookUrl!)}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-0.5 text-[10px] font-bold text-ink-700 hover:bg-surface-50"
                        >
                          {copiedId === card.id ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-600" /> Copied
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" /> Copy URL
                            </>
                          )}
                        </button>
                      </div>
                      <div className="mt-1 break-all font-mono text-[11px] text-blue-700">
                        {card.webhookUrl}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Recent Live Events from Neon PostgreSQL */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-sm font-extrabold text-ink-900">Recent Live Webhook &amp; System Activity</h2>
              <p className="text-[11px] text-ink-500">
                Real-time events persisted in your PostgreSQL database.
              </p>
            </div>
            <span className="font-mono text-[11px] font-semibold text-ink-500">
              {liveStatus?.events.length ?? 0} event(s)
            </span>
          </div>

          {!liveStatus || liveStatus.events.length === 0 ? (
            <p className="py-6 text-center text-xs text-ink-500">
              No webhook events yet. Create an issue in Jira or open a PR on GitHub to see live events here.
            </p>
          ) : (
            <div className="mt-3 divide-y divide-slate-100">
              {liveStatus.events.slice(0, 8).map((ev) => (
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
      </div>
    );
  }

  // =========================================================================
  // DEMO MODE — Unchanged interactive simulator for local demo exploration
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

      {/* Interactive Webhook Gateway Simulator */}
      <WebhookSimulator />

      {/* Category Pills */}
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

      {/* Integration Grid */}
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
