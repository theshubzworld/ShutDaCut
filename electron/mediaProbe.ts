import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  ExtractMediaFramesRequest,
  ExtractMediaFramesResult,
  MediaAsset,
  MediaKind,
  SilenceRange,
  SystemCapabilities,
} from '../shared/types';

const execFileAsync = promisify(execFile);

let cachedPreferredFfmpeg: string | null = null;

function resolveBundledFfmpegPath(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const staticPath = require('ffmpeg-static');
    if (typeof staticPath === 'string') {
      const unpacked = staticPath.replace(/app\.asar([/\\])/, 'app.asar.unpacked$1');
      if (fs.existsSync(unpacked)) return unpacked;
      if (fs.existsSync(staticPath)) return staticPath;
    }
  } catch {
    // fallback below
  }
  const winDefault = 'C:\\ffmpeg\\bin\\ffmpeg.exe';
  if (fs.existsSync(winDefault)) return winDefault;
  return 'ffmpeg';
}

export function resolveFfmpegPath(): string {
  if (process.env.SHUTDACUT_FFMPEG_PATH && fs.existsSync(process.env.SHUTDACUT_FFMPEG_PATH)) {
    return process.env.SHUTDACUT_FFMPEG_PATH;
  }
  if (cachedPreferredFfmpeg && fs.existsSync(cachedPreferredFfmpeg)) {
    return cachedPreferredFfmpeg;
  }
  return resolveBundledFfmpegPath();
}

export function resolveFfprobePath(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const staticMod = require('ffprobe-static');
    const staticPath = typeof staticMod === 'string' ? staticMod : staticMod?.path;
    if (typeof staticPath === 'string') {
      const unpacked = staticPath.replace(/app\.asar([/\\])/, 'app.asar.unpacked$1');
      if (fs.existsSync(unpacked)) return unpacked;
      if (fs.existsSync(staticPath)) return staticPath;
    }
  } catch {
    // fallback below
  }
  const winDefault = 'C:\\ffmpeg\\bin\\ffprobe.exe';
  if (fs.existsSync(winDefault)) return winDefault;
  return 'ffprobe';
}

/**
 * Uses query parameter (?path=...) so Windows drive letters (D:\...), spaces,
 * hashes, and backslashes are never mangled by Chromium's standard URL parser.
 */
export function buildMediaUrl(filePath: string): string {
  return `sdc-media://local/?path=${encodeURIComponent(path.resolve(filePath))}`;
}

let cachedCaps: SystemCapabilities | null = null;

async function probeVulkanLibplacebo(ffmpegBin: string): Promise<boolean> {
  try {
    await execFileAsync(
      ffmpegBin,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-init_hw_device',
        'vulkan=vk:0',
        '-filter_hw_device',
        'vk',
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=64x64:d=0.05',
        '-frames:v',
        '1',
        '-vf',
        'format=nv12,hwupload,libplacebo=format=nv12,hwdownload,format=nv12',
        '-f',
        'null',
        '-',
      ],
      { timeout: 6000 }
    );
    return true;
  } catch {
    return false;
  }
}

export async function detectCapabilities(): Promise<SystemCapabilities> {
  if (cachedCaps) return cachedCaps;
  let ffmpeg = resolveFfmpegPath();
  const ffprobe = resolveFfprobePath();
  let ffmpegAvailable = false;
  let ffprobeAvailable = false;
  let nvencAvailable = false;
  let libplaceboVulkanAvailable = false;

  // Prefer a full Vulkan+libplacebo FFmpeg build (e.g. C:\ffmpeg\bin\ffmpeg.exe) when installed & verified!
  const vulkanCandidates = Array.from(
    new Set(
      [
        process.env.SHUTDACUT_FFMPEG_PATH,
        'C:\\ffmpeg\\bin\\ffmpeg.exe',
        ffmpeg,
      ].filter((p): p is string => Boolean(p && (p === 'ffmpeg' || fs.existsSync(p))))
    )
  );
  for (const cand of vulkanCandidates) {
    if (await probeVulkanLibplacebo(cand)) {
      cachedPreferredFfmpeg = cand;
      ffmpeg = cand;
      ffmpegAvailable = true;
      libplaceboVulkanAvailable = true;
      break;
    }
  }

  if (!ffmpegAvailable) {
    try {
      await execFileAsync(ffmpeg, ['-version'], { timeout: 5000 });
      ffmpegAvailable = true;
    } catch {
      ffmpegAvailable = false;
    }
  }

  try {
    await execFileAsync(ffprobe, ['-version'], { timeout: 5000 });
    ffprobeAvailable = true;
  } catch {
    ffprobeAvailable = false;
  }

  if (ffmpegAvailable) {
    try {
      await execFileAsync(
        ffmpeg,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-f',
          'lavfi',
          '-i',
          'color=c=black:s=256x256:d=0.1',
          '-frames:v',
          '1',
          '-c:v',
          'h264_nvenc',
          '-f',
          'null',
          '-',
        ],
        { timeout: 6000 }
      );
      nvencAvailable = true;
    } catch {
      nvencAvailable = false;
    }
  }

  let gpuName: string | undefined;
  let gpuVramMb: number | undefined;

  if (nvencAvailable) {
    try {
      const { stdout } = await execFileAsync(
        'nvidia-smi',
        ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
        { timeout: 3000 }
      );
      const firstLine = stdout.trim().split(/\r?\n/)[0] || '';
      const parts = firstLine.split(',').map((s) => s.trim());
      if (parts[0]) gpuName = parts[0];
      const vram = parseInt(parts[1] || '', 10);
      if (Number.isFinite(vram) && vram > 0) gpuVramMb = vram;
    } catch {
      // nvidia-smi optional
    }
  }

  cachedCaps = {
    ffmpegAvailable,
    ffprobeAvailable,
    nvencAvailable,
    libplaceboVulkanAvailable,
    gpuName,
    gpuVramMb,
    encoderLabel: nvencAvailable
      ? libplaceboVulkanAvailable
        ? 'NVIDIA NVENC + Vulkan GPU'
        : 'NVIDIA NVENC (GPU)'
      : libplaceboVulkanAvailable
        ? 'Vulkan GPU + x264'
        : 'x264 (CPU)',
  };
  return cachedCaps;
}

