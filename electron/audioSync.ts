import { spawn } from 'node:child_process';
import type { AudioSyncRequest, AudioSyncResult } from '../shared/types';
import { resolveFfmpegPath } from './mediaProbe';

/**
 * Extracts raw 4000 Hz mono 16-bit PCM samples for a clip's active source slice (capped at 90s).
 */
async function extractMonoPcm4k(
  filePath: string,
  sourceStartMs: number,
  durationMs: number
): Promise<Float32Array> {
  const ffmpeg = resolveFfmpegPath();
  const startSec = Math.max(0, sourceStartMs / 1000);
  const maxDurSec = Math.max(0.5, Math.min(90, durationMs / 1000));

  return await new Promise<Float32Array>((resolve, reject) => {
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-ss',
      startSec.toFixed(3),
      '-t',
      maxDurSec.toFixed(3),
      '-i',
      filePath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '4000',
      '-af',
      'highpass=f=70,lowpass=f=1800',
      '-f',
      's16le',
      'pipe:1',
    ];
    const proc = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let errText = '';
    proc.stdout.on('data', (c: Buffer) => chunks.push(c));
    proc.stderr.on('data', (c: Buffer) => {
      errText += c.toString();
    });
    proc.on('error', (err) => reject(err));
    proc.on('close', (code) => {
      if (code !== 0 || chunks.length === 0) {
        reject(new Error(errText.trim() || 'Could not extract audio stream for sync'));
        return;
      }
      const buf = Buffer.concat(chunks);
      const count = Math.floor(buf.length / 2);
      const samples = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        samples[i] = buf.readInt16LE(i * 2) / 32768;
      }
      resolve(samples);
    });
  });
}

/**
 * Builds a phase-invariant & volume-invariant hybrid envelope (RMS + positive onset flux)
 * at hopSamples per bin (e.g., 40 samples @ 4000Hz = 10ms/bin; 10 samples = 2.5ms/bin).
 */
function buildSyncEnvelope(pcm: Float32Array, hopSamples: number): Float32Array {
  const bins = Math.floor(pcm.length / hopSamples);
  if (bins < 8) return new Float32Array(0);

  const rms = new Float32Array(bins);
  for (let b = 0; b < bins; b++) {
    let sumSq = 0;
    const off = b * hopSamples;
    for (let i = 0; i < hopSamples; i++) {
      const v = pcm[off + i];
      sumSq += v * v;
    }
    rms[b] = Math.sqrt(sumSq / hopSamples);
  }

  // Hybrid feature: 0.45 * RMS + 0.55 * positive onset delta (locks tightly to beats & speech attacks!)
  const feat = new Float32Array(bins);
  let mean = 0;
  for (let b = 0; b < bins; b++) {
    const diff = b > 0 ? Math.max(0, rms[b] - rms[b - 1]) : 0;
    const val = rms[b] * 0.45 + diff * 1.4;
    feat[b] = val;
    mean += val;
  }
  mean /= bins;

  // Zero-mean normalize
  let variance = 0;
  for (let b = 0; b < bins; b++) {
    feat[b] -= mean;
    variance += feat[b] * feat[b];
  }
  const std = Math.sqrt(variance / bins) || 1;
  for (let b = 0; b < bins; b++) {
    feat[b] /= std;
  }
  return feat;
}

/**
 * Computes Normalized Cross-Correlation over a lag range [minLag, maxLag].
 * Positive lag means `target` starts AFTER `ref` (i.e. targetStart = refStart + lag * binMs).
 */
function findBestLag(
  refEnv: Float32Array,
  targetEnv: Float32Array,
  minLag: number,
  maxLag: number,
  minOverlapBins: number
): { lag: number; score: number } {
  const nA = refEnv.length;
  const nB = targetEnv.length;
  let bestLag = 0;
  let bestScore = -1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    const startA = Math.max(0, lag);
    const startB = Math.max(0, -lag);
    const overlap = Math.min(nA - startA, nB - startB);
    if (overlap < minOverlapBins) continue;

    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < overlap; i++) {
      const a = refEnv[startA + i];
      const b = targetEnv[startB + i];
      dot += a * b;
      normA += a * a;
      normB += b * b;
    }
    const denom = Math.sqrt(normA * normB);
    if (denom <= 1e-6) continue;
    const score = dot / denom;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  return { lag: bestLag, score: Math.max(0, Math.min(1, bestScore)) };
}

/**
 * Finds the exact millisecond offset to align `target` onto `reference` using
 * 2-stage coarse (10ms) -> fine (2.5ms) normalized onset cross-correlation.
 * Returns `offsetMs` where `targetTimelineStartMs = refTimelineStartMs + offsetMs`.
 */
export async function syncAudioClipsOffset(req: AudioSyncRequest): Promise<AudioSyncResult> {
  try {
    const [refPcm, tgtPcm] = await Promise.all([
      extractMonoPcm4k(req.reference.filePath, req.reference.sourceStartMs, req.reference.durationMs),
      extractMonoPcm4k(req.target.filePath, req.target.sourceStartMs, req.target.durationMs),
    ]);

    if (refPcm.length < 1600 || tgtPcm.length < 1600) {
      return { ok: false, offsetMs: 0, confidence: 0, error: 'Clips need at least 0.5s of audio to sync' };
    }

    // Stage 1: Coarse 10ms bins (40 samples @ 4000Hz)
    const refCoarse = buildSyncEnvelope(refPcm, 40);
    const tgtCoarse = buildSyncEnvelope(tgtPcm, 40);
    const minOverlapCoarse = Math.max(80, Math.floor(Math.min(refCoarse.length, tgtCoarse.length) * 0.25));
    const minLagCoarse = -(tgtCoarse.length - minOverlapCoarse);
    const maxLagCoarse = refCoarse.length - minOverlapCoarse;

    const coarse = findBestLag(refCoarse, tgtCoarse, minLagCoarse, maxLagCoarse, minOverlapCoarse);

    // Stage 2: Fine 2.5ms bins (10 samples @ 4000Hz) within ±150ms of coarse match
    const refFine = buildSyncEnvelope(refPcm, 10);
    const tgtFine = buildSyncEnvelope(tgtPcm, 10);
    const centerFine = coarse.lag * 4;
    const fineWindow = 60; // ±150ms
    const minOverlapFine = Math.max(200, Math.floor(Math.min(refFine.length, tgtFine.length) * 0.25));

    const fine = findBestLag(
      refFine,
      tgtFine,
      centerFine - fineWindow,
      centerFine + fineWindow,
      minOverlapFine
    );

    const offsetMs = Math.round(fine.lag * 2.5);
    const confidence = Math.max(coarse.score, fine.score);

    return {
      ok: true,
      offsetMs,
      confidence,
    };
  } catch (err) {
    return {
      ok: false,
      offsetMs: 0,
      confidence: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
