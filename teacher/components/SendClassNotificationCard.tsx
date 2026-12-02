"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale } from "next-intl";
import { CheckCircle2, ChevronDown, ChevronUp, Send, Users } from "lucide-react";
import { Button } from "@/shared/components/ui/button";
import { tr } from "@/shared/i18n/tr";
import { dateTime, errorText } from "@/shared/lib/b-ui";
import { cn } from "@/shared/lib/utils";
import { useWorkspace } from "@/shared/lib/workspace";
import {
  teacherClassesApi,
  teacherKeys,
  type TeacherNotificationScope,
} from "@/teacher/api/teacher-client";
import { TeacherFeedbackPill } from "@/teacher/components/TeacherFeedbackPill";

const feishuCard =
  "min-w-0 rounded-[12px] border border-[var(--gp-border,#dee0e3)] bg-[var(--gp-surface,#ffffff)] p-5 shadow-[var(--gp-shadow-card)]";
const feishuInput =
  "w-full rounded-[8px] border border-[var(--gp-border,#dee0e3)] bg-white px-3 py-2 text-sm text-[var(--gp-ink,#1f2329)] outline-none transition-colors focus:border-[var(--gp-action,#3370ff)] focus:ring-2 focus:ring-[#3370ff]/15";

const SCOPE_OPTIONS: { id: TeacherNotificationScope; label: string }[] = [
  { id: "all", label: "全班学生" },
  { id: "group", label: "指定队伍" },
  { id: "ungrouped", label: "未组队学生" },
];

