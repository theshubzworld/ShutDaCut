<div align="center">

<img src="public/brand/readme-banner.png" alt="ShutDaCut — Free, local-first AI video editor for Windows" width="100%">

<br>

### Cut. Caption. Grade. Upscale.
**A free, Windows-first AI video studio with 60fps editing, Groq Whisper word-synced lyrics, Premiere-style Color &amp; EQ, and NVIDIA NVENC + NGX 4K upscaling — no account, no watermark, no subscription.**

<br>

<a href="https://github.com/theshubzworld/ShutDaCut/releases/latest"><img src="https://img.shields.io/badge/%E2%AC%87%20Download-Windows%2010%20%2F%2011-f97316?style=for-the-badge" alt="Download for Windows"></a>&nbsp;
<a href="https://theshubzworld.github.io/ShutDaCut/"><img src="https://img.shields.io/badge/%F0%9F%8C%90%20Website-theshubzworld.github.io%2FShutDaCut-181920?style=for-the-badge" alt="ShutDaCut Website"></a>&nbsp;
<a href="https://buymeacoffee.com/shubzworld"><img src="https://img.shields.io/badge/%E2%98%95%20Buy%20Me%20a%20Coffee-Support%20ShutDaCut-FFDD00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=181920" alt="Buy Me a Coffee"></a>

<br>

