import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Check, ChevronLeft, ChevronRight, Clock, Copy, FileText, Film, Folder, FolderOpen, Link2, Link2Off, Play, RefreshCw, Search, Sparkles, Subtitles, X } from 'lucide-react';
import type { ExportInfo, FileGroup, ProjectFile, ProjectRef } from '../../shared/types';

const groups = [
  ['exports','Exports',Film,'Completed renders will appear here. Link an earlier video to include it without moving it.'],
  ['project','Project',FileText,'Save this project to see its editable file here.'],
  ['sources','Source media',Folder,'Imported video, audio and images will appear here.'],
  ['generated','Generated media',Sparkles,'Snapshots, freeze frames, enhanced video and generated audio will appear here.'],
  ['subtitles','Subtitles',Subtitles,'Export subtitles from Script to see the SRT file here.'],
  ['backups','Backups',Clock,'Recovery copies will appear here after autosave.'],
] as const;
const basename = (file:string) => file.split(/[\\/]/).pop() || file;
const sizeLabel = (bytes:number) => bytes >= 1024**3 ? (bytes/1024**3).toFixed(2)+' GB'
  : bytes >= 1024**2 ? (bytes/1024**2).toFixed(1)+' MB' : Math.ceil(bytes/1024)+' KB';
const iconButton = 'p-2 rounded-md text-ink-2 hover:bg-carbon-750 hover:text-signal-500 disabled:opacity-40';
const pageSize = 6;
type Props = { target:ProjectRef; sources?:string[]; filter?:string; onClose:()=>void };

