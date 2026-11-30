#!/usr/bin/env node
/**
 * GroupProof 100% English Demo Screen Recorder (Playwright + local Chrome).
 *
 * ZERO downloads: uses local /Applications/Google Chrome.app/Contents/MacOS/Google Chrome
 * and local node_modules/playwright. Never calls `source .env`.
 *
 * Modes:
 *   node video-demo/record-clips.mjs --smoke                 # 2880x1620 keyframes for all 12 clips (no ffmpeg!)
 *   node video-demo/record-clips.mjs --record                # High-FPS CDP screencast PNG sequences + manifests
 *   node video-demo/record-clips.mjs --record --clip clip_08_teacher_morphnav_toast
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const STORYBOARD_PATH = path.join(__dirname, "storyboard.json");
const OUTRO_CONFIG_PATH = path.join(__dirname, "outro-config.json");
const OUTPUT_DIR = path.join(__dirname, "output");
const SEED_META_PATH = path.join(OUTPUT_DIR, ".seed-meta.json");
const SMOKE_DIR = path.join(OUTPUT_DIR, "00_smoke");
const FRAMES_ROOT = path.join(OUTPUT_DIR, "00_frames");
const AUTH_STUDENT_PATH = path.join(OUTPUT_DIR, ".auth-student.json");
const AUTH_TEACHER_PATH = path.join(OUTPUT_DIR, ".auth-teacher.json");

const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

// Seeded defaults from services/api/scripts/seed_en_video_demo.py (overridden by .seed-meta.json / env / CLI)
const DEFAULT_SEED = {
  baseUrl: process.env.DEMO_BASE_URL || "http://localhost:3000",
  password: process.env.DEMO_PASSWORD || "GroupProof-Demo-2026!",
  leadUsername: process.env.DEMO_LEAD_USERNAME || "demo-en-lead",
  teacherUsername: process.env.DEMO_TEACHER_USERNAME || "demo-en-teacher",
  courseId: process.env.DEMO_COURSE_ID || "a009865b-1d52-499a-8025-9283dc9dc834",
  projectId: process.env.DEMO_PROJECT_ID || "de037496-a867-4386-86a6-d5223b5bbb4f",
  independentProjectId: process.env.DEMO_INDEPENDENT_PROJECT_ID || "4cb20f26-867d-423d-adf9-d75c4f1cb200",
  pendingVerificationTaskId: process.env.DEMO_PENDING_TASK_ID || "ceb33fa2-6cff-4788-90a7-2a263db59f66",
};

function parseArgs(argv) {
  const args = {
    smoke: false,
    record: false,
    clip: null,
    baseUrl: null,
    courseId: null,
    projectId: null,
    independentProjectId: null,
    pendingVerificationTaskId: null,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const t = argv[i];
    if (t === "--smoke") args.smoke = true;
    else if (t === "--record") args.record = true;
    else if (t === "--clip" && argv[i + 1]) args.clip = argv[++i];
    else if (t === "--base-url" && argv[i + 1]) args.baseUrl = argv[++i];
    else if (t === "--course-id" && argv[i + 1]) args.courseId = argv[++i];
    else if (t === "--project-id" && argv[i + 1]) args.projectId = argv[++i];
    else if (t === "--independent-project-id" && argv[i + 1]) args.independentProjectId = argv[++i];
    else if (t === "--pending-task-id" && argv[i + 1]) args.pendingVerificationTaskId = argv[++i];
  }
  if (!args.smoke && !args.record) args.smoke = true;
  return args;
}

function loadSeedMeta(cliArgs) {
  let fileMeta = {};
  if (fs.existsSync(SEED_META_PATH)) {
    fileMeta = JSON.parse(fs.readFileSync(SEED_META_PATH, "utf8"));
  }
  return {
    baseUrl: (cliArgs.baseUrl || fileMeta.baseUrl || DEFAULT_SEED.baseUrl).replace(/\/$/, ""),
    password: fileMeta.password || DEFAULT_SEED.password,
    leadUsername: fileMeta.leadUsername || DEFAULT_SEED.leadUsername,
    teacherUsername: fileMeta.teacherUsername || DEFAULT_SEED.teacherUsername,
    courseId: cliArgs.courseId || fileMeta.courseId || DEFAULT_SEED.courseId,
    projectId: cliArgs.projectId || fileMeta.projectId || DEFAULT_SEED.projectId,
    independentProjectId:
      cliArgs.independentProjectId || fileMeta.independentProjectId || DEFAULT_SEED.independentProjectId,
    pendingVerificationTaskId:
      cliArgs.pendingVerificationTaskId ||
      fileMeta.pendingVerificationTaskId ||
      DEFAULT_SEED.pendingVerificationTaskId,
  };
}

function interpolateRoute(route, seed) {
  if (!route) return route;
  return route
    .replaceAll("${courseId}", seed.courseId)
    .replaceAll("${projectId}", seed.projectId)
    .replaceAll("${independentProjectId}", seed.independentProjectId)
    .replaceAll("${pendingVerificationTaskId}", seed.pendingVerificationTaskId);
}

function installDemoHud() {
  if (window.__gpDemoHudInstalled) return;
  window.__gpDemoHudInstalled = true;

  const ensureHud = () => {
    if (!document.body) return null;
    let root = document.getElementById("gp-demo-hud-root");
    if (root) return root;

    const style = document.createElement("style");
    style.id = "gp-demo-hud-style";
    style.textContent = [
      "nextjs-portal, [data-nextjs-toast], #__next-build-indicator { display: none !important; visibility: hidden !important; }",
      "#gp-demo-hud-root { position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; overflow: hidden; }",
      "#gp-demo-cursor { position: fixed; top: 0; left: 0; width: 24px; height: 24px; transform: translate3d(720px, 405px, 0) scale(1); transform-origin: 4px 3px; transition: transform 420ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease; filter: drop-shadow(0 3px 8px rgba(15, 23, 42, 0.32)); opacity: 0; will-change: transform; }",
      "#gp-demo-cursor.is-visible { opacity: 1; }",
      "#gp-demo-cursor.is-down { transform: translate3d(var(--cx, 720px), var(--cy, 405px), 0) scale(0.84); }",
      ".gp-demo-ripple { position: fixed; width: 34px; height: 34px; margin-left: -17px; margin-top: -17px; border-radius: 9999px; border: 2.5px solid #246bfa; background: rgba(36, 107, 250, 0.16); animation: gp-demo-ripple-anim 520ms cubic-bezier(0.16, 1, 0.3, 1) forwards; pointer-events: none; }",
      "@keyframes gp-demo-ripple-anim { 0% { transform: scale(0.25); opacity: 0.95; } 100% { transform: scale(1.7); opacity: 0; } }",
      "#gp-demo-kbd-hud { position: fixed; left: 24px; bottom: 24px; display: inline-flex; align-items: center; gap: 10px; padding: 9px 14px; border-radius: 12px; background: rgba(15, 23, 42, 0.88); border: 1px solid rgba(255, 255, 255, 0.16); box-shadow: 0 12px 32px -10px rgba(2, 6, 23, 0.55); backdrop-filter: blur(12px); color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', sans-serif; font-size: 12px; font-weight: 600; opacity: 0; transform: translateY(8px) scale(0.96); transition: opacity 180ms ease, transform 220ms cubic-bezier(0.22, 1, 0.36, 1); }",
      "#gp-demo-kbd-hud.is-visible { opacity: 1; transform: translateY(0) scale(1); }",
      "#gp-demo-kbd-key { display: inline-flex; align-items: center; justify-content: center; padding: 3px 8px; border-radius: 7px; background: rgba(59, 130, 246, 0.24); border: 1px solid rgba(96, 165, 250, 0.45); color: #93c5fd; font-family: 'SF Mono', ui-monospace, Menlo, monospace; font-size: 11px; font-weight: 700; }",
    ].join("\n");
    if (document.head) document.head.appendChild(style);

    root = document.createElement("div");
    root.id = "gp-demo-hud-root";
    root.innerHTML =
      '<div id="gp-demo-cursor" aria-hidden="true">' +
      '<svg viewBox="0 0 24 24" width="24" height="24" fill="none">' +
      '<path d="M4.5 3.2L19.2 11.1L12.3 13.1L9.6 19.8L4.5 3.2Z" fill="#ffffff" stroke="#0f172a" stroke-width="1.6" stroke-linejoin="round"/>' +
      "</svg></div>" +
      '<div id="gp-demo-kbd-hud" aria-hidden="true">' +
      '<kbd id="gp-demo-kbd-key"></kbd><span id="gp-demo-kbd-label"></span></div>';
    document.body.appendChild(root);
    return root;
  };

  let hudTimer = null;
  window.__gpHudMove = (x, y) => {
    const root = ensureHud();
    if (!root) return;
    const cur = document.getElementById("gp-demo-cursor");
    if (!cur) return;
    cur.style.setProperty("--cx", `${x}px`);
    cur.style.setProperty("--cy", `${y}px`);
    cur.style.transform = `translate3d(${x}px, ${y}px, 0) scale(1)`;
    cur.classList.add("is-visible");
  };

  window.__gpHudClick = (x, y) => {
    const root = ensureHud();
    if (!root) return;
    window.__gpHudMove(x, y);
    const cur = document.getElementById("gp-demo-cursor");
    if (cur) {
      cur.classList.add("is-down");
      setTimeout(() => cur.classList.remove("is-down"), 140);
    }
    const ripple = document.createElement("span");
    ripple.className = "gp-demo-ripple";
    ripple.style.left = `${x}px`;
    ripple.style.top = `${y}px`;
    root.appendChild(ripple);
    setTimeout(() => ripple.remove(), 550);
  };

  window.__gpHudHideCursor = () => {
    const cur = document.getElementById("gp-demo-cursor");
    if (cur) cur.classList.remove("is-visible");
  };

  window.__gpHudKey = (keys, label, durationMs = 2000) => {
    const root = ensureHud();
    if (!root) return;
    const box = document.getElementById("gp-demo-kbd-hud");
    const kEl = document.getElementById("gp-demo-kbd-key");
    const lEl = document.getElementById("gp-demo-kbd-label");
    if (!box || !kEl || !lEl) return;
    kEl.textContent = keys;
    lEl.textContent = label || "";
    box.classList.add("is-visible");
    if (hudTimer) clearTimeout(hudTimer);
    hudTimer = setTimeout(() => box.classList.remove("is-visible"), durationMs);
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ensureHud, { once: true });
  } else {
    ensureHud();
  }
}

async function waitForPageReady(page) {
  await page.waitForLoadState("domcontentloaded");
  await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
  await page.evaluate(async () => {
    if (document.fonts?.ready) await document.fonts.ready;
  });
  await page
    .waitForFunction(
      () => {
        const skeletons = document.querySelectorAll(
          '.animate-pulse, .gp-skeleton, [aria-busy="true"]:not(button):not([type="submit"])',
        );
        for (const el of skeletons) {
          const rect = el.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) return false;
        }
        return true;
      },
      { timeout: 10000 },
    )
    .catch(() => {});
  await page.waitForTimeout(300);
}

function isTransientDevChunkError(errText) {
  return /SyntaxError:\s*Invalid or unexpected token|ChunkLoadError|Loading chunk \d+ failed/i.test(
    String(errText || ""),
  );
}

async function gotoWithDevWarmup(page, url, tracker) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const errIdxBefore = tracker ? tracker.pageErrors.length : 0;
    if (attempt === 0) {
      await page.goto(url, { waitUntil: "domcontentloaded" });
    } else {
      await page.waitForTimeout(1200);
      await page.reload({ waitUntil: "domcontentloaded" });
    }
    await waitForPageReady(page);

    if (!tracker || tracker.pageErrors.length <= errIdxBefore) {
      return;
    }
    const freshErrors = tracker.pageErrors.slice(errIdxBefore);
    if (!freshErrors.every(isTransientDevChunkError) || attempt === 2) {
      return;
    }
    tracker.warnings.push(`Recovered transient Next dev chunk error on ${url} (attempt ${attempt + 1}); reloading.`);
    tracker.pageErrors.length = errIdxBefore;
  }
}

async function forceEnglishCookie(context, baseUrl) {
  const url = new URL(baseUrl);
  await context.addCookies([
    {
      name: "gp_locale",
      value: "en",
      domain: url.hostname,
      path: "/",
    },
  ]);
}

async function ensureEnglishInPage(page) {
  const changed = await page.evaluate(async () => {
    await fetch("/api/locale", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ locale: "en" }),
    }).catch(() => {});
    try {
      const raw = await fetch("/api/v1/auth/session").then((r) => r.json());
      const s = raw?.data ?? raw;
      if (s?.authenticated && s?.csrfToken && s?.user?.preferredLocale !== "en") {
        const res = await fetch("/api/v1/me/preferences", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": s.csrfToken,
          },
          body: JSON.stringify({ preferredLocale: "en" }),
        }).catch(() => null);
        return Boolean(res?.ok);
      }
    } catch {
      // ignore if unauthenticated
    }
    return false;
  });
  return changed;
}

async function isSessionAuthenticated(context, baseUrl, expectedUsername) {
  const page = await context.newPage();
  try {
    await page.goto(`${baseUrl}/login`, { waitUntil: "domcontentloaded", timeout: 15000 });
    const result = await page.evaluate(async (expectedUser) => {
      const res = await fetch("/api/v1/auth/session");
      if (!res.ok) return { ok: false };
      const raw = await res.json();
      const session = raw?.data ?? raw;
      if (!session?.authenticated) return { ok: false };
      if (!expectedUser) return { ok: true };
      const meRes = await fetch("/api/v1/me");
      if (!meRes.ok) return { ok: false };
      const meRaw = await meRes.json();
      const me = meRaw?.data ?? meRaw;
      return { ok: (me?.user?.username ?? me?.username) === expectedUser };
    }, expectedUsername || null);
    return Boolean(result?.ok);
  } catch {
    return false;
  } finally {
    await page.close();
  }
}

async function loginAndSaveState(browser, baseUrl, username, password, statePath) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 810 },
    deviceScaleFactor: 2,
    locale: "en-US",
  });
  await context.addInitScript(installDemoHud);
  await forceEnglishCookie(context, baseUrl);

  const page = await context.newPage();
  await page.goto(`${baseUrl}/login`, { waitUntil: "domcontentloaded" });
  await waitForPageReady(page);
  await ensureEnglishInPage(page);

  await page.locator('.u403-f:not(.u403-pw) input').fill(username);
  await page.locator('.u403-pw input').fill(password);
  await page.locator('.u403-go').click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 });
  await waitForPageReady(page);
  await ensureEnglishInPage(page);
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForPageReady(page);

  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  await context.storageState({ path: statePath });
  await page.close();
  return context;
}

async function createRoleContext(browser, baseUrl, role, seed) {
  const opts = {
    viewport: { width: 1440, height: 810 },
    deviceScaleFactor: 2,
    locale: "en-US",
  };

  if (role === "public" || role === "outro") {
    const ctx = await browser.newContext(opts);
    await ctx.addInitScript(installDemoHud);
    await forceEnglishCookie(ctx, baseUrl);
    return ctx;
  }

  const isTeacher = role === "teacher";
  const statePath = isTeacher ? AUTH_TEACHER_PATH : AUTH_STUDENT_PATH;
  const expectedUser = isTeacher ? seed.teacherUsername : seed.leadUsername;

  if (fs.existsSync(statePath)) {
    const ctx = await browser.newContext({ ...opts, storageState: statePath });
    await ctx.addInitScript(installDemoHud);
    await forceEnglishCookie(ctx, baseUrl);
    if (await isSessionAuthenticated(ctx, baseUrl, expectedUser)) {
      return ctx;
    }
    await ctx.close();
  }

  return loginAndSaveState(browser, baseUrl, expectedUser, seed.password, statePath);
}

async function moveCursorToLocator(page, locator, click = false) {
  const box = await locator.boundingBox();
  if (!box) return false;
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  await page.evaluate(
    ({ px, py, doClick }) => {
      if (doClick) window.__gpHudClick?.(px, py);
      else window.__gpHudMove?.(px, py);
    },
    { px: x, py: y, doClick: click },
  );
  await page.mouse.move(x, y, { steps: 10 });
  return true;
}

async function resolveLocator(page, selector, index = 0, fallbackSelector = null) {
  let loc = page.locator(selector);
  if ((await loc.count()) === 0 && fallbackSelector) {
    loc = page.locator(fallbackSelector);
  }
  if ((await loc.count()) === 0) return null;
  const target = loc.nth(Math.min(index, (await loc.count()) - 1));
  if (!(await target.isVisible().catch(() => false))) return null;
  return target;
}

async function runAction(page, action, seed, mode, tracker) {
  const isSmoke = mode === "smoke";
  switch (action.type) {
    case "wait": {
      await page.waitForTimeout(isSmoke ? Math.min(250, action.ms || 250) : action.ms || 500);
      return;
    }
    case "scroll": {
      await page.evaluate((y) => window.scrollTo({ top: y, behavior: "smooth" }), action.y || 0);
      await page.waitForTimeout(isSmoke ? 250 : 450);
      return;
    }
    case "hover": {
      const target = await resolveLocator(page, action.selector, action.index || 0, action.fallbackSelector);
      if (target) {
        await target.scrollIntoViewIfNeeded().catch(() => {});
        await moveCursorToLocator(page, target, false);
        await target.hover().catch(() => {});
        await page.waitForTimeout(isSmoke ? 150 : 280);
      }
      return;
    }
    case "pressHold": {
      const target = await resolveLocator(page, action.selector, action.index || 0, action.fallbackSelector);
      if (target) {
        const box = await target.boundingBox();
        if (box) {
          await moveCursorToLocator(page, target, false);
          await page.mouse.down();
          await page.waitForTimeout(action.ms || 200);
          await page.mouse.up();
        }
      }
      return;
    }
    case "press": {
      const label = action.note || action.key;
      await page.evaluate(
        ({ k, l }) => window.__gpHudKey?.(k.replace("Meta+", "Cmd+"), l, 1800),
        { k: action.key, l: label },
      );
      await page.keyboard.press(action.key);
      await page.waitForTimeout(isSmoke ? 180 : 320);
      return;
    }
    case "type": {
      const target = await resolveLocator(page, action.selector, action.index || 0, action.fallbackSelector);
      if (target) {
        await moveCursorToLocator(page, target, true);
        await target.click();
        if (action.clear) await target.fill("");
        await target.fill(action.value || "");
        await page.waitForTimeout(isSmoke ? 100 : 220);
      }
      return;
    }
    case "click": {
      // Avoid 409 attach-course submit on already-grouped CS301-EN-DEMO; also skip final login submit in smoke so /login frame is preserved
      if (
        action.selector?.includes("attach-course") ||
        action.note?.includes("Attach standalone project")
      ) {
        return;
      }
      let selector = action.selector;
      let fallback = action.fallbackSelector || null;
      if (selector === '[data-testid="teacher-roster-toggle"]') {
        fallback = '[data-testid="roster-toggle-btn"]';
      }
      if (selector?.includes('Attach to Course')) {
        fallback = 'button:has-text("Move to course")';
      }
      const target = await resolveLocator(page, selector, action.index || 0, fallback);
      if (target) {
        await target.scrollIntoViewIfNeeded().catch(() => {});
        await moveCursorToLocator(page, target, true);
        await target.click();
        await page.waitForTimeout(isSmoke ? 200 : 320);
      }
      return;
    }
    case "drag": {
      if (isSmoke) return; // keep seeded Team Plaza intact during smoke
      const srcSel =
        action.sourceSelector === '[data-testid^="student-entity-"]'
          ? '[data-testid="ungrouped-pool-dropzone"] [data-testid^="student-entity-"]'
          : action.sourceSelector;
      const src = await resolveLocator(page, srcSel, action.sourceIndex || 0, action.sourceSelector);
      const dst = await resolveLocator(page, action.targetSelector, action.targetIndex || 1);
      if (src && dst) {
        await page.evaluate(() => window.__gpHudKey?.("Drag", "Join-only team drop", 2200));
        await moveCursorToLocator(page, src, false);
        await src.dragTo(dst);
        await page.waitForTimeout(450);
      }
      return;
    }
    case "navigate": {
      const nextRoute = interpolateRoute(action.route, seed);
      const url = `${seed.baseUrl}${nextRoute}`;
      await gotoWithDevWarmup(page, url, tracker);
      if (action.fallbackRoute && (await page.locator('[data-testid="b-not-connected"]').count()) > 0) {
        await gotoWithDevWarmup(page, `${seed.baseUrl}${interpolateRoute(action.fallbackRoute, seed)}`, tracker);
      }
      return;
    }
    default:
      tracker.warnings.push(`Unknown action type: ${action.type}`);
  }
}

async function renderOutroSmoke(browser, outPath) {
  const outroConfig = JSON.parse(fs.readFileSync(OUTRO_CONFIG_PATH, "utf8"));
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 810 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const kpis = (outroConfig.kpis || [])
    .map(
      (k) =>
        `<span style="padding:8px 16px;border-radius:999px;background:rgba(30,41,59,0.9);border:1px solid rgba(148,163,184,0.28);color:#f1f5f9;font-size:13px;font-weight:600;">${k}</span>`,
    )
    .join("");
  const repo =
    outroConfig.showGithubRepo === true && outroConfig.githubRepo
      ? `<div style="margin-top:16px;color:#bfdbfe;font-family:monospace;font-size:13px;">${outroConfig.githubRepo}</div>`
      : "";
  await page.setContent(`<!doctype html><html lang="en"><body style="margin:0;width:1440px;height:810px;display:flex;align-items:center;justify-content:center;background:radial-gradient(circle at 50% 35%,#172554,#0b1120 72%);font-family:-apple-system,BlinkMacSystemFont,sans-serif;color:#fff;">
    <div style="width:940px;padding:48px 54px;border-radius:24px;background:rgba(15,23,42,0.92);border:1px solid rgba(255,255,255,0.16);text-align:center;box-shadow:0 36px 90px -20px rgba(0,0,0,0.7);">
      <div style="display:flex;align-items:center;justify-content:center;gap:12px;margin-bottom:18px;">
        <span style="width:26px;height:26px;border:5px solid #3d8bff;border-radius:7px;display:inline-block;"></span>
        <span style="font-size:40px;font-weight:800;">${outroConfig.title}</span>
        <span style="padding:4px 12px;border-radius:999px;background:rgba(15,118,110,0.25);border:1px solid rgba(45,212,191,0.45);color:#5eead4;font-size:11px;font-weight:700;text-transform:uppercase;">${outroConfig.badge}</span>
      </div>
      <div style="font-size:17px;font-weight:650;color:#93c5fd;margin-bottom:10px;">${outroConfig.attribution}</div>
      <div style="font-size:15px;color:#cbd5e1;margin-bottom:26px;">${outroConfig.subtitle}</div>
      <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:10px;">${kpis}</div>
      ${repo}
    </div>
  </body></html>`);
  await page.screenshot({ path: outPath });
  await ctx.close();
}

async function processClip(browser, clip, seed, mode) {
  const tracker = {
    clipId: clip.id,
    route: interpolateRoute(clip.route, seed),
    pageErrors: [],
    serverErrors: [],
    warnings: [],
    status: "ok",
  };

  if (clip.role === "outro") {
    if (mode === "smoke") {
      fs.mkdirSync(SMOKE_DIR, { recursive: true });
      const smokePath = path.join(SMOKE_DIR, `${clip.id}.png`);
      await renderOutroSmoke(browser, smokePath);
      tracker.screenshot = path.relative(REPO_ROOT, smokePath);
    }
    return tracker;
  }

  let ctx = await createRoleContext(browser, seed.baseUrl, clip.role === "sync" ? "student" : clip.role, seed);
  let page = await ctx.newPage();

  const attachListeners = (p) => {
    p.on("pageerror", (err) => tracker.pageErrors.push(err?.stack ? `${err.name}: ${err.message} (${err.stack.split("\n")[1]?.trim() || ""})` : String(err)));
    p.on("response", (res) => {
      if (res.status() >= 500) {
        tracker.serverErrors.push(`${res.status()} ${res.url()}`);
      }
    });
  };
  attachListeners(page);

  let cdp = null;
  const framesDir = path.join(FRAMES_ROOT, clip.id);
  if (mode === "record") {
    fs.rmSync(framesDir, { recursive: true, force: true });
    fs.mkdirSync(framesDir, { recursive: true });
  }
  const frameEntries = [];
  let frameCounter = 0;
  let screencastStartMs = Date.now();
  let elapsedOffsetSec = 0;
  let lastTimestampSec = -0.001;
  let ackChain = Promise.resolve();

  const startScreencast = async (targetPage) => {
    if (mode !== "record") return;
    fs.mkdirSync(framesDir, { recursive: true });
    cdp = await targetPage.context().newCDPSession(targetPage);
    screencastStartMs = Date.now();
    cdp.on("Page.screencastFrame", (evt) => {
      const rawElapsed = elapsedOffsetSec + (Date.now() - screencastStartMs) / 1000;
      const monotonicT = Math.max(lastTimestampSec + 0.001, rawElapsed);
      lastTimestampSec = monotonicT;
      frameCounter += 1;
      const fileName = `frame_${String(frameCounter).padStart(6, "0")}.png`;
      frameEntries.push({ file: fileName, t: Number(monotonicT.toFixed(4)) });
      const buf = Buffer.from(evt.data, "base64");
      ackChain = ackChain
        .then(() => fs.promises.writeFile(path.join(framesDir, fileName), buf))
        .then(() => cdp.send("Page.screencastFrameAck", { sessionId: evt.sessionId }))
        .catch(() => {});
    });
    await cdp.send("Page.startScreencast", {
      format: "png",
      everyNthFrame: 1,
      maxWidth: 2880,
      maxHeight: 1620,
    });
  };

  const stopScreencast = async () => {
    if (cdp) {
      await cdp.send("Page.stopScreencast").catch(() => {});
      await ackChain;
      await cdp.detach().catch(() => {});
      elapsedOffsetSec = Math.max(
        elapsedOffsetSec + (Date.now() - screencastStartMs) / 1000,
        lastTimestampSec + 0.01,
      );
      cdp = null;
    }
  };

  try {
    await gotoWithDevWarmup(page, `${seed.baseUrl}${tracker.route}`, tracker);
    if (await ensureEnglishInPage(page)) {
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForPageReady(page);
    }

    if (mode === "record") {
      await startScreencast(page);
    }

    // Run storyboard actions cleanly
    for (let i = 0; i < (clip.actions || []).length; i += 1) {
      const action = clip.actions[i];

      // Special handling for clip_01_login: capture smoke keyframe BEFORE final redirect, then complete auth & save storageState
      if (clip.id === "clip_01_login" && i === (clip.actions.length - 1) && mode === "smoke") {
        fs.mkdirSync(SMOKE_DIR, { recursive: true });
        const smokePath = path.join(SMOKE_DIR, `${clip.id}.png`);
        await page.screenshot({ path: smokePath });
        tracker.screenshot = path.relative(REPO_ROOT, smokePath);
        if (!fs.existsSync(AUTH_STUDENT_PATH)) {
          await runAction(page, action, seed, mode, tracker);
          await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 }).catch(() => {});
          await waitForPageReady(page);
          await ctx.storageState({ path: AUTH_STUDENT_PATH });
        }
        continue;
      }

      // Special handling for clip_02_design_system switching to teacher shell
      if (clip.id === "clip_02_design_system" && action.type === "navigate" && action.route.startsWith("/teacher")) {
        if (mode === "smoke") {
          fs.mkdirSync(SMOKE_DIR, { recursive: true });
          const smokePath = path.join(SMOKE_DIR, `${clip.id}.png`);
          await page.screenshot({ path: smokePath });
          tracker.screenshot = path.relative(REPO_ROOT, smokePath);
        }
        await stopScreencast();
        await ctx.close();
        ctx = await createRoleContext(browser, seed.baseUrl, "teacher", seed);
        page = await ctx.newPage();
        attachListeners(page);
        await gotoWithDevWarmup(page, `${seed.baseUrl}${interpolateRoute(action.route, seed)}`, tracker);
        if (mode === "record") await startScreencast(page);
        continue;
      }

      // Special handling for clip_06_student_contrib_report: capture smoke on Contribution v2 5-dim chart before moving to /reports
      if (clip.id === "clip_06_student_contrib_report" && action.type === "navigate" && mode === "smoke") {
        fs.mkdirSync(SMOKE_DIR, { recursive: true });
        const smokePath = path.join(SMOKE_DIR, `${clip.id}.png`);
        await page.screenshot({ path: smokePath });
        tracker.screenshot = path.relative(REPO_ROOT, smokePath);
      }

      // Special handling for clip_07_teacher_dashboard_cmdk: capture smoke while Cmd+K QuickSwitcher is open before Escape
      if (clip.id === "clip_07_teacher_dashboard_cmdk" && action.key === "Escape" && mode === "smoke") {
        fs.mkdirSync(SMOKE_DIR, { recursive: true });
        const smokePath = path.join(SMOKE_DIR, `${clip.id}.png`);
        await page.screenshot({ path: smokePath });
        tracker.screenshot = path.relative(REPO_ROOT, smokePath);
      }

      // Special handling for clip_11_realtime_sync: capture smoke while AttachCourseControl dialog is open, then switch to Teacher
      if (action.type === "navigateAsTeacher") {
        if (mode === "smoke") {
          fs.mkdirSync(SMOKE_DIR, { recursive: true });
          const smokePath = path.join(SMOKE_DIR, `${clip.id}.png`);
          await page.screenshot({ path: smokePath });
          tracker.screenshot = path.relative(REPO_ROOT, smokePath);
        }
        await stopScreencast();
        await ctx.close();
        ctx = await createRoleContext(browser, seed.baseUrl, "teacher", seed);
        page = await ctx.newPage();
        attachListeners(page);
        await gotoWithDevWarmup(page, `${seed.baseUrl}${interpolateRoute(action.route, seed)}`, tracker);
        if (mode === "record") await startScreencast(page);
        continue;
      }

      await runAction(page, action, seed, mode, tracker);

      if (clip.id === "clip_01_login" && i === (clip.actions.length - 1) && mode === "record") {
        await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 }).catch(() => {});
        await waitForPageReady(page);
        await ctx.storageState({ path: AUTH_STUDENT_PATH });
      }
    }

    if (mode === "smoke" && !tracker.screenshot) {
      fs.mkdirSync(SMOKE_DIR, { recursive: true });
      const smokePath = path.join(SMOKE_DIR, `${clip.id}.png`);
      await page.evaluate(() => window.__gpHudHideCursor?.());
      await page.screenshot({ path: smokePath });
      tracker.screenshot = path.relative(REPO_ROOT, smokePath);
    }

    if (mode === "record") {
      await page.waitForTimeout(350);
      await stopScreencast();
      fs.writeFileSync(
        path.join(framesDir, "frames_manifest.json"),
        JSON.stringify(
          {
            clipId: clip.id,
            durationSec: clip.durationSec,
            fps: 60,
            viewport: { width: 1440, height: 810, deviceScaleFactor: 2 },
            frames: frameEntries,
          },
          null,
          2,
        ),
      );
      tracker.frameCount = frameEntries.length;
    }
  } finally {
    await stopScreencast();
    await ctx.close();
  }

  if (tracker.pageErrors.length > 0 || tracker.serverErrors.length > 0) {
    tracker.status = "error";
  }
  return tracker;
}

async function main() {
  const args = parseArgs(process.argv);
  const seed = loadSeedMeta(args);
  const storyboard = JSON.parse(fs.readFileSync(STORYBOARD_PATH, "utf8"));
  const mode = args.record ? "record" : "smoke";

  let clips = storyboard.clips || [];
  if (args.clip) {
    clips = clips.filter((c) => c.id === args.clip);
    if (clips.length === 0) {
      throw new Error(`No clip matched --clip ${args.clip}`);
    }
  }

  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });

  const results = [];
  try {
    for (const clip of clips) {
      console.log(`[${mode}] ${clip.id} -> ${interpolateRoute(clip.route, seed)}`);
      const res = await processClip(browser, clip, seed, mode);
      results.push(res);
      if (res.status !== "ok") {
        console.error(`[error] ${clip.id}:`, res.pageErrors, res.serverErrors);
      }
    }
  } finally {
    await browser.close();
  }

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const reportName = mode === "smoke" ? "smoke_report.json" : "record_report.json";
  const reportPath = path.join(OUTPUT_DIR, reportName);
  let mergedResults = results;
  if (args.clip && fs.existsSync(reportPath)) {
    try {
      const prev = JSON.parse(fs.readFileSync(reportPath, "utf8"));
      if (Array.isArray(prev)) {
        const byId = new Map(prev.map((item) => [item.clipId, item]));
        for (const item of results) byId.set(item.clipId, item);
        const order = (storyboard.clips || []).map((c) => c.id);
        mergedResults = [...byId.values()].sort(
          (a, b) => order.indexOf(a.clipId) - order.indexOf(b.clipId),
        );
      }
    } catch {
      mergedResults = results;
    }
  }
  fs.writeFileSync(reportPath, JSON.stringify(mergedResults, null, 2));

  const failed = results.filter((r) => r.status !== "ok");
  if (failed.length > 0) {
    console.error(`Failed clips: ${failed.map((f) => f.clipId).join(", ")}`);
    process.exit(1);
  }
  console.log(`[done] ${mode} finished cleanly for ${results.length} clip(s).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
