'use client';

import React, { useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ArrowRight } from 'lucide-react';
import { AppinventivIcon, AppinventivLogo } from '@/components/shared/AppinventivBrand';

const KNOWN_ROUTES = [
  '/login',
  '/dashboard',
  '/workflow',
  '/projects',
  '/tasks',
  '/agents',
  '/approvals',
  '/integrations',
  '/guide',
  '/audit',
];

export default function NotFoundPage() {
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    if (!pathname) return;
    const decoded = decodeURIComponent(pathname).trim().replace(/\/+$/, '').toLowerCase();
    const matched = KNOWN_ROUTES.find(
      (route) => decoded === route || decoded === `${route}s` || decoded.startsWith(`${route}/`)
    );
    if (matched && decoded !== pathname) {
      router.replace(matched);
      return;
    }
    if (decoded === '/settings' || decoded === '/analytics') {
      router.replace('/dashboard');
    }
  }, [pathname, router]);

  return (
    <div className="mx-auto flex max-w-lg flex-col items-center justify-center rounded-2xl border border-neutral-200 bg-white px-6 py-14 text-center shadow-sm">
      <AppinventivIcon size={48} className="rounded-2xl p-1.5" />
      <div className="mt-3">
        <AppinventivLogo variant="dark" height={20} />
      </div>
      <h1 className="mt-4 text-lg font-bold text-neutral-900">Page not found</h1>
      <p className="mt-1.5 text-xs text-neutral-500">
        The URL <code className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-neutral-800">{pathname || '/'}</code>{' '}
        does not match an active route (check for extra spaces or typos).
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
        <Link
          href="/workflow"
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#0092FF] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0077DB]"
        >
          Open Live Pipeline <ArrowRight className="h-3.5 w-3.5" />
        </Link>
        <Link
          href="/dashboard"
          className="rounded-lg border border-neutral-200 bg-white px-4 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50"
        >
          Go to Overview
        </Link>
        <Link
          href="/guide"
          className="rounded-lg border border-neutral-200 bg-white px-4 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50"
        >
          Setup Guide
        </Link>
      </div>
    </div>
  );
}
