import { bindCopiedCaptions, editCaption, followCaptionEdits, projectWord, type Pieces } from '../engine/captionTiming';
import { captureLiveMonitorPoster } from '../engine/posterCapture';
import { parseSubtitleFile } from '../engine/subtitleImport';
import { planSyncPlacement } from '../engine/syncPlacement';
import { sliceRamp, sourceOffsetMs, timelineOffsetMs } from '../../shared/speedCurves';
import { isMusicTrack } from '../../shared/audioMix';
import { create } from 'zustand';
import { getPlayheadMs, setPlayheadClock } from '../engine/playheadClock';
import {
  evaluateClipMask,
  evaluateClipTransform,
  evaluateClipVolume,
  getKeyframeAtTime,
  shiftAndClampKeyframes,
  splitKeyframesAt,
} from '../../shared/keyframes';
import { buildDefaultBackdropConfig, getMusicTheme } from '../../shared/musicThemes';
import { buildTitleTextStyle, getTitleTemplate, parseHeadlineAccents, supportsTitleWordAccent } from '../../shared/titles';
import {
  DEFAULT_AUDIO_FX,
  DEFAULT_CHROMA_KEY,
  DEFAULT_COLOR,
  DEFAULT_MASK,
  DEFAULT_MASTER_AUDIO,
  DEFAULT_TRANSFORM,
  TRACK_COLOR_PALETTE,
  type AspectRatioId,
  type AudioSyncResult,
  type BlendModeId,
  type CaptionPresetId,
  type ClipAnimation,
  type ClipAudioFx,
  type ClipBackdropConfig,
  type ClipChromaKey,
  type ClipColor,
  type ClipKeyframes,
  type ClipMask,
  type ClipTextStyle,
  type ClipTransform,
  type ClipTransition,
  type ClipVideoFx,
  type GroqTranscribeWord,
  type KeyframeEasing,
  type KeyframePoint,
  type KeyframeProperty,
  type MasterAudioConfig,
  type SmartMaskPoint,
  type MediaAsset,
  type MusicBackdropThemeId,
  type ReviewFlagType,
  type PasteAttributesOptions,
  type ProjectPayload,
  type SplitScreenPresetId,
  type SystemCapabilities,
  type TimelineClip,
  type TimelineMarker,
  type TimelineTool,
  type Track,
  type TrackRole,
  type TrackType,
  type TranscriptWord,
  type TitleTemplateId,
  type TransitionTypeId,
  type WorkspaceMode,
} from '../../shared/types';

export type InspectorTabId = 'inspector' | 'color' | 'audio' | 'text';
export type MonitorZoomMode = 'fit' | '50' | '100' | '150';
export type MonitorQualityMode = '540p' | '1080p' | '4k';

export const CLIP_FINISH_RESET_COLOR: Partial<ClipColor> = {
  look: 'none',
  fadedFilm: 0,
  vignette: 0,
  sharpen: 0,
};

export function mergeAndPruneVideoFx(
  existing: ClipVideoFx | undefined,
  patch?: Partial<ClipVideoFx>,
  clearKeys?: string[]
): ClipVideoFx | undefined {
  const next: Record<string, unknown> = { ...(existing || {}) };
  if (Array.isArray(clearKeys)) {
    for (const k of clearKeys) {
      if (typeof k === 'string' && k) delete next[k];
    }
  }
  if (patch && typeof patch === 'object') {
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || v === null || v === false || (typeof v === 'number' && (!Number.isFinite(v) || Math.abs(v) <= 1e-6))) {
        delete next[k];
      } else {
        next[k] = v;
      }
    }
  }
  for (const [k, v] of Object.entries(next)) {
    if (v === undefined || v === null || v === false || (typeof v === 'number' && (!Number.isFinite(v) || Math.abs(v) <= 1e-6))) {
      delete next[k];
    }
  }
  if (!next.blurBg) {
    delete next.blurBgStrength;
  }
  return Object.keys(next).length > 0 ? (next as ClipVideoFx) : undefined;
}
export type StudioThemeId =
  | 'nixtio'
  | 'liquid'
  | 'alabaster'
  | 'obsidian'
  | 'dark'
  | 'espresso'
  | 'paper'
  | 'matcha';
export type IconPackMode = 'auto' | 'fill' | 'duotone' | 'regular' | 'bold';
export type LayoutFeelMode = 'auto' | 'floating' | 'docked';
export type CornerStyleMode = 'auto' | 'sharp' | 'modern' | 'pill';
export type AppViewId = 'hub' | 'editor';

function applyAppearanceDom(
  theme: StudioThemeId,
  layoutMode: LayoutFeelMode,
  cornerStyle: CornerStyleMode
) {
  try {
    if (typeof document === 'undefined') return;
    document.documentElement.setAttribute('data-theme', theme);
    if (layoutMode === 'auto') document.documentElement.removeAttribute('data-layout');
    else document.documentElement.setAttribute('data-layout', layoutMode);
    if (cornerStyle === 'auto') document.documentElement.removeAttribute('data-corners');
    else document.documentElement.setAttribute('data-corners', cornerStyle);
  } catch {
    // ignore
  }
}

function isVideoTrackClipKind(kind: TimelineClip['kind']): boolean {
  return kind === 'video' || kind === 'image' || kind === 'adjustment' || kind === 'backdrop';
}

function hasOverlapOnTrack(
  clips: TimelineClip[],
  trackId: string,
  startMs: number,
  durationMs: number,
  ignoreIds?: Set<string>
): boolean {
  const endMs = startMs + durationMs;
  for (const c of clips) {
    if (c.trackId !== trackId) continue;
    if (ignoreIds && ignoreIds.has(c.id)) continue;
    const cEnd = c.timelineStartMs + c.durationMs;
    // Allow touching seams (<=15ms) without flagging as overlap
    if (startMs < cEnd - 15 && endMs > c.timelineStartMs + 15) {
      return true;
    }
  }
  return false;
}

/**
 * Premiere-style non-destructive overwrite/carve:
 * When clip(s) are dropped onto an occupied video/text lane (such as dragging a sticker
 * onto a full-length Adjustment Layer), cleanly carve or split the overlapped clip around
 * the dropped bounds so nothing ever teleports off-screen or gets buried invisibly.
 * Valid audio crossfade overlaps (<=75%, non-nested) are preserved untouched.
 */
function carveOverlappedTrackClips(
  clips: TimelineClip[],
  tracks: Track[],
  placedIds: Set<string>
): TimelineClip[] {
  if (placedIds.size === 0) return clips;
  const trackMap = new Map(tracks.map((t) => [t.id, t]));
  const placed = clips.filter((c) => placedIds.has(c.id));
  if (placed.length === 0) return clips;

  let working = [...clips];
  for (const mover of placed) {
    const mStart = mover.timelineStartMs;
    const mEnd = mover.timelineStartMs + mover.durationMs;
    const track = trackMap.get(mover.trackId);
    const isAudioTrack = track?.type === 'audio';
    const next: TimelineClip[] = [];

    for (const sib of working) {
      if (sib.id === mover.id || placedIds.has(sib.id) || sib.trackId !== mover.trackId) {
        next.push(sib);
        continue;
      }
      const sStart = sib.timelineStartMs;
      const sEnd = sib.timelineStartMs + sib.durationMs;
      if (!(mStart < sEnd - 15 && mEnd > sStart + 15)) {
        next.push(sib);
        continue;
      }

      // Preserve controlled equal-power audio crossfade overlaps on audio tracks
      if (isAudioTrack && mover.kind === 'audio' && sib.kind === 'audio') {
        const ovStart = Math.max(mStart, sStart);
        const ovEnd = Math.min(mEnd, sEnd);
        const ovDur = ovEnd - ovStart;
        const maxAllowedOv = Math.round(Math.min(mover.durationMs, sib.durationMs) * 0.75);
        const isNested = (mStart >= sStart && mEnd <= sEnd) || (sStart >= mStart && sEnd <= mEnd);
        if (!isNested && ovDur <= maxAllowedOv) {
          next.push(sib);
          continue;
        }
      }

      const coversLeft = mStart <= sStart + 35;
      const coversRight = mEnd >= sEnd - 35;
      if (coversLeft && coversRight) {
        // Completely covered by dropped clip — remove overlapped slice
        continue;
      }
      if (!coversLeft && !coversRight) {
        // Dropped clip sits strictly inside sibling (e.g., sticker dropped onto long Adjustment Layer):
        // cleanly split sibling into left + right halves around the dropped clip!
        const leftDur = Math.max(35, mStart - sStart);
        const rightStart = mEnd;
        const rightDur = Math.max(35, sEnd - rightStart);
        const rightOffsetFromSib = rightStart - sStart;
        const splitLeft = splitKeyframesAt(sib, leftDur).left;
        const splitRight = splitKeyframesAt(sib, rightOffsetFromSib).right;
        const leftPiece: TimelineClip = {
          ...sib,
          durationMs: leftDur,
          ...sliceRamp(sib, 0, leftDur),
          keyframes: splitLeft,
        };
        const rightPiece: TimelineClip = {
          ...structuredClone(sib),
          id: makeId('clip'),
          timelineStartMs: rightStart,
          durationMs: rightDur,
          sourceStartMs:
            sib.kind === 'image' || sib.kind === 'text' || sib.kind === 'adjustment' || sib.kind === 'backdrop'
              ? 0
              : Math.round(sib.sourceStartMs + rightOffsetFromSib * sib.speed),
          ...sliceRamp(sib, rightOffsetFromSib, sib.durationMs),
          keyframes: splitRight,
          transitionIn: undefined,
        };
        next.push(leftPiece, rightPiece);
        continue;
      }
      if (!coversLeft && coversRight) {
        // Overlaps right tail of sibling -> trim sibling right edge to mover start
        const leftDur = Math.max(35, mStart - sStart);
        next.push({
          ...sib,
          durationMs: leftDur,
          ...sliceRamp(sib, 0, leftDur),
          keyframes: shiftAndClampKeyframes(sib, 0, leftDur),
        });
        continue;
      }
      // Overlaps left head of sibling -> trim sibling left edge to mover end
      const deltaMs = mEnd - sStart;
      const rightDur = Math.max(35, sEnd - mEnd);
      next.push({
        ...sib,
        timelineStartMs: mEnd,
        durationMs: rightDur,
        sourceStartMs:
          sib.kind === 'image' || sib.kind === 'text' || sib.kind === 'adjustment' || sib.kind === 'backdrop'
            ? 0
            : Math.round(sib.sourceStartMs + deltaMs * sib.speed),
        ...sliceRamp(sib, deltaMs, sib.durationMs),
        keyframes: shiftAndClampKeyframes(sib, deltaMs, rightDur),
        transitionIn: undefined,
      });
    }
    working = next;
  }

  return working;
}

function createNextTrackOfType(
  tracks: Track[],
  type: TrackType,
  role?: TrackRole,
  customName?: string
): { track: Track; tracks: Track[] } {
  const effectiveRole: TrackRole =
    role || (type === 'video' ? 'video' : type === 'text' ? 'text' : 'music');

  const prefix =
    type === 'video'
      ? 'V'
      : type === 'text'
        ? 'T'
        : effectiveRole === 'sfx'
          ? 'SFX'
          : effectiveRole === 'music'
            ? 'M'
            : 'A';

  const matching =
    type === 'audio' && (effectiveRole === 'sfx' || effectiveRole === 'music')
      ? tracks.filter((t) => t.type === 'audio' && (t.role === effectiveRole || t.shortLabel.startsWith(prefix)))
      : tracks.filter((t) => t.type === type);

  const maxNum = matching.reduce((acc, t) => {
    const m = t.shortLabel.match(/\d+$/);
    const n = m ? parseInt(m[0], 10) : 0;
    return Math.max(acc, Number.isFinite(n) ? n : 0);
  }, matching.length);
  const nextNum = maxNum + 1;

  const defaultColor =
    type === 'video'
      ? '#38BDF8'
      : type === 'text'
        ? '#F28C28'
        : effectiveRole === 'sfx'
          ? '#A855F7'
          : effectiveRole === 'dialogue'
            ? '#F43F5E'
            : '#22C55E';

  const defaultName =
    customName?.trim() ||
    (type === 'video'
      ? `Video ${nextNum}`
      : type === 'text'
        ? `Text ${nextNum}`
        : effectiveRole === 'sfx'
          ? `SFX ${nextNum}`
          : effectiveRole === 'music'
            ? `Music ${nextNum}`
            : `Dialogue ${nextNum}`);

  const track: Track = {
    id: makeId(`track-${prefix.toLowerCase()}`),
    name: defaultName,
    shortLabel: `${prefix}${nextNum}`,
    type,
    role: effectiveRole,
    muted: false,
    hidden: false,
    locked: false,
    volume: 1,
    pan: 0,
    color: defaultColor,
    autoDuck: false,
    duckAmountDb: -10,
  };

  let nextTracks: Track[];
  if (type === 'video') {
    nextTracks = [track, ...tracks];
  } else if (type === 'text') {
    // Insert new text track directly above the top-most existing text track (below video tracks)
    const firstTextIdx = tracks.findIndex((t) => t.type === 'text');
    if (firstTextIdx >= 0) {
      nextTracks = [...tracks.slice(0, firstTextIdx), track, ...tracks.slice(firstTextIdx)];
    } else {
      const firstAudioIdx = tracks.findIndex((t) => t.type === 'audio');
      nextTracks =
        firstAudioIdx >= 0
          ? [...tracks.slice(0, firstAudioIdx), track, ...tracks.slice(firstAudioIdx)]
          : [...tracks, track];
    }
  } else {
    nextTracks = [...tracks, track];
  }

  return { track, tracks: nextTracks };
}

const VALID_THEMES: ReadonlySet<string> = new Set([
  'nixtio',
  'liquid',
  'alabaster',
  'obsidian',
  'dark',
  'espresso',
  'paper',
  'matcha',
]);

function loadSavedTheme(): StudioThemeId {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('shutdacut-theme') : null;
    if (raw && VALID_THEMES.has(raw)) return raw as StudioThemeId;
    if (raw === 'light') return 'alabaster';
  } catch {
    // ignore
  }
  return 'dark';
}

function loadSavedPref<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    if (raw && (allowed as readonly string[]).includes(raw)) return raw as T;
  } catch {
    // ignore
  }
  return fallback;
}

export interface ToastItem {
  id: string;
  message: string;
  tone: 'info' | 'success' | 'error';
}

interface HistorySnapshot {
  assets: MediaAsset[];
  aspectRatio: AspectRatioId;
  nativeWidth: number;
  nativeHeight: number;
  fps: number;
  masterAudio: MasterAudioConfig;
  selectedClipIds: string[];
  selectedClipId: string | null;
  clips: TimelineClip[];
  tracks: Track[];
  markers: TimelineMarker[];
  transcriptWords: TranscriptWord[];
}

export interface CopiedClipAttributes {
  sourceName: string;
  transform: ClipTransform;
  color: ClipColor;
  audioFx: ClipAudioFx;
  volume: number;
  fadeInMs: number;
  fadeOutMs: number;
  voiceEnhance: boolean;
  transitionIn?: ClipTransition;
  videoFx?: ClipVideoFx;
  mask?: ClipMask;
  chromaKey?: ClipChromaKey;
  animation?: ClipAnimation;
  textStyle?: Omit<ClipTextStyle, 'text' | 'words'>;
}

export const INITIAL_TRACKS: Track[] = [
  { id: 'track-v2', name: 'Overlay', shortLabel: 'V2', type: 'video', role: 'overlay', muted: false, hidden: false, locked: false, volume: 1, pan: 0, color: '#38BDF8' },
  { id: 'track-v1', name: 'Video', shortLabel: 'V1', type: 'video', role: 'video', muted: false, hidden: false, locked: false, volume: 1, pan: 0, color: '#38BDF8' },
  { id: 'track-t1', name: 'Captions', shortLabel: 'T1', type: 'text', role: 'text', muted: false, hidden: false, locked: false, color: '#F28C28' },
  { id: 'track-a1', name: 'Dialogue', shortLabel: 'A1', type: 'audio', role: 'dialogue', muted: false, hidden: false, locked: false, volume: 1, pan: 0, color: '#F43F5E', autoDuck: false },
  { id: 'track-a2', name: 'Music', shortLabel: 'M1', type: 'audio', role: 'music', muted: false, hidden: false, locked: false, volume: 1, pan: 0, color: '#22C55E', autoDuck: false, duckAmountDb: -10 },
];

export const CAPTION_PRESETS: Record<CaptionPresetId, Omit<ClipTextStyle, 'text'>> = {
  minimal: {
    fontSize: 48,
    color: '#F1F3F5',
    bgColor: 'rgba(11,12,14,0.78)',
    accentColor: '#F28C28',
    preset: 'minimal',
    yPos: 0.84,
    uppercase: false,
    bold: false,
    align: 'center',
  },
  hormozi: {
    fontSize: 72,
    color: '#FFFFFF',
    bgColor: 'transparent',
    accentColor: '#F28C28',
    preset: 'hormozi',
    yPos: 0.76,
    uppercase: true,
    bold: true,
    align: 'center',
  },
  karaoke: {
    fontSize: 60,
    color: '#0C0D0F',
    bgColor: '#F28C28',
    accentColor: '#F28C28',
    preset: 'karaoke',
    yPos: 0.78,
    uppercase: false,
    bold: true,
    align: 'center',
  },
  cinema: {
    fontSize: 44,
    color: '#F8FAFC',
    bgColor: 'transparent',
    accentColor: '#FFBE76',
    preset: 'cinema',
    yPos: 0.87,
    uppercase: true,
    bold: false,
    align: 'center',
  },
  neon: {
    fontSize: 68,
    color: '#FFFFFF',
    bgColor: 'transparent',
    accentColor: '#38BDF8',
    preset: 'neon',
    yPos: 0.74,
    uppercase: true,
    bold: true,
    align: 'center',
  },
  apple_live: {
    fontSize: 62,
    color: '#FFFFFF',
    bgColor: 'transparent',
    accentColor: '#FFFFFF',
    preset: 'apple_live',
    fontFamily: 'Plus Jakarta Sans',
    yPos: 0.56,
    uppercase: false,
    bold: true,
    align: 'center',
    lineHeight: 1.24,
  },
  active_pill: {
    fontSize: 58,
    color: '#FFFFFF',
    bgColor: 'transparent',
    accentColor: '#F28C28',
    preset: 'active_pill',
    fontFamily: 'Space Grotesk',
    yPos: 0.72,
    uppercase: false,
    bold: true,
    align: 'center',
    lineHeight: 1.32,
  },
  poetry_serif: {
    fontSize: 52,
    color: '#FFF8EC',
    bgColor: 'transparent',
    accentColor: '#FBBF24',
    preset: 'poetry_serif',
    fontFamily: 'Georgia',
    letterSpacing: 0.08,
    yPos: 0.54,
    uppercase: false,
    bold: false,
    align: 'center',
    lineHeight: 1.38,
  },
  glass_card: {
    fontSize: 50,
    color: '#F8FAFC',
    bgColor: 'transparent',
    accentColor: '#F59E0B',
    preset: 'glass_card',
    fontFamily: 'Plus Jakarta Sans',
    yPos: 0.72,
    uppercase: false,
    bold: true,
    align: 'center',
    backdropEnabled: true,
    backdropColor: '#0C101A',
    backdropOpacity: 0.58,
    backdropRadius: 22,
    backdropPadding: 24,
    lineHeight: 1.3,
  },
  word_reveal: {
    fontSize: 56,
    color: '#F8FAFC',
    bgColor: 'transparent',
    accentColor: '#2DD4BF',
    preset: 'word_reveal',
    fontFamily: 'Plus Jakarta Sans',
    yPos: 0.58,
    uppercase: false,
    bold: true,
    align: 'center',
    lineHeight: 1.28,
  },
  beat_pop: {
    fontSize: 68,
    color: '#FFFFFF',
    bgColor: 'transparent',
    accentColor: '#38BDF8',
    preset: 'beat_pop',
    fontFamily: 'Space Grotesk',
    yPos: 0.72,
    uppercase: true,
    bold: true,
    align: 'center',
    lineHeight: 1.22,
  },
};

/**
 * Extracts the visual look of a caption preset so switching styles
 * preserves custom position & font size while clearing stale box/stroke flags.
 */
