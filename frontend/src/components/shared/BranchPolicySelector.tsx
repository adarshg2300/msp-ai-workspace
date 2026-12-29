'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  GitBranch,
  GitPullRequest,
  Loader2,
  Lock,
  RefreshCw,
} from 'lucide-react';
import type { Project } from '@/domain/models/types';
import { useWorkspace } from '@/hooks/useWorkspace';
import { cn } from '@/lib/utils/format';
import {
  detectGitlabUrlInfo,
  normalizeGithubRepoSlug,
  resolveFrontendGitlabBaseUrl,
} from '@/lib/utils/github';

interface RepoBranchOption {
  name: string;
  protected: boolean;
  sha?: string;
}

const FALLBACK_BRANCHES: RepoBranchOption[] = [
  { name: 'main', protected: true },
  { name: 'master', protected: true },
  { name: 'develop', protected: false },
  { name: 'dev', protected: false },
  { name: 'staging', protected: false },
];

export function BranchPolicySelector({
  project,
  compact = false,
}: {
  project: Project;
  compact?: boolean;
}) {
  const { state, updateProjectBranches } = useWorkspace();
  const defaultOwner = state.prodConfig.githubOrg || '';
  const primaryRepo =
    project.repositories.find((r) => r.isDefault && r.isActive !== false) ||
    project.repositories.find((r) => r.isActive !== false) ||
    project.repositories[0];

  const currentWorking =
    project.integrationConfig?.workingBranch?.trim() ||
    primaryRepo?.defaultBranch?.trim() ||
    'develop';
  const currentProtected =
    project.integrationConfig?.protectedBranch?.trim() || 'master';
  const rawRepoName =
    project.integrationConfig?.githubRepo?.trim() ||
    primaryRepo?.fullName?.trim() ||
    '';
  const repoUrlInfo = detectGitlabUrlInfo(rawRepoName);
  const gitProvider =
    project.integrationConfig?.gitProvider === 'gitlab' ||
    primaryRepo?.gitProvider === 'gitlab' ||
    repoUrlInfo.isGitlab
      ? 'gitlab'
      : 'github';
  const gitlabBaseUrl =
    gitProvider === 'gitlab'
      ? resolveFrontendGitlabBaseUrl(
          project.integrationConfig?.gitlabBaseUrl || primaryRepo?.gitlabBaseUrl,
          rawRepoName
        )
      : '';
  const repoFullName =
    gitProvider === 'gitlab'
      ? rawRepoName
      : normalizeGithubRepoSlug(rawRepoName, defaultOwner) || rawRepoName;

  const [branches, setBranches] = useState<RepoBranchOption[]>(FALLBACK_BRANCHES);
  const [branchSource, setBranchSource] = useState<'github' | 'fallback'>('fallback');
  const [branchNotice, setBranchNotice] = useState<{ tone: 'ok' | 'warn' | 'error'; text: string } | null>(null);
  const [branchSearch, setBranchSearch] = useState('');
  const [loadingBranches, setLoadingBranches] = useState(false);
  const [protectedBranch, setProtectedBranch] = useState(currentProtected);
  const [workingBranch, setWorkingBranch] = useState(currentWorking);
  const [customWorking, setCustomWorking] = useState('');
  const [customProtected, setCustomProtected] = useState('');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [expanded, setExpanded] = useState(!compact);

  useEffect(() => {
    setProtectedBranch(currentProtected);
    setWorkingBranch(currentWorking);
    setCustomWorking('');
    setCustomProtected('');
    setBranchSearch('');
    setFeedback(null);
  }, [project.id, currentProtected, currentWorking]);

  const fetchRepoBranches = useCallback(async (searchOverride?: string) => {
    if (!repoFullName) return;
    setLoadingBranches(true);
    setBranchNotice(null);
    try {
      const qs = new URLSearchParams({ repo: repoFullName });
      if (project.id) qs.set('projectId', project.id);
      if (primaryRepo?.id) qs.set('repoId', primaryRepo.id);
      if (gitProvider === 'gitlab') {
        qs.set('gitProvider', 'gitlab');
        if (gitlabBaseUrl) qs.set('gitlabBaseUrl', gitlabBaseUrl);
      }
      const query = (searchOverride ?? '').trim();
      if (query) qs.set('search', query);

      const res = await fetch(`/api/prod/github/branches?${qs.toString()}`, {
        cache: 'no-store',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) {
        setBranchSource('fallback');
        setBranchNotice({
          tone: 'error',
          text:
            json?.error?.message ||
            `Failed to fetch ${gitProvider === 'gitlab' ? 'GitLab' : 'GitHub'} branches (HTTP ${res.status}).`,
        });
        return;
      }

      const list = Array.isArray(json.data?.branches)
        ? (json.data.branches as RepoBranchOption[])
        : [];
      const live = json.data?.source === 'github' || json.data?.source === 'gitlab-live';
      if (list.length > 0) {
        setBranches(list);
      }
      setBranchSource(live ? 'github' : 'fallback');
      if (live) {
        setBranchNotice({
          tone: json.data?.warning ? 'warn' : 'ok',
          text: json.data?.warning
            ? `Loaded ${list.length} live branch(es) from ${json.data.repo || repoFullName} — ${json.data.warning}`
            : `Loaded ${list.length} live branch(es) from ${json.data.repo || repoFullName}.`,
        });
      } else if (json.data?.error) {
        setBranchNotice({
          tone: 'error',
          text: `Could not load live ${gitProvider === 'gitlab' ? 'GitLab' : 'GitHub'} branches: ${json.data.error}`,
        });
      }
    } catch (err) {
      setBranchSource('fallback');
      setBranchNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Network error loading repository branches.',
      });
    } finally {
      setLoadingBranches(false);
    }
  }, [repoFullName, project.id, primaryRepo?.id, gitProvider, gitlabBaseUrl]);

  useEffect(() => {
    if (expanded && repoFullName) {
      void fetchRepoBranches();
    }
  }, [expanded, repoFullName, fetchRepoBranches]);

  const allBranchNames = useMemo(() => {
    const names = new Set<string>(branches.map((b) => b.name));
    if (currentProtected) names.add(currentProtected);
    if (currentWorking) names.add(currentWorking);
    if (protectedBranch && protectedBranch !== '__custom__') names.add(protectedBranch);
    if (workingBranch && workingBranch !== '__custom__') names.add(workingBranch);
    const list = Array.from(names);
    const q = branchSearch.trim().toLowerCase();
    if (!q) return list;
    const filtered = list.filter((n) => n.toLowerCase().includes(q));
    // Keep currently selected options present so <select> stays valid
    const keep = new Set(filtered);
    if (protectedBranch && protectedBranch !== '__custom__') keep.add(protectedBranch);
    if (workingBranch && workingBranch !== '__custom__') keep.add(workingBranch);
    return Array.from(keep);
  }, [branches, currentProtected, currentWorking, protectedBranch, workingBranch, branchSearch]);

  const resolvedProtected =
    protectedBranch === '__custom__' ? customProtected.trim() : protectedBranch.trim();
  const resolvedWorking =
    workingBranch === '__custom__' ? customWorking.trim() : workingBranch.trim();

  const sameBranchError =
    Boolean(resolvedProtected && resolvedWorking) &&
    resolvedProtected.toLowerCase() === resolvedWorking.toLowerCase();
  const masterAsWorkingError = ['master', 'main'].includes(resolvedWorking.toLowerCase());
  const isDirty =
    resolvedProtected !== currentProtected || resolvedWorking !== currentWorking;

  const handleSave = async () => {
    setFeedback(null);
    if (!resolvedWorking || !resolvedProtected) {
      setFeedback({ ok: false, text: 'Both Master (Protected) and Working Target branch are required.' });
      return;
    }
    if (sameBranchError || masterAsWorkingError) {
      setFeedback({
        ok: false,
        text: `Working target branch ("${resolvedWorking}") must be different from Master/Protected branch ("${resolvedProtected}") and cannot be master/main.`,
      });
      return;
    }

    setSaving(true);
    try {
      const res = await updateProjectBranches(project.id, {
        workingBranch: resolvedWorking,
        protectedBranch: resolvedProtected,
      });
      setFeedback({ ok: res.ok, text: res.message });
      if (res.ok) {
        setProtectedBranch(resolvedProtected);
        setWorkingBranch(resolvedWorking);
        setCustomProtected('');
        setCustomWorking('');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid={compact ? 'dashboard-branch-policy' : 'project-branch-policy'}
      className="rounded-xl border border-neutral-200 bg-white shadow-sm"
    >
      {/* Top Summary Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-bold text-neutral-900">
            <GitBranch className="h-3.5 w-3.5 text-emerald-600" />
            Branch Rules ({project.key})
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 font-mono text-[11px] font-bold text-rose-700">
            <Lock className="h-3 w-3" />
            Master: {currentProtected}
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 font-mono text-[11px] font-bold text-emerald-800">
            <GitPullRequest className="h-3 w-3" />
            Target: {currentWorking}
          </span>
          <span className="hidden items-center gap-1 font-mono text-[11px] text-neutral-500 md:inline-flex">
            <span>New</span>
            <code className="rounded bg-neutral-100 px-1.5 py-0.5 text-neutral-800">
              ai/&lt;KEY&gt;-&lt;slug&gt;
            </code>
            <ArrowRight className="h-3 w-3" />
            <span>{gitProvider === 'gitlab' ? 'MR' : 'PR'} (Title + Desc)</span>
            <ArrowRight className="h-3 w-3" />
            <code className="rounded bg-emerald-50 px-1.5 py-0.5 font-bold text-emerald-700">
              {currentWorking}
            </code>
          </span>
        </div>

        <div className="flex items-center gap-2">
          {compact && (
            <button
              type="button"
              data-testid="toggle-branch-editor-btn"
              onClick={() => setExpanded((e) => !e)}
              className="rounded-lg border border-neutral-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-neutral-800 hover:bg-neutral-50"
            >
              {expanded ? 'Hide Branch Config' : 'Select Branches'}
            </button>
          )}
        </div>
      </div>

      {/* Interactive Branch Pickers */}
      {expanded && (
        <div className="border-t border-neutral-100 bg-neutral-50/70 p-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
            <p className="text-[11px] text-neutral-600">
              Choose which branch is your <strong>Protected Master</strong> (never auto-merged) and which branch is your <strong>Working Target Branch</strong> (AI creates a NEW <code className="font-mono">ai/*</code> branch off it and opens {gitProvider === 'gitlab' ? 'MRs' : 'PRs'} into it with full title &amp; description).
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="text"
                value={branchSearch}
                onChange={(e) => setBranchSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && gitProvider === 'gitlab') {
                    e.preventDefault();
                    void fetchRepoBranches(branchSearch);
                  }
                }}
                placeholder="Search branch..."
                className="w-36 rounded-lg border border-neutral-300 bg-white px-2 py-1 text-[11px] font-mono text-neutral-800"
              />
              <button
                type="button"
                disabled={loadingBranches || !repoFullName}
                onClick={() => void fetchRepoBranches(gitProvider === 'gitlab' ? branchSearch : undefined)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-neutral-800 hover:bg-neutral-100 disabled:opacity-50"
              >
                <RefreshCw className={cn('h-3 w-3', loadingBranches && 'animate-spin')} />
                {loadingBranches
                  ? 'Loading...'
                  : branchSource === 'github'
                  ? `Refresh ${gitProvider === 'gitlab' ? 'GitLab' : 'GitHub'} Branches`
                  : `Load ${gitProvider === 'gitlab' ? 'GitLab' : 'GitHub'} Branches`}
              </button>
            </div>
          </div>

          {branchNotice && (
            <p
              className={cn(
                'mb-3 text-[11px] font-medium',
                branchNotice.tone === 'ok'
                  ? 'text-emerald-700'
                  : branchNotice.tone === 'error'
                  ? 'text-rose-700'
                  : 'text-amber-700'
              )}
            >
              {branchNotice.text}
            </p>
          )}

          <div className="grid gap-3 md:grid-cols-2">
            {/* Protected Master Branch Picker */}
            <div className="rounded-lg border border-rose-200/80 bg-white p-3">
              <label
                htmlFor={`protected-branch-${project.id}`}
                className="flex items-center gap-1.5 text-[11px] font-bold text-rose-800"
              >
                <Lock className="h-3.5 w-3.5" />
                Protected / Master Branch (Production — Human Only)
              </label>
              <select
                id={`protected-branch-${project.id}`}
                data-testid="select-protected-branch"
                value={protectedBranch}
                onChange={(e) => setProtectedBranch(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 font-mono text-xs text-neutral-900"
              >
                {allBranchNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
                <option value="__custom__">+ Custom branch name...</option>
              </select>
              {protectedBranch === '__custom__' && (
                <input
                  type="text"
                  value={customProtected}
                  onChange={(e) => setCustomProtected(e.target.value)}
                  placeholder="e.g. main or master or production"
                  className="mt-2 w-full rounded-lg border border-neutral-300 px-2.5 py-1.5 font-mono text-xs"
                />
              )}
            </div>

            {/* Working / Target Branch Picker */}
            <div className="rounded-lg border border-emerald-200/80 bg-white p-3">
              <label
                htmlFor={`working-branch-${project.id}`}
                className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-800"
              >
                <GitBranch className="h-3.5 w-3.5" />
                Working / Target PR Branch (AI Branches &amp; PRs Target This)
              </label>
              <select
                id={`working-branch-${project.id}`}
                data-testid="select-working-branch"
                value={workingBranch}
                onChange={(e) => setWorkingBranch(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 font-mono text-xs text-neutral-900"
              >
                {allBranchNames
                  .filter((name) => !['main', 'master'].includes(name.toLowerCase()))
                  .map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                <option value="__custom__">+ Custom working branch (e.g. dev, staging)...</option>
              </select>
              {workingBranch === '__custom__' && (
                <input
                  type="text"
                  data-testid="custom-working-branch-input"
                  value={customWorking}
                  onChange={(e) => setCustomWorking(e.target.value)}
                  placeholder="e.g. dev, staging, qa, release-next"
                  className="mt-2 w-full rounded-lg border border-neutral-300 px-2.5 py-1.5 font-mono text-xs"
                />
              )}
            </div>
          </div>

          {(sameBranchError || masterAsWorkingError) && (
            <div className="mt-2.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] font-semibold text-rose-800">
              Working target branch cannot be <code className="font-mono">master</code>,{' '}
              <code className="font-mono">main</code>, or the same as your protected master branch.
            </div>
          )}

          {feedback && (
            <div
              className={cn(
                'mt-2.5 rounded-lg border px-3 py-2 text-[11px] font-semibold',
                feedback.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-rose-200 bg-rose-50 text-rose-800'
              )}
            >
              {feedback.text}
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] text-neutral-500">
              PR Flow: <code className="font-mono font-semibold text-neutral-800">NEW ai/&lt;TICKET&gt;-&lt;slug&gt;</code>{' '}
              → PR with Title &amp; Description →{' '}
              <code className="font-mono font-bold text-emerald-700">
                {resolvedWorking || 'develop'}
              </code>{' '}
              (Master <code className="font-mono font-bold text-rose-700">{resolvedProtected || 'master'}</code> locked)
            </div>
            <button
              type="button"
              data-testid="save-branch-policy-btn"
              disabled={saving || sameBranchError || masterAsWorkingError || (!isDirty && !customWorking && !customProtected)}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-neutral-800 disabled:opacity-40"
            >
              {saving ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Saving...
                </>
              ) : (
                <>
                  <Check className="h-3.5 w-3.5" /> Save Branch Settings
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
