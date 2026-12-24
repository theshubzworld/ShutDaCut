import { isRichLyricPreset } from '../shared/musicThemes';
import { captionAccent, captionWordActive } from '../shared/captionHighlight';
import { execFileSync } from 'node:child_process';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectAudioCrossfades, isDialogueSourceTrack } from '../shared/audioMix';
import { getBuiltinLutSpec, isBuiltinLutPath, serializeBuiltinCubeLut } from '../shared/builtinLuts';
import { buildFfmpegKeyframeExpr } from '../shared/keyframes';
import { buildSpeedCurveFfmpegSetpts, mapTimelineToSourceProgress } from '../shared/speedCurves';
import { findAdjacentPrevClip, findOutgoingTransitionTail, isContinuousBladeSeam } from '../shared/transitions';
import type {
  ExportAudioFormat,
  ExportResult,
  ClipColor,
  ClipMask,
  ExportConfig,
  ExportProgressEvent,
  ExportSizeProbeResult,
  GradientOverlayId,
  MediaAsset,
  ProjectPayload,
  TimelineClip,
} from '../shared/types';
import { detectCapabilities, resolveFfmpegPath } from './mediaProbe';
import { cancelActiveUpscale } from './upscaler';
import { dialogueFilters } from './dialogue';
import { checkExportInputs, missingMatteReason, publishDirect } from './exportSafety';
import { hardCutFrames, renderMuxTiming } from './renderTiming';
import { planExportAi } from '../shared/exportAi';
import { aiError, enhanceAndVerify, finishAiExport } from './exportAi';
import { isSdctitleFile, transcodeSdctitleToMkv } from './titleOverlayEncoder';

const activeExportProcs = new Set<ChildProcess>();
let exportCancelled = false;

function resolveBuiltinLutToDisk(lutPath: string | undefined): string | undefined {
  if (!lutPath || !isBuiltinLutPath(lutPath)) return lutPath;
  const spec = getBuiltinLutSpec(lutPath);
  if (!spec) return undefined;
  const cacheDir = path.join(os.tmpdir(), 'shutdacut-builtin-luts');
  fs.mkdirSync(cacheDir, { recursive: true });
  const filePath = path.join(cacheDir, `v1-${spec.id}.cube`);
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, serializeBuiltinCubeLut(spec, 33), 'utf8');
  }
  return filePath;
}

function resolveProjectBuiltinLuts(project: ProjectPayload): ProjectPayload {
  let changed = false;
  const clips = project.clips.map((c) => {
    if (!c.color?.lutPath || !isBuiltinLutPath(c.color.lutPath)) return c;
    const resolved = resolveBuiltinLutToDisk(c.color.lutPath);
    if (resolved === c.color.lutPath) return c;
    changed = true;
    return { ...c, color: { ...c.color, lutPath: resolved } };
  });
  return changed ? { ...project, clips } : project;
}

export function cancelActiveExport(): void {
  exportCancelled = true;
  cancelActiveUpscale();
  for (const proc of activeExportProcs) {
    if (!proc.killed) {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }
  activeExportProcs.clear();
}

function formatAssTime(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const h = Math.floor(clamped / 3600000);
  const m = Math.floor((clamped % 3600000) / 60000);
  const s = Math.floor((clamped % 60000) / 1000);
  const cs = Math.floor((clamped % 1000) / 10);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function parseCssColorForAss(input: string, defaultAlphaByte = 0): { assColor: string; alphaByte: number } {
  const raw = (input || '').trim();
  // Match rgb(r,g,b) or rgba(r,g,b,a)
  const rgbaMatch = raw.match(
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)$/i
  );
  if (rgbaMatch) {
    const r = Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[1]))));
    const g = Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[2]))));
    const b = Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[3]))));
    const a = rgbaMatch[4] !== undefined ? Math.max(0, Math.min(1, Number(rgbaMatch[4]))) : 1;
    const toHex = (n: number) => n.toString(16).padStart(2, '0').toUpperCase();
    return {
      assColor: `&H00${toHex(b)}${toHex(g)}${toHex(r)}`,
      alphaByte: Math.max(0, Math.min(255, Math.round((1 - a) * 255))),
    };
  }
  const clean = raw.replace('#', '');
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    const r = clean[0] + clean[0];
    const g = clean[1] + clean[1];
    const b = clean[2] + clean[2];
    return { assColor: `&H00${b}${g}${r}`.toUpperCase(), alphaByte: defaultAlphaByte };
  }
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    const r = clean.slice(0, 2);
    const g = clean.slice(2, 4);
    const b = clean.slice(4, 6);
    return { assColor: `&H00${b}${g}${r}`.toUpperCase(), alphaByte: defaultAlphaByte };
  }
  if (/^[0-9a-f]{8}$/i.test(clean)) {
    const r = clean.slice(0, 2);
    const g = clean.slice(2, 4);
    const b = clean.slice(4, 6);
    const a = parseInt(clean.slice(6, 8), 16);
    return {
      assColor: `&H00${b}${g}${r}`.toUpperCase(),
      alphaByte: Math.max(0, Math.min(255, 255 - a)),
    };
  }
  return { assColor: '&H000B0C0E', alphaByte: defaultAlphaByte };
}

function hexToAssColor(hex: string, alphaHex = '00'): string {
  const parsed = parseCssColorForAss(hex, 0);
  if (alphaHex === '00') return parsed.assColor;
  return `&H${alphaHex}${parsed.assColor.slice(4)}`.toUpperCase();
}

function escapeAssText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}').replace(/\n/g, '\\N');
}

/**
 * Builds an ASS subtitle file sliced and time-shifted for a specific [windowStartMs, windowEndMs) chunk.
 */
function buildAssSubtitleFile(
  textClips: TimelineClip[],
  outWidth: number,
  outHeight: number,
  windowStartMs: number,
  windowEndMs: number,
  tempDir: string,
  tag: string
): string | null {
  const relevant = textClips.filter(
    (c) =>
      c.textStyle &&
      c.textStyle.text.trim() &&
      c.timelineStartMs < windowEndMs &&
      c.timelineStartMs + c.durationMs > windowStartMs
  );
  if (relevant.length === 0) return null;

  const lines: string[] = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${outWidth}`,
    `PlayResY: ${outHeight}`,
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,Segoe UI,${Math.round(outWidth * 0.058)},&H00FFFFFF,&H0000FFFF,&H0012121A,&H80000000,-1,0,0,0,100,100,0,0,1,4,2,5,40,40,40,1`,
    `Style: Box,Segoe UI,${Math.round(outWidth * 0.058)},&H00FFFFFF,&H0000FFFF,&H480C0D0F,&H80000000,-1,0,0,0,100,100,0,0,3,14,0,5,40,40,40,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const windowDurMs = Math.max(10, windowEndMs - windowStartMs);

  for (const clip of relevant) {
    const st = clip.textStyle!;
    const clippedStartMs = Math.max(0, clip.timelineStartMs - windowStartMs);
    const clippedEndMs = Math.min(windowDurMs, clip.timelineStartMs + clip.durationMs - windowStartMs);
    if (clippedEndMs <= clippedStartMs + 5) continue;

    const start = formatAssTime(clippedStartMs);
    const end = formatAssTime(clippedEndMs);
    // Match compositor.ts center anchor (cx = width * (0.5 + x * 0.5)) so preview and export align 1:1
    const pxX = Math.round(outWidth * Math.max(0.04, Math.min(0.96, 0.5 + clip.transform.x * 0.5)));
    const effYNorm = Math.max(0.04, Math.min(0.96, st.yPos + (clip.transform.y || 0) * 0.5));
    const pxY = Math.round(outHeight * effYNorm);
    const narrowFactor = outWidth < outHeight ? Math.max(0.72, outWidth / (outHeight * 0.72)) : 1;
    const fontSize = Math.max(
      18,
      Math.round((st.fontSize / 1080) * outWidth * clip.transform.scale * narrowFactor)
    );
    const baseCol = hexToAssColor(st.color || '#FFFFFF');
    const accentCol = hexToAssColor(st.accentColor || '#F28C28');
    const hasBoxBg = Boolean(st.backdropEnabled || (st.bgColor && st.bgColor !== 'transparent'));
    const styleName = hasBoxBg ? 'Box' : 'Default';
    const boxParsed = parseCssColorForAss(
      st.backdropEnabled ? (st.backdropColor || '#0C0D0F') : (st.bgColor || '#0C0D0F'),
      36
    );
    const clipOpacity = Math.max(0, Math.min(1, clip.transform.opacity ?? 1));
    const rawBoxAlpha = st.backdropEnabled
      ? Math.max(0, Math.min(1, st.backdropOpacity ?? 0.72))
      : 1 - boxParsed.alphaByte / 255;
    const boxAlphaByte = Math.max(0, Math.min(255, Math.round((1 - rawBoxAlpha * clipOpacity) * 255)));
    const boxPad = Math.max(6, Math.round(((st.backdropPadding ?? 16) / 1080) * outWidth));
    const outlineCol = hasBoxBg
      ? boxParsed.assColor
      : st.strokeWidth && st.strokeWidth > 0.2
        ? hexToAssColor(st.strokeColor || '#0C0D0F')
        : st.preset === 'neon'
          ? accentCol
          : '&H000B0B10';
    const customBord = st.strokeWidth && st.strokeWidth > 0.2 ? Math.round(st.strokeWidth * 1.4) : null;
    const customShad = st.shadowBlur !== undefined ? Math.round(st.shadowBlur * 0.25) : null;
    const borderTag = hasBoxBg
      ? `\\bord${boxPad}\\shad0\\3a&H${boxAlphaByte.toString(16).padStart(2, '0').toUpperCase()}&`
      : customBord !== null || customShad !== null
        ? `\\bord${customBord ?? 3}\\shad${customShad ?? 2}`
        : st.preset === 'karaoke'
          ? '\\bord5\\shad0'
          : st.preset === 'minimal'
            ? '\\bord2\\shad1'
            : '\\bord5\\shad3';
    const rotTag = Math.abs(clip.transform.rotation || 0) > 0.1 ? `\\frz${(-clip.transform.rotation).toFixed(1)}` : '';
    const alphaByte = Math.max(0, Math.min(255, Math.round((1 - clipOpacity) * 255)));
    // Emit \alpha BEFORE borderTag so \3a box translucency is never overwritten by \alpha!
    const alphaTag = alphaByte > 2 ? `\\alpha&H${alphaByte.toString(16).padStart(2, '0').toUpperCase()}&` : '';
    const fadeInMs = clip.fadeInMs > 30 ? Math.min(clip.fadeInMs, Math.floor(clip.durationMs * 0.5)) : 0;
    const fadeOutMs = clip.fadeOutMs > 30 ? Math.min(clip.fadeOutMs, Math.floor(clip.durationMs * 0.5)) : 0;

    // Optional caption animation tags (pop_in / slide_up / slide_down / zoom_out)
    const anim = clip.animation;
    const animInMs = anim?.inType && anim.inType !== 'none'
      ? Math.max(120, Math.min(Math.round(clip.durationMs * 0.6), anim.inDurMs ?? 400))
      : 0;
    const animOutMs = anim?.outType && anim.outType !== 'none'
      ? Math.max(120, Math.min(Math.round(clip.durationMs * 0.6), anim.outDurMs ?? 400))
      : 0;
    let posTag = `\\pos(${pxX},${pxY})`;
    let animTag = '';
    if (animInMs > 0 && anim?.inType === 'pop_in') {
      animTag += `\\fscx76\\fscy76\\t(0,${animInMs},\\fscx100\\fscy100)`;
    } else if (animInMs > 0 && anim?.inType === 'slide_up') {
      posTag = `\\move(${pxX},${Math.round(pxY + outHeight * 0.08)},${pxX},${pxY},0,${animInMs})`;
    } else if (animInMs > 0 && anim?.inType === 'slide_down') {
      posTag = `\\move(${pxX},${Math.round(pxY - outHeight * 0.08)},${pxX},${pxY},0,${animInMs})`;
    }
    if (animOutMs > 0 && anim?.outType === 'zoom_out') {
      const outSt = Math.max(0, Math.round(clippedEndMs - clippedStartMs - animOutMs));
      const outEn = Math.max(outSt + 40, Math.round(clippedEndMs - clippedStartMs));
      animTag += `\\t(${outSt},${outEn},\\fscx74\\fscy74)`;
    }
    const effFadeInMs = Math.max(fadeInMs, animInMs > 0 ? Math.round(animInMs * 0.55) : 0);
    const effFadeOutMs = Math.max(fadeOutMs, animOutMs > 0 ? animOutMs : 0);

    const timedWords =
      (st.preset === 'hormozi' || st.preset === 'karaoke')
        ? Array.isArray(st.words) && st.words.length > 0
          ? st.words
          : st.text
              .split(/\s+/)
              .filter(Boolean)
              .map((word, idx, arr) => ({
                word,
                startMs: clip.timelineStartMs + (idx / Math.max(1, arr.length)) * clip.durationMs,
                endMs: clip.timelineStartMs + ((idx + 1) / Math.max(1, arr.length)) * clip.durationMs,
              }))
        : null;
    const useKaraokeWords = Boolean(timedWords && timedWords.length > 0);

    const fnTag = st.fontFamily ? `\\fn${st.fontFamily.replace(/[{}]/g, '')}` : '';

    if (useKaraokeWords && timedWords) {
      // Absolute boundaries handle gaps and render ranges starting halfway
      // through a word. ASS karaoke tags otherwise accumulate highlights.
      const from = windowStartMs + clippedStartMs;
      const to = windowStartMs + clippedEndMs;
      const edges = new Set([from, to]);
      for (const word of timedWords) {
        if (word.startMs > from && word.startMs < to) edges.add(word.startMs);
        if (st.preset !== 'karaoke' && word.endMs > from && word.endMs < to) edges.add(word.endMs);
      }
      const times = [...edges].sort((a, b) => a - b);
      const activeCol = hexToAssColor(captionAccent(st));
      for (let i = 0; i + 1 < times.length; i++) {
        const a = formatAssTime(times[i] - windowStartMs);
        const b = formatAssTime(times[i + 1] - windowStartMs);
        if (a === b) continue;
        // Apply fade-in ONLY on the opening slice and fade-out ONLY on the closing slice (prevents per-word flicker!)
        const sliceDurMs = Math.max(10, times[i + 1] - times[i]);
        const sliceFadIn = i === 0 && times[i] <= clip.timelineStartMs + 5 ? Math.min(effFadeInMs, sliceDurMs) : 0;
        const sliceFadOut =
          i === times.length - 2 && times[i + 1] >= clip.timelineStartMs + clip.durationMs - 5
            ? Math.min(effFadeOutMs, sliceDurMs)
            : 0;
        const sliceFadTag = sliceFadIn > 0 || sliceFadOut > 0 ? `\\fad(${sliceFadIn},${sliceFadOut})` : '';
        const tags = `{${fnTag}\\an5\\pos(${pxX},${pxY})\\fs${fontSize}\\b${st.bold ? 1 : 0}\\3c${outlineCol}${alphaTag}${borderTag}${rotTag}${sliceFadTag}}`;
        const text = timedWords
          .map((w) => {
            const col = captionWordActive(st, w, times[i]) ? activeCol : baseCol;
            return '{\\1c' + col + '}' + escapeAssText(st.uppercase ? w.word.toUpperCase() : w.word);
          })
          .join(' ');
        lines.push(`Dialogue: 0,${a},${b},${styleName},,0,0,0,,` + tags + text);
      }
    } else {
      const rawText = st.uppercase ? st.text.toUpperCase() : st.text;
      const text = escapeAssText(rawText);
      const fadTag = effFadeInMs > 0 || effFadeOutMs > 0 ? `\\fad(${effFadeInMs},${effFadeOutMs})` : '';
      const tagStr = `{${fnTag}\\an5${posTag}\\fs${fontSize}\\b${st.bold ? 1 : 0}\\c${baseCol}\\3c${outlineCol}${alphaTag}${borderTag}${rotTag}${animTag}${fadTag}}`;
      lines.push(`Dialogue: 0,${start},${end},${styleName},,0,0,0,,${tagStr}${text}`);
    }
  }

  const assPath = path.join(tempDir, `sub-${tag}.ass`);
  fs.writeFileSync(assPath, lines.join('\n'), 'utf8');
  return assPath;
}

function escapeFfmpegFilterPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

let cachedRubberbandSupport: { bin: string; ok: boolean } | null = null;

function hasRubberbandFilter(ffmpegBin: string): boolean {
  if (cachedRubberbandSupport && cachedRubberbandSupport.bin === ffmpegBin) {
    return cachedRubberbandSupport.ok;
  }
  try {
    const out = execFileSync(ffmpegBin, ['-hide_banner', '-filters'], {
      encoding: 'utf8',
      timeout: 4000,
      windowsHide: true,
    });
    const ok = /\brubberband\b/.test(out);
    cachedRubberbandSupport = { bin: ffmpegBin, ok };
    return ok;
  } catch {
    cachedRubberbandSupport = { bin: ffmpegBin, ok: false };
    return false;
  }
}

function buildAudioSpeedFilter(speed: number, pitchLock: boolean, ffmpegBin: string, sampleRate: number): string {
  const clamped = Math.max(0.25, Math.min(8, speed));
  if (!pitchLock) {
    // Classic varispeed (pitch changes with speed): normalize to target sampleRate first
    // so non-48kHz sources (44.1kHz, 22.05kHz, 16kHz) never desync A/V duration.
    return `aresample=${sampleRate},asetrate=${Math.round(sampleRate * clamped)},aresample=${sampleRate}`;
  }
  if (hasRubberbandFilter(ffmpegBin)) {
    return `rubberband=tempo=${clamped.toFixed(4)}:pitch=1.0`;
  }
  return buildAtempoChain(clamped);
}

function buildAtempoChain(speed: number): string {
  const filters: string[] = [];
  let rem = Math.max(0.025, Math.min(32, speed));
  while (rem > 2.0) {
    filters.push('atempo=2.0');
    rem /= 2.0;
  }
  while (rem < 0.5) {
    filters.push('atempo=0.5');
    rem /= 0.5;
  }
  filters.push(`atempo=${rem.toFixed(4)}`);
  return filters.join(',');
}

function ffmpegBlendMode(mode?: string): string | null {
  switch (mode) {
    case 'screen':
      return 'screen';
    case 'add':
      return 'addition';
    case 'multiply':
      return 'multiply';
    case 'overlay':
      return 'overlay';
    case 'soft-light':
      return 'softlight';
    case 'lighten':
      return 'lighten';
    default:
      return null;
  }
}

function hasAdjustmentSpatialTransform(clip: TimelineClip): boolean {
  const tr = clip.transform;
  const hasCrop =
    (tr.cropTop || 0) + (tr.cropBottom || 0) + (tr.cropLeft || 0) + (tr.cropRight || 0) > 0.002;
  const hasKf = Boolean(
    (clip.keyframes?.scale && clip.keyframes.scale.length > 0) ||
      (clip.keyframes?.x && clip.keyframes.x.length > 0) ||
      (clip.keyframes?.y && clip.keyframes.y.length > 0) ||
      (clip.keyframes?.rotation && clip.keyframes.rotation.length > 0)
  );
  return (
    Math.abs(tr.scale - 1) > 0.005 ||
    Math.abs(tr.x) > 0.002 ||
    Math.abs(tr.y) > 0.002 ||
    Math.abs(tr.rotation) > 0.1 ||
    Boolean(tr.flipH) ||
    Boolean(tr.flipV) ||
    hasCrop ||
    hasKf
  );
}

function isNvencRuntimeError(stderr: string): boolean {
  return /nvenc|cuda|cuvid|hwaccel|scale_cuda|overlay_cuda|hwupload_cuda|OpenEncodeSession|InitializeEncoder|No capable devices|incompatible client key|Cannot load nvcuda|nvEnc|out of memory.*cuda/i.test(
    stderr
  );
}

function isVulkanRuntimeError(stderr: string): boolean {
  return /vulkan|libplacebo|vkCreate|VK_ERROR|custom_shader|hwupload|hwdownload|Failed to create Vulkan/i.test(
    stderr
  );
}

const NVDEC_SAFE_CODECS = new Set(['h264', 'hevc', 'h265', 'av1', 'vp9', 'mpeg2video', 'mpeg4']);

function isNvdecSafeAsset(asset: MediaAsset | null): boolean {
  if (!asset || asset.kind !== 'video') return false;
  const ext = path.extname(asset.filePath).toLowerCase();
  if (ext === '.webm') return false; // Preserve VP8/VP9 alpha transparency on software decoder
  const codec = (asset.codec || '').toLowerCase();
  if (!NVDEC_SAFE_CODECS.has(codec)) return false;
  if (asset.pixFmt && /yuva|rgba|bgra|argb|abgr|gbrp/i.test(asset.pixFmt)) return false;
  return true;
}

function buildColorFilters(color: ClipColor, skipVignette = false): string[] {
  if (!color.enabled) return [];
  const k = Math.max(0, Math.min(1, color.intensity ?? 1));
  let b = color.brightness + (color.highlights || 0) * 0.12 + (color.shadows || 0) * 0.1;
  let c =
    1 +
    color.contrast +
    ((color.highlights || 0) - (color.shadows || 0)) * 0.15 -
    (color.fadedFilm || 0) * 0.2;
  let s = 1 + color.saturation + (color.vibrance || 0) * 0.65 + (color.colorDensity || 0) * 0.14;

  if (color.look === 'vivid') {
    c += 0.12 * k;
    s += 0.3 * k;
  } else if (color.look === 'cinema') {
    c += 0.15 * k;
    s -= 0.14 * k;
  } else if (color.look === 'moody') {
    b -= 0.05 * k;
    c += 0.2 * k;
    s -= 0.25 * k;
  } else if (color.look === 'warm') {
    b += 0.02 * k;
    s += 0.14 * k;
  } else if (color.look === 'teal_orange') {
    c += 0.14 * k;
    s += 0.16 * k;
  } else if (color.look === 'film_fade') {
    b += 0.04 * k;
    c -= 0.12 * k;
    s -= 0.14 * k;
  } else if (color.look === 'bw') {
    s = Math.max(0, 1 - k);
    c += 0.18 * k;
  }

  const out: string[] = [];
  if (Math.abs(b) > 0.005 || Math.abs(c - 1) > 0.005 || Math.abs(s - 1) > 0.005) {
    out.push(`eq=brightness=${b.toFixed(3)}:contrast=${c.toFixed(3)}:saturation=${Math.max(0, s).toFixed(3)}`);
  }
  const temp = (color.temperature || 0) + (color.look === 'warm' ? 0.25 * k : 0);
  const tint = color.tint || 0;
  const rs = Math.max(-0.9, Math.min(0.9, (color.liftR || 0) * 0.75));
  const gs = Math.max(-0.9, Math.min(0.9, (color.liftG || 0) * 0.75));
  const bs = Math.max(-0.9, Math.min(0.9, (color.liftB || 0) * 0.75 + (color.look === 'teal_orange' ? 0.14 * k : 0)));
  const rm = Math.max(-0.9, Math.min(0.9, temp * 0.14 + (color.look === 'teal_orange' ? 0.08 * k : 0) + (color.gammaR || 0) * 0.8));
  const gm = Math.max(-0.9, Math.min(0.9, -tint * 0.12 + (color.gammaG || 0) * 0.8));
  const bm = Math.max(-0.9, Math.min(0.9, -temp * 0.14 + (color.gammaB || 0) * 0.8));
  const rh = Math.max(-0.9, Math.min(0.9, (color.gainR || 0) * 0.75));
  const gh = Math.max(-0.9, Math.min(0.9, (color.gainG || 0) * 0.75));
  const bh = Math.max(-0.9, Math.min(0.9, (color.gainB || 0) * 0.75));
  if (
    Math.abs(rs) > 0.01 || Math.abs(gs) > 0.01 || Math.abs(bs) > 0.01 ||
    Math.abs(rm) > 0.01 || Math.abs(gm) > 0.01 || Math.abs(bm) > 0.01 ||
    Math.abs(rh) > 0.01 || Math.abs(gh) > 0.01 || Math.abs(bh) > 0.01
  ) {
    out.push(
      `colorbalance=rs=${rs.toFixed(3)}:gs=${gs.toFixed(3)}:bs=${bs.toFixed(3)}:rm=${rm.toFixed(3)}:gm=${gm.toFixed(3)}:bm=${bm.toFixed(3)}:rh=${rh.toFixed(3)}:gh=${gh.toFixed(3)}:bh=${bh.toFixed(3)}`
    );
  }
  const dens = Math.max(-0.5, Math.min(1, color.colorDensity || 0));
  if (Math.abs(dens) > 0.015) {
    const kDens = (dens * 0.44 / 255).toFixed(6);
    const scaleExpr = `clip(1-${kDens}*(max(r(X,Y),max(g(X,Y),b(X,Y)))-min(r(X,Y),min(g(X,Y),b(X,Y)))),0.42,1.38)`;
    out.push(
      `format=gbrap,geq=r='clip(r(X,Y)*${scaleExpr},0,255)':g='clip(g(X,Y)*${scaleExpr},0,255)':b='clip(b(X,Y)*${scaleExpr},0,255)':a='alpha(X,Y)'`
    );
  }
  if ((color.sharpen || 0) > 0.04) {
    const amt = (color.sharpen * 1.4).toFixed(2);
    out.push(`unsharp=5:5:${amt}:5:5:0.0`);
  }
  if (!skipVignette && (color.vignette || 0) > 0.02) {
    const angle = (0.3 + color.vignette * 0.9).toFixed(3);
    out.push(`vignette=angle=${angle}`);
  }
  return out;
}

/**
 * Generates a cached 128x128 RGBA radial vignette PAM matching FFmpeg's vignette=angle=... falloff.
 * Compositing this via overlay_cuda or overlay=format=yuv420 is ~10x faster than CPU trig vignette at 4K60.
 */
function buildVignettePamFile(
  strength: number,
  tempDir: string,
  cache: Map<string, string>
): string | null {
  if (!strength || strength <= 0.02) return null;
  const key = strength.toFixed(3);
  const existing = cache.get(key);
  if (existing && fs.existsSync(existing)) return existing;

  const W = 128;
  const H = 128;
  const angle = Math.min(Math.PI / 2 - 0.01, 0.3 + strength * 0.9);
  const header = Buffer.from(
    `P7\nWIDTH ${W}\nHEIGHT ${H}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`,
    'ascii'
  );
  const pixels = Buffer.alloc(W * H * 4);
  const maxDist = Math.hypot(0.5, 0.5);

  for (let y = 0; y < H; y++) {
    const dy = y / (H - 1) - 0.5;
    for (let x = 0; x < W; x++) {
      const dx = x / (W - 1) - 0.5;
      const d = Math.min(1, Math.hypot(dx, dy) / maxDist);
      const c = Math.cos(d * angle);
      const factor = c * c * c * c;
      const alpha = Math.max(0, Math.min(1, 1 - factor));
      const off = (y * W + x) * 4;
      pixels[off] = 0;
      pixels[off + 1] = 0;
      pixels[off + 2] = 0;
      pixels[off + 3] = Math.round(alpha * 255);
    }
  }

  const pamPath = path.join(tempDir, `vignette-${key.replace('.', '_')}.pam`);
  fs.writeFileSync(pamPath, Buffer.concat([header, pixels]));
  cache.set(key, pamPath);
  return pamPath;
}

/**
 * Pre-blends a .cube 3D LUT against the identity cube at `intensity` (0..1) in ~2ms.
 * Eliminates FFmpeg's CPU-bound split=2 + blend=all_expr (3.6 fps at 4K60 -> 20+ fps single lut3d!).
 */
function buildBlendedCubeLutFile(
  srcLutPath: string,
  intensity: number,
  tempDir: string,
  cache: Map<string, string | null>
): string | null {
  const k = Math.max(0, Math.min(1, intensity));
  if (k >= 0.98) return srcLutPath;
  const key = `${srcLutPath}|${k.toFixed(3)}`;
  if (cache.has(key)) return cache.get(key) ?? null;

  try {
    const raw = fs.readFileSync(srcLutPath, 'utf8');
    const lines = raw.split(/\r?\n/);
    let size = 0;
    let minR = 0, minG = 0, minB = 0;
    let maxR = 1, maxG = 1, maxB = 1;
    const triplets: number[] = [];

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('LUT_3D_SIZE')) {
        size = parseInt(line.split(/\s+/)[1], 10) || 0;
        continue;
      }
      if (line.startsWith('LUT_1D_SIZE')) {
        cache.set(key, null);
        return null;
      }
      if (line.startsWith('DOMAIN_MIN')) {
        const p = line.split(/\s+/);
        minR = parseFloat(p[1]) || 0;
        minG = parseFloat(p[2]) || 0;
        minB = parseFloat(p[3]) || 0;
        continue;
      }
      if (line.startsWith('DOMAIN_MAX')) {
        const p = line.split(/\s+/);
        maxR = parseFloat(p[1]) || 1;
        maxG = parseFloat(p[2]) || 1;
        maxB = parseFloat(p[3]) || 1;
        continue;
      }
      if (/^[+-]?(\d+\.?\d*|\.\d+)/.test(line)) {
        const p = line.split(/\s+/);
        if (p.length >= 3) {
          const r = parseFloat(p[0]);
          const g = parseFloat(p[1]);
          const b = parseFloat(p[2]);
          if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
            triplets.push(r, g, b);
          }
        }
      }
    }

    const expected = size * size * size;
    if (size < 2 || size > 129 || triplets.length !== expected * 3) {
      cache.set(key, null);
      return null;
    }

    const outLines: string[] = [
      `LUT_3D_SIZE ${size}`,
      `DOMAIN_MIN ${minR} ${minG} ${minB}`,
      `DOMAIN_MAX ${maxR} ${maxG} ${maxB}`,
    ];
    const inv = 1 / (size - 1);
    const invK = 1 - k;
    let idx = 0;
    for (let bi = 0; bi < size; bi++) {
      const idB = minB + bi * inv * (maxB - minB);
      for (let gi = 0; gi < size; gi++) {
        const idG = minG + gi * inv * (maxG - minG);
        for (let ri = 0; ri < size; ri++) {
          const idR = minR + ri * inv * (maxR - minR);
          const r = idR * invK + triplets[idx++] * k;
          const g = idG * invK + triplets[idx++] * k;
          const b = idB * invK + triplets[idx++] * k;
          outLines.push(`${r.toFixed(6)} ${g.toFixed(6)} ${b.toFixed(6)}`);
        }
      }
    }

    const outPath = path.join(tempDir, `lut-blended-${cache.size}-${Math.round(k * 1000)}.cube`);
    fs.writeFileSync(outPath, outLines.join('\n'), 'utf8');
    cache.set(key, outPath);
    return outPath;
  } catch {
    cache.set(key, null);
    return null;
  }
}

/**
 * Compiles a .cube 3D LUT (+ intensity + optional radial vignette) into a 16-bit rgba16 Vulkan
 * libplacebo .hook GPU shader (Premiere COMPOP_LUT3D equivalent: 1 hardware 3D texture fetch/pixel!).
 */
function buildPlaceboLutHookFile(
  srcLutPath: string,
  intensity: number,
  vignetteStrength: number,
  tempDir: string,
  cache: Map<string, string | null>
): string | null {
  const k = Math.max(0, Math.min(1, intensity));
  const vig = vignetteStrength > 0.02 ? vignetteStrength : 0;
  const key = `${srcLutPath}|${k.toFixed(3)}|${vig.toFixed(3)}`;
  if (cache.has(key)) return cache.get(key) ?? null;

  try {
    const raw = fs.readFileSync(srcLutPath, 'utf8');
    const lines = raw.split(/\r?\n/);
    let size = 0;
    let minR = 0, minG = 0, minB = 0;
    let maxR = 1, maxG = 1, maxB = 1;
    const triplets: number[] = [];

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('LUT_3D_SIZE')) {
        size = parseInt(line.split(/\s+/)[1], 10) || 0;
        continue;
      }
      if (line.startsWith('LUT_1D_SIZE')) {
        cache.set(key, null);
        return null;
      }
      if (line.startsWith('DOMAIN_MIN')) {
        const p = line.split(/\s+/);
        minR = parseFloat(p[1]) || 0;
        minG = parseFloat(p[2]) || 0;
        minB = parseFloat(p[3]) || 0;
        continue;
      }
      if (line.startsWith('DOMAIN_MAX')) {
        const p = line.split(/\s+/);
        maxR = parseFloat(p[1]) || 1;
        maxG = parseFloat(p[2]) || 1;
        maxB = parseFloat(p[3]) || 1;
        continue;
      }
      if (/^[+-]?(\d+\.?\d*|\.\d+)/.test(line)) {
        const p = line.split(/\s+/);
        if (p.length >= 3) {
          const r = parseFloat(p[0]);
          const g = parseFloat(p[1]);
          const b = parseFloat(p[2]);
          if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
            triplets.push(r, g, b);
          }
        }
      }
    }

    const expected = size * size * size;
    if (size < 2 || size > 65 || triplets.length !== expected * 3) {
      cache.set(key, null);
      return null;
    }

    // Pack as 16-bit RGBA16 little-endian texture with intensity pre-blended against identity
    const buf = Buffer.alloc(expected * 8);
    const inv = 1 / (size - 1);
    const invK = 1 - k;
    let ti = 0;
    let biOff = 0;
    for (let bi = 0; bi < size; bi++) {
      const idB = minB + bi * inv * (maxB - minB);
      for (let gi = 0; gi < size; gi++) {
        const idG = minG + gi * inv * (maxG - minG);
        for (let ri = 0; ri < size; ri++) {
          const idR = minR + ri * inv * (maxR - minR);
          const r = idR * invK + triplets[ti++] * k;
          const g = idG * invK + triplets[ti++] * k;
          const b = idB * invK + triplets[ti++] * k;
          buf.writeUInt16LE(Math.max(0, Math.min(65535, Math.round(r * 65535))), biOff);
          buf.writeUInt16LE(Math.max(0, Math.min(65535, Math.round(g * 65535))), biOff + 2);
          buf.writeUInt16LE(Math.max(0, Math.min(65535, Math.round(b * 65535))), biOff + 4);
          buf.writeUInt16LE(65535, biOff + 6);
          biOff += 8;
        }
      }
    }

    const vigCode =
      vig > 0.02
        ? [
            '  vec2 uv = HOOKED_pos - vec2(0.5);',
            '  float d = min(1.0, length(uv) / 0.70710678);',
            `  float cs = cos(d * ${Math.min(Math.PI / 2 - 0.01, 0.3 + vig * 0.9).toFixed(4)});`,
            '  graded *= (cs * cs * cs * cs);',
          ].join('\n')
        : '';

    const domScale =
      minR !== 0 || minG !== 0 || minB !== 0 || maxR !== 1 || maxG !== 1 || maxB !== 1
        ? `  rgb = clamp((rgb - vec3(${minR.toFixed(5)},${minG.toFixed(5)},${minB.toFixed(5)})) / vec3(${Math.max(0.0001, maxR - minR).toFixed(5)},${Math.max(0.0001, maxG - minG).toFixed(5)},${Math.max(0.0001, maxB - minB).toFixed(5)}), 0.0, 1.0);`
        : '  rgb = clamp(rgb, 0.0, 1.0);';

    const hookSource = [
      '//!HOOK MAIN',
      '//!BIND HOOKED',
      '//!BIND SDC_LUT3D',
      'vec4 hook() {',
      '  vec4 c = HOOKED_texOff(0);',
      '  vec3 rgb = c.rgb;',
      domScale,
      `  vec3 coord = (rgb * ${(size - 1).toFixed(1)} + 0.5) / ${size.toFixed(1)};`,
      '  vec3 graded = texture(SDC_LUT3D, coord).rgb;',
      vigCode,
      '  return vec4(graded, c.a);',
      '}',
      '',
      '//!TEXTURE SDC_LUT3D',
      `//!SIZE ${size} ${size} ${size}`,
      '//!FORMAT rgba16',
      '//!FILTER LINEAR',
      buf.toString('hex'),
    ]
      .filter((s) => s !== '')
      .join('\n');

    const hookPath = path.join(tempDir, `placebo-lut-${cache.size}.hook`);
    fs.writeFileSync(hookPath, hookSource, 'utf8');
    cache.set(key, hookPath);
    return hookPath;
  } catch {
    cache.set(key, null);
    return null;
  }
}

