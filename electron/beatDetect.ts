import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { BeatDetectRequest, BeatDetectResult } from '../shared/types';
import { resolveFfmpegPath } from './mediaProbe';


/**
 * Fast, 100% local Musical Beat / Onset Detector powered by bundled FFmpeg.
 * Decodes audio to 8kHz mono PCM, isolates bass kick + percussive energy transients
 * at 10ms resolution, and returns beat timestamps + estimated BPM for timeline snap markers.
 */
export async function detectAudioBeats(req: BeatDetectRequest): Promise<BeatDetectResult> {
  try {
    const resolved = path.resolve(req.filePath);
    if (!fs.existsSync(resolved)) {
      return { ok: false, bpm: 0, beatTimesMs: [], error: 'Audio/video file not found' };
    }

    const ffmpeg = resolveFfmpegPath();
    const sampleRate = 8000;
    const startSec = Math.max(0, req.startSec ?? 0);
    if (req.durationSec !== undefined && (!Number.isFinite(req.durationSec) || req.durationSec <= 0)) {
      throw new Error('Invalid beat detection duration');
    }
    const sensitivity = Math.max(0.15, Math.min(1, req.sensitivity ?? 0.55));

    const args: string[] = ['-hide_banner', '-loglevel', 'error'];
    if (startSec > 0) args.push('-ss', startSec.toFixed(3));
    args.push(
      '-i',
      resolved,
      ...(req.durationSec === undefined ? [] : ['-t', req.durationSec.toFixed(6)]),
      '-vn',
      '-ac',
      '1',
      '-ar',
      String(sampleRate),
      '-f',
      'f32le',
      'pipe:1'
    );

    // Retain one value per 10ms rather than buffering the whole PCM stream.
    // Combine adjacent hops into a 20ms window without filtering samples twice.
    const hop = 80;
    const energy: number[] = [];
    let lp = 0, sum = 0, previous = 0, samples = 0;
    const proc = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = Buffer.alloc(0), error = '';
    await new Promise<void>((resolve, reject) => {
      const idle = setTimeout(() => proc.kill(), 30_000);
      proc.stderr.on('data', chunk => { error = (error + chunk).slice(-1024); });
      proc.stdout.on('data', (chunk: Buffer) => {
        idle.refresh();
        const data = tail.length ? Buffer.concat([tail, chunk]) : chunk;
        let i = 0;
        for (; i + 4 <= data.length; i += 4) {
          const value = data.readFloatLE(i);
          lp += 0.16 * (value - lp);
          sum += 0.7 * lp * lp + 0.3 * value * value;
          if (++samples % hop === 0) {
            if (samples > hop) energy.push(Math.sqrt((previous + sum) / (2 * hop)));
            previous = sum;
            sum = 0;
          }
        }
        tail = Buffer.from(data.subarray(i));
      });
      proc.once('error', err => { clearTimeout(idle); reject(err); });
      proc.once('close', code => {
        clearTimeout(idle);
        if (code === 0) resolve();
        else reject(new Error(error.trim() || 'Beat detection stopped before audio finished decoding'));
      });
    });
    if (samples < sampleRate * 0.4) throw new Error('Audio stream too short');
    const numFrames = energy.length;

    // Half-wave rectified onset flux (positive energy jumps only)
    const flux = new Float32Array(numFrames);
    let maxFlux = 1e-6;
    for (let f = 1; f < numFrames; f++) {
      const diff = energy[f] - energy[f - 1];
      if (diff > 0) {
        flux[f] = diff;
        if (diff > maxFlux) maxFlux = diff;
      }
    }
    for (let f = 0; f < numFrames; f++) flux[f] /= maxFlux;

    // Adaptive local moving average (~0.5s radius = 25 frames each side)
    const radius = 25;
    // Higher sensitivity -> lower threshold multiplier (1.95 down to 1.25)
    const threshMul = 2.05 - sensitivity * 0.85;
    const minAbsFloor = 0.08 + (1 - sensitivity) * 0.1;
    const minGapFrames = 27; // 270ms minimum between beats (~222 BPM ceiling)

    const beatTimesMs: number[] = [];
    let lastBeatFrame = -minGapFrames;

    for (let f = 2; f < numFrames - 2; f++) {
      const v = flux[f];
      if (v < minAbsFloor) continue;
      // Strict local peak in ±20ms neighborhood
      if (v < flux[f - 1] || v < flux[f + 1] || v < flux[f - 2] || v < flux[f + 2]) continue;

      const lo = Math.max(0, f - radius);
      const hi = Math.min(numFrames - 1, f + radius);
      let sum = 0;
      for (let k = lo; k <= hi; k++) sum += flux[k];
      const localMean = sum / (hi - lo + 1);

      if (v > localMean * threshMul && f - lastBeatFrame >= minGapFrames) {
        beatTimesMs.push(Math.round((((f + 1) * hop) / sampleRate) * 1000));
        lastBeatFrame = f;
      }
    }

    // Estimate BPM from median inter-beat interval
    let bpm = 0;
    if (beatTimesMs.length >= 3) {
      const intervals: number[] = [];
      for (let i = 1; i < beatTimesMs.length; i++) {
        const dt = beatTimesMs[i] - beatTimesMs[i - 1];
        if (dt >= 270 && dt <= 1400) intervals.push(dt);
      }
      if (intervals.length > 0) {
        intervals.sort((a, b) => a - b);
        const medianMs = intervals[Math.floor(intervals.length / 2)];
        let est = 60_000 / medianMs;
        while (est < 70) est *= 2;
        while (est > 180) est /= 2;
        bpm = Math.round(est);
      }
    }

    return { ok: true, bpm, beatTimesMs };
  } catch (err) {
    return {
      ok: false,
      bpm: 0,
      beatTimesMs: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
