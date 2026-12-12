import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AiUpscaleProgressEvent,
  AiUpscaleRequest,
  AiUpscaleResult,
  NgxInstallProgressEvent,
  NgxInstallResult,
  UpscaleCapabilities,
} from '../shared/types';
import { detectCapabilities, probeMediaFile, resolveFfmpegPath, resolveFfprobePath } from './mediaProbe';
import { frameGenAdvice } from '../shared/exportAi';
import { getWorkspaceInfo } from './workspace';

const execFileAsync = promisify(execFile);

export const NGX_ENGINE_DOWNLOAD_URL =
  'https://github.com/theshubzworld/ShutDaCut/releases/download/ngx-engine-v1/ShutDaCut-NGX-Engine.zip';

let activeUpscaleProc: ChildProcess | null = null;
let upscaleCancelled = false;
let activeNgxDownloadAbort: AbortController | null = null;
let ngxDownloadCancelled = false;

function getAppDataDir(): string {
  const appData = process.env.APPDATA || path.join(os.homedir(), '.config');
  const dir = path.join(appData, 'shutdacut');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getDefaultNgxInstallDir(): string {
  return path.join(getAppDataDir(), 'engine', 'ngx');
}

function getSettingsPath(): string {
  return path.join(getAppDataDir(), 'settings.json');
}

function loadSavedNgxEngineDir(): string | null {
  try {
    const p = getSettingsPath();
    if (!fs.existsSync(p)) return null;
    const data = JSON.parse(fs.readFileSync(p, 'utf8')) as { ngxEngineDir?: string };
    return data.ngxEngineDir?.trim() || null;
  } catch {
    return null;
  }
}

function saveNgxEngineDir(dir: string): void {
  const p = getSettingsPath();
  let current: Record<string, unknown> = {};
  try {
    if (fs.existsSync(p)) current = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    current = {};
  }
  current.ngxEngineDir = dir;
  fs.writeFileSync(p, JSON.stringify(current, null, 2), 'utf8');
}

export function cancelNgxDownload(): void {
  ngxDownloadCancelled = true;
  if (activeNgxDownloadAbort) {
    try {
      activeNgxDownloadAbort.abort();
    } catch {
      // ignore
    }
    activeNgxDownloadAbort = null;
  }
}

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

function inspectNgxCandidateDir(baseDir: string): ResolvedEngine | null {
  const subCandidates = [
    baseDir,
    path.join(baseDir, 'ngx'),
    path.join(baseDir, 'engine', 'ngx'),
  ];
  for (const dir of subCandidates) {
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

function resolveNgxEngine(): ResolvedEngine | null {
  const savedDir = loadSavedNgxEngineDir();
  const candidates = [
    savedDir || '',
    getDefaultNgxInstallDir(),
    path.join(process.cwd(), 'engine', 'ngx'),
    path.join(__dirname, '..', 'engine', 'ngx'),
    process.resourcesPath ? path.join(process.resourcesPath, 'engine', 'ngx') : '',
  ].filter(Boolean);

  for (const dir of candidates) {
    const found = inspectNgxCandidateDir(dir);
    if (found) return found;
  }
  return null;
}

export function getUpscaleCapabilities(): UpscaleCapabilities {
  const eng = resolveNgxEngine();
  const defaultInstallDir = getDefaultNgxInstallDir();
  const ffmpegAvailable = Boolean(resolveFfmpegPath());
  if (!eng) {
    return {
      available: false,
      ffmpegAvailable,
      vsrAvailable: false,
      dlssgAvailable: false,
      nrAvailable: false,
      engineDir: null,
      defaultInstallDir,
      downloadUrl: NGX_ENGINE_DOWNLOAD_URL,
    };
  }
  return {
    available: eng.vsrAvailable || eng.dlssgAvailable || eng.nrAvailable,
    ffmpegAvailable,
    vsrAvailable: eng.vsrAvailable,
    dlssgAvailable: eng.dlssgAvailable,
    nrAvailable: eng.nrAvailable,
    engineDir: eng.dir,
    defaultInstallDir,
    downloadUrl: NGX_ENGINE_DOWNLOAD_URL,
  };
}

function moveDirSafe(srcDir: string, destDir: string): void {
  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  if (fs.existsSync(destDir)) {
    fs.rmSync(destDir, { recursive: true, force: true });
  }
  try {
    fs.renameSync(srcDir, destDir);
  } catch {
    fs.cpSync(srcDir, destDir, { recursive: true });
    fs.rmSync(srcDir, { recursive: true, force: true });
  }
}

async function extractNgxZip(
  zipPath: string,
  onProgress: (ev: NgxInstallProgressEvent) => void
): Promise<NgxInstallResult> {
  const stagingDir = path.join(getAppDataDir(), 'engine', `.staging-${Date.now()}`);
  fs.mkdirSync(stagingDir, { recursive: true });
  try {
    onProgress({
      stage: 'extracting',
      percent: 84,
      message: 'Extracting NVIDIA RTX NGX runtime…',
    });

    try {
      await execFileAsync('tar.exe', ['-xf', zipPath, '-C', stagingDir], {
        windowsHide: true,
        timeout: 600_000,
      });
    } catch {
      await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${stagingDir.replace(/'/g, "''")}' -Force`,
        ],
        { windowsHide: true, timeout: 600_000 }
      );
    }

    onProgress({
      stage: 'verifying',
      percent: 95,
      message: 'Verifying NGX DLLs & Python runtime…',
    });

    const detected = inspectNgxCandidateDir(stagingDir);
    if (!detected) {
      return {
        ok: false,
        error: 'Zip did not contain a valid ShutDaCut NGX engine (missing run_dlss5.py or embedded Python).',
      };
    }

    const destDir = getDefaultNgxInstallDir();
    moveDirSafe(detected.dir, destDir);
    saveNgxEngineDir(destDir);
    const caps = getUpscaleCapabilities();
    if (!caps.available) {
      return { ok: false, error: 'Engine extracted, but NGX runtime DLLs were not detected.' };
    }

    onProgress({
      stage: 'done',
      percent: 100,
      message: 'NVIDIA RTX NGX engine installed & ready!',
    });
    return { ok: true, capabilities: caps };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    onProgress({ stage: 'error', percent: 0, message: 'Engine extraction failed', error: msg });
    return { ok: false, error: msg };
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

export async function downloadNgxEngine(
  onProgress: (ev: NgxInstallProgressEvent) => void
): Promise<NgxInstallResult> {
  ngxDownloadCancelled = false;
  const controller = new AbortController();
  activeNgxDownloadAbort = controller;
  const partZip = path.join(getAppDataDir(), 'engine', `ShutDaCut-NGX-Engine-${Date.now()}.zip.part`);
  fs.mkdirSync(path.dirname(partZip), { recursive: true });

  try {
    onProgress({
      stage: 'downloading',
      percent: 1,
      message: 'Connecting to GitHub Release (ngx-engine-v1)…',
    });

    const res = await fetch(NGX_ENGINE_DOWNLOAD_URL, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': 'ShutDaCut-Studio' },
    });

    if (!res.ok || !res.body) {
      const errText =
        res.status === 404
          ? 'NGX engine release asset (ngx-engine-v1) is not published yet on GitHub.'
          : `Download failed (HTTP ${res.status}).`;
      onProgress({ stage: 'error', percent: 0, message: errText, error: errText });
      return { ok: false, error: errText };
    }

    const totalBytes = Number(res.headers.get('content-length') || 0);
    const outStream = fs.createWriteStream(partZip);
    const reader = res.body.getReader();
    let downloadedBytes = 0;
    let lastReport = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (ngxDownloadCancelled) {
          throw new Error('Download cancelled');
        }
        if (value) {
          downloadedBytes += value.byteLength;
          if (!outStream.write(value)) {
            await new Promise<void>((resolve) => outStream.once('drain', resolve));
          }
          const now = Date.now();
          if (now - lastReport >= 160) {
            lastReport = now;
            const dlMb = (downloadedBytes / (1024 * 1024)).toFixed(1);
            const totMb = totalBytes > 0 ? ` / ${(totalBytes / (1024 * 1024)).toFixed(0)} MB` : ' MB';
            const pct = totalBytes > 0 ? Math.min(82, Math.max(2, Math.round((downloadedBytes / totalBytes) * 82))) : 25;
            onProgress({
              stage: 'downloading',
              percent: pct,
              downloadedBytes,
              totalBytes,
              message: `Downloading RTX NGX Pack (${dlMb}${totMb})…`,
            });
          }
        }
      }
      await new Promise<void>((resolve, reject) => {
        outStream.on('finish', resolve);
        outStream.on('error', reject);
        outStream.end();
      });
    } finally {
      reader.releaseLock();
    }

    return await extractNgxZip(partZip, onProgress);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (ngxDownloadCancelled || msg.toLowerCase().includes('abort') || msg.toLowerCase().includes('cancel')) {
      onProgress({ stage: 'cancelled', percent: 0, message: 'Download cancelled.' });
      return { ok: false, error: 'Download cancelled' };
    }
    onProgress({ stage: 'error', percent: 0, message: 'Download failed', error: msg });
    return { ok: false, error: msg };
  } finally {
    activeNgxDownloadAbort = null;
    fs.rmSync(partZip, { force: true });
  }
}

export async function importNgxEngineFromZip(
  zipPath: string,
  onProgress: (ev: NgxInstallProgressEvent) => void
): Promise<NgxInstallResult> {
  if (!zipPath || !fs.existsSync(zipPath)) {
    return { ok: false, error: 'Selected zip file was not found.' };
  }
  return await extractNgxZip(zipPath, onProgress);
}

export function linkNgxEngineFolder(folderPath: string): NgxInstallResult {
  if (!folderPath || !fs.existsSync(folderPath)) {
    return { ok: false, error: 'Selected folder does not exist.' };
  }
  const found = inspectNgxCandidateDir(folderPath);
  if (!found) {
    return {
      ok: false,
      error: 'Could not find run_dlss5.py + embedded Python inside that folder. Select the engine/ngx folder.',
    };
  }
  saveNgxEngineDir(found.dir);
  const caps = getUpscaleCapabilities();
  return { ok: caps.available, capabilities: caps, error: caps.available ? undefined : 'NGX DLLs not found.' };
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
  onProgress: (ev: AiUpscaleProgressEvent) => void,
  cuts: number[] = []
): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    let reportedPath: string | null = null;
    let stderrTail = '';
    const env = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' };
    const runner = [eng.runnerScript];
    if (cuts.length) {
      const adapter = path.join(process.resourcesPath || process.cwd(), 'native', 'frame_gen_cuts.py');
      const devAdapter = path.resolve(__dirname, '..', 'native', 'frame_gen_cuts.py');
      const cutFile = path.join(path.dirname(expectedOut), 'cuts.json');
      fs.writeFileSync(cutFile, JSON.stringify(cuts));
      runner.unshift(fs.existsSync(adapter) ? adapter : devAdapter);
      runner.push(cutFile);
    }
    const child = spawn(eng.pythonExe, [...runner, ...args], {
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
  if (req.task === 'studio_sharp') {
    const sc = req.vsrScale ?? 2;
    return `Sharp ${sc}×`;
  }
  if (req.task === 'ngx_vsr') {
    const sc = req.vsrScale ?? 2;
    return `VSR ${sc}×${req.vsrHdr ? ' HDR' : ''}`;
  }
  if (req.task === 'dlssg') return `DLSS-FG ${req.targetFps ?? 60}fps`;
  if (req.task === 'nr') return `DLSS 5 ${req.nrStyle || 'Natural'}`;
  if (req.task === 'combined_nr_vsr') {
    const sc = req.vsrScale ?? 2;
    return `DLSS 5 + VSR ${sc}×${req.vsrHdr ? ' HDR' : ''}`;
  }
  return `VSR ${req.vsrScale ?? 2}× + ${req.targetFps ?? 60}fps`;
}

async function probeDurationSec(filePath: string): Promise<number> {
  try {
    const ffprobe = resolveFfprobePath();
    const { stdout } = await execFileAsync(
      ffprobe,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
      { timeout: 10000 }
    );
    const d = parseFloat(stdout.trim());
    return Number.isFinite(d) && d > 0 ? d : 0;
  } catch {
    return 0;
  }
}

async function probeVideoDimensions(filePath: string): Promise<{ width: number; height: number }> {
  try {
    const ffprobe = resolveFfprobePath();
    const { stdout } = await execFileAsync(
      ffprobe,
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', filePath],
      { timeout: 10000 }
    );
    const parts = stdout.trim().split(',').map((s) => parseInt(s, 10));
    if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
      return { width: parts[0], height: parts[1] };
    }
  } catch {
    // ignore
  }
  return { width: 0, height: 0 };
}

async function validateClipFrameRate(file: string, target: number, expectedFps?: number) {
  const { stdout } = await execFileAsync(resolveFfprobePath(), [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=avg_frame_rate,r_frame_rate,width,height',
    '-of', 'json', file,
  ], { timeout: 10000, windowsHide: true });
  const stream = JSON.parse(stdout).streams?.[0];
  if (!stream) throw new Error('Frame Gen needs a video stream.');
  const rate = (value?: string) => {
    const [n, d] = (value || '').split('/').map(Number);
    return n > 0 && d > 0 ? n / d : 0;
  };
  const fps = rate(stream.avg_frame_rate) || rate(stream.r_frame_rate);
  // Never silently switch a planned 2x/4x render to the more expensive 3-stage path.
  if (expectedFps && (target === 2 * expectedFps || target === 4 * expectedFps) && fps !== expectedFps) {
    throw new Error(`Frame Gen expects exactly ${expectedFps} fps. The rendered video reports ${stream.avg_frame_rate} fps. Try a different encoder or direct export.`);
  }
  const advice = frameGenAdvice(stream.width, stream.height, fps, target);
  if (advice.problem) throw new Error(advice.problem);
}

function formatFriendlyUpscaleError(raw: string, frameGen: boolean): string {
  const lower = raw.toLowerCase();
  if (frameGen && /0xbad00002|nvof|interpolation status|dlssg evaluation failed|out of memory|d3d12 device/i.test(raw)) {
    const code = raw.match(/0xbad00002|status \d+/i)?.[0];
    return `NVIDIA Frame Gen failed${code ? ' (' + code + ')' : ''}. Try 30 → 60 fps, reduce the resolution or close other GPU apps.`;
  }
  if (lower.includes('bridge reinitialization') || lower.includes('d3d12 device') || lower.includes('switch gpu off')) {
    return 'GPU VRAM / D3D12 limit reached for this resolution. Try running DLSS 5 on the original clip first, then RTX VSR.';
  }
  if (lower.includes('out of memory') || lower.includes('oom')) {
    return 'GPU ran out of VRAM for this clip resolution. Try a lower scale (2×) or run DLSS 5 before upscaling.';
  }
  if (lower.includes('cannot encode')) {
    return 'Video dimensions exceed hardware encoder bounds. Try a lower scale factor (e.g. 2×).';
  }
  return raw;
}

async function runStudioSharpFfmpeg(
  inputPath: string,
  outputPath: string,
  scale: number,
  quality: number,
  onProgress: (ev: AiUpscaleProgressEvent) => void
): Promise<string> {
  const ffmpeg = resolveFfmpegPath();
  const caps = await detectCapabilities();
  const durSec = await probeDurationSec(inputPath);
  const sharpMap: Record<number, number> = { 1: 0.45, 2: 0.65, 3: 0.85, 4: 1.05 };
  const lumaAmt = sharpMap[quality] ?? 0.85;
  const chromaAmt = Number((lumaAmt * 0.45).toFixed(2));
  const vfParts = [
    `scale=trunc(iw*${scale}/2)*2:trunc(ih*${scale}/2)*2:flags=lanczos+accurate_rnd+full_chroma_int`,
    ...(quality >= 4 ? ['hqdn3d=1.2:1.2:4:4'] : []),
    `unsharp=5:5:${lumaAmt}:3:3:${chromaAmt}`,
  ];
  const encoderArgs = caps.nvencAvailable
    ? ['-c:v', 'h264_nvenc', '-preset', 'p5', '-cq', '17', '-pix_fmt', 'yuv420p']
    : ['-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p'];

  const args = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    inputPath,
    '-vf',
    vfParts.join(','),
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    ...encoderArgs,
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:1',
    outputPath,
  ];

  await new Promise<void>((resolve, reject) => {
    let stderrTail = '';
    const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    activeUpscaleProc = child;

    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        const m = line.match(/^out_time_us=(\d+)/);
        if (m && durSec > 0) {
          const sec = parseInt(m[1], 10) / 1_000_000;
          const pct = Math.min(94, Math.max(8, Math.round((sec / durSec) * 88) + 6));
          onProgress({
            stage: 'processing',
            percent: pct,
            message: `Studio Sharp ${scale}× (${caps.nvencAvailable ? 'NVENC' : 'FFmpeg'}) ${pct}%…`,
          });
        }
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1200);
    });

    child.on('error', (err) => {
      activeUpscaleProc = null;
      reject(err);
    });

    child.on('close', (code) => {
      activeUpscaleProc = null;
      if (upscaleCancelled) {
        reject(new Error('Upscale cancelled'));
        return;
      }
      if (code === 0 && fs.existsSync(outputPath)) {
        resolve();
      } else {
        reject(new Error(stderrTail.trim() || `FFmpeg upscale exited with code ${code}`));
      }
    });
  });

  return outputPath;
}

export async function runAiUpscale(
  req: AiUpscaleRequest,
  onProgress: (ev: AiUpscaleProgressEvent) => void,
  skipProbe = false,
  expectedFps?: number,
  cuts: number[] = [],
  destination?:string
): Promise<AiUpscaleResult> {
  upscaleCancelled = false;
  if (!req.filePath || !fs.existsSync(req.filePath)) {
    return { ok: false, error: 'Source video file was not found on disk.' };
  }

  const isNgxTask = req.task !== 'studio_sharp';
  const eng = isNgxTask ? resolveNgxEngine() : null;
  if (isNgxTask && !eng) {
    return {
      ok: false,
      error: 'NVIDIA RTX NGX engine pack is not installed yet. Click "Download RTX NGX Pack" or switch to Studio Sharp (Built-in).',
    };
  }

  const tag = buildEnhanceTag(req);
  const safeTag = tag.replace(/[^a-zA-Z0-9.+_-]/g, '_');
  const tmpDir = path.join(os.tmpdir(), `shutdacut-ngx-${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });

  const outExt = isNgxTask && req.vsrHdr ? '.mkv' : '.mp4';
  let finalDest = req.outputPath;
  if (!finalDest) {
    const defaultOutDir = destination ?? getWorkspaceInfo().upscaledDir;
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
    onProgress({
      stage: 'preparing',
      percent: 4,
      message: isNgxTask ? `Starting ${tag} on NVIDIA GPU…` : `Starting ${tag} (FFmpeg Lanczos + Detail)…`,
    });

    const scale = req.vsrScale ?? 2;
    const quality = Math.max(1, Math.min(4, Math.round(req.vsrQuality ?? 4)));
    const hdr = Boolean(req.vsrHdr);
    const targetFps = req.targetFps ?? 60;
    if (req.task === 'dlssg' || req.task === 'combined_vsr_fps') {
      // The pack silently uses 60 for unsupported rates and resamples lower targets.
      if (![60, 90, 120, 144, 165, 180, 240].includes(targetFps)) throw new Error('Unsupported Frame Gen target.');
      await validateClipFrameRate(req.filePath, targetFps, expectedFps);
      if (upscaleCancelled) throw new Error('Upscale cancelled');
    }
    const nrStyle = req.nrStyle || 'Natural';
    const nrIntensity = Math.max(0.1, Math.min(1, req.nrIntensity ?? 0.65));

    let producedPath = '';

    if (req.task === 'studio_sharp') {
      producedPath = await runStudioSharpFfmpeg(req.filePath, finalDest, scale, quality, onProgress);
      if (skipProbe) {
        onProgress({ stage: 'done', percent: 100, message: `${tag} complete!`, outputPath: producedPath });
        return { ok: true, outputPath: producedPath, tag };
      }
      onProgress({ stage: 'probing', percent: 97, message: 'Indexing & building smooth preview…' });
      const asset = await probeMediaFile(producedPath);
      onProgress({
        stage: 'done',
        percent: 100,
        message: `${tag} ready (${asset.width}×${asset.height})!`,
        outputPath: producedPath,
      });
      return { ok: true, outputPath: producedPath, asset, tag };
    }

    const ngxEng = eng!;
    if (req.task === 'combined_vsr_fps') {
      const stage1Out = path.join(tmpDir, 'stage1_dlssg.mp4');
      const stage1File = await runSingleNgxStage(
        ngxEng,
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
        ngxEng,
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
        ngxEng,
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
        ngxEng,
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
        onProgress,
        cuts
      );
    } else if (req.task === 'combined_nr_vsr') {
      // OmniScale optimal order: DLSS 5 Neural Remaster at native resolution on pure GPU first, then RTX VSR upscale!
      const dims = await probeVideoDimensions(req.filePath);
      const needsHostUpfront = Math.max(dims.width, dims.height) > 3840 || dims.width * dims.height > 8_300_000;
      const stage1Out = path.join(tmpDir, 'stage1_dlss5_nr.mp4');
      let stage1File = '';
      const runNrStage1 = (codecName: string, labelSuffix: string) =>
        runSingleNgxStage(
          ngxEng,
          [
            '--task',
            'nr',
            '--input',
            req.filePath,
            '--output',
            stage1Out,
            '--style',
            nrStyle,
            '--intensity',
            nrIntensity.toFixed(2),
            '--passes',
            '1',
            '--codec',
            codecName,
          ],
          stage1Out,
          6,
          44,
          `DLSS 5 ${nrStyle}${labelSuffix}`,
          onProgress
        );

      if (needsHostUpfront) {
        stage1File = await runNrStage1('H.264', ' (VRAM-Safe)');
      } else {
        try {
          stage1File = await runNrStage1('H.264 (NVIDIA NVENC)', '');
        } catch (nrErr) {
          const nrMsg = (nrErr instanceof Error ? nrErr.message : String(nrErr)).toLowerCase();
          const shouldRetryHost =
            !upscaleCancelled &&
            (nrMsg.includes('bridge reinitialization') ||
              nrMsg.includes('d3d12') ||
              nrMsg.includes('switch gpu off') ||
              nrMsg.includes('out of memory') ||
              nrMsg.includes('cannot encode'));
          if (!shouldRetryHost) throw nrErr;
          onProgress({ stage: 'preparing', percent: 7, message: 'Switching DLSS 5 to VRAM-safe host staging…' });
          stage1File = await runNrStage1('H.264', ' (VRAM-Safe)');
        }
      }

      const stage2Out = path.join(tmpDir, `stage2_vsr${outExt}`);
      producedPath = await runSingleNgxStage(
        ngxEng,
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
        51,
        40,
        `RTX VSR ${scale}×`,
        onProgress
      );
    } else {
      const dims = await probeVideoDimensions(req.filePath);
      // Only skip GPU CUDA transport upfront for >4K (e.g., 5.5K 3072x5504); 1080p/1440p/4K use fast pure-GPU NVENC first
      const isHighRes = Math.max(dims.width, dims.height) > 3840 || dims.width * dims.height > 8_300_000;
      const runNr = async (codecName: string, labelSuffix: string) => {
        const stageOut = path.join(tmpDir, `dlss5_nr_${codecName.includes('NVENC') ? 'gpu' : 'host'}.mp4`);
        return runSingleNgxStage(
          ngxEng,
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
            codecName,
          ],
          stageOut,
          6,
          84,
          `DLSS 5 ${nrStyle}${labelSuffix}`,
          onProgress
        );
      };

      if (isHighRes) {
        onProgress({
          stage: 'preparing',
          percent: 5,
          message: `High-res clip (${dims.width}×${dims.height}) — using VRAM-safe DLSS 5 host staging…`,
        });
        producedPath = await runNr('H.264', ' (VRAM-Safe)');
      } else {
        try {
          producedPath = await runNr('H.264 (NVIDIA NVENC)', '');
        } catch (nrErr) {
          const nrMsg = (nrErr instanceof Error ? nrErr.message : String(nrErr)).toLowerCase();
          const shouldRetryHost =
            !upscaleCancelled &&
            (nrMsg.includes('bridge reinitialization') ||
              nrMsg.includes('d3d12') ||
              nrMsg.includes('switch gpu off') ||
              nrMsg.includes('out of memory') ||
              nrMsg.includes('cannot encode'));
          if (!shouldRetryHost) throw nrErr;
          onProgress({
            stage: 'preparing',
            percent: 6,
            message: 'Switching DLSS 5 to VRAM-safe host staging…',
          });
          producedPath = await runNr('H.264', ' (VRAM-Safe)');
        }
      }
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
    const rawMsg = err instanceof Error ? err.message : String(err);
    if (upscaleCancelled || rawMsg.toLowerCase().includes('cancelled')) {
      onProgress({ stage: 'cancelled', percent: 0, message: 'AI upscale cancelled.' });
      return { ok: false, error: 'Upscale cancelled' };
    }
    const msg = formatFriendlyUpscaleError(rawMsg, req.task === 'dlssg' || req.task === 'combined_vsr_fps');
    onProgress({ stage: 'error', percent: 0, message: 'AI upscale failed', error: msg });
    return { ok: false, error: msg };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
