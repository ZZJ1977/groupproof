"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale } from "next-intl";
import { Bot, CheckCircle2, ChevronDown, ChevronRight, PenLine, Sparkles, Upload } from "lucide-react";
import { EmptyState, Feedback, StatusBadge } from "@/shared/components/common";
import { BApiError } from "@/student/api/b-client";
import { bRequirementsApi, type BConflict, type BPriority, type BRequirement, type BRequirementsBoard } from "@/student/api/b-requirements";
import { UnifiedPlanningConfirmPanel } from "@/student/projects/UnifiedPlanningConfirmPanel";
import { useWorkspace } from "@/shared/lib/workspace";
import { useBErrorMessage } from "@/student/projects/use-b-error";
import { button, input, label, queryPolicy, secondary } from "@/shared/lib/b-ui";
import { useUiText } from "@/shared/i18n/use-ui-text";

type Notice = { tone: "success" | "error" | "warning" | "info"; text: string } | undefined;
const priorityLabel: Record<BPriority, string> = { high: "高", medium: "中", low: "低" };
const cardClass = "rounded-2xl border border-slate-200/85 bg-white shadow-xs";
const compactBtn = "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-[var(--gp-action)] px-3 text-xs font-semibold text-white shadow-xs transition hover:bg-[var(--gp-action-hover)] disabled:cursor-not-allowed disabled:opacity-50";
const compactSecondary = "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2.5 text-xs font-medium text-slate-700 shadow-2xs transition hover:border-slate-300 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50";

function useBoard(projectId: string) {
  const { userId } = useWorkspace();
  const cache = useQueryClient();
  const key = ["b-requirements", userId, projectId];
  const query = useQuery({
    queryKey: key,
    queryFn: () => bRequirementsApi.board(projectId),
    ...queryPolicy,
    // Poll only while an analysis is running.
    refetchInterval: (state) => (state.state.data?.latest_run?.status === "processing" ? 2000 : false),
  });
  const refresh = () => {
    for (const name of ["b-unified-planning", "b-requirements", "b-req-list", "b-checklist", "b-baseline", "b-project-setup", "b-project-overview", "b-plan", "b-tasks", "b-milestones", "b-suggestions"]) {
      void cache.invalidateQueries({ queryKey: [name, userId, projectId] });
    }
  };
  return { query, refresh };
}

export function RunStatus({ board, compact = false }: { board: BRequirementsBoard; compact?: boolean }) {
  const tr = useUiText();
  const run = board.latest_run;
  if (!run) {
    return <span className="text-xs text-slate-500">{tr("还没有分析过。分析会读取已就绪的资料正文，生成需求草案供大家修改。")}</span>;
  }
  if (run.status === "processing") {
    return compact
      ? <span role="status" className="text-xs font-medium text-sky-700">{tr("正在分析资料，处理中…")}</span>
      : <div role="status"><Feedback tone="info">{tr("正在分析资料，处理中…")}</Feedback></div>;
  }
  if (run.status === "unavailable") {
    return compact
      ? <span className="text-xs font-medium text-amber-700">{tr("AI 暂不可用，请在下面手动录入模块和需求，流程可以照常走完。")}</span>
      : <Feedback tone="warning">{tr("AI 暂不可用，请在下面手动录入模块和需求，流程可以照常走完。")}</Feedback>;
  }
  if (run.status === "failed") {
    const msg = run.error_message ?? tr("分析失败，请重试或手动录入需求。");
    return compact ? <span className="text-xs font-medium text-rose-700">{msg}</span> : <Feedback tone="error">{msg}</Feedback>;
  }
  const s = (run.summary ?? {}) as Record<string, number | undefined>;
  const placeholder = run.is_placeholder ? tr("（当前是示例结果，接入真实 AI 后会替换）") : "";
  const isBlueprintRun =
    s.modules_added !== undefined || s.milestones_added !== undefined || s.tasks_added !== undefined;
  const milestonesAdded = s.milestones_added ?? 0;
  const text = isBlueprintRun
    ? milestonesAdded > 0
      ? tr("AI 已生成规划草案：{0} 个模块、{1} 条需求、{2} 个里程碑、{3} 项任务。{4}", {
          0: s.modules_added ?? 0,
          1: s.requirements_added ?? 0,
          2: milestonesAdded,
          3: s.tasks_added ?? 0,
          4: placeholder,
        })
      : tr("AI 已生成规划草案：{0} 个模块、{1} 条需求、{2} 项任务（未设置里程碑，可按需添加）。{3}", {
          0: s.modules_added ?? 0,
          1: s.requirements_added ?? 0,
          2: s.tasks_added ?? 0,
          3: placeholder,
        })
    : tr("分析完成：新增 {0} 条需求、{1} 个冲突；保留人工新增或修改的 {2} 条。{3}", {
        0: s.requirements_added ?? 0,
        1: s.conflicts_added ?? 0,
        2: s.requirements_kept ?? 0,
        3: placeholder,
      });
  return compact ? <span className="text-xs text-emerald-700">{text}</span> : <Feedback tone="success">{text}</Feedback>;
}

