import { hasAnyKeyframes } from '../../shared/keyframes';
import { getMusicTheme, isRichLyricPreset, sampleTimelineAudioEnergy } from '../../shared/musicThemes';
import { BUNDLED_TITLE_FONTS, getTitleTemplate } from '../../shared/titles';
import type { ExportConfig, ProjectPayload, TimelineClip } from '../../shared/types';
import { drawTextClip } from './compositor';
import { ensureCustomFontLoaded } from './fontLoader';
import { drawMusicBackdrop } from './musicBackdropRenderer';
import { drawTitleClip } from './titleRenderer';

async function loadCoverImageForExport(url?: string): Promise<HTMLImageElement | null> {
  if (!url) return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

interface TightCropResult {
  x: number;
  y: number;
  w: number;
  h: number;
  rgba: Uint8Array;
}

/**
 * Finds the tight non-transparent bounding box of a Canvas2D RGBA frame and copies only
 * the occupied sub-rectangle (typically 5–15% of a 4K canvas -> 10x less IPC traffic & RAM).
 */
function extractTightAlphaCrop(imgData: ImageData, width: number, height: number): TightCropResult {
  const raw = imgData.data;
  const u32 = new Uint32Array(raw.buffer, raw.byteOffset, width * height);

  let minY = height;
  let maxY = -1;

  // Find top-most non-transparent row
  outerTop: for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      if ((u32[rowOff + x] & 0xff000000) !== 0) {
        minY = y;
        break outerTop;
      }
    }
  }

  if (minY >= height) {
    return { x: 0, y: 0, w: 0, h: 0, rgba: new Uint8Array(0) };
  }

  // Find bottom-most non-transparent row
  outerBot: for (let y = height - 1; y >= minY; y--) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      if ((u32[rowOff + x] & 0xff000000) !== 0) {
        maxY = y;
        break outerBot;
      }
    }
  }

  // Find left-most and right-most non-transparent columns (only inspects outside current [minX..maxX])
  let minX = width - 1;
  let maxX = 0;
  for (let y = minY; y <= maxY; y++) {
    const rowOff = y * width;
    for (let x = 0; x < minX; x++) {
      if ((u32[rowOff + x] & 0xff000000) !== 0) {
        minX = x;
        break;
      }
    }
    for (let x = width - 1; x > maxX; x--) {
      if ((u32[rowOff + x] & 0xff000000) !== 0) {
        maxX = x;
        break;
      }
    }
    if (minX === 0 && maxX === width - 1) break;
  }

  const cropW = maxX - minX + 1;
  const cropH = maxY - minY + 1;
  if (cropW <= 0 || cropH <= 0) {
    return { x: 0, y: 0, w: 0, h: 0, rgba: new Uint8Array(0) };
  }

  if (minX === 0 && minY === 0 && cropW === width && cropH === height) {
    return {
      x: 0,
      y: 0,
      w: width,
      h: height,
      rgba: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
    };
  }

  const out = new Uint8Array(cropW * cropH * 4);
  const srcStride = width * 4;
  const dstStride = cropW * 4;
  const srcBaseX = minX * 4;
  for (let r = 0; r < cropH; r++) {
    const srcStart = (minY + r) * srcStride + srcBaseX;
    out.set(raw.subarray(srcStart, srcStart + dstStride), r * dstStride);
  }
  return { x: minX, y: minY, w: cropW, h: cropH, rgba: out };
}

/**
 * Rasterizes all active Motion Graphic Title clips at full export resolution using the exact same
 * Canvas2D engine as live preview.
 * - On Native D3D11 Hardware GPU exports: streams tight-cropped, hold-indexed lossless `.sdctitle`
 *   packs directly to disk with zero FFmpeg overhead (~10x faster, ~50x smaller temp files, zero
 *   runtime FFmpeg overlay pipes!).
 * - On FFmpeg fallback exports: streams lossless utvideo `.mkv` overlays with single-IPC hold repeat.
 */
