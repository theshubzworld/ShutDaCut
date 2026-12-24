import fs from 'node:fs';
import path from 'node:path';
import type { ExportConfig, ProjectPayload } from '../shared/types';

function identity(file: string) {
  const resolved = path.resolve(file);
  try {
    const st = fs.statSync(resolved, { bigint: true });
    if (st.ino) return st.dev + '/' + st.ino;
    return fs.realpathSync.native(resolved).toLowerCase();
  } catch {
    return resolved.toLowerCase();
  }
}

const AUDIO_FORMAT_EXT: Record<string, string> = {
  mp3: '.mp3',
  wav: '.wav',
  wav24: '.wav',
  flac: '.flac',
  opus: '.opus',
  m4a: '.m4a',
};

export function missingMatteReason(c: ProjectPayload['clips'][number]): string | undefined {
  if (c.mask?.shape !== 'matte') return;
  const file = c.mask.mattePath;
  try {
    if (file && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return;
  } catch { /* An inaccessible file needs relinking too. */ }
  return `Missing track matte for "${c.name}". Relink the matte or disable the mask before exporting.`;
}

export function checkExportInputs(project: ProjectPayload, config: ExportConfig): string | undefined {
  if (config.audioOnly) {
    const expectedExt = AUDIO_FORMAT_EXT[config.audioFormat || 'mp3'] || '.mp3';
    if (!config.outputPath || path.extname(config.outputPath).toLowerCase() !== expectedExt) {
      return `Choose a ${expectedExt.toUpperCase()} file for audio export.`;
    }
  } else if (!config.outputPath || path.extname(config.outputPath).toLowerCase() !== '.mp4') {
    return 'Choose an MP4 file for export.';
  }
  if (fs.existsSync(config.outputPath)) {
    const dest = identity(config.outputPath);
    if (project.assets.some(a => a.filePath && identity(a.filePath) === dest) ||
        project.clips.some(c => c.mask?.mattePath && identity(c.mask.mattePath) === dest)) {
      return 'This file is imported in the project. Choose a different export name to protect the original.';
    }
  }
  const tracks = new Map(project.tracks.map(t => [t.id, t]));
  const assets = new Map(project.assets.map(a => [a.id, a]));
  const start = config.useInOutRange ? Math.max(0, project.inPointMs ?? 0) : 0;
  const end = config.useInOutRange ? project.outPointMs ?? Infinity : Infinity;
  let last = 0;
  const checked = new Set<string>();
  for (const c of project.clips) {
    if (c.disabled || c.durationMs <= 30) continue;
    const track = tracks.get(c.trackId);
    if (!track) return `Missing track for "${c.name}". Restore its track before exporting.`;
    if (track.hidden && c.kind !== 'audio') continue;
    last = Math.max(last, c.timelineStartMs + c.durationMs);
    if (c.timelineStartMs >= end || c.timelineStartMs + c.durationMs <= start) continue;
    if (!config.audioOnly && c.kind !== 'audio') {
      const issue = missingMatteReason(c);
      if (issue) return issue;
    }
    if (c.kind === 'text' || c.kind === 'adjustment' || c.kind === 'backdrop') continue;
    const asset = c.assetId && assets.get(c.assetId);
    if (!asset || !asset.filePath) return `Missing media record for "${c.name}". Restore the asset or remove the clip.`;
    if (!checked.has(asset.filePath) && !fs.existsSync(asset.filePath)) {
      return `Relink "${c.name}" before exporting. Missing file: ${asset.filePath}`;
    }
    checked.add(asset.filePath);
  }
  if (last === 0) return 'Timeline has no enabled clips to export.';
  if (!(start < Math.min(last, end))) return 'Empty export range. Clear In/Out or select a range inside the timeline.';
}

const TRANSIENT_FS_CODES = new Set(['EPERM', 'EBUSY', 'EACCES', 'EMFILE']);

function sleepSyncMs(ms: number) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // fallback
    }
  }
}

function moveFileResilient(src: string, dest: string) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const delays = [80, 120, 180, 250, 350, 500, 700, 1000];
  let lastErr: unknown = null;

  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code ?? '';
      if (code === 'EXDEV') break;
      if (!TRANSIENT_FS_CODES.has(code)) throw err;
      if (attempt < delays.length) sleepSyncMs(delays[attempt]);
    }
  }

  // On Windows, AV/Defender/Explorer thumbnailer can hold a read-only handle on `src`
  // that blocks renameSync with EPERM/EBUSY even though copyFileSync succeeds cleanly.
  const srcSize = fs.statSync(src).size;
  for (let attempt = 0; attempt <= 4; attempt++) {
    try {
      fs.copyFileSync(src, dest);
      if (fs.statSync(dest).size === srcSize) {
        try {
          fs.unlinkSync(src);
        } catch {
          // Staging directory cleanup handles leftovers if source is still scanned.
        }
        return;
      }
    } catch (copyErr) {
      lastErr = copyErr;
      const code = (copyErr as NodeJS.ErrnoException)?.code ?? '';
      if (!TRANSIENT_FS_CODES.has(code) || attempt === 4) break;
      sleepSyncMs(150 * (attempt + 1));
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

// Batch exports reserve a new name at publication time, even when another render finishes first.
export function publishDirect(master: string, file: string, unique = false) {
  if (!unique) {
    moveFileResilient(master, file);
    return file;
  }
  const ext = path.extname(file) || '.mp4';
  const stem = file.slice(0, file.length - ext.length);
  for (let n = 1; ; n++) {
    const target = n === 1 ? file : `${stem} (${n})${ext}`;
    try {
      fs.linkSync(master, target);
      return target;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') continue;
      if (!['ENOTSUP', 'EPERM', 'ENOSYS', 'EINVAL'].includes(code ?? '')) throw error;
      try {
        fs.copyFileSync(master, target, fs.constants.COPYFILE_EXCL);
        return target;
      } catch (copyError) {
        if ((copyError as NodeJS.ErrnoException).code !== 'EEXIST') throw copyError;
      }
    }
  }
}
