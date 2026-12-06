import { evaluateClipTransform } from '../../shared/keyframes';
import type { BlendModeId, ClipColor, GradientOverlayId, TimelineClip, Track } from '../../shared/types';
import { ensureCustomFontLoaded } from './fontLoader';
import { getOrRequestCubeLut, renderDrawableWithCubeLut } from './lut3d';

function canvasCompositeForBlend(mode?: BlendModeId): GlobalCompositeOperation {
  switch (mode) {
    case 'screen':
      return 'screen';
    case 'add':
      return 'lighter';
    case 'multiply':
      return 'multiply';
    case 'overlay':
      return 'overlay';
    case 'lighten':
      return 'lighten';
    default:
      return 'source-over';
  }
}

export interface RenderFrameParams {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  bgColor: string;
  timeMs: number;
  tracks: Track[];
  clips: TimelineClip[];
  selectedClipId: string | null;
  showSafeZones: boolean;
  showGrid: boolean;
  beforeAfterEnabled: boolean;
  beforeAfterPos: number;
  aspectRatio: string;
  snapCrosshair: { x: boolean; y: boolean };
  videoElements: Map<string, HTMLVideoElement>;
  frameCache: Map<string, HTMLCanvasElement>;
  beforeVideoElements?: Map<string, HTMLVideoElement>;
  beforeFrameCache?: Map<string, HTMLCanvasElement>;
  imageElements: Map<string, HTMLImageElement>;
  allowCacheUpdate?: boolean;
}

export interface ClipOverlayRect {
  cx: number;
  cy: number;
  w: number;
  h: number;
}

