'use client';

import React from 'react';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body className="flex min-h-screen items-center justify-center bg-[#FAFAFA] p-6 font-sans text-neutral-900">
        <div className="w-full max-w-md rounded-2xl border border-neutral-200 bg-white p-8 text-center shadow-sm">
          <h1 className="text-lg font-bold">Application Error</h1>
          <p className="mt-2 text-xs text-neutral-600">
            {error.message || 'A root-level error interrupted rendering.'}
          </p>
          <button
            type="button"
            onClick={reset}
            className="mt-5 rounded-lg bg-neutral-900 px-4 py-2 text-xs font-semibold text-white hover:bg-neutral-800"
          >
            Reload Workspace
          </button>
        </div>
      </body>
    </html>
  );
}
