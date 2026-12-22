import { evaluateClipVolume } from './keyframes';
import { sourceOffsetMs } from './speedCurves';
import type { MediaAsset, TimelineClip, Track } from './types';

export interface AudioCrossfadeOverlap {
  id: string;
  outClipId: string;
  inClipId: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  sameTrack: boolean;
  trackId: string; // track where the visual crossfade badge renders (incoming clip's track or shared track)
}

/**
 * Determines whether a track acts as a Music/Bed track eligible for cross-track
 * auto-crossfading (M1/M2) and sidechain ducking.
 */
export function isMusicTrack(track: Track | undefined): boolean {
  if (!track || track.type !== 'audio') return false;
  if (track.role === 'music') return true;
  if (track.role === 'dialogue' || track.role === 'sfx') return false;
  const label = `${track.shortLabel} ${track.name}`.toLowerCase();
  return track.id === 'track-a2' || label.includes('music') || /^m\d+/.test(track.shortLabel.toLowerCase());
}

/**
 * Determines whether a track acts as a Dialogue / Speech sidechain trigger source.
 */
export function isDialogueSourceTrack(track: Track | undefined): boolean {
  if (!track) return false;
  if (track.type === 'video') return !track.muted;
  if (track.type !== 'audio') return false;
  if (track.role === 'dialogue') return true;
  if (track.role === 'music' || track.role === 'sfx') return false;
  const label = `${track.shortLabel} ${track.name}`.toLowerCase();
  return track.id === 'track-a1' || label.includes('dialog') || label.includes('vocal') || label.includes('voice');
}

/**
 * Finds all overlapping audio clip pairs that should receive automatic equal-power
 * crossfades (overlapping on the same audio track OR overlapping across two Music tracks).
 */
export function detectAudioCrossfades(
  clips: TimelineClip[],
  tracks: Track[]
): AudioCrossfadeOverlap[] {
  const trackMap = new Map(tracks.map((t) => [t.id, t]));
  const solo = tracks.some(t => t.type !== 'text' && t.solo);
  const audioClips = clips
    .filter((c) => c.kind === 'audio' && !c.disabled && !c.muted)
    .sort((a, b) => a.timelineStartMs - b.timelineStartMs);

  const overlaps: AudioCrossfadeOverlap[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < audioClips.length; i++) {
    const a = audioClips[i];
    const trA = trackMap.get(a.trackId);
    if (!trA || trA.muted || (solo && !trA.solo)) continue;
    const aEnd = a.timelineStartMs + a.durationMs;

    for (let j = i + 1; j < audioClips.length; j++) {
      const b = audioClips[j];
      if (b.timelineStartMs >= aEnd - 25) break; // sorted by timelineStartMs
      const trB = trackMap.get(b.trackId);
      if (!trB || trB.muted || (solo && !trB.solo)) continue;

      const sameTrack = a.trackId === b.trackId;
      const bothMusic = isMusicTrack(trA) && isMusicTrack(trB);
      if (!sameTrack && !bothMusic) continue;

      const bEnd = b.timelineStartMs + b.durationMs;
      const ovStart = Math.max(a.timelineStartMs, b.timelineStartMs);
      const ovEnd = Math.min(aEnd, bEnd);
      const ovDur = ovEnd - ovStart;

      // Meaningful overlap between 40ms and 85% of the shorter clip (ignore completely nested clips)
      const minDur = Math.min(a.durationMs, b.durationMs);
      if (ovDur < 40 || ovDur > minDur * 0.85) continue;

      // Outgoing clip starts earlier and ends earlier (classic A -> B crossfade)
      if (a.timelineStartMs < b.timelineStartMs && aEnd < bEnd) {
        const key = `${a.id}->${b.id}`;
        if (!seen.has(key)) {
          seen.add(key);
          overlaps.push({
            id: key,
            outClipId: a.id,
            inClipId: b.id,
            startMs: ovStart,
            endMs: ovEnd,
            durationMs: ovDur,
            sameTrack,
            trackId: b.trackId,
          });
        }
      }
    }
  }

  return overlaps;
}

/**
 * Equal-power crossfade gain multiplier (0..1) for a clip at timeline timestamp `timeMs`.
 * Outgoing clip uses cos(u * π/2), incoming clip uses sin(u * π/2) -> constant power (cos² + sin² = 1).
 */