function cssFilterForColor(color: ClipColor): string {
  if (!color.enabled) return 'none';
  const k = Math.max(0, Math.min(1, color.intensity ?? 1));
  let b = 1 + color.brightness + (color.highlights || 0) * 0.25 + (color.shadows || 0) * 0.22;
  let c = 1 + color.contrast + ((color.highlights || 0) - (color.shadows || 0)) * 0.18 - (color.fadedFilm || 0) * 0.22;
  let s = 1 + color.saturation + (color.vibrance || 0) * 0.65;
  let sepia = (color.fadedFilm || 0) * 0.12;

  if (color.look === 'vivid') {
    c += 0.12 * k;
    s += 0.3 * k;
  } else if (color.look === 'cinema') {
    c += 0.15 * k;
    s -= 0.14 * k;
  } else if (color.look === 'moody') {
    b -= 0.06 * k;
    c += 0.2 * k;
    s -= 0.25 * k;
  } else if (color.look === 'warm') {
    sepia += 0.24 * k;
    s += 0.14 * k;
  } else if (color.look === 'teal_orange') {
    c += 0.14 * k;
    s += 0.16 * k;
  } else if (color.look === 'film_fade') {
    b += 0.04 * k;
    c -= 0.12 * k;
    s -= 0.14 * k;
    sepia += 0.15 * k;
  } else if (color.look === 'bw') {
    s = Math.max(0, 1 - k);
    c += 0.18 * k;
  }

  const parts: string[] = [];
  if (Math.abs(b - 1) > 0.005) parts.push(`brightness(${Math.max(0.15, b).toFixed(2)})`);
  if (Math.abs(c - 1) > 0.005) parts.push(`contrast(${Math.max(0.2, c).toFixed(2)})`);
  if (Math.abs(s - 1) > 0.005) parts.push(`saturate(${Math.max(0, s).toFixed(2)})`);
  if (sepia > 0.01) parts.push(`sepia(${Math.min(1, sepia).toFixed(2)})`);
  return parts.length > 0 ? parts.join(' ') : 'none';
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function computeClipFadeAlpha(clip: TimelineClip, timeMs: number): number {
  const local = timeMs - clip.timelineStartMs;
  let a = 1;
  if (clip.fadeInMs > 20 && local < clip.fadeInMs) a = Math.min(a, Math.max(0, local / clip.fadeInMs));
  const rem = clip.durationMs - local;
  if (clip.fadeOutMs > 20 && rem < clip.fadeOutMs) a = Math.min(a, Math.max(0, rem / clip.fadeOutMs));
  return a;
}

function drawGradientWash(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  id: GradientOverlayId,
  opacity: number
): void {
  if (id === 'none' || opacity <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(0.95, opacity));
  let grad: CanvasGradient;
  if (id === 'sunset') {
    grad = ctx.createLinearGradient(x, y, x + w, y + h);
    grad.addColorStop(0, 'rgba(249, 115, 22, 0.85)');
    grad.addColorStop(0.55, 'rgba(236, 72, 153, 0.45)');
    grad.addColorStop(1, 'rgba(15, 23, 42, 0.65)');
    ctx.globalCompositeOperation = 'soft-light';
  } else if (id === 'teal_cinema') {
    grad = ctx.createLinearGradient(x, y, x + w, y + h);
    grad.addColorStop(0, 'rgba(14, 165, 233, 0.72)');
    grad.addColorStop(1, 'rgba(242, 140, 40, 0.72)');
    ctx.globalCompositeOperation = 'soft-light';
  } else if (id === 'amber_glow') {
    grad = ctx.createRadialGradient(x + w * 0.2, y + h * 0.15, 0, x + w * 0.2, y + h * 0.15, Math.max(w, h) * 0.9);
    grad.addColorStop(0, 'rgba(255, 190, 118, 0.9)');
    grad.addColorStop(0.55, 'rgba(242, 140, 40, 0.32)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.globalCompositeOperation = 'screen';
  } else {
    // noir_bottom (ideal for readable subtitles & lower thirds)
    grad = ctx.createLinearGradient(x, y + h * 0.45, x, y + h);
    grad.addColorStop(0, 'rgba(0, 0, 0, 0)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0.92)');
    ctx.globalCompositeOperation = 'source-over';
  }
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, h);
  ctx.restore();
}

function drawVisualClip(
  ctx: CanvasRenderingContext2D,
  canvasW: number,
  canvasH: number,
  clip: TimelineClip,
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  timeMs: number,
  rawBeforeMode: boolean
): void {
  const srcW =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source instanceof HTMLImageElement
        ? source.naturalWidth
        : source.width;
  const srcH =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source instanceof HTMLImageElement
        ? source.naturalHeight
        : source.height;
  if (!srcW || !srcH) return;

  const evalT = evaluateClipTransform(clip, timeMs);
  const {
    x,
    y,
    scale,
    rotation,
    fit,
    flipH,
    flipV,
    cropTop,
    cropBottom,
    cropLeft,
    cropRight,
    borderRadius,
    opacity,
  } = evalT;

  const ct = Math.max(0, Math.min(0.45, cropTop || 0));
  const cb = Math.max(0, Math.min(0.45, cropBottom || 0));
  const cl = Math.max(0, Math.min(0.45, cropLeft || 0));
  const cr = Math.max(0, Math.min(0.45, cropRight || 0));

  const effSrcX = srcW * cl;
  const effSrcY = srcH * ct;
  const effSrcW = Math.max(4, srcW * (1 - cl - cr));
  const effSrcH = Math.max(4, srcH * (1 - ct - cb));

  const boxW = canvasW * (evalT.boxScaleX ?? scale);
  const boxH = canvasH * (evalT.boxScaleY ?? scale);
  const cx = canvasW / 2 + x * (canvasW / 2);
  const cy = canvasH / 2 + y * (canvasH / 2);

  let drawW = boxW;
  let drawH = boxH;
  const srcAspect = effSrcW / effSrcH;
  const boxAspect = boxW / boxH;

  if (fit === 'contain') {
    if (srcAspect > boxAspect) {
      drawW = boxW;
      drawH = boxW / srcAspect;
    } else {
      drawH = boxH;
      drawW = boxH * srcAspect;
    }
  }

  const fadeAlpha = computeClipFadeAlpha(clip, timeMs);

  // Built-in Transition In evaluation (live 60fps preview matching FFmpeg export)
  const tr = clip.transitionIn;
  let trProgress = 1;
  let trAlpha = 1;
  let trOffsetX = 0;
  let trScaleMul = 1;
  if (tr && tr.type !== 'none' && tr.durationMs > 30) {
    const localMs = Math.max(0, timeMs - clip.timelineStartMs);
    if (localMs < tr.durationMs) {
      const u = Math.max(0, Math.min(1, localMs / tr.durationMs));
      trProgress = u * u * (3 - 2 * u);
      if (tr.type === 'fade' || tr.type === 'dissolve') {
        trAlpha = trProgress;
      } else if (tr.type === 'slideleft') {
        trOffsetX = canvasW * (1 - trProgress);
      } else if (tr.type === 'slideright') {
        trOffsetX = -canvasW * (1 - trProgress);
      } else if (tr.type === 'zoomin') {
        trScaleMul = 0.65 + 0.35 * trProgress;
        trAlpha = Math.min(1, trProgress * 1.35);
      }
    }
  }

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, opacity * fadeAlpha * trAlpha));
  const blendOp = canvasCompositeForBlend(evalT.blendMode);
  if (blendOp !== 'source-over') {
    ctx.globalCompositeOperation = blendOp;
  }
  ctx.translate(cx + trOffsetX, cy);
  if (Math.abs(rotation) > 0.1) ctx.rotate((rotation * Math.PI) / 180);
  if (trScaleMul !== 1) ctx.scale(trScaleMul, trScaleMul);
  if (flipH || flipV) ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);

  const scaledRadius = (borderRadius / 1080) * canvasW;
  const clipW = fit === 'cover' ? boxW : drawW;
  const clipH = fit === 'cover' ? boxH : drawH;
  drawRoundedRectPath(ctx, -clipW / 2, -clipH / 2, clipW, clipH, scaledRadius);
  ctx.clip();

  // Optional directional wipe / circle-open transition clip
  if (tr && trProgress < 0.999) {
    if (tr.type === 'wipeleft') {
      ctx.beginPath();
      ctx.rect(-clipW / 2, -clipH / 2, clipW * trProgress, clipH);
      ctx.clip();
    } else if (tr.type === 'wiperight') {
      const w = clipW * trProgress;
      ctx.beginPath();
      ctx.rect(clipW / 2 - w, -clipH / 2, w, clipH);
      ctx.clip();
    } else if (tr.type === 'circleopen') {
      const maxR = Math.hypot(clipW, clipH) * 0.55;
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(1, maxR * trProgress), 0, Math.PI * 2);
      ctx.clip();
    }
  }

  ctx.filter = rawBeforeMode ? 'none' : cssFilterForColor(clip.color);

  // Optional 3D .CUBE LUT (cached async load -> live trilinear pass)
  const parsedLut =
    !rawBeforeMode && clip.color.enabled && clip.color.lutPath
      ? getOrRequestCubeLut(clip.color.lutPath)
      : null;

  if (fit === 'cover') {
    let sx = effSrcX;
    let sy = effSrcY;
    let sw = effSrcW;
    let sh = effSrcH;
    if (srcAspect > boxAspect) {
      sw = effSrcH * boxAspect;
      sx = effSrcX + (effSrcW - sw) / 2;
    } else {
      sh = effSrcW / boxAspect;
      sy = effSrcY + (effSrcH - sh) / 2;
    }
    const lutCanvas = parsedLut
      ? renderDrawableWithCubeLut(source, sx, sy, sw, sh, parsedLut, clip.color.intensity ?? 1)
      : null;
    if (lutCanvas) {
      ctx.drawImage(lutCanvas, 0, 0, lutCanvas.width, lutCanvas.height, -boxW / 2, -boxH / 2, boxW, boxH);
    } else {
      ctx.drawImage(source, sx, sy, sw, sh, -boxW / 2, -boxH / 2, boxW, boxH);
    }
  } else {
    const lutCanvas = parsedLut
      ? renderDrawableWithCubeLut(
          source,
          effSrcX,
          effSrcY,
          effSrcW,
          effSrcH,
          parsedLut,
          clip.color.intensity ?? 1
        )
      : null;
    if (lutCanvas) {
      ctx.drawImage(lutCanvas, 0, 0, lutCanvas.width, lutCanvas.height, -drawW / 2, -drawH / 2, drawW, drawH);
    } else {
      ctx.drawImage(source, effSrcX, effSrcY, effSrcW, effSrcH, -drawW / 2, -drawH / 2, drawW, drawH);
    }
  }

  ctx.filter = 'none';

  // Premiere-style Temperature, Tint, Teal&Orange split tone, Faded Film lift, Gradient Wash, Vignette
  // When using a non-normal Blend Mode (Screen/Add/Multiply/Overlay), skip composite-mode washes
  // so they don't clobber the blend mode or paint directly onto the underlying tracks.
  if (!rawBeforeMode && clip.color.enabled && blendOp === 'source-over') {
    const k = Math.max(0, Math.min(1, clip.color.intensity ?? 1));
    const temp = clip.color.temperature || 0;
    if (Math.abs(temp) > 0.02) {
      ctx.fillStyle =
        temp > 0
          ? `rgba(255, 162, 64, ${(temp * 0.22).toFixed(3)})`
          : `rgba(56, 152, 255, ${(-temp * 0.22).toFixed(3)})`;
      ctx.globalCompositeOperation = 'soft-light';
      ctx.fillRect(-clipW / 2, -clipH / 2, clipW, clipH);
      ctx.globalCompositeOperation = 'source-over';
    }

    const tint = clip.color.tint || 0;
    if (Math.abs(tint) > 0.02) {
      ctx.fillStyle =
        tint > 0
          ? `rgba(232, 72, 168, ${(tint * 0.16).toFixed(3)})`
          : `rgba(48, 212, 128, ${(-tint * 0.16).toFixed(3)})`;
      ctx.globalCompositeOperation = 'soft-light';
      ctx.fillRect(-clipW / 2, -clipH / 2, clipW, clipH);
      ctx.globalCompositeOperation = 'source-over';
    }

    if (clip.color.look === 'teal_orange' && k > 0.02) {
      drawGradientWash(ctx, -clipW / 2, -clipH / 2, clipW, clipH, 'teal_cinema', 0.34 * k);
    }

    if ((clip.color.fadedFilm || 0) > 0.02) {
      ctx.fillStyle = `rgba(28, 30, 36, ${(clip.color.fadedFilm * 0.22).toFixed(3)})`;
      ctx.globalCompositeOperation = 'lighten';
      ctx.fillRect(-clipW / 2, -clipH / 2, clipW, clipH);
      ctx.globalCompositeOperation = 'source-over';
    }

    if (clip.color.gradientOverlay && clip.color.gradientOverlay !== 'none') {
      drawGradientWash(
        ctx,
        -clipW / 2,
        -clipH / 2,
        clipW,
        clipH,
        clip.color.gradientOverlay,
        clip.color.gradientOpacity ?? 0.35
      );
    }

    if ((clip.color.vignette || 0) > 0.02) {
      const rOuter = Math.max(clipW, clipH) * 0.72;
      const grad = ctx.createRadialGradient(0, 0, rOuter * 0.34, 0, 0, rOuter);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, `rgba(0,0,0,${Math.min(0.88, clip.color.vignette * 0.84).toFixed(3)})`);
      ctx.fillStyle = grad;
      ctx.fillRect(-clipW / 2, -clipH / 2, clipW, clipH);
    }
  }

  ctx.restore();
}

