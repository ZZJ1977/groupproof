import { expect, test, type Page, type Route } from "@playwright/test";

// B-4 page 08 steps 3–5 in bworkspace=real mode against a scripted API.
const me = "c-url-fixture"; // user id from the loopback session fixture
const project = "00000000-0000-0000-0000-0000000000c3";
const meta = { request_id: "b-e2e" };
const ok = (route: Route, data: unknown, status = 200) => route.fulfill({ status, json: { data, meta } });
const person = (id: string, name: string) => ({ id, name });
const base = `**/api/v1/projects/${project}`;

const setup = (step: number, status = "draft") => ({ project_id: project, name: "校园二手平台", project_type: null, description: null, start_date: "2026-11-05", end_date: "2027-01-10", course_deadline: "2027-01-10", setup_status: status, setup_step: step, can_edit: status === "draft", materials: [], lock_version: 2 });
const moduleRow = (owner: ReturnType<typeof person> | null = null) => ({ id: "m1", name: "交易模块", description: null, owner, origin: "ai", requirement_count: 1, lock_version: 0 });
const req = (id: string, title: string, extra: Record<string, unknown> = {}) => ({ id, module_id: "m1", title, description: null, priority: "medium", status: "draft", origin: "ai", edited_by_human: false, excluded: false, sources: [{ material_id: "mt1", material_title: "课程要求", segment_id: "p1", quote: "学生可以发布商品" }], lock_version: 0, ...extra });
const board = (extra: Record<string, unknown> = {}) => ({ project_id: project, setup_status: "draft", setup_step: 3, editable: true, latest_run: null, modules: [], requirements: [], conflicts: [], open_conflicts: 0, ...extra });
const overview = { id: project, name: "校园二手平台", description: null, course_id: null, group_id: null, setup_status: "draft", setup_step: 5, lifecycle: "active", entry: "setup", can_edit: true, is_leader: true, final_deadline: null, stats: { task_count: 0, completed_count: 0, progress: null, progress_status: "no_weighted_tasks", member_count: 2, milestone_count: 0 }, next_milestone: null, members: [person(me, "我"), person("u2", "李同学")], lock_version: 2 };

const unifiedStatus = (extra: Record<string, unknown> = {}) => ({
  state: "draft",
  baseline_status: "draft",
  plan_status: "draft",
  counts: { modules: 1, requirements: 1, open_conflicts: 0, milestones: 0, tasks: 1, root_weight_sum: 100 },
  issues: [],
  can_submit: false,
  can_confirm: false,
  can_force_freeze: false,
  can_start_execution: false,
  force_frozen: false,
  force_freeze_reason: null,
  confirmations: [
    { member_id: "pm-1", user_id: me, display_name: "我", role: "leader", task_count: 1, required: true, status: "pending", confirmed_at: null },
    { member_id: "pm-2", user_id: "u2", display_name: "李同学", role: "member", task_count: 1, required: true, status: "pending", confirmed_at: null },
  ],
  ...extra,
});

async function mockSetup(page: Page, step: number, status = "draft") {
  await page.route(`${base}/setup`, (route) => ok(route, setup(step, status)));
  await page.route(`${base}/overview`, (route) => ok(route, { ...overview, setup_status: status }));
}

async function mockEmptyRequirementList(page: Page) {
  await page.route(`${base}/requirements?*`, (route) => ok(route, { items: [], total: 0, page: 1, page_size: 20, modules: [] }));
}

async function mockUnified(page: Page, status: Record<string, unknown> = unifiedStatus()) {
  await page.route(`${base}/planning/unified-status`, (route) => ok(route, status));
}

test("需求工作区无资料也可手动录入，无冲突时不显示冲突入口", async ({ page }) => {
  await mockSetup(page, 1);
  await mockEmptyRequirementList(page);
  await mockUnified(page);
  await page.route(`${base}/setup/requirements`, (route) => ok(route, board()));

  await page.goto(`/projects/${project}/requirements`);

  await expect(page.getByRole("heading", { name: "需求工作区" })).toBeVisible();
  await expect(page.getByRole("button", { name: "上传/导入资料" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "开始分析" })).toBeVisible();
  await expect(page.getByLabel("新模块名称")).toBeVisible();
  await expect(page.getByRole("button", { name: "冲突处理" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "保存并继续" })).toHaveCount(0);
});

