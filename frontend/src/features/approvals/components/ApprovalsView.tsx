'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  CheckCircle2,
  ExternalLink,
  HelpCircle,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useWorkspace } from '@/hooks/useWorkspace';
import { formatDateTime } from '@/lib/utils/format';
import { RiskBadge } from '@/components/shared/StatusBadges';
import { InfoTooltip } from '@/components/shared/InfoTooltip';
import { EscalationModelSwitchBox } from '@/components/workflow/EscalationModelSwitchBox';

export function ApprovalsView() {
  const {
    state,
    prodActionLoading,
    tenantApprovals,
    tenantTickets,
    tenantProjects,
    actOnApproval,
    refreshProdStatus,
  } = useWorkspace();
  const isProd = state.appMode === 'prod';
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'Pending' | 'Resolved'>('ALL');
  const [reasons, setReasons] = useState<Record<string, string>>({});

  const filtered = useMemo(() => {
    return tenantApprovals.filter((a) => {
      if (statusFilter === 'Pending') return a.status === 'Pending';
      if (statusFilter === 'Resolved') return a.status !== 'Pending';
      return true;
    });
  }, [tenantApprovals, statusFilter]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-ink-900 sm:text-2xl">
            Human Approval Center
          </h1>
          <p className="text-xs text-ink-500 sm:text-sm">
            Review high-risk specifications, QA sign-offs, escalations, and human-only production releases (<code>develop → master</code>).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isProd && (
            <button
              type="button"
              disabled={prodActionLoading}
              onClick={() => void refreshProdStatus()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-ink-700 hover:bg-surface-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${prodActionLoading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          )}
          <div className="flex items-center gap-1 rounded-xl border border-slate-200 bg-white p-1">
            {(['ALL', 'Pending', 'Resolved'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={`rounded-lg px-3.5 py-1.5 text-xs font-bold ${
                  statusFilter === tab ? 'bg-ink-900 text-white' : 'text-ink-600 hover:bg-surface-50'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Approvals Queue */}
      <div className="space-y-4">
        {filtered.map((apr) => {
          const isPending = apr.status === 'Pending';
          const linkedTicket =
            tenantTickets.find((t) => t.id === apr.ticketId) ??
            state.tickets.find((t) => t.id === apr.ticketId);
          const linkedProject = linkedTicket
            ? tenantProjects.find((p) => p.id === linkedTicket.projectId) ??
              state.projects.find((p) => p.id === linkedTicket.projectId)
            : undefined;
          const isEscalationSwitch =
            isPending && apr.type === 'Escalation decision' && Boolean(linkedTicket);

          return (
            <div
              key={apr.id}
              data-testid={`approval-card-${apr.id}`}
              className={`rounded-2xl border bg-white p-5 shadow-card ${
                isPending ? 'border-amber-200' : 'border-slate-200 opacity-90'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={`/tasks/${apr.ticketId}`}
                      className="inline-flex items-center gap-1 font-mono text-xs font-extrabold text-blue-700 hover:underline"
                    >
                      {apr.ticketKey} <ExternalLink className="h-3 w-3" />
                    </Link>
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-ink-800">
                      {apr.type}
                    </span>
                    <RiskBadge risk={apr.risk} />
                    <span
                      data-testid={`approval-status-${apr.id}`}
                      className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${
                        apr.status === 'Approved'
                          ? 'bg-emerald-100 text-emerald-800'
                          : apr.status === 'Rejected'
                          ? 'bg-red-100 text-red-800'
                          : apr.status === 'Info Requested'
                          ? 'bg-blue-100 text-blue-800'
                          : 'bg-amber-100 text-amber-900'
                      }`}
                    >
                      {apr.status}
                    </span>
                  </div>
                  <h2 className="mt-2 text-sm font-extrabold text-ink-900">{apr.ticketTitle}</h2>
                  <p className="mt-1 text-xs leading-relaxed text-ink-600">{apr.reason}</p>
                </div>

                <div className="text-right text-[11px] text-ink-500">
                  <div>
                    Requested by: <strong className="text-ink-800">{apr.requestingAgent}</strong>
                  </div>
                  <div>Submitted: {formatDateTime(apr.submittedAt)}</div>
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-3 text-xs">
                <span className="text-[11px] font-semibold text-ink-500">Artifacts:</span>
                {apr.artifacts.map((art) => (
                  <span
                    key={art}
                    className="rounded border border-slate-200 bg-surface-50 px-2 py-0.5 font-mono text-[10px] text-ink-700"
                  >
                    {art}
                  </span>
                ))}
              </div>

              {isPending ? (
                <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">
                  {isEscalationSwitch && linkedTicket && (
                    <EscalationModelSwitchBox
                      ticket={linkedTicket}
                      project={linkedProject}
                      approval={apr}
                    />
                  )}
                  <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
                    <input
                      type="text"
                      value={reasons[apr.id] ?? ''}
                      onChange={(e) => setReasons((prev) => ({ ...prev, [apr.id]: e.target.value }))}
                      placeholder="Optional note (required only if rejecting)..."
                      aria-label={`Decision reason for ${apr.ticketKey}`}
                      className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-xs"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      {!isEscalationSwitch && (
                        <button
                          type="button"
                          data-testid={`approve-btn-${apr.id}`}
                          onClick={() => actOnApproval(apr.id, 'Approved', reasons[apr.id] || 'Approved after review')}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                        </button>
                      )}
                      <button
                        type="button"
                        data-testid={`reject-btn-${apr.id}`}
                        onClick={() => actOnApproval(apr.id, 'Rejected', reasons[apr.id] || '')}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-red-300 bg-red-50 px-4 py-2 text-xs font-bold text-red-700 hover:bg-red-100"
                      >
                        <XCircle className="h-3.5 w-3.5" /> Reject
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          actOnApproval(
                            apr.id,
                            'Info Requested',
                            reasons[apr.id] || 'Please provide additional verification details'
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-ink-700 hover:bg-surface-50"
                      >
                        <HelpCircle className="h-3.5 w-3.5" /> Request Info
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="mt-3 rounded-xl border border-slate-200 bg-surface-50 px-3.5 py-2.5 text-xs text-ink-700">
                  <strong>{apr.status}</strong> by <strong>{apr.decidedBy}</strong> at{' '}
                  {apr.decidedAt ? formatDateTime(apr.decidedAt) : '—'}
                  {apr.decisionReason && ` — "${apr.decisionReason}"`}
                </div>
              )}
            </div>
          );
        })}

        {filtered.length === 0 && (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-xs text-ink-500">
            <ShieldCheck className="mx-auto h-6 w-6 text-emerald-500" />
            <p className="mt-2 font-semibold text-ink-700">No approval requests in this view.</p>
          </div>
        )}
      </div>

      {/* Reference Approval Matrix */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-card">
        <div className="mb-3 flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 text-amber-600" />
          <h2 className="text-sm font-extrabold text-ink-900">When Humans Are Involved (Approval Matrix)</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-surface-50 text-[11px] font-bold uppercase text-ink-500">
              <tr>
                <th className="px-3 py-2">Decision Gate</th>
                <th className="px-3 py-2">Low / Medium Risk</th>
                <th className="px-3 py-2">High Risk (Auth, Payments, Tenant Isolation)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              <tr>
                <td className="px-3 py-2.5 font-semibold">
                  <span className="inline-flex items-center">
                    Spec ready for development
                    <InfoTooltip
                      title="High-Risk Spec Approval"
                      description="For High-Risk tickets (auth, payments, tenant isolation), A1 pauses in SPEC_APPROVAL so a human lead can review the RequirementSpec before A2 writes any code."
                    />
                  </span>
                </td>
                <td className="px-3 py-2.5">A1 Autonomous</td>
                <td className="px-3 py-2.5 font-bold text-red-700">Human Spec Approval</td>
              </tr>
              <tr>
                <td className="px-3 py-2.5 font-semibold">
                  <span className="inline-flex items-center">
                    Test verification
                    <InfoTooltip
                      title="Independent QA Verification"
                      description="Agent A3 runs unit, integration, and E2E checks in a fresh container. High-Risk changes additionally require a human QA sign-off before merge."
                    />
                  </span>
                </td>
                <td className="px-3 py-2.5">A3 Autonomous</td>
                <td className="px-3 py-2.5 font-bold text-red-700">A3 + Human QA Sign-off</td>
              </tr>
              <tr>
                <td className="px-3 py-2.5 font-semibold">Code review approval</td>
                <td className="px-3 py-2.5">A4 Autonomous</td>
                <td className="px-3 py-2.5 font-bold text-red-700">A4 + Human Reviewer</td>
              </tr>
              <tr>
                <td className="px-3 py-2.5 font-semibold">
                  <span className="inline-flex items-center">
                    Merge to develop
                    <InfoTooltip
                      title="A5 9-Gate Merge Policy"
                      description="A deterministic rule script verifies 9 conditions (exact commit SHA match across A3/A4, green CI, zero SAST/secret findings, diff budget, and required human approvals) before merging to develop."
                    />
                  </span>
                </td>
                <td className="px-3 py-2.5">A5 Deterministic Gate</td>
                <td className="px-3 py-2.5 font-bold text-amber-800">A5 after all human sign-offs</td>
              </tr>
              <tr className="bg-red-50/40">
                <td className="px-3 py-2.5 font-bold text-red-900">
                  <span className="inline-flex items-center">
                    Release develop → master
                    <InfoTooltip
                      title="4-Layer master Protection"
                      description="AI agents have zero permissions to push, PR, or merge into master/main. Production releases always require a human Release Manager and CODEOWNERS sign-off."
                    />
                  </span>
                </td>
                <td className="px-3 py-2.5 font-bold text-red-700" colSpan={2}>
                  ALWAYS HUMAN: Release Manager + CODEOWNERS (AI can never merge into master)
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
