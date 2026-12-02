"use client";

import { useState } from "react";
import { ChevronDown, ChevronRight, FileText, Sparkles, Upload, X } from "lucide-react";
import { BApiError } from "@/student/api/b-client";
import { bProjectsApi } from "@/student/api/b-projects";
import { bRequirementsApi } from "@/student/api/b-requirements";
import { input, label } from "@/shared/lib/b-ui";
import { getUiLocale } from "@/shared/i18n/tr";
import { useUiText } from "@/shared/i18n/use-ui-text";

export type InitialMaterialsValue = {
  files: File[];
  pastedText: string;
  autoGenerate: boolean;
  includeMilestones: boolean;
};

export type PostCreateFlowResult = {
  hadMaterials: boolean;
  initCode: "ai_done" | "ai_unavailable" | "ai_failed" | "materials_done" | "materials_partial" | null;
};

export const INITIAL_MATERIALS_EMPTY: InitialMaterialsValue = {
  files: [],
  pastedText: "",
  autoGenerate: true,
  includeMilestones: true,
};

export function hasInitialMaterials(value: InitialMaterialsValue): boolean {
  return value.files.length > 0 || value.pastedText.trim().length > 0;
}

/**
 * Upload optional initial materials and optionally invoke AI one-click blueprint.
 * Never throws: project creation has already succeeded, so failures degrade to a non-blocking notice code.
 */
export async function runPostCreateMaterialsFlow(
  projectId: string,
  value: InitialMaterialsValue,
  onStage?: (stage: "uploading" | "generating") => void,
): Promise<PostCreateFlowResult> {
  const hadMaterials = hasInitialMaterials(value);
  if (!hadMaterials) {
    return { hadMaterials: false, initCode: null };
  }

  onStage?.("uploading");
  let uploadedCount = 0;
  let failedCount = 0;

  for (const file of value.files) {
    try {
      await bProjectsApi.addFile(projectId, file);
      uploadedCount += 1;
    } catch {
      failedCount += 1;
    }
  }

  if (value.pastedText.trim()) {
    try {
      await bProjectsApi.addText(projectId, { text: value.pastedText.trim() });
      uploadedCount += 1;
    } catch {
      failedCount += 1;
    }
  }

  if (uploadedCount === 0) {
    return { hadMaterials: true, initCode: "materials_partial" };
  }

  if (!value.autoGenerate) {
    return { hadMaterials: true, initCode: failedCount > 0 ? "materials_partial" : "materials_done" };
  }

  onStage?.("generating");
  try {
    await bRequirementsApi.generateBlueprint(projectId, {
      include_milestones: value.includeMilestones,
      locale: getUiLocale(),
    });
    return { hadMaterials: true, initCode: "ai_done" };
  } catch (error) {
    if (error instanceof BApiError && (error.status === 503 || error.code === "AI_UNAVAILABLE")) {
      return { hadMaterials: true, initCode: "ai_unavailable" };
    }
    return { hadMaterials: true, initCode: "ai_failed" };
  }
}

export function InitialMaterialsSection({
  idPrefix,
  value,
  onChange,
  disabled = false,
  defaultOpen = false,
}: {
  idPrefix: string;
  value: InitialMaterialsValue;
  onChange: (next: InitialMaterialsValue) => void;
  disabled?: boolean;
  defaultOpen?: boolean;
}) {
  const tr = useUiText();
  const [open, setOpen] = useState(defaultOpen);
  const attachedCount = value.files.length + (value.pastedText.trim() ? 1 : 0);

  const handleFileSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? []);
    if (picked.length > 0) {
      onChange({
        ...value,
        files: [...value.files, ...picked],
      });
    }
    event.target.value = "";
  };

  const removeFile = (index: number) => {
    onChange({
      ...value,
      files: value.files.filter((_, i) => i !== index),
    });
  };

  return (
    <div className="rounded-xl border border-slate-200/85 bg-slate-50/55">
      <button
        type="button"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-xs font-medium text-slate-700 transition hover:bg-slate-100/70 disabled:opacity-60"
      >
        <span className="flex min-w-0 items-center gap-2">
          {open ? <ChevronDown size={14} className="shrink-0 text-slate-400" /> : <ChevronRight size={14} className="shrink-0 text-slate-400" />}
          <Upload size={13} className="shrink-0 text-sky-600" />
          <span className="truncate">{tr("上传初始资料（选填，PDF/DOCX/MD/TXT 或粘贴文本）")}</span>
        </span>
        {attachedCount > 0 && (
          <span className="shrink-0 rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-sky-700">
            {tr("已选 {0} 项", { 0: attachedCount })}
          </span>
        )}
      </button>

      {open && (
        <div className="space-y-3 border-t border-slate-200/75 px-3 py-3">
          <div>
            <label className={label} htmlFor={`${idPrefix}-files`}>
              {tr("上传资料文件（PDF / DOCX / MD / TXT）")}
            </label>
            <input
              id={`${idPrefix}-files`}
              type="file"
              accept=".pdf,.docx,.md,.txt"
              multiple
              disabled={disabled}
              onChange={handleFileSelect}
              className="block w-full text-xs text-slate-600 file:mr-2.5 file:rounded-lg file:border file:border-slate-200 file:bg-white file:px-2.5 file:py-1.5 file:text-xs file:font-medium file:text-slate-700 hover:file:bg-slate-50 disabled:opacity-50"
            />
            {value.files.length > 0 && (
              <ul className="mt-2 space-y-1">
                {value.files.map((file, index) => (
                  <li
                    key={`${file.name}-${file.size}-${index}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 text-xs text-slate-700"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <FileText size={12} className="shrink-0 text-slate-400" />
                      <span className="truncate">{file.name}</span>
                    </span>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={tr("移除文件 {0}", { 0: file.name })}
                      onClick={() => removeFile(index)}
                      className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <X size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <label className={label} htmlFor={`${idPrefix}-text`}>
              {tr("或粘贴任务书 / 需求说明文本")}
            </label>
            <textarea
              id={`${idPrefix}-text`}
              className={input}
              rows={3}
              maxLength={200000}
              disabled={disabled}
              placeholder={tr("例如：课程作业要求、功能清单、预期交付里程碑…")}
              value={value.pastedText}
              onChange={(event) => onChange({ ...value, pastedText: event.target.value })}
            />
          </div>

          <div className="space-y-1.5 rounded-lg border border-sky-200/70 bg-sky-50/60 px-2.5 py-2 text-xs text-slate-700">
            <label className="flex cursor-pointer items-start gap-2">
              <input
                id={`${idPrefix}-auto-ai`}
                type="checkbox"
                className="mt-0.5"
                disabled={disabled}
                checked={value.autoGenerate}
                onChange={(event) => onChange({ ...value, autoGenerate: event.target.checked })}
              />
              <span className="flex items-center gap-1.5 leading-snug">
                <Sparkles size={13} className="shrink-0 text-sky-600" />
                <span>{tr("创建后自动用 AI 生成需求与任务草案")}</span>
              </span>
            </label>
            {value.autoGenerate && (
              <label className="ml-5 flex cursor-pointer items-center gap-2 text-[11px] text-slate-600">
                <input
                  id={`${idPrefix}-include-milestones`}
                  type="checkbox"
                  disabled={disabled}
                  checked={value.includeMilestones}
                  onChange={(event) => onChange({ ...value, includeMilestones: event.target.checked })}
                />
                <span>{tr("同时生成阶段里程碑（选填）")}</span>
              </label>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