export async function renderTitleOverlaysForExport(
  payload: ProjectPayload,
  cfg: ExportConfig,
  onStatus: (message: string, percent: number) => void,
  cancelled: () => boolean = () => false
): Promise<{
  titleOverlayPaths: Record<string, string>;
  backdropMediaPaths: NonNullable<ExportConfig['backdropMediaPaths']>;
  createdFiles: string[];
}> {
  const bridge = window.shutdacut;
  const trackMap = new Map(payload.tracks.map((t) => [t.id, t]));
  const totalDurMs = Math.max(500, ...payload.clips.map((c) => c.timelineStartMs + c.durationMs));
  const rangeStartMs = cfg.useInOutRange && payload.inPointMs !== null ? Math.max(0, payload.inPointMs) : 0;
  const rangeEndMs =
    cfg.useInOutRange && payload.outPointMs !== null && payload.outPointMs > (payload.inPointMs ?? 0)
      ? Math.min(totalDurMs, payload.outPointMs)
      : totalDurMs;

  const backdropClips: TimelineClip[] = payload.clips.filter((c) => {
    if (c.disabled || c.kind !== 'backdrop' || !c.backdrop) return false;
    const trk = trackMap.get(c.trackId);
    if (!trk || trk.hidden) return false;
    return c.timelineStartMs < rangeEndMs && c.timelineStartMs + c.durationMs > rangeStartMs;
  });

  const titleClips: TimelineClip[] = payload.clips.filter((c) => {
    if (c.disabled || c.kind !== 'text' || !c.textStyle) return false;
    if (!c.textStyle.titleTemplate && !isRichLyricPreset(c.textStyle.preset)) return false;
    if (!c.textStyle.titleTemplate && !c.textStyle.text.trim()) return false;
    const trk = trackMap.get(c.trackId);
    if (!trk || trk.hidden) return false;
    return c.timelineStartMs < rangeEndMs && c.timelineStartMs + c.durationMs > rangeStartMs;
  });

  if (titleClips.length === 0 && backdropClips.length === 0) {
    return { titleOverlayPaths: {}, backdropMediaPaths: {}, createdFiles: [] };
  }

  if (!bridge?.beginTitleOverlayEncode || !bridge.writeTitleOverlayFrame || !bridge.endTitleOverlayEncode) {
    throw new Error('Canvas graphics encoding is unavailable. Restart the desktop editor.');
  }

  const outW = cfg.width - (cfg.width % 2);
  const outH = cfg.height - (cfg.height % 2);
  const fps = Math.max(1, Math.round(cfg.fps || 30));

  const titleOverlayPaths: Record<string, string> = {};
  const backdropMediaPaths: NonNullable<ExportConfig['backdropMediaPaths']> = {};
  const createdFiles: string[] = [];
  const prepStartMs = Date.now();
  const totalExportSec = Math.max(0.5, (rangeEndMs - rangeStartMs) / 1000);

  let activeSession: string | undefined;
  try {
    // 1. Bake Animated Music Backdrop clips first (8s seamless loop when non-reactive, frame-synced when audio-reactive)
    if (backdropClips.length > 0) {
      const assetMap = new Map(payload.assets.map((a) => [a.id, a]));
      const mutedTrackIds = new Set(
        payload.tracks.filter((t) => t.muted || (t.type === 'video' && t.hidden)).map((t) => t.id)
      );
      const hasActiveAudio = payload.clips.some(
        (c) => !c.disabled && !c.muted && (c.kind === 'audio' || c.kind === 'video') && !mutedTrackIds.has(c.trackId)
      );

      for (let i = 0; i < backdropClips.length; i++) {
        if (cancelled()) throw new Error('Export cancelled');
        const clip = backdropClips[i];
        const bCfg = clip.backdrop!;
        const spec = getMusicTheme(bCfg.themeId);
        const isReactiveBake = Boolean(bCfg.audioReactive && hasActiveAudio);

        // Fast crisp procedural bake resolution (GPU bilinearly upscales cleanly to 1080p/4K -> 4x-9x faster prep!)
        const vectorTheme =
          bCfg.themeId === 'spotify_vinyl' ||
          bCfg.themeId === 'bass_halo' ||
          bCfg.themeId === 'synthwave_grid' ||
          bCfg.themeId === 'cassette_deck' ||
          bCfg.themeId === 'soundwave_bars' ||
          bCfg.themeId === 'prism_tunnel' ||
          bCfg.themeId === 'pulse_ripples' ||
          bCfg.themeId === 'sacred_embers';
        const maxBakeLong = vectorTheme ? 1080 : 720;
        const bakeScale = Math.min(1, maxBakeLong / Math.max(outW, outH));
        const bw = Math.max(2, Math.round((outW * bakeScale) / 2) * 2);
        const bh = Math.max(2, Math.round((outH * bakeScale) / 2) * 2);
        const bakeFps = Math.min(fps, isReactiveBake ? 24 : Math.min(fps, 30));

        const speed = Math.max(0.25, Math.min(2.5, bCfg.speed || 1));
        const seamlessLoopSec = 8 / speed;
        const clipDurSec = Math.max(0.25, clip.durationMs / 1000);
        const useLoop = !isReactiveBake && clipDurSec > seamlessLoopSec + 0.5;
        const bakeDurSec = useLoop ? seamlessLoopSec : clipDurSec;
        const totalFrames = Math.max(1, Math.round(bakeDurSec * bakeFps));

        const statusMsg = `Rendering Music Backdrop ${i + 1}/${backdropClips.length}: ${spec.name}${
          useLoop ? ' (Fast Seamless Loop)' : ' (Audio-Reactive)'
        }…`;
        onStatus(statusMsg, 2);
        bridge.reportRenderPrepProgress?.({
          jobId: cfg.job?.id,
          stage: 'preparing',
          percent: 2,
          elapsedSec: (Date.now() - prepStartMs) / 1000,
          totalSec: totalExportSec,
          engineLabel: 'Music Backdrop',
          message: statusMsg,
        });

        const coverAsset = bCfg.coverAssetId ? assetMap.get(bCfg.coverAssetId) : undefined;
        const coverImg = coverAsset
          ? await loadCoverImageForExport(coverAsset.previewUrl || coverAsset.mediaUrl)
          : null;

        const started = await bridge.beginTitleOverlayEncode({
          clipId: clip.id,
          width: bw,
          height: bh,
          fps: bakeFps,
          format: 'mp4',
        });
        if (!started.ok || !started.sessionId) {
          throw new Error(`Cannot render backdrop "${clip.name}". ${started.error || ''}`);
        }
        activeSession = started.sessionId;

        const bgCanvas = document.createElement('canvas');
        bgCanvas.width = bw;
        bgCanvas.height = bh;
        const bctx = bgCanvas.getContext('2d', { willReadFrequently: true });
        if (!bctx) throw new Error('Cannot allocate backdrop canvas.');

        let lastTelemetryReportMs = Date.now();
        for (let f = 0; f < totalFrames; f++) {
          if (cancelled()) throw new Error('Export cancelled');
          const localSec = f / bakeFps;
          const audioSample = isReactiveBake
            ? sampleTimelineAudioEnergy(payload.clips, assetMap, clip.timelineStartMs + localSec * 1000, mutedTrackIds)
            : { energy: 0, bands: [] };
          drawMusicBackdrop(bctx, bw, bh, bCfg, localSec, audioSample, coverImg);
          const imgData = bctx.getImageData(0, 0, bw, bh);
          const rgba = new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength);
          const res = await bridge.writeTitleOverlayFrame({ sessionId: started.sessionId, rgba, repeat: 1 });
          if (!res.ok) throw new Error(`Failed to encode backdrop "${clip.name}". ${res.error || ''}`);

          const nowReportMs = Date.now();
          if (f > 0 && (f % 30 === 0 || nowReportMs - lastTelemetryReportMs >= 900)) {
            lastTelemetryReportMs = nowReportMs;
            const framePct = Math.round(((f + 1) / totalFrames) * 100);
            const pct = Math.min(4, 2 + Math.round(((f + 1) / totalFrames) * 2));
            const liveMsg = `${statusMsg} (${framePct}%)`;
            onStatus(liveMsg, pct);
            bridge.reportRenderPrepProgress?.({
              jobId: cfg.job?.id,
              stage: 'preparing',
              percent: pct,
              elapsedSec: (nowReportMs - prepStartMs) / 1000,
              totalSec: totalExportSec,
              engineLabel: 'Music Backdrop',
              message: liveMsg,
            });
          }
        }

        const finished = await bridge.endTitleOverlayEncode({
          sessionId: started.sessionId,
          ...(useLoop ? { loopToDurationSec: clipDurSec + 0.15 } : {}),
        });
        activeSession = undefined;
        if (!finished.ok || !finished.filePath) {
          throw new Error(`Could not finish backdrop "${clip.name}". ${finished.error || ''}`);
        }
        const wasRemuxedFull = useLoop && /-loop\.mp4$/i.test(finished.filePath);
        backdropMediaPaths[clip.id] = {
          filePath: finished.filePath,
          width: bw,
          height: bh,
          fps: bakeFps,
          durationMs: Math.round((wasRemuxedFull ? clipDurSec : bakeDurSec) * 1000),
          loop: wasRemuxedFull ? false : useLoop,
        };
        createdFiles.push(finished.filePath);
      }
    }

    if (titleClips.length === 0) {
      return { titleOverlayPaths, backdropMediaPaths, createdFiles };
    }

    const useSdctitle = Boolean(
      bridge.canUseNativeGpuExport
        ? await bridge
            .canUseNativeGpuExport(payload, { ...cfg, backdropMediaPaths })
            .catch(() => false)
        : false
    );
    const overlayFormat: 'sdctitle' | 'mkv' = useSdctitle ? 'sdctitle' : 'mkv';

    // Ensure any custom local .TTF/.OTF fonts (headline + subtitle) are loaded before rasterizing
    for (const clip of titleClips) {
      ensureCustomFontLoaded(clip.textStyle?.fontFamily, clip.textStyle?.fontFilePath);
      if (clip.textStyle?.subtitleFontFamily || clip.textStyle?.subtitleFontFilePath) {
        ensureCustomFontLoaded(clip.textStyle?.subtitleFontFamily, clip.textStyle?.subtitleFontFilePath);
      }
    }
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      const bundledFontLoads = titleClips.flatMap((clip) => {
        const style = clip.textStyle;
        if (!style) return [];
        const loads: Promise<FontFace[]>[] = [];
        const sample = `${style.text} ${style.subtitle ?? ''}`;
        const mainFam = BUNDLED_TITLE_FONTS.find((font) => font === style.fontFamily);
        if (mainFam && !style.fontFilePath) {
          loads.push(document.fonts.load(`500 32px "${mainFam}"`, sample), document.fonts.load(`700 32px "${mainFam}"`, sample));
        }
        const subFam = BUNDLED_TITLE_FONTS.find((font) => font === style.subtitleFontFamily);
        if (subFam && !style.subtitleFontFilePath) {
          loads.push(document.fonts.load(`500 32px "${subFam}"`, sample), document.fonts.load(`700 32px "${subFam}"`, sample));
        }
        return loads;
      });
      await Promise.allSettled(bundledFontLoads);
      await document.fonts.ready;
    }

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Cannot allocate the title canvas. Try a smaller output size.');

    for (let i = 0; i < titleClips.length; i++) {
      if (cancelled()) throw new Error('Export cancelled');
      const clip = titleClips[i];
      const st = clip.textStyle!;
      const isTemplateTitle = Boolean(st.titleTemplate);
      const spec = isTemplateTitle ? getTitleTemplate(st.titleTemplate!) : null;
      const totalFrames = Math.max(1, Math.round((clip.durationMs / 1000) * fps));

      const statusMsg = isTemplateTitle
        ? `Rendering Title ${i + 1}/${titleClips.length}: ${spec!.name} (${useSdctitle ? 'VRAM Fast Pack' : 'Lossless MKV'})…`
        : `Rendering Music Lyrics ${i + 1}/${titleClips.length} (${useSdctitle ? 'VRAM Fast Pack' : 'Lossless MKV'})…`;
      const statusPct = Math.min(5, 3 + Math.round(((i + 0.2) / titleClips.length) * 2));
      onStatus(statusMsg, statusPct);
      bridge.reportRenderPrepProgress?.({
        jobId: cfg.job?.id,
        stage: 'preparing',
        percent: statusPct,
        elapsedSec: (Date.now() - prepStartMs) / 1000,
        totalSec: totalExportSec,
        engineLabel: useSdctitle ? 'Title Fast Pack' : 'Title MKV',
        message: statusMsg,
      });

      const started = await bridge.beginTitleOverlayEncode({
        clipId: clip.id,
        width: outW,
        height: outH,
        fps,
        format: overlayFormat,
      });
      if (!started.ok || !started.sessionId) throw new Error(`Cannot render "${clip.name}". ${started.error || ''}`);
      activeSession = started.sessionId;

      const motionInMs = isTemplateTitle ? (st.motionInMs ?? spec!.defaults.motionInMs) : 0;
      const motionOutMs = isTemplateTitle ? (st.motionOutMs ?? spec!.defaults.motionOutMs) : 0;
      const hasExtraIn = Boolean(clip.animation?.inType && clip.animation.inType !== 'none');
      const hasExtraOut = Boolean(clip.animation?.outType && clip.animation.outType !== 'none');
      const hasContinuousCombo = Boolean(clip.animation?.comboType && clip.animation.comboType !== 'none');
      const isDynamicThroughout = Boolean(
        !isTemplateTitle || spec!.continuousMotion || hasContinuousCombo || hasAnyKeyframes(clip)
      );

      const inEndMs = Math.max(motionInMs, hasExtraIn ? clip.animation?.inDurMs ?? 450 : 0) + 60;
      const outStartMs = Math.max(
        inEndMs,
        clip.durationMs - Math.max(motionOutMs, hasExtraOut ? clip.animation?.outDurMs ?? 450 : 0) - 60
      );

      const holdStartFrame = Math.min(totalFrames, Math.ceil((inEndMs / 1000) * fps));
      const holdEndFrame = Math.max(holdStartFrame, Math.floor((outStartMs / 1000) * fps));
      const canOptimizeHold = !isDynamicThroughout && holdEndFrame - holdStartFrame >= 4;

      const renderAndSendFrame = async (frameIdx: number, repeat = 1): Promise<void> => {
        if (cancelled()) throw new Error('Export cancelled');
        const localMs = (frameIdx / fps) * 1000;
        ctx.clearRect(0, 0, outW, outH);
        if (isTemplateTitle) {
          drawTitleClip(ctx, outW, outH, clip, clip.timelineStartMs + localMs);
        } else {
          drawTextClip(ctx, outW, outH, clip, clip.timelineStartMs + localMs);
        }
        const imgData = ctx.getImageData(0, 0, outW, outH);

        if (useSdctitle) {
          const crop = extractTightAlphaCrop(imgData, outW, outH);
          const result = await bridge.writeTitleOverlayFrame!({
            sessionId: started.sessionId!,
            rgba: crop.rgba,
            repeat,
            x: crop.x,
            y: crop.y,
            w: crop.w,
            h: crop.h,
          });
          if (!result.ok) throw new Error(`Failed to render "${clip.name}". ${result.error || ''}`);
        } else {
          const rgba = new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength);
          const result = await bridge.writeTitleOverlayFrame!({
            sessionId: started.sessionId!,
            rgba,
            repeat,
          });
          if (!result.ok) throw new Error(`Failed to render "${clip.name}". ${result.error || ''}`);
        }
      };

      if (canOptimizeHold) {
        for (let f = 0; f < holdStartFrame; f++) {
          await renderAndSendFrame(f, 1);
        }
        if (holdEndFrame > holdStartFrame) {
          await renderAndSendFrame(holdStartFrame, holdEndFrame - holdStartFrame);
        }
        for (let f = holdEndFrame; f < totalFrames; f++) {
          await renderAndSendFrame(f, 1);
        }
      } else if (!isTemplateTitle && !hasContinuousCombo && !hasAnyKeyframes(clip)) {
        // Coalesce identical consecutive Music Lyric frames between word boundaries into O(1) hold-repeats (~25x faster!)
        const rawWords =
          Array.isArray(st.words) && st.words.length > 0
            ? st.words
            : st.text
                .split(/\s+/)
                .filter(Boolean)
                .map((word, idx, arr) => ({
                  word,
                  startMs: clip.timelineStartMs + (idx / Math.max(1, arr.length)) * clip.durationMs,
                  endMs: clip.timelineStartMs + ((idx + 1) / Math.max(1, arr.length)) * clip.durationMs,
                }));
        const fadeInEndMs = Math.max(clip.fadeInMs || 0, hasExtraIn ? clip.animation?.inDurMs ?? 450 : 0);
        const fadeOutStartMs = Math.max(
          0,
          clip.durationMs - Math.max(clip.fadeOutMs || 0, hasExtraOut ? clip.animation?.outDurMs ?? 450 : 0)
        );
        const isWordReveal = st.preset === 'word_reveal';

        const stateKeyForFrame = (frameIdx: number): string => {
          const localMs = (frameIdx / fps) * 1000;
          if (localMs < fadeInEndMs + 20 || localMs > fadeOutStartMs - 20) {
            return `dyn:${frameIdx}`;
          }
          const absMs = clip.timelineStartMs + localMs;
          let key = '';
          for (let wi = 0; wi < rawWords.length; wi++) {
            const w = rawWords[wi];
            if (isWordReveal && absMs >= w.startMs && absMs < w.startMs + 145) {
              return `dyn:${frameIdx}`;
            }
            if (absMs >= w.startMs && absMs < w.endMs) key += 'A';
            else if (absMs >= w.startMs) key += 'S';
            else key += 'U';
          }
          return key;
        };

        let f = 0;
        while (f < totalFrames) {
          const k0 = stateKeyForFrame(f);
          let run = 1;
          if (!k0.startsWith('dyn:')) {
            while (f + run < totalFrames && stateKeyForFrame(f + run) === k0) {
              run++;
            }
          }
          await renderAndSendFrame(f, run);
          f += run;
        }
      } else {
        for (let f = 0; f < totalFrames; f++) {
          await renderAndSendFrame(f, 1);
        }
      }

      const finished = await bridge.endTitleOverlayEncode({ sessionId: started.sessionId });
      activeSession = undefined;
      if (!finished.ok || !finished.filePath) throw new Error(`Could not finish "${clip.name}". ${finished.error || ''}`);
      titleOverlayPaths[clip.id] = finished.filePath;
      createdFiles.push(finished.filePath);
    }
  } catch (error) {
    if (activeSession) {
      const result = await bridge.endTitleOverlayEncode({ sessionId: activeSession }).catch(() => null);
      if (result?.filePath) createdFiles.push(result.filePath);
    }
    await bridge.cleanupTitleOverlays?.(createdFiles).catch(() => {});
    throw error;
  }

  return { titleOverlayPaths, backdropMediaPaths, createdFiles };
}
