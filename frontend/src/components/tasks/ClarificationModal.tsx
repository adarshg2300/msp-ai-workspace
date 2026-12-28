'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookMarked,
  CheckCircle2,
  FileText,
  HelpCircle,
  Link2,
  Paperclip,
  Plus,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  useWorkspace,
  type ClarificationAttachmentInput,
} from '@/hooks/useWorkspace';
import { cn } from '@/lib/utils/format';

interface PendingAttachment extends ClarificationAttachmentInput {
  sizeKb: number;
}

const REFERENCE_LABELS: Record<string, string> = {
  pdf: 'PDF Requested',
  doc: 'Doc / Spec Requested',
  url: 'Reference Link Requested',
  schema: 'API / DB Schema Requested',
};

export function ClarificationModal() {
  const {
    state,
    tenantTickets,
    tenantProjects,
    prodActionLoading,
    clarificationModalTicketId,
    openClarificationModal,
    dismissClarificationModal,
    answerClarification,
  } = useWorkspace();

  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [selectedRepoId, setSelectedRepoId] = useState<string>('');
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [links, setLinks] = useState<string[]>([]);
  const [linkInput, setLinkInput] = useState('');
  const [additionalNotes, setAdditionalNotes] = useState('');
  const [saveAsProjectRule, setSaveAsProjectRule] = useState(true);
  const [fileError, setFileError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const waitingNeedsInfoTickets = useMemo(
    () => tenantTickets.filter((t) => t.state === 'NEEDS_INFO'),
    [tenantTickets]
  );

  const activeModalTicket = useMemo(() => {
    if (!clarificationModalTicketId) return null;
    const found =
      tenantTickets.find((t) => t.id === clarificationModalTicketId) ??
      state.tickets.find((t) => t.id === clarificationModalTicketId) ??
      null;
    if (!found || found.state !== 'NEEDS_INFO') return null;
    return found;
  }, [clarificationModalTicketId, tenantTickets, state.tickets]);

  const modalProject = useMemo(
    () =>
      activeModalTicket
        ? tenantProjects.find((p) => p.id === activeModalTicket.projectId) ?? null
        : null,
    [activeModalTicket, tenantProjects]
  );

  const activeProjectRepos = useMemo(
    () => (modalProject?.repositories ?? []).filter((r) => r.isActive !== false),
    [modalProject]
  );
  const isMultiRepoTicket = activeProjectRepos.length > 1;

  const latestSpec = useMemo(() => {
    if (!activeModalTicket) return null;
    return activeModalTicket.requirementSpecs[activeModalTicket.requirementSpecs.length - 1] ?? null;
  }, [activeModalTicket]);

  // Reset form when switching to a different ticket
  useEffect(() => {
    setAnswers({});
    setSelectedRepoId(activeModalTicket?.repositoryId || '');
    setAttachments([]);
    setLinks([]);
    setLinkInput('');
    setAdditionalNotes('');
    setSaveAsProjectRule(true);
    setFileError(null);
  }, [activeModalTicket?.id, activeModalTicket?.repositoryId, latestSpec?.version]);

  // Close on Escape key
  useEffect(() => {
    if (!activeModalTicket) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismissClarificationModal();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeModalTicket, dismissClarificationModal]);

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setFileError(null);

    const nextItems: PendingAttachment[] = [];
    for (const file of Array.from(fileList).slice(0, 5)) {
      if (file.size > 4 * 1024 * 1024) {
        setFileError(`"${file.name}" exceeds 4 MB limit.`);
        continue;
      }
      const lower = file.name.toLowerCase();
      const isTextLike =
        lower.endsWith('.md') ||
        lower.endsWith('.txt') ||
        lower.endsWith('.json') ||
        lower.endsWith('.yaml') ||
        lower.endsWith('.yml') ||
        lower.endsWith('.csv') ||
        file.type.startsWith('text/');

      try {
        if (isTextLike) {
          const textContent = await file.text();
          nextItems.push({
            name: file.name,
            mimeType: file.type || 'text/plain',
            textContent,
            sizeKb: Math.max(1, Math.round(file.size / 1024)),
          });
        } else {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(new Error('Could not read file'));
            reader.readAsDataURL(file);
          });
          nextItems.push({
            name: file.name,
            mimeType: file.type || 'application/pdf',
            contentBase64: dataUrl,
            sizeKb: Math.max(1, Math.round(file.size / 1024)),
          });
        }
      } catch {
        setFileError(`Could not read "${file.name}".`);
      }
    }

    if (nextItems.length > 0) {
      setAttachments((prev) => [...prev, ...nextItems].slice(0, 5));
    }
  };

  const handleAddLink = () => {
    const clean = linkInput.trim();
    if (!clean) return;
    if (!/^https?:\/\//i.test(clean)) {
      setFileError('Reference link must start with https:// or http://');
      return;
    }
    setFileError(null);
    setLinks((prev) => (prev.includes(clean) ? prev : [...prev, clean].slice(0, 5)));
    setLinkInput('');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeModalTicket) return;

    const cleanAnswers: Record<string, string> = {};
    for (const [k, v] of Object.entries(answers)) {
      if (v.trim()) cleanAnswers[k] = v.trim();
    }
    const pendingLinks = linkInput.trim() && /^https?:\/\//i.test(linkInput.trim())
      ? Array.from(new Set([...links, linkInput.trim()]))
      : links;

    const hasRepoConfirmation = isMultiRepoTicket && Boolean(selectedRepoId.trim());
    const hasAnyInput =
      Object.keys(cleanAnswers).length > 0 ||
      attachments.length > 0 ||
      pendingLinks.length > 0 ||
      additionalNotes.trim().length > 0 ||
      hasRepoConfirmation;

    if (!hasAnyInput) {
      setFileError('Provide at least one answer, target repository selection, document/PDF, reference link, or note.');
      return;
    }

    answerClarification(activeModalTicket.id, cleanAnswers, {
      attachments: attachments.map(({ name, mimeType, contentBase64, textContent }) => ({
        name,
        mimeType,
        contentBase64,
        textContent,
      })),
      links: pendingLinks,
      additionalNotes: additionalNotes.trim() || undefined,
      saveAsProjectRule,
      selectedRepositoryId: hasRepoConfirmation ? selectedRepoId.trim() : undefined,
    });
  };

  // Minimized floating alert pill whenever a ticket is paused in NEEDS_INFO and modal is closed
  if (!activeModalTicket) {
    if (waitingNeedsInfoTickets.length === 0) return null;
    const firstWaiting = waitingNeedsInfoTickets[0];
    return (
      <div className="pointer-events-auto fixed bottom-5 right-5 z-40">
        <button
          type="button"
          data-testid="open-clarification-popup-pill"
          onClick={() => openClarificationModal(firstWaiting.id)}
          className="inline-flex items-center gap-2 rounded-full border border-amber-300 bg-amber-500 px-4 py-2.5 text-xs font-bold text-white shadow-xl ring-4 ring-amber-500/20 transition hover:bg-amber-600"
        >
          <HelpCircle className="h-4 w-4 animate-pulse" />
          <span>
            A1 Needs Clarification ({firstWaiting.key})
            {waitingNeedsInfoTickets.length > 1 ? ` +${waitingNeedsInfoTickets.length - 1}` : ''}
          </span>
        </button>
      </div>
    );
  }

  const questions = latestSpec?.open_questions || [];
  const breakdown = latestSpec?.confidence_breakdown;
  const ambiguities = latestSpec?.ambiguities || [];
  const clarityPct = Math.round((latestSpec?.clarity_score ?? 0.6) * 100);

  return (
    <div
      data-testid="human-clarification-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="clarification-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#07162E]/60 p-4 backdrop-blur-sm"
    >
      <div className="relative flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-amber-200 bg-white shadow-2xl">
        {/* Top Amber Guardrail Accent */}
        <div className="h-1.5 w-full bg-gradient-to-r from-amber-500 via-orange-500 to-[#0092FF]" />

        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-neutral-100 bg-amber-50/60 px-6 py-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500 px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wide text-white">
                <ShieldAlert className="h-3 w-3" /> A1 PAUSED · HUMAN CLARIFICATION
              </span>
              <span className="rounded-md border border-neutral-200 bg-white px-2 py-0.5 font-mono text-[11px] font-bold text-neutral-800">
                {activeModalTicket.key}
              </span>
              <span
                className={cn(
                  'rounded-full px-2 py-0.5 font-mono text-[10px] font-bold',
                  clarityPct < 70
                    ? 'bg-rose-100 text-rose-800'
                    : 'bg-amber-100 text-amber-900'
                )}
              >
                Clarity {clarityPct}%
              </span>
              {latestSpec?.change_scope && (
                <span className="rounded-full bg-blue-100 px-2 py-0.5 font-mono text-[10px] font-semibold text-blue-800">
                  {latestSpec.change_scope.replace(/_/g, ' ')}
                </span>
              )}
            </div>
            <h2
              id="clarification-modal-title"
              className="mt-2 text-base font-bold text-neutral-900"
            >
              {activeModalTicket.title}
            </h2>
            <p className="mt-0.5 text-xs text-neutral-600">
              Agent A1 detected doubts and paused before writing any code to prevent wrong changes.
              Answer below or attach a doc/PDF/reference link to resume safely.
            </p>
          </div>
          <button
            type="button"
            onClick={dismissClarificationModal}
            aria-label="Minimize clarification popup"
            className="rounded-lg p-1.5 text-neutral-500 transition hover:bg-white hover:text-neutral-900"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <form onSubmit={handleSubmit} className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {/* Confidence Breakdown + Ambiguities */}
          {(breakdown || ambiguities.length > 0) && (
            <div className="rounded-xl border border-amber-200/80 bg-amber-50/40 p-3.5">
              {breakdown && (
                <div className="grid grid-cols-3 gap-3">
                  {[
                    { label: 'Requirement Clarity', val: breakdown.requirement },
                    { label: 'Backend / API Impact', val: breakdown.backend_impact },
                    { label: 'Target File Certainty', val: breakdown.file_certainty },
                  ].map((item) => {
                    const pct = Math.round(item.val * 100);
                    return (
                      <div key={item.label}>
                        <div className="flex items-center justify-between text-[11px] font-medium text-neutral-700">
                          <span>{item.label}</span>
                          <span className="font-mono font-bold">{pct}%</span>
                        </div>
                        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-neutral-200">
                          <div
                            className={cn(
                              'h-full rounded-full',
                              pct >= 80
                                ? 'bg-emerald-500'
                                : pct >= 65
                                ? 'bg-amber-500'
                                : 'bg-rose-500'
                            )}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {ambiguities.length > 0 && (
                <div className={cn(breakdown && 'mt-3 border-t border-amber-200/60 pt-2.5')}>
                  <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-amber-900">
                    <AlertTriangle className="h-3.5 w-3.5" /> Detected Doubts
                  </div>
                  <ul className="mt-1.5 space-y-1 text-xs text-amber-950">
                    {ambiguities.map((amb, i) => (
                      <li key={i} className="flex items-start gap-1.5">
                        <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                        <span>{amb}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* Multi-Repo Target Repository Confirmation (when project has >1 active repository) */}
          {isMultiRepoTicket && (
            <div
              data-testid="clarification-repo-picker"
              className="rounded-xl border border-blue-200 bg-blue-50/50 p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-blue-950">
                  Confirm Target Repository (Multi-Repo Safety Lock)
                </span>
                <span className="font-mono text-[10px] font-semibold text-blue-800">
                  {selectedRepoId ? 'Repo Selected' : 'Selection Required'}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-blue-900/80">
                Lock this ticket to the exact repository so Agent A2 only edits files inside that repo.
              </p>
              <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                {activeProjectRepos.map((repo) => {
                  const chosen = selectedRepoId === repo.id;
                  const roleTag = (repo.role && repo.role !== 'other' ? repo.role : 'repo').toUpperCase();
                  return (
                    <button
                      key={repo.id}
                      type="button"
                      data-testid={`clarification-repo-option-${repo.id}`}
                      onClick={() => setSelectedRepoId(repo.id)}
                      className={cn(
                        'flex flex-col rounded-lg border p-2.5 text-left transition',
                        chosen
                          ? 'border-blue-600 bg-white ring-2 ring-blue-500/20 shadow-sm'
                          : 'border-slate-200 bg-white/80 hover:border-blue-300'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="rounded bg-blue-100 px-1.5 py-0.5 font-mono text-[9px] font-extrabold uppercase text-blue-800">
                            {roleTag}
                          </span>
                          <span className="truncate text-xs font-bold text-neutral-900">
                            {repo.label || repo.name}
                          </span>
                        </div>
                        {chosen && <CheckCircle2 className="h-4 w-4 shrink-0 text-blue-600" />}
                      </div>
                      <div className="mt-1 truncate font-mono text-[10px] text-blue-700">
                        {repo.fullName}
                      </div>
                      <div className="mt-1 font-mono text-[10px] text-emerald-700">
                        PR → {repo.defaultBranch}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Targeted Questions */}
          {questions.length > 0 && (
            <div className="space-y-3.5">
              <div className="text-xs font-bold uppercase tracking-wide text-neutral-700">
                Clarification Questions ({questions.length})
              </div>
              {questions.map((q) => (
                <div
                  key={q.id}
                  className="rounded-xl border border-neutral-200 bg-neutral-50/60 p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-neutral-900">
                      {q.number}. {q.question}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span className="rounded bg-neutral-200/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-neutral-700">
                        {q.category.replace(/_/g, ' ')}
                      </span>
                      {q.needs_reference && q.needs_reference !== 'none' && (
                        <span className="inline-flex items-center gap-1 rounded bg-blue-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-blue-800">
                          <Paperclip className="h-2.5 w-2.5" />
                          {REFERENCE_LABELS[q.needs_reference] || q.needs_reference}
                        </span>
                      )}
                    </div>
                  </div>
                  {q.reason && (
                    <p className="mt-1 text-[11px] text-neutral-500">Why A1 asked: {q.reason}</p>
                  )}

                  {/* Quick-select suggested options */}
                  {q.suggested_options && q.suggested_options.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {q.suggested_options.map((opt) => {
                        const selected = answers[q.id] === opt;
                        return (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: opt }))}
                            className={cn(
                              'rounded-full border px-2.5 py-1 text-[11px] font-medium transition',
                              selected
                                ? 'border-[#0092FF] bg-[#EFF8FF] text-[#07162E] ring-1 ring-[#0092FF]/30'
                                : 'border-neutral-200 bg-white text-neutral-700 hover:border-neutral-300 hover:bg-neutral-50'
                            )}
                          >
                            {selected && <CheckCircle2 className="mr-1 inline h-3 w-3 text-[#0092FF]" />}
                            {opt}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <textarea
                    rows={2}
                    data-testid={`clarification-modal-input-${q.id}`}
                    value={answers[q.id] ?? ''}
                    onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
                    placeholder="Type your exact answer or click a suggested option above..."
                    className="mt-2 w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-[#0092FF] focus:outline-none focus:ring-2 focus:ring-[#0092FF]/20"
                  />
                </div>
              ))}
            </div>
          )}

          {/* Attach PDF / Document / OpenAPI Spec */}
          <div className="rounded-xl border border-dashed border-neutral-300 bg-neutral-50/40 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-1.5 text-xs font-bold text-neutral-800">
                  <FileText className="h-3.5 w-3.5 text-[#0092FF]" />
                  Attach Reference Doc / PDF / API Spec (Optional)
                </div>
                <p className="mt-0.5 text-[11px] text-neutral-500">
                  Supports PDF, Markdown, TXT, OpenAPI JSON/YAML. Only the relevant snippet (~400 tokens) is sent to A1 to keep token cost low.
                </p>
              </div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 shadow-sm transition hover:border-[#0092FF] hover:text-[#0077DB]"
              >
                <Upload className="h-3.5 w-3.5" /> Upload PDF / Doc
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.md,.txt,.json,.yaml,.yml,.csv"
                onChange={(e) => {
                  void handleFilesSelected(e.target.files);
                  e.target.value = '';
                }}
                className="hidden"
              />
            </div>

            {attachments.length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-2">
                {attachments.map((att, idx) => (
                  <span
                    key={`${att.name}-${idx}`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-medium text-blue-900"
                  >
                    <Paperclip className="h-3 w-3" />
                    <span className="max-w-[200px] truncate">{att.name}</span>
                    <span className="font-mono text-[10px] text-blue-600">{att.sizeKb}KB</span>
                    <button
                      type="button"
                      onClick={() =>
                        setAttachments((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="rounded p-0.5 text-blue-600 hover:bg-blue-100"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Reference Links */}
          <div>
            <label className="flex items-center gap-1.5 text-xs font-bold text-neutral-800">
              <Link2 className="h-3.5 w-3.5 text-[#0092FF]" />
              Reference Links (Figma / Confluence / Swagger / Doc URL)
            </label>
            <div className="mt-1.5 flex gap-2">
              <input
                type="url"
                value={linkInput}
                onChange={(e) => setLinkInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddLink();
                  }
                }}
                placeholder="https://docs.company.com/api-spec or Figma link..."
                className="flex-1 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-[#0092FF] focus:outline-none focus:ring-2 focus:ring-[#0092FF]/20"
              />
              <button
                type="button"
                onClick={handleAddLink}
                className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-100"
              >
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
            </div>
            {links.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {links.map((url) => (
                  <span
                    key={url}
                    className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 bg-neutral-50 px-2.5 py-1 text-[11px] text-neutral-700"
                  >
                    <Link2 className="h-3 w-3 text-[#0092FF]" />
                    <span className="max-w-[260px] truncate">{url}</span>
                    <button
                      type="button"
                      onClick={() => setLinks((prev) => prev.filter((l) => l !== url))}
                      className="text-neutral-400 hover:text-rose-600"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Additional Backend / Implementation Guidance */}
          <div>
            <label className="text-xs font-bold text-neutral-800">
              Additional Backend / Scope Guidance (Optional)
            </label>
            <textarea
              rows={2}
              value={additionalNotes}
              onChange={(e) => setAdditionalNotes(e.target.value)}
              placeholder="e.g., Keep this a small backend change only in routes/orders.ts, do not touch DB migrations..."
              className="mt-1.5 w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-[#0092FF] focus:outline-none focus:ring-2 focus:ring-[#0092FF]/20"
            />
          </div>

          {/* Train Project Memory Toggle */}
          <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
            <input
              type="checkbox"
              checked={saveAsProjectRule}
              onChange={(e) => setSaveAsProjectRule(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-emerald-400 text-emerald-600 focus:ring-emerald-500"
            />
            <div>
              <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-950">
                <BookMarked className="h-3.5 w-3.5 text-emerald-600" />
                Save as Permanent Project Memory (Train AI for Future Tickets)
              </div>
              <p className="mt-0.5 text-[11px] text-emerald-800">
                Automatically deduplicates and stores these rules &amp; doc references in Project Knowledge Base so A1 won&apos;t ask the same question again on future tickets.
              </p>
            </div>
          </label>

          {fileError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
              {fileError}
            </div>
          )}

          {/* Footer Buttons */}
          <div className="flex items-center justify-between gap-3 border-t border-neutral-100 pt-3">
            <button
              type="button"
              onClick={dismissClarificationModal}
              className="rounded-lg border border-neutral-200 px-3.5 py-2 text-xs font-semibold text-neutral-600 hover:bg-neutral-50"
            >
              Minimize (Answer Later)
            </button>
            <button
              type="submit"
              data-testid="submit-clarification-modal-btn"
              disabled={prodActionLoading}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#07162E] px-4 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-[#0077DB] disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#38BDF8]" />
              <Send className="h-3.5 w-3.5" />
              <span>{prodActionLoading ? 'Resuming A1...' : 'Submit & Resume Agent A1'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
