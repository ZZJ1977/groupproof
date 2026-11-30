/* Lucian UX/UI Prompt #408 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#408 */
"use client";

import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { usePathname } from "next/navigation";
import { Activity, LogOut, ShieldCheck, UserRound } from "lucide-react";
import { cn } from "@/shared/lib/utils";
import "./AccountMenu408.css";

export interface AccountMenu408Props {
  displayName: string;
  subtitle: string;
  accountCenterLabel: string;
  activityLabel: string;
  securityLabel: string;
  logoutLabel: string;
  menuLabel: string;
  onNavigate: (href: string) => void;
  onLogout: () => void | Promise<void>;
  className?: string;
}

export function AccountMenu408({
  displayName,
  subtitle,
  accountCenterLabel,
  activityLabel,
  securityLabel,
  logoutLabel,
  menuLabel,
  onNavigate,
  onLogout,
  className,
}: AccountMenu408Props) {
  const pathname = usePathname();
  const menuId = useId();
  const [open, setOpen] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const pendingFocusIndexRef = useRef<number | null>(null);
  const restoreFocusRef = useRef(false);

  const initial = displayName.trim().slice(0, 1).toUpperCase() || "U";

  const openMenu = useCallback((focusAt?: number) => {
    pendingFocusIndexRef.current = typeof focusAt === "number" ? focusAt : null;
    restoreFocusRef.current = false;
    setOpen(true);
  }, []);

  const closeMenu = useCallback((restoreFocus = false) => {
    pendingFocusIndexRef.current = null;
    restoreFocusRef.current = restoreFocus;
    setOpen(false);
  }, []);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (open) {
      if (pendingFocusIndexRef.current !== null) {
        const items = itemRefs.current.filter((el): el is HTMLButtonElement => el !== null);
        if (items.length > 0) {
          const idx = ((pendingFocusIndexRef.current % items.length) + items.length) % items.length;
          items[idx]?.focus({ preventScroll: true });
        }
        pendingFocusIndexRef.current = null;
      }
      return;
    }
    if (restoreFocusRef.current) {
      restoreFocusRef.current = false;
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (!rootRef.current?.contains(target)) {
        closeMenu(false);
      }
    };
    document.addEventListener("pointerdown", handleOutsidePointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    };
  }, [open, closeMenu]);

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      openMenu(event.key === "ArrowDown" ? 0 : -1);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation?.();
      closeMenu(false);
    }
  };

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = itemRefs.current.filter((el): el is HTMLButtonElement => el !== null);
    if (items.length === 0) return;
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);

    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(currentIndex + 1) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(currentIndex - 1 + items.length) % items.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation?.();
      closeMenu(true);
    } else if (event.key === "Tab") {
      closeMenu(false);
    }
  };

  const handleItemAction = (action: () => void) => {
    closeMenu(false);
    action();
  };

  return (
    <div ref={rootRef} className={cn("ux u408", open && "is-open", className)}>
      <button
        ref={triggerRef}
        type="button"
        className="u408-av gp-rainbow-ring"
        aria-label={accountCenterLabel}
        title={displayName && displayName !== "—" ? `${displayName} · ${accountCenterLabel}` : accountCenterLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => {
          if (open) closeMenu(false);
          else openMenu();
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="u408-av-initial" aria-hidden="true">
          {initial}
        </span>
      </button>
      <span className="u408-dot" aria-hidden="true" />

      <div
        id={menuId}
        className="u408-m"
        role="menu"
        aria-label={menuLabel}
        aria-hidden={!open}
        onKeyDown={handleMenuKeyDown}
      >
        <div className="u408-hd" style={{ "--i": 0 } as CSSProperties}>
          <b>{displayName}</b>
          <span>{subtitle}</span>
        </div>

        <button
          ref={(el) => {
            itemRefs.current[0] = el;
          }}
          type="button"
          className="u408-it"
          role="menuitem"
          tabIndex={-1}
          style={{ "--i": 1 } as CSSProperties}
          onClick={() => handleItemAction(() => onNavigate("/account"))}
        >
          <UserRound aria-hidden="true" />
          <span>{accountCenterLabel}</span>
        </button>

        <button
          ref={(el) => {
            itemRefs.current[1] = el;
          }}
          type="button"
          className="u408-it"
          role="menuitem"
          tabIndex={-1}
          style={{ "--i": 2 } as CSSProperties}
          onClick={() => handleItemAction(() => onNavigate("/activity"))}
        >
          <Activity aria-hidden="true" />
          <span>{activityLabel}</span>
        </button>

        <button
          ref={(el) => {
            itemRefs.current[2] = el;
          }}
          type="button"
          className="u408-it"
          role="menuitem"
          tabIndex={-1}
          style={{ "--i": 3 } as CSSProperties}
          onClick={() => handleItemAction(() => onNavigate("/account/security"))}
        >
          <ShieldCheck aria-hidden="true" />
          <span>{securityLabel}</span>
        </button>

        <div className="u408-hr" role="separator" style={{ "--i": 4 } as CSSProperties} />

        <button
          ref={(el) => {
            itemRefs.current[3] = el;
          }}
          type="button"
          className="u408-it is-out"
          role="menuitem"
          tabIndex={-1}
          style={{ "--i": 5 } as CSSProperties}
          onClick={() => handleItemAction(() => void onLogout())}
        >
          <LogOut aria-hidden="true" />
          <span>{logoutLabel}</span>
        </button>
      </div>
    </div>
  );
}
