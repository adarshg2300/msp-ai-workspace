'use client';

import React, { useState } from 'react';
import { HelpCircle } from 'lucide-react';
import { GLOSSARY_TOOLTIPS } from '@/lib/constants/agents';

export function GlossaryTooltip({
  topicKey,
  label,
}: {
  topicKey: keyof typeof GLOSSARY_TOOLTIPS;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const entry = GLOSSARY_TOOLTIPS[topicKey];
  if (!entry) return null;

  return (
    <span className="relative inline-flex items-center">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        aria-label={entry.question}
        className="inline-flex items-center gap-1 rounded text-xs font-medium text-ink-500 hover:text-ink-900 focus:outline-none focus:ring-2 focus:ring-amber-400"
      >
        {label && <span>{label}</span>}
        <HelpCircle className="h-3.5 w-3.5 text-ink-400 hover:text-amber-600" />
      </button>
      {open && (
        <div
          role="tooltip"
          className="absolute bottom-full left-1/2 z-50 mb-2 w-72 -translate-x-1/2 rounded-lg border border-slate-200 bg-white p-3 text-left shadow-elevated"
        >
          <div className="text-xs font-semibold text-ink-900">{entry.question}</div>
          <p className="mt-1 text-xs leading-relaxed text-ink-600">{entry.answer}</p>
        </div>
      )}
    </span>
  );
}
