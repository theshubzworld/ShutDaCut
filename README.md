<div align="center">

<img src="public/brand/readme-banner.png" alt="ShutDaCut — Free, local-first AI video editor for Windows" width="100%">

<br>

### Cut. Caption. Grade. Upscale.
**A free, Windows-first AI video studio with 60fps editing, a native C++ Direct3D 11 Hardware GPU render engine (`150–170 fps` at 4K60), Groq Whisper word-synced lyrics, Premiere-style Color &amp; EQ, and NVIDIA NGX 4K upscaling — no account, no watermark, no subscription.**

<br>

<a href="https://github.com/theshubzworld/ShutDaCut/releases/latest"><img src="https://img.shields.io/badge/%E2%AC%87%20Download-Windows%2010%20%2F%2011-f97316?style=for-the-badge" alt="Download for Windows"></a>&nbsp;
<a href="https://theshubzworld.github.io/ShutDaCut/"><img src="https://img.shields.io/badge/%F0%9F%8C%90%20Website-theshubzworld.github.io%2FShutDaCut-181920?style=for-the-badge" alt="ShutDaCut Website"></a>&nbsp;
<a href="https://buymeacoffee.com/shubzworld"><img src="https://img.shields.io/badge/%E2%98%95%20Buy%20Me%20a%20Coffee-Support%20ShutDaCut-FFDD00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=181920" alt="Buy Me a Coffee"></a>

<br>

