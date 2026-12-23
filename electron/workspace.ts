import { randomUUID, createHash } from 'node:crypto';
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { safeName, rememberProject, ownsUnsavedCopies, backupDirs, knownProjects, outputsFor, projectFolders } from './projectCatalog';
import type { ProjectRef, RecentProjectEntry, WorkspaceInfo } from '../shared/types';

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
  const latest = recoveryFiles(dirs.projectsDir)[0];
  const hasAutosave = Boolean(latest);
  const autosaveUpdatedAt = latest?.updatedAt;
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

const TRANSIENT_LOCK_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const RETRY_DELAYS_MS = [150, 350, 700, 1200];

function sleepSync(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      /* fallback busy-wait when SharedArrayBuffer is unavailable */
    }
  }
}

export function renameFileWithRetry(temp: string, target: string, expectedBytes?: number): void {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      fs.renameSync(temp, target);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (!code || !TRANSIENT_LOCK_CODES.has(code)) throw err;
      if (attempt < RETRY_DELAYS_MS.length) {
        sleepSync(RETRY_DELAYS_MS[attempt]);
      }
    }
  }
  // Last-resort fallback when AV/indexer keeps destination rename-locked: copy in place and verify size.
  try {
    fs.copyFileSync(temp, target);
    if (expectedBytes !== undefined && fs.statSync(target).size !== expectedBytes) {
      throw new Error('Project copy fallback was incomplete.');
    }
    return;
  } catch {
    throw lastErr;
  }
}

// Write beside the destination so a failed write cannot truncate the previous project.
export function saveProjectAtomic(target: string, json: string) {
  if (!/\.(sdcproj|json)$/i.test(target)) throw new Error('Choose a .sdcproj or .json project file.');
  const parsed = JSON.parse(json);
  if (!Array.isArray(parsed?.clips) || !Array.isArray(parsed?.tracks)) throw new Error('Invalid project data.');
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, `.sdc-${randomUUID()}.tmp`);
  const expectedBytes = Buffer.byteLength(json);
  try {
    const fd = fs.openSync(temp, 'wx');
    try {
      fs.writeFileSync(fd, json, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (fs.statSync(temp).size !== expectedBytes) throw new Error('Project write was incomplete.');
    renameFileWithRetry(temp, target, expectedBytes);
    return target;
  } finally {
    try { fs.unlinkSync(temp); } catch { /* already published */ }
  }
}

function recoveryFiles(projectsDir: string) {
  const candidates = [path.join(projectsDir, '_autosave.sdcproj')];
  for (const dir of [path.join(projectsDir,'Recovery'),...backupDirs(projectsDir)]) {
    try {
      for (const name of fs.readdirSync(dir)) {
        if (name.endsWith('.sdcproj')) candidates.push(path.join(dir,name));
      }
    } catch { /* unavailable folder */ }
  }
  return candidates.flatMap(filePath => {
    try {
      const stat = fs.statSync(filePath);
      return stat.isFile() && stat.size > 12 ? [{filePath, updatedAt: stat.mtimeMs}] : [];
    } catch { return []; }
  }).sort((a,b) => b.updatedAt - a.updatedAt);
}

function recoveryKey(key:string) {
  return createHash('sha256').update(key).digest('hex').slice(0,20);
}
export function projectBackups(ref:ProjectRef, projectsDir:string) {
  const keys = [ref.projectPath ? path.resolve(ref.projectPath).toLowerCase() : ref.projectId];
  if (ref.projectPath && ref.projectId && ownsUnsavedCopies(ref)) keys.push(ref.projectId);
  const hashes = keys.filter((k):k is string => !!k).map(recoveryKey);
  return recoveryFiles(projectsDir).filter(row => hashes.some(key =>
    path.basename(row.filePath).includes('-'+key+'-')));
}

export function writeProjectAutosave(json: string, projectPath?: string | null): string {
  const { projectsDir } = getWorkspaceInfo();
  const parsed = JSON.parse(json);
  const key = recoveryKey(projectPath ? path.resolve(projectPath).toLowerCase() :
    String(parsed.projectId || parsed.name || 'untitled'));
  const name = String(parsed.name || 'Untitled').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 60);
  const dir = projectPath ? projectFolders({projectPath,projectId:parsed.projectId,name:parsed.name || 'Untitled'},projectsDir).backups
    : path.join(projectsDir, 'Recovery');
  const target = path.join(dir, `${name}-${key}-${Date.now()}-${randomUUID().slice(0, 8)}.sdcproj`);
  saveProjectAtomic(target, json);
  const pattern = new RegExp('-' + key + '-[0-9]+-[a-f0-9]{8}\\.sdcproj$');
  const previous = recoveryFiles(projectsDir).filter(f => f.filePath !== target && pattern.test(path.basename(f.filePath)));
  for (const old of previous.slice(2)) {
    try { fs.unlinkSync(old.filePath); } catch { /* keep older recovery if busy */ }
  }
  return target;
}