function parseFrameRate(raw?: string): number {
  if (!raw) return 30;
  if (raw.includes('/')) {
    const [num, den] = raw.split('/').map(Number);
    if (num > 0 && den > 0) return Math.round((num / den) * 100) / 100;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 30;
}

function inferKind(filePath: string, hasVideo: boolean, hasAudio: boolean): MediaKind {
  const ext = path.extname(filePath).toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.avif'].includes(ext)) return 'image';
  if (['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac'].includes(ext)) return 'audio';
  if (hasVideo) return 'video';
  if (hasAudio) return 'audio';
  return 'video';
}

/**
 * Checks whether stock Electron Chromium can reliably decode this video file natively.
 * HEVC/H.265, 10-bit pixel formats, ProRes, MKV/AVI, or >2.5K high-res clips
 * get an automatic lightweight 720p H.264 yuv420p preview proxy so scrubbing is instant.
 */
function needsPreviewProxy(
  filePath: string,
  codec: string,
  pixFmt: string,
  width: number,
  height: number,
  fps = 30,
  autoProxy4k = true
): boolean {
  const ext = path.extname(filePath).toLowerCase();
  const c = codec.toLowerCase();
  const pf = pixFmt.toLowerCase();

  if (!['.mp4', '.webm', '.m4v'].includes(ext)) return true;
  // Never proxy VP8/VP9 .webm assets — Chromium decodes them natively AND proxying to H.264 strips alpha transparency!
  if (ext === '.webm' && ['vp8', 'vp9'].includes(c)) return false;
  if (!['h264', 'vp8', 'vp9', 'av1'].includes(c)) return true;
  if (pf && !['yuv420p', 'yuvj420p', 'nv12', 'yuva420p'].includes(pf)) return true;
  if (autoProxy4k && (Math.max(width, height) >= 2560 || fps >= 90)) return true;
  return false;
}

const activeProxyPromises = new Map<string, Promise<{ previewUrl: string; proxyPath: string }>>();

/** Process-wide async semaphore so bulk imports (e.g. 400+ wedding clips) never flood FFmpeg/RAM/NVENC. */
function createSemaphore(maxConcurrent: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= maxConcurrent) {
      await new Promise<void>((resolve) => queue.push(resolve));
    } else {
      active += 1;
    }
    try {
      return await fn();
    } finally {
      const next = queue.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

const probeSemaphore = createSemaphore(3);
const proxySemaphore = createSemaphore(1);

async function hasSparsePreviewKeyframes(filePath: string, startSec: number): Promise<boolean> {
  const { stdout } = await probeSemaphore(() => execFileAsync(
    resolveFfprobePath(),
    [
      '-v', 'error', '-select_streams', 'v:0', '-read_intervals', `${startSec}%+8`,
      '-show_streams', '-show_packets', '-show_entries',
      'stream=codec_name,color_transfer:packet=pts_time,flags', '-of', 'json', filePath,
    ],
    { timeout: 10_000 }
  ));
  const { streams = [], packets = [] } = JSON.parse(stdout) as {
    streams?: Array<{ codec_name?: string; color_transfer?: string }>;
    packets?: Array<{ pts_time?: string; flags?: string }>;
  };
  const stream = streams[0];
  if (stream?.codec_name !== 'h264' || ['smpte2084', 'arib-std-b67'].includes(stream.color_transfer ?? '')) {
    return false;
  }
  const samples = packets
    .map((packet) => ({ time: Number(packet.pts_time), key: packet.flags?.startsWith('K') }))
    .filter((packet) => Number.isFinite(packet.time))
    .sort((a, b) => a.time - b.time);
  if (samples.length === 0) return false;

  let lastKeyTime = samples[0].time;
  for (const packet of samples) {
    if (packet.time - lastKeyTime > 2) return true;
    if (packet.key) lastKeyTime = packet.time;
  }
  return false;
}

export async function prepareTimelinePreviewProxy(filePath: string, sourceStartMs: number) {
  const resolved = path.resolve(filePath);
  const sourceSec = Number.isFinite(sourceStartMs) ? Math.max(0, sourceStartMs / 1000) : 0;
  if (!['.mp4', '.m4v'].includes(path.extname(resolved).toLowerCase())) return null;
  if (
    await hasSparsePreviewKeyframes(resolved, 0) ||
    (sourceSec >= 6 && await hasSparsePreviewKeyframes(resolved, sourceSec))
  ) {
    return createPreviewProxy(resolved);
  }
  return null;
}

export async function createPreviewProxy(
  filePath: string,
  options?: { isHdr?: boolean; colorTransfer?: string }
): Promise<{ previewUrl: string; proxyPath: string }> {
  const resolved = path.resolve(filePath);
  // Never transcode .webm files into opaque H.264 .mp4 proxies — preserves alpha transparency on stickers!
  if (path.extname(resolved).toLowerCase() === '.webm') {
    return { previewUrl: buildMediaUrl(resolved), proxyPath: resolved };
  }
  const transfer = options?.isHdr ? options.colorTransfer || 'smpte2084' : 'sdr';
  const jobKey = `${resolved}|${transfer}`;
  const existing = activeProxyPromises.get(jobKey);
  if (existing) return existing;

  const task = proxySemaphore(async () => {
    const stat = fs.statSync(resolved);
    const hash = crypto
      .createHash('sha1')
      .update(`short-gop-v1|${jobKey}|${stat.size}|${stat.mtimeMs}`)
      .digest('hex')
      .slice(0, 14);
    const proxyDir = path.join(os.tmpdir(), 'shutdacut-proxies');
    fs.mkdirSync(proxyDir, { recursive: true });
    const proxyPath = path.join(proxyDir, `proxy-${hash}.mp4`);

    if (fs.existsSync(proxyPath) && fs.statSync(proxyPath).size > 4096) {
      return { previewUrl: buildMediaUrl(proxyPath), proxyPath };
    }

    const ffmpeg = resolveFfmpegPath();
    const caps = await detectCapabilities();
    const tmpOut = `${proxyPath}.${crypto.randomUUID()}.tmp.mp4`;

    // Scale long edge to max 960px (even dims) and force Rec.709 SDR yuv420p + faststart for instant Chromium decode.
    // Automatically tone-maps HDR10 (PQ/smpte2084) / HLG (arib-std-b67) / Dolby Vision clips via zscale + Hable tonemap!
    const tin = options?.colorTransfer === 'arib-std-b67' ? 'arib-std-b67' : 'smpte2084';
    const hdrTonemapPrefix = options?.isHdr
      ? `zscale=tin=${tin}:pin=bt2020:min=bt2020nc:t=linear:npl=100:p=bt709:m=gbr,format=gbrpf32le,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,`
      : '';
    const scaleFilter =
      `${hdrTonemapPrefix}scale='if(gte(iw,ih),min(960,iw),-2)':'if(gte(iw,ih),-2,min(960,ih))',scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p`;

    const runTranscode = async (mode: 'cuda' | 'nvenc' | 'cpu') => {
      const effectiveMode = options?.isHdr && mode === 'cuda' ? 'nvenc' : mode;
      const inputArgs =
        effectiveMode === 'cuda'
          ? ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda', '-extra_hw_frames', '8', '-i', resolved]
          : effectiveMode === 'nvenc'
            ? ['-i', resolved]
            : ['-i', resolved];
      const vfArg =
        effectiveMode === 'cuda'
          ? "scale_cuda=w='if(gte(iw,ih),min(960,iw),-2)':h='if(gte(iw,ih),-2,min(960,ih))':force_divisible_by=2:interp_algo=bilinear"
          : scaleFilter;
      const videoArgs =
        effectiveMode === 'cuda' || effectiveMode === 'nvenc'
          ? ['-c:v', 'h264_nvenc', '-preset', 'p2', '-rc', 'vbr', '-cq', '25', '-b:v', '0', '-surfaces', '32']
          : ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '24'];

      await execFileAsync(
        ffmpeg,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          ...inputArgs,
          '-map',
          '0:v:0',
          '-map',
          '0:a:0?',
          '-vf',
          vfArg,
          ...videoArgs,
          '-g',
          '24',
          '-bf',
          '0',
          '-force_key_frames',
          'expr:gte(t,n_forced*1)',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-ar',
          '44100',
          '-movflags',
          '+faststart',
          tmpOut,
        ],
        { timeout: 120_000 }
      );
    };

    try {
      if (caps.nvencAvailable) {
        try {
          await runTranscode('cuda');
        } catch {
          try {
            await runTranscode('nvenc');
          } catch {
            await runTranscode('cpu');
          }
        }
      } else {
        await runTranscode('cpu');
      }

      fs.renameSync(tmpOut, proxyPath);
      return { previewUrl: buildMediaUrl(proxyPath), proxyPath };
    } catch (err) {
      fs.rmSync(tmpOut, { force: true });
      throw err;
    }
  }).finally(() => {
    activeProxyPromises.delete(jobKey);
  });

  activeProxyPromises.set(jobKey, task);
  return task;
}

