import { app } from 'electron';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  ProjectRef,
  SmartMaskCapabilities,
  SmartMaskEngineId,
  SmartMaskModelStatus,
  SmartMaskPreviewRequest,
  SmartMaskPreviewResult,
  SmartMaskProgressEvent,
  SmartMaskTrackRequest,
  SmartMaskTrackResult,
} from '../shared/types';
import { resolveFfmpegPath, resolveFfprobePath } from './mediaProbe';
import { getDefaultNgxInstallDir } from './upscaler';
import { buildSpeedCurveFfmpegSetpts } from '../shared/speedCurves';
import { getWorkspaceInfo } from './workspace';

const execFileAsync = promisify(execFile);

let activeMaskProc: ChildProcess | null = null;
let activeDownloadAbort: AbortController | null = null;

interface ModelDownloadSpec {
  id: SmartMaskEngineId;
  label: string;
  description: string;
  sizeMb: number;
  license: string;
  supportsPoints: boolean;
  supportsTextPrompt: boolean;
  autoCutout: boolean;
  files: Array<{ relPath: string; url: string }>;
}

const MODEL_CATALOG: ModelDownloadSpec[] = [
  {
    id: 'sam2_tiny',
    label: 'SAM 2.1 Tiny ONNX',
    description: 'Premiere-style Click (+ / −) Object Mask with guided video tracking',
    sizeMb: 74,
    license: 'Apache 2.0',
    supportsPoints: true,
    supportsTextPrompt: false,
    autoCutout: false,
    files: [
      {
        relPath: 'sam2_tiny/vision_encoder_fp16.onnx',
        url: 'https://huggingface.co/onnx-community/sam2.1-hiera-tiny-ONNX/resolve/main/onnx/vision_encoder_fp16.onnx',
      },
      {
        relPath: 'sam2_tiny/vision_encoder_fp16.onnx_data',
        url: 'https://huggingface.co/onnx-community/sam2.1-hiera-tiny-ONNX/resolve/main/onnx/vision_encoder_fp16.onnx_data',
      },
      {
        relPath: 'sam2_tiny/prompt_encoder_mask_decoder_fp16.onnx',
        url: 'https://huggingface.co/onnx-community/sam2.1-hiera-tiny-ONNX/resolve/main/onnx/prompt_encoder_mask_decoder_fp16.onnx',
      },
      {
        relPath: 'sam2_tiny/prompt_encoder_mask_decoder_fp16.onnx_data',
        url: 'https://huggingface.co/onnx-community/sam2.1-hiera-tiny-ONNX/resolve/main/onnx/prompt_encoder_mask_decoder_fp16.onnx_data',
      },
    ],
  },
  {
    id: 'ben3',
    label: 'BEN2 FP16 ONNX',
    description: '1-Click soft-alpha subject cutout (hair, veils, Text-Behind-Person)',
    sizeMb: 209,
    license: 'MIT',
    supportsPoints: false,
    supportsTextPrompt: false,
    autoCutout: true,
    files: [
      {
        relPath: 'ben3/ben2_fp16.onnx',
        url: 'https://huggingface.co/onnx-community/BEN2-ONNX/resolve/main/onnx/model_fp16.onnx',
      },
    ],
  },
  {
    id: 'sam3_text',
    label: 'SAM 3.1 Multiplex FP16',
    description: 'Text-prompt video segmentation ("cream suit:1") — auto-detects local ComfyUI copy',
    sizeMb: 1665,
    license: 'SAM License',
    supportsPoints: true,
    supportsTextPrompt: true,
    autoCutout: false,
    files: [
      {
        relPath: 'sam3_text/sam3.1_multiplex_fp16.safetensors',
        url: 'https://huggingface.co/Comfy-Org/sam3.1/resolve/main/checkpoints/sam3.1_multiplex_fp16.safetensors',
      },
    ],
  },
];

