'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowRight,
  Bot,
  CheckCircle2,
  Eye,
  EyeOff,
  GitBranch,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
  Sparkles,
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
  { id: 'A1', label: 'Spec & Analysis', desc: 'Reads Jira + CLAUDE.md' },
  { id: 'A2', label: 'Code & Unit Tests', desc: 'Isolated ai/* branch PR' },
  { id: 'A3', label: 'Independent QA', desc: 'Runs before review' },
  { id: 'A4', label: 'Code Review', desc: 'Fresh read-only audit' },
  { id: 'A5', label: '9-Gate Merge', desc: 'Merges to develop only' },
];

const ROLES: { value: UserRole; label: string }[] = [
  { value: 'Admin', label: 'Workspace Admin' },
  { value: 'Tech Lead', label: 'Tech Lead' },
  { value: 'Developer', label: 'Software Engineer' },
  { value: 'QA', label: 'QA Engineer' },
  { value: 'Viewer', label: 'Stakeholder (Viewer)' },
];

function deriveDisplayName(email: string): string {
  const local = email.split('@')[0] || 'Appinventiv Engineer';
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
      {/* Signature Top Appinventiv Accent Bar (Mobile) */}
      <div className="h-1 w-full bg-gradient-to-r from-[#0092FF] via-[#0077DB] to-[#00C2FF] lg:hidden" />

      {/* Left Enterprise Brand Showcase Panel */}
      <section className="relative hidden flex-col justify-between overflow-hidden bg-[#07162E] p-10 text-white lg:flex lg:w-[54%] xl:w-[56%] xl:p-14">
        {/* Ambient Appinventiv Blue Glow + Subtle Engineering Grid */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage:
              'radial-gradient(circle at 18% 18%, rgba(0, 146, 255, 0.28), transparent 46%), radial-gradient(circle at 88% 82%, rgba(0, 194, 255, 0.16), transparent 44%), linear-gradient(rgba(255,255,255,0.03) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.03) 1px, transparent 1px)',
            backgroundSize: '100% 100%, 100% 100%, 40px 40px, 40px 40px',
          }}
        />

        {/* Watermark Icon in Corner */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-16 -right-12 opacity-[0.06]"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/brand/appinventiv-icon.png"
            alt=""
            className="h-80 w-80 rounded-[3rem] object-contain"
          />
        </div>

        {/* Top Brand Row */}
        <div className="relative z-10 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <AppinventivLogo variant="light" height={34} />
            <span className="h-6 w-px bg-white/15" />
            <span className="rounded-full border border-[#0092FF]/40 bg-[#0092FF]/15 px-3 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-[#93CFFD]">
              MSP AI WORKSPACE
            </span>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-emerald-500/10 px-3 py-1 text-[11px] font-semibold text-emerald-300">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            Enterprise v2.0
          </span>
        </div>

        {/* Center Hero Pitch + 5-Agent Banner Card */}
        <div className="relative z-10 my-auto max-w-xl py-10">
          <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3.5 py-1.5 text-xs font-medium text-[#BFE2FE] backdrop-blur-sm">
            <Sparkles className="h-3.5 w-3.5 text-[#0092FF]" />
            <span>An Appinventiv AI Engineering Product</span>
          </div>

          <h1 className="mt-5 text-3xl font-extrabold leading-tight tracking-tight text-white xl:text-4xl">
            From Development Ticket to{' '}
            <span className="bg-gradient-to-r from-[#60B4FA] via-[#0092FF] to-[#38BDF8] bg-clip-text text-transparent">
              Verified Code
            </span>{' '}
            — Automatically.
          </h1>

          <p className="mt-4 text-sm leading-relaxed text-slate-300">
            Appinventiv&apos;s multi-agent software delivery platform orchestrates five independent
            AI agents from Jira intake to tested, code-reviewed Pull Requests merged safely into{' '}
            <code className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-xs text-[#93CFFD]">
              develop
            </code>
            .
          </p>

          {/* 5-Agent Visual Strip */}
          <div className="mt-8 rounded-2xl border border-white/10 bg-white/[0.04] p-4 backdrop-blur-md">
            <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
              <span className="inline-flex items-center gap-1.5">
                <Workflow className="h-3.5 w-3.5 text-[#0092FF]" />
                Deterministic 5-Agent SDLC Pipeline
              </span>
              <span className="font-mono text-[10px] text-[#60B4FA]">A1 → A2 → CI → A3 → A4 → A5</span>
            </div>
            <div className="mt-3 grid grid-cols-5 gap-2">
              {PIPELINE_HIGHLIGHTS.map((agent) => (
                <div
                  key={agent.id}
                  className="rounded-xl border border-white/10 bg-[#0B2545]/75 p-2.5 transition hover:border-[#0092FF]/50"
                >
                  <div className="font-mono text-[11px] font-extrabold text-[#0092FF]">
                    {agent.id}
                  </div>
                  <div className="mt-1 text-[11px] font-semibold leading-tight text-white">
                    {agent.label}
                  </div>
                  <div className="mt-1 text-[10px] leading-snug text-slate-400">
                    {agent.desc}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Enterprise Guardrails */}
          <div className="mt-6 grid grid-cols-3 gap-3 text-xs">
            <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5 text-slate-200">
              <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
              <span className="text-[11px] font-medium">master Protected</span>
            </div>
            <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5 text-slate-200">
              <Lock className="h-4 w-4 shrink-0 text-[#0092FF]" />
              <span className="text-[11px] font-medium">AES-256-GCM Vault</span>
            </div>
            <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5 text-slate-200">
              <Bot className="h-4 w-4 shrink-0 text-[#60B4FA]" />
              <span className="text-[11px] font-medium">Fresh Agent Context</span>
            </div>
          </div>
        </div>

        {/* Bottom Footer of Showcase */}
        <div className="relative z-10 flex items-center justify-between border-t border-white/10 pt-5 text-xs text-slate-400">
          <div className="flex items-center gap-2.5">
            <AppinventivIcon size={26} className="rounded-lg p-0.5 ring-white/20" />
            <span>Engineered by Appinventiv Technologies</span>
          </div>
          <span className="font-mono text-[11px] text-slate-400">SOC2-Ready · Zero Bot Push to main</span>
        </div>
      </section>

      {/* Right Sign-In Column */}
      <main className="flex flex-1 flex-col items-center justify-center px-5 py-10 sm:px-10">
        <div className="w-full max-w-md">
          {/* Mobile Brand Header */}
          <div className="mb-8 flex flex-col items-center text-center lg:hidden">
            <AppinventivLogo variant="dark" height={34} />
            <span className="mt-2 rounded-full border border-[#0092FF]/25 bg-[#EFF8FF] px-3 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-[#0077DB]">
              MSP AI WORKSPACE
            </span>
          </div>

          {/* Crisp Enterprise Login Card */}
          <div className="rounded-2xl border border-neutral-200/90 bg-white p-7 shadow-elevated sm:p-8">
            <div className="flex items-center justify-between">
              <AppinventivIcon size={46} className="rounded-2xl p-1.5 ring-[#0092FF]/25" />
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#0092FF]/20 bg-[#EFF8FF] px-2.5 py-1 text-[11px] font-semibold text-[#0077DB]">
                <GitBranch className="h-3 w-3" />
                Appinventiv Product
              </span>
            </div>

            <div className="mt-5">
              <h2 className="text-xl font-extrabold tracking-tight text-neutral-900">
                Sign in to MSP AI Workspace
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-neutral-500">
                Authenticate with your Appinventiv workspace credentials or launch directly into the multi-agent delivery console.
              </p>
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
                  className="block text-xs font-semibold text-neutral-700"
                >
                  Work Email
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
                    className="w-full rounded-xl border border-neutral-300 bg-white py-2.5 pl-9 pr-3 text-xs font-medium text-neutral-900 transition focus:border-[#0092FF] focus:outline-none focus:ring-2 focus:ring-[#0092FF]/20"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="login-password"
                    className="block text-xs font-semibold text-neutral-700"
                  >
                    Password / Access Token
                  </label>
                  <span className="text-[11px] font-medium text-[#0077DB]">SSO Enabled</span>
                </div>
                <div className="relative mt-1.5">
                  <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
                  <input
                    id="login-password"
                    data-testid="login-password-input"
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter workspace password"
                    className="w-full rounded-xl border border-neutral-300 bg-white py-2.5 pl-9 pr-10 text-xs font-medium text-neutral-900 transition focus:border-[#0092FF] focus:outline-none focus:ring-2 focus:ring-[#0092FF]/20"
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

              {/* Workspace Mode & Role Row */}
              <div className="grid grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block text-[11px] font-semibold text-neutral-600">
                    Environment
                  </label>
                  <div className="mt-1.5 grid grid-cols-2 rounded-xl border border-neutral-200 bg-neutral-100 p-0.5 text-[11px] font-semibold">
                    <button
                      type="button"
                      onClick={() => setSelectedMode('demo')}
                      className={cn(
                        'rounded-lg py-1.5 transition',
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
                        'rounded-lg py-1.5 transition',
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
                    className="block text-[11px] font-semibold text-neutral-600"
                  >
                    Workspace Role
                  </label>
                  <select
                    id="login-role"
                    value={selectedRole}
                    onChange={(e) => setSelectedRole(e.target.value as UserRole)}
                    className="mt-1.5 w-full rounded-xl border border-neutral-200 bg-neutral-50 px-2.5 py-2 text-[11px] font-semibold text-neutral-800 focus:border-[#0092FF] focus:outline-none focus:ring-2 focus:ring-[#0092FF]/20"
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
                className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#0092FF] px-4 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-[#0077DB] disabled:opacity-60"
              >
                <span>{submitting ? 'Entering Workspace...' : 'Sign In to Workspace'}</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </form>

            <div className="relative my-5">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-neutral-200" />
              </div>
              <div className="relative flex justify-center text-[11px]">
                <span className="bg-white px-2.5 font-medium text-neutral-400">
                  Instant Enterprise Access
                </span>
              </div>
            </div>

            <button
              type="button"
              data-testid="login-sso-btn"
              onClick={() => completeSignIn('engineering@appinventiv.com', 'Appinventiv Engineer')}
              className="inline-flex w-full items-center justify-center gap-2.5 rounded-xl border border-neutral-200 bg-neutral-50 px-4 py-2.5 text-xs font-semibold text-neutral-800 transition hover:border-[#0092FF]/40 hover:bg-[#EFF8FF] hover:text-[#07162E]"
            >
              <AppinventivIcon size={20} className="rounded-md p-0.5 ring-neutral-200" />
              <span>Continue with Appinventiv SSO</span>
            </button>

            <div className="mt-5 flex items-center justify-between border-t border-neutral-100 pt-4 text-[11px] text-neutral-500">
              <span className="inline-flex items-center gap-1 text-emerald-700">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Zero-Trust Pipeline
              </span>
              <Link href="/dashboard" className="font-semibold text-[#0077DB] hover:underline">
                Skip to Overview →
              </Link>
            </div>
          </div>

          <p className="mt-6 text-center text-[11px] text-neutral-400">
            © {new Date().getFullYear()} Appinventiv Technologies. All rights reserved.
          </p>
        </div>
      </main>
    </div>
  );
}
