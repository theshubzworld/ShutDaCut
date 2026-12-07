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
  ClipMask,
  ExportConfig,
  ExportProgressEvent,
  GradientOverlayId,
  MediaAsset,
  ProjectPayload,
  TimelineClip,
} from '../shared/types';
import { detectCapabilities, resolveFfmpegPath } from './mediaProbe';
import { cancelActiveUpscale, runAiUpscale } from './upscaler';

const activeExportProcs = new Set<ChildProcess>();
let exportCancelled = false;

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
      let cursorMs = windowStartMs + clippedStartMs;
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
      const tagStr = `{${fnTag}\\an5\\pos(${pxX},${pxY})\\fs${fontSize}\\b${st.bold ? 1 : 0}\\1c${accentCol}\\2c${baseCol}\\3c${outlineCol}${borderTag}}`;
      lines.push(`Dialogue: 0,${start},${end},Default,,0,0,0,,${tagStr}${parts.join('')}`);
    } else {
      const rawText = st.uppercase ? st.text.toUpperCase() : st.text;
      const text = escapeAssText(rawText);
      const tagStr = `{${fnTag}\\an5\\pos(${pxX},${pxY})\\fs${fontSize}\\b${st.bold ? 1 : 0}\\c${baseCol}\\3c${outlineCol}${borderTag}}`;
      lines.push(`Dialogue: 0,${start},${end},Default,,0,0,0,,${tagStr}${text}`);
    }
  }

  const assPath = path.join(tempDir, `sub-${tag}.ass`);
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