export function getSmartMaskModelsRoot(): string {
  const appData = process.env.APPDATA || path.join(os.homedir(), '.config');
  const dir = path.join(appData, 'shutdacut', 'models', 'smart-mask');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function comfyLocations(): string[] {
  const bases = [process.env.COMFYUI_HOME, path.join(os.homedir(), 'Documents', 'ComfyUI'),
    'D:/AI GENRATION/ComfyUIEXE'].filter((p): p is string => Boolean(p));
  try {
    const { basePath } = JSON.parse(fs.readFileSync(path.join(process.env.APPDATA || '', 'ComfyUI', 'config.json'), 'utf8'));
    if (typeof basePath === 'string' && path.isAbsolute(basePath)) bases.push(basePath);
  } catch { /* Portable installs have no Desktop configuration. */ }
  return [...new Set(bases)];
}

function findExistingSam3Checkpoint(): string | null {
  const name = 'sam3.1_multiplex_fp16.safetensors';
  const candidates = [path.join(getSmartMaskModelsRoot(), 'sam3_text', name)];
  for (const base of comfyLocations()) {
    for (const root of [base, path.join(base, 'ComfyUI')]) {
      candidates.push(path.join(root, 'models', 'checkpoints', name), path.join(root, 'models', 'sam3', name));
    }
  }
  return candidates.find(p => (fs.statSync(p, { throwIfNoEntry: false })?.size ?? 0) > 50_000_000) ?? null;
}

function findSam3Runtime() {
  const desktop = path.join(os.homedir(), 'AppData', 'Local', 'Programs',
    '@comfyorgcomfyui-electron', 'resources', 'ComfyUI');
  for (const base of comfyLocations()) {
    const root = [path.join(base, 'ComfyUI'), base, desktop].find(p =>
      fs.existsSync(path.join(p, 'comfy_extras', 'nodes_sam3.py')));
    const python = [path.join(base, '.venv', 'Scripts', 'python.exe'),
      path.join(base, 'python_embeded', 'python.exe')].find(p => fs.existsSync(p));
    if (root && python) return { root, python };
  }
  return null;
}

function resolveWorkerScriptPath(): string {
  const candidates = [
    path.join(app.getAppPath(), 'native', 'smart_mask_worker.py'),
    path.join(process.resourcesPath || '', 'app.asar.unpacked', 'native', 'smart_mask_worker.py'),
    path.join(process.resourcesPath || '', 'native', 'smart_mask_worker.py'),
    path.join(process.cwd(), 'native', 'smart_mask_worker.py'),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return candidates[0];
}

async function resolvePythonBinary(): Promise<string | null> {
  const ngxPy = path.join(getDefaultNgxInstallDir(), 'bin', 'python-3.13.15-embed-amd64', 'python.exe');
  const candidates = [
    'python',
    'py',
    ...(fs.existsSync(ngxPy) ? [ngxPy] : []),
  ];
  for (const bin of candidates) {
    try {
      const { stdout } = await execFileAsync(bin, ['-c', 'import onnxruntime, PIL, numpy; print("OK")'], {
        timeout: 6000,
        windowsHide: true,
      });
      if (stdout.includes('OK')) return bin;
    } catch {
      // try next
    }
  }
  // Fallback: any python present
  for (const bin of candidates) {
    try {
      const { stdout } = await execFileAsync(bin, ['--version'], { timeout: 4000, windowsHide: true });
      if (stdout.toLowerCase().includes('python')) return bin;
    } catch {
      // ignore
    }
  }
  return null;
}

function isModelInstalled(spec: ModelDownloadSpec): { installed: boolean; modelPath?: string } {
  const root = getSmartMaskModelsRoot();
  if (spec.id === 'sam3_text') {
    const existing = findExistingSam3Checkpoint();
    return existing ? { installed: true, modelPath: existing } : { installed: false };
  }
  const allPresent = spec.files.every((f) => {
    const full = path.join(root, f.relPath);
    return fs.existsSync(full) && fs.statSync(full).size > 10_000;
  });
  return {
    installed: allPresent,
    modelPath: allPresent ? path.join(root, spec.files[0].relPath) : undefined,
  };
}

export async function getSmartMaskCapabilities(): Promise<SmartMaskCapabilities> {
  const py = await resolvePythonBinary();
  let onnxRuntimeAvailable = false;
  let directMlAvailable = false;
  let cudaAvailable = false;

  if (py) {
    try {
      const worker = resolveWorkerScriptPath();
      const { stdout } = await execFileAsync(py, [worker, '--mode', 'probe'], {
        timeout: 8000,
        windowsHide: true,
      });
      const parsed = JSON.parse(stdout.trim());
      onnxRuntimeAvailable = Boolean(parsed.onnxRuntimeAvailable);
      directMlAvailable = Boolean(parsed.directMlAvailable);
      cudaAvailable = Boolean(parsed.cudaAvailable);
    } catch {
      // ignore probe failure
    }
  }

  const deviceLabel = directMlAvailable
    ? 'ONNX DirectML (GPU)'
    : cudaAvailable
      ? 'ONNX CUDA (GPU)'
      : onnxRuntimeAvailable
        ? 'ONNX CPU'
        : 'Import Matte Ready';

  const models: SmartMaskModelStatus[] = MODEL_CATALOG.map((spec) => {
    const st = isModelInstalled(spec);
    return {
      id: spec.id,
      label: spec.label,
      description: spec.description,
      installed: st.installed,
      sizeMb: spec.sizeMb,
      license: spec.license,
      modelPath: st.modelPath,
      supportsPoints: spec.supportsPoints,
      supportsTextPrompt: spec.supportsTextPrompt,
      autoCutout: spec.autoCutout,
    };
  });

  return {
    pythonAvailable: Boolean(py),
    pythonPath: py || undefined,
    onnxRuntimeAvailable,
    directMlAvailable,
    cudaAvailable,
    deviceLabel,
    models,
  };
}

export function cancelSmartMask(): void {
  if (activeDownloadAbort) {
    try {
      activeDownloadAbort.abort();
    } catch {
      // ignore
    }
    activeDownloadAbort = null;
  }
  if (activeMaskProc && !activeMaskProc.killed) {
    try {
      activeMaskProc.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
  activeMaskProc = null;
}

export async function downloadSmartMaskModel(
  engine: SmartMaskEngineId,
  onProgress?: (ev: SmartMaskProgressEvent) => void
): Promise<{ ok: boolean; error?: string; modelPath?: string }> {
  const spec = MODEL_CATALOG.find((m) => m.id === engine);
  if (!spec) return { ok: false, error: `Unknown Smart Mask engine: ${engine}` };

  const already = isModelInstalled(spec);
  if (already.installed) {
    return { ok: true, modelPath: already.modelPath };
  }

  const root = getSmartMaskModelsRoot();
  const ac = new AbortController();
  activeDownloadAbort = ac;

  try {
    let fileIdx = 0;
    for (const f of spec.files) {
      fileIdx++;
      const dest = path.join(root, f.relPath);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (fs.existsSync(dest) && fs.statSync(dest).size > 10_000) continue;

      onProgress?.({
        phase: 'downloading',
        percent: Math.round(((fileIdx - 1) / spec.files.length) * 100),
        message: `Downloading ${spec.label} (${fileIdx}/${spec.files.length})…`,
        engine,
      });

      const resp = await fetch(f.url, {
        signal: ac.signal,
        headers: { 'User-Agent': 'ShutDaCut/0.9' },
      });
      if (!resp.ok || !resp.body) {
        return { ok: false, error: `Download failed (${resp.status}) for ${path.basename(f.relPath)}` };
      }
      const total = Number(resp.headers.get('content-length') || 0);
      const tmpDest = `${dest}.tmp`;
      const ws = fs.createWriteStream(tmpDest);
      const reader = resp.body.getReader();
      let received = 0;
      let lastReport = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        ws.write(Buffer.from(value));
        received += value.byteLength;
        const now = Date.now();
        if (now - lastReport > 220) {
          lastReport = now;
          const fileFrac = total > 0 ? received / total : 0.5;
          const pct = Math.round((((fileIdx - 1) + fileFrac) / spec.files.length) * 100);
          const mb = (received / (1024 * 1024)).toFixed(1);
          const totMb = total > 0 ? `/${(total / (1024 * 1024)).toFixed(0)} MB` : ' MB';
          onProgress?.({
            phase: 'downloading',
            percent: pct,
            message: `Downloading ${spec.label} (${mb}${totMb})…`,
            engine,
          });
        }
      }
      await new Promise<void>((resolve, reject) => {
        ws.on('finish', resolve);
        ws.on('error', reject);
        ws.end();
      });
      fs.renameSync(tmpDest, dest);
    }

    onProgress?.({ phase: 'done', percent: 100, message: `${spec.label} ready`, engine });
    return { ok: true, modelPath: path.join(root, spec.files[0].relPath) };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg.includes('abort') ? 'Download cancelled' : msg };
  } finally {
    if (activeDownloadAbort === ac) activeDownloadAbort = null;
  }
}

function runWorkerJson<T>(
  pyBin: string,
  args: string[],
  engine: SmartMaskEngineId,
  onProgress?: (ev: SmartMaskProgressEvent) => void
): Promise<T> {
  return new Promise((resolve, reject) => {
    const proc = spawn(pyBin, args, { windowsHide: true });
    activeMaskProc = proc;
    let stdout = '';
    let stderrBuf = '';

    proc.stdout?.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    proc.stderr?.on('data', (chunk) => {
      stderrBuf += chunk.toString();
      const lines = stderrBuf.split(/\r?\n/);
      stderrBuf = lines.pop() || '';
      for (const line of lines) {
        if (line.startsWith('PROGRESS|')) {
          const parts = line.split('|');
          const phase = (parts[1] || 'tracking') as SmartMaskProgressEvent['phase'];
          const percent = Number(parts[2] || 0);
          const message = parts.slice(3).join('|') || 'Processing…';
          onProgress?.({ phase, percent, message, engine });
        }
      }
    });
    proc.on('error', (err) => {
      if (activeMaskProc === proc) activeMaskProc = null;
      reject(err);
    });
    proc.on('close', (code) => {
      if (activeMaskProc === proc) activeMaskProc = null;
      const trimmed = stdout.trim();
      const lastLine = trimmed.split(/\r?\n/).pop() || '';
      try {
        resolve(JSON.parse(lastLine) as T);
      } catch {
        reject(new Error(trimmed || stderrBuf || `Smart Mask worker exited with code ${code}`));
      }
    });
  });
}

export async function previewSmartMaskFrame(
  req: SmartMaskPreviewRequest
): Promise<SmartMaskPreviewResult> {
  const py = await resolvePythonBinary();
  if (!py) return { ok: false, error: 'Python + onnxruntime not found. Install onnxruntime-directml or import an external matte.' };

  const spec = MODEL_CATALOG.find((m) => m.id === req.engine);
  if (spec && !isModelInstalled(spec).installed) {
    return { ok: false, error: `${spec.label} is not downloaded yet. Click Download first.` };
  }

  const worker = resolveWorkerScriptPath();
  const args = [
    worker,
    '--mode', 'preview',
    '--engine', req.engine,
    '--model-dir', getSmartMaskModelsRoot(),
    '--ffmpeg', resolveFfmpegPath(),
    '--ffprobe', resolveFfprobePath(),
    '--video', req.filePath,
    '--time-sec', String(Math.max(0, req.timeSec || 0)),
    '--points-json', JSON.stringify(req.points || []),
    '--prompt', req.prompt || '',
  ];
  try {
    return await runWorkerJson<SmartMaskPreviewResult>(py, args, req.engine);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function trackSmartMaskClip(
  req: SmartMaskTrackRequest,
  _ref?: ProjectRef,
  onProgress?: (ev: SmartMaskProgressEvent) => void
): Promise<SmartMaskTrackResult> {
  const sam3 = req.engine === 'sam3_text' ? findSam3Runtime() : null;
  if (req.engine === 'sam3_text') {
    if (!req.prompt?.trim()) return { ok: false, error: 'Enter a subject to track.' };
    if (!sam3) return { ok: false, error: 'Text tracking needs a local ComfyUI runtime with SAM 3.1 support. Set COMFYUI_HOME to your installation folder.' };
  }
  const py = sam3?.python ?? await resolvePythonBinary();
  if (!py) return { ok: false, error: 'Install Python with onnxruntime-directml, numpy and Pillow.' };

  const spec = MODEL_CATALOG.find((m) => m.id === req.engine);
  if (spec && !isModelInstalled(spec).installed) {
    const dl = await downloadSmartMaskModel(req.engine, onProgress);
    if (!dl.ok) return { ok: false, error: dl.error || 'Model download failed' };
  }

  const ws = getWorkspaceInfo();
  const mattesDir = path.join(ws.rootDir, 'Mattes');
  fs.mkdirSync(mattesDir, { recursive: true });
  const stem = path.parse(req.filePath).name.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 36) || 'clip';
  const outPath = path.join(mattesDir, `${stem}_${req.engine}_${Date.now().toString(36)}.mp4`);

  const worker = resolveWorkerScriptPath();
  const args = [
    '-B', worker,
    '--mode', 'track',
    ...(sam3 ? ['--comfy-root', sam3.root, '--checkpoint', findExistingSam3Checkpoint() || ''] : []),
    '--anchor-sec', String(req.anchorSec ?? 0),
    ...(req.speedCurve && req.speedCurve !== 'none'
      ? ['--time-expr', buildSpeedCurveFfmpegSetpts(req.speedCurve, req.durationSec,
        req.speed || 1, 0, req.curveWindow, req.speedCurvePoints)] : []),
    '--engine', req.engine,
    '--model-dir', getSmartMaskModelsRoot(),
    '--ffmpeg', resolveFfmpegPath(),
    '--ffprobe', resolveFfprobePath(),
    '--video', req.filePath,
    '--source-start-sec', String(Math.max(0, req.sourceStartSec || 0)),
    '--duration-sec', String(Math.max(0.035, req.durationSec || 3)),
    '--speed', String(req.speed || 1),
    '--fps', String(req.fps || 30),
    '--track-fps', String(req.trackFps || 12),
    '--work-size', String(req.workSize || 512),
    '--feather-px', String(req.featherPx ?? 1.2),
    '--points-json', JSON.stringify(req.points || []),
    '--prompt', req.prompt || '',
    '--output', outPath,
  ];

  try {
    const res = await runWorkerJson<SmartMaskTrackResult>(py, args, req.engine, onProgress);
    if (res.ok && res.mattePath) {
      res.matteMediaUrl = `sdc-media://local/?path=${encodeURIComponent(res.mattePath)}`;
    }
    return res;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
