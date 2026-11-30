"use client";

import { cloneElement, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactElement } from "react";
import { useLocale } from "next-intl";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, BarChart3, ChevronDown, CircleAlert, Coins, Gauge, KeyRound, Layers3, ListFilter, RefreshCw, Zap } from "lucide-react";
import { CApiError, createCClient } from "@/shared/daily-inbox/c-client";
import { createGovernanceClient, type AccessQuery, type AuditQuery, type AuthAuditQuery, type CourseQuery, type SharedAuditQuery, type UsageQuery } from "@/admin/api/c-governance-client";
import { useWorkspace } from "@/shared/lib/workspace";
import type { components } from "@/packages/domain/api.generated";
import { Badge, Box, Empty, Header, Metric, Notice, Table, formatDateTime, intlLocale } from "@/admin/components/primitives";
import styles from "@/admin/components/governance.module.css";
import { useUrlQuery } from "@/shared/lib/use-url-query";
import { apiErrorText } from "@/shared/i18n/api-error-text";
import { tr } from "@/shared/i18n/tr";
import { useUiText } from "@/shared/i18n/use-ui-text";

type Schema = components["schemas"];
const api = createGovernanceClient();
const directory = createCClient();
const querySettings = { staleTime: 0, gcTime: 0, retry: false } as const;
const courseStatuses = { draft: "草稿", active: "已发布", ended: "已结束" } as const;
const requestStatuses = { pending: "待审批", approved: "已批准", rejected: "已拒绝" } as const;
const auditRoles = { student: "学生", leader: "组长", teacher: "教师", ta: "助教", admin: "管理员", system: "系统" } as const;
const auditResults = { success: "成功", failure: "失败", denied: "拒绝" } as const;
const targetTypes = { user: "用户", course: "课程", project: "项目", task: "任务", evidence: "证据", system: "系统" } as const;
export const AUDIT_TARGET_TYPE_LABELS: Record<string, string> = {
  course: "课程",
  project: "项目",
  task: "任务",
  evidence: "正式证据",
  user: "用户账号",
  group: "课程小组",
  project_group: "项目小组",
  milestone: "里程碑",
  milestone_deliverable: "里程碑交付物",
  plan_version: "计划版本",
  baseline_version: "范围基线",
  functional_module: "功能模块",
  requirement: "项目需求",
  requirement_conflict: "需求冲突",
  task_suggestion: "AI 任务建议",
  access_request: "访问申请",
  access_grant: "临时只读授权",
  github_repo_link: "GitHub 仓库绑定",
  feishu_chat_link: "飞书群绑定",
  feishu_attachment: "飞书附件",
  course_announcement: "课程公告",
  course_appeal: "课程申诉",
  course_folder: "课程资料夹",
  course_material: "课程资料",
  course_member: "课程成员",
  course_join_request: "入课申请",
  course_staff: "课程助教",
  group_invitation: "小组邀请",
  leader_change_request: "换组长申请",
  membership_change: "成员变动申请",
  project_material: "项目资料",
  b_analysis_run: "需求分析任务",
  system: "系统",
};
function describeAuditTargetType(targetType: string): string {
  const label = AUDIT_TARGET_TYPE_LABELS[targetType];
  return label ? tr(label) : targetType;
}
const usageScenarioDefinitions = [
  { key: "github-analysis", label: "GitHub 仓库提交分析", description: "根据同步代码与需求核对实现状态", feature: "analyze_implementation" },
  { key: "chat-tracking", label: "证据与群聊追踪", description: "群聊记录进入证据流后辅助验收匹配", feature: "match_evidence" },
  { key: "requirement-analysis", label: "需求文档解析", description: "从项目资料提取需求、模块与冲突", feature: "extract_requirements" },
  { key: "task-planning", label: "任务规划建议", description: "识别未覆盖需求并生成任务建议", feature: "suggest_tasks" },
  { key: "risk-analysis", label: "风险与进度解释", description: "结合任务进度和风险记录生成解释", feature: "explain_risk" },
] as const;
const authActions = {
  "admin.bootstrapped": "初始化管理员", "auth.acceptance_test_entry": "验收测试入口", "auth.email_registered": "邮箱注册完成",
  "auth.google.account_exists": "Google 登录邮箱与已有账号冲突", "auth.google.cancelled": "取消 Google 登录",
  "auth.google.failed": "Google 登录或绑定失败", "auth.google.linked": "绑定 Google 账号", "auth.google.unlinked": "解除 Google 账号绑定",
  "auth.login": "登录", "auth.logout": "退出登录", "auth.password_change": "修改密码",
  "auth.password_login": "密码登录", "auth.password_login.rate_limited": "密码登录触发限流", "auth.password_register.closed_path": "已关闭的密码注册入口",
  "auth.registered": "账号注册", "auth.session_refresh": "刷新会话", "email_challenge.consume_failed": "邮箱验证码校验失败",
  "email_challenge.rate_limited": "邮箱验证触发限流", "email_challenge.send_failed": "验证码发送失败", "email_challenge.sent": "验证码已发送",
  "login_email.verified": "登录邮箱验证完成", "password_recovery.notice_failed": "密码恢复通知失败", "password_recovery.requested_ineligible": "不符合条件的密码恢复请求",
  "password_recovery.reset": "密码恢复完成", "password_recovery.sent": "密码恢复邮件已发送", "pre_registration.code_verified": "注册验证码验证完成",
  "pre_registration.created": "创建注册申请", "preferences.updated": "更新偏好", "profile.updated": "更新个人资料", "role.granted_student": "授予学生角色",
  "school_email.change_authorized": "授权变更学校邮箱", "school_email.change_requested": "申请变更学校邮箱", "school_email.verified": "学校邮箱验证完成",
  "teacher.role_revoked_basis_changed": "审核依据变化后撤销教师角色", "teacher_application.approved": "通过教师审核", "teacher_application.rejected": "拒绝教师审核",
  "teacher_application.resubmitted": "重新提交教师申请", "teacher_application.submitted": "提交教师申请", "user.disabled": "停用账号",
} satisfies Record<NonNullable<NonNullable<AuthAuditQuery>["action"]>, string>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function selected(value: string | null) { return value && uuid.test(value) ? value : undefined; }
function pageNumber(value: string | null) { const n = Number(value ?? 1); return Number.isSafeInteger(n) && n >= 1 && n <= 1_000_000 ? n : 1; }
function choice<T extends string>(value: string | null, choices: Record<T, string>): T | undefined { return value && Object.hasOwn(choices, value) ? value as T : undefined; }
function inputValue(form: FormData, key: string) { return String(form.get(key) ?? "").trim(); }
function localTime(value: string) { const date = new Date(value); return Number.isNaN(date.valueOf()) ? "" : new Date(date.valueOf() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16); }
function isoTime(value: string) { const date = new Date(value); return value && !Number.isNaN(date.valueOf()) ? date.toISOString() : undefined; }
function useExpiredAt(value: string | undefined) {
  const deadline = value ? Date.parse(value) : NaN;
  const [checkedAt, setCheckedAt] = useState(Date.now);
  const expired = Number.isFinite(deadline) && deadline <= Math.max(checkedAt, Date.now());
  useEffect(() => {
    if (!Number.isFinite(deadline) || expired) return;
    // Long deadlines are checked in bounded intervals; an open form also expires on time.
    const timer = window.setTimeout(() => setCheckedAt(Date.now()), Math.min(deadline - Date.now() + 1, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [deadline, expired, checkedAt]);
  return expired;
}

function message(error: Error | null) {
  if (error instanceof CApiError) {
    const text = error.status === 401 ? "需要有效的管理员登录身份。"
      : error.status === 403 ? "当前账户无权执行此操作。"
        : error.status === 409 && error.code === "VERSION_CONFLICT" ? "记录已变更。请刷新详情后核对，再次提交；填写的理由已保留。"
          : error.status === 503 ? "所需服务尚不可用，请稍后重试。" : apiErrorText(error);
    return tr("{0}{1}", { 0: text, 1: error.requestId ? tr("（请求编号：{0}）", { 0: error.requestId }) : "" });
  }
  return error?.message ? apiErrorText(error) : tr("服务暂不可用，请重试。");
}
function ErrorBox({ error, retry, label = "重试" }: { error: Error | null; retry?: () => void; label?: string }) {
  return error ? <div role="alert"><p>{message(error)}</p>{retry && <button className={styles.button} type="button" onClick={retry}>{label}</button>}</div> : null;
}
function Field({ label, children }: { label: string; children: ReactElement<{ id?: string }> }) {
  const id = useId();
  // Keep the label text separate from textarea content and select options.
  return <div className={styles.field}><label htmlFor={id}>{label}</label>{cloneElement(children, { id })}</div>;
}
function Pager({ page, total, change }: { page: number; total: number; change: (page: number) => void }) {
  return <div className={styles.tableFooter}><span>{tr("共 {0} 条 · 第 {1} 页", { 0: total, 1: page })}</span><div className={styles.actions}><button className={styles.button} type="button" disabled={page <= 1} onClick={() => change(page - 1)}>上一页</button><button className={styles.button} type="button" disabled={page * 10 >= total} onClick={() => change(page + 1)}>下一页</button></div></div>;
}
function History({ items }: { items: Schema["GovernanceHistoryDTO"][] }) {
  return <><h3>操作历史</h3>{!items.length ? <Empty>暂无操作历史</Empty> : <ol>{items.map((item) => <li key={item.id}><strong>{tr("{0} · 版本 {1}", { 0: item.action, 1: item.version_no })}</strong><p>{item.reason}</p><small>{tr("{0} · 操作人 {1}", { 0: formatDateTime(item.created_at), 1: item.actor_id })}</small></li>)}</ol>}</>;
}

/** A synchronous gate closes the double-click gap; retries preserve the original key. */
function unauthorized(error: unknown): error is CApiError { return error instanceof CApiError && (error.status === 401 || error.status === 403); }
async function readWithAccessCheck<T>(read: () => Promise<T>, onDenied: (error: CApiError) => void) {
  try { return await read(); }
  catch (error) { if (unauthorized(error)) onDenied(error); throw error; }
}
function useCommand(onUnauthorized?: (error: CApiError) => void) {
  const active = useRef(false);
  const prior = useRef<{ fingerprint: string; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [failedAt, setFailedAt] = useState(0);
  async function run<T>(body: unknown, invoke: (key: string) => Promise<T>, success: (result: T) => void) {
    if (active.current) return;
    active.current = true; setBusy(true); setError(null);
    const fingerprint = JSON.stringify(body);
    if (prior.current?.fingerprint !== fingerprint) prior.current = { fingerprint, key: crypto.randomUUID() };
    try { const result = await invoke(prior.current.key); prior.current = null; success(result); }
    catch (caught) { setError(caught instanceof Error ? caught : new Error("网络请求失败，请重试。")); setFailedAt(Date.now()); if (unauthorized(caught)) onUnauthorized?.(caught); }
    finally { active.current = false; setBusy(false); }
  }
  function reset() {
    if (active.current) return;
    prior.current = null; setError(null); setFailedAt(0);
  }
  return { busy, error, failedAt, run, reset };
}

function conflictNeedsRefresh(command: ReturnType<typeof useCommand>, dataUpdatedAt: number) {
  return command.error instanceof CApiError && command.error.code === "VERSION_CONFLICT" && dataUpdatedAt <= command.failedAt;
}

/** Options come only from the canonical Admin directory, with explicit search/paging. */
function UserSelect({ label, value, onChange, teacherOnly = false, required = false, includeSystem = false, onUnauthorized }: {
  label: string; value: string; onChange: (value: string) => void; teacherOnly?: boolean; required?: boolean; includeSystem?: boolean; onUnauthorized?: (error: CApiError) => void;
}) {
  const { userId } = useWorkspace();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const query = { page, page_size: 10, q: search || undefined, ...(teacherOnly ? { role: "teacher" as const, status: "active" as const } : {}) };
  const list = useQuery({ queryKey: ["c-governance-users", userId, query], queryFn: async () => { try { return await directory.adminUsers(query); } catch (error) { if (unauthorized(error)) onUnauthorized?.(error); throw error; } }, ...querySettings });
  const options = list.isSuccess && !list.isFetching ? list.data.items.filter((item) => !teacherOnly || item.email_verified) : [];
  const selectedUser = useQuery({ queryKey: ["c-governance-selected-user", userId, value], queryFn: async () => { try { return await directory.adminUser(value); } catch (error) { if (unauthorized(error)) onUnauthorized?.(error); throw error; } }, enabled: Boolean(value) && !(includeSystem && value === "system") && list.isSuccess && !list.isFetching, ...querySettings });
  const retained = list.isSuccess && !list.isFetching && selectedUser.isSuccess && !selectedUser.isFetching && selectedUser.data.id === value
    && (!teacherOnly || (selectedUser.data.global_role === "teacher" && selectedUser.data.status === "active" && selectedUser.data.email_verified)) ? selectedUser.data : undefined;
  const combined = retained && !options.some((item) => item.id === retained.id) ? [retained, ...options] : options;
  return <div className={styles.stack}>
    <Field label={tr("{0}搜索", { 0: label })}><input className={styles.input} type="search" maxLength={200} value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} /></Field>
    <Field label={label}><select className={styles.select} aria-label={label} value={(includeSystem && value === "system") || combined.some((item) => item.id === value) ? value : ""} required={required} disabled={list.isFetching || list.isError} onChange={(event) => onChange(event.target.value)}><option value="">{required ? "请选择有效教师" : includeSystem ? "全部操作人" : "全部用户"}</option>{includeSystem && list.isSuccess && !list.isFetching && <option value="system">系统操作</option>}{combined.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.email}</option>)}</select></Field>
    {list.isError && <ErrorBox error={list.error} retry={() => void list.refetch()} label="重试用户目录" />}
    {list.isFetching && <p role="status">正在读取用户选项…</p>}
    {list.isSuccess && !list.isFetching && <><small>{teacherOnly ? "仅可选择已验证邮箱的有效教师。" : "搜索后选择已有用户。"}{!options.length && "当前查询没有可选用户。"}</small><div className={styles.actions}><button type="button" className={styles.button} disabled={page === 1} onClick={() => setPage(page - 1)}>用户上一页</button><span>{tr("用户第 {0} 页", { 0: page })}</span><button type="button" className={styles.button} disabled={page * 10 >= list.data.total} onClick={() => setPage(page + 1)}>用户下一页</button></div></>}
  </div>;
}

function CourseCreate({ onCreated, onUnauthorized, canSubmit }: { onCreated: (course: Schema["CourseDetailDTO"]) => void; onUnauthorized: (error: CApiError) => void; canSubmit: boolean }) {
  const [owner, setOwner] = useState("");
  const command = useCommand(onUnauthorized);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const input = new FormData(event.currentTarget);
    const projectDeadline = isoTime(inputValue(input, "project_deadline"));
    if (!canSubmit || !owner || !projectDeadline) return;
    const body: Schema["CreateCourse"] = { code: inputValue(input, "code"), name: inputValue(input, "name"), college: inputValue(input, "college"), semester: inputValue(input, "semester"), owner_id: owner,
      reason: inputValue(input, "reason"), project_deadline: projectDeadline, formation_deadline: isoTime(inputValue(input, "formation_deadline")) ?? null,
      grouping_mode: inputValue(input, "grouping_mode") === "approval" ? "approval" : "free", min_group_size: Number(input.get("min_group_size")), max_group_size: Number(input.get("max_group_size")) };
    void command.run(body, (key) => api.createCourse(body, key), onCreated);
  }
  return <Box title="创建课程草稿"><form className={styles.panelBody} onSubmit={submit}><fieldset disabled={command.busy || !canSubmit} className={styles.stack}>
    <div className={styles.formGrid}>{[["code", "课程编号", 64], ["name", "课程名称", 200], ["college", "学院", 160], ["semester", "学期", 64]].map(([name, label, max]) => <Field key={name} label={String(label)}><input className={styles.input} name={String(name)} maxLength={Number(max)} required pattern={name === "code" ? "[A-Za-z0-9][A-Za-z0-9_-]*" : undefined} /></Field>)}</div>
    <UserSelect label="负责教师" value={owner} onChange={setOwner} teacherOnly required onUnauthorized={onUnauthorized} />
    <div className={styles.formGrid}><Field label="项目截止时间"><input className={styles.input} type="datetime-local" name="project_deadline" required /></Field><Field label="组队截止时间"><input className={styles.input} type="datetime-local" name="formation_deadline" /></Field>
      <Field label="组队方式"><select className={styles.select} name="grouping_mode" aria-label="组队方式"><option value="free">自由组队</option><option value="approval">审批组队</option></select></Field>
      <Field label="最少组员"><input className={styles.input} type="number" name="min_group_size" min={1} max={32767} defaultValue={1} required /></Field><Field label="最多组员"><input className={styles.input} type="number" name="max_group_size" min={1} max={32767} defaultValue={8} required /></Field></div>
    <Field label="创建理由"><textarea className={styles.textarea} name="reason" maxLength={2000} required /></Field><button className={styles.primaryButton} type="submit" disabled={!owner || command.busy}>{command.busy ? "正在创建…" : "创建草稿"}</button>
  </fieldset><ErrorBox error={command.error} /></form></Box>;
}

