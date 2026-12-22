import { app } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { BUNDLED_TITLE_FONTS } from '../shared/titles';
import type {
  BlendModeId,
  ListFontsResult,
  LocalEffectCategory,
  LocalEffectItem,
  LocalEffectsScanResult,
  LocalFontItem,
} from '../shared/types';

const execFileAsync = promisify(execFile);
let cachedSystemFonts: string[] | null = null;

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
  return `sdc-media://local/?path=${encodeURIComponent(path.resolve(filePath))}`;
}

function prettifyName(raw: string): string {
  return raw
    .replace(/^\d+_/, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function prettifyFontFamily(baseName: string): string {
  return baseName
    .replace(/[-_]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Reads the real internal TrueType/OpenType Family Name (sfnt `name` table, nameID 1)
 * so Canvas2D and FFmpeg libass (`fontsdir=...`) match the exact same font family 1:1.
 */
function readTrueTypeFamilyName(filePath: string): string | null {
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length < 12) return null;
    const numTables = buf.readUInt16BE(4);
    let nameOffset = 0;
    let nameLength = 0;
    for (let i = 0; i < numTables; i++) {
      const off = 12 + i * 16;
      if (off + 16 > buf.length) break;
      const tag = buf.toString('ascii', off, off + 4);
      if (tag === 'name') {
        nameOffset = buf.readUInt32BE(off + 8);
        nameLength = buf.readUInt32BE(off + 12);
        break;
      }
    }
    if (!nameOffset || nameOffset + 6 > buf.length) return null;
    const count = buf.readUInt16BE(nameOffset + 2);
    const stringStorage = nameOffset + buf.readUInt16BE(nameOffset + 4);

    let fallbackName: string | null = null;
    for (let i = 0; i < count; i++) {
      const rec = nameOffset + 6 + i * 12;
      if (rec + 12 > buf.length) break;
      const platformID = buf.readUInt16BE(rec);
      const nameID = buf.readUInt16BE(rec + 6);
      const len = buf.readUInt16BE(rec + 8);
      const strOff = stringStorage + buf.readUInt16BE(rec + 10);
      if (nameID !== 1 || len <= 0 || strOff + len > Math.min(buf.length, nameOffset + nameLength)) continue;

      if (platformID === 3) {
        // Windows UTF-16BE
        const swapped = Buffer.alloc(len);
        for (let j = 0; j + 1 < len; j += 2) {
          swapped[j] = buf[strOff + j + 1];
          swapped[j + 1] = buf[strOff + j];
        }
        const decoded = swapped.toString('utf16le').replace(/\0/g, '').trim();
        if (decoded) return decoded;
      } else if (platformID === 1 && !fallbackName) {
        const decoded = buf.toString('latin1', strOff, strOff + len).replace(/\0/g, '').trim();
        if (decoded) fallbackName = decoded;
      }
    }
    return fallbackName;
  } catch {
    return null;
  }
}

function detectBlendModeFromDir(dirPath: string, baseName = ''): BlendModeId {
  // 1. Check explicit filename hint first (e.g. *_multiply.mp4, *_screen.png, *_overlay.mp4)
  const bLower = baseName.toLowerCase();
  if (/(?:^|[_\-\s])multiply$/i.test(bLower)) return 'multiply';
  if (/(?:^|[_\-\s])screen$/i.test(bLower)) return 'screen';
  if (/(?:^|[_\-\s])overlay$/i.test(bLower)) return 'overlay';
  if (/(?:^|[_\-\s])(?:add|addition)$/i.test(bLower)) return 'add';
  if (/(?:^|[_\-\s])lighten$/i.test(bLower)) return 'lighten';
  if (/(?:^|[_\-\s])normal$/i.test(bLower)) return 'normal';

  // 2. Check current folder AND parent folder (e.g. Overlays\Overlay\Film Grain or Overlays\Normal\Film Frames)
  const dirNames = [path.basename(dirPath).toLowerCase(), path.basename(path.dirname(dirPath)).toLowerCase()];
  for (const dirName of dirNames) {
    if (dirName === 'screen') return 'screen';
    if (dirName === 'add' || dirName === 'addition' || dirName === 'linear dodge') return 'add';
    if (dirName === 'multiply') return 'multiply';
    if (dirName === 'overlay') return 'overlay';
    if (dirName === 'lighten') return 'lighten';
    if (dirName === 'normal') return 'normal';
  }

  // 3. Fallback: parse sibling filter.xml (<BlendType>) for legacy packs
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

function findThumbnailForAsset(fileDir: string, baseName: string, rootDir: string): string | null {
  // 1. Exact same-basename thumbnail right next to the file (clean flat folders: "Handdrawn 01.jpg" <-> "Handdrawn 01.webm")
  for (const ext of ['.jpg', '.jpeg', '.png', '.webp']) {
    const exact = path.join(fileDir, `${baseName}${ext}`);
    if (fs.existsSync(exact)) {
      return toMediaUrl(exact);
    }
  }

  // 2. Legacy nested folder fallback (e.g. Data\..\snapshot1.jpg) — only if folder is NOT a shared flat folder
  const lowerDir = path.basename(fileDir).toLowerCase();
  const isSharedFlatFolder = ['luts', 'stickers', 'overlays', 'screen', 'multiply', 'add', 'normal', 'overlay', 'lighten'].includes(lowerDir);
  if (isSharedFlatFolder) return null;
  // Don't borrow another asset's PNG in multi-asset pack subfolders (like Optical Flares or Film Frames)
  try {
    const mediaCount = fs
      .readdirSync(fileDir)
      .filter((n) => /\.(cube|mp4|mov|webm)$/i.test(n)).length;
    if (mediaCount > 1) return null;
  } catch {
    return null;
  }

  const checkDir = (d: string): string | null => {
    try {
      const entries = fs.readdirSync(d, { withFileTypes: true });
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
          if (fs.statSync(c).size >= 1500) return toMediaUrl(c);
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
    lowerDir === 'data' &&
    parent.toLowerCase().startsWith(rootDir.toLowerCase())
  ) {
    const parentThumb = checkDir(parent);
    if (parentThumb) return parentThumb;
  }
  return checkDir(fileDir);
}

function deriveGroupFromPath(fileDir: string, rootDir: string, category: LocalEffectCategory): string {
  const rel = path.relative(rootDir, fileDir);
  if (!rel || rel === '.' || rel.startsWith('..')) return 'Core Pack';
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  const topLower = (parts[0] || '').toLowerCase();
  const isRedundantTop =
    (category === 'lut' && (topLower === 'luts' || topLower === 'lut')) ||
    (category === 'overlay' && (topLower === 'overlays' || topLower === 'overlay' || topLower === 'fx')) ||
    (category === 'sticker' && (topLower === 'stickers' || topLower === 'sticker')) ||
    (category === 'audio' && (topLower === 'audio' || topLower === 'sounds'));
  const subParts = isRedundantTop ? parts.slice(1) : parts;
  if (subParts.length === 0) return 'Core Pack';
  return subParts.map((p) => prettifyName(p) || p).join(' · ');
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
      fonts: [],
      fontsDir: null,
      counts,
      error: target ? 'Linked effects folder no longer exists.' : 'No local effects folder linked.',
    };
  }

  const rootResolved = path.resolve(target);
  const items: LocalEffectItem[] = [];
  const fonts: LocalFontItem[] = [];
  const seenKey = new Set<string>();
  const seenFonts = new Set<string>();
  let fontsDir: string | null = null;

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

      // Collect .ttf / .otf fonts into dedicated fonts list (deduplicated by real TrueType family!)
      if (ext === '.ttf' || ext === '.otf') {
        const realFamily = readTrueTypeFamilyName(full) || prettifyFontFamily(base);
        const key = realFamily.toLowerCase();
        const isPreferredWeight = /regular|bold(?!italic)/i.test(base);
        if (!fontsDir) fontsDir = dir;
        if (!seenFonts.has(key)) {
          seenFonts.add(key);
          fonts.push({
            id: `font-${fonts.length + 1}`,
            name: realFamily,
            family: realFamily,
            filePath: full,
            mediaUrl: toMediaUrl(full),
          });
        } else if (isPreferredWeight) {
          // Prefer Regular/Bold primary file over Thin/Italic when multiple weights share one family name
          const existingIdx = fonts.findIndex((f) => f.family.toLowerCase() === key);
          if (existingIdx >= 0 && !/regular/i.test(path.basename(fonts[existingIdx].filePath))) {
            fonts[existingIdx] = {
              ...fonts[existingIdx],
              filePath: full,
              mediaUrl: toMediaUrl(full),
            };
          }
        }
        continue;
      }

      // Skip low-res duplicate preview streams (*_L0.mp4) when full .mp4 exists
      if (ext === '.mp4' && /_l0$/i.test(base)) {
        const mainName = `${base.replace(/_l0$/i, '')}.mp4`.toLowerCase();
        if (fileNames.has(mainName)) continue;
      }

      let category: LocalEffectCategory | null = null;
      let blendMode: BlendModeId | undefined;
      let subLabel: string | undefined;

      if (ext === '.cube') {
        category = 'lut';
      } else if (ext === '.webm' || ext === '.gif') {
        category = 'sticker';
        if (ext === '.gif') subLabel = 'GIF';
      } else if (ext === '.mp3' || ext === '.wav' || ext === '.m4a' || ext === '.ogg') {
        category = 'audio';
        const dirLower = path.basename(dir).toLowerCase();
        if (dirLower === 'sfx') subLabel = 'SFX';
        else if (dirLower === 'music') subLabel = 'Music';
      } else if (ext === '.mp4' || ext === '.mov') {
        category = 'overlay';
        blendMode = detectBlendModeFromDir(dir, base);
        subLabel = blendMode;
      } else if (ext === '.png' || ext === '.webp') {
        // Standalone transparent PNG/WEBP overlays/frames/stickers (skip sibling thumbnails & preview snapshots!)
        const lowerBase = base.toLowerCase();
        const isSiblingThumb =
          fileNames.has(`${lowerBase}.cube`) ||
          fileNames.has(`${lowerBase}.mp4`) ||
          fileNames.has(`${lowerBase}.mov`) ||
          fileNames.has(`${lowerBase}.webm`) ||
          fileNames.has(`${lowerBase}.gif`) ||
          /^(?:snap|thumb|preview)/i.test(lowerBase);
        if (isSiblingThumb) continue;
        const relLower = path.relative(rootResolved, dir).toLowerCase();
        if (relLower.includes('sticker')) {
          category = 'sticker';
          if (ext === '.webp') subLabel = 'WEBP';
        } else {
          category = 'overlay';
          blendMode = detectBlendModeFromDir(dir, base);
          subLabel = blendMode === 'normal' ? ext.slice(1).toUpperCase() : blendMode;
        }
      }

      if (!category) continue;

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
        category === 'audio'
          ? null
          : ext === '.png' || ext === '.webp' || ext === '.gif'
            ? toMediaUrl(full)
            : findThumbnailForAsset(dir, base, rootResolved);
      const group = deriveGroupFromPath(dir, rootResolved, category);

      items.push({
        id: `efx-${items.length + 1}`,
        name: displayName,
        category,
        group,
        subLabel,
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
  fonts.sort((a, b) => a.name.localeCompare(b.name));

  return {
    ok: true,
    folderPath: rootResolved,
    items,
    fonts,
    fontsDir,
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

async function discoverSystemFonts(): Promise<string[]> {
  if (cachedSystemFonts) return cachedSystemFonts;
  const found = new Set<string>();

  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }',
        ],
        { timeout: 6000, windowsHide: true }
      );
      for (const line of stdout.split(/\r?\n/)) {
        const fam = line.trim();
        if (fam) found.add(fam);
      }
    } catch {
      // Fallback: scan standard Windows font directories via TrueType name parser
      const dirs = [
        path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts'),
        path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Microsoft', 'Windows', 'Fonts'),
      ];
      for (const dir of dirs) {
        if (!fs.existsSync(dir)) continue;
        try {
          for (const entry of fs.readdirSync(dir)) {
            const ext = path.extname(entry).toLowerCase();
            if (ext !== '.ttf' && ext !== '.otf') continue;
            const fam = readTrueTypeFamilyName(path.join(dir, entry));
            if (fam) found.add(fam);
          }
        } catch {
          // ignore
        }
      }
    }
  } else {
    try {
      const { stdout } = await execFileAsync('fc-list', [':', 'family'], { timeout: 6000 });
      for (const line of stdout.split(/\r?\n/)) {
        for (const part of line.split(',')) {
          const fam = part.trim();
          if (fam) found.add(fam);
        }
      }
    } catch {
      // ignore
    }
  }

  cachedSystemFonts = Array.from(found).sort((a, b) => a.localeCompare(b));
  return cachedSystemFonts;
}

export async function listAvailableFonts(): Promise<ListFontsResult> {
  const bundledFamilies = Array.from(new Set([...BUNDLED_TITLE_FONTS, 'Inter']));
  const bundled = bundledFamilies.map((family) => ({ family, source: 'bundled' as const }));

  let effectsPack: ListFontsResult['effectsPack'] = [];
  try {
    const folder = loadEffectsPackFolder();
    if (folder) {
      const scan = scanLocalEffectsFolder(folder);
      if (scan.ok && scan.fonts?.length) {
        effectsPack = scan.fonts.map((f) => ({
          family: f.family,
          name: f.name,
          filePath: f.filePath,
          source: 'effects_pack' as const,
        }));
      }
    }
  } catch {
    // ignore
  }

  const sys = await discoverSystemFonts();
  const system = sys.map((family) => ({ family, source: 'system' as const }));
  return { bundled, effectsPack, system };
}
