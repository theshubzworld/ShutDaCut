import { captionAccent, captionWordActive } from '../../shared/captionHighlight';
import { evaluateClipAnimation } from '../../shared/animations';
import { evaluateClipMask, evaluateClipTransform } from '../../shared/keyframes';
import {
  buildDefaultBackdropConfig,
  getMusicTheme,
  sampleTimelineAudioEnergy,
} from '../../shared/musicThemes';
import {
  findAdjacentPrevClip,
  findOutgoingTransitionTail,
  type OutgoingTransitionTail,
} from '../../shared/transitions';
import type {
  BlendModeId,
  ClipColor,
  ClipMask,
  ClipVideoFx,
  GradientOverlayId,
  MediaAsset,
  TimelineClip,
  Track,
} from '../../shared/types';
import { renderDrawableWithChromaKey } from './chromaKey';
import { ensureCustomFontLoaded } from './fontLoader';
import type { HoverPreviewPayload } from './hoverPreview';
import { getOrRequestCubeLut, renderDrawableWithCubeLut } from './lut3d';
import { drawMusicBackdrop } from './musicBackdropRenderer';
import { drawTitleClip, makePreviewTitleClip } from './titleRenderer';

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
    case 'soft-light':
      return 'soft-light';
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
  assets?: MediaAsset[];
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
  hoverPreview?: HoverPreviewPayload | null;
  hoverMediaEl?: HTMLVideoElement | HTMLImageElement | null;
  nowMs?: number;
}

interface SourceViewport {
  x: number; y: number; w: number; h: number;
  rotation: number; flipH: boolean; flipV: boolean;
}

export interface ClipOverlayRect {
  source?: SourceViewport;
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
  let s = 1 + color.saturation + (color.vibrance || 0) * 0.65 + (color.colorDensity || 0) * 0.14;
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

let grainTileCanvas: HTMLCanvasElement | null = null;
let scanlineTileCanvas: HTMLCanvasElement | null = null;

function getGrainTileCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (grainTileCanvas) return grainTileCanvas;
  const c = document.createElement('canvas');
  c.width = 192;
  c.height = 192;
  const gctx = c.getContext('2d');
  if (gctx) {
    const img = gctx.createImageData(192, 192);
    const px = img.data;
    // Fast deterministic LCG noise for organic monochrome 35mm film grain
    let seed = 0x51a7c0de;
    for (let i = 0; i < px.length; i += 4) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const a = (seed >>> 24) & 255;
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const b = (seed >>> 24) & 255;
      const v = (a + b) >> 1; // triangular distribution looks like real film grain
      px[i] = v;
      px[i + 1] = v;
      px[i + 2] = v;
      px[i + 3] = 255;
    }
    gctx.putImageData(img, 0, 0);
  }
  grainTileCanvas = c;
  return c;
}

function getScanlineTileCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (scanlineTileCanvas) return scanlineTileCanvas;
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 4;
  const sctx = c.getContext('2d');
  if (sctx) {
    sctx.clearRect(0, 0, 4, 4);
    sctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    sctx.fillRect(0, 0, 4, 2);
  }
  scanlineTileCanvas = c;
  return c;
}

const scratchCanvasMap = new Map<string, HTMLCanvasElement>();

function ensureScratchCanvas(ref: string, w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  let c = scratchCanvasMap.get(ref);
  if (!c) {
    c = document.createElement('canvas');
    scratchCanvasMap.set(ref, c);
  }
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  return c;
}

/**
 * Applies built-in creative Video FX Shaders (Dream Glow, RGB Split, VHS Retro,
 * 35mm Film Grain, Cinema 2.39:1 Letterbox Bars) in 60fps Canvas2D with 1:1 FFmpeg parity.
 */
function applyCreativeVideoFxToCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  videoFx: ClipVideoFx | undefined,
  nowMs: number,
  alphaMul = 1
): void {
  if (!videoFx || alphaMul <= 0.01) return;
  const dreamGlow = Math.max(0, Math.min(1, videoFx.dreamGlow || 0));
  const rgbSplit = Math.max(0, Math.min(1, videoFx.rgbSplit || 0));
  const vhsRetro = Math.max(0, Math.min(1, videoFx.vhsRetro || 0));
  const filmGrain = Math.max(0, Math.min(1, videoFx.filmGrain || 0));
  const cinemaBars = Math.max(0, Math.min(1, videoFx.cinemaBars || 0));
  const mosaic = Math.max(0, Math.min(1, videoFx.mosaic || 0));
  const tiltShift = Math.max(0, Math.min(1, videoFx.tiltShift || 0));
  const oldFilm = Math.max(0, Math.min(1, videoFx.oldFilm || 0));
  const lightLeak = Math.max(0, Math.min(1, videoFx.lightLeak || 0));
  const halation = Math.max(0, Math.min(1, videoFx.halation || 0));
  const prismEdge = Math.max(0, Math.min(1, videoFx.prismEdge || 0));
  const anamorphicFlare = Math.max(0, Math.min(1, videoFx.anamorphicFlare || 0));
  if (
    dreamGlow <= 0.01 &&
    rgbSplit <= 0.01 &&
    vhsRetro <= 0.01 &&
    filmGrain <= 0.01 &&
    cinemaBars <= 0.01 &&
    mosaic <= 0.01 &&
    tiltShift <= 0.01 &&
    oldFilm <= 0.01 &&
    lightLeak <= 0.01 &&
    halation <= 0.01 &&
    prismEdge <= 0.01 &&
    anamorphicFlare <= 0.01
  ) {
    return;
  }

  // Snapshot current frame once if any spatial pass needs it
  let snap: HTMLCanvasElement | null = null;
  if (
    mosaic > 0.01 ||
    tiltShift > 0.01 ||
    dreamGlow > 0.01 ||
    rgbSplit > 0.01 ||
    vhsRetro > 0.01 ||
    halation > 0.01 ||
    prismEdge > 0.01 ||
    anamorphicFlare > 0.01
  ) {
    snap = ensureScratchCanvas('fx', width, height);
    const sctx = snap?.getContext('2d');
    if (snap && sctx) {
      sctx.clearRect(0, 0, width, height);
      sctx.drawImage(ctx.canvas, 0, 0, width, height);
    }
  }

  // 0a. Pixel Mosaic (clean-room spatial block quantization)
  if (mosaic > 0.01 && snap) {
    const blockPx = Math.max(4, Math.round((4 + mosaic * 42) * (width / 1080)));
    const smallW = Math.max(8, Math.round(width / blockPx));
    const smallH = Math.max(8, Math.round(height / blockPx));
    const tiny = ensureScratchCanvas('fx-mosaic', smallW, smallH);
    const tctx = tiny?.getContext('2d');
    if (tiny && tctx) {
      tctx.imageSmoothingEnabled = true;
      tctx.clearRect(0, 0, smallW, smallH);
      tctx.drawImage(snap, 0, 0, width, height, 0, 0, smallW, smallH);
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.globalAlpha = Math.min(1, alphaMul);
      ctx.drawImage(tiny, 0, 0, smallW, smallH, 0, 0, width, height);
      ctx.restore();
      // Refresh snapshot if downstream passes run after mosaic
      const sctx = snap.getContext('2d');
      if (sctx) {
        sctx.clearRect(0, 0, width, height);
        sctx.drawImage(ctx.canvas, 0, 0, width, height);
      }
    }
  }

  // 0b. Tilt-Shift Selective Bokeh (sharp central focus plane, soft top/bottom blur)
  if (tiltShift > 0.01 && snap) {
    const blurCanvas = ensureScratchCanvas('fx-tilt', width, height);
    const bctx = blurCanvas?.getContext('2d');
    if (blurCanvas && bctx) {
      const blurPx = Math.max(4, Math.round((6 + tiltShift * 18) * (width / 1080)));
      bctx.clearRect(0, 0, width, height);
      bctx.filter = `blur(${blurPx}px)`;
      bctx.drawImage(snap, 0, 0, width, height);
      bctx.filter = 'none';
      // Punch out crisp focus band across vertical center using destination-in mask
      bctx.globalCompositeOperation = 'destination-in';
      const maskGrad = bctx.createLinearGradient(0, 0, 0, height);
      maskGrad.addColorStop(0.0, 'rgba(0,0,0,1)');
      maskGrad.addColorStop(0.24, 'rgba(0,0,0,0.85)');
      maskGrad.addColorStop(0.42, 'rgba(0,0,0,0)');
      maskGrad.addColorStop(0.58, 'rgba(0,0,0,0)');
      maskGrad.addColorStop(0.76, 'rgba(0,0,0,0.85)');
      maskGrad.addColorStop(1.0, 'rgba(0,0,0,1)');
      bctx.fillStyle = maskGrad;
      bctx.fillRect(0, 0, width, height);
      bctx.globalCompositeOperation = 'source-over';

      ctx.save();
      ctx.globalAlpha = Math.min(1, (0.35 + tiltShift * 0.65) * alphaMul);
      ctx.drawImage(blurCanvas, 0, 0, width, height);
      ctx.restore();
    }
  }

  // 1. Soft Dream Glow / Cinema Halation
  if (dreamGlow > 0.01 && snap) {
    const blurPx = Math.max(4, Math.round((8 + dreamGlow * 18) * (width / 1080)));
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = Math.min(0.82, dreamGlow * 0.68 * alphaMul);
    ctx.filter = `blur(${blurPx}px) brightness(1.16) saturate(1.22)`;
    ctx.drawImage(snap, 0, 0, width, height);
    ctx.filter = 'none';
    ctx.restore();
  }

  // 1b. True Ruby Film Halation & Anamorphic Streak Flares (thresholded specular peaks only!)
  if ((halation > 0.01 || anamorphicFlare > 0.01) && snap) {
    const sw = Math.max(64, Math.min(240, Math.round(width / 4)));
    const sh = Math.max(36, Math.min(160, Math.round(height / 4)));
    const specCanvas = ensureScratchCanvas('fx-specular', sw, sh);
    const spCtx = specCanvas?.getContext('2d', { willReadFrequently: true });
    if (specCanvas && spCtx) {
      spCtx.clearRect(0, 0, sw, sh);
      spCtx.drawImage(snap, 0, 0, sw, sh);
      try {
        const img = spCtx.getImageData(0, 0, sw, sh);
        const d = img.data;
        if (halation > 0.01) {
          const hCanvas = ensureScratchCanvas('fx-halation', sw, sh);
          const hCtx = hCanvas?.getContext('2d');
          if (hCanvas && hCtx) {
            const hImg = hCtx.createImageData(sw, sh);
            const hd = hImg.data;
            for (let i = 0; i < d.length; i += 4) {
              const luma = (d[i] * 0.2126 + d[i + 1] * 0.7152 + d[i + 2] * 0.0722) / 255;
              const peak = Math.max(0, (luma - 0.82) / 0.18);
              if (peak > 0.001) {
                hd[i] = Math.min(255, Math.round(peak * 255));
                hd[i + 1] = Math.min(255, Math.round(peak * 64));
                hd[i + 2] = Math.min(255, Math.round(peak * 16));
                hd[i + 3] = 255;
              }
            }
            hCtx.putImageData(hImg, 0, 0);
            const blurPx = Math.max(3, Math.round((4 + halation * 11) * (width / 1080)));
            ctx.save();
            ctx.globalCompositeOperation = 'screen';
            ctx.globalAlpha = Math.min(0.92, halation * 0.85 * alphaMul);
            ctx.filter = `blur(${blurPx}px)`;
            ctx.drawImage(hCanvas, 0, 0, sw, sh, 0, 0, width, height);
            ctx.filter = 'none';
            ctx.restore();
          }
        }
        if (anamorphicFlare > 0.01) {
          const aCanvas = ensureScratchCanvas('fx-anamorphic', sw, sh);
          const aCtx = aCanvas?.getContext('2d');
          if (aCanvas && aCtx) {
            const aImg = aCtx.createImageData(sw, sh);
            const ad = aImg.data;
            for (let i = 0; i < d.length; i += 4) {
              const luma = (d[i] * 0.2126 + d[i + 1] * 0.7152 + d[i + 2] * 0.0722) / 255;
              const peak = Math.max(0, (luma - 0.80) / 0.20);
              if (peak > 0.001) {
                ad[i] = Math.min(255, Math.round(peak * 255));
                ad[i + 1] = Math.min(255, Math.round(peak * 198));
                ad[i + 2] = Math.min(255, Math.round(peak * 108));
                ad[i + 3] = 255;
              }
            }
            aCtx.putImageData(aImg, 0, 0);
            const streakSpan = Math.round(width * (0.045 + anamorphicFlare * 0.085));
            ctx.save();
            ctx.globalCompositeOperation = 'screen';
            ctx.filter = `blur(${Math.max(1, Math.round(width / 540))}px)`;
            for (const frac of [-1, -0.6, -0.3, 0.3, 0.6, 1]) {
              const weight = Math.exp(-Math.abs(frac) * 1.15);
              ctx.globalAlpha = Math.min(0.65, anamorphicFlare * 0.42 * weight * alphaMul);
              ctx.drawImage(aCanvas, 0, 0, sw, sh, Math.round(frac * streakSpan), 0, width, height);
            }
            ctx.filter = 'none';
            ctx.restore();
          }
        }
      } catch {
        /* cross-origin or tainted canvas guard */
      }
    }
  }

  // 1c. Glass Prism Edge Refraction (preserves sharp center, adds edge RGB dispersion + soft ghost)
  if (prismEdge > 0.01 && snap) {
    const pCanvas = ensureScratchCanvas('fx-prism', width, height);
    const pCtx = pCanvas?.getContext('2d');
    if (pCanvas && pCtx) {
      const shift = Math.max(2, Math.round(prismEdge * width * 0.012));
      pCtx.clearRect(0, 0, width, height);
      pCtx.save();
      pCtx.globalAlpha = 0.75;
      pCtx.drawImage(snap, -shift, 0, width + shift * 2, height);
      pCtx.globalCompositeOperation = 'screen';
      pCtx.globalAlpha = 0.38;
      pCtx.filter = 'sepia(1) hue-rotate(-52deg) saturate(4.5)';
      pCtx.drawImage(snap, -shift * 1.4, 0, width + shift * 2.8, height);
      pCtx.filter = 'sepia(1) hue-rotate(175deg) saturate(4.5)';
      pCtx.drawImage(snap, shift * 0.8, 0, width - shift * 1.6, height);
      pCtx.filter = 'none';
      // Punch out crisp center so faces/subjects stay razor sharp
      pCtx.globalCompositeOperation = 'destination-in';
      const rOut = Math.max(width, height) * 0.68;
      const mg = pCtx.createRadialGradient(width * 0.5, height * 0.5, rOut * 0.32, width * 0.5, height * 0.5, rOut);
      mg.addColorStop(0, 'rgba(0,0,0,0)');
      mg.addColorStop(0.55, 'rgba(0,0,0,0.45)');
      mg.addColorStop(1, 'rgba(0,0,0,1)');
      pCtx.fillStyle = mg;
      pCtx.fillRect(0, 0, width, height);
      pCtx.restore();

      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.globalAlpha = Math.min(0.75, prismEdge * 0.65 * alphaMul);
      ctx.drawImage(pCanvas, 0, 0, width, height);
      ctx.restore();
    }
  }

  // 2. Chromatic Aberration / RGB Split
  const totalShiftAmt = Math.max(rgbSplit, vhsRetro * 0.38);
  if (totalShiftAmt > 0.01 && snap) {
    const shiftPx = Math.max(2, Math.round(totalShiftAmt * width * 0.014));
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = Math.min(0.42, (0.18 + totalShiftAmt * 0.24) * alphaMul);
    ctx.filter = 'sepia(1) hue-rotate(-52deg) saturate(5.5)';
    ctx.drawImage(snap, -shiftPx, 0, width, height);
    ctx.filter = 'sepia(1) hue-rotate(175deg) saturate(5.5)';
    ctx.drawImage(snap, shiftPx, 0, width, height);
    ctx.filter = 'none';
    ctx.restore();
  }

  // 3. Retro VHS Scanlines + Analog Tracking Pulse
  if (vhsRetro > 0.01) {
    const scanTile = getScanlineTileCanvas();
    if (scanTile) {
      const pat = ctx.createPattern(scanTile, 'repeat');
      if (pat) {
        ctx.save();
        ctx.globalAlpha = Math.min(0.65, vhsRetro * 0.55 * alphaMul);
        ctx.fillStyle = pat;
        ctx.fillRect(0, 0, width, height);
        ctx.restore();
      }
    }
    // Subtle rolling VHS tracking bar
    const bandY = ((nowMs * 0.08) % (height + 40)) - 20;
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = vhsRetro * 0.14 * alphaMul;
    ctx.fillStyle = '#d8e8ff';
    ctx.fillRect(0, bandY, width, Math.max(3, Math.round(height * 0.012)));
    ctx.restore();
  }

  // 4. Organic 35mm Film Grain (24fps cinema cadence)
  if (filmGrain > 0.01) {
    const tile = getGrainTileCanvas();
    if (tile) {
      const pat = ctx.createPattern(tile, 'repeat');
      if (pat) {
        const frameTick = Math.floor(nowMs / 42);
        const ox = (frameTick * 67) % 192;
        const oy = (frameTick * 113) % 192;
        ctx.save();
        ctx.globalCompositeOperation = 'overlay';
        ctx.globalAlpha = Math.min(0.45, filmGrain * 0.36 * alphaMul);
        ctx.translate(-ox, -oy);
        ctx.fillStyle = pat;
        ctx.fillRect(ox, oy, width + 192, height + 192);
        ctx.restore();
      }
    }
  }

  // 4b. Vintage 8mm / Old Film (sepia archival wash + vertical hair scratches + gate flicker + vignette)
  if (oldFilm > 0.01) {
    const fTick = Math.floor(nowMs / 42);
    const flicker = 0.04 * oldFilm * Math.sin(fTick * 1.9 + Math.cos(fTick * 0.7) * 2.1);
    ctx.save();
    // Warm archival sepia tint
    ctx.globalCompositeOperation = 'color';
    ctx.globalAlpha = Math.min(0.82, oldFilm * 0.72 * alphaMul);
    ctx.fillStyle = '#9C7A4C';
    ctx.fillRect(0, 0, width, height);
    // Subtle exposure gate flicker
    if (Math.abs(flicker) > 0.002) {
      ctx.globalCompositeOperation = flicker > 0 ? 'screen' : 'multiply';
      ctx.globalAlpha = Math.abs(flicker) * alphaMul;
      ctx.fillStyle = flicker > 0 ? '#FFE8C8' : '#2A2018';
      ctx.fillRect(0, 0, width, height);
    }
    // Animated vertical film scratches (2-3 fine procedural strands)
    ctx.globalCompositeOperation = 'screen';
    ctx.strokeStyle = 'rgba(245, 232, 200, 0.55)';
    ctx.lineWidth = Math.max(1, width / 960);
    const scratchCount = oldFilm > 0.5 ? 3 : 2;
    for (let s = 0; s < scratchCount; s++) {
      const seed = Math.sin((fTick + s * 19) * 12.9898) * 43758.5453;
      const frac = seed - Math.floor(seed);
      const sx = frac * width;
      ctx.globalAlpha = (0.14 + (frac * 0.22)) * oldFilm * alphaMul;
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx + Math.sin(fTick + s) * 3, height);
      ctx.stroke();
    }
    // Soft archival projector vignette
    ctx.globalCompositeOperation = 'source-over';
    const rOut = Math.max(width, height) * 0.72;
    const vg = ctx.createRadialGradient(width * 0.5, height * 0.5, rOut * 0.3, width * 0.5, height * 0.5, rOut);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, `rgba(12,8,4,${Math.min(0.78, oldFilm * 0.65 * alphaMul).toFixed(3)})`);
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  // 4c. Procedural Optical Anamorphic Light Leak (warm sweeping amber/coral edge bloom)
  if (lightLeak > 0.01) {
    const tSec = nowMs / 1000;
    const lx1 = width * (0.08 + 0.14 * Math.sin(tSec * 1.15));
    const ly1 = height * (0.28 + 0.22 * Math.cos(tSec * 0.85));
    const lx2 = width * (0.92 - 0.12 * Math.cos(tSec * 0.92));
    const ly2 = height * (0.68 + 0.18 * Math.sin(tSec * 1.05));
    const pulse = 0.78 + 0.22 * Math.sin(tSec * 2.4);
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const r1 = Math.max(width, height) * 0.62;
    const g1 = ctx.createRadialGradient(lx1, ly1, r1 * 0.04, lx1, ly1, r1);
    g1.addColorStop(0, `rgba(255, 224, 150, ${(0.72 * lightLeak * pulse * alphaMul).toFixed(3)})`);
    g1.addColorStop(0.38, `rgba(249, 115, 22, ${(0.44 * lightLeak * pulse * alphaMul).toFixed(3)})`);
    g1.addColorStop(0.75, `rgba(220, 38, 38, ${(0.16 * lightLeak * pulse * alphaMul).toFixed(3)})`);
    g1.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, width, height);

    const r2 = Math.max(width, height) * 0.48;
    const g2 = ctx.createRadialGradient(lx2, ly2, r2 * 0.03, lx2, ly2, r2);
    g2.addColorStop(0, `rgba(255, 198, 120, ${(0.48 * lightLeak * alphaMul).toFixed(3)})`);
    g2.addColorStop(0.5, `rgba(236, 72, 153, ${(0.22 * lightLeak * alphaMul).toFixed(3)})`);
    g2.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  // 5. Cinema 2.39:1 Letterbox Bars
  if (cinemaBars > 0.01) {
    const barH = Math.round(height * 0.135 * cinemaBars);
    if (barH > 0) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, alphaMul);
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, width, barH);
      ctx.fillRect(0, height - barH, width, barH);
      ctx.restore();
    }
  }
}

/**
 * Subtractive 35mm film Color Density pass (Dehancer / Kodak 2383 style):
 * Positive density (> 0) deepens high-chroma hues via multiply while leaving neutral whites/grays untouched.
 * Negative density (< 0) gently lifts saturated hues into airy pastel tones.
 */
function drawColorDensityPass(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  density: number
): void {
  if (Math.abs(density) <= 0.015 || sw <= 1 || sh <= 1) return;
  const mw = Math.max(48, Math.min(240, Math.round(dw > 0 ? dw / 4 : 180)));
  const mh = Math.max(36, Math.min(180, Math.round(dh > 0 ? dh / 4 : 120)));
  const sampleCanvas = ensureScratchCanvas('color-density-map', mw, mh);
  const sctx = sampleCanvas?.getContext('2d', { willReadFrequently: true });
  if (!sampleCanvas || !sctx) return;
  sctx.clearRect(0, 0, mw, mh);
  sctx.drawImage(source, sx, sy, sw, sh, 0, 0, mw, mh);
  try {
    const img = sctx.getImageData(0, 0, mw, mh);
    const d = img.data;
    if (density > 0) {
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i];
        const g = d[i + 1];
        const b = d[i + 2];
        const cMax = r > g ? (r > b ? r : b) : g > b ? g : b;
        const cMin = r < g ? (r < b ? r : b) : g < b ? g : b;
        const chroma = (cMax - cMin) / 255;
        const fac = Math.max(0.42, 1 - density * chroma * 0.44);
        const v = Math.round(fac * 255);
        d[i] = v;
        d[i + 1] = v;
        d[i + 2] = v;
        d[i + 3] = 255;
      }
      sctx.putImageData(img, 0, 0);
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      ctx.drawImage(sampleCanvas, 0, 0, mw, mh, dx, dy, dw, dh);
      ctx.restore();
    } else {
      const liftK = -density;
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i];
        const g = d[i + 1];
        const b = d[i + 2];
        const cMax = r > g ? (r > b ? r : b) : g > b ? g : b;
        const cMin = r < g ? (r < b ? r : b) : g < b ? g : b;
        const chroma = (cMax - cMin) / 255;
        const boost = Math.min(0.38, liftK * chroma * 0.44);
        d[i] = Math.min(255, Math.round(r * boost));
        d[i + 1] = Math.min(255, Math.round(g * boost));
        d[i + 2] = Math.min(255, Math.round(b * boost));
        d[i + 3] = 255;
      }
      sctx.putImageData(img, 0, 0);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.drawImage(sampleCanvas, 0, 0, mw, mh, dx, dy, dw, dh);
      ctx.restore();
    }
  } catch {
    // tainted canvas guard
  }
}