export function getCaptionStyleLook(preset: CaptionPresetId): Partial<ClipTextStyle> {
  const p = CAPTION_PRESETS[preset];
  return {
    preset: p.preset,
    color: p.color,
    bgColor: p.bgColor,
    accentColor: p.accentColor,
    uppercase: p.uppercase,
    bold: p.bold,
    fontFamily: p.fontFamily,
    letterSpacing: p.letterSpacing ?? 0,
    lineHeight: p.lineHeight ?? 1.28,
    backdropEnabled: p.backdropEnabled ?? false,
    backdropColor: p.backdropColor,
    backdropOpacity: p.backdropOpacity,
    backdropRadius: p.backdropRadius,
    backdropPadding: p.backdropPadding,
  };
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function cloneSnapshot(s: HistorySnapshot): HistorySnapshot {
  return {
    // Assets are immutable store records. Keep the references, not 50 copies of every thumbnail.
    assets: s.assets.slice(),
    aspectRatio: s.aspectRatio,
    nativeWidth: s.nativeWidth,
    nativeHeight: s.nativeHeight,
    fps: s.fps,
    masterAudio: { ...s.masterAudio },
    selectedClipIds: [...s.selectedClipIds],
    selectedClipId: s.selectedClipId,
    clips: structuredClone(s.clips),
    tracks: structuredClone(s.tracks),
    markers: structuredClone(s.markers),
    transcriptWords: structuredClone(s.transcriptWords),
  };
}

interface EditorState {
  projectId: string;
  projectName: string;
  aspectRatio: AspectRatioId;
  nativeWidth: number;
  nativeHeight: number;
  fps: number;
  bgColor: string;
  currentProjectPath: string | null;
  lastSavedText: string;
  projectPosterDataUrl: string | null;

  // Workspace layout state
  appView: AppViewId;
  theme: StudioThemeId;
  iconPack: IconPackMode;
  layoutMode: LayoutFeelMode;
  cornerStyle: CornerStyleMode;
  previewTheme: StudioThemeId | null;
  previewIconPack: IconPackMode | null;
  previewLayoutMode: LayoutFeelMode | null;
  previewCornerStyle: CornerStyleMode | null;
  appearanceModalOpen: boolean;
  mcpModalOpen: boolean;
  helpModalOpen: boolean;
  workspaceMode: WorkspaceMode;
  showMediaPool: boolean;
  showScriptPanel: boolean;
  showInspector: boolean;
  showAudioMeter: boolean;
  inspectorTab: InspectorTabId;
  commandPaletteOpen: boolean;

  // Monitor & Timeline tools
  activeTool: TimelineTool;
  monitorZoom: MonitorZoomMode;
  monitorQuality: MonitorQualityMode;
  showSafeZones: boolean;
  showGrid: boolean;
  showZebras: boolean;
  showScopes: boolean;
  beforeAfterEnabled: boolean;
  beforeAfterPos: number; // 0.1..0.9
  snapEnabled: boolean;
  rippleMode: boolean;
  syncCaptionsWithSpeed: boolean;
  autoProxy4k: boolean;
  pxPerSec: number;
  exportModalOpen: boolean;
  isExporting: boolean;
  capabilities: SystemCapabilities;

  // Media & Timeline data
  assets: MediaAsset[];
  tracks: Track[];
  clips: TimelineClip[];
  markers: TimelineMarker[];
  transcriptWords: TranscriptWord[];
  masterAudio: MasterAudioConfig;
  selectedClipId: string | null;
  selectedClipIds: string[];

  // Playback & Range
  playheadMs: number;
  inPointMs: number | null;
  outPointMs: number | null;
  loopInOut: boolean;
  isPlaying: boolean;
  playbackRate: number;

  // History & feedback
  clipboardClips: TimelineClip[];
  clipboardWords: TranscriptWord[];
  copiedAttributes: CopiedClipAttributes | null;
  pasteAttributesModalOpen: boolean;
  undoStack: HistorySnapshot[];
  redoStack: HistorySnapshot[];
  toasts: ToastItem[];

  // Smart Mask interactive Monitor picking state (non-persisted)
  smartMaskPickMode: boolean;
  smartMaskPoints: SmartMaskPoint[];
  smartMaskPreviewDataUrl: string | null;
  setSmartMaskPickMode: (active: boolean) => void;
  setSmartMaskPoints: (pts: SmartMaskPoint[]) => void;
  addSmartMaskPoint: (pt: SmartMaskPoint) => void;
  clearSmartMaskPoints: () => void;
  setSmartMaskPreviewDataUrl: (url: string | null) => void;

  // Actions
  setProjectName: (name: string) => void;
  setAspectRatio: (ar: AspectRatioId) => void;
  setAppView: (view: AppViewId) => void;
  startNewProject: (name: string, aspectRatio: AspectRatioId, fps: number) => void;
  setTheme: (theme: StudioThemeId) => void;
  setIconPack: (pack: IconPackMode) => void;
  setLayoutMode: (mode: LayoutFeelMode) => void;
  setCornerStyle: (style: CornerStyleMode) => void;
  setAppearancePreview: (
    patch: {
      theme?: StudioThemeId | null;
      iconPack?: IconPackMode | null;
      layoutMode?: LayoutFeelMode | null;
      cornerStyle?: CornerStyleMode | null;
    } | null
  ) => void;
  setAppearanceModalOpen: (v: boolean) => void;
  setMcpModalOpen: (v: boolean) => void;
  resetAppearanceDefaults: () => void;
  toggleTheme: () => void;
  setHelpModalOpen: (v: boolean) => void;
  setWorkspaceMode: (mode: WorkspaceMode) => void;
  togglePanel: (panel: 'media' | 'script' | 'inspector' | 'meter') => void;
  setInspectorTab: (tab: InspectorTabId) => void;
  setCommandPaletteOpen: (v: boolean) => void;
  setActiveTool: (tool: TimelineTool) => void;
  setMonitorZoom: (zoom: MonitorZoomMode) => void;
  setMonitorQuality: (q: MonitorQualityMode) => void;
  setShowSafeZones: (v: boolean) => void;
  setShowGrid: (v: boolean) => void;
  setShowZebras: (v: boolean) => void;
  setShowScopes: (v: boolean) => void;
  setBeforeAfterEnabled: (v: boolean) => void;
  setBeforeAfterPos: (pos: number) => void;
  setSnapEnabled: (v: boolean) => void;
  setRippleMode: (v: boolean) => void;
  setSyncCaptionsWithSpeed: (v: boolean) => void;
  setAutoProxy4k: (v: boolean) => void;
  setPxPerSec: (v: number) => void;
  setExportModalOpen: (v: boolean) => void;
  setIsExporting: (v: boolean) => void;
  setCapabilities: (caps: SystemCapabilities) => void;
  setCurrentProjectPath: (filePath: string | null) => void;
  setLastSavedText: (text: string) => void;
  pushToast: (message: string, tone?: ToastItem['tone']) => void;
  dismissToast: (id: string) => void;

  setPlayheadMs: (ms: number) => void;
  setInPoint: (ms?: number | null) => void;
  setOutPoint: (ms?: number | null) => void;
  clearInOut: () => void;
  setLoopInOut: (v: boolean) => void;
  setIsPlaying: (playing: boolean) => void;
  setPlaybackRate: (rate: number) => void;
  togglePlay: () => void;

  addAssets: (assets: MediaAsset[]) => void;
  updateAssetPreviewUrl: (assetId: string, previewUrl: string) => void;
  relinkAssetFiles: (relinkedByAssetId: Record<string, MediaAsset>) => number;
  removeAsset: (assetId: string) => void;
  addAssetToTimeline: (assetId: string, preferredTrackId?: string, atMs?: number) => void;
  addClipsBatch: (
    items: Array<{
      assetId: string;
      trackId?: string;
      startMs?: number;
      sourceStartMs?: number;
      durationMs?: number;
      speed?: number;
      pitchLock?: boolean;
      speedCurve?: TimelineClip['speedCurve'];
      speedCurvePoints?: TimelineClip['speedCurvePoints'];
      smoothSlowMo?: boolean;
      volume?: number;
      muted?: boolean;
      disabled?: boolean;
      fadeInMs?: number;
      fadeOutMs?: number;
      name?: string;
      transform?: Partial<ClipTransform>;
      color?: Partial<ClipColor>;
      videoFx?: Partial<ClipVideoFx>;
      audioFx?: Partial<ClipAudioFx>;
      transitionIn?: ClipTransition;
      animation?: Partial<ClipAnimation>;
      keyframes?: ClipKeyframes;
      mask?: Partial<ClipMask>;
      chromaKey?: Partial<ClipChromaKey>;
    }>
  ) => TimelineClip[];
  addTextClip: (text: string, preset?: CaptionPresetId, atMs?: number, durationMs?: number, preferredTrackId?: string) => string;
  addTitleClip: (templateId: TitleTemplateId, atMs?: number, preferredTrackId?: string) => string;
  addCustomTitleClip: (textStyle: ClipTextStyle, name: string, defaultX?: number, atMs?: number) => void;
  applyTitleTemplateToSelected: (templateId: TitleTemplateId) => void;
  addAdjustmentLayer: (atMs?: number, durationMs?: number, preferredTrackId?: string) => string;
  applyMusicTheme: (
    themeId: MusicBackdropThemeId,
    options?: { styleLyrics?: boolean; atMs?: number; durationMs?: number; forceNew?: boolean }
  ) => string;
  updateSelectedBackdrop: (patch: Partial<ClipBackdropConfig>, pushHistory?: boolean) => void;
  selectClip: (clipId: string | null, mode?: 'replace' | 'toggle' | 'range') => void;
  selectClipIds: (clipIds: string[], append?: boolean) => void;
  selectTrackClips: (trackId: string, append?: boolean) => void;
  selectAllClips: () => void;
  clearSelection: () => void;

  addTrack: (type: TrackType, role?: TrackRole, name?: string) => string;
  removeTrack: (trackId: string) => void;
  removeLastTrackOfType: (type: TrackType, role?: TrackRole) => void;
  reorderTracks: (fromIndex: number, toIndex: number) => void;
  updateTrack: (trackId: string, patch: Partial<Track>, pushHistory?: boolean) => void;
  cycleTrackColor: (trackId: string) => void;
  updateMasterAudio: (patch: Partial<MasterAudioConfig>, pushHistory?: boolean) => void;
  applyColorAndFxBatch: (
    updates: Array<{
      clipId: string;
      color?: Partial<ClipColor>;
      videoFx?: Partial<ClipVideoFx>;
      clearVideoFx?: string[];
      resetClipFinish?: boolean;
    }>
  ) => string[];
  rippleDeleteRange: (options: {
    startMs: number;
    endMs: number;
    trimSpanningTracks?: string[];
    excludeTrackIds?: string[];
    autoTrimActMusic?: boolean;
    preserveDownstreamMarkers?: boolean;
  }) => {
    removedCount: number;
    shiftedCount: number;
    trimmedCount: number;
    splicedCount: number;
    removedMarkerCount: number;
    shiftedMarkerCount: number;
    cutMs: number;
  };
  applyPhotoFreezeSnap: (
    clipId: string,
    options?: {
      flashMs?: number;
      kenBurnsIntensity?: number;
      addShutterSfx?: boolean;
      borderPx?: number;
    }
  ) => Promise<{ ok: boolean; clipId: string; sfxClipId?: string; error?: string }>;
  applyTransitionBatch: (
    updates: Array<{ clipId: string; type: TransitionTypeId; durationMs?: number }>
  ) => string[];
  setClipKeyframesBatch: (
    updates: Array<{ clipId: string; keyframes: ClipKeyframes | undefined; mode?: 'replace' | 'merge' }>
  ) => string[];
  clearTimeline: (options?: { trackIds?: string[]; clearMarkers?: boolean; clearAssets?: boolean }) => {
    removedClips: number;
    removedMarkers: number;
  };
  setVolumeKeyframeNode: (clipId: string, timeMs: number, value: number, pushHistory?: boolean) => string;
  moveVolumeKeyframeNode: (clipId: string, kfId: string, timeMs: number, value: number) => void;
  deleteVolumeKeyframeNode: (clipId: string, kfId: string) => void;
  placeStemAssetsForClip: (clipId: string, vocalsAsset: MediaAsset, instrumentalAsset: MediaAsset) => void;
  spawnTrackAndMoveClip: (clipId: string, newStartMs: number, type: TrackType, pushHistory?: boolean) => string | null;
  toggleTrackFlag: (trackId: string, flag: 'muted' | 'hidden' | 'locked' | 'solo' | 'autoDuck') => void;
  addMarker: (label?: string, atMs?: number, color?: string) => TimelineMarker;
  addMarkersBatch: (
    markers: Array<{ timeMs: number; label: string; color?: string }>,
    replaceExisting?: boolean
  ) => TimelineMarker[];
  deleteMarker: (markerId: string) => void;
  deleteMarkers: (markerIds: string[]) => string[];
  clearMarkers: (filter?: { color?: string; labelPrefix?: string }) => number;

  applyPlannedClips: (clips: TimelineClip[]) => void;
  commitHistorySnapshot: () => void;
  moveClip: (clipId: string, newStartMs: number, newTrackId?: string, pushHistory?: boolean) => void;
  moveClipsBatch: (
    moves: Array<{ clipId: string; newStartMs: number; newTrackId?: string }>
  ) => void;
  finalizeClipDrop: (clipIds?: string[]) => void;
  renameClip: (clipId: string, name: string) => void;
  moveClipTrackByDelta: (clipId: string, delta: -1 | 1) => void;
  fitClipToTimeline: (clipId: string) => void;
  resetClipAttributes: (clipId: string, scope: 'transform' | 'color' | 'all') => void;
  applyCubeLutToClip: (clipId: string, lutPath: string | null, lutName?: string) => void;
  applyVideoFxToClip: (clipId: string, patch: Partial<ClipVideoFx>, clearKeys?: string[]) => void;
  setClipTransition: (clipId: string, type: TransitionTypeId, durationMs?: number) => void;
  trimClipLeft: (clipId: string, newStartMs: number, pushHistory?: boolean, dragStart?: DragStart) => void;
  trimClipRight: (clipId: string, newDurationMs: number, pushHistory?: boolean, dragStart?: DragStart) => void;
  updateClip: (clipId: string, patch: Partial<TimelineClip>, pushHistory?: boolean) => void;
  updateClipTransform: (clipId: string, patch: Partial<ClipTransform>) => void;
  updateClipColor: (clipId: string, patch: Partial<ClipColor>) => void;
  updateClipAudioFx: (clipId: string, patch: Partial<ClipAudioFx>) => void;
  updateClipTextStyle: (clipId: string, patch: Partial<ClipTextStyle>) => void;
  updateSelectedClips: (patch: Partial<TimelineClip>, pushHistory?: boolean) => void;
  updateSelectedTransform: (patch: Partial<ClipTransform>) => void;
  updateSelectedColor: (patch: Partial<ClipColor>) => void;
  updateSelectedAudioFx: (patch: Partial<ClipAudioFx>) => void;
  updateSelectedVideoFx: (patch: Partial<ClipVideoFx>, clearKeys?: string[]) => void;
  updateSelectedMask: (patch: Partial<ClipMask>) => void;
  updateSelectedChromaKey: (patch: Partial<ClipChromaKey>) => void;
  updateSelectedAnimation: (patch: Partial<ClipAnimation>) => void;
  updateSelectedTextStyle: (patch: Partial<ClipTextStyle>) => void;

  splitAtPlayhead: () => void;
  splitClipAtTime: (clipId: string, timeMs: number) => void;
  rippleTrimStartToPlayhead: () => void;
  rippleTrimEndToPlayhead: () => void;
  extractAudioFromClips: (clipIds?: string[]) => number;
  syncSelectedClipsByAudio: () => Promise<boolean>;
  detectBeatsOnClip: (clipId?: string, sensitivity?: number) => Promise<number>;
  swapClipAsset: (clipId: string, newAsset: MediaAsset, aiEnhancedTag: string) => void;
  placeEnhancedClipOnCompareTrack: (
    sourceClipId: string,
    newAsset: MediaAsset,
    aiEnhancedTag: string
  ) => void;
  revertClipToOriginalAsset: (clipId: string) => void;
  insertFreezeFrameAsset: (clipId: string, freezeAsset: MediaAsset, freezeDurationMs?: number) => void;
  toggleSelectedClipsDisabled: () => void;
  setClipReviewFlag: (clipIds: string[], flag: ReviewFlagType | undefined, note?: string) => void;
  setAssetReviewFlag: (assetId: string, flag: ReviewFlagType | undefined, note?: string) => void;
  clearAllReviewFlags: () => void;
  copySelectedClips: () => void;
  cutSelectedClips: () => void;
  pasteClipsAtPlayhead: () => void;
  copyClipAttributes: () => void;
  setPasteAttributesModalOpen: (v: boolean) => void;
  openPasteAttributesModal: () => void;
  pasteClipAttributes: (options?: Partial<PasteAttributesOptions>) => void;
  groupSelectedClips: () => void;
  ungroupSelectedClips: () => void;
  setClipKeyframeEasing: (clipId: string, easing: KeyframeEasing) => void;
  moveClipKeyframesAtTime: (clipId: string, oldTimeMs: number, newTimeMs: number) => void;
  smartReframeProject: (targetAspect: AspectRatioId, useBlurredBg?: boolean) => void;
  deleteClip: (clipId: string, ripple?: boolean) => void;
  deleteSelectedClips: (ripple?: boolean) => void;
  duplicateSelectedClip: () => void;
  applySilenceCutsToClip: (clipId: string, silentRanges: Array<{ startMs: number; endMs: number }>) => number;

  // Pack 2 Pro Tools: Keyframes, Exact Duration, Audio Auto-Fit, Slip/Slide, Caption Translation
  toggleKeyframeAtPlayhead: (clipId: string, prop: KeyframeProperty) => void;
  clearPropertyKeyframes: (clipId: string, prop: KeyframeProperty) => void;
  clearAllClipKeyframes: (clipId: string) => void;
  jumpToAdjacentKeyframe: (clipId: string, prop: KeyframeProperty, dir: 'prev' | 'next') => void;
  setSelectedClipsDuration: (durationMs: number, ripple?: boolean, mode?: 'trim' | 'retime') => number | null;
  autoFitAudioClipToTimeline: (clipId: string, mode?: 'trim_loop' | 'stretch') => void;
  slipClipSource: (clipId: string, newSourceStartMs: number, pushHistory?: boolean, dragStart?: DragStart) => void;
  slideClipBetweenNeighbors: (clipId: string, newStartMs: number, pushHistory?: boolean, dragStart?: DragStart) => void;
  applyTranslatedCaptions: (translations: Array<{ id: string; text: string }>, targetLabel: string) => number;
  applyCaptionStyleToAll: (preset: CaptionPresetId) => number;
  nudgeAllCaptionsMs: (deltaMs: number) => number;
  mergeCaptionWithNext: (clipId: string) => boolean;
  importSubtitlesText: (content: string, preset?: CaptionPresetId, sourceLabel?: string) => number;

  // Pack 3 Universal Effects Engine: 3D .CUBE LUTs, Blend Modes, Transitions & Split-Screen
  applyCubeLutToSelected: (
    lutPath: string | null,
    lutName?: string,
    options?: { preferMainFootage?: boolean }
  ) => void;
  setSelectedClipTransition: (type: TransitionTypeId, durationMs?: number) => void;
  applySplitScreenLayout: (
    preset: SplitScreenPresetId,
    options?: { faceAwareBias?: boolean; borderWidth?: number; borderColor?: string }
  ) => void;
  autoCutSelectedToBeats: (everyNthBeat?: 1 | 2 | 4) => void;
  addEffectAssetToTimeline: (
    asset: MediaAsset,
    options?: {
      trackId?: string;
      blendMode?: BlendModeId;
      scale?: number;
      fit?: 'cover' | 'contain';
      atMs?: number;
      loop?: boolean;
    }
  ) => void;

  generateDemoTranscriptForClip: (clipId: string) => void;
  setTranscriptWordsFromGroq: (
    clipId: string,
    words: GroqTranscribeWord[],
    preset?: CaptionPresetId,
    maxWordsPerCaption?: number
  ) => void;
  setTranscriptBatch: (
    results: { clipId: string; words: GroqTranscribeWord[]; lyric?: boolean }[],
    preset: CaptionPresetId, maxWordsPerCaption: number
  ) => void;
  buildSrtContent: () => string;
  toggleTranscriptWordDeleted: (wordId: string) => void;
  markAllFillerWordsDeleted: () => number;
  applyTranscriptCuts: () => number;
  generateCaptionsFromTranscript: (preset?: CaptionPresetId, maxWordsPerCaption?: number, sourceIds?: Set<string>) => void;

  undo: () => void;
  redo: () => void;
  resetProject: () => void;
  getTimelineDurationMs: () => number;
  getProjectPayload: () => ProjectPayload;
  loadProjectJson: (json: string) => boolean;
}

function scaleClipKeyframesByRatio(
  keyframes: ClipKeyframes | undefined,
  ratio: number,
  newDurMs: number
): ClipKeyframes | undefined {
  if (!keyframes) return undefined;
  const out: ClipKeyframes = {};
  let hasAny = false;
  for (const prop of Object.keys(keyframes) as KeyframeProperty[]) {
    const list = keyframes[prop];
    if (!list || list.length === 0) continue;
    out[prop] = list.map((pt) => ({
      ...pt,
      timeMs: Math.max(0, Math.min(newDurMs, Math.round(pt.timeMs * ratio))),
    }));
    hasAny = true;
  }
  return hasAny ? out : undefined;
}

function changeSpeed(clip: TimelineClip, speed: number): TimelineClip {
  const ratio = clip.speed / speed;
  const durationMs = Math.max(35, Math.round(clip.durationMs * ratio));
  return { ...clip, speed, durationMs, keyframes: scaleClipKeyframesByRatio(clip.keyframes, ratio, durationMs) };
}

type DragStart = Pick<EditorState, 'clips' | 'transcriptWords'>;

// A source drag can bring two previously separate lyric lines together.
// Leave stationary captions in place and allocate space for the moving ones.
function placeMovedCaptions(before: TimelineClip[], clips: TimelineClip[], tracks: Track[]) {
  const prior = new Map(before.map(c => [c.id, c]));
  const visible = new Set(tracks.filter(t => t.type === 'text' && !t.hidden).map(t => t.id));
  const fixed: TimelineClip[] = [];
  const moving: TimelineClip[] = [];
  for (const c of clips) {
    if (c.kind !== 'text' || !visible.has(c.trackId)) continue;
    const old = prior.get(c.id);
    if (c.captionSourceId && c.textStyle && (old?.timelineStartMs !== c.timelineStartMs || old.durationMs !== c.durationMs)) {
      moving.push(c);
    } else fixed.push(c);
  }
  if (!moving.length || !fixed.length) return tracks;
  const byTime = (a: TimelineClip, b: TimelineClip) => a.timelineStartMs - b.timelineStartMs;
  fixed.sort(byTime);
  let cursor = 0;
  let active: TimelineClip[] = [];
  for (const cue of moving.sort(byTime)) {
    const end = cue.timelineStartMs + cue.durationMs;
    while (cursor < fixed.length && fixed[cursor].timelineStartMs < end) active.push(fixed[cursor++]);
    active = active.filter(c => c.timelineStartMs + c.durationMs > cue.timelineStartMs);
    const concurrent = active.filter(c => c.timelineStartMs < end);
    if (concurrent.some(c => c.trackId === cue.trackId)) {
      let track = tracks.find(t => t.type === 'text' && !t.hidden && !t.locked && !concurrent.some(c => c.trackId === t.id));
      if (!track) {
        const created = createNextTrackOfType(tracks, 'text');
        track = created.track;
        tracks = created.tracks;
      }
      cue.trackId = track.id;
    }
    const y = cue.textStyle!.yPos;
    const free = (pos: number) => concurrent.every(c => !c.captionSourceId || !c.textStyle || Math.abs(c.textStyle.yPos - pos) > 0.12);
    if (!free(y)) {
      const row = [y - 0.14, y + 0.14, 0.5, 0.34, 0.18].find(v => v >= 0.08 && v <= 0.92 && free(v));
      if (row !== undefined) cue.textStyle = { ...cue.textStyle!, yPos: row };
    }
    active.push(cue);
  }
  return tracks;
}

function upsertKeyframePoint(
  clip: TimelineClip,
  prop: KeyframeProperty,
  localMs: number,
  value: number
): ClipKeyframes {
  const clampedMs = Math.max(0, Math.min(clip.durationMs, Math.round(localMs)));
  const existing = [...(clip.keyframes?.[prop] || [])];
  const hitIdx = existing.findIndex((p) => Math.abs(p.timeMs - clampedMs) <= 65);
  if (hitIdx >= 0) {
    existing[hitIdx] = { ...existing[hitIdx], value };
  } else {
    existing.push({ id: makeId('kf'), timeMs: clampedMs, value, easing: 'easeInOut' });
    existing.sort((a, b) => a.timeMs - b.timeMs);
  }
  return { ...(clip.keyframes || {}), [prop]: existing };
}

// Background proxy completion is independent of undoable editing operations.
function restoreAssetPreviews(saved: MediaAsset[], current: MediaAsset[]): MediaAsset[] {
  const byId = new Map(current.map(a => [a.id, a]));
  return saved.map(a => {
    const live = byId.get(a.id);
    return live?.isProxied && live.filePath === a.filePath
      ? { ...a, previewUrl: live.previewUrl, isProxied: true } : a;
  });
}

function pushUndoSnapshot(state: EditorState): Pick<EditorState, 'undoStack' | 'redoStack'> {
  const snap = cloneSnapshot(state);
  return {
    undoStack: [...state.undoStack.slice(-49), snap],
    redoStack: [],
  };
}

export function projectPayload(s: EditorState): ProjectPayload {
  const posterDataUrl = captureLiveMonitorPoster() || s.projectPosterDataUrl || undefined;
  return {
    name: s.projectName,
    projectId: s.projectId,
    nativeWidth: s.nativeWidth,
    nativeHeight: s.nativeHeight,
    transcriptWords: s.transcriptWords,
    aspectRatio: s.aspectRatio,
    fps: s.fps,
    bgColor: s.bgColor,
    assets: s.assets,
    tracks: s.tracks,
    clips: s.clips,
    markers: s.markers,
    inPointMs: s.inPointMs,
    outPointMs: s.outPointMs,
    masterAudio: s.masterAudio,
    ...(posterDataUrl ? { posterDataUrl } : {}),
  };
}

// Recompute each trim/slide from the pointer-down state. A temporary trim
// past a lyric must not erase it if the user drags back before releasing.
function setTimeline(
  update: Partial<EditorState> | ((state: EditorState) => Partial<EditorState>),
  pieces: Pieces = new Map(), dragStart?: DragStart
) {
  const state = useEditorStore.getState();
  const before = dragStart ? { ...state, clips: dragStart.clips, transcriptWords: dragStart.transcriptWords } : state;
  const patch = typeof update === 'function' ? update(before) : update;
  if (patch === before) {
    if (dragStart) useEditorStore.setState({ clips: before.clips, transcriptWords: before.transcriptWords });
    return false;
  }
  if (!patch.clips || (!before.transcriptWords.length && !before.clips.some(c => c.captionSourceId || c.textStyle?.words))) {
    useEditorStore.setState(patch);
    return true;
  }
  const result = followCaptionEdits(before, patch.clips, pieces, makeId);
  const byId = new Map(result.clips.map(c => [c.id, c]));
  const locked = new Set(before.tracks.filter(t => t.locked).map(t => t.id));
  if (before.clips.some(c => c.captionSourceId && locked.has(c.trackId) && byId.get(c.id) !== c)) {
    const message = 'Unlock the linked caption track before editing this clip.';
    if (!state.toasts.some(t => t.message === message)) state.pushToast(message, 'info');
    return false;
  }
  const selection = (patch.selectedClipIds ?? state.selectedClipIds).filter(id => byId.has(id));
  const primary = patch.selectedClipId === undefined ? state.selectedClipId : patch.selectedClipId;
  const tracks = placeMovedCaptions(before.clips, result.clips, patch.tracks ?? state.tracks);
  useEditorStore.setState({ ...patch, ...result, tracks, selectedClipIds: selection,
    selectedClipId: primary && byId.has(primary) ? primary : selection.at(-1) ?? null });
  return true;
}

export const useEditorStore = create<EditorState>((set, get) => ({
  projectId: makeId('project'),
  projectName: 'Untitled Cut',
  aspectRatio: '16:9',
  nativeWidth: 1920,
  nativeHeight: 1080,
  fps: 30,
  bgColor: '#08090B',
  currentProjectPath: null,
  lastSavedText: 'Local session',
  projectPosterDataUrl: null,

  appView: 'hub',
  theme: loadSavedTheme(),
  iconPack: loadSavedPref<IconPackMode>('shutdacut-icon-pack', ['auto', 'fill', 'duotone', 'regular', 'bold'], 'auto'),
  layoutMode: loadSavedPref<LayoutFeelMode>('shutdacut-layout-mode', ['auto', 'floating', 'docked'], 'auto'),
  cornerStyle: loadSavedPref<CornerStyleMode>('shutdacut-corner-style', ['auto', 'sharp', 'modern', 'pill'], 'auto'),
  previewTheme: null,
  previewIconPack: null,
  previewLayoutMode: null,
  previewCornerStyle: null,
  appearanceModalOpen: false,
  mcpModalOpen: false,
  helpModalOpen: false,
  workspaceMode: 'edit',
  showMediaPool: true,
  showScriptPanel: false,
  showInspector: true,
  showAudioMeter: true,
  inspectorTab: 'inspector',
  commandPaletteOpen: false,

  activeTool: 'select',
  monitorZoom: 'fit',
  monitorQuality: loadSavedPref<MonitorQualityMode>('shutdacut-monitor-quality', ['540p', '1080p', '4k'], '1080p'),
  showSafeZones: false,
  showGrid: false,
  showZebras: false,
  showScopes: false,
  smartMaskPickMode: false,
  smartMaskPoints: [],
  smartMaskPreviewDataUrl: null,
  beforeAfterEnabled: false,
  beforeAfterPos: 0.5,
  snapEnabled: true,
  rippleMode: true,
  syncCaptionsWithSpeed: true,
  autoProxy4k: loadSavedPref<'on' | 'off'>('shutdacut-auto-proxy-4k', ['on', 'off'], 'on') === 'on',
  pxPerSec: 72,
  exportModalOpen: false,
  isExporting: false,
  capabilities: {
    ffmpegAvailable: true,
    ffprobeAvailable: true,
    nvencAvailable: false,
    encoderLabel: 'Detecting…',
  },

  assets: [],
  tracks: INITIAL_TRACKS,
  clips: [],
  markers: [],
  transcriptWords: [],
  masterAudio: { ...DEFAULT_MASTER_AUDIO },
  selectedClipId: null,
  selectedClipIds: [],

  playheadMs: 0,
  inPointMs: null,
  outPointMs: null,
  loopInOut: false,
  isPlaying: false,
  playbackRate: 1,

  clipboardClips: [],
  clipboardWords: [],
  copiedAttributes: null,
  pasteAttributesModalOpen: false,
  undoStack: [],
  redoStack: [],
  toasts: [],

  setProjectName: (projectName) => set({ projectName }),
  setAspectRatio: (aspectRatio) =>
    set((s) => {
      if (s.aspectRatio === aspectRatio) return s;
      const dims =
        aspectRatio === '16:9'
          ? { w: 1920, h: 1080 }
          : aspectRatio === '1:1'
            ? { w: 1080, h: 1080 }
            : aspectRatio === '4:5'
              ? { w: 1080, h: 1350 }
              : { w: 1080, h: 1920 };
      return {
        ...pushUndoSnapshot(s),
        aspectRatio,
        nativeWidth: dims.w,
        nativeHeight: dims.h,
      };
    }),
  setAppView: (appView) => set({ appView, isPlaying: false }),
  startNewProject: (name, aspectRatio, fps) => {
    const dims =
      aspectRatio === '16:9'
        ? { w: 1920, h: 1080 }
        : aspectRatio === '1:1'
          ? { w: 1080, h: 1080 }
          : aspectRatio === '4:5'
            ? { w: 1080, h: 1350 }
            : { w: 1080, h: 1920 };
    setPlayheadClock(0);
    set({
      appView: 'editor',
      projectId: makeId('project'),
      projectName: name || 'Untitled Cut',
      projectPosterDataUrl: null,
      aspectRatio,
      nativeWidth: dims.w,
      nativeHeight: dims.h,
      fps: fps || 30,
      assets: [],
      tracks: INITIAL_TRACKS,
      clips: [],
      markers: [],
      transcriptWords: [],
      clipboardClips: [],
      clipboardWords: [],
      masterAudio: { ...DEFAULT_MASTER_AUDIO },
      selectedClipId: null,
      selectedClipIds: [],
      playheadMs: 0,
      inPointMs: null,
      outPointMs: null,
      loopInOut: false,
      playbackRate: 1,
      isPlaying: false,
      undoStack: [],
      redoStack: [],
      currentProjectPath: null,
      pasteAttributesModalOpen: false,
      lastSavedText: 'New project',
    });
  },
  setTheme: (theme) => {
    const s = get();
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem('shutdacut-theme', theme);
    } catch {
      // ignore
    }
    applyAppearanceDom(theme, s.previewLayoutMode ?? s.layoutMode, s.previewCornerStyle ?? s.cornerStyle);
    set({ theme, previewTheme: null });
  },
  setIconPack: (iconPack) => {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem('shutdacut-icon-pack', iconPack);
    } catch {
      // ignore
    }
    set({ iconPack, previewIconPack: null });
  },
  setLayoutMode: (layoutMode) => {
    const s = get();
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem('shutdacut-layout-mode', layoutMode);
    } catch {
      // ignore
    }
    applyAppearanceDom(s.previewTheme ?? s.theme, layoutMode, s.previewCornerStyle ?? s.cornerStyle);
    set({ layoutMode, previewLayoutMode: null });
  },
  setCornerStyle: (cornerStyle) => {
    const s = get();
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem('shutdacut-corner-style', cornerStyle);
    } catch {
      // ignore
    }
    applyAppearanceDom(s.previewTheme ?? s.theme, s.previewLayoutMode ?? s.layoutMode, cornerStyle);
    set({ cornerStyle, previewCornerStyle: null });
  },
  setAppearancePreview: (patch) => {
    const s = get();
    if (!patch) {
      applyAppearanceDom(s.theme, s.layoutMode, s.cornerStyle);
      set({
        previewTheme: null,
        previewIconPack: null,
        previewLayoutMode: null,
        previewCornerStyle: null,
      });
      return;
    }
    const nextPreviewTheme = patch.theme !== undefined ? patch.theme : s.previewTheme;
    const nextPreviewIcon = patch.iconPack !== undefined ? patch.iconPack : s.previewIconPack;
    const nextPreviewLayout = patch.layoutMode !== undefined ? patch.layoutMode : s.previewLayoutMode;
    const nextPreviewCorner = patch.cornerStyle !== undefined ? patch.cornerStyle : s.previewCornerStyle;
    applyAppearanceDom(
      nextPreviewTheme ?? s.theme,
      nextPreviewLayout ?? s.layoutMode,
      nextPreviewCorner ?? s.cornerStyle
    );
    set({
      previewTheme: nextPreviewTheme,
      previewIconPack: nextPreviewIcon,
      previewLayoutMode: nextPreviewLayout,
      previewCornerStyle: nextPreviewCorner,
    });
  },
  setAppearanceModalOpen: (appearanceModalOpen) => {
    if (!appearanceModalOpen) {
      const s = get();
      applyAppearanceDom(s.theme, s.layoutMode, s.cornerStyle);
      set({
        appearanceModalOpen: false,
        previewTheme: null,
        previewIconPack: null,
        previewLayoutMode: null,
        previewCornerStyle: null,
      });
    } else {
      set({ appearanceModalOpen: true });
    }
  },
  setMcpModalOpen: (mcpModalOpen) => set({ mcpModalOpen }),
  resetAppearanceDefaults: () => {
    get().setAppearancePreview(null);
    get().setTheme('nixtio');
    get().setIconPack('auto');
    get().setLayoutMode('auto');
    get().setCornerStyle('auto');
  },
  toggleTheme: () => {
    const order: StudioThemeId[] = ['nixtio', 'liquid', 'alabaster', 'obsidian', 'dark', 'espresso', 'paper', 'matcha'];
    const cur = get().theme;
    const next = order[(order.indexOf(cur) + 1) % order.length];
    get().setTheme(next);
  },
  setHelpModalOpen: (helpModalOpen) => set({ helpModalOpen }),

  setWorkspaceMode: (mode) => {
    if (mode === 'script') {
      set({
        workspaceMode: 'script',
        showMediaPool: false,
        showScriptPanel: true,
        showInspector: true,
        inspectorTab: 'text',
      });
    } else {
      set({
        workspaceMode: 'edit',
        showMediaPool: true,
        showInspector: true,
        inspectorTab: 'inspector',
      });
    }
  },

  togglePanel: (panel) =>
    set((s) => {
      if (panel === 'media') return { showMediaPool: !s.showMediaPool };
      if (panel === 'script') return { showScriptPanel: !s.showScriptPanel };
      if (panel === 'inspector') return { showInspector: !s.showInspector };
      return { showAudioMeter: !s.showAudioMeter };
    }),

  setInspectorTab: (inspectorTab) => set({ inspectorTab }),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  setActiveTool: (activeTool) => set({ activeTool }),
  setMonitorZoom: (monitorZoom) => set({ monitorZoom }),
  setMonitorQuality: (monitorQuality) => {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem('shutdacut-monitor-quality', monitorQuality);
    } catch {
      // ignore
    }
    set({ monitorQuality });
  },
  setShowSafeZones: (showSafeZones) => set({ showSafeZones }),
  setShowGrid: (showGrid) => set({ showGrid }),
  setShowZebras: (showZebras) => set({ showZebras }),
  setShowScopes: (showScopes) => set({ showScopes }),
  setBeforeAfterEnabled: (beforeAfterEnabled) => set({ beforeAfterEnabled }),
  setBeforeAfterPos: (pos) => set({ beforeAfterPos: Math.max(0.08, Math.min(0.92, pos)) }),
  setSnapEnabled: (snapEnabled) => set({ snapEnabled }),
  setRippleMode: (rippleMode) => set({ rippleMode }),
  setSyncCaptionsWithSpeed: (syncCaptionsWithSpeed) => set({ syncCaptionsWithSpeed }),
  setAutoProxy4k: (autoProxy4k) => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('shutdacut-auto-proxy-4k', autoProxy4k ? 'on' : 'off');
      }
    } catch {
      // ignore
    }
    set({ autoProxy4k });
  },
  setPxPerSec: (pxPerSec) => set({ pxPerSec: Math.max(0.5, Math.min(1400, pxPerSec)) }),
  setExportModalOpen: (exportModalOpen) => set({ exportModalOpen }),
  setIsExporting: (isExporting) => set({ isExporting }),
  setCapabilities: (capabilities) => set({ capabilities }),
  setCurrentProjectPath: (currentProjectPath) => set({ currentProjectPath }),
  setLastSavedText: (lastSavedText) => set({ lastSavedText }),

  pushToast: (message, tone = 'info') => {
    const id = makeId('toast');
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, message, tone }] }));
    setTimeout(() => get().dismissToast(id), 3200);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  setPlayheadMs: (ms) => {
    const clamped = Math.max(0, Math.round(ms));
    setPlayheadClock(clamped);
    set({ playheadMs: clamped });
  },
  setInPoint: (ms) =>
    set((s) => {
      const next = ms === undefined ? getPlayheadMs() : ms;
      const out = s.outPointMs !== null && next !== null && s.outPointMs <= next ? null : s.outPointMs;
      return { inPointMs: next, outPointMs: out };
    }),
  setOutPoint: (ms) =>
    set((s) => {
      const next = ms === undefined ? getPlayheadMs() : ms;
      if (next !== null && next <= 0) {
        return { inPointMs: null, outPointMs: null, loopInOut: false };
      }
      const inp = s.inPointMs !== null && next !== null && s.inPointMs >= next ? 0 : s.inPointMs;
      return { inPointMs: inp, outPointMs: next };
    }),
  clearInOut: () => set({ inPointMs: null, outPointMs: null, loopInOut: false }),
  setLoopInOut: (loopInOut) => set({ loopInOut }),
  setIsPlaying: (isPlaying) => {
    if (!isPlaying) {
      set({ isPlaying: false, playheadMs: getPlayheadMs() });
    } else {
      set({ isPlaying: true });
    }
  },
  setPlaybackRate: (playbackRate) => set({ playbackRate }),
  togglePlay: () => {
    const s = get();
    const cur = getPlayheadMs();
    const maxDur = s.getTimelineDurationMs();
    if (!s.isPlaying && maxDur > 0 && cur >= maxDur - 40) {
      const resetTo = s.loopInOut && s.inPointMs !== null ? s.inPointMs : 0;
      setPlayheadClock(resetTo);
      set({ playheadMs: resetTo, isPlaying: true, playbackRate: 1 });
    } else {
      set({ isPlaying: !s.isPlaying, playbackRate: 1, playheadMs: cur });
    }
  },

  addAssets: (incoming) =>
    set((s) => {
      const existing = new Set(s.assets.map((a) => a.filePath));
      const fresh = incoming.filter((a) => !existing.has(a.filePath));
      return fresh.length ? { ...pushUndoSnapshot(s), assets: [...fresh, ...s.assets] } : s;
    }),

  updateAssetPreviewUrl: (assetId, previewUrl) =>
    set((s) => ({
      assets: s.assets.map((a) => (a.id === assetId ? { ...a, previewUrl, isProxied: true } : a)),
    })),

  relinkAssetFiles: (relinkedByAssetId) => {
    const entries = Object.entries(relinkedByAssetId);
    if (entries.length === 0) return 0;
    const map = new Map(entries);
    set((s) => ({
      ...pushUndoSnapshot(s),
      assets: s.assets.map((a) => {
        const fresh = map.get(a.id);
        if (!fresh) return a;
        return {
          ...a,
          name: fresh.name,
          kind: fresh.kind || a.kind,
          hasAudio: fresh.hasAudio ?? a.hasAudio,
          filePath: fresh.filePath,
          mediaUrl: fresh.mediaUrl,
          previewUrl: fresh.previewUrl,
          isProxied: fresh.isProxied,
          width: fresh.width || a.width,
          height: fresh.height || a.height,
          fps: fresh.fps || a.fps,
          durationMs: fresh.durationMs || a.durationMs,
          codec: fresh.codec || a.codec,
          pixFmt: fresh.pixFmt || a.pixFmt,
          isHdr: fresh.isHdr,
          colorTransfer: fresh.colorTransfer,
          sizeBytes: fresh.sizeBytes,
          thumbnailDataUrl: fresh.thumbnailDataUrl || a.thumbnailDataUrl,
          filmstripDataUrls: fresh.filmstripDataUrls.length > 0 ? fresh.filmstripDataUrls : a.filmstripDataUrls,
          waveformPeaks: fresh.waveformPeaks.length > 0 ? fresh.waveformPeaks : a.waveformPeaks,
        };
      }),
      clips: s.clips.map((c) => {
        if (!c.assetId) return c;
        const fresh = map.get(c.assetId);
        if (!fresh || !fresh.durationMs) return c;
        const nextSrcDur = fresh.durationMs;
        if (c.kind === 'video' || c.kind === 'audio') {
          const nextSrcStart = Math.min(c.sourceStartMs, Math.max(0, nextSrcDur - 40));
          const maxDur = c.loop
            ? c.durationMs
            : Math.max(40, Math.floor((nextSrcDur - nextSrcStart) / Math.max(0.1, c.speed)));
          return {
            ...c,
            sourceStartMs: nextSrcStart,
            sourceDurationMs: nextSrcDur,
            durationMs: Math.min(c.durationMs, maxDur),
          };
        }
        return { ...c, sourceDurationMs: nextSrcDur };
      }),
    }));
    return entries.length;
  },

  removeAsset: (assetId) =>
    setTimeline((s) => {
      const lockedTrackIds = new Set(s.tracks.filter((t) => t.locked).map((t) => t.id));
      const lockedUsage = s.clips.some((c) => c.assetId === assetId && lockedTrackIds.has(c.trackId));
      if (lockedUsage) {
        s.pushToast('Unlock tracks using this media before removing it from the bin', 'info');
        return s;
      }
      const remaining = s.clips.filter((c) => c.assetId !== assetId);
      const validIds = new Set(remaining.map((c) => c.id));
      const nextIds = s.selectedClipIds.filter((id) => validIds.has(id));
      return {
        ...pushUndoSnapshot(s),
        assets: s.assets.filter((a) => a.id !== assetId),
        clips: remaining,
        clipboardClips: s.clipboardClips.filter((c) => c.assetId !== assetId),
        transcriptWords: s.transcriptWords.filter(w => validIds.has(w.clipId)),
        selectedClipIds: nextIds,
        selectedClipId: nextIds[nextIds.length - 1] ?? null,
      };
    }),

  addAssetToTimeline: (assetId, preferredTrackId, atMs) => {
    const s = get();
    const asset = s.assets.find((a) => a.id === assetId);
    if (!asset) return;

    const needType: TrackType = asset.kind === 'audio' ? 'audio' : 'video';
    const desiredId =
      preferredTrackId ||
      (asset.kind === 'audio' ? 'track-a2' : asset.kind === 'image' ? 'track-v2' : 'track-v1');

    let nextTracks = s.tracks;
    const preferredValid = s.tracks.find((t) => t.id === desiredId && t.type === needType && !t.locked);
    let resolvedTrack =
      preferredValid ||
      s.tracks.find((t) => t.type === needType && !t.locked);
    if (!resolvedTrack) {
      const created = createNextTrackOfType(s.tracks, needType, asset.kind === 'audio' ? 'music' : 'video');
      nextTracks = created.tracks;
      resolvedTrack = created.track;
    }
    const targetTrackId = resolvedTrack.id;

    const trackClips = s.clips.filter((c) => c.trackId === targetTrackId);
    const defaultStart =
      atMs !== undefined
        ? Math.max(0, Math.round(atMs))
        : trackClips.reduce((acc, c) => Math.max(acc, c.timelineStartMs + c.durationMs), 0);

    const isFirstVisual =
      s.clips.filter((c) => c.kind === 'video' || c.kind === 'image').length === 0 &&
      (asset.kind === 'video' || asset.kind === 'image') &&
      asset.width > 0 &&
      asset.height > 0;

    let detectedAspect: AspectRatioId = s.aspectRatio;
    if (isFirstVisual) {
      const ratio = asset.width / asset.height;
      if (ratio >= 1.32) detectedAspect = '16:9';
      else if (ratio <= 0.72) detectedAspect = '9:16';
      else if (ratio <= 0.9) detectedAspect = '4:5';
      else detectedAspect = '1:1';
    }

    // Smart Fit vs Fill for newly added clips:
    // If a clip has a mismatched aspect ratio (e.g. 16:9 clip onto a 9:16 canvas, or 9:16 onto 16:9)
    // or is an image graphic, start with 'contain' (Fit) at full 100% scale so nothing is secretly cropped
    // or mysteriously shrunk to 55% with rounded corners! User can 1-click Fill or drag any corner/edge!
    const canvasDims =
      detectedAspect === '16:9'
        ? { w: 16, h: 9 }
        : detectedAspect === '9:16'
          ? { w: 9, h: 16 }
          : detectedAspect === '4:5'
            ? { w: 4, h: 5 }
            : { w: 1, h: 1 };
    const canvasRatio = canvasDims.w / canvasDims.h;
    const assetRatio = asset.width > 0 && asset.height > 0 ? asset.width / asset.height : canvasRatio;
    const aspectMismatch =
      !isFirstVisual && (assetRatio / canvasRatio > 1.25 || canvasRatio / assetRatio > 1.25);

    const isShortAnimatedSticker =
      asset.kind === 'video' &&
      /\.(webm|gif)$/i.test(asset.filePath || '') &&
      (asset.durationMs || 0) > 0 &&
      (asset.durationMs || 0) <= 6500;

    const newClip: TimelineClip = {
      id: makeId('clip'),
      trackId: targetTrackId,
      assetId: asset.id,
      kind: asset.kind,
      name: asset.name.replace(/\.[^.]+$/, ''),
      timelineStartMs: defaultStart,
      durationMs: asset.durationMs,
      sourceStartMs: 0,
      sourceDurationMs: asset.durationMs,
      speed: 1,
      ...(isShortAnimatedSticker ? { loop: true } : {}),
      volume: asset.kind === 'audio' && targetTrackId === 'track-a2' ? 0.55 : 1,
      muted: false,
      fadeInMs: asset.kind === 'audio' ? 250 : 0,
      fadeOutMs: asset.kind === 'audio' ? 400 : 0,
      voiceEnhance: false,
      audioFx: { ...DEFAULT_AUDIO_FX },
      transform: {
        ...DEFAULT_TRANSFORM,
        fit: aspectMismatch || asset.kind === 'image' ? 'contain' : 'cover',
        scale: 1,
        borderRadius: 0,
      },
      color: { ...DEFAULT_COLOR },
    };

    set({
      ...pushUndoSnapshot(s),
      ...(isFirstVisual
        ? {
            aspectRatio: detectedAspect,
            nativeWidth: asset.width,
            nativeHeight: asset.height,
            fps: Math.round(asset.fps) >= 50 ? 60 : 30,
          }
        : {}),
      tracks: nextTracks,
      clips: [...s.clips, newClip],
      selectedClipId: newClip.id,
      selectedClipIds: [newClip.id],
    });
    if (isFirstVisual) {
      get().pushToast(`Canvas matched to ${detectedAspect} (${asset.width}×${asset.height})`, 'info');
    }

    // Lazy preview proxy: if a lightweight bulk-imported 4K / .MOV / 10-bit / HEVC clip is placed
    // on the timeline without a proxy yet, generate its 720p proxy cleanly in the background (1 at a time).
    if (asset.kind === 'video' && !asset.isProxied && window.shutdacut) {
      const ext = (asset.filePath.split('.').pop() || '').toLowerCase();
      const codec = (asset.codec || '').toLowerCase();
      const pf = (asset.pixFmt || '').toLowerCase();
      const isWebm = ext === 'webm' && ['vp8', 'vp9'].includes(codec);
      const needsLazyProxy =
        !isWebm &&
        (!['mp4', 'webm', 'm4v'].includes(ext) ||
          !['h264', 'vp8', 'vp9', 'av1'].includes(codec) ||
          (pf && !['yuv420p', 'yuvj420p', 'nv12', 'yuva420p'].includes(pf)) ||
          Math.max(asset.width, asset.height) > 2560);
      if (needsLazyProxy) {
        window.shutdacut
          .createPreviewProxy(asset.filePath)
          .then((res) => {
            if (res?.previewUrl) {
              get().updateAssetPreviewUrl(asset.id, res.previewUrl);
            }
          })
          .catch(() => {});
      }
    }
  },

  addClipsBatch: (items) => {
    if (!items.length) return [];
    const s = get();
    const assetMap = new Map(s.assets.map((a) => [a.id, a]));
    const trackMap = new Map(s.tracks.map((t) => [t.id, t]));
    const trackCursor = new Map<string, number>();
    for (const c of s.clips) {
      const prev = trackCursor.get(c.trackId) ?? 0;
      const endMs = c.timelineStartMs + c.durationMs;
      if (endMs > prev) trackCursor.set(c.trackId, endMs);
    }

    let aspectRatio = s.aspectRatio;
    let nativeWidth = s.nativeWidth;
    let nativeHeight = s.nativeHeight;
    let fps = s.fps;
    let hasVisual = s.clips.some((c) => c.kind === 'video' || c.kind === 'image');
    const created: TimelineClip[] = [];

    for (const item of items) {
      const asset = assetMap.get(item.assetId);
      if (!asset) throw new Error(`Asset not found: ${item.assetId}`);
      const targetTrackId =
        item.trackId ||
        (asset.kind === 'audio' ? 'track-a2' : asset.kind === 'image' ? 'track-v2' : 'track-v1');
      const track = trackMap.get(targetTrackId);
      if (!track) throw new Error(`Track not found: ${targetTrackId}`);
      if (track.locked) throw new Error(`Track ${track.shortLabel} is locked`);

      const isFirstVisual =
        !hasVisual &&
        (asset.kind === 'video' || asset.kind === 'image') &&
        asset.width > 0 &&
        asset.height > 0;
      if (isFirstVisual) {
        const ratio = asset.width / asset.height;
        if (ratio >= 1.32) aspectRatio = '16:9';
        else if (ratio <= 0.72) aspectRatio = '9:16';
        else if (ratio <= 0.9) aspectRatio = '4:5';
        else aspectRatio = '1:1';
        nativeWidth = asset.width;
        nativeHeight = asset.height;
        fps = Math.round(asset.fps) >= 50 ? 60 : 30;
        hasVisual = true;
      } else if (asset.kind === 'video' || asset.kind === 'image') {
        hasVisual = true;
      }

      const canvasDims =
        aspectRatio === '16:9'
          ? { w: 16, h: 9 }
          : aspectRatio === '9:16'
            ? { w: 9, h: 16 }
            : aspectRatio === '4:5'
              ? { w: 4, h: 5 }
              : { w: 1, h: 1 };
      const canvasRatio = canvasDims.w / canvasDims.h;
      const assetRatio = asset.width > 0 && asset.height > 0 ? asset.width / asset.height : canvasRatio;
      const aspectMismatch =
        !isFirstVisual && (assetRatio / canvasRatio > 1.25 || canvasRatio / assetRatio > 1.25);

      const speed = item.speed !== undefined ? Math.max(0.25, Math.min(8, item.speed)) : 1;
      const sourceStartMs = item.sourceStartMs !== undefined ? Math.max(0, Math.round(item.sourceStartMs)) : 0;
      const durationMs =
        item.durationMs !== undefined
          ? Math.max(50, Math.round(item.durationMs))
          : Math.max(50, Math.round(Math.max(50, asset.durationMs - sourceStartMs) / speed));
      const startMs =
        item.startMs !== undefined
          ? Math.max(0, Math.round(item.startMs))
          : (trackCursor.get(targetTrackId) ?? 0);
      trackCursor.set(targetTrackId, Math.max(trackCursor.get(targetTrackId) ?? 0, startMs + durationMs));

      const defaultFit: 'cover' | 'contain' = aspectMismatch || asset.kind === 'image' ? 'contain' : 'cover';
      const newClip: TimelineClip = {
        id: makeId('clip'),
        trackId: targetTrackId,
        assetId: asset.id,
        kind: asset.kind,
        name: (item.name && item.name.trim()) || asset.name.replace(/\.[^.]+$/, ''),
        timelineStartMs: startMs,
        durationMs,
        sourceStartMs,
        sourceDurationMs: asset.durationMs,
        speed,
        ...(item.pitchLock !== undefined ? { pitchLock: item.pitchLock } : {}),
        ...(item.speedCurve !== undefined ? { speedCurve: item.speedCurve } : {}),
        ...(item.speedCurvePoints !== undefined ? { speedCurvePoints: item.speedCurvePoints } : {}),
        ...(item.smoothSlowMo !== undefined ? { smoothSlowMo: item.smoothSlowMo } : {}),
        volume:
          item.volume !== undefined
            ? Math.max(0, Math.min(2, item.volume))
            : asset.kind === 'audio' && targetTrackId === 'track-a2'
              ? 0.55
              : 1,
        muted: Boolean(item.muted),
        ...(item.disabled !== undefined ? { disabled: item.disabled } : {}),
        fadeInMs: item.fadeInMs !== undefined ? Math.max(0, Math.round(item.fadeInMs)) : asset.kind === 'audio' ? 250 : 0,
        fadeOutMs: item.fadeOutMs !== undefined ? Math.max(0, Math.round(item.fadeOutMs)) : asset.kind === 'audio' ? 400 : 0,
        voiceEnhance: false,
        audioFx: { ...DEFAULT_AUDIO_FX, ...(item.audioFx || {}) },
        ...(item.videoFx ? { videoFx: { ...item.videoFx } } : {}),
        ...(item.mask ? { mask: { ...DEFAULT_MASK, ...item.mask } } : {}),
        ...(item.chromaKey ? { chromaKey: { ...DEFAULT_CHROMA_KEY, ...item.chromaKey } } : {}),
        ...(item.animation ? { animation: { ...item.animation } } : {}),
        ...(item.transitionIn && item.transitionIn.type !== 'none'
          ? {
              transitionIn: {
                type: item.transitionIn.type,
                durationMs: Math.min(
                  Math.max(100, Math.min(2500, Math.round(item.transitionIn.durationMs || 500))),
                  Math.floor(durationMs * 0.8)
                ),
              },
            }
          : {}),
        ...(item.keyframes && Object.keys(item.keyframes).length > 0 ? { keyframes: item.keyframes } : {}),
        transform: {
          ...DEFAULT_TRANSFORM,
          fit: defaultFit,
          scale: 1,
          borderRadius: 0,
          ...(item.transform || {}),
        },
        color: {
          ...DEFAULT_COLOR,
          ...(item.color || {}),
        },
      };
      created.push(newClip);
    }

    const lastId = created[created.length - 1]?.id ?? s.selectedClipId;
    set({
      ...pushUndoSnapshot(s),
      aspectRatio,
      nativeWidth,
      nativeHeight,
      fps,
      clips: [...s.clips, ...created],
      selectedClipId: lastId,
      selectedClipIds: created.map((c) => c.id),
    });
    return created;
  },

  addAdjustmentLayer: (atMs, durationMs, preferredTrackId) => {
    const s = get();
    const visualEnd = s.clips
      .filter((c) => c.kind === 'video' || c.kind === 'image')
      .reduce((acc, c) => Math.max(acc, c.timelineStartMs + c.durationMs), 0);
    const startMs = atMs !== undefined ? Math.max(0, Math.round(atMs)) : 0;
    const durMs =
      durationMs !== undefined
        ? Math.max(500, Math.round(durationMs))
        : visualEnd > startMs + 500
          ? visualEnd - startMs
          : 5000;

    let targetTrack: Track | undefined;
    let nextTracks = s.tracks;
    if (preferredTrackId) {
      const explicit = s.tracks.find((t) => t.id === preferredTrackId);
      if (!explicit) throw new Error(`Track not found: ${preferredTrackId}`);
      if (explicit.type !== 'video') throw new Error(`Adjustment Layer requires a video track, got "${explicit.type}"`);
      if (explicit.locked) throw new Error(`Track ${explicit.shortLabel} is locked`);
      targetTrack = explicit;
    } else {
      // Place on the highest free video track above V1 (e.g. V2, or auto-spawn V3 above if V2 is occupied!)
      const videoTracks = s.tracks.filter((t) => t.type === 'video');
      const upperCandidates = videoTracks.filter((t) => t.id !== 'track-v1');
      targetTrack = upperCandidates.find(
        (t) => !t.locked && !hasOverlapOnTrack(s.clips, t.id, startMs, durMs)
      );
      if (!targetTrack) {
        const created = createNextTrackOfType(s.tracks, 'video');
        targetTrack = created.track;
        nextTracks = created.tracks;
      }
    }

    const adjCount = s.clips.filter((c) => c.kind === 'adjustment').length + 1;
    const newClip: TimelineClip = {
      id: makeId('adj'),
      trackId: targetTrack.id,
      assetId: null,
      kind: 'adjustment',
      name: adjCount > 1 ? `Adjustment Layer ${adjCount}` : 'Adjustment Layer',
      timelineStartMs: startMs,
      durationMs: durMs,
      sourceStartMs: 0,
      sourceDurationMs: durMs,
      speed: 1,
      volume: 0,
      muted: true,
      fadeInMs: 0,
      fadeOutMs: 0,
      voiceEnhance: false,
      audioFx: { ...DEFAULT_AUDIO_FX },
      videoFx: {},
      transform: { ...DEFAULT_TRANSFORM, opacity: 1 },
      color: { ...DEFAULT_COLOR, enabled: true },
    };

    set({
      ...pushUndoSnapshot(s),
      tracks: nextTracks,
      clips: [...s.clips, newClip],
      selectedClipId: newClip.id,
      selectedClipIds: [newClip.id],
      inspectorTab: 'color',
    });
    s.pushToast(
      `Added Adjustment Layer on ${targetTrack.shortLabel} — apply any LUT, Color Grade, or Video FX to grade all clips underneath`,
      'success'
    );
    return newClip.id;
  },

  applyMusicTheme: (themeId, options) => {
    const s = get();
    const spec = getMusicTheme(themeId);
    const styleLyrics = options?.styleLyrics !== false;
    const hasAudioOnTimeline = s.clips.some((c) => !c.disabled && (c.kind === 'audio' || c.kind === 'video'));
    const firstImageAsset = s.assets.find((a) => a.kind === 'image')?.id ?? null;

    const selectedBackdrop =
      !options?.forceNew && options?.atMs === undefined
        ? s.clips.find(
            (c) =>
              c.kind === 'backdrop' &&
              (c.id === s.selectedClipId || s.selectedClipIds.includes(c.id)) &&
              !s.tracks.find((t) => t.id === c.trackId)?.locked
          ) ??
          s.clips.find(
            (c) => c.kind === 'backdrop' && !s.tracks.find((t) => t.id === c.trackId)?.locked
          )
        : null;

    const freshCfg = buildDefaultBackdropConfig(themeId, {
      coverAssetId: selectedBackdrop?.backdrop?.coverAssetId ?? (themeId === 'spotify_vinyl' ? firstImageAsset : null),
      audioReactive: hasAudioOnTimeline ? spec.defaultAudioReactive : false,
    });

    const lyricLook = getCaptionStyleLook(spec.pairedLyricPreset);
    const pairedAccent =
      spec.pairedLyricPreset === 'apple_live' ? '#FFFFFF' : freshCfg.accentColor;

    let styledCaptions = 0;
    const applyLyricsToClips = (list: TimelineClip[]) =>
      styleLyrics
        ? list.map((c) => {
            if (
              c.kind !== 'text' ||
              !c.textStyle ||
              c.textStyle.titleTemplate ||
              c.disabled ||
              !s.tracks.some((t) => t.id === c.trackId && !t.locked && !t.hidden)
            ) {
              return c;
            }
            styledCaptions++;
            return {
              ...c,
              textStyle: {
                ...c.textStyle,
                ...lyricLook,
                accentColor: pairedAccent,
                yPos: CAPTION_PRESETS[spec.pairedLyricPreset].yPos,
              },
            };
          })
        : list;

    if (selectedBackdrop) {
      const nextClips = applyLyricsToClips(
        s.clips.map((c) =>
          c.id === selectedBackdrop.id
            ? { ...c, name: spec.name, backdrop: freshCfg }
            : c
        )
      );
      set({
        ...pushUndoSnapshot(s),
        clips: nextClips,
        selectedClipId: selectedBackdrop.id,
        selectedClipIds: [selectedBackdrop.id],
        inspectorTab: 'inspector',
      });
      s.pushToast(
        `Switched Music Theme to ${spec.name}${styledCaptions > 0 ? ` + ${spec.pairedLyricLabel} lyrics` : ''}`,
        'success'
      );
      return selectedBackdrop.id;
    }

    const timelineEnd = s.clips.reduce((acc, c) => Math.max(acc, c.timelineStartMs + c.durationMs), 0);
    const startMs = options?.atMs !== undefined ? Math.max(0, Math.round(options.atMs)) : 0;
    const durMs =
      options?.durationMs !== undefined
        ? Math.max(500, Math.round(options.durationMs))
        : timelineEnd > startMs + 500
          ? timelineEnd - startMs
          : 15000;

    let nextTracks = [...s.tracks];
    const videoTracksBottomUp = [...nextTracks.filter((t) => t.type === 'video')].reverse();
    let targetTrack = videoTracksBottomUp.find(
      (t) => !t.locked && !hasOverlapOnTrack(s.clips, t.id, startMs, durMs)
    );
    if (!targetTrack) {
      const created = createNextTrackOfType(nextTracks, 'video', 'video', 'Backdrop');
      const withoutNew = created.tracks.filter((t) => t.id !== created.track.id);
      const lastVideoIdx = withoutNew.reduce((acc, t, idx) => (t.type === 'video' ? idx : acc), -1);
      if (lastVideoIdx >= 0) {
        withoutNew.splice(lastVideoIdx + 1, 0, created.track);
        nextTracks = withoutNew;
      } else {
        nextTracks = created.tracks;
      }
      targetTrack = created.track;
    }

    const newClip: TimelineClip = {
      id: makeId('bg'),
      trackId: targetTrack.id,
      assetId: null,
      kind: 'backdrop',
      name: spec.name,
      backdrop: freshCfg,
      timelineStartMs: startMs,
      durationMs: durMs,
      sourceStartMs: 0,
      sourceDurationMs: durMs,
      speed: 1,
      volume: 0,
      muted: true,
      fadeInMs: 400,
      fadeOutMs: 600,
      voiceEnhance: false,
      audioFx: { ...DEFAULT_AUDIO_FX },
      videoFx: {},
      transform: { ...DEFAULT_TRANSFORM, opacity: 1 },
      color: { ...DEFAULT_COLOR, enabled: false },
    };

    const nextClips = applyLyricsToClips([...s.clips, newClip]);
    set({
      ...pushUndoSnapshot(s),
      tracks: nextTracks,
      clips: nextClips,
      selectedClipId: newClip.id,
      selectedClipIds: [newClip.id],
      inspectorTab: 'inspector',
    });
    s.pushToast(
      `Added ${spec.name} backdrop (${(durMs / 1000).toFixed(1)}s) on ${targetTrack.shortLabel}${
        styledCaptions > 0 ? ` + ${spec.pairedLyricLabel} lyrics` : ''
      }`,
      'success'
    );
    return newClip.id;
  },

  updateSelectedBackdrop: (patch, pushHistory = false) =>
    set((s) => {
      const targetIds = new Set(
        s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []
      );
      if (targetIds.size === 0) return s;
      return {
        ...(pushHistory ? pushUndoSnapshot(s) : {}),
        clips: s.clips.map((c) => {
          if (!targetIds.has(c.id) || c.kind !== 'backdrop' || !c.backdrop) return c;
          const nextBg = { ...c.backdrop, ...patch };
          const nextName = patch.themeId ? getMusicTheme(patch.themeId).name : c.name;
          return { ...c, name: nextName, backdrop: nextBg };
        }),
      };
    }),

  addTextClip: (text, preset = 'minimal', atMs, durationMs = 2800, preferredTrackId) => {
    const s = get();
    const startMs = atMs !== undefined ? Math.max(0, Math.round(atMs)) : getPlayheadMs();
    const style = CAPTION_PRESETS[preset];

    const textTracksBottomUp = [...s.tracks.filter((t) => t.type === 'text')].reverse();
    let targetTrack: Track | undefined;
    let nextTracks = s.tracks;
    let stackedAboveSubtitles = false;

    if (preferredTrackId) {
      const explicit = s.tracks.find((t) => t.id === preferredTrackId);
      if (!explicit) throw new Error(`Track not found: ${preferredTrackId}`);
      if (explicit.type !== 'text') throw new Error(`Title/Caption requires a text track, got "${explicit.type}"`);
      if (explicit.locked) throw new Error(`Track ${explicit.shortLabel} is locked`);
      targetTrack = explicit;
    } else {
      targetTrack = textTracksBottomUp.find(
        (t) => !t.locked && !hasOverlapOnTrack(s.clips, t.id, startMs, durationMs)
      );
      if (!targetTrack) {
        const created = createNextTrackOfType(s.tracks, 'text');
        targetTrack = created.track;
        nextTracks = created.tracks;
        stackedAboveSubtitles = textTracksBottomUp.length > 0;
      } else if (textTracksBottomUp[0] && targetTrack.id !== textTracksBottomUp[0].id) {
        stackedAboveSubtitles = hasOverlapOnTrack(s.clips, textTracksBottomUp[0].id, startMs, durationMs);
      }
    }

    const newClip: TimelineClip = {
      id: makeId('txt'),
      trackId: targetTrack.id,
      assetId: null,
      kind: 'text',
      name: text.slice(0, 28) || 'Caption',
      timelineStartMs: startMs,
      durationMs,
      sourceStartMs: 0,
      sourceDurationMs: durationMs,
      speed: 1,
      volume: 1,
      muted: true,
      fadeInMs: 0,
      fadeOutMs: 0,
      voiceEnhance: false,
      audioFx: { ...DEFAULT_AUDIO_FX },
      transform: { ...DEFAULT_TRANSFORM },
      color: { ...DEFAULT_COLOR },
      textStyle: {
        ...style,
        yPos: stackedAboveSubtitles && style.yPos > 0.65 ? 0.24 : style.yPos,
        text,
      },
    };

    set({
      ...pushUndoSnapshot(s),
      tracks: nextTracks,
      clips: [...s.clips, newClip],
      selectedClipId: newClip.id,
      selectedClipIds: [newClip.id],
      inspectorTab: 'text',
    });
    if (stackedAboveSubtitles) {
      s.pushToast(`Added caption on ${targetTrack.shortLabel} (above existing subtitles)`, 'info');
    }
    return newClip.id;
  },

  addTitleClip: (templateId, atMs, preferredTrackId) => {
    const s = get();
    const spec = getTitleTemplate(templateId);
    const startMs = atMs !== undefined ? Math.max(0, Math.round(atMs)) : getPlayheadMs();
    const durationMs = spec.defaultDurationMs;

    let targetTrack: Track | undefined;
    let nextTracks = s.tracks;
    if (preferredTrackId) {
      const explicit = s.tracks.find((t) => t.id === preferredTrackId);
      if (!explicit) throw new Error(`Track not found: ${preferredTrackId}`);
      if (explicit.type !== 'text') throw new Error(`Title requires a text track, got "${explicit.type}"`);
      if (explicit.locked) throw new Error(`Track ${explicit.shortLabel} is locked`);
      targetTrack = explicit;
    } else {
      const textTracksBottomUp = [...s.tracks.filter((t) => t.type === 'text')].reverse();
      targetTrack = textTracksBottomUp.find(
        (t) => !t.locked && !hasOverlapOnTrack(s.clips, t.id, startMs, durationMs)
      );
      if (!targetTrack) {
        const created = createNextTrackOfType(s.tracks, 'text');
        targetTrack = created.track;
        nextTracks = created.tracks;
      }
    }

    const newClip: TimelineClip = {
      id: makeId('title'),
      trackId: targetTrack.id,
      assetId: null,
      kind: 'text',
      name: spec.name,
      timelineStartMs: startMs,
      durationMs,
      sourceStartMs: 0,
      sourceDurationMs: durationMs,
      speed: 1,
      volume: 1,
      muted: true,
      fadeInMs: 0,
      fadeOutMs: 0,
      voiceEnhance: false,
      audioFx: { ...DEFAULT_AUDIO_FX },
      transform: { ...DEFAULT_TRANSFORM, x: spec.defaultX },
      color: { ...DEFAULT_COLOR },
      textStyle: buildTitleTextStyle(templateId),
    };

    set({
      ...pushUndoSnapshot(s),
      tracks: nextTracks,
      clips: [...s.clips, newClip],
      selectedClipId: newClip.id,
      selectedClipIds: [newClip.id],
      inspectorTab: 'text',
    });
    s.pushToast(`Added "${spec.name}" title on ${targetTrack.shortLabel}`, 'success');
    return newClip.id;
  },

  addCustomTitleClip: (textStyle, name, defaultX = 0, atMs) => {
    const s = get();
    const startMs = atMs !== undefined ? Math.max(0, Math.round(atMs)) : getPlayheadMs();
    const durationMs = 4200;
    const textTracksBottomUp = [...s.tracks.filter((t) => t.type === 'text')].reverse();
    let targetTrack = textTracksBottomUp.find(
      (t) => !t.locked && !hasOverlapOnTrack(s.clips, t.id, startMs, durationMs)
    );
    let nextTracks = s.tracks;
    if (!targetTrack) {
      const created = createNextTrackOfType(s.tracks, 'text');
      targetTrack = created.track;
      nextTracks = created.tracks;
    }
    const newClip: TimelineClip = {
      id: makeId('title'),
      trackId: targetTrack.id,
      assetId: null,
      kind: 'text',
      name: name.slice(0, 28) || 'My Title',
      timelineStartMs: startMs,
      durationMs,
      sourceStartMs: 0,
      sourceDurationMs: durationMs,
      speed: 1,
      volume: 1,
      muted: true,
      fadeInMs: 0,
      fadeOutMs: 0,
      voiceEnhance: false,
      audioFx: { ...DEFAULT_AUDIO_FX },
      transform: { ...DEFAULT_TRANSFORM, x: defaultX },
      color: { ...DEFAULT_COLOR },
      textStyle: structuredClone(textStyle),
    };
    set({
      ...pushUndoSnapshot(s),
      tracks: nextTracks,
      clips: [...s.clips, newClip],
      selectedClipId: newClip.id,
      selectedClipIds: [newClip.id],
      inspectorTab: 'text',
    });
    s.pushToast(`Added "${name}" on ${targetTrack.shortLabel}`, 'success');
  },

  applyTitleTemplateToSelected: (templateId) => {
    const s = get();
    const target =
      s.clips.find((c) => c.id === s.selectedClipId && c.kind === 'text') ??
      s.clips.find((c) => s.selectedClipIds.includes(c.id) && c.kind === 'text');
    if (!target || !target.textStyle) return;

    const spec = getTitleTemplate(templateId);
    const prevSpec = target.textStyle.titleTemplate ? getTitleTemplate(target.textStyle.titleTemplate) : null;
    // Preserve custom user-typed headline/subtitle when swapping templates
    const keepText =
      target.textStyle.text && (!prevSpec || target.textStyle.text !== prevSpec.defaults.text)
        ? target.textStyle.text
        : spec.defaults.text;
    const keepSubtitle =
      target.textStyle.subtitle && (!prevSpec || target.textStyle.subtitle !== prevSpec.defaults.subtitle)
        ? target.textStyle.subtitle
        : spec.defaults.subtitle;

    const { fontFamily, fontFilePath } = target.textStyle;
    const previousDefaultFont = prevSpec ? buildTitleTextStyle(prevSpec.id).fontFamily : undefined;
    const hasCustomFont = Boolean(fontFilePath || (fontFamily &&
      fontFamily !== prevSpec?.defaults.fontFamily && fontFamily !== previousDefaultFont));
    const accentSupported = supportsTitleWordAccent(spec.engine);
    const usedAccent = prevSpec && supportsTitleWordAccent(prevSpec.engine) && target.textStyle.accentHeadline;
    const nextStyle = buildTitleTextStyle(templateId, {
      text: usedAccent && !accentSupported ? parseHeadlineAccents(keepText).text : keepText,
      subtitle: keepSubtitle,
      ...(accentSupported ? { accentHeadline: Boolean(usedAccent) } : {}),
      ...(hasCustomFont ? { fontFamily, fontFilePath } : {}),
    });

    set({
      ...pushUndoSnapshot(s),
      clips: s.clips.map((c) =>
        c.id === target.id
          ? {
              ...c,
              name: nextStyle.text.slice(0, 28) || spec.name,
              transform: { ...c.transform, x: spec.defaultX },
              textStyle: nextStyle,
            }
          : c
      ),
      inspectorTab: 'text',
    });
    s.pushToast(`Switched title style to "${spec.name}"`, 'success');
  },

  selectClip: (clipId, mode = 'replace') =>
    set((s) => {
      if (!clipId) return { selectedClipId: null, selectedClipIds: [] };
      const target = s.clips.find((c) => c.id === clipId);
      if (!target) return s;
      const targetTrack = s.tracks.find((t) => t.id === target.trackId);
      if (targetTrack?.locked) return s;

      const lockedTrackIds = new Set(s.tracks.filter((t) => t.locked).map((t) => t.id));
      let nextIds: string[];
      let nextPrimary: string | null = clipId;

      if (mode === 'toggle') {
        if (s.selectedClipIds.includes(clipId)) {
          nextIds = s.selectedClipIds.filter((id) => id !== clipId);
          nextPrimary = nextIds[nextIds.length - 1] ?? null;
        } else {
          nextIds = [...s.selectedClipIds, clipId];
          nextPrimary = clipId;
        }
      } else if (mode === 'range' && s.selectedClipId) {
        const anchor = s.clips.find((c) => c.id === s.selectedClipId);
        if (!anchor) {
          nextIds = [clipId];
        } else {
          const trackIndex = new Map(s.tracks.map((t, idx) => [t.id, idx]));
          const aRow = trackIndex.get(anchor.trackId) ?? 0;
          const bRow = trackIndex.get(target.trackId) ?? 0;
          const minRow = Math.min(aRow, bRow);
          const maxRow = Math.max(aRow, bRow);
          const minTime = Math.min(anchor.timelineStartMs, target.timelineStartMs);
          const maxTime = Math.max(
            anchor.timelineStartMs + anchor.durationMs,
            target.timelineStartMs + target.durationMs
          );
          const inRange = s.clips
            .filter((c) => {
              if (lockedTrackIds.has(c.trackId)) return false;
              const r = trackIndex.get(c.trackId) ?? 0;
              if (r < minRow || r > maxRow) return false;
              return c.timelineStartMs < maxTime && c.timelineStartMs + c.durationMs > minTime;
            })
            .map((c) => c.id);
          nextIds = Array.from(new Set([...s.selectedClipIds, ...inRange]));
          nextPrimary = clipId;
        }
      } else {
        // Auto-select linked group members when clicking a grouped clip!
        if (target.groupId) {
          const groupMembers = s.clips
            .filter((c) => c.groupId === target.groupId && !lockedTrackIds.has(c.trackId))
            .map((c) => c.id);
          nextIds = groupMembers.length > 0 ? groupMembers : [clipId];
        } else {
          nextIds = [clipId];
        }
        nextPrimary = clipId;
      }

      const primaryClip = nextPrimary ? s.clips.find((c) => c.id === nextPrimary) : null;
      const nextTab: InspectorTabId = !primaryClip
        ? s.inspectorTab
        : primaryClip.kind === 'text'
          ? 'text'
          : primaryClip.kind === 'audio'
            ? 'audio'
            : primaryClip.kind === 'adjustment' && (s.inspectorTab === 'text' || s.inspectorTab === 'audio')
              ? 'color'
              : (primaryClip.kind === 'image' || primaryClip.kind === 'backdrop') &&
                  (s.inspectorTab === 'text' || s.inspectorTab === 'audio')
                ? 'inspector'
                : s.inspectorTab === 'text'
                  ? 'inspector'
                  : s.inspectorTab;

      return { selectedClipId: nextPrimary, selectedClipIds: nextIds, inspectorTab: nextTab };
    }),

  selectClipIds: (clipIds, append = false) =>
    set((s) => {
      const lockedTrackIds = new Set(s.tracks.filter((t) => t.locked).map((t) => t.id));
      const allowed = clipIds.filter((id) => {
        const c = s.clips.find((cl) => cl.id === id);
        return Boolean(c && !lockedTrackIds.has(c.trackId));
      });
      const nextIds = append ? Array.from(new Set([...s.selectedClipIds, ...allowed])) : Array.from(new Set(allowed));
      const nextPrimary = nextIds[nextIds.length - 1] ?? null;
      const primaryClip = nextPrimary ? s.clips.find((c) => c.id === nextPrimary) : null;
      const allText =
        nextIds.length > 0 &&
        nextIds.every((id) => s.clips.find((c) => c.id === id)?.kind === 'text');
      const allAudio =
        nextIds.length > 0 &&
        nextIds.every((id) => s.clips.find((c) => c.id === id)?.kind === 'audio');
      const nextTab: InspectorTabId = allText
        ? 'text'
        : allAudio
          ? 'audio'
          : primaryClip?.kind === 'video' || primaryClip?.kind === 'image'
            ? s.inspectorTab === 'text'
              ? 'inspector'
              : s.inspectorTab
            : s.inspectorTab;
      return { selectedClipId: nextPrimary, selectedClipIds: nextIds, inspectorTab: nextTab };
    }),

  selectTrackClips: (trackId, append = false) => {
    const s = get();
    const tr = s.tracks.find((t) => t.id === trackId);
    if (!tr || tr.locked) return;
    const ids = s.clips.filter((c) => c.trackId === trackId).map((c) => c.id);
    if (ids.length === 0) {
      s.pushToast(`No clips on ${tr.shortLabel} ${tr.name}`, 'info');
      return;
    }
    s.selectClipIds(ids, append);
    s.pushToast(`Selected ${ids.length} clip${ids.length > 1 ? 's' : ''} on ${tr.shortLabel} ${tr.name}`, 'info');
  },

  selectAllClips: () => {
    const s = get();
    const lockedTrackIds = new Set(s.tracks.filter((t) => t.locked).map((t) => t.id));
    const ids = s.clips.filter((c) => !lockedTrackIds.has(c.trackId)).map((c) => c.id);
    s.selectClipIds(ids, false);
    if (ids.length > 0) {
      s.pushToast(`Selected all ${ids.length} clips`, 'info');
    }
  },

  clearSelection: () => set({ selectedClipId: null, selectedClipIds: [] }),

  addTrack: (type, role, name) => {
    const s = get();
    const { track, tracks } = createNextTrackOfType(s.tracks, type, role, name);
    set({ ...pushUndoSnapshot(s), tracks });
    s.pushToast(`Added ${track.shortLabel} (${track.name})`, 'info');
    return track.id;
  },

  reorderTracks: (fromIndex, toIndex) => {
    const s = get();
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= s.tracks.length ||
      toIndex >= s.tracks.length
    ) {
      return;
    }
    const next = [...s.tracks];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    set({ ...pushUndoSnapshot(s), tracks: next });
  },

  updateTrack: (trackId, patch, pushHistory = false) => {
    set((s) => ({
      ...(pushHistory ? pushUndoSnapshot(s) : {}),
      tracks: s.tracks.map((t) => (t.id === trackId ? { ...t, ...patch } : t)),
    }));
  },

  cycleTrackColor: (trackId) => {
    const s = get();
    const target = s.tracks.find((t) => t.id === trackId);
    if (!target) return;
    const curIdx = TRACK_COLOR_PALETTE.findIndex((c) => c.toLowerCase() === (target.color || '').toLowerCase());
    const nextColor = TRACK_COLOR_PALETTE[(curIdx + 1) % TRACK_COLOR_PALETTE.length];
    set({
      tracks: s.tracks.map((t) => (t.id === trackId ? { ...t, color: nextColor } : t)),
    });
  },

  updateMasterAudio: (patch, pushHistory = false) =>
    set((s) => ({
      ...(pushHistory ? pushUndoSnapshot(s) : {}),
      masterAudio: { ...s.masterAudio, ...patch },
    })),

  applyColorAndFxBatch: (updates) => {
    if (!updates.length) return [];
    const s = get();
    const byId = new Map<
      string,
      {
        color?: Partial<ClipColor>;
        videoFx?: Partial<ClipVideoFx>;
        clearVideoFx?: string[];
        resetClipFinish?: boolean;
      }
    >();
    for (const u of updates) {
      const prev = byId.get(u.clipId) || {};
      const nextClear =
        prev.clearVideoFx || u.clearVideoFx
          ? Array.from(new Set([...(prev.clearVideoFx || []), ...(u.clearVideoFx || [])]))
          : undefined;
      byId.set(u.clipId, {
        color: u.color ? { ...(prev.color || {}), ...u.color } : prev.color,
        videoFx: u.videoFx ? { ...(prev.videoFx || {}), ...u.videoFx } : prev.videoFx,
        clearVideoFx: nextClear,
        resetClipFinish: Boolean(prev.resetClipFinish || u.resetClipFinish),
      });
    }
    const updatedIds: string[] = [];
    const nextClips = s.clips.map((c) => {
      const u = byId.get(c.id);
      if (!u || (c.kind !== 'video' && c.kind !== 'image' && c.kind !== 'adjustment' && c.kind !== 'backdrop')) return c;
      updatedIds.push(c.id);
      const hasColorUpdate = Boolean(u.color || u.resetClipFinish);
      const hasFxUpdate = Boolean(u.videoFx || (u.clearVideoFx && u.clearVideoFx.length > 0));
      const nextColor = hasColorUpdate
        ? {
            ...c.color,
            ...(u.resetClipFinish ? CLIP_FINISH_RESET_COLOR : {}),
            ...(u.color ? { enabled: true, ...u.color } : {}),
          }
        : c.color;
      const nextFx = hasFxUpdate ? mergeAndPruneVideoFx(c.videoFx, u.videoFx, u.clearVideoFx) : c.videoFx;
      return {
        ...c,
        ...(hasColorUpdate ? { color: nextColor } : {}),
        ...(hasFxUpdate ? { videoFx: nextFx } : {}),
      };
    });
    if (updatedIds.length > 0) {
      set({ ...pushUndoSnapshot(s), clips: nextClips });
    }
    return updatedIds;
  },

  rippleDeleteRange: (options) => {
    const startMs = Math.max(0, Math.round(options.startMs));
    const endMs = Math.round(options.endMs);
    const cutMs = endMs - startMs;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || cutMs < 10) {
      throw new Error('rippleDeleteRange requires endMs > startMs by at least 10ms');
    }
    const s = get();
    const excludeSet = new Set(options.excludeTrackIds || []);
    const trimSpanningSet =
      Array.isArray(options.trimSpanningTracks) && options.trimSpanningTracks.length > 0
        ? new Set(options.trimSpanningTracks)
        : options.autoTrimActMusic
          ? new Set(['music', 'adjustment', 'image', 'backdrop', 'text'])
          : null;
    if (options.autoTrimActMusic && trimSpanningSet) {
      trimSpanningSet.add('music');
    }
    const trackMap = new Map(s.tracks.map((t) => [t.id, t]));

    for (const c of s.clips) {
      if (excludeSet.has(c.trackId)) continue;
      const cEnd = c.timelineStartMs + c.durationMs;
      if (cEnd <= startMs) continue;
      const tr = trackMap.get(c.trackId);
      if (tr?.locked) {
        throw new Error(`Track "${tr.name}" (${tr.id}) is locked. Unlock it or include it in excludeTrackIds.`);
      }
    }

    const activeClipMap = new Map(s.clips.map((c) => [c.id, c]));
    let removedCount = 0;
    let shiftedCount = 0;
    let trimmedCount = 0;
    let splicedCount = 0;
    const pieces: Pieces = new Map();
    const nextClips: TimelineClip[] = [];

    for (const c of s.clips) {
      if (excludeSet.has(c.trackId)) {
        nextClips.push(c);
        continue;
      }
      // Linked captions whose source clip is also being rippled are synced automatically by setTimeline/followCaptionEdits.
      if (c.captionSourceId) {
        const srcClip = activeClipMap.get(c.captionSourceId);
        if (srcClip && !excludeSet.has(srcClip.trackId)) {
          nextClips.push(c);
          continue;
        }
      }

      const cStart = c.timelineStartMs;
      const cEnd = c.timelineStartMs + c.durationMs;
      if (cEnd <= startMs) {
        nextClips.push(c);
        continue;
      }
      if (cStart >= endMs) {
        shiftedCount++;
        nextClips.push({ ...c, timelineStartMs: Math.max(0, cStart - cutMs) });
        continue;
      }
      if (cStart >= startMs && cEnd <= endMs) {
        removedCount++;
        continue;
      }

      const isMedia = c.kind === 'video' || c.kind === 'audio';
      const tr = trackMap.get(c.trackId);

      if (cStart < startMs && cEnd > endMs) {
        const shouldTrim = trimSpanningSet
          ? trimSpanningSet.has(c.trackId) ||
            (tr?.role ? trimSpanningSet.has(tr.role) : false) ||
            trimSpanningSet.has(c.kind)
          : Boolean(tr && isMusicTrack(tr)) ||
            c.kind === 'adjustment' ||
            c.kind === 'image' ||
            c.kind === 'backdrop' ||
            c.kind === 'text';

        if (shouldTrim) {
          const nextDur = Math.max(50, c.durationMs - cutMs);
          trimmedCount++;
          nextClips.push({
            ...c,
            durationMs: nextDur,
            ...(!isMedia && c.sourceDurationMs > nextDur ? { sourceDurationMs: nextDur } : {}),
            ...(c.keyframes ? { keyframes: shiftAndClampKeyframes(c, 0, nextDur) } : {}),
          });
        } else {
          const leftDur = Math.round(startMs - cStart);
          const rightDur = Math.round(cEnd - endMs);
          const rightLocalStart = endMs - cStart;
          const rightSourceStart = isMedia
            ? Math.min(c.sourceDurationMs, Math.round(c.sourceStartMs + sourceOffsetMs(c, rightLocalStart)))
            : c.sourceStartMs;
          const rightId = makeId('clip');
          const { left: leftKf } = splitKeyframesAt(c, leftDur);
          const { right: rightKf } = splitKeyframesAt(c, rightLocalStart);
          const keepLeft = leftDur >= 50;
          const keepRight = rightDur >= 50;
          if (keepLeft && keepRight) {
            splicedCount++;
            const leftClip: TimelineClip = {
              ...c,
              durationMs: leftDur,
              ...sliceRamp(c, 0, leftDur),
              keyframes: leftKf,
            };
            const rightClip: TimelineClip = {
              ...c,
              id: rightId,
              timelineStartMs: startMs,
              durationMs: rightDur,
              sourceStartMs: rightSourceStart,
              transitionIn: undefined,
              ...sliceRamp(c, rightLocalStart, c.durationMs),
              keyframes: rightKf,
            };
            nextClips.push(leftClip, rightClip);
            pieces.set(c.id, [leftClip, rightClip]);
          } else if (keepLeft) {
            trimmedCount++;
            nextClips.push({ ...c, durationMs: leftDur, ...sliceRamp(c, 0, leftDur), keyframes: leftKf });
          } else if (keepRight) {
            trimmedCount++;
            nextClips.push({
              ...c,
              timelineStartMs: startMs,
              durationMs: rightDur,
              sourceStartMs: rightSourceStart,
              transitionIn: undefined,
              ...sliceRamp(c, rightLocalStart, c.durationMs),
              keyframes: rightKf,
            });
          } else {
            removedCount++;
          }
        }
        continue;
      }

      if (cStart < startMs && cEnd > startMs && cEnd <= endMs) {
        const nextDur = Math.round(startMs - cStart);
        if (nextDur < 50) {
          removedCount++;
        } else {
          trimmedCount++;
          nextClips.push({
            ...c,
            durationMs: nextDur,
            ...sliceRamp(c, 0, nextDur),
            ...(c.keyframes ? { keyframes: shiftAndClampKeyframes(c, 0, nextDur) } : {}),
          });
        }
        continue;
      }

      // Partial right overlap: cStart >= startMs && cStart < endMs && cEnd > endMs
      const trimLeftMs = endMs - cStart;
      const nextDur = Math.round(cEnd - endMs);
      if (nextDur < 50) {
        removedCount++;
      } else {
        trimmedCount++;
        const nextSrcStart = isMedia
          ? Math.min(c.sourceDurationMs, Math.round(c.sourceStartMs + sourceOffsetMs(c, trimLeftMs)))
          : c.sourceStartMs;
        nextClips.push({
          ...c,
          timelineStartMs: startMs,
          durationMs: nextDur,
          sourceStartMs: nextSrcStart,
          transitionIn: undefined,
          ...sliceRamp(c, trimLeftMs, c.durationMs),
          ...(c.keyframes ? { keyframes: shiftAndClampKeyframes(c, trimLeftMs, nextDur) } : {}),
        });
      }
    }

    let removedMarkerCount = 0;
    let shiftedMarkerCount = 0;
    const nextMarkers: TimelineMarker[] = [];
    for (const m of s.markers) {
      if (m.timeMs >= startMs && m.timeMs < endMs) {
        removedMarkerCount++;
      } else if (m.timeMs >= endMs && !options.preserveDownstreamMarkers) {
        shiftedMarkerCount++;
        nextMarkers.push({ ...m, timeMs: Math.max(0, m.timeMs - cutMs) });
      } else {
        nextMarkers.push(m);
      }
    }

    const validIds = new Set(nextClips.map((c) => c.id));
    const nextSel = s.selectedClipIds.filter((id) => validIds.has(id));
    const nextPrimary = s.selectedClipId && validIds.has(s.selectedClipId) ? s.selectedClipId : nextSel.at(-1) ?? null;

    if (
      !setTimeline(
        {
          ...pushUndoSnapshot(s),
          clips: nextClips,
          markers: nextMarkers,
          selectedClipIds: nextSel,
          selectedClipId: nextPrimary,
        },
        pieces
      )
    ) {
      throw new Error('A linked caption track is locked. Unlock it before running ripple_delete_range.');
    }

    return {
      removedCount,
      shiftedCount,
      trimmedCount,
      splicedCount,
      removedMarkerCount,
      shiftedMarkerCount,
      cutMs,
    };
  },

  applyPhotoFreezeSnap: async (clipId, options) => {
    const s = get();
    const clip = s.clips.find((c) => c.id === clipId);
    if (!clip) return { ok: false, clipId, error: 'Clip not found' };
    if (clip.kind !== 'video' && clip.kind !== 'image') {
      return { ok: false, clipId, error: 'Photo Freeze Snap requires a video or image clip' };
    }
    const flashMs = Math.max(120, Math.min(800, Math.round(options?.flashMs ?? 220)));
    const kbIntensity = Math.max(0.15, Math.min(1, options?.kenBurnsIntensity ?? 0.34));
    const addShutterSfx = options?.addShutterSfx !== false;
    const borderPx = Math.max(0, Math.min(24, Math.round(options?.borderPx ?? 0)));

    let sfxAsset = s.assets.find(
      (a) =>
        a.kind === 'audio' &&
        (/camera[_ -]?flash/i.test(a.name) || /CameraFlash/i.test(a.filePath || ''))
    );
    if (addShutterSfx && !sfxAsset && window.shutdacut?.generateImpactSfx) {
      const gen = await window.shutdacut.generateImpactSfx('camera_flash', {
        name: s.projectName,
        projectId: s.projectId,
        projectPath: s.currentProjectPath,
      });
      if (gen.ok && gen.asset) {
        sfxAsset = gen.asset;
      }
    }

    const latest = get();
    const targetClip = latest.clips.find((c) => c.id === clipId);
    if (!targetClip) return { ok: false, clipId, error: 'Clip no longer exists' };

    const nextAssets =
      sfxAsset && !latest.assets.some((a) => a.id === sfxAsset!.id)
        ? [...latest.assets, sfxAsset]
        : latest.assets;

    let nextTracks = latest.tracks;
    let sfxClipId: string | undefined;
    const extraClips: TimelineClip[] = [];

    if (addShutterSfx && sfxAsset) {
      const snapTimeMs = Math.max(0, Math.round(targetClip.timelineStartMs - 30));
      const existingNear = latest.clips.find(
        (c) =>
          c.kind === 'audio' &&
          c.assetId === sfxAsset!.id &&
          Math.abs(c.timelineStartMs - snapTimeMs) <= 140
      );
      if (existingNear) {
        sfxClipId = existingNear.id;
      } else {
        let sfxTrack =
          latest.tracks.find((t) => t.type === 'audio' && t.role === 'sfx' && !t.locked) ||
          [...latest.tracks].reverse().find((t) => t.type === 'audio' && !t.locked);
        if (!sfxTrack) {
          const audioCount = latest.tracks.filter((t) => t.type === 'audio').length;
          sfxTrack = {
            id: makeId('track-a'),
            name: `SFX A${audioCount + 1}`,
            shortLabel: `A${audioCount + 1}`,
            type: 'audio',
            role: 'sfx',
            muted: false,
            solo: false,
            hidden: false,
            locked: false,
            volume: 1,
            pan: 0,
            color: '#A855F7',
          };
          nextTracks = [...latest.tracks, sfxTrack];
        }
        sfxClipId = makeId('clip');
        extraClips.push({
          id: sfxClipId,
          trackId: sfxTrack.id,
          assetId: sfxAsset.id,
          kind: 'audio',
          name: sfxAsset.name || 'Camera Shutter Flash',
          timelineStartMs: snapTimeMs,
          durationMs: Math.max(250, Math.min(1000, sfxAsset.durationMs || 350)),
          sourceStartMs: 0,
          sourceDurationMs: Math.max(250, sfxAsset.durationMs || 350),
          speed: 1,
          pitchLock: true,
          volume: 0.9,
          muted: false,
          fadeInMs: 0,
          fadeOutMs: 60,
          voiceEnhance: false,
          audioFx: { ...DEFAULT_AUDIO_FX },
          transform: { ...DEFAULT_TRANSFORM },
          color: { ...DEFAULT_COLOR },
        });
      }
    }

    const nextClips = [
      ...latest.clips.map((c) => {
        if (c.id !== clipId) return c;
        return {
          ...c,
          transitionIn: { type: 'dip_white' as const, durationMs: flashMs },
          animation: {
            ...(c.animation || {}),
            comboType: 'ken_burns_in' as const,
            comboIntensity: kbIntensity,
          },
          transform:
            borderPx > 0
              ? { ...c.transform, borderWidth: borderPx, borderColor: '#FFFFFF' }
              : c.transform,
        };
      }),
      ...extraClips,
    ];

    set({
      ...pushUndoSnapshot(latest),
      assets: nextAssets,
      tracks: nextTracks,
      clips: nextClips,
    });
    return { ok: true, clipId, sfxClipId };
  },

  applyTransitionBatch: (updates) => {
    if (!updates.length) return [];
    const s = get();
    const byId = new Map(updates.map((u) => [u.clipId, u]));
    const updatedIds: string[] = [];
    const nextClips = s.clips.map((c) => {
      const u = byId.get(c.id);
      if (!u || (c.kind !== 'video' && c.kind !== 'image')) return c;
      updatedIds.push(c.id);
      if (u.type === 'none') {
        return { ...c, transitionIn: undefined };
      }
      const clampedDur = Math.max(100, Math.min(2500, Math.round(u.durationMs ?? 500)));
      return {
        ...c,
        transitionIn: {
          type: u.type,
          durationMs: Math.min(clampedDur, Math.floor(c.durationMs * 0.8)),
        },
      };
    });
    if (updatedIds.length > 0) {
      set({ ...pushUndoSnapshot(s), clips: nextClips });
    }
    return updatedIds;
  },

  setClipKeyframesBatch: (updates) => {
    if (!updates.length) return [];
    const s = get();
    const byId = new Map(updates.map((u) => [u.clipId, u]));
    const updatedIds: string[] = [];
    const nextClips = s.clips.map((c) => {
      const u = byId.get(c.id);
      if (!u) return c;
      updatedIds.push(c.id);
      if (!u.keyframes || Object.keys(u.keyframes).length === 0) {
        return { ...c, keyframes: undefined };
      }
      const merged: ClipKeyframes = u.mode === 'merge' ? { ...(c.keyframes || {}) } : {};
      for (const prop of Object.keys(u.keyframes) as KeyframeProperty[]) {
        const pts = u.keyframes[prop];
        if (!pts || pts.length === 0) {
          delete merged[prop];
          continue;
        }
        const normalized = pts
          .map((pt, idx) => ({
            id: pt.id || makeId(`kf-${prop}-${idx}`),
            timeMs: Math.max(0, Math.min(c.durationMs, Math.round(pt.timeMs))),
            value: pt.value,
            easing: pt.easing || 'easeInOut',
          }))
          .sort((a, b) => a.timeMs - b.timeMs);
        merged[prop] = normalized;
      }
      return { ...c, keyframes: Object.keys(merged).length > 0 ? merged : undefined };
    });
    if (updatedIds.length > 0) {
      set({ ...pushUndoSnapshot(s), clips: nextClips });
    }
    return updatedIds;
  },

  clearTimeline: (options) => {
    const s = get();
    const trackFilter = options?.trackIds?.length ? new Set(options.trackIds) : null;
    const remainingClips = trackFilter ? s.clips.filter((c) => !trackFilter.has(c.trackId)) : [];
    const removedClips = s.clips.length - remainingClips.length;
    const validClipIds = new Set(remainingClips.map((c) => c.id));
    const nextMarkers = options?.clearMarkers ? [] : s.markers;
    const removedMarkers = s.markers.length - nextMarkers.length;
    const nextAssets = options?.clearAssets ? [] : s.assets;
    if (!setTimeline({
      ...pushUndoSnapshot(s),
      clips: remainingClips,
      markers: nextMarkers,
      assets: nextAssets,
      transcriptWords: s.transcriptWords.filter((w) => validClipIds.has(w.clipId)),
      selectedClipIds: s.selectedClipIds.filter((id) => validClipIds.has(id)),
      selectedClipId: s.selectedClipId && validClipIds.has(s.selectedClipId) ? s.selectedClipId : null,
      ...(remainingClips.length === 0 ? { playheadMs: 0, inPointMs: null, outPointMs: null } : {}),
    })) return { removedClips: 0, removedMarkers: 0 };
    if (remainingClips.length === 0) setPlayheadClock(0);
    return { removedClips, removedMarkers };
  },

  setVolumeKeyframeNode: (clipId, timeMs, value, pushHistory = true) => {
    const s = get();
    const clip = s.clips.find((c) => c.id === clipId);
    if (!clip) return '';
    const clampedTime = Math.max(0, Math.min(clip.durationMs, Math.round(timeMs)));
    const clampedVal = Math.max(0, Math.min(2, Number(value.toFixed(3))));
    const existing = clip.keyframes?.volume ? [...clip.keyframes.volume] : [];
    // If this is the very first volume node on the clip, seed start/end anchor points if needed so curve feels natural
    if (existing.length === 0) {
      if (clampedTime > 60) {
        existing.push({ id: makeId('vkf'), timeMs: 0, value: clip.volume, easing: 'easeInOut' });
      }
      if (clip.durationMs - clampedTime > 60) {
        existing.push({ id: makeId('vkf'), timeMs: clip.durationMs, value: clip.volume, easing: 'easeInOut' });
      }
    }
    const nearIdx = existing.findIndex((p) => Math.abs(p.timeMs - clampedTime) <= 35);
    let nodeId = makeId('vkf');
    if (nearIdx >= 0) {
      nodeId = existing[nearIdx].id;
      existing[nearIdx] = { ...existing[nearIdx], timeMs: clampedTime, value: clampedVal };
    } else {
      existing.push({ id: nodeId, timeMs: clampedTime, value: clampedVal, easing: 'easeInOut' });
    }
    existing.sort((a, b) => a.timeMs - b.timeMs);
    set({
      ...(pushHistory ? pushUndoSnapshot(s) : {}),
      clips: s.clips.map((c) =>
        c.id === clipId ? { ...c, keyframes: { ...(c.keyframes || {}), volume: existing } } : c
      ),
    });
    return nodeId;
  },

  moveVolumeKeyframeNode: (clipId, kfId, timeMs, value) => {
    set((s) => ({
      clips: s.clips.map((c) => {
        if (c.id !== clipId || !c.keyframes?.volume) return c;
        const clampedTime = Math.max(0, Math.min(c.durationMs, Math.round(timeMs)));
        const clampedVal = Math.max(0, Math.min(2, Number(value.toFixed(3))));
        const nextVol = c.keyframes.volume
          .map((p) => (p.id === kfId ? { ...p, timeMs: clampedTime, value: clampedVal } : p))
          .sort((a, b) => a.timeMs - b.timeMs);
        return { ...c, keyframes: { ...c.keyframes, volume: nextVol } };
      }),
    }));
  },

  deleteVolumeKeyframeNode: (clipId, kfId) => {
    const s = get();
    set({
      ...pushUndoSnapshot(s),
      clips: s.clips.map((c) => {
        if (c.id !== clipId || !c.keyframes?.volume) return c;
        const nextVol = c.keyframes.volume.filter((p) => p.id !== kfId);
        const nextKf: ClipKeyframes = { ...c.keyframes };
        if (nextVol.length === 0) {
          delete nextKf.volume;
        } else {
          nextKf.volume = nextVol;
        }
        return { ...c, keyframes: Object.keys(nextKf).length > 0 ? nextKf : undefined };
      }),
    });
  },

  placeStemAssetsForClip: (clipId, vocalsAsset, instrumentalAsset) => {
    const s = get();
    const srcClip = s.clips.find((c) => c.id === clipId);
    if (!srcClip) return;
    if (s.tracks.find((t) => t.id === srcClip.trackId)?.locked) {
      s.pushToast('Unlock the source track before splitting stems', 'info');
      return;
    }

    let nextTracks = [...s.tracks];
    // Find or create a free Vocal/Dialogue track
    let vocalTrack = nextTracks.find(
      (t) =>
        t.type === 'audio' &&
        (t.role === 'dialogue' || t.id === 'track-a1') &&
        !t.locked &&
        !hasOverlapOnTrack(s.clips, t.id, srcClip.timelineStartMs, srcClip.durationMs)
    );
    if (!vocalTrack) {
      const created = createNextTrackOfType(nextTracks, 'audio', 'dialogue', 'Vocals');
      vocalTrack = created.track;
      nextTracks = created.tracks;
    }
    // Find or create a free Music/Instrumental track
    let instTrack = nextTracks.find(
      (t) =>
        t.type === 'audio' &&
        t.id !== vocalTrack!.id &&
        (t.role === 'music' || t.id === 'track-a2') &&
        !t.locked &&
        !hasOverlapOnTrack(s.clips, t.id, srcClip.timelineStartMs, srcClip.durationMs)
    );
    if (!instTrack) {
      const created = createNextTrackOfType(nextTracks, 'audio', 'music', 'Instrumental');
      instTrack = created.track;
      nextTracks = created.tracks;
    }

    const makeStemClip = (asset: MediaAsset, trackId: string, label: string): TimelineClip => ({
      id: makeId('clip'),
      trackId,
      assetId: asset.id,
      kind: 'audio',
      name: `${srcClip.name} (${label})`,
      timelineStartMs: srcClip.timelineStartMs,
      durationMs: srcClip.loop
        ? srcClip.durationMs
        : Math.min(srcClip.durationMs, Math.max(100, Math.round(asset.durationMs / Math.max(0.25, srcClip.speed)))),
      sourceStartMs: Math.min(srcClip.sourceStartMs, Math.max(0, asset.durationMs - 100)),
      sourceDurationMs: asset.durationMs,
      speed: srcClip.speed,
      pitchLock: srcClip.pitchLock ?? true,
      speedCurve: srcClip.speedCurve,
      speedCurvePoints: structuredClone(srcClip.speedCurvePoints),
      curveWindow: structuredClone(srcClip.curveWindow),
      keyframes: srcClip.keyframes?.volume ? { volume: structuredClone(srcClip.keyframes.volume) } : undefined,
      loop: srcClip.loop,
      volume: srcClip.volume,
      muted: false,
      fadeInMs: srcClip.fadeInMs,
      fadeOutMs: srcClip.fadeOutMs,
      voiceEnhance: false,
      audioFx: { ...DEFAULT_AUDIO_FX },
      transform: { ...DEFAULT_TRANSFORM },
      color: { ...DEFAULT_COLOR },
    });

    const vocalClip = makeStemClip(vocalsAsset, vocalTrack.id, 'Vocals');
    const instClip = makeStemClip(instrumentalAsset, instTrack.id, 'Instrumental');

    // Mute original clip audio so stems replace it cleanly without double-playing!
    const nextClips = [
      ...s.clips.map((c) => (c.id === clipId ? { ...c, muted: true } : c)),
      vocalClip,
      instClip,
    ];

    set({
      ...pushUndoSnapshot(s),
      assets: [...s.assets, vocalsAsset, instrumentalAsset],
      tracks: nextTracks,
      clips: nextClips,
      selectedClipId: instClip.id,
      selectedClipIds: [vocalClip.id, instClip.id],
    });
    s.pushToast(`Split stems onto ${vocalTrack.shortLabel} (Vocals) & ${instTrack.shortLabel} (Instrumental)`, 'success');
  },

  spawnTrackAndMoveClip: (clipId, newStartMs, type, pushHistory = false) => {
    const s = get();
    const clip = s.clips.find((c) => c.id === clipId);
    if (!clip) return null;
    const validKind =
      (clip.kind === 'text' && type === 'text') ||
      (clip.kind === 'audio' && type === 'audio') ||
      (isVideoTrackClipKind(clip.kind) && type === 'video');
    if (!validKind) return null;

    const { track, tracks } = createNextTrackOfType(s.tracks, type);
    const clampedStart = Math.max(0, Math.round(newStartMs));
    if (!setTimeline({
      ...(pushHistory ? pushUndoSnapshot(s) : {}),
      tracks,
      clips: s.clips.map((c) =>
        c.id === clipId ? { ...c, timelineStartMs: clampedStart, trackId: track.id } : c
      ),
    })) return null;
    s.pushToast(`Created track ${track.shortLabel}`, 'info');
    return track.id;
  },

  removeTrack: (trackId) => {
    const s = get();
    const target = s.tracks.find((t) => t.id === trackId);
    if (!target) return;
    const sameType = s.tracks.filter((t) => t.type === target.type);
    if (sameType.length <= 1) {
      s.pushToast(`Keep at least one ${target.type} track`, 'info');
      return;
    }
    const remainingClips = s.clips.filter((c) => c.trackId !== trackId);
    const validIds = new Set(remainingClips.map((c) => c.id));
    const nextSelIds = s.selectedClipIds.filter((id) => validIds.has(id));
    if (!setTimeline({
      ...pushUndoSnapshot(s),
      tracks: s.tracks.filter((t) => t.id !== trackId),
      clips: remainingClips,
      selectedClipIds: nextSelIds,
      selectedClipId: nextSelIds[nextSelIds.length - 1] ?? null,
    })) return;
  },

  removeLastTrackOfType: (type, role) => {
    const s = get();
    const sameType = s.tracks.filter((t) => t.type === type);
    if (sameType.length <= 1) {
      s.pushToast(`Keep at least one ${type} track`, 'info');
      return;
    }
    const matching =
      role && type === 'audio'
        ? sameType.filter((t) => t.role === role || t.shortLabel.toLowerCase().startsWith(role === 'sfx' ? 'sfx' : role === 'music' ? 'm' : 'a'))
        : sameType;
    const pool = matching.length > 0 ? matching : sameType;
    // Video & Text tracks stack top-down (topmost is newest); audio tracks stack bottom-up (bottommost is newest)
    const candidate = type === 'audio' ? pool[pool.length - 1] : pool[0];
    get().removeTrack(candidate.id);
    s.pushToast(`Removed track ${candidate.shortLabel}`, 'info');
  },

  toggleTrackFlag: (trackId, flag) =>
    set((s) => ({
      tracks: s.tracks.map((t) => (t.id === trackId ? { ...t, [flag]: !t[flag] } : t)),
    })),

  addMarker: (label, atMs, color) => {
    const s = get();
    const timeMs = atMs !== undefined ? Math.max(0, Math.round(atMs)) : getPlayheadMs();
    const idx = s.markers.length + 1;
    const marker: TimelineMarker = {
      id: makeId('mk'),
      timeMs,
      label: label || `Chapter ${idx}`,
      color: color || '#F28C28',
    };
    set({ ...pushUndoSnapshot(s), markers: [...s.markers, marker].sort((a, b) => a.timeMs - b.timeMs) });
    s.pushToast(`Added marker "${marker.label}"`, 'info');
    return marker;
  },

  addMarkersBatch: (incoming, replaceExisting = false) => {
    const s = get();
    const created: TimelineMarker[] = incoming.map((m, i) => ({
      id: makeId(`mk-${i}`),
      timeMs: Math.max(0, Math.round(m.timeMs)),
      label: m.label || `Marker ${i + 1}`,
      color: m.color || '#F28C28',
    }));
    const base = replaceExisting ? [] : s.markers;
    const next = [...base, ...created].sort((a, b) => a.timeMs - b.timeMs);
    set({ ...pushUndoSnapshot(s), markers: next });
    return created;
  },

  deleteMarker: (markerId) =>
    set((s) => ({
      ...pushUndoSnapshot(s),
      markers: s.markers.filter((m) => m.id !== markerId),
    })),

  deleteMarkers: (markerIds) => {
    const s = get();
    const drop = new Set(markerIds);
    const removed = s.markers.filter((m) => drop.has(m.id)).map((m) => m.id);
    if (removed.length === 0) return [];
    set({
      ...pushUndoSnapshot(s),
      markers: s.markers.filter((m) => !drop.has(m.id)),
    });
    return removed;
  },

  clearMarkers: (filter) => {
    const s = get();
    const keep = s.markers.filter((m) => {
      if (!filter || (!filter.color && !filter.labelPrefix)) return false;
      const colorMatches = filter.color ? m.color.toLowerCase() === filter.color.toLowerCase() : true;
      const prefixMatches = filter.labelPrefix
        ? m.label.toLowerCase().startsWith(filter.labelPrefix.toLowerCase())
        : true;
      return !(colorMatches && prefixMatches);
    });
    const removedCount = s.markers.length - keep.length;
    if (removedCount > 0) {
      set({ ...pushUndoSnapshot(s), markers: keep });
    }
    return removedCount;
  },

  applyPlannedClips: (clips) => {
    if (!setTimeline(s => ({ ...pushUndoSnapshot(s), clips }))) throw new Error('A linked caption track is locked.');
  },
  commitHistorySnapshot: () => set((s) => ({ ...pushUndoSnapshot(s) })),

  moveClip: (clipId, newStartMs, newTrackId, pushHistory = false) =>
    setTimeline((s) => {
      const clip = s.clips.find((c) => c.id === clipId);
      if (!clip) return s;
      const targetTrack = s.tracks.find((t) => t.id === (newTrackId || clip.trackId));
      if (!targetTrack || targetTrack.locked) return s;

      const validTrack =
        (clip.kind === 'text' && targetTrack.type === 'text') ||
        (clip.kind === 'audio' && targetTrack.type === 'audio') ||
        (isVideoTrackClipKind(clip.kind) && targetTrack.type === 'video');

      const finalTrackId = validTrack ? targetTrack.id : clip.trackId;
      let clampedStart = Math.max(0, Math.round(newStartMs));

      // Gentle magnetic edge snap ONLY when nudging near an edge on the same track —
      // NEVER teleport a clip off-screen past a long clip or Adjustment Layer!
      // On drop (finalizeClipDrop) or single-step pushHistory moves, Premiere-style carve resolves any overlap cleanly.
      const isSameTrack = finalTrackId === clip.trackId;
      if (isSameTrack && !pushHistory) {
        const siblings = s.clips.filter((c) => c.id !== clipId && c.trackId === finalTrackId);
        const magneticSnapLimit = Math.min(450, Math.round(clip.durationMs * 0.35));
        for (const sib of siblings) {
          const sibEnd = sib.timelineStartMs + sib.durationMs;
          const myEnd = clampedStart + clip.durationMs;
          if (clampedStart < sibEnd && myEnd > sib.timelineStartMs) {
            if (clip.kind === 'audio' && sib.kind === 'audio') {
              const ovStart = Math.max(clampedStart, sib.timelineStartMs);
              const ovEnd = Math.min(myEnd, sibEnd);
              const ovDur = ovEnd - ovStart;
              const maxAllowedOv = Math.round(Math.min(clip.durationMs, sib.durationMs) * 0.75);
              const isNested =
                (clampedStart >= sib.timelineStartMs && myEnd <= sibEnd) ||
                (sib.timelineStartMs >= clampedStart && sibEnd <= myEnd);
              if (!isNested && ovDur <= maxAllowedOv) continue;
            }
            const snapBefore = sib.timelineStartMs - clip.durationMs;
            const snapAfter = sibEnd;
            const distBefore = snapBefore >= 0 ? Math.abs(clampedStart - snapBefore) : Infinity;
            const distAfter = Math.abs(clampedStart - snapAfter);
            if (distBefore <= magneticSnapLimit && distBefore <= distAfter) {
              clampedStart = snapBefore;
            } else if (distAfter <= magneticSnapLimit) {
              clampedStart = snapAfter;
            }
          }
        }
      }

      const movedClips = s.clips.map((c) =>
        c.id === clipId ? { ...c, timelineStartMs: clampedStart, trackId: finalTrackId } : c
      );
      const finalClips = pushHistory
        ? carveOverlappedTrackClips(movedClips, s.tracks, new Set([clipId]))
        : movedClips;

      return {
        ...(pushHistory ? pushUndoSnapshot(s) : {}),
        clips: finalClips,
      };
    }),

  moveClipsBatch: (moves) =>
    setTimeline((s) => {
      if (moves.length === 0) return s;
      const moveMap = new Map(moves.map((m) => [m.clipId, m]));
      const trackMap = new Map(s.tracks.map((t) => [t.id, t]));
      return {
        clips: s.clips.map((c) => {
          const mv = moveMap.get(c.id);
          if (!mv) return c;
          const targetTrack = trackMap.get(mv.newTrackId || c.trackId);
          if (!targetTrack || targetTrack.locked) return c;
          const validTrack =
            (c.kind === 'text' && targetTrack.type === 'text') ||
            (c.kind === 'audio' && targetTrack.type === 'audio') ||
            (isVideoTrackClipKind(c.kind) && targetTrack.type === 'video');
          return {
            ...c,
            timelineStartMs: Math.max(0, Math.round(mv.newStartMs)),
            trackId: validTrack ? targetTrack.id : c.trackId,
          };
        }),
      };
    }),

  finalizeClipDrop: (clipIds) =>
    setTimeline((s) => {
      const ids = new Set(
        clipIds && clipIds.length > 0
          ? clipIds
          : s.selectedClipIds.length > 0
            ? s.selectedClipIds
            : s.selectedClipId
              ? [s.selectedClipId]
              : []
      );
      if (ids.size === 0) return s;
      const carved = carveOverlappedTrackClips(s.clips, s.tracks, ids);
      if (carved === s.clips) return s;
      return { clips: carved };
    }),

  renameClip: (clipId, name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const s = get();
    if (!s.clips.some((c) => c.id === clipId)) return;
    set({
      ...pushUndoSnapshot(s),
      clips: s.clips.map((c) => (c.id === clipId ? { ...c, name: trimmed } : c)),
    });
    s.pushToast(`Renamed clip to "${trimmed}"`, 'info');
  },

  moveClipTrackByDelta: (clipId, delta) => {
    const s = get();
    const clip = s.clips.find((c) => c.id === clipId);
    if (!clip) return;
    const needType: TrackType =
      clip.kind === 'text' ? 'text' : clip.kind === 'audio' ? 'audio' : 'video';
    const sameTracks = s.tracks.filter((t) => t.type === needType && !t.locked);
    const curIdx = sameTracks.findIndex((t) => t.id === clip.trackId);
    if (curIdx < 0) return;
    // Note: Video/Text tracks are ordered top-to-bottom (higher Z at index 0), Audio top-to-bottom (A1..An)
    const targetIdx = curIdx + delta;
    let nextTracks = s.tracks;
    let targetTrackId: string;
    if (targetIdx < 0 && needType !== 'audio') {
      const created = createNextTrackOfType(s.tracks, needType);
      nextTracks = created.tracks;
      targetTrackId = created.track.id;
    } else if (targetIdx >= sameTracks.length && needType === 'audio') {
      const created = createNextTrackOfType(s.tracks, 'audio');
      nextTracks = created.tracks;
      targetTrackId = created.track.id;
    } else if (targetIdx >= 0 && targetIdx < sameTracks.length) {
      targetTrackId = sameTracks[targetIdx].id;
    } else {
      return;
    }
    const moved = s.clips.map((c) => (c.id === clipId ? { ...c, trackId: targetTrackId } : c));
    const carved = carveOverlappedTrackClips(moved, nextTracks, new Set([clipId]));
    setTimeline({
      ...pushUndoSnapshot(s),
      tracks: nextTracks,
      clips: carved,
    });
    const label = nextTracks.find((t) => t.id === targetTrackId)?.shortLabel || targetTrackId;
    s.pushToast(`Moved "${clip.name}" to ${label}`, 'info');
  },

  fitClipToTimeline: (clipId) => {
    const s = get();
    const clip = s.clips.find((c) => c.id === clipId);
    if (!clip) return;
    const track = s.tracks.find((t) => t.id === clip.trackId);
    if (track?.locked) return;
    const visualEnd = s.clips
      .filter((c) => c.id !== clip.id && (c.kind === 'video' || c.kind === 'image'))
      .reduce((acc, c) => Math.max(acc, c.timelineStartMs + c.durationMs), 0);
    const targetEnd = visualEnd > 500 ? visualEnd : Math.max(5000, s.getTimelineDurationMs());
    const targetDur = Math.max(500, targetEnd - clip.timelineStartMs);
    const enableLoop = clip.kind === 'video' && targetDur > Math.round((clip.sourceDurationMs - clip.sourceStartMs) / Math.max(0.1, clip.speed));
    const updated = s.clips.map((c) =>
      c.id === clipId
        ? {
            ...c,
            durationMs: targetDur,
            ...(enableLoop ? { loop: true } : {}),
            keyframes: shiftAndClampKeyframes(c, 0, targetDur),
          }
        : c
    );
    const carved = carveOverlappedTrackClips(updated, s.tracks, new Set([clipId]));
    if (!setTimeline({ ...pushUndoSnapshot(s), clips: carved })) return;
    s.pushToast(
      `Fitted "${clip.name}" to ${(targetDur / 1000).toFixed(1)}s${enableLoop ? ' (Loop enabled)' : ''}`,
      'success'
    );
  },

  resetClipAttributes: (clipId, scope) => {
    const s = get();
    const clip = s.clips.find((c) => c.id === clipId);
    if (!clip) return;
    set({
      ...pushUndoSnapshot(s),
      clips: s.clips.map((c) => {
        if (c.id !== clipId) return c;
        const next: TimelineClip = { ...c };
        if (scope === 'transform' || scope === 'all') {
          next.transform = { ...DEFAULT_TRANSFORM, opacity: 1 };
          next.keyframes = undefined;
          next.mask = undefined;
          next.animation = undefined;
          next.transitionIn = undefined;
          next.fadeInMs = 0;
          next.fadeOutMs = 0;
        }
        if (scope === 'color' || scope === 'all') {
          next.color = { ...DEFAULT_COLOR, enabled: c.kind === 'adjustment' };
          next.videoFx = {};
          next.chromaKey = undefined;
        }
        return next;
      }),
    });
    const label = scope === 'transform' ? 'Transform & Motion' : scope === 'color' ? 'Color & FX' : 'All attributes';
    s.pushToast(`Reset ${label} on "${clip.name}"`, 'info');
  },

  applyCubeLutToClip: (clipId, lutPath, lutName) => {
    const s = get();
    const clip = s.clips.find((c) => c.id === clipId);
    if (!clip || !isVideoTrackClipKind(clip.kind)) return;
    const resolvedName = lutPath
      ? lutName || lutPath.split(/[\\/]/).pop()?.replace(/\.cube$/i, '') || '3D LUT'
      : undefined;
    set({
      ...pushUndoSnapshot(s),
      selectedClipId: clipId,
      selectedClipIds: [clipId],
      clips: s.clips.map((c) =>
        c.id === clipId
          ? {
              ...c,
              color: lutPath
                ? { ...c.color, enabled: true, look: 'none', lutPath, lutName: resolvedName }
                : { ...c.color, lutPath: undefined, lutName: undefined },
            }
          : c
      ),
    });
    s.pushToast(
      lutPath ? `Applied LUT "${resolvedName}" to "${clip.name}"` : `Cleared LUT on "${clip.name}"`,
      'success'
    );
  },

  applyVideoFxToClip: (clipId, patch, clearKeys) => {
    const s = get();
    const clip = s.clips.find((c) => c.id === clipId);
    if (!clip || !isVideoTrackClipKind(clip.kind)) return;
    set({
      ...pushUndoSnapshot(s),
      selectedClipId: clipId,
      selectedClipIds: [clipId],
      clips: s.clips.map((c) =>
        c.id === clipId ? { ...c, videoFx: mergeAndPruneVideoFx(c.videoFx, patch, clearKeys) } : c
      ),
    });
    const fxKeys = Object.keys(patch).join(', ');
    s.pushToast(`Applied FX (${fxKeys}) to "${clip.name}"`, 'success');
  },

  setClipTransition: (clipId, type, durationMs = 500) => {
    const s = get();
    const clip = s.clips.find((c) => c.id === clipId);
    if (!clip) return;
    if (clip.kind !== 'video' && clip.kind !== 'image') {
      s.pushToast('Transitions apply to Video & Image clips — use Fade In/Out on Adjustment Layers or Text', 'info');
      return;
    }
    const clampedDur = Math.max(100, Math.min(2500, Math.round(durationMs)));
    set({
      ...pushUndoSnapshot(s),
      selectedClipId: clipId,
      selectedClipIds: [clipId],
      clips: s.clips.map((c) =>
        c.id === clipId
          ? {
              ...c,
              transitionIn:
                type === 'none'
                  ? undefined
                  : { type, durationMs: Math.min(clampedDur, Math.floor(c.durationMs * 0.8)) },
            }
          : c
      ),
    });
    s.pushToast(
      type === 'none'
        ? `Removed transition on "${clip.name}"`
        : `Applied "${type}" transition to "${clip.name}"`,
      'success'
    );
  },

  trimClipLeft: (clipId, newStartMs, pushHistory = false, dragStart) =>
    setTimeline((s) => {
      const clip = s.clips.find((c) => c.id === clipId);
      if (!clip) return s;
      const track = s.tracks.find((t) => t.id === clip.trackId);
      if (track?.locked) return s;
      const endMs = clip.timelineStartMs + clip.durationMs;
      const maxStart = endMs - 35;
      let minStart = 0;
      if (track?.type !== 'audio') {
        for (const sib of s.clips) {
          if (sib.id === clipId || sib.trackId !== clip.trackId) continue;
          const sibEnd = sib.timelineStartMs + sib.durationMs;
          if (sibEnd <= clip.timelineStartMs + 15) {
            minStart = Math.max(minStart, sibEnd);
          }
        }
      }
      let targetStart = Math.max(minStart, Math.min(maxStart, Math.round(newStartMs)));
      let deltaMs = targetStart - clip.timelineStartMs;
      let nextSourceStart = clip.sourceStartMs + deltaMs * clip.speed;
      if (clip.kind !== 'image' && clip.kind !== 'text' && clip.kind !== 'adjustment' && !clip.loop && nextSourceStart < 0) {
        const clampedDelta = -clip.sourceStartMs / clip.speed;
        targetStart = Math.max(minStart, Math.round(clip.timelineStartMs + clampedDelta));
        nextSourceStart = 0;
      }
      const nextDuration = Math.max(35, endMs - targetStart);
      const actualDelta = targetStart - clip.timelineStartMs;
      return {
        ...(pushHistory ? pushUndoSnapshot(s) : {}),
        clips: s.clips.map((c) =>
          c.id === clipId
            ? {
                ...c,
                timelineStartMs: targetStart,
                durationMs: nextDuration,
                sourceStartMs: Math.max(0, Math.round(nextSourceStart)),
                ...sliceRamp(c, actualDelta, c.durationMs),
                keyframes: shiftAndClampKeyframes(c, actualDelta, nextDuration),
              }
            : c
        ),
      };
    }, undefined, dragStart),

  trimClipRight: (clipId, newDurationMs, pushHistory = false, dragStart) =>
    setTimeline((s) => {
      const clip = s.clips.find((c) => c.id === clipId);
      if (!clip) return s;
      const track = s.tracks.find((t) => t.id === clip.trackId);
      if (track?.locked) return s;
      let maxMediaDur =
        clip.kind === 'image' ||
        clip.kind === 'text' ||
        clip.kind === 'adjustment' ||
        clip.kind === 'backdrop' ||
        ((clip.kind === 'video' || clip.kind === 'audio') && clip.loop)
          ? 36_000_000
          : Math.max(35, Math.round((clip.sourceDurationMs - clip.sourceStartMs) / clip.speed));
      if (track?.type !== 'audio') {
        const curEnd = clip.timelineStartMs + clip.durationMs;
        for (const sib of s.clips) {
          if (sib.id === clipId || sib.trackId !== clip.trackId) continue;
          if (sib.timelineStartMs >= curEnd - 15) {
            maxMediaDur = Math.min(maxMediaDur, Math.max(35, sib.timelineStartMs - clip.timelineStartMs));
          }
        }
      }
      const clampedDur = Math.max(35, Math.min(maxMediaDur, Math.round(newDurationMs)));
      return {
        ...(pushHistory ? pushUndoSnapshot(s) : {}),
        clips: s.clips.map((c) =>
          c.id === clipId
            ? {
                ...c,
                durationMs: clampedDur,
                ...sliceRamp(c, 0, clampedDur),
                keyframes: shiftAndClampKeyframes(c, 0, clampedDur),
              }
            : c
        ),
      };
    }, undefined, dragStart),

  updateClip: (clipId, patch, pushHistory = true) =>
    setTimeline((s) => {
      const clip = s.clips.find((c) => c.id === clipId);
      if (!clip) return s;
      if (patch.speedCurve !== undefined && patch.speedCurve !== clip.speedCurve && patch.curveWindow === undefined) patch = { ...patch, curveWindow: undefined };
      const normalizedPatch: Partial<TimelineClip> =
        patch.speed !== undefined
          ? { ...patch, speed: Math.max(0.25, Math.min(8, patch.speed)) }
          : patch;
      const baseClips = s.clips.map((c) => {
        if (c.id !== clipId) return c;
        const merged: TimelineClip = { ...c, ...normalizedPatch };
        // Disabling Seamless Loop clamps any stretched duration back to real media length (no dead frozen tail!)
        if (normalizedPatch.loop === false && (c.kind === 'video' || c.kind === 'audio') && normalizedPatch.durationMs === undefined) {
          const maxDur = Math.max(40, Math.floor((merged.sourceDurationMs - merged.sourceStartMs) / Math.max(0.1, merged.speed)));
          if (merged.durationMs > maxDur) {
            merged.durationMs = maxDur;
            merged.fadeInMs = Math.min(merged.fadeInMs, Math.floor(maxDur * 0.5));
            merged.fadeOutMs = Math.min(merged.fadeOutMs, Math.floor(maxDur * 0.5));
            if (merged.transitionIn) {
              merged.transitionIn = { ...merged.transitionIn, durationMs: Math.min(merged.transitionIn.durationMs, Math.max(40, Math.floor(maxDur * 0.8))) };
            }
            merged.keyframes = shiftAndClampKeyframes(c, 0, maxDur);
            Object.assign(merged, sliceRamp(c, 0, maxDur));
          }
        }
        return merged;
      });
      const speed = normalizedPatch.speed;
      const resize = speed !== undefined && speed !== clip.speed && normalizedPatch.durationMs === undefined &&
        (clip.kind === 'audio' || clip.kind === 'video');
      return {
        ...(pushHistory ? pushUndoSnapshot(s) : {}),
        clips: resize ? baseClips.map(c => c.id === clipId ? changeSpeed({ ...c, speed: clip.speed }, speed) : c) : baseClips,
      };
    }),

  updateClipTransform: (clipId, patch) =>
    set((s) => ({
      clips: s.clips.map((c) =>
        c.id === clipId ? { ...c, transform: { ...c.transform, ...patch } } : c
      ),
    })),

  updateClipColor: (clipId, patch) =>
    set((s) => ({
      clips: s.clips.map((c) =>
        c.id === clipId ? { ...c, color: { ...c.color, ...patch } } : c
      ),
    })),

  updateClipAudioFx: (clipId, patch) =>
    set((s) => ({
      clips: s.clips.map((c) =>
        c.id === clipId ? { ...c, audioFx: { ...(c.audioFx || DEFAULT_AUDIO_FX), ...patch } } : c
      ),
    })),

  updateClipTextStyle: (clipId, patch) =>
    set((s) => ({
      clips: s.clips.map(c => c.id === clipId ? editCaption(c, patch) : c),
    })),

  updateSelectedClips: (patch, pushHistory = true) =>
    setTimeline((s) => {
      const targetIds = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
      if (targetIds.size === 0) return s;
      const nowMs = getPlayheadMs();
      const patchedClips = s.clips.map((clip) => {
        if (!targetIds.has(clip.id)) return clip;
        let next: TimelineClip = { ...clip, ...patch };
        if (patch.speedCurve !== undefined && patch.speedCurve !== clip.speedCurve && patch.curveWindow === undefined) next.curveWindow = undefined;
        if (patch.speed !== undefined && patch.speed !== clip.speed && (clip.kind === 'video' || clip.kind === 'audio')) {
          const clampedSpeed = Math.max(0.25, Math.min(8, patch.speed));
          if (patch.durationMs === undefined) {
            next = changeSpeed({ ...next, speed: clip.speed }, clampedSpeed);
          } else {
            next.speed = clampedSpeed;
          }
        }
        // Disabling Seamless Loop clamps any over-extended duration back to real source media length
        if (patch.loop === false && (clip.kind === 'video' || clip.kind === 'audio') && patch.durationMs === undefined) {
          const maxDur = Math.max(40, Math.floor((next.sourceDurationMs - next.sourceStartMs) / Math.max(0.1, next.speed)));
          if (next.durationMs > maxDur) {
            next = {
              ...next,
              durationMs: maxDur,
              fadeInMs: Math.min(next.fadeInMs, Math.floor(maxDur * 0.5)),
              fadeOutMs: Math.min(next.fadeOutMs, Math.floor(maxDur * 0.5)),
              transitionIn: next.transitionIn
                ? { ...next.transitionIn, durationMs: Math.min(next.transitionIn.durationMs, Math.max(40, Math.floor(maxDur * 0.8))) }
                : undefined,
              ...sliceRamp(clip, 0, maxDur),
              keyframes: shiftAndClampKeyframes(clip, 0, maxDur),
            };
          }
        }
        if (patch.volume !== undefined && clip.keyframes?.volume && clip.keyframes.volume.length > 0) {
          next.keyframes = upsertKeyframePoint(next, 'volume', nowMs - clip.timelineStartMs, patch.volume);
        }
        return next;
      });

      return {
        ...(pushHistory ? pushUndoSnapshot(s) : {}),
        clips: patchedClips,
      };
    }),

  updateSelectedTransform: (patch) =>
    set((s) => {
      const targetIds = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
      if (targetIds.size === 0) return s;
      const nowMs = getPlayheadMs();
      const kfKeys: Array<'scale' | 'x' | 'y' | 'rotation' | 'opacity'> = ['scale', 'x', 'y', 'rotation', 'opacity'];
      return {
        clips: s.clips.map((c) => {
          if (!targetIds.has(c.id) || (c.kind !== 'video' && c.kind !== 'image' && c.kind !== 'text' && c.kind !== 'adjustment' && c.kind !== 'backdrop')) {
            return c;
          }
          let nextKf = c.keyframes;
          for (const key of kfKeys) {
            const v = patch[key];
            if (v !== undefined && nextKf?.[key] && nextKf[key]!.length > 0) {
              nextKf = upsertKeyframePoint({ ...c, keyframes: nextKf }, key, nowMs - c.timelineStartMs, v);
            }
          }
          const clearBoxScale =
            patch.scale !== undefined && patch.boxScaleX === undefined && patch.boxScaleY === undefined
              ? { boxScaleX: undefined, boxScaleY: undefined }
              : {};
          return {
            ...c,
            transform: { ...c.transform, ...clearBoxScale, ...patch },
            ...(nextKf !== c.keyframes ? { keyframes: nextKf } : {}),
          };
        }),
      };
    }),

  updateSelectedColor: (patch) =>
    set((s) => {
      const targetIds = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
      if (targetIds.size === 0) return s;
      return {
        clips: s.clips.map((c) =>
          targetIds.has(c.id) && (c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment' || c.kind === 'backdrop')
            ? { ...c, color: { ...c.color, ...patch } }
            : c
        ),
      };
    }),

  updateSelectedAudioFx: (patch) =>
    set((s) => {
      const targetIds = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
      if (targetIds.size === 0) return s;
      return {
        clips: s.clips.map((c) =>
          targetIds.has(c.id) && (c.kind === 'video' || c.kind === 'audio')
            ? { ...c, audioFx: { ...(c.audioFx || DEFAULT_AUDIO_FX), ...patch } }
            : c
        ),
      };
    }),

  updateSelectedVideoFx: (patch, clearKeys) =>
    set((s) => {
      const targetIds = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
      if (targetIds.size === 0) return s;
      return {
        clips: s.clips.map((c) =>
          targetIds.has(c.id) && (c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment' || c.kind === 'backdrop')
            ? { ...c, videoFx: mergeAndPruneVideoFx(c.videoFx, patch, clearKeys) }
            : c
        ),
      };
    }),

  setSmartMaskPickMode: (active) =>
    set((s) => ({
      smartMaskPickMode: active,
      ...(active ? {} : { smartMaskPreviewDataUrl: null }),
    })),
  setSmartMaskPoints: (pts) => set({ smartMaskPoints: pts }),
  addSmartMaskPoint: (pt) => set((s) => ({ smartMaskPoints: [...s.smartMaskPoints, pt], smartMaskPreviewDataUrl: null })),
  clearSmartMaskPoints: () => set({ smartMaskPoints: [], smartMaskPreviewDataUrl: null }),
  setSmartMaskPreviewDataUrl: (url) => set({ smartMaskPreviewDataUrl: url }),

  updateSelectedMask: (patch) =>
    set((s) => {
      const targetIds = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
      if (targetIds.size === 0) return s;
      const nowMs = getPlayheadMs();
      return {
        clips: s.clips.map((c) => {
          if (!targetIds.has(c.id) || !(c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment' || c.kind === 'backdrop')) {
            return c;
          }
          const nextMask: ClipMask = { ...DEFAULT_MASK, ...(c.mask || {}), ...patch };
          let nextKf = c.keyframes;
          if (nextKf) {
            const localMs = Math.max(0, Math.min(c.durationMs, Math.round(nowMs - c.timelineStartMs)));
            const maskMap: Array<[keyof ClipMask, KeyframeProperty]> = [
              ['x', 'maskX'],
              ['y', 'maskY'],
              ['width', 'maskWidth'],
              ['height', 'maskHeight'],
              ['rotation', 'maskRotation'],
            ];
            for (const [mKey, kfKey] of maskMap) {
              if (patch[mKey] !== undefined && nextKf[kfKey] && nextKf[kfKey]!.length > 0) {
                nextKf = upsertKeyframePoint({ ...c, keyframes: nextKf }, kfKey, localMs, Number(patch[mKey]));
              }
            }
          }
          return { ...c, mask: nextMask, keyframes: nextKf };
        }),
      };
    }),

  updateSelectedChromaKey: (patch) =>
    set((s) => {
      const targetIds = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
      if (targetIds.size === 0) return s;
      return {
        clips: s.clips.map((c) =>
          targetIds.has(c.id) && (c.kind === 'video' || c.kind === 'image')
            ? { ...c, chromaKey: { ...DEFAULT_CHROMA_KEY, ...(c.chromaKey || {}), ...patch } }
            : c
        ),
      };
    }),

  updateSelectedAnimation: (patch) =>
    set((s) => {
      const targetIds = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
      if (targetIds.size === 0) return s;
      return {
        clips: s.clips.map((c) =>
          targetIds.has(c.id) && c.kind !== 'audio'
            ? { ...c, animation: { ...(c.animation || {}), ...patch } }
            : c
        ),
      };
    }),

  updateSelectedTextStyle: (patch) =>
    set((s) => {
      const targetIds = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
      if (targetIds.size === 0) return s;
      const isMulti = targetIds.size > 1;
      const safePatch = isMulti ? { ...patch, text: undefined, words: undefined } : patch;
      if (isMulti) {
        delete safePatch.text;
        delete safePatch.words;
      }
      return {
        clips: s.clips.map((c) =>
          targetIds.has(c.id) && c.kind === 'text' && c.textStyle ? editCaption(c, safePatch) : c
        ),
      };
    }),

  splitClipAtTime: (clipId, timeMs) => {
    const s = get();
    const c = s.clips.find((cl) => cl.id === clipId);
    if (!c) return;
    const track = s.tracks.find((tr) => tr.id === c.trackId);
    if (track?.locked) return;
    const t = Math.round(timeMs);
    if (t <= c.timelineStartMs + 35 || t >= c.timelineStartMs + c.durationMs - 35) return;

    const leftDur = t - c.timelineStartMs;
    const rightDur = c.durationMs - leftDur;
    const rightId = makeId('clip');
    const splitKfs = splitKeyframesAt(c, leftDur);
    const leftClip: TimelineClip = {
      ...c,
      durationMs: leftDur,
      ...sliceRamp(c, 0, leftDur), keyframes: splitKfs.left,
    };
    const rightClip: TimelineClip = {
      ...structuredClone(c),
      id: rightId,
      timelineStartMs: t,
      durationMs: rightDur,
      sourceStartMs:
        c.kind === 'image' || c.kind === 'text' || c.kind === 'adjustment' || c.kind === 'backdrop'
          ? 0
          : Math.round(c.sourceStartMs + leftDur * c.speed),
      ...sliceRamp(c, leftDur, c.durationMs), keyframes: splitKfs.right,
      transitionIn: undefined,
    };

    setTimeline({
      ...pushUndoSnapshot(s),
      clips: s.clips.flatMap((cl) => (cl.id === clipId ? [leftClip, rightClip] : [cl])),
      selectedClipId: rightId,
      selectedClipIds: [rightId],
    }, new Map([[clipId, [leftClip, rightClip]]]));
  },

  splitAtPlayhead: () => {
    const s = get();
    const t = getPlayheadMs();
    const selSet = new Set(s.selectedClipIds);
    const candidates =
      selSet.size > 0
        ? s.clips.filter((c) => selSet.has(c.id) && !s.tracks.find((tr) => tr.id === c.trackId)?.locked)
        : s.clips.filter((c) => !s.tracks.find((tr) => tr.id === c.trackId)?.locked);

    const splittable = candidates.filter(
      (c) => t > c.timelineStartMs + 35 && t < c.timelineStartMs + c.durationMs - 35
    );
    if (splittable.length === 0) {
      s.pushToast('Position playhead inside a clip to split (C) or use Blade (B)', 'info');
      return;
    }

    const nextClips: TimelineClip[] = [];
    const newRightIds: string[] = [];
    const pieces: Pieces = new Map();

    for (const c of s.clips) {
      if (!splittable.some((sp) => sp.id === c.id)) {
        nextClips.push(c);
        continue;
      }
      const leftDur = t - c.timelineStartMs;
      const rightDur = c.durationMs - leftDur;
      const rightId = makeId('clip');
      newRightIds.push(rightId);
      const splitKfs = splitKeyframesAt(c, leftDur);
      nextClips.push(
        { ...c, durationMs: leftDur, ...sliceRamp(c, 0, leftDur), keyframes: splitKfs.left },
        {
          ...structuredClone(c),
          id: rightId,
          timelineStartMs: t,
          durationMs: rightDur,
          sourceStartMs:
            c.kind === 'image' || c.kind === 'text' || c.kind === 'adjustment' || c.kind === 'backdrop'
              ? 0
              : Math.round(c.sourceStartMs + leftDur * c.speed),
          ...sliceRamp(c, leftDur, c.durationMs), keyframes: splitKfs.right,
          transitionIn: undefined,
        }
      );
      pieces.set(c.id, nextClips.slice(-2));
    }

    if (!setTimeline({
      ...pushUndoSnapshot(s),
      clips: nextClips,
      selectedClipIds: newRightIds.length > 0 ? newRightIds : s.selectedClipIds,
      selectedClipId: newRightIds[newRightIds.length - 1] ?? s.selectedClipId,
    }, pieces)) return;
    s.pushToast(`Split ${splittable.length} clip${splittable.length > 1 ? 's' : ''}`, 'success');
  },

  rippleTrimStartToPlayhead: () => {
    const s = get();
    const t = getPlayheadMs();
    const selSet = new Set(s.selectedClipIds);
    const lockedIds = new Set(s.tracks.filter((tr) => tr.locked).map((tr) => tr.id));
    const pool =
      selSet.size > 0
        ? s.clips.filter((c) => selSet.has(c.id) && !lockedIds.has(c.trackId))
        : s.clips.filter((c) => !lockedIds.has(c.trackId));
    const targets = pool.filter(
      (c) => t > c.timelineStartMs + 35 && t < c.timelineStartMs + c.durationMs - 35
    );
    if (targets.length === 0) {
      s.pushToast('Place playhead inside a clip to Ripple Trim Start (Q)', 'info');
      return;
    }

    const shiftsByTrack = new Map<string, Array<{ pivotMs: number; shiftMs: number }>>();
    const targetIds = new Set(targets.map((c) => c.id));
    for (const c of targets) {
      const removed = t - c.timelineStartMs;
      const arr = shiftsByTrack.get(c.trackId) || [];
      arr.push({ pivotMs: c.timelineStartMs, shiftMs: removed });
      shiftsByTrack.set(c.trackId, arr);
    }

    const nextClips = s.clips.map((c) => {
      if (targetIds.has(c.id)) {
        const removed = t - c.timelineStartMs;
        const nextDur = Math.max(35, c.durationMs - removed);
        return {
          ...c,
          durationMs: nextDur,
          sourceStartMs:
            c.kind === 'image' || c.kind === 'text' || c.kind === 'adjustment' || c.kind === 'backdrop'
              ? 0
              : Math.round(c.sourceStartMs + removed * c.speed),
          ...sliceRamp(c, removed, c.durationMs),
          keyframes: shiftAndClampKeyframes(c, removed, nextDur),
        };
      }
      const list = shiftsByTrack.get(c.trackId);
      if (list) {
        let totalShift = 0;
        for (const sh of list) {
          if (c.timelineStartMs > sh.pivotMs) totalShift += sh.shiftMs;
        }
        if (totalShift > 0) {
          return { ...c, timelineStartMs: Math.max(0, c.timelineStartMs - totalShift) };
        }
      }
      return c;
    });

    const newPlayhead = Math.min(...targets.map((c) => c.timelineStartMs));
    setPlayheadClock(newPlayhead);
    if (!setTimeline({
      ...pushUndoSnapshot(s),
      clips: nextClips,
      playheadMs: newPlayhead,
    })) return;
    s.pushToast(`Ripple trimmed start (${targets.length} clip${targets.length > 1 ? 's' : ''})`, 'success');
  },

  rippleTrimEndToPlayhead: () => {
    const s = get();
    const t = getPlayheadMs();
    const selSet = new Set(s.selectedClipIds);
    const lockedIds = new Set(s.tracks.filter((tr) => tr.locked).map((tr) => tr.id));
    const pool =
      selSet.size > 0
        ? s.clips.filter((c) => selSet.has(c.id) && !lockedIds.has(c.trackId))
        : s.clips.filter((c) => !lockedIds.has(c.trackId));
    const targets = pool.filter(
      (c) => t > c.timelineStartMs + 35 && t < c.timelineStartMs + c.durationMs - 35
    );
    if (targets.length === 0) {
      s.pushToast('Place playhead inside a clip to Ripple Trim End (W)', 'info');
      return;
    }

    const shiftsByTrack = new Map<string, { origEndMs: number; shiftMs: number }>();
    const targetIds = new Set(targets.map((c) => c.id));
    for (const c of targets) {
      const origEnd = c.timelineStartMs + c.durationMs;
      shiftsByTrack.set(c.trackId, { origEndMs: origEnd, shiftMs: origEnd - t });
    }

    const nextClips = s.clips.map((c) => {
      if (targetIds.has(c.id)) {
        const nextDur = Math.max(35, t - c.timelineStartMs);
        return {
          ...c,
          durationMs: nextDur,
          ...sliceRamp(c, 0, nextDur),
          keyframes: shiftAndClampKeyframes(c, 0, nextDur),
        };
      }
      const sh = shiftsByTrack.get(c.trackId);
      if (sh && c.timelineStartMs >= sh.origEndMs - 10) {
        return { ...c, timelineStartMs: Math.max(0, c.timelineStartMs - sh.shiftMs) };
      }
      return c;
    });

    if (!setTimeline({
      ...pushUndoSnapshot(s),
      clips: nextClips,
    })) return;
    s.pushToast(`Ripple trimmed end (${targets.length} clip${targets.length > 1 ? 's' : ''})`, 'success');
  },

  extractAudioFromClips: (clipIds) => {
    const s = get();
    const ids = clipIds && clipIds.length > 0 ? clipIds : s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : [];
    if (ids.length === 0) {
      s.pushToast('Select a video clip to extract its audio', 'info');
      return 0;
    }
    const assetMap = new Map(s.assets.map((a) => [a.id, a]));
    const videoTargets = s.clips.filter((c) => {
      if (!ids.includes(c.id) || c.kind !== 'video' || !c.assetId) return false;
      const asset = assetMap.get(c.assetId);
      return Boolean(asset?.hasAudio && !c.audioDetached && !s.tracks.find(t => t.id === c.trackId)?.locked);
    });

    if (videoTargets.length === 0) {
      s.pushToast('Select an unlocked video with attached audio to extract', 'info');
      return 0;
    }

    let nextTracks = [...s.tracks];
    const audioClipsCreated: TimelineClip[] = [];
    const workingClips = [...s.clips];

    const findFreeAudioTrack = (startMs: number, durMs: number): string => {
      const endMs = startMs + durMs;
      const audioTracks = nextTracks.filter((tr) => tr.type === 'audio' && !tr.locked);
      for (const tr of audioTracks) {
        const overlaps = workingClips
          .concat(audioClipsCreated)
          .some(
            (c) =>
              c.trackId === tr.id &&
              c.timelineStartMs < endMs - 10 &&
              c.timelineStartMs + c.durationMs > startMs + 10
          );
        if (!overlaps) return tr.id;
      }
      // All existing audio tracks overlap this time range — cleanly append a new Dialogue Audio track!
      const created = createNextTrackOfType(nextTracks, 'audio', 'dialogue');
      nextTracks = created.tracks;
      return created.track.id;
    };

    const detachedIds = new Set<string>();
    for (const vClip of videoTargets) {
      const targetTrackId = findFreeAudioTrack(vClip.timelineStartMs, vClip.durationMs);
      const extracted: TimelineClip = {
        id: makeId('aud'),
        trackId: targetTrackId,
        assetId: vClip.assetId,
        kind: 'audio',
        name: `${vClip.name} (Audio)`,
        timelineStartMs: vClip.timelineStartMs,
        durationMs: vClip.durationMs,
        sourceStartMs: vClip.sourceStartMs,
        sourceDurationMs: vClip.sourceDurationMs,
        speed: vClip.speed,
        pitchLock: vClip.pitchLock,
        speedCurve: vClip.speedCurve,
        speedCurvePoints: structuredClone(vClip.speedCurvePoints),
        curveWindow: structuredClone(vClip.curveWindow),
        keyframes: vClip.keyframes?.volume ? { volume: structuredClone(vClip.keyframes.volume) } : undefined,
        loop: vClip.loop,
        volume: vClip.volume,
        disabled: vClip.disabled,
        muted: vClip.muted,
        fadeInMs: vClip.fadeInMs,
        fadeOutMs: vClip.fadeOutMs,
        voiceEnhance: vClip.voiceEnhance,
        audioFx: structuredClone(vClip.audioFx || DEFAULT_AUDIO_FX),
        transform: { ...DEFAULT_TRANSFORM },
        color: { ...DEFAULT_COLOR },
      };
      audioClipsCreated.push(extracted);
      detachedIds.add(vClip.id);
    }

    const updatedClips = [
      ...s.clips.map((c) =>
        detachedIds.has(c.id) ? { ...c, muted: true, audioDetached: true } : c
      ),
      ...audioClipsCreated,
    ];
    const newIds = audioClipsCreated.map((c) => c.id);

    set({
      ...pushUndoSnapshot(s),
      tracks: nextTracks,
      clips: updatedClips,
      selectedClipIds: newIds,
      selectedClipId: newIds[newIds.length - 1] ?? null,
      inspectorTab: 'audio',
    });
    s.pushToast(
      `Extracted audio from ${audioClipsCreated.length} clip${audioClipsCreated.length > 1 ? 's' : ''} onto audio track`,
      'success'
    );
    return audioClipsCreated.length;
  },

  detectBeatsOnClip: async (clipId, sensitivity = 0.55) => {
    const s = get();
    if (!window.shutdacut) {
      s.pushToast('Beat Detection runs inside the ShutDaCut desktop app', 'info');
      return 0;
    }
    const assetMap = new Map(s.assets.map((a) => [a.id, a]));
    const targetClip =
      clipId ? s.clips.find((c) => c.id === clipId) :
      (s.selectedClipId ? s.clips.find((c) => c.id === s.selectedClipId) : null) ||
      s.clips.find((c) => c.kind === 'audio' && c.assetId) ||
      s.clips.find((c) => c.kind === 'video' && c.assetId && assetMap.get(c.assetId)?.hasAudio) ||
      null;

    if (!targetClip || !targetClip.assetId) {
      s.pushToast('Select an audio or video clip with sound to detect beats', 'info');
      return 0;
    }
    const asset = assetMap.get(targetClip.assetId);
    if (!asset || (targetClip.kind !== 'audio' && !(targetClip.kind === 'video' && asset.hasAudio))) {
      s.pushToast('Selected clip has no audio stream for beat detection', 'info');
      return 0;
    }

    const res = await window.shutdacut.detectBeats({
      filePath: asset.filePath,
      startSec: targetClip.sourceStartMs / 1000,
      durationSec: (targetClip.durationMs * targetClip.speed) / 1000,
      sensitivity,
    });

    if (!res.ok) {
      s.pushToast(res.error || 'Beat detection failed', 'error');
      return 0;
    }
    if (res.beatTimesMs.length === 0) {
      s.pushToast('No strong musical beats detected in this clip', 'info');
      return 0;
    }

    const cur = get();
    if (!cur.clips.includes(targetClip) || !cur.assets.some(a => a.id === asset.id && a.filePath === asset.filePath)) {
      cur.pushToast('Clip changed during beat detection. Please retry.', 'info');
      return 0;
    }
    const keptMarkers = cur.markers.filter(m => m.beatSourceId
      ? m.beatSourceId !== targetClip.id : !m.id.startsWith('beat-'));
    const newBeatMarkers = res.beatTimesMs
      .filter(ms => ms >= 0 && ms < targetClip.durationMs * targetClip.speed)
      .map((ms, idx) => ({
        id: makeId('beat'),
        beatSourceId: targetClip.id,
        timeMs: Math.round(targetClip.timelineStartMs + timelineOffsetMs(targetClip, ms)),
        label: '\u2669' + (idx + 1),
        color: '#22C55E',
      }));
    if (!newBeatMarkers.length) return 0;

    set({
      ...pushUndoSnapshot(cur),
      markers: [...keptMarkers, ...newBeatMarkers].sort((a, b) => a.timeMs - b.timeMs),
    });

    const bpmStr = res.bpm > 0 ? ` (~${Math.round(res.bpm * targetClip.speed)} BPM)` : '';
    s.pushToast(`Detected ${newBeatMarkers.length} beat markers${bpmStr} — clips & Blade snap to every beat!`, 'success');
    return newBeatMarkers.length;
  },

  syncSelectedClipsByAudio: async () => {
    const s = get();
    if (!window.shutdacut) {
      s.pushToast('Audio Waveform Sync runs inside the ShutDaCut desktop app', 'info');
      return false;
    }
    const selIds = s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : [];
    const assetMap = new Map(s.assets.map((a) => [a.id, a]));
    const audioCandidates = s.clips.filter((c) => {
      if (!selIds.includes(c.id) || !c.assetId) return false;
      const a = assetMap.get(c.assetId);
      if (!a) return false;
      return c.kind === 'audio' || (c.kind === 'video' && a.hasAudio);
    });

    if (audioCandidates.length < 2) {
      s.pushToast('Select 2+ video/audio clips with sound (Ctrl+Click) to sync by audio', 'info');
      return false;
    }

    if (audioCandidates.some(c => c.speedCurve && c.speedCurve !== 'none')) {
      s.pushToast('Audio sync requires constant playback speed. Remove speed ramps first.', 'info');
      return false;
    }
    if (audioCandidates.some(c => s.tracks.find(t => t.id === c.trackId)?.locked)) {
      s.pushToast('Unlock the selected tracks before syncing audio', 'info');
      return false;
    }
    // Respect selection order within each reference category.
    audioCandidates.sort((a, b) => selIds.indexOf(a.id) - selIds.indexOf(b.id));
    const refClip =
      audioCandidates.find((c) => c.kind === 'audio') ||
      audioCandidates.find((c) => c.trackId === 'track-v1') ||
      audioCandidates[0];
    const refAsset = assetMap.get(refClip.assetId!)!;
    const targets = audioCandidates.filter((c) => c.id !== refClip.id);

    s.pushToast(`Analyzing audio waveforms across ${audioCandidates.length} clips…`, 'info');

    const results = await Promise.all(
      targets.map(async (tgt) => {
        const tgtAsset = assetMap.get(tgt.assetId!)!;
        const res = await window.shutdacut!.syncAudioClips({
          reference: {
            filePath: refAsset.filePath,
            sourceStartMs: refClip.sourceStartMs,
            durationMs: refClip.durationMs * refClip.speed,
            speed: refClip.speed,
            pitchLock: refClip.pitchLock,
          },
          target: {
            filePath: tgtAsset.filePath,
            sourceStartMs: tgt.sourceStartMs,
            durationMs: tgt.durationMs * tgt.speed,
            speed: tgt.speed,
            pitchLock: tgt.pitchLock,
          },
        }).catch((error): AudioSyncResult => ({
          ok: false, offsetMs: 0, confidence: 0, error: String(error),
        }));
        return { tgt, res };
      })
    );

    const failed = results.find(({ res }) => !res.ok || !Number.isFinite(res.offsetMs) ||
      !Number.isFinite(res.confidence) || res.confidence < 0.45);
    if (failed) {
      s.pushToast(`Audio sync failed: ${failed.res.error || 'Could not match waveforms'}`, 'error');
      return false;
    }

    // Compute exact aligned start times; if any lands < 0, shift the entire synced group right so 0 frames are lost!
    const desired = new Map<string, number>();
    desired.set(refClip.id, refClip.timelineStartMs);
    for (const { tgt, res } of results) {
      desired.set(tgt.id, refClip.timelineStartMs + res.offsetMs);
    }
    const latest = get();
    if (latest.clips !== s.clips || audioCandidates.some(c =>
      !latest.assets.some(a => a.id === c.assetId && a.filePath === assetMap.get(c.assetId!)!.filePath) ||
      latest.tracks.find(t => t.id === c.trackId)?.locked)) {
      latest.pushToast('Clips or tracks changed during analysis. Please sync again.', 'info');
      return false;
    }
    try {
      const plan = planSyncPlacement(latest, desired);
      if (plan.clips.some((c, i) => c !== latest.clips[i])) {
        set({ ...pushUndoSnapshot(latest), ...plan });
      }
    } catch (error) {
      latest.pushToast(error instanceof Error ? error.message : String(error), 'info');
      return false;
    }

    const weakest = Math.round(Math.min(...results.map(r => r.res.confidence)) * 100);
    const offset = results[0].res.offsetMs;
    const details = results.length === 1
      ? (offset >= 0 ? '+' : '') + (offset / 1000).toFixed(3) + 's, ' + weakest + '% match'
      : 'lowest match ' + weakest + '%';
    get().pushToast(`Synced ${audioCandidates.length} clips to "${refClip.name}" (${details})`, 'success');
    return true;
  },

  swapClipAsset: (clipId, newAsset, aiEnhancedTag) => {
    const s = get();
    const target = s.clips.find((c) => c.id === clipId);
    if (!target) return;
    const hasAsset = s.assets.some((a) => a.filePath === newAsset.filePath);
    const nextAssets = hasAsset ? s.assets : [newAsset, ...s.assets];
    set({
      ...pushUndoSnapshot(s),
      assets: nextAssets,
      clips: s.clips.map((c) =>
        c.id === clipId
          ? {
              ...c,
              originalAssetId: c.originalAssetId || c.assetId || undefined,
              assetId: newAsset.id,
              sourceDurationMs: newAsset.durationMs,
              aiEnhancedTag,
            }
          : c
      ),
      beforeAfterEnabled: true,
    });
    s.pushToast(`Applied ${aiEnhancedTag} (${newAsset.width}×${newAsset.height}) — Compare Wipe enabled`, 'success');
  },

  placeEnhancedClipOnCompareTrack: (sourceClipId, newAsset, aiEnhancedTag) => {
    const s = get();
    const src = s.clips.find((c) => c.id === sourceClipId);
    if (!src) return;

    const hasAsset = s.assets.some((a) => a.filePath === newAsset.filePath);
    const nextAssets = hasAsset ? s.assets : [newAsset, ...s.assets];

    // Find a free video track above src (prefer V2; create V3+ if V2 overlaps at this time)
    let nextTracks = [...s.tracks];
    const srcEnd = src.timelineStartMs + src.durationMs;
    const candidateVideoTracks = nextTracks.filter(
      (t) => t.type === 'video' && t.id !== src.trackId && !t.locked
    );
    let targetTrackId: string | null = null;
    for (const tr of candidateVideoTracks) {
      const overlaps = s.clips.some(
        (c) =>
          c.trackId === tr.id &&
          c.timelineStartMs < srcEnd - 10 &&
          c.timelineStartMs + c.durationMs > src.timelineStartMs + 10
      );
      if (!overlaps) {
        targetTrackId = tr.id;
        break;
      }
    }
    if (!targetTrackId) {
      const vCount = nextTracks.filter((t) => t.type === 'video').length + 1;
      const freshTrack: Track = {
        id: makeId('track-v'),
        name: `Compare V${vCount}`,
        shortLabel: `V${vCount}`,
        type: 'video',
        muted: false,
        hidden: false,
        locked: false,
      };
      nextTracks = [freshTrack, ...nextTracks];
      targetTrackId = freshTrack.id;
    }

    const compareClip: TimelineClip = {
      ...structuredClone(src),
      id: makeId('ai'),
      trackId: targetTrackId,
      assetId: newAsset.id,
      originalAssetId: src.originalAssetId || src.assetId || undefined,
      aiEnhancedTag,
      name: `${src.name} (${aiEnhancedTag})`,
      sourceDurationMs: newAsset.durationMs,
      muted: true, // Avoid double audio with V1 original underneath
    };

    set({
      ...pushUndoSnapshot(s),
      assets: nextAssets,
      tracks: nextTracks,
      clips: [...s.clips, compareClip],
      selectedClipId: compareClip.id,
      selectedClipIds: [compareClip.id],
      beforeAfterEnabled: true,
    });
    s.pushToast(
      `Placed ${aiEnhancedTag} (${newAsset.width}×${newAsset.height}) on Compare track — drag wipe to compare`,
      'success'
    );
  },

  revertClipToOriginalAsset: (clipId) => {
    const s = get();
    const target = s.clips.find((c) => c.id === clipId);
    if (!target || !target.originalAssetId) return;
    const orig = s.assets.find((a) => a.id === target.originalAssetId);
    if (!orig) {
      s.pushToast('Original source asset is no longer in Media Pool', 'info');
      return;
    }
    set({
      ...pushUndoSnapshot(s),
      clips: s.clips.map((c) =>
        c.id === clipId
          ? {
              ...c,
              assetId: orig.id,
              sourceDurationMs: orig.durationMs,
              originalAssetId: undefined,
              aiEnhancedTag: undefined,
            }
          : c
      ),
    });
    s.pushToast(`Reverted "${target.name}" to original source`, 'info');
  },

  insertFreezeFrameAsset: (clipId, freezeAsset, freezeDurationMs = 2000) => {
    const s = get();
    const clip = s.clips.find((c) => c.id === clipId);
    if (!clip) return;
    const t = Math.max(clip.timelineStartMs, Math.min(clip.timelineStartMs + clip.durationMs, getPlayheadMs()));
    const freezeDur = Math.max(400, Math.round(freezeDurationMs));

    const freezeClip: TimelineClip = {
      id: makeId('frz'),
      trackId: clip.trackId,
      assetId: freezeAsset.id,
      kind: 'image',
      name: `${clip.name} (Freeze)`,
      timelineStartMs: t,
      durationMs: freezeDur,
      sourceStartMs: 0,
      sourceDurationMs: freezeDur,
      speed: 1,
      volume: 1,
      muted: true,
      fadeInMs: 0,
      fadeOutMs: 0,
      voiceEnhance: false,
      audioFx: { ...DEFAULT_AUDIO_FX },
      transform: structuredClone(clip.transform),
      color: structuredClone(clip.color),
    };

    const nextClips: TimelineClip[] = [];
    const insideClip = t > clip.timelineStartMs + 100 && t < clip.timelineStartMs + clip.durationMs - 100;

    for (const c of s.clips) {
      if (c.id === clip.id) {
        if (insideClip) {
          const leftDur = t - c.timelineStartMs;
          const rightDur = c.durationMs - leftDur;
          const splitKfs = splitKeyframesAt(c, leftDur);
          nextClips.push(
            { ...c, durationMs: leftDur, ...sliceRamp(c, 0, leftDur), keyframes: splitKfs.left },
            freezeClip,
            {
              ...structuredClone(c),
              id: makeId('clip'),
              timelineStartMs: t + freezeDur,
              durationMs: rightDur,
              sourceStartMs:
                c.kind === 'image' || c.kind === 'text' || c.kind === 'adjustment' || c.kind === 'backdrop'
                  ? 0
                  : Math.round(c.sourceStartMs + leftDur * c.speed),
              ...sliceRamp(c, leftDur, c.durationMs), keyframes: splitKfs.right,
              transitionIn: undefined,
            }
          );
        } else {
          // Insert freeze right after the clip if playhead is near an edge
          const insertAt = c.timelineStartMs + c.durationMs;
          freezeClip.timelineStartMs = insertAt;
          nextClips.push(c, freezeClip);
        }
      } else if (c.trackId === clip.trackId && c.timelineStartMs >= t - 10) {
        nextClips.push({ ...c, timelineStartMs: c.timelineStartMs + freezeDur });
      } else {
        nextClips.push(c);
      }
    }

    set({
      ...pushUndoSnapshot(s),
      assets: [freezeAsset, ...s.assets],
      clips: nextClips,
      selectedClipId: freezeClip.id,
      selectedClipIds: [freezeClip.id],
    });
    s.pushToast(`Inserted ${(freezeDur / 1000).toFixed(1)}s freeze frame`, 'success');
  },

  toggleSelectedClipsDisabled: () => {
    const s = get();
    const ids = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
    if (ids.size === 0) return;
    const selected = s.clips.filter((c) => ids.has(c.id));
    if (selected.length === 0) return;
    const shouldDisable = selected.some((c) => !c.disabled);
    set({
      ...pushUndoSnapshot(s),
      clips: s.clips.map((c) => (ids.has(c.id) ? { ...c, disabled: shouldDisable } : c)),
    });
    s.pushToast(
      `${shouldDisable ? 'Disabled' : 'Enabled'} ${selected.length} clip${selected.length > 1 ? 's' : ''}`,
      'info'
    );
  },

  setClipReviewFlag: (clipIds, flag, note) => {
    const s = get();
    const ids = new Set(clipIds);
    if (ids.size === 0) return;
    const trimmedNote = note !== undefined ? note.trim() : undefined;
    set({
      ...pushUndoSnapshot(s),
      clips: s.clips.map((c) => {
        if (!ids.has(c.id)) return c;
        if (!flag) {
          const next = { ...c };
          delete next.reviewFlag;
          delete next.reviewNote;
          return next;
        }
        return {
          ...c,
          reviewFlag: flag,
          ...(trimmedNote !== undefined ? { reviewNote: trimmedNote || undefined } : {}),
        };
      }),
    });
    const labels: Record<ReviewFlagType, string> = {
      remove: 'Remove',
      replace: 'Replace',
      ai_edit: 'AI Edit',
      review: 'Note / Fix',
      keep: 'Keep (Hero)',
    };
    s.pushToast(
      flag
        ? `Flagged ${ids.size} clip${ids.size > 1 ? 's' : ''}: ${labels[flag]}`
        : `Cleared flag on ${ids.size} clip${ids.size > 1 ? 's' : ''}`,
      'info'
    );
  },

  setAssetReviewFlag: (assetId, flag, note) => {
    const s = get();
    const asset = s.assets.find((a) => a.id === assetId);
    if (!asset) return;
    const trimmedNote = note !== undefined ? note.trim() : undefined;
    set({
      ...pushUndoSnapshot(s),
      assets: s.assets.map((a) => {
        if (a.id !== assetId) return a;
        if (!flag) {
          const next = { ...a };
          delete next.reviewFlag;
          delete next.reviewNote;
          return next;
        }
        return {
          ...a,
          reviewFlag: flag,
          ...(trimmedNote !== undefined ? { reviewNote: trimmedNote || undefined } : {}),
        };
      }),
    });
    s.pushToast(flag ? `Flagged "${asset.name}" (${flag})` : `Cleared flag on "${asset.name}"`, 'info');
  },

  clearAllReviewFlags: () => {
    const s = get();
    const hasAny = s.clips.some((c) => c.reviewFlag || c.reviewNote) || s.assets.some((a) => a.reviewFlag || a.reviewNote);
    if (!hasAny) return;
    set({
      ...pushUndoSnapshot(s),
      clips: s.clips.map((c) => {
        if (!c.reviewFlag && !c.reviewNote) return c;
        const next = { ...c };
        delete next.reviewFlag;
        delete next.reviewNote;
        return next;
      }),
      assets: s.assets.map((a) => {
        if (!a.reviewFlag && !a.reviewNote) return a;
        const next = { ...a };
        delete next.reviewFlag;
        delete next.reviewNote;
        return next;
      }),
    });
    s.pushToast('Cleared all AI review flags', 'info');
  },

  copySelectedClips: () => {
    const s = get();
    const ids = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
    const picked = s.clips.filter(c => ids.has(c.id) || (c.captionSourceId && ids.has(c.captionSourceId)));
    if (picked.length === 0) return;
    set({ clipboardClips: structuredClone(picked), clipboardWords: s.transcriptWords.filter(w => ids.has(w.clipId)) });
    s.pushToast(`Copied ${picked.length} clip${picked.length > 1 ? 's' : ''}`, 'info');
  },

  cutSelectedClips: () => {
    const s = get();
    if (!s.selectedClipIds.length && !s.selectedClipId) return;
    s.copySelectedClips();
    get().deleteSelectedClips();
  },

  pasteClipsAtPlayhead: () => {
    const s = get();
    if (s.clipboardClips.length === 0) {
      s.pushToast('Clipboard is empty — copy a clip first (Ctrl+C)', 'info');
      return;
    }
    const validAssetIds = new Set(s.assets.map((a) => a.id));
    const pasteable = s.clipboardClips.filter((c) => !c.assetId || validAssetIds.has(c.assetId));
    if (pasteable.length === 0) {
      s.pushToast('Copied media is no longer in this project', 'info');
      return;
    }
    const baseStart = Math.min(...pasteable.map((c) => c.timelineStartMs));
    const pasteAt = getPlayheadMs();
    let nextTracks = s.tracks;
    const workingClips = [...s.clips];
    const pasted: TimelineClip[] = [];

    const pastedGroupMap = new Map<string, string>();
    for (const src of pasteable) {
      const targetStart = Math.max(0, Math.round(pasteAt + (src.timelineStartMs - baseStart)));
      const needType: TrackType =
        src.kind === 'text' ? 'text' : src.kind === 'audio' ? 'audio' : 'video';
      const existingTrack = nextTracks.find((t) => t.id === src.trackId && !t.locked)
        ?? nextTracks.find((t) => t.type === needType && !t.locked);
      let chosenTrackId: string;
      if (existingTrack) {
        chosenTrackId = existingTrack.id;
      } else {
        const created = createNextTrackOfType(nextTracks, needType);
        nextTracks = created.tracks;
        chosenTrackId = created.track.id;
      }

      // Avoid burying pasted clip on top of an existing clip on the same track
      if (hasOverlapOnTrack(workingClips, chosenTrackId, targetStart, src.durationMs)) {
        const sameTypeCandidates = nextTracks.filter((t) => t.type === needType && !t.locked);
        const freeTrack = sameTypeCandidates.find(
          (t) => !hasOverlapOnTrack(workingClips, t.id, targetStart, src.durationMs)
        );
        if (freeTrack) {
          chosenTrackId = freeTrack.id;
        } else {
          const created = createNextTrackOfType(nextTracks, needType);
          nextTracks = created.tracks;
          chosenTrackId = created.track.id;
        }
      }

      let remappedGroupId: string | undefined;
      if (src.groupId) {
        remappedGroupId = pastedGroupMap.get(src.groupId);
        if (!remappedGroupId) {
          remappedGroupId = makeId('grp');
          pastedGroupMap.set(src.groupId, remappedGroupId);
        }
      }

      const clone: TimelineClip = {
        ...structuredClone(src),
        id: makeId('clip'),
        trackId: chosenTrackId,
        timelineStartMs: targetStart,
        groupId: remappedGroupId,
      };
      workingClips.push(clone);
      pasted.push(clone);
    }

    const pastedIds = pasted.map((c) => c.id);
    const addedWords = bindCopiedCaptions(pasteable, pasted, s.clipboardWords, makeId);
    set({
      ...pushUndoSnapshot(s),
      tracks: nextTracks,
      clips: workingClips,
      transcriptWords: [...s.transcriptWords, ...addedWords].sort((a,b) => a.startMs - b.startMs),
      selectedClipIds: pastedIds,
      selectedClipId: pastedIds[pastedIds.length - 1] ?? null,
    });
    s.pushToast(`Pasted ${pasted.length} clip${pasted.length > 1 ? 's' : ''} at playhead`, 'success');
  },

  copyClipAttributes: () => {
    const s = get();
    const src = s.clips.find((c) => c.id === s.selectedClipId) ?? s.clips.find((c) => s.selectedClipIds.includes(c.id));
    if (!src) {
      s.pushToast('Select a clip to copy attributes from', 'info');
      return;
    }
    let textStyleAttr: Omit<ClipTextStyle, 'text' | 'words'> | undefined;
    if (src.textStyle) {
      const { text: _t, words: _w, ...rest } = src.textStyle;
      textStyleAttr = structuredClone(rest);
    }
    set({
      copiedAttributes: {
        sourceName: src.name,
        transform: structuredClone(src.transform),
        color: structuredClone(src.color),
        audioFx: structuredClone(src.audioFx || DEFAULT_AUDIO_FX),
        volume: src.volume,
        fadeInMs: src.fadeInMs,
        fadeOutMs: src.fadeOutMs,
        voiceEnhance: src.voiceEnhance,
        transitionIn: src.transitionIn ? structuredClone(src.transitionIn) : undefined,
        videoFx: src.videoFx ? structuredClone(src.videoFx) : undefined,
        mask: src.mask ? structuredClone(src.mask) : undefined,
        chromaKey: src.chromaKey ? structuredClone(src.chromaKey) : undefined,
        animation: src.animation ? structuredClone(src.animation) : undefined,
        textStyle: textStyleAttr,
      },
    });
    s.pushToast(`Copied attributes from "${src.name}"`, 'success');
  },

  setPasteAttributesModalOpen: (pasteAttributesModalOpen) => set({ pasteAttributesModalOpen }),

  openPasteAttributesModal: () => {
    const s = get();
    if (!s.copiedAttributes) {
      s.pushToast('Copy attributes from a clip first (Ctrl+Shift+C)', 'info');
      return;
    }
    const ids = s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : [];
    if (ids.length === 0) {
      s.pushToast('Select one or more target clips first', 'info');
      return;
    }
    set({ pasteAttributesModalOpen: true });
  },

  pasteClipAttributes: (options) => {
    const s = get();
    const attrs = s.copiedAttributes;
    if (!attrs) {
      s.pushToast('Copy attributes from a clip first (Ctrl+Shift+C)', 'info');
      return;
    }
    const ids = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
    if (ids.size === 0) {
      s.pushToast('Select one or more target clips to paste attributes', 'info');
      return;
    }
    const opts: PasteAttributesOptions = {
      transform: options?.transform ?? true,
      color: options?.color ?? true,
      videoFx: options?.videoFx ?? true,
      animation: options?.animation ?? true,
      audioFx: options?.audioFx ?? true,
      mask: options?.mask ?? true,
      chromaKey: options?.chromaKey ?? true,
      textStyle: options?.textStyle ?? true,
    };
    set({
      ...pushUndoSnapshot(s),
      pasteAttributesModalOpen: false,
      clips: s.clips.map((c) => {
        if (!ids.has(c.id)) return c;
        const next: TimelineClip = { ...c };
        if (c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment') {
          if (opts.transform) next.transform = structuredClone(attrs.transform);
          if (opts.color) next.color = structuredClone(attrs.color);
          if (opts.videoFx) next.videoFx = attrs.videoFx ? structuredClone(attrs.videoFx) : undefined;
          if (opts.mask) next.mask = attrs.mask ? structuredClone(attrs.mask) : undefined;
          if (opts.chromaKey && c.kind !== 'adjustment') {
            next.chromaKey = attrs.chromaKey ? structuredClone(attrs.chromaKey) : undefined;
          }
          if (opts.animation && c.kind !== 'adjustment') {
            next.transitionIn = attrs.transitionIn ? structuredClone(attrs.transitionIn) : undefined;
            next.animation = attrs.animation ? structuredClone(attrs.animation) : undefined;
          }
        }
        if ((c.kind === 'video' || c.kind === 'audio') && opts.audioFx) {
          next.audioFx = structuredClone(attrs.audioFx);
          next.volume = attrs.volume;
          next.fadeInMs = attrs.fadeInMs;
          next.fadeOutMs = attrs.fadeOutMs;
          next.voiceEnhance = attrs.voiceEnhance;
        }
        if (c.kind === 'text' && c.textStyle && attrs.textStyle && opts.textStyle) {
          next.textStyle = {
            ...c.textStyle,
            ...structuredClone(attrs.textStyle),
          };
        }
        return next;
      }),
    });
    s.pushToast(`Pasted attributes onto ${ids.size} clip${ids.size > 1 ? 's' : ''}`, 'success');
  },

  groupSelectedClips: () => {
    const s = get();
    const ids = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
    if (ids.size < 2) {
      s.pushToast('Select 2 or more clips to group (Ctrl+G)', 'info');
      return;
    }
    const gid = makeId('grp');
    set({
      ...pushUndoSnapshot(s),
      clips: s.clips.map((c) => (ids.has(c.id) ? { ...c, groupId: gid } : c)),
    });
    s.pushToast(`Grouped ${ids.size} clips together`, 'success');
  },

  ungroupSelectedClips: () => {
    const s = get();
    const ids = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
    if (ids.size === 0) return;
    const targetGroups = new Set<string>();
    for (const c of s.clips) {
      if (ids.has(c.id) && c.groupId) targetGroups.add(c.groupId);
    }
    if (targetGroups.size === 0) {
      s.pushToast('Selected clips are not in a group', 'info');
      return;
    }
    set({
      ...pushUndoSnapshot(s),
      clips: s.clips.map((c) => (c.groupId && targetGroups.has(c.groupId) ? { ...c, groupId: undefined } : c)),
    });
    s.pushToast('Ungrouped clips', 'info');
  },

  setClipKeyframeEasing: (clipId, easing) => {
    const s = get();
    set({
      ...pushUndoSnapshot(s),
      clips: s.clips.map((c) => {
        if (c.id !== clipId || !c.keyframes) return c;
        const nextKf: ClipKeyframes = {};
        for (const [k, pts] of Object.entries(c.keyframes)) {
          if (pts) {
            nextKf[k as KeyframeProperty] = pts.map((p) => ({ ...p, easing }));
          }
        }
        return { ...c, keyframes: nextKf };
      }),
    });
  },

  moveClipKeyframesAtTime: (clipId, oldTimeMs, newTimeMs) => {
    set((s) => ({
      clips: s.clips.map((c) => {
        if (c.id !== clipId || !c.keyframes) return c;
        const clampedNew = Math.max(0, Math.min(c.durationMs, Math.round(newTimeMs)));
        const nextKf: ClipKeyframes = {};
        for (const [k, pts] of Object.entries(c.keyframes)) {
          if (!pts) continue;
          const updated = pts
            .map((p) => (Math.abs(p.timeMs - oldTimeMs) <= 45 ? { ...p, timeMs: clampedNew } : p))
            .sort((a, b) => a.timeMs - b.timeMs);
          nextKf[k as KeyframeProperty] = updated;
        }
        return { ...c, keyframes: nextKf };
      }),
    }));
  },

  smartReframeProject: (targetAspect, useBlurredBg = false) => {
    const s = get();
    const isVerticalTarget = targetAspect === '9:16' || targetAspect === '4:5';
    const targetDims =
      targetAspect === '9:16'
        ? { w: 1080, h: 1920 }
        : targetAspect === '16:9'
          ? { w: 1920, h: 1080 }
          : targetAspect === '1:1'
            ? { w: 1080, h: 1080 }
            : { w: 1080, h: 1350 };

    set({
      ...pushUndoSnapshot(s),
      aspectRatio: targetAspect,
      nativeWidth: targetDims.w,
      nativeHeight: targetDims.h,
      clips: s.clips.map((c) => {
        if (c.kind === 'video' || c.kind === 'image') {
          if (useBlurredBg && isVerticalTarget) {
            return {
              ...c,
              transform: {
                ...c.transform,
                fit: 'contain',
                x: 0,
                y: 0,
                scale: 1,
                boxScaleX: undefined,
                boxScaleY: undefined,
              },
              videoFx: { ...(c.videoFx || {}), blurBg: true, blurBgStrength: 0.7 },
            };
          }
          return {
            ...c,
            transform: {
              ...c.transform,
              fit: 'cover',
              x: 0,
              y: 0,
              scale: Math.max(1, c.transform.scale),
              boxScaleX: undefined,
              boxScaleY: undefined,
            },
            videoFx: c.videoFx ? { ...c.videoFx, blurBg: false } : undefined,
          };
        }
        if (c.kind === 'text' && c.textStyle) {
          return {
            ...c,
            transform: { ...c.transform, x: isVerticalTarget ? Math.max(-0.35, Math.min(0.35, c.transform.x)) : c.transform.x },
            textStyle: {
              ...c.textStyle,
              yPos: isVerticalTarget && c.textStyle.yPos > 0.8 ? 0.76 : c.textStyle.yPos,
            },
          };
        }
        return c;
      }),
    });
    s.pushToast(
      `Smart Reframed timeline to ${targetAspect}${useBlurredBg && isVerticalTarget ? ' (with Blurred BG)' : ''}`,
      'success'
    );
  },

  deleteClip: (clipId, ripple) => {
    const s = get();
    const target = s.clips.find((c) => c.id === clipId);
    if (!target) return;
    if (s.tracks.find((t) => t.id === target.trackId)?.locked) {
      s.pushToast('Track is locked — unlock it before deleting clips', 'info');
      return;
    }
    const useRipple = ripple ?? s.rippleMode;
    const shift = target.durationMs;
    const remaining = s.clips
      .filter((c) => c.id !== clipId)
      .map((c) => {
        if (useRipple && c.trackId === target.trackId && c.timelineStartMs >= target.timelineStartMs + shift - 10) {
          return { ...c, timelineStartMs: Math.max(0, c.timelineStartMs - shift) };
        }
        return c;
      });
    const nextIds = s.selectedClipIds.filter((id) => id !== clipId);
    setTimeline({
      ...pushUndoSnapshot(s),
      clips: remaining,
      selectedClipIds: nextIds,
      selectedClipId: nextIds[nextIds.length - 1] ?? null,
    });
  },

  deleteSelectedClips: (ripple) => {
    const s = get();
    const ids = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
    if (ids.size === 0) return;
    const lockedTrackIds = new Set(s.tracks.filter((t) => t.locked).map((t) => t.id));
    const toDelete = s.clips.filter((c) => ids.has(c.id) && !lockedTrackIds.has(c.trackId));
    if (toDelete.length === 0) return;

    const delSet = new Set(toDelete.map((c) => c.id));
    const useRipple = ripple ?? s.rippleMode;

    // For each track, accumulate ripple shifts from deleted clips preceding each surviving clip
    const remaining = s.clips
      .filter((c) => !delSet.has(c.id))
      .map((c) => {
        if (!useRipple) return c;
        let shift = 0;
        for (const d of toDelete) {
          if (d.trackId === c.trackId && d.timelineStartMs + d.durationMs <= c.timelineStartMs + 10) {
            shift += d.durationMs;
          }
        }
        return shift > 0 ? { ...c, timelineStartMs: Math.max(0, c.timelineStartMs - shift) } : c;
      });

    if (!setTimeline({
      ...pushUndoSnapshot(s),
      clips: remaining,
      transcriptWords: s.transcriptWords.filter(w => !delSet.has(w.clipId)),
      selectedClipIds: [],
      selectedClipId: null,
    })) return;
    s.pushToast(`Deleted ${toDelete.length} clip${toDelete.length > 1 ? 's' : ''}`, 'info');
  },

  duplicateSelectedClip: () => {
    const s = get();
    const ids = s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : [];
    const sources = s.clips.filter(c => ids.includes(c.id) || (c.captionSourceId && ids.includes(c.captionSourceId)));
    if (sources.length === 0) return;

    const minStart = Math.min(...sources.map((c) => c.timelineStartMs));
    const maxEnd = Math.max(...sources.map((c) => c.timelineStartMs + c.durationMs));
    const offset = Math.max(200, maxEnd - minStart);

    const dupGroupMap = new Map<string, string>();
    let nextTracks = s.tracks;
    const workingClips = [...s.clips];
    const clones: TimelineClip[] = sources.map((src) => {
      let remappedGroupId: string | undefined;
      if (src.groupId) {
        remappedGroupId = dupGroupMap.get(src.groupId);
        if (!remappedGroupId) {
          remappedGroupId = makeId('grp');
          dupGroupMap.set(src.groupId, remappedGroupId);
        }
      }
      const targetStart = src.timelineStartMs + offset;
      const needType: TrackType =
        src.kind === 'text' ? 'text' : src.kind === 'audio' ? 'audio' : 'video';
      let chosenTrackId = src.trackId;
      if (hasOverlapOnTrack(workingClips, chosenTrackId, targetStart, src.durationMs)) {
        const freeTrack = nextTracks.find(
          (t) =>
            t.type === needType &&
            !t.locked &&
            !hasOverlapOnTrack(workingClips, t.id, targetStart, src.durationMs)
        );
        if (freeTrack) {
          chosenTrackId = freeTrack.id;
        } else {
          const created = createNextTrackOfType(nextTracks, needType);
          nextTracks = created.tracks;
          chosenTrackId = created.track.id;
        }
      }
      const clone: TimelineClip = {
        ...structuredClone(src),
        id: makeId('clip'),
        trackId: chosenTrackId,
        timelineStartMs: targetStart,
        groupId: remappedGroupId,
      };
      workingClips.push(clone);
      return clone;
    });
    const cloneIds = clones.map((c) => c.id);
    const addedWords = bindCopiedCaptions(sources, clones, s.transcriptWords, makeId);

    set({
      ...pushUndoSnapshot(s),
      tracks: nextTracks,
      clips: workingClips,
      transcriptWords: [...s.transcriptWords, ...addedWords].sort((a,b) => a.startMs - b.startMs),
      selectedClipIds: cloneIds,
      selectedClipId: cloneIds[cloneIds.length - 1] ?? null,
    });
    s.pushToast(`Duplicated ${clones.length} clip${clones.length > 1 ? 's' : ''}`, 'success');
  },

  applySilenceCutsToClip: (clipId, silentRanges) => {
    const s = get();
    const clip = s.clips.find((c) => c.id === clipId);
    if (!clip || silentRanges.length === 0) return 0;
    if (s.tracks.find((t) => t.id === clip.trackId)?.locked) {
      s.pushToast('Unlock the clip track before removing silence', 'info');
      return 0;
    }

    const clipSrcStart = clip.sourceStartMs;
    const clipSrcEnd = clip.sourceStartMs + clip.durationMs * clip.speed;
    const sorted = silentRanges
      .map((r) => ({
        startMs: Math.max(clipSrcStart, r.startMs),
        endMs: Math.min(clipSrcEnd, r.endMs),
      }))
      .filter((r) => r.endMs - r.startMs >= 180)
      .sort((a, b) => a.startMs - b.startMs);

    if (sorted.length === 0) return 0;

    const kept: Array<{ srcStart: number; srcEnd: number }> = [];
    let cursor = clipSrcStart;
    for (const sil of sorted) {
      if (sil.startMs > cursor + 140) kept.push({ srcStart: cursor, srcEnd: sil.startMs });
      cursor = Math.max(cursor, sil.endMs);
    }
    if (clipSrcEnd > cursor + 140) kept.push({ srcStart: cursor, srcEnd: clipSrcEnd });
    if (kept.length === 0) return 0;

    let tlCursor = clip.timelineStartMs;
    const replacements: TimelineClip[] = kept.map((seg, i) => {
      const segDur = Math.max(60, Math.round((seg.srcEnd - seg.srcStart) / clip.speed));
      const origOffsetMs = Math.max(0, Math.round((seg.srcStart - clipSrcStart) / clip.speed));
      const isFirst = i === 0;
      const isLast = i === kept.length - 1;
      const out: TimelineClip = {
        ...structuredClone(clip),
        id: isFirst ? clip.id : makeId('clip'),
        timelineStartMs: tlCursor,
        durationMs: segDur,
        sourceStartMs: Math.round(seg.srcStart),
        transitionIn: isFirst ? clip.transitionIn : undefined,
        fadeInMs: isFirst ? Math.min(clip.fadeInMs, Math.floor(segDur * 0.5)) : 0,
        fadeOutMs: isLast ? Math.min(clip.fadeOutMs, Math.floor(segDur * 0.5)) : 0,
        keyframes: shiftAndClampKeyframes(clip, origOffsetMs, segDur),
        ...sliceRamp(clip, origOffsetMs, Math.min(clip.durationMs, origOffsetMs + segDur)),
      };
      if (out.transitionIn) {
        out.transitionIn = { ...out.transitionIn, durationMs: Math.min(out.transitionIn.durationMs, Math.max(100, Math.floor(segDur * 0.85))) };
      }
      tlCursor += segDur;
      return out;
    });

    const removedMs = Math.max(0, clip.durationMs - (tlCursor - clip.timelineStartMs));
    const originalEnd = clip.timelineStartMs + clip.durationMs;

    const updatedClips: TimelineClip[] = [];
    for (const c of s.clips) {
      if (c.id === clip.id) {
        updatedClips.push(...replacements);
      } else if (c.trackId === clip.trackId && c.timelineStartMs >= originalEnd - 10) {
        updatedClips.push({ ...c, timelineStartMs: Math.max(0, c.timelineStartMs - removedMs) });
      } else {
        updatedClips.push(c);
      }
    }

    if (!setTimeline({
      ...pushUndoSnapshot(s),
      clips: updatedClips,
      selectedClipId: replacements[0].id,
      selectedClipIds: [replacements[0].id],
    }, new Map([[clip.id, replacements]]))) return 0;
    return removedMs;
  },

  generateDemoTranscriptForClip: (clipId) => {
    const s = get();
    const clip = s.clips.find((c) => c.id === clipId);
    if (!clip) return;
    const sampleScript = [
      'Every', 'frame', 'feels', 'sharper', 'when', 'you', 'cut', 'the', 'noise.',
      'Um', 'this', 'blend', 'of', 'fast', 'timeline', 'control', 'and', 'local', 'NVENC', 'speed', 'is', 'unreal.',
      'Uh', 'slice', 'dead', 'air', 'instantly,', 'grade', 'clean,', 'and', 'export', 'without', 'a', 'watermark.',
    ];
    const fillers = new Set(['um', 'uh', 'like']);
    const wordDur = Math.max(160, Math.floor(clip.durationMs / sampleScript.length));
    const words: TranscriptWord[] = sampleScript.map((word, idx) => {
      const clean = word.toLowerCase().replace(/[^a-z]/g, '');
      return {
        id: makeId('w'),
        clipId: clip.id,
        word,
        startMs: clip.timelineStartMs + idx * wordDur,
        endMs: clip.timelineStartMs + Math.min(clip.durationMs, (idx + 1) * wordDur),
        isFiller: fillers.has(clean),
        deleted: false,
      };
    });
    set({ ...pushUndoSnapshot(s), transcriptWords: words, showScriptPanel: true });
    s.pushToast('Script synced — click lines to seek or remove words', 'success');
  },

  setTranscriptWordsFromGroq: (clipId, rawWords, preset = 'minimal', maxWordsPerCaption = 4) => {
    get().setTranscriptBatch([{ clipId, words: rawWords }], preset, maxWordsPerCaption);
  },

  setTranscriptBatch: (results, preset, maxWordsPerCaption) => {
    const s = get();
    const fillers = new Set(['um', 'uh', 'umm', 'uhh', 'hmm', 'er']);
    const mapped: TranscriptWord[] = [];
    for (const { clipId, words, lyric } of results) {
      const clip = s.clips.find(c => c.id === clipId);
      if (!clip) continue;
      for (const w of words) {
        if (!Number.isFinite(w.startMs) || !Number.isFinite(w.endMs) || w.endMs <= w.startMs) continue;
        const relStart = timelineOffsetMs(clip, w.startMs - clip.sourceStartMs);
        const relEnd = timelineOffsetMs(clip, w.endMs - clip.sourceStartMs);
        if (relEnd <= 0 || relStart >= clip.durationMs) continue;
        const clean = w.word.toLowerCase().replace(/[^a-z]/g, '');
        mapped.push({
          id: makeId('gw'),
          clipId: clip.id,
          sourceStartMs: Math.max(clip.sourceStartMs, w.startMs),
          sourceEndMs: Math.min(clip.sourceStartMs + clip.durationMs * clip.speed, w.endMs),
          word: w.word,
          ...(lyric ? { lyric:true, lineStart:w.lineStart } : {}),
          startMs: Math.max(clip.timelineStartMs, Math.round(clip.timelineStartMs + relStart)),
          endMs: Math.min(
            clip.timelineStartMs + clip.durationMs,
            Math.max(
              Math.round(clip.timelineStartMs + relStart) + 1,
              Math.round(clip.timelineStartMs + relEnd)
            )
          ),
          isFiller: lyric ? false : fillers.has(clean),
          deleted: false,
        });
      }
    }

    if (!mapped.length) {
      s.pushToast('No words in the selected clip range.', 'info');
      return;
    }
    const sources = new Set(mapped.map(w => w.clipId));
    set({
      ...pushUndoSnapshot(s),
      transcriptWords: [...s.transcriptWords.filter(w => !sources.has(w.clipId)), ...mapped].sort((a,b) => a.startMs - b.startMs),
      showScriptPanel: true,
    });
    get().generateCaptionsFromTranscript(preset, maxWordsPerCaption, sources);
  },

  buildSrtContent: () => {
    const s = get();
    const fmt = (ms: number) => {
      const c = Math.max(0, Math.round(ms));
      const h = Math.floor(c / 3600000);
      const m = Math.floor((c % 3600000) / 60000);
      const sec = Math.floor((c % 60000) / 1000);
      const rem = c % 1000;
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(rem).padStart(3, '0')}`;
    };
    const textClips = s.clips
      .filter(c => c.kind === 'text' && !c.disabled && !c.textStyle?.titleTemplate && c.textStyle?.text.trim()
        && s.tracks.some(t => t.id === c.trackId && !t.hidden))
      .sort((a, b) => a.timelineStartMs - b.timelineStartMs);
    if (textClips.length > 0) {
      return textClips
        .map(
          (c, i) =>
            `${i + 1}\n${fmt(c.timelineStartMs)} --> ${fmt(c.timelineStartMs + c.durationMs)}\n${c.textStyle!.text.trim()}\n`
        )
        .join('\n');
    }
    if (s.clips.some(c => c.kind === 'text' && !c.textStyle?.titleTemplate)) return '';
    const activeWords = s.transcriptWords.filter(w => !w.deleted && s.clips.some(c => c.id === w.clipId && !c.disabled));
    const lines: string[] = [];
    for (let i = 0; i < activeWords.length; i += 4) {
      const chunk = activeWords.slice(i, i + 4);
      const start = chunk[0].startMs;
      const end = chunk[chunk.length - 1].endMs;
      lines.push(
        `${lines.length + 1}\n${fmt(start)} --> ${fmt(end)}\n${chunk.map((w) => w.word).join(' ')}\n`
      );
    }
    return lines.join('\n');
  },

  toggleKeyframeAtPlayhead: (clipId, prop) => {
    const s = get();
    const clip = s.clips.find((c) => c.id === clipId);
    if (!clip) return;
    const nowMs = getPlayheadMs();
    const localMs = Math.max(0, Math.min(clip.durationMs, Math.round(nowMs - clip.timelineStartMs)));
    const existingHit = getKeyframeAtTime(clip, prop, localMs, 65);

    const nextClips = s.clips.map((c) => {
      if (c.id !== clipId) return c;
      if (existingHit) {
        const remaining = (c.keyframes?.[prop] || []).filter((p) => p.id !== existingHit.id);
        const nextKf: ClipKeyframes = { ...(c.keyframes || {}) };
        if (remaining.length > 0) nextKf[prop] = remaining;
        else delete nextKf[prop];
        return { ...c, keyframes: Object.keys(nextKf).length > 0 ? nextKf : undefined };
      }
      let val: number;
      if (prop === 'volume') {
        val = evaluateClipVolume(c, nowMs);
      } else if (
        prop === 'maskX' ||
        prop === 'maskY' ||
        prop === 'maskWidth' ||
        prop === 'maskHeight' ||
        prop === 'maskRotation'
      ) {
        const evalMask = evaluateClipMask(c, nowMs) || { ...DEFAULT_MASK, ...(c.mask || {}) };
        val =
          prop === 'maskX'
            ? evalMask.x
            : prop === 'maskY'
              ? evalMask.y
              : prop === 'maskWidth'
                ? evalMask.width
                : prop === 'maskHeight'
                  ? evalMask.height
                  : evalMask.rotation;
      } else {
        val = evaluateClipTransform(c, nowMs)[prop];
      }
      return { ...c, keyframes: upsertKeyframePoint(c, prop, localMs, val) };
    });

    set({ ...pushUndoSnapshot(s), clips: nextClips });
    s.pushToast(
      existingHit ? `Removed ${prop} keyframe` : `Added ${prop} keyframe at ${(localMs / 1000).toFixed(2)}s`,
      'info'
    );
  },

  clearPropertyKeyframes: (clipId, prop) => {
    const s = get();
    const nextClips = s.clips.map((c) => {
      if (c.id !== clipId || !c.keyframes?.[prop]) return c;
      const nextKf: ClipKeyframes = { ...c.keyframes };
      delete nextKf[prop];
      return { ...c, keyframes: Object.keys(nextKf).length > 0 ? nextKf : undefined };
    });
    set({ ...pushUndoSnapshot(s), clips: nextClips });
    s.pushToast(`Cleared ${prop} keyframes`, 'info');
  },

  clearAllClipKeyframes: (clipId) => {
    const s = get();
    const nextClips = s.clips.map((c) => (c.id === clipId ? { ...c, keyframes: undefined } : c));
    set({ ...pushUndoSnapshot(s), clips: nextClips });
    s.pushToast('Cleared all keyframes on clip', 'info');
  },

  jumpToAdjacentKeyframe: (clipId, prop, dir) => {
    const s = get();
    const clip = s.clips.find((c) => c.id === clipId);
    const pts: KeyframePoint[] = clip?.keyframes?.[prop] || [];
    if (!clip || pts.length === 0) return;
    const localMs = getPlayheadMs() - clip.timelineStartMs;
    let target: KeyframePoint | undefined;
    if (dir === 'prev') {
      target = [...pts].reverse().find((p) => p.timeMs < localMs - 30);
    } else {
      target = pts.find((p) => p.timeMs > localMs + 30);
    }
    if (!target) return;
    const absMs = clip.timelineStartMs + target.timeMs;
    setPlayheadClock(absMs);
    set({ playheadMs: absMs });
  },

  setSelectedClipsDuration: (durationMs, ripple = false, mode = 'trim') => {
    const s = get();
    const lockedTrackIds = new Set(s.tracks.filter((t) => t.locked).map((t) => t.id));
    const rawIds =
      s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : [];
    const targetIds = new Set(
      rawIds.filter((id) => {
        const c = s.clips.find((cl) => cl.id === id);
        return Boolean(c && !lockedTrackIds.has(c.trackId));
      })
    );
    if (targetIds.size === 0) return null;
    const reqMs = Math.max(40, Math.min(36_000_000, Math.round(durationMs)));

    let clampedByMedia = false;
    let clampedByNeighbor = false;
    let clampedBySpeed = false;
    let anyChanged = false;
    let appliedPrimaryDur: number | null = null;
    let appliedDurSample = reqMs;
    const primaryId = s.selectedClipId && targetIds.has(s.selectedClipId)
      ? s.selectedClipId
      : Array.from(targetIds)[0];

    // Group clips by track sorted left-to-right so multi-select ripple AND non-ripple neighbor
    // clamping handle consecutive selected clips on the same track accurately!
    const byTrack = new Map<string, TimelineClip[]>();
    for (const c of s.clips) {
      const list = byTrack.get(c.trackId) || [];
      list.push(c);
      byTrack.set(c.trackId, list);
    }

    const updatedById = new Map<string, TimelineClip>();
    for (const [, trackList] of byTrack.entries()) {
      const sorted = [...trackList].sort((a, b) => a.timelineStartMs - b.timelineStartMs);
      let cumShift = 0;

      for (let i = 0; i < sorted.length; i++) {
        const c = sorted[i];
        const shiftedStart = ripple ? Math.max(0, c.timelineStartMs + cumShift) : c.timelineStartMs;
        if (!targetIds.has(c.id)) {
          if (shiftedStart !== c.timelineStartMs) {
            anyChanged = true;
            updatedById.set(c.id, { ...c, timelineStartMs: shiftedStart });
          } else {
            updatedById.set(c.id, c);
          }
          continue;
        }

        let nextDur = reqMs;
        let nextSpeed = c.speed;
        const isMediaClip = c.kind === 'video' || c.kind === 'audio';

        if (mode === 'retime' && isMediaClip) {
          const sourceSpan = Math.max(40, c.durationMs * Math.max(0.1, c.speed));
          const rawSpeed = sourceSpan / reqMs;
          const clampedSpd = Math.max(0.25, Math.min(8, Math.round(rawSpeed * 100) / 100));
          if (rawSpeed < 0.25 - 0.005 || rawSpeed > 8 + 0.005) {
            clampedBySpeed = true;
          }
          nextSpeed = clampedSpd;
          nextDur = Math.max(40, Math.round(sourceSpan / clampedSpd));
        } else if (isMediaClip && !c.loop) {
          const maxDur = Math.max(40, Math.floor((c.sourceDurationMs - c.sourceStartMs) / Math.max(0.1, c.speed)));
          if (reqMs > maxDur + 15) {
            clampedByMedia = true;
            nextDur = maxDur;
          } else {
            nextDur = Math.min(reqMs, maxDur);
          }
        }

        // Prevent overlapping the next clip on the same track when Ripple is OFF (including multi-select!)
        if (!ripple && i + 1 < sorted.length) {
          const nextSib = sorted[i + 1];
          const curEnd = c.timelineStartMs + c.durationMs;
          if (nextSib.timelineStartMs >= curEnd - 15) {
            const maxBeforeNeighbor = Math.max(40, nextSib.timelineStartMs - c.timelineStartMs);
            if (nextDur > maxBeforeNeighbor) {
              clampedByNeighbor = true;
              nextDur = maxBeforeNeighbor;
              if (mode === 'retime' && isMediaClip) {
                const sourceSpan = Math.max(40, c.durationMs * Math.max(0.1, c.speed));
                nextSpeed = Math.max(0.25, Math.min(8, Math.round((sourceSpan / nextDur) * 100) / 100));
              }
            }
          }
        }

        appliedDurSample = nextDur;
        if (c.id === primaryId) appliedPrimaryDur = nextDur;

        const delta = nextDur - c.durationMs;
        if (ripple && delta !== 0) {
          cumShift += delta;
        }

        const changedThis =
          nextDur !== c.durationMs ||
          Math.abs(nextSpeed - c.speed) > 0.001 ||
          shiftedStart !== c.timelineStartMs;
        if (changedThis) {
          anyChanged = true;
          const nextFadeIn = Math.min(c.fadeInMs, Math.floor(nextDur * 0.5));
          const nextFadeOut = Math.min(c.fadeOutMs, Math.floor(nextDur * 0.5));
          const nextTr = c.transitionIn
            ? {
                ...c.transitionIn,
                durationMs: Math.min(c.transitionIn.durationMs, Math.max(40, Math.floor(nextDur * 0.8))),
              }
            : undefined;
          const rampPatch =
            mode === 'retime' && isMediaClip
              ? { speedCurve: 'none' as const, curveWindow: undefined, speedCurvePoints: undefined }
              : sliceRamp(c, 0, nextDur);
          updatedById.set(c.id, {
            ...c,
            timelineStartMs: shiftedStart,
            durationMs: nextDur,
            speed: nextSpeed,
            fadeInMs: nextFadeIn,
            fadeOutMs: nextFadeOut,
            transitionIn: nextTr,
            ...rampPatch,
            keyframes: shiftAndClampKeyframes(c, 0, nextDur),
          });
        } else {
          updatedById.set(c.id, c);
        }
      }
    }

    if (anyChanged) {
      const finalClips = s.clips.map((c) => updatedById.get(c.id) ?? c);
      if (!setTimeline({ ...pushUndoSnapshot(s), clips: finalClips })) return appliedPrimaryDur;
    }

    if (clampedByMedia) {
      s.pushToast(
        `Max length is ${(appliedDurSample / 1000).toFixed(2)}s — enable Seamless Loop or switch to Retime Speed`,
        'info'
      );
    } else if (clampedBySpeed) {
      s.pushToast(
        `Retime speed hit 0.25×–8× limit (${(appliedDurSample / 1000).toFixed(2)}s)`,
        'info'
      );
    } else if (clampedByNeighbor) {
      s.pushToast(
        `Stopped at next clip (${(appliedDurSample / 1000).toFixed(2)}s) — enable Ripple to push following clips`,
        'info'
      );
    } else if (anyChanged) {
      const modeTag = mode === 'retime' ? ' (retimed)' : '';
      s.pushToast(
        `Set duration to ${(appliedDurSample / 1000).toFixed(2)}s${modeTag} (${targetIds.size} clip${targetIds.size > 1 ? 's' : ''})`,
        'success'
      );
    }
    return appliedPrimaryDur;
  },

  autoFitAudioClipToTimeline: (clipId, mode = 'trim_loop') => {
    const s = get();
    const clip = s.clips.find((c) => c.id === clipId);
    if (!clip || (clip.kind !== 'audio' && clip.kind !== 'video')) return;
    if (s.tracks.find((t) => t.id === clip.trackId)?.locked) {
      s.pushToast('Unlock the clip track before auto-fitting audio', 'info');
      return;
    }

    const visualClips = s.clips.filter((c) => c.kind === 'video' || c.kind === 'image' || c.kind === 'text');
    const targetEndMs =
      visualClips.length > 0
        ? Math.max(...visualClips.map((c) => c.timelineStartMs + c.durationMs))
        : s.getTimelineDurationMs();

    if (clip.timelineStartMs >= targetEndMs - 200) {
      s.pushToast('Audio clip starts at or after the end of the visual timeline', 'info');
      return;
    }

    const neededMs = Math.max(500, targetEndMs - clip.timelineStartMs);
    const maxSingleMs = Math.max(250, Math.floor((clip.sourceDurationMs - clip.sourceStartMs) / Math.max(0.1, clip.speed)));

    // Clean up any previously auto-generated loop clones of this clip on the same track
    const baseClipName = clip.name.replace(/\s*\(Loop \d+\)$/, '');
    const isOldLoopClone = (c: TimelineClip) =>
      c.id !== clipId &&
      c.trackId === clip.trackId &&
      c.assetId === clip.assetId &&
      c.timelineStartMs >= clip.timelineStartMs &&
      c.name.startsWith(`${baseClipName} (Loop `);
    const cleanedClips = s.clips.filter((c) => !isOldLoopClone(c));

    if (mode === 'stretch') {
      const availSource = Math.max(250, clip.sourceDurationMs - clip.sourceStartMs);
      const rawSpeed = availSource / neededMs;
      const clampedSpeed = Number(Math.max(0.5, Math.min(2, rawSpeed)).toFixed(3));
      const nextDur = Math.min(neededMs, Math.round(availSource / clampedSpeed));
      const fadeOut = Math.min(1200, Math.round(nextDur * 0.25));
      if (!setTimeline({
        ...pushUndoSnapshot(s),
        clips: cleanedClips.map((c) =>
          c.id === clipId
            ? {
                ...c,
                speed: clampedSpeed,
                durationMs: nextDur,
                fadeInMs: Math.min(c.fadeInMs, Math.floor(nextDur * 0.5)),
                fadeOutMs: fadeOut,
                keyframes: shiftAndClampKeyframes(c, 0, nextDur),
                ...sliceRamp(c, 0, nextDur),
              }
            : c
        ),
      })) return;
      s.pushToast(
        `Audio stretched (${clampedSpeed.toFixed(2)}×) to fit ${(targetEndMs / 1000).toFixed(1)}s timeline`,
        'success'
      );
      return;
    }

    // trim_loop mode: trim if longer, or seamlessly loop back-to-back until targetEndMs + smooth fade-out
    if (neededMs <= maxSingleMs) {
      const fadeOut = Math.min(1200, Math.round(neededMs * 0.25));
      if (!setTimeline({
        ...pushUndoSnapshot(s),
        clips: cleanedClips.map((c) =>
          c.id === clipId
            ? {
                ...c,
                durationMs: neededMs,
                fadeInMs: Math.min(c.fadeInMs, Math.floor(neededMs * 0.5)),
                fadeOutMs: fadeOut,
                keyframes: shiftAndClampKeyframes(c, 0, neededMs),
                ...sliceRamp(c, 0, neededMs),
              }
            : c
        ),
      })) return;
      s.pushToast(`Trimmed audio to fit ${(targetEndMs / 1000).toFixed(1)}s timeline + fade-out`, 'success');
      return;
    }

    const addedLoops: TimelineClip[] = [];
    let cursorMs = clip.timelineStartMs + maxSingleMs;
    let loopNum = 2;
    const fullLoopDur = Math.max(250, Math.floor(clip.sourceDurationMs / Math.max(0.1, clip.speed)));
    while (cursorMs < targetEndMs - 80 && addedLoops.length < 24) {
      const rem = targetEndMs - cursorMs;
      const segDur = Math.min(fullLoopDur, rem);
      const isLast = cursorMs + segDur >= targetEndMs - 80;
      const roundedSegDur = Math.round(segDur);
      addedLoops.push({
        ...structuredClone(clip),
        id: makeId('clip'),
        name: `${baseClipName} (Loop ${loopNum++})`,
        timelineStartMs: Math.round(cursorMs),
        sourceStartMs: 0,
        durationMs: roundedSegDur,
        fadeInMs: Math.min(120, Math.floor(roundedSegDur * 0.4)),
        fadeOutMs: isLast ? Math.min(1200, Math.round(roundedSegDur * 0.3)) : Math.min(120, Math.floor(roundedSegDur * 0.4)),
        keyframes: undefined,
        speedCurve: 'none',
        speedCurvePoints: undefined,
        curveWindow: undefined,
      });
      cursorMs += segDur;
    }

    if (!setTimeline({
      ...pushUndoSnapshot(s),
      clips: [
        ...cleanedClips.map((c) =>
          c.id === clipId
            ? {
                ...c,
                durationMs: maxSingleMs,
                fadeInMs: Math.min(c.fadeInMs, Math.floor(maxSingleMs * 0.5)),
                fadeOutMs: Math.min(120, Math.floor(maxSingleMs * 0.4)),
                keyframes: shiftAndClampKeyframes(c, 0, maxSingleMs),
                ...sliceRamp(c, 0, maxSingleMs),
              }
            : c
        ),
        ...addedLoops,
      ],
    })) return;
    s.pushToast(
      `Auto-fit audio across ${(targetEndMs / 1000).toFixed(1)}s (${addedLoops.length + 1} segments)`,
      'success'
    );
  },

  slipClipSource: (clipId, newSourceStartMs, pushHistory = false, dragStart) =>
    setTimeline((s) => {
      const clip = s.clips.find((c) => c.id === clipId);
      if (!clip || (clip.kind !== 'video' && clip.kind !== 'audio')) return s;
      const requiredSourceSpan = Math.round(clip.durationMs * clip.speed);
      const maxStart = Math.max(0, clip.sourceDurationMs - requiredSourceSpan);
      const clamped = Math.max(0, Math.min(maxStart, Math.round(newSourceStartMs)));
      if (clamped === clip.sourceStartMs) return s;
      return {
        ...(pushHistory ? pushUndoSnapshot(s) : {}),
        clips: s.clips.map((c) => (c.id === clipId ? { ...c, sourceStartMs: clamped } : c)),
      };
    }, undefined, dragStart),

  slideClipBetweenNeighbors: (clipId, newStartMs, pushHistory = false, dragStart) =>
    setTimeline((s) => {
      const clip = s.clips.find((c) => c.id === clipId);
      if (!clip) return s;
      const sameTrack = s.clips
        .filter((c) => c.trackId === clip.trackId && c.id !== clip.id)
        .sort((a, b) => a.timelineStartMs - b.timelineStartMs);

      const prevClip = [...sameTrack]
        .reverse()
        .find((c) => Math.abs(c.timelineStartMs + c.durationMs - clip.timelineStartMs) <= 45);
      const nextClip = sameTrack.find(
        (c) => Math.abs(c.timelineStartMs - (clip.timelineStartMs + clip.durationMs)) <= 45
      );

      let minStart = 0;
      let maxStart = Infinity;

      if (prevClip) {
        minStart = prevClip.timelineStartMs + 150;
        if (prevClip.kind === 'video' || prevClip.kind === 'audio') {
          const maxPrevDur = Math.floor((prevClip.sourceDurationMs - prevClip.sourceStartMs) / Math.max(0.1, prevClip.speed));
          maxStart = Math.min(maxStart, prevClip.timelineStartMs + maxPrevDur);
        }
      }
      if (nextClip) {
        const nextEnd = nextClip.timelineStartMs + nextClip.durationMs;
        maxStart = Math.min(maxStart, nextEnd - 150 - clip.durationMs);
        if (nextClip.kind === 'video' || nextClip.kind === 'audio') {
          const maxLeftExtend = Math.floor(nextClip.sourceStartMs / Math.max(0.1, nextClip.speed));
          minStart = Math.max(minStart, clip.timelineStartMs - maxLeftExtend);
        }
      }

      const clampedStart = Math.max(minStart, Math.min(maxStart, Math.round(newStartMs)));
      const delta = clampedStart - clip.timelineStartMs;
      if (delta === 0) return s;

      return {
        ...(pushHistory ? pushUndoSnapshot(s) : {}),
        clips: s.clips.map((c) => {
          if (c.id === clip.id) return { ...c, timelineStartMs: clampedStart };
          if (prevClip && c.id === prevClip.id) {
            return { ...c, durationMs: Math.max(150, c.durationMs + delta) };
          }
          if (nextClip && c.id === nextClip.id) {
            return {
              ...c,
              timelineStartMs: Math.max(0, c.timelineStartMs + delta),
              durationMs: Math.max(150, c.durationMs - delta),
              sourceStartMs:
                c.kind === 'video' || c.kind === 'audio'
                  ? Math.max(0, Math.round(c.sourceStartMs + delta * c.speed))
                  : 0,
            };
          }
          return c;
        }),
      };
    }, undefined, dragStart),

  applyTranslatedCaptions: (translations, targetLabel) => {
    const s = get();
    const map = new Map(translations.map((t) => [t.id, t.text.trim()]));
    let updated = 0;
    const nextClips = s.clips.map((c) => {
      if (c.kind !== 'text' || !c.textStyle || c.textStyle.titleTemplate || c.disabled ||
          !s.tracks.some(t => t.id === c.trackId && !t.locked && !t.hidden)) return c;
      const translated = map.get(c.id);
      if (!translated) return c;
      updated++;
      return editCaption(c, { text: translated });
    });
    if (updated > 0) {
      set({ ...pushUndoSnapshot(s), clips: nextClips });
      s.pushToast(`Translated ${updated} caption${updated > 1 ? 's' : ''} to ${targetLabel}`, 'success');
    }
    return updated;
  },

  applyCaptionStyleToAll: (preset) => {
    const s = get();
    const look = getCaptionStyleLook(preset);
    let updated = 0;
    const nextClips = s.clips.map((c) => {
      if (
        c.kind !== 'text' ||
        !c.textStyle ||
        c.textStyle.titleTemplate ||
        c.disabled ||
        !s.tracks.some((t) => t.id === c.trackId && !t.locked && !t.hidden)
      ) {
        return c;
      }
      updated++;
      return {
        ...c,
        textStyle: {
          ...c.textStyle,
          ...look,
        },
      };
    });
    if (updated > 0) {
      set({ ...pushUndoSnapshot(s), clips: nextClips });
      s.pushToast(`Applied "${preset}" style to ${updated} caption${updated > 1 ? 's' : ''}`, 'success');
    }
    return updated;
  },

  nudgeAllCaptionsMs: (deltaMs) => {
    const delta = Math.round(deltaMs);
    if (!delta) return 0;
    const s = get();
    const isEditableCaption = (c: TimelineClip) =>
      c.kind === 'text' &&
      Boolean(c.textStyle) &&
      !c.textStyle!.titleTemplate &&
      !c.disabled &&
      s.tracks.some((t) => t.id === c.trackId && !t.locked && !t.hidden);

    let moved = 0;
    const touchedSources = new Set<string>();
    const nextClips = s.clips.map((c) => {
      if (!isEditableCaption(c)) return c;
      const nextStart = Math.max(0, c.timelineStartMs + delta);
      const actualDelta = nextStart - c.timelineStartMs;
      if (actualDelta === 0) return c;
      moved++;
      if (c.captionSourceId) touchedSources.add(c.captionSourceId);
      return {
        ...c,
        timelineStartMs: nextStart,
        textStyle: {
          ...c.textStyle!,
          words: c.textStyle!.words?.map((w) => ({
            ...w,
            startMs: Math.max(0, w.startMs + actualDelta),
            endMs: Math.max(1, w.endMs + actualDelta),
          })),
        },
      };
    });
    if (moved === 0) return 0;
    const nextTranscript = touchedSources.size
      ? s.transcriptWords.map((w) =>
          touchedSources.has(w.clipId)
            ? {
                ...w,
                startMs: Math.max(0, w.startMs + delta),
                endMs: Math.max(1, w.endMs + delta),
              }
            : w
        )
      : s.transcriptWords;
    set({ ...pushUndoSnapshot(s), clips: nextClips, transcriptWords: nextTranscript });
    return moved;
  },

  mergeCaptionWithNext: (clipId) => {
    const s = get();
    const target = s.clips.find((c) => c.id === clipId);
    if (!target || target.kind !== 'text' || !target.textStyle || target.textStyle.titleTemplate) return false;
    if (s.tracks.some((t) => t.id === target.trackId && t.locked)) return false;

    const sameTrack = s.clips
      .filter(
        (c) =>
          c.kind === 'text' &&
          c.trackId === target.trackId &&
          !c.disabled &&
          c.textStyle &&
          !c.textStyle.titleTemplate
      )
      .sort((a, b) => a.timelineStartMs - b.timelineStartMs);
    const idx = sameTrack.findIndex((c) => c.id === clipId);
    const next = idx >= 0 ? sameTrack[idx + 1] : undefined;
    if (!next || !next.textStyle) return false;

    const mergedStart = target.timelineStartMs;
    const mergedEnd = Math.max(
      target.timelineStartMs + target.durationMs,
      next.timelineStartMs + next.durationMs
    );
    const mergedDur = Math.max(80, mergedEnd - mergedStart);
    const mergedText = `${target.textStyle.text.trim()} ${next.textStyle.text.trim()}`
      .replace(/\s+/g, ' ')
      .trim();
    const mergedWords = [
      ...(target.textStyle.words ?? [
        { word: target.textStyle.text.trim(), startMs: target.timelineStartMs, endMs: target.timelineStartMs + target.durationMs },
      ]),
      ...(next.textStyle.words ?? [
        { word: next.textStyle.text.trim(), startMs: next.timelineStartMs, endMs: next.timelineStartMs + next.durationMs },
      ]),
    ].filter((w) => w.word.trim());

    const mergedClip: TimelineClip = {
      ...target,
      name: mergedText.slice(0, 28) || 'Caption',
      timelineStartMs: mergedStart,
      durationMs: mergedDur,
      sourceDurationMs: mergedDur,
      captionTiming: undefined,
      captionOriginalText: mergedText,
      textStyle: {
        ...target.textStyle,
        text: mergedText,
        words: mergedWords,
      },
    };

    const nextClips = s.clips
      .filter((c) => c.id !== next.id)
      .map((c) => (c.id === target.id ? mergedClip : c));
    set({
      ...pushUndoSnapshot(s),
      clips: nextClips,
      selectedClipId: mergedClip.id,
      selectedClipIds: [mergedClip.id],
    });
    return true;
  },

  importSubtitlesText: (content, preset = 'hormozi', sourceLabel) => {
    const cues = parseSubtitleFile(content);
    if (cues.length === 0) {
      get().pushToast('No timed .SRT or .LRC lines found in file', 'error');
      return 0;
    }
    const s = get();
    const style = CAPTION_PRESETS[preset];
    let tracks = s.tracks;
    const kept = [...s.clips];
    const placedIds: string[] = [];

    for (const cue of cues) {
      const durationMs = Math.max(120, cue.endMs - cue.startMs);
      let track = [...tracks]
        .reverse()
        .find(
          (t) =>
            t.type === 'text' &&
            !t.locked &&
            !t.hidden &&
            !hasOverlapOnTrack(kept, t.id, cue.startMs, durationMs)
        );
      if (!track) {
        const created = createNextTrackOfType(tracks, 'text');
        track = created.track;
        tracks = created.tracks;
      }
      const id = makeId('cap');
      kept.push({
        id,
        captionOriginalText: cue.text,
        trackId: track.id,
        assetId: null,
        kind: 'text',
        name: cue.text.slice(0, 26) || 'Caption',
        timelineStartMs: cue.startMs,
        durationMs,
        sourceStartMs: 0,
        sourceDurationMs: durationMs,
        speed: 1,
        volume: 1,
        muted: true,
        fadeInMs: 0,
        fadeOutMs: 0,
        voiceEnhance: false,
        audioFx: { ...DEFAULT_AUDIO_FX },
        transform: { ...DEFAULT_TRANSFORM },
        color: { ...DEFAULT_COLOR },
        textStyle: {
          ...style,
          text: cue.text,
          words: cue.words,
        },
      });
      placedIds.push(id);
    }

    set({
      ...pushUndoSnapshot(s),
      tracks,
      clips: kept,
      selectedClipId: placedIds[0] ?? null,
      selectedClipIds: placedIds,
      showScriptPanel: true,
    });
    get().pushToast(
      `Imported ${placedIds.length} timed line${placedIds.length > 1 ? 's' : ''}${sourceLabel ? ` from ${sourceLabel}` : ''}`,
      'success'
    );
    return placedIds.length;
  },

  applyCubeLutToSelected: (lutPath, lutName, options) => {
    const s = get();
    const assetMap = new Map(s.assets.map((a) => [a.id, a]));
    const isOverlayOrSticker = (c: TimelineClip): boolean => {
      if (c.transform.blendMode && c.transform.blendMode !== 'normal') return true;
      const a = c.assetId ? assetMap.get(c.assetId) : undefined;
      if (a && /\.webm$/i.test(a.filePath)) return true;
      return false;
    };

    const rawSelIds =
      s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : [];
    const selectedVisuals = s.clips.filter(
      (c) => rawSelIds.includes(c.id) && (c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment')
    );

    const now = getPlayheadMs();
    const findMainFootage = (): TimelineClip | undefined => {
      // Prefer V1 visual clip under playhead, then any non-overlay clip under playhead, then first V1 clip
      return (
        s.clips.find(
          (c) =>
            c.trackId === 'track-v1' &&
            (c.kind === 'video' || c.kind === 'image') &&
            now >= c.timelineStartMs &&
            now <= c.timelineStartMs + c.durationMs
        ) ||
        s.clips.find(
          (c) =>
            (c.kind === 'video' || c.kind === 'image') &&
            !isOverlayOrSticker(c) &&
            now >= c.timelineStartMs &&
            now <= c.timelineStartMs + c.durationMs
        ) ||
        s.clips.find(
          (c) => c.trackId === 'track-v1' && (c.kind === 'video' || c.kind === 'image')
        ) ||
        s.clips.find((c) => (c.kind === 'video' || c.kind === 'image') && !isOverlayOrSticker(c))
      );
    };

    let targetClips: TimelineClip[] = selectedVisuals;
    // When clicking a LUT from Effects Library while an overlay/sticker (V2+) is selected,
    // route the LUT to the main footage on V1 instead of grading the bokeh overlay or sticker!
    if (
      options?.preferMainFootage &&
      (targetClips.length === 0 || targetClips.every((c) => isOverlayOrSticker(c)))
    ) {
      const main = findMainFootage();
      if (main) targetClips = [main];
    } else if (targetClips.length === 0) {
      const main = findMainFootage() || s.clips.find((c) => c.kind === 'video' || c.kind === 'image');
      if (main) targetClips = [main];
    }

    if (targetClips.length === 0) {
      s.pushToast('Add a video or image clip first to apply a 3D LUT.', 'info');
      return;
    }

    const targetIds = new Set(targetClips.map((c) => c.id));
    // Toggle off if user clicks the exact same already-active LUT from Effects Library
    const allAlreadyHaveSameLut =
      Boolean(lutPath) &&
      options?.preferMainFootage &&
      targetClips.every((c) => c.color.lutPath === lutPath);

    const nextLutPath = allAlreadyHaveSameLut ? undefined : lutPath || undefined;
    const resolvedName =
      nextLutPath
        ? lutName || nextLutPath.split(/[\\/]/).pop()?.replace(/\.cube$/i, '') || '3D LUT'
        : undefined;

    set({
      ...pushUndoSnapshot(s),
      clips: s.clips.map((c) => {
        if (!targetIds.has(c.id)) return c;
        if (!nextLutPath) {
          return { ...c, color: { ...c.color, lutPath: undefined, lutName: undefined } };
        }
        return {
          ...c,
          color: {
            ...c.color,
            enabled: true,
            look: 'none', // Prevent built-in look from double-grading on top of 3D LUT
            lutPath: nextLutPath,
            lutName: resolvedName,
          },
        };
      }),
    });

    const targetLabel =
      targetClips.length === 1 ? `"${targetClips[0].name}"` : `${targetClips.length} clips`;
    s.pushToast(
      nextLutPath
        ? `Applied 3D LUT "${resolvedName}" to ${targetLabel}`
        : `Cleared 3D LUT on ${targetLabel}`,
      'success'
    );
  },

  setSelectedClipTransition: (type, durationMs = 500) => {
    const s = get();
    let targetIds = new Set(
      s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []
    );
    if (targetIds.size === 0) {
      const now = getPlayheadMs();
      const under = s.clips.find(
        (c) =>
          (c.kind === 'video' || c.kind === 'image') &&
          now >= c.timelineStartMs &&
          now <= c.timelineStartMs + c.durationMs
      );
      if (!under) {
        s.pushToast('Select a video or image clip to apply a transition.', 'info');
        return;
      }
      targetIds = new Set([under.id]);
    }
    const eligibleCount = s.clips.filter(
      (c) => targetIds.has(c.id) && (c.kind === 'video' || c.kind === 'image')
    ).length;
    if (eligibleCount === 0) {
      s.pushToast('Transitions apply to Video & Image clips — use Fade In/Out on Adjustment Layers or Text', 'info');
      return;
    }
    const clampedDur = Math.max(100, Math.min(2500, Math.round(durationMs)));
    set({
      ...pushUndoSnapshot(s),
      clips: s.clips.map((c) => {
        if (!targetIds.has(c.id) || (c.kind !== 'video' && c.kind !== 'image')) return c;
        return {
          ...c,
          transitionIn:
            type === 'none'
              ? undefined
              : { type, durationMs: Math.min(clampedDur, Math.floor(c.durationMs * 0.8)) },
        };
      }),
    });
    s.pushToast(
      type === 'none'
        ? 'Removed clip transition'
        : `Applied "${type}" transition (${(clampedDur / 1000).toFixed(2)}s)`,
      'success'
    );
  },

  applySplitScreenLayout: (preset, options) => {
    const s = get();
    const now = getPlayheadMs();
    const selectedVisual = s.clips.filter(
      (c) => s.selectedClipIds.includes(c.id) && (c.kind === 'video' || c.kind === 'image')
    );
    const activeVisual =
      selectedVisual.length >= 2
        ? selectedVisual
        : s.clips.filter(
            (c) =>
              (c.kind === 'video' || c.kind === 'image') &&
              now >= c.timelineStartMs &&
              now <= c.timelineStartMs + c.durationMs
          );

    const targets = activeVisual.length > 0 ? activeVisual : selectedVisual;
    if (targets.length === 0) {
      s.pushToast('Select or stack 2+ visual clips on V1/V2 to apply Split-Screen.', 'info');
      return;
    }

    const faceBias = options?.faceAwareBias !== false ? 0.18 : 0;
    const borderW = options?.borderWidth ?? 4;
    const borderCol = options?.borderColor ?? '#0C0D0F';

    type Slot = Partial<ClipTransform>;
    const layouts: Record<SplitScreenPresetId, Slot[]> = {
      '2_side': [
        { scale: 1, boxScaleX: 0.5, boxScaleY: 1, x: -0.5, y: 0, fit: 'cover', cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0, borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
        { scale: 1, boxScaleX: 0.5, boxScaleY: 1, x: 0.5, y: 0, fit: 'cover', cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0, borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
      ],
      '2_stack': [
        { scale: 1, boxScaleX: 1, boxScaleY: 0.5, x: 0, y: -0.5, fit: 'cover', cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0, borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
        { scale: 1, boxScaleX: 1, boxScaleY: 0.5, x: 0, y: 0.5, fit: 'cover', cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0, borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
      ],
      '3_triptych': [
        { scale: 1, boxScaleX: 1 / 3, boxScaleY: 1, x: -2 / 3, y: 0, fit: 'cover', cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0, borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
        { scale: 1, boxScaleX: 1 / 3, boxScaleY: 1, x: 0, y: 0, fit: 'cover', cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0, borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
        { scale: 1, boxScaleX: 1 / 3, boxScaleY: 1, x: 2 / 3, y: 0, fit: 'cover', cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0, borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
      ],
      '3_grid': [
        { scale: 1, boxScaleX: 0.5, boxScaleY: 1, x: -0.5, y: 0, fit: 'cover', borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
        { scale: 1, boxScaleX: 0.5, boxScaleY: 0.5, x: 0.5, y: -0.5, fit: 'cover', borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
        { scale: 1, boxScaleX: 0.5, boxScaleY: 0.5, x: 0.5, y: 0.5, fit: 'cover', borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
      ],
      '4_grid': [
        { scale: 1, boxScaleX: 0.5, boxScaleY: 0.5, x: -0.5, y: -0.5, fit: 'cover', borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
        { scale: 1, boxScaleX: 0.5, boxScaleY: 0.5, x: 0.5, y: -0.5, fit: 'cover', borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
        { scale: 1, boxScaleX: 0.5, boxScaleY: 0.5, x: -0.5, y: 0.5, fit: 'cover', borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
        { scale: 1, boxScaleX: 0.5, boxScaleY: 0.5, x: 0.5, y: 0.5, fit: 'cover', borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
      ],
      pip_br: [
        { scale: 1, boxScaleX: undefined, boxScaleY: undefined, x: 0, y: 0, fit: 'cover', borderRadius: 0, borderWidth: 0 },
        { scale: 0.34, boxScaleX: undefined, boxScaleY: undefined, x: 0.56, y: 0.56, fit: 'cover', borderRadius: 24, borderWidth: Math.max(3, borderW), borderColor: '#FFFFFF', faceCropBias: faceBias },
      ],
      pip_tr: [
        { scale: 1, boxScaleX: undefined, boxScaleY: undefined, x: 0, y: 0, fit: 'cover', borderRadius: 0, borderWidth: 0 },
        { scale: 0.34, boxScaleX: undefined, boxScaleY: undefined, x: 0.56, y: -0.56, fit: 'cover', borderRadius: 24, borderWidth: Math.max(3, borderW), borderColor: '#FFFFFF', faceCropBias: faceBias },
      ],
    };

    const slots = layouts[preset];
    const trackOrder = new Map(s.tracks.map((t, i) => [t.id, i]));
    const orderedTargets = [...targets].sort(
      (a, b) => (trackOrder.get(b.trackId) ?? 0) - (trackOrder.get(a.trackId) ?? 0)
    );

    const patchMap = new Map<string, Slot>();
    orderedTargets.forEach((clip, idx) => {
      patchMap.set(clip.id, slots[idx % slots.length]);
    });

    set({
      ...pushUndoSnapshot(s),
      clips: s.clips.map((c) => {
        const slot = patchMap.get(c.id);
        return slot ? { ...c, transform: { ...c.transform, ...slot } } : c;
      }),
    });
    s.pushToast(
      `Applied Grid Layout (${preset.replace('_', ' ')}) with Face-Aware Bias to ${orderedTargets.length} clip${orderedTargets.length > 1 ? 's' : ''}`,
      'success'
    );
  },

  autoCutSelectedToBeats: (everyNthBeat = 2) => {
    const s = get();
    const beatMarkers = [...s.markers]
      .filter(m => m.beatSourceId || m.id.startsWith('beat-') || m.label.startsWith('\u2669'))
      .sort((a, b) => a.timeMs - b.timeMs);
    const usableMarkers = beatMarkers.length >= 2 ? beatMarkers : [...s.markers].sort((a, b) => a.timeMs - b.timeMs);
    if (usableMarkers.length < 2) {
      s.pushToast('Run Detect Beats first to create beat markers on the ruler.', 'info');
      return;
    }

    const step = Math.max(1, everyNthBeat);
    const cutPoints = usableMarkers.filter((_, idx) => idx % step === 0).map((m) => m.timeMs);
    if (cutPoints.length < 2) {
      s.pushToast('Not enough beat markers for this step size — try every 1st beat.', 'info');
      return;
    }

    const lockedTrackIds = new Set(s.tracks.filter((t) => t.locked).map((t) => t.id));
    const selectedVis = s.clips
      .filter((c) => s.selectedClipIds.includes(c.id) && (c.kind === 'video' || c.kind === 'image') && !lockedTrackIds.has(c.trackId))
      .sort((a, b) => a.timelineStartMs - b.timelineStartMs);
    const targetClips =
      selectedVis.length >= 2
        ? selectedVis
        : s.clips
            .filter((c) => (c.kind === 'video' || c.kind === 'image') && c.trackId === 'track-v1' && !lockedTrackIds.has(c.trackId))
            .sort((a, b) => a.timelineStartMs - b.timelineStartMs);

    if (targetClips.length === 0) {
      s.pushToast('Select 2+ unlocked visual clips (or place clips on V1) to Auto-Cut to Beats.', 'info');
      return;
    }

    const patchMap = new Map<string, { timelineStartMs: number; durationMs: number }>();
    targetClips.forEach((clip, idx) => {
      if (idx >= cutPoints.length - 1) return;
      const startMs = cutPoints[idx];
      const nextBeatMs = cutPoints[idx + 1];
      const beatDur = Math.max(150, nextBeatMs - startMs);
      const maxAvailableDur =
        clip.kind === 'image' || clip.loop
          ? beatDur
          : Math.max(150, Math.round((clip.sourceDurationMs - clip.sourceStartMs) / Math.max(0.25, clip.speed)));
      patchMap.set(clip.id, {
        timelineStartMs: startMs,
        durationMs: Math.min(beatDur, maxAvailableDur),
      });
    });

    if (!setTimeline({
      ...pushUndoSnapshot(s),
      clips: s.clips.map((c) => {
        const patch = patchMap.get(c.id);
        if (!patch) return c;
        const nextDur = patch.durationMs;
        return {
          ...c,
          ...patch,
          fadeInMs: Math.min(c.fadeInMs, Math.floor(nextDur * 0.5)),
          fadeOutMs: Math.min(c.fadeOutMs, Math.floor(nextDur * 0.5)),
          transitionIn: c.transitionIn
            ? { ...c.transitionIn, durationMs: Math.min(c.transitionIn.durationMs, Math.max(100, Math.floor(nextDur * 0.85))) }
            : undefined,
          keyframes: shiftAndClampKeyframes(c, 0, nextDur),
          ...sliceRamp(c, 0, nextDur),
        };
      }),
    })) return;
    s.pushToast(`Auto-cut ${patchMap.size} clip(s) onto every ${step === 1 ? '1st' : step === 2 ? '2nd' : '4th'} beat!`, 'success');
  },

  addEffectAssetToTimeline: (asset, options) => {
    const s = get();
    const existing = s.assets.find((a) => a.filePath === asset.filePath);
    const chosenAsset = existing || asset;
    if (!existing) {
      s.addAssets([asset]);
    }

    const curState = get();
    const startMs = Math.max(0, Math.round(options?.atMs ?? getPlayheadMs()));
    const dur = Math.max(400, chosenAsset.durationMs || 4000);
    const endMs = startMs + dur;
    const isAudio = chosenAsset.kind === 'audio';
    const preferredTrackId = options?.trackId || (isAudio ? 'track-a2' : 'track-v2');

    // Find an unoccupied overlay/audio track at [startMs, endMs] so stacked overlays,
    // stickers, and SFX NEVER collide invisibly on the same timeline row!
    const hasCollision = (trackId: string): boolean =>
      curState.clips.some(
        (c) =>
          c.trackId === trackId &&
          startMs + 20 < c.timelineStartMs + c.durationMs &&
          endMs - 20 > c.timelineStartMs
      );

    let nextTracks = curState.tracks;
    let targetTrack = preferredTrackId;

    if (isAudio) {
      // Candidate audio tracks: preferred (A2), then A3, A4... (skip A1 voice unless explicitly preferred)
      const audioTracks = curState.tracks.filter(
        (t) => t.type === 'audio' && !t.locked && (t.id !== 'track-a1' || preferredTrackId === 'track-a1')
      );
      const ordered = [
        ...audioTracks.filter((t) => t.id === preferredTrackId),
        ...audioTracks.filter((t) => t.id !== preferredTrackId),
      ];
      const free = ordered.find((t) => !hasCollision(t.id));
      if (free) {
        targetTrack = free.id;
      } else {
        const created = createNextTrackOfType(curState.tracks, 'audio', 'sfx');
        nextTracks = created.tracks;
        targetTrack = created.track.id;
      }
    } else {
      // Candidate overlay video tracks: V2, V3, V4... (ordered bottom-to-top, never V1 main footage!)
      const videoTracksBottomUp = curState.tracks
        .filter((t) => t.type === 'video' && !t.locked && (t.id !== 'track-v1' || preferredTrackId === 'track-v1'))
        .reverse();
      const ordered = [
        ...videoTracksBottomUp.filter((t) => t.id === preferredTrackId),
        ...videoTracksBottomUp.filter((t) => t.id !== preferredTrackId),
      ];
      const free = ordered.find((t) => !hasCollision(t.id));
      if (free) {
        targetTrack = free.id;
      } else {
        const created = createNextTrackOfType(curState.tracks, 'video', 'overlay');
        nextTracks = created.tracks;
        targetTrack = created.track.id;
      }
    }

    const clipId = makeId('efx');
    const newClip: TimelineClip = {
      id: clipId,
      trackId: targetTrack,
      assetId: chosenAsset.id,
      kind: chosenAsset.kind,
      name: chosenAsset.name,
      timelineStartMs: startMs,
      durationMs: dur,
      sourceStartMs: 0,
      sourceDurationMs: dur,
      speed: 1,
      ...(options?.loop ? { loop: true } : {}),
      volume: isAudio ? 0.85 : 0,
      muted: !isAudio,
      fadeInMs: 0,
      fadeOutMs: 0,
      voiceEnhance: false,
      audioFx: { ...DEFAULT_AUDIO_FX },
      transform: {
        ...DEFAULT_TRANSFORM,
        blendMode: options?.blendMode || 'normal',
        scale: options?.scale ?? 1,
        fit: options?.fit ?? 'cover',
      },
      color: { ...DEFAULT_COLOR },
    };

    const trackLabel =
      nextTracks.find((t) => t.id === targetTrack)?.shortLabel ||
      targetTrack.replace('track-', '').toUpperCase();

    set((st) => ({
      ...pushUndoSnapshot(st),
      tracks: nextTracks,
      clips: [...st.clips, newClip],
      selectedClipId: clipId,
      selectedClipIds: [clipId],
    }));
    s.pushToast(
      `Stacked "${chosenAsset.name}" on ${trackLabel}${options?.blendMode && options.blendMode !== 'normal' ? ` (${options.blendMode})` : ''}`,
      'success'
    );
  },

  toggleTranscriptWordDeleted: (wordId) =>
    set((s) => ({
      transcriptWords: s.transcriptWords.map((w) =>
        w.id === wordId ? { ...w, deleted: !w.deleted } : w
      ),
    })),

  markAllFillerWordsDeleted: () => {
    const s = get();
    let count = 0;
    const next = s.transcriptWords.map((w) => {
      if (w.isFiller && !w.deleted) {
        count++;
        return { ...w, deleted: true };
      }
      return w;
    });
    set({ transcriptWords: next });
    return count;
  },

  applyTranscriptCuts: () => {
    const s = get();
    const deleted = s.transcriptWords.filter((w) => w.deleted);
    if (deleted.length === 0) return 0;

    const byClip = new Map<string, Array<{ startMs: number; endMs: number }>>();
    for (const w of deleted) {
      const clip = s.clips.find((c) => c.id === w.clipId);
      if (!clip) continue;
      const srcStart = clip.sourceStartMs + sourceOffsetMs(clip, w.startMs - clip.timelineStartMs);
      const srcEnd = clip.sourceStartMs + sourceOffsetMs(clip, w.endMs - clip.timelineStartMs);
      const arr = byClip.get(clip.id) ?? [];
      arr.push({ startMs: srcStart, endMs: srcEnd });
      byClip.set(clip.id, arr);
    }

    let totalRemoved = 0;
    for (const [cid, ranges] of byClip.entries()) {
      totalRemoved += get().applySilenceCutsToClip(cid, ranges);
    }

    set((st) => ({ transcriptWords: st.transcriptWords.filter((w) => !w.deleted) }));
    return totalRemoved;
  },

  generateCaptionsFromTranscript: (preset, maxWordsPerCaption = 4, sourceIds) => {
    const s = get();
    const media = new Map(s.clips.filter(c => c.kind === 'video' || c.kind === 'audio').map(c => [c.id, c]));
    const sources = sourceIds ?? new Set(media.keys());
    const transcriptWords = sourceIds ? s.transcriptWords : s.transcriptWords.flatMap(w => {
      const clip = media.get(w.clipId);
      if (!clip || !sources.has(w.clipId)) return [w];
      const aligned = projectWord(w, clip, clip);
      return aligned ? [aligned] : [];
    }).sort((a,b) => a.startMs - b.startMs);
    const active = transcriptWords.filter(w => !w.deleted && sources.has(w.clipId))
      .sort((a, b) => a.clipId.localeCompare(b.clipId) || a.startMs - b.startMs);
    if (active.length === 0) {
      s.pushToast('Run Groq Subtitles first to generate captions.', 'info');
      return;
    }

    // Recordme-grade smart phrase/pause/punctuation grouping (supports English, Hindi '।', Hinglish, Lyrics)
    const maxW = Math.max(1, Math.min(8, Math.round(maxWordsPerCaption)));
    const previous = new Map<string, ClipTextStyle>();
    for (const c of s.clips) {
      if (c.captionSourceId && c.textStyle && !previous.has(c.captionSourceId)) previous.set(c.captionSourceId, c.textStyle);
    }
    const rawCues: Array<{
      sourceId: string;
      startMs: number;
      endMs: number;
      text: string;
      words: Array<{ word: string; startMs: number; endMs: number }>;
    }> = [];
    let bucket: TranscriptWord[] = [];

    const flush = () => {
      if (bucket.length === 0) return;
      const startMs = bucket[0].startMs;
      const endMs = Math.max(startMs + 280, ...bucket.map(w => w.endMs));
      const text = bucket
        .map((w) => w.word)
        .join(' ')
        .replace(/\s+([,.;!?।])/g, '$1')
        .trim();
      if (text) {
        const prior = rawCues.at(-1);
        if (prior?.sourceId === bucket[0].clipId && prior.startMs === startMs) {
          // Some recognizers assign the same onset to multiple words.
          prior.text += ' ' + text;
          prior.endMs = Math.max(prior.endMs, endMs);
          prior.words.push(...bucket.map(({ word, startMs, endMs }) => ({ word, startMs, endMs })));
          bucket = [];
          return;
        }
        rawCues.push({
          sourceId: bucket[0].clipId,
          startMs,
          endMs,
          text,
          words: bucket.map((w) => ({
            word: w.word,
            startMs: w.startMs,
            endMs: w.endMs,
          })),
        });
      }
      bucket = [];
    };

    for (let i = 0; i < active.length; i++) {
      const cur = active[i];
      const prev = bucket[bucket.length - 1];
      const gapMs = prev ? cur.startMs - prev.endMs : 0;
      const spanMs = bucket.length > 0 ? cur.endMs - bucket[0].startMs : 0;
      const prevEndsSentence = prev ? /[.!?।|]$/.test(prev.word) : false;
      const prevHasClauseBreak = prev ? /[,;:]$/.test(prev.word) && bucket.length >= (cur.lyric ? 2 : 3) : false;
      // Keep a held note with its phrase. Avoid leaving one word on its own
      // when splitting a long lyric line at the requested word limit.
      const next = active[i+1], after = active[i+2];
      const lastPair = cur.lyric && maxW >= 3 && bucket.length === maxW - 1 &&
        next?.clipId === cur.clipId && !next.lineStart && next.startMs - cur.endMs <= 650 &&
        !/[,;:.!?।]$/.test(cur.word) &&
        (!after || after.clipId !== cur.clipId || after.lineStart || after.startMs - next.endMs > 650 || /[,;:.!?।]$/.test(next.word));

      if (
        bucket.length > 0 &&
        (prev?.clipId !== cur.clipId || bucket.length >= maxW ||
          gapMs > (cur.lyric ? 650 : 480) ||
          (cur.lyric ? cur.lineStart || lastPair || (cur.startMs - bucket[0].startMs > 6500 && bucket.length >= 2) : spanMs > 3400) ||
          prevEndsSentence ||
          prevHasClauseBreak)
      ) {
        flush();
      }
      bucket.push(cur);
    }
    flush();

    // Prevent consecutive cue overlap on T1 while preserving exact spoken start times
    const captionClips: TimelineClip[] = rawCues.map((cue, idx) => {
      const style = preset ? CAPTION_PRESETS[preset] : previous.get(cue.sourceId) ?? CAPTION_PRESETS.minimal;
      const source = media.get(cue.sourceId)!;
      const nextCue = rawCues[idx + 1];
      // Apply the next onset AFTER the minimum reading time. A short cue
      // must never force a new text track on the same source.
      const limit = nextCue?.sourceId === cue.sourceId ? nextCue.startMs : Infinity;
      const durationMs = Math.min(cue.endMs, limit, source.timelineStartMs + source.durationMs) - cue.startMs;
      return {
        id: makeId('cap'),
        captionSourceId: cue.sourceId,
        captionOriginalText: cue.text,
        trackId: 'track-t1',
        assetId: null,
        kind: 'text',
        name: cue.text.slice(0, 26),
        timelineStartMs: cue.startMs,
        durationMs,
        sourceStartMs: 0,
        sourceDurationMs: durationMs,
        speed: 1,
        volume: 1,
        muted: true,
        fadeInMs: 0,
        fadeOutMs: 0,
        voiceEnhance: false,
        audioFx: { ...DEFAULT_AUDIO_FX },
        transform: { ...DEFAULT_TRANSFORM },
        color: { ...DEFAULT_COLOR },
        textStyle: { ...style, text: cue.text, words: cue.words.map(w => ({
          ...w, endMs: Math.min(w.endMs, cue.startMs + durationMs),
        })) },
      };
    });

    const refreshed = new Set(active.map(w => w.clipId));
    const kept = s.clips.filter(c => !c.captionSourceId || !refreshed.has(c.captionSourceId)
      || c.captionOriginalText !== c.textStyle?.text || c.disabled || s.tracks.some(t => t.id === c.trackId && (t.locked || t.hidden)));
    let tracks = s.tracks;
    const protectedCues = kept.filter(c => c.captionSourceId);
    const placed: string[] = [];
    // Keep both transcripts, but display a shared line only once when songs overlap.
    let recent: TimelineClip[] = [];
    for (const cue of captionClips.sort((a,b) => a.timelineStartMs - b.timelineStartMs)) {
      if (!(cue.durationMs > 0)) continue;
      if (protectedCues.some(c => c.captionSourceId === cue.captionSourceId && c.timelineStartMs < cue.timelineStartMs + cue.durationMs
          && c.timelineStartMs + c.durationMs > cue.timelineStartMs)) continue;
      recent = recent.filter(c => c.timelineStartMs + c.durationMs > cue.timelineStartMs);
      const concurrent = [...recent, ...protectedCues.filter(c => !c.disabled &&
        c.timelineStartMs < cue.timelineStartMs + cue.durationMs && c.timelineStartMs + c.durationMs > cue.timelineStartMs &&
        tracks.some(t => t.id === c.trackId && !t.hidden))];
      const normalize = (text: string) => text.normalize().toLowerCase().replace(/[\p{P}\s]+/gu, ' ').trim();
      const key = normalize(cue.captionOriginalText!);
      if (key && concurrent.some(c => c.captionSourceId !== cue.captionSourceId &&
          Math.abs(cue.timelineStartMs - c.timelineStartMs) < 300 && normalize(c.textStyle?.text ?? '') === key)) continue;
      // Different simultaneous lines need separate positions as well as separate tracks.
      for (let y = cue.textStyle!.yPos; y >= 0.08; y -= 0.14) {
        if (concurrent.every(c => !c.textStyle || Math.abs(c.textStyle.yPos - y) > 0.12)) {
          cue.textStyle!.yPos = y;
          break;
        }
      }
      recent.push(cue);
      let track = [...tracks].reverse().find(t => t.type === 'text' && !t.locked && !t.hidden &&
        !hasOverlapOnTrack(kept, t.id, cue.timelineStartMs, cue.durationMs));
      if (!track) {
        const created = createNextTrackOfType(tracks, 'text');
        track = created.track;
        tracks = created.tracks;
      }
      kept.push({ ...cue, trackId: track.id });
      placed.push(cue.id);
    }
    set({
      ...(sourceIds ? {} : pushUndoSnapshot(s)),
      tracks, clips: kept, transcriptWords, selectedClipId: placed[0] ?? null, selectedClipIds: placed,
    });
    s.pushToast(`Placed ${placed.length} captions. Existing manual edits preserved.`, 'success');
  },

  undo: () =>
    set((s) => {
      if (s.undoStack.length === 0) return s;
      const prev = s.undoStack[s.undoStack.length - 1];
      const current = cloneSnapshot(s);
      return {
        ...prev,
        assets: restoreAssetPreviews(prev.assets, s.assets),
        undoStack: s.undoStack.slice(0, -1),
        redoStack: [...s.redoStack.slice(-49), current],
      };
    }),

  redo: () =>
    set((s) => {
      if (s.redoStack.length === 0) return s;
      const next = s.redoStack[s.redoStack.length - 1];
      const current = cloneSnapshot(s);
      return {
        ...next,
        assets: restoreAssetPreviews(next.assets, s.assets),
        redoStack: s.redoStack.slice(0, -1),
        undoStack: [...s.undoStack.slice(-49), current],
      };
    }),

  resetProject: () => {
    setPlayheadClock(0);
    set({
      projectId: makeId('project'),
      projectName: 'Untitled Cut',
      projectPosterDataUrl: null,
      assets: [],
      tracks: INITIAL_TRACKS,
      clips: [],
      markers: [],
      transcriptWords: [],
      clipboardClips: [],
      clipboardWords: [],
      masterAudio: { ...DEFAULT_MASTER_AUDIO },
      selectedClipId: null,
      selectedClipIds: [],
      playheadMs: 0,
      inPointMs: null,
      outPointMs: null,
      loopInOut: false,
      playbackRate: 1,
      isPlaying: false,
      pasteAttributesModalOpen: false,
      undoStack: [],
      redoStack: [],
      currentProjectPath: null,
      lastSavedText: 'New project',
    });
  },

  getTimelineDurationMs: () => {
    const clips = get().clips;
    if (clips.length === 0) return 0;
    return clips.reduce((max, c) => Math.max(max, c.timelineStartMs + c.durationMs), 0);
  },

  getProjectPayload: () => projectPayload(get()),

  loadProjectJson: (json) => {
    try {
      const parsed = JSON.parse(json) as Partial<ProjectPayload>;
      if (!parsed || !Array.isArray(parsed.clips) || !Array.isArray(parsed.tracks)) return false;
      const loadedAspect: AspectRatioId = parsed.aspectRatio || '9:16';
      const fallbackDims =
        loadedAspect === '16:9'
          ? { w: 1920, h: 1080 }
          : loadedAspect === '1:1'
            ? { w: 1080, h: 1080 }
            : loadedAspect === '4:5'
              ? { w: 1080, h: 1350 }
              : { w: 1080, h: 1920 };
      const firstVisual = (parsed.assets || []).find(
        (a) => (a.kind === 'video' || a.kind === 'image') && a.width > 0 && a.height > 0
      );
      let loadedNativeW = fallbackDims.w;
      let loadedNativeH = fallbackDims.h;
      if (Number.isInteger(parsed.nativeWidth) && Number.isInteger(parsed.nativeHeight)
          && parsed.nativeWidth! > 0 && parsed.nativeHeight! > 0) {
        loadedNativeW = parsed.nativeWidth!;
        loadedNativeH = parsed.nativeHeight!;
      } else if (firstVisual && Math.abs(firstVisual.width / firstVisual.height - fallbackDims.w / fallbackDims.h) < 0.01) {
        loadedNativeW = firstVisual.width;
        loadedNativeH = firstVisual.height;
      }
      const sourceIds = new Set(parsed.clips.filter(c => c.kind === 'audio' || c.kind === 'video').map(c => c.id));
      const words = Array.isArray(parsed.transcriptWords) ? parsed.transcriptWords.filter(w =>
        w && sourceIds.has(w.clipId) && typeof w.word === 'string' && typeof w.id === 'string'
          && Number.isFinite(w.startMs) && Number.isFinite(w.endMs) && w.endMs >= w.startMs) : [];
      setPlayheadClock(0);
      set({
        projectId: parsed.projectId || makeId('project'),
        projectPosterDataUrl: typeof parsed.posterDataUrl === 'string' && parsed.posterDataUrl ? parsed.posterDataUrl : null,
        transcriptWords: words,
        projectName: parsed.name || 'Imported Project',
        aspectRatio: loadedAspect,
        nativeWidth: loadedNativeW,
        nativeHeight: loadedNativeH,
        fps: parsed.fps || 30,
        bgColor: parsed.bgColor || '#08090B',
        pasteAttributesModalOpen: false,
        assets: (parsed.assets || []).map((a) => {
          const filePath = typeof a.filePath === 'string' ? a.filePath : '';
          const fallbackUrl = filePath ? `sdc-media://local/?path=${encodeURIComponent(filePath)}` : '';
          const mediaUrl = typeof a.mediaUrl === 'string' && a.mediaUrl.trim() ? a.mediaUrl : fallbackUrl;
          const previewUrl =
            typeof a.previewUrl === 'string' && a.previewUrl.trim()
              ? a.previewUrl
              : mediaUrl || undefined;
          return {
            ...a,
            mediaUrl,
            ...(previewUrl ? { previewUrl } : {}),
            filmstripDataUrls: a.filmstripDataUrls || (a.thumbnailDataUrl ? [a.thumbnailDataUrl] : []),
          };
        }),
        tracks:
          parsed.tracks.length > 0
            ? parsed.tracks.map((t) => ({
                volume: 1,
                pan: 0,
                autoDuck: false,
                duckAmountDb: -10,
                ...t,
              }))
            : INITIAL_TRACKS,
        masterAudio: { ...DEFAULT_MASTER_AUDIO, ...(parsed.masterAudio || {}) },
        clips: parsed.clips.map((c) => ({
          ...c,
          pitchLock: c.pitchLock ?? true,
          audioFx: { ...DEFAULT_AUDIO_FX, ...(c.audioFx || {}) },
          transform: { ...DEFAULT_TRANSFORM, ...c.transform },
          color: { ...DEFAULT_COLOR, ...c.color },
        })),
        markers: parsed.markers || [],
        inPointMs: parsed.inPointMs ?? null,
        outPointMs: parsed.outPointMs ?? null,
        selectedClipId: parsed.clips[0]?.id ?? null,
        selectedClipIds: parsed.clips[0]?.id ? [parsed.clips[0].id] : [],
        playheadMs: 0,
        loopInOut: false,
        playbackRate: 1,
        clipboardClips: [],
        clipboardWords: [],
        isPlaying: false,
        undoStack: [],
        redoStack: [],
        lastSavedText: 'Loaded',
      });
      return true;
    } catch {
      return false;
    }
  },
}));

