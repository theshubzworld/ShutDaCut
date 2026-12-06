/**
 * Pure TypeScript Adobe .CUBE 3D LUT parser & trilinear Canvas2D preview renderer.
 * 100% local, zero external deps, matches FFmpeg `lut3d=interp=trilinear` 1:1.
 */

export interface ParsedCubeLut {
  title: string;
  size: number;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
  /** Flat RGB float triplets in standard Adobe .CUBE order (R changes fastest, then G, then B). */
  data: Float32Array;
}

const lutCache = new Map<string, ParsedCubeLut | null>();
const lutPending = new Map<string, Promise<ParsedCubeLut | null>>();
let onLutReadyListeners: Array<() => void> = [];

export function subscribeLutReady(cb: () => void): () => void {
  onLutReadyListeners.push(cb);
  return () => {
    onLutReadyListeners = onLutReadyListeners.filter((f) => f !== cb);
  };
}

export function parseCubeLut(rawText: string, fallbackTitle = '3D LUT'): ParsedCubeLut | null {
  const lines = rawText.split(/\r?\n/);
  let title = fallbackTitle;
  let size = 0;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  const values: number[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('TITLE')) {
      const m = line.match(/TITLE\s+"?([^"]+)"?/i);
      if (m?.[1]) title = m[1].trim();
      continue;
    }
    if (line.startsWith('LUT_3D_SIZE')) {
      const n = parseInt(line.split(/\s+/)[1] || '0', 10);
      if (n >= 2 && n <= 129) size = n;
      continue;
    }
    if (line.startsWith('DOMAIN_MIN')) {
      const parts = line.split(/\s+/).slice(1).map(Number);
      if (parts.length === 3 && parts.every(Number.isFinite)) {
        domainMin = [parts[0], parts[1], parts[2]];
      }
      continue;
    }
    if (line.startsWith('DOMAIN_MAX')) {
      const parts = line.split(/\s+/).slice(1).map(Number);
      if (parts.length === 3 && parts.every(Number.isFinite)) {
        domainMax = [parts[0], parts[1], parts[2]];
      }
      continue;
    }
    if (/^[A-Z_]/i.test(line)) continue;

    const parts = line.split(/\s+/);
    if (parts.length >= 3) {
      const r = parseFloat(parts[0]);
      const g = parseFloat(parts[1]);
      const b = parseFloat(parts[2]);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        values.push(r, g, b);
      }
    }
  }

  if (size < 2) {
    // Infer cube size if header omitted
    const count = values.length / 3;
    const inferred = Math.round(Math.cbrt(count));
    if (inferred >= 2 && inferred * inferred * inferred === count) {
      size = inferred;
    } else {
      return null;
    }
  }

  const expected = size * size * size * 3;
  if (values.length < expected) return null;

  return {
    title,
    size,
    domainMin,
    domainMax,
    data: new Float32Array(values.slice(0, expected)),
  };
}

/**
 * Synchronously retrieves a cached 3D LUT for 60fps canvas rendering.
 * If not yet loaded, kicks off an async IPC read and notifies preview listeners on completion.
 */
export function getOrRequestCubeLut(filePath: string | undefined): ParsedCubeLut | null {
  if (!filePath) return null;
  if (lutCache.has(filePath)) return lutCache.get(filePath) ?? null;
  if (lutPending.has(filePath)) return null;

  const reader = window.shutdacut?.readLutFile;
  if (!reader) return null;

  const promise = reader(filePath)
    .then((text) => {
      const parsed = text ? parseCubeLut(text) : null;
      lutCache.set(filePath, parsed);
      lutPending.delete(filePath);
      if (parsed) {
        for (const cb of onLutReadyListeners) cb();
      }
      return parsed;
    })
    .catch(() => {
      lutCache.set(filePath, null);
      lutPending.delete(filePath);
      return null;
    });

  lutPending.set(filePath, promise);
  return null;
}

export function cacheParsedCubeLut(filePath: string, lut: ParsedCubeLut): void {
  lutCache.set(filePath, lut);
}

/**
 * Sample a 3D LUT using trilinear interpolation for RGB in [0..1].
 */
