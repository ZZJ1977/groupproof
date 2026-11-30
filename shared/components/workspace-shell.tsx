"use client";

/* WorkspaceShell — unified sidebar, topbar & mobile drawer with Lucian UX/UI Prompt #412 motion language & #429 search autocomplete */

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Activity, ArrowRight, Bell, BookOpen, Check, CheckSquare, ChevronDown, ClipboardList, FileCheck, FileClock, FileText, Folder, FolderKanban, GitBranch, Home, ListTree, MessageSquare, Plus, Search, Settings, ShieldCheck, UserCog, UserRound, Users, X } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/components/ui/dropdown-menu";
import { AccountMenu408 } from "@/shared/components/lux/AccountMenu408";
import { GpThemeScopeProvider } from "@/shared/components/ui/theme-scope";
import { LanguageSwitcher } from "@/shared/components/language-switcher";
import { useApp } from "@/shared/components/app-providers";
import { useWorkspace } from "@/shared/lib/workspace";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiMode } from "@/shared/lib/api-config";
import { CApiError, createCClient } from "@/shared/daily-inbox/c-client";
import { inboxApi, inboxTargetHref } from "@/shared/daily-inbox/c-inbox-client";
import { globalSearchApi, type SearchItemKind } from "@/shared/daily-inbox/search-client";
import { mockService } from "@/shared/legacy-mock/api/mock-service";
import { authClient } from "@/shared/auth/auth-client";
import { resolveObjectContext, resolveCanonicalRouteContext, teacherNavItems } from "@/shared/lib/navigation";
import { projectNavGroups, type ProjectNavGroup } from "@/student/ux/student-workspace";
import { tr } from "@/shared/i18n/tr";
import type { Role } from "@/shared/types/domain";
import type { components } from "@/packages/domain/api.generated";
import { cn, formatDate } from "@/shared/lib/utils";
import { AdminEnvironmentSwitcher } from "@/admin/components/admin-environment-switcher";
import { TeacherWorkbenchProvider } from "@/teacher/components/TeacherWorkbenchContext";
import { TeacherQuickSwitcher } from "@/teacher/components/TeacherQuickSwitcher";
import "@/shared/styles/lux-shell.css";
import "@/shared/components/lux/CollapsibleRail417.css";
import "@/shared/components/lux/search-autocomplete.css";

type NavItem = {
  label: string;
  href: string;
  icon: typeof Home;
  ignoreSearch?: boolean;
  matchPrefixes?: string[];
  badge?: number | null;
};
type ProjectNavSectionGroup = Omit<ProjectNavGroup, "items"> & { items: NavItem[] };
type AdminNavGroup = { label: string; items: NavItem[] };

const TEACHER_RAIL_STORAGE_KEY = "gp:teacher-rail-collapsed";
let railCollapsedMemory: boolean | null = null;
const railCollapsedListeners = new Set<() => void>();

function readRailCollapsedSnapshot(): boolean {
  if (railCollapsedMemory !== null) return railCollapsedMemory;
  if (typeof window === "undefined") return false;
  try {
    railCollapsedMemory = window.localStorage.getItem(TEACHER_RAIL_STORAGE_KEY) === "1";
    return railCollapsedMemory;
  } catch {
    return false;
  }
}

function subscribeRailCollapsed(listener: () => void): () => void {
  railCollapsedListeners.add(listener);
  return () => {
    railCollapsedListeners.delete(listener);
  };
}

function setRailCollapsedGlobal(next: boolean): void {
  railCollapsedMemory = next;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(TEACHER_RAIL_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // Ignore storage access failures.
    }
  }
  railCollapsedListeners.forEach((listener) => listener());
}

const iconByKey: Record<string, typeof Home> = {
  folder: Folder, fileClock: FileClock, fileText: FileText, clipboardList: ClipboardList,
  listTree: ListTree, fileCheck: FileCheck, shieldCheck: ShieldCheck, gitBranch: GitBranch,
  messageSquare: MessageSquare, users: Users, settings: Settings, home: Home, checkSquare: CheckSquare,
  userCog: UserCog, bell: Bell,
};

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
const SIDEBAR_SCROLL_STORAGE_PREFIX = "gp-sidebar-scroll:";
const sidebarScrollMemory = new Map<string, number>();

type SearchDisplayItem = {
  id: string;
  kind: SearchItemKind;
  label: string;
  subtitle: string | null;
  type: string;
  href: string;
};

type SearchFoldSnapshot = {
  query: string;
  loading: boolean;
  error: boolean;
  results: SearchDisplayItem[];
  activeIndex: number;
};

function renderHighlightedMatch(text: string, query: string): ReactNode {
  const needle = query.trim();
  if (!needle) return text;
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let matchIdx = lowerText.indexOf(lowerNeedle, cursor);
  let keyIdx = 0;
  while (matchIdx !== -1) {
    if (matchIdx > cursor) {
      parts.push(text.slice(cursor, matchIdx));
    }
    parts.push(
      <strong key={keyIdx++} className="u429-hl">
        {text.slice(matchIdx, matchIdx + needle.length)}
      </strong>,
    );
    cursor = matchIdx + needle.length;
    matchIdx = lowerText.indexOf(lowerNeedle, cursor);
  }
  if (parts.length === 0) return text;
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return parts;
}

function renderSearchKindIcon(itemKind: SearchItemKind): ReactNode {
  switch (itemKind) {
    case "course": return <BookOpen size={14} aria-hidden="true" />;
    case "project": return <FolderKanban size={14} aria-hidden="true" />;
    case "task": return <CheckSquare size={14} aria-hidden="true" />;
    case "evidence": return <FileCheck size={14} aria-hidden="true" />;
    case "file": return <FileText size={14} aria-hidden="true" />;
    case "user": return <UserRound size={14} aria-hidden="true" />;
  }
}

type NavPillRect = { top: number; left: number; width: number; height: number };
const lastPillRectMemory = new Map<string, NavPillRect>();
let recentSidebarNav: { scope: string; at: number } | null = null;

function TwoBarToggleGlyph() {
  return (
    <span className="lux-burger-bars" aria-hidden="true">
      <i />
      <i />
    </span>
  );
}

function readSidebarScroll(scopeKey: string): number {
  const cached = sidebarScrollMemory.get(scopeKey);
  if (typeof cached === "number" && Number.isFinite(cached)) return cached;
  if (typeof window === "undefined") return 0;
  try {
    const raw = window.sessionStorage.getItem(`${SIDEBAR_SCROLL_STORAGE_PREFIX}${scopeKey}`);
    const parsed = raw === null ? 0 : Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) {
      sidebarScrollMemory.set(scopeKey, parsed);
      return parsed;
    }
  } catch {
    // Ignore storage access failures in restricted environments.
  }
  return 0;
}

function writeSidebarScroll(scopeKey: string, top: number): void {
  const safeTop = Math.max(0, Math.round(top));
  sidebarScrollMemory.set(scopeKey, safeTop);
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(`${SIDEBAR_SCROLL_STORAGE_PREFIX}${scopeKey}`, String(safeTop));
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }
}

function NavLink({
  item,
  label,
  pathname,
  search,
  collapsed = false,
  badge,
}: {
  item: NavItem;
  label: string;
  pathname: string;
  search: string;
  collapsed?: boolean;
  badge?: number | null;
}) {
  const Icon = item.icon;
  const [hrefPath, hrefSearch] = item.href.split("?");
  const isPlanningAlias = hrefPath.endsWith("/tasks") && pathname === `${hrefPath.slice(0, -"/tasks".length)}/planning`;
  const exactActive = hrefPath === pathname && (item.ignoreSearch ? true : !hrefSearch || hrefSearch === search);
  const prefixActive = Boolean(
    item.matchPrefixes?.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)),
  );
  const active = isPlanningAlias || exactActive || prefixActive;
  const resolvedBadge = badge ?? item.badge;
  const hasBadge = typeof resolvedBadge === "number" && resolvedBadge > 0;
  const badgeText = hasBadge ? (resolvedBadge > 99 ? "99+" : String(resolvedBadge)) : null;

  return (
    <Link
      href={item.href}
      title={label}
      aria-label={collapsed ? label : undefined}
      aria-current={active ? "page" : undefined}
      className={cn("gp-nav-link", active && "active")}
    >
      <span className="gp-nav-link-icon relative inline-flex shrink-0">
        <Icon size={16} strokeWidth={1.9} className="shrink-0" />
        {badgeText && (
          <span aria-hidden="true" className="gp-tabular u417-rail-badge">
            {badgeText}
          </span>
        )}
      </span>
      <span aria-hidden={collapsed || undefined} className="gp-nav-link-label gp-nav-label u417-lb min-w-0 truncate">
        {label}
      </span>
      {badgeText && (
        <span
          aria-hidden={collapsed || undefined}
          className="gp-nav-badge gp-tabular ml-auto inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-[#d93025] px-1.5 text-[10px] font-bold leading-none text-white"
        >
          {badgeText}
        </span>
      )}
    </Link>
  );
}

