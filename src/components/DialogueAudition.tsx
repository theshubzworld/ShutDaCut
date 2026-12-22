import React, {useEffect, useRef, useState} from 'react';
import {Headphones, Square} from 'lucide-react';
import type { TimelineClip } from '../../shared/types';
import {sourceOffsetMs} from '../../shared/speedCurves';
import {getPlayheadMs} from '../engine/playheadClock';
import {useEditorStore} from '../store/editorStore';

type Session = { context:AudioContext; gains:GainNode[] };
export function DialogueAudition({clip,file}:{clip:TimelineClip;file:string}) {
  const session = useRef<Session | null>(null);
  const [active,setActive] = useState<'idle'|'loading'|'playing'>('idle');
  const [wet,setWet] = useState(false);
  const [error,setError] = useState('');
  const busy = useEditorStore(s=>s.isPlaying || s.isExporting);
  const denoise = clip.audioFx?.denoiseStrength || 0;

  function finish(current:Session | null) {
    if (!current || session.current!==current) return;
    session.current=null;
    void current.context.close().catch(()=>{});
    setActive('idle');
  }
  useEffect(()=>{
    setError('');
    return ()=>finish(session.current);
  },[busy,file,clip.id,clip.sourceStartMs,clip.durationMs,clip.timelineStartMs,clip.speed,clip.speedCurve,clip.curveWindow,denoise]);

  function compare(after:boolean) {
    setWet(after);
    const current=session.current;
    if (!current) return;
    current.gains.forEach((node,i)=>{
      const now=current.context.currentTime;
      node.gain.cancelScheduledValues(now);
      node.gain.setTargetAtTime(i===Number(after)?1:0,now,0.008);
    });
  }

  async function listen(after:boolean) {
    if (session.current) {compare(after);return;}
    if (!window.shutdacut || busy) return;
    setWet(after);
    setError('');
    setActive('loading');
    let current:Session | null=null;
    try {
      const context=new AudioContext();
      current={context,gains:[]};
      session.current=current;
      const local=getPlayheadMs()-clip.timelineStartMs;
      const offset=sourceOffsetMs(clip,local>=0 && local<clip.durationMs ? local : 0);
      const length=sourceOffsetMs(clip,clip.durationMs)-offset;
      const rawStartMs=clip.sourceStartMs+offset;
      const srcDur=Math.max(1,clip.sourceDurationMs);
      const startMs=clip.loop && srcDur>1 ? rawStartMs%srcDur : rawStartMs;
      const availDur=clip.loop && srcDur>1 ? Math.max(250,Math.min(length,srcDur-startMs)) : length;
      const [bytes]=await Promise.all([
        window.shutdacut.dialogueSample({filePath:file,startMs,durationMs:Math.min(availDur,6000),denoise}),
        context.resume()
      ]);
      if (session.current!==current) return;
      const samples=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
      const buffer=context.createBuffer(2,Math.floor(bytes.byteLength/4),48000);
      const source=context.createBufferSource();
      source.buffer=buffer;
      const split=context.createChannelSplitter(2);
      source.connect(split);
      for (let c=0;c<2;c++) {
        const channel=buffer.getChannelData(c);
        for (let i=0;i<channel.length;i++) channel[i]=samples.getInt16(i*4+c*2,true)/32768;
        const gain=context.createGain();
        gain.gain.value=Number(after)===c ? 1 : 0;
        current.gains.push(gain);
        split.connect(gain,c);
        gain.connect(context.destination);
      }
      source.onended=()=>finish(current);
      source.start();
      setActive('playing');
    } catch (err) {
      if (session.current!==current) return;
      finish(current);
      setActive('idle');
      setError('Could not audition this source. Check that it has readable audio.');
    }
  }
  return <div className="mt-2 rounded-lg border border-[var(--hairline)] p-2.5 bg-carbon-900/60 space-y-2">
    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-ink">
      <Headphones size={13}/> Compare dialogue
    </div>
    <div className="flex gap-1">
      {['A · Original','B · Polished'].map((label,i)=><button key={i} type="button"
        disabled={busy || active==='loading'} aria-pressed={active!=='idle' && wet===!!i}
        onClick={()=>void listen(!!i)}
        className="flex-1 px-1 py-1.5 rounded text-[10px] font-medium bg-carbon-750 text-ink aria-pressed:bg-signal-500 aria-pressed:text-signal-fg disabled:opacity-50">{label}</button>)}
      <button type="button" aria-label="Stop comparison" disabled={active==='idle'} onClick={()=>finish(session.current)}
        className="p-1.5 rounded text-ink-2 hover:bg-carbon-750 disabled:opacity-40"><Square size={12}/></button>
    </div>
    <p role="status" className="text-[10px] leading-relaxed text-ink-2">{error || (busy ? 'Pause playback or finish exporting to compare.' : active==='loading' ? 'Preparing both samples…' :
      active==='playing' ? 'Switch A/B as you listen. Use Studio Voice Polish above to apply.' :
      'Listen to up to 6 seconds from the playhead or clip start. B uses Voice Polish and current denoise. Mono, source speed.')}</p>
  </div>;
}