// Monitor pins and the single-frame preview belong to exactly one clip.
useEditorStore.subscribe((state, previous) => {
  if (state.projectId !== previous.projectId || state.selectedClipId !== previous.selectedClipId) {
    if (state.smartMaskPickMode || state.smartMaskPoints.length || state.smartMaskPreviewDataUrl) {
      useEditorStore.setState({ smartMaskPickMode: false, smartMaskPoints: [], smartMaskPreviewDataUrl: null });
    }
  }
});

// Capture the media and edit before an async operation. Never write to a later selection.
export function captureMaskTarget(clip: TimelineClip) {
  const initial = useEditorStore.getState();
  const file = initial.assets.find(a => a.id === clip.assetId)?.filePath;
  return (patch: Partial<ClipMask>): boolean => {
    const state = useEditorStore.getState();
    const current = state.clips.find(c => c.id === clip.id);
    if (state.projectId !== initial.projectId || !current || current.assetId !== clip.assetId ||
        state.assets.find(a => a.id === current.assetId)?.filePath !== file ||
        state.tracks.find(t => t.id === current.trackId)?.locked ||
        current.sourceStartMs !== clip.sourceStartMs || current.durationMs !== clip.durationMs ||
        current.speed !== clip.speed || current.speedCurve !== clip.speedCurve ||
        current.speedCurvePoints !== clip.speedCurvePoints || current.curveWindow !== clip.curveWindow ||
        current.mask !== clip.mask) return false;
    state.updateClip(clip.id, {
      mask: { ...DEFAULT_MASK, ...current.mask, shape: 'matte', matteOffsetMs: 0, maskMode: 'luma',
        alignBlendMode: 'none', smartMaskEngine: undefined, smartMaskPrompt: undefined, ...patch },
    });
    if (state.selectedClipId === clip.id) {
      state.clearSmartMaskPoints();
      state.setSmartMaskPickMode(false);
    }
    return true;
  };
}
