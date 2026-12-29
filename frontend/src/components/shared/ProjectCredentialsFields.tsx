'use client';

import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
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
  Plus,
  Sparkles,
  Ticket,
  Trash2,
  Webhook,
  XCircle,
} from 'lucide-react';
import type {
  AiProviderChoice,
  GitProviderChoice,
  ProjectAiKeyProfile,
  ProjectIntegrationConfig,
} from '@/domain/models/types';
import { InfoTooltip } from '@/components/shared/InfoTooltip';
import {
  generateClientRandomSecret,
  type ClientSecretKind,
} from '@/lib/utils/secrets';
import {
  detectGitlabUrlInfo,
  resolveFrontendGitlabBaseUrl,
} from '@/lib/utils/github';

export interface ProjectAiKeyDraft {
  id: string;
  label: string;
  provider: AiProviderChoice;
  model?: string;
  apiKey?: string;
  hasApiKey?: boolean;
  apiKeyMask?: string;
}

export interface ProjectCredentialsDraft {
  gitProvider?: GitProviderChoice;
  gitlabBaseUrl?: string;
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
  aiApiKeys?: ProjectAiKeyDraft[];
  activeAiKeyId?: string;
  aiAutoFallback?: boolean;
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

const AI_MODEL_SUGGESTIONS: Record<AiProviderChoice, string[]> = {
  gemini: ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.5-pro'],
  groq: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'qwen/qwen3-32b'],
  anthropic: ['claude-sonnet-4-6', 'claude-haiku-4-5', 'claude-sonnet-4-20250514'],
};

const PROVIDER_DISPLAY: Record<AiProviderChoice, string> = {
  gemini: 'Gemini',
  groq: 'Groq',
  anthropic: 'Claude',
};

function inferProviderFromRawKey(raw: string): AiProviderChoice | null {
  const clean = raw.trim();
  if (clean.startsWith('AIza')) return 'gemini';
  if (clean.startsWith('gsk_')) return 'groq';
  if (clean.startsWith('sk-ant-')) return 'anthropic';
  return null;
}

export function createInitialAiKeyDraft(
  index = 0,
  provider: AiProviderChoice = 'gemini'
): ProjectAiKeyDraft {
  return {
    id: `llm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}-${index}`,
    label: '',
    provider,
    model: '',
    apiKey: '',
    hasApiKey: false,
  };
}

export function buildCredentialsDraftFromSaved(
  cfg?: ProjectIntegrationConfig,
  fallbackRepo = '',
  fallbackProjectKey = ''
): ProjectCredentialsDraft {
  const savedKeys: ProjectAiKeyDraft[] =
    cfg?.aiApiKeys && cfg.aiApiKeys.length > 0
      ? cfg.aiApiKeys.map((k) => ({
          id: k.id,
          label: k.label,
          provider: k.provider,
          model: k.model || '',
          apiKey: '',
          hasApiKey: Boolean(k.hasApiKey),
          apiKeyMask: k.apiKeyMask,
        }))
      : [];

  return {
    gitProvider: cfg?.gitProvider || 'github',
    gitlabBaseUrl: cfg?.gitlabBaseUrl || 'https://gitlab.com',
    githubRepo: cfg?.githubRepo || fallbackRepo,
    jiraSiteUrl: cfg?.jiraSiteUrl || '',
    jiraProjectKey: cfg?.jiraProjectKey || fallbackProjectKey,
    jiraEmail: cfg?.jiraEmail || '',
    aiProvider: cfg?.aiProvider || 'inherit',
    aiModel: cfg?.aiModel || '',
    aiApiKeys: savedKeys,
    activeAiKeyId: cfg?.activeAiKeyId ?? '',
    aiAutoFallback: Boolean(cfg?.aiAutoFallback),
  };
}

export function buildAiPayloadFromDraft(
  draft: ProjectCredentialsDraft,
  isProd: boolean
): Pick<
  ProjectIntegrationConfig,
  'aiProvider' | 'aiModel' | 'aiApiKey' | 'clearAiApiKey' | 'aiApiKeys' | 'activeAiKeyId' | 'aiAutoFallback'
