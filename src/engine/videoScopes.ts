import type { ClipColor } from '../../shared/types';

export interface ExposureStats {
  meanLuma: number;
  p5: number;
  p50: number;
  p95: number;
  spread: number;
  pctClippedHigh: number; // % pixels with luma >= 242 (~95%)
  pctCrushedLow: number; // % pixels with luma <= 10 (~4%)
  lumaBins: number[]; // 64 normalized bins (0..1)
  rBins: number[];
  gBins: number[];
  bBins: number[];
  sampleWidth: number;
  sampleHeight: number;
}

let sampleCanvas: HTMLCanvasElement | null = null;
let zebraCanvas: HTMLCanvasElement | null = null;

function getScratch(kind: 'sample' | 'zebra', w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  let el = kind === 'sample' ? sampleCanvas : zebraCanvas;
  if (!el) {
    el = document.createElement('canvas');
    if (kind === 'sample') sampleCanvas = el;
    else zebraCanvas = el;
  }
  if (el.width !== w || el.height !== h) {
    el.width = w;
    el.height = h;
  }
  return el;
}

/**
 * Computes real-time luma + RGB histogram and exposure clipping metrics from any rendered canvas
 * using a fast 160x90 downsampled readback (<0.5ms per call).
 */
export function analyzeCanvasExposure(source: HTMLCanvasElement): ExposureStats | null {
  if (!source || source.width < 2 || source.height < 2) return null;
  const sw = 160;
  const sh = Math.max(40, Math.min(120, Math.round((source.height / source.width) * sw)));
  const scratch = getScratch('sample', sw, sh);
  const sctx = scratch?.getContext('2d', { willReadFrequently: true });
  if (!scratch || !sctx) return null;

  try {
    sctx.clearRect(0, 0, sw, sh);
    sctx.drawImage(source, 0, 0, source.width, source.height, 0, 0, sw, sh);
    const { data } = sctx.getImageData(0, 0, sw, sh);
    const hist256 = new Uint32Array(256);
    const lBins = new Uint32Array(64);
    const rBins = new Uint32Array(64);
    const gBins = new Uint32Array(64);
    const bBins = new Uint32Array(64);

    let sumLuma = 0;
    let clippedHigh = 0;
    let crushedLow = 0;
    const total = sw * sh;

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const y = Math.max(0, Math.min(255, Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)));
      hist256[y]++;
      lBins[y >> 2]++;
      rBins[r >> 2]++;
      gBins[g >> 2]++;
      bBins[b >> 2]++;
      sumLuma += y;
      if (y >= 242) clippedHigh++;
      if (y <= 10) crushedLow++;
    }

    const percentile = (p: number): number => {
      const target = total * p;
      let acc = 0;
      for (let v = 0; v < 256; v++) {
        acc += hist256[v];
        if (acc >= target) return v;
      }
      return 255;
    };

    const normalize = (bins: Uint32Array): number[] => {
      let peak = 1;
      for (let i = 0; i < bins.length; i++) if (bins[i] > peak) peak = bins[i];
      const out = new Array<number>(bins.length);
      for (let i = 0; i < bins.length; i++) out[i] = bins[i] / peak;
      return out;
    };

    const p5 = percentile(0.05);
    const p50 = percentile(0.5);
    const p95 = percentile(0.95);

    return {
      meanLuma: Number((sumLuma / Math.max(1, total)).toFixed(1)),
      p5,
      p50,
      p95,
      spread: p95 - p5,
      pctClippedHigh: Number(((clippedHigh / Math.max(1, total)) * 100).toFixed(2)),
      pctCrushedLow: Number(((crushedLow / Math.max(1, total)) * 100).toFixed(2)),
      lumaBins: normalize(lBins),
      rBins: normalize(rBins),
      gBins: normalize(gBins),
      bBins: normalize(bBins),
      sampleWidth: sw,
      sampleHeight: sh,
    };
  } catch {
    return null;
  }
}

/**
 * Draws non-destructive highlight (>95% red) and crushed-shadow (<4% cyan) zebra stripes
 * directly over the live Cinema Monitor preview canvas. Never used in exports or MCP captures.
 */
