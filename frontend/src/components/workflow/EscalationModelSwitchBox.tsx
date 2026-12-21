'use client';

import React, { useMemo, useState } from 'react';
import { Cpu, KeyRound, Loader2, RefreshCw, RotateCcw, ShieldAlert } from 'lucide-react';
import type { ApprovalRequest, Project, Ticket, WorkflowState } from '@/domain/models/types';
import { useWorkspace, type EscalationAiOverride } from '@/hooks/useWorkspace';
import { cn } from '@/lib/utils/format';

type SwitchableProvider = 'gemini' | 'groq' | 'anthropic';

const MODEL_PRESETS: Record<SwitchableProvider, string[]> = {
  gemini: [
    'gemini-3.5-flash',
    'gemini-3.5-flash-lite',
    'gemini-3-flash-preview',
    'gemini-3.1-pro-preview',
    'gemini-flash-latest',
  ],
  groq: [
    'llama-3.3-70b-versatile',
    'llama-3.1-8b-instant',
    'qwen/qwen3-32b',
  ],
  anthropic: [
    'claude-sonnet-4-6',
    'claude-sonnet-4-5',
    'claude-sonnet-4-20250514',
    'claude-haiku-4-5',
  ],
};

const RETRY_STAGE_OPTIONS: Array<{ value: WorkflowState; label: string }> = [
  { value: 'ANALYZING', label: 'A1 · Requirement Analysis' },
  { value: 'DEVELOPING', label: 'A2 · Code Generation & PR' },
  { value: 'TESTING', label: 'A3 · Independent QA Testing' },
  { value: 'IN_REVIEW', label: 'A4 · Code Review' },
  { value: 'MERGING', label: 'A5 · Merge Gate' },
];

function inferDefaultRetryState(ticket: Ticket): WorkflowState {
  const transitions = ticket.transitions ?? [];
  for (let i = transitions.length - 1; i >= 0; i--) {
    const tr = transitions[i];
    if (tr.to === 'ESCALATED' && tr.from) {
      if (['ANALYZING', 'DEVELOPING', 'TESTING', 'IN_REVIEW', 'MERGING'].includes(tr.from)) {
        return tr.from;
      }
      if (tr.from === 'TESTS_FAILED' || tr.from === 'CHANGES_REQUESTED') {
        return 'DEVELOPING';
      }
    }
  }
  const runs = ticket.agentRuns ?? [];
  for (let i = runs.length - 1; i >= 0; i--) {
    if (runs[i].status === 'Failed' || runs[i].status === 'Escalated') {
      if (runs[i].agentId === 'A1') return 'ANALYZING';
      if (runs[i].agentId === 'A3') return 'TESTING';
      if (runs[i].agentId === 'A4') return 'IN_REVIEW';
      if (runs[i].agentId === 'A5') return 'MERGING';
      return 'DEVELOPING';
    }
  }
  return ticket.requirementSpecs.length > 0 ? 'DEVELOPING' : 'ANALYZING';
}

interface EscalationModelSwitchBoxProps {
  ticket: Ticket;
  project?: Project;
  approval?: ApprovalRequest;
  compact?: boolean;
  onRetried?: () => void;
}

