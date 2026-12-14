import { evaluateClipAnimation } from '../../shared/animations';
import { evaluateClipTransform } from '../../shared/keyframes';
import { buildTitleTextStyle, getTitleTemplate, parseHeadlineAccents, supportsTitleWordAccent, supportsTitleWrapping } from '../../shared/titles';
import { DEFAULT_COLOR, DEFAULT_AUDIO_FX, DEFAULT_TRANSFORM, type TimelineClip, type TitleTemplateId } from '../../shared/types';
import { ensureCustomFontLoaded } from './fontLoader';

export interface TitleOverlayRect {
  cx: number;
  cy: number;
  w: number;
  h: number;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function applyAutoFitScale(ctx: CanvasRenderingContext2D, naturalW: number, maxAllowedW: number): number {
  if (naturalW <= maxAllowedW || naturalW <= 1) return 1;
  const s = Math.max(0.4, maxAllowedW / naturalW);
  ctx.scale(s, s);
  return s;
}

function easeOutCubic(t: number): number {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
}

function easeOutExpo(t: number): number {
  const x = clamp01(t);
  return x >= 1 ? 1 : 1 - Math.pow(2, -10 * x);
}

function easeInCubic(t: number): number {
  const x = clamp01(t);
  return x * x * x;
}

function easeOutBack(t: number): number {
  const x = clamp01(t);
  const c1 = 1.55;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rr = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function measureTrackedText(ctx: CanvasRenderingContext2D, text: string, trackingPx: number): number {
  if (!text) return 0;
  const effTracking =
    activeSubtitleTrackingPx !== null && activeSubtitleText && text === activeSubtitleText
      ? activeSubtitleTrackingPx
      : trackingPx;
  if (Math.abs(effTracking) < 0.05) return ctx.measureText(text).width;
  let width = -effTracking;
  for (const character of text) width += ctx.measureText(character).width + effTracking;
  return width;
}

let activeTitleStroke: { width: number; color: string } | null = null;
let activeTitleGradient: { primary: string; grad: CanvasGradient } | null = null;
let activeSubtitleText = '';
let activeSubtitleColor: string | null = null;
let activeSubtitleTrackingPx: number | null = null;

type TextRange = { start: number; end: number };

function drawTrackedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  trackingPx: number,
  align: 'left' | 'center' | 'right',
  mode: 'fill' | 'stroke' = 'fill',
  accent?: { color: string; ranges: TextRange[] }
): number {
  if (!text) return 0;
  const isActiveSub = Boolean(activeSubtitleText && text === activeSubtitleText);
  const effTracking = isActiveSub && activeSubtitleTrackingPx !== null ? activeSubtitleTrackingPx : trackingPx;
  const totalW = measureTrackedText(ctx, text, effTracking);
  let curX = align === 'center' ? x - totalW / 2 : align === 'right' ? x - totalW : x;
  const prevAlign = ctx.textAlign;
  ctx.textAlign = 'left';
  const drawStrokePass = mode === 'fill' && activeTitleStroke && activeTitleStroke.width > 0.2;
  if (drawStrokePass && activeTitleStroke) {
    ctx.save();
    ctx.lineWidth = activeTitleStroke.width * 2;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = activeTitleStroke.color;
    if (Math.abs(effTracking) < 0.05) {
      ctx.strokeText(text, curX, y);
    } else {
      let sx = curX;
      for (const ch of text) {
        ctx.strokeText(ch, sx, y);
        sx += ctx.measureText(ch).width + effTracking;
      }
    }
    ctx.restore();
  }
  const prevFill = ctx.fillStyle;
  if (mode === 'fill' && isActiveSub && activeSubtitleColor) {
    ctx.fillStyle = activeSubtitleColor;
  } else if (mode === 'fill' && activeTitleGradient && typeof prevFill === 'string' && prevFill.toLowerCase() === activeTitleGradient.primary.toLowerCase()) {
    ctx.fillStyle = activeTitleGradient.grad;
  }
  if (accent?.ranges.length && mode === 'fill') {
    const baseFill = ctx.fillStyle;
    if (Math.abs(effTracking) < 0.05) {
      let start = 0;
      for (const range of accent.ranges) {
        ctx.fillStyle = baseFill;
        if (start < range.start) {
          ctx.fillText(text.slice(start, range.start), curX + ctx.measureText(text.slice(0, start)).width, y);
        }
        ctx.fillStyle = accent.color;
        ctx.fillText(text.slice(range.start, range.end), curX + ctx.measureText(text.slice(0, range.start)).width, y);
        start = range.end;
      }
      ctx.fillStyle = baseFill;
      if (start < text.length) ctx.fillText(text.slice(start), curX + ctx.measureText(text.slice(0, start)).width, y);
    } else {
      let index = 0;
      for (const character of text) {
        ctx.fillStyle = accent.ranges.some(({ start, end }) => index >= start && index < end) ? accent.color : baseFill;
        ctx.fillText(character, curX, y);
        curX += ctx.measureText(character).width + effTracking;
        index += character.length;
      }
    }
  } else if (Math.abs(effTracking) < 0.05) {
    if (mode === 'stroke') ctx.strokeText(text, curX, y);
    else ctx.fillText(text, curX, y);
  } else {
    for (const ch of text) {
      if (mode === 'stroke') ctx.strokeText(ch, curX, y);
      else ctx.fillText(ch, curX, y);
      curX += ctx.measureText(ch).width + effTracking;
    }
  }
  ctx.fillStyle = prevFill;
  ctx.textAlign = prevAlign;
  return totalW;
}

function layoutHeadlineLines(ctx: CanvasRenderingContext2D, text: string, limit: number, tracking: number) {
  let offset = 0;
  const explicitLines = text.split('\n').map((line) => {
    const start = offset + line.length - line.trimStart().length;
    offset += line.length + 1;
    return { text: line.trim(), start };
  });
  const totalWidth = measureTrackedText(ctx, text, tracking);
  if (explicitLines.length !== 1 || totalWidth <= limit) return explicitLines;

  let bestBreak: { start: number; end: number } | undefined;
  let bestBalance = Infinity;
  let leftWidth = 0;
  let measuredTo = 0;
  for (const space of text.matchAll(/\s+/g)) {
    const start = space.index;
    leftWidth += measureTrackedText(ctx, text.slice(measuredTo, start), tracking);
    if (measuredTo > 0) leftWidth += tracking;
    measuredTo = start;
    const spaceWidth = measureTrackedText(ctx, space[0], tracking) + tracking * 2;
    const balance = Math.abs(leftWidth * 2 + spaceWidth - totalWidth);
    if (balance < bestBalance) {
      bestBreak = { start, end: start + space[0].length };
      bestBalance = balance;
    }
  }
  if (!bestBreak) return explicitLines;
  return [{ text: text.slice(0, bestBreak.start), start: 0 }, { text: text.slice(bestBreak.end), start: bestBreak.end }];
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = (hex || '').trim();
  if (!clean || clean === 'transparent') return `rgba(0,0,0,0)`;
  if (clean.startsWith('rgba') || clean.startsWith('rgb')) return clean;
  const m = clean.replace('#', '');
  if (m.length === 3) {
    const r = parseInt(m[0] + m[0], 16);
    const g = parseInt(m[1] + m[1], 16);
    const b = parseInt(m[2] + m[2], 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }
  if (m.length >= 6) {
    const r = parseInt(m.slice(0, 2), 16);
    const g = parseInt(m.slice(2, 4), 16);
    const b = parseInt(m.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }
  return clean;
}

function getFontString(weight: number, sizePx: number, fontFamily?: string, italic = false): string {
  const familyPrefix = fontFamily ? `"${fontFamily}", ` : '';
  return `${italic ? 'italic ' : ''}${weight} ${Math.max(8, Math.round(sizePx))}px ${familyPrefix}"Inter", "Segoe UI", sans-serif`;
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxW: number, trackingPx: number): string[] {
  const rawParagraphs = text.split('\n');
  const out: string[] = [];
  for (const para of rawParagraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      out.push('');
      continue;
    }
    let cur = words[0];
    for (let i = 1; i < words.length; i++) {
      const candidate = `${cur} ${words[i]}`;
      if (measureTrackedText(ctx, candidate, trackingPx) <= maxW) {
        cur = candidate;
      } else {
        out.push(cur);
        cur = words[i];
      }
    }
    out.push(cur);
  }
  return out;
}

function computeMotionPhase(
  localMs: number,
  durationMs: number,
  motionInMs: number,
  motionOutMs: number
): {
  inP: number; // 0 -> 1 eased entrance
  outP: number; // 0 -> 1 eased exit (0 during hold, 1 at end)
  visAlpha: number; // combined fade opacity
  progress: number; // 0..1 overall timeline progress
} {
  const dur = Math.max(100, durationMs);
  const inDur = Math.min(dur * 0.45, Math.max(80, motionInMs));
  const outDur = Math.min(dur * 0.45, Math.max(80, motionOutMs));
  const t = Math.max(0, Math.min(dur, localMs));
  const rawIn = clamp01(t / inDur);
  const rawOut = t > dur - outDur ? clamp01((t - (dur - outDur)) / outDur) : 0;
  const inP = easeOutCubic(rawIn);
  const outP = easeInCubic(rawOut);
  const visAlpha = clamp01(Math.min(1, rawIn * 2.2) * (1 - outP));
  return { inP, outP, visAlpha, progress: clamp01(t / dur) };
}

/**
 * Renders any of the 20 ShutDaCut Native Motion Graphic Title Templates onto a Canvas2D context.
 * Shared across live Cinema Monitor preview, live hover preview, template thumbnails, and 1:1 FFmpeg export!
 */
export function drawTitleClip(
  ctx: CanvasRenderingContext2D,
  canvasW: number,
  canvasH: number,
  clip: TimelineClip,
  timeMs: number
): TitleOverlayRect | null {
  const st = clip.textStyle;
  if (!st || !st.titleTemplate) return null;

  const tpl = getTitleTemplate(st.titleTemplate);
  const localMs = Math.max(0, timeMs - clip.timelineStartMs);
  const durationMs = Math.max(200, clip.durationMs);
  const motionInMs = st.motionInMs ?? tpl.defaults.motionInMs;
  const motionOutMs = st.motionOutMs ?? tpl.defaults.motionOutMs;
  const phase = computeMotionPhase(localMs, durationMs, motionInMs, motionOutMs);

  const evalT = evaluateClipTransform(clip, timeMs);
  const extraAnim = evaluateClipAnimation(clip.animation, localMs, durationMs);

  // Reference scale adapts gracefully between 16:9 (1920w) and 9:16 (1080w)
  const refUnit = Math.min(canvasW, canvasH * (canvasW < canvasH ? 0.92 : 1.35)) / 1080;
  let mainFontSize = Math.max(14, st.fontSize * refUnit * evalT.scale);
  const trackingEm = st.letterSpacing ?? tpl.defaults.letterSpacing;

  const rawMain = (st.uppercase ? st.text.toUpperCase() : st.text).trim();
  const { text: mainText, ranges: accents } = st.accentHeadline && supportsTitleWordAccent(tpl.engine)
    ? parseHeadlineAccents(rawMain)
    : { text: rawMain, ranges: [] };
  const subText = (st.subtitle || '').trim();
  const subRendered = (st.subtitleUppercase ?? st.uppercase) ? subText.toUpperCase() : subText;
  const subFontFamily = st.subtitleFontFamily || st.fontFamily;

  ensureCustomFontLoaded(st.fontFamily, st.fontFilePath);
  if (st.subtitleFontFamily || st.subtitleFontFilePath) {
    ensureCustomFontLoaded(st.subtitleFontFamily, st.subtitleFontFilePath);
  }

  const weightMain = st.bold ? 800 : 400;
  const maxWidthFrac = Math.max(0.4, Math.min(0.96, st.maxWidth ?? 0.88));
  const maxTextW = canvasW * maxWidthFrac;
  const wrapped = Boolean(st.wrapHeadline && supportsTitleWrapping(tpl.engine));
  const isAccentBar = tpl.engine === 'lt_accent_bar';
  const headlineWeight = tpl.engine === 'bold_kinetic' || tpl.engine === 'marker_highlighter' || tpl.engine === 'big_stat_slam'
    ? 900 : tpl.engine === 'neon_cyber' ? 800 : weightMain;
  // Reserve room for the widest tracking during a title's exit.
  const trackingMax = trackingEm + (tpl.engine === 'wide_film' ? 0.12 : tpl.engine === 'focus_pull_cinema' ? 0.08 : 0);
  const subtitleTrack = st.subtitleLetterSpacing !== undefined ? st.subtitleLetterSpacing : Math.max(0.28, trackingEm * 1.4);
  const headlineLimit = Math.max(canvasW * 0.4, canvasW * (tpl.engine === 'big_stat_slam' ? 0.67 : isAccentBar ? 0.73 : maxWidthFrac) - mainFontSize * 1.65);
  ctx.save();
  ctx.font = getFontString(headlineWeight, mainFontSize, st.fontFamily);
  const headlineLines = wrapped ? layoutHeadlineLines(ctx, mainText, headlineLimit, trackingMax * mainFontSize) : [];
  ctx.restore();

  // P1 Universal Auto-Fit / Overflow Protection: scale down long headlines so letters never clip off mask edges
  if (st.autoFit !== false && mainText.length > 0 && tpl.engine !== 'credits_roll') {
    ctx.save();
    ctx.font = getFontString(wrapped ? headlineWeight : weightMain, mainFontSize, st.fontFamily);
    const lines = wrapped ? headlineLines.map((line) => line.text) : [mainText.split('\n').reduce((a, b) => (b.length > a.length ? b : a), '')];
    const natW = lines.reduce((wide, line) => Math.max(wide, measureTrackedText(ctx, line, (wrapped ? trackingMax : trackingEm) * mainFontSize)), 0);
    ctx.restore();
    const limit = wrapped ? headlineLimit : maxTextW;
    if (natW > limit && natW > 1) {
      const clampFactor = Math.max(wrapped ? 0.05 : 0.36, limit / natW);
      mainFontSize = Math.max(12, mainFontSize * clampFactor);
    }
    if (wrapped && headlineLines.length > 2) {
      mainFontSize = Math.min(mainFontSize, canvasH * 0.7 / (2.9 + (headlineLines.length - 1) * (st.lineHeight ?? 1.25)));
    }
  }
  let subFontSize =
    st.subtitleFontSize !== undefined
      ? Math.max(10, st.subtitleFontSize * refUnit * evalT.scale)
      : Math.max(10, mainFontSize * 0.38);

  // Universal Subtitle Auto-Fit: clamp subtitles to safe canvas width on ALL templates (not just wrapped)
  if (subRendered && st.autoFit !== false && tpl.engine !== 'credits_roll') {
    ctx.save();
    ctx.font = getFontString(700, subFontSize * (isAccentBar ? 1.1 : 1), subFontFamily);
    const subMaxW = wrapped ? headlineLimit : maxTextW;
    const width = measureTrackedText(ctx, subRendered, subtitleTrack * subFontSize);
    if (width > subMaxW && width > 1) {
      subFontSize = Math.max(8, subFontSize * (subMaxW / width));
    }
    ctx.restore();
  }
  const headlineLineHeight = mainFontSize * (st.lineHeight ?? 1.25);
  const headlineExtraH = Math.max(0, headlineLines.length - 1) * headlineLineHeight;
  const measureHeadline = (tracking: number) => wrapped
    ? headlineLines.reduce((width, line) => Math.max(width, measureTrackedText(ctx, line.text, tracking)), 0)
    : measureTrackedText(ctx, mainText, tracking);

  // P1/V2 1:1 Preview <-> Export Parity: honor xPos, yPos, AND transform (evalT.x / evalT.y)
  let cx =
    st.xPos !== undefined
      ? canvasW * Math.max(0.04, Math.min(0.96, st.xPos + evalT.x * 0.5))
      : canvasW * (0.5 + evalT.x * 0.5);
  let cy = canvasH * Math.max(0.04, Math.min(0.96, st.yPos + evalT.y * 0.5));
  const primaryCol = st.color || '#FFFFFF';
  const accentCol = st.accentColor || '#F28C28';
  const bgCol = st.bgColor || 'transparent';
  const align = st.align || tpl.defaults.align;
  const drawHeadline = (x: number, y: number, width: number, tracking: number, alignment = align, mode: 'fill' | 'stroke' = 'fill') => {
    const lines = wrapped ? headlineLines : [{ text: mainText, start: 0 }];
    const left = wrapped && !isAccentBar && alignment === 'left' ? x - width / 2 : x;
    const alignedX = wrapped && !isAccentBar && alignment === 'right' ? x + width / 2 : left;
    lines.forEach((line, index) => {
      const ranges = accents.map((range) => ({
        start: Math.max(0, range.start - line.start),
        end: Math.min(line.text.length, range.end - line.start),
      })).filter((range) => range.start < range.end);
      drawTrackedText(ctx, line.text, alignedX, y - headlineExtraH / 2 + index * headlineLineHeight,
        tracking, alignment, mode, ranges.length ? { color: accentCol, ranges } : undefined);
    });
  };
  const drawSubtitle = (y: number, tracking: number, mainWidth: number) => {
    const effTrack = st.subtitleLetterSpacing !== undefined ? st.subtitleLetterSpacing * subFontSize : tracking;
    const prevStyle = ctx.fillStyle;
    if (st.subtitleColor) ctx.fillStyle = st.subtitleColor;
    const width = wrapped ? Math.max(mainWidth, measureTrackedText(ctx, subRendered, effTrack)) : 0;
    const x = align === 'left' ? -width / 2 : align === 'right' ? width / 2 : 0;
    drawTrackedText(ctx, subRendered, x, y + headlineExtraH / 2, effTrack, align);
    ctx.fillStyle = prevStyle;
  };

  if (wrapped) {
    ctx.save();
    ctx.font = getFontString(headlineWeight, mainFontSize, st.fontFamily);
    const mainWidth = measureHeadline(trackingMax * mainFontSize);
    ctx.font = getFontString(700, subFontSize * (isAccentBar ? 1.1 : 1), st.fontFamily);
    const subtitleWidth = measureTrackedText(ctx, subRendered, subtitleTrack * subFontSize);
    ctx.restore();
    const pad = st.backdropEnabled ? (st.backdropPadding ?? 20) * refUnit : 0;
    const halfW = Math.min(canvasW * 0.46, (Math.max(mainWidth, subtitleWidth) + Math.max(mainFontSize * 2, pad * 2.6)) / 2);
    const halfH = Math.min(canvasH * 0.46, (headlineExtraH + Math.max(mainFontSize * 2.9, mainFontSize * 1.7 + pad * 1.5)) / 2);
    const horizontalAnchor = st.anchorX ?? (isAccentBar ? align : 'center');
    const centerX = cx + (horizontalAnchor === 'left' ? halfW : horizontalAnchor === 'right' ? -halfW : 0);
    cx = Math.max(canvasW * 0.04 + halfW, Math.min(canvasW * 0.96 - halfW, centerX));
    if (isAccentBar) cx -= halfW;
    cy = Math.max(canvasH * 0.04 + halfH, Math.min(canvasH * 0.96 - halfH, cy));
  }

  // Approximate bounding box in local coords (centered around 0,0 before final offset)
  let boxW = canvasW * 0.5;
  let boxH = mainFontSize * 2.4;
  let boxOffsetX = 0; // local offset from anchor (cx, cy) for left-aligned lower thirds

  ctx.save();
  ctx.globalAlpha = clamp01((evalT.opacity ?? 1) * extraAnim.alphaMul);
  if (extraAnim.blurPx > 0.4) {
    ctx.filter = `blur(${extraAnim.blurPx.toFixed(1)}px)`;
  }

  // V2 Soft Feathered Backdrop Scrim (bottom_soft / top_soft / radial_soft) — full canvas, fades with title motion
  const scrimType = st.backdropScrim;
  if (scrimType && scrimType !== 'none') {
    const scrimAlpha = clamp01((st.backdropScrimOpacity ?? 0.48) * phase.visAlpha);
    if (scrimAlpha > 0.005) {
      const scrimColor = st.backdropScrimColor || '#000000';
      const scrimHFrac = Math.max(0.15, Math.min(0.85, st.backdropScrimHeight ?? 0.38));
      ctx.save();
      if (scrimType === 'bottom_soft') {
        const startY = canvasH * (1 - scrimHFrac);
        const grad = ctx.createLinearGradient(0, startY, 0, canvasH);
        grad.addColorStop(0, hexToRgba(scrimColor, 0));
        grad.addColorStop(0.35, hexToRgba(scrimColor, scrimAlpha * 0.28));
        grad.addColorStop(0.7, hexToRgba(scrimColor, scrimAlpha * 0.72));
        grad.addColorStop(1, hexToRgba(scrimColor, scrimAlpha));
        ctx.fillStyle = grad;
        ctx.fillRect(0, startY, canvasW, canvasH - startY);
      } else if (scrimType === 'top_soft') {
        const endY = canvasH * scrimHFrac;
        const grad = ctx.createLinearGradient(0, 0, 0, endY);
        grad.addColorStop(0, hexToRgba(scrimColor, scrimAlpha));
        grad.addColorStop(0.3, hexToRgba(scrimColor, scrimAlpha * 0.72));
        grad.addColorStop(0.65, hexToRgba(scrimColor, scrimAlpha * 0.28));
        grad.addColorStop(1, hexToRgba(scrimColor, 0));
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, canvasW, endY);
      } else if (scrimType === 'radial_soft') {
        const rx = canvasW * (0.34 + scrimHFrac * 0.42);
        const ry = canvasH * (0.14 + scrimHFrac * 0.28);
        const rMax = Math.max(rx, ry);
        ctx.translate(cx, cy);
        ctx.scale(rx / rMax, ry / rMax);
        const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, rMax);
        grad.addColorStop(0, hexToRgba(scrimColor, scrimAlpha));
        grad.addColorStop(0.42, hexToRgba(scrimColor, scrimAlpha * 0.62));
        grad.addColorStop(0.75, hexToRgba(scrimColor, scrimAlpha * 0.18));
        grad.addColorStop(1, hexToRgba(scrimColor, 0));
        ctx.fillStyle = grad;
        ctx.fillRect(-rMax, -rMax, rMax * 2, rMax * 2);
      }
      ctx.restore();
    }
  }

