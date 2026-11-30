"use client";

/* TeacherQuickSwitcher — quick jump dialog with Lucian UX/UI Prompt #429 search autocomplete styling & spring highlight */

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Bell,
  BookOpen,
  CheckSquare,
  ClipboardList,
  Folder,
  Home,
  ListTree,
  Search,
  Settings,
  Shield,
  ShieldCheck,
  UserRound,
  Users,
  X,
} from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/shared/components/ui/dialog";
import { tr } from "@/shared/i18n/tr";
import { cn } from "@/shared/lib/utils";
import { useWorkspace } from "@/shared/lib/workspace";
import { teacherClassesApi, teacherKeys, type RosterStudent } from "@/teacher/api/teacher-client";
import { useTeacherWorkbench } from "@/teacher/components/TeacherWorkbenchContext";
import { useTeacherPermissions } from "@/teacher/hooks/use-teacher-permissions";
import "@/shared/components/lux/search-autocomplete.css";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? React.useLayoutEffect : React.useEffect;

function renderHighlightedMatch(text: string, query: string): React.ReactNode {
  const needle = query.trim();
  if (!needle) return text;
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const parts: React.ReactNode[] = [];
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

interface QuickEntry {
  id: string;
  section: string;
  label: string;
  subtitle?: string;
  icon: typeof Home;
  onSelect: () => void;
}

type RecentIconKey =
  | "home"
  | "users"
  | "check-square"
  | "shield-check"
  | "list-tree"
  | "activity"
  | "settings"
  | "clipboard-list"
  | "folder"
  | "bell"
  | "shield"
  | "book-open"
  | "user-round";

const RECENT_ICONS: Record<RecentIconKey, typeof Home> = {
  home: Home,
  users: Users,
  "check-square": CheckSquare,
  "shield-check": ShieldCheck,
  "list-tree": ListTree,
  activity: Activity,
  settings: Settings,
  "clipboard-list": ClipboardList,
  folder: Folder,
  bell: Bell,
  shield: Shield,
  "book-open": BookOpen,
  "user-round": UserRound,
};

interface StoredRecentItem {
  id: string;
  label: string;
  subtitle?: string;
  section: string;
  href?: string;
  kind: "route" | "student";
  studentId?: string;
  iconKey: RecentIconKey;
}

const MAX_RECENT_ITEMS = 3;

function getRecentStorageKey(userId?: string): string {
  return `gp-teacher-recent-searches:${userId || "anon"}`;
}

function readRecentItems(storageKey: string): StoredRecentItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: StoredRecentItem[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      if (
        typeof obj.id !== "string" ||
        typeof obj.label !== "string" ||
        (obj.kind !== "route" && obj.kind !== "student")
      ) {
        continue;
      }
      if (obj.kind === "route" && typeof obj.href !== "string") continue;
      if (obj.kind === "student" && typeof obj.studentId !== "string") continue;
      const iconKey =
        typeof obj.iconKey === "string" && obj.iconKey in RECENT_ICONS
          ? (obj.iconKey as RecentIconKey)
          : obj.kind === "student"
            ? "user-round"
            : "activity";
      valid.push({
        id: obj.id,
        label: obj.label,
        subtitle: typeof obj.subtitle === "string" ? obj.subtitle : undefined,
        section: typeof obj.section === "string" ? obj.section : "",
        href: typeof obj.href === "string" ? obj.href : undefined,
        kind: obj.kind,
        studentId: typeof obj.studentId === "string" ? obj.studentId : undefined,
        iconKey,
      });
      if (valid.length >= MAX_RECENT_ITEMS) break;
    }
    return valid;
  } catch {
    return [];
  }
}

function writeRecentItems(storageKey: string, items: StoredRecentItem[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(items.slice(0, MAX_RECENT_ITEMS)));
  } catch {
    // Ignore storage write failures (private browsing / quota).
  }
}

