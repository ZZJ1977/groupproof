import { expect, test, type Page } from "@playwright/test";
import type { IdentityAdminUser, IdentityTeacherApplication } from "../admin/api/c-identity-client";

const target: IdentityAdminUser = { id: "identity-student", name: "真实账号", studentId: "S123", college: "计算机学院", roles: ["student"], status: "enabled", version: 3, schoolEmail: "student@must.edu.mo", schoolEmailVerified: true, canDisable: true };
const application: IdentityTeacherApplication = { id: "identity-application", userId: "identity-teacher", name: "申请教师", college: "计算机学院", applicationVersion: 4, status: "pending", createdAt: "2026-10-12T00:00:00Z", emailVerified: true, emailDomain: "must.edu.mo", submittedName: "提交时姓名", submittedIdentity: "teacher", submittedEmailDomain: "must.edu.mo", reviewedAt: null, reviewerName: null, reviewReason: null };
async function session(page: Page, actor = () => "c-url-fixture") {
  await page.route("**/api/v1/auth/session", (route) => route.fulfill({ json: {
    authenticated: true, sessionScope: "full", accountState: "active", canEnterWorkspace: true,
    csrfToken: "identity-fixture-csrf", user: { id: actor(), name: "管理员", preferredLocale: "zh-Hans" },
  } }));
}

test("C7-01/02 identity filters survive refresh and disabling uses current version and CSRF", async ({ page }) => {
  await session(page);
  let disabled = false;
  await page.route("**/api/v1/c-admin/users?**", (route) => route.fulfill({ json: { items: [{ ...target, status: disabled ? "disabled" : "enabled", canDisable: !disabled, version: disabled ? 4 : 3 }], total: 1, page: 1, pageSize: 10 } }));
  let writes = 0;
  await page.route("**/api/v1/c-admin/users/identity-student/disable", (route) => {
    writes++;
    expect(route.request().headers()["x-csrf-token"]).toBe("identity-fixture-csrf");
    expect(route.request().postDataJSON()).toEqual({ expectedVersion: 3, reason: "已核对停用原因" });
    disabled = true;
    return route.fulfill({ json: { id: target.id, status: "disabled", version: 4, inboxNotified: true } });
  });
  await page.goto("/admin/users");
  await expect(page.getByText("真实账号", { exact: true })).toBeVisible();
  await page.getByLabel("姓名、邮箱或学号", { exact: true }).fill("真实");
  await page.getByRole("button", { name: "查询", exact: true }).click();
  await expect(page).toHaveURL(/q=/);
  await page.reload();
  await expect(page.getByLabel("姓名、邮箱或学号", { exact: true })).toHaveValue("真实");
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await expect(page.getByRole("button", { name: "确认停用", exact: true })).toBeDisabled();
  await page.getByLabel("处理原因", { exact: true }).fill("已核对停用原因");
  await page.getByRole("button", { name: "确认停用", exact: true }).click();
  await expect(page.getByText("账号已停用，停用原因已写入该账号的站内收件箱。", { exact: true })).toBeVisible();
  expect(writes).toBe(1);
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await page.route("**/api/v1/c-admin/users/identity-student/enable", (route) => {
    expect(route.request().postDataJSON()).toEqual({ expectedVersion: 4, reason: "已复核恢复" });
    expect(route.request().headers()["x-csrf-token"]).toBe("identity-fixture-csrf");
    disabled = false;
    return route.fulfill({ json: { id: target.id, status: "enabled", version: 5 } });
  });
  await expect(page.getByRole("button", { name: "确认恢复" })).toBeDisabled();
  await page.getByLabel("处理原因", { exact: true }).fill("已复核恢复");
  await page.getByRole("button", { name: "确认恢复" }).click();
  await expect(page.getByText("账号已恢复，可重新登录。")).toBeVisible();
});

test("user directory translates identity states and replays the selected user from the URL", async ({ page }) => {
  await session(page);
  await page.route("**/api/v1/c-admin/users?**", (route) => route.fulfill({ json: { items: [target], total: 1, page: 1, pageSize: 10 } }));
  await page.goto("/admin/users");

  await expect(page.locator('[data-identity-role="student"]')).toHaveText("学生");
  await expect(page.locator('[data-identity-status="enabled"]')).toHaveText("可用");
  await expect(page.locator('[data-identity-email-status="verified"]')).toHaveText("已验证");
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await expect(page).toHaveURL(/user=identity-student/);
});

