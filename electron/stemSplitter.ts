import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { StemSplitRequest, StemSplitResult } from '../shared/types';
import { probeMediaFile, resolveFfmpegPath } from './mediaProbe';
import { getWorkspaceInfo } from './workspace';

function runProcess(
  bin: string,
  args: string[],
  timeoutMs = 180_000
): Promise<{ ok: boolean; stderr: string; stdout: string }> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let done = false;
    const proc = spawn(bin, args, { windowsHide: true });
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve({ ok: false, stderr: 'Process timed out', stdout });
      }
    }, timeoutMs);

    proc.stdout?.on('data', (d) => {
      stdout += d.toString();
    });
    proc.stderr?.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 8000) stderr = stderr.slice(-4000);
    });
    proc.on('error', (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ok: false, stderr: err.message, stdout });
    });
    proc.on('close', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ok: code === 0, stderr, stdout });
    });
  });
}

async function tryDemucsSplit(
  filePath: string,
  outDir: string
): Promise<{ vocalsPath: string; instPath: string } | null> {
  const probe = await runProcess('python', ['-c', 'import demucs; print("ok")'], 8000);
  if (!probe.ok || !probe.stdout.includes('ok')) return null;

  const tmpOut = path.join(os.tmpdir(), `shutdacut-demucs-${Date.now()}`);
  fs.mkdirSync(tmpOut, { recursive: true });
  try {
    const res = await runProcess(
      'python',
      ['-m', 'demucs', '--two-stems=vocals', '-n', 'htdemucs', '-o', tmpOut, filePath],
      240_000
    );
    if (!res.ok) return null;

    const baseName = path.parse(filePath).name;
    const stemDir = path.join(tmpOut, 'htdemucs', baseName);
    const vRaw = path.join(stemDir, 'vocals.wav');
    const iRaw = path.join(stemDir, 'no_vocals.wav');
    if (!fs.existsSync(vRaw) || !fs.existsSync(iRaw)) return null;

    const safeStem = baseName.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40) || 'audio';
    const stamp = Date.now().toString(36);
    const vocalsPath = path.join(outDir, `${safeStem}_Vocals_${stamp}.wav`);
    const instPath = path.join(outDir, `${safeStem}_Instrumental_${stamp}.wav`);
    fs.copyFileSync(vRaw, vocalsPath);
    fs.copyFileSync(iRaw, instPath);
    return { vocalsPath, instPath };
  } finally {
    try {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

async function runFfmpegSpectralSplit(
  filePath: string,
  outDir: string
): Promise<{ ok: boolean; vocalsPath?: string; instPath?: string; error?: string }> {
  const ffmpeg = resolveFfmpegPath();
  const baseName = path.parse(filePath).name.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40) || 'audio';
  const stamp = Date.now().toString(36);
  const vocalsPath = path.join(outDir, `${baseName}_Vocals_${stamp}.m4a`);
  const instPath = path.join(outDir, `${baseName}_Instrumental_${stamp}.m4a`);

  // 3-band stereo-preserving center-cancellation for clean Instrumental (NoVocals)
  // + focused mid-band extraction for Vocals in a single fast FFmpeg pass!
  const filterComplex = [
    '[0:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asplit=4[a_low][a_mid][a_high][a_vox]',
    '[a_low]lowpass=f=185:poles=2[inst_low]',
    '[a_mid]highpass=f=185:poles=2,lowpass=f=5200:poles=2,stereotools=mlev=0.05:slev=1.22[inst_mid]',
    '[a_high]highpass=f=5200:poles=2,stereotools=mlev=0.55:slev=1.1[inst_high]',
    '[inst_low][inst_mid][inst_high]amix=inputs=3:duration=longest:normalize=0,alimiter=limit=0.95[inst_out]',
    // Compensate afftdn 1200-sample FFT window latency so Vocals and Instrumental stay phase-locked
    '[a_vox]highpass=f=145:poles=2,lowpass=f=6800:poles=2,stereotools=mlev=1.28:slev=0.03,equalizer=f=2800:width_type=q:width=1.1:g=2.5,apad=pad_len=1200,afftdn=nf=-26,atrim=start_sample=1200,asetpts=PTS-STARTPTS,alimiter=limit=0.95[vox_out]',
  ].join(';');

  const res = await runProcess(
    ffmpeg,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'warning',
      '-i',
      filePath,
      '-filter_complex',
      filterComplex,
      '-map',
      '[vox_out]',
      '-c:a',
      'aac',
      '-b:a',
      '256k',
      '-ar',
      '48000',
      '-ac',
      '2',
      vocalsPath,
      '-map',
      '[inst_out]',
      '-c:a',
      'aac',
      '-b:a',
      '256k',
      '-ar',
      '48000',
      '-ac',
      '2',
      instPath,
    ],
    120_000
  );

  if (!res.ok || !fs.existsSync(vocalsPath) || !fs.existsSync(instPath)) {
    return { ok: false, error: res.stderr.trim() || 'FFmpeg stem split failed' };
  }
  return { ok: true, vocalsPath, instPath };
}

export async function splitAudioStems(req: StemSplitRequest, destination?:string): Promise<StemSplitResult> {
  if (!req?.filePath || !fs.existsSync(req.filePath)) {
    return { ok: false, error: 'Source media file not found on disk.' };
  }

  try {
    const ws = getWorkspaceInfo();
    const stemsDir = destination ?? path.join(ws.rootDir, 'Stems');
    fs.mkdirSync(stemsDir, { recursive: true });

    let vocalsPath: string | undefined;
    let instPath: string | undefined;
    let engineLabel = 'Studio Spectral DSP';

    if (req.mode !== 'fast_dsp') {
      const aiRes = await tryDemucsSplit(req.filePath, stemsDir);
      if (aiRes) {
        vocalsPath = aiRes.vocalsPath;
        instPath = aiRes.instPath;
        engineLabel = 'Demucs AI (htdemucs)';
      }
    }

    if (!vocalsPath || !instPath) {
      const dspRes = await runFfmpegSpectralSplit(req.filePath, stemsDir);
      if (!dspRes.ok || !dspRes.vocalsPath || !dspRes.instPath) {
        return { ok: false, error: dspRes.error || 'Stem split failed' };
      }
      vocalsPath = dspRes.vocalsPath;
      instPath = dspRes.instPath;
    }

    const [vocalsAsset, instrumentalAsset] = await Promise.all([
      probeMediaFile(vocalsPath),
      probeMediaFile(instPath),
    ]);

    return {
      ok: true,
      vocalsAsset,
      instrumentalAsset,
      engineLabel,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
