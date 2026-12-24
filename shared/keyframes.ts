import type {
  ClipKeyframes,
  ClipMask,
  ClipTransform,
  KeyframePoint,
  KeyframeProperty,
  TimelineClip,
} from './types';

export function evaluateKeyframeTrack(
  points: KeyframePoint[] | undefined,
  localMs: number,
  fallback: number
): number {
  if (!points || points.length === 0) return fallback;
  if (points.length === 1) return points[0].value;

  const sorted = points;
  if (localMs <= sorted[0].timeMs) return sorted[0].value;
  const last = sorted[sorted.length - 1];
  if (localMs >= last.timeMs) return last.value;

  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (localMs >= a.timeMs && localMs <= b.timeMs) {
      const span = Math.max(1, b.timeMs - a.timeMs);
      let u = (localMs - a.timeMs) / span;
      const ease = a.easing || 'easeInOut';
      if (ease === 'easeInOut') {
        u = u * u * (3 - 2 * u);
      } else if (ease === 'easeIn') {
        u = u * u * u;
      } else if (ease === 'easeOut') {
        u = 1 - Math.pow(1 - u, 3);
      } else if (ease === 'bounce') {
        // Snappy spring overshoot curve
        const c1 = 1.70158;
        const c3 = c1 + 1;
        u = 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2);
      }
      return a.value + (b.value - a.value) * u;
    }
  }
  return last.value;
}

export function evaluateClipTransform(clip: TimelineClip, timeMs: number): ClipTransform {
  const kf = clip.keyframes;
  if (!kf) return clip.transform;
  const localMs = Math.max(0, Math.min(clip.durationMs, timeMs - clip.timelineStartMs));
  const hasVisual =
    (kf.scale && kf.scale.length > 0) ||
    (kf.x && kf.x.length > 0) ||
    (kf.y && kf.y.length > 0) ||
    (kf.rotation && kf.rotation.length > 0) ||
    (kf.opacity && kf.opacity.length > 0);
  if (!hasVisual) return clip.transform;

  return {
    ...clip.transform,
    scale: evaluateKeyframeTrack(kf.scale, localMs, clip.transform.scale),
    x: evaluateKeyframeTrack(kf.x, localMs, clip.transform.x),
    y: evaluateKeyframeTrack(kf.y, localMs, clip.transform.y),
    rotation: evaluateKeyframeTrack(kf.rotation, localMs, clip.transform.rotation),
    opacity: evaluateKeyframeTrack(kf.opacity, localMs, clip.transform.opacity),
  };
}

export function evaluateClipVolume(clip: TimelineClip, timeMs: number): number {
  const pts = clip.keyframes?.volume;
  if (!pts || pts.length === 0) return clip.volume;
  const localMs = Math.max(0, Math.min(clip.durationMs, timeMs - clip.timelineStartMs));
  return Math.max(0, Math.min(2, evaluateKeyframeTrack(pts, localMs, clip.volume)));
}

export function evaluateClipMask(clip: TimelineClip, timeMs: number): ClipMask | undefined {
  const mk = clip.mask;
  if (!mk || mk.shape === 'none') return mk;
  const kf = clip.keyframes;
  if (!kf) return mk;
  const hasMaskKf =
    (kf.maskX && kf.maskX.length > 0) ||
    (kf.maskY && kf.maskY.length > 0) ||
    (kf.maskWidth && kf.maskWidth.length > 0) ||
    (kf.maskHeight && kf.maskHeight.length > 0) ||
    (kf.maskRotation && kf.maskRotation.length > 0);
  if (!hasMaskKf) return mk;
  const localMs = Math.max(0, Math.min(clip.durationMs, timeMs - clip.timelineStartMs));
  return {
    ...mk,
    x: Math.max(-0.5, Math.min(0.5, evaluateKeyframeTrack(kf.maskX, localMs, mk.x))),
    y: Math.max(-0.5, Math.min(0.5, evaluateKeyframeTrack(kf.maskY, localMs, mk.y))),
    width: Math.max(0.05, Math.min(1.5, evaluateKeyframeTrack(kf.maskWidth, localMs, mk.width))),
    height: Math.max(0.05, Math.min(1.5, evaluateKeyframeTrack(kf.maskHeight, localMs, mk.height))),
    rotation: Math.max(-360, Math.min(360, evaluateKeyframeTrack(kf.maskRotation, localMs, mk.rotation))),
  };
}

