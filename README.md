<div align="center">

<img src="public/brand/readme-banner.png" alt="ShutDaCut — Free, local-first AI video editor for Windows" width="100%">

<br>

### Cut. Caption. Grade. Upscale.

**Free video editing for Windows 10 and 11.** No account, subscription or watermark.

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
[**AI editing**](#-shutdacut-mcp-server-ai-agent-editing) ·
[**Shortcuts**](#-keyboard-shortcuts) ·
[**Captions**](#-groq-whisper-subtitles--lyrics) ·
[**RTX upscaling**](#-optional-nvidia-ngx-ai-upscaler) ·
[**Privacy**](#-privacy-by-design) ·
[**Build**](#-building-from-source) ·
[**Changelog**](CHANGELOG.md) · [**License**](LICENSE)

</div>

---

## ✨ Why ShutDaCut

Edit and export on your PC, even offline. Use ShutDaCut for personal projects, monetized videos or paid client work. If you want help with an edit, connect your own AI assistant to the timeline.

## 🚀 Quick start

1. [Download ShutDaCut v0.8.38 for Windows x64](https://github.com/theshubzworld/ShutDaCut/releases/download/v0.8.38/ShutDaCut.Setup.0.8.38.exe) or [check the latest release](https://github.com/theshubzworld/ShutDaCut/releases/latest).
2. Install the editor and open **Sample Kit** to try a ready-made timeline, or drag your clips into the **Media Pool**.
3. Press `Space` to play, `C` to split a clip and `Ctrl+E` to export an MP4 or audio master (MP3, WAV, FLAC, Opus, M4A).

<details>
<summary>Verify the unsigned v0.8.38 installer</summary>

In PowerShell, open the download folder and run `Get-FileHash .\ShutDaCut.Setup.0.8.38.exe -Algorithm SHA256`. Compare the result with the hash below. Stop if they differ.

`676498a02e7bef2c9d14dd45cf58f5ec4d7d6dfc1d04f324b19082d7cd7cfe35`

</details>

---

## 🧰 Features

| What you want to do | How ShutDaCut helps |
| --- | --- |
| ✂️ Cut a video | Stack video, audio and title tracks. Trim by frame, close gaps and add transitions. |
| 🎙️ Clean up a recording | Remove long pauses with **Cut Da Silence** and compare the original voice with **Studio Voice Polish**. |
| 🎵 Edit to music | Sync clips by their audio waveforms, detect beats and snap cuts to the music. |
| 💬 Add captions | Transcribe with Groq Cloud or local Whisper, highlight words as they’re spoken and export an `.srt` file. [Set up captions](#-groq-whisper-subtitles--lyrics) |
| 🔤 Animate titles | Choose from **100 motion titles**, load your own fonts and highlight key words on supported templates. |
| 🎨 Match colors across shots | Preview `.cube` LUTs, compare before and after, or grade several clips with one adjustment layer. |
| 🎬 Control motion | Use keyframes for zooms and fades, change speed with curves and stabilize shaky footage. |
| 🤖 Edit with an assistant | Connect through [MCP](#-shutdacut-mcp-server-ai-agent-editing) to inspect frames, preview timeline changes and export. |
| 📤 Export for YouTube or Shorts | Choose landscape, vertical or square video. Save presets and export 4K60 video with GPU acceleration or CPU rendering. |
| 🔍 Upscale footage | Use **Studio Sharp** or add the [optional NVIDIA pack](#-optional-nvidia-ngx-ai-upscaler) for up to **4×** upscaling and frame generation on compatible hardware. |

<details>
<summary>More editing controls and playback tips</summary>

- **Timeline** — Use `Q` or `W` to trim to the playhead. Step one frame with the arrow keys or five with Shift. Press `Shift+Z` to fit the timeline.
- **Effects** — Add film grain, glow, RGB split, VHS scanlines or letterbox bars. Link local folders of overlays, stickers, sound effects and fonts.
- **Titles** — Select words and choose **Accent selection**, or type `*important words*` on a compatible title. **Wrap headline** balances long lines.
- **Audio** — Adjust EQ, compression, pan and volume. To hear a six-second comparison, pause, select a clip with sound and open **3-Band EQ & Dynamics**.
- **Playback** — Open **Stats** above the monitor to check dropped frames, buffering and proxy use.

</details>

<details>
<summary>Find projects, exports and backups</summary>

Open **Files & Exports** from a Project Hub card or the editor menu. Search by project name or export filename, play a video or reveal it in Explorer.

New projects have separate folders for project files, exports, generated media, subtitles and backups. Original footage stays where you imported it. Use **Link existing videos** for older or moved files and **Recover copy** to open a backup as a separate project.

</details>

<details>
<summary>Export settings and a 4K60 benchmark</summary>

Export Studio supports H.264 and HEVC, custom bitrates and saved presets. Check **Render history** for progress, output paths and errors.

In one test, a 4m 58s 4K60 project exported in **2m 20.8s** on an RTX 4050 Laptop GPU with 6 GB of VRAM. The 55 Mbps export included a LUT, vignette, zooms, dissolves, titles, captions and 48 kHz AAC audio. Results vary with footage, effects and hardware.

</details>

---

## 🎨 Appearance Studio & 8 Design Systems

Open **Appearance** in the editor or Project Hub. Hover to preview a theme and click to apply it. Mix floating or docked panels with four icon styles and your preferred corner shape.

[Preview all eight themes on the website](https://theshubzworld.github.io/ShutDaCut/#studio-look)

<details>
<summary>See themes and default layouts</summary>

| Theme | Layout | Icons |
| --- | --- | --- |
| Nixtio Bento | Floating | Duotone |
| Liquid Glass | Floating | Soft Fill |
| Alabaster Ink | Floating | Soft Fill |
| Obsidian Dot | Floating | Hairline |
| Carbon Pro | Docked | Duotone |
| Tactile Espresso | Floating | Bold |
| Warm Paper | Floating | Duotone |
| Matcha Zen | Floating | Soft Fill |

</details>

---

## 🔌 ShutDaCut MCP Server (AI Agent Editing)

Connect an assistant such as Claude Desktop or Cursor through the **Model Context Protocol (MCP)**. ShutDaCut provides 55 tools for working with your open project.

1. Open **MCP** in ShutDaCut. Choose **Zero-Node (Built-in)** for the installed app or **Node.js** for a development build.
2. Click **Copy JSON** and add the configuration to your assistant’s MCP settings.
3. Open a project with a title and try this prompt in your assistant.

> Move the first title half a second later. Use `preview_timeline_edits` to show me the changes and wait for my approval.

Open **MCP** to review, apply or discard the plan. One undo reverses the batch. **Preview is optional.** A connected assistant can also edit directly and access project data and frames. Check your provider’s permissions, privacy policy and fees.

<details>
<summary>All 55 MCP tools</summary>

| Task | Tools |
| --- | --- |
| Projects | `get_studio_status`, `list_projects`, `create_project`, `open_project`, `save_project`, `rename_project`, `clear_timeline`, `undo`, `redo` |
| Timeline & Batch | `get_timeline_state`, `import_media`, `load_sample_kit`, `add_clip_to_timeline`, `batch_add_clips`, `edit_clip`, `split_clip`, `delete_clips`, `ripple_delete_range`, `smart_reframe` |
| Tracks & Layout | `add_track`, `update_track`, `remove_track`, `reorder_tracks`, `set_grid_layout` |
| Audio & Captions | `remove_silence`, `transcribe_and_caption`, `detect_beats`, `analyze_audio`, `preview_audio_segment`, `apply_audio_crossfade`, `set_master_audio` |
| Color, LUTs & FX | `apply_color_and_fx`, `batch_apply_color_and_fx`, `list_luts`, `create_custom_lut`, `apply_transition`, `batch_apply_transition`, `add_photo_snap`, `set_keyframes`, `clear_keyframes` |
| Titles, Fonts & Markers | `list_title_templates`, `list_fonts`, `add_title`, `add_marker`, `delete_markers`, `clear_markers`, `set_appearance` |
| Inspection & Export | `audit_timeline_health`, `analyze_clip_exposure`, `inspect_media_frames`, `capture_monitor_frame`, `preview_timeline_edits`, `batch_edit_timeline`, `export_video`, `get_render_history` |

To apply an approved plan, pass only its `previewId` to `batch_edit_timeline`. Only the latest preview is valid. Changes to clips, tracks or assets invalidate it.

Use `export_video` with `previewOnly: true` to check source files, duration, dimensions and destination. This does not test the GPU or reserve the output path. Use `get_render_history` with a `jobId` for progress and errors.

The local bridge listens on `127.0.0.1`. You can pause it in the MCP panel.

</details>

---

## ⌨️ Keyboard shortcuts

| Shortcut | Action |
| :-- | :-- |
| `Space` | Play or pause |
| `←` / `→` (`Shift + ←` / `→`) | Step 1 Frame / 5 Frames Back or Forward |
| `=` / `-` | Zoom Timeline In / Out (up to 1400 px/sec frame view) |
| `Shift+D` | Toggle a dissolve on the selected video or image clip |
| `C` / `Ctrl+E` | Split at the playhead / open Export Studio |
| `V` / `B` / `Y` | Selection / Blade Split / Slip & Slide Tool (`Shift+Y` or `Alt+Drag`) |
| `Q` / `W` | Ripple Trim Clip Start / End to Playhead |
| `E` | Enable / Disable Selected Clip(s) |
| `Shift+Z` | Fit the timeline to the window |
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

The Script panel opens with **Groq cloud** selected. Enter your [Groq key](https://console.groq.com/keys), then Ctrl+Click the audio or video clips you want. Check the clip count and total source duration. Choose **Song Lyrics** for music and set the sung language if known. Clicking **Generate** sends each selected clip’s audio range to Groq separately. This includes overlapping or muted clips. Translation sends caption text to Groq.

Song Lyrics uses Whisper large-v3 by default. It filters likely non-vocal sections and estimates word timings for lines that have only segment timestamps. Check instrumental breaks and overlapping vocals before export. Matching simultaneous lines appear once. Use Undo to revert the batch. If one clip fails, the panel reports it and preserves its previous captions.

The default **Hormozi** preset highlights the current word and clears the highlight during pauses. **Karaoke** fills the line progressively. SRT files contain line timestamps and plain text.

Moving, trimming, splitting or deleting the song also updates its linked lyrics. Unlock the caption track before making those edits. To adjust a single line, drag the caption itself. **Re-Sync Captions** rebuilds unedited lines from saved word timings and keeps the existing preset. It runs locally without another Groq request. Older projects that already have incorrect timings may need a new transcription if they lack the original source timestamps.

Spelling corrections and translations with the same word count reuse the original word times. When the count changes, check the estimated timing against the vocals.

Choose **Local only** for offline transcription. Install faster-whisper or openai-whisper and cache the model locally first. The default model is `base`. The environment variable `SHUTDACUT_LOCAL_WHISPER_MODEL` selects a different installed model. Cloud errors do not switch providers. MCP callers must explicitly request `provider: "groq"` for cloud transcription. Remove the saved key in the Script panel. A key configured separately in the environment remains there.

---

## ✨ Optional NVIDIA NGX AI Upscaler

**Studio Sharp** is included and works without an RTX card.

The optional **NVIDIA NGX pack** adds RTX video upscaling and frame generation. Supported resolutions and frame rates depend on your GPU, drivers and available memory.

### Choosing a Frame Gen target

Start with a 30 fps base and a 60 fps target for 4K. ShutDaCut writes exact frame timestamps before sending its render to NGX. On a 6 GB RTX 4050 Laptop GPU, two-second 4K30 samples passed at 60 and 120 fps. The 4K30 to 240 fps and 4K24 to 60 fps samples failed on the same system. A 1440p30 sample passed at 240 fps. These results are specific to this machine and footage.

- Export tests up to two seconds of the selected range before starting a full AI render. A failed check stops the job. If enhancement fails later, the editor keeps the base MP4 and reports its resolution and frame rate.
- More demanding ratios can require several interpolation stages. If warned, try 30 → 60 fps, fit the output within 1440p or choose direct 60 fps. Direct export can repeat source frames.
- At an adjacent hard cut, timeline Frame Gen holds the outgoing picture for any generated frames before the next shot. The included adapter uses the optional NGX pack's frame writer. Other pack versions may use automatic scene detection alone.
- Clip enhancement uses the selected source file's own timing. A Frame Gen target must exceed its frame rate.

### Install inside ShutDaCut

1. Select any video clip and open **Inspector → AI Upscale & Remaster**.
2. Click **`Download & Install RTX NGX Pack`** (~453 MB).
3. ShutDaCut installs the engine in `%APPDATA%\shutdacut\engine\ngx`.

### Install from a ZIP file

1. Download **[`ShutDaCut-NGX-Engine.zip` (452.7 MB)](https://github.com/theshubzworld/ShutDaCut/releases/download/ngx-engine-v1/ShutDaCut-NGX-Engine.zip)** from [`ngx-engine-v1`](https://github.com/theshubzworld/ShutDaCut/releases/tag/ngx-engine-v1).
2. Open **Inspector → AI Upscale & Remaster** in ShutDaCut and click **`Import .zip`** (or **`Locate Folder`** if you already have an extracted `engine/ngx` folder on disk).

<sub>The optional NGX pack contains third-party NVIDIA NGX runtime binaries kept separate from the source repository and lightweight base installer.</sub>

---

## 🔒 Privacy by design

- **Local processing** — Media previews, proxies, waveforms, WebAudio effects, silence removal, color grading and exports run on your PC.
- **No Telemetry, No Accounts:** Zero analytics, zero tracking beacons, zero login walls.
- **Optional connections** — Groq transcription sends selected audio to Groq. Translation sends caption text. Connected MCP assistants can read project data and monitor frames. The optional RTX engine pack downloads from GitHub.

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
