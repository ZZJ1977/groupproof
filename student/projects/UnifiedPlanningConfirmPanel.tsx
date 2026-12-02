"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Gavel,
  Scale,
  Send,
  Snowflake,
} from "lucide-react";
import { Avatar, Feedback, StatusBadge } from "@/shared/components/common";
import { bPlanningApi, type UnifiedConfirmationMember, type UnifiedPlanningStatus } from "@/student/api/b-planning";
import { bRequirementsApi } from "@/student/api/b-requirements";
import { useWorkspace } from "@/shared/lib/workspace";
import { useBErrorMessage } from "@/student/projects/use-b-error";
import { button, input, label, queryPolicy, secondary } from "@/shared/lib/b-ui";
import { useUiText } from "@/shared/i18n/use-ui-text";

type Notice = { tone: "success" | "error" | "warning" | "info"; text: string } | undefined;

const cardClass = "rounded-2xl border border-slate-200/85 bg-white shadow-xs";
const compactBtn =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-[var(--gp-action)] px-3 text-xs font-semibold text-white shadow-xs transition hover:bg-[var(--gp-action-hover)] disabled:cursor-not-allowed disabled:opacity-50";
const compactSecondary =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2.5 text-xs font-medium text-slate-700 shadow-2xs transition hover:border-slate-300 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50";

function memberBadge(
  member: UnifiedConfirmationMember,
  forceFrozen: boolean,
  tr: ReturnType<typeof useUiText>,
): { tone: "green" | "amber" | "gray"; label: string } {
  if (!member.required || member.status === "exempt") {
    return { tone: "gray", label: tr("无需确认") };
  }
  if (member.status === "confirmed") {
    return { tone: "green", label: tr("已确认") };
  }
  if (member.status === "stale") {
    return { tone: "amber", label: tr("变更待重签") };
  }
  if (forceFrozen) {
    return { tone: "amber", label: tr("待补签") };
  }
  return { tone: "amber", label: tr("待确认") };
}

function stateBadge(
  state: UnifiedPlanningStatus["state"],
  tr: ReturnType<typeof useUiText>,
): { tone: "green" | "amber" | "blue"; label: string } {
  if (state === "frozen") return { tone: "green", label: tr("规划已生效") };
  if (state === "pending_confirmation") return { tone: "amber", label: tr("待团队确认") };
  return { tone: "blue", label: tr("规划草稿") };
}

