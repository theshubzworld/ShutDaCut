import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, RefreshCw, Search, Star, Type } from 'lucide-react';
import { TITLE_CATEGORIES, TITLE_TEMPLATES, type TitleTemplateSpec } from '../../shared/titles';
import type { TitleCategory } from '../../shared/types';
import { clearHoverPreview, scheduleHoverPreview } from '../engine/hoverPreview';
import {
  deleteCustomTitlePreset,
  loadSavedTitlePresets,
  subscribeCustomPresets,
  type SavedTitlePreset,
} from '../engine/customPresets';
import { renderTitleThumbnail } from '../engine/titleRenderer';
import { useEditorStore } from '../store/editorStore';

const TITLE_FAVS_KEY = 'shutdacut-title-favorites-v1';

function loadTitleFavs(): Set<string> {
  try {
    const raw = localStorage.getItem(TITLE_FAVS_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.filter((x): x is string => typeof x === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

const TitleThumbCard: React.FC<{
  spec: TitleTemplateSpec;
  isCurrentSelectedStyle: boolean;
  isFavorite: boolean;
  swapMode: boolean;
  onToggleFavorite: (e: React.MouseEvent) => void;
  onSelect: () => void;
}> = ({ spec, isCurrentSelectedStyle, isFavorite, swapMode, onToggleFavorite, onSelect }) => {
  const cardRef = useRef<HTMLButtonElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [inView, setInView] = useState(false);
  const [hovered, setHovered] = useState(false);

  // Lazy-render thumbnails only once scrolled near viewport so 100 cards open instantaneously!
  useEffect(() => {
    const el = cardRef.current;
    if (!el || inView) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          obs.disconnect();
        }
      },
      { rootMargin: '160px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [inView]);

  const staticFrac = spec.engine === 'credits_roll' ? 0.36 : spec.engine === 'countdown_reveal' ? 0.22 : 0.48;

  // Initial static frame once visible
  useEffect(() => {
    if (!inView) return;
    const c = canvasRef.current;
    if (!c) return;
    renderTitleThumbnail(c, spec.id, staticFrac);
  }, [inView, spec.id, staticFrac]);

  // Animate thumbnail smoothly on hover!
  useEffect(() => {
    if (!hovered) return;
    let rafId = 0;
    const start = performance.now();
    const loopMs = 2400;
    const tick = (now: number) => {
      const c = canvasRef.current;
      if (c) {
        const frac = ((now - start) % loopMs) / loopMs;
        renderTitleThumbnail(c, spec.id, frac);
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      const c = canvasRef.current;
      if (c) renderTitleThumbnail(c, spec.id, staticFrac);
    };
  }, [hovered, spec.id, staticFrac]);

  return (
    <button
      ref={cardRef}
      type="button"
      onMouseEnter={() => {
        setInView(true);
        setHovered(true);
        scheduleHoverPreview(
          {
            kind: 'title',
            label: `${spec.name} (Title)`,
            templateId: spec.id,
          },
          45
        );
      }}
      onMouseLeave={() => {
        setHovered(false);
        clearHoverPreview();
      }}
      onClick={() => {
        clearHoverPreview();
        onSelect();
      }}
      title={`${spec.name} — ${spec.desc}. Hover to live-preview on monitor, click to ${swapMode ? 'swap selected title style' : 'drop at playhead'}.`}
      className={`group rounded border overflow-hidden text-left transition-all flex flex-col bg-carbon-900 ${
        isCurrentSelectedStyle
          ? 'border-signal-500 ring-1 ring-signal-500/40'
          : 'border-[var(--hairline)] hover:border-signal-500/70'
      }`}
    >
      <div className="relative aspect-video w-full bg-[#0E1117] overflow-hidden">
        <canvas ref={canvasRef} width={280} height={158} className="w-full h-full block" />
        <div
          role="button"
          tabIndex={-1}
          onClick={onToggleFavorite}
          title={isFavorite ? 'Remove from Favorites' : 'Star Favorite'}
          className={`absolute top-1 left-1 p-1 rounded bg-black/60 hover:bg-black/85 transition-opacity ${
            isFavorite ? 'opacity-100 text-amber-400' : 'opacity-0 group-hover:opacity-100 text-white/70 hover:text-amber-300'
          }`}
        >
          <Star className={`w-2.5 h-2.5 ${isFavorite ? 'fill-amber-400' : ''}`} />
        </div>
        <div className="absolute top-1 right-1 opacity-0 group-hover:opacity-100 transition-opacity px-1.5 py-0.5 rounded bg-signal-500 text-[#0C0D0F] text-[9px] font-bold flex items-center gap-0.5 shadow">
          {swapMode ? <RefreshCw className="w-2.5 h-2.5" /> : <Plus className="w-2.5 h-2.5" />}
          <span>{swapMode ? 'Swap' : 'Add'}</span>
        </div>
        {isCurrentSelectedStyle && (
          <div className="absolute bottom-1 left-1 px-1 py-0.5 rounded bg-signal-500/90 text-[#0C0D0F] text-[8px] font-bold uppercase tracking-wide">
            Active
          </div>
        )}
      </div>
      <div className="px-1.5 py-1.5 min-w-0">
        <div className="text-[10.5px] font-semibold text-[#F1F3F5] truncate leading-tight">
          {spec.name}
        </div>
        <div className="text-[9px] text-[#636976] truncate mt-0.5">{spec.desc}</div>
      </div>
    </button>
  );
};

export const TitlesLibrary: React.FC = () => {
  const { clips, selectedClipId, addTitleClip, addCustomTitleClip, applyTitleTemplateToSelected, addTextClip, pushToast } =
    useEditorStore();
  const [category, setCategory] = useState<'all' | TitleCategory>('all');
  const [search, setSearch] = useState('');
  const [swapMode, setSwapMode] = useState(false);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [favorites, setFavorites] = useState<Set<string>>(() => loadTitleFavs());
  const [savedTitles, setSavedTitles] = useState<SavedTitlePreset[]>(() => loadSavedTitlePresets());

  useEffect(() => {
    return subscribeCustomPresets(() => setSavedTitles(loadSavedTitlePresets()));
  }, []);

  const selectedTextClip = useMemo(
    () => clips.find((c) => c.id === selectedClipId && c.kind === 'text') ?? null,
    [clips, selectedClipId]
  );

  useEffect(() => {
    if (!selectedTextClip && swapMode) setSwapMode(false);
  }, [selectedTextClip, swapMode]);

  useEffect(() => () => clearHoverPreview(), []);

  const toggleFavorite = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setFavorites((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(TITLE_FAVS_KEY, JSON.stringify([...next]));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return TITLE_TEMPLATES.filter((t) => {
      if (favoritesOnly && !favorites.has(t.id)) return false;
      if (category !== 'all' && t.category !== category) return false;
      if (q && !t.name.toLowerCase().includes(q) && !t.desc.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [category, search, favoritesOnly, favorites]);

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      {/* Top Search + Favorites + Category Filter */}
      <div className="p-2.5 space-y-2 border-b border-[var(--hairline)] shrink-0">
        <div className="flex items-center gap-1">
          <div className="relative flex-1 min-w-0">
            <Search className="w-3 h-3 text-[#636976] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={`Search ${TITLE_TEMPLATES.length} motion titles…`}
              className="w-full h-7 pl-6 pr-2 rounded bg-carbon-900 border border-[var(--hairline)] focus:border-signal-500/60 text-[11px] text-[#F1F3F5] placeholder-[#636976] outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => setFavoritesOnly((v) => !v)}
            className={`h-7 px-1.5 rounded border flex items-center justify-center transition-colors shrink-0 ${
              favoritesOnly
                ? 'bg-amber-500/20 border-amber-400/60 text-amber-300'
                : 'bg-carbon-900 border-[var(--hairline)] text-[#9AA0AC] hover:text-amber-300'
            }`}
            title={favoritesOnly ? 'Showing Starred Favorites (click to show all)' : `Filter Starred Titles (${favorites.size})`}
          >
            <Star className={`w-3 h-3 ${favoritesOnly ? 'fill-amber-400' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => {
              addTextClip('New Caption', 'minimal');
              pushToast('Added plain caption on T1', 'success');
            }}
            className="h-7 px-2 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[10px] font-semibold text-[#F1F3F5] flex items-center gap-1 shrink-0"
            title="Drop a simple plain text caption at the playhead"
          >
            <Type className="w-3 h-3 text-signal-500" />
            <span>Plain</span>
          </button>
        </div>

        {/* 6-Category Filter Pills */}
        <div className="flex flex-wrap gap-1">
          {TITLE_CATEGORIES.map((cat) => {
            const count =
              cat.id === 'all'
                ? TITLE_TEMPLATES.length
                : TITLE_TEMPLATES.filter((t) => t.category === cat.id).length;
            const active = category === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategory(cat.id)}
                className={`h-5 px-1.5 rounded text-[9.5px] font-semibold border transition-colors ${
                  active
                    ? 'bg-signal-500 text-[#0C0D0F] border-signal-400'
                    : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
                }`}
              >
                {cat.label} <span className="opacity-70 font-mono">{count}</span>
              </button>
            );
          })}
        </div>

        {/* Context Banner when a Text/Title Clip is Selected */}
        {selectedTextClip && (
          <div className="flex items-center justify-between gap-1.5 px-2 py-1 rounded bg-carbon-900 border border-[var(--hairline-strong)]">
            <span className="text-[9.5px] text-[#9AA0AC] truncate">
              Click action: <strong className="text-[#F1F3F5]">{swapMode ? 'Swap selected' : 'Add new'}</strong>
            </span>
            <button
              type="button"
              onClick={() => setSwapMode((v) => !v)}
              className={`h-5 px-1.5 rounded text-[9px] font-bold border transition-colors shrink-0 ${
                swapMode
                  ? 'bg-signal-500 text-[#0C0D0F] border-signal-400'
                  : 'bg-carbon-800 text-signal-400 border-signal-500/40 hover:bg-signal-500/15'
              }`}
              title="Toggle between adding a new Title clip or swapping the template on your currently selected title"
            >
              {swapMode ? '↻ Swapping' : '↻ Swap Style'}
            </button>
          </div>
        )}
      </div>

      {/* 2-Column Visual Motion Title Grid */}
      <div className="flex-1 overflow-y-auto sidebar-scroll p-2.5">
        {savedTitles.length > 0 && !search.trim() && category === 'all' && !favoritesOnly && (
          <div className="mb-3 pb-2.5 border-b border-[var(--hairline)] space-y-1.5">
            <div className="text-[9.5px] font-bold uppercase tracking-wider text-amber-300 flex items-center gap-1">
              <Star className="w-2.5 h-2.5 fill-amber-300" /> My Saved Titles ({savedTitles.length})
            </div>
            <div className="flex flex-wrap gap-1">
              {savedTitles.map((st) => (
                <div
                  key={st.id}
                  className="flex items-center rounded bg-carbon-900 border border-amber-400/40 overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => addCustomTitleClip(st.textStyle, st.name, st.defaultX)}
                    className="h-6 px-2 text-[10px] font-semibold text-[#F1F3F5] hover:text-amber-300 truncate max-w-[140px]"
                    title={`Click to drop saved title "${st.name}" at playhead`}
                  >
                    ✦ {st.name}
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteCustomTitlePreset(st.id)}
                    className="h-6 px-1 text-[#636976] hover:text-rose-400 text-[10px]"
                    title="Delete saved title"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
        {filtered.length === 0 ? (
          <div className="py-10 text-center text-[11px] text-[#636976]">
            {favoritesOnly
              ? 'No starred favorite titles yet — click ★ on any title card.'
              : `No title templates match “${search}”.`}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {filtered.map((spec) => (
              <TitleThumbCard
                key={spec.id}
                spec={spec}
                isCurrentSelectedStyle={selectedTextClip?.textStyle?.titleTemplate === spec.id}
                isFavorite={favorites.has(spec.id)}
                swapMode={Boolean(selectedTextClip && swapMode)}
                onToggleFavorite={(e) => toggleFavorite(spec.id, e)}
                onSelect={() => {
                  if (selectedTextClip && swapMode) {
                    applyTitleTemplateToSelected(spec.id);
                  } else {
                    addTitleClip(spec.id);
                  }
                }}
              />
            ))}
          </div>
        )}
        <p className="mt-3 text-[9.5px] text-[#636976] text-center leading-relaxed">
          {TITLE_TEMPLATES.length} built-in Motion Titles · Hover to preview live · Double-click on canvas to edit.
        </p>
      </div>
    </div>
  );
};