function RequirementRow({ projectId, row, board, onSaved }: { projectId: string; row: BRequirement; board: BRequirementsBoard; onSaved: () => void }) {
  const tr = useUiText();
  const errorText = useBErrorMessage();
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [form, setForm] = useState({ title: row.title, description: row.description ?? "", priority: row.priority, module_id: row.module_id });
  const [notice, setNotice] = useState<Notice>();
  const save = useMutation({
    mutationFn: () => bRequirementsApi.updateRequirement(projectId, row, { ...form, title: form.title.trim(), description: form.description.trim() || undefined }),
    onSuccess: () => { setEditing(false); setNotice(undefined); onSaved(); },
    onError: (error) => { setNotice({ tone: "error", text: errorText(error) }); if (error instanceof BApiError && error.code === "VERSION_CONFLICT") onSaved(); },
  });

  if (editing) {
    return <li className="space-y-2 bg-slate-50/70 px-4 py-3">
      {notice && <Feedback tone={notice.tone}>{notice.text}</Feedback>}
      <div><label className={label} htmlFor={`req-title-${row.id}`}>{tr("需求标题")}</label><input id={`req-title-${row.id}`} className={input} maxLength={240} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></div>
      <div><label className={label} htmlFor={`req-desc-${row.id}`}>{tr("说明")}</label><textarea id={`req-desc-${row.id}`} className={input} rows={2} maxLength={5000} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div><label className={label} htmlFor={`req-module-${row.id}`}>{tr("模块")}</label><select id={`req-module-${row.id}`} className={input} value={form.module_id} onChange={(e) => setForm({ ...form, module_id: e.target.value })}>{board.modules.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></div>
        <div><label className={label} htmlFor={`req-priority-${row.id}`}>{tr("优先级")}</label><select id={`req-priority-${row.id}`} className={input} value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value as BPriority })}>{(["high", "medium", "low"] as const).map((v) => <option key={v} value={v}>{tr(priorityLabel[v])}</option>)}</select></div>
      </div>
      <div className="flex justify-end gap-2"><button type="button" className={compactSecondary} onClick={() => setEditing(false)}>{tr("取消")}</button><button type="button" className={compactBtn} disabled={save.isPending || !form.title.trim()} onClick={() => save.mutate()}>{tr("保存")}</button></div>
    </li>;
  }

  const longDesc = Boolean(row.description && row.description.length > 140);
  return <li className={`px-4 py-2 text-xs transition-colors hover:bg-slate-50/60 ${row.excluded ? "opacity-50" : ""}`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0 flex-1">
        <span className={`text-sm font-medium text-slate-900 ${row.excluded ? "line-through" : ""}`}>{row.title}</span>
      </div>
      <span className="flex flex-wrap items-center gap-1.5">
        <StatusBadge tone={row.priority === "high" ? "amber" : "gray"} label={tr("优先级 {0}", { 0: tr(priorityLabel[row.priority]) })} />
        {row.origin === "ai" ? <StatusBadge tone="blue" label={row.edited_by_human ? tr("AI · 已人工修改") : tr("AI 草案")} /> : <StatusBadge tone="green" label={tr("手工录入")} />}
        {row.excluded && <StatusBadge tone="amber" label={tr("冲突处理后未采用")} />}
        {board.editable && !row.excluded && (
          <button type="button" className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 hover:bg-slate-50" aria-label={tr("编辑需求 {0}", { 0: row.title })} onClick={() => setEditing(true)}>
            <PenLine size={12} />{tr("编辑")}
          </button>
        )}
      </span>
    </div>
    {row.description && (
      <div className="mt-1 text-xs text-slate-600">
        <p className={`whitespace-pre-wrap ${!expanded && longDesc ? "line-clamp-2" : ""}`}>{row.description}</p>
        {longDesc && (
          <button type="button" className="mt-0.5 text-[11px] font-medium text-sky-700 hover:underline" onClick={() => setExpanded((v) => !v)}>
            {expanded ? tr("收起") : tr("展开说明")}
          </button>
        )}
      </div>
    )}
    {row.sources.length > 0 && (
      <ul className="mt-1.5 flex flex-wrap gap-1.5">
        {row.sources.map((s, i) => (
          <li key={i} className="rounded-md bg-slate-50 px-2 py-0.5 text-[11px] text-slate-500">
            {tr("出处：{0} · 第 {1} 段 —— “{2}”", { 0: s.material_title ?? tr("资料"), 1: s.segment_id?.replace(/^p/, "") ?? "?", 2: s.quote })}
          </li>
        ))}
      </ul>
    )}
  </li>;
}