async function extractThumbnailDataUrl(filePath: string, kind: MediaKind, durationSec: number): Promise<string | null> {
  if (kind === 'audio') return null;
  const ffmpeg = resolveFfmpegPath();
  if (kind === 'image') {
    try {
      const ext = path.extname(filePath).toLowerCase().replace('.', '') || 'png';
      const mime = ext === 'jpg' ? 'jpeg' : ext;
      const buf = fs.readFileSync(filePath);
      if (buf.length < 3_500_000) {
        return `data:image/${mime};base64,${buf.toString('base64')}`;
      }
    } catch {
      // fall through
    }
  }

  const seekSec = kind === 'video' ? Math.min(Math.max(0.25, durationSec * 0.15), Math.max(0, durationSec - 0.1)) : 0;
  return await new Promise<string | null>((resolve) => {
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      ...(kind === 'video' ? ['-ss', seekSec.toFixed(2)] : []),
      '-i',
      filePath,
      '-frames:v',
      '1',
      '-vf',
      'scale=320:-2:flags=lanczos',
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      '-q:v',
      '5',
      'pipe:1',
    ];
    const proc = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    proc.stdout.on('data', (c: Buffer) => chunks.push(c));
    proc.on('error', () => resolve(null));
    proc.on('close', (code) => {
      if (code === 0 && chunks.length > 0) {
        const buf = Buffer.concat(chunks);
        resolve(`data:image/jpeg;base64,${buf.toString('base64')}`);
      } else {
        resolve(null);
      }
    });
  });
}

