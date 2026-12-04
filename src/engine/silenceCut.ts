export interface DetectedSilenceRange {
  startMs: number;
  endMs: number;
}

export interface SilenceAnalysisResult {
  ranges: DetectedSilenceRange[];
  totalSilentMs: number;
}

/**
 * Client-side Voice Activity Detection (VAD) via WebAudio RMS envelope.
 * Scans any local video/audio file served via sdc-media:// and detects
 * dead-air stretches while preserving natural speech padding on both edges.
 */
export async function detectSilenceRanges(
  mediaUrl: string,
  options: {
    thresholdDb?: number;
    minSilenceMs?: number;
    paddingMs?: number;
  } = {}
): Promise<SilenceAnalysisResult> {
  const thresholdDb = options.thresholdDb ?? -36;
  const minSilenceMs = options.minSilenceMs ?? 550;
  const paddingMs = options.paddingMs ?? 110;

  const response = await fetch(mediaUrl);
  if (!response.ok) {
    throw new Error(`Could not load audio stream (${response.status})`);
  }
  const arrayBuf = await response.arrayBuffer();
  const audioCtx = new AudioContext();
  try {
    const audioBuffer = await audioCtx.decodeAudioData(arrayBuf);
    const channel = audioBuffer.getChannelData(0);
    const sampleRate = audioBuffer.sampleRate;
    const totalMs = audioBuffer.duration * 1000;

    const windowMs = 25;
    const winSamples = Math.max(1, Math.floor((sampleRate * windowMs) / 1000));
    const thresholdAmp = Math.pow(10, thresholdDb / 20);

    const ranges: DetectedSilenceRange[] = [];
    let silenceStartMs: number | null = null;

    for (let pos = 0; pos < channel.length; pos += winSamples) {
      const end = Math.min(channel.length, pos + winSamples);
      let sumSq = 0;
      for (let i = pos; i < end; i++) {
        sumSq += channel[i] * channel[i];
      }
      const rms = Math.sqrt(sumSq / Math.max(1, end - pos));
      const tMs = (pos / sampleRate) * 1000;

      if (rms < thresholdAmp) {
        if (silenceStartMs === null) silenceStartMs = tMs;
      } else if (silenceStartMs !== null) {
        const span = tMs - silenceStartMs;
        if (span >= minSilenceMs) {
          const s = Math.round(silenceStartMs + paddingMs);
          const e = Math.round(tMs - paddingMs);
          if (e - s >= 200) {
            ranges.push({ startMs: s, endMs: e });
          }
        }
        silenceStartMs = null;
      }
    }

    if (silenceStartMs !== null && totalMs - silenceStartMs >= minSilenceMs) {
      const s = Math.round(silenceStartMs + paddingMs);
      const e = Math.round(totalMs);
      if (e - s >= 200) {
        ranges.push({ startMs: s, endMs: e });
      }
    }

    const totalSilentMs = ranges.reduce((acc, r) => acc + (r.endMs - r.startMs), 0);
    return { ranges, totalSilentMs };
  } finally {
    await audioCtx.close().catch(() => {});
  }
}