export function UnifiedPlanningConfirmPanel({
  projectId,
  variant = "full",
  showScopeEditor = true,
  onChanged,
}: {
  projectId: string;
  variant?: "full" | "compact";
  showScopeEditor?: boolean;
  onChanged?: () => void;
}) {
  const tr = useUiText();
  const errorText = useBErrorMessage();
  const { userId } = useWorkspace();
  const cache = useQueryClient();

  const [notice, setNotice] = useState<Notice>();
  const [forceOpen, setForceOpen] = useState(false);
  const [forceReason, setForceReason] = useState("");
  const [scopeOpen, setScopeOpen] = useState(false);
  const [scopeDraft, setScopeDraft] = useState<{ in_scope: string; out_of_scope: string } | null>(null);

  const statusQuery = useQuery({
    queryKey: ["b-unified-planning", userId, projectId],
    queryFn: () => bPlanningApi.getUnifiedStatus(projectId),
    ...queryPolicy,
  });

  const checklistQuery = useQuery({
    queryKey: ["b-checklist", userId, projectId],
    queryFn: () => bRequirementsApi.checklist(projectId),
    enabled: variant === "full" && showScopeEditor,
    ...queryPolicy,
  });

  const invalidateAll = () => {
    for (const name of [
      "b-unified-planning",
      "b-requirements",
      "b-req-list",
      "b-checklist",
      "b-baseline",
      "b-project-setup",
      "b-project-overview",
      "b-plan",
      "b-tasks",
      "b-milestones",
    ]) {
      void cache.invalidateQueries({ queryKey: [name, userId, projectId] });
    }
    onChanged?.();
  };

  const rebalance = useMutation({
    mutationFn: () => bPlanningApi.rebalanceWeights(projectId),
    onSuccess: () => {
      setNotice({ tone: "success", text: tr("已一键将顶层任务权重配平到 100。") });
      invalidateAll();
    },
    onError: (error) => setNotice({ tone: "error", text: errorText(error) }),
  });

  const submit = useMutation({
    mutationFn: () => bPlanningApi.submitUnifiedPlanning(projectId, { auto_rebalance: true }),
    onSuccess: (res) => {
      cache.setQueryData(["b-unified-planning", userId, projectId], res);
      setNotice({
        tone: "success",
        text:
          res.state === "frozen"
            ? tr("基线与任务分工已生效，团队现在可以直接开始执行任务。")
            : tr("已发起确认（基线 + 分工），等待有分工的成员确认。"),
      });
      invalidateAll();
    },
    onError: (error) => {
      setNotice({ tone: "error", text: errorText(error) });
      invalidateAll();
    },
  });

  const confirm = useMutation({
    mutationFn: () => bPlanningApi.confirmUnifiedPlanning(projectId),
    onSuccess: (res) => {
      cache.setQueryData(["b-unified-planning", userId, projectId], res);
      setNotice({
        tone: "success",
        text: res.can_start_execution
          ? tr("已确认基线与分工，现在可以直接开始执行任务。")
          : tr("已确认基线与我的分工，等待其余成员确认。"),
      });
      invalidateAll();
    },
    onError: (error) => {
      setNotice({ tone: "error", text: errorText(error) });
      invalidateAll();
    },
  });

  const forceFreeze = useMutation({
    mutationFn: () => bPlanningApi.forceFreezeUnifiedPlanning(projectId, forceReason.trim()),
    onSuccess: (res) => {
      cache.setQueryData(["b-unified-planning", userId, projectId], res);
      setForceOpen(false);
      setForceReason("");
      setNotice({
        tone: "success",
        text: tr("组长已拍板生效，团队可立即开工；未确认成员可随时补签。"),
      });
      invalidateAll();
    },
    onError: (error) => {
      setNotice({ tone: "error", text: errorText(error) });
      invalidateAll();
    },
  });

  const saveScope = useMutation({
    mutationFn: () => bRequirementsApi.saveScope(projectId, scopeDraft!, checklistQuery.data!.scope_version),
    onSuccess: () => {
      setScopeDraft(null);
      setNotice({ tone: "success", text: tr("范围已保存") });
      invalidateAll();
    },
    onError: (error) => setNotice({ tone: "error", text: errorText(error) }),
  });

  if (statusQuery.isPending) {
    return <div role="status" className="gp-empty">{tr("正在加载规划确认状态…")}</div>;
  }
  if (statusQuery.isError) {
    return (
      <div role="alert">
        <Feedback tone="error">{errorText(statusQuery.error)}</Feedback>
      </div>
    );
  }

  const data = statusQuery.data;
  const badge = stateBadge(data.state, tr);
  const requiredMembers = data.confirmations.filter((m) => m.required && m.status !== "exempt");
  const confirmedRequired = requiredMembers.filter((m) => m.status === "confirmed").length;
  const weightMismatch = data.counts.tasks > 0 && data.counts.root_weight_sum !== 100;
  const busy = rebalance.isPending || submit.isPending || confirm.isPending || forceFreeze.isPending;

  const isCompact = variant === "compact";
  const scopeForm = scopeDraft ?? {
    in_scope: checklistQuery.data?.in_scope ?? "",
    out_of_scope: checklistQuery.data?.out_of_scope ?? "",
  };

  return (
    <div className="space-y-3" data-testid="unified-planning-panel">
      {notice && <Feedback tone={notice.tone}>{notice.text}</Feedback>}

      {data.can_start_execution && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/75 px-3.5 py-2.5 text-xs text-emerald-900">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={15} className="shrink-0 text-emerald-600" />
            <span className="font-medium">
              {data.force_frozen
                ? tr("组长已拍板生效，所有成员现在可以直接开始执行任务。")
                : data.state === "pending_confirmation"
                  ? tr("你已完成确认，现在可以直接开始执行自己的任务；其余成员确认后规划将自动冻结。")
                  : tr("基线与任务分工已冻结生效，团队现在可以直接开始执行任务。")}
            </span>
          </div>
          <Link
            href={`/projects/${encodeURIComponent(projectId)}/tasks?view=tree`}
            className="inline-flex items-center gap-1 font-semibold text-emerald-800 hover:underline"
          >
            {tr("直接开工")}
            <ArrowRight size={13} />
          </Link>
        </div>
      )}

      <section className={isCompact ? "space-y-3" : `${cardClass} space-y-4 p-4`}>
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {data.state === "frozen" && !isCompact && (
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                <Snowflake size={16} />
              </span>
            )}
            <div>
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="text-sm font-semibold text-slate-900">{tr("统一规划确认（基线 + 分工）")}</h2>
                <StatusBadge tone={badge.tone} label={badge.label} />
                {data.force_frozen && <StatusBadge tone="amber" label={tr("组长拍板生效")} />}
              </div>
              {!isCompact && (
                <p className="mt-0.5 text-xs text-slate-500">
                  {tr("需求基线与任务分工合并为一次确认，确认后即可直接开工。")}
                </p>
              )}
            </div>
          </div>
          {isCompact && (
            <Link
              href={`/projects/${encodeURIComponent(projectId)}/requirements?section=baseline`}
              className="text-xs font-medium text-sky-700 hover:underline"
            >
              {tr("前往规划确认页 →")}
            </Link>
          )}
        </div>

        {data.force_frozen && data.force_freeze_reason && (
          <div className="rounded-xl border border-amber-200/80 bg-amber-50/60 px-3 py-2 text-xs text-amber-900">
            <span className="font-semibold">{tr("拍板原因：")}</span>{" "}
            <span>{data.force_freeze_reason}</span>
          </div>
        )}

        {/* At-a-glance counts */}
        <div className={`grid gap-2 ${isCompact ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-4"}`}>
          <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2">
            <p className="text-[11px] text-slate-500">{tr("模块")}</p>
            <p className="mt-0.5 text-base font-bold tabular-nums text-slate-900">{data.counts.modules}</p>
          </div>
          <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2">
            <div className="flex items-center justify-between gap-1">
              <p className="text-[11px] text-slate-500">{tr("需求")}</p>
              {data.counts.open_conflicts > 0 && (
                <Link
                  href={`/projects/${encodeURIComponent(projectId)}/requirements?section=conflicts`}
                  className="text-[11px] font-medium text-amber-700 hover:underline"
                >
                  {tr("{0} 冲突", { 0: data.counts.open_conflicts })}
                </Link>
              )}
            </div>
            <p className="mt-0.5 text-base font-bold tabular-nums text-slate-900">{data.counts.requirements}</p>
          </div>
          <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2">
            <div className="flex items-center justify-between gap-1">
              <p className="text-[11px] text-slate-500">{tr("任务")}</p>
              <span
                className={`font-mono text-[11px] tabular-nums ${
                  weightMismatch ? "font-semibold text-amber-700" : "text-slate-500"
                }`}
              >
                {tr("权重 {0}/100", { 0: data.counts.root_weight_sum })}
              </span>
            </div>
            <div className="mt-0.5 flex items-center justify-between gap-2">
              <p className="text-base font-bold tabular-nums text-slate-900">{data.counts.tasks}</p>
              {weightMismatch && data.state !== "frozen" && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => rebalance.mutate()}
                  className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 transition hover:bg-amber-100 disabled:opacity-50"
                >
                  <Scale size={11} />
                  {rebalance.isPending ? tr("配平中…") : tr("一键配平到 100")}
                </button>
              )}
            </div>
          </div>
          <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2">
            <p className="text-[11px] text-slate-500">{tr("里程碑")}</p>
            {data.counts.milestones > 0 ? (
              <p className="mt-0.5 text-base font-bold tabular-nums text-slate-900">{data.counts.milestones}</p>
            ) : (
              <p className="mt-1 text-xs font-medium text-slate-400">{tr("未设置（选填）")}</p>
            )}
          </div>
        </div>

        {/* Blocking issues */}
        {data.issues.length > 0 && (
          <div className="rounded-xl border border-amber-200/90 bg-amber-50/70 p-3 text-xs text-amber-900" data-testid="unified-planning-issues">
            <p className="mb-1.5 flex items-center gap-1.5 font-semibold">
              <AlertTriangle size={13} className="shrink-0 text-amber-600" />
              {tr("确认前需处理的问题（{0}）", { 0: data.issues.length })}
            </p>
            <ul className="list-disc space-y-1 pl-5 text-amber-800">
              {data.issues.map((issue, idx) => (
                <li key={`${issue.code}-${idx}`}>{issue.message}</li>
              ))}
            </ul>
          </div>
        )}

        {/* Confirmation roster */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-700">{tr("成员确认名单")}</h3>
            <span className="font-mono text-xs tabular-nums text-slate-500">
              {tr("已确认 {0}/{1}", { 0: confirmedRequired, 1: requiredMembers.length })}
            </span>
          </div>
          {data.confirmations.length === 0 ? (
            <p className="text-xs text-slate-400">{tr("暂无成员记录。")}</p>
          ) : (
            <ul className={`grid gap-2 ${isCompact ? "grid-cols-1" : "sm:grid-cols-2"}`}>
              {data.confirmations.map((member) => {
                const statusInfo = memberBadge(member, data.force_frozen, tr);
                const name = member.display_name || tr("组员");
                return (
                  <li
                    key={member.member_id || member.user_id}
                    data-testid="unified-confirmation-member"
                    className="flex items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50/55 px-3 py-2 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <Avatar name={name} size={24} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-medium text-slate-900">{name}</span>
                          {member.role === "leader" && (
                            <span className="rounded bg-sky-50 px-1 py-0.5 text-[10px] font-medium text-sky-700">
                              {tr("组长")}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-400">
                          {member.task_count > 0
                            ? tr("负责 {0} 项任务", { 0: member.task_count })
                            : tr("无分工任务")}
                          {member.confirmed_at ? ` · ${member.confirmed_at.slice(0, 16).replace("T", " ")}` : ""}
                        </p>
                      </div>
                    </div>
                    <StatusBadge tone={statusInfo.tone} label={statusInfo.label} />
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Actions */}
        {(data.can_submit || data.can_confirm || data.can_force_freeze) && (
          <div className="space-y-2.5 border-t border-slate-100 pt-3">
            <div className="flex flex-wrap items-center gap-2">
              {data.can_submit && (
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() => submit.mutate()}
                >
                  <Send size={14} />
                  {submit.isPending ? tr("正在提交确认…") : tr("发起确认（基线 + 分工）")}
                </button>
              )}

              {data.can_confirm && (
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() => confirm.mutate()}
                >
                  <Check size={14} />
                  {confirm.isPending
                    ? tr("正在确认…")
                    : data.force_frozen
                      ? tr("补签确认基线与分工")
                      : tr("确认基线与我的分工")}
                </button>
              )}

              {data.can_force_freeze && (
                <button
                  type="button"
                  className={secondary}
                  disabled={busy}
                  onClick={() => setForceOpen((prev) => !prev)}
                >
                  <Gavel size={14} />
                  {tr("组长拍板生效")}
                </button>
              )}
            </div>

            {forceOpen && data.can_force_freeze && (
              <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50/50 p-3">
                <p className="text-xs text-slate-600">
                  {tr("拍板后基线与任务分工立即生效，全组可直接开工；未确认成员可随时补签，原因会记入操作记录。")}
                </p>
                <div>
                  <label className={label} htmlFor={`unified-force-reason-${variant}`}>
                    {tr("拍板原因（必填）")}
                  </label>
                  <textarea
                    id={`unified-force-reason-${variant}`}
                    className={input}
                    rows={2}
                    minLength={2}
                    maxLength={2000}
                    placeholder={tr("例如：截止临近，需按当前分工立即开始开发")}
                    value={forceReason}
                    disabled={forceFreeze.isPending}
                    onChange={(event) => setForceReason(event.target.value)}
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    className={compactSecondary}
                    disabled={forceFreeze.isPending}
                    onClick={() => {
                      setForceOpen(false);
                      setForceReason("");
                    }}
                  >
                    {tr("取消")}
                  </button>
                  <button
                    type="button"
                    className={compactBtn}
                    disabled={forceFreeze.isPending || forceReason.trim().length < 2}
                    onClick={() => forceFreeze.mutate()}
                  >
                    {forceFreeze.isPending ? tr("处理中…") : tr("确认拍板生效")}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Optional non-blocking inline scope editor on full view */}
        {!isCompact && showScopeEditor && checklistQuery.data && data.state !== "frozen" && (
          <div className="border-t border-slate-100 pt-3">
            <button
              type="button"
              aria-expanded={scopeOpen}
              onClick={() => setScopeOpen((prev) => !prev)}
              className="flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
            >
              {scopeOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              {tr("项目范围说明（可选编辑）")}
            </button>
            {scopeOpen && (
              <div className="mt-2.5 space-y-2.5 rounded-xl border border-slate-200/80 bg-slate-50/50 p-3">
                <div>
                  <label className={label} htmlFor="unified-scope-in">{tr("本项目要做什么")}</label>
                  <textarea
                    id="unified-scope-in"
                    className={input}
                    rows={2}
                    maxLength={5000}
                    value={scopeForm.in_scope}
                    disabled={saveScope.isPending}
                    onChange={(event) => setScopeDraft({ ...scopeForm, in_scope: event.target.value })}
                  />
                </div>
                <div>
                  <label className={label} htmlFor="unified-scope-out">{tr("明确不做什么（可选）")}</label>
                  <textarea
                    id="unified-scope-out"
                    className={input}
                    rows={2}
                    maxLength={5000}
                    value={scopeForm.out_of_scope}
                    disabled={saveScope.isPending}
                    onChange={(event) => setScopeDraft({ ...scopeForm, out_of_scope: event.target.value })}
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    className={compactSecondary}
                    disabled={!scopeDraft || saveScope.isPending}
                    onClick={() => saveScope.mutate()}
                  >
                    {saveScope.isPending ? tr("正在保存…") : tr("保存范围")}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
