'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, GitBranch, Lock, Search } from 'lucide-react';

export interface BranchDropdownOption {
  name: string;
  protected: boolean;
}

const DEFAULT_BRANCH_PRESETS: BranchDropdownOption[] = [
  { name: 'main', protected: true },
  { name: 'master', protected: true },
  { name: 'develop', protected: false },
  { name: 'dev', protected: false },
  { name: 'staging', protected: false },
];

interface BranchSelectComboboxProps {
  value: string;
  onChange: (nextValue: string) => void;
  branches: BranchDropdownOption[];
  variant: 'protected' | 'working';
  protectedBranchName?: string;
  placeholder?: string;
  hasLiveBranches?: boolean;
  loading?: boolean;
  autoOpenTrigger?: number;
  size?: 'sm' | 'md';
  required?: boolean;
  dataTestId?: string;
}

/**
 * Interactive branch selector dropdown that always displays the full list of fetched
 * repository branches (never hidden by browser <datalist> prefix-filtering), supports
 * quick search & custom branch entry, and auto-opens when live branches finish loading.
 */
export function BranchSelectCombobox({
  value,
  onChange,
  branches,
  variant,
  protectedBranchName,
  placeholder,
  hasLiveBranches = false,
  loading = false,
  autoOpenTrigger = 0,
  size = 'sm',
  required = false,
  dataTestId,
}: BranchSelectComboboxProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const lastTriggerRef = useRef<number>(autoOpenTrigger);

  // Auto-open the branch list when a fresh branch fetch completes
  useEffect(() => {
    if (autoOpenTrigger > 0 && autoOpenTrigger !== lastTriggerRef.current) {
      lastTriggerRef.current = autoOpenTrigger;
      setQuery('');
      setOpen(true);
    }
  }, [autoOpenTrigger]);

  // Close on click outside or Escape
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  // Focus search input gently when opened if there are several options
  useEffect(() => {
    if (open && searchInputRef.current) {
      searchInputRef.current.focus();
    }
  }, [open]);

  const options = useMemo(() => {
    const source = branches.length > 0 ? branches : DEFAULT_BRANCH_PRESETS;
    const seen = new Set<string>();
    const list: BranchDropdownOption[] = [];
    for (const item of source) {
      const name = item.name.trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      list.push({ name, protected: Boolean(item.protected) });
    }
    const current = value.trim();
    if (current && !seen.has(current)) {
      list.unshift({
        name: current,
        protected: ['main', 'master'].includes(current.toLowerCase()),
      });
    }
    return list;
  }, [branches, value]);

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((opt) => opt.name.toLowerCase().includes(q));
  }, [options, query]);

  const protectedLower = (protectedBranchName || '').trim().toLowerCase();
  const isBlockedForWorking = (branchName: string): boolean => {
    if (variant !== 'working') return false;
    const lower = branchName.trim().toLowerCase();
    return lower === 'main' || lower === 'master' || (Boolean(protectedLower) && lower === protectedLower);
  };

  const trimmedQuery = query.trim();
  const exactMatchExists = options.some(
    (opt) => opt.name.toLowerCase() === trimmedQuery.toLowerCase()
  );
  const canUseCustomQuery =
    trimmedQuery.length > 0 && !exactMatchExists && !isBlockedForWorking(trimmedQuery);

  const handleSelect = (branchName: string) => {
    if (isBlockedForWorking(branchName)) return;
    onChange(branchName);
    setQuery('');
    setOpen(false);
  };

  const isRose = variant === 'protected';
  const triggerClasses =
    size === 'md'
      ? `mt-1 flex w-full items-center justify-between gap-1.5 rounded-lg border px-3 py-2 text-left font-mono text-xs transition ${
          isRose
            ? 'border-rose-200 bg-rose-50/40 text-ink-900 hover:border-rose-300 focus:border-rose-400'
            : 'border-emerald-200 bg-emerald-50/40 text-ink-900 hover:border-emerald-300 focus:border-emerald-400'
        }`
      : `mt-0.5 flex w-full items-center justify-between gap-1.5 rounded-md border px-2 py-1 text-left font-mono text-[11px] transition ${
          isRose
            ? 'border-rose-200 bg-rose-50/40 text-ink-900 hover:border-rose-300 focus:border-rose-400'
            : 'border-emerald-200 bg-emerald-50/40 text-ink-900 hover:border-emerald-300 focus:border-emerald-400'
        }`;

  return (
    <div ref={containerRef} className="relative">
      {/* Hidden input preserves HTML5 required form validation */}
      {required && (
        <input
          type="text"
          required
          tabIndex={-1}
          aria-hidden="true"
          value={value}
          onChange={() => {}}
          className="pointer-events-none absolute inset-0 h-full w-full opacity-0"
        />
      )}

      <button
        type="button"
        data-testid={dataTestId}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          setQuery('');
          setOpen((prev) => !prev);
        }}
        className={triggerClasses}
      >
        <span className="flex min-w-0 items-center gap-1.5 truncate">
          {isRose ? (
            <Lock className="h-3 w-3 shrink-0 text-rose-500" />
          ) : (
            <GitBranch className="h-3 w-3 shrink-0 text-emerald-600" />
          )}
          <span className={`truncate ${value ? 'text-ink-900' : 'text-ink-400'}`}>
            {value || placeholder || (isRose ? 'master or main' : 'develop')}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {hasLiveBranches && branches.length > 0 && (
            <span
              className={`rounded px-1 py-0.5 font-sans text-[9px] font-bold ${
                isRose ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-800'
              }`}
            >
              {branches.length}
            </span>
          )}
          <ChevronDown
            className={`h-3.5 w-3.5 text-ink-500 transition-transform ${open ? 'rotate-180' : ''}`}
          />
        </span>
      </button>

      {open && (
        <div
          role="listbox"
          className="absolute left-0 right-0 z-40 mt-1 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xl"
        >
          <div className="border-b border-slate-100 bg-slate-50/80 p-1.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-400" />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (filteredOptions.length > 0) {
                      const firstSelectable = filteredOptions.find(
                        (o) => !isBlockedForWorking(o.name)
                      );
                      if (firstSelectable) {
                        handleSelect(firstSelectable.name);
                        return;
                      }
                    }
                    if (canUseCustomQuery) {
                      handleSelect(trimmedQuery);
                    }
                  }
                }}
                placeholder="Search or type custom branch..."
                className="w-full rounded-md border border-slate-200 bg-white py-1 pl-6 pr-2 font-mono text-[11px] text-ink-900 placeholder:font-sans placeholder:text-slate-400 focus:border-blue-400 focus:outline-none"
              />
            </div>
            <div className="mt-1 flex items-center justify-between px-0.5 text-[9px] font-semibold text-slate-500">
              <span>
                {loading
                  ? 'Fetching live branches...'
                  : hasLiveBranches
                  ? `${branches.length} live branch(es) fetched`
                  : 'Default presets (click Branches to fetch live)'}
              </span>
              {variant === 'working' && <span>Select PR target</span>}
            </div>
          </div>

          <div className="max-h-48 overflow-y-auto py-1">
            {filteredOptions.length === 0 && !canUseCustomQuery && (
              <div className="px-2.5 py-2 text-[11px] text-slate-500">
                No matching branches.
              </div>
            )}

            {filteredOptions.map((opt) => {
              const selected = opt.name === value;
              const blocked = isBlockedForWorking(opt.name);
              return (
                <button
                  key={opt.name}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  disabled={blocked}
                  onClick={() => handleSelect(opt.name)}
                  className={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left font-mono text-[11px] transition ${
                    blocked
                      ? 'cursor-not-allowed bg-slate-50/70 text-slate-400'
                      : selected
                      ? isRose
                        ? 'bg-rose-50 font-bold text-rose-900'
                        : 'bg-emerald-50 font-bold text-emerald-900'
                      : 'text-ink-800 hover:bg-slate-100'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-1.5 truncate">
                    {opt.protected ? (
                      <Lock className="h-3 w-3 shrink-0 text-rose-400" />
                    ) : (
                      <GitBranch className="h-3 w-3 shrink-0 text-slate-400" />
                    )}
                    <span className="truncate">{opt.name}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    {blocked ? (
                      <span className="rounded bg-rose-100 px-1 py-0.5 font-sans text-[9px] font-bold text-rose-700">
                        Protected
                      </span>
                    ) : opt.protected ? (
                      <span className="rounded bg-slate-100 px-1 py-0.5 font-sans text-[9px] font-semibold text-slate-600">
                        protected
                      </span>
                    ) : null}
                    {selected && !blocked && (
                      <Check
                        className={`h-3.5 w-3.5 ${isRose ? 'text-rose-600' : 'text-emerald-600'}`}
                      />
                    )}
                  </span>
                </button>
              );
            })}

            {canUseCustomQuery && (
              <button
                type="button"
                onClick={() => handleSelect(trimmedQuery)}
                className="flex w-full items-center gap-1.5 border-t border-slate-100 px-2.5 py-1.5 text-left text-[11px] font-semibold text-blue-700 hover:bg-blue-50"
              >
                <GitBranch className="h-3 w-3 shrink-0" />
                <span>
                  Use custom branch <code className="font-mono font-bold">{trimmedQuery}</code>
                </span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
