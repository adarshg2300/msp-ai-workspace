'use client';

import React, { useState } from 'react';
import {
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Dices,
  Eye,
  EyeOff,
  FolderGit2,
  KeyRound,
  Loader2,
  Lock,
  Ticket,
  Webhook,
  XCircle,
} from 'lucide-react';
import type { ProjectIntegrationConfig } from '@/domain/models/types';
import { InfoTooltip } from '@/components/shared/InfoTooltip';
import {
  generateClientRandomSecret,
  type ClientSecretKind,
} from '@/lib/utils/secrets';

export interface ProjectCredentialsDraft {
  githubRepo?: string;
  githubToken?: string;
  clearGithubToken?: boolean;
  githubWebhookSecret?: string;
  rotateGithubWebhookSecret?: boolean;
  jiraSiteUrl?: string;
  jiraProjectKey?: string;
  jiraEmail?: string;
  jiraApiToken?: string;
  clearJiraApiToken?: boolean;
  jiraWebhookSecret?: string;
  rotateJiraWebhookSecret?: boolean;
  aiProvider?: 'inherit' | 'gemini' | 'groq' | 'anthropic' | 'none';
  aiModel?: string;
  aiApiKey?: string;
  clearAiApiKey?: boolean;
}

interface TestOutcome {
  ok: boolean;
  message: string;
}

interface ProjectCredentialsFieldsProps {
  draft: ProjectCredentialsDraft;
  onChange: (patch: Partial<ProjectCredentialsDraft>) => void;
  savedConfig?: ProjectIntegrationConfig;
  projectId?: string;
  projectKey?: string;
  isProd: boolean;
  defaultJiraUrl?: string;
  /** Render compact edit layout (hides GitHub Repo input if rendered elsewhere). */
  hideGithubRepoField?: boolean;
}

const AI_MODEL_PLACEHOLDERS: Record<string, string> = {
  inherit: 'Auto router (leave blank to inherit)',
  gemini: 'e.g., gemini-3.5-flash or gemini-3.5-flash-lite',
  groq: 'e.g., llama-3.3-70b-versatile',
  anthropic: 'e.g., claude-sonnet-4-6 or claude-sonnet-4-20250514',
  none: 'Deterministic $0.00 mode',
};

function SavedBadge({ mask }: { mask?: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-700">
      <Lock className="h-2.5 w-2.5" />
      Encrypted {mask ? `(${mask})` : ''}
    </span>
  );
}

