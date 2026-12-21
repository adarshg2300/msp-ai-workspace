'use client';

import React from 'react';
import {
  CheckCircle2,
  GitBranch,
  Layers,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useWorkspace } from '@/hooks/useWorkspace';
import { AGENT_DEFINITIONS, AGENT_ORDER, GLOSSARY_TOOLTIPS } from '@/lib/constants/agents';
import { AppinventivIcon, AppinventivLogo } from '@/components/shared/AppinventivBrand';

export function HowItWorksModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { state, prodLive } = useWorkspace();
  if (!open) return null;

  const isProd = state.appMode === 'prod';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="how-it-works-title"
    >
      <div className="max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-elevated">
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-200 bg-white px-6 py-4">
          <div className="flex items-center gap-3">
            <AppinventivIcon size={36} className="rounded-xl p-1" />
            <div>
              <h2 id="how-it-works-title" className="text-base font-bold text-ink-900">
                How Appinventiv MSP AI WORKSPACE Works
              </h2>
              <p className="text-xs text-ink-500">
                Deterministic Orchestrator + Five Independent AI Agents (Architecture v1.2)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close walkthrough"
            className="rounded-lg p-1.5 text-ink-500 hover:bg-slate-100 hover:text-ink-900"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-6 p-6">
          {isProd ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-4 text-sm text-emerald-950">
              <p className="font-semibold text-emerald-900">Live Production Runtime Active</p>
              <p className="mt-1 text-xs leading-relaxed text-emerald-900/90">
                Connected directly to{' '}
                <strong>{prodLive.database.connected ? 'PostgreSQL 16' : 'Backend API'}</strong>
                {prodLive.ai.configured
                  ? ` · AI Engine: ${prodLive.ai.provider.toUpperCase()} (${prodLive.ai.model})`
                  : ''}
                {prodLive.github.connected
                  ? ` · GitHub: ${prodLive.github.org}/${prodLive.github.repo}`
                  : ''}
                {prodLive.jira.connected ? ` · Jira: ${prodLive.jira.siteUrl}` : ''}. All projects,
                tickets, agent runs, approvals, and audit trails are persisted live.
              </p>
            </div>
          ) : (
            <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-4 text-sm text-ink-800">
              <p className="font-semibold text-amber-900">Local Sandbox Mode</p>
              <p className="mt-1 text-xs leading-relaxed text-amber-900/90">
                You are currently viewing the local interactive sandbox. Switch to <strong>Prod</strong> in
                the top bar to work with live PostgreSQL data, real webhooks, and connected AI models.
              </p>
            </div>
          )}

          <div>
            <h3 className="flex items-center gap-2 text-sm font-bold text-ink-900">
              <Layers className="h-4 w-4 text-blue-600" />
              The 5 Independent Agents (Never Calling Each Other Directly)
            </h3>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              {AGENT_ORDER.map((id) => {
                const a = AGENT_DEFINITIONS[id];
                return (
                  <div key={id} className="rounded-lg border border-slate-200 bg-surface-50 p-3">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs font-bold text-ink-900">{a.id}</span>
                      <span className="text-[10px] font-medium text-ink-500">
                        {a.canEditCode ? 'Sandbox Write' : 'Read-Only'}
                      </span>
                    </div>
                    <div className="mt-1 text-xs font-semibold text-ink-900">{a.name}</div>
                    <p className="mt-1 text-[11px] leading-snug text-ink-600">{a.subtitle}</p>
                    <div className="mt-2 border-t border-slate-200 pt-1.5 font-mono text-[10px] text-ink-500">
                      Out: {a.outputContract}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-lg border border-slate-200 p-4">
              <h4 className="flex items-center gap-2 text-sm font-bold text-ink-900">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                Core Workflow Principles
              </h4>
              <ul className="mt-2.5 space-y-2 text-xs text-ink-600">
                <li>
                  <strong>1. Testing before Code Review (v1.2):</strong> A3 runs full unit, integration, API, and
                  E2E suites straight after CI so A4 only reviews working code.
                </li>
                <li>
                  <strong>2. Fresh Context Isolation:</strong> Every agent starts with a clean context window and
                  reads validated JSON contracts, preventing reviewer bias.
                </li>
                <li>
                  <strong>3. Shared 3-Loop Escalation Cap:</strong> Combined test + review trips back to A2 never
                  exceed 3 — guaranteeing no infinite retry loops.
                </li>
                <li>
                  <strong>4. Commit SHA Parity:</strong> Any new commit resets verification; A5 blocks merges unless
                  TestReport and ReviewReport match the exact PR head SHA.
                </li>
              </ul>
            </div>

            <div className="rounded-lg border border-red-200 bg-red-50/40 p-4">
              <h4 className="flex items-center gap-2 text-sm font-bold text-red-900">
                <ShieldCheck className="h-4 w-4 text-red-600" />
                Hard Rule: AI Can NEVER Merge Into master
              </h4>
              <ul className="mt-2.5 space-y-2 text-xs text-red-950/90">
                <li>
                  <strong>Layer 1 (Git Host):</strong> GitHub ruleset on <code>master</code> requires human
                  CODEOWNERS approval with zero bot bypass actors.
                </li>
                <li>
                  <strong>Layer 2 (A5 Merge Script):</strong> Deterministic code rejects any target branch other
                  than <code>develop</code>.
                </li>
                <li>
                  <strong>Layer 3 (PreToolUse Hook):</strong> <code>guard-branches.sh</code> exits with code 2 on
                  any git command referencing <code>master</code> or <code>main</code>.
                </li>
                <li>
                  <strong>Layer 4 (Token Scope):</strong> Developer App token can push exclusively to{' '}
                  <code>ai/*</code> feature branches.
                </li>
              </ul>
            </div>
          </div>

          <div>
            <h3 className="flex items-center gap-2 text-sm font-bold text-ink-900">
              <GitBranch className="h-4 w-4 text-amber-600" />
              Quick Stakeholder Glossary
            </h3>
            <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
              {Object.values(GLOSSARY_TOOLTIPS).map((item) => (
                <div key={item.term} className="rounded-lg border border-slate-200 bg-white p-3">
                  <div className="text-xs font-semibold text-ink-900">{item.question}</div>
                  <p className="mt-1 text-[11px] leading-relaxed text-ink-600">{item.answer}</p>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-surface-50 px-6 py-3">
          <div className="flex items-center gap-2">
            <AppinventivLogo variant="dark" height={18} />
            <span className="text-[11px] text-ink-500">· Engineered by Appinventiv</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-[#07162E] px-4 py-2 text-xs font-bold text-white hover:bg-[#0077DB]"
          >
            {isProd ? 'Close' : 'Got it — Explore Sandbox'}
          </button>
        </div>
      </div>
    </div>
  );
}