function QuickSwitcherList({
  entries,
  selectedIndex,
  query,
  listboxId,
  baseId,
  navSourceRef,
  onSelectIndex,
}: {
  entries: QuickEntry[];
  selectedIndex: number;
  query: string;
  listboxId: string;
  baseId: string;
  navSourceRef: React.MutableRefObject<"keyboard" | "mouse">;
  onSelectIndex: (idx: number) => void;
}) {
  const optionRefs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const hadVisiblePillRef = React.useRef(false);
  const [pillState, setPillState] = React.useState<{
    top: number;
    height: number;
    visible: boolean;
    animate: boolean;
  }>({ top: 0, height: 40, visible: false, animate: false });

  useIsomorphicLayoutEffect(() => {
    if (entries.length === 0 || selectedIndex < 0 || selectedIndex >= entries.length) {
      hadVisiblePillRef.current = false;
      setPillState((prev) => (prev.visible ? { ...prev, visible: false, animate: false } : prev));
      return;
    }
    const activeEl = optionRefs.current[selectedIndex];
    if (!activeEl) {
      hadVisiblePillRef.current = false;
      setPillState((prev) => (prev.visible ? { ...prev, visible: false, animate: false } : prev));
      return;
    }
    const top = activeEl.offsetTop;
    const height = activeEl.offsetHeight;
    const animate = hadVisiblePillRef.current;
    hadVisiblePillRef.current = true;
    setPillState({ top, height, visible: true, animate });
  }, [entries.length, query, selectedIndex]);

  React.useEffect(() => {
    if (navSourceRef.current !== "keyboard") return;
    const activeEl = optionRefs.current[selectedIndex];
    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }, [entries.length, navSourceRef, selectedIndex]);

  return (
    <div id={listboxId} className="u429-lb space-y-0.5" role="listbox" aria-label={tr("快速跳转")}>
      <span
        aria-hidden="true"
        className={cn("u429-pill", !pillState.animate && "is-instant")}
        style={
          {
            "--py": `${pillState.top}px`,
            "--ph": `${pillState.height}px`,
            "--po": pillState.visible ? 1 : 0,
          } as React.CSSProperties
        }
      />
      {entries.map((entry, idx) => {
        const Icon = entry.icon;
        const active = idx === selectedIndex;
        return (
          <button
            key={entry.id}
            id={`${baseId}-opt-${idx}`}
            ref={(el) => {
              optionRefs.current[idx] = el;
            }}
            type="button"
            role="option"
            aria-selected={active}
            style={{ "--i": Math.min(idx, 8) } as React.CSSProperties}
            onMouseEnter={() => {
              navSourceRef.current = "mouse";
              onSelectIndex(idx);
            }}
            onClick={entry.onSelect}
            className="u429-o"
          >
            <span className="u429-ic" aria-hidden="true">
              <Icon size={14} aria-hidden="true" />
            </span>
            <span className="u429-text">
              <span className="u429-t">
                {renderHighlightedMatch(entry.label, query)}
              </span>
              {entry.subtitle && (
                <span className="u429-sub">
                  {renderHighlightedMatch(entry.subtitle, query)}
                </span>
              )}
            </span>
            <span className="u429-m">
              {entry.section}
            </span>
            <span className="u429-en" aria-hidden="true">↵</span>
          </button>
        );
      })}
    </div>
  );
}

