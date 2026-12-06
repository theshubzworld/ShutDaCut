import React, { useMemo, useState } from 'react';
import {
  Film,
  Folder,
  Image as ImageIcon,
  Loader2,
  Music,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type { MediaKind } from '../../shared/types';
import { useEditorStore } from '../store/editorStore';
import { EffectsLibrary } from './EffectsLibrary';

function formatDur(ms: number): string {
  const s = Math.max(0, ms / 1000);
  const m = Math.floor(s / 60);
  const rem = Math.floor(s % 60);
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export const MediaPool: React.FC<{ width: number }> = ({ width }) => {
  const { assets, addAssets, removeAsset, addAssetToTimeline, addTextClip, pushToast } = useEditorStore();
  const [poolTab, setPoolTab] = useState<'media' | 'effects'>('media');
  const [filter, setFilter] = useState<'all' | MediaKind>('all');
  const [search, setSearch] = useState('');
  const [importing, setImporting] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const counts = useMemo(
    () => ({
      all: assets.length,
      video: assets.filter((a) => a.kind === 'video').length,
      audio: assets.filter((a) => a.kind === 'audio').length,
      image: assets.filter((a) => a.kind === 'image').length,
    }),
    [assets]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return assets.filter((a) => {
      if (filter !== 'all' && a.kind !== filter) return false;
      if (q && !a.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [assets, filter, search]);

  const importPaths = async (paths: string[]) => {
    if (!window.shutdacut || paths.length === 0) return;
    setImporting(true);
    try {
      const probed = await Promise.all(paths.map((p) => window.shutdacut!.probeMediaFile(p)));
      addAssets(probed);
      if (useEditorStore.getState().clips.length === 0 && probed[0]) {
        addAssetToTimeline(probed[0].id);
      }
      const proxied = probed.filter((p) => p.isProxied).length;
      pushToast(
        proxied > 0
          ? `Imported ${probed.length} (${proxied} auto-proxied for smooth playback)`
          : `Imported ${probed.length} file${probed.length > 1 ? 's' : ''}`,
        'success'
      );
    } catch (err) {
      pushToast(`Import failed: ${String(err)}`, 'error');
    } finally {
      setImporting(false);
    }
  };

  const handleImportClick = async () => {
    if (!window.shutdacut) {
      pushToast('Run inside Electron to import local media', 'info');
      return;
    }
    const paths = await window.shutdacut.pickMediaFiles();
    await importPaths(paths);
  };

  const handleSampleKit = async () => {
    if (!window.shutdacut) return;
    setGenerating(true);
    try {
      const samples = await window.shutdacut.generateSampleMedia();
      addAssets(samples);
      const hook = samples.find((s) => s.name.includes('Hook'));
      const broll = samples.find((s) => s.name.includes('Broll'));
      const beat = samples.find((s) => s.kind === 'audio');
      if (hook) addAssetToTimeline(hook.id, 'track-v1', 0);
      if (broll) addAssetToTimeline(broll.id, 'track-v2', 2400);
      if (beat) addAssetToTimeline(beat.id, 'track-a2', 0);
      addTextClip('The blend of speed and control.', 'minimal', 400, 2600);
      pushToast('Loaded sample reel + B-roll + music bed', 'success');
    } catch (err) {
      pushToast(`Sample kit error: ${String(err)}`, 'error');
    } finally {
      setGenerating(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (!window.shutdacut || e.dataTransfer.files.length === 0) return;
    const paths = Array.from(e.dataTransfer.files)
      .map((f) => window.shutdacut!.getPathForFile(f))
      .filter(Boolean);
    await importPaths(paths);
  };

  return (
    <aside
      style={{ width }}
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
      className={`h-full shrink-0 bg-carbon-850 flex flex-col overflow-hidden transition-colors ${
        dragOver ? 'ring-1 ring-inset ring-signal-500 bg-signal-500/5' : ''
      }`}
    >
      {/* Header */}
      <div className="h-9 px-2.5 border-b border-[var(--hairline)] flex items-center justify-between gap-1.5 shrink-0">
        <div className="flex items-center gap-1 min-w-0">
          <button
            type="button"
            onClick={() => setPoolTab('media')}
            className={`h-6 px-2 rounded text-[11px] font-semibold transition-colors ${
              poolTab === 'media'
                ? 'bg-carbon-800 text-[#F1F3F5] border border-[var(--hairline-strong)]'
                : 'text-[#9AA0AC] hover:text-[#F1F3F5]'
            }`}
          >
            Media
          </button>
          <button
            type="button"
            onClick={() => setPoolTab('effects')}
            className={`h-6 px-2 rounded text-[11px] font-semibold flex items-center gap-1 transition-colors ${
              poolTab === 'effects'
                ? 'bg-signal-500/18 text-signal-500 border border-signal-500/40'
                : 'text-[#9AA0AC] hover:text-[#F1F3F5]'
            }`}
          >
            <Sparkles className="w-3 h-3" />
            <span>Effects</span>
          </button>
        </div>
        {poolTab === 'media' && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={handleImportClick}
              disabled={importing}
              className="h-6 px-2 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[11px] font-medium text-[#F1F3F5] flex items-center gap-1 transition-colors"
              title="Import files from PC"
            >
              {importing ? <Loader2 className="w-3 h-3 animate-spin text-signal-500" /> : <Upload className="w-3 h-3 text-signal-500" />}
              <span>Import</span>
            </button>
            <button
              onClick={handleSampleKit}
              disabled={generating}
              className="h-6 px-1.5 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline)] text-[10px] font-medium text-[#9AA0AC] hover:text-[#F1F3F5] flex items-center gap-1 transition-colors"
              title="Generate test footage + beat via FFmpeg"
            >
              {generating ? <Loader2 className="w-3 h-3 animate-spin text-signal-500" /> : <Sparkles className="w-3 h-3 text-signal-500" />}
              <span>Demo</span>
            </button>
          </div>
        )}
      </div>

      {poolTab === 'effects' ? (
        <EffectsLibrary />
      ) : (
        <>
      {/* Search + Folder Bins */}
      <div className="p-2.5 space-y-2 border-b border-[var(--hairline)] shrink-0">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[#636976] absolute left-2 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search media…"
            className="w-full h-7 pl-7 pr-2 rounded bg-carbon-900 border border-[var(--hairline)] focus:border-signal-500/60 text-[11px] text-[#F1F3F5] placeholder-[#636976] outline-none"
          />
        </div>

        <div className="space-y-0.5 text-[11px]">
          {(
            [
              { id: 'all', label: 'All Media', count: counts.all, icon: Folder },
              { id: 'video', label: 'Footage', count: counts.video, icon: Film },
              { id: 'audio', label: 'Audio', count: counts.audio, icon: Music },
              { id: 'image', label: 'Graphics', count: counts.image, icon: ImageIcon },
            ] as const
          ).map((row) => {
            const Icon = row.icon;
            const active = filter === row.id;
            return (
              <button
                key={row.id}
                onClick={() => setFilter(row.id)}
                className={`w-full px-2 py-1 rounded flex items-center justify-between transition-colors ${
                  active
                    ? 'bg-carbon-750 text-[#F1F3F5] font-medium'
                    : 'text-[#9AA0AC] hover:bg-carbon-800 hover:text-[#F1F3F5]'
                }`}
              >
                <span className="flex items-center gap-2">
                  <Icon className={`w-3.5 h-3.5 ${active ? 'text-signal-500' : 'text-[#636976]'}`} />
                  <span>{row.label}</span>
                </span>
                <span className="text-[10px] font-mono text-[#636976] tabular-nums">{row.count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Permanent Drag & Drop Strip + 2-Column Thumbnail Grid */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5">
        <button
          type="button"
          onClick={handleImportClick}
          className={`w-full py-2.5 px-3 rounded border border-dashed text-center transition-colors flex items-center justify-center gap-2 ${
            dragOver
              ? 'border-signal-500 bg-signal-500/15 text-signal-500'
              : 'border-[var(--hairline-strong)] bg-carbon-900/50 hover:border-signal-500/60 text-[#9AA0AC]'
          }`}
        >
          <Upload className="w-3.5 h-3.5 text-signal-500 shrink-0" />
          <span className="text-[11px] font-medium">
            {dragOver ? 'Drop files to import' : 'Drop files here or click to browse'}
          </span>
        </button>

        {filtered.length === 0 ? (
          <div className="py-6 text-center space-y-1">
            <p className="text-[11px] font-medium text-[#9AA0AC]">No {filter === 'all' ? 'media' : filter} yet</p>
            <p className="text-[10px] text-[#636976]">
              Drag MP4/MOV/MP3/PNG from Explorer or click <strong className="text-[#9AA0AC]">Demo</strong>.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {filtered.map((asset) => (
              <div
                key={asset.id}
                draggable
                onDragStart={(e) => e.dataTransfer.setData('application/x-shutdacut-asset', asset.id)}
                onDoubleClick={() => addAssetToTimeline(asset.id)}
                className="group rounded bg-carbon-800 border border-[var(--hairline)] hover:border-signal-500/60 overflow-hidden transition-colors cursor-grab active:cursor-grabbing"
              >
                <div className="relative aspect-[16/10] bg-carbon-950 flex items-center justify-center overflow-hidden">
                  {asset.thumbnailDataUrl ? (
                    <img
                      src={asset.thumbnailDataUrl}
                      alt={asset.name}
                      className="w-full h-full object-cover"
                    />
                  ) : asset.kind === 'audio' ? (
                    <div className="w-full h-full px-2 flex items-center gap-[1.5px]">
                      {(asset.waveformPeaks.length > 0 ? asset.waveformPeaks.slice(0, 32) : Array(24).fill(0.35)).map(
                        (p, idx) => (
                          <div
                            key={idx}
                            className="flex-1 bg-emerald-400/70 rounded-sm"
                            style={{ height: `${Math.max(10, Math.round(p * 74))}%` }}
                          />
                        )
                      )}
                    </div>
                  ) : (
                    <ImageIcon className="w-5 h-5 text-[#636976]" />
                  )}

                  {asset.isProxied && (
                    <span className="absolute top-1 left-1 px-1 py-0.5 rounded bg-black/80 text-[8px] font-mono text-signal-400 uppercase">
                      Proxy
                    </span>
                  )}

                  <span className="absolute bottom-1 right-1 px-1 py-0.5 rounded bg-black/80 text-[9px] font-mono text-[#F1F3F5] tabular-nums">
                    {formatDur(asset.durationMs)}
                  </span>

                  <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-1.5">
                    <button
                      onClick={() => addAssetToTimeline(asset.id)}
                      className="h-6 px-2 rounded bg-signal-500 hover:bg-signal-400 text-[#0C0D0F] text-[10px] font-bold flex items-center gap-0.5"
                      title="Append to timeline"
                    >
                      <Plus className="w-3 h-3" /> Add
                    </button>
                    <button
                      onClick={() => removeAsset(asset.id)}
                      className="w-6 h-6 rounded bg-black/80 hover:bg-rose-600 text-white grid place-items-center"
                      title="Remove from bin"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                <div className="px-1.5 py-1 flex items-center gap-1">
                  <span className="text-[10px] font-mono text-[#9AA0AC] truncate flex-1" title={asset.name}>
                    {asset.name}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
        </>
      )}
    </aside>
  );
};
