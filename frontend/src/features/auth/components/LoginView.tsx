'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowRight,
  Eye,
  EyeOff,
  GitBranch,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
  Workflow,
} from 'lucide-react';
import type { AppMode, UserRole } from '@/domain/models/types';
import { useWorkspace } from '@/hooks/useWorkspace';
import {
  AppinventivIcon,
  AppinventivLogo,
  setStoredAuthUser,
} from '@/components/shared/AppinventivBrand';
import { cn } from '@/lib/utils/format';

const PIPELINE_HIGHLIGHTS = [
  { id: 'A1', label: 'Spec & Analysis', desc: 'Jira + repo context' },
  { id: 'A2', label: 'Implementation', desc: 'Feature branch & PR/MR' },
  { id: 'A3', label: 'Automated QA', desc: 'Tests before review' },
  { id: 'A4', label: 'Code Review', desc: 'Read-only diff review' },
  { id: 'A5', label: 'Merge Gate', desc: 'Merges to develop only' },
];

const ROLES: { value: UserRole; label: string }[] = [
  { value: 'Admin', label: 'Workspace Admin' },
  { value: 'Tech Lead', label: 'Tech Lead' },
  { value: 'Developer', label: 'Developer' },
  { value: 'QA', label: 'QA Engineer' },
  { value: 'Viewer', label: 'Viewer' },
];