export function sampleCubeLut(
  lut: ParsedCubeLut,
  rIn: number,
  gIn: number,
  bIn: number
): [number, number, number] {
  const n = lut.size;
  const maxIdx = n - 1;
  const d = lut.data;

  const nr = Math.max(0, Math.min(1, (rIn - lut.domainMin[0]) / Math.max(1e-6, lut.domainMax[0] - lut.domainMin[0])));
  const ng = Math.max(0, Math.min(1, (gIn - lut.domainMin[1]) / Math.max(1e-6, lut.domainMax[1] - lut.domainMin[1])));
  const nb = Math.max(0, Math.min(1, (bIn - lut.domainMin[2]) / Math.max(1e-6, lut.domainMax[2] - lut.domainMin[2])));

  const rf = nr * maxIdx;
  const gf = ng * maxIdx;
  const bf = nb * maxIdx;

  const r0 = Math.floor(rf);
  const g0 = Math.floor(gf);
  const b0 = Math.floor(bf);
  const r1 = Math.min(maxIdx, r0 + 1);
  const g1 = Math.min(maxIdx, g0 + 1);
  const b1 = Math.min(maxIdx, b0 + 1);

  const dr = rf - r0;
  const dg = gf - g0;
  const db = bf - b0;

  const idx = (r: number, g: number, b: number) => ((b * n + g) * n + r) * 3;

  const c000 = idx(r0, g0, b0);
  const c100 = idx(r1, g0, b0);
  const c010 = idx(r0, g1, b0);
  const c110 = idx(r1, g1, b0);
  const c001 = idx(r0, g0, b1);
  const c101 = idx(r1, g0, b1);
  const c011 = idx(r0, g1, b1);
  const c111 = idx(r1, g1, b1);

  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

  const outR = lerp(
    lerp(lerp(d[c000], d[c100], dr), lerp(d[c010], d[c110], dr), dg),
    lerp(lerp(d[c001], d[c101], dr), lerp(d[c011], d[c111], dr), dg),
    db
  );
  const outG = lerp(
    lerp(lerp(d[c000 + 1], d[c100 + 1], dr), lerp(d[c010 + 1], d[c110 + 1], dr), dg),
    lerp(lerp(d[c001 + 1], d[c101 + 1], dr), lerp(d[c011 + 1], d[c111 + 1], dr), dg),
    db
  );
  const outB = lerp(
    lerp(lerp(d[c000 + 2], d[c100 + 2], dr), lerp(d[c010 + 2], d[c110 + 2], dr), dg),
    lerp(lerp(d[c001 + 2], d[c101 + 2], dr), lerp(d[c011 + 2], d[c111 + 2], dr), dg),
    db
  );

  return [
    Math.max(0, Math.min(1, outR)),
    Math.max(0, Math.min(1, outG)),
    Math.max(0, Math.min(1, outB)),
  ];
}

let lutWorkCanvas: HTMLCanvasElement | null = null;
let lutWorkCtx: CanvasRenderingContext2D | null = null;

/**
 * Applies a parsed 3D .CUBE LUT to a drawable (HTMLVideoElement/HTMLImageElement/HTMLCanvasElement)
 * onto an offscreen canvas sized for crisp 60fps playback (capped at 480px max edge for real-time speed).
 */
