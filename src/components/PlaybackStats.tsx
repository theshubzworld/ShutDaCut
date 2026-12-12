import React, {useEffect, useState} from 'react';
import {Activity, RotateCcw, X} from 'lucide-react';
import {PlaybackMeter} from '../engine/playbackMeter';

export function PlaybackStats({meter,projectId,playing}:{meter:React.MutableRefObject<PlaybackMeter|null>;projectId:string;playing:boolean}) {
  const [open,setOpen]=useState(false);
  const [report,setReport]=useState(()=>new PlaybackMeter().report());
  function reset() {
    meter.current=new PlaybackMeter();
    setReport(meter.current.report());
  }
  useEffect(()=>{
    if (!open) return;
    reset();
    let lastFrame=0;
    const timer=window.setInterval(()=>{
      if (meter.current && lastFrame!==meter.current.frameCount) {
        const next=meter.current.report();
        lastFrame=next.frame;
        setReport(next);
      }
    },500);
    return ()=>{window.clearInterval(timer);meter.current=null;};
  },[open,projectId]);
  const dropped=report.rows.reduce((n,row)=>n+row.dropped,0);
  return <>
    <button type="button" onClick={()=>setOpen(!open)} aria-label="Playback diagnostics" aria-expanded={open}
      className={'flex items-center gap-1 text-[10px] rounded px-1.5 h-5 shrink-0 '+(open?'bg-signal-500 text-signal-fg':'bg-carbon-800 text-ink-2 hover:text-ink')}
      title="Playback diagnostics · dropped frames and source timing"><Activity size={13}/><span className="hidden xl:inline">Stats</span></button>
    {open && <aside className="absolute top-10 left-2 z-40 w-[min(350px,95%)] max-h-[80%] overflow-y-auto sidebar-scroll bg-carbon-900/95 border border-[var(--hairline-strong)] rounded-xl shadow-xl text-[11px] text-ink p-3 space-y-2">
      <div className="flex items-center gap-2">
        <strong className="flex-1">Playback diagnostics</strong>
        <button title="Reset measurements" aria-label="Reset measurements" onClick={reset}><RotateCcw size={13}/></button>
        <button title="Close" aria-label="Close diagnostics" onClick={()=>setOpen(false)}><X size={15}/></button>
      </div>
      <div className="text-ink-2">{report.draws ? <>
        <span className={dropped?'text-amber-400':'text-signal-500'}>{report.rows.some(r=>r.supported)?dropped+' dropped':'Drops unavailable'}</span>
        {' · '}{report.fps.toFixed(1)} monitor updates/s<br/>
        Draw time {report.averageMs.toFixed(1)} ms avg · {report.peakMs.toFixed(1)} ms peak
      </> : 'Play the timeline to measure this session.'}</div>
      {report.rows.map(row=><div key={row.key} className="pt-2 border-t border-[var(--hairline)]">
        <div className="flex items-center gap-2"><span className="truncate flex-1 font-medium" title={row.name}>{row.name}</span>
          <span className="text-signal-500">{row.proxy?'Proxy':'Original'} {row.width>0 && row.width+'×'+row.height}</span></div>
        <div className="text-ink-2 tabular-nums">{playing && row.last===report.frame?row.state:'Last sample'} · {row.supported?row.dropped+' / '+row.total+' dropped':'Drops unavailable'}<br/>
          {Math.round(row.waitMs)} ms waiting · {row.driftMs} ms sync difference</div>
      </div>)}
      <p className="text-ink-muted text-[10px]">Counts active source frames reported by Chromium. Monitor updates include repeated frames. Draw time measures CPU work.</p>
    </aside>}
  </>;
}