function buildGradientPamFile(id: GradientOverlayId, opacity: number, tempDir: string, tag: string): string | null {
  if (!id || id === 'none' || opacity <= 0.01) return null;
  const W = 64;
  const H = 64;
  const op = Math.max(0, Math.min(0.95, opacity));
  const header = Buffer.from(
    `P7\nWIDTH ${W}\nHEIGHT ${H}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`,
    'ascii'
  );
  const pixels = Buffer.alloc(W * H * 4);

  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

  for (let y = 0; y < H; y++) {
    const ny = y / (H - 1);
    for (let x = 0; x < W; x++) {
      const nx = x / (W - 1);
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      if (id === 'noir_bottom') {
        const t = clamp01((ny - 0.45) / 0.55);
        a = t * 0.92 * op;
      } else if (id === 'teal_cinema') {
        const t = clamp01((nx + ny) * 0.5);
        r = lerp(14, 242, t);
        g = lerp(165, 140, t);
        b = lerp(233, 40, t);
        a = 0.42 * op;
      } else if (id === 'sunset') {
        const t = clamp01((nx + ny) * 0.5);
        if (t < 0.55) {
          const u = t / 0.55;
          r = lerp(249, 236, u);
          g = lerp(115, 72, u);
          b = lerp(22, 153, u);
          a = lerp(0.5, 0.3, u) * op;
        } else {
          const u = (t - 0.55) / 0.45;
          r = lerp(236, 15, u);
          g = lerp(72, 23, u);
          b = lerp(153, 42, u);
          a = lerp(0.3, 0.42, u) * op;
        }
      } else if (id === 'amber_glow') {
        const dx = nx - 0.2;
        const dy = ny - 0.15;
        const d = clamp01(Math.hypot(dx, dy) / 0.9);
        if (d < 0.55) {
          const u = d / 0.55;
          r = lerp(255, 242, u);
          g = lerp(190, 140, u);
          b = lerp(118, 40, u);
          a = lerp(0.65, 0.24, u) * op;
        } else {
          const u = (d - 0.55) / 0.45;
          r = 242;
          g = 140;
          b = 40;
          a = lerp(0.24, 0, u) * op;
        }
      }

      const off = (y * W + x) * 4;
      pixels[off] = Math.round(r);
      pixels[off + 1] = Math.round(g);
      pixels[off + 2] = Math.round(b);
      pixels[off + 3] = Math.round(clamp01(a) * 255);
    }
  }

  const pamPath = path.join(tempDir, `grad-${tag}.pam`);
  fs.writeFileSync(pamPath, Buffer.concat([header, pixels]));
  return pamPath;
}

/**
 * Generates a crisp 256x256 grayscale PGM feathered alpha mask matching Canvas2D applyFeatheredMaskToScratch()
 * for fast 1:1 FFmpeg alphamerge export on Video, Image, and Adjustment Layers!
 */
function buildMaskPgmFile(
  mask: ClipMask,
  outW: number,
  outH: number,
  tempDir: string,
  tag: string
): string | null {
  if (!mask || mask.shape === 'none') return null;
  const W = 256;
  const H = 256;
  const header = Buffer.from(`P5\n${W} ${H}\n255\n`, 'ascii');
  const pixels = Buffer.alloc(W * H);

  const cx = 0.5 + (mask.x || 0);
  const cy = 0.5 + (mask.y || 0);
  const rx = Math.max(0.04, (mask.width || 0.65) * 0.5);
  const ry = Math.max(0.04, (mask.height || 0.65) * 0.5);
  const aspect = outW / Math.max(1, outH);
  const rad = -((mask.rotation || 0) * Math.PI) / 180;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);
  const feather = Math.max(0.004, (mask.feather || 0) * 0.45);

  const smoothstep = (e0: number, e1: number, v: number) => {
    const t = Math.max(0, Math.min(1, (v - e0) / Math.max(0.0001, e1 - e0)));
    return t * t * (3 - 2 * t);
  };

  for (let py = 0; py < H; py++) {
    const ny = py / (H - 1);
    for (let px = 0; px < W; px++) {
      const nx = px / (W - 1);
      // Aspect-corrected rotation around mask center
      const dx0 = (nx - cx) * aspect;
      const dy0 = ny - cy;
      const dx = (dx0 * cosR - dy0 * sinR) / aspect;
      const dy = dx0 * sinR + dy0 * cosR;

      let alpha = 1;
      if (mask.shape === 'circle') {
        const d = Math.hypot(dx / rx, dy / ry);
        const fNorm = feather / Math.max(0.08, Math.min(rx, ry));
        alpha = 1 - smoothstep(1 - fNorm, 1 + fNorm, d);
      } else if (mask.shape === 'rectangle') {
        const ax = Math.abs(dx) - rx;
        const ay = Math.abs(dy) - ry;
        const sd = Math.max(ax, ay);
        alpha = 1 - smoothstep(-feather, feather, sd);
      } else if (mask.shape === 'linear') {
        alpha = 1 - smoothstep(-feather, feather, dy);
      }

      if (mask.invert) alpha = 1 - alpha;
      pixels[py * W + px] = Math.max(0, Math.min(255, Math.round(alpha * 255)));
    }
  }

  const pgmPath = path.join(tempDir, `mask-${tag}.pgm`);
  fs.writeFileSync(pgmPath, Buffer.concat([header, pixels]));
  return pgmPath;
}

// Evaluate animated masks in normalized canvas coordinates at each output PTS.
// FFmpeg geq registers keep keyframe expressions out of the per-axis expansions.
function animatedMaskFilter(clip: TimelineClip, start: number, aspect: number): string | undefined {
  const m = clip.mask;
  const k = clip.keyframes;
  if (!m || !k || ![k.maskX, k.maskY, k.maskWidth, k.maskHeight, k.maskRotation].some(p => p?.length)) return;
  const value = (prop: keyof typeof k, fallback: number) =>
    buildFfmpegKeyframeExpr(k[prop], start, fallback, v => v, 'T') ?? String(fallback);
  const f = Math.max(0.002, m.feather * 0.5);
  const expr = [
    `st(0,(X/(W-1)-0.5-(${value('maskX', m.x)}))*${aspect})`,
    `st(1,Y/(H-1)-0.5-(${value('maskY', m.y)}))`,
    `st(2,(${value('maskRotation', m.rotation)})*PI/180)`,
    `st(3,(ld(0)*cos(ld(2))+ld(1)*sin(ld(2)))/${aspect})`,
    'st(4,ld(1)*cos(ld(2))-ld(0)*sin(ld(2)))',
    `st(5,clip(${value('maskWidth', m.width)},0.05,1.5)/2)`,
    `st(6,clip(${value('maskHeight', m.height)},0.05,1.5)/2)`,
  ];
  const d = m.shape === 'circle' ? 'hypot(ld(3)/ld(5),ld(4)/ld(6))-1'
    : m.shape === 'linear' ? 'ld(4)' : 'max(abs(ld(3))-ld(5),abs(ld(4))-ld(6))';
  expr.push(`st(7,clip(0.5+(${d})/${m.shape === 'circle' ? 4*f : 2*f},0,1))`);
  const edge = 'ld(7)*ld(7)*(3-2*ld(7))';
  expr.push(`255*(${m.invert ? edge : '1-' + edge})`);
  return `geq=lum='${expr.join(';')}'`;
}

interface ExportChunkSpec {
  index: number;
  startFrame: number;
  endFrame: number;
  frameCount: number;
  startSec: number;
  endSec: number;
  durSec: number;
  startMs: number;
  endMs: number;
}

/**
 * Plans frame-exact video chunks (target ~16s each) aligned away from transitions.
/**
 * Plans frame-exact video chunks with Smart GPU Fast-Path Isolation (micro-chunking).
 * Isolates brief dissolves, fades, captions, and keyframed zooms into tight micro-chunks
 * so long clean clip bodies run on the Pure Vulkan / Zero-Copy CUDA GPU fast path (~1.05x-1.8x real-time)!
 */
function planExportChunks(
  rangeStartSec: number,
  rangeEndSec: number,
  fps: number,
  visualClips: TimelineClip[],
  textClips: TimelineClip[] = [],
  enableGpuIsolation = false
): ExportChunkSpec[] {
  const totalStartFrame = Math.max(0, Math.round(rangeStartSec * fps));
  const totalEndFrame = Math.max(totalStartFrame + 1, Math.round(rangeEndSec * fps));
  const totalFrames = totalEndFrame - totalStartFrame;
  const totalDurSec = totalFrames / fps;

  const clipsInRange = visualClips.filter((c) => {
    const endSec = (c.timelineStartMs + c.durationMs) / 1000;
    const startSec = c.timelineStartMs / 1000;
    return startSec < rangeEndSec && endSec > rangeStartSec;
  });

  // ── Smart GPU Fast-Path Isolation (Micro-Chunking around Dissolves, Fades & Captions) ──
  if (enableGpuIsolation && totalDurSec > 10 && clipsInRange.length > 0) {
    const heavyRaw: Array<{ start: number; end: number }> = [];
    const cleanCuts: number[] = [];

    const clampRange = (s: number, e: number) => {
      const cs = Math.max(rangeStartSec, s);
      const ce = Math.min(rangeEndSec, e);
      if (ce > cs + 0.04) heavyRaw.push({ start: cs, end: ce });
    };

    for (const clip of clipsInRange) {
      if (clip.kind === 'adjustment') continue;
      const sSec = clip.timelineStartMs / 1000;
      const eSec = (clip.timelineStartMs + clip.durationMs) / 1000;
      cleanCuts.push(sSec, eSec);

      const hasCpuOnlyFeatures =
        clip.kind !== 'video' ||
        Math.abs(clip.speed - 1) >= 0.005 ||
        Boolean(clip.speedCurve && clip.speedCurve !== 'none') ||
        Boolean(clip.smoothSlowMo) ||
        Boolean(clip.keyframes?.scale && clip.keyframes.scale.length > 1) ||
        Boolean(clip.keyframes?.x && clip.keyframes.x.length > 0) ||
        Boolean(clip.keyframes?.y && clip.keyframes.y.length > 0) ||
        Boolean(clip.keyframes?.rotation && clip.keyframes.rotation.length > 0) ||
        Boolean(clip.keyframes?.opacity && clip.keyframes.opacity.length > 1) ||
        Math.abs(clip.transform.rotation) > 0.1 ||
        clip.transform.opacity < 0.99 ||
        Boolean(clip.mask && clip.mask.shape !== 'none') ||
        Boolean(clip.chromaKey?.enabled) ||
        Boolean(ffmpegBlendMode(clip.transform.blendMode)) ||
        Boolean(
          clip.animation &&
            ((clip.animation.inType && clip.animation.inType !== 'none') ||
              (clip.animation.outType && clip.animation.outType !== 'none') ||
              (clip.animation.comboType && clip.animation.comboType !== 'none'))
        ) ||
        buildColorFilters(clip.color, true).length > 0;

      if (hasCpuOnlyFeatures) {
        clampRange(sSec, eSec);
      } else {
        if (clip.transitionIn && clip.transitionIn.type !== 'none' && clip.transitionIn.durationMs > 30) {
          const trSec = Math.min(clip.durationMs * 0.85, clip.transitionIn.durationMs) / 1000;
          clampRange(sSec - 0.1, sSec + trSec + 0.1);
        }
        const outTail = findOutgoingTransitionTail(clip, visualClips);
        if (outTail && outTail.durationMs > 30) {
          clampRange(eSec - 0.1, eSec + outTail.durationMs / 1000 + 0.1);
        }
        if (clip.fadeInMs > 30) {
          clampRange(sSec - 0.05, sSec + clip.fadeInMs / 1000 + 0.08);
        }
        if (clip.fadeOutMs > 30 && clip.durationMs > clip.fadeOutMs) {
          clampRange(eSec - clip.fadeOutMs / 1000 - 0.08, eSec + 0.05);
        }
      }
    }

    for (const tc of textClips) {
      if (!tc.textStyle?.text?.trim()) continue;
      const tStart = tc.timelineStartMs / 1000;
      const tEnd = (tc.timelineStartMs + tc.durationMs) / 1000;
      if (tStart < rangeEndSec && tEnd > rangeStartSec) {
        clampRange(tStart - 0.05, tEnd + 0.05);
      }
    }

    // Merge overlapping or very close (< 3.0s gap) heavy windows so we never spawn micro-gaps
    const MIN_CLEAN_GAP_SEC = 3.0;
    heavyRaw.sort((a, b) => a.start - b.start);
    const mergedHeavy: Array<{ start: number; end: number }> = [];
    for (const w of heavyRaw) {
      const last = mergedHeavy[mergedHeavy.length - 1];
      if (!last || w.start > last.end + MIN_CLEAN_GAP_SEC) {
        mergedHeavy.push({ start: w.start, end: w.end });
      } else {
        last.end = Math.max(last.end, w.end);
      }
    }

    // Only engage micro-chunking when it actually exposes substantial clean GPU body stretches (>= 3.5s)
    const hasUsefulCleanRun =
      mergedHeavy.length > 0 &&
      (mergedHeavy[0].start - rangeStartSec >= 3.5 ||
        rangeEndSec - mergedHeavy[mergedHeavy.length - 1].end >= 3.5 ||
        mergedHeavy.some((w, i) => i > 0 && w.start - mergedHeavy[i - 1].end >= 3.5));

    if (hasUsefulCleanRun) {
      const rawBoundaries = new Set<number>([totalStartFrame, totalEndFrame]);
      const isInsideHeavy = (sec: number) => mergedHeavy.some((w) => sec > w.start + 0.05 && sec < w.end - 0.05);

      for (const w of mergedHeavy) {
        rawBoundaries.add(Math.max(totalStartFrame, Math.min(totalEndFrame, Math.round(w.start * fps))));
        rawBoundaries.add(Math.max(totalStartFrame, Math.min(totalEndFrame, Math.round(w.end * fps))));
      }
      for (const cut of cleanCuts) {
        if (cut > rangeStartSec + 0.5 && cut < rangeEndSec - 0.5 && !isInsideHeavy(cut)) {
          rawBoundaries.add(Math.max(totalStartFrame, Math.min(totalEndFrame, Math.round(cut * fps))));
        }
      }

      const sorted = Array.from(rawBoundaries).sort((a, b) => a - b);
      // Remove tiny slivers (< 0.4s) unless it's the whole export
      const filtered: number[] = [sorted[0]];
      const minFrames = Math.max(1, Math.round(0.4 * fps));
      for (let i = 1; i < sorted.length; i++) {
        const f = sorted[i];
        if (i === sorted.length - 1) {
          if (f - filtered[filtered.length - 1] < minFrames && filtered.length > 1) {
            filtered[filtered.length - 1] = f;
          } else if (f > filtered[filtered.length - 1]) {
            filtered.push(f);
          }
        } else if (f - filtered[filtered.length - 1] >= minFrames) {
          filtered.push(f);
        }
      }

      // Split any overly long segment (> 24s clean or > 14s heavy) into bounded sub-chunks
      const finalChunks: ExportChunkSpec[] = [];
      for (let i = 0; i < filtered.length - 1; i++) {
        const segStart = filtered[i];
        const segEnd = filtered[i + 1];
        if (segEnd <= segStart) continue;
        const midSec = ((segStart + segEnd) * 0.5) / fps;
        const segIsHeavy = mergedHeavy.some((w) => midSec >= w.start && midSec <= w.end);
        const maxSegSec = segIsHeavy ? 14 : 24;
        const segDurSec = (segEnd - segStart) / fps;
        const parts = Math.max(1, Math.ceil(segDurSec / maxSegSec));
        for (let p = 0; p < parts; p++) {
          const cf = p === 0 ? segStart : Math.round(segStart + ((segEnd - segStart) * p) / parts);
          const nf = p === parts - 1 ? segEnd : Math.round(segStart + ((segEnd - segStart) * (p + 1)) / parts);
          if (nf <= cf) continue;
          const fc = nf - cf;
          finalChunks.push({
            index: finalChunks.length,
            startFrame: cf,
            endFrame: nf,
            frameCount: fc,
            startSec: cf / fps,
            endSec: nf / fps,
            durSec: fc / fps,
            startMs: (cf / fps) * 1000,
            endMs: (nf / fps) * 1000,
          });
        }
      }
      if (finalChunks.length > 0) return finalChunks;
    }
  }

  // Use single chunk only for short timelines with few clips; chunk everything else!
  if (totalDurSec <= 22 && clipsInRange.length <= 6) {
    return [
      {
        index: 0,
        startFrame: totalStartFrame,
        endFrame: totalEndFrame,
        frameCount: totalFrames,
        startSec: totalStartFrame / fps,
        endSec: totalEndFrame / fps,
        durSec: totalFrames / fps,
        startMs: (totalStartFrame / fps) * 1000,
        endMs: (totalEndFrame / fps) * 1000,
      },
    ];
  }

  // Protected intervals where a visual transition is active so we never split mid-transition
  const protectedWindows: Array<{ start: number; end: number }> = [];
  const candidateCuts: number[] = [];

  for (const clip of clipsInRange) {
    if (clip.kind === 'adjustment') continue;
    const sSec = clip.timelineStartMs / 1000;
    const eSec = (clip.timelineStartMs + clip.durationMs) / 1000;
    candidateCuts.push(sSec, eSec);

    if (clip.transitionIn && clip.transitionIn.type !== 'none' && clip.transitionIn.durationMs > 30) {
      const trSec = Math.min(clip.durationMs * 0.85, clip.transitionIn.durationMs) / 1000;
      protectedWindows.push({ start: sSec - 0.08, end: sSec + trSec + 0.08 });
    }
    const outTail = findOutgoingTransitionTail(clip, visualClips);
    if (outTail && outTail.durationMs > 30) {
      protectedWindows.push({ start: eSec - 0.08, end: eSec + outTail.durationMs / 1000 + 0.08 });
    }
  }

  const isInsideProtected = (sec: number): { inside: boolean; safeAfter: number } => {
    for (const w of protectedWindows) {
      if (sec > w.start && sec < w.end) {
        return { inside: true, safeAfter: w.end + 0.04 };
      }
    }
    return { inside: false, safeAfter: sec };
  };

  const TARGET_CHUNK_SEC = 16;
  const MIN_TAIL_SEC = 4.5;
  const chunks: ExportChunkSpec[] = [];
  let curFrame = totalStartFrame;

  while (curFrame < totalEndFrame) {
    const curSec = curFrame / fps;
    const remainingSec = (totalEndFrame - curFrame) / fps;

    let nextFrame: number;
    if (remainingSec <= TARGET_CHUNK_SEC + MIN_TAIL_SEC) {
      nextFrame = totalEndFrame;
    } else {
      let targetSec = curSec + TARGET_CHUNK_SEC;

      // Prefer snapping to an existing clip boundary within ±3.5s if it's outside any transition
      let bestCut: number | null = null;
      let bestDist = 3.5;
      for (const cut of candidateCuts) {
        if (cut <= curSec + 6 || cut >= rangeEndSec - MIN_TAIL_SEC) continue;
        const d = Math.abs(cut - targetSec);
        if (d < bestDist && !isInsideProtected(cut).inside) {
          bestDist = d;
          bestCut = cut;
        }
      }
      if (bestCut !== null) {
        targetSec = bestCut;
      } else {
        // Nudge past any active transition window
        for (let tries = 0; tries < 4; tries++) {
          const check = isInsideProtected(targetSec);
          if (!check.inside) break;
          targetSec = check.safeAfter;
        }
      }

      nextFrame = Math.min(totalEndFrame, Math.max(curFrame + Math.round(4 * fps), Math.round(targetSec * fps)));
      // Avoid leaving a tiny sliver chunk at the end
      if ((totalEndFrame - nextFrame) / fps < MIN_TAIL_SEC) {
        nextFrame = totalEndFrame;
      }
    }

    const frameCount = nextFrame - curFrame;
    chunks.push({
      index: chunks.length,
      startFrame: curFrame,
      endFrame: nextFrame,
      frameCount,
      startSec: curFrame / fps,
      endSec: nextFrame / fps,
      durSec: frameCount / fps,
      startMs: (curFrame / fps) * 1000,
      endMs: (nextFrame / fps) * 1000,
    });
    curFrame = nextFrame;
  }

  return chunks;
}

function buildEncoderArgs(nvenc: boolean, config: ExportConfig, cudaHwFrames = false): string[] {
  const isHevc = config.codec === 'hevc';
  const quality = config.quality;
  const useVbr = config.rateControl === 'vbr' && Boolean(config.targetBitrateMbps && config.targetBitrateMbps > 0);
  const targetM = Math.max(0.3, Math.min(200, config.targetBitrateMbps || 20));
  const maxM = Math.max(targetM, Math.min(240, config.maxBitrateMbps || Math.round(targetM * 1.25 * 10) / 10));
  const targetK = Math.round(targetM * 1000);
  const maxK = Math.round(maxM * 1000);
  const gopArgs = config.gopFrames && config.gopFrames >= 12 ? ['-g', String(Math.round(config.gopFrames))] : [];

  if (nvenc) {
    // Tuned RTX NVENC presets with deep 32-surface async queue (Premiere AsyncDepth equivalent)
    const cq = isHevc
      ? quality === 'high' ? '20' : quality === 'fast' ? '26' : '22'
      : quality === 'high' ? '18' : quality === 'fast' ? '24' : '20';
    const preset = quality === 'high' ? 'p5' : quality === 'fast' ? 'p2' : 'p4';
    const args: string[] = [
      '-c:v',
      isHevc ? 'hevc_nvenc' : 'h264_nvenc',
      '-preset',
      preset,
      '-profile:v',
      isHevc ? 'main' : 'high',
      ...(isHevc ? ['-tag:v', 'hvc1'] : []),
      '-rc',
      'vbr',
    ];
    if (useVbr) {
      args.push('-b:v', `${targetK}k`, '-maxrate', `${maxK}k`, '-bufsize', `${maxK * 2}k`);
    } else {
      args.push('-cq', cq, '-b:v', '0');
    }
    const is4kOrHigher = config.width * config.height >= 5_000_000;
    const surfaces = is4kOrHigher ? '8' : '16';
    args.push('-surfaces', surfaces, ...gopArgs);
    if (!cudaHwFrames) {
      args.push('-pix_fmt', 'yuv420p');
    }
    args.push(
      '-colorspace',
      'bt709',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709'
    );
    return args;
  }

  // Tuned CPU x264 / x265 fallback
  const crf = isHevc
    ? quality === 'high' ? '20' : quality === 'fast' ? '26' : '22'
    : quality === 'high' ? '17' : quality === 'fast' ? '23' : '19';
  const preset = quality === 'high' ? 'medium' : quality === 'fast' ? 'ultrafast' : 'veryfast';
  const args: string[] = [
    '-c:v',
    isHevc ? 'libx265' : 'libx264',
    '-preset',
    preset,
    ...(isHevc ? ['-tag:v', 'hvc1'] : ['-profile:v', 'high']),
  ];
  if (useVbr) {
    args.push('-b:v', `${targetK}k`, '-maxrate', `${maxK}k`, '-bufsize', `${maxK * 2}k`);
  } else {
    args.push('-crf', crf);
  }
  args.push(
    ...gopArgs,
    '-pix_fmt',
    'yuv420p',
    '-colorspace',
    'bt709',
    '-color_primaries',
    'bt709',
    '-color_trc',
    'bt709'
  );
  return args;
}

const NATIVE_GPU_SUPPORTED_VIDEO_EXTS = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.avi', '.wmv']);
const NATIVE_GPU_SUPPORTED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff']);
const NATIVE_GPU_SUPPORTED_CODECS = new Set(['', 'h264', 'avc', 'avc1', 'hevc', 'h265', 'hev1', 'hvc1', 'mpeg4', 'mpeg2video', 'wmv3', 'vc1', 'mjpeg']);