[![Latest release](https://img.shields.io/github/v/release/theshubzworld/ShutDaCut?style=flat-square&color=181920&label=release)](https://github.com/theshubzworld/ShutDaCut/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/theshubzworld/ShutDaCut/total?style=flat-square&color=f59e0b)](https://github.com/theshubzworld/ShutDaCut/releases)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%2F%2011-f97316?style=flat-square)](https://github.com/theshubzworld/ShutDaCut/releases)
[![Built with](https://img.shields.io/badge/Electron%20%2B%20React%20%2B%20D3D11%20C%2B%2B-181920?style=flat-square)](#-building-from-source)
[![License](https://img.shields.io/badge/license-Source%20available-10b981?style=flat-square)](LICENSE)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-f59e0b?style=flat-square)](https://github.com/theshubzworld/ShutDaCut/issues)

<br>

[**Why ShutDaCut**](#-why-shutdacut) ·
[**Quick start**](#-quick-start) ·
[**Features**](#-features) ·
[**Design Systems**](#-appearance-studio--8-design-systems) ·
[**MCP Server**](#-shutdacut-mcp-server-ai-agent-editing) ·
[**Shortcuts**](#-keyboard-shortcuts) ·
[**Groq Whisper**](#-groq-whisper-subtitles--lyrics) ·
[**NVIDIA NGX**](#-optional-nvidia-ngx-ai-upscaler) ·
[**Privacy**](#-privacy-by-design) ·
[**Build**](#-building-from-source) ·
[**Changelog**](CHANGELOG.md) · [**License**](LICENSE)

</div>

<sub>

> Unsigned Windows builds may show a SmartScreen prompt the first time you run the installer. Click **More info → Run anyway**, or build it yourself with `npm run package:win`.

</sub>

---

## ✨ Why ShutDaCut

Modern desktop editors either lock captions and 4K export behind monthly paywalls, or require accounts and cloud uploads just to trim a 30-second clip. **ShutDaCut** is a native Windows desktop studio built for instant speed, Premiere-style control, and 100% local ownership.

| You want to… | Shortcut / Tool | What happens |
| :-- | :-: | :-- |
| ✂️ Split, ripple-trim, dissolve or slip/slide | `B` / `Q` / `W` / `Y` / `Shift+D` | Zero-glitch blade cuts, true A→B Cross Dissolves, 1-frame stepping (`←`/`→`), and edge auto-scroll. |
| ⚡ Speed curves, animations & cleanup | **Inspector → Video** | 6 Speed Curves + Smooth Slow-Mo, 15 In/Out/Combo animations, Blurred Bg, De-Noise, De-Flicker & 2-Pass Stabilize. |
| ◆ Keyframe motion & volume | **Inspector `◆`** | Animate Scale, Pos X/Y, Rotation, Opacity & Volume with timeline diamonds and 1:1 Hardware GPU export. |
| 🎨 Grade with WebGL2 3D `.CUBE` LUTs & Adjustment Layers | **Color / Effects** | Full-res GPU LUTs with Live Hover Preview, auto-generated LUT thumbnails, AI Color Match & Adjustment Layers. |
| ✨ Stack overlays, built-in Video FX & custom fonts | **Media \| Effects** | Link any local folder (`.cube`, `.mp4`, `.png`, `.webm`, `.mp3`, `.ttf`) with Pack folders, ★ Favorites, ▶ Audio Audition & 5 built-in FX shaders. |
| 🎙️ Detect Beats, Sync Audio, Voice FX & Captions | **Timeline / Audio / Script** | 1-click Beat Detection (snap markers + BPM), Audio Waveform Sync, 6 Voice Changers & multi-track karaoke. |
| 📁 Keep everything in one folder | **Universal Workspace** | One customizable `ShutDaCut\` folder holds `Projects`, `Exports`, `Upscaled`, `Snapshots`, Recent & Autosave. |
| 🔌 Built-in 33-Tool MCP Server | **Top Bar → `MCP`** | Let **Antigravity, Claude Desktop, or Cursor** edit your live timeline, remove silence, add 100 motion titles, inspect live PNG frames (`capture_monitor_frame`) & export Hardware GPU MP4s. |
| 🎨 Full-Transformation Design Systems | **Appearance Studio** | **8 Design Systems** (Nixtio Bento, Apple Liquid Glass, Alabaster Ink, Obsidian Dot & more) with **LUT-style Live Hover Preview**, live Icon Packs & Floating/Docked layouts. |
| 🚀 Export 4K60 faster than real-time | **Export Studio (`Hardware GPU`)** | Native C++ Direct3D 11 Hardware GPU engine (`2.5×–2.8×` / `150–170 fps` at 4K60, `~2.1 GB` VRAM) with Rec.709 color tags & automatic FFmpeg fallback. |

### ShutDaCut at a glance

| | **ShutDaCut** | CapCut Desktop | Premiere Pro |
| :-- | :-: | :-: | :-: |
| Price | **Free for personal and client editing** | Pro subscription paywalls | Monthly subscription |
| Watermarks & login | **Zero watermarks, no account** | Account + Pro locks | Creative Cloud required |
| Hardware GPU Export (`4K60`) | ✅ **Native C++ D3D11 (`150–170 fps`)** | ✅ | ✅ Mercury GPU |
| 60fps multi-track timeline + Keyframing + Speed Curves | ✅ Hardware GPU + FFmpeg fallback | 🔒 Pro curves | ✅ |
| 1-Click Audio Waveform Sync & 2-Pass Video Stabilize | ✅ Built-in (`vidstab`) | 🔒 Pro | ✅ |
| 3D `.CUBE` LUTs, Blend Modes & Local Asset Packs | ✅ + Custom `.TTF`/`.OTF` Fonts | 🔒 Pro | ✅ |
| Word-synced karaoke, Hinglish & AI Translation | ✅ Free BYOK Groq | 🔒 Pro | ⚠️ Basic |
| Live WebAudio 3-Band EQ, Voice Changer & Cut Silence | ✅ Real-time + exported | ⚠️ Limited | ✅ |
| Original-vs-AI Split-Wipe (NVIDIA NGX 4K) | ✅ VSR + DLSS-FG + DLSS 5 | ❌ | ❌ |
| Built-in MCP Server (AI Agent Video Editing + Vision Loop) | ✅ **33 tools** + live `127.0.0.1` bridge + 1-click config | ❌ | ❌ |
| Appearance Studio & Design Systems | ✅ **8 Design Systems** + Live Hover Preview + 4 Icon Packs | ❌ | ❌ |

---

## 🚀 Quick start

1. **Download** `ShutDaCut Setup x.y.z.exe` from the [latest release](https://github.com/theshubzworld/ShutDaCut/releases/latest).
2. **Run the installer.** Pick your install folder; it creates Desktop and Start Menu shortcuts with the **Playhead Slice** icon.
3. **Drop your clips** into the Media Pool (or click **Sample Kit** to try a built-in demo timeline immediately).
4. **Cut, caption, grade & export** straight to local MP4 — no login, no watermark.

---

## 🧰 Features

### 🎬 60fps Multi-Track Timeline, Frame Zoom, Auto-Scroll & Pro Multi-Select
- **Dynamic Multi-Track Stacking (`+V/-V`, `+T/-T`, `+A/-A`):** Stack unlimited video (`V1`, `V2`, `V3`…), caption/title (`T1`, `T2`, `T3`…), and audio (`A1`, `A2`, `A3`…) tracks — or simply drag any clip up/down past the boundary to auto-spawn a new track.
- **Premiere-Grade Frame Inspection & Edge Auto-Scroll:** Deep zoom up to `1400 px/sec` with an adaptive SMPTE `MM:SS:FF` frame ruler, 1-frame playhead highlight bar, instant `←` / `→` (1-frame) and `Shift + ←` / `→` (5-frame) stepping, high-res zoomed filmstrips, and continuous Premiere-style edge auto-scroll while scrubbing or dragging clips.
- **Zero-Glitch Blade Cuts & True A→B Transitions:** Continuous blade-split clips share a single live decoder (zero spin-up audio lag or echo across cuts on stacked tracks), and cut seams support 13 true A→B transitions (`Cross Dissolve`, `Film Dissolve`, `Additive Dissolve`, `Dip to Black/White`, `Push`, `Wipe`, `Zoom`, `Iris Open`) via clickable seam pills or `Shift+D`.
- **Full Keyframing & On-Screen Direct Transform:** Animate `Scale`, `Pos X/Y`, `Rotation`, `Opacity`, and `Volume` with golden timeline diamonds (`◆`), drag all 4 corners + 4 middle edge handles right on the Cinema Monitor, and toggle smart `Fit` / `Fill` aspect handling.
- **Marquee & Premiere Editing Tools:** `Ctrl+Click` / `Shift+Click` / drag marquee selection, Select (`V`), Blade (`B`/`C`), **Slip / Slide (`Y` or `Alt+Drag` / `Shift+Y`)**, Ripple Trim (`Q`/`W`), Copy/Cut/Paste, Copy/Paste Attributes (`Ctrl+Shift+C` / `Ctrl+Alt+V`), Enable/Disable (`E`), Track Solo (`S`), Extract Audio (`Ctrl+Shift+A`), Freeze Frame (2s), and Monitor Snapshot PNG.

### ⚡ Speed Curves, Smooth Slow-Mo, Animations & Video Cleanup
- **Speed Curves (Speed Ramps) + Smooth Slow-Mo:** Switch between Normal speed (with **Sync Captions & Lyrics** toggle so lyrics stay locked when speeding up/down!) and 6 Speed Curve presets (`Montage`, `Hero`, `Bullet`, `Jump Cut`, `Flash In`, `Flash Out`) plus optical-flow **Smooth Slow-Mo** (`minterpolate`) on export.
- **15 Clip & Caption Animations (`In / Out / Combo`):** Live 60fps preview + 1:1 Hardware GPU export for **In** (`Pop In`, `Slide Up/Down`, `Focus Pull`, `Spin In`), **Out** (`Fade Out`, `Zoom Out`, `Slide Out`, `Blur Out`), and **Combo** (`Slow Zoom In/Out`, `Pendulum Sway`, `Beat Pulse`, `Handheld Drift`).
- **Blurred Video Background, De-Noise, De-Flicker & 2-Pass Stabilize:** 1-click **Blurred Video Background** behind vertical/letterboxed footage, **Reduce Image Noise** (`hqdn3d`), **Remove Flicker** (`deflicker`), and Hollywood **2-Pass Video Stabilization** (`vidstabdetect` → `vidstabtransform`) saved cleanly into your workspace.

### 🎨 1:1 WYSIWYG Color Grading, WebGL2 3D `.CUBE` LUTs, Adjustment Layers & Video FX
- **Full-Res WebGL2 GPU 3D `.CUBE` LUT Engine + Live Hover Preview:** Glide your mouse over any `.CUBE` LUT, FX Overlay, Sticker, Transition, Animation, or built-in Video FX card to see it live at full native HD resolution on your Cinema Monitor (zero Undo clutter!). Missing `.CUBE` thumbnails auto-generate on the GPU using a frame from your active video.
- **Adjustment Layers:** Drop a single violet **Adjustment Layer** onto `V2`/`V3` above 10+ cut clips to apply a LUT, Color Grade, Vignette, or Video FX across every clip underneath at once — with 1:1 Hardware GPU export parity.
- **5 Built-In Video FX Shaders (Zero Downloads Needed):** **Dream Glow (Halation)**, **35mm Film Grain**, **RGB Split (Chromatic Aberration)**, **VHS Retro Scanlines**, and **Cinema 2.39:1 Letterbox Bars** — live hover preview, `0%–100%` intensity sliders, and exact 1:1 Hardware GPU export.
- **Smart Local Effects Pack (`Pack | FX | Trans | Split`):** Link any local folder on your PC (`.cube`, `.mp4`, transparent `.png` frames/bars, alpha `.webm` stickers, `.mp3`/`.wav` SFX & music, `.ttf`/`.otf` fonts) with **automatic subfolder `Pack` filters**, **`★` Favorites**, and **1-click `▶` Audio Audition**.
- **AI Color Palette, Blend Modes & Split-Wipe Compare:** Local reference-image color match, `Screen`/`Add`/`Lighten`/`Multiply`/`Overlay` blend modes, 5 cinematic Gradient Washes, and interactive **Before / After Split-Wipe** right on the Cinema Monitor.

### 🎙️ Live WebAudio Mixing, Beat Detection, Voice Changer, Waveform Sync & Cut Da Silence
- **1-Click Beat Detection (Auto-Snap Markers):** Local audio onset analysis estimates BPM and drops compact emerald beat diamonds (`◆`) onto the timeline ruler so clips and Blade cuts snap directly to every musical kick and drop.
- **1-Click Audio Waveform Sync:** Select 2+ clips recorded to the same song or multi-cam audio and click **Sync Audio** — local FFT cross-correlation aligns them to the exact millisecond (`0 ms` accuracy) automatically.
- **6 Live Voice Changer Presets:** `Deep Voice`, `High / Chipmunk`, `Radio / Megaphone`, `Robot`, `Echo Hall`, and `Lo-Fi Warm` — heard live via WebAudio DSP and exported 1:1 via FFmpeg.
- **Real-Time Audio Chain & Auto-Fit Music:** Live WebAudio 3-Band EQ (`Low` / `Mid` / `High`), Stereo Pan, Dynamics Compressor, Fade In/Out, keyframed Volume automation, Stereo VU Meter, 1-click `Trim / Loop Fit` or `Stretch to Fit` BGM, and **Cut Da Silence** dead-air remover.

### 💬 Groq Whisper Captions, Karaoke & AI Translation
- **Sub-Second Transcription:** Uses Groq's `whisper-large-v3-turbo` (`temperature=0`) with exact word timestamps, smart pause & punctuation cue grouping, and language selection (Auto, English, Hindi, Hinglish).
- **1-Click AI Subtitle Translation:** Translate all `T1` captions into Hinglish, English, Hindi, Spanish, French, German, Urdu, Punjabi, Arabic, or Japanese via Groq (auto-selects active Groq chat models like `openai/gpt-oss-120b` with automatic fallback) while preserving exact cue timings and remapping karaoke words.
- **5 Viral Caption Presets:** `Hormozi`, `Karaoke`, `Minimal`, `Neon`, and `Cinema` — plus inline caption editing, `.SRT` export, and custom `.TTF`/`.OTF` fonts with word-level karaoke rendered cleanly on the GPU.

### ⚡ Native C++ Hardware GPU Render Engine, Export Studio & Universal Workspace
- **Premiere-Class Native C++ GPU Engine (`shutdacut-gpu-render.exe`, `0.40 MB`, zero extra DLLs):** Full Direct3D 11 + Media Foundation Hardware GPU pipeline handling hardware decode, transforms, transitions, 16-bit 3D `.CUBE` LUTs, 3-way color wheels, chroma/luma key, feathered masks, blend modes, blurred backgrounds, creative FX, speed curves, custom `.TTF`/`.OTF` karaoke & motion title overlays, and hardware H.264/HEVC encoding directly on your GPU.
- **Verified 4K60 Benchmark (RTX 4050 Laptop 6 GB VRAM):** Renders a full **4m 58s 4K 60fps 55 Mbps** multi-clip film with 3D LUT, vignette, zoom keyframes, dissolves, motion titles, captions & 48 kHz AAC audio in **2m 20.8s** (`2.54×–2.85×` / `152–171 fps` GPU video, **only `2.1 GB` VRAM**, `~16%` CPU — **12.4× faster** than CPU-LUT FFmpeg).
- **Redesigned Export Studio:** 8 delivery presets (`Match Source`, `YouTube 4K UHD`, `YouTube 1080p HD`, `Reels / Shorts / TikTok`, `Instagram Feed 4:5`, `X / Twitter 1080p`, `Vimeo / Master 4K`, `Compact 720p`), live poster frame, `H.264`/`HEVC`, `Auto Quality` & `Custom Bitrate (VBR)`, Keyframe Interval (`GOP`), Rec.709 VUI color tagging (`+faststart`), live telemetry HUD (elapsed clock, ETA, real fps, real written bytes), and seamless automatic FFmpeg fallback for unsupported source codecs (`ProRes`, `VP9`, `AV1`) or optical-flow `Smooth Slow-Mo`.
- **Universal `ShutDaCut` Workspace:** One customizable workspace folder (defaults to `Videos\ShutDaCut\`, or pick any custom drive/folder — automatically creates a `ShutDaCut\` folder inside) neatly holding `Projects\`, `Exports\`, `Upscaled\`, and `Snapshots\`. Includes instant in-place `Ctrl+S`, `Ctrl+Shift+S` Save As, **Recent Projects**, and **45s rolling Auto-Recovery**.
- 1-click `9:16` Reels/Shorts, `16:9` YouTube, `1:1` Square, and `4:5` Portrait canvas modes with toggleable Safe Zone guides.

---

## 🎨 Appearance Studio & 8 Design Systems

Click **Appearance** in the Top Bar or Project Hub (or run `Ctrl+K` → *Appearance Studio*) to open a **non-blocking right-side drawer** with **instant LUT-style Hover Preview**:

- **Live Hover-to-Preview:** Glide your cursor over any Design System card, Icon Pack, Panel Geometry, or Corner option to see the entire real workspace transform in real time without saving until you click.
- **Hold-to-Peek (`Peek`):** Hold the eye button in the drawer header to temporarily fade the drawer out and inspect the full workspace behind it.
- **Mix-and-Match Overrides:** Combine any skin with **4 Global Icon Packs** (`Apple Soft Fill`, `Studio Duotone`, `Hairline`, `Bold Deck` — dynamically updating both Phosphor and custom NLE vector icons), **Workspace Layout** (`Floating Bento` vs `Docked NLE`), and **Control Corners** (`4px` / `8px` / `Pill`).
- **Color-True Monitor:** The Cinema Monitor always stays neutral `#08090B` dark so your color grading stays accurate in every light and dark Design System.
- **100% Offline Bundled Typography:** Ships with locally bundled `Space Grotesk`, `Plus Jakarta Sans`, and `JetBrains Mono` fonts.

### Flagship 2026 Design Systems

| Design System | Layout | Default Icons | Aesthetic & Signature Details |
| :-- | :-: | :-: | :-- |
| **Nixtio Bento** *(Default)* | Floating | Duotone | Floating dark Bento modules, amber spark accent, crisp white pill CTA & bold white clip trim handles |
| **Apple Liquid Glass** | Floating | Soft Fill | Translucent frosted glass panels (`backdrop-filter`), deep oceanic radial canvas, iOS cyan glow & soft SF-style icons |
| **Alabaster Ink** | Floating | Soft Fill | Crisp editorial daylight gallery, pure black pill CTA & WCAG-AA high-contrast status accents |
| **Obsidian Dot** | Floating | Hairline | Dot-matrix studio canvas, top-edge specular highlight rim & ultra-clean hairline icons |

### Classic & Studio Skins

| Design System | Layout | Default Icons | Aesthetic & Signature Details |
| :-- | :-: | :-: | :-- |
| **Carbon Pro** | Docked | Duotone | Zero-gap classic broadcast NLE, neutral graphite panels & signal amber accent |
| **Tactile Espresso** | Floating | Bold | Warm roasted-cocoa hardware deck, roasted gold highlights & bold tactile icons |
| **Warm Paper** | Floating | Duotone | Editorial ivory desk with burnt terracotta accents for soft daylight editing |
| **Matcha Zen** | Floating | Soft Fill | Calm botanical sage surface with deep forest green pill controls |

> Try all **8 Design Systems live with Hover Preview** right on the [ShutDaCut Website](https://theshubzworld.github.io/ShutDaCut/#studio-look)!

---

## 🔌 ShutDaCut MCP Server (AI Agent Editing)

ShutDaCut ships with a built-in **Model Context Protocol (MCP) Server** (`33` live editing tools) so **Antigravity, Claude Desktop, Cursor, or any MCP-compatible AI agent** can control your open ShutDaCut timeline in real time — with full `Ctrl+Z` Undo and live **Vision Frame Inspection**.

### 1-Click Connect
1. Open ShutDaCut and click the green **`MCP`** status pill in the Top Bar or Project Hub (or `Ctrl+K` → *Connect AI Agent*).
2. Click **`Copy JSON`** — choose **Node.js** (for source/dev) or **Zero-Node (Built-in)** (uses ShutDaCut's bundled Electron runtime, zero Node.js install needed!).
3. Paste into your MCP client config (`~/.gemini/config/mcp_config.json`, Claude Desktop `claude_desktop_config.json`, or Cursor MCP settings).

### Title layout, dialogue and playback

- **Titles** — Select words and choose **Accent selection**, or type `*important words*` on a compatible new title. **Wrap headline** balances long lines and preserves manual breaks. Of the 100 templates, 20 support accents and 23 support wrapping. Older clips keep their original flags.
- **Compare dialogue** — Pause, select one audio or video clip with sound, and open **3-Band EQ & Dynamics**. A plays the original and B plays Studio Voice Polish with the current denoise amount. Switch between them during the same six-second source sample. The mono comparison excludes other mix effects and uses source speed. Use the **Studio Voice Polish** switch to apply the setting.
- **Playback diagnostics** — Open **Stats** above the preview and play a section. The panel counts video frames Chromium dropped during active playback, shows proxy use and buffering per source, and times the compositor on the CPU. Pausing keeps measurements. Reset before comparing preview resolutions. Monitor updates include repeated frames and differ from the export frame rate.
- **My export presets** — Save named delivery settings in Export Studio. Paths, job IDs and In/Out ranges are excluded. The last successful AI sample timestamp applies to the matching settings, GPU and engine location. Every AI export checks its own opening sample again.

### Files & Exports

Choose **Files & Exports** on a Project Hub card or in the editor's ShutDaCut menu. Search the Hub by project name or export filename. Each card shows its latest available export. Play videos, copy a path or show a file in Explorer. Video details come from the file itself, including average frame rate.

New projects default to `Projects/<project name>/` with **Project**, **Exports**, **Generated Media**, **Subtitles** and **Backups** folders. Matching names get separate folders. Original media stays where you imported it. Custom save locations still work. Unsaved projects use the shared Recovery directory until their first save.

ShutDaCut uses successful jobs from the 0.8.6 render history to find earlier exports. Use **Link existing videos** for older or moved files. Removing a link keeps the file on disk. **Recover copy** creates a separate editable project and shows it in Explorer.

### Review automated edits and exports

Ask your agent to call `preview_timeline_edits` and wait. Open **MCP** in the editor to review field changes, displaced clips, overlaps, locked tracks and timeline duration. Apply or discard there. Alternatively, the agent can call `batch_edit_timeline` with just the returned `previewId`. Only the latest plan is valid. Changes to clips, tracks or assets invalidate it. One undo reverses the whole batch. Existing agents can still submit operations directly without a review.

Call `export_video` with `previewOnly: true` to check source files, duration, dimensions and the destination without rendering. Check whether the destination exists and reuse the returned `outputPath` to keep the exact filename. This check does not reserve the file or test the GPU.

Open **Export Studio → Render history** or call `get_render_history` to find this project's jobs. Pass a `jobId` to see progress and errors for one render. ShutDaCut keeps the latest 100 renders across projects locally, including each batch output. Older exports made before 0.8.6 are not imported.

### 33 Built-In MCP Tools

- **Inspect & Project:** `get_studio_status`, `list_projects`, `get_timeline_state`, `create_project`, `open_project`, `save_project`, `undo`, `redo`
- **Media & Timeline Assembly:** `import_media`, `load_sample_kit`, `add_clip_to_timeline`, `edit_clip`, `split_clip`, `delete_clips`, `smart_reframe`
- **Tracks and layout** — `add_track`, `remove_track`, `reorder_tracks`, `set_grid_layout`
- **AI and audio automation** — `remove_silence`, `transcribe_and_caption`, `detect_beats`, `analyze_audio`
- **Batch edits and render history** — `preview_timeline_edits`, `batch_edit_timeline`, `get_render_history`
- **Titles, Grading & Appearance:** `list_title_templates` *(100 native motion titles)*, `add_title`, `apply_color_and_fx` *(including Adjustment Layers)*, `apply_transition`, `set_appearance`
- **Vision Loop & Hardware Render:** **`capture_monitor_frame`** *(seeks playhead and returns a live `image/png` frame so the AI can visually verify framing, titles & color before exporting!)* and **`export_video`** *(Hardware GPU / Software CPU MP4 with 1:1 motion titles)*

> **Security & Privacy:** The local bridge binds strictly to `127.0.0.1` with an ephemeral 32-byte Bearer token stored only in your Windows user profile (`%APPDATA%\ShutDaCut\mcp-bridge.json`) and can be paused in 1 click anytime.

---

## ⌨️ Keyboard shortcuts

| Shortcut | Action |
| :-- | :-- |
| `Space` | Play / Pause 60fps preview |
| `←` / `→` (`Shift + ←` / `→`) | Step 1 Frame / 5 Frames Back or Forward |
| `=` / `-` | Zoom Timeline In / Out (up to 1400 px/sec frame view) |
| `Shift+D` | Add Default Cross Dissolve at Cut Seam |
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

Transcription defaults to **Local only** in the Script panel and in MCP. Install faster-whisper or openai-whisper and cache the model locally first. The default model is `base`. The environment variable `SHUTDACUT_LOCAL_WHISPER_MODEL` selects a different installed model.

To use cloud transcription, choose **Groq cloud** and enter your [Groq key](https://console.groq.com/keys). This sends the selected audio segment to Groq. Translation sends caption text to Groq. MCP callers must explicitly request `provider: "groq"` for cloud transcription. Remove the saved key in the Script panel. A key configured separately in the environment remains there.

---

## ✨ Optional NVIDIA NGX AI Upscaler

ShutDaCut includes built-in **Studio Sharp (FFmpeg Lanczos + Detail)** upscaling out of the box on **any** Windows PC (AMD, Intel, or NVIDIA — no extra download needed).

If you have an **NVIDIA RTX 20 / 30 / 40 / 50-series GPU** (with up-to-date NVIDIA drivers) and want **RTX VSR (`1×–4×`, TrueHDR)**, **DLSS Frame Gen (`60–240fps`)**, and **DLSS 5 Neural Remaster**:

### Choosing a Frame Gen target

Start with a 30 fps base and a 60 fps target for 4K. ShutDaCut writes exact frame timestamps before sending its render to NGX. On a 6 GB RTX 4050 Laptop GPU, two-second 4K30 samples passed at 60 and 120 fps. The 4K30 to 240 fps and 4K24 to 60 fps samples failed on the same system. A 1440p30 sample passed at 240 fps. These results are specific to this machine and footage.

- Export tests up to two seconds of the selected range before starting a full AI render. A failed check stops the job. If enhancement fails later, the editor keeps the base MP4 and reports its resolution and frame rate.
- More demanding ratios can require several interpolation stages. If warned, try 30 → 60 fps, fit the output within 1440p or choose direct 60 fps. Direct export can repeat source frames.
- At an adjacent hard cut, timeline Frame Gen holds the outgoing picture for any generated frames before the next shot. The included adapter uses the optional NGX pack's frame writer. Other pack versions may use automatic scene detection alone.
- Clip enhancement uses the selected source file's own timing. A Frame Gen target must exceed its frame rate.

### Option A — 1-Click Install Inside ShutDaCut *(Recommended)*
1. Select any video clip and open **Inspector → AI Upscale & Remaster**.
2. Click **`Download & Install RTX NGX Pack`** (~453 MB).
3. ShutDaCut downloads and extracts the pack once into `%APPDATA%\shutdacut\engine\ngx` (persists across all future app updates!) and unlocks RTX GPU upscaling immediately with zero restart.

### Option B — Offline / Download-Manager Install
1. Download **[`ShutDaCut-NGX-Engine.zip` (452.7 MB)](https://github.com/theshubzworld/ShutDaCut/releases/download/ngx-engine-v1/ShutDaCut-NGX-Engine.zip)** from [`ngx-engine-v1`](https://github.com/theshubzworld/ShutDaCut/releases/tag/ngx-engine-v1).
2. Open **Inspector → AI Upscale & Remaster** in ShutDaCut and click **`Import .zip`** (or **`Locate Folder`** if you already have an extracted `engine/ngx` folder on disk).

<sub>The optional NGX pack contains third-party NVIDIA NGX runtime binaries kept separate from the source repository and lightweight base installer.</sub>

---

## 🔒 Privacy by design

- **100% Local Processing:** Media, proxies, waveforms, WebAudio DSP, silence removal, color grading, and Hardware GPU / FFmpeg exports never leave your PC.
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

# Optional: recompile native C++ D3D11 GPU render engine (requires Visual Studio Build Tools x64)
cd native/gpu-render
cmd /c 'call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul && cl /nologo /O2 /EHsc /std:c++20 /W3 shutdacut_gpu_render.cpp /Fe:shutdacut-gpu-render.exe'
```

---

## 🤝 Contributing

Contributions are very welcome — whether that's new caption presets, timeline tools, D3D11 HLSL shader / export optimizations, or bug fixes.

Read the [contribution terms](CONTRIBUTING.md) before submitting changes.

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
      <a href="https://theshubzworld.github.io/WinMaid/">
        <img src="docs/assets/winmaid-icon-128.png" width="36" height="36" alt="WinMaid" />
      </a>
    </td>
    <td>
      <strong><a href="https://theshubzworld.github.io/WinMaid/">WinMaid</a></strong> &nbsp;·&nbsp; <a href="https://theshubzworld.github.io/WinMaid/">Website</a> &nbsp;·&nbsp; <a href="https://github.com/theshubzworld/WinMaid">GitHub</a><br />
      <sub>Daily Windows storage caretaker — AppData X-Ray, 32× parallel safe cache sweep, C: → D: AI model offloader via NTFS junctions &amp; exact BLAKE2b duplicate hunter.</sub>
    </td>
  </tr>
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
  <tr>
    <td align="center" width="52">
      <a href="https://theshubzworld.github.io/LiftDaFrame/">
        <img src="docs/assets/liftdaframe-icon-128.png" width="36" height="36" alt="LiftDaFrame" />
      </a>
    </td>
    <td>
      <strong><a href="https://theshubzworld.github.io/LiftDaFrame/">LiftDaFrame</a></strong> &nbsp;·&nbsp; <a href="https://theshubzworld.github.io/LiftDaFrame/">Website</a> &nbsp;·&nbsp; <a href="https://github.com/theshubzworld/LiftDaFrame">GitHub</a><br />
      <sub>Free local-first Windows 120 FPS &amp; 4K Video AI studio powered by RIFE optical flow, NVIDIA RTX VSR 4K &amp; DLSS 5 — auto-shares the RTX NGX Pack with ShutDaCut.</sub>
    </td>
  </tr>
</table>

---

## 📄 License

**Free for creators, including paid work.** You can edit client projects, run a studio and monetize videos. No royalty, watermark or credit in the finished video is required by ShutDaCut. Check the rights to your media separately.

- **Through [v0.8.8](https://github.com/theshubzworld/ShutDaCut/tree/v0.8.8)** the code remains available under [Apache 2.0](LICENSES/Apache-2.0.txt), including its commercial permissions.
- **New original material after v0.8.8** is source-available under the [ShutDaCut Source-Available License](LICENSE). Free noncommercial forks must keep the credit, share the covered source and clearly distinguish their builds. Commercial redistribution, paid rebrands and paid hosted editing services using this material require prior written permission.

Copyright (c) 2026 Shubam Kundal @theshubzworld. See [attribution](NOTICE), [name and logo use](TRADEMARKS.md) and [third-party terms](THIRD_PARTY.md). Contact [@theshubzworld](https://github.com/theshubzworld) for commercial licensing.

<br>

<div align="center">

<img src="public/icons/shutdacut-48.png" width="44" height="44" alt="ShutDaCut icon">

**ShutDaCut** · *Cut. Caption. Grade. Upscale.*

<sub>Crafted for Windows with ❤️ by <a href="https://github.com/theshubzworld">Shubz World (@theshubzworld)</a> · <a href="https://theinstadna.com">theinstadna.com</a> · Instagram: <a href="https://instagram.com/theinstadna">@theinstadna</a> · <a href="https://instagram.com/shubz.ai.labs">@shubz.ai.labs</a></sub>

<br><br>

<a href="https://buymeacoffee.com/shubzworld"><img src="https://img.shields.io/badge/%E2%98%95%20Buy%20Me%20a%20Coffee-Support%20Shubz%20World-FFDD00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=181920" alt="Buy Me a Coffee"></a>

</div>
