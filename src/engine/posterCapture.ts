let activeMonitorCanvas: HTMLCanvasElement | null = null;

export function registerMonitorPosterCanvas(canvas: HTMLCanvasElement | null): void {
  activeMonitorCanvas = canvas;
}

/**
 * Captures a compact 16:9-safe JPEG thumbnail (~14 KB) from the live Cinema Monitor canvas.
 * Returns null if no canvas is mounted, running headless/Node, or the frame is blank/black.
 */
export function captureLiveMonitorPoster(): string | null {
  if (typeof document === 'undefined' || !activeMonitorCanvas) return null;
  const src = activeMonitorCanvas;
  if (!src.width || !src.height) return null;
  try {
    const maxW = 480;
    const scale = Math.min(1, maxW / src.width);
    const w = Math.max(2, Math.round(src.width * scale));
    const h = Math.max(2, Math.round(src.height * scale));
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const ctx = off.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(src, 0, 0, w, h);

    // Reject solid black / unrendered GPU frames
    const sample = ctx.getImageData(Math.floor(w * 0.2), Math.floor(h * 0.2), Math.max(4, Math.floor(w * 0.6)), 6).data;
    let maxLum = 0;
    for (let i = 0; i < sample.length; i += 16) {
      const lum = sample[i] + sample[i + 1] + sample[i + 2];
      if (lum > maxLum) maxLum = lum;
    }
    if (maxLum < 22) return null;

    return off.toDataURL('image/jpeg', 0.78);
  } catch {
    return null;
  }
}
