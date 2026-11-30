"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Coins,
  FileCheck2,
  Gauge,
  GitBranch,
  Layers3,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
  UserCheck,
  Users,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useWorkspace } from "@/lib/workspace";
import { createGovernanceClient, type AdminOverviewDTO } from "@/lib/api/c-governance-client";
import { Badge, Box, Empty, Header, Metric } from "@/features/governance/primitives";
import { formatBytes, formatDurationMs } from "@/features/c/AdminPrimitives";
import { getFormatLocale } from "@/lib/utils";
import { tr } from "@/lib/i18n/tr";
import styles from "@/features/governance/governance.module.css";

const governance = createGovernanceClient();

const aiFeatureLabels: Record<string, string> = {
  summarize_activity: "提交与群聊活动摘要",
  generate_project_blueprint: "AI 项目研发蓝图",
  analyze_implementation: "GitHub 仓库提交分析",
  match_evidence: "证据与群聊追踪",
  extract_requirements: "需求文档解析",
  suggest_tasks: "任务规划建议",
  explain_risk: "风险与进度解释",
};

const probeShortLabels: Record<string, string> = {
  identity_db: "PostgreSQL 主库",
  governance_outbox: "Outbox 队列",
  ai_gateway: "OpenRouter AI",
  proof_integrations: "GitHub / 飞书",
};

function formatCount(value: number): string {
  return new Intl.NumberFormat(getFormatLocale()).format(value);
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
  if (tokens >= 1_000) {
    const k = tokens / 1_000;
    return `${k >= 100 ? Math.round(k) : Number(k.toFixed(1))}k`;
  }
  return String(tokens);
}

function formatCostAmount(raw: string): string {
  const num = Number.parseFloat(raw);
  if (!Number.isFinite(num)) return raw;
  if (num >= 1) return num.toFixed(2);
  if (num >= 0.01) return num.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
  return num.toFixed(4).replace(/0+$/, "").replace(/\.$/, "") || "0";
}

function StackedSummaryBar({
  title,
  links,
  items,
  total,
  footer,
}: {
  title: string;
  links: { href: string; label: string }[];
  items: { label: string; value: number; color: string }[];
  total: number;
  footer?: string;
}) {
  const ariaSummary = tr("{0}：{1}", {
    0: title,
    1: items.map((item) => `${tr(item.label)} ${item.value}`).join(" · "),
  });
  return (
    <div className={styles.compositionCell}>
      <div className={styles.compositionHead}>
        <span className={styles.compositionTitle}>{title}</span>
        <span className="inline-flex flex-wrap items-center gap-2">
          {links.map((link) => (
            <Link key={link.href} className="gp-link inline-flex items-center gap-0.5 text-[11px]" href={link.href}>
              {link.label} <ArrowRight size={11} />
            </Link>
          ))}
        </span>
      </div>
      <div className={styles.compositionTrack} role="img" aria-label={ariaSummary}>
        {total > 0 ? (
          items.map((item) =>
            item.value > 0 ? (
              <div
                key={item.label}
                className={styles.compositionSegment}
                style={{ width: `${(item.value / total) * 100}%`, backgroundColor: item.color }}
                title={tr("{0}：{1}", { 0: item.label, 1: item.value })}
              />
            ) : null,
          )
        ) : (
          <div className={styles.compositionSegmentEmpty} />
        )}
      </div>
      <div className={styles.compositionLegend}>
        {items.map((item) => (
          <span key={item.label} className={styles.compositionLegendItem}>
            <span className={styles.compositionDot} style={{ backgroundColor: item.color }} />
            <span>{item.label}</span>
            <strong>{formatCount(item.value)}</strong>
          </span>
        ))}
      </div>
      {footer && <div className={styles.compositionFooter}>{footer}</div>}
    </div>
  );
}

function healthTone(status: "healthy" | "warning" | "degraded"): "green" | "amber" | "red" {
  return status === "healthy" ? "green" : status === "warning" ? "amber" : "red";
}

function healthText(status: "healthy" | "warning" | "degraded"): string {
  return status === "healthy" ? "正常" : status === "warning" ? "需关注" : "异常";
}

type OverviewWindow = "all" | "30d" | "7d";
type PulseSeries = "audit" | "ai" | "sync";

