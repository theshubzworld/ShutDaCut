import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { StabilizeVideoRequest, StabilizeVideoResult } from '../shared/types';
import { detectCapabilities, probeMediaFile, resolveFfmpegPath } from './mediaProbe';
import { getWorkspaceInfo } from './workspace';

const execFileAsync = promisify(execFile);

/**
 * 2-Pass Hollywood Video Stabilization using FFmpeg's built-in libvidstab
 * (vidstabdetect -> vidstabtransform + subtle unsharp).
 * Saves output cleanly inside the user's ShutDaCut/Upscaled workspace folder.
 */
export async function stabilizeVideoClip(req: StabilizeVideoRequest, destination?:string): Promise<StabilizeVideoResult> {
  try {
    const srcPath = path.resolve(req.filePath);
    if (!fs.existsSync(srcPath)) {
      return { ok: false, error: 'Source video file not found' };
    }
    const ffmpeg = resolveFfmpegPath();
    const caps = await detectCapabilities();
    const smoothing = Math.max(4, Math.min(35, Math.round(req.smoothing ?? 12)));

    const outDir = destination ?? getWorkspaceInfo().upscaledDir;
    fs.mkdirSync(outDir, { recursive: true });
    const baseName = path.basename(srcPath, path.extname(srcPath)).replace(/[^a-zA-Z0-9-_]/g, '_');
    const stamp = Date.now().toString(36);
    const tmpDir = os.tmpdir();
    const trfFilename = `sdc-vidstab-${stamp}.trf`;
    const trfPath = path.join(tmpDir, trfFilename);
    const outPath = path.join(outDir, `${baseName}_stabilized_${stamp}.mp4`);

    try {
      // Pass 1: Analyze camera motion vectors (fileformat=1 ASCII avoids Windows CRLF binary corruption in libvidstab)
      await execFileAsync(
        ffmpeg,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          srcPath,
          '-vf',
          `vidstabdetect=shakiness=6:accuracy=12:fileformat=1:result=${trfFilename}`,
          '-f',
          'null',
          '-',
        ],
        { cwd: tmpDir, timeout: 180_000 }
      );

      // Pass 2: Apply smooth motion transform + optimal auto-zoom + crisp bicubic resample
      const encArgs = caps.nvencAvailable
        ? ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '19', '-b:v', '0']
        : ['-c:v', 'libx264', '-preset', 'fast', '-crf', '18'];

      await execFileAsync(
        ffmpeg,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          srcPath,
          '-vf',
          `vidstabtransform=input=${trfFilename}:smoothing=${smoothing}:optzoom=1:interpol=bicubic,unsharp=5:5:0.45:3:3:0.0,format=yuv420p`,
          ...encArgs,
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-movflags',
          '+faststart',
          outPath,
        ],
        { cwd: tmpDir, timeout: 300_000 }
      );
    } finally {
      try {
        if (fs.existsSync(trfPath)) fs.unlinkSync(trfPath);
      } catch {
        // ignore
      }
    }

    const asset = await probeMediaFile(outPath);
    return { ok: true, asset };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