function drawColorWheelWashes(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: ClipColor
): void {
  const applyWheel = (
    r: number | undefined,
    g: number | undefined,
    b: number | undefined,
    op: GlobalCompositeOperation,
    strength: number
  ) => {
    const rr = r || 0;
    const gg = g || 0;
    const bb = b || 0;
    const mag = Math.max(Math.abs(rr), Math.abs(gg), Math.abs(bb));
    if (mag < 0.015) return;
    const cr = Math.max(0, Math.min(255, Math.round(128 + rr * 255)));
    const cg = Math.max(0, Math.min(255, Math.round(128 + gg * 255)));
    const cb = Math.max(0, Math.min(255, Math.round(128 + bb * 255)));
    ctx.save();
    ctx.globalCompositeOperation = op;
    ctx.fillStyle = `rgba(${cr},${cg},${cb},${Math.min(0.65, mag * strength).toFixed(3)})`;
    ctx.fillRect(x, y, w, h);
    ctx.restore();
  };
  applyWheel(color.liftR, color.liftG, color.liftB, 'lighten', 0.45);
  applyWheel(color.gammaR, color.gammaG, color.gammaB, 'soft-light', 0.85);
  applyWheel(color.gainR, color.gainG, color.gainB, 'overlay', 0.65);
}

const matteVideoCache = new Map<string, HTMLVideoElement>();
const matteImageCache = new Map<string, HTMLImageElement>();

function resolveMattePreviewUrl(mask: ClipMask): string | null {
  if (mask.matteMediaUrl) return mask.matteMediaUrl;
  if (!mask.mattePath) return null;
  if (/^(sdc-media|file|data|blob|https?):/i.test(mask.mattePath)) return mask.mattePath;
  return `sdc-media://local/?path=${encodeURIComponent(mask.mattePath)}`;
}

function getSyncedMatteDrawable(
  mask: ClipMask,
  localMs: number,
  clipId: string
): HTMLVideoElement | HTMLImageElement | null {
  const url = resolveMattePreviewUrl(mask);
  if (!url) return null;
  const raw = mask.mattePath || url;
  const isImage = /\.(png|jpg|jpeg|webp|bmp)(\?|$)/i.test(raw) || url.startsWith('data:image/');
  if (isImage) {
    let img = matteImageCache.get(url);
    if (!img) {
      img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = url;
      matteImageCache.set(url, img);
    }
    return img.complete && img.naturalWidth > 0 ? img : null;
  }
  // Simultaneous uses of one file can have independent clocks.
  const key = `${clipId}|${url}`;
  let vid = matteVideoCache.get(key);
  if (vid) matteVideoCache.delete(key);
  if (!vid) {
    vid = document.createElement('video');
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = 'auto';
    vid.crossOrigin = 'anonymous';
    vid.src = url;
    vid.load();
  }
  matteVideoCache.set(key, vid);
  if (matteVideoCache.size > 16) {
    const oldest = matteVideoCache.keys().next().value!;
    const stale = matteVideoCache.get(oldest)!;
    matteVideoCache.delete(oldest);
    stale.removeAttribute('src');
    stale.load();
  }
  if (vid.videoWidth <= 0 || (vid.readyState < 2 && !vid.seeking)) return null;
  const targetSec = Math.max(0, (localMs + (mask.matteOffsetMs || 0)) / 1000);
  const clamped = Number.isFinite(vid.duration) && vid.duration > 0 ? Math.min(vid.duration - 0.01, targetSec) : targetSec;
  if (!vid.seeking && Math.abs(vid.currentTime - clamped) > 0.055) {
    try {
      vid.currentTime = Math.max(0, clamped);
    } catch {
      // ignore seek race
    }
  }
  return vid;
}

