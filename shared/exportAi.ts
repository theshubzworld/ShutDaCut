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

export function planExportAi(id: ExportAiEnhanceId | undefined, width: number, height: number, fps: number) {
  if (!id || id === 'none') return null;
  const settings = modes[id];
  const scale = settings.vsrScale ?? 1;
  const target = settings.targetFps ?? fps;
  const base = `${width}×${height} at ${fps} fps`;
  const output = `${width * scale}×${height * scale} at ${target} fps`;
  const problem = settings.targetFps && target <= fps
    ? `The base render is already ${fps} fps. Choose a higher Frame Gen target or export directly.`
    : undefined;
  return { settings, base, output, problem, width: width * scale, height: height * scale, fps: target };
}

export type ExportAiPlan = NonNullable<ReturnType<typeof planExportAi>>;