function isNvencRuntimeError(stderr: string): boolean {
  return /nvenc|cuda|OpenEncodeSession|InitializeEncoder|No capable devices|incompatible client key|Cannot load nvcuda|nvEnc|out of memory.*cuda/i.test(
    stderr
  );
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
 * Eliminates FFmpeg multi-clip RAM exhaustion ("Cannot allocate memory") on long timelines.
 */
function planExportChunks(
  rangeStartSec: number,
  rangeEndSec: number,
  fps: number,
  visualClips: TimelineClip[]
): ExportChunkSpec[] {
  const totalStartFrame = Math.max(0, Math.round(rangeStartSec * fps));
  const totalEndFrame = Math.max(totalStartFrame + 1, Math.round(rangeEndSec * fps));
  const totalFrames = totalEndFrame - totalStartFrame;
  const totalDurSec = totalFrames / fps;

  // Use single chunk only for short timelines with few clips; chunk everything else!
  const clipsInRange = visualClips.filter((c) => {
    const endSec = (c.timelineStartMs + c.durationMs) / 1000;
    const startSec = c.timelineStartMs / 1000;
    return startSec < rangeEndSec && endSec > rangeStartSec;
  });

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

function buildEncoderArgs(nvenc: boolean, quality: ExportConfig['quality']): string[] {
  if (nvenc) {
    // Tuned RTX NVENC presets: p5 is ~40% faster than p6 with visually identical Master fidelity
    const cq = quality === 'high' ? '18' : quality === 'fast' ? '24' : '20';
    const preset = quality === 'high' ? 'p5' : quality === 'fast' ? 'p2' : 'p4';
    return [
      '-c:v',
      'h264_nvenc',
      '-preset',
      preset,
      '-profile:v',
      'high',
      '-rc',
      'vbr',
      '-cq',
      cq,
      '-b:v',
      '0',
      '-pix_fmt',
      'yuv420p',
    ];
  }
  // Tuned libx264 presets: medium instead of slow for Master (3x faster, virtually identical)
  const crf = quality === 'high' ? '17' : quality === 'fast' ? '23' : '19';
  const preset = quality === 'high' ? 'medium' : quality === 'fast' ? 'ultrafast' : 'veryfast';
  return ['-c:v', 'libx264', '-preset', preset, '-profile:v', 'high', '-crf', crf, '-pix_fmt', 'yuv420p'];
}

function spawnFfmpegProcess(
  ffmpeg: string,
  args: string[],
  onStderr?: (chunk: string) => void
): Promise<{ ok: boolean; stderrTail: string; error?: string }> {
  return new Promise((resolve) => {
    const proc = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    activeExportProcs.add(proc);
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

export async function runProjectExport(
  project: ProjectPayload,
  config: ExportConfig,
  onProgress: (ev: ExportProgressEvent) => void
): Promise<{ ok: boolean; outputPath?: string; error?: string }> {
  exportCancelled = false;
  const ffmpeg = resolveFfmpegPath();
  const caps = await detectCapabilities();
  let useNvenc =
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
  const titleOverlayPaths = config.titleOverlayPaths || {};
  const textClips = activeClips.filter((c) => c.kind === 'text');
  const assTextClips = textClips.filter((c) => !(c.id in titleOverlayPaths));
  const overlayTitleClips = textClips.filter((c) => Boolean(titleOverlayPaths[c.id] && fs.existsSync(titleOverlayPaths[c.id])));

  // Audio-producing clips (honors Track Solo + Mute)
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

  const chunks = planExportChunks(rangeStartSec, rangeEndSec, fps, visualClips);
  const bgHex = (project.bgColor || '#09090D').replace('#', '0x');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shutdacut-exp-'));
  const hasAiPostPass = Boolean(config.aiEnhance && config.aiEnhance !== 'none');
  const intermediatePath = hasAiPostPass
    ? path.join(tempDir, 'pre-ai-master.mp4')
    : config.outputPath;

  fs.mkdirSync(path.dirname(config.outputPath), { recursive: true });

  const renderVideoChunk = async (
    chunk: ExportChunkSpec,
    chunkOutPath: string,
    tryNvenc: boolean,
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

    const args: string[] = [
      '-y',
      '-hide_banner',
      '-loglevel',
      'warning',
      '-stats',
      '-f',
      'lavfi',
      '-i',
      `color=c=${bgHex}:s=${outW}x${outH}:r=${fps}:d=${chunkDurSec.toFixed(4)}`,
    ];

    const chunkInputs: Array<{
      entry: (typeof chunkVisualEntries)[number];
      inputIdx: number;
      gradInputIdx?: number;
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
          }
          if (!hasSpeedCurve) {
            // Fast demux-level pre-input seek (-ss / -t BEFORE -i): avoids decoding unused footage!
            const clipElapsedBeforeVisSec = Math.max(0, chunkStartSec + visStartSec - clip.timelineStartMs / 1000);
            exactSrcStartSec = clip.sourceStartMs / 1000 + clipElapsedBeforeVisSec * clip.speed;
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

      let maskInputIdx: number | undefined;
      if (clip.mask && clip.mask.shape !== 'none') {
        const pgm = buildMaskPgmFile(clip.mask, outW, outH, tempDir, `c${chunk.index}-i${i}`);
        if (pgm) {
          args.push('-loop', '1', '-t', (chunkDurSec + 0.2).toFixed(3), '-i', pgm);
          maskInputIdx = nextInputIdx++;
        }
      }

      chunkInputs.push({ entry, inputIdx: vidIdx, gradInputIdx, maskInputIdx, fastSeekUsed, exactSrcStartSec, neededSrcDurSec });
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
      const totalShift = Math.max(rgbSplit, vhsRetro * 0.38);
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

    chunkInputs.forEach(({ entry, inputIdx, gradInputIdx, maskInputIdx, neededSrcDurSec }, idx) => {
      const { clip, asset, outTail, hasPrevClip, visStartSec, visEndSec } = entry;
      const localTlStartNum = clip.timelineStartMs / 1000 - chunkStartSec;
      const localTlStart = localTlStartNum.toFixed(4);
      const localTlEndNum = (clip.timelineStartMs + clip.durationMs) / 1000 - chunkStartSec;
      const visStartStr = visStartSec.toFixed(4);
      const visEndStr = visEndSec.toFixed(4);
      const coversWholeChunk = visStartSec <= 0.002 && visEndSec >= chunkDurSec - 0.002;

      // ── Adjustment Layer (with Zero-Copy In-Place Fast Path!) ───────────────
      if (clip.kind === 'adjustment') {
        const colorFilters = buildColorFilters(clip.color);
        const hasCubeLut = Boolean(clip.color.enabled && clip.color.lutPath && fs.existsSync(clip.color.lutPath));
        const lutIntensity = Math.max(0, Math.min(1, clip.color.intensity ?? 1));
        const hasActiveFadeIn = clip.fadeInMs > 30 && localTlStartNum + clip.fadeInMs / 1000 > 0;
        const foDur = Math.min(clip.durationMs / 2, clip.fadeOutMs) / 1000;
        const foSt = Math.max(localTlStartNum, localTlEndNum - foDur);
        const hasActiveFadeOut = clip.fadeOutMs > 30 && foSt < chunkDurSec;

        const canApplyInPlace =
          coversWholeChunk &&
          clip.transform.opacity >= 0.99 &&
          !hasActiveFadeIn &&
          !hasActiveFadeOut &&
          gradInputIdx === undefined &&
          maskInputIdx === undefined;

        if (canApplyInPlace) {
          // ZERO split=2, ZERO rgba, ZERO overlay! ~2.2x faster for full-chunk Adjustment Layers!
          let adjCur = currentVideoLabel;
          if (colorFilters.length > 0) {
            const cOut = `adjcol${idx}`;
            filterParts.push(`[${adjCur}]${colorFilters.join(',')}[${cOut}]`);
            adjCur = cOut;
          }
          if (hasCubeLut && lutIntensity > 0.02) {
            const escapedLut = escapeFfmpegFilterPath(clip.color.lutPath!);
            if (lutIntensity >= 0.95) {
              const lOut = `adjlut${idx}`;
              filterParts.push(`[${adjCur}]format=gbrp,lut3d=file='${escapedLut}':interp=trilinear,format=yuv420p[${lOut}]`);
              adjCur = lOut;
            } else {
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
          adjCur = appendCreativeVideoFxFilters(adjCur, `adjfx${idx}`, clip.videoFx);
          currentVideoLabel = adjCur;
          return;
        }

        // Partial chunk overlap or fade/opacity < 100%: alpha composite path (still tiny because chunk is ~16s!)
        const origLbl = `adjorig${idx}`;
        const workLbl = `adjwrk${idx}`;
        const nextBase = `vb${idx}`;
        filterParts.push(`[${currentVideoLabel}]split=2[${origLbl}][${workLbl}]`);
        let adjCur = workLbl;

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
            filterParts.push(
              `[${la}][${lc}]blend=all_expr='A*(1-${lutIntensity.toFixed(3)})+B*${lutIntensity.toFixed(3)}'[${lOut}]`
            );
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
          const mScaled = `adjmsk${idx}`;
          const mMerged = `adjmrg${idx}`;
          filterParts.push(`[${maskInputIdx}:v]scale=${outW}:${outH}:flags=bilinear,format=gray[${mScaled}]`);
          filterParts.push(`[${finAdj}][${mScaled}]alphamerge[${mMerged}]`);
          adjOverlaySrc = mMerged;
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
          ? `scale=${Math.max(2, Math.round((outW * maxScale) / 2) * 2)}:${Math.max(2, Math.round((outH * maxScale) / 2) * 2)}:force_original_aspect_ratio=increase,crop=${Math.max(2, Math.round((outW * maxScale) / 2) * 2)}:${Math.max(2, Math.round((outH * maxScale) / 2) * 2)},scale=w='max(2,trunc(${outW}*(${buildFfmpegKeyframeExpr(clip.keyframes?.scale, localTlStartNum, clip.transform.scale)})/2)*2)':h='max(2,trunc(${outH}*(${buildFfmpegKeyframeExpr(clip.keyframes?.scale, localTlStartNum, clip.transform.scale)})/2)*2)':eval=frame`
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
            localTlStartNum
          );
          preChain.push(`setpts='${curveSetpts}'`);
        } else {
          preChain.push(`setpts=(PTS-STARTPTS)/${clip.speed.toFixed(4)}+${visStartStr}/TB`);
        }
        if (clip.smoothSlowMo && (clip.speed < 0.98 || hasSpeedCurve)) {
          preChain.push(`minterpolate=fps=${fps}:mi_mode=mci:mc_mode=aobmc:vsbmc=1`);
        } else {
          preChain.push(`fps=${fps}`);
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
      const skipNoopScale =
        !hasScaleKf &&
        clip.transform.fit === 'cover' &&
        ct + cb + cl + cr <= 0.005 &&
        Boolean(asset && asset.width === targetW && asset.height === targetH);
      if (!skipNoopScale) {
        preChain.push(scaleExpr);
      }

      const colorFilters = buildColorFilters(clip.color);
      for (const cf of colorFilters) preChain.push(cf);
      const hasCubeLut = Boolean(clip.color.enabled && clip.color.lutPath && fs.existsSync(clip.color.lutPath));
      const lutIntensity = Math.max(0, Math.min(1, clip.color.intensity ?? 1));
      if (hasCubeLut && lutIntensity >= 0.95) {
        const escapedLut = escapeFfmpegFilterPath(clip.color.lutPath!);
        preChain.push('format=gbrp', `lut3d=file='${escapedLut}':interp=trilinear`);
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
        clip.keyframes?.opacity && clip.keyframes.opacity.length > 1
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
              tr.type === 'additive_dissolve' ||
              tr.type === 'wipeleft' ||
              tr.type === 'wiperight' ||
              tr.type === 'circleopen')
        );
      const needsAlphaOutTail = outTailActiveInChunk && outTail?.type === 'additive_dissolve';

      const needsAlpha =
        sourceMayHaveAlpha ||
        Boolean(clip.chromaKey?.enabled) ||
        maskInputIdx !== undefined ||
        Boolean(rotKfExpr) ||
        Math.abs(clip.transform.rotation) > 0.1 ||
        Boolean(opKfExpr) ||
        clip.transform.opacity < 0.99 ||
        hasActiveFadeIn ||
        hasActiveFadeOut ||
        needsAlphaTr ||
        needsAlphaOutTail ||
        animInActive ||
        animOutActive ||
        anim?.comboType === 'pendulum' ||
        anim?.comboType === 'handheld' ||
        gradInputIdx !== undefined;

      if (needsAlpha) {
        preChain.push('format=rgba');
      } else {
        preChain.push('format=yuv420p');
      }

      // Chroma Key (Green/Blue Screen + Spill Suppression) & Luma Key (Remove Black/White BG)
      if (clip.chromaKey?.enabled) {
        const ck = clip.chromaKey;
        const sim = Math.max(0.02, Math.min(0.8, ck.similarity ?? 0.28)).toFixed(3);
        const blend = Math.max(0.01, Math.min(0.6, ck.smoothness ?? 0.12)).toFixed(3);
        if (ck.mode === 'luma_dark') {
          preChain.push(`colorkey=color=0x000000:similarity=${sim}:blend=${blend}`);
        } else if (ck.mode === 'luma_light') {
          preChain.push(`colorkey=color=0xFFFFFF:similarity=${sim}:blend=${blend}`);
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

      const postChain: string[] = [];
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
        postChain.push(`fade=t=in:st=${localTlStart}:d=${(clip.fadeInMs / 1000).toFixed(3)}:alpha=1`);
      }
      if (outTailActiveInChunk && outTail && outTailSecNum > 0.03) {
        const cutStr = localCutSecNum.toFixed(4);
        const halfStr = (outTailSecNum * 0.5).toFixed(4);
        if (outTail.type === 'dip_black') {
          postChain.push(`fade=t=out:st=${cutStr}:d=${halfStr}:color=black`);
        } else if (outTail.type === 'dip_white') {
          postChain.push(`fade=t=out:st=${cutStr}:d=${halfStr}:color=white`);
        } else if (outTail.type === 'additive_dissolve') {
          postChain.push(`fade=t=out:st=${cutStr}:d=${outTailSecNum.toFixed(4)}:alpha=1`);
        }
      }
      if (trActiveInChunk && tr && trDurSecNum > 0.03) {
        const trDurStr = trDurSecNum.toFixed(4);
        const trEndStr = (localTlStartNum + trDurSecNum).toFixed(4);
        if (tr.type === 'fade' || tr.type === 'dissolve' || tr.type === 'film_dissolve' || tr.type === 'zoomin') {
          postChain.push(`fade=t=in:st=${localTlStart}:d=${trDurStr}:alpha=1`);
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
        }
      }
      if (hasActiveFadeOut) {
        postChain.push(`fade=t=out:st=${localFadeOutStart.toFixed(4)}:d=${(clip.fadeOutMs / 1000).toFixed(3)}:alpha=1`);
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
        }
      }
      if (anim?.comboType && anim.comboType !== 'none') {
        const k = Math.max(0.15, Math.min(1, anim.comboIntensity ?? 0.65));
        if (anim.comboType === 'pendulum') {
          const amp = (0.095 * k).toFixed(4);
          postChain.push(`rotate='${amp}*sin((t-${localTlStart})*2.4)':c=none:ow=rotw(0):oh=roth(0)`);
        } else if (anim.comboType === 'handheld') {
          const amp = (0.024 * k).toFixed(4);
          postChain.push(`rotate='${amp}*sin((t-${localTlStart})*1.1)':c=none:ow=rotw(0):oh=roth(0)`);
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
            `[${preLabel}][${gradLabel}]overlay=0:0:eof_action=repeat:format=auto,${postChain.join(',')}[${clipLabel}]`
          );
        } else {
          filterParts.push(`[${preLabel}][${gradLabel}]overlay=0:0:eof_action=repeat:format=auto[${clipLabel}]`);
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
          ? buildFfmpegKeyframeExpr(clip.keyframes.x, localTlStartNum, clip.transform.x, (v) => v * (outW / 2))
          : null;
      const yKfExpr =
        clip.keyframes?.y && clip.keyframes.y.length > 0
          ? buildFfmpegKeyframeExpr(clip.keyframes.y, localTlStartNum, clip.transform.y, (v) => v * (outH / 2))
          : null;

      let slideTerm = '';
      if (trActiveInChunk && tr && trDurSecNum > 0.03 && (tr.type === 'slideleft' || tr.type === 'slideright')) {
        const trEndStr = (localTlStartNum + trDurSecNum).toFixed(4);
        const sign = tr.type === 'slideleft' ? '+' : '-';
        slideTerm = `${sign}if(lt(t,${trEndStr}),W*(1-(t-${localTlStart})/${trDurSecNum.toFixed(4)}),0)`;
      }
      const baseOxInner = xKfExpr
        ? `(W-w)/2+(${xKfExpr})${slideTerm}`
        : `(W-w)/2+(${Math.round(clip.transform.x * (outW / 2))})${slideTerm}`;
      const oxExpr = xKfExpr || slideTerm ? `'${baseOxInner}'` : baseOxInner;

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
        ? `(H-h)/2+(${yKfExpr})${animSlideYTerm}`
        : `(H-h)/2+(${Math.round(clip.transform.y * (outH / 2))})${animSlideYTerm}`;
      const oyExpr = yKfExpr || animSlideYTerm ? `'${baseOyInner}'` : baseOyInner;

      const nextBase = `vb${idx}`;
      const ffBlend = ffmpegBlendMode(clip.transform.blendMode);
      const isFullscreenExact =
        clip.transform.fit === 'cover' &&
        !hasScaleKf &&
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
        anim?.comboType !== 'ken_burns_in' &&
        anim?.comboType !== 'ken_burns_out';

      const enClause = coversWholeChunk ? '' : `:enable='between(t,${visStartStr},${visEndStr})'`;

      // Apply feathered PGM mask to Video/Image clip (placed in canvas coordinates before compositing!)
      let finalClipLabel = clipLabel;
      let blurBgClipSrc = clipLabel;
      if (maskInputIdx !== undefined) {
        const mCanvas = `vmcan${idx}`;
        const mLay = `vmlay${idx}`;
        const mScaled = `vmsc${idx}`;
        const mOut = `vmout${idx}`;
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
        filterParts.push(`[${maskInputIdx}:v]scale=${outW}:${outH}:flags=bilinear,format=gray[${mScaled}]`);
        filterParts.push(`[${mLay}][${mScaled}]alphamerge[${mOut}]`);
        finalClipLabel = mOut;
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
        const blendOp = Math.max(0.02, Math.min(1, clip.transform.opacity)).toFixed(3);
        const baseRgbLabel = `vbrgb${idx}`;
        const blkLabel = `vblk${idx}`;
        const layLabel = `vlay${idx}`;
        const neutralBg = ffBlend === 'multiply' ? 'white' : ffBlend === 'overlay' ? '0x808080' : 'black';
        filterParts.push(
          `color=c=${neutralBg}:s=${outW}x${outH}:r=${fps}:d=${chunkDurSec.toFixed(4)},format=rgb24[${blkLabel}]`
        );
        filterParts.push(
          `[${blkLabel}][${finalClipLabel}]overlay=0:0:eof_action=pass:format=auto${enClause},format=rgb24[${layLabel}]`
        );
        filterParts.push(`[${currentVideoLabel}]format=rgb24[${baseRgbLabel}]`);
        filterParts.push(
          `[${baseRgbLabel}][${layLabel}]blend=all_mode=${ffBlend}:all_opacity=${blendOp}${enClause},format=yuv420p[${nextBase}]`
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
          const neutralBg = ffBlend === 'multiply' ? 'white' : ffBlend === 'overlay' ? '0x808080' : 'black';
          filterParts.push(
            `color=c=${neutralBg}:s=${outW}x${outH}:r=${fps}:d=${chunkDurSec.toFixed(4)},format=rgb24[${blkLabel}]`
          );
          filterParts.push(
            `[${blkLabel}][${clipLabel}]overlay=x=${oxExpr}:y=${oyExpr}:eof_action=pass${enClause},format=rgb24[${layLabel}]`
          );
          filterParts.push(`[${currentVideoLabel}]format=rgb24[${baseRgbLabel}]`);
          filterParts.push(
            `[${baseRgbLabel}][${layLabel}]blend=all_mode=${ffBlend}:all_opacity=${blendOp}${enClause},format=yuv420p[${nextBase}]`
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

    // Burn in ASS captions overlapping this chunk
    const assPath = buildAssSubtitleFile(assTextClips, outW, outH, chunk.startMs, chunk.endMs, tempDir, `c${chunk.index}`);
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
      ...buildEncoderArgs(tryNvenc, config.quality),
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

  const renderSeamlessAudioTrack = async (audioOutPath: string): Promise<{ ok: boolean; error?: string }> => {
    const relevantAudio = audioClips.filter((c) => {
      const outTail = findOutgoingTransitionTail(c, visualClips);
      const sSec = c.timelineStartMs / 1000;
      const eSec = (c.timelineStartMs + c.durationMs + (outTail ? outTail.durationMs : 0)) / 1000;
      return sSec < rangeEndSec && eSec > rangeStartSec;
    });
    if (relevantAudio.length === 0) return { ok: true };

    const args: string[] = ['-y', '-hide_banner', '-loglevel', 'warning'];
    const filterParts: string[] = [];
    const mixedLabels: string[] = [];

    relevantAudio.forEach((clip, idx) => {
      const asset = assetMap.get(clip.assetId!)!;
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

      const effClipDurMs = clip.durationMs + (aOutTail ? aOutTail.durationMs : 0);
      const srcStartSec = clip.sourceStartMs / 1000;
      const srcDurSec = (effClipDurMs * clip.speed) / 1000;

      // Fast pre-input seek for audio clips too!
      if (srcStartSec > 0.01) {
        args.push('-ss', srcStartSec.toFixed(4));
      }
      args.push('-t', (srcDurSec + 0.35).toFixed(4), '-i', asset.filePath);

      const delayMs = Math.max(0, Math.round(clip.timelineStartMs - rangeStartSec * 1000));
      const aChain: string[] = [`atrim=duration=${srcDurSec.toFixed(4)}`, 'asetpts=PTS-STARTPTS'];

      if (Math.abs(clip.speed - 1) > 0.01) {
        aChain.push(buildAtempoChain(clip.speed));
      }

      if (clip.voiceEnhance || (config.audioVoicePolish && clip.trackId === 'track-a1')) {
        aChain.push('highpass=f=80', 'afftdn=nf=-25', 'acompressor=threshold=-18dB:ratio=3:attack=5:release=60', 'dynaudnorm=f=150:g=15');
      }
      const afx = clip.audioFx;
      if (afx) {
        if ((afx.denoiseStrength || 0) > 0.04) {
          const nf = Math.round(-16 - afx.denoiseStrength * 22);
          aChain.push(`afftdn=nf=${nf}:nt=w`);
        }
        if (Math.abs(afx.eqBass || 0) > 0.2) aChain.push(`equalizer=f=100:width_type=q:width=1.0:g=${afx.eqBass.toFixed(1)}`);
        if (Math.abs(afx.eqMid || 0) > 0.2) aChain.push(`equalizer=f=1000:width_type=q:width=1.0:g=${afx.eqMid.toFixed(1)}`);
        if (Math.abs(afx.eqTreble || 0) > 0.2) aChain.push(`equalizer=f=8000:width_type=q:width=1.0:g=${afx.eqTreble.toFixed(1)}`);
        if (afx.compressor) aChain.push('acompressor=threshold=-20dB:ratio=4:attack=8:release=80:makeup=2');
        const vc = afx.voiceChanger;
        if (vc && vc !== 'none') {
          if (vc === 'deep') aChain.push('asetrate=44100*0.74,aresample=44100,atempo=1.3514,equalizer=f=120:width_type=q:width=1.1:g=5');
          else if (vc === 'chipmunk') aChain.push('asetrate=44100*1.42,aresample=44100,atempo=0.7042');
          else if (vc === 'radio') aChain.push('highpass=f=450,lowpass=f=2800,acrusher=bits=10:mode=log:aa=1,acompressor=threshold=-22dB:ratio=6');
          else if (vc === 'robot') aChain.push("afftfilt=real='hypot(re,im)*sin(0)':imag='hypot(re,im)*cos(0)',highpass=f=180,lowpass=f=4200");
          else if (vc === 'echo_hall') aChain.push('aecho=0.8:0.85:60|135:0.42|0.28');
          else if (vc === 'lofi') aChain.push('lowpass=f=3200,highpass=f=140,aecho=0.8:0.7:45:0.18');
        }
        if (Math.abs(afx.pan || 0) > 0.03) {
          const p = Math.max(-1, Math.min(1, afx.pan));
          const lGain = Math.cos(((p + 1) * Math.PI) / 4).toFixed(3);
          const rGain = Math.sin(((p + 1) * Math.PI) / 4).toFixed(3);
          aChain.push(`pan=stereo|c0=${lGain}*c0|c1=${rGain}*c1`);
        }
      }

      if (clip.fadeInMs > 30) {
        aChain.push(`afade=t=in:st=0:d=${(clip.fadeInMs / 1000).toFixed(3)}`);
      } else if (aTrRaw) {
        const aTrDur = Math.min(clip.durationMs * 0.85, aTrRaw.durationMs) / 1000;
        aChain.push(`afade=t=in:st=0:d=${aTrDur.toFixed(3)}:curve=hsin`);
      } else if (!aPrevContinuous && clip.durationMs > 80) {
        aChain.push('afade=t=in:st=0:d=0.012');
      }

      if (aOutTail) {
        const aCutStart = (clip.durationMs / 1000).toFixed(3);
        const aTailDur = (aOutTail.durationMs / 1000).toFixed(3);
        aChain.push(`afade=t=out:st=${aCutStart}:d=${aTailDur}:curve=hsin`);
      }
      if (clip.fadeOutMs > 30 && clip.durationMs > clip.fadeOutMs) {
        const outStart = ((clip.durationMs - clip.fadeOutMs) / 1000).toFixed(3);
        aChain.push(`afade=t=out:st=${outStart}:d=${(clip.fadeOutMs / 1000).toFixed(3)}`);
      } else if (!aOutTail && !aHasNextSameChain && clip.durationMs > 80) {
        const microOut = Math.max(0, (clip.durationMs - 12) / 1000).toFixed(3);
        aChain.push(`afade=t=out:st=${microOut}:d=0.012`);
      }

      const duckScale = config.audioDuckMusic && clip.trackId === 'track-a2' ? 0.42 : 1;
      const volKfExpr =
        clip.keyframes?.volume && clip.keyframes.volume.length > 1
          ? buildFfmpegKeyframeExpr(clip.keyframes.volume, 0, clip.volume, (v) => Math.max(0, v * duckScale))
          : null;
      if (volKfExpr) {
        aChain.push(`volume='${volKfExpr}':eval=frame`);
      } else {
        aChain.push(`volume=${(clip.volume * duckScale).toFixed(3)}`);
      }

      // Trim audio clip if it started before rangeStartSec
      const preTrimSec = Math.max(0, rangeStartSec - clip.timelineStartMs / 1000);
      if (preTrimSec > 0.005) {
        aChain.push(`atrim=start=${preTrimSec.toFixed(4)}`, 'asetpts=PTS-STARTPTS');
      }

      aChain.push('aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo');
      if (delayMs > 0) {
        aChain.push(`adelay=${delayMs}:all=1`);
      }
      const label = `ac${idx}`;
      filterParts.push(`[${idx}:a]${aChain.join(',')}[${label}]`);
      mixedLabels.push(`[${label}]`);
    });

    if (mixedLabels.length === 1) {
      filterParts.push(`${mixedLabels[0]}apad=whole_dur=${exportDurSec.toFixed(4)},atrim=duration=${exportDurSec.toFixed(4)}[aout]`);
    } else {
      filterParts.push(
        `${mixedLabels.join('')}amix=inputs=${mixedLabels.length}:duration=longest:normalize=0,alimiter=limit=0.95,atrim=duration=${exportDurSec.toFixed(4)}[aout]`
      );
    }

    args.push('-filter_complex', filterParts.join(';'), '-map', '[aout]', '-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '2', audioOutPath);
    const res = await spawnFfmpegProcess(ffmpeg, args);
    return res.ok ? { ok: true } : { ok: false, error: res.error };
  };

  try {
    onProgress({
      stage: 'preparing',
      percent: 3,
      message: `Preparing ${useNvenc ? 'NVENC GPU' : 'x264 CPU'} export (${chunks.length} ${chunks.length === 1 ? 'pass' : 'chunks'})…`,
    });

    // Step 1: Render seamless single-pass audio mix (super fast, zero chunk-boundary clicks!)
    const audioPath = path.join(tempDir, 'master-audio.m4a');
    let hasAudioFile = false;
    if (audioClips.length > 0) {
      onProgress({
        stage: 'preparing',
        percent: 5,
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

    // Step 2: Render video chunks (2x parallel on multi-core + RTX GPU, auto-throttling to 1 if NVENC session caps)
    const chunkFiles = new Array<string>(chunks.length);
    const chunkProgressSec = new Array<number>(chunks.length).fill(0);
    const chunkStartWallMs = Date.now();
    let activeConcurrency = chunks.length >= 2 && os.cpus().length >= 4 ? 2 : 1;
    let nextQueueIdx = 0;
    let completedCount = 0;
    let fatalError: string | null = null;

    const emitAggregateProgress = () => {
      const doneSec = chunkProgressSec.reduce((a, b) => a + b, 0);
      const globalSec = Math.min(exportDurSec, doneSec);
      const rawPct = Math.min(96, Math.max(6, Math.round(6 + (globalSec / exportDurSec) * 89)));
      const pct = hasAiPostPass ? Math.min(48, Math.round(rawPct * 0.48)) : rawPct;
      const elapsedSec = Math.max(0.25, (Date.now() - chunkStartWallMs) / 1000);
      const effSpeed = `${(globalSec / elapsedSec).toFixed(2)}x`;
      const encTag = useNvenc ? 'NVENC GPU' : 'x264 CPU';
      const chunkLabel =
        chunks.length > 1
          ? `${encTag}${activeConcurrency > 1 ? ' ×2' : ''} · ${Math.min(chunks.length, completedCount + activeConcurrency)}/${chunks.length}`
          : encTag;
      onProgress({
        stage: 'encoding',
        percent: pct,
        speed: effSpeed,
        message: `${hasAiPostPass ? 'Stage 1/2 · ' : ''}${chunkLabel} · ${rawPct}% (${effSpeed})…`,
      });
    };

    const runChunkWithFallback = async (chunk: ExportChunkSpec): Promise<boolean> => {
      const chunkOutPath = path.join(tempDir, `chunk_${String(chunk.index).padStart(4, '0')}.mp4`);
      const onSec = (localSec: number) => {
        chunkProgressSec[chunk.index] = Math.min(chunk.durSec, Math.max(chunkProgressSec[chunk.index], localSec));
        emitAggregateProgress();
      };

      let attempt = await renderVideoChunk(chunk, chunkOutPath, useNvenc, onSec);

      // If parallel NVENC hit a session limit, throttle to 1 worker and retry NVENC before ever dropping to CPU!
      if (!attempt.ok && !exportCancelled && useNvenc && activeConcurrency > 1 && isNvencRuntimeError(attempt.stderrTail)) {
        activeConcurrency = 1;
        chunkProgressSec[chunk.index] = 0;
        attempt = await renderVideoChunk(chunk, chunkOutPath, true, onSec);
      }

      // Only fall back to CPU if single-session NVENC genuinely fails in 'auto' mode
      if (!attempt.ok && !exportCancelled && useNvenc && config.encoder === 'auto' && isNvencRuntimeError(attempt.stderrTail)) {
        useNvenc = false;
        chunkProgressSec[chunk.index] = 0;
        onProgress({
          stage: 'preparing',
          percent: Math.min(90, Math.max(6, Math.round(6 + (chunkProgressSec.reduce((a, b) => a + b, 0) / exportDurSec) * 89))),
          message: 'NVENC session unavailable — switching cleanly to x264 CPU…',
        });
        attempt = await renderVideoChunk(chunk, chunkOutPath, false, onSec);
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

    // Step 3: Lossless instant mux/concat (< 1s, zero re-encoding!)
    onProgress({
      stage: 'encoding',
      percent: hasAiPostPass ? 49 : 97,
      message: chunks.length > 1 ? 'Stitching video chunks & audio (lossless)…' : 'Finalizing MP4 container…',
    });

    const muxArgs: string[] = ['-y', '-hide_banner', '-loglevel', 'warning'];
    if (chunkFiles.length === 1) {
      muxArgs.push('-i', chunkFiles[0]);
    } else {
      const listPath = path.join(tempDir, 'chunks.txt');
      const listBody = chunkFiles.map((f) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n');
      fs.writeFileSync(listPath, listBody, 'utf8');
      muxArgs.push('-f', 'concat', '-safe', '0', '-i', listPath);
    }

    if (hasAudioFile) {
      muxArgs.push('-i', audioPath, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'copy', '-shortest');
    } else {
      muxArgs.push('-map', '0:v:0', '-c:v', 'copy', '-an');
    }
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

    // Step 4: Optional Stage 2 NVIDIA NGX AI Post-Enhance Pass
    if (hasAiPostPass) {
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
                  ? {
                      filePath: intermediatePath,
                      outputPath: config.outputPath,
                      task: 'nr',
                      nrStyle: 'Natural',
                      nrIntensity: 0.65,
                    }
                  : config.aiEnhance === 'dlss5_cinematic'
                    ? {
                        filePath: intermediatePath,
                        outputPath: config.outputPath,
                        task: 'nr',
                        nrStyle: 'Cinematic',
                        nrIntensity: 0.7,
                      }
                    : {
                        filePath: intermediatePath,
                        outputPath: config.outputPath,
                        task: 'ngx_vsr',
                        vsrScale: 2,
                        vsrQuality: 4,
                      };

      onProgress({
        stage: 'encoding',
        percent: 50,
        message: 'Stage 2/2 · Running NVIDIA RTX NGX GPU AI Enhance…',
      });

      const aiRes = await runAiUpscale(aiReq, (ev) => {
        const mapped = Math.min(99, 50 + Math.round(ev.percent * 0.49));
        onProgress({
          stage: ev.stage === 'error' ? 'error' : ev.stage === 'cancelled' ? 'cancelled' : 'encoding',
          percent: mapped,
          message: `Stage 2/2 · ${ev.message}`,
          error: ev.error,
        });
      });

      if (aiRes.ok) {
        onProgress({
          stage: 'done',
          percent: 100,
          message: `Export complete with ${aiRes.tag || 'NVIDIA NGX AI'}!`,
          outputPath: config.outputPath,
        });
        return { ok: true, outputPath: config.outputPath };
      }

      const errMsg = aiRes.error || 'NVIDIA NGX AI Post-Enhance failed';
      onProgress({ stage: 'error', percent: 0, message: errMsg, error: errMsg });
      return { ok: false, error: errMsg };
    }

    onProgress({
      stage: 'done',
      percent: 100,
      message: `Export complete (${useNvenc ? 'NVENC GPU' : 'x264 CPU'})!`,
      outputPath: config.outputPath,
    });
    return { ok: true, outputPath: config.outputPath };
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
}
