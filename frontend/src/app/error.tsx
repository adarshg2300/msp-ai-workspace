'use client';

import React, { useEffect } from 'react';
import Link from 'next/link';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { AppinventivLogo } from '@/components/shared/AppinventivBrand';

export default function RouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('MSP Route Error Boundary:', error);
  }, [error]);

  return (
    <div className="mx-auto max-w-lg rounded-2xl border border-rose-200 bg-white p-8 text-center shadow-sm">
      <div className="mb-4 flex justify-center">
        <AppinventivLogo variant="dark" height={22} />
      </div>
      <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-rose-50 text-rose-600">
        <AlertTriangle className="h-5 w-5" />
      </div>
      <h1 className="mt-4 text-base font-bold text-neutral-900">Something went wrong</h1>
      <p className="mt-1.5 text-xs text-neutral-600">
        {error.message || 'An unexpected client error occurred while rendering this view.'}
      </p>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={reset}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#0092FF] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0077DB]"
        >
          <RotateCcw className="h-3.5 w-3.5" /> Try Again
        </button>
        <Link
          href="/dashboard"
          className="rounded-lg border border-neutral-300 bg-white px-4 py-2 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
        >
          Back to Overview
        </Link>
      </div>
    </div>
  );
}