export function SendClassNotificationCard({
  initialCourseId,
  defaultExpanded = false,
}: {
  initialCourseId?: string | null;
  defaultExpanded?: boolean;
}) {
  const locale = useLocale();
  const qc = useQueryClient();
  const { userId } = useWorkspace();

  const [expanded, setExpanded] = useState(defaultExpanded || Boolean(initialCourseId));
  const [courseId, setCourseId] = useState(initialCourseId ?? "");
  const [targetScope, setTargetScope] = useState<TeacherNotificationScope>("all");
  const [groupId, setGroupId] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [feedback, setFeedback] = useState<{
    tone: "success" | "error";
    message: string;
  } | null>(null);

  const classesQuery = useQuery({
    queryKey: teacherKeys.classes(userId, "active", ""),
    queryFn: () => teacherClassesApi.list("active", ""),
    enabled: Boolean(userId),
  });

  const classes = useMemo(() => classesQuery.data?.items ?? [], [classesQuery.data?.items]);

  useEffect(() => {
    if (initialCourseId) {
      setCourseId(initialCourseId);
      setExpanded(true);
    } else if (!courseId && classes.length > 0) {
      setCourseId(classes[0].id);
    }
  }, [classes, courseId, initialCourseId]);

  const plazaQuery = useQuery({
    queryKey: teacherKeys.plaza(userId, courseId),
    queryFn: () => teacherClassesApi.plaza(courseId),
    enabled: expanded && Boolean(courseId) && targetScope === "group",
  });

  const sentQuery = useQuery({
    queryKey: ["teacher-sent-notifications", userId, courseId],
    queryFn: () => teacherClassesApi.listSentNotifications(courseId),
    enabled: expanded && Boolean(courseId),
    retry: false,
  });

  const groups = useMemo(() => plazaQuery.data?.groups ?? [], [plazaQuery.data?.groups]);
  useEffect(() => {
    if (targetScope === "group" && !groupId && groups.length > 0) {
      setGroupId(groups[0].id);
    }
  }, [groupId, groups, targetScope]);

  const sendMutation = useMutation({
    mutationFn: () =>
      teacherClassesApi.sendCourseNotification(courseId, {
        title: title.trim(),
        body: body.trim(),
        target_scope: targetScope,
        group_id: targetScope === "group" ? groupId || undefined : undefined,
        locale,
      }),
    onSuccess: async (res) => {
      setTitle("");
      setBody("");
      setFeedback({
        tone: "success",
        message: tr("班级通知已发送：共触达 {0} 位学生。", { 0: res.recipients_count }),
      });
      await qc.invalidateQueries({ queryKey: ["teacher-sent-notifications", userId, courseId] });
    },
    onError: (err) => {
      setFeedback({ tone: "error", message: errorText(err) });
    },
  });

  const canSend = sentQuery.data?.can_send !== false;

  const canSubmit =
    canSend &&
    Boolean(courseId) &&
    Boolean(title.trim()) &&
    Boolean(body.trim()) &&
    (targetScope !== "group" || Boolean(groupId)) &&
    !sendMutation.isPending;

  return (
    <section data-testid="teacher-send-notification-card" className={cn(feishuCard, "space-y-4")}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-base font-semibold text-[var(--gp-ink,#1f2329)]">
            <Send size={16} className="text-[var(--gp-action,#3370ff)]" aria-hidden="true" />
            <span>{tr("发送班级通知")}</span>
          </h2>
          <p className="mt-0.5 text-xs text-[var(--gp-muted,#646a73)]">
            {tr("按班级、指定队伍或未组队学生精准推送站内通知，学生可在通知中心实时收到提醒。")}
          </p>
        </div>
        <Button
          type="button"
          variant={expanded ? "outline" : "default"}
          size="sm"
          pill
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          {expanded ? tr("收起发送面板") : tr("撰写班级通知")}
        </Button>
      </div>

      {expanded && (
        <div className="space-y-4 border-t border-[var(--gp-border-subtle,#ebedf0)] pt-4">
          {feedback && (
            <TeacherFeedbackPill
              tone={feedback.tone}
              message={feedback.message}
              autoHideMs={4500}
              onDismiss={() => setFeedback(null)}
            />
          )}

          {classes.length === 0 && !classesQuery.isLoading ? (
            <div className="rounded-[10px] border border-dashed border-[var(--gp-border,#dee0e3)] py-6 text-center text-xs text-[var(--gp-muted,#646a73)]">
              {tr("当前暂无进行中的课程班级，请先创建或进入课程。")}
            </div>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (!canSubmit) return;
                sendMutation.mutate();
              }}
              className="space-y-3.5"
            >
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div>
                  <label
                    htmlFor="teacher-notif-course"
                    className="mb-1.5 block text-xs font-semibold text-[var(--gp-ink-soft,#4e5969)]"
                  >
                    {tr("选择课程班级")}
                  </label>
                  <select
                    id="teacher-notif-course"
                    className={feishuInput}
                    value={courseId}
                    onChange={(event) => {
                      setCourseId(event.target.value);
                      setGroupId("");
                      setFeedback(null);
                    }}
                  >
                    {classes.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                        {item.semester ? ` · ${item.semester}` : ""}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <span className="mb-1.5 block text-xs font-semibold text-[var(--gp-ink-soft,#4e5969)]">
                    {tr("发送范围")}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={tr("发送范围")}>
                    {SCOPE_OPTIONS.map((opt) => {
                      const active = targetScope === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setTargetScope(opt.id)}
                          className={cn(
                            "inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
                            active
                              ? "bg-[#e8f0fe] font-semibold text-[#1d4ed8]"
                              : "border border-[var(--gp-border,#dee0e3)] bg-white text-[var(--gp-ink-soft,#4e5969)] hover:bg-[var(--gp-surface-hover,#eff0f1)]",
                          )}
                        >
                          <Users size={12} aria-hidden="true" />
                          {tr(opt.label)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {targetScope === "group" && (
                <div>
                  <label
                    htmlFor="teacher-notif-group"
                    className="mb-1.5 block text-xs font-semibold text-[var(--gp-ink-soft,#4e5969)]"
                  >
                    {tr("选择目标队伍")}
                  </label>
                  <select
                    id="teacher-notif-group"
                    className={feishuInput}
                    value={groupId}
                    onChange={(event) => setGroupId(event.target.value)}
                  >
                    {groups.length === 0 ? (
                      <option value="">{tr("当前班级暂无队伍")}</option>
                    ) : (
                      groups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {tr("{0}（{1} 人）", { 0: g.name, 1: g.member_count })}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              )}

              <div>
                <label
                  htmlFor="teacher-notif-title"
                  className="mb-1.5 block text-xs font-semibold text-[var(--gp-ink-soft,#4e5969)]"
                >
                  {tr("通知标题")}
                </label>
                <input
                  id="teacher-notif-title"
                  className={feishuInput}
                  required
                  maxLength={120}
                  placeholder={tr("例如：本周五 18:00 前完成阶段里程碑验收提交")}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </div>

              <div>
                <label
                  htmlFor="teacher-notif-body"
                  className="mb-1.5 block text-xs font-semibold text-[var(--gp-ink-soft,#4e5969)]"
                >
                  {tr("通知正文")}
                </label>
                <textarea
                  id="teacher-notif-body"
                  rows={3}
                  className={feishuInput}
                  required
                  maxLength={2000}
                  placeholder={tr("填写具体截止时间、验收要求或补充说明…")}
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                />
              </div>

              <div className="flex justify-end">
                <Button
                  type="submit"
                  variant="default"
                  size="sm"
                  pill
                  loading={sendMutation.isPending}
                  preserveWidth
                  disabled={!canSubmit}
                >
                  <Send size={14} />
                  {sendMutation.isPending ? tr("正在发送…") : tr("立即发送通知")}
                </Button>
              </div>
            </form>
          )}

          {sentQuery.data && sentQuery.data.items.length > 0 && (
            <div className="space-y-2 border-t border-[var(--gp-border-subtle,#ebedf0)] pt-3">
              <h3 className="text-xs font-semibold text-[var(--gp-ink-soft,#4e5969)]">
                {tr("最近已发班级通知")}
              </h3>
              <div className="space-y-2">
                {sentQuery.data.items.slice(0, 5).map((item) => {
                  const scopeLabel =
                    item.target_scope === "group" && item.group_name
                      ? item.group_name
                      : item.target_scope === "ungrouped"
                        ? tr("未组队学生")
                        : tr("全班学生");
                  return (
                    <div
                      key={item.batch_id}
                      className="flex flex-wrap items-start justify-between gap-2 rounded-[10px] border border-[var(--gp-border-subtle,#ebedf0)] bg-[var(--gp-surface-subtle,#f8f9fa)]/70 px-3.5 py-2.5 text-xs"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="font-semibold text-[var(--gp-ink,#1f2329)]">{item.title}</p>
                          <span className="rounded-full bg-[#e8f0fe] px-2 py-0.5 text-[10px] font-medium text-[#1d4ed8]">
                            {scopeLabel}
                          </span>
                        </div>
                        <p className="line-clamp-2 text-[var(--gp-muted,#646a73)]">{item.body}</p>
                      </div>
                      <div className="gp-tabular flex shrink-0 flex-col items-end gap-0.5 text-[11px] text-[var(--gp-muted,#646a73)]">
                        <span className="inline-flex items-center gap-1 font-medium text-[#008a5c]">
                          <CheckCircle2 size={11} />
                          {tr("触达 {0} 人", { 0: item.recipients_count })}
                        </span>
                        <span>{dateTime(item.created_at)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
