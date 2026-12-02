"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Award,
  BarChart3,
  Calculator,
  CheckCircle2,
  Crown,
  FileCheck,
  FolderKanban,
  GitBranchPlus,
  GitCommitHorizontal,
  ListTree,
  Lock,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Users,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { ProgressBar } from "@/shared/components/common";
import { Button, buttonVariants } from "@/shared/components/ui/button";
import { apiErrorText } from "@/shared/i18n/api-error-text";
import { dateTime, errorText } from "@/shared/lib/b-ui";
import { cn } from "@/shared/lib/utils";
import {
  ContributionDistributionBar,
  MemberComparisonChart,
  ProjectStatusDonutPanel,
} from "@/student/review/ContributionCharts";
import {
  contributionRequest,
  fetchContributionAnalytics,
  type ProjectContributionAnalytics,
} from "@/student/review/contribution-analytics";
import { GroupProgressBar } from "@/teacher/components/GroupProgressBar";
import {
  TeacherFeedbackPill,
  type TeacherFeedbackTone,
} from "@/teacher/components/TeacherFeedbackPill";
import { TeacherGroupReportPanel } from "@/teacher/components/TeacherGroupReportPanel";
import { BApiError } from "@/student/api/b-client";
import {
  teacherClassesApi,
  teacherKeys,
  type TeacherGroupAnalytics,
} from "@/teacher/api/teacher-client";
import { useTeacherPermissions } from "@/teacher/hooks/use-teacher-permissions";
import { tr } from "@/shared/i18n/tr";
import { useWorkspace } from "@/shared/lib/workspace";

const MEMBER_PALETTE = [
  "#0284c7",
  "#059669",
  "#7c3aed",
  "#d97706",
  "#e11d48",
  "#0d9488",
  "#4f46e5",
  "#ca8a04",
];

function buildAnalyticsFromTeacherSummary(
  projectId: string,
  projectName: string,
  summary: TeacherGroupAnalytics,
): ProjectContributionAnalytics {
  const members = summary.members.map((m, idx) => {
    const weightedTaskProgress =
      m.assigned_tasks > 0 ? Math.round((m.completed_tasks / m.assigned_tasks) * 100) : 0;
    return {
      userId: m.user_id,
      name: m.name,
      color: MEMBER_PALETTE[idx % MEMBER_PALETTE.length],
      formalShare: m.formal_share,
      taskCredit: m.task_credit,
      formalTasks: [],
      assignedCount: m.assigned_tasks,
      completedCount: m.completed_tasks,
      pendingVerificationCount: 0,
      inProgressCount: Math.max(0, m.assigned_tasks - m.completed_tasks),
      pendingSubmissionCount: 0,
      notStartedCount: 0,
      assignedWeight: m.assigned_tasks,
      weightedTaskProgress,
      assignedTasks: [],
      commits: m.commits,
      additions: m.additions,
      deletions: m.deletions,
      filesChanged: 0,
      pullRequests: m.pull_requests,
      githubLogin: null,
      lastCommitAt: null,
      collabTopics: m.feishu_insight_mentions,
      collabRecords: 0,
      collabScore: m.feishu_insight_mentions * 2,
      activityShare: m.activity_share,
    };
  });

  const totalFormalCredit = members.reduce((acc, m) => acc + m.taskCredit, 0);
  const formalParticipantCount = members.filter((m) => m.formalShare > 0).length;
  const activeContributorCount = members.filter(
    (m) => m.formalShare > 0 || m.commits > 0 || m.assignedCount > 0 || m.collabTopics > 0,
  ).length;

  const snapshot =
    summary.contribution_status !== "none" && summary.contribution_version !== null
      ? {
          id: `teacher-summary-${projectId}`,
          version: summary.contribution_version,
          status: summary.contribution_status,
          formula_version: "v1",
          calculated_at: "",
          stale: false,
          members: summary.members.map((m) => ({
            user_id: m.user_id,
            name: m.name,
            share: m.formal_share,
            task_credit: m.task_credit,
            tasks: [],
          })),
        }
      : null;

  return {
    projectId,
    projectName,
    snapshot,
    originSummary: null,
    members,
    tasks: [],
    taskStatusCounts: {
      completed: summary.task_status_counts.completed,
      pendingVerification: summary.task_status_counts.pending_verification,
      inProgress: summary.task_status_counts.in_progress,
      pendingSubmission: summary.task_status_counts.pending_submission,
      notStarted: summary.task_status_counts.not_started,
      total: summary.task_status_counts.total,
    },
    githubStats: null,
    feishuInsights: null,
    feishuCategoryCounts: summary.feishu_summary.category_counts,
    feishuTotalInsights: summary.feishu_summary.total_insights,
    feishuTotalMessages: 0,
    totalFormalCredit: Math.round(totalFormalCredit * 100) / 100,
    formalParticipantCount,
    activeContributorCount,
    totalCommits: summary.code_summary.total_commits,
    totalAdditions: summary.code_summary.total_additions,
    totalDeletions: summary.code_summary.total_deletions,
    totalPullRequests: summary.code_summary.total_prs,
    unmatchedCommits: 0,
    unmatchedLines: 0,
    canCalculate: true,
    canFreeze: true,
  };
}

const feishuCard =
  "min-w-0 rounded-[12px] border border-[var(--gp-border,#dee0e3)] bg-[var(--gp-surface,#ffffff)] p-5 shadow-[var(--gp-shadow-card)]";

