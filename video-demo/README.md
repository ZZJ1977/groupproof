# GroupProof 100% English Demo Video Pipeline

Zero-download local production pipeline for generating GroupProof's 100% English course capstone & launch trailer (`1920x1080 @ 60fps` full-bleed video, `-14 LUFS` spoken English narration, **NO BGM**), with transparent lower-center floating compact white-pill animated subtitles (`1920x180 @ 60fps` ProRes 4444 Alpha `.mov`) and full-bleed breathing pastel particle keynote cards (`Intro`, `Outro`, and `Ethics, Privacy & Legal Governance`).

## Prerequisites

Already installed locally:
- Google Chrome (`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`)
- Node v22 + local `node_modules/{playwright,sharp}`
- Python 3.13
- User-installed tools auto-discovered in `/Users/motasy_delay/GroupProof-team/video-tools/{bin,.venv/bin}` (`ffmpeg`, `ffprobe`, `edge-tts`)

Verify toolchain:

```bash
python3 video-demo/build-deliverables.py --check
```

## 1. Seed Local English Demo Data

```bash
docker compose up -d --no-build --wait postgres redis api
services/api/.venv/bin/python services/api/scripts/seed_en_video_demo.py
```

## 2. Capture Browser Footage (`record-clips.mjs`)

- **Smoke test** (`2880x1620` keyframe PNGs for all 12 web/outro clips):

```bash
node video-demo/record-clips.mjs --smoke
```

- **Full high-FPS recording** (CDP `Page.startScreencast` PNG sequences + `frames_manifest.json` under `video-demo/output/00_frames/<clip_id>/`):

```bash
node video-demo/record-clips.mjs --record
```

- **Re-shoot a single clip**:

```bash
node video-demo/record-clips.mjs --record --clip clip_08_teacher_morphnav_toast
```

## 3. Generate WordBoundary English TTS & Animated Subtitles

1. Generate `en-US-AndrewNeural` `WordBoundary` audio + `.words.json` + `.srt` (NO BGM):

```bash
python3 video-demo/build-deliverables.py --tts
```

2. Render `1920x180 @ 60fps` transparent floating compact white-pill subtitle overlays (word-by-word Lucian spring pop-in + whole-sentence fade-out):

```bash
node video-demo/render-subtitles.mjs --preview
node video-demo/render-subtitles.mjs --render
```

## 4. Render Overlays & Breathing-Particle Keynote Cards (`render-overlays.mjs`)

Renders transparent alpha overlays (`02_overlay_frames/`) AND enlarged `1920x1080 @ 60fps` breathing-pastel-particle cards (`02_card_frames/`: `intro_card_full`, `outro_card_full`, `ethics_legal_card_full`):

```bash
node video-demo/render-overlays.mjs --preview
node video-demo/render-overlays.mjs --render
```

## 5. Outro GitHub Link Toggle

Edit `video-demo/outro-config.json` and change `"showGithubRepo": false` to `"showGithubRepo": true` (then re-run `render-overlays.mjs` and `--encode --precomposite`) to display `github.com/ZZJ1977/groupproof` on the Outro card.

## 6. Encode & Pre-Composite Final Deliverables

```bash
python3 video-demo/build-deliverables.py --encode --precomposite
```

### Deliverable Outputs (`video-demo/output/`)
- `01_raw_clips/*.mp4` — `2880x1620 @ 60fps` clean H.264 masters
- `02_transparent_overlays/*.mov` & `*.webm` — `1920x1080 @ 60fps` ProRes 4444 & VP9 alpha overlays (`+ subtitle_bar_*.mov`)
- `02_card_videos/*.mp4` — `1920x1080 @ 60fps` full-bleed enlarged breathing-pastel-particle Intro, Outro, and Ethics/Legal cards
- `02_subtitle_bars/*.mov` — `1920x180 @ 60fps` ProRes 4444 Alpha floating white-pill animated subtitle overlays
- `02_audio/*.wav`, `*.words.json`, `*.srt` — synced English voiceover + word timestamps + subtitles (NO BGM)
- `03_precomposited_chapters/*.mp4` — full-bleed `1920x1080 @ 60fps` composited chapters (`overlay=0:872` lower-center pill captions)
- `04_rough_cut_full_1080p60.mp4` — ready-to-play `1920x1080 @ 60fps` full cut (`-14 LUFS`, NO BGM)
