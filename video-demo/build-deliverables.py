#!/usr/bin/env python3
"""GroupProof English Demo Video Deliverable Builder (Phase 4 Full-Bleed Cinema Edition).

Strictly uses Python stdlib + user-installed local tools (ffmpeg/ffprobe/edge-tts in
/Users/motasy_delay/GroupProof-team/video-tools/). NEVER runs pip/npm/brew/curl/wget
or downloads anything.

Outputs under video-demo/output/:
  01_raw_clips/*.mp4                 (2880x1620 @ 60fps clean H.264 masters)
  02_transparent_overlays/*.mov      (1920x1080 @ 60fps ProRes 4444 Alpha)
  02_transparent_overlays/*.webm     (1920x1080 @ 60fps VP9 Alpha)
  02_transparent_overlays/subtitle_bar_*.mov (1920x180 @ 60fps ProRes 4444 Alpha pill captions)
  02_card_videos/*.mp4               (1920x1080 @ 60fps full-bleed breathing pastel particle cards)
  02_subtitle_bars/*.mov             (1920x180 @ 60fps ProRes 4444 Alpha WordBoundary pill captions)
  02_audio/*.wav + *.words.json + *.srt (100% English VO, -14 LUFS, NO BGM)
  03_precomposited_chapters/*.mp4    (1920x1080 @ 60fps full-bleed composited chapters)
  04_rough_cut_full_1080p60.mp4      (1920x1080 @ 60fps full stitched cut, -14 LUFS, NO BGM)
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

VIDEO_DEMO_DIR = Path(__file__).resolve().parent
REPO_ROOT = VIDEO_DEMO_DIR.parent
STORYBOARD_PATH = VIDEO_DEMO_DIR / "storyboard.json"
OUTRO_CONFIG_PATH = VIDEO_DEMO_DIR / "outro-config.json"

OUTPUT_DIR = VIDEO_DEMO_DIR / "output"
FRAMES_ROOT = OUTPUT_DIR / "00_frames"
RAW_CLIPS_DIR = OUTPUT_DIR / "01_raw_clips"
OVERLAY_FRAMES_DIR = OUTPUT_DIR / "02_overlay_frames"
CARD_FRAMES_DIR = OUTPUT_DIR / "02_card_frames"
CARD_VIDEOS_DIR = OUTPUT_DIR / "02_card_videos"
SUBTITLE_FRAMES_DIR = OUTPUT_DIR / "02_subtitle_frames"
SUBTITLE_BARS_DIR = OUTPUT_DIR / "02_subtitle_bars"
TRANSPARENT_OVERLAYS_DIR = OUTPUT_DIR / "02_transparent_overlays"
AUDIO_DIR = OUTPUT_DIR / "02_audio"
PRECOMPOSITED_DIR = OUTPUT_DIR / "03_precomposited_chapters"
ROUGH_CUT_PATH = OUTPUT_DIR / "04_rough_cut_full_1080p60.mp4"

CHROME_PATH = Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
EXTRA_TOOL_DIRS = [
    REPO_ROOT.parent / "video-tools" / "bin",
    REPO_ROOT.parent / "video-tools" / ".venv" / "bin",
]
HAN_RE = re.compile(r"[\u4e00-\u9fff]")

EDGE_TTS_WORDBOUNDARY_HELPER = r"""
import asyncio, json, sys
import edge_tts

text = sys.argv[1]
voice = sys.argv[2]
rate = sys.argv[3]
out_mp3 = sys.argv[4]
out_raw_json = sys.argv[5]

async def run():
    comm = edge_tts.Communicate(text, voice=voice, rate=rate, boundary="WordBoundary")
    words = []
    with open(out_mp3, "wb") as f:
        async for chunk in comm.stream():
            ctype = chunk.get("type")
            if ctype == "audio":
                f.write(chunk["data"])
            elif ctype == "WordBoundary":
                words.append({
                    "text": chunk.get("text", ""),
                    "startSec": chunk.get("offset", 0) / 10_000_000.0,
                    "durationSec": chunk.get("duration", 0) / 10_000_000.0,
                })
    with open(out_raw_json, "w", encoding="utf-8") as jf:
        json.dump(words, jf, ensure_ascii=False, indent=2)