async function extractFilmstripDataUrls(
  filePath: string,
  kind: MediaKind,
  durationSec: number,
  count = 16
): Promise<string[]> {
  if (kind !== 'video') return [];
  const ffmpeg = resolveFfmpegPath();
  const safeDur = Math.max(0.5, durationSec);
  const fpsExpr = (count / safeDur).toFixed(4);
  const tmpDir = path.join(os.tmpdir(), `sdc-strip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  try {
    await execFileAsync(
      ffmpeg,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        filePath,
        '-vf',
        `fps=${fpsExpr},scale=160:-2:flags=fast_bilinear`,
        '-frames:v',
        String(count),
        '-q:v',
        '7',
        path.join(tmpDir, 'f_%02d.jpg'),
      ],
      { timeout: 15000 }
    );
    const files = fs
      .readdirSync(tmpDir)
      .filter((f) => f.endsWith('.jpg'))
      .sort();
    return files.map((f) => `data:image/jpeg;base64,${fs.readFileSync(path.join(tmpDir, f)).toString('base64')}`);
  } catch {
    return [];
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function extractWaveformPeaks(filePath: string, buckets = 160): Promise<number[]> {
  const ffmpeg = resolveFfmpegPath();
  return await new Promise<number[]>((resolve) => {
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      filePath,
      '-ac',
      '1',
      '-ar',
      '4000',
      '-f',
      's16le',
      'pipe:1',
    ];
    const proc = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    proc.stdout.on('data', (c: Buffer) => chunks.push(c));
    proc.on('error', () => resolve([]));
    proc.on('close', (code) => {
      if (code !== 0 || chunks.length === 0) {
        resolve([]);
        return;
      }
      const pcm = Buffer.concat(chunks);
      const totalSamples = Math.floor(pcm.length / 2);
      if (totalSamples < 4) {
        resolve([]);
        return;
      }
      const step = Math.max(1, Math.floor(totalSamples / buckets));
      const peaks: number[] = [];
      let maxPeak = 0.01;
      for (let b = 0; b < buckets; b++) {
        const start = b * step;
        const end = Math.min(totalSamples, start + step);
        let peak = 0;
        for (let i = start; i < end; i++) {
          const val = Math.abs(pcm.readInt16LE(i * 2)) / 32768;
          if (val > peak) peak = val;
        }
        if (peak > maxPeak) maxPeak = peak;
        peaks.push(peak);
      }
      resolve(peaks.map((p) => Math.min(1, Math.round((p / maxPeak) * 100) / 100)));
    });
  });
}

/**
 * Fast, low-RAM silence detection using bundled FFmpeg silencedetect filter.
 * Handles multi-GB 4K / HEVC / MKV / MOV files cleanly without decoding into renderer memory.
 */
export async function detectSilenceWithFfmpeg(
  filePath: string,
  options: { thresholdDb: number; minSilenceMs: number; paddingMs?: number }
): Promise<{ ranges: SilenceRange[]; totalSilentMs: number }> {
  const resolved = path.resolve(filePath);
  const ffmpeg = resolveFfmpegPath();
  const thresholdDb = options.thresholdDb ?? -35;
  const minDurSec = Math.max(0.15, (options.minSilenceMs ?? 550) / 1000);
  const paddingMs = options.paddingMs ?? 110;

  return await new Promise((resolve, reject) => {
    const args = [
      '-hide_banner',
      '-i',
      resolved,
      '-af',
      `silencedetect=noise=${thresholdDb}dB:d=${minDurSec.toFixed(3)}`,
      '-vn',
      '-f',
      'null',
      '-',
    ];
    const proc = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (c: Buffer) => {
      stderr += c.toString();
    });
    proc.on('error', reject);
    proc.on('close', () => {
      const ranges: SilenceRange[] = [];
      let curStartMs: number | null = null;
      const lines = stderr.split(/\r?\n/);
      for (const line of lines) {
        const startMatch = line.match(/silence_start:\s*(-?[\d.]+)/);
        if (startMatch) {
          curStartMs = Math.max(0, Math.round(Number(startMatch[1]) * 1000));
          continue;
        }
        const endMatch = line.match(/silence_end:\s*([\d.]+)/);
        if (endMatch && curStartMs !== null) {
          const endMs = Math.round(Number(endMatch[1]) * 1000);
          const paddedStart = curStartMs + paddingMs;
          const paddedEnd = endMs - paddingMs;
          if (paddedEnd - paddedStart >= 180) {
            ranges.push({ startMs: paddedStart, endMs: paddedEnd });
          }
          curStartMs = null;
        }
      }
      const totalSilentMs = ranges.reduce((acc, r) => acc + (r.endMs - r.startMs), 0);
      resolve({ ranges, totalSilentMs });
    });
  });
}

export async function probeMediaFile(
  filePath: string,
  options?: { lightweight?: boolean; autoProxy4k?: boolean }
): Promise<MediaAsset> {
  return probeSemaphore(async () => {
    const resolved = path.resolve(filePath);
    const stat = fs.statSync(resolved);
    const ffprobe = resolveFfprobePath();
    const lightweight = Boolean(options?.lightweight);

    let parsed: {
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        pix_fmt?: string;
        color_transfer?: string;
        color_primaries?: string;
        width?: number;
        height?: number;
        avg_frame_rate?: string;
        r_frame_rate?: string;
        duration?: string;
      }>;
      format?: { duration?: string };
    } = {};

    try {
      const { stdout } = await execFileAsync(
        ffprobe,
        ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', resolved],
        { timeout: 10000 }
      );
      parsed = JSON.parse(stdout);
    } catch {
      parsed = {};
    }

    const streams = parsed.streams ?? [];
    const vStream = streams.find((s) => s.codec_type === 'video');
    const aStream = streams.find((s) => s.codec_type === 'audio');
    const kind = inferKind(resolved, Boolean(vStream), Boolean(aStream));

    const rawDur =
      Number(parsed.format?.duration) ||
      Number(vStream?.duration) ||
      Number(aStream?.duration) ||
      (kind === 'image' ? 4 : 5);
    const durationMs = kind === 'image' ? 4000 : Math.max(500, Math.round(rawDur * 1000));
    const width = vStream?.width ?? (kind === 'image' ? 1080 : 0);
    const height = vStream?.height ?? (kind === 'image' ? 1920 : 0);
    const codec = vStream?.codec_name || aStream?.codec_name || path.extname(resolved).replace('.', '');
    const pixFmt = vStream?.pix_fmt || '';
    const colorTransfer = (vStream?.color_transfer || '').toLowerCase();
    const colorPrimaries = (vStream?.color_primaries || '').toLowerCase();
    const isHdr =
      kind === 'video' &&
      (colorTransfer === 'smpte2084' ||
        colorTransfer === 'arib-std-b67' ||
        (colorPrimaries === 'bt2020' && colorTransfer !== 'bt709'));

    const fps = parseFrameRate(vStream?.avg_frame_rate || vStream?.r_frame_rate);
    const autoProxy4k = options?.autoProxy4k !== false;

    // In lightweight bulk-import mode (>12 files), extract only 1 fast thumbnail and defer
    // filmstrips, waveforms & preview proxies until a clip is actually placed on the timeline.
    const shouldProxy =
      !lightweight &&
      kind === 'video' &&
      (isHdr || needsPreviewProxy(resolved, codec, pixFmt, width, height, fps, autoProxy4k));

    const [thumbnailDataUrl, filmstripDataUrls, waveformPeaks, proxyResult] = await Promise.all([
      extractThumbnailDataUrl(resolved, kind, durationMs / 1000),
      lightweight ? Promise.resolve([]) : extractFilmstripDataUrls(resolved, kind, durationMs / 1000, 6),
      lightweight || !aStream ? Promise.resolve([]) : extractWaveformPeaks(resolved, 160),
      shouldProxy ? createPreviewProxy(resolved, { isHdr, colorTransfer }).catch(() => null) : Promise.resolve(null),
    ]);

    const mediaUrl = buildMediaUrl(resolved);

    return {
      id: `asset-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: path.basename(resolved),
      filePath: resolved,
      mediaUrl,
      previewUrl: proxyResult?.previewUrl || mediaUrl,
      isProxied: Boolean(proxyResult),
      kind,
      durationMs,
      width,
      height,
      fps: parseFrameRate(vStream?.avg_frame_rate || vStream?.r_frame_rate),
      hasAudio: Boolean(aStream),
      codec,
      pixFmt,
      isHdr,
      colorTransfer: colorTransfer || undefined,
      sizeBytes: stat.size,
      thumbnailDataUrl: thumbnailDataUrl || filmstripDataUrls[0] || null,
      filmstripDataUrls: filmstripDataUrls.length > 0 ? filmstripDataUrls : thumbnailDataUrl ? [thumbnailDataUrl] : [],
      waveformPeaks,
    };
  });
}

