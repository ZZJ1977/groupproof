"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Inbox, type LucideIcon } from "lucide-react";
import { useGpThemeScope } from "@/shared/components/ui/theme-scope";
import { cn } from "@/shared/lib/utils";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/shared/components/ui/sheet";
import "@/shared/styles/lux-student.css";

export function PageHeader({ title, description, eyebrow, actions, icon: Icon }: { title: string; description?: string; eyebrow?: string; actions?: ReactNode; icon?: LucideIcon }) {
  const isTeacher = useGpThemeScope() === "teacher";
  if (isTeacher) {
    return (
      <div className="gp-page-header gp-slide-in flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          {eyebrow && <div className="gp-breadcrumb">{eyebrow}</div>}
          <div className="flex items-center gap-3">
            {Icon && (
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] bg-[var(--gp-action-soft,#e8f0fe)] text-[var(--gp-action,#3370ff)] transition-transform duration-[180ms]">
                <Icon size={20} aria-hidden="true" />
              </span>
            )}
            <div className="min-w-0">
              <h1 className="gp-page-title break-words">{title}</h1>
              {description && <p className="gp-page-description">{description}</p>}
            </div>
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    );
  }
  return <div className="gp-page-header gp-slide-in flex flex-wrap items-start justify-between gap-3"><div>{eyebrow && <div className="gp-breadcrumb">{eyebrow}</div>}<div className="flex items-center gap-3">{Icon && <span className="flex h-10 w-10 items-center justify-center rounded-[7px] bg-[var(--gp-action-soft)] text-[var(--gp-action)] transition-transform duration-[180ms]"><Icon size={21} /></span>}<div><h1 className="gp-page-title">{title}</h1>{description && <p className="gp-page-description">{description}</p>}</div></div></div>{actions && <div className="flex items-center gap-2">{actions}</div>}</div>;
}

export function Panel({ title, action, children, className, bodyClassName, noPadding = false }: { title?: string; action?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string; noPadding?: boolean }) {
  return <section className={cn("gp-panel", className)}>{(title || action) && <div className="gp-panel-header"><h2 className="gp-panel-title">{title}</h2>{action}</div>}<div className={cn(noPadding ? "" : "gp-panel-body", bodyClassName)}>{children}</div></section>;
}

export function Section({ title, description, action, children, className, surface = false }: { title?: string; description?: string; action?: ReactNode; children: ReactNode; className?: string; surface?: boolean }) {
  return <section className={cn("gp-section", className)} aria-label={title} data-surface={surface ? "true" : undefined}>
    {(title || description || action) && <div className="gp-section-heading"><div>{title && <h2 className="gp-section-title">{title}</h2>}{description && <p className="gp-section-description">{description}</p>}</div>{action}</div>}
    {children}
  </section>;
}

export function ListRow({ title, meta, leading, actions, children, className }: { title?: ReactNode; meta?: ReactNode; leading?: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string }) {
  return <div className={cn("gp-list-row", className)}><div className="flex min-w-0 flex-1 items-start gap-3">{leading}{(title || meta || children) && <div className="gp-list-row-main">{title && <div className="gp-list-row-title">{title}</div>}{meta && <div className="gp-list-row-meta">{meta}</div>}{children}</div>}</div>{actions && <div className="gp-list-row-actions">{actions}</div>}</div>;
}

export function DetailDrawer({ open, onOpenChange, title, description, children, footer }: { open: boolean; onOpenChange: (open: boolean) => void; title: string; description?: string; children: ReactNode; footer?: ReactNode }) {
  return <Sheet open={open} modal={false} onOpenChange={onOpenChange}><SheetContent overlayClassName="pointer-events-none" className="gp-detail-drawer !flex !flex-col !overflow-hidden !p-0">
    <div className="gp-detail-drawer-header"><SheetTitle className="gp-detail-drawer-title">{title}</SheetTitle>{description && <SheetDescription className="gp-detail-drawer-description">{description}</SheetDescription>}</div>
    <div className="gp-detail-drawer-body">{children}</div>
    {footer && <div className="gp-detail-drawer-footer">{footer}</div>}
  </SheetContent></Sheet>;
}

export function StateBlock({ tone = "empty", title, description, action }: { tone?: "loading" | "empty" | "error" | "warning"; title: string; description?: string; action?: ReactNode }) {
  return <div className="gp-state-block" data-tone={tone} role={tone === "error" ? "alert" : "status"}><div className="gp-state-block-title">{title}</div>{description && <div className="gp-state-block-description">{description}</div>}{action}</div>;
}

const toneByStatus: Record<string, "blue" | "green" | "amber" | "red" | "gray"> = {
  completed: "green", passed: "green", formal: "green", active: "green", approved: "green", verified: "green", confirmed: "green", generated: "green", current: "green",
  in_progress: "blue", pending_verification: "blue", draft: "blue", candidate: "blue", pending_confirmation: "amber", pending_submission: "amber", pending: "amber", partially_passed: "amber", at_risk: "amber", uncertain: "amber",
  failed: "red", rejected: "red", disputed: "red", high: "red", disabled: "red", void: "red", withdrawn: "gray", not_started: "gray", archived: "gray", expired: "gray", ended: "gray",
};

const KNOWN_STATUS = new Set(Object.keys(toneByStatus));

export function StatusBadge({ status, label, tone, className }: { status?: string; label?: string; tone?: "blue" | "green" | "amber" | "red" | "gray"; className?: string }) {
  const t = useTranslations("common.status");
  const resolved = status ?? "gray";
  const text = label ?? (KNOWN_STATUS.has(resolved) ? t(resolved) : resolved);
  return <span className={cn("gp-badge", tone ?? toneByStatus[resolved] ?? "gray", className)}><span className="h-[6px] w-[6px] rounded-full bg-current" />{text}</span>;
}

export function ProgressBar({ value, className, color }: { value: number; className?: string; color?: string }) {
  return (
    <div className={cn("gp-progress", className)} role="progressbar" aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100}>
      <span
        className="transition-[width] duration-300 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none"
        style={{ width: `${Math.min(100, Math.max(0, value))}%`, background: color }}
      />
    </div>
  );
}

