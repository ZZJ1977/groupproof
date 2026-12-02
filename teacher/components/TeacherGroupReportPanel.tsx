"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Download, FileDown, FileText, Loader2 } from "lucide-react";
import { Button } from "@/shared/components/ui/button";
import { CApiError } from "@/shared/daily-inbox/c-client";
import { apiErrorText } from "@/shared/i18n/api-error-text";
import { tr } from "@/shared/i18n/tr";
import { fetchWithSession } from "@/shared/lib/api-client";
import { apiConfig } from "@/shared/lib/api-config";
import { dateTime } from "@/shared/lib/b-ui";
import { cn } from "@/shared/lib/utils";
import { MarkdownPreview } from "@/student/execution/MarkdownPreview";
import type { TeacherGroupReportPreview } from "@/teacher/api/teacher-client";
import { TeacherFeedbackPill } from "@/teacher/components/TeacherFeedbackPill";

export type GroupReportSnapshot = {
  id?: string;
  version: number;
  status: string;
  created_at?: string | null;
  created_by_name?: string | null;
  project_name?: string;
  chapter_order?: string[];
  section_titles?: Record<string, string>;
  sections: Record<string, string>;
  markdown_download_url?: string | null;
  export_request_url?: string | null;
  counts?: Record<string, number>;
};

type ReportVersionPayload = {
  id: string;
  version: number;
  status: string;
  created_at: string | null;
  created_by_name: string | null;
  data: {
    project_name?: string;
    counts?: Record<string, number>;
    chapter_order?: string[];
    sections?: Record<string, string>;
  };
};

type ReportListingResponse = {
  status: string;
  versions: ReportVersionPayload[];
};

const CHAPTER_ORDER = [
  "overview",
  "workflow",
  "progress",
  "collaboration",
  "evidence",
  "contribution",
  "reflection",
] as const;

const SECTION_LABELS: Record<string, string> = {
  overview: "一、项目概述与目标范围",
  workflow: "二、开发流程与团队协作机制",
  progress: "三、项目进度与里程碑复盘",
  collaboration: "四、团队沟通协作与关键技术决策",
  evidence: "五、证据链沉淀与质量验收成果",
  contribution: "六、成员个人贡献与分工画像",
  reflection: "七、风险复盘与后续改进建议",
  appendix: "附录：正式证据清单",
};

const REPORT_STATUS_META: Record<string, { label: string; badgeClass: string }> = {
  submitted: { label: "待教师审核", badgeClass: "bg-amber-100 text-amber-800" },
  finalized: { label: "已定稿", badgeClass: "bg-[#ecfdf5] text-[#008a5c]" },
  returned: { label: "已退回修改", badgeClass: "bg-rose-100 text-rose-700" },
  generated: { label: "草稿", badgeClass: "bg-[#e8f0fe] text-[#1d4ed8]" },
  draft: { label: "草稿", badgeClass: "bg-[var(--gp-surface-hover,#eff0f1)] text-[var(--gp-ink-soft,#4e5969)]" },
  generating: { label: "生成中", badgeClass: "bg-[#e8f0fe] text-[#1d4ed8]" },
};

const feishuCard =
  "min-w-0 rounded-[12px] border border-[var(--gp-border,#dee0e3)] bg-[var(--gp-surface,#ffffff)] p-5 shadow-[var(--gp-shadow-card)]";

async function reportJsonRequest<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetchWithSession(
    new Request(new URL(apiConfig.baseUrl + url, window.location.origin), {
      method,
      credentials: "include",
      cache: "no-store",
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new CApiError(
      response.status,
      String(payload?.error?.code || "REPORT_REQUEST_FAILED"),
      String(payload?.error?.message || tr("请求失败（HTTP {0}）", { 0: response.status })),
      response.headers.get("X-Request-Id"),
    );
  }
  return payload.data as T;
}

async function downloadReportBinary(url: string, fallbackName: string): Promise<void> {
  const response = await fetch(new URL(apiConfig.baseUrl + url, window.location.origin), {
    method: "GET",
    credentials: "include",
    cache: "no-store",
  });
  if (!response.ok) {
    throw new CApiError(
      response.status,
      "REPORT_DOWNLOAD_FAILED",
      tr("文件下载失败（HTTP {0}）", { 0: response.status }),
      response.headers.get("X-Request-Id"),
    );
  }
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") ?? "";
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const plainMatch = disposition.match(/filename="?([^";]+)"?/i);
  const resolvedName = utf8Match
    ? decodeURIComponent(utf8Match[1])
    : plainMatch
      ? plainMatch[1]
      : fallbackName;
  const blobUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = blobUrl;
  anchor.download = resolvedName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
}