function normalizeCssColorToHex(raw: string | undefined, fallback = 'none'): string {
  if (!raw) return fallback;
  const s = raw.trim();
  const low = s.toLowerCase();
  if (!s || low === 'transparent' || low === 'none') return 'none';
  const rgbaMatch = low.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/);
  if (rgbaMatch) {
    const r = Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[1]))));
    const g = Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[2]))));
    const b = Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[3]))));
    const a = rgbaMatch[4] !== undefined ? Math.max(0, Math.min(1, Number(rgbaMatch[4]))) : 1;
    if (a <= 0.01) return 'none';
    const aByte = Math.round(a * 255);
    return `#${[r, g, b, aByte].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
  }
  const clean = s.replace(/^0x/i, '#');
  if (/^#[0-9a-fA-F]{8}$/.test(clean) && clean.slice(7).toLowerCase() === '00') return 'none';
  return clean;
}

function resolveNativeGpuRendererPath(): string | null {
  if (process.platform !== 'win32') return null;
  const candidates: string[] = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'native', 'gpu-render', 'shutdacut-gpu-render.exe'));
  }
  candidates.push(path.resolve(__dirname, '..', 'native', 'gpu-render', 'shutdacut-gpu-render.exe'));
  candidates.push(path.resolve(process.cwd(), 'native', 'gpu-render', 'shutdacut-gpu-render.exe'));
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      // ignore
    }
  }
  return null;
}

function computeNativeBitrateBps(config: ExportConfig, outW: number, outH: number, fps: number): number {
  if (config.targetBitrateMbps && config.targetBitrateMbps > 0) {
    return Math.round(config.targetBitrateMbps * 1_000_000);
  }
  const pixels = outW * outH;
  const hiFps = fps >= 48;
  if (pixels >= 5_000_000) {
    return config.quality === 'high' ? (hiFps ? 60_000_000 : 45_000_000)
      : config.quality === 'fast' ? (hiFps ? 32_000_000 : 24_000_000)
      : (hiFps ? 48_000_000 : 35_000_000);
  }
  if (pixels >= 3_000_000) {
    return config.quality === 'high' ? 30_000_000 : config.quality === 'fast' ? 16_000_000 : 22_000_000;
  }
  if (pixels >= 1_500_000) {
    return config.quality === 'high' ? 22_000_000 : config.quality === 'fast' ? 10_000_000 : 16_000_000;
  }
  return config.quality === 'high' ? 12_000_000 : config.quality === 'fast' ? 5_000_000 : 8_000_000;
}

function mapColorToNative(color: ClipColor): {
  brightness: number;
  contrast: number;
  saturation: number;
  temp: number;
  tint: number;
  vignette: number;
  sharpen: number;
  liftR: number;
  liftG: number;
  liftB: number;
  gammaR: number;
  gammaG: number;
  gammaB: number;
  gainR: number;
  gainG: number;
  gainB: number;
  gradientOverlay: string;
  gradientOpacity: number;
  colorDensity: number;
} {
  if (!color.enabled) {
    return {
      brightness: 0, contrast: 1, saturation: 1, temp: 0, tint: 0, vignette: 0, sharpen: 0,
      liftR: 0, liftG: 0, liftB: 0, gammaR: 0, gammaG: 0, gammaB: 0, gainR: 0, gainG: 0, gainB: 0,
      gradientOverlay: 'none', gradientOpacity: 0, colorDensity: 0,
    };
  }
  const k = Math.max(0, Math.min(1, color.intensity ?? 1));
  let b = color.brightness + (color.highlights || 0) * 0.12 + (color.shadows || 0) * 0.1;
  let c =
    1 +
    color.contrast +
    ((color.highlights || 0) - (color.shadows || 0)) * 0.15 -
    (color.fadedFilm || 0) * 0.2;
  let s = 1 + color.saturation + (color.vibrance || 0) * 0.65 + (color.colorDensity || 0) * 0.14;
  let temp = color.temperature || 0;
  const tint = color.tint || 0;

  if (color.look === 'vivid') {
    c += 0.12 * k;
    s += 0.3 * k;
  } else if (color.look === 'cinema') {
    c += 0.15 * k;
    s -= 0.14 * k;
  } else if (color.look === 'moody') {
    b -= 0.05 * k;
    c += 0.2 * k;
    s -= 0.25 * k;
  } else if (color.look === 'warm') {
    b += 0.02 * k;
    s += 0.14 * k;
    temp += 0.25 * k;
  } else if (color.look === 'teal_orange') {
    c += 0.14 * k;
    s += 0.16 * k;
    temp += 0.15 * k;
  } else if (color.look === 'film_fade') {
    b += 0.04 * k;
    c -= 0.12 * k;
    s -= 0.14 * k;
  } else if (color.look === 'bw') {
    s = Math.max(0, 1 - k);
    c += 0.18 * k;
  }

  const fadeLift = (color.fadedFilm || 0) * 0.14;
  return {
    brightness: b,
    contrast: Math.max(0.1, c),
    saturation: Math.max(0, s),
    temp,
    tint,
    vignette: color.vignette || 0,
    sharpen: color.sharpen || 0,
    liftR: (color.liftR || 0) + fadeLift,
    liftG: (color.liftG || 0) + fadeLift,
    liftB: (color.liftB || 0) + fadeLift,
    gammaR: color.gammaR || 0,
    gammaG: color.gammaG || 0,
    gammaB: color.gammaB || 0,
    gainR: color.gainR || 0,
    gainG: color.gainG || 0,
    gainB: color.gainB || 0,
    gradientOverlay: color.gradientOverlay || 'none',
    gradientOpacity: color.gradientOpacity ?? 0.35,
    colorDensity: Math.max(-0.5, Math.min(1, color.colorDensity || 0)),
  };
}

const nativeLutSupportCache = new Map<string, boolean>();
function isUnsupportedNativeCubeLut(lutPath: string): boolean {
  if (!lutPath) return false;
  // Native C++ manifest reads narrow ANSI paths; non-ASCII Unicode paths need FFmpeg UTF-8 handling
  if (/[^\x20-\x7E]/.test(lutPath)) return true;
  if (nativeLutSupportCache.has(lutPath)) return nativeLutSupportCache.get(lutPath)!;
  let unsupported = false;
  try {
    const fd = fs.openSync(lutPath, 'r');
    const buf = Buffer.alloc(4096);
    const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const head = buf.toString('utf8', 0, bytes);
    const sizeMatch = head.match(/^\s*LUT_3D_SIZE\s+(\d+)/m);
    if (sizeMatch && parseInt(sizeMatch[1], 10) > 65) unsupported = true;
    const minMatch = head.match(/^\s*DOMAIN_MIN\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)/m);
    if (
      minMatch &&
      (Math.abs(parseFloat(minMatch[1])) > 0.001 ||
        Math.abs(parseFloat(minMatch[2])) > 0.001 ||
        Math.abs(parseFloat(minMatch[3])) > 0.001)
    ) {
      unsupported = true;
    }
    const maxMatch = head.match(/^\s*DOMAIN_MAX\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)/m);
    if (
      maxMatch &&
      (Math.abs(parseFloat(maxMatch[1]) - 1) > 0.001 ||
        Math.abs(parseFloat(maxMatch[2]) - 1) > 0.001 ||
        Math.abs(parseFloat(maxMatch[3]) - 1) > 0.001)
    ) {
      unsupported = true;
    }
  } catch {
    unsupported = false;
  }
  nativeLutSupportCache.set(lutPath, unsupported);
  return unsupported;
}

function getNativeGpuFallbackReason(
  visualClips: TimelineClip[],
  _assTextClips: TimelineClip[],
  _overlayTitleClips: TimelineClip[],
  assetMap: Map<string, MediaAsset>,
  rangeStartMs: number,
  rangeEndMs: number,
  useNvenc: boolean
): string | null {
  if (!useNvenc) return 'Software CPU encoder selected';
  if (!resolveNativeGpuRendererPath()) return 'Hardware GPU renderer binary not found';

  const overlappingVisual = visualClips.filter(
    (c) => c.timelineStartMs < rangeEndMs && c.timelineStartMs + c.durationMs > rangeStartMs
  );
  if (overlappingVisual.length === 0) return 'No visual clips in range';

  for (let i = 0; i < overlappingVisual.length; i++) {
    const clip = overlappingVisual[i];
    const label = clip.name || clip.id;
    const missing = missingMatteReason(clip);
    if (missing) return missing;
    // Native GPU renderer supports all preset curves, partial curveWindow intervals, and custom speedCurvePoints!
    if (clip.kind === 'adjustment') {
      if (clip.videoFx?.denoise || clip.videoFx?.deflicker) return `Temporal denoise/deflicker on "${label}"`;
      if ((clip.videoFx?.impactShake ?? 0) > 0.02 || (clip.videoFx?.whipBlur ?? 0) > 0.02) {
        return `Impact Shake/Whip Blur on "${label}"`;
      }
      if (clip.color.enabled && clip.color.lutPath && isUnsupportedNativeCubeLut(clip.color.lutPath)) {
        return `Custom LUT format on "${label}"`;
      }
      if (clip.transform.opacity < 0.99 || (clip.fadeInMs || 0) > 30 || (clip.fadeOutMs || 0) > 30) {
        return `Adjustment opacity/fade on "${label}"`;
      }
      if (clip.keyframes?.opacity && clip.keyframes.opacity.length > 0) return `Adjustment opacity keyframes on "${label}"`;
      if (clip.mask && clip.mask.shape !== 'none') return `Adjustment mask on "${label}"`;
      if (ffmpegBlendMode(clip.transform.blendMode)) return `Adjustment blend mode on "${label}"`;
      if (hasAdjustmentSpatialTransform(clip)) return `Adjustment transform on "${label}"`;
      // Native GPU now supports exact Z-order Adjustment Layer isolation (mid-stack LUT ping-pong),
      // so overlays/logos/PiP stacked ABOVE an Adjustment Layer stay 100% on Hardware GPU!
      continue;
    }

    const asset = clip.assetId ? assetMap.get(clip.assetId) : null;
    if (!asset || !asset.filePath || !fs.existsSync(asset.filePath)) return `Missing media on "${label}"`;

    if (clip.kind !== 'image' && clip.kind !== 'video') {
      return `Unsupported clip type "${clip.kind}"`;
    }

    // Seamless looping video stickers/overlays use FFmpeg -stream_loop -1
    if (clip.loop && clip.kind === 'video') return `Seamless loop video on "${label}"`;

    // Only temporal CPU denoise/deflicker, HDR tone-mapping, soft-light blend, and impact/whip FX
    // need FFmpeg's filtergraph. smoothSlowMo (GPU temporal frame-blend), fadedFilm, borderRadius,
    // chromaKey, linear masks, mid-stack adjustment layers, and standalone fade/dissolve run natively in HLSL!
    if (clip.videoFx?.denoise || clip.videoFx?.deflicker) return `Temporal denoise/deflicker on "${label}"`;
    if (asset.isHdr) return `HDR tone-mapping on "${label}"`;
    if ((clip.videoFx?.impactShake ?? 0) > 0.02 || (clip.videoFx?.whipBlur ?? 0) > 0.02) {
      return `Impact Shake/Whip Blur on "${label}"`;
    }
    if (clip.transform.blendMode === 'soft-light') return `Soft-Light blend mode on "${label}"`;
    if (clip.color.enabled && clip.color.lutPath && isUnsupportedNativeCubeLut(clip.color.lutPath)) {
      return `Custom LUT format on "${label}"`;
    }
    if (clip.transitionIn && clip.transitionIn.type !== 'none' && clip.transitionIn.durationMs > 30) {
      const hasAdjPrev = visualClips.some(
        (prev) =>
          prev.id !== clip.id &&
          prev.trackId === clip.trackId &&
          prev.kind !== 'adjustment' &&
          Math.abs(prev.timelineStartMs + prev.durationMs - clip.timelineStartMs) <= 80
      );
      const isAlphaStandalone =
        clip.transitionIn.type === 'fade' ||
        clip.transitionIn.type === 'dissolve' ||
        clip.transitionIn.type === 'film_dissolve' ||
        clip.transitionIn.type === 'dip_black';
      if (!hasAdjPrev && !isAlphaStandalone) return `Standalone transition on "${label}"`;
    }
    if (clip.keyframes) {
      const hasNonDefaultEasing = Object.values(clip.keyframes).some(
        (pts) => Array.isArray(pts) && pts.some((pt) => pt.easing && pt.easing !== 'easeInOut')
      );
      if (hasNonDefaultEasing) return `Custom keyframe easing on "${label}"`;
    }
  }

  for (const tc of _assTextClips) {
    if (tc.timelineStartMs >= rangeEndMs || tc.timelineStartMs + tc.durationMs <= rangeStartMs) continue;
    const st = tc.textStyle;
    const hasTextAnim = Boolean(
      tc.animation &&
        ((tc.animation.inType && tc.animation.inType !== 'none') ||
          (tc.animation.outType && tc.animation.outType !== 'none') ||
          (tc.animation.comboType && tc.animation.comboType !== 'none'))
    );
    const hasTextKf = Boolean(
      tc.keyframes && Object.values(tc.keyframes).some((pts) => Array.isArray(pts) && pts.length > 0)
    );
    // Direct2D TEXTPRO natively supports fadeInMs, fadeOutMs, and bgColor (including rgba/hex alpha pills).
    if (
      Math.abs(tc.transform.rotation || 0) > 0.1 ||
      (tc.transform.opacity ?? 1) < 0.99 ||
      hasTextAnim ||
      hasTextKf ||
      (st &&
        (st.backdropEnabled ||
          st.gradientText ||
          (st.strokeWidth ?? 0) > 0.2 ||
          st.shadowBlur !== undefined ||
          st.shadowOpacity !== undefined ||
          (st.lineHeight !== undefined && Math.abs(st.lineHeight - 1.28) > 0.05)))
    ) {
      return `Styled caption effect on "${tc.name || 'Caption'}"`;
    }
  }

  return null;
}

function canUseNativeGpuRenderer(
  visualClips: TimelineClip[],
  _assTextClips: TimelineClip[],
  _overlayTitleClips: TimelineClip[],
  assetMap: Map<string, MediaAsset>,
  rangeStartMs: number,
  rangeEndMs: number,
  useNvenc: boolean
): boolean {
  return (
    getNativeGpuFallbackReason(
      visualClips,
      _assTextClips,
      _overlayTitleClips,
      assetMap,
      rangeStartMs,
      rangeEndMs,
      useNvenc
    ) === null
  );
}

function resolveProjectBackdropClips(project: ProjectPayload, config: ExportConfig): ProjectPayload {
  const map = config.backdropMediaPaths;
  if (!map || Object.keys(map).length === 0) return project;
  const extraAssets: MediaAsset[] = [];
  const nextClips = project.clips.map((c) => {
    if (c.kind !== 'backdrop') return c;
    const baked = map[c.id];
    if (!baked || !baked.filePath || !fs.existsSync(baked.filePath)) return c;
    const virtAssetId = `virt-backdrop-${c.id}`;
    extraAssets.push({
      id: virtAssetId,
      name: c.name || 'Music Backdrop',
      filePath: baked.filePath,
      mediaUrl: baked.filePath,
      kind: 'video',
      durationMs: Math.max(250, baked.durationMs),
      width: baked.width,
      height: baked.height,
      fps: baked.fps,
      hasAudio: false,
      codec: 'h264',
      sizeBytes: 0,
      thumbnailDataUrl: null,
      filmstripDataUrls: [],
      waveformPeaks: [],
    });
    return {
      ...c,
      kind: 'video' as const,
      assetId: virtAssetId,
      sourceStartMs: 0,
      sourceDurationMs: Math.max(250, baked.durationMs),
      speed: 1,
      loop: baked.loop,
      muted: true,
      transform: { ...c.transform, fit: 'cover' as const },
    };
  });
  if (extraAssets.length === 0) return project;
  return { ...project, assets: [...project.assets, ...extraAssets], clips: nextClips };
}

export async function canUseNativeGpuExport(
  rawProject: ProjectPayload,
  config: ExportConfig
): Promise<boolean> {
  try {
    const caps = await detectCapabilities();
    const useNvenc =
      config.encoder === 'nvenc'
        ? caps.nvencAvailable
        : config.encoder === 'auto'
          ? caps.nvencAvailable
          : false;
    if (!useNvenc || !resolveNativeGpuRendererPath()) return false;

    const project = resolveProjectBackdropClips(resolveProjectBuiltinLuts(rawProject), config);
    const assetMap = new Map<string, MediaAsset>();
    for (const a of project.assets) assetMap.set(a.id, a);
    const trackMap = new Map(project.tracks.map((t, idx) => [t.id, { track: t, order: idx }]));

    const activeClips = project.clips.filter((c) => {
      if (c.disabled) return false;
      const tInfo = trackMap.get(c.trackId);
      if (!tInfo) return false;
      if (tInfo.track.hidden && c.kind !== 'audio') return false;
      return c.durationMs > 30;
    });
    if (activeClips.length === 0) return false;

    const totalDurationMs = Math.max(500, ...activeClips.map((c) => c.timelineStartMs + c.durationMs));
    const rangeStartMs =
      config.useInOutRange && project.inPointMs !== null ? Math.max(0, project.inPointMs) : 0;
    const rangeEndMs =
      config.useInOutRange && project.outPointMs !== null && project.outPointMs > (project.inPointMs ?? 0)
        ? Math.min(totalDurationMs, project.outPointMs)
        : totalDurationMs;

    const visualClips = activeClips
      .filter(
        (c) =>
          c.kind === 'adjustment' ||
          ((c.kind === 'video' || c.kind === 'image') && c.assetId && assetMap.has(c.assetId))
      )
      .sort((a, b) => {
        const oa = trackMap.get(a.trackId)?.order ?? 0;
        const ob = trackMap.get(b.trackId)?.order ?? 0;
        if (oa !== ob) return ob - oa;
        return a.timelineStartMs - b.timelineStartMs;
      });
    const textClips = activeClips.filter((c) => c.kind === 'text');
    // Motion template titles & rich music lyric presets are pre-rendered as Canvas2D overlays
    const assTextClips = textClips.filter(
      (c) => !c.textStyle?.titleTemplate && !isRichLyricPreset(c.textStyle?.preset)
    );
    const overlayTitleClips = textClips.filter((c) =>
      Boolean(c.textStyle?.titleTemplate || isRichLyricPreset(c.textStyle?.preset))
    );

    return canUseNativeGpuRenderer(
      visualClips,
      assTextClips,
      overlayTitleClips,
      assetMap,
      rangeStartMs,
      rangeEndMs,
      useNvenc
    );
  } catch {
    return false;
  }
}

function writeNativeGpuManifest(
  manifestPath: string,
  outVideoPath: string,
  ffmpegPath: string,
  project: ProjectPayload,
  config: ExportConfig,
  visualClips: TimelineClip[],
  assTextClips: TimelineClip[],
  overlayTitleClips: TimelineClip[],
  titleOverlayPaths: Record<string, string>,
  assetMap: Map<string, MediaAsset>,
  outW: number,
  outH: number,
  fps: number,
  rangeStartMs: number,
  rangeEndMs: number
): void {
  const bitrateBps = computeNativeBitrateBps(config, outW, outH, fps);
  const gopFrames = Math.max(15, config.gopFrames || Math.round(fps * 1.5));
  const codec = config.codec === 'hevc' ? 'hevc' : 'h264';
  const bg = normalizeCssColorToHex(project.bgColor, '#09090D');
  const qVsSpeed = config.quality === 'fast' ? 35 : config.quality === 'balanced' ? 65 : 85;

  const lines: string[] = [
    `OUT|${outVideoPath}|${outW}|${outH}|${fps}|${bitrateBps}|${codec}|${gopFrames}|${bg}|${rangeStartMs.toFixed(2)}|${rangeEndMs.toFixed(2)}|${qVsSpeed}`,
    `FFMPEG|${ffmpegPath}`,
  ];

  const layerClips: TimelineClip[] = [];
  const adjEntries: Array<{ adj: TimelineClip; afterClipCount: number }> = [];
  for (const c of visualClips) {
    if (c.timelineStartMs >= rangeEndMs || c.timelineStartMs + c.durationMs <= rangeStartMs) continue;
    if (c.kind === 'adjustment') {
      adjEntries.push({ adj: c, afterClipCount: layerClips.length });
    } else if ((c.kind === 'video' || c.kind === 'image') && c.assetId && assetMap.has(c.assetId)) {
      layerClips.push(c);
    }
  }

  let clipIdx = 0;
  for (const clip of layerClips) {
    const asset = clip.assetId ? assetMap.get(clip.assetId) : null;
    if (!asset) continue;
    const outTail = findOutgoingTransitionTail(clip, visualClips);
    const hasPrev = Boolean(findAdjacentPrevClip(clip, visualClips));
    const trType = hasPrev && clip.transitionIn && clip.transitionIn.type !== 'none' ? clip.transitionIn.type : 'none';
    const trDur = trType !== 'none' ? clip.transitionIn!.durationMs : 0;
    const standaloneFadeInMs =
      !hasPrev &&
      clip.transitionIn &&
      clip.transitionIn.durationMs > 30 &&
      (clip.transitionIn.type === 'fade' ||
        clip.transitionIn.type === 'dissolve' ||
        clip.transitionIn.type === 'film_dissolve' ||
        clip.transitionIn.type === 'dip_black')
        ? Math.min(clip.durationMs * 0.85, clip.transitionIn.durationMs)
        : 0;
    const effFadeInMs = Math.max(clip.fadeInMs || 0, standaloneFadeInMs);
    const outTailType = outTail ? outTail.type : 'none';
    const outTailMs = outTail ? outTail.durationMs : 0;
    const tr = clip.transform;
    const tagKind = clip.kind === 'image' ? 'IMG' : 'CLIP';

    lines.push(
      `${tagKind}|${asset.filePath}|${clip.timelineStartMs.toFixed(2)}|${clip.durationMs.toFixed(2)}|${clip.sourceStartMs.toFixed(2)}|${(clip.speed || 1).toFixed(4)}|${tr.scale.toFixed(4)}|${tr.x.toFixed(4)}|${tr.y.toFixed(4)}|${tr.rotation.toFixed(3)}|${tr.opacity.toFixed(4)}|${tr.fit || 'cover'}|${effFadeInMs.toFixed(1)}|${(clip.fadeOutMs || 0).toFixed(1)}|${trType}|${trDur.toFixed(1)}|${outTailType}|${outTailMs.toFixed(1)}`
    );

    const extLow = path.extname(asset.filePath || '').toLowerCase();
    const codecLow = (asset.codec || '').toLowerCase().trim();
    const pixFmtLow = (asset.pixFmt || '').toLowerCase().trim();
    const hasAlphaPixFmt = /yuva|rgba|bgra|argb|abgr|gbrap|ya8|pal8/.test(pixFmtLow);
    const forceFfmpegPipe =
      clip.kind === 'video' &&
      (!NATIVE_GPU_SUPPORTED_VIDEO_EXTS.has(extLow) ||
        (codecLow !== '' && !NATIVE_GPU_SUPPORTED_CODECS.has(codecLow)) ||
        hasAlphaPixFmt);
    const hintW = Math.max(2, Math.round(asset.width || outW));
    const hintH = Math.max(2, Math.round(asset.height || outH));
    const hintFps = asset.fps && asset.fps > 0.5 && asset.fps <= 240 ? asset.fps : fps;
    lines.push(
      `CLIP_MEDIA|${clipIdx}|${hintW}|${hintH}|${hintFps.toFixed(4)}|${codecLow}|${forceFfmpegPipe ? 1 : 0}|${clip.smoothSlowMo ? 1 : 0}`
    );

    const hasExtraXform =
      tr.boxScaleX !== undefined || tr.boxScaleY !== undefined ||
      tr.flipH || tr.flipV || (tr.borderRadius || 0) > 0.5 ||
      (tr.borderWidth || 0) > 0.3 || Math.abs(tr.faceCropBias || 0) > 0.005 ||
      (tr.cropTop || 0) > 0.001 || (tr.cropBottom || 0) > 0.001 ||
      (tr.cropLeft || 0) > 0.001 || (tr.cropRight || 0) > 0.001 ||
      (tr.blendMode && tr.blendMode !== 'normal') ||
      (clip.speedCurve && clip.speedCurve !== 'none');
    if (hasExtraXform) {
      lines.push(
        `CLIP_XFORM|${clipIdx}|${(tr.boxScaleX ?? 1).toFixed(4)}|${(tr.boxScaleY ?? 1).toFixed(4)}|${tr.flipH ? 1 : 0}|${tr.flipV ? 1 : 0}|${(tr.cropTop || 0).toFixed(4)}|${(tr.cropBottom || 0).toFixed(4)}|${(tr.cropLeft || 0).toFixed(4)}|${(tr.cropRight || 0).toFixed(4)}|${(tr.borderRadius || 0).toFixed(2)}|${tr.blendMode || 'normal'}|${clip.speedCurve || 'none'}|${(tr.borderWidth || 0).toFixed(2)}|${normalizeCssColorToHex(tr.borderColor, '#0C0D0F')}|${(tr.faceCropBias || 0).toFixed(4)}`
      );
    }
    if (clip.speedCurve && clip.speedCurve !== 'none') {
      if (
        Array.isArray(clip.curveWindow) &&
        clip.curveWindow.length === 2 &&
        Number.isFinite(clip.curveWindow[0]) &&
        Number.isFinite(clip.curveWindow[1])
      ) {
        const lo = Math.max(0, Math.min(1, clip.curveWindow[0]));
        const hi = Math.max(lo, Math.min(1, clip.curveWindow[1]));
        if (lo > 1e-6 || hi < 1 - 1e-6) {
          lines.push(`CLIP_CURVEWIN|${clipIdx}|${lo.toFixed(6)}|${hi.toFixed(6)}`);
        }
      }
      if (clip.speedCurve === 'custom' && Array.isArray(clip.speedCurvePoints) && clip.speedCurvePoints.length >= 2) {
        const ptsSer = clip.speedCurvePoints
          .filter((pt) => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1]))
          .map(([u, v]) => `${Math.max(0, Math.min(1, u)).toFixed(5)}:${Math.max(0.1, Math.min(8, v)).toFixed(4)}`)
          .join(',');
        if (ptsSer) lines.push(`CLIP_CURVEPTS|${clipIdx}|${ptsSer}`);
      }
    }

    const kfMap: Array<[string, Array<{ timeMs: number; value: number }> | undefined]> = [
      ['KF_SCALE', clip.keyframes?.scale],
      ['KF_X', clip.keyframes?.x],
      ['KF_Y', clip.keyframes?.y],
      ['KF_ROT', clip.keyframes?.rotation],
      ['KF_OPACITY', clip.keyframes?.opacity],
      ['KF_MASK_X', clip.keyframes?.maskX],
      ['KF_MASK_Y', clip.keyframes?.maskY],
      ['KF_MASK_W', clip.keyframes?.maskWidth],
      ['KF_MASK_H', clip.keyframes?.maskHeight],
      ['KF_MASK_ROT', clip.keyframes?.maskRotation],
    ];
    for (const [tag, pts] of kfMap) {
      if (pts && pts.length > 0) {
        const ser = pts.map((pt) => `${pt.timeMs.toFixed(1)}:${pt.value.toFixed(4)}`).join(',');
        lines.push(`${tag}|${clipIdx}|${ser}`);
      }
    }

    if (clip.color.enabled) {
      const m = mapColorToNative(clip.color);
      const clipLut = clip.color.lutPath && fs.existsSync(clip.color.lutPath) ? clip.color.lutPath : '';
      const lutInt = Math.max(0, Math.min(1, clip.color.intensity ?? 1));
      lines.push(
        `CLIP_COLOR|${clipIdx}|${m.brightness.toFixed(4)}|${m.contrast.toFixed(4)}|${m.saturation.toFixed(4)}|${m.temp.toFixed(4)}|${m.tint.toFixed(4)}|${m.vignette.toFixed(4)}|${m.sharpen.toFixed(4)}|${m.liftR.toFixed(4)}|${m.liftG.toFixed(4)}|${m.liftB.toFixed(4)}|${m.gammaR.toFixed(4)}|${m.gammaG.toFixed(4)}|${m.gammaB.toFixed(4)}|${m.gainR.toFixed(4)}|${m.gainG.toFixed(4)}|${m.gainB.toFixed(4)}|${m.gradientOverlay}|${m.gradientOpacity.toFixed(4)}|${clipLut}|${lutInt.toFixed(4)}|${m.colorDensity.toFixed(4)}`
      );
    }

    const vfx = clip.videoFx;
    if (
      vfx &&
      (vfx.blurBg || (vfx.filmGrain || 0) > 0.01 || (vfx.dreamGlow || 0) > 0.01 ||
        (vfx.rgbSplit || 0) > 0.01 || (vfx.vhsRetro || 0) > 0.01 || (vfx.cinemaBars || 0) > 0.01 ||
        (vfx.mosaic || 0) > 0.01 || (vfx.tiltShift || 0) > 0.01 || (vfx.oldFilm || 0) > 0.01 ||
        (vfx.lightLeak || 0) > 0.01 || (vfx.halation || 0) > 0.01 || (vfx.prismEdge || 0) > 0.01 ||
        (vfx.anamorphicFlare || 0) > 0.01)
    ) {
      lines.push(
        `CLIP_FX|${clipIdx}|${vfx.blurBg ? 1 : 0}|${(vfx.blurBgStrength ?? 0.65).toFixed(3)}|${(vfx.filmGrain || 0).toFixed(3)}|${(vfx.dreamGlow || 0).toFixed(3)}|${(vfx.rgbSplit || 0).toFixed(3)}|${(vfx.vhsRetro || 0).toFixed(3)}|${(vfx.cinemaBars || 0).toFixed(3)}|${(vfx.mosaic || 0).toFixed(3)}|${(vfx.tiltShift || 0).toFixed(3)}|${(vfx.oldFilm || 0).toFixed(3)}|${(vfx.lightLeak || 0).toFixed(3)}|${(vfx.halation || 0).toFixed(3)}|${(vfx.prismEdge || 0).toFixed(3)}|${(vfx.anamorphicFlare || 0).toFixed(3)}`
      );
    }

    if (clip.chromaKey?.enabled) {
      const ck = clip.chromaKey;
      lines.push(
        `CLIP_CHROMA|${clipIdx}|${ck.mode}|${(ck.keyColor || '#00D146').replace(/^0x/i, '#')}|${(ck.similarity ?? 0.22).toFixed(4)}|${(ck.smoothness ?? 0.08).toFixed(4)}|${(ck.spillSuppress ?? 0.5).toFixed(4)}`
      );
    }

    if (clip.mask && clip.mask.shape !== 'none') {
      const mk = clip.mask;
      lines.push(
        `CLIP_MASK|${clipIdx}|${mk.shape}|${(mk.x || 0).toFixed(4)}|${(mk.y || 0).toFixed(4)}|${(mk.width || 0.5).toFixed(4)}|${(mk.height || 0.5).toFixed(4)}|${(mk.feather ?? 0.05).toFixed(4)}|${(mk.rotation || 0).toFixed(2)}|${mk.invert ? 1 : 0}`
      );
      if (mk.shape === 'matte' && mk.mattePath) {
        lines.push(
          `CLIP_MATTE|${clipIdx}|${mk.mattePath}|${(mk.choke ?? 0).toFixed(4)}|${(mk.matteOffsetMs ?? 0).toFixed(1)}|${mk.maskMode || 'luma'}`
        );
      }
    }

    const anim = clip.animation;
    if (
      anim &&
      ((anim.inType && anim.inType !== 'none') ||
        (anim.outType && anim.outType !== 'none') ||
        (anim.comboType && anim.comboType !== 'none'))
    ) {
      lines.push(
        `CLIP_ANIM|${clipIdx}|${anim.inType || 'none'}|${(anim.inDurMs ?? 450).toFixed(1)}|${anim.outType || 'none'}|${(anim.outDurMs ?? 450).toFixed(1)}|${anim.comboType || 'none'}|${(anim.comboIntensity ?? 0.65).toFixed(3)}`
      );
    }

    clipIdx++;
  }

  // All Adjustment Layers (supports exact Z-order mid-stack & top-level ranged grades with LUT, wheels, gradients & FX!)
  for (const { adj, afterClipCount } of adjEntries) {
    const m = mapColorToNative(adj.color);
    const lutPath = adj.color.enabled && adj.color.lutPath && fs.existsSync(adj.color.lutPath) ? adj.color.lutPath : '';
    const lutIntensity = Math.max(0, Math.min(1, adj.color.intensity ?? 1));
    const vfx = adj.videoFx;
    const gStart = adj.timelineStartMs;
    const gEnd = adj.timelineStartMs + adj.durationMs;
    lines.push(
      `LUT|${lutPath}|${lutIntensity.toFixed(4)}|${m.vignette.toFixed(4)}|${m.brightness.toFixed(4)}|${m.contrast.toFixed(4)}|${m.saturation.toFixed(4)}|${m.temp.toFixed(4)}|${m.tint.toFixed(4)}|${gStart.toFixed(2)}|${gEnd.toFixed(2)}|${m.sharpen.toFixed(4)}|${m.liftR.toFixed(4)}|${m.liftG.toFixed(4)}|${m.liftB.toFixed(4)}|${m.gammaR.toFixed(4)}|${m.gammaG.toFixed(4)}|${m.gammaB.toFixed(4)}|${m.gainR.toFixed(4)}|${m.gainG.toFixed(4)}|${m.gainB.toFixed(4)}|${m.gradientOverlay}|${m.gradientOpacity.toFixed(4)}|${(vfx?.filmGrain || 0).toFixed(3)}|${(vfx?.dreamGlow || 0).toFixed(3)}|${(vfx?.rgbSplit || 0).toFixed(3)}|${(vfx?.vhsRetro || 0).toFixed(3)}|${(vfx?.cinemaBars || 0).toFixed(3)}|${(vfx?.mosaic || 0).toFixed(3)}|${(vfx?.tiltShift || 0).toFixed(3)}|${(vfx?.oldFilm || 0).toFixed(3)}|${(vfx?.lightLeak || 0).toFixed(3)}|${afterClipCount}|${(vfx?.halation || 0).toFixed(3)}|${(vfx?.prismEdge || 0).toFixed(3)}|${(vfx?.anamorphicFlare || 0).toFixed(3)}|${m.colorDensity.toFixed(4)}`
    );
  }

  // Captions & Titles via Direct2D 1.1 + DirectWrite 3 (including custom fonts & word-level Hormozi/Karaoke!)
  const narrowFactor = outW < outH ? Math.max(0.72, outW / (outH * 0.72)) : 1;
  let textIdx = 0;
  for (const tc of assTextClips) {
    if (!tc.textStyle || !tc.textStyle.text.trim()) continue;
    if (tc.timelineStartMs >= rangeEndMs || tc.timelineStartMs + tc.durationMs <= rangeStartMs) continue;
    const st = tc.textStyle;
    const xPos = 0.5 + (tc.transform.x || 0) * 0.5;
    const effFontSize = st.fontSize * (tc.transform.scale || 1) * narrowFactor;
    const txt = (st.uppercase ? st.text.toUpperCase() : st.text).replace(/\r?\n/g, '\\n');
    const family = (st.fontFamily || 'Segoe UI').split(',')[0].replace(/['"]/g, '').trim() || 'Segoe UI';
    const fontFile = st.fontFilePath && fs.existsSync(st.fontFilePath) ? st.fontFilePath : '';
    const col = normalizeCssColorToHex(st.color, '#FFFFFF');
    const accCol = normalizeCssColorToHex(st.accentColor, '#F28C28');
    const bgCol = normalizeCssColorToHex(st.bgColor, 'none');
    const effTextProY = Math.max(0.04, Math.min(0.96, st.yPos + (tc.transform.y || 0) * 0.5));
    lines.push(
      `TEXTPRO|${tc.timelineStartMs.toFixed(2)}|${tc.durationMs.toFixed(2)}|${xPos.toFixed(4)}|${effTextProY.toFixed(4)}|${effFontSize.toFixed(2)}|${col}|${accCol}|${bgCol}|${st.bold ? 1 : 0}|${st.align || 'center'}|${st.preset || 'cinema'}|${(st.letterSpacing || 0).toFixed(3)}|${(tc.fadeInMs || 0).toFixed(1)}|${(tc.fadeOutMs || 0).toFixed(1)}|${family}|${fontFile}|${txt}`
    );
    if (Array.isArray(st.words) && st.words.length > 0 && (st.preset === 'hormozi' || st.preset === 'karaoke')) {
      for (const w of st.words) {
        const wTxt = (st.uppercase ? w.word.toUpperCase() : w.word).replace(/\r?\n/g, ' ');
        lines.push(`TEXTW|${textIdx}|${w.startMs.toFixed(1)}|${w.endMs.toFixed(1)}|${wTxt}`);
      }
    }
    textIdx++;
  }

  // Pre-rendered Canvas2D Motion Title RGBA Overlays (.mkv streamed lazily per active window!)
  for (const otc of overlayTitleClips) {
    const mkvPath = titleOverlayPaths[otc.id];
    if (!mkvPath || !fs.existsSync(mkvPath)) continue;
    if (otc.timelineStartMs >= rangeEndMs || otc.timelineStartMs + otc.durationMs <= rangeStartMs) continue;
    lines.push(
      `OVERLAY_RGBA|${ffmpegPath}|${mkvPath}|${otc.timelineStartMs.toFixed(2)}|${otc.durationMs.toFixed(2)}|${outW}|${outH}|${fps}`
    );
  }

  fs.writeFileSync(manifestPath, lines.join('\n'), 'utf8');
}

function spawnNativeGpuProcess(
  exePath: string,
  manifestPath: string,
  onProgressLine: (renderedSec: number, speed: number, fps: number) => void
): Promise<{ ok: boolean; stderrTail: string; error?: string }> {
  return new Promise((resolve) => {
    const proc = spawn(exePath, [manifestPath], { stdio: ['ignore', 'ignore', 'pipe'] });
    activeExportProcs.add(proc);
    let stderrTail = '';
    let lineBuf = '';

    proc.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      stderrTail = (stderrTail + text).slice(-3500);
      lineBuf += text;
      const parts = lineBuf.split(/\r?\n/);
      lineBuf = parts.pop() || '';
      for (const rawLine of parts) {
        const line = rawLine.trim();
        if (line.startsWith('PROGRESS|')) {
          const cols = line.split('|');
          if (cols.length >= 6) {
            const renSec = Number.parseFloat(cols[3]);
            const spd = Number.parseFloat(cols[4]);
            const curFps = Number.parseFloat(cols[5]);
            if (Number.isFinite(renSec) && Number.isFinite(spd)) {
              onProgressLine(renSec, spd, Number.isFinite(curFps) ? curFps : 0);
            }
          }
        }
      }
    });

    proc.on('error', (err) => {
      activeExportProcs.delete(proc);
      resolve({ ok: false, stderrTail, error: err.message });
    });

    proc.on('close', (code) => {
      activeExportProcs.delete(proc);
      if (exportCancelled) {
        resolve({ ok: false, stderrTail, error: 'Export cancelled' });
        return;
      }
      if (code === 0) {
        resolve({ ok: true, stderrTail });
      } else {
        resolve({ ok: false, stderrTail, error: `Native GPU renderer exited with code ${code}` });
      }
    });
  });
}

function spawnFfmpegProcess(
  ffmpeg: string,
  args: string[],
  onStderr?: (chunk: string) => void
): Promise<{ ok: boolean; stderrTail: string; error?: string }> {
  return new Promise((resolve) => {
    const proc = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    activeExportProcs.add(proc);
    // Keep Windows desktop & ShutDaCut UI silky-smooth during heavy 4K GPU/CPU renders
    if (proc.pid) {
      try {
        os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        // ignore priority errors on restricted systems
      }
    }
    let stderrTail = '';

    proc.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      stderrTail = (stderrTail + text).slice(-3500);
      if (onStderr) onStderr(text);
    });

    proc.on('error', (err) => {
      activeExportProcs.delete(proc);
      resolve({ ok: false, stderrTail, error: err.message });
    });

    proc.on('close', (code) => {
      activeExportProcs.delete(proc);
      if (exportCancelled) {
        resolve({ ok: false, stderrTail, error: 'Export cancelled' });
        return;
      }
      if (code === 0) {
        resolve({ ok: true, stderrTail });
      } else {
        const errMsg =
          stderrTail.trim().split('\n').slice(-4).join(' | ') || `FFmpeg exited with code ${code}`;
        resolve({ ok: false, stderrTail, error: errMsg });
      }
    });
  });
}

interface AudioExportCodecSpec {
  ext: string;
  label: string;
  encoderName: string;
  lossless: boolean;
  buildArgs: (sampleRate: number, bitrateKbps: number) => string[];
}

const AUDIO_EXPORT_SPECS: Record<ExportAudioFormat, AudioExportCodecSpec> = {
  mp3: {
    ext: '.mp3',
    label: 'MP3 Audio',
    encoderName: 'libmp3lame',
    lossless: false,
    buildArgs: (sr, br) => ['-c:a', 'libmp3lame', '-b:a', `${br}k`, '-ar', String(sr), '-ac', '2', '-id3v2_version', '3'],
  },
  wav: {
    ext: '.wav',
    label: 'WAV 16-bit PCM',
    encoderName: 'pcm_s16le',
    lossless: true,
    buildArgs: (sr) => ['-c:a', 'pcm_s16le', '-ar', String(sr), '-ac', '2'],
  },
  wav24: {
    ext: '.wav',
    label: 'WAV 24-bit Studio PCM',
    encoderName: 'pcm_s24le',
    lossless: true,
    buildArgs: (sr) => ['-c:a', 'pcm_s24le', '-ar', String(sr), '-ac', '2'],
  },
  flac: {
    ext: '.flac',
    label: 'FLAC Lossless',
    encoderName: 'flac',
    lossless: true,
    buildArgs: (sr) => ['-c:a', 'flac', '-compression_level', '5', '-ar', String(sr), '-ac', '2'],
  },
  opus: {
    ext: '.opus',
    label: 'Opus Audio',
    encoderName: 'libopus',
    lossless: false,
    buildArgs: (_sr, br) => ['-c:a', 'libopus', '-b:a', `${br}k`, '-ar', '48000', '-ac', '2'],
  },
  m4a: {
    ext: '.m4a',
    label: 'M4A (AAC)',
    encoderName: 'aac',
    lossless: false,
    buildArgs: (sr, br) => ['-c:a', 'aac', '-b:a', `${br}k`, '-ar', String(sr), '-ac', '2', '-movflags', '+faststart'],
  },
};

export function getAudioExportSpec(format?: ExportAudioFormat): AudioExportCodecSpec {
  return AUDIO_EXPORT_SPECS[format || 'mp3'] || AUDIO_EXPORT_SPECS.mp3;
}

// Use the actual timeline and encoder before the full render. Motion title overlays are prepared later.
export async function checkExportAi(project: ProjectPayload, config: ExportConfig): Promise<ExportResult> {
  const error = checkExportInputs(project, config);
  if (error) return { ok: false, error };
  if (config.audioOnly) return { ok: true };
  const { width, height, fps } = config;
  const plan = planExportAi(config.aiEnhance, width, height, fps);
  if (!plan) return { ok: true };
  if (plan.problem) return { ok: false, error: plan.problem };
  exportCancelled = false;
  // Do not run the export-size estimate alongside the sample on the same GPU.
  ++activeProbeSeq;
  activeProbeChild?.kill('SIGKILL');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shutdacut-ai-check-'));
  const file = path.join(dir, 'sample.mp4');
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    cancelActiveExport();
  }, 45000);
  try {
    const start = config.useInOutRange ? Math.max(0, project.inPointMs ?? 0) : 0;
    const end = Math.min(start + 2000, config.useInOutRange ? project.outPointMs ?? Infinity : Infinity);
    const sampleProject = { ...project, inPointMs: start, outPointMs: end };
    const sample = await runProjectExport(sampleProject,
      { ...config, aiEnhance: 'none', outputPath: file, useInOutRange: true }, () => {});
    if (!sample.ok) throw new Error(sample.error || 'Could not render the opening sample.');
    const sampleTracks = new Set(project.tracks.filter(t => !t.hidden).map(t => t.id));
    const cuts = plan.settings.task === 'dlssg'
      ? hardCutFrames(project.clips.filter(c => sampleTracks.has(c.trackId)), start, end, fps, config.encoder !== 'x264')
      : [];
    const result = await enhanceAndVerify(plan, file, path.join(dir, 'check.mp4'), 0, false,
      () => exportCancelled, () => {}, cuts);
    if (!result.ok || exportCancelled) throw new Error('Export cancelled');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: timedOut ? 'The GPU check timed out after 45 seconds.'
      : exportCancelled ? 'Export cancelled' : aiError(err) };
  } finally {
    clearTimeout(timeout);
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function runProjectExport(
  rawProject: ProjectPayload,
  config: ExportConfig,
  onProgress: (ev: ExportProgressEvent) => void
): Promise<ExportResult> {
  exportCancelled = false;
  const project = resolveProjectBackdropClips(resolveProjectBuiltinLuts(rawProject), config);
  const problem = checkExportInputs(project, config);
  if (problem) {
    onProgress({ stage: 'error', percent: 0, message: problem, error: problem });
    return { ok: false, error: problem };
  }
  const caps = await detectCapabilities();
  const ffmpeg = resolveFfmpegPath();
  let useNvenc =
    config.encoder === 'nvenc'
      ? caps.nvencAvailable
      : config.encoder === 'auto'
        ? caps.nvencAvailable
        : false;
  let useVulkanGpu = Boolean(caps.libplaceboVulkanAvailable);

  const outW = config.width - (config.width % 2);
  const outH = config.height - (config.height % 2);
  const fps = config.fps || 30;

  const assetMap = new Map<string, MediaAsset>();
  for (const a of project.assets) assetMap.set(a.id, a);

  const trackMap = new Map(project.tracks.map((t, idx) => [t.id, { track: t, order: idx }]));

  const activeClips = project.clips.filter((c) => {
    if (c.disabled) return false;
    const tInfo = trackMap.get(c.trackId);
    if (!tInfo) return false;
    if (tInfo.track.hidden && c.kind !== 'audio') return false;
    return c.durationMs > 30;
  });

  if (activeClips.length === 0) {
    return { ok: false, error: 'Timeline is empty. Add at least one clip before exporting.' };
  }

  const totalDurationMs = Math.max(500, ...activeClips.map((c) => c.timelineStartMs + c.durationMs));
  const totalSec = totalDurationMs / 1000;

  const rangeStartSec =
    config.useInOutRange && project.inPointMs !== null ? Math.max(0, project.inPointMs / 1000) : 0;
  const rangeEndSec =
    config.useInOutRange && project.outPointMs !== null && project.outPointMs > (project.inPointMs ?? 0)
      ? Math.min(totalSec, project.outPointMs / 1000)
      : totalSec;
  const exportDurSec = Math.max(0.2, rangeEndSec - rangeStartSec);

  // Video, image & adjustment-layer clips sorted bottom-to-top (V1 below V2)
  const visualClips = activeClips
    .filter(
      (c) =>
        c.kind === 'adjustment' ||
        ((c.kind === 'video' || c.kind === 'image') && c.assetId && assetMap.has(c.assetId))
    )
    .sort((a, b) => {
      const oa = trackMap.get(a.trackId)?.order ?? 0;
      const ob = trackMap.get(b.trackId)?.order ?? 0;
      if (oa !== ob) return ob - oa;
      return a.timelineStartMs - b.timelineStartMs;
    });

  // Text / caption clips (separate pre-rendered title overlays if provided)
  const titleOverlayPaths: Record<string, string> = { ...(config.titleOverlayPaths || {}) };
  const textClips = activeClips.filter((c) => c.kind === 'text');
  for (const title of textClips) {
    if (title.id in titleOverlayPaths && !fs.existsSync(titleOverlayPaths[title.id])) {
      const error = `Missing title overlay for "${title.name}". Retry export.`;
      onProgress({ stage: 'error', percent: 0, message: error, error });
      return { ok: false, error };
    }
  }
  const assTextClips = textClips.filter((c) => !(c.id in titleOverlayPaths));
  const overlayTitleClips = textClips.filter((c) => Boolean(titleOverlayPaths[c.id] && fs.existsSync(titleOverlayPaths[c.id])));

  // Audio-producing clips (honors Track Solo + Mute)
  const anySoloAudio = project.tracks.some((t) => t.type !== 'text' && t.solo);
  const audioClips = activeClips.filter((c) => {
    const tInfo = trackMap.get(c.trackId);
    const hasVolKf = Boolean(c.keyframes?.volume?.some((p) => p.value > 0.001));
    if (!tInfo || tInfo.track.muted || (tInfo.track.volume ?? 1) <= 0.001 || c.muted || (c.volume <= 0.001 && !hasVolKf)) return false;
    if (anySoloAudio && !tInfo.track.solo) return false;
    if (!c.assetId) return false;
    const asset = assetMap.get(c.assetId);
    if (!asset) return false;
    return c.kind === 'audio' || (c.kind === 'video' && asset.hasAudio);
  });

  const chunks = planExportChunks(rangeStartSec, rangeEndSec, fps, visualClips, textClips, useNvenc || useVulkanGpu);
  const bgHex = (project.bgColor || '#09090D').replace('#', '0x');
  const aiPlan = planExportAi(config.aiEnhance, outW, outH, fps);
  if (aiPlan?.problem) {
    onProgress({ stage: 'error', percent: 0, message: aiPlan.problem, error: aiPlan.problem });
    return { ok: false, error: aiPlan.problem };
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shutdacut-exp-'));
  const hasAiPostPass = Boolean(aiPlan);
  let stagingDir: string | undefined;
  let keepStaging = false;

  fs.mkdirSync(path.dirname(config.outputPath), { recursive: true });
  const vignettePamCache = new Map<string, string>();
  const blendedLutCache = new Map<string, string | null>();
  const placeboHookCache = new Map<string, string | null>();

  const renderVideoChunk = async (
    chunk: ExportChunkSpec,
    chunkOutPath: string,
    tryNvenc: boolean,
    useCudaDecode: boolean,
    tryVulkanGpu: boolean,
    onChunkSec: (sec: number, speed?: string) => void
  ): Promise<{ ok: boolean; stderrTail: string; error?: string }> => {
    const chunkStartSec = chunk.startSec;
    const chunkEndSec = chunk.endSec;
    const chunkDurSec = chunk.durSec;

    // Select ONLY visual clips overlapping this chunk's [startSec, endSec) window
    const chunkVisualEntries: Array<{
      clip: TimelineClip;
      asset: MediaAsset | null;
      outTail: ReturnType<typeof findOutgoingTransitionTail>;
      hasPrevClip: boolean;
      effectiveTlStartSec: number;
      effectiveTlEndSec: number;
      visStartSec: number;
      visEndSec: number;
    }> = [];

    for (const clip of visualClips) {
      const tlStartSec = clip.timelineStartMs / 1000;
      const outTail = clip.kind === 'adjustment' ? null : findOutgoingTransitionTail(clip, visualClips);
      const hasPrevClip = clip.kind === 'adjustment' ? false : Boolean(findAdjacentPrevClip(clip, visualClips));
      const outTailSecNum = outTail ? outTail.durationMs / 1000 : 0;
      const effDurMs = clip.durationMs + (outTail ? outTail.durationMs : 0);
      const tr = clip.transitionIn;
      const trDurSecNum =
        tr && tr.type !== 'none' && tr.durationMs > 30
          ? Math.min(clip.durationMs * 0.85, tr.durationMs) / 1000
          : 0;

      let effectiveTlStartSec = tlStartSec;
      let effectiveTlEndSec = (clip.timelineStartMs + effDurMs) / 1000;
      if (clip.kind !== 'adjustment') {
        if (tr && trDurSecNum > 0.03 && hasPrevClip && (tr.type === 'dip_black' || tr.type === 'dip_white')) {
          effectiveTlStartSec = tlStartSec + trDurSecNum * 0.5;
        }
        if (outTail && outTailSecNum > 0.03 && (outTail.type === 'dip_black' || outTail.type === 'dip_white')) {
          effectiveTlEndSec = (clip.timelineStartMs + clip.durationMs) / 1000 + outTailSecNum * 0.5;
        }
      }

      if (effectiveTlStartSec >= chunkEndSec - 0.001 || effectiveTlEndSec <= chunkStartSec + 0.001) {
        continue;
      }
      const visStartSec = Math.max(0, effectiveTlStartSec - chunkStartSec);
      const visEndSec = Math.min(chunkDurSec, effectiveTlEndSec - chunkStartSec);
      if (visEndSec <= visStartSec + 0.002) continue;

      chunkVisualEntries.push({
        clip,
        asset: clip.assetId ? assetMap.get(clip.assetId) ?? null : null,
        outTail,
        hasPrevClip,
        effectiveTlStartSec,
        effectiveTlEndSec,
        visStartSec,
        visEndSec,
      });
    }

    // Pre-check ASS subtitles & title overlays overlapping this chunk (needed to decide GPU fast paths!)
    const assPath = buildAssSubtitleFile(assTextClips, outW, outH, chunk.startMs, chunk.endMs, tempDir, `c${chunk.index}`);
    const overlappingTitleClips = overlayTitleClips.filter((tClip) => {
      const tStart = tClip.timelineStartMs / 1000;
      const tEnd = (tClip.timelineStartMs + tClip.durationMs) / 1000;
      return tStart < chunkEndSec - 0.001 && tEnd > chunkStartSec + 0.001;
    });

    // ── Premiere-Style Fast Paths (Smart Render Stream Copy + Zero-Copy NVDEC→CUDA→NVENC) ──
    if (
      chunkVisualEntries.length === 1 &&
      !assPath &&
      overlappingTitleClips.length === 0
    ) {
      const only = chunkVisualEntries[0];
      const { clip, asset, visStartSec, visEndSec, outTail } = only;
      const coversWhole = visStartSec <= 0.002 && visEndSec >= chunkDurSec - 0.002;
      const hasScaleKf = Boolean(clip.keyframes?.scale && clip.keyframes.scale.length > 1);
      const hasPosKf = Boolean(
        (clip.keyframes?.x && clip.keyframes.x.length > 0) ||
          (clip.keyframes?.y && clip.keyframes.y.length > 0) ||
          (clip.keyframes?.rotation && clip.keyframes.rotation.length > 0) ||
          (clip.keyframes?.opacity && clip.keyframes.opacity.length > 1)
      );
      const effScaleX = clip.transform.boxScaleX ?? clip.transform.scale;
      const effScaleY = clip.transform.boxScaleY ?? clip.transform.scale;
      const hasCrop =
        (clip.transform.cropTop || 0) +
          (clip.transform.cropBottom || 0) +
          (clip.transform.cropLeft || 0) +
          (clip.transform.cropRight || 0) >
        0.005;
      const hasTr = Boolean(
        (clip.transitionIn && clip.transitionIn.type !== 'none' && clip.transitionIn.durationMs > 30) ||
          (outTail && outTail.durationMs > 30)
      );
      const hasFade = clip.fadeInMs > 30 || clip.fadeOutMs > 30;
      const hasAnim = Boolean(
        clip.animation &&
          ((clip.animation.inType && clip.animation.inType !== 'none') ||
            (clip.animation.outType && clip.animation.outType !== 'none') ||
            (clip.animation.comboType && clip.animation.comboType !== 'none'))
      );
      const hasVfx = Boolean(
        clip.videoFx &&
          (clip.videoFx.denoise ||
            clip.videoFx.deflicker ||
            clip.videoFx.blurBg ||
            (clip.videoFx.dreamGlow || 0) > 0.01 ||
            (clip.videoFx.rgbSplit || 0) > 0.01 ||
            (clip.videoFx.vhsRetro || 0) > 0.01 ||
            (clip.videoFx.filmGrain || 0) > 0.01 ||
            (clip.videoFx.cinemaBars || 0) > 0.01 ||
            (clip.videoFx.mosaic || 0) > 0.01 ||
            (clip.videoFx.tiltShift || 0) > 0.01 ||
            (clip.videoFx.oldFilm || 0) > 0.01 ||
            (clip.videoFx.lightLeak || 0) > 0.01 ||
            (clip.videoFx.halation || 0) > 0.01 ||
            (clip.videoFx.prismEdge || 0) > 0.01 ||
            (clip.videoFx.anamorphicFlare || 0) > 0.01 ||
            (clip.videoFx.impactShake || 0) > 0.02 ||
            (clip.videoFx.whipBlur || 0) > 0.02)
      );
      const hasSpeedCurve = Boolean(clip.speedCurve && clip.speedCurve !== 'none');
      const cpuColorFilters = buildColorFilters(clip.color, true);
      const hasCubeLut = Boolean(clip.color.enabled && clip.color.lutPath && fs.existsSync(clip.color.lutPath));
      const hasMask = Boolean(clip.mask && clip.mask.shape !== 'none');
      const hasChromaKey = Boolean(clip.chromaKey?.enabled);
      const hasBlendMode = Boolean(ffmpegBlendMode(clip.transform.blendMode));
      const vigStrength = clip.color.enabled && (clip.color.vignette || 0) > 0.02 ? clip.color.vignette : 0;
      const hasGrad = Boolean(clip.color.enabled && clip.color.gradientOverlay && clip.color.gradientOverlay !== 'none');
      const aspectMatchesOut =
        Boolean(asset && asset.width > 0 && asset.height > 0) &&
        Math.abs(asset!.width / asset!.height - outW / outH) < 0.02;

      const isPureFullscreenVideo =
        clip.kind === 'video' &&
        Boolean(asset) &&
        !asset!.isHdr &&
        aspectMatchesOut &&
        coversWhole &&
        Math.abs(clip.speed - 1) < 0.005 &&
        !hasSpeedCurve &&
        !clip.smoothSlowMo &&
        clip.transform.fit === 'cover' &&
        !hasScaleKf &&
        !hasPosKf &&
        !hasCrop &&
        !clip.transform.flipH &&
        !clip.transform.flipV &&
        Math.abs(effScaleX - 1) < 0.005 &&
        Math.abs(effScaleY - 1) < 0.005 &&
        Math.abs(clip.transform.x) < 0.002 &&
        Math.abs(clip.transform.y) < 0.002 &&
        Math.abs(clip.transform.rotation) <= 0.1 &&
        (clip.transform.borderRadius || 0) <= 0.5 &&
        (clip.transform.borderWidth || 0) <= 0.3 &&
        Math.abs(clip.transform.faceCropBias || 0) <= 0.01 &&
        clip.transform.opacity >= 0.99 &&
        !hasTr &&
        !hasFade &&
        !hasAnim &&
        !hasVfx &&
        !hasMask &&
        !hasChromaKey &&
        !hasBlendMode &&
        cpuColorFilters.length === 0 &&
        !hasCubeLut;

      if (isPureFullscreenVideo && asset) {
        const clipElapsedSec = Math.max(0, chunkStartSec + visStartSec - clip.timelineStartMs / 1000);
        const exactSrcStartSec = clip.sourceStartMs / 1000 + clipElapsedSec;

        // 1. Smart Render Stream-Copy Pass-Through (Premiere BuildSmartRenderSegmentMap equivalent!)
        // Only for clean single-chunk H.264 exports starting at 0s with exact resolution/fps match (zero GOP seam risk!)
        const canSmartCopy =
          chunks.length === 1 &&
          !hasAiPostPass &&
          (config.codec || 'h264') === 'h264' &&
          (config.rateControl || 'cq') === 'cq' &&
          vigStrength === 0 &&
          !hasGrad &&
          exactSrcStartSec < 0.02 &&
          (asset.codec || '').toLowerCase() === 'h264' &&
          asset.width === outW &&
          asset.height === outH &&
          Math.abs((asset.fps || fps) - fps) < 0.15;

        if (canSmartCopy) {
          const copyArgs = [
            '-y',
            '-hide_banner',
            '-loglevel',
            'warning',
            '-stats',
            '-t',
            chunkDurSec.toFixed(4),
            '-i',
            asset.filePath,
            '-map',
            '0:v:0',
            '-an',
            '-c:v',
            'copy',
            '-video_track_timescale',
            '90000',
            chunkOutPath,
          ];
          const copyRes = await spawnFfmpegProcess(ffmpeg, copyArgs, (text) => {
            const timeMatch = text.match(/time=(\d+):(\d+):(\d+\.\d+)/);
            const speedMatch = text.match(/speed=\s*([\d.]+x)/);
            if (timeMatch) {
              const sec = Number(timeMatch[1]) * 3600 + Number(timeMatch[2]) * 60 + Number(timeMatch[3]);
              onChunkSec(sec, speedMatch?.[1]);
            }
          });
          if (copyRes.ok) return copyRes;
        }

        // 2. Zero-Copy Pure CUDA VRAM Pipeline (NVDEC → scale_cuda → [overlay_cuda] → h264_nvenc)
        if (tryNvenc && useCudaDecode && isNvdecSafeAsset(asset)) {
          const zcArgs: string[] = [
            '-y',
            '-hide_banner',
            '-loglevel',
            'warning',
            '-stats',
            '-hwaccel',
            'cuda',
            '-hwaccel_output_format',
            'cuda',
            '-extra_hw_frames',
            outW * outH >= 5_000_000 ? '4' : '8',
          ];
          if (exactSrcStartSec > 0.01) {
            zcArgs.push('-ss', exactSrcStartSec.toFixed(4));
          }
          zcArgs.push('-t', (chunkDurSec + 0.45).toFixed(4), '-i', asset.filePath);

          const zcOverlayPams: string[] = [];
          if (hasGrad) {
            const gPam = buildGradientPamFile(
              clip.color.gradientOverlay!,
              clip.color.gradientOpacity ?? 0.35,
              tempDir,
              `c${chunk.index}-zcg`
            );
            if (gPam) zcOverlayPams.push(gPam);
          }
          if (vigStrength > 0.02) {
            const vPam = buildVignettePamFile(vigStrength, tempDir, vignettePamCache);
            if (vPam) zcOverlayPams.push(vPam);
          }

          if (zcOverlayPams.length === 0) {
            const needResize = asset.width !== outW || asset.height !== outH;
            if (needResize) {
              zcArgs.push('-vf', `scale_cuda=${outW}:${outH}:interp_algo=lanczos:passthrough=1`);
            }
            zcArgs.push('-map', '0:v:0');
          } else {
            zcOverlayPams.forEach((p) => zcArgs.push('-i', p));
            const zcFilters: string[] = [
              `[0:v]scale_cuda=${outW}:${outH}:interp_algo=lanczos:format=yuv420p[zcmain]`,
            ];
            let curLbl = 'zcmain';
            zcOverlayPams.forEach((_p, oIdx) => {
              const ovLbl = `zcov${oIdx}`;
              const nextLbl = oIdx === zcOverlayPams.length - 1 ? 'vout' : `zcm${oIdx}`;
              zcFilters.push(`[${oIdx + 1}:v]scale=${outW}:${outH}:flags=bilinear,format=yuva420p,hwupload_cuda[${ovLbl}]`);
              zcFilters.push(`[${curLbl}][${ovLbl}]overlay_cuda=0:0:eof_action=repeat[${nextLbl}]`);
              curLbl = nextLbl;
            });
            zcArgs.push('-filter_complex', zcFilters.join(';'), '-map', `[${curLbl}]`);
          }

          zcArgs.push(
            '-an',
            '-r',
            String(fps),
            '-frames:v',
            String(chunk.frameCount),
            '-video_track_timescale',
            '90000',
            ...buildEncoderArgs(true, config, true),
            chunkOutPath
          );

          return spawnFfmpegProcess(ffmpeg, zcArgs, (text) => {
            const timeMatch = text.match(/time=(\d+):(\d+):(\d+\.\d+)/);
            const speedMatch = text.match(/speed=\s*([\d.]+x)/);
            if (timeMatch) {
              const sec = Number(timeMatch[1]) * 3600 + Number(timeMatch[2]) * 60 + Number(timeMatch[3]);
              onChunkSec(sec, speedMatch?.[1]);
            }
          });
        }
      }
    }

    // ── Premiere-Style Pure Vulkan GPU 3D-LUT + Vignette Fast Path ───────────
    // Handles single fullscreen video clip + optional full-chunk Adjustment Layer (.cube LUT + vignette)
    // using Vulkan hwdecode -> libplacebo 16-bit 3D LUT+Vignette GPU shader -> NVENC (~1.0x-2.0x real-time at 4K60!)
    if (
      tryVulkanGpu &&
      tryNvenc &&
      !assPath &&
      overlappingTitleClips.length === 0 &&
      (chunkVisualEntries.length === 1 || chunkVisualEntries.length === 2)
    ) {
      const vidEntry = chunkVisualEntries[0];
      const adjEntry = chunkVisualEntries.length === 2 ? chunkVisualEntries[1] : null;
      const vClip = vidEntry.clip;
      const vAsset = vidEntry.asset;
      const adjClip = adjEntry?.clip ?? null;

      const vCoversWhole = vidEntry.visStartSec <= 0.002 && vidEntry.visEndSec >= chunkDurSec - 0.002;
      const vHasFadeIn = vClip.fadeInMs > 30 && vClip.timelineStartMs / 1000 - chunkStartSec + vClip.fadeInMs / 1000 > 0 && vClip.timelineStartMs / 1000 - chunkStartSec < chunkDurSec;
      const vLocalEnd = (vClip.timelineStartMs + vClip.durationMs) / 1000 - chunkStartSec;
      const vHasFadeOut = vClip.fadeOutMs > 30 && vClip.durationMs > vClip.fadeOutMs && vLocalEnd - vClip.fadeOutMs / 1000 < chunkDurSec && vLocalEnd > 0;
      const vTr = vClip.transitionIn;
      const vTrDur = vTr && vTr.type !== 'none' && vTr.durationMs > 30 ? Math.min(vClip.durationMs * 0.85, vTr.durationMs) / 1000 : 0;
      const vTrActive = Boolean(vTr && vTrDur > 0.03 && vClip.timelineStartMs / 1000 - chunkStartSec + vTrDur > 0 && vClip.timelineStartMs / 1000 - chunkStartSec < chunkDurSec);
      const vOutTailActive = Boolean(vidEntry.outTail && vidEntry.outTail.durationMs > 30 && vLocalEnd + vidEntry.outTail.durationMs / 1000 > 0 && vLocalEnd < chunkDurSec);
      const vEffScaleX = vClip.transform.boxScaleX ?? vClip.transform.scale;
      const vEffScaleY = vClip.transform.boxScaleY ?? vClip.transform.scale;
      const vHasCrop =
        (vClip.transform.cropTop || 0) + (vClip.transform.cropBottom || 0) + (vClip.transform.cropLeft || 0) + (vClip.transform.cropRight || 0) > 0.005;
      const vHasKf = Boolean(
        (vClip.keyframes?.scale && vClip.keyframes.scale.length > 0) ||
          (vClip.keyframes?.x && vClip.keyframes.x.length > 0) ||
          (vClip.keyframes?.y && vClip.keyframes.y.length > 0) ||
          (vClip.keyframes?.rotation && vClip.keyframes.rotation.length > 0) ||
          (vClip.keyframes?.opacity && vClip.keyframes.opacity.length > 0)
      );
      const vHasAnim = Boolean(
        vClip.animation &&
          ((vClip.animation.inType && vClip.animation.inType !== 'none') ||
            (vClip.animation.outType && vClip.animation.outType !== 'none') ||
            (vClip.animation.comboType && vClip.animation.comboType !== 'none'))
      );
      const vHasVfx = Boolean(
        vClip.videoFx &&
          (vClip.videoFx.denoise || vClip.videoFx.deflicker || vClip.videoFx.blurBg ||
            (vClip.videoFx.dreamGlow || 0) > 0.01 || (vClip.videoFx.rgbSplit || 0) > 0.01 ||
            (vClip.videoFx.vhsRetro || 0) > 0.01 || (vClip.videoFx.filmGrain || 0) > 0.01 ||
            (vClip.videoFx.cinemaBars || 0) > 0.01 || (vClip.videoFx.mosaic || 0) > 0.01 ||
            (vClip.videoFx.tiltShift || 0) > 0.01 || (vClip.videoFx.oldFilm || 0) > 0.01 ||
            (vClip.videoFx.lightLeak || 0) > 0.01 ||
            (vClip.videoFx.halation || 0) > 0.01 || (vClip.videoFx.prismEdge || 0) > 0.01 ||
            (vClip.videoFx.anamorphicFlare || 0) > 0.01 ||
            (vClip.videoFx.impactShake || 0) > 0.02 || (vClip.videoFx.whipBlur || 0) > 0.02)
      );
      const vCpuColors = buildColorFilters(vClip.color, true);
      const vHasLut = Boolean(vClip.color.enabled && vClip.color.lutPath && fs.existsSync(vClip.color.lutPath) && (vClip.color.intensity ?? 1) > 0.02);
      const vHasGrad = Boolean(vClip.color.enabled && vClip.color.gradientOverlay && vClip.color.gradientOverlay !== 'none');
      const vAspectMatchesOut =
        Boolean(vAsset && vAsset.width > 0 && vAsset.height > 0) &&
        Math.abs(vAsset!.width / vAsset!.height - outW / outH) < 0.02;

      const vCleanForVulkan =
        vClip.kind === 'video' &&
        Boolean(vAsset) &&
        !vAsset!.isHdr &&
        vAspectMatchesOut &&
        isNvdecSafeAsset(vAsset) &&
        vCoversWhole &&
        Math.abs(vClip.speed - 1) < 0.005 &&
        !(vClip.speedCurve && vClip.speedCurve !== 'none') &&
        !vClip.smoothSlowMo &&
        vClip.transform.fit === 'cover' &&
        !vHasKf &&
        !vHasCrop &&
        !vClip.transform.flipH &&
        !vClip.transform.flipV &&
        Math.abs(vEffScaleX - 1) < 0.005 &&
        Math.abs(vEffScaleY - 1) < 0.005 &&
        Math.abs(vClip.transform.x) < 0.002 &&
        Math.abs(vClip.transform.y) < 0.002 &&
        Math.abs(vClip.transform.rotation) <= 0.1 &&
        (vClip.transform.borderRadius || 0) <= 0.5 &&
        (vClip.transform.borderWidth || 0) <= 0.3 &&
        Math.abs(vClip.transform.faceCropBias || 0) <= 0.01 &&
        vClip.transform.opacity >= 0.99 &&
        !vHasFadeIn &&
        !vHasFadeOut &&
        !vTrActive &&
        !vOutTailActive &&
        !vHasAnim &&
        !vHasVfx &&
        !(vClip.mask && vClip.mask.shape !== 'none') &&
        !vClip.chromaKey?.enabled &&
        !ffmpegBlendMode(vClip.transform.blendMode) &&
        vCpuColors.length === 0 &&
        !vHasGrad;

      let lutClipForVulkan: TimelineClip | null = null;
      let combinedVigStrength = vClip.color.enabled && (vClip.color.vignette || 0) > 0.02 ? vClip.color.vignette : 0;
      let adjEligible = adjEntry === null;

      if (vCleanForVulkan && adjEntry && adjClip && adjClip.kind === 'adjustment') {
        const adjCoversWhole = adjEntry.visStartSec <= 0.002 && adjEntry.visEndSec >= chunkDurSec - 0.002;
        const adjLocalStart = adjClip.timelineStartMs / 1000 - chunkStartSec;
        const adjLocalEnd = (adjClip.timelineStartMs + adjClip.durationMs) / 1000 - chunkStartSec;
        const adjFadeIn = adjClip.fadeInMs > 30 && adjLocalStart + adjClip.fadeInMs / 1000 > 0;
        const adjFadeOut = adjClip.fadeOutMs > 30 && Math.max(adjLocalStart, adjLocalEnd - Math.min(adjClip.durationMs / 2, adjClip.fadeOutMs) / 1000) < chunkDurSec;
        const adjCpuColors = buildColorFilters(adjClip.color, true);
        const adjHasGrad = Boolean(adjClip.color.enabled && adjClip.color.gradientOverlay && adjClip.color.gradientOverlay !== 'none');
        const adjHasVfx = Boolean(
          adjClip.videoFx &&
            ((adjClip.videoFx.dreamGlow || 0) > 0.01 || (adjClip.videoFx.rgbSplit || 0) > 0.01 ||
              (adjClip.videoFx.vhsRetro || 0) > 0.01 || (adjClip.videoFx.filmGrain || 0) > 0.01 ||
              (adjClip.videoFx.cinemaBars || 0) > 0.01 || (adjClip.videoFx.mosaic || 0) > 0.01 ||
              (adjClip.videoFx.tiltShift || 0) > 0.01 || (adjClip.videoFx.oldFilm || 0) > 0.01 ||
              (adjClip.videoFx.lightLeak || 0) > 0.01 ||
              (adjClip.videoFx.halation || 0) > 0.01 || (adjClip.videoFx.prismEdge || 0) > 0.01 ||
              (adjClip.videoFx.anamorphicFlare || 0) > 0.01)
        );
        const adjHasLut = Boolean(adjClip.color.enabled && adjClip.color.lutPath && fs.existsSync(adjClip.color.lutPath) && (adjClip.color.intensity ?? 1) > 0.02);

        adjEligible =
          adjCoversWhole &&
          adjClip.transform.opacity >= 0.99 &&
          !adjFadeIn &&
          !adjFadeOut &&
          !adjHasGrad &&
          !(adjClip.mask && adjClip.mask.shape !== 'none') &&
          !(adjClip.keyframes?.opacity && adjClip.keyframes.opacity.length > 0) &&
          !ffmpegBlendMode(adjClip.transform.blendMode) &&
          !hasAdjustmentSpatialTransform(adjClip) &&
          adjCpuColors.length === 0 &&
          !adjHasVfx &&
          !(vHasLut && adjHasLut);

        if (adjEligible) {
          if (adjHasLut) lutClipForVulkan = adjClip;
          else if (vHasLut) lutClipForVulkan = vClip;
          if (adjClip.color.enabled && (adjClip.color.vignette || 0) > 0.02) {
            combinedVigStrength = Math.max(combinedVigStrength, adjClip.color.vignette);
          }
        }
      } else if (vCleanForVulkan && vHasLut) {
        lutClipForVulkan = vClip;
      }

      if (vCleanForVulkan && adjEligible && lutClipForVulkan && vAsset) {
        const hookPath = buildPlaceboLutHookFile(
          lutClipForVulkan.color.lutPath!,
          lutClipForVulkan.color.intensity ?? 1,
          combinedVigStrength,
          tempDir,
          placeboHookCache
        );
        if (hookPath) {
          const clipElapsedSec = Math.max(0, chunkStartSec + vidEntry.visStartSec - vClip.timelineStartMs / 1000);
          const exactSrcStartSec = vClip.sourceStartMs / 1000 + clipElapsedSec;
          const escapedHook = escapeFfmpegFilterPath(hookPath);
          const vkArgs: string[] = [
            '-y',
            '-hide_banner',
            '-loglevel',
            'warning',
            '-stats',
            '-init_hw_device',
            'vulkan=vk:0',
            '-hwaccel',
            'vulkan',
            '-hwaccel_output_format',
            'vulkan',
          ];
          if (exactSrcStartSec > 0.01) {
            vkArgs.push('-ss', exactSrcStartSec.toFixed(4));
          }
          vkArgs.push(
            '-t',
            (chunkDurSec + 0.45).toFixed(4),
            '-i',
            vAsset.filePath,
            '-vf',
            `libplacebo=w=${outW}:h=${outH}:custom_shader_path='${escapedHook}':format=nv12,hwdownload,format=nv12`,
            '-map',
            '0:v:0',
            '-an',
            '-r',
            String(fps),
            '-frames:v',
            String(chunk.frameCount),
            '-video_track_timescale',
            '90000',
            ...buildEncoderArgs(true, config, false),
            chunkOutPath
          );
          return spawnFfmpegProcess(ffmpeg, vkArgs, (text) => {
            const timeMatch = text.match(/time=(\d+):(\d+):(\d+\.\d+)/);
            const speedMatch = text.match(/speed=\s*([\d.]+x)/);
            if (timeMatch) {
              const sec = Number(timeMatch[1]) * 3600 + Number(timeMatch[2]) * 60 + Number(timeMatch[3]);
              onChunkSec(sec, speedMatch?.[1]);
            }
          });
        }
      }
    }

    const chunkUsesVulkanLut =
      tryVulkanGpu &&
      chunkVisualEntries.some(
        (e) =>
          e.clip.color.enabled &&
          Boolean(e.clip.color.lutPath && fs.existsSync(e.clip.color.lutPath)) &&
          (e.clip.color.intensity ?? 1) > 0.02
      );

    const args: string[] = [
      '-y',
      '-hide_banner',
      '-loglevel',
      'warning',
      '-stats',
      ...(chunkUsesVulkanLut ? ['-init_hw_device', 'vulkan=vk:0', '-filter_hw_device', 'vk'] : []),
      '-f',
      'lavfi',
      '-i',
      `color=c=${bgHex}:s=${outW}x${outH}:r=${fps}:d=${chunkDurSec.toFixed(4)}`,
    ];

    const chunkInputs: Array<{
      entry: (typeof chunkVisualEntries)[number];
      inputIdx: number;
      gradInputIdx?: number;
      vigInputIdx?: number;
      maskInputIdx?: number;
      fastSeekUsed: boolean;
      exactSrcStartSec: number;
      neededSrcDurSec: number;
    }> = [];
    let nextInputIdx = 1;

    for (let i = 0; i < chunkVisualEntries.length; i++) {
      const entry = chunkVisualEntries[i];
      const { clip, asset, visStartSec, visEndSec } = entry;
      let vidIdx = -1;
      let fastSeekUsed = false;
      let exactSrcStartSec = clip.sourceStartMs / 1000;
      let neededSrcDurSec = ((clip.durationMs + (entry.outTail ? entry.outTail.durationMs : 0)) * clip.speed) / 1000;

      if (clip.kind !== 'adjustment' && asset) {
        const visDurSec = Math.max(0.02, visEndSec - visStartSec);
        const hasSpeedCurve = Boolean(clip.speedCurve && clip.speedCurve !== 'none' && clip.kind === 'video');
        if (clip.kind === 'image') {
          args.push('-loop', '1', '-t', (visDurSec + 0.2).toFixed(3), '-i', asset.filePath);
        } else {
          const ext = path.extname(asset.filePath).toLowerCase();
          if (ext === '.webm') {
            const codecLower = (asset.codec || '').toLowerCase();
            args.push('-c:v', codecLower === 'vp9' ? 'libvpx-vp9' : 'libvpx');
          } else if (tryNvenc && useCudaDecode && isNvdecSafeAsset(asset)) {
            // Hardware NVDEC decode offloads 4K60 decoding from CPU even on hybrid LUT/caption chunks!
            args.push('-hwaccel', 'cuda');
          }
          if (clip.loop) {
            // Seamless infinite loop for short animated stickers (.webm/.gif) & video overlays
            args.push('-stream_loop', '-1');
          }
          if (!hasSpeedCurve) {
            // Fast demux-level pre-input seek (-ss / -t BEFORE -i): avoids decoding unused footage!
            const clipElapsedBeforeVisSec = Math.max(0, chunkStartSec + visStartSec - clip.timelineStartMs / 1000);
            const rawStartSec = clip.sourceStartMs / 1000 + clipElapsedBeforeVisSec * clip.speed;
            const loopSpanSec = Math.max(0.1, (clip.sourceDurationMs || asset.durationMs || 1000) / 1000);
            exactSrcStartSec = clip.loop ? rawStartSec % loopSpanSec : rawStartSec;
            neededSrcDurSec = visDurSec * clip.speed;
            if (exactSrcStartSec > 0.01) {
              args.push('-ss', exactSrcStartSec.toFixed(4));
            }
            args.push('-t', (neededSrcDurSec + 0.45).toFixed(4));
            fastSeekUsed = true;
          } else {
            // Speed curve evaluates over clip's full local PTS; still fast-seek to clip sourceStartMs
            exactSrcStartSec = clip.sourceStartMs / 1000;
            if (exactSrcStartSec > 0.01) {
              args.push('-ss', exactSrcStartSec.toFixed(4));
            }
            args.push('-t', (neededSrcDurSec + 0.5).toFixed(4));
            fastSeekUsed = true;
          }
          args.push('-i', asset.filePath);
        }
        vidIdx = nextInputIdx++;
      }

      let gradInputIdx: number | undefined;
      if (clip.color.enabled && clip.color.gradientOverlay && clip.color.gradientOverlay !== 'none') {
        const pam = buildGradientPamFile(
          clip.color.gradientOverlay,
          clip.color.gradientOpacity ?? 0.35,
          tempDir,
          `c${chunk.index}-i${i}`
        );
        if (pam) {
          args.push('-i', pam);
          gradInputIdx = nextInputIdx++;
        }
      }

      let vigInputIdx: number | undefined;
      if (clip.color.enabled && (clip.color.vignette || 0) > 0.02) {
        const vigPam = buildVignettePamFile(clip.color.vignette, tempDir, vignettePamCache);
        if (vigPam) {
          args.push('-i', vigPam);
          vigInputIdx = nextInputIdx++;
        }
      }

      let maskInputIdx: number | undefined;
      if (clip.mask && clip.mask.shape !== 'none') {
        if (clip.mask.shape === 'matte' && clip.mask.mattePath) {
          const isImg = /\.(png|jpg|jpeg|webp|bmp)$/i.test(clip.mask.mattePath);
          if (isImg) {
            args.push('-loop', '1', '-framerate', String(fps), '-t', (chunkDurSec + 0.2).toFixed(3), '-i', clip.mask.mattePath);
          } else {
            const matteSeekSec = Math.max(0, (chunkStartSec - clip.timelineStartMs / 1000) + ((clip.mask.matteOffsetMs || 0) / 1000));
            if (matteSeekSec > 0.001) args.push('-ss', matteSeekSec.toFixed(4));
            if (clip.mask.maskMode === 'alpha' && /\.webm$/i.test(clip.mask.mattePath)) args.push('-c:v', 'libvpx-vp9');
            args.push('-t', (chunkDurSec + 0.25).toFixed(3), '-i', clip.mask.mattePath);
          }
          maskInputIdx = nextInputIdx++;
        } else {
          const pgm = buildMaskPgmFile(clip.mask, outW, outH, tempDir, `c${chunk.index}-i${i}`);
          if (pgm) {
            args.push('-loop', '1', '-framerate', String(fps), '-t', (chunkDurSec + 0.2).toFixed(3), '-i', pgm);
            maskInputIdx = nextInputIdx++;
          }
        }
      }

      chunkInputs.push({ entry, inputIdx: vidIdx, gradInputIdx, vigInputIdx, maskInputIdx, fastSeekUsed, exactSrcStartSec, neededSrcDurSec });
    }

    // Pre-rendered Canvas2D RGBA Title overlays overlapping this chunk
    const chunkTitleOverlays: Array<{
      clip: TimelineClip;
      inputIdx: number;
      visStartSec: number;
      visEndSec: number;
    }> = [];
    for (const tClip of overlayTitleClips) {
      const tStart = tClip.timelineStartMs / 1000;
      const tEnd = (tClip.timelineStartMs + tClip.durationMs) / 1000;
      if (tStart >= chunkEndSec - 0.001 || tEnd <= chunkStartSec + 0.001) continue;
      const visStartSec = Math.max(0, tStart - chunkStartSec);
      const visEndSec = Math.min(chunkDurSec, tEnd - chunkStartSec);
      const seekInOverlay = Math.max(0, chunkStartSec + visStartSec - tStart);
      if (seekInOverlay > 0.005) {
        args.push('-ss', seekInOverlay.toFixed(4));
      }
      args.push('-t', (visEndSec - visStartSec + 0.2).toFixed(4), '-i', titleOverlayPaths[tClip.id]);
      chunkTitleOverlays.push({ clip: tClip, inputIdx: nextInputIdx++, visStartSec, visEndSec });
    }

    const filterParts: string[] = [];
    let currentVideoLabel = '0:v';
    let pendingGpuVignetteInputIdx: number | undefined;

    const appendCreativeVideoFxFilters = (
      inLabel: string,
      tagPrefix: string,
      vfx: TimelineClip['videoFx'],
      enableExpr?: string
    ): string => {
      if (!vfx) return inLabel;
      const dreamGlow = Math.max(0, Math.min(1, vfx.dreamGlow || 0));
      const rgbSplit = Math.max(0, Math.min(1, vfx.rgbSplit || 0));
      const vhsRetro = Math.max(0, Math.min(1, vfx.vhsRetro || 0));
      const filmGrain = Math.max(0, Math.min(1, vfx.filmGrain || 0));
      const cinemaBars = Math.max(0, Math.min(1, vfx.cinemaBars || 0));
      const mosaic = Math.max(0, Math.min(1, vfx.mosaic || 0));
      const tiltShift = Math.max(0, Math.min(1, vfx.tiltShift || 0));
      const oldFilm = Math.max(0, Math.min(1, vfx.oldFilm || 0));
      const lightLeak = Math.max(0, Math.min(1, vfx.lightLeak || 0));
      const halation = Math.max(0, Math.min(1, vfx.halation || 0));
      const prismEdge = Math.max(0, Math.min(1, vfx.prismEdge || 0));
      const anamorphicFlare = Math.max(0, Math.min(1, vfx.anamorphicFlare || 0));
      if (
        dreamGlow <= 0.01 &&
        rgbSplit <= 0.01 &&
        vhsRetro <= 0.01 &&
        filmGrain <= 0.01 &&
        cinemaBars <= 0.01 &&
        mosaic <= 0.01 &&
        tiltShift <= 0.01 &&
        oldFilm <= 0.01 &&
        lightLeak <= 0.01 &&
        halation <= 0.01 &&
        prismEdge <= 0.01 &&
        anamorphicFlare <= 0.01
      ) {
        return inLabel;
      }

      let cur = inLabel;
      const enOpt = enableExpr ? `:enable='${enableExpr}'` : '';

      if (mosaic > 0.01) {
        const blockPx = Math.max(4, Math.round((4 + mosaic * 42) * (outW / 1080)));
        const mw = Math.max(8, Math.round(outW / blockPx));
        const mh = Math.max(8, Math.round(outH / blockPx));
        const mOut = `${tagPrefix}mos`;
        if (enableExpr) {
          const mBase = `${tagPrefix}mb`;
          const mSrc = `${tagPrefix}ms`;
          const mPix = `${tagPrefix}mp`;
          filterParts.push(`[${cur}]split=2[${mBase}][${mSrc}]`);
          filterParts.push(`[${mSrc}]scale=${mw}:${mh}:flags=area,scale=${outW}:${outH}:flags=neighbor[${mPix}]`);
          filterParts.push(`[${mBase}][${mPix}]overlay=0:0:enable='${enableExpr}'[${mOut}]`);
        } else {
          filterParts.push(`[${cur}]scale=${mw}:${mh}:flags=area,scale=${outW}:${outH}:flags=neighbor[${mOut}]`);
        }
        cur = mOut;
      }

      if (tiltShift > 0.01) {
        const sigma = Math.max(4, Math.round((6 + tiltShift * 18) * (outW / 1080)));
        const ts0 = `${tagPrefix}ts0`;
        const ts1 = `${tagPrefix}ts1`;
        const tsb = `${tagPrefix}tsb`;
        const tso = `${tagPrefix}tso`;
        const wFactor = (0.35 + tiltShift * 0.65).toFixed(3);
        filterParts.push(`[${cur}]format=yuv420p,split=2[${ts0}][${ts1}]`);
        filterParts.push(`[${ts1}]gblur=sigma=${sigma}[${tsb}]`);
        filterParts.push(
          `[${ts0}][${tsb}]blend=all_expr='A*(1-${wFactor}*clip((abs(Y/H-0.5)-0.12)/0.30,0,1))+B*(${wFactor}*clip((abs(Y/H-0.5)-0.12)/0.30,0,1))'${enOpt}[${tso}]`
        );
        cur = tso;
      }

      if (dreamGlow > 0.01) {
        const sigma = Math.max(6, Math.round((8 + dreamGlow * 18) * (outW / 1080)));
        const op = Math.min(0.82, dreamGlow * 0.65).toFixed(3);
        const s0 = `${tagPrefix}dg0`;
        const s1 = `${tagPrefix}dg1`;
        const b1 = `${tagPrefix}dgb`;
        const out = `${tagPrefix}dgo`;
        filterParts.push(`[${cur}]format=rgb24,split=2[${s0}][${s1}]`);
        filterParts.push(`[${s1}]gblur=sigma=${sigma},eq=brightness=0.06:saturation=1.2,format=rgb24[${b1}]`);
        filterParts.push(`[${s0}][${b1}]blend=all_mode=screen:all_opacity=${op}${enOpt}[${out}]`);
        cur = out;
      }

      if (halation > 0.01) {
        const sigma = Math.max(4, Math.round((5 + halation * 12) * (outW / 1080)));
        const op = Math.min(0.85, halation * 0.72).toFixed(3);
        const h0 = `${tagPrefix}hl0`;
        const h1 = `${tagPrefix}hl1`;
        const hb = `${tagPrefix}hlb`;
        const ho = `${tagPrefix}hlo`;
        filterParts.push(`[${cur}]format=rgb24,split=2[${h0}][${h1}]`);
        filterParts.push(
          `[${h1}]lutrgb=r='clip((val-208)*5.5,0,255)':g='clip((val-208)*1.3,0,255)':b='clip((val-208)*0.35,0,255)',gblur=sigma=${sigma},format=rgb24[${hb}]`
        );
        filterParts.push(`[${h0}][${hb}]blend=all_mode=screen:all_opacity=${op}${enOpt}[${ho}]`);
        cur = ho;
      }

      if (anamorphicFlare > 0.01) {
        const sx = Math.max(12, Math.round((18 + anamorphicFlare * 48) * (outW / 1080)));
        const op = Math.min(0.85, anamorphicFlare * 0.72).toFixed(3);
        const a0 = `${tagPrefix}af0`;
        const a1 = `${tagPrefix}af1`;
        const ab = `${tagPrefix}afb`;
        const ao = `${tagPrefix}afo`;
        filterParts.push(`[${cur}]format=rgb24,split=2[${a0}][${a1}]`);
        filterParts.push(
          `[${a1}]lutrgb=r='clip((val-204)*5.0,0,255)':g='clip((val-204)*3.9,0,255)':b='clip((val-204)*2.1,0,255)',avgblur=sizeX=${sx}:sizeY=1,format=rgb24[${ab}]`
        );
        filterParts.push(`[${a0}][${ab}]blend=all_mode=screen:all_opacity=${op}${enOpt}[${ao}]`);
        cur = ao;
      }

      const simpleChain: string[] = [];
      const totalShift = Math.max(rgbSplit, vhsRetro * 0.38, prismEdge * 0.55);
      if (totalShift > 0.01) {
        const sh = Math.max(2, Math.round(totalShift * outW * 0.012));
        simpleChain.push('format=rgba', `rgbashift=rh=-${sh}:bh=${sh}${enOpt}`);
      }
      if (vhsRetro > 0.01) {
        const alpha = Math.min(0.45, vhsRetro * 0.36).toFixed(2);
        simpleChain.push(`drawgrid=w=0:h=4:t=2:c=black@${alpha}${enOpt}`);
      }
      if (filmGrain > 0.01) {
        const strength = Math.max(4, Math.round(6 + filmGrain * 30));
        simpleChain.push('format=yuv420p', `noise=alls=${strength}:allf=t+u${enOpt}`);
      }
      if (oldFilm > 0.01) {
        const k = oldFilm * 0.72;
        const ik = 1 - k;
        const rr = (ik + k * 0.393).toFixed(3), rg = (k * 0.769).toFixed(3), rb = (k * 0.189).toFixed(3);
        const gr = (k * 0.349).toFixed(3), gg = (ik + k * 0.686).toFixed(3), gb = (k * 0.168).toFixed(3);
        const br = (k * 0.272).toFixed(3), bg = (k * 0.534).toFixed(3), bb = (ik + k * 0.131).toFixed(3);
        simpleChain.push(
          `colorchannelmixer=${rr}:${rg}:${rb}:0:${gr}:${gg}:${gb}:0:${br}:${bg}:${bb}:0${enOpt}`,
          `vignette=angle=${(0.4 + oldFilm * 0.65).toFixed(2)}:eval=init${enOpt}`
        );
      }
      if (lightLeak > 0.01) {
        const warmR = (lightLeak * 0.14).toFixed(3);
        const warmG = (lightLeak * 0.05).toFixed(3);
        simpleChain.push(`colorbalance=rm=${warmR}:gm=${warmG}:rh=${warmR}:gh=${warmG}${enOpt}`);
      }
      if (cinemaBars > 0.01) {
        const barH = Math.max(2, Math.round(outH * 0.135 * cinemaBars));
        simpleChain.push(
          `drawbox=x=0:y=0:w=iw:h=${barH}:color=black@1:t=fill${enOpt}`,
          `drawbox=x=0:y=ih-${barH}:w=iw:h=${barH}:color=black@1:t=fill${enOpt}`
        );
      }

      if (simpleChain.length > 0) {
        const out = `${tagPrefix}fxo`;
        filterParts.push(`[${cur}]${simpleChain.join(',')}[${out}]`);
        cur = out;
      }
      return cur;
    };

    // Multiplies a clip's existing alpha (opacity, fades, PNG alpha, chroma key) with a grayscale PGM mask
    // instead of bare alphamerge, which would overwrite existing alpha and leave opaque black margins.
    const applyMultiplyMask = (
      srcLabel: string, mInputIdx: number, tag: string, clip: TimelineClip,
      placement?: { geometry: string[]; x: string; y: string; width: number; height: number }
    ): string => {
      const sRgb = `${tag}rgb`;
      const sAlp = `${tag}alp`;
      const aOld = `${tag}ao`;
      const mScaled = `${tag}ms`;
      const aMul = `${tag}am`;
      const mOut = `${tag}mo`;
      filterParts.push(`[${srcLabel}]format=rgba,split=2[${sRgb}][${sAlp}]`);
      filterParts.push(`[${sAlp}]alphaextract,format=gray[${aOld}]`);
      const mask = clip.mask!;
      const start = clip.timelineStartMs / 1000 - chunkStartSec;
      const filters: string[] = [];
      if (mask.shape === 'matte') {
        const delay = Math.max(0, start - (mask.matteOffsetMs ?? 0) / 1000);
        filters.push('setpts=PTS-STARTPTS', `fps=${fps}`,
          `tpad=start_mode=clone:start_duration=${delay.toFixed(5)}:stop_mode=clone:stop_duration=${chunkDurSec.toFixed(5)}`,
          `trim=duration=${chunkDurSec.toFixed(5)}`,
          mask.maskMode === 'alpha' ? 'format=rgba,alphaextract' : 'format=gray');
        const shift = Math.max(-1, Math.min(1, mask.choke ?? 0)) * 0.45;
        if (Math.abs(shift) > 0.00225) {
          const lo = Math.max(0, .08 - shift);
          const hi = Math.min(1, .92 - shift);
          const t = `clip((val/255-${lo})/${hi-lo},0,1)`;
          filters.push(`lut=y='255*${t}*${t}*(3-2*${t})'`);
        }
        if (mask.invert) filters.push('negate');
        if (placement) {
          filters.push(`scale=${placement.width}:${placement.height}:flags=bilinear`, 'setsar=1', ...placement.geometry);
          filterParts.push(`[${mInputIdx}:v]${filters.join(',')}[${tag}local]`);
          filterParts.push(`color=black:s=${outW}x${outH}:r=${fps}:d=${chunkDurSec.toFixed(5)},format=gray[${tag}bg]`);
          filters.length = 0;
          filters.push(`overlay=x=${placement.x}:y=${placement.y}:format=auto`, 'format=gray');
        } else {
          filters.push(`scale=${outW}:${outH}:flags=bilinear`);
        }
        const sigma = mask.feather * Math.min(outW, outH) * .06;
        if (sigma > .4) filters.push(`gblur=sigma=${sigma.toFixed(3)}`);
      } else {
        const animated = animatedMaskFilter(clip, start, outW / outH);
        if (animated) filters.push(animated);
        filters.push(`scale=${outW}:${outH}:flags=bilinear`, 'format=gray');
      }
      const input = placement ? `[${tag}bg][${tag}local]` : `[${mInputIdx}:v]`;
      filterParts.push(`${input}${filters.join(',')}[${mScaled}]`);
      filterParts.push(`[${aOld}][${mScaled}]blend=all_mode=multiply[${aMul}]`);
      filterParts.push(`[${sRgb}][${aMul}]alphamerge[${mOut}]`);
      return mOut;
    };

    chunkInputs.forEach(({ entry, inputIdx, gradInputIdx, vigInputIdx, maskInputIdx, neededSrcDurSec }, idx) => {
      const { clip, asset, outTail, hasPrevClip, visStartSec, visEndSec } = entry;
      const localTlStartNum = clip.timelineStartMs / 1000 - chunkStartSec;
      const localTlStart = localTlStartNum.toFixed(4);
      const localTlEndNum = (clip.timelineStartMs + clip.durationMs) / 1000 - chunkStartSec;
      const visStartStr = visStartSec.toFixed(4);
      const visEndStr = visEndSec.toFixed(4);
      const coversWholeChunk = visStartSec <= 0.002 && visEndSec >= chunkDurSec - 0.002;
      const isLastVisualEntry = idx === chunkInputs.length - 1;

      // ── Adjustment Layer (with Zero-Copy Fast Path + Global Transform, Blend Mode & Opacity Keyframes!) ──
      if (clip.kind === 'adjustment') {
        const colorFilters = buildColorFilters(clip.color, vigInputIdx !== undefined);
        const hasCubeLut = Boolean(clip.color.enabled && clip.color.lutPath && fs.existsSync(clip.color.lutPath));
        const lutIntensity = Math.max(0, Math.min(1, clip.color.intensity ?? 1));
        const hasActiveFadeIn = clip.fadeInMs > 30 && localTlStartNum + clip.fadeInMs / 1000 > 0;
        const foDur = Math.min(clip.durationMs / 2, clip.fadeOutMs) / 1000;
        const foSt = Math.max(localTlStartNum, localTlEndNum - foDur);
        const hasActiveFadeOut = clip.fadeOutMs > 30 && foSt < chunkDurSec;
        const adjBlend = ffmpegBlendMode(clip.transform.blendMode);
        const adjSpatial = hasAdjustmentSpatialTransform(clip);
        const adjOpKfExpr =
          clip.keyframes?.opacity && clip.keyframes.opacity.length > 0
            ? buildFfmpegKeyframeExpr(
                clip.keyframes.opacity,
                localTlStartNum,
                clip.transform.opacity,
                (v) => Math.max(0.02, Math.min(1, v)),
                'T'
              )
            : null;

        const canApplyInPlace =
          coversWholeChunk &&
          clip.transform.opacity >= 0.99 &&
          !adjOpKfExpr &&
          !hasActiveFadeIn &&
          !hasActiveFadeOut &&
          !adjBlend &&
          !adjSpatial &&
          gradInputIdx === undefined &&
          maskInputIdx === undefined;

        if (canApplyInPlace) {
          // ZERO split=2, ZERO rgba, ZERO overlay! ~2.2x faster for full-chunk Adjustment Layers!
          let adjCur = currentVideoLabel;
          let vignetteFusedIntoVulkan = false;
          if (colorFilters.length > 0) {
            const cOut = `adjcol${idx}`;
            filterParts.push(`[${adjCur}]${colorFilters.join(',')}[${cOut}]`);
            adjCur = cOut;
          }
          if (hasCubeLut && lutIntensity > 0.02) {
            const vkHook = chunkUsesVulkanLut
              ? buildPlaceboLutHookFile(
                  clip.color.lutPath!,
                  lutIntensity,
                  vigInputIdx !== undefined ? clip.color.vignette : 0,
                  tempDir,
                  placeboHookCache
                )
              : null;
            if (vkHook) {
              const escapedHook = escapeFfmpegFilterPath(vkHook);
              const lOut = `adjlut${idx}`;
              filterParts.push(
                `[${adjCur}]format=nv12,hwupload,libplacebo=custom_shader_path='${escapedHook}':format=nv12,hwdownload,format=nv12,format=yuv420p[${lOut}]`
              );
              adjCur = lOut;
              if (vigInputIdx !== undefined) vignetteFusedIntoVulkan = true;
            } else {
              const preBakedLut =
                lutIntensity < 0.95
                  ? buildBlendedCubeLutFile(clip.color.lutPath!, lutIntensity, tempDir, blendedLutCache)
                  : clip.color.lutPath!;
              if (preBakedLut) {
                const escapedLut = escapeFfmpegFilterPath(preBakedLut);
                const lOut = `adjlut${idx}`;
                filterParts.push(`[${adjCur}]format=gbrp,lut3d=file='${escapedLut}':interp=trilinear,format=yuv420p[${lOut}]`);
                adjCur = lOut;
              } else {
                const escapedLut = escapeFfmpegFilterPath(clip.color.lutPath!);
                const la = `adjla${idx}`;
                const lb = `adjlb${idx}`;
                const lc = `adjlc${idx}`;
                const lOut = `adjlut${idx}`;
                filterParts.push(`[${adjCur}]format=gbrp,split=2[${la}][${lb}]`);
                filterParts.push(`[${lb}]lut3d=file='${escapedLut}':interp=trilinear[${lc}]`);
                filterParts.push(
                  `[${la}][${lc}]blend=all_expr='A*(1-${lutIntensity.toFixed(3)})+B*${lutIntensity.toFixed(3)}',format=yuv420p[${lOut}]`
                );
                adjCur = lOut;
              }
            }
          }
          adjCur = appendCreativeVideoFxFilters(adjCur, `adjfx${idx}`, clip.videoFx);
        if ((clip.videoFx?.whipBlur ?? 0) > 0.02) {
          const sigma = Math.max(2, Math.round((clip.videoFx?.whipBlur || 0) * 14));
          const whipEnd = (localTlStartNum + 0.24).toFixed(4);
          const wOut = `adjwhip${idx}`;
          filterParts.push(`[${adjCur}]gblur=sigma=${sigma}:enable='between(t,${localTlStart},${whipEnd})'[${wOut}]`);
          adjCur = wOut;
        }
          if (vigInputIdx !== undefined && !vignetteFusedIntoVulkan) {
            // Defer final vignette to GPU overlay_cuda when nothing else runs on CPU after it!
            if (tryNvenc && useCudaDecode && isLastVisualEntry && !assPath && chunkTitleOverlays.length === 0) {
              pendingGpuVignetteInputIdx = vigInputIdx;
            } else {
              const vigLbl = `adjvig${idx}`;
              const vigOut = `adjvigo${idx}`;
              filterParts.push(`[${vigInputIdx}:v]scale=${outW}:${outH}:flags=bilinear,format=yuva420p[${vigLbl}]`);
              filterParts.push(`[${adjCur}][${vigLbl}]overlay=0:0:eof_action=repeat:format=yuv420[${vigOut}]`);
              adjCur = vigOut;
            }
          }
          currentVideoLabel = adjCur;
          return;
        }

        // Partial chunk overlap, transform, blend mode, mask, or fade/opacity < 100%
        const origLbl = `adjorig${idx}`;
        const workLbl = `adjwrk${idx}`;
        const nextBase = `vb${idx}`;
        filterParts.push(`[${currentVideoLabel}]split=2[${origLbl}][${workLbl}]`);
        let adjCur = workLbl;
        let partialVigFusedIntoVulkan = false;

        // Global Spatial Transform (Scale, Pos X/Y, Rotation, Flip H/V, Crop) on Adjustment Layer
        if (adjSpatial) {
          const xformFilters: string[] = ['format=rgba'];
          const ct = Math.max(0, Math.min(0.45, clip.transform.cropTop || 0));
          const cb = Math.max(0, Math.min(0.45, clip.transform.cropBottom || 0));
          const cl = Math.max(0, Math.min(0.45, clip.transform.cropLeft || 0));
          const cr = Math.max(0, Math.min(0.45, clip.transform.cropRight || 0));
          if (ct + cb + cl + cr > 0.002) {
            const cw = Math.max(2, Math.round(outW * (1 - cl - cr)));
            const ch = Math.max(2, Math.round(outH * (1 - ct - cb)));
            const cx = Math.round(outW * cl);
            const cy = Math.round(outH * ct);
            xformFilters.push(`crop=${cw}:${ch}:${cx}:${cy}`);
            xformFilters.push(`pad=${outW}:${outH}:${cx}:${cy}:color=black@1`);
          }
          if (clip.transform.flipH) xformFilters.push('hflip');
          if (clip.transform.flipV) xformFilters.push('vflip');
          const sc = Math.max(0.1, Math.min(4, clip.transform.scale || 1));
          const sw = Math.max(2, Math.round((outW * sc) / 2) * 2);
          const sh = Math.max(2, Math.round((outH * sc) / 2) * 2);
          if (sw !== outW || sh !== outH) {
            xformFilters.push(`scale=${sw}:${sh}:flags=lanczos`);
          }
          if (Math.abs(clip.transform.rotation) > 0.1) {
            const rad = ((clip.transform.rotation * Math.PI) / 180).toFixed(5);
            xformFilters.push(`rotate=${rad}:ow=rotw(${rad}):oh=roth(${rad}):fillcolor=black@0`);
          }
          const xOut = `adjxf${idx}`;
          const bgBlk = `adjbg${idx}`;
          const xComp = `adjxc${idx}`;
          const oxExpr = `(W-w)/2+(${(clip.transform.x || 0).toFixed(4)})*W/2`;
          const oyExpr = `(H-h)/2+(${(clip.transform.y || 0).toFixed(4)})*H/2`;
          filterParts.push(`[${adjCur}]${xformFilters.join(',')}[${xOut}]`);
          filterParts.push(`color=c=black:s=${outW}x${outH}:r=${fps}:d=${chunkDurSec.toFixed(4)},format=yuv420p[${bgBlk}]`);
          filterParts.push(`[${bgBlk}][${xOut}]overlay=x='${oxExpr}':y='${oyExpr}':shortest=1[${xComp}]`);
          adjCur = xComp;
        }

        if (colorFilters.length > 0) {
          const cOut = `adjcol${idx}`;
          filterParts.push(`[${adjCur}]${colorFilters.join(',')}[${cOut}]`);
          adjCur = cOut;
        }
        if (hasCubeLut && lutIntensity > 0.02) {
          const vkHook = chunkUsesVulkanLut
            ? buildPlaceboLutHookFile(
                clip.color.lutPath!,
                lutIntensity,
                vigInputIdx !== undefined ? clip.color.vignette : 0,
                tempDir,
                placeboHookCache
              )
            : null;
          if (vkHook) {
            const escapedHook = escapeFfmpegFilterPath(vkHook);
            const lOut = `adjlut${idx}`;
            filterParts.push(
              `[${adjCur}]format=nv12,hwupload,libplacebo=custom_shader_path='${escapedHook}':format=nv12,hwdownload,format=nv12[${lOut}]`
            );
            adjCur = lOut;
            if (vigInputIdx !== undefined) partialVigFusedIntoVulkan = true;
          } else {
            const preBakedLut =
              lutIntensity < 0.95
                ? buildBlendedCubeLutFile(clip.color.lutPath!, lutIntensity, tempDir, blendedLutCache)
                : clip.color.lutPath!;
            if (preBakedLut) {
              const escapedLut = escapeFfmpegFilterPath(preBakedLut);
              const lOut = `adjlut${idx}`;
              filterParts.push(`[${adjCur}]format=gbrp,lut3d=file='${escapedLut}':interp=trilinear[${lOut}]`);
              adjCur = lOut;
            } else {
              const escapedLut = escapeFfmpegFilterPath(clip.color.lutPath!);
              const la = `adjla${idx}`;
              const lb = `adjlb${idx}`;
              const lc = `adjlc${idx}`;
              const lOut = `adjlut${idx}`;
              filterParts.push(`[${adjCur}]format=rgb24,split=2[${la}][${lb}]`);
              filterParts.push(`[${lb}]lut3d=file='${escapedLut}':interp=trilinear[${lc}]`);
              filterParts.push(
                `[${la}][${lc}]blend=all_expr='A*(1-${lutIntensity.toFixed(3)})+B*${lutIntensity.toFixed(3)}'[${lOut}]`
              );
              adjCur = lOut;
            }
          }
        }
        if (vigInputIdx !== undefined && !partialVigFusedIntoVulkan) {
          const vigLbl = `adjvig${idx}`;
          const vigOut = `adjvigo${idx}`;
          filterParts.push(`[${vigInputIdx}:v]scale=${outW}:${outH}:flags=bilinear,format=yuva420p[${vigLbl}]`);
          filterParts.push(`[${adjCur}][${vigLbl}]overlay=0:0:eof_action=repeat:format=auto[${vigOut}]`);
          adjCur = vigOut;
        }
        if (gradInputIdx !== undefined) {
          const grOut = `adjgr${idx}`;
          const goOut = `adjgo${idx}`;
          filterParts.push(`[${gradInputIdx}:v]scale=${outW}:${outH},format=rgba[${grOut}]`);
          filterParts.push(`[${adjCur}]format=rgba[${adjCur}r]`);
          filterParts.push(`[${adjCur}r][${grOut}]overlay=0:0:shortest=0[${goOut}]`);
          adjCur = goOut;
        }
        adjCur = appendCreativeVideoFxFilters(adjCur, `adjfx${idx}`, clip.videoFx);
        if ((clip.videoFx?.whipBlur ?? 0) > 0.02) {
          const sigma = Math.max(2, Math.round((clip.videoFx?.whipBlur || 0) * 14));
          const whipEnd = (localTlStartNum + 0.24).toFixed(4);
          const wOut = `adjwhip${idx}`;
          filterParts.push(`[${adjCur}]gblur=sigma=${sigma}:enable='between(t,${localTlStart},${whipEnd})'[${wOut}]`);
          adjCur = wOut;
        }

        if (adjBlend) {
          // True Premiere-style Adjustment Layer Blend Mode (Soft Light, Screen, Overlay, Multiply, Add, Lighten)
          const origA = `adjoba${idx}`;
          const origB = `adjobb${idx}`;
          const bOrig = `adjbo${idx}`;
          const bTop = `adjbt${idx}`;
          const bOut = `adjbl${idx}`;
          filterParts.push(`[${origLbl}]split=2[${origA}][${origB}]`);
          filterParts.push(`[${origA}]format=gbrp[${bOrig}]`);
          filterParts.push(`[${adjCur}]format=gbrp[${bTop}]`);
          filterParts.push(`[${bOrig}][${bTop}]blend=all_mode=${adjBlend}[${bOut}]`);

          const alphaChain: string[] = ['format=rgba'];
          if (adjOpKfExpr) {
            alphaChain.push(`geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*(${adjOpKfExpr})'`);
          } else if (clip.transform.opacity < 0.99) {
            alphaChain.push(`colorchannelmixer=aa=${Math.max(0.02, clip.transform.opacity).toFixed(2)}`);
          }
          if (hasActiveFadeIn) {
            alphaChain.push(`fade=t=in:st=${localTlStart}:d=${(clip.fadeInMs / 1000).toFixed(3)}:alpha=1`);
          }
          if (hasActiveFadeOut) {
            alphaChain.push(`fade=t=out:st=${foSt.toFixed(3)}:d=${foDur.toFixed(3)}:alpha=1`);
          }
          const finAdj = `adjfin${idx}`;
          filterParts.push(`[${bOut}]${alphaChain.join(',')}[${finAdj}]`);
          let adjOverlaySrc = finAdj;
          if (maskInputIdx !== undefined) {
            adjOverlaySrc = applyMultiplyMask(finAdj, maskInputIdx, `adjmb${idx}`, clip);
          }
          const enClause = coversWholeChunk ? '' : `:enable='between(t,${visStartStr},${visEndStr})'`;
          filterParts.push(`[${origB}][${adjOverlaySrc}]overlay=0:0:eof_action=pass${enClause}[${nextBase}]`);
          currentVideoLabel = nextBase;
          return;
        }

        const alphaChain: string[] = ['format=rgba'];
        if (adjOpKfExpr) {
          alphaChain.push(`geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*(${adjOpKfExpr})'`);
        } else if (clip.transform.opacity < 0.99) {
          alphaChain.push(`colorchannelmixer=aa=${Math.max(0.02, clip.transform.opacity).toFixed(2)}`);
        }
        if (hasActiveFadeIn) {
          alphaChain.push(`fade=t=in:st=${localTlStart}:d=${(clip.fadeInMs / 1000).toFixed(3)}:alpha=1`);
        }
        if (hasActiveFadeOut) {
          alphaChain.push(`fade=t=out:st=${foSt.toFixed(3)}:d=${foDur.toFixed(3)}:alpha=1`);
        }
        const finAdj = `adjfin${idx}`;
        filterParts.push(`[${adjCur}]${alphaChain.join(',')}[${finAdj}]`);
        let adjOverlaySrc = finAdj;
        if (maskInputIdx !== undefined) {
          adjOverlaySrc = applyMultiplyMask(finAdj, maskInputIdx, `adjmn${idx}`, clip);
        }
        const enClause = coversWholeChunk ? '' : `:enable='between(t,${visStartStr},${visEndStr})'`;
        filterParts.push(`[${origLbl}][${adjOverlaySrc}]overlay=0:0:eof_action=pass${enClause}[${nextBase}]`);
        currentVideoLabel = nextBase;
        return;
      }

      // ── Video / Image Clip ──────────────────────────────────────────────────
      const outTailSecNum = outTail ? outTail.durationMs / 1000 : 0;
      const effDurMs = clip.durationMs + (outTail ? outTail.durationMs : 0);
      const localCutSecNum = localTlEndNum;

      const tr = clip.transitionIn;
      const trDurSecNum =
        tr && tr.type !== 'none' && tr.durationMs > 30
          ? Math.min(clip.durationMs * 0.85, tr.durationMs) / 1000
          : 0;
      const trActiveInChunk = Boolean(tr && trDurSecNum > 0.03 && localTlStartNum + trDurSecNum > 0 && localTlStartNum < chunkDurSec);
      const outTailActiveInChunk = Boolean(outTail && outTailSecNum > 0.03 && localCutSecNum + outTailSecNum > 0 && localCutSecNum < chunkDurSec);

      const hasScaleKf = Boolean(clip.keyframes?.scale && clip.keyframes.scale.length > 0);
      const effScaleX = clip.transform.boxScaleX ?? clip.transform.scale;
      const effScaleY = clip.transform.boxScaleY ?? clip.transform.scale;
      const maxScale = hasScaleKf
        ? Math.max(clip.transform.scale, ...clip.keyframes!.scale!.map((p) => p.value))
        : Math.max(effScaleX, effScaleY);
      const targetW = Math.max(2, Math.round((outW * (hasScaleKf ? 1 : effScaleX)) / 2) * 2);
      const targetH = Math.max(2, Math.round((outH * (hasScaleKf ? 1 : effScaleY)) / 2) * 2);
      const kfFaceBias = Math.max(-0.35, Math.min(0.35, clip.transform.faceCropBias || 0));
      const kfYFac = Math.max(0.05, Math.min(0.95, 0.5 - kfFaceBias)).toFixed(3);
      const maxW = Math.max(2, Math.round((outW * maxScale) / 2) * 2);
      const maxH = Math.max(2, Math.round((outH * maxScale) / 2) * 2);
      const kfCropYExpr = Math.abs(kfFaceBias) > 0.005 ? `(ih-${maxH})*${kfYFac}` : `(ih-${maxH})/2`;

      const scaleExpr = hasScaleKf
        ? clip.transform.fit === 'cover'
          ? `scale=${maxW}:${maxH}:force_original_aspect_ratio=increase,crop=${maxW}:${maxH}:(iw-${maxW})/2:${kfCropYExpr},scale=w='max(2,trunc(${outW}*(${buildFfmpegKeyframeExpr(clip.keyframes?.scale, localTlStartNum, clip.transform.scale)})/2)*2)':h='max(2,trunc(${outH}*(${buildFfmpegKeyframeExpr(clip.keyframes?.scale, localTlStartNum, clip.transform.scale)})/2)*2)':eval=frame`
          : `scale=w='max(2,trunc(${outW}*(${buildFfmpegKeyframeExpr(clip.keyframes?.scale, localTlStartNum, clip.transform.scale)})/2)*2)':h='max(2,trunc(${outH}*(${buildFfmpegKeyframeExpr(clip.keyframes?.scale, localTlStartNum, clip.transform.scale)})/2)*2)':force_original_aspect_ratio=decrease:eval=frame`
        : clip.transform.fit === 'cover'
          ? `scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH}`
          : `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease`;

      const preChain: string[] = [];
      const hasSpeedCurve = Boolean(clip.speedCurve && clip.speedCurve !== 'none' && clip.kind === 'video');
      if (clip.kind === 'video') {
        preChain.push(`trim=duration=${neededSrcDurSec.toFixed(4)}`);
        if (outTailActiveInChunk && outTailSecNum > 0.03) {
          preChain.push(`tpad=stop_mode=clone:stop_duration=${(outTailSecNum + 0.1).toFixed(3)}`);
        }
        if (hasSpeedCurve) {
          const curveSetpts = buildSpeedCurveFfmpegSetpts(
            clip.speedCurve!,
            effDurMs / 1000,
            clip.speed,
            localTlStartNum,
            clip.curveWindow,
            clip.speedCurvePoints
          );
          preChain.push(`setpts='${curveSetpts}'`);
        } else {
          preChain.push(`setpts=(PTS-STARTPTS)/${clip.speed.toFixed(4)}+${visStartStr}/TB`);
        }
        if (clip.smoothSlowMo && (clip.speed < 0.98 || hasSpeedCurve)) {
          preChain.push(`minterpolate=fps=${fps}:mi_mode=mci:mc_mode=aobmc:vsbmc=1`);
        } else {
          const skipRedundantFps =
            !hasSpeedCurve &&
            Math.abs(clip.speed - 1) < 0.005 &&
            Boolean(asset && asset.fps > 0 && Math.abs(asset.fps - fps) < 0.15);
          if (!skipRedundantFps) {
            preChain.push(`fps=${fps}`);
          }
        }
        if (hasSpeedCurve) {
          preChain.push(`trim=start=0:duration=${chunkDurSec.toFixed(4)}`);
        }
      } else {
        preChain.push(`setpts=PTS-STARTPTS+${visStartStr}/TB`);
        preChain.push(`fps=${fps}`);
      }

      if (clip.videoFx?.denoise && clip.kind === 'video') {
        preChain.push('hqdn3d=3:2:4:3');
      }
      if (clip.videoFx?.deflicker && clip.kind === 'video') {
        preChain.push('deflicker=mode=pm:size=5');
      }
      // P2 Auto HDR10 / HLG / Dolby Vision -> Rec.709 SDR Tone-Mapping with explicit input transfer
      if (asset?.isHdr && clip.kind === 'video') {
        const tin = asset.colorTransfer === 'arib-std-b67' ? 'arib-std-b67' : 'smpte2084';
        preChain.push(
          `zscale=tin=${tin}:pin=bt2020:min=bt2020nc:t=linear:npl=100:p=bt709:m=gbr,format=gbrpf32le,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p`
        );
      }
      if ((clip.videoFx?.whipBlur ?? 0) > 0.02) {
        const sigma = Math.max(2, Math.round((clip.videoFx?.whipBlur || 0) * 14));
        const whipEnd = (localTlStartNum + 0.24).toFixed(4);
        preChain.push(`gblur=sigma=${sigma}:enable='between(t,${localTlStart},${whipEnd})'`);
      }
      const geometryStart = preChain.length;
      const ct = Math.max(0, Math.min(0.45, clip.transform.cropTop || 0));
      const cb = Math.max(0, Math.min(0.45, clip.transform.cropBottom || 0));
      const cl = Math.max(0, Math.min(0.45, clip.transform.cropLeft || 0));
      const cr = Math.max(0, Math.min(0.45, clip.transform.cropRight || 0));
      const fBias = Math.max(-0.35, Math.min(0.35, clip.transform.faceCropBias || 0));
      if (ct + cb + cl + cr > 0.005) {
        const cw = Math.max(0.1, 1 - cl - cr).toFixed(4);
        const ch = Math.max(0.1, 1 - ct - cb).toFixed(4);
        preChain.push(`crop=iw*${cw}:ih*${ch}:iw*${cl.toFixed(4)}:ih*${ct.toFixed(4)}`);
      }
      const skipNoopScale =
        !hasScaleKf &&
        clip.transform.fit === 'cover' &&
        ct + cb + cl + cr <= 0.005 &&
        Math.abs(fBias) <= 0.005 &&
        Boolean(asset && asset.width === targetW && asset.height === targetH);
      if (!skipNoopScale) {
        if (!hasScaleKf && clip.transform.fit === 'cover' && Math.abs(fBias) > 0.005) {
          const yFac = Math.max(0.05, Math.min(0.95, 0.5 - fBias)).toFixed(3);
          preChain.push(
            `scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH}:(iw-${targetW})/2:(ih-${targetH})*${yFac}`
          );
        } else {
          preChain.push(scaleExpr);
        }
      }
      // Flip the displayed box after fitting, including face-biased cover crops.
      if (clip.transform.flipH) preChain.push('hflip');
      if (clip.transform.flipV) preChain.push('vflip');
      const geometry = preChain.slice(geometryStart);
      if ((clip.transform.borderWidth ?? 0) > 0.5) {
        const bw = Math.max(1, Math.round(((clip.transform.borderWidth || 0) / 1080) * outW));
        const bHex = (clip.transform.borderColor || '#0C0D0F').replace('#', '').trim() || '0C0D0F';
        preChain.push(`drawbox=x=0:y=0:w=iw:h=ih:color=0x${bHex}@1.0:t=${bw}`);
      }

      // Run Chroma Key / Luma Key on raw source colors BEFORE color grading & 3D LUTs
      // so grading/LUTs never shift green/blue screen hues away from the key color.
      if (clip.chromaKey?.enabled) {
        preChain.push('format=rgba');
        const ck = clip.chromaKey;
        const sim = Math.max(0.02, Math.min(0.8, ck.similarity ?? 0.28)).toFixed(3);
        const blend = Math.max(0.01, Math.min(0.6, ck.smoothness ?? 0.12)).toFixed(3);
        if (ck.mode === 'luma_dark') {
          preChain.push(`lumakey=threshold=0:tolerance=${sim}:softness=${blend}`);
        } else if (ck.mode === 'luma_light') {
          preChain.push(`lumakey=threshold=1:tolerance=${sim}:softness=${blend}`);
        } else {
          const hex = (ck.keyColor || '#00D146').replace('#', '').trim().toUpperCase() || '00D146';
          preChain.push(`chromakey=color=0x${hex}:similarity=${sim}:blend=${blend}`);
          if ((ck.spillSuppress ?? 0) > 0.05) {
            const r = parseInt(hex.slice(0, 2), 16) || 0;
            const g = parseInt(hex.slice(2, 4), 16) || 0;
            const b = parseInt(hex.slice(4, 6), 16) || 0;
            const spillType = b > g && b > r ? 'blue' : 'green';
            preChain.push(`despill=type=${spillType}:mix=${Math.min(1, ck.spillSuppress).toFixed(2)}`);
          }
        }
      }

      // Determine whether this clip ACTUALLY needs an alpha channel in this chunk!
      const ext = asset ? path.extname(asset.filePath).toLowerCase() : '';
      const sourceMayHaveAlpha = ext === '.webm' || ext === '.png' || ext === '.gif' || ext === '.webp' || ext === '.mov';
      const hasActiveFadeIn = clip.fadeInMs > 30 && localTlStartNum + clip.fadeInMs / 1000 > 0 && localTlStartNum < chunkDurSec;
      const localFadeOutStart = localTlEndNum - clip.fadeOutMs / 1000;
      const hasActiveFadeOut =
        clip.fadeOutMs > 30 && clip.durationMs > clip.fadeOutMs && localFadeOutStart < chunkDurSec && localTlEndNum > 0;

      const anim = clip.animation;
      const animInDur =
        anim?.inType && anim.inType !== 'none'
          ? Math.max(0.12, Math.min((clip.durationMs / 1000) * 0.6, (anim.inDurMs ?? 450) / 1000))
          : 0;
      const animOutDur =
        anim?.outType && anim.outType !== 'none'
          ? Math.max(0.12, Math.min((clip.durationMs / 1000) * 0.6, (anim.outDurMs ?? 450) / 1000))
          : 0;
      const animOutStartNum = Math.max(localTlStartNum, localTlEndNum - animOutDur);
      const animInActive = animInDur > 0.05 && localTlStartNum + animInDur > 0 && localTlStartNum < chunkDurSec;
      const animOutActive = animOutDur > 0.05 && animOutStartNum < chunkDurSec && localTlEndNum > 0;

      const rotKfExpr =
        clip.keyframes?.rotation && clip.keyframes.rotation.length > 0
          ? buildFfmpegKeyframeExpr(
              clip.keyframes.rotation,
              localTlStartNum,
              clip.transform.rotation,
              (deg) => (deg * Math.PI) / 180
            )
          : null;
      const opKfExpr =
        clip.keyframes?.opacity && clip.keyframes.opacity.length > 0
          ? buildFfmpegKeyframeExpr(
              clip.keyframes.opacity,
              localTlStartNum,
              clip.transform.opacity,
              (v) => Math.max(0.02, Math.min(1, v)),
              'T'
            )
          : null;

      const needsAlphaTr =
        trActiveInChunk &&
        Boolean(
          tr &&
            (tr.type === 'fade' ||
              tr.type === 'dissolve' ||
              tr.type === 'film_dissolve' ||
              tr.type === 'zoomin' ||
              tr.type === 'cross_zoom' ||
              tr.type === 'glitch_cut' ||
              tr.type === 'light_burn' ||
              tr.type === 'additive_dissolve' ||
              tr.type === 'wipeleft' ||
              tr.type === 'wiperight' ||
              tr.type === 'split_open' ||
              tr.type === 'circleopen')
        );
      const needsAlphaOutTail =
        outTailActiveInChunk &&
        (outTail?.type === 'additive_dissolve' || outTail?.type === 'cross_zoom' || outTail?.type === 'light_burn');

      const hasImpactShake = (clip.videoFx?.impactShake ?? 0) > 0.02;
      const hasBorderRadius = (clip.transform.borderRadius || 0) > 0.5;
      const needsAlphaOtherThanFade =
        sourceMayHaveAlpha ||
        hasBorderRadius ||
        Boolean(clip.chromaKey?.enabled) ||
        maskInputIdx !== undefined ||
        Boolean(rotKfExpr) ||
        Math.abs(clip.transform.rotation) > 0.1 ||
        Boolean(opKfExpr) ||
        clip.transform.opacity < 0.99 ||
        needsAlphaTr ||
        needsAlphaOutTail ||
        animInActive ||
        animOutActive ||
        anim?.comboType === 'pendulum' ||
        anim?.comboType === 'handheld' ||
        anim?.comboType === 'beat_pulse' ||
        gradInputIdx !== undefined;

      const canUseBaseYuvFade =
        !needsAlphaOtherThanFade &&
        !hasImpactShake &&
        currentVideoLabel === '0:v' &&
        coversWholeChunk &&
        clip.transform.fit === 'cover' &&
        !hasScaleKf &&
        Math.abs(effScaleX - 1) < 0.005 &&
        Math.abs(effScaleY - 1) < 0.005 &&
        Math.abs(clip.transform.x) < 0.002 &&
        Math.abs(clip.transform.y) < 0.002 &&
        !(clip.keyframes?.x && clip.keyframes.x.length > 0) &&
        !(clip.keyframes?.y && clip.keyframes.y.length > 0) &&
        !(trActiveInChunk && tr && trDurSecNum > 0.03 && (tr.type === 'slideleft' || tr.type === 'slideright' || tr.type === 'whip_left' || tr.type === 'whip_right')) &&
        anim?.comboType !== 'ken_burns_in' &&
        anim?.comboType !== 'ken_burns_out' &&
        !ffmpegBlendMode(clip.transform.blendMode) &&
        !clip.videoFx?.blurBg;

      const needsAlpha = needsAlphaOtherThanFade || (!canUseBaseYuvFade && (hasActiveFadeIn || hasActiveFadeOut));
      const preserveSourceAlpha = Boolean(clip.chromaKey?.enabled || sourceMayHaveAlpha);

      const colorFilters = buildColorFilters(clip.color, vigInputIdx !== undefined);
      for (const cf of colorFilters) preChain.push(cf);
      const hasCubeLut = Boolean(clip.color.enabled && clip.color.lutPath && fs.existsSync(clip.color.lutPath));
      const lutIntensity = Math.max(0, Math.min(1, clip.color.intensity ?? 1));
      const vkClipHook =
        hasCubeLut && lutIntensity > 0.02 && chunkUsesVulkanLut && !preserveSourceAlpha
          ? buildPlaceboLutHookFile(clip.color.lutPath!, lutIntensity, 0, tempDir, placeboHookCache)
          : null;
      const preBakedClipLut =
        !vkClipHook && hasCubeLut && lutIntensity > 0.02
          ? lutIntensity < 0.95
            ? buildBlendedCubeLutFile(clip.color.lutPath!, lutIntensity, tempDir, blendedLutCache)
            : clip.color.lutPath!
          : null;
      if (vkClipHook) {
        const escapedHook = escapeFfmpegFilterPath(vkClipHook);
        preChain.push(
          'format=nv12',
          'hwupload',
          `libplacebo=custom_shader_path='${escapedHook}':format=nv12`,
          'hwdownload',
          'format=nv12'
        );
      } else if (preBakedClipLut) {
        const escapedLut = escapeFfmpegFilterPath(preBakedClipLut);
        preChain.push(preserveSourceAlpha ? 'format=gbrap' : 'format=gbrp', `lut3d=file='${escapedLut}':interp=trilinear`);
      }

      if (needsAlpha) {
        preChain.push('format=rgba');
      } else {
        preChain.push('format=yuv420p');
      }

      const postChain: string[] = [];
      if (hasBorderRadius) {
        const radPx = Math.max(2, Math.round(((clip.transform.borderRadius || 0) / 1080) * outW));
        const rExpr = `min(${radPx},min(W/2,H/2))`;
        postChain.push(
          `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(gt(hypot(max(0,max(${rExpr}-X,X-(W-${rExpr}))),max(0,max(${rExpr}-Y,Y-(H-${rExpr})))),${rExpr}),0,alpha(X,Y))'`
        );
      }
      if (rotKfExpr) {
        postChain.push(`rotate='${rotKfExpr}':c=none:ow=rotw(0):oh=roth(0)`);
      } else if (Math.abs(clip.transform.rotation) > 0.1) {
        const rad = ((clip.transform.rotation * Math.PI) / 180).toFixed(5);
        postChain.push(`rotate=${rad}:c=none:ow=rotw(${rad}):oh=roth(${rad})`);
      }
      if (opKfExpr) {
        postChain.push(`geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*(${opKfExpr})'`);
      } else if (clip.transform.opacity < 0.99) {
        postChain.push(`colorchannelmixer=aa=${Math.max(0.02, clip.transform.opacity).toFixed(2)}`);
      }
      if (hasActiveFadeIn) {
        postChain.push(
          canUseBaseYuvFade
            ? `fade=t=in:st=${localTlStart}:d=${(clip.fadeInMs / 1000).toFixed(3)}:color=${bgHex}`
            : `fade=t=in:st=${localTlStart}:d=${(clip.fadeInMs / 1000).toFixed(3)}:alpha=1`
        );
      }
      if (outTailActiveInChunk && outTail && outTailSecNum > 0.03) {
        const cutStr = localCutSecNum.toFixed(4);
        const halfStr = (outTailSecNum * 0.5).toFixed(4);
        if (outTail.type === 'dip_black') {
          postChain.push(`fade=t=out:st=${cutStr}:d=${halfStr}:color=black`);
        } else if (outTail.type === 'dip_white') {
          postChain.push(`fade=t=out:st=${cutStr}:d=${halfStr}:color=white`);
        } else if (outTail.type === 'additive_dissolve' || outTail.type === 'cross_zoom' || outTail.type === 'light_burn') {
          postChain.push(`fade=t=out:st=${cutStr}:d=${outTailSecNum.toFixed(4)}:alpha=1`);
        }
      }
      if (trActiveInChunk && tr && trDurSecNum > 0.03) {
        const trDurStr = trDurSecNum.toFixed(4);
        const trEndStr = (localTlStartNum + trDurSecNum).toFixed(4);
        if (tr.type === 'fade' || tr.type === 'dissolve' || tr.type === 'film_dissolve' || tr.type === 'zoomin' || tr.type === 'cross_zoom') {
          postChain.push(`fade=t=in:st=${localTlStart}:d=${trDurStr}:alpha=1`);
          if (tr.type === 'cross_zoom') {
            postChain.push(`gblur=sigma=8:enable='between(t,${localTlStart},${trEndStr})'`);
          }
        } else if (tr.type === 'whip_left' || tr.type === 'whip_right') {
          postChain.push(`gblur=sigma=10:enable='between(t,${localTlStart},${trEndStr})'`);
        } else if (tr.type === 'glitch_cut') {
          postChain.push(`fade=t=in:st=${localTlStart}:d=${(trDurSecNum * 0.45).toFixed(4)}:alpha=1`);
          postChain.push(`rgbashift=rh=-14:bh=14:enable='between(t,${localTlStart},${trEndStr})'`);
        } else if (tr.type === 'light_burn') {
          postChain.push(`fade=t=in:st=${localTlStart}:d=${trDurStr}:alpha=1`);
          postChain.push(
            `eq=brightness='if(lt(t,${trEndStr}),0.38*sin(PI*(t-${localTlStart})/${trDurStr}),0)':eval=frame`
          );
        } else if (tr.type === 'additive_dissolve') {
          postChain.push(`fade=t=in:st=${localTlStart}:d=${trDurStr}:alpha=1`);
          postChain.push(
            `eq=brightness='if(lt(t,${trEndStr}),0.22*sin(PI*(t-${localTlStart})/${trDurStr}),0)':eval=frame`
          );
        } else if (tr.type === 'dip_black') {
          const dStart = hasPrevClip ? (localTlStartNum + trDurSecNum * 0.5).toFixed(4) : localTlStart;
          const dDur = hasPrevClip ? (trDurSecNum * 0.5).toFixed(4) : trDurStr;
          postChain.push(`fade=t=in:st=${dStart}:d=${dDur}:color=black`);
        } else if (tr.type === 'dip_white') {
          const dStart = hasPrevClip ? (localTlStartNum + trDurSecNum * 0.5).toFixed(4) : localTlStart;
          const dDur = hasPrevClip ? (trDurSecNum * 0.5).toFixed(4) : trDurStr;
          postChain.push(`fade=t=in:st=${dStart}:d=${dDur}:color=white`);
        } else if (tr.type === 'wipeleft') {
          postChain.push(
            `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(T,${trEndStr}),if(lte(X,W*(T-${localTlStart})/${trDurStr}),alpha(X,Y),0),alpha(X,Y))'`
          );
        } else if (tr.type === 'wiperight') {
          postChain.push(
            `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(T,${trEndStr}),if(gte(X,W*(1-(T-${localTlStart})/${trDurStr})),alpha(X,Y),0),alpha(X,Y))'`
          );
        } else if (tr.type === 'circleopen') {
          postChain.push(
            `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(T,${trEndStr}),if(lte(hypot(X-W/2,Y-H/2),hypot(W,H)*0.55*(T-${localTlStart})/${trDurStr}),alpha(X,Y),0),alpha(X,Y))'`
          );
        } else if (tr.type === 'split_open') {
          postChain.push(
            `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(T,${trEndStr}),if(lte(abs(Y-H/2),(H/2)*(T-${localTlStart})/${trDurStr}),alpha(X,Y),0),alpha(X,Y))'`
          );
        }
      }
      if (hasActiveFadeOut) {
        postChain.push(
          canUseBaseYuvFade
            ? `fade=t=out:st=${localFadeOutStart.toFixed(4)}:d=${(clip.fadeOutMs / 1000).toFixed(3)}:color=${bgHex}`
            : `fade=t=out:st=${localFadeOutStart.toFixed(4)}:d=${(clip.fadeOutMs / 1000).toFixed(3)}:alpha=1`
        );
      }

      if (animInActive && anim?.inType) {
        if (
          anim.inType === 'pop_in' ||
          anim.inType === 'slide_up' ||
          anim.inType === 'slide_down' ||
          anim.inType === 'spin_in'
        ) {
          postChain.push(`fade=t=in:st=${localTlStart}:d=${(animInDur * 0.55).toFixed(3)}:alpha=1`);
        } else if (anim.inType === 'focus_pull') {
          const endIn = (localTlStartNum + animInDur).toFixed(4);
          postChain.push(`fade=t=in:st=${localTlStart}:d=${(animInDur * 0.6).toFixed(3)}:alpha=1`);
          postChain.push(`gblur=sigma=8:enable='between(t,${localTlStart},${endIn})'`);
        }
        if (anim.inType === 'pop_in') {
          const endIn = (localTlStartNum + animInDur).toFixed(4);
          const popExpr = `if(lt(t,${endIn}),0.72+0.28*((t-${localTlStart})/${animInDur.toFixed(3)}),1)`;
          postChain.push(
            `scale=w='max(2,trunc(iw*(${popExpr})/2)*2)':h='max(2,trunc(ih*(${popExpr})/2)*2)':eval=frame`
          );
        }
        if (anim.inType === 'spin_in') {
          const endIn = (localTlStartNum + animInDur).toFixed(4);
          postChain.push(
            `rotate='if(lt(t,${endIn}),-0.48*(1-(t-${localTlStart})/${animInDur.toFixed(3)}),0)':c=none:ow=rotw(0):oh=roth(0)`
          );
        }
      }
      if (animOutActive && anim?.outType) {
        postChain.push(`fade=t=out:st=${animOutStartNum.toFixed(4)}:d=${animOutDur.toFixed(3)}:alpha=1`);
        if (anim.outType === 'blur_out') {
          postChain.push(`gblur=sigma=9:enable='gte(t,${animOutStartNum.toFixed(4)})'`);
        } else if (anim.outType === 'zoom_out') {
          const stOut = animOutStartNum.toFixed(4);
          const zOutExpr = `if(gte(t,${stOut}),max(0.68,1-0.28*((t-${stOut})/${animOutDur.toFixed(3)})),1)`;
          postChain.push(
            `scale=w='max(2,trunc(iw*(${zOutExpr})/2)*2)':h='max(2,trunc(ih*(${zOutExpr})/2)*2)':eval=frame`
          );
        }
      }
      if (anim?.comboType && anim.comboType !== 'none') {
        const k = Math.max(0.15, Math.min(1, anim.comboIntensity ?? 0.65));
        if (anim.comboType === 'pendulum') {
          const amp = (0.095 * k).toFixed(4);
          const fillScale = (1 + 0.14 * k).toFixed(3);
          postChain.push(
            `scale=w='max(2,trunc(iw*${fillScale}/2)*2)':h='max(2,trunc(ih*${fillScale}/2)*2)'`,
            `rotate='${amp}*sin((t-${localTlStart})*2.4)':c=none:ow=rotw(0):oh=roth(0)`
          );
        } else if (anim.comboType === 'handheld') {
          const amp = (0.024 * k).toFixed(4);
          const fillScale = (1 + 0.05 * k).toFixed(3);
          postChain.push(
            `scale=w='max(2,trunc(iw*${fillScale}/2)*2)':h='max(2,trunc(ih*${fillScale}/2)*2)'`,
            `rotate='${amp}*sin((t-${localTlStart})*1.1)':c=none:ow=rotw(0):oh=roth(0)`
          );
        } else if (anim.comboType === 'beat_pulse') {
          const zAmt = (0.075 * k).toFixed(4);
          const pulseExpr = `1+${zAmt}*abs(sin((t-${localTlStart})*6.2832))`;
          postChain.push(
            `scale=w='max(2,trunc(iw*(${pulseExpr})/2)*2)':h='max(2,trunc(ih*(${pulseExpr})/2)*2)':eval=frame`
          );
        } else if (anim.comboType === 'ken_burns_in' || anim.comboType === 'ken_burns_out') {
          const durSec = Math.max(0.1, clip.durationMs / 1000).toFixed(3);
          const zAmt = (0.2 * k).toFixed(3);
          const zExpr =
            anim.comboType === 'ken_burns_in'
              ? `1+${zAmt}*min(1,max(0,(t-${localTlStart})/${durSec}))`
              : `1+${zAmt}*(1-min(1,max(0,(t-${localTlStart})/${durSec})))`;
          postChain.push(
            `scale=w='max(2,trunc(iw*(${zExpr})/2)*2)':h='max(2,trunc(ih*(${zExpr})/2)*2)':eval=frame`
          );
        }
      }

      const rawClipLabel = vigInputIdx !== undefined ? `vcv${idx}` : `vc${idx}`;
      const clipLabel = `vc${idx}`;
      const needPartialLut = hasCubeLut && lutIntensity > 0.02 && !vkClipHook && !preBakedClipLut;

      let baseSrcLabel = `${inputIdx}:v`;
      if (needPartialLut) {
        const preLutLabel = `vpl${idx}`;
        const lutSrcA = `vla${idx}`;
        const lutSrcB = `vlb${idx}`;
        const lutOut = `vlc${idx}`;
        const lutMix = `vlm${idx}`;
        const escapedLut = escapeFfmpegFilterPath(clip.color.lutPath!);
        filterParts.push(`[${inputIdx}:v]${preChain.join(',')},format=rgb24[${preLutLabel}]`);
        filterParts.push(`[${preLutLabel}]split=2[${lutSrcA}][${lutSrcB}]`);
        filterParts.push(`[${lutSrcB}]lut3d=file='${escapedLut}':interp=trilinear[${lutOut}]`);
        filterParts.push(
          `[${lutSrcA}][${lutOut}]blend=all_expr='A*${(1 - lutIntensity).toFixed(3)}+B*${lutIntensity.toFixed(3)}',format=${needsAlpha ? 'rgba' : 'yuv420p'}[${lutMix}]`
        );
        baseSrcLabel = lutMix;
      }

      if (gradInputIdx !== undefined) {
        const preLabel = `vcpre${idx}`;
        const gradLabel = `vg${idx}`;
        if (needPartialLut) {
          filterParts.push(`[${baseSrcLabel}]null[${preLabel}]`);
        } else {
          filterParts.push(`[${inputIdx}:v]${preChain.join(',')}[${preLabel}]`);
        }
        const gradW = Math.max(targetW, Math.round((outW * maxScale) / 2) * 2);
        const gradH = Math.max(targetH, Math.round((outH * maxScale) / 2) * 2);
        filterParts.push(`[${gradInputIdx}:v]scale=${gradW}:${gradH}:flags=bilinear,format=rgba[${gradLabel}]`);
        if (postChain.length > 0) {
          filterParts.push(
            `[${preLabel}][${gradLabel}]overlay=0:0:eof_action=repeat:format=auto,${postChain.join(',')}[${rawClipLabel}]`
          );
        } else {
          filterParts.push(`[${preLabel}][${gradLabel}]overlay=0:0:eof_action=repeat:format=auto[${rawClipLabel}]`);
        }
      } else if (needPartialLut) {
        if (postChain.length > 0) {
          filterParts.push(`[${baseSrcLabel}]${postChain.join(',')}[${rawClipLabel}]`);
        } else {
          filterParts.push(`[${baseSrcLabel}]null[${rawClipLabel}]`);
        }
      } else {
        const fullChain = [...preChain, ...postChain];
        filterParts.push(`[${inputIdx}:v]${fullChain.join(',')}[${rawClipLabel}]`);
      }

      if (vigInputIdx !== undefined) {
        const vigW = Math.max(targetW, Math.round((outW * maxScale) / 2) * 2);
        const vigH = Math.max(targetH, Math.round((outH * maxScale) / 2) * 2);
        const vigLbl = `cvig${idx}`;
        filterParts.push(`[${vigInputIdx}:v]scale=${vigW}:${vigH}:flags=bilinear,format=yuva420p[${vigLbl}]`);
        filterParts.push(
          `[${rawClipLabel}][${vigLbl}]overlay=0:0:eof_action=repeat:format=${needsAlpha ? 'auto' : 'yuv420'}[${clipLabel}]`
        );
      }

      const xKfExpr =
        clip.keyframes?.x && clip.keyframes.x.length > 0
          ? buildFfmpegKeyframeExpr(clip.keyframes.x, localTlStartNum, clip.transform.x, (v) => v * (outW / 2))
          : null;
      const yKfExpr =
        clip.keyframes?.y && clip.keyframes.y.length > 0
          ? buildFfmpegKeyframeExpr(clip.keyframes.y, localTlStartNum, clip.transform.y, (v) => v * (outH / 2))
          : null;

      let slideTerm = '';
      if (trActiveInChunk && tr && trDurSecNum > 0.03 && (tr.type === 'slideleft' || tr.type === 'slideright' || tr.type === 'whip_left' || tr.type === 'whip_right')) {
        const trEndStr = (localTlStartNum + trDurSecNum).toFixed(4);
        const sign = tr.type === 'slideleft' || tr.type === 'whip_left' ? '+' : '-';
        slideTerm = `${sign}if(lt(t,${trEndStr}),W*(1-(t-${localTlStart})/${trDurSecNum.toFixed(4)}),0)`;
      }
      let shakeXTerm = '';
      let shakeYTerm = '';
      if (hasImpactShake) {
        const k = Math.min(1, clip.videoFx!.impactShake || 0);
        const shakeEnd = (localTlStartNum + 0.42).toFixed(4);
        const ampX = (outW * 0.018 * k).toFixed(2);
        const ampY = (outH * 0.014 * k).toFixed(2);
        shakeXTerm = `+if(between(t,${localTlStart},${shakeEnd}),sin((t-${localTlStart})*72)*${ampX}*exp(-(t-${localTlStart})/0.135),0)`;
        shakeYTerm = `+if(between(t,${localTlStart},${shakeEnd}),cos((t-${localTlStart})*58)*${ampY}*exp(-(t-${localTlStart})/0.135),0)`;
      }

      const baseOxInner = xKfExpr
        ? `(W-w)/2+(${xKfExpr})${slideTerm}${shakeXTerm}`
        : `(W-w)/2+(${Math.round(clip.transform.x * (outW / 2))})${slideTerm}${shakeXTerm}`;
      const oxExpr = xKfExpr || slideTerm || shakeXTerm ? `'${baseOxInner}'` : baseOxInner;

      let animSlideYTerm = '';
      if (animInActive && anim?.inType === 'slide_up') {
        const endIn = (localTlStartNum + animInDur).toFixed(4);
        animSlideYTerm += `+if(lt(t,${endIn}),H*0.28*(1-(t-${localTlStart})/${animInDur.toFixed(4)}),0)`;
      } else if (animInActive && anim?.inType === 'slide_down') {
        const endIn = (localTlStartNum + animInDur).toFixed(4);
        animSlideYTerm += `-if(lt(t,${endIn}),H*0.28*(1-(t-${localTlStart})/${animInDur.toFixed(4)}),0)`;
      }
      if (animOutActive && anim?.outType === 'slide_down') {
        const stOut = animOutStartNum.toFixed(4);
        animSlideYTerm += `+if(gt(t,${stOut}),H*0.30*((t-${stOut})/${animOutDur.toFixed(4)}),0)`;
      }
      const baseOyInner = yKfExpr
        ? `(H-h)/2+(${yKfExpr})${animSlideYTerm}${shakeYTerm}`
        : `(H-h)/2+(${Math.round(clip.transform.y * (outH / 2))})${animSlideYTerm}${shakeYTerm}`;
      const oyExpr = yKfExpr || animSlideYTerm || shakeYTerm ? `'${baseOyInner}'` : baseOyInner;

      const nextBase = `vb${idx}`;
      const ffBlend = ffmpegBlendMode(clip.transform.blendMode);
      const isFullscreenExact =
        clip.transform.fit === 'cover' &&
        !hasScaleKf &&
        !hasImpactShake &&
        Math.abs(effScaleX - 1) < 0.005 &&
        Math.abs(effScaleY - 1) < 0.005 &&
        Math.abs(clip.transform.x) < 0.002 &&
        Math.abs(clip.transform.y) < 0.002 &&
        !xKfExpr &&
        !yKfExpr &&
        !slideTerm &&
        !animSlideYTerm &&
        !rotKfExpr &&
        Math.abs(clip.transform.rotation) <= 0.1 &&
        !(animInActive && anim?.inType === 'pop_in') &&
        !(animOutActive && anim?.outType === 'zoom_out') &&
        anim?.comboType !== 'pendulum' &&
        anim?.comboType !== 'handheld' &&
        anim?.comboType !== 'beat_pulse' &&
        anim?.comboType !== 'ken_burns_in' &&
        anim?.comboType !== 'ken_burns_out';

      const enClause = coversWholeChunk ? '' : `:enable='between(t,${visStartStr},${visEndStr})'`;

      // Apply feathered PGM mask to Video/Image clip (placed in canvas coordinates before compositing!)
      let finalClipLabel = clipLabel;
      let blurBgClipSrc = clipLabel;
      if (maskInputIdx !== undefined) {
        const mCanvas = `vmcan${idx}`;
        const mLay = `vmlay${idx}`;
        let fgInput = clipLabel;
        if (clip.videoFx?.blurBg) {
          const splitA = `vmbg${idx}`;
          const splitB = `vmfg${idx}`;
          filterParts.push(`[${clipLabel}]split=2[${splitA}][${splitB}]`);
          blurBgClipSrc = splitA;
          fgInput = splitB;
        }
        filterParts.push(`color=c=black@0.0:s=${outW}x${outH}:r=${fps}:d=${chunkDurSec.toFixed(4)},format=rgba[${mCanvas}]`);
        filterParts.push(`[${mCanvas}][${fgInput}]overlay=x=${oxExpr}:y=${oyExpr}:eof_action=pass:format=auto[${mLay}]`);
        finalClipLabel = applyMultiplyMask(mLay, maskInputIdx, `vmk${idx}`, clip,
          clip.mask?.shape === 'matte' ? {
            geometry: [...geometry, ...postChain.filter(f => /^(rotate|scale)=/.test(f))],
            x: oxExpr, y: oyExpr, width: asset?.width || outW, height: asset?.height || outH,
          } : undefined);
      }

      // Base-layer Zero-Copy Fast Path: skip blank canvas + overlay when V1 clip fills the whole chunk!
      if (
        maskInputIdx === undefined &&
        currentVideoLabel === '0:v' &&
        coversWholeChunk &&
        isFullscreenExact &&
        !needsAlpha &&
        !ffBlend &&
        !clip.videoFx?.blurBg
      ) {
        currentVideoLabel = clipLabel;
      } else if (maskInputIdx !== undefined && ffBlend) {
        const baseRgbLabel = `vbrgb${idx}`;
        const blkLabel = `vblk${idx}`;
        const layLabel = `vlay${idx}`;
        const neutralBg =
          ffBlend === 'multiply' ? 'white' : ffBlend === 'overlay' || ffBlend === 'softlight' ? '0x808080' : 'black';
        filterParts.push(
          `color=c=${neutralBg}:s=${outW}x${outH}:r=${fps}:d=${chunkDurSec.toFixed(4)},format=rgb24[${blkLabel}]`
        );
        // finalClipLabel already carries clip opacity, fades, and feathered mask in its alpha;
        // overlaying onto neutralBg applies opacity cleanly once, so blend uses all_opacity=1.
        filterParts.push(
          `[${blkLabel}][${finalClipLabel}]overlay=0:0:eof_action=pass:format=auto${enClause},format=rgb24[${layLabel}]`
        );
        filterParts.push(`[${currentVideoLabel}]format=rgb24[${baseRgbLabel}]`);
        filterParts.push(
          `[${baseRgbLabel}][${layLabel}]blend=all_mode=${ffBlend}:all_opacity=1${enClause},format=yuv420p[${nextBase}]`
        );
        currentVideoLabel = nextBase;
      } else if (maskInputIdx !== undefined && clip.videoFx?.blurBg) {
        const bgSigma = Math.max(8, Math.round((clip.videoFx.blurBgStrength ?? 0.65) * 28));
        const bgProc = `vbgproc${idx}`;
        const withBg = `vwithbg${idx}`;
        filterParts.push(
          `[${blurBgClipSrc}]scale=${outW}:${outH}:force_original_aspect_ratio=increase,crop=${outW}:${outH},gblur=sigma=${bgSigma},eq=brightness=-0.08:saturation=1.1[${bgProc}]`
        );
        filterParts.push(`[${currentVideoLabel}][${bgProc}]overlay=0:0:eof_action=pass${enClause}[${withBg}]`);
        filterParts.push(
          `[${withBg}][${finalClipLabel}]overlay=0:0:eof_action=pass:format=auto${enClause}[${nextBase}]`
        );
        currentVideoLabel = nextBase;
      } else if (maskInputIdx !== undefined) {
        filterParts.push(
          `[${currentVideoLabel}][${finalClipLabel}]overlay=0:0:eof_action=pass:format=auto${enClause}[${nextBase}]`
        );
        currentVideoLabel = nextBase;
      } else if (clip.videoFx?.blurBg) {
        const bgSigma = Math.max(8, Math.round((clip.videoFx.blurBgStrength ?? 0.65) * 28));
        const bgSrc = `vbgsrc${idx}`;
        const fgSrc = `vfgsrc${idx}`;
        const bgProc = `vbgproc${idx}`;
        const withBg = `vwithbg${idx}`;
        filterParts.push(`[${clipLabel}]split=2[${bgSrc}][${fgSrc}]`);
        filterParts.push(
          `[${bgSrc}]scale=${outW}:${outH}:force_original_aspect_ratio=increase,crop=${outW}:${outH},gblur=sigma=${bgSigma},eq=brightness=-0.08:saturation=1.1[${bgProc}]`
        );
        filterParts.push(`[${currentVideoLabel}][${bgProc}]overlay=0:0:eof_action=pass${enClause}[${withBg}]`);
        currentVideoLabel = withBg;
        filterParts.push(
          `[${currentVideoLabel}][${fgSrc}]overlay=x=${oxExpr}:y=${oyExpr}:eof_action=pass:format=auto${enClause}[${nextBase}]`
        );
        currentVideoLabel = nextBase;
      } else if (ffBlend) {
        const blendOp = Math.max(0.02, Math.min(1, clip.transform.opacity)).toFixed(3);
        const baseRgbLabel = `vbrgb${idx}`;
        if (coversWholeChunk && isFullscreenExact) {
          // Zero-Copy Fullscreen Blend Mode Fast Path (no blank canvas + extra overlay!)
          const layRgb = `vlrgb${idx}`;
          filterParts.push(`[${currentVideoLabel}]format=rgb24[${baseRgbLabel}]`);
          filterParts.push(`[${clipLabel}]format=rgb24[${layRgb}]`);
          filterParts.push(
            `[${baseRgbLabel}][${layRgb}]blend=all_mode=${ffBlend}:all_opacity=${blendOp},format=yuv420p[${nextBase}]`
          );
        } else {
          const blkLabel = `vblk${idx}`;
          const layLabel = `vlay${idx}`;
          const neutralBg =
            ffBlend === 'multiply' ? 'white' : ffBlend === 'overlay' || ffBlend === 'softlight' ? '0x808080' : 'black';
          filterParts.push(
            `color=c=${neutralBg}:s=${outW}x${outH}:r=${fps}:d=${chunkDurSec.toFixed(4)},format=rgb24[${blkLabel}]`
          );
          filterParts.push(
            `[${blkLabel}][${clipLabel}]overlay=x=${oxExpr}:y=${oyExpr}:eof_action=pass:format=auto${enClause},format=rgb24[${layLabel}]`
          );
          filterParts.push(`[${currentVideoLabel}]format=rgb24[${baseRgbLabel}]`);
          filterParts.push(
            `[${baseRgbLabel}][${layLabel}]blend=all_mode=${ffBlend}:all_opacity=${needsAlpha ? '1' : blendOp}${enClause},format=yuv420p[${nextBase}]`
          );
        }
        currentVideoLabel = nextBase;
      } else {
        filterParts.push(
          `[${currentVideoLabel}][${clipLabel}]overlay=x=${oxExpr}:y=${oyExpr}:eof_action=pass:format=auto${enClause}[${nextBase}]`
        );
        currentVideoLabel = nextBase;
      }

      if (clip.videoFx) {
        currentVideoLabel = appendCreativeVideoFxFilters(
          currentVideoLabel,
          `cvfx${idx}`,
          clip.videoFx,
          coversWholeChunk ? undefined : `between(t,${visStartStr},${visEndStr})`
        );
      }
    });

    // Composite pre-rendered 1:1 RGBA Motion Graphic Title Overlays on top
    chunkTitleOverlays.forEach((to, tIdx) => {
      const tPrep = `tov${tIdx}`;
      const tNext = `vto${tIdx}`;
      const coversAll = to.visStartSec <= 0.002 && to.visEndSec >= chunkDurSec - 0.002;
      filterParts.push(`[${to.inputIdx}:v]setpts=PTS-STARTPTS+${to.visStartSec.toFixed(4)}/TB,format=rgba[${tPrep}]`);
      const enClause = coversAll ? '' : `:enable='between(t,${to.visStartSec.toFixed(4)},${to.visEndSec.toFixed(4)})'`;
      filterParts.push(`[${currentVideoLabel}][${tPrep}]overlay=0:0:eof_action=pass:format=auto${enClause}[${tNext}]`);
      currentVideoLabel = tNext;
    });

    // Burn in ASS captions overlapping this chunk (or run deferred GPU overlay_cuda vignette!)
    let outputIsCudaHwFrames = false;
    if (assPath) {
      const escapedAss = escapeFfmpegFilterPath(assPath);
      const customFontClip = assTextClips.find(
        (c) => c.textStyle?.fontFilePath && fs.existsSync(c.textStyle.fontFilePath)
      );
      const fontsDirOpt = customFontClip?.textStyle?.fontFilePath
        ? `:fontsdir='${escapeFfmpegFilterPath(path.dirname(customFontClip.textStyle.fontFilePath))}'`
        : '';
      filterParts.push(`[${currentVideoLabel}]ass='${escapedAss}'${fontsDirOpt},format=yuv420p[vout]`);
      currentVideoLabel = 'vout';
    } else if (pendingGpuVignetteInputIdx !== undefined && tryNvenc && useCudaDecode) {
      filterParts.push(`[${currentVideoLabel}]format=yuv420p,hwupload_cuda[vgpu_in]`);
      filterParts.push(
        `[${pendingGpuVignetteInputIdx}:v]scale=${outW}:${outH}:flags=bilinear,format=yuva420p,hwupload_cuda[vgpu_vig]`
      );
      filterParts.push(`[vgpu_in][vgpu_vig]overlay_cuda=0:0:eof_action=repeat[vout]`);
      currentVideoLabel = 'vout';
      outputIsCudaHwFrames = true;
    } else if (filterParts.length > 0) {
      filterParts.push(`[${currentVideoLabel}]format=yuv420p[vout]`);
      currentVideoLabel = 'vout';
    }

    if (filterParts.length > 0) {
      args.push('-filter_complex', filterParts.join(';'));
      args.push('-map', `[${currentVideoLabel}]`);
    } else {
      args.push('-map', '0:v');
    }

    args.push(
      '-an',
      '-r',
      String(fps),
      '-frames:v',
      String(chunk.frameCount),
      '-video_track_timescale',
      '90000',
      ...buildEncoderArgs(tryNvenc, config, outputIsCudaHwFrames),
      chunkOutPath
    );

    return spawnFfmpegProcess(ffmpeg, args, (text) => {
      const timeMatch = text.match(/time=(\d+):(\d+):(\d+\.\d+)/);
      const speedMatch = text.match(/speed=\s*([\d.]+x)/);
      if (timeMatch) {
        const sec = Number(timeMatch[1]) * 3600 + Number(timeMatch[2]) * 60 + Number(timeMatch[3]);
        onChunkSec(sec, speedMatch?.[1]);
      }
    });
  };

  const renderSeamlessAudioTrack = async (
    audioOutPath: string,
    codecArgsOverride?: string[],
    onAudioSec?: (sec: number, speed?: string) => void
  ): Promise<{ ok: boolean; error?: string }> => {
    const relevantAudio = audioClips.filter((c) => {
      const outTail = findOutgoingTransitionTail(c, visualClips);
      const sSec = c.timelineStartMs / 1000;
      const eSec = (c.timelineStartMs + c.durationMs + (outTail ? outTail.durationMs : 0)) / 1000;
      return sSec < rangeEndSec && eSec > rangeStartSec;
    });
    if (relevantAudio.length === 0) return { ok: true };

    const args: string[] = ['-y', '-hide_banner', '-loglevel', 'warning'];
    if (onAudioSec) args.push('-stats');
    const filterParts: string[] = [];
    const speechLabels: string[] = [];
    const duckedByDb = new Map<number, string[]>();
    const otherLabels: string[] = [];
    const audioCrossfades = detectAudioCrossfades(relevantAudio, project.tracks);
    const audioRate = config.audioSampleRate || 48000;

    relevantAudio.forEach((clip, idx) => {
      const asset = assetMap.get(clip.assetId!)!;
      const trackInfo = trackMap.get(clip.trackId);
      const trackObj = trackInfo?.track;
      const aOutTailRaw = findOutgoingTransitionTail(clip, visualClips);
      const bladeSeamOut = Boolean(aOutTailRaw && isContinuousBladeSeam(clip, aOutTailRaw.nextClip));
      const aOutTail = bladeSeamOut ? null : aOutTailRaw && aOutTailRaw.durationMs > 30 ? aOutTailRaw : null;
      const aTrRaw = clip.transitionIn && clip.transitionIn.type !== 'none' && clip.transitionIn.durationMs > 30 ? clip.transitionIn : null;
      const aPrevClip = findAdjacentPrevClip(clip, audioClips);
      const aPrevContinuous = Boolean(aPrevClip && isContinuousBladeSeam(aPrevClip, clip));
      const aHasNextSameChain = audioClips.some(
        (other) =>
          other.id !== clip.id &&
          other.assetId === clip.assetId &&
          other.trackId === clip.trackId &&
          Math.abs(other.timelineStartMs - (clip.timelineStartMs + clip.durationMs)) <= 80 &&
          isContinuousBladeSeam(clip, other)
      );

      // Find any automatic equal-power audio crossfades affecting this clip
      const xfadeIn = audioCrossfades.find((ov) => ov.inClipId === clip.id);
      const xfadeOut = audioCrossfades.find((ov) => ov.outClipId === clip.id);

      const effClipDurMs = clip.durationMs + (aOutTail ? aOutTail.durationMs : 0);
      const srcStartSec = clip.sourceStartMs / 1000;
      const srcDurSec = (effClipDurMs * clip.speed) / 1000;

      // Fast pre-input seek for audio clips (+ seamless loop when clip.loop is enabled!)
      if (clip.loop) {
        args.push('-stream_loop', '-1');
      }
      if (srcStartSec > 0.01) {
        args.push('-ss', srcStartSec.toFixed(4));
      }
      args.push('-t', (srcDurSec + 0.35).toFixed(4), '-i', asset.filePath);

      const delayMs = Math.max(0, Math.round(clip.timelineStartMs - rangeStartSec * 1000));
      const aChain: string[] = [`atrim=duration=${srcDurSec.toFixed(4)}`, 'asetpts=PTS-STARTPTS'];

      let audioInput = `[${idx}:a]`;
      if (clip.speedCurve && clip.speedCurve !== 'none') {
        // Match the video time map. Each segment ends at an absolute sample boundary
        // so atempo rounding cannot drift over the clip. Keep processing in FFmpeg.
        const count = Math.max(1, Math.min(24, Math.floor(effClipDurMs / 140)));
        const split = Array.from({ length: count }, (_, i) => `[r${idx}_${i}]`);
        const joined: string[] = [];
        filterParts.push(`${audioInput}${aChain.join(',')},aresample=${audioRate},asplit=${count}${split.join('')}`);
        const src = (u: number) => Math.round(mapTimelineToSourceProgress(u, clip.speedCurve, clip.curveWindow, clip.speedCurvePoints) * srcDurSec * audioRate);
        const dst = (u: number) => Math.round(u * effClipDurMs / 1000 * audioRate);
        for (let i = 0; i < count; i++) {
          const a = i / count, b = (i + 1) / count;
          const samples = Math.max(1, dst(b) - dst(a));
          const tempo = Math.max(1, src(b) - src(a)) / samples;
          const rate = clip.pitchLock === false
            ? `asetrate=${Math.round(audioRate * tempo)},aresample=${audioRate}`
            : buildAtempoChain(tempo);
          const tag = `[seg${idx}_${i}]`;
          filterParts.push(`${split[i]}atrim=start_sample=${src(a)}:end_sample=${src(b)},asetpts=PTS-STARTPTS,${rate},apad=whole_len=${samples},atrim=end_sample=${samples},asetpts=N/SR/TB${tag}`);
          joined.push(tag);
        }
        audioInput = `[ramped${idx}]`;
        filterParts.push(`${joined.join('')}concat=n=${count}:v=0:a=1${audioInput}`);
        aChain.length = 0;
      } else if (Math.abs(clip.speed - 1) > 0.01) {
        aChain.push(buildAudioSpeedFilter(clip.speed, clip.pitchLock !== false, ffmpeg, audioRate));
      }

      const afx = clip.audioFx;
      aChain.push(...dialogueFilters(clip.voiceEnhance || !!(config.audioVoicePolish && clip.trackId === 'track-a1'),afx?.denoiseStrength,audioRate));
      if (afx) {
        if (Math.abs(afx.eqBass || 0) > 0.2) aChain.push(`equalizer=f=100:width_type=q:width=1.0:g=${afx.eqBass.toFixed(1)}`);
        if (Math.abs(afx.eqMid || 0) > 0.2) aChain.push(`equalizer=f=1000:width_type=q:width=1.0:g=${afx.eqMid.toFixed(1)}`);
        if (Math.abs(afx.eqTreble || 0) > 0.2) aChain.push(`equalizer=f=8000:width_type=q:width=1.0:g=${afx.eqTreble.toFixed(1)}`);
        if (afx.compressor) aChain.push('acompressor=threshold=-20dB:ratio=4:attack=8:release=80:makeup=2');
        const vc = afx.voiceChanger;
        if (vc && vc !== 'none') {
          if (vc === 'deep') {
            aChain.push(
              `aresample=${audioRate},asetrate=${Math.round(audioRate * 0.74)},aresample=${audioRate},atempo=1.3514,equalizer=f=120:width_type=q:width=1.1:g=5`
            );
          } else if (vc === 'chipmunk') {
            aChain.push(
              `aresample=${audioRate},asetrate=${Math.round(audioRate * 1.42)},aresample=${audioRate},atempo=0.7042`
            );
          } else if (vc === 'radio') aChain.push('highpass=f=450,lowpass=f=2800,acrusher=bits=10:mode=log:aa=1,acompressor=threshold=-22dB:ratio=6');
          else if (vc === 'robot') aChain.push("afftfilt=real='hypot(re,im)*sin(0)':imag='hypot(re,im)*cos(0)',highpass=f=180,lowpass=f=4200");
          else if (vc === 'echo_hall') aChain.push('aecho=0.8:0.85:60|135:0.42|0.28');
          else if (vc === 'lofi') aChain.push('lowpass=f=3200,highpass=f=140,aecho=0.8:0.7:45:0.18');
        }
      }

      // Combined Clip Pan + Track Pan (equal-power stereo pan law)
      const combinedPan = Math.max(-1, Math.min(1, (afx?.pan || 0) + (trackObj?.pan || 0)));
      if (Math.abs(combinedPan) > 0.03) {
        const lGain = Math.cos(((combinedPan + 1) * Math.PI) / 4).toFixed(3);
        const rGain = Math.sin(((combinedPan + 1) * Math.PI) / 4).toFixed(3);
        aChain.push(`pan=stereo|c0=${lGain}*c0|c1=${rGain}*c1`);
      }

      // Fade-in: automatic equal-power audio crossfade OR explicit fadeIn OR transition OR anti-click micro-fade
      if (xfadeIn && xfadeIn.durationMs > 30) {
        const xfStartSec = Math.max(0, (xfadeIn.startMs - clip.timelineStartMs) / 1000);
        const xfDurSec = xfadeIn.durationMs / 1000;
        aChain.push(`afade=t=in:st=${xfStartSec.toFixed(3)}:d=${xfDurSec.toFixed(3)}:curve=qsin`);
      } else if (clip.fadeInMs > 30) {
        aChain.push(`afade=t=in:st=0:d=${(clip.fadeInMs / 1000).toFixed(3)}`);
      } else if (aTrRaw && !aPrevContinuous) {
        const aTrDur = Math.min(clip.durationMs * 0.85, aTrRaw.durationMs) / 1000;
        aChain.push(`afade=t=in:st=0:d=${aTrDur.toFixed(3)}:curve=qsin`);
      } else if (!aPrevContinuous && clip.durationMs > 80) {
        aChain.push('afade=t=in:st=0:d=0.012');
      }

      // Fade-out: automatic equal-power audio crossfade OR outgoing transition tail OR explicit fadeOut
      if (xfadeOut && xfadeOut.durationMs > 30) {
        const xfStartSec = Math.max(0, (xfadeOut.startMs - clip.timelineStartMs) / 1000);
        const xfDurSec = xfadeOut.durationMs / 1000;
        aChain.push(`afade=t=out:st=${xfStartSec.toFixed(3)}:d=${xfDurSec.toFixed(3)}:curve=qsin`);
      } else if (aOutTail) {
        const aCutStart = (clip.durationMs / 1000).toFixed(3);
        const aTailDur = (aOutTail.durationMs / 1000).toFixed(3);
        aChain.push(`afade=t=out:st=${aCutStart}:d=${aTailDur}:curve=qsin`);
      }
      if (!xfadeOut && clip.fadeOutMs > 30) {
        const effFadeOutMs = Math.min(clip.durationMs, clip.fadeOutMs);
        const outStart = Math.max(0, (clip.durationMs - effFadeOutMs) / 1000).toFixed(3);
        aChain.push(`afade=t=out:st=${outStart}:d=${(effFadeOutMs / 1000).toFixed(3)}`);
      } else if (!xfadeOut && !aOutTail && !aHasNextSameChain && clip.durationMs > 80) {
        const microOut = Math.max(0, (clip.durationMs - 12) / 1000).toFixed(3);
        aChain.push(`afade=t=out:st=${microOut}:d=0.012`);
      }

      const trackVol = Math.max(0, Math.min(2, trackObj?.volume ?? 1));
      const legacyDuckScale = !trackObj?.autoDuck && config.audioDuckMusic && clip.trackId === 'track-a2' ? 0.42 : 1;
      const volScale = trackVol * legacyDuckScale;
      const volKfExpr =
        clip.keyframes?.volume && clip.keyframes.volume.length > 0
          ? buildFfmpegKeyframeExpr(clip.keyframes.volume, 0, clip.volume, (v) => Math.max(0, v * volScale))
          : null;
      if (volKfExpr) {
        aChain.push(`volume='${volKfExpr}':eval=frame`);
      } else {
        aChain.push(`volume=${(clip.volume * volScale).toFixed(3)}`);
      }

      // Trim audio clip if it started before rangeStartSec
      const preTrimSec = Math.max(0, rangeStartSec - clip.timelineStartMs / 1000);
      if (preTrimSec > 0.005) {
        aChain.push(`atrim=start=${preTrimSec.toFixed(4)}`, 'asetpts=PTS-STARTPTS');
      }

      aChain.push(`aformat=sample_fmts=fltp:sample_rates=${audioRate}:channel_layouts=stereo`);
      if (delayMs > 0) {
        aChain.push(`adelay=${delayMs}:all=1`);
      }
      const label = `ac${idx}`;
      filterParts.push(`${audioInput}${aChain.join(',')}[${label}]`);

      if (trackObj?.autoDuck) {
        const duckDb = Math.max(-24, Math.min(0, Math.round(trackObj.duckAmountDb ?? -10)));
        if (duckDb <= -1) {
          const list = duckedByDb.get(duckDb) || [];
          list.push(`[${label}]`);
          duckedByDb.set(duckDb, list);
        } else {
          otherLabels.push(`[${label}]`);
        }
      } else if (isDialogueSourceTrack(trackObj)) {
        speechLabels.push(`[${label}]`);
      } else {
        otherLabels.push(`[${label}]`);
      }
    });

    // Sidechain Auto-Ducking + Bus Summing (honoring per-track duckAmountDb)
    let preMasterLabel = '';
    const finalSumLabels: string[] = [...otherLabels];
    const duckGroups = Array.from(duckedByDb.entries());

    if (duckGroups.length > 0 && speechLabels.length > 0) {
      const speechRaw =
        speechLabels.length === 1
          ? speechLabels[0]
          : (() => {
              filterParts.push(`${speechLabels.join('')}amix=inputs=${speechLabels.length}:duration=longest:normalize=0[sc_sp_raw]`);
              return '[sc_sp_raw]';
            })();
      const keyTags = duckGroups.map((_, gi) => `[sc_key_${gi}]`);
      filterParts.push(
        `${speechRaw}apad=whole_dur=${exportDurSec.toFixed(4)},atrim=duration=${exportDurSec.toFixed(4)},asplit=${duckGroups.length + 1}[sc_mix]${keyTags.join('')}`
      );
      finalSumLabels.push('[sc_mix]');

      duckGroups.forEach(([duckDb, labels], gi) => {
        const duckIn =
          labels.length === 1
            ? labels[0]
            : (() => {
                filterParts.push(`${labels.join('')}amix=inputs=${labels.length}:duration=longest:normalize=0[duck_sum_${gi}]`);
                return `[duck_sum_${gi}]`;
              })();
        const absDb = Math.abs(duckDb);
        const ratio = Math.max(1.2, Math.min(20, 1 / Math.max(0.05, 1 - absDb / 22)));
        const threshold = absDb >= 16 ? 0.015 : 0.025;
        filterParts.push(`${duckIn}apad=whole_dur=${exportDurSec.toFixed(4)},atrim=duration=${exportDurSec.toFixed(4)}[duck_pad_${gi}]`);
        filterParts.push(
          `[duck_pad_${gi}]${keyTags[gi]}sidechaincompress=threshold=${threshold}:ratio=${ratio.toFixed(2)}:attack=40:release=320:makeup=1[duck_out_${gi}]`
        );
        finalSumLabels.push(`[duck_out_${gi}]`);
      });
    } else {
      finalSumLabels.push(...speechLabels);
      for (const [, labels] of duckGroups) finalSumLabels.push(...labels);
    }

    if (finalSumLabels.length === 1) {
      filterParts.push(`${finalSumLabels[0]}apad=whole_dur=${exportDurSec.toFixed(4)},atrim=duration=${exportDurSec.toFixed(4)}[amix_pre]`);
      preMasterLabel = '[amix_pre]';
    } else {
      filterParts.push(
        `${finalSumLabels.join('')}amix=inputs=${finalSumLabels.length}:duration=longest:normalize=0,apad=whole_dur=${exportDurSec.toFixed(4)},atrim=duration=${exportDurSec.toFixed(4)}[amix_pre]`
      );
      preMasterLabel = '[amix_pre]';
    }

    // Master Audio Mastering Strip (3-Band EQ + -14 LUFS Loudness Normalize + -1 dBTP True-Peak Limiter)
    const masterChain: string[] = [];
    const ma = project.masterAudio;
    if (ma && ma.enabled) {
      if (Math.abs(ma.eqSubBass || 0) > 0.15) {
        masterChain.push(`equalizer=f=60:width_type=q:width=0.9:g=${ma.eqSubBass.toFixed(1)}`);
      }
      if (Math.abs(ma.eqPresence || 0) > 0.15) {
        masterChain.push(`equalizer=f=3000:width_type=q:width=1.0:g=${ma.eqPresence.toFixed(1)}`);
      }
      if (Math.abs(ma.eqAir || 0) > 0.15) {
        masterChain.push(`equalizer=f=12000:width_type=q:width=0.9:g=${ma.eqAir.toFixed(1)}`);
      }
      if (ma.normalizeLufs) {
        const tgt = Math.max(-24, Math.min(-8, ma.targetLufs ?? -14));
        masterChain.push(`loudnorm=I=${tgt}:TP=-1.0:LRA=11`);
      }
      // Apply master trim gain AFTER loudness normalization (before true-peak limiter)
      // so loudnorm does not undo user master volume adjustments.
      if (Math.abs((ma.masterVolume ?? 1) - 1) > 0.01) {
        masterChain.push(`volume=${Math.max(0, Math.min(2, ma.masterVolume)).toFixed(3)}`);
      }
      if (ma.truePeakLimiter) {
        // 0.891 linear = -1.0 dBTP true-peak ceiling
        masterChain.push('alimiter=limit=0.891:attack=5:release=50:level=disabled');
      }
    } else {
      masterChain.push('alimiter=limit=0.95:attack=5:release=50:level=disabled');
    }

    if (masterChain.length > 0) {
      filterParts.push(`${preMasterLabel}${masterChain.join(',')},atrim=duration=${exportDurSec.toFixed(4)}[aout]`);
    } else {
      filterParts.push(`${preMasterLabel}atrim=duration=${exportDurSec.toFixed(4)}[aout]`);
    }

    const audioBitrate = config.audioBitrateKbps || 320;
    const audioGraph = path.join(tempDir, 'audio-filters.txt');
    fs.writeFileSync(audioGraph, filterParts.join(';'), 'utf8');
    const codecArgs = codecArgsOverride ?? ['-c:a', 'aac', '-b:a', `${audioBitrate}k`, '-ar', String(audioRate), '-ac', '2'];
    args.push('-filter_complex_script', audioGraph, '-map', '[aout]', ...codecArgs, audioOutPath);
    const res = await spawnFfmpegProcess(
      ffmpeg,
      args,
      onAudioSec
        ? (text) => {
            const timeMatch = text.match(/time=(\d+):(\d+):(\d+\.\d+)/);
            const speedMatch = text.match(/speed=\s*([\d.]+x)/);
            if (timeMatch) {
              const sec = Number(timeMatch[1]) * 3600 + Number(timeMatch[2]) * 60 + Number(timeMatch[3]);
              onAudioSec(sec, speedMatch?.[1]);
            }
          }
        : undefined
    );
    return res.ok ? { ok: true } : { ok: false, error: res.error };
  };

  const exportWallStartMs = Date.now();
  let lastDiskScanMs = 0;
  let cachedWrittenBytes = 0;
  const measureRealWrittenBytes = (force = false): number => {
    const now = Date.now();
    if (!force && now - lastDiskScanMs < 650) return cachedWrittenBytes;
    lastDiskScanMs = now;
    let total = 0;
    try {
      for (const name of fs.readdirSync(tempDir)) {
        if (name.startsWith('chunk_') || name === 'native-gpu-video.mp4' || name === 'master-audio.m4a' || name === 'pre-ai-master.mp4') {
          try {
            total += fs.statSync(path.join(tempDir, name)).size;
          } catch {
            // file may be rotating
          }
        }
      }
    } catch {
      // ignore
    }
    cachedWrittenBytes = total;
    return total;
  };

  try {
    // Fast Path: Audio-Only / Music Master Export (MP3, WAV 16/24-bit, FLAC, Opus, M4A)
    if (config.audioOnly) {
      const relevantAudio = audioClips.filter((c) => {
        const sSec = c.timelineStartMs / 1000;
        const eSec = (c.timelineStartMs + c.durationMs) / 1000;
        return sSec < rangeEndSec && eSec > rangeStartSec;
      });
      if (relevantAudio.length === 0) {
        const errMsg = 'Timeline has no audible audio clips in the selected range.';
        onProgress({ stage: 'error', percent: 0, message: errMsg, error: errMsg });
        return { ok: false, error: errMsg };
      }

      const spec = getAudioExportSpec(config.audioFormat);
      const sampleRate = config.audioSampleRate || 48000;
      const bitrateKbps = config.audioBitrateKbps || 320;
      const engineLabel = `Audio Master (${spec.label})`;

      onProgress({
        stage: 'preparing',
        percent: 5,
        elapsedSec: (Date.now() - exportWallStartMs) / 1000,
        totalSec: exportDurSec,
        engineLabel,
        message: `Mixing & encoding ${spec.label}…`,
      });

      stagingDir = fs.mkdtempSync(path.join(path.dirname(config.outputPath), 'ShutDaCut-render-'));
      const intermediatePath = path.join(stagingDir, `original${spec.ext}`);
      const codecArgs = spec.buildArgs(sampleRate, bitrateKbps);

      const aRes = await renderSeamlessAudioTrack(intermediatePath, codecArgs, (sec, speed) => {
        const elapsed = (Date.now() - exportWallStartMs) / 1000;
        const frac = Math.max(0, Math.min(0.95, sec / Math.max(0.1, exportDurSec)));
        const eta = frac > 0.02 ? Math.max(0, (elapsed / frac) * (1 - frac)) : null;
        let written = 0;
        try {
          if (fs.existsSync(intermediatePath)) written = fs.statSync(intermediatePath).size;
        } catch {
          // ignore
        }
        onProgress({
          stage: 'encoding',
          percent: Math.max(8, Math.round(frac * 95)),
          elapsedSec: elapsed,
          etaSec: eta,
          renderedSec: Math.min(exportDurSec, sec),
          totalSec: exportDurSec,
          speed,
          writtenBytes: written,
          engineLabel,
          message: `Encoding ${spec.label}…`,
        });
      });

      if (!aRes.ok) {
        if (exportCancelled) {
          onProgress({ stage: 'cancelled', percent: 0, message: 'Export cancelled.' });
          return { ok: false, error: 'Export cancelled' };
        }
        const errMsg = aRes.error || `Audio export (${spec.label}) failed`;
        onProgress({ stage: 'error', percent: 0, message: errMsg, error: errMsg });
        return { ok: false, error: errMsg };
      }

      if (exportCancelled) {
        onProgress({ stage: 'cancelled', percent: 0, message: 'Export cancelled.' });
        return { ok: false, error: 'Export cancelled' };
      }

      let outputPath = config.outputPath;
      try {
        outputPath = publishDirect(intermediatePath, outputPath, config.uniqueOutput);
      } catch (pubErr) {
        keepStaging = true;
        const code = (pubErr as NodeJS.ErrnoException)?.code;
        const detail = code ? ` (${code})` : '';
        throw new Error(`Cannot write the destination${detail}. Rendered audio kept at ${intermediatePath}`);
      }

      const finalElapsed = Math.max(0.1, (Date.now() - exportWallStartMs) / 1000);
      const finalBytes = fs.statSync(outputPath).size;
      const finalSpeed = exportDurSec / finalElapsed;
      onProgress({
        stage: 'done',
        percent: 100,
        elapsedSec: finalElapsed,
        etaSec: 0,
        renderedSec: exportDurSec,
        totalSec: exportDurSec,
        speed: `${finalSpeed.toFixed(1)}x`,
        outputBytes: finalBytes,
        writtenBytes: finalBytes,
        engineLabel,
        message: `Exported ${spec.label}!`,
        outputPath,
      });
      return { ok: true, outputPath };
    }

    const nativeExe = resolveNativeGpuRendererPath();
    const nativeFallbackReason = nativeExe
      ? getNativeGpuFallbackReason(
          visualClips,
          assTextClips,
          overlayTitleClips,
          assetMap,
          rangeStartSec * 1000,
          rangeEndSec * 1000,
          useNvenc
        )
      : 'Hardware GPU renderer binary not found';
    const canTryNativeGpu = nativeFallbackReason === null;

    onProgress({
      stage: 'preparing',
      percent: 3,
      elapsedSec: (Date.now() - exportWallStartMs) / 1000,
      totalSec: exportDurSec,
      totalChunks: canTryNativeGpu ? 1 : chunks.length,
      completedChunks: 0,
      engineLabel: canTryNativeGpu ? 'Hardware GPU' : useNvenc ? 'FFmpeg GPU' : 'Software CPU',
      message: canTryNativeGpu
        ? 'Preparing Hardware GPU render…'
        : `Preparing ${useNvenc ? 'FFmpeg GPU' : 'Software CPU'} export (${chunks.length} ${chunks.length === 1 ? 'pass' : 'chunks'}${nativeFallbackReason ? ` · ${nativeFallbackReason}` : ''})…`,
    });

    // Step 1: Render seamless single-pass audio mix (super fast, zero chunk-boundary clicks!)
    const audioPath = path.join(tempDir, 'master-audio.m4a');
    let hasAudioFile = false;
    if (audioClips.length > 0) {
      onProgress({
        stage: 'preparing',
        percent: 5,
        elapsedSec: (Date.now() - exportWallStartMs) / 1000,
        totalSec: exportDurSec,
        totalChunks: canTryNativeGpu ? 1 : chunks.length,
        completedChunks: 0,
        message: 'Mixing seamless audio track…',
      });
      const aRes = await renderSeamlessAudioTrack(audioPath);
      if (!aRes.ok) {
        if (exportCancelled) {
          onProgress({ stage: 'cancelled', percent: 0, message: 'Export cancelled.' });
          return { ok: false, error: 'Export cancelled' };
        }
        return { ok: false, error: `Audio mix failed: ${aRes.error}` };
      }
      hasAudioFile = fs.existsSync(audioPath) && fs.statSync(audioPath).size > 200;
    }

    // Step 2: Native C++ Zero-Copy D3D11 + Media Foundation GPU Render Fast Path
    // Premiere Mercury-style single-process GPU pipeline: NVDEC -> VRAM -> HLSL Zoom/Dissolve/3D-LUT/Vignette -> Direct2D 1.1 Captions -> NVENC (~2.5x-3.0x real-time at 4K60!)
    let usedNativeGpu = false;
    let finalVideoInputs: string[] = [];

    if (canTryNativeGpu && nativeExe && !exportCancelled) {
      const nativeManifestPath = path.join(tempDir, 'native-job.sdcrender');
      const nativeVideoPath = path.join(tempDir, 'native-gpu-video.mp4');
      writeNativeGpuManifest(
        nativeManifestPath,
        nativeVideoPath,
        ffmpeg,
        project,
        config,
        visualClips,
        assTextClips,
        overlayTitleClips,
        titleOverlayPaths,
        assetMap,
        outW,
        outH,
        fps,
        rangeStartSec * 1000,
        rangeEndSec * 1000
      );

      onProgress({
        stage: 'encoding',
        percent: 6,
        elapsedSec: (Date.now() - exportWallStartMs) / 1000,
        totalSec: exportDurSec,
        renderedSec: 0,
        totalChunks: 1,
        completedChunks: 0,
        engineLabel: 'Hardware GPU',
        writtenBytes: measureRealWrittenBytes(true),
        message: `${hasAiPostPass ? 'Stage 1/2 · ' : ''}Hardware GPU · Initializing encoder…`,
      });

      const nativeStartWallMs = Date.now();
      let nativeSmoothedEta: number | null = null;
      const nativeRes = await spawnNativeGpuProcess(nativeExe, nativeManifestPath, (renSec, spd, curFps) => {
        const clampedSec = Math.min(exportDurSec, Math.max(0, renSec));
        const rawPct = Math.min(96, Math.max(6, Math.round(6 + (clampedSec / exportDurSec) * 89)));
        const pct = hasAiPostPass ? Math.min(48, Math.round(rawPct * 0.48)) : rawPct;
        const totalElapsed = Math.max(0.1, (Date.now() - exportWallStartMs) / 1000);
        const passElapsed = Math.max(0.25, (Date.now() - nativeStartWallMs) / 1000);
        const effSpd = spd > 0.05 ? spd : clampedSec / passElapsed;
        if (passElapsed >= 1.5 && clampedSec >= 0.5 && effSpd > 0.05) {
          const rawEta = Math.max(0, exportDurSec - clampedSec) / effSpd;
          nativeSmoothedEta = nativeSmoothedEta === null ? rawEta : nativeSmoothedEta * 0.7 + rawEta * 0.3;
        }
        const effSpeedStr = `${effSpd.toFixed(2)}x`;
        onProgress({
          stage: 'encoding',
          percent: pct,
          speed: effSpeedStr,
          elapsedSec: totalElapsed,
          etaSec: nativeSmoothedEta,
          renderedSec: clampedSec,
          totalSec: exportDurSec,
          fps: Math.round((curFps > 0 ? curFps : effSpd * fps) * 10) / 10,
          engineLabel: 'Hardware GPU',
          completedChunks: 0,
          totalChunks: 1,
          writtenBytes: measureRealWrittenBytes(),
          message: `${hasAiPostPass ? 'Stage 1/2 · ' : ''}Hardware GPU · ${rawPct}% (${effSpeedStr})…`,
        });
      });

      if (exportCancelled) {
        onProgress({ stage: 'cancelled', percent: 0, message: 'Export cancelled.' });
        return { ok: false, error: 'Export cancelled' };
      }

      if (nativeRes.ok && fs.existsSync(nativeVideoPath) && fs.statSync(nativeVideoPath).size > 1024) {
        usedNativeGpu = true;
        finalVideoInputs = [nativeVideoPath];
      } else {
        // Seamless automatic fallback to FFmpeg Vulkan+NVENC pipeline
        try {
          if (fs.existsSync(nativeVideoPath)) fs.unlinkSync(nativeVideoPath);
        } catch {
          // ignore
        }
        onProgress({
          stage: 'preparing',
          percent: 6,
          elapsedSec: (Date.now() - exportWallStartMs) / 1000,
          totalSec: exportDurSec,
          engineLabel: useVulkanGpu ? 'Vulkan+NVENC' : 'CUDA+NVENC',
          message: 'Falling back to FFmpeg GPU pipeline…',
        });
      }
    }

    // Step 2B: FFmpeg Chunked GPU/CPU Fallback Pipeline (handles complex FX, masks, chroma key, karaoke, images)
    const chunkFiles = new Array<string>(chunks.length);
    const chunkProgressSec = new Array<number>(chunks.length).fill(0);
    const chunkStartWallMs = Date.now();
    let smoothedEtaSec: number | null = null;
    const cpuThreads = os.cpus().length;
    const gpuVramMb = caps.gpuVramMb ?? 6144;
    const is4kExport = outW * outH >= 5_000_000;
    const isTurbo = config.performanceMode === 'turbo';
    let useCudaDecode = useNvenc;
    let activeConcurrency = 1;
    if (!usedNativeGpu) {
      // Safety net: if Native GPU fell back to FFmpeg and titles were packed as .sdctitle, convert to .mkv
      for (const tc of overlayTitleClips) {
        const curPath = titleOverlayPaths[tc.id];
        if (curPath && isSdctitleFile(curPath)) {
          const fallbackMkv = path.join(tempDir, `fallback-title-${tc.id.replace(/[^a-zA-Z0-9_-]/g, '')}.mkv`);
          const conv = await transcodeSdctitleToMkv(curPath, fallbackMkv);
          if (conv.ok) {
            titleOverlayPaths[tc.id] = fallbackMkv;
          }
        }
      }
    if (chunks.length >= 2) {
      if (useNvenc) {
        if (is4kExport) {
          // Each 4K60 Vulkan+NVENC worker needs ~1.8-2.2 GB VRAM + ~1.5 GB for Electron/Windows desktop.
          // Keep 1 worker on <=10 GB VRAM GPUs (runs at ~1.08x real-time with ZERO VRAM spill & ZERO PC lag!).
          activeConcurrency = gpuVramMb >= 11500 ? (isTurbo && chunks.length >= 3 && gpuVramMb >= 15500 ? 3 : 2) : 1;
        } else {
          // 1080p / vertical uses ~650 MB VRAM per worker -> 2x smooth on 6-8 GB, 3x on >=12 GB Turbo
          activeConcurrency =
            isTurbo && chunks.length >= 3 && gpuVramMb >= 11500 && cpuThreads >= 8
              ? 3
              : gpuVramMb >= 5500 && cpuThreads >= 4
                ? 2
                : 1;
        }
      } else {
        activeConcurrency = cpuThreads >= 8 ? 2 : 1;
      }
    }
    let nextQueueIdx = 0;
    let completedCount = 0;
    let fatalError: string | null = null;

    const emitAggregateProgress = () => {
      const doneSec = chunkProgressSec.reduce((a, b) => a + b, 0);
      const globalSec = Math.min(exportDurSec, doneSec);
      const rawPct = Math.min(96, Math.max(6, Math.round(6 + (globalSec / exportDurSec) * 89)));
      const pct = hasAiPostPass ? Math.min(48, Math.round(rawPct * 0.48)) : rawPct;
      const chunkElapsedSec = Math.max(0.25, (Date.now() - chunkStartWallMs) / 1000);
      const totalElapsedSec = Math.max(0.1, (Date.now() - exportWallStartMs) / 1000);
      const speedRatio = globalSec / chunkElapsedSec;
      const effSpeed = `${speedRatio.toFixed(2)}x`;
      const renderFps = Math.round(speedRatio * fps * 10) / 10;

      if (chunkElapsedSec >= 2.2 && globalSec >= 0.8 && speedRatio > 0.03) {
        const remainingVideoSec = Math.max(0, exportDurSec - globalSec);
        const rawEta = remainingVideoSec / speedRatio;
        smoothedEtaSec = smoothedEtaSec === null ? rawEta : smoothedEtaSec * 0.7 + rawEta * 0.3;
      }

      const codecTag = config.codec === 'hevc' ? 'HEVC' : 'H.264';
      const encTag = useNvenc
        ? useVulkanGpu
          ? `Vulkan+NVENC`
          : useCudaDecode
            ? `CUDA+NVENC`
            : `NVENC GPU`
        : useVulkanGpu
          ? `Vulkan+${codecTag}`
          : `${config.codec === 'hevc' ? 'x265' : 'x264'} CPU`;
      const engineWithWorkers = `${encTag}${chunks.length > 1 && activeConcurrency > 1 ? ` ×${activeConcurrency}` : ''}`;
      const chunkLabel =
        chunks.length > 1
          ? `${engineWithWorkers} · ${Math.min(chunks.length, completedCount + activeConcurrency)}/${chunks.length}`
          : encTag;
      onProgress({
        stage: 'encoding',
        percent: pct,
        speed: effSpeed,
        elapsedSec: totalElapsedSec,
        etaSec: smoothedEtaSec,
        renderedSec: globalSec,
        totalSec: exportDurSec,
        fps: renderFps,
        engineLabel: engineWithWorkers,
        completedChunks: completedCount,
        totalChunks: chunks.length,
        writtenBytes: measureRealWrittenBytes(),
        message: `${hasAiPostPass ? 'Stage 1/2 · ' : ''}${chunkLabel} · ${rawPct}% (${effSpeed})…`,
      });
    };

    const runChunkWithFallback = async (chunk: ExportChunkSpec): Promise<boolean> => {
      const chunkOutPath = path.join(tempDir, `chunk_${String(chunk.index).padStart(4, '0')}.mp4`);
      const onSec = (localSec: number) => {
        chunkProgressSec[chunk.index] = Math.min(chunk.durSec, Math.max(chunkProgressSec[chunk.index], localSec));
        emitAggregateProgress();
      };

      let attempt = await renderVideoChunk(chunk, chunkOutPath, useNvenc, useCudaDecode, useVulkanGpu, onSec);

      // Step 0 fallback: retry THIS chunk without Vulkan (do NOT permanently disable Vulkan for remaining chunks!)
      if (!attempt.ok && !exportCancelled && useVulkanGpu && (isVulkanRuntimeError(attempt.stderrTail) || isNvencRuntimeError(attempt.stderrTail))) {
        chunkProgressSec[chunk.index] = 0;
        attempt = await renderVideoChunk(chunk, chunkOutPath, useNvenc, useCudaDecode, false, onSec);
      }

      // Step 1 fallback: if CUDA decode/filter hit an unsupported codec or VRAM limit, retry with CPU decode + NVENC encode!
      if (!attempt.ok && !exportCancelled && useNvenc && useCudaDecode && isNvencRuntimeError(attempt.stderrTail)) {
        useCudaDecode = false;
        chunkProgressSec[chunk.index] = 0;
        attempt = await renderVideoChunk(chunk, chunkOutPath, true, false, false, onSec);
      }

      // Step 2 fallback: if parallel NVENC hit a session limit, throttle down concurrency and retry NVENC!
      if (!attempt.ok && !exportCancelled && useNvenc && activeConcurrency > 1 && isNvencRuntimeError(attempt.stderrTail)) {
        activeConcurrency = 1;
        chunkProgressSec[chunk.index] = 0;
        attempt = await renderVideoChunk(chunk, chunkOutPath, true, false, false, onSec);
      }

      // Step 3 fallback: only fall back to CPU x264 if single-session NVENC genuinely fails in 'auto' mode
      if (!attempt.ok && !exportCancelled && useNvenc && config.encoder === 'auto' && isNvencRuntimeError(attempt.stderrTail)) {
        useNvenc = false;
        useCudaDecode = false;
        useVulkanGpu = false;
        chunkProgressSec[chunk.index] = 0;
        onProgress({
          stage: 'preparing',
          percent: Math.min(90, Math.max(6, Math.round(6 + (chunkProgressSec.reduce((a, b) => a + b, 0) / exportDurSec) * 89))),
          message: 'NVENC session unavailable — switching cleanly to x264 CPU…',
        });
        attempt = await renderVideoChunk(chunk, chunkOutPath, false, false, false, onSec);
      }

      if (!attempt.ok) {
        if (!exportCancelled) {
          fatalError = attempt.error || 'FFmpeg export failed';
        }
        return false;
      }

      chunkFiles[chunk.index] = chunkOutPath;
      chunkProgressSec[chunk.index] = chunk.durSec;
      completedCount++;
      emitAggregateProgress();
      return true;
    };

    const workerLoop = async (workerId: number): Promise<void> => {
      while (!exportCancelled && !fatalError) {
        if (workerId >= activeConcurrency) return;
        const myIdx = nextQueueIdx++;
        if (myIdx >= chunks.length) return;
        const ok = await runChunkWithFallback(chunks[myIdx]);
        if (!ok) return;
      }
    };

    await Promise.all(Array.from({ length: activeConcurrency }, (_, w) => workerLoop(w)));

    if (exportCancelled) {
      onProgress({ stage: 'cancelled', percent: 0, message: 'Export cancelled.' });
      return { ok: false, error: 'Export cancelled' };
    }
    if (fatalError) {
      onProgress({ stage: 'error', percent: 0, message: fatalError, error: fatalError });
      return { ok: false, error: fatalError };
    }
    finalVideoInputs = chunkFiles;
    }

    // Step 3: Lossless instant mux/concat (< 1s, zero re-encoding!)
    onProgress({
      stage: 'encoding',
      percent: hasAiPostPass ? 49 : 97,
      message: finalVideoInputs.length > 1 ? 'Stitching video chunks & audio (lossless)…' : 'Finalizing MP4 container…',
    });

    const muxArgs: string[] = ['-y', '-hide_banner', '-loglevel', 'warning'];
    if (finalVideoInputs.length === 1) {
      muxArgs.push('-i', finalVideoInputs[0]);
    } else {
      const listPath = path.join(tempDir, 'chunks.txt');
      const listBody = finalVideoInputs.map((f) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n');
      fs.writeFileSync(listPath, listBody, 'utf8');
      muxArgs.push('-f', 'concat', '-safe', '0', '-i', listPath);
    }

    const timing = renderMuxTiming(fps, usedNativeGpu, config.codec === 'hevc');
    // Both streams are already trimmed. AAC packet rounding must not discard the final picture.
    if (hasAudioFile) {
      muxArgs.push('-i', audioPath, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', ...timing, '-c:a', 'copy');
    } else {
      muxArgs.push('-map', '0:v:0', '-c:v', 'copy', ...timing, '-an');
    }
    stagingDir = fs.mkdtempSync(path.join(path.dirname(config.outputPath), 'ShutDaCut-render-'));
    const intermediatePath = path.join(stagingDir, 'original.mp4');
    muxArgs.push('-movflags', '+faststart', intermediatePath);

    const muxRes = await spawnFfmpegProcess(ffmpeg, muxArgs);
    if (!muxRes.ok) {
      if (exportCancelled) {
        onProgress({ stage: 'cancelled', percent: 0, message: 'Export cancelled.' });
        return { ok: false, error: 'Export cancelled' };
      }
      onProgress({ stage: 'error', percent: 0, message: muxRes.error || 'MP4 mux failed', error: muxRes.error });
      return { ok: false, error: muxRes.error || 'MP4 mux failed' };
    }

    if (exportCancelled) {
      onProgress({ stage: 'cancelled', percent: 0, message: 'Export cancelled.' });
      return { ok: false, error: 'Export cancelled' };
    }
    let outputPath = config.outputPath;
    let warning: string | undefined;
    let aiTag: string | undefined;
    if (aiPlan) {
      onProgress({ stage: 'encoding', percent: 50, message: 'Enhancing the rendered MP4…' });
      const result = await finishAiExport(aiPlan, intermediatePath, config.outputPath, exportDurSec, hasAudioFile,
        () => exportCancelled, (ev) => {
          // The post-pass may fail without failing the export. Only publish one terminal event.
          if (ev.stage === 'error' || ev.stage === 'cancelled' || ev.stage === 'done') return;
          onProgress({ stage: 'encoding', percent: Math.min(99, 50 + Math.round(ev.percent * 0.49)), message: ev.message });
        }, aiPlan.settings.task === 'dlssg'
          ? hardCutFrames(visualClips, rangeStartSec * 1000, rangeEndSec * 1000, fps, usedNativeGpu) : []);
      if (!result.ok) {
        keepStaging = result.error !== 'Export cancelled';
        const message = result.error || 'Export failed';
        onProgress(keepStaging ? { stage: 'error', percent: 0, message, error: message }
          : { stage: 'cancelled', percent: 0, message });
        return result;
      }
      warning = result.warning;
      aiTag = result.tag;
    } else {
      try {
        outputPath = publishDirect(intermediatePath, outputPath, config.uniqueOutput);
      } catch (pubErr) {
        keepStaging = true;
        const code = (pubErr as NodeJS.ErrnoException)?.code;
        const detail = code ? ` (${code})` : '';
        throw new Error(`Cannot write the destination${detail}. Rendered MP4 kept at ${intermediatePath}`);
      }
    }

    const finalElapsed = Math.max(0.1, (Date.now() - exportWallStartMs) / 1000);
    const finalBytes = fs.statSync(outputPath).size;
    const finalSpeed = exportDurSec / finalElapsed;
    onProgress({
      stage: 'done',
      percent: 100,
      elapsedSec: finalElapsed,
      etaSec: 0,
      renderedSec: exportDurSec,
      totalSec: exportDurSec,
      speed: `${finalSpeed.toFixed(2)}x`,
      fps: Math.round(finalSpeed * fps * 10) / 10,
      completedChunks: usedNativeGpu ? 1 : chunks.length,
      totalChunks: usedNativeGpu ? 1 : chunks.length,
      outputBytes: finalBytes,
      writtenBytes: finalBytes,
      engineLabel: usedNativeGpu
        ? 'Hardware GPU'
        : useNvenc
          ? 'FFmpeg GPU'
          : 'Software CPU',
      warning,
      message: warning ? 'Saved without AI' : aiPlan ? `Export complete with ${aiTag || 'NVIDIA NGX AI'}!` : `Export complete (${usedNativeGpu ? 'Hardware GPU' : useNvenc ? 'FFmpeg GPU' : 'Software CPU'})!`,
      outputPath,
    });
    return { ok: true, outputPath, warning };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    onProgress({ stage: 'error', percent: 0, message: error, error });
    return { ok: false, error };
  } finally {
    if (stagingDir && !keepStaging) {
      await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
}

let activeProbeChild: ChildProcess | null = null;
let activeProbeSeq = 0;

/**
 * Real Encoded Size Probe (NO fake heuristic estimates!):
 * Runs a fast, genuine FFmpeg/NVENC encode of a representative timeline sample (or the full timeline
 * when <= 3s) using the EXACT selected codec, encoder, resolution, fps, rate control, bitrate, and
 * AAC audio bitrate, measures real encoded bytes on disk, and cleans up the temp file immediately.
 */
export async function probeRealExportSize(
  rawProject: ProjectPayload,
  config: ExportConfig
): Promise<ExportSizeProbeResult> {
  const project = resolveProjectBuiltinLuts(rawProject);
  const mySeq = ++activeProbeSeq;
  if (activeProbeChild) {
    try {
      activeProbeChild.kill('SIGKILL');
    } catch {
      // ignore
    }
    activeProbeChild = null;
  }

  const ffmpeg = resolveFfmpegPath();
  const caps = await detectCapabilities();
  const outW = Math.max(128, config.width - (config.width % 2));
  const outH = Math.max(128, config.height - (config.height % 2));
  const fps = Math.max(15, Math.min(120, Math.round(config.fps || 30)));

  const assetMap = new Map<string, MediaAsset>();
  for (const a of project.assets) {
    if (a.filePath && fs.existsSync(a.filePath)) assetMap.set(a.id, a);
  }
  const trackMap = new Map(project.tracks.map((t, idx) => [t.id, { track: t, order: idx }]));
  const activeClips = project.clips.filter((c) => {
    if (c.disabled || c.durationMs <= 30) return false;
    const tInfo = trackMap.get(c.trackId);
    if (!tInfo) return false;
    if (tInfo.track.hidden && c.kind !== 'audio') return false;
    return true;
  });

  if (activeClips.length === 0) {
    return {
      ok: false,
      measuredTotalBytes: 0,
      sampleBytes: 0,
      sampleDurationSec: 0,
      totalDurationSec: 0,
      isExactFullEncode: false,
      measuredBitrateKbps: 0,
      error: 'Timeline is empty',
    };
  }

  const totalDurationMs = Math.max(500, ...activeClips.map((c) => c.timelineStartMs + c.durationMs));
  const totalSec = totalDurationMs / 1000;
  const rangeStartSec =
    config.useInOutRange && project.inPointMs !== null ? Math.max(0, project.inPointMs / 1000) : 0;
  const rangeEndSec =
    config.useInOutRange && project.outPointMs !== null && project.outPointMs > (project.inPointMs ?? 0)
      ? Math.min(totalSec, project.outPointMs / 1000)
      : totalSec;
  const totalDurationSec = Math.max(0.25, rangeEndSec - rangeStartSec);

  const visualClips = activeClips.filter(
    (c) => (c.kind === 'video' || c.kind === 'image') && c.assetId && assetMap.has(c.assetId)
  );
  const midMs = ((rangeStartSec + rangeEndSec) / 2) * 1000;
  const sampleClip =
    visualClips.find((c) => c.timelineStartMs <= midMs && c.timelineStartMs + c.durationMs > midMs) ||
    visualClips.slice().sort((a, b) => b.durationMs - a.durationMs)[0] ||
    null;

  const sampleAsset = sampleClip?.assetId ? assetMap.get(sampleClip.assetId) || null : null;
  const hasAnyAudio = activeClips.some((c) => {
    const tInfo = trackMap.get(c.trackId);
    if (!tInfo || tInfo.track.muted || c.muted) return false;
    if (!c.assetId) return false;
    const a = assetMap.get(c.assetId);
    return Boolean(a && (c.kind === 'audio' || (c.kind === 'video' && a.hasAudio)));
  });

  const isExactFullEncode = totalDurationSec <= 3.0;
  const sampleDurationSec = isExactFullEncode ? totalDurationSec : 2.5;
  const audioSampleRate = config.audioSampleRate || 48000;
  const audioBitrateKbps = config.audioBitrateKbps || 256;

  // Real encoded byte probe for Audio-Only exports (MP3, WAV 16/24-bit, FLAC, Opus, M4A)
  if (config.audioOnly) {
    const spec = getAudioExportSpec(config.audioFormat);
    const tmpAudioOut = path.join(os.tmpdir(), `shutdacut-audioprobe-${Date.now()}-${mySeq}${spec.ext}`);
    const audioSampleClip = activeClips.find((c) => {
      const tInfo = trackMap.get(c.trackId);
      if (!tInfo || tInfo.track.muted || c.muted || !c.assetId) return false;
      const a = assetMap.get(c.assetId);
      return Boolean(a && (c.kind === 'audio' || (c.kind === 'video' && a.hasAudio)));
    });
    const audioSampleAsset = audioSampleClip?.assetId ? assetMap.get(audioSampleClip.assetId) : null;
    try {
      const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error'];
      if (audioSampleClip && audioSampleAsset) {
        const srcSeekSec = Math.max(
          0,
          Math.min(
            (audioSampleClip.sourceStartMs || 0) / 1000,
            Math.max(0, (audioSampleAsset.durationMs || 5000) / 1000 - sampleDurationSec - 0.1)
          )
        );
        args.push('-ss', srcSeekSec.toFixed(3), '-t', sampleDurationSec.toFixed(3), '-i', audioSampleAsset.filePath, '-vn');
      } else {
        args.push('-f', 'lavfi', '-t', sampleDurationSec.toFixed(3), '-i', `anullsrc=r=${audioSampleRate}:cl=stereo`);
      }
      args.push('-t', sampleDurationSec.toFixed(3), ...spec.buildArgs(audioSampleRate, audioBitrateKbps), tmpAudioOut);

      const ok = await new Promise<boolean>((resolve) => {
        const proc = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
        activeProbeChild = proc;
        const timer = setTimeout(() => {
          try { proc.kill('SIGKILL'); } catch { /* ignore */ }
          resolve(false);
        }, 12000);
        proc.on('error', () => { clearTimeout(timer); if (activeProbeChild === proc) activeProbeChild = null; resolve(false); });
        proc.on('close', (code) => {
          clearTimeout(timer);
          if (activeProbeChild === proc) activeProbeChild = null;
          resolve(code === 0 && mySeq === activeProbeSeq && fs.existsSync(tmpAudioOut) && fs.statSync(tmpAudioOut).size > 0);
        });
      });

      if (!ok) {
        return {
          ok: false,
          measuredTotalBytes: 0,
          sampleBytes: 0,
          sampleDurationSec,
          totalDurationSec,
          isExactFullEncode,
          measuredBitrateKbps: 0,
          error: 'Audio size probe failed',
        };
      }
      const sampleBytes = fs.statSync(tmpAudioOut).size;
      const measuredTotalBytes = isExactFullEncode
        ? sampleBytes
        : Math.round((sampleBytes / sampleDurationSec) * totalDurationSec);
      const measuredBitrateKbps = Math.round((sampleBytes * 8) / (sampleDurationSec * 1000));
      return {
        ok: true,
        measuredTotalBytes,
        sampleBytes,
        sampleDurationSec,
        totalDurationSec,
        isExactFullEncode,
        measuredBitrateKbps,
        encoderUsed: spec.encoderName,
      };
    } finally {
      try {
        if (fs.existsSync(tmpAudioOut)) fs.unlinkSync(tmpAudioOut);
      } catch {
        // ignore
      }
    }
  }

  const useNvenc =
    config.encoder === 'nvenc' || (config.encoder === 'auto' && caps.nvencAvailable);

  const tmpOut = path.join(os.tmpdir(), `shutdacut-sizeprobe-${Date.now()}-${mySeq}.mp4`);

  const runProbePass = (tryNvenc: boolean): Promise<{ ok: boolean; error?: string }> =>
    new Promise((resolve) => {
      const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error'];
      let vf = `scale=${outW}:${outH}:force_original_aspect_ratio=increase,crop=${outW}:${outH},fps=${fps},format=yuv420p`;

      if (sampleClip && sampleAsset) {
        if (sampleAsset.kind === 'image') {
          args.push('-loop', '1', '-t', sampleDurationSec.toFixed(3), '-i', sampleAsset.filePath);
        } else {
          const clipMidLocalMs = Math.max(
            0,
            Math.min(sampleClip.durationMs - 200, midMs - sampleClip.timelineStartMs)
          );
          const srcSeekSec = Math.max(
            0,
            (sampleClip.sourceStartMs + clipMidLocalMs * (sampleClip.speed || 1)) / 1000
          );
          const maxSeek = Math.max(0, (sampleAsset.durationMs || 5000) / 1000 - sampleDurationSec - 0.1);
          const safeSeek = Math.min(srcSeekSec, maxSeek);
          args.push(
            '-ss',
            safeSeek.toFixed(3),
            '-t',
            sampleDurationSec.toFixed(3),
            '-i',
            sampleAsset.filePath
          );
          if (sampleAsset.isHdr) {
            const tin = sampleAsset.colorTransfer === 'arib-std-b67' ? 'arib-std-b67' : 'smpte2084';
            vf = `zscale=tin=${tin}:pin=bt2020:min=bt2020nc:t=linear:npl=100:p=bt709:m=gbr,format=gbrpf32le,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,${vf}`;
          }
        }
      } else {
        args.push(
          '-f',
          'lavfi',
          '-i',
          `color=c=0x101218:s=${outW}x${outH}:r=${fps}:d=${sampleDurationSec.toFixed(3)}`
        );
      }

      if (hasAnyAudio) {
        args.push(
          '-f',
          'lavfi',
          '-t',
          sampleDurationSec.toFixed(3),
          '-i',
          `anullsrc=r=${audioSampleRate}:cl=stereo`
        );
      }

      args.push('-map', '0:v:0');
      if (sampleClip && sampleAsset) {
        args.push('-vf', vf);
      }
      args.push(
        '-t',
        sampleDurationSec.toFixed(3),
        '-r',
        String(fps),
        ...buildEncoderArgs(tryNvenc, { ...config, width: outW, height: outH, fps }, false)
      );

      if (hasAnyAudio) {
        args.push(
          '-map',
          '1:a:0',
          '-c:a',
          'aac',
          '-ar',
          String(audioSampleRate),
          '-b:a',
          `${audioBitrateKbps}k`,
          '-ac',
          '2'
        );
      } else {
        args.push('-an');
      }

      args.push('-movflags', '+faststart', tmpOut);

      const proc = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      activeProbeChild = proc;
      let stderr = '';
      proc.stderr?.on('data', (d: Buffer) => {
        stderr += d.toString();
      });
      const timer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve({ ok: false, error: 'Size probe timed out' });
      }, 15000);

      proc.on('error', (err) => {
        clearTimeout(timer);
        if (activeProbeChild === proc) activeProbeChild = null;
        resolve({ ok: false, error: err.message });
      });
      proc.on('close', (code) => {
        clearTimeout(timer);
        if (activeProbeChild === proc) activeProbeChild = null;
        if (mySeq !== activeProbeSeq) {
          resolve({ ok: false, error: 'Superseded by newer probe' });
          return;
        }
        if (code === 0 && fs.existsSync(tmpOut) && fs.statSync(tmpOut).size > 0) {
          resolve({ ok: true });
        } else {
          resolve({ ok: false, error: stderr.trim().slice(-240) || `FFmpeg exited ${code}` });
        }
      });
    });

  try {
    let usedNvencPass = useNvenc;
    let res = await runProbePass(useNvenc);
    if (!res.ok && useNvenc && mySeq === activeProbeSeq) {
      usedNvencPass = false;
      res = await runProbePass(false);
    }
    if (!res.ok) {
      return {
        ok: false,
        measuredTotalBytes: 0,
        sampleBytes: 0,
        sampleDurationSec,
        totalDurationSec,
        isExactFullEncode,
        measuredBitrateKbps: 0,
        error: res.error,
      };
    }
    const sampleBytes = fs.statSync(tmpOut).size;
    const measuredTotalBytes = isExactFullEncode
      ? sampleBytes
      : Math.round((sampleBytes / sampleDurationSec) * totalDurationSec);
    const measuredBitrateKbps = Math.round((sampleBytes * 8) / (sampleDurationSec * 1000));
    const encoderUsed = usedNvencPass
      ? config.codec === 'hevc'
        ? 'hevc_nvenc'
        : 'h264_nvenc'
      : config.codec === 'hevc'
        ? 'libx265'
        : 'libx264';
    return {
      ok: true,
      measuredTotalBytes,
      sampleBytes,
      sampleDurationSec,
      totalDurationSec,
      isExactFullEncode,
      measuredBitrateKbps,
      encoderUsed,
    };
  } finally {
    try {
      if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
    } catch {
      // ignore cleanup error
    }
  }
}
