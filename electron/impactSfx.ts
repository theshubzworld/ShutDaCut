import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ImpactSfxId, MediaAsset } from '../shared/types';
import { probeMediaFile, resolveFfmpegPath } from './mediaProbe';
import { getWorkspaceInfo } from './workspace';

const execFileAsync = promisify(execFile);

const SFX_SPECS: Record<
  ImpactSfxId,
  { fileName: string; label: string; filter: string; durationSec: number }
> = {
  whoosh: {
    fileName: 'ShutDaCut_SFX_Whoosh.m4a',
    label: 'Whoosh Transition',
    durationSec: 0.75,
    filter:
      "anoisesrc=d=0.75:c=pink:r=48000:a=0.8,highpass=f=180,lowpass=f=3200,bandpass=f=900:width_type=q:width=0.9,afade=t=in:st=0:d=0.28:curve=qsin,afade=t=out:st=0.28:d=0.47:curve=exp,volume=2.2,alimiter=limit=0.92",
  },
  riser: {
    fileName: 'ShutDaCut_SFX_Riser.m4a',
    label: 'Cinema Riser',
    durationSec: 2.2,
    filter:
      "aevalsrc='0.35*sin(2*PI*(70+420*pow(t/2.2,2.2))*t)+0.22*(random(0)*2-1)*pow(t/2.2,1.6)':d=2.2:s=48000,highpass=f=60,lowpass=f=7500,afade=t=in:st=0:d=1.8:curve=exp,afade=t=out:st=2.05:d=0.15,alimiter=limit=0.92",
  },
  sub_drop: {
    fileName: 'ShutDaCut_SFX_SubDrop.m4a',
    label: '808 Sub Drop',
    durationSec: 1.4,
    filter:
      "aevalsrc='0.9*sin(2*PI*(92*exp(-2.1*t)+34)*t)*exp(-1.9*t)':d=1.4:s=48000,lowpass=f=220,afade=t=in:st=0:d=0.012,afade=t=out:st=0.8:d=0.6,alimiter=limit=0.95",
  },
  camera_flash: {
    fileName: 'ShutDaCut_SFX_CameraFlash.m4a',
    label: 'Camera Shutter Flash',
    durationSec: 0.35,
    filter:
      "anoisesrc=d=0.35:c=white:r=48000:a=0.85,highpass=f=1200,lowpass=f=9500,afade=t=in:st=0:d=0.006,afade=t=out:st=0.025:d=0.18:curve=exp,aecho=0.8:0.45:42:0.35,volume=1.8,alimiter=limit=0.92",
  },
  impact_hit: {
    fileName: 'ShutDaCut_SFX_ImpactBoom.m4a',
    label: 'Trailer Impact Boom',
    durationSec: 1.6,
    filter:
      "aevalsrc='0.85*sin(2*PI*(110*exp(-6*t)+42)*t)*exp(-2.4*t)+0.45*(random(0)*2-1)*exp(-14*t)':d=1.6:s=48000,lowpass=f=4500,equalizer=f=65:width_type=q:width=1.0:g=5,aecho=0.8:0.65:75|150:0.35|0.2,afade=t=out:st=1.0:d=0.6,alimiter=limit=0.95",
  },
};

export async function generateImpactSfxAsset(sfxId: ImpactSfxId, destination?:string): Promise<{
  ok: boolean;
  asset?: MediaAsset;
  error?: string;
}> {
  const spec = SFX_SPECS[sfxId];
  if (!spec) return { ok: false, error: `Unknown SFX id: ${sfxId}` };

  try {
    const ws = getWorkspaceInfo();
    const sfxDir = destination ?? path.join(ws.rootDir, 'SFX');
    fs.mkdirSync(sfxDir, { recursive: true });
    const outPath = path.join(sfxDir, spec.fileName);

    if (!fs.existsSync(outPath) || fs.statSync(outPath).size < 1024) {
      const ffmpeg = resolveFfmpegPath();
      await execFileAsync(
        ffmpeg,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-f',
          'lavfi',
          '-i',
          spec.filter,
          '-t',
          spec.durationSec.toFixed(2),
          '-ac',
          '2',
          '-ar',
          '48000',
          '-c:a',
          'aac',
          '-b:a',
          '256k',
          outPath,
        ],
        { timeout: 15_000, windowsHide: true }
      );
    }

    const asset = await probeMediaFile(outPath);
    asset.name = spec.label;
    return { ok: true, asset };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
