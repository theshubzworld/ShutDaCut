import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { GroqTranscribeWord } from '../shared/types';
import { resolveFfprobePath } from './mediaProbe';

const execFileAsync = promisify(execFile);

/**
 * Measured FFT frame group delay of FFmpeg's `dialoguenhance` filter (~33ms).
 * Compensated via `atrim=start=0.033,asetpts=PTS-STARTPTS` so vocal stems stay phase-aligned.
 */
export const DIALOGUE_ENHANCE_DELAY_SEC = 0.033;

export function buildVocalFocusFilter(): string {
  return (
    'aformat=channel_layouts=stereo,' +
    'dialoguenhance=original=0.25:enhance=1.4:voice=6,' +
    'pan=mono|c0=FC,' +
    'highpass=f=125,lowpass=f=6800,' +
    'equalizer=f=2600:width_type=q:width=1:g=3,' +
    `atrim=start=${DIALOGUE_ENHANCE_DELAY_SEC.toFixed(3)},asetpts=PTS-STARTPTS`
  );
}

export interface MediaLyricsMeta {
  lyrics: string;
  totalDurationMs: number;
}

/**
 * Reads embedded lyrics metadata (ID3 USLT/lyrics, MP4 ©lyr, etc.) and total duration via ffprobe.
 */
export async function probeMediaLyricsMeta(filePath: string): Promise<MediaLyricsMeta> {
  try {
    const ffprobe = resolveFfprobePath();
    const { stdout } = await execFileAsync(
      ffprobe,
      ['-v', 'error', '-show_entries', 'format=duration:format_tags', '-of', 'json', filePath],
      { timeout: 6000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }
    );
    const parsed = JSON.parse(stdout || '{}') as {
      format?: { duration?: string; tags?: Record<string, string> };
    };
    const durSec = Number(parsed.format?.duration);
    const totalDurationMs = Number.isFinite(durSec) && durSec > 0 ? Math.round(durSec * 1000) : 0;
    const tags = parsed.format?.tags ?? {};
    for (const [k, v] of Object.entries(tags)) {
      if (/(?:lyrics|uslt|©lyr)/i.test(k) && typeof v === 'string' && v.trim()) {
        return { lyrics: v.trim(), totalDurationMs };
      }
    }
    return { lyrics: '', totalDurationMs };
  } catch {
    return { lyrics: '', totalDurationMs: 0 };
  }
}

/**
 * Infers a Whisper language code from script characters when user selected Auto Lang.
 */
export function detectLanguageFromText(text: string): string | undefined {
  const clean = text.replace(/\[[^\]]*\]/g, '').trim();
  if (!clean) return undefined;
  const devanagari = (clean.match(/[\u0900-\u097F]/g) || []).length;
  const gurmukhi = (clean.match(/[\u0A00-\u0A7F]/g) || []).length;
  const arabic = (clean.match(/[\u0600-\u06FF]/g) || []).length;
  const totalLetters = (clean.match(/\p{L}/gu) || []).length || 1;
  if (devanagari / totalLetters >= 0.35 && devanagari >= 6) return 'hi';
  if (gurmukhi / totalLetters >= 0.35 && gurmukhi >= 6) return 'pa';
  if (arabic / totalLetters >= 0.35 && arabic >= 6) return 'ur';
  return undefined;
}

/**
 * Cleans embedded lyrics into a compact Whisper prompt hint that fits within the 224-token budget.
 * Strips section headers ([Verse], [Chorus], [Instrumental]) and humming-only lines, and trims
 * to the proportional portion of the song when the selected clip is a sub-range of the file.
 */
