# ShutDaCut changelog

This history lists development changes and Windows releases, newest first. A build can appear here before it is published. See [GitHub Releases](https://github.com/theshubzworld/ShutDaCut/releases) for available downloads.

## 0.9.1 — Track Matte & AI Smart Mask Hardening (GPU Parity, Offline Safety & SAM 3.1 Runtime)

- **Native D3D11 GPU & Canvas Track Matte Parity (`shutdacut_gpu_render.cpp`, `compositor.ts`, `exporter.ts`):** Aligned track matte UV sampling with cropped viewports and vertically flipped face-biased frames, updated `shutdacut-gpu-render.exe`, and added FFmpeg `geq` expression evaluation for keyframeable animated shape masks (`maskX`, `maskY`, `maskWidth`, `maskHeight`, `maskRotation`).
- **Missing Matte Export Safety & Offset Preservation (`exportSafety.ts`, `main.ts`, `speedCurves.ts`, `mcpHandler.ts`):** Blocked exports when an active track matte file is missing/offline (instead of silently rendering black), protected matte files from being overwritten as export destinations, preserved `matteOffsetMs` across blade splits and speed-ramp slicing, and cleared stale `matteMediaUrl` values when relinking via MCP.
- **AI Smart Mask Reliability & Local ComfyUI SAM 3.1 Tracking (`smartMask.ts`, `smart_mask_worker.py`, `InspectorPanel.tsx`, `PreviewStage.tsx`, `editorStore.ts`):** Fixed `SAM 2.1 Tiny` tensor handling and worker tracking with anchor frames and speed-curve timing, added direct local ComfyUI Python runtime detection for `SAM 3.1` text-prompt tracking (no running server required), guarded async mask previews/tracking against stale clip switches, and added regression suites (`scripts/editor-regression.test.mjs`, `scripts/test_smart_mask.py`).

## 0.9.0 — Universal Track Matte, Keyframeable Shape Masks & ONNX DirectML AI Smart Mask (Zero-Fallback D3D11 GPU)

- **Native Direct3D 11 GPU Track Matte (`shutdacut_gpu_render.cpp`, `compositor.ts`, `exporter.ts`, `InspectorPanel.tsx`):** Attach any grayscale/alpha mask video (`.mp4`/`.mov`/`.webm`) or `.png` to a `V2` clip via **Mask → AI Matte → Import Matte…** to cleanly composite AI-edited clothing/objects over crisp original `V1` footage — keeping real faces, backgrounds, and zero watermarks untouched. Runs **100% natively in D3D11 HLSL (`t7`/`t8`)** with a 9-tap GPU soft feather kernel, live **Expand/Choke (`-100%..+100%`)**, **Matte Sync Offset**, **Invert**, **Ruby-Lith Mask Overlay**, and **Onion-Skin / Difference V2-over-V1 Alignment** preview.
- **Built-In 1-Click `AI Smart Mask` (`electron/smartMask.ts`, `native/smart_mask_worker.py`, `PreviewStage.tsx`):** Zero-ComfyUI local ONNX DirectML/CUDA/CPU masking with on-demand downloads (keeps the installer compact):
  - **Click Object (`SAM 2.1 Hiera Tiny FP16 ONNX`, `74 MB`, Apache 2.0):** Premiere-style left-click `+ Include` / right-click `− Exclude` pins directly on the Cinema Monitor with instant single-frame Ruby-Lith preview and optical-flow-guided `12 fps` tracking.
  - **Auto Subject (`BEN2 FP16 ONNX`, `209 MB`, MIT):** 1-click zero-prompt foreground subject cutout with soft 8-bit hair/veil alpha for Text-Behind-Person and background replacement.
  - **Text Prompt (`SAM 3.1 Multiplex FP16`):** Auto-detects existing local `sam3.1_multiplex_fp16.safetensors` checkpoints.
- **Keyframeable Feathered Shape Masks (`shared/keyframes.ts`, `editorStore.ts`, `shutdacut_gpu_render.cpp`, `mcp/server.ts`):** Added keyframe animation tracks (`maskX`, `maskY`, `maskWidth`, `maskHeight`, `maskRotation`) across `Circle`, `Rectangle`, and `Linear` masks with full Preview, Native GPU, and **56-tool MCP** (`generate_smart_mask`, `edit_clip`, `set_keyframes`) parity.

## 0.8.40 — Subtractive 35mm Film Color Density (Native D3D11 GPU, 60fps Preview & MCP)

- **Subtractive Film Color Density (`Inspector → Color`, `compositor.ts`, `shutdacut_gpu_render.cpp`, `exporter.ts`, `mcp/server.ts`):** Added **Color Density** (`-50` to `+100`) right below Saturation in **Basic Correction** and MCP `apply_color_and_fx`. Unlike digital saturation (which makes colors bright/neon), positive Color Density deepens high-chroma hues like real Kodak 2383 / Dehancer cinema print dye while leaving neutral whites, grays, and skin highlights clean; negative values create airy Fuji/Portra pastel lifts. Runs natively in D3D11 HLSL (`fxParams4.w`) on both individual clips and Adjustment Layers with zero Vulkan fallback, 60fps multiply/lift GPU preview, and 1:1 alpha-safe FFmpeg fallback parity.

## 0.8.39 — Windows Start Menu App Icon Fix (NSIS Shortcut Overflow)

- **Fixed Blank Windows 11 Start Menu App Icon (`package.json`, `editor-regression.test.mjs`):** Shortened `package.json`'s `description` (`304` → `118` plain-ASCII characters, safely below Windows' 260-character `IShellLink` / `MAX_PATH` `INFOTIP` limit) so NSIS `CreateShortCut` no longer overflows and corrupts the Start Menu `.lnk` `IconLocation` field (`?????????????e,0`), and added a permanent regression guard (`<= 200` ASCII chars) so future builds can never regress it.