test("B3-05 开始分析后显示处理中，完成后显示需求和出处", async ({ page }) => {
  await mockSetup(page, 3);
  await mockUnified(page);
  let phase: "idle" | "processing" | "done" = "idle";
  let polls = 0;
  const run = (status: string) => ({ id: "r1", status, error_code: null, error_message: null, summary: status === "succeeded" ? { requirements_added: 1, conflicts_added: 0, requirements_kept: 0 } : null, is_placeholder: true, created_at: "2026-11-05T00:00:00Z", finished_at: null });
  await page.route(`${base}/setup/requirements`, (route) => {
    if (phase === "processing" && ++polls > 1) phase = "done";
    if (phase === "idle") return ok(route, board());
    if (phase === "processing") return ok(route, board({ latest_run: run("processing") }));
    return ok(route, board({ latest_run: run("succeeded"), modules: [moduleRow()], requirements: [req("q1", "发布二手商品")] }));
  });
  await page.route(`${base}/analysis`, (route) => { phase = "processing"; return ok(route, run("processing"), 202); });
  await mockEmptyRequirementList(page);
  await page.goto(`/projects/${project}/requirements`);
  await page.getByRole("button", { name: "开始分析" }).click();
  await expect(page.getByText("正在分析资料，处理中…")).toBeVisible();
  await expect(page.getByText("发布二手商品")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/出处：课程要求 · 第 1 段/)).toBeVisible();
  await expect(page.getByText("（当前是示例结果，接入真实 AI 后会替换）", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "重新分析" })).toBeVisible();
});

test("B3-05 AI 不可用时提示并可以手动录入", async ({ page }) => {
  await mockSetup(page, 3);
  await mockUnified(page);
  const modules: unknown[] = [];
  const requirements: unknown[] = [];
  const unavailable = { id: "r1", status: "unavailable", error_code: "AI_UNAVAILABLE", error_message: "AI 暂不可用", summary: null, is_placeholder: false, created_at: "2026-11-05T00:00:00Z", finished_at: "2026-11-05T00:00:01Z" };
  await page.route(`${base}/setup/requirements`, (route) => ok(route, board({ latest_run: unavailable, modules, requirements })));
  await page.route(`${base}/modules`, (route) => { const row = { ...moduleRow(), origin: "manual", requirement_count: 0, name: route.request().postDataJSON().name }; modules.push(row); return ok(route, row, 201); });
  await page.route(`${base}/requirements`, (route) => { const body = route.request().postDataJSON(); const row = req("q9", body.title, { origin: "manual", edited_by_human: true, sources: [] }); requirements.push(row); return ok(route, row, 201); });
  await mockEmptyRequirementList(page);
  await page.goto(`/projects/${project}/requirements`);
  await expect(page.getByText("AI 暂不可用，请在下面手动录入模块和需求，流程可以照常走完。")).toBeVisible();
  await page.getByLabel("新模块名称").fill("账号模块");
  await page.getByRole("button", { name: "添加模块" }).click();
  await page.getByLabel("需求标题").fill("用户可以注册");
  await page.getByRole("button", { name: "添加需求" }).click();
  await expect(page.getByText("用户可以注册")).toBeVisible();
  await expect(page.getByRole("listitem").getByText("手工录入", { exact: true })).toBeVisible();
});

test("B3-06 有未处理冲突时显示独立入口；不写理由不能提交处理", async ({ page }) => {
  await mockSetup(page, 4);
  await mockUnified(page, unifiedStatus({ counts: { modules: 1, requirements: 2, open_conflicts: 1, milestones: 0, tasks: 0, root_weight_sum: 0 } }));
  const conflict = { id: "c1", left: req("q1", "商品需审核"), right: req("q2", "商品直接上架"), description: "两份资料对上架流程说法不一致", status: "open", resolution: null };
  await page.route(`${base}/setup/requirements`, (route) => ok(route, board({ setup_step: 4, modules: [moduleRow()], requirements: [conflict.left, conflict.right], conflicts: [conflict], open_conflicts: 1 })));
  await mockEmptyRequirementList(page);
  await page.goto(`/projects/${project}/requirements`);
  await page.getByRole("button", { name: "冲突处理" }).click();
  await expect(page.getByText("两份资料对上架流程说法不一致")).toBeVisible();
  const resolve = page.getByRole("button", { name: "确认处理" });
  await expect(resolve).toBeDisabled();
  await page.getByLabel("理由（必填）").fill("以课程要求为准");
  await expect(resolve).toBeEnabled();
});