export function EscalationModelSwitchBox({
  ticket,
  project,
  approval,
  compact = false,
  onRetried,
}: EscalationModelSwitchBoxProps) {
  const { state, prodLive, prodActionLoading, retryEscalatedTicket, actOnApproval } = useWorkspace();
  const isProd = state.appMode === 'prod';

  const currentProvider: SwitchableProvider = useMemo(() => {
    const p = project?.integrationConfig?.aiProvider;
    if (p === 'gemini' || p === 'groq' || p === 'anthropic') return p;
    const globalP = prodLive.ai.provider;
    if (globalP === 'gemini' || globalP === 'groq' || globalP === 'anthropic') return globalP;
    return 'gemini';
  }, [project?.integrationConfig?.aiProvider, prodLive.ai.provider]);

  const currentModel =
    project?.integrationConfig?.aiModel?.trim() ||
    (prodLive.ai.model && prodLive.ai.model !== 'not-configured'
      ? prodLive.ai.model
      : MODEL_PRESETS[currentProvider][0]);

  const savedAiKeys = project?.integrationConfig?.aiApiKeys ?? [];
  const [selectedKeyId, setSelectedKeyId] = useState<string>(
    project?.integrationConfig?.activeAiKeyId ?? ''
  );
  const [aiProvider, setAiProvider] = useState<SwitchableProvider>(currentProvider);
  const [aiModel, setAiModel] = useState<string>(currentModel);
  const [aiApiKey, setAiApiKey] = useState<string>('');
  const [retryState, setRetryState] = useState<WorkflowState>(() => inferDefaultRetryState(ticket));
  const [submitting, setSubmitting] = useState(false);

  const errorText = ticket.escalationSummary || approval?.reason || '';
  const isModelError = /gemini|groq|anthropic|503|429|401|403|api error|high demand|model|overloaded|timeout/i.test(
    errorText
  );

  const handleSelectSavedKey = (keyId: string) => {
    setSelectedKeyId(keyId);
    setAiApiKey('');
    const found = savedAiKeys.find((k) => k.id === keyId);
    if (found) {
      setAiProvider(found.provider);
      setAiModel(found.model?.trim() || MODEL_PRESETS[found.provider][0]);
    }
  };

  const handleProviderChange = (next: SwitchableProvider) => {
    setAiProvider(next);
    if (selectedKeyId) {
      const currentSelected = savedAiKeys.find((k) => k.id === selectedKeyId);
      if (currentSelected && currentSelected.provider !== next) {
        setSelectedKeyId('');
      }
    }
    if (!MODEL_PRESETS[next].includes(aiModel)) {
      setAiModel(MODEL_PRESETS[next][0]);
    }
  };

  const handleRetry = async (withAiChanges: boolean) => {
    setSubmitting(true);
    try {
      const aiConfig: EscalationAiOverride | undefined = withAiChanges
        ? {
            aiProvider,
            aiModel: aiModel.trim(),
            ...(aiApiKey.trim()
              ? { aiApiKey: aiApiKey.trim() }
              : selectedKeyId
              ? { activeAiKeyId: selectedKeyId }
              : {}),
          }
        : undefined;

      const selectedKeyObj = selectedKeyId
        ? savedAiKeys.find((k) => k.id === selectedKeyId)
        : undefined;
      const reason = withAiChanges
        ? `Switched AI model to ${selectedKeyObj && !aiApiKey.trim() ? `${selectedKeyObj.label} (` : ''}${aiProvider}:${aiModel.trim() || MODEL_PRESETS[aiProvider][0]}${selectedKeyObj && !aiApiKey.trim() ? ')' : ''} and retried ${retryState}`
        : `Retried ${retryState} after escalation`;

      if (!isProd && approval) {
        actOnApproval(approval.id, 'Approved', reason, { autoContinue: true, retryState });
        onRetried?.();
        return;
      }

      if (approval) {
        actOnApproval(approval.id, 'Approved', reason, {
          autoContinue: true,
          retryState,
          aiConfig,
        });
        onRetried?.();
        return;
      }

      const res = await retryEscalatedTicket(ticket.id, {
        reason,
        retryState,
        aiConfig,
      });
      if (res.ok) {
        setAiApiKey('');
        onRetried?.();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const presets = MODEL_PRESETS[aiProvider];
  const busy = submitting || (isProd && prodActionLoading);

  return (
    <div
      data-testid="escalation-model-switch-box"
      className={cn(
        'rounded-xl border-2 border-rose-300 bg-rose-50/70',
        compact ? 'p-3' : 'p-4'
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <div>
            <div className="text-xs font-extrabold text-rose-950">
              {isModelError
                ? 'AI Model / API Error — Execution Halted (Nothing Fake Committed)'
                : 'Workflow Escalated — Human Decision & Retry'}
            </div>
            <p className="mt-0.5 text-[11px] leading-relaxed text-rose-800">
              {errorText || 'Agent stopped and requested human intervention before continuing.'}
            </p>
          </div>
        </div>
      </div>

      {isProd && (
        <div className="mt-3 space-y-2.5 rounded-lg border border-rose-200 bg-white p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-neutral-800">
            <Cpu className="h-3.5 w-3.5 text-blue-600" />
            Switch AI Provider / Model / API Key &amp; Retry
          </div>

          {savedAiKeys.length > 0 && (
            <div className="rounded-lg border border-purple-200 bg-purple-50/50 p-2">
              <div className="text-[10px] font-bold uppercase tracking-wide text-purple-900">
                Saved Project LLM API Keys (1-Click Switch)
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {savedAiKeys.map((k) => {
                  const picked = selectedKeyId === k.id && !aiApiKey.trim();
                  return (
                    <button
                      key={k.id}
                      type="button"
                      data-testid={`escalation-saved-key-${k.id}`}
                      onClick={() => handleSelectSavedKey(k.id)}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-bold transition',
                        picked
                          ? 'border-purple-600 bg-purple-600 text-white'
                          : 'border-purple-200 bg-white text-neutral-800 hover:border-purple-400'
                      )}
                    >
                      <span>{k.label}</span>
                      <span
                        className={cn(
                          'rounded px-1 font-mono text-[9px] uppercase',
                          picked ? 'bg-purple-500/80 text-white' : 'bg-slate-100 text-neutral-600'
                        )}
                      >
                        {k.provider}
                      </span>
                      {k.apiKeyMask && (
                        <span
                          className={cn(
                            'font-mono text-[9px]',
                            picked ? 'text-purple-100' : 'text-emerald-700'
                          )}
                        >
                          {k.apiKeyMask}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className={cn('grid gap-2', compact ? 'grid-cols-1' : 'sm:grid-cols-2')}>
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
                AI Provider
              </label>
              <select
                data-testid="escalation-ai-provider"
                value={aiProvider}
                onChange={(e) => handleProviderChange(e.target.value as SwitchableProvider)}
                className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-neutral-900"
              >
                <option value="gemini">Google Gemini</option>
                <option value="groq">Groq (Llama / Qwen)</option>
                <option value="anthropic">Anthropic Claude</option>
              </select>
            </div>

            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
                Resume Stage
              </label>
              <select
                data-testid="escalation-retry-stage"
                value={retryState}
                onChange={(e) => setRetryState(e.target.value as WorkflowState)}
                className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-neutral-900"
              >
                {RETRY_STAGE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className={cn('grid gap-2', compact ? 'grid-cols-1' : 'sm:grid-cols-2')}>
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
                Model Name (preset or custom)
              </label>
              <div className="mt-1 flex gap-1.5">
                <select
                  aria-label="Model preset"
                  value={presets.includes(aiModel) ? aiModel : '__custom__'}
                  onChange={(e) => {
                    if (e.target.value !== '__custom__') setAiModel(e.target.value);
                  }}
                  className="w-1/2 rounded-lg border border-neutral-300 bg-neutral-50 px-2 py-1.5 text-xs font-mono text-neutral-800"
                >
                  {presets.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                  {!presets.includes(aiModel) && <option value="__custom__">Custom</option>}
                </select>
                <input
                  data-testid="escalation-ai-model"
                  type="text"
                  value={aiModel}
                  onChange={(e) => setAiModel(e.target.value)}
                  placeholder="Model ID..."
                  className="w-1/2 rounded-lg border border-neutral-300 px-2.5 py-1.5 font-mono text-xs text-neutral-900"
                />
              </div>
            </div>

            <div>
              <label className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
                <KeyRound className="h-3 w-3" /> New API Key (optional)
              </label>
              <input
                data-testid="escalation-ai-key"
                type="password"
                autoComplete="off"
                value={aiApiKey}
                onChange={(e) => {
                  setAiApiKey(e.target.value);
                  if (e.target.value.trim()) setSelectedKeyId('');
                }}
                placeholder={
                  selectedKeyId
                    ? 'Using selected saved key (or paste new key to add)'
                    : 'Leave blank to keep existing key'
                }
                className="mt-1 w-full rounded-lg border border-neutral-300 px-2.5 py-1.5 font-mono text-xs text-neutral-900"
              />
            </div>
          </div>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {isProd && (
          <button
            type="button"
            data-testid="escalation-switch-retry-btn"
            disabled={busy || !aiModel.trim()}
            onClick={() => void handleRetry(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-bold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Save Model / API &amp; Retry
          </button>
        )}
        <button
          type="button"
          data-testid="escalation-same-retry-btn"
          disabled={busy}
          onClick={() => void handleRetry(false)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-bold text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Retry Same Model
        </button>
      </div>
    </div>
  );
}
