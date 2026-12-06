import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildFfmpegKeyframeExpr } from '../shared/keyframes';
import { buildSpeedCurveFfmpegSetpts } from '../shared/speedCurves';
import { findAdjacentPrevClip, findOutgoingTransitionTail, isContinuousBladeSeam } from '../shared/transitions';
import type {
  AiUpscaleRequest,
  ClipColor,
  ExportConfig,
  ExportProgressEvent,
  GradientOverlayId,
  MediaAsset,
  ProjectPayload,
  TimelineClip,
} from '../shared/types';
import { detectCapabilities, resolveFfmpegPath } from './mediaProbe';
import { cancelActiveUpscale, runAiUpscale } from './upscaler';

let activeExportProc: ChildProcess | null = null;
let exportCancelled = false;

export function cancelActiveExport(): void {
  exportCancelled = true;
  cancelActiveUpscale();
  if (activeExportProc && !activeExportProc.killed) {
    try {
      activeExportProc.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
  activeExportProc = null;
}

function formatAssTime(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const h = Math.floor(clamped / 3600000);
  const m = Math.floor((clamped % 3600000) / 60000);
  const s = Math.floor((clamped % 60000) / 1000);
  const cs = Math.floor((clamped % 1000) / 10);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function hexToAssColor(hex: string, alphaHex = '00'): string {
  const clean = hex.replace('#', '').trim();
  if (clean.length !== 6) return `&H${alphaHex}FFFFFF`;
  const r = clean.slice(0, 2);
  const g = clean.slice(2, 4);
  const b = clean.slice(4, 6);
  return `&H${alphaHex}${b}${g}${r}`.toUpperCase();
}

function escapeAssText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}').replace(/\n/g, '\\N');
}

function buildAssSubtitleFile(
  textClips: TimelineClip[],
  outWidth: number,
  outHeight: number
): string | null {
  if (textClips.length === 0) return null;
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
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  for (const clip of textClips) {
    const st = clip.textStyle;
    if (!st || !st.text.trim()) continue;
    const start = formatAssTime(clip.timelineStartMs);
    const end = formatAssTime(clip.timelineStartMs + clip.durationMs);
    const pxX = Math.round(outWidth * (0.5 + clip.transform.x * 0.5));
    const pxY = Math.round(outHeight * st.yPos);
    const narrowFactor = outWidth < outHeight ? Math.max(0.72, outWidth / (outHeight * 0.72)) : 1;
    const fontSize = Math.max(
      18,
      Math.round((st.fontSize / 1080) * outWidth * clip.transform.scale * narrowFactor)
    );
    const baseCol = hexToAssColor(st.color || '#FFFFFF');
    const accentCol = hexToAssColor(st.accentColor || '#F28C28');
    const outlineCol = st.preset === 'neon' ? accentCol : '&H000B0B10';
    const borderTag =
      st.preset === 'karaoke'
        ? '\\bord5\\shad0'
        : st.preset === 'minimal'
          ? '\\bord2\\shad1'
          : '\\bord5\\shad3';

    const useKaraokeWords =
      (st.preset === 'hormozi' || st.preset === 'karaoke') &&
      Array.isArray(st.words) &&
      st.words.length > 0;

    const fnTag = st.fontFamily ? `\\fn${st.fontFamily.replace(/[{}]/g, '')}` : '';

    if (useKaraokeWords) {
      // Emit true ASS \k karaoke timing synced to exact Groq word timestamps!
      let cursorMs = clip.timelineStartMs;
      const parts: string[] = [];
      st.words!.forEach((w, idx) => {
        const wStart = Math.max(cursorMs, w.startMs);
        const leadCs = Math.max(0, Math.round((wStart - cursorMs) / 10));
        if (leadCs > 0) parts.push(`{\\k${leadCs}}`);
        const durCs = Math.max(8, Math.round((w.endMs - wStart) / 10));
        const wordTxt = escapeAssText(st.uppercase ? w.word.toUpperCase() : w.word);
        const sep = idx < st.words!.length - 1 ? ' ' : '';
        parts.push(`{\\k${durCs}}${wordTxt}${sep}`);
        cursorMs = Math.max(wStart + 80, w.endMs);
      });
      const tag = `{${fnTag}\\an5\\pos(${pxX},${pxY})\\fs${fontSize}\\b${st.bold ? 1 : 0}\\1c${accentCol}\\2c${baseCol}\\3c${outlineCol}${borderTag}}`;
      lines.push(`Dialogue: 0,${start},${end},Default,,0,0,0,,${tag}${parts.join('')}`);
    } else {
      const rawText = st.uppercase ? st.text.toUpperCase() : st.text;
      const text = escapeAssText(rawText);
      const tag = `{${fnTag}\\an5\\pos(${pxX},${pxY})\\fs${fontSize}\\b${st.bold ? 1 : 0}\\c${baseCol}\\3c${outlineCol}${borderTag}}`;
      lines.push(`Dialogue: 0,${start},${end},Default,,0,0,0,,${tag}${text}`);
    }
  }

  const assPath = path.join(os.tmpdir(), `shutdacut-sub-${Date.now()}.ass`);
  fs.writeFileSync(assPath, lines.join('\n'), 'utf8');
  return assPath;
}

function escapeFfmpegFilterPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

function buildAtempoChain(speed: number): string {
  const filters: string[] = [];
  let rem = Math.max(0.25, Math.min(4, speed));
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
    case 'lighten':
      return 'lighten';
    default:
      return null;
  }
}

function buildColorFilters(color: ClipColor): string[] {
  if (!color.enabled) return [];
  const k = Math.max(0, Math.min(1, color.intensity ?? 1));
  let b = color.brightness + (color.highlights || 0) * 0.12 + (color.shadows || 0) * 0.1;
  let c =
    1 +
    color.contrast +
    ((color.highlights || 0) - (color.shadows || 0)) * 0.15 -
    (color.fadedFilm || 0) * 0.2;
  let s = 1 + color.saturation + (color.vibrance || 0) * 0.65;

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
  if (Math.abs(temp) > 0.02 || Math.abs(tint) > 0.02 || color.look === 'teal_orange') {
    const rm = (temp * 0.14 + (color.look === 'teal_orange' ? 0.08 * k : 0)).toFixed(3);
    const gm = (-tint * 0.12).toFixed(3);
    const bm = (-temp * 0.14).toFixed(3);
    const bs = (color.look === 'teal_orange' ? 0.14 * k : 0).toFixed(3);
    out.push(`colorbalance=rm=${rm}:gm=${gm}:bm=${bm}:bs=${bs}`);
  }
  if ((color.sharpen || 0) > 0.04) {
    const amt = (color.sharpen * 1.4).toFixed(2);
    out.push(`unsharp=5:5:${amt}:5:5:0.0`);
  }
  if ((color.vignette || 0) > 0.02) {
    const angle = (0.3 + color.vignette * 0.9).toFixed(3);
    out.push(`vignette=angle=${angle}`);
  }
  return out;
}

