import type { ClipColor } from '../../shared/types';

export interface FrameColorStats {
  meanLuma: number;     // 0..1
  stdLuma: number;      // 0..0.5
  meanSat: number;      // 0..1
  warmBias: number;     // (R - B) / 255 -> -1..1
  tintBias: number;     // ((R + B)/2 - G) / 255 -> -1..1
  swatches: string[];   // 5 representative hex swatches from the reference
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function rgbToHex(r: number, g: number, b: number): string {
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`.toUpperCase();
}

export function analyzeDrawableColorStats(
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement
): FrameColorStats | null {
  const W = 96;
  const H = 96;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  try {
    ctx.drawImage(source, 0, 0, W, H);
    const data = ctx.getImageData(0, 0, W, H).data;
    const total = W * H;

    let sumL = 0;
    let sumL2 = 0;
    let sumSat = 0;
    let sumWarm = 0;
    let sumTint = 0;

    // 5 luma-bucketed palette accumulators (shadows -> highlights)
    const buckets = Array.from({ length: 5 }, () => ({ r: 0, g: 0, b: 0, n: 0 }));

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const rn = r / 255;
      const gn = g / 255;
      const bn = b / 255;
      const luma = 0.2126 * rn + 0.7152 * gn + 0.0722 * bn;
      const maxC = Math.max(rn, gn, bn);
      const minC = Math.min(rn, gn, bn);
      const sat = maxC > 0.001 ? (maxC - minC) / maxC : 0;

      sumL += luma;
      sumL2 += luma * luma;
      sumSat += sat;
      sumWarm += rn - bn;
      sumTint += (rn + bn) * 0.5 - gn;

      const bi = Math.min(4, Math.floor(luma * 5));
      buckets[bi].r += r;
      buckets[bi].g += g;
      buckets[bi].b += b;
      buckets[bi].n += 1;
    }

    const meanLuma = sumL / total;
    const stdLuma = Math.sqrt(Math.max(0, sumL2 / total - meanLuma * meanLuma));
    const meanSat = sumSat / total;
    const warmBias = sumWarm / total;
    const tintBias = sumTint / total;

    const swatches = buckets.map((bk, idx) => {
      if (bk.n === 0) {
        const g = Math.round(((idx + 0.5) / 5) * 255);
        return rgbToHex(g, g, g);
      }
      return rgbToHex(bk.r / bk.n, bk.g / bk.n, bk.b / bk.n);
    });

    return { meanLuma, stdLuma, meanSat, warmBias, tintBias, swatches };
  } catch {
    return null;
  }
}

export async function analyzeImageFileColorStats(file: File): Promise<FrameColorStats | null> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode reference image'));
      el.src = url;
    });
    return analyzeDrawableColorStats(img);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function computeColorMatchPatch(
  clipStats: FrameColorStats,
  refStats: FrameColorStats,
  strength = 0.85
): Partial<ClipColor> {
  const k = clamp(strength, 0.1, 1);

  // Map luminance, contrast, saturation, warm/cool and tint deltas cleanly into ShutDaCut's 1:1 ClipColor range
  const dLuma = (refStats.meanLuma - clipStats.meanLuma) * 0.85 * k;
  const contrastRatio = (refStats.stdLuma + 0.04) / (clipStats.stdLuma + 0.04);
  const dContrast = (contrastRatio - 1) * 0.48 * k;
  const satRatio = (refStats.meanSat + 0.05) / (clipStats.meanSat + 0.05);
  const dSat = (satRatio - 1) * 0.55 * k;
  const dTemp = (refStats.warmBias - clipStats.warmBias) * 2.1 * k;
  const dTint = (refStats.tintBias - clipStats.tintBias) * 1.9 * k;

  return {
    enabled: true,
    look: 'none',
    brightness: Number(clamp(dLuma, -0.35, 0.35).toFixed(2)),
    contrast: Number(clamp(dContrast, -0.35, 0.42).toFixed(2)),
    saturation: Number(clamp(dSat, -0.75, 0.75).toFixed(2)),
    temperature: Number(clamp(dTemp, -0.85, 0.85).toFixed(2)),
    tint: Number(clamp(dTint, -0.75, 0.75).toFixed(2)),
  };
}
