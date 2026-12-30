'use client';

import React, { useRef, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  FolderGit2,
  GitBranch,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type {
  GitProviderChoice,
  Project,
  Repository,
  RepositoryInput,
  RepositoryRole,
} from '@/domain/models/types';
import {
  detectGitlabUrlInfo,
  normalizeGithubRepoSlug,
  resolveFrontendGitlabBaseUrl,
} from '@/lib/utils/github';
import { BranchSelectCombobox } from '@/components/shared/BranchSelectCombobox';

export interface DraftRepoEntry {
  key: string;
  role: RepositoryRole;
  label: string;
  fullName: string;
  gitProvider: GitProviderChoice;
  gitlabBaseUrl: string;
  workingBranch: string;
  protectedBranch: string;
  routingTags: string;
  techStack: string;
  testCommand: string;
  gitToken: string;
  branches: Array<{ name: string; protected: boolean }>;
  loadingBranches: boolean;
  branchNotice: { tone: 'ok' | 'warn' | 'error'; text: string } | null;
  hasLiveBranches?: boolean;
  branchDropdownTrigger?: number;
  suggestedRepos?: string[];
  showTokenOverride?: boolean;
}

export const REPO_ROLE_OPTIONS: Array<{
  value: RepositoryRole;
  label: string;
  badgeClass: string;
  defaultTags: string;
  defaultStack: string;
}> = [
  {
    value: 'web',
    label: 'Web / Frontend',
    badgeClass: 'bg-sky-100 text-sky-800 border-sky-200',
    defaultTags: 'web, frontend',
    defaultStack: 'TypeScript, Next.js, React',
  },
  {
    value: 'mobile',
    label: 'Mobile (iOS / Android)',
    badgeClass: 'bg-purple-100 text-purple-800 border-purple-200',
    defaultTags: 'mobile, ios, android',
    defaultStack: 'Flutter, Dart',
  },
  {
    value: 'backend',
    label: 'Backend / API',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    defaultTags: 'backend, api',
    defaultStack: 'Node.js, TypeScript, PostgreSQL',
  },
  {
    value: 'shared',
    label: 'Shared / SDK',
    badgeClass: 'bg-indigo-100 text-indigo-800 border-indigo-200',
    defaultTags: 'shared, sdk',
    defaultStack: 'TypeScript',
  },
  {
    value: 'infra',
    label: 'Infra / DevOps',
    badgeClass: 'bg-amber-100 text-amber-800 border-amber-200',
    defaultTags: 'infra, devops',
    defaultStack: 'Docker, Kubernetes',
  },
  {
    value: 'other',
    label: 'General / Other',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
    defaultTags: '',
    defaultStack: '',
  },
];

export function getRepoRoleBadge(role?: RepositoryRole): { label: string; className: string } {
  const found = REPO_ROLE_OPTIONS.find((r) => r.value === (role || 'other'));
  const shortLabel = role && role !== 'other' ? role.toUpperCase() : 'REPO';
  return {
    label: shortLabel,
    className: found?.badgeClass || 'bg-slate-100 text-slate-700 border-slate-200',
  };
}

export function createEmptyDraftRepo(
  role: RepositoryRole = 'web',
  defaults?: { workingBranch?: string; protectedBranch?: string; gitProvider?: GitProviderChoice }
): DraftRepoEntry {
  const preset = REPO_ROLE_OPTIONS.find((r) => r.value === role);
  return {
    key: `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    role,
    label: '',
    fullName: '',
    gitProvider: defaults?.gitProvider || 'github',
    gitlabBaseUrl: '',
    workingBranch: defaults?.workingBranch || 'develop',
    protectedBranch: defaults?.protectedBranch || 'master',
    routingTags: preset?.defaultTags || '',
    techStack: preset?.defaultStack || '',
    testCommand: '',
    gitToken: '',
    branches: [],
    loadingBranches: false,
    branchNotice: null,
    hasLiveBranches: false,
    branchDropdownTrigger: 0,
    suggestedRepos: [],
    showTokenOverride: false,
  };
}

function splitCsv(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

interface MultiRepoSetupBuilderProps {
  repos: DraftRepoEntry[];
  onChange: (next: DraftRepoEntry[]) => void;
  defaultOwner?: string;
  projectGitToken?: string;
  projectGitProvider?: GitProviderChoice;
  projectGitlabBaseUrl?: string;
  isProd: boolean;
}

/**
 * Multi-Repository Setup Builder rendered inside the "Add New Project" modal.
 * Lets users configure 1 or many repos (Web, Mobile, Backend, Shared) during initial project setup
 * with per-repo branch loading, role badges, Jira routing tags, and duplicate/branch safety checks.
 */
export function MultiRepoSetupBuilder({
  repos,
  onChange,
  defaultOwner = '',
  projectGitToken,
  projectGitProvider = 'github',
  projectGitlabBaseUrl,
  isProd,
}: MultiRepoSetupBuilderProps) {
  const reposRef = useRef(repos);
  reposRef.current = repos;

  const updateByKey = (rowKey: string, patch: Partial<DraftRepoEntry>) => {
    const next = reposRef.current.map((r) => (r.key === rowKey ? { ...r, ...patch } : r));
    reposRef.current = next;
    onChange(next);
  };

  const updateAt = (index: number, patch: Partial<DraftRepoEntry>) => {
    const target = reposRef.current[index];
    if (!target) return;
    updateByKey(target.key, patch);
  };

  const handleAddRepoRow = (role?: RepositoryRole) => {
    const current = reposRef.current;
    const usedRoles = new Set(current.map((r) => r.role));
    const nextRole: RepositoryRole =
      role ??
      (!usedRoles.has('web')
        ? 'web'
        : !usedRoles.has('backend')
        ? 'backend'
        : !usedRoles.has('mobile')
        ? 'mobile'
        : 'shared');
    const next = [
      ...current,
      createEmptyDraftRepo(nextRole, {
        gitProvider: projectGitProvider,
      }),
    ];
    reposRef.current = next;
    onChange(next);
  };

  const handleRemoveRow = (index: number) => {
    if (reposRef.current.length <= 1) return;
    const next = reposRef.current.filter((_, i) => i !== index);
    reposRef.current = next;
    onChange(next);
  };

  const handleLoadBranches = async (index: number, repoPathOverride?: string) => {
    const row = reposRef.current[index];
    if (!row) return;
    const rowKey = row.key;
    const rawInput = (repoPathOverride ?? row.fullName).trim();
    const token = isProd ? (row.gitToken.trim() || projectGitToken?.trim() || '') : '';
    const urlInfo = detectGitlabUrlInfo(rawInput);
    const tokenLooksGitlab = token.replace(/^Bearer\s+/i, '').startsWith('glpat-');
    const isGitlab =
      row.gitProvider === 'gitlab' ||
      projectGitProvider === 'gitlab' ||
      urlInfo.isGitlab ||
      tokenLooksGitlab;
    const repoSlug = isGitlab
      ? rawInput
      : normalizeGithubRepoSlug(rawInput, defaultOwner);
    if (!repoSlug) {
      updateByKey(rowKey, {
        branchNotice: {
          tone: 'error',
          text: isGitlab
            ? 'Enter a valid GitLab path (group/project) or URL first.'
            : 'Enter a valid GitHub repo (owner/repo) or URL first.',
        },
      });
      return;
    }

    const gitlabUrl = isGitlab
      ? resolveFrontendGitlabBaseUrl(row.gitlabBaseUrl || projectGitlabBaseUrl, rawInput)
      : undefined;

    updateByKey(rowKey, {
      fullName: isGitlab ? rawInput : repoSlug,
      ...(isGitlab ? { gitProvider: 'gitlab' as const, gitlabBaseUrl: gitlabUrl || '' } : {}),
      loadingBranches: true,
      branchNotice: null,
      suggestedRepos: [],
    });

    try {
      const qs = new URLSearchParams({ repo: repoSlug });
      if (isGitlab) {
        qs.set('gitProvider', 'gitlab');
        if (gitlabUrl) qs.set('gitlabBaseUrl', gitlabUrl);
      }

      const res = token
        ? await fetch('/api/prod/github/branches', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              repo: repoSlug,
              githubToken: token,
              gitProvider: isGitlab ? 'gitlab' : 'github',
              gitlabBaseUrl: gitlabUrl,
            }),
          })
        : await fetch(`/api/prod/github/branches?${qs.toString()}`, { cache: 'no-store' });

      const json = await res.json().catch(() => ({}));
      const latestRow = reposRef.current.find((r) => r.key === rowKey);
      if (!latestRow) return;

      if (!res.ok || !json?.ok) {
        updateByKey(rowKey, {
          loadingBranches: false,
          hasLiveBranches: false,
          branchNotice: {
            tone: 'error',
            text: json?.error?.message || `Could not load branches (HTTP ${res.status}).`,
          },
        });
        return;
      }

      const list = Array.isArray(json.data?.branches)
        ? (json.data.branches as Array<{ name: string; protected: boolean }>)
        : [];
      const isLive = json.data?.source === 'github' || json.data?.source === 'gitlab-live';
      const suggested = Array.isArray(json.data?.suggestedRepos)
        ? (json.data.suggestedRepos as string[]).filter((s) => typeof s === 'string' && s.trim())
        : [];

      if (isLive) {
        const names = list.map((b) => b.name);
        const detectedMaster =
          json.data?.defaultBranch ||
          names.find((n) => n === 'main' || n === 'master') ||
          latestRow.protectedBranch ||
          'master';
        const existingWorkingValid =
          latestRow.workingBranch &&
          names.includes(latestRow.workingBranch) &&
          !['main', 'master', detectedMaster.toLowerCase()].includes(
            latestRow.workingBranch.toLowerCase()
          );
        const detectedWorking = existingWorkingValid
          ? latestRow.workingBranch
          : names.find((n) => n === 'develop') ||
            names.find((n) => n === 'dev') ||
            names.find(
              (n) => n !== detectedMaster && !['main', 'master'].includes(n.toLowerCase())
            ) ||
            latestRow.workingBranch ||
            'develop';

        const canonicalRepo =
          isGitlab && typeof json.data?.repo === 'string' && json.data.repo.includes('/')
            ? json.data.repo
            : latestRow.fullName;

        updateByKey(rowKey, {
          fullName: canonicalRepo,
          loadingBranches: false,
          branches: list,
          hasLiveBranches: true,
          suggestedRepos: [],
          protectedBranch: detectedMaster,
          workingBranch: detectedWorking,
          branchDropdownTrigger: (latestRow.branchDropdownTrigger || 0) + 1,
          branchNotice: {
            tone: json.data?.warning ? 'warn' : 'ok',
            text: json.data?.warning
              ? `Loaded ${list.length} live branch(es) from ${json.data?.repo || repoSlug} — ${json.data.warning}`
              : `Loaded ${list.length} live branch(es) from ${json.data?.repo || repoSlug}. Select your branch below.`,
          },
        });
      } else {
        updateByKey(rowKey, {
          loadingBranches: false,
          branches: list,
          hasLiveBranches: false,
          suggestedRepos: suggested,
          ...(json.data?.singleRepoTokenHint && isProd ? { showTokenOverride: true } : {}),
          branchNotice: {
            tone: json.data?.error ? 'error' : 'warn',
            text: json.data?.error
              ? `Could not fetch live branches: ${json.data.error}`
              : 'Using default branch presets (connect access token to inspect private repo branches).',
          },
        });
      }
    } catch {
      updateByKey(rowKey, {
        loadingBranches: false,
        hasLiveBranches: false,
        branchNotice: { tone: 'error', text: 'Network error fetching branches.' },
      });
    }
  };

  return (
    <div className="space-y-2.5 rounded-xl border border-slate-200 bg-surface-50/70 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5 text-xs font-extrabold text-ink-900">
            <FolderGit2 className="h-3.5 w-3.5 text-blue-600" />
            Project Repositories ({repos.length}) *
          </div>
          <p className="text-[10px] text-ink-500">
            Add 1 or multiple repositories (Web, Mobile, Backend). Each repo gets its own branch policy &amp; Jira routing tags so agents never edit the wrong repo.
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            onClick={() => handleAddRepoRow('web')}
            className="inline-flex items-center gap-0.5 rounded-md border border-sky-200 bg-sky-50 px-2 py-1 text-[10px] font-bold text-sky-800 hover:bg-sky-100"
          >
            + Web
          </button>
          <button
            type="button"
            onClick={() => handleAddRepoRow('mobile')}
            className="inline-flex items-center gap-0.5 rounded-md border border-purple-200 bg-purple-50 px-2 py-1 text-[10px] font-bold text-purple-800 hover:bg-purple-100"
          >
            + Mobile
          </button>
          <button
            type="button"
            onClick={() => handleAddRepoRow('backend')}
            className="inline-flex items-center gap-0.5 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[10px] font-bold text-emerald-800 hover:bg-emerald-100"
          >
            + Backend
          </button>
          <button
            type="button"
            data-testid="setup-add-repo-btn"
            onClick={() => handleAddRepoRow()}
            className="inline-flex items-center gap-1 rounded-md border border-blue-300 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-800 hover:bg-blue-100"
          >
            <Plus className="h-3 w-3" /> Add Repository
          </button>
        </div>
      </div>

      <div className="space-y-2.5">
        {repos.map((row, idx) => {
          const badge = getRepoRoleBadge(row.role);
          const rowIsGitlab =
            row.gitProvider === 'gitlab' ||
            projectGitProvider === 'gitlab' ||
            detectGitlabUrlInfo(row.fullName).isGitlab;
          return (
            <div
              key={row.key}
              data-testid={`setup-repo-row-${idx}`}
              className="rounded-lg border border-slate-200 bg-white p-3 shadow-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-extrabold uppercase ${badge.className}`}
                  >
                    {badge.label}
                  </span>
                  <span className="text-[11px] font-bold text-ink-800">
                    Repository #{idx + 1}
                    {idx === 0 ? ' (Primary)' : ''}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {isProd && (
                    <button
                      type="button"
                      onClick={() =>
                        updateByKey(row.key, { showTokenOverride: !row.showTokenOverride })
                      }
                      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold transition ${
                        row.gitToken.trim()
                          ? 'bg-purple-50 text-purple-700 hover:bg-purple-100'
                          : 'text-slate-500 hover:bg-slate-100 hover:text-ink-800'
                      }`}
                      title="Optional per-repo access token (useful if this GitLab repo uses its own Project Access Token)"
                    >
                      <KeyRound className="h-3 w-3" />
                      {row.gitToken.trim() ? 'Custom Token' : 'Repo Token'}
                    </button>
                  )}
                  {repos.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleRemoveRow(idx)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold text-rose-600 hover:bg-rose-50"
                    >
                      <Trash2 className="h-3 w-3" /> Remove
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-2 grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-bold text-ink-700">Layer / Role *</label>
                  <select
                    value={row.role}
                    onChange={(e) => {
                      const nextRole = e.target.value as RepositoryRole;
                      const preset = REPO_ROLE_OPTIONS.find((r) => r.value === nextRole);
                      updateAt(idx, {
                        role: nextRole,
                        routingTags: row.routingTags || preset?.defaultTags || '',
                        techStack: row.techStack || preset?.defaultStack || '',
                      });
                    }}
                    className="mt-0.5 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-[11px]"
                  >
                    {REPO_ROLE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-ink-700">
                    Display Label <span className="font-normal text-ink-400">(optional)</span>
                  </label>
                  <input
                    type="text"
                    value={row.label}
                    onChange={(e) => updateAt(idx, { label: e.target.value })}
                    placeholder={
                      row.role === 'web'
                        ? 'e.g., Customer Web App'
                        : row.role === 'mobile'
                        ? 'e.g., iOS & Android App'
                        : 'e.g., Core API Server'
                    }
                    className="mt-0.5 w-full rounded-md border border-slate-300 px-2 py-1.5 text-[11px]"
                  />
                </div>
              </div>

              <div className="mt-2">
                <label className="block text-[10px] font-bold text-ink-700">
                  {rowIsGitlab
                    ? 'GitLab Project Path (group/project or full URL) *'
                    : 'Repository (owner/repo or URL) *'}
                </label>
                <div className="mt-0.5 flex gap-1.5">
                  <input
                    required
                    type="text"
                    value={row.fullName}
                    onChange={(e) => {
                      const val = e.target.value;
                      const info = detectGitlabUrlInfo(val);
                      updateAt(idx, {
                        fullName: val,
                        suggestedRepos: [],
                        ...(info.isGitlab
                          ? {
                              gitProvider: 'gitlab' as const,
                              gitlabBaseUrl: resolveFrontendGitlabBaseUrl(
                                row.gitlabBaseUrl || projectGitlabBaseUrl,
                                val
                              ),
                            }
                          : {}),
                      });
                    }}
                    placeholder={
                      rowIsGitlab
                        ? 'group/project or https://gitlab.com/group/project'
                        : defaultOwner
                        ? `${defaultOwner}/app-${row.role}`
                        : `owner/app-${row.role}`
                    }
                    className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 font-mono text-[11px]"
                  />
                  <button
                    type="button"
                    onClick={() => void handleLoadBranches(idx)}
                    disabled={row.loadingBranches || !row.fullName.trim()}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-[10px] font-bold text-ink-800 hover:bg-slate-100 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${row.loadingBranches ? 'animate-spin' : ''}`}
                    />
                    Branches
                  </button>
                </div>
                {row.branchNotice && (
                  <p
                    className={`mt-1 text-[10px] font-medium ${
                      row.branchNotice.tone === 'ok'
                        ? 'text-emerald-700'
                        : row.branchNotice.tone === 'error'
                        ? 'text-rose-700'
                        : 'text-amber-700'
                    }`}
                  >
                    {row.branchNotice.text}
                  </p>
                )}
                {row.suggestedRepos && row.suggestedRepos.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1">
                    <span className="text-[10px] font-semibold text-ink-600">
                      Accessible projects:
                    </span>
                    {row.suggestedRepos.map((repoPath) => (
                      <button
                        key={repoPath}
                        type="button"
                        onClick={() => void handleLoadBranches(idx, repoPath)}
                        className="rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-blue-800 hover:bg-blue-100"
                      >
                        {repoPath}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {isProd && row.showTokenOverride && (
                <div className="mt-2 rounded-md border border-purple-200 bg-purple-50/50 p-2">
                  <label className="block text-[10px] font-bold text-purple-900">
                    Per-Repo Access Token Override (optional — AES-256-GCM encrypted)
                  </label>
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={row.gitToken}
                    onChange={(e) => updateAt(idx, { gitToken: e.target.value })}
                    placeholder="Leave blank to inherit Project token, or paste this repo's glpat-... / ghp_... token"
                    className="mt-1 w-full rounded-md border border-purple-200 bg-white px-2 py-1 font-mono text-[11px]"
                  />
                </div>
              )}

              <div className="mt-2 grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-bold text-rose-800">
                    Protected Master *
                  </label>
                  <BranchSelectCombobox
                    required
                    size="sm"
                    variant="protected"
                    value={row.protectedBranch}
                    onChange={(nextVal) => updateAt(idx, { protectedBranch: nextVal })}
                    branches={row.branches}
                    hasLiveBranches={Boolean(row.hasLiveBranches)}
                    loading={row.loadingBranches}
                    placeholder="master or main"
                    dataTestId={`setup-repo-protected-branch-${idx}`}
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-emerald-800">
                    Working PR Branch *
                  </label>
                  <BranchSelectCombobox
                    required
                    size="sm"
                    variant="working"
                    value={row.workingBranch}
                    onChange={(nextVal) => updateAt(idx, { workingBranch: nextVal })}
                    branches={row.branches}
                    protectedBranchName={row.protectedBranch}
                    hasLiveBranches={Boolean(row.hasLiveBranches)}
                    loading={row.loadingBranches}
                    autoOpenTrigger={row.branchDropdownTrigger || 0}
                    placeholder="develop"
                    dataTestId={`setup-repo-working-branch-${idx}`}
                  />
                </div>
              </div>

              <div className="mt-2 grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-bold text-ink-700">
                    Jira Routing Tags <span className="font-normal text-ink-400">(components/labels)</span>
                  </label>
                  <input
                    type="text"
                    value={row.routingTags}
                    onChange={(e) => updateAt(idx, { routingTags: e.target.value })}
                    placeholder="web, frontend"
                    className="mt-0.5 w-full rounded-md border border-slate-300 px-2 py-1 text-[11px]"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-ink-700">
                    Repo Tech Stack
                  </label>
                  <input
                    type="text"
                    value={row.techStack}
                    onChange={(e) => updateAt(idx, { techStack: e.target.value })}
                    placeholder="React, Next.js"
                    className="mt-0.5 w-full rounded-md border border-slate-300 px-2 py-1 text-[11px]"
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface ProjectRepositoriesPanelProps {
  project: Project;
  isProd: boolean;
  defaultOwner?: string;
  onAddRepo: (
    projectId: string,
    repo: RepositoryInput
  ) => Promise<{ ok: boolean; message: string }>;
  onUpdateRepo: (
    projectId: string,
    repoId: string,
    updates: Partial<RepositoryInput>
  ) => Promise<{ ok: boolean; message: string }>;
  onRemoveRepo: (
    projectId: string,
    repoId: string,
    options?: { archiveOnly?: boolean }
  ) => Promise<{ ok: boolean; message: string }>;
}

/**
 * Full Multi-Repository Management Card shown on the Project Detail view.
 * Allows adding Web/Mobile/Backend repos anytime, editing per-repo branch/tags/token override,
 * and archiving or safely deleting repositories.
 */
export function ProjectRepositoriesPanel({
  project,
  isProd,
  defaultOwner = '',
  onAddRepo,
  onUpdateRepo,
  onRemoveRepo,
}: ProjectRepositoriesPanelProps) {
  const [modalMode, setModalMode] = useState<'add' | 'edit' | null>(null);
  const [editingRepo, setEditingRepo] = useState<Repository | null>(null);
  const [role, setRole] = useState<RepositoryRole>('web');
  const [label, setLabel] = useState('');
  const [fullName, setFullName] = useState('');
  const [gitProvider, setGitProvider] = useState<GitProviderChoice>('github');
  const [gitlabBaseUrl, setGitlabBaseUrl] = useState('');
  const [workingBranch, setWorkingBranch] = useState('develop');
  const [protectedBranch, setProtectedBranch] = useState('master');
  const [routingTags, setRoutingTags] = useState('');
  const [techStack, setTechStack] = useState('');
  const [testCommand, setTestCommand] = useState('');
  const [description, setDescription] = useState('');
  const [gitToken, setGitToken] = useState('');
  const [clearGitToken, setClearGitToken] = useState(false);
  const [isDefault, setIsDefault] = useState(false);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [modalBranches, setModalBranches] = useState<Array<{ name: string; protected: boolean }>>([]);
  const [modalHasLiveBranches, setModalHasLiveBranches] = useState(false);
  const [modalBranchDropdownTrigger, setModalBranchDropdownTrigger] = useState(0);
  const [modalSuggestedRepos, setModalSuggestedRepos] = useState<string[]>([]);
  const [loadingModalBranches, setLoadingModalBranches] = useState(false);
  const [modalBranchNotice, setModalBranchNotice] = useState<{
    tone: 'ok' | 'warn' | 'error';
    text: string;
  } | null>(null);
  const [busyRepoId, setBusyRepoId] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);

  const openAddModal = () => {
    const usedRoles = new Set(project.repositories.map((r) => r.role));
    const suggestedRole: RepositoryRole = !usedRoles.has('web')
      ? 'web'
      : !usedRoles.has('backend')
      ? 'backend'
      : !usedRoles.has('mobile')
      ? 'mobile'
      : 'shared';
    const preset = REPO_ROLE_OPTIONS.find((r) => r.value === suggestedRole);
    setEditingRepo(null);
    setRole(suggestedRole);
    setLabel('');
    setFullName('');
    setGitProvider(project.integrationConfig?.gitProvider || 'github');
    setGitlabBaseUrl(project.integrationConfig?.gitlabBaseUrl || '');
    setWorkingBranch(project.integrationConfig?.workingBranch || 'develop');
    setProtectedBranch(project.integrationConfig?.protectedBranch || 'master');
    setRoutingTags(preset?.defaultTags || '');
    setTechStack(preset?.defaultStack || '');
    setTestCommand('');
    setDescription('');
    setGitToken('');
    setClearGitToken(false);
    setIsDefault(project.repositories.length === 0);
    setModalBranches([]);
    setModalHasLiveBranches(false);
    setModalBranchDropdownTrigger(0);
    setModalSuggestedRepos([]);
    setModalBranchNotice(null);
    setModalError(null);
    setModalMode('add');
  };

  const openEditModal = (repo: Repository) => {
    const primaryProtected =
      repo.protectedBranches?.find((b) => ['master', 'main'].includes(b.toLowerCase())) ||
      project.integrationConfig?.protectedBranch ||
      'master';
    setEditingRepo(repo);
    setRole(repo.role || 'other');
    setLabel(repo.label || '');
    setFullName(repo.fullName);
    setGitProvider(repo.gitProvider || project.integrationConfig?.gitProvider || 'github');
    setGitlabBaseUrl(repo.gitlabBaseUrl || project.integrationConfig?.gitlabBaseUrl || '');
    setWorkingBranch(repo.defaultBranch || 'develop');
    setProtectedBranch(primaryProtected);
    setRoutingTags((repo.routingTags || []).join(', '));
    setTechStack((repo.techStack || []).join(', '));
    setTestCommand(repo.testCommand || '');
    setDescription(repo.description || '');
    setGitToken('');
    setClearGitToken(false);
    setIsDefault(Boolean(repo.isDefault));
    setModalBranches([]);
    setModalHasLiveBranches(false);
    setModalBranchDropdownTrigger(0);
    setModalSuggestedRepos([]);
    setModalBranchNotice(null);
    setModalError(null);
    setModalMode('edit');
  };

  const handleLoadModalBranches = async (repoPathOverride?: string) => {
    const rawName = (repoPathOverride ?? fullName).trim();
    if (repoPathOverride) {
      setFullName(rawName);
    }
    const urlInfo = detectGitlabUrlInfo(rawName);
    const tokenTrimmed = isProd ? gitToken.trim() : '';
    const tokenLooksGitlab = tokenTrimmed.replace(/^Bearer\s+/i, '').startsWith('glpat-');
    const isGitlab = gitProvider === 'gitlab' || urlInfo.isGitlab || tokenLooksGitlab;
    const repoSlug = isGitlab
      ? rawName
      : normalizeGithubRepoSlug(rawName, defaultOwner);
    if (!repoSlug) {
      setModalBranchNotice({
        tone: 'error',
        text: isGitlab
          ? 'Enter a valid GitLab path (group/project) or URL first.'
          : 'Enter a valid GitHub repo (owner/repo) or URL first.',
      });
      return;
    }

    const effectiveGitlabUrl = isGitlab
      ? resolveFrontendGitlabBaseUrl(
          gitlabBaseUrl || project.integrationConfig?.gitlabBaseUrl,
          rawName
        )
      : undefined;

    if (isGitlab && gitProvider !== 'gitlab') {
      setGitProvider('gitlab');
      if (effectiveGitlabUrl) setGitlabBaseUrl(effectiveGitlabUrl);
    }

    setLoadingModalBranches(true);
    setModalBranchNotice(null);
    setModalSuggestedRepos([]);
    try {
      const res = await fetch('/api/prod/github/branches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repo: repoSlug,
          projectId: project.id,
          repoId: editingRepo?.id,
          gitProvider: isGitlab ? 'gitlab' : 'github',
          gitlabBaseUrl: effectiveGitlabUrl,
          ...(tokenTrimmed ? { githubToken: tokenTrimmed } : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) {
        setModalHasLiveBranches(false);
        setModalBranchNotice({
          tone: 'error',
          text: json?.error?.message || `Could not fetch branches (HTTP ${res.status}).`,
        });
        return;
      }

      const list = Array.isArray(json.data?.branches)
        ? (json.data.branches as Array<{ name: string; protected: boolean }>)
        : [];
      const isLive = json.data?.source === 'github' || json.data?.source === 'gitlab-live';
      const suggested = Array.isArray(json.data?.suggestedRepos)
        ? (json.data.suggestedRepos as string[]).filter((s) => typeof s === 'string' && s.trim())
        : [];
      setModalBranches(list);
      setModalHasLiveBranches(isLive);

      if (isLive) {
        const names = list.map((b) => b.name);
        const detectedMaster =
          json.data?.defaultBranch ||
          names.find((n) => n === 'main' || n === 'master') ||
          protectedBranch;
        const existingWorkingValid =
          workingBranch &&
          names.includes(workingBranch) &&
          !['main', 'master', (detectedMaster || '').toLowerCase()].includes(
            workingBranch.toLowerCase()
          );
        const detectedWorking = existingWorkingValid
          ? workingBranch
          : names.find((n) => n === 'develop') ||
            names.find((n) => n === 'dev') ||
            names.find(
              (n) => n !== detectedMaster && !['main', 'master'].includes(n.toLowerCase())
            ) ||
            workingBranch;
        if (isGitlab && typeof json.data?.repo === 'string' && json.data.repo.includes('/')) {
          setFullName(json.data.repo);
        }
        if (detectedMaster) setProtectedBranch(detectedMaster);
        if (detectedWorking) setWorkingBranch(detectedWorking);
        setModalSuggestedRepos([]);
        setModalBranchDropdownTrigger((c) => c + 1);
        setModalBranchNotice({
          tone: json.data?.warning ? 'warn' : 'ok',
          text: json.data?.warning
            ? `Loaded ${list.length} live branch(es) from ${json.data?.repo || repoSlug} — ${json.data.warning}`
            : `Loaded ${list.length} live branch(es) from ${json.data?.repo || repoSlug}. Select your branch below.`,
        });
      } else {
        setModalSuggestedRepos(suggested);
        setModalBranchNotice({
          tone: json.data?.error ? 'error' : 'warn',
          text: json.data?.error
            ? `Could not fetch live branches: ${json.data.error}`
            : 'Using default branch presets (add a valid access token for private repos).',
        });
      }
    } catch {
      setModalHasLiveBranches(false);
      setModalBranchNotice({ tone: 'error', text: 'Network error fetching branches.' });
    } finally {
      setLoadingModalBranches(false);
    }
  };

  const handleSaveModal = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    const urlInfo = detectGitlabUrlInfo(fullName);
    const effectiveProvider: GitProviderChoice =
      gitProvider === 'gitlab' || urlInfo.isGitlab ? 'gitlab' : 'github';
    const cleanSlug =
      effectiveProvider === 'gitlab'
        ? fullName.trim()
        : normalizeGithubRepoSlug(fullName, defaultOwner);
    if (!cleanSlug) {
      setModalError(
        effectiveProvider === 'gitlab'
          ? 'Enter a valid GitLab path (group/project) or URL.'
          : 'Enter a valid GitHub repo in owner/repo format.'
      );
      return;
    }

    const work = workingBranch.trim() || 'develop';
    const prot = protectedBranch.trim() || 'master';
    if (['master', 'main'].includes(work.toLowerCase()) || work.toLowerCase() === prot.toLowerCase()) {
      setModalError(
        `Working branch ("${work}") cannot be master/main or equal to protected branch ("${prot}").`
      );
      return;
    }

    const payload: RepositoryInput = {
      fullName: cleanSlug,
      role,
      label: label.trim(),
      gitProvider: effectiveProvider,
      gitlabBaseUrl:
        effectiveProvider === 'gitlab'
          ? resolveFrontendGitlabBaseUrl(gitlabBaseUrl, fullName)
          : '',
      workingBranch: work,
      protectedBranch: prot,
      routingTags: splitCsv(routingTags),
      techStack: splitCsv(techStack),
      testCommand: testCommand.trim(),
      description: description.trim(),
      isDefault,
      ...(gitToken.trim() ? { gitToken: gitToken.trim() } : {}),
      ...(clearGitToken ? { clearGitToken: true } : {}),
    };

    setSaving(true);
    try {
      const res =
        modalMode === 'edit' && editingRepo
          ? await onUpdateRepo(project.id, editingRepo.id, payload)
          : await onAddRepo(project.id, payload);
      if (!res.ok) {
        setModalError(res.message);
        return;
      }
      setModalMode(null);
      setEditingRepo(null);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleArchive = async (repo: Repository) => {
    setPanelError(null);
    setBusyRepoId(repo.id);
    try {
      const res =
        repo.isActive === false
          ? await onUpdateRepo(project.id, repo.id, { isActive: true })
          : await onRemoveRepo(project.id, repo.id, { archiveOnly: true });
      if (!res.ok) setPanelError(res.message);
    } finally {
      setBusyRepoId(null);
    }
  };

  const handleDeleteRepo = async (repo: Repository) => {
    setPanelError(null);
    setBusyRepoId(repo.id);
    try {
      const res = await onRemoveRepo(project.id, repo.id, { archiveOnly: false });
      if (!res.ok) setPanelError(res.message);
    } finally {
      setBusyRepoId(null);
    }
  };

  const activeCount = project.repositories.filter((r) => r.isActive !== false).length;

  return (
    <div
      data-testid="project-repositories-panel"
      className="rounded-xl border border-slate-200 bg-white p-5 shadow-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
        <div>
          <div className="flex items-center gap-2">
            <FolderGit2 className="h-4 w-4 text-blue-600" />
            <h3 className="text-sm font-extrabold text-ink-900">
              Connected Repositories ({activeCount} active
              {project.repositories.length > activeCount
                ? ` · ${project.repositories.length - activeCount} archived`
                : ''}
              )
            </h3>
            {activeCount > 1 && (
              <span className="rounded-full bg-blue-100 px-2 py-0.5 font-mono text-[10px] font-bold text-blue-800">
                MULTI-REPO GUARD ACTIVE
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[11px] text-ink-500">
            Manage Web, Mobile, Backend, and Shared repositories independently. Multi-repo projects enforce explicit repo selection, Jira tag routing, and fail-closed NEEDS_INFO safety.
          </p>
        </div>
        <button
          type="button"
          data-testid="add-project-repository-btn"
          onClick={openAddModal}
          className="inline-flex items-center gap-1.5 rounded-lg bg-ink-900 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-ink-800"
        >
          <Plus className="h-3.5 w-3.5" /> Add Repository
        </button>
      </div>

      {panelError && (
        <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
          {panelError}
        </div>
      )}

      {project.repositories.length === 0 ? (
        <div className="mt-3 rounded-lg border border-dashed border-slate-300 bg-surface-50 p-4 text-center text-xs text-ink-500">
          No repositories configured yet. Click <strong>Add Repository</strong> to connect Web, Mobile, or Backend repos.
        </div>
      ) : (
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          {project.repositories.map((repo) => {
            const badge = getRepoRoleBadge(repo.role);
            const isArchived = repo.isActive === false;
            const primaryProtected =
              repo.protectedBranches?.find((b) => ['master', 'main'].includes(b.toLowerCase())) ||
              'master';
            return (
              <div
                key={repo.id}
                data-testid={`project-repo-card-${repo.id}`}
                className={`rounded-lg border p-3.5 text-xs transition ${
                  isArchived
                    ? 'border-slate-200 bg-slate-50/80 opacity-75'
                    : 'border-slate-200 bg-surface-50/50 hover:border-blue-200'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-extrabold uppercase ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                      <span className="truncate font-bold text-ink-900">
                        {repo.label || repo.name}
                      </span>
                      {repo.isDefault && !isArchived && (
                        <span className="rounded bg-blue-100 px-1.5 py-0.5 font-mono text-[9px] font-bold text-blue-800">
                          PRIMARY
                        </span>
                      )}
                      {isArchived && (
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[9px] font-bold text-amber-800">
                          ARCHIVED
                        </span>
                      )}
                    </div>
                    <div className="mt-1 truncate font-mono text-[11px] font-semibold text-blue-700">
                      {repo.fullName}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={busyRepoId === repo.id}
                      onClick={() => openEditModal(repo)}
                      title="Edit repository"
                      className="rounded border border-slate-200 bg-white p-1.5 text-ink-600 hover:bg-slate-100 hover:text-ink-900"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={busyRepoId === repo.id}
                      onClick={() => void handleToggleArchive(repo)}
                      title={isArchived ? 'Restore repository' : 'Archive repository'}
                      className="rounded border border-slate-200 bg-white p-1.5 text-amber-700 hover:bg-amber-50"
                    >
                      {isArchived ? (
                        <RotateCcw className="h-3 w-3" />
                      ) : (
                        <Archive className="h-3 w-3" />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={busyRepoId === repo.id}
                      onClick={() => void handleDeleteRepo(repo)}
                      title="Remove repository"
                      className="rounded border border-rose-200 bg-white p-1.5 text-rose-600 hover:bg-rose-50"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                  <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-mono font-bold text-emerald-800">
                    <GitBranch className="h-2.5 w-2.5" />
                    ai/* → {repo.defaultBranch}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 font-mono font-bold text-rose-800">
                    <Lock className="h-2.5 w-2.5" />
                    {primaryProtected}
                  </span>
                  <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-ink-600">
                    {repo.gitProvider === 'gitlab' ? 'GitLab' : 'GitHub'}
                  </span>
                  {isProd && repo.hasTokenOverride && (
                    <span className="inline-flex items-center gap-1 rounded border border-purple-200 bg-purple-50 px-1.5 py-0.5 font-mono font-semibold text-purple-800">
                      <KeyRound className="h-2.5 w-2.5" />
                      Custom PAT ({repo.tokenOverrideMask || '••••'})
                    </span>
                  )}
                </div>

                {((repo.routingTags && repo.routingTags.length > 0) ||
                  (repo.techStack && repo.techStack.length > 0)) && (
                  <div className="mt-2 flex flex-wrap items-center gap-1 text-[10px]">
                    {(repo.routingTags || []).map((tag) => (
                      <span
                        key={`tag-${tag}`}
                        className="inline-flex items-center gap-0.5 rounded bg-blue-50 px-1.5 py-0.5 font-mono font-semibold text-blue-800"
                      >
                        <Tag className="h-2.5 w-2.5" />
                        {tag}
                      </span>
                    ))}
                    {(repo.techStack || []).slice(0, 4).map((tech) => (
                      <span
                        key={`tech-${tech}`}
                        className="rounded bg-white px-1.5 py-0.5 font-medium text-ink-600 border border-slate-200"
                      >
                        {tech}
                      </span>
                    ))}
                  </div>
                )}

                {repo.testCommand && (
                  <div className="mt-1.5 truncate font-mono text-[10px] text-ink-500">
                    Test: <code>{repo.testCommand}</code>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Add / Edit Repository Modal */}
      {modalMode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 shadow-elevated">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-extrabold text-ink-900">
                  {modalMode === 'edit' ? 'Edit Repository Settings' : `Add Repository to ${project.key}`}
                </h3>
                <p className="text-[11px] text-ink-500">
                  Configure role, branch guardrails, Jira routing tags, and optional per-repo token override.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalMode(null)}
                aria-label="Close repository modal"
              >
                <X className="h-4 w-4 text-ink-500" />
              </button>
            </div>

            {modalError && (
              <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
                {modalError}
              </div>
            )}

            <form onSubmit={handleSaveModal} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-ink-800">Layer / Role *</label>
                  <select
                    value={role}
                    onChange={(e) => {
                      const next = e.target.value as RepositoryRole;
                      const preset = REPO_ROLE_OPTIONS.find((r) => r.value === next);
                      setRole(next);
                      if (modalMode === 'add' && !routingTags.trim() && preset?.defaultTags) {
                        setRoutingTags(preset.defaultTags);
                      }
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                  >
                    {REPO_ROLE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-ink-800">Display Label</label>
                  <input
                    type="text"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="e.g., Mobile App (Flutter)"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-bold text-ink-800">Git Host</label>
                  <select
                    value={gitProvider}
                    onChange={(e) => {
                      const next = e.target.value as GitProviderChoice;
                      setGitProvider(next);
                      if (next === 'gitlab' && !gitlabBaseUrl.trim()) {
                        setGitlabBaseUrl(resolveFrontendGitlabBaseUrl('', fullName));
                      }
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                  >
                    <option value="github">GitHub</option>
                    <option value="gitlab">GitLab</option>
                  </select>
                </div>
                <div className="col-span-2">
                  <label className="block font-bold text-ink-800">
                    {gitProvider === 'gitlab'
                      ? 'GitLab Path (group/project or URL) *'
                      : 'Repository (owner/repo) *'}
                  </label>
                  <div className="mt-1 flex gap-1.5">
                    <input
                      required
                      type="text"
                      value={fullName}
                      onChange={(e) => {
                        const val = e.target.value;
                        setFullName(val);
                        const info = detectGitlabUrlInfo(val);
                        if (info.isGitlab) {
                          setGitProvider('gitlab');
                          if (info.detectedBaseUrl) {
                            setGitlabBaseUrl(resolveFrontendGitlabBaseUrl(gitlabBaseUrl, val));
                          }
                        }
                      }}
                      placeholder={
                        gitProvider === 'gitlab'
                          ? 'group/project or https://gitlab.com/group/project'
                          : defaultOwner
                          ? `${defaultOwner}/app-${role}`
                          : `owner/app-${role}`
                      }
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => void handleLoadModalBranches()}
                      disabled={loadingModalBranches || !fullName.trim()}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-2 text-[11px] font-bold text-ink-800 hover:bg-slate-100 disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${loadingModalBranches ? 'animate-spin' : ''}`}
                      />
                      Branches
                    </button>
                  </div>
                </div>
              </div>

              {modalBranchNotice && (
                <p
                  className={`text-[11px] font-medium ${
                    modalBranchNotice.tone === 'ok'
                      ? 'text-emerald-700'
                      : modalBranchNotice.tone === 'error'
                      ? 'text-rose-700'
                      : 'text-amber-700'
                  }`}
                >
                  {modalBranchNotice.text}
                </p>
              )}

              {modalSuggestedRepos.length > 0 && (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[10px] font-semibold text-ink-600">
                    Accessible projects:
                  </span>
                  {modalSuggestedRepos.map((repoPath) => (
                    <button
                      key={repoPath}
                      type="button"
                      onClick={() => void handleLoadModalBranches(repoPath)}
                      className="rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-blue-800 hover:bg-blue-100"
                    >
                      {repoPath}
                    </button>
                  ))}
                </div>
              )}

              {gitProvider === 'gitlab' && (
                <div>
                  <label className="block font-bold text-ink-800">GitLab Base URL</label>
                  <input
                    type="url"
                    value={gitlabBaseUrl}
                    onChange={(e) => setGitlabBaseUrl(e.target.value)}
                    placeholder="https://gitlab.com"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-rose-800">Protected Master Branch *</label>
                  <BranchSelectCombobox
                    required
                    size="md"
                    variant="protected"
                    value={protectedBranch}
                    onChange={setProtectedBranch}
                    branches={modalBranches}
                    hasLiveBranches={modalHasLiveBranches}
                    loading={loadingModalBranches}
                    placeholder="master or main"
                    dataTestId="repo-modal-protected-branch"
                  />
                </div>
                <div>
                  <label className="block font-bold text-emerald-800">Working / Target PR Branch *</label>
                  <BranchSelectCombobox
                    required
                    size="md"
                    variant="working"
                    value={workingBranch}
                    onChange={setWorkingBranch}
                    branches={modalBranches}
                    protectedBranchName={protectedBranch}
                    hasLiveBranches={modalHasLiveBranches}
                    loading={loadingModalBranches}
                    autoOpenTrigger={modalBranchDropdownTrigger}
                    placeholder="develop"
                    dataTestId="repo-modal-working-branch"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-ink-800">
                  Jira Routing Tags (comma separated)
                </label>
                <input
                  type="text"
                  value={routingTags}
                  onChange={(e) => setRoutingTags(e.target.value)}
                  placeholder="e.g., mobile, ios, android, flutter"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                />
                <p className="mt-0.5 text-[10px] text-ink-500">
                  Incoming Jira tickets matching these components or labels automatically route to this repository.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-ink-800">Tech Stack</label>
                  <input
                    type="text"
                    value={techStack}
                    onChange={(e) => setTechStack(e.target.value)}
                    placeholder="Flutter, Dart, Firebase"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
                <div>
                  <label className="block font-bold text-ink-800">Test Command</label>
                  <input
                    type="text"
                    value={testCommand}
                    onChange={(e) => setTestCommand(e.target.value)}
                    placeholder="npm test / flutter test"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              </div>

              {isProd && (
                <div className="rounded-lg border border-slate-200 bg-surface-50 p-3">
                  <label className="block font-bold text-ink-800">
                    Optional Per-Repo Access Token Override (AES-256-GCM)
                  </label>
                  <input
                    type="password"
                    value={gitToken}
                    onChange={(e) => {
                      setGitToken(e.target.value);
                      if (e.target.value.trim()) setClearGitToken(false);
                    }}
                    placeholder={
                      editingRepo?.hasTokenOverride
                        ? `Stored (${editingRepo.tokenOverrideMask || '••••'}) — leave blank to keep`
                        : 'Leave blank to inherit Project GitHub/GitLab token'
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono"
                  />
                  {editingRepo?.hasTokenOverride && (
                    <label className="mt-1.5 inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-rose-700">
                      <input
                        type="checkbox"
                        checked={clearGitToken}
                        onChange={(e) => setClearGitToken(e.target.checked)}
                      />
                      Clear per-repo token override (fall back to project token)
                    </label>
                  )}
                </div>
              )}

              <label className="flex cursor-pointer items-center gap-2 text-[11px] font-semibold text-ink-700">
                <input
                  type="checkbox"
                  checked={isDefault}
                  onChange={(e) => setIsDefault(e.target.checked)}
                />
                Mark as Primary Repository (for project summary display only — never bypasses multi-repo safety)
              </label>

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => setModalMode(null)}
                  className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-ink-700 hover:bg-surface-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-ink-900 px-4 py-2 text-xs font-bold text-white hover:bg-ink-800 disabled:opacity-50"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {saving ? 'Saving...' : modalMode === 'edit' ? 'Save Changes' : 'Add Repository'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
