"use client";

import { useState } from "react";
import Link from "next/link";
import type { UseQueryResult } from "@tanstack/react-query";
import { CheckCircle2, ExternalLink, FileCode2 } from "lucide-react";
import { Feedback, StatusBadge } from "@/shared/components/common";
import { bTasksApi } from "@/student/api/b-tasks";
import type { CriterionRecheck } from "@/student/api/c-criterion-rechecks";
import type { components } from "@/packages/domain/api.generated";
import { apiErrorText } from "@/shared/i18n/api-error-text";
import { tr } from "@/shared/i18n/tr";
import { apiButton, projectApi, safeHttps } from "@/shared/lib/c-project-api";

type EvidenceItem = components["schemas"]["EvidenceDTO"];

type Props = {
  projectId: string;
  taskId: string;
  taskStatus: string;
  actorId: string;
  canLeadOrTeach: boolean;
  isLeader?: boolean;
  isResponsible: boolean;
  canCaptureEvidence: boolean;
  criteria: { id: string; text: string }[];
  requirements: { id: string; title: string }[];
  rechecks?: UseQueryResult<CriterionRecheck[]>;
  evidences: EvidenceItem[];
  onChanged: () => Promise<void>;
};

export function TaskCriteriaPanel({
  projectId,
  taskId,
  taskStatus,
  actorId,
  canLeadOrTeach,
  isLeader = false,
  isResponsible,
  canCaptureEvidence,
  criteria,
  requirements,
  rechecks,
  evidences,
  onChanged,
}: Props) {
  const canConfirmComplete = isResponsible || isLeader;
  const current = rechecks?.isSuccess && !rechecks.isFetching ? rechecks.data : [];
  const byCriterion = new Map(current.map((row) => [row.criterion_id, row]));
  const titles = new Map(requirements.map((requirement) => [requirement.id, requirement.title]));
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error" | "info"; text: string } | null>(null);

  const activeEvidences = evidences.filter((ev) => !ev.source_changed && ["candidate", "pending_confirmation", "formal"].includes(ev.status));
  const evidenceByCriterion = new Map<string, EvidenceItem[]>();
  for (const ev of activeEvidences) {
    for (const cid of ev.criterion_ids) {
      evidenceByCriterion.set(cid, [...(evidenceByCriterion.get(cid) ?? []), ev]);
    }
  }

  const confirmedCount = criteria.filter((c) => (evidenceByCriterion.get(c.id) ?? []).some((ev) => ev.effective)).length;
  const evidencedCount = criteria.filter((c) => (evidenceByCriterion.get(c.id) ?? []).length > 0).length;
  const allConfirmed = criteria.length > 0 && confirmedCount === criteria.length;
  const allAiPassed = criteria.length > 0 && evidencedCount === criteria.length;
  const partialAiPassed = criteria.length > 0 && evidencedCount > 0 && evidencedCount < criteria.length;

  const canAdopt = (ev: EvidenceItem) =>
    canCaptureEvidence && !ev.source_changed && ["candidate", "pending_confirmation"].includes(ev.status) && (ev.author_id === actorId || canLeadOrTeach);
  const adoptableEvidences = activeEvidences.filter((ev) => canAdopt(ev));

  async function adoptAllEvidences() {
    if (busyId !== null || adoptableEvidences.length === 0) return;
    setBusyId("adopt-all");
    setNotice(null);
    try {
      const items = adoptableEvidences.map((ev) => ({
        evidence_id: ev.id,
        expected_version: ev.lock_version,
      }));
      const idempotencyKey = `adopt-crit-batch-${taskId}-${items.length}-${Date.now()}`;
      const res = await projectApi.batchAdopt(
        projectId,
        {
          items,
          reason: "核对代码改动符合对应交付标准，批量确认采纳为正式证据。",
        },
        idempotencyKey,
      );
      await onChanged();
      setNotice({
        tone: "success",
        text: tr("已批量采纳 {0} 条正式证据；若全部交付标准均已确认达标，可直接点击「全部标准达标 · 提交并完成任务」。", {
          0: res.count,
        }),
      });
    } catch (err) {
      setNotice({ tone: "error", text: apiErrorText(err) });
    } finally {
      setBusyId(null);
    }
  }

  async function adoptEvidence(ev: EvidenceItem) {
    setBusyId(ev.id);
    setNotice(null);
    try {
      const idempotencyKey = `adopt-crit-${ev.id}-v${ev.lock_version}-${Date.now()}`;
      await projectApi.adopt(
        projectId,
        ev.id,
        { expected_version: ev.lock_version, reason: "核对代码改动符合对应交付标准，确认采纳为正式证据。" },
        idempotencyKey,
      );
      await onChanged();
      setNotice({
        tone: "success",
        text: tr("已采纳代码证据「{0}」为正式证据，对应交付标准已确认达标。", { 0: ev.title }),
      });
    } catch (err) {
      setNotice({ tone: "error", text: apiErrorText(err) });
    } finally {
      setBusyId(null);
    }
  }

  async function completeTask(autoAdoptCandidates = false) {
    setBusyId("complete-task");
    setNotice(null);
    try {
      const res = await bTasksApi.completeByCriteria(
        projectId,
        taskId,
        autoAdoptCandidates
          ? "核对 AI 验收结果与代码实现说明无误，一键确认采纳候选证据并完成任务。"
          : "全部交付标准均已核对真实代码证据并确认达标，确认完成任务。",
        autoAdoptCandidates,
      );
      await onChanged();
      setNotice({
        tone: "success",
        text:
          res.task_status === "completed"
            ? "已确认 AI 验收结果并完成正式验收，任务状态已更新为「已完成（100%）」。"
            : "已记录你的验收确认，等待其余任务负责人完成确认后正式办结。",
      });
    } catch (err) {
      setNotice({ tone: "error", text: apiErrorText(err) });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="rounded-2xl border border-slate-200/85 bg-white p-4 shadow-xs">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-900">AI 自动验收结果与交付标准</h2>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <Link className="gp-link" href={`/projects/${projectId}/evidence?task=${taskId}`}>
            证据中心 →
          </Link>
          <Link className="gp-link" href={`/projects/${projectId}/tasks?view=plan&task=${taskId}`}>
            修改标准 →
          </Link>
        </div>
      </div>

      {criteria.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/75 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-slate-600">
            <span className="font-medium text-slate-900">{tr("共 {0} 条", { 0: criteria.length })}</span>
            <span className="text-slate-300">·</span>
            <span className="font-medium text-sky-700">
              {tr("AI 通过 {0}/{1}", { 0: evidencedCount, 1: criteria.length })}
            </span>
            <span className="text-slate-300">·</span>
            <span className="font-medium text-emerald-700">
              {tr("已正式确认 {0}/{1}", { 0: confirmedCount, 1: criteria.length })}
            </span>
          </div>
          {adoptableEvidences.length > 0 && (
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-white px-2.5 py-1 text-xs font-medium text-sky-700 transition hover:bg-sky-50 disabled:opacity-50"
              disabled={busyId !== null}
              onClick={() => void adoptAllEvidences()}
            >
              <CheckCircle2 size={12} />
              {busyId === "adopt-all" ? "正在批量采纳…" : tr("仅批量采纳证据 ({0})", { 0: adoptableEvidences.length })}
            </button>
          )}
        </div>
      )}

      {taskStatus === "completed" && criteria.length > 0 && (
        <div className="mb-3 rounded-xl border border-emerald-200 bg-emerald-50/80 px-3.5 py-2.5 text-xs text-emerald-900">
          <p className="font-semibold">
            {tr("正式验收已通过（{0}/{1}）· 任务已完成（100%）", { 0: confirmedCount, 1: criteria.length })}
          </p>
          <p className="mt-0.5 text-emerald-700">全部交付标准均已由真实代码证据核验并完成人工确认。</p>
        </div>
      )}

      {allAiPassed && taskStatus !== "completed" && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/80 px-3.5 py-2.5">
          <div className="min-w-0 flex-1 text-xs text-emerald-900">
            <p className="font-semibold">
              {allConfirmed
                ? tr("全部 {0}/{1} 条交付标准已由正式证据确认达标", { 0: criteria.length, 1: criteria.length })
                : tr("AI 自动验收结果：全部通过（{0}/{1} 条标准已由代码实现覆盖）", {
                    0: evidencedCount,
                    1: criteria.length,
                  })}
            </p>
            <p className="mt-0.5 text-emerald-700">
              {canConfirmComplete
                ? isResponsible
                  ? allConfirmed
                    ? "点击右侧按钮将自动完成完整性核验与验收记录，并将本任务标记为「已完成（100%）」。"
                    : "AI 已完成逐条核验并生成下方实现说明，无需逐条点采纳，核对无误后点击右侧按钮即可一键确认并完成任务。"
                  : "AI 已核验全部交付标准达标，作为项目组长可直接一键确认完成任务（贡献仍归属任务负责人）。"
                : "AI 已核验全部交付标准达标，等待本任务负责人或项目组长一键确认完成任务。"}
            </p>
          </div>
          {canConfirmComplete && (
            <button
              type="button"
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white shadow-2xs transition hover:bg-emerald-700 disabled:opacity-50"
              disabled={busyId !== null}
              onClick={() => void completeTask(!allConfirmed)}
            >
              <CheckCircle2 size={14} />
              {busyId === "complete-task"
                ? "正在确认完成…"
                : allConfirmed
                  ? "全部标准达标 · 提交并完成任务"
                  : "确认 AI 验收并完成任务"}
            </button>
          )}
        </div>
      )}

      {partialAiPassed && taskStatus !== "completed" && (
        <div className="mb-3">
          <Feedback tone="warning">
            {tr("AI 自动验收结果：部分通过（已通过 {0}/{1} 条，尚缺 {2} 条代码证据）。", {
              0: evidencedCount,
              1: criteria.length,
              2: criteria.length - evidencedCount,
            })}
          </Feedback>
        </div>
      )}

      {!allAiPassed && !partialAiPassed && taskStatus !== "completed" && criteria.length > 0 && (
        <div className="mb-3">
          <Feedback tone="info">
            AI 自动验收结果：待补充（尚未匹配到覆盖交付标准的代码提交）。提交对应代码后会自动归集，也可手动补充证据。
          </Feedback>
        </div>
      )}

      {notice && (
        <div className="mb-3">
          <Feedback tone={notice.tone}>{notice.text}</Feedback>
        </div>
      )}

      {criteria.length === 0 && <p className="text-xs text-slate-500">暂无验收标准。</p>}

      <ul className="divide-y divide-slate-100">
        {criteria.map((criterion) => {
          const row = byCriterion.get(criterion.id);
          const linked = evidenceByCriterion.get(criterion.id) ?? [];
          const confirmed = linked.some((ev) => ev.effective);
          return (
            <li key={criterion.id} className="py-2.5 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="text-sm font-medium text-slate-900">{criterion.text}</p>
                {confirmed ? (
                  <StatusBadge tone="green" label="已正式确认通过" />
                ) : linked.length > 0 ? (
                  <StatusBadge tone="blue" label="AI 验收通过 · 待确认" />
                ) : (
                  <StatusBadge tone="gray" label="AI 未通过 · 缺证据" />
                )}
              </div>

              {linked.length > 0 && (
                <div className="mt-2 space-y-1.5">
                  {linked.map((ev) => {
                    const url = safeHttps(ev.source_url, ev.source_type === "github");
                    const lines = (ev.description ?? "").split(/\r?\n/).filter((line) => line.trim());
                    const leadLine = lines.find((line) => line.startsWith("实现内容：") || line.startsWith("AI 代码实现分析：")) ?? lines[0];
                    const extraLines = lines.filter((line) => line !== leadLine);
                    const leadColonIdx = leadLine ? leadLine.indexOf("：") : -1;
                    return (
                      <div key={ev.id} className="flex flex-wrap items-start justify-between gap-2 rounded-xl bg-slate-50/90 px-3 py-2 text-xs">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <FileCode2 size={13} className="shrink-0 text-sky-600" />
                            <Link className="font-medium text-slate-800 hover:underline" href={`/projects/${projectId}/evidence?evidence=${ev.id}`}>
                              {ev.title}
                            </Link>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                ev.effective ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"
                              }`}
                            >
                              {ev.effective ? "正式证据" : "候选代码证据"}
                            </span>
                            {url && (
                              <a
                                className="inline-flex items-center gap-0.5 text-sky-700 hover:underline"
                                href={url}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                GitHub <ExternalLink size={11} />
                              </a>
                            )}
                          </div>
                          {leadLine && (
                            <p className="mt-1 line-clamp-2 text-xs leading-5 text-slate-700">
                              {leadColonIdx > 0 ? (
                                <>
                                  <strong className="font-semibold text-slate-800">{tr(leadLine.slice(0, leadColonIdx + 1))}</strong>
                                  {leadLine.slice(leadColonIdx + 1)}
                                </>
                              ) : (
                                leadLine
                              )}
                            </p>
                          )}
                          {extraLines.length > 0 && (
                            <details className="mt-1">
                              <summary className="cursor-pointer select-none text-[11px] font-medium text-slate-500 hover:text-slate-700">
                                展开完整 AI 分析
                              </summary>
                              <div className="mt-1 space-y-1 border-t border-slate-200/70 pt-1">
                                {extraLines.map((line, lineIdx) => {
                                  const isDetail =
                                    line.startsWith("实现内容：") ||
                                    line.startsWith("AI 代码实现分析：") ||
                                    line.startsWith("影响范围：") ||
                                    line.startsWith("验证说明：");
                                  const colonIdx = line.indexOf("：");
                                  return isDetail && colonIdx > 0 ? (
                                    <p key={lineIdx} className="text-xs leading-5 text-slate-700">
                                      <strong className="font-semibold text-slate-800">{tr(line.slice(0, colonIdx + 1))}</strong>
                                      {line.slice(colonIdx + 1)}
                                    </p>
                                  ) : (
                                    <p key={lineIdx} className="text-[11px] leading-4 text-slate-500">
                                      {line}
                                    </p>
                                  );
                                })}
                              </div>
                            </details>
                          )}
                        </div>
                        {canAdopt(ev) && (
                          <button
                            type="button"
                            className="shrink-0 rounded-md border border-sky-200 bg-white px-2.5 py-1 text-xs font-medium text-sky-700 hover:bg-sky-50 disabled:opacity-50"
                            disabled={busyId !== null}
                            onClick={() => void adoptEvidence(ev)}
                          >
                            {busyId === ev.id ? "确认中…" : "确认采纳此证据"}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {row && (
                <div className="mt-2 rounded-r-lg border-l-2 border-amber-500 bg-amber-50/50 py-1.5 pl-3 text-xs text-slate-700">
                  <strong className="text-amber-900">需要重新检查</strong>
                  <p className="mt-0.5">
                    {tr("{0} · 需求版本 {1}", {
                      0: titles.get(row.requirement_id) ?? "关联需求",
                      1: row.requirement_version_no,
                    })}
                  </p>
                  {row.reason && <p className="mt-0.5">{row.reason}</p>}
                  <p className="mt-0.5 text-slate-500">{row.verification_notified ? "已通知验收方" : "待通知验收方"}</p>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {rechecks?.isFetching && (
        <p role="status" className="mt-2 text-xs text-slate-500">
          正在读取复核记录…
        </p>
      )}
      {rechecks?.isError && (
        <div role="alert" className="mt-2 rounded-xl border border-amber-200 bg-amber-50/60 p-3 text-xs text-amber-900">
          <p>暂时无法读取验收标准的复核状态。</p>
          <button className={`${apiButton} mt-2`} onClick={() => void rechecks.refetch()}>
            重试复核记录
          </button>
        </div>
      )}
    </section>
  );
}
