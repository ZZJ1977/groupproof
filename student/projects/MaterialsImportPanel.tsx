"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckSquare, FileText, FolderInput, Upload } from "lucide-react";
import { Feedback, Panel, StatusBadge } from "@/shared/components/common";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/shared/components/ui/sheet";
import { courseFilesApi } from "@/shared/daily-inbox/c-course-files-client";
import { isUuid, projectApi } from "@/shared/lib/c-project-api";
import { bProjectsApi, type BMaterial } from "@/student/api/b-projects";
import { useBErrorMessage } from "@/student/projects/use-b-error";
import { formatBytes } from "@/student/execution/file-preview";
import { button, dateOnly, input, label, queryPolicy, secondary } from "@/shared/lib/b-ui";
import { useWorkspace } from "@/shared/lib/workspace";
import { useUiText } from "@/shared/i18n/use-ui-text";

type Notice = { tone: "success" | "error" | "warning" | "info"; text: string; items?: string[] } | undefined;

type PickableFile = {
  fileId: string;
  name: string;
  originalName: string;
  versionNo: number;
  sizeBytes: number;
  source: "project" | "course";
};

const extractLabel: Record<BMaterial["extract_status"], { tone: "green" | "amber" | "red" | "gray"; text: string }> = {
  ready: { tone: "green", text: "正文已就绪" },
  pending: { tone: "amber", text: "正文提取中" },
  failed: { tone: "red", text: "正文提取失败" },
  unavailable: { tone: "gray", text: "正文暂不可用" },
};

const skipReasonLabel: Record<string, string> = {
  already_imported: "该文件已导入过，已跳过重复导入",
  not_found: "未找到该文件或暂无访问权限",
};

function dedupeFiles(
  items: { file_id: string; name: string; original_name: string; version_no: number; size_bytes: number }[],
  source: "project" | "course",
): PickableFile[] {
  const byFileId = new Map<string, PickableFile>();
  for (const item of items) {
    const existing = byFileId.get(item.file_id);
    if (!existing || item.version_no > existing.versionNo) {
      byFileId.set(item.file_id, {
        fileId: item.file_id,
        name: item.name,
        originalName: item.original_name,
        versionNo: item.version_no,
        sizeBytes: item.size_bytes,
        source,
      });
    }
  }
  return Array.from(byFileId.values());
}

