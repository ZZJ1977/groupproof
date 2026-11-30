/* Lucian UX/UI Prompt #470 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#470 */
"use client";

import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { cn } from "@/shared/lib/utils";
import "./TeamUndoDelete470.css";

const LIFE_MS = 5000;
const RING_CIRCUMFERENCE = 2 * Math.PI * 10;

export function TeamTrashButton470({
  label,
  title,
  disabled = false,
  onClick,
}: {
  label: string;
  title?: string;
  disabled?: boolean;
  onClick: (keyboard: boolean) => void;
}) {
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (disabled) return;
    onClick(event.detail === 0);
  };

  return (
    <button
      type="button"
      className="ux u470-del"
      aria-label={label}
      title={title ?? label}
      disabled={disabled}
      onClick={handleClick}
    >
      <svg viewBox="0 0 18 18" aria-hidden="true">
        <path className="lid" d="M2.5 4.5h13M7 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5" />
        <path d="M4 6.5l.8 8.2a1.5 1.5 0 0 0 1.5 1.3h5.4a1.5 1.5 0 0 0 1.5-1.3L14 6.5M7.5 9v4M10.5 9v4" />
      </svg>
    </button>
  );
}

export function TeamUndoRow470({
  isGone,
  isBack,
  children,
}: {
  isGone: boolean;
  isBack: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cn("u470-r", isGone && "is-gone", isBack && "is-back")}>
      <div className="u470-r-clip">
        <div className="u470-in">{children}</div>
      </div>
    </div>
  );
}

export function TeamUndoPill470({
  activeKey,
  message,
  undoLabel,
  liveAnnouncement,
  focusOnOpen = false,
  onUndo,
  onExpire,
}: {
  activeKey: string | null;
  message: string;
  undoLabel: string;
  liveAnnouncement: string;
  focusOnOpen?: boolean;
  onUndo: (keyboard: boolean) => void;
  onExpire: (expiredKey: string) => void;
}) {
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const fgRef = useRef<SVGCircleElement | null>(null);
  const numRef = useRef<HTMLElement | null>(null);
  const pausedRef = useRef(false);
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;

  useEffect(() => {
    if (!activeKey) return;
    pausedRef.current = false;
    let remaining = LIFE_MS;
    let last = performance.now();
    let rafId = 0;
    let cancelled = false;

    if (fgRef.current) {
      fgRef.current.style.strokeDasharray = `${RING_CIRCUMFERENCE.toFixed(2)} ${RING_CIRCUMFERENCE.toFixed(2)}`;
    }
    if (numRef.current) {
      numRef.current.textContent = "5";
    }
    if (focusOnOpen) {
      btnRef.current?.focus({ preventScroll: true });
    }

    const tick = (now: number) => {
      if (cancelled) return;
      if (!pausedRef.current) {
        remaining -= Math.min(100, now - last);
      }
      last = now;
      const fraction = Math.max(0, remaining / LIFE_MS);
      if (fgRef.current) {
        fgRef.current.style.strokeDasharray = `${(RING_CIRCUMFERENCE * fraction).toFixed(2)} ${RING_CIRCUMFERENCE.toFixed(2)}`;
      }
      if (numRef.current) {
        numRef.current.textContent = String(Math.max(1, Math.ceil(remaining / 1000)));
      }
      if (remaining <= 0) {
        onExpireRef.current(activeKey);
        return;
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [activeKey, focusOnOpen]);

  const isOpen = Boolean(activeKey);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        data-testid="team-undo-pill"
        className={cn("ux u470-undo gp-rainbow-ring", isOpen && "is-on")}
        tabIndex={isOpen ? 0 : -1}
        aria-hidden={!isOpen || undefined}
        onPointerEnter={() => {
          pausedRef.current = true;
        }}
        onPointerLeave={() => {
          pausedRef.current = false;
        }}
        onFocus={() => {
          pausedRef.current = true;
        }}
        onBlur={() => {
          pausedRef.current = false;
        }}
        onClick={(event) => {
          if (!isOpen) return;
          onUndo(event.detail === 0);
        }}
      >
        <span className="u470-rg" aria-hidden="true">
          <svg viewBox="0 0 24 24">
            <circle className="bg" cx="12" cy="12" r="10" />
            <circle ref={fgRef} className="fg" cx="12" cy="12" r="10" />
          </svg>
          <b ref={numRef}>5</b>
        </span>
        <span className="max-w-[200px] truncate">{message}</span>
        <span className="u470-undo-action">{undoLabel}</span>
        <svg className="u470-ar" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M4.5 3.5 2 6l2.5 2.5" />
          <path d="M2.5 6h7a4 4 0 0 1 0 8H7" />
        </svg>
      </button>
      <p className="u470-live" role="status" aria-live="polite">
        {liveAnnouncement}
      </p>
    </>
  );
}
