"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocale } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { EmptyState, PageHeader, Panel } from "@/shared/components/common";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/shared/components/ui/sheet";
import { ApiError, authClient } from "@/shared/auth/auth-client";
import {
  cIdentityClient,
  type IdentityAdminPage,
  type IdentityAdminUser,
  type IdentityTeacherApplication,
  type TeacherApplicationStatus,
} from "@/admin/api/c-identity-client";
import { useWorkspace } from "@/shared/lib/workspace";
import { formatDate } from "@/shared/lib/utils";
import styles from "@/admin/components/governance.module.css";
import { useUrlQuery } from "@/shared/lib/use-url-query";
import { tr } from "@/shared/i18n/tr";

const control = "rounded border border-slate-300 px-3 py-2 text-sm disabled:opacity-50";
const buttonControl = `${control} ${styles.button}`;
const inputControl = `${control} ${styles.input}`;
const applicationStatuses = { pending: "待审核", approved: "已通过", rejected: "已拒绝", all: "全部状态" } as const;
const roleLabels = { student: "学生", teacher: "教师", ta: "助教", admin: "管理员", leader: "组长" } as const;
const accountStatusLabels = { enabled: "可用", disabled: "已停用" } as const;
const STAFF_ROLES = ["teacher", "ta", "admin"] as const;
type StaffRole = (typeof STAFF_ROLES)[number];
type TeacherTab = "accounts" | "reviews";
const STAFF_ROLE_SET = new Set<string>(STAFF_ROLES);
const REVIEW_STATUS_SET = new Set<string>(Object.keys(applicationStatuses));
const ACCOUNT_STATUS_SET = new Set<string>(Object.keys(accountStatusLabels));
const STAFF_PAGE_SIZE = 10;
const MAX_STAFF_PAGES_PER_ROLE = 20;

function normalizedPage(value: string | null) {
  const page = Number(value ?? 1);
  return Number.isSafeInteger(page) && page > 0 && page <= 1_000_000 ? page : 1;
}

function teacherStatus(value: string | null): TeacherApplicationStatus {
  return value && Object.hasOwn(applicationStatuses, value) ? (value as TeacherApplicationStatus) : "pending";
}

function resolveTeacherTab(query: URLSearchParams): TeacherTab {
  const explicit = query.get("tab");
  if (explicit === "reviews") return "reviews";
  if (explicit === "accounts") return "accounts";
  const statusParam = query.get("status");
  if (statusParam && REVIEW_STATUS_SET.has(statusParam)) return "reviews";
  return "accounts";
}

function normalizedStaffRole(value: string | null): StaffRole | "" {
  return value && STAFF_ROLE_SET.has(value) ? (value as StaffRole) : "";
}

function normalizedAccountStatus(value: string | null): "enabled" | "disabled" | "" {
  return value && ACCOUNT_STATUS_SET.has(value) ? (value as "enabled" | "disabled") : "";
}

function roleLabel(value: string) {
  return roleLabels[value as keyof typeof roleLabels] ?? value;
}

function accountStatusLabel(value: string) {
  return accountStatusLabels[value as keyof typeof accountStatusLabels] ?? value;
}

function emailStatusLabel(verified: boolean) {
  return verified ? "已验证" : "待验证";
}

function isIdentityUser(row: IdentityAdminUser | IdentityTeacherApplication): row is IdentityAdminUser {
  return "roles" in row;
}

function userSubtitle(user: IdentityAdminUser, isStudentView: boolean): string {
  if (isStudentView || user.roles.includes("student")) {
    return user.studentId || tr("未填写学号");
  }
  const handle = user.schoolEmail?.split("@")[0]?.trim();
  if (handle) return `@${handle}`;
  const primaryRole = user.roles[0];
  return primaryRole ? tr(roleLabel(primaryRole)) : tr("未分配");
}

async function fetchAllStaffUsers(
  baseFilters: URLSearchParams,
  page: number,
): Promise<IdentityAdminPage<IdentityAdminUser>> {
  const fetchRole = async (role: StaffRole): Promise<IdentityAdminUser[]> => {
    const firstParams = new URLSearchParams(baseFilters);
    firstParams.set("role", role);
    firstParams.set("page", "1");
    const first = await cIdentityClient.users(firstParams);
    const pageSize = first.pageSize > 0 ? first.pageSize : STAFF_PAGE_SIZE;
    const totalPages = Math.min(Math.ceil(first.total / pageSize), MAX_STAFF_PAGES_PER_ROLE);
    if (totalPages <= 1) return first.items;
    const rest = await Promise.all(
      Array.from({ length: totalPages - 1 }, (_, index) => {
        const params = new URLSearchParams(baseFilters);
        params.set("role", role);
        params.set("page", String(index + 2));
        return cIdentityClient.users(params);
      }),
    );
    return [first, ...rest].flatMap((pageData) => pageData.items);
  };

  const groups = await Promise.all(STAFF_ROLES.map(fetchRole));
  const deduped = new Map<string, IdentityAdminUser>();
  for (const list of groups) {
    for (const user of list) {
      if (!deduped.has(user.id)) deduped.set(user.id, user);
    }
  }
  const all = Array.from(deduped.values());
  const start = (page - 1) * STAFF_PAGE_SIZE;
  return {
    items: all.slice(start, start + STAFF_PAGE_SIZE),
    total: all.length,
    page,
    pageSize: STAFF_PAGE_SIZE,
  };
}

