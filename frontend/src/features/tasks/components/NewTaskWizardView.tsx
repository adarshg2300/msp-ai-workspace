'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  GitBranch,
  Lock,
  Plus,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  AUTONOMOUS_ELIGIBLE_CATEGORIES,
  OUT_OF_SCOPE_CATEGORIES,
  type DemoScenarioId,
  type PriorityLevel,
  type RiskLevel,
  type TicketCategory,
} from '@/domain/models/types';
import { useWorkspace } from '@/hooks/useWorkspace';
import { DEMO_SCENARIOS } from '@/lib/constants/agents';
import {
  validateCreateTaskInput,
  type CreateTaskInput,
} from '@/lib/validation/taskValidation';
import { InfoTooltip } from '@/components/shared/InfoTooltip';

const QA_QUICK_CATEGORIES: TicketCategory[] = AUTONOMOUS_ELIGIBLE_CATEGORIES;

export function NewTaskWizardView() {
  const router = useRouter();
  const {
    state,
    tenantProjects,
    tenantTickets,
    createTask,
    refreshProdStatus,
    selectActiveTicket,
    startAutoRun,
    showTaskCreatedPopup,
  } = useWorkspace();
  const isProd = state.appMode === 'prod';

  const defaultProject =
    tenantProjects.find((p) =>
      p.repositories.some(
        (r) => r.connectionState === 'Connected' || r.connectionState === 'Connected (demo)'
      )
    ) ?? tenantProjects[0];

  const defaultActiveRepos = (defaultProject?.repositories ?? []).filter((r) => r.isActive !== false);
  const defaultSingleRepo = defaultActiveRepos.length === 1 ? defaultActiveRepos[0] : undefined;

  const [form, setForm] = useState<CreateTaskInput>({
    title: '',
    description: '',
    category: 'Bug fix',
    projectId: defaultProject?.id ?? '',
    repositoryId: defaultSingleRepo?.id ?? '',
    priority: 'High',
    reporter: state.currentUserName,
    expectedBehaviour: '',
    acceptanceCriteria: [''],
    relevantModules: [],
    technicalNotes: '',
    referenceLinks: [],
    attachments: [],
    aiEligible: true,
    riskReview: 'low',
    targetBranch:
      defaultSingleRepo?.defaultBranch ||
      defaultProject?.integrationConfig?.workingBranch ||
      defaultProject?.repositories[0]?.defaultBranch ||
      'develop',
    scenarioId: 'happy_path',
    runIntegrationTests: true,
    runE2eTests: true,
  });

  const [autoStartOnCreate, setAutoStartOnCreate] = useState(true);
  const [syncToJira, setSyncToJira] = useState(true);
  const [customTicketKey, setCustomTicketKey] = useState('');
  const [optionalOpen, setOptionalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [newModule, setNewModule] = useState('');
  const [newLink, setNewLink] = useState('');
  const [submitAttempted, setSubmitAttempted] = useState(false);

  // Sync default project/repo/workingBranch once live projects hydrate from PostgreSQL
  useEffect(() => {
    if (tenantProjects.length > 0 && !tenantProjects.some((p) => p.id === form.projectId)) {
      const first = tenantProjects[0];
      const active = (first.repositories ?? []).filter((r) => r.isActive !== false);
      const onlyRepo = active.length === 1 ? active[0] : undefined;
      const working =
        onlyRepo?.defaultBranch ||
        first.integrationConfig?.workingBranch ||
        first.repositories[0]?.defaultBranch ||
        'develop';
      setForm((prev) => ({
        ...prev,
        projectId: first.id,
        repositoryId: onlyRepo?.id ?? '',
        targetBranch: working,
      }));
    }
  }, [tenantProjects, form.projectId]);

  const selectedProject = useMemo(
    () => tenantProjects.find((p) => p.id === form.projectId),
    [tenantProjects, form.projectId]
  );

  const activeProjectRepos = useMemo(
    () => (selectedProject?.repositories ?? []).filter((r) => r.isActive !== false),
    [selectedProject]
  );
  const isMultiRepoProject = activeProjectRepos.length > 1;
  const selectedRepo = useMemo(
    () => selectedProject?.repositories.find((r) => r.id === form.repositoryId),
    [selectedProject, form.repositoryId]
  );

  const projectWorkingBranch =
    selectedRepo?.defaultBranch?.trim() ||
    selectedProject?.integrationConfig?.workingBranch?.trim() ||
    selectedProject?.repositories[0]?.defaultBranch?.trim() ||
    'develop';
  const projectProtectedBranch =
    selectedRepo?.protectedBranches?.find((b) => ['master', 'main'].includes(b.toLowerCase())) ||
    selectedProject?.integrationConfig?.protectedBranch?.trim() ||
    'master';
  const projectRepo =
    selectedRepo?.fullName ||
    (!isMultiRepoProject
      ? selectedProject?.integrationConfig?.githubRepo ||
        selectedProject?.repositories[0]?.fullName ||
        ''
      : '');

  const validation = useMemo(
    () => validateCreateTaskInput(form, tenantProjects, tenantTickets),
    [form, tenantProjects, tenantTickets]
  );

  const handleProjectChange = (projectId: string) => {
    const proj = tenantProjects.find((p) => p.id === projectId);
    const active = (proj?.repositories ?? []).filter((r) => r.isActive !== false);
    const onlyRepo = active.length === 1 ? active[0] : undefined;
    const working =
      onlyRepo?.defaultBranch ||
      proj?.integrationConfig?.workingBranch ||
      proj?.repositories[0]?.defaultBranch ||
      'develop';
    setForm((prev) => ({
      ...prev,
      projectId,
      repositoryId: onlyRepo?.id ?? '',
      targetBranch: working,
    }));
  };

  const handleRepoSelect = (repoId: string) => {
    const repoObj = selectedProject?.repositories.find((r) => r.id === repoId);
    setForm((prev) => ({
      ...prev,
      repositoryId: repoId,
      targetBranch:
        repoObj?.defaultBranch?.trim() ||
        selectedProject?.integrationConfig?.workingBranch?.trim() ||
        'develop',
    }));
  };

  const handleCategorySelect = (category: TicketCategory) => {
    const outOfScope = OUT_OF_SCOPE_CATEGORIES.includes(category);
    setForm((prev) => ({
      ...prev,
      category,
      aiEligible: outOfScope ? false : prev.aiEligible,
    }));
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setSubmitAttempted(true);
    setSubmitError(null);
    if (!validation.valid) return;

    // PRODUCTION MODE: Persist directly to PostgreSQL (+ optional Jira Cloud 2-way issue creation)
    if (isProd) {
      setSubmitting(true);
      try {
        const repoObj = selectedProject?.repositories.find((r) => r.id === form.repositoryId);
        const res = await fetch('/api/prod/tickets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId: form.projectId,
            projectKey: selectedProject?.key,
            ticketKey: customTicketKey.trim() || undefined,
            title: form.title.trim(),
            description: form.description.trim(),
            category: form.category,
            priority: form.priority,
            risk: form.riskReview,
            repositoryId: repoObj?.id || form.repositoryId || undefined,
            repositoryName:
              repoObj?.fullName ||
              (!isMultiRepoProject ? selectedProject?.integrationConfig?.githubRepo || '' : ''),
            targetBranch: form.targetBranch.trim() || projectWorkingBranch,
            expectedBehaviour: form.expectedBehaviour.trim(),
            rawAcceptanceCriteria: form.acceptanceCriteria.filter((c) => c.trim()),
            relevantModules: form.relevantModules,
            syncToJira: syncToJira && selectedProject?.ticketSystem === 'Jira',
            autoStart: autoStartOnCreate && form.aiEligible,
          }),
        });
        const json = await res.json();
        if (!res.ok || !json?.ok) {
          setSubmitError(json?.error?.message || 'Failed to save task to PostgreSQL.');
          return;
        }
        await refreshProdStatus();
        const created = json.data?.ticket as { id?: string; ticketKey?: string; key?: string } | undefined;
        const createdId = created?.id;
        const createdKey = created?.ticketKey || created?.key || customTicketKey.trim() || 'TASK';
        const backendAutoStarted = Boolean(json.data?.autoStarted);
        const backendAutoRun = json.data?.autoRun as Partial<import('@/hooks/useWorkspace').AutoRunState> | null | undefined;
        if (createdId) {
          selectActiveTicket(createdId);
          showTaskCreatedPopup({
            ticketId: createdId,
            ticketKey: createdKey,
            title: form.title.trim(),
            autoStarted: autoStartOnCreate && form.aiEligible,
            syncedToJira: Boolean(json.data?.syncedToJira),
            jiraIssueUrl: json.data?.jiraIssueUrl ?? null,
            jiraSyncNotice: json.data?.jiraSyncNotice ?? null,
          });
          if (autoStartOnCreate && form.aiEligible) {
            startAutoRun(
              createdId,
              backendAutoStarted && backendAutoRun
                ? {
                    ...backendAutoRun,
                    ticketId: createdId,
                    status: 'running',
                  }
                : undefined
            );
          }
          router.push(form.aiEligible ? '/workflow' : `/tasks/${createdId}`);
        } else {
          router.push('/tasks');
        }
      } catch (err) {
        setSubmitError(err instanceof Error ? err.message : 'Network error creating task.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const res = createTask(form);
    if (res.ok && res.createdTicketId) {
      const createdTicket = res.state.tickets.find((t) => t.id === res.createdTicketId);
      showTaskCreatedPopup({
        ticketId: res.createdTicketId,
        ticketKey: createdTicket?.key ?? 'TASK',
        title: form.title.trim(),
        autoStarted: autoStartOnCreate && form.aiEligible,
      });
      if (form.aiEligible) {
        if (autoStartOnCreate) {
          startAutoRun(res.createdTicketId);
        }
        router.push('/workflow');
      } else {
        router.push(`/tasks/${res.createdTicketId}`);
      }
    }
  };

  const isOutOfScope = OUT_OF_SCOPE_CATEGORIES.includes(form.category);

  if (tenantProjects.length === 0) {
    return (
      <div className="mx-auto max-w-xl rounded-2xl border border-dashed border-neutral-300 bg-white p-10 text-center">
        <GitBranch className="mx-auto h-8 w-8 text-neutral-400" />
        <h1 className="mt-3 text-lg font-bold text-neutral-900">Add a GitHub Project First</h1>
        <p className="mt-1.5 text-xs leading-relaxed text-neutral-500">
          Connect your GitHub repository and branch rules first so QA tasks automatically scan your repo and open PRs on your selected working branch.
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-2.5">
          <Link
            href="/projects"
            className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-4 py-2 text-xs font-semibold text-white hover:bg-neutral-800"
          >
            Add GitHub Project <ArrowRight className="h-3.5 w-3.5" />
          </Link>
          <Link
            href="/guide"
            className="rounded-lg border border-neutral-300 bg-white px-4 py-2 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
          >
            Setup Guide
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      {/* Compact Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link
            href="/dashboard"
            className="inline-flex items-center gap-1 text-xs font-semibold text-ink-500 hover:text-ink-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Dashboard
          </Link>
          <h1 className="mt-1 text-xl font-extrabold tracking-tight text-ink-900">
            Quick Create Task
          </h1>
          <p className="text-xs text-ink-500">
            Just describe the issue or feature in plain English — Agent A1 automatically scans your repository and finds the exact files to edit.
          </p>
        </div>

        <div className="inline-flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] font-semibold text-emerald-900">
          <GitBranch className="h-3.5 w-3.5 text-emerald-700" />
          <span>
            NEW <code className="font-mono font-bold">ai/*</code> →{' '}
            <code className="font-mono font-bold">{projectWorkingBranch}</code>
          </span>
          <span className="inline-flex items-center gap-1 rounded bg-rose-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-rose-800">
            <Lock className="h-2.5 w-2.5" /> {projectProtectedBranch}
          </span>
        </div>
      </div>

      {/* Single-Screen QA Form */}
      <form
        onSubmit={handleSubmit}
        className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-card sm:p-6"
      >
        {/* Row 1: Project Selector (auto-selected) */}
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="flex items-center text-xs font-bold text-ink-800">
              Project *
              <InfoTooltip
                title="Target Project & Repository"
                description="Select which connected GitHub project this task belongs to. Branch rules and CLAUDE.md context are loaded automatically."
              />
            </label>
            <select
              data-testid="wizard-project-select"
              value={form.projectId}
              onChange={(e) => handleProjectChange(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium"
            >
              {tenantProjects.map((proj) => (
                <option key={proj.id} value={proj.id}>
                  {proj.key} — {proj.name}
                </option>
              ))}
            </select>
            {projectRepo ? (
              <p className="mt-1 font-mono text-[10px] text-blue-700">
                Repo: {projectRepo} · Target PR: {projectWorkingBranch}
              </p>
            ) : isMultiRepoProject ? (
              <p className="mt-1 text-[10px] font-semibold text-amber-700">
                Select target repository below ({activeProjectRepos.length} repos configured)
              </p>
            ) : null}
          </div>

          {/* Priority quick pills */}
          <div>
            <label className="block text-xs font-bold text-ink-800">Priority</label>
            <div className="mt-1 grid grid-cols-4 gap-1.5">
              {(['Low', 'Medium', 'High', 'Critical'] as PriorityLevel[]).map((prio) => (
                <button
                  key={prio}
                  type="button"
                  onClick={() => setForm((prev) => ({ ...prev, priority: prio }))}
                  className={`rounded-lg border px-2 py-2 text-[11px] font-bold transition ${
                    form.priority === prio
                      ? prio === 'Critical'
                        ? 'border-red-500 bg-red-50 text-red-800'
                        : prio === 'High'
                        ? 'border-amber-500 bg-amber-50 text-amber-900'
                        : 'border-neutral-900 bg-neutral-900 text-white'
                      : 'border-slate-200 bg-white text-ink-600 hover:bg-surface-50'
                  }`}
                >
                  {prio}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Multi-Repository Explicit Target Selector (Prevents Wrong-Repo Changes) */}
        {isMultiRepoProject && (
          <div
            data-testid="wizard-multi-repo-selector"
            className={`rounded-xl border p-3.5 ${
              submitAttempted && validation.errors.repositoryId
                ? 'border-rose-300 bg-rose-50/60'
                : 'border-blue-200/80 bg-blue-50/40'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-xs font-extrabold text-ink-900">
                <GitBranch className="h-3.5 w-3.5 text-blue-600" />
                Target Repository * (Multi-Repo Safety Lock)
                <InfoTooltip
                  title="Explicit Target Repository"
                  description="This project has multiple repositories (e.g., Web, Mobile, Backend). Explicitly selecting the target repo locks A1–A5 to that repository and its working branch so wrong-repo commits can never occur."
                />
              </label>
              <span className="font-mono text-[10px] font-semibold text-blue-800">
                1 Ticket = 1 Repo = 1 PR
              </span>
            </div>

            <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
              {activeProjectRepos.map((repo) => {
                const isSelected = form.repositoryId === repo.id;
                const roleLabel = (repo.role && repo.role !== 'other' ? repo.role : 'repo').toUpperCase();
                return (
                  <button
                    key={repo.id}
                    type="button"
                    data-testid={`wizard-repo-option-${repo.id}`}
                    onClick={() => handleRepoSelect(repo.id)}
                    className={`flex flex-col rounded-lg border p-2.5 text-left transition ${
                      isSelected
                        ? 'border-blue-600 bg-white ring-2 ring-blue-500/20 shadow-sm'
                        : 'border-slate-200 bg-white/80 hover:border-blue-300 hover:bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-extrabold uppercase ${
                            repo.role === 'web'
                              ? 'bg-sky-100 text-sky-800'
                              : repo.role === 'mobile'
                              ? 'bg-purple-100 text-purple-800'
                              : repo.role === 'backend'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {roleLabel}
                        </span>
                        <span className="truncate text-xs font-bold text-ink-900">
                          {repo.label || repo.name}
                        </span>
                      </div>
                      {isSelected && <CheckCircle2 className="h-4 w-4 shrink-0 text-blue-600" />}
                    </div>
                    <div className="mt-1 truncate font-mono text-[10px] text-blue-700">
                      {repo.fullName}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-ink-500">
                      <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono font-semibold text-emerald-800">
                        PR → {repo.defaultBranch}
                      </span>
                      {(repo.techStack || []).slice(0, 3).map((t) => (
                        <span key={t} className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-ink-600">
                          {t}
                        </span>
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>

            {submitAttempted && validation.errors.repositoryId && (
              <p className="mt-2 flex items-center gap-1 text-[11px] font-semibold text-rose-700">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                {validation.errors.repositoryId}
              </p>
            )}
          </div>
        )}

        {/* Row 2: Title */}
        <div>
          <label className="flex items-center justify-between text-xs font-bold text-ink-800">
            <span>Task Title *</span>
            <span className="font-mono text-[10px] font-normal text-ink-400">
              {form.title.length}/140
            </span>
          </label>
          <input
            type="text"
            data-testid="wizard-title-input"
            value={form.title}
            onChange={(e) => setForm((prev) => ({ ...prev, title: e.target.value }))}
            placeholder="e.g., Fix checkout coupon discount not applying on cart total"
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-medium placeholder:text-slate-400 focus:border-neutral-900 focus:outline-none"
          />
          {submitAttempted && validation.errors.title && (
            <p className="mt-1 text-[11px] font-medium text-red-600">{validation.errors.title}</p>
          )}
          {submitAttempted && validation.errors.duplicate && (
            <p className="mt-1 text-[11px] font-medium text-red-600">{validation.errors.duplicate}</p>
          )}
        </div>

        {/* Row 3: Plain-English Description */}
        <div>
          <label className="flex items-center justify-between text-xs font-bold text-ink-800">
            <span>Description (What&apos;s broken or needed?) *</span>
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700">
              <Sparkles className="h-3 w-3" /> No file paths required
            </span>
          </label>
          <textarea
            rows={4}
            data-testid="wizard-description-input"
            value={form.description}
            onChange={(e) => setForm((prev) => ({ ...prev, description: e.target.value }))}
            placeholder="Explain what happens now and what should happen instead. Agent A1 will automatically scan your repo and locate the exact files to fix."
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2.5 text-xs leading-relaxed placeholder:text-slate-400 focus:border-neutral-900 focus:outline-none"
          />
          {submitAttempted && validation.errors.description && (
            <p className="mt-1 text-[11px] font-medium text-red-600">
              {validation.errors.description}
            </p>
          )}
        </div>

        {/* Row 4: Quick Type & Risk Pills */}
        <div className="grid gap-4 sm:grid-cols-12">
          <div className="sm:col-span-8">
            <label className="block text-xs font-bold text-ink-800">Task Type</label>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {QA_QUICK_CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => handleCategorySelect(cat)}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                    form.category === cat
                      ? 'border-neutral-900 bg-neutral-900 text-white'
                      : 'border-slate-200 bg-surface-50 text-ink-700 hover:border-slate-300'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          <div className="sm:col-span-4">
            <label className="flex items-center text-xs font-bold text-ink-800">
              Risk &amp; Approval
              <InfoTooltip
                title="Risk Level"
                description="Low & Medium run end-to-end automatically. High risk pauses for human approval before coding and before merge."
              />
            </label>
            <div className="mt-1.5 grid grid-cols-3 gap-1.5">
              {(['low', 'medium', 'high'] as RiskLevel[]).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setForm((prev) => ({ ...prev, riskReview: r }))}
                  className={`rounded-lg border px-2 py-1.5 text-[11px] font-bold capitalize transition ${
                    form.riskReview === r
                      ? r === 'high'
                        ? 'border-rose-500 bg-rose-50 text-rose-800'
                        : r === 'medium'
                        ? 'border-amber-500 bg-amber-50 text-amber-900'
                        : 'border-emerald-600 bg-emerald-50 text-emerald-800'
                      : 'border-slate-200 bg-white text-ink-600 hover:bg-surface-50'
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>
        </div>

        {isOutOfScope && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
            <div>
              <strong>{form.category}</strong> is outside autonomous AI scope and will be saved as a
              human-handled backlog ticket.
            </div>
          </div>
        )}

        {/* Collapsible Optional Details (keeps QA screen ultra-fast!) */}
        <div className="rounded-xl border border-slate-200 bg-surface-50/70">
          <button
            type="button"
            onClick={() => setOptionalOpen((v) => !v)}
            className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs font-bold text-ink-700 hover:text-ink-900"
          >
            <span className="inline-flex items-center gap-1.5">
              {optionalOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
              Optional Details (Acceptance Criteria, Expected Behaviour, Links, Human-Only Types)
            </span>
            <span className="text-[10px] font-medium text-ink-400">Skip for quick QA</span>
          </button>

          {optionalOpen && (
            <div className="space-y-4 border-t border-slate-200 bg-white p-4 text-xs">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block font-bold text-ink-800">Expected Behaviour</label>
                  <input
                    type="text"
                    value={form.expectedBehaviour}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, expectedBehaviour: e.target.value }))
                    }
                    placeholder="e.g., Discount is deducted immediately on total"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5"
                  />
                </div>
                {isProd ? (
                  <div>
                    <label className="block font-bold text-ink-800">
                      Custom Ticket Key (optional)
                    </label>
                    <input
                      type="text"
                      value={customTicketKey}
                      onChange={(e) => setCustomTicketKey(e.target.value)}
                      placeholder={`Auto-generated (${selectedProject?.key || 'TASK'}-xxxx)`}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono uppercase"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block font-bold text-ink-800">Demo Scenario</label>
                    <select
                      value={form.scenarioId}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          scenarioId: e.target.value as DemoScenarioId,
                        }))
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                    >
                      {DEMO_SCENARIOS.map((sc) => (
                        <option key={sc.id} value={sc.id}>
                          {sc.title}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {/* Acceptance Criteria */}
              <div>
                <div className="flex items-center justify-between">
                  <label className="font-bold text-ink-800">Acceptance Criteria (optional)</label>
                  <button
                    type="button"
                    onClick={() =>
                      setForm((prev) => ({
                        ...prev,
                        acceptanceCriteria: [...prev.acceptanceCriteria, ''],
                      }))
                    }
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-700 hover:underline"
                  >
                    <Plus className="h-3 w-3" /> Add Criterion
                  </button>
                </div>
                <div className="mt-1.5 space-y-1.5">
                  {form.acceptanceCriteria.map((ac, idx) => (
                    <div key={idx} className="flex gap-1.5">
                      <input
                        type="text"
                        value={ac}
                        onChange={(e) => {
                          const next = [...form.acceptanceCriteria];
                          next[idx] = e.target.value;
                          setForm((prev) => ({ ...prev, acceptanceCriteria: next }));
                        }}
                        placeholder={`Criterion #${idx + 1} (e.g., Applying SAVE10 reduces total by 10%)`}
                        className="w-full rounded-lg border border-slate-300 px-3 py-1.5"
                      />
                      {form.acceptanceCriteria.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setForm((prev) => ({
                              ...prev,
                              acceptanceCriteria: prev.acceptanceCriteria.filter((_, i) => i !== idx),
                            }))
                          }
                          className="rounded-lg border border-slate-200 px-2 text-ink-500 hover:bg-red-50 hover:text-red-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                {submitAttempted && validation.errors.acceptanceCriteria && (
                  <p className="mt-1 text-[11px] text-red-600">
                    {validation.errors.acceptanceCriteria}
                  </p>
                )}
              </div>

              {/* Module hints & reference links */}
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block font-bold text-ink-800">Module / Area Hints</label>
                  <div className="mt-1 flex gap-1.5">
                    <input
                      type="text"
                      value={newModule}
                      onChange={(e) => setNewModule(e.target.value)}
                      placeholder="e.g., checkout, auth"
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const clean = newModule.trim();
                        if (!clean || form.relevantModules.includes(clean)) return;
                        setForm((prev) => ({
                          ...prev,
                          relevantModules: [...prev.relevantModules, clean],
                        }));
                        setNewModule('');
                      }}
                      className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-bold hover:bg-surface-100"
                    >
                      Add
                    </button>
                  </div>
                  {form.relevantModules.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {form.relevantModules.map((m) => (
                        <span
                          key={m}
                          className="inline-flex items-center gap-1 rounded-full bg-surface-100 px-2 py-0.5 font-mono text-[10px]"
                        >
                          {m}
                          <button
                            type="button"
                            onClick={() =>
                              setForm((prev) => ({
                                ...prev,
                                relevantModules: prev.relevantModules.filter((x) => x !== m),
                              }))
                            }
                            className="text-ink-400 hover:text-red-600"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <label className="block font-bold text-ink-800">Reference URLs</label>
                  <div className="mt-1 flex gap-1.5">
                    <input
                      type="url"
                      value={newLink}
                      onChange={(e) => setNewLink(e.target.value)}
                      placeholder="https://..."
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const clean = newLink.trim();
                        if (!clean) return;
                        setForm((prev) => ({
                          ...prev,
                          referenceLinks: [...prev.referenceLinks, clean],
                        }));
                        setNewLink('');
                      }}
                      className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-bold hover:bg-surface-100"
                    >
                      Add
                    </button>
                  </div>
                  {form.referenceLinks.length > 0 && (
                    <div className="mt-1 space-y-1">
                      {form.referenceLinks.map((lnk, idx) => (
                        <div key={idx} className="flex items-center justify-between text-[10px] text-blue-700">
                          <span className="truncate">{lnk}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setForm((prev) => ({
                                ...prev,
                                referenceLinks: prev.referenceLinks.filter((_, i) => i !== idx),
                              }))
                            }
                            className="ml-2 text-red-600"
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Human-Only / Out-of-Scope categories + AI toggle */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
                <div className="flex items-center gap-2">
                  <label className="font-bold text-ink-700">All Categories:</label>
                  <select
                    value={form.category}
                    onChange={(e) => handleCategorySelect(e.target.value as TicketCategory)}
                    className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px]"
                  >
                    <optgroup label="AI-Eligible">
                      {AUTONOMOUS_ELIGIBLE_CATEGORIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Human-Only (Out of Scope)">
                      {OUT_OF_SCOPE_CATEGORIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </div>

                <label className="inline-flex items-center gap-2 font-semibold text-ink-800">
                  <input
                    type="checkbox"
                    checked={form.aiEligible}
                    disabled={isOutOfScope}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, aiEligible: e.target.checked }))
                    }
                  />
                  AI-Eligible Autonomous Delivery
                </label>
              </div>
            </div>
          )}
        </div>

        {/* Automation + Jira Sync Toggles */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200/80 bg-emerald-50/50 px-4 py-3 text-xs">
          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex cursor-pointer items-center gap-2 font-semibold text-emerald-950">
              <input
                type="checkbox"
                data-testid="wizard-autostart-checkbox"
                checked={autoStartOnCreate && form.aiEligible}
                disabled={!form.aiEligible}
                onChange={(e) => setAutoStartOnCreate(e.target.checked)}
                className="h-4 w-4 rounded accent-emerald-600"
              />
              <span>Auto-run AI Pipeline (A1 → A5)</span>
            </label>

            {isProd && selectedProject?.ticketSystem === 'Jira' && (
              <label className="inline-flex cursor-pointer items-center gap-2 font-semibold text-blue-950">
                <input
                  type="checkbox"
                  checked={syncToJira}
                  onChange={(e) => setSyncToJira(e.target.checked)}
                  className="h-4 w-4 rounded accent-blue-600"
                />
                <span>Sync to Jira Cloud</span>
              </label>
            )}
          </div>

          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-800">
            <CheckCircle2 className="h-3.5 w-3.5" /> Full cost, diff &amp; audit tracking active
          </span>
        </div>

        {/* Validation / Submit Error */}
        {(submitError || (submitAttempted && !validation.valid)) && (
          <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
            <div>
              {submitError ||
                Object.values(validation.errors)[0] ||
                'Please check the highlighted fields above.'}
            </div>
          </div>
        )}

        {/* Submit Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
          <Link
            href="/dashboard"
            className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-ink-700 hover:bg-surface-50"
          >
            Cancel
          </Link>

          <button
            type="submit"
            data-testid="wizard-submit-btn"
            disabled={submitting}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-5 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-emerald-700 disabled:opacity-50"
          >
            <Sparkles className="h-4 w-4" />
            {submitting
              ? 'Creating & Starting AI...'
              : form.aiEligible && autoStartOnCreate
              ? 'Create & Start AI Pipeline'
              : 'Create Task'}
          </button>
        </div>
      </form>
    </div>
  );
}