export function buildLyricsPromptHint(
  embeddedLyrics: string,
  sourceStartMs = 0,
  sourceDurationMs = 0,
  totalDurationMs = 0
): string {
  if (!embeddedLyrics.trim()) return '';
  const allLines = embeddedLyrics
    .split(/\r?\n/)
    .map((l) => l.replace(/\[[^\]]*\]/g, '').trim())
    .filter((l) => {
      if (!l) return false;
      const toks = l
        .toLowerCase()
        .replace(/[\p{P}]+/gu, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      if (toks.length === 0) return false;
      // Drop pure humming lines like "हम्म हम्म हम्म हम्म" or "la la la"
      if (toks.length >= 2 && new Set(toks).size === 1) return false;
      return true;
    });

  if (allLines.length === 0) return '';

  // When a clip covers only part of the source file, keep the matching proportional window of lines
  // (with generous padding) so Whisper doesn't echo lyrics from trimmed-off verses/bridges.
  let lines = allLines;
  if (totalDurationMs > 10_000 && sourceDurationMs > 0 && sourceDurationMs < totalDurationMs * 0.85) {
    const startFrac = Math.max(0, sourceStartMs / totalDurationMs - 0.12);
    const endFrac = Math.min(1, (sourceStartMs + sourceDurationMs) / totalDurationMs + 0.12);
    const lo = Math.floor(startFrac * allLines.length);
    const hi = Math.max(lo + 1, Math.ceil(endFrac * allLines.length));
    lines = allLines.slice(lo, hi);
  }

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const l of lines) {
    const k = l.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      unique.push(l);
    }
  }

  const joined = unique.join(', ');
  // Devanagari/non-Latin scripts consume ~2-3 BPE tokens per character in Whisper (224-token prompt cap).
  const hasNonLatin = /[^\u0000-\u024F]/.test(joined);
  const maxChars = hasNonLatin ? 180 : 450;
  if (joined.length <= maxChars) return joined;
  const cut = joined.slice(0, maxChars);
  const lastSep = Math.max(cut.lastIndexOf(','), cut.lastIndexOf(' '));
  return (lastSep > maxChars * 0.6 ? cut.slice(0, lastSep) : cut).trim();
}

/**
 * Computes a smoothed 20 ms RMS dB envelope directly from a 16 kHz mono s16le PCM buffer.
 */
export function buildVocalEnvelope20ms(pcm16k: Buffer | Int16Array): Float32Array {
  const samples =
    pcm16k instanceof Int16Array
      ? pcm16k
      : new Int16Array(pcm16k.buffer, pcm16k.byteOffset, pcm16k.byteLength >> 1);
  const hop = 320; // 20ms @ 16000 Hz
  const frames = Math.floor(samples.length / hop);
  if (frames === 0) return new Float32Array(0);

  const raw = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sumSq = 0;
    const off = i * hop;
    for (let k = 0; k < hop; k++) {
      const v = samples[off + k] / 32768;
      sumSq += v * v;
    }
    raw[i] = 20 * Math.log10(Math.max(Math.sqrt(sumSq / hop), 1e-6));
  }

  // 3-frame (60ms) smoothing reduces single percussion spikes
  const smooth = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - 1); j <= Math.min(frames - 1, i + 1); j++) {
      sum += raw[j];
      count++;
    }
    smooth[i] = sum / count;
  }
  return smooth;
}

export interface VocalChunkWindow {
  startMs: number;
  endMs: number;
}

/**
 * Splits long songs (> 29.5s) into <= 29s chunks at the quietest 500ms acoustic valleys,
 * trimming dead-quiet instrumental intros/outros so Whisper never cuts mid-phrase at 30s/60s
 * and never carries intro hallucinations across chunks into real vocals.
 * Short clips (<= 29.5s) or flat-level audio stay a single chunk [0, totalMs].
 */