function message(error: unknown, context: "action" | "read" | "form" = "action") {
  let text = "暂不能确认操作结果，请检查输入并刷新核对后重试。";
  let retryAfter: number | null = null;
  let requestId: string | null = null;
  if (error instanceof ApiError) {
    requestId = error.requestId;
    retryAfter = error.retryAfterSeconds;
    if (error.status === 409) text = "记录已变化，请刷新后重新确认；刚才的输入已保留。";
    else if ([401, 403].includes(error.status)) text = "登录已失效或没有管理权限，请重新登录后再试。";
    else if (context === "read" && (error.status === 0 || error.code === "NETWORK_ERROR")) text = "网络连接失败，暂时无法读取用户目录，请检查网络后重试。";
    else if (context === "read" && [500, 502, 503, 504].includes(error.status)) text = "身份服务暂时不可用，请稍后重试。";
    else if (context === "form" && error.status === 422) text = "提交内容未通过校验，请检查标记字段后重试。";
  }
  let out = tr(text);
  if (retryAfter && retryAfter > 0) out += tr("（建议 {0} 秒后重试）", { 0: retryAfter });
  if (requestId) out += tr("（请求编号：{0}）", { 0: requestId });
  return out;
}

function recordVersion(row: IdentityAdminUser | IdentityTeacherApplication) {
  return "version" in row ? row.version : row.applicationVersion;
}

export function IdentityAdminApiPage({ teachers = false }: { teachers?: boolean }) {
  const { userId } = useWorkspace();
  const { query } = useUrlQuery();
  const teacherTab: TeacherTab = teachers ? resolveTeacherTab(query) : "accounts";
  const isReviews = teachers && teacherTab === "reviews";
  // Only teacher review history's actual filter/page changes reset its selection.
  const scope = isReviews
    ? `reviews:${teacherStatus(query.get("status"))}:${normalizedPage(query.get("page"))}`
    : teachers
      ? "staff-directory"
      : "student-directory";
  return (
    <IdentityAdminContent
      key={`${userId}:${teachers}:${scope}`}
      teachers={teachers}
      teacherTab={teacherTab}
      userId={userId}
    />
  );
}

