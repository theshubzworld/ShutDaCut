import React, { useEffect, useState } from 'react';
import {
  ArrowCounterClockwise,
  Check,
  Eye,
  FilmStrip,
  Scissors,
  Sparkle,
  X,
} from '@phosphor-icons/react';
import {
  useEditorStore,
  type CornerStyleMode,
  type IconPackMode,
  type LayoutFeelMode,
  type StudioThemeId,
} from '../store/editorStore';
import { DuotoneSwatches, resolveIconWeight } from './StudioIcons';

interface SkinCardSpec {
  id: StudioThemeId;
  name: string;
  tagline: string;
  group: 'flagship' | 'classic';
  badge: string;
  defaultIcons: string;
  defaultLayout: 'Floating' | 'Docked';
  shellBg: string;
  shellPattern?: string;
  panelBg: string;
  panelBorder: string;
  panelRadius: number;
  gap: number;
  accent: string;
  ctaBg: string;
  ctaFg: string;
  ctaPill: boolean;
  clipFrame: string;
  topGlow?: string;
  isLight?: boolean;
}

export const STUDIO_SKINS: SkinCardSpec[] = [
  {
    id: 'nixtio',
    name: 'Nixtio Bento',
    tagline: 'Floating dark modules · White pill CTA',
    group: 'flagship',
    badge: 'Flagship',
    defaultIcons: 'Duotone',
    defaultLayout: 'Floating',
    shellBg: '#0b0c10',
    panelBg: '#171920',
    panelBorder: 'rgba(255,255,255,0.12)',
    panelRadius: 7,
    gap: 3,
    accent: '#f28c28',
    ctaBg: '#ffffff',
    ctaFg: '#0b0c10',
    ctaPill: true,
    clipFrame: '#ffffff',
  },
  {
    id: 'liquid',
    name: 'Liquid Glass',
    tagline: 'Frosted iOS glass · Soft SF icons',
    group: 'flagship',
    badge: 'iOS 26',
    defaultIcons: 'Soft Fill',
    defaultLayout: 'Floating',
    shellBg: 'radial-gradient(circle at 20% 20%, #1d3557, #0b101d 70%)',
    panelBg: 'rgba(28, 36, 54, 0.72)',
    panelBorder: 'rgba(255,255,255,0.22)',
    panelRadius: 8,
    gap: 4,
    accent: '#38bdf8',
    ctaBg: '#38bdf8',
    ctaFg: '#06131f',
    ctaPill: true,
    clipFrame: '#7dd3fc',
  },
  {
    id: 'alabaster',
    name: 'Alabaster Ink',
    tagline: 'Daylight gallery · Pure black CTA',
    group: 'flagship',
    badge: 'Daylight',
    defaultIcons: 'Soft Fill',
    defaultLayout: 'Floating',
    shellBg: '#e9ecef',
    panelBg: '#ffffff',
    panelBorder: 'rgba(15,23,42,0.12)',
    panelRadius: 7,
    gap: 3,
    accent: '#2563eb',
    ctaBg: '#0f172a',
    ctaFg: '#ffffff',
    ctaPill: true,
    clipFrame: '#0f172a',
    isLight: true,
  },
  {
    id: 'obsidian',
    name: 'Obsidian Dot',
    tagline: 'Dot-matrix canvas · Hairline icons',
    group: 'flagship',
    badge: 'Pro Dark',
    defaultIcons: 'Hairline',
    defaultLayout: 'Floating',
    shellBg: '#08090b',
    shellPattern: 'radial-gradient(rgba(255,255,255,0.22) 0.7px, transparent 0.7px)',
    panelBg: '#121318',
    panelBorder: 'rgba(255,255,255,0.14)',
    panelRadius: 6,
    gap: 3,
    accent: '#f28c28',
    ctaBg: '#ffffff',
    ctaFg: '#08090b',
    ctaPill: true,
    clipFrame: '#ffffff',
    topGlow: 'linear-gradient(90deg, transparent, rgba(255,180,100,0.7), rgba(147,197,253,0.6), transparent)',
  },
  {
    id: 'dark',
    name: 'Carbon Pro',
    tagline: 'Zero-gap NLE · Broadcast graphite',
    group: 'classic',
    badge: 'Classic',
    defaultIcons: 'Duotone',
    defaultLayout: 'Docked',
    shellBg: '#0d0f13',
    panelBg: '#171a20',
    panelBorder: 'rgba(255,255,255,0.09)',
    panelRadius: 0,
    gap: 1,
    accent: '#f28c28',
    ctaBg: '#f28c28',
    ctaFg: '#0e1014',
    ctaPill: false,
    clipFrame: '#f28c28',
  },
  {
    id: 'espresso',
    name: 'Tactile Espresso',
    tagline: 'Warm cocoa deck · Bold icons',
    group: 'classic',
    badge: 'Warm',
    defaultIcons: 'Bold',
    defaultLayout: 'Floating',
    shellBg: '#120f0d',
    panelBg: '#1b1714',
    panelBorder: 'rgba(255,236,214,0.14)',
    panelRadius: 4,
    gap: 2,
    accent: '#f59e3d',
    ctaBg: '#f59e3d',
    ctaFg: '#140f0c',
    ctaPill: false,
    clipFrame: '#f59e3d',
  },
  {
    id: 'paper',
    name: 'Warm Paper',
    tagline: 'Editorial ivory · Burnt terracotta',
    group: 'classic',
    badge: 'Editorial',
    defaultIcons: 'Duotone',
    defaultLayout: 'Floating',
    shellBg: '#e7e0d4',
    panelBg: '#faf7f1',
    panelBorder: 'rgba(24,25,32,0.14)',
    panelRadius: 6,
    gap: 3,
    accent: '#c85a17',
    ctaBg: '#c85a17',
    ctaFg: '#fffdf9',
    ctaPill: false,
    clipFrame: '#c85a17',
    isLight: true,
  },
  {
    id: 'matcha',
    name: 'Matcha Zen',
    tagline: 'Botanical sage · Soft pill controls',
    group: 'classic',
    badge: 'Botanical',
    defaultIcons: 'Soft Fill',
    defaultLayout: 'Floating',
    shellBg: '#d7e5d3',
    panelBg: '#f5f9f3',
    panelBorder: 'rgba(20,38,25,0.14)',
    panelRadius: 7,
    gap: 3,
    accent: '#2e7d4f',
    ctaBg: '#2e7d4f',
    ctaFg: '#f8fffa',
    ctaPill: true,
    clipFrame: '#2e7d4f',
    isLight: true,
  },
];

