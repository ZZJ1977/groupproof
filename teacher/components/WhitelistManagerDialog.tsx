"use client";

import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Plus, Search, ShieldCheck, Trash2, Upload, UserPlus } from "lucide-react";
import { Button } from "@/shared/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/components/ui/dialog";
import { tr } from "@/shared/i18n/tr";
import { errorText } from "@/shared/lib/b-ui";
import { cn } from "@/shared/lib/utils";
import { useWorkspace } from "@/shared/lib/workspace";
import {
  type WhitelistEntryInput,
  newIdempotencyKey,
  teacherClassesApi,
  teacherKeys,
} from "@/teacher/api/teacher-client";
import { TeacherFeedbackPill } from "@/teacher/components/TeacherFeedbackPill";

const HEADER_TOKENS = new Set([
  "name",
  "studentname",
  "姓名",
  "名字",
  "学生姓名",
  "學生姓名",
  "studentnumber",
  "studentid",
  "studentno",
  "学号",
  "學號",
  "email",
  "mail",
  "邮箱",
  "郵箱",
  "电子邮箱",
  "電子郵箱",
  "学生邮箱",
  "學生郵箱",
  "学校邮箱",
  "學校郵箱",
]);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STUDENT_NUMBER_RE = /^[A-Za-z0-9_.-]{3,64}$/;

