import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AiUpscaleProgressEvent,
  AiUpscaleRequest,
  AiUpscaleResult,
  UpscaleCapabilities,
} from '../shared/types';
import { probeMediaFile, resolveFfmpegPath, resolveFfprobePath } from './mediaProbe';

const execFileAsync = promisify(execFile);

let activeUpscaleProc: ChildProcess | null = null;
let upscaleCancelled = false;

export function cancelActiveUpscale(): void {
  upscaleCancelled = true;
  if (activeUpscaleProc && !activeUpscaleProc.killed) {
    try {
      activeUpscaleProc.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
  activeUpscaleProc = null;
}

interface ResolvedEngine {
  dir: string;
  pythonExe: string;
  runnerScript: string;
  vsrAvailable: boolean;
  dlssgAvailable: boolean;
  nrAvailable: boolean;
}

function resolveNgxEngine(): ResolvedEngine | null {
  const candidates = [
    path.join(process.cwd(), 'engine', 'ngx'),
    path.join(__dirname, '..', 'engine', 'ngx'),
    process.resourcesPath ? path.join(process.resourcesPath, 'engine', 'ngx') : '',
  ].filter(Boolean);

  for (const dir of candidates) {
    const pythonExe = path.join(dir, 'bin', 'python-3.13.15-embed-amd64', 'python.exe');
    const runnerScript = path.join(dir, 'run_dlss5.py');
    if (fs.existsSync(pythonExe) && fs.existsSync(runnerScript)) {
      const vsrAvailable = fs.existsSync(path.join(dir, 'bin', 'runtime', 'rtx_video', 'nvngx_vsr.dll'));
      const dlssgAvailable = fs.existsSync(path.join(dir, 'bin', 'runtime', 'dlssg', 'nvngx_dlssg.dll'));
      const nrAvailable =
        fs.existsSync(path.join(dir, 'bin', 'runtime', 'dlssnr', 'nvngx_dlssnr.dll')) ||
        fs.existsSync(path.join(dir, 'src'));
      return {
        dir,
        pythonExe,
        runnerScript,
        vsrAvailable,
        dlssgAvailable,
        nrAvailable,
      };
    }
  }
  return null;
}

export function getUpscaleCapabilities(): UpscaleCapabilities {
  const eng = resolveNgxEngine();
  if (!eng) {
    return {
      available: false,
      vsrAvailable: false,
      dlssgAvailable: false,
      nrAvailable: false,
      engineDir: null,
    };
  }
  return {
    available: eng.vsrAvailable || eng.dlssgAvailable || eng.nrAvailable,
    vsrAvailable: eng.vsrAvailable,
    dlssgAvailable: eng.dlssgAvailable,
    nrAvailable: eng.nrAvailable,
    engineDir: eng.dir,
  };
}

function resolveRunnerOutput(reported: string | null, expected: string): string | null {
  if (reported && fs.existsSync(reported)) return reported;
  if (fs.existsSync(expected)) return expected;
  const base = expected.replace(/\.[^.]+$/, '');
  for (const ext of ['.mp4', '.mkv']) {
    if (fs.existsSync(base + ext)) return base + ext;
  }
  return null;
}

async function hasAudioStream(filePath: string): Promise<boolean> {
  try {
    const ffprobe = resolveFfprobePath();
    const { stdout } = await execFileAsync(
      ffprobe,
      ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', filePath],
      { timeout: 10000 }
    );
    return stdout.trim().includes('audio');
  } catch {
    return false;
  }
}

async function runSingleNgxStage(
  eng: ResolvedEngine,
  args: string[],
  expectedOut: string,
  pStart: number,
  pSpan: number,
  stageLabel: string,
  onProgress: (ev: AiUpscaleProgressEvent) => void
): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    let reportedPath: string | null = null;
    let stderrTail = '';
    const env = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' };
    const child = spawn(eng.pythonExe, [eng.runnerScript, ...args], {
      cwd: eng.dir,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeUpscaleProc = child;

    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const cm = trimmed.match(/^COMPLETED:\s*(.+)$/);
        if (cm) reportedPath = cm[1].trim();
        const pm = trimmed.match(/PROGRESS:\s*(\d+)%/i);
        if (pm) {
          const pct = Math.max(0, Math.min(100, parseInt(pm[1], 10)));
          const mapped = Math.min(96, pStart + Math.round((pct / 100) * pSpan));
          onProgress({
            stage: 'processing',
            percent: mapped,
            message: `${stageLabel} ${pct}%…`,
          });
        }
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1800);
    });

    child.on('error', (err) => {
      activeUpscaleProc = null;
      reject(new Error(`Failed to launch NGX engine: ${err.message}`));
    });

    child.on('close', (code) => {
      activeUpscaleProc = null;
      if (upscaleCancelled) {
        reject(new Error('Upscale cancelled'));
        return;
      }
      const produced = code === 0 ? resolveRunnerOutput(reportedPath, expectedOut) : null;
      if (produced) {
        resolve(produced);
      } else {
        const detail = stderrTail.trim().split(/\r?\n/).slice(-3).join(' | ');
        reject(new Error(detail || `${stageLabel} exited with code ${code}`));
      }
    });
  });
}

