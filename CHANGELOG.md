# ShutDaCut changelog

This history lists development changes and Windows releases, newest first. A build can appear here before it is published. See [GitHub Releases](https://github.com/theshubzworld/ShutDaCut/releases) for available downloads.

## 0.8.15 — 10× Faster 4K Motion Titles (.sdctitle), Deep VRAM GPU Lookahead & Detachable Live Telemetry Window

- **10× Faster 4K60 Motion Title Prep & Zero-FFmpeg VRAM Overlay Playback (`.sdctitle`):** Replaced bulky per-title FFmpeg `utvideo` `.mkv` overlays (which took 6+ minutes and 13+ GB temp disk on 4K60 wedding timelines and spawned runtime FFmpeg child pipes during GPU export) with a native lossless tight-cropped, hold-indexed Zero-Skip RGBA RLE `.sdctitle` binary pack. Static title holds now transfer once over IPC, store in O(1), and stay resident in VRAM with **zero CPU decode and zero PCIe uploads** across the entire hold duration (cutting title prep from ~6 min to ~20–40 sec and temp disk by ~50×, while keeping seamless automatic `.mkv` conversion if FFmpeg fallback is ever needed).
- **Spare GPU VRAM Utilization & Async Lookahead Decoder Pre-Warming (`shutdacut-gpu-render.exe`):** Scaled the NV12 D3D11 encoder ring buffer from `12` to `24` slots (`8`-frame pipelined NVENC queue) on 5 GB+ VRAM GPUs, and added an async background `MFSourceReader` pre-opener & teardown thread (`2.5 s` lookahead, up to `5–8` warm D3D11VA decoders) so rapid 194-clip cuts never stall the GPU render loop.
- **Detachable Live Render Telemetry & Log Window:** Added a **Live Logs** pop-out button in Export Studio that opens a standalone dark telemetry window with real-time GPU 3D%, NVENC%, NVDEC%, VRAM used/free, temperature, wattage, active export stage (including per-title prep progress), speed/FPS, written MB, elapsed/ETA, Pin-on-Top toggle, and Copy Logs.

## 0.8.14 — 50-Tool Pro MCP Suite, Dual-Font Luxury Typography & Native GPU Split-Screen Rendering

- **Native Hardware GPU Support for Split-Screen Borders & Face-Crop Bias (`shutdacut-gpu-render.exe`):** Added per-clip rounded border strokes (`borderWidth`, `borderColor`), `faceCropBias` vertical framing, and independent `boxScaleX`/`boxScaleY` cover aspect mapping directly to the D3D11 HLSL pixel shader so split-screen, 4-up quad, and triptych edits stay on the ultra-fast Hardware GPU pipeline instead of falling back to slow chunked Vulkan/FFmpeg.
- **50-Tool MCP Server (`33 → 50` tools):** Added atomic batch tools (`batch_add_clips`, `batch_apply_color_and_fx`, `batch_apply_transition`), compact response mode (`summaryOnly` / `returnTimeline`) and filtered `get_timeline_state`, full color grading (`highlights`, `shadows`, `tint`, `fadedFilm`, `vibrance`, `sharpen`, 3-way `lift`/`gamma`/`gain` wheels, `.cube` 3D LUT binding), `list_luts`, `create_custom_lut` (cylindrical HSL + skin-protect 33³ `.cube` synthesizer), `set_keyframes` / `clear_keyframes`, `custom` speed-ramp control points (`speedCurvePoints`), `apply_audio_crossfade`, `set_master_audio`, `audioFx`, full `transform` (`crop*`, `borderRadius`, `flipH/V`), `add_marker` / `delete_markers` / `clear_markers`, `clear_timeline`, `rename_project`, `update_track`, `list_fonts`, and `inspect_media_frames` (FFmpeg contact-sheet + scene-change inspector).
- **Fixed `speed != 1` Double-Division Bug & 8× Speed Parity:** Fixed `updateClip` double-dividing `durationMs` when `speed` was passed alongside `sourceInMs`/`sourceOutMs` or explicit `durationMs`, and aligned speed clamping to `0.25–8×` across store and exporter.
- **Dual-Font Title Typography, Feathered Scrims & Safe-Margin Lower-Thirds (`titleRenderer.ts`):** Added independent `subtitleFontFamily`, `subtitleFontSize`, `subtitleLetterSpacing`, `subtitleColor`, `subtitleUppercase`, and universal subtitle auto-fit clamping (`maxWidth`, default `0.88`) across all templates; added soft feathered gradient scrims (`backdropScrim: 'bottom_soft' | 'top_soft' | 'radial_soft'`); added `xPos` and pinned default lower-thirds (`lt_doc_gold`, etc.) to the 8% broadcast left safe margin (`-0.84`) with right-edge auto-fit.

## 0.8.13 — Spacious, Decluttered Export Studio UI

- **Wider Export Studio (`max-w-[1220px]`):** Expanded Export Studio to a comfortable `92vw` / `1220px` two-pane layout so controls and live telemetry breathe without truncating labels.
- **Decluttered Layout:** Compacted the 8 Delivery Presets into 2 neat rows of 4 pills, consolidated everyday Format & Audio controls into one card, moved `Encoder`, `Rate Control`, `Keyframe (GOP)`, and `Target-Size Auto-Fit` into a clean collapsible **Advanced Encoding & Target Size** drawer, removed 3× repeated spec text across the header/footer, and replaced the truncated progress string with crisp stage labels (`Encoding video…`, `Finalizing MP4…`).

## 0.8.12 — Resilient Windows MP4 Publish (Fixes Transient File-Lock Errors at 97%)

- **Windows File-Lock Resilient Export Publish (`exportSafety.ts`):** Added progressive backoff retries on `EPERM`/`EBUSY`/`EACCES` plus a verified `copyFileSync` fallback when Windows Defender, Explorer thumbnailer, or Search Indexer holds a brief read handle on a freshly muxed MP4 right at `97%`, eliminating false `"Cannot write the destination"` failures. Also includes exact OS error codes in diagnostics if a destination is genuinely unwritable.

## 0.8.11 — 3x Faster Pipelined Hardware GPU Export (Restored & Beat v0.8.2 Speed)

- **Pipelined GPU-to-NVENC Frame Sync (`shutdacut-gpu-render.exe`):** Replaced the single blocking per-frame `D3D11_QUERY_EVENT` wait (introduced in v0.8.3) with per-ring-slot event queries and a 4-frame pipelined NVENC submission queue, plus `timeBeginPeriod(1)` and normal process priority. Keeps 100% deterministic GPU-before-NVENC synchronization while eliminating per-frame GPU pipeline drains and 15.6 ms timer stalls.
- **Zero-Copy Canvas Fast Path:** Skips the redundant full-resolution 4K `CopyResource(gradedTex, canvasTex)` copy on every frame when no adjustment layers, text, or RGBA overlays are active.

## 0.8.10 — Native Hardware GPU Support for WebM Alpha Stickers & Universal Codecs

- **Native GPU Renderer (`shutdacut-gpu-render.exe`):** Added a lazy per-clip FFmpeg RGBA pipe decoder (with `libvpx-vp9` / `libvpx` alpha preservation) inside the D3D11 Hardware GPU renderer so `.webm` transparent stickers, `.gif`, AV1, ProRes, and alpha-channel overlays composite directly on GPU with full HLSL transforms, LUTs, FX, masks, and blend modes — without falling back to the slower multi-chunk FFmpeg pipeline.
- **Automatic Runtime Resilience:** Standard H.264/HEVC clips stay on zero-copy NVDEC D3D11VA Media Foundation; if Media Foundation or WIC cannot open a clip, the native GPU renderer seamlessly falls back to the RGBA pipe instead of aborting Hardware GPU export.

## 0.8.9 — Built-in Studio LUTs, GPU Shader FX, Transitions & Motion Titles

- **Built-in Studio 3D LUTs (`Effects → LUTs`):** Added 24 clean-room mathematically synthesized 3D `.cube` LUTs across 6 categories (`Cinema`, `35mm Film`, `Mood`, `Portrait`, `Vivid`, `B&W`) with live WebGL2 `TEXTURE_3D` preview and 1:1 Native D3D11 GPU & FFmpeg export parity.
- **Built-in Video FX Shaders (5 → 11):** Added clean-room **Pixel Mosaic**, **Tilt-Shift Bokeh**, **Vintage 8mm**, and **Optical Light Leak** shaders across live preview, Native C++ D3D11 HLSL `ps_5_0`, FFmpeg fallback, and MCP, plus exposed **Impact Shake** and **Whip Entry Blur** cards in `Effects → FX`.
- **Built-in Shader Transitions (12 → 18):** Added **Whip Pan Left/Right**, **Cross-Zoom Warp**, **RGB Glitch Cut**, **Optical Film Burn**, and **Split Shutter** with full 3-pipeline and MCP parity.
- **Procedural Motion Titles (100 → 112):** Added 6 new vector motion title engines (`Kinetic Wipe Block`, `Split Shutter Opener`, `Geometric Frame Draw`, `Callout Spec Badge`, `Specular Light Sweep`, `Multi-Stripe Lower Third`) with 12 new studio presets.
- **Top-Level Assets Tab & Menu:** Promoted local Asset Packs (LUTs, Overlays, Stickers, SFX/Music, Fonts) to a dedicated **`Assets`** sidebar tab (`Media | Titles | Effects | Assets`), added **`Link Asset Pack…`** + **Local Asset Pack** folder card to the **`ShutDaCut ▾`** menu, and added `Ctrl+K` commands to link, open, or rescan local packs.
- New original material uses the [ShutDaCut Source-Available License](LICENSE). Video editing stays free, including monetized channels and client work. Commercial redistribution of the covered software and paid hosted editing require permission.
- Added [attribution](NOTICE), [branding guidance](TRADEMARKS.md) and third-party notices for desktop packages.
- [v0.8.8 and earlier](https://github.com/theshubzworld/ShutDaCut/tree/v0.8.8) keep their [Apache 2.0 permissions](LICENSES/Apache-2.0.txt).

## 0.8.8 — Title layouts, dialogue comparison and export presets

- **Titles.** Use **Accent selection** or type `*important words*` to highlight text in 20 templates. **Wrap headline** now works in 23 templates and respects manual line breaks. Older titles keep their existing settings. The MCP template list reports which features each layout supports.
- **Dialogue.** Pause playback, select a clip with audio and open **3-Band EQ & Dynamics → Compare dialogue**. Switch between the original and Studio Voice Polish with the current denoise setting. The comparison plays up to six seconds in mono at source speed. Turn on Studio Voice Polish to apply it.
- **Audio sync.** Compensated for about 25 ms of delay per noise reduction pass in the comparison and export. Fixed the loss of audio at the end of processed clips.
- **Export Studio.** Save, update, load and remove named presets under **My export presets**. They remember encoding, audio and AI settings on this device. Each project keeps its own destination and In/Out range.
- **GPU checks.** View the last successful sample for matching settings, GPU and engine location. Each AI export still runs a fresh opening check. A passing sample cannot guarantee that the entire render will succeed.
- **Playback.** Open **Stats** above the preview to see dropped source frames, buffering, proxy use, timing drift and CPU draw time. Pause to review the measurements or reset them before comparing preview settings.

## 0.8.7 — Project files and finished videos

- Open **Files & Exports** from a Project Hub card or the editor menu to find editable projects, source folders, generated media, subtitles, exports and backups.
- Search by project name or export filename. Cards show the latest available export. Check a video's date, dimensions and measured frame rate, then play it, copy its path or show it in Explorer.
- New projects get separate folders, even when they share a name. Original media stays in place, and custom save locations still work.
- Successful renders recorded since 0.8.6 appear under their project. Use **Link existing videos** for older or moved files. Removing a link leaves the video on disk.
- **Recover copy** opens the location of a separate editable copy so the original project stays intact.

## 0.8.6 — Edit previews and render history

- Review proposed MCP edits in the editor before applying them. The preview shows changed fields, overlaps, shifted clips, locked tracks and the resulting duration. Apply the batch in one undo step or discard it.
- Added `preview_timeline_edits` and `get_render_history`, bringing the MCP server to 33 tools. A newer preview or a change to clips, tracks or assets invalidates the previous plan. Direct batch edits remain available.
- Use `export_video` with `previewOnly: true` to check source files, duration, dimensions and the output path without starting a render. This neither reserves the filename nor tests the GPU.
- **Export Studio → Render history** tracks job IDs, progress, output files and errors, including cancelled and interrupted jobs. The local history keeps the latest 100 renders across projects, with a separate entry for each batch output.

## 0.8.5 — NVIDIA Frame Generation

- Corrected frame timestamps before AI processing. A short final frame could previously send a 30 fps render through extra interpolation stages.
- Protected hard cuts from blended frames by holding the outgoing shot until the cut. The cut list follows the selected In/Out range and skips transitions and continuous footage. This requires a compatible NGX pack.
- Added warnings for demanding resolution and frame rate combinations. Clip enhancement checks the source frame rate before accepting a higher target. For demanding 4K jobs, try a 30 fps base and a 60 fps target first.

## 0.8.4 — Project recovery, caption privacy and export safety

- **Transcription now defaults to Local only** in the Script panel and MCP. Install a supported Whisper engine and cache the model first. A saved Groq key no longer opts you into cloud transcription. Choosing Groq sends the selected audio segment. Translation sends caption text to Groq.
- Saved transcripts with their projects. Regenerating captions for one source preserves manual corrections, other sources and motion titles. SRT export skips titles, disabled captions and hidden tracks.
- Fixed Undo and Redo for imported or removed media, clip references, selection and canvas settings. Portrait reframing survives reopening a project.
- Expanded Project Hub indexing beyond the recent list and kept up to three recovery snapshots per project.
- Blocked exports that would overwrite imported media. Added checks for missing sources, empty ranges and failed motion title rendering. Cancelling final assembly preserves earlier output.
- Fixed source timing after splitting or trimming speed ramps, improved audio alignment through speed changes and corrected exports with a single zero-volume keyframe.
- Clarified that the AI check tests up to two seconds at the opening of the selected range. A failed check stops the job before the full render.
- MCP rejects edits to locked or missing clips without changing ripple mode.

## 0.8.3 — GPU rendering and AI fallback

- Synchronized Direct3D 11 rendering and frame handoff to address flicker at the start of hardware exports.
- Added checks for AI output dimensions, frame rate, duration and expected audio. When enhancement fails after the base render, ShutDaCut keeps the base MP4 and reports the fallback.

## 0.8.2 — Project Hub and typography

- Made the Project Hub grid adapt to available screen space and added pagination for large collections.
- Introduced headline wrapping and word accents on compatible titles, exposed the controls to MCP and preloaded bundled fonts for export.

## 0.8.1 — Playback and multitrack editing

- Limited active preview videos to a window around the playhead and added short-keyframe preview proxies for footage that is slow to seek. Improved playback across rapid cuts.
- Expanded multitrack mixing, stem separation, audio metering and track controls. Added impact sound effects and more grid layout, HDR and effects controls.
- Improved media relinking, export size estimates and consistency between previewed and exported titles. Expanded MCP to 31 tools with track, audio, layout and batch editing commands.

## Earlier builds

| Version | Highlights |
| --- | --- |
| 0.7.6 | Added progress and cancellation for large imports, limited concurrent media probes, deferred preview proxy creation and added renderer recovery. |
| 0.7.5 | Updated the startup animation and fixed it playing twice. |
| 0.7.3–0.7.4 | Added the native Windows Direct3D 11 hardware renderer, redesigned Export Studio, added delivery presets and improved playback and GPU memory handling during export. |
| 0.6.3 | Introduced the local MCP server with 25 tools, monitor frame capture and connection setup. |
| 0.6.2 | Added eight appearance systems, live hover previews and selectable icon packs. |
| 0.6.1 | Introduced the Studio Project Hub, maximized startup and a new opening animation. |
| 0.6.0 | Added 100 motion titles, chunked NVIDIA encoding and an interactive workflow guide. |
| 0.5.1 | Extended timeline zoom for long projects and improved Fit and ruler spacing. |
| 0.5.0 | Added live hover previews, full-resolution WebGL LUTs, LUT thumbnails, adjustment layers, five video effects, beat detection and pack folders. |
| 0.4.0 | Added frame-level zoom, automatic scrolling, clip dissolves and waveform sync. Improved blade cuts and fixed silent playback when starting mid-timeline. |
| 0.3.3 | Improved trim and blade precision, panel spacing and light-theme contrast. Added NVIDIA Frame Generation targets up to 240 fps on supported systems. |
| 0.3.2 | Introduced the shared workspace, Save As, recent projects and autosave. |
| 0.3.1 | Improved transparent WebM overlays, stacking, split-screen alignment, LUT targeting and keyframes after cuts. Added custom font selection. |
| 0.3.0 | Added .cube LUTs, overlay blend modes, local effects packs, transitions and split-screen editing. |
| 0.2.1 | Added automatic discovery of available Groq translation models. |
| 0.2.0 | Added keyframes, color matching, duration controls, audio fitting, subtitle translation and slip and slide edits. |
| 0.1.3 | Combined neural remastering and RTX Video Super Resolution, displayed input resolution and added checks for original-source processing. |
| 0.1.2 | Reduced GPU memory pressure for high-resolution remastering and improved error messages. |
| 0.1.1 | Added Studio Sharp upscaling and separate installation or local import of the optional RTX NGX engine. |
| 0.1.0 | Introduced the 60 fps timeline, word-synced captions, color and EQ controls, NVIDIA upscaling and four themes. |