export function ProjectCredentialsFields({
  draft,
  onChange,
  savedConfig,
  projectId,
  projectKey,
  isProd,
  defaultJiraUrl,
  hideGithubRepoField = false,
}: ProjectCredentialsFieldsProps) {
  const [showGhPat, setShowGhPat] = useState(false);
  const [showGhSec, setShowGhSec] = useState(false);
  const [showJiraToken, setShowJiraToken] = useState(false);
  const [showJiraSec, setShowJiraSec] = useState(false);
  const [showAiKey, setShowAiKey] = useState(false);

  const [testingKind, setTestingKind] = useState<'github' | 'jira' | 'ai' | null>(null);
  const [testResults, setTestResults] = useState<Partial<Record<'github' | 'jira' | 'ai', TestOutcome>>>({});
  const [generatingField, setGeneratingField] = useState<ClientSecretKind | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const copySecret = (field: string, val?: string) => {
    if (!val?.trim()) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(val.trim()).catch(() => {});
    }
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 1500);
  };

  const generateSecretFor = async (kind: 'gh' | 'jira') => {
    setGeneratingField(kind);
    try {
      let secret = '';
      if (isProd) {
        const res = await fetch('/api/prod/secrets/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind, projectKey }),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && json?.ok && typeof json.data?.secret === 'string') {
          secret = json.data.secret;
        }
      }
      if (!secret) {
        secret = generateClientRandomSecret(kind, projectKey);
      }
      if (kind === 'gh') {
        onChange({ githubWebhookSecret: secret, rotateGithubWebhookSecret: false });
        setShowGhSec(true);
      } else {
        onChange({ jiraWebhookSecret: secret, rotateJiraWebhookSecret: false });
        setShowJiraSec(true);
      }
    } finally {
      setGeneratingField(null);
    }
  };

  const runLiveTest = async (kind: 'github' | 'jira' | 'ai') => {
    if (!isProd) {
      setTestResults((prev) => ({
        ...prev,
        [kind]: {
          ok: false,
          message: 'Switch to Live Prod Mode to run live API verification.',
        },
      }));
      return;
    }
    setTestingKind(kind);
    try {
      const payload =
        kind === 'github'
          ? {
              kind: 'github',
              projectId,
              githubRepo: draft.githubRepo ?? savedConfig?.githubRepo,
              githubToken: draft.githubToken?.trim() || undefined,
            }
          : kind === 'jira'
          ? {
              kind: 'jira',
              projectId,
              jiraSiteUrl: draft.jiraSiteUrl ?? savedConfig?.jiraSiteUrl,
              jiraProjectKey: draft.jiraProjectKey ?? savedConfig?.jiraProjectKey ?? projectKey,
              jiraEmail: draft.jiraEmail ?? savedConfig?.jiraEmail,
              jiraApiToken: draft.jiraApiToken?.trim() || undefined,
            }
          : {
              kind: 'ai',
              projectId,
              aiProvider: draft.aiProvider ?? savedConfig?.aiProvider ?? 'inherit',
              aiModel: draft.aiModel ?? savedConfig?.aiModel,
              aiApiKey: draft.aiApiKey?.trim() || undefined,
            };

      const res = await fetch('/api/prod/integrations/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      const data = json?.data;
      setTestResults((prev) => ({
        ...prev,
        [kind]: {
          ok: Boolean(res.ok && json?.ok && data?.ok),
          message:
            data?.message ||
            json?.error?.message ||
            `HTTP ${res.status} verification check finished.`,
        },
      }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [kind]: {
          ok: false,
          message: err instanceof Error ? err.message : 'Network error verifying credentials.',
        },
      }));
    } finally {
      setTestingKind(null);
    }
  };

  const selectedProvider = draft.aiProvider ?? savedConfig?.aiProvider ?? 'inherit';

  return (
    <div className="space-y-4 text-xs">
      {!isProd && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-900">
          <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
          <div>
            <strong>Security Guardrail (Demo Mode):</strong> Real PATs and API tokens are disabled in
            Demo Mode so secrets are never written to browser localStorage. Switch to{' '}
            <strong>Live Prod Mode</strong> to store AES-256-GCM encrypted per-project keys on the
            backend.
          </div>
        </div>
      )}

      {/* 1. GitHub Access & Webhook Credentials */}
      <div className="space-y-3 rounded-lg border border-slate-200 bg-surface-50/70 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-bold text-ink-900">
            <FolderGit2 className="h-3.5 w-3.5 text-slate-700" />
            <span>Per-Project GitHub Credentials</span>
            <InfoTooltip
              title="Isolated Project GitHub Access"
              description="Each project uses its own GitHub Personal Access Token (PAT) and HMAC webhook secret encrypted in AES-256-GCM. Leave PAT blank to fall back to the server GITHUB_TOKEN."
            />
          </div>
          {isProd && (
            <button
              type="button"
              disabled={testingKind !== null}
              onClick={() => runLiveTest('github')}
              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold text-ink-800 hover:bg-slate-50 disabled:opacity-50"
            >
              {testingKind === 'github' ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <CheckCircle2 className="h-3 w-3 text-emerald-600" />
              )}
              Verify GitHub Token
            </button>
          )}
        </div>

        {!hideGithubRepoField && (
          <div>
            <label className="flex items-center font-semibold text-ink-800">
              GitHub Repository (owner/repo)
              <InfoTooltip
                title="GitHub Repository"
                description="Owner and repo slug where A2 creates ai/* feature branches and Pull Requests."
                example="acme-org/payments-api"
              />
            </label>
            <input
              type="text"
              value={draft.githubRepo ?? ''}
              onChange={(e) => onChange({ githubRepo: e.target.value })}
              placeholder="owner/repo-name"
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono"
            />
          </div>
        )}

        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center font-semibold text-ink-800">
              GitHub Access Token (PAT)
              <InfoTooltip
                title="GitHub PAT Scope & Encryption Hint"
                description="Use a Fine-grained PAT scoped strictly to this repo with Contents (Read & Write) and Pull Requests (Read & Write). Stored write-only using AES-256-GCM; never returned back to the UI."
                example="github_pat_11A... or ghp_..."
              />
            </label>
            {savedConfig?.hasGithubToken && !draft.clearGithubToken && (
              <div className="flex items-center gap-2">
                <SavedBadge mask={savedConfig.githubTokenMask} />
                <button
                  type="button"
                  onClick={() => onChange({ clearGithubToken: true, githubToken: '' })}
                  className="text-[10px] font-bold text-rose-700 hover:underline"
                >
                  Clear saved
                </button>
              </div>
            )}
            {draft.clearGithubToken && (
              <button
                type="button"
                onClick={() => onChange({ clearGithubToken: false })}
                className="text-[10px] font-bold text-amber-700 hover:underline"
              >
                Cleared on save (Undo)
              </button>
            )}
          </div>
          <div className="relative mt-1">
            <input
              type={showGhPat ? 'text' : 'password'}
              autoComplete="new-password"
              disabled={!isProd}
              value={draft.githubToken ?? ''}
              onChange={(e) =>
                onChange({ githubToken: e.target.value, clearGithubToken: false })
              }
              placeholder={
                savedConfig?.hasGithubToken
                  ? 'Leave blank to keep encrypted PAT, or paste new token to rotate'
                  : 'github_pat_... (blank = inherit server GITHUB_TOKEN)'
              }
              className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-3 pr-9 font-mono disabled:bg-slate-100 disabled:text-ink-400"
            />
            <button
              type="button"
              onClick={() => setShowGhPat((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-500 hover:text-ink-900"
              aria-label="Toggle GitHub token visibility"
            >
              {showGhPat ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
          </div>
          <p className="mt-1 text-[10px] text-ink-500">
            Hint: GitHub Settings → Developer settings → Fine-grained tokens → Repo scopes:{' '}
            <code className="font-mono">Contents: Read/Write</code>,{' '}
            <code className="font-mono">Pull requests: Read/Write</code>.
          </p>
        </div>

        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center font-semibold text-ink-800">
              <Webhook className="mr-1 h-3 w-3 text-emerald-600" />
              GitHub Webhook HMAC Secret
              <InfoTooltip
                title="CSPRNG Random Webhook Secret"
                description="Random cryptographic secret used to verify X-Hub-Signature-256 on incoming GitHub webhooks. Click Generate Random for a 24-byte CSPRNG key, or leave blank on creation to auto-generate."
              />
            </label>
            <div className="flex items-center gap-2">
              {savedConfig?.hasGithubWebhookSecret && !draft.githubWebhookSecret && (
                <SavedBadge mask={savedConfig.githubWebhookSecretMask} />
              )}
              <button
                type="button"
                disabled={generatingField === 'gh'}
                onClick={() => generateSecretFor('gh')}
                className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800 hover:bg-emerald-100"
              >
                <Dices className="h-3 w-3" />
                {generatingField === 'gh' ? 'Generating...' : 'Generate Random'}
              </button>
              {draft.githubWebhookSecret?.trim() && (
                <button
                  type="button"
                  onClick={() => copySecret('gh-sec', draft.githubWebhookSecret)}
                  className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-700 hover:underline"
                >
                  {copiedField === 'gh-sec' ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-600" /> Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" /> Copy
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
          <div className="relative mt-1">
            <input
              type={showGhSec ? 'text' : 'password'}
              autoComplete="new-password"
              value={draft.githubWebhookSecret ?? ''}
              onChange={(e) =>
                onChange({ githubWebhookSecret: e.target.value, rotateGithubWebhookSecret: false })
              }
              placeholder={
                savedConfig?.hasGithubWebhookSecret
                  ? 'Leave blank to keep current HMAC secret, or Generate Random to rotate'
                  : 'Leave blank to auto-generate CSPRNG secret on save'
              }
              className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-3 pr-9 font-mono"
            />
            <button
              type="button"
              onClick={() => setShowGhSec((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-500 hover:text-ink-900"
              aria-label="Toggle GitHub webhook secret visibility"
            >
              {showGhSec ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>

        {testResults.github && (
          <div
            className={`flex items-start gap-2 rounded-md border px-2.5 py-2 text-[11px] font-medium ${
              testResults.github.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-800'
            }`}
          >
            {testResults.github.ok ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : (
              <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <span>{testResults.github.message}</span>
          </div>
        )}
      </div>

      {/* 2. Jira Cloud & Webhook Credentials */}
      <div className="space-y-3 rounded-lg border border-slate-200 bg-surface-50/70 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-bold text-ink-900">
            <Ticket className="h-3.5 w-3.5 text-blue-600" />
            <span>Per-Project Jira Credentials</span>
            <InfoTooltip
              title="Isolated Jira Board Integration"
              description="Each project can connect to its own Atlassian Cloud site, service account email, and API token for two-way ticket sync. HTTPS is strictly enforced against SSRF."
            />
          </div>
          {isProd && (
            <button
              type="button"
              disabled={testingKind !== null}
              onClick={() => runLiveTest('jira')}
              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold text-ink-800 hover:bg-slate-50 disabled:opacity-50"
            >
              {testingKind === 'jira' ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <CheckCircle2 className="h-3 w-3 text-blue-600" />
              )}
              Verify Jira Connection
            </button>
          )}
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2">
          <div>
            <label className="flex items-center font-semibold text-ink-800">
              Jira Site URL
              <InfoTooltip
                title="Atlassian Cloud Base URL"
                description="Must use HTTPS (private/local IPs blocked by SSRF policy). Blank inherits global JIRA_BASE_URL."
                example="https://your-company.atlassian.net"
              />
            </label>
            <input
              type="url"
              value={draft.jiraSiteUrl ?? ''}
              onChange={(e) => onChange({ jiraSiteUrl: e.target.value })}
              placeholder={defaultJiraUrl || 'https://your-team.atlassian.net'}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono"
            />
          </div>
          <div>
            <label className="flex items-center font-semibold text-ink-800">
              Jira Email
              <InfoTooltip
                title="Jira Account Email"
                description="Atlassian email that generated the Jira API token below. Blank inherits JIRA_EMAIL."
                example="devops@yourcompany.com"
              />
            </label>
            <input
              type="email"
              value={draft.jiraEmail ?? ''}
              onChange={(e) => onChange({ jiraEmail: e.target.value })}
              placeholder="jira-bot@yourcompany.com"
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono"
            />
          </div>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-1">
              <label className="flex items-center font-semibold text-ink-800">
                Jira API Token
                <InfoTooltip
                  title="Atlassian API Token"
                  description="Generate at id.atlassian.com/manage-profile/security/api-tokens. Encrypted via AES-256-GCM (write-only)."
                />
              </label>
              {savedConfig?.hasJiraApiToken && !draft.clearJiraApiToken && (
                <div className="flex items-center gap-1.5">
                  <SavedBadge mask={savedConfig.jiraApiTokenMask} />
                  <button
                    type="button"
                    onClick={() => onChange({ clearJiraApiToken: true, jiraApiToken: '' })}
                    className="text-[10px] font-bold text-rose-700 hover:underline"
                  >
                    Clear
                  </button>
                </div>
              )}
              {draft.clearJiraApiToken && (
                <button
                  type="button"
                  onClick={() => onChange({ clearJiraApiToken: false })}
                  className="text-[10px] font-bold text-amber-700 hover:underline"
                >
                  Undo clear
                </button>
              )}
            </div>
            <div className="relative mt-1">
              <input
                type={showJiraToken ? 'text' : 'password'}
                autoComplete="new-password"
                disabled={!isProd}
                value={draft.jiraApiToken ?? ''}
                onChange={(e) =>
                  onChange({ jiraApiToken: e.target.value, clearJiraApiToken: false })
                }
                placeholder={
                  savedConfig?.hasJiraApiToken
                    ? 'Leave blank to keep encrypted token'
                    : 'ATATT3x... (blank = inherit env)'
                }
                className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-3 pr-9 font-mono disabled:bg-slate-100 disabled:text-ink-400"
              />
              <button
                type="button"
                onClick={() => setShowJiraToken((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-500 hover:text-ink-900"
                aria-label="Toggle Jira token visibility"
              >
                {showJiraToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>

          <div>
            <div className="flex flex-wrap items-center justify-between gap-1">
              <label className="flex items-center font-semibold text-ink-800">
                Jira Webhook Secret
                <InfoTooltip
                  title="Jira Webhook HMAC Secret"
                  description="CSPRNG HMAC secret used to verify incoming Jira webhooks. Leave empty on creation to auto-generate randomly."
                />
              </label>
              <div className="flex items-center gap-1.5">
                {savedConfig?.hasJiraWebhookSecret && !draft.jiraWebhookSecret && (
                  <SavedBadge mask={savedConfig.jiraWebhookSecretMask} />
                )}
                <button
                  type="button"
                  disabled={generatingField === 'jira'}
                  onClick={() => generateSecretFor('jira')}
                  className="inline-flex items-center gap-1 rounded border border-blue-300 bg-blue-50 px-2 py-0.5 text-[10px] font-bold text-blue-800 hover:bg-blue-100"
                >
                  <Dices className="h-3 w-3" />
                  {generatingField === 'jira' ? 'Gen...' : 'Generate Random'}
                </button>
                {draft.jiraWebhookSecret?.trim() && (
                  <button
                    type="button"
                    onClick={() => copySecret('jira-sec', draft.jiraWebhookSecret)}
                    className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-700 hover:underline"
                  >
                    {copiedField === 'jira-sec' ? (
                      <Check className="h-3 w-3 text-emerald-600" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                  </button>
                )}
              </div>
            </div>
            <div className="relative mt-1">
              <input
                type={showJiraSec ? 'text' : 'password'}
                autoComplete="new-password"
                value={draft.jiraWebhookSecret ?? ''}
                onChange={(e) =>
                  onChange({ jiraWebhookSecret: e.target.value, rotateJiraWebhookSecret: false })
                }
                placeholder={
                  savedConfig?.hasJiraWebhookSecret
                    ? 'Leave blank to keep or Generate Random'
                    : 'Auto-generated CSPRNG if empty'
                }
                className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-3 pr-9 font-mono"
              />
              <button
                type="button"
                onClick={() => setShowJiraSec((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-500 hover:text-ink-900"
                aria-label="Toggle Jira webhook secret visibility"
              >
                {showJiraSec ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>
        </div>

        <p className="text-[10px] text-ink-500">
          Hint: Create Jira tokens at{' '}
          <code className="font-mono">id.atlassian.com/manage-profile/security/api-tokens</code>.
        </p>

        {testResults.jira && (
          <div
            className={`flex items-start gap-2 rounded-md border px-2.5 py-2 text-[11px] font-medium ${
              testResults.jira.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-800'
            }`}
          >
            {testResults.jira.ok ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : (
              <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <span>{testResults.jira.message}</span>
          </div>
        )}
      </div>

      {/* 3. Per-Project AI Engine & API Key */}
      <div className="space-y-3 rounded-lg border border-slate-200 bg-surface-50/70 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-bold text-ink-900">
            <Bot className="h-3.5 w-3.5 text-purple-600" />
            <span>Per-Project AI Provider &amp; Key Override</span>
            <InfoTooltip
              title="Project-Level AI Billing Isolation"
              description="Each project can use its own Gemini, Groq, or Anthropic API key and model override so different teams/clients have completely isolated AI keys and quotas."
            />
          </div>
          {isProd && (
            <button
              type="button"
              disabled={testingKind !== null}
              onClick={() => runLiveTest('ai')}
              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold text-ink-800 hover:bg-slate-50 disabled:opacity-50"
            >
              {testingKind === 'ai' ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <KeyRound className="h-3 w-3 text-purple-600" />
              )}
              Verify AI Key
            </button>
          )}
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2">
          <div>
            <label className="flex items-center font-semibold text-ink-800">
              AI Provider
              <InfoTooltip
                title="LLM Engine"
                description="Choose Inherit to use the server default provider, or select Gemini/Groq (free tiers) or Anthropic for this project specifically."
              />
            </label>
            <select
              value={selectedProvider}
              onChange={(e) =>
                onChange({
                  aiProvider: e.target.value as ProjectCredentialsDraft['aiProvider'],
                })
              }
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
            >
              <option value="inherit">Inherit Global Environment</option>
              <option value="gemini">Google Gemini (Free Tier)</option>
              <option value="groq">Groq Llama/Qwen (Free Tier)</option>
              <option value="anthropic">Anthropic Claude</option>
              <option value="none">Deterministic Local ($0.00)</option>
            </select>
          </div>
          <div>
            <label className="flex items-center font-semibold text-ink-800">
              Model Override (optional)
              <InfoTooltip
                title="Optional Model Name"
                description="Leave blank for cost-optimized routing (uses smaller model for low-risk A1/A3 and stronger model for A2/A4)."
                example="gemini-3.5-flash"
              />
            </label>
            <input
              type="text"
              value={draft.aiModel ?? ''}
              onChange={(e) => onChange({ aiModel: e.target.value })}
              placeholder={AI_MODEL_PLACEHOLDERS[selectedProvider] || 'Optional model slug'}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono"
            />
          </div>
        </div>

        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center font-semibold text-ink-800">
              Project AI API Key (optional)
              <InfoTooltip
                title="Write-Only Encrypted AI Key"
                description="Paste a Gemini (AIza...), Groq (gsk_...), or Anthropic (sk-ant-...) key dedicated to this project. Encrypted with AES-256-GCM at rest. Blank inherits server env key."
              />
            </label>
            {savedConfig?.hasAiApiKey && !draft.clearAiApiKey && (
              <div className="flex items-center gap-2">
                <SavedBadge mask={savedConfig.aiApiKeyMask} />
                <button
                  type="button"
                  onClick={() => onChange({ clearAiApiKey: true, aiApiKey: '' })}
                  className="text-[10px] font-bold text-rose-700 hover:underline"
                >
                  Clear saved
                </button>
              </div>
            )}
            {draft.clearAiApiKey && (
              <button
                type="button"
                onClick={() => onChange({ clearAiApiKey: false })}
                className="text-[10px] font-bold text-amber-700 hover:underline"
              >
                Cleared on save (Undo)
              </button>
            )}
          </div>
          <div className="relative mt-1">
            <input
              type={showAiKey ? 'text' : 'password'}
              autoComplete="new-password"
              disabled={!isProd}
              value={draft.aiApiKey ?? ''}
              onChange={(e) => onChange({ aiApiKey: e.target.value, clearAiApiKey: false })}
              placeholder={
                savedConfig?.hasAiApiKey
                  ? 'Leave blank to keep encrypted AI key, or paste new key to replace'
                  : 'AIza... / gsk_... / sk-ant-... (blank = inherit server key)'
              }
              className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-3 pr-9 font-mono disabled:bg-slate-100 disabled:text-ink-400"
            />
            <button
              type="button"
              onClick={() => setShowAiKey((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-500 hover:text-ink-900"
              aria-label="Toggle AI key visibility"
            >
              {showAiKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
          </div>
          <p className="mt-1 text-[10px] text-ink-500">
            Hint: Free API keys available at{' '}
            <code className="font-mono">aistudio.google.com</code> (Gemini) and{' '}
            <code className="font-mono">console.groq.com</code> (Groq). Paid Claude keys at{' '}
            <code className="font-mono">console.anthropic.com</code>.
          </p>
        </div>

        {testResults.ai && (
          <div
            className={`flex items-start gap-2 rounded-md border px-2.5 py-2 text-[11px] font-medium ${
              testResults.ai.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-800'
            }`}
          >
            {testResults.ai.ok ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : (
              <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <span>{testResults.ai.message}</span>
          </div>
        )}
      </div>
    </div>
  );
}
