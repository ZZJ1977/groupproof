#!/usr/bin/env node
/**
 * Render 100% English transparent-channel keynote graphics (1920x1080 @ 60fps PNG sequences)
 * AND enlarged breathing-pastel-particle full-backdrop keynote card sequences (02_card_frames/)
 * using local Google Chrome + Playwright. Zero Remotion or network downloads.
 *
 * Usage:
 *   node video-demo/render-overlays.mjs --preview          # Render 1 PNG per graphic into output/02_overlay_previews/
 *   node video-demo/render-overlays.mjs --render           # Render 60fps PNG sequences
 *   node video-demo/render-overlays.mjs --render --item intro_card_full
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const STORYBOARD_PATH = path.join(__dirname, "storyboard.json");
const OUTRO_CONFIG_PATH = path.join(__dirname, "outro-config.json");
const OUTPUT_DIR = path.join(__dirname, "output");
const AUDIO_DIR = path.join(OUTPUT_DIR, "02_audio");
const PREVIEW_DIR = path.join(OUTPUT_DIR, "02_overlay_previews");
const FRAMES_DIR = path.join(OUTPUT_DIR, "02_overlay_frames");
const CARD_FRAMES_DIR = path.join(OUTPUT_DIR, "02_card_frames");

const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const FFPROBE_CANDIDATES = [
  "/Users/motasy_delay/GroupProof-team/video-tools/bin/ffprobe",
  "ffprobe",
];
const WIDTH = 1920;
const HEIGHT = 1080;

function parseArgs(argv) {
  const args = { preview: false, render: false, item: null, concurrency: 4 };
  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--preview") args.preview = true;
    else if (token === "--render") args.render = true;
    else if (token === "--item" && argv[i + 1]) args.item = argv[++i];
    else if (token === "--concurrency" && argv[i + 1]) args.concurrency = Math.max(1, Number(argv[++i]) || 4);
  }
  if (!args.preview && !args.render) args.render = true;
  return args;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function assertNoHan(text, context) {
  if (/[\u4e00-\u9fff]/.test(String(text ?? ""))) {
    throw new Error(`Chinese characters detected in ${context}: ${text}`);
  }
}

function probeClipAudioDuration(clipId, fallback) {
  const wordsPath = path.join(AUDIO_DIR, `${clipId}.words.json`);
  if (fs.existsSync(wordsPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(wordsPath, "utf8"));
      if (Number(data.audioDurationSec) > 0) return Number(data.audioDurationSec);
    } catch {
      // fall through
    }
  }
  const wavPath = path.join(AUDIO_DIR, `${clipId}.wav`);
  if (fs.existsSync(wavPath)) {
    for (const bin of FFPROBE_CANDIDATES) {
      try {
        const out = execFileSync(
          bin,
          ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", wavPath],
          { encoding: "utf8" },
        ).trim();
        const val = Number(out);
        if (Number.isFinite(val) && val > 0) return val;
      } catch {
        // try next
      }
    }
  }
  return fallback;
}

function pillarIconSvg(key) {
  if (key === "privacy") {
    return `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>`;
  }
  if (key === "ip") {
    return `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4"/><path d="M14 13.12c0 2.38 0 6.38-1 8.88"/><path d="M17.29 21.02c.12-.6.43-2.3.5-3.02"/><path d="M2 12a10 10 0 0 1 18-6"/><path d="M2 16h.01"/><path d="M21.8 16c.2-2 .131-5.354 0-6"/><path d="M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2"/><path d="M8.65 22c.21-.66.45-1.32.57-2"/><path d="M9 6.8a6 6 0 0 1 9 5.2v2"/></svg>`;
  }
  return `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 16c0 2.5-2 4-4 4s-4-1.5-4-4"/><path d="M12 3v17"/><path d="m3 7 9-4 9 4"/><path d="m3 7 3 7h-6l3-7Z"/><path d="m21 7 3 7h-6l3-7Z"/></svg>`;
}

function buildOverlayJobs(storyboard, outroConfig) {
  const fps = Number(storyboard.meta?.fps || 60);
  const jobs = [];

  // 1. Intro Brand Title Card (transparent + full breathing particle backdrop)
  const intro = storyboard.introCard || {};
  assertNoHan(intro.title, "introCard.title");
  assertNoHan(intro.tagline, "introCard.tagline");
  assertNoHan(intro.subtitle, "introCard.subtitle");
  const introDur = Number(intro.durationSec || 3.0);
  jobs.push({
    id: intro.id || "intro_card",
    kind: "intro",
    target: "overlay",
    withParticles: false,
    clipId: null,
    durationSec: introDur,
    fps,
    startOffsetSec: 0,
    endOffsetSec: introDur,
    previewRatio: 0.5,
    data: intro,
  });
  jobs.push({
    id: "intro_card_full",
    kind: "intro",
    target: "card",
    withParticles: true,
    safeZoneBottom: 0,
    clipId: null,
    durationSec: introDur,
    fps,
    startOffsetSec: 0,
    endOffsetSec: introDur,
    previewRatio: 0.5,
    data: intro,
  });

  // 2. 4 Chapter Transition Cards (transparent overlays linked to opening clips)
  for (const ch of storyboard.chapters || []) {
    assertNoHan(ch.title, `chapter.${ch.id}.title`);
    assertNoHan(ch.subtitle, `chapter.${ch.id}.subtitle`);
    const hostClip = (storyboard.clips || []).find((c) =>
      (c.overlays || []).some((ov) => ov.type === "chapter" && String(ov.badgeId) === String(ch.number)),
    );
    const hostOv = hostClip?.overlays?.find(
      (ov) => ov.type === "chapter" && String(ov.badgeId) === String(ch.number),
    );
    const startOff = Number(hostOv?.startOffsetSec ?? 0);
    const endOff = Number(hostOv?.endOffsetSec ?? 2.2);
    jobs.push({
      id: ch.id,
      kind: "chapter",
      target: "overlay",
      withParticles: false,
      clipId: hostClip?.id || null,
      durationSec: Math.max(0.8, Number((endOff - startOff).toFixed(3))),
      fps,
      startOffsetSec: startOff,
      endOffsetSec: endOff,
      previewRatio: 0.5,
      data: ch,
    });
  }

  // 3. Dual-Theme Comparison Graphic
  if (storyboard.comparisonGraphic) {
    const cg = storyboard.comparisonGraphic;
    assertNoHan(cg.studentTheme?.label, "comparisonGraphic.studentTheme.label");
    assertNoHan(cg.teacherTheme?.label, "comparisonGraphic.teacherTheme.label");
    jobs.push({
      id: cg.id || "dual_theme_comparison",
      kind: "dual_theme",
      target: "overlay",
      withParticles: false,
      clipId: cg.clipId || "clip_02_design_system",
      durationSec: 6.0,
      fps,
      startOffsetSec: 2.5,
      endOffsetSec: 8.5,
      previewRatio: 0.5,
      data: cg,
    });
  }

  // 4. Corner Callout Badges across clips
  for (const clip of storyboard.clips || []) {
    let calloutIdx = 0;
    for (const ov of clip.overlays || []) {
      if (ov.type !== "callout") continue;
      calloutIdx += 1;
      assertNoHan(ov.title, `${clip.id}.overlay.title`);
      assertNoHan(ov.detail, `${clip.id}.overlay.detail`);
      const start = Number(ov.startOffsetSec ?? 0);
      const end = Number(ov.endOffsetSec ?? clip.durationSec ?? 4);
      const durationSec = Math.max(0.8, Number((end - start).toFixed(3)));
      const safeTag = String(ov.badgeId || calloutIdx)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_|_$/g, "");
      jobs.push({
        id: `callout_${clip.id}_${safeTag || calloutIdx}`,
        kind: "callout",
        target: "overlay",
        withParticles: false,
        clipId: clip.id,
        durationSec,
        fps,
        startOffsetSec: start,
        endOffsetSec: end,
        previewRatio: 0.5,
        data: ov,
      });
    }
  }

  // 5. 100% English Outro Card (transparent + full continuous breathing particle backdrop)
  assertNoHan(outroConfig.attribution, "outro.attribution");
  assertNoHan(outroConfig.title, "outro.title");
  assertNoHan(outroConfig.subtitle, "outro.subtitle");
  for (const kpi of outroConfig.kpis || []) {
    assertNoHan(kpi, "outro.kpi");
  }
  const outroClip = (storyboard.clips || []).find((c) => c.id === "clip_12_outro");
  const outroAudioDur = probeClipAudioDuration("clip_12_outro", 0);
  const outroFullDur = Number(
    Math.max(Number(outroClip?.durationSec || 6.0), outroAudioDur > 0 ? outroAudioDur + 0.35 : 8.8).toFixed(3),
  );
  jobs.push({
    id: "outro_card",
    kind: "outro",
    target: "overlay",
    withParticles: false,
    safeZoneBottom: 0,
    clipId: "clip_12_outro",
    durationSec: Number(outroClip?.durationSec || 6.0),
    fps,
    startOffsetSec: 0,
    endOffsetSec: Number(outroClip?.durationSec || 6.0),
    previewRatio: 0.55,
    data: outroConfig,
  });
  jobs.push({
    id: "outro_card_full",
    kind: "outro",
    target: "card",
    withParticles: true,
    safeZoneBottom: 108,
    clipId: "clip_12_outro",
    durationSec: outroFullDur,
    fps,
    startOffsetSec: 0,
    endOffsetSec: outroFullDur,
    previewRatio: 0.55,
    data: outroConfig,
  });

  // 6. Ethics, Privacy & Legal Governance Card (strictly 6.00s)
  if (storyboard.ethicsLegalCard) {
    const elc = storyboard.ethicsLegalCard;
    assertNoHan(elc.badge, "ethicsLegalCard.badge");
    assertNoHan(elc.title, "ethicsLegalCard.title");
    assertNoHan(elc.subtitle, "ethicsLegalCard.subtitle");
    for (const p of elc.pillars || []) {
      assertNoHan(p.title, `ethicsLegalCard.${p.key}.title`);
      for (const item of p.items || []) {
        assertNoHan(item, `ethicsLegalCard.${p.key}.item`);
      }
    }
    const elDur = Number(elc.durationSec || 6.0);
    jobs.push({
      id: elc.id || "ethics_legal_card",
      kind: "ethics_legal",
      target: "overlay",
      withParticles: false,
      safeZoneBottom: 0,
      clipId: "clip_13_ethics_legal",
      durationSec: elDur,
      fps,
      startOffsetSec: 0,
      endOffsetSec: elDur,
      previewRatio: 0.5,
      data: elc,
    });
    jobs.push({
      id: "ethics_legal_card_full",
      kind: "ethics_legal",
      target: "card",
      withParticles: true,
      safeZoneBottom: 108,
      clipId: "clip_13_ethics_legal",
      durationSec: elDur,
      fps,
      startOffsetSec: 0,
      endOffsetSec: elDur,
      previewRatio: 0.5,
      data: elc,
    });
  }

  return jobs;
}

function buildHtmlForJob(job) {
  const safeBottom = Number(job.safeZoneBottom || 0);
  const bgCss = job.withParticles
    ? "background: radial-gradient(circle at 50% 42%, #13203d 0%, #0b1120 74%) !important;"
    : "background: transparent !important;";

  const commonCss = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 1920px;
      height: 1080px;
      overflow: hidden;
      ${bgCss}
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", Roboto, sans-serif;
      -webkit-font-smoothing: antialiased;
      color: #f8fafc;
    }
    .mono {
      font-family: "SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    #particles {
      position: fixed;
      inset: 0;
      width: 1920px;
      height: 1080px;
      z-index: 0;
      pointer-events: none;
    }
    .stage {
      position: relative;
      z-index: 10;
      width: 1920px;
      height: 1080px;
      padding-bottom: ${safeBottom}px;
      display: flex;
      align-items: center;
      justify-content: center;
      background: transparent;
    }
    .brand-mark {
      width: 50px;
      height: 50px;
      border: 8px solid #3d8bff;
      border-radius: 13px;
      display: inline-block;
      box-shadow: 0 0 28px rgba(36, 107, 250, 0.48);
    }
    .rainbow-border {
      position: relative;
    }
    .rainbow-border::before {
      content: "";
      position: absolute;
      inset: 0;
      padding: 2px;
      border-radius: inherit;
      background: conic-gradient(from var(--angle, 0deg), #246bfa, #7b61ff, #3d8bff, #1fb89a, #f59e0b, #246bfa);
      -webkit-mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
      -webkit-mask-composite: xor;
      mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
      mask-composite: exclude;
      pointer-events: none;
    }
    .live-pill {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      padding: 9px 20px;
      border-radius: 999px;
      background: rgba(15, 118, 110, 0.24);
      border: 1px solid rgba(45, 212, 191, 0.48);
      color: #5eead4;
      font-size: 18px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }
    .live-dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: #2dd4bf;
      box-shadow: 0 0 14px #2dd4bf;
    }
  `;

  let bodyHtml = "";
  let extraCss = "";

  if (job.kind === "intro") {
    const d = job.data;
    extraCss = `
      .intro-card {
        width: 1440px;
        padding: 76px 86px;
        border-radius: 32px;
        background: rgba(11, 18, 34, 0.92);
        border: 1px solid rgba(255, 255, 255, 0.16);
        box-shadow: 0 42px 110px -24px rgba(2, 6, 23, 0.78), 0 0 72px -18px rgba(36, 107, 250, 0.48);
        backdrop-filter: blur(24px);
        transform: translateY(var(--ty, 0px)) scale(var(--sc, 1));
        opacity: var(--op, 1);
      }
      .intro-top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 36px; }
      .brand-row { display: flex; align-items: center; gap: 22px; }
      .brand-name { font-size: 76px; font-weight: 800; letter-spacing: -0.03em; color: #ffffff; line-height: 1; }
      .intro-live { font-size: 19px; padding: 10px 22px; }
      .tagline {
        font-size: 46px;
        font-weight: 740;
        letter-spacing: -0.025em;
        line-height: 1.22;
        background: linear-gradient(120deg, #ffffff 10%, #bae6fd 55%, #7dd3fc 100%);
        -webkit-background-clip: text;
        -webkit-text-fill-color: transparent;
        margin-bottom: 24px;
      }
      .stack {
        font-size: 24px;
        color: #94a3b8;
        font-weight: 550;
        letter-spacing: 0.02em;
      }
    `;
    bodyHtml = `
      <div class="stage">
        <div class="intro-card rainbow-border" id="card">
          <div class="intro-top">
            <div class="brand-row">
              <span class="brand-mark"></span>
              <span class="brand-name">${escapeHtml(d.title || "GroupProof")}</span>
            </div>
            <span class="live-pill intro-live"><span class="live-dot"></span>${escapeHtml(d.badge || "Live Demo")}</span>
          </div>
          <div class="tagline">${escapeHtml(d.tagline)}</div>
          <div class="stack mono">${escapeHtml(d.subtitle)}</div>
        </div>
      </div>
    `;
  } else if (job.kind === "chapter") {
    const d = job.data;
    const accent = escapeHtml(d.accent || "#246bfa");
    extraCss = `
      .stage { justify-content: flex-start; align-items: flex-start; padding: 48px 56px; }
      .chapter-card {
        display: flex;
        align-items: center;
        gap: 22px;
        padding: 20px 30px;
        border-radius: 18px;
        background: rgba(15, 23, 42, 0.91);
        border: 1px solid rgba(255, 255, 255, 0.16);
        box-shadow: 0 24px 56px -16px rgba(2, 6, 23, 0.62);
        backdrop-filter: blur(18px);
        transform: translateX(var(--tx, 0px)) scale(var(--sc, 1));
        opacity: var(--op, 1);
      }
      .ch-num {
        width: 58px;
        height: 58px;
        border-radius: 14px;
        background: ${accent};
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 24px;
        font-weight: 800;
        color: #fff;
        box-shadow: 0 10px 24px -6px ${accent}99;
      }
      .ch-kicker {
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.14em;
        text-transform: uppercase;
        color: #93c5fd;
        margin-bottom: 4px;
      }
      .ch-title { font-size: 26px; font-weight: 750; letter-spacing: -0.02em; color: #fff; }
      .ch-sub { font-size: 14px; color: #cbd5e1; margin-top: 3px; }
    `;
    bodyHtml = `
      <div class="stage">
        <div class="chapter-card" id="card">
          <div class="ch-num mono">${escapeHtml(d.number)}</div>
          <div>
            <div class="ch-kicker mono">Chapter ${escapeHtml(d.number)}</div>
            <div class="ch-title">${escapeHtml(d.title)}</div>
            <div class="ch-sub">${escapeHtml(d.subtitle)}</div>
          </div>
        </div>
      </div>
    `;
  } else if (job.kind === "dual_theme") {
    const st = job.data.studentTheme || {};
    const tt = job.data.teacherTheme || {};
    extraCss = `
      .dual-wrap {
        width: 1180px;
        padding: 36px 40px;
        border-radius: 24px;
        background: rgba(15, 23, 42, 0.92);
        border: 1px solid rgba(255, 255, 255, 0.16);
        box-shadow: 0 36px 80px -20px rgba(2, 6, 23, 0.72);
        backdrop-filter: blur(20px);
        transform: translateY(var(--ty, 0px)) scale(var(--sc, 1));
        opacity: var(--op, 1);
      }
      .dual-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 24px;
      }
      .dual-title { font-size: 24px; font-weight: 750; letter-spacing: -0.02em; }
      .dual-sub { font-size: 14px; color: #94a3b8; }
      .dual-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; }
      .theme-box {
        border-radius: 16px;
        padding: 24px;
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.12);
      }
      .theme-scope {
        display: inline-block;
        padding: 5px 11px;
        border-radius: 8px;
        font-size: 13px;
        font-weight: 700;
        margin-bottom: 12px;
      }
      .theme-label { font-size: 20px; font-weight: 700; color: #fff; margin-bottom: 14px; }
      .token-row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
      .swatch {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 6px 12px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.7);
        border: 1px solid rgba(255, 255, 255, 0.12);
        font-size: 13px;
        color: #e2e8f0;
      }
      .dot { width: 12px; height: 12px; border-radius: 50%; }
    `;
    bodyHtml = `
      <div class="stage">
        <div class="dual-wrap rainbow-border" id="card">
          <div class="dual-head">
            <div>
              <div class="dual-title">Dual-Scope Design System</div>
              <div class="dual-sub">Shared Lucian tokens &amp; physical button physics across isolated role themes</div>
            </div>
            <span class="live-pill mono" style="text-transform:none;font-size:13px;padding:6px 14px;">prefers-reduced-motion: reduce</span>
          </div>
          <div class="dual-grid">
            <div class="theme-box">
              <div class="theme-scope mono" style="background:${escapeHtml(st.accentSoft || "#e0f2fe")};color:${escapeHtml(st.accent || "#0369a1")};">${escapeHtml(st.scope)}</div>
              <div class="theme-label">${escapeHtml(st.label)}</div>
              <div class="token-row mono">
                <span class="swatch"><span class="dot" style="background:${escapeHtml(st.accent || "#0369a1")};"></span>${escapeHtml(st.accent || "#0369a1")}</span>
                <span class="swatch">radius ${escapeHtml(st.radius || "8px")}</span>
                <span class="swatch">hover -0.5px · active 0.97</span>
              </div>
            </div>
            <div class="theme-box">
              <div class="theme-scope mono" style="background:${escapeHtml(tt.accentSoft || "#e8f0fe")};color:${escapeHtml(tt.accent || "#3370ff")};">${escapeHtml(tt.scope)}</div>
              <div class="theme-label">${escapeHtml(tt.label)}</div>
              <div class="token-row mono">
                <span class="swatch"><span class="dot" style="background:${escapeHtml(tt.accent || "#3370ff")};"></span>${escapeHtml(tt.accent || "#3370ff")}</span>
                <span class="swatch">cards/pills ${escapeHtml(tt.radius || "12px")}</span>
                <span class="swatch">.gp-rainbow-ring · preserveWidth</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  } else if (job.kind === "callout") {
    const d = job.data;
    const corner = d.corner || "top-right";
    const posCss = {
      "top-right": "justify-content: flex-end; align-items: flex-start; padding: 40px 44px;",
      "top-left": "justify-content: flex-start; align-items: flex-start; padding: 40px 44px;",
      "bottom-right": "justify-content: flex-end; align-items: flex-end; padding: 44px 44px;",
      "bottom-left": "justify-content: flex-start; align-items: flex-end; padding: 44px 44px;",
    }[corner] || "justify-content: flex-end; align-items: flex-start; padding: 40px 44px;";

    extraCss = `
      .stage { ${posCss} }
      .callout {
        max-width: 520px;
        display: flex;
        align-items: flex-start;
        gap: 14px;
        padding: 16px 20px;
        border-radius: 16px;
        background: rgba(15, 23, 42, 0.88);
        border: 1px solid rgba(255, 255, 255, 0.18);
        box-shadow: 0 22px 48px -14px rgba(2, 6, 23, 0.58), 0 0 0 1px rgba(59, 130, 246, 0.16);
        backdrop-filter: blur(18px);
        transform: translateY(var(--ty, 0px)) scale(var(--sc, 1));
        opacity: var(--op, 1);
      }
      .badge-chip {
        flex: 0 0 auto;
        padding: 6px 11px;
        border-radius: 10px;
        background: linear-gradient(135deg, #246bfa, #3d8bff);
        color: #ffffff;
        font-size: 13px;
        font-weight: 800;
        letter-spacing: 0.02em;
        box-shadow: 0 6px 18px -4px rgba(36, 107, 250, 0.55);
      }
      .c-title { font-size: 17px; font-weight: 720; color: #ffffff; line-height: 1.25; }
      .c-detail { font-size: 13px; color: #cbd5e1; margin-top: 4px; line-height: 1.4; }
    `;
    bodyHtml = `
      <div class="stage">
        <div class="callout rainbow-border" id="card">
          <div class="badge-chip mono">${escapeHtml(d.badgeId || "UX")}</div>
          <div>
            <div class="c-title">${escapeHtml(d.title)}</div>
            <div class="c-detail">${escapeHtml(d.detail)}</div>
          </div>
        </div>
      </div>
    `;
  } else if (job.kind === "outro") {
    const d = job.data;
    const kpisHtml = (d.kpis || [])
      .map((kpi) => `<span class="kpi-pill">${escapeHtml(kpi)}</span>`)
      .join("");
    const repoHtml =
      d.showGithubRepo === true && d.githubRepo
        ? `<div class="repo-row mono">${escapeHtml(d.githubRepo)}</div>`
        : "";

    extraCss = `
      .outro-card {
        width: 1480px;
        padding: 68px 78px;
        border-radius: 32px;
        background: rgba(11, 18, 34, 0.92);
        border: 1px solid rgba(255, 255, 255, 0.16);
        box-shadow: 0 42px 110px -22px rgba(2, 6, 23, 0.82), 0 0 76px -18px rgba(36, 107, 250, 0.45);
        backdrop-filter: blur(24px);
        text-align: center;
        transform: translateY(var(--ty, 0px)) scale(var(--sc, 1));
        opacity: var(--op, 1);
      }
      .outro-top {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 18px;
        margin-bottom: 28px;
      }
      .outro-brand {
        font-size: 72px;
        font-weight: 800;
        letter-spacing: -0.03em;
        color: #ffffff;
        line-height: 1;
      }
      .outro-live { font-size: 18px; padding: 9px 20px; }
      .outro-attr {
        font-size: 28px;
        font-weight: 680;
        color: #93c5fd;
        margin-bottom: 14px;
      }
      .outro-sub {
        font-size: 24px;
        color: #cbd5e1;
        margin-bottom: 40px;
      }
      .kpi-grid {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 14px;
        margin-bottom: 20px;
      }
      .kpi-pill {
        padding: 13px 24px;
        border-radius: 999px;
        background: rgba(30, 41, 59, 0.92);
        border: 1px solid rgba(148, 163, 184, 0.32);
        color: #f8fafc;
        font-size: 20px;
        font-weight: 650;
        box-shadow: 0 6px 16px rgba(2, 6, 23, 0.28);
      }
      .repo-row {
        margin-top: 14px;
        display: inline-block;
        padding: 10px 22px;
        border-radius: 12px;
        background: rgba(36, 107, 250, 0.18);
        border: 1px solid rgba(59, 130, 246, 0.38);
        color: #bfdbfe;
        font-size: 18px;
        font-weight: 600;
      }
    `;
    bodyHtml = `
      <div class="stage">
        <div class="outro-card rainbow-border" id="card">
          <div class="outro-top">
            <span class="brand-mark"></span>
            <span class="outro-brand">${escapeHtml(d.title || "GroupProof")}</span>
            <span class="live-pill outro-live"><span class="live-dot"></span>${escapeHtml(d.badge || "Live Demo")}</span>
          </div>
          <div class="outro-attr">${escapeHtml(d.attribution)}</div>
          <div class="outro-sub">${escapeHtml(d.subtitle)}</div>
          <div class="kpi-grid">${kpisHtml}</div>
          ${repoHtml}
        </div>
      </div>
    `;
  } else if (job.kind === "ethics_legal") {
    const d = job.data;
    const pillarsHtml = (d.pillars || [])
      .map((p) => {
        const itemsHtml = (p.items || [])
          .map((item) => `<li><span class="b-dot"></span><span>${escapeHtml(item)}</span></li>`)
          .join("");
        return `
          <div class="pillar-card">
            <div class="pillar-head">
              <span class="pillar-icon">${pillarIconSvg(p.key)}</span>
              <h2 class="pillar-title">${escapeHtml(p.title)}</h2>
            </div>
            <ul class="pillar-list">${itemsHtml}</ul>
          </div>
        `;
      })
      .join("");

    extraCss = `
      .ethics-card {
        width: 1500px;
        padding: 56px 64px;
        border-radius: 32px;
        background: rgba(11, 18, 34, 0.92);
        border: 1px solid rgba(255, 255, 255, 0.16);
        box-shadow: 0 42px 110px -22px rgba(2, 6, 23, 0.82), 0 0 76px -18px rgba(36, 107, 250, 0.44);
        backdrop-filter: blur(24px);
        transform: translateY(var(--ty, 0px)) scale(var(--sc, 1));
        opacity: var(--op, 1);
      }
      .ethics-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 20px;
        margin-bottom: 34px;
      }
      .ethics-title {
        font-size: 44px;
        font-weight: 800;
        letter-spacing: -0.025em;
        line-height: 1.15;
        background: linear-gradient(120deg, #ffffff 15%, #bae6fd 60%, #99f6e4 100%);
        -webkit-background-clip: text;
        -webkit-text-fill-color: transparent;
      }
      .ethics-badge {
        flex: 0 0 auto;
        padding: 9px 20px;
        border-radius: 999px;
        background: rgba(36, 107, 250, 0.22);
        border: 1px solid rgba(96, 165, 250, 0.48);
        color: #93c5fd;
        font-size: 16px;
        font-weight: 750;
        letter-spacing: 0.06em;
        text-transform: uppercase;
      }
      .pillar-grid {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 24px;
        margin-bottom: 30px;
      }
      .pillar-card {
        padding: 28px 28px 30px;
        border-radius: 22px;
        background: rgba(30, 41, 59, 0.65);
        border: 1px solid rgba(148, 163, 184, 0.24);
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
      }
      .pillar-head {
        display: flex;
        align-items: center;
        gap: 14px;
        margin-bottom: 20px;
      }
      .pillar-icon {
        width: 48px;
        height: 48px;
        border-radius: 14px;
        background: linear-gradient(135deg, rgba(36, 107, 250, 0.35), rgba(31, 184, 154, 0.25));
        border: 1px solid rgba(125, 211, 252, 0.35);
        color: #93c5fd;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: 0 0 auto;
      }
      .pillar-title {
        font-size: 24px;
        font-weight: 740;
        color: #ffffff;
        letter-spacing: -0.015em;
        line-height: 1.2;
      }
      .pillar-list {
        list-style: none;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .pillar-list li {
        display: flex;
        align-items: center;
        gap: 12px;
        font-size: 17px;
        font-weight: 560;
        color: #e2e8f0;
        line-height: 1.35;
      }
      .b-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #38bdf8;
        box-shadow: 0 0 10px #38bdf8;
        flex: 0 0 auto;
      }
      .ethics-foot {
        text-align: center;
        font-size: 18px;
        font-weight: 600;
        color: #94a3b8;
        letter-spacing: 0.01em;
      }
    `;
    bodyHtml = `
      <div class="stage">
        <div class="ethics-card rainbow-border" id="card">
          <div class="ethics-top">
            <h1 class="ethics-title">${escapeHtml(d.title)}</h1>
            <span class="ethics-badge mono">${escapeHtml(d.badge || "Responsible Engineering")}</span>
          </div>
          <div class="pillar-grid">${pillarsHtml}</div>
          <div class="ethics-foot">${escapeHtml(d.subtitle)}</div>
        </div>
      </div>
    `;
  }

  const particleCanvasHtml = job.withParticles ? `<canvas id="particles" width="1920" height="1080"></canvas>` : "";
  const holdFull = job.target === "card";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <style>${commonCss}${extraCss}</style>
</head>
<body>
  ${particleCanvasHtml}
  ${bodyHtml}
  <script>
    const WITH_PARTICLES = ${job.withParticles ? "true" : "false"};
    const HOLD_FULL = ${holdFull ? "true" : "false"};

    // Deterministic seeded pastel particles (strictly background z-index: 0)
    const PASTEL_COLORS = [
      [147, 197, 253], // #93c5fd sky
      [196, 181, 253], // #c4b5fd lavender
      [153, 246, 228], // #99f6e4 mint
      [251, 207, 232], // #fbcfe8 rose
      [253, 230, 138], // #fde68a gold
      [165, 243, 252], // #a5f3fc cyan
    ];

    function makeRng(seed) {
      let s = seed >>> 0;
      return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
      };
    }

    const rng = makeRng(20261128);
    const PARTICLES = Array.from({ length: 136 }, (_, idx) => {
      const col = PASTEL_COLORS[idx % PASTEL_COLORS.length];
      return {
        x0: rng() * 1920,
        y0: rng() * 1080,
        vx: (rng() - 0.5) * 16,
        vy: (rng() - 0.5) * 11,
        r0: 5.5 + rng() * 14.0,
        phase: rng() * Math.PI * 2,
        breathFreq: 0.8 + rng() * 1.0,
        baseAlpha: 0.22 + rng() * 0.20,
        col,
      };
    });

    function drawParticles(timeSec) {
      const canvas = document.getElementById("particles");
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, 1920, 1080);

      const cardEl = document.getElementById("card");
      const cardRect = cardEl ? cardEl.getBoundingClientRect() : null;

      const positions = PARTICLES.map((p) => {
        const x = ((p.x0 + p.vx * timeSec + Math.sin(timeSec * 0.55 + p.phase) * 16) % 1980 + 1980) % 1980 - 30;
        const y = ((p.y0 + p.vy * timeSec + Math.cos(timeSec * 0.48 + p.phase) * 14) % 1140 + 1140) % 1140 - 30;
        const breath = 0.5 + 0.5 * Math.sin(timeSec * p.breathFreq * 1.55 + p.phase);
        const r = p.r0 * (0.76 + 0.48 * breath);
        let alpha = Math.max(0.14, Math.min(0.44, p.baseAlpha * (0.62 + 0.62 * breath)));
        if (
          cardRect &&
          x >= cardRect.left + 12 &&
          x <= cardRect.right - 12 &&
          y >= cardRect.top + 12 &&
          y <= cardRect.bottom - 12
        ) {
          alpha *= 0.18;
        }
        return { x, y, r, alpha, col: p.col };
      });

      // Faint pastel links between nearby particles
      ctx.lineWidth = 1.1;
      for (let i = 0; i < positions.length; i += 1) {
        const a = positions[i];
        for (let j = i + 1; j < positions.length; j += 1) {
          const b = positions[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < 165 * 165) {
            const dist = Math.sqrt(d2);
            const linkAlpha = Math.min(0.11, (1 - dist / 165) * Math.min(a.alpha, b.alpha) * 0.45);
            ctx.strokeStyle = \`rgba(\${a.col[0]},\${a.col[1]},\${a.col[2]},\${linkAlpha.toFixed(4)})\`;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }
      }

      // Soft radial bokeh pastel halos + glowing core
      for (const pt of positions) {
        const [r, g, b] = pt.col;
        const grad = ctx.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, pt.r * 2.8);
        grad.addColorStop(0, \`rgba(\${r},\${g},\${b},\${Math.min(0.65, pt.alpha * 1.35).toFixed(4)})\`);
        grad.addColorStop(0.32, \`rgba(\${r},\${g},\${b},\${(pt.alpha * 0.68).toFixed(4)})\`);
        grad.addColorStop(1, \`rgba(\${r},\${g},\${b},0)\`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.r * 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    function easeOutBack(t) {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
    }
    function easeOutCubic(t) {
      return 1 - Math.pow(1 - t, 3);
    }

    window.__setTime = function(timeSec, durationSec) {
      if (WITH_PARTICLES) {
        drawParticles(timeSec);
      }
      const card = document.getElementById("card");
      if (!card) return;
      const enterDur = Math.min(0.38, durationSec * 0.25);
      const exitDur = HOLD_FULL ? 0 : Math.min(0.28, durationSec * 0.2);
      let op = 1;
      let sc = 1;
      let ty = 0;
      let tx = 0;
      if (timeSec < enterDur && enterDur > 0) {
        const p = Math.max(0, Math.min(1, timeSec / enterDur));
        const e = easeOutBack(p);
        op = Math.min(1, p * 1.4);
        sc = 0.92 + 0.08 * e;
        ty = (1 - easeOutCubic(p)) * 18;
        tx = (1 - easeOutCubic(p)) * -24;
      } else if (!HOLD_FULL && timeSec > durationSec - exitDur && exitDur > 0) {
        const p = Math.max(0, Math.min(1, (durationSec - timeSec) / exitDur));
        op = p;
        sc = 0.96 + 0.04 * p;
        ty = (1 - p) * -10;
        tx = (1 - p) * -12;
      }
      card.style.setProperty("--op", op.toFixed(4));
      card.style.setProperty("--sc", sc.toFixed(4));
      card.style.setProperty("--ty", ty.toFixed(2) + "px");
      card.style.setProperty("--tx", tx.toFixed(2) + "px");
      card.style.setProperty("--angle", ((timeSec * 120) % 360).toFixed(1) + "deg");
    };
  </script>
</body>
</html>`;
}

async function renderPreview(browser, jobs) {
  fs.mkdirSync(PREVIEW_DIR, { recursive: true });
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
  const manifest = [];
  for (const job of jobs) {
    const html = buildHtmlForJob(job);
    await page.setContent(html, { waitUntil: "load" });
    const t = Number((job.durationSec * (job.previewRatio ?? 0.5)).toFixed(3));
    await page.evaluate(({ tSec, dur }) => window.__setTime(tSec, dur), { tSec: t, dur: job.durationSec });
    const fileName = `${job.id}.png`;
    const outPath = path.join(PREVIEW_DIR, fileName);
    await page.screenshot({ path: outPath, omitBackground: !job.withParticles });
    manifest.push({ ...job, previewPath: path.relative(REPO_ROOT, outPath) });
    console.log(`[preview] ${fileName}`);
  }
  await page.close();
  fs.writeFileSync(path.join(PREVIEW_DIR, "manifest.json"), JSON.stringify(manifest, null, 2));
}

async function renderSequences(browser, jobs, concurrency) {
  fs.mkdirSync(FRAMES_DIR, { recursive: true });
  fs.mkdirSync(CARD_FRAMES_DIR, { recursive: true });
  const queue = [...jobs];
  const overlayManifest = [];
  const cardManifest = [];

  async function worker() {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
    while (queue.length > 0) {
      const job = queue.shift();
      if (!job) break;
      const baseDir = job.target === "card" ? CARD_FRAMES_DIR : FRAMES_DIR;
      const dir = path.join(baseDir, job.id);
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });

      const totalFrames = Math.max(1, Math.round(job.durationSec * job.fps));
      await page.setContent(buildHtmlForJob(job), { waitUntil: "load" });
      for (let frameIdx = 0; frameIdx < totalFrames; frameIdx += 1) {
        const t = frameIdx / job.fps;
        await page.evaluate(({ tSec, dur }) => window.__setTime(tSec, dur), { tSec: t, dur: job.durationSec });
        const frameName = `frame_${String(frameIdx + 1).padStart(6, "0")}.png`;
        await page.screenshot({ path: path.join(dir, frameName), omitBackground: !job.withParticles });
      }
      const entry = {
        id: job.id,
        kind: job.kind,
        target: job.target,
        clipId: job.clipId,
        fps: job.fps,
        durationSec: job.durationSec,
        totalFrames,
        startOffsetSec: job.startOffsetSec,
        endOffsetSec: job.endOffsetSec,
        corner: job.data?.corner || "center",
        framesDir: path.relative(REPO_ROOT, dir),
      };
      if (job.target === "card") cardManifest.push(entry);
      else overlayManifest.push(entry);
      console.log(`[render:${job.target}] ${job.id}: ${totalFrames} frames @ ${job.fps}fps`);
    }
    await page.close();
  }

  const workers = Array.from({ length: Math.min(concurrency, jobs.length || 1) }, () => worker());
  await Promise.all(workers);

  function mergeManifest(manifestPath, incoming) {
    if (!incoming.length) return;
    let combined = incoming;
    if (fs.existsSync(manifestPath)) {
      try {
        const prev = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
        if (Array.isArray(prev)) {
          const map = new Map(prev.map((x) => [x.id, x]));
          for (const item of incoming) map.set(item.id, item);
          combined = [...map.values()];
        }
      } catch {
        combined = incoming;
      }
    }
    fs.writeFileSync(manifestPath, JSON.stringify(combined, null, 2));
  }

  mergeManifest(path.join(FRAMES_DIR, "manifest.json"), overlayManifest);
  mergeManifest(path.join(CARD_FRAMES_DIR, "manifest.json"), cardManifest);
}

async function main() {
  const args = parseArgs(process.argv);
  const storyboard = JSON.parse(fs.readFileSync(STORYBOARD_PATH, "utf8"));
  const outroConfig = JSON.parse(fs.readFileSync(OUTRO_CONFIG_PATH, "utf8"));
  let jobs = buildOverlayJobs(storyboard, outroConfig);
  if (args.item) {
    jobs = jobs.filter((j) => j.id === args.item);
    if (jobs.length === 0) {
      throw new Error(`No overlay job matched --item ${args.item}`);
    }
  }

  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });

  try {
    if (args.preview) {
      await renderPreview(browser, jobs);
    }
    if (args.render) {
      await renderSequences(browser, jobs, args.concurrency);
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