/** Requirements workspace: AI analysis is optional and manual entry is always available. */
export function RequirementsStep({ projectId, onOpenMaterials }: { projectId: string; onOpenMaterials?: () => void }) {
  const locale = useLocale();
  const tr = useUiText();
  const errorText = useBErrorMessage();
  const { query, refresh } = useBoard(projectId);
  const [notice, setNotice] = useState<Notice>();
  const [moduleName, setModuleName] = useState("");
  const [draft, setDraft] = useState({ module_id: "", title: "", description: "", priority: "medium" as BPriority });
  const [collapsedModules, setCollapsedModules] = useState<Record<string, boolean>>({});
  const [includeMilestones, setIncludeMilestones] = useState(true);
  const analyse = useMutation({ mutationFn: () => bRequirementsApi.analyse(projectId, locale), onSuccess: () => { setNotice(undefined); refresh(); }, onError: (error) => setNotice({ tone: "error", text: errorText(error) }) });
  const blueprint = useMutation({
    mutationFn: () => bRequirementsApi.generateBlueprint(projectId, { include_milestones: includeMilestones, locale }),
    onSuccess: (res) => {
      setNotice({
        tone: "success",
        text:
          res.milestones_added > 0
            ? tr("AI 已解析项目资料：生成 {0} 个模块、{1} 条需求、{2} 个里程碑与 {3} 项任务草案，核对后可在「规划确认」一次确认生效。", {
                0: res.modules_added,
                1: res.requirements_added,
                2: res.milestones_added,
                3: res.tasks_added,
              })
            : tr("AI 已解析项目资料：生成 {0} 个模块、{1} 条需求与 {2} 项任务草案（未设置里程碑，可按需添加），核对后可在「规划确认」一次确认生效。", {
                0: res.modules_added,
                1: res.requirements_added,
                2: res.tasks_added,
              }),
      });
      refresh();
    },
    onError: (error) => setNotice({ tone: "error", text: errorText(error) }),
  });
  const addModule = useMutation({ mutationFn: () => bRequirementsApi.createModule(projectId, { name: moduleName.trim() }), onSuccess: (row) => { setModuleName(""); setDraft((d) => ({ ...d, module_id: d.module_id || row.id })); refresh(); }, onError: (error) => setNotice({ tone: "error", text: errorText(error) }) });
  const addRequirement = useMutation({
    mutationFn: () => bRequirementsApi.createRequirement(projectId, { module_id: draft.module_id || query.data!.modules[0].id, title: draft.title.trim(), description: draft.description.trim() || undefined, priority: draft.priority }),
    onSuccess: () => { setDraft((d) => ({ ...d, title: "", description: "" })); setNotice({ tone: "success", text: tr("已添加需求") }); refresh(); },
    onError: (error) => setNotice({ tone: "error", text: errorText(error) }),
  });

  if (query.isPending) return <div role="status" className="gp-empty">{tr("正在加载需求…")}</div>;
  if (query.isError) return <div role="alert"><Feedback tone="error">{errorText(query.error)}</Feedback></div>;
  const board = query.data;
  const running = board.latest_run?.status === "processing";

  return <div className="space-y-3.5">
    {notice && <Feedback tone={notice.tone}>{notice.text}</Feedback>}

    <div className={`${cardClass} flex flex-wrap items-center justify-between gap-3 px-4 py-2.5`}>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="gp-eyebrow">AI 辅助分析</span>
          <h2 className="text-sm font-semibold text-slate-900">{tr("需求分析")}</h2>
        </div>
        <RunStatus board={board} />
      </div>
      {board.editable && (
        <div className="flex flex-col items-end gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            {onOpenMaterials && (
              <button type="button" className={compactSecondary} onClick={onOpenMaterials}>
                <Upload size={13} />
                {tr("上传/导入资料")}
              </button>
            )}
            <button type="button" className={compactBtn} disabled={running || analyse.isPending || blueprint.isPending} onClick={() => blueprint.mutate()}>
              <Sparkles size={13} />
              {blueprint.isPending ? tr("AI 正在生成全流程规划…") : tr("AI 一键生成规划草案")}
            </button>
            <button type="button" className={compactSecondary} disabled={running || analyse.isPending || blueprint.isPending} onClick={() => analyse.mutate()}>
              <Bot size={13} />
              {board.latest_run ? tr("重新分析") : tr("开始分析")}
            </button>
          </div>
          <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-500">
            <input
              type="checkbox"
              checked={includeMilestones}
              disabled={running || blueprint.isPending}
              onChange={(event) => setIncludeMilestones(event.target.checked)}
            />
            <span>{tr("同时生成阶段里程碑（选填）")}</span>
          </label>
        </div>
      )}
    </div>

    {board.modules.length === 0 ? (
      <div className={`${cardClass} p-4`}>
        <EmptyState title={tr("还没有模块和需求")} description={board.editable ? tr("可以先分析资料，也可以直接手动添加。") : undefined} />
      </div>
    ) : (
      <div className="space-y-2.5">
        {board.modules.map((module) => {
          const isCollapsed = Boolean(collapsedModules[module.id]);
          const moduleReqs = board.requirements.filter((r) => r.module_id === module.id);
          return (
            <div key={module.id} className={`${cardClass} overflow-hidden`}>
              <button
                type="button"
                className="flex w-full items-center justify-between border-b border-slate-100 bg-slate-50/70 px-4 py-2 text-left transition hover:bg-slate-100/70"
                aria-expanded={!isCollapsed}
                onClick={() => setCollapsedModules((prev) => ({ ...prev, [module.id]: !prev[module.id] }))}
              >
                <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                  {isCollapsed ? <ChevronRight size={14} className="text-slate-400" /> : <ChevronDown size={14} className="text-slate-400" />}
                  {tr("{0}（{1} 条）", { 0: module.name, 1: module.requirement_count })}
                </span>
                {module.owner?.name && <span className="text-[11px] text-slate-500">{tr("负责人：{0}", { 0: module.owner.name })}</span>}
              </button>
              {!isCollapsed && (
                <>
                  <ul className="divide-y divide-slate-100">
                    {moduleReqs.map((row) => <RequirementRow key={`${row.id}:${row.lock_version}`} projectId={projectId} row={row} board={board} onSaved={refresh} />)}
                  </ul>
                  {module.requirement_count === 0 && <p className="px-4 py-2 text-xs text-slate-500">{tr("这个模块还没有需求。")}</p>}
                </>
              )}
            </div>
          );
        })}
      </div>
    )}

    {board.editable && (
      <div className={`${cardClass} space-y-3 p-3.5`}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900">{tr("手动添加")}</h3>
        </div>
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); addModule.mutate(); }}>
          <div className="min-w-[200px] max-w-sm flex-1">
            <label className={label} htmlFor="b-new-module">{tr("新模块名称")}</label>
            <input id="b-new-module" className={input} maxLength={200} placeholder={tr("例如：用户认证、任务看板")} value={moduleName} onChange={(e) => setModuleName(e.target.value)} />
          </div>
          <button type="submit" className={secondary} disabled={addModule.isPending || !moduleName.trim()}>{tr("添加模块")}</button>
        </form>
        {board.modules.length > 0 && (
          <form className="space-y-2.5 border-t border-slate-100 pt-3" onSubmit={(e) => { e.preventDefault(); addRequirement.mutate(); }}>
            <div className="grid gap-2.5 md:grid-cols-[minmax(0,1fr)_170px_110px]">
              <div><label className={label} htmlFor="b-new-req-title">{tr("需求标题")}</label><input id="b-new-req-title" className={input} maxLength={240} placeholder={tr("输入简明的功能需求标题")} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></div>
              <div><label className={label} htmlFor="b-new-req-module">{tr("所属模块")}</label><select id="b-new-req-module" className={input} value={draft.module_id || board.modules[0].id} onChange={(e) => setDraft({ ...draft, module_id: e.target.value })}>{board.modules.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></div>
              <div><label className={label} htmlFor="b-new-req-priority">{tr("优先级")}</label><select id="b-new-req-priority" className={input} value={draft.priority} onChange={(e) => setDraft({ ...draft, priority: e.target.value as BPriority })}>{(["high", "medium", "low"] as const).map((v) => <option key={v} value={v}>{tr(priorityLabel[v])}</option>)}</select></div>
            </div>
            <div className="flex flex-wrap items-end gap-2.5">
              <div className="min-w-[220px] flex-1">
                <label className={label} htmlFor="b-new-req-desc">{tr("说明（可选）")}</label>
                <textarea id="b-new-req-desc" className={input} rows={1} maxLength={5000} placeholder={tr("补充场景、输入输出或边界约束")} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
              </div>
              <button type="submit" className={button} disabled={addRequirement.isPending || !draft.title.trim()}>{tr("添加需求")}</button>
            </div>
          </form>
        )}
      </div>
    )}
  </div>;
}

