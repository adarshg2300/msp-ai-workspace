'use client';

import React from 'react';
import Link from 'next/link';
import type { UserRole } from '@/domain/models/types';
import { cn } from '@/lib/utils/format';

export const AUTH_STORAGE_KEY = 'msp_appinventiv_auth_user_v1';

export interface WorkspaceAuthUser {
  name: string;
  email: string;
  role: UserRole;
  signedInAt: string;
}

export function getStoredAuthUser(): WorkspaceAuthUser | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WorkspaceAuthUser>;
    if (!parsed.email || !parsed.name) return null;
    return {
      name: parsed.name,
      email: parsed.email,
      role: (parsed.role as UserRole) || 'Admin',
      signedInAt: parsed.signedInAt || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function setStoredAuthUser(user: WorkspaceAuthUser): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(user));
  } catch {
    // Ignore storage quota / private mode issues
  }
}

export function clearStoredAuthUser(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    // Ignore storage issues
  }
}

export function AppinventivLogo({
  variant = 'dark',
  className,
  height = 28,
}: {
  /** 'dark' = dark wordmark for light surfaces; 'light' = white wordmark for dark surfaces; 'pill' = original wordmark inside crisp white pill */
  variant?: 'dark' | 'light' | 'pill';
  className?: string;
  height?: number;
}) {
  const src =
    variant === 'light'
      ? '/brand/appinventiv-logo-white.png'
      : '/brand/appinventiv-logo.png';

  if (variant === 'pill') {
    return (
      <span
        className={cn(
          'inline-flex items-center rounded-lg bg-white px-2.5 py-1.5 shadow-sm ring-1 ring-black/5',
          className
        )}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/brand/appinventiv-logo.png"
          alt="Appinventiv"
          style={{ height }}
          className="w-auto select-none object-contain"
        />
      </span>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt="Appinventiv"
      style={{ height }}
      className={cn('w-auto select-none object-contain', className)}
    />
  );
}

export function AppinventivIcon({
  size = 32,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <span
      style={{ width: size, height: size }}
      className={cn(
        'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white p-1 shadow-sm ring-1 ring-[#0092FF]/20',
        className
      )}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/brand/appinventiv-icon.png"
        alt="Appinventiv Mark"
        className="h-full w-full select-none object-contain"
      />
    </span>
  );
}

export function AppinventivFooter() {
  return (
    <footer
      data-testid="appinventiv-footer"
      className="mt-10 border-t border-neutral-200/80 bg-white/95 px-4 py-4 sm:px-6 lg:px-8"
    >
      <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-3 md:flex-row md:items-center">
        <div className="flex flex-wrap items-center gap-2.5">
          <AppinventivLogo variant="dark" height={20} />
          <span className="hidden h-4 w-px bg-neutral-200 sm:inline-block" />
          <span className="text-[11px] font-semibold text-neutral-700">
            MSP AI Workspace
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-medium text-neutral-500">
          <Link href="/dashboard" className="transition hover:text-[#0092FF]">
            Overview
          </Link>
          <Link href="/workflow" className="transition hover:text-[#0092FF]">
            Live Pipeline
          </Link>
          <Link href="/agents" className="transition hover:text-[#0092FF]">
            5 Agents
          </Link>
          <Link href="/guide" className="transition hover:text-[#0092FF]">
            Setup Guide
          </Link>
          <Link href="/api-docs" className="transition hover:text-[#0092FF]">
            API Docs
          </Link>
          <Link href="/login" className="transition hover:text-[#0092FF]">
            Sign In
          </Link>
        </div>

        <div className="flex items-center gap-2 whitespace-nowrap text-[11px] text-neutral-400">
          <AppinventivIcon size={18} className="rounded-md p-0.5 ring-neutral-200" />
          <span>© {new Date().getFullYear()} Appinventiv Technologies</span>
        </div>
      </div>
    </footer>
  );
}
