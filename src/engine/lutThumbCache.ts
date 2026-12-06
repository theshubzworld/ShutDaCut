import { getOrRequestCubeLut, renderDrawableWithCubeLut, subscribeLutReady } from './lut3d';

const thumbCache = new Map<string, string>();
const queuedPaths = new Set<string>();
const pendingQueue: Array<{ lutPath: string; baseKey: string }> = [];
let flushRaf: number | null = null;
let listeners = new Set<() => void>();

let fallbackBaseCanvas: HTMLCanvasElement | null = null;
let activeBaseImage: HTMLImageElement | null = null;
let activeBaseKey = 'synth';

/**
 * Generates a rich synthetic cinema preview canvas (sky blue, golden sunset, warm skin tone,
 * foliage green, deep shadow & highlights) so every .CUBE LUT card previews accurately even
 * when no video clip is loaded yet.
 */
function getFallbackBaseCanvas(): HTMLCanvasElement {
  if (fallbackBaseCanvas) return fallbackBaseCanvas;
  const c = document.createElement('canvas');
  c.width = 160;
  c.height = 90;
  const ctx = c.getContext('2d');
  if (ctx) {
    // Rich sky-to-horizon cinema gradient
    const sky = ctx.createLinearGradient(0, 0, 0, 58);
    sky.addColorStop(0, '#1e4e8c');
    sky.addColorStop(0.55, '#5ca4d4');
    sky.addColorStop(1, '#f3b778');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 160, 58);

    // Warm sunlit mountain/ground & deep shadow contrast
    const ground = ctx.createLinearGradient(0, 54, 160, 90);
    ground.addColorStop(0, '#2e4a2b');
    ground.addColorStop(0.5, '#5b4431');
    ground.addColorStop(1, '#141720');
    ctx.fillStyle = ground;
    ctx.fillRect(0, 54, 160, 36);

    // Warm golden glow (tests highlights & halation)
    const sun = ctx.createRadialGradient(118, 42, 2, 118, 42, 42);
    sun.addColorStop(0, 'rgba(255, 245, 214, 0.98)');
    sun.addColorStop(0.35, 'rgba(249, 158, 72, 0.65)');
    sun.addColorStop(1, 'rgba(249, 158, 72, 0)');
    ctx.fillStyle = sun;
    ctx.fillRect(0, 0, 160, 90);

    // Portrait skin-tone & crimson/teal accents (tests skin preservation & color shifts)
    ctx.fillStyle = '#e0a984';
    ctx.beginPath();
    ctx.arc(52, 48, 16, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#202633';
    ctx.beginPath();
    ctx.ellipse(52, 78, 26, 16, 0, Math.PI, Math.PI * 2);
    ctx.fill();

    // Subtle 5-chip reference strip along bottom edge
    const swatches = ['#d94646', '#e69f45', '#42a367', '#3b82c4', '#f4f4f6'];
    swatches.forEach((hex, idx) => {
      ctx.fillStyle = hex;
      ctx.fillRect(108 + idx * 9, 77, 8, 8);
    });
  }
  fallbackBaseCanvas = c;
  return c;
}

/**
 * Optionally sets a real frame thumbnail from the user's current video/image clip
 * so all 225+ LUT cards preview directly on the user's own footage!
 */
export function setLutThumbSourceDataUrl(dataUrl: string | null): void {
  const nextKey = dataUrl ? `clip:${dataUrl.slice(0, 48)}:${dataUrl.length}` : 'synth';
  if (nextKey === activeBaseKey) return;
  activeBaseKey = nextKey;
  if (!dataUrl) {
    activeBaseImage = null;
    emit();
    return;
  }
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    if (activeBaseKey === nextKey) {
      activeBaseImage = img;
      emit();
    }
  };
  img.src = dataUrl;
}

function emit(): void {
  for (const fn of listeners) fn();
}

export function subscribeLutThumbs(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

// Whenever an async .CUBE LUT finishes parsing, flush any queued thumbnail renders
subscribeLutReady(() => {
  scheduleFlush();
});

function scheduleFlush(): void {
  if (flushRaf !== null) return;
  flushRaf = requestAnimationFrame(() => {
    flushRaf = null;
    const source: CanvasImageSource =
      activeBaseImage && activeBaseImage.complete && activeBaseImage.naturalWidth > 0
        ? activeBaseImage
        : getFallbackBaseCanvas();
    const srcW = source instanceof HTMLImageElement ? source.naturalWidth : (source as HTMLCanvasElement).width;
    const srcH = source instanceof HTMLImageElement ? source.naturalHeight : (source as HTMLCanvasElement).height;

    let rendered = 0;
    let changed = false;
    const deferred: Array<{ lutPath: string; baseKey: string }> = [];

    while (pendingQueue.length > 0 && rendered < 3) {
      const job = pendingQueue.shift()!;
      const cacheKey = `${job.baseKey}|${job.lutPath}`;
      queuedPaths.delete(cacheKey);
      if (thumbCache.has(cacheKey)) continue;

      const parsed = getOrRequestCubeLut(job.lutPath);
      if (!parsed) {
        // Still loading from IPC — wait for subscribeLutReady to re-trigger
        deferred.push(job);
        continue;
      }

      // Center-crop to 16:9 (160x90)
      const targetAspect = 16 / 9;
      const curAspect = srcW / Math.max(1, srcH);
      let sx = 0;
      let sy = 0;
      let sw = srcW;
      let sh = srcH;
      if (curAspect > targetAspect) {
        sw = srcH * targetAspect;
        sx = (srcW - sw) / 2;
      } else {
        sh = srcW / targetAspect;
        sy = (srcH - sh) / 2;
      }

      const graded = renderDrawableWithCubeLut(source, sx, sy, sw, sh, parsed, 1);
      if (graded) {
        const tiny = document.createElement('canvas');
        tiny.width = 160;
        tiny.height = 90;
        const tctx = tiny.getContext('2d');
        if (tctx) {
          tctx.drawImage(graded, 0, 0, graded.width, graded.height, 0, 0, 160, 90);
          thumbCache.set(cacheKey, tiny.toDataURL('image/jpeg', 0.82));
          changed = true;
        }
      }
      rendered++;
    }

    for (const d of deferred) {
      const ck = `${d.baseKey}|${d.lutPath}`;
      if (!queuedPaths.has(ck)) {
        queuedPaths.add(ck);
        pendingQueue.push(d);
      }
    }

    if (changed) emit();
    if (pendingQueue.length > 0 && rendered > 0) scheduleFlush();
  });
}

export function getOrQueueLutThumb(lutPath: string): string | null {
  const cacheKey = `${activeBaseKey}|${lutPath}`;
  const hit = thumbCache.get(cacheKey);
  if (hit) return hit;

  if (!queuedPaths.has(cacheKey)) {
    queuedPaths.add(cacheKey);
    pendingQueue.push({ lutPath, baseKey: activeBaseKey });
    // Kick off IPC file read right away
    getOrRequestCubeLut(lutPath);
    scheduleFlush();
  }
  return null;
}
