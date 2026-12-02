"use client";

import { type DragEvent, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, ChevronDown, ChevronUp, Clock, FileSpreadsheet, Plus, Users } from "lucide-react";
import { useConfirmDialog } from "@/shared/components/ConfirmDialog";
import { Button, buttonVariants } from "@/shared/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/shared/components/ui/sheet";
import { errorText } from "@/shared/lib/b-ui";
import { cn } from "@/shared/lib/utils";
import type { AssignOption, DragStudentPayload } from "@/teacher/components/StudentEntity";
import { ImportGroupsSheet } from "@/teacher/components/ImportGroupsSheet";
import { TeamCard } from "@/teacher/components/TeamCard";
import {
  TeamUndoPill470,
  TeamUndoRow470,
} from "@/teacher/components/lux/TeamUndoDelete470";
import {
  TeacherFeedbackPill,
  type TeacherFeedbackTone,
} from "@/teacher/components/TeacherFeedbackPill";
import { BApiError } from "@/student/api/b-client";
import {
  type PlazaGroup,
  type PlazaMember,
  teacherClassesApi,
  teacherKeys,
} from "@/teacher/api/teacher-client";
import { useTeacherPermissions } from "@/teacher/hooks/use-teacher-permissions";
import { tr } from "@/shared/i18n/tr";
import { useWorkspace } from "@/shared/lib/workspace";
import "@/teacher/components/lux/TeamMatrixCard.css";

const feishuCard =
  "min-w-0 rounded-[12px] border border-[var(--gp-border,#dee0e3)] bg-[var(--gp-surface,#ffffff)] p-5 shadow-[var(--gp-shadow-card)]";
const feishuInput =
  "w-full rounded-[8px] border border-[var(--gp-border,#dee0e3)] bg-white px-3 py-2 text-sm text-[var(--gp-ink,#1f2329)] outline-none transition-colors focus:border-[var(--gp-action,#3370ff)] focus:ring-2 focus:ring-[#3370ff]/15";
const feishuLabel = "mb-1.5 block text-xs font-semibold text-[var(--gp-ink-soft,#4e5969)]";

const POOL_AVATAR_GRADIENTS = [
  "bg-gradient-to-br from-[#dbeafe] via-[#e0f2fe] to-[#eff6ff] text-[#1d4ed8] border border-[#bfdbfe]/80",
  "bg-gradient-to-br from-[#e0f2fe] via-[#ecfeff] to-[#f0f9ff] text-[#0369a1] border border-[#bae6fd]/80",
  "bg-gradient-to-br from-[#e0e7ff] via-[#eef2ff] to-[#f5f3ff] text-[#4338ca] border border-[#c7d2fe]/80",
  "bg-gradient-to-br from-[#ccfbf1] via-[#e0f2fe] to-[#f0fdfa] text-[#0f766e] border border-[#99f6e4]/80",
] as const;

function avatarGradientFor(studentId: string): string {
  let hash = 0;
  for (let i = 0; i < studentId.length; i += 1) {
    hash = (hash * 31 + studentId.charCodeAt(i)) | 0;
  }
  return POOL_AVATAR_GRADIENTS[Math.abs(hash) % POOL_AVATAR_GRADIENTS.length];
}

