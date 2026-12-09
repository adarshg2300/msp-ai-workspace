import React from 'react';

export default function Loading() {
  return (
    <div className="mx-auto max-w-6xl animate-pulse space-y-6">
      <div className="space-y-2 border-b border-neutral-200 pb-6">
        <div className="h-5 w-32 rounded-full bg-neutral-200" />
        <div className="h-7 w-72 rounded-lg bg-neutral-200" />
        <div className="h-4 w-96 max-w-full rounded bg-neutral-100" />
      </div>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {[1, 2, 3, 4].map((n) => (
          <div key={n} className="h-24 rounded-xl border border-neutral-200 bg-white p-4">
            <div className="h-3 w-20 rounded bg-neutral-100" />
            <div className="mt-3 h-7 w-12 rounded bg-neutral-200" />
          </div>
        ))}
      </div>
      <div className="h-64 rounded-xl border border-neutral-200 bg-white" />
    </div>
  );
}