## 0.8.38 — Live Video Scopes & Zebras, 3 New Native GPU Shaders, Zero-Fallback Speed Ramps & 55-Tool MCP Mastering Suite

- **Live Video Scopes, Clipping Zebras & 1-Click Auto-Balance Exposure (`videoScopes.ts`, `PreviewStage.tsx`, `InspectorPanel.tsx`):** Added real-time toggleable **Luma / RGB Histogram Scopes** (`Mean`, `P5`, `P95`, `Clip%`, `Crush%`) and non-destructive **Clipping Zebras** (`>95%` red highlights, `<4%` cyan crushed blacks) directly on the Cinema Monitor bezel, plus a 1-click **Auto-Balance Exposure** button in the Color tab that automatically protects against contrast stacking under an active Master LUT.
- **3 New Native D3D11 Hardware GPU Shaders (`shutdacut_gpu_render.cpp`, `compositor.ts`, `exporter.ts`, `EffectsLibrary.tsx`, `InspectorPanel.tsx`):** Added **Ruby Film Halation** (thresholded `>0.82` specular red-orange bleed with zero sky/skin haze), **Glass Prism Edge Refraction** (sharp center with optical edge RGB dispersion & ghosting), and **Anamorphic Streak Flares** (warm champagne horizontal optical streaks) with 1:1 Live Preview, Native D3D11 HLSL GPU, and FFmpeg fallback parity.
- **Zero-Fallback Native GPU Windowed & Custom Speed Ramps (`shutdacut_gpu_render.cpp`, `exporter.ts`):** Added `CLIP_CURVEWIN` and `CLIP_CURVEPTS` support inside `shutdacut-gpu-render.exe` so partial `curveWindow` intervals and `custom` speed ramps stay **100% on Native Direct3D 11 Hardware GPU** instead of falling back to Vulkan/FFmpeg.
- **1-Click Wedding Photo Freeze Snap (`editorStore.ts`, `TimelineDock.tsx`, `mcp/server.ts`):** Right-click any video/image clip (or call MCP `add_photo_snap`) to apply a crisp `dip_white` flash + `ken_burns_in` motion + optional white photo frame + synchronized `Camera Shutter Flash` SFX in one atomic Undo step.
- **Act-Scoped Music-Locked Ripple & Mashup Song-Boundary Detector (`beatDetect.ts`, `editorStore.ts`, `TimelineDock.tsx`, `mcp/server.ts`):** Added `autoTrimActMusic` and `preserveDownstreamMarkers` to `ripple_delete_range` (plus **Ripple Delete (Auto-Trim Act Music)** in the right-click menu), a local FFmpeg **Song-Boundary / Energy-Dip Detector** for long mashup MP3s, and 3 new MCP tools (`analyze_clip_exposure`, `preview_audio_segment`, `add_photo_snap` — **55 tools total**) alongside Mastering QC v5 `contrastStackingWarnings` and `hotGlowWarnings` in `audit_timeline_health`.
- **Resilient Atomic Project Saves & `mediaUrl` Auto-Hydration (`workspace.ts`, `editorStore.ts`):** Added exponential retry backoff (`150/350/700/1200ms`) + copy fallback on Windows `EBUSY`/`EPERM`/`EACCES` rename locks in `saveProjectAtomic`, and automatic `mediaUrl`/`previewUrl` hydration from `filePath` when loading `.sdcproj` files.

## 0.8.37 — Flagship Project Hub Redesign & Auto-Saved Graded Hero Posters