> {
  const rawList = draft.aiApiKeys ?? [];
  const cleanedKeys: ProjectAiKeyProfile[] = rawList
    .filter((entry) => {
      const hasRawKey = isProd && Boolean(entry.apiKey?.trim());
      const hasSavedKey = Boolean(entry.hasApiKey);
      const hasMeta = Boolean(entry.label?.trim() || entry.model?.trim());
      return hasRawKey || hasSavedKey || hasMeta;
    })
    .map((entry, idx) => ({
      id: entry.id,
      label: entry.label?.trim() || `${PROVIDER_DISPLAY[entry.provider]} Key ${idx + 1}`,
      provider: entry.provider,
      model: entry.model?.trim() || '',
      ...(isProd && entry.apiKey?.trim() ? { apiKey: entry.apiKey.trim() } : {}),
      ...(entry.hasApiKey ? { hasApiKey: true, apiKeyMask: entry.apiKeyMask } : {}),
    }));

  const requestedActiveId = (draft.activeAiKeyId ?? '').trim();
  const activeEntry =
    requestedActiveId && cleanedKeys.some((k) => k.id === requestedActiveId)
      ? cleanedKeys.find((k) => k.id === requestedActiveId)
      : draft.aiProvider !== 'inherit' && draft.aiProvider !== 'none' && cleanedKeys.length > 0
      ? cleanedKeys[0]
      : undefined;

  return {
    aiProvider: activeEntry ? activeEntry.provider : draft.aiProvider || 'inherit',
    aiModel: activeEntry ? activeEntry.model || '' : draft.aiModel?.trim() || '',
    ...(isProd && draft.aiApiKey?.trim() && cleanedKeys.length === 0
      ? { aiApiKey: draft.aiApiKey.trim() }
      : {}),
    ...(draft.clearAiApiKey ? { clearAiApiKey: true } : {}),
    aiApiKeys: cleanedKeys,
    activeAiKeyId: activeEntry ? activeEntry.id : '',
    aiAutoFallback: Boolean(draft.aiAutoFallback),
  };
}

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
  const [visibleAiKeys, setVisibleAiKeys] = useState<Record<string, boolean>>({});

  const [testingKind, setTestingKind] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, TestOutcome>>({});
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

  const aiKeysList: ProjectAiKeyDraft[] =
    draft.aiApiKeys !== undefined
      ? draft.aiApiKeys
      : savedConfig?.aiApiKeys && savedConfig.aiApiKeys.length > 0
      ? savedConfig.aiApiKeys.map((k) => ({
          id: k.id,
          label: k.label,
          provider: k.provider,
          model: k.model || '',
          apiKey: '',
          hasApiKey: Boolean(k.hasApiKey),
          apiKeyMask: k.apiKeyMask,
        }))
      : [
          {
            id: 'llm-key-1',
            label: '',
            provider: 'gemini',
            model: '',
            apiKey: '',
            hasApiKey: false,
          },
        ];

  const activeAiKeyId =
    draft.activeAiKeyId !== undefined
      ? draft.activeAiKeyId
      : savedConfig?.activeAiKeyId ?? '';
  const selectedProvider = draft.aiProvider ?? savedConfig?.aiProvider ?? 'inherit';
  const aiAutoFallback =
    draft.aiAutoFallback !== undefined
      ? draft.aiAutoFallback
      : Boolean(savedConfig?.aiAutoFallback);

  const commitAiKeys = (
    nextList: ProjectAiKeyDraft[],
    nextActiveId?: string,
    nextProviderOverride?: ProjectCredentialsDraft['aiProvider']
  ) => {
    const resolvedActiveId =
      nextActiveId !== undefined
        ? nextActiveId
        : activeAiKeyId && nextList.some((k) => k.id === activeAiKeyId)
        ? activeAiKeyId
        : '';
    const activeEntry = resolvedActiveId
      ? nextList.find((k) => k.id === resolvedActiveId)
      : undefined;

    onChange({
      aiApiKeys: nextList,
      activeAiKeyId: resolvedActiveId,
      aiProvider:
        nextProviderOverride ??
        (activeEntry
          ? activeEntry.provider
          : selectedProvider === 'none'
          ? 'none'
          : 'inherit'),
      aiModel: activeEntry ? activeEntry.model || '' : draft.aiModel ?? '',
      clearAiApiKey: false,
    });
  };

  const handleAddAiKey = () => {
    const usedProviders = new Set(aiKeysList.map((k) => k.provider));
    const nextProvider: AiProviderChoice = !usedProviders.has('gemini')
      ? 'gemini'
      : !usedProviders.has('groq')
      ? 'groq'
      : !usedProviders.has('anthropic')
      ? 'anthropic'
      : 'gemini';
    const newEntry = createInitialAiKeyDraft(aiKeysList.length + 1, nextProvider);
    const nextList = [...aiKeysList, newEntry];
    commitAiKeys(nextList, activeAiKeyId || newEntry.id);
  };

  const handleUpdateAiKey = (
    id: string,
    patch: Partial<ProjectAiKeyDraft>,
    autoActivateIfEmpty = false
  ) => {
    let inferredProvider: AiProviderChoice | null = null;
    if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
      inferredProvider = inferProviderFromRawKey(patch.apiKey);
    }

    const nextList = aiKeysList.map((entry) => {
      if (entry.id !== id) return entry;
      return {
        ...entry,
        ...patch,
        ...(inferredProvider && !patch.provider ? { provider: inferredProvider } : {}),
      };
    });

    const shouldActivate =
      autoActivateIfEmpty &&
      !activeAiKeyId &&
      selectedProvider !== 'none' &&
      Boolean(patch.apiKey?.trim());

    commitAiKeys(nextList, shouldActivate ? id : undefined);
  };

  const handleRemoveAiKey = (id: string) => {
    const nextList = aiKeysList.filter((k) => k.id !== id);
    let nextActiveId = activeAiKeyId;
    if (activeAiKeyId === id) {
      nextActiveId = nextList[0]?.id ?? '';
    }
    commitAiKeys(
      nextList,
      nextActiveId,
      nextActiveId ? undefined : 'inherit'
    );
  };

  const handleMoveAiKey = (index: number, direction: -1 | 1) => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= aiKeysList.length) return;
    const nextList = [...aiKeysList];
    const [moved] = nextList.splice(index, 1);
    nextList.splice(targetIdx, 0, moved);
    commitAiKeys(nextList);
  };

  const repoUrlInfo = detectGitlabUrlInfo(draft.githubRepo ?? savedConfig?.githubRepo);
  const tokenLooksGitlab = Boolean(
    draft.githubToken?.trim().replace(/^Bearer\s+/i, '').startsWith('glpat-')
  );
  const gitProvider: GitProviderChoice =
    draft.gitProvider ??
    (repoUrlInfo.isGitlab || tokenLooksGitlab ? 'gitlab' : undefined) ??
    savedConfig?.gitProvider ??
    'github';
  const isGitlab = gitProvider === 'gitlab';
  const gitlabBaseUrl =
    draft.gitlabBaseUrl !== undefined
      ? draft.gitlabBaseUrl
      : savedConfig?.gitlabBaseUrl || repoUrlInfo.detectedBaseUrl || 'https://gitlab.com';

  const runLiveTest = async (
    kind: 'github' | 'jira' | 'ai',
    aiKeyEntry?: ProjectAiKeyDraft
  ) => {
    const resultKey = kind === 'ai' && aiKeyEntry ? `ai:${aiKeyEntry.id}` : kind;
    if (!isProd) {
      setTestResults((prev) => ({
        ...prev,
        [resultKey]: {
          ok: false,
          message: 'Switch to Live Prod Mode to run live API verification.',
        },
      }));
      return;
    }
    setTestingKind(resultKey);
    try {
      const targetRepo = draft.githubRepo ?? savedConfig?.githubRepo;
      const effectiveGitlabUrl = isGitlab
        ? resolveFrontendGitlabBaseUrl(gitlabBaseUrl, targetRepo)
        : undefined;
      const payload =
        kind === 'github'
          ? {
              kind: isGitlab ? 'gitlab' : 'github',
              projectId,
              gitProvider,
              gitlabBaseUrl: effectiveGitlabUrl,
              githubRepo: targetRepo,
              githubToken: draft.githubToken?.trim() || undefined,
              ...(draft.clearGithubToken ? { clearGithubToken: true } : {}),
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
          : aiKeyEntry
          ? {
              kind: 'ai',
              projectId,
              aiKeyId: aiKeyEntry.hasApiKey ? aiKeyEntry.id : undefined,
              aiProvider: aiKeyEntry.provider,
              aiModel: aiKeyEntry.model?.trim() || undefined,
              aiApiKey: aiKeyEntry.apiKey?.trim() || undefined,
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
        [resultKey]: {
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
        [resultKey]: {
          ok: false,
          message: err instanceof Error ? err.message : 'Network error verifying credentials.',
        },
      }));
    } finally {
      setTestingKind(null);
    }
  };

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

      {/* 1. Git Repository (GitHub / GitLab) Access & Webhook Credentials */}
      <div className="space-y-3 rounded-lg border border-slate-200 bg-surface-50/70 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 font-bold text-ink-900">
              <FolderGit2 className="h-3.5 w-3.5 text-slate-700" />
              <span>{isGitlab ? 'Per-Project GitLab Credentials' : 'Per-Project GitHub Credentials'}</span>
              <InfoTooltip
                title="Isolated Project Git Access"
                description="Choose GitHub or GitLab (GitLab.com or self-hosted). Each project stores its own access token and webhook secret encrypted in AES-256-GCM."
              />
            </div>
            <div
              role="group"
              aria-label="Git Provider"
              className="inline-flex rounded-md border border-slate-200 bg-white p-0.5 text-[10px] font-bold"
            >
              <button
                type="button"
                data-testid="git-provider-github"
                onClick={() => onChange({ gitProvider: 'github' })}
                className={`rounded px-2 py-0.5 transition ${
                  !isGitlab ? 'bg-[#07162E] text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                GitHub
              </button>
              <button
                type="button"
                data-testid="git-provider-gitlab"
                onClick={() =>
                  onChange({
                    gitProvider: 'gitlab',
                    gitlabBaseUrl: resolveFrontendGitlabBaseUrl(
                      gitlabBaseUrl,
                      draft.githubRepo ?? savedConfig?.githubRepo
                    ),
                  })
                }
                className={`rounded px-2 py-0.5 transition ${
                  isGitlab ? 'bg-orange-600 text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                GitLab
              </button>
            </div>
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
              {isGitlab ? 'Verify GitLab Token' : 'Verify GitHub Token'}
            </button>
          )}
        </div>

        {isGitlab && (
          <div>
            <label className="flex items-center font-semibold text-ink-800">
              GitLab Instance URL
              <InfoTooltip
                title="GitLab Host URL"
                description="Use https://gitlab.com for GitLab SaaS or enter your self-hosted GitLab URL."
                example="https://gitlab.com or https://gitlab.company.com"
              />
            </label>
            <input
              type="url"
              data-testid="gitlab-base-url-input"
              value={gitlabBaseUrl}
              onChange={(e) => onChange({ gitlabBaseUrl: e.target.value })}
              placeholder="https://gitlab.com"
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono"
            />
          </div>
        )}

        {!hideGithubRepoField && (
          <div>
            <label className="flex items-center font-semibold text-ink-800">
              {isGitlab
                ? 'GitLab Project Path (group/project or group/subgroup/project)'
                : 'GitHub Repository (owner/repo)'}
              <InfoTooltip
                title={isGitlab ? 'GitLab Project Path' : 'GitHub Repository'}
                description={
                  isGitlab
                    ? 'Full GitLab path (including nested subgroups) or GitLab URL where A2 creates ai/* branches and Merge Requests.'
                    : 'Owner and repo slug where A2 creates ai/* feature branches and Pull Requests.'
                }
                example={isGitlab ? 'team/platform/payments-api' : 'acme-org/payments-api'}
              />
            </label>
            <input
              type="text"
              value={draft.githubRepo ?? ''}
              onChange={(e) => {
                const val = e.target.value;
                const info = detectGitlabUrlInfo(val);
                onChange({
                  githubRepo: val,
                  ...(info.isGitlab ? { gitProvider: 'gitlab' as const } : {}),
                  ...(info.isGitlab && info.detectedBaseUrl
                    ? { gitlabBaseUrl: resolveFrontendGitlabBaseUrl(gitlabBaseUrl, val) }
                    : {}),
                });
              }}
              placeholder={isGitlab ? 'group/project or https://gitlab.com/group/project' : 'owner/repo-name'}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono"
            />
          </div>
        )}

        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center font-semibold text-ink-800">
              {isGitlab ? 'GitLab Access Token (PAT / Project Token)' : 'GitHub Access Token (PAT)'}
              <InfoTooltip
                title={isGitlab ? 'GitLab Token Scope & Encryption' : 'GitHub PAT Scope & Encryption Hint'}
                description={
                  isGitlab
                    ? 'Use a GitLab Personal or Project Access Token (glpat-...) with api + write_repository scopes. Stored write-only using AES-256-GCM.'
                    : 'Use a Fine-grained PAT scoped strictly to this repo with Contents (Read & Write) and Pull Requests (Read & Write). Stored write-only using AES-256-GCM; never returned back to the UI.'
                }
                example={isGitlab ? 'glpat-xxxxxxxxxxxxxxxxxxxx' : 'github_pat_11A... or ghp_...'}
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
              onChange={(e) => {
                const val = e.target.value;
                const looksGitlabToken = val.trim().replace(/^Bearer\s+/i, '').startsWith('glpat-');
                onChange({
                  githubToken: val,
                  clearGithubToken: false,
                  ...(looksGitlabToken && !isGitlab
                    ? {
                        gitProvider: 'gitlab' as const,
                        gitlabBaseUrl: resolveFrontendGitlabBaseUrl(
                          gitlabBaseUrl,
                          draft.githubRepo ?? savedConfig?.githubRepo
                        ),
                      }
                    : {}),
                });
              }}
              placeholder={
                savedConfig?.hasGithubToken
                  ? 'Leave blank to keep encrypted token, or paste new token to rotate'
                  : isGitlab
                  ? 'glpat-... (blank = inherit server GITLAB_TOKEN)'
                  : 'github_pat_... (blank = inherit server GITHUB_TOKEN)'
              }
              className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-3 pr-9 font-mono disabled:bg-slate-100 disabled:text-ink-400"
            />
            <button
              type="button"
              onClick={() => setShowGhPat((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-500 hover:text-ink-900"
              aria-label="Toggle Git token visibility"
            >
              {showGhPat ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
          </div>
          <p className="mt-1 text-[10px] text-ink-500">
            {isGitlab ? (
              <>
                Hint: GitLab Project → Settings → Access Tokens → Role:{' '}
                <code className="font-mono">Developer / Maintainer</code>, Scopes:{' '}
                <code className="font-mono">api</code>,{' '}
                <code className="font-mono">write_repository</code>.
              </>
            ) : (
              <>
                Hint: GitHub Settings → Developer settings → Fine-grained tokens → Repo scopes:{' '}
                <code className="font-mono">Contents: Read/Write</code>,{' '}
                <code className="font-mono">Pull requests: Read/Write</code>.
              </>
            )}
          </p>
        </div>

        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center font-semibold text-ink-800">
              <Webhook className="mr-1 h-3 w-3 text-emerald-600" />
              {isGitlab ? 'GitLab Webhook Secret Token' : 'GitHub Webhook HMAC Secret'}
              <InfoTooltip
                title="CSPRNG Random Webhook Secret"
                description={
                  isGitlab
                    ? 'Random secret verified against the X-Gitlab-Token header on incoming GitLab webhooks (/api/webhooks/gitlab).'
                    : 'Random cryptographic secret used to verify X-Hub-Signature-256 on incoming GitHub webhooks. Click Generate Random for a 24-byte CSPRNG key, or leave blank on creation to auto-generate.'
                }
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

      {/* 3. Per-Project Multi-LLM API Keys & Provider Manager */}
      <div
        data-testid="project-multi-llm-section"
        className="space-y-3 rounded-lg border border-slate-200 bg-surface-50/70 p-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-bold text-ink-900">
            <Bot className="h-3.5 w-3.5 text-purple-600" />
            <span>Per-Project LLM API Keys &amp; Profiles</span>
            <InfoTooltip
              title="Multiple LLM API Keys Per Project"
              description="Add multiple Gemini, Groq, or Anthropic Claude API keys for this project. Pick which key is Active right now, switch anytime in 1 click from the project card, or enable Auto-Fallback if a key hits quota/rate limits."
            />
          </div>
          <button
            type="button"
            data-testid="add-llm-key-btn"
            onClick={handleAddAiKey}
            className="inline-flex items-center gap-1 rounded-md border border-purple-300 bg-purple-50 px-2.5 py-1 text-[11px] font-bold text-purple-800 hover:bg-purple-100"
          >
            <Plus className="h-3 w-3" />
            Add LLM API Key
          </button>
        </div>

        {/* Fallback / Global mode pills when not using a project key */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold text-ink-600">Active Mode:</span>
            <button
              type="button"
              onClick={() => commitAiKeys(aiKeysList, '', 'inherit')}
              className={`rounded-md border px-2 py-0.5 text-[10px] font-bold transition ${
                !activeAiKeyId && selectedProvider === 'inherit'
                  ? 'border-purple-400 bg-purple-100 text-purple-900'
                  : 'border-slate-200 bg-surface-50 text-ink-600 hover:bg-slate-100'
              }`}
            >
              Global Env (Inherit)
            </button>
            <button
              type="button"
              onClick={() => commitAiKeys(aiKeysList, '', 'none')}
              className={`rounded-md border px-2 py-0.5 text-[10px] font-bold transition ${
                !activeAiKeyId && selectedProvider === 'none'
                  ? 'border-slate-500 bg-slate-800 text-white'
                  : 'border-slate-200 bg-surface-50 text-ink-600 hover:bg-slate-100'
              }`}
            >
              Deterministic Local ($0.00)
            </button>
            {activeAiKeyId && (
              <span className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                <Sparkles className="h-2.5 w-2.5" />
                Using Project Key:{' '}
                {aiKeysList.find((k) => k.id === activeAiKeyId)?.label?.trim() ||
                  `${PROVIDER_DISPLAY[aiKeysList.find((k) => k.id === activeAiKeyId)?.provider || 'gemini']} Active`}
              </span>
            )}
          </div>
          {aiKeysList.length >= 2 && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[10px] font-bold text-ink-700">
              <input
                type="checkbox"
                data-testid="ai-auto-fallback-checkbox"
                checked={aiAutoFallback}
                onChange={(e) => onChange({ aiAutoFallback: e.target.checked })}
                className="rounded border-slate-300 text-purple-600 focus:ring-purple-500"
              />
              Auto-fallback on quota / error
            </label>
          )}
        </div>

        {/* Dynamic list of LLM API keys */}
        {aiKeysList.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-300 bg-white p-4 text-center text-[11px] text-ink-500">
            No per-project LLM API keys added yet. Click{' '}
            <button
              type="button"
              onClick={handleAddAiKey}
              className="font-bold text-purple-700 hover:underline"
            >
              + Add LLM API Key
            </button>{' '}
            to configure one or more Gemini, Groq, or Claude keys, or keep using Global Env.
          </div>
        ) : (
          <div className="space-y-2.5">
            {aiKeysList.map((entry, idx) => {
              const isActive = activeAiKeyId === entry.id;
              const isVisible = Boolean(visibleAiKeys[entry.id]);
              const testKey = `ai:${entry.id}`;
              const rowTest = testResults[testKey];
              const suggestions = AI_MODEL_SUGGESTIONS[entry.provider] || [];
              const datalistId = `llm-models-${entry.id}`;

              return (
                <div
                  key={entry.id}
                  data-testid={`llm-key-row-${idx}`}
                  className={`space-y-2.5 rounded-lg border p-3 transition ${
                    isActive
                      ? 'border-purple-300 bg-purple-50/40 ring-1 ring-purple-200'
                      : 'border-slate-200 bg-white'
                  }`}
                >
                  {/* Card Header: Active Selector, Label, Priority, Verify, Delete */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        data-testid={`set-active-llm-key-${idx}`}
                        onClick={() => commitAiKeys(aiKeysList, entry.id, entry.provider)}
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-bold transition ${
                          isActive
                            ? 'border-purple-600 bg-purple-600 text-white'
                            : 'border-slate-300 bg-white text-ink-700 hover:border-purple-400 hover:text-purple-800'
                        }`}
                      >
                        {isActive ? (
                          <>
                            <Check className="h-2.5 w-2.5" /> Active LLM
                          </>
                        ) : (
                          'Set Active'
                        )}
                      </button>
                      <span className="font-mono text-[10px] font-bold text-ink-500">
                        #{idx + 1}
                      </span>
                      {entry.hasApiKey && <SavedBadge mask={entry.apiKeyMask} />}
                    </div>

                    <div className="flex items-center gap-1">
                      {aiKeysList.length > 1 && (
                        <>
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMoveAiKey(idx, -1)}
                            title="Move up (higher priority)"
                            className="rounded border border-slate-200 bg-white p-1 text-ink-600 hover:bg-slate-50 disabled:opacity-30"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === aiKeysList.length - 1}
                            onClick={() => handleMoveAiKey(idx, 1)}
                            title="Move down (lower priority)"
                            className="rounded border border-slate-200 bg-white p-1 text-ink-600 hover:bg-slate-50 disabled:opacity-30"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                        </>
                      )}
                      {isProd && (
                        <button
                          type="button"
                          disabled={testingKind !== null}
                          onClick={() => runLiveTest('ai', entry)}
                          className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[10px] font-bold text-ink-800 hover:bg-slate-50 disabled:opacity-50"
                        >
                          {testingKind === testKey ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <KeyRound className="h-3 w-3 text-purple-600" />
                          )}
                          Verify
                        </button>
                      )}
                      <button
                        type="button"
                        data-testid={`remove-llm-key-${idx}`}
                        onClick={() => handleRemoveAiKey(entry.id)}
                        title="Remove this LLM API key"
                        className="rounded border border-rose-200 bg-rose-50 p-1 text-rose-700 hover:bg-rose-100"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  {/* Row 1: Label, Provider, Model */}
                  <div className="grid gap-2 sm:grid-cols-3">
                    <div>
                      <label className="block font-semibold text-ink-700">
                        Key Name / Label
                      </label>
                      <input
                        type="text"
                        data-testid={`llm-key-label-${idx}`}
                        value={entry.label}
                        onChange={(e) => handleUpdateAiKey(entry.id, { label: e.target.value })}
                        placeholder={`e.g., ${PROVIDER_DISPLAY[entry.provider]} ${idx === 0 ? 'Primary' : `Backup ${idx}`}`}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-ink-700">AI Provider</label>
                      <select
                        data-testid={`llm-key-provider-${idx}`}
                        value={entry.provider}
                        onChange={(e) =>
                          handleUpdateAiKey(entry.id, {
                            provider: e.target.value as AiProviderChoice,
                          })
                        }
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                      >
                        <option value="gemini">Google Gemini (Free Tier)</option>
                        <option value="groq">Groq Llama/Qwen (Free Tier)</option>
                        <option value="anthropic">Anthropic Claude</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-semibold text-ink-700">
                        Model Override (optional)
                      </label>
                      <input
                        type="text"
                        list={datalistId}
                        data-testid={`llm-key-model-${idx}`}
                        value={entry.model ?? ''}
                        onChange={(e) => handleUpdateAiKey(entry.id, { model: e.target.value })}
                        placeholder={AI_MODEL_PLACEHOLDERS[entry.provider] || 'Optional model slug'}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                      />
                      <datalist id={datalistId}>
                        {suggestions.map((m) => (
                          <option key={m} value={m} />
                        ))}
                      </datalist>
                    </div>
                  </div>

                  {/* Row 2: API Key Input */}
                  <div>
                    <label className="block font-semibold text-ink-700">
                      API Key {entry.hasApiKey ? '(leave blank to keep encrypted key)' : ''}
                    </label>
                    <div className="relative mt-1">
                      <input
                        type={isVisible ? 'text' : 'password'}
                        autoComplete="new-password"
                        disabled={!isProd}
                        data-testid={`llm-key-secret-${idx}`}
                        value={entry.apiKey ?? ''}
                        onChange={(e) =>
                          handleUpdateAiKey(entry.id, { apiKey: e.target.value }, true)
                        }
                        placeholder={
                          entry.hasApiKey
                            ? 'Leave blank to keep encrypted key, or paste new key to rotate'
                            : 'AIza... / gsk_... / sk-ant-... (blank = inherit server key)'
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-3 pr-9 font-mono disabled:bg-slate-100 disabled:text-ink-400"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setVisibleAiKeys((prev) => ({ ...prev, [entry.id]: !prev[entry.id] }))
                        }
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-500 hover:text-ink-900"
                        aria-label={`Toggle visibility for LLM key ${idx + 1}`}
                      >
                        {isVisible ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  {rowTest && (
                    <div
                      className={`flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-[11px] font-medium ${
                        rowTest.ok
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                          : 'border-rose-200 bg-rose-50 text-rose-800'
                      }`}
                    >
                      {rowTest.ok ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>{rowTest.message}</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <p className="text-[10px] text-ink-500">
          Tip: Add multiple keys across Gemini (<code className="font-mono">aistudio.google.com</code>),
          Groq (<code className="font-mono">console.groq.com</code>), or Anthropic (
          <code className="font-mono">console.anthropic.com</code>) — or even multiple keys for the
          same provider — and switch anytime with 1 click! All keys are encrypted with AES-256-GCM at rest.
        </p>
      </div>
    </div>
  );
}