export function planVocalChunks(env20ms: Float32Array, totalMs: number): VocalChunkWindow[] {
  if (!Number.isFinite(totalMs) || totalMs <= 0) return [];
  if (totalMs <= 29_500 || env20ms.length < 150) {
    return [{ startMs: 0, endMs: Math.round(totalMs) }];
  }

  const sorted = Array.from(env20ms).sort((a, b) => a - b);
  const p20 = sorted[Math.floor(sorted.length * 0.2)];
  const p90 = sorted[Math.floor(sorted.length * 0.9)];
  const dyn = p90 - p20;
  // Flat/constant signal (e.g. test sine wave or heavily brickwalled continuous track) -> single pass
  if (dyn < 4.5) {
    return [{ startMs: 0, endMs: Math.round(totalMs) }];
  }

  // 500ms (25-frame) rolling average for stable valley detection
  const win = 25;
  const roll = new Float32Array(env20ms.length);
  let acc = 0;
  for (let i = 0; i < env20ms.length; i++) {
    acc += env20ms[i];
    if (i >= win) acc -= env20ms[i - win];
    roll[i] = acc / Math.min(i + 1, win);
  }

  let trimStart = 0;
  let trimEnd = Math.round(totalMs);
  const activeThr = p90 - Math.min(10, Math.max(6.5, dyn * 0.65));

  // Require sustained activity (>= 300ms) so a single intro guitar pluck/drum hit doesn't anchor trimStart
  let firstActive = 0;
  let run = 0;
  for (let i = 0; i < roll.length; i++) {
    if (roll[i] >= activeThr) {
      run++;
      if (run >= 15) {
        firstActive = i - 14;
        break;
      }
    } else {
      run = 0;
    }
  }
  let lastActive = roll.length - 1;
  run = 0;
  for (let i = roll.length - 1; i >= firstActive; i--) {
    if (roll[i] >= activeThr) {
      run++;
      if (run >= 15) {
        lastActive = i + 14;
        break;
      }
    } else {
      run = 0;
    }
  }

  if (firstActive > 35) trimStart = Math.max(0, firstActive * 20 - 500);
  if (lastActive < roll.length - 35) trimEnd = Math.min(Math.round(totalMs), lastActive * 20 + 700);
  if (trimEnd - trimStart < 2000) {
    trimStart = 0;
    trimEnd = Math.round(totalMs);
  }

  // Keep total API calls bounded (max ~8 chunks even on very long mixes)
  const span = trimEnd - trimStart;
  const maxChunkMs = span > 230_000 ? Math.ceil(span / 8) : 29_500;
  const minChunkMs = Math.min(15_000, Math.floor(maxChunkMs * 0.55));

  const chunks: VocalChunkWindow[] = [];
  let cur = trimStart;
  while (cur < trimEnd) {
    if (trimEnd - cur <= maxChunkMs + 500) {
      chunks.push({ startMs: cur, endMs: trimEnd });
      break;
    }
    const lo = Math.floor((cur + minChunkMs) / 20);
    // Avoid leaving a tiny < 4s leftover tail chunk at the very end
    const maxSplitMs = Math.min(cur + maxChunkMs, trimEnd - 4000);
    const hi = Math.min(roll.length - 1, Math.floor(Math.max(cur + minChunkMs, maxSplitMs) / 20));
    let bestVal = Infinity;
    for (let i = lo; i <= hi; i++) {
      if (roll[i] < bestVal) bestVal = roll[i];
    }
    // Split at the midpoint of the quietest valley plateau (within 0.3 dB of minimum)
    let sumIdx = 0;
    let cntIdx = 0;
    for (let i = lo; i <= hi; i++) {
      if (roll[i] <= bestVal + 0.3) {
        sumIdx += i;
        cntIdx++;
      }
    }
    const bestIdx = cntIdx > 0 ? Math.round(sumIdx / cntIdx) : hi;
    // roll[i] is a trailing `win`-frame average, so its acoustic center is half a window earlier.
    const centerIdx = Math.max(lo, bestIdx - Math.floor(win / 2));
    const splitMs = Math.min(trimEnd, Math.max(cur + 4000, centerIdx * 20));
    chunks.push({ startMs: cur, endMs: splitMs });
    cur = splitMs;
  }
  return chunks;
}

