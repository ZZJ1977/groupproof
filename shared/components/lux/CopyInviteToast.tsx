/* Lucian UX/UI Prompt #435 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#435 */
"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { Check, KeyRound } from "lucide-react";
import { useUiText } from "@/shared/i18n/use-ui-text";
import { cn } from "@/shared/lib/utils";
import "./CopyInviteToast.css";

const TOAST_H = 56;
const TOAST_GAP = 8;
const TOAST_LIFE = 4500;
const TOAST_MAX = 3;

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

interface ToastRecord {
  id: number;
  message: string;
  gone: boolean;
  left: number;
  t0: number;
  timerId: number | null;
}

interface DismissMeta {
  dir?: number;
  quiet?: boolean;
  dx?: number;
  v?: number;
}

interface ToastCardProps {
  toast: ToastRecord;
  stackIndex: number;
  isOpen: boolean;
  isBack: boolean;
  reducedMotion: boolean;
  closeLabel: string;
  manageLabel: string;
  onDismiss: (id: number, meta?: DismissMeta) => void;
  onManage?: () => void;
  registerCardRef: (id: number, el: HTMLDivElement | null) => void;
  registerCloseRef: (id: number, el: HTMLButtonElement | null) => void;
}

function ToastCard({
  toast,
  stackIndex,
  isOpen,
  isBack,
  reducedMotion,
  closeLabel,
  manageLabel,
  onDismiss,
  onManage,
  registerCardRef,
  registerCloseRef,
}: ToastCardProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const enteredRef = useRef(false);
  const dragRef = useRef<{
    active: boolean;
    x0: number;
    dx: number;
    v: number;
    last: [number, number][];
  }>({ active: false, x0: 0, dx: 0, v: 0, last: [] });

  const y = isOpen ? -stackIndex * (TOAST_H + TOAST_GAP) : -stackIndex * 11;
  const s = isOpen ? 1 : 1 - stackIndex * 0.055;
  const o = stackIndex < TOAST_MAX ? 1 : 0;
  const zIndex = 20 - stackIndex;

  useIsomorphicLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;

    if (!enteredRef.current) {
      enteredRef.current = true;
      if (!reducedMotion) {
        el.style.setProperty("--y", "84px");
        el.style.setProperty("--s", "0.9");
        el.style.setProperty("--o", "0");
        el.style.transition = "none";
        void el.offsetWidth;
        el.style.transition = "";
      }
    }

    el.style.setProperty("--y", `${y}px`);
    el.style.setProperty("--s", s.toFixed(3));
    el.style.setProperty("--o", String(o));
    el.style.zIndex = String(zIndex);
  }, [o, reducedMotion, s, y, zIndex]);

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const el = cardRef.current;
    if (
      !el ||
      e.button !== 0 ||
      (e.target as HTMLElement).closest("button") ||
      toast.gone
    ) {
      return;
    }
    const drag = dragRef.current;
    drag.active = true;
    drag.x0 = e.clientX;
    drag.dx = 0;
    drag.v = 0;
    drag.last = [[e.clientX, e.timeStamp]];
    el.classList.add("is-drag");
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture failures on synthetic events.
    }
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const el = cardRef.current;
    const drag = dragRef.current;
    if (!el || !drag.active) return;
    drag.dx = e.clientX - drag.x0;
    drag.last.push([e.clientX, e.timeStamp]);
    if (drag.last.length > 5) drag.last.shift();
    el.style.setProperty("--x", `${drag.dx.toFixed(1)}px`);
    el.style.opacity = String(Math.max(0.35, 1 - Math.abs(drag.dx) / 320));
  };

  const finishPointerDrag = () => {
    const el = cardRef.current;
    const drag = dragRef.current;
    if (!el || !drag.active) return;
    drag.active = false;
    const a = drag.last[0];
    const b = drag.last[drag.last.length - 1];
    drag.v = b && a && b[1] > a[1] ? (b[0] - a[0]) / (b[1] - a[1]) : 0;
    el.style.opacity = "";
    if (Math.abs(drag.dx) > 80 || Math.abs(drag.v) > 0.6) {
      const dir = (Math.abs(drag.v) > 0.6 ? drag.v : drag.dx) > 0 ? 1 : -1;
      onDismiss(toast.id, { dir, dx: drag.dx, v: drag.v });
      return;
    }
    el.classList.remove("is-drag");
    el.style.setProperty("--x", "0px");
    drag.dx = 0;
  };

  return (
    <div
      ref={(el) => {
        cardRef.current = el;
        registerCardRef(toast.id, el);
      }}
      role="status"
      data-toast-id={toast.id}
      className={cn(
        "u435-t",
        !reducedMotion && "is-in",
        isBack && "is-back",
      )}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishPointerDrag}
      onPointerCancel={finishPointerDrag}
    >
      <span className="u435-ic" aria-hidden="true">
        <span className="ok">
          <svg viewBox="0 0 24 24">
            <path d="m6 12.5 4 4 8-9" />
          </svg>
        </span>
      </span>
      <span className="u435-tx">
        <b>{toast.message}</b>
      </span>
      {onManage && (
        <button
          type="button"
          className="u435-un"
          onClick={() => {
            onDismiss(toast.id);
            onManage();
          }}
        >
          {manageLabel}
        </button>
      )}
      <button
        ref={(el) => registerCloseRef(toast.id, el)}
        type="button"
        className="u435-x"
        aria-label={closeLabel}
        onClick={() => onDismiss(toast.id)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
      <span className="u435-pb" aria-hidden="true">
        <i style={{ animationDuration: `${TOAST_LIFE}ms` }} />
      </span>
    </div>
  );
}

