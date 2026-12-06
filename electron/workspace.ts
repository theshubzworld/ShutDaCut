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
