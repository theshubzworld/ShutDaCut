# ShutDaCut editor guide

[Back to the README](../README.md) · [AI editing](#connect-an-assistant) · [Shortcuts](#keyboard-shortcuts) · [Captions](#captions) · [RTX](#rtx-enhancement) · [Build](#building-from-source)

## Connect an assistant

1. Open ShutDaCut and load the **Sample Kit** in a new project. Save it before testing automation.
2. Open **MCP** from the top bar or Project Hub. Choose **Zero-Node (Built-in)** for the installed app or **Node.js** for a development build, then **Copy JSON**.
3. Add the configuration to a trusted desktop MCP client such as Claude Desktop or Cursor. Merge it with your existing servers. Reload the client and keep ShutDaCut open.
4. Ask the client to call `get_studio_status` and `get_timeline_state`. Confirm the project and clips match the editor. Seeing a list of tools alone only verifies the server started. A sandboxed or remote client may be unable to reach the local bridge.
5. With a title on the timeline, try this in your assistant.

> Inspect my timeline. Move the first title half a second later and give it a 300 ms fade-in. Use preview_timeline_edits and wait for my approval. Do not apply changes or export.

The editor does not include a general-purpose chat model. Clients can read project data, request monitor frames and make edits directly. Review tool permissions and provider policies before using client footage. Your AI service may incur charges.

### Review automated edits and exports

Ask your agent to call `preview_timeline_edits` and wait. Open **MCP** in the editor to review field changes, displaced clips, overlaps, locked tracks and timeline duration. Apply or discard there. Alternatively, the agent can call `batch_edit_timeline` with just the returned `previewId`. Only the latest plan is valid. Changes to clips, tracks or assets invalidate it. One undo reverses the whole batch. Existing agents can still submit operations directly without a review.

Call `export_video` with `previewOnly: true` to check source files, duration, dimensions and the destination without rendering. Check whether the destination exists and reuse the returned `outputPath` to keep the exact filename. This check does not reserve the file or test the GPU.

Open **Export Studio → Render history** or call `get_render_history` to find this project's jobs. Pass a `jobId` to see progress and errors for one render. ShutDaCut keeps the latest 100 renders across projects locally, including each batch output. Older exports made before 0.8.6 are not imported.

Preview supports existing clip properties such as timing, volume, fades and transforms. To change a title's wording, the assistant can use `edit_clip` with `text` after you agree to the direct edit.

### All 33 MCP tools

- **Inspect & Project** `get_studio_status`, `list_projects`, `get_timeline_state`, `create_project`, `open_project`, `save_project`, `undo`, `redo`
- **Media & Timeline Assembly** `import_media`, `load_sample_kit`, `add_clip_to_timeline`, `edit_clip`, `split_clip`, `delete_clips`, `smart_reframe`
- **Tracks and layout** — `add_track`, `remove_track`, `reorder_tracks`, `set_grid_layout`
- **AI and audio automation** — `remove_silence`, `transcribe_and_caption`, `detect_beats`, `analyze_audio`
- **Batch edits and render history** — `preview_timeline_edits`, `batch_edit_timeline`, `get_render_history`
- **Titles, Grading & Appearance** `list_title_templates`, `add_title`, `apply_color_and_fx` *(including Adjustment Layers)*, `apply_transition`, `set_appearance`
- **Monitor and export** `capture_monitor_frame` returns a PNG of the monitor at a requested time. `export_video` renders a local MP4 or checks export settings in preview mode.

## Editing and playback

- **Titles** — Select words and choose **Accent selection**, or type `*important words*` on a compatible new title. **Wrap headline** balances long lines and preserves manual breaks. Of the 100 templates, 20 support accents and 23 support wrapping. Older clips keep their original flags.
- **Compare dialogue** — Pause, select one audio or video clip with sound, and open **3-Band EQ & Dynamics**. A plays the original and B plays Studio Voice Polish with the current denoise amount. Switch between them during the same six-second source sample. The mono comparison excludes other mix effects and uses source speed. Use the **Studio Voice Polish** switch to apply the setting.
- **Playback diagnostics** — Open **Stats** above the preview and play a section. The panel counts video frames Chromium dropped during active playback, shows proxy use and buffering per source, and times the compositor on the CPU. Pausing keeps measurements. Reset before comparing preview resolutions. Monitor updates include repeated frames and differ from the export frame rate.
- **My export presets** — Save named delivery settings in Export Studio. Paths, job IDs and In/Out ranges are excluded. The last successful AI sample timestamp applies to the matching settings, GPU and engine location. Every AI export checks its own opening sample again.

- **Appearance Studio** — Pick Nixtio Bento, Liquid Glass, Alabaster Ink, Obsidian Dot, Carbon Pro, Tactile Espresso, Warm Paper or Matcha Zen. Choose floating or docked panels and Duotone, Soft Fill, Hairline or Bold icons.

## Files and exports

Choose **Files & Exports** on a Project Hub card or in the editor's ShutDaCut menu. Search the Hub by project name or export filename. Each card shows its latest available export. Play videos, copy a path or show a file in Explorer. Video details come from the file itself, including average frame rate.

New projects default to `Projects/<project name>/` with **Project**, **Exports**, **Generated Media**, **Subtitles** and **Backups** folders. Matching names get separate folders. Original media stays where you imported it. Custom save locations still work. Unsaved projects use the shared Recovery directory until their first save.

ShutDaCut uses successful jobs from the 0.8.6 render history to find earlier exports. Use **Link existing videos** for older or moved files. Removing a link keeps the file on disk. **Recover copy** creates a separate editable project and shows it in Explorer.

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| Space | Play or pause |
| ← / → | Step one frame, or five with Shift |
| Home / End | Jump to the start or end |
| = / - / Shift+Z | Zoom in, zoom out or fit the timeline |
| V / B / Y | Select, blade or slip tool |
| C | Split at the playhead |
| Q / W | Ripple trim the start or end to the playhead |
| Shift+D | Add the default dissolve at a cut |
| E | Enable or disable selected clips |
| Ctrl+S / Ctrl+Shift+S | Save or Save As |
| Ctrl+O / Ctrl+E | Open a project or open Export Studio |
| Ctrl+Shift+A | Extract audio |
| Ctrl+C / Ctrl+X / Ctrl+V | Copy, cut or paste clips |
| Ctrl+Shift+C / Ctrl+Alt+V | Copy or paste attributes |
| Ctrl+A / Esc | Select all or clear selection |
| Ctrl+Z / Ctrl+Y | Undo or redo |
| Delete / Backspace | Delete selected clips |
| ? | Show or hide help |

## Captions

Transcription defaults to **Local only** in the Script panel and in MCP. Install faster-whisper or openai-whisper and cache the model locally first. The default model is `base`. The environment variable `SHUTDACUT_LOCAL_WHISPER_MODEL` selects a different installed model.

To use cloud transcription, choose **Groq cloud** and enter your [Groq key](https://console.groq.com/keys). This sends the selected audio segment to Groq. Translation sends caption text to Groq. MCP callers must explicitly request `provider: "groq"` for cloud transcription. Remove the saved key in the Script panel. A key configured separately in the environment remains there.

## RTX enhancement

Studio Sharp uses FFmpeg scaling and detail enhancement without the optional NVIDIA pack. For RTX upscaling up to 4× or frame generation, use a compatible RTX GPU and current drivers. Available features depend on the GPU, engine, resolution and memory.

1. Select a video clip and open **Inspector → AI Upscale & Remaster**.
2. Choose **Download & Install RTX NGX Pack**. The separate pack is about 453 MiB and installs under `%APPDATA%\shutdacut\engine\ngx`.
3. For offline installation, download the [NGX engine ZIP](https://github.com/theshubzworld/ShutDaCut/releases/download/ngx-engine-v1/ShutDaCut-NGX-Engine.zip) elsewhere and use **Import .zip** or **Locate Folder** for an extracted engine.

### Choosing a frame generation target

These two-second samples used an RTX 4050 Laptop GPU with 6 GB VRAM. For 4K, start with a 30 fps base and a 60 fps target.

| Input | Target fps | Sample result |
| --- | --- | --- |
| 4K 30 fps | 60 and 120 | Passed |
| 4K 30 fps | 240 | Failed |
| 4K 24 fps | 60 | Failed |
| 1440p 30 fps | 240 | Passed |

- Export tests up to two seconds of the selected range before starting a full AI render. A failed check stops the job. If enhancement fails later, the editor keeps the base MP4 and reports its resolution and frame rate.
- More demanding ratios can require several interpolation stages. If warned, try 30 → 60 fps, fit the output within 1440p or choose direct 60 fps. Direct export can repeat source frames.
- At an adjacent hard cut, timeline Frame Gen holds the outgoing picture for any generated frames before the next shot. The included adapter uses the optional NGX pack's frame writer. Other pack versions may use automatic scene detection alone.
- Clip enhancement uses the selected source file's own timing. A Frame Gen target must exceed its frame rate.

### Standard export benchmark

On the RTX 4050 Laptop GPU, a 4m 58s 4K60 timeline exported at 55 Mbps in 2m 20.8s, or about 2.12× real time. The GPU video stage alone ran at 152–171 fps. The project included a LUT, vignette, zoom keyframes, dissolves, titles, captions and 48 kHz AAC audio. This is a single project measurement. Frame generation is a separate task.

## Building from source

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