export function evaluateAudioCrossfadeGain(
  clipId: string,
  timeMs: number,
  overlaps: AudioCrossfadeOverlap[]
): number {
  let gain = 1;
  for (const ov of overlaps) {
    if (timeMs < ov.startMs || timeMs > ov.endMs) continue;
    const u = Math.max(0, Math.min(1, (timeMs - ov.startMs) / Math.max(1, ov.durationMs)));
    if (ov.outClipId === clipId) {
      gain *= Math.cos(u * Math.PI * 0.5);
    } else if (ov.inClipId === clipId) {
      gain *= Math.sin(u * Math.PI * 0.5);
    }
  }
  return gain;
}

/**
 * Computes real-time sidechain speech activity (0..1) from active Dialogue/Video speech clips
 * at `timeMs`, using waveform peak lookahead (±180ms window) for smooth live ducking!
 */
export function evaluateSpeechActivityAt(
  timeMs: number,
  clips: TimelineClip[],
  tracks: Track[],
  assetMap: Map<string, MediaAsset>
): number {
  const trackMap = new Map(tracks.map((t) => [t.id, t]));
  const solo = tracks.some(t => t.type !== 'text' && t.solo);
  let maxEnergy = 0;

  for (const clip of clips) {
    if (clip.disabled || clip.muted) continue;
    if (clip.kind !== 'audio' && clip.kind !== 'video') continue;
    const dynVol = evaluateClipVolume(clip, timeMs);
    if (dynVol <= 0.01) continue;
    const tr = trackMap.get(clip.trackId);
    if (!tr || tr.muted || (tr.type === 'video' && tr.hidden) || (solo && !tr.solo) || !isDialogueSourceTrack(tr)) continue;
    if (tr.volume !== undefined && tr.volume <= 0.01) continue;
    if (!clip.assetId) continue;

    // 180ms lookahead/release envelope around clip boundaries
    const padMs = 180;
    if (timeMs < clip.timelineStartMs - padMs || timeMs > clip.timelineStartMs + clip.durationMs + padMs) {
      continue;
    }

    const asset = assetMap.get(clip.assetId);
    if (!asset || !asset.hasAudio) continue;

    let boundaryEnv = 1;
    if (timeMs < clip.timelineStartMs) {
      boundaryEnv = Math.max(0, 1 - (clip.timelineStartMs - timeMs) / padMs);
    } else if (timeMs > clip.timelineStartMs + clip.durationMs) {
      boundaryEnv = Math.max(0, 1 - (timeMs - (clip.timelineStartMs + clip.durationMs)) / padMs);
    }

    if (!asset.waveformPeaks?.length) {
      maxEnergy = Math.max(maxEnergy, boundaryEnv);
      continue;
    }

    // Sample a ±160ms neighborhood of waveform peaks so ducking holds smoothly between syllables
    const clampedTl = Math.max(clip.timelineStartMs, Math.min(clip.timelineStartMs + clip.durationMs, timeMs));
    const centerSrcMs = clip.sourceStartMs + sourceOffsetMs(clip, clampedTl - clip.timelineStartMs);
    const durMs = Math.max(1, asset.durationMs);
    const total = asset.waveformPeaks.length;
    const idxCenter = Math.floor((centerSrcMs / durMs) * total);
    const span = Math.max(1, Math.ceil((160 / durMs) * total));
    let localPeak = 0;
    for (let i = Math.max(0, idxCenter - span); i <= Math.min(total - 1, idxCenter + span); i++) {
      if (asset.waveformPeaks[i] > localPeak) localPeak = asset.waveformPeaks[i];
    }

    const scaled = localPeak * dynVol * (tr.volume ?? 1) * boundaryEnv;
    if (scaled > maxEnergy) maxEnergy = scaled;
  }

  // Smooth threshold knee: below 0.06 = silence, above 0.14 = full speech trigger
  if (maxEnergy <= 0.06) return 0;
  if (maxEnergy >= 0.14) return 1;
  return (maxEnergy - 0.06) / 0.08;
}

/**
 * Converts a dB duck amount (e.g. -10 dB) into a linear gain multiplier (~0.316).
 */
export function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}
