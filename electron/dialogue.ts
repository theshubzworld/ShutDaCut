import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import type { DialogueSample } from '../shared/types';
import { resolveFfmpegPath } from './mediaProbe';

const run = promisify(execFile);

export function dialogueFilters(polish:boolean, strength=0, sampleRate=48000) {
  if (!polish && !(strength>0.04)) return [];
  // afftdn buffers two 12.5 ms hops. Flush each tail and remove the leading
  // delay, including when Voice Polish and the denoise slider run together.
  const latency=2*Math.floor(sampleRate/80);
  const denoise = (options:string) => ['apad=pad_len='+latency,'afftdn='+options,
    'atrim=start_sample='+latency,'asetpts=N/SR/TB'];
  const filters=['aresample='+sampleRate];
  if (polish) filters.push('highpass=f=80',...denoise('nf=-25'),
    'acompressor=threshold=-18dB:ratio=3:attack=5:release=60','dynaudnorm=f=150:g=15');
  if (strength>0.04) filters.push(...denoise('nf='+Math.round(-16-Math.min(1,strength)*22)+':nt=w'));
  return filters;
}

// One decode, two synchronized channels. No temporary files or edits to the clip.
export async function dialogueSample({filePath,startMs,durationMs,denoise}:DialogueSample) {
  if (!path.isAbsolute(filePath) || !fs.statSync(filePath,{throwIfNoEntry:false})?.isFile())
    throw new Error('Relink the source before comparing dialogue.');
  if (!Number.isFinite(startMs) || !Number.isFinite(durationMs) || durationMs<=0 || startMs<0)
    throw new Error('Invalid dialogue range.');
  const duration = Math.min(6000,durationMs)/1000;
  const filters = dialogueFilters(true,denoise).join(',');
  const graph = '[0:a:0]aresample=48000,aformat=channel_layouts=mono,asplit=2[dry][input];' +
    '[input]'+filters+'[wet];[dry][wet]join=inputs=2:channel_layout=stereo:map=0.0-FL|1.0-FR[pair]';
  try {
    const {stdout} = await run(resolveFfmpegPath(),[
      '-v','error','-nostdin','-threads','2','-protocol_whitelist','file,pipe','-ss',String(startMs/1000),
      '-t',String(duration),'-i',filePath,'-filter_complex',graph,'-map','[pair]',
      '-t',String(duration),'-ar','48000','-c:a','pcm_s16le','-f','s16le','pipe:1',
    ],{windowsHide:true,timeout:15000,encoding:'buffer',maxBuffer:1500000});
    if (stdout.length<4) throw new Error('No audio samples');
    return Uint8Array.from(stdout);
  } catch {
    throw new Error('Could not read dialogue. Check the clip and its audio track.');
  }
}
