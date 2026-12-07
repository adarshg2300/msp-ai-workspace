'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  CheckCircle2,
  Copy,
  ExternalLink,
  KeyRound,
  Play,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Webhook,
  XCircle,
} from 'lucide-react';
import { useWorkspace } from '@/hooks/useWorkspace';

type WebhookPresetId =
  | 'jira_issue_created'
  | 'jira_reporter_reply'
  | 'jira_bot_comment'
  | 'jira_kill_switch'
  | 'github_check_suite'
  | 'slack_spec_approve';

interface WebhookPreset {
  id: WebhookPresetId;
  provider: 'Jira' | 'GitHub' | 'Slack';
  title: string;
  eventName: string;
  endpoint: string;
  signatureHeader: string;
  roleExplanation: string;
  temporalAction: string;
  payload: Record<string, unknown>;
}

interface DeliveryTrace {
  id: string;
  timestamp: string;
  presetTitle: string;
  endpoint: string;
  deliveryId: string;
  httpStatus: 200 | 401;
  outcome: 'ACCEPTED' | 'DEDUPLICATED' | 'IGNORED_BOT' | 'REJECTED_401';
  steps: Array<{ label: string; ok: boolean; detail: string }>;
  temporalCommand: string;
  createdTicketId?: string;
}

const WEBHOOK_PRESETS: WebhookPreset[] = [
  {
    id: 'jira_issue_created',
    provider: 'Jira',
    title: 'Jira: Issue Created (ai-eligible)',
    eventName: 'jira:issue_created',
    endpoint: 'POST /webhooks/jira/acme',
    signatureHeader: 'X-Jira-Signature: sha256=9f8e7d6c5b4a3210...',
    roleExplanation: 'Starts a new durable Temporal TicketWorkflow automatically when a ticket receives label ai-eligible.',
    temporalAction: 'client.start_workflow("TicketWorkflow", id="ticket-acme-MSP-3010", task_queue="tickets")',
    payload: {
      webhookEvent: 'jira:issue_created',
      deliveryId: 'dlv-jira-3010-001',
      issue: {
        key: 'MSP-3010',
        fields: {
          summary: 'Add webhook delivery latency metric to MSP operations dashboard',
          description: 'Expose p95 webhook processing latency per tenant on the SaaS dashboard using existing OpenTelemetry histograms.',
          labels: ['ai-eligible'],
          priority: { name: 'High' },
          reporter: { displayName: 'Priya Nair' },
          components: [{ name: 'dashboard-ui' }],
        },
      },
    },
  },
  {
    id: 'jira_reporter_reply',
    provider: 'Jira',
    title: 'Jira: Reporter Answered Questions',
    eventName: 'comment_created',
    endpoint: 'POST /webhooks/jira/acme',
    signatureHeader: 'X-Jira-Signature: sha256=3a2b1c4d5e6f7890...',
    roleExplanation: 'Wakes up a ticket paused in NEEDS_INFO by forwarding the human reply as a Temporal signal to A1.',
    temporalAction: 'client.get_workflow_handle("ticket-acme-MSP-1028").signal("reporter_replied", body)',
    payload: {
      webhookEvent: 'comment_created',
      deliveryId: 'dlv-jira-1028-reply-01',
      issue: { key: 'MSP-1028' },
      comment: {
        author: { accountId: 'human-sarah', displayName: 'Sarah Chen', isBot: false },
        body: '1) Use <= at exact deadline. 2) Use tenant configured timezone. 3) Dashboard badge only.',
      },
    },
  },
  {
    id: 'jira_bot_comment',
    provider: 'Jira',
    title: 'Jira: Bot Self-Comment (Loop Guard!)',
    eventName: 'comment_created (msp-ai-bot)',
    endpoint: 'POST /webhooks/jira/acme',
    signatureHeader: 'X-Jira-Signature: sha256=7c8d9e0f1a2b3c4d...',
    roleExplanation: 'When A1 or Orchestrator posts a comment via msp-ai-bot, Jira fires comment_created back — Gateway MUST ignore bot authors to prevent infinite loops!',
    temporalAction: 'IGNORED — not is_bot(comment.author) check dropped event safely (HTTP 200)',
    payload: {
      webhookEvent: 'comment_created',
      deliveryId: 'dlv-jira-bot-self-99',
      issue: { key: 'MSP-1028' },
      comment: {
        author: { accountId: 'svc-msp-ai-bot', displayName: 'msp-ai-bot', isBot: true },
        body: 'A1 Requirement Analysis posted 3 clarifying questions...',
      },
    },
  },
  {
    id: 'jira_kill_switch',
    provider: 'Jira',
    title: 'Jira: Kill Switch Label (ai:stop)',
    eventName: 'jira:issue_updated (label ai:stop)',
    endpoint: 'POST /webhooks/jira/acme',
    signatureHeader: 'X-Jira-Signature: sha256=55aa66bb77cc88dd...',
    roleExplanation: 'Immediately cancels an active autonomous workflow and hands the ticket back to human engineers.',
    temporalAction: 'client.get_workflow_handle(wf_id).signal("stop") -> STOPPED',
    payload: {
      webhookEvent: 'jira:issue_updated',
      deliveryId: 'dlv-jira-stop-01',
      issue: { key: 'ACTIVE_TICKET', fields: { labels: ['ai-eligible', 'ai:stop'] } },
      actor: { displayName: 'Human Operator' },
    },
  },
  {
    id: 'github_check_suite',
    provider: 'GitHub',
    title: 'GitHub: CI Check Suite & PR Sync',
    eventName: 'check_suite.completed / push(develop)',
    endpoint: 'POST /webhooks/github',
    signatureHeader: 'X-Hub-Signature-256: sha256=a1b2c3d4e5f60718...',
    roleExplanation: 'Notifies orchestrator when CI (build, lint, Semgrep SAST, Trivy, gitleaks) passes or when develop drifts (triggering A5 rebase/re-verify).',
    temporalAction: 'Record check_suite conclusion=success on head_sha; unblock A3 Testing Agent',
    payload: {
      event: 'check_suite',
      action: 'completed',
      deliveryId: 'dlv-gh-chk-249',
      repository: { full_name: 'acme-retail/payment-core-api' },
      check_suite: {
        head_branch: 'ai/MSP-1031-resolve-payment-api-timeout',
        head_sha: 'e4f5a6b',
        conclusion: 'success',
        checks: ['build', 'ruff-lint', 'semgrep-sast', 'trivy-scan', 'gitleaks'],
      },
    },
  },
  {
    id: 'slack_spec_approve',
    provider: 'Slack',
    title: 'Slack: High-Risk Spec Approve Click',
    eventName: 'block_actions (approve_spec)',
    endpoint: 'POST /webhooks/slack/actions',
    signatureHeader: 'X-Slack-Signature: v0=e9d8c7b6a5f43210...',
    roleExplanation: 'Human reviewer clicks "Approve Spec" in Slack; Gateway verifies Slack signature and sends Temporal spec_decision(true) signal.',
    temporalAction: 'client.get_workflow_handle("ticket-acme-MSP-1030").signal("spec_decision", True)',
    payload: {
      type: 'block_actions',
      deliveryId: 'dlv-slack-apr-1030',
      user: { id: 'U02REVIEWER', name: 'Human Reviewer' },
      actions: [{ action_id: 'approve_high_risk_spec', value: 'MSP-1030' }],
    },
  },
];