export function getKeyframeAtTime(
  clip: TimelineClip,
  prop: KeyframeProperty,
  localMs: number,
  toleranceMs = 65
): KeyframePoint | null {
  const pts = clip.keyframes?.[prop];
  if (!pts || pts.length === 0) return null;
  let best: KeyframePoint | null = null;
  let bestDist = Infinity;
  for (const pt of pts) {
    const d = Math.abs(pt.timeMs - localMs);
    if (d <= toleranceMs && d < bestDist) {
      best = pt;
      bestDist = d;
    }
  }
  return best;
}

export function getAllKeyframeTimes(clip: TimelineClip): number[] {
  const kf = clip.keyframes;
  if (!kf) return [];
  const raw: number[] = [];
  for (const list of Object.values(kf)) {
    if (!list) continue;
    for (const pt of list) raw.push(Math.round(pt.timeMs));
  }
  if (raw.length === 0) return [];
  raw.sort((a, b) => a - b);
  const deduped: number[] = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    if (raw[i] - deduped[deduped.length - 1] > 40) deduped.push(raw[i]);
  }
  return deduped;
}

export function hasAnyKeyframes(clip: TimelineClip): boolean {
  const kf = clip.keyframes;
  if (!kf) return false;
  return Object.values(kf).some((arr) => Boolean(arr && arr.length > 0));
}

/**
 * Builds an FFmpeg piecewise curve expression over `t` (in seconds) for animated keyframes,
 * matching the live Canvas2D easing curves (linear, easeInOut, easeIn, easeOut, bounce) 1:1.
 * `timeOffsetSec` is 0 for clip-local filters (like audio volume after asetpts=PTS-STARTPTS)
 * or `clip.timelineStartMs / 1000` for timeline-time filters (like overlay x/y or rotate).
 */
export function buildFfmpegKeyframeExpr(
  points: KeyframePoint[] | undefined,
  timeOffsetSec: number,
  fallback: number,
  mapVal: (v: number) => number = (v) => v,
  timeVar: 't' | 'T' = 't'
): string | null {
  if (!points || points.length === 0) return null;
  const sorted = [...points].sort((a, b) => a.timeMs - b.timeMs);
  if (sorted.length === 1) {
    return mapVal(sorted[0].value).toFixed(4);
  }
  const f = (n: number) => n.toFixed(4);
  const lastVal = f(mapVal(sorted[sorted.length - 1].value));
  let expr = lastVal;
  for (let i = sorted.length - 2; i >= 0; i--) {
    const t0 = timeOffsetSec + sorted[i].timeMs / 1000;
    const t1 = timeOffsetSec + sorted[i + 1].timeMs / 1000;
    const v0 = mapVal(sorted[i].value);
    const v1 = mapVal(sorted[i + 1].value);
    const dt = Math.max(0.001, t1 - t0);
    const u = `((${timeVar}-${f(t0)})/${f(dt)})`;
    const ease = sorted[i].easing || 'easeInOut';
    let easedU = u;
    if (ease === 'easeInOut') {
      easedU = `(${u}*${u}*(3-2*${u}))`;
    } else if (ease === 'easeIn') {
      easedU = `pow(${u},3)`;
    } else if (ease === 'easeOut') {
      easedU = `(1-pow(1-${u},3))`;
    } else if (ease === 'bounce') {
      easedU = `(1+2.70158*pow(${u}-1,3)+1.70158*pow(${u}-1,2))`;
    }
    const seg =
      Math.abs(v1 - v0) < 0.0001
        ? f(v0)
        : `(${f(v0)}+(${f(v1 - v0)})*${easedU})`;
    expr = `if(lt(${timeVar},${f(t1)}),${seg},${expr})`;
  }
  const firstT = timeOffsetSec + sorted[0].timeMs / 1000;
  const firstV = f(mapVal(sorted[0].value));
  return `if(lt(${timeVar},${f(firstT)}),${firstV},${expr})`;
}

/**
 * Splits a clip's keyframes cleanly at `splitLocalMs` (0 < splitLocalMs < clip.durationMs),
 * inserting an exact interpolated boundary point at the split edge for both halves.
 */
function getKeyframeFallbackValue(clip: TimelineClip, prop: KeyframeProperty): number {
  if (prop === 'volume') return clip.volume;
  if (prop === 'maskX') return clip.mask?.x ?? 0;
  if (prop === 'maskY') return clip.mask?.y ?? 0;
  if (prop === 'maskWidth') return clip.mask?.width ?? 0.5;
  if (prop === 'maskHeight') return clip.mask?.height ?? 0.5;
  if (prop === 'maskRotation') return clip.mask?.rotation ?? 0;
  return clip.transform[prop];
}