function CoursePanel({ id, onChanged, close, onUnauthorized }: { id: string; onChanged: () => void; close: () => void; onUnauthorized: (error: CApiError) => void }) {
  const { userId } = useWorkspace(); const cache = useQueryClient();
  const detail = useQuery({ queryKey: ["c-governance-course", userId, id], queryFn: async () => { try { return await api.course(id); } catch (error) { if (unauthorized(error)) onUnauthorized(error); throw error; } }, ...querySettings });
  const data = detail.isSuccess && !detail.isFetching ? detail.data : undefined;
  const [reason, setReason] = useState(""); const command = useCommand(onUnauthorized);
  const [initialized, setInitialized] = useState(false);
  const [intent, setIntent] = useState<Pick<Schema["TransitionCourse"], "action" | "expected_version"> | null>(null);
  const [notice, setNotice] = useState("");
  const currentAction = data?.status === "draft" ? "publish" : data?.status === "active" ? "end" : null;
  if (!initialized && data) {
    setInitialized(true);
    if (currentAction) setIntent({ action: currentAction, expected_version: data.lock_version });
  }
  const changed = Boolean(data && intent && (intent.action !== currentAction || intent.expected_version !== data.lock_version));
  async function refresh() {
    const latest = await detail.refetch();
    if (!latest.isSuccess || !intent) return;
    const action = latest.data.status === "draft" ? "publish" : latest.data.status === "active" ? "end" : null;
    if (action === intent.action) {
      setIntent({ ...intent, expected_version: latest.data.lock_version });
      setNotice("最新课程设置已读取，理由已保留；请核对后重新确认。");
    } else {
      setIntent(null); setReason(""); command.reset();
      setNotice(latest.data.status === "active" ? "课程已经发布，原发布确认已关闭。若需结束课程，请开始新的结束确认。" : "课程已经结束，原操作确认已关闭。");
    }
  }
  function beginNextAction() {
    if (!data || !currentAction || command.busy) return;
    setReason(""); setNotice(""); command.reset();
    setIntent({ action: currentAction, expected_version: data.lock_version });
  }
  function submit(event: FormEvent) {
    event.preventDefault(); if (!data || !intent || changed || !reason.trim() || conflictNeedsRefresh(command, detail.dataUpdatedAt)) return;
    const body: Schema["TransitionCourse"] = { ...intent, reason: reason.trim() };
    void command.run(body, (key) => api.transitionCourse(id, body, key), (result) => {
      cache.setQueryData(["c-governance-course", userId, id], result); setReason(""); setIntent(null);
      setNotice(body.action === "publish" ? "发布已保存。如需结束课程，请开始新的结束确认。" : "课程结束操作已保存。"); onChanged();
    });
  }
  return <Box title="课程详情" action={<button type="button" className={styles.button} onClick={close}>关闭详情</button>}><div className={styles.panelBody}>
    <button className={styles.button} type="button" disabled={command.busy || detail.isFetching} onClick={() => void refresh()}>刷新详情</button>
    {detail.isFetching && <p role="status">正在读取课程详情…</p>}<ErrorBox error={detail.error} />
    {data && <><h3>{data.name}</h3><p>{tr("{0} · {1} · {2} · 版本 {3}", { 0: data.code, 1: data.semester, 2: courseStatuses[data.status], 3: data.lock_version })}</p><p>{tr("负责教师：{0} · 项目截止：{1}", { 0: data.owner_id, 1: formatDateTime(data.project_deadline ?? undefined) })}</p>
      <p>{tr("组队方式：{0} · 组员人数：{1}–{2} · 组队截止：{3}", { 0: data.grouping_mode === "free" ? "自由组队" : "审批组队", 1: data.min_group_size, 2: data.max_group_size, 3: formatDateTime(data.formation_deadline ?? undefined) })}</p>
      {data.invite_code && <Notice>课程邀请码：<strong>{data.invite_code}</strong>{data.invite_revoked_at ? "（已撤销）" : "。加入课程流程尚待对接，此处不代表加入操作已可用。"}</Notice>}<History items={data.history} /></>}
    {changed && <Notice>课程状态或版本已变化，当前操作已暂停。请刷新详情并核对；填写的理由已保留。</Notice>}
    {notice && <Notice>{notice}</Notice>}
    {intent && <form className={styles.stack} onSubmit={submit}><Field label="变更理由"><textarea className={styles.textarea} required maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} disabled={command.busy} /></Field>
      <Notice>{intent.action === "publish" ? "发布会激活课程并生成唯一邀请码，请确认课程设置。" : "结束后课程将停止活动，邀请码会撤销。"}</Notice>
      <button className={styles.primaryButton} type="submit" disabled={!data || changed || command.busy || !reason.trim() || conflictNeedsRefresh(command, detail.dataUpdatedAt)}>{command.busy ? "正在提交…" : intent.action === "end" ? "确认结束课程" : "确认发布课程"}</button></form>}
    {!intent && data && currentAction && <button className={styles.button} type="button" disabled={command.busy} onClick={beginNextAction}>{currentAction === "end" ? "开始结束确认" : "开始发布确认"}</button>}
    <ErrorBox error={command.error} />
  </div></Box>;
}