type Schema = components["schemas"];

function NotificationCenterPopover({
  userId,
  realInbox,
  unreadCount,
  pathname,
}: {
  userId: string;
  realInbox: boolean;
  unreadCount: number | null;
  pathname: string;
}) {
  const ts = useTranslations("shell");
  const ti = useTranslations("pages.inbox");
  const tc = useTranslations("common");
  const queryClient = useQueryClient();
  const { data, update } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<"actions" | "notifications">("actions");
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [markError, setMarkError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const actionsQuery = useQuery({
    queryKey: ["c-shell-popover-actions", userId],
    queryFn: () => inboxApi.actionItems({ status: "pending", page: 1, page_size: 6 }),
    enabled: open && realInbox && activeTab === "actions",
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const notificationsQuery = useQuery({
    queryKey: ["c-shell-popover-notifications", userId],
    queryFn: () => inboxApi.notifications({ state: "all", category: "all", page: 1, page_size: 6 }),
    enabled: open && realInbox && activeTab === "notifications",
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const mockActions = useMemo(
    () => (realInbox ? [] : data.actionItems.filter((item) => item.assigneeId === data.currentUserId && item.status === "pending").slice(0, 6)),
    [data.actionItems, data.currentUserId, realInbox],
  );
  const mockNotifications = useMemo(
    () => (realInbox ? [] : data.notifications.filter((item) => item.userId === data.currentUserId).slice(0, 6)),
    [data.currentUserId, data.notifications, realInbox],
  );

  const pendingActionBadge = realInbox
    ? (actionsQuery.isSuccess ? actionsQuery.data.total : null)
    : data.actionItems.filter((item) => item.assigneeId === data.currentUserId && item.status === "pending").length;

  const markRealNotificationRead = async (item: Schema["NotificationDTO"]) => {
    if (!notificationsQuery.data || markingId) return;
    setMarkingId(item.id);
    setMarkError(null);
    const body: Schema["MarkNotificationRead"] = {
      expected_version: item.lock_version,
      expected_inbox_version: notificationsQuery.data.inbox_version,
      snapshot_id: notificationsQuery.data.snapshot_id,
    };
    const key = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `shell-read-${item.id}-${Date.now()}`;
    try {
      await inboxApi.markRead(item.id, body, key);
      void queryClient.invalidateQueries({ queryKey: ["c-inbox-unread", userId] });
      void queryClient.invalidateQueries({ queryKey: ["c-shell-popover-notifications", userId] });
      void queryClient.invalidateQueries({ queryKey: ["c-inbox-notifications", userId] });
    } catch (error) {
      if (error instanceof CApiError && (error.status === 401 || error.status === 403)) {
        queryClient.setQueryData(["c-inbox-blocked", userId], true);
        setMarkError(ti("failAccess"));
      } else if (error instanceof CApiError && error.status === 409) {
        setMarkError(ti("failVersion"));
      } else {
        setMarkError(ti("failDefault"));
      }
    } finally {
      setMarkingId(null);
    }
  };

  const hasUnread = unreadCount !== null && unreadCount > 0;

  return (
    <div ref={containerRef} className="relative">
      <Link
        href="/notifications"
        role="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ts("notifications")}
        title={unreadCount === null ? tr("未读数暂不可用") : tr("未读通知 {0} 条", { 0: unreadCount })}
        className={cn("gp-icon-button relative", hasUnread && "lux-bell-unread")}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
          event.preventDefault();
          setMarkError(null);
          setOpen((prev) => !prev);
        }}
        onKeyDown={(event) => {
          if (event.key === " ") {
            event.preventDefault();
            setMarkError(null);
            setOpen((prev) => !prev);
          }
        }}
      >
        <Bell size={18} />
        {hasUnread && (
          <span
            data-testid="unread-notification-dot"
            className="lux-unread-dot absolute right-[5px] top-[4px] h-[6px] w-[6px] rounded-full bg-[#ec4d5d]"
          />
        )}
      </Link>

      {open && (
        <div
          role="dialog"
          aria-label={ts("notifications")}
          className="absolute right-0 top-10 z-50 w-[min(390px,92vw)] overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xl"
        >
          <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/70 px-3 py-2">
            <div role="tablist" className="inline-flex items-center gap-1 rounded-lg bg-slate-200/60 p-0.5">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "actions"}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                  activeTab === "actions" ? "bg-white text-slate-900 shadow-2xs" : "text-slate-600 hover:text-slate-900",
                )}
                onClick={() => {
                  setMarkError(null);
                  setActiveTab("actions");
                }}
              >
                <span>{ti("actionStatuses.pending")}</span>
                {pendingActionBadge !== null && pendingActionBadge > 0 && (
                  <span className="rounded-full bg-amber-100 px-1.5 py-0.2 text-[10px] font-semibold tabular-nums text-amber-800">
                    {pendingActionBadge}
                  </span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "notifications"}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                  activeTab === "notifications" ? "bg-white text-slate-900 shadow-2xs" : "text-slate-600 hover:text-slate-900",
                )}
                onClick={() => {
                  setMarkError(null);
                  setActiveTab("notifications");
                }}
              >
                <span>{ti("notificationsTitle")}</span>
                {unreadCount !== null && unreadCount > 0 && (
                  <span className="rounded-full bg-sky-100 px-1.5 py-0.2 text-[10px] font-semibold tabular-nums text-sky-800">
                    {unreadCount}
                  </span>
                )}
              </button>
            </div>
            <button
              type="button"
              className="rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-200/60 hover:text-slate-700"
              aria-label={tc("close")}
              onClick={() => setOpen(false)}
            >
              <X size={14} />
            </button>
          </div>

          {markError && (
            <div role="alert" className="border-b border-rose-100 bg-rose-50/70 px-3.5 py-2 text-[11px] text-rose-700">
              {markError}
            </div>
          )}

          <div className="max-h-[340px] overflow-y-auto divide-y divide-slate-100">
            {activeTab === "actions" ? (
              realInbox ? (
                actionsQuery.isFetching ? (
                  <div className="px-4 py-8 text-center text-xs text-slate-500">{ti("loadingActions")}</div>
                ) : actionsQuery.isError ? (
                  <div className="px-4 py-6 text-center text-xs text-rose-700">
                    <p>{ti("failUnavailable")}</p>
                    <button
                      type="button"
                      className="mt-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      onClick={() => void actionsQuery.refetch()}
                    >
                      {tc("retry")}
                    </button>
                  </div>
                ) : (actionsQuery.data?.items.length ?? 0) > 0 ? (
                  actionsQuery.data!.items.map((item) => {
                    const href = inboxTargetHref(item.target) ?? "/action-items";
                    return (
                      <Link
                        key={item.id}
                        href={href}
                        onClick={() => setOpen(false)}
                        className="flex items-start gap-2.5 px-3.5 py-2.5 transition-colors hover:bg-slate-50"
                      >
                        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-semibold text-slate-900">{item.title}</span>
                          {item.description && (
                            <span className="mt-0.5 block line-clamp-1 text-[11px] text-slate-500">{item.description}</span>
                          )}
                          <span className="mt-1 block text-[10px] text-slate-400">
                            {item.due_at ? ti("due", { date: formatDate(item.due_at) }) : ti("noDue")}
                          </span>
                        </span>
                        <ArrowRight size={13} className="mt-1 shrink-0 text-slate-400" />
                      </Link>
                    );
                  })
                ) : (
                  <div className="px-4 py-8 text-center text-xs text-slate-500">{ti("emptyActions")}</div>
                )
              ) : mockActions.length > 0 ? (
                mockActions.map((item) => (
                  <Link
                    key={item.id}
                    href={item.href || "/action-items"}
                    onClick={() => setOpen(false)}
                    className="flex items-start gap-2.5 px-3.5 py-2.5 transition-colors hover:bg-slate-50"
                  >
                    <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-semibold text-slate-900">{item.title}</span>
                      <span className="mt-0.5 block line-clamp-1 text-[11px] text-slate-500">{item.description}</span>
                    </span>
                    <ArrowRight size={13} className="mt-1 shrink-0 text-slate-400" />
                  </Link>
                ))
              ) : (
                <div className="px-4 py-8 text-center text-xs text-slate-500">{ti("emptyActions")}</div>
              )
            ) : realInbox ? (
              notificationsQuery.isFetching ? (
                <div className="px-4 py-8 text-center text-xs text-slate-500">{ti("loadingNotifications")}</div>
              ) : notificationsQuery.isError ? (
                <div className="px-4 py-6 text-center text-xs text-rose-700">
                  <p>{ti("failUnavailable")}</p>
                  <button
                    type="button"
                    className="mt-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    onClick={() => void notificationsQuery.refetch()}
                  >
                    {tc("retry")}
                  </button>
                </div>
              ) : (notificationsQuery.data?.items.length ?? 0) > 0 ? (
                notificationsQuery.data!.items.map((item) => {
                  const href = inboxTargetHref(item.target) ?? "/notifications";
                  const isUnread = !item.read_at;
                  return (
                    <div
                      key={item.id}
                      className={cn(
                        "flex items-start gap-2.5 px-3.5 py-2.5 transition-colors",
                        isUnread ? "bg-sky-50/35 hover:bg-sky-50/60" : "hover:bg-slate-50",
                      )}
                    >
                      <span
                        className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", isUnread ? "bg-sky-600" : "bg-slate-300")}
                        aria-hidden="true"
                      />
                      <Link href={href} onClick={() => setOpen(false)} className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-semibold text-slate-900">{item.title}</span>
                        {item.description && (
                          <span className="mt-0.5 block line-clamp-1 text-[11px] text-slate-500">{item.description}</span>
                        )}
                        <span className="mt-1 block text-[10px] tabular-nums text-slate-400">{formatDate(item.created_at)}</span>
                      </Link>
                      {isUnread && (
                        <button
                          type="button"
                          disabled={markingId !== null}
                          title={ti("markRead")}
                          aria-label={ti("markRead")}
                          className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-sky-200 bg-white text-sky-700 transition-colors hover:bg-sky-50 disabled:opacity-50"
                          onClick={() => void markRealNotificationRead(item)}
                        >
                          <Check size={12} />
                        </button>
                      )}
                    </div>
                  );
                })
              ) : (
                <div className="px-4 py-8 text-center text-xs text-slate-500">{ti("emptyNotifications")}</div>
              )
            ) : mockNotifications.length > 0 ? (
              mockNotifications.map((item) => (
                <div
                  key={item.id}
                  className={cn(
                    "flex items-start gap-2.5 px-3.5 py-2.5 transition-colors",
                    !item.read ? "bg-sky-50/35 hover:bg-sky-50/60" : "hover:bg-slate-50",
                  )}
                >
                  <span
                    className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", !item.read ? "bg-sky-600" : "bg-slate-300")}
                    aria-hidden="true"
                  />
                  <Link href={item.href || "/notifications"} onClick={() => setOpen(false)} className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-semibold text-slate-900">{item.title}</span>
                    <span className="mt-0.5 block line-clamp-1 text-[11px] text-slate-500">{item.description}</span>
                  </Link>
                  {!item.read && (
                    <button
                      type="button"
                      title={ti("markRead")}
                      aria-label={ti("markRead")}
                      className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-sky-200 bg-white text-sky-700 transition-colors hover:bg-sky-50"
                      onClick={() => update("notifications", item.id, { read: true })}
                    >
                      <Check size={12} />
                    </button>
                  )}
                </div>
              ))
            ) : (
              <div className="px-4 py-8 text-center text-xs text-slate-500">{ti("emptyNotifications")}</div>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/70 px-3.5 py-2 text-xs">
            <Link
              href="/action-items"
              onClick={() => setOpen(false)}
              className="font-medium text-slate-600 transition-colors hover:text-[var(--gp-action)]"
            >
              {tr("全部待处理")}
            </Link>
            <Link
              href="/notifications"
              onClick={() => setOpen(false)}
              className="font-medium text-[var(--gp-action)] transition-colors hover:text-[var(--gp-action-hover)]"
            >
              {tr("全部通知")}
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

function WorkspaceShellInner({ children, kind }: { children: ReactNode; kind: "student" | "teacher" | "admin" }) {
  const isTeacher = kind === "teacher";
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();
  const locale = useLocale();
  const t = useTranslations("nav");
  const tc = useTranslations("common");
  const ts = useTranslations("shell");
  const { data, role, userId, userName, setRole, demoMode, mockWorkspace } = useWorkspace();
  const realInbox = apiMode("inbox") === "real";
  const inboxBlocked = useQuery({ queryKey: ["c-inbox-blocked", userId], queryFn: () => false,
    enabled: false, initialData: false });
  const unread = useQuery({ queryKey: ["c-inbox-unread", userId],
    queryFn: () => inboxApi.notifications({ page: 1, page_size: 1 }), enabled: realInbox,
    staleTime: 0, gcTime: 0, retry: false });
  const unreadCount = realInbox ? (!inboxBlocked.data && unread.isSuccess && !unread.isFetching ? unread.data.unread_total : null)
    : data.notifications.filter((item) => item.userId === data.currentUserId && !item.read).length;
  const { session } = useApp();
  const [mobileOpen, setMobileOpen] = useState(false);
  const storedRailCollapsed = useSyncExternalStore(
    subscribeRailCollapsed,
    readRailCollapsedSnapshot,
    () => false,
  );
  const [railAnimating, setRailAnimating] = useState(false);
  const railAnimTimerRef = useRef<number | null>(null);
  const [teacherSwitcherOpen, setTeacherSwitcherOpen] = useState(false);
  const [openProjectGroups, setOpenProjectGroups] = useState<Record<string, boolean>>({ plan: true, collaborate: true, review: true });
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [shortcutHint, setShortcutHint] = useState("⌘K");
  const [searchFoldSnapshot, setSearchFoldSnapshot] = useState<SearchFoldSnapshot | null>(null);
  const [searchPill, setSearchPill] = useState<{
    top: number;
    height: number;
    visible: boolean;
    animate: boolean;
  }>({ top: 0, height: 40, visible: false, animate: false });
  const searchBaseId = useId();
  const searchBoxRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchOptionRefs = useRef<(HTMLAnchorElement | null)[]>([]);
  const lastSearchNavRef = useRef<"keyboard" | "mouse">("keyboard");
  const hadVisibleSearchPillRef = useRef(false);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const mobileMenuBtnRef = useRef<HTMLButtonElement | null>(null);
  const topNavRef = useRef<HTMLElement | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const restoringNavScrollRef = useRef(false);
  const hasMeasuredPillRef = useRef<string | null>(null);
  const [navPill, setNavPill] = useState<{
    top: number;
    left: number;
    width: number;
    height: number;
    visible: boolean;
    animate: boolean;
    ready: boolean;
  }>({ top: 0, left: 0, width: 0, height: 0, visible: false, animate: false, ready: false });
  const [hoveredTopHref, setHoveredTopHref] = useState<string | null>(null);
  const [topNavBar, setTopNavBar] = useState<{
    left: number;
    width: number;
    visible: boolean;
    animate: boolean;
    ready: boolean;
  }>({ left: 0, width: 0, visible: false, animate: false, ready: false });
  const searchString = searchParams.toString();
  const user = data.users.find((item) => item.id === data.currentUserId);
  const displayName = session?.user?.name || userName || (mockWorkspace ? user?.name : null) || "—";
  const canonicalContext = resolveCanonicalRouteContext(pathname);
  const mockShell = mockWorkspace && !(isTeacher && apiMode("bworkspace") === "real") && !canonicalContext.projectId && !canonicalContext.courseId;
  const context = mockShell ? resolveObjectContext(data, pathname) : canonicalContext;
  const defaultCourse = mockShell ? data.courses.find((item) => item.teacherId === data.currentUserId) ?? data.courses[0] : undefined;
  const navCourseId = context.courseId ?? defaultCourse?.id;
  const projectMode = kind === "student" && pathname.startsWith("/projects/") && Boolean(context.projectId);
  const isGlobalStudentTopNav = kind === "student" && !projectMode && role !== "teacher" && role !== "ta";
  const supportsCollapsibleRail = kind !== "admin" && !isGlobalStudentTopNav;
  const railCollapsed = supportsCollapsibleRail ? storedRailCollapsed : false;

  useEffect(() => {
    return () => {
      if (railAnimTimerRef.current !== null) {
        window.clearTimeout(railAnimTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (typeof navigator === "undefined") return;
    const platform = navigator.platform || navigator.userAgent || "";
    if (!/Mac|iPhone|iPad|iPod/i.test(platform)) {
      setShortcutHint("Ctrl K");
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      if (isTeacher) {
        if (teacherSwitcherOpen) {
          event.preventDefault();
          setTeacherSwitcherOpen(false);
          return;
        }
        const target = event.target as HTMLElement | null;
        const tag = target?.tagName;
        const isEditable =
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          Boolean(target?.isContentEditable);
        if (isEditable) return;
        event.preventDefault();
        setTeacherSwitcherOpen(true);
        return;
      }

      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      const isEditable =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        Boolean(target?.isContentEditable);
      if (isEditable) return;

      const input = searchInputRef.current;
      if (!input || input.getClientRects().length === 0) return;
      event.preventDefault();
      input.focus({ preventScroll: true });
      input.select();
      if (input.value.trim()) {
        setSearchFoldSnapshot(null);
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isTeacher, teacherSwitcherOpen]);

  const toggleRail = () => {
    if (!supportsCollapsibleRail) return;
    setRailAnimating(true);
    if (railAnimTimerRef.current !== null) {
      window.clearTimeout(railAnimTimerRef.current);
    }
    railAnimTimerRef.current = window.setTimeout(() => {
      setRailAnimating(false);
      railAnimTimerRef.current = null;
    }, 640);
    setRailCollapsedGlobal(!storedRailCollapsed);
  };

  const teacherTopLinks: NavItem[] = useMemo(
    () => [{ label: t("home"), href: "/home", icon: Home }],
    [t],
  );
  const teacherTeachingLinks: NavItem[] = useMemo(() => {
    void locale;
    return [
      { label: tr("教师工作台"), href: "/teacher/dashboard", icon: Activity },
      {
        label: tr("我的班级"),
        href: "/teacher/courses",
        icon: BookOpen,
        matchPrefixes: ["/teacher/courses"],
      },
    ];
  }, [locale]);
  const teacherPersonalLinks: NavItem[] = useMemo(
    () => [
      { label: t("myProjects"), href: "/projects", icon: FolderKanban, matchPrefixes: ["/projects/new"] },
      { label: t("myCourses"), href: "/courses", icon: BookOpen, matchPrefixes: ["/courses/join"] },
      { label: t("actionItems"), href: "/action-items", icon: CheckSquare },
      { label: t("notifications"), href: "/notifications", icon: Bell, badge: unreadCount },
      { label: t("activity"), href: "/activity", icon: Activity },
    ],
    [t, unreadCount],
  );
  const topNavLinks = useMemo(
    () => [
      { href: "/home", label: t("home"), active: pathname === "/home" },
      { href: "/projects", label: t("myProjects"), active: pathname === "/projects" || pathname === "/projects/new" },
      { href: "/courses", label: t("myCourses"), active: pathname === "/courses" || pathname.startsWith("/courses/") },
    ],
    [pathname, t],
  );
  const sidebarScopeKey = projectMode && context.projectId
    ? `project:${context.projectId}`
    : `global:${kind}`;
  const pillMemoryKey = `${sidebarScopeKey}:${railCollapsed ? "rail" : "full"}`;

  const [shouldAnimateNavEnter, setShouldAnimateNavEnter] = useState<boolean>(() => {
    if (!recentSidebarNav) return true;
    return recentSidebarNav.scope !== sidebarScopeKey || Date.now() - recentSidebarNav.at > 5000;
  });
  const prevScopeKeyRef = useRef(sidebarScopeKey);

  useIsomorphicLayoutEffect(() => {
    if (prevScopeKeyRef.current !== sidebarScopeKey) {
      prevScopeKeyRef.current = sidebarScopeKey;
      const isSameScopeClick = Boolean(
        recentSidebarNav &&
        recentSidebarNav.scope === sidebarScopeKey &&
        Date.now() - recentSidebarNav.at <= 5000,
      );
      setShouldAnimateNavEnter(!isSameScopeClick);
    }
  }, [sidebarScopeKey]);

  useIsomorphicLayoutEffect(() => {
    const navEl = navRef.current;
    if (!navEl) return;
    const savedTop = readSidebarScroll(sidebarScopeKey);
    const maxTop = Math.max(0, navEl.scrollHeight - navEl.clientHeight);
    const targetTop = Math.min(savedTop, maxTop);
    if (navEl.scrollTop !== targetTop) {
      restoringNavScrollRef.current = true;
      navEl.scrollTop = targetTop;
      restoringNavScrollRef.current = false;
    }
  }, [sidebarScopeKey, pathname, searchString]);

  const handleNavScroll = () => {
    if (restoringNavScrollRef.current || !navRef.current) return;
    writeSidebarScroll(sidebarScopeKey, navRef.current.scrollTop);
  };

  const persistCurrentNavScroll = () => {
    if (!navRef.current) return;
    writeSidebarScroll(sidebarScopeKey, navRef.current.scrollTop);
  };

  const measureNavPill = useCallback(
    (animate: boolean) => {
      const navEl = navRef.current;
      if (!navEl) return;
      const activeLink = navEl.querySelector<HTMLElement>(".gp-nav-link.active");
      if (!activeLink || activeLink.closest('.gp-nav-group[data-open="false"]')) {
        setNavPill((prev) => {
          if (!prev.visible && prev.ready) return prev;
          return { ...prev, visible: false, animate, ready: true };
        });
        return;
      }
      let top = 0;
      let left = 0;
      let cur: HTMLElement | null = activeLink;
      while (cur && cur !== navEl) {
        top += cur.offsetTop;
        left += cur.offsetLeft;
        const parent = cur.offsetParent as HTMLElement | null;
        if (!parent || !navEl.contains(parent)) break;
        cur = parent;
      }
      const width = activeLink.offsetWidth;
      const height = activeLink.offsetHeight;
      if (width <= 0 || height <= 0) return;
      lastPillRectMemory.set(pillMemoryKey, { top, left, width, height });
      setNavPill((prev) => {
        if (
          prev.ready &&
          prev.visible &&
          prev.top === top &&
          prev.left === left &&
          prev.width === width &&
          prev.height === height &&
          prev.animate === animate
        ) {
          return prev;
        }
        return { top, left, width, height, visible: true, animate, ready: true };
      });
    },
    [pillMemoryKey],
  );

  useIsomorphicLayoutEffect(() => {
    if (isGlobalStudentTopNav) return;
    const navEl = navRef.current;
    if (!navEl) return;
    let rafId = 0;
    const isScopeInit = hasMeasuredPillRef.current !== pillMemoryKey;
    if (isScopeInit) {
      hasMeasuredPillRef.current = pillMemoryKey;
      const prev = lastPillRectMemory.get(pillMemoryKey);
      if (prev) {
        setNavPill({ ...prev, visible: true, animate: false, ready: true });
        rafId = window.requestAnimationFrame(() => measureNavPill(true));
      } else {
        measureNavPill(false);
      }
    } else {
      measureNavPill(true);
    }
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [isGlobalStudentTopNav, measureNavPill, pathname, searchString, pillMemoryKey, railCollapsed, openProjectGroups, mobileOpen, locale]);

  useEffect(() => {
    if (isGlobalStudentTopNav || typeof ResizeObserver === "undefined") return;
    const navEl = navRef.current;
    const sidebarEl = sidebarRef.current;
    if (!navEl) return;
    let initialRun = true;
    const ro = new ResizeObserver(() => {
      if (initialRun) {
        initialRun = false;
        return;
      }
      measureNavPill(false);
    });
    if (sidebarEl) ro.observe(sidebarEl);
    ro.observe(navEl);
    navEl.querySelectorAll(".gp-nav-group-shell").forEach((shellEl) => ro.observe(shellEl));
    return () => ro.disconnect();
  }, [isGlobalStudentTopNav, measureNavPill, sidebarScopeKey, projectMode]);

  const activeTopHref = topNavLinks.find((item) => item.active)?.href ?? null;
  const targetTopHref = hoveredTopHref ?? activeTopHref;

  const measureTopNavBar = useCallback(
    (animate: boolean) => {
      const container = topNavRef.current;
      if (!container || !targetTopHref) {
        setTopNavBar((prev) => (prev.visible || !prev.ready ? { ...prev, visible: false, ready: true } : prev));
        return;
      }
      const links = Array.from(container.querySelectorAll<HTMLAnchorElement>("a[data-top-href]"));
      const target = links.find((el) => el.dataset.topHref === targetTopHref);
      if (!target || target.offsetWidth <= 0) {
        setTopNavBar((prev) => (prev.visible || !prev.ready ? { ...prev, visible: false, ready: true } : prev));
        return;
      }
      const inset = 10;
      const width = Math.max(12, target.offsetWidth - inset * 2);
      const left = target.offsetLeft + inset;
      setTopNavBar((prev) => {
        const nextAnimate = prev.ready ? animate : false;
        if (
          prev.ready &&
          prev.visible &&
          prev.left === left &&
          prev.width === width &&
          prev.animate === nextAnimate
        ) {
          return prev;
        }
        return { left, width, visible: true, animate: nextAnimate, ready: true };
      });
    },
    [targetTopHref],
  );

  useIsomorphicLayoutEffect(() => {
    if (!isGlobalStudentTopNav) return;
    measureTopNavBar(true);
  }, [isGlobalStudentTopNav, measureTopNavBar, locale, pathname]);

  useEffect(() => {
    if (!isGlobalStudentTopNav || typeof ResizeObserver === "undefined") return;
    const container = topNavRef.current;
    if (!container) return;
    let initialRun = true;
    const ro = new ResizeObserver(() => {
      if (initialRun) {
        initialRun = false;
        return;
      }
      measureTopNavBar(false);
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, [isGlobalStudentTopNav, measureTopNavBar]);
  const queryClient = useQueryClient();
  const subscribeQueryCache = useCallback(
    (onStoreChange: () => void) => queryClient.getQueryCache().subscribe(onStoreChange),
    [queryClient],
  );
  const cachedCContextState = useSyncExternalStore(
    subscribeQueryCache,
    () =>
      context.projectId
        ? queryClient.getQueryState<{ project?: { name?: string } }>([
            "c-project-context",
            userId,
            context.projectId,
          ])
        : undefined,
    () => undefined,
  );
  const cachedBOverviewState = useSyncExternalStore(
    subscribeQueryCache,
    () =>
      context.projectId
        ? queryClient.getQueryState<{ name?: string; project?: { name?: string } }>([
            "b-project-overview",
            userId,
            context.projectId,
          ])
        : undefined,
    () => undefined,
  );
  const [switcherOpen, setSwitcherOpen] = useState(false);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (teacherSwitcherOpen || switcherOpen || searchOpen) return;
      if (
        document.querySelector(
          '[role="dialog"], [role="alertdialog"], [data-radix-popper-content-wrapper], .u448-portal.is-open, .u408.is-open',
        )
      ) {
        return;
      }
      event.preventDefault();
      setMobileOpen(false);
      mobileMenuBtnRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileOpen, searchOpen, switcherOpen, teacherSwitcherOpen]);
  const dailyClient = useMemo(() => createCClient(), []);
  const cachedHome = useQuery<{ projects?: { id: string; name: string }[] }>({
    queryKey: ["c-home-summary", userId],
    queryFn: () => dailyClient.homeSummary(),
    enabled: projectMode && switcherOpen && !mockShell && apiMode("daily") === "real",
    staleTime: 30_000,
    retry: false,
  });
  const switcherProjects = mockShell
    ? data.projects.map((item) => ({ id: item.id, name: item.name }))
    : (cachedHome.data?.projects ?? []);
  const resolvedProjectName =
    context.projectName ??
    (cachedCContextState?.status === "success" && !cachedCContextState.error
      ? cachedCContextState.data?.project?.name
      : undefined) ??
    (cachedBOverviewState?.status === "success" && !cachedBOverviewState.error
      ? (cachedBOverviewState.data?.name ?? cachedBOverviewState.data?.project?.name)
      : undefined) ??
    (cachedCContextState?.status !== "error" && cachedBOverviewState?.status !== "error"
      ? cachedHome.data?.projects?.find((item) => item.id === context.projectId)?.name
      : undefined);

  const globalLinks = [
    { key: "home", href: "/home", icon: Home },
    { key: "myProjects", href: "/projects", icon: FolderKanban },
    { key: "myCourses", href: "/courses", icon: BookOpen },
    { key: "actionItems", href: "/action-items", icon: CheckSquare },
    { key: "notifications", href: "/notifications", icon: Bell },
    { key: "activity", href: "/activity", icon: Activity },
  ];
  const globalNav: NavItem[] = globalLinks.map((item) => ({ label: t(item.key), href: item.href, icon: item.icon }));

  const adminNavGroups: AdminNavGroup[] = useMemo(() => kind === "admin" ? [
    {
      label: t("adminGroups.platform"),
      items: [
        { label: t("adminItems.overview"), href: "/admin", icon: Home },
        { label: t("adminItems.users"), href: "/admin/users", icon: Users },
        {
          label: t("adminItems.teacherVerifications"),
          href: "/admin/teacher-verifications",
          icon: ShieldCheck,
          matchPrefixes: ["/admin/teacher-verifications", "/admin/teacher-reviews"],
        },
        { label: t("adminItems.courses"), href: "/admin/courses", icon: BookOpen },
        { label: t("adminItems.accessRequests"), href: "/admin/access-requests", icon: ShieldCheck },
      ],
    },
    {
      label: t("adminGroups.operations"),
      items: [
        { label: t("adminItems.logs"), href: "/admin/logs", icon: FileClock },
        { label: t("adminItems.aiUsage"), href: "/admin/ai-usage", icon: Activity },
      ],
    },
  ] : [], [kind, t]);

  const nav: NavItem[] = useMemo(() => {
    const map = (items: { label: string; href: string; iconKey: string }[], namespace: string): NavItem[] =>
      items.map((item) => ({
        label: t(`${namespace}.${item.label.toLowerCase()}`),
        href: item.href,
        icon: iconByKey[item.iconKey] ?? Folder,
        ignoreSearch: item.href.includes("?"),
      }));
    if (kind === "admin") return [];
    const teacherDashboard: NavItem = { label: tr("教师工作台"), href: "/teacher/dashboard", icon: Activity };
    const myClasses: NavItem = { label: tr("我的班级"), href: "/teacher/courses", icon: BookOpen };
    const teacherGlobal = role === "teacher" || role === "ta" ? [teacherDashboard, myClasses, ...globalNav] : globalNav;
    const isGlobalTeacherRoute = pathname === "/teacher/dashboard" || pathname === "/teacher/courses";
    if (kind === "teacher") return navCourseId && !isGlobalTeacherRoute ? map(teacherNavItems(navCourseId), "teacher") : [teacherDashboard, myClasses, ...globalNav];
    return teacherGlobal;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, navCourseId, projectMode, context.projectId, role, pathname, t]);

  const projectGroups: ProjectNavSectionGroup[] = useMemo(() => {
    if (!projectMode || !context.projectId) return [];
    return projectNavGroups(context.projectId).map((group) => ({
      ...group,
      items: group.items.map((item) => ({
        label: t(`project.${item.label.toLowerCase()}`),
        href: item.href,
        icon: iconByKey[item.iconKey] ?? Folder,
        ignoreSearch: item.href.includes("?"),
      })),
    }));
  }, [context.projectId, projectMode, t]);

  useEffect(() => {
    const trimmed = search.trim();
    if (!trimmed) {
      setDebouncedSearch("");
      setActiveIndex(-1);
      return;
    }
    const timer = window.setTimeout(() => setDebouncedSearch(trimmed), 200);
    return () => window.clearTimeout(timer);
  }, [search]);

  const searchKindLabel = (itemKind: SearchItemKind): string => {
    switch (itemKind) {
      case "course": return ts("searchTypeCourse");
      case "project": return ts("searchTypeProject");
      case "task": return ts("searchTypeTask");
      case "evidence": return ts("searchTypeEvidence");
      case "file": return ts("searchTypeFile");
      case "user": return ts("searchTypeUser");
    }
  };

  const remoteSearch = useQuery({
    queryKey: ["global-search", userId, debouncedSearch],
    queryFn: ({ signal }) => globalSearchApi.search(debouncedSearch, signal),
    enabled: !mockShell && debouncedSearch.length >= 1,
    staleTime: 10_000,
    retry: false,
  });

  const searchResults = useMemo<SearchDisplayItem[]>(() => {
    if (!search.trim()) return [];
    if (!mockShell) {
      return (remoteSearch.data?.items ?? []).map((item) => ({
        id: `${item.kind}-${item.id}`,
        kind: item.kind,
        label: item.title,
        subtitle: item.subtitle ?? null,
        type: searchKindLabel(item.kind),
        href: item.href,
      }));
    }
    const term = search.toLowerCase();
    return [
      ...data.projects.filter((item) => item.name.toLowerCase().includes(term)).map((item) => ({ id: `project-${item.id}`, kind: "project" as SearchItemKind, label: item.name, subtitle: null, type: ts("searchTypeProject"), href: `/projects/${item.id}` })),
      ...data.tasks.filter((item) => item.title.toLowerCase().includes(term)).map((item) => ({ id: `task-${item.id}`, kind: "task" as SearchItemKind, label: item.title, subtitle: null, type: ts("searchTypeTask"), href: `/projects/${item.projectId}/tasks/${item.id}` })),
      ...data.courses.filter((item) => item.name.toLowerCase().includes(term)).map((item) => ({ id: `course-${item.id}`, kind: "course" as SearchItemKind, label: item.name, subtitle: null, type: ts("searchTypeCourse"), href: "/courses" })),
    ].slice(0, 8);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.courses, data.projects, data.tasks, mockShell, remoteSearch.data, search, ts]);

  const isSearchDropdownOpen = Boolean(searchOpen && search.trim());
  const isSearchLoading = !mockShell && (debouncedSearch !== search.trim() || remoteSearch.isFetching);
  const isSearchError = !mockShell && remoteSearch.isError;
  const searchListboxId = `${searchBaseId}-search-listbox`;

  const closeSearchDropdown = useCallback(
    (clearQuery: boolean) => {
      if (searchOpen && search.trim()) {
        setSearchFoldSnapshot({
          query: search,
          loading: !mockShell && (debouncedSearch !== search.trim() || remoteSearch.isFetching),
          error: !mockShell && remoteSearch.isError,
          results: searchResults,
          activeIndex,
        });
      }
      setSearchOpen(false);
      setActiveIndex(-1);
      if (clearQuery) {
        setSearch("");
        setDebouncedSearch("");
      }
    },
    [activeIndex, debouncedSearch, mockShell, remoteSearch.isError, remoteSearch.isFetching, search, searchOpen, searchResults],
  );

  useEffect(() => {
    if (!searchFoldSnapshot) return;
    const timer = window.setTimeout(() => setSearchFoldSnapshot(null), 220);
    return () => window.clearTimeout(timer);
  }, [searchFoldSnapshot]);

  useEffect(() => {
    if (!isSearchDropdownOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(event.target as Node)) {
        closeSearchDropdown(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [closeSearchDropdown, isSearchDropdownOpen]);

  useIsomorphicLayoutEffect(() => {
    if (!isSearchDropdownOpen) {
      if (!searchFoldSnapshot) {
        hadVisibleSearchPillRef.current = false;
        setSearchPill((prev) => (prev.visible ? { ...prev, visible: false, animate: false } : prev));
      }
      return;
    }
    if (activeIndex < 0 || activeIndex >= searchResults.length) {
      hadVisibleSearchPillRef.current = false;
      setSearchPill((prev) => (prev.visible ? { ...prev, visible: false, animate: false } : prev));
      return;
    }
    const activeEl = searchOptionRefs.current[activeIndex];
    if (!activeEl) {
      hadVisibleSearchPillRef.current = false;
      setSearchPill((prev) => (prev.visible ? { ...prev, visible: false, animate: false } : prev));
      return;
    }
    const top = activeEl.offsetTop;
    const height = activeEl.offsetHeight;
    const animate = hadVisibleSearchPillRef.current;
    hadVisibleSearchPillRef.current = true;
    setSearchPill({ top, height, visible: true, animate });
  }, [isSearchDropdownOpen, searchFoldSnapshot, activeIndex, searchResults.length, debouncedSearch]);

  useEffect(() => {
    if (!isSearchDropdownOpen || lastSearchNavRef.current !== "keyboard" || activeIndex < 0) return;
    const activeEl = searchOptionRefs.current[activeIndex];
    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }, [isSearchDropdownOpen, activeIndex, searchResults.length]);

  const logout = async () => {
    // 真实注销：先获取当前会话 CSRF token 撤销服务端会话，再清理本地状态回登录页
    try {
      const current = await authClient.session().catch(() => null);
      await authClient.logout(current?.csrfToken ?? session?.csrfToken);
    } catch {
      // 即使会话已失效仍继续清理本地状态并回登录页
    } finally {
      mockService.clearWorkspace();
      window.localStorage.removeItem("groupproof-v1-workspace");
      router.push("/login");
      router.refresh();
    }
  };

  const activeSearchView = isSearchDropdownOpen
    ? {
        query: search,
        loading: isSearchLoading,
        error: isSearchError,
        results: searchResults,
        activeIndex,
      }
    : searchFoldSnapshot;

  const searchInputNode = (
    <div ref={searchBoxRef} className={cn("ux u429", isSearchDropdownOpen && "is-open")}>
      <div
        className="gp-search u429-f"
        onClick={(event) => {
          if (!(event.target as HTMLElement).closest("button")) {
            searchInputRef.current?.focus();
          }
        }}
      >
        <Search size={16} aria-hidden="true" />
        <input
          ref={searchInputRef}
          className="u429-in"
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={isSearchDropdownOpen}
          aria-controls={searchListboxId}
          aria-activedescendant={
            isSearchDropdownOpen && activeIndex >= 0 && searchResults[activeIndex]
              ? `${searchBaseId}-opt-${activeIndex}`
              : undefined
          }
          autoComplete="off"
          spellCheck={false}
          value={search}
          onFocus={() => {
            setSearchFoldSnapshot(null);
            setSearchOpen(true);
          }}
          onClick={() => {
            if (!searchOpen && search.trim()) {
              setSearchFoldSnapshot(null);
              setSearchOpen(true);
            }
          }}
          onChange={(event) => {
            setSearchFoldSnapshot(null);
            setSearch(event.target.value);
            setSearchOpen(true);
            setActiveIndex(-1);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              if (isSearchDropdownOpen) {
                event.preventDefault();
                event.stopPropagation();
                closeSearchDropdown(false);
              }
            } else if (event.key === "ArrowDown" && searchResults.length) {
              event.preventDefault();
              lastSearchNavRef.current = "keyboard";
              setSearchFoldSnapshot(null);
              setSearchOpen(true);
              setActiveIndex((prev) => (prev + 1) % searchResults.length);
            } else if (event.key === "ArrowUp" && searchResults.length) {
              event.preventDefault();
              lastSearchNavRef.current = "keyboard";
              setSearchFoldSnapshot(null);
              setSearchOpen(true);
              setActiveIndex((prev) => (prev <= 0 ? searchResults.length - 1 : prev - 1));
            } else if (event.key === "Enter" && isSearchDropdownOpen && activeIndex >= 0 && searchResults[activeIndex]) {
              event.preventDefault();
              const chosen = searchResults[activeIndex];
              closeSearchDropdown(true);
              router.push(chosen.href);
            }
          }}
          placeholder={kind === "admin" ? ts("adminSearchPlaceholder") : ts("searchPlaceholder")}
          aria-label={ts("searchLabel")}
        />
        {search ? (
          <button
            type="button"
            className="u429-clear"
            aria-label={tc("close")}
            onClick={() => {
              closeSearchDropdown(true);
              searchInputRef.current?.focus({ preventScroll: true });
            }}
          >
            <X size={13} aria-hidden="true" />
          </button>
        ) : (
          <kbd className="u429-kb hidden sm:inline-grid" aria-hidden="true">
            {shortcutHint}
          </kbd>
        )}
      </div>
      <div
        className={cn(
          "u429-dd",
          isGlobalStudentTopNav ? "is-align-right" : "is-align-left",
        )}
        aria-hidden={!isSearchDropdownOpen}
        onMouseDown={(event) => event.preventDefault()}
      >
        <div
          id={searchListboxId}
          role={isSearchDropdownOpen ? "listbox" : undefined}
          aria-label={isSearchDropdownOpen ? ts("searchLabel") : undefined}
          className="u429-lb"
        >
          {activeSearchView ? (
            activeSearchView.loading ? (
              <div className="u429-no" role="status">{ts("searching")}</div>
            ) : activeSearchView.error ? (
              <div className="u429-no is-error" role="alert">{ts("searchError")}</div>
            ) : activeSearchView.results.length ? (
              <>
                <span
                  aria-hidden="true"
                  className={cn("u429-pill", !searchPill.animate && "is-instant")}
                  style={
                    {
                      "--py": `${searchPill.top}px`,
                      "--ph": `${searchPill.height}px`,
                      "--po": searchPill.visible ? 1 : 0,
                    } as CSSProperties
                  }
                />
                {activeSearchView.results.map((result, index) => {
                  const isActive = index === activeSearchView.activeIndex;
                  return (
                    <Link
                      key={result.id}
                      ref={(el) => {
                        searchOptionRefs.current[index] = el;
                      }}
                      id={`${searchBaseId}-opt-${index}`}
                      role="option"
                      aria-selected={isActive}
                      href={result.href}
                      style={{ "--i": Math.min(index, 10) } as CSSProperties}
                      onMouseEnter={() => {
                        lastSearchNavRef.current = "mouse";
                        setActiveIndex(index);
                      }}
                      onClick={() => {
                        closeSearchDropdown(true);
                      }}
                      className="u429-o"
                    >
                      <span className="u429-ic" aria-hidden="true">
                        {renderSearchKindIcon(result.kind)}
                      </span>
                      <span className="u429-text">
                        <span className="u429-t">
                          {renderHighlightedMatch(result.label, activeSearchView.query)}
                        </span>
                        {result.subtitle && (
                          <span className="u429-sub">
                            {renderHighlightedMatch(result.subtitle, activeSearchView.query)}
                          </span>
                        )}
                      </span>
                      <span className="u429-m">{result.type}</span>
                      <span className="u429-en" aria-hidden="true">↵</span>
                    </Link>
                  );
                })}
              </>
            ) : (
              <div className="u429-no">{ts("searchNoResult")}</div>
            )
          ) : null}
        </div>
      </div>
    </div>
  );

  let navStaggerIndex = 0;
  const nextNavStyle = (): CSSProperties => ({ "--i": Math.min(navStaggerIndex++, 10) }) as CSSProperties;
  const teacherHasUnread = unreadCount !== null && unreadCount > 0;

  return <div className={cn("gp-shell", kind === "student" && "gp-student-workspace", isGlobalStudentTopNav && "gp-shell-topnav", kind === "admin" && "gp-shell-admin", isTeacher && "gp-teacher-shell")}>
    {!isGlobalStudentTopNav && mobileOpen && (
      <button
        type="button"
        className="lux-mobile-backdrop fixed inset-0 z-[25] bg-[#14233d]/30 md:hidden"
        aria-label={ts("closeMenu")}
        onClick={() => setMobileOpen(false)}
      />
    )}
    {!isGlobalStudentTopNav && <aside
      id="gp-workspace-sidebar"
      ref={sidebarRef}
      data-collapsible={supportsCollapsibleRail ? "true" : undefined}
      data-rail-animating={railAnimating ? "true" : undefined}
      data-nav-enter={shouldAnimateNavEnter ? "true" : undefined}
      className={cn(
        "gp-sidebar",
        kind === "admin" && "admin",
        mobileOpen && "open",
        supportsCollapsibleRail && railCollapsed && "is-collapsed",
      )}
    >
      {supportsCollapsibleRail && (
        <button
          type="button"
          onClick={toggleRail}
          aria-expanded={!railCollapsed}
          aria-controls="gp-workspace-sidebar"
          aria-label={railCollapsed ? tr("展开导航栏") : tr("收起导航栏")}
          title={railCollapsed ? tr("展开导航栏") : tr("收起导航栏")}
          className="u417-tg"
        >
          <svg viewBox="0 0 12 12" aria-hidden="true">
            <path d="M7.5 2.5 4 6l3.5 3.5" />
          </svg>
        </button>
      )}
      <div className="gp-sidebar-header">
        <Link
          href={kind === "admin" ? "/admin" : "/home"}
          className="gp-brand min-w-0"
          onClick={() => setMobileOpen(false)}
          title={tc("appName")}
        >
          <span className="gp-brand-mark shrink-0" />
          <span aria-hidden={railCollapsed || undefined} className="gp-brand-label u417-lb truncate">
            {tc("appName")}
          </span>
        </Link>
        {kind === "admin" && <div className="px-[20px] pb-2 text-[11px] text-[#8fa4bf]">{t("admin")}</div>}
        {projectMode && <div className="gp-project-switcher-wrap"><DropdownMenu open={switcherOpen} onOpenChange={setSwitcherOpen}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="mx-3 mb-2.5 flex w-[calc(100%-24px)] items-center gap-2 rounded-lg border border-slate-200/90 bg-slate-50 px-2.5 py-1.5 text-left text-[12px] font-medium text-slate-700 transition-colors hover:border-slate-300/90 hover:bg-slate-100"
            >
              <Folder size={14} className="shrink-0 text-[var(--gp-action)]" />
              <span className="truncate">{context.courseName ? `${context.courseName} · ` : ""}{resolvedProjectName ?? ts("projectFallback")}</span>
              <ChevronDown size={13} className="ml-auto shrink-0 text-slate-400" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-[236px]">
            <DropdownMenuItem asChild>
              <Link href={`/projects/${context.projectId}`} onClick={() => setMobileOpen(false)}>
                <Folder size={14} className="mr-2 text-[var(--gp-action)]" />
                <span className="truncate font-medium">{resolvedProjectName ?? ts("projectFallback")}</span>
                <Check size={13} className="ml-auto text-[var(--gp-action)]" />
              </Link>
            </DropdownMenuItem>
            {switcherProjects.filter((item) => item.id !== context.projectId).length > 0 && (
              <>
                <div className="my-1 h-px bg-slate-100" />
                {switcherProjects
                  .filter((item) => item.id !== context.projectId)
                  .map((item) => (
                    <DropdownMenuItem key={item.id} asChild>
                      <Link href={`/projects/${encodeURIComponent(item.id)}`} onClick={() => setMobileOpen(false)}>
                        <Folder size={14} className="mr-2 text-slate-400" />
                        <span className="truncate">{item.name}</span>
                      </Link>
                    </DropdownMenuItem>
                  ))}
              </>
            )}
            <div className="my-1 h-px bg-slate-100" />
            <DropdownMenuItem asChild>
              <Link href="/projects/new" onClick={() => setMobileOpen(false)}>
                <Plus size={14} className="mr-2 text-[var(--gp-action)]" />
                <span>新建项目</span>
              </Link>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu></div>}
      </div>
      <nav
        ref={navRef}
        className="gp-nav"
        data-pill-ready={navPill.ready ? "true" : undefined}
        onScroll={handleNavScroll}
        onPointerDown={persistCurrentNavScroll}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          const navEl = navRef.current;
          if (!navEl) return;
          const current = (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>("a.gp-nav-link");
          if (!current) return;
          const links = Array.from(navEl.querySelectorAll<HTMLAnchorElement>("a.gp-nav-link")).filter(
            (el) => el.offsetParent !== null && !el.closest('[inert]'),
          );
          const idx = links.indexOf(current);
          if (idx === -1) return;
          const nextIdx = event.key === "ArrowDown" ? idx + 1 : idx - 1;
          if (!links[nextIdx]) return;
          event.preventDefault();
          links[nextIdx].focus();
        }}
        onClick={(event) => {
          persistCurrentNavScroll();
          if ((event.target as HTMLElement | null)?.closest("a.gp-nav-link")) {
            recentSidebarNav = { scope: sidebarScopeKey, at: Date.now() };
          }
          setMobileOpen(false);
        }}
      >
        {isTeacher ? (
          <>
            {teacherTopLinks.map((item) => (
              <div key={item.href} className="gp-nav-drop" style={nextNavStyle()}>
                <NavLink
                  item={item}
                  label={item.label}
                  pathname={pathname}
                  search={searchString}
                  collapsed={railCollapsed}
                />
              </div>
            ))}
            <div
              aria-hidden={railCollapsed || undefined}
              className="gp-nav-section gp-nav-drop"
              style={nextNavStyle()}
            >
              {tr("教学")}
            </div>
            {teacherTeachingLinks.map((item) => (
              <div key={item.href} className="gp-nav-drop" style={nextNavStyle()}>
                <NavLink
                  item={item}
                  label={item.label}
                  pathname={pathname}
                  search={searchString}
                  collapsed={railCollapsed}
                />
              </div>
            ))}
            <div
              aria-hidden={railCollapsed || undefined}
              className="gp-nav-section gp-nav-drop"
              style={nextNavStyle()}
            >
              {tr("个人")}
            </div>
            {teacherPersonalLinks.map((item) => (
              <div key={item.href} className="gp-nav-drop" style={nextNavStyle()}>
                <NavLink
                  item={item}
                  label={item.label}
                  pathname={pathname}
                  search={searchString}
                  collapsed={railCollapsed}
                  badge={item.badge}
                />
              </div>
            ))}
          </>
        ) : kind === "admin" ? adminNavGroups.map((group) => <div className="gp-nav-group" key={group.label}>
          <div className="gp-nav-section gp-nav-drop" role="heading" aria-level={2} style={nextNavStyle()}>{group.label}</div>
          {group.items.map((item) => (
            <div key={item.href} className="gp-nav-drop" style={nextNavStyle()}>
              <NavLink item={item} label={item.label} pathname={pathname} search={searchString} />
            </div>
          ))}
        </div>) : projectMode ? <>
          <div className="gp-nav-section gp-nav-drop" style={nextNavStyle()}>{t("global")}</div>
          <div className="gp-nav-drop" style={nextNavStyle()}>
            <NavLink item={globalNav[0]} label={globalNav[0].label} pathname={pathname} search="" collapsed={railCollapsed} />
          </div>
          <div className="gp-nav-drop" style={nextNavStyle()}>
            <NavLink item={globalNav[1]} label={globalNav[1].label} pathname={pathname} search="" collapsed={railCollapsed} />
          </div>
          <div className="gp-nav-drop" style={nextNavStyle()}>
            <NavLink item={globalNav[2]} label={globalNav[2].label} pathname={pathname} search="" collapsed={railCollapsed} />
          </div>
          <div className="gp-nav-section gp-nav-drop" style={nextNavStyle()}>{t("currentProject")}</div>
          {projectGroups.map((group) => {
            const collapsible = group.id === "plan" || group.id === "collaborate" || group.id === "review";
            const open = openProjectGroups[group.id] !== false;
            if (!collapsible) return group.items.map((item) => (
              <div key={item.href} className="gp-nav-drop" style={nextNavStyle()}>
                <NavLink item={item} label={item.label} pathname={pathname} search={searchString} collapsed={railCollapsed} />
              </div>
            ));
            const panelId = `project-nav-${group.id}`;
            return <div className="gp-nav-group" key={group.id} data-open={open ? "true" : "false"}>
              <button
                type="button"
                className="gp-nav-group-toggle gp-nav-drop"
                style={nextNavStyle()}
                aria-expanded={open}
                aria-controls={panelId}
                onClick={(event) => {
                  event.stopPropagation();
                  persistCurrentNavScroll();
                  setOpenProjectGroups((current) => ({ ...current, [group.id]: !open }));
                }}
              >
                <span>{t(`projectGroups.${group.label}`)}</span>
                <ChevronDown size={13} aria-hidden="true" className={cn("gp-nav-group-chevron", open && "open")} />
              </button>
              <div id={panelId} className="gp-nav-group-shell" inert={!open && !railCollapsed} aria-hidden={!open && !railCollapsed}>
                <div className="gp-nav-group-items">
                  {group.items.map((item, itemIdx) => (
                    <div
                      key={item.href}
                      className="gp-nav-group-item"
                      style={{ "--group-i": itemIdx } as CSSProperties}
                    >
                      <div className="gp-nav-drop" style={nextNavStyle()}>
                        <NavLink item={item} label={item.label} pathname={pathname} search={searchString} collapsed={railCollapsed} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>;
          })}
        </> : nav.map((item) => (
          <div key={item.href} className="gp-nav-drop" style={nextNavStyle()}>
            <NavLink item={item} label={item.label} pathname={pathname} search={searchString} collapsed={railCollapsed} />
          </div>
        ))}
        <span
          aria-hidden="true"
          className={cn(
            "gp-nav-active-pill",
            navPill.visible && "is-visible",
            !navPill.animate && "is-instant",
          )}
          style={{
            width: `${navPill.width}px`,
            height: `${navPill.height}px`,
            transform: `translate3d(${navPill.left}px, ${navPill.top}px, 0)`,
          }}
        />
      </nav>
    </aside>}
    <div className="gp-main">
      <header className="gp-topbar">
        <div className={cn("gp-topbar-inner", isGlobalStudentTopNav && "gp-topbar-inner-centered")}>
          <div className={cn("gp-topbar-left", (isTeacher || !isGlobalStudentTopNav) && "min-w-0 flex-1")}>
            <button
              ref={mobileMenuBtnRef}
              type="button"
              className={cn("gp-icon-button gp-mobile-menu lux-burger-btn", mobileOpen && "is-open")}
              onClick={() => setMobileOpen(!mobileOpen)}
              aria-label={mobileOpen ? ts("closeMenu") : ts("openMenu")}
              title={mobileOpen ? ts("closeMenu") : ts("openMenu")}
              aria-expanded={mobileOpen}
              aria-controls={isGlobalStudentTopNav ? "gp-topnav-mobile-drawer" : "gp-workspace-sidebar"}
            >
              <TwoBarToggleGlyph />
            </button>
            {isTeacher ? (
              <button
                type="button"
                onClick={() => setTeacherSwitcherOpen(true)}
                aria-label={tr("快速跳转")}
                className="ux u429-trigger u429-f"
              >
                <Search size={16} aria-hidden="true" />
                <span className="u429-trigger-text">{tr("搜索班级、模块或学生...")}</span>
                <kbd className="u429-kb hidden sm:inline-grid" aria-hidden="true">
                  {shortcutHint}
                </kbd>
              </button>
            ) : isGlobalStudentTopNav ? (
              <>
                <Link href="/home" className="gp-topnav-brand" onClick={() => setMobileOpen(false)}>
                  <span className="gp-brand-mark" />
                  <span>{tc("appName")}</span>
                </Link>
                <nav
                  ref={topNavRef}
                  aria-label={t("global")}
                  className="gp-topnav-links"
                  data-indicator-ready={topNavBar.ready ? "true" : undefined}
                  onMouseLeave={() => setHoveredTopHref(null)}
                  onBlur={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                      setHoveredTopHref(null);
                    }
                  }}
                >
                  {topNavLinks.map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      data-top-href={item.href}
                      aria-current={item.active ? "page" : undefined}
                      onMouseEnter={() => setHoveredTopHref(item.href)}
                      onFocus={() => setHoveredTopHref(item.href)}
                      className={cn("gp-topnav-link", item.active && "active")}
                    >
                      {item.label}
                    </Link>
                  ))}
                  <span
                    aria-hidden="true"
                    className={cn(
                      "gp-topnav-indicator",
                      topNavBar.visible && "is-visible",
                      !topNavBar.animate && "is-instant",
                    )}
                    style={{
                      width: `${topNavBar.width}px`,
                      transform: `translateX(${topNavBar.left}px)`,
                    }}
                  />
                </nav>
              </>
            ) : (
              searchInputNode
            )}
          </div>
          <div className={cn("gp-topbar-right", (isTeacher || !isGlobalStudentTopNav) && "shrink-0")}>
            {isGlobalStudentTopNav && searchInputNode}
            {kind === "admin" && <AdminEnvironmentSwitcher />}
            <LanguageSwitcher compact />
            {!isTeacher && <span className={cn("gp-topbar-link hidden", isGlobalStudentTopNav ? "xl:inline" : "lg:inline")}>{ts("helpCenter")}</span>}
            {isTeacher ? (
              <Link
                href="/notifications"
                className={cn("gp-icon-button relative", teacherHasUnread && "lux-bell-unread")}
                aria-label={ts("notifications")}
                title={unreadCount === null ? tr("未读数暂不可用") : tr("未读通知 {0} 条", { 0: unreadCount })}
              >
                <Bell size={18} />
                {teacherHasUnread && (
                  <span
                    data-testid="unread-notification-dot"
                    className="lux-unread-dot absolute right-[5px] top-[4px] h-[6px] w-[6px] rounded-full bg-[#ec4d5d]"
                  />
                )}
              </Link>
            ) : (
              <NotificationCenterPopover userId={userId} realInbox={realInbox} unreadCount={unreadCount} pathname={pathname} />
            )}
            <AccountMenu408
              displayName={displayName}
              subtitle={mockWorkspace && user?.email ? `${ts(`roles.${role}`)} · ${user.email}` : ts(`roles.${role}`)}
              accountCenterLabel={ts("accountCenter")}
              activityLabel={t("activity")}
              securityLabel={tr("账号安全")}
              logoutLabel={ts("logout")}
              menuLabel={tr("打开个人中心菜单")}
              onNavigate={(href) => router.push(href)}
              onLogout={logout}
            />
            {demoMode && (
              <select className="hidden max-w-[86px] rounded-[5px] border border-[#e0e6ef] bg-white px-1.5 py-1.5 text-[11px] text-[#53637d] lg:inline" aria-label={ts("switchDemoRole")} title={ts("switchDemoRole")} value={role} onChange={(event) => setRole(event.target.value as Role)}>
                {(["student", "leader", "teacher", "ta", "admin"] as Role[]).map((value) => <option key={value} value={value}>{ts(`roles.${value}`)}</option>)}
              </select>
            )}
          </div>
        </div>
      </header>
      {isGlobalStudentTopNav && (
        <nav
          id="gp-topnav-mobile-drawer"
          aria-label={t("global")}
          aria-hidden={!mobileOpen}
          inert={!mobileOpen}
          className={cn("gp-topnav-mobile-drawer", mobileOpen && "is-open")}
        >
          <div className="gp-topnav-mobile-drawer-inner">
            <div className="mx-auto flex max-w-6xl flex-col gap-1 px-4 py-2.5">
              {topNavLinks.map((item, idx) => (
                <div key={item.href} className="gp-topnav-drawer-item" style={{ "--i": idx } as CSSProperties}>
                  <Link
                    href={item.href}
                    aria-current={item.active ? "page" : undefined}
                    onClick={() => setMobileOpen(false)}
                    className={cn("gp-nav-link", item.active && "active")}
                  >
                    <span>{item.label}</span>
                  </Link>
                </div>
              ))}
              <div className="gp-topnav-drawer-item my-1 h-px bg-slate-100" style={{ "--i": topNavLinks.length } as CSSProperties} />
              <div className="gp-topnav-drawer-item" style={{ "--i": topNavLinks.length + 1 } as CSSProperties}>
                <Link href="/action-items" onClick={() => setMobileOpen(false)} className={cn("gp-nav-link", pathname === "/action-items" && "active")}>
                  <CheckSquare size={15} className="shrink-0" />
                  <span>{t("actionItems")}</span>
                </Link>
              </div>
              <div className="gp-topnav-drawer-item" style={{ "--i": topNavLinks.length + 2 } as CSSProperties}>
                <Link href="/notifications" onClick={() => setMobileOpen(false)} className={cn("gp-nav-link", pathname === "/notifications" && "active")}>
                  <Bell size={15} className="shrink-0" />
                  <span>{t("notifications")}</span>
                </Link>
              </div>
              <div className="gp-topnav-drawer-item" style={{ "--i": topNavLinks.length + 3 } as CSSProperties}>
                <Link href="/activity" onClick={() => setMobileOpen(false)} className={cn("gp-nav-link", pathname === "/activity" && "active")}>
                  <Activity size={15} className="shrink-0" />
                  <span>{t("activity")}</span>
                </Link>
              </div>
            </div>
          </div>
        </nav>
      )}
      <main className="gp-content">{children}</main>
    </div>
    {isTeacher && (
      <TeacherQuickSwitcher
        open={teacherSwitcherOpen}
        onOpenChange={setTeacherSwitcherOpen}
        navCourseId={navCourseId}
        mockShell={mockShell}
        mockCourses={data.courses}
      />
    )}
  </div>;
}

export function WorkspaceShell({ children, kind }: { children: ReactNode; kind: "student" | "teacher" | "admin" }) {
  const isTeacher = kind === "teacher";
  return (
    <GpThemeScopeProvider scope={isTeacher ? "teacher" : "default"}>
      {isTeacher ? (
        <TeacherWorkbenchProvider>
          <WorkspaceShellInner kind={kind}>{children}</WorkspaceShellInner>
        </TeacherWorkbenchProvider>
      ) : (
        <WorkspaceShellInner kind={kind}>{children}</WorkspaceShellInner>
      )}
    </GpThemeScopeProvider>
  );
}