export function splitKeyframesAt(
  clip: TimelineClip,
  splitLocalMs: number
): { left?: ClipKeyframes; right?: ClipKeyframes } {
  const kf = clip.keyframes;
  if (!kf) return { left: undefined, right: undefined };

  const leftKf: ClipKeyframes = {};
  const rightKf: ClipKeyframes = {};
  const rightDur = Math.max(1, clip.durationMs - splitLocalMs);

  for (const prop of Object.keys(kf) as KeyframeProperty[]) {
    const pts = kf[prop];
    if (!pts || pts.length === 0) continue;

    const fallback = getKeyframeFallbackValue(clip, prop);
    const boundaryVal = evaluateKeyframeTrack(pts, splitLocalMs, fallback);

    const leftPts = pts
      .filter((p) => p.timeMs < splitLocalMs - 20)
      .map((p) => ({ ...p }));
    const rightPts = pts
      .filter((p) => p.timeMs > splitLocalMs + 20)
      .map((p) => ({
        ...p,
        id: `${p.id}-r`,
        timeMs: Math.max(0, Math.min(rightDur, Math.round(p.timeMs - splitLocalMs))),
      }));

    if (leftPts.length > 0 || pts.some((p) => Math.abs(p.timeMs - splitLocalMs) <= 20)) {
      leftPts.push({
        id: `kf-sp-l-${prop}-${Math.round(splitLocalMs)}`,
        timeMs: Math.round(splitLocalMs),
        value: boundaryVal,
        easing: 'easeInOut',
      });
      leftKf[prop] = leftPts;
    }

    if (rightPts.length > 0 || pts.some((p) => Math.abs(p.timeMs - splitLocalMs) <= 20)) {
      rightPts.unshift({
        id: `kf-sp-r-${prop}-0`,
        timeMs: 0,
        value: boundaryVal,
        easing: 'easeInOut',
      });
      rightKf[prop] = rightPts;
    }
  }

  return {
    left: Object.keys(leftKf).length > 0 ? leftKf : undefined,
    right: Object.keys(rightKf).length > 0 ? rightKf : undefined,
  };
}

/**
 * Shifts a clip's keyframes when left-trimmed by `trimDeltaLocalMs` (>0 = trimmed inward, <0 = extended left)
 * and clamps all points cleanly inside `[0, newDurationMs]`.
 */
export function shiftAndClampKeyframes(
  clip: TimelineClip,
  trimDeltaLocalMs: number,
  newDurationMs: number
): ClipKeyframes | undefined {
  const kf = clip.keyframes;
  if (!kf) return undefined;

  const next: ClipKeyframes = {};
  for (const prop of Object.keys(kf) as KeyframeProperty[]) {
    const pts = kf[prop];
    if (!pts || pts.length === 0) continue;

    const shifted = pts
      .map((p) => ({
        ...p,
        timeMs: Math.round(p.timeMs - trimDeltaLocalMs),
      }))
      .filter((p) => p.timeMs >= 0 && p.timeMs <= newDurationMs);

    // If trimming inward removed earlier points while later points survive, pin boundary at 0
    if (trimDeltaLocalMs > 20 && pts.some((p) => p.timeMs < trimDeltaLocalMs)) {
      const fallback = getKeyframeFallbackValue(clip, prop);
      const valAtZero = evaluateKeyframeTrack(pts, trimDeltaLocalMs, fallback);
      if (!shifted.some((p) => p.timeMs <= 25)) {
        shifted.unshift({
          id: `kf-tr-${prop}-0`,
          timeMs: 0,
          value: valAtZero,
          easing: 'easeInOut',
        });
      }
    }

    // If shortening right edge removed tail points while earlier points survive, pin boundary at newDurationMs
    const oldEndLocal = trimDeltaLocalMs + newDurationMs;
    if (pts.some((p) => p.timeMs > oldEndLocal + 20)) {
      const fallback = getKeyframeFallbackValue(clip, prop);
      const valAtEnd = evaluateKeyframeTrack(pts, oldEndLocal, fallback);
      if (!shifted.some((p) => Math.abs(p.timeMs - newDurationMs) <= 25)) {
        shifted.push({
          id: `kf-tr-${prop}-end`,
          timeMs: Math.round(newDurationMs),
          value: valAtEnd,
          easing: 'easeInOut',
        });
      }
    }

    if (shifted.length > 0) {
      shifted.sort((a, b) => a.timeMs - b.timeMs);
      next[prop] = shifted;
    }
  }

  return Object.keys(next).length > 0 ? next : undefined;
}