- **Spacious 4–5 Column Project Hub (`ProjectHub.tsx`):** Upgraded card sizing (`300px` min-width, up to `264px` height, `16px` gap) to eliminate cramped 8-column title truncation and empty bottom-half void; moved `Files & Exports` to a crisp metadata-row pill so project names get full width; combined aspect + fps into a single frosted glass badge; and applied upper-bias face-aware thumbnail framing (`object-[50%_20%]`) so portrait/close-up thumbnails never chop faces.
- **Unified Visual Hierarchy (`ProjectHub.tsx`):** Tightened the *Start a New Cut* aspect-ratio selector into compact horizontal format pills, unified `+ Create Project` with the active theme's primary accent, aligned *Browse Recovery* with the studio panel surface, and toned down the footer *Support ShutDaCut* button into a refined glass pill.
- **Auto-Saved Live Graded Hero Posters (`posterCapture.ts`, `PreviewStage.tsx`, `editorStore.ts`):** Every project save now automatically captures a compact `480×270` JPEG poster frame directly from the live graded Cinema Monitor (`posterDataUrl`, rejecting blank/black frames) so Project Hub cards display your actual graded edit rather than raw `0.0s` source frames.

## 0.8.36 — Manual Timeline Stretching for Transcribed Lyrics & Captions

- **Unlocked Left/Right Edge Stretching on Word-Timed Lyrics (`captionTiming.ts`):** Dragging the left or right edge of a transcribed/word-timed lyric or caption clip on the timeline now freely extends how early it appears or how long it stays on screen (ideal for held vocal notes and reverb tails), while preserving exact word-level highlight timestamps, SRT export timings, inward word-trimming, blade splits, and full Undo/Redo.

## 0.8.35 — Post-Audit Edge-Case Hardening

- **Audit Fixes (`exporter.ts`, `editorStore.ts`, `batchEdits.ts`, `mcpHandler.ts`):** Guarded `layerClips` collection in `writeNativeGpuManifest` against asset-less clips so mid-stack Adjustment Layer `afterClipCount` Z-order stays strictly locked to `clipIdx`; preserved speed-ramp curve slicing (`sliceRamp`) on `<50ms` edge-stub branches in `rippleDeleteRange`; blocked accidental `assetId` swap on `backdrop` clips; and aligned `audit_timeline_health.hardwareGpuCheck` 1:1 with `getNativeGpuFallbackReason` (covering Adjustment Layer opacity keyframes, spatial transforms, and styled non-template captions).

## 0.8.34 — Zero-Fallback Native Hardware GPU (Mid-Stack LUTs, GPU Smooth Slow-Mo & Standalone Fades) + 52-Tool MCP Mastering Suite

- **Eliminated 3 Major Hardware GPU → Vulkan/FFmpeg Fallbacks (`shutdacut_gpu_render.cpp`, `electron/exporter.ts`):**
  - **Mid-Stack Z-Order Adjustment Layers:** `shutdacut-gpu-render.exe` now applies each Adjustment Layer at its exact track Z-order boundary (`afterClipCount`), allowing logos, watermarks, PiP, and B-roll stacked *above* a Master LUT to stay 100% on Native Direct3D 11 Hardware GPU instead of falling back to Vulkan/FFmpeg.
  - **GPU Temporal Frame-Blended `smoothSlowMo`:** Added VRAM-resident previous-frame blending (`prevGpuNv12` + HLSL `slowMoParams`) directly inside `shutdacut-gpu-render.exe` so `smoothSlowMo: true` slow-motion clips render smoothly at full Hardware GPU speed instead of forcing slow FFmpeg CPU `minterpolate` fallback.
  - **Standalone `fade` / `dissolve` / `film_dissolve` / `dip_black`:** Standalone opening/overlay fades with no adjacent predecessor now fold directly into Hardware GPU `fadeInMs` with 1:1 alpha parity.
- **52-Tool MCP Mastering Suite (`mcp/server.ts`, `mcpHandler.ts`, `editorStore.ts`):**
  - **`ripple_delete_range` (P0):** Premiere-style Sync-Lock Multi-Track Ripple Delete in 1 atomic Undo step — deletes interior clips/markers, shifts downstream clips & markers across synced tracks, trims spanning music/adjustment/overlay layers without breaking crossfades, and splices spanning video/dialogue clips.
  - **`audit_timeline_health` (P1):** One-call Mastering QC & Hardware GPU Readiness tool flagging double-stacked LUTs/looks/FX, invalid/overlong transitions, legacy `4_grid` double-scaling, choppy slow-mo missing `smoothSlowMo`, unmuted camera audio over music, V1 gaps/overlaps, unresolved review flags, and any remaining Hardware GPU blockers.
  - **Clean `videoFx` Key Pruning + `clearVideoFx` + `resetClipFinish` (P1):** Setting any `videoFx` value to `0`/`false`/`null` or passing `clearVideoFx[]` now deletes keys cleanly from `.sdcproj`; `resetClipFinish: true` strips clip-level `look`/`fadedFilm`/`vignette`/`sharpen` in one batch call.
  - **`apply_transition` `type: "none"` Ergonomics (P2):** `durationMs` is now optional and ignored when clearing a transition with `type: "none"`.
  - **Live MCP `notifications/tools/list_changed` (P2):** `mcp/server.ts` tracks ShutDaCut's bridge version and pushes `sendToolListChanged()` automatically after app upgrades.

