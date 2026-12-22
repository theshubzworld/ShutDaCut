import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Film,
  Flag,
  Folder,
  FolderSearch,
  Image as ImageIcon,
  Link2,
  Loader2,
  Music,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Type,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import type { MediaAsset, MediaKind, ReviewFlagType } from '../../shared/types';
import { importMediaPathsBatched, type BatchImportProgress } from '../engine/batchImport';
import { useEditorStore } from '../store/editorStore';
import { EffectsLibrary } from './EffectsLibrary';
import { DuotoneEffects, DuotoneFolder, DuotoneMedia, DuotoneTitles } from './StudioIcons';
import { TitlesLibrary } from './TitlesLibrary';

function formatDur(ms: number): string {
  const s = Math.max(0, ms / 1000);
  const m = Math.floor(s / 60);
  const rem = Math.floor(s % 60);
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export const MediaPool: React.FC<{ width: number }> = ({ width }) => {
  const {
    assets,
    addAssets,
    removeAsset,
    addAssetToTimeline,
    addTextClip,
    pushToast,
    autoProxy4k,
    setAutoProxy4k,
    updateAssetPreviewUrl,
    relinkAssetFiles,
    setAssetReviewFlag,
  } = useEditorStore();
  const [poolTab, setPoolTab] = useState<'media' | 'titles' | 'effects' | 'assets'>('media');
  const [missingPaths, setMissingPaths] = useState<Set<string>>(new Set());
  const [buildingProxies, setBuildingProxies] = useState(false);
  const [relinking, setRelinking] = useState(false);
  const [assetMenu, setAssetMenu] = useState<{ x: number; y: number; assetId: string } | null>(null);
  const [assetNoteDraft, setAssetNoteDraft] = useState('');

  const ASSET_FLAGS: ReadonlyArray<{ id: ReviewFlagType; label: string; short: string; badge: string; btn: string }> = [
    { id: 'remove', label: 'Remove', short: 'REMOVE', badge: 'bg-rose-500 text-white', btn: 'bg-rose-500/20 hover:bg-rose-500/35 text-rose-300 border-rose-500/50' },
    { id: 'replace', label: 'Replace', short: 'REPLACE', badge: 'bg-amber-400 text-[#0C0D0F]', btn: 'bg-amber-500/20 hover:bg-amber-500/35 text-amber-300 border-amber-500/50' },
    { id: 'ai_edit', label: 'AI Edit', short: 'AI FIX', badge: 'bg-purple-400 text-[#0C0D0F]', btn: 'bg-purple-500/20 hover:bg-purple-500/35 text-purple-300 border-purple-500/50' },
    { id: 'review', label: 'Note', short: 'NOTE', badge: 'bg-yellow-300 text-[#0C0D0F]', btn: 'bg-yellow-500/20 hover:bg-yellow-500/35 text-yellow-200 border-yellow-400/50' },
    { id: 'keep', label: 'Keep', short: 'HERO', badge: 'bg-emerald-400 text-[#0C0D0F]', btn: 'bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-300 border-emerald-500/50' },
  ];

  useEffect(() => {
    if (!assetMenu) return;
    const close = () => setAssetMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAssetMenu(null);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [assetMenu]);

  // Check for offline/moved media whenever assets list changes (e.g. opening a saved project)
  useEffect(() => {
    let cancelled = false;
    const paths = Array.from(new Set(assets.map((a) => a.filePath).filter(Boolean)));
    if (paths.length === 0 || !window.shutdacut?.checkMissingMedia) {
      setMissingPaths(new Set());
      return;
    }
    window.shutdacut
      .checkMissingMedia(paths)
      .then((missing) => {
        if (!cancelled) setMissingPaths(new Set(missing));
      })
      .catch(() => {
        if (!cancelled) setMissingPaths(new Set());
      });
    return () => {
      cancelled = true;
    };
  }, [assets]);

  const unproxiedHeavyVideos = useMemo(
    () =>
      assets.filter(
        (a) =>
          a.kind === 'video' &&
          !a.isProxied &&
          !missingPaths.has(a.filePath) &&
          (Math.max(a.width || 0, a.height || 0) >= 2560 || (a.fps || 0) >= 90 || a.isHdr)
      ),
    [assets, missingPaths]
  );

  const missingAssets = useMemo(
    () => assets.filter((a) => missingPaths.has(a.filePath)),
    [assets, missingPaths]
  );

  const handleBuildMissingProxies = async () => {
    if (!window.shutdacut || buildingProxies || unproxiedHeavyVideos.length === 0) return;
    setBuildingProxies(true);
    let built = 0;
    try {
      for (const asset of unproxiedHeavyVideos) {
        try {
          const res = await window.shutdacut.createPreviewProxy(asset.filePath, {
            isHdr: asset.isHdr,
            colorTransfer: asset.colorTransfer,
          });
          if (res?.previewUrl) {
            updateAssetPreviewUrl(asset.id, res.previewUrl);
            built += 1;
          }
        } catch {
          // continue remaining
        }
      }
      if (built > 0) {
        pushToast(`Built ${built} fast 720p NVENC edit prox${built === 1 ? 'y' : 'ies'}`, 'success');
      }
    } finally {
      setBuildingProxies(false);
    }
  };

  const handleRelinkSingle = async (asset: MediaAsset) => {
    if (!window.shutdacut?.pickRelinkFile || relinking) return;
    setRelinking(true);
    try {
      const picked = await window.shutdacut.pickRelinkFile(asset.filePath);
      if (!picked) return;
      const fresh = await window.shutdacut.probeMediaFile(picked, { autoProxy4k });
      relinkAssetFiles({ [asset.id]: fresh });
      pushToast(`Relinked ${asset.name}`, 'success');
    } catch (err) {
      pushToast(`Relink failed: ${String(err)}`, 'error');
    } finally {
      setRelinking(false);
    }
  };

  const handleScanFolderRelink = async () => {
    if (!window.shutdacut?.scanFolderForMissing || missingAssets.length === 0 || relinking) return;
    setRelinking(true);
    try {
      const matchedByOldPath = await window.shutdacut.scanFolderForMissing(
        missingAssets.map((a) => a.filePath)
      );
      const entries = Object.entries(matchedByOldPath || {});
      if (entries.length === 0) {
        pushToast('No matching filenames found in that folder', 'info');
        return;
      }
      const relinkedMap: Record<string, MediaAsset> = {};
      for (const asset of missingAssets) {
        const newPath = matchedByOldPath[asset.filePath];
        if (!newPath) continue;
        try {
          relinkedMap[asset.id] = await window.shutdacut.probeMediaFile(newPath, { autoProxy4k });
        } catch {
          // skip unreadable
        }
      }
      const count = relinkAssetFiles(relinkedMap);
      if (count > 0) {
        pushToast(`Auto-relinked ${count} offline file${count === 1 ? '' : 's'}`, 'success');
      }
    } catch (err) {
      pushToast(`Folder relink error: ${String(err)}`, 'error');
    } finally {
      setRelinking(false);
    }
  };

  useEffect(() => {
    const onOpenTitles = () => setPoolTab('titles');
    const onOpenAssets = () => setPoolTab('assets');
    window.addEventListener('shutdacut:open-titles-tab', onOpenTitles);
    window.addEventListener('shutdacut:open-assets-tab', onOpenAssets);
    return () => {
      window.removeEventListener('shutdacut:open-titles-tab', onOpenTitles);
      window.removeEventListener('shutdacut:open-assets-tab', onOpenAssets);
      importAbortRef.current?.abort();
    };
  }, []);
  const [filter, setFilter] = useState<'all' | MediaKind>('all');
  const [search, setSearch] = useState('');
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<BatchImportProgress | null>(null);
  const importAbortRef = useRef<AbortController | null>(null);
  const [generating, setGenerating] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const dragDepthRef = useRef(0);

  const isExternalFileDrag = (e: React.DragEvent): boolean => {
    const types = Array.from(e.dataTransfer?.types || []);
    return types.includes('Files') && !types.includes('application/x-shutdacut-asset');
  };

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
    importAbortRef.current?.abort();
    const ac = new AbortController();
    importAbortRef.current = ac;
    const startProjectId = useEditorStore.getState().projectId;
    setImporting(true);
    let addedFirstToTimeline = false;
    try {
      const res = await importMediaPathsBatched(paths, {
        concurrency: 3,
        signal: ac.signal,
        onProgress: setImportProgress,
        onBatchImported: (batch) => {
          const cur = useEditorStore.getState();
          if (cur.projectId !== startProjectId) {
            ac.abort();
            return;
          }
          if (!addedFirstToTimeline && cur.clips.length === 0 && batch[0]) {
            addedFirstToTimeline = true;
            addAssetToTimeline(batch[0].id);
          }
        },
      });
      if (res.imported.length === 0 && res.skippedDuplicates > 0) {
        pushToast(`Already in Media Pool (${res.skippedDuplicates} skipped)`, 'info');
      } else if (res.cancelled) {
        pushToast(`Import stopped — kept ${res.imported.length} imported file${res.imported.length === 1 ? '' : 's'}`, 'info');
      } else {
        const proxied = res.imported.filter((p) => p.isProxied).length;
        const suffix =
          res.failed > 0
            ? ` (${res.failed} unreadable skipped)`
            : res.lightweight
              ? ' · Fast bulk mode (proxies build on timeline)'
              : proxied > 0
                ? ` (${proxied} auto-proxied)`
                : '';
        pushToast(
          `Imported ${res.imported.length} file${res.imported.length === 1 ? '' : 's'}${suffix}`,
          'success'
        );
      }
    } catch (err) {
      pushToast(`Import failed: ${String(err)}`, 'error');
    } finally {
      if (importAbortRef.current === ac) {
        importAbortRef.current = null;
      }
      setImporting(false);
      setImportProgress(null);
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
    dragDepthRef.current = 0;
    setDragOver(false);
    if (!window.shutdacut || !isExternalFileDrag(e) || e.dataTransfer.files.length === 0) return;
    const paths = Array.from(e.dataTransfer.files)
      .map((f) => window.shutdacut!.getPathForFile(f))
      .filter(Boolean);
    await importPaths(paths);
  };

  return (
    <aside
      style={{ width }}
      onDragEnter={(e) => {
        if (!isExternalFileDrag(e)) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        if (!dragOver) setDragOver(true);
      }}
      onDragOver={(e) => {
        if (!isExternalFileDrag(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!isExternalFileDrag(e)) return;
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        const related = e.relatedTarget as Node | null;
        if (dragDepthRef.current === 0 || (related && !e.currentTarget.contains(related))) {
          dragDepthRef.current = 0;
          setDragOver(false);
        }
      }}
      onDrop={handleDrop}
      className={`relative h-full shrink-0 studio-panel flex flex-col transition-colors ${
        dragOver ? 'ring-1 ring-inset ring-signal-500 bg-signal-500/5' : ''
      }`}
    >
      {dragOver && (
        <div className="pointer-events-none absolute inset-2 z-30 rounded-lg border-2 border-dashed border-signal-500 bg-carbon-950/85 backdrop-blur-[2px] flex flex-col items-center justify-center gap-2 text-signal-400 shadow-lg">
          <Upload className="w-6 h-6" />
          <span className="text-xs font-semibold">Drop files to import</span>
        </div>
      )}
      {/* Header — Clean Full-Width 4-Tab Segmented Switcher */}
      <div className="h-9 px-2 border-b border-[var(--hairline)] flex items-center shrink-0">
        <div className="w-full grid grid-cols-4 gap-0.5 bg-carbon-900 p-0.5 rounded border border-[var(--hairline)]">
          <button
            type="button"
            onClick={() => setPoolTab('media')}
            title="Project Media Pool (footage, audio & images)"
            className={`h-6 px-1 rounded text-[10px] font-display font-semibold flex items-center justify-center gap-1 transition-colors min-w-0 ${
              poolTab === 'media'
                ? 'bg-carbon-750 text-ink shadow-sm'
                : 'text-ink-2 hover:text-ink'
            }`}
          >
            <DuotoneMedia className="w-3 h-3 shrink-0" />
            <span className="truncate">Media</span>
            {assets.length > 0 && (
              <span className="text-[8.5px] font-mono opacity-65 tabular-nums shrink-0">{assets.length}</span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setPoolTab('titles')}
            title="Motion Titles & Kinetic Text Templates"
            className={`h-6 px-1 rounded text-[10px] font-display font-semibold flex items-center justify-center gap-1 transition-colors min-w-0 ${
              poolTab === 'titles'
                ? 'bg-signal-500/18 text-signal-500 border border-signal-500/40'
                : 'text-ink-2 hover:text-ink'
            }`}
          >
            <DuotoneTitles className="w-3 h-3 shrink-0" />
            <span className="truncate">Titles</span>
          </button>
          <button
            type="button"
            onClick={() => setPoolTab('effects')}
            title="Built-in 3D LUTs, GPU FX, Transitions & Split-Screens"
            className={`h-6 px-1 rounded text-[10px] font-display font-semibold flex items-center justify-center gap-1 transition-colors min-w-0 ${
              poolTab === 'effects'
                ? 'bg-signal-500/18 text-signal-500 border border-signal-500/40'
                : 'text-ink-2 hover:text-ink'
            }`}
          >
            <DuotoneEffects className="w-3 h-3 shrink-0" />
            <span className="truncate">Effects</span>
          </button>
          <button
            type="button"
            onClick={() => setPoolTab('assets')}
            title="Local Asset Pack (Custom LUTs, Overlays, Stickers, SFX & Music)"
            className={`h-6 px-1 rounded text-[10px] font-display font-semibold flex items-center justify-center gap-1 transition-colors min-w-0 ${
              poolTab === 'assets'
                ? 'bg-signal-500/18 text-signal-500 border border-signal-500/40'
                : 'text-ink-2 hover:text-ink'
            }`}
          >
            <DuotoneFolder className="w-3 h-3 shrink-0" />
            <span className="truncate">Assets</span>
          </button>
        </div>
      </div>

      {poolTab === 'effects' ? (
        <EffectsLibrary mode="effects" />
      ) : poolTab === 'assets' ? (
        <EffectsLibrary mode="assets" />
      ) : poolTab === 'titles' ? (
        <TitlesLibrary />
      ) : (
        <>
      {/* Actions + Search + Compact Filter Bins */}
      <div className="p-2.5 space-y-2 border-b border-[var(--hairline)] shrink-0">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-1.5">
          <button
            type="button"
            onClick={handleImportClick}
            disabled={importing}
            className="h-7 px-2.5 rounded bg-signal-500 hover:bg-signal-400 disabled:opacity-50 text-[#0C0D0F] text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors"
            title="Import video, audio, or image files from your PC"
          >
            {importing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <Upload className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="truncate">
              {importing && importProgress
                ? `Importing ${importProgress.done}/${importProgress.total}…`
                : 'Import Media'}
            </span>
          </button>
          {importing ? (
            <button
              type="button"
              onClick={() => importAbortRef.current?.abort()}
              className="h-7 px-2 rounded bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-[10px] font-semibold text-rose-300 flex items-center gap-1 transition-colors shrink-0"
              title="Stop importing remaining files"
            >
              <X className="w-3 h-3" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleSampleKit}
              disabled={generating}
              className="h-7 px-2 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[10px] font-medium text-[#9AA0AC] hover:text-[#F1F3F5] flex items-center gap-1 transition-colors shrink-0"
              title="Generate test footage + beat via FFmpeg"
            >
              {generating ? (
                <Loader2 className="w-3 h-3 animate-spin text-signal-500" />
              ) : (
                <Sparkles className="w-3 h-3 text-signal-500" />
              )}
              <span>Demo</span>
            </button>
          )}
        </div>

        {importing && importProgress && importProgress.total > 1 && (
          <div className="space-y-1">
            <div className="h-1.5 w-full rounded-full bg-carbon-900 overflow-hidden border border-[var(--hairline)]">
              <div
                className="h-full bg-signal-500 transition-[width] duration-150"
                style={{ width: `${Math.round((importProgress.done / importProgress.total) * 100)}%` }}
              />
            </div>
            <p className="text-[9.5px] font-mono text-[#8A919E] flex justify-between">
              <span>{importProgress.lightweight ? 'Fast bulk import (3× safe)' : 'Analyzing media…'}</span>
              <span>
                {importProgress.done}/{importProgress.total}
              </span>
            </p>
          </div>
        )}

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

        <div className="flex items-center justify-between gap-1.5 pt-0.5">
          <button
            type="button"
            onClick={() => setAutoProxy4k(!autoProxy4k)}
            className={`h-6 px-2 rounded border text-[9.5px] font-medium flex items-center gap-1 transition-colors ${
              autoProxy4k
                ? 'bg-signal-500/15 border-signal-500/50 text-signal-400'
                : 'bg-carbon-900 border-[var(--hairline)] text-[#8A919E] hover:text-[#F1F3F5]'
            }`}
            title="Automatically prepare edit proxies for high-resolution, high-frame-rate, and hard-to-seek video. Exports use the original media."
          >
            <Zap className="w-2.5 h-2.5" />
            <span>Auto Proxy: {autoProxy4k ? 'ON' : 'OFF'}</span>
          </button>

          {unproxiedHeavyVideos.length > 0 && (
            <button
              type="button"
              onClick={handleBuildMissingProxies}
              disabled={buildingProxies}
              className="h-6 px-2 rounded bg-carbon-800 hover:bg-carbon-750 border border-signal-500/40 text-[9.5px] font-medium text-signal-400 flex items-center gap-1 transition-colors disabled:opacity-60"
              title="Build fast 720p edit proxies for unproxied 4K/5K/120fps/HDR clips now"
            >
              {buildingProxies ? (
                <Loader2 className="w-2.5 h-2.5 animate-spin" />
              ) : (
                <Zap className="w-2.5 h-2.5" />
              )}
              <span>Build ({unproxiedHeavyVideos.length})</span>
            </button>
          )}
        </div>

        {missingAssets.length > 0 && (
          <div className="p-2 rounded bg-amber-500/10 border border-amber-500/40 space-y-1.5">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold text-amber-300">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
              <span className="truncate">
                {missingAssets.length} Offline Media File{missingAssets.length === 1 ? '' : 's'}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleScanFolderRelink}
                disabled={relinking}
                className="flex-1 h-6 px-2 rounded bg-amber-500 hover:bg-amber-400 text-[#0C0D0F] text-[9.5px] font-bold flex items-center justify-center gap-1 disabled:opacity-60"
              >
                {relinking ? <Loader2 className="w-3 h-3 animate-spin" /> : <FolderSearch className="w-3 h-3" />}
                <span>Locate Folder</span>
              </button>
              <button
                type="button"
                onClick={() => handleRelinkSingle(missingAssets[0])}
                disabled={relinking}
                className="h-6 px-2 rounded bg-carbon-800 hover:bg-carbon-750 border border-amber-500/40 text-[9.5px] text-amber-200 flex items-center gap-1 disabled:opacity-60"
                title={`Relink ${missingAssets[0]?.name}`}
              >
                <Link2 className="w-3 h-3" />
                <span>Pick</span>
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-4 gap-1 text-[10px]">
          {(
            [
              { id: 'all', label: 'All', count: counts.all, icon: Folder },
              { id: 'video', label: 'Video', count: counts.video, icon: Film },
              { id: 'audio', label: 'Audio', count: counts.audio, icon: Music },
              { id: 'image', label: 'Image', count: counts.image, icon: ImageIcon },
            ] as const
          ).map((row) => {
            const active = filter === row.id;
            return (
              <button
                key={row.id}
                type="button"
                onClick={() => setFilter(row.id)}
                className={`h-6 px-1 rounded border flex items-center justify-center gap-1 transition-colors min-w-0 ${
                  active
                    ? 'bg-carbon-750 border-signal-500/50 text-[#F1F3F5] font-semibold'
                    : 'bg-carbon-900 border-[var(--hairline)] text-[#9AA0AC] hover:text-[#F1F3F5]'
                }`}
                title={`${row.label} (${row.count})`}
              >
                <span className="truncate">{row.label}</span>
                {row.count > 0 && (
                  <span className="text-[8.5px] font-mono opacity-65 tabular-nums">{row.count}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable Asset Grid (drop files anywhere on sidebar) */}
      <div className="flex-1 overflow-y-auto sidebar-scroll p-2.5 space-y-2.5">
        {filtered.length === 0 ? (
          <button
            type="button"
            onClick={handleImportClick}
            className="w-full py-8 px-3 rounded-md border border-dashed border-[var(--hairline-strong)] bg-carbon-900/45 hover:border-signal-500/60 transition-colors flex flex-col items-center justify-center text-center gap-1.5"
          >
            <Upload className="w-4 h-4 text-signal-500" />
            <p className="text-[11px] font-semibold text-[#F1F3F5]">
              {assets.length === 0 ? 'Drop footage here or click to import' : `No matching ${filter === 'all' ? 'media' : filter}`}
            </p>
            <p className="text-[10px] text-[#636976] leading-relaxed">
              {assets.length === 0
                ? 'MP4, MOV, WebM, MP3, WAV, PNG — or click Demo above.'
                : 'Try clearing search or switching filter.'}
            </p>
          </button>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {filtered.map((asset) => (
              <div
                key={asset.id}
                draggable
                onDragStart={(e) => e.dataTransfer.setData('application/x-shutdacut-asset', asset.id)}
                onDoubleClick={() => addAssetToTimeline(asset.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setAssetNoteDraft(asset.reviewNote || '');
                  const x = Math.min(e.clientX, window.innerWidth - 248);
                  const y = Math.min(e.clientY, window.innerHeight - 240);
                  setAssetMenu({ x: Math.max(8, x), y: Math.max(8, y), assetId: asset.id });
                }}
                style={{ contentVisibility: 'auto', containIntrinsicSize: '116px 104px' }}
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

                  {missingPaths.has(asset.filePath) ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRelinkSingle(asset);
                      }}
                      className="absolute top-1 left-1 z-20 px-1.5 py-0.5 rounded bg-rose-600/95 hover:bg-rose-500 text-[8px] font-mono font-bold text-white uppercase flex items-center gap-0.5 shadow"
                      title="File moved or missing — click to relink"
                    >
                      <Link2 className="w-2.5 h-2.5" /> Offline
                    </button>
                  ) : asset.isProxied ? (
                    <span className="absolute top-1 left-1 z-20 px-1 py-0.5 rounded bg-black/80 text-[8px] font-mono text-signal-400 uppercase pointer-events-none">
                      {autoProxy4k ? 'Proxy' : 'Orig'}
                    </span>
                  ) : null}

                  {asset.reviewFlag && (() => {
                    const fm = ASSET_FLAGS.find((f) => f.id === asset.reviewFlag);
                    return fm ? (
                      <span
                        className={`absolute top-1 right-1 z-20 px-1 py-0.5 rounded text-[8px] font-mono font-bold uppercase shadow pointer-events-none ${fm.badge}`}
                        title={asset.reviewNote || fm.label}
                      >
                        {fm.short}
                      </span>
                    ) : null;
                  })()}

                  <span className="absolute bottom-1 right-1 z-20 px-1 py-0.5 rounded bg-black/80 text-[9px] font-mono text-white tabular-nums pointer-events-none">
                    {formatDur(asset.durationMs)}
                  </span>

                  <div className="absolute inset-0 z-10 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-1.5">
                    <button
                      onClick={() => {
                        if (missingPaths.has(asset.filePath)) {
                          handleRelinkSingle(asset);
                        } else {
                          addAssetToTimeline(asset.id);
                        }
                      }}
                      className="h-6 px-2 rounded bg-signal-500 hover:bg-signal-400 text-[#0C0D0F] text-[10px] font-bold flex items-center gap-0.5"
                      title={missingPaths.has(asset.filePath) ? 'Relink missing file first' : 'Append to timeline'}
                    >
                      {missingPaths.has(asset.filePath) ? <Link2 className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                      {missingPaths.has(asset.filePath) ? 'Relink' : 'Add'}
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

      {assetMenu && (() => {
        const ctxAsset = assets.find((a) => a.id === assetMenu.assetId);
        if (!ctxAsset) return null;
        return createPortal(
          <div
            ref={(el) => {
              if (!el) return;
              const rect = el.getBoundingClientRect();
              const clampedX = Math.max(8, Math.min(assetMenu.x, window.innerWidth - rect.width - 8));
              const clampedY = Math.max(8, Math.min(assetMenu.y, window.innerHeight - rect.height - 8));
              el.style.left = `${clampedX}px`;
              el.style.top = `${clampedY}px`;
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
            style={{ left: assetMenu.x, top: assetMenu.y }}
            className="fixed z-[9999] w-60 max-h-[calc(100vh-16px)] overflow-y-auto sidebar-scroll rounded-md bg-carbon-800 border border-[var(--hairline-strong)] shadow-2xl py-1 text-[11px] text-[#F1F3F5] select-none"
          >
            <div className="px-2 py-1.5 border-b border-[var(--hairline)] space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[9.5px] font-mono uppercase tracking-wider text-[#9AA0AC] flex items-center gap-1">
                  <Flag className="w-2.5 h-2.5 text-signal-400" /> Flag Asset for AI
                </span>
                {ctxAsset.reviewFlag && (
                  <button
                    onClick={() => {
                      setAssetReviewFlag(ctxAsset.id, undefined);
                      setAssetNoteDraft('');
                      setAssetMenu(null);
                    }}
                    className="text-[9.5px] text-[#9AA0AC] hover:text-rose-300"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="grid grid-cols-5 gap-1">
                {ASSET_FLAGS.map((rf) => {
                  const active = ctxAsset.reviewFlag === rf.id;
                  return (
                    <button
                      key={rf.id}
                      onClick={() => {
                        setAssetReviewFlag(ctxAsset.id, active ? undefined : rf.id, assetNoteDraft);
                        if (!active) setAssetMenu(null);
                      }}
                      className={`h-6 rounded border text-[9px] font-medium transition-colors ${rf.btn} ${active ? 'ring-1 ring-white/80' : ''}`}
                      title={`Flag as ${rf.label}`}
                    >
                      {rf.label}
                    </button>
                  );
                })}
              </div>
              <input
                type="text"
                value={assetNoteDraft}
                onChange={(e) => setAssetNoteDraft(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') {
                    setAssetReviewFlag(ctxAsset.id, ctxAsset.reviewFlag || 'review', assetNoteDraft);
                    setAssetMenu(null);
                  }
                }}
                placeholder="Note for AI (Enter to save)…"
                className="w-full h-6 px-2 rounded bg-carbon-900 border border-[var(--hairline)] text-[10px] text-[#F1F3F5] placeholder:text-[#636976] focus:outline-none focus:border-signal-500/70"
              />
            </div>

            <button
              onClick={() => {
                setAssetMenu(null);
                addAssetToTimeline(ctxAsset.id);
              }}
              className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center gap-2 text-left"
            >
              <Plus className="w-3.5 h-3.5 text-signal-400" /> Add to Timeline
            </button>

            <button
              onClick={() => {
                setAssetMenu(null);
                removeAsset(ctxAsset.id);
              }}
              className="w-full px-2.5 py-1.5 hover:bg-rose-500/20 text-rose-400 flex items-center gap-2 text-left"
            >
              <Trash2 className="w-3.5 h-3.5" /> Remove from Media Pool
            </button>
          </div>,
          document.body
        );
      })()}
    </aside>
  );
};
