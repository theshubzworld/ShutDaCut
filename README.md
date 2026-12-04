<div align="center">

<img src="public/brand/readme-banner.png" alt="ShutDaCut — Local-First AI Video Studio for Windows" width="100%" />

<br />

### Cut. Caption. Grade. Upscale.

**Free, local-first AI video editor for Windows** — built for creators who want CapCut speed, Premiere control, word-synced Groq Whisper lyrics, and hardware NVIDIA NVENC + NGX 4K upscaling with **zero watermarks, zero accounts, and zero subscriptions.**

<p>
  <a href="https://github.com/theshubzworld/ShutDaCut/releases">
    <img src="https://img.shields.io/badge/Windows-10%20%2F%2011-0078D6?style=for-the-badge&logo=windows&logoColor=white" alt="Windows 10/11" />
  </a>
  <img src="https://img.shields.io/badge/Electron%20%2B%20React%20%2B%20FFmpeg-181920?style=for-the-badge&logo=electron&logoColor=F97316" alt="Electron + React + FFmpeg" />
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-Apache%202.0-F97316?style=for-the-badge" alt="Apache License 2.0" />
  </a>
  <a href="https://github.com/theshubzworld/ShutDaCut/issues">
    <img src="https://img.shields.io/badge/PRs-Welcome-22C55E?style=for-the-badge" alt="PRs Welcome" />
  </a>
</p>

<p>
  <a href="#why-shutdacut">Why ShutDaCut</a> &nbsp;·&nbsp;
  <a href="#key-features">Features</a> &nbsp;·&nbsp;
  <a href="#studio-themes">Themes</a> &nbsp;·&nbsp;
  <a href="#keyboard-shortcuts">Shortcuts</a> &nbsp;·&nbsp;
  <a href="#groq-whisper-subtitles--lyrics">Groq Whisper</a> &nbsp;·&nbsp;
  <a href="#optional-nvidia-ngx-ai-upscaler">NVIDIA NGX</a> &nbsp;·&nbsp;
  <a href="#building-from-source">Build</a>
</p>

</div>

---

## Why ShutDaCut?

Modern desktop editors either lock basic features like captions and 4K export behind monthly paywalls, or weigh gigabytes of cloud bloat just to trim a 30-second reel. **ShutDaCut** is a native Windows desktop studio that keeps everything fast, local, and under your control.

| Feature | **ShutDaCut** | CapCut Desktop | Premiere Pro |
| :--- | :---: | :---: | :---: |
| **100% Free & Open Source (Apache-2.0)** | ✅ | ❌ (Pro paywall) | ❌ (Subscription) |
| **Zero Watermarks & No Login** | ✅ | ❌ | ❌ |
| **100% Local Media & Projects** | ✅ | ❌ | ✅ |
| **60fps Hardware-Locked Preview + NVENC Export** | ✅ | ✅ | ✅ |
| **Word-Synced Karaoke Captions & Hinglish Lyrics (Groq)** | ✅ (Free API) | 🔒 Pro | ⚠️ Basic |
| **Live WebAudio 3-Band EQ, Pan & Compressor** | ✅ | ⚠️ Limited | ✅ |
| **True Original-vs-AI Split-Wipe Compare (NVIDIA NGX)** | ✅ | ❌ | ❌ |
| **4 Cozy Studio Themes (Dark, Espresso, Paper, Matcha)** | ✅ | ❌ | ❌ |

---

## Key Features

### 1. Zero-Lag 60fps Multi-Track Timeline
- **5 Dedicated Tracks**: `V2 Overlay`, `V1 Main`, `T1 Captions & Titles`, `A1 Voice`, and `A2 Music` with live waveforms and hardware-locked 60fps playhead sync.
- **Pro Multi-Selection & Batch Editing**: `Ctrl+Click` toggle, `Shift+Click` range, drag marquee rubber-band box, 1-click track select-all, locked group drag, and batch Inspector styling across selected clips.
- **Premiere-Speed Editing**: Blade Split (`B` / `C`), Ripple Trim Start/End (`Q` / `W`), Copy/Cut/Paste at playhead, Copy/Paste Attributes (`Ctrl+Shift+C` / `Ctrl+Alt+V`), Enable/Disable Clip (`E`), Track Solo (`S`), Extract/Detach Audio (`Ctrl+Shift+A`), FFmpeg Freeze Frame, Monitor Snapshot PNG, smooth logarithmic playhead-anchored zoom, and Auto-Scroll Follow Playhead.

### 2. 1:1 WYSIWYG Color Grading, Gradients & Compare
- **Exact Preview-to-Export Parity**: Exposure, Contrast, Saturation, Temperature, Tint, Highlights, Shadows, Vignette, Sharpen, and Cinematic Gradient Washes (`Neon`, `Sunset`, `Cinema`, `Emerald`, `Midnight`) render identically in the 60fps viewport and FFmpeg export.
- **Live Split-Wipe Before/After Compare**: Drag the interactive divider right on the Cinema Monitor to compare ungraded vs graded frames — or **Original 720p vs AI-Upscaled 4K** side by side at full resolution.

### 3. Live WebAudio Mixing & Cut Da Silence
- **Real-Time Audio Chain**: Live WebAudio 3-Band EQ (Low/Mid/High), Stereo Pan, Dynamics Compressor, Fade In/Out, and a zero-rerender Stereo VU Meter.
- **Cut Da Silence**: Local WebAudio dead-air detector strips awkward pauses out of talking-head clips in one click.