function CoursesPage() {
  const { userId } = useWorkspace(); const cache = useQueryClient(); const { query, updateQuery } = useUrlQuery();
  const [denied, setDenied] = useState<CApiError | null>(null);
  const page = pageNumber(query.get("page")); const status = choice(query.get("status"), courseStatuses);
  const filters: CourseQuery = { page, page_size: 10, q: query.get("q") || undefined, semester: query.get("semester") || undefined, status };
  const list = useQuery({ queryKey: ["c-governance-courses", userId, filters], queryFn: () => api.courses(filters), enabled: !denied, ...querySettings });
  const result = !denied && list.isSuccess && !list.isFetching ? list.data : undefined; const id = selected(query.get("course"));
  const refresh = () => { void list.refetch().then((current) => { if (current.isSuccess) setDenied(null); }); };
  const changed = () => { void cache.invalidateQueries({ queryKey: ["c-governance-courses", userId] }); };
  return <><Header title="课程管理" description="管理课程草稿、发布和结束，操作需要填写理由，并记录历史。" action={<button type="button" className={styles.button} onClick={refresh}>刷新课程</button>} />
    <form key={query.toString()} className={styles.filters} onSubmit={(event) => { event.preventDefault(); const input = new FormData(event.currentTarget); updateQuery({ q: inputValue(input, "q") || null, semester: inputValue(input, "semester") || null, status: inputValue(input, "status") || null, page: null, course: null }); }}>
      <Field label="搜索课程"><input className={styles.input} name="q" maxLength={200} defaultValue={filters.q ?? ""} /></Field><Field label="筛选学期"><input className={styles.input} name="semester" maxLength={64} defaultValue={filters.semester ?? ""} /></Field><Field label="课程状态"><select className={styles.select} name="status" aria-label="课程状态" defaultValue={status ?? ""}><option value="">全部</option>{Object.entries(courseStatuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field><button type="submit" className={styles.primaryButton}>查询课程</button><button type="button" className={styles.button} onClick={() => updateQuery({ q: null, semester: null, status: null, page: null, course: null })}>重置</button>
    </form>{list.isFetching && <p role="status">正在读取课程…</p>}<ErrorBox error={denied ?? list.error} retry={refresh} />
    {result && <><Box><Table><thead><tr><th>课程编号</th><th>名称</th><th>学院 / 学期</th><th>状态</th><th>操作</th></tr></thead><tbody>{result.items.map((item) => <tr key={item.id}><td>{item.code}</td><td>{item.name}</td><td>{item.college} / {item.semester}</td><td>{courseStatuses[item.status]}</td><td><button type="button" className={styles.button} onClick={() => updateQuery({ course: item.id, create: null })}>查看课程</button></td></tr>)}</tbody></Table>{!result.items.length && <Empty />}<Pager page={page} total={result.total} change={(next) => updateQuery({ page: String(next), course: null })} /></Box>
      <button type="button" className={styles.button} onClick={() => updateQuery({ create: query.get("create") === "1" ? null : "1", course: null })}>{query.get("create") === "1" ? "收起创建表单" : "新建课程"}</button>
    </>}
    {!denied && !unauthorized(list.error) && query.get("create") === "1" && <div hidden={!result}><CourseCreate key={userId} canSubmit={Boolean(result)} onUnauthorized={setDenied} onCreated={(course) => { updateQuery({ course: course.id, create: null, page: null, q: null, semester: null, status: null }); changed(); }} /></div>}
    {!denied && id && !unauthorized(list.error) && <div hidden={!result}><CoursePanel key={`${userId}:${id}`} id={id} onChanged={changed} onUnauthorized={setDenied} close={() => updateQuery({ course: null })} /></div>}
  </>;
}

function AccessPanel({ id, onChanged, close, onUnauthorized }: { id: string; onChanged: () => void; close: () => void; onUnauthorized: (error: CApiError) => void }) {
  const { userId } = useWorkspace(); const cache = useQueryClient(); const command = useCommand(onUnauthorized);
  const detail = useQuery({ queryKey: ["c-governance-request", userId, id], queryFn: async () => { try { return await api.accessRequest(id); } catch (error) { if (unauthorized(error)) onUnauthorized(error); throw error; } }, ...querySettings });
  const data = detail.isSuccess && !detail.isFetching ? detail.data : undefined;
  const [reason, setReason] = useState(""); const [expiry, setExpiry] = useState<string | null>(null); const [decision, setDecision] = useState<"approved" | "rejected">("approved");
  const requestExpired = useExpiredAt(data?.status === "pending" ? data.requested_expires_at : undefined);
  function submit(event: FormEvent) {
    event.preventDefault(); if (!data || data.status !== "pending") return;
    if (decision === "approved" && Date.parse(data.requested_expires_at) <= Date.now()) return;
    const expires = decision === "approved" ? isoTime(expiry ?? localTime(data.requested_expires_at)) : undefined;
    if (decision === "approved" && !expires) return;
    const body: Schema["DecideAccessRequest"] = { decision, reason: reason.trim(), expected_version: data.lock_version, expires_at: expires ?? null };
    void command.run(body, (key) => api.decideAccess(id, body, key), (result) => { cache.setQueryData(["c-governance-request", userId, id], result); setReason(""); onChanged(); });
  }
  return <Box title="访问申请详情" action={<button className={styles.button} type="button" onClick={close}>关闭详情</button>}><div className={styles.panelBody}>
    <button className={styles.button} type="button" disabled={detail.isFetching || command.busy} onClick={() => void detail.refetch()}>刷新详情</button>{detail.isFetching && <p role="status">正在读取申请详情…</p>}<ErrorBox error={detail.error} />
    {data && <><p>{tr("申请人：{0}", { 0: data.applicant_id })}</p><p>{tr("申请理由：{0}", { 0: data.reason })}</p><p>{tr("状态：{0} · 版本 {1}", { 0: requestStatuses[data.status], 1: data.lock_version })}</p><p>{tr("访问范围：{0} / {1} · 只读 · 所属项目 {2}", { 0: targetTypes[data.scope.resource_type], 1: data.scope.resource_id, 2: data.scope.project_id })}</p><p>{tr("申请截止：{0}", { 0: formatDateTime(data.requested_expires_at) })}</p>
      {data.status === "approved" && <Notice>{tr("此处显示审批结果；实际访问还需通过权限检查。{0}", { 0: data.approval_expired ? "授权期限已过。" : tr("批准截止：{0}", { 0: formatDateTime(data.approved_expires_at ?? undefined) }) })}</Notice>}<History items={data.history} /></>}
    {requestExpired && <Notice>申请期限已过，无法批准；可填写理由拒绝此申请。</Notice>}
    {(!data || data.status === "pending") && <form className={styles.stack} onSubmit={submit}><Field label="审批决定"><select className={styles.select} aria-label="审批决定" value={decision} disabled={command.busy} onChange={(event) => setDecision(event.target.value as "approved" | "rejected")}><option value="approved" disabled={requestExpired}>批准只读访问</option><option value="rejected">拒绝</option></select></Field>
      {decision === "approved" && <><Field label="批准截止时间"><input className={styles.input} type="datetime-local" required value={expiry ?? (data ? localTime(data.requested_expires_at) : "")} max={data ? localTime(data.requested_expires_at) : undefined} disabled={command.busy || requestExpired} onChange={(event) => setExpiry(event.target.value)} /></Field><Notice>批准后按申请范围授予只读访问，到期后自动失效。</Notice></>}
      <Field label="审批理由"><textarea className={styles.textarea} required maxLength={2000} value={reason} disabled={command.busy} onChange={(event) => setReason(event.target.value)} /></Field><button className={styles.primaryButton} type="submit" disabled={!data || command.busy || !reason.trim() || (decision === "approved" && requestExpired) || conflictNeedsRefresh(command, detail.dataUpdatedAt)}>{command.busy ? "正在提交…" : "确认审批决定"}</button></form>}
    <ErrorBox error={command.error} />
  </div></Box>;
}

function AccessPage() {
  const { userId } = useWorkspace(); const cache = useQueryClient(); const { query, updateQuery } = useUrlQuery();
  const [denied, setDenied] = useState<CApiError | null>(null);
  const page = pageNumber(query.get("page")); const status = choice(query.get("status"), requestStatuses);
  const filters: AccessQuery = { page, page_size: 10, status };
  const list = useQuery({ queryKey: ["c-governance-requests", userId, filters], queryFn: () => api.accessRequests(filters), enabled: !denied, ...querySettings });
  const data = !denied && list.isSuccess && !list.isFetching ? list.data : undefined; const id = selected(query.get("request"));
  const refresh = () => { void list.refetch().then((current) => { if (current.isSuccess) setDenied(null); }); };
  return <><Header title="访问审批" description="审批精确的项目、任务或证据只读范围；不会扩大申请范围。" action={<button type="button" className={styles.button} onClick={refresh}>刷新申请</button>} />
    <Field label="申请状态"><select className={styles.select} aria-label="申请状态" value={status ?? ""} onChange={(event) => updateQuery({ status: event.target.value || null, page: null, request: null })}><option value="">全部</option>{Object.entries(requestStatuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
    {list.isFetching && <p role="status">正在读取访问申请…</p>}<ErrorBox error={denied ?? list.error} retry={refresh} />
    {data && <Box><Table><thead><tr><th>申请人</th><th>申请理由</th><th>范围</th><th>状态</th><th>申请截止</th><th>操作</th></tr></thead><tbody>{data.items.map((item) => <tr key={item.id}><td>{item.applicant_id}</td><td>{item.reason}</td><td>{tr("{0} · 只读", { 0: item.scope.resource_type })}</td><td>{requestStatuses[item.status]}</td><td>{formatDateTime(item.requested_expires_at)}</td><td><button type="button" className={styles.button} onClick={() => updateQuery({ request: item.id })}>查看申请</button></td></tr>)}</tbody></Table>{!data.items.length && <Empty />}<Pager page={page} total={data.total} change={(next) => updateQuery({ page: String(next), request: null })} /></Box>}
    {!denied && id && !unauthorized(list.error) && <div hidden={!data}><AccessPanel key={`${userId}:${id}`} id={id} onUnauthorized={setDenied} close={() => updateQuery({ request: null })} onChanged={() => { void cache.invalidateQueries({ queryKey: ["c-governance-requests", userId] }); }} /></div>}
  </>;
}

function AuditPanel({ id, close, onDenied }: { id: string; close: () => void; onDenied: (error: CApiError) => void }) {
  const { userId } = useWorkspace();
  const detail = useQuery({ queryKey: ["c-governance-audit", userId, id], queryFn: () => readWithAccessCheck(() => api.auditLog(id), onDenied), ...querySettings });
  const item = detail.isSuccess && !detail.isFetching ? detail.data : undefined;
  const actorDisplay = item?.actor_id ?? tr("系统");
  const roleDisplay = item?.actor_role ? tr(auditRoles[item.actor_role]) : tr("未记录");
  return <Box title="日志详情" action={<button type="button" className={styles.button} onClick={close}>关闭详情</button>}><div className={styles.panelBody}>
    {detail.isFetching && <p role="status">正在读取日志详情…</p>}<ErrorBox error={detail.error} retry={() => void detail.refetch()} label="重试详情" />
    {item && <>
      <p>{item.action} · {tr(auditResults[item.result])} · {formatDateTime(item.occurred_at)}</p>
      <p>{tr("操作人：{0}", { 0: `${actorDisplay} / ${roleDisplay}` })}</p>
      <p>{tr("目标：{0} / {1}", { 0: describeAuditTargetType(item.target_type), 1: item.target_id ?? tr("系统") })}</p>
      <p>{tr("理由：{0}", { 0: item.reason ?? tr("未记录") })}</p>
      <h3>变更前</h3><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{JSON.stringify(item.before, null, 2)}</pre>
      <h3>变更后</h3><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{JSON.stringify(item.after, null, 2)}</pre>
      {item.metadata_redacted && <small>仅显示可公开的变更字段。</small>}
    </>}
  </div></Box>;
}

function BusinessLogsPage() {
  const { userId } = useWorkspace(); const { query, updateQuery } = useUrlQuery();
  const [denied, setDenied] = useState<CApiError | null>(null);
  function block(error: CApiError) { setDenied(error); if (query.has("log")) updateQuery({ log: null }); }
  const page = pageNumber(query.get("page")); const resultFilter = choice(query.get("result"), auditResults);
  const rawTargetType = query.get("target_type")?.trim() ?? "";
  const targetTypeFilter = rawTargetType.length >= 1 && rawTargetType.length <= 60 ? rawTargetType : undefined;
  const rawTargetId = query.get("target_id")?.trim() ?? "";
  const targetIdFilter = rawTargetId.length >= 1 && rawTargetId.length <= 120 ? rawTargetId : undefined;
  const filters: AuditQuery = { page, page_size: 10, actor_id: selected(query.get("actor")), actor_role: choice(query.get("actor_role"), auditRoles), target_type: targetTypeFilter, target_id: targetIdFilter, action: query.get("action") || undefined, result: resultFilter, since: isoTime(query.get("since") ?? ""), until: isoTime(query.get("until") ?? "") };
  const targetTypeOptions = useMemo(() => {
    const entries = Object.entries(AUDIT_TARGET_TYPE_LABELS).map(([value]) => [value, describeAuditTargetType(value)] as const);
    if (filters.target_type && !Object.hasOwn(AUDIT_TARGET_TYPE_LABELS, filters.target_type)) {
      entries.push([filters.target_type, describeAuditTargetType(filters.target_type)] as const);
    }
    return entries;
  }, [filters.target_type]);
  // Independent actor/page/detail navigation must not remount and erase this draft.
  // Back/Forward or reset still restores the fields when their own URL values change.
  const formKey = JSON.stringify([filters.actor_role, filters.target_type, filters.action, filters.result, filters.since, filters.until]);
  const list = useQuery({ queryKey: ["c-governance-audits", userId, filters], queryFn: () => readWithAccessCheck(() => api.auditLogs(filters), block), enabled: !denied, ...querySettings });
  const data = list.isSuccess && !list.isFetching ? list.data : undefined; const id = selected(query.get("log"));
  if (denied) return <ErrorBox error={denied} retry={() => window.location.reload()} label="重新验证管理权限" />;
  return <><Header title="全站业务日志" description="查询全站业务审计服务提供的操作、历史角色、对象与变更摘要；来源未接通时显示不可用。" action={<button className={styles.button} type="button" onClick={() => void list.refetch()}>刷新日志</button>} />
    <UserSelect label="操作人" value={filters.actor_id ?? ""} onUnauthorized={block} onChange={(value) => updateQuery({ actor: value || null, page: null, log: null })} />
    <form key={formKey} className={styles.filters} onSubmit={(event) => { event.preventDefault(); const input = new FormData(event.currentTarget); const targetType = inputValue(input, "target_type"); updateQuery({ action: inputValue(input, "action") || null, actor_role: inputValue(input, "actor_role") || null, target_type: targetType || null, target_id: targetType === (filters.target_type ?? "") ? filters.target_id ?? null : null, result: inputValue(input, "result") || null, since: isoTime(inputValue(input, "since")) || null, until: isoTime(inputValue(input, "until")) || null, page: null, log: null }); }}>
      <Field label="操作时角色"><select className={styles.select} name="actor_role" aria-label="操作时角色" defaultValue={filters.actor_role ?? ""}><option value="">全部角色</option>{Object.entries(auditRoles).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field><Field label="对象类型"><select className={styles.select} name="target_type" aria-label="对象类型" defaultValue={filters.target_type ?? ""}><option value="">全部对象</option>{targetTypeOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
      <Field label="操作类型"><input className={styles.input} name="action" maxLength={120} defaultValue={filters.action ?? ""} /></Field><Field label="操作结果"><select className={styles.select} name="result" aria-label="操作结果" defaultValue={resultFilter ?? ""}><option value="">全部</option><option value="success">成功</option><option value="failure">失败</option><option value="denied">拒绝</option></select></Field>
      <Field label="开始时间"><input className={styles.input} type="datetime-local" name="since" defaultValue={filters.since ? localTime(filters.since) : ""} /></Field><Field label="结束时间"><input className={styles.input} type="datetime-local" name="until" defaultValue={filters.until ? localTime(filters.until) : ""} /></Field><button className={styles.primaryButton} type="submit">查询日志</button><button className={styles.button} type="button" onClick={(event) => { event.currentTarget.form?.reset(); updateQuery({ actor: null, actor_role: null, target_type: null, target_id: null, action: null, result: null, since: null, until: null, page: null, log: null }); }}>重置</button>
    </form>{list.isFetching && <p role="status">正在读取审计记录…</p>}<ErrorBox error={list.error} retry={() => void list.refetch()} />
    {filters.target_id && <Notice>{tr("当前对象：{0} ", { 0: filters.target_id })}<button className={styles.button} type="button" onClick={() => updateQuery({ target_id: null, page: null, log: null })}>清除对象筛选</button></Notice>}
    {data && <Box><Table><thead><tr><th>时间</th><th>操作人 / 角色</th><th>操作</th><th>对象</th><th>结果</th><th>理由</th><th>详情</th></tr></thead><tbody>{data.items.map((item) => {
      const actorText = item.actor_id ?? tr("系统");
      const roleLabel = item.actor_role ? tr(auditRoles[item.actor_role]) : tr("未记录");
      return <tr key={item.id}><td>{formatDateTime(item.occurred_at)}</td><td>{actorText} / {roleLabel}</td><td>{item.action}</td><td>{describeAuditTargetType(item.target_type)} {item.target_id && <button className={styles.button} type="button" onClick={() => updateQuery({ target_type: item.target_type, target_id: item.target_id ?? null, page: null, log: null })}>筛选此对象</button>}</td><td><Badge tone={item.result === "success" ? "green" : item.result === "denied" ? "amber" : "red"}>{tr(auditResults[item.result])}</Badge></td><td>{item.reason ?? tr("未记录")}</td><td><button className={styles.button} type="button" onClick={() => updateQuery({ log: item.id })}>查看日志</button></td></tr>;
    })}</tbody></Table>{!data.items.length && <Empty />}<Pager page={page} total={data.total} change={(next) => updateQuery({ page: String(next), log: null })} /></Box>}
    {id && data && <AuditPanel key={`${userId}:${id}`} id={id} close={() => updateQuery({ log: null })} onDenied={block} />}
  </>;
}

function authActor(value: string | null) { return value === "system" ? "系统" : value ?? "未记录"; }
const authResults = { success: "成功", failure: "失败", unknown: "未识别结果" } as const;

function AuthLogsPage() {
  const { userId } = useWorkspace(); const { query, updateQuery } = useUrlQuery();
  const [denied, setDenied] = useState<CApiError | null>(null);
  const page = pageNumber(query.get("auth_page"));
  const filters: AuthAuditQuery = { page, page_size: 10, action: choice(query.get("auth_action"), authActions),
    result: choice(query.get("auth_result"), { success: "成功", failure: "失败" }),
    actor_id: query.get("auth_actor") === "system" ? "system" : selected(query.get("auth_actor")), target_user_id: selected(query.get("auth_target")),
    since: isoTime(query.get("auth_since") ?? ""), until: isoTime(query.get("auth_until") ?? "") };
  const rawId = query.get("auth_log"); const id = rawId && /^[A-Za-z0-9_-]{1,64}$/.test(rawId) ? rawId : undefined;
  function block(error: CApiError) { setDenied(error); updateQuery({ auth_log: null }); }
  const list = useQuery({ queryKey: ["c-auth-audits", userId, filters], queryFn: async () => { try { return await api.authAuditLogs(filters); } catch (error) { if (unauthorized(error)) block(error); throw error; } }, enabled: !denied, ...querySettings });
  const data = !denied && list.isSuccess && !list.isFetching ? list.data : undefined;
  const detail = useQuery({ queryKey: ["c-auth-audit", userId, id], queryFn: async () => { try { return await api.authAuditLog(id!); } catch (error) { if (unauthorized(error)) block(error); throw error; } }, enabled: Boolean(id && data), ...querySettings });
  const item = data && detail.isSuccess && !detail.isFetching ? detail.data : undefined;
  const formKey = JSON.stringify([filters.action, filters.result, filters.since, filters.until]);
  async function refresh() {
    const result = await list.refetch();
    if (result.isSuccess) { setDenied(null); if (id && !denied) await detail.refetch(); }
  }
  const updateFilters = (patch: Record<string, string | null>) => updateQuery({ ...patch, auth_page: null, auth_log: null });
  return <>
    <Header title="认证日志" description="来源：认证服务已保存的认证、注册和账号管理事件；不包含全站业务操作。" action={<button className={styles.button} type="button" disabled={list.isFetching || detail.isFetching} onClick={() => void refresh()}>刷新认证日志</button>} />
    <Notice>认证来源只记录事件、结果和变更字段名；操作时角色、操作理由、变更前后值均未记录。</Notice>
    <ErrorBox error={denied ?? list.error} retry={() => void refresh()} />
    {list.isFetching && <p role="status">正在读取认证日志…</p>}
    {!denied && <>
      <div className={styles.formGrid}>
        <UserSelect label="认证操作人" includeSystem value={filters.actor_id ?? ""} onChange={(value) => updateFilters({ auth_actor: value || null })} onUnauthorized={block} />
        <UserSelect label="目标账号" value={filters.target_user_id ?? ""} onChange={(value) => updateFilters({ auth_target: value || null })} onUnauthorized={block} />
      </div>
      <small>{tr("账号选项来自当前用户目录，仅用于筛选已记录的标识，不代表事件发生时的角色或资料。{0}{1}", { 0: filters.actor_id && tr(" 当前操作人筛选：{0}。", { 0: authActor(filters.actor_id) }), 1: filters.target_user_id && tr(" 当前目标账号筛选：{0}。", { 0: filters.target_user_id }) })}</small>
      <form key={formKey} className={styles.filters} onSubmit={(event) => { event.preventDefault(); const input = new FormData(event.currentTarget); updateFilters({ auth_action: inputValue(input, "action") || null, auth_result: inputValue(input, "result") || null, auth_since: isoTime(inputValue(input, "since")) || null, auth_until: isoTime(inputValue(input, "until")) || null }); }}>
        <Field label="认证事件"><select className={styles.select} name="action" defaultValue={filters.action ?? ""}><option value="">全部认证事件</option>{Object.entries(authActions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
        <Field label="认证结果"><select className={styles.select} name="result" defaultValue={filters.result ?? ""}><option value="">全部结果</option><option value="success">成功</option><option value="failure">失败</option></select></Field>
        <Field label="认证开始时间"><input className={styles.input} type="datetime-local" name="since" defaultValue={filters.since ? localTime(filters.since) : ""} /></Field>
        <Field label="认证结束时间"><input className={styles.input} type="datetime-local" name="until" defaultValue={filters.until ? localTime(filters.until) : ""} /></Field>
        <button className={styles.primaryButton} type="submit">查询认证日志</button><button className={styles.button} type="button" onClick={(event) => { event.currentTarget.form?.reset(); updateFilters({ auth_actor: null, auth_target: null, auth_action: null, auth_result: null, auth_since: null, auth_until: null }); }}>重置认证筛选</button>
      </form>
      <small>时间使用本地时区输入；查询包含开始时间、不包含结束时间。</small>
      {data && <Box><Table><thead><tr><th>时间</th><th>记录的操作人标识</th><th>认证事件</th><th>目标账号标识</th><th>结果</th><th>详情</th></tr></thead><tbody>{data.items.map((row) => <tr key={row.id}><td>{formatDateTime(row.occurred_at)}</td><td>{authActor(row.actor_id)}</td><td>{row.action === "unrecognized" ? "未识别认证事件" : authActions[row.action]}</td><td>{row.target_user_id ?? "未记录"}</td><td>{authResults[row.result]}</td><td><button className={styles.button} type="button" onClick={() => updateQuery({ auth_log: row.id })}>查看认证日志</button></td></tr>)}</tbody></Table>{!data.items.length && <Empty>没有符合条件的认证日志</Empty>}<Pager page={data.page} total={data.total} change={(next) => updateQuery({ auth_page: String(next), auth_log: null })} /></Box>}
      {id && data && <Box title="认证日志详情" action={<button className={styles.button} type="button" onClick={() => updateQuery({ auth_log: null })}>关闭认证详情</button>}><div className={styles.panelBody}>
        {detail.isFetching && <p role="status">正在读取认证日志详情…</p>}<ErrorBox error={detail.error} retry={() => void detail.refetch()} label="重试认证详情" />
        {item && <><p>来源：认证日志（仅认证与账号管理）</p><p>{tr("事件：{0}", { 0: item.action === "unrecognized" ? "未识别认证事件" : authActions[item.action] })}</p><p>{tr("结果：{0} · {1}", { 0: authResults[item.result], 1: formatDateTime(item.occurred_at) })}</p><p>{tr("记录的操作人标识：{0}", { 0: authActor(item.actor_id) })}</p><p>{tr("记录的目标账号标识：{0}", { 0: item.target_user_id ?? "未记录" })}</p><h3>已记录的变更字段名</h3>{item.changed_fields.length ? <ul>{item.changed_fields.map((field, index) => <li key={`${index}:${field}`}>{field}</li>)}</ul> : <p>没有可展示的变更字段名；不能据此判断是否修改过数据。</p>}{item.metadata_redacted && <Notice>部分来源元数据已隐藏，不显示其原始内容。</Notice>}<p>操作时角色：未记录</p><p>操作理由：未记录</p><p>变更前值：未记录</p><p>变更后值：未记录</p></>}
      </div></Box>}
    </>}
  </>;
}

function SharedLogsPage() {
  const { userId } = useWorkspace();
  const { query, updateQuery } = useUrlQuery();
  const [denied, setDenied] = useState<CApiError | null>(null);
  const page = pageNumber(query.get("shared_page"));
  const filters: SharedAuditQuery = {
    page, page_size: 10, actor_id: selected(query.get("shared_actor")),
    actor_role: (["student", "teacher", "ta", "admin"].includes(query.get("shared_role") ?? "") ? query.get("shared_role") : undefined) as NonNullable<SharedAuditQuery>["actor_role"],
    result: (["success", "failure", "denied"].includes(query.get("shared_result") ?? "") ? query.get("shared_result") : undefined) as NonNullable<SharedAuditQuery>["result"],
    action_prefix: query.get("shared_action") || undefined,
    target_type: query.get("shared_type") || undefined, target_id: query.get("shared_target") || undefined,
    since: query.get("shared_since") || undefined, until: query.get("shared_until") || undefined,
  };
  const result = useQuery({
    queryKey: ["c-shared-audit", userId, filters],
    queryFn: async () => {
      try { return await api.sharedAuditEvents(filters); }
      catch (error) { if (unauthorized(error)) setDenied(error); throw error; }
    },
    enabled: !denied, ...querySettings,
  });
  const data = !denied && result.isSuccess && !result.isFetching ? result.data : undefined;
  async function refresh() { if ((await result.refetch()).isSuccess) setDenied(null); }
  const [error, setError] = useState("");
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const type = inputValue(form, "type"), target = inputValue(form, "target");
    if (Boolean(type) !== Boolean(target)) { setError("请同时填写对象类型和标识。"); return; }
    const since = isoTime(inputValue(form, "since")), until = isoTime(inputValue(form, "until"));
    if (since && until && since >= until) { setError("结束时间须晚于开始时间。"); return; }
    setError("");
    updateQuery({shared_action: inputValue(form, "prefix") || null, shared_type: type || null, shared_target: target || null,
      shared_role: inputValue(form, "role") || null, shared_result: inputValue(form, "result") || null,
      shared_since: since || null, shared_until: until || null, shared_page: null});
  }
  return <>
    <Header title="共享服务操作记录" description="按操作时角色和执行结果查询共享服务的操作记录。"
      action={<button className={styles.button} type="button" disabled={result.isFetching} onClick={() => void refresh()}>刷新操作记录</button>} />
    <ErrorBox error={denied ?? result.error} retry={() => void refresh()} />
    {result.isFetching && <p role="status">正在读取操作记录…</p>}
    {!denied && <>
    <UserSelect label="筛选操作人" value={filters.actor_id || ""} onUnauthorized={setDenied} onChange={(value) => updateQuery({shared_actor: value || null, shared_page: null})}/>
    <form className={styles.filters} key={JSON.stringify([filters.action_prefix, filters.target_type, filters.target_id, filters.actor_role, filters.result, filters.since, filters.until])} onSubmit={search}>
      <Field label="操作时角色"><select className={styles.select} name="role" defaultValue={filters.actor_role || ""}><option value="">全部角色</option>{(["student", "teacher", "ta", "admin"] as const).map((role) => <option key={role} value={role}>{auditRoles[role]}</option>)}</select></Field>
      <Field label="执行结果"><select className={styles.select} name="result" defaultValue={filters.result || ""}><option value="">全部结果</option><option value="success">成功</option><option value="failure">失败</option><option value="denied">拒绝</option></select></Field>
      <Field label="操作前缀"><input className={styles.input} name="prefix" maxLength={120} defaultValue={filters.action_prefix || ""}/></Field>
      <Field label="对象类型"><input className={styles.input} name="type" maxLength={60} defaultValue={filters.target_type || ""}/></Field>
      <Field label="对象标识"><input className={styles.input} name="target" maxLength={120} defaultValue={filters.target_id || ""}/></Field>
      <Field label="起始时间"><input className={styles.input} name="since" type="datetime-local" defaultValue={filters.since ? localTime(filters.since) : ""}/></Field>
      <Field label="截止时间（不含）"><input className={styles.input} name="until" type="datetime-local" defaultValue={filters.until ? localTime(filters.until) : ""}/></Field>
      <button type="submit" className={styles.primaryButton}>查询操作记录</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {data && <Box><Table><thead><tr><th>时间</th><th>操作</th><th>操作人</th><th>对象</th><th>详情</th></tr></thead><tbody>
      {data.items.map((row) => <tr key={row.id}><td>{formatDateTime(row.occurred_at)}</td><td>{row.action}</td>
        <td>{row.actor_id || "系统"} · {row.actor_role ? auditRoles[row.actor_role as keyof typeof auditRoles] ?? row.actor_role : "未记录角色"}</td><td>{row.target_type} / {row.target_id}</td><td><details>
          <summary>查看操作详情</summary><p>{tr("执行结果：{0}", { 0: ({ success: "成功", failure: "失败", denied: "拒绝" } as Record<string, string>)[row.result] ?? row.result })}</p><p>{tr("理由：{0}", { 0: row.reason ?? "未记录" })}</p>
          <h3>变更前</h3><pre>{row.before === null ? "无可展示的快照" : JSON.stringify(row.before, null, 2)}</pre>
          <h3>变更后</h3><pre>{row.after === null ? "无可展示的快照" : JSON.stringify(row.after, null, 2)}</pre>
          {row.metadata_redacted && <small>仅显示可公开的变更字段。</small>}
        </details></td></tr>)}
    </tbody></Table>{!data.items.length && <Empty>没有符合条件的操作记录</Empty>}
    <Pager page={data.page} total={data.total} change={(next) => updateQuery({shared_page: String(next)})}/></Box>}
    </>}
  </>;
}

export function MyAccessRequests({ userId }: { userId: string }) {
  const tr = useUiText();
  const [open, setOpen] = useState(false);
  return (
    <section aria-label={tr("我的访问申请")} className="overflow-hidden rounded-xl border border-border bg-white shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="hidden size-8 shrink-0 place-items-center rounded-lg bg-[var(--gp-action-soft)] text-primary sm:grid">
            <KeyRound size={15} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[var(--gp-ink)]">{tr("跨项目只读访问申请")}</h2>
            <p className="mt-0.5 text-[11px] leading-4 text-[var(--gp-ink-soft)]">
              {tr("申请临时只读查看其他项目任务或证据，并追踪审批状态。")}
            </p>
          </div>
        </div>
        <button
          className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-lg border border-border bg-white px-3 text-xs font-semibold text-[var(--gp-ink)] shadow-2xs transition hover:bg-slate-50"
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {tr("我的访问申请")}
          <ChevronDown size={13} aria-hidden="true" className={`transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      </div>
      {open && (
        <div className="border-t border-border bg-slate-50/40 p-4">
          <ApplicantPanel userId={userId} />
        </div>
      )}
    </section>
  );
}

function ApplicantPanel({ userId }: { userId: string }) {
  const tr = useUiText();
  const [page, setPage] = useState(1);
  const [kind, setKind] = useState<"task" | "evidence" | "project">("task");
  const [denied, setDenied] = useState<CApiError | null>(null);
  const [feedback, setFeedback] = useState("");
  const command = useCommand(setDenied);
  const cache = useQueryClient();
  const list = useQuery({ queryKey: ["c-own-access", userId, page], queryFn: () =>
    readWithAccessCheck(() => api.ownAccessRequests(page), setDenied), enabled: !denied, ...querySettings });
  const data = !denied && list.isSuccess && !list.isFetching ? list.data : undefined;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = event.currentTarget;
    const form = new FormData(target);
    const projectId = inputValue(form, "project"), resourceId = kind === "project" ? projectId : inputValue(form, "resource");
    const expires = isoTime(inputValue(form, "expiry"));
    if (!expires || Date.parse(expires) <= Date.now()) { setFeedback(tr("请选择未来的截止时间。")); return; }
    const body: Schema["CreateAccessRequest"] = {
      scope: { project_id: projectId, resource_type: kind, resource_id: resourceId, operation: "read" },
      reason: inputValue(form, "reason"), expires_at: expires,
    };
    setFeedback("");
    void command.run(body, (key) => api.requestAccess(body, key), () => {
      target.reset(); setKind("task"); setPage(1); setFeedback(tr("申请已提交，等待管理员审批。"));
      void cache.invalidateQueries({ queryKey: ["c-own-access", userId] });
    });
  }
  if (denied) return <ErrorBox error={denied} retry={() => { setDenied(null); void list.refetch(); }} />;
  const idPattern = "[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}";
  return <Box title={tr("申请只读访问")}><div className={styles.panelBody}>
    <form onSubmit={submit}><fieldset disabled={command.busy} className={styles.filters}>
      <Field label={tr("申请范围")}><select className={styles.select} value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}><option value="task">{tr("任务")}</option><option value="evidence">{tr("证据")}</option><option value="project">{tr("整个项目")}</option></select></Field>
      <Field label={tr("所属项目 ID")}><input className={styles.input} name="project" required pattern={idPattern} /></Field>
      {kind !== "project" && <Field label={kind === "task" ? tr("任务 ID") : tr("证据 ID")}><input className={styles.input} name="resource" required pattern={idPattern} /></Field>}
      <Field label={tr("截止时间")}><input className={styles.input} type="datetime-local" name="expiry" required /></Field>
      <Field label={tr("申请理由")}><textarea className={styles.input} name="reason" maxLength={2000} required /></Field>
      <button className={styles.primaryButton} type="submit">{tr("提交只读申请")}</button>
    </fieldset></form>
    {feedback && <p role="status">{feedback}</p>}<ErrorBox error={command.error ?? list.error} />
    <button className={styles.button} type="button" disabled={list.isFetching} onClick={() => void list.refetch()}>{tr("刷新我的申请")}</button>
    {data && <><ul>{data.items.map((row) => {
      const scope = row.scope, base = `/projects/${scope.project_id}`;
      const href = scope.resource_type === "task" ? `${base}/tasks/${scope.resource_id}` : scope.resource_type === "evidence" ? `${base}/evidence?evidence=${scope.resource_id}` : `${base}/evidence`;
      return <li key={row.id} className="my-2">{tr(targetTypes[scope.resource_type])} {scope.resource_id} · {tr(requestStatuses[row.status])} · {row.reason}
        {row.status === "approved" && <> · {row.approval_expired ? tr("已到期") : <a className="gp-link" href={href}>{tr("查看获批范围")}</a>}</>}</li>;
    })}</ul>{!data.items.length && <Empty>{tr("暂无访问申请")}</Empty>}<Pager page={page} total={data.total} change={setPage}/></>}
  </div></Box>;
}

function LogsPage() {
  const { query, updateQuery } = useUrlQuery();
  const authentication = query.get("source") === "auth";
  const legacyBusinessFilters = ["log", "action", "actor", "actor_role", "target_type", "target_id", "result", "since", "until", "page"];
  const shared = query.get("source") === "shared" || (!query.has("source") && !legacyBusinessFilters.some((key) => query.has(key)));
  return <><div className={styles.actions} aria-label="日志来源"><button className={styles.button} type="button" aria-pressed={authentication} onClick={() => updateQuery({ source: "auth" })}>认证日志</button><button className={styles.button} type="button" aria-pressed={!authentication && !shared} onClick={() => updateQuery({ source: "business" })}>全站业务日志</button><button className={styles.button} type="button" aria-pressed={shared} onClick={() => updateQuery({ source: "shared" })}>共享服务操作记录</button></div>{authentication ? <AuthLogsPage /> : shared ? <SharedLogsPage /> : <BusinessLogsPage />}</>;
}

function costs(value: Record<string, string>) { return Object.entries(value).map(([currency, amount]) => `${currency} ${amount}`).join(" / ") || tr("无费用样本"); }
function metricCost(value: Record<string, string>, unpricedRequests = 0, requests = 0) {
  const formatted = Object.entries(value).map(([currency, amount]) => `${currency} ${amount}`).join(" · ");
  if (formatted) return formatted;
  if (unpricedRequests > 0) return tr("未计价");
  return requests > 0 ? tr("无费用样本") : "—";
}
function number(value: number) { return new Intl.NumberFormat(intlLocale()).format(value); }
function rate(value: number, total: number) { return total ? `${Math.round((value / total) * 100)}%` : "—"; }
function UsageTable({ title, items }: { title: string; items: (Schema["UsageBreakdownDTO"] | Schema["UsageDayDTO"])[] }) {
  const hasSamples = items.some((item) => item.requests > 0 || item.succeeded > 0 || item.failed > 0 || item.input_tokens > 0 || item.output_tokens > 0 || Object.keys(item.cost_by_currency).length > 0);
  return <Box title={title}>{hasSamples ? <Table><thead><tr><th>维度</th><th>请求数</th><th>成功 / 失败</th><th>输入 / 输出 Token</th><th>费用（按币种）</th></tr></thead><tbody>{items.map((item) => <tr key={"key" in item ? item.key : item.date}><td>{"key" in item ? item.key : item.date}</td><td>{item.requests}</td><td>{item.succeeded} / {item.failed}</td><td>{item.input_tokens} / {item.output_tokens}</td><td>{costs(item.cost_by_currency)}{item.unpriced_requests > 0 && tr(" · {0} 次费用未记录", { 0: item.unpriced_requests })}{item.incomplete_token_records > 0 && tr(" · {0} 次 Token 不完整", { 0: item.incomplete_token_records })}</td></tr>)}</tbody></Table> : <Empty>当前范围没有用量样本</Empty>}</Box>;
}
function UsagePage() {
  const { userId } = useWorkspace(); const { query, updateQuery } = useUrlQuery();
  const [denied, setDenied] = useState<CApiError | null>(null);
  const rawDays = Number(query.get("days") ?? 7); const days = rawDays === 30 || rawDays === 90 ? rawDays : 7;
  const filters: UsageQuery = { days, user_id: selected(query.get("user")), feature: query.get("feature") || undefined, model: query.get("model") || undefined };
  // Changing the independent period/user query preserves unsubmitted text filters.
  const formKey = JSON.stringify([filters.feature, filters.model]);
  const result = useQuery({ queryKey: ["c-governance-usage", userId, filters], queryFn: () => readWithAccessCheck(() => api.usage(filters), setDenied), enabled: !denied, ...querySettings });
  const data = result.isSuccess && !result.isFetching ? result.data : undefined;
  if (denied) return <ErrorBox error={denied} retry={() => window.location.reload()} label="重新验证管理权限" />;
  const maxDailyRequests = Math.max(...(data?.daily.map((item) => item.requests) ?? [0]), 1);
  const modelRows = data ? [...data.by_model].sort((left, right) => right.requests - left.requests) : [];
  const featureRows = data ? [...data.by_feature].sort((left, right) => right.requests - left.requests) : [];
  const maxModelRequests = Math.max(...modelRows.map((item) => item.requests), 1);
  return <>
    <Header title="AI 使用情况" description="OpenRouter 模型调用看板，按 UTC 日期聚合真实请求、Token 与费用。" action={<button className={styles.button} type="button" onClick={() => void result.refetch()}><RefreshCw size={15} aria-hidden="true" />刷新用量</button>} />
    <Box className={styles.usageFilterPanel} title="查询范围" action={<span className={styles.muted}>数据来源：OpenRouter 用量记录</span>}>
      <div className={styles.panelBody}>
        <div className={styles.usageToolbar}>
          <div className={styles.actions} aria-label="时间范围">{[7, 30, 90].map((value) => <button key={value} className={`${styles.button} ${days === value ? styles.primaryButton : ""}`} type="button" aria-pressed={days === value} onClick={() => updateQuery({ days: String(value) })}>{tr("最近 {0} 天", { 0: value })}</button>)}</div>
          <span className={styles.subtle}>{data ? `${formatDateTime(data.since)} — ${formatDateTime(data.until)} UTC` : "正在读取范围…"}</span>
        </div>
        <div className={styles.usageFilterGrid}>
          <UserSelect label="使用者" value={filters.user_id ?? ""} onUnauthorized={setDenied} onChange={(value) => updateQuery({ user: value || null })} />
          <form className={styles.usageInlineForm} key={formKey} onSubmit={(event) => { event.preventDefault(); const input = new FormData(event.currentTarget); updateQuery({ feature: inputValue(input, "feature") || null, model: inputValue(input, "model") || null }); }}>
            <Field label="功能"><input className={styles.input} name="feature" maxLength={100} defaultValue={filters.feature ?? ""} placeholder="例如：chat" /></Field>
            <Field label="模型"><input className={styles.input} name="model" maxLength={160} defaultValue={filters.model ?? ""} placeholder="例如：provider/model" /></Field>
            <div className={styles.usageFormActions}><button className={styles.primaryButton} type="submit"><ListFilter size={15} aria-hidden="true" />查询用量</button><button className={styles.button} type="button" onClick={(event) => { event.currentTarget.form?.reset(); updateQuery({ user: null, feature: null, model: null, days: null }); }}>重置</button></div>
          </form>
        </div>
      </div>
    </Box>
    {result.isFetching && <p role="status">正在读取用量…</p>}<ErrorBox error={result.error} retry={() => void result.refetch()} />
    {data && <>
      <div className={`${styles.metrics} ${styles.usageMetrics}`} aria-label="用量关键指标">
        <Metric label="请求总数" value={number(data.requests)} hint={tr("{0} 次成功 · {1} 次失败", { 0: number(data.succeeded), 1: number(data.failed) })} icon={Activity} />
        <Metric label="总费用" value={metricCost(data.cost_by_currency, data.unpriced_requests, data.requests)} hint="按币种累计已记录费用" icon={Coins} tone="green" />
        <Metric label="总 Token" value={number(data.input_tokens + data.output_tokens)} hint={tr("输入 {0} · 输出 {1}", { 0: number(data.input_tokens), 1: number(data.output_tokens) })} icon={Layers3} tone="blue" />
        <Metric label="成功率" value={rate(data.succeeded, data.requests)} hint="按请求结果统计" icon={Gauge} tone="blue" />
        <Metric label="未计价记录" value={number(data.unpriced_requests)} hint={data.unpriced_requests ? "需要补充费用信息" : "计费记录完整"} icon={CircleAlert} tone={data.unpriced_requests ? "amber" : "green"} />
      </div>
      <Box title="用量汇总">
        <div className={styles.panelBody}>
          <p>{tr("范围：{0} 至 {1}（UTC 日历窗口）", { 0: formatDateTime(data.since), 1: formatDateTime(data.until) })}</p>
          <p>{tr("请求总数：{0} · 成功：{1} · 失败：{2}", { 0: data.requests, 1: data.succeeded, 2: data.failed })}</p>
          <p>{tr("输入 Token：{0} · 输出 Token：{1}", { 0: data.input_tokens, 1: data.output_tokens })}</p>
          <p>{tr("费用：{0}", { 0: costs(data.cost_by_currency) })}</p>
          {data.unpriced_requests > 0 && <p>{tr("{0} 次调用尚无完整计费数据。", { 0: data.unpriced_requests })}</p>}
          {data.incomplete_token_records > 0 && <p>{tr("{0} 次调用的 Token 记录不完整。", { 0: data.incomplete_token_records })}</p>}
          <p>{data.aggregation_scope}</p>
        </div>
      </Box>
      <div className={styles.twoColumns}>
        <Box title="调用趋势" action={<Badge tone="blue">{tr("最近 {0} 天", { 0: days })}</Badge>}>
          <div className={styles.panelBody}>
            <div className={styles.chartSummary}><span><strong>{number(data.requests)}</strong> {tr("次请求")}</span><span><strong>{number(data.input_tokens + data.output_tokens)}</strong> Token</span></div>
            {data.requests === 0 ? <Empty>当前筛选范围没有用量记录</Empty> : <div className={styles.usageChart} role="img" aria-label="按 UTC 日期统计的请求数趋势">{data.daily.map((item) => <div className={styles.usageBarColumn} key={item.date}><div className={styles.usageBarValue}>{item.requests || ""}</div><div className={styles.usageBarTrack}><div className={styles.usageBar} style={{ height: `${Math.max(item.requests ? 8 : 0, (item.requests / maxDailyRequests) * 100)}%` }} /></div><span>{item.date.slice(5)}</span></div>)}</div>}
          </div>
        </Box>
        <Box title="数据质量" action={<Zap size={18} aria-hidden="true" color="#b77a02" />}>
          <div className={styles.panelBody}>
            <div className={styles.qualityRow}><span>成功请求</span><strong>{number(data.succeeded)}</strong><div className={styles.qualityTrack}><div className={styles.qualitySuccess} style={{ width: `${data.requests ? (data.succeeded / data.requests) * 100 : 0}%` }} /></div></div>
            <div className={styles.qualityRow}><span>失败请求</span><strong>{number(data.failed)}</strong><div className={styles.qualityTrack}><div className={styles.qualityFailure} style={{ width: `${data.requests ? (data.failed / data.requests) * 100 : 0}%` }} /></div></div>
            <div className={styles.qualityRow}><span>Token 不完整</span><strong>{number(data.incomplete_token_records)}</strong><div className={styles.qualityTrack}><div className={styles.qualityWarning} style={{ width: `${data.requests ? (data.incomplete_token_records / data.requests) * 100 : 0}%` }} /></div></div>
            <p className={styles.chartNote}>{data.aggregation_scope}</p>
          </div>
        </Box>
      </div>
      <Box title="业务场景分布" action={<Badge tone="blue">按方案映射</Badge>}>
        <div className={styles.scenarioGrid} aria-label="业务场景用量概览">{usageScenarioDefinitions.map((scenario, index) => {
          const item = featureRows.find((row) => row.key === scenario.feature);
          const hasData = Boolean(item && item.requests > 0);
          return <article className={styles.scenarioCard} data-has-data={hasData} key={`${scenario.key}-card`}>
            <div className={styles.scenarioCardTop}><span className={styles.scenarioIndex}>{String(index + 1).padStart(2, "0")}</span><Badge tone={hasData ? "green" : "gray"}>{hasData ? "有记录" : "暂无样本"}</Badge></div>
            <h3>{scenario.label}</h3><p>{scenario.description}</p>
            <div className={styles.scenarioStats}><div><strong>{item ? number(item.requests) : "—"}</strong><span>请求</span></div><div><strong>{item ? rate(item.succeeded, item.requests) : "—"}</strong><span>成功率</span></div><div><strong>{item ? number(item.input_tokens + item.output_tokens) : "—"}</strong><span>Token</span></div></div>
          </article>;
        })}</div>
        <Table><thead><tr><th>业务场景</th><th>用途</th><th>请求</th><th>成功率</th><th>Token</th><th>费用</th></tr></thead><tbody>{usageScenarioDefinitions.map((scenario) => {
          const item = featureRows.find((row) => row.key === scenario.feature);
          return <tr key={scenario.key}><td><strong>{scenario.label}</strong><div className={styles.rowMeta}>{item ? tr("功能键：{0}", { 0: scenario.feature }) : scenario.feature === "match_evidence" ? "群聊同步本身不调用模型" : "当前范围暂无调用"}</div></td><td>{scenario.description}</td><td>{item ? number(item.requests) : "—"}</td><td>{item ? rate(item.succeeded, item.requests) : "—"}</td><td>{item ? number(item.input_tokens + item.output_tokens) : "—"}</td><td>{item ? costs(item.cost_by_currency) : "—"}</td></tr>;
        })}</tbody></Table>
        <div className={styles.panelBody}><p className={styles.chartNote}>群聊记录同步属于来源接入，会记录同步结果但不会产生 OpenRouter 费用。只有群聊内容进入证据匹配等 AI 流程后，才会计入模型用量。</p></div>
      </Box>
      <div className={styles.equalColumns}>
        <Box title="模型调用分析" action={<Badge tone="purple">OpenRouter</Badge>}>
          <div className={styles.panelBody}>
            {!modelRows.length ? <Empty>当前范围没有模型调用记录</Empty> : <div className={styles.breakdownList}>{modelRows.map((item) => <div className={styles.breakdownRow} key={item.key}><div className={styles.breakdownHeader}><span className={styles.breakdownName}>{item.key}</span><strong>{number(item.requests)}</strong></div><div className={styles.breakdownTrack}><div className={styles.breakdownFill} style={{ width: `${(item.requests / maxModelRequests) * 100}%` }} /></div><div className={styles.breakdownMeta}><span>{tr("{0} 成功率", { 0: rate(item.succeeded, item.requests) })}</span><span>{number(item.input_tokens + item.output_tokens)} Token</span><span>{costs(item.cost_by_currency)}</span></div></div>)}</div>}
          </div>
        </Box>
        <Box title="功能分布" action={<BarChart3 size={18} aria-hidden="true" color="#1767e7" />}>
          {featureRows.length ? <Table><thead><tr><th>功能</th><th>请求</th><th>成功率</th><th>费用</th></tr></thead><tbody>{featureRows.map((item) => <tr key={item.key}><td>{item.key}</td><td>{number(item.requests)}</td><td>{rate(item.succeeded, item.requests)}</td><td>{costs(item.cost_by_currency)}</td></tr>)}</tbody></Table> : <Empty>当前范围没有功能调用记录</Empty>}
        </Box>
      </div>
      <UsageTable title="按功能明细" items={data.by_feature} />
      <UsageTable title="按日期明细" items={data.daily} />
    </>}
  </>;
}

export function GovernanceApiPage({ screen }: { screen: "courses" | "logs" | "ai-usage" | "access-requests" }) {
  useLocale();
  const { userId } = useWorkspace();
  return <div className={styles.page} key={`${userId}:${screen}`}>{screen === "courses" ? <CoursesPage /> : screen === "logs" ? <LogsPage /> : screen === "ai-usage" ? <UsagePage /> : <AccessPage />}</div>;
}
