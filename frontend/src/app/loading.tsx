import React from 'react';

export default function Loading() {
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex items-center gap-3 rounded-2xl border border-[#0092FF]/20 bg-white px-5 py-4 shadow-sm">
        <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-white p-1.5 shadow-sm ring-1 ring-[#0092FF]/20">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/brand/appinventiv-icon.png"
            alt="Appinventiv"
            className="h-full w-full animate-pulse object-contain"
          />
        </span>
        <div>
          <div className="text-xs font-bold tracking-tight text-[#07162E]">
            Loading Appinventiv MSP AI Workspace...
          </div>
          <div className="text-[11px] text-neutral-500">
            Syncing multi-agent pipeline state and workspace telemetry
          </div>
        </div>
      </div>

      <div className="animate-pulse space-y-6">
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
    </div>
  );
}
