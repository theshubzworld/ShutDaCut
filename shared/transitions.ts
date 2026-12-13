import type { TimelineClip, TransitionTypeId } from './types';

export interface TransitionPresetMeta {
  id: TransitionTypeId;
  label: string;
  shortLabel: string;
  group: 'dissolve' | 'motion';
  desc: string;
}

export const TRANSITION_CATALOG: TransitionPresetMeta[] = [
  {
    id: 'dissolve',
    label: 'Cross Dissolve',
    shortLabel: 'Dissolve',
    group: 'dissolve',
    desc: 'Smooth A→B crossfade blend across the cut',
  },
  {
    id: 'film_dissolve',
    label: 'Film Dissolve',
    shortLabel: 'Film Dis',
    group: 'dissolve',
    desc: 'Optical linear-light cinema dissolve with warm glow',
  },
  {
    id: 'additive_dissolve',
    label: 'Additive Dissolve',
    shortLabel: 'Additive',
    group: 'dissolve',
    desc: 'Bright additive highlight bloom across the cut',
  },
  {
    id: 'dip_black',
    label: 'Dip to Black',
    shortLabel: 'Dip Black',
    group: 'dissolve',
    desc: 'Fades outgoing shot to black, then reveals next shot',
  },
  {
    id: 'dip_white',
    label: 'Dip to White',
    shortLabel: 'Dip White',
    group: 'dissolve',
    desc: 'Flashes cut cleanly through pure white',
  },
  {
    id: 'light_burn',
    label: 'Optical Film Burn',
    shortLabel: 'Film Burn',
    group: 'dissolve',
    desc: 'Warm golden-amber overexposure flash sweeping across the cut',
  },
  {
    id: 'fade',
    label: 'Fade In',
    shortLabel: 'Fade In',
    group: 'dissolve',
    desc: 'Clean opacity fade-in from start of clip',
  },
  {
    id: 'whip_left',
    label: 'Whip Pan Left',
    shortLabel: 'Whip L',
    group: 'motion',
    desc: 'High-speed blurred whip-pan slam from right to left',
  },
  {
    id: 'whip_right',
    label: 'Whip Pan Right',
    shortLabel: 'Whip R',
    group: 'motion',
    desc: 'High-speed blurred whip-pan slam from left to right',
  },
  {
    id: 'cross_zoom',
    label: 'Cross-Zoom Warp',
    shortLabel: 'Cross Zoom',
    group: 'motion',
    desc: 'Dynamic radial punch-zoom warp into the incoming shot',
  },
  {
    id: 'glitch_cut',
    label: 'RGB Glitch Cut',
    shortLabel: 'Glitch',
    group: 'motion',
    desc: 'Electric chromatic slice jitter flashing across the cut',
  },
  {
    id: 'split_open',
    label: 'Split Shutter',
    shortLabel: 'Shutter',
    group: 'motion',
    desc: 'Twin horizontal shutter doors parting cleanly from center',
  },
  {
    id: 'slideleft',
    label: 'Push Left',
    shortLabel: 'Push L',
    group: 'motion',
    desc: 'Slides incoming shot in from the right over outgoing shot',
  },
  {
    id: 'slideright',
    label: 'Push Right',
    shortLabel: 'Push R',
    group: 'motion',
    desc: 'Slides incoming shot in from the left over outgoing shot',
  },
  {
    id: 'wipeleft',
    label: 'Wipe Left',
    shortLabel: 'Wipe L',
    group: 'motion',
    desc: 'Linear edge wipe revealing next shot left-to-right',
  },
  {
    id: 'wiperight',
    label: 'Wipe Right',
    shortLabel: 'Wipe R',
    group: 'motion',
    desc: 'Linear edge wipe revealing next shot right-to-left',
  },
  {
    id: 'zoomin',
    label: 'Zoom Crossfade',
    shortLabel: 'Zoom In',
    group: 'motion',
    desc: 'Dynamic punch-in zoom dissolved over previous shot',
  },
  {
    id: 'circleopen',
    label: 'Iris Open',
    shortLabel: 'Iris Open',
    group: 'motion',
    desc: 'Circular iris reveal expanding over previous shot',
  },
];

export function getTransitionMeta(type?: TransitionTypeId): TransitionPresetMeta | null {
  if (!type || type === 'none') return null;
  return TRANSITION_CATALOG.find((t) => t.id === type) ?? null;
}

export interface OutgoingTransitionTail {
  nextClip: TimelineClip;
  type: TransitionTypeId;
  durationMs: number;
}

/**
 * Finds whether `clip` is immediately followed on the SAME track by an adjacent clip
 * that has an active `transitionIn`. When true, `clip` extends underneath the next clip
 * during [clipEnd, clipEnd + durationMs] to form a true A→B cross-dissolve / wipe / dip!
 */
export function findOutgoingTransitionTail(
  clip: TimelineClip,
  allClips: TimelineClip[]
): OutgoingTransitionTail | null {
  if (clip.disabled || clip.kind === 'text') return null;
  const clipEnd = clip.timelineStartMs + clip.durationMs;
  for (const other of allClips) {
    if (other.id === clip.id || other.disabled) continue;
    if (other.trackId !== clip.trackId) continue;
    if (other.kind !== 'video' && other.kind !== 'image') continue;
    if (!other.transitionIn || other.transitionIn.type === 'none' || other.transitionIn.durationMs <= 30) {
      continue;
    }
    if (Math.abs(other.timelineStartMs - clipEnd) <= 45) {
      const dur = Math.max(40, Math.min(other.durationMs * 0.85, other.transitionIn.durationMs));
      return {
        nextClip: other,
        type: other.transitionIn.type,
        durationMs: dur,
      };
    }
  }
  return null;
}

/**
 * Finds the immediately preceding clip on the same track touching `clip`'s start edge.
 */
export function findAdjacentPrevClip(
  clip: TimelineClip,
  allClips: TimelineClip[]
): TimelineClip | null {
  if (clip.disabled || clip.kind === 'text') return null;
  for (const other of allClips) {
    if (other.id === clip.id || other.disabled) continue;
    if (other.trackId !== clip.trackId) continue;
    if (other.kind !== 'video' && other.kind !== 'image') continue;
    const otherEnd = other.timelineStartMs + other.durationMs;
    if (Math.abs(clip.timelineStartMs - otherEnd) <= 45) {
      return other;
    }
  }
  return null;
}

/**
 * True when `clipA` and `clipB` are consecutive pieces of the SAME continuous source clip
 * (e.g., created by Blade split). In that case, a visual transition across the cut should NOT
 * overlap/double-play the identical audio track (prevents echo/phasing/audio delay!).
 */
export function isContinuousBladeSeam(clipA: TimelineClip | null, clipB: TimelineClip | null): boolean {
  if (!clipA || !clipB) return false;
  if (!clipA.assetId || clipA.assetId !== clipB.assetId) return false;
  if (Math.abs(clipA.speed - clipB.speed) > 0.02) return false;
  const expectedNextSrc = clipA.sourceStartMs + clipA.durationMs * clipA.speed;
  return Math.abs(expectedNextSrc - clipB.sourceStartMs) <= 85;
}
