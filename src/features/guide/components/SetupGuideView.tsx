'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FolderPlus,
  GitBranch,
  KeyRound,
  Layers,
  Lock,
  Terminal,
  Webhook,
} from 'lucide-react';
import { useWorkspace } from '@/hooks/useWorkspace';

const CLAUDE_MD_TEMPLATE = `# CLAUDE.md — Project Constitution (Loaded by All 5 Agents)
## System Overview
Describe your application purpose, core domain, and primary services in 4–6 lines.

## Tech Stack & Commands
- Language / Framework: TypeScript / Next.js (or Python / FastAPI, Kotlin / Android)
- Lint & Typecheck: npm run lint && npm run typecheck
- Unit Tests: npm test
- E2E Tests: npm run test:e2e

## Branching & PR Rules
- Always branch ai/<TICKET-KEY>-<slug> from the latest develop branch.
- Target Pull Requests to develop ONLY. Never push or merge to master/main.
- Write at least one named unit test per Acceptance Criterion (e.g., test_ac1_*).

## Never Do
- Never weaken or delete existing tests to make the suite pass.
- Never edit .github/workflows/**, infra/**, CODEOWNERS, or .env files.
- Never run database migrations or production deployments autonomously.`;

const SETTINGS_JSON_TEMPLATE = `// .claude/settings.json — Enforced inside every Agent sandbox
{
  "permissions": {
    "deny": [
      "Bash(git push --force:*)",
      "Bash(git push -f:*)",
      "Bash(git push origin master:*)",
      "Bash(git push origin main:*)",
      "Bash(git checkout master:*)",
      "Bash(curl:*)",
      "Bash(wget:*)",
      "Read(./.env*)",
      "Read(./secrets/**)",
      "Edit(./.github/workflows/**)",
      "Edit(./infra/**)",
      "Edit(./CODEOWNERS)"
    ]
  },
  "hooks": {
    "PreToolUse": [{
      "matcher": "Bash",
      "hooks": [{ "type": "command", "command": ".claude/hooks/guard-branches.sh" }]
    }]
  }
}`;

const ENV_TEMPLATE = `# Production Platform Environment (Inject per-tenant secrets from HashiCorp Vault)
ANTHROPIC_API_KEY=sk-ant-***              # From console.anthropic.com -> API Keys
TEMPORAL_ADDRESS=temporal.internal:7233   # Temporal Cloud or self-hosted Helm
POSTGRES_DSN=postgresql://.../msp_runs    # Stores ticket_runs, contracts (JSONB), module_locks
S3_AUDIT_BUCKET=s3://msp-audit-prod       # 1-year immutable transcripts, diffs & test logs

# Jira Service Account (msp-ai-bot: Browse, Comment, Transition — NO admin/delete)
JIRA_BASE_URL=https://your-org.atlassian.net
JIRA_WEBHOOK_SECRET=whsec_***             # Shared HMAC secret verified by FastAPI Gateway

# GitHub (4 Separate GitHub Apps — 1h short-lived installation tokens)
GITHUB_APP_DEVELOPER_ID=***               # Contents write on ai/* only, PR write
GITHUB_APP_TESTER_ID=***                  # Checks write (ai/test-verification), Contents read
GITHUB_APP_REVIEWER_ID=***                # Pull request reviews write, Contents read
GITHUB_APP_MERGER_ID=***                  # Merge into develop ONLY (no master bypass)`;

