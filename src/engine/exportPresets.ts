import {z} from 'zod';
import type {UpscaleCapabilities} from '../../shared/types';

// Whitelist portable controls. A reusable preset must never include project paths,
// titles, a render job ID, or the current timeline's In/Out selection.
const dimension = z.number().int().min(128).max(7680).multipleOf(2);
export const deliverySettings = z.object({
  preset:z.enum(['source','youtube_4k','youtube_1080','reels','instagram_feed','twitter_hd','vimeo_4k','square','compact']),
  width:dimension, height:dimension, fps:z.number().positive().max(240),
  codec:z.enum(['h264','hevc']), encoder:z.enum(['auto','nvenc','x264']),
  quality:z.enum(['fast','balanced','high']), rateControl:z.enum(['cq','vbr']),
  targetBitrateMbps:z.number().positive().max(250), maxBitrateMbps:z.number().positive().max(300),
  gopFrames:z.number().int().positive().max(600),
  audioSampleRate:z.union([z.literal(44100),z.literal(48000)]),
  audioBitrateKbps:z.union([z.literal(128),z.literal(192),z.literal(256),z.literal(320)]),
  audioVoicePolish:z.boolean(), audioDuckMusic:z.boolean(),
  aiEnhance:z.enum(['none','vsr_2x','vsr_4x','dlssg_60','dlssg_120','dlssg_240','dlss5_natural','dlss5_cinematic']),
});
export type DeliverySettings=z.infer<typeof deliverySettings>;
const item=z.object({name:z.string().trim().min(1).max(64),settings:deliverySettings});
export type SavedDelivery=z.infer<typeof item>;
export function readPresets(raw:string|null):SavedDelivery[] {
  try {
    const items=JSON.parse(raw||'[]');
    if (!Array.isArray(items)) return [];
    return items.flatMap(obj=>{const parsed=item.safeParse(obj);return parsed.success?[parsed.data]:[];});
  } catch {return [];}
}

export function aiReady(mode:DeliverySettings['aiEnhance'],caps:UpscaleCapabilities|null) {
  if (mode==='none') return true;
  if (!caps?.available) return false;
  return mode.startsWith('vsr_') ? caps.vsrAvailable : mode.startsWith('dlssg_') ? caps.dlssgAvailable : caps.nrAvailable;
}

export function sampleKey(settings:DeliverySettings,gpu?:string,vram?:number,engine?:string|null) {
  const parsed=deliverySettings.safeParse(settings);
  if (!parsed.success || parsed.data.aiEnhance==='none') return '';
  return JSON.stringify([gpu,vram,engine,parsed.data]);
}
const stampKey='shutdacut.ai-samples.v1';
function readSamples():Array<{key:string;passed:number}> {
  try {
    const data=JSON.parse(localStorage.getItem(stampKey)||'[]');
    return Array.isArray(data)?data.filter(s=>typeof s?.key==='string' && Number.isFinite(s.passed)):[];
  } catch {return [];}
}
export function lastPassed(key:string) {
  return key ? readSamples().find(row=>row.key===key)?.passed : undefined;
}
export function rememberPass(key:string) {
  if (!key) return;
  const samples=[{key,passed:Date.now()},...readSamples().filter(s=>s.key!==key)];
  try {localStorage.setItem(stampKey,JSON.stringify(samples.slice(0,100)));}
  catch { /* storage availability never blocks the actual render */ }
}