function localizeHealthProbe(
  probe: AdminOverviewDTO["system_health"][number],
  data: AdminOverviewDTO | undefined,
  windowRange: OverviewWindow,
): { fullLabel: string; shortLabel: string; detail: string } {
  const ai = data?.ai ?? data?.ai_7d;
  const proof = data?.proof_pipeline;
  if (probe.key === "identity_db") {
    return {
      fullLabel: tr("统一身份与 PostgreSQL 主库"),
      shortLabel: tr("PostgreSQL 主库"),
      detail: data
        ? tr("已连接 · 共 {0} 个账号，{1} 个已验证学校邮箱", {
            0: data.users.total,
            1: data.users.verified_school_email,
          })
        : tr(probe.detail),
    };
  }
  if (probe.key === "governance_outbox") {
    return {
      fullLabel: tr("治理事件 Outbox 队列"),
      shortLabel: tr("Outbox 队列"),
      detail: data
        ? data.queues.undelivered_outbox > 0
          ? tr("待投递 {0} 条", { 0: data.queues.undelivered_outbox })
          : tr("队列清空，无积压事件")
        : tr(probe.detail),
    };
  }
  if (probe.key === "ai_gateway") {
    let detail = tr(probe.detail);
    if (ai) {
      if (ai.requests > 0) {
        const ratePct = Math.round((ai.succeeded / ai.requests) * 100);
        detail =
          windowRange === "7d"
            ? tr("近 7 日共 {0} 次调用，成功率 {1}%", { 0: ai.requests, 1: ratePct })
            : windowRange === "30d"
              ? tr("近 30 日共 {0} 次调用，成功率 {1}%", { 0: ai.requests, 1: ratePct })
              : tr("累计共 {0} 次调用，成功率 {1}%", { 0: ai.requests, 1: ratePct });
      } else {
        detail =
          windowRange === "7d"
            ? tr("近 7 日暂无 AI 调用记录")
            : windowRange === "30d"
              ? tr("近 30 日暂无 AI 调用记录")
              : tr("累计暂无 AI 调用记录");
      }
    }
    return {
      fullLabel: tr("OpenRouter AI 模型通道"),
      shortLabel: tr("OpenRouter AI"),
      detail,
    };
  }
  if (probe.key === "proof_integrations") {
    let detail = tr(probe.detail);
    if (proof) {
      const emailFailedTotal = proof.email_challenges_failed_7d + proof.notification_emails_failed_7d;
      detail =
        proof.github_stale_links > 0 || emailFailedTotal > 0
          ? tr("GitHub 滞后 {0} 个 · 7 日邮件失败 {1} 次", {
              0: proof.github_stale_links,
              1: emailFailedTotal,
            })
          : tr("GitHub {0} 仓 / 飞书 {1} 群运行平稳", {
              0: proof.github_repo_links,
              1: proof.feishu_chat_links,
            });
    }
    return {
      fullLabel: tr("GitHub / 飞书 / 邮件链路"),
      shortLabel: tr("GitHub / 飞书"),
      detail,
    };
  }
  return {
    fullLabel: tr(probe.label),
    shortLabel: tr(probeShortLabels[probe.key] ?? probe.label),
    detail: tr(probe.detail),
  };
}

const windowOptions: readonly { value: OverviewWindow; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "30d", label: "近 30 天" },
  { value: "7d", label: "近 7 天" },
];

