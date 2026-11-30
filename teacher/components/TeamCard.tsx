/* Lucian UX/UI Prompt #424 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#424 */
"use client";

import { type DragEvent, type KeyboardEvent, useState } from "react";
import Link from "next/link";
import { ArrowRight, Crown, FolderKanban, Lock, ShieldCheck } from "lucide-react";
import { Button, buttonVariants } from "@/shared/components/ui/button";
import { cn } from "@/shared/lib/utils";
import type { DragStudentPayload } from "@/teacher/components/StudentEntity";
import type { PlazaGroup } from "@/teacher/api/teacher-client";
import { TeamTrashButton470 } from "@/teacher/components/lux/TeamUndoDelete470";
import { tr } from "@/shared/i18n/tr";
import "@/teacher/components/lux/TeamMatrixCard.css";

export function TeamCard({
  courseId,
  group,
  canManage,
  busyStudentId,
  busyGroupId,
  settingLeaderStudentId = null,
  draggingStudent,
  onDropStudent,
  onSetLeader,
  onRequestDelete,
}: {
  courseId: string;
  group: PlazaGroup;
  allGroups?: PlazaGroup[];
  canManage: boolean;
  busyStudentId: string | null;
  busyGroupId: string | null;
  settingLeaderStudentId?: string | null;
  draggingStudent: DragStudentPayload | null;
  onDragStartStudent?: (payload: DragStudentPayload) => void;
  onDragEndStudent?: () => void;
  onDropStudent: (
    payload: DragStudentPayload,
    toGroupId: string | null,
    toGroupVersion: number | null,
  ) => void;
  onSetLeader: (groupId: string, leaderUserId: string, version: number) => void;
  onRequestDelete?: (group: PlazaGroup, keyboard: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const isFull = group.member_count >= group.max_group_size;

  const cannotAcceptDrop =
    !canManage ||
    !group.accepts_drop ||
    group.roster_frozen ||
    isFull ||
    (draggingStudent !== null && draggingStudent.fromGroupId !== null);

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!canManage) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = cannotAcceptDrop ? "none" : "move";
    if (!dragOver) setDragOver(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDragOver(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    if (!canManage || !group.accepts_drop || group.roster_frozen || isFull) return;
    let payload: DragStudentPayload | null = draggingStudent;
    const raw = event.dataTransfer.getData("application/x-gp-student");
    if (raw) {
      try {
        payload = JSON.parse(raw) as DragStudentPayload;
      } catch {
        payload = draggingStudent;
      }
    }
    if (!payload || payload.fromGroupId !== null) return;
    onDropStudent(payload, group.id, group.lock_version);
  };

  const handleHeaderKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
    if (!keys.includes(event.key)) return;
    const matrix = event.currentTarget.closest("[data-team-matrix]");
    if (!matrix) return;
    const buttons = Array.from(matrix.querySelectorAll<HTMLButtonElement>(".u424-q"));
    const index = buttons.indexOf(event.currentTarget);
    if (index === -1 || buttons.length <= 1) return;
    event.preventDefault();
    let targetIndex = index;
    if (event.key === "ArrowDown") targetIndex = (index + 1) % buttons.length;
    else if (event.key === "ArrowUp") targetIndex = (index - 1 + buttons.length) % buttons.length;
    else if (event.key === "Home") targetIndex = 0;
    else if (event.key === "End") targetIndex = buttons.length - 1;
    buttons[targetIndex]?.focus();
  };

  const headerId = `team-card-header-${group.id}`;
  const panelId = `team-card-panel-${group.id}`;
  const displayTitle = group.project?.name || group.name;
  const tooltipTitle =
    group.project?.name && group.project.name !== group.name
      ? `${group.project.name} · ${group.name}`
      : displayTitle;

  const sortedMembers = [...group.members].sort((a, b) => {
    const aLeader = a.is_leader || a.id === group.leader_id ? 0 : 1;
    const bLeader = b.is_leader || b.id === group.leader_id ? 0 : 1;
    return aLeader - bLeader;
  });

  const canDeleteEmptyTeam =
    canManage &&
    group.member_count === 0 &&
    !group.has_project &&
    !group.roster_frozen &&
    busyGroupId !== group.id;

  const deleteDisabledReason =
    group.member_count > 0
      ? tr("队伍中有成员，无法删除")
      : group.has_project
        ? tr("队伍已关联项目，无法删除")
        : group.roster_frozen
          ? tr("队伍名单已冻结，无法删除")
          : tr("删除队伍 {0}", { 0: displayTitle });

  return (
    <div
      data-testid={`team-card-${group.id}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={cn(
        "u424-it gp-rainbow-ring",
        open && "open",
        dragOver && (cannotAcceptDrop ? "is-drop-no" : "is-drop-ok"),
      )}
    >
      <div className="u424-hd">
        <button
          id={headerId}
          type="button"
          className="u424-q"
          aria-expanded={open}
          aria-controls={panelId}
          title={tooltipTitle}
          onClick={() => setOpen((prev) => !prev)}
          onKeyDown={handleHeaderKeyDown}
        >
          <span className="min-w-0 flex-1 truncate text-[14px] font-semibold text-[var(--ux-ink,#0f172a)]">
            {displayTitle}
          </span>
          <span className="gp-tabular shrink-0 rounded-full bg-[#e8f0fe] px-2.5 py-0.5 text-[11.5px] font-semibold text-[#1d4ed8]">
            {tr("{0}/{1} 人", { 0: group.member_count, 1: group.max_group_size })}
          </span>
          <span className="sr-only">
            {open ? tr("收起队伍成员") : tr("展开队伍成员")}
          </span>
          <i className="u424-pm" aria-hidden="true" />
        </button>
        {canManage && onRequestDelete && (
          <TeamTrashButton470
            label={tr("删除队伍 {0}", { 0: displayTitle })}
            title={deleteDisabledReason}
            disabled={!canDeleteEmptyTeam}
            onClick={(keyboard) => onRequestDelete(group, keyboard)}
          />
        )}
      </div>

      <div
        id={panelId}
        role="region"
        aria-labelledby={headerId}
        inert={!open || undefined}
        className="u424-a"
      >
        <div>
          <div className="u424-body space-y-3 border-t border-[#e8eef8] px-3 pb-3 pt-2.5">
            {((group.project?.name && group.project.name !== group.name) || group.direction) && (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-[var(--gp-muted,#64748b)]">
                {group.project?.name && group.project.name !== group.name && (
                  <span className="truncate font-medium text-[var(--gp-ink-soft,#475569)]">
                    {group.name}
                  </span>
                )}
                {group.direction && (
                  <span className="truncate" title={group.direction}>
                    {group.direction}
                  </span>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              {sortedMembers.length === 0 ? (
                <div className="rounded-[10px] border border-dashed border-[#d7e3f7] bg-[#f8fbff] px-3 py-4 text-center text-xs text-[var(--gp-muted,#64748b)]">
                  {tr("暂无组员，可将左侧未组队学生拖拽至此队伍")}
                </div>
              ) : (
                sortedMembers.map((member) => {
                  const isLeaderRow = member.is_leader || member.id === group.leader_id;
                  const displayName = member.name || tr("未命名学生");
                  const isBusy = busyStudentId === member.id || busyGroupId === group.id;

                  return (
                    <div
                      key={member.id}
                      data-testid={`student-entity-${member.id}`}
                      className={cn(
                        "flex min-w-0 items-center justify-between gap-2 rounded-[10px] border px-2.5 py-2",
                        isLeaderRow
                          ? "border-[#dce6f7] bg-[#f5f9ff]"
                          : "border-[#edf2f7] bg-white",
                        isBusy && "opacity-60",
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            title={displayName}
                            className="truncate text-[13.5px] font-semibold text-[var(--ux-ink,#0f172a)]"
                          >
                            {displayName}
                          </span>
                          {isLeaderRow && (
                            <span title={tr("队长")} className="inline-flex shrink-0 items-center">
                              <Crown
                                size={15}
                                className="shrink-0 fill-amber-400/30 text-amber-500"
                                aria-hidden="true"
                              />
                              <span className="sr-only">{tr("队长")}</span>
                            </span>
                          )}
                        </div>
                        <div className="gp-tabular truncate text-[12px] text-[var(--gp-muted,#64748b)]">
                          {member.student_number || tr("无学号")}
                        </div>
                      </div>

                      {canManage && !group.roster_frozen && !isLeaderRow && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          pill
                          loading={settingLeaderStudentId === member.id}
                          disabled={isBusy}
                          preserveWidth
                          onClick={() => onSetLeader(group.id, member.id, group.lock_version)}
                          className="h-7 shrink-0 px-2.5 text-[11.5px]"
                        >
                          {tr("设为队长")}
                        </Button>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {(group.has_project || group.roster_frozen || isFull) && (
              <div className="flex flex-wrap items-center gap-1.5">
                {group.has_project && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#e8f0fe] px-2 py-0.5 text-[11px] font-medium text-[#1d4ed8]">
                    <ShieldCheck size={11} aria-hidden="true" />
                    {tr("已立项")}
                  </span>
                )}
                {group.roster_frozen && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                    <Lock size={11} aria-hidden="true" />
                    {tr("名单已冻结")}
                  </span>
                )}
                {isFull && (
                  <span className="rounded-full bg-[var(--gp-surface-hover,#eff0f1)] px-2 py-0.5 text-[11px] font-medium text-[var(--gp-ink-soft,#4e5969)]">
                    {tr("已满员")}
                  </span>
                )}
              </div>
            )}

            <div
              data-card-footer
              className="flex flex-wrap items-center justify-between gap-2 border-t border-[#edf2f7] pt-2.5 text-xs"
            >
              <Link
                href={`/teacher/courses/${courseId}/groups/${group.id}`}
                data-variant="tonal"
                className={buttonVariants({ variant: "tonal", size: "sm", pill: true })}
              >
                <span>{tr("查看队伍详情")}</span>
                <ArrowRight size={13} aria-hidden="true" />
              </Link>
              {group.project && (
                <Link
                  href={group.project.href}
                  data-variant="outline"
                  title={group.project.name || tr("进入项目工作台")}
                  className={cn(
                    buttonVariants({ variant: "outline", size: "sm", pill: true }),
                    "max-w-[170px] truncate",
                  )}
                >
                  <FolderKanban size={13} className="shrink-0" aria-hidden="true" />
                  <span className="truncate">{group.project.name || tr("进入项目工作台")}</span>
                </Link>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