/**
 * Returns true if text is a repeated 1-word or 2-word hallucination loop
 * (e.g. "प्रश्न प्रश्न", "आउ आउ आउ", or "प्रभाव पर प्रभाव पर").
 */
export function isRepeatedWordLoop(text: string): boolean {
  const toks = text
    .normalize()
    .toLowerCase()
    .replace(/[\p{P}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (toks.length >= 2 && new Set(toks).size === 1) return true;
  if (toks.length >= 4 && toks.length % 2 === 0) {
    const a = toks[0];
    const b = toks[1];
    if (toks.every((t, idx) => t === (idx % 2 === 0 ? a : b))) return true;
  }
  return false;
}

export interface RawTimedWord {
  word: string;
  startMs: number;
  endMs: number;
  rawDurMs: number;
  lineStart?: boolean;
}

/**
 * Drops Whisper prompt-echo hallucination bursts:
 * 1) Zero/near-zero duration tokens (rawDur <= 20ms) stacked <= 40ms apart or pinned to a chunk boundary.
 * 2) Impossibly stretched single-word echoes spanning > 8 seconds (e.g. 24s single word over humming).
 * 3) Collapsed echo chunks where >= 40% of tokens are zero-duration/stretched artifacts alongside a >8s stretch.
 */
export function filterPromptEchoWords(rawWords: RawTimedWord[], chunkDurationMs: number): GroqTranscribeWord[] {
  if (rawWords.length === 0) return [];
  const drop = new Array<boolean>(rawWords.length).fill(false);
  let hasHugeStretch = false;
  let droppedCount = 0;

  for (let i = 0; i < rawWords.length; i++) {
    const w = rawWords[i];
    if (w.rawDurMs > 8000) {
      drop[i] = true;
      hasHugeStretch = true;
      droppedCount++;
      continue;
    }
    if (w.rawDurMs <= 20) {
      const prevNear = i > 0 && rawWords[i - 1].rawDurMs <= 20 && w.startMs - rawWords[i - 1].startMs <= 40;
      const nextNear = i + 1 < rawWords.length && rawWords[i + 1].rawDurMs <= 20 && rawWords[i + 1].startMs - w.startMs <= 40;
      const atChunkEdge = chunkDurationMs > 2000 && w.startMs >= chunkDurationMs - 250;
      if (prevNear || nextNear || atChunkEdge) {
        drop[i] = true;
        droppedCount++;
      }
    }
  }

  // If Whisper collapsed an instrumental/humming chunk into a >8s stretched word + zero-duration echo burst,
  // discard any remaining 1-2 stray words from the same collapsed chunk.
  if (hasHugeStretch && droppedCount / rawWords.length >= 0.4) {
    return [];
  }

  const out: GroqTranscribeWord[] = [];
  for (let i = 0; i < rawWords.length; i++) {
    if (drop[i]) continue;
    const w = rawWords[i];
    out.push({
      word: w.word,
      startMs: w.startMs,
      endMs: w.endMs,
      ...(w.lineStart ? { lineStart: true } : {}),
    });
  }
  return out;
}

/**
 * Tightens stretched lyric word timestamps to actual vocal energy onsets/offsets using the 20ms vocal envelope.
 * - Trims leading silence/instrumental pauses absorbed into word starts (preserving 60ms consonant attack).
 * - Trims trailing silence absorbed into line-ending words (preserving 80ms vocal release).
 * - Drops isolated words whose peak energy is well below the song's vocal level (intro/outro hallucinations).
 * Safe no-op on flat/synthetic audio (dynamic range < 4.5 dB).
 */
export function refineLyricTimings(words: GroqTranscribeWord[], env20ms: Float32Array): GroqTranscribeWord[] {
  if (!words.length || env20ms.length < 25) return words;

  const sortedAll = Array.from(env20ms).sort((a, b) => a - b);
  const p20All = sortedAll[Math.floor(sortedAll.length * 0.2)];
  const p90All = sortedAll[Math.floor(sortedAll.length * 0.9)];
  const dyn = p90All - p20All;
  if (dyn < 4.5) return words;

  const quietGlobal = p90All - Math.min(9.5, Math.max(6.0, dyn * 0.62));
  const out: GroqTranscribeWord[] = [];

  for (const w of words) {
    const sIdx = Math.max(0, Math.floor(w.startMs / 20));
    const eIdx = Math.min(env20ms.length - 1, Math.floor(w.endMs / 20));
    if (eIdx <= sIdx) {
      out.push(w);
      continue;
    }

    const span = Array.from(env20ms.subarray(sIdx, eIdx + 1)).sort((a, b) => a - b);
    const wPeak = span[Math.floor(span.length * 0.9)];
    const wMin = span[Math.floor(span.length * 0.15)];

    // Drop isolated words sitting purely in quiet instrumental/intro regions
    if (wPeak < p90All - 9.5 && wPeak < p20All + 3.5) {
      continue;
    }

    let newStart = w.startMs;
    let newEnd = w.endMs;
    const dur = w.endMs - w.startMs;

    // 1. Leading silence/pause trim (only when word is >= 650ms and has clear vocal contrast)
    if (dur >= 650 && wPeak - wMin >= 4.0) {
      const thr = Math.max(quietGlobal, wPeak - 6.0);
      const maxScan = eIdx - 9; // preserve >= 180ms for the word
      let onset = -1;
      let dipRun = 0;

      for (let i = sIdx; i <= maxScan; i++) {
        if (env20ms[i] < thr) {
          dipRun++;
        } else {
          const startedAtEdge = i - dipRun === sIdx;
          const minDip = startedAtEdge ? 5 : 10; // 100ms at start, 200ms after brief bleed/hit
          if (dipRun >= minDip) {
            // Confirm sustained vocal after the valley (>= 5 of next 8 frames >= thr)
            let up = 0;
            for (let j = i; j <= Math.min(eIdx, i + 7); j++) {
              if (env20ms[j] >= thr) up++;
            }
            if (up >= 5) {
              // Verify the prefix before this valley wasn't already strong sustained singing
              let prefixAvg = -99;
              if (!startedAtEdge) {
                let pSum = 0;
                const pEnd = i - dipRun;
                for (let p = sIdx; p < pEnd; p++) pSum += env20ms[p];
                prefixAvg = pSum / Math.max(1, pEnd - sIdx);
              }
              const prefixLen = i - dipRun - sIdx;
              if (startedAtEdge || prefixLen <= 22 || prefixAvg < wPeak - 4.5) {
                onset = i;
              }
            }
          }
          dipRun = 0;
        }
      }

      if (onset > sIdx + 3) {
        const cand = Math.max(w.startMs, (onset - 3) * 20); // 60ms consonant pre-roll
        if (w.endMs - cand >= 180) newStart = cand;
      }
    }

    // 2. Trailing silence/pause trim (tightens long line-ending words before a musical pause)
    if (newEnd - newStart >= 1100 && wPeak - wMin >= 4.0) {
      const thr = Math.max(quietGlobal, wPeak - 6.0);
      const nsIdx = Math.floor(newStart / 20);
      let lastActive = eIdx;
      for (let i = eIdx; i >= nsIdx + 10; i--) {
        if (env20ms[i] >= thr) {
          lastActive = i;
          break;
        }
      }
      if (eIdx - lastActive >= 13) {
        // >= 260ms trailing quiet -> release cleanly with 80ms tail
        newEnd = Math.min(w.endMs, (lastActive + 4) * 20);
      }
    }

    out.push({
      ...w,
      startMs: newStart,
      endMs: Math.max(newStart + 80, newEnd),
    });
  }

  return out;
}