/** Multi-select picker for importing existing project files and course files into planning materials. */
export function ExistingFilesImportPicker({
  projectId,
  courseId,
  compact = false,
  onImported,
}: {
  projectId: string;
  courseId?: string | null;
  compact?: boolean;
  onImported?: () => void;
}) {
  const tr = useUiText();
  const errorText = useBErrorMessage();
  const { userId } = useWorkspace();
  const cache = useQueryClient();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [notice, setNotice] = useState<Notice>();

  const projectFiles = useQuery({
    queryKey: ["c-project-files-import-picker", userId, projectId],
    queryFn: () => projectApi.files(projectId, { category: "all", sort: "updated_desc", page: 1, page_size: 50 }),
    enabled: isUuid(projectId),
    ...queryPolicy,
  });

  const courseFiles = useQuery({
    queryKey: ["c-course-files-import-picker", userId, courseId],
    queryFn: () => courseFilesApi.files(courseId!, { category: "all", sort: "updated_desc", page: 1, page_size: 50 }),
    enabled: Boolean(courseId && isUuid(courseId)),
    ...queryPolicy,
  });

  const projectList = useMemo(
    () => dedupeFiles(projectFiles.data?.items ?? [], "project"),
    [projectFiles.data],
  );
  const courseList = useMemo(
    () => dedupeFiles(courseFiles.data?.items ?? [], "course"),
    [courseFiles.data],
  );

  const toggle = (fileId: string) => {
    setSelectedIds((prev) => (prev.includes(fileId) ? prev.filter((id) => id !== fileId) : [...prev, fileId]));
  };

  const importMutation = useMutation({
    mutationFn: () => bProjectsApi.importFiles(projectId, selectedIds),
    onSuccess: (res) => {
      setSelectedIds([]);
      const importedCount = res.imported.length;
      const skippedCount = res.skipped.length;
      const skippedReasons = res.skipped.map((s) =>
        skipReasonLabel[s.reason] ? tr(skipReasonLabel[s.reason]) : s.reason,
      );
      if (importedCount > 0 && skippedCount === 0) {
        setNotice({ tone: "success", text: tr("已导入 {0} 份资料，可供 AI 分析与需求提取使用。", { 0: importedCount }) });
      } else if (importedCount > 0 && skippedCount > 0) {
        setNotice({
          tone: "warning",
          text: tr("已导入 {0} 份资料，另有 {1} 份跳过。", { 0: importedCount, 1: skippedCount }),
          items: skippedReasons,
        });
      } else {
        setNotice({
          tone: "warning",
          text: tr("所选文件均未导入（跳过 {0} 份）。", { 0: skippedCount }),
          items: skippedReasons,
        });
      }
      for (const name of ["b-project-setup", "b-requirements", "b-project-overview"]) {
        void cache.invalidateQueries({ queryKey: [name, userId, projectId] });
      }
      onImported?.();
    },
    onError: (error) => setNotice({ tone: "error", text: errorText(error) }),
  });

  const loading = projectFiles.isPending || (Boolean(courseId) && courseFiles.isPending);
  const totalAvailable = projectList.length + courseList.length;

  const renderGroup = (title: string, items: PickableFile[]) => {
    if (items.length === 0) return null;
    return (
      <div className="space-y-1.5">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{title}</p>
        <ul className="max-h-48 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200/80 bg-white">
          {items.map((item) => {
            const checked = selectedIds.includes(item.fileId);
            return (
              <li key={`${item.source}:${item.fileId}`} className="px-3 py-2 text-xs transition hover:bg-slate-50/80">
                <label className="flex cursor-pointer items-center gap-2.5">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={importMutation.isPending}
                    onChange={() => toggle(item.fileId)}
                  />
                  <FileText size={13} className="shrink-0 text-slate-400" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-slate-800">{item.name}</span>
                    {item.originalName && item.originalName !== item.name && (
                      <span className="block truncate text-[11px] text-slate-400">{item.originalName}</span>
                    )}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-slate-400">v{item.versionNo}</span>
                  <span className="shrink-0 tabular-nums text-[11px] text-slate-400">{formatBytes(item.sizeBytes)}</span>
                </label>
              </li>
            );
          })}
        </ul>
      </div>
    );
  };

  const content = (
    <div className="space-y-3">
      {notice && (
        <Feedback tone={notice.tone}>
          {notice.text}
          {notice.items && notice.items.length > 0 && (
            <ul className="mt-1 list-disc pl-4 text-xs">
              {notice.items.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          )}
        </Feedback>
      )}
      {loading ? (
        <p role="status" className="text-xs text-slate-500">{tr("正在读取可导入文件…")}</p>
      ) : totalAvailable === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 px-3 py-4 text-center text-xs text-slate-500">
          {courseId
            ? tr("项目文件库与课程资料库中暂无可导入的文件。")
            : tr("项目文件库中暂无可导入的文件。")}
        </p>
      ) : (
        <div className="space-y-3">
          {renderGroup(tr("项目文件"), projectList)}
          {courseId && renderGroup(tr("课程文件"), courseList)}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-xs text-slate-500">
              {tr("已选择 {0} 份文件", { 0: selectedIds.length })}
            </span>
            <button
              type="button"
              className={button}
              disabled={selectedIds.length === 0 || importMutation.isPending}
              onClick={() => importMutation.mutate()}
            >
              <CheckSquare size={14} />
              {importMutation.isPending ? tr("正在导入…") : tr("导入选中文件")}
            </button>
          </div>
        </div>
      )}
    </div>
  );

  if (compact) return content;

  return (
    <Panel title={tr("从项目文件 / 课程文件导入")}>
      <p className="mb-3 text-xs text-slate-500">
        {tr("直接选择已有项目文件或课程资料导入为规划输入，无需重复上传。")}
      </p>
      {content}
    </Panel>
  );
}