export async function generateSampleMediaFiles(): Promise<MediaAsset[]> {
  const ffmpeg = resolveFfmpegPath();
  const sampleDir = path.join(os.tmpdir(), 'shutdacut-samples');
  fs.mkdirSync(sampleDir, { recursive: true });

  const mainVideoPath = path.join(sampleDir, 'ShutDaCut-Creator-Hook-Demo.mp4');
  const brollVideoPath = path.join(sampleDir, 'ShutDaCut-Broll-Glow-Demo.mp4');
  const musicPath = path.join(sampleDir, 'ShutDaCut-LoFi-Pulse.wav');

  if (!fs.existsSync(mainVideoPath)) {
    await execFileAsync(
      ffmpeg,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=720x1280:rate=30:duration=9,hue=h=t*28:s=1.15',
        '-f',
        'lavfi',
        '-i',
        "aevalsrc='(sin(2*PI*240*t)+0.5*sin(2*PI*480*t))*0.28*(lt(mod(t,3.0),1.75))':s=44100:d=9",
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-shortest',
        '-movflags',
        '+faststart',
        mainVideoPath,
      ],
      { timeout: 25000 }
    );
  }

  if (!fs.existsSync(brollVideoPath)) {
    await execFileAsync(
      ffmpeg,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'mandelbrot=size=720x1280:rate=30:maxiter=60',
        '-t',
        '4',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        brollVideoPath,
      ],
      { timeout: 25000 }
    );
  }

  if (!fs.existsSync(musicPath)) {
    await execFileAsync(
      ffmpeg,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        "aevalsrc='0.14*sin(2*PI*110*t)*exp(-4*mod(t,0.5))+0.08*sin(2*PI*330*t)':s=44100:d=10",
        '-c:a',
        'pcm_s16le',
        musicPath,
      ],
      { timeout: 15000 }
    );
  }

  return await Promise.all([
    probeMediaFile(mainVideoPath),
    probeMediaFile(brollVideoPath),
    probeMediaFile(musicPath),
  ]);
}