function buildEnhanceTag(req: AiUpscaleRequest): string {
  if (req.task === 'ngx_vsr') {
    const sc = req.vsrScale ?? 2;
    return `VSR ${sc}×${req.vsrHdr ? ' HDR' : ''}`;
  }
  if (req.task === 'dlssg') return `DLSS-FG ${req.targetFps ?? 60}fps`;
  if (req.task === 'nr') return `DLSS 5 ${req.nrStyle || 'Natural'}`;
  return `VSR ${req.vsrScale ?? 2}× + ${req.targetFps ?? 60}fps`;
}

export async function runAiUpscale(
  req: AiUpscaleRequest,
  onProgress: (ev: AiUpscaleProgressEvent) => void,
  skipProbe = false
): Promise<AiUpscaleResult> {
  upscaleCancelled = false;
  const eng = resolveNgxEngine();
  if (!eng) {
    return {
      ok: false,
      error: 'Standalone NVIDIA NGX engine not found in engine/ngx/.',
    };
  }
  if (!req.filePath || !fs.existsSync(req.filePath)) {
    return { ok: false, error: 'Source video file was not found on disk.' };
  }

  const tag = buildEnhanceTag(req);
  const safeTag = tag.replace(/[^a-zA-Z0-9.+_-]/g, '_');
  const tmpDir = path.join(os.tmpdir(), `shutdacut-ngx-${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });

  const defaultOutDir = path.join(os.homedir(), 'Videos', 'ShutDaCut Upscaled');
  const outExt = req.vsrHdr ? '.mkv' : '.mp4';
  let finalDest = req.outputPath;
  if (!finalDest) {
    fs.mkdirSync(defaultOutDir, { recursive: true });
    const stem = path
      .basename(req.filePath, path.extname(req.filePath))
      .replace(/[^a-zA-Z0-9-_]/g, '_')
      .slice(0, 48);
    finalDest = path.join(defaultOutDir, `${stem}_${safeTag}_${Date.now().toString(36)}${outExt}`);
  } else {
    fs.mkdirSync(path.dirname(finalDest), { recursive: true });
  }

  try {
    onProgress({ stage: 'preparing', percent: 4, message: `Starting ${tag} on NVIDIA GPU…` });

    const scale = req.vsrScale ?? 2;
    const quality = Math.max(1, Math.min(4, Math.round(req.vsrQuality ?? 4)));
    const hdr = Boolean(req.vsrHdr);
    const targetFps = req.targetFps ?? 60;
    const nrStyle = req.nrStyle || 'Natural';
    const nrIntensity = Math.max(0.1, Math.min(1, req.nrIntensity ?? 0.65));

    let producedPath = '';

    if (req.task === 'combined_vsr_fps') {
      const stage1Out = path.join(tmpDir, 'stage1_dlssg.mp4');
      const stage1File = await runSingleNgxStage(
        eng,
        [
          '--task',
          'dlssg',
          '--input',
          req.filePath,
          '--output',
          stage1Out,
          '--target-fps',
          String(targetFps),
          '--dlssg-engine',
          'Auto',
          '--codec',
          'H.264 (NVIDIA NVENC)',
        ],
        stage1Out,
        6,
        42,
        `DLSS Frame Gen ${targetFps}fps`,
        onProgress
      );

      const stage2Out = path.join(tmpDir, `stage2_vsr${outExt}`);
      producedPath = await runSingleNgxStage(
        eng,
        [
          '--task',
          'ngx_vsr',
          '--input',
          stage1File,
          '--output',
          stage2Out,
          '--vsr-scale',
          String(scale),
          '--vsr-quality',
          String(quality),
          '--vsr-hdr',
          hdr ? 'true' : 'false',
          '--codec',
          hdr ? 'H.265 (NVIDIA NVENC)' : 'H.264 (NVIDIA NVENC)',
        ],
        stage2Out,
        49,
        42,
        `RTX VSR ${scale}×`,
        onProgress
      );
    } else if (req.task === 'ngx_vsr') {
      const stageOut = path.join(tmpDir, `vsr_out${outExt}`);
      producedPath = await runSingleNgxStage(
        eng,
        [
          '--task',
          'ngx_vsr',
          '--input',
          req.filePath,
          '--output',
          stageOut,
          '--vsr-scale',
          String(scale),
          '--vsr-quality',
          String(quality),
          '--vsr-hdr',
          hdr ? 'true' : 'false',
          '--codec',
          hdr ? 'H.265 (NVIDIA NVENC)' : 'H.264 (NVIDIA NVENC)',
        ],
        stageOut,
        6,
        84,
        `RTX VSR ${scale}×`,
        onProgress
      );
    } else if (req.task === 'dlssg') {
      const stageOut = path.join(tmpDir, 'dlssg_out.mp4');
      producedPath = await runSingleNgxStage(
        eng,
        [
          '--task',
          'dlssg',
          '--input',
          req.filePath,
          '--output',
          stageOut,
          '--target-fps',
          String(targetFps),
          '--dlssg-engine',
          'Auto',
          '--codec',
          'H.264 (NVIDIA NVENC)',
        ],
        stageOut,
        6,
        84,
        `DLSS Frame Gen ${targetFps}fps`,
        onProgress
      );
    } else {
      const stageOut = path.join(tmpDir, 'dlss5_nr_out.mp4');
      producedPath = await runSingleNgxStage(
        eng,
        [
          '--task',
          'nr',
          '--input',
          req.filePath,
          '--output',
          stageOut,
          '--style',
          nrStyle,
          '--intensity',
          nrIntensity.toFixed(2),
          '--passes',
          '1',
          '--codec',
          'H.264 (NVIDIA NVENC)',
        ],
        stageOut,
        6,
        84,
        `DLSS 5 ${nrStyle}`,
        onProgress
      );
    }

    if (upscaleCancelled) {
      onProgress({ stage: 'cancelled', percent: 0, message: 'AI upscale cancelled.' });
      return { ok: false, error: 'Upscale cancelled' };
    }

    // Ensure audio stream is preserved cleanly & container matches finalDest
    onProgress({ stage: 'muxing', percent: 93, message: 'Finalizing container & audio sync…' });
    const srcHasAudio = await hasAudioStream(req.filePath);
    const outHasAudio = await hasAudioStream(producedPath);
    const producedExt = path.extname(producedPath).toLowerCase();

    if (producedExt === '.mkv' && path.extname(finalDest).toLowerCase() === '.mp4' && hdr) {
      finalDest = finalDest.replace(/\.mp4$/i, '.mkv');
    }

    if (srcHasAudio && !outHasAudio) {
      const ffmpeg = resolveFfmpegPath();
      const muxArgs = [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        producedPath,
        '-i',
        req.filePath,
        '-map',
        '0:v:0',
        '-map',
        '1:a:0?',
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-shortest',
        ...(finalDest.toLowerCase().endsWith('.mp4') ? ['-movflags', '+faststart'] : []),
        finalDest,
      ];
      await execFileAsync(ffmpeg, muxArgs, { timeout: 120_000 });
    } else if (producedExt !== path.extname(finalDest).toLowerCase()) {
      const ffmpeg = resolveFfmpegPath();
      await execFileAsync(
        ffmpeg,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          producedPath,
          '-c',
          'copy',
          ...(finalDest.toLowerCase().endsWith('.mp4') ? ['-movflags', '+faststart'] : []),
          finalDest,
        ],
        { timeout: 120_000 }
      );
    } else {
      fs.copyFileSync(producedPath, finalDest);
    }

    if (skipProbe) {
      onProgress({
        stage: 'done',
        percent: 100,
        message: `${tag} complete!`,
        outputPath: finalDest,
      });
      return { ok: true, outputPath: finalDest, tag };
    }

    onProgress({ stage: 'probing', percent: 97, message: 'Indexing & building smooth preview…' });
    const asset = await probeMediaFile(finalDest);
    onProgress({
      stage: 'done',
      percent: 100,
      message: `${tag} ready (${asset.width}×${asset.height})!`,
      outputPath: finalDest,
    });
    return { ok: true, outputPath: finalDest, asset, tag };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (upscaleCancelled || msg.toLowerCase().includes('cancelled')) {
      onProgress({ stage: 'cancelled', percent: 0, message: 'AI upscale cancelled.' });
      return { ok: false, error: 'Upscale cancelled' };
    }
    onProgress({ stage: 'error', percent: 0, message: 'AI upscale failed', error: msg });
    return { ok: false, error: msg };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