asyncio.run(run())
"""


def _which_tool(name: str) -> str | None:
    exe = shutil.which(name)
    if exe:
        return exe
    for d in EXTRA_TOOL_DIRS:
        candidate = d / name
        if candidate.exists() and os.access(candidate, os.X_OK):
            return str(candidate)
    return None


def find_ffmpeg() -> str | None:
    exe = _which_tool("ffmpeg")
    if exe:
        return exe
    if importlib.util.find_spec("imageio_ffmpeg") is not None:
        import imageio_ffmpeg  # type: ignore

        return imageio_ffmpeg.get_ffmpeg_exe()
    return None


def find_ffprobe() -> str | None:
    return _which_tool("ffprobe")


def find_tts_python() -> str | None:
    venv_py = REPO_ROOT.parent / "video-tools" / ".venv" / "bin" / "python"
    if venv_py.exists() and os.access(venv_py, os.X_OK):
        return str(venv_py)
    if importlib.util.find_spec("edge_tts") is not None:
        return sys.executable
    return None


def detect_tts_engine() -> str | None:
    if find_tts_python() or _which_tool("edge-tts"):
        return "edge-tts"
    if _which_tool("kokoro-tts") or importlib.util.find_spec("kokoro_onnx") is not None:
        return "kokoro-onnx"
    return None


def load_storyboard() -> dict:
    with STORYBOARD_PATH.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def load_outro_config() -> dict:
    with OUTRO_CONFIG_PATH.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def assert_english_only(text: str, label: str) -> None:
    if HAN_RE.search(text or ""):
        raise ValueError(f"Non-English Han characters found in {label}: {text}")


def run_cmd(cmd: list[str], *, check: bool = True) -> subprocess.CompletedProcess:
    print(f"[cmd] {' '.join(cmd)}")
    return subprocess.run(cmd, check=check)


def probe_duration(ffprobe: str | None, media_path: Path, fallback: float) -> float:
    if not ffprobe or not media_path.exists():
        return fallback
    res = subprocess.run(
        [
            ffprobe,
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(media_path),
        ],
        capture_output=True,
        text=True,
    )
    if res.returncode == 0 and res.stdout.strip():
        try:
            return float(res.stdout.strip())
        except ValueError:
            return fallback
    return fallback


def cmd_check() -> int:
    ffmpeg = find_ffmpeg()
    ffprobe = find_ffprobe()
    tts = detect_tts_engine()
    tts_py = find_tts_python()
    has_playwright = (REPO_ROOT / "node_modules" / "playwright").exists()
    has_sharp = (REPO_ROOT / "node_modules" / "sharp").exists()

    print("=== GroupProof Video Deliverable Toolchain Check ===")
    print(f"Python:         {sys.version.split()[0]}")
    print(f"Chrome:         {'OK' if CHROME_PATH.exists() else 'MISSING'} ({CHROME_PATH})")
    print(f"Playwright:     {'OK' if has_playwright else 'MISSING'}")
    print(f"Sharp:          {'OK' if has_sharp else 'MISSING'}")
    print(f"ffmpeg:         {'OK -> ' + ffmpeg if ffmpeg else 'MISSING (install via brew install ffmpeg)'}")
    print(f"ffprobe:        {'OK -> ' + ffprobe if ffprobe else 'MISSING (bundled with ffmpeg)'}")
    print(f"TTS engine:     {'OK -> ' + tts if tts else 'MISSING'} ({tts_py or 'n/a'})")

    clip_frames = sorted(FRAMES_ROOT.glob("clip_*")) if FRAMES_ROOT.exists() else []
    ov_frames = sorted(OVERLAY_FRAMES_DIR.glob("*")) if OVERLAY_FRAMES_DIR.exists() else []
    card_frames = sorted(CARD_FRAMES_DIR.glob("*")) if CARD_FRAMES_DIR.exists() else []
    sub_frames = sorted(SUBTITLE_FRAMES_DIR.glob("*")) if SUBTITLE_FRAMES_DIR.exists() else []
    print(f"Captured frame dirs: {len(clip_frames)}")
    print(f"Overlay frame dirs:  {len([p for p in ov_frames if p.is_dir()])}")
    print(f"Card frame dirs:     {len([p for p in card_frames if p.is_dir()])}")
    print(f"Subtitle frame dirs: {len([p for p in sub_frames if p.is_dir()])}")
    return 0


def format_srt_ts(seconds: float) -> str:
    ms_total = max(0, int(round(seconds * 1000)))
    hrs, rem = divmod(ms_total, 3_600_000)
    mins, rem = divmod(rem, 60_000)
    secs, ms = divmod(rem, 1000)
    return f"{hrs:02d}:{mins:02d}:{secs:02d},{ms:03d}"


def _norm_tok(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", s.lower())


def align_words_to_tokens(original_text: str, raw_words: list[dict], audio_dur: float) -> list[dict]:
    """Map WordBoundary events back to original punctuated tokens cleanly."""
    # Split em-dash joined words so each spoken word gets its own pop-in token
    expanded = re.sub(r"—(?=\S)", "— ", original_text.strip())
    tokens = [tok for tok in expanded.split() if tok]
    if not tokens:
        return []
    if not raw_words:
        step = max(0.18, audio_dur / len(tokens))
        return [
            {"text": tok, "startSec": round(i * step, 4), "durationSec": round(step * 0.85, 4)}
            for i, tok in enumerate(tokens)
        ]

    aligned: list[dict] = []
    wi = 0
    n_raw = len(raw_words)

    for idx, tok in enumerate(tokens):
        tn = _norm_tok(tok)
        if wi >= n_raw:
            prev = aligned[-1]
            start = round(min(audio_dur - 0.08, prev["startSec"] + max(0.08, prev["durationSec"])), 4)
            aligned.append({"text": tok, "startSec": start, "durationSec": 0.14})
            continue

        cur = raw_words[wi]
        start_sec = float(cur["startSec"])
        dur_sec = float(cur["durationSec"])
        consumed = 1

        # Handle compound tokens like "five-hub", "deepSeek-v3.2", "0%" where edge-tts emits multiple WordBoundary events
        acc = _norm_tok(cur.get("text", ""))
        while tn and acc and len(acc) < len(tn) and tn.startswith(acc) and (wi + consumed) < n_raw:
            nxt = raw_words[wi + consumed]
            acc_next = acc + _norm_tok(nxt.get("text", ""))
            if tn.startswith(acc_next):
                acc = acc_next
                end_nxt = float(nxt["startSec"]) + float(nxt["durationSec"])
                dur_sec = max(dur_sec, end_nxt - start_sec)
                consumed += 1
            else:
                break

        wi += consumed
        aligned.append({
            "text": tok,
            "startSec": round(start_sec, 4),
            "durationSec": round(max(0.08, dur_sec), 4),
        })

    return aligned


def group_words_into_phrases(aligned_words: list[dict], audio_dur: float) -> list[dict]:
    """Group aligned words into <= 13-word phrases respecting sentence boundaries."""
    if not aligned_words:
        return []

    phrases_words: list[list[dict]] = []
    cur: list[dict] = []
    for w in aligned_words:
        cur.append(w)
        txt = w["text"]
        ends_sentence = bool(re.search(r"[.!?][\"”]?$", txt))
        ends_clause = bool(re.search(r"[—,:;]$", txt)) and len(cur) >= 7
        if ends_sentence or ends_clause or len(cur) >= 13:
            phrases_words.append(cur)
            cur = []
    if cur:
        if len(cur) <= 3 and phrases_words and len(phrases_words[-1]) + len(cur) <= 14:
            phrases_words[-1].extend(cur)
        else:
            phrases_words.append(cur)

    phrases: list[dict] = []
    for idx, pwords in enumerate(phrases_words):
        start_sec = float(pwords[0]["startSec"])
        end_sec = max(float(w["startSec"]) + float(w["durationSec"]) for w in pwords)
        next_start = (
            float(phrases_words[idx + 1][0]["startSec"])
            if idx + 1 < len(phrases_words)
            else audio_dur + 0.30
        )
        fade_out_end = min(end_sec + 0.24, next_start - 0.04)
        if fade_out_end < end_sec + 0.05:
            fade_out_end = max(end_sec + 0.02, next_start - 0.02)
        phrases.append(
            {
                "id": f"p{idx + 1}",
                "startSec": round(start_sec, 4),
                "endSec": round(end_sec, 4),
                "fadeOutEnd": round(fade_out_end, 4),
                "text": " ".join(w["text"] for w in pwords),
                "words": pwords,
            }
        )
    return phrases


def synthesize_tts_wordboundary(
    text: str,
    wav_path: Path,
    words_json_path: Path,
    clip_id: str,
    voice: str,
    rate: str,
    ffmpeg: str | None,
    ffprobe: str | None,
    max_audio_sec: float | None = None,
) -> float:
    tts_py = find_tts_python()
    if not tts_py:
        raise RuntimeError("No Python environment with edge-tts found in video-tools/.venv or system.")

    tmp_mp3 = wav_path.with_suffix(".raw.mp3")
    tmp_raw_words = wav_path.with_suffix(".raw.words.json")
    last_err: Exception | None = None

    for attempt in range(1, 5):
        try:
            tmp_mp3.unlink(missing_ok=True)
            tmp_raw_words.unlink(missing_ok=True)
            run_cmd(
                [
                    tts_py,
                    "-c",
                    EDGE_TTS_WORDBOUNDARY_HELPER,
                    text,
                    voice,
                    rate,
                    str(tmp_mp3),
                    str(tmp_raw_words),
                ]
            )
            last_err = None
            break
        except Exception as exc:
            last_err = exc
            if attempt < 4:
                wait_s = attempt * 2
                print(f"[retry] edge-tts attempt {attempt} failed ({exc}); retrying in {wait_s}s...")
                time.sleep(wait_s)
    if last_err is not None:
        raise last_err

    if not ffmpeg:
        raise RuntimeError("ffmpeg required to normalize TTS audio to 48kHz stereo WAV.")

    raw_dur = probe_duration(ffprobe, tmp_mp3, 0.0)
    tempo = 1.0
    af_chain = "loudnorm=I=-14:TP=-1.5:LRA=11"
    if max_audio_sec and raw_dur > max_audio_sec:
        tempo = raw_dur / max_audio_sec
        af_chain = f"atempo={tempo:.6f},loudnorm=I=-14:TP=-1.5:LRA=11"

    run_cmd(
        [
            ffmpeg,
            "-y",
            "-i",
            str(tmp_mp3),
            "-af",
            af_chain,
            "-ar",
            "48000",
            "-ac",
            "2",
            str(wav_path),
        ]
    )
    audio_dur = probe_duration(ffprobe, wav_path, 0.0)
    raw_words = json.loads(tmp_raw_words.read_text(encoding="utf-8")) if tmp_raw_words.exists() else []
    if tempo != 1.0:
        for rw in raw_words:
            rw["startSec"] = float(rw.get("startSec", 0.0)) / tempo
            rw["durationSec"] = float(rw.get("durationSec", 0.1)) / tempo
    aligned = align_words_to_tokens(text, raw_words, audio_dur)
    phrases = group_words_into_phrases(aligned, audio_dur)

    words_payload = {
        "clipId": clip_id,
        "voice": voice,
        "rate": f"{rate} (atempo={tempo:.3f})" if tempo != 1.0 else rate,
        "audioDurationSec": round(audio_dur, 4),
        "phrases": phrases,
    }
    words_json_path.write_text(json.dumps(words_payload, ensure_ascii=False, indent=2), encoding="utf-8")

    tmp_mp3.unlink(missing_ok=True)
    tmp_raw_words.unlink(missing_ok=True)
    return audio_dur


def write_clip_srt_from_phrases(srt_path: Path, phrases: list[dict]) -> None:
    lines: list[str] = []
    for idx, p in enumerate(phrases, start=1):
        lines.append(f"{idx}\n{format_srt_ts(p['startSec'])} --> {format_srt_ts(p['endSec'])}\n{p['text']}\n")
    srt_path.write_text("\n".join(lines), encoding="utf-8")


def cmd_tts(storyboard: dict, voice: str, *, force_tts: bool = False) -> int:
    engine = detect_tts_engine()
    ffmpeg = find_ffmpeg()
    ffprobe = find_ffprobe()
    if not engine:
        print("[error] No TTS engine installed.", file=sys.stderr)
        return 1

    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    combined_srt: list[str] = []
    cue_idx = 1
    timeline_cursor = float(storyboard.get("introCard", {}).get("durationSec", 3.0))

    for clip in storyboard.get("clips", []):
        clip_id = clip["id"]
        text = clip.get("voiceover", "").strip()
        assert_english_only(text, f"{clip_id}.voiceover")
        if not text:
            continue

        wav_path = AUDIO_DIR / f"{clip_id}.wav"
        words_json_path = AUDIO_DIR / f"{clip_id}.words.json"
        srt_path = AUDIO_DIR / f"{clip_id}.srt"

        if (
            not force_tts
            and wav_path.exists()
            and wav_path.stat().st_size > 1000
            and words_json_path.exists()
        ):
            words_data = json.loads(words_json_path.read_text(encoding="utf-8"))
            audio_dur = float(words_data.get("audioDurationSec") or probe_duration(ffprobe, wav_path, 0.0))
            print(f"[skip] Reusing WordBoundary audio: {wav_path.name} ({audio_dur:.2f}s)")
        else:
            rate = "+6%" if clip_id == "clip_13_ethics_legal" else "+4%"
            max_sec = 5.65 if clip_id == "clip_13_ethics_legal" else None
            audio_dur = synthesize_tts_wordboundary(
                text, wav_path, words_json_path, clip_id, voice, rate, ffmpeg, ffprobe, max_audio_sec=max_sec
            )
            words_data = json.loads(words_json_path.read_text(encoding="utf-8"))

        phrases = words_data.get("phrases", [])
        write_clip_srt_from_phrases(srt_path, phrases)

        sb_dur = float(clip.get("durationSec", 10))
        seg_dur = 6.0 if clip_id == "clip_13_ethics_legal" else max(sb_dur, audio_dur + 0.35)
        for p in phrases:
            combined_srt.append(
                f"{cue_idx}\n{format_srt_ts(timeline_cursor + p['startSec'])} --> {format_srt_ts(timeline_cursor + p['endSec'])}\n{p['text']}\n"
            )
            cue_idx += 1
        timeline_cursor += seg_dur

    (AUDIO_DIR / "04_rough_cut_full_1080p60.srt").write_text("\n".join(combined_srt), encoding="utf-8")
    print(f"[done] Generated WordBoundary English TTS + SRT (NO BGM) into {AUDIO_DIR}")
    return 0


def build_concat_file(frame_dir: Path, target_fps: int, default_dur: float) -> tuple[Path, float]:
    manifest_path = frame_dir / "frames_manifest.json"
    concat_path = frame_dir / "_ffconcat.txt"

    if manifest_path.exists():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        frames = manifest.get("frames", [])
        if frames:
            lines = ["ffconcat version 1.0"]
            total_dur = 0.0
            for idx, entry in enumerate(frames):
                fpath = (frame_dir / entry["file"]).resolve()
                if idx + 1 < len(frames):
                    dt = max(1.0 / target_fps, float(frames[idx + 1]["t"]) - float(entry["t"]))
                else:
                    dt = max(1.0 / target_fps, float(manifest.get("durationSec", default_dur)) - float(entry["t"]))
                lines.append(f"file '{fpath.as_posix()}'")
                lines.append(f"duration {dt:.6f}")
                total_dur += dt
            last_file = (frame_dir / frames[-1]["file"]).resolve()
            lines.append(f"file '{last_file.as_posix()}'")
            concat_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
            return concat_path, total_dur

    pngs = sorted(frame_dir.glob("*.png"))
    if not pngs:
        raise FileNotFoundError(f"No PNG frames found in {frame_dir}")
    dt = max(1.0 / target_fps, default_dur / len(pngs))
    lines = ["ffconcat version 1.0"]
    for p in pngs:
        lines.append(f"file '{p.resolve().as_posix()}'")
        lines.append(f"duration {dt:.6f}")
    lines.append(f"file '{pngs[-1].resolve().as_posix()}'")
    concat_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return concat_path, dt * len(pngs)


def _is_newer_than(target: Path, ref: Path) -> bool:
    return target.exists() and ref.exists() and target.stat().st_mtime >= ref.stat().st_mtime


def cmd_encode(storyboard: dict, *, force_raw: bool = False, force_overlays: bool = False) -> int:
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        print("[error] ffmpeg not found.", file=sys.stderr)
        return 1

    fps = int(storyboard.get("meta", {}).get("fps", 60))
    RAW_CLIPS_DIR.mkdir(parents=True, exist_ok=True)
    TRANSPARENT_OVERLAYS_DIR.mkdir(parents=True, exist_ok=True)
    CARD_VIDEOS_DIR.mkdir(parents=True, exist_ok=True)
    SUBTITLE_BARS_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Reuse existing 01_raw_clips/*.mp4 unless missing or --force-raw
    for clip in storyboard.get("clips", []):
        clip_id = clip["id"]
        frame_dir = FRAMES_ROOT / clip_id
        if not frame_dir.exists():
            continue
        out_mp4 = RAW_CLIPS_DIR / f"{clip_id}.mp4"
        if out_mp4.exists() and not force_raw:
            print(f"[skip] Reusing raw master: {out_mp4.name}")
            continue
        concat_path, _ = build_concat_file(frame_dir, fps, float(clip.get("durationSec", 10)))
        run_cmd(
            [
                ffmpeg,
                "-y",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(concat_path),
                "-vf",
                f"fps={fps},scale=2880:1620:flags=lanczos,format=yuv420p",
                "-c:v",
                "libx264",
                "-preset",
                "medium",
                "-crf",
                "16",
                "-movflags",
                "+faststart",
                str(out_mp4),
            ]
        )

    # 2. Encode 02_overlay_frames/<overlay_id> -> ProRes 4444 Alpha (.mov) & VP9 Alpha (.webm)
    if OVERLAY_FRAMES_DIR.exists():
        for ov_dir in sorted(p for p in OVERLAY_FRAMES_DIR.iterdir() if p.is_dir()):
            first_png = ov_dir / "frame_000001.png"
            if not first_png.exists():
                continue
            pattern = ov_dir / "frame_%06d.png"
            out_mov = TRANSPARENT_OVERLAYS_DIR / f"{ov_dir.name}.mov"
            out_webm = TRANSPARENT_OVERLAYS_DIR / f"{ov_dir.name}.webm"
            if not force_overlays and _is_newer_than(out_mov, first_png):
                print(f"[skip] Reusing alpha .mov: {out_mov.name}")
            else:
                run_cmd(
                    [
                        ffmpeg,
                        "-y",
                        "-framerate",
                        str(fps),
                        "-i",
                        str(pattern),
                        "-c:v",
                        "prores_ks",
                        "-profile:v",
                        "4444",
                        "-pix_fmt",
                        "yuva444p10le",
                        str(out_mov),
                    ]
                )
            if not force_overlays and _is_newer_than(out_webm, first_png):
                print(f"[skip] Reusing alpha .webm: {out_webm.name}")
            else:
                run_cmd(
                    [
                        ffmpeg,
                        "-y",
                        "-framerate",
                        str(fps),
                        "-i",
                        str(pattern),
                        "-c:v",
                        "libvpx-vp9",
                        "-pix_fmt",
                        "yuva420p",
                        "-b:v",
                        "4M",
                        "-deadline",
                        "realtime",
                        "-cpu-used",
                        "4",
                        "-row-mt",
                        "1",
                        "-auto-alt-ref",
                        "0",
                        str(out_webm),
                    ]
                )

    # 3. Encode 02_card_frames/<card_full_id> -> 02_card_videos/<card_full_id>.mp4 (1920x1080 @ 60fps)
    if CARD_FRAMES_DIR.exists():
        for card_dir in sorted(p for p in CARD_FRAMES_DIR.iterdir() if p.is_dir()):
            first_png = card_dir / "frame_000001.png"
            if not first_png.exists():
                continue
            pattern = card_dir / "frame_%06d.png"
            out_mp4 = CARD_VIDEOS_DIR / f"{card_dir.name}.mp4"
            if not force_overlays and _is_newer_than(out_mp4, first_png):
                print(f"[skip] Reusing card video: {out_mp4.name}")
                continue
            run_cmd(
                [
                    ffmpeg,
                    "-y",
                    "-framerate",
                    str(fps),
                    "-i",
                    str(pattern),
                    "-c:v",
                    "libx264",
                    "-preset",
                    "medium",
                    "-crf",
                    "16",
                    "-pix_fmt",
                    "yuv420p",
                    "-movflags",
                    "+faststart",
                    str(out_mp4),
                ]
            )

    # 4. Encode 02_subtitle_frames/<clip_id>/_ffconcat.txt -> 02_subtitle_bars/<clip_id>.mov (1920x180 @ 60fps ProRes 4444 Alpha)
    for stale_mp4 in SUBTITLE_BARS_DIR.glob("*.mp4"):
        stale_mp4.unlink(missing_ok=True)
    for stale_mp4 in TRANSPARENT_OVERLAYS_DIR.glob("subtitle_bar_*.mp4"):
        stale_mp4.unlink(missing_ok=True)

    if SUBTITLE_FRAMES_DIR.exists():
        for sub_dir in sorted(p for p in SUBTITLE_FRAMES_DIR.iterdir() if p.is_dir()):
            concat_txt = sub_dir / "_ffconcat.txt"
            if not concat_txt.exists():
                continue
            out_bar = SUBTITLE_BARS_DIR / f"{sub_dir.name}.mov"
            run_cmd(
                [
                    ffmpeg,
                    "-y",
                    "-f",
                    "concat",
                    "-safe",
                    "0",
                    "-i",
                    str(concat_txt),
                    "-vf",
                    f"fps={fps},format=yuva444p10le",
                    "-c:v",
                    "prores_ks",
                    "-profile:v",
                    "4444",
                    "-pix_fmt",
                    "yuva444p10le",
                    str(out_bar),
                ]
            )
            shutil.copy2(out_bar, TRANSPARENT_OVERLAYS_DIR / f"subtitle_bar_{sub_dir.name}.mov")

    print(
        f"[done] Encoded overlays ({TRANSPARENT_OVERLAYS_DIR}), cards ({CARD_VIDEOS_DIR}), and subtitle bars ({SUBTITLE_BARS_DIR})"
    )
    return 0


def _esc_expr(expr: str) -> str:
    return expr.replace(",", "\\,")


def build_zoompan_expr(clip: dict, fps: int = 60) -> str:
    """Build smooth cosine-eased FFmpeg zoompan expression on 2880x1620 master -> 1920x1080."""
    targets = clip.get("zoomTargets") or []
    if not targets:
        return f"scale=1920:1080:flags=lanczos,fps={fps}"

    time_sym = f"(on/{fps})"
    env_exprs: list[str] = []
    dz_parts: list[str] = []
    fx_num_parts: list[str] = []
    fy_num_parts: list[str] = []

    for tgt in targets:
        t0 = float(tgt.get("startOffsetSec", 0))
        t1 = float(tgt.get("endOffsetSec", t0 + 3.0))
        if t1 <= t0:
            continue
        ramp = min(0.45, max(0.15, (t1 - t0) * 0.2))
        scale = max(1.0, min(1.75, float(tgt.get("scale", 1.35))))
        cx = max(0.0, min(2880.0, float(tgt.get("x", 720)) * 2.0))
        cy = max(0.0, min(1620.0, float(tgt.get("y", 405)) * 2.0))

        env = (
            f"if(lt({time_sym},{t0:.3f})+gt({time_sym},{t1:.3f}),0,"
            f"if(lt({time_sym},{(t0 + ramp):.3f}),0.5*(1-cos(PI*({time_sym}-{t0:.3f})/{ramp:.3f})),"
            f"if(gt({time_sym},{(t1 - ramp):.3f}),0.5*(1-cos(PI*({t1:.3f}-{time_sym})/{ramp:.3f})),1)))"
        )
        env_exprs.append(env)
        dz_parts.append(f"({scale - 1.0:.4f})*({env})")
        fx_num_parts.append(f"({cx:.2f})*({env})")
        fy_num_parts.append(f"({cy:.2f})*({env})")

    if not env_exprs:
        return f"scale=1920:1080:flags=lanczos,fps={fps}"

    env_sum = "+".join(f"({e})" for e in env_exprs)
    z_expr = _esc_expr(f"min(1.75,max(1.0,1.0+({'+'.join(dz_parts)})))")
    fx_expr = f"(({'+'.join(fx_num_parts)})/max(0.0001,{env_sum}))"
    fy_expr = f"(({'+'.join(fy_num_parts)})/max(0.0001,{env_sum}))"
    x_expr = _esc_expr(f"max(0,min(iw-iw/zoom,{fx_expr}-iw/(2*zoom)))")
    y_expr = _esc_expr(f"max(0,min(ih-ih/zoom,{fy_expr}-ih/(2*zoom)))")
    return f"zoompan=z='{z_expr}':x='{x_expr}':y='{y_expr}':d=1:s=1920x1080:fps={fps}"


def find_overlay_manifest() -> list[dict]:
    m_path = OVERLAY_FRAMES_DIR / "manifest.json"
    if m_path.exists():
        return json.loads(m_path.read_text(encoding="utf-8"))
    return []


def cmd_precomposite(storyboard: dict) -> int:
    ffmpeg = find_ffmpeg()
    ffprobe = find_ffprobe()
    if not ffmpeg:
        print("[error] ffmpeg not found.", file=sys.stderr)
        return 1

    fps = int(storyboard.get("meta", {}).get("fps", 60))
    PRECOMPOSITED_DIR.mkdir(parents=True, exist_ok=True)
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)

    ov_manifest = find_overlay_manifest()
    ov_by_clip: dict[str, list[dict]] = {}
    for entry in ov_manifest:
        if entry.get("clipId"):
            ov_by_clip.setdefault(entry["clipId"], []).append(entry)

    stitched_segments: list[Path] = []
    combined_srt: list[str] = []
    cue_idx = 1
    timeline_cursor = 0.0

    # 0. Intro Title Card (enlarged + breathing pastel particles, NO subtitle bar)
    intro_card_mp4 = CARD_VIDEOS_DIR / "intro_card_full.mp4"
    intro_dur = float(storyboard.get("introCard", {}).get("durationSec", 3.0))
    if intro_card_mp4.exists():
        intro_out = PRECOMPOSITED_DIR / "00_intro_card.mp4"
        actual_intro_dur = probe_duration(ffprobe, intro_card_mp4, intro_dur)
        run_cmd(
            [
                ffmpeg,
                "-y",
                "-i",
                str(intro_card_mp4),
                "-f",
                "lavfi",
                "-i",
                f"anullsrc=r=48000:cl=stereo:d={actual_intro_dur:.3f}",
                "-map",
                "0:v",
                "-map",
                "1:a",
                "-t",
                f"{actual_intro_dur:.3f}",
                "-c:v",
                "libx264",
                "-preset",
                "medium",
                "-crf",
                "17",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-ar",
                "48000",
                "-b:a",
                "192k",
                "-movflags",
                "+faststart",
                str(intro_out),
            ]
        )
        stitched_segments.append(intro_out)
        timeline_cursor += probe_duration(ffprobe, intro_out, actual_intro_dur)

    for idx, clip in enumerate(storyboard.get("clips", []), start=1):
        clip_id = clip["id"]
        role = clip.get("role")
        out_mp4 = PRECOMPOSITED_DIR / f"{idx:02d}_{clip_id}.mp4"
        storyboard_dur = float(clip.get("durationSec", 10))
        audio_wav = AUDIO_DIR / f"{clip_id}.wav"
        words_json = AUDIO_DIR / f"{clip_id}.words.json"
        sub_bar_mov = SUBTITLE_BARS_DIR / f"{clip_id}.mov"

        audio_dur = probe_duration(ffprobe, audio_wav, 0.0) if audio_wav.exists() else 0.0
        if clip_id == "clip_13_ethics_legal":
            dur = 6.0
        else:
            dur = max(storyboard_dur, (audio_dur + 0.35) if audio_dur > 0 else 0.0)

        inputs: list[str] = []
        filter_steps: list[str] = []
        input_idx = 0

        if role in ("outro", "ethics_legal"):
            card_name = "outro_card_full.mp4" if role == "outro" else "ethics_legal_card_full.mp4"
            card_mp4 = CARD_VIDEOS_DIR / card_name
            if not card_mp4.exists():
                print(f"[skip] Missing card video: {card_mp4}")
                continue
            card_dur = probe_duration(ffprobe, card_mp4, dur)
            inputs += ["-i", str(card_mp4)]
            pad_tail = f",tpad=stop_mode=clone:stop_duration={(dur - card_dur + 0.2):.3f}" if card_dur < dur - 0.05 else ""
            filter_steps.append(f"[0:v]fps={fps},format=yuv420p{pad_tail}[stage]")
            last_v = "stage"
            input_idx = 1

            if sub_bar_mov.exists():
                inputs += ["-i", str(sub_bar_mov)]
                filter_steps.append(f"[{last_v}][{input_idx}:v]overlay=0:872:eof_action=pass[with_sub]")
                last_v = "with_sub"
                input_idx += 1

            filter_steps.append(f"[{last_v}]format=yuv420p[vout]")
        else:
            # Full-bleed 1920x1080 compositing with floating transparent subtitle pill
            raw_mp4 = RAW_CLIPS_DIR / f"{clip_id}.mp4"
            if not raw_mp4.exists():
                print(f"[skip] Missing raw clip for {clip_id}: {raw_mp4}")
                continue

            raw_dur = probe_duration(ffprobe, raw_mp4, storyboard_dur)
            inputs += ["-i", str(raw_mp4)]
            if raw_dur > dur + 0.05:
                pts_scale = dur / raw_dur
                speed_clause = f"setpts={pts_scale:.6f}*PTS,fps={fps},"
                pad_clause = ""
            elif raw_dur < dur:
                speed_clause = ""
                pad_clause = f",tpad=stop_mode=clone:stop_duration={(dur - raw_dur + 0.25):.3f}"
            else:
                speed_clause = ""
                pad_clause = ""

            filter_steps.append(f"[0:v]{speed_clause}{build_zoompan_expr(clip, fps)}{pad_clause}[web0]")
            web_v = "web0"
            input_idx = 1

            # Composite transparent callout / chapter / dual_theme overlays onto full-bleed 1920x1080 web frame
            for ov in ov_by_clip.get(clip_id, []):
                if ov.get("kind") in ("outro", "ethics_legal", "intro"):
                    continue
                ov_mov = TRANSPARENT_OVERLAYS_DIR / f"{ov['id']}.mov"
                if not ov_mov.exists():
                    continue
                inputs += ["-i", str(ov_mov)]
                t_start = float(ov.get("startOffsetSec", 0.0))
                t_end = float(ov.get("endOffsetSec", dur))
                ov_tag = f"ov{input_idx}"
                next_web = f"web{input_idx}"
                filter_steps.append(f"[{input_idx}:v]setpts=PTS-STARTPTS+{t_start:.3f}/TB[{ov_tag}]")
                filter_steps.append(
                    f"[{web_v}][{ov_tag}]overlay=0:0:enable='between(t,{t_start:.3f},{t_end:.3f})':eof_action=pass[{next_web}]"
                )
                web_v = next_web
                input_idx += 1

            last_v = web_v

            if sub_bar_mov.exists():
                inputs += ["-i", str(sub_bar_mov)]
                filter_steps.append(f"[{last_v}][{input_idx}:v]overlay=0:872:eof_action=pass[with_sub]")
                last_v = "with_sub"
                input_idx += 1

            filter_steps.append(f"[{last_v}]format=yuv420p[vout]")

        # Synced English voiceover (NO BGM, -14 LUFS)
        if audio_wav.exists():
            inputs += ["-i", str(audio_wav)]
            audio_idx = input_idx
            filter_steps.append(
                f"[{audio_idx}:a]apad=whole_dur={dur:.3f},loudnorm=I=-14:TP=-1.5:LRA=11[aout]"
            )
        else:
            inputs += ["-f", "lavfi", "-i", f"anullsrc=r=48000:cl=stereo:d={dur:.3f}"]
            audio_idx = input_idx
            filter_steps.append(f"[{audio_idx}:a]acopy[aout]")

        run_cmd(
            [
                ffmpeg,
                "-y",
                *inputs,
                "-filter_complex",
                ";".join(filter_steps),
                "-map",
                "[vout]",
                "-map",
                "[aout]",
                "-t",
                f"{dur:.3f}",
                "-c:v",
                "libx264",
                "-preset",
                "medium",
                "-crf",
                "17",
                "-c:a",
                "aac",
                "-ar",
                "48000",
                "-b:a",
                "192k",
                "-movflags",
                "+faststart",
                str(out_mp4),
            ]
        )

        seg_dur = probe_duration(ffprobe, out_mp4, dur)
        if words_json.exists():
            phrases = json.loads(words_json.read_text(encoding="utf-8")).get("phrases", [])
            for p in phrases:
                combined_srt.append(
                    f"{cue_idx}\n{format_srt_ts(timeline_cursor + p['startSec'])} --> {format_srt_ts(timeline_cursor + p['endSec'])}\n{p['text']}\n"
                )
                cue_idx += 1
        timeline_cursor += seg_dur
        stitched_segments.append(out_mp4)

    if not stitched_segments:
        print("[warn] No precomposited segments produced; nothing to stitch.")
        return 1

    if combined_srt:
        (AUDIO_DIR / "04_rough_cut_full_1080p60.srt").write_text("\n".join(combined_srt), encoding="utf-8")

    concat_list = PRECOMPOSITED_DIR / "_stitch_list.txt"
    concat_list.write_text(
        "\n".join(f"file '{seg.resolve().as_posix()}'" for seg in stitched_segments) + "\n",
        encoding="utf-8",
    )
    run_cmd(
        [
            ffmpeg,
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(concat_list),
            "-c:v",
            "libx264",
            "-preset",
            "medium",
            "-crf",
            "17",
            "-af",
            "loudnorm=I=-14:TP=-1.5:LRA=11",
            "-c:a",
            "aac",
            "-ar",
            "48000",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            str(ROUGH_CUT_PATH),
        ]
    )
    print(f"[done] Stitched rough cut (1920x1080 @ 60fps, -14 LUFS, NO BGM): {ROUGH_CUT_PATH}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="GroupProof English Demo Deliverables Builder")
    parser.add_argument("--check", action="store_true", help="Report present/missing local tools")
    parser.add_argument("--tts", action="store_true", help="Generate WordBoundary English voiceover + SRT subtitles (NO BGM)")
    parser.add_argument("--force-tts", action="store_true", help="Regenerate TTS audio even if .wav/.words.json exist")
    parser.add_argument("--voice", default="en-US-AndrewNeural", help="TTS voice name for edge-tts")
    parser.add_argument("--encode", action="store_true", help="Encode overlays, cards, and subtitle bars")
    parser.add_argument("--force-raw", action="store_true", help="Re-encode 01_raw_clips from 00_frames")
    parser.add_argument("--force-overlays", action="store_true", help="Re-encode all 02_transparent_overlays")
    parser.add_argument("--precomposite", action="store_true", help="Auto-composite chapters + stitch 04_rough_cut_full_1080p60.mp4")
    args = parser.parse_args()

    if not (args.check or args.tts or args.encode or args.precomposite):
        args.check = True

    storyboard = load_storyboard()
    _ = load_outro_config()

    rc = 0
    if args.check:
        rc = cmd_check()
    if rc == 0 and args.tts:
        rc = cmd_tts(storyboard, args.voice, force_tts=args.force_tts)
    if rc == 0 and args.encode:
        rc = cmd_encode(storyboard, force_raw=args.force_raw, force_overlays=args.force_overlays)
    if rc == 0 and args.precomposite:
        rc = cmd_precomposite(storyboard)
    return rc


if __name__ == "__main__":
    raise SystemExit(main())