/**
 * Extracts a full-resolution PNG still frame from a video at an exact source timestamp
 * for Premiere-style Freeze Frame insertion on the timeline.
 */
export async function extractFreezeFrame(
  filePath: string,
  timeSec: number,
  destDir?: string
): Promise<MediaAsset> {
  const ffmpeg = resolveFfmpegPath();
  const freezeDir = destDir || path.join(os.tmpdir(), 'shutdacut-freezes');
  fs.mkdirSync(freezeDir, { recursive: true });
  const base = path.basename(filePath, path.extname(filePath)).replace(/[^a-zA-Z0-9-_]/g, '').slice(0, 24) || 'Frame';
  const tsTag = Math.max(0, timeSec).toFixed(2).replace('.', '_');
  const outPng = path.join(freezeDir, `${base}_freeze_${tsTag}_${Date.now().toString(36)}.png`);

  await execFileAsync(
    ffmpeg,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-ss',
      Math.max(0, timeSec).toFixed(3),
      '-i',
      filePath,
      '-frames:v',
      '1',
      outPng,
    ],
    { timeout: 25000 }
  );

  if (!fs.existsSync(outPng)) {
    throw new Error('FFmpeg failed to extract freeze frame');
  }
  return await probeMediaFile(outPng);
}

function formatContactTimestamp(ms: number): string {
  const totalSec = Math.max(0, ms) / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec - mins * 60;
  return `${String(mins).padStart(2, '0')}:${secs < 10 ? '0' : ''}${secs.toFixed(1)}`;
}

