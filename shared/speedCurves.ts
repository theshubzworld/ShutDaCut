import type { SpeedCurveId, TimelineClip } from './types';

export interface SpeedCurvePreset {
  id: SpeedCurveId;
  label: string;
  desc: string;
  /** Control points along normalized timeline progress u in [0..1] -> relative speed multiplier */
  points: Array<[number, number]>;
}

export const SPEED_CURVE_PRESETS: SpeedCurvePreset[] = [
  {
    id: 'none',
    label: 'None',
    desc: 'Constant playback rate',
    points: [
      [0, 1],
      [1, 1],
    ],
  },
  {
    id: 'montage',
    label: 'Montage',
    desc: 'Slow build → fast punch → smooth slow-mo drop',
    points: [
      [0, 0.7],
      [0.25, 1.9],
      [0.5, 1.5],
      [0.75, 0.45],
      [1, 1.1],
    ],
  },
  {
    id: 'hero',
    label: 'Hero',
    desc: 'Fast zoom-in → epic slow-mo center → fast exit',
    points: [
      [0, 1.8],
      [0.25, 0.45],
      [0.5, 1.65],
      [0.75, 0.45],
      [1, 1.8],
    ],
  },
  {
    id: 'bullet',
    label: 'Bullet',
    desc: 'Normal → dramatic slow-mo dip in center → normal',
    points: [
      [0, 1.45],
      [0.3, 1.35],
      [0.5, 0.35],
      [0.7, 1.35],
      [1, 1.45],
    ],
  },
  {
    id: 'jump_cut',
    label: 'Jump Cut',
    desc: 'Smooth → high-energy center speed burst → smooth',
    points: [
      [0, 0.85],
      [0.25, 0.85],
      [0.5, 2.3],
      [0.75, 0.85],
      [1, 0.85],
    ],
  },
  {
    id: 'flash_in',
    label: 'Flash In',
    desc: 'High-speed entrance easing into smooth slow-mo',
    points: [
      [0, 2.2],
      [0.35, 1.2],
      [0.7, 0.6],
      [1, 0.55],
    ],
  },
  {
    id: 'flash_out',
    label: 'Flash Out',
    desc: 'Smooth slow-mo accelerating into a fast cut out',
    points: [
      [0, 0.55],
      [0.3, 0.6],
      [0.65, 1.25],
      [1, 2.2],
    ],
  },
];

function normalizeCustomPoints(points?: Array<[number, number]>): Array<[number, number]> | null {
  if (!Array.isArray(points) || points.length < 2) return null;
  const cleaned = points
    .filter((pt): pt is [number, number] => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1]))
    .map(([u, v]) => [Math.max(0, Math.min(1, u)), Math.max(0.1, Math.min(8, v))] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  if (cleaned.length < 2) return null;
  if (cleaned[0][0] > 0) cleaned.unshift([0, cleaned[0][1]]);
  if (cleaned[cleaned.length - 1][0] < 1) cleaned.push([1, cleaned[cleaned.length - 1][1]]);
  return cleaned;
}

function getPresetPoints(id?: SpeedCurveId, customPoints?: Array<[number, number]>): Array<[number, number]> {
  if (id === 'custom') {
    return normalizeCustomPoints(customPoints) ?? [
      [0, 1],
      [1, 1],
    ];
  }
  if (!id || id === 'none') {
    return [
      [0, 1],
      [1, 1],
    ];
  }
  return SPEED_CURVE_PRESETS.find((p) => p.id === id)?.points ?? [
    [0, 1],
    [1, 1],
  ];
}

/**
 * Computes exact normalized integral of the piecewise-linear speed curve from 0..u,
 * normalized by total area so u=0 -> s=0 and u=1 -> s=1 (keeps clip timeline duration exact!).
 */
export function mapTimelineToSourceProgress(
  uRaw: number,
  curveId?: SpeedCurveId,
  window?: [number, number],
  customPoints?: Array<[number, number]>
): number {
  if (window && curveId && curveId !== 'none') {
    const [lo, hi] = window;
    const from = mapTimelineToSourceProgress(lo, curveId, undefined, customPoints);
    const span = mapTimelineToSourceProgress(hi, curveId, undefined, customPoints) - from;
    const t = lo + Math.max(0, Math.min(1, uRaw)) * (hi - lo);
    if (span > 0) return (mapTimelineToSourceProgress(t, curveId, undefined, customPoints) - from) / span;
  }
  if (!curveId || curveId === 'none') return Math.max(0, Math.min(1, uRaw));
  const u = Math.max(0, Math.min(1, uRaw));
  const pts = getPresetPoints(curveId, customPoints);

  const integrate = (limit: number): number => {
    let area = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const [u0, v0] = pts[i];
      const [u1, v1] = pts[i + 1];
      if (limit <= u0) break;
      const segEnd = Math.min(limit, u1);
      const du = Math.max(0, segEnd - u0);
      const frac = u1 > u0 ? (segEnd - u0) / (u1 - u0) : 0;
      const vEnd = v0 + (v1 - v0) * frac;
      area += 0.5 * (v0 + vEnd) * du;
    }
    return area;
  };

  const totalArea = integrate(1);
  if (totalArea <= 1e-6) return u;
  return Math.max(0, Math.min(1, integrate(u) / totalArea));
}