/** Slide-over drawer accessible directly from /projects/:id/requirements for uploading, pasting, or importing files. */
export function MaterialsImportDrawer({
  open,
  onOpenChange,
  projectId,
  courseId,
  canEdit,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  courseId?: string | null;
  canEdit: boolean;
  onChanged?: () => void;
}) {
  const tr = useUiText();
  const errorText = useBErrorMessage();
  const { userId } = useWorkspace();
  const cache = useQueryClient();
  const [tab, setTab] = useState<"upload" | "import">("upload");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [notice, setNotice] = useState<Notice>();

  const setup = useQuery({
    queryKey: ["b-project-setup", userId, projectId],
    queryFn: () => bProjectsApi.setup(projectId),
    enabled: open,
    ...queryPolicy,
  });

  const invalidate = () => {
    for (const name of ["b-project-setup", "b-requirements", "b-project-overview"]) {
      void cache.invalidateQueries({ queryKey: [name, userId, projectId] });
    }
    onChanged?.();
  };

  const addFile = useMutation({
    mutationFn: (file: File) => bProjectsApi.addFile(projectId, file),
    onSuccess: (row) => {
      setNotice({
        tone: row.extract_status === "ready" ? "success" : "warning",
        text:
          row.extract_status === "ready"
            ? tr("已添加「{0}」", { 0: row.title })
            : row.extract_reason
              ? tr("已添加「{0}」，{1}：{2}", { 0: row.title, 1: tr(extractLabel[row.extract_status].text), 2: row.extract_reason })
              : tr("已添加「{0}」，{1}", { 0: row.title, 1: tr(extractLabel[row.extract_status].text) }),
      });
      invalidate();
    },
    onError: (error) => setNotice({ tone: "error", text: errorText(error) }),
  });

  const addText = useMutation({
    mutationFn: () => bProjectsApi.addText(projectId, { title: title.trim() || undefined, text }),
    onSuccess: () => {
      setTitle("");
      setText("");
      setNotice({ tone: "success", text: tr("已添加文本资料") });
      invalidate();
    },
    onError: (error) => setNotice({ tone: "error", text: errorText(error) }),
  });

  const materials = setup.data?.materials ?? [];

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-[min(100vw,560px)]">
        <SheetHeader>
          <SheetTitle>{tr("上传或导入项目资料")}</SheetTitle>
          <SheetDescription>
            {tr("上传本地文档、粘贴文本，或直接从项目文件/课程文件导入，完成后即可触发 AI 一键生成需求、任务与里程碑。")}
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-4">
          {notice && <Feedback tone={notice.tone}>{notice.text}</Feedback>}

          {canEdit && (
            <>
              <div className="gp-segmented w-full" role="tablist" aria-label={tr("资料添加方式")}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "upload"}
                  data-active={tab === "upload" ? "true" : undefined}
                  className="gp-segmented-item flex-1 justify-center"
                  onClick={() => setTab("upload")}
                >
                  <Upload size={13} />
                  {tr("本地上传 / 粘贴文本")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "import"}
                  data-active={tab === "import" ? "true" : undefined}
                  className="gp-segmented-item flex-1 justify-center"
                  onClick={() => setTab("import")}
                >
                  <FolderInput size={13} />
                  {tr("从项目文件 / 课程文件导入")}
                </button>
              </div>

              {tab === "upload" ? (
                <div className="space-y-4">
                  <div className="rounded-xl border border-slate-200/85 bg-slate-50/50 p-3.5">
                    <label className={label} htmlFor="drawer-material-file">
                      {tr("上传资料文件（PDF / DOCX / MD / TXT）")}
                    </label>
                    <input
                      id="drawer-material-file"
                      type="file"
                      accept=".pdf,.docx,.md,.txt"
                      disabled={addFile.isPending}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) addFile.mutate(file);
                        event.target.value = "";
                      }}
                      className="block w-full text-xs text-slate-600 file:mr-2.5 file:rounded-lg file:border file:border-slate-200 file:bg-white file:px-2.5 file:py-1.5 file:text-xs file:font-medium file:text-slate-700 hover:file:bg-slate-50 disabled:opacity-50"
                    />
                    <p className="mt-1.5 text-[11px] text-slate-500">
                      {addFile.isPending
                        ? tr("正在上传…")
                        : tr("支持 PDF、DOCX、MD、TXT 自动提取正文供需求分析使用；无法读取时会明确提示原因，不会用假正文代替。")}
                    </p>
                  </div>

                  <form
                    className="space-y-2.5 rounded-xl border border-slate-200/85 bg-white p-3.5"
                    onSubmit={(event) => {
                      event.preventDefault();
                      addText.mutate();
                    }}
                  >
                    <p className="text-xs font-semibold text-slate-800">{tr("添加文本资料")}</p>
                    <div>
                      <label className={label} htmlFor="drawer-material-title">{tr("标题（可选，默认取第一行）")}</label>
                      <input
                        id="drawer-material-title"
                        className={input}
                        maxLength={255}
                        value={title}
                        disabled={addText.isPending}
                        onChange={(event) => setTitle(event.target.value)}
                      />
                    </div>
                    <div>
                      <label className={label} htmlFor="drawer-material-text">{tr("正文")}</label>
                      <textarea
                        id="drawer-material-text"
                        className={input}
                        rows={5}
                        maxLength={200000}
                        value={text}
                        disabled={addText.isPending}
                        onChange={(event) => setText(event.target.value)}
                      />
                    </div>
                    <div className="flex justify-end">
                      <button type="submit" className={button} disabled={addText.isPending || !text.trim()}>
                        {addText.isPending ? tr("正在添加…") : tr("添加文本资料")}
                      </button>
                    </div>
                  </form>
                </div>
              ) : (
                <ExistingFilesImportPicker
                  projectId={projectId}
                  courseId={courseId}
                  compact
                  onImported={invalidate}
                />
              )}
            </>
          )}

          <div className="border-t border-slate-100 pt-3">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-800">
                {tr("已添加的资料（{0}）", { 0: materials.length })}
              </h3>
              <button type="button" className={`${secondary} !h-7 !px-2.5 !text-xs`} onClick={() => onOpenChange(false)}>
                {tr("完成")}
              </button>
            </div>
            {setup.isPending ? (
              <p className="text-xs text-slate-500">{tr("正在加载…")}</p>
            ) : materials.length === 0 ? (
              <p className="text-xs text-slate-400">{tr("还没有资料")}</p>
            ) : (
              <ul className="max-h-52 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200/80 bg-slate-50/40">
                {materials.map((row) => (
                  <li key={row.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                    <span className="flex min-w-0 items-center gap-2">
                      {row.kind === "file" ? <Upload size={12} className="shrink-0 text-slate-400" /> : <FileText size={12} className="shrink-0 text-slate-400" />}
                      <span className="truncate font-medium text-slate-800">{row.title}</span>
                      <span className="shrink-0 text-[11px] text-slate-400">{dateOnly(row.created_at, tr("未设置"))}</span>
                    </span>
                    <StatusBadge tone={extractLabel[row.extract_status].tone} label={tr(extractLabel[row.extract_status].text)} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
