import React, { useEffect, useMemo, useState } from 'react';
import {
  Film,
  FolderOpen,
  LayoutGrid,
  Loader2,
  Music,
  Palette,
  RefreshCw,
  Search,
  Sparkles,
  Sticker,
  Wand2,
} from 'lucide-react';
import { TRANSITION_CATALOG } from '../../shared/transitions';
import type {
  LocalEffectCategory,
  LocalEffectItem,
  LocalEffectsScanResult,
  SplitScreenPresetId,
} from '../../shared/types';
import { useEditorStore } from '../store/editorStore';

const DISSOLVE_ITEMS = TRANSITION_CATALOG.filter((t) => t.group === 'dissolve');
const MOTION_ITEMS = TRANSITION_CATALOG.filter((t) => t.group === 'motion');

const SPLIT_PRESETS: Array<{ id: SplitScreenPresetId; label: string; desc: string }> = [
  { id: '2_side', label: '2-Up Side', desc: 'Left / Right' },
  { id: '2_stack', label: '2-Up Stack', desc: 'Top / Bottom' },
  { id: '3_grid', label: '3-Up Split', desc: '1 Left + 2 Right' },
  { id: '4_grid', label: '4-Grid', desc: '2×2 Quad' },
  { id: 'pip_br', label: 'PiP B-Right', desc: 'Corner Overlay' },
  { id: 'pip_tr', label: 'PiP T-Right', desc: 'Top Corner' },
];

function SplitThumb({ id }: { id: SplitScreenPresetId }) {
  return (
    <svg viewBox="0 0 36 24" className="w-8 h-5 shrink-0" fill="none">
      <rect x="0.75" y="0.75" width="34.5" height="22.5" rx="2.5" stroke="currentColor" strokeOpacity="0.45" />
      {id === '2_side' && (
        <>
          <rect x="2.5" y="2.5" width="14.5" height="19" rx="1.2" fill="currentColor" fillOpacity="0.28" />
          <rect x="19" y="2.5" width="14.5" height="19" rx="1.2" fill="currentColor" fillOpacity="0.55" />
        </>
      )}
      {id === '2_stack' && (
        <>
          <rect x="2.5" y="2.5" width="31" height="8.8" rx="1.2" fill="currentColor" fillOpacity="0.28" />
          <rect x="2.5" y="12.7" width="31" height="8.8" rx="1.2" fill="currentColor" fillOpacity="0.55" />
        </>
      )}
      {id === '3_grid' && (
        <>
          <rect x="2.5" y="2.5" width="14.5" height="19" rx="1.2" fill="currentColor" fillOpacity="0.28" />
          <rect x="19" y="2.5" width="14.5" height="8.8" rx="1.2" fill="currentColor" fillOpacity="0.48" />
          <rect x="19" y="12.7" width="14.5" height="8.8" rx="1.2" fill="currentColor" fillOpacity="0.65" />
        </>
      )}
      {id === '4_grid' && (
        <>
          <rect x="2.5" y="2.5" width="14.5" height="8.8" rx="1.2" fill="currentColor" fillOpacity="0.28" />
          <rect x="19" y="2.5" width="14.5" height="8.8" rx="1.2" fill="currentColor" fillOpacity="0.45" />
          <rect x="2.5" y="12.7" width="14.5" height="8.8" rx="1.2" fill="currentColor" fillOpacity="0.55" />
          <rect x="19" y="12.7" width="14.5" height="8.8" rx="1.2" fill="currentColor" fillOpacity="0.7" />
        </>
      )}
      {id === 'pip_br' && (
        <>
          <rect x="2.5" y="2.5" width="31" height="19" rx="1.2" fill="currentColor" fillOpacity="0.2" />
          <rect x="21" y="12" width="11" height="8" rx="1.5" fill="currentColor" fillOpacity="0.75" />
        </>
      )}
      {id === 'pip_tr' && (
        <>
          <rect x="2.5" y="2.5" width="31" height="19" rx="1.2" fill="currentColor" fillOpacity="0.2" />
          <rect x="21" y="4" width="11" height="8" rx="1.5" fill="currentColor" fillOpacity="0.75" />
        </>
      )}
    </svg>
  );
}

