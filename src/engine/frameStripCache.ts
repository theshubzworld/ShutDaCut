/**
 * On-demand Premiere-style Timeline Frame Strip Cache.
 * Extracts crisp low-res thumbnails (128x72) at exact source timestamps using a pooled
 * offscreen <video> element so zooming deep into any timeline clip displays real
 * frame-accurate previews without spawning FFmpeg or bloating memory.
 */

type Listener = () => void;

interface QueueItem {
  url: string;
  quantMs: number;
  key: string;
}

const MAX_CACHE_ENTRIES = 320;
const frameCache = new Map<string, string>(); // key -> dataURL (insertion-ordered LRU)
const queuedKeys = new Set<string>();
const queue: QueueItem[] = [];
const listeners = new Set<Listener>();

let processing = false;
let workerVideo: HTMLVideoElement | null = null;
let workerUrl = '';
let workerCanvas: HTMLCanvasElement | null = null;
let workerCtx: CanvasRenderingContext2D | null = null;
let notifyTimer: number | null = null;

function scheduleNotify(): void {
  if (notifyTimer !== null) return;
  notifyTimer = window.setTimeout(() => {
    notifyTimer = null;
    for (const cb of listeners) cb();
  }, 45);
}

export function subscribeFrameStripCache(cb: Listener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/**
 * Quantize timestamp so slight scroll jitter reuses cached frames cleanly:
 * - Coarse zoom: 100ms buckets
 * - Deep frame zoom: exact frame bucket (~33ms or 16ms)
 */
export function quantizeFrameMs(srcMs: number, stepMs: number): number {
  const bucket = Math.max(16, Math.min(250, Math.round(stepMs)));
  return Math.max(0, Math.round(srcMs / bucket) * bucket);
}

export function getCachedTimelineFrame(url: string, quantMs: number): string | null {
  const key = `${url}|${quantMs}`;
  const hit = frameCache.get(key);
  if (hit) {
    // Touch LRU
    frameCache.delete(key);
    frameCache.set(key, hit);
    return hit;
  }
  return null;
}

export function requestTimelineFrame(url: string, quantMs: number): void {
  if (!url) return;
  const key = `${url}|${quantMs}`;
  if (frameCache.has(key) || queuedKeys.has(key)) return;
  // Cap backlog so rapid zooming always prioritizes the newest viewport
  if (queue.length > 42) {
    const dropped = queue.shift();
    if (dropped) queuedKeys.delete(dropped.key);
  }
  queuedKeys.add(key);
  queue.push({ url, quantMs, key });
  if (!processing) {
    void drainQueue();
  }
}

export function clearPendingFrameRequests(): void {
  queue.length = 0;
  queuedKeys.clear();
}

function ensureWorker(): { video: HTMLVideoElement; canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  if (!workerVideo) {
    workerVideo = document.createElement('video');
    workerVideo.muted = true;
    workerVideo.playsInline = true;
    workerVideo.preload = 'auto';
    workerVideo.crossOrigin = 'anonymous';
  }
  if (!workerCanvas) {
    workerCanvas = document.createElement('canvas');
    workerCanvas.width = 128;
    workerCanvas.height = 72;
    workerCtx = workerCanvas.getContext('2d', { willReadFrequently: false });
  }
  if (!workerCtx) return null;
  return { video: workerVideo, canvas: workerCanvas, ctx: workerCtx };
}

function loadVideoUrl(video: HTMLVideoElement, url: string): Promise<boolean> {
  if (workerUrl === url && video.readyState >= 2) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.onloadeddata = null;
      video.onerror = null;
      if (ok) workerUrl = url;
      resolve(ok);
    };
    const timer = window.setTimeout(() => finish(false), 3500);
    video.onloadeddata = () => finish(true);
    video.onerror = () => finish(false);
    video.src = url;
    video.load();
  });
}

function seekVideo(video: HTMLVideoElement, sec: number): Promise<boolean> {
  return new Promise((resolve) => {
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : sec + 1;
    const target = Math.max(0, Math.min(Math.max(0, dur - 0.005), sec));
    if (Math.abs(video.currentTime - target) < 0.004 && video.readyState >= 2) {
      resolve(true);
      return;
    }
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.onseeked = null;
      video.onerror = null;
      resolve(ok);
    };
    const timer = window.setTimeout(() => finish(false), 1800);
    video.onseeked = () => finish(true);
    video.onerror = () => finish(false);
    try {
      video.currentTime = target;
    } catch {
      finish(false);
    }
  });
}

async function drainQueue(): Promise<void> {
  if (processing) return;
  processing = true;
  try {
    const worker = ensureWorker();
    if (!worker) return;
    const { video, canvas, ctx } = worker;

    while (queue.length > 0) {
      const item = queue.shift()!;
      queuedKeys.delete(item.key);
      if (frameCache.has(item.key)) continue;

      const loaded = await loadVideoUrl(video, item.url);
      if (!loaded) continue;

      const seeked = await seekVideo(video, item.quantMs / 1000);
      if (!seeked || video.videoWidth <= 0 || video.videoHeight <= 0) continue;

      const aspect = video.videoWidth / video.videoHeight;
      const outH = 72;
      const outW = Math.max(48, Math.min(160, Math.round(outH * aspect)));
      if (canvas.width !== outW || canvas.height !== outH) {
        canvas.width = outW;
        canvas.height = outH;
      }
      ctx.clearRect(0, 0, outW, outH);
      ctx.drawImage(video, 0, 0, outW, outH);

      try {
        const dataUrl = canvas.toDataURL('image/jpeg', 0.68);
        frameCache.set(item.key, dataUrl);
        while (frameCache.size > MAX_CACHE_ENTRIES) {
          const oldest = frameCache.keys().next().value;
          if (oldest) frameCache.delete(oldest);
          else break;
        }
        scheduleNotify();
      } catch {
        // Ignore tainted canvas errors
      }
    }
  } finally {
    processing = false;
  }
}