const ICON_PACK_OPTIONS: Array<{
  id: IconPackMode;
  label: string;
  weight?: 'fill' | 'duotone' | 'regular' | 'bold';
}> = [
  { id: 'auto', label: 'Auto' },
  { id: 'fill', label: 'Soft Fill', weight: 'fill' },
  { id: 'duotone', label: 'Duotone', weight: 'duotone' },
  { id: 'regular', label: 'Hairline', weight: 'regular' },
  { id: 'bold', label: 'Bold', weight: 'bold' },
];

const LAYOUT_OPTIONS: Array<{ id: LayoutFeelMode; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'floating', label: 'Floating Bento' },
  { id: 'docked', label: 'Docked NLE' },
];

const CORNER_OPTIONS: Array<{ id: CornerStyleMode; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'sharp', label: '4px' },
  { id: 'modern', label: '8px' },
  { id: 'pill', label: 'Pill' },
];

const MiniPreview: React.FC<{ skin: SkinCardSpec }> = ({ skin }) => {
  const barText = skin.isLight ? 'rgba(15,23,42,0.16)' : 'rgba(255,255,255,0.14)';
  const subtleBox = skin.isLight ? 'rgba(15,23,42,0.07)' : 'rgba(255,255,255,0.06)';
  return (
    <div
      className="relative w-full h-[64px] rounded-lg overflow-hidden border border-black/25 flex flex-col"
      style={{
        background: skin.shellBg,
        backgroundImage: skin.shellPattern
          ? `${skin.shellPattern}, linear-gradient(${skin.shellBg}, ${skin.shellBg})`
          : undefined,
        backgroundSize: skin.shellPattern ? '7px 7px' : undefined,
        padding: skin.gap,
        gap: skin.gap,
      }}
    >
      {/* Mini TopBar */}
      <div
        className="h-3 shrink-0 flex items-center justify-between px-1.5"
        style={{
          background: skin.panelBg,
          border: `1px solid ${skin.panelBorder}`,
          borderRadius: Math.min(skin.panelRadius, 4),
        }}
      >
        <div className="flex items-center gap-1">
          <span className="w-1.5 h-1.5 rounded-full" style={{ background: skin.accent }} />
          <span className="w-6 h-1 rounded-full" style={{ background: barText }} />
        </div>
        <span
          className="h-1.5 px-1 inline-flex items-center text-[4.5px] font-bold"
          style={{
            background: skin.ctaBg,
            color: skin.ctaFg,
            borderRadius: skin.ctaPill ? 999 : 2,
          }}
        >
          EXP
        </span>
      </div>

      {/* Mini Workspace */}
      <div className="flex-1 min-h-0 flex" style={{ gap: skin.gap }}>
        <div
          className="w-[24%] p-0.5 flex flex-col gap-0.5"
          style={{
            background: skin.panelBg,
            border: `1px solid ${skin.panelBorder}`,
            borderRadius: skin.panelRadius,
          }}
        >
          <div className="h-2 rounded-sm" style={{ background: subtleBox }} />
          <div className="h-2 rounded-sm" style={{ background: subtleBox }} />
        </div>

        <div
          className="relative flex-1 overflow-hidden flex items-center justify-center"
          style={{
            background: skin.panelBg,
            border: `1px solid ${skin.panelBorder}`,
            borderRadius: skin.panelRadius,
          }}
        >
          {skin.topGlow && (
            <div className="absolute top-0 inset-x-2 h-[1.5px]" style={{ background: skin.topGlow }} />
          )}
          <div
            className="w-[68%] h-[70%] rounded-[2px] flex items-center justify-center"
            style={{
              background: skin.isLight
                ? 'linear-gradient(135deg, #1e293b, #334155)'
                : 'linear-gradient(135deg, #27324a, #10141f)',
            }}
          >
            <span className="w-2 h-2 rounded-full opacity-80" style={{ background: skin.accent }} />
          </div>
        </div>

        <div
          className="w-[25%] p-0.5 flex flex-col justify-center gap-1"
          style={{
            background: skin.panelBg,
            border: `1px solid ${skin.panelBorder}`,
            borderRadius: skin.panelRadius,
          }}
        >
          <div className="h-1 rounded-full overflow-hidden" style={{ background: subtleBox }}>
            <div className="w-[65%] h-full" style={{ background: skin.accent }} />
          </div>
          <div className="h-1 rounded-full overflow-hidden" style={{ background: subtleBox }}>
            <div className="w-[42%] h-full" style={{ background: barText }} />
          </div>
        </div>
      </div>

      {/* Mini Timeline */}
      <div
        className="h-4 shrink-0 px-1 flex items-center gap-1 relative"
        style={{
          background: skin.panelBg,
          border: `1px solid ${skin.panelBorder}`,
          borderRadius: Math.min(skin.panelRadius, 5),
        }}
      >
        <div className="h-2 w-[26%] rounded-[2px]" style={{ background: subtleBox }} />
        <div
          className="h-2.5 w-[40%] rounded-[2px] flex items-center justify-between px-[1px]"
          style={{
            background: `${skin.accent}33`,
            border: `1.5px solid ${skin.clipFrame}`,
          }}
        >
          <span className="w-[1.5px] h-1 rounded-full" style={{ background: skin.clipFrame }} />
          <span className="w-[1.5px] h-1 rounded-full" style={{ background: skin.clipFrame }} />
        </div>
        <div className="h-2 flex-1 rounded-[2px]" style={{ background: subtleBox }} />
        <div className="absolute top-0 bottom-0 left-[44%] w-[1.5px]" style={{ background: skin.accent }} />
      </div>
    </div>
  );
};