const milestoneStatusLabels: Record<string, string> = {
  completed: "已完成",
  in_progress: "进行中",
  not_started: "未开始",
  overdue: "已逾期",
};

const riskLabels: Record<string, string> = {
  high: "高风险",
  medium: "中风险",
  low: "低风险",
};

export function TeacherGroupDetailApiPage({
  courseId,
  groupId,
}: {
  courseId: string;
  groupId: string;
}) {
  const qc = useQueryClient();
  const locale = useLocale();
  const tCode = useTranslations("codeDiscovery");
  const { userId } = useWorkspace();
  const perms = useTeacherPermissions(courseId);
  const [leaderFeedback, setLeaderFeedback] = useState<{
    tone: TeacherFeedbackTone;
    message: string;
  } | null>(null);

  const [contributionNotice, setContributionNotice] = useState<{
    tone: TeacherFeedbackTone;
    message: string;
  } | null>(null);

  const courseDetail = useQuery({
    queryKey: teacherKeys.classDetail(userId, courseId),
    queryFn: () => teacherClassesApi.detail(courseId),
    enabled: Boolean(courseId),
  });

  const detail = useQuery({
    queryKey: [...teacherKeys.group(userId, courseId, groupId), locale],
    queryFn: () => teacherClassesApi.groupDetail(courseId, groupId, locale),
    enabled: Boolean(courseId && groupId),
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  });

  const linkedProjectId = detail.data?.group.project?.id ?? null;

  const contributionQuery = useQuery({
    queryKey: ["teacher-group-contribution", userId, linkedProjectId],
    queryFn: () => fetchContributionAnalytics(linkedProjectId!, { teacherPrivacySafe: true }),
    enabled: Boolean(linkedProjectId),
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  });

  const teacherAnalyticsSummary = detail.data?.analytics ?? null;
  const linkedProjectName = detail.data?.group.project?.name ?? "";

  const analytics = useMemo<ProjectContributionAnalytics | null>(() => {
    const detailed = contributionQuery.data ?? null;
    if (detailed && teacherAnalyticsSummary) {
      const summaryMemberMap = new Map(
        teacherAnalyticsSummary.members.map((m) => [m.user_id, m]),
      );
      return {
        ...detailed,
        feishuCategoryCounts: teacherAnalyticsSummary.feishu_summary.category_counts,
        feishuTotalInsights: teacherAnalyticsSummary.feishu_summary.total_insights,
        feishuTotalMessages: 0,
        members: detailed.members.map((m) => {
          const sum = summaryMemberMap.get(m.userId);
          const mentions = sum ? Math.max(m.collabTopics, sum.feishu_insight_mentions) : m.collabTopics;
          return {
            ...m,
            collabTopics: mentions,
            collabRecords: 0,
            collabScore: Math.max(m.collabScore, mentions * 2),
          };
        }),
      };
    }
    if (detailed) {
      return {
        ...detailed,
        feishuTotalMessages: 0,
        members: detailed.members.map((m) => ({ ...m, collabRecords: 0 })),
      };
    }
    if (linkedProjectId && teacherAnalyticsSummary) {
      return buildAnalyticsFromTeacherSummary(
        linkedProjectId,
        linkedProjectName,
        teacherAnalyticsSummary,
      );
    }
    return null;
  }, [contributionQuery.data, linkedProjectId, linkedProjectName, teacherAnalyticsSummary]);

  const recalcContribution = useMutation({
    mutationFn: () =>
      contributionRequest(
        `/api/v1/projects/${encodeURIComponent(linkedProjectId!)}/contribution/calculate`,
        "POST",
      ),
    onMutate: () => {
      setContributionNotice({ tone: "loading", message: tr("正在重算贡献数据…") });
    },
    onSuccess: async () => {
      await Promise.all([contributionQuery.refetch(), detail.refetch()]);
      setContributionNotice({ tone: "success", message: tr("已同步最新成员贡献快照") });
    },
    onError: (err) => {
      setContributionNotice({ tone: "error", message: apiErrorText(err) });
    },
  });

  const setLeader = useMutation({
    mutationFn: (leaderUserId: string) =>
      teacherClassesApi.setLeader(courseId, groupId, {
        user_id: leaderUserId,
        expected_version: detail.data?.group.lock_version ?? 1,
      }),
    onMutate: () => {
      setLeaderFeedback({ tone: "loading", message: tr("保存中…") });
    },
    onSuccess: async () => {
      setLeaderFeedback({ tone: "success", message: tr("已更新队长") });
      await Promise.all([
        qc.invalidateQueries({ queryKey: teacherKeys.group(userId, courseId, groupId) }),
        qc.invalidateQueries({ queryKey: teacherKeys.plaza(userId, courseId) }),
        qc.invalidateQueries({ queryKey: ["b-teacher-roster", userId, courseId] }),
      ]);
    },
    onError: async (err) => {
      if (err instanceof BApiError && err.code === "VERSION_CONFLICT") {
        await qc.invalidateQueries({ queryKey: teacherKeys.group(userId, courseId, groupId) });
        setLeaderFeedback({
          tone: "error",
          message: tr("队伍数据刚被更新，已为您自动刷新最新状态，请重试。"),
        });
        return;
      }
      setLeaderFeedback({ tone: "error", message: errorText(err) });
    },
  });

  if (detail.isLoading) {
    return (
      <div role="status" className="min-w-0 max-w-full space-y-5">
        <span className="sr-only">{tr("正在加载…")}</span>
        <div className={cn(feishuCard, "h-36 animate-pulse")} />
        <div className={cn(feishuCard, "h-56 animate-pulse")} />
      </div>
    );
  }

  if (detail.error || !detail.data) {
    return (
      <div
        role="alert"
        className={cn(feishuCard, "flex flex-wrap items-center justify-between gap-3")}
      >
        <TeacherFeedbackPill tone="error" message={errorText(detail.error)} />
        <Button type="button" variant="outline" size="sm" onClick={() => void detail.refetch()}>
          重试
        </Button>
      </div>
    );
  }

  const data = detail.data;
  const group = data.group;
  const canManage = perms.loading ? (courseDetail.data?.can_manage ?? false) : perms.manageGroups;
  const snapshot = analytics?.snapshot ?? null;
  const hasFormalSnapshot = Boolean(snapshot && snapshot.members.length > 0);
  const totalInsightsCount =
    analytics?.feishuInsights?.items?.length ||
    analytics?.feishuTotalInsights ||
    Object.values(analytics?.feishuCategoryCounts ?? {}).reduce((a, b) => a + b, 0);
  const snapshotLabel = !snapshot
    ? tr("未生成正式快照")
    : snapshot.stale
      ? tr("待重算 (v{0})", { 0: snapshot.version })
      : snapshot.status === "frozen"
        ? tr("已冻结 (v{0})", { 0: snapshot.version })
        : tr("草稿 (v{0})", { 0: snapshot.version });
  const analyticsByUserId = new Map((analytics?.members ?? []).map((m) => [m.userId, m]));
  const isRefreshingSync = detail.isFetching || contributionQuery.isFetching;

  const handleManualSync = async () => {
    await Promise.all([
      detail.refetch(),
      linkedProjectId ? contributionQuery.refetch() : Promise.resolve(),
    ]);
  };

  const codeDiscoveredCount =
    group.project?.code_discovered_task_count ??
    group.progress.code_discovered_task_count ??
    group.code_discovered_task_count ??
    0;
  const plannedCount =
    group.project?.planned_task_count ??
    group.progress.planned_task_count ??
    group.planned_task_count ??
    0;
  const codeDiscoveredWeightShare =
    group.project?.code_discovered_weight_share ??
    group.progress.code_discovered_weight_share ??
    group.code_discovered_weight_share;
  const highExpansionWarning = Boolean(
    group.project?.high_expansion_warning ??
      group.progress.high_expansion_warning ??
      group.high_expansion_warning,
  );

  return (
    <div className="min-w-0 max-w-full space-y-5">
      <div className={cn(feishuCard, "gp-rainbow-ring space-y-4")}>
        <div className="flex min-w-0 max-w-full flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1.5">
            <Link
              href={`/teacher/courses/${courseId}/groups`}
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--gp-muted,#646a73)] hover:text-[var(--gp-ink,#1f2329)]"
            >
              <ArrowLeft size={13} />
              返回学生组队广场
            </Link>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="break-words text-lg font-bold text-[var(--gp-ink,#1f2329)]">
                {group.name}
              </h1>
              <span className="gp-tabular rounded-full bg-[var(--gp-surface-subtle,#f8f9fa)] px-2.5 py-0.5 text-xs font-medium text-[var(--gp-ink-soft,#4e5969)]">
                {tr("{0}/{1} 人", { 0: group.member_count, 1: group.max_group_size })}
              </span>
              {group.has_project && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#e8f0fe] px-2 py-0.5 text-xs font-medium text-[#1d4ed8]">
                  <ShieldCheck size={12} />
                  已立项
                </span>
              )}
              {group.roster_frozen && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">
                  <Lock size={12} />
                  名单已冻结
                </span>
              )}
              {codeDiscoveredCount > 0 && (
                <span
                  data-testid="teacher-group-origin-pill"
                  className="gp-tabular inline-flex items-center gap-1 rounded-full border border-violet-200/85 bg-violet-50/85 px-2.5 py-0.5 font-mono text-xs font-medium text-violet-800"
                >
                  <GitBranchPlus size={12} className="shrink-0 text-violet-600" aria-hidden="true" />
                  {codeDiscoveredWeightShare !== undefined
                    ? tCode("teacherOriginPillWithShare", {
                        planned: plannedCount,
                        discovered: codeDiscoveredCount,
                        share:
                          Math.round(
                            (codeDiscoveredWeightShare <= 1
                              ? codeDiscoveredWeightShare * 100
                              : codeDiscoveredWeightShare) * 10,
                          ) / 10,
                      })
                    : tCode("teacherOriginPill", {
                        planned: plannedCount,
                        discovered: codeDiscoveredCount,
                      })}
                </span>
              )}
              {codeDiscoveredCount > 0 && highExpansionWarning && (
                <span
                  data-testid="teacher-group-high-expansion-warning"
                  className="inline-flex items-center gap-1 rounded-full border border-amber-200/90 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-800"
                >
                  <AlertTriangle size={11} aria-hidden="true" />
                  {tCode("highExpansionWarning")}
                </span>
              )}
            </div>
            {group.direction && (
              <p className="text-xs text-[var(--gp-muted,#646a73)]">{group.direction}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              pill
              onClick={() => void handleManualSync()}
              disabled={isRefreshingSync}
            >
              <RefreshCw
                size={14}
                className={cn("shrink-0", isRefreshingSync && "animate-spin")}
                aria-hidden="true"
              />
              {tr("实时同步")}
            </Button>
            {group.project && (
              <Link
                href={group.project.href}
                data-variant="tonal"
                title={tr("进入项目：{0}", { 0: group.project.name })}
                className={cn(
                  buttonVariants({ variant: "tonal", size: "sm", pill: true }),
                  "min-w-0 max-w-full",
                )}
              >
                <FolderKanban size={15} className="shrink-0" />
                <span className="min-w-0 truncate">
                  {tr("进入项目：{0}", { 0: group.project.name })}
                </span>
              </Link>
            )}
          </div>
        </div>

        <GroupProgressBar progress={group.progress} large />

        {group.has_project && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-[#c7dafc] bg-[#e8f0fe]/60 px-4 py-2.5 text-xs text-[#1d4ed8]">
            <span>
              该队伍已关联立项项目，不能在组队广场直接将组员拖出队伍；如需移出成员请走成员变动流程。
            </span>
            <Link
              href={data.member_changes_href}
              className="shrink-0 font-semibold underline underline-offset-2"
            >
              前往成员变动页面
            </Link>
          </div>
        )}
      </div>

      {/* 小组实时贡献与工作情况（与学生端贡献与协作数据实时同步） */}
      <div
        data-testid="teacher-group-contribution-panel"
        className={cn(feishuCard, "gp-rainbow-ring space-y-4")}
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--gp-border-subtle,#ebedf0)] pb-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="flex items-center gap-2 text-base font-semibold text-[var(--gp-ink,#1f2329)]">
                <BarChart3 size={18} className="shrink-0 text-[var(--gp-action,#3370ff)]" aria-hidden="true" />
                <span>{tr("小组实时贡献与工作情况")}</span>
              </h2>
              {group.project && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#e8f0fe] px-2.5 py-0.5 text-[11px] font-semibold text-[#1d4ed8]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#246bfa]" aria-hidden="true" />
                  {tr("双端实时同步")}
                </span>
              )}
              {group.project && analytics && (
                <span
                  className={cn(
                    "rounded-full px-2.5 py-0.5 text-[11px] font-medium",
                    snapshot?.status === "frozen" && !snapshot.stale
                      ? "bg-[#ecfdf5] text-[#059669]"
                      : snapshot?.stale
                        ? "bg-amber-50 text-amber-700"
                        : "bg-slate-100 text-slate-600",
                  )}
                >
                  {snapshotLabel}
                </span>
              )}
            </div>
            <p className="text-xs text-[var(--gp-muted,#646a73)]">
              {tr("实时汇总学生端任务推进、正式成果验收权重、GitHub 代码提交与 AI 协作聚合指标（隐藏原始群聊，每 15 秒自动同步）。")}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {contributionNotice && (
              <TeacherFeedbackPill
                tone={contributionNotice.tone}
                message={contributionNotice.message}
                autoHideMs={3500}
                onDismiss={() => setContributionNotice(null)}
              />
            )}
            {group.project && analytics?.canCalculate && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                pill
                loading={recalcContribution.isPending}
                disabled={recalcContribution.isPending}
                onClick={() => recalcContribution.mutate()}
              >
                <Calculator size={13} aria-hidden="true" />
                {tr("重算正式贡献")}
              </Button>
            )}
            {group.project && (
              <Link
                href={`/projects/${encodeURIComponent(group.project.id)}/contribution`}
                data-variant="default"
                className={buttonVariants({ variant: "default", size: "sm", pill: true })}
              >
                {tr("完整贡献与结项报告")}
                <ArrowRight size={13} aria-hidden="true" />
              </Link>
            )}
          </div>
        </div>

        {!group.project ? (
          <div className="rounded-[12px] border border-dashed border-[#cfe0fc] bg-[#f8fbff] px-4 py-8 text-center text-xs text-[var(--gp-muted,#646a73)]">
            <p className="font-medium text-[var(--gp-ink,#1f2329)]">
              {tr("该小组尚未关联课程项目")}
            </p>
            <p className="mt-1">
              {tr("待组长在课程内创建立项项目，或将已有独立项目「移入课程」关联至本小组后，此处将实时同步展示全组贡献占比、任务进度、代码提交与讨论情况。")}
            </p>
          </div>
        ) : contributionQuery.isPending && !analytics ? (
          <div role="status" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <span className="sr-only">{tr("正在同步小组贡献数据…")}</span>
            {[0, 1, 2, 3, 4].map((idx) => (
              <div
                key={idx}
                className="h-20 animate-pulse rounded-[12px] border border-[#e6eefc] bg-[#f8faff]"
              />
            ))}
          </div>
        ) : contributionQuery.isError && !analytics ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-rose-200 bg-rose-50/60 px-4 py-3 text-xs text-rose-700"
          >
            <span>{apiErrorText(contributionQuery.error)}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              pill
              onClick={() => void contributionQuery.refetch()}
            >
              {tr("重试")}
            </Button>
          </div>
        ) : analytics ? (
          <div className="space-y-4">
            {/* 快捷工作台入口条 + 双端隐私隔离提示 */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href={`/projects/${encodeURIComponent(group.project.id)}/tasks`}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#dce6f7] bg-[#f8fbff] px-3 py-1 text-xs font-medium text-[#1d4ed8] transition hover:border-[#93c5fd] hover:bg-[#eff6ff]"
                >
                  <ListTree size={13} aria-hidden="true" />
                  {tr("任务看板与列表")}
                </Link>
                <Link
                  href={`/projects/${encodeURIComponent(group.project.id)}/evidence`}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#dce6f7] bg-[#f8fbff] px-3 py-1 text-xs font-medium text-[#1d4ed8] transition hover:border-[#93c5fd] hover:bg-[#eff6ff]"
                >
                  <FileCheck size={13} aria-hidden="true" />
                  {tr("正式证据中心")}
                </Link>
              </div>
              <span
                data-testid="teacher-privacy-isolation-badge"
                className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50/90 px-3 py-1 text-[11px] font-medium text-emerald-800"
              >
                <Lock size={12} aria-hidden="true" />
                {tr("双端隐私隔离：仅展示聚合指标，不含原始群聊内容")}
              </span>
            </div>

            {/* 5 维实时核心指标卡 */}
            <div className="gp-tabular grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
              <div className="rounded-[12px] border border-[#e6eefc] bg-[#f8fbff] p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--gp-muted,#646a73)]">
                  <Award size={14} className="text-[#246bfa]" aria-hidden="true" />
                  <span>{tr("正式成果积分")}</span>
                </div>
                <div className="mt-1.5 text-lg font-bold text-[var(--gp-ink,#1f2329)]">
                  {analytics.totalFormalCredit}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--gp-muted,#646a73)]">
                  {tr("{0}/{1} 人获正式权重", {
                    0: analytics.formalParticipantCount,
                    1: analytics.members.length,
                  })}
                </div>
              </div>

              <div className="rounded-[12px] border border-[#e6eefc] bg-[#f8fbff] p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--gp-muted,#646a73)]">
                  <CheckCircle2 size={14} className="text-[#059669]" aria-hidden="true" />
                  <span>{tr("任务完成进度")}</span>
                </div>
                <div className="mt-1.5 text-lg font-bold text-[var(--gp-ink,#1f2329)]">
                  {analytics.taskStatusCounts.completed} / {analytics.taskStatusCounts.total}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--gp-muted,#646a73)]">
                  {tr("进行中 {0} · 待验收 {1}", {
                    0: analytics.taskStatusCounts.inProgress,
                    1: analytics.taskStatusCounts.pendingVerification,
                  })}
                </div>
              </div>

              <div className="rounded-[12px] border border-[#e6eefc] bg-[#f8fbff] p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--gp-muted,#646a73)]">
                  <GitCommitHorizontal size={14} className="text-[#4f46e5]" aria-hidden="true" />
                  <span>{tr("代码仓库贡献")}</span>
                </div>
                <div className="mt-1.5 text-lg font-bold text-[var(--gp-ink,#1f2329)]">
                  {tr("{0} 次提交", { 0: analytics.totalCommits })}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--gp-muted,#646a73)]">
                  <span className="font-semibold text-[#059669]">+{analytics.totalAdditions}</span>
                  {" / "}
                  <span className="font-semibold text-rose-500">-{analytics.totalDeletions}</span>
                  {` · PR ${analytics.totalPullRequests}`}
                </div>
              </div>

              <div className="rounded-[12px] border border-[#e6eefc] bg-[#f8fbff] p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--gp-muted,#646a73)]">
                  <Sparkles size={14} className="text-[#0284c7]" aria-hidden="true" />
                  <span>{tr("AI 协作结论")}</span>
                </div>
                <div className="mt-1.5 text-lg font-bold text-[var(--gp-ink,#1f2329)]">
                  {tr("{0} 项结论", { 0: totalInsightsCount })}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--gp-muted,#646a73)]">
                  {tr("仅聚合分类统计 · 隐藏原始聊天")}
                </div>
              </div>

              <div className="rounded-[12px] border border-[#e6eefc] bg-[#f8fbff] p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--gp-muted,#646a73)]">
                  <Users size={14} className="text-[#246bfa]" aria-hidden="true" />
                  <span>{tr("活跃贡献人数")}</span>
                </div>
                <div className="mt-1.5 text-lg font-bold text-[var(--gp-ink,#1f2329)]">
                  {analytics.activeContributorCount} / {analytics.members.length}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--gp-muted,#646a73)]">
                  {tr("已有任务、提交或协作记录")}
                </div>
              </div>
            </div>

            {/* 团队全员贡献占比分布条 */}
            {analytics.members.length > 0 && (
              <ContributionDistributionBar
                members={analytics.members}
                hasFormalSnapshot={hasFormalSnapshot}
              />
            )}

            {/* 5 维成员对比图 + 项目交付环形图 & 代码净增删 & AI 结论分类分布 */}
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              <MemberComparisonChart members={analytics.members} />
              <ProjectStatusDonutPanel analytics={analytics} privacySafe />
            </div>

            {/* 成员 5 维实时贡献与工作明细 */}
            {analytics.members.length > 0 && (
              <div className="space-y-2.5">
                <h3 className="text-sm font-semibold text-[var(--gp-ink,#1f2329)]">
                  {tr("成员实时贡献与工作明细")}
                </h3>

                {/* 移动端卡片视图 */}
                <div className="space-y-2.5 md:hidden">
                  {analytics.members.map((m) => {
                    const groupMember = data.members.find((gm) => gm.id === m.userId);
                    const isLeaderRow = groupMember?.role === "leader" || group.leader_id === m.userId;
                    return (
                      <div
                        key={m.userId}
                        className="space-y-2 rounded-[10px] border border-[#e6eefc] bg-white p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className="h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: m.color }}
                              aria-hidden="true"
                            />
                            <span className="truncate text-sm font-semibold text-[var(--gp-ink,#1f2329)]">
                              {m.name}
                            </span>
                            {isLeaderRow && (
                              <Crown size={13} className="shrink-0 text-amber-500" aria-hidden="true" />
                            )}
                          </div>
                          <Link
                            href={`/projects/${encodeURIComponent(group.project!.id)}/contribution/${encodeURIComponent(m.userId)}`}
                            className="gp-link shrink-0 text-xs font-medium"
                          >
                            {tr("贡献详情 →")}
                          </Link>
                        </div>
                        <ProgressBar
                          value={hasFormalSnapshot ? m.formalShare : m.activityShare}
                          color={m.color}
                        />
                        <div className="gp-tabular grid grid-cols-2 gap-2 text-xs text-[var(--gp-ink-soft,#4e5969)]">
                          <span>
                            {tr("正式权重")} <strong className="text-[#1d4ed8]">{m.formalShare.toFixed(1)}%</strong>
                          </span>
                          <span>
                            {tr("综合活跃")} <strong>{m.activityShare.toFixed(1)}%</strong>
                          </span>
                          <span>
                            {tr("任务完成")} <strong>{m.completedCount}/{m.assignedCount}</strong> ({m.weightedTaskProgress}%)
                          </span>
                          <span>
                            GitHub <strong>{m.commits}</strong> (+{m.additions}/-{m.deletions})
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* 桌面端对比表 */}
                <div className="hidden overflow-x-auto rounded-[12px] border border-[#e6eefc] md:block">
                  <table className="w-full border-collapse text-left text-xs">
                    <caption className="sr-only">{tr("成员实时贡献与工作明细")}</caption>
                    <thead>
                      <tr className="border-b border-[#e6eefc] bg-[#f8fbff] font-semibold text-[var(--gp-muted,#646a73)]">
                        <th className="whitespace-nowrap px-3.5 py-2.5">{tr("小组成员")}</th>
                        <th className="whitespace-nowrap px-3.5 py-2.5">{tr("正式验收权重")}</th>
                        <th className="whitespace-nowrap px-3.5 py-2.5">{tr("综合活跃参考")}</th>
                        <th className="whitespace-nowrap px-3.5 py-2.5">{tr("负责任务进度")}</th>
                        <th className="whitespace-nowrap px-3.5 py-2.5">{tr("代码提交 (GitHub)")}</th>
                        <th className="whitespace-nowrap px-3.5 py-2.5">{tr("AI 协作提及")}</th>
                        <th className="whitespace-nowrap px-3.5 py-2.5 text-right">{tr("详情")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#eef3fb] bg-white">
                      {analytics.members.map((m) => {
                        const groupMember = data.members.find((gm) => gm.id === m.userId);
                        const isLeaderRow = groupMember?.role === "leader" || group.leader_id === m.userId;
                        return (
                          <tr key={m.userId} className="transition-colors hover:bg-[#f8fbff]/80">
                            <td className="px-3.5 py-2.5 font-semibold text-[var(--gp-ink,#1f2329)]">
                              <div className="flex items-center gap-2">
                                <span
                                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                                  style={{ backgroundColor: m.color }}
                                  aria-hidden="true"
                                />
                                <span>{m.name}</span>
                                {isLeaderRow && (
                                  <span title={tr("队长")} className="inline-flex items-center">
                                    <Crown
                                      size={13}
                                      className="shrink-0 fill-amber-400/30 text-amber-500"
                                      aria-hidden="true"
                                    />
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="gp-tabular px-3.5 py-2.5">
                              <div className="flex items-center gap-2">
                                <span className="w-12 font-bold text-[#1d4ed8]">
                                  {m.formalShare.toFixed(1)}%
                                </span>
                                <div className="w-20">
                                  <ProgressBar value={m.formalShare} color={m.color} />
                                </div>
                              </div>
                            </td>
                            <td className="gp-tabular px-3.5 py-2.5 font-semibold text-[var(--gp-ink,#1f2329)]">
                              {m.activityShare.toFixed(1)}%
                            </td>
                            <td className="gp-tabular px-3.5 py-2.5 text-[var(--gp-ink-soft,#4e5969)]">
                              <span className="font-semibold text-[#059669]">
                                {m.completedCount}/{m.assignedCount}
                              </span>
                              {` · ${m.weightedTaskProgress}%`}
                            </td>
                            <td className="gp-tabular px-3.5 py-2.5 text-[var(--gp-ink-soft,#4e5969)]">
                              <span className="font-semibold text-[var(--gp-ink,#1f2329)]">
                                {tr("{0} 次", { 0: m.commits })}
                              </span>
                              {" · "}
                              <span className="text-[#059669]">+{m.additions}</span>
                              {" / "}
                              <span className="text-rose-500">-{m.deletions}</span>
                            </td>
                            <td className="gp-tabular px-3.5 py-2.5 text-[var(--gp-ink-soft,#4e5969)]">
                              {tr("{0} 项结论", {
                                0: m.collabTopics,
                              })}
                            </td>
                            <td className="whitespace-nowrap px-3.5 py-2.5 text-right">
                              <Link
                                href={`/projects/${encodeURIComponent(group.project!.id)}/contribution/${encodeURIComponent(m.userId)}`}
                                className="gp-link font-medium"
                              >
                                {tr("查看明细 →")}
                              </Link>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        ) : null}
      </div>

      {group.project && (
        <TeacherGroupReportPanel
          projectId={group.project.id}
          projectName={group.project.name}
          reportPreview={data.report_preview}
        />
      )}

      <div className={cn(feishuCard, "space-y-4")}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--gp-border-subtle,#ebedf0)] pb-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-[var(--gp-ink,#1f2329)]">队伍成员信息</h2>
            <p className="text-xs text-[var(--gp-muted,#646a73)]">
              查看队伍内每位学生的详细信息，或指定新的队长。
            </p>
          </div>
          {leaderFeedback && (
            <TeacherFeedbackPill
              tone={leaderFeedback.tone}
              message={leaderFeedback.message}
              autoHideMs={3500}
              onDismiss={() => setLeaderFeedback(null)}
            />
          )}
        </div>

        {data.members.length === 0 ? (
          <div className="rounded-[10px] border border-dashed border-[var(--gp-border,#dee0e3)] py-8 text-center text-xs text-[var(--gp-muted,#646a73)]">
            当前队伍暂无成员
          </div>
        ) : (
          <>
            <div className="space-y-2.5 md:hidden">
              {data.members.map((member) => {
                const initial = (member.name || member.student_number || "生").slice(0, 1);
                const isRowLoading = setLeader.isPending && setLeader.variables === member.id;
                return (
                  <div
                    key={member.id}
                    className="space-y-2.5 rounded-[10px] border border-[var(--gp-border,#dee0e3)] bg-[var(--gp-surface-subtle,#f8f9fa)]/50 p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#e8f0fe] text-xs font-bold text-[#1d4ed8]">
                          {initial}
                        </span>
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium text-[var(--gp-ink,#1f2329)]">
                            {member.name || "未命名学生"}
                          </div>
                          <div className="gp-tabular truncate text-xs text-[var(--gp-muted,#646a73)]">
                            {member.student_number || "无学号"}
                          </div>
                        </div>
                      </div>
                      {member.role === "leader" ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
                          <Crown size={11} />
                          队长
                        </span>
                      ) : (
                        <span className="shrink-0 rounded-full bg-[var(--gp-surface-hover,#eff0f1)] px-2 py-0.5 text-xs text-[var(--gp-ink-soft,#4e5969)]">
                          队员
                        </span>
                      )}
                    </div>

                    <div className="gp-tabular flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--gp-muted,#646a73)]">
                      <span className="truncate">{member.email || "未公开"}</span>
                      <span>{dateTime(member.joined_at)}</span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--gp-border-subtle,#ebedf0)] pt-2">
                      <span className="gp-tabular text-xs text-[var(--gp-ink-soft,#4e5969)]">
                        {tr("未完任务数")}: {member.open_task_count}
                      </span>
                      {canManage && !group.roster_frozen && member.role !== "leader" && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          pill
                          loading={isRowLoading}
                          preserveWidth
                          disabled={setLeader.isPending}
                          onClick={() => setLeader.mutate(member.id)}
                        >
                          设为队长
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="hidden overflow-x-auto md:block">
              <table className="w-full border-collapse text-left text-sm">
                <caption className="sr-only">队伍成员列表</caption>
                <thead>
                  <tr className="border-b border-[var(--gp-border,#dee0e3)] text-xs font-semibold text-[var(--gp-muted,#646a73)]">
                    <th className="whitespace-nowrap py-2.5 pr-4">学生姓名</th>
                    <th className="whitespace-nowrap px-4 py-2.5">学号</th>
                    <th className="whitespace-nowrap px-4 py-2.5">邮箱</th>
                    <th className="whitespace-nowrap px-4 py-2.5">队内角色</th>
                    <th className="whitespace-nowrap px-4 py-2.5">{tr("实时贡献占比")}</th>
                    <th className="whitespace-nowrap px-4 py-2.5">未完任务数</th>
                    <th className="whitespace-nowrap px-4 py-2.5">入队时间</th>
                    {canManage && !group.roster_frozen && (
                      <th className="whitespace-nowrap py-2.5 pl-4 text-right">操作</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--gp-border-subtle,#ebedf0)]">
                  {data.members.map((member) => {
                    const initial = (member.name || member.student_number || "生").slice(0, 1);
                    const isRowLoading = setLeader.isPending && setLeader.variables === member.id;
                    const memberAnalytics = analyticsByUserId.get(member.id);
                    const displayShare = memberAnalytics
                      ? `${(hasFormalSnapshot ? memberAnalytics.formalShare : memberAnalytics.activityShare).toFixed(1)}%`
                      : "—";
                    return (
                      <tr
                        key={member.id}
                        className="transition-colors hover:bg-[var(--gp-surface-subtle,#f8f9fa)]"
                      >
                        <td className="py-3 pr-4 font-medium text-[var(--gp-ink,#1f2329)]">
                          <div className="flex items-center gap-2.5">
                            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#e8f0fe] text-xs font-bold text-[#1d4ed8]">
                              {initial}
                            </span>
                            <span>{member.name || "未命名学生"}</span>
                          </div>
                        </td>
                        <td className="gp-tabular whitespace-nowrap px-4 py-3 text-xs text-[var(--gp-ink-soft,#4e5969)]">
                          {member.student_number || "无学号"}
                        </td>
                        <td className="px-4 py-3 text-xs text-[var(--gp-ink-soft,#4e5969)]">
                          {member.email || "未公开"}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-xs">
                          {member.role === "leader" ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-800">
                              <Crown size={11} />
                              队长
                            </span>
                          ) : (
                            <span className="rounded-full bg-[var(--gp-surface-hover,#eff0f1)] px-2 py-0.5 text-[var(--gp-ink-soft,#4e5969)]">
                              队员
                            </span>
                          )}
                        </td>
                        <td className="gp-tabular whitespace-nowrap px-4 py-3 text-xs font-semibold text-[#1d4ed8]">
                          {displayShare}
                        </td>
                        <td className="gp-tabular whitespace-nowrap px-4 py-3 text-xs text-[var(--gp-ink-soft,#4e5969)]">
                          {member.open_task_count}
                        </td>
                        <td className="gp-tabular whitespace-nowrap px-4 py-3 text-xs text-[var(--gp-ink-soft,#4e5969)]">
                          {dateTime(member.joined_at)}
                        </td>
                        {canManage && !group.roster_frozen && (
                          <td className="whitespace-nowrap py-3 pl-4 text-right">
                            {member.role !== "leader" && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                pill
                                loading={isRowLoading}
                                preserveWidth
                                disabled={setLeader.isPending}
                                onClick={() => setLeader.mutate(member.id)}
                              >
                                设为队长
                              </Button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      <div className={cn(feishuCard, "space-y-4")}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--gp-border-subtle,#ebedf0)] pb-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-[var(--gp-ink,#1f2329)]">
              队伍里程碑进度
            </h2>
            <p className="text-xs text-[var(--gp-muted,#646a73)]">
              展示该队伍关联项目的所有里程碑、任务完成度与风险提示。
            </p>
          </div>
          {group.project && (
            <Link
              href={`/projects/${group.project.id}/milestones`}
              className="gp-link inline-flex items-center gap-1 text-xs font-semibold"
            >
              前往项目里程碑列表
              <ArrowRight size={13} />
            </Link>
          )}
        </div>

        {!group.project ? (
          <div className="rounded-[10px] border border-dashed border-[var(--gp-border,#dee0e3)] py-10 text-center text-xs text-[var(--gp-muted,#646a73)]">
            该队伍尚未创建立项项目，立项并添加里程碑后将在此展示进度详情。
          </div>
        ) : data.milestones.length === 0 ? (
          <div className="rounded-[10px] border border-dashed border-[var(--gp-border,#dee0e3)] py-10 text-center text-xs text-[var(--gp-muted,#646a73)]">
            该项目暂未设置里程碑。
          </div>
        ) : (
          <div className="space-y-3">
            {data.milestones.map((ms) => {
              const pct = ms.progress_percent ?? 0;
              const riskLevel = ms.risk?.level ?? null;
              return (
                <div
                  key={ms.id}
                  data-testid={`group-milestone-${ms.id}`}
                  className="rounded-[12px] border border-[var(--gp-border,#dee0e3)] bg-[var(--gp-surface,#ffffff)] p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={ms.href}
                          className="text-sm font-semibold text-[var(--gp-ink,#1f2329)] hover:text-[var(--gp-action,#3370ff)]"
                        >
                          {ms.title}
                        </Link>
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 text-xs font-medium",
                            ms.status === "completed"
                              ? "bg-[#ecfdf5] text-[#008a5c]"
                              : ms.overdue
                                ? "bg-[#fef2f2] text-[#d93025]"
                                : "bg-[#e8f0fe] text-[#1d4ed8]",
                          )}
                        >
                          {milestoneStatusLabels[ms.status]
                            ? tr(milestoneStatusLabels[ms.status])
                            : ms.status}
                        </span>
                        {ms.overdue && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-[#fef2f2] px-2 py-0.5 text-xs font-medium text-[#d93025]">
                            <AlertTriangle size={11} />
                            已逾期
                          </span>
                        )}
                        {riskLevel && (
                          <span
                            className={cn(
                              "rounded-full px-2 py-0.5 text-xs font-medium",
                              riskLevel === "high"
                                ? "bg-[#fef2f2] text-[#d93025]"
                                : riskLevel === "medium"
                                  ? "bg-amber-100 text-amber-800"
                                  : "bg-[var(--gp-surface-hover,#eff0f1)] text-[var(--gp-ink-soft,#4e5969)]",
                            )}
                          >
                            {riskLabels[riskLevel] ? tr(riskLabels[riskLevel]) : riskLevel}
                          </span>
                        )}
                      </div>
                      {ms.description && (
                        <p className="text-xs text-[var(--gp-muted,#646a73)]">{ms.description}</p>
                      )}
                    </div>

                    <Link
                      href={ms.href}
                      data-variant="outline"
                      className={buttonVariants({ variant: "outline", size: "sm", pill: true })}
                    >
                      查看里程碑详情
                      <ArrowRight size={13} />
                    </Link>
                  </div>

                  <div className="mt-3 space-y-1.5">
                    <div className="gp-tabular flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--gp-ink-soft,#4e5969)]">
                      <span>
                        {tr("关联任务：{0}/{1} 已完成", {
                          0: ms.completed_task_count,
                          1: ms.task_count,
                        })}
                      </span>
                      <span>{tr("截止时间：{0}", { 0: dateTime(ms.deadline) })}</span>
                    </div>
                    <div
                      className="h-2 w-full overflow-hidden rounded-full bg-[var(--gp-surface-hover,#eff0f1)]"
                      role="progressbar"
                      aria-valuenow={pct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <div
                        className="h-full rounded-full bg-[var(--gp-action,#3370ff)] transition-all"
                        style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