test("user directory summarizes the current result and resets URL filters", async ({ page }) => {
  await session(page);
  await page.route("**/api/v1/c-admin/users?**", (route) => route.fulfill({ json: { items: [target], total: 7, page: 1, pageSize: 10 } }));
  await page.goto("/admin/users?q=真实&role=student&user=identity-student");
  await expect(page.getByText("结果总数", { exact: true })).toBeVisible();
  await expect(page.getByText("当前页可用", { exact: true })).toBeVisible();
  await expect(page.getByText("当前页已停用", { exact: true })).toBeVisible();
  await expect(page.getByText("当前页待验证", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "重置筛选", exact: true }).click();
  await expect(page).not.toHaveURL(/q=|role=|status=|college=|user=/);
});

test("user detail opens as an accessible drawer and restores focus after Escape", async ({ page }) => {
  await session(page);
  await page.route("**/api/v1/c-admin/users?**", (route) => route.fulfill({ json: { items: [target], total: 1, page: 1, pageSize: 10 } }));
  await page.goto("/admin/users");
  const view = page.getByRole("button", { name: "查看", exact: true });
  await view.focus();
  await page.keyboard.press("Enter");
  const drawer = page.getByRole("dialog");
  await expect(drawer).toBeVisible();
  await expect(drawer).toHaveAttribute("aria-modal", "true");
  await expect(drawer).toContainText("真实账号");
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(view).toBeFocused();
  await expect(page).not.toHaveURL(/user=/);
});

test("user detail drawer closes from the mask and stays within a mobile viewport", async ({ page }) => {
  await session(page);
  await page.route("**/api/v1/c-admin/users?**", (route) => route.fulfill({ json: { items: [target], total: 1, page: 1, pageSize: 10 } }));
  await page.setViewportSize({ width: 1024, height: 844 });
  await page.goto("/admin/users");
  await page.getByRole("button", { name: "查看", exact: true }).click();
  const drawer = page.getByRole("dialog");
  await expect(drawer).toBeVisible();
  await page.locator('[data-radix-dialog-overlay]').click({ position: { x: 3, y: 3 } });
  await expect(drawer).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "查看", exact: true }).click();
  const mobileDrawer = page.getByRole("dialog");
  await expect(mobileDrawer).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await mobileDrawer.evaluate((element) => element.getBoundingClientRect().width)).toBeLessThanOrEqual(390);
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(mobileDrawer).toHaveCount(0);
});

test("identity directory exposes a retry and request id for service errors", async ({ page }) => {
  await session(page);
  let attempts = 0;
  await page.route("**/api/v1/c-admin/users?**", (route) => {
    attempts++;
    return attempts === 1
      ? route.fulfill({ status: 503, json: { error: { code: "SERVICE_UNAVAILABLE", details: { retryAfterSeconds: 8 } }, meta: { request_id: "req-identity-503" } } })
      : route.fulfill({ json: { items: [target], total: 1, page: 1, pageSize: 10 } });
  });
  await page.goto("/admin/users");
  const alert = page.locator("main").getByRole("alert");
  await expect(alert).toContainText("暂时不可用");
  await expect(alert).toContainText("请求编号：req-identity-503");
  await alert.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByText("真实账号", { exact: true })).toBeVisible();
  expect(attempts).toBe(2);
});

test("a transient directory read error clears the selected detail but keeps the last list", async ({ page }) => {
  await session(page);
  let healthy = true;
  await page.route("**/api/v1/c-admin/users?**", (route) => healthy
    ? route.fulfill({ json: { items: [target], total: 1, page: 1, pageSize: 10 } })
    : route.fulfill({ status: 503, json: { error: { code: "SERVICE_UNAVAILABLE" }, meta: { request_id: "req-identity-refresh" } } }));
  await page.goto("/admin/users");
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  healthy = false;
  await page.getByRole("dialog").getByRole("button", { name: "刷新列表", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("真实账号", { exact: true })).toBeVisible();
  await expect(page.locator("main").getByRole("alert")).toContainText("请求编号：req-identity-refresh");
  healthy = true;
  await page.locator("main").getByRole("alert").getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByText("真实账号", { exact: true })).toBeVisible();
});