test("B3-07 规划确认存在阻断项时展示问题且不可发起确认", async ({ page }) => {
  await mockSetup(page, 5);
  await page.route(`${base}/setup/requirements`, (route) => ok(route, board({ setup_step: 5, modules: [moduleRow()], requirements: [req("q1", "发布二手商品")] })));
  await mockUnified(page, unifiedStatus({
    state: "draft",
    counts: { modules: 1, requirements: 1, open_conflicts: 0, milestones: 0, tasks: 0, root_weight_sum: 0 },
    issues: [{ code: "missing_tasks", message: "请至少创建 1 项任务后再发起确认。" }],
    can_submit: false,
    can_confirm: false,
    can_force_freeze: false,
  }));
  await page.route(`${base}/baseline/checklist`, (route) => ok(route, { project_id: project, ready: false, in_scope: "", out_of_scope: "", scope_version: 0, items: [] }));
  await mockEmptyRequirementList(page);
  await page.goto(`/projects/${project}/requirements`);
  await page.getByRole("button", { name: "规划确认" }).click();
  await expect(page.getByTestId("unified-planning-issues")).toContainText("请至少创建 1 项任务后再发起确认。");
  await expect(page.getByRole("button", { name: "发起确认（基线 + 分工）" })).toHaveCount(0);
});

test("B3-08 待确认时本人可以确认；组长拍板必须写原因；生效后显示状态与拍板原因", async ({ page }) => {
  await mockSetup(page, 5, "pending_confirmation");
  let meConfirmed = false;
  let forceFrozen = false;
  let forceReason: string | null = null;
  const confirmCalls: unknown[] = [];
  const forceCalls: unknown[] = [];
  const currentUnified = () =>
    unifiedStatus({
      state: forceFrozen ? "frozen" : "pending_confirmation",
      baseline_status: forceFrozen ? "frozen" : "pending_confirmation",
      plan_status: forceFrozen ? "frozen" : "draft",
      can_submit: false,
      can_confirm: !meConfirmed && !forceFrozen,
      can_force_freeze: !forceFrozen,
      can_start_execution: meConfirmed || forceFrozen,
      force_frozen: forceFrozen,
      force_freeze_reason: forceReason,
      confirmations: [
        { member_id: "pm-1", user_id: me, display_name: "我", role: "leader", task_count: 1, required: true, status: meConfirmed ? "confirmed" : "pending", confirmed_at: meConfirmed ? "2026-11-05T01:00:00Z" : null },
        { member_id: "pm-2", user_id: "u2", display_name: "李同学", role: "member", task_count: 1, required: true, status: "pending", confirmed_at: null },
      ],
    });
  await page.route(`${base}/setup/requirements`, (route) => ok(route, board({ setup_status: forceFrozen ? "frozen" : "pending_confirmation", editable: false, modules: [moduleRow(person(me, "我"))] })));
  await page.route(`${base}/baseline/checklist`, (route) => ok(route, { project_id: project, ready: true, in_scope: "交易", out_of_scope: "", scope_version: 1, items: [] }));
  await page.route(`${base}/planning/unified-status`, (route) => ok(route, currentUnified()));
  await page.route(`${base}/planning/confirm`, (route) => {
    confirmCalls.push(route.request().postDataJSON());
    meConfirmed = true;
    return ok(route, currentUnified());
  });
  await page.route(`${base}/planning/force-freeze`, (route) => {
    const body = route.request().postDataJSON();
    forceCalls.push(body);
    forceFrozen = true;
    forceReason = body.reason;
    return ok(route, currentUnified());
  });
  await mockEmptyRequirementList(page);
  await page.goto(`/projects/${project}/requirements`);
  await page.getByRole("button", { name: /规划确认/ }).click();
  const panel = page.getByTestId("unified-planning-panel");
  const roster = panel.getByTestId("unified-confirmation-member");
  await expect(roster.filter({ hasText: "我" })).toContainText("待确认");
  await expect(roster.filter({ hasText: "李同学" })).toContainText("待确认");
  await panel.getByRole("button", { name: "确认基线与我的分工" }).click();
  await expect.poll(() => confirmCalls).toEqual([{}]);
  await expect(roster.filter({ hasText: "我" })).toContainText("已确认");
  await panel.getByRole("button", { name: "组长拍板生效" }).click();
  const confirmForceButton = panel.getByRole("button", { name: "确认拍板生效" });
  await expect(confirmForceButton).toBeDisabled();
  await panel.getByLabel("拍板原因（必填）").fill("截止前必须冻结");
  await expect(confirmForceButton).toBeEnabled();
  await confirmForceButton.click();
  await expect.poll(() => forceCalls).toEqual([{ reason: "截止前必须冻结" }]);
  await expect(panel.getByText("规划已生效")).toBeVisible();
  await expect(panel.getByText("组长拍板生效", { exact: true })).toBeVisible();
  await expect(panel.getByText("截止前必须冻结")).toBeVisible();
});
