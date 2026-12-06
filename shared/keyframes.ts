import type {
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
      if ((a.easing || 'easeInOut') === 'easeInOut') {
        u = u * u * (3 - 2 * u);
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
 * Builds an FFmpeg piecewise-linear expression over `t` (in seconds) for animated keyframes.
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
    const seg =
      Math.abs(v1 - v0) < 0.0001
        ? f(v0)
        : `(${f(v0)}+(${f(v1 - v0)})*(${timeVar}-${f(t0)})/${f(dt)})`;
    expr = `if(lt(${timeVar},${f(t1)}),${seg},${expr})`;
  }
  const firstT = timeOffsetSec + sorted[0].timeMs / 1000;
  const firstV = f(mapVal(sorted[0].value));
  return `if(lt(${timeVar},${f(firstT)}),${firstV},${expr})`;
}