export function WebhookSimulator() {
  const { state, tenantProjects, activeTicket, createTask, stopWorkflow } = useWorkspace();
  const [selectedId, setSelectedId] = useState<WebhookPresetId>('jira_issue_created');
  const [tamperSignature, setTamperSignature] = useState(false);
  const [seenDeliveryIds, setSeenDeliveryIds] = useState<string[]>([]);
  const [traces, setTraces] = useState<DeliveryTrace[]>([]);
  const [copied, setCopied] = useState(false);

  const preset = WEBHOOK_PRESETS.find((p) => p.id === selectedId) ?? WEBHOOK_PRESETS[0];

  const fireWebhook = (forceDuplicate = false) => {
    const baseDeliveryId = String(preset.payload.deliveryId ?? `dlv-${preset.id}`);
    const deliveryId = forceDuplicate
      ? baseDeliveryId
      : seenDeliveryIds.includes(baseDeliveryId)
      ? `${baseDeliveryId}-r${traces.length + 1}`
      : baseDeliveryId;

    const now = new Date().toLocaleTimeString('en-US', { hour12: false });

    // Step 1: HMAC Signature Verification
    if (tamperSignature) {
      const trace: DeliveryTrace = {
        id: `tr-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        timestamp: now,
        presetTitle: preset.title,
        endpoint: preset.endpoint,
        deliveryId,
        httpStatus: 401,
        outcome: 'REJECTED_401',
        steps: [
          {
            label: '1. Verify HMAC Signature (Vault shared secret)',
            ok: false,
            detail: 'hmac.compare_digest() FAILED — signature mismatch! Request rejected with HTTP 401.',
          },
          {
            label: '2. Bot / Deduplication / Temporal Dispatch',
            ok: false,
            detail: 'Aborted before touching Temporal or PostgreSQL.',
          },
        ],
        temporalCommand: 'BLOCKED (HTTP 401 Unauthorized — spoofed webhook rejected)',
      };
      setTraces((prev) => [trace, ...prev].slice(0, 10));
      return;
    }

    // Step 2: Bot Self-Comment Filter
    if (preset.id === 'jira_bot_comment') {
      const trace: DeliveryTrace = {
        id: `tr-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        timestamp: now,
        presetTitle: preset.title,
        endpoint: preset.endpoint,
        deliveryId,
        httpStatus: 200,
        outcome: 'IGNORED_BOT',
        steps: [
          { label: '1. Verify HMAC Signature', ok: true, detail: 'Valid sha256 signature verified against tenant Vault secret.' },
          { label: '2. Ignore Bot Self-Comments', ok: true, detail: 'Detected author="msp-ai-bot" (isBot=true). Event dropped to prevent infinite AI comment loop!' },
          { label: '3. Temporal Dispatch', ok: true, detail: 'Returned HTTP 200 OK without signaling workflow.' },
        ],
        temporalCommand: preset.temporalAction,
      };
      setTraces((prev) => [trace, ...prev].slice(0, 10));
      return;
    }

    // Step 3: Duplicate / Idempotency Check
    if (seenDeliveryIds.includes(deliveryId)) {
      const trace: DeliveryTrace = {
        id: `tr-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        timestamp: now,
        presetTitle: `${preset.title} (Duplicate Delivery)`,
        endpoint: preset.endpoint,
        deliveryId,
        httpStatus: 200,
        outcome: 'DEDUPLICATED',
        steps: [
          { label: '1. Verify HMAC Signature', ok: true, detail: 'Valid sha256 signature verified.' },
          { label: '2. Idempotency / Deduplication Check', ok: true, detail: `Delivery "${deliveryId}" already processed (WorkflowAlreadyStartedError caught safely).` },
          { label: '3. Zero Duplicate Side Effects', ok: true, detail: 'No duplicate Temporal workflow started and no duplicate Jira comment posted.' },
        ],
        temporalCommand: 'DEDUPLICATED — returned HTTP 200 {"ok": true, "deduplicated": true}',
      };
      setTraces((prev) => [trace, ...prev].slice(0, 10));
      return;
    }

    setSeenDeliveryIds((prev) => [...prev, deliveryId]);

    // Real Demo Side-Effects where applicable!
    let createdTicketId: string | undefined;
    let extraNote = 'Temporal signal queued cleanly.';

    if (preset.id === 'jira_issue_created') {
      const saasProj =
        tenantProjects.find((p) => p.id === 'proj-saas') ??
        tenantProjects.find((p) => p.repositories.some((r) => r.connectionState === 'Connected (demo)'));
      if (saasProj && saasProj.repositories[0]) {
        const suffix = traces.length > 0 ? ` (#${traces.length + 1})` : '';
        const res = createTask({
          title: `Add webhook delivery latency metric to MSP operations dashboard${suffix}`,
          description:
            'Triggered live via simulated Jira webhook (jira:issue_created). Expose p95 webhook processing latency per tenant on the SaaS dashboard.',
          category: 'Small feature',
          projectId: saasProj.id,
          repositoryId: saasProj.repositories[0].id,
          priority: 'High',
          reporter: 'Priya Nair (via Jira Webhook)',
          expectedBehaviour: 'Dashboard displays p95 webhook latency per tenant.',
          acceptanceCriteria: ['Webhook gateway p95 latency renders per tenant on Analytics dashboard'],
          relevantModules: ['dashboard-ui'],
          technicalNotes: `Triggered by webhook delivery ${deliveryId}`,
          referenceLinks: [],
          attachments: [],
          aiEligible: true,
          riskReview: 'low',
          targetBranch: 'develop',
          scenarioId: 'happy_path',
          runIntegrationTests: true,
          runE2eTests: true,
        });
        if (res.ok && res.createdTicketId) {
          createdTicketId = res.createdTicketId;
          extraNote = `Created live ticket in workspace! Open /workflow to watch A1–A5 process it.`;
        }
      }
    } else if (preset.id === 'jira_kill_switch' && activeTicket) {
      const res = stopWorkflow(activeTicket.id, 'Stopped via simulated Jira ai:stop webhook');
      extraNote = res.ok
        ? `Sent stop() signal to active ticket ${activeTicket.key} -> STOPPED.`
        : res.message;
    }

    const trace: DeliveryTrace = {
      id: `tr-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      timestamp: now,
      presetTitle: preset.title,
      endpoint: preset.endpoint,
      deliveryId,
      httpStatus: 200,
      outcome: 'ACCEPTED',
      steps: [
        { label: '1. Verify HMAC Signature', ok: true, detail: `Verified ${preset.signatureHeader.split(':')[0]} using tenant Vault secret.` },
        { label: '2. Filter Bot & Check Idempotency', ok: true, detail: `Human/Platform event confirmed; delivery "${deliveryId}" recorded.` },
        { label: '3. Translate to Temporal Workflow Action', ok: true, detail: extraNote },
      ],
      temporalCommand: preset.temporalAction,
      createdTicketId,
    };
    setTraces((prev) => [trace, ...prev].slice(0, 10));
  };

  const handleCopyPayload = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(JSON.stringify(preset.payload, null, 2)).catch(() => {});
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <section
      data-testid="webhook-simulator"
      className="rounded-xl border border-slate-200 bg-white p-5 shadow-card"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-extrabold text-amber-950">
              <Webhook className="h-3.5 w-3.5 text-amber-600" />
              INTERACTIVE WEBHOOK GATEWAY SIMULATOR (PDF §4.4, §7, §9.7)
            </span>
          </div>
          <h2 className="mt-1.5 text-base font-extrabold text-ink-900">
            How Webhooks Are Called, Verified &amp; Translated Into Temporal Workflows
          </h2>
          <p className="mt-0.5 text-xs text-ink-600">
            The FastAPI Webhook Gateway is the <strong>ONLY public entry point</strong> of the platform. External tools (Jira, GitHub, Slack) push HTTPS POST events here — agents never poll or listen publicly.
          </p>
        </div>
        <Link
          href="/workflow"
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-ink-800 hover:bg-surface-50"
        >
          Watch in Workflow Graph <ExternalLink className="h-3.5 w-3.5" />
        </Link>
      </div>

      {/* 4-Step Visual Architecture Flow */}
      <div className="mt-4 grid gap-2.5 md:grid-cols-4">
        {[
          {
            step: 'Step 1',
            title: 'External Tool Fires HTTPS POST',
            detail: 'Jira (issue/comment), GitHub (PR/CI/push), or Slack (Approve click) sends JSON payload + HMAC signature header.',
            tone: 'border-blue-200 bg-blue-50/50',
          },
          {
            step: 'Step 2',
            title: 'FastAPI Gateway Verifies Security',
            detail: 'Checks X-Hub-Signature-256 / Jira secret from Vault via hmac.compare_digest(). Bad signature -> HTTP 401.',
            tone: 'border-amber-200 bg-amber-50/50',
          },
          {
            step: 'Step 3',
            title: 'Deduplicate & Ignore Bot Loops',
            detail: 'Drops msp-ai-bot self-comments & duplicate retries using fixed workflow_id (ticket-{tenant}-{key}).',
            tone: 'border-violet-200 bg-violet-50/50',
          },
          {
            step: 'Step 4',
            title: 'Start or Signal Temporal Workflow',
            detail: 'Calls start_workflow() on new tickets or signal() on replies, approvals & ai:stop kill switch.',
            tone: 'border-emerald-200 bg-emerald-50/50',
          },
        ].map((box, idx) => (
          <div key={box.step} className={`relative rounded-lg border p-3 text-xs ${box.tone}`}>
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] font-extrabold uppercase text-ink-600">{box.step}</span>
              {idx < 3 && <ArrowRight className="hidden h-3.5 w-3.5 text-ink-400 md:block" />}
            </div>
            <div className="mt-1 font-extrabold text-ink-900">{box.title}</div>
            <p className="mt-1 text-[11px] leading-snug text-ink-700">{box.detail}</p>
          </div>
        ))}
      </div>

      {/* Interactive Event Selector + Request / Response Live Console */}
      <div className="mt-5 grid gap-5 lg:grid-cols-12">
        {/* Left: Choose Webhook Event & Controls */}
        <div className="space-y-3 lg:col-span-5">
          <div className="text-[11px] font-extrabold uppercase tracking-wide text-ink-500">
            1. Select Incoming Webhook Event to Simulate
          </div>
          <div className="space-y-1.5">
            {WEBHOOK_PRESETS.map((item) => {
              const active = item.id === selectedId;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`webhook-preset-${item.id}`}
                  onClick={() => setSelectedId(item.id)}
                  className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition ${
                    active
                      ? 'border-ink-900 bg-ink-900 text-white shadow-sm'
                      : 'border-slate-200 bg-surface-50 text-ink-800 hover:bg-surface-100'
                  }`}
                >
                  <div>
                    <div className="font-bold">{item.title}</div>
                    <div className={`font-mono text-[10px] ${active ? 'text-amber-300' : 'text-ink-500'}`}>
                      {item.endpoint}
                    </div>
                  </div>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                      active
                        ? 'bg-amber-400 text-ink-900'
                        : item.provider === 'Jira'
                        ? 'bg-blue-100 text-blue-800'
                        : item.provider === 'GitHub'
                        ? 'bg-slate-200 text-slate-800'
                        : 'bg-pink-100 text-pink-800'
                    }`}
                  >
                    {item.provider}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Security Test Toggle + Fire Buttons */}
          <div className="rounded-lg border border-slate-200 bg-surface-50 p-3 text-xs">
            <label className="flex items-center gap-2 font-bold text-red-800">
              <input
                type="checkbox"
                data-testid="tamper-signature-checkbox"
                checked={tamperSignature}
                onChange={(e) => setTamperSignature(e.target.checked)}
                className="accent-red-600"
              />
              Simulate Invalid / Tampered HMAC Signature (Test 401 Block)
            </label>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="fire-webhook-btn"
                onClick={() => fireWebhook(false)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 py-2 text-xs font-extrabold text-ink-900 shadow-sm hover:bg-amber-500"
              >
                <Send className="h-3.5 w-3.5" />
                Send Webhook Now
              </button>
              <button
                type="button"
                data-testid="fire-duplicate-webhook-btn"
                onClick={() => fireWebhook(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-ink-800 hover:bg-surface-100"
                title="Send the exact same deliveryId twice to verify idempotent deduplication"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Test Duplicate Delivery
              </button>
            </div>
            <p className="mt-2 text-[11px] text-ink-500">
              Active Tenant: <strong className="font-mono">{state.activeTenantId}</strong>
            </p>
          </div>
        </div>

        {/* Right: Exact HTTP Payload + Gateway Execution Trace */}
        <div className="space-y-4 lg:col-span-7">
          {/* Role & Request Box */}
          <div className="rounded-lg border border-slate-200 bg-surface-50 p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-extrabold text-ink-900">Why This Webhook Exists (Role):</span>
              <button
                type="button"
                onClick={handleCopyPayload}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-bold text-ink-600 hover:bg-slate-100"
              >
                <Copy className="h-3 w-3" /> {copied ? 'Copied' : 'Copy JSON'}
              </button>
            </div>
            <p className="mt-1 text-ink-700">{preset.roleExplanation}</p>

            <div className="mt-2.5 rounded-lg bg-slate-950 p-3 font-mono text-[11px] text-slate-100">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2 text-amber-300">
                <span>{preset.endpoint}</span>
                <span className="inline-flex items-center gap-1 text-[10px] text-emerald-300">
                  <KeyRound className="h-3 w-3" />
                  {tamperSignature ? 'X-Signature: sha256=INVALID_TAMPERED' : preset.signatureHeader}
                </span>
              </div>
              <pre className="mt-2 max-h-40 overflow-auto text-[10px] leading-relaxed text-slate-200">
                {JSON.stringify(preset.payload, null, 2)}
              </pre>
            </div>
          </div>

          {/* Live Gateway Execution Log */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wide text-ink-500">
                <Terminal className="h-3.5 w-3.5 text-ink-700" />
                Live FastAPI Webhook Gateway Response Log ({traces.length})
              </span>
              {traces.length > 0 && (
                <button
                  type="button"
                  onClick={() => setTraces([])}
                  className="text-[11px] font-semibold text-ink-500 hover:text-ink-900"
                >
                  Clear Log
                </button>
              )}
            </div>

            {traces.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-300 bg-surface-50 p-6 text-center text-xs text-ink-500">
                <Play className="mx-auto h-5 w-5 text-amber-500" />
                <p className="mt-1.5 font-semibold text-ink-700">
                  Click &ldquo;Send Webhook Now&rdquo; to simulate an incoming Jira, GitHub, or Slack webhook!
                </p>
                <p className="mt-0.5 text-[11px]">
                  Try sending the same webhook twice (&ldquo;Test Duplicate Delivery&rdquo;) or checking &ldquo;Simulate Invalid HMAC Signature&rdquo; to see security &amp; idempotency live.
                </p>
              </div>
            ) : (
              <div className="max-h-72 space-y-2.5 overflow-y-auto pr-1">
                {traces.map((tr) => (
                  <div
                    key={tr.id}
                    data-testid="webhook-trace-item"
                    className={`rounded-lg border p-3 text-xs ${
                      tr.outcome === 'REJECTED_401'
                        ? 'border-red-300 bg-red-50/70'
                        : tr.outcome === 'DEDUPLICATED' || tr.outcome === 'IGNORED_BOT'
                        ? 'border-amber-200 bg-amber-50/60'
                        : 'border-emerald-200 bg-emerald-50/50'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-extrabold ${
                            tr.httpStatus === 401
                              ? 'bg-red-600 text-white'
                              : tr.outcome === 'ACCEPTED'
                              ? 'bg-emerald-600 text-white'
                              : 'bg-amber-500 text-ink-900'
                          }`}
                        >
                          HTTP {tr.httpStatus} · {tr.outcome}
                        </span>
                        <span className="font-bold text-ink-900">{tr.presetTitle}</span>
                      </div>
                      <span className="font-mono text-[10px] text-ink-500">
                        {tr.timestamp} · id:{tr.deliveryId}
                      </span>
                    </div>

                    <div className="mt-2 space-y-1">
                      {tr.steps.map((s, i) => (
                        <div key={i} className="flex items-start gap-1.5 text-[11px]">
                          {s.ok ? (
                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                          ) : (
                            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" />
                          )}
                          <span>
                            <strong>{s.label}:</strong> {s.detail}
                          </span>
                        </div>
                      ))}
                    </div>

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded bg-slate-900 px-2.5 py-1.5 font-mono text-[10px] text-emerald-300">
                      <span className="truncate">→ {tr.temporalCommand}</span>
                      {tr.createdTicketId && (
                        <Link
                          href="/workflow"
                          className="shrink-0 rounded bg-amber-400 px-2 py-0.5 font-sans font-bold text-ink-900 hover:bg-amber-500"
                        >
                          Watch Ticket in Graph →
                        </Link>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Security Summary Footer */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-surface-50 px-3.5 py-2.5 text-[11px] text-ink-700">
        <span className="inline-flex items-center gap-1.5">
          <ShieldCheck className="h-4 w-4 text-emerald-600" />
          <strong>Why Webhooks Instead of Polling?</strong> Zero delay (instant triggers), lower API rate-limit cost, cryptographically signed, and idempotent across network retries.
        </span>
        <span className="inline-flex items-center gap-1 font-semibold text-amber-800">
          <ShieldAlert className="h-3.5 w-3.5" />
          Production Gateway: FastAPI behind WAF + Load Balancer (2+ K8s replicas)
        </span>
      </div>
    </section>
  );
}
