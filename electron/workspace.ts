import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { RecentProjectEntry, WorkspaceInfo } from '../shared/types';

function settingsFilePath(): string {
  const dir = app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'settings.json');
}

function readSettings(): Record<string, unknown> {
  try {
    const p = settingsFilePath();
    if (!fs.existsSync(p)) return {};
    return JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function writeSettings(patch: Record<string, unknown>): void {
  const next = { ...readSettings(), ...patch };
  fs.writeFileSync(settingsFilePath(), JSON.stringify(next, null, 2), 'utf8');
}

export function getDefaultWorkspaceRoot(): string {
  return path.join(app.getPath('videos'), 'ShutDaCut');
}

/**
 * Resolves a user-picked custom folder cleanly:
 * - If the picked folder is already named "ShutDaCut" (case-insensitive) or already contains
 *   a "Projects" subfolder, uses it directly (no double nesting!).
 * - Otherwise, auto-creates a "ShutDaCut" folder inside the picked directory so we never
 *   scatter loose Projects/Exports/Upscaled/Snapshots folders directly onto D:\ or another folder.
 */
export function resolveCustomWorkspaceRoot(pickedDir: string): {
  rootDir: string;
  createdSubfolder: boolean;
} {
  const normalized = path.resolve(pickedDir.trim());
  const baseName = path.basename(normalized).toLowerCase();
  const alreadyHasProjects = fs.existsSync(path.join(normalized, 'Projects'));
  if (baseName === 'shutdacut' || alreadyHasProjects) {
    return { rootDir: normalized, createdSubfolder: false };
  }
  return {
    rootDir: path.join(normalized, 'ShutDaCut'),
    createdSubfolder: true,
  };
}

export function ensureWorkspaceSubdirs(rootDir: string): {
  rootDir: string;
  projectsDir: string;
  exportsDir: string;
  upscaledDir: string;
  snapshotsDir: string;
} {
  const projectsDir = path.join(rootDir, 'Projects');
  const exportsDir = path.join(rootDir, 'Exports');
  const upscaledDir = path.join(rootDir, 'Upscaled');
  const snapshotsDir = path.join(rootDir, 'Snapshots');
  for (const d of [rootDir, projectsDir, exportsDir, upscaledDir, snapshotsDir]) {
    fs.mkdirSync(d, { recursive: true });
  }
  return { rootDir, projectsDir, exportsDir, upscaledDir, snapshotsDir };
}

export function loadRecentProjects(): RecentProjectEntry[] {
  const raw = readSettings().recentProjects;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is RecentProjectEntry =>
        Boolean(
          item &&
            typeof item === 'object' &&
            typeof (item as RecentProjectEntry).filePath === 'string' &&
            fs.existsSync((item as RecentProjectEntry).filePath)
        )
    )
    .slice(0, 6);
}

export function recordRecentProject(filePath: string, name?: string): RecentProjectEntry[] {
  const resolved = path.resolve(filePath);
  const label =
    (name || '').trim() ||
    path.basename(resolved, path.extname(resolved)) ||
    'Untitled';
  const existing = loadRecentProjects().filter(
    (r) => r.filePath.toLowerCase() !== resolved.toLowerCase()
  );
  const next: RecentProjectEntry[] = [
    { name: label, filePath: resolved, updatedAt: Date.now() },
    ...existing,
  ].slice(0, 6);
  writeSettings({ recentProjects: next });
  return next;
}

export function getWorkspaceInfo(): WorkspaceInfo {
  const settings = readSettings();
  const saved = typeof settings.workspaceRoot === 'string' ? settings.workspaceRoot.trim() : '';
  const defaultRoot = getDefaultWorkspaceRoot();
  const root = saved || defaultRoot;
  const dirs = ensureWorkspaceSubdirs(root);
  const autosavePath = path.join(dirs.projectsDir, '_autosave.sdcproj');
  let hasAutosave = false;
  let autosaveUpdatedAt: number | undefined;
  if (fs.existsSync(autosavePath)) {
    try {
      const st = fs.statSync(autosavePath);
      if (st.size > 32) {
        hasAutosave = true;
        autosaveUpdatedAt = st.mtimeMs;
      }
    } catch {
      // ignore
    }
  }
  return {
    ...dirs,
    isCustom: Boolean(saved && path.resolve(saved).toLowerCase() !== path.resolve(defaultRoot).toLowerCase()),
    recentProjects: loadRecentProjects(),
    hasAutosave,
    autosaveUpdatedAt,
  };
}

export function setCustomWorkspaceFolder(pickedDir: string): WorkspaceInfo {
  const { rootDir, createdSubfolder } = resolveCustomWorkspaceRoot(pickedDir);
  ensureWorkspaceSubdirs(rootDir);
  writeSettings({ workspaceRoot: rootDir });
  return {
    ...getWorkspaceInfo(),
    createdSubfolder,
  };
}

export function resetWorkspaceFolder(): WorkspaceInfo {
  writeSettings({ workspaceRoot: '' });
  return getWorkspaceInfo();
}

export function writeProjectAutosave(json: string): string {
  const { projectsDir } = getWorkspaceInfo();
  const target = path.join(projectsDir, '_autosave.sdcproj');
  fs.writeFileSync(target, json, 'utf8');
  return target;
}

export function readProjectAutosave(): { filePath: string; json: string; updatedAt: number } | null {
  const { projectsDir } = getWorkspaceInfo();
  const target = path.join(projectsDir, '_autosave.sdcproj');
  if (!fs.existsSync(target)) return null;
  try {
    const stat = fs.statSync(target);
    if (stat.size < 32) return null;
    return {
      filePath: target,
      json: fs.readFileSync(target, 'utf8'),
      updatedAt: stat.mtimeMs,
    };
  } catch {
    return null;
  }
}

export function clearProjectAutosave(): void {
  const { projectsDir } = getWorkspaceInfo();
  const target = path.join(projectsDir, '_autosave.sdcproj');
  if (fs.existsSync(target)) {
    fs.rmSync(target, { force: true });
  }
}

function readProjectSummary(filePath: string, fallbackName?: string, fallbackUpdatedAt?: number): RecentProjectEntry | null {
  try {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) return null;
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size < 12) return null;
    const baseName = path.basename(resolved, path.extname(resolved));
    let name = (fallbackName || '').trim() || baseName || 'Untitled';
    let aspectRatio: RecentProjectEntry['aspectRatio'];
    let fps: number | undefined;
    let durationMs = 0;
    let clipCount = 0;
    let thumbnailDataUrl: string | null = null;

    try {
      const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8')) as {
        name?: string;
        aspectRatio?: RecentProjectEntry['aspectRatio'];
        fps?: number;
        clips?: Array<{ timelineStartMs?: number; durationMs?: number }>;
        assets?: Array<{ thumbnailDataUrl?: string | null; filmstripDataUrls?: string[] }>;
      };
      if (parsed.name && typeof parsed.name === 'string') name = parsed.name;
      if (parsed.aspectRatio) aspectRatio = parsed.aspectRatio;
      if (typeof parsed.fps === 'number') fps = parsed.fps;
      if (Array.isArray(parsed.clips)) {
        clipCount = parsed.clips.length;
        for (const c of parsed.clips) {
          const end = (c.timelineStartMs || 0) + (c.durationMs || 0);
          if (end > durationMs) durationMs = end;
        }
      }
      if (Array.isArray(parsed.assets)) {
        for (const a of parsed.assets) {
          const thumb = a?.thumbnailDataUrl || a?.filmstripDataUrls?.[0];
          if (thumb && typeof thumb === 'string') {
            thumbnailDataUrl = thumb;
            break;
          }
        }
      }
    } catch {
      // Malformed or partial JSON — still list the file safely
    }

    return {
      name,
      filePath: resolved,
      updatedAt: Math.max(stat.mtimeMs, fallbackUpdatedAt || 0),
      aspectRatio,
      fps,
      durationMs,
      clipCount,
      thumbnailDataUrl,
    };
  } catch {
    return null;
  }
}

