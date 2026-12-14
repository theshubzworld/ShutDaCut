import { hasAnyKeyframes } from '../../shared/keyframes';
import { BUNDLED_TITLE_FONTS, getTitleTemplate } from '../../shared/titles';
import type { ExportConfig, ProjectPayload, TimelineClip } from '../../shared/types';
import { ensureCustomFontLoaded } from './fontLoader';
import { drawTitleClip } from './titleRenderer';

/**
 * Rasterizes all active Motion Graphic Title clips at full export resolution using the exact same
 * Canvas2D engine as live preview, streaming lossless RGBA frames (with fast static-hold repeat!)
 * into temporary FFmpeg utvideo .mkv overlays for 1:1 WYSIWYG export.
 */
export async function renderTitleOverlaysForExport(
  payload: ProjectPayload,
  cfg: ExportConfig,
  onStatus: (message: string, percent: number) => void,
  cancelled: () => boolean = () => false
): Promise<{ titleOverlayPaths: Record<string, string>; createdFiles: string[] }> {
  const bridge = window.shutdacut;
  const trackMap = new Map(payload.tracks.map((t) => [t.id, t]));
  const totalDurMs = Math.max(500, ...payload.clips.map((c) => c.timelineStartMs + c.durationMs));
  const rangeStartMs = cfg.useInOutRange && payload.inPointMs !== null ? Math.max(0, payload.inPointMs) : 0;
  const rangeEndMs =
    cfg.useInOutRange && payload.outPointMs !== null && payload.outPointMs > (payload.inPointMs ?? 0)
      ? Math.min(totalDurMs, payload.outPointMs)
      : totalDurMs;

  const titleClips: TimelineClip[] = payload.clips.filter((c) => {
    if (c.disabled || c.kind !== 'text' || !c.textStyle?.titleTemplate) return false;
    const trk = trackMap.get(c.trackId);
    if (!trk || trk.hidden) return false;
    return c.timelineStartMs < rangeEndMs && c.timelineStartMs + c.durationMs > rangeStartMs;
  });

  if (titleClips.length === 0) {
    return { titleOverlayPaths: {}, createdFiles: [] };
  }

  if (!bridge?.beginTitleOverlayEncode || !bridge.writeTitleOverlayFrame || !bridge.endTitleOverlayEncode) {
    throw new Error('Motion title encoding is unavailable. Restart the desktop editor.');
  }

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

  const outW = cfg.width - (cfg.width % 2);
  const outH = cfg.height - (cfg.height % 2);
  const fps = Math.max(1, Math.round(cfg.fps || 30));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Cannot allocate the title canvas. Try a smaller output size.');

  const titleOverlayPaths: Record<string, string> = {};
  const createdFiles: string[] = [];

  let activeSession: string | undefined;
  try {
    for (let i = 0; i < titleClips.length; i++) {
      if (cancelled()) throw new Error('Export cancelled');
      const clip = titleClips[i];
      const st = clip.textStyle!;
      const spec = getTitleTemplate(st.titleTemplate!);
      const totalFrames = Math.max(1, Math.round((clip.durationMs / 1000) * fps));

      onStatus(`Rendering Title ${i + 1}/${titleClips.length}: ${spec.name}…`, Math.min(5, 1 + Math.round(((i + 0.2) / titleClips.length) * 3)));

      const started = await bridge.beginTitleOverlayEncode({
        clipId: clip.id,
        width: outW,
        height: outH,
        fps,
      });
      if (!started.ok || !started.sessionId) throw new Error(`Cannot render "${clip.name}". ${started.error || ''}`);
      activeSession = started.sessionId;

      const motionInMs = st.motionInMs ?? spec.defaults.motionInMs;
      const motionOutMs = st.motionOutMs ?? spec.defaults.motionOutMs;
      const hasExtraIn = Boolean(clip.animation?.inType && clip.animation.inType !== 'none');
      const hasExtraOut = Boolean(clip.animation?.outType && clip.animation.outType !== 'none');
      const hasContinuousCombo = Boolean(clip.animation?.comboType && clip.animation.comboType !== 'none');
      const isDynamicThroughout = Boolean(spec.continuousMotion || hasContinuousCombo || hasAnyKeyframes(clip));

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
        drawTitleClip(ctx, outW, outH, clip, clip.timelineStartMs + localMs);
        const imgData = ctx.getImageData(0, 0, outW, outH);
        const rgba = new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength);
        for (let left = repeat; left > 0; left -= 12) {
          if (cancelled()) throw new Error('Export cancelled');
          const result = await bridge.writeTitleOverlayFrame!({
            sessionId: started.sessionId!, rgba, repeat: Math.min(left, 12),
          });
          if (!result.ok) throw new Error(`Failed to render "${clip.name}". ${result.error || ''}`);
        }
      };

      if (canOptimizeHold) {
        // 1. Entrance animation frames
        for (let f = 0; f < holdStartFrame; f++) {
          await renderAndSendFrame(f, 1);
        }
        // 2. Single static hold frame repeated cleanly inside Electron main process!
        if (holdEndFrame > holdStartFrame) {
          await renderAndSendFrame(holdStartFrame, holdEndFrame - holdStartFrame);
        }
        // 3. Exit animation frames
        for (let f = holdEndFrame; f < totalFrames; f++) {
          await renderAndSendFrame(f, 1);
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

  return { titleOverlayPaths, createdFiles };
}