test("create account keeps values and shows field-level validation errors", async ({ page }) => {
  await session(page);
  await page.route("**/api/v1/c-admin/users?**", (route) => route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 10 } }));
  await page.route("**/api/v1/c-admin/users", (route) => route.fulfill({ status: 422, json: { error: { code: "VALIDATION_ERROR", details: { fieldErrors: { username: "用户名已存在", schoolEmail: "学校邮箱格式不正确" } } }, meta: { request_id: "req-identity-422" } } }));
  await page.goto("/admin/users");
  await page.getByRole("button", { name: "新增学生账号", exact: true }).click();
  const username = page.getByLabel("用户名", { exact: true });
  const schoolEmail = page.getByLabel("学校邮箱", { exact: true });
  await username.fill("fixture.teacher");
  await schoolEmail.fill("wrong@example.com");
  await page.getByLabel("姓名", { exact: true }).fill("李老师");
  await page.getByRole("button", { name: "确认创建", exact: true }).click();
  await expect(page.getByText("用户名已存在", { exact: true })).toBeVisible();
  await expect(page.getByText("学校邮箱格式不正确", { exact: true })).toBeVisible();
  await expect(page.getByText(/请求编号：req-identity-422/)).toBeVisible();
  await expect(username).toHaveValue("fixture.teacher");
  await expect(schoolEmail).toHaveValue("wrong@example.com");
});

test("blocked account actions and unverified teacher approvals explain the next step", async ({ page }) => {
  await session(page);
  await page.route("**/api/v1/c-admin/users?**", (route) => route.fulfill({ json: { items: [{ ...target, canDisable: false }], total: 1, page: 1, pageSize: 10 } }));
  await page.goto("/admin/users");
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await expect(page.getByText("当前账号暂不可停用", { exact: true })).toBeVisible();
  await page.getByLabel("处理原因", { exact: true }).fill("核对停用权限");
  await expect(page.getByRole("button", { name: "确认停用", exact: true })).toBeDisabled();

  await page.goto("/admin/teacher-verifications?tab=reviews");
  await page.route("**/api/v1/c-admin/teacher-applications?**", (route) => route.fulfill({ json: { items: [{ ...application, emailVerified: false }], total: 1, page: 1, pageSize: 10 } }));
  await page.reload();
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await expect(page.getByText("学校邮箱尚未验证，验证后才能通过审核。", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "通过", exact: true })).toBeDisabled();
});

test("C7-02 submits the selected identity and school email to A's account service", async ({ page }) => {
  await session(page);
  await page.route("**/api/v1/c-admin/users?**", (route) => route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 10 } }));
  await page.route("**/api/v1/c-admin/teacher-applications?**", (route) => route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 10 } }));
  await page.route("**/api/v1/c-admin/users", (route) => {
    expect(route.request().postDataJSON()).toEqual({ name: "李老师", username: "fixture.teacher", identity: "teacher", submitForReview: true, schoolEmail: "teacher@must.edu.mo" });
    expect(route.request().headers()["x-csrf-token"]).toBe("identity-fixture-csrf");
    return route.fulfill({ status: 201, json: { id: "teacher-id", passwordSetup: "forgot_password" } });
  });
  await page.goto("/admin/teacher-verifications");
  await page.getByRole("button", { name: "新增教师账号" }).click();
  await page.getByLabel("姓名", { exact: true }).fill("李老师");
  await page.getByLabel("用户名", { exact: true }).fill("fixture.teacher");
  await page.getByLabel("学校邮箱", { exact: true }).fill("teacher@must.edu.mo");
  await page.getByRole("button", { name: "确认创建" }).click();
  await expect(page.getByText(/账号已创建，教师申请已提交审核/)).toBeVisible();
});

test("C7-02 a changed identity session cannot submit the previous account's decision", async ({ page }) => {
  let actor = "c-url-fixture"; await session(page, () => actor);
  await page.route("**/api/v1/c-admin/users?**", (route) => route.fulfill({ json: { items: [target], total: 1, page: 1, pageSize: 10 } }));
  let writes = 0;
  await page.route("**/api/v1/c-admin/users/identity-student/disable", (route) => { writes++; return route.fulfill({ json: {} }); });
  await page.goto("/admin/users");
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await page.getByLabel("处理原因", { exact: true }).fill("会话切换前的输入");
  actor = "another-identity-admin";
  await page.getByRole("button", { name: "确认停用", exact: true }).click();
  await expect(page.getByText(/登录已失效或没有管理权限/)).toBeVisible();
  await expect(page.getByLabel("处理原因", { exact: true })).toHaveCount(0);
  await expect(page.getByText("真实账号", { exact: true })).toHaveCount(0);
  expect(writes).toBe(0);
});