function deriveDisplayName(email: string): string {
  const local = email.split('@')[0] || 'Engineering';
  return local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function LoginView() {
  const router = useRouter();
  const { state, setAppMode, setRole } = useWorkspace();

  const [email, setEmail] = useState('engineering@appinventiv.com');
  const [password, setPassword] = useState('••••••••••••');
  const [showPassword, setShowPassword] = useState(false);
  const [selectedMode, setSelectedMode] = useState<AppMode>(state.appMode);
  const [selectedRole, setSelectedRole] = useState<UserRole>(state.currentUserRole);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const completeSignIn = (targetEmail: string, targetName?: string) => {
    setSubmitting(true);
    setError(null);
    const normalizedEmail = targetEmail.trim() || 'engineering@appinventiv.com';
    setStoredAuthUser({
      name: targetName || deriveDisplayName(normalizedEmail),
      email: normalizedEmail,
      role: selectedRole,
      signedInAt: new Date().toISOString(),
    });
    if (selectedRole !== state.currentUserRole) {
      setRole(selectedRole);
    }
    if (selectedMode !== state.appMode) {
      setAppMode(selectedMode);
    }
    router.push('/dashboard');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !email.includes('@')) {
      setError('Please enter a valid work email address.');
      return;
    }
    completeSignIn(email);
  };

  return (
    <div
      data-testid="appinventiv-login-page"
      className="flex min-h-screen flex-col bg-[#F5F8FC] text-neutral-900 lg:flex-row"
    >
      <div className="h-[2px] w-full bg-[#0092FF] lg:hidden" />

      {/* Left Brand Showcase Panel */}
      <section className="relative hidden flex-col justify-between overflow-hidden bg-[#07162E] p-10 text-white lg:flex lg:w-[54%] xl:w-[56%] xl:p-14">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage:
              'radial-gradient(circle at 18% 18%, rgba(0, 146, 255, 0.24), transparent 46%), radial-gradient(circle at 88% 82%, rgba(56, 189, 248, 0.12), transparent 44%), linear-gradient(rgba(255,255,255,0.025) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.025) 1px, transparent 1px)',
            backgroundSize: '100% 100%, 100% 100%, 40px 40px, 40px 40px',
          }}
        />

        {/* Top Brand Row */}
        <div className="relative z-10 flex items-center gap-3.5">
          <AppinventivLogo variant="light" height={30} />
          <span className="h-5 w-px bg-white/15" />
          <span className="text-xs font-medium tracking-wide text-slate-300">
            MSP Workspace
          </span>
        </div>

        {/* Center Pitch & Pipeline Overview */}
        <div className="relative z-10 my-auto max-w-xl py-10">
          <h1 className="text-3xl font-bold leading-tight tracking-tight text-white xl:text-4xl">
            From Jira ticket to verified code in{' '}
            <span className="text-[#38BDF8]">develop</span>.
          </h1>

          <p className="mt-4 text-sm leading-relaxed text-slate-300">
            Automate requirement analysis, implementation, testing, and code review across your
            GitHub and GitLab repositories with deterministic merge checks and human release control.
          </p>

          {/* 5-Stage Pipeline Strip */}
          <div className="mt-8 rounded-xl border border-white/10 bg-white/[0.04] p-4">
            <div className="flex items-center justify-between text-[11px] font-medium text-slate-300">
              <span className="inline-flex items-center gap-1.5">
                <Workflow className="h-3.5 w-3.5 text-[#0092FF]" />
                Delivery Pipeline
              </span>
              <span className="font-mono text-[10px] text-slate-400">
                A1 → A2 → CI → A3 → A4 → A5
              </span>
            </div>
            <div className="mt-3 grid grid-cols-5 gap-2">
              {PIPELINE_HIGHLIGHTS.map((stage) => (
                <div
                  key={stage.id}
                  className="rounded-lg border border-white/10 bg-[#0B2545]/70 p-2.5"
                >
                  <div className="font-mono text-[11px] font-bold text-[#38BDF8]">
                    {stage.id}
                  </div>
                  <div className="mt-1 text-[11px] font-semibold leading-tight text-white">
                    {stage.label}
                  </div>
                  <div className="mt-1 text-[10px] leading-snug text-slate-400">
                    {stage.desc}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-4 text-xs text-slate-300">
            <span className="inline-flex items-center gap-1.5">
              <GitBranch className="h-3.5 w-3.5 text-[#38BDF8]" />
              GitHub &amp; GitLab
            </span>
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
              Protected master branch
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Lock className="h-3.5 w-3.5 text-[#38BDF8]" />
              Encrypted credentials
            </span>
          </div>
        </div>

        {/* Bottom Copyright */}
        <div className="relative z-10 flex items-center justify-between border-t border-white/10 pt-5 text-xs text-slate-400">
          <span>© {new Date().getFullYear()} Appinventiv</span>
          <span className="text-[11px] text-slate-500">Multi-Agent Delivery Console</span>
        </div>
      </section>

      {/* Right Sign-In Column */}
      <main className="flex flex-1 flex-col items-center justify-center px-5 py-10 sm:px-10">
        <div className="w-full max-w-md">
          {/* Mobile Brand Header */}
          <div className="mb-8 flex flex-col items-center text-center lg:hidden">
            <AppinventivLogo variant="dark" height={32} />
            <span className="mt-1.5 text-xs font-medium text-neutral-500">
              MSP Workspace
            </span>
          </div>

          {/* Sign-In Card */}
          <div className="rounded-2xl border border-neutral-200 bg-white p-7 shadow-card sm:p-8">
            <div className="flex items-center gap-3">
              <AppinventivIcon size={40} className="rounded-xl p-1" />
              <div>
                <h2 className="text-lg font-bold tracking-tight text-neutral-900">
                  Sign in
                </h2>
                <p className="text-xs text-neutral-500">
                  Access your MSP Workspace console
                </p>
              </div>
            </div>

            {error && (
              <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
              <div>
                <label
                  htmlFor="login-email"
                  className="block text-xs font-medium text-neutral-700"
                >
                  Work email
                </label>
                <div className="relative mt-1.5">
                  <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
                  <input
                    id="login-email"
                    data-testid="login-email-input"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@appinventiv.com"
                    className="w-full rounded-lg border border-neutral-300 bg-white py-2.5 pl-9 pr-3 text-xs text-neutral-900 transition focus:border-[#0092FF] focus:outline-none focus:ring-2 focus:ring-[#0092FF]/20"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="login-password"
                  className="block text-xs font-medium text-neutral-700"
                >
                  Password
                </label>
                <div className="relative mt-1.5">
                  <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
                  <input
                    id="login-password"
                    data-testid="login-password-input"
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter password"
                    className="w-full rounded-lg border border-neutral-300 bg-white py-2.5 pl-9 pr-10 text-xs text-neutral-900 transition focus:border-[#0092FF] focus:outline-none focus:ring-2 focus:ring-[#0092FF]/20"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-neutral-400 hover:text-neutral-700"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block text-[11px] font-medium text-neutral-600">
                    Mode
                  </label>
                  <div className="mt-1.5 grid grid-cols-2 rounded-lg border border-neutral-200 bg-neutral-100 p-0.5 text-[11px] font-semibold">
                    <button
                      type="button"
                      onClick={() => setSelectedMode('demo')}
                      className={cn(
                        'rounded-md py-1.5 transition',
                        selectedMode === 'demo'
                          ? 'bg-white text-neutral-900 shadow-sm'
                          : 'text-neutral-500 hover:text-neutral-800'
                      )}
                    >
                      Demo
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedMode('prod')}
                      className={cn(
                        'rounded-md py-1.5 transition',
                        selectedMode === 'prod'
                          ? 'bg-[#0092FF] text-white shadow-sm'
                          : 'text-neutral-500 hover:text-neutral-800'
                      )}
                    >
                      Prod
                    </button>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="login-role"
                    className="block text-[11px] font-medium text-neutral-600"
                  >
                    Role
                  </label>
                  <select
                    id="login-role"
                    value={selectedRole}
                    onChange={(e) => setSelectedRole(e.target.value as UserRole)}
                    className="mt-1.5 w-full rounded-lg border border-neutral-200 bg-neutral-50 px-2.5 py-2 text-[11px] font-semibold text-neutral-800 focus:border-[#0092FF] focus:outline-none focus:ring-2 focus:ring-[#0092FF]/20"
                  >
                    {ROLES.map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <button
                type="submit"
                data-testid="login-submit-btn"
                disabled={submitting}
                className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#0092FF] px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:bg-[#0077DB] disabled:opacity-60"
              >
                <span>{submitting ? 'Signing in...' : 'Sign in'}</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </form>

            <div className="relative my-5">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-neutral-200" />
              </div>
              <div className="relative flex justify-center text-[11px]">
                <span className="bg-white px-2.5 text-neutral-400">or</span>
              </div>
            </div>

            <button
              type="button"
              data-testid="login-sso-btn"
              onClick={() => completeSignIn('engineering@appinventiv.com', 'Appinventiv Team')}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-neutral-200 bg-white px-4 py-2.5 text-xs font-semibold text-neutral-800 transition hover:bg-neutral-50"
            >
              <AppinventivIcon size={18} className="rounded p-0.5 ring-neutral-200 shadow-none" />
              <span>Continue with SSO</span>
            </button>

            <div className="mt-5 flex justify-end border-t border-neutral-100 pt-4 text-[11px]">
              <Link href="/dashboard" className="font-medium text-neutral-500 hover:text-[#0077DB]">
                Go to dashboard →
              </Link>
            </div>
          </div>

          <p className="mt-6 text-center text-[11px] text-neutral-400">
            © {new Date().getFullYear()} Appinventiv
          </p>
        </div>
      </main>
    </div>
  );
}
