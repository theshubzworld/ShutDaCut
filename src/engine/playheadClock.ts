/**
 * High-frequency playhead clock decoupled from Zustand React state.
 * During playback (60fps), playhead position updates flow directly to DOM refs
 * (timeline playhead line, timecode readout, scrubber bar) with ZERO React re-renders.
 */
type PlayheadListener = (ms: number) => void;

let currentMs = 0;
const listeners = new Set<PlayheadListener>();

export function getPlayheadMs(): number {
  return currentMs;
}

export function setPlayheadClock(ms: number): void {
  const clamped = Math.max(0, ms);
  if (Math.abs(clamped - currentMs) < 0.01) return;
  currentMs = clamped;
  for (const cb of listeners) {
    cb(clamped);
  }
}

export function subscribePlayhead(cb: PlayheadListener): () => void {
  listeners.add(cb);
  cb(currentMs);
  return () => {
    listeners.delete(cb);
  };
}
