'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  CheckCircle2,
  FolderGit2,
  GitBranch,
  Lock,
  Plus,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { IntegrationConnectionState, Project } from '@/domain/models/types';
import { useWorkspace } from '@/hooks/useWorkspace';
import { formatDateTime } from '@/lib/utils/format';

const READINESS_LABELS: Array<{ key: keyof Project['readiness']; label: string }> = [
  { key: 'rootClaudeMd', label: 'Root CLAUDE.md' },
  { key: 'moduleDocs', label: 'Module documentation' },
  { key: 'architectureDocs', label: 'Architecture docs' },
  { key: 'adrs', label: 'ADRs (docs/adr/)' },
  { key: 'businessRules', label: 'Business rules' },
  { key: 'testingGuide', label: 'Testing guide' },
  { key: 'gitBranchProtection', label: 'Git branch protection (master + develop)' },
  { key: 'agentPermissions', label: 'Agent permissions (.claude/settings.json)' },
];

export function ProjectsView() {
  const { state, tenantProjects, createDemoProject, refreshProdStatus } = useWorkspace();
  const isProd = state.appMode === 'prod';
  const defaultOwner = state.prodConfig.githubOrg || 'adarshg2300';

  const [selectedId, setSelectedId] = useState<string>(tenantProjects[0]?.id ?? '');
  const [contextTab, setContextTab] = useState<
    'claudeMd' | 'architectureSummary' | 'businessRules' | 'testingGuide' | 'lessonsLearned'
  >('claudeMd');
  const [modalOpen, setModalOpen] = useState(false);

  // Full multi-project form inputs
  const [newName, setNewName] = useState('');
  const [newKey, setNewKey] = useState('');
  const [newRepo, setNewRepo] = useState('');
  const [newStack, setNewStack] = useState('TypeScript, Next.js, PostgreSQL');
  const [newTicketSys, setNewTicketSys] = useState<'Jira' | 'Azure DevOps' | 'Linear'>('Jira');
  const [newOverview, setNewOverview] = useState('');
  const [newBusinessRules, setNewBusinessRules] = useState('');
  const [newTestCmd, setNewTestCmd] = useState('npm run typecheck && npm test');
  const [newAutoMerge, setNewAutoMerge] = useState(true);
  const [newMaxFiles, setNewMaxFiles] = useState(25);
  const [newMaxLines, setNewMaxLines] = useState(800);
  const [newCoveragePct, setNewCoveragePct] = useState(80);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const selectedProject = tenantProjects.find((p) => p.id === selectedId) ?? tenantProjects[0];

  const getReadinessScore = (p: Project) => {
    const values = Object.values(p.readiness);
    const done = values.filter(Boolean).length;
    return { done, total: values.length, pct: Math.round((done / values.length) * 100) };
  };

  const resetForm = () => {
    setNewName('');
    setNewKey('');
    setNewRepo('');
    setNewOverview('');
    setNewBusinessRules('');
    setNewTestCmd('npm run typecheck && npm test');
    setNewAutoMerge(true);
    setNewMaxFiles(25);
    setNewMaxLines(800);
    setNewCoveragePct(80);
    setFormError(null);
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newKey.trim() || !newRepo.trim()) return;
    setFormError(null);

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
      `Target develop branch only. Keep PR diffs within ${newMaxFiles} files / ${newMaxLines} lines.`;
    const testGuideText = `Run "${newTestCmd.trim() || 'npm test'}" before code review. Minimum ${newCoveragePct}% changed-line coverage.`;

    const contextDocs = {
      claudeMd: `# CLAUDE.md — ${newName.trim()}\n- Repository: ${fullRepoName}\n- Project Key: ${cleanKey}\n- Overview: ${overviewText}\n- Tech Stack: ${stackList.join(', ')}\n- Test Command: ${newTestCmd.trim() || 'npm test'}\n- Branching: Branch ai/<TICKET>-<slug> from develop ONLY. Never push to master/main.`,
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

    // PRODUCTION MODE: Save permanently to Cloud Neon PostgreSQL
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

    // DEMO MODE: Local workspace state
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
          defaultBranch: 'develop',
          protectedBranches: ['develop', 'master'],
          connectionState: 'Connected (demo)',
          lastSyncedAt: new Date().toISOString(),
          activeModuleLocks: [],
        },
      ],
      readiness,
      workflowSettings,
      contextPreview: contextDocs,
    });
    if (res.ok) {
      resetForm();
      setModalOpen(false);
    }
  };

  const handleDeleteProdProject = async (project: Project) => {
    if (!isProd) return;
    setDeletingId(project.id);
    try {
      const res = await fetch(`/api/prod/projects/${encodeURIComponent(project.id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        await refreshProdStatus();
        if (selectedId === project.id) {
          setSelectedId('');
        }
      }
    } finally {
      setDeletingId(null);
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
              ? 'Create and manage multiple production projects directly in PostgreSQL.'
              : 'Inspect repository connections, technology stacks, context completeness, and readiness gates.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setFormError(null);
            if (!newRepo && isProd && defaultOwner) {
              setNewRepo(`${defaultOwner}/`);
            }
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
            Add your repository, Jira/Linear project key, tech stack, and workflow rules to start delivering tickets.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-4 py-2 text-xs font-semibold text-white hover:bg-neutral-800"
            >
              <Plus className="h-3.5 w-3.5" /> Add Project
            </button>
            <Link
              href="/integrations"
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-4 py-2 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
            >
              View Live Integrations
            </Link>
          </div>
        </div>
      )}

      {/* Project Cards Grid */}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {tenantProjects.map((project) => {
          const score = getReadinessScore(project);
          const isConnected = project.ticketSystemState === 'Connected (demo)';
          const fullyReady = score.done >= 6 && isConnected;
          const active = selectedProject?.id === project.id;

          return (
            <button
              key={project.id}
              type="button"
              onClick={() => setSelectedId(project.id)}
              className={`flex flex-col rounded-xl border-2 bg-white p-4 text-left shadow-card transition ${
                active ? 'border-amber-400 ring-2 ring-amber-200' : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="rounded bg-ink-900 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-400">
                  {project.key}
                </span>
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
                      : 'Setup Incomplete'
                    : fullyReady
                    ? 'Ready (Demo)'
                    : 'Config Incomplete'}
                </span>
              </div>

              <h2 className="mt-2.5 text-sm font-extrabold text-ink-900">{project.name}</h2>
              <p className="mt-1 line-clamp-2 text-xs text-ink-600">{project.description}</p>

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
            </button>
          );
        })}
      </div>

      {/* Selected Project Detail */}
      {selectedProject && (
        <div className="grid gap-6 xl:grid-cols-12">
          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-card xl:col-span-7">
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-200 pb-4">
              <div>
                <h2 className="text-base font-extrabold text-ink-900">{selectedProject.name}</h2>
                <p className="mt-1 text-xs text-ink-600">{selectedProject.description}</p>
              </div>
              <div className="flex items-center gap-2">
                <ConnectionPill
                  state={selectedProject.ticketSystemState}
                  label={selectedProject.ticketSystem}
                  isProd={isProd}
                />
                {isProd && (
                  <button
                    type="button"
                    disabled={deletingId === selectedProject.id}
                    onClick={() => handleDeleteProdProject(selectedProject)}
                    title="Delete project from PostgreSQL"
                    className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2 py-1 text-[11px] font-bold text-red-700 hover:bg-red-100 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {deletingId === selectedProject.id ? 'Deleting...' : 'Delete'}
                  </button>
                )}
              </div>
            </div>

            <div>
              <h3 className="text-xs font-bold uppercase tracking-wide text-ink-500">
                Connected Repositories
              </h3>
              <div className="mt-2 space-y-2.5">
                {selectedProject.repositories.map((repo) => (
                  <div
                    key={repo.id}
                    className="rounded-lg border border-slate-200 bg-surface-50 p-3.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-mono font-bold text-ink-900">
                        <FolderGit2 className="h-4 w-4 text-blue-600" />
                        {repo.fullName}
                      </div>
                      <ConnectionPill state={repo.connectionState} isProd={isProd} />
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-ink-600">
                      <span className="inline-flex items-center gap-1 font-mono">
                        <GitBranch className="h-3 w-3 text-emerald-600" /> AI Target:{' '}
                        <strong>{repo.defaultBranch}</strong>
                      </span>
                      <span className="inline-flex items-center gap-1 font-mono">
                        <Lock className="h-3 w-3 text-red-600" /> Protected:{' '}
                        {repo.protectedBranches.join(', ')}
                      </span>
                      <span>Synced: {formatDateTime(repo.lastSyncedAt)}</span>
                    </div>
                    {repo.activeModuleLocks.length > 0 && (
                      <div className="mt-2 rounded bg-amber-50 px-2 py-1 font-mono text-[10px] text-amber-900">
                        Active Module Leases:{' '}
                        {repo.activeModuleLocks.map((l) => `${l.module} (${l.ticketKey})`).join(', ')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-slate-200 p-3 text-xs">
                <div className="text-ink-500">Diff Budget</div>
                <div className="mt-0.5 font-mono font-bold text-ink-900">
                  {selectedProject.workflowSettings.diffBudgetFiles} files /{' '}
                  {selectedProject.workflowSettings.diffBudgetLines} lines
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 p-3 text-xs">
                <div className="text-ink-500">Coverage Threshold</div>
                <div className="mt-0.5 font-mono font-bold text-ink-900">
                  {Math.round(selectedProject.workflowSettings.coverageThreshold * 100)}% changed lines
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 p-3 text-xs">
                <div className="text-ink-500">Merge Policy</div>
                <div className="mt-0.5 font-bold text-ink-900">
                  {selectedProject.workflowSettings.autoMergeToDevelop
                    ? 'Auto-merge to develop'
                    : 'Manual PR merge'}
                </div>
              </div>
            </div>
          </div>

          {/* Project Readiness Checklist */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card xl:col-span-5">
            <h3 className="text-sm font-bold text-ink-900">Project Readiness</h3>
            <p className="mt-0.5 text-xs text-ink-500">
              Context and branch safety status for {selectedProject.name}.
            </p>

            {getReadinessScore(selectedProject).done < READINESS_LABELS.length && !isProd && (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <span>
                  <strong>Incomplete Setup:</strong> Add architecture docs, business rules, or ADRs to reach 100%.
                </span>
              </div>
            )}

            <div className="mt-4 space-y-2">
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
          </div>

          {/* Project Context Docs */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card xl:col-span-12">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-extrabold text-ink-900">
                  Project Context — {selectedProject.name}
                </h3>
                <p className="text-xs text-ink-500">
                  Isolated rules and instructions loaded by agents when working on this project.
                </p>
              </div>
              <div className="flex flex-wrap gap-1">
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
            </div>

            <pre className="mt-3 whitespace-pre-wrap rounded-lg bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100">
              {selectedProject.contextPreview?.[contextTab] ??
                `# ${selectedProject.name} (${selectedProject.key})\n- Stack: ${selectedProject.techStack.join(', ')}\n- Target Branch: develop (master protected)\n- Add custom rules when creating or updating this project.`}
            </pre>
          </div>
        </div>
      )}

      {/* Add Project Modal (Persists to PostgreSQL in Prod Mode!) */}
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
                    ? 'Saves directly to your PostgreSQL database. You can add as many projects as you need.'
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
                  placeholder="e.g., My AI Project or Billing API"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-ink-800">Project / Jira Key *</label>
                  <input
                    required
                    type="text"
                    value={newKey}
                    onChange={(e) => setNewKey(e.target.value)}
                    placeholder="e.g., KAN"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono uppercase"
                  />
                </div>
                <div>
                  <label className="block font-bold text-ink-800">Ticket System</label>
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
                <label className="block font-bold text-ink-800">GitHub Repository (owner/repo) *</label>
                <input
                  required
                  type="text"
                  value={newRepo}
                  onChange={(e) => setNewRepo(e.target.value)}
                  placeholder={`${defaultOwner}/my-repo`}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
              </div>

              <div>
                <label className="block font-bold text-ink-800">Tech Stack (comma separated)</label>
                <input
                  type="text"
                  value={newStack}
                  onChange={(e) => setNewStack(e.target.value)}
                  placeholder="TypeScript, Next.js, PostgreSQL"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block font-bold text-ink-800">Max Files</label>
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
                  <label className="block font-bold text-ink-800">Max Lines</label>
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
                  <label className="block font-bold text-ink-800">Coverage %</label>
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

              <label className="flex items-center gap-2 rounded-lg border border-slate-200 bg-surface-50 px-3 py-2 font-medium text-ink-800">
                <input
                  type="checkbox"
                  checked={newAutoMerge}
                  onChange={(e) => setNewAutoMerge(e.target.checked)}
                />
                Allow autonomous merge into <code className="font-mono font-bold">develop</code> (master always protected)
              </label>

              <div>
                <label className="block font-bold text-ink-800">Project Overview &amp; Architecture</label>
                <textarea
                  rows={2}
                  value={newOverview}
                  onChange={(e) => setNewOverview(e.target.value)}
                  placeholder="Briefly describe what this project does and its architecture..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>

              <div>
                <label className="block font-bold text-ink-800">Business Rules &amp; Constraints</label>
                <textarea
                  rows={2}
                  value={newBusinessRules}
                  onChange={(e) => setNewBusinessRules(e.target.value)}
                  placeholder="Key business rules, API contracts, security rules..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>

              <div>
                <label className="block font-bold text-ink-800">Build &amp; Test Command</label>
                <input
                  type="text"
                  value={newTestCmd}
                  onChange={(e) => setNewTestCmd(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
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
