import React, { useContext } from 'react';
import {
  BookOpenText,
  CheckCircle,
  CloudArrowDown,
  Coffee,
  Copy,
  Cpu,
  DownloadSimple,
  Export,
  FilmSlate,
  FilmStrip,
  FolderOpen,
  House,
  IconContext,
  Lightning,
  MagicWand,
  Palette,
  Play,
  Plus,
  Scissors,
  SlidersHorizontal,
  Sparkle,
  Stack,
  Swatches,
  TextT,
  Waveform,
  Wrench,
} from '@phosphor-icons/react';
import type { IconPackMode, StudioThemeId } from '../store/editorStore';

export type ResolvedIconWeight = 'fill' | 'duotone' | 'regular' | 'bold';

export function resolveIconWeight(theme: StudioThemeId, iconPack: IconPackMode): ResolvedIconWeight {
  if (iconPack !== 'auto') return iconPack;
  switch (theme) {
    case 'liquid':
    case 'alabaster':
    case 'matcha':
      return 'fill';
    case 'obsidian':
      return 'regular';
    case 'espresso':
      return 'bold';
    case 'nixtio':
    case 'dark':
    case 'paper':
    default:
      return 'duotone';
  }
}

export interface StudioIconProps {
  className?: string;
}

function useStudioIconStyle() {
  const ctx = useContext(IconContext);
  const weight = (ctx?.weight as ResolvedIconWeight | undefined) ?? 'duotone';
  switch (weight) {
    case 'fill':
      return { fillOp: 0.88, subFillOp: 0.45, stroke: 1.55, boldStroke: 1.95 };
    case 'regular':
      return { fillOp: 0, subFillOp: 0, stroke: 1.45, boldStroke: 1.75 };
    case 'bold':
      return { fillOp: 0.22, subFillOp: 0.12, stroke: 2.15, boldStroke: 2.45 };
    case 'duotone':
    default:
      return { fillOp: 0.24, subFillOp: 0.14, stroke: 1.7, boldStroke: 2.0 };
  }
}

/** Custom NLE Razor Blade slicing a film seam */
export const StudioBladeIcon: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => {
  const s = useStudioIconStyle();
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M5 5.5C5 4.67 5.67 4 6.5 4H10L8.5 20H6.5C5.67 20 5 19.33 5 18.5V5.5Z"
        fill="currentColor"
        fillOpacity={s.fillOp}
      />
      <path
        d="M15.5 4H17.5C18.33 4 19 4.67 19 5.5V18.5C19 19.33 18.33 20 17.5 20H14L15.5 4Z"
        fill="currentColor"
        fillOpacity={s.subFillOp}
      />
      <path
        d="M14.2 2.5L9.8 21.5"
        stroke="currentColor"
        strokeWidth={s.boldStroke}
        strokeLinecap="round"
      />
      <path
        d="M12.2 2.5H16.2L15.4 5.2L14.2 6.2L13 5.2L12.2 2.5Z"
        fill="currentColor"
      />
      <rect x="4.5" y="5.5" width="4" height="13" rx="1.2" stroke="currentColor" strokeWidth={s.stroke} />
      <rect x="15.5" y="5.5" width="4" height="13" rx="1.2" stroke="currentColor" strokeWidth={s.stroke} />
    </svg>
  );
};

/** Custom NLE Select Pointer */
export const StudioSelectIcon: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => {
  const s = useStudioIconStyle();
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M5.5 3.5L18.5 11.4L12.4 13.1L9.6 19.2L5.5 3.5Z"
        fill="currentColor"
        fillOpacity={s.fillOp}
        stroke="currentColor"
        strokeWidth={s.stroke}
        strokeLinejoin="round"
      />
      <path d="M12.6 13.3L16.8 17.5" stroke="currentColor" strokeWidth={s.stroke} strokeLinecap="round" />
    </svg>
  );
};

/** Custom NLE Slip Tool (horizontal film slip) */
export const StudioSlipIcon: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => {
  const s = useStudioIconStyle();
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect
        x="6"
        y="5"
        width="12"
        height="14"
        rx="2"
        fill="currentColor"
        fillOpacity={s.fillOp}
        stroke="currentColor"
        strokeWidth={s.stroke}
      />
      <path d="M4.5 9L2 12L4.5 15" stroke="currentColor" strokeWidth={s.stroke} strokeLinecap="round" strokeLinejoin="round" />
      <path d="M19.5 9L22 12L19.5 15" stroke="currentColor" strokeWidth={s.stroke} strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9.5 9.5H14.5M9.5 14.5H14.5" stroke="currentColor" strokeWidth={s.stroke} strokeLinecap="round" />
    </svg>
  );
};

/** Custom NLE Split at Playhead */
export const StudioSplitIcon: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => {
  const s = useStudioIconStyle();
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="2.5" y="7" width="6.5" height="10" rx="1.5" fill="currentColor" fillOpacity={s.fillOp} stroke="currentColor" strokeWidth={s.stroke} />
      <rect x="15" y="7" width="6.5" height="10" rx="1.5" fill="currentColor" fillOpacity={s.fillOp} stroke="currentColor" strokeWidth={s.stroke} />
      <path d="M12 3V21" stroke="currentColor" strokeWidth={s.boldStroke} strokeLinecap="round" />
      <path d="M9.5 3H14.5L13.5 5.5L12 6.8L10.5 5.5L9.5 3Z" fill="currentColor" />
    </svg>
  );
};

