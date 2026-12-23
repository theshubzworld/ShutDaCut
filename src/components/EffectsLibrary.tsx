import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ExternalLink,
  Film,
  FolderOpen,
  Layers,
  LayoutGrid,
  Loader2,
  Music,
  Palette,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Star,
  Sticker,
  Wand2,
  Zap,
} from 'lucide-react';
import {
  BUILTIN_LUTS,
  BUILTIN_LUT_CATEGORIES,
  makeBuiltinLutPath,
  type BuiltinLutCategory,
} from '../../shared/builtinLuts';
import { MUSIC_THEMES, MUSIC_THEME_CATEGORIES } from '../../shared/musicThemes';
import { TRANSITION_CATALOG } from '../../shared/transitions';
import type {
  ClipVideoFx,
  LocalEffectCategory,
  LocalEffectItem,
  LocalEffectsScanResult,
  MusicThemeCategory,
  SplitScreenPresetId,
} from '../../shared/types';
import { clearHoverPreview, scheduleHoverPreview } from '../engine/hoverPreview';
import { getOrQueueLutThumb, setLutThumbSourceDataUrl, subscribeLutThumbs } from '../engine/lutThumbCache';
import { useEditorStore } from '../store/editorStore';

const FAV_STORAGE_KEY = 'shutdacut-effect-favorites-v1';