function PoolStudentCard({
  student,
  canManage,
  busy,
  assignOptions,
  onAssignSelect,
  onDragStartStudent,
  onDragEndStudent,
}: {
  student: PlazaMember;
  canManage: boolean;
  busy: boolean;
  assignOptions: AssignOption[];
  onAssignSelect: (option: AssignOption) => void;
  onDragStartStudent: (payload: DragStudentPayload) => void;
  onDragEndStudent: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const buttonId = `pool-student-btn-${student.id}`;

  const displayName = student.name || tr("未命名学生");
  const canDrag = canManage && !busy;
  const canClickAssign = canManage && !busy && assignOptions.length > 0;
  const avatarTone = avatarGradientFor(student.id);

  const handleDragStart = (event: DragEvent<HTMLDivElement>) => {
    if (!canDrag) {
      event.preventDefault();
      return;
    }
    setMenuOpen(false);
    const payload: DragStudentPayload = {
      studentId: student.id,
      studentName: displayName,
      fromGroupId: null,
      fromGroupVersion: null,
      inProjectGroup: false,
    };
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-gp-student", JSON.stringify(payload));
    onDragStartStudent(payload);
  };

  const cardBody = (
    <>
      <span
        aria-hidden="true"
        className={cn(
          "flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] text-[14px] font-bold shadow-[inset_0_1px_0_rgba(255,255,255,0.85)]",
          avatarTone,
        )}
      >
        {student.initial}
      </span>
      <span className="min-w-0 flex-1">
        <span
          title={displayName}
          className="block truncate text-[14px] font-semibold leading-tight text-[var(--ux-ink,#0f172a)]"
        >
          {displayName}
        </span>
        <span className="gp-tabular mt-0.5 block truncate text-[12px] text-[var(--gp-muted,#64748b)]">
          {student.student_number || tr("无学号")}
        </span>
      </span>
    </>
  );

  return (
    <div
      data-testid={`student-entity-${student.id}`}
      draggable={canDrag}
      onDragStart={handleDragStart}
      onDragEnd={() => onDragEndStudent()}
      aria-busy={busy || undefined}
      className={cn(
        "gp-pool-student gp-rainbow-ring min-w-0",
        canDrag && "cursor-grab active:cursor-grabbing",
        busy && "pointer-events-none opacity-60",
      )}
    >
      {canClickAssign ? (
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full rounded-[14px] opacity-0"
            />
          </DropdownMenuTrigger>
          <button
            ref={buttonRef}
            id={buttonId}
            type="button"
            aria-label={tr("将 {0} 分配到", { 0: displayName })}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            disabled={busy}
            onClick={() => setMenuOpen((prev) => !prev)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setMenuOpen(true);
              }
            }}
            className="relative z-[1] flex w-full min-w-0 items-center gap-3 rounded-[14px] px-3 py-2.5 text-left outline-none"
          >
            {cardBody}
          </button>
          <DropdownMenuContent
            align="start"
            sideOffset={6}
            aria-labelledby={buttonId}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              buttonRef.current?.focus();
            }}
            className="w-60 rounded-[12px] border-[#dce6f7] p-1.5 shadow-[0_16px_36px_-12px_rgba(36,107,250,0.22)]"
          >
            <div className="px-2.5 py-1.5 text-[11px] font-semibold text-[var(--gp-muted,#64748b)]">
              {tr("将 {0} 分配到", { 0: displayName })}
            </div>
            {assignOptions.map((option) => (
              <DropdownMenuItem
                key={option.groupId ?? option.label}
                onSelect={() => onAssignSelect(option)}
                className="justify-between gap-2 rounded-[8px] px-2.5 py-2 text-[12.5px] font-medium text-[var(--ux-ink,#0f172a)]"
              >
                <span className="truncate">{option.label}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <div className="flex w-full min-w-0 items-center gap-3 rounded-[14px] px-3 py-2.5">
          {cardBody}
        </div>
      )}
    </div>
  );
}