function applyFeatheredMaskToScratch(
  scratchCtx: CanvasRenderingContext2D,
  width: number,
  height: number,
  mask: ClipMask,
  localMs = 0,
  rect?: ClipOverlayRect | null,
  clipId = ''
): void {
  if (!mask || mask.shape === 'none') return;
  const maskCanvas = ensureScratchCanvas('mask_alpha', width, height);
  const mctx = maskCanvas?.getContext('2d');
  if (!maskCanvas || !mctx) return;

  if (mask.shape === 'matte') {
    const matteSrc = getSyncedMatteDrawable(mask, localMs, clipId);
    if (!matteSrc) {
      // Leave an unlinked clip visible for picking. Never flash a linked layer unmasked.
      if (mask.mattePath) scratchCtx.clearRect(0, 0, width, height);
      return;
    }
    const workW = Math.min(width, 480);
    const workH = Math.max(2, Math.round((workW / Math.max(1, width)) * height));
    const lumaCanvas = ensureScratchCanvas('mask_luma_work', workW, workH);
    const lctx = lumaCanvas?.getContext('2d', { willReadFrequently: true });
    if (!lumaCanvas || !lctx) return;

    lctx.clearRect(0, 0, workW, workH);
    lctx.drawImage(matteSrc, 0, 0, workW, workH);
    const imgData = lctx.getImageData(0, 0, workW, workH);
    const d = imgData.data;
    const choke = Math.max(-1, Math.min(1, mask.choke ?? 0));
    const useAlpha = mask.maskMode === 'alpha';
    const invert = Boolean(mask.invert);
    const hasChoke = Math.abs(choke) > 0.005;
    const shift = choke * 0.45;
    const lo = Math.max(0, Math.min(1, 0.08 - shift));
    const hi = Math.max(lo + 0.025, Math.min(1, 0.92 - shift));
    const invSpan = 1 / (hi - lo);

    for (let i = 0; i < d.length; i += 4) {
      let v = useAlpha
        ? d[i + 3] / 255
        : (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
      if (hasChoke) {
        const t = Math.max(0, Math.min(1, (v - lo) * invSpan));
        v = t * t * (3 - 2 * t);
      }
      if (invert) v = 1 - v;
      const aByte = Math.max(0, Math.min(255, Math.round(v * 255)));
      d[i] = 255;
      d[i + 1] = 255;
      d[i + 2] = 255;
      d[i + 3] = aByte;
    }
    lctx.putImageData(imgData, 0, 0);

    const featherPx = Math.max(0, (mask.feather || 0) * Math.min(width, height) * 0.06);
    mctx.save();
    mctx.clearRect(0, 0, width, height);
    if (featherPx > 0.4) mctx.filter = `blur(${featherPx.toFixed(1)}px)`;
    // The native shader samples the same source UV as the picture.
    if (rect?.source) {
      const v = rect.source;
      mctx.translate(rect.cx * width, rect.cy * height);
      mctx.rotate(v.rotation * Math.PI / 180);
      mctx.scale(v.flipH ? -1 : 1, v.flipV ? -1 : 1);
      const w = rect.w * width;
      const h = rect.h * height;
      mctx.drawImage(lumaCanvas, v.x * workW, v.y * workH, v.w * workW, v.h * workH, -w/2, -h/2, w, h);
    } else {
      mctx.drawImage(lumaCanvas, 0, 0, workW, workH, 0, 0, width, height);
    }
    mctx.filter = 'none';
    mctx.restore();

    scratchCtx.save();
    scratchCtx.globalCompositeOperation = 'destination-in';
    scratchCtx.drawImage(maskCanvas, 0, 0, width, height);
    if (mask.overlayPreview) {
      scratchCtx.globalCompositeOperation = 'source-atop';
      scratchCtx.fillStyle = 'rgba(244, 63, 94, 0.36)';
      scratchCtx.fillRect(0, 0, width, height);
    }
    scratchCtx.restore();
    return;
  }

  mctx.save();
  mctx.clearRect(0, 0, width, height);
  const cx = width * (0.5 + mask.x);
  const cy = height * (0.5 + mask.y);
  const mw = Math.max(8, width * Math.max(0.08, mask.width));
  const mh = Math.max(8, height * Math.max(0.08, mask.height));
  const featherPx = Math.max(0, mask.feather * Math.min(width, height) * 0.42);

  mctx.translate(cx, cy);
  if (Math.abs(mask.rotation || 0) > 0.1) {
    mctx.rotate(((mask.rotation || 0) * Math.PI) / 180);
  }
  if (featherPx > 0.5) {
    mctx.filter = `blur(${featherPx.toFixed(1)}px)`;
  }
  mctx.fillStyle = '#FFFFFF';
  if (mask.shape === 'circle') {
    mctx.beginPath();
    mctx.ellipse(0, 0, mw / 2, mh / 2, 0, 0, Math.PI * 2);
    mctx.fill();
  } else if (mask.shape === 'rectangle') {
    mctx.fillRect(-mw / 2, -mh / 2, mw, mh);
  } else if (mask.shape === 'linear') {
    // Linear half-plane wipe mask centered at (cx, cy)
    mctx.fillRect(-width * 1.5, -height * 1.5, width * 3, height * 1.5);
  }
  mctx.filter = 'none';
  mctx.restore();

  scratchCtx.save();
  scratchCtx.globalCompositeOperation = mask.invert ? 'destination-out' : 'destination-in';
  scratchCtx.drawImage(maskCanvas, 0, 0, width, height);
  if (mask.overlayPreview) {
    scratchCtx.globalCompositeOperation = 'source-atop';
    scratchCtx.fillStyle = 'rgba(244, 63, 94, 0.32)';
    scratchCtx.fillRect(0, 0, width, height);
  }
  scratchCtx.restore();
}

/**
 * Composites an Adjustment Layer clip over every visual track rendered underneath it.
 * Supports Global Spatial Transform (Scale/Pos/Rot/Flip/Crop + Keyframes), Blend Modes
 * (Normal/Screen/Soft-Light/Overlay/Multiply/Add/Lighten), Feathered Masks, 3D .CUBE LUTs,
 * Color Looks, Basic Grading, Gradient Washes, Vignette, Built-in Video FX Shaders,
 * Opacity/Keyframes, and Fade In/Out!
 */
function applyAdjustmentLayer(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  clip: TimelineClip,
  timeMs: number,
  nowMs: number
): void {
  const evalT = evaluateClipTransform(clip, timeMs);
  const fadeAlpha = computeClipFadeAlpha(clip, timeMs);
  const adjAlpha = Math.max(0, Math.min(1, evalT.opacity * fadeAlpha));
  if (adjAlpha <= 0.005) return;

  const snap = ensureScratchCanvas('adj', width, height);
  const sctx = snap?.getContext('2d');
  if (!snap || !sctx) return;
  sctx.clearRect(0, 0, width, height);
  sctx.drawImage(ctx.canvas, 0, 0, width, height);

  const localMs = Math.max(0, timeMs - clip.timelineStartMs);
  let shakeX = 0;
  let shakeY = 0;
  let shakeScale = 1;
  if ((clip.videoFx?.impactShake ?? 0) > 0.02 && localMs < 420) {
    const k = Math.min(1, clip.videoFx!.impactShake || 0);
    const decay = Math.exp(-localMs / 135);
    const tSec = localMs / 1000;
    shakeX = Math.sin(tSec * 72) * 0.036 * k * decay;
    shakeY = Math.cos(tSec * 96) * 0.028 * k * decay;
    shakeScale = 1 + 0.045 * k * decay;
  }

  const cTop = Math.max(0, Math.min(0.45, evalT.cropTop || 0));
  const cBot = Math.max(0, Math.min(0.45, evalT.cropBottom || 0));
  const cLeft = Math.max(0, Math.min(0.45, evalT.cropLeft || 0));
  const cRight = Math.max(0, Math.min(0.45, evalT.cropRight || 0));
  const hasCrop = cTop + cBot + cLeft + cRight > 0.002;
  const effScale = Math.max(0.1, evalT.scale * shakeScale);
  const effX = evalT.x + shakeX;
  const effY = evalT.y + shakeY;
  const hasSpatialTransform =
    Math.abs(effScale - 1) > 0.004 ||
    Math.abs(effX) > 0.002 ||
    Math.abs(effY) > 0.002 ||
    Math.abs(evalT.rotation) > 0.1 ||
    Boolean(evalT.flipH) ||
    Boolean(evalT.flipV) ||
    hasCrop;

  // Build spatially transformed source when adjustment layer has global Motion / Crop / Shake
  let workingSnap: HTMLCanvasElement = snap;
  if (hasSpatialTransform) {
    const xformBuf = ensureScratchCanvas('adj_xform', width, height);
    const xctx = xformBuf?.getContext('2d');
    if (xformBuf && xctx) {
      xctx.clearRect(0, 0, width, height);
      xctx.fillStyle = '#000000';
      xctx.fillRect(0, 0, width, height);
      xctx.save();
      xctx.translate(width * (0.5 + effX * 0.5), height * (0.5 + effY * 0.5));
      if (Math.abs(evalT.rotation) > 0.05) {
        xctx.rotate((evalT.rotation * Math.PI) / 180);
      }
      xctx.scale(evalT.flipH ? -effScale : effScale, evalT.flipV ? -effScale : effScale);
      const sx = cLeft * width;
      const sy = cTop * height;
      const sw = Math.max(2, width * (1 - cLeft - cRight));
      const sh = Math.max(2, height * (1 - cTop - cBot));
      xctx.drawImage(snap, sx, sy, sw, sh, -width / 2 + sx, -height / 2 + sy, sw, sh);
      xctx.restore();
      workingSnap = xformBuf;
    }
  }

  const hasMask = Boolean(clip.mask && clip.mask.shape !== 'none');
  const blendMode = evalT.blendMode || 'normal';
  const hasBlend = blendMode !== 'normal';
  const useScratchBuf = hasMask || hasBlend || hasSpatialTransform;
  const gradedBuf = useScratchBuf ? ensureScratchCanvas('adj_masked', width, height) : null;
  const targetCtx = useScratchBuf && gradedBuf ? gradedBuf.getContext('2d')! : ctx;
  if (useScratchBuf && gradedBuf) {
    targetCtx.clearRect(0, 0, width, height);
  }

  let whipBlurPx = 0;
  if ((clip.videoFx?.whipBlur ?? 0) > 0.02 && localMs < 240) {
    const k = Math.min(1, clip.videoFx!.whipBlur || 0);
    const decay = 1 - localMs / 240;
    whipBlurPx = 14 * k * decay * decay;
  }

  targetCtx.save();
  targetCtx.globalAlpha = useScratchBuf ? 1 : adjAlpha;
  const colorFilter = cssFilterForColor(clip.color);
  const combinedAdjFilter =
    whipBlurPx > 0.3
      ? `${colorFilter !== 'none' ? `${colorFilter} ` : ''}blur(${whipBlurPx.toFixed(1)}px)`
      : colorFilter;
  targetCtx.filter = combinedAdjFilter;

  const parsedLut =
    clip.color.enabled && clip.color.lutPath ? getOrRequestCubeLut(clip.color.lutPath) : null;
  const lutCanvas = parsedLut
    ? renderDrawableWithCubeLut(workingSnap, 0, 0, width, height, parsedLut, clip.color.intensity ?? 1)
    : null;
  if (lutCanvas) {
    targetCtx.drawImage(lutCanvas, 0, 0, lutCanvas.width, lutCanvas.height, 0, 0, width, height);
  } else if (combinedAdjFilter !== 'none' || useScratchBuf) {
    targetCtx.drawImage(workingSnap, 0, 0, width, height);
  }
  targetCtx.filter = 'none';

  if (clip.color.enabled) {
    const k = Math.max(0, Math.min(1, clip.color.intensity ?? 1));
    const temp = clip.color.temperature || 0;
    if (Math.abs(temp) > 0.02) {
      targetCtx.fillStyle =
        temp > 0
          ? `rgba(255, 162, 64, ${(temp * 0.22).toFixed(3)})`
          : `rgba(56, 152, 255, ${(-temp * 0.22).toFixed(3)})`;
      targetCtx.globalCompositeOperation = 'soft-light';
      targetCtx.fillRect(0, 0, width, height);
      targetCtx.globalCompositeOperation = 'source-over';
    }
    const tint = clip.color.tint || 0;
    if (Math.abs(tint) > 0.02) {
      targetCtx.fillStyle =
        tint > 0
          ? `rgba(232, 72, 168, ${(tint * 0.16).toFixed(3)})`
          : `rgba(48, 212, 128, ${(-tint * 0.16).toFixed(3)})`;
      targetCtx.globalCompositeOperation = 'soft-light';
      targetCtx.fillRect(0, 0, width, height);
      targetCtx.globalCompositeOperation = 'source-over';
    }
    drawColorWheelWashes(targetCtx, 0, 0, width, height, clip.color);
    if (Math.abs(clip.color.colorDensity || 0) > 0.015) {
      drawColorDensityPass(targetCtx, workingSnap, 0, 0, width, height, 0, 0, width, height, clip.color.colorDensity || 0);
    }
    if (clip.color.look === 'teal_orange' && k > 0.02) {
      drawGradientWash(targetCtx, 0, 0, width, height, 'teal_cinema', 0.34 * k);
    }
    if ((clip.color.fadedFilm || 0) > 0.02) {
      targetCtx.fillStyle = `rgba(28, 30, 36, ${(clip.color.fadedFilm * 0.22).toFixed(3)})`;
      targetCtx.globalCompositeOperation = 'lighten';
      targetCtx.fillRect(0, 0, width, height);
      targetCtx.globalCompositeOperation = 'source-over';
    }
    if (clip.color.gradientOverlay && clip.color.gradientOverlay !== 'none') {
      drawGradientWash(targetCtx, 0, 0, width, height, clip.color.gradientOverlay, clip.color.gradientOpacity ?? 0.35);
    }
    if ((clip.color.vignette || 0) > 0.02) {
      const rOuter = Math.max(width, height) * 0.72;
      const grad = targetCtx.createRadialGradient(width / 2, height / 2, rOuter * 0.34, width / 2, height / 2, rOuter);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, `rgba(0,0,0,${Math.min(0.88, clip.color.vignette * 0.84).toFixed(3)})`);
      targetCtx.fillStyle = grad;
      targetCtx.fillRect(0, 0, width, height);
    }
  }
  targetCtx.restore();

  if (useScratchBuf && gradedBuf) {
    applyCreativeVideoFxToCanvas(targetCtx, width, height, clip.videoFx, nowMs, 1);
    if (hasMask) {
      const evalMask = evaluateClipMask(clip, timeMs);
      if (evalMask) applyFeatheredMaskToScratch(targetCtx, width, height, evalMask, localMs, null, clip.id);
    }
    ctx.save();
    if (hasSpatialTransform && !hasMask && !hasBlend && adjAlpha >= 0.99) {
      ctx.clearRect(0, 0, width, height);
    }
    ctx.globalCompositeOperation = canvasCompositeForBlend(blendMode);
    ctx.globalAlpha = adjAlpha;
    ctx.drawImage(gradedBuf, 0, 0, width, height);
    ctx.restore();
  } else {
    applyCreativeVideoFxToCanvas(ctx, width, height, clip.videoFx, nowMs, adjAlpha);
  }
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
  rawBeforeMode: boolean,
  outgoingTail: OutgoingTransitionTail | null = null,
  hasAdjacentPrev = false,
  scratchOut?: { op: GlobalCompositeOperation; alpha: number }
): ClipOverlayRect | null {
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
  if (!srcW || !srcH) return null;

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

  // Built-in Transition In + Outgoing Cross-Transition Tail evaluation (live 60fps preview matching FFmpeg export)
  const clipEndMs = clip.timelineStartMs + clip.durationMs;
  const inOutgoingTail = Boolean(outgoingTail && timeMs >= clipEndMs && timeMs < clipEndMs + outgoingTail.durationMs);

  const tr = clip.transitionIn;
  let trProgress = 1;
  let trAlpha = 1;
  let trOffsetX = 0;
  let trScaleMul = 1;
  let trCompositeOverride: GlobalCompositeOperation | null = null;
  let postWashWhiteAlpha = 0;
  let postFilmGlowAlpha = 0;
  let postLightBurnAlpha = 0;
  let trBlurPx = 0;
  let trGlitchAmt = 0;

  if (inOutgoingTail && outgoingTail) {
    const u = Math.max(0, Math.min(1, (timeMs - clipEndMs) / Math.max(1, outgoingTail.durationMs)));
    const ease = u * u * (3 - 2 * u);
    if (outgoingTail.type === 'dip_black') {
      if (u >= 0.5) return null; // Second half belongs to incoming clip rising from black
      const p = u * 2;
      trAlpha = 1 - p * p * (3 - 2 * p);
    } else if (outgoingTail.type === 'dip_white') {
      if (u >= 0.5) return null; // Second half belongs to incoming clip emerging from white
      const p = u * 2;
      postWashWhiteAlpha = p * p * (3 - 2 * p);
    } else if (outgoingTail.type === 'light_burn') {
      if (u >= 0.55) return null;
      postLightBurnAlpha = Math.sin(Math.min(1, u / 0.55) * Math.PI * 0.5) * 0.92;
    } else if (outgoingTail.type === 'additive_dissolve') {
      trAlpha = Math.max(0, 1 - ease * 1.12);
    } else if (outgoingTail.type === 'whip_left') {
      trOffsetX = -canvasW * ease;
      trBlurPx = Math.sin(u * Math.PI) * 18;
    } else if (outgoingTail.type === 'whip_right') {
      trOffsetX = canvasW * ease;
      trBlurPx = Math.sin(u * Math.PI) * 18;
    } else if (outgoingTail.type === 'cross_zoom') {
      trScaleMul = 1 + 0.36 * ease;
      trBlurPx = Math.sin(u * Math.PI) * 16;
      trAlpha = Math.max(0, 1 - ease * 0.95);
    } else if (outgoingTail.type === 'glitch_cut') {
      trGlitchAmt = Math.sin(u * Math.PI);
      if (u >= 0.52) return null;
    }
    // For dissolve / film_dissolve / wipe / slide / zoomin / circleopen / split_open, outgoing clip stays full underneath!
  } else if (tr && tr.type !== 'none' && tr.durationMs > 30) {
    const effDur = Math.max(40, Math.min(clip.durationMs * 0.85, tr.durationMs));
    const localMs = Math.max(0, timeMs - clip.timelineStartMs);
    if (localMs < effDur) {
      const u = Math.max(0, Math.min(1, localMs / effDur));
      trProgress = u * u * (3 - 2 * u);
      if (tr.type === 'fade' || tr.type === 'dissolve') {
        trAlpha = trProgress;
      } else if (tr.type === 'film_dissolve') {
        trAlpha = trProgress;
        postFilmGlowAlpha = Math.sin(u * Math.PI) * 0.16;
      } else if (tr.type === 'additive_dissolve') {
        if (u < 0.82) {
          trCompositeOverride = 'lighter';
          trAlpha = Math.min(1, u * 1.45);
        } else {
          trAlpha = 1;
        }
      } else if (tr.type === 'dip_black') {
        if (hasAdjacentPrev) {
          if (u < 0.5) return null; // First half belongs to outgoing dip-to-black
          const p = (u - 0.5) * 2;
          trAlpha = p * p * (3 - 2 * p);
        } else {
          trAlpha = trProgress;
        }
      } else if (tr.type === 'dip_white') {
        if (hasAdjacentPrev) {
          if (u < 0.5) return null; // First half belongs to outgoing dip-to-white
          const p = (u - 0.5) * 2;
          postWashWhiteAlpha = 1 - p * p * (3 - 2 * p);
        } else {
          postWashWhiteAlpha = 1 - trProgress;
        }
      } else if (tr.type === 'light_burn') {
        if (hasAdjacentPrev && u < 0.45) return null;
        const p = hasAdjacentPrev ? (u - 0.45) / 0.55 : u;
        trAlpha = Math.min(1, p * 1.6);
        postLightBurnAlpha = Math.cos(Math.min(1, p) * Math.PI * 0.5) * 0.92;
      } else if (tr.type === 'slideleft') {
        trOffsetX = canvasW * (1 - trProgress);
      } else if (tr.type === 'slideright') {
        trOffsetX = -canvasW * (1 - trProgress);
      } else if (tr.type === 'whip_left') {
        trOffsetX = canvasW * (1 - trProgress);
        trBlurPx = Math.sin(u * Math.PI) * 18;
      } else if (tr.type === 'whip_right') {
        trOffsetX = -canvasW * (1 - trProgress);
        trBlurPx = Math.sin(u * Math.PI) * 18;
      } else if (tr.type === 'zoomin') {
        trScaleMul = 0.68 + 0.32 * trProgress;
        trAlpha = Math.min(1, trProgress * 1.3);
      } else if (tr.type === 'cross_zoom') {
        trScaleMul = 0.74 + 0.26 * trProgress;
        trBlurPx = Math.sin(u * Math.PI) * 16;
        trAlpha = Math.min(1, trProgress * 1.25);
      } else if (tr.type === 'glitch_cut') {
        if (hasAdjacentPrev && u < 0.48) return null;
        trGlitchAmt = Math.sin(u * Math.PI);
        trOffsetX = Math.sin(u * 48) * canvasW * 0.032 * trGlitchAmt;
      }
    }
  }

  const anim = evaluateClipAnimation(clip.animation, timeMs - clip.timelineStartMs, clip.durationMs);

  // Optional Blurred Video Background Fill (e.g. 16:9 clip inside 9:16 Shorts canvas — zero black bars!)
  if (clip.videoFx?.blurBg && !rawBeforeMode) {
    const blurAmt = Math.max(8, Math.round((clip.videoFx.blurBgStrength ?? 0.65) * 34));
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, opacity * fadeAlpha * trAlpha * anim.alphaMul));
    ctx.filter = `blur(${blurAmt}px) brightness(0.76) saturate(1.12)`;
    const bgAspect = canvasW / canvasH;
    let bsx = effSrcX;
    let bsy = effSrcY;
    let bsw = effSrcW;
    let bsh = effSrcH;
    if (srcAspect > bgAspect) {
      bsw = effSrcH * bgAspect;
      bsx = effSrcX + (effSrcW - bsw) / 2;
    } else {
      bsh = effSrcW / bgAspect;
      bsy = effSrcY + (effSrcH - bsh) / 2;
    }
    ctx.drawImage(source, bsx, bsy, bsw, bsh, -blurAmt, -blurAmt, canvasW + blurAmt * 2, canvasH + blurAmt * 2);
    ctx.filter = 'none';
    ctx.restore();
  }

  ctx.save();
  const totalClipAlpha = Math.max(0, Math.min(1, opacity * fadeAlpha * trAlpha * anim.alphaMul));
  const effectiveBlendOp = trCompositeOverride ?? canvasCompositeForBlend(evalT.blendMode);
  if (scratchOut) {
    scratchOut.op = effectiveBlendOp;
    scratchOut.alpha = totalClipAlpha;
    ctx.globalAlpha = 1;
  } else {
    ctx.globalAlpha = totalClipAlpha;
    if (effectiveBlendOp !== 'source-over') {
      ctx.globalCompositeOperation = effectiveBlendOp;
    }
  }
  const blendOp = scratchOut ? 'source-over' : effectiveBlendOp;
  const finalCx = cx + trOffsetX + anim.dxNorm * canvasW;
  const finalCy = cy + anim.dyNorm * canvasH;
  const finalRot = rotation + anim.rotDeg;
  const finalScaleMul = trScaleMul * anim.scaleMul;
  // P2 Beat-Synced Impact Shake & Directional Whip-Pan Entry Blur
  let impactDx = 0;
  let impactDy = 0;
  let impactRot = 0;
  let whipBlurPx = 0;
  if (!rawBeforeMode && clip.videoFx) {
    const localMs = Math.max(0, timeMs - clip.timelineStartMs);
    if ((clip.videoFx.impactShake ?? 0) > 0.02 && localMs < 420) {
      const k = Math.min(1, clip.videoFx.impactShake || 0);
      const decay = Math.exp(-localMs / 135);
      const tSec = localMs / 1000;
      impactDx = Math.sin(tSec * 72) * canvasW * 0.018 * k * decay;
      impactDy = Math.cos(tSec * 58) * canvasH * 0.014 * k * decay;
      impactRot = Math.sin(tSec * 64) * 2.4 * k * decay;
    }
    if ((clip.videoFx.whipBlur ?? 0) > 0.02 && localMs < 240) {
      const k = Math.min(1, clip.videoFx.whipBlur || 0);
      const decay = 1 - localMs / 240;
      whipBlurPx = 14 * k * decay * decay;
    }
  }

  ctx.translate(finalCx + impactDx, finalCy + impactDy);
  if (Math.abs(finalRot + impactRot) > 0.1) ctx.rotate(((finalRot + impactRot) * Math.PI) / 180);
  if (finalScaleMul !== 1) ctx.scale(finalScaleMul, finalScaleMul);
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
    } else if (tr.type === 'split_open') {
      const halfH = (clipH * 0.5) * trProgress;
      ctx.beginPath();
      ctx.rect(-clipW / 2, -halfH, clipW, halfH * 2);
      ctx.clip();
    }
  }

  const baseColorFilter = rawBeforeMode ? 'none' : cssFilterForColor(clip.color);
  const totalBlurPx = Math.max(anim.blurPx, whipBlurPx, trBlurPx);
  const animBlurFilter = totalBlurPx > 0.4 ? `blur(${totalBlurPx.toFixed(1)}px)` : '';
  ctx.filter =
    animBlurFilter && baseColorFilter !== 'none'
      ? `${baseColorFilter} ${animBlurFilter}`
      : animBlurFilter || baseColorFilter;

  // Optional WebGL2 Chroma Key (Green/Blue Screen) or Luma Key (Remove Black/White BG)
  let activeSource: CanvasImageSource = source;
  let activeSrcW = srcW;
  let activeSrcH = srcH;
  if (!rawBeforeMode && clip.chromaKey?.enabled) {
    const keyed = renderDrawableWithChromaKey(source, srcW, srcH, clip.chromaKey);
    if (keyed) {
      activeSource = keyed;
      activeSrcW = keyed.width;
      activeSrcH = keyed.height;
    }
  }
  const keyScaleX = activeSrcW / srcW;
  const keyScaleY = activeSrcH / srcH;

  // Optional 3D .CUBE LUT (cached async load -> live trilinear pass)
  const parsedLut =
    !rawBeforeMode && clip.color.enabled && clip.color.lutPath
      ? getOrRequestCubeLut(clip.color.lutPath)
      : null;

  const viewport: SourceViewport = {
    x: effSrcX/srcW, y: effSrcY/srcH, w: effSrcW/srcW, h: effSrcH/srcH,
    rotation: finalRot + impactRot, flipH: Boolean(flipH), flipV: Boolean(flipV),
  };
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
      const faceBias = Math.max(-0.35, Math.min(0.35, evalT.faceCropBias || 0));
      sy = effSrcY + (effSrcH - sh) * (0.5 - faceBias);
    }
    viewport.x = sx/srcW;
    viewport.y = sy/srcH;
    viewport.w = sw/srcW;
    viewport.h = sh/srcH;
    const asx = sx * keyScaleX;
    const asy = sy * keyScaleY;
    const asw = sw * keyScaleX;
    const ash = sh * keyScaleY;
    const lutCanvas = parsedLut
      ? renderDrawableWithCubeLut(activeSource, asx, asy, asw, ash, parsedLut, clip.color.intensity ?? 1)
      : null;
    if (lutCanvas) {
      ctx.drawImage(lutCanvas, 0, 0, lutCanvas.width, lutCanvas.height, -boxW / 2, -boxH / 2, boxW, boxH);
    } else {
      ctx.drawImage(activeSource, asx, asy, asw, ash, -boxW / 2, -boxH / 2, boxW, boxH);
    }
  } else {
    const asx = effSrcX * keyScaleX;
    const asy = effSrcY * keyScaleY;
    const asw = effSrcW * keyScaleX;
    const ash = effSrcH * keyScaleY;
    const lutCanvas = parsedLut
      ? renderDrawableWithCubeLut(
          activeSource,
          asx,
          asy,
          asw,
          ash,
          parsedLut,
          clip.color.intensity ?? 1
        )
      : null;
    if (lutCanvas) {
      ctx.drawImage(lutCanvas, 0, 0, lutCanvas.width, lutCanvas.height, -drawW / 2, -drawH / 2, drawW, drawH);
    } else {
      ctx.drawImage(activeSource, asx, asy, asw, ash, -drawW / 2, -drawH / 2, drawW, drawH);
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
    drawColorWheelWashes(ctx, -clipW / 2, -clipH / 2, clipW, clipH, clip.color);
    if (Math.abs(clip.color.colorDensity || 0) > 0.015) {
      const dsx = fit === 'cover' ? effSrcX * keyScaleX : effSrcX * keyScaleX;
      const dsy = effSrcY * keyScaleY;
      const dsw = effSrcW * keyScaleX;
      const dsh = effSrcH * keyScaleY;
      let csx = dsx;
      let csy = dsy;
      let csw = dsw;
      let csh = dsh;
      if (fit === 'cover') {
        if (srcAspect > boxAspect) {
          csw = dsh * boxAspect;
          csx = dsx + (dsw - csw) / 2;
        } else {
          csh = dsw / boxAspect;
          const faceBias = Math.max(-0.35, Math.min(0.35, evalT.faceCropBias || 0));
          csy = dsy + (dsh - csh) * (0.5 - faceBias);
        }
      }
      drawColorDensityPass(
        ctx,
        activeSource,
        csx,
        csy,
        csw,
        csh,
        -clipW / 2,
        -clipH / 2,
        clipW,
        clipH,
        clip.color.colorDensity || 0
      );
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

  // Dip-to-White, Film Dissolve, Optical Light Burn & RGB Glitch Cut mid-blend washes
  if (postFilmGlowAlpha > 0.005) {
    ctx.globalCompositeOperation = 'screen';
    ctx.fillStyle = `rgba(255, 246, 232, ${postFilmGlowAlpha.toFixed(3)})`;
    ctx.fillRect(-clipW / 2, -clipH / 2, clipW, clipH);
    ctx.globalCompositeOperation = 'source-over';
  }
  if (postLightBurnAlpha > 0.005) {
    ctx.globalCompositeOperation = 'screen';
    const bg = ctx.createRadialGradient(0, 0, Math.min(clipW, clipH) * 0.06, 0, 0, Math.max(clipW, clipH) * 0.72);
    bg.addColorStop(0, `rgba(255, 244, 200, ${Math.min(1, postLightBurnAlpha * 1.05).toFixed(3)})`);
    bg.addColorStop(0.45, `rgba(249, 132, 34, ${(postLightBurnAlpha * 0.82).toFixed(3)})`);
    bg.addColorStop(1, `rgba(185, 28, 28, ${(postLightBurnAlpha * 0.42).toFixed(3)})`);
    ctx.fillStyle = bg;
    ctx.fillRect(-clipW / 2, -clipH / 2, clipW, clipH);
    ctx.globalCompositeOperation = 'source-over';
  }
  if (trGlitchAmt > 0.05) {
    ctx.globalCompositeOperation = 'screen';
    ctx.fillStyle = `rgba(244, 63, 94, ${(trGlitchAmt * 0.24).toFixed(3)})`;
    ctx.fillRect(-clipW / 2, -clipH * 0.35, clipW, clipH * 0.16);
    ctx.fillStyle = `rgba(56, 189, 248, ${(trGlitchAmt * 0.26).toFixed(3)})`;
    ctx.fillRect(-clipW / 2, clipH * 0.12, clipW, clipH * 0.14);
    ctx.globalCompositeOperation = 'source-over';
  }
  if (postWashWhiteAlpha > 0.005) {
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = Math.max(0, Math.min(1, postWashWhiteAlpha));
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(-clipW / 2, -clipH / 2, clipW, clipH);
  }

  // P2 Optional Per-Clip Border Stroke / Grid Divider (clean rounded stroke)
  if ((evalT.borderWidth ?? 0) > 0.3) {
    const bw = Math.max(1, ((evalT.borderWidth || 0) / 1080) * canvasW);
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = evalT.borderColor || '#0C0D0F';
    ctx.lineWidth = bw * 2;
    drawRoundedRectPath(ctx, -clipW / 2, -clipH / 2, clipW, clipH, scaledRadius);
    ctx.stroke();
  }

  ctx.restore();

  return {
    source: viewport,
    cx: (finalCx + impactDx) / canvasW,
    cy: (finalCy + impactDy) / canvasH,
    w: (clipW * finalScaleMul) / canvasW,
    h: (clipH * finalScaleMul) / canvasH,
  };
}

export function drawTextClip(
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
  const cy = canvasH * Math.max(0.04, Math.min(0.96, st.yPos + evalT.y * 0.5));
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

  const textAnim = evaluateClipAnimation(clip.animation, timeMs - clip.timelineStartMs, clip.durationMs);
  const textFadeAlpha = computeClipFadeAlpha(clip, timeMs);
  // Subtle poetry / apple live entrance & exit softness
  let presetFadeMul = 1;
  if (st.preset === 'poetry_serif' || st.preset === 'apple_live') {
    const loc = timeMs - clip.timelineStartMs;
    const rem = clip.durationMs - loc;
    if (loc < 180) presetFadeMul = Math.min(presetFadeMul, Math.max(0.05, loc / 180));
    if (rem < 180) presetFadeMul = Math.min(presetFadeMul, Math.max(0.05, rem / 180));
  }

  ctx.save();
  const baseGlobalAlpha = Math.max(0, Math.min(1, (evalT.opacity ?? 1) * textFadeAlpha * textAnim.alphaMul * presetFadeMul));
  ctx.globalAlpha = baseGlobalAlpha;
  if (textAnim.blurPx > 0.4) {
    ctx.filter = `blur(${textAnim.blurPx.toFixed(1)}px)`;
  }
  ctx.translate(cx + textAnim.dxNorm * canvasW, cy + textAnim.dyNorm * canvasH);
  const totalTextRot = (evalT.rotation || 0) + textAnim.rotDeg;
  if (Math.abs(totalTextRot) > 0.1) {
    ctx.rotate((totalTextRot * Math.PI) / 180);
  }
  const baseTextScale =
    st.preset === 'hormozi' || st.preset === 'karaoke' || st.preset === 'beat_pop' ? popScale : 1;
  const totalTextScale = baseTextScale * textAnim.scaleMul;
  if (Math.abs(totalTextScale - 1) > 0.005) {
    ctx.scale(totalTextScale, totalTextScale);
  }
  ensureCustomFontLoaded(st.fontFamily, st.fontFilePath);
  const familyPrefix = st.fontFamily ? `"${st.fontFamily}", ` : '';
  const weight = st.preset === 'poetry_serif' ? 500 : st.bold ? 700 : 500;
  ctx.font = `${weight} ${fontSize}px ${familyPrefix}"Inter", "Segoe UI", sans-serif`;
  ctx.textBaseline = 'middle';

  const trackEm = st.letterSpacing ?? 0;
  const canUseCanvasLetterSpacing = trackEm > 0.005 && 'letterSpacing' in ctx;
  if (canUseCanvasLetterSpacing) {
    (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = `${(trackEm * fontSize).toFixed(1)}px`;
  }

  const spaceW = ctx.measureText(' ').width * (st.preset === 'active_pill' ? 1.35 : 1);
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

  const lineHeight = fontSize * (st.lineHeight ?? 1.28);
  const totalH = lines.length * lineHeight;
  const lineWidths = lines.map(
    (ln) => ln.reduce((acc, w) => acc + w.width, 0) + spaceW * Math.max(0, ln.length - 1)
  );
  const widest = Math.max(...lineWidths, fontSize * 2);

  const padX = st.backdropEnabled ? (st.backdropPadding ?? 20) * (canvasW / 1080) : fontSize * 0.44;
  const padY = st.backdropEnabled ? (st.backdropPadding ?? 20) * 0.65 * (canvasW / 1080) : fontSize * 0.24;

  if (st.backdropEnabled || st.preset === 'glass_card') {
    const rad = (st.backdropRadius ?? 22) * (canvasW / 1080);
    const cardW = widest + padX * 2;
    const cardH = totalH + padY * 2;
    ctx.save();
    ctx.globalAlpha = baseGlobalAlpha * (st.backdropOpacity ?? (st.preset === 'glass_card' ? 0.58 : 0.72));
    ctx.fillStyle = st.backdropColor || '#0C101A';
    drawRoundedRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, rad);
    ctx.fill();
    if (st.preset === 'glass_card') {
      // Frosted glass sheen rim
      ctx.globalAlpha = baseGlobalAlpha * 0.22;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = Math.max(1.2, (1.5 / 1080) * canvasW);
      drawRoundedRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, rad);
      ctx.stroke();
    }
    ctx.restore();
  } else if (st.bgColor && st.bgColor !== 'transparent') {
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

  lines.forEach((ln, idx) => {
    const ly = -totalH / 2 + lineHeight * (idx + 0.5);
    const lnW = lineWidths[idx];
    let wx =
      st.align === 'left' ? -widest / 2 : st.align === 'right' ? widest / 2 - lnW : -lnW / 2;

    for (const w of ln) {
      const isCurrentlySung = timeMs >= w.startMs && timeMs < w.endMs;
      const hasStarted = timeMs >= w.startMs;
      const isSpokenNow = captionWordActive(st, w, timeMs);

      // Word-by-word reveal: hide upcoming words completely until their startMs
      if (st.preset === 'word_reveal' && !hasStarted) {
        wx += w.width + spaceW;
        continue;
      }

      const fillCol =
        st.preset === 'apple_live'
          ? isCurrentlySung
            ? '#FFFFFF'
            : st.color
          : st.preset === 'active_pill' && isCurrentlySung
            ? '#0B0C0E'
            : isSpokenNow
              ? captionAccent(st)
              : st.color;

      ctx.save();
      ctx.textAlign = 'left';

      // Per-preset motion, opacity & glowing pill styling
      if (st.preset === 'apple_live') {
        const wordAlpha = isCurrentlySung ? 1 : hasStarted ? 0.86 : 0.36;
        ctx.globalAlpha = baseGlobalAlpha * wordAlpha;
        if (isCurrentlySung) {
          const wcx = wx + w.width / 2;
          ctx.translate(wcx, ly - fontSize * 0.06);
          ctx.scale(1.06, 1.06);
          ctx.translate(-wcx, -ly);
          ctx.shadowColor = 'rgba(255,255,255,0.75)';
          ctx.shadowBlur = fontSize * 0.42;
        } else {
          ctx.shadowColor = 'rgba(0,0,0,0.45)';
          ctx.shadowBlur = fontSize * 0.14;
        }
      } else if (st.preset === 'active_pill') {
        if (isCurrentlySung) {
          const pillPadX = fontSize * 0.24;
          const pillPadY = fontSize * 0.16;
          const pillH = fontSize * 1.18;
          ctx.save();
          ctx.fillStyle = st.accentColor || '#F28C28';
          ctx.shadowColor = st.accentColor || '#F28C28';
          ctx.shadowBlur = fontSize * 0.38;
          drawRoundedRectPath(
            ctx,
            wx - pillPadX,
            ly - pillH / 2 - pillPadY * 0.15,
            w.width + pillPadX * 2,
            pillH,
            pillH * 0.34
          );
          ctx.fill();
          ctx.restore();
          const wcx = wx + w.width / 2;
          ctx.translate(wcx, ly);
          ctx.scale(1.05, 1.05);
          ctx.translate(-wcx, -ly);
        } else {
          ctx.shadowColor = 'rgba(0,0,0,0.72)';
          ctx.shadowBlur = fontSize * 0.18;
          ctx.shadowOffsetY = fontSize * 0.04;
        }
      } else if (st.preset === 'poetry_serif') {
        ctx.globalAlpha = baseGlobalAlpha * (isCurrentlySung ? 1 : hasStarted ? 0.92 : 0.78);
        ctx.shadowColor = isCurrentlySung ? st.accentColor || '#FBBF24' : 'rgba(0,0,0,0.65)';
        ctx.shadowBlur = isCurrentlySung ? fontSize * 0.45 : fontSize * 0.22;
      } else if (st.preset === 'glass_card') {
        if (isCurrentlySung) {
          const wcx = wx + w.width / 2;
          ctx.translate(wcx, ly);
          ctx.scale(1.05, 1.05);
          ctx.translate(-wcx, -ly);
          ctx.shadowColor = st.accentColor || '#F59E0B';
          ctx.shadowBlur = fontSize * 0.28;
        } else {
          ctx.shadowColor = 'rgba(0,0,0,0.5)';
          ctx.shadowBlur = fontSize * 0.12;
        }
      } else if (st.preset === 'word_reveal') {
        const enterU = Math.max(0, Math.min(1, (timeMs - w.startMs) / 130));
        const ease = 1 - Math.pow(1 - enterU, 3);
        ctx.globalAlpha = baseGlobalAlpha * ease;
        ctx.translate(0, (1 - ease) * fontSize * 0.22);
        ctx.shadowColor = isCurrentlySung ? st.accentColor || '#2DD4BF' : 'rgba(0,0,0,0.6)';
        ctx.shadowBlur = isCurrentlySung ? fontSize * 0.32 : fontSize * 0.16;
      } else if (st.preset === 'beat_pop') {
        if (isCurrentlySung) {
          const wcx = wx + w.width / 2;
          ctx.translate(wcx, ly - fontSize * 0.04);
          ctx.scale(1.12, 1.12);
          ctx.translate(-wcx, -ly);
        }
        ctx.shadowColor = st.accentColor || '#38BDF8';
        ctx.shadowBlur = fontSize * (isCurrentlySung ? 0.48 : 0.22);
        ctx.lineWidth = Math.max(2.5, fontSize * 0.1);
        ctx.lineJoin = 'round';
        ctx.strokeStyle = isCurrentlySung ? '#090B12' : 'rgba(9,11,18,0.85)';
        ctx.strokeText(w.word, wx, ly);
      } else {
        // Legacy / standard caption presets (minimal, hormozi, karaoke, neon, cinema)
        if (isSpokenNow) {
          const wcx = wx + w.width / 2;
          ctx.translate(wcx, ly);
          ctx.scale(1.06, 1.06);
          ctx.translate(-wcx, -ly);
        }
        if (st.strokeWidth && st.strokeWidth > 0.2) {
          ctx.lineWidth = Math.max(1, st.strokeWidth * (canvasW / 1080) * 2);
          ctx.lineJoin = 'round';
          ctx.strokeStyle = st.strokeColor || '#0C0D0F';
          ctx.strokeText(w.word, wx, ly);
        }
        if (st.preset === 'neon') {
          ctx.shadowColor = st.accentColor;
          ctx.shadowBlur = fontSize * 0.4;
          ctx.lineWidth = Math.max(2, fontSize * 0.08);
          ctx.strokeStyle = st.accentColor;
          ctx.strokeText(w.word, wx, ly);
        } else {
          if (st.shadowOpacity !== undefined || st.shadowBlur !== undefined) {
            ctx.shadowColor = st.shadowColor || `rgba(0,0,0,${st.shadowOpacity ?? 0.72})`;
            ctx.shadowBlur = (st.shadowBlur ?? 10) * (canvasW / 1080);
            ctx.shadowOffsetY = (st.shadowOffsetY ?? 4) * (canvasW / 1080);
          } else if (st.bgColor === 'transparent') {
            ctx.shadowColor = 'rgba(0,0,0,0.78)';
            ctx.shadowBlur = fontSize * 0.2;
            ctx.shadowOffsetY = fontSize * 0.06;
          }
          if (st.bgColor === 'transparent' && !(st.strokeWidth && st.strokeWidth > 0.2)) {
            ctx.lineWidth = Math.max(3, fontSize * 0.13);
            ctx.lineJoin = 'round';
            ctx.strokeStyle = '#08090B';
            ctx.strokeText(w.word, wx, ly);
          }
        }
      }

      if (
        st.strokeWidth &&
        st.strokeWidth > 0.2 &&
        (st.preset === 'apple_live' ||
          st.preset === 'active_pill' ||
          st.preset === 'poetry_serif' ||
          st.preset === 'glass_card' ||
          st.preset === 'word_reveal' ||
          st.preset === 'beat_pop')
      ) {
        ctx.lineWidth = Math.max(1, st.strokeWidth * (canvasW / 1080) * 2);
        ctx.lineJoin = 'round';
        ctx.strokeStyle = st.strokeColor || '#0C0D0F';
        ctx.strokeText(w.word, wx, ly);
      }

      ctx.fillStyle = fillCol;
      ctx.fillText(w.word, wx, ly);
      ctx.restore();

      wx += w.width + spaceW;
    }
  });

  if (canUseCanvasLetterSpacing) {
    (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = '0px';
  }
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

let cachedCompClipsRef: TimelineClip[] | null = null;
let cachedCompOutgoingMap = new Map<string, OutgoingTransitionTail>();
let cachedCompPrevSet = new Set<string>();
let cachedCompClipIndexMap = new Map<string, number>();

function getMemoizedClipAdjacency(clips: TimelineClip[]) {
  if (cachedCompClipsRef === clips) {
    return {
      outgoingTailMap: cachedCompOutgoingMap,
      adjacentPrevSet: cachedCompPrevSet,
      clipIndexMap: cachedCompClipIndexMap,
    };
  }
  const outgoingTailMap = new Map<string, OutgoingTransitionTail>();
  const adjacentPrevSet = new Set<string>();
  const clipIndexMap = new Map<string, number>();
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    clipIndexMap.set(c.id, i);
    if (c.disabled || (c.kind !== 'video' && c.kind !== 'image')) continue;
    const tail = findOutgoingTransitionTail(c, clips);
    if (tail) outgoingTailMap.set(c.id, tail);
    if (findAdjacentPrevClip(c, clips)) adjacentPrevSet.add(c.id);
  }
  cachedCompClipsRef = clips;
  cachedCompOutgoingMap = outgoingTailMap;
  cachedCompPrevSet = adjacentPrevSet;
  cachedCompClipIndexMap = clipIndexMap;
  return { outgoingTailMap, adjacentPrevSet, clipIndexMap };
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
    assets,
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
    hoverPreview = null,
    hoverMediaEl = null,
    nowMs = performance.now(),
  } = params;

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = bgColor || '#08090B';
  ctx.fillRect(0, 0, width, height);

  const trackOrder = new Map(tracks.map((t, idx) => [t.id, { track: t, idx }]));
  const { outgoingTailMap, adjacentPrevSet, clipIndexMap } = getMemoizedClipAdjacency(clips);

  const visibleNow = clips
    .filter((c) => {
      if (c.disabled) return false;
      const info = trackOrder.get(c.trackId);
      if (!info || info.track.hidden) return false;
      const tail = outgoingTailMap.get(c.id);
      const effEnd = c.timelineStartMs + c.durationMs + (tail ? tail.durationMs : 0);
      return timeMs >= c.timelineStartMs && timeMs < effEnd;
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

  const drawnRects = new Map<string, ClipOverlayRect>();

  // Resolve transient hover preview target clip (never mutates project state or undo history!)
  const visibleVisuals = visibleNow.filter(
    (c) => c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment' || c.kind === 'backdrop'
  );
  const assetMap = assets && assets.length > 0 ? new Map(assets.map((a) => [a.id, a])) : null;
  const mutedTrackIds = new Set(tracks.filter((t) => t.muted || (t.type === 'video' && t.hidden)).map((t) => t.id));
  const needsAudioSample =
    hoverPreview?.kind === 'musicTheme' || visibleNow.some((c) => c.kind === 'backdrop' && c.backdrop?.audioReactive);
  const liveAudioSample =
    needsAudioSample && assetMap
      ? sampleTimelineAudioEnergy(clips, assetMap, timeMs, mutedTrackIds)
      : { energy: 0, bands: [] };
  let hoverVisualTargetId: string | null = null;
  if (hoverPreview && visibleVisuals.length > 0) {
    const selVis = visibleVisuals.find((c) => c.id === selectedClipId) ?? null;
    if (hoverPreview.kind === 'lut') {
      const target =
        (selVis && (selVis.kind === 'adjustment' || !selVis.transform.blendMode || selVis.transform.blendMode === 'normal')
          ? selVis
          : null) ||
        visibleVisuals.find((c) => c.trackId === 'track-v1') ||
        visibleVisuals[0];
      hoverVisualTargetId = target?.id ?? null;
    } else if (
      hoverPreview.kind === 'look' ||
      hoverPreview.kind === 'transition' ||
      hoverPreview.kind === 'videoFx' ||
      (hoverPreview.kind === 'animation' && hoverPreview.target === 'visual')
    ) {
      hoverVisualTargetId = selVis?.id ?? visibleVisuals[visibleVisuals.length - 1]?.id ?? null;
    }
  }

  const visibleTexts = visibleNow.filter((c) => c.kind === 'text');
  const hoverTextTargetId =
    hoverPreview?.kind === 'animation' && hoverPreview.target === 'text'
      ? (visibleTexts.find((c) => c.id === selectedClipId) ?? visibleTexts[0])?.id ?? null
      : null;

  const applyHoverVisualOverride = (
    clip: TimelineClip
  ): { clip: TimelineClip; effTimeMs: number; forceNoAdjacent: boolean } => {
    if (!hoverPreview || clip.id !== hoverVisualTargetId) {
      return { clip, effTimeMs: timeMs, forceNoAdjacent: false };
    }
    if (hoverPreview.kind === 'lut') {
      return {
        clip: {
          ...clip,
          color: {
            ...clip.color,
            enabled: true,
            lutPath: hoverPreview.lutPath,
            intensity: clip.color.intensity ?? 1,
          },
        },
        effTimeMs: timeMs,
        forceNoAdjacent: false,
      };
    }
    if (hoverPreview.kind === 'look') {
      return {
        clip: {
          ...clip,
          color: {
            ...clip.color,
            enabled: true,
            look: hoverPreview.look,
            intensity: clip.color.intensity ?? 1,
          },
        },
        effTimeMs: timeMs,
        forceNoAdjacent: false,
      };
    }
    if (hoverPreview.kind === 'transition') {
      const dur = Math.max(250, Math.min(1400, hoverPreview.durationMs || 550));
      const cycle = dur + 450;
      const elapsed = Math.max(0, (nowMs - hoverPreview.startedAt) % cycle);
      return {
        clip: {
          ...clip,
          fadeInMs: 0,
          fadeOutMs: 0,
          durationMs: Math.max(clip.durationMs, dur + 600),
          transitionIn: { type: hoverPreview.transitionType, durationMs: dur },
        },
        effTimeMs: clip.timelineStartMs + elapsed,
        forceNoAdjacent: true,
      };
    }
    if (hoverPreview.kind === 'animation' && hoverPreview.target === 'visual') {
      const anim = hoverPreview.animation;
      if (hoverPreview.slot === 'in') {
        const dur = Math.max(250, anim.inDurMs ?? 450);
        const elapsed = Math.max(0, (nowMs - hoverPreview.startedAt) % (dur + 450));
        return {
          clip: { ...clip, fadeInMs: 0, fadeOutMs: 0, animation: anim },
          effTimeMs: clip.timelineStartMs + elapsed,
          forceNoAdjacent: false,
        };
      }
      if (hoverPreview.slot === 'out') {
        const dur = Math.max(250, anim.outDurMs ?? 450);
        const virtDur = dur + 450;
        const elapsed = Math.max(0, (nowMs - hoverPreview.startedAt) % virtDur);
        return {
          clip: { ...clip, fadeInMs: 0, fadeOutMs: 0, durationMs: virtDur, animation: anim },
          effTimeMs: clip.timelineStartMs + elapsed,
          forceNoAdjacent: false,
        };
      }
      const virtDur = 2400;
      const elapsed = Math.max(0, (nowMs - hoverPreview.startedAt) % virtDur);
      return {
        clip: { ...clip, fadeInMs: 0, fadeOutMs: 0, durationMs: virtDur, animation: anim },
        effTimeMs: clip.timelineStartMs + elapsed,
        forceNoAdjacent: false,
      };
    }
    if (hoverPreview.kind === 'videoFx') {
      return {
        clip: {
          ...clip,
          videoFx: { ...(clip.videoFx || {}), ...hoverPreview.videoFx },
        },
        effTimeMs: timeMs,
        forceNoAdjacent: false,
      };
    }
    return { clip, effTimeMs: timeMs, forceNoAdjacent: false };
  };

  const drawVisualPass = (rawBefore: boolean) => {
    // Live hover preview of a Music Theme behind lyrics/overlays when no backdrop clip is currently active
    const hasActiveBackdrop = visibleNow.some((c) => c.kind === 'backdrop');
    if (!rawBefore && hoverPreview?.kind === 'musicTheme' && !hasActiveBackdrop) {
      const hoverCfg = buildDefaultBackdropConfig(hoverPreview.themeId, { audioReactive: true });
      const hoverSec = Math.max(0, (nowMs - hoverPreview.startedAt) / 1000);
      const hoverCover =
        (hoverCfg.themeId === 'spotify_vinyl' || hoverCfg.themeId === 'cassette_deck') && assets
          ? (() => {
              const firstImg = assets.find((a) => a.kind === 'image');
              return firstImg ? imageElements.get(firstImg.id) ?? null : null;
            })()
          : null;
      drawMusicBackdrop(ctx, width, height, hoverCfg, hoverSec, liveAudioSample, hoverCover);
    }

    for (const clip of visibleNow) {
      if (clip.kind === 'backdrop' && clip.backdrop) {
        if (!rawBefore) {
          const isHoverSwap = hoverPreview?.kind === 'musicTheme';
          const activeCfg = isHoverSwap
            ? buildDefaultBackdropConfig(hoverPreview.themeId, {
                coverAssetId: clip.backdrop.coverAssetId,
                audioReactive: clip.backdrop.audioReactive,
              })
            : clip.backdrop;
          const localSec = isHoverSwap
            ? Math.max(0, (nowMs - hoverPreview.startedAt) / 1000)
            : Math.max(0, (timeMs - clip.timelineStartMs) / 1000);
          const coverImg = activeCfg.coverAssetId ? imageElements.get(activeCfg.coverAssetId) ?? null : null;
          const evalT = evaluateClipTransform(clip, timeMs);
          const fadeA = computeClipFadeAlpha(clip, timeMs);
          const alpha = Math.max(0, Math.min(1, evalT.opacity * fadeA));
          if (alpha > 0.005) {
            const bgCanvas = ensureScratchCanvas('music_backdrop', width, height);
            const bctx = bgCanvas?.getContext('2d');
            if (bgCanvas && bctx) {
              bctx.clearRect(0, 0, width, height);
              drawMusicBackdrop(bctx, width, height, activeCfg, localSec, liveAudioSample, coverImg);
              if (clip.mask && clip.mask.shape !== 'none') {
                const evalMask = evaluateClipMask(clip, timeMs);
                if (evalMask) applyFeatheredMaskToScratch(bctx, width, height, evalMask, localSec * 1000, null, clip.id);
              }
              ctx.save();
              ctx.globalAlpha = alpha;
              ctx.globalCompositeOperation = canvasCompositeForBlend(evalT.blendMode);
              ctx.drawImage(bgCanvas, 0, 0, width, height);
              ctx.restore();
            } else {
              drawMusicBackdrop(ctx, width, height, activeCfg, localSec, liveAudioSample, coverImg);
            }
            if (clip.videoFx) {
              applyCreativeVideoFxToCanvas(ctx, width, height, clip.videoFx, nowMs, alpha);
            }
          }
        }
        continue;
      }
      if (clip.kind === 'adjustment') {
        if (!rawBefore) {
          const ov = applyHoverVisualOverride(clip);
          applyAdjustmentLayer(ctx, width, height, ov.clip, ov.effTimeMs, nowMs);
        }
        continue;
      }
      if (clip.kind === 'video' && clip.assetId) {
        let source: HTMLVideoElement | HTMLCanvasElement | null = null;
        if (rawBefore && clip.originalAssetId && beforeVideoElements) {
          const bvid = beforeVideoElements.get(clip.id);
          const readyB = bvid && !bvid.seeking && bvid.readyState >= 2 && bvid.videoWidth > 0 ? bvid : null;
          source = readyB || beforeFrameCache?.get(clip.id) || null;
        }
        if (!source) {
          const vid = videoElements.get(clip.id);
          const readyVid = vid && !vid.seeking && vid.readyState >= 2 && vid.videoWidth > 0 ? vid : null;
          source = readyVid || frameCache.get(clip.id) || null;
        }
        if (source) {
          const ov = rawBefore
            ? { clip, effTimeMs: timeMs, forceNoAdjacent: false }
            : applyHoverVisualOverride(clip);
          const hasMask = !rawBefore && Boolean(ov.clip.mask && ov.clip.mask.shape !== 'none');
          const clipBlendOp = canvasCompositeForBlend(ov.clip.transform.blendMode);
          const hasBlendColorWashes =
            !rawBefore &&
            clipBlendOp !== 'source-over' &&
            ov.clip.color.enabled &&
            (Math.abs(ov.clip.color.temperature || 0) > 0.02 ||
              Math.abs(ov.clip.color.tint || 0) > 0.02 ||
              (ov.clip.color.fadedFilm || 0) > 0.02 ||
              Math.abs(ov.clip.color.colorDensity || 0) > 0.015 ||
              (ov.clip.color.vignette || 0) > 0.02 ||
              ov.clip.color.look === 'teal_orange' ||
              (ov.clip.color.gradientOverlay && ov.clip.color.gradientOverlay !== 'none') ||
              Math.abs(ov.clip.color.liftR || 0) > 0.005 ||
              Math.abs(ov.clip.color.liftG || 0) > 0.005 ||
              Math.abs(ov.clip.color.liftB || 0) > 0.005 ||
              Math.abs(ov.clip.color.gammaR || 0) > 0.005 ||
              Math.abs(ov.clip.color.gammaG || 0) > 0.005 ||
              Math.abs(ov.clip.color.gammaB || 0) > 0.005 ||
              Math.abs(ov.clip.color.gainR || 0) > 0.005 ||
              Math.abs(ov.clip.color.gainG || 0) > 0.005 ||
              Math.abs(ov.clip.color.gainB || 0) > 0.005);
          const alignMode = !rawBefore ? ov.clip.mask?.alignBlendMode : undefined;
          const useScratch = hasMask || hasBlendColorWashes || Boolean(alignMode && alignMode !== 'none');
          const maskLayer = useScratch ? ensureScratchCanvas('clip_mask_layer', width, height) : null;
          const mctx = useScratch && maskLayer ? maskLayer.getContext('2d') : null;
          if (mctx) mctx.clearRect(0, 0, width, height);
          const scratchMeta = mctx ? { op: clipBlendOp as GlobalCompositeOperation, alpha: 1 } : undefined;
          const r = drawVisualClip(
            mctx || ctx,
            width,
            height,
            ov.clip,
            source,
            ov.effTimeMs,
            rawBefore,
            ov.forceNoAdjacent ? null : outgoingTailMap.get(clip.id) ?? null,
            ov.forceNoAdjacent ? false : adjacentPrevSet.has(clip.id),
            scratchMeta
          );
          if (mctx && maskLayer && scratchMeta) {
            if (hasMask && (!alignMode || alignMode === 'none')) {
              const evalMask = evaluateClipMask(ov.clip, ov.effTimeMs);
              if (evalMask) {
                applyFeatheredMaskToScratch(
                  mctx,
                  width,
                  height,
                  evalMask,
                  Math.max(0, ov.effTimeMs - ov.clip.timelineStartMs), r, ov.clip.id
                );
              }
            }
            ctx.save();
            if (alignMode === 'difference') {
              ctx.globalCompositeOperation = 'difference';
              ctx.globalAlpha = 1;
            } else if (alignMode === 'onion') {
              ctx.globalCompositeOperation = 'source-over';
              ctx.globalAlpha = 0.5;
            } else {
              ctx.globalCompositeOperation = scratchMeta.op;
              ctx.globalAlpha = scratchMeta.alpha;
            }
            ctx.drawImage(maskLayer, 0, 0, width, height);
            ctx.restore();
          }
          if (!rawBefore && ov.clip.videoFx) {
            const clipAlpha =
              Math.max(0, Math.min(1, evaluateClipTransform(ov.clip, ov.effTimeMs).opacity)) *
              computeClipFadeAlpha(ov.clip, ov.effTimeMs);
            applyCreativeVideoFxToCanvas(ctx, width, height, ov.clip.videoFx, nowMs, clipAlpha);
          }
          if (r && !rawBefore) drawnRects.set(clip.id, r);
        }
      } else if (clip.kind === 'image' && clip.assetId) {
        const img = imageElements.get(clip.assetId);
        if (img && img.complete && img.naturalWidth > 0) {
          const ov = rawBefore
            ? { clip, effTimeMs: timeMs, forceNoAdjacent: false }
            : applyHoverVisualOverride(clip);
          const hasMask = !rawBefore && Boolean(ov.clip.mask && ov.clip.mask.shape !== 'none');
          const clipBlendOp = canvasCompositeForBlend(ov.clip.transform.blendMode);
          const hasBlendColorWashes =
            !rawBefore &&
            clipBlendOp !== 'source-over' &&
            ov.clip.color.enabled &&
            (Math.abs(ov.clip.color.temperature || 0) > 0.02 ||
              Math.abs(ov.clip.color.tint || 0) > 0.02 ||
              (ov.clip.color.fadedFilm || 0) > 0.02 ||
              Math.abs(ov.clip.color.colorDensity || 0) > 0.015 ||
              (ov.clip.color.vignette || 0) > 0.02 ||
              ov.clip.color.look === 'teal_orange' ||
              (ov.clip.color.gradientOverlay && ov.clip.color.gradientOverlay !== 'none') ||
              Math.abs(ov.clip.color.liftR || 0) > 0.005 ||
              Math.abs(ov.clip.color.liftG || 0) > 0.005 ||
              Math.abs(ov.clip.color.liftB || 0) > 0.005 ||
              Math.abs(ov.clip.color.gammaR || 0) > 0.005 ||
              Math.abs(ov.clip.color.gammaG || 0) > 0.005 ||
              Math.abs(ov.clip.color.gammaB || 0) > 0.005 ||
              Math.abs(ov.clip.color.gainR || 0) > 0.005 ||
              Math.abs(ov.clip.color.gainG || 0) > 0.005 ||
              Math.abs(ov.clip.color.gainB || 0) > 0.005);
          const useScratch = hasMask || hasBlendColorWashes;
          const maskLayer = useScratch ? ensureScratchCanvas('clip_mask_layer', width, height) : null;
          const mctx = useScratch && maskLayer ? maskLayer.getContext('2d') : null;
          if (mctx) mctx.clearRect(0, 0, width, height);
          const scratchMeta = mctx ? { op: clipBlendOp as GlobalCompositeOperation, alpha: 1 } : undefined;
          const r = drawVisualClip(
            mctx || ctx,
            width,
            height,
            ov.clip,
            img,
            ov.effTimeMs,
            rawBefore,
            ov.forceNoAdjacent ? null : outgoingTailMap.get(clip.id) ?? null,
            ov.forceNoAdjacent ? false : adjacentPrevSet.has(clip.id),
            scratchMeta
          );
          if (mctx && maskLayer && scratchMeta) {
            if (hasMask) {
              const evalMask = evaluateClipMask(ov.clip, ov.effTimeMs);
              if (evalMask) {
                applyFeatheredMaskToScratch(
                  mctx,
                  width,
                  height,
                  evalMask,
                  Math.max(0, ov.effTimeMs - ov.clip.timelineStartMs), r, ov.clip.id
                );
              }
            }
            ctx.save();
            ctx.globalCompositeOperation = scratchMeta.op;
            ctx.globalAlpha = scratchMeta.alpha;
            ctx.drawImage(maskLayer, 0, 0, width, height);
            ctx.restore();
          }
          if (!rawBefore && ov.clip.videoFx) {
            const clipAlpha =
              Math.max(0, Math.min(1, evaluateClipTransform(ov.clip, ov.effTimeMs).opacity)) *
              computeClipFadeAlpha(ov.clip, ov.effTimeMs);
            applyCreativeVideoFxToCanvas(ctx, width, height, ov.clip.videoFx, nowMs, clipAlpha);
          }
          if (r && !rawBefore) drawnRects.set(clip.id, r);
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

  // Transient live hover preview for FX Overlays (.mp4) and Stickers (.webm / .png / .webp)
  if (hoverPreview && (hoverPreview.kind === 'overlay' || hoverPreview.kind === 'sticker') && hoverMediaEl) {
    const isVid = hoverMediaEl instanceof HTMLVideoElement;
    const sw = isVid ? hoverMediaEl.videoWidth : hoverMediaEl.naturalWidth;
    const sh = isVid ? hoverMediaEl.videoHeight : hoverMediaEl.naturalHeight;
    const ready = isVid ? hoverMediaEl.readyState >= 2 && sw > 0 : hoverMediaEl.complete && sw > 0;
    if (ready && sw > 0 && sh > 0) {
      ctx.save();
      if (hoverPreview.kind === 'overlay') {
        const blendOp = canvasCompositeForBlend(hoverPreview.blendMode || 'screen');
        if (blendOp !== 'source-over') ctx.globalCompositeOperation = blendOp;
        const srcAspect = sw / sh;
        const dstAspect = width / height;
        let sx = 0;
        let sy = 0;
        let sW = sw;
        let sH = sh;
        if (srcAspect > dstAspect) {
          sW = sh * dstAspect;
          sx = (sw - sW) / 2;
        } else {
          sH = sw / dstAspect;
          sy = (sh - sH) / 2;
        }
        ctx.drawImage(hoverMediaEl, sx, sy, sW, sH, 0, 0, width, height);
      } else {
        // Sticker preview: centered at 55% contain-fit matching default stack placement
        const maxW = width * 0.55;
        const maxH = height * 0.55;
        const scale = Math.min(maxW / sw, maxH / sh);
        const dw = sw * scale;
        const dh = sh * scale;
        ctx.drawImage(hoverMediaEl, (width - dw) / 2, (height - dh) / 2, dw, dh);
      }
      ctx.restore();
    }
  }

  let selectedRect: ClipOverlayRect | null = null;

  for (const clip of visibleNow) {
    if (clip.id === selectedClipId && (clip.kind === 'video' || clip.kind === 'image')) {
      const exact = drawnRects.get(clip.id);
      if (exact) {
        selectedRect = exact;
      } else {
        const et = evaluateClipTransform(clip, timeMs);
        selectedRect = {
          cx: 0.5 + et.x * 0.5,
          cy: 0.5 + et.y * 0.5,
          w: et.boxScaleX ?? et.scale,
          h: et.boxScaleY ?? et.scale,
        };
      }
    }
    if (clip.kind === 'text') {
      let textClipToDraw = clip;
      let textTimeMs = timeMs;
      if (hoverPreview?.kind === 'animation' && hoverPreview.target === 'text' && clip.id === hoverTextTargetId) {
        const anim = hoverPreview.animation;
        const dur = Math.max(250, anim.inDurMs ?? 350);
        const elapsed = Math.max(0, (nowMs - hoverPreview.startedAt) % (dur + 450));
        textClipToDraw = { ...clip, fadeInMs: 0, fadeOutMs: 0, animation: anim };
        textTimeMs = clip.timelineStartMs + elapsed;
      } else if (
        hoverPreview?.kind === 'musicTheme' &&
        hoverPreview.styleLyrics !== false &&
        clip.textStyle &&
        !clip.textStyle.titleTemplate
      ) {
        const spec = getMusicTheme(hoverPreview.themeId);
        const pal = spec.palettes.find((p) => p.id === spec.defaultPaletteId) ?? spec.palettes[0];
        const previewPreset = spec.pairedLyricPreset;
        textClipToDraw = {
          ...clip,
          textStyle: {
            ...clip.textStyle,
            preset: previewPreset,
            accentColor: previewPreset === 'apple_live' ? '#FFFFFF' : pal.accent,
            color: previewPreset === 'poetry_serif' ? '#FFF8EC' : '#FFFFFF',
            bgColor: 'transparent',
            uppercase: previewPreset === 'beat_pop',
            bold: previewPreset !== 'poetry_serif',
            fontFamily:
              previewPreset === 'poetry_serif'
                ? 'Georgia'
                : previewPreset === 'active_pill' || previewPreset === 'beat_pop'
                  ? 'Space Grotesk'
                  : 'Plus Jakarta Sans',
            letterSpacing: previewPreset === 'poetry_serif' ? 0.08 : 0,
            backdropEnabled: previewPreset === 'glass_card',
            backdropColor: '#0C101A',
            backdropOpacity: 0.58,
            backdropRadius: 22,
            backdropPadding: 24,
          },
        };
      }
      const rect = textClipToDraw.textStyle?.titleTemplate
        ? drawTitleClip(ctx, width, height, textClipToDraw, textTimeMs)
        : drawTextClip(ctx, width, height, textClipToDraw, textTimeMs);
      if (clip.id === selectedClipId && rect) {
        selectedRect = rect;
      }
    }
  }

  // Live looping Motion Graphic Title hover preview directly over the Cinema Monitor!
  if (hoverPreview?.kind === 'title') {
    const previewClip = makePreviewTitleClip(hoverPreview.templateId);
    const loopMs = Math.min(3400, Math.max(2200, previewClip.durationMs));
    const elapsed = Math.max(0, (nowMs - hoverPreview.startedAt) % (loopMs + 350));
    const sampleClip = { ...previewClip, durationMs: loopMs };
    drawTitleClip(ctx, width, height, sampleClip, Math.min(loopMs - 10, elapsed));
  }

  drawOverlays(ctx, width, height, showSafeZones, showGrid, aspectRatio, snapCrosshair);
  return { selectedRect };
}