function splitDelimitedLine(line: string): string[] {
  if (line.includes("\t")) {
    return line.split("\t").map((cell) => cell.trim());
  }
  if (line.includes(";")) {
    return line.split(";").map((cell) => cell.trim());
  }
  const normalized = line.replaceAll("，", ",");
  const out: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === '"') {
      if (inQuotes && normalized[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  out.push(current.trim());
  return out;
}

function isHeaderRow(tokens: string[]): boolean {
  const nonEmpty = tokens.filter((token) => token.length > 0);
  if (nonEmpty.length === 0) return false;
  return nonEmpty.every((token) => {
    const normalized = token.toLowerCase().replace(/[\s_-]/g, "");
    return HEADER_TOKENS.has(normalized);
  });
}

function normalizeEntry(entry: WhitelistEntryInput): WhitelistEntryInput | null {
  const name = entry.name?.trim() ? entry.name.trim().slice(0, 120) : null;
  const studentNumber = entry.student_number?.trim()
    ? entry.student_number.trim().slice(0, 64)
    : null;
  const email = entry.email?.trim() ? entry.email.trim().toLowerCase().slice(0, 255) : null;
  if (!studentNumber && !email) return null;
  return { name, student_number: studentNumber, email };
}

export function mergeWhitelistEntries(
  existing: WhitelistEntryInput[],
  incoming: WhitelistEntryInput[],
): {
  merged: WhitelistEntryInput[];
  addedCount: number;
  duplicateCount: number;
} {
  const seenNumbers = new Set<string>();
  const seenEmails = new Set<string>();
  const merged: WhitelistEntryInput[] = [];

  for (const raw of existing) {
    const item = normalizeEntry(raw);
    if (!item) continue;
    if (item.student_number) seenNumbers.add(item.student_number.toLowerCase());
    if (item.email) seenEmails.add(item.email.toLowerCase());
    merged.push(item);
  }

  let addedCount = 0;
  let duplicateCount = 0;
  for (const raw of incoming) {
    const item = normalizeEntry(raw);
    if (!item) continue;
    const numKey = item.student_number?.toLowerCase();
    const emailKey = item.email?.toLowerCase();
    if ((numKey && seenNumbers.has(numKey)) || (emailKey && seenEmails.has(emailKey))) {
      duplicateCount += 1;
      continue;
    }
    if (numKey) seenNumbers.add(numKey);
    if (emailKey) seenEmails.add(emailKey);
    merged.push(item);
    addedCount += 1;
  }

  return { merged, addedCount, duplicateCount };
}

export function parseWhitelistText(rawText: string): {
  entries: WhitelistEntryInput[];
  skippedLines: number;
  duplicateCount: number;
} {
  const cleaned = rawText.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const lines = cleaned
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    return { entries: [], skippedLines: 0, duplicateCount: 0 };
  }

  let startIndex = 0;
  const firstTokens = splitDelimitedLine(lines[0]);
  if (isHeaderRow(firstTokens)) {
    startIndex = 1;
  }

  const rawEntries: WhitelistEntryInput[] = [];
  let skippedLines = 0;

  for (let i = startIndex; i < lines.length; i += 1) {
    const tokens = splitDelimitedLine(lines[i]).filter((token) => token.length > 0);
    if (tokens.length === 0) continue;

    let name: string | null = null;
    let studentNumber: string | null = null;
    let email: string | null = null;

    for (const token of tokens) {
      if (!email && EMAIL_RE.test(token)) {
        email = token.toLowerCase();
      } else if (!studentNumber && STUDENT_NUMBER_RE.test(token) && /\d/.test(token)) {
        studentNumber = token;
      } else if (!name) {
        name = token;
      }
    }

    const normalized = normalizeEntry({
      name,
      student_number: studentNumber,
      email,
    });
    if (!normalized) {
      skippedLines += 1;
      continue;
    }
    rawEntries.push(normalized);
  }

  const { merged, duplicateCount } = mergeWhitelistEntries([], rawEntries);
  return { entries: merged, skippedLines, duplicateCount };
}

export function downloadWhitelistTemplate(): void {
  const csvContent = "\uFEFF姓名,学号,邮箱\n张三,1240010001,zhangsan@student.must.edu.mo\n";
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "class-roster-whitelist-template.csv";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

const inputCls =
  "w-full rounded-[8px] border border-[var(--gp-border,#dee0e3)] bg-white px-3 py-1.5 text-xs text-[var(--gp-ink,#1f2329)] outline-none transition-colors focus:border-[var(--gp-action,#3370ff)] focus:ring-2 focus:ring-[#3370ff]/15 disabled:bg-[var(--gp-surface-subtle,#f8f9fa)] disabled:text-[var(--gp-muted,#646a73)]";

export interface WhitelistManagerDialogProps {
  courseId: string;
  courseName?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canManage: boolean;
  onChanged?: () => void;
}

export function WhitelistManagerDialog({
  courseId,
  courseName,
  open,
  onOpenChange,
  canManage,
  onChanged,
}: WhitelistManagerDialogProps) {
  const qc = useQueryClient();
  const { userId } = useWorkspace();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [singleName, setSingleName] = useState("");
  const [singleStudentNumber, setSingleStudentNumber] = useState("");
  const [singleEmail, setSingleEmail] = useState("");
  const [batchText, setBatchText] = useState("");
  const [search, setSearch] = useState("");
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "success" | "error" | "info"; text: string } | null>(null);

  const whitelistQuery = useQuery({
    queryKey: teacherKeys.whitelist(userId, courseId),
    queryFn: () => teacherClassesApi.whitelist(courseId),
    enabled: open && Boolean(courseId),
    retry: false,
  });

  const invalidateRelated = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: teacherKeys.whitelist(userId, courseId) }),
      qc.invalidateQueries({ queryKey: ["b-teacher-roster", userId, courseId] }),
      qc.invalidateQueries({ queryKey: teacherKeys.classDetail(userId, courseId) }),
      qc.invalidateQueries({ queryKey: teacherKeys.settings(userId, courseId) }),
      qc.invalidateQueries({ queryKey: ["b-teacher-classes", userId] }),
    ]);
    onChanged?.();
  };

  const toggleMutation = useMutation({
    mutationFn: (nextEnabled: boolean) =>
      teacherClassesApi.updateWhitelistSettings(
        courseId,
        { whitelist_enabled: nextEnabled },
        newIdempotencyKey(),
      ),
    onSuccess: async (data) => {
      setFeedback({
        tone: "success",
        text: data.whitelist_enabled ? tr("已启用班级白名单限制") : tr("已关闭班级白名单限制"),
      });
      await invalidateRelated();
    },
    onError: (err) => setFeedback({ tone: "error", text: errorText(err) }),
  });

  const importMutation = useMutation({
    mutationFn: (payload: { entries: WhitelistEntryInput[]; clearBatch?: boolean; clearSingle?: boolean }) =>
      teacherClassesApi.importWhitelist(
        courseId,
        { entries: payload.entries },
        newIdempotencyKey(),
      ),
    onSuccess: async (res, variables) => {
      if (variables.clearSingle) {
        setSingleName("");
        setSingleStudentNumber("");
        setSingleEmail("");
      }
      if (variables.clearBatch) {
        setBatchText("");
      }
      setFeedback({
        tone: "success",
        text: tr("已导入 {0} 人，跳过 {1} 条重复记录", {
          0: res.added,
          1: res.skipped,
        }),
      });
      await invalidateRelated();
    },
    onError: (err) => setFeedback({ tone: "error", text: errorText(err) }),
  });

  const removeMutation = useMutation({
    mutationFn: (entryId: string) => {
      setRemovingId(entryId);
      return teacherClassesApi.removeWhitelistEntry(courseId, entryId, newIdempotencyKey());
    },
    onSuccess: async () => {
      setRemovingId(null);
      setFeedback({ tone: "success", text: tr("已从白名单移除") });
      await invalidateRelated();
    },
    onError: (err) => {
      setRemovingId(null);
      setFeedback({ tone: "error", text: errorText(err) });
    },
  });

  const items = useMemo(() => whitelistQuery.data?.items ?? [], [whitelistQuery.data?.items]);
  const whitelistEnabled = whitelistQuery.data?.whitelist_enabled ?? false;

  const filteredItems = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) return items;
    return items.filter((item) => {
      const nameHit = (item.name ?? "").toLowerCase().includes(keyword);
      const numberHit = (item.student_number ?? "").toLowerCase().includes(keyword);
      const emailHit = (item.email ?? "").toLowerCase().includes(keyword);
      return nameHit || numberHit || emailHit;
    });
  }, [items, search]);

  const joinedCount = useMemo(() => items.filter((item) => item.joined).length, [items]);
  const pendingCount = items.length - joinedCount;

  const handleAddSingle = (event: React.FormEvent) => {
    event.preventDefault();
    const num = singleStudentNumber.trim();
    const mail = singleEmail.trim().toLowerCase();
    if (!num && !mail) {
      setFeedback({ tone: "error", text: tr("请至少填写学号或邮箱") });
      return;
    }
    importMutation.mutate({
      entries: [
        {
          name: singleName.trim() || null,
          student_number: num || null,
          email: mail || null,
        },
      ],
      clearSingle: true,
    });
  };

  const handleBatchImport = () => {
    const parsed = parseWhitelistText(batchText);
    if (parsed.entries.length === 0) {
      setFeedback({
        tone: "error",
        text: tr("未识别到有效的学生记录，请检查格式（至少包含学号或邮箱）"),
      });
      return;
    }
    importMutation.mutate({ entries: parsed.entries, clearBatch: true });
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const content = await file.text();
      const parsed = parseWhitelistText(content);
      if (parsed.entries.length === 0) {
        setFeedback({
          tone: "error",
          text: tr("文件中未识别到有效的学生记录，请检查格式（至少包含学号或邮箱）"),
        });
        return;
      }
      importMutation.mutate({ entries: parsed.entries });
    } catch {
      setFeedback({ tone: "error", text: tr("读取文件失败，请重试") });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[680px]">
        <DialogHeader className="mb-0 shrink-0 border-b border-[var(--gp-border-subtle,#ebedf0)] px-6 py-4 pr-12">
          <DialogTitle className="flex items-center gap-2 text-base font-semibold text-[var(--gp-ink,#1f2329)]">
            <ShieldCheck size={18} className="shrink-0 text-[var(--gp-action,#3370ff)]" />
            <span>{tr("班级白名单管理")}</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-[var(--gp-muted,#646a73)]">
            {courseName
              ? tr("管理「{0}」的学生白名单。白名单内学生凭邀请码可直接入班，未入班成员将在花名册展示。", {
                  0: courseName,
                })
              : tr("管理当前班级的学生白名单。白名单内学生凭邀请码可直接入班，未入班成员将在花名册展示。")}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
          {feedback && (
            <TeacherFeedbackPill
              tone={feedback.tone}
              message={feedback.text}
              autoHideMs={3500}
              onDismiss={() => setFeedback(null)}
            />
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-[var(--gp-border,#dee0e3)] bg-[var(--gp-surface-subtle,#f8f9fa)] px-4 py-3">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-[var(--gp-ink,#1f2329)]">
                  {whitelistEnabled ? tr("白名单已启用") : tr("白名单未启用")}
                </span>
                <span
                  className={cn(
                    "rounded-full px-2 py-0.5 text-[11px] font-medium",
                    whitelistEnabled
                      ? "bg-[#ecfdf5] text-[#008a5c]"
                      : "bg-[var(--gp-surface-hover,#eff0f1)] text-[var(--gp-ink-soft,#4e5969)]",
                  )}
                >
                  {whitelistEnabled ? tr("限制中") : tr("未限制")}
                </span>
              </div>
              <p className="text-[11px] text-[var(--gp-muted,#646a73)]">
                {tr("启用后，仅白名单内的学生可通过邀请码直接入班；不在白名单内的学生将被限制入班。")}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={whitelistEnabled}
              aria-label={tr("启用班级白名单")}
              disabled={!canManage || toggleMutation.isPending || whitelistQuery.isLoading}
              onClick={() => toggleMutation.mutate(!whitelistEnabled)}
              className={cn(
                "relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--gp-action,#3370ff)]/40 disabled:cursor-not-allowed disabled:opacity-50",
                whitelistEnabled ? "bg-[var(--gp-action,#3370ff)]" : "bg-slate-300",
              )}
            >
              <span
                className={cn(
                  "pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow-xs transition-transform",
                  whitelistEnabled ? "translate-x-5" : "translate-x-0",
                )}
              />
            </button>
          </div>

          {canManage && (
            <div className="space-y-3 rounded-[10px] border border-[var(--gp-border,#dee0e3)] bg-white p-3.5">
              <form onSubmit={handleAddSingle} className="space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--gp-ink-soft,#4e5969)]">
                  <UserPlus size={14} className="text-[var(--gp-action,#3370ff)]" />
                  <span>{tr("快速添加单个学生")}</span>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                  <input
                    className={inputCls}
                    placeholder={tr("姓名（选填）")}
                    value={singleName}
                    onChange={(e) => setSingleName(e.target.value)}
                    disabled={importMutation.isPending}
                  />
                  <input
                    className={cn(inputCls, "gp-tabular")}
                    placeholder={tr("学号（如 1240010001）")}
                    value={singleStudentNumber}
                    onChange={(e) => setSingleStudentNumber(e.target.value)}
                    disabled={importMutation.isPending}
                  />
                  <input
                    type="email"
                    className={inputCls}
                    placeholder={tr("邮箱（选填）")}
                    value={singleEmail}
                    onChange={(e) => setSingleEmail(e.target.value)}
                    disabled={importMutation.isPending}
                  />
                  <Button
                    type="submit"
                    variant="default"
                    size="sm"
                    loading={importMutation.isPending}
                    preserveWidth
                  >
                    <Plus size={13} />
                    {tr("添加")}
                  </Button>
                </div>
              </form>

              <div className="border-t border-[var(--gp-border-subtle,#ebedf0)] pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--gp-ink-soft,#4e5969)]">
                    {tr("批量导入花名册")}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".csv,.txt,text/csv,text/plain"
                      className="hidden"
                      onChange={handleFileChange}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={importMutation.isPending}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Upload size={13} />
                      {tr("上传 CSV / TXT")}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={downloadWhitelistTemplate}
                    >
                      <Download size={13} />
                      {tr("下载花名册模板")}
                    </Button>
                  </div>
                </div>
                <textarea
                  rows={3}
                  className={cn(inputCls, "mt-2 font-mono")}
                  placeholder={tr("每行一位学生，支持：姓名,学号,邮箱 或 学号,姓名")}
                  value={batchText}
                  onChange={(e) => setBatchText(e.target.value)}
                  disabled={importMutation.isPending}
                />
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[var(--gp-muted,#646a73)]">
                    {tr("自动去重并跳过表头，支持逗号、制表符或分号分隔")}
                  </span>
                  <Button
                    type="button"
                    variant="tonal"
                    size="sm"
                    disabled={!batchText.trim() || importMutation.isPending}
                    loading={importMutation.isPending}
                    onClick={handleBatchImport}
                  >
                    {tr("批量导入")}
                  </Button>
                </div>
              </div>
            </div>
          )}

          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="gp-tabular flex flex-wrap items-center gap-2 text-xs text-[var(--gp-ink-soft,#4e5969)]">
                <span className="font-semibold">{tr("白名单列表 ({0})", { 0: items.length })}</span>
                <span className="rounded-full bg-[#ecfdf5] px-2 py-0.5 text-[11px] font-medium text-[#008a5c]">
                  {tr("已入班 {0}", { 0: joinedCount })}
                </span>
                <span className="rounded-full bg-[var(--gp-surface-hover,#eff0f1)] px-2 py-0.5 text-[11px] font-medium text-[var(--gp-ink-soft,#4e5969)]">
                  {tr("待入班 {0}", { 0: pendingCount })}
                </span>
              </div>
              <div className="relative w-full sm:w-56">
                <Search
                  size={13}
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--gp-subtle,#8f959e)]"
                />
                <input
                  type="search"
                  aria-label={tr("搜索姓名、学号或邮箱")}
                  className={cn(inputCls, "pl-8")}
                  placeholder={tr("搜索姓名、学号或邮箱")}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            </div>

            {whitelistQuery.isLoading ? (
              <p className="py-8 text-center text-xs text-[var(--gp-muted,#646a73)]">
                {tr("正在加载…")}
              </p>
            ) : whitelistQuery.error ? (
              <div role="alert" className="rounded-[8px] border border-red-200 bg-red-50 p-3 text-xs text-[#d93025]">
                {errorText(whitelistQuery.error)}
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="rounded-[8px] border border-dashed border-[var(--gp-border,#dee0e3)] py-8 text-center text-xs text-[var(--gp-muted,#646a73)]">
                {items.length === 0 ? tr("暂未添加白名单学生") : tr("没有匹配的白名单记录")}
              </div>
            ) : (
              <div className="divide-y divide-[var(--gp-border-subtle,#ebedf0)] rounded-[10px] border border-[var(--gp-border,#dee0e3)] bg-white">
                {filteredItems.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate font-medium text-[var(--gp-ink,#1f2329)]">
                          {entry.name || tr("未填写姓名")}
                        </span>
                        {entry.student_number && (
                          <span className="gp-tabular rounded bg-[var(--gp-canvas,#f5f6f7)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--gp-ink-soft,#4e5969)]">
                            {entry.student_number}
                          </span>
                        )}
                      </div>
                      {entry.email && (
                        <p className="mt-0.5 truncate text-[11px] text-[var(--gp-muted,#646a73)]">
                          {entry.email}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-[11px] font-medium",
                          entry.joined
                            ? "bg-[#ecfdf5] text-[#008a5c]"
                            : "bg-amber-50 text-amber-800",
                        )}
                      >
                        {entry.joined ? tr("已入班") : tr("待入班")}
                      </span>
                      {canManage && (
                        <button
                          type="button"
                          aria-label={tr("从白名单移除")}
                          title={tr("从白名单移除")}
                          disabled={removeMutation.isPending && removingId === entry.id}
                          onClick={() => removeMutation.mutate(entry.id)}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--gp-muted,#646a73)] transition-colors hover:bg-red-50 hover:text-[#d93025] disabled:opacity-50"
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="mt-0 shrink-0 border-t border-[var(--gp-border-subtle,#ebedf0)] px-6 py-3">
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {tr("完成")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
