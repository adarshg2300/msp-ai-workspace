'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  GitBranch,
  Lock,
  Plus,
  ShieldAlert,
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

const STEPS = [
  { id: 1, label: 'Task Details' },
  { id: 2, label: 'Requirements' },
  { id: 3, label: 'Execution Config' },
  { id: 4, label: 'Review & Submit' },
];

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

  const [step, setStep] = useState(1);
  const [form, setForm] = useState<CreateTaskInput>({
    title: '',
    description: '',
    category: 'Small feature',
    projectId: defaultProject?.id ?? '',
    repositoryId: defaultProject?.repositories[0]?.id ?? '',
    priority: 'High',
    reporter: state.currentUserName,
    expectedBehaviour: '',
    acceptanceCriteria: [''],
    relevantModules: ['core'],
    technicalNotes: '',
    referenceLinks: [],
    attachments: [],
    aiEligible: true,
    riskReview: 'medium',
    targetBranch:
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
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [newModule, setNewModule] = useState('');
  const [newLink, setNewLink] = useState('');
  const [newAttachmentName, setNewAttachmentName] = useState('');
  const [submitAttempted, setSubmitAttempted] = useState(false);

  // Sync default project/repo/workingBranch once live projects hydrate from PostgreSQL
  useEffect(() => {
    if (tenantProjects.length > 0 && !tenantProjects.some((p) => p.id === form.projectId)) {
      const first = tenantProjects[0];
      const working =
        first.integrationConfig?.workingBranch ||
        first.repositories[0]?.defaultBranch ||
        'develop';
      setForm((prev) => ({
        ...prev,
        projectId: first.id,
        repositoryId: first.repositories[0]?.id ?? '',
        targetBranch: working,
      }));
    }
  }, [tenantProjects, form.projectId]);

  const selectedProject = useMemo(
    () => tenantProjects.find((p) => p.id === form.projectId),
    [tenantProjects, form.projectId]
  );

  const validation = useMemo(
    () => validateCreateTaskInput(form, tenantProjects, tenantTickets),
    [form, tenantProjects, tenantTickets]
  );

  const handleProjectChange = (projectId: string) => {
    const proj = tenantProjects.find((p) => p.id === projectId);
    const working =
      proj?.integrationConfig?.workingBranch ||
      proj?.repositories[0]?.defaultBranch ||
      'develop';
    setForm((prev) => ({
      ...prev,
      projectId,
      repositoryId: proj?.repositories[0]?.id ?? '',
      targetBranch: working,
    }));
  };

  const handleSubmit = async () => {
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
            repositoryName:
              repoObj?.fullName ||
              selectedProject?.integrationConfig?.githubRepo ||
              '',
            targetBranch:
              form.targetBranch.trim() ||
              selectedProject?.integrationConfig?.workingBranch ||
              'develop',
            expectedBehaviour: form.expectedBehaviour.trim(),
            rawAcceptanceCriteria: form.acceptanceCriteria.filter((c) => c.trim()),
            relevantModules: form.relevantModules,
            syncToJira: syncToJira && selectedProject?.ticketSystem === 'Jira',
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
            startAutoRun(createdId);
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
        <h1 className="mt-3 text-lg font-bold text-neutral-900">Add a Project First</h1>
        <p className="mt-1.5 text-xs leading-relaxed text-neutral-500">
          Add your repository and project key first so tasks link directly to your repo, Jira project, and <code className="font-mono">CLAUDE.md</code> context.
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-2.5">
          <Link
            href="/guide"
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
          >
            Setup Guide &amp; Add Project <ArrowRight className="h-3.5 w-3.5" />
          </Link>
          <Link
            href="/projects"
            className="rounded-lg border border-neutral-300 bg-white px-4 py-2 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
          >
            Open Projects
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <Link href="/tasks" className="inline-flex items-center gap-1 text-xs font-semibold text-ink-500 hover:text-ink-900">
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Tasks
          </Link>
          <h1 className="mt-1 text-xl font-extrabold tracking-tight text-ink-900">
            Create New Development Task
          </h1>
          <p className="text-xs text-ink-500">
            Submit a software engineering ticket to trigger the deterministic five-agent delivery pipeline.
          </p>
        </div>
      </div>

      {/* Stepper */}
      <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-card sm:grid-cols-4">
        {STEPS.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => setStep(s.id)}
            className={`flex items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-bold transition ${
              step === s.id
                ? 'bg-amber-50 text-ink-900 ring-1 ring-amber-300'
                : step > s.id
                ? 'bg-emerald-50/70 text-emerald-800'
                : 'text-ink-500 hover:bg-surface-50'
            }`}
          >
            <span
              className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] ${
                step === s.id
                  ? 'bg-amber-400 text-ink-900'
                  : step > s.id
                  ? 'bg-emerald-600 text-white'
                  : 'bg-slate-200 text-ink-600'
              }`}
            >
              {s.id}
            </span>
            <span>{s.label}</span>
          </button>
        ))}
      </div>

      {/* Validation Banner if needed */}
      {submitAttempted && !validation.valid && (
        <div
          data-testid="wizard-validation-errors"
          className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-800"
        >
          <div className="flex items-center gap-2 font-bold text-red-900">
            <ShieldAlert className="h-4 w-4" />
            Please fix the following validation issues before submitting:
          </div>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {Object.values(validation.errors).map((err, i) => (
              <li key={i}>{err}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Wizard Card */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-card sm:p-6">
        {step === 1 && (
          <div className="space-y-4">
            <h2 className="text-base font-bold text-ink-900">Step 1: Task Details</h2>
            <div>
              <label htmlFor="task-title" className="block text-xs font-bold text-ink-800">
                Task Title <span className="text-red-500">*</span>
              </label>
              <input
                id="task-title"
                data-testid="wizard-title-input"
                type="text"
                value={form.title}
                onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
                placeholder="e.g., Add coupon expiry countdown badge to Android checkout"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-ink-900"
              />
              {validation.errors.title && submitAttempted && (
                <p className="mt-1 text-[11px] font-medium text-red-600">{validation.errors.title}</p>
              )}
              {validation.errors.duplicate && (
                <p className="mt-1 text-[11px] font-medium text-red-600">{validation.errors.duplicate}</p>
              )}
            </div>

            <div>
              <label htmlFor="task-description" className="block text-xs font-bold text-ink-800">
                Detailed Description <span className="text-red-500">*</span>
              </label>
              <textarea
                id="task-description"
                data-testid="wizard-description-input"
                rows={4}
                value={form.description}
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                placeholder="Describe the engineering goal, affected flows, edge cases, and business context..."
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-ink-900"
              />
              <div className="mt-1 flex items-center justify-between text-[11px] text-ink-500">
                <span>{validation.errors.description && submitAttempted ? validation.errors.description : 'Natural language prompt for A1 Requirement Agent'}</span>
                <span className="font-mono">{form.description.length}/4000</span>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="task-category" className="flex items-center text-xs font-bold text-ink-800">
                  Task Type
                  <InfoTooltip
                    title="Task Type & Autonomous Scope"
                    description="Small features, bug fixes, tests, and refactors are AI-eligible and run through A1–A5. Database migrations, infra changes, production deploys, and incidents are blocked from AI execution and require human engineers."
                  />
                </label>
                <select
                  id="task-category"
                  data-testid="wizard-category-select"
                  value={form.category}
                  onChange={(e) => setForm((f) => ({ ...f, category: e.target.value as TicketCategory }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-ink-900"
                >
                  <optgroup label="First-Release AI-Eligible Categories">
                    {AUTONOMOUS_ELIGIBLE_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Outside First-Release Autonomous Scope (Human Only)">
                    {OUT_OF_SCOPE_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c} (Human Only)
                      </option>
                    ))}
                  </optgroup>
                </select>
                {isOutOfScope && (
                  <p className="mt-1 text-[11px] font-semibold text-red-600">
                    Outside autonomous scope: database migrations, infrastructure, production deploys, and incident response require human execution.
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="task-priority" className="block text-xs font-bold text-ink-800">
                  Priority
                </label>
                <select
                  id="task-priority"
                  value={form.priority}
                  onChange={(e) => setForm((f) => ({ ...f, priority: e.target.value as PriorityLevel }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-ink-900"
                >
                  {(['Critical', 'High', 'Medium', 'Low'] as PriorityLevel[]).map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="task-project" className="block text-xs font-bold text-ink-800">
                  Project
                </label>
                <select
                  id="task-project"
                  value={form.projectId}
                  onChange={(e) => handleProjectChange(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-ink-900"
                >
                  {tenantProjects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.key})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="task-repo" className="flex items-center text-xs font-bold text-ink-800">
                  Repository
                  <InfoTooltip
                    title="Target Repository"
                    description="The exact GitHub repository where A2 will create an isolated ai/* branch, push changes, and open a Draft PR targeting the develop branch."
                  />
                </label>
                <select
                  id="task-repo"
                  value={form.repositoryId}
                  onChange={(e) => setForm((f) => ({ ...f, repositoryId: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-ink-900"
                >
                  {(selectedProject?.repositories ?? []).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.fullName} — {r.connectionState}
                    </option>
                  ))}
                </select>
                {validation.errors.repositoryId && (
                  <p className="mt-1 text-[11px] font-semibold text-red-600">{validation.errors.repositoryId}</p>
                )}
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="task-reporter" className="block text-xs font-bold text-ink-800">
                  Reporter
                </label>
                <input
                  id="task-reporter"
                  type="text"
                  value={form.reporter}
                  onChange={(e) => setForm((f) => ({ ...f, reporter: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-ink-900"
                />
              </div>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <h2 className="text-base font-bold text-ink-900">Step 2: Requirements &amp; Acceptance Criteria</h2>

            <div>
              <label htmlFor="task-expected" className="flex items-center text-xs font-bold text-ink-800">
                Expected Behaviour
                <InfoTooltip
                  title="Expected Behaviour"
                  description="Clear summary of what the user or API consumer should see after this task is complete. A1 uses this to write the RequirementSpec and A3 uses it to verify outcomes."
                  example="Checkout displays a live red countdown timer when coupon expiry is under 24 hours."
                />
              </label>
              <textarea
                id="task-expected"
                rows={2}
                value={form.expectedBehaviour}
                onChange={(e) => setForm((f) => ({ ...f, expectedBehaviour: e.target.value }))}
                placeholder="Describe the observable end-user or API behavior once implemented..."
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-ink-900"
              />
            </div>

            <div>
              <div className="flex items-center justify-between">
                <label className="flex items-center text-xs font-bold text-ink-800">
                  Acceptance Criteria (Leave blank if A1 should ask clarifying questions)
                  <InfoTooltip
                    title="Acceptance Criteria (Given / When / Then)"
                    description="Concrete pass/fail rules that A3 (Testing) verifies automatically. If you leave this blank or vague, A1 pauses in NEEDS_INFO and asks you targeted clarifying questions first."
                    example="Given an active coupon expiring in 2h, when checkout opens, then show '01:59:59 left'."
                  />
                </label>
                <button
                  type="button"
                  onClick={() =>
                    setForm((f) => ({ ...f, acceptanceCriteria: [...f.acceptanceCriteria, ''] }))
                  }
                  className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:underline"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Criterion
                </button>
              </div>
              <div className="mt-2 space-y-2">
                {form.acceptanceCriteria.map((ac, idx) => (
                  <div key={idx} className="flex gap-2">
                    <input
                      type="text"
                      value={ac}
                      onChange={(e) => {
                        const copy = [...form.acceptanceCriteria];
                        copy[idx] = e.target.value;
                        setForm((f) => ({ ...f, acceptanceCriteria: copy }));
                      }}
                      placeholder={`AC${idx + 1}: Given ..., when ..., then ...`}
                      className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs"
                    />
                    {form.acceptanceCriteria.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setForm((f) => ({
                            ...f,
                            acceptanceCriteria: f.acceptanceCriteria.filter((_, i) => i !== idx),
                          }))
                        }
                        aria-label="Remove criterion"
                        className="rounded-lg border border-slate-200 p-2 text-ink-500 hover:bg-red-50 hover:text-red-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="flex items-center text-xs font-bold text-ink-800">
                  Relevant Modules (for Module Locks)
                  <InfoTooltip
                    title="Module Locks (Anti-Conflict Guard)"
                    description="Areas of the codebase this ticket touches. The orchestrator locks these module tags while A2 is editing so two parallel AI tasks never edit the same module and create merge conflicts."
                    example="auth-ui, checkout, billing-api"
                  />
                </label>
                <div className="mt-1 flex gap-2">
                  <input
                    type="text"
                    value={newModule}
                    onChange={(e) => setNewModule(e.target.value)}
                    placeholder="e.g., auth-ui, payments"
                    className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (newModule.trim()) {
                        setForm((f) => ({
                          ...f,
                          relevantModules: Array.from(new Set([...f.relevantModules, newModule.trim()])),
                        }));
                        setNewModule('');
                      }
                    }}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold hover:bg-surface-50"
                  >
                    Add
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {form.relevantModules.map((m) => (
                    <span
                      key={m}
                      className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-ink-700"
                    >
                      {m}
                      <button
                        type="button"
                        onClick={() =>
                          setForm((f) => ({
                            ...f,
                            relevantModules: f.relevantModules.filter((x) => x !== m),
                          }))
                        }
                        className="text-ink-400 hover:text-red-600"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-ink-800">Reference Links &amp; Attachments</label>
                <div className="mt-1 flex gap-2">
                  <input
                    type="text"
                    value={newLink}
                    onChange={(e) => setNewLink(e.target.value)}
                    placeholder="https://docs.your-company.com/spec-12"
                    className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (newLink.trim()) {
                        setForm((f) => ({ ...f, referenceLinks: [...f.referenceLinks, newLink.trim()] }));
                        setNewLink('');
                      }
                    }}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold hover:bg-surface-50"
                  >
                    Link
                  </button>
                </div>
                <div className="mt-2 flex gap-2">
                  <input
                    type="text"
                    value={newAttachmentName}
                    onChange={(e) => setNewAttachmentName(e.target.value)}
                    placeholder="spec-wireframe.png (.md/.pdf/.png/.json)"
                    className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (newAttachmentName.trim()) {
                        setForm((f) => ({
                          ...f,
                          attachments: [
                            ...f.attachments,
                            { name: newAttachmentName.trim(), type: 'application/octet-stream', sizeKb: 120 },
                          ],
                        }));
                        setNewAttachmentName('');
                      }
                    }}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold hover:bg-surface-50"
                  >
                    Attach
                  </button>
                </div>
                {validation.errors.referenceLinks && (
                  <p className="mt-1 text-[11px] font-semibold text-red-600">{validation.errors.referenceLinks}</p>
                )}
                {validation.errors.attachments && (
                  <p className="mt-1 text-[11px] font-semibold text-red-600">{validation.errors.attachments}</p>
                )}
              </div>
            </div>

            <div>
              <label htmlFor="task-tech-notes" className="flex items-center text-xs font-bold text-ink-800">
                Additional Technical Information
                <InfoTooltip
                  title="Technical Constraints & ADRs"
                  description="Optional implementation hints, API schemas, feature flags, or files A2 should follow or avoid modifying."
                  example="Reuse existing formatCurrency() helper; do not alter legacy v1 endpoints."
                />
              </label>
              <textarea
                id="task-tech-notes"
                rows={2}
                value={form.technicalNotes}
                onChange={(e) => setForm((f) => ({ ...f, technicalNotes: e.target.value }))}
                placeholder="Optional constraints, API contracts, or ADR references..."
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <h2 className="text-base font-bold text-ink-900">Step 3: Execution Configuration &amp; Guardrails</h2>

            <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-surface-50 p-3.5">
              <div>
                <div className="flex items-center text-xs font-bold text-ink-900">
                  Label as ai-eligible
                  <InfoTooltip
                    title="ai-eligible Routing Label"
                    description="When enabled, the task enters the automated A1–A5 delivery pipeline. When disabled, it is saved as a normal human-tracked ticket and agents will not touch it."
                  />
                </div>
                <p className="text-[11px] text-ink-600">
                  Enables the deterministic Temporal orchestrator to route this ticket through A1–A5.
                </p>
              </div>
              <input
                type="checkbox"
                checked={form.aiEligible}
                onChange={(e) => setForm((f) => ({ ...f, aiEligible: e.target.checked }))}
                className="h-4 w-4 accent-amber-500"
              />
            </div>

            {form.aiEligible && (
              <div className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50/70 p-3.5">
                <div>
                  <div className="flex items-center text-xs font-bold text-emerald-950">
                    Auto-start all pipeline steps immediately on create
                  </div>
                  <p className="text-[11px] text-emerald-900/80">
                    Runs A1 → A2 → CI → A3 → A4 → A5 automatically right after submitting. You can Pause, Resume, or track every Pass/Fail check live anytime.
                  </p>
                </div>
                <input
                  type="checkbox"
                  data-testid="wizard-autostart-checkbox"
                  checked={autoStartOnCreate}
                  onChange={(e) => setAutoStartOnCreate(e.target.checked)}
                  className="h-4 w-4 accent-emerald-600"
                />
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="task-risk" className="flex items-center text-xs font-bold text-ink-800">
                  Initial Risk Classification
                  <InfoTooltip
                    title="Risk Classification & Approval Gates"
                    description="Low and Medium risk tasks can merge autonomously to develop once CI, A3 testing, A4 review, and all 9 A5 gates pass. High Risk (auth, billing, security) pauses for explicit human Spec, QA, and Code Review approvals."
                  />
                </label>
                <select
                  id="task-risk"
                  value={form.riskReview}
                  onChange={(e) => setForm((f) => ({ ...f, riskReview: e.target.value as RiskLevel }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                >
                  <option value="low">Low Risk (Autonomous merge to develop)</option>
                  <option value="medium">Medium Risk (Autonomous merge to develop)</option>
                  <option value="high">High Risk (Requires Human Spec + QA + Code Review sign-off)</option>
                </select>
              </div>

              <div>
                <label htmlFor="task-target-branch" className="flex items-center text-xs font-bold text-ink-800">
                  Autonomous Target Branch (Hard-Locked)
                  <InfoTooltip
                    title="4-Layer master Branch Protection"
                    description="All autonomous AI pull requests target develop only. Agents are hard-blocked at prompt, tool, orchestrator, and GitHub branch-protection layers from ever touching master/main."
                  />
                </label>
                <div className="mt-1 flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs font-mono font-bold text-emerald-900">
                  <GitBranch className="h-3.5 w-3.5 text-emerald-700" />
                  <span>develop</span>
                  <span className="ml-auto inline-flex items-center gap-1 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-sans font-bold text-red-700">
                    <Lock className="h-3 w-3" /> master forbidden
                  </span>
                </div>
              </div>

              {isProd ? (
                <div className="space-y-3 rounded-lg border border-slate-200 bg-surface-50 p-3.5 sm:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center text-xs font-bold text-ink-900">
                        Platform Sync ({selectedProject?.ticketSystem || 'Jira'})
                        <InfoTooltip
                          title="2-Way Jira Cloud Sync"
                          description="Saves the ticket to PostgreSQL immediately. If 'Also create in Jira' is checked, MSP also creates a matching live issue in your Jira project and links the Jira key."
                        />
                      </div>
                      <div className="text-[11px] text-ink-500">
                        Manual tasks save directly to PostgreSQL. Enable below to also create a linked issue in Jira Cloud.
                      </div>
                    </div>
                    {selectedProject?.ticketSystem === 'Jira' && (
                      <label className="inline-flex items-center gap-2 rounded-md border border-emerald-200 bg-white px-3 py-1.5 text-xs font-bold text-emerald-800">
                        <input
                          type="checkbox"
                          checked={syncToJira}
                          onChange={(e) => setSyncToJira(e.target.checked)}
                          className="accent-emerald-600"
                        />
                        Also create in Jira ({selectedProject.integrationConfig?.jiraProjectKey || selectedProject.key})
                      </label>
                    )}
                  </div>
                  <div>
                    <label htmlFor="custom-ticket-key" className="flex items-center text-[11px] font-semibold text-ink-700">
                      Custom Ticket Key (optional — auto-assigned from Jira or sequence if empty)
                      <InfoTooltip
                        title="Custom Ticket Key"
                        description="Leave blank to let Jira assign the next issue key automatically (or auto-number in PostgreSQL). Only fill this if you are referencing an existing external ticket ID."
                        example={`${selectedProject?.key || 'PROJ'}-101`}
                      />
                    </label>
                    <input
                      id="custom-ticket-key"
                      type="text"
                      value={customTicketKey}
                      onChange={(e) => setCustomTicketKey(e.target.value)}
                      placeholder={`e.g., ${selectedProject?.key || 'PROJ'}-101`}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs uppercase"
                    />
                  </div>
                </div>
              ) : (
                <div className="sm:col-span-2">
                  <label htmlFor="task-scenario" className="block text-xs font-bold text-ink-800">
                    Simulation Behaviour / Scenario
                  </label>
                  <select
                    id="task-scenario"
                    value={form.scenarioId}
                    onChange={(e) => setForm((f) => ({ ...f, scenarioId: e.target.value as DemoScenarioId }))}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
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

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex items-center gap-2 rounded-lg border border-slate-200 p-3 text-xs font-medium text-ink-800">
                <input
                  type="checkbox"
                  checked={form.runIntegrationTests}
                  onChange={(e) => setForm((f) => ({ ...f, runIntegrationTests: e.target.checked }))}
                  className="accent-amber-500"
                />
                <span>Run Integration &amp; API test suites (Testcontainers)</span>
                <InfoTooltip
                  title="Integration & API Tests"
                  description="Instructs Agent A3 to run backend API and database integration suites inside ephemeral Testcontainers before approving the PR for review."
                />
              </label>
              <label className="flex items-center gap-2 rounded-lg border border-slate-200 p-3 text-xs font-medium text-ink-800">
                <input
                  type="checkbox"
                  checked={form.runE2eTests}
                  onChange={(e) => setForm((f) => ({ ...f, runE2eTests: e.target.checked }))}
                  className="accent-amber-500"
                />
                <span>Run End-to-End Playwright flows in A3 Testing</span>
                <InfoTooltip
                  title="End-to-End Playwright Flows"
                  description="Instructs Agent A3 to execute browser-level Playwright user journeys to catch UI regressions and broken flows before A4 code review."
                />
              </label>
            </div>
          </div>
        )}

        {step === 4 && (
          <div className="space-y-4">
            <h2 className="text-base font-bold text-ink-900">Step 4: Review &amp; Submit</h2>

            {submitError && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700">
                {submitError}
              </div>
            )}

            {isProd ? (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3.5 text-xs text-emerald-950">
                <div className="flex items-center gap-1.5 font-bold">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  Live Production Persistence
                </div>
                <p className="mt-1 text-emerald-900/90">
                  Submitting saves this task permanently into PostgreSQL
                  {syncToJira && selectedProject?.ticketSystem === 'Jira'
                    ? ` and creates a linked issue in Jira Cloud (${selectedProject.integrationConfig?.jiraProjectKey || selectedProject.key})`
                    : ''}
                  . Autonomous target branch is locked to <code className="font-mono font-bold">develop</code>.
                </p>
              </div>
            ) : (
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3.5 text-xs text-amber-950">
                <div className="flex items-center gap-1.5 font-bold">
                  <AlertTriangle className="h-4 w-4 text-amber-600" />
                  Sandbox Execution Notice
                </div>
                <p className="mt-1 text-amber-900/90">
                  Submitting runs the local simulation engine without calling external APIs or modifying remote repositories.
                </p>
              </div>
            )}

            {validation.warnings.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-white p-3.5 text-xs text-amber-900">
                <div className="font-bold">Pre-flight Warnings:</div>
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  {validation.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            <dl className="grid gap-3 rounded-lg border border-slate-200 bg-surface-50 p-4 text-xs sm:grid-cols-2">
              <div>
                <dt className="font-semibold text-ink-500">Title</dt>
                <dd className="mt-0.5 font-bold text-ink-900">{form.title || '—'}</dd>
              </div>
              <div>
                <dt className="font-semibold text-ink-500">Category / Priority</dt>
                <dd className="mt-0.5 font-bold text-ink-900">
                  {form.category} · {form.priority}
                </dd>
              </div>
              <div>
                <dt className="font-semibold text-ink-500">Project &amp; Repository</dt>
                <dd className="mt-0.5 font-mono text-ink-900">
                  {selectedProject?.name} ({selectedProject?.repositories.find((r) => r.id === form.repositoryId)?.fullName || selectedProject?.integrationConfig?.githubRepo})
                </dd>
              </div>
              <div>
                <dt className="font-semibold text-ink-500">Target Branch &amp; Risk</dt>
                <dd className="mt-0.5 font-mono font-bold text-ink-900">
                  develop (locked) · {form.riskReview.toUpperCase()} RISK
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="font-semibold text-ink-500">Acceptance Criteria</dt>
                <dd className="mt-1 space-y-1 text-ink-800">
                  {form.acceptanceCriteria.filter((c) => c.trim()).length > 0 ? (
                    form.acceptanceCriteria
                      .filter((c) => c.trim())
                      .map((c, i) => (
                        <div key={i}>
                          • AC{i + 1}: {c}
                        </div>
                      ))
                  ) : (
                    <span className="italic text-amber-700">None provided (A1 will ask clarifying questions)</span>
                  )}
                </dd>
              </div>
            </dl>
          </div>
        )}

        {/* Footer Controls */}
        <div className="mt-6 flex items-center justify-between border-t border-slate-200 pt-4">
          <button
            type="button"
            disabled={step === 1}
            onClick={() => setStep((s) => Math.max(1, s - 1))}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-ink-700 hover:bg-surface-50 disabled:opacity-40"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Previous
          </button>

          {step < 4 ? (
            <button
              type="button"
              data-testid="wizard-next-btn"
              onClick={() => setStep((s) => Math.min(4, s + 1))}
              className="inline-flex items-center gap-1.5 rounded-lg bg-ink-900 px-4 py-2 text-xs font-bold text-white hover:bg-ink-800"
            >
              Continue <ArrowRight className="h-3.5 w-3.5" />
            </button>
          ) : (
            <button
              type="button"
              disabled={submitting}
              data-testid="wizard-submit-btn"
              onClick={handleSubmit}
              className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-5 py-2 text-xs font-extrabold text-white shadow-sm hover:bg-neutral-800 disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" />
              {submitting
                ? 'Creating Task...'
                : isProd
                ? 'Create Task'
                : 'Create Task & Start Workflow'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