function drawTextClip(
  ctx: CanvasRenderingContext2D,
  canvasW: number,
  canvasH: number,
  clip: TimelineClip,
  timeMs: number
): ClipOverlayRect | null {
  const st = clip.textStyle;
  if (!st || !st.text.trim()) return null;

  const progress = Math.max(0, Math.min(1, (timeMs - clip.timelineStartMs) / Math.max(1, clip.durationMs)));
  const popScale =
    progress < 0.09 ? 0.92 + (progress / 0.09) * 0.1 : progress < 0.16 ? 1.02 - ((progress - 0.09) / 0.07) * 0.02 : 1;

  const evalT = evaluateClipTransform(clip, timeMs);
  const cx = canvasW * (0.5 + evalT.x * 0.5);
  const cy = canvasH * st.yPos;
  // Vertical/narrow aspect scaling (Recordme pattern) so captions never clip on 9:16 reels
  const narrowFactor = canvasW < canvasH ? Math.max(0.72, canvasW / (canvasH * 0.72)) : 1;
  const fontSize = Math.max(
    15,
    Math.round((st.fontSize / 1080) * canvasW * evalT.scale * narrowFactor)
  );

  // Use exact Groq per-word timestamps when present, or proportional fallback for manual captions
  const rawTimedWords =
    st.words && st.words.length > 0
      ? st.words.map((w) => ({
          word: st.uppercase ? w.word.toUpperCase() : w.word,
          startMs: w.startMs,
          endMs: w.endMs,
        }))
      : (st.uppercase ? st.text.toUpperCase() : st.text)
          .split(/\s+/)
          .filter(Boolean)
          .map((word, idx, arr) => ({
            word,
            startMs: clip.timelineStartMs + (idx / Math.max(1, arr.length)) * clip.durationMs,
            endMs: clip.timelineStartMs + ((idx + 1) / Math.max(1, arr.length)) * clip.durationMs,
          }));

  if (rawTimedWords.length === 0) return null;

  ctx.save();
  ctx.translate(cx, cy);
  if (st.preset === 'hormozi' || st.preset === 'karaoke') {
    ctx.scale(popScale, popScale);
  }
  ensureCustomFontLoaded(st.fontFamily, st.fontFilePath);
  const familyPrefix = st.fontFamily ? `"${st.fontFamily}", ` : '';
  ctx.font = `${st.bold ? 700 : 500} ${fontSize}px ${familyPrefix}"Inter", "Segoe UI", sans-serif`;
  ctx.textBaseline = 'middle';

  const spaceW = ctx.measureText(' ').width;
  const measured = rawTimedWords.map((w) => ({ ...w, width: ctx.measureText(w.word).width }));

  // Word-wrap timed words cleanly within 84% of canvas width
  const maxWidth = canvasW * 0.84;
  const lines: (typeof measured)[] = [];
  let curLine: typeof measured = [];
  let curLineW = 0;

  for (const w of measured) {
    const nextW = curLine.length === 0 ? w.width : curLineW + spaceW + w.width;
    if (curLine.length > 0 && nextW > maxWidth) {
      lines.push(curLine);
      curLine = [w];
      curLineW = w.width;
    } else {
      curLine.push(w);
      curLineW = nextW;
    }
  }
  if (curLine.length > 0) lines.push(curLine);

  const lineHeight = fontSize * 1.28;
  const totalH = lines.length * lineHeight;
  const lineWidths = lines.map(
    (ln) => ln.reduce((acc, w) => acc + w.width, 0) + spaceW * Math.max(0, ln.length - 1)
  );
  const widest = Math.max(...lineWidths, fontSize * 2);

  const padX = fontSize * 0.44;
  const padY = fontSize * 0.24;

  if (st.bgColor && st.bgColor !== 'transparent') {
    ctx.fillStyle = st.bgColor;
    drawRoundedRectPath(
      ctx,
      -widest / 2 - padX,
      -totalH / 2 - padY,
      widest + padX * 2,
      totalH + padY * 2,
      fontSize * 0.2
    );
    ctx.fill();
  }

  const wordHighlightMode = st.preset === 'hormozi' || st.preset === 'karaoke';

  lines.forEach((ln, idx) => {
    const ly = -totalH / 2 + lineHeight * (idx + 0.5);
    const lnW = lineWidths[idx];
    let wx =
      st.align === 'left' ? -widest / 2 : st.align === 'right' ? widest / 2 - lnW : -lnW / 2;

    for (const w of ln) {
      const isSpokenNow = wordHighlightMode && timeMs >= w.startMs && timeMs <= w.endMs;
      const fillCol = isSpokenNow
        ? st.preset === 'karaoke' && st.bgColor === st.accentColor
          ? '#FFFFFF'
          : st.accentColor
        : st.color;

      ctx.save();
      if (isSpokenNow) {
        const wcx = wx + w.width / 2;
        ctx.translate(wcx, ly);
        ctx.scale(1.06, 1.06);
        ctx.translate(-wcx, -ly);
      }
      ctx.textAlign = 'left';

      if (st.preset === 'neon') {
        ctx.shadowColor = st.accentColor;
        ctx.shadowBlur = fontSize * 0.4;
        ctx.lineWidth = Math.max(2, fontSize * 0.08);
        ctx.strokeStyle = st.accentColor;
        ctx.strokeText(w.word, wx, ly);
      } else if (st.bgColor === 'transparent') {
        ctx.shadowColor = 'rgba(0,0,0,0.78)';
        ctx.shadowBlur = fontSize * 0.2;
        ctx.shadowOffsetY = fontSize * 0.06;
        ctx.lineWidth = Math.max(3, fontSize * 0.13);
        ctx.lineJoin = 'round';
        ctx.strokeStyle = '#08090B';
        ctx.strokeText(w.word, wx, ly);
      }

      ctx.fillStyle = fillCol;
      ctx.fillText(w.word, wx, ly);
      ctx.restore();

      wx += w.width + spaceW;
    }
  });

  ctx.restore();

  return {
    cx: cx / canvasW,
    cy: cy / canvasH,
    w: Math.min(0.94, (widest + padX * 2 + 12) / canvasW),
    h: Math.min(0.45, (totalH + padY * 2 + 10) / canvasH),
  };
}