function IdentityAdminContent({
  teachers,
  teacherTab,
  userId,
}: {
  teachers: boolean;
  teacherTab: TeacherTab;
  userId: string;
}) {
  const locale = useLocale();
  const [accessBlocked, setAccessBlocked] = useState(false);
  const { query, updateQuery } = useUrlQuery();
  const isStudentView = !teachers;
  const isReviewsMode = teachers && teacherTab === "reviews";
  const isDirectoryMode = !isReviewsMode;
  const page = normalizedPage(query.get("page"));
  const applicationStatus = teacherStatus(query.get("status"));
  const staffRole = teachers ? normalizedStaffRole(query.get("role")) : "";
  const accountStatus = isDirectoryMode ? normalizedAccountStatus(query.get("status")) : "";

  const baseDirectoryFilters = new URLSearchParams();
  if (isDirectoryMode) {
    if (query.get("q")) baseDirectoryFilters.set("q", query.get("q")!);
    if (query.get("college")) baseDirectoryFilters.set("college", query.get("college")!);
    if (accountStatus) baseDirectoryFilters.set("status", accountStatus);
  }

  const queryParams = new URLSearchParams(baseDirectoryFilters);
  queryParams.set("page", String(page));
  if (isReviewsMode) {
    queryParams.set("status", applicationStatus);
  } else if (isStudentView) {
    queryParams.set("role", "student");
  } else if (staffRole) {
    queryParams.set("role", staffRole);
  } else {
    queryParams.set("role", "all-staff");
  }

  const result = useQuery<IdentityAdminPage<IdentityAdminUser | IdentityTeacherApplication>>({
    queryKey: ["c-identity-admin", userId, teachers, teacherTab, queryParams.toString()],
    queryFn: () => {
      if (isReviewsMode) return cIdentityClient.applications(page, applicationStatus);
      if (isStudentView) return cIdentityClient.users(queryParams);
      if (staffRole) return cIdentityClient.users(queryParams);
      return fetchAllStaffUsers(baseDirectoryFilters, page);
    },
    enabled: !accessBlocked,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const pendingReviewsQuery = useQuery<IdentityAdminPage<IdentityTeacherApplication>>({
    queryKey: ["c-identity-admin-pending-count", userId],
    queryFn: () => cIdentityClient.applications(1, "pending"),
    enabled: teachers && !accessBlocked && !(isReviewsMode && applicationStatus === "pending"),
    staleTime: 30_000,
    gcTime: 60_000,
    retry: false,
  });

  const data = !accessBlocked ? result.data : undefined;
  const pendingReviewCount =
    isReviewsMode && applicationStatus === "pending" && data
      ? data.total
      : (pendingReviewsQuery.data?.total ?? 0);

  const [selectedIdState, setSelectedIdState] = useState<string | null>(null);
  const [acknowledgedVersion, setAcknowledgedVersion] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [feedback, setFeedback] = useState("");
  const [createFieldErrors, setCreateFieldErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [creating, setCreating] = useState(false);
  const [conflict, setConflict] = useState(false);
  const locked = useRef(false);
  const selectedTriggerRef = useRef<HTMLButtonElement | null>(null);

  // Directory selection is URL-replayable; teacher review history keeps its existing local selection.
  const selectedId = isReviewsMode ? selectedIdState : query.get("user");
  // Display fresh details, but require an explicit refresh before accepting a changed version.
  const selected = data?.items.find((row) => row.id === selectedId);
  const selectionChanged = Boolean(selected && recordVersion(selected) !== acknowledgedVersion);

  useEffect(() => {
    if (!accessBlocked && result.error instanceof ApiError && [401, 403].includes(result.error.status)) {
      setAccessBlocked(true);
      if (isReviewsMode) setSelectedIdState(null);
      else if (query.get("user")) updateQuery({ user: null });
      setAcknowledgedVersion(null);
      setReason("");
      setConflict(false);
      setFeedback("");
    }
  }, [accessBlocked, result.error, isReviewsMode, query, updateQuery]);

  useEffect(() => {
    if (!result.isError || !selectedId || (result.error instanceof ApiError && [401, 403].includes(result.error.status))) return;
    if (isReviewsMode) setSelectedIdState(null);
    else updateQuery({ user: null });
    setAcknowledgedVersion(null);
    setReason("");
    setConflict(false);
    setFeedback("");
  }, [result.error, result.isError, selectedId, isReviewsMode, updateQuery]);

  useEffect(() => {
    if (isDirectoryMode && data && selectedId && !selected) {
      updateQuery({ user: null });
      setAcknowledgedVersion(null);
      setReason("");
      setConflict(false);
      setFeedback("这条记录不在当前结果中，请调整筛选后重试。");
    }
  }, [data, selected, selectedId, isDirectoryMode, updateQuery]);

  useEffect(() => {
    if (selected && acknowledgedVersion === null) setAcknowledgedVersion(recordVersion(selected));
  }, [selected, acknowledgedVersion]);

  useEffect(() => {
    if (selected && "applicationVersion" in selected && selected.status !== "pending" && reason) {
      setReason("");
      setConflict(false);
    }
  }, [selected, reason]);

  function clearSelection() {
    if (isReviewsMode) setSelectedIdState(null);
    else updateQuery({ user: null });
    setAcknowledgedVersion(null);
    setReason("");
    setConflict(false);
  }

  function selectRow(row: IdentityAdminUser | IdentityTeacherApplication, trigger?: HTMLButtonElement | null) {
    if (isDirectoryMode && trigger) selectedTriggerRef.current = trigger;
    if (selectedId !== row.id) setReason("");
    if (isReviewsMode) setSelectedIdState(row.id);
    else updateQuery({ user: row.id });
    setAcknowledgedVersion(recordVersion(row));
    setConflict(false);
    setFeedback("");
  }

  function closeDetail() {
    clearSelection();
    const trigger = selectedTriggerRef.current;
    selectedTriggerRef.current = null;
    window.requestAnimationFrame(() => trigger?.focus());
  }

  function switchTeacherTab(nextTab: TeacherTab) {
    if (nextTab === teacherTab) return;
    setCreating(false);
    setCreateFieldErrors({});
    setFeedback("");
    updateQuery({
      tab: nextTab === "reviews" ? "reviews" : null,
      status: null,
      role: null,
      q: null,
      college: null,
      page: null,
      user: null,
    });
  }

  const currentPageUsers = isDirectoryMode && data ? data.items.filter(isIdentityUser) : [];
  const enabledOnPage = currentPageUsers.filter((row) => row.status === "enabled").length;
  const disabledOnPage = currentPageUsers.filter((row) => row.status === "disabled").length;
  const unverifiedOnPage = currentPageUsers.filter((row) => !row.schoolEmailVerified).length;

  const activeFilters = isDirectoryMode
    ? ([
        ["q", "搜索", query.get("q")],
        ["college", "学院", query.get("college")],
        ...(teachers ? ([["role", "角色", staffRole ? roleLabel(staffRole) : null]] as const) : []),
        ["status", "状态", accountStatus ? accountStatusLabel(accountStatus) : null],
      ] as const).filter(([, , value]) => value)
    : [];

  const createFields = isStudentView
    ? ([
        ["name", "姓名", 120],
        ["username", "用户名", 80],
        ["schoolEmail", "学校邮箱", 255],
        ["studentId", "学号（选填）", 80],
        ["college", "学院（选填）", 160],
      ] as const)
    : ([
        ["name", "姓名", 120],
        ["username", "用户名", 80],
        ["schoolEmail", "学校邮箱", 255],
        ["college", "学院（选填）", 160],
      ] as const);

  async function createAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || locked.current) return;
    const form = new FormData(event.currentTarget);
    const value = (key: string) => String(form.get(key) ?? "").trim();
    const teacher = !isStudentView;
    locked.current = true;
    setPending(true);
    setFeedback("");
    setCreateFieldErrors({});
    try {
      await cIdentityClient.create(
        {
          identity: teacher ? "teacher" : "student",
          submitForReview: teacher || undefined,
          name: value("name"),
          username: value("username"),
          schoolEmail: value("schoolEmail"),
          studentId: teacher ? undefined : value("studentId") || undefined,
          college: value("college") || undefined,
        },
        userId,
      );
      setCreating(false);
      setCreateFieldErrors({});
      setFeedback(
        teacher
          ? "账号已创建，教师申请已提交审核。审核通过后获得教师权限。"
          : "账号已创建。本人可用学校邮箱通过“忘记密码”设置登录密码。",
      );
      await result.refetch();
      if (teachers) void pendingReviewsQuery.refetch();
    } catch (error) {
      if (error instanceof ApiError && [401, 403].includes(error.status)) {
        setAccessBlocked(true);
        setCreating(false);
        clearSelection();
      }
      setCreateFieldErrors(
        error instanceof ApiError
          ? Object.fromEntries(Object.entries(error.fieldErrors).map(([key, val]) => [key, String(val)]))
          : {},
      );
      setFeedback(
        error instanceof ApiError && error.status === 409
          ? "用户名或学校邮箱已登记，请核对后再提交。"
          : message(error, "form"),
      );
    } finally {
      locked.current = false;
      setPending(false);
    }
  }

  async function decide(decision: "approve" | "reject" | "disable" | "enable") {
    if (!selected || !reason.trim() || locked.current || conflict || selectionChanged) return;
    locked.current = true;
    setPending(true);
    setFeedback("");
    try {
      let saved = "决定已保存。";
      if (decision === "disable" && "canDisable" in selected) {
        const receipt = await cIdentityClient.disable(selected, reason.trim(), userId);
        if (receipt.inboxNotified === true) saved = "账号已停用，停用原因已写入该账号的站内收件箱。";
        if (receipt.inboxNotified === false) saved = "账号已停用，站内通知服务尚未接入。";
      } else if (decision === "enable" && "canDisable" in selected && selected.status === "disabled") {
        await cIdentityClient.enable(selected, reason.trim(), userId);
        saved = "账号已恢复，可重新登录。";
      } else if ((decision === "approve" || decision === "reject") && "applicationVersion" in selected && selected.status === "pending") {
        await cIdentityClient.review(selected, decision, reason.trim(), userId);
      } else {
        return;
      }
      clearSelection();
      setFeedback(saved);
      await result.refetch();
      if (teachers && !(isReviewsMode && applicationStatus === "pending")) {
        void pendingReviewsQuery.refetch();
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        clearSelection();
        setFeedback("这条记录已不存在，详情已关闭。");
        await result.refetch();
      } else {
        setFeedback(message(error));
        if (error instanceof ApiError && error.status === 409) setConflict(true);
        if (error instanceof ApiError && [401, 403].includes(error.status)) {
          setAccessBlocked(true);
          clearSelection();
        }
      }
    } finally {
      locked.current = false;
      setPending(false);
    }
  }

  async function refresh() {
    if (accessBlocked) {
      try {
        const session = await authClient.session();
        if (!session.authenticated || session.user?.id !== userId) {
          window.location.reload();
          return;
        }
      } catch {
        setFeedback("暂时无法验证登录状态，请重新登录后再试。");
        return;
      }
    }
    const response = await result.refetch();
    if (teachers && !(isReviewsMode && applicationStatus === "pending")) {
      void pendingReviewsQuery.refetch();
    }
    if (response.isSuccess) {
      setAccessBlocked(false);
      const latest = response.data.items.find((row) => row.id === selectedId);
      setAcknowledgedVersion(latest ? recordVersion(latest) : null);
      setConflict(false);
      setFeedback(selected ? "已刷新记录，请核对后重新确认。处理原因已保留。" : "");
    }
  }

  return (
    <div className={`${styles.page} ${styles.identityPage}`}>
      <PageHeader
        title={teachers ? "教师管理" : "学生管理"}
        description={
          teachers
            ? "管理教师、助教与管理员账号，并处理教师入驻审核申请。"
            : "创建与查询学生账号，管理学生账号的停用与恢复。"
        }
        actions={
          isDirectoryMode && (
            <div className={styles.identityHeaderActions}>
              <button
                type="button"
                className={buttonControl}
                disabled={pending || result.isFetching}
                onClick={() => void refresh()}
              >
                刷新列表
              </button>
              <button
                type="button"
                className={`${buttonControl} ${styles.primaryButton}`}
                disabled={pending}
                aria-expanded={creating}
                onClick={() => {
                  setCreating(!creating);
                  setCreateFieldErrors({});
                  setFeedback("");
                }}
              >
                {creating ? "取消新增" : isStudentView ? "新增学生账号" : "新增教师账号"}
              </button>
            </div>
          )
        }
      />

      {teachers && (
        <div className={styles.identitySegmentedTabs} role="tablist" aria-label="教师管理视图">
          <button
            type="button"
            role="tab"
            aria-selected={teacherTab === "accounts"}
            className={styles.identitySegmentedTab}
            onClick={() => switchTeacherTab("accounts")}
          >
            <span>教师与管理员</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={teacherTab === "reviews"}
            className={styles.identitySegmentedTab}
            onClick={() => switchTeacherTab("reviews")}
          >
            <span>入驻审核</span>
            {pendingReviewCount > 0 && (
              <span
                className={styles.identitySegmentedBadge}
                aria-label={tr("{0} 条待审核", { 0: pendingReviewCount })}
              >
                {pendingReviewCount > 99 ? "99+" : pendingReviewCount}
              </span>
            )}
          </button>
        </div>
      )}

      {isReviewsMode && (
        <section className={styles.toolbarPanel}>
          <form
            className={styles.toolbar}
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              updateQuery({ tab: "reviews", status: String(form.get("status")), page: null });
            }}
          >
            <label className={styles.fieldInline}>
              审核状态
              <select
                className={`${inputControl} block`}
                name="status"
                defaultValue={applicationStatus}
                disabled={pending}
              >
                {Object.entries(applicationStatuses).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <button className={buttonControl} disabled={pending}>
              筛选申请
            </button>
          </form>
        </section>
      )}

      {isDirectoryMode && creating && (
        <form className={`${styles.formGrid} ${styles.identityCreateForm}`} onSubmit={createAccount}>
          {createFields.map(([key, label, length]) => {
            const fieldId = `identity-create-${key}`;
            const fieldError = createFieldErrors[key];
            return (
              <div className={styles.field} key={key}>
                <label htmlFor={fieldId}>{label}</label>
                <input
                  id={fieldId}
                  className={inputControl}
                  name={key}
                  type={key === "schoolEmail" ? "email" : "text"}
                  required={["name", "username", "schoolEmail"].includes(key)}
                  maxLength={length}
                  disabled={pending}
                  aria-invalid={Boolean(fieldError)}
                  aria-describedby={fieldError ? `${fieldId}-error` : undefined}
                />
                {fieldError && (
                  <span id={`${fieldId}-error`} className={styles.fieldError} data-field-error={key} role="alert">
                    {fieldError}
                  </span>
                )}
              </div>
            );
          })}
          <button className={`${buttonControl} ${styles.identityCreateSubmit}`} disabled={pending}>
            确认创建
          </button>
          <p className={`${styles.fieldHint} ${styles.identityFormHint}`}>
            {isStudentView
              ? "创建前请核对学生姓名和学校邮箱。本人可用学校邮箱通过“忘记密码”设置密码。"
              : "创建前请核对教师姓名和学校邮箱。教师申请将进入入驻审核列表。本人可用学校邮箱通过“忘记密码”设置密码。"}
          </p>
        </form>
      )}

      {isDirectoryMode && (
        <form
          className={`${styles.toolbarPanel} ${styles.toolbar} ${styles.identityUserFilters}`}
          key={query.toString()}
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const filterKeys = teachers ? ["q", "role", "status", "college"] : ["q", "status", "college"];
            updateQuery(
              Object.fromEntries(
                filterKeys
                  .map((key) => [key, String(form.get(key) || "") || null])
                  .concat(teachers ? [["page", null], ["user", null]] : [["role", null], ["page", null], ["user", null]]),
              ),
            );
          }}
        >
          <label className={styles.field}>
            <span>{isStudentView ? "搜索学生" : "搜索教职"}</span>
            <input
              className={inputControl}
              name="q"
              aria-label={isStudentView ? "姓名、邮箱或学号" : "姓名或邮箱"}
              placeholder={isStudentView ? "姓名、邮箱或学号" : "姓名或邮箱"}
              defaultValue={query.get("q") ?? ""}
            />
          </label>
          <label className={styles.field}>
            <span>学院</span>
            <input
              className={inputControl}
              name="college"
              aria-label="学院"
              placeholder="学院"
              defaultValue={query.get("college") ?? ""}
            />
          </label>
          {teachers && (
            <label className={styles.field}>
              <span>角色</span>
              <select className={inputControl} name="role" aria-label="角色" defaultValue={staffRole}>
                <option value="">全部教职</option>
                {STAFF_ROLES.map((role) => (
                  <option key={role} value={role}>
                    {roleLabel(role)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className={styles.field}>
            <span>账号状态</span>
            <select className={inputControl} name="status" aria-label="账号状态" defaultValue={accountStatus}>
              <option value="">全部状态</option>
              <option value="enabled">可用</option>
              <option value="disabled">已停用</option>
            </select>
          </label>
          <div className={styles.identityFilterActions}>
            <button className={`${buttonControl} ${styles.primaryButton}`}>查询</button>
            <button
              type="button"
              className={buttonControl}
              onClick={() => updateQuery({ q: null, college: null, role: null, status: null, page: null, user: null })}
            >
              重置筛选
            </button>
          </div>
          <div className={styles.identityQuickFilters} role="group" aria-label="快捷状态筛选">
            {([
              ["", "全部"],
              ["enabled", "可用"],
              ["disabled", "已停用"],
            ] as const).map(([value, label]) => (
              <button
                key={value || "all"}
                type="button"
                className={styles.identityQuickFilter}
                aria-pressed={accountStatus === value}
                onClick={() => updateQuery({ status: value || null, page: null, user: null })}
              >
                {label}
              </button>
            ))}
          </div>
        </form>
      )}

      {isDirectoryMode && activeFilters.length > 0 && (
        <div className={styles.identityFilterChips} aria-label="已生效筛选">
          {activeFilters.map(([key, label, value]) => (
            <button
              type="button"
              className={styles.identityFilterChip}
              key={key}
              onClick={() => updateQuery({ [key]: null, page: null, user: null })}
            >
              {tr(label)}
              {locale === "en" ? ": " : "："}
              {tr(String(value))}
              <span aria-hidden="true">×</span>
            </button>
          ))}
        </div>
      )}

      {isReviewsMode && (
        <div className={styles.identityToolbarFooter}>
          <button
            className={`${buttonControl} mb-4`}
            type="button"
            disabled={pending || result.isFetching}
            onClick={() => void refresh()}
          >
            刷新列表
          </button>
          <span className={styles.muted}>数据来自当前环境的身份服务</span>
        </div>
      )}

      {result.isFetching && (
        <p role="status" className={styles.identityLoading}>
          正在读取…
        </p>
      )}

      {result.isError && (
        <div role="alert" className={styles.identityError}>
          <p>{message(result.error, "read")}</p>
          <button
            type="button"
            className={buttonControl}
            disabled={pending || result.isFetching}
            onClick={() => void refresh()}
          >
            重试
          </button>
        </div>
      )}

      {feedback && (
        <p role="status" className="mb-4">
          {feedback}
        </p>
      )}

      {isDirectoryMode && data && (
        <div className={styles.identitySummary} aria-label={isStudentView ? "学生目录摘要" : "教职目录摘要"}>
          <div className={styles.identitySummaryCard}>
            <span>结果总数</span>
            <strong>{data.total}</strong>
            <small>当前筛选结果</small>
          </div>
          <div className={styles.identitySummaryCard}>
            <span>当前页可用</span>
            <strong>{enabledOnPage}</strong>
            <small>本页账号</small>
          </div>
          <div className={styles.identitySummaryCard}>
            <span>当前页已停用</span>
            <strong>{disabledOnPage}</strong>
            <small>本页账号</small>
          </div>
          <div className={styles.identitySummaryCard}>
            <span>当前页待验证</span>
            <strong>{unverifiedOnPage}</strong>
            <small>学校邮箱</small>
          </div>
        </div>
      )}

      {data && (
        <Panel className={styles.identityTablePanel}>
          <>
            {isDirectoryMode ? (
              <div className={styles.identityTableWrap}>
                <table className={styles.identityTable}>
                  <thead>
                    <tr>
                      <th scope="col">{isStudentView ? "学生" : "教职账号"}</th>
                      <th scope="col">学院</th>
                      <th scope="col">角色</th>
                      <th scope="col">账号状态</th>
                      <th scope="col">学校邮箱</th>
                      <th scope="col">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((row) => {
                      const user = isIdentityUser(row) ? row : null;
                      const application = !user && "applicationVersion" in row ? row : null;
                      return (
                        <tr key={row.id} aria-selected={selectedId === row.id}>
                          <td>
                            <div className={styles.identityUserCell}>
                              <span className={styles.identityAvatar} aria-hidden="true">
                                {row.name.slice(0, 1) || "?"}
                              </span>
                              <div>
                                <strong>{row.name}</strong>
                                {user && <small>{userSubtitle(user, isStudentView)}</small>}
                              </div>
                            </div>
                          </td>
                          <td>{row.college || "未填写"}</td>
                          <td>
                            {user ? (
                              <div className={styles.identityBadgeGroup}>
                                {user.roles.length ? (
                                  user.roles.map((role) => (
                                    <span className={styles.identityBadge} data-identity-role={role} key={role}>
                                      {roleLabel(role)}
                                    </span>
                                  ))
                                ) : (
                                  <span className={styles.identityBadge}>未分配</span>
                                )}
                              </div>
                            ) : application ? (
                              <span className={styles.identityBadge}>{applicationStatuses[application.status]}</span>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td>
                            {user ? (
                              <span className={styles.identityBadge} data-identity-status={user.status}>
                                {accountStatusLabel(user.status)}
                              </span>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td>
                            {user ? (
                              <div className={styles.identityEmailCell}>
                                <span>{user.schoolEmail || "未绑定"}</span>
                                <span
                                  className={styles.identityBadge}
                                  data-identity-email-status={user.schoolEmailVerified ? "verified" : "unverified"}
                                >
                                  {emailStatusLabel(user.schoolEmailVerified)}
                                </span>
                              </div>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td>
                            <button
                              className={buttonControl}
                              disabled={pending || ((conflict || selectionChanged) && selectedId === row.id)}
                              onClick={(event) => selectRow(row, event.currentTarget)}
                            >
                              查看
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {!data.items.length && <EmptyState title="没有符合条件的记录" />}
              </div>
            ) : (
              <div className={styles.identityRows}>
                {data.items.length ? (
                  data.items.map((row) => (
                    <article key={row.id} className={styles.identityRow}>
                      <div>
                        <strong>{row.name}</strong>
                        <p className="text-sm text-slate-600">
                          {row.college} ·{" "}
                          {"roles" in row
                            ? row.roles.map((role) => tr(roleLabel(role))).join(locale === "en" ? ", " : "、")
                            : tr("{0} · 当前邮箱：{1} · {2}", {
                                0: applicationStatuses[row.status],
                                1: row.emailDomain || "未绑定",
                                2: row.emailVerified ? "已验证" : "未验证",
                              })}
                        </p>
                      </div>
                      <button
                        className={buttonControl}
                        disabled={pending || ((conflict || selectionChanged) && selectedId === row.id)}
                        onClick={(event) => selectRow(row, event.currentTarget)}
                      >
                        查看
                      </button>
                    </article>
                  ))
                ) : (
                  <EmptyState title="没有符合条件的记录" />
                )}
              </div>
            )}
          </>
          <div className={styles.tableFooter}>
            <span>{tr("共 {0} 条 · 第 {1} 页", { 0: data.total, 1: data.page })}</span>
            <div className={styles.actions}>
              <button
                className={buttonControl}
                disabled={page <= 1 || pending}
                onClick={() => {
                  clearSelection();
                  updateQuery(isReviewsMode ? { tab: "reviews", page: String(page - 1) } : { page: String(page - 1) });
                }}
              >
                上一页
              </button>
              <button
                className={buttonControl}
                disabled={page * data.pageSize >= data.total || pending}
                onClick={() => {
                  clearSelection();
                  updateQuery(isReviewsMode ? { tab: "reviews", page: String(page + 1) } : { page: String(page + 1) });
                }}
              >
                下一页
              </button>
            </div>
          </div>
        </Panel>
      )}

      {isReviewsMode && selected && (
        <Panel title={selected.name} className={`${styles.identityDetailPanel} mt-4`}>
          {"applicationVersion" in selected && (
            <div className="space-y-3">
              <div>
                <h3 className="font-semibold">提交时的申请资料</h3>
                <p>{tr("姓名：{0}", { 0: selected.submittedName ?? "未记录" })}</p>
                <p>
                  {tr("申请身份：{0}", {
                    0:
                      selected.submittedIdentity === "teacher"
                        ? "教师"
                        : selected.submittedIdentity === "student"
                          ? "学生"
                          : "未记录",
                  })}
                </p>
                <p>{tr("学校邮箱域：{0}", { 0: selected.submittedEmailDomain ?? "未记录" })}</p>
                <p>
                  {tr("申请版本：{0} · 提交时间：{1}", {
                    0: selected.applicationVersion,
                    1: formatDate(selected.createdAt),
                  })}
                </p>
              </div>
              <div>
                <h3 className="font-semibold">当前账号资料</h3>
                <p>{tr("姓名：{0}", { 0: selected.name })}</p>
                <p>
                  {tr("当前学校邮箱域：{0} · {1}", {
                    0: selected.emailDomain || "未绑定",
                    1: selected.emailVerified ? "已验证" : "未验证",
                  })}
                </p>
                {!selected.emailVerified && (
                  <p className={styles.identityActionHint}>学校邮箱尚未验证，验证后才能通过审核。</p>
                )}
                <p className="text-sm text-slate-600">当前资料可能已变化，不代表提交或审核时的资料。</p>
              </div>
              {selected.status !== "pending" && (
                <div>
                  <h3 className="font-semibold">
                    {tr("已保存的审核结果：{0}", { 0: applicationStatuses[selected.status] })}
                  </h3>
                  <p>{tr("审核时间：{0}", { 0: selected.reviewedAt ? formatDate(selected.reviewedAt) : "未记录" })}</p>
                  <p>{tr("审核人（当前姓名）：{0}", { 0: selected.reviewerName ?? "未记录或账号已不存在" })}</p>
                  <p className="whitespace-pre-wrap">{tr("审核原因：{0}", { 0: selected.reviewReason ?? "未记录" })}</p>
                  <p className="text-sm text-slate-600">
                    此记录只读；结果取自当时保存的审核决定，不根据当前账号角色推断。
                  </p>
                </div>
              )}
            </div>
          )}
          {selectionChanged && (
            <p role="alert">此记录已被其他人修改，请刷新列表并核对后再提交；处理原因已保留。</p>
          )}
          {selected.status === "pending" && "applicationVersion" in selected && (
            <>
              <label className={`${styles.field} my-3`}>
                处理原因
                <textarea
                  className={`${inputControl} mt-1 block w-full`}
                  aria-label="处理原因"
                  value={reason}
                  disabled={pending}
                  onChange={(event) => setReason(event.target.value)}
                  maxLength={2000}
                />
              </label>
              <div className={styles.actions}>
                <button
                  className={buttonControl}
                  disabled={pending || conflict || selectionChanged || !reason.trim() || !selected.emailVerified}
                  onClick={() => void decide("approve")}
                >
                  通过
                </button>
                <button
                  className={buttonControl}
                  disabled={pending || conflict || selectionChanged || !reason.trim()}
                  onClick={() => void decide("reject")}
                >
                  拒绝
                </button>
              </div>
            </>
          )}
          <button className={`${buttonControl} mt-3`} disabled={pending} onClick={clearSelection}>
            取消
          </button>
        </Panel>
      )}

      {isDirectoryMode && (
        <Sheet
          open={Boolean(selected)}
          onOpenChange={(open) => {
            if (!open) closeDetail();
          }}
        >
          <SheetContent className={styles.identityDrawer} aria-describedby="identity-drawer-description" aria-modal="true">
            {selected && (
              <div className={styles.identityDrawerBody}>
                <div className={styles.identityDrawerHeader}>
                  <div className={styles.identityDrawerHeading}>
                    <SheetTitle className={styles.identityDrawerTitle}>{selected.name}</SheetTitle>
                    <SheetDescription id="identity-drawer-description">
                      {tr(isStudentView ? "学生账号详情 · {0}" : "教职账号详情 · {0}", {
                        0: selected.college || "未填写学院",
                      })}
                    </SheetDescription>
                  </div>
                  <button
                    type="button"
                    className={buttonControl}
                    disabled={pending || result.isFetching}
                    onClick={() => void refresh()}
                  >
                    刷新列表
                  </button>
                  <div className={styles.identityBadgeGroup}>
                    {"roles" in selected &&
                      selected.roles.map((role) => (
                        <span className={styles.identityBadge} key={role}>
                          {roleLabel(role)}
                        </span>
                      ))}
                    {"status" in selected && (
                      <span className={styles.identityBadge} data-identity-status={selected.status}>
                        {accountStatusLabel(selected.status)}
                      </span>
                    )}
                  </div>
                </div>
                <div className={styles.identityDrawerContent}>
                  {isIdentityUser(selected) && (
                    <div className={styles.identityDetailIntro}>
                      <strong>账号资料</strong>
                      <p>{selected.schoolEmail || "尚未绑定学校邮箱"}</p>
                      <p>{userSubtitle(selected, isStudentView)}</p>
                    </div>
                  )}
                  {selectionChanged && (
                    <p role="alert">此记录已被其他人修改，请刷新列表并核对后再提交；处理原因已保留。</p>
                  )}
                  {"canDisable" in selected && (
                    <>
                      <div className={styles.identityDetailIntro}>
                        <strong>账号状态</strong>
                        <p>
                          {selected.canDisable
                            ? "当前账号可停用"
                            : selected.status === "disabled"
                              ? "当前账号已停用，可恢复"
                              : "当前账号暂不可停用"}
                        </p>
                      </div>
                      <label className={styles.field}>
                        处理原因
                        <textarea
                          className={`${inputControl} mt-1 block w-full`}
                          aria-label="处理原因"
                          value={reason}
                          disabled={pending}
                          onChange={(event) => setReason(event.target.value)}
                          maxLength={2000}
                          placeholder="说明本次停用或恢复的依据"
                        />
                      </label>
                      <div className={styles.actions}>
                        <button
                          className={`${buttonControl} ${styles.primaryButton}`}
                          disabled={
                            pending ||
                            conflict ||
                            selectionChanged ||
                            !reason.trim() ||
                            (selected.status !== "disabled" && !selected.canDisable)
                          }
                          onClick={() => void decide(selected.status === "disabled" ? "enable" : "disable")}
                        >
                          {selected.status === "disabled" ? "确认恢复" : "确认停用"}
                        </button>
                      </div>
                    </>
                  )}
                </div>
                <div className={styles.identityDrawerFooter}>
                  <button className={buttonControl} disabled={pending} onClick={closeDetail}>
                    取消
                  </button>
                </div>
              </div>
            )}
          </SheetContent>
        </Sheet>
      )}
    </div>
  );
}