export function readProjectAutosave(chosen?: string): { filePath: string; json: string; updatedAt: number } | null {
  const { projectsDir } = getWorkspaceInfo();
  const normChosen = chosen ? path.resolve(chosen).toLowerCase() : null;
  for (const row of recoveryFiles(projectsDir)) {
    if (normChosen && path.resolve(row.filePath).toLowerCase() !== normChosen) continue;
    try {
      const json = fs.readFileSync(row.filePath, 'utf8');
      const parsed = JSON.parse(json);
      if (Array.isArray(parsed?.clips) && Array.isArray(parsed?.tracks)) return { ...row, json };
    } catch { /* try the preceding snapshot */ }
  }
  // If user explicitly browsed to a valid backup .sdcproj outside the indexed dirs, read it safely directly
  if (chosen && /\.sdcproj$/i.test(chosen)) {
    try {
      const resolved = path.resolve(chosen);
      const stat = fs.statSync(resolved);
      if (stat.isFile() && stat.size > 12) {
        const json = fs.readFileSync(resolved, 'utf8');
        const parsed = JSON.parse(json);
        if (Array.isArray(parsed?.clips) && Array.isArray(parsed?.tracks)) {
          return { filePath: resolved, json, updatedAt: stat.mtimeMs };
        }
      }
    } catch { /* unreadable */ }
  }
  return null;
}

export function clearProjectAutosave(): void {
  const latest = readProjectAutosave();
  if (latest) fs.rmSync(latest.filePath, { force: true });
}

