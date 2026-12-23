import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AudioBoundaryDetectRequest,
  AudioBoundaryDetectResult,
  AudioBoundaryPoint,
  AudioSegmentPreviewRequest,
  AudioSegmentPreviewResult,
  BeatDetectRequest,
  BeatDetectResult,
} from '../shared/types';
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

/**
 * Local Mashup Song-Boundary / Transition Detector powered by bundled FFmpeg.
 * Computes 250ms RMS energy in dBFS across long mixes and flags silence gaps,
 * deep energy valleys, and track-transition drops so editors never spill across songs.
 */
export async function detectAudioSongBoundaries(
  req: AudioBoundaryDetectRequest
): Promise<AudioBoundaryDetectResult> {
  try {
    const resolved = path.resolve(req.filePath);
    if (!fs.existsSync(resolved)) {
      return { ok: false, boundaries: [], analyzedDurationMs: 0, error: 'Audio/video file not found' };
    }
    const ffmpeg = resolveFfmpegPath();
    const sampleRate = 4000;
    const winSamples = 1000; // 250ms per RMS frame
    const startSec = Math.max(0, req.startSec ?? 0);
    const minGapSec = Math.max(4, Math.min(180, req.minGapSec ?? 15));
    const dipThresholdDb = Math.max(5, Math.min(35, req.dipThresholdDb ?? 11));

    const args: string[] = ['-hide_banner', '-loglevel', 'error'];
    if (startSec > 0) args.push('-ss', startSec.toFixed(3));
    args.push(
      '-i',
      resolved,
      ...(req.durationSec !== undefined && Number.isFinite(req.durationSec) && req.durationSec > 0
        ? ['-t', req.durationSec.toFixed(3)]
        : []),
      '-vn',
      '-ac',
      '1',
      '-ar',
      String(sampleRate),
      '-f',
      'f32le',
      'pipe:1'
    );

    const dbFrames: number[] = [];
    let sumSq = 0;
    let count = 0;
    let tail = Buffer.alloc(0);
    let errText = '';
    const proc = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise<void>((resolve, reject) => {
      const idle = setTimeout(() => proc.kill(), 45_000);
      proc.stderr.on('data', (c) => {
        errText = (errText + c).slice(-1024);
      });
      proc.stdout.on('data', (chunk: Buffer) => {
        idle.refresh();
        const data = tail.length ? Buffer.concat([tail, chunk]) : chunk;
        let i = 0;
        for (; i + 4 <= data.length; i += 4) {
          const v = data.readFloatLE(i);
          sumSq += v * v;
          if (++count >= winSamples) {
            const rms = Math.sqrt(sumSq / winSamples);
            dbFrames.push(rms > 1e-6 ? 20 * Math.log10(rms) : -96);
            sumSq = 0;
            count = 0;
          }
        }
        tail = Buffer.from(data.subarray(i));
      });
      proc.once('error', (err) => {
        clearTimeout(idle);
        reject(err);
      });
      proc.once('close', (code) => {
        clearTimeout(idle);
        if (code === 0) resolve();
        else reject(new Error(errText.trim() || 'Boundary scan failed'));
      });
    });

    const analyzedDurationMs = dbFrames.length * 250;
    if (dbFrames.length < 16) {
      return { ok: true, boundaries: [], analyzedDurationMs };
    }

    const minGapFrames = Math.round(minGapSec * 4);
    const localRadius = 24; // ±6 seconds local energy baseline
    const candidates: AudioBoundaryPoint[] = [];

    let f = 4;
    while (f < dbFrames.length - 4) {
      const lo = Math.max(0, f - localRadius);
      const hi = Math.min(dbFrames.length - 1, f + localRadius);
      let sumDb = 0;
      for (let k = lo; k <= hi; k++) sumDb += dbFrames[k];
      const localMeanDb = sumDb / (hi - lo + 1);
      const dip = localMeanDb - dbFrames[f];

      const isSilence = dbFrames[f] <= -36;
      const isDeepDip = dip >= dipThresholdDb && dbFrames[f] <= -22;

      if (isSilence || isDeepDip) {
        // Measure contiguous valley width & deepest point
        let end = f;
        let minDb = dbFrames[f];
        let minIdx = f;
        while (
          end + 1 < dbFrames.length - 2 &&
          (dbFrames[end + 1] <= -34 || localMeanDb - dbFrames[end + 1] >= dipThresholdDb * 0.72)
        ) {
          end++;
          if (dbFrames[end] < minDb) {
            minDb = dbFrames[end];
            minIdx = end;
          }
        }
        const valleyDurMs = (end - f + 1) * 250;
        const maxDip = Math.max(0, localMeanDb - minDb);
        if (valleyDurMs >= 500 || maxDip >= dipThresholdDb + 4) {
          const kind: AudioBoundaryPoint['kind'] = minDb <= -38 ? 'silence_gap' : 'energy_dip';
          const confidence = Math.max(
            0.25,
            Math.min(1, (maxDip / 24) * 0.65 + (Math.min(valleyDurMs, 2000) / 2000) * 0.35)
          );
          candidates.push({
            timeMs: minIdx * 250 + 125,
            dipDb: Number(maxDip.toFixed(1)),
            durationMs: valleyDurMs,
            confidence: Number(confidence.toFixed(2)),
            kind,
          });
        }
        f = end + 1;
      } else {
        f++;
      }
    }

    // Deduplicate within minGapSec keeping highest-confidence transition
    const boundaries: AudioBoundaryPoint[] = [];
    for (const c of candidates) {
      const prev = boundaries[boundaries.length - 1];
      if (prev && c.timeMs - prev.timeMs < minGapFrames * 250) {
        if (c.confidence > prev.confidence) boundaries[boundaries.length - 1] = c;
      } else {
        boundaries.push(c);
      }
    }

    return { ok: true, boundaries, analyzedDurationMs };
  } catch (err) {
    return {
      ok: false,
      boundaries: [],
      analyzedDurationMs: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Extracts a short MP3 audio audition clip (1..30s) at an exact source timestamp
 * AND returns its loudness + 16-bucket energy envelope for fast mashup/cue verification.
 */
export async function extractAudioSegmentPreview(
  req: AudioSegmentPreviewRequest
): Promise<AudioSegmentPreviewResult> {
  const startSec = Math.max(0, Number(req.startSec) || 0);
  const durationSec = Math.max(1, Math.min(30, Number(req.durationSec) || 8));
  try {
    const resolved = path.resolve(req.filePath);
    if (!fs.existsSync(resolved)) {
      return {
        ok: false,
        startSec,
        durationSec,
        meanDb: -96,
        peakDb: -96,
        silencePct: 100,
        energyProfile: [],
        error: 'Audio/video file not found',
      };
    }

    const ffmpeg = resolveFfmpegPath();
    const outPath =
      req.savePath && req.savePath.trim()
        ? path.resolve(req.savePath)
        : path.join(os.tmpdir(), `shutdacut_audition_${Date.now()}_${Math.round(startSec * 10)}.mp3`);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });

    await execFileAsync(
      ffmpeg,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        startSec.toFixed(3),
        '-t',
        durationSec.toFixed(3),
        '-i',
        resolved,
        '-vn',
        '-ac',
        '2',
        '-ar',
        '44100',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '128k',
        outPath,
      ],
      { windowsHide: true, timeout: 20_000 }
    );

    // Measure RMS loudness & 16-bucket envelope from the extracted audition segment
    const pcmProc = spawn(
      ffmpeg,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        outPath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '8000',
        '-f',
        'f32le',
        'pipe:1',
      ],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      pcmProc.stdout.on('data', (c: Buffer) => chunks.push(c));
      pcmProc.once('error', reject);
      pcmProc.once('close', () => resolve());
    });
    const pcm = Buffer.concat(chunks);
    const totalSamples = Math.floor(pcm.length / 4);
    let sumSq = 0;
    let peak = 1e-6;
    const buckets = 16;
    const bucketSize = Math.max(1, Math.floor(totalSamples / buckets));
    const bucketRms = new Array<number>(buckets).fill(0);
    let silentSamples = 0;

    for (let i = 0; i < totalSamples; i++) {
      const v = pcm.readFloatLE(i * 4);
      const av = Math.abs(v);
      if (av > peak) peak = av;
      if (av < 0.01) silentSamples++;
      sumSq += v * v;
      const b = Math.min(buckets - 1, Math.floor(i / bucketSize));
      bucketRms[b] += v * v;
    }

    const meanRms = totalSamples > 0 ? Math.sqrt(sumSq / totalSamples) : 1e-6;
    const meanDb = Number((meanRms > 1e-6 ? 20 * Math.log10(meanRms) : -96).toFixed(1));
    const peakDb = Number((peak > 1e-6 ? 20 * Math.log10(peak) : -96).toFixed(1));
    const silencePct = Number(((silentSamples / Math.max(1, totalSamples)) * 100).toFixed(1));
    const rawProfile = bucketRms.map((s) => Math.sqrt(s / bucketSize));
    const maxB = Math.max(1e-6, ...rawProfile);
    const energyProfile = rawProfile.map((v) => Number((v / maxB).toFixed(3)));

    return {
      ok: true,
      filePath: outPath,
      startSec,
      durationSec,
      meanDb,
      peakDb,
      silencePct,
      energyProfile,
    };
  } catch (err) {
    return {
      ok: false,
      startSec,
      durationSec,
      meanDb: -96,
      peakDb: -96,
      silencePct: 100,
      energyProfile: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
