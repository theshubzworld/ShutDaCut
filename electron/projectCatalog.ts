import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { app } from 'electron';
import type { ProjectRef, RenderJob } from '../shared/types';

type Output = { filePath:string; group:'exports'|'generated'|'subtitles'; at:number; linked?:boolean };
type Entry = ProjectRef & { firstSave?:boolean; root?:string; home?:string; outputs:Output[] };
const normalize = (p:string) => path.resolve(p).toLowerCase();
export const sameFile = (a:string,b:string) => normalize(a) === normalize(b);
const indexFile = () => path.join(app.getPath('userData'), 'project-files.json');
let entries: Entry[] | undefined;

function catalog() {
  if (!entries) {
    const file = indexFile();
    if (!fs.existsSync(file)) entries = [];
    else {
      try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!Array.isArray(data) || data.some(e => !e || !Array.isArray(e.outputs))) throw new Error('Invalid project file index');
        entries = data as Entry[];
      } catch (err) {
        // Keep damaged data for recovery. An unreadable index must not disable the editor.
        console.warn('Could not load project file index',err);
        fs.copyFileSync(file,file+'.'+randomUUID()+'.bak',fs.constants.COPYFILE_EXCL);
        entries = [];
      }
    }
  }
  return entries;
}

function persist() {
  const file = indexFile();
  fs.mkdirSync(path.dirname(file), { recursive:true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify(catalog()), {flag:'wx'});
    fs.renameSync(temp,file);
  } catch (err) {
    entries = undefined;
    try { fs.unlinkSync(temp); } catch { /* already gone */ }
    throw err;
  }
}

export function safeName(name:string) {
  const base = name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').trim().slice(0,75).replace(/[ .]+$/,'') || 'Untitled';
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9]|recovery)(\.|$)/i.test(base) ? '_'+base : base;
}

function lookup(ref:ProjectRef) {
  if (ref.projectPath) {
    return catalog().find(e => e.projectPath && sameFile(e.projectPath,ref.projectPath!));
  }
  if (ref.projectId) return catalog().find(e => !e.projectPath && ref.projectId === e.projectId);
}

function create(ref:ProjectRef) {
  if (!ref.projectPath && !ref.projectId) throw new Error('Missing project identity');
  const item:Entry = {name:ref.name,projectId:ref.projectId,projectPath:ref.projectPath,outputs:[]};
  catalog().push(item);
  return item;
}

// Claim unsaved work on first save. A Save As or duplicate is a different path.
export function rememberProject(filePath:string, json:string, projectsDir:string) {
  try {
    const {name, projectId} = JSON.parse(json);
    const ref = {name, projectId, projectPath:path.resolve(filePath)};
    let found = lookup(ref);
    if (found?.projectId && projectId && found.projectId!==projectId) {
      // The user deliberately saved a different project over this path.
      found.projectPath = null;
      found = undefined;
    }
    const pending = lookup({...ref,projectPath:null});
    const row = found ?? pending ?? create(ref);
    if (found && pending) {
      row.outputs.push(...pending.outputs);
      row.root ??= pending.root;
      catalog().splice(catalog().indexOf(pending),1);
    }
    if (found && !pending && found.name===name && found.projectId===projectId && found.home===projectsDir) return;
    if (!found && projectId && !catalog().some(e=>e!==row && e.projectId===projectId && e.projectPath)) row.firstSave = true;
    Object.assign(row,ref,{home:projectsDir});
    persist();
  } catch (err) { console.warn('Project saved but could not update file index',err); }
}

export function ownsUnsavedCopies(ref:ProjectRef) {
  return !!lookup(ref)?.firstSave;
}

export function knownProjects(projectsDir:string) {
  return catalog().flatMap(e => e.home && sameFile(e.home,projectsDir) && e.projectPath ? [e.projectPath] : []);
}

export function projectFolders(ref:ProjectRef, projectsDir:string, preview=false) {
  let row = lookup(ref);
  let root = row?.root;
  if (!root || !sameFile(path.dirname(root),projectsDir)) {
    const base = safeName(ref.name);
    root = path.join(projectsDir,base);
    let i = 2;
    while (fs.existsSync(root) || catalog().some(e => e.root && sameFile(e.root,root!))) {
      root = path.join(projectsDir,base+' (' + i++ + ')');
    }
    if (!preview) {
      row ??= create(ref);
      row.root = root;
      row.home = projectsDir;
      persist();
    }
  }
  const dirs = {project:path.join(root,'Project'), exports:path.join(root,'Exports'),
    generated:path.join(root,'Generated Media'), subtitles:path.join(root,'Subtitles'), backups:path.join(root,'Backups')};
  if (!preview) for (const dir of Object.values(dirs)) fs.mkdirSync(dir,{recursive:true});
  return dirs;
}

export function backupDirs(projectsDir:string) {
  return catalog().flatMap(e => e.root && sameFile(path.dirname(e.root),projectsDir) ? [path.join(e.root,'Backups')] : []);
}

export function outputsFor(ref:ProjectRef) {
  return [...(lookup(ref)?.outputs ?? [])].sort((a,b) => b.at-a.at);
}

function storeOutput(ref:ProjectRef, output:Output) {
  const row = lookup(ref) ?? create(ref);
  const previous = row.outputs.find(f=>sameFile(f.filePath,output.filePath));
  if (previous && (output.linked || (!previous.linked && previous.at > output.at))) return false;
  // Rendering over one file replaces its contents, even across projects.
  if (output.group === 'exports' && !output.linked) {
    for (const e of catalog()) {
      e.outputs = e.outputs.filter(o=>!sameFile(o.filePath,output.filePath) || o.group!=='exports');
    }
  } else if (previous) row.outputs.splice(row.outputs.indexOf(previous),1);
  row.outputs.unshift(output);
  return true;
}

export function trackFile(ref:ProjectRef | undefined, file:string|undefined, group:Output['group']) {
  if (!ref || !file) return;
  try {
    if (storeOutput(ref,{filePath:path.resolve(file),group,at:Date.now()})) persist();
  } catch (err) { console.warn('Could not record project output',err); }
}

export function linkVideos(ref:ProjectRef, files:string[]) {
  let count = 0;
  for (const f of files) {
    if (!/\.(mp4|m4v|webm|mov|mkv)$/i.test(f)) continue;
    const stat = fs.statSync(f,{throwIfNoEntry:false});
    if (stat?.isFile() && storeOutput(ref,{filePath:path.resolve(f),group:'exports',linked:true,at:stat.mtimeMs})) count++;
  }
  if (count) persist();
  return count;
}
export function unlinkVideo(ref:ProjectRef,file:string) {
  const row = lookup(ref);
  if (row) {
    row.outputs = row.outputs.filter(o=>!o.linked || !sameFile(o.filePath,file));
    persist();
  }
}

// Import the bounded v0.8.6 history once. Never infer ownership from filenames.
export function importRenderLog(dir:string) {
  const done = path.join(dir,'project-files-imported-v1');
  if (fs.existsSync(done)) return;
  try {
    const file = path.join(dir,'render-history.json');
    const jobs:RenderJob[] = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : [];
    for (const j of jobs.slice().reverse()) {
      if (!j.outputPath || !j.finishedAt || j.steps?.at(-1)?.stage!=='done' || (!j.projectId && !j.projectPath)) continue;
      storeOutput({name:j.projectName,projectId:j.projectId,projectPath:j.projectPath},
        {filePath:j.outputPath,group:'exports',at:j.finishedAt});
    }
    if (jobs.length) persist();
    fs.writeFileSync(done,'1');
  } catch (err) { console.warn('Could not import render history',err); }
}
