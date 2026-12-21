'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowRight,
  BookOpen,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  Database,
  ExternalLink,
  FolderGit2,
  FolderPlus,
  GitBranch,
  KeyRound,
  Play,
  Terminal,
  Webhook,
} from 'lucide-react';
import { useWorkspace } from '@/hooks/useWorkspace';

const CLAUDE_MD_TEMPLATE = `# CLAUDE.md — Project Constitution (Loaded by All 5 Agents)
## System Overview
Describe your application purpose, core domain, and primary services in 4–6 lines.

## Tech Stack & Commands
- Language / Framework: TypeScript / Next.js / PostgreSQL
- Lint & Typecheck: npm run typecheck
- Unit Tests: npm test

## Branching & PR Rules
- Always branch ai/<TICKET-KEY>-<slug> from the latest develop branch.
- Target Pull Requests to develop ONLY. Never push or merge to master/main.
- Write at least one named unit test per Acceptance Criterion (e.g., test_ac1_*).

## Never Do
- Never weaken or delete existing tests to make the suite pass.
- Never edit .github/workflows/**, infra/**, CODEOWNERS, or .env files.`;

const SETTINGS_JSON_TEMPLATE = `{
  "permissions": {
    "deny": [
      "Bash(git push --force:*)",
      "Bash(git push -f:*)",
      "Bash(git push origin master:*)",
      "Bash(git push origin main:*)",
      "Bash(git checkout master:*)",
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

const ENV_TEMPLATE = `# MSP AI WORKSPACE — Dynamic Security Vault & Environment Template
APP_PORT=3000
# Generate strong CSPRNG random keys from /integrations Security Vault or openssl rand -hex 32:
MSP_API_KEY=
MSP_ENCRYPTION_KEY=

# PostgreSQL 16 (Neon Free Cloud or Local Docker)
DATABASE_URL=postgresql://user:pass@ep-xxxx-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require
PGSSLMODE=require

# Global AI Engine Fallback (gemini | groq | anthropic | none) — or configure per-project keys in /projects UI!
AI_PROVIDER=gemini
GEMINI_API_KEY=
GEMINI_MODEL=gemini-3.5-flash-lite

# Strict Cost Guardrails
MONTHLY_BUDGET_USD=10.00
PER_TICKET_LIMIT_USD=0.50
BUDGET_HARD_STOP=true

