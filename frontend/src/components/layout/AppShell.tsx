'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Activity,
  BookOpen,
  Bot,
  Building2,
  CheckSquare,
  FolderGit2,
  HelpCircle,
  LayoutDashboard,
  ListTodo,
  LogOut,
  Menu,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Webhook,
  Workflow,
  X,
} from 'lucide-react';
import { useWorkspace } from '@/hooks/useWorkspace';
import { cn } from '@/lib/utils/format';
import {
  AppinventivFooter,
  AppinventivIcon,
  AppinventivLogo,
  clearStoredAuthUser,
  getStoredAuthUser,
  type WorkspaceAuthUser,
} from '@/components/shared/AppinventivBrand';
import { ErrorBoundary } from '@/components/shared/ErrorBoundary';
import { HowItWorksModal } from '@/components/shared/HowItWorksModal';
import { EventLevelBadge } from '@/components/shared/StatusBadges';
import { TaskTrackerDrawer } from '@/components/tasks/TaskTrackerDrawer';
import { TaskExecutionPopup } from '@/components/tasks/TaskExecutionPopup';
import { ClarificationModal } from '@/components/tasks/ClarificationModal';

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const {
    state,
    prodLive,
    tenantTickets,
    tenantProjects,
    tenantApprovals,
    toasts,
    dismissToast,
    setAppMode,
    setActiveTenant,
    resetDemoWorkspace,
    refreshProdStatus,
  } = useWorkspace();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [howItWorksOpen, setHowItWorksOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [authUser, setAuthUser] = useState<WorkspaceAuthUser | null>(null);

  useEffect(() => {
    setAuthUser(getStoredAuthUser());
  }, [pathname]);

  const handleSignOut = () => {
    clearStoredAuthUser();
    setAuthUser(null);
    router.push('/login');
  };

  const pendingApprovalsCount = tenantApprovals.filter((a) => a.status === 'Pending').length;
  const activeWorkflowsCount = tenantTickets.filter(
    (t) =>
      t.aiEligible &&
      !['MERGED_TO_DEVELOP', 'STOPPED', 'REJECTED', 'NEW'].includes(t.state)
  ).length;

  const isProd = state.appMode === 'prod';
  const prodStepsDone = [
    state.prodConfig.claudeKeyConfigured || prodLive.ai.configured,
    Boolean((state.prodConfig.githubOrg && state.prodConfig.githubRepo) || prodLive.github.connected),
    Boolean((state.prodConfig.jiraSiteUrl && state.prodConfig.jiraProjectKey) || prodLive.jira.connected),
    state.prodConfig.masterProtectionVerified || prodLive.database.connected,
  ].filter(Boolean).length;

  const navItems = [
    { href: '/dashboard', label: 'Overview', icon: LayoutDashboard },
    {
      href: '/workflow',
      label: 'Live Pipeline',
      icon: Workflow,
      badge: activeWorkflowsCount > 0 ? activeWorkflowsCount : undefined,
    },
    { href: '/projects', label: 'Projects', icon: FolderGit2, badge: tenantProjects.length > 0 ? tenantProjects.length : undefined },
    { href: '/tasks', label: 'Tasks', icon: ListTodo, badge: tenantTickets.length > 0 ? tenantTickets.length : undefined },
    { href: '/agents', label: '5 Agents', icon: Bot },
    {
      href: '/approvals',
      label: 'Approvals',
      icon: CheckSquare,
      badge: pendingApprovalsCount > 0 ? pendingApprovalsCount : undefined,
      highlightBadge: pendingApprovalsCount > 0,
    },
    { href: '/integrations', label: 'Webhooks', icon: Webhook },
    { href: '/guide', label: 'Setup Guide', icon: BookOpen },
    { href: '/audit', label: 'Audit Log', icon: Activity },
  ];

  const handleModeSwitch = (mode: 'demo' | 'prod') => {
    setAppMode(mode);
    if (
      mode === 'prod' &&
      !prodLive.database.connected &&
      prodStepsDone < 4 &&
      pathname !== '/guide'
    ) {
      router.push('/guide');
    }
  };

  const handleRefreshLive = async () => {
    setRefreshing(true);
    try {
      await refreshProdStatus();
    } finally {
      setRefreshing(false);
    }
  };

  const appVersion = prodLive.build?.version || process.env.NEXT_PUBLIC_APP_VERSION || '2.1.1';
  const buildShortCommit = prodLive.build?.shortCommit || null;
  const buildCommit = prodLive.build?.commit || null;
  const buildBranch = prodLive.build?.branch || null;
  const buildStartedAt = prodLive.build?.startedAt || null;
  const buildTitle = [
    `MSP AI Workspace v${appVersion}`,
    buildCommit ? `Commit: ${buildCommit}` : 'Commit: local',
    buildBranch ? `Branch: ${buildBranch}` : null,
    buildStartedAt ? `Deployed: ${new Date(buildStartedAt).toLocaleString()}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="min-h-screen bg-[#FAFAFA] text-neutral-900">
      {/* Appinventiv Signature Top Accent Strip */}
      <div className="h-[3px] w-full bg-gradient-to-r from-[#07162E] via-[#0092FF] to-[#38BDF8]" />

      {/* Subtle, Honest Mode Context Bar */}
      <div
        data-testid="demo-mode-banner"
        className={cn(
          'border-b px-4 py-1.5 text-xs transition-colors',
          isProd
            ? prodLive.database.connected || prodStepsDone >= 4
              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
              : 'border-blue-200 bg-blue-50/80 text-blue-950'
            : 'border-neutral-200 bg-white text-neutral-600'
        )}
      >
        <div className="mx-auto flex max-w-[1480px] flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wide',
                isProd
                  ? prodLive.database.connected || prodStepsDone >= 4
                    ? 'bg-emerald-600 text-white'
                    : 'bg-[#0092FF] text-white'
                  : 'bg-neutral-100 text-neutral-800 border border-neutral-200'
              )}
            >
              <span className={cn('h-1.5 w-1.5 rounded-full', isProd ? 'bg-white' : 'bg-emerald-500')} />
              {isProd
                ? prodLive.database.connected || prodStepsDone >= 4
                  ? 'PRODUCTION LIVE'
                  : 'PROD SETUP'
                : 'DEMO MODE'}
            </span>
            {isProd ? (
              prodLive.database.connected ? (
                <span className="text-emerald-900">
                  PostgreSQL Live ({prodLive.database.latencyMs ?? 0}ms)
                  {prodLive.ai.configured ? ` · ${prodLive.ai.provider.toUpperCase()} (${prodLive.ai.model})` : ''}
                  {prodLive.github.connected ? ` · GitHub (${prodLive.github.org}/${prodLive.github.repo})` : ''}
                  {prodLive.jira.connected ? ' · Jira Connected' : ''}.{' '}
                  <Link href="/integrations" className="font-semibold underline hover:text-emerald-700">
                    View Webhooks
                  </Link>
                </span>
              ) : (
                <span className="text-blue-900">
                  Production workspace ({prodStepsDone}/4 connected).{' '}
                  <Link href="/guide" className="font-semibold underline hover:text-blue-700">
                    Configure Live Connections
                  </Link>
                </span>
              )
            ) : (
              <span>
                Local interactive simulation — step through A1–A5 without external keys.
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span
              data-testid="app-version-badge"
              title={buildTitle}
              className="inline-flex items-center gap-1 rounded-full border border-neutral-200/90 bg-white/90 px-2 py-0.5 font-mono text-[10px] font-semibold text-neutral-700 shadow-sm"
            >
              <span>v{appVersion}</span>
              {buildShortCommit ? (
                <>
                  <span className="text-neutral-300">·</span>
                  <span className="text-[#0077DB]">#{buildShortCommit}</span>
                </>
              ) : null}
            </span>
            <button
              type="button"
              onClick={() => setHowItWorksOpen(true)}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900"
            >
              <HelpCircle className="h-3.5 w-3.5" />
              {isProd ? 'Architecture' : 'Quick Tour'}
            </button>
            {isProd ? (
              <button
                type="button"
                onClick={handleRefreshLive}
                disabled={refreshing}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
              >
                <RefreshCw className={cn('h-3 w-3', refreshing && 'animate-spin')} />
                Refresh Live
              </button>
            ) : (
              <button
                type="button"
                onClick={resetDemoWorkspace}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900"
              >
                <RotateCcw className="h-3 w-3" />
                Reset
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Main Application Container */}
      <div className="mx-auto flex max-w-[1480px]">
        {/* Crisp Left Sidebar */}
        <aside className="hidden w-64 shrink-0 flex-col border-r border-neutral-200/80 bg-white lg:flex">
          <Link
            href="/dashboard"
            data-testid="sidebar-brand-logo"
            className="group flex flex-col items-start justify-center gap-1 border-b border-neutral-100 px-5 py-4 transition hover:bg-[#F7FBFF]"
          >
            <AppinventivLogo variant="dark" height={26} />
            <div className="mt-1 flex w-full items-center justify-between gap-1.5">
              <span className="flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-[#0092FF]" />
                <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-neutral-500 group-hover:text-[#0077DB]">
                  MSP AI WORKSPACE
                </span>
              </span>
              <span
                title={buildTitle}
                className="rounded border border-neutral-200 bg-neutral-50 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-neutral-600"
              >
                v{appVersion}
              </span>
            </div>
          </Link>

          <nav aria-label="Primary Navigation" className="flex-1 space-y-0.5 p-3">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive =
                pathname === item.href || (item.href !== '/dashboard' && pathname?.startsWith(item.href));
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={cn(
                    'flex items-center justify-between rounded-lg px-3 py-2 text-[13px] font-medium transition-colors',
                    isActive
                      ? 'bg-[#07162E] text-white shadow-sm'
                      : 'text-neutral-600 hover:bg-[#EFF8FF]/70 hover:text-[#07162E]'
                  )}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Icon
                      className={cn(
                        'h-4 w-4 shrink-0',
                        isActive ? 'text-[#38BDF8]' : 'text-neutral-400'
                      )}
                    />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.badge !== undefined && (
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold',
                        isActive
                          ? 'bg-[#0092FF]/25 text-[#BFE2FE]'
                          : item.highlightBadge
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-neutral-100 text-neutral-600'
                      )}
                    >
                      {item.badge}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>

          {/* Subtle Branch Guardrail Footnote */}
          <div className="mx-3 mb-2 rounded-xl border border-[#0092FF]/15 bg-[#F5FAFF] p-3 text-[11px] text-neutral-600">
            <div className="flex items-center gap-1.5 font-semibold text-[#07162E]">
              <ShieldCheck className="h-3.5 w-3.5 text-[#0092FF]" />
              Branch Rule Active
            </div>
            <p className="mt-1 leading-relaxed">
              Agents merge to <code className="font-mono font-semibold text-neutral-900">develop</code> only.{' '}
              <code className="font-mono font-semibold text-rose-700">master</code> is always human-approved.
            </p>
          </div>

          {/* Signed-in Account Footer */}
          <div className="border-t border-neutral-100 p-3">
            <div className="flex items-center justify-between gap-2 rounded-xl border border-neutral-200/80 bg-neutral-50/70 px-2.5 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <AppinventivIcon size={28} className="rounded-lg p-1" />
                <div className="min-w-0">
                  <div className="truncate text-[11px] font-bold text-neutral-900">
                    {authUser?.name || 'Engineering Team'}
                  </div>
                  <div className="truncate text-[10px] text-neutral-500">
                    {authUser?.email || 'engineering@appinventiv.com'}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={handleSignOut}
                title="Sign out"
                aria-label="Sign out"
                className="rounded-lg p-1.5 text-neutral-400 transition hover:bg-white hover:text-[#0077DB]"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </aside>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="fixed inset-0 z-50 flex lg:hidden">
            <div className="fixed inset-0 bg-neutral-900/40" onClick={() => setMobileMenuOpen(false)} />
            <aside className="relative z-10 flex w-72 max-w-[85vw] flex-col bg-white shadow-xl">
              <div className="flex h-16 items-center justify-between border-b border-neutral-200 px-4">
                <div className="flex flex-col">
                  <AppinventivLogo variant="dark" height={22} />
                  <span className="mt-0.5 font-mono text-[9px] font-bold uppercase tracking-wider text-neutral-500">
                    MSP Workspace · v{appVersion}
                    {buildShortCommit ? ` · #${buildShortCommit}` : ''}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Close navigation menu"
                  className="rounded-lg p-1 text-neutral-500 hover:bg-neutral-100"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <nav className="flex-1 space-y-0.5 overflow-y-auto p-3">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const isActive =
                    pathname === item.href || (item.href !== '/dashboard' && pathname?.startsWith(item.href));
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => setMobileMenuOpen(false)}
                      className={cn(
                        'flex items-center justify-between rounded-lg px-3 py-2 text-xs font-medium',
                        isActive ? 'bg-[#07162E] text-white' : 'text-neutral-600 hover:bg-[#EFF8FF]'
                      )}
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon className={cn('h-4 w-4', isActive ? 'text-[#38BDF8]' : 'text-neutral-400')} />
                        {item.label}
                      </span>
                    </Link>
                  );
                })}
              </nav>
              <div className="border-t border-neutral-100 p-3">
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    handleSignOut();
                  }}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs font-semibold text-neutral-700 hover:bg-[#EFF8FF] hover:text-[#07162E]"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>Sign out</span>
                </button>
              </div>
            </aside>
          </div>
        )}

        {/* Right Main Content Column */}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Clean Top Bar with Demo | Prod Toggle */}
          <header className="sticky top-0 z-30 flex min-h-16 flex-wrap items-center justify-between gap-3 border-b border-neutral-200/80 bg-white/95 px-4 py-2.5 backdrop-blur-sm lg:px-8">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Open navigation menu"
                className="rounded-lg border border-neutral-200 p-2 text-neutral-700 hover:bg-neutral-100 lg:hidden"
              >
                <Menu className="h-4 w-4" />
              </button>

              <Link href="/dashboard" className="flex items-center gap-2 lg:hidden">
                <AppinventivIcon size={28} className="rounded-lg p-1" />
              </Link>

              {/* Client Selector (Demo) vs Clean Organization Label (Prod) */}
              {isProd ? (
                <div className="inline-flex items-center gap-2 rounded-lg border border-[#0092FF]/25 bg-[#EFF8FF] px-3 py-1.5 text-xs font-semibold text-[#07162E]">
                  <Building2 className="h-3.5 w-3.5 text-[#0092FF]" />
                  <span>{state.prodConfig.githubOrg || 'Production Workspace'}</span>
                </div>
              ) : (
                <div className="flex items-center gap-1.5">
                  <Building2 className="h-4 w-4 text-neutral-400" />
                  <label htmlFor="tenant-switcher" className="sr-only">
                    Select Client Workspace
                  </label>
                  <select
                    id="tenant-switcher"
                    data-testid="tenant-switcher"
                    value={state.activeTenantId}
                    onChange={(e) => setActiveTenant(e.target.value)}
                    className="rounded-lg border border-neutral-200 bg-neutral-50 px-2.5 py-1.5 text-xs font-semibold text-neutral-900 hover:border-neutral-300"
                  >
                    {state.tenants.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
              {/* Prominent Demo | Prod Mode Toggle */}
              <div
                role="group"
                aria-label="Workspace Environment Mode"
                className="inline-flex items-center rounded-lg border border-neutral-200 bg-neutral-100 p-0.5 text-xs"
              >
                <button
                  type="button"
                  data-testid="mode-toggle-demo"
                  onClick={() => handleModeSwitch('demo')}
                  className={cn(
                    'rounded-md px-3 py-1 font-semibold transition-all',
                    !isProd
                      ? 'bg-white text-neutral-900 shadow-sm'
                      : 'text-neutral-500 hover:text-neutral-800'
                  )}
                >
                  Demo
                </button>
                <button
                  type="button"
                  data-testid="mode-toggle-prod"
                  onClick={() => handleModeSwitch('prod')}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition-all',
                    isProd
                      ? 'bg-[#0092FF] text-white shadow-sm'
                      : 'text-neutral-500 hover:text-neutral-800'
                  )}
                >
                  <span>Prod</span>
                  <span
                    className={cn(
                      'rounded px-1 font-mono text-[9px]',
                      isProd ? 'bg-white/20 text-white' : 'bg-neutral-200 text-neutral-600'
                    )}
                  >
                    {prodStepsDone}/4
                  </span>
                </button>
              </div>

              <Link
                href="/tasks/new"
                data-testid="header-create-task-btn"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#07162E] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#0077DB]"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>New Task</span>
              </Link>

              <Link
                href="/login"
                title="Appinventiv Sign In / Switch Workspace Account"
                className="hidden items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-neutral-700 transition hover:border-[#0092FF]/40 hover:bg-[#EFF8FF] hover:text-[#07162E] sm:inline-flex"
              >
                <AppinventivIcon size={18} className="rounded p-0.5 ring-neutral-200" />
                <span>{authUser ? authUser.role : 'Sign In'}</span>
              </Link>
            </div>
          </header>

          {/* Main Workspace Area */}
          <main className="flex-1 px-4 py-6 sm:px-6 lg:px-8">
            <ErrorBoundary>{children}</ErrorBoundary>
          </main>

          {/* Global Appinventiv Enterprise Footer */}
          <AppinventivFooter
            version={appVersion}
            shortCommit={buildShortCommit}
            commit={buildCommit}
            branch={buildBranch}
            startedAt={buildStartedAt}
          />
        </div>
      </div>

      {/* Quick Tour Modal */}
      <HowItWorksModal open={howItWorksOpen} onClose={() => setHowItWorksOpen(false)} />

      {/* Global Human Task Detail & Live Tracking Side UI */}
      <TaskTrackerDrawer />

      {/* Global Floating Task Created & Auto-Run Progress Popup */}
      <TaskExecutionPopup />

      {/* Global Auto-Opening Human Clarification Popup (NEEDS_INFO) */}
      <ClarificationModal />

      {/* Clean Toast Notifications */}
      <div
        aria-live="polite"
        className="pointer-events-none fixed bottom-5 right-5 z-50 flex w-full max-w-sm flex-col gap-2 px-4 sm:px-0"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            data-testid="toast-notification"
            className={cn(
              'pointer-events-auto rounded-xl border border-l-4 bg-white p-3.5 shadow-xl ring-1 ring-black/5',
              toast.level === 'SUCCESS'
                ? 'border-emerald-200 border-l-emerald-500'
                : toast.level === 'ERROR' || toast.level === 'BLOCKED'
                ? 'border-rose-200 border-l-rose-500'
                : toast.level === 'WARNING'
                ? 'border-amber-200 border-l-amber-500'
                : 'border-neutral-200 border-l-blue-500'
            )}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <EventLevelBadge level={toast.level} />
                <span className="text-xs font-bold text-neutral-900">{toast.title}</span>
              </div>
              <button
                type="button"
                onClick={() => dismissToast(toast.id)}
                aria-label="Dismiss notification"
                className="rounded p-0.5 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-neutral-600">{toast.message}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