  ctx.translate(cx + extraAnim.dxNorm * canvasW, cy + extraAnim.dyNorm * canvasH);
  const totalRot = (evalT.rotation || 0) + extraAnim.rotDeg;
  if (Math.abs(totalRot) > 0.05) {
    ctx.rotate((totalRot * Math.PI) / 180);
  }
  if (Math.abs(extraAnim.scaleMul - 1) > 0.004) {
    ctx.scale(extraAnim.scaleMul, extraAnim.scaleMul);
  }

  // P1 3x3 Anchor Override: center/right-anchor left-aligned lower-third styles cleanly with 1 click
  const isLeftAnchoredLowerThird = tpl.category === 'lower_third';
  let lowerThirdShiftX = 0;
  if (
    isLeftAnchoredLowerThird && !wrapped &&
    (st.anchorX === 'center' ||
      st.anchorX === 'right' ||
      (st.anchorX === undefined && Math.abs(evalT.x) < 0.15 && align === 'center'))
  ) {
    ctx.save();
    ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
    const estMainW = measureTrackedText(ctx, mainText.split('\n')[0] || '', trackingEm * mainFontSize);
    ctx.font = getFontString(500, subFontSize * 1.05, subFontFamily);
    const estSubW = subRendered ? measureTrackedText(ctx, subRendered, 0.06 * subFontSize) : 0;
    ctx.restore();
    const estCardW = Math.min(canvasW * 0.86, Math.max(estMainW, estSubW) + mainFontSize * 2.2);
    lowerThirdShiftX = st.anchorX === 'right' ? -estCardW : -estCardW / 2;
    ctx.translate(lowerThirdShiftX, 0);
  }

  // Optional Gradient Headline Fill (primary -> accent) applied automatically via drawTrackedText
  if (st.gradientText) {
    const grad = ctx.createLinearGradient(-canvasW * 0.28, 0, canvasW * 0.28, 0);
    grad.addColorStop(0, primaryCol);
    grad.addColorStop(1, accentCol);
    activeTitleGradient = { primary: primaryCol, grad };
  } else {
    activeTitleGradient = null;
  }

  ctx.textBaseline = 'middle';

  // P1 Universal Backdrop Pill / Frosted Glass Card behind any template
  if (st.backdropEnabled) {
    ctx.save();
    ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
    const lines = wrapped ? headlineLines.map((line) => line.text) : mainText.split('\n');
    const maxLineW = lines.reduce(
      (m, ln) => Math.max(m, measureTrackedText(ctx, ln, trackingEm * mainFontSize)),
      mainFontSize * 2
    );
    ctx.font = getFontString(500, subFontSize * 1.05, subFontFamily);
    const subLineW = subRendered ? measureTrackedText(ctx, subRendered, 0.08 * subFontSize) : 0;
    const pad = (st.backdropPadding ?? 20) * refUnit;
    const rad = (st.backdropRadius ?? 18) * refUnit;
    const lineHMult = st.lineHeight ?? 1.25;
    const cardW = Math.min(canvasW * 0.92, Math.max(maxLineW, subLineW) + pad * 2.6);
    const cardH =
      Math.max(mainFontSize * 1.6, lines.length * mainFontSize * lineHMult + (subRendered ? subFontSize * 1.8 : 0)) +
      pad * 1.5;
    const leftBackdrop = (isAccentBar && wrapped) || (isLeftAnchoredLowerThird && st.anchorX === 'left');
    const bx = leftBackdrop ? -pad * 0.4 : -cardW / 2;
    ctx.globalAlpha *= phase.visAlpha;
    ctx.fillStyle = hexToRgba(st.backdropColor || '#0C0D0F', st.backdropOpacity ?? 0.68);
    roundRectPath(ctx, bx, -cardH / 2, cardW, cardH, rad);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = Math.max(1, 1.2 * refUnit);
    ctx.stroke();
    ctx.restore();
  }

  // Helper to apply configurable cinema drop shadow
  const applyShadow = (blur = mainFontSize * 0.22, alpha = 0.65) => {
    const effBlur = st.shadowBlur !== undefined ? st.shadowBlur * refUnit : blur;
    const effAlpha = st.shadowOpacity !== undefined ? st.shadowOpacity : alpha;
    const effOffY = st.shadowOffsetY !== undefined ? st.shadowOffsetY * refUnit : mainFontSize * 0.05;
    if (effAlpha <= 0.01 && effBlur <= 0.01) {
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      return;
    }
    ctx.shadowColor = hexToRgba(st.shadowColor || '#000000', effAlpha);
    ctx.shadowBlur = effBlur;
    ctx.shadowOffsetY = effOffY;
  };
  const clearShadow = () => {
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
  };

  const userStrokeW = (st.strokeWidth ?? 0) * refUnit;
  const userStrokeCol = st.strokeColor || '#0C0D0F';
  activeTitleStroke = userStrokeW > 0.2 ? { width: userStrokeW, color: userStrokeCol } : null;
  activeSubtitleText = subRendered && subRendered !== mainText ? subRendered : '';
  activeSubtitleColor = st.subtitleColor || null;
  activeSubtitleTrackingPx =
    st.subtitleLetterSpacing !== undefined ? st.subtitleLetterSpacing * subFontSize : null;

  try {

  // Switch across all 57 bespoke motion engines powering the 100 native title templates!
  switch (tpl.engine) {
    case 'minimal_cinema': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = Math.max(0.24, trackingEm * 1.4) * subFontSize;
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      const mainW = measureHeadline(mTrack);
      ctx.font = getFontString(500, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;
      boxW = Math.min(maxTextW, Math.max(mainW, subW) + mainFontSize * 0.9);
      boxH = mainFontSize * (subRendered ? 2.25 : 1.5) + headlineExtraH;

      const exitShift = phase.outP * mainFontSize * 0.35;
      ctx.globalAlpha *= phase.visAlpha;

      // Masked Headline rise
      ctx.save();
      ctx.beginPath();
      ctx.rect(-boxW / 2 - 20, -mainFontSize * 0.95 - headlineExtraH / 2, boxW + 40, mainFontSize * 1.35 + headlineExtraH);
      ctx.clip();
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      applyShadow();
      ctx.fillStyle = primaryCol;
      const slideY = (1 - easeOutExpo(phase.inP)) * (mainFontSize * 0.95 + headlineExtraH) + exitShift;
      drawHeadline(0, -mainFontSize * 0.16 + slideY, mainW, mTrack, align);
      ctx.restore();

      // Subtle delayed subtitle
      if (subRendered) {
        const subIn = easeOutCubic(clamp01((phase.inP - 0.22) / 0.78));
        ctx.save();
        ctx.globalAlpha *= subIn * (1 - phase.outP);
        ctx.font = getFontString(500, subFontSize, subFontFamily);
        applyShadow(subFontSize * 0.3, 0.7);
        ctx.fillStyle = hexToRgba(accentCol, 0.95);
        drawSubtitle(mainFontSize * 0.68 + (1 - subIn) * subFontSize * 0.5, sTrack, mainW);
        ctx.restore();
      }
      break;
    }

    case 'wide_film': {
      // Letter spacing dynamically breathes outward during entrance
      const dynamicTrack = (trackingEm * (0.55 + 0.45 * easeOutCubic(phase.inP)) + phase.outP * 0.12) * mainFontSize;
      const sTrack = Math.max(0.28, trackingEm * 1.1) * subFontSize;
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      const mainW = measureHeadline(dynamicTrack);
      ctx.font = getFontString(400, subFontSize * 0.9, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;
      boxW = Math.min(canvasW * 0.92, Math.max(mainW, subW) + mainFontSize);
      boxH = mainFontSize * 2.5 + headlineExtraH;

      ctx.globalAlpha *= phase.visAlpha;
      applyShadow(mainFontSize * 0.28, 0.75);
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      drawHeadline(0, -mainFontSize * 0.22, mainW, dynamicTrack, align);

      // Expanding delicate film hairline rule
      clearShadow();
      const ruleW = Math.min(boxW * 0.62, mainW * 0.75) * easeOutExpo(phase.inP) * (1 - phase.outP * 0.6);
      ctx.fillStyle = hexToRgba(accentCol, 0.65);
      ctx.fillRect(-ruleW / 2, mainFontSize * 0.34 + headlineExtraH / 2, ruleW, Math.max(1.5, mainFontSize * 0.028));

      if (subRendered) {
        const subIn = easeOutCubic(clamp01((phase.inP - 0.25) / 0.75));
        ctx.globalAlpha *= subIn;
        ctx.font = getFontString(400, subFontSize * 0.88, subFontFamily);
        applyShadow(subFontSize * 0.25, 0.7);
        ctx.fillStyle = hexToRgba(primaryCol, 0.82);
        drawSubtitle(mainFontSize * 0.78, sTrack, mainW);
      }
      break;
    }

    case 'bold_kinetic': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(900, mainFontSize, st.fontFamily);
      const mainW = measureHeadline(mTrack);
      boxW = Math.min(canvasW * 0.9, mainW + mainFontSize * 0.8);
      boxH = mainFontSize * 2.3 + headlineExtraH;

      const scaleIn = 0.82 + 0.18 * easeOutBack(phase.inP);
      const scaleOut = 1 + phase.outP * 0.08;
      ctx.globalAlpha *= phase.visAlpha;
      ctx.scale(scaleIn * scaleOut, scaleIn * scaleOut);

      // Sweeping accent bar behind/underneath headline
      const barP = easeOutExpo(clamp01((phase.inP - 0.15) / 0.85)) * (1 - phase.outP);
      const barH = Math.max(4, mainFontSize * 0.11);
      const barW = mainW * barP;
      ctx.fillStyle = accentCol;
      ctx.fillRect(-mainW / 2, mainFontSize * 0.44 + headlineExtraH / 2, barW, barH);

      // Bold headline with punchy dark contour
      ctx.font = getFontString(900, mainFontSize, st.fontFamily);
      applyShadow(mainFontSize * 0.22, 0.72);
      ctx.fillStyle = primaryCol;
      drawHeadline(0, -mainFontSize * 0.06, mainW, mTrack);

      if (subRendered) {
        const subIn = easeOutCubic(clamp01((phase.inP - 0.3) / 0.7));
        ctx.globalAlpha *= subIn;
        ctx.font = getFontString(700, subFontSize, subFontFamily);
        const sTrack = 0.22 * subFontSize;
        ctx.fillStyle = primaryCol;
        drawSubtitle(mainFontSize * 0.82, sTrack, mainW);
      }
      break;
    }

    case 'line_reveal': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.2 * subFontSize;
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      const mainW = measureHeadline(mTrack);
      ctx.font = getFontString(600, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;
      const ruleMaxW = Math.min(maxTextW, Math.max(mainW, subW) + mainFontSize * 0.7);
      boxW = ruleMaxW + 20;
      boxH = mainFontSize * 2.5 + headlineExtraH;

      const lineP = easeOutExpo(clamp01(phase.inP / 0.55)) * (1 - easeInCubic(clamp01((phase.outP - 0.3) / 0.7)));
      const textReveal = easeOutExpo(clamp01((phase.inP - 0.28) / 0.72)) * (1 - easeInCubic(clamp01(phase.outP / 0.75)));

      // Top mask: Headline emerges upward from the center line
      ctx.save();
      ctx.beginPath();
      ctx.rect(-boxW / 2, -mainFontSize * 1.4 - headlineExtraH / 2, boxW, mainFontSize * 1.4 + headlineExtraH);
      ctx.clip();
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      applyShadow();
      ctx.fillStyle = primaryCol;
      drawHeadline(0, -mainFontSize * 0.52 + (1 - textReveal) * (mainFontSize * 1.05 + headlineExtraH), mainW, mTrack, align);
      ctx.restore();

      // Bottom mask: Subtitle emerges downward from the center line
      if (subRendered) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(-boxW / 2, headlineExtraH / 2, boxW, mainFontSize * 1.15);
        ctx.clip();
        ctx.font = getFontString(600, subFontSize, subFontFamily);
        applyShadow(subFontSize * 0.25, 0.7);
        ctx.fillStyle = hexToRgba(primaryCol, 0.88);
        drawSubtitle(mainFontSize * 0.44 - (1 - textReveal) * mainFontSize * 0.85, sTrack, mainW);
        ctx.restore();
      }

      // Crisp horizontal accent bar
      clearShadow();
      const ruleW = ruleMaxW * lineP;
      const ruleH = Math.max(2.5, mainFontSize * 0.048);
      ctx.fillStyle = accentCol;
      roundRectPath(ctx, -ruleW / 2, (headlineExtraH - ruleH) / 2, ruleW, ruleH, ruleH / 2);
      ctx.fill();
      break;
    }

    case 'chapter_presents': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.25 * subFontSize;
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;
      const cardW = Math.max(mainW, subW) + mainFontSize * 1.6;
      const cardH = mainFontSize * (subRendered ? 2.6 : 1.9);
      const fitS = applyAutoFitScale(ctx, cardW, canvasW * 0.9);
      boxW = cardW * fitS;
      boxH = cardH * fitS;

      const cardP = easeOutExpo(phase.inP);
      ctx.globalAlpha *= phase.visAlpha;

      // Translucent plate
      if (bgCol && bgCol !== 'transparent') {
        ctx.fillStyle = bgCol;
        roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, mainFontSize * 0.08);
        ctx.fill();
      }

      // Animated viewfinder corner brackets
      const tick = mainFontSize * 0.34 * cardP;
      const lw = Math.max(2, mainFontSize * 0.04);
      const x0 = -cardW / 2;
      const y0 = -cardH / 2;
      const x1 = cardW / 2;
      const y1 = cardH / 2;
      ctx.strokeStyle = accentCol;
      ctx.lineWidth = lw;
      ctx.beginPath();
      // Top-left
      ctx.moveTo(x0, y0 + tick); ctx.lineTo(x0, y0); ctx.lineTo(x0 + tick, y0);
      // Top-right
      ctx.moveTo(x1 - tick, y0); ctx.lineTo(x1, y0); ctx.lineTo(x1, y0 + tick);
      // Bottom-left
      ctx.moveTo(x0, y1 - tick); ctx.lineTo(x0, y1); ctx.lineTo(x0 + tick, y1);
      // Bottom-right
      ctx.moveTo(x1 - tick, y1); ctx.lineTo(x1, y1); ctx.lineTo(x1, y1 - tick);
      ctx.stroke();

