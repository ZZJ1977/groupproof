#!/usr/bin/env node
/**
 * Render 1920x180 @ 60fps transparent floating compact white-pill English subtitle overlays
 * with word-by-word Lucian spring pop-in & whole-sentence fade-out.
 *
 * Uses local Google Chrome + Playwright (omitBackground: true) + exact WordBoundary
 * timestamps from video-demo/output/02_audio/<clip_id>.words.json. Zero downloads.
 *
 * Usage:
 *   node video-demo/render-subtitles.mjs --preview
 *   node video-demo/render-subtitles.mjs --render
 *   node video-demo/render-subtitles.mjs --render --clip clip_01_login
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STORYBOARD_PATH = path.join(__dirname, "storyboard.json");
const OUTPUT_DIR = path.join(__dirname, "output");
const AUDIO_DIR = path.join(OUTPUT_DIR, "02_audio");
const PREVIEW_DIR = path.join(OUTPUT_DIR, "02_subtitle_previews");
const FRAMES_ROOT = path.join(OUTPUT_DIR, "02_subtitle_frames");

const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const WIDTH = 1920;
const HEIGHT = 180;
const FPS = 60;
const WORD_POP_SEC = 0.16;

function parseArgs(argv) {
  const args = { preview: false, render: false, clip: null, concurrency: 4 };
  for (let i = 2; i < argv.length; i += 1) {
    const t = argv[i];
    if (t === "--preview") args.preview = true;
    else if (t === "--render") args.render = true;
    else if (t === "--clip" && argv[i + 1]) args.clip = argv[++i];
    else if (t === "--concurrency" && argv[i + 1]) args.concurrency = Math.max(1, Number(argv[++i]) || 4);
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

function buildSubtitleHtml(wordsData) {
  const phrasesJson = JSON.stringify(wordsData.phrases || []);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: ${WIDTH}px;
      height: ${HEIGHT}px;
      overflow: hidden;
      background: transparent;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Helvetica Neue", "Inter", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .bar {
      width: ${WIDTH}px;
      height: ${HEIGHT}px;
      background: transparent;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px 80px;
    }
    .phrase {
      display: inline-block;
      width: fit-content;
      max-width: 1480px;
      padding: 11px 28px;
      border-radius: 14px;
      background: rgba(255, 255, 255, 0.94);
      border: 1px solid rgba(15, 23, 42, 0.08);
      box-shadow: 0 12px 30px -10px rgba(15, 23, 42, 0.22);
      text-align: center;
      font-size: 27px;
      font-weight: 620;
      line-height: 1.32;
      letter-spacing: -0.012em;
      color: #0f172a;
      opacity: 0;
      will-change: opacity, transform;
    }
    .w {
      display: inline-block;
      white-space: pre;
      will-change: opacity, transform;
    }
  </style>
</head>
<body>
  <div class="bar">
    <div class="phrase" id="phrase"></div>
  </div>
  <script>
    const PHRASES = ${phrasesJson};
    const POP_DUR = ${WORD_POP_SEC};
    const phraseEl = document.getElementById("phrase");
    let renderedIdx = -2;
    let wordEls = [];

    function easeOutBack(t) {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
    }
    function easeOutCubic(t) {
      return 1 - Math.pow(1 - t, 3);
    }

    function findActivePhraseIndex(t) {
      for (let i = 0; i < PHRASES.length; i += 1) {
        const p = PHRASES[i];
        if (t >= p.startSec - 0.001 && t <= p.fadeOutEnd + 0.001) {
          return i;
        }
      }
      return -1;
    }

    window.__setTime = function(t) {
      const idx = findActivePhraseIndex(t);
      if (idx !== renderedIdx) {
        renderedIdx = idx;
        phraseEl.innerHTML = "";
        wordEls = [];
        if (idx >= 0) {
          const p = PHRASES[idx];
          for (let i = 0; i < p.words.length; i += 1) {
            const span = document.createElement("span");
            span.className = "w";
            span.textContent = (i > 0 ? " " : "") + p.words[i].text;
            phraseEl.appendChild(span);
            wordEls.push(span);
          }
        }
      }

      if (idx < 0) {
        phraseEl.style.display = "none";
        phraseEl.style.opacity = "0";
        phraseEl.style.transform = "translateY(0px)";
        return;
      }

      const p = PHRASES[idx];
      let visibleCount = 0;
      let firstWordK = 1;

      for (let i = 0; i < p.words.length; i += 1) {
        const w = p.words[i];
        const el = wordEls[i];
        if (!el) continue;
        if (t < w.startSec - 0.0005) {
          el.style.display = "none";
          el.style.opacity = "0";
        } else {
          el.style.display = "inline-block";
          visibleCount += 1;
          if (t < w.startSec + POP_DUR) {
            const k = Math.max(0, Math.min(1, (t - w.startSec) / POP_DUR));
            if (i === 0) firstWordK = k;
            const op = Math.min(1, 0.30 + k * 1.4);
            const sc = 0.88 + 0.12 * easeOutBack(k);
            const ty = (1 - easeOutCubic(k)) * 8;
            el.style.opacity = op.toFixed(4);
            el.style.transform = "translateY(" + ty.toFixed(2) + "px) scale(" + sc.toFixed(4) + ")";
          } else {
            el.style.opacity = "1";
            el.style.transform = "translateY(0px) scale(1)";
          }
        }
      }

      if (visibleCount === 0) {
        phraseEl.style.display = "none";
        phraseEl.style.opacity = "0";
        phraseEl.style.transform = "translateY(0px)";
        return;
      }

      let pOp = visibleCount === 1 && firstWordK < 1 ? Math.min(1, 0.35 + firstWordK * 1.3) : 1;
      let pTy = 0;
      if (t > p.endSec && p.fadeOutEnd > p.endSec) {
        const q = Math.max(0, Math.min(1, (t - p.endSec) / (p.fadeOutEnd - p.endSec)));
        const eased = easeOutCubic(q);
        pOp = Math.min(pOp, 1 - eased);
        pTy = -5 * eased;
      }
      phraseEl.style.display = pOp <= 0.005 ? "none" : "inline-block";
      phraseEl.style.opacity = pOp.toFixed(4);
      phraseEl.style.transform = "translateY(" + pTy.toFixed(2) + "px)";
    };
  </script>
</body>
</html>`;
}

function mergeIntervals(intervals) {
  if (!intervals.length) return [];
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const out = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i += 1) {
    const [s, e] = sorted[i];
    const last = out[out.length - 1];
    if (s <= last[1] + 1 / FPS) {
      last[1] = Math.max(last[1], e);
    } else {
      out.push([s, e]);
    }
  }
  return out;
}

function buildKeyframeSchedule(wordsData, targetDurationSec) {
  const rawIntervals = [];
  for (const p of wordsData.phrases || []) {
    for (const w of p.words || []) {
      rawIntervals.push([Math.max(0, w.startSec), Math.min(targetDurationSec, w.startSec + 0.18)]);
    }
    rawIntervals.push([Math.max(0, p.endSec), Math.min(targetDurationSec, p.fadeOutEnd + 0.02)]);
  }
  const active = mergeIntervals(rawIntervals);
  const dt = 1 / FPS;
  const schedule = [];
  let cursor = 0;

  for (const [start, end] of active) {
    if (start > cursor + 0.002) {
      schedule.push({ t: cursor, duration: start - cursor });
      cursor = start;
    }
    while (cursor < end - 0.0005) {
      const nextT = Math.min(end, cursor + dt);
      const step = Math.max(dt * 0.5, nextT - cursor);
      schedule.push({ t: cursor, duration: step });
      cursor += dt;
    }
    cursor = Math.max(cursor, end);
  }
  if (cursor < targetDurationSec - 0.002) {
    schedule.push({ t: cursor, duration: targetDurationSec - cursor });
  }
  if (schedule.length === 0) {
    schedule.push({ t: 0, duration: targetDurationSec });
  }
  return schedule;
}

async function renderClipSubtitles(browser, job, mode) {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
  await page.setContent(buildSubtitleHtml(job.wordsData), { waitUntil: "load" });

  if (mode === "preview") {
    fs.mkdirSync(PREVIEW_DIR, { recursive: true });
    const phrases = job.wordsData.phrases || [];
    const midPhrase = phrases[Math.min(phrases.length - 1, 0)];
    const sampleT = midPhrase ? Math.min(midPhrase.endSec, midPhrase.startSec + 1.2) : 0.5;
    await page.evaluate((t) => window.__setTime(t), sampleT);
    const outPath = path.join(PREVIEW_DIR, `${job.clipId}.png`);
    await page.screenshot({ path: outPath, omitBackground: true });
    console.log(`[subtitle-preview] ${job.clipId}.png (t=${sampleT.toFixed(2)}s)`);
    await page.close();
    return;
  }

  const outDir = path.join(FRAMES_ROOT, job.clipId);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const schedule = buildKeyframeSchedule(job.wordsData, job.targetDur);
  const concatLines = ["ffconcat version 1.0"];
  let lastFile = null;

  for (let i = 0; i < schedule.length; i += 1) {
    const item = schedule[i];
    await page.evaluate((t) => window.__setTime(t), item.t);
    const fname = `frame_${String(i + 1).padStart(6, "0")}.png`;
    const fpath = path.join(outDir, fname);
    await page.screenshot({ path: fpath, omitBackground: true });
    concatLines.push(`file '${fpath.replace(/'/g, "'\\''")}'`);
    concatLines.push(`duration ${item.duration.toFixed(6)}`);
    lastFile = fpath;
  }
  if (lastFile) {
    concatLines.push(`file '${lastFile.replace(/'/g, "'\\''")}'`);
  }
  fs.writeFileSync(path.join(outDir, "_ffconcat.txt"), `${concatLines.join("\n")}\n`, "utf8");
  fs.writeFileSync(
    path.join(outDir, "manifest.json"),
    JSON.stringify({ clipId: job.clipId, targetDurationSec: job.targetDur, frames: schedule.length }, null, 2),
  );
  console.log(`[subtitle-render] ${job.clipId}: ${schedule.length} adaptive keyframes for ${job.targetDur.toFixed(2)}s`);
  await page.close();
}

async function main() {
  const args = parseArgs(process.argv);
  const storyboard = JSON.parse(fs.readFileSync(STORYBOARD_PATH, "utf8"));
  const jobs = [];

  for (const clip of storyboard.clips || []) {
    if (args.clip && clip.id !== args.clip) continue;
    const wordsPath = path.join(AUDIO_DIR, `${clip.id}.words.json`);
    if (!fs.existsSync(wordsPath)) {
      if (clip.voiceover) {
        throw new Error(`Missing ${wordsPath}. Run build-deliverables.py --tts first.`);
      }
      continue;
    }
    const wordsData = JSON.parse(fs.readFileSync(wordsPath, "utf8"));
    const sbDur = Number(clip.durationSec || 10);
    const audioDur = Number(wordsData.audioDurationSec || 0);
    const targetDur =
      clip.id === "clip_13_ethics_legal"
        ? Math.max(6.0, audioDur > 0 ? Math.min(6.0, Math.max(6.0, audioDur + 0.25)) : 6.0)
        : Math.max(sbDur, audioDur > 0 ? audioDur + 0.35 : 0);
    jobs.push({ clipId: clip.id, wordsData, targetDur });
  }

  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });

  try {
    if (args.preview) {
      for (const job of jobs) {
        await renderClipSubtitles(browser, job, "preview");
      }
    }
    if (args.render) {
      const queue = [...jobs];
      const workers = Array.from({ length: Math.min(args.concurrency, queue.length || 1) }, async () => {
        while (queue.length > 0) {
          const job = queue.shift();
          if (job) await renderClipSubtitles(browser, job, "render");
        }
      });
      await Promise.all(workers);
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
