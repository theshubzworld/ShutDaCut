import React, {useState} from 'react';
import {Bookmark, Trash2} from 'lucide-react';
import type {UpscaleCapabilities} from '../../shared/types';
import {aiReady, deliverySettings, readPresets, type DeliverySettings, type SavedDelivery} from '../engine/exportPresets';

const storage='shutdacut.delivery-presets.v1';
export function SavedPresets({settings,apply,disabled,caps}:{
  settings:DeliverySettings;apply:(next:DeliverySettings)=>void;disabled:boolean;caps:UpscaleCapabilities|null
}) {
  const [rows,setRows]=useState(()=>{try{return readPresets(localStorage.getItem(storage));}catch{return [];}});
  const [name,setName]=useState('');
  const [message,setMessage]=useState('');
  const [removing,setRemoving]=useState('');
  const label=name.trim();
  const match=rows.find(r=>r.name.toLowerCase()===label.toLowerCase());
  function persist(next:SavedDelivery[],status:string) {
    try {
      localStorage.setItem(storage,JSON.stringify(next));
      setRows(next);setMessage(status);setName('');setRemoving('');
    } catch {setMessage('Could not save presets on this device.');}
  }
  function save() {
    const clean=deliverySettings.safeParse(settings);
    if (!clean.success) {setMessage('Check the resolution, frame rate and bitrate before saving.');return;}
    if (label) persist([{name:label,settings:clean.data},...rows.filter(r=>r!==match)],'Saved '+label);
  }
  return <details className="rounded-lg border border-[var(--hairline-strong)] bg-carbon-900/50 text-xs">
    <summary className="cursor-pointer px-3 py-2 text-ink font-medium">My export presets · {rows.length}</summary>
    <div className="px-3 pb-3 space-y-2">
      {rows.map(row=>{
        const s=row.settings;
        const available=aiReady(s.aiEnhance,caps);
        return <div key={row.name} className="flex items-center gap-2 border-t border-[var(--hairline)] pt-2">
          <div className="min-w-0 flex-1">
            <p className="truncate text-ink" title={row.name}>{row.name}</p>
            <p className="text-[10px] text-ink-2">{s.width}×{s.height} · {s.fps} fps · {s.codec.toUpperCase()} {s.aiEnhance!=='none' && '· '+s.aiEnhance}
              {!available && <span className="text-amber-400"> · AI engine unavailable</span>}</p>
          </div>
          <button type="button" disabled={disabled || !available} className="text-signal-500 disabled:opacity-40"
            onClick={()=>{apply(s);setName(row.name);setMessage('Loaded '+row.name);setRemoving('');}}>Load</button>
          <button type="button" disabled={disabled} aria-label={'Remove '+row.name} className="p-1 text-ink-2 hover:text-red-400"
            onClick={()=>removing===row.name?persist(rows.filter(r=>r!==row),'Removed '+row.name):setRemoving(row.name)}
            onBlur={()=>setRemoving('')}>{removing===row.name?'Confirm':<Trash2 size={14}/>}</button>
        </div>;
      })}
      <div className="flex gap-2">
        <input className="px-2 py-1.5 rounded bg-carbon-800 text-ink flex-1 min-w-0" aria-label="Preset name" placeholder="Name these settings" disabled={disabled}
          maxLength={64} value={name} onChange={e=>{setName(e.target.value);setMessage('');}}/>
        <button type="button" onClick={save} disabled={disabled || !label}
          className="flex gap-1 items-center rounded px-2 py-1 bg-signal-500 text-signal-fg disabled:opacity-40"><Bookmark size={13}/>{match?'Update':'Save'}</button>
      </div>
      <p className="text-[10px] text-ink-2" role="status">{message || 'Saves encoding, audio and AI settings on this device. File paths and timeline ranges stay separate.'}</p>
    </div>
  </details>;
}
