import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import type { ExportInfo, FileGroup, ProjectFile, ProjectRef } from '../shared/types';
import { getWorkspaceInfo, projectBackups } from './workspace';
import { outputsFor, projectFolders, sameFile } from './projectCatalog';
import { resolveFfprobePath, resolveFfmpegPath } from './mediaProbe';

const run = promisify(execFile);
const videos = /\.(mp4|m4v|mov|mkv|webm)$/i;

export function folders(ref:ProjectRef,preview=false) {
  return projectFolders(ref,getWorkspaceInfo().projectsDir,preview);
}

export async function listProjectFiles(ref:ProjectRef, liveSources?:string[]) {
  const ws = getWorkspaceInfo();
  const files = new Map<string,{filePath:string;group:FileGroup;linked?:boolean;at?:number}>();
  const add = (filePath:string,group:FileGroup,at?:number,linked?:boolean) => {
    if (!filePath || typeof filePath!=='string') return;
    const key = path.resolve(filePath).toLowerCase();
    if (!files.has(key)) files.set(key,{filePath,group,at,linked});
  };
  if (ref.projectPath) add(ref.projectPath,'project');
  for (const row of outputsFor(ref)) add(row.filePath,row.group,row.at,row.linked);
  for (const b of projectBackups(ref,ws.projectsDir)) add(b.filePath,'backups');
  if (liveSources===undefined && ref.projectPath) {
    try {
      const project = JSON.parse(await fs.promises.readFile(ref.projectPath,'utf8'));
      liveSources = project.assets?.map((a:{filePath:string})=>a.filePath);
    } catch { /* a missing or damaged project can still have usable outputs */ }
  }
  const generated = [ws.upscaledDir,ws.snapshotsDir,path.join(ws.rootDir,'Stems'),path.join(ws.rootDir,'SFX')];
  for (const f of liveSources ?? []) {
    if (typeof f!=='string' || !f) continue;
    const folder = path.dirname(f);
    const made = generated.some(dir=>sameFile(dir,folder)) ||
      (path.basename(folder)==='Generated Media' && sameFile(path.dirname(path.dirname(folder)),ws.projectsDir));
    add(f,made?'generated':'sources');
  }
  const rows:ProjectFile[] = [];
  const pending = [...files.values()];
  // Avoid blocking the UI and flooding storage on projects with hundreds of sources.
  await Promise.all(Array.from({length:Math.min(pending.length,8)},async () => {
    while (pending.length) {
      const {filePath,group,at,linked} = pending.pop()!;
      const stat = await fs.promises.stat(filePath).catch(()=>null);
      rows.push({filePath,group,linked,missing:!stat?.isFile(),size:stat?.size ?? 0,updatedAt:at ?? stat?.mtimeMs ?? 0});
    }
  }));
  return rows.sort((a,b)=>b.updatedAt-a.updatedAt || a.filePath.localeCompare(b.filePath));
}

const cache = new Map<string,Promise<ExportInfo>>();
const waiting: Array<()=>void> = [];
let active = 0;
async function probe(file:string):Promise<ExportInfo> {
  if (active >= 2) await new Promise<void>(resolve=>waiting.push(resolve));
  active++;
  try {
    const {stdout} = await run(resolveFfprobePath(),[
      '-v','error','-protocol_whitelist','file,pipe','-select_streams','v:0',
      '-show_entries','stream=width,height,avg_frame_rate,r_frame_rate:format=duration','-of','json',file
    ],{windowsHide:true,timeout:12000});
    const data = JSON.parse(stdout);
    const v = data.streams?.[0];
    if (!v) return {};
    const [a,b] = String(v.avg_frame_rate).split('/').map(Number);
    const rate = a/b;
    const info:ExportInfo = {width:v.width,height:v.height,fps:Number.isFinite(rate) && rate>0 ? rate : undefined};
    const seek = Math.min(5,(Number(data.format?.duration)||0)*0.15);
    try {
      const frame = await run(resolveFfmpegPath(),[
        '-v','error','-nostdin','-threads','2','-protocol_whitelist','file,pipe',
        '-ss',String(Math.max(0,seek)),'-i',file,'-frames:v','1','-vf','scale=320:200:force_original_aspect_ratio=decrease',
        '-f','image2pipe','-vcodec','mjpeg','-q:v','4','pipe:1'
      ],{encoding:'buffer',windowsHide:true,timeout:12000});
      if (frame.stdout.length) info.thumbnail = 'data:image/jpeg;base64,'+frame.stdout.toString('base64');
    } catch { /* metadata remains useful */ }
    return info;
  } catch { return {}; }
  finally { active--; waiting.shift()?.(); }
}

export async function exportInfo(file:string) {
  if (!path.isAbsolute(file) || !videos.test(file)) return {};
  const stat = await fs.promises.stat(file).catch(()=>null);
  if (!stat?.isFile()) return {};
  const key = [file,stat.size,stat.mtimeMs].join('|');
  let result = cache.get(key);
  if (!result) {
    if (cache.size >= 96) cache.delete(cache.keys().next().value!);
    result = probe(file);
    cache.set(key,result);
  }
  return result;
}