export function Stat({ label, value, sub, icon: Icon, className, accent }: { label: string; value: string | number; sub?: string; icon?: LucideIcon; className?: string; accent?: string }) {
  return <div className={cn("gp-stat", className)}><div className="flex items-center justify-between gap-3"><div className="gp-stat-label">{label}</div>{Icon && <Icon size={17} style={{ color: accent ?? "var(--gp-action)" }} />}</div><div className="gp-stat-value" style={accent ? { color: accent } : undefined}>{value}</div>{sub && <div className="gp-stat-sub">{sub}</div>}</div>;
}

export function Avatar({ name, color, size = 28 }: { name: string; color?: string; size?: number }) {
  return <span className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-[#385273]" style={{ width: size, height: size, background: color ?? "#e5edf9", fontSize: Math.max(10, size * .36) }}>{name.slice(0, 1)}</span>;
}

export function EmptyState({ title, description, action, icon: Icon }: { title: string; description?: string; action?: ReactNode; icon?: LucideIcon }) {
  const isTeacher = useGpThemeScope() === "teacher";
  const EmptyIcon = Icon ?? Inbox;
  if (isTeacher) {
    return (
      <div className="gp-empty gp-fade-in flex flex-col items-center justify-center text-center">
        <span className="gp-empty-icon mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-[var(--gp-surface-subtle,#f8f9fa)] text-[var(--gp-subtle,#8f959e)] ring-1 ring-[var(--gp-border-subtle,#ebedf0)] motion-safe:animate-[gp-empty-float_3.4s_ease-in-out_infinite]">
          <EmptyIcon size={20} aria-hidden="true" />
        </span>
        <div className="text-sm font-semibold text-[var(--gp-ink-soft,#4e5969)]">{title}</div>
        {description && <p className="mt-1 max-w-md text-xs text-[var(--gp-muted,#646a73)]">{description}</p>}
        {action && <div className="mt-4 flex flex-wrap items-center justify-center gap-2">{action}</div>}
      </div>
    );
  }
  return (
    <div className="gp-empty gp-fade-in flex flex-col items-center justify-center text-center">
      <span className="gp-empty-icon mb-3 inline-flex h-11 w-11 items-center justify-center rounded-full bg-[#f1f6fd] text-[#4e6b94] ring-1 ring-[#e2eaf5] motion-safe:animate-[gp-empty-float_3.4s_ease-in-out_infinite]">
        <EmptyIcon size={20} aria-hidden="true" />
      </span>
      <div className="font-semibold text-[#52647f]">{title}</div>
      {description && <p className="mt-1 max-w-md text-[12px] leading-relaxed">{description}</p>}
      {action && <div className="mt-4 flex flex-wrap items-center justify-center gap-2">{action}</div>}
    </div>
  );
}

/** 认证/账户服务不可用：可重试，不回退演示数据 */
export function ServiceUnavailable() {
  const t = useTranslations("common");
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 text-center" role="alert">
      <p className="text-[13px] text-[#75849a]">{t("serviceUnavailable")}</p>
      <button className="gp-link text-[12px]" onClick={() => window.location.reload()}>{t("retry")}</button>
    </div>
  );
}

/** 统一操作反馈（阶段 14 组件状态表）：成功/失败/提示，保留输入场景配合表单使用 */
export function Feedback({ tone = "info", children, className }: { tone?: "info" | "success" | "error" | "warning"; children: ReactNode; className?: string }) {
  return <div className={cn("gp-feedback gp-slide-in", className)} data-tone={tone === "info" ? undefined : tone} role="status">{children}</div>;
}

/** 表单保存状态：未保存/保存中/已保存/失败（含版本冲突提示） */
export function SaveState({ state, children }: { state: "clean" | "dirty" | "saving" | "saved" | "error"; children?: ReactNode }) {
  const t = useTranslations("common.saveState");
  const text = children ?? (state === "clean" ? "" : t(state));
  return <span className="gp-save-state" data-state={state === "clean" ? undefined : state} role="status" aria-live="polite">{text}</span>;
}