export function TeamPlazaApiPage({ courseId }: { courseId: string }) {
  const qc = useQueryClient();
  const { userId } = useWorkspace();
  const perms = useTeacherPermissions(courseId);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [importingGroups, setImportingGroups] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [groupDirection, setGroupDirection] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [draggingStudent, setDraggingStudent] = useState<DragStudentPayload | null>(null);
  const [poolExpandedMobile, setPoolExpandedMobile] = useState(true);
  const [busyStudentId, setBusyStudentId] = useState<string | null>(null);
  const [busyGroupId, setBusyGroupId] = useState<string | null>(null);
  const [settingLeaderId, setSettingLeaderId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: TeacherFeedbackTone; message: string } | null>(
    null,
  );
  const [actionError, setActionError] = useState<{
    message: string;
    memberChangesHref?: string;
  } | null>(null);
  const [confirm, confirmDialog] = useConfirmDialog();
  const [isTwoColumn, setIsTwoColumn] = useState(true);
  const [pendingDelete, setPendingDelete] = useState<{
    groupId: string;
    groupName: string;
    keyboard: boolean;
  } | null>(null);
  const [restoredGroupId, setRestoredGroupId] = useState<string | null>(null);
  const [committedDeletedIds, setCommittedDeletedIds] = useState<string[]>([]);
  const [undoAnnouncement, setUndoAnnouncement] = useState("");
  const pendingDeleteRef = useRef<typeof pendingDelete>(null);
  const restoreTimerRef = useRef<number | null>(null);
  pendingDeleteRef.current = pendingDelete;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(min-width: 640px)");
    const sync = () => setIsTwoColumn(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  const plaza = useQuery({
    queryKey: teacherKeys.plaza(userId, courseId),
    queryFn: () => teacherClassesApi.plaza(courseId),
    enabled: Boolean(courseId),
  });

  const refreshAll = useCallback(async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: teacherKeys.plaza(userId, courseId) }),
      qc.invalidateQueries({ queryKey: ["b-teacher-roster", userId, courseId] }),
      qc.invalidateQueries({ queryKey: teacherKeys.classDetail(userId, courseId) }),
      qc.invalidateQueries({ queryKey: ["b-teacher-classes", userId] }),
      qc.invalidateQueries({ queryKey: ["b-my-courses", userId] }),
    ]);
  }, [courseId, qc, userId]);

  const commitGroupDeletion = useCallback(
    async (targetGroupId: string, targetGroupName: string) => {
      setCommittedDeletedIds((prev) => (prev.includes(targetGroupId) ? prev : [...prev, targetGroupId]));
      try {
        await teacherClassesApi.deleteGroup(courseId, targetGroupId);
        setFeedback({ tone: "success", message: tr("已删除队伍 {0}", { 0: targetGroupName }) });
        await refreshAll();
      } catch (err) {
        setCommittedDeletedIds((prev) => prev.filter((id) => id !== targetGroupId));
        setFeedback(null);
        setActionError({ message: errorText(err) });
      }
    },
    [courseId, refreshAll],
  );

  useEffect(() => {
    return () => {
      if (restoreTimerRef.current !== null) {
        window.clearTimeout(restoreTimerRef.current);
      }
      const unmountedPending = pendingDeleteRef.current;
      if (unmountedPending) {
        pendingDeleteRef.current = null;
        void teacherClassesApi
          .deleteGroup(courseId, unmountedPending.groupId)
          .catch(() => undefined);
      }
    };
  }, [courseId]);

  useEffect(() => {
    if (!plaza.data) return;
    const serverIds = new Set(plaza.data.groups.map((g) => g.id));
    setCommittedDeletedIds((prev) => prev.filter((id) => serverIds.has(id)));
  }, [plaza.data]);

  const handleMutationError = async (err: unknown) => {
    setFeedback(null);
    if (err instanceof BApiError) {
      if (err.code === "VERSION_CONFLICT") {
        await refreshAll();
        setActionError({
          message: tr("队伍数据刚被更新，已为您自动刷新最新状态，请重试。"),
        });
        return;
      }
      if (err.code === "GROUP_HAS_PROJECT") {
        const href =
          typeof err.details.member_changes_href === "string"
            ? err.details.member_changes_href
            : `/teacher/courses/${courseId}/member-changes`;
        setActionError({
          message: tr("该队伍已立项，不能直接拖出或换组，请通过成员变动流程处理。"),
          memberChangesHref: href,
        });
        return;
      }
    }
    setActionError({ message: errorText(err) });
  };

  const createGroup = useMutation({
    mutationFn: () =>
      teacherClassesApi.createGroup(courseId, {
        name: groupName.trim(),
        direction: groupDirection.trim() || undefined,
      }),
    onMutate: () => {
      setCreateError(null);
      setFeedback({ tone: "loading", message: tr("正在创建…") });
    },
    onSuccess: async (created) => {
      setGroupName("");
      setGroupDirection("");
      setCreateError(null);
      setCreatingGroup(false);
      setActionError(null);
      setFeedback({ tone: "success", message: tr("已创建队伍 {0}", { 0: created.name }) });
      await refreshAll();
    },
    onError: (err) => {
      setFeedback(null);
      setCreateError(errorText(err));
    },
  });

  const assignStudent = useMutation({
    mutationFn: (vars: {
      payload: DragStudentPayload;
      toGroupId: string | null;
      toGroupVersion: number | null;
    }) => {
      if (vars.toGroupId === null || vars.payload.fromGroupId !== null) {
        return Promise.reject(
          new Error(tr("该队伍已立项，不能直接拖出或换组，请通过成员变动流程处理。")),
        );
      }
      setBusyStudentId(vars.payload.studentId);
      setBusyGroupId(vars.toGroupId);
      return teacherClassesApi.assign(courseId, {
        student_id: vars.payload.studentId,
        to_group_id: vars.toGroupId,
        from_group_version: null,
        to_group_version: vars.toGroupVersion,
      });
    },
    onMutate: () => {
      setFeedback({ tone: "loading", message: tr("保存中…") });
    },
    onSuccess: async (_res, vars) => {
      setActionError(null);
      const targetGroup = plaza.data?.groups.find((g) => g.id === vars.toGroupId);
      if (vars.toGroupId && targetGroup) {
        setFeedback({
          tone: "success",
          message: tr("已将 {0} 分配到 {1}", {
            0: vars.payload.studentName,
            1: targetGroup.project?.name || targetGroup.name,
          }),
        });
      }
      await refreshAll();
    },
    onError: (err) => {
      void handleMutationError(err);
    },
    onSettled: () => {
      setBusyStudentId(null);
      setBusyGroupId(null);
      setDraggingStudent(null);
    },
  });

  const setLeader = useMutation({
    mutationFn: (vars: { groupId: string; leaderUserId: string; version: number }) => {
      setBusyGroupId(vars.groupId);
      setBusyStudentId(vars.leaderUserId);
      setSettingLeaderId(vars.leaderUserId);
      return teacherClassesApi.setLeader(courseId, vars.groupId, {
        user_id: vars.leaderUserId,
        expected_version: vars.version,
      });
    },
    onMutate: () => {
      setFeedback({ tone: "loading", message: tr("保存中…") });
    },
    onSuccess: async () => {
      setActionError(null);
      setFeedback({ tone: "success", message: tr("已更新队长") });
      await refreshAll();
    },
    onError: (err) => {
      void handleMutationError(err);
    },
    onSettled: () => {
      setBusyGroupId(null);
      setBusyStudentId(null);
      setSettingLeaderId(null);
    },
  });

  if (plaza.isLoading) {
    return (
      <div role="status" className="min-w-0 max-w-full space-y-5">
        <span className="sr-only">{tr("正在加载…")}</span>
        <div className={cn(feishuCard, "h-24 animate-pulse")} />
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-[280px_minmax(0,1fr)]">
          <div className={cn(feishuCard, "h-64 animate-pulse")} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 2xl:grid-cols-3">
            <div className={cn(feishuCard, "h-24 animate-pulse")} />
            <div className={cn(feishuCard, "h-24 animate-pulse")} />
          </div>
        </div>
      </div>
    );
  }

  if (plaza.error || !plaza.data) {
    return (
      <div
        role="alert"
        className={cn(feishuCard, "flex flex-wrap items-center justify-between gap-3")}
      >
        <TeacherFeedbackPill tone="error" message={errorText(plaza.error)} />
        <Button type="button" variant="outline" size="sm" onClick={() => void plaza.refetch()}>
          重试
        </Button>
      </div>
    );
  }

  const data = plaza.data;
  const canManage = data.can_manage && (perms.loading || perms.manageGroups);
  const visibleGroups = data.groups.filter((g) => !committedDeletedIds.includes(g.id));
  const activeCountGroups = visibleGroups.filter((g) => g.id !== pendingDelete?.groupId);
  const groupedCount = activeCountGroups.reduce((acc, g) => acc + g.member_count, 0);
  const ungroupedCount = data.ungrouped.length;
  const deadlinePassed = !data.formation_open && Boolean(data.formation_deadline);

  const availableGroupOptions: AssignOption[] = canManage
    ? activeCountGroups
        .filter((g) => g.accepts_drop && !g.roster_frozen && g.member_count < g.max_group_size)
        .map((g) => ({
          groupId: g.id,
          label: g.project?.name || g.name,
          toGroupVersion: g.lock_version,
        }))
    : [];

  const handleRequestDeleteGroup = async (group: PlazaGroup, keyboard: boolean) => {
    if (group.member_count > 0 || group.has_project || group.roster_frozen) return;
    const displayName = group.project?.name || group.name;
    const ok = await confirm({
      title: tr("确认删除队伍「{0}」？", { 0: displayName }),
      description: tr("确认后该空队伍将被移除，删除后 5 秒内可点击底部「撤回」按钮恢复。"),
      confirmLabel: tr("确认删除"),
      cancelLabel: tr("取消"),
      tone: "danger",
    });
    if (!ok) return;

    if (pendingDeleteRef.current && pendingDeleteRef.current.groupId !== group.id) {
      const prev = pendingDeleteRef.current;
      pendingDeleteRef.current = null;
      void commitGroupDeletion(prev.groupId, prev.groupName);
    }

    if (restoreTimerRef.current !== null) {
      window.clearTimeout(restoreTimerRef.current);
      restoreTimerRef.current = null;
    }
    setRestoredGroupId(null);
    setActionError(null);
    setPendingDelete({ groupId: group.id, groupName: displayName, keyboard });
    setUndoAnnouncement(tr("已删除队伍 {0}，5 秒内可撤回", { 0: displayName }));
  };

  const handleUndoDelete = (keyboard: boolean) => {
    const current = pendingDeleteRef.current;
    if (!current) return;
    pendingDeleteRef.current = null;
    setPendingDelete(null);
    setRestoredGroupId(current.groupId);
    setUndoAnnouncement(tr("已恢复队伍 {0}", { 0: current.groupName }));
    setFeedback({ tone: "success", message: tr("已撤回删除，队伍 {0} 已恢复", { 0: current.groupName }) });
    if (keyboard) {
      window.requestAnimationFrame(() => {
        const card = document.querySelector<HTMLElement>(
          `[data-testid="team-card-${current.groupId}"] .u470-del`,
        );
        card?.focus();
      });
    }
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (restoreTimerRef.current !== null) window.clearTimeout(restoreTimerRef.current);
    restoreTimerRef.current = window.setTimeout(
      () => setRestoredGroupId(null),
      reduced ? 0 : 800,
    );
  };

  const handleExpireDelete = (expiredGroupId: string) => {
    const current = pendingDeleteRef.current;
    if (!current || current.groupId !== expiredGroupId) return;
    pendingDeleteRef.current = null;
    setPendingDelete(null);
    void commitGroupDeletion(current.groupId, current.groupName);
  };

  const renderGroupCard = (group: PlazaGroup) => (
    <TeamUndoRow470
      key={group.id}
      isGone={pendingDelete?.groupId === group.id}
      isBack={restoredGroupId === group.id}
    >
      <TeamCard
        courseId={courseId}
        group={group}
        canManage={canManage}
        busyStudentId={busyStudentId}
        busyGroupId={busyGroupId}
        settingLeaderStudentId={settingLeaderId}
        draggingStudent={draggingStudent}
        onDropStudent={(payload, toGroupId, toGroupVersion) => {
          if (!toGroupId || payload.fromGroupId !== null) return;
          assignStudent.mutate({
            payload,
            toGroupId,
            toGroupVersion,
          });
        }}
        onSetLeader={(groupId, leaderUserId, version) =>
          setLeader.mutate({ groupId, leaderUserId, version })
        }
        onRequestDelete={(target, kb) => void handleRequestDeleteGroup(target, kb)}
      />
    </TeamUndoRow470>
  );

  const leftColumnGroups = visibleGroups.filter((_, idx) => idx % 2 === 0);
  const rightColumnGroups = visibleGroups.filter((_, idx) => idx % 2 === 1);

  const handlePoolDragOver = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "none";
  };

  const handlePoolDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
  };

  return (
    <div className="min-w-0 max-w-full space-y-5">
      <div className={cn(feishuCard, "space-y-4")}>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-lg font-bold text-[var(--gp-ink,#1f2329)]">学生组队广场</h1>
              <span className="gp-tabular rounded-full bg-[#ecfdf5] px-2.5 py-0.5 text-xs font-semibold text-[#008a5c]">
                {tr("已组队 {0} 人", { 0: groupedCount })}
              </span>
              <span className="gp-tabular rounded-full bg-[#e8f0fe] px-2.5 py-0.5 text-xs font-semibold text-[#1d4ed8]">
                {tr("未组队 {0} 人", { 0: ungroupedCount })}
              </span>
              <span className="gp-tabular rounded-full bg-[var(--gp-surface-hover,#eff0f1)] px-2.5 py-0.5 text-xs font-medium text-[var(--gp-ink-soft,#4e5969)]">
                {tr("共 {0} 支队伍", { 0: activeCountGroups.length })}
              </span>
            </div>
            <p className="mt-1 text-xs text-[var(--gp-muted,#646a73)]">
              {tr("可将左侧未组队学生拖拽至右侧队伍卡片，或点击学生卡片选择队伍加入。")}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {feedback && (
              <TeacherFeedbackPill
                tone={feedback.tone}
                message={feedback.message}
                autoHideMs={3500}
                onDismiss={() => setFeedback(null)}
              />
            )}
            {canManage && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  pill
                  data-testid="plaza-import-groups-btn"
                  onClick={() => setImportingGroups(true)}
                >
                  <FileSpreadsheet size={15} />
                  {tr("导入分组表格")}
                </Button>
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  pill
                  onClick={() => {
                    setCreateError(null);
                    setCreatingGroup(true);
                  }}
                >
                  <Plus size={15} />
                  新建队伍
                </Button>
              </>
            )}
          </div>
        </div>

        {deadlinePassed && (
          <div className="flex items-center gap-2 rounded-[8px] border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-900">
            <Clock size={14} className="shrink-0" />
            <span>
              已过学生自主组队截止时间；教师仍可为未冻结名单的队伍手动分配或调整组员。
            </span>
          </div>
        )}
      </div>

      <ImportGroupsSheet
        courseId={courseId}
        open={importingGroups && canManage}
        onOpenChange={setImportingGroups}
        onImported={async (res) => {
          setFeedback({
            tone: "success",
            message: tr("导入完成：新建 {0} 支队伍，成功分配 {1} 名学生。", {
              0: res.summary?.created_groups_count ?? res.created_groups.length,
              1: res.summary?.assigned_students_count ?? res.assigned_students.length,
            }),
          });
          await Promise.all([
            qc.invalidateQueries({ queryKey: teacherKeys.plaza(userId, courseId) }),
            qc.invalidateQueries({ queryKey: ["b-teacher-roster", userId, courseId] }),
            qc.invalidateQueries({ queryKey: teacherKeys.classDetail(userId, courseId) }),
          ]);
        }}
      />

      <Sheet
        open={creatingGroup && canManage}
        onOpenChange={(open) => {
          if (createGroup.isPending) return;
          setCreatingGroup(open);
          if (!open) setCreateError(null);
        }}
      >
        <SheetContent
          side="right"
          className="flex flex-col justify-between sm:max-w-[480px]"
          onEscapeKeyDown={(event) => {
            if (createGroup.isPending) event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            if (createGroup.isPending) event.preventDefault();
          }}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!groupName.trim()) return;
              createGroup.mutate();
            }}
            className="flex h-full flex-col justify-between gap-5"
          >
            <div className="space-y-4">
              <SheetHeader className="pr-8">
                <SheetTitle className="text-base font-semibold text-[var(--gp-ink,#1f2329)]">
                  新建队伍
                </SheetTitle>
                <SheetDescription className="text-xs text-[var(--gp-muted,#646a73)]">
                  {tr("可将左侧未组队学生拖拽至右侧队伍卡片，或点击学生卡片选择队伍加入。")}
                </SheetDescription>
              </SheetHeader>

              {createError && (
                <TeacherFeedbackPill
                  tone="error"
                  message={createError}
                  onDismiss={() => setCreateError(null)}
                />
              )}

              <div className="space-y-4">
                <div>
                  <label className={feishuLabel} htmlFor="plaza-new-group-name">
                    队伍名称
                  </label>
                  <input
                    id="plaza-new-group-name"
                    className={feishuInput}
                    required
                    maxLength={100}
                    placeholder="例如：第一组 / 星火小队"
                    value={groupName}
                    onChange={(event) => setGroupName(event.target.value)}
                  />
                </div>
                <div>
                  <label className={feishuLabel} htmlFor="plaza-new-group-direction">
                    研究或项目方向（选填）
                  </label>
                  <input
                    id="plaza-new-group-direction"
                    className={feishuInput}
                    maxLength={100}
                    placeholder="例如：智能教育辅助系统"
                    value={groupDirection}
                    onChange={(event) => setGroupDirection(event.target.value)}
                  />
                </div>
              </div>
            </div>

            <SheetFooter className="border-t border-[var(--gp-border-subtle,#ebedf0)] pt-4">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={createGroup.isPending}
                onClick={() => setCreatingGroup(false)}
              >
                取消
              </Button>
              <Button
                type="submit"
                variant="default"
                size="sm"
                pill
                loading={createGroup.isPending}
                preserveWidth
                disabled={!groupName.trim()}
              >
                {createGroup.isPending ? tr("正在创建…") : tr("确认创建队伍")}
              </Button>
            </SheetFooter>
          </form>
        </SheetContent>
      </Sheet>

      {actionError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-[#fecaca] bg-[#fef2f2] px-4 py-3 text-xs text-[#b91c1c]"
        >
          <div className="flex min-w-0 items-center gap-2">
            <AlertCircle size={15} className="shrink-0 text-[#d93025]" />
            <span>{actionError.message}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {actionError.memberChangesHref && (
              <Link
                href={actionError.memberChangesHref}
                data-variant="outline"
                className={buttonVariants({ variant: "outline", size: "sm", pill: true })}
              >
                前往成员变动页面
              </Link>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setActionError(null)}
            >
              关闭提示
            </Button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[280px_minmax(0,1fr)]">
        <section
          aria-label="未组队学生池"
          data-testid="ungrouped-pool-dropzone"
          onDragOver={handlePoolDragOver}
          onDrop={handlePoolDrop}
          className="min-w-0 rounded-[14px] border border-[var(--gp-border,#dee0e3)] bg-[var(--gp-surface,#ffffff)] p-4 shadow-[var(--gp-shadow-card)]"
        >
          <div className="flex min-w-0 max-w-full flex-wrap items-center justify-between gap-2 border-b border-[var(--gp-border-subtle,#ebedf0)] pb-3">
            <div className="flex min-w-0 max-w-full items-center gap-2">
              <Users size={15} className="shrink-0 text-[var(--gp-action,#3370ff)]" />
              <h2 className="truncate text-sm font-semibold text-[var(--gp-ink,#1f2329)]">
                未组队学生池
              </h2>
            </div>
            <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
              <span className="gp-tabular shrink-0 rounded-full bg-[#e8f0fe] px-2 py-0.5 text-xs font-semibold text-[#1d4ed8]">
                {tr("{0} 人", { 0: ungroupedCount })}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setPoolExpandedMobile((prev) => !prev)}
                aria-expanded={poolExpandedMobile}
                className="h-auto min-h-7 max-w-full whitespace-normal px-2 py-1 text-left text-xs xl:hidden"
              >
                {poolExpandedMobile ? (
                  <>
                    <ChevronUp size={13} className="shrink-0" />
                    <span>{tr("收起 {0}", { 0: tr("未组队学生池") })}</span>
                  </>
                ) : (
                  <>
                    <ChevronDown size={13} className="shrink-0" />
                    <span>{tr("展开 {0}", { 0: tr("未组队学生池") })}</span>
                  </>
                )}
              </Button>
            </div>
          </div>

          <div className={cn(poolExpandedMobile ? "mt-2 block" : "mt-2 hidden xl:block")}>
            <p className="text-xs leading-relaxed text-[var(--gp-muted,#646a73)]">
              {tr("将未组队学生拖拽至右侧队伍卡片，或点击卡片分配加入小组。")}
            </p>

            <div className="mt-3 space-y-2.5">
              {data.ungrouped.length === 0 ? (
                <div className="rounded-[10px] border border-dashed border-[var(--gp-border,#dee0e3)] py-8 text-center text-xs text-[var(--gp-muted,#646a73)]">
                  所有入班学生均已分配队伍
                </div>
              ) : (
                data.ungrouped.map((student) => (
                  <PoolStudentCard
                    key={student.id}
                    student={student}
                    canManage={canManage}
                    busy={busyStudentId === student.id}
                    assignOptions={availableGroupOptions}
                    onAssignSelect={(option) => {
                      if (!option.groupId) return;
                      assignStudent.mutate({
                        payload: {
                          studentId: student.id,
                          studentName: student.name || tr("未命名学生"),
                          fromGroupId: null,
                          fromGroupVersion: null,
                          inProjectGroup: false,
                        },
                        toGroupId: option.groupId,
                        toGroupVersion: option.toGroupVersion,
                      });
                    }}
                    onDragStartStudent={(payload) => setDraggingStudent(payload)}
                    onDragEndStudent={() => setDraggingStudent(null)}
                  />
                ))
              )}
            </div>
          </div>
        </section>

        <section aria-label="班级队伍列表" className="min-w-0 space-y-4">
          {activeCountGroups.length === 0 && !pendingDelete ? (
            <div className={cn(feishuCard, "py-12 text-center")}>
              <p className="text-sm font-medium text-[var(--gp-ink-soft,#4e5969)]">
                当前班级暂无队伍
              </p>
              <p className="mt-1 text-xs text-[var(--gp-muted,#646a73)]">
                点击右上角「新建队伍」即可创建空队伍，并将未组队学生拖拽进组。
              </p>
            </div>
          ) : isTwoColumn ? (
            <div
              data-team-matrix
              className="grid min-w-0 grid-cols-2 items-start gap-4"
            >
              <div data-team-col="left" className="flex min-w-0 flex-col gap-4">
                {leftColumnGroups.map((group) => renderGroupCard(group))}
              </div>
              <div data-team-col="right" className="flex min-w-0 flex-col gap-4">
                {rightColumnGroups.map((group) => renderGroupCard(group))}
              </div>
            </div>
          ) : (
            <div data-team-matrix className="flex min-w-0 flex-col gap-3.5">
              {visibleGroups.map((group) => renderGroupCard(group))}
            </div>
          )}
        </section>
      </div>

      {confirmDialog}
      <TeamUndoPill470
        activeKey={pendingDelete?.groupId ?? null}
        message={
          pendingDelete
            ? tr("已删除「{0}」", { 0: pendingDelete.groupName })
            : ""
        }
        undoLabel={tr("撤回")}
        liveAnnouncement={undoAnnouncement}
        focusOnOpen={pendingDelete?.keyboard ?? false}
        onUndo={handleUndoDelete}
        onExpire={handleExpireDelete}
      />
    </div>
  );
}