function ConflictCard({ projectId, conflict, editable, onSaved }: { projectId: string; conflict: BConflict; editable: boolean; onSaved: () => void }) {
  const tr = useUiText();
  const errorText = useBErrorMessage();
  const [decision, setDecision] = useState<"keep_left" | "keep_right" | "merge">("keep_left");
  const [reason, setReason] = useState("");
  const [mergedTitle, setMergedTitle] = useState(conflict.left.title);
  const [notice, setNotice] = useState<Notice>();
  const resolve = useMutation({
    mutationFn: () => bRequirementsApi.resolve(projectId, conflict.id, { decision, reason: reason.trim(), merged_title: decision === "merge" ? mergedTitle.trim() : undefined }),
    onSuccess: () => onSaved(),
    onError: (error) => setNotice({ tone: "error", text: errorText(error) }),
  });
  const side = (title: string, row: BRequirement) => (
    <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-3 text-xs">
      <p className="font-semibold text-slate-500">{title}</p>
      <p className="mt-1 text-sm font-medium text-slate-900">{row.title}</p>
      {row.description && <p className="mt-1 text-slate-600">{row.description}</p>}
    </div>
  );
  return <section className={`${cardClass} p-4`}>
    <div className="mb-2.5 flex items-center justify-between gap-2">
      <h3 className="text-sm font-semibold text-slate-900">{conflict.status === "open" ? tr("待处理的冲突") : tr("已处理的冲突")}</h3>
      <StatusBadge tone={conflict.status === "open" ? "amber" : "green"} label={conflict.status === "open" ? tr("待处理") : tr("已处理")} />
    </div>
    {conflict.description && <p className="mb-2.5 text-xs text-slate-600">{conflict.description}</p>}
    <div className="grid gap-2.5 md:grid-cols-2">{side(tr("需求 A"), conflict.left)}{side(tr("需求 B"), conflict.right)}</div>
    {conflict.resolution ? (
      <p className="mt-3 text-xs text-slate-600">
        <CheckCircle2 size={13} className="mr-1 inline text-emerald-600" />
        {tr("{0} · 理由：{1}（{2}）", { 0: ({ keep_left: tr("保留 A"), keep_right: tr("保留 B"), merge: tr("合并为一条") } as const)[conflict.resolution.decision], 1: conflict.resolution.reason, 2: conflict.resolution.resolved_by?.name ?? tr("组员") })}
      </p>
    ) : editable && (
      <form className="mt-3 space-y-2.5 border-t border-slate-100 pt-3" onSubmit={(e) => { e.preventDefault(); resolve.mutate(); }}>
        {notice && <Feedback tone={notice.tone}>{notice.text}</Feedback>}
        <fieldset className="flex flex-wrap items-center gap-3 text-xs">
          <legend className={label}>{tr("怎么处理")}</legend>
          {([["keep_left", tr("保留 A")], ["keep_right", tr("保留 B")], ["merge", tr("合并为一条")]] as const).map(([value, text]) => (
            <label key={value} className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 transition ${decision === value ? "border-sky-400 bg-sky-50/70 font-medium text-sky-800" : "border-slate-200 text-slate-700 hover:bg-slate-50"}`}>
              <input type="radio" name={`decision-${conflict.id}`} value={value} checked={decision === value} onChange={() => setDecision(value)} />
              {text}
            </label>
          ))}
        </fieldset>
        {decision === "merge" && <div><label className={label} htmlFor={`merged-${conflict.id}`}>{tr("合并后的需求标题")}</label><input id={`merged-${conflict.id}`} className={input} maxLength={240} value={mergedTitle} onChange={(e) => setMergedTitle(e.target.value)} /></div>}
        <div className="flex flex-wrap items-end gap-2.5">
          <div className="min-w-[240px] flex-1">
            <label className={label} htmlFor={`reason-${conflict.id}`}>{tr("理由（必填）")}</label>
            <textarea id={`reason-${conflict.id}`} className={input} rows={2} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <button type="submit" className={button} disabled={resolve.isPending || !reason.trim() || (decision === "merge" && !mergedTitle.trim())}>{tr("确认处理")}</button>
        </div>
      </form>
    )}
  </section>;
}

/** Conflict workspace: rendered only when the requirements workspace has open conflicts. */
export function ConflictsStep({ projectId }: { projectId: string }) {
  const tr = useUiText();
  const errorText = useBErrorMessage();
  const { query, refresh } = useBoard(projectId);
  if (query.isPending) return <div role="status" className="gp-empty">{tr("正在加载冲突…")}</div>;
  if (query.isError) return <div role="alert"><Feedback tone="error">{errorText(query.error)}</Feedback></div>;
  const board = query.data;
  return <div className="space-y-3">
    {board.conflicts.length === 0 ? <div className={`${cardClass} p-4`}><EmptyState title={tr("没有发现冲突")} description={tr("可以直接进入基线确认。")} /></div>
      : board.conflicts.map((conflict) => <ConflictCard key={conflict.id} projectId={projectId} conflict={conflict} editable={board.editable} onSaved={refresh} />)}
    {board.open_conflicts > 0 && <p className="text-right text-xs text-amber-700">{tr("还有 {0} 个冲突没有处理，处理完才能继续。", { 0: board.open_conflicts })}</p>}
  </div>;
}

/** Unified single confirmation (baseline + task plan) without tedious manual checkboxes. */
export function BaselineStep({ projectId }: { projectId: string }) {
  return <UnifiedPlanningConfirmPanel projectId={projectId} variant="full" showScopeEditor />;
}