export function listWorkspaceProjects(): RecentProjectEntry[] {
  const ws = getWorkspaceInfo();
  const seen = new Map<string, RecentProjectEntry>();

  // 1. Include tracked recent projects (even if saved outside workspace/Projects)
  for (const r of loadRecentProjects()) {
    const key = path.resolve(r.filePath).toLowerCase();
    const sum = readProjectSummary(r.filePath, r.name, r.updatedAt);
    if (sum) seen.set(key, sum);
  }

  // 2. Scan workspace/Projects for all .sdcproj files (excluding _autosave)
  try {
    const entries = fs.readdirSync(ws.projectsDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const lower = ent.name.toLowerCase();
      if (lower === '_autosave.sdcproj') continue;
      if (!lower.endsWith('.sdcproj') && !lower.endsWith('.json')) continue;
      const fullPath = path.resolve(ws.projectsDir, ent.name);
      const key = fullPath.toLowerCase();
      if (!seen.has(key)) {
        const sum = readProjectSummary(fullPath);
        if (sum) seen.set(key, sum);
      }
    }
  } catch {
    // ignore scan errors
  }

  return Array.from(seen.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 36);
}

export function duplicateProjectFile(filePath: string): RecentProjectEntry | null {
  try {
    const src = path.resolve(filePath);
    if (!fs.existsSync(src)) return null;
    const dir = path.dirname(src);
    const ext = path.extname(src) || '.sdcproj';
    const base = path.basename(src, ext);
    let idx = 1;
    let dest = path.join(dir, `${base} (Copy)${ext}`);
    while (fs.existsSync(dest) && idx < 99) {
      idx += 1;
      dest = path.join(dir, `${base} (Copy ${idx})${ext}`);
    }
    const raw = fs.readFileSync(src, 'utf8');
    let nextJson = raw;
    let copyName = `${base} (Copy)`;
    try {
      const parsed = JSON.parse(raw) as { name?: string };
      copyName = `${parsed.name || base} (Copy)`;
      parsed.name = copyName;
      nextJson = JSON.stringify(parsed, null, 2);
    } catch {
      // keep raw copy
    }
    fs.writeFileSync(dest, nextJson, 'utf8');
    recordRecentProject(dest, copyName);
    return readProjectSummary(dest, copyName, Date.now());
  } catch {
    return null;
  }
}

export function deleteProjectFile(filePath: string): boolean {
  try {
    const resolved = path.resolve(filePath);
    if (fs.existsSync(resolved)) {
      fs.rmSync(resolved, { force: true });
    }
    const remaining = loadRecentProjects().filter(
      (r) => path.resolve(r.filePath).toLowerCase() !== resolved.toLowerCase()
    );
    writeSettings({ recentProjects: remaining });
    return true;
  } catch {
    return false;
  }
}