## 0.8.33 — Cross-Drive Safe Project Archiving (`EXDEV` Fix)

- **Cross-Drive Archive Support (`electron/workspace.ts`):** Added a safe `EXDEV` fallback (`cpSync` + `rmSync`) in `archiveProjectFile` so archiving or restoring projects stored on a different drive (e.g., `E:\` → `C:\Users\...\Projects\_Archive\`) succeeds cleanly instead of throwing `EXDEV: cross-device link not permitted`.

## 0.8.32 — Viewport-Clamped Context Menus & Smart Active-Clip Previews

- **Zero-Crop Right-Click Context Menus (`TimelineDock.tsx`, `MediaPool.tsx`):** Context menus now measure their actual rendered DOM `getBoundingClientRect()` on mount and clamp strictly within the viewport (`8px` safe margin on all 4 edges), preventing bottom-edge clipping on tall clip menus.
- **Smart Project Hub & LUT Library Previews (`electron/workspace.ts`, `EffectsLibrary.tsx`):** Fixed random/black preview cards caused by blindly picking `assets[0]` (e.g. a transparent logo PNG or unused Media Pool clip). Project Hub now prioritizes `posterDataUrl` → first real `track-v1` timeline clip → video assets before overlays; the LUT library now previews directly on the **currently selected visual clip** (or first `track-v1` clip).

## 0.8.31 — Project Hub Archive / Unarchive & Active/Archived Tabs

- **1-Click Project Archiving (`electron/workspace.ts`, `main.ts`, `preload.ts`, `ProjectHub.tsx`):** Added an **Archive / Restore** quick-action button on every project card in **Your Projects** that cleanly moves structured project folders or flat `.sdcproj` files between `Projects/` and `Projects/_Archive/` (preserving recent-project links and active editor paths), paired with an **Active (N) | Archived (M)** switcher right next to the Your Projects header.

## 0.8.30 — Portal Right-Click Context Menus & AI Review Flags (Timeline + Media Pool + MCP)

- **Fixed Clipped Right-Click Clip Menus (`TimelineDock.tsx`, `MediaPool.tsx`):** Rendered both the Timeline clip context menu and a new Media Pool asset context menu through `ReactDOM.createPortal(..., document.body)` at `z-[9999]`, preventing glass/blur themes (`nixtio`, etc.) from clipping `position: fixed` menus inside `overflow-hidden` panels.
- **Color-Coded AI Review Flags & Notes (`types.ts`, `editorStore.ts`, `TimelineDock.tsx`, `MediaPool.tsx`):** Right-click any Timeline clip (video, audio/music, title, overlay, adjustment) or Media Pool asset to flag it for AI review (`Remove`, `Replace`, `AI Edit`, `Note`, `Keep`) with an optional 1-line note — saved inside `.sdcproj`, displayed as crisp colored stripes & badges on the timeline, with a `Flags (N)` toolbar jump/clear button.
- **MCP Flagged-Clip Inspection (`mcp/server.ts`, `mcpHandler.ts`, `batchEdits.ts`):** Added `flaggedOnly` and `flagType` filters to `get_timeline_state` plus `reviewFlag` / `reviewNote` editing & clearing in `edit_clip` and `batch_edit_timeline` for effortless human-to-AI review loops.

## 0.8.29 — Full 50-Tool MCP Schema Compatibility, In-Place Asset Swap & Time-Range Inspection

- **Restored All 50 MCP Tools on Strict Draft-07 Clients (`mcp/server.ts`):** Replaced Zod `z.tuple(...)` (which emitted Draft 2020-12 `prefixItems` and caused strict MCP clients to silently drop 6 core tools: `edit_clip`, `batch_edit_timeline`, `preview_timeline_edits`, `add_clip_to_timeline`, `batch_add_clips`, and `create_custom_lut`) with standard `z.array(z.number()).min(N).max(N)` schemas — verified 50/50 tools registered with zero Draft-2020 schema keys.
- **In-Place Clip Asset Replacement (`mcp/server.ts`, `mcpHandler.ts`, `batchEdits.ts`):** Added `assetId` support to `edit_clip`, `batch_edit_timeline`, and `preview_timeline_edits` to swap a clip's media asset in place while preserving timeline slot, color grade, transitions, speed, and transforms (with media-kind validation, `sourceDurationMs` sync, and safe `sourceStartMs` clamping).
- **Time-Range Filtering for `get_timeline_state` (`mcp/server.ts`, `mcpHandler.ts`):** Added optional `startMs` / `endMs` overlap filters so agents can inspect targeted sections of large multi-hundred-clip timelines without payload bloat.

## 0.8.28 — 16 Procedural Animated Music Themes (+8 New Studio Animations & Mood Filter Pills)

- **8 New Procedural Animated Music Backdrops (`8 → 16` in `musicThemes.ts`, `musicBackdropRenderer.ts`, `EffectsLibrary.tsx`, `InspectorPanel.tsx`):** Added **Cassette Deck** (retro spinning dual-spool cassette tape with VU meter & optional cover-art backdrop), **Soundwave Bars** (symmetrical floating audio-reactive equalizer with reflection floor), **Firefly Night** (moonlit twilight shafts with drifting glowing fireflies), **Prism Tunnel** (infinite 3D neon hexagonal rings pulsing on bass hits), **Sakura Drift** (tumbling pastel petals & sunlit dusk haze), **Stage Beams** (volumetric sweeping concert spotlights & stage haze), **Pulse Ripples** (minimalist concentric sonar/heartbeat water ripples), and **Sacred Mandala** (rotating golden lotus mandala halo with rising diya embers) — each with 4 palettes, live hover preview, audio reactivity, and 100% Hardware GPU export.
- **Mood Category Filter Pills (`Effects → Themes`):** Added instant filter tabs (`All (16) | Visualizer | Romantic | Lo-Fi | Stage | Devotional`) plus a scrollable quick-pick strip in **Captions & Lyrics**.

## 0.8.27 — Hardware GPU First (Eliminated Unnecessary Vulkan Fallbacks & 15× Faster Music Theme Prep)

- **Restored Hardware GPU Fast Path (`exporter.ts`):** Unblocked all 7 features already natively rendered by `shutdacut-gpu-render.exe` in HLSL/Direct2D — **`fadedFilm`** (now with matching lifted shadows in `mapColorToNative`), **`borderRadius`**, **`chromaKey`/`lumaKey`**, **`linear` masks**, **`dip_black`/`dip_white` transitions**, and **caption `fadeIn/fadeOut` & `bgColor` pills** (including default `minimal` and `karaoke` presets). Added explicit fallback-reason telemetry so if a rare FFmpeg-only filter ever triggers a fallback, the exact cause is logged immediately.
- **10×–25× Faster Music Theme & Lyric Export + 100% Hardware GPU (`titleExporter.ts`, `titleOverlayEncoder.ts`, `editorStore.ts`):** Baked ambient Music Backdrops at crisp GPU-upscaled resolution (`720px` ambient / `1080px` vector, `24fps` audio-reactive) with live `%` telemetry ticks; expanded non-reactive 8-second loops via instant zero-reencode `-stream_loop -1 -c copy` remuxing (`< 0.1s`, `loop: false`) so looped Music Themes stay 100% on Native Hardware GPU; added word-boundary hold coalescing for all 6 rich Music Lyric styles (~25× fewer IPC frames); and enabled Inspector opacity/transform edits on `backdrop` clips.

## 0.8.26 — 1-Click Animated Music Themes (8 Procedural Backdrops + 6 Music Lyric Styles)

- **1-Click Animated Music Backdrops (`musicThemes.ts`, `musicBackdropRenderer.ts`, `EffectsLibrary.tsx`, `ScriptPanel.tsx`, `InspectorPanel.tsx`):** Added a new **Themes** tab in Effects Library (plus a quick 1-click strip inside **Captions & Lyrics**) with **8 procedural animated backgrounds** — *Apple Aurora*, *Spotify Vinyl* (blurred album art + spinning record), *Golden Bokeh*, *Bass Halo* (64-bar audio-reactive spectrum ring), *Rainy Night*, *Synthwave Grid*, *Deep Nebula*, and *Silk Waves*. Hovering live-previews both the backdrop and paired lyric style on the Cinema Monitor; 1 click fits the backdrop to the full song on `V1` (or swaps themes in-place) with customizable color palettes, 3-color pickers, motion speed, intensity, **Audio Reactive (Bass Pulse)**, **Dim for Lyrics**, and cover-art selection.
- **6 New Music Lyric Styles & 1:1 Export Parity (`compositor.ts`, `captionHighlight.ts`, `titleExporter.ts`, `titleOverlayEncoder.ts`, `exporter.ts`):** Added **Apple Live** (dimmed upcoming words that glow bright + lift as sung), **Active Pill** (glowing pill highlight behind the active word), **Poetry Serif** (wide-tracked warm cinema serif with soft bloom), **Glass Card** (frosted translucent dark pill card), **Word Reveal** (words appear one-by-one on vocal cue), and **Beat Pop** (punchy uppercase neon pop). Rich music lyric styles rasterize via Canvas2D (`.sdctitle` / `.mkv`) for 100% pixel-identical Hindi/Devanagari & Hinglish export, and animated backdrops bake as fast seamless-loop or audio-reactive H.264 `.mp4` streams with full GPU/FFmpeg compositing support.

## 0.8.25 — Full Codebase Feature Audit & Parity Overhaul (Audio Sync, Color/FX, Split-Screen, Transitions, Captions & Stability)

- **Stability, Shortcuts, Media Pool & Project Safety (`App.tsx`, `editorStore.ts`, `MediaPool.tsx`, `batchImport.ts`, `workspace.ts`, `main.ts`, `ExportModal.tsx`, `ProjectFilesDialog.tsx`, `ProjectHub.tsx`, `TopBar.tsx`, `CommandPalette.tsx`):** Removed blocked `window.confirm()` on `beforeunload`, unblocked shortcuts from sliders/checkboxes/`<select>` dropdowns & added modal/export hotkey guards, guarded `batchImport` against project switches/unmounts, made Offline Relink clickable & updated relinked durations, fixed `fps`/`masterAudio`/`setAspectRatio` undo history, cleared clipboard & loop state across project switches, fixed deleted/locked-track drops & `pasteClipsAtPlayhead`, added audio-only export playback cards, `.flac`/`.opus`/`.gif` media picker filters, 44.1 kHz AAC options, and honest error toasts.
- **Audio Sync, Voice FX, Stem Split, Silence, Ducking & Beats (`exporter.ts`, `stemSplitter.ts`, `mediaProbe.ts`, `PreviewStage.tsx`, `AudioMeter.tsx`, `audioMix.ts`, `DialogueAudition.tsx`, `InspectorPanel.tsx`, `editorStore.ts`):** Normalized sample rate before `asetrate` in varispeed (`pitchLock=false`) and `deep`/`chipmunk` Voice FX (eliminating 8.8%–300% A/V desync), compensated 1200-sample `afftdn` latency in Stem Splitter, fixed opening silence detection on AAC/MP4, mapped per-track `duckAmountDb` to FFmpeg `sidechaincompress`, moved Master Gain after `loudnorm`, fixed Robot Voice FX preview filter gain, fixed AudioMeter clip LED reset & LUFS badge, and added track-lock & keyframe/fade/transition clamping to Stem Split, Extract Audio, Silence Cut, Auto-Fit, and Beat-Cut.
- **Color Wheels, Masks, Chroma Key, LUTs & Video FX Parity (`ColorScopesPanel.tsx`, `types.ts`, `InspectorPanel.tsx`, `PreviewStage.tsx`, `compositor.ts`, `exporter.ts`):** Fixed inverted Green/Blue & Yellow/Magenta axes on all 3 Color Wheels, reset color wheels & stale LUT/FX when resetting or applying Saved Looks, fixed alpha-destroying FFmpeg `alphamerge` via alpha-multiply masking, moved Chroma/Luma Key (`lumakey`) before color/LUT grading while preserving alpha (`gbrap`), fixed `soft-light` neutral gray canvas & double-applied blend opacity, time-gated `mosaic`/`oldFilm`, added `impactShake`/`whipBlur` export parity, fixed `feather=0` & `gradientOpacity`, and routed unsupported LUT/mask/blend/chroma cases cleanly to FFmpeg.
- **Split-Screen, Smart Reframe, Transitions, Keyframes, AI Upscale & Captions (`editorStore.ts`, `InspectorPanel.tsx`, `ScriptPanel.tsx`, `compositor.ts`, `exporter.ts`):** Fixed `4_grid`/`3_grid` Native GPU double-scaling (`scale: 1`), cleared stale `boxScaleX/Y` on Smart Reframe, exposed all 6 hidden transitions in Inspector, cleared stale AI Upscale targets on clip switch & gated `vsrHdr`, fixed Motion Title reset `anchorX` & safe 3×3 caption anchors, kept empty caption rows mounted while editing, parsed CSS `rgba()` dark boxes in ASS export (fixing white-on-white `minimal` captions), prevented karaoke per-word fade flicker, added FFmpeg `borderRadius`/`pop_in`/`zoom_out`/`beat_pulse`/`pendulum` overscale & Smart Reframe aspect-ratio fast-path guards.

## 0.8.24 — Exact Duration Overhaul (Trim/Loop vs Retime Speed, Multi-Clip Ripple & Auto-Looping Stickers)

- **Exact Duration Engine Fixes (`editorStore.ts`):** Fixed multi-select same-track duration edits so consecutive selected clips shift cleanly with Ripple ON and stop before overlapping each other with Ripple OFF; stopped pushing empty undo snapshots when a duration is clamped; clamped fades, transitions, and speed-curve ramps (`sliceRamp`) when shortening clips; clamped over-extended durations back to real media length when disabling Seamless Loop; and auto-enabled Seamless Loop on short animated `.webm`/`.gif` stickers dragged from the Media Pool.
- **Trim/Loop vs Retime Speed & Audio Looping (`InspectorPanel.tsx`, `PreviewStage.tsx`, `exporter.ts`, `TimelineDock.tsx`):** Added Premiere-style **Trim / Loop | Retime Speed** mode in Exact Duration, live `max X.XXs` / `LOOP` badges, 1-click **Fit to Full Timeline**, `onBlur` & exact preset sync (no stale input or false preset highlights), 10-hour max input support, and full **Seamless Loop** support for audio clips across live preview and FFmpeg export.

## 0.8.23 — Premiere-Style Adjustment Layers, Collision-Safe Timeline Dragging, Seamless Sticker Looping & Effects Drag-and-Drop

- **Collision-Safe Timeline Editing (`editorStore.ts`, `TimelineDock.tsx`):** Fixed the disappearing-sticker bug when dragging a sticker or clip onto an occupied Adjustment Layer lane—drops now perform clean Premiere-style overwrite/carve (splitting underlying clips cleanly around dropped bounds instead of teleporting off-screen). Enabled vertical track moving & auto-track spawning for Adjustment Layers, exact cursor-timestamp drops from Media Pool & Explorer, neighbor-safe edge trimming & duplication, and honest clamping/transition toasts.
- **Premiere-Style Adjustment Layers & 1:1 Export Parity (`compositor.ts`, `exporter.ts`, `InspectorPanel.tsx`):** Adjustment Layers now support live and exported **Global Transform** (`Scale`, `Pos X/Y`, `Rotation`, `Flip`, `Crop`), **Blend Modes** (including new **Soft Light** film halation alongside `Screen`, `Overlay`, `Multiply`, `Add`, `Lighten`), **Opacity & Opacity Keyframes**, **Fade In/Out**, and **Feathered Masks** with strict track Z-order isolation between preview and export (auto-routing to FFmpeg whenever GPU Pass 2 cannot match Z-order/blends/masks/loops) plus active timeline clip badges (`LUT`, `FX`, `BLEND`, `%`, `LOOP`).
- **Inspector, Context Menu, Canvas Keyframes & Drag-and-Drop Effects (`InspectorPanel.tsx`, `PreviewStage.tsx`, `EffectsLibrary.tsx`, `effectsPack.ts`, `PasteAttributesModal.tsx`):** Fixed dead Adjustment Layer transform/opacity sliders and broken on-canvas dragging/scaling when keyframes are active; exposed **Fade In / Fade Out** for all clip types (including images, PNG stickers, adjustment layers, and text + text corner fade handles); added **Seamless Loop** for short animated `.webm`/`.gif`/`.mp4` stickers & overlays, `.gif`/`.webp` local asset pack support, direct **Drag-and-Drop** from Effects Library onto timeline clips & tracks, smart Inspector tab switching, context-aware Paste Attributes, and upgraded right-click clip menu (`Rename`, `Track Up/Down`, `Seamless Loop`, `Fit to Timeline`, `Reset Motion/Color`, `Ripple Delete`).

## 0.8.22 — Audio-Only / Music Export (MP3, WAV 16/24-bit, FLAC, Opus, M4A)

- **Audio-Only Export Mode (`ExportModal.tsx`, `exporter.ts`, `exportSafety.ts`):** Added a **Video (MP4) | Audio Only (Music)** output mode switcher to Export Studio (automatically defaulting to Audio Only on audio-only timelines) with six music/podcast export formats: **MP3** (`libmp3lame` + ID3v2.3), **WAV 16-bit** (`pcm_s16le`), **WAV 24-bit** (`pcm_s24le`), **FLAC** (lossless), **Opus** (`libopus` 48 kHz), and **M4A** (`aac` with `+faststart`).
- **Fast Multi-Track Audio Mastering & Real Size Probe (`exporter.ts`, `main.ts`, `preload.ts`):** Audio-only exports skip all video/GPU rendering while preserving the complete timeline audio mix (fades, `qsin` equal-power crossfades, speed/pitch-lock, EQ, compressor, ducking, denoise, LUFS, true-peak limiter), show format-specific Save dialogs and real measured output size via debounced FFmpeg sample encodes, and support collision-safe unique naming across all extensions.

## 0.8.21 — Redesigned Captions & Lyrics Panel, SRT/LRC Import & Timing Nudge

- **Unified Captions & Lyrics Workspace (`ScriptPanel.tsx`, `TopBar.tsx`, `TimelineDock.tsx`):** Renamed the top-bar `Script` tab to **Captions & Lyrics**, removed the redundant `Cut Words` and `Captions` inner tabs, moved provider/model/API-key settings into a compact `⚙` drawer, auto-collapses the AI generator once lines exist, auto-selects **Song Lyrics** for audio clips vs **Subtitles** for video clips, and added a right-click **Generate Song Lyrics / Subtitles…** entry on timeline clips.
- **Practical Lyrics & Subtitle Tools (`editorStore.ts`, `subtitleImport.ts`):** Added `.SRT` and synced `.LRC` import (supporting `[offset:]` and multi-timestamp lines), optional **Paste Known Lyrics** box in Song Lyrics mode, a 1-click in-place **Style All** strip (`Minimal | Bold | Karaoke | Neon | Cinema`) + **Select All**, global **Timing Nudge (`±50ms`, Shift+Click `±200ms`)**, per-line **Merge with Next**, and **+ Add Line at Playhead**.

## 0.8.20 — Vocal-First Hindi/Song Lyrics Pipeline & Acoustic Onset Sync

- **Vocal-Focused Pass 1 & Valley Chunking (`lyricAlign.ts`, `groqWhisper.ts`):** Runs latency-compensated FFmpeg `dialoguenhance` center-vocal isolation (`-33 ms` offset correction) on Pass 1 for Song Lyrics, trims dead-quiet instrumental intros/outros, and splits tracks longer than 29.5s at quiet acoustic valleys so Whisper never slices mid-line or carries intro hallucinations into verses.
- **Auto Embedded Lyrics & Script Language Detection:** Automatically reads embedded ID3/MP4 `lyrics` tags (stripping section headers and humming lines, proportionally trimmed for cut clips) as Whisper prompt hints and detects Hindi/Punjabi/Urdu when `Auto Lang` is selected.
- **Acoustic Vocal-Onset Refinement & Echo Filtering:** Trims leading and trailing instrumental pauses absorbed into stretched words using a 20 ms vocal-energy envelope, drops zero-duration chunk-edge prompt echoes and low-confidence repeating loops, removes the redundant 28s recheck UI toggle, and skips English speech filler tagging on lyrics.

## 0.8.19 — Lyric Hallucination Cleanup & Targeted Groq Re-Check

- **Lyric Cleanup & Review (`lyricReview.ts`):** Strips common Whisper hallucinated credits and music tags across multi-token phrases, caps words stretched across instrumentals to 6 seconds, and adds an optional bounded Groq re-check (up to 28 extra seconds per suspect section, enabled by default for Song Lyrics).
- **Language Fallback & MCP Support:** Falls back to safe Hindi filename hints only when auto-detection fails (never overriding explicit language choices), exposes `reviewLyrics` in `transcribe_and_caption`, and surfaces suspect-section review options in the Script panel.

## 0.8.18 — Exact Caption Word Timing, Linked Lyric Edits & Preview/Export Highlight Parity

- **Linked Caption & Lyric Timing (`captionTiming.ts`):** Moving audio/groups, trimming sources, splitting with Blade/playhead, applying speed ramps/slips, editing or translating text, and duplicating/pasting clips now keep cues, transcript words, highlights, and SRT timestamps aligned exactly once while preventing partial edits on locked caption tracks.
- **Preview & Export Highlight Parity (`captionHighlight.ts`):** Unified word-highlight rules across live canvas preview and FFmpeg/x264 exports so Song Lyrics highlights only the active word (even with mid-cue In points), while Karaoke fills progressively through each line with readable accent contrast.
- **Separate Lyric Rows & Command Palette:** Overlapping songs receive separate lyric rows, and the Command Palette re-uses the active caption style instead of forcing `minimal`.

## 0.8.17 — Multi-Clip Transcription, Song Lyrics Filtering & Groq/Local Workflow Updates

- **Multi-Clip Selection Transcription (`transcription.ts`):** Freeze selected audio/video clips at click time, transcribe each clip's active range separately, reject stale updates if a clip changes or relinks mid-run, and apply all valid results in one undoable batch while preserving prior captions on failed clips.
- **Song Lyrics Mode (`groqWhisper.ts`):** Default Song Lyrics mode to `whisper-large-v3` (and speech to `whisper-large-v3-turbo`), filter likely non-vocal sections, estimate word timings when only segment timestamps are returned, and deduplicate simultaneous matching lines.
- **Script Panel, Help & MCP Parity:** Open Script panel with Groq Cloud selected (with clip count, total source duration, and explicit Local-only option), keep MCP `transcribe_and_caption` defaulting to local Whisper while supporting multi-clip selection and automatic mode-based model selection, and update in-app help and README guidance.

## 0.8.16 — Full-Length Audio Sync Worker, Beat/Ramp Improvements & Smoother Preview Timing

- **Full-Length Audio Waveform Sync (`audioSyncWorker.ts`):** Moved audio sync decoding and FFT cross-correlation into a dedicated Node worker thread (`audioSyncWorker.cjs`) with serialized queuing and idle timeouts, removing the 90-second clip cap so late and short song extensions align accurately across full tracks (including speed/pitch-lock handling and stricter overlap verification).
- **Group-Safe Sync Placement (`syncPlacement.ts`):** Moves linked clip groups, caption sources, transcript words, and beat markers together as one unit and rejects conflicting offsets before modifying the timeline.
- **Beat Detection & Audio Crossfades:** Reads beyond three minutes while respecting trims and speed ramps, preserves chapter markers on beat refresh, improves crossfade validation and solo handling, and switches export audio crossfades to `qsin` equal-power curves.
- **Preview Audio Timing (`previewTiming.ts`):** Keeps multi-track preview audio continuous across slow canvas frames and bounds decoder startup/correction seeks so long MP3 tracks reach playback smoothly.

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