async function detectSceneChangesMs(
  ffmpeg: string,
  filePath: string,
  startMs: number,
  endMs: number,
  threshold: number
): Promise<number[]> {
  const startSec = Math.max(0, startMs / 1000);
  const durSec = Math.max(0.5, (endMs - startMs) / 1000);
  const clampedThresh = Math.max(0.05, Math.min(0.95, threshold));

  return await new Promise<number[]>((resolve) => {
    const args = [
      '-hide_banner',
      '-ss',
      startSec.toFixed(3),
      '-t',
      durSec.toFixed(3),
      '-i',
      filePath,
      '-an',
      '-vf',
      `fps=6,scale=320:-2:flags=fast_bilinear,select='gt(scene,${clampedThresh.toFixed(3)})',showinfo`,
      '-f',
      'null',
      '-',
    ];
    const proc = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }, 30_000);
    proc.stderr.on('data', (c: Buffer) => {
      stderr += c.toString();
    });
    proc.on('error', () => {
      clearTimeout(timer);
      resolve([]);
    });
    proc.on('close', () => {
      clearTimeout(timer);
      const out: number[] = [];
      for (const line of stderr.split(/\r?\n/)) {
        const m = line.match(/pts_time:\s*([\d.]+)/);
        if (m) {
          const ts = Math.round(startMs + Number(m[1]) * 1000);
          if (out.length === 0 || ts - out[out.length - 1] >= 150) {
            out.push(ts);
          }
        }
      }
      resolve(out);
    });
  });
}

/**
 * Extracts labeled contact-sheet grids or individual frames + optional scene-change timestamps
 * from any local video/image file using bundled FFmpeg fast seeking.
 */
