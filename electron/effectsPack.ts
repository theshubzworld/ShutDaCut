import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type {
  BlendModeId,
  LocalEffectCategory,
  LocalEffectItem,
  LocalEffectsScanResult,
} from '../shared/types';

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

export function loadEffectsPackFolder(): string {
  const saved = readSettings().effectsPackFolder;
  return typeof saved === 'string' && saved.trim() ? saved.trim() : '';
}

export function saveEffectsPackFolder(folderPath: string): void {
  writeSettings({ effectsPackFolder: folderPath.trim() });
}

function toMediaUrl(filePath: string): string {
  return `sdc-media://local?path=${encodeURIComponent(filePath)}`;
}

function prettifyName(raw: string): string {
  return raw
    .replace(/^\d+_/, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectBlendModeFromDir(dirPath: string): BlendModeId {
  try {
    const filterXml = path.join(dirPath, 'filter.xml');
    if (fs.existsSync(filterXml)) {
      const txt = fs.readFileSync(filterXml, 'utf8');
      const m = txt.match(/<BlendType>\s*([^<]+)\s*<\/BlendType>/i);
      const val = (m?.[1] || '').trim().toLowerCase();
      if (val === '8' || val.includes('screen')) return 'screen';
      if (val === '1' || val.includes('add')) return 'add';
      if (val === '2' || val.includes('mult')) return 'multiply';
      if (val === '5' || val.includes('overlay')) return 'overlay';
      if (val === '4' || val.includes('light')) return 'lighten';
      if (val === '0' || val === 'normal') return 'normal';
    }
  } catch {
    // ignore malformed xml
  }
  return 'screen';
}

function findThumbnailInFolderOrParent(fileDir: string, rootDir: string): string | null {
  const checkDir = (d: string): string | null => {
    try {
      const entries = fs.readdirSync(d, { withFileTypes: true });
      // Prefer jpg/jpeg/webp/png preview thumbnails (skip tiny <2KB alpha masks)
      const candidates = entries
        .filter((e) => e.isFile() && /\.(jpe?g|png|webp)$/i.test(e.name))
        .map((e) => path.join(d, e.name))
        .sort((a, b) => {
          const aSnap = /snap|thumb|preview/i.test(path.basename(a)) ? 0 : 1;
          const bSnap = /snap|thumb|preview/i.test(path.basename(b)) ? 0 : 1;
          return aSnap - bSnap;
        });
      for (const c of candidates) {
        try {
          const st = fs.statSync(c);
          if (st.size >= 1500) return toMediaUrl(c);
        } catch {
          // ignore
        }
      }
      return candidates[0] ? toMediaUrl(candidates[0]) : null;
    } catch {
      return null;
    }
  };

  const parent = path.dirname(fileDir);
  if (
    parent !== fileDir &&
    path.basename(fileDir).toLowerCase() === 'data' &&
    parent.toLowerCase().startsWith(rootDir.toLowerCase())
  ) {
    const parentThumb = checkDir(parent);
    if (parentThumb) return parentThumb;
  }
  return checkDir(fileDir);
}

export function scanLocalEffectsFolder(folderPath: string): LocalEffectsScanResult {
  const counts: Record<LocalEffectCategory, number> = {
    lut: 0,
    overlay: 0,
    sticker: 0,
    audio: 0,
  };

  const target = (folderPath || '').trim();
  if (!target || !fs.existsSync(target)) {
    return {
      ok: false,
      folderPath: target,
      items: [],
      counts,
      error: target ? 'Linked effects folder no longer exists.' : 'No local effects folder linked.',
    };
  }

  const rootResolved = path.resolve(target);
  const items: LocalEffectItem[] = [];
  const seenKey = new Set<string>();

  const walk = (dir: string, depth: number) => {
    if (depth > 4 || items.length >= 2500) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    const fileNames = new Set(entries.filter((e) => e.isFile()).map((e) => e.name.toLowerCase()));

    for (const entry of entries) {
      if (items.length >= 2500) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        // Skip Filmora title/split-screen/transition XML-only folders when scanning large packs
        const lower = entry.name.toLowerCase();
        if (depth === 0 && (lower.startsWith('1_') || lower.startsWith('2_') || lower.startsWith('5_'))) {
          continue;
        }
        walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;

      const rawExt = path.extname(entry.name);
      const ext = rawExt.toLowerCase();
      const base = path.basename(entry.name, rawExt);

      // Skip low-res duplicate preview streams (*_L0.mp4) when full .mp4 exists
      if (ext === '.mp4' && /_l0$/i.test(base)) {
        const mainName = `${base.replace(/_l0$/i, '')}.mp4`.toLowerCase();
        if (fileNames.has(mainName)) continue;
      }

      let category: LocalEffectCategory | null = null;
      let blendMode: BlendModeId | undefined;

      if (ext === '.cube') {
        category = 'lut';
      } else if (ext === '.webm') {
        category = 'sticker';
      } else if (ext === '.mp3' || ext === '.wav' || ext === '.m4a' || ext === '.ogg') {
        category = 'audio';
      } else if (ext === '.mp4' || ext === '.mov') {
        category = 'overlay';
        blendMode = detectBlendModeFromDir(dir);
      }

      if (!category) continue;

      // Derive clean display name (use parent folder if file is numeric like 006.cube)
      let displayName = prettifyName(base);
      if (/^\d+$/.test(displayName)) {
        const parentName =
          path.basename(dir).toLowerCase() === 'data'
            ? path.basename(path.dirname(dir))
            : path.basename(dir);
        displayName = prettifyName(parentName) || displayName;
      }

      const dedupKey = `${category}:${full.toLowerCase()}`;
      if (seenKey.has(dedupKey)) continue;
      seenKey.add(dedupKey);

      let sizeBytes = 0;
      try {
        sizeBytes = fs.statSync(full).size;
      } catch {
        // ignore
      }
      if (sizeBytes < 256) continue;

      const thumbnailUrl =
        category === 'audio' ? null : findThumbnailInFolderOrParent(dir, rootResolved);

      items.push({
        id: `efx-${items.length + 1}`,
        name: displayName,
        category,
        filePath: full,
        mediaUrl: toMediaUrl(full),
        thumbnailUrl,
        blendMode,
        sizeBytes,
      });
      counts[category]++;
    }
  };

  walk(rootResolved, 0);

  items.sort((a, b) => a.name.localeCompare(b.name));

  return {
    ok: true,
    folderPath: rootResolved,
    items,
    counts,
  };
}

export function readCubeLutFile(filePath: string): string | null {
  try {
    if (!filePath) return null;
    const resolved = path.resolve(filePath);
    if (path.extname(resolved).toLowerCase() !== '.cube') return null;
    if (!fs.existsSync(resolved)) return null;
    const stat = fs.statSync(resolved);
    if (stat.size > 15 * 1024 * 1024) return null;
    return fs.readFileSync(resolved, 'utf8');
  } catch {
    return null;
  }
}