export function drawZebrasOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  nowMs: number
): void {
  const sw = 160;
  const sh = Math.max(40, Math.min(120, Math.round((height / Math.max(1, width)) * sw)));
  const srcScratch = getScratch('sample', sw, sh);
  const zScratch = getScratch('zebra', sw, sh);
  const sctx = srcScratch?.getContext('2d', { willReadFrequently: true });
  const zctx = zScratch?.getContext('2d');
  if (!srcScratch || !zScratch || !sctx || !zctx) return;

  try {
    sctx.clearRect(0, 0, sw, sh);
    sctx.drawImage(ctx.canvas, 0, 0, width, height, 0, 0, sw, sh);
    const srcImg = sctx.getImageData(0, 0, sw, sh);
    const sd = srcImg.data;
    const zImg = zctx.createImageData(sw, sh);
    const zd = zImg.data;
    const phase = Math.floor(nowMs / 120) % 6;

    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const idx = (y * sw + x) * 4;
        const luma = 0.2126 * sd[idx] + 0.7152 * sd[idx + 1] + 0.0722 * sd[idx + 2];
        const stripe = ((x + y + phase) % 6) < 2;
        if (!stripe) continue;
        if (luma >= 242) {
          zd[idx] = 244;
          zd[idx + 1] = 63;
          zd[idx + 2] = 94;
          zd[idx + 3] = 215;
        } else if (luma <= 10) {
          zd[idx] = 56;
          zd[idx + 1] = 189;
          zd[idx + 2] = 248;
          zd[idx + 3] = 185;
        }
      }
    }

    zctx.putImageData(zImg, 0, 0);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(zScratch, 0, 0, sw, sh, 0, 0, width, height);
    ctx.restore();
  } catch {
    /* ignore tainted canvas */
  }
}

/**
 * Computes a studio-safe exposure recovery & balance color patch from measured ExposureStats.
 * When `underMasterLut` is true, protects against S-curve contrast stacking (never pushes positive contrast).
 */
export function computeAutoBalancePatch(
  stats: ExposureStats,
  underMasterLut: boolean,
  currentColor?: Partial<ClipColor>
): Partial<ClipColor> {
  const curBright = currentColor?.brightness ?? 0;
  const curContrast = currentColor?.contrast ?? 0;
  const curHighlights = currentColor?.highlights ?? 0;
  const curShadows = currentColor?.shadows ?? 0;

  let nextBright = curBright;
  let nextContrast = curContrast;
  let nextHighlights = curHighlights;
  let nextShadows = curShadows;

  // 1. Target balanced cinematic midtone (~118 luma) with highlight ceiling protection (P95 <= 212)
  const targetMean = 118;
  const deltaMean = (targetMean - stats.meanLuma) / 255;
  nextBright = Math.max(-0.22, Math.min(0.22, curBright + deltaMean * 0.65));

  // 2. Highlight roll-off if hot (>220 P95 or >1.5% clipped highlights)
  if (stats.p95 > 220 || stats.pctClippedHigh > 1.5) {
    const excess = Math.max((stats.p95 - 212) / 140, stats.pctClippedHigh / 35);
    nextHighlights = Math.max(-0.35, curHighlights - Math.min(0.22, 0.06 + excess * 0.16));
    nextBright = Math.min(nextBright, curBright - Math.min(0.10, excess * 0.08));
  }

  // 3. Shadow lift if crushed (P5 < 18 or >4% crushed blacks)
  if (stats.p5 < 18 || stats.pctCrushedLow > 4.0) {
    const crush = Math.max((20 - stats.p5) / 100, stats.pctCrushedLow / 45);
    nextShadows = Math.min(0.32, Math.max(curShadows, 0) + Math.min(0.22, 0.05 + crush * 0.15));
  }

  // 4. Master LUT Contrast-Stacking Guard
  if (underMasterLut) {
    if (nextContrast > 0.02) nextContrast = 0;
    if (stats.spread > 188) {
      nextContrast = Math.max(-0.14, Math.min(nextContrast, -0.05));
    }
  } else if (stats.spread < 125) {
    nextContrast = Math.min(0.14, curContrast + 0.06);
  } else if (stats.spread > 205) {
    nextContrast = Math.max(-0.14, curContrast - 0.06);
  }

  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  return {
    enabled: true,
    brightness: r3(nextBright),
    contrast: r3(nextContrast),
    highlights: r3(nextHighlights),
    shadows: r3(nextShadows),
  };
}
