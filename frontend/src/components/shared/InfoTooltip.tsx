'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';

export interface InfoTooltipProps {
  title: string;
  description: string;
  example?: string;
  side?: 'right' | 'top' | 'bottom' | 'left';
  className?: string;
}

/**
 * Reusable portal-based hover/focus/click info popup that never gets clipped
 * inside scrollable modals, cards, or tables.
 */
export function InfoTooltip({
  title,
  description,
  example,
  side = 'right',
  className = '',
}: InfoTooltipProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; placement: 'right' | 'left' | 'top' | 'bottom' }>({
    top: 0,
    left: 0,
    placement: side,
  });

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const tooltipWidth = 288; // w-72
    const estimatedHeight = example ? 132 : 96;
    const gap = 10;
    const pad = 12;

    let placement = side;
    if (placement === 'right' && rect.right + gap + tooltipWidth > window.innerWidth - pad) {
      placement = rect.left - gap - tooltipWidth > pad ? 'left' : 'top';
    } else if (placement === 'left' && rect.left - gap - tooltipWidth < pad) {
      placement = rect.right + gap + tooltipWidth < window.innerWidth - pad ? 'right' : 'top';
    }

    if (placement === 'top' && rect.top - gap - estimatedHeight < pad) {
      placement = 'bottom';
    } else if (placement === 'bottom' && rect.bottom + gap + estimatedHeight > window.innerHeight - pad) {
      placement = 'top';
    }

    let top = 0;
    let left = 0;

    if (placement === 'right') {
      left = rect.right + gap;
      top = Math.min(
        Math.max(pad, rect.top + rect.height / 2 - estimatedHeight / 2),
        window.innerHeight - estimatedHeight - pad
      );
    } else if (placement === 'left') {
      left = rect.left - gap - tooltipWidth;
      top = Math.min(
        Math.max(pad, rect.top + rect.height / 2 - estimatedHeight / 2),
        window.innerHeight - estimatedHeight - pad
      );
    } else if (placement === 'top') {
      top = Math.max(pad, rect.top - gap - estimatedHeight);
      left = Math.min(
        Math.max(pad, rect.left + rect.width / 2 - tooltipWidth / 2),
        window.innerWidth - tooltipWidth - pad
      );
    } else {
      top = Math.min(window.innerHeight - estimatedHeight - pad, rect.bottom + gap);
      left = Math.min(
        Math.max(pad, rect.left + rect.width / 2 - tooltipWidth / 2),
        window.innerWidth - tooltipWidth - pad
      );
    }

    setCoords({ top, left, placement });
  }, [side, example]);

  const handleOpen = () => {
    clearCloseTimer();
    updatePosition();
    setOpen(true);
  };

  const handleDelayedClose = () => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
    }, 120);
  };

  const handleImmediateClose = () => {
    clearCloseTimer();
    setOpen(false);
  };

  useEffect(() => {
    return () => clearCloseTimer();
  }, [clearCloseTimer]);

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const onScrollOrResize = () => updatePosition();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleImmediateClose();
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        tooltipRef.current?.contains(target)
      ) {
        return;
      }
      handleImmediateClose();
    };
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open, updatePosition]);

  return (
    <span className={`inline-flex items-center align-middle ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Info: ${title}`}
        onMouseEnter={handleOpen}
        onMouseLeave={handleDelayedClose}
        onFocus={handleOpen}
        onBlur={handleDelayedClose}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (open) {
            handleImmediateClose();
          } else {
            handleOpen();
          }
        }}
        className="ml-1.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-500 transition-colors hover:bg-blue-100 hover:text-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-400"
      >
        <Info className="h-3.5 w-3.5" />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={tooltipRef}
            role="tooltip"
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              width: 288,
              zIndex: 9999,
            }}
            onMouseEnter={handleOpen}
            onMouseLeave={handleDelayedClose}
            className="pointer-events-auto rounded-xl border border-slate-700 bg-slate-900 p-3 text-left text-white shadow-2xl"
          >
            <div className="text-[11px] font-bold tracking-tight text-amber-300">{title}</div>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-200">{description}</p>
            {example && (
              <div className="mt-2 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[10px] leading-snug text-emerald-300">
                {example}
              </div>
            )}
          </div>,
          document.body
        )}
    </span>
  );
}