/** Custom NLE Magnetic Snap */
export const StudioMagnetIcon: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => {
  const s = useStudioIconStyle();
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M6 5V12C6 15.31 8.69 18 12 18C15.31 18 18 15.31 18 12V5H14.5V12C14.5 13.38 13.38 14.5 12 14.5C10.62 14.5 9.5 13.38 9.5 12V5H6Z"
        fill="currentColor"
        fillOpacity={s.fillOp}
        stroke="currentColor"
        strokeWidth={s.stroke}
        strokeLinejoin="round"
      />
      <path d="M6 8.5H9.5M14.5 8.5H18" stroke="currentColor" strokeWidth={s.stroke} />
    </svg>
  );
};

/** Custom NLE Ripple Mode */
export const StudioRippleIcon: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => {
  const s = useStudioIconStyle();
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="3" y="6" width="6" height="12" rx="1.5" fill="currentColor" fillOpacity={s.fillOp} stroke="currentColor" strokeWidth={s.stroke} />
      <path d="M12.5 8.5L10 12L12.5 15.5" stroke="currentColor" strokeWidth={s.stroke} strokeLinecap="round" strokeLinejoin="round" />
      <rect x="15" y="6" width="6" height="12" rx="1.5" fill="currentColor" fillOpacity={s.subFillOp} stroke="currentColor" strokeWidth={s.stroke} strokeDasharray="2.5 2" />
    </svg>
  );
};

/** Custom NLE Keyframe Diamond */
export const StudioKeyframeIcon: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => {
  const s = useStudioIconStyle();
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M12 3.5L20.5 12L12 20.5L3.5 12L12 3.5Z"
        fill="currentColor"
        fillOpacity={s.fillOp}
        stroke="currentColor"
        strokeWidth={s.stroke}
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="2.2" fill="currentColor" />
    </svg>
  );
};

/** Custom NLE Feathered Mask */
export const StudioMaskIcon: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => {
  const s = useStudioIconStyle();
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" stroke="currentColor" strokeWidth={s.stroke} />
      <circle cx="12" cy="12" r="4.5" fill="currentColor" fillOpacity={s.fillOp} stroke="currentColor" strokeWidth={s.stroke} strokeDasharray="2.5 2" />
    </svg>
  );
};

/** Custom NLE Smart Reframe 16:9 -> 9:16 */
export const StudioReframeIcon: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => {
  const s = useStudioIconStyle();
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="2.5" y="6" width="19" height="12" rx="2" stroke="currentColor" strokeWidth={s.stroke * 0.85} strokeOpacity="0.45" />
      <rect x="7.5" y="3.5" width="9" height="17" rx="2" fill="currentColor" fillOpacity={s.fillOp} stroke="currentColor" strokeWidth={s.stroke} />
    </svg>
  );
};

/**
 * Dynamic Phosphor Studio Wrappers — inherit active Icon Pack weight
 * ('fill' | 'duotone' | 'regular' | 'bold') from <IconContext.Provider> in App.tsx.
 */
export const DuotoneHome: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <House className={className} />
);
export const DuotoneMedia: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <FilmStrip className={className} />
);
export const DuotoneTitles: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <TextT className={className} />
);
export const DuotoneEffects: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <Sparkle className={className} />
);
export const DuotoneWand: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <MagicWand className={className} />
);
export const DuotoneColor: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <Palette className={className} />
);
export const DuotoneSwatches: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <Swatches className={className} />
);
export const DuotoneCheck: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <CheckCircle className={className} />
);
export const DuotoneAudio: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <Waveform className={className} />
);
export const DuotoneSliders: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <SlidersHorizontal className={className} />
);
export const DuotoneExport: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <Export className={className} />
);
export const DuotoneDownload: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <DownloadSimple className={className} />
);
export const DuotoneBolt: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <Lightning className={className} />
);
export const DuotoneCpu: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <Cpu className={className} />
);
export const DuotoneGuide: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <BookOpenText className={className} />
);
export const DuotoneFilm: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <FilmSlate className={className} />
);
export const DuotoneFolder: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <FolderOpen className={className} />
);
export const DuotoneLayers: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <Stack className={className} />
);
export const DuotonePlay: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <Play className={className} />
);
export const DuotonePlus: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <Plus className={className} />
);
export const DuotoneCopy: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <Copy className={className} />
);
export const DuotoneCoffee: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <Coffee className={className} />
);
export const DuotoneScissors: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <Scissors className={className} />
);
export const DuotoneWrench: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <Wrench className={className} />
);
export const DuotoneCloud: React.FC<StudioIconProps> = ({ className = 'w-4 h-4' }) => (
  <CloudArrowDown className={className} />
);