function FileRow({row,play,unlink,report}:{row:ProjectFile;play:()=>void;unlink:()=>void;report:(text:string)=>void}) {
  const [info,setInfo] = useState<ExportInfo>();
  const [copied,setCopied] = useState(false);
  const video = /\.(mp4|mov|webm|m4v|mkv|avi)$/i.test(row.filePath);
  const audioOnly = /\.(mp3|wav|flac|opus|m4a|aac|ogg)$/i.test(row.filePath);
  const preview = row.group==='exports' && !row.missing && video;
  useEffect(()=>{
    let alive = true;
    if (preview) window.shutdacut?.exportInfo(row.filePath).then(data=>{if(alive)setInfo(data);}).catch(()=>{if(alive)setInfo({});});
    return ()=>{alive=false;};
  },[preview,row.filePath,row.updatedAt]);
  useEffect(()=>{
    if (!copied) return;
    const timer = window.setTimeout(()=>setCopied(false),1800);
    return ()=>window.clearTimeout(timer);
  },[copied]);
  const reveal = () => window.shutdacut?.revealInFolder(row.filePath).catch(()=>report('Could not show this file in Explorer.'));
  return <li className="flex items-center gap-3 px-3 py-3 border-b border-[var(--hairline)] hover:bg-carbon-800/70">
    {preview && <button type="button" aria-label={'Play '+basename(row.filePath)} title="Play" onClick={play}
      className="group relative shrink-0 w-24 lg:w-32 aspect-video rounded-md overflow-hidden bg-black flex items-center justify-center">
      {info?.thumbnail && <img className="w-full h-full object-contain" src={info.thumbnail} alt="" />}
      <span className="absolute p-2 rounded-full bg-black/70 text-white group-hover:bg-signal-500"><Play size={14} fill="currentColor"/></span>
    </button>}
    {!preview && audioOnly && row.group === 'exports' && !row.missing && <button type="button" aria-label={'Play '+basename(row.filePath)} title="Play audio" onClick={play}
      className="group relative shrink-0 w-10 h-10 rounded-md bg-emerald-500/15 border border-emerald-400/40 flex items-center justify-center text-emerald-300 hover:bg-emerald-500 hover:text-[#0C0D0F]">
      <Play size={14} fill="currentColor"/>
    </button>}
    <div className="min-w-0 flex-1">
      <p className="truncate text-ink text-[13px] font-semibold" title={row.filePath}>{basename(row.filePath)}</p>
      <div className="flex items-center flex-wrap gap-x-2 text-[11px] text-ink-2 mt-1 tabular-nums">
        {row.missing ? <span className="text-amber-400">File unavailable</span> : <>
          {preview && <span className="text-signal-500 font-mono">{!info ? 'Reading video…' : info.width ?
            [info.width+'×'+info.height,info.fps ? Number(info.fps.toFixed(3))+' fps' : ''].filter(Boolean).join(' · ') : 'Details unavailable'}</span>}
          {!preview && audioOnly && row.group === 'exports' && <span className="text-emerald-400 font-mono uppercase">{row.filePath.split('.').pop()} Audio</span>}
          <span>{sizeLabel(row.size)}</span>
        </>}
        {!!row.updatedAt && <time>{new Date(row.updatedAt).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'})}</time>}
        {row.linked && <span>Linked</span>}
      </div>
      <p className="truncate select-text text-[11px] text-ink-muted mt-1" title={row.filePath}>{row.filePath}</p>
    </div>
    <div className="flex items-center shrink-0">
      {row.group==='backups' && !row.missing && <button className="px-2 py-1.5 rounded-md text-signal-500 hover:bg-carbon-750"
        onClick={async()=>{
          try { const file=await window.shutdacut!.recoverCopy(row.filePath); report('Saved a separate project at '+file); }
          catch {report('Could not recover this backup. Try another snapshot.');}
        }}>Recover copy</button>}
      {video && !preview && !row.missing && <button className={iconButton} title="Play" aria-label="Play" onClick={play}><Play size={15}/></button>}
      <button className={iconButton} disabled={row.missing} title="Show in Explorer" aria-label="Show in Explorer" onClick={reveal}><FolderOpen size={16}/></button>
      <button className={iconButton} title={copied?'Copied':'Copy path'} aria-label="Copy path" onClick={async()=>{
        try {await navigator.clipboard.writeText(row.filePath);setCopied(true);} catch {report('Could not copy path. Select the path under the filename.');}
      }}>{copied ? <Check className="text-signal-500" size={16}/> : <Copy size={15}/>}</button>
      {row.linked && <button className={iconButton} title="Remove link and keep file on disk" aria-label="Remove link" onClick={unlink}><Link2Off size={15}/></button>}
    </div>
  </li>;
}

export function ProjectFilesDialog({target,sources,filter,onClose}:Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [files,setFiles] = useState<ProjectFile[]>();
  const [message,setMessage] = useState('');
  const [revision,reload] = useState(0);
  const [group,select] = useState<FileGroup>('exports');
  const [page,setPage] = useState(0);
  const [query,setQuery] = useState(filter || '');
  const [playing,setPlaying] = useState('');
  const [failed,setFailed] = useState(false);
  const [snapshot] = useState({target,sources});
  useEffect(()=>{
    const el = dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  useEffect(()=>{
    let alive = true;
    setMessage('');
    setFiles(undefined);
    window.shutdacut!.projectFiles(snapshot.target,snapshot.sources).then(rows=>{
      if (alive) setFiles(rows);
    }).catch(()=>{if(alive)setMessage('Could not load project files. Check access to the workspace and refresh.');});
    return ()=>{alive=false;};
  },[revision,snapshot]);
  const visible = (files??[]).filter(f=>f.group===group && f.filePath.toLowerCase().includes(query.trim().toLowerCase()));
  const pages = Math.max(1,Math.ceil(visible.length/pageSize));
  const current = Math.min(pages-1,page);
  const start = current*pageSize;
  const selected = groups.find(g=>g[0]===group)!;
  const reset = (key:FileGroup) => {select(key);setQuery('');setPage(0);setMessage('');};
  const link = async () => {
    try {
      const count = await window.shutdacut!.linkExports(snapshot.target);
      if (count) {reset('exports');reload(n=>n+1);}
    } catch {setMessage('Could not link the selected videos. Check file access.');}
  };
  const close = () => playing ? setPlaying('') : onClose();
  return createPortal(<dialog ref={dialog} aria-label="Files and exports" onKeyDown={e=>e.stopPropagation()}
    onCancel={e=>{e.preventDefault();close();}}
    className="app-no-drag m-auto w-[min(96vw,1000px)] h-[min(88vh,690px)] rounded-2xl border border-[var(--hairline-strong)] bg-carbon-850 text-ink shadow-2xl backdrop:bg-black/75 overflow-hidden">
    <div className="flex flex-col h-full text-xs">
      <header className="flex items-center gap-3 px-5 py-4 border-b border-[var(--hairline)] bg-carbon-900">
        {playing ? <button className={iconButton} onClick={close} aria-label="Back to files"><ArrowLeft size={18}/></button>
          : <FolderOpen size={20} className="text-signal-500"/>}
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-sm font-bold truncate">{playing ? basename(playing) : 'Files & Exports'}</h2>
          <p className="truncate text-ink-2 mt-0.5" title={target.projectPath || target.name}>{target.name}</p>
        </div>
        {playing ? <button className="flex items-center gap-2 text-signal-500" onClick={()=>window.shutdacut?.revealInFolder(playing)}><FolderOpen size={15}/> Show in Explorer</button> :
          <button className={iconButton} title="Refresh" aria-label="Refresh" onClick={()=>reload(n=>n+1)}><RefreshCw size={15}/></button>}
        <button className={iconButton} aria-label="Close files" onClick={onClose}><X size={18}/></button>
      </header>
      {playing ? <div className="flex-1 min-h-0 bg-black flex items-center justify-center">
        {failed ? <p className="p-6 text-white">This file could not play here. Use Show in Explorer to open it in another player.</p> :
          <video className="w-full h-full object-contain" controls autoPlay onError={()=>setFailed(true)}
            src={'sdc-media://local/?path='+encodeURIComponent(playing)}/>}
      </div> : <div className="flex min-h-0 flex-1">
        <nav aria-label="File categories" className="w-44 lg:w-52 shrink-0 bg-carbon-900/60 border-r border-[var(--hairline)] p-2 space-y-1 overflow-y-auto">
          {groups.map(([key,label,Icon])=><button key={key} aria-pressed={key===group} onClick={()=>reset(key)}
            className={'flex items-center gap-2 rounded-lg w-full px-2.5 py-3 text-left '+(group===key?'bg-signal-500/15 font-semibold text-signal-500':'text-ink-2 hover:bg-carbon-800')}>
            <Icon size={15}/><span className="flex-1">{label}</span>
            <span className="font-mono text-[10px]">{files?.filter(f=>f.group===key).length}</span>
          </button>)}
        </nav>
        <section className="flex-1 min-w-0 flex flex-col p-4 gap-3">
          <div className="flex gap-2 items-center">
            <label className="flex gap-2 items-center bg-carbon-900 rounded-lg border border-[var(--hairline)] px-3 py-2 min-w-0 flex-1">
              <Search size={14} className="text-ink-muted"/>
              <input type="search" value={query} aria-label="Find files" placeholder={'Search '+selected[1].toLowerCase()}
                className="bg-transparent outline-none flex-1 min-w-0" onChange={e=>{setQuery(e.target.value);setPage(0);}}/>
            </label>
            {group==='exports' && <button onClick={link} className="flex items-center gap-1.5 rounded-lg px-3 py-2 bg-signal-500 text-signal-fg font-semibold">
              <Link2 size={14}/> Link existing videos
            </button>}
          </div>
          {message && <p role="status" className="text-ink-2 break-all select-text">{message}</p>}
          {!visible.length ? <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-ink-2">
            {React.createElement(selected[2],{size:32,className:"mb-4 text-ink-muted"})}
            <p className="max-w-sm leading-5">{!files ? (message?'':'Loading files…') : query ? 'No matching files in this category.' : selected[3]}</p>
          </div> :
          <ul key={group+current} className="min-h-0 overflow-y-auto sidebar-scroll flex-1">
            {visible.slice(start,start+pageSize).map(row=><FileRow key={row.filePath+row.updatedAt} row={row} report={setMessage}
              play={()=>{setFailed(false);setPlaying(row.filePath);}}
              unlink={async()=>{
                try {await window.shutdacut!.unlinkExport(snapshot.target,row.filePath);reload(n=>n+1);}
                catch {setMessage('Could not remove this link.');}
              }}/>)}
          </ul>}
          <footer className="flex items-center justify-between text-ink-2 text-[11px]">
            <span>{group==='backups' ? 'Recover copy creates a separate editable project.' : group==='sources' ?
              'Show in Explorer opens the original folder.' : group==='exports' ? 'Frame rates are averages measured from each video.' : selected[1]}</span>
            {pages>1 && <div className="flex items-center gap-2">
              <button className={iconButton} disabled={!current} aria-label="Previous page" onClick={()=>setPage(current-1)}><ChevronLeft size={15}/></button>
              {current+1} / {pages}
              <button className={iconButton} disabled={current+1>=pages} aria-label="Next page" onClick={()=>setPage(current+1)}><ChevronRight size={15}/></button>
            </div>}
          </footer>
        </section>
      </div>}
    </div>
  </dialog>,document.body);
}
