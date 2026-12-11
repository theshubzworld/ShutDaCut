/**
 * Shared zero-rerender real-time audio telemetry bus between PreviewStage's
 * WebAudio Master Bus (post-EQ, post-limiter) and AudioMeter.tsx.
 */
export interface LiveAudioTelemetry {
  active: boolean;
  updatedAt: number;
  peakL: number; // linear 0..1.5+ (>1.0 = clipping!)
  peakR: number;
  rmsL: number;
  rmsR: number;
  lufsMomentary: number; // approx momentary LUFS (-60..0)
  clipped: boolean;
}

const state: LiveAudioTelemetry = {
  active: false,
  updatedAt: 0,
  peakL: 0,
  peakR: 0,
  rmsL: 0,
  rmsR: 0,
  lufsMomentary: -60,
  clipped: false,
};

export function pushLiveAudioTelemetry(
  peakL: number,
  peakR: number,
  rmsL: number,
  rmsR: number
): void {
  state.active = true;
  state.updatedAt = performance.now();
  state.peakL = peakL;
  state.peakR = peakR;
  state.rmsL = rmsL;
  state.rmsR = rmsR;
  const meanSquare = (rmsL * rmsL + rmsR * rmsR) * 0.5;
  const lufs = meanSquare > 1e-7 ? -0.691 + 10 * Math.log10(meanSquare) : -60;
  state.lufsMomentary = Math.max(-60, Math.min(3, lufs));
  if (peakL >= 0.99 || peakR >= 0.99) {
    state.clipped = true;
  }
}

export function clearLiveAudioTelemetry(): void {
  state.active = false;
  state.peakL = 0;
  state.peakR = 0;
  state.rmsL = 0;
  state.rmsR = 0;
  state.lufsMomentary = -60;
}

export function resetAudioClipIndicator(): void {
  state.clipped = false;
}

export function readLiveAudioTelemetry(): Readonly<LiveAudioTelemetry> {
  return state;
}