function drawOverlays(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  showSafeZones: boolean,
  showGrid: boolean,
  aspectRatio: string,
  snapCrosshair: { x: boolean; y: boolean }
): void {
  if (showGrid) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1;
    for (const frac of [1 / 3, 2 / 3]) {
      ctx.beginPath();
      ctx.moveTo(w * frac, 0);
      ctx.lineTo(w * frac, h);
      ctx.moveTo(0, h * frac);
      ctx.lineTo(w, h * frac);
      ctx.stroke();
    }
    ctx.restore();
  }

  if (showSafeZones) {
    ctx.save();
    ctx.strokeStyle = 'rgba(242, 140, 40, 0.55)';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 5]);
    if (aspectRatio === '9:16') {
      ctx.strokeRect(w * 0.06, h * 0.11, w * 0.8, h * 0.69);
    } else {
      ctx.strokeRect(w * 0.05, h * 0.05, w * 0.9, h * 0.9);
    }
    ctx.restore();
  }

  if (snapCrosshair.x || snapCrosshair.y) {
    ctx.save();
    ctx.strokeStyle = 'rgba(242, 140, 40, 0.9)';
    ctx.lineWidth = 1;
    if (snapCrosshair.x) {
      ctx.beginPath();
      ctx.moveTo(w / 2, 0);
      ctx.lineTo(w / 2, h);
      ctx.stroke();
    }
    if (snapCrosshair.y) {
      ctx.beginPath();
      ctx.moveTo(0, h / 2);
      ctx.lineTo(w, h / 2);
      ctx.stroke();
    }
    ctx.restore();
  }
}