export interface InviteCopyButtonProps {
  inviteCode: string | null;
  canManage?: boolean;
  onOpenManage: () => void;
  className?: string;
}

export function InviteCopyButton({
  inviteCode,
  canManage = false,
  onOpenManage,
  className,
}: InviteCopyButtonProps) {
  const tr = useUiText();
  const [mounted, setMounted] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [copied, setCopied] = useState(false);
  const [toasts, setToasts] = useState<ToastRecord[]>([]);
  const [open, setOpen] = useState(false);

  const mountedRef = useRef(true);
  const nextIdRef = useRef(1);
  const toastsRef = useRef<ToastRecord[]>([]);
  const openRef = useRef(false);
  const copyTimerRef = useRef<number | null>(null);
  const leaveTimerRef = useRef<number | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const regionRef = useRef<HTMLElement | null>(null);
  const cardRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const closeRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const animRefs = useRef<Map<number, Animation>>(new Map());

  toastsRef.current = toasts;
  openRef.current = open;

  const clearToastTimer = useCallback((toast: ToastRecord) => {
    if (toast.timerId !== null) {
      window.clearTimeout(toast.timerId);
      toast.timerId = null;
    }
  }, []);

  const removeToastImmediately = useCallback(
    (id: number) => {
      const current = toastsRef.current.find((t) => t.id === id);
      if (current) clearToastTimer(current);
      animRefs.current.delete(id);
      if (!mountedRef.current) return;
      setToasts((prev) => prev.filter((t) => t.id !== id));
    },
    [clearToastTimer],
  );

  const dismissRef = useRef<(id: number, meta?: DismissMeta) => void>(() => {});

  const startTimer = useCallback(
    (toast: ToastRecord) => {
      clearToastTimer(toast);
      toast.t0 = Date.now();
      if (!openRef.current) {
        toast.timerId = window.setTimeout(() => {
          if (mountedRef.current) {
            dismissRef.current(toast.id);
          }
        }, toast.left);
      }
    },
    [clearToastTimer],
  );

  const dismiss = useCallback(
    (id: number, meta?: DismissMeta) => {
      const target = toastsRef.current.find((t) => t.id === id);
      if (!target || target.gone) return;

      target.gone = true;
      clearToastTimer(target);

      const el = cardRefs.current.get(id);
      if (el && el.contains(document.activeElement)) {
        const remaining = toastsRef.current.filter((t) => !t.gone && t.id !== id);
        const nextToast = remaining[remaining.length - 1];
        const nextFocusEl = nextToast
          ? closeRefs.current.get(nextToast.id)
          : triggerRef.current;
        nextFocusEl?.focus({ preventScroll: true });
      }

      if (el) {
        el.style.pointerEvents = "none";
      }

      // Trigger stack relayout immediately for remaining live toasts.
      setToasts((prev) =>
        prev.map((t) => (t.id === id ? { ...t, gone: true } : t)),
      );

      if (reducedMotion || !el || typeof el.animate !== "function") {
        removeToastImmediately(id);
        return;
      }

      const y = el.style.getPropertyValue("--y") || "0px";
      const s = Number(el.style.getPropertyValue("--s") || "1");
      const dir = meta?.dir;
      let anim: Animation;

      if (dir) {
        const v = Math.max(1.2, Math.abs(meta?.v ?? 0));
        const dist = 380;
        const dur = Math.max(160, Math.min(320, dist / v));
        el.classList.add("is-drag");
        anim = el.animate(
          [
            {
              transform: `translate3d(${meta?.dx ?? 0}px, ${y}, 0) scale(${s})`,
              opacity: 1,
            },
            {
              transform: `translate3d(${dir * dist}px, ${y}, 0) scale(${s}) rotate(${dir * 6}deg)`,
              opacity: 0,
            },
          ],
          {
            duration: dur,
            easing: "cubic-bezier(0.2, 0.7, 0.3, 1)",
            fill: "forwards",
          },
        );
      } else {
        anim = el.animate(
          [
            { opacity: meta?.quiet ? 0 : 1 },
            {
              transform: `translate3d(0, calc(${y} + 14px), 0) scale(${(s * 0.94).toFixed(3)})`,
              opacity: 0,
            },
          ],
          {
            duration: 260,
            easing: "cubic-bezier(0.4, 0, 0.6, 1)",
            fill: "forwards",
          },
        );
      }

      animRefs.current.set(id, anim);
      anim.onfinish = () => {
        removeToastImmediately(id);
      };
      anim.oncancel = () => {
        animRefs.current.delete(id);
      };
    },
    [clearToastTimer, reducedMotion, removeToastImmediately],
  );

  dismissRef.current = dismiss;

  const setFanOpen = useCallback(
    (nextOpen: boolean) => {
      if (openRef.current === nextOpen) return;
      openRef.current = nextOpen;
      setOpen(nextOpen);

      for (const toast of toastsRef.current) {
        if (toast.gone) continue;
        if (nextOpen) {
          clearToastTimer(toast);
          toast.left = Math.max(500, toast.left - (Date.now() - toast.t0));
        } else {
          startTimer(toast);
        }
      }
    },
    [clearToastTimer, startTimer],
  );

  useEffect(() => {
    mountedRef.current = true;
    setMounted(true);

    const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    const syncMotion = () => setReducedMotion(mql.matches);
    syncMotion();
    mql.addEventListener("change", syncMotion);

    const timers = toastsRef;
    const animations = animRefs;

    return () => {
      mountedRef.current = false;
      mql.removeEventListener("change", syncMotion);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      if (leaveTimerRef.current !== null) {
        window.clearTimeout(leaveTimerRef.current);
        leaveTimerRef.current = null;
      }
      for (const toast of timers.current) {
        if (toast.timerId !== null) {
          window.clearTimeout(toast.timerId);
          toast.timerId = null;
        }
      }
      for (const anim of animations.current.values()) {
        try {
          anim.cancel();
        } catch {
          // Ignore already finished animations.
        }
      }
      animations.current.clear();
    };
  }, []);

  const spawnToast = useCallback(
    (message: string) => {
      const id = nextIdRef.current++;
      const record: ToastRecord = {
        id,
        message,
        gone: false,
        left: TOAST_LIFE,
        t0: Date.now(),
        timerId: null,
      };
      startTimer(record);

      const liveBefore = toastsRef.current.filter((t) => !t.gone);
      const overflowCount = liveBefore.length + 1 - TOAST_MAX;
      setToasts((prev) => [...prev, record]);

      if (overflowCount > 0) {
        for (let i = 0; i < overflowCount; i++) {
          const oldest = liveBefore[i];
          if (oldest) {
            window.setTimeout(() => {
              if (mountedRef.current) {
                dismissRef.current(oldest.id, { quiet: true });
              }
            }, 0);
          }
        }
      }
    },
    [startTimer],
  );

  const handleTriggerClick = async () => {
    if (!inviteCode) {
      if (canManage) onOpenManage();
      return;
    }

    try {
      await navigator.clipboard.writeText(inviteCode);
      if (!mountedRef.current) return;
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setCopied(false);
      }, 1800);
      spawnToast(tr("邀请码已复制到剪贴板"));
    } catch {
      onOpenManage();
    }
  };

  if (!inviteCode && !canManage) {
    return null;
  }

  const liveToasts = toasts.filter((t) => !t.gone);
  const liveCount = liveToasts.length;
  const regionHeight =
    open && liveCount > 1
      ? liveCount * TOAST_H + (liveCount - 1) * TOAST_GAP
      : TOAST_H + 20;

  const handleRegionPointerEnter = () => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    setFanOpen(true);
  };

  const handleRegionPointerLeave = () => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
    }
    leaveTimerRef.current = window.setTimeout(() => {
      if (
        mountedRef.current &&
        regionRef.current &&
        !regionRef.current.contains(document.activeElement)
      ) {
        setFanOpen(false);
      }
    }, 120);
  };

  const handleRegionFocusOut = (e: FocusEvent<HTMLElement>) => {
    if (
      regionRef.current &&
      (!e.relatedTarget || !regionRef.current.contains(e.relatedTarget as Node))
    ) {
      setFanOpen(false);
    }
  };

  const handleRegionKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape") return;
    const cardEl = (e.target as HTMLElement).closest<HTMLElement>(".u435-t");
    const toastId = cardEl ? Number(cardEl.dataset.toastId) : undefined;
    const target =
      (toastId ? liveToasts.find((t) => t.id === toastId) : undefined) ??
      liveToasts[liveToasts.length - 1];
    if (target) {
      e.preventDefault();
      e.stopPropagation();
      dismiss(target.id);
    }
  };

  const registerCardRef = (id: number, el: HTMLDivElement | null) => {
    if (el) cardRefs.current.set(id, el);
    else cardRefs.current.delete(id);
  };

  const registerCloseRef = (id: number, el: HTMLButtonElement | null) => {
    if (el) closeRefs.current.set(id, el);
    else closeRefs.current.delete(id);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => void handleTriggerClick()}
        aria-label={
          inviteCode
            ? copied
              ? tr("已复制邀请码")
              : tr("复制邀请码")
            : tr("邀请码")
        }
        title={
          inviteCode
            ? copied
              ? tr("已复制邀请码")
              : tr("复制邀请码")
            : tr("邀请码")
        }
        className={cn(
          "u435-tr gp-toolbar-pill gp-rainbow-ring h-7 2xl:h-8",
          copied && "is-copied",
          className,
        )}
      >
        {inviteCode ? (
          copied ? (
            <Check size={13} className="shrink-0 text-[#0f766e]" aria-hidden="true" />
          ) : (
            <KeyRound
              size={13}
              className="shrink-0 text-[var(--gp-action,#3370ff)]"
              aria-hidden="true"
            />
          )
        ) : (
          <KeyRound
            size={13}
            className="shrink-0 text-[var(--gp-action,#3370ff)]"
            aria-hidden="true"
          />
        )}
        <span>
          {inviteCode
            ? copied
              ? tr("已复制邀请码")
              : tr("复制邀请码")
            : tr("邀请码")}
        </span>
      </button>

      {mounted &&
        createPortal(
          <section
            ref={regionRef}
            className={cn(
              "ux u435-rg",
              open && "is-paused",
              liveCount > 0 && "has-toasts",
            )}
            aria-label={tr("通知")}
            style={{ height: `${regionHeight}px` }}
            onPointerEnter={handleRegionPointerEnter}
            onPointerLeave={handleRegionPointerLeave}
            onFocusCapture={() => setFanOpen(true)}
            onBlurCapture={handleRegionFocusOut}
            onKeyDown={handleRegionKeyDown}
          >
            {toasts.map((toast) => {
              const liveIndex = liveToasts.findIndex((t) => t.id === toast.id);
              const stackIndex =
                liveIndex >= 0 ? liveCount - 1 - liveIndex : 0;
              return (
                <ToastCard
                  key={toast.id}
                  toast={toast}
                  stackIndex={stackIndex}
                  isOpen={open}
                  isBack={!open && stackIndex > 0}
                  reducedMotion={reducedMotion}
                  closeLabel={tr("关闭")}
                  manageLabel={tr("管理邀请码")}
                  onDismiss={dismiss}
                  onManage={onOpenManage}
                  registerCardRef={registerCardRef}
                  registerCloseRef={registerCloseRef}
                />
              );
            })}
          </section>,
          document.body,
        )}
    </>
  );
}
