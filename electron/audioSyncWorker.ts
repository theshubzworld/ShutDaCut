import { spawn } from 'node:child_process';
import { parentPort, workerData } from 'node:worker_threads';
import type { AudioSyncClipSpec, AudioSyncRequest, AudioSyncResult } from '../shared/types';

const RATE = 4000;
const HOP = 40; // 10 ms
const failure = (error: string): AudioSyncResult => ({ ok: false, error, offsetMs: 0, confidence: 0 });

async function decode(ffmpeg: string, clip: AudioSyncClipSpec, speed: number) {
  const filters = ['highpass=f=70', 'lowpass=f=1800'];
  if (speed !== 1) {
    if (clip.pitchLock === false) {
      filters.push('aresample=48000', 'asetrate=' + Math.round(48000 * speed));
    } else {
      while (speed > 2) { filters.push('atempo=2'); speed /= 2; }
      while (speed < 0.5) { filters.push('atempo=0.5'); speed *= 2; }
      filters.push('atempo=' + speed);
    }
  }
  const proc = spawn(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-ss', (clip.sourceStartMs / 1000).toFixed(6),
    '-t', (clip.durationMs / 1000).toFixed(6), '-i', clip.filePath,
    '-vn', '-ac', '1', '-ar', String(RATE), '-af', filters.join(','), '-f', 's16le', 'pipe:1',
  ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks: Buffer[] = [];
  let error = '';
  await new Promise<void>((resolve, reject) => {
    // One stalled file must not block every subsequent job in the sync queue.
    const idle = setTimeout(() => proc.kill(), 30_000);
    proc.stderr.on('data', c => { error = (error + c).slice(-1024); });
    proc.stdout.on('data', c => { idle.refresh(); chunks.push(c); });
    proc.once('error', err => { clearTimeout(idle); reject(err); });
    proc.once('close', code => {
      clearTimeout(idle);
      if (code === 0) resolve();
      else reject(new Error(error.trim() || 'Audio decode failed or timed out'));
    });
  });
  const pcm = Buffer.concat(chunks);
  return new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length >> 1);
}

function envelope(pcm: Int16Array) {
  const bins = new Float64Array(Math.floor(pcm.length / HOP));
  let prev = 0;
  for (let i = 0; i < bins.length; i++) {
    let sum = 0;
    for (let k = i * HOP; k < (i + 1) * HOP; k++) sum += pcm[k] ** 2;
    const rms = Math.sqrt(sum / HOP);
    bins[i] = 0.45 * rms + 1.4 * (i ? Math.max(0, rms - prev) : 0);
    prev = rms;
  }
  return bins;
}

// In-place radix-2 transform. Inverse scaling is applied when reading the convolution.
function fft(re: Float64Array, im: Float64Array, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) { j ^= bit; bit >>= 1; }
    j ^= bit;
    if (i < j) {
      const r = re[i], v = im[i];
      re[i] = re[j]; im[i] = im[j]; re[j] = r; im[j] = v;
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const angle = (inverse ? 2 : -2) * Math.PI / size;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    for (let base = 0; base < n; base += size) {
      let x = 1, y = 0;
      for (let i = base; i < base + size / 2; i++) {
        const j = i + size / 2;
        const r = x * re[j] - y * im[j], v = x * im[j] + y * re[j];
        re[j] = re[i] - r; im[j] = im[i] - v;
        re[i] += r; im[i] += v;
        const next = x * cos - y * sin;
        y = x * sin + y * cos; x = next;
      }
    }
  }
}

function dots(a: Float64Array, b: Float64Array) {
  const n = 2 ** Math.ceil(Math.log2(a.length + b.length - 1));
  const re = new Float64Array(n), im = new Float64Array(n);
  const br = new Float64Array(n), bi = new Float64Array(n);
  re.set(a);
  for (let i = 0; i < b.length; i++) br[b.length - 1 - i] = b[i];
  fft(re, im); fft(br, bi);
  for (let i = 0; i < n; i++) {
    const r = re[i] * br[i] - im[i] * bi[i];
    im[i] = re[i] * bi[i] + im[i] * br[i];
    re[i] = r;
  }
  fft(re, im, true);
  return re;
}

function prefix(data: Float64Array) {
  const sum = new Float64Array(data.length + 1), sq = new Float64Array(data.length + 1);
  for (let i = 0; i < data.length; i++) {
    sum[i + 1] = sum[i] + data[i];
    sq[i + 1] = sq[i] + data[i] ** 2;
  }
  return { sum, sq };
}