test("C7-01 authorization failure removes user data after a refresh", async ({ page }) => {
  await session(page); let allowed = true;
  await page.route("**/api/v1/c-admin/users?**", (route) => route.fulfill(allowed
    ? { json: { items: [target], total: 1, page: 1, pageSize: 10 } }
    : { status: 403, json: { code: "FORBIDDEN" } }));
  await page.goto("/admin/users");
  await expect(page.getByText("真实账号", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await page.getByLabel("处理原因", { exact: true }).fill("权限撤销前的敏感理由");
  allowed = false;
  await page.getByRole("button", { name: "刷新列表", exact: true }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("没有管理权限");
  await expect(page.getByText("真实账号", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("处理原因", { exact: true })).toHaveCount(0);
  allowed = true;
  await page.getByRole("button", { name: "刷新列表", exact: true }).click();
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await expect(page.getByLabel("处理原因", { exact: true })).toHaveValue("");
});

test("C7-01 a background version change requires explicit refresh and preserves the reason", async ({ page }) => {
  await session(page);
  let row = target;
  await page.route("**/api/v1/c-admin/users?**", (route) => route.fulfill({ json: { items: [row], total: 1, page: 1, pageSize: 10 } }));
  let writes = 0;
  await page.route("**/api/v1/c-admin/users/identity-student/disable", (route) => {
    writes++;
    expect(route.request().postDataJSON()).toEqual({ expectedVersion: 4, reason: "保留正在核对的理由" });
    row = { ...row, status: "disabled", canDisable: false, version: 5 };
    return route.fulfill({ json: { id: row.id, status: row.status, version: row.version, inboxNotified: false } });
  });
  await page.goto("/admin/users");
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await page.getByLabel("处理原因", { exact: true }).fill("保留正在核对的理由");
  row = { ...target, version: 4, schoolEmail: "changed@must.edu.mo" };
  // React Query refetches on reconnect without invoking the page's manual refresh handler.
  await page.evaluate(() => { window.dispatchEvent(new Event("offline")); window.dispatchEvent(new Event("online")); });
  await expect(page.getByRole("dialog").getByText(/changed@must\.edu\.mo/)).toBeVisible();
  await expect(page.getByText("此记录已被其他人修改，请刷新列表并核对后再提交；处理原因已保留。", { exact: true })).toBeVisible();
  await expect(page.getByLabel("处理原因", { exact: true })).toHaveValue("保留正在核对的理由");
  await expect(page.getByRole("button", { name: "确认停用", exact: true })).toBeDisabled();
  expect(writes).toBe(0);
  await page.getByRole("button", { name: "刷新列表", exact: true }).click();
  await expect(page.getByLabel("处理原因", { exact: true })).toHaveValue("保留正在核对的理由");
  await expect(page.getByRole("button", { name: "确认停用", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "确认停用", exact: true }).click();
  await expect(page.getByText("账号已停用，站内通知服务尚未接入。", { exact: true })).toBeVisible();
  expect(writes).toBe(1);
});

test("C7-01 a disappeared selection stays closed if the same row later returns", async ({ page }) => {
  await session(page); let present = true;
  await page.route("**/api/v1/c-admin/users?**", (route) => route.fulfill({ json: { items: present ? [target] : [], total: present ? 1 : 0, page: 1, pageSize: 10 } }));
  await page.goto("/admin/users");
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await page.getByLabel("处理原因", { exact: true }).fill("待确认记录的理由");
  present = false;
  await page.evaluate(() => { window.dispatchEvent(new Event("offline")); window.dispatchEvent(new Event("online")); });
  await expect(page.getByText("没有符合条件的记录", { exact: true })).toBeVisible();
  await expect(page.getByLabel("处理原因", { exact: true })).toHaveCount(0);
  present = true;
  await page.evaluate(() => { window.dispatchEvent(new Event("offline")); window.dispatchEvent(new Event("online")); });
  await expect(page.getByRole("button", { name: "查看", exact: true })).toBeVisible();
  await expect(page.getByLabel("处理原因", { exact: true })).toHaveCount(0);
});

for (const teachers of [false, true]) {
  test(`C7 ${teachers ? "teacher review" : "user disable"} write 404 closes the deleted record after retaining a temporary-failure draft`, async ({ page }) => {
    await session(page);
    const row = teachers ? application : target;
    const resource = teachers ? "teacher-applications" : "users";
    const action = teachers ? "review" : "disable";
    let present = true;
    let reads = 0;
    await page.route(`**/api/v1/c-admin/${resource}?**`, (route) => {
      reads++;
      return route.fulfill({ json: { items: present ? [row] : [], total: present ? 1 : 0, page: 1, pageSize: 10 } });
    });
    let writes = 0;
    await page.route(`**/api/v1/c-admin/${resource}/${row.id}/${action}`, (route) => {
      writes++;
      expect(route.request().postDataJSON()).toEqual(teachers
        ? { decision: "approve", expectedVersion: application.applicationVersion, reason: "删除前正在核对的理由" }
        : { expectedVersion: target.version, reason: "删除前正在核对的理由" });
      if (writes === 1) return route.fulfill({ status: 503, json: { code: "SERVICE_UNAVAILABLE" } });
      present = false;
      return route.fulfill({ status: 404, json: { code: "NOT_FOUND" } });
    });
    await page.goto(teachers ? "/admin/teacher-verifications?tab=reviews" : "/admin/users");
    await page.getByRole("button", { name: "查看", exact: true }).click();
    const reason = page.getByLabel("处理原因", { exact: true });
    const confirm = page.getByRole("button", { name: teachers ? "通过" : "确认停用", exact: true });
    await reason.fill("删除前正在核对的理由");
    await confirm.click();
    await expect(page.getByText("暂不能确认操作结果，请检查输入并刷新核对后重试。", { exact: true })).toBeVisible();
    await expect(reason).toHaveValue("删除前正在核对的理由");
    const readsBeforeDeletion = reads;
    await confirm.click();
    await expect(page.getByText("这条记录已不存在，详情已关闭。", { exact: true })).toBeVisible();
    await expect(page.getByText("没有符合条件的记录", { exact: true })).toBeVisible();
    await expect(reason).toHaveCount(0);
    await expect(confirm).toHaveCount(0);
    expect(reads).toBeGreaterThan(readsBeforeDeletion);
    expect(writes).toBe(2);
    present = true;
    await page.getByRole("button", { name: "刷新列表", exact: true }).click();
    await expect(page.getByRole("button", { name: "查看", exact: true })).toBeVisible();
    await expect(reason).toHaveCount(0);
    await page.getByRole("button", { name: "查看", exact: true }).click();
    await expect(reason).toHaveValue("");
    await expect(confirm).toBeDisabled();
    expect(writes).toBe(2);
  });
}

test("C7-01 directory remains usable on a narrow screen with keyboard controls", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await session(page);
  await page.route("**/api/v1/c-admin/users?**", (route) => route.fulfill({ json: { items: [target], total: 1, page: 1, pageSize: 10 } }));
  await page.goto("/admin/users");
  const view = page.getByRole("button", { name: "查看", exact: true });
  await view.focus(); await page.keyboard.press("Enter");
  await expect(page.getByLabel("处理原因", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole("button", { name: "取消", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("处理原因", { exact: true })).toHaveCount(0);
});

test("C7-03 teacher approval preserves reasons on a conflict and never approves unverified email", async ({ page }) => {
  await session(page); let verified = false; let version = 4;
  await page.route("**/api/v1/c-admin/teacher-applications?**", (route) => route.fulfill({ json: { items: [{ ...application, emailVerified: verified, applicationVersion: version }], total: 1, page: 1, pageSize: 10 } }));
  let writes = 0;
  await page.route("**/api/v1/c-admin/teacher-applications/identity-application/review", (route) => {
    writes++;
    expect(route.request().postDataJSON()).toEqual({ decision: "approve", reason: "已核对申请", expectedVersion: version });
    if (writes === 2) return route.fulfill({ json: { id: application.id, status: "approved" } });
    return route.fulfill({ status: 409, json: { code: "CONFLICT" } });
  });
  await page.goto("/admin/teacher-verifications?tab=reviews");
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await page.getByLabel("处理原因", { exact: true }).fill("已核对申请");
  await expect(page.getByRole("button", { name: "通过", exact: true })).toBeDisabled();
  verified = true;
  await page.getByRole("button", { name: "刷新列表", exact: true }).click();
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await page.getByLabel("处理原因", { exact: true }).fill("已核对申请");
  await page.getByRole("button", { name: "通过", exact: true }).click();
  await expect(page.getByText(/记录已变化，请刷新后重新确认/)).toBeVisible();
  await expect(page.getByLabel("处理原因", { exact: true })).toHaveValue("已核对申请");
  expect(writes).toBe(1);
  await expect(page.getByRole("button", { name: "通过", exact: true })).toBeDisabled();
  version = 5;
  await page.getByRole("button", { name: "刷新列表", exact: true }).click();
  await expect(page.getByLabel("处理原因", { exact: true })).toHaveValue("已核对申请");
  await page.getByRole("button", { name: "通过", exact: true }).click();
  await expect(page.getByText("决定已保存。", { exact: true })).toBeVisible();
  expect(writes).toBe(2);
});

test("C7-03 review history filters and pagination persist; saved basis and decision stay read-only", async ({ page }) => {
  await session(page);
  const history: IdentityTeacherApplication = { ...application, status: "rejected", name: "后来更名", emailDomain: "current.example.edu", emailVerified: false, submittedEmailDomain: "original.example.edu", reviewedAt: "2026-10-13T08:00:00Z", reviewerName: "审核人现在的姓名", reviewReason: "<script>保持为普通文字</script>\n请重新核对资料" };
  const queries: URLSearchParams[] = [];
  await page.route("**/api/v1/c-admin/teacher-applications?**", (route) => {
    const query = new URL(route.request().url()).searchParams; queries.push(query);
    return route.fulfill({ json: { items: [query.get("status") === "pending" ? application : history], total: query.get("status") === "pending" ? 1 : 11, page: Number(query.get("page")), pageSize: 10 } });
  });
  let writes = 0;
  await page.route("**/api/v1/c-admin/teacher-applications/identity-application/review", (route) => { writes++; return route.fulfill({ status: 500 }); });
  await page.goto("/admin/teacher-verifications?tab=reviews");
  await expect(page.getByRole("button", { name: "查看", exact: true })).toBeVisible();
  expect(queries.at(-1)?.get("status")).toBe("pending");
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await page.getByLabel("处理原因", { exact: true }).fill("切换状态前的草稿");
  await page.getByRole("combobox", { name: "审核状态", exact: true }).selectOption("rejected");
  await page.getByRole("button", { name: "筛选申请", exact: true }).click();
  await expect(page).toHaveURL(/status=rejected/);
  await expect(page.getByLabel("处理原因", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(page).toHaveURL(/page=2/);
  await page.reload();
  await expect(page.getByRole("combobox", { name: "审核状态", exact: true })).toHaveValue("rejected");
  await expect(page.getByText("共 11 条 · 第 2 页", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await expect(page.getByText("姓名：提交时姓名", { exact: true })).toBeVisible();
  await expect(page.getByText("学校邮箱域：original.example.edu", { exact: true })).toBeVisible();
  await expect(page.getByText("当前学校邮箱域：current.example.edu · 未验证", { exact: true })).toBeVisible();
  await expect(page.getByText("审核人（当前姓名）：审核人现在的姓名", { exact: true })).toBeVisible();
  await expect(page.getByText(`审核原因：${history.reviewReason}`, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "通过", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "拒绝", exact: true })).toHaveCount(0);
  await page.getByRole("combobox", { name: "审核状态", exact: true }).selectOption("pending");
  await page.getByRole("button", { name: "筛选申请", exact: true }).click();
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await expect(page.getByLabel("处理原因", { exact: true })).toHaveValue("");
  await expect(page).not.toHaveURL(/[?&]page=/);
  expect(writes).toBe(0);
});

test("C7-03 a review completed elsewhere removes decision controls and revoked access hides history", async ({ page }) => {
  await session(page);
  let row = application; let allowed = true;
  await page.route("**/api/v1/c-admin/teacher-applications?**", (route) => route.fulfill(allowed ? { json: { items: [row], total: 1, page: 1, pageSize: 10 } } : { status: 403, json: { code: "FORBIDDEN" } }));
  await page.goto("/admin/teacher-verifications?status=all");
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await page.getByLabel("处理原因", { exact: true }).fill("不会带入历史的草稿");
  row = { ...application, status: "approved", reviewedAt: "2026-10-14T08:00:00Z", reviewerName: "另一审核人", reviewReason: "已完成审核" };
  await page.evaluate(() => { window.dispatchEvent(new Event("offline")); window.dispatchEvent(new Event("online")); });
  await expect(page.getByText("已保存的审核结果：已通过", { exact: true })).toBeVisible();
  await expect(page.getByLabel("处理原因", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "通过", exact: true })).toHaveCount(0);
  allowed = false;
  await page.getByRole("button", { name: "刷新列表", exact: true }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("没有管理权限");
  await expect(page.getByText("审核原因：已完成审核", { exact: true })).toHaveCount(0);
});