function loadFavoritePaths(): Set<string> {
  try {
    const raw = localStorage.getItem(FAV_STORAGE_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.filter((x): x is string => typeof x === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

const BUILTIN_VIDEO_FX: Array<{
  key: keyof Pick<
    ClipVideoFx,
    | 'filmGrain'
    | 'dreamGlow'
    | 'rgbSplit'
    | 'vhsRetro'
    | 'cinemaBars'
    | 'mosaic'
    | 'tiltShift'
    | 'oldFilm'
    | 'lightLeak'
    | 'halation'
    | 'prismEdge'
    | 'anamorphicFlare'
    | 'impactShake'
    | 'whipBlur'
  >;
  label: string;
  desc: string;
  defaultVal: number;
  previewGrad: string;
}> = [
  {
    key: 'dreamGlow',
    label: 'Dream Glow',
    desc: 'Soft cinema halation bloom on bright highlights',
    defaultVal: 0.65,
    previewGrad: 'radial-gradient(circle at 60% 40%, rgba(255,220,170,0.85), rgba(242,140,40,0.25) 55%, #12151f 100%)',
  },
  {
    key: 'lightLeak',
    label: 'Optical Light Leak',
    desc: 'Procedural warm amber & coral anamorphic edge flare',
    defaultVal: 0.6,
    previewGrad: 'radial-gradient(circle at 18% 32%, rgba(255,220,140,0.92), rgba(249,115,22,0.5) 45%, rgba(185,28,28,0.25) 75%, #11131a 100%)',
  },
  {
    key: 'halation',
    label: 'Ruby Film Halation',
    desc: 'Kodak-style thresholded red-orange bleed around specular highlights only',
    defaultVal: 0.55,
    previewGrad: 'radial-gradient(circle at 50% 45%, rgba(255,245,230,0.95) 0%, rgba(255,72,24,0.72) 28%, rgba(153,27,27,0.3) 58%, #101218 100%)',
  },
  {
    key: 'prismEdge',
    label: 'Glass Prism Edge',
    desc: 'Luxury optical edge refraction & subtle spectral ghosting (sharp center)',
    defaultVal: 0.5,
    previewGrad: 'radial-gradient(circle at 50% 50%, #161924 44%, rgba(56,189,248,0.42) 76%, rgba(244,63,94,0.58) 100%)',
  },
  {
    key: 'anamorphicFlare',
    label: 'Anamorphic Flare',
    desc: 'Warm champagne horizontal lens streaks on bright lights & jewelry',
    defaultVal: 0.55,
    previewGrad: 'linear-gradient(180deg, #10131b 38%, rgba(255,204,112,0.88) 50%, #10131b 62%)',
  },
  {
    key: 'filmGrain',
    label: '35mm Film Grain',
    desc: 'Organic 24fps analog film texture',
    defaultVal: 0.55,
    previewGrad: 'linear-gradient(135deg, #272b36 0%, #3d3f4a 50%, #171a21 100%)',
  },
  {
    key: 'oldFilm',
    label: 'Vintage 8mm',
    desc: 'Archival sepia matrix, vertical scratches & projector flicker',
    defaultVal: 0.65,
    previewGrad: 'radial-gradient(circle at 50% 50%, #9b7a4c 0%, #5c4527 65%, #181108 100%)',
  },
  {
    key: 'tiltShift',
    label: 'Tilt-Shift Bokeh',
    desc: 'Selective miniature focus band with creamy top/bottom blur',
    defaultVal: 0.7,
    previewGrad: 'linear-gradient(180deg, rgba(14,18,28,0.9) 0%, #38bdf8 46%, #f8fafc 50%, #38bdf8 54%, rgba(14,18,28,0.9) 100%)',
  },
  {
    key: 'rgbSplit',
    label: 'RGB Split',
    desc: 'Chromatic aberration / glitch prism separation',
    defaultVal: 0.55,
    previewGrad: 'linear-gradient(90deg, rgba(244,63,94,0.75) 0%, #151822 50%, rgba(56,189,248,0.75) 100%)',
  },
  {
    key: 'vhsRetro',
    label: 'VHS Retro',
    desc: 'Analog scanlines + subtle tape color drift',
    defaultVal: 0.6,
    previewGrad: 'repeating-linear-gradient(0deg, #1b1830 0px, #1b1830 2px, #2b2448 2px, #2b2448 4px)',
  },
  {
    key: 'mosaic',
    label: 'Pixel Mosaic',
    desc: 'Clean block-quantized pixelate / censor shader',
    defaultVal: 0.5,
    previewGrad: 'repeating-conic-gradient(#263042 0% 25%, #3b4b66 0% 50%) 0 0 / 12px 12px',
  },
  {
    key: 'cinemaBars',
    label: 'Cinema 2.39:1',
    desc: 'Crisp anamorphic widescreen letterbox bars',
    defaultVal: 1.0,
    previewGrad: 'linear-gradient(180deg, #000 0%, #000 24%, #253449 25%, #3b4f6b 75%, #000 76%, #000 100%)',
  },
  {
    key: 'impactShake',
    label: 'Impact Shake',
    desc: 'Beat-synced damped camera jolt at clip entry',
    defaultVal: 0.65,
    previewGrad: 'linear-gradient(115deg, #0f172a 0%, #f97316 45%, #ef4444 55%, #0f172a 100%)',
  },
  {
    key: 'whipBlur',
    label: 'Whip Entry Blur',
    desc: 'Fast directional kinetic blur decaying into sharp focus',
    defaultVal: 0.7,
    previewGrad: 'linear-gradient(90deg, #0f172a 0%, #38bdf8 35%, #e2e8f0 50%, #38bdf8 65%, #0f172a 100%)',
  },
];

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

export const EffectsLibrary: React.FC<{ mode?: 'effects' | 'assets' }> = ({ mode = 'effects' }) => {
  const {
    assets,
    clips,
    selectedClipId,
    applyCubeLutToSelected,
    setSelectedClipTransition,
    applySplitScreenLayout,
    addEffectAssetToTimeline,
    addAdjustmentLayer,
    applyMusicTheme,
    updateSelectedVideoFx,
    commitHistorySnapshot,
    pushToast,
  } = useEditorStore();

  const [section, setSection] = useState<'themes' | 'luts' | 'fx' | 'transitions' | 'split'>('themes');
  const activeSection: 'themes' | 'luts' | 'fx' | 'transitions' | 'split' | 'pack' =
    mode === 'assets' ? 'pack' : section;
  const [themeStyleLyrics, setThemeStyleLyrics] = useState(true);
  const [themeCat, setThemeCat] = useState<'all' | MusicThemeCategory>('all');
  const [builtinLutCat, setBuiltinLutCat] = useState<'all' | BuiltinLutCategory>('all');
  const [builtinLutSearch, setBuiltinLutSearch] = useState('');
  const [packScan, setPackScan] = useState<LocalEffectsScanResult | null>(null);
  const [scanning, setScanning] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [category, setCategory] = useState<'all' | LocalEffectCategory>('all');
  const [selectedGroup, setSelectedGroup] = useState<string>('all');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [favorites, setFavorites] = useState<Set<string>>(() => loadFavoritePaths());
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
  const auditionAudioRef = useRef<HTMLAudioElement | null>(null);
  const [, setLutThumbTick] = useState(0);
  const [search, setSearch] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(48);
  const [transitionDurMs, setTransitionDurMs] = useState(500);

  const selectedClip = clips.find((c) => c.id === selectedClipId) ?? null;
  const activeLutClip =
    (selectedClip &&
    (selectedClip.kind === 'video' || selectedClip.kind === 'image' || selectedClip.kind === 'adjustment') &&
    (selectedClip.kind === 'adjustment' || !selectedClip.transform.blendMode || selectedClip.transform.blendMode === 'normal')
      ? selectedClip
      : null) ||
    clips.find((c) => c.trackId === 'track-v1' && (c.kind === 'video' || c.kind === 'image')) ||
    clips.find((c) => c.kind === 'video' || c.kind === 'image') ||
    null;
  const activeLutPath = activeLutClip?.color.lutPath || null;

  // Feed active selected clip (or first real V1 video/image clip) into WebGL2 Auto LUT Thumbnail generator!
  const firstVisualThumb = useMemo(() => {
    const byId = new Map(assets.map((a) => [a.id, a]));
    const thumbForClip = (c: typeof clips[number] | null | undefined) => {
      if (!c || !c.assetId) return null;
      const a = byId.get(c.assetId);
      return a?.thumbnailDataUrl || a?.filmstripDataUrls?.[0] || null;
    };
    // 1. Selected visual clip (if it has an asset thumbnail)
    const selThumb = thumbForClip(activeLutClip);
    if (selThumb) return selThumb;
    // 2. First visual clip on track-v1 sorted by timelineStartMs (avoids transparent PNG overlays/logos)
    const v1Clips = clips
      .filter((c) => c.trackId === 'track-v1' && (c.kind === 'video' || c.kind === 'image'))
      .sort((a, b) => a.timelineStartMs - b.timelineStartMs);
    for (const c of v1Clips) {
      const t = thumbForClip(c);
      if (t) return t;
    }
    // 3. Fallback to first video asset, then image asset in Media Pool
    const vid = assets.find((x) => x.kind === 'video' && (x.thumbnailDataUrl || x.filmstripDataUrls?.[0]));
    if (vid) return vid.thumbnailDataUrl || vid.filmstripDataUrls?.[0] || null;
    const img = assets.find((x) => x.kind === 'image' && x.thumbnailDataUrl);
    return img?.thumbnailDataUrl || null;
  }, [assets, clips, activeLutClip]);

  useEffect(() => {
    setLutThumbSourceDataUrl(firstVisualThumb);
  }, [firstVisualThumb]);

  useEffect(() => {
    const unsubThumbs = subscribeLutThumbs(() => setLutThumbTick((n) => n + 1));
    return () => {
      unsubThumbs();
      clearHoverPreview();
      if (auditionAudioRef.current) {
        auditionAudioRef.current.pause();
        auditionAudioRef.current.removeAttribute('src');
        auditionAudioRef.current.load();
      }
    };
  }, []);

  const stopAudition = () => {
    if (auditionAudioRef.current) {
      auditionAudioRef.current.pause();
      auditionAudioRef.current.currentTime = 0;
    }
    setPlayingAudioId(null);
  };

  const toggleAudition = (item: LocalEffectItem, e: React.MouseEvent) => {
    e.stopPropagation();
    if (playingAudioId === item.id) {
      stopAudition();
      return;
    }
    let el = auditionAudioRef.current;
    if (!el) {
      el = document.createElement('audio');
      el.crossOrigin = 'anonymous';
      el.onended = () => setPlayingAudioId(null);
      auditionAudioRef.current = el;
    }
    el.pause();
    el.src = item.mediaUrl;
    el.currentTime = 0;
    el.volume = 0.85;
    el.play().catch(() => {});
    setPlayingAudioId(item.id);
  };

  const toggleFavorite = (filePath: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setFavorites((prev) => {
      const next = new Set(prev);
      if (next.has(filePath)) next.delete(filePath);
      else next.add(filePath);
      try {
        localStorage.setItem(FAV_STORAGE_KEY, JSON.stringify(Array.from(next)));
      } catch {
        // ignore storage quota
      }
      return next;
    });
  };

  useEffect(() => {
    if (mode !== 'assets' || !window.shutdacut) return;
    setScanning(true);
    window.shutdacut
      .scanEffectsPack()
      .then((res) => {
        if (res.folderPath) setPackScan(res);
      })
      .catch(() => {})
      .finally(() => setScanning(false));
  }, [mode]);

  const handleChooseFolder = async () => {
    if (!window.shutdacut) {
      pushToast('Run inside ShutDaCut desktop app to link local asset packs.', 'info');
      return;
    }
    setScanning(true);
    try {
      const res = await window.shutdacut.chooseEffectsPackFolder();
      if (res.ok) {
        setPackScan(res);
        setSelectedGroup('all');
        setVisibleLimit(48);
        window.dispatchEvent(new CustomEvent('shutdacut:assets-pack-updated', { detail: res }));
        pushToast(
          `Linked asset pack (${res.counts.lut} LUTs, ${res.counts.overlay} overlays, ${res.counts.sticker} stickers, ${res.counts.audio} audio)`,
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
      setSelectedGroup('all');
      setVisibleLimit(48);
      window.dispatchEvent(new CustomEvent('shutdacut:assets-pack-updated', { detail: res }));
      if (res.ok) {
        pushToast(
          `Rescanned asset pack (${res.items.length} items)`,
          'success'
        );
      }
    } finally {
      setScanning(false);
    }
  };

  const handleOpenPackFolder = () => {
    if (!window.shutdacut?.openEffectsPackFolder) return;
    void window.shutdacut.openEffectsPackFolder(packScan?.folderPath);
  };

  useEffect(() => {
    if (mode !== 'assets') return;
    const onPackUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<LocalEffectsScanResult | undefined>).detail;
      if (detail) {
        setPackScan(detail);
        setSelectedGroup('all');
        setVisibleLimit(48);
      }
    };
    const onPackRescan = () => {
      void handleRescan();
    };
    window.addEventListener('shutdacut:assets-pack-updated', onPackUpdated);
    window.addEventListener('shutdacut:assets-pack-rescan', onPackRescan);
    return () => {
      window.removeEventListener('shutdacut:assets-pack-updated', onPackUpdated);
      window.removeEventListener('shutdacut:assets-pack-rescan', onPackRescan);
    };
  }, [mode, packScan?.folderPath]);

  const availableGroups = useMemo(() => {
    if (!packScan?.items) return [];
    const counts = new Map<string, number>();
    for (const item of packScan.items) {
      if (category !== 'all' && item.category !== category) continue;
      const g = item.group || 'Core Pack';
      counts.set(g, (counts.get(g) || 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => {
        if (a.name === 'Core Pack') return -1;
        if (b.name === 'Core Pack') return 1;
        return a.name.localeCompare(b.name);
      });
  }, [packScan, category]);

  const filteredItems = useMemo(() => {
    if (!packScan?.items) return [];
    const q = search.trim().toLowerCase();
    return packScan.items.filter((item) => {
      if (favoritesOnly && !favorites.has(item.filePath)) return false;
      if (category !== 'all' && item.category !== category) return false;
      if (selectedGroup !== 'all' && (item.group || 'Core Pack') !== selectedGroup) return false;
      if (q) {
        const nameHit = item.name.toLowerCase().includes(q);
        const groupHit = (item.group || '').toLowerCase().includes(q);
        if (!nameHit && !groupHit) return false;
      }
      return true;
    });
  }, [packScan, category, selectedGroup, search, favoritesOnly, favorites]);

  const filteredBuiltinLuts = useMemo(() => {
    const q = builtinLutSearch.trim().toLowerCase();
    return BUILTIN_LUTS.filter((lut) => {
      if (builtinLutCat !== 'all' && lut.category !== builtinLutCat) return false;
      if (q && !lut.name.toLowerCase().includes(q) && !lut.desc.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [builtinLutCat, builtinLutSearch]);

  const handleApplyEffectItem = async (item: LocalEffectItem) => {
    clearHoverPreview();
    if (item.category === 'lut') {
      applyCubeLutToSelected(item.filePath, item.name, { preferMainFootage: true });
      return;
    }
    if (!window.shutdacut) return;
    setBusyId(item.id);
    try {
      const asset = await window.shutdacut.probeMediaFile(item.filePath);
      const isShortAnimated = asset.kind === 'video' && (asset.durationMs || 0) <= 6500;
      if (item.category === 'overlay') {
        addEffectAssetToTimeline(asset, {
          trackId: 'track-v2',
          blendMode: item.blendMode || 'screen',
          scale: 1,
          fit: 'cover',
          loop: isShortAnimated,
        });
      } else if (item.category === 'sticker') {
        addEffectAssetToTimeline(asset, {
          trackId: 'track-v2',
          blendMode: 'normal',
          scale: 0.55,
          fit: 'contain',
          loop: isShortAnimated,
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
      {/* Sub-tabs (Effects mode only): Themes | LUTs | FX | Trans | Split */}
      {mode === 'effects' && (
        <div className="px-2 pt-2 pb-1.5 border-b border-[var(--hairline)] shrink-0">
          <div className="grid grid-cols-5 gap-1">
            {(
              [
                { id: 'themes', label: 'Themes', icon: Music },
                { id: 'luts', label: 'LUTs', icon: Palette },
                { id: 'fx', label: 'FX', icon: Zap },
                { id: 'transitions', label: 'Trans', icon: Wand2 },
                { id: 'split', label: 'Split', icon: LayoutGrid },
              ] as const
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  clearHoverPreview();
                  stopAudition();
                  setSection(id);
                }}
                className={`h-6 px-0.5 rounded text-[9.5px] font-medium flex items-center justify-center gap-0.5 border transition-colors min-w-0 ${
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
      )}

      {/* 1-CLICK ANIMATED MUSIC THEMES (Animated Backgrounds + Matching Lyric Styles · Hover to Preview) */}
      {activeSection === 'themes' && (
        <div className="flex-1 overflow-y-auto sidebar-scroll p-2.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[var(--hairline)]">
            <div className="min-w-0">
              <div className="text-[10.5px] font-bold text-[#F1F3F5]">1-Click Music Themes</div>
              <div className="text-[9px] text-[#636976]">Hover to preview · Click to fit full song</div>
            </div>
            <label
              className="flex items-center gap-1 text-[9.5px] text-[#D5D9E2] cursor-pointer shrink-0 select-none"
              title="Automatically apply the theme's paired music lyric style to all captions"
            >
              <input
                type="checkbox"
                checked={themeStyleLyrics}
                onChange={(e) => setThemeStyleLyrics(e.target.checked)}
                className="accent-signal-500"
              />
              <span>Style Lyrics</span>
            </label>
          </div>

          <div className="flex flex-wrap gap-1">
            {MUSIC_THEME_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setThemeCat(cat.id)}
                className={`px-2 py-0.5 rounded text-[9px] font-medium border transition-colors ${
                  themeCat === cat.id
                    ? 'bg-signal-500 text-[#0C0D0F] border-signal-400 font-semibold'
                    : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            {MUSIC_THEMES.filter((t) => themeCat === 'all' || t.category === themeCat).map((theme) => {
              const activeBackdrop = clips.find((c) => c.kind === 'backdrop' && c.backdrop?.themeId === theme.id);
              const isActive = Boolean(activeBackdrop);
              return (
                <button
                  key={theme.id}
                  type="button"
                  draggable
                  onDragStart={(e) => {
                    clearHoverPreview();
                    e.dataTransfer.setData(
                      'application/x-shutdacut-effect',
                      JSON.stringify({ kind: 'musicTheme', themeId: theme.id, styleLyrics: themeStyleLyrics })
                    );
                    e.dataTransfer.effectAllowed = 'copy';
                  }}
                  onMouseEnter={() =>
                    scheduleHoverPreview(
                      {
                        kind: 'musicTheme',
                        label: `${theme.name} (${theme.pairedLyricLabel})`,
                        themeId: theme.id,
                        styleLyrics: themeStyleLyrics,
                      },
                      45
                    )
                  }
                  onMouseLeave={clearHoverPreview}
                  onClick={() => {
                    clearHoverPreview();
                    applyMusicTheme(theme.id, { styleLyrics: themeStyleLyrics });
                  }}
                  title={`${theme.shortDesc} — Click to add/swap across full song, or drag onto timeline`}
                  className={`group rounded bg-carbon-900 hover:bg-carbon-800 border overflow-hidden text-left transition-colors cursor-grab active:cursor-grabbing ${
                    isActive
                      ? 'border-signal-500 ring-1 ring-signal-500/40'
                      : 'border-[var(--hairline)] hover:border-signal-500/60'
                  }`}
                >
                  <div className="relative h-14 w-full" style={{ background: theme.previewCss }}>
                    <span className="absolute top-1 left-1 px-1 py-0.5 rounded bg-black/65 text-[8px] font-mono text-white/90">
                      {theme.pairedLyricLabel}
                    </span>
                    {isActive && (
                      <span className="absolute top-1 right-1 px-1 py-0.5 rounded bg-signal-500 text-[#0C0D0F] text-[7.5px] font-mono font-bold">
                        ACTIVE
                      </span>
                    )}
                  </div>
                  <div className="px-1.5 py-1.5">
                    <div className="text-[10.5px] font-semibold text-[#F1F3F5] truncate">{theme.name}</div>
                    <div className="text-[8.5px] text-[#636976] truncate">{theme.mood}</div>
                  </div>
                </button>
              );
            })}
          </div>
          <p className="text-[9px] text-[#636976] leading-relaxed">
            Click any card to add or swap the animated backdrop across your entire song. Select the backdrop clip on the timeline to tweak colors, speed, Bass Pulse, or album art in the Inspector.
          </p>
        </div>
      )}

      {/* BUILT-IN ORIGINAL STUDIO 3D LUTs (Zero Downloads Needed · 1:1 GPU & FFmpeg Parity) */}
      {activeSection === 'luts' && (
        <>
          <div className="p-2.5 space-y-2 border-b border-[var(--hairline)] shrink-0">
            <div className="relative">
              <Search className="w-3 h-3 text-[#636976] absolute left-2 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={builtinLutSearch}
                onChange={(e) => setBuiltinLutSearch(e.target.value)}
                placeholder={`Search ${BUILTIN_LUTS.length} built-in Studio 3D LUTs…`}
                className="w-full h-6 pl-6 pr-2 rounded bg-carbon-900 border border-[var(--hairline)] text-[10px] text-[#F1F3F5] placeholder-[#636976] outline-none focus:border-signal-500/60"
              />
            </div>
            <div className="flex flex-wrap gap-1">
              {BUILTIN_LUT_CATEGORIES.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setBuiltinLutCat(cat.id)}
                  className={`h-5 px-1.5 rounded text-[9px] font-medium border transition-colors ${
                    builtinLutCat === cat.id
                      ? 'bg-signal-500/20 text-signal-500 border-signal-500/50 font-bold'
                      : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
                  }`}
                >
                  {cat.label}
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
          </div>
          <div className="flex-1 overflow-y-auto sidebar-scroll p-2.5">
            <div className="grid grid-cols-2 gap-1.5">
              {filteredBuiltinLuts.map((lut) => {
                const lutUri = makeBuiltinLutPath(lut.id);
                const isActive = activeLutPath === lutUri;
                const thumb = getOrQueueLutThumb(lutUri);
                return (
                  <button
                    key={lut.id}
                    type="button"
                    draggable
                    onDragStart={(e) => {
                      clearHoverPreview();
                      e.dataTransfer.setData(
                        'application/x-shutdacut-effect',
                        JSON.stringify({ kind: 'lut', lutPath: lutUri, lutName: lut.name })
                      );
                      e.dataTransfer.effectAllowed = 'copy';
                    }}
                    onMouseEnter={() =>
                      scheduleHoverPreview({
                        kind: 'lut',
                        label: `${lut.name} (Studio LUT)`,
                        lutPath: lutUri,
                      })
                    }
                    onMouseLeave={clearHoverPreview}
                    onClick={() => {
                      clearHoverPreview();
                      applyCubeLutToSelected(isActive ? null : lutUri, isActive ? undefined : lut.name, {
                        preferMainFootage: true,
                      });
                    }}
                    title={`${lut.name} — ${lut.desc}. Hover to preview, click to ${isActive ? 'clear' : 'apply'}.`}
                    className={`group rounded bg-carbon-900 hover:bg-carbon-800 border overflow-hidden text-left transition-colors ${
                      isActive
                        ? 'border-signal-500 ring-1 ring-signal-500/40'
                        : 'border-[var(--hairline)] hover:border-signal-500/60'
                    }`}
                  >
                    <div className="h-14 bg-[#08090B] relative flex items-center justify-center overflow-hidden">
                      {thumb ? (
                        <img
                          src={thumb}
                          alt={lut.name}
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                        />
                      ) : (
                        <Palette className="w-4 h-4 text-signal-500/80" />
                      )}
                      <span
                        className={`absolute top-1 left-1 px-1 py-0.5 rounded text-[8px] font-mono uppercase ${
                          isActive ? 'bg-signal-500 text-[#0C0D0F] font-bold' : 'bg-black/75 text-white'
                        }`}
                      >
                        {isActive ? 'ACTIVE' : lut.category}
                      </span>
                    </div>
                    <div className="px-1.5 py-1">
                      <div className="text-[10px] font-semibold text-[#F1F3F5] truncate">{lut.name}</div>
                    </div>
                  </button>
                );
              })}
            </div>
            <p className="text-[9px] text-[#636976] leading-relaxed mt-2.5">
              Synthesized clean-room 3D LUTs. Use the <strong>Pack</strong> tab to link external .CUBE packs like Shubz AI Labs 100 Cinema LUTs.
            </p>
          </div>
        </>
      )}

      {/* BUILT-IN VIDEO FX SHADERS & ADJUSTMENT LAYERS (Zero Downloads Needed!) */}
      {activeSection === 'fx' && (
        <div className="flex-1 overflow-y-auto sidebar-scroll p-2.5 space-y-3">
          {/* 1-Click / Draggable Adjustment Layer Card */}
          <button
            type="button"
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData('application/x-shutdacut-effect', JSON.stringify({ kind: 'adjustment' }));
              e.dataTransfer.effectAllowed = 'copy';
            }}
            onClick={() => addAdjustmentLayer()}
            title="Click to span full timeline, or drag onto any video track & timestamp"
            className="w-full p-2.5 rounded-md bg-violet-500/15 hover:bg-violet-500/25 border border-violet-400/50 text-left transition-colors flex items-center gap-2.5 cursor-grab active:cursor-grabbing"
          >
            <div className="w-8 h-8 rounded bg-violet-500/25 border border-violet-400/40 flex items-center justify-center shrink-0 text-violet-300">
              <Layers className="w-4 h-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[11px] font-bold text-[#F1F3F5]">+ Add Adjustment Layer</div>
              <div className="text-[9.5px] text-[#9AA0AC] leading-tight">
                Click or drag onto timeline — grade, transform &amp; blend all clips below
              </div>
            </div>
          </button>

          <div className="space-y-1.5">
            <div className="text-[9px] font-mono uppercase tracking-wider text-[#636976]">
              Built-In Video FX (Hover to Preview · 1:1 Export)
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {BUILTIN_VIDEO_FX.map((fx) => {
                const curVal = activeLutClip?.videoFx?.[fx.key] ?? 0;
                const isActive = curVal > 0.01;
                return (
                  <button
                    key={fx.key}
                    type="button"
                    draggable
                    onDragStart={(e) => {
                      clearHoverPreview();
                      e.dataTransfer.setData(
                        'application/x-shutdacut-effect',
                        JSON.stringify({ kind: 'videoFx', fxKey: fx.key, fxVal: fx.defaultVal, label: fx.label })
                      );
                      e.dataTransfer.effectAllowed = 'copy';
                    }}
                    onMouseEnter={() =>
                      scheduleHoverPreview(
                        {
                          kind: 'videoFx',
                          label: `${fx.label} (FX)`,
                          videoFx: { [fx.key]: fx.defaultVal },
                        },
                        45
                      )
                    }
                    onMouseLeave={clearHoverPreview}
                    onClick={() => {
                      clearHoverPreview();
                      if (!selectedClip || (selectedClip.kind !== 'video' && selectedClip.kind !== 'image' && selectedClip.kind !== 'adjustment')) {
                        pushToast('Select a video, image, or Adjustment Layer clip first', 'info');
                        return;
                      }
                      commitHistorySnapshot();
                      updateSelectedVideoFx({ [fx.key]: isActive ? 0 : fx.defaultVal });
                    }}
                    title={`${fx.desc} — hover to preview, click to ${isActive ? 'disable' : 'apply'}`}
                    className={`group rounded bg-carbon-900 hover:bg-carbon-800 border overflow-hidden text-left transition-colors ${
                      isActive
                        ? 'border-signal-500 ring-1 ring-signal-500/40'
                        : 'border-[var(--hairline)] hover:border-signal-500/60'
                    }`}
                  >
                    <div
                      className="h-12 relative flex items-center justify-center"
                      style={{ background: fx.previewGrad }}
                    >
                      <span
                        className={`absolute top-1 left-1 px-1 py-0.5 rounded text-[8px] font-mono uppercase ${
                          isActive ? 'bg-signal-500 text-[#0C0D0F] font-bold' : 'bg-black/75 text-white'
                        }`}
                      >
                        {isActive ? `${Math.round(curVal * 100)}%` : 'FX'}
                      </span>
                    </div>
                    <div className="px-1.5 py-1">
                      <div className="text-[10px] font-semibold text-[#F1F3F5] truncate">{fx.label}</div>
                    </div>
                  </button>
                );
              })}
            </div>
            <p className="text-[9.5px] text-[#636976] leading-relaxed pt-1">
              Fine-tune any active FX intensity in <strong>Inspector → Video → Video FX &amp; Cleanup</strong>.
            </p>
          </div>
        </div>
      )}

      {/* BUILT-IN TRANSITIONS & TRUE A→B DISSOLVES */}
      {activeSection === 'transitions' && (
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
                    draggable
                    onDragStart={(e) => {
                      clearHoverPreview();
                      e.dataTransfer.setData(
                        'application/x-shutdacut-effect',
                        JSON.stringify({ kind: 'transition', transitionType: tr.id, durationMs: transitionDurMs })
                      );
                      e.dataTransfer.effectAllowed = 'copy';
                    }}
                    onMouseEnter={() =>
                      scheduleHoverPreview({
                        kind: 'transition',
                        label: `${tr.label} (Transition)`,
                        transitionType: tr.id,
                        durationMs: transitionDurMs,
                      }, 45)
                    }
                    onMouseLeave={clearHoverPreview}
                    onClick={() => {
                      clearHoverPreview();
                      setSelectedClipTransition(tr.id, transitionDurMs);
                    }}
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
                    draggable
                    onDragStart={(e) => {
                      clearHoverPreview();
                      e.dataTransfer.setData(
                        'application/x-shutdacut-effect',
                        JSON.stringify({ kind: 'transition', transitionType: tr.id, durationMs: transitionDurMs })
                      );
                      e.dataTransfer.effectAllowed = 'copy';
                    }}
                    onMouseEnter={() =>
                      scheduleHoverPreview({
                        kind: 'transition',
                        label: `${tr.label} (Transition)`,
                        transitionType: tr.id,
                        durationMs: transitionDurMs,
                      }, 45)
                    }
                    onMouseLeave={clearHoverPreview}
                    onClick={() => {
                      clearHoverPreview();
                      setSelectedClipTransition(tr.id, transitionDurMs);
                    }}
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
      {activeSection === 'split' && (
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

      {/* LOCAL ASSETS PACK BROWSER (.CUBE LUTs, Overlays, .WEBM Stickers, SFX/Audio) */}
      {activeSection === 'pack' && (
        <>
          <div className="p-2.5 space-y-2 border-b border-[var(--hairline)] shrink-0">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleChooseFolder}
                disabled={scanning}
                className="flex-1 min-w-0 h-7 px-2 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[10px] font-semibold text-[#F1F3F5] flex items-center justify-center gap-1.5 transition-colors"
                title={packScan?.folderPath ? `${packScan.folderPath} — click to change folder` : 'Link any local folder with .cube LUTs, .mp4 overlays, .webm stickers, or .mp3 SFX'}
              >
                {scanning ? (
                  <Loader2 className="w-3 h-3 animate-spin text-signal-500 shrink-0" />
                ) : (
                  <FolderOpen className="w-3 h-3 text-signal-500 shrink-0" />
                )}
                <span className="truncate">
                  {packScan?.ok
                    ? `${packScan.folderPath.split(/[\\/]/).filter(Boolean).pop() || 'Asset Pack'}${
                        packScan.fonts && packScan.fonts.length > 0 ? ` · ${packScan.fonts.length} fonts` : ''
                      }`
                    : 'Link Asset Pack Folder…'}
                </span>
              </button>
              {packScan?.ok && (
                <>
                  <button
                    type="button"
                    onClick={handleOpenPackFolder}
                    className="h-7 w-7 rounded bg-carbon-900 hover:bg-carbon-800 border border-[var(--hairline)] flex items-center justify-center text-[#9AA0AC] hover:text-[#F1F3F5] shrink-0"
                    title="Open asset pack folder in Explorer"
                  >
                    <ExternalLink className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={handleRescan}
                    disabled={scanning}
                    className="h-7 w-7 rounded bg-carbon-900 hover:bg-carbon-800 border border-[var(--hairline)] flex items-center justify-center text-[#9AA0AC] hover:text-[#F1F3F5] shrink-0"
                    title="Rescan linked asset pack folder"
                  >
                    <RefreshCw className={`w-3 h-3 ${scanning ? 'animate-spin' : ''}`} />
                  </button>
                </>
              )}
            </div>

            {packScan?.ok && (
              <>
                <div className="flex items-center gap-1">
                  <div className="relative flex-1 min-w-0">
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
                  <button
                    type="button"
                    onClick={() => {
                      setFavoritesOnly((v) => !v);
                      setVisibleLimit(60);
                    }}
                    title={favoritesOnly ? 'Showing Starred Favorites (click to show all)' : `Filter Starred Favorites (${favorites.size})`}
                    className={`h-6 px-1.5 rounded border text-[9.5px] font-mono flex items-center gap-1 shrink-0 transition-colors ${
                      favoritesOnly
                        ? 'bg-amber-500/20 border-amber-400 text-amber-400 font-bold'
                        : 'bg-carbon-900 border-[var(--hairline)] text-[#9AA0AC] hover:text-amber-400'
                    }`}
                  >
                    <Star className={`w-2.5 h-2.5 ${favoritesOnly ? 'fill-amber-400' : ''}`} />
                    {favorites.size > 0 && <span>{favorites.size}</span>}
                  </button>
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
                        setSelectedGroup('all');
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
                {availableGroups.length > 1 && (
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[9px] font-mono uppercase text-[#636976] shrink-0">Pack</span>
                    <select
                      value={selectedGroup}
                      onChange={(e) => {
                        setSelectedGroup(e.target.value);
                        setVisibleLimit(60);
                      }}
                      className="flex-1 min-w-0 h-6 px-1.5 rounded bg-carbon-900 border border-[var(--hairline)] focus:border-signal-500/60 text-[10px] text-[#F1F3F5] outline-none truncate"
                      title="Filter by subfolder pack inside your linked local folder"
                    >
                      <option value="all">
                        All Folders ({availableGroups.reduce((s, g) => s + g.count, 0)})
                      </option>
                      {availableGroups.map((g) => (
                        <option key={g.name} value={g.name}>
                          {g.name} ({g.count})
                        </option>
                      ))}
                    </select>
                  </div>
                )}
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
              <div className="h-full min-h-[180px] rounded-md border border-dashed border-[var(--hairline-strong)] p-4 flex flex-col items-center justify-center text-center gap-2.5">
                <Sparkles className="w-5 h-5 text-signal-500" />
                <div className="text-[11px] font-semibold text-[#F1F3F5]">
                  Link Any Local Asset Pack
                </div>
                <p className="text-[10px] text-[#9AA0AC] leading-relaxed">
                  Point ShutDaCut at any local folder containing <strong>.CUBE</strong> 3D LUTs,{' '}
                  <strong>.MP4</strong> light leaks/bokeh overlays, alpha <strong>.WEBM</strong>{' '}
                  stickers, or <strong>.MP3</strong> SFX/music. Nothing is copied or uploaded.
                </p>
                <button
                  type="button"
                  onClick={handleChooseFolder}
                  disabled={scanning}
                  className="h-7 px-3 rounded bg-signal-500 hover:bg-signal-400 disabled:opacity-50 text-[#0C0D0F] text-[10.5px] font-bold flex items-center gap-1.5 transition-colors"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>Link Asset Pack Folder…</span>
                </button>
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="py-10 text-center text-[11px] text-[#636976]">
                No matching items in this category.
              </div>
            ) : category === 'audio' ? (
              <div className="space-y-1">
                {filteredItems.slice(0, visibleLimit).map((item) => {
                  const isBusy = busyId === item.id;
                  const isPlayingThis = playingAudioId === item.id;
                  const isFav = favorites.has(item.filePath);
                  return (
                    <div
                      key={item.id}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData(
                          'application/x-shutdacut-effect',
                          JSON.stringify({
                            kind: 'packItem',
                            filePath: item.filePath,
                            category: item.category,
                            blendMode: item.blendMode,
                            name: item.name,
                          })
                        );
                        e.dataTransfer.effectAllowed = 'copy';
                      }}
                      onClick={() => !isBusy && handleApplyEffectItem(item)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if ((e.key === 'Enter' || e.key === ' ') && !isBusy) handleApplyEffectItem(item);
                      }}
                      title={`${item.name} — click ▶ to audition, click row to drop on audio track`}
                      className="w-full px-1.5 py-1.5 rounded bg-carbon-900 hover:bg-carbon-800 border border-[var(--hairline)] hover:border-signal-500/60 flex items-center gap-1.5 text-left transition-colors cursor-pointer"
                    >
                      <button
                        type="button"
                        onClick={(e) => toggleAudition(item, e)}
                        className={`w-5 h-5 rounded flex items-center justify-center shrink-0 transition-colors ${
                          isPlayingThis
                            ? 'bg-emerald-500 text-[#0C0D0F]'
                            : 'bg-carbon-800 hover:bg-emerald-500/25 text-emerald-400'
                        }`}
                        title={isPlayingThis ? 'Stop preview' : 'Audition sound'}
                      >
                        {isBusy ? (
                          <Loader2 className="w-2.5 h-2.5 animate-spin" />
                        ) : isPlayingThis ? (
                          <Square className="w-2.5 h-2.5 fill-current" />
                        ) : (
                          <Play className="w-2.5 h-2.5 fill-current ml-0.5" />
                        )}
                      </button>
                      <span className="text-[10.5px] font-medium text-[#F1F3F5] truncate flex-1">
                        {item.name}
                      </span>
                      <span className="px-1 py-0.5 rounded bg-carbon-800 border border-[var(--hairline)] text-[8px] font-mono uppercase text-[#9AA0AC] shrink-0">
                        {item.subLabel || 'Audio'}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => toggleFavorite(item.filePath, e)}
                        className={`w-4 h-4 grid place-items-center shrink-0 transition-colors ${
                          isFav ? 'text-amber-400' : 'text-[#636976] hover:text-amber-400'
                        }`}
                        title={isFav ? 'Remove from Favorites' : 'Add to Favorites'}
                      >
                        <Star className={`w-2.5 h-2.5 ${isFav ? 'fill-amber-400' : ''}`} />
                      </button>
                    </div>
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
                    const isFav = favorites.has(item.filePath);
                    const autoLutThumb =
                      item.category === 'lut' && !item.thumbnailUrl
                        ? getOrQueueLutThumb(item.filePath)
                        : null;
                    const resolvedThumb = item.thumbnailUrl || autoLutThumb;
                    const Icon =
                      item.category === 'lut'
                        ? Palette
                        : item.category === 'overlay'
                          ? Film
                          : item.category === 'sticker'
                            ? Sticker
                            : Music;
                    return (
                      <div
                        key={item.id}
                        draggable
                        onDragStart={(e) => {
                          clearHoverPreview();
                          e.dataTransfer.setData(
                            'application/x-shutdacut-effect',
                            JSON.stringify({
                              kind: 'packItem',
                              filePath: item.filePath,
                              category: item.category,
                              blendMode: item.blendMode,
                              name: item.name,
                            })
                          );
                          e.dataTransfer.effectAllowed = 'copy';
                        }}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if ((e.key === 'Enter' || e.key === ' ') && !isBusy) handleApplyEffectItem(item);
                        }}
                        onMouseEnter={() => {
                          if (item.category === 'lut') {
                            scheduleHoverPreview({
                              kind: 'lut',
                              label: `${item.name} (LUT)`,
                              lutPath: item.filePath,
                            });
                          } else if (item.category === 'overlay') {
                            scheduleHoverPreview({
                              kind: 'overlay',
                              label: `${item.name} (FX)`,
                              mediaUrl: item.mediaUrl,
                              filePath: item.filePath,
                              blendMode: item.blendMode || 'screen',
                            }, 85);
                          } else if (item.category === 'sticker') {
                            scheduleHoverPreview({
                              kind: 'sticker',
                              label: `${item.name} (Sticker)`,
                              mediaUrl: item.mediaUrl,
                              filePath: item.filePath,
                            }, 85);
                          }
                        }}
                        onMouseLeave={clearHoverPreview}
                        onClick={() => !isBusy && handleApplyEffectItem(item)}
                        title={`${item.name}${item.group ? ` [${item.group}]` : ''} — hover to preview, click to ${
                          isActiveLut
                            ? 'remove 3D LUT'
                            : item.category === 'lut'
                              ? 'apply 3D LUT to footage'
                              : 'stack onto timeline'
                        }`}
                        className={`group rounded bg-carbon-900 hover:bg-carbon-800 border overflow-hidden text-left transition-colors cursor-pointer ${
                          isActiveLut
                            ? 'border-signal-500 ring-1 ring-signal-500/40'
                            : 'border-[var(--hairline)] hover:border-signal-500/60'
                        }`}
                      >
                        <div className="h-14 bg-[#08090B] relative flex items-center justify-center overflow-hidden">
                          {resolvedThumb ? (
                            <img
                              src={resolvedThumb}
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
                          <button
                            type="button"
                            onClick={(e) => toggleFavorite(item.filePath, e)}
                            title={isFav ? 'Remove from Favorites' : 'Star Favorite'}
                            className={`absolute top-1 right-1 w-4 h-4 rounded bg-black/65 grid place-items-center transition-opacity ${
                              isFav
                                ? 'opacity-100 text-amber-400'
                                : 'opacity-0 group-hover:opacity-100 text-white/80 hover:text-amber-400'
                            }`}
                          >
                            <Star className={`w-2.5 h-2.5 ${isFav ? 'fill-amber-400' : ''}`} />
                          </button>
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
                          {item.group && item.group !== 'Core Pack' && selectedGroup === 'all' && (
                            <div className="text-[8.5px] text-[#636976] truncate">
                              {item.group}
                            </div>
                          )}
                        </div>
                      </div>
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