export function TeacherQuickSwitcher({
  open,
  onOpenChange,
  navCourseId,
  mockShell,
  mockCourses,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  navCourseId?: string;
  mockShell: boolean;
  mockCourses: { id: string; name: string; code?: string; semester?: string }[];
}) {
  const router = useRouter();
  const { userId } = useWorkspace();
  const workbench = useTeacherWorkbench();
  const perms = useTeacherPermissions(navCourseId ?? "");
  const [query, setQuery] = React.useState("");
  const [selectedIndex, setSelectedIndex] = React.useState(0);
  const [shortcutHint, setShortcutHint] = React.useState("⌘K");
  const [recentItems, setRecentItems] = React.useState<StoredRecentItem[]>([]);
  const baseId = React.useId();
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const lastNavSourceRef = React.useRef<"keyboard" | "mouse">("keyboard");
  const storageKey = getRecentStorageKey(userId);

  React.useEffect(() => {
    if (typeof navigator === "undefined") return;
    const platform = navigator.platform || navigator.userAgent || "";
    if (!/Mac|iPhone|iPad|iPod/i.test(platform)) {
      setShortcutHint("Ctrl K");
    }
  }, []);

  const classesQuery = useQuery({
    queryKey: teacherKeys.classes(userId, "all", ""),
    queryFn: () => teacherClassesApi.list("all", ""),
    enabled: open && !mockShell,
    retry: false,
    staleTime: 60_000,
  });

  React.useEffect(() => {
    if (open) {
      setRecentItems(readRecentItems(storageKey));
      setQuery("");
      setSelectedIndex(0);
      lastNavSourceRef.current = "keyboard";
      const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
      return () => window.clearTimeout(timer);
    }
  }, [open, storageKey]);

  const recordRecent = React.useCallback(
    (item: StoredRecentItem) => {
      setRecentItems((prev) => {
        const base = prev.length > 0 ? prev : readRecentItems(storageKey);
        const next = [item, ...base.filter((x) => x.id !== item.id)].slice(0, MAX_RECENT_ITEMS);
        writeRecentItems(storageKey, next);
        return next;
      });
    },
    [storageKey],
  );

  const entries = React.useMemo<QuickEntry[]>(() => {
    const term = query.trim().toLowerCase();
    const selectRoute = (item: StoredRecentItem) => {
      recordRecent(item);
      onOpenChange(false);
      if (item.href) {
        router.push(item.href);
      }
    };
    const selectStudent = (item: StoredRecentItem, matchedStudent?: RosterStudent) => {
      recordRecent(item);
      onOpenChange(false);
      const targetStudent =
        matchedStudent ??
        (item.studentId
          ? workbench.rosterStudents.find((s) => s.id === item.studentId && s.status !== "left")
          : undefined);
      if (targetStudent && workbench.openStudentProfile) {
        workbench.openStudentProfile(targetStudent);
      } else if (item.href) {
        router.push(item.href);
      } else if (navCourseId) {
        router.push(`/teacher/courses/${navCourseId}/groups`);
      } else {
        router.push("/teacher/courses");
      }
    };

    const recentSection = tr("最近访问");
    const defaultItems: StoredRecentItem[] = [
      {
        id: "global-dashboard",
        label: "教师工作台",
        section: recentSection,
        href: "/teacher/dashboard",
        kind: "route",
        iconKey: "activity",
      },
      {
        id: "global-courses",
        label: "我的班级",
        section: recentSection,
        href: "/teacher/courses",
        kind: "route",
        iconKey: "book-open",
      },
      {
        id: "global-notifications",
        label: "待办通知",
        section: recentSection,
        href: "/notifications",
        kind: "route",
        iconKey: "bell",
      },
    ];

    if (!term) {
      const sourceItems = recentItems.length > 0 ? recentItems.slice(0, MAX_RECENT_ITEMS) : defaultItems;
      return sourceItems.map((item) => {
        const Icon = RECENT_ICONS[item.iconKey] ?? Activity;
        return {
          id: `recent-${item.id}`,
          section: recentSection,
          label: tr(item.label),
          subtitle: item.subtitle,
          icon: Icon,
          onSelect: () => {
            if (item.kind === "student") {
              selectStudent({ ...item, section: recentSection });
            } else {
              selectRoute({ ...item, section: recentSection });
            }
          },
        };
      });
    }

    const list: QuickEntry[] = [];

    if (navCourseId) {
      const base = `/teacher/courses/${navCourseId}`;
      const section = tr("当前班级功能");
      const courseHubs: { id: string; rawLabel: string; href: string; iconKey: RecentIconKey }[] = [
        { id: "hub-overview", rawLabel: "概览", href: base, iconKey: "home" },
        { id: "hub-groups", rawLabel: "组队与名单", href: `${base}/groups`, iconKey: "users" },
        { id: "hub-actions", rawLabel: "审批与申诉", href: `${base}/actions`, iconKey: "check-square" },
        { id: "hub-member-changes", rawLabel: "成员变动", href: `${base}/member-changes`, iconKey: "users" },
        { id: "hub-appeals", rawLabel: "申诉裁决", href: `${base}/appeals`, iconKey: "shield-check" },
        { id: "hub-projects", rawLabel: "项目与报告", href: `${base}/projects`, iconKey: "list-tree" },
        { id: "hub-reports", rawLabel: "班级数据报告", href: `${base}/reports`, iconKey: "activity" },
        { id: "hub-settings", rawLabel: "课程设置", href: `${base}/settings`, iconKey: "settings" },
        { id: "hub-rules", rawLabel: "规则与模板", href: `${base}/rules`, iconKey: "clipboard-list" },
        { id: "hub-files", rawLabel: "课程资料", href: `${base}/files`, iconKey: "folder" },
        { id: "hub-announcements", rawLabel: "课程公告", href: `${base}/announcements`, iconKey: "bell" },
      ];
      if (perms.isOwner) {
        courseHubs.push({
          id: "hub-staff",
          rawLabel: "助教管理",
          href: `${base}/staff`,
          iconKey: "shield",
        });
      }
      for (const hub of courseHubs) {
        const subtitle = workbench.courseDetail?.name;
        list.push({
          id: hub.id,
          section,
          label: tr(hub.rawLabel),
          subtitle,
          icon: RECENT_ICONS[hub.iconKey],
          onSelect: () =>
            selectRoute({
              id: hub.id,
              label: hub.rawLabel,
              subtitle,
              section,
              href: hub.href,
              kind: "route",
              iconKey: hub.iconKey,
            }),
        });
      }
    }

    const classes = mockShell
      ? mockCourses.map((c) => ({ id: c.id, name: c.name, meta: c.code ?? c.semester }))
      : (classesQuery.data?.items ?? []).map((c) => ({
          id: c.id,
          name: c.name,
          meta: c.semester || c.code,
        }));

    for (const c of classes) {
      const section = tr("我的班级");
      const href = `/teacher/courses/${c.id}`;
      const subtitle = c.meta || undefined;
      list.push({
        id: `course-${c.id}`,
        section,
        label: c.name,
        subtitle,
        icon: BookOpen,
        onSelect: () =>
          selectRoute({
            id: `course-${c.id}`,
            label: c.name,
            subtitle,
            section,
            href,
            kind: "route",
            iconKey: "book-open",
          }),
      });
    }

    if (navCourseId && workbench.rosterStudents.length > 0) {
      const activeStudents = workbench.rosterStudents.filter((s) => s.status !== "left");
      const section = tr("当前班级学生");
      for (const student of activeStudents) {
        const label = student.name || student.student_number || student.email || student.id;
        const subtitle = [student.student_number, student.group?.name].filter(Boolean).join(" · ") || undefined;
        list.push({
          id: `student-${student.id}`,
          section,
          label,
          subtitle,
          icon: UserRound,
          onSelect: () =>
            selectStudent(
              {
                id: `student-${student.id}`,
                label,
                subtitle,
                section,
                href: `/teacher/courses/${navCourseId}/groups`,
                kind: "student",
                studentId: student.id,
                iconKey: "user-round",
              },
              student,
            ),
        });
      }
    }

    const globalSection = tr("快捷跳转");
    const globals: { id: string; rawLabel: string; href: string; iconKey: RecentIconKey }[] = [
      { id: "global-dashboard", rawLabel: "教师工作台", href: "/teacher/dashboard", iconKey: "activity" },
      { id: "global-courses", rawLabel: "我的班级", href: "/teacher/courses", iconKey: "book-open" },
      { id: "global-notifications", rawLabel: "待办通知", href: "/notifications", iconKey: "bell" },
    ];
    for (const item of globals) {
      list.push({
        id: item.id,
        section: globalSection,
        label: tr(item.rawLabel),
        icon: RECENT_ICONS[item.iconKey],
        onSelect: () =>
          selectRoute({
            id: item.id,
            label: item.rawLabel,
            section: globalSection,
            href: item.href,
            kind: "route",
            iconKey: item.iconKey,
          }),
      });
    }

    return list
      .filter(
        (entry) =>
          entry.label.toLowerCase().includes(term) ||
          (entry.subtitle ?? "").toLowerCase().includes(term) ||
          entry.section.toLowerCase().includes(term),
      )
      .slice(0, 16);
  }, [
    classesQuery.data?.items,
    mockCourses,
    mockShell,
    navCourseId,
    onOpenChange,
    perms.isOwner,
    query,
    recentItems,
    recordRecent,
    router,
    workbench,
  ]);

  const listboxId = `${baseId}-listbox`;

  React.useEffect(() => {
    setSelectedIndex((prev) => (entries.length === 0 ? 0 : Math.min(prev, entries.length - 1)));
  }, [entries.length]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      lastNavSourceRef.current = "keyboard";
      if (entries.length > 0) setSelectedIndex((prev) => (prev + 1) % entries.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      lastNavSourceRef.current = "keyboard";
      if (entries.length > 0) setSelectedIndex((prev) => (prev - 1 + entries.length) % entries.length);
    } else if (event.key === "Enter" && entries[selectedIndex]) {
      event.preventDefault();
      entries[selectedIndex].onSelect();
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="w-[min(94vw,560px)] overflow-hidden rounded-[16px] border-[var(--gp-border,#dee0e3)] p-0"
        aria-label={tr("快速跳转")}
      >
        <DialogTitle className="sr-only">{tr("快速跳转")}</DialogTitle>
        <DialogDescription className="sr-only">
          {tr("搜索班级、课程功能或学生姓名/学号...")}
        </DialogDescription>
        <div className="ux u429 u429-modal is-open">
          <div className="u429-modal-head">
            <div
              className="u429-f"
              onClick={(event) => {
                if (!(event.target as HTMLElement).closest("button")) {
                  inputRef.current?.focus();
                }
              }}
            >
              <Search size={17} aria-hidden="true" />
              <input
                ref={inputRef}
                type="search"
                role="combobox"
                aria-expanded={open}
                aria-autocomplete="list"
                aria-controls={listboxId}
                aria-activedescendant={
                  open && entries[selectedIndex] ? `${baseId}-opt-${selectedIndex}` : undefined
                }
                autoComplete="off"
                spellCheck={false}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSelectedIndex(0);
                }}
                onKeyDown={handleKeyDown}
                placeholder={tr("搜索班级、课程功能或学生姓名/学号...")}
                aria-label={tr("搜索班级、课程功能或学生姓名/学号...")}
                className="u429-in"
              />
              {query && (
                <button
                  type="button"
                  className="u429-clear"
                  aria-label={tr("清空")}
                  onClick={() => {
                    setQuery("");
                    setSelectedIndex(0);
                    inputRef.current?.focus({ preventScroll: true });
                  }}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          <div className="u429-modal-list overflow-y-auto">
            {entries.length === 0 ? (
              <div className="u429-no py-10 text-center">
                {tr("没有匹配结果")}
              </div>
            ) : (
              <QuickSwitcherList
                entries={entries}
                selectedIndex={selectedIndex}
                query={query}
                listboxId={listboxId}
                baseId={baseId}
                navSourceRef={lastNavSourceRef}
                onSelectIndex={setSelectedIndex}
              />
            )}
          </div>

          <div className="u429-modal-foot">
            <span>{tr("↑↓ 选择 · Enter 打开 · Esc 关闭")}</span>
            <kbd className="u429-kb">
              {shortcutHint}
            </kbd>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