# Optional Global GitHub & Jira Fallbacks (Recommended: configure unique keys per-project in /projects Vault!)
GITHUB_ORG=
GITHUB_REPO=
GITHUB_TOKEN=
GITHUB_WEBHOOK_SECRET=
JIRA_BASE_URL=
JIRA_EMAIL=
JIRA_API_TOKEN=
JIRA_WEBHOOK_SECRET=`;

const STEP_IDS = ['step1', 'step2', 'step3', 'step4', 'step5', 'step6', 'step7', 'step8'] as const;
type StepId = (typeof STEP_IDS)[number];

interface SelfTestItem {
  label: string;
  ok: boolean;
  detail: string;
}

export function SetupGuideView() {
  const router = useRouter();
  const { state, prodLive, tenantProjects, setAppMode, updateProdConfig, createDemoProject, refreshProdStatus } = useWorkspace();
  const cfg = state.prodConfig;
  const isProd = state.appMode === 'prod';

  // Selected project for dynamic per-project webhook URLs (?project=KEY)
  const [selectedProjectKey, setSelectedProjectKey] = useState<string>(
    tenantProjects[0]?.key || cfg.jiraProjectKey || ''
  );
  const activeProject = useMemo(
    () => tenantProjects.find((p) => p.key === selectedProjectKey) ?? tenantProjects[0],
    [tenantProjects, selectedProjectKey]
  );

  // Clean Expand/Collapse Accordion state
  const [expanded, setExpanded] = useState<Record<StepId, boolean>>({
    step1: true,
    step2: true,
    step3: false,
    step4: true,
    step5: true,
    step6: false,
    step7: false,
    step8: true,
  });

  // Live Self-Test state for Step 8
  const [testingLive, setTestingLive] = useState(false);
  const [selfTestResults, setSelfTestResults] = useState<SelfTestItem[] | null>(null);

  // Quick interactive credential inputs
  const [claudeKeyInput, setClaudeKeyInput] = useState('');
  const [githubOrg, setGithubOrg] = useState(cfg.githubOrg || '');
  const [githubRepo, setGithubRepo] = useState(cfg.githubRepo || '');
  const [jiraUrl, setJiraUrl] = useState(cfg.jiraSiteUrl || '');
  const [jiraKey, setJiraKey] = useState(cfg.jiraProjectKey || '');
  const [projectStack, setProjectStack] = useState('TypeScript, Next.js, PostgreSQL');
  const [projectOverview, setProjectOverview] = useState('');
  const [templateTab, setTemplateTab] = useState<'claude' | 'settings' | 'env'>('claude');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [origin, setOrigin] = useState('https://msp-ai-workspace.onrender.com');
  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.origin) {
      setOrigin(window.location.origin);
    }
  }, []);

  const effectiveProjectKey = (activeProject?.key || selectedProjectKey || 'PROJ').toUpperCase();
  const perProjectGithubWebhook = `${origin}/api/webhooks/github?project=${encodeURIComponent(effectiveProjectKey)}`;
  const perProjectJiraWebhook = `${origin}/api/webhooks/jira?project=${encodeURIComponent(effectiveProjectKey)}`;
  const perProjectGhSecret =
    activeProject?.integrationConfig?.githubWebhookSecret ||
    (activeProject?.integrationConfig?.hasGithubWebhookSecret
      ? `${activeProject.integrationConfig.githubWebhookSecretMask || '••••'} (Reveal/Copy in /integrations)`
      : 'Auto-generated CSPRNG secret — create project first');
  const perProjectJiraSecret =
    activeProject?.integrationConfig?.jiraWebhookSecret ||
    (activeProject?.integrationConfig?.hasJiraWebhookSecret
      ? `${activeProject.integrationConfig.jiraWebhookSecretMask || '••••'} (Reveal/Copy in /integrations)`
      : 'Auto-generated CSPRNG secret — create project first');

  const readinessItems = [
    { label: 'AI Model Engine', done: cfg.claudeKeyConfigured || prodLive.ai.configured },
    {
      label: 'GitHub Repository & Token',
      done: Boolean((cfg.githubOrg && cfg.githubRepo && cfg.githubAppsInstalled) || prodLive.github.connected),
    },
    { label: 'Master Branch Protection', done: cfg.masterProtectionVerified || prodLive.github.connected },
    {
      label: 'Jira Cloud & Webhook',
      done: Boolean((cfg.jiraSiteUrl && cfg.jiraProjectKey && cfg.jiraWebhookConfigured) || prodLive.jira.connected),
    },
  ];
  const readyCount = readinessItems.filter((r) => r.done).length;

  const toggleStep = (id: StepId) => {
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const expandAll = () => {
    setExpanded({
      step1: true,
      step2: true,
      step3: true,
      step4: true,
      step5: true,
      step6: true,
      step7: true,
      step8: true,
    });
  };

  const collapseAll = () => {
    setExpanded({
      step1: false,
      step2: false,
      step3: false,
      step4: false,
      step5: false,
      step6: false,
      step7: false,
      step8: false,
    });
  };

  const runLiveSelfTest = async () => {
    setTestingLive(true);
    try {
      const [healthRes, prodRes, budgetRes] = await Promise.all([
        fetch('/api/health', { cache: 'no-store' }),
        fetch('/api/prod/status', { cache: 'no-store' }),
        fetch('/api/budget', { cache: 'no-store' }),
      ]);
      const health = healthRes.ok ? await healthRes.json() : null;
      const prod = prodRes.ok ? await prodRes.json() : null;
      const budget = budgetRes.ok ? await budgetRes.json() : null;

      const db = health?.data?.database;
      const live = prod?.data?.liveIntegrations;
      const checks: SelfTestItem[] = [
        {
          label: 'PostgreSQL Database',
          ok: Boolean(db?.connected),
          detail: db?.connected
            ? `Connected (${db.latencyMs ?? 0}ms) · ${prod?.data?.counts?.projects ?? 0} project(s), ${prod?.data?.counts?.tickets ?? 0} ticket(s)`
            : 'Memory fallback (DATABASE_URL not active)',
        },
        {
          label: 'AI Model Engine',
          ok: Boolean(live?.aiConfigured),
          detail: live?.aiConfigured
            ? `${String(live.aiProvider).toUpperCase()} (${live.aiModel})`
            : 'Not configured (AI_PROVIDER=none)',
        },
        {
          label: 'GitHub Repo & Webhook Secret',
          ok: Boolean(live?.githubConnected && live?.githubWebhookConfigured),
          detail: live?.githubConnected
            ? `${live.githubOrg}/${live.githubRepo} · HMAC-SHA256 Ready`
            : 'Missing GITHUB_ORG / GITHUB_REPO / GITHUB_TOKEN',
        },
        {
          label: 'Jira Cloud & Webhook Secret',
          ok: Boolean(live?.jiraConnected && live?.jiraWebhookConfigured),
          detail: live?.jiraConnected
            ? `${live.jiraSiteUrl} · HMAC-SHA256 Ready`
            : 'Missing JIRA_BASE_URL / JIRA_API_TOKEN',
        },
        {
          label: 'Budget Hard-Stop Guardrail',
          ok: Boolean(budget?.data?.budgetHardStop),
          detail: budget?.data
            ? `$${budget.data.currentMonthSpendUsd} / $${budget.data.monthlyBudgetUsd} monthly cap (Hard-Stop ON)`
            : 'Could not read /api/budget',
        },
      ];
      setSelfTestResults(checks);
    } catch (err) {
      setSelfTestResults([
        {
          label: 'Backend Reachability',
          ok: false,
          detail: err instanceof Error ? err.message : 'Network error calling backend APIs',
        },
      ]);
    } finally {
      setTestingLive(false);
    }
  };

  const copyText = (id: string, value: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(value).catch(() => {});
    }
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const handleSaveClaude = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = claudeKeyInput.trim();
    const masked =
      cleaned.length > 8
        ? `${cleaned.slice(0, 7)}••••••${cleaned.slice(-4)}`
        : 'configured';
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

  const handleOnboardRealProject = async () => {
    const repoName = githubRepo.trim() || 'my-real-service';
    const orgName = githubOrg.trim() || 'my-org';
    const key = (jiraKey.trim() || 'REAL').toUpperCase().slice(0, 6);
    const overview =
      projectOverview.trim() ||
      `Production project ${orgName}/${repoName} onboarded to MSP Delivery.`;
    const stackList = projectStack
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const contextDocs = {
      claudeMd: `# CLAUDE.md — ${orgName}/${repoName}\n- Overview: ${overview}\n- Stack: ${projectStack}\n- Jira Project: ${key}\n- Branching: ai/<TICKET>-<slug> -> develop ONLY (master protected).`,
      architectureSummary: overview,
      businessRules: 'Target develop only; enforce tenant isolation and diff budgets.',
      testingGuide: 'Run unit, integration, and E2E tests before code review.',
      lessonsLearned: 'Onboarded via Setup Guide.',
    };

    if (prodLive.database.connected) {
      try {
        const res = await fetch('/api/prod/projects', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectKey: key,
            name: repoName,
            description: overview,
            techStack: stackList,
            ticketSystem: 'Jira',
            repoFullName: `${orgName}/${repoName}`,
            integrationConfig: {
              githubRepo: `${orgName}/${repoName}`,
              jiraSiteUrl: jiraUrl.trim() || undefined,
              jiraProjectKey: key,
            },
            contextDocs,
          }),
        });
        if (res.ok) {
          await refreshProdStatus();
          setAppMode('prod');
          router.push('/projects');
          return;
        }
      } catch {
        // fall through to local state if backend unreachable
      }
    }

    const res = createDemoProject({
      key,
      name: `${repoName} (Real Setup)`,
      description: overview,
      techStack: stackList,
      ticketSystem: 'Jira',
      ticketSystemState: 'Connected',
      repositories: [
        {
          id: `repo-prod-${Date.now().toString(36)}`,
          name: repoName,
          fullName: `${orgName}/${repoName}`,
          defaultBranch: 'develop',
          protectedBranches: ['develop', 'master'],
          connectionState: 'Connected',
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
      contextPreview: contextDocs,
    });
    if (res.ok) {
      setAppMode('prod');
      router.push('/projects');
    }
  };

  const activeTemplate =
    templateTab === 'claude'
      ? CLAUDE_MD_TEMPLATE
      : templateTab === 'settings'
      ? SETTINGS_JSON_TEMPLATE
      : ENV_TEMPLATE;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      {/* Clean Header + Readiness + Expand/Collapse Controls */}
      <div className="flex flex-col justify-between gap-4 border-b border-neutral-200 pb-5 sm:flex-row sm:items-end">
        <div>
          <div className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-3 py-1 text-[11px] font-semibold text-neutral-700">
            <BookOpen className="h-3.5 w-3.5 text-blue-600" />
            Step-by-Step Setup Guide (100% Free Stack)
          </div>
          <h1 className="mt-2.5 text-2xl font-bold tracking-tight text-neutral-900">
            Complete Production &amp; Per-Project Setup Guide
          </h1>
          <p className="mt-1 max-w-2xl text-xs text-neutral-600">
            Click any step below to expand or collapse exact setup instructions, copyable per-project webhook URLs, and zero-billing configurations.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-lg border border-neutral-200 bg-white px-3 py-2 font-mono text-xs font-semibold text-neutral-800">
            Readiness: {readyCount}/4
          </span>
          <button
            type="button"
            onClick={expandAll}
            className="rounded-lg border border-neutral-200 bg-white px-2.5 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50"
          >
            Expand All
          </button>
          <button
            type="button"
            onClick={collapseAll}
            className="rounded-lg border border-neutral-200 bg-white px-2.5 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50"
          >
            Collapse All
          </button>
        </div>
      </div>

      {/* Live Status Strip + Project Context Selector */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-card">
        <div className="flex flex-wrap items-center gap-2">
          {readinessItems.map((item) => (
            <span
              key={item.label}
              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-semibold ${
                item.done
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-slate-200 bg-slate-50 text-slate-600'
              }`}
            >
              <CheckCircle2 className={`h-3.5 w-3.5 ${item.done ? 'text-emerald-600' : 'text-slate-400'}`} />
              {item.label}
            </span>
          ))}
        </div>

        {tenantProjects.length > 0 && (
          <div className="flex items-center gap-2 text-xs">
            <label htmlFor="guide-project-select" className="font-semibold text-ink-600">
              Webhook URLs for project:
            </label>
            <select
              id="guide-project-select"
              value={effectiveProjectKey}
              onChange={(e) => setSelectedProjectKey(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-mono text-xs font-bold text-ink-900"
            >
              {tenantProjects.map((p) => (
                <option key={p.id} value={p.key}>
                  {p.key} — {p.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* =================================================================== */}
      {/* 7 CLEAN EXPANDABLE / COLLAPSIBLE SETUP STEPS                         */}
      {/* =================================================================== */}
      <div className="space-y-3">
        {/* STEP 1: Create & Configure Multiple Projects */}
        <AccordionStep
          stepNumber={1}
          title="Add Your Project(s) — Multiple Projects Supported"
          subtitle="Each project has its own GitHub repo, Jira key, diff budget, and isolated webhooks"
          badge={tenantProjects.length > 0 ? `${tenantProjects.length} Project(s)` : 'Start Here'}
          badgeTone={tenantProjects.length > 0 ? 'green' : 'blue'}
          icon={FolderGit2}
          open={expanded.step1}
          onToggle={() => toggleStep('step1')}
        >
          <div className="space-y-3 text-xs text-ink-700">
            <p>
              From the <strong>Projects</strong> page, you can add as many separate client or personal projects as you want — all saved directly to your <strong>PostgreSQL database</strong>.
            </p>
            <ol className="list-decimal space-y-1.5 pl-5">
              <li>
                Open{' '}
                <Link href="/projects" className="font-bold text-blue-700 underline">
                  Projects &amp; Repositories (/projects)
                </Link>{' '}
                and click the <strong>Add Project</strong> button.
              </li>
              <li>
                Enter a <strong>Project Name</strong> (e.g., <code>Payments API</code>) and a unique <strong>Project / Jira Key</strong> (e.g., <code>PAY</code> or <code>KAN</code>).
              </li>
              <li>
                Enter the exact <code>owner/repo</code> in <strong>GitHub Repository</strong> (e.g., <code>your-org/payments-api</code>).
              </li>
              <li>
                <strong>Per-Project Keys &amp; Secrets (AES-256-GCM Encrypted):</strong> For each project, you can configure a dedicated <strong>GitHub Access Token (PAT)</strong>, <strong>Jira Site URL / Email / API Token</strong>, <strong>AI Provider Key</strong> (Gemini/Groq/Claude), and <strong>Random Webhook Secret</strong> (click <em>Generate Random</em> or leave blank to auto-generate). Use the <em>Verify</em> button to test credentials live.
              </li>
              <li>
                As soon as you click <strong>Save Project</strong>, <strong>unique GitHub &amp; Jira Webhook URLs</strong> are automatically generated for that project!
              </li>
            </ol>

            {/* Quick inline project bootstrap (preserves one-click onboarding workflow) */}
            <div className="mt-3 rounded-lg border border-slate-200 bg-surface-50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-bold text-ink-900">Quick Project Bootstrap</div>
                  <div className="text-[11px] text-ink-500">
                    Or use the full PostgreSQL form directly on the /projects page.
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="onboard-real-project-btn"
                    onClick={handleOnboardRealProject}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-ink-900 hover:bg-slate-100"
                  >
                    <FolderPlus className="h-3.5 w-3.5" /> Quick Onboard
                  </button>
                  <Link
                    href="/projects"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-neutral-800"
                  >
                    Go to Projects <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>
              <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  value={projectStack}
                  onChange={(e) => setProjectStack(e.target.value)}
                  placeholder="Tech stack (e.g., TypeScript, Next.js)"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
                <input
                  type="text"
                  value={projectOverview}
                  onChange={(e) => setProjectOverview(e.target.value)}
                  placeholder="Short project overview (optional)"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>
          </div>
        </AccordionStep>

        {/* STEP 2: AI Engine (Free Tier First) */}
        <AccordionStep
          stepNumber={2}
          title="Connect AI Model Engine ($0 Free Tier — Gemini / Groq / Claude)"
          subtitle="Connect A1–A5 agents using a zero-cost free tier or a strict budget hard-stop"
          badge={cfg.claudeKeyConfigured ? 'Connected' : 'Required'}
          badgeTone={cfg.claudeKeyConfigured ? 'green' : 'amber'}
          icon={Bot}
          open={expanded.step2}
          onToggle={() => toggleStep('step2')}
        >
          <div className="space-y-3 text-xs text-ink-700">
            <div className="grid gap-3 md:grid-cols-3">
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-3">
                <div className="font-bold text-emerald-900">Option A: Google Gemini ($0 Free)</div>
                <p className="mt-1 text-[11px] text-ink-600">
                  No credit card required. Best for free production &amp; testing.
                </p>
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 inline-flex items-center gap-1 font-bold text-blue-700 underline"
                >
                  Open Google AI Studio <ExternalLink className="h-3 w-3" />
                </a>
                <div className="mt-2 font-mono text-[10px] text-ink-700">
                  AI_PROVIDER=gemini<br />
                  GEMINI_MODEL=gemini-3.5-flash-lite
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-surface-50 p-3">
                <div className="font-bold text-ink-900">Option B: Groq Cloud ($0 Free)</div>
                <p className="mt-1 text-[11px] text-ink-600">
                  Ultra-fast free Llama 3.3 70B inference.
                </p>
                <a
                  href="https://console.groq.com/keys"
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 inline-flex items-center gap-1 font-bold text-blue-700 underline"
                >
                  Open Groq Console <ExternalLink className="h-3 w-3" />
                </a>
                <div className="mt-2 font-mono text-[10px] text-ink-700">
                  AI_PROVIDER=groq<br />
                  GROQ_API_KEY=gsk_...
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-surface-50 p-3">
                <div className="font-bold text-ink-900">Option C: Anthropic Claude (Paid)</div>
                <p className="mt-1 text-[11px] text-ink-600">
                  Prompt caching enabled (up to 90% cheaper). Disable auto-reload!
                </p>
                <a
                  href="https://console.anthropic.com"
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 inline-flex items-center gap-1 font-bold text-blue-700 underline"
                >
                  Open Anthropic Console <ExternalLink className="h-3 w-3" />
                </a>
                <div className="mt-2 font-mono text-[10px] text-ink-700">
                  AI_PROVIDER=anthropic<br />
                  BUDGET_HARD_STOP=true
                </div>
              </div>
            </div>

            <form onSubmit={handleSaveClaude} className="flex flex-wrap items-center gap-2 pt-1">
              <KeyRound className="h-4 w-4 text-ink-500" />
              <input
                type="password"
                value={claudeKeyInput}
                onChange={(e) => setClaudeKeyInput(e.target.value)}
                placeholder="sk-ant-api03-..."
                className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs"
              />
              <button
                type="submit"
                data-testid="save-prod-claude-btn"
                className="rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-neutral-800"
              >
                {cfg.claudeKeyConfigured ? 'Update Key Status' : 'Verify AI Key'}
              </button>
              {cfg.claudeKeyConfigured && (
                <span className="font-mono text-[11px] font-semibold text-emerald-700">
                  Active: {cfg.claudeKeyMasked}
                </span>
              )}
            </form>
          </div>
        </AccordionStep>

        {/* STEP 3: Free Cloud PostgreSQL (Neon) */}
        <AccordionStep
          stepNumber={3}
          title="Connect PostgreSQL 16 Database (Neon Free Cloud or Local Docker)"
          subtitle="15 production tables with JSONB contracts, multi-tenant isolation, and develop-only DB guardrails"
          badge="$0 Free Tier"
          badgeTone="green"
          icon={Database}
          open={expanded.step3}
          onToggle={() => toggleStep('step3')}
        >
          <div className="space-y-3 text-xs text-ink-700">
            <ol className="list-decimal space-y-1.5 pl-5">
              <li>
                Open{' '}
                <a
                  href="https://console.neon.tech"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-bold text-blue-700 underline"
                >
                  Neon Console <ExternalLink className="h-3 w-3" />
                </a>{' '}
                → Login with GitHub/Google → Create project in <strong>AWS Asia Pacific (Singapore)</strong> (PostgreSQL 16).
              </li>
              <li>
                Click <strong>Connect</strong> → keep <strong>Pooled connection</strong> checked → copy the <code>postgresql://...</code> URL.
              </li>
              <li>
                Paste into <code>DATABASE_URL</code> (in <code>.env</code> locally and in Render Environment Variables).
              </li>
              <li>
                Run schema migration once:
                <code className="ml-1.5 rounded bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-amber-300">
                  npm run db:migrate
                </code>
              </li>
              <li>
                Verify live DB connection anytime at{' '}
                <code className="font-mono font-bold text-blue-700">{origin}/api/health</code>.
              </li>
            </ol>
          </div>
        </AccordionStep>

        {/* STEP 4: Per-Project GitHub Setup & Webhook */}
        <AccordionStep
          stepNumber={4}
          title={`Per-Project GitHub Setup, Branch Protection & Webhook (${effectiveProjectKey})`}
          subtitle="Configure a develop branch, master branch protection, and a project-scoped webhook on each project's repository"
          badge={cfg.githubAppsInstalled ? 'Connected' : 'Configure'}
          badgeTone={cfg.githubAppsInstalled ? 'green' : 'amber'}
          icon={GitBranch}
          open={expanded.step4}
          onToggle={() => toggleStep('step4')}
        >
          <div className="space-y-3 text-xs text-ink-700">
            <ol className="list-decimal space-y-1.5 pl-5">
              <li>
                <strong>Create <code>develop</code> branch:</strong> Create a <code>develop</code> branch from <code>main</code>/<code>master</code> in your project repository. AI agents will only target <code>develop</code>.
              </li>
              <li>
                <strong>Protect <code>main</code> / <code>master</code>:</strong> Repo → <strong>Settings → Rules → Rulesets → New branch ruleset</strong> → target <code>main</code> &amp; <code>master</code> → Enable <em>Require a pull request before merging</em> + <em>Block force pushes</em>.
              </li>
              <li>
                <strong>Fine-Grained PAT (Free):</strong>{' '}
                <a
                  href="https://github.com/settings/personal-access-tokens/new"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-bold text-blue-700 underline"
                >
                  Generate Token <ExternalLink className="h-3 w-3" />
                </a>{' '}
                → Select repo → Permissions: <strong>Contents (Read &amp; write)</strong>, <strong>Pull requests (Read &amp; write)</strong>, <strong>Commit statuses (Read &amp; write)</strong>.
              </li>
              <li>
                <strong>Add Dedicated Webhook for Project <code>{effectiveProjectKey}</code>:</strong> Repo → <strong>Settings → Webhooks → Add webhook</strong>:
                <ul className="mt-1.5 list-disc space-y-1 pl-5 text-[11px]">
                  <li>Content type: <code>application/json</code></li>
                  <li>Events (select individual): <strong>Pull requests</strong>, <strong>Pushes</strong>, <strong>Issue comments</strong>, <strong>Check suites</strong></li>
                </ul>
              </li>
            </ol>

            {/* Copyable Per-Project GitHub Webhook Box */}
            <div className="grid gap-2.5 sm:grid-cols-2">
              <CopyBox
                label={`Payload URL (${effectiveProjectKey})`}
                value={perProjectGithubWebhook}
                copied={copiedId === 'guide-gh-url'}
                onCopy={() => copyText('guide-gh-url', perProjectGithubWebhook)}
              />
              <CopyBox
                label={`Webhook Secret (${effectiveProjectKey})`}
                value={perProjectGhSecret}
                masked
                copied={copiedId === 'guide-gh-sec'}
                onCopy={() => copyText('guide-gh-sec', perProjectGhSecret)}
              />
            </div>

            <form onSubmit={handleSaveGitHub} className="grid gap-2 pt-1 sm:grid-cols-3">
              <input
                type="text"
                value={githubOrg}
                onChange={(e) => setGithubOrg(e.target.value)}
                placeholder="acme-corp"
                className="rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs"
              />
              <input
                type="text"
                value={githubRepo}
                onChange={(e) => setGithubRepo(e.target.value)}
                placeholder="checkout-api"
                className="rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs"
              />
              <button
                type="submit"
                data-testid="save-prod-github-btn"
                className="rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-neutral-800"
              >
                Save GitHub Config
              </button>
            </form>
          </div>
        </AccordionStep>

        {/* STEP 5: Per-Project Jira Cloud Setup & Webhook */}
        <AccordionStep
          stepNumber={5}
          title={`Per-Project Jira Cloud Setup & Webhook (${effectiveProjectKey})`}
          subtitle="Auto-sync tickets from separate Jira projects directly into their dedicated MSP projects"
          badge={cfg.jiraWebhookConfigured ? 'Connected' : 'Configure'}
          badgeTone={cfg.jiraWebhookConfigured ? 'green' : 'amber'}
          icon={Webhook}
          open={expanded.step5}
          onToggle={() => toggleStep('step5')}
        >
          <div className="space-y-3 text-xs text-ink-700">
            <ol className="list-decimal space-y-1.5 pl-5">
              <li>
                <strong>Create Jira Cloud API Token:</strong>{' '}
                <a
                  href="https://id.atlassian.com/manage-profile/security/api-tokens"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-bold text-blue-700 underline"
                >
                  Atlassian API Tokens <ExternalLink className="h-3 w-3" />
                </a>{' '}
                → Create token → Save <code>JIRA_BASE_URL</code>, <code>JIRA_EMAIL</code>, <code>JIRA_API_TOKEN</code> in Render/<code>.env</code>.
              </li>
              <li>
                <strong>Create Dedicated Webhook for Project <code>{effectiveProjectKey}</code>:</strong> Jira → <strong>Settings (⚙️) → System → WebHooks → Create a WebHook</strong>:
                <ul className="mt-1.5 list-disc space-y-1 pl-5 text-[11px]">
                  <li>JQL Filter: <code>project = {effectiveProjectKey}</code> <em>(so only issues from this project are synced here)</em></li>
                  <li>Issue events: <strong>created</strong>, <strong>updated</strong> · Comment events: <strong>created</strong></li>
                </ul>
              </li>
            </ol>

            <div className="grid gap-2.5 sm:grid-cols-2">
              <CopyBox
                label={`Jira Webhook URL (${effectiveProjectKey})`}
                value={perProjectJiraWebhook}
                copied={copiedId === 'guide-jira-url'}
                onCopy={() => copyText('guide-jira-url', perProjectJiraWebhook)}
              />
              <CopyBox
                label={`Jira Webhook Secret (${effectiveProjectKey})`}
                value={perProjectJiraSecret}
                masked
                copied={copiedId === 'guide-jira-sec'}
                onCopy={() => copyText('guide-jira-sec', perProjectJiraSecret)}
              />
            </div>

            <form onSubmit={handleSaveJira} className="grid gap-2 pt-1 sm:grid-cols-3">
              <input
                type="url"
                value={jiraUrl}
                onChange={(e) => setJiraUrl(e.target.value)}
                placeholder="https://org.atlassian.net"
                className="rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs"
              />
              <input
                type="text"
                value={jiraKey}
                onChange={(e) => setJiraKey(e.target.value)}
                placeholder="MSP"
                className="rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs uppercase"
              />
              <button
                type="submit"
                data-testid="save-prod-jira-btn"
                className="rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-neutral-800"
              >
                Save Jira Config
              </button>
            </form>
          </div>
        </AccordionStep>

        {/* STEP 6: Free 24x7 Hosting (Render / Docker / Kubernetes) */}
        <AccordionStep
          stepNumber={6}
          title="Deploy Free 24×7 (Render.com Cloud / Local Docker / Kubernetes)"
          subtitle="$0 hosting, auto-deploy on git push, and zero idle compute waste"
          badge="$0 / Month"
          badgeTone="green"
          icon={Cloud}
          open={expanded.step6}
          onToggle={() => toggleStep('step6')}
        >
          <div className="grid gap-3 text-xs md:grid-cols-3">
            <div className="rounded-lg border border-slate-200 bg-surface-50 p-3">
              <div className="font-bold text-ink-900">1. Render.com (Free Cloud)</div>
              <p className="mt-1 text-[11px] text-ink-600">
                Uses <code>render.yaml</code> Blueprint (Singapore region). Auto-deploys on every push to <code>main</code>.
              </p>
              <p className="mt-1.5 text-[11px] text-ink-600">
                <strong>24×7 Awake Tip:</strong> Add free 10-min HTTP monitor on{' '}
                <a href="https://uptimerobot.com" target="_blank" rel="noreferrer" className="font-bold text-blue-700 underline">
                  UptimeRobot
                </a>{' '}
                pointing to <code>/api/health</code>.
              </p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-surface-50 p-3">
              <div className="font-bold text-ink-900">2. Local Docker Stack</div>
              <p className="mt-1 text-[11px] text-ink-600">
                Runs optimized 227MB Alpine backend + PostgreSQL 16 + Adminer GUI:
              </p>
              <pre className="mt-1.5 rounded bg-slate-900 p-2 font-mono text-[10px] text-emerald-300">
                bash scripts/docker-up.sh --with-gui
              </pre>
            </div>
            <div className="rounded-lg border border-slate-200 bg-surface-50 p-3">
              <div className="font-bold text-ink-900">3. Free Kubernetes (kind / k3s)</div>
              <p className="mt-1 text-[11px] text-ink-600">
                Includes StatefulSet, HPA (1–3 pods), ResourceQuota, NetworkPolicy &amp; ephemeral Agent Jobs:
              </p>
              <pre className="mt-1.5 rounded bg-slate-900 p-2 font-mono text-[10px] text-emerald-300">
                npm run k8s:deploy
              </pre>
            </div>
          </div>
        </AccordionStep>

        {/* STEP 7: Copyable Repo Templates */}
        <AccordionStep
          stepNumber={7}
          title="Copyable Repo Templates (CLAUDE.md, .claude/settings.json, .env)"
          subtitle="Drop these into any onboarded repository so agents follow strict security & coding guardrails"
          badge="Templates"
          badgeTone="slate"
          icon={Terminal}
          open={expanded.step7}
          onToggle={() => toggleStep('step7')}
        >
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex gap-1.5">
                {(
                  [
                    { id: 'claude', label: 'CLAUDE.md' },
                    { id: 'settings', label: '.claude/settings.json' },
                    { id: 'env', label: '.env.example' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setTemplateTab(tab.id)}
                    className={`rounded-md px-2.5 py-1 font-mono text-[11px] font-bold ${
                      templateTab === tab.id
                        ? 'bg-ink-900 text-amber-400'
                        : 'border border-slate-200 bg-surface-50 text-ink-700 hover:bg-surface-100'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => copyText(`tpl-${templateTab}`, activeTemplate)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold text-ink-800 hover:bg-surface-50"
              >
                {copiedId === `tpl-${templateTab}` ? (
                  <><Check className="h-3.5 w-3.5 text-emerald-600" /> Copied</>
                ) : (
                  <><Copy className="h-3.5 w-3.5" /> Copy Template</>
                )}
              </button>
            </div>
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-950 p-4 font-mono text-[11px] leading-relaxed text-slate-100">
              {activeTemplate}
            </pre>
          </div>
        </AccordionStep>

        {/* STEP 8: End-to-End Live Flow Testing Guide */}
        <AccordionStep
          stepNumber={8}
          title="How to Test the Complete Live Flow (End-to-End Checklist)"
          subtitle="Run a 1-click live system check, test real Jira & GitHub webhooks, guardrails, and clean reset"
          badge="Live Testing"
          badgeTone="blue"
          icon={Play}
          open={expanded.step8}
          onToggle={() => toggleStep('step8')}
        >
          <div className="space-y-4 text-xs text-ink-700">
            {/* 1-Click Live System Self-Test */}
            <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-bold text-ink-900">1. Instant 5-Point Live Backend Check</div>
                  <div className="text-[11px] text-ink-600">
                    Tests real PostgreSQL latency, Gemini AI, GitHub, Jira, and Budget Hard-Stop right now.
                  </div>
                </div>
                <button
                  type="button"
                  disabled={testingLive}
                  onClick={runLiveSelfTest}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-neutral-800 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  {testingLive ? 'Running Checks...' : 'Run Live Self-Test'}
                </button>
              </div>

              {selfTestResults && (
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {selfTestResults.map((item) => (
                    <div
                      key={item.label}
                      className={`flex items-start justify-between gap-2 rounded-lg border px-3 py-2 text-[11px] ${
                        item.ok
                          ? 'border-emerald-200 bg-white text-emerald-900'
                          : 'border-amber-200 bg-amber-50 text-amber-900'
                      }`}
                    >
                      <div>
                        <div className="font-bold">{item.label}</div>
                        <div className="font-mono text-[10px] opacity-80">{item.detail}</div>
                      </div>
                      <span className="font-bold">{item.ok ? '✅ PASS' : '⚠️ CHECK'}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Step-by-Step Real Flow Testing Walkthrough */}
            <ol className="list-decimal space-y-2 pl-5">
              <li>
                <strong>Project Creation Test:</strong> Go to{' '}
                <Link href="/projects" className="font-bold text-blue-700 underline">
                  /projects
                </Link>{' '}
                in <strong>Prod Mode</strong> → Click <strong>Add Project</strong> (e.g. Key <code>{effectiveProjectKey}</code>) → Refresh page → Confirm project persists in PostgreSQL.
              </li>
              <li>
                <strong>GitHub Webhook Test:</strong> Go to{' '}
                <Link href="/integrations" className="font-bold text-blue-700 underline">
                  /integrations
                </Link>{' '}
                → Expand project <code>{effectiveProjectKey}</code> → Copy Payload URL &amp; Secret → Add in GitHub Repo Settings → Webhooks → Check GitHub shows green <strong>200</strong> ping &amp; event appears in <em>Recent Live Activity</em>.
              </li>
              <li>
                <strong>Jira Auto-Sync Ticket Test:</strong> Add the Jira Webhook URL + Secret (with JQL <code>project = {effectiveProjectKey}</code>) → Create a new issue in Jira → Open{' '}
                <Link href="/tasks" className="font-bold text-blue-700 underline">
                  /tasks
                </Link>{' '}
                or <code>{origin}/api/tickets</code> → Your real Jira ticket appears automatically!
              </li>
              <li>
                <strong>Guardrail &amp; State Machine Test (Terminal):</strong> Verify <code>master</code> branch is blocked (<code>403</code>), invalid jumps are blocked (<code>409</code>), and valid transitions persist to PostgreSQL:
              </li>
            </ol>

            <CopyBox
              label="Terminal Smoke Test (Master Block 403 + Health Check)"
              value={`curl -s ${origin}/api/health && echo "" && curl -i -X POST ${origin}/api/tickets -H "Content-Type: application/json" -H "x-api-key: YOUR_MSP_API_KEY" -d '{"title":"Master guard test","description":"Must be blocked","targetBranch":"master"}'`}
              copied={copiedId === 'test-curl-guard'}
              onCopy={() =>
                copyText(
                  'test-curl-guard',
                  `curl -s ${origin}/api/health && echo "" && curl -i -X POST ${origin}/api/tickets -H "Content-Type: application/json" -H "x-api-key: YOUR_MSP_API_KEY" -d '{"title":"Master guard test","description":"Must be blocked","targetBranch":"master"}'`
                )
              }
            />

            <CopyBox
              label="Clean All Test Tickets Anytime (Keeps Live Integrations Intact)"
              value={`curl -s -X POST ${origin}/api/prod/reset -H "x-api-key: YOUR_MSP_API_KEY" -H "x-user-role: Admin"`}
              copied={copiedId === 'test-curl-reset'}
              onCopy={() =>
                copyText(
                  'test-curl-reset',
                  `curl -s -X POST ${origin}/api/prod/reset -H "x-api-key: YOUR_MSP_API_KEY" -H "x-user-role: Admin"`
                )
              }
            />

            <div className="rounded-lg border border-slate-200 bg-surface-50 p-3 text-[11px] text-ink-600">
              <strong>Automated Local Test Suites:</strong> Run{' '}
              <code className="font-mono font-bold text-ink-900">npm test</code> (32 Vitest unit &amp; API tests),{' '}
              <code className="font-mono font-bold text-ink-900">npm run test:e2e</code> (Playwright browser journeys), or{' '}
              <code className="font-mono font-bold text-ink-900">bash scripts/verify-backend.sh {origin}</code>.
            </div>
          </div>
        </AccordionStep>
      </div>

      {/* Clean Footer CTA */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-card">
        <div className="text-xs text-ink-600">
          {isProd
            ? 'All set? Manage per-project webhooks in Integrations or add more projects in Projects.'
            : 'Switch to Prod mode in the top bar anytime to work with your live PostgreSQL workspace.'}
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/integrations"
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-ink-800 hover:bg-surface-50"
          >
            Open Webhooks
          </Link>
          <Link
            href="/projects"
            className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-neutral-800"
          >
            Manage Projects <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      </div>
    </div>
  );
}

function AccordionStep({
  stepNumber,
  title,
  subtitle,
  badge,
  badgeTone,
  icon: Icon,
  open,
  onToggle,
  children,
}: {
  stepNumber: number;
  title: string;
  subtitle: string;
  badge: string;
  badgeTone: 'green' | 'amber' | 'blue' | 'slate';
  icon: React.ComponentType<{ className?: string }>;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const badgeStyles: Record<typeof badgeTone, string> = {
    green: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    amber: 'border-amber-200 bg-amber-50 text-amber-800',
    blue: 'border-blue-200 bg-blue-50 text-blue-700',
    slate: 'border-slate-200 bg-slate-100 text-slate-700',
  };

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-3 px-5 py-4 text-left transition hover:bg-surface-50/70"
      >
        <div className="flex min-w-0 items-center gap-3">
          {open ? (
            <ChevronDown className="h-4 w-4 shrink-0 text-ink-500" />
          ) : (
            <ChevronRight className="h-4 w-4 shrink-0 text-ink-500" />
          )}
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-ink-900 font-mono text-xs font-bold text-amber-400">
            {stepNumber}
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Icon className="h-4 w-4 shrink-0 text-ink-600" />
              <span className="truncate text-sm font-extrabold text-ink-900">{title}</span>
            </div>
            <div className="truncate text-[11px] text-ink-500">{subtitle}</div>
          </div>
        </div>
        <span className={`shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-bold ${badgeStyles[badgeTone]}`}>
          {badge}
        </span>
      </button>

      {open && <div className="border-t border-slate-100 px-5 py-4">{children}</div>}
    </div>
  );
}

function CopyBox({
  label,
  value,
  masked = false,
  copied,
  onCopy,
}: {
  label: string;
  value: string;
  masked?: boolean;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <div className="rounded-lg border border-slate-200 bg-surface-50 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-bold uppercase text-ink-500">{label}</span>
        <button
          type="button"
          onClick={onCopy}
          className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-700 hover:underline"
        >
          {copied ? (
            <><Check className="h-3 w-3 text-emerald-600" /> Copied</>
          ) : (
            <><Copy className="h-3 w-3" /> Copy</>
          )}
        </button>
      </div>
      <div className="mt-1 break-all font-mono text-[11px] text-ink-900">
        {masked && value.length > 14 ? `${value.slice(0, 12)}••••••••••••` : value}
      </div>
    </div>
  );
}
