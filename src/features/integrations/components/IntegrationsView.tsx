'use client';

import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Plug,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type { IntegrationConnectionState } from '@/domain/models/types';
import { useWorkspace } from '@/hooks/useWorkspace';
import { formatDateTime } from '@/lib/utils/format';
import { WebhookSimulator } from '@/components/integrations/WebhookSimulator';

export function IntegrationsView() {
  const { state, toggleIntegration } = useWorkspace();
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');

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