export function AdminDashboardPage() {
  const { userId } = useWorkspace();
  const [windowRange, setWindowRange] = useState<OverviewWindow>("all");
  const [hoveredPulse, setHoveredPulse] = useState<{ index: number; series: PulseSeries | null } | null>(null);
  const usageDays: 7 | 30 | 90 = windowRange === "7d" ? 7 : windowRange === "30d" ? 30 : 90;
  const overview = useQuery({
    queryKey: ["admin-workbench-overview", userId, windowRange],
    queryFn: () => governance.workbenchOverview({ window: windowRange }),
    staleTime: 20_000,
    retry: false,
  });
  const aiUsage = useQuery({
    queryKey: ["admin-overview-ai-usage", userId, usageDays],
    queryFn: () => governance.usage({ days: usageDays }),
    staleTime: 20_000,
    retry: false,
  });
  const aiDiagnostics = useQuery({
    queryKey: ["admin-overview-ai-diagnostics", userId, usageDays],
    queryFn: () => governance.workbenchAiDiagnostics({ days: usageDays }),
    staleTime: 20_000,
    retry: false,
  });

  const data = overview.data;
  const loading = overview.isFetching || aiUsage.isFetching || aiDiagnostics.isFetching;
  const users = data?.users;
  const queues = data?.queues;
  const teaching = data?.teaching;
  const proof = data?.proof_pipeline;
  const ai = data?.ai ?? data?.ai_7d;

  const onlyAdmin = Boolean(users && users.total === 1 && teaching && teaching.courses_total === 0);
  const verifiedRate = users && users.total > 0 ? `${Math.round((users.verified_school_email / users.total) * 100)}%` : "—";
  const studentTotal = users?.by_role?.student ?? 0;
  const teacherCount = users?.by_role?.teacher ?? 0;
  const taCount = users?.by_role?.ta ?? 0;
  const adminCount = users?.by_role?.admin ?? 0;
  const staffTotal = teacherCount + taCount + adminCount;
  const pendingTeachers = queues?.pending_teacher_applications ?? 0;
  const aiCostFormatted = ai
    ? Object.entries(ai.cost_by_currency).map(([c, v]) => `${c} ${formatCostAmount(v)}`).join(" · ")
    : "";
  const aiCostLabel = ai
    ? aiCostFormatted || (ai.requests ? "未计价" : "暂无费用")
    : "—";
  const aiTotalTokens = ai ? ai.input_tokens + ai.output_tokens : 0;
  const avgLatencyMs = aiDiagnostics.data?.avg_latency_ms ?? null;
  const p95LatencyMs = ai?.p95_latency_ms ?? aiDiagnostics.data?.p95_latency_ms ?? null;
  const topFeatures = aiUsage.data
    ? [...aiUsage.data.by_feature]
        .filter((item) => item.requests > 0)
        .sort((a, b) => b.requests - a.requests)
        .slice(0, 3)
    : [];
  const topModels = aiUsage.data
    ? [...aiUsage.data.by_model]
        .filter((item) => item.requests > 0)
        .sort((a, b) => b.requests - a.requests)
        .slice(0, 3)
    : [];
  const usageTotalForShare = Math.max(1, aiUsage.data?.requests ?? ai?.requests ?? 1);

  const roleItems = [
    { label: "学生", value: users?.by_role.student ?? 0, color: "#2563eb" },
    { label: "教师", value: users?.by_role.teacher ?? 0, color: "#7c3aed" },
    { label: "助教", value: users?.by_role.ta ?? 0, color: "#0d9488" },
    { label: "管理员", value: users?.by_role.admin ?? 0, color: "#ea580c" },
  ];
  const courseItems = [
    { label: "草稿", value: teaching?.courses_draft ?? 0, color: "#f59e0b" },
    { label: "已发布", value: teaching?.courses_active ?? 0, color: "#10b981" },
    { label: "已结束", value: teaching?.courses_ended ?? 0, color: "#64748b" },
  ];

  const activitySeries = data?.activity_series ?? data?.activity_7d ?? [];
  const compactPulse = activitySeries.length > 14;
  const pulseLabelStride =
    activitySeries.length <= 7
      ? 1
      : activitySeries.length <= 15
        ? 2
        : activitySeries.length <= 35
          ? 5
          : Math.max(10, Math.ceil(activitySeries.length / 6));
  const pulseMinEndGap = pulseLabelStride === 1 ? 1 : Math.max(2, Math.ceil(pulseLabelStride * 0.6));
  const maxPulse = Math.max(
    1,
    ...activitySeries.map((day) => Math.max(day.audit_events, day.ai_requests, day.github_activities + day.feishu_messages)),
  );
  const windowLabel = windowRange === "all" ? "全部" : windowRange === "30d" ? "近 30 天" : "近 7 天";
  const aiCardLabel = tr("教学 AI（{0}）", { 0: windowLabel });
  const pulseTitle =
    windowRange === "all" ? "全部平台活动脉搏" : windowRange === "30d" ? "近 30 天平台活动脉搏" : "近 7 天平台活动脉搏";
  const aiFailTitle =
    windowRange === "all"
      ? tr("累计 AI 调用失败 {0} 次", { 0: ai?.failed ?? 0 })
      : windowRange === "30d"
        ? tr("30 日 AI 调用失败 {0} 次", { 0: ai?.failed ?? 0 })
        : tr("7 日 AI 调用失败 {0} 次", { 0: ai?.failed ?? 0 });
  const hasAiFailure = Boolean(ai && ai.failed > 0);
  const hasEmailFailure = Boolean(
    proof && (proof.email_challenges_failed_7d > 0 || proof.notification_emails_failed_7d > 0),
  );
  const feishuMetaFull = proof
    ? windowRange === "all"
      ? tr("近 7 日 {0} 条 · 仅统计元数据，管理员不可见群聊正文", { 0: proof.feishu_messages_7d })
      : tr("累计 {0} 条 · 仅统计元数据，管理员不可见群聊正文", { 0: proof.feishu_messages_total })
    : tr("读取中…");
  const feishuMetaCompact = proof
    ? windowRange === "all"
      ? tr("近 7 日 {0} 条 · 仅元数据，不含正文", { 0: proof.feishu_messages_7d })
      : tr("累计 {0} 条 · 仅元数据，不含正文", { 0: proof.feishu_messages_total })
    : tr("读取中…");

  return (
    <main className={`${styles.page} ${styles.overviewPage}`}>
      <Header
        title="管理总览"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <div className={styles.usageTrendTabs} role="group" aria-label="总览统计时间范围">
              {windowOptions.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={styles.usageTrendTab}
                  aria-pressed={windowRange === opt.value}
                  onClick={() => {
                    setWindowRange(opt.value);
                    setHoveredPulse(null);
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className={styles.button}
              disabled={loading}
              onClick={() => {
                void overview.refetch();
                void aiUsage.refetch();
                void aiDiagnostics.refetch();
              }}
            >
              <RefreshCw size={15} className={loading ? "animate-spin" : ""} />
              {loading ? "刷新中…" : "刷新数据"}
            </button>
          </div>
        }
      />

      {overview.isError && (
        <div role="alert" className={styles.identityError}>
          <p>工作台概览暂不可用，请检查服务或管理权限后重试。</p>
          <button type="button" className={styles.button} onClick={() => void overview.refetch()}>
            <RefreshCw size={14} />重试
          </button>
        </div>
      )}

      {onlyAdmin && (
        <div role="status" className={styles.notice}>
          <span>当前环境只有管理员账号，还没有学生、教师或课程数据。你可以批量导入师生名单或先开设课程。</span>
          <Link className={styles.primaryButton} href="/admin/users">
            新增或导入账号
            <ArrowRight size={14} />
          </Link>
        </div>
      )}

      <div className={styles.overviewKpiStack}>
        <div className={styles.metrics}>
          <Link href="/admin/users" className={styles.kpiLink}>
            <Metric
              label="学生总数"
              value={users ? studentTotal : loading ? "…" : "—"}
              hint={users ? tr("全平台共 {0} 账号 · 7 日活跃 {1}", { 0: users.total, 1: users.active_last_7d }) : "来自统一身份服务"}
              trend={tr("学校邮箱验证率 {0}", { 0: verifiedRate })}
              icon={Users}
            />
          </Link>
          <Link href="/admin/teacher-verifications" className={styles.kpiLink}>
            <Metric
              label="教师与管理员"
              value={users ? staffTotal : loading ? "…" : "—"}
              hint={
                users
                  ? tr("教师 {0} · 助教 {1} · 管理员 {2}", {
                      0: teacherCount,
                      1: taCount,
                      2: adminCount,
                    })
                  : "来自统一身份服务"
              }
              trend={
                pendingTeachers > 0
                  ? tr("待审核申请 {0} 条 · 需尽快处理", { 0: pendingTeachers })
                  : tr("待审核申请 0 条")
              }
              icon={UserCheck}
              tone={pendingTeachers > 0 ? "amber" : "blue"}
            />
          </Link>
          <Link href="/admin/courses" className={styles.kpiLink}>
            <Metric
              label="课程总数"
              value={teaching ? teaching.courses_total : loading ? "…" : "—"}
              hint={teaching ? tr("{0} 个小组 · {1} 个进行中项目", { 0: teaching.groups_total, 1: teaching.projects_active }) : "草稿、已发布和已结束"}
              trend={teaching ? tr("任务 {0} · 正式证据 {1}", { 0: teaching.tasks_total, 1: teaching.formal_evidences_total }) : "生命周期汇总"}
              icon={BookOpen}
            />
          </Link>
          <Link href="/admin/access-requests" className={styles.kpiLink}>
            <Metric
              label="待审批访问"
              value={queues ? queues.pending_access_requests : loading ? "…" : "—"}
              hint="临时只读授权申请"
              trend={queues ? tr("当前生效中授权 {0} 份", { 0: queues.active_access_grants }) : "暂无待办"}
              icon={ShieldCheck}
              tone={queues?.pending_access_requests ? "amber" : "blue"}
            />
          </Link>
        </div>

        <section aria-label="GroupProof 过程证明链健康指标" className={styles.proofStrip}>
          <Link href="/admin/integrations" className={styles.proofStripCard}>
            <div className={styles.proofStripHead}>
              <span className="inline-flex items-center gap-1.5"><GitBranch size={14} className="text-blue-600" />GitHub 代码同步</span>
              <Badge tone={proof && proof.github_stale_links > 0 ? "amber" : "green"}>
                {proof ? (proof.github_stale_links > 0 ? tr("{0} 滞后", { 0: proof.github_stale_links }) : "正常") : "—"}
              </Badge>
            </div>
            <div className={styles.proofStripValue}>{proof ? tr("{0} 仓库", { 0: proof.github_repo_links }) : "—"}</div>
            <div className={styles.proofStripMeta}>
              {proof ? tr("24h 活跃同步 {0} · 实名 GitHub {1} 人", { 0: proof.github_synced_24h, 1: users?.github_verified ?? 0 }) : "读取中…"}
            </div>
          </Link>

          <Link href="/admin/integrations" className={styles.proofStripCard}>
            <div className={styles.proofStripHead}>
              <span className="inline-flex items-center gap-1.5"><MessageSquare size={14} className="text-indigo-600" />飞书群聊追踪</span>
              <Badge tone="blue">{proof ? tr("{0} 群", { 0: proof.feishu_chat_links }) : "—"}</Badge>
            </div>
            <div className={styles.proofStripValue}>
              {proof ? tr("{0} 条", { 0: windowRange === "all" ? proof.feishu_messages_total : proof.feishu_messages_window }) : "—"}
            </div>
            <div className={styles.proofStripMeta} title={feishuMetaFull}>
              {feishuMetaCompact}
            </div>
          </Link>

          <Link href="/admin/integrations" className={styles.proofStripCard}>
            <div className={styles.proofStripHead}>
              <span className="inline-flex items-center gap-1.5"><FileCheck2 size={14} className="text-emerald-600" />证据与对象存储</span>
              <Badge tone="green">{teaching ? tr("{0} 正式", { 0: teaching.formal_evidences_total }) : "—"}</Badge>
            </div>
            <div className={styles.proofStripValue}>{proof ? formatBytes(proof.upload_total_bytes) : "—"}</div>
            <div className={styles.proofStripMeta}>
              {proof ? tr("已完成上传 {0} 份 · 拒绝 {1} 份", { 0: proof.upload_completed_count, 1: proof.upload_rejected_count }) : "读取中…"}
            </div>
          </Link>

          <Link href="/admin/ai-usage" className={styles.proofStripCard}>
            <div className={styles.proofStripHead}>
              <span className="inline-flex items-center gap-1.5"><Activity size={14} className="text-violet-600" />{aiCardLabel}</span>
              <Badge tone={ai && ai.requests >= 3 && (ai.success_rate ?? 100) < 80 ? "red" : "purple"}>
                {ai?.success_rate !== null && ai?.success_rate !== undefined ? tr("成功率 {0}%", { 0: ai.success_rate }) : "暂无调用"}
              </Badge>
            </div>
            <div className={styles.proofStripValue}>{ai ? tr("{0} 次调用", { 0: ai.requests }) : "—"}</div>
            <div className={styles.proofStripMeta} title={ai ? `P95 ${formatDurationMs(ai.p95_latency_ms)} · ${tr(aiCostLabel)}` : undefined}>
              {ai ? `P95 ${formatDurationMs(ai.p95_latency_ms)} · ${tr(aiCostLabel)}` : "读取中…"}
            </div>
          </Link>
        </section>
      </div>

      <div className={`${styles.twoColumns} ${styles.overviewMidRow}`}>
        <Box
          className={styles.pulsePanel}
          title={pulseTitle}
          action={<Link className="gp-link inline-flex items-center gap-1 text-xs" href="/admin/logs">查看系统日志 <ArrowRight size={13} /></Link>}
        >
          <div className={styles.panelBody}>
            {!activitySeries.length ? (
              <Empty>暂无近期时间序列</Empty>
            ) : (
              <>
                <div
                  className={compactPulse ? `${styles.pulseChart} ${styles.pulseChartCompact}` : styles.pulseChart}
                  style={{ gridTemplateColumns: `repeat(${activitySeries.length}, minmax(0, 1fr))` }}
                  role="region"
                  aria-label={tr("{0}：审计事件、AI 调用和集成同步活动趋势", { 0: pulseTitle })}
                  onMouseLeave={() => setHoveredPulse(null)}
                >
                  {activitySeries.map((day, idx) => {
                    const syncCount = day.github_activities + day.feishu_messages;
                    const hAudit = day.audit_events ? Math.max(8, Math.round((day.audit_events / maxPulse) * 124)) : 3;
                    const hAi = day.ai_requests ? Math.max(8, Math.round((day.ai_requests / maxPulse) * 124)) : 3;
                    const hSync = syncCount ? Math.max(8, Math.round((syncCount / maxPulse) * 124)) : 3;
                    const lastIdx = activitySeries.length - 1;
                    const showLabel =
                      idx === lastIdx ||
                      (idx % pulseLabelStride === 0 && lastIdx - idx >= pulseMinEndGap);
                    const isHovered = hoveredPulse?.index === idx;
                    const activeSeries = isHovered ? hoveredPulse.series : null;
                    const ratio = activitySeries.length > 1 ? idx / (activitySeries.length - 1) : 0.5;
                    const tooltipAlign =
                      activitySeries.length <= 2
                        ? "center"
                        : idx < 2 || ratio < 0.22
                          ? "left"
                          : idx >= activitySeries.length - 2 || ratio > 0.78
                            ? "right"
                            : "center";
                    return (
                      <div
                        className={styles.pulseDayCol}
                        key={String(day.date)}
                        tabIndex={0}
                        role="group"
                        data-active={isHovered ? "true" : undefined}
                        aria-label={tr("{0}：业务审计 {1}，AI 调用 {2}（失败 {3}），GitHub/飞书同步 {4}", {
                          0: String(day.date),
                          1: day.audit_events,
                          2: day.ai_requests,
                          3: day.ai_failed,
                          4: syncCount,
                        })}
                        onMouseEnter={() => setHoveredPulse({ index: idx, series: null })}
                        onFocus={() => setHoveredPulse({ index: idx, series: null })}
                        onBlur={(event) => {
                          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                            setHoveredPulse((prev) => (prev?.index === idx ? null : prev));
                          }
                        }}
                      >
                        {isHovered && (
                          <div
                            role="tooltip"
                            className={styles.pulseTooltip}
                            data-align={tooltipAlign}
                          >
                            <div className={styles.pulseTooltipHeader}>
                              <span>{String(day.date)}</span>
                              {day.new_users > 0 && (
                                <span className={styles.pulseTooltipMeta}>{tr("+{0} 新用户", { 0: day.new_users })}</span>
                              )}
                            </div>
                            <div
                              className={styles.pulseTooltipRow}
                              data-highlighted={activeSeries === "audit" ? "true" : undefined}
                            >
                              <span className={styles.pulseTooltipLabel}>
                                <span className={styles.pulseDot} style={{ background: "#60a5fa" }} />
                                业务审计
                              </span>
                              <strong className={styles.pulseTooltipValue}>{day.audit_events}</strong>
                            </div>
                            <div
                              className={styles.pulseTooltipRow}
                              data-highlighted={activeSeries === "ai" ? "true" : undefined}
                            >
                              <span className={styles.pulseTooltipLabel}>
                                <span
                                  className={styles.pulseDot}
                                  style={{ background: day.ai_failed > 0 ? "#f87171" : "#a78bfa" }}
                                />
                                AI 调用
                              </span>
                              <strong className={styles.pulseTooltipValue}>
                                {day.ai_requests}
                                <span className={day.ai_failed > 0 ? styles.pulseTooltipFail : styles.pulseTooltipSub}>
                                  {tr("（失败 {0}）", { 0: day.ai_failed })}
                                </span>
                              </strong>
                            </div>
                            <div
                              className={styles.pulseTooltipRow}
                              data-highlighted={activeSeries === "sync" ? "true" : undefined}
                            >
                              <span className={styles.pulseTooltipLabel}>
                                <span className={styles.pulseDot} style={{ background: "#34d399" }} />
                                GitHub / 飞书同步
                              </span>
                              <strong className={styles.pulseTooltipValue}>
                                {syncCount}
                                {syncCount > 0 && (
                                  <span className={styles.pulseTooltipSub}>
                                    {tr("（GH {0} / 飞书 {1}）", { 0: day.github_activities, 1: day.feishu_messages })}
                                  </span>
                                )}
                              </strong>
                            </div>
                          </div>
                        )}
                        <div className={styles.pulseBars}>
                          <div
                            className={styles.pulseBar}
                            style={{ height: `${hAudit}px`, background: "#2563eb" }}
                            data-focused={activeSeries === "audit" ? "true" : undefined}
                            data-dimmed={activeSeries !== null && activeSeries !== "audit" ? "true" : undefined}
                            onMouseEnter={() => setHoveredPulse({ index: idx, series: "audit" })}
                          />
                          <div
                            className={styles.pulseBar}
                            style={{ height: `${hAi}px`, background: day.ai_failed > 0 ? "#dc2626" : "#7c3aed" }}
                            data-focused={activeSeries === "ai" ? "true" : undefined}
                            data-dimmed={activeSeries !== null && activeSeries !== "ai" ? "true" : undefined}
                            onMouseEnter={() => setHoveredPulse({ index: idx, series: "ai" })}
                          />
                          <div
                            className={styles.pulseBar}
                            style={{ height: `${hSync}px`, background: "#059669" }}
                            data-focused={activeSeries === "sync" ? "true" : undefined}
                            data-dimmed={activeSeries !== null && activeSeries !== "sync" ? "true" : undefined}
                            onMouseEnter={() => setHoveredPulse({ index: idx, series: "sync" })}
                          />
                        </div>
                        <span
                          className={`h-[16px] whitespace-nowrap text-[11px] text-slate-500 ${
                            compactPulse && idx === 0
                              ? "self-start"
                              : compactPulse && idx === lastIdx
                                ? "self-end"
                                : ""
                          }`}
                        >
                          {showLabel ? String(day.date).slice(5) : ""}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className={styles.pulseLegend}>
                  <span className={styles.pulseLegendItem}><span className={styles.pulseDot} style={{ background: "#2563eb" }} />业务审计</span>
                  <span className={styles.pulseLegendItem}><span className={styles.pulseDot} style={{ background: "#7c3aed" }} />AI 调用（红柱含失败）</span>
                  <span className={styles.pulseLegendItem}><span className={styles.pulseDot} style={{ background: "#059669" }} />GitHub / 飞书同步</span>
                </div>
              </>
            )}
          </div>
        </Box>

        <Box title="治理待办与异常提醒">
          <div className={`${styles.panelBody} ${styles.overviewTodoList}`}>
            <Link href="/admin/teacher-verifications?tab=reviews" className={styles.overviewTodoItem}>
              <span className="flex items-center gap-2.5 min-w-0">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-blue-50 text-blue-600"><UserCheck size={16} /></span>
                <span className="min-w-0">
                  <strong className="block text-[13px] text-slate-900">教师身份审核</strong>
                  <span className="block text-[11px] text-slate-500">{tr("{0} 条待处理申请", { 0: queues?.pending_teacher_applications ?? 0 })}</span>
                </span>
              </span>
              <Badge tone={queues?.pending_teacher_applications ? "amber" : "gray"}>{queues?.pending_teacher_applications ?? 0}</Badge>
            </Link>

            <Link href="/admin/access-requests" className={styles.overviewTodoItem}>
              <span className="flex items-center gap-2.5 min-w-0">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-blue-50 text-blue-600"><ShieldCheck size={16} /></span>
                <span className="min-w-0">
                  <strong className="block text-[13px] text-slate-900">临时访问审批与授权</strong>
                  <span className="block text-[11px] text-slate-500">
                    {tr("{0} 条待批 · {1} 份生效中", {
                      0: queues?.pending_access_requests ?? 0,
                      1: queues?.active_access_grants ?? 0,
                    })}
                  </span>
                </span>
              </span>
              <Badge tone={queues?.pending_access_requests ? "amber" : "gray"}>{queues?.pending_access_requests ?? 0}</Badge>
            </Link>

            {hasAiFailure && (
              <Link href="/admin/ai-usage" className={`${styles.overviewTodoItem} ${styles.overviewTodoDanger}`}>
                <span className="flex items-center gap-2.5 min-w-0">
                  <AlertTriangle size={16} className="shrink-0 text-rose-600" />
                  <span className="min-w-0">
                    <strong className="block text-[13px]">{aiFailTitle}</strong>
                    <span className="block truncate text-[11px] text-rose-700">
                      {tr("主要错误：{0}", {
                        0: ai?.top_errors.map((e) => `${e.error_code}(${e.count})`).join(", ") || tr("详见故障诊断"),
                      })}
                    </span>
                  </span>
                </span>
                <ArrowRight size={14} className="shrink-0 text-rose-600" />
              </Link>
            )}

            {hasEmailFailure && proof && (
              <Link href="/admin/integrations" className={`${styles.overviewTodoItem} ${styles.overviewTodoWarn}`}>
                <span className="flex items-center gap-2.5 min-w-0">
                  <AlertTriangle size={16} className="shrink-0 text-amber-600" />
                  <span className="min-w-0">
                    <strong className="block text-[13px]">学校邮箱 / 通知邮件存在投递失败</strong>
                    <span className="block text-[11px] text-amber-700">
                      {tr("验证码失败 {0} · 通知失败 {1}", {
                        0: proof.email_challenges_failed_7d,
                        1: proof.notification_emails_failed_7d,
                      })}
                    </span>
                  </span>
                </span>
                <ArrowRight size={14} className="shrink-0 text-amber-600" />
              </Link>
            )}

            {data && !hasAiFailure && !hasEmailFailure && (
              <div className={styles.overviewTodoCalm}>
                <CheckCircle2 size={14} className="shrink-0 text-emerald-600" />
                <span>当前窗口未检测到 AI 调用或邮件投递异常</span>
              </div>
            )}
          </div>
        </Box>
      </div>

      <div className={styles.overviewBottomRow}>
        <Box
          title={tr("AI 用量与成本概览（{0}）", { 0: windowLabel })}
          action={
            <Link className="gp-link inline-flex items-center gap-1 text-xs" href={`/admin/ai-usage?days=${usageDays}`}>
              查看 AI 详情 <ArrowRight size={13} />
            </Link>
          }
        >
          <div className={styles.panelBody}>
            <div className={styles.aiOverviewMetrics}>
              <div className={styles.aiOverviewTile}>
                <div className={styles.aiOverviewTileTop}>
                  <div className={styles.aiOverviewTileHead}>
                    <span className={styles.aiOverviewTileIcon} data-tone="blue"><Activity size={13} /></span>
                    <span>请求数</span>
                  </div>
                  <strong className={styles.aiOverviewTileValue}>{ai ? formatCount(ai.requests) : "—"}</strong>
                </div>
                <span className={styles.aiOverviewTileMeta}>
                  {ai ? tr("成功 {0} / 失败 {1}", { 0: formatCount(ai.succeeded), 1: formatCount(ai.failed) }) : "读取中…"}
                </span>
              </div>

              <div className={styles.aiOverviewTile}>
                <div className={styles.aiOverviewTileTop}>
                  <div className={styles.aiOverviewTileHead}>
                    <span className={styles.aiOverviewTileIcon} data-tone="indigo"><Layers3 size={13} /></span>
                    <span>总 Token</span>
                  </div>
                  <strong
                    className={styles.aiOverviewTileValue}
                    title={ai ? `${formatCount(aiTotalTokens)} tokens` : undefined}
                  >
                    {ai ? formatCompactTokens(aiTotalTokens) : "—"}
                  </strong>
                </div>
                <span className={styles.aiOverviewTileMeta}>
                  {ai ? tr("入 {0} / 出 {1}", { 0: formatCompactTokens(ai.input_tokens), 1: formatCompactTokens(ai.output_tokens) }) : "读取中…"}
                </span>
              </div>

              <div className={styles.aiOverviewTile}>
                <div className={styles.aiOverviewTileTop}>
                  <div className={styles.aiOverviewTileHead}>
                    <span className={styles.aiOverviewTileIcon} data-tone={ai && ai.unpriced_requests > 0 ? "amber" : "green"}><Coins size={13} /></span>
                    <span>累计费用</span>
                  </div>
                  <strong className={styles.aiOverviewTileValue} title={tr(aiCostLabel)}>{aiCostLabel}</strong>
                </div>
                <span className={styles.aiOverviewTileMeta}>
                  {ai
                    ? ai.unpriced_requests > 0
                      ? tr("含 {0} 次未计价", { 0: formatCount(ai.unpriced_requests) })
                      : ai.requests > 0
                        ? "计费记录完整"
                        : "暂无调用"
                    : "读取中…"}
                </span>
              </div>

              <div className={styles.aiOverviewTile}>
                <div className={styles.aiOverviewTileTop}>
                  <div className={styles.aiOverviewTileHead}>
                    <span
                      className={styles.aiOverviewTileIcon}
                      data-tone={ai && ai.requests >= 3 && (ai.success_rate ?? 100) < 80 ? "red" : "purple"}
                    >
                      <Gauge size={13} />
                    </span>
                    <span>成功率</span>
                  </div>
                  <strong
                    className={styles.aiOverviewTileValue}
                    data-tone={ai && ai.requests >= 3 && (ai.success_rate ?? 100) < 80 ? "red" : undefined}
                  >
                    {ai?.success_rate !== null && ai?.success_rate !== undefined ? `${ai.success_rate}%` : "—"}
                  </strong>
                </div>
                <span
                  className={styles.aiOverviewTileMeta}
                  title={
                    ai
                      ? avgLatencyMs !== null
                        ? tr("均时 {0} · P95 {1}", { 0: formatDurationMs(avgLatencyMs), 1: formatDurationMs(p95LatencyMs) })
                        : `P95 ${formatDurationMs(p95LatencyMs)}`
                      : undefined
                  }
                >
                  {ai
                    ? avgLatencyMs !== null
                      ? tr("均时 {0} · P95 {1}", { 0: formatDurationMs(avgLatencyMs), 1: formatDurationMs(p95LatencyMs) })
                      : `P95 ${formatDurationMs(p95LatencyMs)}`
                    : "读取中…"}
                </span>
              </div>
            </div>

            <div className={styles.aiOverviewBreakdowns}>
              <div className={styles.aiOverviewRankCol}>
                <div className={styles.aiOverviewRankHeader}>
                  <h3>高频业务场景</h3>
                  <span>Top {topFeatures.length || 0}</span>
                </div>
                {aiUsage.isFetching && !aiUsage.data ? (
                  <p className={styles.muted}>正在读取场景分布…</p>
                ) : !topFeatures.length ? (
                  <p className={styles.muted}>当前窗口暂无场景调用</p>
                ) : (
                  <div className={styles.aiOverviewRankList}>
                    {topFeatures.map((item) => {
                      const pct = Math.round((item.requests / usageTotalForShare) * 100);
                      const width = Math.max(4, pct);
                      const label = aiFeatureLabels[item.key] ?? item.key;
                      return (
                        <div key={item.key} className={styles.aiOverviewRankItem}>
                          <div className={styles.aiOverviewRankMeta}>
                            <span className={styles.aiOverviewRankName} title={item.key}>{label}</span>
                            <span className={styles.aiOverviewRankCount}>
                              <strong>{formatCount(item.requests)}</strong> · {pct}%
                            </span>
                          </div>
                          <div className={styles.aiOverviewRankTrack}>
                            <div className={styles.aiOverviewRankFill} data-tone="blue" style={{ width: `${width}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className={styles.aiOverviewRankCol}>
                <div className={styles.aiOverviewRankHeader}>
                  <h3>高频模型排行</h3>
                  <span>Top {topModels.length || 0}</span>
                </div>
                {aiUsage.isFetching && !aiUsage.data ? (
                  <p className={styles.muted}>正在读取模型排行…</p>
                ) : !topModels.length ? (
                  <p className={styles.muted}>当前窗口暂无模型调用</p>
                ) : (
                  <div className={styles.aiOverviewRankList}>
                    {topModels.map((item) => {
                      const pct = Math.round((item.requests / usageTotalForShare) * 100);
                      const width = Math.max(4, pct);
                      return (
                        <div key={item.key} className={styles.aiOverviewRankItem}>
                          <div className={styles.aiOverviewRankMeta}>
                            <span className={styles.aiOverviewRankName} title={item.key}>{item.key}</span>
                            <span className={styles.aiOverviewRankCount}>
                              <strong>{formatCount(item.requests)}</strong> · {pct}%
                            </span>
                          </div>
                          <div className={styles.aiOverviewRankTrack}>
                            <div className={styles.aiOverviewRankFill} data-tone="purple" style={{ width: `${width}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </Box>

        <Box
          title="系统状态与平台构成"
          action={
            <Link className="gp-link inline-flex items-center gap-1 text-xs" href="/admin/integrations">
              集成状态 <ArrowRight size={13} />
            </Link>
          }
        >
          <div className={`${styles.panelBody} ${styles.systemSummaryBody}`}>
            <div className={styles.healthList} role="list" aria-label="核心服务探针状态">
              {(data?.system_health ?? []).map((probe) => {
                const localized = localizeHealthProbe(probe, data, windowRange);
                return (
                  <div
                    key={probe.key}
                    role="listitem"
                    className={styles.healthRow}
                    title={tr("{0}：{1}", { 0: localized.fullLabel, 1: localized.detail })}
                  >
                    <span className={styles.healthRowMain}>
                      <strong className={styles.healthRowLabel}>{localized.shortLabel}</strong>
                      <span className={styles.healthRowDetail}>{localized.detail}</span>
                    </span>
                    <Badge tone={healthTone(probe.status)}>
                      {probe.status === "healthy" ? <CheckCircle2 size={11} /> : <AlertTriangle size={11} />}
                      {healthText(probe.status)}
                    </Badge>
                  </div>
                );
              })}
              {!data && !overview.isError && <p className={styles.muted}>正在读取系统探针…</p>}
            </div>

            <div className={styles.compositionBar}>
              <StackedSummaryBar
                title="用户角色"
                links={[
                  { href: "/admin/users", label: "学生" },
                  { href: "/admin/teacher-verifications", label: "教师" },
                ]}
                items={roleItems}
                total={users?.total ?? 0}
                footer={
                  users
                    ? tr("邮箱已验 {0} · Google {1} · GitHub {2}", {
                        0: users.verified_school_email,
                        1: users.google_linked,
                        2: users.github_verified,
                      })
                    : undefined
                }
              />
              <StackedSummaryBar
                title="课程状态"
                links={[{ href: "/admin/courses", label: "课程管理" }]}
                items={courseItems}
                total={teaching?.courses_total ?? 0}
                footer={
                  teaching
                    ? tr("{0} 小组 · {1} 进行中项目", {
                        0: teaching.groups_total,
                        1: teaching.projects_active,
                      })
                    : undefined
                }
              />
            </div>
          </div>
        </Box>
      </div>
    </main>
  );
}
