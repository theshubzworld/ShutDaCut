import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { BeatDetectRequest, BeatDetectResult } from '../shared/types';
import { resolveFfmpegPath } from './mediaProbe';

const execFileAsync = promisify(execFile);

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
    const maxDurSec = Math.min(180, Math.max(0.5, req.durationSec ?? 120));
    const sensitivity = Math.max(0.15, Math.min(1, req.sensitivity ?? 0.55));

    const args: string[] = ['-hide_banner', '-loglevel', 'error'];
    if (startSec > 0.01) args.push('-ss', startSec.toFixed(3));
    args.push(
      '-i',
      resolved,
      '-t',
      maxDurSec.toFixed(3),
      '-vn',
      '-ac',
      '1',
      '-ar',
      String(sampleRate),
      '-f',
      'f32le',
      'pipe:1'
    );

    const { stdout } = await execFileAsync(ffmpeg, args, {
      encoding: 'buffer',
      maxBuffer: 48 * 1024 * 1024,
      timeout: 30_000,
    });

    const buf = stdout as unknown as Buffer;
    const sampleCount = Math.floor(buf.byteLength / 4);
    if (sampleCount < sampleRate * 0.4) {
      return { ok: false, bpm: 0, beatTimesMs: [], error: 'Audio stream too short or silent' };
    }
    const samples = new Float32Array(buf.buffer, buf.byteOffset, sampleCount);

    // 1-pole low-pass (~220Hz) to emphasize kick/bass punch alongside full-band percussive energy
    const lpAlpha = 0.16;
    let lpState = 0;

    const hop = 80; // 10ms hop at 8kHz
    const win = 160; // 20ms window
    const numFrames = Math.max(0, Math.floor((sampleCount - win) / hop));
    if (numFrames < 10) {
      return { ok: true, bpm: 0, beatTimesMs: [] };
    }

    const energy = new Float32Array(numFrames);
    for (let f = 0; f < numFrames; f++) {
      const base = f * hop;
      let bassSum = 0;
      let fullSum = 0;
      for (let i = 0; i < win; i++) {
        const s = samples[base + i];
        lpState += lpAlpha * (s - lpState);
        bassSum += lpState * lpState;
        fullSum += s * s;
      }
      // Weight bass kick strongly (70%) + full-band snare/clap (30%)
      energy[f] = Math.sqrt((bassSum * 0.7 + fullSum * 0.3) / win);
    }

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
        beatTimesMs.push(Math.round(((f * hop) / sampleRate) * 1000));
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