### 4. Groq Whisper Word-Synced Captions & Karaoke
- **Sub-Second Transcription**: Powered by Groq's `whisper-large-v3-turbo` with word-level timestamps, smart pause & punctuation cue grouping, and language selection (English, Hindi, Hinglish, Auto-Detect).
- **Animated Word Karaoke**: 5 creator caption presets (`Hormozi`, `Karaoke`, `Minimal`, `Neon`, `Cinema`), inline lyric editor, `.SRT` export, and hardware-burned ASS `\k` karaoke timing on MP4 export.

### 5. Standalone NVIDIA NGX AI Upscaler *(Optional Local Drop-In)*
- **RTX Video Super Resolution (VSR v1.1)**: `1×–4×` upscaling, Quality `1–4`, and TrueHDR tone mapping directly on your RTX GPU.
- **DLSS Frame Generation (`60 / 90 / 120 fps`)** & **DLSS 5 Neural Remaster (`Natural` / `Cinematic`)**, plus combined VSR + FPS mode and Stage-2 Export AI post-pass.
- **Compare Track (`V2`) vs Replace**: Place upscaled clips on `V2` above the original for instant A/B inspection, or replace the clip in place.

### 6. Hardware-Accelerated MP4 Export
- Auto-detects **NVIDIA NVENC (`h264_nvenc`)** with automatic `libx264` fallback.
- Supports `9:16` Reels/Shorts, `16:9` YouTube, `1:1` Square, and `4:5` Portrait aspect ratios with toggleable social Safe Zone guides.

---

## Studio Themes

Switch instantly from the Top Bar palette button (saved automatically in `localStorage`). The Cinema Monitor viewport always stays neutral `#08090B` dark so your color grading stays accurate in every theme:

- **Carbon Dark** — Deep neutral charcoal studio with warm ember accents
- **Midnight Espresso** — Cozy roasted-coffee dark mode for late-night cuts
- **Warm Paper** — Soft cream daylight workspace (`#FBF8F3`) with crisp dark ink
- **Matcha Cream** — Calm sage-tinted light studio (`#F5F9F3`)

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Space` | Play / Pause |
| `V` / `B` (or `C`) | Selection Tool / Blade Split Tool |
| `Q` / `W` | Ripple Trim Clip Start / End to Playhead |
| `E` | Enable / Disable Selected Clip(s) |
| `Ctrl+Shift+A` | Extract / Detach Audio to `A1` |
| `Ctrl+C` / `Ctrl+X` / `Ctrl+V` | Copy / Cut / Paste Clips at Playhead |
| `Ctrl+Shift+C` / `Ctrl+Alt+V` | Copy / Paste Clip Attributes (Color, EQ, Style) |
| `Ctrl+A` / `Esc` | Select All Clips / Clear Selection |
| `Ctrl+Z` / `Ctrl+Y` | Undo / Redo |
| `Delete` / `Backspace` | Delete Selected Clip(s) |

---

## Groq Whisper Subtitles & Lyrics

ShutDaCut uses your own free [Groq Console](https://console.groq.com/keys) API key for ultra-fast Whisper transcription:

1. Open the **Script / Captions** panel in ShutDaCut.
2. Paste your `gsk_...` API key in Settings.
3. Keys are stored **only** locally on your machine at `%APPDATA%\shutdacut\settings.json` — never committed to git or sent anywhere except Groq's Whisper endpoint when you click **Transcribe**.

---

## Optional NVIDIA NGX AI Upscaler

To keep the repository lightweight (and comply with NVIDIA redistributable licensing), the ~1 GB NGX runtime binaries are excluded from git (`engine/` is in `.gitignore`).

If you have an NVIDIA RTX GPU and want local **RTX VSR / DLSS Frame Gen / DLSS 5 Neural Remaster** inside ShutDaCut:
1. Place the standalone NGX runtime folder at `engine/ngx/` inside the project root (or next to the packaged app).
2. ShutDaCut automatically detects `engine/ngx/` on startup and unlocks the **AI Upscale** tab in the Inspector and Export Modal.

---

## Privacy by Design

- **100% Local Processing**: Video files, proxies, audio mixing, silence removal, color grading, and FFmpeg/NVENC exports never leave your PC.
- **No Telemetry, No Accounts**: Zero analytics, zero crash trackers, zero sign-in walls.
- **Explicit Cloud Calls Only**: The only external network request ShutDaCut ever makes is when you explicitly trigger Groq Whisper transcription with your own API key.

---

## Building from Source

### Prerequisites
- **Windows 10 / 11** (64-bit)
- **Node.js 20+** and **npm**

### Commands

```powershell
# 1. Clone the repo
git clone https://github.com/theshubzworld/ShutDaCut.git
cd ShutDaCut

# 2. Install dependencies
npm install

# 3. Run in development mode (Vite hot reload + Electron)
npm run dev

# 4. Production typecheck + renderer + Electron bundle
npm run build

# 5. Launch production build locally
npm start

# 6. Build Windows NSIS installer (output in release/)
npm run package:win

# Regenerate multi-size Windows .ico & PNGs from public/icons/shutdacut-mark.svg
npm run icons
```

---

## Tech Stack

- **Desktop**: Electron 33 + TypeScript + esbuild
- **UI**: React 19 + Vite 6 + Tailwind CSS 3 + Lucide Icons
- **State**: Zustand 5 + zero-rerender `playheadClock` pub/sub engine
- **Media Engine**: `ffmpeg-static`, `ffprobe-static`, WebAudio API, HTML5 Canvas 2D Compositor, optional NVIDIA NGX CLI

---

<div align="center">

Part of the **theshubzworld** local-first creator suite alongside [Recordme](https://github.com/theshubzworld) & [Owlio](https://github.com/theshubzworld).

Licensed under the [Apache License 2.0](LICENSE).

</div>
