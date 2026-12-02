"use client";

import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useLocale } from "next-intl";
import { CheckCircle2, FileSpreadsheet, Upload, AlertTriangle } from "lucide-react";
import { Button } from "@/shared/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/shared/components/ui/sheet";
import { tr } from "@/shared/i18n/tr";
import { errorText } from "@/shared/lib/b-ui";
import { teacherClassesApi, type ImportGroupsResult } from "@/teacher/api/teacher-client";
import { TeacherFeedbackPill } from "@/teacher/components/TeacherFeedbackPill";

const SAMPLE_TABLE_ZH = [
  "group_name,student_identifier,role",
  "第一组,20240001,leader",
  "第一组,20240002,member",
  "第二组,张三,leader",
  "第二组,李四,member",
].join("\n");

const SAMPLE_TABLE_EN = [
  "group_name,student_identifier,role",
  "Team Alpha,20240001,leader",
  "Team Alpha,20240002,member",
  "Team Beta,Alice Chen,leader",
  "Team Beta,Bob Li,member",
].join("\n");

const SKIP_REASON_LABELS: Record<string, string> = {
  already_in_group: "已在该队伍中",
  already_in_other_group: "已在其他队伍中",
  duplicate_in_input: "导入名单中重复出现",
};

export function ImportGroupsSheet({
  courseId,
  open,
  onOpenChange,
  onImported,
}: {
  courseId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported: (result: ImportGroupsResult) => Promise<void> | void;
}) {
  const locale = useLocale();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [tableText, setTableText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [result, setResult] = useState<ImportGroupsResult | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const nonEmptyLines = tableText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean).length;

  const importMutation = useMutation({
    mutationFn: () =>
      teacherClassesApi.importGroups(courseId, {
        raw_text: tableText,
        locale,
      }),
    onSuccess: async (res) => {
      setSubmitError(null);
      setResult(res);
      await onImported(res);
    },
    onError: (err) => {
      setSubmitError(errorText(err));
    },
  });

  function handleFileChange(file: File | null) {
    if (!file) return;
    setFileName(file.name);
    setSubmitError(null);
    setResult(null);
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === "string" ? reader.result : "";
      setTableText(content);
    };
    reader.readAsText(file, "utf-8");
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(nextOpen) => {
        if (importMutation.isPending) return;
        onOpenChange(nextOpen);
        if (!nextOpen) {
          setSubmitError(null);
        }
      }}
    >
      <SheetContent
        side="right"
        className="flex flex-col justify-between overflow-y-auto sm:max-w-[540px]"
        onEscapeKeyDown={(event) => {
          if (importMutation.isPending) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (importMutation.isPending) event.preventDefault();
        }}
      >
        <div className="space-y-4">
          <SheetHeader className="pr-8">
            <SheetTitle className="flex items-center gap-2 text-base font-semibold text-[var(--gp-ink,#1f2329)]">
              <FileSpreadsheet size={17} className="text-[var(--gp-action,#3370ff)]" />
              {tr("导入分组表格")}
            </SheetTitle>
            <SheetDescription className="text-xs text-[var(--gp-muted,#646a73)]">
              {tr("上传 CSV / TSV / TXT 文件或直接粘贴分组名单，系统将自动创建缺失队伍并匹配分配已入班学生。")}
            </SheetDescription>
          </SheetHeader>

          <div className="rounded-[10px] border border-[var(--gp-border-subtle,#ebedf0)] bg-[var(--gp-surface-subtle,#f8f9fa)] p-3 text-xs text-[var(--gp-ink-soft,#4e5969)] space-y-1.5">
            <p className="font-semibold text-[var(--gp-ink,#1f2329)]">{tr("支持以下两种表格格式：")}</p>
            <p className="font-mono text-[11px] text-[var(--gp-muted,#646a73)]">
              1) group_name, student_identifier, role (leader/member)
            </p>
            <p className="font-mono text-[11px] text-[var(--gp-muted,#646a73)]">
              2) group_name, member1, member2, member3...
            </p>
            <p className="text-[11px] text-[var(--gp-muted,#646a73)]">
              {tr("支持按学号、邮箱或姓名匹配课程学生；未指定队长时默认首位成员为队长。")}
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.tsv,.txt,text/csv,text/plain"
                className="hidden"
                onChange={(event) => handleFileChange(event.target.files?.[0] ?? null)}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                pill
                disabled={importMutation.isPending}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={14} />
                {tr("选择表格文件")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={importMutation.isPending}
                onClick={() => {
                  setTableText(locale === "en" ? SAMPLE_TABLE_EN : SAMPLE_TABLE_ZH);
                  setFileName(null);
                  setResult(null);
                  setSubmitError(null);
                }}
              >
                {tr("填入示例格式")}
              </Button>
            </div>
            <span className="gp-tabular text-xs text-[var(--gp-muted,#646a73)]">
              {fileName
                ? tr("{0} · {1} 行", { 0: fileName, 1: nonEmptyLines })
                : tr("当前 {0} 行", { 0: nonEmptyLines })}
            </span>
          </div>

          <div>
            <label
              htmlFor="import-groups-textarea"
              className="mb-1.5 block text-xs font-semibold text-[var(--gp-ink-soft,#4e5969)]"
            >
              {tr("粘贴分组名单（支持逗号、Tab 或分号分隔）")}
            </label>
            <textarea
              id="import-groups-textarea"
              rows={8}
              className="w-full rounded-[8px] border border-[var(--gp-border,#dee0e3)] bg-white px-3 py-2 font-mono text-xs text-[var(--gp-ink,#1f2329)] outline-none transition-colors focus:border-[var(--gp-action,#3370ff)] focus:ring-2 focus:ring-[#3370ff]/15"
              placeholder={tr("例如：\n第一组, 1240012345, leader\n第一组, 1240012346, member")}
              value={tableText}
              disabled={importMutation.isPending}
              onChange={(event) => {
                setTableText(event.target.value);
                setResult(null);
              }}
            />
          </div>

          {submitError && (
            <TeacherFeedbackPill
              tone="error"
              message={submitError}
              onDismiss={() => setSubmitError(null)}
            />
          )}

          {result && (
            <div
              data-testid="import-groups-result"
              className="space-y-2.5 rounded-[10px] border border-[#bbf7d0] bg-[#f0fdf4] p-3.5 text-xs"
            >
              <div className="flex items-center gap-1.5 font-semibold text-[#008a5c]">
                <CheckCircle2 size={15} />
                <span>
                  {tr("导入完成：新建 {0} 支队伍，成功分配 {1} 名学生。", {
                    0: result.summary?.created_groups_count ?? result.created_groups.length,
                    1: result.summary?.assigned_students_count ?? result.assigned_students.length,
                  })}
                </span>
              </div>
              {result.skipped.length > 0 && (
                <div className="rounded-[8px] bg-white/90 p-2.5 text-[11px] text-amber-800">
                  <p className="font-semibold">
                    {tr("已跳过 {0} 条记录：", { 0: result.skipped.length })}
                  </p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">
                    {result.skipped.slice(0, 8).map((item, idx) => (
                      <li key={idx}>
                        {`L${item.line} ${item.group_name ? `${item.group_name} · ` : ""}${item.identifier}: ${
                          SKIP_REASON_LABELS[item.reason] ? tr(SKIP_REASON_LABELS[item.reason]) : item.reason
                        }`}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {result.errors.length > 0 && (
                <div className="rounded-[8px] bg-rose-50 p-2.5 text-[11px] text-rose-700">
                  <p className="flex items-center gap-1 font-semibold">
                    <AlertTriangle size={12} />
                    {tr("{0} 条记录未能导入：", { 0: result.errors.length })}
                  </p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">
                    {result.errors.slice(0, 8).map((item, idx) => (
                      <li key={idx}>
                        {`L${item.line} ${item.group_name ? `${item.group_name} · ` : ""}${item.identifier}: ${item.message}`}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>

        <SheetFooter className="mt-4 border-t border-[var(--gp-border-subtle,#ebedf0)] pt-4">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={importMutation.isPending}
            onClick={() => onOpenChange(false)}
          >
            {tr("关闭")}
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            pill
            loading={importMutation.isPending}
            preserveWidth
            disabled={!tableText.trim() || importMutation.isPending}
            onClick={() => importMutation.mutate()}
          >
            {importMutation.isPending ? tr("正在导入分组…") : tr("开始自动分组导入")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
