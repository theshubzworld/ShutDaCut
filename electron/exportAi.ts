import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ExportAiPlan } from '../shared/exportAi';
import type { AiUpscaleProgressEvent, ExportResult } from '../shared/types';
import { resolveFfprobePath } from './mediaProbe';
import { runAiUpscale } from './upscaler';

const execAsync = promisify(execFile);
const cancelled = { ok: false, error: 'Export cancelled', tag: undefined };

export function aiError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  if (message.startsWith('NVIDIA Frame Gen failed')) return message;
  if (/0xbad00002/i.test(message)) return 'NVIDIA platform error (0xBAD00002). Try a smaller frame size or check the graphics driver.';
  if (/NVOF|interpolation status/i.test(message)) {
    return 'NVIDIA frame generation failed. Try 1080p or turn off AI to keep the selected resolution.';
  }
  return message.split('RuntimeError: ').pop()!.split(' | Details:')[0].trim().slice(-400);
}

async function readStreams(outputPath: string) {
  const { stdout } = await execAsync(resolveFfprobePath(), [
    '-v', 'error', '-show_entries', 'stream=codec_type,width,height,avg_frame_rate,duration', '-of', 'json', outputPath,
  ], { timeout: 15000, windowsHide: true });
  const streams: Array<{ codec_type: string; width: number; height: number; avg_frame_rate: string; duration: string }> =
    JSON.parse(stdout).streams;
  return streams;
}

// Use the same NGX request and output checks for the sample and the complete movie.
export async function enhanceAndVerify(
  plan: ExportAiPlan, filePath: string, outputPath: string, duration: number, hasAudio: boolean,
  isCancelled: () => boolean, progress: (event: AiUpscaleProgressEvent) => void,
  cuts: number[] = []
) {
  if (isCancelled()) return cancelled;
  if (!duration) {
    const source = await readStreams(filePath);
    duration = Number(source.find(s => s.codec_type === 'video')?.duration) || 0;
    hasAudio = source.some(s => s.codec_type === 'audio');
    if (isCancelled()) return cancelled;
  }
  const result = await runAiUpscale({ ...plan.settings, filePath, outputPath }, progress, true, plan.baseFps, cuts);
  if (isCancelled() || result.error === 'Upscale cancelled') return cancelled;
  if (!result.ok) throw new Error(result.error || 'NVIDIA enhancement failed.');
  const streams = await readStreams(outputPath);
  const video = streams.find(s => s.codec_type === 'video');
  if (!video || video.width !== plan.width || video.height !== plan.height) {
    throw new Error(`Expected ${plan.width}×${plan.height} video from NVIDIA.`);
  }
  const [n, d] = video.avg_frame_rate.split('/').map(Number);
  if (!Number.isFinite(n / d) || Math.abs(n / d - plan.fps) > 0.1) {
    throw new Error(`NVIDIA did not produce the requested ${plan.fps} fps.`);
  }
  if (!(Number(video.duration) > 0) || Number(video.duration) + Math.max(0.1, 2 / plan.fps) < duration) {
    throw new Error('The enhanced video ended early.');
  }
  if (hasAudio && !streams.some(s => s.codec_type === 'audio')) throw new Error('The enhanced video lost its audio.');
  return result;
}

// Both candidates are staged beside the destination. Publish one complete file with a single rename.
export async function finishAiExport(
  plan: ExportAiPlan, master: string, destination: string, duration: number, hasAudio: boolean,
  isCancelled: () => boolean, progress: (event: AiUpscaleProgressEvent) => void,
  cuts: number[] = []
): Promise<ExportResult & { tag?: string }> {
  const enhanced = path.join(path.dirname(master), 'enhanced.mp4');
  let tag: string | undefined;
  let warning: string | undefined;
  try {
    const result = await enhanceAndVerify(plan, master, enhanced, duration, hasAudio, isCancelled, progress, cuts);
    if (!result.ok) return cancelled;
    tag = result.tag;
  } catch (err) {
    warning = `Saved the original MP4 (${plan.base}) without AI. ${aiError(err)}`;
  }
  if (isCancelled()) return cancelled;
  try {
    fs.renameSync(warning ? master : enhanced, destination);
    return { ok: true, outputPath: destination, tag, warning };
  } catch (err) {
    return { ok: false, error: `Could not save to the selected path. Original MP4 kept at ${master}. ${aiError(err)}` };
  }
}