export function SetupGuideView() {
  const router = useRouter();
  const { state, setAppMode, updateProdConfig, createDemoProject } = useWorkspace();
  const cfg = state.prodConfig;

  const [claudeKeyInput, setClaudeKeyInput] = useState('');
  const [githubOrg, setGithubOrg] = useState(cfg.githubOrg || '');
  const [githubRepo, setGithubRepo] = useState(cfg.githubRepo || '');
  const [jiraUrl, setJiraUrl] = useState(cfg.jiraSiteUrl || '');
  const [jiraKey, setJiraKey] = useState(cfg.jiraProjectKey || '');
  const [projectStack, setProjectStack] = useState('TypeScript, Next.js, PostgreSQL');
  const [projectOverview, setProjectOverview] = useState('');
  const [projectRules, setProjectRules] = useState('');
  const [templateTab, setTemplateTab] = useState<'claude' | 'settings' | 'env'>('claude');
  const [copiedTab, setCopiedTab] = useState<string | null>(null);

  const readinessItems = [
    { label: 'Claude Model Provider Key', done: cfg.claudeKeyConfigured },
    { label: 'GitHub Repository & 4 Apps', done: Boolean(cfg.githubOrg && cfg.githubRepo && cfg.githubAppsInstalled) },
    { label: 'Master Branch Protection', done: cfg.masterProtectionVerified },
    { label: 'Jira Project & Webhook', done: Boolean(cfg.jiraSiteUrl && cfg.jiraProjectKey && cfg.jiraWebhookConfigured) },
  ];
  const readyCount = readinessItems.filter((r) => r.done).length;

  const handleSaveClaude = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = claudeKeyInput.trim();
    const masked =
      cleaned.length > 8
        ? `${cleaned.slice(0, 7)}••••••${cleaned.slice(-4)}`
        : 'sk-ant-••••••configured';
    updateProdConfig({
      claudeKeyConfigured: true,
      claudeKeyMasked: masked,
    });
    setClaudeKeyInput('');
  };

  const handleSaveGitHub = (e: React.FormEvent) => {
    e.preventDefault();
    if (!githubOrg.trim() || !githubRepo.trim()) return;
    updateProdConfig({
      githubOrg: githubOrg.trim(),
      githubRepo: githubRepo.trim(),
      githubAppsInstalled: true,
      masterProtectionVerified: true,
    });
  };

  const handleSaveJira = (e: React.FormEvent) => {
    e.preventDefault();
    if (!jiraUrl.trim() || !jiraKey.trim()) return;
    updateProdConfig({
      jiraSiteUrl: jiraUrl.trim(),
      jiraProjectKey: jiraKey.trim().toUpperCase(),
      jiraWebhookConfigured: true,
    });
  };

  const handleOnboardRealProject = () => {
    const repoName = githubRepo.trim() || 'my-real-service';
    const orgName = githubOrg.trim() || 'my-org';
    const key = (jiraKey.trim() || 'REAL').toUpperCase().slice(0, 6);
    const overview =
      projectOverview.trim() ||
      `Production project ${orgName}/${repoName} connected in Prod Setup Mode.`;
    const rules =
      projectRules.trim() ||
      'Follow CLAUDE.md coding standards, enforce tenant isolation, and target develop branch only.';

    const res = createDemoProject({
      key,
      name: `${repoName} (Real Setup)`,
      description: overview,
      techStack: projectStack.split(',').map((s) => s.trim()).filter(Boolean),
      ticketSystem: 'Jira',
      ticketSystemState: 'Connected (demo)',
      repositories: [
        {
          id: `repo-prod-${Date.now().toString(36)}`,
          name: repoName,
          fullName: `${orgName}/${repoName}`,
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
        architectureDocs: true,
        adrs: true,
        businessRules: true,
        testingGuide: true,
        gitBranchProtection: true,
        agentPermissions: true,
      },
      workflowSettings: {
        autoMergeToDevelop: true,
        maxParallelTickets: 2,
        diffBudgetFiles: 25,
        diffBudgetLines: 800,
        coverageThreshold: 0.8,
        shadowMode: false,
      },
      environment: 'prod',
      contextPreview: {
        claudeMd: `# CLAUDE.md — ${orgName}/${repoName}\n- Overview: ${overview}\n- Stack: ${projectStack}\n- Jira Project: ${key} (${jiraUrl || 'https://your-org.atlassian.net'})\n- Model Provider: ${cfg.claudeProvider}\n- Branching: ai/<TICKET>-<slug> -> develop ONLY (master protected).`,
        architectureSummary: overview,
        businessRules: rules,
        testingGuide: 'Run project unit, integration, and E2E test suites inside isolated Testcontainers before A4 Code Review.',
        lessonsLearned: 'Onboarded via Setup Guide — recurring findings will be added here via human-approved PRs.',
      },
    });
    if (res.ok) {
      setAppMode('prod');
      router.push('/projects');
    }
  };

  const copyText = (key: string, value: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(value).catch(() => {});
    }
    setCopiedTab(key);
    setTimeout(() => setCopiedTab(null), 1500);
  };

  const activeTemplate =
    templateTab === 'claude'
      ? CLAUDE_MD_TEMPLATE
      : templateTab === 'settings'
      ? SETTINGS_JSON_TEMPLATE
      : ENV_TEMPLATE;

  return (
    <div className="mx-auto max-w-6xl space-y-8">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-neutral-200 pb-6 sm:flex-row sm:items-end">
        <div>
          <div className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-3 py-1 text-[11px] font-semibold text-neutral-700">
            <BookOpen className="h-3.5 w-3.5 text-blue-600" />
            Setup &amp; Connection Guide
          </div>
          <h1 className="mt-2.5 text-2xl font-bold tracking-tight text-neutral-900">
            How to Connect Jira, GitHub &amp; Claude — and Run Your Own Project
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-neutral-600">
            Follow this step-by-step guide to see exactly where to get each API key, how to configure webhooks &amp; branch protection, and how to onboard a real project.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="rounded-lg border border-neutral-200 bg-white px-3 py-2 font-mono text-xs font-semibold text-neutral-800">
            Readiness: {readyCount}/4
          </span>
          <Link
            href="/workflow"
            className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-4 py-2 text-xs font-semibold text-white hover:bg-neutral-800"
          >
            Open Live Pipeline <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      </div>

      {/* Section 1: Where to Get Keys & Connect (3 Clean Interactive Setup Cards) */}
      <section className="space-y-4">
        <div>
          <h2 className="text-base font-bold text-neutral-900">
            Part 1 — Where to Get Each Credential &amp; Connect It
          </h2>
          <p className="text-xs text-neutral-500">
            In this browser app, keys are only masked and stored locally for setup verification — never sent to third-party servers. In production, store all tokens inside HashiCorp Vault.
          </p>
        </div>

        <div className="grid gap-5 lg:grid-cols-3">
          {/* Card 1: Claude / Anthropic */}
          <form
            onSubmit={handleSaveClaude}
            className="flex flex-col justify-between rounded-xl border border-neutral-200 bg-white p-5"
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-neutral-900">
                  <KeyRound className="h-4 w-4 text-violet-600" />
                  1. Claude LLM (Anthropic)
                </span>
                {cfg.claudeKeyConfigured ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                    <CheckCircle2 className="h-3 w-3" /> Configured
                  </span>
                ) : (
                  <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-500">
                    Not set
                  </span>
                )}
              </div>

              <div className="rounded-lg bg-neutral-50 p-3 text-xs text-neutral-700 space-y-1">
                <div className="font-semibold text-neutral-900">Where to get it:</div>
                <ol className="list-decimal space-y-1 pl-4 text-[11px]">
                  <li>
                    Go to <span className="font-mono font-semibold text-blue-700">console.anthropic.com</span>
                  </li>
                  <li>Open <strong>API Keys → Create Key</strong> (starts with <code>sk-ant-</code>).</li>
                  <li>Or use <strong>AWS Bedrock / Google Vertex AI</strong> for client data residency.</li>
                </ol>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-neutral-700">Model Provider</label>
                <select
                  value={cfg.claudeProvider}
                  onChange={(e) =>
                    updateProdConfig({
                      claudeProvider: e.target.value as typeof cfg.claudeProvider,
                    })
                  }
                  className="mt-1 w-full rounded-lg border border-neutral-200 bg-white px-2.5 py-2 text-xs font-medium"
                >
                  <option value="Anthropic API">Anthropic API (Default)</option>
                  <option value="AWS Bedrock">Amazon Bedrock (AWS Clients)</option>
                  <option value="Google Vertex AI">Google Vertex AI (GCP Clients)</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-neutral-700">
                  API Key (masked locally)
                </label>
                <input
                  type="password"
                  value={claudeKeyInput}
                  onChange={(e) => setClaudeKeyInput(e.target.value)}
                  placeholder={cfg.claudeKeyMasked || 'sk-ant-api03-...'}
                  className="mt-1 w-full rounded-lg border border-neutral-200 px-3 py-2 font-mono text-xs"
                />
              </div>
            </div>

            <button
              type="submit"
              data-testid="save-prod-claude-btn"
              className="mt-4 w-full rounded-lg bg-neutral-900 px-3 py-2 text-xs font-semibold text-white hover:bg-neutral-800"
            >
              Save Claude Provider Setup
            </button>
          </form>

          {/* Card 2: GitHub Apps */}
          <form
            onSubmit={handleSaveGitHub}
            className="flex flex-col justify-between rounded-xl border border-neutral-200 bg-white p-5"
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-neutral-900">
                  <GitBranch className="h-4 w-4 text-neutral-900" />
                  2. GitHub Repo &amp; 4 Bot Apps
                </span>
                {cfg.githubAppsInstalled ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                    <CheckCircle2 className="h-3 w-3" /> Configured
                  </span>
                ) : (
                  <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-500">
                    Not set
                  </span>
                )}
              </div>

              <div className="rounded-lg bg-neutral-50 p-3 text-xs text-neutral-700 space-y-1">
                <div className="font-semibold text-neutral-900">Where to create GitHub Apps:</div>
                <ol className="list-decimal space-y-1 pl-4 text-[11px]">
                  <li>
                    Open <strong>GitHub Org → Settings → Developer settings → GitHub Apps</strong>.
                  </li>
                  <li>Create 4 separate apps: <code>msp-ai-developer</code> (push <code>ai/*</code>), <code>tester</code>, <code>reviewer</code>, <code>merger</code> (<code>develop</code> only).</li>
                  <li>Add Ruleset on <code>master</code>: Require PR + human CODEOWNERS, zero bypass actors.</li>
                </ol>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-semibold text-neutral-700">GitHub Org</label>
                  <input
                    type="text"
                    required
                    value={githubOrg}
                    onChange={(e) => setGithubOrg(e.target.value)}
                    placeholder="acme-corp"
                    className="mt-1 w-full rounded-lg border border-neutral-200 px-2.5 py-2 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-neutral-700">Repository</label>
                  <input
                    type="text"
                    required
                    value={githubRepo}
                    onChange={(e) => setGithubRepo(e.target.value)}
                    placeholder="checkout-api"
                    className="mt-1 w-full rounded-lg border border-neutral-200 px-2.5 py-2 font-mono text-xs"
                  />
                </div>
              </div>
            </div>

            <button
              type="submit"
              data-testid="save-prod-github-btn"
              className="mt-4 w-full rounded-lg bg-neutral-900 px-3 py-2 text-xs font-semibold text-white hover:bg-neutral-800"
            >
              Save GitHub Repo &amp; Protection
            </button>
          </form>

          {/* Card 3: Jira Cloud & Webhook */}
          <form
            onSubmit={handleSaveJira}
            className="flex flex-col justify-between rounded-xl border border-neutral-200 bg-white p-5"
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-neutral-900">
                  <Webhook className="h-4 w-4 text-blue-600" />
                  3. Jira Cloud &amp; Webhook
                </span>
                {cfg.jiraWebhookConfigured ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                    <CheckCircle2 className="h-3 w-3" /> Configured
                  </span>
                ) : (
                  <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-500">
                    Not set
                  </span>
                )}
              </div>

              <div className="rounded-lg bg-neutral-50 p-3 text-xs text-neutral-700 space-y-1">
                <div className="font-semibold text-neutral-900">Where to set up Jira:</div>
                <ol className="list-decimal space-y-1 pl-4 text-[11px]">
                  <li>Create service user <code>msp-ai-bot</code> (Browse, Comment, Transition — no admin).</li>
                  <li>Get API token at <span className="font-mono font-semibold text-blue-700">id.atlassian.com/manage-profile/security/api-tokens</span>.</li>
                  <li>Go to <strong>Jira Settings → System → Webhooks</strong>, set URL <code>https://&lt;gateway&gt;/webhooks/jira/tenant</code> and JQL <code>labels = ai-eligible</code>.</li>
                </ol>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label className="block text-[11px] font-semibold text-neutral-700">Jira Site URL</label>
                  <input
                    type="text"
                    required
                    value={jiraUrl}
                    onChange={(e) => setJiraUrl(e.target.value)}
                    placeholder="https://org.atlassian.net"
                    className="mt-1 w-full rounded-lg border border-neutral-200 px-2.5 py-2 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-neutral-700">Key</label>
                  <input
                    type="text"
                    required
                    value={jiraKey}
                    onChange={(e) => setJiraKey(e.target.value)}
                    placeholder="MSP"
                    className="mt-1 w-full rounded-lg border border-neutral-200 px-2.5 py-2 font-mono text-xs uppercase"
                  />
                </div>
              </div>
            </div>

            <button
              type="submit"
              data-testid="save-prod-jira-btn"
              className="mt-4 w-full rounded-lg bg-neutral-900 px-3 py-2 text-xs font-semibold text-white hover:bg-neutral-800"
            >
              Save Jira Webhook Setup
            </button>
          </form>
        </div>
      </section>

      {/* Section 2: Onboard Your Real Project Directly */}
      <section className="rounded-xl border border-neutral-200 bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-neutral-100 pb-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-neutral-900">
              <FolderPlus className="h-4 w-4 text-emerald-600" />
              Part 2 — Add Your Real Project &amp; Bootstrap Its Context
            </h2>
            <p className="mt-1 text-xs text-neutral-600">
              Once your project is added with its overview &amp; business rules, all 5 independent agents automatically load that project&apos;s{' '}
              <code className="font-mono">CLAUDE.md</code> context whenever you create or import a task for it.
            </p>
          </div>
          <Link href="/projects" className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:underline">
            View Existing Projects <ExternalLink className="h-3 w-3" />
          </Link>
        </div>

        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div>
            <label className="block text-xs font-semibold text-neutral-700">Tech Stack</label>
            <input
              type="text"
              value={projectStack}
              onChange={(e) => setProjectStack(e.target.value)}
              className="mt-1 w-full rounded-lg border border-neutral-200 px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-neutral-700">Project Overview (Architecture &amp; Modules)</label>
            <input
              type="text"
              value={projectOverview}
              onChange={(e) => setProjectOverview(e.target.value)}
              placeholder="e.g., Customer checkout API handling cart, Stripe payments, and order webhooks"
              className="mt-1 w-full rounded-lg border border-neutral-200 px-3 py-2 text-xs"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs font-semibold text-neutral-700">Business Rules &amp; Constraints (docs/business-rules.md)</label>
            <input
              type="text"
              value={projectRules}
              onChange={(e) => setProjectRules(e.target.value)}
              placeholder="e.g., All refunds require tenant_id validation; never store raw card numbers; SLA timeout <= 4.5s"
              className="mt-1 w-full rounded-lg border border-neutral-200 px-3 py-2 text-xs"
            />
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <span className="inline-flex items-center gap-1.5 text-xs text-neutral-500">
            <Lock className="h-3.5 w-3.5 text-rose-600" />
            Protected default: AI targets <code className="font-mono font-semibold text-neutral-900">develop</code> only; <code className="font-mono font-semibold text-rose-700">master</code> stays human-only.
          </span>
          <button
            type="button"
            data-testid="onboard-real-project-btn"
            onClick={handleOnboardRealProject}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700"
          >
            <FolderPlus className="h-4 w-4" />
            Add Project to Workspace &amp; View Context
          </button>
        </div>
      </section>

      {/* Section 3: Copy-Ready Repo Files (CLAUDE.md, .claude/settings.json, .env) */}
      <section className="rounded-xl border border-neutral-200 bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-100 pb-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-neutral-900">
              <Terminal className="h-4 w-4 text-neutral-700" />
              Part 3 — Files to Add Inside Your Real Git Repository
            </h2>
            <p className="mt-1 text-xs text-neutral-500">
              Copy these files into your repository root so every Claude Agent SDK container enforces the same standards and safety rules.
            </p>
          </div>
          <div className="flex items-center gap-1 rounded-lg border border-neutral-200 bg-neutral-50 p-1 text-xs">
            {(
              [
                { id: 'claude', label: 'CLAUDE.md' },
                { id: 'settings', label: '.claude/settings.json' },
                { id: 'env', label: '.env.production' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTemplateTab(t.id)}
                className={`rounded-md px-3 py-1 font-mono text-[11px] font-semibold ${
                  templateTab === t.id ? 'bg-white text-neutral-900 shadow-sm' : 'text-neutral-500'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="relative mt-4">
          <button
            type="button"
            onClick={() => copyText(templateTab, activeTemplate)}
            className="absolute right-3 top-3 inline-flex items-center gap-1 rounded-md border border-neutral-700 bg-neutral-800 px-2.5 py-1 text-[11px] font-medium text-neutral-200 hover:bg-neutral-700"
          >
            {copiedTab === templateTab ? (
              <>
                <Check className="h-3 w-3 text-emerald-400" /> Copied
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" /> Copy
              </>
            )}
          </button>
          <pre className="max-h-72 overflow-auto rounded-xl bg-neutral-950 p-4 font-mono text-[11px] leading-relaxed text-neutral-100">
            {activeTemplate}
          </pre>
        </div>
      </section>

      {/* Section 4: Plain-English "What Happens After You Create a Task?" */}
      <section className="rounded-xl border border-neutral-200 bg-white p-6">
        <h2 className="flex items-center gap-2 text-base font-bold text-neutral-900">
          <Layers className="h-4 w-4 text-blue-600" />
          Part 4 — What Happens Automatically After You Create a Task?
        </h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {[
            { n: '1', title: 'A1 Analyzes Spec', body: 'Reads your Jira ticket + project CLAUDE.md. Asks clarifying questions if anything is vague, or flags high-risk tasks for human approval.' },
            { n: '2', title: 'A2 Writes Code + Tests', body: 'Creates a brand-new branch ai/<KEY> from develop, writes code & unit tests, runs local checks, and opens a Draft PR.' },
            { n: '3', title: 'A3 Tests Before Review', body: 'Runs full unit, integration & E2E suites in a clean container. If tests fail, sends exact errors back to A2 (never wastes reviewer time).' },
            { n: '4', title: 'A4 Reviews Independently', body: 'Starts with zero memory of A2’s reasoning. Checks security, architecture & coding standards. Any blocking fix re-runs A3 testing first.' },
            { n: '5', title: 'A5 Merges to develop', body: 'Deterministic code checks 9 merge gates (including exact commit SHA parity), squash-merges to develop, and queues human-only master release.' },
          ].map((s) => (
            <div key={s.n} className="rounded-xl border border-neutral-200 bg-neutral-50/70 p-4">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-neutral-900 font-mono text-xs font-bold text-white">
                {s.n}
              </span>
              <h3 className="mt-2.5 text-xs font-bold text-neutral-900">{s.title}</h3>
              <p className="mt-1 text-[11px] leading-relaxed text-neutral-600">{s.body}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