export function renderDrawableWithCubeLut(
  source: CanvasImageSource,
  srcX: number,
  srcY: number,
  srcW: number,
  srcH: number,
  lut: ParsedCubeLut,
  intensity: number
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const k = Math.max(0, Math.min(1, intensity));
  if (k <= 0.01) return null;

  const maxEdge = 480;
  const scale = Math.min(1, maxEdge / Math.max(1, srcW, srcH));
  const w = Math.max(2, Math.round(srcW * scale));
  const h = Math.max(2, Math.round(srcH * scale));

  if (!lutWorkCanvas) {
    lutWorkCanvas = document.createElement('canvas');
    lutWorkCtx = lutWorkCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (!lutWorkCtx) return null;

  if (lutWorkCanvas.width !== w || lutWorkCanvas.height !== h) {
    lutWorkCanvas.width = w;
    lutWorkCanvas.height = h;
  }

  lutWorkCtx.clearRect(0, 0, w, h);
  lutWorkCtx.drawImage(source, srcX, srcY, srcW, srcH, 0, 0, w, h);

  const img = lutWorkCtx.getImageData(0, 0, w, h);
  const px = img.data;
  const n = lut.size;
  const maxIdx = n - 1;
  const d = lut.data;
  const inv255 = 1 / 255;
  const invK = 1 - k;
  const dMinR = lut.domainMin[0];
  const dMinG = lut.domainMin[1];
  const dMinB = lut.domainMin[2];
  const invSpanR = 1 / Math.max(1e-6, lut.domainMax[0] - dMinR);
  const invSpanG = 1 / Math.max(1e-6, lut.domainMax[1] - dMinG);
  const invSpanB = 1 / Math.max(1e-6, lut.domainMax[2] - dMinB);

  // Fast inline trilinear pass (avoids per-pixel tuple allocation for silky 60fps!)
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] === 0) continue;
    const r01 = px[i] * inv255;
    const g01 = px[i + 1] * inv255;
    const b01 = px[i + 2] * inv255;

    const nr = Math.max(0, Math.min(1, (r01 - dMinR) * invSpanR));
    const ng = Math.max(0, Math.min(1, (g01 - dMinG) * invSpanG));
    const nb = Math.max(0, Math.min(1, (b01 - dMinB) * invSpanB));

    const rf = nr * maxIdx;
    const gf = ng * maxIdx;
    const bf = nb * maxIdx;

    const r0 = rf | 0;
    const g0 = gf | 0;
    const b0 = bf | 0;
    const r1 = r0 < maxIdx ? r0 + 1 : maxIdx;
    const g1 = g0 < maxIdx ? g0 + 1 : maxIdx;
    const b1 = b0 < maxIdx ? b0 + 1 : maxIdx;

    const dr = rf - r0;
    const dg = gf - g0;
    const db = bf - b0;

    const b0n = b0 * n;
    const b1n = b1 * n;
    const c000 = ((b0n + g0) * n + r0) * 3;
    const c100 = ((b0n + g0) * n + r1) * 3;
    const c010 = ((b0n + g1) * n + r0) * 3;
    const c110 = ((b0n + g1) * n + r1) * 3;
    const c001 = ((b1n + g0) * n + r0) * 3;
    const c101 = ((b1n + g0) * n + r1) * 3;
    const c011 = ((b1n + g1) * n + r0) * 3;
    const c111 = ((b1n + g1) * n + r1) * 3;

    const rL0 = d[c000] + (d[c100] - d[c000]) * dr;
    const rL1 = d[c010] + (d[c110] - d[c010]) * dr;
    const rH0 = d[c001] + (d[c101] - d[c001]) * dr;
    const rH1 = d[c011] + (d[c111] - d[c011]) * dr;
    const lutR = rL0 + (rL1 - rL0) * dg + (rH0 + (rH1 - rH0) * dg - (rL0 + (rL1 - rL0) * dg)) * db;

    const gL0 = d[c000 + 1] + (d[c100 + 1] - d[c000 + 1]) * dr;
    const gL1 = d[c010 + 1] + (d[c110 + 1] - d[c010 + 1]) * dr;
    const gH0 = d[c001 + 1] + (d[c101 + 1] - d[c001 + 1]) * dr;
    const gH1 = d[c011 + 1] + (d[c111 + 1] - d[c011 + 1]) * dr;
    const lutG = gL0 + (gL1 - gL0) * dg + (gH0 + (gH1 - gH0) * dg - (gL0 + (gL1 - gL0) * dg)) * db;

    const bL0 = d[c000 + 2] + (d[c100 + 2] - d[c000 + 2]) * dr;
    const bL1 = d[c010 + 2] + (d[c110 + 2] - d[c010 + 2]) * dr;
    const bH0 = d[c001 + 2] + (d[c101 + 2] - d[c001 + 2]) * dr;
    const bH1 = d[c011 + 2] + (d[c111 + 2] - d[c011 + 2]) * dr;
    const lutB = bL0 + (bL1 - bL0) * dg + (bH0 + (bH1 - bH0) * dg - (bL0 + (bL1 - bL0) * dg)) * db;

    px[i] = Math.max(0, Math.min(255, Math.round((r01 * invK + lutR * k) * 255)));
    px[i + 1] = Math.max(0, Math.min(255, Math.round((g01 * invK + lutG * k) * 255)));
    px[i + 2] = Math.max(0, Math.min(255, Math.round((b01 * invK + lutB * k) * 255)));
  }

  lutWorkCtx.putImageData(img, 0, 0);
  return lutWorkCanvas;
}