function candidates(a: Float64Array, b: Float64Array) {
  const cross = dots(a, b), A = prefix(a), B = prefix(b);
  // Keep short song extensions searchable. The verifier uses a stricter
  // waveform threshold for short overlaps, where chance matches are likelier.
  const min = 50;
  const scores = new Float64Array(a.length + b.length - 1);
  for (let lag = min - b.length; lag <= a.length - min; lag++) {
    const i = Math.max(0, lag), j = Math.max(0, -lag);
    const n = Math.min(a.length - i, b.length - j);
    const x = A.sum[i+n] - A.sum[i], y = B.sum[j+n] - B.sum[j];
    const xx = A.sq[i+n] - A.sq[i] - x*x/n, yy = B.sq[j+n] - B.sq[j] - y*y/n;
    if (xx < 4*n || yy < 4*n) continue;
    const k = b.length - 1 + lag;
    scores[k] = (cross[k] / cross.length - x*y/n) / Math.sqrt(xx*yy);
  }
  const peaks = [];
  for (let p = 0; p < 12; p++) {
    let k = 0;
    for (let i = 1; i < scores.length; i++) if (scores[i] > scores[k]) k = i;
    if (scores[k] < 0.12) break;
    peaks.push({ lag: (k - b.length + 1) * HOP, score: scores[k] });
    scores.fill(0, Math.max(0, k - 10), k + 11);
  }
  return peaks;
}

// Check independent parts of the overlap at the same sample offset. A song may
// branch into a different chorus, so allow some windows to disagree.
function verify(a: Int16Array, b: Int16Array, peak: { lag: number; score: number }) {
  let lag = peak.lag, quality = 0;
  const i = Math.max(0, lag), j = Math.max(0, -lag);
  const length = Math.min(a.length - i, b.length - j);
  // Sample the occupied portions of the overlap. Fixed timestamps can all
  // miss the audio when recordings include gaps, lead-in or trailing silence.
  const margin = 2 * HOP;
  const block = Math.min(RATE / 5, Math.floor((length - margin * 2) / 5));
  const active: number[] = [];
  for (let start = margin; start + block <= length - margin; start += block) {
    let aa = 0, bb = 0;
    for (let k = start; k < start + block; k++) {
      aa += a[i+k] ** 2;
      bb += b[j+k] ** 2;
    }
    if (Math.min(aa, bb) >= block * 100) active.push(start);
  }
  const evidence = active.length * block;
  if (active.length < 3) return { lag, quality, score: peak.score, length: evidence };
  const width = Math.max(block, Math.min(RATE, Math.floor(evidence / 5)));
  const starts = Array.from({ length: Math.min(5, active.length) }, (_, w) => {
    const center = active[Math.round(w * (active.length - 1) / (Math.min(5, active.length) - 1))];
    return Math.max(margin, Math.min(length - margin - width, center - Math.floor((width - block) / 2)));
  });
  for (let delta = -2 * HOP; delta <= 2 * HOP; delta++) {
    const values = [];
    for (const start of starts) {
      let dot = 0, aa = 0, bb = 0;
      for (let k = start; k < start + width; k++) {
        const x = a[i + k + delta], y = b[j + k];
        dot += x*y; aa += x*x; bb += y*y;
      }
      values.push(Math.min(aa, bb) < width * 100 ? 0 : dot / Math.sqrt(aa*bb));
    }
    values.sort((x, y) => x - y);
    const q = Math.max(values[values.length - 3], -values[2]);
    if (q > quality) { quality = q; lag = peak.lag + delta; }
  }
  return { lag, quality, score: peak.score, length: evidence };
}

export function matchAudio(a: Int16Array, b: Int16Array, speed = 1): AudioSyncResult {
  if (Math.min(a.length, b.length) < RATE / 2) return failure('Select clips with at least 0.5 seconds of audio');
  const matches = candidates(envelope(a), envelope(b)).map(p => verify(a, b, p));
  const rank = (m: typeof matches[number]) => 0.65 * m.quality + 0.35 * m.score;
  matches.sort((x, y) => rank(y) - rank(x));
  const [best, second] = matches;
  if (!best || best.quality < (best.length < 2 * RATE ? 0.72 : best.length < 5 * RATE ? 0.55 : 0.35) || rank(best) < 0.45)
    return failure('No reliable shared audio found. Clips left in place.');
  if (second && rank(best) - rank(second) < 0.06)
    return failure('Multiple audio matches found. Trim to a unique section and retry.');
  return { ok: true, offsetMs: Math.round(best.lag * 1000 / RATE / speed), confidence: Math.min(1, rank(best)) };
}

async function run(req: AudioSyncRequest, ffmpeg: string) {
  const { reference, target } = req;
  for (const clip of [reference, target]) {
    const speed = clip.speed ?? 1;
    if (!Number.isFinite(speed) || speed <= 0 || !Number.isFinite(clip.durationMs) ||
        clip.durationMs <= 0 || !Number.isFinite(clip.sourceStartMs) || clip.sourceStartMs < 0)
      return failure('Invalid audio timing');
  }
  // Equal rates preserve the original waveform. Convert the final lag to timeline time once.
  const a = reference.speed ?? 1, b = target.speed ?? 1;
  const ref = await decode(ffmpeg, reference, a === b ? 1 : a);
  const tgt = await decode(ffmpeg, target, a === b ? 1 : b);
  return matchAudio(ref, tgt, a === b ? a : 1);
}

if (parentPort) {
  const port = parentPort;
  run(workerData.req, workerData.ffmpeg)
    .then(result => port.postMessage(result), err => port.postMessage(failure(String(err))));
}