export function renderCompositeFrame(params: RenderFrameParams): {
  selectedRect: ClipOverlayRect | null;
} {
  const {
    ctx,
    width,
    height,
    bgColor,
    timeMs,
    tracks,
    clips,
    selectedClipId,
    showSafeZones,
    showGrid,
    beforeAfterEnabled,
    beforeAfterPos,
    aspectRatio,
    snapCrosshair,
    videoElements,
    frameCache,
    beforeVideoElements,
    beforeFrameCache,
    imageElements,
    allowCacheUpdate = false,
  } = params;

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = bgColor || '#08090B';
  ctx.fillRect(0, 0, width, height);

  const trackOrder = new Map(tracks.map((t, idx) => [t.id, { track: t, idx }]));

  const clipIndexMap = new Map(clips.map((c, idx) => [c.id, idx]));

  const visibleNow = clips
    .filter((c) => {
      if (c.disabled) return false;
      const info = trackOrder.get(c.trackId);
      if (!info || info.track.hidden) return false;
      return timeMs >= c.timelineStartMs && timeMs < c.timelineStartMs + c.durationMs;
    })
    .sort((a, b) => {
      const oa = trackOrder.get(a.trackId)?.idx ?? 0;
      const ob = trackOrder.get(b.trackId)?.idx ?? 0;
      if (oa !== ob) return ob - oa;
      if (a.timelineStartMs !== b.timelineStartMs) return a.timelineStartMs - b.timelineStartMs;
      return (clipIndexMap.get(a.id) ?? 0) - (clipIndexMap.get(b.id) ?? 0);
    });

  // Update per-clip last-good-frame cache ONLY when requested (throttled/paused, never 60fps during playback!)
  if (allowCacheUpdate) {
    for (const clip of visibleNow) {
      if (clip.kind === 'video') {
        const vid = videoElements.get(clip.id);
        if (vid && vid.readyState >= 2 && vid.videoWidth > 0 && !vid.seeking) {
          let cached = frameCache.get(clip.id);
          if (!cached) {
            cached = document.createElement('canvas');
            frameCache.set(clip.id, cached);
          }
          const cw = Math.min(720, vid.videoWidth);
          const ch = Math.max(2, Math.round((cw / vid.videoWidth) * vid.videoHeight));
          if (cached.width !== cw || cached.height !== ch) {
            cached.width = cw;
            cached.height = ch;
          }
          const cctx = cached.getContext('2d');
          cctx?.clearRect(0, 0, cw, ch);
          cctx?.drawImage(vid, 0, 0, cw, ch);
        }
        // Cache Original (Before) video frame when comparing AI-upscaled clips
        if (beforeAfterEnabled && clip.originalAssetId && beforeVideoElements && beforeFrameCache) {
          const bvid = beforeVideoElements.get(clip.id);
          if (bvid && bvid.readyState >= 2 && bvid.videoWidth > 0 && !bvid.seeking) {
            let bcached = beforeFrameCache.get(clip.id);
            if (!bcached) {
              bcached = document.createElement('canvas');
              beforeFrameCache.set(clip.id, bcached);
            }
            const bcw = Math.min(1280, bvid.videoWidth);
            const bch = Math.max(2, Math.round((bcw / bvid.videoWidth) * bvid.videoHeight));
            if (bcached.width !== bcw || bcached.height !== bch) {
              bcached.width = bcw;
              bcached.height = bch;
            }
            const bctx = bcached.getContext('2d');
            bctx?.clearRect(0, 0, bcw, bch);
            bctx?.drawImage(bvid, 0, 0, bcw, bch);
          }
        }
      }
    }
  }

  const drawVisualPass = (rawBefore: boolean) => {
    for (const clip of visibleNow) {
      if (clip.kind === 'video' && clip.assetId) {
        let source: HTMLVideoElement | HTMLCanvasElement | null = null;
        if (rawBefore && clip.originalAssetId && beforeVideoElements) {
          const bvid = beforeVideoElements.get(clip.id);
          const readyB = bvid && bvid.readyState >= 2 && bvid.videoWidth > 0 ? bvid : null;
          source = readyB || beforeFrameCache?.get(clip.id) || null;
        }
        if (!source) {
          const vid = videoElements.get(clip.id);
          const readyVid = vid && vid.readyState >= 2 && vid.videoWidth > 0 ? vid : null;
          source = readyVid || frameCache.get(clip.id) || null;
        }
        if (source) {
          drawVisualClip(ctx, width, height, clip, source, timeMs, rawBefore);
        }
      } else if (clip.kind === 'image' && clip.assetId) {
        const img = imageElements.get(clip.assetId);
        if (img && img.complete && img.naturalWidth > 0) {
          drawVisualClip(ctx, width, height, clip, img, timeMs, rawBefore);
        }
      }
    }
  };

  if (beforeAfterEnabled) {
    const splitX = Math.round(width * beforeAfterPos);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, splitX, height);
    ctx.clip();
    drawVisualPass(true);
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(splitX, 0, width - splitX, height);
    ctx.clip();
    drawVisualPass(false);
    ctx.restore();
  } else {
    drawVisualPass(false);
  }

  let selectedRect: ClipOverlayRect | null = null;

  for (const clip of visibleNow) {
    if (clip.id === selectedClipId && (clip.kind === 'video' || clip.kind === 'image')) {
      const et = evaluateClipTransform(clip, timeMs);
      selectedRect = {
        cx: 0.5 + et.x * 0.5,
        cy: 0.5 + et.y * 0.5,
        w: Math.min(1, et.boxScaleX ?? et.scale),
        h: Math.min(1, et.boxScaleY ?? et.scale),
      };
    }
    if (clip.kind === 'text') {
      const rect = drawTextClip(ctx, width, height, clip, timeMs);
      if (clip.id === selectedClipId && rect) {
        selectedRect = rect;
      }
    }
  }

  drawOverlays(ctx, width, height, showSafeZones, showGrid, aspectRatio, snapCrosshair);
  return { selectedRect };
}
