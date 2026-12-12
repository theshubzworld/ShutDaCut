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

export function checkExportInputs(project: ProjectPayload, config: ExportConfig): string | undefined {
  if (!config.outputPath || path.extname(config.outputPath).toLowerCase() !== '.mp4') {
    return 'Choose an MP4 file for export.';
  }
  if (fs.existsSync(config.outputPath)) {
    const dest = identity(config.outputPath);
    if (project.assets.some(a => a.filePath && identity(a.filePath) === dest)) {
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
    if (c.kind === 'text' || c.kind === 'adjustment') continue;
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

// Batch exports reserve a new name at publication time, even when another render finishes first.
export function publishDirect(master: string, file: string, unique = false) {
  if (!unique) {
    fs.renameSync(master, file);
    return file;
  }
  const stem = file.slice(0, -4);
  for (let n = 1; ; n++) {
    const target = n === 1 ? file : `${stem} (${n}).mp4`;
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