export const AppearanceModal: React.FC = () => {
  const {
    appearanceModalOpen,
    setAppearanceModalOpen,
    theme,
    setTheme,
    iconPack,
    setIconPack,
    layoutMode,
    setLayoutMode,
    cornerStyle,
    setCornerStyle,
    previewTheme,
    previewIconPack,
    previewLayoutMode,
    previewCornerStyle,
    setAppearancePreview,
    resetAppearanceDefaults,
  } = useEditorStore();

  const [hoverPreviewEnabled, setHoverPreviewEnabled] = useState(true);
  const [peeking, setPeeking] = useState(false);

  // Release peek cleanly if pointer releases outside the button
  useEffect(() => {
    if (!peeking) return;
    const stopPeek = () => setPeeking(false);
    window.addEventListener('pointerup', stopPeek);
    window.addEventListener('pointercancel', stopPeek);
    return () => {
      window.removeEventListener('pointerup', stopPeek);
      window.removeEventListener('pointercancel', stopPeek);
    };
  }, [peeking]);

  if (!appearanceModalOpen) return null;

  const effectiveTheme = previewTheme ?? theme;
  const effectiveIconPack = previewIconPack ?? iconPack;
  const isPreviewing = Boolean(
    (previewTheme && previewTheme !== theme) ||
      (previewIconPack && previewIconPack !== iconPack) ||
      (previewLayoutMode && previewLayoutMode !== layoutMode) ||
      (previewCornerStyle && previewCornerStyle !== cornerStyle)
  );
  const displaySkin = STUDIO_SKINS.find((s) => s.id === effectiveTheme) ?? STUDIO_SKINS[0];
  const resolvedWeight = resolveIconWeight(effectiveTheme, effectiveIconPack);
  const flagshipSkins = STUDIO_SKINS.filter((s) => s.group === 'flagship');
  const classicSkins = STUDIO_SKINS.filter((s) => s.group === 'classic');

  const renderSkinCard = (skin: SkinCardSpec) => {
    const active = theme === skin.id;
    const hovered = previewTheme === skin.id && !active;
    return (
      <button
        key={skin.id}
        type="button"
        onMouseEnter={() => {
          if (hoverPreviewEnabled) setAppearancePreview({ theme: skin.id });
        }}
        onMouseLeave={() => {
          if (hoverPreviewEnabled) setAppearancePreview({ theme: null });
        }}
        onClick={() => setTheme(skin.id)}
        className={`group text-left p-2 rounded-xl border transition-all flex flex-col gap-1.5 ${
          active
            ? 'bg-signal-500/15 border-signal-500 ring-1 ring-signal-500/50 shadow-md'
            : hovered
              ? 'bg-carbon-800 border-signal-500/70 ring-1 ring-signal-500/30'
              : 'bg-carbon-900/75 border-[var(--hairline)] hover:border-[var(--hairline-strong)] hover:bg-carbon-800/80'
        }`}
      >
        <MiniPreview skin={skin} />

        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center justify-between gap-1">
            <span className="font-display text-[11.5px] font-bold text-ink truncate">{skin.name}</span>
            {active ? (
              <span className="w-4 h-4 rounded-full bg-signal-500 text-signal-fg grid place-items-center shrink-0">
                <Check weight="bold" className="w-2.5 h-2.5" />
              </span>
            ) : hovered ? (
              <span className="text-[8.5px] font-mono uppercase px-1 py-0.5 rounded bg-signal-500/20 text-signal-500 font-semibold shrink-0">
                Live
              </span>
            ) : (
              <span className="text-[8.5px] font-mono uppercase px-1 py-0.5 rounded bg-carbon-850 border border-[var(--hairline)] text-ink-muted shrink-0">
                {skin.badge}
              </span>
            )}
          </div>
          <p className="text-[9.5px] text-ink-2 leading-tight line-clamp-1">{skin.tagline}</p>
        </div>
      </button>
    );
  };

  return (
    <aside
      onMouseLeave={() => {
        if (hoverPreviewEnabled) setAppearancePreview(null);
      }}
      className={`fixed top-[54px] right-2.5 bottom-2.5 z-50 w-[374px] max-w-[calc(100vw-20px)] flex flex-col rounded-2xl bg-carbon-850/95 backdrop-blur-xl border border-[var(--hairline-strong)] shadow-2xl overflow-hidden transition-opacity duration-150 ${
        peeking ? 'opacity-10 pointer-events-none' : 'opacity-100'
      }`}
      aria-label="Appearance Studio"
    >
      {/* Header */}
      <div className="px-3.5 py-3 bg-carbon-900/90 border-b border-[var(--hairline)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-signal-500/15 border border-signal-500/40 text-signal-500 grid place-items-center shrink-0">
            <DuotoneSwatches className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h2 className="font-display text-[13px] font-bold text-ink truncate">Appearance Studio</h2>
            </div>
            <div className="flex items-center gap-1.5 text-[10px]">
              {isPreviewing ? (
                <span className="inline-flex items-center gap-1 font-mono font-semibold text-signal-500">
                  <span className="w-1.5 h-1.5 rounded-full bg-signal-500 animate-pulse" />
                  Previewing: {displaySkin.name}
                </span>
              ) : (
                <span className="text-ink-2 truncate">Active: {displaySkin.name}</span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onPointerDown={() => setPeeking(true)}
            className="h-7 px-2 rounded-lg bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline)] text-ink-2 hover:text-ink flex items-center gap-1 text-[10px] font-medium transition-colors"
            title="Hold to temporarily hide drawer and inspect the full workspace behind it"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>Peek</span>
          </button>
          <button
            type="button"
            onClick={() => setAppearanceModalOpen(false)}
            className="w-7 h-7 rounded-lg bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline)] text-ink-2 hover:text-ink grid place-items-center transition-colors"
            title="Close Appearance Studio (Esc)"
          >
            <X weight="bold" className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Live Hover-Preview Toggle Bar */}
      <div className="px-3.5 py-2 bg-carbon-900/55 border-b border-[var(--hairline)] flex items-center justify-between gap-2 shrink-0">
        <div className="text-[10.5px] text-ink-2 leading-tight">
          <span className="font-semibold text-ink">Hover to Preview</span>
          <span className="text-ink-muted"> · Click any card to apply</span>
        </div>
        <button
          type="button"
          onClick={() => {
            const next = !hoverPreviewEnabled;
            setHoverPreviewEnabled(next);
            if (!next) setAppearancePreview(null);
          }}
          className={`pro-switch ${hoverPreviewEnabled ? 'is-on' : ''}`}
          title="Toggle live hover-to-preview (like LUT preview)"
          aria-pressed={hoverPreviewEnabled}
        >
          <span className="pro-switch-thumb" />
        </button>
      </div>

      {/* Scrollable Skin Grid + Live Mix-and-Match */}
      <div className="flex-1 min-h-0 overflow-y-auto sidebar-scroll p-3.5 space-y-4">
        {/* Flagship 2026 Designs */}
        <section className="space-y-2">
          <h3 className="text-[9.5px] font-mono uppercase tracking-widest text-ink-muted font-semibold">
            Flagship 2026 Design Systems
          </h3>
          <div className="grid grid-cols-2 gap-2">
            {flagshipSkins.map(renderSkinCard)}
          </div>
        </section>

        {/* Classic & Cozy Skins */}
        <section className="space-y-2">
          <h3 className="text-[9.5px] font-mono uppercase tracking-widest text-ink-muted font-semibold">
            Classic &amp; Studio Skins
          </h3>
          <div className="grid grid-cols-2 gap-2">
            {classicSkins.map(renderSkinCard)}
          </div>
        </section>

        {/* Live Mix-and-Match Controls */}
        <section className="p-3 rounded-xl bg-carbon-900/80 border border-[var(--hairline)] space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[9.5px] font-mono uppercase tracking-widest text-ink-muted font-semibold">
              Mix &amp; Match
            </span>
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-carbon-800 border border-[var(--hairline)] text-[9.5px] font-mono text-ink">
              <Scissors weight={resolvedWeight} className="w-3 h-3 text-signal-500" />
              <FilmStrip weight={resolvedWeight} className="w-3 h-3 text-signal-500" />
              <Sparkle weight={resolvedWeight} className="w-3 h-3 text-signal-500" />
              <span className="capitalize">{resolvedWeight}</span>
            </span>
          </div>

          {/* Icon Pack */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-ink-2">Icon Pack</div>
            <div className="flex flex-wrap gap-1">
              {ICON_PACK_OPTIONS.map((opt) => {
                const active = iconPack === opt.id;
                const hovered = previewIconPack === opt.id && !active;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onMouseEnter={() => {
                      if (hoverPreviewEnabled) setAppearancePreview({ iconPack: opt.id });
                    }}
                    onMouseLeave={() => {
                      if (hoverPreviewEnabled) setAppearancePreview({ iconPack: null });
                    }}
                    onClick={() => setIconPack(opt.id)}
                    className={`h-7 px-2 rounded-lg border text-[10.5px] font-medium flex items-center gap-1 transition-colors ${
                      active
                        ? 'bg-signal-500/15 border-signal-500 text-ink font-semibold'
                        : hovered
                          ? 'bg-carbon-800 border-signal-500/60 text-ink'
                          : 'bg-carbon-850 border-[var(--hairline)] text-ink-2 hover:text-ink hover:bg-carbon-800'
                    }`}
                  >
                    {opt.weight && (
                      <Sparkle
                        weight={opt.weight}
                        className={`w-3 h-3 ${active || hovered ? 'text-signal-500' : 'text-ink-2'}`}
                      />
                    )}
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Workspace Layout */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-ink-2">Panel Geometry</div>
            <div className="grid grid-cols-3 gap-1">
              {LAYOUT_OPTIONS.map((opt) => {
                const active = layoutMode === opt.id;
                const hovered = previewLayoutMode === opt.id && !active;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onMouseEnter={() => {
                      if (hoverPreviewEnabled) setAppearancePreview({ layoutMode: opt.id });
                    }}
                    onMouseLeave={() => {
                      if (hoverPreviewEnabled) setAppearancePreview({ layoutMode: null });
                    }}
                    onClick={() => setLayoutMode(opt.id)}
                    className={`h-7 px-2 rounded-lg border text-[10.5px] font-medium truncate transition-colors ${
                      active
                        ? 'bg-signal-500/15 border-signal-500 text-ink font-semibold'
                        : hovered
                          ? 'bg-carbon-800 border-signal-500/60 text-ink'
                          : 'bg-carbon-850 border-[var(--hairline)] text-ink-2 hover:text-ink hover:bg-carbon-800'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Corner Style */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-ink-2">Control Corners</div>
            <div className="grid grid-cols-4 gap-1">
              {CORNER_OPTIONS.map((opt) => {
                const active = cornerStyle === opt.id;
                const hovered = previewCornerStyle === opt.id && !active;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onMouseEnter={() => {
                      if (hoverPreviewEnabled) setAppearancePreview({ cornerStyle: opt.id });
                    }}
                    onMouseLeave={() => {
                      if (hoverPreviewEnabled) setAppearancePreview({ cornerStyle: null });
                    }}
                    onClick={() => setCornerStyle(opt.id)}
                    className={`h-7 px-1.5 rounded-lg border text-[10.5px] font-medium transition-colors ${
                      active
                        ? 'bg-signal-500/15 border-signal-500 text-ink font-semibold'
                        : hovered
                          ? 'bg-carbon-800 border-signal-500/60 text-ink'
                          : 'bg-carbon-850 border-[var(--hairline)] text-ink-2 hover:text-ink hover:bg-carbon-800'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      </div>

      {/* Footer */}
      <div className="px-3.5 py-2.5 bg-carbon-900/90 border-t border-[var(--hairline)] flex items-center justify-between gap-2 shrink-0">
        <button
          type="button"
          onClick={resetAppearanceDefaults}
          className="h-7 px-2.5 rounded-lg bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline)] text-[10.5px] font-medium text-ink-2 hover:text-ink flex items-center gap-1 transition-colors"
        >
          <ArrowCounterClockwise className="w-3.5 h-3.5" />
          <span>Reset</span>
        </button>

        <button
          type="button"
          onClick={() => setAppearanceModalOpen(false)}
          className="h-7 px-4 studio-cta font-display text-[11px] font-bold flex items-center gap-1 transition-opacity hover:opacity-90"
        >
          <span>Done</span>
        </button>
      </div>
    </aside>
  );
};
