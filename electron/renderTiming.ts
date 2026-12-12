import type { TimelineClip } from '../shared/types';
import { isContinuousBladeSeam } from '../shared/transitions';

// Convert actual edit boundaries to indices of the first picture of the new shot.
export function hardCutFrames(clips: TimelineClip[], startMs: number, endMs: number, fps: number, native: boolean) {
  const previous = new Map<string, TimelineClip>();
  const cuts = new Set<number>();
  const visual = clips.filter(c => !c.disabled && (c.kind === 'video' || c.kind === 'image'));
  for (const clip of visual.sort((a, b) => a.timelineStartMs - b.timelineStartMs)) {
    const prev = previous.get(clip.trackId);
    previous.set(clip.trackId, clip);
    const at = clip.timelineStartMs;
    if (!prev || at <= startMs || at >= endMs || Math.abs(prev.timelineStartMs + prev.durationMs - at) > 1) continue;
    if (clip.transitionIn && clip.transitionIn.type !== 'none' && clip.transitionIn.durationMs > 0) continue;
    if (prev.fadeOutMs > 0 || clip.fadeInMs > 0 || isContinuousBladeSeam(prev, clip)) continue;
    const frame = (at - startMs) * fps / 1000;
    const index = native ? Math.ceil(frame - 1e-7) : Math.round(frame);
    if (index > 0) cuts.add(index);
  }
  return [...cuts].sort((a, b) => a - b);
}

/**
 * Rendered intermediates already have one picture per timeline tick. Media Foundation
 * uses rounded 100 ns ticks, so even a 60-frame clip can advertise 1800000/59999 fps.
 * NGX uses an exact rational comparison to select native 2x vs. multi-stage generation.
 * Round presentation and decode timestamps separately to preserve B-frame ordering.
 * Never apply this to imported media, which may have variable frame timing.
 */
export function renderMuxTiming(fps: number, native: boolean, hevc: boolean): string[] {
  const filters: string[] = [];
  const args: string[] = [];
  if (native) {
    filters.push(`${hevc ? 'hevc' : 'h264'}_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1`);
  }
  if (Number.isInteger(fps) && fps > 0) {
    const timescale = fps * 1000;
    filters.push(`setts=pts=round(PTS*TB*${fps})*1000:dts=round(DTS*TB*${fps})*1000:duration=1000:time_base=1/${timescale}`);
    args.push('-video_track_timescale', String(timescale));
  }
  return filters.length ? ['-bsf:v', filters.join(','), ...args] : args;
}