export async function extractMediaFrames(req: ExtractMediaFramesRequest): Promise<ExtractMediaFramesResult> {
  const resolved = path.resolve(req.filePath);
  if (!fs.existsSync(resolved)) {
    return {
      ok: false,
      filePath: resolved,
      durationMs: 0,
      width: 0,
      height: 0,
      fps: 0,
      frameTimestampsMs: [],
      error: `Media file not found: ${resolved}`,
    };
  }

  const ffmpeg = resolveFfmpegPath();
  const ffprobe = resolveFfprobePath();
  const ext = path.extname(resolved).toLowerCase();
  const isImage = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.avif'].includes(ext);

  let durationMs = isImage ? 4000 : 5000;
  let width = 0;
  let height = 0;
  let fps = 30;
  try {
    const { stdout } = await execFileAsync(
      ffprobe,
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', resolved],
      { timeout: 10_000 }
    );
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{
        codec_type?: string;
        width?: number;
        height?: number;
        avg_frame_rate?: string;
        r_frame_rate?: string;
        duration?: string;
      }>;
      format?: { duration?: string };
    };
    const vStream = (parsed.streams ?? []).find((s) => s.codec_type === 'video');
    width = vStream?.width ?? 0;
    height = vStream?.height ?? 0;
    fps = parseFrameRate(vStream?.avg_frame_rate || vStream?.r_frame_rate);
    const rawDur = Number(parsed.format?.duration) || Number(vStream?.duration) || (isImage ? 4 : 5);
    durationMs = isImage ? 4000 : Math.max(100, Math.round(rawDur * 1000));
  } catch {
    // Keep defaults if ffprobe fails
  }

  const mode = req.mode === 'frames' ? 'frames' : 'contact_sheet';
  const tileWidth = Math.max(160, Math.min(960, Math.round((req.tileWidth ?? (mode === 'frames' ? 640 : 420)) / 2) * 2));
  const burnTimestamps = req.burnTimestamps !== false;
  const maxSafeMs = Math.max(0, durationMs - 40);

  let timestampsMs: number[];
  if (isImage) {
    timestampsMs = [0];
  } else if (Array.isArray(req.timestampsMs) && req.timestampsMs.length > 0) {
    timestampsMs = req.timestampsMs
      .filter((t) => typeof t === 'number' && Number.isFinite(t))
      .slice(0, 16)
      .map((t) => Math.max(0, Math.min(maxSafeMs, Math.round(t))));
  } else {
    const count = Math.max(1, Math.min(20, Math.round(req.count ?? 6)));
    const startMs = Math.max(0, Math.min(maxSafeMs, Math.round(req.startMs ?? 0)));
    const endMs = Math.max(startMs, Math.min(maxSafeMs, Math.round(req.endMs ?? maxSafeMs)));
    if (count === 1 || endMs <= startMs) {
      timestampsMs = [Math.round((startMs + endMs) / 2)];
    } else {
      timestampsMs = [];
      for (let i = 0; i < count; i++) {
        const frac = (i + 0.5) / count;
        timestampsMs.push(Math.round(startMs + frac * (endMs - startMs)));
      }
    }
  }
  if (timestampsMs.length === 0) timestampsMs = [0];

  const tmpDir = path.join(os.tmpdir(), `sdc-inspect-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  fs.mkdirSync(tmpDir, { recursive: true });

  try {
    const frameFiles: Array<{ timeMs: number; outPath: string }> = [];
    const extractOne = async (tsMs: number, idx: number): Promise<{ timeMs: number; outPath: string } | null> => {
      const outPath = path.join(tmpDir, `frame_${String(idx).padStart(2, '0')}.jpg`);
      const label = formatContactTimestamp(tsMs).replace(/:/g, '\\:');
      const baseScale = `scale=${tileWidth}:-2:flags=lanczos,scale=trunc(iw/2)*2:trunc(ih/2)*2`;
      const withText = `${baseScale},drawbox=x=6:y=6:w=96:h=26:color=black@0.68:t=fill,drawtext=text='${label}':fontcolor=white:fontsize=16:x=12:y=11`;

      const run = async (vf: string) => {
        await execFileAsync(
          ffmpeg,
          [
            '-y',
            '-hide_banner',
            '-loglevel',
            'error',
            ...(isImage ? [] : ['-ss', (tsMs / 1000).toFixed(3)]),
            '-i',
            resolved,
            '-frames:v',
            '1',
            '-vf',
            vf,
            '-q:v',
            '4',
            outPath,
          ],
          { timeout: 15_000 }
        );
      };

      try {
        if (burnTimestamps && mode === 'contact_sheet') {
          try {
            await run(withText);
          } catch {
            // Fallback cleanly if FFmpeg build does not include drawtext/freetype
            await run(baseScale);
          }
        } else {
          await run(baseScale);
        }
        return fs.existsSync(outPath) ? { timeMs: tsMs, outPath } : null;
      } catch {
        return null;
      }
    };

    // Extract in bounded batches of 4 so 4K source files don't spike RAM
    for (let i = 0; i < timestampsMs.length; i += 4) {
      const batch = timestampsMs.slice(i, i + 4);
      const results = await Promise.all(batch.map((ts, offset) => extractOne(ts, i + offset)));
      for (const r of results) {
        if (r) frameFiles.push(r);
      }
    }

    if (frameFiles.length === 0) {
      return {
        ok: false,
        filePath: resolved,
        durationMs,
        width,
        height,
        fps,
        frameTimestampsMs: [],
        error: 'FFmpeg could not extract any frames from this media file.',
      };
    }

    let sceneChangeMs: number[] | undefined;
    if (req.detectScenes && !isImage) {
      const sStart = Math.max(0, Math.round(req.startMs ?? 0));
      const sEnd = Math.min(durationMs, Math.round(req.endMs ?? durationMs));
      sceneChangeMs = await detectSceneChangesMs(
        ffmpeg,
        resolved,
        sStart,
        Math.max(sStart + 500, sEnd),
        req.sceneThreshold ?? 0.28
      );
    }

    if (mode === 'frames') {
      const frames = frameFiles.map((f) => ({
        timeMs: f.timeMs,
        base64: fs.readFileSync(f.outPath).toString('base64'),
        mimeType: 'image/jpeg',
      }));
      return {
        ok: true,
        filePath: resolved,
        durationMs,
        width,
        height,
        fps,
        frameTimestampsMs: frameFiles.map((f) => f.timeMs),
        ...(sceneChangeMs ? { sceneChangeMs } : {}),
        frames,
      };
    }

    const n = frameFiles.length;
    const cols = Math.max(1, Math.min(n, Math.round(req.cols ?? (n <= 2 ? n : n <= 6 ? 3 : 4))));
    const rows = Math.ceil(n / cols);
    const sheetPath = path.join(tmpDir, 'sheet.jpg');

    if (n === 1) {
      fs.copyFileSync(frameFiles[0].outPath, sheetPath);
    } else {
      const inputArgs: string[] = [];
      for (const f of frameFiles) {
        inputArgs.push('-i', f.outPath);
      }
      const concatInputs = frameFiles.map((_, idx) => `[${idx}:v]`).join('');
      const filterComplex = `${concatInputs}concat=n=${n}:v=1:a=0,tile=${cols}x${rows}:padding=6:margin=6:color=0x111215[out]`;
      await execFileAsync(
        ffmpeg,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          ...inputArgs,
          '-filter_complex',
          filterComplex,
          '-map',
          '[out]',
          '-frames:v',
          '1',
          '-q:v',
          '4',
          sheetPath,
        ],
        { timeout: 20_000 }
      );
    }

    let savedPath: string | null = null;
    if (req.saveToDisk && req.saveDir) {
      fs.mkdirSync(req.saveDir, { recursive: true });
      const base = path.basename(resolved, path.extname(resolved)).replace(/[^a-zA-Z0-9-_]/g, '_').slice(0, 32);
      savedPath = path.join(req.saveDir, `${base}_sheet_${Date.now().toString(36)}.jpg`);
      fs.copyFileSync(sheetPath, savedPath);
    }

    const sheetBuf = fs.readFileSync(sheetPath);
    return {
      ok: true,
      filePath: resolved,
      durationMs,
      width,
      height,
      fps,
      frameTimestampsMs: frameFiles.map((f) => f.timeMs),
      ...(sceneChangeMs ? { sceneChangeMs } : {}),
      contactSheetBase64: sheetBuf.toString('base64'),
      contactSheetMimeType: 'image/jpeg',
      savedPath,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
