import type { AiUpscaleRequest, ExportAiEnhanceId } from './types';

const modes: Record<Exclude<ExportAiEnhanceId, 'none'>, Omit<AiUpscaleRequest, 'filePath' | 'outputPath'>> = {
  vsr_2x: { task: 'ngx_vsr', vsrScale: 2, vsrQuality: 4 },
  vsr_4x: { task: 'ngx_vsr', vsrScale: 4, vsrQuality: 4 },
  dlssg_60: { task: 'dlssg', targetFps: 60 },
  dlssg_120: { task: 'dlssg', targetFps: 120 },
  dlssg_240: { task: 'dlssg', targetFps: 240 },
  dlss5_natural: { task: 'nr', nrStyle: 'Natural', nrIntensity: 0.65 },
  dlss5_cinematic: { task: 'nr', nrStyle: 'Cinematic', nrIntensity: 0.7 },
};

// The bundled Auto scheduler can use a native exact multiplier. Otherwise it uses
// one stage for 2x, two for 4x, and three for other ratios. VRAM use varies by GPU.
export function frameGenAdvice(width: number, height: number, fps: number, target: number, vramMb?: number) {
  if (!(fps > 0 && Number.isFinite(fps)) || !Number.isFinite(target)) {
    return { problem: 'Choose a valid source and target frame rate.' };
  }
  if (target <= fps) {
    return { problem: `The input is already ${Number(fps.toFixed(3))} fps. Select a higher target or turn off Frame Gen.` };
  }
  const ratio = target / fps;
  const large = width * height >= 3840 * 2160;
  const heavy = ratio !== 2 && ratio !== 4;
  const lowMemory = !!vramMb && vramMb <= 6 * 1024;
  const gpu = lowMemory ? ` on this ${(vramMb / 1024).toFixed(1)} GB GPU` : '';
  const warning = large && heavy
    ? `This frame rate can require three interpolation stages and may run out of GPU memory${gpu}. Try 2× Frame Gen or a smaller frame size.`
    : large && ratio === 4 && lowMemory
      ? '4× Frame Gen at this size can use substantial GPU memory. 2× is safer.'
      : undefined;
  return { warning, repeats: ratio > 8 };
}

export function planExportAi(id: ExportAiEnhanceId | undefined, width: number, height: number, fps: number, vramMb?: number) {
  if (!id || id === 'none') return null;
  const settings = modes[id];
  const scale = settings.vsrScale ?? 1;
  const target = settings.targetFps ?? fps;
  const base = `${width}×${height} at ${fps} fps`;
  const output = `${width * scale}×${height * scale} at ${target} fps`;
  const advice = settings.targetFps ? frameGenAdvice(width, height, fps, target, vramMb) : undefined;
  const problem = advice?.problem;
  return { settings, base, baseFps: fps, output, problem, warning: advice?.warning, repeats: advice?.repeats, width: width * scale, height: height * scale, fps: target };
}

export type ExportAiPlan = NonNullable<ReturnType<typeof planExportAi>>;