      // Subtitle above or below? Put subtle chapter subtitle below headline
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      applyShadow();
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, 0, subRendered ? -mainFontSize * 0.24 : 0, mTrack, align);

      if (subRendered) {
        ctx.font = getFontString(600, subFontSize, subFontFamily);
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, 0, mainFontSize * 0.56, sTrack, align);
      }
      break;
    }

    case 'gradient_editorial': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.22 * subFontSize;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;
      boxW = Math.min(maxTextW, Math.max(mainW, subW) + mainFontSize * 1.1);
      boxH = mainFontSize * 2.4;

      const s = 0.92 + 0.08 * easeOutExpo(phase.inP);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.scale(s, s);

      // Headline with horizontal linear gradient (accent -> white -> rose/gold)
      const grad = ctx.createLinearGradient(-mainW / 2, -mainFontSize / 2, mainW / 2, mainFontSize / 2);
      grad.addColorStop(0, primaryCol);
      grad.addColorStop(0.55, accentCol);
      grad.addColorStop(1, '#F43F5E');
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      applyShadow(mainFontSize * 0.26, 0.72);
      ctx.fillStyle = grad;
      drawTrackedText(ctx, mainText, 0, -mainFontSize * 0.18, mTrack, align);

      if (subRendered) {
        clearShadow();
        const pillW = subW + subFontSize * 1.8;
        const pillH = subFontSize * 1.85;
        const py = mainFontSize * 0.68;
        ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(12,14,18,0.75)';
        roundRectPath(ctx, -pillW / 2, py - pillH / 2, pillW, pillH, pillH / 2);
        ctx.fill();
        ctx.strokeStyle = hexToRgba(accentCol, 0.5);
        ctx.lineWidth = Math.max(1.2, mainFontSize * 0.02);
        ctx.stroke();

        ctx.font = getFontString(600, subFontSize, subFontFamily);
        ctx.fillStyle = primaryCol;
        drawTrackedText(ctx, subRendered, 0, py, sTrack, 'center');
      }
      break;
    }

    case 'neon_cyber': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.24 * subFontSize;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      const mainW = measureHeadline(mTrack);
      boxW = Math.min(maxTextW, mainW + mainFontSize);
      boxH = mainFontSize * 2.35 + headlineExtraH;

      // Realistic neon tube power-on flicker during first 45% of entrance
      let flicker = 1;
      if (phase.inP < 0.5) {
        const f = Math.sin(localMs * 0.095);
        flicker = f > -0.2 ? 1 : 0.28;
      }
      ctx.globalAlpha *= phase.visAlpha * flicker;

      // Outer neon bloom pass
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      ctx.shadowColor = accentCol;
      ctx.shadowBlur = mainFontSize * 0.55;
      ctx.lineWidth = Math.max(2.5, mainFontSize * 0.075);
      ctx.strokeStyle = accentCol;
      drawHeadline(0, -mainFontSize * 0.15, mainW, mTrack, align, 'stroke');

      // Crisp hot white neon core
      ctx.shadowBlur = mainFontSize * 0.18;
      ctx.fillStyle = primaryCol;
      drawHeadline(0, -mainFontSize * 0.15, mainW, mTrack, align, 'fill');

      if (subRendered) {
        ctx.font = getFontString(600, subFontSize, subFontFamily);
        ctx.shadowColor = accentCol;
        ctx.shadowBlur = subFontSize * 0.4;
        ctx.fillStyle = accentCol;
        drawSubtitle(mainFontSize * 0.66, sTrack, mainW);
      }
      break;
    }

    case 'retro_vhs_title': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.14 * subFontSize;
      ctx.font = getFontString(700, mainFontSize, st.fontFamily || 'Consolas');
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize, subFontFamily || 'Consolas');
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;
      const cardW = Math.max(mainW, subW) + mainFontSize * 1.25;
      const cardH = mainFontSize * 2.3;
      const fitS = applyAutoFitScale(ctx, cardW, canvasW * 0.9);
      boxW = cardW * fitS;
      boxH = cardH * fitS;

      ctx.globalAlpha *= phase.visAlpha;
      // Subtle analog horizontal jitter
      const jitterX = Math.sin(localMs * 0.025) * mainFontSize * 0.015;
      const chromaOff = Math.max(2, mainFontSize * 0.055);

      if (bgCol && bgCol !== 'transparent') {
        ctx.fillStyle = bgCol;
        ctx.fillRect(-cardW / 2, -cardH / 2, cardW, cardH);
      }

      ctx.font = getFontString(700, mainFontSize, st.fontFamily || 'Consolas');
      // Cyan channel left
      ctx.fillStyle = 'rgba(56, 189, 248, 0.85)';
      drawTrackedText(ctx, mainText, jitterX - chromaOff, -mainFontSize * 0.15, mTrack, align);
      // Red/Rose channel right
      ctx.fillStyle = hexToRgba(accentCol, 0.85);
      drawTrackedText(ctx, mainText, jitterX + chromaOff, -mainFontSize * 0.15, mTrack, align);
      // Primary crisp white center
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, jitterX, -mainFontSize * 0.15, mTrack, align);

      if (subRendered) {
        ctx.font = getFontString(600, subFontSize, subFontFamily || 'Consolas');
        ctx.fillStyle = hexToRgba(primaryCol, 0.9);
        drawTrackedText(ctx, subRendered, jitterX, mainFontSize * 0.64, sTrack, align);
      }

      // Subtle CRT scanlines across the title area
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      const step = Math.max(3, Math.round(mainFontSize * 0.075));
      for (let sy = -cardH / 2; sy < cardH / 2; sy += step * 2) {
        ctx.fillRect(-cardW / 2, sy, cardW, Math.max(1, step * 0.65));
      }
      break;
    }

    // ── LOWER THIRDS (6) ───────────────────────────────────────────────────────
    case 'lt_accent_bar': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.08 * subFontSize;
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      const mainW = measureHeadline(mTrack);
      ctx.font = getFontString(500, subFontSize * 1.1, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;

      const padX = mainFontSize * 0.52;
      const barW = Math.max(5, mainFontSize * 0.14);
      const contentW = Math.max(mainW, subW) + padX * 1.6;
      const cardH = mainFontSize * (subRendered ? 2.15 : 1.45) + headlineExtraH;
      boxW = barW + contentW;
      boxH = cardH;
      boxOffsetX = boxW / 2;

      const barP = easeOutExpo(clamp01(phase.inP / 0.5)) * (1 - easeInCubic(clamp01((phase.outP - 0.35) / 0.65)));
      const slideP = easeOutExpo(clamp01((phase.inP - 0.2) / 0.8)) * (1 - easeInCubic(clamp01(phase.outP / 0.72)));

      // Growing vertical accent bar
      const curBarH = cardH * barP;
      ctx.fillStyle = accentCol;
      roundRectPath(ctx, 0, -curBarH / 2, barW, curBarH, barW / 2);
      ctx.fill();

      // Clipped slide-out panel + text right of bar
      ctx.save();
      ctx.beginPath();
      ctx.rect(barW, -cardH / 2 - 4, contentW + 12, cardH + 8);
      ctx.clip();

      const slideX = -(1 - slideP) * (contentW + 20);
      if (bgCol && bgCol !== 'transparent') {
        ctx.fillStyle = bgCol;
        roundRectPath(ctx, barW + slideX, -cardH / 2, contentW, cardH, mainFontSize * 0.12);
        ctx.fill();
      }

      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      applyShadow(mainFontSize * 0.18, 0.55);
      ctx.fillStyle = primaryCol;
      drawHeadline(
        barW + padX * 0.75 + slideX,
        subRendered ? -mainFontSize * 0.3 : 0,
        mainW,
        mTrack,
        'left'
      );

      if (subRendered) {
        ctx.font = getFontString(500, subFontSize * 1.08, subFontFamily);
        ctx.fillStyle = hexToRgba(primaryCol, 0.82);
        drawTrackedText(
          ctx,
          subRendered,
          barW + padX * 0.75 + slideX * 1.15,
          mainFontSize * 0.48 + headlineExtraH / 2,
          sTrack,
          'left'
        );
      }
      ctx.restore();
      break;
    }

    case 'lt_glass_pill': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.04 * subFontSize;
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(500, subFontSize * 1.05, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;

      const dotZone = mainFontSize * 0.9;
      const padX = mainFontSize * 0.65;
      const cardW = dotZone + Math.max(mainW, subW) + padX * 1.4;
      const cardH = mainFontSize * (subRendered ? 2.15 : 1.5);
      boxW = cardW;
      boxH = cardH;
      boxOffsetX = cardW / 2;

      const slideY = (1 - easeOutExpo(phase.inP)) * mainFontSize * 0.7 + phase.outP * mainFontSize * 0.5;
      ctx.globalAlpha *= phase.visAlpha;
      ctx.translate(0, slideY);

      // Frosted dark glass card
      applyShadow(mainFontSize * 0.45, 0.45);
      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(16, 19, 25, 0.78)';
      roundRectPath(ctx, 0, -cardH / 2, cardW, cardH, cardH * 0.28);
      ctx.fill();
      clearShadow();

      // Specular glass border
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.lineWidth = Math.max(1.2, mainFontSize * 0.03);
      ctx.stroke();

      // Glowing accent indicator dot
      const dotR = Math.max(4, mainFontSize * 0.15);
      ctx.save();
      ctx.shadowColor = accentCol;
      ctx.shadowBlur = dotR * 2.2;
      ctx.fillStyle = accentCol;
      ctx.beginPath();
      ctx.arc(dotZone * 0.62, 0, dotR, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, dotZone + padX * 0.3, subRendered ? -mainFontSize * 0.3 : 0, mTrack, 'left');

      if (subRendered) {
        ctx.font = getFontString(500, subFontSize * 1.05, subFontFamily);
        ctx.fillStyle = 'rgba(226, 232, 240, 0.78)';
        drawTrackedText(ctx, subRendered, dotZone + padX * 0.3, mainFontSize * 0.46, sTrack, 'left');
      }
      break;
    }

    case 'lt_split_box': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.12 * subFontSize;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(700, subFontSize * 1.02, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;

      const padX = mainFontSize * 0.48;
      const topW = mainW + padX * 2;
      const topH = mainFontSize * 1.38;
      const botW = Math.max(subW + padX * 1.8, topW * 0.62);
      const botH = subFontSize * 1.85;
      boxW = Math.max(topW, botW);
      boxH = topH + (subRendered ? botH : 0);
      boxOffsetX = boxW / 2;

      const p1 = easeOutExpo(clamp01(phase.inP / 0.72)) * (1 - easeInCubic(clamp01(phase.outP / 0.8)));
      const p2 = easeOutExpo(clamp01((phase.inP - 0.18) / 0.82)) * (1 - easeInCubic(clamp01((phase.outP - 0.1) / 0.9)));

      // Top accent block
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, -boxH / 2, topW * p1, topH);
      ctx.clip();
      ctx.fillStyle = accentCol;
      ctx.fillRect(0, -boxH / 2, topW, topH);
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, padX, -boxH / 2 + topH / 2, mTrack, 'left');
      ctx.restore();

      // Bottom dark subtitle strip
      if (subRendered) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, -boxH / 2 + topH, botW * p2, botH);
        ctx.clip();
        ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : '#0E1015';
        ctx.fillRect(0, -boxH / 2 + topH, botW, botH);
        ctx.font = getFontString(700, subFontSize * 1.02, subFontFamily);
        ctx.fillStyle = '#FFFFFF';
        drawTrackedText(ctx, subRendered, padX, -boxH / 2 + topH + botH / 2, sTrack, 'left');
        ctx.restore();
      }
      break;
    }

    case 'lt_broadcast_tag': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.08 * subFontSize;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;

      const badgeW = mainFontSize * 2.15;
      const padX = mainFontSize * 0.55;
      const bodyW = Math.max(mainW, subW) + padX * 2;
      const totalW = badgeW + bodyW;
      const cardH = mainFontSize * 2.1;
      boxW = totalW;
      boxH = cardH;
      boxOffsetX = totalW / 2;

      const slideP = easeOutExpo(phase.inP) * (1 - phase.outP);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.translate(-(1 - slideP) * mainFontSize * 1.6, 0);

      // Left pulsing LIVE red/accent badge
      ctx.fillStyle = accentCol;
      roundRectPath(ctx, 0, -cardH / 2, badgeW, cardH, mainFontSize * 0.14);
      ctx.fill();

      // Pulsing white dot + LIVE label
      const pulse = 0.45 + 0.55 * Math.abs(Math.sin(localMs * 0.0045));
      ctx.fillStyle = `rgba(255,255,255,${pulse.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(badgeW * 0.26, 0, Math.max(3.5, mainFontSize * 0.13), 0, Math.PI * 2);
      ctx.fill();

      ctx.font = getFontString(900, mainFontSize * 0.44, st.fontFamily);
      ctx.fillStyle = '#FFFFFF';
      drawTrackedText(ctx, 'LIVE', badgeW * 0.44, 0, mainFontSize * 0.04, 'left');

      // Right dark broadcast strip
      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(12, 14, 18, 0.88)';
      roundRectPath(ctx, badgeW - 2, -cardH / 2, bodyW + 2, cardH, mainFontSize * 0.14);
      ctx.fill();

      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, badgeW + padX * 0.8, subRendered ? -mainFontSize * 0.3 : 0, mTrack, 'left');

      if (subRendered) {
        ctx.font = getFontString(600, subFontSize, subFontFamily);
        ctx.fillStyle = 'rgba(226, 232, 240, 0.78)';
        drawTrackedText(ctx, subRendered, badgeW + padX * 0.8, mainFontSize * 0.48, sTrack, 'left');
      }
      break;
    }

    case 'lt_minimal_underline': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = (st.subtitleLetterSpacing ?? 0.1) * subFontSize;
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(400, subFontSize * 1.1, subFontFamily, true);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;

      const w = Math.max(mainW, subW) + mainFontSize * 0.4;
      const availRightW = Math.max(canvasW * 0.35, canvasW * 0.94 - cx);
      const fitS = st.autoFit !== false ? applyAutoFitScale(ctx, w, availRightW) : 1;
      boxW = w * fitS;
      boxH = mainFontSize * 2.25 * fitS;
      boxOffsetX = (w * fitS) / 2;

      const lineP = easeOutExpo(phase.inP) * (1 - phase.outP);
      ctx.globalAlpha *= phase.visAlpha;

      // Headline above line
      ctx.save();
      ctx.beginPath();
      ctx.rect(-8, -mainFontSize * 1.25, w + 16, mainFontSize * 1.35);
      ctx.clip();
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      applyShadow();
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, 0, -mainFontSize * 0.4 + (1 - lineP) * mainFontSize * 0.9, mTrack, 'left');
      ctx.restore();

      // Sweeping underline
      clearShadow();
      ctx.fillStyle = accentCol;
      ctx.fillRect(0, mainFontSize * 0.12, w * lineP, Math.max(2, mainFontSize * 0.055));

      // Italic role subtitle below
      if (subRendered) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(-8, mainFontSize * 0.18, w + 16, mainFontSize * 1.0);
        ctx.clip();
        ctx.font = getFontString(400, subFontSize * 1.1, subFontFamily, true);
        applyShadow(subFontSize * 0.22, 0.65);
        ctx.fillStyle = hexToRgba(primaryCol, 0.88);
        drawTrackedText(ctx, subRendered, 0, mainFontSize * 0.64 - (1 - lineP) * mainFontSize * 0.7, sTrack, 'left');
        ctx.restore();
      }
      break;
    }

    case 'lt_creator_handle': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.04 * subFontSize;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize * 1.05, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;

      const avatarR = mainFontSize * 0.72;
      const padX = mainFontSize * 0.52;
      const cardH = avatarR * 2 + mainFontSize * 0.56;
      const cardW = avatarR * 2 + padX * 2.2 + Math.max(mainW, subW) + mainFontSize * 0.35;
      boxW = cardW;
      boxH = cardH;
      boxOffsetX = cardW / 2;

      const pop = 0.88 + 0.12 * easeOutBack(phase.inP);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.scale(pop, pop);

      applyShadow(mainFontSize * 0.35, 0.5);
      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(15, 17, 22, 0.86)';
      roundRectPath(ctx, 0, -cardH / 2, cardW, cardH, cardH / 2);
      ctx.fill();
      clearShadow();
      ctx.strokeStyle = hexToRgba(accentCol, 0.65);
      ctx.lineWidth = Math.max(1.5, mainFontSize * 0.045);
      ctx.stroke();

      // Monogram avatar circle
      const acx = padX * 0.75 + avatarR;
      ctx.fillStyle = accentCol;
      ctx.beginPath();
      ctx.arc(acx, 0, avatarR, 0, Math.PI * 2);
      ctx.fill();

      const initials = mainText
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0])
        .join('')
        .toUpperCase() || 'SC';
      ctx.font = getFontString(900, avatarR * 0.85, st.fontFamily);
      ctx.fillStyle = '#0C0D0F';
      drawTrackedText(ctx, initials, acx, 1, 0, 'center');

      const tx = acx + avatarR + padX * 0.65;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, tx, subRendered ? -mainFontSize * 0.28 : 0, mTrack, 'left');

      if (subRendered) {
        ctx.font = getFontString(600, subFontSize * 1.05, subFontFamily);
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, tx, mainFontSize * 0.44, sTrack, 'left');
      }
      break;
    }

    // ── CALLOUTS & SOCIAL (4) ──────────────────────────────────────────────────
    case 'social_subscribe': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.14 * subFontSize;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;

      const iconGap = mainFontSize * 0.92;
      const contentW = iconGap + mainW;
      const pillW = contentW + mainFontSize * 1.5;
      const pillH = mainFontSize * 1.75;
      const subPillW = subRendered ? subW + subFontSize * 1.6 : 0;
      const naturalW = Math.max(pillW, subPillW);
      const fitS = applyAutoFitScale(ctx, naturalW, canvasW * 0.9);
      boxW = naturalW * fitS;
      boxH = (pillH + (subRendered ? subFontSize * 2.2 : 0)) * fitS;

      const s = easeOutBack(phase.inP) * (1 - phase.outP * 0.18);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.scale(s, s);

      // Pill shadow + crimson/accent body
      applyShadow(mainFontSize * 0.45, 0.55);
      ctx.fillStyle = accentCol;
      roundRectPath(ctx, -pillW / 2, -pillH / 2, pillW, pillH, pillH / 2);
      ctx.fill();
      clearShadow();

      // Symmetrically centered Play icon + SUBSCRIBE label
      const startX = -contentW / 2;
      const ix = startX + mainFontSize * 0.28;
      const tri = mainFontSize * 0.34;
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.moveTo(ix - tri * 0.65, -tri * 0.85);
      ctx.lineTo(ix + tri * 0.95, 0);
      ctx.lineTo(ix - tri * 0.65, tri * 0.85);
      ctx.closePath();
      ctx.fill();

      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, startX + iconGap, 1, mTrack, 'left');

      // Subtitle underneath pill
      if (subRendered) {
        const subPillH = subFontSize * 1.65;
        const sy = pillH / 2 + subPillH * 0.8;
        ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(12, 14, 18, 0.82)';
        roundRectPath(ctx, -subPillW / 2, sy - subPillH / 2, subPillW, subPillH, subPillH / 2);
        ctx.fill();
        ctx.font = getFontString(600, subFontSize, subFontFamily);
        ctx.fillStyle = '#F8FAFC';
        drawTrackedText(ctx, subRendered, 0, sy, sTrack, 'center');
      }
      break;
    }

    case 'social_follow_card': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.08 * subFontSize;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize * 1.15, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;

      const cardW = Math.max(mainW, subW) + mainFontSize * 1.9;
      const cardH = mainFontSize * (subRendered ? 2.45 : 1.7);
      const fitS = applyAutoFitScale(ctx, cardW, canvasW * 0.9);
      boxW = cardW * fitS;
      boxH = cardH * fitS;

      const s = 0.86 + 0.14 * easeOutBack(phase.inP);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.scale(s, s);

      applyShadow(mainFontSize * 0.4, 0.55);
      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(14, 16, 22, 0.88)';
      roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, cardH * 0.34);
      ctx.fill();
      clearShadow();

      // Gradient accent border
      const grad = ctx.createLinearGradient(-cardW / 2, -cardH / 2, cardW / 2, cardH / 2);
      grad.addColorStop(0, accentCol);
      grad.addColorStop(0.5, '#F28C28');
      grad.addColorStop(1, '#38BDF8');
      ctx.strokeStyle = grad;
      ctx.lineWidth = Math.max(2.2, mainFontSize * 0.065);
      ctx.stroke();

      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, 0, subRendered ? -mainFontSize * 0.3 : 0, mTrack, 'center');

      if (subRendered) {
        ctx.font = getFontString(600, subFontSize * 1.15, subFontFamily);
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, 0, mainFontSize * 0.52, sTrack, 'center');
      }
      break;
    }

    case 'callout_quote': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.18 * subFontSize;
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily, true);
      const lines = wrapLines(ctx, mainText, Math.min(maxTextW * 0.82, canvasW * 0.72), mTrack);
      const lineH = mainFontSize * 1.32;
      const widestLine = Math.max(...lines.map((l) => measureTrackedText(ctx, l, mTrack)), mainFontSize * 3);
      const cardW = Math.min(maxTextW, widestLine + mainFontSize * 2.1);
      const cardH = lines.length * lineH + mainFontSize * (subRendered ? 2.4 : 1.5);
      boxW = cardW;
      boxH = cardH;

      ctx.globalAlpha *= phase.visAlpha;
      const yShift = (1 - easeOutExpo(phase.inP)) * mainFontSize * 0.55;
      ctx.translate(0, yShift);

      if (bgCol && bgCol !== 'transparent') {
        applyShadow(mainFontSize * 0.4, 0.5);
        ctx.fillStyle = bgCol;
        roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, mainFontSize * 0.24);
        ctx.fill();
        clearShadow();
        ctx.strokeStyle = 'rgba(255,255,255,0.12)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      // Oversized decorative opening quote glyph
      ctx.font = getFontString(700, mainFontSize * 2.2, 'Georgia');
      ctx.fillStyle = hexToRgba(accentCol, 0.45);
      drawTrackedText(ctx, '“', -cardW / 2 + mainFontSize * 0.65, -cardH / 2 + mainFontSize * 0.85, 0, 'center');

      // Quote body lines
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily, true);
      applyShadow(mainFontSize * 0.2, 0.6);
      ctx.fillStyle = primaryCol;
      const startY = -((lines.length - 1) * lineH) / 2 - (subRendered ? mainFontSize * 0.28 : 0);
      lines.forEach((ln, idx) => {
        drawTrackedText(ctx, ln, 0, startY + idx * lineH, mTrack, align);
      });

      if (subRendered) {
        ctx.font = getFontString(700, subFontSize, subFontFamily);
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, 0, cardH / 2 - mainFontSize * 0.62, sTrack, align);
      }
      break;
    }

    case 'callout_chapter_tag': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.14 * subFontSize;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize * 0.95, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;

      const padX = mainFontSize * 0.58;
      const pillW = mainFontSize * 0.55 + Math.max(mainW, subW) + padX * 1.5;
      const pillH = mainFontSize * (subRendered ? 2.15 : 1.48);
      boxW = pillW;
      boxH = pillH;
      boxOffsetX = pillW / 2;

      const slideX = -(1 - easeOutExpo(phase.inP)) * mainFontSize * 1.5 - phase.outP * mainFontSize * 1.2;
      ctx.globalAlpha *= phase.visAlpha;
      ctx.translate(slideX, 0);

      applyShadow(mainFontSize * 0.35, 0.5);
      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(12, 14, 18, 0.84)';
      roundRectPath(ctx, 0, -pillH / 2, pillW, pillH, mainFontSize * 0.22);
      ctx.fill();
      clearShadow();
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Accent pill bullet on left
      const bw = Math.max(4, mainFontSize * 0.15);
      const bh = pillH * 0.56;
      ctx.fillStyle = accentCol;
      roundRectPath(ctx, padX * 0.55, -bh / 2, bw, bh, bw / 2);
      ctx.fill();

      const tx = padX * 0.55 + bw + mainFontSize * 0.36;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, tx, subRendered ? -mainFontSize * 0.28 : 0, mTrack, 'left');

      if (subRendered) {
        ctx.font = getFontString(600, subFontSize * 0.95, subFontFamily);
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, tx, mainFontSize * 0.46, sTrack, 'left');
      }
      break;
    }

    // ── END SCREENS & CREDITS (2) ──────────────────────────────────────────────
    case 'credits_roll': {
      const lines = (st.text || '').split('\n');
      const lineH = mainFontSize * 1.45;
      const totalBlockH = (lines.length + (subRendered ? 2.5 : 0)) * lineH;
      boxW = canvasW * 0.72;
      boxH = canvasH * 0.78;

      // Smooth bottom-to-top cinema roll over clip duration
      const startOffsetY = canvasH * 0.58;
      const endOffsetY = -totalBlockH - canvasH * 0.45;
      const curTopY = startOffsetY + (endOffsetY - startOffsetY) * phase.progress;

      // Soft vertical fade mask near top & bottom edges of frame
      ctx.globalAlpha *= phase.visAlpha;
      applyShadow(mainFontSize * 0.22, 0.75);

      let y = curTopY;
      for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed) {
          y += lineH * 0.75;
          continue;
        }
        const isRoleHeader = trimmed === trimmed.toUpperCase() && trimmed.length <= 28;
        if (isRoleHeader) {
          ctx.font = getFontString(700, mainFontSize * 0.58, st.fontFamily);
          ctx.fillStyle = accentCol;
          drawTrackedText(ctx, trimmed, 0, y, mainFontSize * 0.16, align);
          y += lineH * 0.78;
        } else {
          ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
          ctx.fillStyle = primaryCol;
          drawTrackedText(ctx, trimmed, 0, y, trackingEm * mainFontSize * 0.45, align);
          y += lineH * 1.05;
        }
      }
      if (subRendered) {
        y += lineH * 0.9;
        ctx.font = getFontString(700, mainFontSize * 0.72, st.fontFamily);
        ctx.fillStyle = hexToRgba(primaryCol, 0.92);
        drawTrackedText(ctx, subRendered, 0, y, mainFontSize * 0.22, align);
      }
      break;
    }

    case 'end_minimal_card': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.26 * subFontSize;
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      const mainW = measureHeadline(mTrack);
      ctx.font = getFontString(600, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;

      const cardW = Math.max(mainW, subW) + mainFontSize * 2.0;
      const cardH = mainFontSize * 2.9 + headlineExtraH;
      const fitS = applyAutoFitScale(ctx, cardW, canvasW * 0.9);
      boxW = cardW * fitS;
      boxH = cardH * fitS;

      ctx.globalAlpha *= phase.visAlpha;
      const easeIn = easeOutExpo(phase.inP);

      if (bgCol && bgCol !== 'transparent') {
        ctx.fillStyle = bgCol;
        roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, mainFontSize * 0.18);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.12)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }

      // Main outro title
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      applyShadow();
      ctx.fillStyle = primaryCol;
      drawHeadline(0, -mainFontSize * 0.34 + (1 - easeIn) * mainFontSize * 0.35, mainW, mTrack);

      // Center expanding accent rule
      clearShadow();
      const ruleW = Math.min(cardW * 0.55, mainW * 0.6) * easeIn;
      ctx.fillStyle = accentCol;
      ctx.fillRect(-ruleW / 2, mainFontSize * 0.22 + headlineExtraH / 2, ruleW, Math.max(2, mainFontSize * 0.04));

      if (subRendered) {
        ctx.font = getFontString(600, subFontSize, subFontFamily);
        ctx.fillStyle = hexToRgba(primaryCol, 0.82);
        drawSubtitle(mainFontSize * 0.68, sTrack, mainW);
      }
      break;
    }

    // ── NEW BESPOKE CINEMA ENGINES ─────────────────────────────────────────────
    case 'focus_pull_cinema': {
      const mTrack = (trackingEm * (0.78 + 0.22 * phase.inP) + phase.outP * 0.08) * mainFontSize;
      const sTrack = Math.max(0.26, trackingEm * 1.1) * subFontSize;
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      const mainW = measureHeadline(mTrack);
      boxW = Math.min(canvasW * 0.92, mainW + mainFontSize);
      boxH = mainFontSize * 2.4 + headlineExtraH;

      const blurPx = (1 - easeOutExpo(phase.inP)) * (mainFontSize * 0.26) + phase.outP * (mainFontSize * 0.2);
      const sc = 1.08 - 0.08 * easeOutCubic(phase.inP) + phase.outP * 0.05;
      ctx.globalAlpha *= phase.visAlpha;
      ctx.scale(sc, sc);
      if (blurPx > 0.4) ctx.filter = `blur(${blurPx.toFixed(1)}px)`;

      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      applyShadow(mainFontSize * 0.3, 0.78);
      ctx.fillStyle = primaryCol;
      drawHeadline(0, subRendered ? -mainFontSize * 0.18 : 0, mainW, mTrack, align);

      if (subRendered) {
        ctx.font = getFontString(600, subFontSize, subFontFamily);
        ctx.fillStyle = accentCol;
        drawSubtitle(mainFontSize * 0.64, sTrack, mainW);
      }
      break;
    }

    case 'typewriter_dossier': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.16 * subFontSize;
      ctx.font = getFontString(700, mainFontSize, st.fontFamily || 'Consolas');
      const fullW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize, subFontFamily || 'Consolas');
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;
      const cardW = Math.max(fullW, subW) + mainFontSize * 1.7;
      const cardH = mainFontSize * (subRendered ? 2.45 : 1.7);
      const fitS = applyAutoFitScale(ctx, cardW, canvasW * 0.9);
      boxW = cardW * fitS;
      boxH = cardH * fitS;

      ctx.globalAlpha *= phase.visAlpha;
      if (bgCol && bgCol !== 'transparent') {
        ctx.fillStyle = bgCol;
        roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, mainFontSize * 0.1);
        ctx.fill();
        ctx.strokeStyle = hexToRgba(accentCol, 0.4);
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }

      const visChars = Math.max(1, Math.round(mainText.length * clamp01(phase.inP * 1.05)));
      const typed = mainText.slice(0, visChars);
      const blinkOn = Math.floor(localMs / 360) % 2 === 0;

      ctx.font = getFontString(700, mainFontSize, st.fontFamily || 'Consolas');
      applyShadow();
      ctx.fillStyle = primaryCol;
      const typedW = drawTrackedText(ctx, typed, 0, subRendered ? -mainFontSize * 0.2 : 0, mTrack, align);

      // Blinking amber/accent terminal caret
      if (blinkOn) {
        clearShadow();
        ctx.fillStyle = accentCol;
        const cxEnd = align === 'center' ? typedW / 2 + 4 : align === 'left' ? typedW + 4 : 4;
        ctx.fillRect(cxEnd, (subRendered ? -mainFontSize * 0.2 : 0) - mainFontSize * 0.45, Math.max(3, mainFontSize * 0.1), mainFontSize * 0.9);
      }

      if (subRendered && phase.inP > 0.55) {
        const subP = clamp01((phase.inP - 0.55) / 0.45);
        ctx.globalAlpha *= subP;
        ctx.font = getFontString(600, subFontSize, subFontFamily || 'Consolas');
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, 0, mainFontSize * 0.62, sTrack, align);
      }
      break;
    }

    case 'chapter_divider_bg': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      boxW = canvasW * 0.88;
      boxH = mainFontSize * 3.6;

      ctx.globalAlpha *= phase.visAlpha;
      if (bgCol && bgCol !== 'transparent') {
        ctx.fillStyle = bgCol;
        ctx.fillRect(-canvasW, -canvasH, canvasW * 2, canvasH * 2);
      }

      // Oversized translucent watermark chapter numeral behind headline
      if (subRendered) {
        ctx.font = getFontString(800, mainFontSize * 3.4, st.fontFamily);
        ctx.fillStyle = hexToRgba(accentCol, 0.16);
        drawTrackedText(ctx, subRendered, 0, -mainFontSize * 0.05, 0, 'center');
      }

      // Crisp centered headline
      const rise = (1 - easeOutExpo(phase.inP)) * mainFontSize * 0.5;
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      applyShadow();
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, 0, rise, mTrack, align);

      // Subtle short accent rule below
      clearShadow();
      const rw = Math.min(mainW * 0.45, mainFontSize * 2.4) * easeOutExpo(phase.inP);
      ctx.fillStyle = accentCol;
      ctx.fillRect(-rw / 2, mainFontSize * 0.72, rw, Math.max(2, mainFontSize * 0.04));
      break;
    }

    case 'gold_luxury_serif': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = Math.max(0.28, trackingEm * 1.2) * subFontSize;
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily || 'Georgia');
      const mainW = measureHeadline(mTrack);
      boxW = Math.min(canvasW * 0.9, mainW + mainFontSize * 1.2);
      boxH = mainFontSize * 2.65 + headlineExtraH;

      ctx.globalAlpha *= phase.visAlpha;
      const easeIn = easeOutExpo(phase.inP);
      const grad = ctx.createLinearGradient(-mainW / 2, -mainFontSize * 0.5, mainW / 2, mainFontSize * 0.5);
      grad.addColorStop(0, accentCol);
      grad.addColorStop(0.5, primaryCol);
      grad.addColorStop(1, accentCol);

      // Top & bottom double delicate gold rules
      const ruleW = Math.min(boxW * 0.7, mainW * 0.8) * easeIn;
      ctx.fillStyle = hexToRgba(accentCol, 0.72);
      ctx.fillRect(-ruleW / 2, -mainFontSize * 0.78 - headlineExtraH / 2, ruleW, Math.max(1.2, mainFontSize * 0.02));
      ctx.fillRect(-ruleW / 2, mainFontSize * 0.36 + headlineExtraH / 2, ruleW, Math.max(1.2, mainFontSize * 0.02));

      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily || 'Georgia');
      applyShadow(mainFontSize * 0.25, 0.7);
      ctx.fillStyle = grad;
      drawHeadline(0, -mainFontSize * 0.18, mainW, mTrack, align);

      if (subRendered) {
        ctx.font = getFontString(500, subFontSize * 0.92, subFontFamily || 'Georgia');
        ctx.fillStyle = hexToRgba(primaryCol, 0.85);
        drawSubtitle(mainFontSize * 0.78, sTrack, mainW);
      }
      break;
    }

    case 'redacted_bars': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.16 * subFontSize;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily || 'Consolas');
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      const padX = mainFontSize * 0.45;
      const barW = mainW + padX * 2;
      const barH = mainFontSize * 1.38;
      boxW = barW + 20;
      boxH = mainFontSize * 2.4;

      ctx.globalAlpha *= phase.visAlpha;
      const wipe = easeOutExpo(clamp01((phase.inP - 0.18) / 0.82));

      // Background dark bar + headline
      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : '#090A0D';
      ctx.fillRect(-barW / 2, -barH / 2 - mainFontSize * 0.15, barW, barH);
      ctx.font = getFontString(800, mainFontSize, st.fontFamily || 'Consolas');
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, 0, -mainFontSize * 0.15, mTrack, align);

      // Redacted black/accent censor bar sliding off to reveal text
      const coverW = barW * (1 - wipe);
      if (coverW > 1) {
        ctx.fillStyle = accentCol;
        ctx.fillRect(barW / 2 - coverW, -barH / 2 - mainFontSize * 0.15, coverW, barH);
      }

      if (subRendered) {
        ctx.font = getFontString(700, subFontSize, subFontFamily || 'Consolas');
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, 0, mainFontSize * 0.76, sTrack, align);
      }
      break;
    }

    case 'clapper_slate': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.12 * subFontSize;
      ctx.font = getFontString(700, mainFontSize, st.fontFamily || 'Consolas');
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize, subFontFamily || 'Consolas');
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;
      const cardW = Math.max(mainW, subW) + mainFontSize * 1.6;
      const clapH = mainFontSize * 0.45;
      const bodyH = mainFontSize * 2.15;
      const cardH = clapH + bodyH;
      const fitS = applyAutoFitScale(ctx, cardW, canvasW * 0.9);
      boxW = cardW * fitS;
      boxH = cardH * fitS;

      const s = 0.9 + 0.1 * easeOutBack(phase.inP);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.scale(s, s);

      // Slate body
      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(12,14,18,0.9)';
      roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, mainFontSize * 0.12);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Clapper diagonal stripes on top header
      ctx.save();
      roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, clapH, mainFontSize * 0.08);
      ctx.clip();
      ctx.fillStyle = '#0A0B0E';
      ctx.fillRect(-cardW / 2, -cardH / 2, cardW, clapH);
      ctx.fillStyle = '#FFFFFF';
      const sw = clapH * 0.9;
      for (let sx = -cardW / 2 - clapH; sx < cardW / 2 + clapH; sx += sw * 2) {
        ctx.beginPath();
        ctx.moveTo(sx, -cardH / 2 + clapH);
        ctx.lineTo(sx + sw, -cardH / 2 + clapH);
        ctx.lineTo(sx + sw + clapH * 0.55, -cardH / 2);
        ctx.lineTo(sx + clapH * 0.55, -cardH / 2);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      ctx.font = getFontString(700, mainFontSize, st.fontFamily || 'Consolas');
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, 0, clapH * 0.25 - mainFontSize * 0.15, mTrack, align);
      if (subRendered) {
        ctx.font = getFontString(600, subFontSize, subFontFamily || 'Consolas');
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, 0, clapH * 0.25 + mainFontSize * 0.62, sTrack, align);
      }
      break;
    }

    case 'polaroid_frame': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.18 * subFontSize;
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily || 'Georgia');
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      const cardW = Math.max(mainW, mainFontSize * 6) + mainFontSize * 1.6;
      const cardH = mainFontSize * 2.55;
      const fitS = applyAutoFitScale(ctx, cardW, canvasW * 0.9);
      boxW = cardW * fitS;
      boxH = cardH * fitS;

      const tilt = (-2.2 * Math.PI) / 180;
      const rise = (1 - easeOutBack(phase.inP)) * mainFontSize * 0.9;
      ctx.globalAlpha *= phase.visAlpha;
      ctx.translate(0, rise);
      ctx.rotate(tilt);

      applyShadow(mainFontSize * 0.45, 0.5);
      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : '#FAF8F5';
      roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, mainFontSize * 0.08);
      ctx.fill();
      clearShadow();

      // Thin accent stripe at top
      ctx.fillStyle = accentCol;
      ctx.fillRect(-cardW / 2, -cardH / 2, cardW, Math.max(4, mainFontSize * 0.1));

      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily || 'Georgia');
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, 0, -mainFontSize * 0.14, mTrack, align);
      if (subRendered) {
        ctx.font = getFontString(600, subFontSize, 'Segoe UI');
        ctx.fillStyle = hexToRgba(primaryCol, 0.62);
        drawTrackedText(ctx, subRendered, 0, mainFontSize * 0.64, sTrack, align);
      }
      break;
    }

    // ── VIRAL HOOKS & KINETIC ENGINES ──────────────────────────────────────────
    case 'marker_highlighter': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.2 * subFontSize;
      ctx.font = getFontString(900, mainFontSize, st.fontFamily);
      const mainW = measureHeadline(mTrack);
      const padX = mainFontSize * 0.42;
      const barW = mainW + padX * 2;
      const barH = mainFontSize * 1.28 + headlineExtraH;
      boxW = Math.min(maxTextW, barW + 24);
      boxH = mainFontSize * 2.4 + headlineExtraH;

      const sweep = easeOutExpo(phase.inP) * (1 - phase.outP);
      ctx.globalAlpha *= phase.visAlpha;

      // Sweeping hand-drawn tilted marker highlight strip behind text
      ctx.save();
      ctx.rotate(-0.018);
      ctx.fillStyle = accentCol;
      roundRectPath(ctx, -barW / 2, -barH / 2 - mainFontSize * 0.14, barW * sweep, barH, mainFontSize * 0.12);
      ctx.fill();
      ctx.restore();

      ctx.font = getFontString(900, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      drawHeadline(0, -mainFontSize * 0.14, mainW, mTrack);

      if (subRendered) {
        ctx.font = getFontString(700, subFontSize, subFontFamily);
        applyShadow(subFontSize * 0.3, 0.8);
        ctx.fillStyle = '#FFFFFF';
        drawSubtitle(mainFontSize * 0.82, sTrack, mainW);
      }
      break;
    }

    case 'staggered_stack': {
      const mTrack = trackingEm * mainFontSize;
      const lines = (mainText || '').split('\n').filter((l) => l.trim().length > 0);
      const lineH = mainFontSize * 1.08;
      ctx.font = getFontString(900, mainFontSize, st.fontFamily);
      const widest = Math.max(...lines.map((l) => measureTrackedText(ctx, l, mTrack)), mainFontSize * 3);
      boxW = Math.min(maxTextW, widest + mainFontSize * 0.6);
      boxH = lines.length * lineH + mainFontSize * 1.1;

      ctx.globalAlpha *= 1 - phase.outP;
      const topY = -((lines.length - 1) * lineH) / 2 - (subRendered ? mainFontSize * 0.25 : 0);

      lines.forEach((ln, i) => {
        const delay = (i / Math.max(1, lines.length)) * 0.55;
        const lp = easeOutBack(clamp01((phase.inP - delay) / Math.max(0.2, 1 - delay)));
        ctx.save();
        ctx.globalAlpha *= clamp01(lp * 1.4);
        const y = topY + i * lineH + (1 - lp) * mainFontSize * 0.55;
        ctx.translate(0, y);
        const sc = 0.82 + 0.18 * lp;
        ctx.scale(sc, sc);
        ctx.font = getFontString(900, mainFontSize, st.fontFamily);
        applyShadow(mainFontSize * 0.25, 0.8);
        ctx.fillStyle = i === lines.length - 1 ? accentCol : primaryCol;
        drawTrackedText(ctx, ln, 0, 0, mTrack, align);
        ctx.restore();
      });

      if (subRendered) {
        ctx.font = getFontString(700, subFontSize, subFontFamily);
        ctx.fillStyle = primaryCol;
        drawTrackedText(ctx, subRendered, 0, topY + lines.length * lineH + mainFontSize * 0.15, 0.18 * subFontSize, align);
      }
      break;
    }

    case 'big_stat_slam': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.16 * subFontSize;
      ctx.font = getFontString(900, mainFontSize, st.fontFamily || 'Impact');
      const mainW = measureHeadline(mTrack);
      ctx.font = getFontString(700, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;
      boxW = Math.min(canvasW * 0.92, Math.max(mainW, subW) + mainFontSize);
      boxH = mainFontSize * 2.15 + headlineExtraH;

      const slam = 1.45 - 0.45 * easeOutExpo(phase.inP);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.scale(slam, slam);

      ctx.font = getFontString(900, mainFontSize, st.fontFamily || 'Impact');
      applyShadow(mainFontSize * 0.28, 0.85);
      ctx.fillStyle = primaryCol;
      drawHeadline(0, -mainFontSize * 0.16, mainW, mTrack);

      if (subRendered) {
        clearShadow();
        const pillW = subW + subFontSize * 1.8;
        const pillH = subFontSize * 1.85;
        const py = mainFontSize * 0.68 + headlineExtraH / 2;
        ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(10,12,16,0.82)';
        roundRectPath(ctx, -pillW / 2, py - pillH / 2, pillW, pillH, pillH / 2);
        ctx.fill();
        ctx.font = getFontString(700, subFontSize, subFontFamily);
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, 0, py, sTrack, 'center');
      }
      break;
    }

    case 'glitch_slice': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(900, mainFontSize, st.fontFamily || 'Impact');
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      boxW = Math.min(maxTextW, mainW + mainFontSize);
      boxH = mainFontSize * 2.2;

      ctx.globalAlpha *= phase.visAlpha;
      const burst = phase.inP < 0.7 || Math.sin(localMs * 0.015) > 0.82 ? 1 : 0.15;
      const dx1 = Math.sin(localMs * 0.08) * mainFontSize * 0.14 * burst;
      const dx2 = Math.cos(localMs * 0.11) * mainFontSize * 0.12 * burst;

      // Top half slice with RGB glitch offset
      ctx.save();
      ctx.beginPath();
      ctx.rect(-boxW, -mainFontSize, boxW * 2, mainFontSize * 0.92);
      ctx.clip();
      ctx.font = getFontString(900, mainFontSize, st.fontFamily || 'Impact');
      ctx.fillStyle = 'rgba(56, 189, 248, 0.85)';
      drawTrackedText(ctx, mainText, dx1 - 4, -mainFontSize * 0.12, mTrack, align);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, dx1, -mainFontSize * 0.12, mTrack, align);
      ctx.restore();

      // Bottom half slice with opposite offset
      ctx.save();
      ctx.beginPath();
      ctx.rect(-boxW, -mainFontSize * 0.08, boxW * 2, mainFontSize * 1.1);
      ctx.clip();
      ctx.font = getFontString(900, mainFontSize, st.fontFamily || 'Impact');
      ctx.fillStyle = hexToRgba(accentCol, 0.9);
      drawTrackedText(ctx, mainText, dx2 + 4, -mainFontSize * 0.12, mTrack, align);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, dx2, -mainFontSize * 0.12, mTrack, align);
      ctx.restore();

      if (subRendered) {
        ctx.font = getFontString(700, subFontSize, 'Consolas');
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, 0, mainFontSize * 0.68, 0.2 * subFontSize, align);
      }
      break;
    }

    case 'stamp_classified': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(900, mainFontSize, st.fontFamily || 'Impact');
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      const padX = mainFontSize * 0.45;
      const w = mainW + padX * 2;
      const h = mainFontSize * 1.48;
      boxW = w + 30;
      boxH = h + mainFontSize;

      const slam = 2.1 - 1.1 * easeOutExpo(phase.inP);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.rotate(-0.11);
      ctx.scale(slam, slam);

      if (bgCol && bgCol !== 'transparent') {
        ctx.fillStyle = bgCol;
        roundRectPath(ctx, -w / 2, -h / 2, w, h, mainFontSize * 0.1);
        ctx.fill();
      }
      ctx.strokeStyle = accentCol;
      ctx.lineWidth = Math.max(4, mainFontSize * 0.085);
      roundRectPath(ctx, -w / 2, -h / 2, w, h, mainFontSize * 0.1);
      ctx.stroke();

      ctx.font = getFontString(900, mainFontSize, st.fontFamily || 'Impact');
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, 0, 2, mTrack, 'center');

      if (subRendered) {
        ctx.font = getFontString(700, subFontSize, 'Consolas');
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, 0, h / 2 + subFontSize * 1.15, 0.2 * subFontSize, 'center');
      }
      break;
    }

    case 'outline_knockout': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(900, mainFontSize, st.fontFamily || 'Impact');
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      boxW = Math.min(canvasW * 0.92, mainW + mainFontSize);
      boxH = mainFontSize * 2.8;

      const spread = easeOutExpo(phase.inP) * mainFontSize * 0.72 * (1 - phase.outP);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.font = getFontString(900, mainFontSize, st.fontFamily || 'Impact');
      ctx.lineWidth = Math.max(2, mainFontSize * 0.032);
      ctx.strokeStyle = hexToRgba(accentCol, 0.55);
      drawTrackedText(ctx, mainText, 0, -spread, mTrack, align, 'stroke');
      drawTrackedText(ctx, mainText, 0, spread, mTrack, align, 'stroke');

      applyShadow(mainFontSize * 0.25, 0.8);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, 0, 0, mTrack, align, 'fill');

      if (subRendered) {
        ctx.font = getFontString(700, subFontSize, subFontFamily);
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, 0, spread + mainFontSize * 0.68, 0.22 * subFontSize, align);
      }
      break;
    }

    case 'split_tone_hook': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(900, mainFontSize, st.fontFamily);
      const words = mainText.split(/\s+/).filter(Boolean);
      const spW = ctx.measureText(' ').width + mTrack;
      const totalW =
        words.reduce((acc, w) => acc + measureTrackedText(ctx, w, mTrack), 0) +
        spW * Math.max(0, words.length - 1);
      const padX = mainFontSize * 0.65;
      const pillW = totalW + padX * 2;
      const pillH = mainFontSize * 1.55;
      const fitS = applyAutoFitScale(ctx, pillW, canvasW * 0.9);
      boxW = pillW * fitS;
      boxH = (pillH + mainFontSize) * fitS;

      const s = 0.86 + 0.14 * easeOutBack(phase.inP);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.scale(s, s);

      if (bgCol && bgCol !== 'transparent') {
        ctx.fillStyle = bgCol;
        roundRectPath(ctx, -pillW / 2, -pillH / 2, pillW, pillH, mainFontSize * 0.2);
        ctx.fill();
      }

      let curX = -totalW / 2;
      ctx.font = getFontString(900, mainFontSize, st.fontFamily);
      applyShadow(mainFontSize * 0.2, 0.75);
      words.forEach((w, idx) => {
        ctx.fillStyle = idx % 2 === 1 ? accentCol : primaryCol;
        const ww = drawTrackedText(ctx, w, curX, 0, mTrack, 'left');
        curX += ww + spW;
      });

      if (subRendered) {
        ctx.font = getFontString(700, subFontSize, subFontFamily);
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, 0, -pillH / 2 - subFontSize * 0.9, 0.22 * subFontSize, 'center');
      }
      break;
    }

    case 'tape_strip_title': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(900, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      const w = mainW + mainFontSize * 1.4;
      const h = mainFontSize * 1.65;
      boxW = w + 24;
      boxH = h + mainFontSize;

      const unroll = easeOutExpo(phase.inP) * (1 - phase.outP);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.rotate(-0.04);

      ctx.save();
      ctx.beginPath();
      ctx.rect(-w / 2, -h / 2, w * unroll, h);
      ctx.clip();
      applyShadow(mainFontSize * 0.3, 0.45);
      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : '#F8FAFC';
      ctx.fillRect(-w / 2, -h / 2, w, h);
      clearShadow();
      ctx.font = getFontString(900, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, 0, 2, mTrack, 'center');
      ctx.restore();

      if (subRendered) {
        ctx.font = getFontString(700, subFontSize, 'Consolas');
        applyShadow(subFontSize * 0.3, 0.8);
        ctx.fillStyle = '#FFFFFF';
        drawTrackedText(ctx, subRendered, 0, h / 2 + subFontSize * 1.1, 0.2 * subFontSize, 'center');
      }
      break;
    }

    case 'comic_pop_burst': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(900, mainFontSize, st.fontFamily || 'Impact');
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      const w = mainW + mainFontSize * 1.1;
      const h = mainFontSize * 1.55;
      boxW = w + 30;
      boxH = h + mainFontSize;

      const pop = easeOutBack(phase.inP) * (1 - phase.outP * 0.2);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.rotate(-0.045);
      ctx.scale(pop, pop);

      const shOff = Math.max(6, mainFontSize * 0.12);
      // Hard neo-brutalist black offset shadow
      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : '#0C0D0F';
      roundRectPath(ctx, -w / 2 + shOff, -h / 2 + shOff, w, h, mainFontSize * 0.16);
      ctx.fill();

      // Solid accent sticker card + crisp thick ink outline
      ctx.fillStyle = accentCol;
      roundRectPath(ctx, -w / 2, -h / 2, w, h, mainFontSize * 0.16);
      ctx.fill();
      ctx.strokeStyle = '#0C0D0F';
      ctx.lineWidth = Math.max(3.5, mainFontSize * 0.065);
      ctx.stroke();

      ctx.font = getFontString(900, mainFontSize, st.fontFamily || 'Impact');
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, 0, 2, mTrack, 'center');

      if (subRendered) {
        ctx.font = getFontString(800, subFontSize, subFontFamily);
        applyShadow(subFontSize * 0.25, 0.85);
        ctx.fillStyle = '#FFFFFF';
        drawTrackedText(ctx, subRendered, 0, h / 2 + subFontSize * 1.25, 0.16 * subFontSize, 'center');
      }
      break;
    }

    case 'countdown_reveal': {
      boxW = mainFontSize * 4.5;
      boxH = mainFontSize * 3.0;
      ctx.globalAlpha *= phase.visAlpha;
      const p = phase.progress;
      const r = mainFontSize * 1.15;

      if (p < 0.72) {
        const stepP = (p / 0.72) * 3; // 0..3
        const num = Math.max(1, 3 - Math.floor(stepP));
        const frac = stepP - Math.floor(stepP);
        const pop = 1.25 - 0.25 * easeOutExpo(frac);

        if (bgCol && bgCol !== 'transparent') {
          ctx.fillStyle = bgCol;
          ctx.beginPath();
          ctx.arc(0, 0, r, 0, Math.PI * 2);
          ctx.fill();
        }
        // Sweeping radial progress arc
        ctx.strokeStyle = 'rgba(255,255,255,0.18)';
        ctx.lineWidth = Math.max(4, mainFontSize * 0.08);
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = accentCol;
        ctx.beginPath();
        ctx.arc(0, 0, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (1 - frac));
        ctx.stroke();

        ctx.save();
        ctx.scale(pop, pop);
        ctx.font = getFontString(900, mainFontSize * 1.25, st.fontFamily || 'Impact');
        applyShadow();
        ctx.fillStyle = primaryCol;
        drawTrackedText(ctx, String(num), 0, 3, 0, 'center');
        ctx.restore();
      } else {
        const revealP = easeOutBack(clamp01((p - 0.72) / 0.16));
        ctx.scale(revealP, revealP);
        ctx.font = getFontString(900, mainFontSize, st.fontFamily || 'Impact');
        applyShadow();
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, mainText, 0, 0, trackingEm * mainFontSize, 'center');
      }
      break;
    }

    case 'warning_hazard': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(900, mainFontSize, st.fontFamily || 'Impact');
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      const cardW = mainW + mainFontSize * 1.6;
      const stripeH = Math.max(8, mainFontSize * 0.2);
      const cardH = mainFontSize * 1.9 + stripeH * 2;
      const fitS = applyAutoFitScale(ctx, cardW, canvasW * 0.9);
      boxW = cardW * fitS;
      boxH = cardH * fitS;

      const s = 0.88 + 0.12 * easeOutBack(phase.inP);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.scale(s, s);

      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : '#0B0C10';
      ctx.fillRect(-cardW / 2, -cardH / 2, cardW, cardH);

      const drawStripes = (sy: number) => {
        ctx.save();
        ctx.beginPath();
        ctx.rect(-cardW / 2, sy, cardW, stripeH);
        ctx.clip();
        ctx.fillStyle = accentCol;
        ctx.fillRect(-cardW / 2, sy, cardW, stripeH);
        ctx.fillStyle = '#0B0C10';
        const sw = stripeH * 1.1;
        for (let sx = -cardW / 2 - stripeH; sx < cardW / 2 + stripeH; sx += sw * 2) {
          ctx.beginPath();
          ctx.moveTo(sx, sy + stripeH);
          ctx.lineTo(sx + sw, sy + stripeH);
          ctx.lineTo(sx + sw + stripeH * 0.8, sy);
          ctx.lineTo(sx + stripeH * 0.8, sy);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      };
      drawStripes(-cardH / 2);
      drawStripes(cardH / 2 - stripeH);

      ctx.font = getFontString(900, mainFontSize, st.fontFamily || 'Impact');
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, 0, subRendered ? -mainFontSize * 0.16 : 0, mTrack, align);
      if (subRendered) {
        ctx.font = getFontString(700, subFontSize, 'Consolas');
        ctx.fillStyle = '#FFFFFF';
        drawTrackedText(ctx, subRendered, 0, mainFontSize * 0.56, 0.22 * subFontSize, align);
      }
      break;
    }

    // ── NEW LOWER THIRD ENGINES ────────────────────────────────────────────────
    case 'lt_location_pin': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.1 * subFontSize;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize, 'Consolas');
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;

      const pinZone = mainFontSize * 1.45;
      const padX = mainFontSize * 0.55;
      const cardW = pinZone + Math.max(mainW, subW) + padX * 1.4;
      const cardH = mainFontSize * 2.15;
      boxW = cardW;
      boxH = cardH;
      boxOffsetX = cardW / 2;

      const slideX = -(1 - easeOutExpo(phase.inP)) * mainFontSize * 1.4;
      ctx.globalAlpha *= phase.visAlpha;
      ctx.translate(slideX, 0);

      if (bgCol && bgCol !== 'transparent') {
        ctx.fillStyle = bgCol;
        roundRectPath(ctx, 0, -cardH / 2, cardW, cardH, mainFontSize * 0.22);
        ctx.fill();
        ctx.strokeStyle = hexToRgba(accentCol, 0.4);
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }

      // Pulsing radar ring + crisp map pin
      const pcx = pinZone * 0.52;
      const pulse = (localMs % 1400) / 1400;
      ctx.strokeStyle = hexToRgba(accentCol, (1 - pulse) * 0.85);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(pcx, 0, mainFontSize * (0.25 + pulse * 0.35), 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = accentCol;
      ctx.beginPath();
      ctx.arc(pcx, -mainFontSize * 0.1, mainFontSize * 0.24, Math.PI, 0);
      ctx.lineTo(pcx, mainFontSize * 0.35);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#0C0D0F';
      ctx.beginPath();
      ctx.arc(pcx, -mainFontSize * 0.1, mainFontSize * 0.09, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, pinZone, subRendered ? -mainFontSize * 0.28 : 0, mTrack, 'left');
      if (subRendered) {
        ctx.font = getFontString(600, subFontSize, 'Consolas');
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, pinZone, mainFontSize * 0.46, sTrack, 'left');
      }
      break;
    }

    case 'lt_dual_ribbon': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.12 * subFontSize;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;

      const skew = mainFontSize * 0.45;
      const accentW = mainFontSize * 0.42;
      const bodyW = Math.max(mainW, subW) + skew + mainFontSize * 1.25;
      const cardH = mainFontSize * 2.05;
      const totalRibbonW = accentW + bodyW + skew;
      const fitS = applyAutoFitScale(ctx, totalRibbonW, canvasW * 0.88);
      boxW = totalRibbonW * fitS;
      boxH = cardH * fitS;
      boxOffsetX = boxW / 2;

      const slideP = easeOutExpo(phase.inP) * (1 - phase.outP);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.translate(-(1 - slideP) * mainFontSize * 2.2, 0);

      // Slanted accent stripe
      ctx.fillStyle = accentCol;
      ctx.beginPath();
      ctx.moveTo(skew, -cardH / 2);
      ctx.lineTo(skew + accentW, -cardH / 2);
      ctx.lineTo(accentW, cardH / 2);
      ctx.lineTo(0, cardH / 2);
      ctx.closePath();
      ctx.fill();

      // Slanted dark body ribbon
      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(14,16,22,0.9)';
      ctx.beginPath();
      ctx.moveTo(skew + accentW + 3, -cardH / 2);
      ctx.lineTo(skew + accentW + bodyW, -cardH / 2);
      ctx.lineTo(accentW + bodyW, cardH / 2);
      ctx.lineTo(accentW + 3, cardH / 2);
      ctx.closePath();
      ctx.fill();

      const tx = accentW + skew * 0.85 + mainFontSize * 0.35;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, tx, subRendered ? -mainFontSize * 0.28 : 0, mTrack, 'left');
      if (subRendered) {
        ctx.font = getFontString(600, subFontSize, subFontFamily);
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, tx, mainFontSize * 0.46, sTrack, 'left');
      }
      break;
    }

    case 'lt_editorial_serif': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.22 * subFontSize;
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily || 'Georgia');
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize * 0.9, 'Segoe UI');
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;

      const padX = mainFontSize * 0.65;
      const cardW = Math.max(mainW, subW) + padX * 2;
      const cardH = mainFontSize * 2.2;
      boxW = cardW;
      boxH = cardH;
      boxOffsetX = cardW / 2;

      const reveal = easeOutExpo(phase.inP) * (1 - phase.outP);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, -cardH / 2 - 4, cardW * reveal + 4, cardH + 8);
      ctx.clip();

      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(250,249,246,0.94)';
      ctx.fillRect(0, -cardH / 2, cardW, cardH);
      ctx.fillStyle = accentCol;
      ctx.fillRect(0, cardH / 2 - Math.max(3, mainFontSize * 0.08), cardW, Math.max(3, mainFontSize * 0.08));

      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily || 'Georgia');
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, padX, subRendered ? -mainFontSize * 0.28 : 0, mTrack, 'left');
      if (subRendered) {
        ctx.font = getFontString(600, subFontSize * 0.9, 'Segoe UI');
        ctx.fillStyle = hexToRgba(primaryCol, 0.65);
        drawTrackedText(ctx, subRendered, padX, mainFontSize * 0.46, sTrack, 'left');
      }
      ctx.restore();
      break;
    }

    case 'lt_corner_bracket': {
      const mTrack = trackingEm * mainFontSize;
      const sTrack = 0.14 * subFontSize;
      ctx.font = getFontString(700, mainFontSize, st.fontFamily || 'Consolas');
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize, subFontFamily || 'Consolas');
      const subW = subRendered ? measureTrackedText(ctx, subRendered, sTrack) : 0;

      const padX = mainFontSize * 0.55;
      const cardW = Math.max(mainW, subW) + padX * 2;
      const cardH = mainFontSize * 2.15;
      boxW = cardW;
      boxH = cardH;
      boxOffsetX = cardW / 2;

      const p = easeOutExpo(phase.inP) * (1 - phase.outP);
      ctx.globalAlpha *= phase.visAlpha;

      if (bgCol && bgCol !== 'transparent') {
        ctx.fillStyle = bgCol;
        ctx.fillRect(0, -cardH / 2, cardW * p, cardH);
      }

      // Crisp [ and ] accent tech brackets
      const br = mainFontSize * 0.3;
      const lw = Math.max(2.5, mainFontSize * 0.06);
      ctx.strokeStyle = accentCol;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(br, -cardH / 2); ctx.lineTo(0, -cardH / 2); ctx.lineTo(0, cardH / 2); ctx.lineTo(br, cardH / 2);
      const rx = cardW * p;
      ctx.moveTo(rx - br, -cardH / 2); ctx.lineTo(rx, -cardH / 2); ctx.lineTo(rx, cardH / 2); ctx.lineTo(rx - br, cardH / 2);
      ctx.stroke();

      ctx.font = getFontString(700, mainFontSize, st.fontFamily || 'Consolas');
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, padX, subRendered ? -mainFontSize * 0.28 : 0, mTrack, 'left');
      if (subRendered) {
        ctx.font = getFontString(600, subFontSize, subFontFamily || 'Consolas');
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, padX, mainFontSize * 0.46, sTrack, 'left');
      }
      break;
    }

    // ── UI, TECH & FILMMAKER HUD ENGINES ───────────────────────────────────────
    case 'ui_glass_notif': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(700, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(400, mainFontSize * 0.82, st.fontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, 0) : 0;

      const iconSize = mainFontSize * 1.45;
      const padX = mainFontSize * 0.6;
      const cardW = iconSize + Math.max(mainW, subW) + padX * 2.85;
      const cardH = mainFontSize * 2.7;
      const fitS = applyAutoFitScale(ctx, cardW, canvasW * 0.92);
      boxW = cardW * fitS;
      boxH = cardH * fitS;

      const dropY = -(1 - easeOutBack(phase.inP)) * cardH * 1.2 - phase.outP * cardH;
      ctx.globalAlpha *= phase.visAlpha;
      ctx.translate(0, dropY);

      applyShadow(mainFontSize * 0.6, 0.55);
      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(20,24,34,0.88)';
      roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, cardH * 0.28);
      ctx.fill();
      clearShadow();
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // App icon rounded square
      const ix = -cardW / 2 + padX;
      ctx.fillStyle = accentCol;
      roundRectPath(ctx, ix, -iconSize / 2, iconSize, iconSize, iconSize * 0.26);
      ctx.fill();
      // White chat dot inside icon
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(ix + iconSize / 2, 0, iconSize * 0.22, 0, Math.PI * 2);
      ctx.fill();

      const tx = ix + iconSize + padX * 0.7;
      ctx.font = getFontString(700, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, tx, subRendered ? -mainFontSize * 0.42 : 0, mTrack, 'left');
      if (subRendered) {
        ctx.font = getFontString(400, mainFontSize * 0.78, st.fontFamily);
        ctx.fillStyle = 'rgba(226,232,240,0.85)';
        drawTrackedText(ctx, subRendered, tx, mainFontSize * 0.46, 0, 'left');
      }
      break;
    }

    case 'ui_pointer_callout': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, 0.1 * subFontSize) : 0;

      const armX = mainFontSize * 2.1;
      const armY = -mainFontSize * 1.4;
      const padX = mainFontSize * 0.55;
      const cardW = Math.max(mainW, subW) + padX * 2;
      const cardH = mainFontSize * 2.05;
      boxW = armX + cardW + mainFontSize;
      boxH = cardH + Math.abs(armY) + mainFontSize;
      boxOffsetX = (armX + cardW) * 0.38;

      const lineP = easeOutExpo(clamp01(phase.inP / 0.6)) * (1 - phase.outP);
      const boxP = easeOutExpo(clamp01((phase.inP - 0.32) / 0.68)) * (1 - phase.outP);
      ctx.globalAlpha *= phase.visAlpha;

      // Target anchor dot + outer ring at (0,0)
      ctx.strokeStyle = hexToRgba(accentCol, 0.65);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, mainFontSize * 0.34 * lineP, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = accentCol;
      ctx.beginPath();
      ctx.arc(0, 0, mainFontSize * 0.16, 0, Math.PI * 2);
      ctx.fill();

      // Angled elbow leader line
      ctx.strokeStyle = accentCol;
      ctx.lineWidth = Math.max(2, mainFontSize * 0.06);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(armX * 0.55 * lineP, armY * lineP);
      ctx.lineTo(armX * lineP, armY * lineP);
      ctx.stroke();

      // Callout box at tip of leader line
      if (boxP > 0.02) {
        ctx.save();
        ctx.globalAlpha *= boxP;
        const bx = armX;
        const by = armY - cardH / 2;
        ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(12,14,18,0.88)';
        roundRectPath(ctx, bx, by, cardW, cardH, mainFontSize * 0.18);
        ctx.fill();
        ctx.strokeStyle = hexToRgba(accentCol, 0.7);
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.font = getFontString(800, mainFontSize, st.fontFamily);
        ctx.fillStyle = primaryCol;
        drawTrackedText(ctx, mainText, bx + padX, armY - (subRendered ? mainFontSize * 0.28 : 0), mTrack, 'left');
        if (subRendered) {
          ctx.font = getFontString(600, subFontSize, subFontFamily);
          ctx.fillStyle = accentCol;
          drawTrackedText(ctx, subRendered, bx + padX, armY + mainFontSize * 0.44, 0.1 * subFontSize, 'left');
        }
        ctx.restore();
      }
      break;
    }

    case 'ui_now_playing': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, 0.12 * subFontSize) : 0;

      const eqZone = mainFontSize * 1.5;
      const padX = mainFontSize * 0.55;
      const cardW = eqZone + Math.max(mainW, subW) + padX * 1.5;
      const cardH = mainFontSize * 2.15;
      boxW = cardW;
      boxH = cardH;
      boxOffsetX = cardW / 2;

      const slideY = (1 - easeOutExpo(phase.inP)) * mainFontSize * 0.8;
      ctx.globalAlpha *= phase.visAlpha;
      ctx.translate(0, slideY);

      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(12,15,20,0.84)';
      roundRectPath(ctx, 0, -cardH / 2, cardW, cardH, cardH * 0.26);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // 4 animated dancing equalizer bars
      const bw = Math.max(3, mainFontSize * 0.14);
      const gap = bw * 0.75;
      const startX = padX * 0.7;
      ctx.fillStyle = accentCol;
      for (let b = 0; b < 4; b++) {
        const wave = 0.28 + 0.72 * Math.abs(Math.sin(localMs * 0.0065 + b * 1.35));
        const bh = mainFontSize * 1.05 * wave;
        roundRectPath(ctx, startX + b * (bw + gap), mainFontSize * 0.52 - bh, bw, bh, bw / 2);
        ctx.fill();
      }

      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, eqZone + padX * 0.3, subRendered ? -mainFontSize * 0.26 : 0, mTrack, 'left');
      if (subRendered) {
        ctx.font = getFontString(600, subFontSize, subFontFamily);
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, eqZone + padX * 0.3, mainFontSize * 0.48, 0.12 * subFontSize, 'left');
      }
      break;
    }

    case 'ui_camera_hud': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(700, mainFontSize, st.fontFamily || 'Consolas');
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize, subFontFamily || 'Consolas');
      const subW = subRendered ? measureTrackedText(ctx, subRendered, 0.1 * subFontSize) : 0;

      const recZone = mainFontSize * 1.8;
      const padX = mainFontSize * 0.55;
      const cardW = recZone + Math.max(mainW, subW) + padX * 1.3;
      const cardH = mainFontSize * 2.15;
      boxW = cardW;
      boxH = cardH;
      boxOffsetX = cardW / 2;

      ctx.globalAlpha *= phase.visAlpha;
      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(8,10,14,0.7)';
      roundRectPath(ctx, 0, -cardH / 2, cardW, cardH, mainFontSize * 0.16);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Blinking REC dot
      const blink = 0.35 + 0.65 * Math.abs(Math.sin(localMs * 0.005));
      ctx.fillStyle = hexToRgba(accentCol, blink);
      ctx.beginPath();
      ctx.arc(padX * 0.85, 0, Math.max(4, mainFontSize * 0.18), 0, Math.PI * 2);
      ctx.fill();
      ctx.font = getFontString(800, mainFontSize * 0.58, 'Consolas');
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, 'REC', padX * 1.35, 1, 0.04 * mainFontSize, 'left');

      ctx.font = getFontString(700, mainFontSize, st.fontFamily || 'Consolas');
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, recZone + padX * 0.4, subRendered ? -mainFontSize * 0.28 : 0, mTrack, 'left');
      if (subRendered) {
        ctx.font = getFontString(600, subFontSize, subFontFamily || 'Consolas');
        ctx.fillStyle = 'rgba(226,232,240,0.75)';
        drawTrackedText(ctx, subRendered, recZone + padX * 0.4, mainFontSize * 0.46, 0.1 * subFontSize, 'left');
      }
      break;
    }

    case 'ui_vs_split': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      const wL = measureTrackedText(ctx, mainText, mTrack);
      const wR = measureTrackedText(ctx, subRendered || 'AFTER', mTrack);
      const padX = mainFontSize * 0.65;
      const gap = mainFontSize * 0.85;
      const pillH = mainFontSize * 1.6;
      const pillWL = wL + padX * 2;
      const pillWR = wR + padX * 2;
      boxW = pillWL + pillWR + gap;
      boxH = pillH;

      const slide = (1 - easeOutExpo(phase.inP)) * mainFontSize * 0.9;
      ctx.globalAlpha *= phase.visAlpha;

      // Left badge
      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(12,14,18,0.86)';
      roundRectPath(ctx, -gap / 2 - pillWL - slide, -pillH / 2, pillWL, pillH, pillH / 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.2)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, -gap / 2 - pillWL / 2 - slide, 1, mTrack, 'center');

      // Right badge
      ctx.fillStyle = accentCol;
      roundRectPath(ctx, gap / 2 + slide, -pillH / 2, pillWR, pillH, pillH / 2);
      ctx.fill();
      ctx.fillStyle = '#0C0D0F';
      drawTrackedText(ctx, subRendered || 'AFTER', gap / 2 + pillWR / 2 + slide, 1, mTrack, 'center');
      break;
    }

    case 'ui_search_bar': {
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      const fullW = measureTrackedText(ctx, mainText, 0);
      const btnW = mainFontSize * 2.4;
      const cardW = Math.max(mainFontSize * 1.85 + fullW + btnW + mainFontSize * 1.0, mainFontSize * 10.5);
      const cardH = mainFontSize * 1.95;
      const fitS = applyAutoFitScale(ctx, cardW, canvasW * 0.9);
      boxW = cardW * fitS;
      boxH = cardH * fitS;

      const s = 0.92 + 0.08 * easeOutExpo(phase.inP);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.scale(s, s);

      applyShadow(mainFontSize * 0.5, 0.45);
      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(255,255,255,0.96)';
      roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, cardH / 2);
      ctx.fill();
      clearShadow();

      // Magnifying glass vector icon on left
      const gx = -cardW / 2 + mainFontSize * 0.95;
      const gr = mainFontSize * 0.3;
      ctx.strokeStyle = '#64748B';
      ctx.lineWidth = Math.max(2.2, mainFontSize * 0.075);
      ctx.beginPath();
      ctx.arc(gx, -mainFontSize * 0.06, gr, 0, Math.PI * 2);
      ctx.moveTo(gx + gr * 0.72, gr * 0.65);
      ctx.lineTo(gx + gr * 1.45, gr * 1.38);
      ctx.stroke();

      // Live typing query text
      const chars = Math.max(1, Math.round(mainText.length * clamp01(phase.inP * 1.05)));
      const typed = mainText.slice(0, chars);
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      const tx = -cardW / 2 + mainFontSize * 1.85;
      const tw = drawTrackedText(ctx, typed, tx, 1, 0, 'left');

      if (Math.floor(localMs / 380) % 2 === 0) {
        ctx.fillStyle = accentCol;
        ctx.fillRect(tx + tw + 3, -mainFontSize * 0.45, Math.max(2, mainFontSize * 0.06), mainFontSize * 0.9);
      }

      // Search pill button on right
      const btnH = cardH * 0.66;
      ctx.fillStyle = accentCol;
      roundRectPath(ctx, cardW / 2 - btnW - mainFontSize * 0.28, -btnH / 2, btnW, btnH, btnH / 2);
      ctx.fill();
      ctx.font = getFontString(700, mainFontSize * 0.44, st.fontFamily);
      ctx.fillStyle = '#0C0D0F';
      drawTrackedText(ctx, subRendered || 'SEARCH', cardW / 2 - btnW / 2 - mainFontSize * 0.28, 1, 0.06 * mainFontSize, 'center');
      break;
    }

    case 'ui_chat_bubble': {
      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, 0);
      const padX = mainFontSize * 0.75;
      const cardW = mainW + padX * 2;
      const cardH = mainFontSize * 1.8;
      const fitS = applyAutoFitScale(ctx, cardW, canvasW * 0.9);
      boxW = cardW * fitS;
      boxH = (cardH + subFontSize * 1.8) * fitS;

      const pop = easeOutBack(phase.inP) * (1 - phase.outP * 0.15);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.scale(pop, pop);

      if (subRendered) {
        ctx.font = getFontString(700, subFontSize, subFontFamily);
        applyShadow(subFontSize * 0.25, 0.8);
        ctx.fillStyle = '#E2E8F0';
        drawTrackedText(ctx, subRendered, -cardW / 2 + mainFontSize * 0.25, -cardH / 2 - subFontSize * 0.85, 0.1 * subFontSize, 'left');
        clearShadow();
      }

      applyShadow(mainFontSize * 0.35, 0.45);
      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : accentCol;
      roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, cardH * 0.42);
      ctx.fill();
      clearShadow();

      ctx.font = getFontString(weightMain, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, 0, 1, 0, 'center');
      break;
    }

    case 'ui_progress_step': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, 0.12 * subFontSize) : 0;

      const padX = mainFontSize * 0.6;
      const cardW = Math.max(mainW, subW) + padX * 2;
      const cardH = mainFontSize * 2.25;
      boxW = cardW;
      boxH = cardH;
      boxOffsetX = cardW / 2;

      const slideX = -(1 - easeOutExpo(phase.inP)) * mainFontSize * 1.2;
      ctx.globalAlpha *= phase.visAlpha;
      ctx.translate(slideX, 0);

      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(12,14,18,0.86)';
      roundRectPath(ctx, 0, -cardH / 2, cardW, cardH, mainFontSize * 0.2);
      ctx.fill();

      // Animated progress fill bar along bottom of pill
      const barH = Math.max(4, mainFontSize * 0.12);
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fillRect(padX, cardH / 2 - barH - 4, cardW - padX * 2, barH);
      ctx.fillStyle = accentCol;
      ctx.fillRect(padX, cardH / 2 - barH - 4, (cardW - padX * 2) * easeOutExpo(phase.inP), barH);

      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, padX, -mainFontSize * 0.34, mTrack, 'left');
      if (subRendered) {
        ctx.font = getFontString(600, subFontSize, subFontFamily);
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, padX, mainFontSize * 0.34, 0.12 * subFontSize, 'left');
      }
      break;
    }

    case 'ui_rating_stars': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      const cardW = Math.max(mainW, mainFontSize * 6.5) + mainFontSize * 1.6;
      const cardH = mainFontSize * 2.85;
      const fitS = applyAutoFitScale(ctx, cardW, canvasW * 0.9);
      boxW = cardW * fitS;
      boxH = cardH * fitS;

      const s = 0.88 + 0.12 * easeOutBack(phase.inP);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.scale(s, s);

      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(12,14,18,0.88)';
      roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, mainFontSize * 0.24);
      ctx.fill();
      ctx.strokeStyle = hexToRgba(accentCol, 0.55);
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // 5 animated popping stars along top row
      const starSpacing = mainFontSize * 0.85;
      for (let i = 0; i < 5; i++) {
        const sp = easeOutBack(clamp01((phase.inP - i * 0.12) / 0.4));
        const sx = (i - 2) * starSpacing;
        const sy = -mainFontSize * 0.68;
        ctx.save();
        ctx.translate(sx, sy);
        ctx.scale(sp, sp);
        ctx.font = getFontString(800, mainFontSize * 0.72, 'Segoe UI');
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, '★', 0, 0, 0, 'center');
        ctx.restore();
      }

      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, 0, mainFontSize * 0.16, mTrack, 'center');
      if (subRendered) {
        ctx.font = getFontString(600, subFontSize, subFontFamily);
        ctx.fillStyle = 'rgba(226,232,240,0.78)';
        drawTrackedText(ctx, subRendered, 0, mainFontSize * 0.84, 0.18 * subFontSize, 'center');
      }
      break;
    }

    case 'ui_scoreboard': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(900, mainFontSize, st.fontFamily || 'Impact');
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      const cardW = Math.max(mainW, mainFontSize * 6) + mainFontSize * 1.8;
      const cardH = mainFontSize * 2.25;
      const fitS = applyAutoFitScale(ctx, cardW, canvasW * 0.9);
      boxW = cardW * fitS;
      boxH = cardH * fitS;

      const drop = -(1 - easeOutExpo(phase.inP)) * cardH;
      ctx.globalAlpha *= phase.visAlpha;
      ctx.translate(0, drop);

      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(10,12,18,0.9)';
      roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, mainFontSize * 0.16);
      ctx.fill();
      ctx.fillStyle = accentCol;
      ctx.fillRect(-cardW / 2, -cardH / 2, cardW, Math.max(4, mainFontSize * 0.1));

      ctx.font = getFontString(900, mainFontSize, st.fontFamily || 'Impact');
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, 0, -mainFontSize * 0.16, mTrack, 'center');
      if (subRendered) {
        ctx.font = getFontString(700, subFontSize, 'Consolas');
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, 0, mainFontSize * 0.62, 0.16 * subFontSize, 'center');
      }
      break;
    }

    case 'ui_price_tag': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(900, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, 0.14 * subFontSize) : 0;
      const cardW = Math.max(mainW, subW) + mainFontSize * 1.9;
      const cardH = mainFontSize * 2.35;
      const fitS = applyAutoFitScale(ctx, cardW, canvasW * 0.9);
      boxW = cardW * fitS;
      boxH = cardH * fitS;

      const pop = easeOutBack(phase.inP) * (1 - phase.outP * 0.18);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.scale(pop, pop);

      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(10,14,16,0.9)';
      roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, mainFontSize * 0.24);
      ctx.fill();
      ctx.strokeStyle = accentCol;
      ctx.lineWidth = Math.max(2, mainFontSize * 0.055);
      ctx.stroke();

      ctx.font = getFontString(900, mainFontSize, st.fontFamily);
      ctx.fillStyle = accentCol;
      drawTrackedText(ctx, mainText, 0, subRendered ? -mainFontSize * 0.24 : 0, mTrack, 'center');
      if (subRendered) {
        ctx.font = getFontString(700, subFontSize, subFontFamily);
        ctx.fillStyle = primaryCol;
        drawTrackedText(ctx, subRendered, 0, mainFontSize * 0.56, 0.14 * subFontSize, 'center');
      }
      break;
    }

    // ── NEW EDITORIAL & CREDITS ENGINES ────────────────────────────────────────
    case 'editorial_newspaper': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(900, mainFontSize, st.fontFamily || 'Georgia');
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      const cardW = mainW + mainFontSize * 1.8;
      const cardH = mainFontSize * 2.55;
      const fitS = applyAutoFitScale(ctx, cardW, canvasW * 0.9);
      boxW = cardW * fitS;
      boxH = cardH * fitS;

      const s = 0.92 + 0.08 * easeOutExpo(phase.inP);
      ctx.globalAlpha *= phase.visAlpha;
      ctx.rotate(-0.014);
      ctx.scale(s, s);

      applyShadow(mainFontSize * 0.45, 0.55);
      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : '#F5EFE2';
      ctx.fillRect(-cardW / 2, -cardH / 2, cardW, cardH);
      clearShadow();

      // Top & bottom thin editorial newspaper rules
      ctx.fillStyle = hexToRgba(primaryCol, 0.35);
      ctx.fillRect(-cardW / 2 + 12, -cardH / 2 + 10, cardW - 24, 1.5);
      ctx.fillRect(-cardW / 2 + 12, cardH / 2 - 12, cardW - 24, 1.5);

      if (subRendered) {
        ctx.font = getFontString(700, subFontSize * 0.85, 'Segoe UI');
        ctx.fillStyle = hexToRgba(primaryCol, 0.65);
        drawTrackedText(ctx, subRendered, 0, -mainFontSize * 0.72, 0.22 * subFontSize, 'center');
      }

      ctx.font = getFontString(900, mainFontSize, st.fontFamily || 'Georgia');
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, 0, mainFontSize * 0.08, mTrack, align);

      // Sweeping red/accent documentary highlighter underline
      const ulW = mainW * easeOutExpo(clamp01((phase.inP - 0.2) / 0.8));
      ctx.fillStyle = hexToRgba(accentCol, 0.85);
      ctx.fillRect(-mainW / 2, mainFontSize * 0.62, ulW, Math.max(4, mainFontSize * 0.12));
      break;
    }

    case 'podcast_badge': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(700, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, 0.16 * subFontSize) : 0;

      const iconW = mainFontSize * 1.4;
      const padX = mainFontSize * 0.65;
      const cardW = iconW + Math.max(mainW, subW) + padX * 2.25;
      const cardH = mainFontSize * 2.25;
      const fitS = applyAutoFitScale(ctx, cardW, canvasW * 0.9);
      boxW = cardW * fitS;
      boxH = cardH * fitS;

      const rise = (1 - easeOutExpo(phase.inP)) * mainFontSize * 0.7;
      ctx.globalAlpha *= phase.visAlpha;
      ctx.translate(0, rise);

      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(15,13,26,0.88)';
      roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, cardH * 0.26);
      ctx.fill();
      ctx.strokeStyle = hexToRgba(accentCol, 0.6);
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Podcast mic / broadcast arc icon
      const icx = -cardW / 2 + padX + iconW * 0.35;
      ctx.fillStyle = accentCol;
      roundRectPath(ctx, icx - mainFontSize * 0.16, -mainFontSize * 0.42, mainFontSize * 0.32, mainFontSize * 0.6, mainFontSize * 0.16);
      ctx.fill();
      ctx.strokeStyle = accentCol;
      ctx.lineWidth = Math.max(2, mainFontSize * 0.06);
      ctx.beginPath();
      ctx.arc(icx, mainFontSize * 0.04, mainFontSize * 0.3, 0.15, Math.PI - 0.15);
      ctx.moveTo(icx, mainFontSize * 0.34);
      ctx.lineTo(icx, mainFontSize * 0.52);
      ctx.stroke();

      const tx = -cardW / 2 + padX + iconW;
      if (subRendered) {
        ctx.font = getFontString(700, subFontSize, subFontFamily);
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, tx, -mainFontSize * 0.44, 0.16 * subFontSize, 'left');
      }
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, tx, mainFontSize * 0.26, mTrack, 'left');
      break;
    }

    case 'credits_cast_grid': {
      const rows = (st.text || '')
        .split('\n')
        .map((r) => r.trim())
        .filter(Boolean);
      const rowH = mainFontSize * 1.48;
      const gap = mainFontSize * 0.55;
      const padX = mainFontSize * 1.15;

      // Measure actual widest left Role, widest right Name, single-line rows, and header subtitle!
      let maxRoleW = 0;
      let maxNameW = 0;
      let maxSingleW = 0;
      for (const raw of rows) {
        const parts = raw.split(':');
        if (parts.length >= 2) {
          ctx.font = getFontString(600, mainFontSize * 0.76, st.fontFamily);
          maxRoleW = Math.max(maxRoleW, measureTrackedText(ctx, parts[0].trim(), 0.12 * mainFontSize));
          ctx.font = getFontString(800, mainFontSize * 0.88, st.fontFamily);
          maxNameW = Math.max(maxNameW, measureTrackedText(ctx, parts.slice(1).join(':').trim(), 0.06 * mainFontSize));
        } else {
          ctx.font = getFontString(700, mainFontSize * 0.85, st.fontFamily);
          maxSingleW = Math.max(maxSingleW, measureTrackedText(ctx, raw, 0.08 * mainFontSize));
        }
      }
      ctx.font = getFontString(700, subFontSize * 1.1, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, 0.26 * subFontSize) : 0;

      const twoColW = maxRoleW > 0 || maxNameW > 0 ? maxRoleW + gap * 2 + maxNameW : 0;
      const contentW = Math.max(twoColW, maxSingleW, subW, mainFontSize * 8);
      const cardW = contentW + padX * 2;
      const cardH = rows.length * rowH + mainFontSize * 2.45;
      const fitS = applyAutoFitScale(ctx, cardW, canvasW * 0.9);
      boxW = cardW * fitS;
      boxH = cardH * fitS;

      ctx.globalAlpha *= phase.visAlpha;
      if (bgCol && bgCol !== 'transparent') {
        ctx.fillStyle = bgCol;
        roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, mainFontSize * 0.2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.14)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }

      if (subRendered) {
        ctx.font = getFontString(700, subFontSize * 1.1, subFontFamily);
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, 0, -cardH / 2 + mainFontSize * 0.82, 0.26 * subFontSize, 'center');
      }

      // Symmetrically center the 2-column block inside the card so left & right margins are identical!
      const blockLeft = -twoColW / 2;
      const roleRightX = blockLeft + maxRoleW;
      const nameLeftX = roleRightX + gap * 2;
      const startY = -cardH / 2 + mainFontSize * 1.88;

      rows.forEach((raw, idx) => {
        const rp = easeOutExpo(clamp01((phase.inP - idx * 0.12) / 0.65));
        const y = startY + idx * rowH + (1 - rp) * mainFontSize * 0.4;
        const parts = raw.split(':');
        ctx.save();
        ctx.globalAlpha *= rp;
        if (parts.length >= 2) {
          ctx.font = getFontString(600, mainFontSize * 0.76, st.fontFamily);
          ctx.fillStyle = 'rgba(226,232,240,0.72)';
          drawTrackedText(ctx, parts[0].trim(), roleRightX, y, 0.12 * mainFontSize, 'right');
          ctx.font = getFontString(800, mainFontSize * 0.88, st.fontFamily);
          ctx.fillStyle = primaryCol;
          drawTrackedText(ctx, parts.slice(1).join(':').trim(), nameLeftX, y, 0.06 * mainFontSize, 'left');
        } else {
          ctx.font = getFontString(700, mainFontSize * 0.85, st.fontFamily);
          ctx.fillStyle = primaryCol;
          drawTrackedText(ctx, raw, 0, y, 0.08 * mainFontSize, 'center');
        }
        ctx.restore();
      });
      break;
    }

    case 'end_up_next': {
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(800, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, 0.18 * subFontSize) : 0;
      const padX = mainFontSize * 0.75;
      const cardW = Math.max(mainW, subW, mainFontSize * 8) + padX * 2;
      const cardH = mainFontSize * 2.5;
      const fitS = applyAutoFitScale(ctx, cardW, canvasW * 0.9);
      boxW = cardW * fitS;
      boxH = cardH * fitS;

      const slideY = (1 - easeOutExpo(phase.inP)) * mainFontSize * 0.9;
      ctx.globalAlpha *= phase.visAlpha;
      ctx.translate(0, slideY);

      ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(12,14,18,0.88)';
      roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, mainFontSize * 0.22);
      ctx.fill();
      ctx.strokeStyle = hexToRgba(accentCol, 0.55);
      ctx.lineWidth = 1.5;
      ctx.stroke();

      if (subRendered) {
        ctx.font = getFontString(800, subFontSize, subFontFamily);
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, -cardW / 2 + padX, -mainFontSize * 0.52, 0.18 * subFontSize, 'left');
      }
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      drawTrackedText(ctx, mainText, -cardW / 2 + padX, mainFontSize * 0.16, mTrack, 'left');

      // Live watch-next progress bar along bottom edge
      const barH = Math.max(4, mainFontSize * 0.12);
      const barW = cardW - padX * 2;
      ctx.fillStyle = 'rgba(255,255,255,0.14)';
      roundRectPath(ctx, -cardW / 2 + padX, cardH / 2 - barH - 8, barW, barH, barH / 2);
      ctx.fill();
      ctx.fillStyle = accentCol;
      roundRectPath(ctx, -cardW / 2 + padX, cardH / 2 - barH - 8, barW * phase.progress, barH, barH / 2);
      ctx.fill();
      break;
    }

    case 'kinetic_reveal_box': {
      // Solid color wipe block sweeps across text bounding box then retracts to unmask headline & subtitle
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(st.bold ? 900 : 700, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(700, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, 0.2 * subFontSize) : 0;
      const padX = mainFontSize * 0.42;
      const blockW = Math.max(mainW, subW) + padX * 2;
      const blockH = mainFontSize * 1.48;
      const fitS = applyAutoFitScale(ctx, blockW, canvasW * 0.9);
      boxW = blockW * fitS;
      boxH = (blockH + (subRendered ? subFontSize * 2.2 : 0)) * fitS;

      ctx.globalAlpha *= phase.visAlpha;
      const p = clamp01(phase.inP);
      // 0..0.48: wipe block expands left->right covering text; 0.48..1.0: text revealed, block retracts left->right
      const textVisible = p >= 0.45;
      const blockLeft = p < 0.48 ? -blockW / 2 : -blockW / 2 + blockW * easeOutExpo((p - 0.48) / 0.52);
      const blockRight = p < 0.48 ? -blockW / 2 + blockW * easeOutExpo(p / 0.48) : blockW / 2;

      if (textVisible) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(-blockW / 2, -blockH / 2 - 8, Math.max(0, blockLeft - -blockW / 2), blockH + 16);
        ctx.clip();
        ctx.font = getFontString(st.bold ? 900 : 700, mainFontSize, st.fontFamily);
        ctx.fillStyle = primaryCol;
        ctx.shadowColor = 'rgba(0,0,0,0.5)';
        ctx.shadowBlur = 14;
        drawTrackedText(ctx, mainText, 0, 0, mTrack, 'center');
        ctx.restore();
      }
      if (blockRight - blockLeft > 1.5) {
        ctx.fillStyle = accentCol;
        ctx.fillRect(blockLeft, -blockH / 2, blockRight - blockLeft, blockH);
      }

      if (subRendered) {
        const subP = easeOutCubic(clamp01((p - 0.52) / 0.48));
        ctx.save();
        ctx.globalAlpha *= subP;
        ctx.font = getFontString(700, subFontSize, subFontFamily);
        ctx.fillStyle = hexToRgba(primaryCol, 0.88);
        drawTrackedText(ctx, subRendered, 0, blockH * 0.5 + subFontSize * 1.15 - (1 - subP) * 14, 0.2 * subFontSize, 'center');
        ctx.restore();
      }
      break;
    }

    case 'split_shutter_opener': {
      // Glowing horizontal center rule expands, then headline rises & subtitle drops out of twin precision clip masks
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(st.bold ? 800 : 600, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(700, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, 0.24 * subFontSize) : 0;
      const ruleMaxW = Math.max(mainW, subW, mainFontSize * 5) + mainFontSize * 1.1;
      const fitS = applyAutoFitScale(ctx, ruleMaxW, canvasW * 0.9);
      boxW = ruleMaxW * fitS;
      boxH = mainFontSize * 3.0 * fitS;

      ctx.globalAlpha *= phase.visAlpha;
      const ruleP = easeOutExpo(clamp01(phase.inP / 0.45));
      const revealP = easeOutExpo(clamp01((phase.inP - 0.24) / 0.76));
      const halfRule = (ruleMaxW * 0.5) * ruleP;
      const ruleY = mainFontSize * 0.14;

      // Top shutter mask: headline rises smoothly above the center divider
      ctx.save();
      ctx.beginPath();
      ctx.rect(-ruleMaxW * 0.6, -mainFontSize * 2.1, ruleMaxW * 1.2, mainFontSize * 2.1 + ruleY - 4);
      ctx.clip();
      ctx.font = getFontString(st.bold ? 800 : 600, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      ctx.shadowColor = 'rgba(0,0,0,0.48)';
      ctx.shadowBlur = 14;
      const mainY = ruleY - mainFontSize * 0.68 + (1 - revealP) * mainFontSize * 1.35;
      drawTrackedText(ctx, mainText, 0, mainY, mTrack, 'center');
      ctx.restore();

      // Bottom shutter mask: subtitle drops smoothly below the center divider
      if (subRendered) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(-ruleMaxW * 0.6, ruleY + 4, ruleMaxW * 1.2, subFontSize * 3.2);
        ctx.clip();
        ctx.font = getFontString(700, subFontSize, subFontFamily);
        ctx.fillStyle = accentCol;
        const subY = ruleY + subFontSize * 1.15 - (1 - revealP) * subFontSize * 1.8;
        drawTrackedText(ctx, subRendered, 0, subY, 0.24 * subFontSize, 'center');
        ctx.restore();
      }

      // Glowing center laser hairline
      ctx.save();
      ctx.strokeStyle = accentCol;
      ctx.lineWidth = Math.max(2, mainFontSize * 0.045);
      ctx.shadowColor = accentCol;
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.moveTo(-halfRule, ruleY);
      ctx.lineTo(halfRule, ruleY);
      ctx.stroke();
      ctx.restore();
      break;
    }

    case 'geometric_frame_opener': {
      // Animated continuous perimeter stroke draws around a centered title box from opposite corners
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(st.bold ? 800 : 500, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(700, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, 0.24 * subFontSize) : 0;
      const padX = mainFontSize * 0.9;
      const padY = mainFontSize * 0.72;
      const frameW = Math.max(mainW, subW, mainFontSize * 6) + padX * 2;
      const frameH = mainFontSize * 1.45 + (subRendered ? subFontSize * 1.65 : 0) + padY * 2;
      const fitS = applyAutoFitScale(ctx, frameW, canvasW * 0.9);
      boxW = frameW * fitS;
      boxH = frameH * fitS;

      ctx.globalAlpha *= phase.visAlpha;
      const drawP = easeOutExpo(clamp01(phase.inP / 0.72));
      const textP = easeOutCubic(clamp01((phase.inP - 0.18) / 0.7));

      // Subtle translucent dark glass interior
      if (bgCol && bgCol !== 'transparent') {
        ctx.save();
        ctx.globalAlpha *= textP;
        ctx.fillStyle = bgCol;
        ctx.fillRect(-frameW / 2, -frameH / 2, frameW, frameH);
        ctx.restore();
      }

      // Draw perimeter smoothly in two symmetric halves (top-left -> clockwise & bottom-right -> clockwise)
      const halfPerim = frameW + frameH;
      const seg = halfPerim * drawP;
      const strokeW = Math.max(2.5, mainFontSize * 0.048);
      ctx.save();
      ctx.strokeStyle = accentCol;
      ctx.lineWidth = strokeW;
      ctx.lineCap = 'square';
      // Top & Right half
      ctx.beginPath();
      ctx.moveTo(-frameW / 2, -frameH / 2);
      const topLen = Math.min(frameW, seg);
      ctx.lineTo(-frameW / 2 + topLen, -frameH / 2);
      if (seg > frameW) {
        ctx.lineTo(frameW / 2, -frameH / 2 + Math.min(frameH, seg - frameW));
      }
      // Bottom & Left half
      ctx.moveTo(frameW / 2, frameH / 2);
      const botLen = Math.min(frameW, seg);
      ctx.lineTo(frameW / 2 - botLen, frameH / 2);
      if (seg > frameW) {
        ctx.lineTo(-frameW / 2, frameH / 2 - Math.min(frameH, seg - frameW));
      }
      ctx.stroke();
      ctx.restore();

      // Inner hero title + subtitle
      ctx.save();
      ctx.globalAlpha *= textP;
      const s = 0.94 + 0.06 * textP;
      ctx.scale(s, s);
      ctx.font = getFontString(st.bold ? 800 : 500, mainFontSize, st.fontFamily);
      ctx.fillStyle = primaryCol;
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = 12;
      drawTrackedText(ctx, mainText, 0, subRendered ? -subFontSize * 0.65 : 0, mTrack, 'center');
      if (subRendered) {
        ctx.font = getFontString(700, subFontSize, subFontFamily);
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, 0, mainFontSize * 0.62, 0.24 * subFontSize, 'center');
      }
      ctx.restore();
      break;
    }

    case 'callout_spec_pill': {
      // Pulsing target dot + angled diagonal leader vector + dual-tone frosted spec pill
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(800, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, 0.14 * subFontSize) : 0;
      const padX = mainFontSize * 0.58;
      const cardW = Math.max(mainW, subW, mainFontSize * 5.2) + padX * 2;
      const cardH = mainFontSize * 1.4 + (subRendered ? subFontSize * 1.45 : 0) + mainFontSize * 0.55;
      const armX = mainFontSize * 1.5;
      const armY = mainFontSize * 1.1;
      const totalW = armX + cardW + mainFontSize * 0.8;
      const fitS = applyAutoFitScale(ctx, totalW, canvasW * 0.9);
      boxW = totalW * fitS;
      boxH = (cardH + armY + mainFontSize) * fitS;

      ctx.globalAlpha *= phase.visAlpha;
      const dotP = easeOutBack(clamp01(phase.inP / 0.35));
      const lineP = easeOutExpo(clamp01((phase.inP - 0.16) / 0.4));
      const cardP = easeOutExpo(clamp01((phase.inP - 0.36) / 0.64));
      const pulse = 0.5 + 0.5 * Math.sin(localMs * 0.008);

      const ox = -totalW * 0.42;
      const oy = armY * 0.55;
      const elbowX = ox + armX * 0.55;
      const elbowY = oy - armY;
      const cardLeft = ox + armX;
      const cardTop = elbowY - cardH * 0.5;

      // Target pulse ring + solid core dot
      ctx.save();
      ctx.strokeStyle = hexToRgba(accentCol, 0.35 + pulse * 0.45);
      ctx.lineWidth = Math.max(2, mainFontSize * 0.06);
      ctx.beginPath();
      ctx.arc(ox, oy, mainFontSize * (0.24 + pulse * 0.18) * dotP, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = accentCol;
      ctx.beginPath();
      ctx.arc(ox, oy, mainFontSize * 0.14 * dotP, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Diagonal + horizontal leader vector
      if (lineP > 0.01) {
        ctx.save();
        ctx.strokeStyle = accentCol;
        ctx.lineWidth = Math.max(2, mainFontSize * 0.065);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        const leg1 = Math.min(1, lineP * 1.65);
        ctx.lineTo(ox + (elbowX - ox) * leg1, oy + (elbowY - oy) * leg1);
        if (lineP > 0.6) {
          const leg2 = clamp01((lineP - 0.6) / 0.4);
          ctx.lineTo(elbowX + (cardLeft - elbowX) * leg2, elbowY);
        }
        ctx.stroke();
        ctx.restore();
      }

      // Frosted spec pill card
      if (cardP > 0.01) {
        ctx.save();
        ctx.globalAlpha *= cardP;
        ctx.translate((1 - cardP) * 18, 0);
        ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(12,14,20,0.88)';
        roundRectPath(ctx, cardLeft, cardTop, cardW, cardH, mainFontSize * 0.24);
        ctx.fill();
        ctx.strokeStyle = hexToRgba(accentCol, 0.65);
        ctx.lineWidth = 1.5;
        ctx.stroke();
        // Left accent rail inside pill
        ctx.fillStyle = accentCol;
        roundRectPath(ctx, cardLeft + 6, cardTop + 8, Math.max(3, mainFontSize * 0.1), cardH - 16, 2);
        ctx.fill();

        ctx.font = getFontString(800, mainFontSize, st.fontFamily);
        ctx.fillStyle = primaryCol;
        drawTrackedText(ctx, mainText, cardLeft + padX, elbowY - (subRendered ? subFontSize * 0.48 : 0), mTrack, 'left');
        if (subRendered) {
          ctx.font = getFontString(600, subFontSize, subFontFamily);
          ctx.fillStyle = accentCol;
          drawTrackedText(ctx, subRendered, cardLeft + padX, elbowY + mainFontSize * 0.56, 0.14 * subFontSize, 'left');
        }
        ctx.restore();
      }
      break;
    }

    case 'specular_light_sweep': {
      // Luxury cinema typography with an animated diagonal light sheen sweeping across letterforms
      const mTrack = (trackingEm + (1 - easeOutCubic(phase.inP)) * 0.12) * mainFontSize;
      ctx.font = getFontString(st.bold ? 800 : 500, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(600, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, 0.26 * subFontSize) : 0;
      const totalW = Math.max(mainW, subW) + mainFontSize * 0.8;
      const fitS = applyAutoFitScale(ctx, totalW, canvasW * 0.92);
      boxW = totalW * fitS;
      boxH = mainFontSize * 2.5 * fitS;

      ctx.globalAlpha *= phase.visAlpha;
      const sweepPos = ((localMs % 2400) / 2400) * 1.8 - 0.4; // -0.4 .. 1.4
      const gx0 = -totalW * 0.55 + totalW * 1.1 * sweepPos;
      const sheenGrad = ctx.createLinearGradient(gx0 - mainFontSize * 2.4, -mainFontSize, gx0 + mainFontSize * 2.4, mainFontSize);
      sheenGrad.addColorStop(0, hexToRgba(primaryCol, 0.82));
      sheenGrad.addColorStop(0.42, primaryCol);
      sheenGrad.addColorStop(0.5, '#FFFFFF');
      sheenGrad.addColorStop(0.58, accentCol);
      sheenGrad.addColorStop(1, hexToRgba(primaryCol, 0.82));

      ctx.save();
      ctx.font = getFontString(st.bold ? 800 : 500, mainFontSize, st.fontFamily);
      ctx.fillStyle = sheenGrad;
      ctx.shadowColor = hexToRgba(accentCol, 0.45);
      ctx.shadowBlur = 18;
      drawTrackedText(ctx, mainText, 0, subRendered ? -subFontSize * 0.45 : 0, mTrack, 'center');
      if (subRendered) {
        const subP = easeOutCubic(clamp01((phase.inP - 0.25) / 0.75));
        ctx.globalAlpha *= subP;
        ctx.shadowBlur = 8;
        ctx.font = getFontString(600, subFontSize, subFontFamily);
        ctx.fillStyle = accentCol;
        drawTrackedText(ctx, subRendered, 0, mainFontSize * 0.72, 0.26 * subFontSize, 'center');
      }
      ctx.restore();
      break;
    }

    case 'broadcast_stripe_lt': {
      // Triple staggered skewed accent ribbons wiping sequentially behind crisp two-tier lower-third typography
      const mTrack = trackingEm * mainFontSize;
      ctx.font = getFontString(900, mainFontSize, st.fontFamily);
      const mainW = measureTrackedText(ctx, mainText, mTrack);
      ctx.font = getFontString(700, subFontSize, subFontFamily);
      const subW = subRendered ? measureTrackedText(ctx, subRendered, 0.16 * subFontSize) : 0;
      const padX = mainFontSize * 0.75;
      const skew = mainFontSize * 0.34;
      const stripeW = mainFontSize * 0.22;
      const cardW = Math.max(mainW, subW, mainFontSize * 6.5) + padX * 2;
      const cardH = mainFontSize * 1.45 + (subRendered ? subFontSize * 1.55 : 0) + mainFontSize * 0.45;
      const totalW = stripeW * 4.2 + cardW + skew;
      const fitS = applyAutoFitScale(ctx, totalW, canvasW * 0.9);
      boxW = totalW * fitS;
      boxH = cardH * fitS;
      boxOffsetX = boxW / 2;

      ctx.globalAlpha *= phase.visAlpha;
      const drawSkewRect = (x: number, y: number, w: number, h: number) => {
        ctx.beginPath();
        ctx.moveTo(x + skew, y);
        ctx.lineTo(x + w + skew, y);
        ctx.lineTo(x + w, y + h);
        ctx.lineTo(x, y + h);
        ctx.closePath();
        ctx.fill();
      };

      const topY = -cardH / 2;
      // 3 staggered skewed leading accent ribbons
      const stripeAlphas = [0.35, 0.65, 1.0];
      for (let i = 0; i < 3; i++) {
        const sp = easeOutExpo(clamp01((phase.inP - i * 0.08) / 0.45));
        if (sp <= 0.01) continue;
        ctx.save();
        ctx.fillStyle = hexToRgba(accentCol, stripeAlphas[i]);
        const sx = i * (stripeW * 1.25) - (1 - sp) * mainFontSize * 0.8;
        drawSkewRect(sx, topY, stripeW, cardH * sp);
        ctx.restore();
      }

      // Main skewed dark broadcast slab wiping out from stripes
      const cardP = easeOutExpo(clamp01((phase.inP - 0.22) / 0.68));
      const cardX = stripeW * 3.85;
      if (cardP > 0.01) {
        ctx.save();
        ctx.fillStyle = bgCol && bgCol !== 'transparent' ? bgCol : 'rgba(12,14,20,0.92)';
        drawSkewRect(cardX, topY, cardW * cardP, cardH);

        // Clip text inside revealed card width
        ctx.beginPath();
        ctx.rect(cardX, topY, cardW * cardP + skew, cardH);
        ctx.clip();

        ctx.font = getFontString(900, mainFontSize, st.fontFamily);
        ctx.fillStyle = primaryCol;
        drawTrackedText(ctx, mainText, cardX + padX + skew * 0.3, subRendered ? -subFontSize * 0.45 : 0, mTrack, 'left');
        if (subRendered) {
          ctx.font = getFontString(700, subFontSize, subFontFamily);
          ctx.fillStyle = accentCol;
          drawTrackedText(ctx, subRendered, cardX + padX + skew * 0.2, mainFontSize * 0.56, 0.16 * subFontSize, 'left');
        }
        ctx.restore();
      }
      break;
    }
  }
  } finally {
    activeTitleStroke = null;
    activeTitleGradient = null;
    activeSubtitleText = '';
    activeSubtitleColor = null;
    activeSubtitleTrackingPx = null;
  }

  ctx.restore();

  return {
    cx: Math.max(0.05, Math.min(0.95, (cx + boxOffsetX + lowerThirdShiftX) / canvasW)),
    cy: Math.max(0.05, Math.min(0.95, cy / canvasH)),
    w: Math.max(0.12, Math.min(0.94, (boxW + 16) / canvasW)),
    h: Math.max(0.07, Math.min(0.82, (boxH + 16) / canvasH)),
  };
}

/**
 * Builds a transient synthetic clip used for Live Hover Previews & TitlesLibrary visual thumbnails.
 */
export function makePreviewTitleClip(templateId: TitleTemplateId, overrides?: { text?: string; subtitle?: string }): TimelineClip {
  const spec = getTitleTemplate(templateId);
  return {
    id: `__title_preview_${templateId}`,
    trackId: 'track-t1',
    assetId: null,
    kind: 'text',
    name: spec.name,
    timelineStartMs: 0,
    durationMs: spec.defaultDurationMs,
    sourceStartMs: 0,
    sourceDurationMs: spec.defaultDurationMs,
    speed: 1,
    volume: 1,
    muted: false,
    fadeInMs: 0,
    fadeOutMs: 0,
    voiceEnhance: false,
    audioFx: { ...DEFAULT_AUDIO_FX },
    transform: { ...DEFAULT_TRANSFORM, x: spec.defaultX },
    color: { ...DEFAULT_COLOR },
    textStyle: buildTitleTextStyle(templateId, overrides),
  };
}

/**
 * Draws a crisp live 16:9 thumbnail preview of any title template into a mini card canvas.
 */
export function renderTitleThumbnail(
  canvas: HTMLCanvasElement,
  templateId: TitleTemplateId,
  timeFrac = 0.45
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;

  // Subtle dark cinema backdrop gradient so both light & colored titles pop cleanly
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, '#12151C');
  bg.addColorStop(0.55, '#1A1F2B');
  bg.addColorStop(1, '#0D1016');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Subtle studio radial vignette glow
  const glow = ctx.createRadialGradient(w * 0.5, h * 0.45, 4, w * 0.5, h * 0.5, w * 0.62);
  glow.addColorStop(0, 'rgba(255,255,255,0.06)');
  glow.addColorStop(1, 'rgba(0,0,0,0.35)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  const spec = getTitleTemplate(templateId);
  // Center lower-thirds & corner tags neatly inside thumbnail card so user sees the full design clearly
  const previewClip = makePreviewTitleClip(templateId);
  const isLeftAnchored =
    spec.category === 'lower_third' ||
    spec.engine === 'callout_chapter_tag' ||
    spec.engine === 'ui_now_playing' ||
    spec.engine === 'ui_camera_hud' ||
    spec.engine === 'ui_progress_step';

  if (isLeftAnchored) {
    previewClip.transform = { ...previewClip.transform, x: -0.78, scale: 1.5 };
    previewClip.textStyle = { ...previewClip.textStyle!, yPos: 0.54 };
  } else if (spec.engine === 'ui_pointer_callout' || spec.engine === 'callout_spec_pill') {
    previewClip.transform = { ...previewClip.transform, x: -0.35, scale: 1.35 };
    previewClip.textStyle = { ...previewClip.textStyle!, yPos: 0.68 };
  } else if (spec.category === 'social' || spec.category === 'ui_hud') {
    previewClip.transform = { ...previewClip.transform, x: 0, scale: 1.38 };
    previewClip.textStyle = { ...previewClip.textStyle!, yPos: 0.5 };
  } else if (spec.engine === 'credits_roll') {
    previewClip.transform = { ...previewClip.transform, x: 0, scale: 1.35 };
  } else {
    previewClip.transform = { ...previewClip.transform, x: 0, scale: 1.15 };
    previewClip.textStyle = { ...previewClip.textStyle!, yPos: 0.5 };
  }

  const sampleMs = Math.round(previewClip.durationMs * Math.max(0.05, Math.min(0.95, timeFrac)));
  drawTitleClip(ctx, w, h, previewClip, sampleMs);
}