/**
 * Returns normalized instantaneous playback rate multiplier at timeline progress u in [0..1].
 * Normalized by total curve average so average speed over the full clip equals 1.0x * clip.speed.
 */
export function getSpeedCurveRate(
  uRaw: number,
  curveId?: SpeedCurveId,
  window?: [number, number],
  customPoints?: Array<[number, number]>
): number {
  if (window && curveId && curveId !== 'none') {
    const [lo, hi] = window;
    const span =
      mapTimelineToSourceProgress(hi, curveId, undefined, customPoints) -
      mapTimelineToSourceProgress(lo, curveId, undefined, customPoints);
    if (span > 0) return (getSpeedCurveRate(lo + uRaw * (hi - lo), curveId, undefined, customPoints) * (hi - lo)) / span;
  }
  if (!curveId || curveId === 'none') return 1;
  const u = Math.max(0, Math.min(1, uRaw));
  const pts = getPresetPoints(curveId, customPoints);

  let totalArea = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    totalArea += 0.5 * (pts[i][1] + pts[i + 1][1]) * (pts[i + 1][0] - pts[i][0]);
  }
  const avg = totalArea > 1e-6 ? totalArea : 1;

  for (let i = 0; i < pts.length - 1; i++) {
    const [u0, v0] = pts[i];
    const [u1, v1] = pts[i + 1];
    if (u >= u0 && u <= u1) {
      const frac = u1 > u0 ? (u - u0) / (u1 - u0) : 0;
      return Math.max(0.25, Math.min(3.5, (v0 + (v1 - v0) * frac) / avg));
    }
  }
  return 1;
}

/**
 * Inverse mapping: given normalized source progress s in [0..1], returns normalized timeline progress u in [0..1].
 * Used to build exact FFmpeg `setpts` piecewise linear ramp expressions so export matches live preview 1:1!
 */
export function sourceOffsetMs(c: TimelineClip, localMs: number): number {
  if (!c.speedCurve || c.speedCurve === 'none') return localMs * c.speed;
  return mapTimelineToSourceProgress(localMs / c.durationMs, c.speedCurve, c.curveWindow, c.speedCurvePoints) * c.durationMs * c.speed;
}

export function timelineOffsetMs(c: TimelineClip, sourceMs: number): number {
  if (!c.speedCurve || c.speedCurve === 'none' || sourceMs <= 0 || sourceMs >= c.durationMs * c.speed) return sourceMs / c.speed;
  let lo = 0, hi = c.durationMs;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (sourceOffsetMs(c, mid) < sourceMs) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

// Retain the original curve interval. Each piece's average speed still describes its source span.
export function sliceRamp(c: TimelineClip, start: number, end: number): Partial<TimelineClip> {
  // A linked matte runs on the clip timeline, including when the source is retimed.
  const matte = start && c.mask?.shape === 'matte' && c.mask.mattePath
    ? { mask: { ...c.mask, matteOffsetMs: (c.mask.matteOffsetMs ?? 0) + start } }
    : {};
  if (!c.speedCurve || c.speedCurve === 'none' || end <= start || start < 0 || end > c.durationMs) return matte;
  const [lo, hi] = c.curveWindow ?? [0, 1];
  const at = (t: number) => lo + (hi - lo) * t / c.durationMs;
  const src = sourceOffsetMs(c, start);
  return {
    ...matte,
    curveWindow: [at(start), at(end)],
    sourceStartMs: c.sourceStartMs + src,
    speed: (sourceOffsetMs(c, end) - src) / (end - start),
  };
}

export function buildSpeedCurveFfmpegSetpts(
  curveId: SpeedCurveId,
  clipDurationSec: number,
  clipSpeed: number,
  tlStartSec: number,
  window?: [number, number],
  customPoints?: Array<[number, number]>
): string {
  const N = 24;
  const srcDurSec = Math.max(0.001, clipDurationSec * clipSpeed);
  // Sample (s_i, u_i) pairs where s_i = source progress, u_i = timeline progress
  const pairs: Array<{ s: number; tOut: number }> = [];
  for (let i = 0; i <= N; i++) {
    const u = i / N;
    const s = mapTimelineToSourceProgress(u, curveId, window, customPoints);
    pairs.push({ s: s * srcDurSec, tOut: u * clipDurationSec });
  }

  // Build nested if(lt(X, s1), ..., ...) on local source time X = (PTS-STARTPTS)*TB
  let expr = `${(tlStartSec + clipDurationSec).toFixed(4)}`;
  for (let i = N - 1; i >= 0; i--) {
    const a = pairs[i];
    const b = pairs[i + 1];
    const ds = Math.max(0.0005, b.s - a.s);
    const slope = (b.tOut - a.tOut) / ds;
    const segExpr = `(${(tlStartSec + a.tOut).toFixed(4)}+((PTS-STARTPTS)*TB-${a.s.toFixed(4)})*${slope.toFixed(5)})`;
    if (i === N - 1) {
      expr = segExpr;
    } else {
      expr = `if(lt((PTS-STARTPTS)*TB,${b.s.toFixed(4)}),${segExpr},${expr})`;
    }
  }
  return `(${expr})/TB`;
}