/**
 * Generates a lightweight 64x64 RGBA PAM texture matching Canvas2D drawGradientWash()
 * so FFmpeg renders the exact same Gradient Overlay 1:1 with the live preview!
 */
function buildGradientPamFile(id: GradientOverlayId, opacity: number, idx: number): string | null {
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
        r = 0;
        g = 0;
        b = 0;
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

  const pamPath = path.join(os.tmpdir(), `shutdacut-grad-${Date.now()}-${idx}.pam`);
  fs.writeFileSync(pamPath, Buffer.concat([header, pixels]));
  return pamPath;
}

export async function runProjectExport(
  project: ProjectPayload,
  config: ExportConfig,
  onProgress: (ev: ExportProgressEvent) => void
): Promise<{ ok: boolean; outputPath?: string; error?: string }> {
  exportCancelled = false;
  const ffmpeg = resolveFfmpegPath();
  const caps = await detectCapabilities();
  const useNvenc =
    config.encoder === 'nvenc'
      ? caps.nvencAvailable
      : config.encoder === 'auto'
        ? caps.nvencAvailable
        : false;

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

  const totalDurationMs = Math.max(
    500,
    ...activeClips.map((c) => c.timelineStartMs + c.durationMs)
  );
  const totalSec = totalDurationMs / 1000;

  // Video, image & adjustment-layer clips sorted bottom-to-top (higher track index = lower z-order, V1 below V2)
  const visualClips = activeClips
    .filter(
      (c) =>
        c.kind === 'adjustment' ||
        ((c.kind === 'video' || c.kind === 'image') && c.assetId && assetMap.has(c.assetId))
    )
    .sort((a, b) => {
      const oa = trackMap.get(a.trackId)?.order ?? 0;
      const ob = trackMap.get(b.trackId)?.order ?? 0;
      if (oa !== ob) return ob - oa; // V2 (index 0) overlays V1 (index 1)
      return a.timelineStartMs - b.timelineStartMs;
    });

  // Text / caption clips
  const textClips = activeClips.filter((c) => c.kind === 'text');
  const assPath = buildAssSubtitleFile(textClips, outW, outH);

  // Audio-producing clips (audio tracks + non-muted video clips with audio; honors Track Solo!)
  const anySoloAudio = project.tracks.some((t) => t.type !== 'text' && t.solo);
  const audioClips = activeClips.filter((c) => {
    const tInfo = trackMap.get(c.trackId);
    const hasVolKf = Boolean(c.keyframes?.volume?.some((p) => p.value > 0.001));
    if (!tInfo || tInfo.track.muted || c.muted || (c.volume <= 0.001 && !hasVolKf)) return false;
    if (anySoloAudio && !tInfo.track.solo) return false;
    if (!c.assetId) return false;
    const asset = assetMap.get(c.assetId);
    if (!asset) return false;
    return c.kind === 'audio' || (c.kind === 'video' && asset.hasAudio);
  });

  onProgress({
    stage: 'preparing',
    percent: 4,
    message: `Building filtergraph (${useNvenc ? 'NVIDIA NVENC' : 'x264 CPU'})…`,
  });

  // Build inputs:
  // Input 0: solid canvas background
  const bgHex = (project.bgColor || '#09090D').replace('#', '0x');
  const args: string[] = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'warning',
    '-stats',
    '-f',
    'lavfi',
    '-i',
    `color=c=${bgHex}:s=${outW}x${outH}:r=${fps}:d=${totalSec.toFixed(3)}`,
  ];

  // Track unique input index per clip-need so seeking/trimming stays exact and fast
  const visualInputs: Array<{
    clip: TimelineClip;
    asset: MediaAsset | null;
    inputIdx: number;
    gradInputIdx?: number;
  }> = [];
  const audioInputs: Array<{ clip: TimelineClip; asset: MediaAsset; inputIdx: number }> = [];
  const tempGradientFiles: string[] = [];
  let nextInputIdx = 1;

  for (let i = 0; i < visualClips.length; i++) {
    const clip = visualClips[i];
    let asset: MediaAsset | null = null;
    let vidIdx = -1;
    if (clip.kind !== 'adjustment') {
      asset = assetMap.get(clip.assetId!)!;
      const outTail = findOutgoingTransitionTail(clip, visualClips);
      const effDurMs = clip.durationMs + (outTail ? outTail.durationMs : 0);
      if (clip.kind === 'image') {
        args.push('-loop', '1', '-t', (effDurMs / 1000).toFixed(3), '-i', asset.filePath);
      } else {
        // Force libvpx / libvpx-vp9 decoder for .webm clips so FFmpeg preserves alpha transparency (yuva420p)
        const ext = path.extname(asset.filePath).toLowerCase();
        if (ext === '.webm') {
          const codecLower = (asset.codec || '').toLowerCase();
          args.push('-c:v', codecLower === 'vp9' ? 'libvpx-vp9' : 'libvpx');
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
        i
      );
      if (pam) {
        tempGradientFiles.push(pam);
        args.push('-i', pam);
        gradInputIdx = nextInputIdx++;
      }
    }
    visualInputs.push({ clip, asset, inputIdx: vidIdx, gradInputIdx });
  }

  for (const clip of audioClips) {
    const asset = assetMap.get(clip.assetId!)!;
    // Reuse input if the same video clip was already added visually
    const existingVis = visualInputs.find((v) => v.clip.id === clip.id);
    if (existingVis) {
      audioInputs.push({ clip, asset, inputIdx: existingVis.inputIdx });
    } else {
      args.push('-i', asset.filePath);
      audioInputs.push({ clip, asset, inputIdx: nextInputIdx++ });
    }
  }

  const filterParts: string[] = [];
  let currentVideoLabel = '0:v';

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
    if (dreamGlow <= 0.01 && rgbSplit <= 0.01 && vhsRetro <= 0.01 && filmGrain <= 0.01 && cinemaBars <= 0.01) {
      return inLabel;
    }

    let cur = inLabel;
    const enOpt = enableExpr ? `:enable='${enableExpr}'` : '';

    // 1. Soft Dream Glow / Halation (screen blend with blurred highlight bloom)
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

    const simpleChain: string[] = [];
    // 2. Chromatic Aberration / RGB Split
    const totalShift = Math.max(rgbSplit, vhsRetro * 0.38);
    if (totalShift > 0.01) {
      const sh = Math.max(2, Math.round(totalShift * outW * 0.012));
      simpleChain.push('format=rgba', `rgbashift=rh=-${sh}:bh=${sh}${enOpt}`);
    }
    // 3. Retro VHS Scanlines
    if (vhsRetro > 0.01) {
      const alpha = Math.min(0.45, vhsRetro * 0.36).toFixed(2);
      simpleChain.push(`drawgrid=w=0:h=4:t=2:c=black@${alpha}${enOpt}`);
    }
    // 4. Organic 35mm Film Grain
    if (filmGrain > 0.01) {
      const strength = Math.max(4, Math.round(6 + filmGrain * 30));
      simpleChain.push('format=yuv420p', `noise=alls=${strength}:allf=t+u${enOpt}`);
    }
    // 5. Cinema 2.39:1 Letterbox Bars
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

  visualInputs.forEach(({ clip, inputIdx, gradInputIdx }, idx) => {
    const tlStartNum = clip.timelineStartMs / 1000;
    const tlStart = tlStartNum.toFixed(3);
    const tlEndNum = (clip.timelineStartMs + clip.durationMs) / 1000;
    const tlEndAdj = tlEndNum.toFixed(3);

    // Adjustment Layer: grades & applies Video FX to every visual track rendered underneath it!
    if (clip.kind === 'adjustment') {
      const origLbl = `adjorig${idx}`;
      const workLbl = `adjwrk${idx}`;
      const nextBase = `vb${idx}`;
      filterParts.push(`[${currentVideoLabel}]split=2[${origLbl}][${workLbl}]`);

      let adjCur = workLbl;
      const colorFilters = buildColorFilters(clip.color);
      const hasCubeLut = Boolean(
        clip.color.enabled && clip.color.lutPath && fs.existsSync(clip.color.lutPath)
      );
      const lutIntensity = Math.max(0, Math.min(1, clip.color.intensity ?? 1));

      if (colorFilters.length > 0) {
        const cOut = `adjcol${idx}`;
        filterParts.push(`[${adjCur}]${colorFilters.join(',')}[${cOut}]`);
        adjCur = cOut;
      }
      if (hasCubeLut && lutIntensity > 0.02) {
        const escapedLut = escapeFfmpegFilterPath(clip.color.lutPath!);
        if (lutIntensity >= 0.95) {
          const lOut = `adjlut${idx}`;
          filterParts.push(`[${adjCur}]format=rgb24,lut3d=file='${escapedLut}':interp=trilinear[${lOut}]`);
          adjCur = lOut;
        } else {
          const la = `adjla${idx}`;
          const lb = `adjlb${idx}`;
          const lc = `adjlc${idx}`;
          const lOut = `adjlut${idx}`;
          filterParts.push(`[${adjCur}]format=rgb24,split=2[${la}][${lb}]`);
          filterParts.push(`[${lb}]lut3d=file='${escapedLut}':interp=trilinear[${lc}]`);
          filterParts.push(`[${la}][${lc}]blend=all_expr='A*(1-${lutIntensity.toFixed(3)})+B*${lutIntensity.toFixed(3)}'[${lOut}]`);
          adjCur = lOut;
        }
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

      const alphaChain: string[] = ['format=rgba'];
      if (clip.transform.opacity < 0.99) {
        alphaChain.push(`colorchannelmixer=aa=${Math.max(0.02, clip.transform.opacity).toFixed(2)}`);
      }
      if (clip.fadeInMs > 30) {
        alphaChain.push(`fade=t=in:st=${tlStart}:d=${(clip.fadeInMs / 1000).toFixed(3)}:alpha=1`);
      }
      if (clip.fadeOutMs > 30) {
        const foDur = Math.min(clip.durationMs / 2, clip.fadeOutMs) / 1000;
        const foSt = Math.max(tlStartNum, tlEndNum - foDur).toFixed(3);
        alphaChain.push(`fade=t=out:st=${foSt}:d=${foDur.toFixed(3)}:alpha=1`);
      }
      const finAdj = `adjfin${idx}`;
      filterParts.push(`[${adjCur}]${alphaChain.join(',')}[${finAdj}]`);
      filterParts.push(
        `[${origLbl}][${finAdj}]overlay=0:0:eof_action=pass:enable='between(t,${tlStart},${tlEndAdj})'[${nextBase}]`
      );
      currentVideoLabel = nextBase;
      return;
    }

    const outTail = findOutgoingTransitionTail(clip, visualClips);
    const hasPrevClip = Boolean(findAdjacentPrevClip(clip, visualClips));
    const outTailSecNum = outTail ? outTail.durationMs / 1000 : 0;
    const effDurMs = clip.durationMs + (outTail ? outTail.durationMs : 0);
    const srcStart = (clip.sourceStartMs / 1000).toFixed(3);
    const srcDur = ((effDurMs * clip.speed) / 1000).toFixed(3);
    const rawCutSecNum = (clip.timelineStartMs + clip.durationMs) / 1000;
    let effectiveTlStartNum = tlStartNum;
    let effectiveTlEndNum = (clip.timelineStartMs + effDurMs) / 1000;

    const tr = clip.transitionIn;
    const trDurSecNum =
      tr && tr.type !== 'none' && tr.durationMs > 30
        ? Math.min(clip.durationMs * 0.85, tr.durationMs) / 1000
        : 0;
    if (tr && trDurSecNum > 0.03 && hasPrevClip && (tr.type === 'dip_black' || tr.type === 'dip_white')) {
      effectiveTlStartNum = tlStartNum + trDurSecNum * 0.5;
    }
    if (outTail && outTailSecNum > 0.03 && (outTail.type === 'dip_black' || outTail.type === 'dip_white')) {
      effectiveTlEndNum = rawCutSecNum + outTailSecNum * 0.5;
    }
    const tlEnableStart = effectiveTlStartNum.toFixed(3);
    const tlEnd = effectiveTlEndNum.toFixed(3);

    const hasScaleKf = Boolean(clip.keyframes?.scale && clip.keyframes.scale.length > 1);
    const effScaleX = clip.transform.boxScaleX ?? clip.transform.scale;
    const effScaleY = clip.transform.boxScaleY ?? clip.transform.scale;
    const maxScale = hasScaleKf
      ? Math.max(clip.transform.scale, ...clip.keyframes!.scale!.map((p) => p.value))
      : Math.max(effScaleX, effScaleY);
    const targetW = Math.max(2, Math.round((outW * (hasScaleKf ? 1 : effScaleX)) / 2) * 2);
    const targetH = Math.max(2, Math.round((outH * (hasScaleKf ? 1 : effScaleY)) / 2) * 2);
    const scaleExpr = hasScaleKf
      ? clip.transform.fit === 'cover'
        ? `scale=${Math.max(2, Math.round((outW * maxScale) / 2) * 2)}:${Math.max(2, Math.round((outH * maxScale) / 2) * 2)}:force_original_aspect_ratio=increase,crop=${Math.max(2, Math.round((outW * maxScale) / 2) * 2)}:${Math.max(2, Math.round((outH * maxScale) / 2) * 2)},scale=w='max(2,trunc(${outW}*(${buildFfmpegKeyframeExpr(clip.keyframes?.scale, tlStartNum, clip.transform.scale)})/2)*2)':h='max(2,trunc(${outH}*(${buildFfmpegKeyframeExpr(clip.keyframes?.scale, tlStartNum, clip.transform.scale)})/2)*2)':eval=frame`
        : `scale=w='max(2,trunc(${outW}*(${buildFfmpegKeyframeExpr(clip.keyframes?.scale, tlStartNum, clip.transform.scale)})/2)*2)':h='max(2,trunc(${outH}*(${buildFfmpegKeyframeExpr(clip.keyframes?.scale, tlStartNum, clip.transform.scale)})/2)*2)':force_original_aspect_ratio=decrease:eval=frame`
      : clip.transform.fit === 'cover'
        ? `scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH}`
        : `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease`;

    const preChain: string[] = [];
    const hasSpeedCurve = Boolean(clip.speedCurve && clip.speedCurve !== 'none' && clip.kind === 'video');
    if (clip.kind === 'video') {
      preChain.push(`trim=start=${srcStart}:duration=${srcDur}`);
      if (outTailSecNum > 0.03) {
        // Hold last frame cleanly if source clip has no trailing handle (zero black flashes in cross-dissolve!)
        preChain.push(`tpad=stop_mode=clone:stop_duration=${(outTailSecNum + 0.1).toFixed(3)}`);
      }
      if (hasSpeedCurve) {
        const curveSetpts = buildSpeedCurveFfmpegSetpts(
          clip.speedCurve!,
          effDurMs / 1000,
          clip.speed,
          tlStartNum
        );
        preChain.push(`setpts='${curveSetpts}'`);
      } else {
        preChain.push(`setpts=(PTS-STARTPTS)/${clip.speed.toFixed(4)}+${tlStart}/TB`);
      }
      // Smooth Slow-Mo optical-flow motion interpolation when slowing below 1x or using speed ramps
      if (clip.smoothSlowMo && (clip.speed < 0.98 || hasSpeedCurve)) {
        preChain.push(`minterpolate=fps=${fps}:mi_mode=mci:mc_mode=aobmc:vsbmc=1`);
      } else {
        preChain.push(`fps=${fps}`);
      }
    } else {
      preChain.push(`setpts=PTS-STARTPTS+${tlStart}/TB`);
      preChain.push(`fps=${fps}`);
    }
    // Pro Video Cleanup (Reduce Image Noise / Remove Flicker)
    if (clip.videoFx?.denoise && clip.kind === 'video') {
      preChain.push('hqdn3d=3:2:4:3');
    }
    if (clip.videoFx?.deflicker && clip.kind === 'video') {
      preChain.push('deflicker=mode=pm:size=5');
    }
    // Optional crop before scaling
    const ct = Math.max(0, Math.min(0.45, clip.transform.cropTop || 0));
    const cb = Math.max(0, Math.min(0.45, clip.transform.cropBottom || 0));
    const cl = Math.max(0, Math.min(0.45, clip.transform.cropLeft || 0));
    const cr = Math.max(0, Math.min(0.45, clip.transform.cropRight || 0));
    if (ct + cb + cl + cr > 0.005) {
      const cw = Math.max(0.1, 1 - cl - cr).toFixed(4);
      const ch = Math.max(0.1, 1 - ct - cb).toFixed(4);
      preChain.push(`crop=iw*${cw}:ih*${ch}:iw*${cl.toFixed(4)}:ih*${ct.toFixed(4)}`);
    }
    if (clip.transform.flipH) preChain.push('hflip');
    if (clip.transform.flipV) preChain.push('vflip');
    preChain.push(scaleExpr);

    const colorFilters = buildColorFilters(clip.color);
    for (const cf of colorFilters) preChain.push(cf);
    const hasCubeLut = Boolean(
      clip.color.enabled && clip.color.lutPath && fs.existsSync(clip.color.lutPath)
    );
    const lutIntensity = Math.max(0, Math.min(1, clip.color.intensity ?? 1));
    if (hasCubeLut && lutIntensity >= 0.95) {
      const escapedLut = escapeFfmpegFilterPath(clip.color.lutPath!);
      preChain.push('format=rgb24', `lut3d=file='${escapedLut}':interp=trilinear`);
    }
    preChain.push('format=rgba');

    const postChain: string[] = [];
    const rotKfExpr =
      clip.keyframes?.rotation && clip.keyframes.rotation.length > 0
        ? buildFfmpegKeyframeExpr(clip.keyframes.rotation, tlStartNum, clip.transform.rotation, (deg) => (deg * Math.PI) / 180)
        : null;
    if (rotKfExpr) {
      postChain.push(`rotate='${rotKfExpr}':c=none:ow=rotw(0):oh=roth(0)`);
    } else if (Math.abs(clip.transform.rotation) > 0.1) {
      const rad = ((clip.transform.rotation * Math.PI) / 180).toFixed(5);
      postChain.push(`rotate=${rad}:c=none:ow=rotw(${rad}):oh=roth(${rad})`);
    }
    const opKfExpr =
      clip.keyframes?.opacity && clip.keyframes.opacity.length > 1
        ? buildFfmpegKeyframeExpr(
            clip.keyframes.opacity,
            tlStartNum,
            clip.transform.opacity,
            (v) => Math.max(0.02, Math.min(1, v)),
            'T'
          )
        : null;
    if (opKfExpr) {
      postChain.push(`geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*(${opKfExpr})'`);
    } else if (clip.transform.opacity < 0.99) {
      postChain.push(`colorchannelmixer=aa=${Math.max(0.02, clip.transform.opacity).toFixed(2)}`);
    }
    if (clip.fadeInMs > 30) {
      postChain.push(`fade=t=in:st=${tlStart}:d=${(clip.fadeInMs / 1000).toFixed(3)}:alpha=1`);
    }
    // Outgoing A→B tail transitions (Dip to Black, Dip to White, Additive Dissolve)
    if (outTail && outTailSecNum > 0.03) {
      const cutStr = rawCutSecNum.toFixed(3);
      const halfStr = (outTailSecNum * 0.5).toFixed(3);
      if (outTail.type === 'dip_black') {
        postChain.push(`fade=t=out:st=${cutStr}:d=${halfStr}:color=black`);
      } else if (outTail.type === 'dip_white') {
        postChain.push(`fade=t=out:st=${cutStr}:d=${halfStr}:color=white`);
      } else if (outTail.type === 'additive_dissolve') {
        postChain.push(`fade=t=out:st=${cutStr}:d=${outTailSecNum.toFixed(3)}:alpha=1`);
      }
    }
    // Incoming clip transitions (1:1 parity with Canvas2D live preview)
    if (tr && trDurSecNum > 0.03) {
      const trDurStr = trDurSecNum.toFixed(3);
      const trEndStr = (tlStartNum + trDurSecNum).toFixed(3);
      if (tr.type === 'fade' || tr.type === 'dissolve' || tr.type === 'film_dissolve' || tr.type === 'zoomin') {
        postChain.push(`fade=t=in:st=${tlStart}:d=${trDurStr}:alpha=1`);
      } else if (tr.type === 'additive_dissolve') {
        postChain.push(`fade=t=in:st=${tlStart}:d=${trDurStr}:alpha=1`);
        postChain.push(
          `eq=brightness='if(lt(t,${trEndStr}),0.22*sin(PI*(t-${tlStart})/${trDurStr}),0)':eval=frame`
        );
      } else if (tr.type === 'dip_black') {
        const dStart = hasPrevClip ? (tlStartNum + trDurSecNum * 0.5).toFixed(3) : tlStart;
        const dDur = hasPrevClip ? (trDurSecNum * 0.5).toFixed(3) : trDurStr;
        postChain.push(`fade=t=in:st=${dStart}:d=${dDur}:color=black`);
      } else if (tr.type === 'dip_white') {
        const dStart = hasPrevClip ? (tlStartNum + trDurSecNum * 0.5).toFixed(3) : tlStart;
        const dDur = hasPrevClip ? (trDurSecNum * 0.5).toFixed(3) : trDurStr;
        postChain.push(`fade=t=in:st=${dStart}:d=${dDur}:color=white`);
      } else if (tr.type === 'wipeleft') {
        postChain.push(
          `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(T,${trEndStr}),if(lte(X,W*(T-${tlStart})/${trDurStr}),alpha(X,Y),0),alpha(X,Y))'`
        );
      } else if (tr.type === 'wiperight') {
        postChain.push(
          `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(T,${trEndStr}),if(gte(X,W*(1-(T-${tlStart})/${trDurStr})),alpha(X,Y),0),alpha(X,Y))'`
        );
      } else if (tr.type === 'circleopen') {
        postChain.push(
          `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(T,${trEndStr}),if(lte(hypot(X-W/2,Y-H/2),hypot(W,H)*0.55*(T-${tlStart})/${trDurStr}),alpha(X,Y),0),alpha(X,Y))'`
        );
      }
    }
    if (clip.fadeOutMs > 30 && clip.durationMs > clip.fadeOutMs) {
      const fOutStart = ((clip.timelineStartMs + clip.durationMs - clip.fadeOutMs) / 1000).toFixed(3);
      postChain.push(`fade=t=out:st=${fOutStart}:d=${(clip.fadeOutMs / 1000).toFixed(3)}:alpha=1`);
    }

    // Clip Animations (In / Out / Combo) — 1:1 export parity with Canvas2D live preview
    const anim = clip.animation;
    const animInDur = anim?.inType && anim.inType !== 'none' ? Math.max(0.12, Math.min((clip.durationMs / 1000) * 0.6, (anim.inDurMs ?? 450) / 1000)) : 0;
    const animOutDur = anim?.outType && anim.outType !== 'none' ? Math.max(0.12, Math.min((clip.durationMs / 1000) * 0.6, (anim.outDurMs ?? 450) / 1000)) : 0;
    const animOutStartNum = Math.max(tlStartNum, (clip.timelineStartMs + clip.durationMs) / 1000 - animOutDur);
    if (anim?.inType && anim.inType !== 'none' && animInDur > 0.05) {
      if (anim.inType === 'pop_in' || anim.inType === 'slide_up' || anim.inType === 'slide_down' || anim.inType === 'spin_in') {
        postChain.push(`fade=t=in:st=${tlStart}:d=${(animInDur * 0.55).toFixed(3)}:alpha=1`);
      } else if (anim.inType === 'focus_pull') {
        const endIn = (tlStartNum + animInDur).toFixed(3);
        postChain.push(`fade=t=in:st=${tlStart}:d=${(animInDur * 0.6).toFixed(3)}:alpha=1`);
        postChain.push(`gblur=sigma=8:enable='between(t,${tlStart},${endIn})'`);
      }
      if (anim.inType === 'spin_in') {
        const endIn = (tlStartNum + animInDur).toFixed(3);
        postChain.push(
          `rotate='if(lt(t,${endIn}),-0.48*(1-(t-${tlStart})/${animInDur.toFixed(3)}),0)':c=none:ow=rotw(0):oh=roth(0)`
        );
      }
    }
    if (anim?.outType && anim.outType !== 'none' && animOutDur > 0.05) {
      postChain.push(`fade=t=out:st=${animOutStartNum.toFixed(3)}:d=${animOutDur.toFixed(3)}:alpha=1`);
      if (anim.outType === 'blur_out') {
        postChain.push(`gblur=sigma=9:enable='gte(t,${animOutStartNum.toFixed(3)})'`);
      }
    }
    if (anim?.comboType && anim.comboType !== 'none') {
      const k = Math.max(0.15, Math.min(1, anim.comboIntensity ?? 0.65));
      if (anim.comboType === 'pendulum') {
        const amp = (0.095 * k).toFixed(4);
        postChain.push(`rotate='${amp}*sin((t-${tlStart})*2.4)':c=none:ow=rotw(0):oh=roth(0)`);
      } else if (anim.comboType === 'handheld') {
        const amp = (0.024 * k).toFixed(4);
        postChain.push(`rotate='${amp}*sin((t-${tlStart})*1.1)':c=none:ow=rotw(0):oh=roth(0)`);
      } else if (anim.comboType === 'ken_burns_in' || anim.comboType === 'ken_burns_out') {
        const durSec = Math.max(0.1, clip.durationMs / 1000).toFixed(3);
        const zAmt = (0.2 * k).toFixed(3);
        const zExpr =
          anim.comboType === 'ken_burns_in'
            ? `1+${zAmt}*min(1,max(0,(t-${tlStart})/${durSec}))`
            : `1+${zAmt}*(1-min(1,max(0,(t-${tlStart})/${durSec})))`;
        postChain.push(
          `scale=w='max(2,trunc(iw*(${zExpr})/2)*2)':h='max(2,trunc(ih*(${zExpr})/2)*2)':eval=frame`
        );
      }
    }

    const clipLabel = `vc${idx}`;
    const needPartialLut = hasCubeLut && lutIntensity > 0.02 && lutIntensity < 0.95;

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
        `[${lutSrcA}][${lutOut}]blend=all_expr='A*${(1 - lutIntensity).toFixed(3)}+B*${lutIntensity.toFixed(3)}',format=rgba[${lutMix}]`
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
      filterParts.push(
        `[${gradInputIdx}:v]scale=${gradW}:${gradH}:flags=bilinear,format=rgba[${gradLabel}]`
      );
      if (postChain.length > 0) {
        filterParts.push(
          `[${preLabel}][${gradLabel}]overlay=0:0:eof_action=repeat:format=auto,${postChain.join(',')}[${clipLabel}]`
        );
      } else {
        filterParts.push(
          `[${preLabel}][${gradLabel}]overlay=0:0:eof_action=repeat:format=auto[${clipLabel}]`
        );
      }
    } else if (needPartialLut) {
      if (postChain.length > 0) {
        filterParts.push(`[${baseSrcLabel}]${postChain.join(',')}[${clipLabel}]`);
      } else {
        filterParts.push(`[${baseSrcLabel}]null[${clipLabel}]`);
      }
    } else {
      const fullChain = [...preChain, ...postChain];
      filterParts.push(`[${inputIdx}:v]${fullChain.join(',')}[${clipLabel}]`);
    }

    const xKfExpr =
      clip.keyframes?.x && clip.keyframes.x.length > 0
        ? buildFfmpegKeyframeExpr(clip.keyframes.x, tlStartNum, clip.transform.x, (v) => v * (outW / 2))
        : null;
    const yKfExpr =
      clip.keyframes?.y && clip.keyframes.y.length > 0
        ? buildFfmpegKeyframeExpr(clip.keyframes.y, tlStartNum, clip.transform.y, (v) => v * (outH / 2))
        : null;
    let slideTerm = '';
    if (tr && trDurSecNum > 0.03 && (tr.type === 'slideleft' || tr.type === 'slideright')) {
      const trEndStr = (tlStartNum + trDurSecNum).toFixed(3);
      const sign = tr.type === 'slideleft' ? '+' : '-';
      slideTerm = `${sign}if(lt(t,${trEndStr}),W*(1-(t-${tlStart})/${trDurSecNum.toFixed(3)}),0)`;
    }
    const baseOxInner = xKfExpr
      ? `(W-w)/2+(${xKfExpr})${slideTerm}`
      : `(W-w)/2+(${Math.round(clip.transform.x * (outW / 2))})${slideTerm}`;
    const oxExpr = xKfExpr || slideTerm ? `'${baseOxInner}'` : baseOxInner;
    let animSlideYTerm = '';
    if (anim?.inType === 'slide_up' && animInDur > 0.05) {
      const endIn = (tlStartNum + animInDur).toFixed(3);
      animSlideYTerm += `+if(lt(t,${endIn}),H*0.28*(1-(t-${tlStart})/${animInDur.toFixed(3)}),0)`;
    } else if (anim?.inType === 'slide_down' && animInDur > 0.05) {
      const endIn = (tlStartNum + animInDur).toFixed(3);
      animSlideYTerm += `-if(lt(t,${endIn}),H*0.28*(1-(t-${tlStart})/${animInDur.toFixed(3)}),0)`;
    }
    if (anim?.outType === 'slide_down' && animOutDur > 0.05) {
      const stOut = animOutStartNum.toFixed(3);
      animSlideYTerm += `+if(gt(t,${stOut}),H*0.30*((t-${stOut})/${animOutDur.toFixed(3)}),0)`;
    }
    const baseOyInner = yKfExpr
      ? `(H-h)/2+(${yKfExpr})${animSlideYTerm}`
      : `(H-h)/2+(${Math.round(clip.transform.y * (outH / 2))})${animSlideYTerm}`;
    const oyExpr = yKfExpr || animSlideYTerm ? `'${baseOyInner}'` : baseOyInner;
    const nextBase = `vb${idx}`;
    const ffBlend = ffmpegBlendMode(clip.transform.blendMode);

    // Optional Blurred Video Background Fill (drawn full-canvas edge-to-edge right underneath foreground clip)
    if (clip.videoFx?.blurBg) {
      const bgSigma = Math.max(8, Math.round((clip.videoFx.blurBgStrength ?? 0.65) * 28));
      const bgSrc = `vbgsrc${idx}`;
      const fgSrc = `vfgsrc${idx}`;
      const bgProc = `vbgproc${idx}`;
      const withBg = `vwithbg${idx}`;
      filterParts.push(`[${clipLabel}]split=2[${bgSrc}][${fgSrc}]`);
      filterParts.push(
        `[${bgSrc}]scale=${outW}:${outH}:force_original_aspect_ratio=increase,crop=${outW}:${outH},gblur=sigma=${bgSigma},eq=brightness=-0.08:saturation=1.1[${bgProc}]`
      );
      filterParts.push(
        `[${currentVideoLabel}][${bgProc}]overlay=0:0:eof_action=pass:enable='between(t,${tlEnableStart},${tlEnd})'[${withBg}]`
      );
      currentVideoLabel = withBg;
      filterParts.push(
        `[${currentVideoLabel}][${fgSrc}]overlay=x=${oxExpr}:y=${oyExpr}:eof_action=pass:enable='between(t,${tlEnableStart},${tlEnd})'[${nextBase}]`
      );
    } else if (ffBlend) {
      // Composite onto an outW×outH mathematically neutral frame so blend is a no-op outside the clip bounds:
      // screen/addition/lighten -> black, multiply -> white, overlay -> neutral 50% gray
      const blkLabel = `vblk${idx}`;
      const layLabel = `vlay${idx}`;
      const baseRgbLabel = `vbrgb${idx}`;
      const blendOp = Math.max(0.02, Math.min(1, clip.transform.opacity)).toFixed(3);
      const neutralBg =
        ffBlend === 'multiply' ? 'white' : ffBlend === 'overlay' ? '0x808080' : 'black';
      filterParts.push(
        `color=c=${neutralBg}:s=${outW}x${outH}:r=${fps}:d=${totalSec.toFixed(3)},format=rgb24[${blkLabel}]`
      );
      filterParts.push(
        `[${blkLabel}][${clipLabel}]overlay=x=${oxExpr}:y=${oyExpr}:eof_action=pass:enable='between(t,${tlEnableStart},${tlEnd})',format=rgb24[${layLabel}]`
      );
      filterParts.push(`[${currentVideoLabel}]format=rgb24[${baseRgbLabel}]`);
      filterParts.push(
        `[${baseRgbLabel}][${layLabel}]blend=all_mode=${ffBlend}:all_opacity=${blendOp}:enable='between(t,${tlEnableStart},${tlEnd})'[${nextBase}]`
      );
    } else {
      filterParts.push(
        `[${currentVideoLabel}][${clipLabel}]overlay=x=${oxExpr}:y=${oyExpr}:eof_action=pass:enable='between(t,${tlEnableStart},${tlEnd})'[${nextBase}]`
      );
    }
    currentVideoLabel = nextBase;
    if (clip.videoFx) {
      currentVideoLabel = appendCreativeVideoFxFilters(
        currentVideoLabel,
        `cvfx${idx}`,
        clip.videoFx,
        `between(t,${tlEnableStart},${tlEnd})`
      );
    }
  });

  // Burn in ASS subtitles/captions if present (with optional custom fontsdir for .TTF/.OTF parity!)
  if (assPath) {
    const escapedAss = escapeFfmpegFilterPath(assPath);
    const customFontClip = textClips.find(
      (c) => c.textStyle?.fontFilePath && fs.existsSync(c.textStyle.fontFilePath)
    );
    const fontsDirOpt = customFontClip?.textStyle?.fontFilePath
      ? `:fontsdir='${escapeFfmpegFilterPath(path.dirname(customFontClip.textStyle.fontFilePath))}'`
      : '';
    filterParts.push(`[${currentVideoLabel}]ass='${escapedAss}'${fontsDirOpt},format=yuv420p[vout]`);
    currentVideoLabel = 'vout';
  } else {
    filterParts.push(`[${currentVideoLabel}]format=yuv420p[vout]`);
    currentVideoLabel = 'vout';
  }

  // Audio mixing graph
  let hasOutputAudio = false;
  if (audioInputs.length > 0) {
    const mixedLabels: string[] = [];
    audioInputs.forEach(({ clip, inputIdx }, idx) => {
      const aOutTailRaw = findOutgoingTransitionTail(clip, visualClips);
      const bladeSeamOut = Boolean(aOutTailRaw && isContinuousBladeSeam(clip, aOutTailRaw.nextClip));
      const aOutTail = bladeSeamOut ? null : aOutTailRaw;
      const aPrevClip =
        clip.transitionIn && clip.transitionIn.type !== 'none'
          ? findAdjacentPrevClip(clip, visualClips)
          : null;
      const bladeSeamIn = Boolean(aPrevClip && isContinuousBladeSeam(aPrevClip, clip));

      const aEffDurMs = clip.durationMs + (aOutTail ? aOutTail.durationMs : 0);
      const srcStart = (clip.sourceStartMs / 1000).toFixed(3);
      const srcDur = ((aEffDurMs * clip.speed) / 1000).toFixed(3);
      const delayMs = Math.max(0, Math.round(clip.timelineStartMs));
      const aChain: string[] = [
        `atrim=start=${srcStart}:duration=${srcDur}`,
        'asetpts=PTS-STARTPTS',
      ];
      if (Math.abs(clip.speed - 1) > 0.01) {
        aChain.push(buildAtempoChain(clip.speed));
      }
      // Voice Changer Presets (100% local FFmpeg pitch/EQ/echo DSP)
      const vc = clip.audioFx?.voiceChanger || 'none';
      if (vc === 'deep') {
        aChain.push('asetrate=44100*0.78', 'aresample=44100', buildAtempoChain(1 / 0.78));
      } else if (vc === 'chipmunk') {
        aChain.push('asetrate=44100*1.38', 'aresample=44100', buildAtempoChain(1 / 1.38));
      } else if (vc === 'radio') {
        aChain.push('highpass=f=380', 'lowpass=f=2800', 'acompressor=threshold=-20dB:ratio=5:attack=4:release=60:makeup=4dB');
      } else if (vc === 'robot') {
        aChain.push('aecho=0.8:0.88:18:0.55', 'equalizer=f=900:t=q:w=2.0:g=6');
      } else if (vc === 'echo_hall') {
        aChain.push('aecho=0.8:0.85:220|440:0.42|0.22');
      } else if (vc === 'lofi') {
        aChain.push('lowpass=f=2200', 'equalizer=f=120:t=q:w=1.2:g=4');
      }
      if (clip.voiceEnhance || (config.audioVoicePolish && clip.trackId === 'track-a1')) {
        aChain.push('highpass=f=80', 'afftdn=nf=-22', 'speechnorm=e=12:r=0.0002:l=1');
      } else if ((clip.audioFx?.denoiseStrength || 0) > 0.05) {
        const nf = Math.round(-45 + clip.audioFx.denoiseStrength * 28);
        aChain.push(`afftdn=nf=${nf}`);
      }
      if (clip.audioFx) {
        if (Math.abs(clip.audioFx.eqBass) > 0.3) {
          aChain.push(`equalizer=f=100:t=q:w=1.2:g=${clip.audioFx.eqBass.toFixed(1)}`);
        }
        if (Math.abs(clip.audioFx.eqMid) > 0.3) {
          aChain.push(`equalizer=f=1000:t=q:w=1.2:g=${clip.audioFx.eqMid.toFixed(1)}`);
        }
        if (Math.abs(clip.audioFx.eqTreble) > 0.3) {
          aChain.push(`equalizer=f=8000:t=q:w=1.2:g=${clip.audioFx.eqTreble.toFixed(1)}`);
        }
        if (clip.audioFx.compressor) {
          aChain.push('acompressor=threshold=-18dB:ratio=4:attack=5:release=80:makeup=3dB');
        }
        if (Math.abs(clip.audioFx.pan) > 0.03) {
          const leftGain = Math.min(1, 1 - clip.audioFx.pan).toFixed(2);
          const rightGain = Math.min(1, 1 + clip.audioFx.pan).toFixed(2);
          aChain.push(`pan=stereo|c0=${leftGain}*c0|c1=${rightGain}*c1`);
        }
      }
      if (clip.fadeInMs > 30) {
        aChain.push(`afade=t=in:st=0:d=${(clip.fadeInMs / 1000).toFixed(3)}`);
      }
      if (!bladeSeamIn && clip.transitionIn && clip.transitionIn.type !== 'none' && clip.transitionIn.durationMs > 30) {
        const atrDur = (Math.min(clip.durationMs * 0.85, clip.transitionIn.durationMs) / 1000).toFixed(3);
        aChain.push(`afade=t=in:st=0:d=${atrDur}:curve=hsin`);
      }
      if (aOutTail && aOutTail.durationMs > 30) {
        const aCutStart = (clip.durationMs / 1000).toFixed(3);
        const aTailDur = (aOutTail.durationMs / 1000).toFixed(3);
        aChain.push(`afade=t=out:st=${aCutStart}:d=${aTailDur}:curve=hsin`);
      }
      if (clip.fadeOutMs > 30 && clip.durationMs > clip.fadeOutMs) {
        const outStart = ((clip.durationMs - clip.fadeOutMs) / 1000).toFixed(3);
        aChain.push(`afade=t=out:st=${outStart}:d=${(clip.fadeOutMs / 1000).toFixed(3)}`);
      }
      const duckScale = config.audioDuckMusic && clip.trackId === 'track-a2' ? 0.42 : 1;
      const volKfExpr =
        clip.keyframes?.volume && clip.keyframes.volume.length > 1
          ? buildFfmpegKeyframeExpr(clip.keyframes.volume, 0, clip.volume, (v) => Math.max(0, v * duckScale))
          : null;
      if (volKfExpr) {
        aChain.push(`volume='${volKfExpr}':eval=frame`);
      } else {
        const vol = clip.volume * duckScale;
        aChain.push(`volume=${vol.toFixed(3)}`);
      }
      aChain.push('aresample=44100');
      if (delayMs > 0) {
        aChain.push(`adelay=${delayMs}|${delayMs}`);
      }
      const label = `ac${idx}`;
      filterParts.push(`[${inputIdx}:a]${aChain.join(',')}[${label}]`);
      mixedLabels.push(`[${label}]`);
    });

    if (mixedLabels.length === 1) {
      filterParts.push(`${mixedLabels[0]}apad=whole_dur=${totalSec.toFixed(3)}[aout]`);
    } else {
      filterParts.push(
        `${mixedLabels.join('')}amix=inputs=${mixedLabels.length}:duration=longest:normalize=0,alimiter=limit=0.95[aout]`
      );
    }
    hasOutputAudio = true;
  }

  args.push('-filter_complex', filterParts.join(';'));
  args.push('-map', `[${currentVideoLabel}]`);
  if (hasOutputAudio) {
    args.push('-map', '[aout]', '-c:a', 'aac', '-b:a', '192k', '-ar', '44100');
  } else {
    args.push('-an');
  }

  fs.mkdirSync(path.dirname(config.outputPath), { recursive: true });

  const buildEncoderArgs = (nvenc: boolean): string[] => {
    if (nvenc) {
      const cq = config.quality === 'high' ? '17' : config.quality === 'fast' ? '24' : '20';
      const preset = config.quality === 'high' ? 'p6' : config.quality === 'fast' ? 'p3' : 'p4';
      return ['-c:v', 'h264_nvenc', '-preset', preset, '-rc', 'vbr', '-cq', cq, '-b:v', '0'];
    }
    const crf = config.quality === 'high' ? '16' : config.quality === 'fast' ? '23' : '19';
    const preset = config.quality === 'high' ? 'slow' : config.quality === 'fast' ? 'ultrafast' : 'veryfast';
    return ['-c:v', 'libx264', '-preset', preset, '-crf', crf];
  };

  const rangeStartSec =
    config.useInOutRange && project.inPointMs !== null ? Math.max(0, project.inPointMs / 1000) : 0;
  const rangeEndSec =
    config.useInOutRange && project.outPointMs !== null && project.outPointMs > (project.inPointMs ?? 0)
      ? Math.min(totalSec, project.outPointMs / 1000)
      : totalSec;
  const exportDurSec = Math.max(0.2, rangeEndSec - rangeStartSec);

  const hasAiPostPass = Boolean(config.aiEnhance && config.aiEnhance !== 'none');
  const intermediatePath = hasAiPostPass
    ? path.join(os.tmpdir(), `shutdacut-pre-ai-${Date.now()}.mp4`)
    : config.outputPath;

  const runSpawn = (nvenc: boolean): Promise<{ ok: boolean; error?: string }> =>
    new Promise((resolve) => {
      const finalArgs = [
        ...args,
        ...buildEncoderArgs(nvenc),
        ...(rangeStartSec > 0.01 ? ['-ss', rangeStartSec.toFixed(3)] : []),
        '-t',
        exportDurSec.toFixed(3),
        '-movflags',
        '+faststart',
        intermediatePath,
      ];
      const proc = spawn(ffmpeg, finalArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
      activeExportProc = proc;
      let stderrTail = '';

      proc.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString();
        stderrTail = (stderrTail + text).slice(-2500);
        const timeMatch = text.match(/time=(\d+):(\d+):(\d+\.\d+)/);
        const speedMatch = text.match(/speed=\s*([\d.]+x)/);
        if (timeMatch) {
          const sec = Number(timeMatch[1]) * 3600 + Number(timeMatch[2]) * 60 + Number(timeMatch[3]);
          const rawPct = Math.min(99, Math.max(5, Math.round((sec / exportDurSec) * 100)));
          const pct = hasAiPostPass ? Math.min(48, Math.round(rawPct * 0.48)) : rawPct;
          onProgress({
            stage: 'encoding',
            percent: pct,
            speed: speedMatch?.[1],
            message: `${hasAiPostPass ? 'Stage 1/2 Rendering' : 'Encoding'} ${rawPct}%${speedMatch ? ` (${speedMatch[1]})` : ''}…`,
          });
        }
      });

      proc.on('error', (err) => {
        activeExportProc = null;
        resolve({ ok: false, error: err.message });
      });

      proc.on('close', (code) => {
        activeExportProc = null;
        if (exportCancelled) {
          fs.rmSync(intermediatePath, { force: true });
          resolve({ ok: false, error: 'Export cancelled' });
          return;
        }
        if (code === 0) {
          resolve({ ok: true });
        } else {
          const errMsg =
            stderrTail.trim().split('\n').slice(-4).join(' | ') || `FFmpeg exited with code ${code}`;
          resolve({ ok: false, error: errMsg });
        }
      });
    });

  let attempt = await runSpawn(useNvenc);
  // Auto-fallback to libx264 if NVENC fails at runtime in 'auto' mode
  if (!attempt.ok && !exportCancelled && useNvenc && config.encoder === 'auto') {
    onProgress({
      stage: 'preparing',
      percent: 6,
      message: 'NVENC busy — falling back to libx264 CPU encoder…',
    });
    attempt = await runSpawn(false);
  }

  if (assPath) fs.rmSync(assPath, { force: true });
  for (const tmpGrad of tempGradientFiles) fs.rmSync(tmpGrad, { force: true });

  if (exportCancelled) {
    if (hasAiPostPass) fs.rmSync(intermediatePath, { force: true });
    onProgress({ stage: 'cancelled', percent: 0, message: 'Export cancelled.' });
    return { ok: false, error: 'Export cancelled' };
  }

  // Optional Stage 2: Standalone NVIDIA NGX AI Post-Enhance Pass (RTX VSR / DLSS-FG / DLSS 5 NR)
  if (attempt.ok && hasAiPostPass) {
    const aiReq: AiUpscaleRequest =
      config.aiEnhance === 'vsr_4x'
        ? { filePath: intermediatePath, outputPath: config.outputPath, task: 'ngx_vsr', vsrScale: 4, vsrQuality: 4 }
        : config.aiEnhance === 'dlssg_60'
          ? { filePath: intermediatePath, outputPath: config.outputPath, task: 'dlssg', targetFps: 60 }
          : config.aiEnhance === 'dlssg_120'
            ? { filePath: intermediatePath, outputPath: config.outputPath, task: 'dlssg', targetFps: 120 }
            : config.aiEnhance === 'dlssg_240'
              ? { filePath: intermediatePath, outputPath: config.outputPath, task: 'dlssg', targetFps: 240 }
          : config.aiEnhance === 'dlss5_natural'
            ? { filePath: intermediatePath, outputPath: config.outputPath, task: 'nr', nrStyle: 'Natural', nrIntensity: 0.65 }
            : config.aiEnhance === 'dlss5_cinematic'
              ? { filePath: intermediatePath, outputPath: config.outputPath, task: 'nr', nrStyle: 'Cinematic', nrIntensity: 0.7 }
              : { filePath: intermediatePath, outputPath: config.outputPath, task: 'ngx_vsr', vsrScale: 2, vsrQuality: 4 };

    const aiRes = await runAiUpscale(
      aiReq,
      (ev) => {
        if (ev.stage === 'processing' || ev.stage === 'preparing' || ev.stage === 'muxing') {
          const mapped = Math.min(99, 50 + Math.round((ev.percent / 100) * 49));
          onProgress({
            stage: 'encoding',
            percent: mapped,
            message: `Stage 2/2 ${ev.message}`,
          });
        }
      },
      true
    );
    fs.rmSync(intermediatePath, { force: true });

    if (exportCancelled) {
      onProgress({ stage: 'cancelled', percent: 0, message: 'Export cancelled.' });
      return { ok: false, error: 'Export cancelled' };
    }
    if (!aiRes.ok) {
      onProgress({
        stage: 'error',
        percent: 0,
        message: 'AI Enhance post-pass failed',
        error: aiRes.error,
      });
      return { ok: false, error: aiRes.error };
    }
    onProgress({
      stage: 'done',
      percent: 100,
      message: `Export + ${aiRes.tag || 'AI Enhance'} complete!`,
      outputPath: aiRes.outputPath || config.outputPath,
    });
    return { ok: true, outputPath: aiRes.outputPath || config.outputPath };
  }

  if (attempt.ok) {
    onProgress({
      stage: 'done',
      percent: 100,
      message: 'Export complete!',
      outputPath: config.outputPath,
    });
    return { ok: true, outputPath: config.outputPath };
  }
  onProgress({
    stage: 'error',
    percent: 0,
    message: 'Export failed',
    error: attempt.error,
  });
  return { ok: false, error: attempt.error };
}