[![Latest release](https://img.shields.io/github/v/release/theshubzworld/ShutDaCut?style=flat-square&color=181920&label=release)](https://github.com/theshubzworld/ShutDaCut/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/theshubzworld/ShutDaCut/total?style=flat-square&color=f59e0b)](https://github.com/theshubzworld/ShutDaCut/releases)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%2F%2011-f97316?style=flat-square)](https://github.com/theshubzworld/ShutDaCut/releases)
[![Built with](https://img.shields.io/badge/Electron%20%2B%20React%20%2B%20FFmpeg-181920?style=flat-square)](#-building-from-source)
[![License](https://img.shields.io/badge/license-Apache%202.0-10b981?style=flat-square)](LICENSE)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-f59e0b?style=flat-square)](https://github.com/theshubzworld/ShutDaCut/issues)

<br>

[**Why ShutDaCut**](#-why-shutdacut) ·
[**Quick start**](#-quick-start) ·
[**Features**](#-features) ·
[**Themes**](#-studio-themes) ·
[**Shortcuts**](#-keyboard-shortcuts) ·
[**Groq Whisper**](#-groq-whisper-subtitles--lyrics) ·
[**NVIDIA NGX**](#-optional-nvidia-ngx-ai-upscaler) ·
[**Privacy**](#-privacy-by-design) ·
[**Build**](#-building-from-source)

</div>

<sub>

> Unsigned Windows builds may show a SmartScreen prompt the first time you run the installer. Click **More info → Run anyway**, or build it yourself with `npm run package:win`.

</sub>

---

## ✨ Why ShutDaCut

Modern desktop editors either lock captions and 4K export behind monthly paywalls, or require accounts and cloud uploads just to trim a 30-second clip. **ShutDaCut** is a native Windows desktop studio built for instant speed, Premiere-style control, and 100% local ownership.

| You want to… | Shortcut / Tool | What happens |
| :-- | :-: | :-- |
| ✂️ Split, ripple-trim or slip/slide | `B` / `Q` / `W` / `Y` | Precision blade cuts, ripple trims, and Slip/Slide edits (`Shift+Y` / `Alt+Drag`) at 60fps. |
| ◆ Keyframe motion & volume | **Inspector `◆`** | Animate Scale, Pos X/Y, Rotation, Opacity & Volume with timeline diamonds and 1:1 FFmpeg export. |
| 🎨 Grade with 3D `.CUBE` LUTs or Match | **Color Tab** | Load any `.CUBE` 3D LUT, auto-match colors from a reference image, or drag the Before/After wipe. |
| ✨ Stack overlays, stickers & custom fonts | **Media \| Effects** | Link any local asset pack (`.cube`, `.mp4`, alpha `.webm`, `.mp3`, `.ttf`) + 8 transitions & split-screen. |
| 🎙️ Transcribe & translate captions | **Script → Groq** | Word-synced karaoke lyrics (EN / HI / Hinglish) + 1-click AI translation into 10 languages + custom fonts. |
| 📁 Keep everything in one folder | **Universal Workspace** | One customizable `ShutDaCut\` folder holds `Projects`, `Exports`, `Upscaled`, `Snapshots`, Recent & Autosave. |
| 🚀 Export crisp MP4s fast | **Export (NVENC)** | Hardware `h264_nvenc` (auto `libx264` fallback) with 1:1 preview parity and zero watermarks. |

### ShutDaCut at a glance

| | **ShutDaCut** | CapCut Desktop | Premiere Pro |
| :-- | :-: | :-: | :-: |
| Price | **Free, open source (Apache 2.0)** | Pro subscription paywalls | Monthly subscription |
| Watermarks & login | **Zero watermarks, no account** | Account + Pro locks | Creative Cloud required |
| 60fps multi-track timeline + Keyframing + NVENC | ✅ Local FFmpeg + NVENC | ✅ | ✅ |
| 3D `.CUBE` LUTs, Blend Modes & Local Asset Packs | ✅ + Custom `.TTF`/`.OTF` Fonts | 🔒 Pro | ✅ |
| Word-synced karaoke, Hinglish & AI Translation | ✅ Free BYOK Groq | 🔒 Pro | ⚠️ Basic |
| Live WebAudio 3-Band EQ, Auto-Fit Music & Cut Silence | ✅ Real-time + exported | ⚠️ Limited | ✅ |
| Original-vs-AI Split-Wipe (NVIDIA NGX 4K) | ✅ VSR + DLSS-FG + DLSS 5 | ❌ | ❌ |
| Cozy Studio Themes & Universal Workspace | ✅ **4 themes** + 1-click folder | ❌ | ❌ |

---

## 🚀 Quick start

1. **Download** `ShutDaCut Setup x.y.z.exe` from the [latest release](https://github.com/theshubzworld/ShutDaCut/releases/latest).
2. **Run the installer.** Pick your install folder; it creates Desktop and Start Menu shortcuts with the **Playhead Slice** icon.
3. **Drop your clips** into the Media Pool (or click **Sample Kit** to try a built-in demo timeline immediately).
4. **Cut, caption, grade & export** straight to local MP4 — no login, no watermark.

---

## 🧰 Features

### 🎬 60fps Multi-Track Timeline, Keyframing & Pro Multi-Select
- **5 Dedicated Tracks:** `V2 Overlay`, `V1 Main`, `T1 Captions & Titles`, `A1 Voice`, and `A2 Music` with live waveforms and a zero-rerender `playheadClock` engine.
- **Full Keyframing (Preview + FFmpeg Export Parity):** Animate `Scale`, `Pos X`, `Pos Y`, `Rotation`, `Opacity`, and `Volume` with Inspector diamond toggles, prev/next keyframe jump, auto-keyframing on slider drag, and clickable golden timeline diamonds (`◆`).
- **Marquee & Multi-Clip Workflow:** `Ctrl+Click` toggle, `Shift+Click` range, drag marquee rubber-band box, 1-click track select-all, locked group drag, Exact Duration control (with optional ripple shift), and batch Inspector styling.
- **Premiere Editing Tools:** Select (`V`), Blade (`B`/`C`), **Slip / Slide (`Y` or `Alt+Drag` / `Shift+Y`)**, Ripple Trim (`Q`/`W`), Copy/Cut/Paste at playhead, Copy/Paste Attributes (`Ctrl+Shift+C` / `Ctrl+Alt+V`), Enable/Disable (`E`), Track Solo (`S`), Extract Audio (`Ctrl+Shift+A`), FFmpeg Freeze Frame (2s), Monitor Snapshot PNG, smooth logarithmic zoom, and Auto-Scroll Follow Playhead.

### 🎨 1:1 WYSIWYG Color Grading, 3D `.CUBE` LUTs, AI Color Palette & Split-Wipe Compare
- **Universal 3D `.CUBE` LUT Engine:** Load any standard `.CUBE` 3D LUT file with real-time trilinear preview, adjustable intensity, and exact 1:1 FFmpeg `lut3d` export parity.
- **AI Color Palette (100% Local Match):** Pick any movie still or reference image to extract a 5-swatch palette and auto-match exposure, contrast, warmth, tint & saturation locally with 1:1 export parity.
- **Clip Blend Modes, Native Transitions & Split-Screen:** `Screen`, `Add`, `Lighten`, `Multiply`, and `Overlay` blend modes for light leaks/bokeh on `V2`, 8 built-in entrance transitions (`Fade`, `Dissolve`, `Slide L/R`, `Wipe L/R`, `Zoom In`, `Iris Open`), and 1-click Split-Screen / PiP layouts (`2-Up`, `3-Up`, `4-Grid`, `PiP`) — all 100% local and exported 1:1.
- **Local Effects Pack Browser (`Media | Effects`) & Custom Fonts:** Link any local folder on your PC containing `.CUBE` LUTs, `.MP4` overlays, transparent alpha `.WEBM` stickers, `.MP3`/`.WAV` SFX & music, or `.TTF`/`.OTF` fonts. Dropping stacked effects auto-creates upper tracks (`V3`, `V4` / `A3`) cleanly, `.CUBE` LUTs target main footage intelligently, and custom `.TTF`/`.OTF` fonts load live in Canvas2D and burn 1:1 via FFmpeg `ass=fontsdir=...`.
- **Exact Monitor-to-Export Parity:** Exposure, Contrast, Saturation, Temperature, Tint, Highlights, Shadows, Vignette, Sharpen, and 5 cinematic Gradient Washes (`Cinema`, `Sunset`, `Neon`, `Emerald`, `Midnight`) render identically in preview and FFmpeg export.
- **Interactive Before/After Split-Wipe:** Drag the divider directly on the Cinema Monitor to compare Ungraded vs Graded — or **Original Source vs NVIDIA NGX 4K** at full 1920px compare resolution.

### 🎙️ Live WebAudio Mixing, Auto-Fit Music & Cut Da Silence
- **Real-Time Audio Chain:** Live WebAudio 3-Band EQ (`Low` / `Mid` / `High`), Stereo Pan, Dynamics Compressor, Fade In/Out, keyframed Volume automation, and a zero-rerender Stereo VU Meter.
- **Audio Stretch / Auto-Fit Music:** 1-click `Trim / Loop Fit` or `Stretch to Fit` snaps BGM tracks (`A2`) cleanly to the final visual frame with a smooth fade-out.
- **Cut Da Silence:** Local WebAudio dead-air detector strips pauses out of talking-head clips in one click.

### 💬 Groq Whisper Captions, Karaoke & AI Translation
- **Sub-Second Transcription:** Uses Groq's `whisper-large-v3-turbo` (`temperature=0`) with exact word timestamps, smart pause & punctuation cue grouping, and language selection (Auto, English, Hindi, Hinglish).
- **1-Click AI Subtitle Translation:** Translate all `T1` captions into Hinglish, English, Hindi, Spanish, French, German, Urdu, Punjabi, Arabic, or Japanese via Groq (auto-selects active Groq chat models like `openai/gpt-oss-120b` with automatic fallback) while preserving exact cue timings and remapping karaoke words.
- **5 Viral Caption Presets:** `Hormozi`, `Karaoke`, `Minimal`, `Neon`, and `Cinema` — plus inline caption editing, `.SRT` export, and exact ASS `\k` karaoke timing burned cleanly into MP4 exports.

### ⚡ Universal Workspace, Hardware NVENC Export & Social Aspect Ratios
- **Universal `ShutDaCut` Workspace:** One customizable workspace folder (defaults to `Videos\ShutDaCut\`, or pick any custom drive/folder — automatically creates a `ShutDaCut\` folder inside) neatly holding `Projects\`, `Exports\`, `Upscaled\`, and `Snapshots\`. Includes instant in-place `Ctrl+S`, `Ctrl+Shift+S` Save As, **Recent Projects**, and **45s rolling Auto-Recovery**.
- Auto-detects **NVIDIA NVENC (`h264_nvenc`)** with automatic `libx264` fallback.
- 1-click `9:16` Reels/Shorts, `16:9` YouTube, `1:1` Square, and `4:5` Portrait canvas modes with toggleable Safe Zone guides.

---

## 🎨 Studio Themes

Switch instantly from the Top Bar palette button (persisted in `localStorage`). The Cinema Monitor always stays neutral `#08090B` dark so your color grading stays accurate in every theme:

| Theme | Vibe | Surface |
| :-- | :-- | :-- |
| **Warm Paper** | Cozy cream daylight desk | `#FBF8F3` |
| **Matcha Cream** | Calm sage-tinted light studio | `#F5F9F3` |
| **Carbon Dark** | Deep neutral charcoal studio | `#0C0D12` |
| **Midnight Espresso** | Warm roasted-coffee dark mode | `#130F0C` |

---

## ⌨️ Keyboard shortcuts

| Shortcut | Action |
| :-- | :-- |
| `Space` | Play / Pause 60fps preview |
| `V` / `B` (or `C`) / `Y` | Selection / Blade Split / Slip & Slide Tool (`Shift+Y` or `Alt+Drag`) |
| `Q` / `W` | Ripple Trim Clip Start / End to Playhead |
| `E` | Enable / Disable Selected Clip(s) |
| `S` | Solo Track (from track header) |
| `Ctrl+S` / `Ctrl+Shift+S` | Save Project In-Place / Save Project As… |
| `Ctrl+O` | Open Project from Universal Workspace |
| `Ctrl+Shift+A` | Extract / Detach Audio onto `A1` |
| `Ctrl+C` / `Ctrl+X` / `Ctrl+V` | Copy / Cut / Paste Clips at Playhead |
| `Ctrl+Shift+C` / `Ctrl+Alt+V` | Copy / Paste Clip Attributes (Color, EQ, Style) |
| `Ctrl+A` / `Esc` | Select All Clips / Clear Selection |
| `Ctrl+Z` / `Ctrl+Y` | Undo / Redo |
| `Delete` / `Backspace` | Delete Selected Clip(s) |

---

## 🎤 Groq Whisper subtitles & lyrics

ShutDaCut uses your own free [Groq Console](https://console.groq.com/keys) API key for ultra-fast word-level transcription:

1. Open the **Script / Captions** panel in ShutDaCut.
2. Paste your `gsk_...` API key in Settings.
3. Keys are stored **only** locally on your machine at `%APPDATA%\shutdacut\settings.json` — never committed to git or sent anywhere except Groq's Whisper endpoint when you click **Transcribe**.

---

## ✨ Optional NVIDIA NGX AI Upscaler

ShutDaCut includes built-in **Studio Sharp (FFmpeg Lanczos + Detail)** upscaling out of the box on **any** Windows PC (AMD, Intel, or NVIDIA — no extra download needed).

If you have an **NVIDIA RTX 20 / 30 / 40 / 50-series GPU** (with up-to-date NVIDIA drivers) and want **RTX VSR (`1×–4×`, TrueHDR)**, **DLSS Frame Gen (`60–120fps`)**, and **DLSS 5 Neural Remaster**:

### Option A — 1-Click Install Inside ShutDaCut *(Recommended)*
1. Select any video clip and open **Inspector → AI Upscale & Remaster**.
2. Click **`Download & Install RTX NGX Pack`** (~453 MB).
3. ShutDaCut downloads and extracts the pack once into `%APPDATA%\shutdacut\engine\ngx` (persists across all future app updates!) and unlocks RTX GPU upscaling immediately with zero restart.

### Option B — Offline / Download-Manager Install
1. Download **[`ShutDaCut-NGX-Engine.zip` (452.7 MB)](https://github.com/theshubzworld/ShutDaCut/releases/download/ngx-engine-v1/ShutDaCut-NGX-Engine.zip)** from [`ngx-engine-v1`](https://github.com/theshubzworld/ShutDaCut/releases/tag/ngx-engine-v1).
2. Open **Inspector → AI Upscale & Remaster** in ShutDaCut and click **`Import .zip`** (or **`Locate Folder`** if you already have an extracted `engine/ngx` folder on disk).

<sub>The optional NGX pack contains third-party NVIDIA NGX runtime binaries kept separate from the Apache-2.0 source repository and lightweight base installer.</sub>

---

## 🔒 Privacy by design

- **100% Local Processing:** Media, proxies, waveforms, WebAudio DSP, silence removal, color grading, and FFmpeg/NVENC exports never leave your PC.
- **No Telemetry, No Accounts:** Zero analytics, zero tracking beacons, zero login walls.
- **Explicit Network Actions Only:** ShutDaCut only makes external requests when you explicitly click **Transcribe** (Groq Whisper with your own API key) or **Download & Install RTX NGX Pack** (fetches `ShutDaCut-NGX-Engine.zip` from GitHub Releases).

---

## 🛠️ Building from source

### Prerequisites
- **Windows 10 / 11** (64-bit)
- **Node.js 20+** and **npm**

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

## 🤝 Contributing

Contributions are very welcome — whether that's new caption presets, timeline tools, FFmpeg export optimizations, or bug fixes.

1. Fork the repo and branch from `main`:
   ```powershell
   git checkout -b feature/my-improvement
   ```
2. Make your change, then confirm it builds cleanly:
   ```powershell
   npm run build
   ```
3. Commit and open a Pull Request.

Found a bug or have an idea? [Open an issue](https://github.com/theshubzworld/ShutDaCut/issues).

---

## 🧩 More apps by Shubz World

<table>
  <tr>
    <td align="center" width="52">
      <a href="https://theshubzworld.github.io/SliceRing/">
        <img src="docs/assets/slicering-icon-128.png" width="36" height="36" alt="SliceRing" />
      </a>
    </td>
    <td>
      <strong><a href="https://theshubzworld.github.io/SliceRing/">SliceRing</a></strong> &nbsp;·&nbsp; <a href="https://theshubzworld.github.io/SliceRing/">Website</a> &nbsp;·&nbsp; <a href="https://github.com/theshubzworld/SliceRing">GitHub</a><br />
      <sub>Hold <code>Space</code> on any file in Windows Explorer or Desktop for 35+ instant local actions — live exact-KB compression, visual trimmer, 600 DPI PDF to PNG &amp; one-click Undo.</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="52">
      <a href="https://theshubzworld.github.io/RecordME/">
        <img src="docs/assets/recordme-icon-128.png" width="36" height="36" alt="Recordme" />
      </a>
    </td>
    <td>
      <strong><a href="https://theshubzworld.github.io/RecordME/">Recordme</a></strong> &nbsp;·&nbsp; <a href="https://theshubzworld.github.io/RecordME/">Website</a> &nbsp;·&nbsp; <a href="https://github.com/theshubzworld/RecordME">GitHub</a><br />
      <sub>Free Windows system-tray screen recorder, 5 ms freeze-frame snip with auto window snap, 13-tool Paint Studio, 65 ms offline OCR &amp; smart auto-zoom motion editor.</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="52">
      <a href="https://theshubzworld.github.io/OwliO/">
        <img src="docs/assets/owlio-icon-128.png" width="36" height="36" alt="Owlio" />
      </a>
    </td>
    <td>
      <strong><a href="https://theshubzworld.github.io/OwliO/">Owlio</a></strong> &nbsp;·&nbsp; <a href="https://theshubzworld.github.io/OwliO/">Website</a> &nbsp;·&nbsp; <a href="https://github.com/theshubzworld/OwliO">GitHub</a><br />
      <sub>Free, 100% offline Windows voice typing across 100+ languages, 27 Indian languages &amp; Hinglish powered by local Whisper, Bodhan Flex &amp; Parakeet TDT.</sub>
    </td>
  </tr>
</table>

---

## 📄 License

Released under the **Apache License 2.0**. See [LICENSE](LICENSE) for the full terms.

<br>

<div align="center">

<img src="public/icons/shutdacut-48.png" width="44" height="44" alt="ShutDaCut icon">

**ShutDaCut** · *Cut. Caption. Grade. Upscale.*

<sub>Crafted for Windows with ❤️ by <a href="https://github.com/theshubzworld">Shubz World (@theshubzworld)</a> · <a href="https://theinstadna.com">theinstadna.com</a> · Instagram: <a href="https://instagram.com/theinstadna">@theinstadna</a> · <a href="https://instagram.com/shubz.ai.labs">@shubz.ai.labs</a></sub>

<br><br>

<a href="https://buymeacoffee.com/shubzworld"><img src="https://img.shields.io/badge/%E2%98%95%20Buy%20Me%20a%20Coffee-Support%20Shubz%20World-FFDD00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=181920" alt="Buy Me a Coffee"></a>

</div>
