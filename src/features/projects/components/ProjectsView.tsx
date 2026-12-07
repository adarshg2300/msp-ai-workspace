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
  X,
  XCircle,
} from 'lucide-react';
import type { IntegrationConnectionState, Project } from '@/domain/models/types';
import { useWorkspace } from '@/hooks/useWorkspace';
import { formatDateTime } from '@/lib/utils/format';

const READINESS_LABELS: Array<{ key: keyof Project['readiness']; label: string }> = [
  { key: 'rootClaudeMd', label: 'Root CLAUDE.md (L1)' },
  { key: 'moduleDocs', label: 'Module documentation (L2)' },
  { key: 'architectureDocs', label: 'Architecture docs (L4)' },
  { key: 'adrs', label: 'ADRs (docs/adr/)' },
  { key: 'businessRules', label: 'Business rules (docs/business-rules.md)' },
  { key: 'testingGuide', label: 'Testing guide (docs/testing-guide.md)' },
  { key: 'gitBranchProtection', label: 'Git branch protection (master + develop)' },
  { key: 'agentPermissions', label: 'Agent permissions (.claude/settings.json)' },
];

export function ProjectsView() {
  const { state, tenantProjects, createDemoProject } = useWorkspace();
  const [selectedId, setSelectedId] = useState<string>(tenantProjects[0]?.id ?? '');
  const [contextTab, setContextTab] = useState<'claudeMd' | 'architectureSummary' | 'businessRules' | 'testingGuide' | 'lessonsLearned'>('claudeMd');
  const [modalOpen, setModalOpen] = useState(false);

  const [newName, setNewName] = useState('');
  const [newKey, setNewKey] = useState('');
  const [newRepo, setNewRepo] = useState('');
  const [newStack, setNewStack] = useState('TypeScript, Node.js, PostgreSQL');
  const [newTicketSys, setNewTicketSys] = useState<'Jira' | 'Azure DevOps' | 'Linear'>('Jira');
  const [newOverview, setNewOverview] = useState('');
  const [newBusinessRules, setNewBusinessRules] = useState('');
  const [newTestCmd, setNewTestCmd] = useState('npm run typecheck && npm test');

  const selectedProject = tenantProjects.find((p) => p.id === selectedId) ?? tenantProjects[0];

  const getReadinessScore = (p: Project) => {
    const values = Object.values(p.readiness);
    const done = values.filter(Boolean).length;
    return { done, total: values.length, pct: Math.round((done / values.length) * 100) };
  };

  const handleCreateProject = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newKey.trim() || !newRepo.trim()) return;
    const stackList = newStack.split(',').map((s) => s.trim()).filter(Boolean);
    const overviewText =
      newOverview.trim() ||
      `Managed project "${newName.trim()}" onboarded to MSP AI WORKSPACE with isolated context.`;
    const rulesText =
      newBusinessRules.trim() ||
      'Enforce strict tenant isolation, validate all inputs, and keep PR diffs within 25 files / 800 lines.';

    const res = createDemoProject({
      key: newKey.trim().toUpperCase().slice(0, 6),
      name: newName.trim(),
      description: overviewText,
      techStack: stackList,
      ticketSystem: newTicketSys,
      ticketSystemState: 'Connected (demo)',
      repositories: [
        {
          id: `repo-${Date.now().toString(36)}`,
          name: newRepo.trim(),
          fullName: `acme-retail/${newRepo.trim()}`,
          defaultBranch: 'develop',
          protectedBranches: ['develop', 'master'],
          connectionState: 'Connected (demo)',
          lastSyncedAt: new Date().toISOString(),
          activeModuleLocks: [],
        },
      ],
      readiness: {
        rootClaudeMd: true,
        moduleDocs: true,
        architectureDocs: Boolean(newOverview.trim()),
        adrs: false,
        businessRules: Boolean(newBusinessRules.trim()),
        testingGuide: Boolean(newTestCmd.trim()),
        gitBranchProtection: true,
        agentPermissions: true,
      },
      workflowSettings: {
        autoMergeToDevelop: false,
        maxParallelTickets: 2,
        diffBudgetFiles: 25,
        diffBudgetLines: 800,
        coverageThreshold: 0.8,
        shadowMode: true,
      },
      contextPreview: {
        claudeMd: `# CLAUDE.md — ${newName.trim()} (Auto-Bootstrapped L1 Constitution)\n- Overview: ${overviewText}\n- Stack: ${stackList.join(', ')}\n- Build/Test Command: ${newTestCmd.trim() || 'npm test'}\n- Branching: Branch ai/<TICKET>-<slug> from develop ONLY.\n- Never Do: Never push to develop/master, never edit CI/infra/CODEOWNERS/.env.`,
        architectureSummary: overviewText,
        businessRules: rulesText,
        testingGuide: `Run "${newTestCmd.trim() || 'npm test'}" inside isolated Testcontainers sandbox. Every AC needs >= 1 named unit test.`,
        lessonsLearned: 'Phase 0 initialized — future recurring A3/A4 findings will be proposed via PR to docs/agent-lessons.md.',
      },
    });
    if (res.ok) {
      setNewName('');
      setNewKey('');
      setNewRepo('');
      setNewOverview('');
      setNewBusinessRules('');
      setModalOpen(false);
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
            {state.appMode === 'prod'
              ? 'Production workspace — only real projects you onboard appear here (zero dummy data).'
              : 'Inspect repository connections, technology stacks, context completeness, and Phase 0 readiness gates.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setModalOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-neutral-800"
        >
          <Plus className="h-4 w-4" /> {state.appMode === 'prod' ? 'Add Real Project' : 'Add Demo Project'}
        </button>
      </div>

      {/* Empty State for Clean Prod Workspace */}
      {tenantProjects.length === 0 && (
        <div
          data-testid="projects-empty-state"
          className="rounded-2xl border border-dashed border-neutral-300 bg-white p-10 text-center"
        >
          <FolderGit2 className="mx-auto h-8 w-8 text-neutral-400" />
          <h2 className="mt-3 text-base font-bold text-neutral-900">
            No {state.appMode === 'prod' ? 'production' : ''} projects added yet
          </h2>
          <p className="mx-auto mt-1 max-w-md text-xs text-neutral-500">
            Add your real repository (Web, Android, API, etc.) with its <code className="font-mono">CLAUDE.md</code> overview and business rules so all 5 agents understand your codebase.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-4 py-2 text-xs font-semibold text-white hover:bg-neutral-800"
            >
              <Plus className="h-3.5 w-3.5" /> Add Real Project
            </button>
            <Link
              href="/guide"
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-4 py-2 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
            >
              Open Setup Guide (Jira / GitHub / Claude)
            </Link>
          </div>
        </div>
      )}

      {/* Project Cards */}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {tenantProjects.map((project) => {
          const score = getReadinessScore(project);
          const fullyReady = score.done === score.total && project.ticketSystemState === 'Connected (demo)';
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
                  {fullyReady ? 'Ready (Demo)' : 'Config Incomplete'}
                </span>
              </div>

              <h2 className="mt-2.5 text-sm font-extrabold text-ink-900">{project.name}</h2>
              <p className="mt-1 line-clamp-2 text-xs text-ink-600">{project.description}</p>

              <div className="mt-3 flex flex-wrap gap-1">
                {project.techStack.slice(0, 4).map((tech) => (
                  <span key={tech} className="rounded bg-surface-100 px-1.5 py-0.5 text-[10px] font-semibold text-ink-700">
                    {tech}
                  </span>
                ))}
              </div>

              <div className="mt-4 w-full border-t border-slate-100 pt-3">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-ink-500">Context Readiness</span>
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
              <ConnectionPill state={selectedProject.ticketSystemState} label={selectedProject.ticketSystem} />
            </div>

            <div>
              <h3 className="text-xs font-bold uppercase tracking-wide text-ink-500">Connected Repositories</h3>
              <div className="mt-2 space-y-2.5">
                {selectedProject.repositories.map((repo) => (
                  <div key={repo.id} className="rounded-lg border border-slate-200 bg-surface-50 p-3.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-mono font-bold text-ink-900">
                        <FolderGit2 className="h-4 w-4 text-blue-600" />
                        {repo.fullName}
                      </div>
                      <ConnectionPill state={repo.connectionState} />
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-ink-600">
                      <span className="inline-flex items-center gap-1 font-mono">
                        <GitBranch className="h-3 w-3 text-emerald-600" /> AI Target: <strong>{repo.defaultBranch}</strong>
                      </span>
                      <span className="inline-flex items-center gap-1 font-mono">
                        <Lock className="h-3 w-3 text-red-600" /> Protected: {repo.protectedBranches.join(', ')}
                      </span>
                      <span>Last Sync: {formatDateTime(repo.lastSyncedAt)}</span>
                    </div>
                    {repo.activeModuleLocks.length > 0 && (
                      <div className="mt-2 rounded bg-amber-50 px-2 py-1 font-mono text-[10px] text-amber-900">
                        Active Module Leases: {repo.activeModuleLocks.map((l) => `${l.module} (${l.ticketKey})`).join(', ')}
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
                  {selectedProject.workflowSettings.diffBudgetFiles} files / {selectedProject.workflowSettings.diffBudgetLines} lines
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 p-3 text-xs">
                <div className="text-ink-500">Coverage Threshold</div>
                <div className="mt-0.5 font-mono font-bold text-ink-900">
                  {Math.round(selectedProject.workflowSettings.coverageThreshold * 100)}% changed lines
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 p-3 text-xs">
                <div className="text-ink-500">Rollout Mode</div>
                <div className="mt-0.5 font-bold text-ink-900">
                  {selectedProject.workflowSettings.shadowMode ? 'Shadow Mode (Read-Only)' : 'General (develop auto-merge)'}
                </div>
              </div>
            </div>
          </div>

          {/* 8-Item Project Readiness Checklist */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card xl:col-span-5">
            <h3 className="text-sm font-bold text-ink-900">Project Readiness Checklist</h3>
            <p className="mt-0.5 text-xs text-ink-500">
              A project cannot be considered autonomous-ready until all 8 Phase 0 foundations pass.
            </p>

            {getReadinessScore(selectedProject).done < READINESS_LABELS.length && (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <span>
                  <strong>Not Production-Ready:</strong> Missing required context or security configuration. Autonomous merges remain blocked until completed.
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
                      ok ? 'border-emerald-200 bg-emerald-50/40' : 'border-red-200 bg-red-50/40'
                    }`}
                  >
                    <span className="font-medium text-ink-900">{item.label}</span>
                    {ok ? (
                      <span className="inline-flex items-center gap-1 font-bold text-emerald-700">
                        <CheckCircle2 className="h-3.5 w-3.5" /> Configured
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 font-bold text-red-700">
                        <XCircle className="h-3.5 w-3.5" /> Missing
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Particular Project 7-Layer Context Inspector */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card xl:col-span-12">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-extrabold text-ink-900">
                  How All 5 Agents Know &ldquo;{selectedProject.name}&rdquo; — Isolated Project Context (PDF §5)
                </h3>
                <p className="text-xs text-ink-500">
                  When any ticket runs for <strong>{selectedProject.name}</strong>, each agent sandbox loads these repo-native files via{' '}
                  <code className="font-mono">setting_sources=[&quot;project&quot;]</code>. Agents never share context across different client projects.
                </p>
              </div>
              <div className="flex flex-wrap gap-1">
                {(
                  [
                    { id: 'claudeMd', label: 'L1 · /CLAUDE.md' },
                    { id: 'architectureSummary', label: 'L4 · architecture.md' },
                    { id: 'businessRules', label: 'L4 · business-rules.md' },
                    { id: 'testingGuide', label: 'L4 · testing-guide.md' },
                    { id: 'lessonsLearned', label: 'L7 · agent-lessons.md' },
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
                'No context preview configured yet for this layer. Run Phase 0 onboarding to draft CLAUDE.md and docs/.'}
            </pre>
          </div>
        </div>
      )}

      {/* Create Demo Project Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 shadow-elevated">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-sm font-extrabold text-ink-900">Onboard New Project</h2>
                <p className="text-[11px] text-ink-500">
                  Auto-bootstraps isolated CLAUDE.md, business rules &amp; testing guide so all 5 agents understand this project.
                </p>
              </div>
              <button type="button" onClick={() => setModalOpen(false)} aria-label="Close modal">
                <X className="h-4 w-4 text-ink-500" />
              </button>
            </div>
            <form onSubmit={handleCreateProject} className="mt-4 space-y-3 text-xs">
              <div>
                <label className="block font-bold text-ink-800">Project Name</label>
                <input
                  required
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g., Inventory Sync Service"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-ink-800">Project Key</label>
                  <input
                    required
                    type="text"
                    value={newKey}
                    onChange={(e) => setNewKey(e.target.value)}
                    placeholder="INV"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono uppercase"
                  />
                </div>
                <div>
                  <label className="block font-bold text-ink-800">Ticket System</label>
                  <select
                    value={newTicketSys}
                    onChange={(e) => setNewTicketSys(e.target.value as 'Jira' | 'Azure DevOps' | 'Linear')}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                  >
                    <option value="Jira">Jira</option>
                    <option value="Azure DevOps">Azure DevOps</option>
                    <option value="Linear">Linear</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-bold text-ink-800">Repository Name</label>
                <input
                  required
                  type="text"
                  value={newRepo}
                  onChange={(e) => setNewRepo(e.target.value)}
                  placeholder="inventory-sync-api"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block font-bold text-ink-800">Tech Stack (comma separated)</label>
                <input
                  type="text"
                  value={newStack}
                  onChange={(e) => setNewStack(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-bold text-ink-800">Project Overview &amp; Architecture (becomes L1 CLAUDE.md)</label>
                <textarea
                  rows={2}
                  value={newOverview}
                  onChange={(e) => setNewOverview(e.target.value)}
                  placeholder="Describe modules, architecture pattern, and purpose for A1–A5 agents..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-bold text-ink-800">MSP Business Rules (becomes L4 docs/business-rules.md)</label>
                <textarea
                  rows={2}
                  value={newBusinessRules}
                  onChange={(e) => setNewBusinessRules(e.target.value)}
                  placeholder="e.g., SLA deadlines, tenant isolation rules, billing invariants..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-bold text-ink-800">Build &amp; Test Command (used by A2 &amp; A3)</label>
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
                  className="rounded-lg bg-amber-400 px-4 py-1.5 font-bold text-ink-900 hover:bg-amber-500"
                >
                  Create &amp; Bootstrap Context
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function ConnectionPill({ state, label }: { state: IntegrationConnectionState; label?: string }) {
  const map: Record<IntegrationConnectionState, string> = {
    'Connected (demo)': 'border-emerald-200 bg-emerald-50 text-emerald-700',
    'Not connected': 'border-slate-200 bg-slate-100 text-slate-600',
    'Authentication required': 'border-amber-200 bg-amber-50 text-amber-800',
    'Connection expired': 'border-orange-200 bg-orange-50 text-orange-800',
    'Connection error': 'border-red-200 bg-red-50 text-red-700',
  };
  return (
    <span className={`rounded-md border px-2 py-0.5 text-[11px] font-bold ${map[state]}`}>
      {label ? `${label}: ` : ''}
      {state}
    </span>
  );
}