export function TeacherGroupReportPanel({
  projectId,
  projectName,
  reportPreview,
}: {
  projectId: string;
  projectName?: string;
  reportPreview?: TeacherGroupReportPreview | null;
}) {
  const base = `/api/v1/projects/${encodeURIComponent(projectId)}/reports`;
  const [activeSection, setActiveSection] = useState<string>("overview");
  const [exportingFormat, setExportingFormat] = useState<"md" | "docx" | "pdf" | null>(null);
  const [exportFeedback, setExportFeedback] = useState<{
    tone: "success" | "error";
    message: string;
  } | null>(null);

  const hasPreviewProp = reportPreview !== undefined;

  const reportQuery = useQuery({
    queryKey: ["teacher-group-submitted-report", projectId],
    queryFn: () => reportJsonRequest<ReportListingResponse>(base),
    enabled: Boolean(projectId) && !hasPreviewProp,
    retry: false,
    staleTime: 20_000,
  });

  const resolvedReport = useMemo<GroupReportSnapshot | null>(() => {
    if (reportPreview && reportPreview.sections.length > 0) {
      const sectionsRecord: Record<string, string> = {};
      const titlesRecord: Record<string, string> = {};
      for (const sec of reportPreview.sections) {
        sectionsRecord[sec.key] = sec.content;
        if (sec.title) titlesRecord[sec.key] = sec.title;
      }
      return {
        id: reportPreview.report_id,
        version: reportPreview.version,
        status: reportPreview.status,
        created_at:
          reportPreview.finalized_at ?? reportPreview.submitted_at ?? reportPreview.updated_at,
        project_name: projectName,
        chapter_order: reportPreview.chapter_order,
        section_titles: titlesRecord,
        sections: sectionsRecord,
        markdown_download_url: reportPreview.markdown_download_url,
        export_request_url: reportPreview.export_request_url,
      };
    }
    if (hasPreviewProp) return null;
    const versions = reportQuery.data?.versions ?? [];
    if (versions.length === 0) return null;
    const preferred =
      versions.find((v) => v.status === "finalized" || v.status === "submitted") ?? versions[0];
    if (!preferred || !preferred.data?.sections) return null;
    return {
      id: preferred.id,
      version: preferred.version,
      status: preferred.status,
      created_at: preferred.created_at,
      created_by_name: preferred.created_by_name,
      project_name: preferred.data.project_name,
      chapter_order: preferred.data.chapter_order,
      sections: preferred.data.sections,
      counts: preferred.data.counts,
    };
  }, [hasPreviewProp, projectName, reportPreview, reportQuery.data]);

  const orderedSections = useMemo(() => {
    if (!resolvedReport) return [] as [string, string][];
    const sections = resolvedReport.sections ?? {};
    const order = resolvedReport.chapter_order?.length
      ? resolvedReport.chapter_order
      : [...CHAPTER_ORDER];
    const keys = [
      ...order.filter((k) => Boolean(sections[k])),
      ...Object.keys(sections).filter((k) => !order.includes(k) && Boolean(sections[k])),
    ];
    return keys.map((key) => [key, sections[key]] as [string, string]);
  }, [resolvedReport]);

  const currentKey = orderedSections.some(([k]) => k === activeSection)
    ? activeSection
    : (orderedSections[0]?.[0] ?? "overview");
  const currentBody = resolvedReport?.sections?.[currentKey] ?? "";

  async function handleExport(format: "md" | "docx" | "pdf") {
    if (!resolvedReport || exportingFormat) return;
    setExportingFormat(format);
    setExportFeedback(null);
    const stem = (resolvedReport.project_name || projectName || "GroupProof").replace(
      /[\\/:*?"<>|]/g,
      "_",
    );
    try {
      if (format === "md") {
        await downloadReportBinary(
          resolvedReport.markdown_download_url || `${base}/versions/${resolvedReport.version}/markdown`,
          tr("{0}-结项报告-v{1}.md", { 0: stem, 1: resolvedReport.version }),
        );
        setExportFeedback({
          tone: "success",
          message: tr("已导出并开始下载 v{0} Markdown (.md) 文档。", { 0: resolvedReport.version }),
        });
        return;
      }
      const created = await reportJsonRequest<{ id: string; status: string }>(
        resolvedReport.export_request_url || `${base}/exports`,
        "POST",
        {
          version: resolvedReport.version,
          file_format: format,
        },
      );
      let status = created.status;
      if (status === "pending" || status === "generating") {
        for (let attempt = 0; attempt < 25; attempt += 1) {
          await new Promise((resolve) => window.setTimeout(resolve, 1200));
          const polled = await reportJsonRequest<{ id: string; status: string }>(
            `${base}/exports/${created.id}`,
          );
          status = polled.status;
          if (status === "ready" || status === "failed") break;
        }
      }
      if (status !== "ready") {
        throw new CApiError(500, "EXPORT_FAILED", tr("报告导出未就绪，请稍后重试。"), null);
      }
      const link = await reportJsonRequest<{ url: string }>(
        `${base}/exports/${created.id}/download-link`,
        "POST",
      );
      await downloadReportBinary(
        link.url,
        tr("{0}-结项报告-v{1}.{2}", {
          0: stem,
          1: resolvedReport.version,
          2: format,
        }),
      );
      setExportFeedback({
        tone: "success",
        message: tr("已开始下载 {0} 文档。", { 0: format.toUpperCase() }),
      });
    } catch (failure) {
      setExportFeedback({ tone: "error", message: apiErrorText(failure) });
    } finally {
      setExportingFormat(null);
    }
  }

  const statusMeta = resolvedReport
    ? (REPORT_STATUS_META[resolvedReport.status] ?? {
        label: resolvedReport.status,
        badgeClass: "bg-[var(--gp-surface-hover,#eff0f1)] text-[var(--gp-ink-soft,#4e5969)]",
      })
    : null;

  return (
    <section
      data-testid="teacher-group-submitted-report"
      className={cn(feishuCard, "space-y-4")}
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--gp-border-subtle,#ebedf0)] pb-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="flex items-center gap-2 text-base font-semibold text-[var(--gp-ink,#1f2329)]">
              <FileText size={16} className="text-[var(--gp-action,#3370ff)]" aria-hidden="true" />
              {tr("已提交结项报告")}
            </h2>
            {resolvedReport && statusMeta && (
              <>
                <span className="gp-tabular rounded-full bg-[#e8f0fe] px-2.5 py-0.5 text-xs font-semibold text-[#1d4ed8]">
                  v{resolvedReport.version}
                </span>
                <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold", statusMeta.badgeClass)}>
                  {tr(statusMeta.label)}
                </span>
              </>
            )}
          </div>
          <p className="text-xs text-[var(--gp-muted,#646a73)]">
            {resolvedReport?.created_at
              ? tr("最近生成于 {0}，支持在线按章节审阅或直接导出多格式存档。", {
                  0: dateTime(resolvedReport.created_at),
                })
              : tr("在线审阅学生团队提交的 7 章节结项报告并导出 MD / DOCX / PDF 文档。")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {resolvedReport && (
            <>
              {(["md", "docx", "pdf"] as const).map((fmt) => (
                <Button
                  key={fmt}
                  type="button"
                  variant="outline"
                  size="sm"
                  pill
                  disabled={exportingFormat !== null}
                  onClick={() => void handleExport(fmt)}
                >
                  {exportingFormat === fmt ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : fmt === "md" ? (
                    <FileDown size={13} />
                  ) : (
                    <Download size={13} />
                  )}
                  {fmt.toUpperCase()}
                </Button>
              ))}
            </>
          )}
          <Link
            href={`/projects/${encodeURIComponent(projectId)}/report`}
            className="gp-link inline-flex items-center gap-1 text-xs font-semibold"
          >
            {tr("前往完整报告审阅")}
            <ArrowRight size={13} />
          </Link>
        </div>
      </div>

      {exportFeedback && (
        <TeacherFeedbackPill
          tone={exportFeedback.tone}
          message={exportFeedback.message}
          autoHideMs={4000}
          onDismiss={() => setExportFeedback(null)}
        />
      )}

      {reportQuery.isLoading && !resolvedReport ? (
        <div className="space-y-2.5 py-4" role="status">
          <div className="h-5 w-48 animate-pulse rounded bg-[var(--gp-surface-hover,#eff0f1)]" />
          <div className="h-24 w-full animate-pulse rounded-[10px] bg-[var(--gp-surface-subtle,#f8f9fa)]" />
        </div>
      ) : !resolvedReport || orderedSections.length === 0 ? (
        <div className="rounded-[10px] border border-dashed border-[var(--gp-border,#dee0e3)] py-10 text-center text-xs text-[var(--gp-muted,#646a73)]">
          {tr("该小组尚未生成或提交结项报告，学生提交后将自动在此展示 7 章节正文。")}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
          <nav
            aria-label={tr("报告章节目录")}
            className="space-y-1 rounded-[10px] border border-[var(--gp-border-subtle,#ebedf0)] bg-[var(--gp-surface-subtle,#f8f9fa)]/75 p-2.5"
          >
            {orderedSections.map(([key]) => {
              const active = key === currentKey;
              const titleLabel =
                resolvedReport.section_titles?.[key] ??
                (SECTION_LABELS[key] ? tr(SECTION_LABELS[key]) : key);
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setActiveSection(key)}
                  className={cn(
                    "w-full rounded-[8px] px-3 py-2 text-left text-xs font-medium transition-colors",
                    active
                      ? "bg-[#e8f0fe] font-semibold text-[#1d4ed8]"
                      : "text-[var(--gp-ink-soft,#4e5969)] hover:bg-white hover:text-[var(--gp-ink,#1f2329)]",
                  )}
                >
                  {titleLabel}
                </button>
              );
            })}
          </nav>

          <div className="min-w-0 rounded-[10px] border border-[var(--gp-border-subtle,#ebedf0)] bg-white p-4">
            <h3 className="mb-3 border-b border-[var(--gp-border-subtle,#ebedf0)] pb-2 text-sm font-semibold text-[var(--gp-ink,#1f2329)]">
              {resolvedReport.section_titles?.[currentKey] ??
                (SECTION_LABELS[currentKey] ? tr(SECTION_LABELS[currentKey]) : currentKey)}
            </h3>
            <div className="max-h-[460px] overflow-y-auto pr-1">
              <MarkdownPreview source={currentBody} />
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