const projectSummaries = new Map<string, { stamp: string; summary: RecentProjectEntry }>();
function readProjectSummary(filePath: string, fallbackName?: string, fallbackUpdatedAt?: number): RecentProjectEntry | null {
  try {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) return null;
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size < 12) return null;
    const stamp = [stat.mtimeMs, stat.size, fallbackName, fallbackUpdatedAt].join('|');
    const cached = projectSummaries.get(resolved);
    if (cached?.stamp === stamp) return cached.summary;
    const baseName = path.basename(resolved, path.extname(resolved));
    let name = (fallbackName || '').trim() || baseName || 'Untitled';
    let projectId: string | undefined;
    let aspectRatio: RecentProjectEntry['aspectRatio'];
    let fps: number | undefined;
    let durationMs = 0;
    let clipCount = 0;
    let thumbnailDataUrl: string | null = null;

    try {
      const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8')) as {
        projectId?: string;
        name?: string;
        aspectRatio?: RecentProjectEntry['aspectRatio'];
        fps?: number;
        posterDataUrl?: string | null;
        clips?: Array<{ trackId?: string; kind?: string; assetId?: string | null; timelineStartMs?: number; durationMs?: number }>;
        assets?: Array<{ id?: string; kind?: string; thumbnailDataUrl?: string | null; filmstripDataUrls?: string[] }>;
      };
      if (typeof parsed.projectId === 'string') projectId = parsed.projectId;
      if (parsed.name && typeof parsed.name === 'string') name = parsed.name;
      if (parsed.aspectRatio) aspectRatio = parsed.aspectRatio;
      if (typeof parsed.fps === 'number') fps = parsed.fps;
      if (typeof parsed.posterDataUrl === 'string' && parsed.posterDataUrl) {
        thumbnailDataUrl = parsed.posterDataUrl;
      }
      if (Array.isArray(parsed.clips)) {
        clipCount = parsed.clips.length;
        for (const c of parsed.clips) {
          const end = (c.timelineStartMs || 0) + (c.durationMs || 0);
          if (end > durationMs) durationMs = end;
        }
      }
      if (!thumbnailDataUrl && Array.isArray(parsed.assets)) {
        const assetMap = new Map<string, { kind?: string; thumbnailDataUrl?: string | null; filmstripDataUrls?: string[] }>();
        for (const a of parsed.assets) {
          if (a?.id) assetMap.set(a.id, a);
        }
        // 1. Prefer the first visual clip actually placed on track-v1 (avoids unused Media Pool clips or black PNG overlays)
        if (Array.isArray(parsed.clips)) {
          const visualClips = parsed.clips
            .filter((c) => c?.assetId && (c.kind === 'video' || c.kind === 'image'))
            .sort((a, b) => {
              const av1 = a.trackId === 'track-v1' ? 0 : 1;
              const bv1 = b.trackId === 'track-v1' ? 0 : 1;
              if (av1 !== bv1) return av1 - bv1;
              return (a.timelineStartMs || 0) - (b.timelineStartMs || 0);
            });
          for (const c of visualClips) {
            const a = c.assetId ? assetMap.get(c.assetId) : undefined;
            const thumb = a?.thumbnailDataUrl || a?.filmstripDataUrls?.[0];
            if (thumb && typeof thumb === 'string') {
              thumbnailDataUrl = thumb;
              break;
            }
          }
        }
        // 2. Fallback: prefer video assets before image overlays
        if (!thumbnailDataUrl) {
          const ordered = [
            ...parsed.assets.filter((a) => a?.kind === 'video'),
            ...parsed.assets.filter((a) => a?.kind !== 'video'),
          ];
          for (const a of ordered) {
            const thumb = a?.thumbnailDataUrl || a?.filmstripDataUrls?.[0];
            if (thumb && typeof thumb === 'string') {
              thumbnailDataUrl = thumb;
              break;
            }
          }
        }
      }
    } catch {
      // Malformed or partial JSON — still list the file safely
    }

    const summary = {
      name, projectId,
      filePath: resolved,
      updatedAt: Math.max(stat.mtimeMs, fallbackUpdatedAt || 0),
      aspectRatio,
      fps,
      durationMs,
      clipCount,
      thumbnailDataUrl,
    };
    if (projectSummaries.size >= 500) projectSummaries.delete(projectSummaries.keys().next().value!);
    projectSummaries.set(resolved, { stamp, summary });
    return summary;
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

  // Include older custom saves and nested Project folders without scanning media.
  const add = (file:string) => {
    const key = path.resolve(file).toLowerCase();
    if (seen.has(key)) return;
    const summary = readProjectSummary(file);
    if (summary) seen.set(key,summary);
  };
  for (const file of knownProjects(ws.projectsDir)) add(file);
  for (const folder of fs.readdirSync(ws.projectsDir,{withFileTypes:true})) {
    const fl = folder.name.toLowerCase();
    if (!folder.isDirectory() || fl==='recovery' || fl==='_archive') continue;
    const dir = path.join(ws.projectsDir,folder.name,'Project');
    try {
      for (const ent of fs.readdirSync(dir,{withFileTypes:true})) {
        if (ent.isFile() && /\.(sdcproj|json)$/i.test(ent.name)) add(path.join(dir,ent.name));
      }
    } catch { /* not a project folder */ }
  }

  // 3. Scan workspace/Projects/_Archive (both flat files and nested Project/ folders)
  const archiveDir = path.join(ws.projectsDir, '_Archive');
  const archivePrefix = path.resolve(archiveDir).toLowerCase() + path.sep;
  try {
    if (fs.existsSync(archiveDir)) {
      for (const ent of fs.readdirSync(archiveDir, { withFileTypes: true })) {
        if (ent.isFile() && /\.(sdcproj|json)$/i.test(ent.name) && ent.name.toLowerCase() !== '_autosave.sdcproj') {
          add(path.join(archiveDir, ent.name));
        } else if (ent.isDirectory()) {
          const nested = path.join(archiveDir, ent.name, 'Project');
          try {
            for (const sub of fs.readdirSync(nested, { withFileTypes: true })) {
              if (sub.isFile() && /\.(sdcproj|json)$/i.test(sub.name)) add(path.join(nested, sub.name));
            }
          } catch { /* not a structured project folder */ }
        }
      }
    }
  } catch { /* ignore archive scan errors */ }

  return Array.from(seen.values()).map(p => {
    const exportPaths = outputsFor({...p,projectPath:p.filePath}).filter(o=>o.group==='exports').map(o=>o.filePath);
    const archived = path.resolve(p.filePath).toLowerCase().startsWith(archivePrefix);
    return {...p,archived,exportPaths,latestExport:exportPaths.find(f=>fs.existsSync(f))};
  })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function duplicateProjectFile(filePath: string, recovered=false): RecentProjectEntry | null {
  try {
    const src = path.resolve(filePath);
    if (!fs.existsSync(src)) return null;
    const parsed = JSON.parse(fs.readFileSync(src,'utf8'));
    if (!Array.isArray(parsed?.tracks) || !Array.isArray(parsed?.clips)) return null;
    const base = parsed.name || path.basename(src,path.extname(src));
    const copyName = base + (recovered ? ' (Recovered)' : ' (Copy)');
    parsed.name = copyName;
    parsed.projectId = randomUUID();
    const nextJson = JSON.stringify(parsed,null,2);
    const dir = projectFolders({name:copyName,projectId:parsed.projectId,projectPath:null},getWorkspaceInfo().projectsDir).project;
    const dest = path.join(dir,safeName(copyName)+'.sdcproj');
    if (fs.existsSync(dest)) return null;
    saveProjectAtomic(dest, nextJson);
    rememberProject(dest,nextJson,getWorkspaceInfo().projectsDir);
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

function uniqueDestPath(dir: string, name: string): string {
  const ext = path.extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  let candidate = path.join(dir, name);
  let i = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem} (${i++})${ext}`);
  }
  return candidate;
}

function movePathSafe(src: string, dest: string): void {
  try {
    fs.renameSync(src, dest);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'EXDEV') {
      fs.cpSync(src, dest, { recursive: true, force: true });
      fs.rmSync(src, { recursive: true, force: true });
      return;
    }
    throw err;
  }
}

export function archiveProjectFile(
  filePath: string,
  archived: boolean
): { ok: boolean; newPath?: string; error?: string } {
  try {
    const ws = getWorkspaceInfo();
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      return { ok: false, error: 'Project file not found on disk.' };
    }
    const projectsRoot = path.resolve(ws.projectsDir);
    const archiveDir = path.join(projectsRoot, '_Archive');
    if (archived) fs.mkdirSync(archiveDir, { recursive: true });

    const parentDir = path.dirname(resolved);
    const grandParentDir = path.dirname(parentDir);
    const targetBaseDir = archived ? archiveDir : projectsRoot;

    // Structured project folder: <base>/<ProjectName>/Project/<file>.sdcproj
    const isStructured =
      path.basename(parentDir).toLowerCase() === 'project' &&
      path.dirname(grandParentDir).toLowerCase() === (archived ? projectsRoot : archiveDir).toLowerCase();

    let newFilePath: string;
    if (isStructured) {
      const folderName = path.basename(grandParentDir);
      const destFolder = uniqueDestPath(targetBaseDir, folderName);
      movePathSafe(grandParentDir, destFolder);
      newFilePath = path.join(destFolder, 'Project', path.basename(resolved));
    } else {
      const destFile = uniqueDestPath(targetBaseDir, path.basename(resolved));
      movePathSafe(resolved, destFile);
      newFilePath = destFile;
    }

    const recents = loadRecentProjects().map((r) =>
      path.resolve(r.filePath).toLowerCase() === resolved.toLowerCase()
        ? { ...r, filePath: newFilePath }
        : r
    );
    writeSettings({ recentProjects: recents });
    return { ok: true, newPath: newFilePath };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