export const EffectsLibrary: React.FC = () => {
  const {
    clips,
    selectedClipId,
    applyCubeLutToSelected,
    setSelectedClipTransition,
    applySplitScreenLayout,
    addEffectAssetToTimeline,
    pushToast,
  } = useEditorStore();

  const [section, setSection] = useState<'pack' | 'transitions' | 'split'>('pack');
  const [packScan, setPackScan] = useState<LocalEffectsScanResult | null>(null);
  const [scanning, setScanning] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [category, setCategory] = useState<'all' | LocalEffectCategory>('all');
  const [search, setSearch] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(48);
  const [transitionDurMs, setTransitionDurMs] = useState(500);

  const selectedClip = clips.find((c) => c.id === selectedClipId) ?? null;
  const activeLutClip =
    (selectedClip &&
    (selectedClip.kind === 'video' || selectedClip.kind === 'image') &&
    (!selectedClip.transform.blendMode || selectedClip.transform.blendMode === 'normal')
      ? selectedClip
      : null) ||
    clips.find((c) => c.trackId === 'track-v1' && (c.kind === 'video' || c.kind === 'image')) ||
    clips.find((c) => c.kind === 'video' || c.kind === 'image') ||
    null;
  const activeLutPath = activeLutClip?.color.lutPath || null;

  useEffect(() => {
    if (!window.shutdacut) return;
    setScanning(true);
    window.shutdacut
      .scanEffectsPack()
      .then((res) => {
        if (res.folderPath) setPackScan(res);
      })
      .catch(() => {})
      .finally(() => setScanning(false));
  }, []);

  const handleChooseFolder = async () => {
    if (!window.shutdacut) {
      pushToast('Run inside ShutDaCut desktop app to link local effect folders.', 'info');
      return;
    }
    setScanning(true);
    try {
      const res = await window.shutdacut.chooseEffectsPackFolder();
      if (res.ok) {
        setPackScan(res);
        setVisibleLimit(48);
        pushToast(
          `Linked local pack (${res.counts.lut} LUTs, ${res.counts.overlay} overlays, ${res.counts.sticker} stickers, ${res.counts.audio} audio)`,
          'success'
        );
      } else if (res.error && res.error !== 'Cancelled') {
        pushToast(res.error, 'error');
      }
    } catch (err) {
      pushToast(`Failed to scan folder: ${String(err)}`, 'error');
    } finally {
      setScanning(false);
    }
  };

  const handleRescan = async () => {
    if (!window.shutdacut) return;
    setScanning(true);
    try {
      const res = await window.shutdacut.scanEffectsPack(packScan?.folderPath);
      setPackScan(res);
      setVisibleLimit(48);
    } finally {
      setScanning(false);
    }
  };

  const filteredItems = useMemo(() => {
    if (!packScan?.items) return [];
    const q = search.trim().toLowerCase();
    return packScan.items.filter((item) => {
      if (category !== 'all' && item.category !== category) return false;
      if (q && !item.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [packScan, category, search]);

  const handleApplyEffectItem = async (item: LocalEffectItem) => {
    if (item.category === 'lut') {
      applyCubeLutToSelected(item.filePath, item.name, { preferMainFootage: true });
      return;
    }
    if (!window.shutdacut) return;
    setBusyId(item.id);
    try {
      const asset = await window.shutdacut.probeMediaFile(item.filePath);
      if (item.category === 'overlay') {
        addEffectAssetToTimeline(asset, {
          trackId: 'track-v2',
          blendMode: item.blendMode || 'screen',
          scale: 1,
          fit: 'cover',
        });
      } else if (item.category === 'sticker') {
        addEffectAssetToTimeline(asset, {
          trackId: 'track-v2',
          blendMode: 'normal',
          scale: 0.55,
          fit: 'contain',
        });
      } else {
        addEffectAssetToTimeline(asset, {
          trackId: 'track-a2',
        });
      }
    } catch (err) {
      pushToast(`Could not load "${item.name}": ${String(err)}`, 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden min-h-0">
      {/* Sub-tabs: Pack | Transitions | Split */}
      <div className="px-2.5 pt-2 pb-1.5 border-b border-[var(--hairline)] shrink-0">
        <div className="grid grid-cols-3 gap-1">
          {(
            [
              { id: 'pack', label: 'Pack', icon: Sparkles },
              { id: 'transitions', label: 'Transitions', icon: Wand2 },
              { id: 'split', label: 'Split', icon: LayoutGrid },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setSection(id)}
              className={`h-6 px-1 rounded text-[10px] font-medium flex items-center justify-center gap-1 border transition-colors min-w-0 ${
                section === id
                  ? 'bg-signal-500 text-[#0C0D0F] border-signal-400 font-bold'
                  : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
              }`}
            >
              <Icon className="w-2.5 h-2.5 shrink-0" />
              <span className="truncate">{label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* BUILT-IN TRANSITIONS & TRUE A→B DISSOLVES */}
      {section === 'transitions' && (
        <div className="flex-1 overflow-y-auto sidebar-scroll p-2.5 space-y-3">
          <p className="text-[10px] text-[#9AA0AC] leading-relaxed">
            True <strong>A→B cross-dissolves</strong> across adjacent cuts (live 60fps + 1:1 FFmpeg export + audio crossfade). Press <code className="text-[#F1F3F5]">Shift+D</code> for quick Cross Dissolve.
          </p>
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px]">
              <span className="text-[#9AA0AC]">Duration</span>
              <span className="font-mono text-[#F1F3F5] tabular-nums">
                {(transitionDurMs / 1000).toFixed(2)}s
              </span>
            </div>
            <input
              type="range"
              min={150}
              max={1800}
              step={50}
              value={transitionDurMs}
              onChange={(e) => {
                const nextDur = parseInt(e.target.value, 10);
                setTransitionDurMs(nextDur);
                if (selectedClip?.transitionIn && selectedClip.transitionIn.type !== 'none') {
                  setSelectedClipTransition(selectedClip.transitionIn.type, nextDur);
                }
              }}
              className="pro-slider w-full"
            />
          </div>

          {selectedClip?.transitionIn && selectedClip.transitionIn.type !== 'none' && (
            <button
              type="button"
              onClick={() => setSelectedClipTransition('none', transitionDurMs)}
              className="w-full h-6 rounded border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-[10px] font-semibold text-rose-400 transition-colors"
            >
              Remove Active Transition
            </button>
          )}

          <div className="space-y-1.5">
            <div className="text-[9px] font-mono uppercase tracking-wider text-[#636976]">
              Dissolves &amp; Dips
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {DISSOLVE_ITEMS.map((tr) => {
                const active = (selectedClip?.transitionIn?.type || 'none') === tr.id;
                return (
                  <button
                    key={tr.id}
                    type="button"
                    onClick={() => setSelectedClipTransition(tr.id, transitionDurMs)}
                    title={tr.desc}
                    className={`h-8 px-1.5 rounded border text-[10px] font-medium flex items-center justify-center text-center transition-colors ${
                      active
                        ? 'bg-signal-500/20 border-signal-500 text-signal-500 font-semibold'
                        : 'bg-carbon-900 border-[var(--hairline)] text-[#9AA0AC] hover:text-[#F1F3F5] hover:border-[var(--hairline-strong)]'
                    }`}
                  >
                    <span className="truncate">{tr.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-[9px] font-mono uppercase tracking-wider text-[#636976]">
              Wipes &amp; Motion
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {MOTION_ITEMS.map((tr) => {
                const active = (selectedClip?.transitionIn?.type || 'none') === tr.id;
                return (
                  <button
                    key={tr.id}
                    type="button"
                    onClick={() => setSelectedClipTransition(tr.id, transitionDurMs)}
                    title={tr.desc}
                    className={`h-8 px-1.5 rounded border text-[10px] font-medium flex items-center justify-center text-center transition-colors ${
                      active
                        ? 'bg-signal-500/20 border-signal-500 text-signal-500 font-semibold'
                        : 'bg-carbon-900 border-[var(--hairline)] text-[#9AA0AC] hover:text-[#F1F3F5] hover:border-[var(--hairline-strong)]'
                    }`}
                  >
                    <span className="truncate">{tr.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* BUILT-IN SPLIT-SCREEN LAYOUTS */}
      {section === 'split' && (
        <div className="flex-1 overflow-y-auto sidebar-scroll p-2.5 space-y-2.5">
          <p className="text-[10px] text-[#9AA0AC] leading-relaxed">
            Stack 2–4 clips on V1/V2 (or multi-select clips) and click a layout to snap them into split-screen or PiP.
          </p>
          <div className="grid grid-cols-2 gap-1.5">
            {SPLIT_PRESETS.map((sp) => (
              <button
                key={sp.id}
                type="button"
                onClick={() => applySplitScreenLayout(sp.id)}
                className="p-2 rounded bg-carbon-900 hover:bg-carbon-800 border border-[var(--hairline)] hover:border-signal-500/60 flex flex-col items-center gap-1 text-[#9AA0AC] hover:text-[#F1F3F5] transition-colors"
              >
                <SplitThumb id={sp.id} />
                <span className="text-[10px] font-semibold text-[#F1F3F5]">{sp.label}</span>
                <span className="text-[9px] text-[#636976]">{sp.desc}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* LOCAL EFFECTS PACK BROWSER (.CUBE LUTs, Overlays, .WEBM Stickers, SFX/Audio) */}
      {section === 'pack' && (
        <>
          <div className="p-2.5 space-y-2 border-b border-[var(--hairline)] shrink-0">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleChooseFolder}
                disabled={scanning}
                className="flex-1 min-w-0 h-7 px-2 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[10px] font-semibold text-[#F1F3F5] flex items-center justify-center gap-1.5 transition-colors"
                title={packScan?.folderPath || 'Link any local folder with .cube LUTs, .mp4 overlays, .webm stickers, or .mp3 SFX'}
              >
                {scanning ? (
                  <Loader2 className="w-3 h-3 animate-spin text-signal-500 shrink-0" />
                ) : (
                  <FolderOpen className="w-3 h-3 text-signal-500 shrink-0" />
                )}
                <span className="truncate">
                  {packScan?.ok
                    ? `${packScan.folderPath.split(/[\\/]/).filter(Boolean).pop() || 'Local Pack'}${
                        packScan.fonts && packScan.fonts.length > 0 ? ` · ${packScan.fonts.length} fonts` : ''
                      }`
                    : 'Link Local Effects Folder'}
                </span>
              </button>
              {packScan?.ok && (
                <button
                  type="button"
                  onClick={handleRescan}
                  disabled={scanning}
                  className="h-7 w-7 rounded bg-carbon-900 hover:bg-carbon-800 border border-[var(--hairline)] flex items-center justify-center text-[#9AA0AC] hover:text-[#F1F3F5] shrink-0"
                  title="Rescan linked effects folder"
                >
                  <RefreshCw className={`w-3 h-3 ${scanning ? 'animate-spin' : ''}`} />
                </button>
              )}
            </div>

            {packScan?.ok && (
              <>
                <div className="relative">
                  <Search className="w-3 h-3 text-[#636976] absolute left-2 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setVisibleLimit(48);
                    }}
                    placeholder={`Search ${packScan.items.length} local assets…`}
                    className="w-full h-6 pl-6 pr-2 rounded bg-carbon-900 border border-[var(--hairline)] text-[10px] text-[#F1F3F5] placeholder-[#636976] outline-none focus:border-signal-500/60"
                  />
                </div>
                <div className="grid grid-cols-5 gap-1">
                  {(
                    [
                      { id: 'all', label: 'All', count: packScan.items.length },
                      { id: 'lut', label: 'LUTs', count: packScan.counts.lut },
                      { id: 'overlay', label: 'FX', count: packScan.counts.overlay },
                      { id: 'sticker', label: 'Stick', count: packScan.counts.sticker },
                      { id: 'audio', label: 'Audio', count: packScan.counts.audio },
                    ] as const
                  ).map((pill) => (
                    <button
                      key={pill.id}
                      type="button"
                      onClick={() => {
                        setCategory(pill.id);
                        setVisibleLimit(48);
                      }}
                      title={`${
                        pill.id === 'overlay'
                          ? 'Overlays'
                          : pill.id === 'sticker'
                            ? 'Stickers'
                            : pill.label
                      } (${pill.count})`}
                      className={`h-6 px-1 rounded text-[9px] font-medium border transition-colors flex flex-col items-center justify-center leading-none min-w-0 ${
                        category === pill.id
                          ? 'bg-signal-500/20 text-signal-500 border-signal-500/50 font-bold'
                          : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
                      }`}
                    >
                      <span className="truncate">{pill.label}</span>
                    </button>
                  ))}
                </div>
                {activeLutPath && (
                  <div className="flex items-center justify-between gap-1.5 px-2 py-1 rounded bg-signal-500/12 border border-signal-500/35 text-[9px]">
                    <span className="text-signal-500 font-semibold truncate">
                      LUT: {activeLutClip?.color.lutName || 'Active'}
                    </span>
                    <button
                      type="button"
                      onClick={() => applyCubeLutToSelected(null, undefined, { preferMainFootage: true })}
                      className="text-rose-400 hover:text-rose-300 font-mono shrink-0"
                    >
                      Clear
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          <div className="flex-1 overflow-y-auto sidebar-scroll p-2.5">
            {!packScan?.ok ? (
              <div className="h-full min-h-[180px] rounded-md border border-dashed border-[var(--hairline-strong)] p-4 flex flex-col items-center justify-center text-center gap-2">
                <Sparkles className="w-5 h-5 text-signal-500" />
                <div className="text-[11px] font-semibold text-[#F1F3F5]">
                  Link Any Local Asset Pack
                </div>
                <p className="text-[10px] text-[#9AA0AC] leading-relaxed">
                  Point ShutDaCut at any local folder containing <strong>.CUBE</strong> 3D LUTs,{' '}
                  <strong>.MP4</strong> light leaks/bokeh overlays, alpha <strong>.WEBM</strong>{' '}
                  stickers, or <strong>.MP3</strong> SFX/music. Nothing is copied or uploaded.
                </p>
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="py-10 text-center text-[11px] text-[#636976]">
                No matching items in this category.
              </div>
            ) : category === 'audio' ? (
              <div className="space-y-1">
                {filteredItems.slice(0, visibleLimit).map((item) => {
                  const isBusy = busyId === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleApplyEffectItem(item)}
                      title={`${item.name} — click to drop on audio track`}
                      className="w-full px-2 py-1.5 rounded bg-carbon-900 hover:bg-carbon-800 border border-[var(--hairline)] hover:border-signal-500/60 flex items-center gap-2 text-left transition-colors"
                    >
                      {isBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-signal-500 shrink-0" />
                      ) : (
                        <Music className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      )}
                      <span className="text-[10.5px] font-medium text-[#F1F3F5] truncate flex-1">
                        {item.name}
                      </span>
                      <span className="px-1 py-0.5 rounded bg-carbon-800 border border-[var(--hairline)] text-[8px] font-mono uppercase text-[#9AA0AC] shrink-0">
                        {item.subLabel || 'Audio'}
                      </span>
                    </button>
                  );
                })}
                {filteredItems.length > visibleLimit && (
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((n) => n + 60)}
                    className="w-full h-7 mt-1 rounded bg-carbon-900 hover:bg-carbon-800 border border-[var(--hairline)] text-[10px] font-medium text-[#9AA0AC] hover:text-[#F1F3F5]"
                  >
                    Show more ({filteredItems.length - visibleLimit} remaining)
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-1.5">
                  {filteredItems.slice(0, visibleLimit).map((item) => {
                    const isBusy = busyId === item.id;
                    const isActiveLut = item.category === 'lut' && activeLutPath === item.filePath;
                    const Icon =
                      item.category === 'lut'
                        ? Palette
                        : item.category === 'overlay'
                          ? Film
                          : item.category === 'sticker'
                            ? Sticker
                            : Music;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleApplyEffectItem(item)}
                        title={`${item.name} — click to ${
                          isActiveLut
                            ? 'remove 3D LUT'
                            : item.category === 'lut'
                              ? 'apply 3D LUT to footage'
                              : 'stack onto timeline'
                        }`}
                        className={`group rounded bg-carbon-900 hover:bg-carbon-800 border overflow-hidden text-left transition-colors ${
                          isActiveLut
                            ? 'border-signal-500 ring-1 ring-signal-500/40'
                            : 'border-[var(--hairline)] hover:border-signal-500/60'
                        }`}
                      >
                        <div className="h-14 bg-[#08090B] relative flex items-center justify-center overflow-hidden">
                          {item.thumbnailUrl ? (
                            <img
                              src={item.thumbnailUrl}
                              alt={item.name}
                              loading="lazy"
                              className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                            />
                          ) : (
                            <Icon className="w-4 h-4 text-signal-500/80" />
                          )}
                          <span
                            className={`absolute top-1 left-1 px-1 py-0.5 rounded text-[8px] font-mono uppercase ${
                              isActiveLut
                                ? 'bg-signal-500 text-[#0C0D0F] font-bold'
                                : 'bg-black/75 text-white'
                            }`}
                          >
                            {isActiveLut
                              ? 'ACTIVE'
                              : item.subLabel
                                ? item.subLabel
                                : item.category === 'overlay' && item.blendMode
                                  ? item.blendMode
                                  : item.category}
                          </span>
                          {isBusy && (
                            <div className="absolute inset-0 bg-black/60 flex items-center justify-center">
                              <Loader2 className="w-4 h-4 animate-spin text-signal-500" />
                            </div>
                          )}
                        </div>
                        <div className="px-1.5 py-1">
                          <div className="text-[10px] font-medium text-[#F1F3F5] truncate">
                            {item.name}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
                {filteredItems.length > visibleLimit && (
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((n) => n + 60)}
                    className="w-full h-7 rounded bg-carbon-900 hover:bg-carbon-800 border border-[var(--hairline)] text-[10px] font-medium text-[#9AA0AC] hover:text-[#F1F3F5]"
                  >
                    Show more ({filteredItems.length - visibleLimit} remaining)
                  </button>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
