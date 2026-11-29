import { expect, test } from "@playwright/test";

test("student 邮箱自动显示学生身份、预填可改学号并通过 OK 二次确认完成注册", async ({ page }) => {
  await page.route("**/api/v1/auth/email/registrations/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/profile", (route) =>
    route.fulfill({
      json: { data: { email: "1240025428@student.must.edu.mo", allowedIdentities: ["student"] } },
    }),
  );
  await page.route("**/api/v1/auth/email/registrations/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/complete", (route) =>
    route.fulfill({
      status: 503,
      json: { code: "SERVICE_UNAVAILABLE" },
    }),
  );

  await page.goto("/register/profile?tx=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  await expect(page.getByRole("combobox", { name: "身份", exact: true })).toHaveCount(0);
  await expect(page.getByTestId("signup-identity-readonly")).toContainText("学生");

  const studentId = page.getByLabel("学号", { exact: true });
  await expect(studentId).toHaveValue("1240025428");
  await studentId.fill("1240035830");

  await page.getByLabel("姓名", { exact: true }).fill("陈同学");
  await page.getByLabel("账号密码", { exact: true }).fill("MacaoStudy42");
  await page.getByLabel("确认账号密码", { exact: true }).fill("MacaoStudy42");

  await page.getByRole("button", { name: "完成注册", exact: true }).click();
  await expect(page.getByTestId("student-id-confirm-dialog")).toBeVisible();
  await expect(page.getByTestId("student-id-confirm-value")).toHaveText("1240035830");

  const requestPromise = page.waitForRequest(
    "**/api/v1/auth/email/registrations/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/complete",
  );
  await page.getByTestId("student-id-ok-burst-btn").click();
  const body = (await requestPromise).postDataJSON();
  expect(body.requestedIdentity).toBe("student");
  expect(body.studentId).toBe("1240035830");
  await expect(page.getByText("注册服务暂时不可用，请稍后重试。")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("teacher 邮箱自动显示老师身份且无学号输入框，点击完成注册直接提交", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.route("**/api/v1/auth/email/registrations/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/profile", (route) =>
    route.fulfill({
      json: { data: { email: "teacher@must.edu.mo", allowedIdentities: ["teacher"] } },
    }),
  );
  await page.route("**/api/v1/auth/email/registrations/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/complete", (route) =>
    route.fulfill({
      status: 503,
      json: { code: "SERVICE_UNAVAILABLE" },
    }),
  );

  await page.goto("/register/profile?tx=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
  await expect(page.getByRole("combobox", { name: "身份", exact: true })).toHaveCount(0);
  await expect(page.getByTestId("signup-identity-readonly")).toContainText("老师");
  await expect(page.getByLabel("学号", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/审核通过后即可进入教师工作区/)).toBeVisible();

  await page.getByLabel("姓名", { exact: true }).fill("陈老师");
  await page.getByLabel("账号密码", { exact: true }).fill("MacaoStudy42");
  await page.getByLabel("确认账号密码", { exact: true }).fill("MacaoStudy42");

  const requestPromise = page.waitForRequest(
    "**/api/v1/auth/email/registrations/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/complete",
  );
  await page.getByRole("button", { name: "完成注册", exact: true }).click();
  const body = (await requestPromise).postDataJSON();
  expect(body.requestedIdentity).toBe("teacher");
  expect(body.studentId).toBeUndefined();
  await expect(page.getByText("注册服务暂时不可用，请稍后重试。")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
