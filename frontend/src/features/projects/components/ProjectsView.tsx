'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FolderGit2,
  GitBranch,
  Lock,
  Plus,
  RefreshCw,
  Trash2,
  Webhook,
  X,
  XCircle,
} from 'lucide-react';
import type { IntegrationConnectionState, Project } from '@/domain/models/types';
import { useWorkspace } from '@/hooks/useWorkspace';
import { formatDateTime } from '@/lib/utils/format';
import { InfoTooltip } from '@/components/shared/InfoTooltip';
import { BranchPolicySelector } from '@/components/shared/BranchPolicySelector';

const READINESS_LABELS: Array<{ key: keyof Project['readiness']; label: string }> = [
  { key: 'rootClaudeMd', label: 'Root CLAUDE.md' },
  { key: 'moduleDocs', label: 'Module documentation' },
  { key: 'architectureDocs', label: 'Architecture docs' },
  { key: 'adrs', label: 'ADRs (docs/adr/)' },
  { key: 'businessRules', label: 'Business rules' },
  { key: 'testingGuide', label: 'Testing guide' },
  { key: 'gitBranchProtection', label: 'Git branch protection (master + working target)' },
  { key: 'agentPermissions', label: 'Agent permissions (.claude/settings.json)' },
];

export function ProjectsView() {
  const { state, tenantProjects, createDemoProject, deleteProject, refreshProdStatus } =
    useWorkspace();
  const isProd = state.appMode === 'prod';
  const defaultOwner = state.prodConfig.githubOrg || '';
  const defaultJiraUrl = state.prodConfig.jiraSiteUrl || '';

  const [selectedId, setSelectedId] = useState<string>(tenantProjects[0]?.id ?? '');
  const [contextTab, setContextTab] = useState<
    'claudeMd' | 'architectureSummary' | 'businessRules' | 'testingGuide' | 'lessonsLearned'
  >('claudeMd');
  const [modalOpen, setModalOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Clean Expand/Collapse panels on project detail so UI stays crisp
  const [openSections, setOpenSections] = useState({
    webhooks: true,
    readiness: false,
    context: false,
  });

  // Full multi-project form inputs (including per-project integrations & branch policy!)
  const [newName, setNewName] = useState('');
  const [newKey, setNewKey] = useState('');
  const [newRepo, setNewRepo] = useState('');
  const [newProtectedBranch, setNewProtectedBranch] = useState('master');
  const [newWorkingBranch, setNewWorkingBranch] = useState('develop');
  const [modalBranches, setModalBranches] = useState<Array<{ name: string; protected: boolean }>>(
    []
  );
  const [loadingModalBranches, setLoadingModalBranches] = useState(false);
  const [modalBranchNotice, setModalBranchNotice] = useState<string | null>(null);
  const [newJiraUrl, setNewJiraUrl] = useState('');
  const [newGhSecret, setNewGhSecret] = useState('');
  const [newJiraSecret, setNewJiraSecret] = useState('');
  const [newAiProvider, setNewAiProvider] = useState<'inherit' | 'gemini' | 'groq' | 'anthropic'>('inherit');
  const [newStack, setNewStack] = useState('TypeScript, Next.js, PostgreSQL');
  const [newTicketSys, setNewTicketSys] = useState<'Jira' | 'Azure DevOps' | 'Linear'>('Jira');
  const [newOverview, setNewOverview] = useState('');
  const [newBusinessRules, setNewBusinessRules] = useState('');
  const [newTestCmd, setNewTestCmd] = useState('npm run typecheck && npm test');
  const [newAutoMerge, setNewAutoMerge] = useState(true);
  const [newMaxFiles, setNewMaxFiles] = useState(25);
  const [newMaxLines, setNewMaxLines] = useState(800);
  const [newCoveragePct, setNewCoveragePct] = useState(80);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteProject, setConfirmDeleteProject] = useState<Project | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const selectedProject = tenantProjects.find((p) => p.id === selectedId) ?? tenantProjects[0];

  const origin =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'https://msp-ai-workspace.onrender.com';

  const copyValue = (id: string, val: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(val).catch(() => {});
    }
    setCopiedKey(id);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const getReadinessScore = (p: Project) => {
    const values = Object.values(p.readiness);
    const done = values.filter(Boolean).length;
    return { done, total: values.length, pct: Math.round((done / values.length) * 100) };
  };

  const resetForm = () => {
    setNewName('');
    setNewKey('');
    setNewRepo('');
    setNewProtectedBranch('master');
    setNewWorkingBranch('develop');
    setNewJiraUrl('');
    setNewGhSecret('');
    setNewJiraSecret('');
    setNewAiProvider('inherit');
    setNewOverview('');
    setNewBusinessRules('');
    setNewTestCmd('npm run typecheck && npm test');
    setNewAutoMerge(true);
    setNewMaxFiles(25);
    setNewMaxLines(800);
    setNewCoveragePct(80);
    setAdvancedOpen(false);
    setFormError(null);
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newKey.trim() || !newRepo.trim()) return;
    setFormError(null);

    const protectedBranch = newProtectedBranch.trim() || 'master';
    const workingBranch = newWorkingBranch.trim() || 'develop';
    if (
      ['master', 'main'].includes(workingBranch.toLowerCase()) ||
      workingBranch.toLowerCase() === protectedBranch.toLowerCase()
    ) {
      setFormError(
        `Working target branch ("${workingBranch}") cannot be master/main or equal to protected branch ("${protectedBranch}").`
      );
      return;
    }

    const cleanKey = newKey.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
    const stackList = newStack
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const rawRepo = newRepo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/, '');
    const fullRepoName = rawRepo.includes('/') ? rawRepo : `${defaultOwner}/${rawRepo}`;
    const shortRepoName = fullRepoName.split('/').pop() || fullRepoName;

    const overviewText =
      newOverview.trim() || `${newName.trim()} (${fullRepoName}) connected to MSP AI Workspace.`;
    const rulesText =
      newBusinessRules.trim() ||
      `Target ${workingBranch} branch only (never ${protectedBranch}). Keep PR diffs within ${newMaxFiles} files / ${newMaxLines} lines.`;
    const testGuideText = `Run "${newTestCmd.trim() || 'npm test'}" before code review. Minimum ${newCoveragePct}% changed-line coverage.`;

    const contextDocs = {
      claudeMd: `# CLAUDE.md — ${newName.trim()}\n- Repository: ${fullRepoName}\n- Project Key: ${cleanKey}\n- Overview: ${overviewText}\n- Tech Stack: ${stackList.join(', ')}\n- Test Command: ${newTestCmd.trim() || 'npm test'}\n- Branching: Create NEW branch ai/<TICKET>-<slug> from ${workingBranch} ONLY and open PR targeting ${workingBranch}. Never push to ${protectedBranch}/master/main.`,
      architectureSummary: overviewText,
      businessRules: rulesText,
      testingGuide: testGuideText,
      lessonsLearned: 'Recurring review/test findings will be tracked here.',
    };

    const readiness = {
      rootClaudeMd: true,
      moduleDocs: true,
      architectureDocs: Boolean(newOverview.trim()),
      adrs: false,
      businessRules: Boolean(newBusinessRules.trim()),
      testingGuide: Boolean(newTestCmd.trim()),
      gitBranchProtection: true,
      agentPermissions: true,
    };

    const workflowSettings = {
      autoMergeToDevelop: newAutoMerge,
      maxParallelTickets: 2,
      diffBudgetFiles: Math.max(1, Number(newMaxFiles) || 25),
      diffBudgetLines: Math.max(50, Number(newMaxLines) || 800),
      coverageThreshold: Math.min(1, Math.max(0.1, (Number(newCoveragePct) || 80) / 100)),
      shadowMode: !newAutoMerge,
    };

    const integrationConfig = {
      githubRepo: fullRepoName,
      githubWebhookSecret: newGhSecret.trim() || undefined,
      jiraSiteUrl: newJiraUrl.trim() || undefined,
      jiraProjectKey: cleanKey,
      jiraWebhookSecret: newJiraSecret.trim() || undefined,
      aiProvider: newAiProvider,
      workingBranch,
      protectedBranch,
    };

    if (isProd) {
      setSaving(true);
      try {
        const res = await fetch('/api/prod/projects', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectKey: cleanKey,
            name: newName.trim(),
            description: overviewText,
            techStack: stackList,
            ticketSystem: newTicketSys,
            repoFullName: fullRepoName,
            readiness,
            workflowSettings,
            integrationConfig,
            contextDocs,
          }),
        });
        const json = await res.json();
        if (!res.ok || !json?.ok) {
          setFormError(json?.error?.message || 'Failed to save project to PostgreSQL.');
          return;
        }
        await refreshProdStatus();
        if (json.data?.project?.id) {
          setSelectedId(json.data.project.id);
        }
        resetForm();
        setModalOpen(false);
      } catch (err) {
        setFormError(err instanceof Error ? err.message : 'Network error creating project.');
      } finally {
        setSaving(false);
      }
      return;
    }

    const res = createDemoProject({
      key: cleanKey,
      name: newName.trim(),
      description: overviewText,
      techStack: stackList,
      ticketSystem: newTicketSys,
      ticketSystemState: 'Connected (demo)',
      repositories: [
        {
          id: `repo-${Date.now().toString(36)}`,
          name: shortRepoName,
          fullName: fullRepoName,
          defaultBranch: workingBranch,
          protectedBranches: Array.from(new Set([protectedBranch, 'master', 'main', workingBranch])),
          connectionState: 'Connected (demo)',
          lastSyncedAt: new Date().toISOString(),
          activeModuleLocks: [],
        },
      ],
      integrationConfig: {
        githubRepo: fullRepoName,
        githubWebhookSecret: newGhSecret.trim() || '',
        jiraSiteUrl: newJiraUrl.trim() || '',
        jiraProjectKey: cleanKey,
        jiraWebhookSecret: newJiraSecret.trim() || '',
        aiProvider: newAiProvider,
        workingBranch,
        protectedBranch,
      },
      readiness,
      workflowSettings,
      contextPreview: contextDocs,
    });
    if (res.ok) {
      resetForm();
      setModalOpen(false);
    }
  };

  const handleConfirmDeleteProject = async () => {
    if (!confirmDeleteProject) return;
    setDeleteError(null);
    setDeletingId(confirmDeleteProject.id);
    try {
      const res = await deleteProject(confirmDeleteProject.id);
      if (res.ok) {
        if (selectedId === confirmDeleteProject.id) setSelectedId('');
        setConfirmDeleteProject(null);
      } else {
        setDeleteError(res.message || 'Failed to delete project.');
      }
    } finally {
      setDeletingId(null);
    }
  };

  const fetchModalRepoBranches = async () => {
    const raw = newRepo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/, '');
    const repoSlug = raw.includes('/') ? raw : defaultOwner && raw ? `${defaultOwner}/${raw}` : raw;
    if (!repoSlug || !repoSlug.includes('/')) {
      setModalBranchNotice('Enter a valid GitHub repo in owner/repo format first.');
      return;
    }
    setLoadingModalBranches(true);
    setModalBranchNotice(null);
    try {
      const res = await fetch(`/api/prod/github/branches?repo=${encodeURIComponent(repoSlug)}`, {
        cache: 'no-store',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) {
        setModalBranchNotice(json?.error?.message || 'Could not load branches from GitHub.');
        return;
      }
      const list = Array.isArray(json.data?.branches)
        ? (json.data.branches as Array<{ name: string; protected: boolean }>)
        : [];
      setModalBranches(list);
      const names = list.map((b) => b.name);
      const detectedMaster =
        json.data?.defaultBranch ||
        names.find((n) => n === 'main' || n === 'master') ||
        'main';
      setNewProtectedBranch(detectedMaster);
      const detectedWorking =
        names.find((n) => n === 'develop') ||
        names.find((n) => n === 'dev') ||
        names.find((n) => n !== detectedMaster && !['main', 'master'].includes(n.toLowerCase())) ||
        'develop';
      setNewWorkingBranch(detectedWorking);
      setModalBranchNotice(
        json.data?.source === 'github'
          ? `Loaded ${list.length} live branch(es) from ${repoSlug}.`
          : `Using default branch presets (${json.data?.error || 'GitHub token not connected'}).`
      );
    } catch {
      setModalBranchNotice('Failed to contact backend branch API.');
    } finally {
      setLoadingModalBranches(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-ink-900">
            Projects &amp; Repositories
          </h1>
          <p className="text-xs text-ink-500">
            {isProd
              ? 'Each project has its own repository, Jira/ticket integration, dedicated webhook URLs, and rules.'
              : 'Inspect repository connections, technology stacks, context completeness, and readiness gates.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setFormError(null);
            setModalBranches([]);
            setModalBranchNotice(null);
            if (!newRepo && isProd && defaultOwner) setNewRepo(`${defaultOwner}/`);
            if (!newJiraUrl && isProd && defaultJiraUrl) setNewJiraUrl(defaultJiraUrl);
            setModalOpen(true);
          }}
          className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-neutral-800"
        >
          <Plus className="h-4 w-4" /> {isProd ? 'Add Project' : 'Add Demo Project'}
        </button>
      </div>

      {/* Empty State */}
      {tenantProjects.length === 0 && (
        <div
          data-testid="projects-empty-state"
          className="rounded-2xl border border-dashed border-neutral-300 bg-white p-10 text-center"
        >
          <FolderGit2 className="mx-auto h-8 w-8 text-neutral-400" />
          <h2 className="mt-3 text-base font-bold text-neutral-900">
            No {isProd ? 'production ' : ''}projects added yet
          </h2>
          <p className="mx-auto mt-1 max-w-md text-xs text-neutral-500">
            Add your project with its own GitHub repository and Jira key — dedicated webhooks will be generated automatically.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => {
                setFormError(null);
                setModalBranches([]);
                setModalBranchNotice(null);
                if (!newRepo && isProd && defaultOwner) setNewRepo(`${defaultOwner}/`);
                if (!newJiraUrl && isProd && defaultJiraUrl) setNewJiraUrl(defaultJiraUrl);
                setModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-4 py-2 text-xs font-semibold text-white hover:bg-neutral-800"
            >
              <Plus className="h-3.5 w-3.5" /> Add Project
            </button>
            <Link
              href="/guide"
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-4 py-2 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
            >
              Open Setup Guide
            </Link>
          </div>
        </div>
      )}

      {/* Project Selector Cards */}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {tenantProjects.map((project) => {
          const score = getReadinessScore(project);
          const isConnected =
            project.ticketSystemState === 'Connected' ||
            project.ticketSystemState === 'Connected (demo)';
          const fullyReady = score.done >= 6 && isConnected;
          const active = selectedProject?.id === project.id;

          return (
            <div
              key={project.id}
              role="button"
              tabIndex={0}
              onClick={() => setSelectedId(project.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSelectedId(project.id);
                }
              }}
              className={`flex cursor-pointer flex-col rounded-xl border-2 bg-white p-4 text-left shadow-card transition ${
                active ? 'border-amber-400 ring-2 ring-amber-200' : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="rounded bg-ink-900 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-400">
                  {project.key}
                </span>
                <div className="flex items-center gap-1.5">
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      fullyReady
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-amber-100 text-amber-900'
                    }`}
                  >
                    {isProd
                      ? fullyReady
                        ? 'Active'
                        : 'Setup Pending'
                      : fullyReady
                      ? 'Ready (Demo)'
                      : 'Config Incomplete'}
                  </span>
                  <button
                    type="button"
                    data-testid={`delete-project-card-${project.key}`}
                    title={`Delete ${project.name}`}
                    disabled={deletingId === project.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      setDeleteError(null);
                      setConfirmDeleteProject(project);
                    }}
                    className="inline-flex items-center justify-center rounded-md border border-red-200 bg-red-50 p-1 text-red-600 transition hover:bg-red-100 hover:text-red-800 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <h2 className="mt-2.5 text-sm font-extrabold text-ink-900">{project.name}</h2>
              <p className="mt-1 line-clamp-2 text-xs text-ink-600">{project.description}</p>
              {(project.integrationConfig?.githubRepo || project.repositories[0]?.fullName) && (
                <div className="mt-1.5 truncate font-mono text-[10px] text-blue-700">
                  {project.integrationConfig?.githubRepo || project.repositories[0]?.fullName}
                </div>
              )}

              <div className="mt-3 flex flex-wrap gap-1">
                {project.techStack.slice(0, 4).map((tech) => (
                  <span
                    key={tech}
                    className="rounded bg-surface-100 px-1.5 py-0.5 text-[10px] font-semibold text-ink-700"
                  >
                    {tech}
                  </span>
                ))}
              </div>

              <div className="mt-4 w-full border-t border-slate-100 pt-3">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-ink-500">Readiness</span>
                  <span className="font-mono font-bold text-ink-900">
                    {score.done}/{score.total} ({score.pct}%)
                  </span>
                </div>
                <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className={`h-full rounded-full ${fullyReady ? 'bg-emerald-500' : 'bg-amber-500'}`}
                    style={{ width: `${score.pct}%` }}
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Selected Project Detail — Clean Summary + Expand/Collapse Panels */}
      {selectedProject && (
        <div className="space-y-4">
          {/* Top Overview Card */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card">
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-200 pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="rounded bg-ink-900 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-400">
                    {selectedProject.key}
                  </span>
                  <h2 className="text-base font-extrabold text-ink-900">{selectedProject.name}</h2>
                </div>
                <p className="mt-1 text-xs text-ink-600">{selectedProject.description}</p>
              </div>
              <div className="flex items-center gap-2">
                <ConnectionPill
                  state={selectedProject.ticketSystemState}
                  label={selectedProject.ticketSystem}
                  isProd={isProd}
                />
                <button
                  type="button"
                  data-testid="delete-selected-project-btn"
                  disabled={deletingId === selectedProject.id}
                  onClick={() => {
                    setDeleteError(null);
                    setConfirmDeleteProject(selectedProject);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md border border-red-200 bg-red-50 px-3 py-1.5 text-[11px] font-bold text-red-700 hover:bg-red-100 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {deletingId === selectedProject.id ? 'Deleting...' : 'Delete Project'}
                </button>
              </div>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-slate-200 bg-surface-50 p-3 text-xs">
                <div className="flex items-center text-ink-500">
                  Repository
                  <InfoTooltip
                    title="Connected Repository"
                    description="The GitHub repo where AI agents create ai/* feature branches and open Pull Requests targeting develop."
                    example="owner/repo-name"
                  />
                </div>
                <div className="mt-0.5 truncate font-mono font-bold text-ink-900">
                  {selectedProject.integrationConfig?.githubRepo ||
                    selectedProject.repositories[0]?.fullName ||
                    'Not set'}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-surface-50 p-3 text-xs">
                <div className="flex items-center text-ink-500">
                  Diff Budget
                  <InfoTooltip
                    title="PR Diff Budget"
                    description="Maximum files and lines Agent A2 can change in a single Pull Request. Larger changes escalate for human review."
                  />
                </div>
                <div className="mt-0.5 font-mono font-bold text-ink-900">
                  {selectedProject.workflowSettings.diffBudgetFiles} files /{' '}
                  {selectedProject.workflowSettings.diffBudgetLines} lines
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-surface-50 p-3 text-xs">
                <div className="flex items-center text-ink-500">
                  Coverage Floor
                  <InfoTooltip
                    title="Minimum Test Coverage"
                    description="Minimum percentage of changed lines that must be covered by automated tests before Agent A3 passes the PR."
                  />
                </div>
                <div className="mt-0.5 font-mono font-bold text-ink-900">
                  {Math.round(selectedProject.workflowSettings.coverageThreshold * 100)}%
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-surface-50 p-3 text-xs">
                <div className="flex items-center text-ink-500">
                  Merge Policy
                  <InfoTooltip
                    title="Autonomous Merge Policy"
                    description="Auto merges verified PRs into develop once all 9 gates pass. Releasing develop → master ALWAYS requires human approval."
                  />
                </div>
                <div className="mt-0.5 font-bold text-ink-900">
                  {selectedProject.workflowSettings.autoMergeToDevelop
                    ? `Auto → ${selectedProject.integrationConfig?.workingBranch || selectedProject.repositories[0]?.defaultBranch || 'develop'}`
                    : 'Manual PR'}
                </div>
              </div>
            </div>
          </div>

          {/* Per-Project Branch Policy Selector (Protected Master + Working Target Branch) */}
          <BranchPolicySelector project={selectedProject} />

          {/* Expandable Panel 1: Dedicated Per-Project Webhooks & Repos */}
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
            <button
              type="button"
              onClick={() => setOpenSections((s) => ({ ...s, webhooks: !s.webhooks }))}
              className="flex w-full items-center justify-between px-5 py-3.5 text-left hover:bg-surface-50/70"
            >
              <div className="flex items-center gap-2">
                {openSections.webhooks ? (
                  <ChevronDown className="h-4 w-4 text-ink-500" />
                ) : (
                  <ChevronRight className="h-4 w-4 text-ink-500" />
                )}
                <Webhook className="h-4 w-4 text-blue-600" />
                <span className="text-sm font-extrabold text-ink-900">
                  Dedicated Webhooks &amp; Repository ({selectedProject.key})
                </span>
              </div>
              <span className="font-mono text-[11px] font-semibold text-emerald-700">
                target: {selectedProject.integrationConfig?.workingBranch || selectedProject.repositories[0]?.defaultBranch || 'develop'} · master ({selectedProject.integrationConfig?.protectedBranch || 'master'}) protected
              </span>
            </button>

            {openSections.webhooks && (
              <div className="space-y-3 border-t border-slate-100 p-5 text-xs">
                {isProd && (
                  <div className="grid gap-3 md:grid-cols-2">
                    <div className="rounded-lg border border-slate-200 bg-surface-50 p-3">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-ink-900">GitHub Webhook URL</span>
                        <button
                          type="button"
                          onClick={() =>
                            copyValue(
                              'proj-gh-url',
                              `${origin}/api/webhooks/github?project=${encodeURIComponent(selectedProject.key)}`
                            )
                          }
                          className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-700 hover:underline"
                        >
                          {copiedKey === 'proj-gh-url' ? (
                            <><Check className="h-3 w-3 text-emerald-600" /> Copied</>
                          ) : (
                            <><Copy className="h-3 w-3" /> Copy</>
                          )}
                        </button>
                      </div>
                      <div className="mt-1 break-all font-mono text-[11px] text-blue-700">
                        {`${origin}/api/webhooks/github?project=${encodeURIComponent(selectedProject.key)}`}
                      </div>
                      {selectedProject.integrationConfig?.githubWebhookSecret && (
                        <div className="mt-2 flex items-center justify-between border-t border-slate-200 pt-2">
                          <span className="font-mono text-[10px] text-ink-600">
                            Secret: {selectedProject.integrationConfig.githubWebhookSecret.slice(0, 12)}••••
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              copyValue(
                                'proj-gh-sec',
                                selectedProject.integrationConfig!.githubWebhookSecret
                              )
                            }
                            className="text-[10px] font-bold text-blue-700 hover:underline"
                          >
                            {copiedKey === 'proj-gh-sec' ? 'Copied!' : 'Copy Secret'}
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="rounded-lg border border-slate-200 bg-surface-50 p-3">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-ink-900">
                          {selectedProject.ticketSystem} Webhook URL
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            copyValue(
                              'proj-jira-url',
                              `${origin}/api/webhooks/jira?project=${encodeURIComponent(selectedProject.key)}`
                            )
                          }
                          className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-700 hover:underline"
                        >
                          {copiedKey === 'proj-jira-url' ? (
                            <><Check className="h-3 w-3 text-emerald-600" /> Copied</>
                          ) : (
                            <><Copy className="h-3 w-3" /> Copy</>
                          )}
                        </button>
                      </div>
                      <div className="mt-1 break-all font-mono text-[11px] text-blue-700">
                        {`${origin}/api/webhooks/jira?project=${encodeURIComponent(selectedProject.key)}`}
                      </div>
                      {selectedProject.integrationConfig?.jiraWebhookSecret && (
                        <div className="mt-2 flex items-center justify-between border-t border-slate-200 pt-2">
                          <span className="font-mono text-[10px] text-ink-600">
                            Secret: {selectedProject.integrationConfig.jiraWebhookSecret.slice(0, 12)}••••
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              copyValue(
                                'proj-jira-sec',
                                selectedProject.integrationConfig!.jiraWebhookSecret
                              )
                            }
                            className="text-[10px] font-bold text-blue-700 hover:underline"
                          >
                            {copiedKey === 'proj-jira-sec' ? 'Copied!' : 'Copy Secret'}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {selectedProject.repositories.map((repo) => (
                  <div
                    key={repo.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white p-3"
                  >
                    <div className="flex items-center gap-2 font-mono font-bold text-ink-900">
                      <FolderGit2 className="h-4 w-4 text-blue-600" />
                      {repo.fullName}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-ink-600">
                      <span className="inline-flex items-center gap-1 font-mono">
                        <GitBranch className="h-3 w-3 text-emerald-600" /> Target: <strong>{repo.defaultBranch}</strong>
                      </span>
                      <span className="inline-flex items-center gap-1 font-mono">
                        <Lock className="h-3 w-3 text-red-600" /> Protected: {repo.protectedBranches.join(', ')}
                      </span>
                      <span>Synced: {formatDateTime(repo.lastSyncedAt)}</span>
                    </div>
                  </div>
                ))}

                {isProd && (
                  <div className="flex justify-end">
                    <Link
                      href="/integrations"
                      className="text-[11px] font-bold text-blue-700 hover:underline"
                    >
                      Edit repo / Jira URL / secrets in Integrations →
                    </Link>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Expandable Panel 2: Project Readiness Checklist */}
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
            <button
              type="button"
              onClick={() => setOpenSections((s) => ({ ...s, readiness: !s.readiness }))}
              className="flex w-full items-center justify-between px-5 py-3.5 text-left hover:bg-surface-50/70"
            >
              <div className="flex items-center gap-2">
                {openSections.readiness ? (
                  <ChevronDown className="h-4 w-4 text-ink-500" />
                ) : (
                  <ChevronRight className="h-4 w-4 text-ink-500" />
                )}
                <span className="text-sm font-extrabold text-ink-900">
                  Project Readiness Checklist
                </span>
              </div>
              <span className="font-mono text-xs font-bold text-ink-700">
                {getReadinessScore(selectedProject).done}/{READINESS_LABELS.length} ready
              </span>
            </button>

            {openSections.readiness && (
              <div className="grid gap-2 border-t border-slate-100 p-5 sm:grid-cols-2">
                {READINESS_LABELS.map((item) => {
                  const ok = selectedProject.readiness[item.key];
                  return (
                    <div
                      key={item.key}
                      className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs ${
                        ok ? 'border-emerald-200 bg-emerald-50/40' : 'border-slate-200 bg-slate-50/60'
                      }`}
                    >
                      <span className="font-medium text-ink-900">{item.label}</span>
                      {ok ? (
                        <span className="inline-flex items-center gap-1 font-bold text-emerald-700">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Ready
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-semibold text-slate-500">
                          <XCircle className="h-3.5 w-3.5" /> Optional
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Expandable Panel 3: Project Context Docs */}
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
            <button
              type="button"
              onClick={() => setOpenSections((s) => ({ ...s, context: !s.context }))}
              className="flex w-full items-center justify-between px-5 py-3.5 text-left hover:bg-surface-50/70"
            >
              <div className="flex items-center gap-2">
                {openSections.context ? (
                  <ChevronDown className="h-4 w-4 text-ink-500" />
                ) : (
                  <ChevronRight className="h-4 w-4 text-ink-500" />
                )}
                <span className="text-sm font-extrabold text-ink-900">
                  Project Context &amp; Rules (CLAUDE.md / Architecture / Testing)
                </span>
              </div>
              <span className="text-[11px] font-semibold text-ink-500">
                {openSections.context ? 'Hide' : 'Expand'}
              </span>
            </button>

            {openSections.context && (
              <div className="border-t border-slate-100 p-5">
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: 'claudeMd', label: 'CLAUDE.md' },
                      { id: 'architectureSummary', label: 'Architecture' },
                      { id: 'businessRules', label: 'Business Rules' },
                      { id: 'testingGuide', label: 'Testing Guide' },
                      { id: 'lessonsLearned', label: 'Lessons' },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setContextTab(t.id)}
                      className={`rounded-md px-2.5 py-1 font-mono text-[11px] font-bold transition ${
                        contextTab === t.id
                          ? 'bg-ink-900 text-amber-400'
                          : 'border border-slate-200 bg-surface-50 text-ink-700 hover:bg-surface-100'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
                <pre className="mt-3 whitespace-pre-wrap rounded-lg bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100">
                  {selectedProject.contextPreview?.[contextTab] ??
                    `# ${selectedProject.name} (${selectedProject.key})\n- Stack: ${selectedProject.techStack.join(', ')}\n- Target Branch: develop (master protected)`}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Add Project Modal (With Per-Project Integration Fields + Collapsible Advanced Rules) */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 shadow-elevated">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-sm font-extrabold text-ink-900">
                  {isProd ? 'Add New Production Project' : 'Add Demo Project'}
                </h2>
                <p className="text-[11px] text-ink-500">
                  {isProd
                    ? 'Har project ke liye apna alag GitHub repo, Jira site & dedicated webhook URL auto-generate hoga.'
                    : 'Creates an isolated demo project in local workspace storage.'}
                </p>
              </div>
              <button type="button" onClick={() => setModalOpen(false)} aria-label="Close modal">
                <X className="h-4 w-4 text-ink-500" />
              </button>
            </div>

            {formError && (
              <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                {formError}
              </div>
            )}

            <form onSubmit={handleCreateProject} className="mt-4 space-y-3 text-xs">
              <div>
                <label className="block font-bold text-ink-800">Project Name *</label>
                <input
                  required
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g., My AI Project or Payments API"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="flex items-center font-bold text-ink-800">
                    Project / Jira Key *
                    <InfoTooltip
                      title="Project / Jira Key"
                      description="Unique short uppercase prefix matching your Jira board key. Incoming Jira webhooks (e.g., PAY-12) route automatically to this project."
                      example="KAN, PAY, SHOP, MSP"
                    />
                  </label>
                  <input
                    required
                    type="text"
                    value={newKey}
                    onChange={(e) => setNewKey(e.target.value)}
                    placeholder="e.g., PAY"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono uppercase"
                  />
                </div>
                <div>
                  <label className="flex items-center font-bold text-ink-800">
                    Ticket System
                    <InfoTooltip
                      title="Ticket System"
                      description="Where your team tracks engineering issues. Used to generate the right webhook endpoint and enable 2-way ticket sync."
                    />
                  </label>
                  <select
                    value={newTicketSys}
                    onChange={(e) =>
                      setNewTicketSys(e.target.value as 'Jira' | 'Azure DevOps' | 'Linear')
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                  >
                    <option value="Jira">Jira</option>
                    <option value="Linear">Linear</option>
                    <option value="Azure DevOps">Azure DevOps</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="flex items-center font-bold text-ink-800">
                  GitHub Repository (owner/repo) *
                  <InfoTooltip
                    title="GitHub Repository"
                    description="Your GitHub username/organization and repo name separated by a slash (or paste full https://github.com/owner/repo URL). AI agents branch ai/* from your working branch and open PRs here."
                    example="my-org/payments-api"
                  />
                </label>
                <div className="mt-1 flex gap-2">
                  <input
                    required
                    type="text"
                    value={newRepo}
                    onChange={(e) => setNewRepo(e.target.value)}
                    placeholder={defaultOwner ? `${defaultOwner}/my-repo` : 'owner/my-repo'}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                  <button
                    type="button"
                    onClick={fetchModalRepoBranches}
                    disabled={loadingModalBranches || !newRepo.trim()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-[11px] font-bold text-ink-800 hover:bg-slate-100 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${loadingModalBranches ? 'animate-spin' : ''}`}
                    />
                    {loadingModalBranches ? 'Loading...' : 'Load Branches'}
                  </button>
                </div>
                {modalBranchNotice && (
                  <p className="mt-1 text-[11px] text-blue-700">{modalBranchNotice}</p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="flex items-center font-bold text-rose-800">
                    Protected Master Branch *
                    <InfoTooltip
                      title="Master / Production Branch"
                      description="Protected production branch (e.g. main or master). AI agents are strictly blocked from targeting this branch."
                    />
                  </label>
                  <input
                    required
                    type="text"
                    list="modal-github-branches"
                    value={newProtectedBranch}
                    onChange={(e) => setNewProtectedBranch(e.target.value)}
                    placeholder="master or main"
                    className="mt-1 w-full rounded-lg border border-rose-200 bg-rose-50/40 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="flex items-center font-bold text-emerald-800">
                    Working / Target PR Branch *
                    <InfoTooltip
                      title="Working Target Branch"
                      description="Branch AI creates new ai/* feature branches from and opens Pull Requests into (e.g. develop, dev, staging)."
                    />
                  </label>
                  <input
                    required
                    type="text"
                    list="modal-github-branches"
                    value={newWorkingBranch}
                    onChange={(e) => setNewWorkingBranch(e.target.value)}
                    placeholder="develop or dev"
                    className="mt-1 w-full rounded-lg border border-emerald-200 bg-emerald-50/40 px-3 py-2 font-mono"
                  />
                </div>
                <datalist id="modal-github-branches">
                  {modalBranches.map((b) => (
                    <option key={b.name} value={b.name} />
                  ))}
                </datalist>
              </div>
              {modalBranches.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-200 bg-surface-50 px-2.5 py-2 text-[10px]">
                  <span className="font-bold text-ink-600">Repo branches:</span>
                  {modalBranches.map((b) => (
                    <span
                      key={b.name}
                      className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-ink-800"
                    >
                      {b.name}
                      {b.protected && <Lock className="h-2.5 w-2.5 text-rose-600" />}
                    </span>
                  ))}
                </div>
              )}

              {isProd && (
                <div>
                  <label className="flex items-center font-bold text-ink-800">
                    Project Jira Site URL (optional)
                    <InfoTooltip
                      title="Project Jira Site URL"
                      description="Your Atlassian Cloud domain for this project. Leave blank to automatically inherit the global JIRA_BASE_URL from environment settings."
                      example="https://your-company.atlassian.net"
                    />
                  </label>
                  <input
                    type="url"
                    value={newJiraUrl}
                    onChange={(e) => setNewJiraUrl(e.target.value)}
                    placeholder={defaultJiraUrl || 'https://your-site.atlassian.net'}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              )}

              <div>
                <label className="flex items-center font-bold text-ink-800">
                  Tech Stack (comma separated)
                  <InfoTooltip
                    title="Tech Stack"
                    description="Languages, frameworks, and databases used in this repo. Saved into CLAUDE.md so A1–A4 write idiomatic code and tests."
                    example="Kotlin, Android, Jetpack Compose, Room"
                  />
                </label>
                <input
                  type="text"
                  value={newStack}
                  onChange={(e) => setNewStack(e.target.value)}
                  placeholder="TypeScript, Next.js, PostgreSQL"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>

              {/* Collapsible Advanced: Custom Webhook Secrets, Diff Budget, Context Rules */}
              <div className="rounded-lg border border-slate-200 bg-surface-50">
                <button
                  type="button"
                  onClick={() => setAdvancedOpen((v) => !v)}
                  className="flex w-full items-center justify-between px-3 py-2 text-left font-bold text-ink-800"
                >
                  <span className="inline-flex items-center gap-1.5">
                    {advancedOpen ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                    Advanced Settings (Custom Webhook Secrets, Diff Budget, Rules)
                  </span>
                  <span className="text-[10px] font-medium text-ink-500">Optional</span>
                </button>

                {advancedOpen && (
                  <div className="space-y-3 border-t border-slate-200 bg-white p-3">
                    {isProd && (
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="flex items-center font-semibold text-ink-700">
                            GitHub Webhook Secret
                            <InfoTooltip
                              title="GitHub Webhook Secret"
                              description="Shared HMAC-SHA256 secret used to verify incoming GitHub webhooks. Leave blank to auto-generate a secure secret."
                            />
                          </label>
                          <input
                            type="text"
                            value={newGhSecret}
                            onChange={(e) => setNewGhSecret(e.target.value)}
                            placeholder="Auto-generated if empty"
                            className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                          />
                        </div>
                        <div>
                          <label className="flex items-center font-semibold text-ink-700">
                            Jira Webhook Secret
                            <InfoTooltip
                              title="Jira Webhook Secret"
                              description="Shared HMAC secret used to verify Jira Cloud webhook deliveries. Leave blank to auto-generate automatically."
                            />
                          </label>
                          <input
                            type="text"
                            value={newJiraSecret}
                            onChange={(e) => setNewJiraSecret(e.target.value)}
                            placeholder="Auto-generated if empty"
                            className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                          />
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="flex items-center font-semibold text-ink-700">
                          Max Files
                          <InfoTooltip
                            title="Max Files (Diff Budget)"
                            description="Maximum files Agent A2 is allowed to edit in one PR. Exceeding this cap pauses the PR for human review."
                            example="Default: 25 files"
                          />
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={200}
                          value={newMaxFiles}
                          onChange={(e) => setNewMaxFiles(Number(e.target.value))}
                          className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                        />
                      </div>
                      <div>
                        <label className="flex items-center font-semibold text-ink-700">
                          Max Lines
                          <InfoTooltip
                            title="Max Lines (Diff Budget)"
                            description="Maximum total added + removed lines allowed per PR so changes stay small, safe, and easy to review."
                            example="Default: 800 lines"
                          />
                        </label>
                        <input
                          type="number"
                          min={50}
                          max={5000}
                          value={newMaxLines}
                          onChange={(e) => setNewMaxLines(Number(e.target.value))}
                          className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                        />
                      </div>
                      <div>
                        <label className="flex items-center font-semibold text-ink-700">
                          Coverage %
                          <InfoTooltip
                            title="Minimum Test Coverage %"
                            description="Minimum changed-line test coverage Agent A3 must verify before passing a PR to A4 Code Review."
                            example="Default: 80%"
                          />
                        </label>
                        <input
                          type="number"
                          min={10}
                          max={100}
                          value={newCoveragePct}
                          onChange={(e) => setNewCoveragePct(Number(e.target.value))}
                          className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                        />
                      </div>
                    </div>

                    <label className="flex items-center gap-2 font-medium text-ink-800">
                      <input
                        type="checkbox"
                        checked={newAutoMerge}
                        onChange={(e) => setNewAutoMerge(e.target.checked)}
                      />
                      <span>
                        Allow autonomous merge into <code className="font-mono font-bold">develop</code>
                      </span>
                      <InfoTooltip
                        title="Autonomous Merge to develop"
                        description="When enabled, Agent A5 automatically squash-merges verified PRs into develop after all 9 checks pass. Uncheck for manual PR merge (Shadow Mode). master is ALWAYS human-only."
                      />
                    </label>

                    <div>
                      <label className="flex items-center font-semibold text-ink-700">
                        Overview &amp; Architecture
                        <InfoTooltip
                          title="Overview & Architecture"
                          description="Short description of your app layers, folders, and services. Loaded into CLAUDE.md so all 5 agents understand how the project is structured."
                        />
                      </label>
                      <textarea
                        rows={2}
                        value={newOverview}
                        onChange={(e) => setNewOverview(e.target.value)}
                        placeholder="Briefly describe architecture & modules..."
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                      />
                    </div>

                    <div>
                      <label className="flex items-center font-semibold text-ink-700">
                        Business Rules
                        <InfoTooltip
                          title="Business & Security Rules"
                          description="Strict rules agents must never break (e.g., auth checks, tenant isolation, validation rules, pricing formulas). Checked by A1 and A4."
                        />
                      </label>
                      <textarea
                        rows={2}
                        value={newBusinessRules}
                        onChange={(e) => setNewBusinessRules(e.target.value)}
                        placeholder="Key constraints & security rules..."
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                      />
                    </div>

                    <div>
                      <label className="flex items-center font-semibold text-ink-700">
                        Build &amp; Test Command
                        <InfoTooltip
                          title="Build & Test Command"
                          description="The exact terminal command to compile/check and run unit tests in this repo. Agent A2 & A3 use this to verify code passes before review."
                          example="Node: npm run typecheck && npm test | Android: ./gradlew testDebugUnitTest | Python: pytest"
                        />
                      </label>
                      <input
                        type="text"
                        value={newTestCmd}
                        onChange={(e) => setNewTestCmd(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-neutral-900 px-4 py-1.5 font-bold text-white hover:bg-neutral-800 disabled:opacity-50"
                >
                  {saving ? 'Saving to PostgreSQL...' : isProd ? 'Save Project' : 'Create Project'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Project Confirmation Modal */}
      {confirmDeleteProject && (
        <div
          data-testid="delete-project-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]"
        >
          <div className="w-full max-w-md rounded-2xl border border-red-200 bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-red-100 text-red-700">
                  <AlertTriangle className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-base font-extrabold text-ink-900">Delete Project?</h2>
                  <p className="text-xs text-ink-500">
                    {confirmDeleteProject.name} ({confirmDeleteProject.key})
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={() => setConfirmDeleteProject(null)}
                className="rounded p-1 text-ink-500 hover:bg-surface-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-2 rounded-lg border border-red-100 bg-red-50/60 p-3 text-xs text-red-900">
              <p>
                This will permanently remove{' '}
                <span className="font-bold">{confirmDeleteProject.name}</span>{' '}
                {confirmDeleteProject.integrationConfig?.githubRepo ? (
                  <>
                    (<code className="font-mono">{confirmDeleteProject.integrationConfig.githubRepo}</code>)
                  </>
                ) : null}{' '}
                along with its synced tickets, approvals, and webhook configuration.
              </p>
              <p className="text-[11px] text-red-700">
                Your actual GitHub repository and Jira issues remain untouched — you can connect another GitHub project immediately after deleting.
              </p>
            </div>

            {deleteError && (
              <div className="mt-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-medium text-red-800">
                {deleteError}
              </div>
            )}

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={() => setConfirmDeleteProject(null)}
                className="rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-semibold text-ink-700 hover:bg-surface-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="confirm-delete-project-btn"
                disabled={Boolean(deletingId)}
                onClick={handleConfirmDeleteProject}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {deletingId ? 'Deleting...' : 'Yes, Delete Project'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ConnectionPill({
  state,
  label,
  isProd = false,
}: {
  state: IntegrationConnectionState;
  label?: string;
  isProd?: boolean;
}) {
  const map: Record<IntegrationConnectionState, string> = {
    Connected: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    'Connected (demo)': 'border-emerald-200 bg-emerald-50 text-emerald-700',
    'Not connected': 'border-slate-200 bg-slate-100 text-slate-600',
    'Authentication required': 'border-amber-200 bg-amber-50 text-amber-800',
    'Connection expired': 'border-orange-200 bg-orange-50 text-orange-800',
    'Connection error': 'border-red-200 bg-red-50 text-red-700',
  };
  const displayText = isProd && state === 'Connected (demo)' ? 'Connected' : state;
  return (
    <span className={`rounded-md border px-2 py-0.5 text-[11px] font-bold ${map[state]}`}>
      {label ? `${label}: ` : ''}
      {displayText}
    </span>
  );
}
