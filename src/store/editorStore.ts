import { sliceRamp, sourceOffsetMs, timelineOffsetMs } from '../../shared/speedCurves';
import { create } from 'zustand';
import { getPlayheadMs, setPlayheadClock } from '../engine/playheadClock';
import {
  evaluateClipTransform,
  evaluateClipVolume,
  getKeyframeAtTime,
  shiftAndClampKeyframes,
  splitKeyframesAt,
} from '../../shared/keyframes';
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
  type BlendModeId,
  type CaptionPresetId,
  type CaptionWord,
  type ClipAnimation,
  type ClipAudioFx,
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
  type MediaAsset,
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
};

/**
 * Extracts only the visual look of a caption preset so switching styles
 * (Minimal / Bold / Karaoke / Neon / Cinema) preserves the user's custom
 * Y Position, Font Size, Alignment, and Font Family!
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
  copiedAttributes: CopiedClipAttributes | null;
  pasteAttributesModalOpen: boolean;
  undoStack: HistorySnapshot[];
  redoStack: HistorySnapshot[];
  toasts: ToastItem[];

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
    updates: Array<{ clipId: string; color?: Partial<ClipColor>; videoFx?: Partial<ClipVideoFx> }>
  ) => string[];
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
  trimClipLeft: (clipId: string, newStartMs: number, pushHistory?: boolean) => void;
  trimClipRight: (clipId: string, newDurationMs: number, pushHistory?: boolean) => void;
  updateClip: (clipId: string, patch: Partial<TimelineClip>, pushHistory?: boolean) => void;
  updateClipTransform: (clipId: string, patch: Partial<ClipTransform>) => void;
  updateClipColor: (clipId: string, patch: Partial<ClipColor>) => void;
  updateClipAudioFx: (clipId: string, patch: Partial<ClipAudioFx>) => void;
  updateClipTextStyle: (clipId: string, patch: Partial<ClipTextStyle>) => void;
  updateSelectedClips: (patch: Partial<TimelineClip>, pushHistory?: boolean) => void;
  updateSelectedTransform: (patch: Partial<ClipTransform>) => void;
  updateSelectedColor: (patch: Partial<ClipColor>) => void;
  updateSelectedAudioFx: (patch: Partial<ClipAudioFx>) => void;
  updateSelectedVideoFx: (patch: Partial<ClipVideoFx>) => void;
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
  setSelectedClipsDuration: (durationMs: number, ripple?: boolean) => void;
  autoFitAudioClipToTimeline: (clipId: string, mode?: 'trim_loop' | 'stretch') => void;
  slipClipSource: (clipId: string, newSourceStartMs: number, pushHistory?: boolean) => void;
  slideClipBetweenNeighbors: (clipId: string, newStartMs: number, pushHistory?: boolean) => void;
  applyTranslatedCaptions: (translations: Array<{ id: string; text: string }>, targetLabel: string) => number;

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
    options?: { trackId?: string; blendMode?: BlendModeId; scale?: number; fit?: 'cover' | 'contain' }
  ) => void;

  generateDemoTranscriptForClip: (clipId: string) => void;
  setTranscriptWordsFromGroq: (
    clipId: string,
    words: GroqTranscribeWord[],
    preset?: CaptionPresetId,
    maxWordsPerCaption?: number
  ) => void;
  buildSrtContent: () => string;
  toggleTranscriptWordDeleted: (wordId: string) => void;
  markAllFillerWordsDeleted: () => number;
  applyTranscriptCuts: () => number;
  generateCaptionsFromTranscript: (preset?: CaptionPresetId, maxWordsPerCaption?: number, sourceId?: string) => void;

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

function retimeClipsAndLyricsForSpeed(
  clips: TimelineClip[],
  transcriptWords: TranscriptWord[],
  speedTargets: Array<{ clip: TimelineClip; newSpeed: number }>,
  syncCaptions: boolean
): { clips: TimelineClip[]; transcriptWords: TranscriptWord[] } {
  if (speedTargets.length === 0) return { clips, transcriptWords };

  const targetMap = new Map(speedTargets.map((t) => [t.clip.id, t]));
  const speedZones = speedTargets.map(({ clip, newSpeed }) => ({
    clipId: clip.id,
    anchor: clip.timelineStartMs,
    oldEnd: clip.timelineStartMs + clip.durationMs,
    ratio: clip.speed / newSpeed,
  }));

  const nextClips = clips.map((c) => {
    const hit = targetMap.get(c.id);
    if (hit) {
      const clampedSpeed = hit.newSpeed;
      const ratio = c.speed / clampedSpeed;
      const newDur = Math.max(35, Math.round((c.durationMs * c.speed) / clampedSpeed));
      return {
        ...c,
        speed: clampedSpeed,
        durationMs: newDur,
        keyframes: scaleClipKeyframesByRatio(c.keyframes, ratio, newDur),
      };
    }

    if (syncCaptions && c.kind === 'text') {
      const mid = c.timelineStartMs + c.durationMs * 0.5;
      const zone = speedZones.find((z) => mid >= z.anchor - 40 && mid <= z.oldEnd + 40);
      if (zone) {
        const nextStart = Math.max(0, Math.round(zone.anchor + (c.timelineStartMs - zone.anchor) * zone.ratio));
        const nextDur = Math.max(60, Math.round(c.durationMs * zone.ratio));
        const nextWords = c.textStyle?.words?.map((w) => {
          const ws = Math.max(0, Math.round(zone.anchor + (w.startMs - zone.anchor) * zone.ratio));
          const we = Math.max(ws + 40, Math.round(zone.anchor + (w.endMs - zone.anchor) * zone.ratio));
          return { ...w, startMs: ws, endMs: we };
        });
        return {
          ...c,
          timelineStartMs: nextStart,
          durationMs: nextDur,
          sourceDurationMs: nextDur,
          textStyle: c.textStyle
            ? {
                ...c.textStyle,
                ...(nextWords ? { words: nextWords } : {}),
              }
            : undefined,
        };
      }
    }
    return c;
  });

  const nextTranscript = syncCaptions
    ? transcriptWords.map((w) => {
        const zone = speedZones.find((z) => z.clipId === w.clipId);
        if (!zone) return w;
        const ws = Math.max(0, Math.round(zone.anchor + (w.startMs - zone.anchor) * zone.ratio));
        const we = Math.max(ws + 40, Math.round(zone.anchor + (w.endMs - zone.anchor) * zone.ratio));
        return { ...w, startMs: ws, endMs: we };
      })
    : transcriptWords;

  return { clips: nextClips, transcriptWords: nextTranscript };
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
  };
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
  copiedAttributes: null,
  pasteAttributesModalOpen: false,
  undoStack: [],
  redoStack: [],
  toasts: [],

  setProjectName: (projectName) => set({ projectName }),
  setAspectRatio: (aspectRatio) => set({ aspectRatio }),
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
      aspectRatio,
      nativeWidth: dims.w,
      nativeHeight: dims.h,
      fps: fps || 30,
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
    }));
    return entries.length;
  },

  removeAsset: (assetId) =>
    set((s) => {
      const remaining = s.clips.filter((c) => c.assetId !== assetId);
      const validIds = new Set(remaining.map((c) => c.id));
      const nextIds = s.selectedClipIds.filter((id) => validIds.has(id));
      return {
        ...pushUndoSnapshot(s),
        assets: s.assets.filter((a) => a.id !== assetId),
        clips: remaining,
        transcriptWords: s.transcriptWords.filter(w => validIds.has(w.clipId)),
        selectedClipIds: nextIds,
        selectedClipId: nextIds[nextIds.length - 1] ?? null,
      };
    }),

  addAssetToTimeline: (assetId, preferredTrackId, atMs) => {
    const s = get();
    const asset = s.assets.find((a) => a.id === assetId);
    if (!asset) return;

    const targetTrackId =
      preferredTrackId ||
      (asset.kind === 'audio' ? 'track-a2' : asset.kind === 'image' ? 'track-v2' : 'track-v1');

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
    const byId = new Map<string, { color?: Partial<ClipColor>; videoFx?: Partial<ClipVideoFx> }>();
    for (const u of updates) {
      const prev = byId.get(u.clipId) || {};
      byId.set(u.clipId, {
        color: u.color ? { ...(prev.color || {}), ...u.color } : prev.color,
        videoFx: u.videoFx ? { ...(prev.videoFx || {}), ...u.videoFx } : prev.videoFx,
      });
    }
    const updatedIds: string[] = [];
    const nextClips = s.clips.map((c) => {
      const u = byId.get(c.id);
      if (!u || (c.kind !== 'video' && c.kind !== 'image' && c.kind !== 'adjustment')) return c;
      updatedIds.push(c.id);
      return {
        ...c,
        ...(u.color ? { color: { ...c.color, enabled: true, ...u.color } } : {}),
        ...(u.videoFx ? { videoFx: { ...(c.videoFx || {}), ...u.videoFx } } : {}),
      };
    });
    if (updatedIds.length > 0) {
      set({ ...pushUndoSnapshot(s), clips: nextClips });
    }
    return updatedIds;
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
    set({
      ...pushUndoSnapshot(s),
      clips: remainingClips,
      markers: nextMarkers,
      assets: nextAssets,
      transcriptWords: s.transcriptWords.filter((w) => validClipIds.has(w.clipId)),
      selectedClipIds: s.selectedClipIds.filter((id) => validClipIds.has(id)),
      selectedClipId: s.selectedClipId && validClipIds.has(s.selectedClipId) ? s.selectedClipId : null,
      ...(remainingClips.length === 0 ? { playheadMs: 0, inPointMs: null, outPointMs: null } : {}),
    });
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
      durationMs: Math.min(srcClip.durationMs, Math.max(100, Math.round(asset.durationMs / Math.max(0.25, srcClip.speed)))),
      sourceStartMs: Math.min(srcClip.sourceStartMs, Math.max(0, asset.durationMs - 100)),
      sourceDurationMs: asset.durationMs,
      speed: srcClip.speed,
      pitchLock: srcClip.pitchLock ?? true,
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
      ((clip.kind === 'video' || clip.kind === 'image') && type === 'video');
    if (!validKind) return null;

    const { track, tracks } = createNextTrackOfType(s.tracks, type);
    const clampedStart = Math.max(0, Math.round(newStartMs));
    set({
      ...(pushHistory ? pushUndoSnapshot(s) : {}),
      tracks,
      clips: s.clips.map((c) =>
        c.id === clipId ? { ...c, timelineStartMs: clampedStart, trackId: track.id } : c
      ),
    });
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
    set({
      ...pushUndoSnapshot(s),
      tracks: s.tracks.filter((t) => t.id !== trackId),
      clips: remainingClips,
      selectedClipIds: nextSelIds,
      selectedClipId: nextSelIds[nextSelIds.length - 1] ?? null,
    });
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

  applyPlannedClips: (clips) => set(s => ({ ...pushUndoSnapshot(s), clips })),
  commitHistorySnapshot: () => set((s) => ({ ...pushUndoSnapshot(s) })),

  moveClip: (clipId, newStartMs, newTrackId, pushHistory = false) =>
    set((s) => {
      const clip = s.clips.find((c) => c.id === clipId);
      if (!clip) return s;
      const targetTrack = s.tracks.find((t) => t.id === (newTrackId || clip.trackId));
      if (!targetTrack || targetTrack.locked) return s;

      const validTrack =
        (clip.kind === 'text' && targetTrack.type === 'text') ||
        (clip.kind === 'audio' && targetTrack.type === 'audio') ||
        ((clip.kind === 'video' || clip.kind === 'image') && targetTrack.type === 'video');

      const finalTrackId = validTrack ? targetTrack.id : clip.trackId;
      let clampedStart = Math.max(0, Math.round(newStartMs));

      // Prevent silent invisible overlap on video/text tracks by snapping cleanly to neighbors.
      // For AUDIO tracks, allow controlled overlap up to 75% of the shorter clip to enable Automatic Equal-Power Crossfades!
      const siblings = s.clips.filter((c) => c.id !== clipId && c.trackId === finalTrackId);
      for (const sib of siblings) {
        const sibEnd = sib.timelineStartMs + sib.durationMs;
        const myEnd = clampedStart + clip.durationMs;
        const overlaps = clampedStart < sibEnd && myEnd > sib.timelineStartMs;
        if (overlaps) {
          if (clip.kind === 'audio' && sib.kind === 'audio') {
            const ovStart = Math.max(clampedStart, sib.timelineStartMs);
            const ovEnd = Math.min(myEnd, sibEnd);
            const ovDur = ovEnd - ovStart;
            const maxAllowedOv = Math.round(Math.min(clip.durationMs, sib.durationMs) * 0.75);
            const isNested =
              (clampedStart >= sib.timelineStartMs && myEnd <= sibEnd) ||
              (sib.timelineStartMs >= clampedStart && sibEnd <= myEnd);
            if (!isNested && ovDur <= maxAllowedOv) {
              continue; // Allow clean crossfade overlap!
            }
          }
          const snapBefore = sib.timelineStartMs - clip.durationMs;
          const snapAfter = sibEnd;
          if (snapBefore >= 0 && Math.abs(clampedStart - snapBefore) < Math.abs(clampedStart - snapAfter)) {
            clampedStart = snapBefore;
          } else {
            clampedStart = snapAfter;
          }
        }
      }

      return {
        ...(pushHistory ? pushUndoSnapshot(s) : {}),
        clips: s.clips.map((c) =>
          c.id === clipId ? { ...c, timelineStartMs: clampedStart, trackId: finalTrackId } : c
        ),
      };
    }),

  moveClipsBatch: (moves) =>
    set((s) => {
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
            ((c.kind === 'video' || c.kind === 'image') && targetTrack.type === 'video');
          return {
            ...c,
            timelineStartMs: Math.max(0, Math.round(mv.newStartMs)),
            trackId: validTrack ? targetTrack.id : c.trackId,
          };
        }),
      };
    }),

  trimClipLeft: (clipId, newStartMs, pushHistory = false) =>
    set((s) => {
      const clip = s.clips.find((c) => c.id === clipId);
      if (!clip) return s;
      const endMs = clip.timelineStartMs + clip.durationMs;
      const maxStart = endMs - 35;
      let targetStart = Math.max(0, Math.min(maxStart, Math.round(newStartMs)));
      let deltaMs = targetStart - clip.timelineStartMs;
      let nextSourceStart = clip.sourceStartMs + deltaMs * clip.speed;
      if (clip.kind !== 'image' && clip.kind !== 'text' && clip.kind !== 'adjustment' && nextSourceStart < 0) {
        const clampedDelta = -clip.sourceStartMs / clip.speed;
        targetStart = Math.round(clip.timelineStartMs + clampedDelta);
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
    }),

  trimClipRight: (clipId, newDurationMs, pushHistory = false) =>
    set((s) => {
      const clip = s.clips.find((c) => c.id === clipId);
      if (!clip) return s;
      const maxMediaDur =
        clip.kind === 'image' || clip.kind === 'text' || clip.kind === 'adjustment'
          ? 600_000
          : Math.max(35, Math.round((clip.sourceDurationMs - clip.sourceStartMs) / clip.speed));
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
    }),

  updateClip: (clipId, patch, pushHistory = true) =>
    set((s) => {
      const clip = s.clips.find((c) => c.id === clipId);
      if (!clip) return s;
      if (patch.speedCurve !== undefined && patch.speedCurve !== clip.speedCurve) patch = { ...patch, curveWindow: undefined };
      const normalizedPatch: Partial<TimelineClip> =
        patch.speed !== undefined
          ? { ...patch, speed: Math.max(0.25, Math.min(8, patch.speed)) }
          : patch;
      const baseClips = s.clips.map((c) => (c.id === clipId ? { ...c, ...normalizedPatch } : c));
      let nextClips = baseClips;
      let nextTranscript = s.transcriptWords;
      // Only auto-retime durationMs when speed changed WITHOUT an explicit durationMs override
      // (prevents double-dividing durationMs when caller already computed srcSpan / speed!).
      if (
        normalizedPatch.speed !== undefined &&
        normalizedPatch.speed !== clip.speed &&
        normalizedPatch.durationMs === undefined &&
        (clip.kind === 'video' || clip.kind === 'audio')
      ) {
        const clampedSpeed = normalizedPatch.speed;
        const retimed = retimeClipsAndLyricsForSpeed(
          baseClips.map((c) => (c.id === clipId ? { ...c, speed: clip.speed } : c)),
          s.transcriptWords,
          [{ clip, newSpeed: clampedSpeed }],
          s.syncCaptionsWithSpeed
        );
        nextClips = retimed.clips;
        nextTranscript = retimed.transcriptWords;
      }
      return {
        ...(pushHistory ? pushUndoSnapshot(s) : {}),
        clips: nextClips,
        transcriptWords: nextTranscript,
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
      clips: s.clips.map((c) =>
        c.id === clipId && c.textStyle
          ? {
              ...c,
              name: patch.text !== undefined ? patch.text.slice(0, 28) || 'Caption' : c.name,
              textStyle: {
                ...c.textStyle,
                ...patch,
                // If user manually edits caption text, drop stale word timings so preview/export show updated text immediately
                ...(patch.text !== undefined && patch.words === undefined ? { words: undefined } : {}),
              },
            }
          : c
      ),
    })),

  updateSelectedClips: (patch, pushHistory = true) =>
    set((s) => {
      const targetIds = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
      if (targetIds.size === 0) return s;
      const nowMs = getPlayheadMs();
      const speedTargets: Array<{ clip: TimelineClip; newSpeed: number }> = [];
      const patchedClips = s.clips.map((clip) => {
        if (!targetIds.has(clip.id)) return clip;
        const next: TimelineClip = { ...clip, ...patch };
        if (patch.speedCurve !== undefined && patch.speedCurve !== clip.speedCurve) next.curveWindow = undefined;
        if (patch.speed !== undefined && patch.speed !== clip.speed && (clip.kind === 'video' || clip.kind === 'audio')) {
          const clampedSpeed = Math.max(0.25, Math.min(8, patch.speed));
          if (patch.durationMs === undefined) {
            speedTargets.push({ clip, newSpeed: clampedSpeed });
            next.speed = clip.speed; // Applied cleanly with lyrics & keyframes sync below
          } else {
            next.speed = clampedSpeed;
          }
        }
        if (patch.volume !== undefined && clip.keyframes?.volume && clip.keyframes.volume.length > 0) {
          next.keyframes = upsertKeyframePoint(next, 'volume', nowMs - clip.timelineStartMs, patch.volume);
        }
        return next;
      });

      const retimed =
        speedTargets.length > 0
          ? retimeClipsAndLyricsForSpeed(patchedClips, s.transcriptWords, speedTargets, s.syncCaptionsWithSpeed)
          : { clips: patchedClips, transcriptWords: s.transcriptWords };

      return {
        ...(pushHistory ? pushUndoSnapshot(s) : {}),
        clips: retimed.clips,
        transcriptWords: retimed.transcriptWords,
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
          if (!targetIds.has(c.id) || (c.kind !== 'video' && c.kind !== 'image' && c.kind !== 'text')) {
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
          targetIds.has(c.id) && (c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment')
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

  updateSelectedVideoFx: (patch) =>
    set((s) => {
      const targetIds = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
      if (targetIds.size === 0) return s;
      return {
        clips: s.clips.map((c) =>
          targetIds.has(c.id) && (c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment')
            ? { ...c, videoFx: { ...(c.videoFx || {}), ...patch } }
            : c
        ),
      };
    }),

  updateSelectedMask: (patch) =>
    set((s) => {
      const targetIds = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
      if (targetIds.size === 0) return s;
      return {
        clips: s.clips.map((c) =>
          targetIds.has(c.id) && (c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment')
            ? { ...c, mask: { ...DEFAULT_MASK, ...(c.mask || {}), ...patch } }
            : c
        ),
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
          targetIds.has(c.id) && c.kind === 'text' && c.textStyle
            ? {
                ...c,
                name: !isMulti && patch.text !== undefined ? patch.text.slice(0, 28) || 'Caption' : c.name,
                textStyle: {
                  ...c.textStyle,
                  ...safePatch,
                  ...(!isMulti && patch.text !== undefined && patch.words === undefined ? { words: undefined } : {}),
                },
              }
            : c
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
        c.kind === 'image' || c.kind === 'text' || c.kind === 'adjustment'
          ? 0
          : Math.round(c.sourceStartMs + leftDur * c.speed),
      ...sliceRamp(c, leftDur, c.durationMs), keyframes: splitKfs.right,
      transitionIn: undefined,
    };

    set({
      ...pushUndoSnapshot(s),
      clips: s.clips.flatMap((cl) => (cl.id === clipId ? [leftClip, rightClip] : [cl])),
      selectedClipId: rightId,
      selectedClipIds: [rightId],
    });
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
            c.kind === 'image' || c.kind === 'text' || c.kind === 'adjustment'
              ? 0
              : Math.round(c.sourceStartMs + leftDur * c.speed),
          ...sliceRamp(c, leftDur, c.durationMs), keyframes: splitKfs.right,
          transitionIn: undefined,
        }
      );
    }

    set({
      ...pushUndoSnapshot(s),
      clips: nextClips,
      selectedClipIds: newRightIds.length > 0 ? newRightIds : s.selectedClipIds,
      selectedClipId: newRightIds[newRightIds.length - 1] ?? s.selectedClipId,
    });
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

    const shiftsByTrack = new Map<string, { pivotMs: number; shiftMs: number }>();
    const targetIds = new Set(targets.map((c) => c.id));
    for (const c of targets) {
      const removed = t - c.timelineStartMs;
      shiftsByTrack.set(c.trackId, { pivotMs: c.timelineStartMs, shiftMs: removed });
    }

    const nextClips = s.clips.map((c) => {
      if (targetIds.has(c.id)) {
        const removed = t - c.timelineStartMs;
        const nextDur = Math.max(35, c.durationMs - removed);
        return {
          ...c,
          durationMs: nextDur,
          sourceStartMs:
            c.kind === 'image' || c.kind === 'text' || c.kind === 'adjustment'
              ? 0
              : Math.round(c.sourceStartMs + removed * c.speed),
          ...sliceRamp(c, removed, c.durationMs),
          keyframes: shiftAndClampKeyframes(c, removed, nextDur),
        };
      }
      const sh = shiftsByTrack.get(c.trackId);
      if (sh && c.timelineStartMs > sh.pivotMs) {
        return { ...c, timelineStartMs: Math.max(0, c.timelineStartMs - sh.shiftMs) };
      }
      return c;
    });

    const newPlayhead = Math.min(...targets.map((c) => c.timelineStartMs));
    setPlayheadClock(newPlayhead);
    set({
      ...pushUndoSnapshot(s),
      clips: nextClips,
      playheadMs: newPlayhead,
    });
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

    set({
      ...pushUndoSnapshot(s),
      clips: nextClips,
    });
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
      return Boolean(asset && asset.hasAudio);
    });

    if (videoTargets.length === 0) {
      s.pushToast('Selected clip has no embedded audio stream to extract', 'info');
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
      // All existing audio tracks overlap this time range — cleanly append a new Audio track!
      const count = nextTracks.filter((tr) => tr.type === 'audio').length + 1;
      const freshTrack: Track = {
        id: makeId('track-a'),
        name: `Audio ${count}`,
        shortLabel: `A${count}`,
        type: 'audio',
        muted: false,
        hidden: false,
        locked: false,
      };
      nextTracks = [...nextTracks, freshTrack];
      return freshTrack.id;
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
        volume: vClip.volume,
        muted: false,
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
      (clipId ? s.clips.find((c) => c.id === clipId) : null) ||
      (s.selectedClipId ? s.clips.find((c) => c.id === s.selectedClipId) : null) ||
      s.clips.find((c) => c.kind === 'audio' && c.assetId) ||
      s.clips.find((c) => c.kind === 'video' && c.assetId && assetMap.get(c.assetId)?.hasAudio) ||
      null;

    if (!targetClip || !targetClip.assetId) {
      s.pushToast('Select an audio or video clip with sound to detect beats', 'info');
      return 0;
    }
    const asset = assetMap.get(targetClip.assetId);
    if (!asset || (targetClip.kind === 'video' && !asset.hasAudio)) {
      s.pushToast('Selected clip has no audio stream for beat detection', 'info');
      return 0;
    }

    const res = await window.shutdacut.detectBeats({
      filePath: asset.filePath,
      startSec: targetClip.sourceStartMs / 1000,
      durationSec: Math.max(0.5, (targetClip.durationMs * targetClip.speed) / 1000),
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
    // Replace previous auto-beat markers (#22C55E) while keeping all user-placed chapter markers!
    const keptMarkers = cur.markers.filter((m) => m.color !== '#22C55E');
    const newBeatMarkers = res.beatTimesMs
      .map((srcOffsetMs, idx) => ({
        id: makeId('beat'),
        timeMs: Math.round(targetClip.timelineStartMs + srcOffsetMs / Math.max(0.1, targetClip.speed)),
        label: `♩${idx + 1}`,
        color: '#22C55E',
      }))
      .filter((m) => m.timeMs <= targetClip.timelineStartMs + targetClip.durationMs + 20);

    set({
      ...pushUndoSnapshot(cur),
      markers: [...keptMarkers, ...newBeatMarkers].sort((a, b) => a.timeMs - b.timeMs),
    });

    const bpmStr = res.bpm > 0 ? ` (~${res.bpm} BPM)` : '';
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

    // Prefer an audio track (e.g. studio music bed) as master reference, else V1 / bottom-most video track
    const trackIdxMap = new Map(s.tracks.map((t, i) => [t.id, i]));
    const refClip =
      audioCandidates.find((c) => c.kind === 'audio') ||
      audioCandidates.find((c) => c.trackId === 'track-v1') ||
      [...audioCandidates].sort((a, b) => (trackIdxMap.get(b.trackId) ?? 0) - (trackIdxMap.get(a.trackId) ?? 0))[0];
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
          },
          target: {
            filePath: tgtAsset.filePath,
            sourceStartMs: tgt.sourceStartMs,
            durationMs: tgt.durationMs * tgt.speed,
          },
        });
        return { tgt, res };
      })
    );

    const failed = results.find((r) => !r.res.ok);
    if (failed) {
      s.pushToast(`Audio sync failed: ${failed.res.error || 'Could not match waveforms'}`, 'error');
      return false;
    }

    // Compute exact aligned start times; if any lands < 0, shift the entire synced group right so 0 frames are lost!
    const desired = new Map<string, number>();
    desired.set(refClip.id, refClip.timelineStartMs);
    let minStart = refClip.timelineStartMs;
    let avgConf = 0;

    for (const { tgt, res } of results) {
      const scaledOffsetMs = Math.round(res.offsetMs / Math.max(0.25, refClip.speed));
      const nextStart = refClip.timelineStartMs + scaledOffsetMs;
      desired.set(tgt.id, nextStart);
      minStart = Math.min(minStart, nextStart);
      avgConf += res.confidence;
    }
    avgConf /= Math.max(1, results.length);

    const shiftRight = minStart < 0 ? Math.abs(minStart) : 0;
    const latest = get();
    set({
      ...pushUndoSnapshot(latest),
      clips: latest.clips.map((c) => {
        const d = desired.get(c.id);
        if (d === undefined) return c;
        return { ...c, timelineStartMs: Math.max(0, Math.round(d + shiftRight)) };
      }),
    });

    const firstShiftSec = ((results[0].res.offsetMs || 0) / 1000).toFixed(2);
    const confPct = Math.round(avgConf * 100);
    get().pushToast(
      `Synced ${audioCandidates.length} clips to "${refClip.name}" (${Number(firstShiftSec) >= 0 ? '+' : ''}${firstShiftSec}s · ${confPct}% match)`,
      confPct >= 35 ? 'success' : 'info'
    );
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
                c.kind === 'image' || c.kind === 'text' || c.kind === 'adjustment'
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

  copySelectedClips: () => {
    const s = get();
    const ids = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
    const picked = s.clips.filter((c) => ids.has(c.id));
    if (picked.length === 0) return;
    set({ clipboardClips: structuredClone(picked) });
    s.pushToast(`Copied ${picked.length} clip${picked.length > 1 ? 's' : ''}`, 'info');
  },

  cutSelectedClips: () => {
    const s = get();
    const ids = new Set(s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []);
    const picked = s.clips.filter((c) => ids.has(c.id));
    if (picked.length === 0) return;
    set({ clipboardClips: structuredClone(picked) });
    get().deleteSelectedClips();
    s.pushToast(`Cut ${picked.length} clip${picked.length > 1 ? 's' : ''}`, 'info');
  },

  pasteClipsAtPlayhead: () => {
    const s = get();
    if (s.clipboardClips.length === 0) {
      s.pushToast('Clipboard is empty — copy a clip first (Ctrl+C)', 'info');
      return;
    }
    const baseStart = Math.min(...s.clipboardClips.map((c) => c.timelineStartMs));
    const pasteAt = getPlayheadMs();
    let nextTracks = s.tracks;
    const workingClips = [...s.clips];
    const pasted: TimelineClip[] = [];

    const pastedGroupMap = new Map<string, string>();
    for (const src of s.clipboardClips) {
      const targetStart = Math.max(0, Math.round(pasteAt + (src.timelineStartMs - baseStart)));
      const needType: TrackType =
        src.kind === 'text' ? 'text' : src.kind === 'audio' ? 'audio' : 'video';
      let chosenTrackId = nextTracks.some((t) => t.id === src.trackId && !t.locked)
        ? src.trackId
        : nextTracks.find((t) => t.type === needType && !t.locked)?.id || src.trackId;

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
    set({
      ...pushUndoSnapshot(s),
      tracks: nextTracks,
      clips: workingClips,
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
          if (opts.transform && c.kind !== 'adjustment') next.transform = structuredClone(attrs.transform);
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
              transform: { ...c.transform, fit: 'contain', x: 0, y: 0, scale: 1 },
              videoFx: { ...(c.videoFx || {}), blurBg: true, blurBgStrength: 0.7 },
            };
          }
          return {
            ...c,
            transform: { ...c.transform, fit: 'cover', x: 0, y: 0, scale: Math.max(1, c.transform.scale) },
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
    set({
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

    set({
      ...pushUndoSnapshot(s),
      clips: remaining,
      transcriptWords: s.transcriptWords.filter(w => !delSet.has(w.clipId)),
      selectedClipIds: [],
      selectedClipId: null,
    });
    s.pushToast(`Deleted ${toDelete.length} clip${toDelete.length > 1 ? 's' : ''}`, 'info');
  },

  duplicateSelectedClip: () => {
    const s = get();
    const ids = s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : [];
    const sources = s.clips.filter((c) => ids.includes(c.id));
    if (sources.length === 0) return;

    const minStart = Math.min(...sources.map((c) => c.timelineStartMs));
    const maxEnd = Math.max(...sources.map((c) => c.timelineStartMs + c.durationMs));
    const offset = Math.max(200, maxEnd - minStart);

    const dupGroupMap = new Map<string, string>();
    const clones: TimelineClip[] = sources.map((src) => {
      let remappedGroupId: string | undefined;
      if (src.groupId) {
        remappedGroupId = dupGroupMap.get(src.groupId);
        if (!remappedGroupId) {
          remappedGroupId = makeId('grp');
          dupGroupMap.set(src.groupId, remappedGroupId);
        }
      }
      return {
        ...structuredClone(src),
        id: makeId('clip'),
        timelineStartMs: src.timelineStartMs + offset,
        groupId: remappedGroupId,
      };
    });
    const cloneIds = clones.map((c) => c.id);

    set({
      ...pushUndoSnapshot(s),
      clips: [...s.clips, ...clones],
      selectedClipIds: cloneIds,
      selectedClipId: cloneIds[cloneIds.length - 1] ?? null,
    });
    s.pushToast(`Duplicated ${clones.length} clip${clones.length > 1 ? 's' : ''}`, 'success');
  },

  applySilenceCutsToClip: (clipId, silentRanges) => {
    const s = get();
    const clip = s.clips.find((c) => c.id === clipId);
    if (!clip || silentRanges.length === 0) return 0;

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
      const segDur = Math.round((seg.srcEnd - seg.srcStart) / clip.speed);
      const out: TimelineClip = {
        ...structuredClone(clip),
        id: i === 0 ? clip.id : makeId('clip'),
        timelineStartMs: tlCursor,
        durationMs: segDur,
        sourceStartMs: Math.round(seg.srcStart),
      };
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

    set({
      ...pushUndoSnapshot(s),
      clips: updatedClips,
      selectedClipId: replacements[0].id,
      selectedClipIds: [replacements[0].id],
    });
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
    const s = get();
    const clip = s.clips.find((c) => c.id === clipId);
    if (!clip) return;
    const fillers = new Set(['um', 'uh', 'umm', 'uhh', 'hmm', 'er']);
    const mapped: TranscriptWord[] = rawWords
      .map((w): TranscriptWord | null => {
        const relStart = timelineOffsetMs(clip, w.startMs - clip.sourceStartMs);
        const relEnd = timelineOffsetMs(clip, w.endMs - clip.sourceStartMs);
        if (relEnd < 0 || relStart > clip.durationMs) return null;
        const clean = w.word.toLowerCase().replace(/[^a-z]/g, '');
        return {
          id: makeId('gw'),
          clipId: clip.id,
          word: w.word,
          startMs: Math.max(clip.timelineStartMs, Math.round(clip.timelineStartMs + relStart)),
          endMs: Math.min(
            clip.timelineStartMs + clip.durationMs,
            Math.max(
              Math.round(clip.timelineStartMs + relStart) + 80,
              Math.round(clip.timelineStartMs + relEnd)
            )
          ),
          isFiller: fillers.has(clean),
          deleted: false,
        };
      })
      .filter((x): x is TranscriptWord => x !== null);

    if (!mapped.length) {
      s.pushToast('No words in the selected clip range.', 'info');
      return;
    }
    set({
      ...pushUndoSnapshot(s),
      transcriptWords: [...s.transcriptWords.filter(w => w.clipId !== clipId), ...mapped].sort((a,b) => a.startMs - b.startMs),
      showScriptPanel: true,
    });
    get().generateCaptionsFromTranscript(preset, maxWordsPerCaption, clipId);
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
      const val =
        prop === 'volume'
          ? evaluateClipVolume(c, nowMs)
          : evaluateClipTransform(c, nowMs)[prop];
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

  setSelectedClipsDuration: (durationMs, ripple = false) => {
    const s = get();
    const targetIds = new Set(
      s.selectedClipIds.length > 0 ? s.selectedClipIds : s.selectedClipId ? [s.selectedClipId] : []
    );
    if (targetIds.size === 0) return;
    const reqMs = Math.max(40, Math.round(durationMs));

    const deltasByTrack = new Map<string, Array<{ afterMs: number; deltaMs: number }>>();
    const updatedClips = s.clips.map((c) => {
      if (!targetIds.has(c.id)) return c;
      let nextDur = reqMs;
      if (c.kind === 'video' || c.kind === 'audio') {
        const maxDur = Math.max(40, Math.floor((c.sourceDurationMs - c.sourceStartMs) / Math.max(0.1, c.speed)));
        nextDur = Math.min(reqMs, maxDur);
      }
      const delta = nextDur - c.durationMs;
      if (ripple && Math.abs(delta) > 0) {
        const arr = deltasByTrack.get(c.trackId) || [];
        arr.push({ afterMs: c.timelineStartMs + c.durationMs, deltaMs: delta });
        deltasByTrack.set(c.trackId, arr);
      }
      return {
        ...c,
        durationMs: nextDur,
        keyframes: shiftAndClampKeyframes(c, 0, nextDur),
      };
    });

    const finalClips = ripple
      ? updatedClips.map((c) => {
          const shifts = deltasByTrack.get(c.trackId);
          if (!shifts || targetIds.has(c.id)) return c;
          let totalShift = 0;
          for (const sh of shifts) {
            if (c.timelineStartMs >= sh.afterMs - 10) totalShift += sh.deltaMs;
          }
          return totalShift !== 0
            ? { ...c, timelineStartMs: Math.max(0, c.timelineStartMs + totalShift) }
            : c;
        })
      : updatedClips;

    set({ ...pushUndoSnapshot(s), clips: finalClips });
    s.pushToast(
      `Set duration to ${(reqMs / 1000).toFixed(2)}s (${targetIds.size} clip${targetIds.size > 1 ? 's' : ''})`,
      'success'
    );
  },

  autoFitAudioClipToTimeline: (clipId, mode = 'trim_loop') => {
    const s = get();
    const clip = s.clips.find((c) => c.id === clipId);
    if (!clip || (clip.kind !== 'audio' && clip.kind !== 'video')) return;

    const visualClips = s.clips.filter((c) => c.kind === 'video' || c.kind === 'image' || c.kind === 'text');
    const targetEndMs =
      visualClips.length > 0
        ? Math.max(...visualClips.map((c) => c.timelineStartMs + c.durationMs))
        : s.getTimelineDurationMs();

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
      set({
        ...pushUndoSnapshot(s),
        clips: cleanedClips.map((c) =>
          c.id === clipId ? { ...c, speed: clampedSpeed, durationMs: nextDur, fadeOutMs: fadeOut } : c
        ),
      });
      s.pushToast(
        `Audio stretched (${clampedSpeed.toFixed(2)}×) to fit ${(targetEndMs / 1000).toFixed(1)}s timeline`,
        'success'
      );
      return;
    }

    // trim_loop mode: trim if longer, or seamlessly loop back-to-back until targetEndMs + smooth fade-out
    if (neededMs <= maxSingleMs) {
      const fadeOut = Math.min(1200, Math.round(neededMs * 0.25));
      set({
        ...pushUndoSnapshot(s),
        clips: cleanedClips.map((c) => (c.id === clipId ? { ...c, durationMs: neededMs, fadeOutMs: fadeOut } : c)),
      });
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
      addedLoops.push({
        ...structuredClone(clip),
        id: makeId('clip'),
        name: `${baseClipName} (Loop ${loopNum++})`,
        timelineStartMs: Math.round(cursorMs),
        sourceStartMs: 0,
        durationMs: Math.round(segDur),
        fadeInMs: 120,
        fadeOutMs: isLast ? Math.min(1200, Math.round(segDur * 0.3)) : 120,
      });
      cursorMs += segDur;
    }

    set({
      ...pushUndoSnapshot(s),
      clips: [
        ...cleanedClips.map((c) => (c.id === clipId ? { ...c, durationMs: maxSingleMs, fadeOutMs: 120 } : c)),
        ...addedLoops,
      ],
    });
    s.pushToast(
      `Auto-fit audio across ${(targetEndMs / 1000).toFixed(1)}s (${addedLoops.length + 1} segments)`,
      'success'
    );
  },

  slipClipSource: (clipId, newSourceStartMs, pushHistory = false) =>
    set((s) => {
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
    }),

  slideClipBetweenNeighbors: (clipId, newStartMs, pushHistory = false) =>
    set((s) => {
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
    }),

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
      const tokens = translated.split(/\s+/).filter(Boolean);
      const step = tokens.length > 0 ? c.durationMs / tokens.length : c.durationMs;
      const remappedWords: CaptionWord[] = tokens.map((word, idx) => ({
        word,
        startMs: Math.round(c.timelineStartMs + idx * step),
        endMs: Math.round(c.timelineStartMs + (idx + 1) * step),
      }));
      return {
        ...c,
        name: translated.slice(0, 28) || c.name,
        textStyle: {
          ...c.textStyle,
          text: translated,
          words: remappedWords.length > 0 ? remappedWords : undefined,
        },
      };
    });
    if (updated > 0) {
      set({ ...pushUndoSnapshot(s), clips: nextClips });
      s.pushToast(`Translated ${updated} caption${updated > 1 ? 's' : ''} to ${targetLabel}`, 'success');
    }
    return updated;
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
    const clampedDur = Math.max(150, Math.min(2500, Math.round(durationMs)));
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
        { scale: 0.5, boxScaleX: 0.5, boxScaleY: 0.5, x: 0.5, y: -0.5, fit: 'cover', borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
        { scale: 0.5, boxScaleX: 0.5, boxScaleY: 0.5, x: 0.5, y: 0.5, fit: 'cover', borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
      ],
      '4_grid': [
        { scale: 0.5, boxScaleX: 0.5, boxScaleY: 0.5, x: -0.5, y: -0.5, fit: 'cover', borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
        { scale: 0.5, boxScaleX: 0.5, boxScaleY: 0.5, x: 0.5, y: -0.5, fit: 'cover', borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
        { scale: 0.5, boxScaleX: 0.5, boxScaleY: 0.5, x: -0.5, y: 0.5, fit: 'cover', borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
        { scale: 0.5, boxScaleX: 0.5, boxScaleY: 0.5, x: 0.5, y: 0.5, fit: 'cover', borderRadius: 0, borderWidth: borderW, borderColor: borderCol, faceCropBias: faceBias },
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
      .filter((m) => m.label.startsWith('♩') || m.color === '#22C55E')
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

    const selectedVis = s.clips
      .filter((c) => s.selectedClipIds.includes(c.id) && (c.kind === 'video' || c.kind === 'image'))
      .sort((a, b) => a.timelineStartMs - b.timelineStartMs);
    const targetClips =
      selectedVis.length >= 2
        ? selectedVis
        : s.clips
            .filter((c) => (c.kind === 'video' || c.kind === 'image') && c.trackId === 'track-v1')
            .sort((a, b) => a.timelineStartMs - b.timelineStartMs);

    if (targetClips.length === 0) {
      s.pushToast('Select 2+ visual clips (or place clips on V1) to Auto-Cut to Beats.', 'info');
      return;
    }

    const patchMap = new Map<string, { timelineStartMs: number; durationMs: number }>();
    targetClips.forEach((clip, idx) => {
      if (idx >= cutPoints.length - 1) return;
      const startMs = cutPoints[idx];
      const nextBeatMs = cutPoints[idx + 1];
      const beatDur = Math.max(150, nextBeatMs - startMs);
      const maxAvailableDur =
        clip.kind === 'image'
          ? beatDur
          : Math.max(150, Math.round((clip.sourceDurationMs - clip.sourceStartMs) / Math.max(0.25, clip.speed)));
      patchMap.set(clip.id, {
        timelineStartMs: startMs,
        durationMs: Math.min(beatDur, maxAvailableDur),
      });
    });

    set({
      ...pushUndoSnapshot(s),
      clips: s.clips.map((c) => {
        const patch = patchMap.get(c.id);
        return patch ? { ...c, ...patch } : c;
      }),
    });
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
    const startMs = Math.max(0, Math.round(getPlayheadMs()));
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
        const existingNums = curState.tracks
          .filter((t) => t.type === 'audio')
          .map((t) => parseInt(t.shortLabel.replace(/\D/g, ''), 10) || 0);
        const nextNum = Math.max(2, ...existingNums) + 1;
        const newTrack: Track = {
          id: `track-a${nextNum}`,
          name: `SFX / Audio ${nextNum}`,
          shortLabel: `A${nextNum}`,
          type: 'audio',
          muted: false,
          hidden: false,
          locked: false,
        };
        nextTracks = [...curState.tracks, newTrack];
        targetTrack = newTrack.id;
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
        const existingNums = curState.tracks
          .filter((t) => t.type === 'video')
          .map((t) => parseInt(t.shortLabel.replace(/\D/g, ''), 10) || 0);
        const nextNum = Math.max(2, ...existingNums) + 1;
        const newTrack: Track = {
          id: `track-v${nextNum}`,
          name: `Overlay ${nextNum}`,
          shortLabel: `V${nextNum}`,
          type: 'video',
          muted: false,
          hidden: false,
          locked: false,
        };
        // Prepend above V2 so higher track number renders on top in Z-order!
        nextTracks = [newTrack, ...curState.tracks];
        targetTrack = newTrack.id;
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

  generateCaptionsFromTranscript: (preset = 'minimal', maxWordsPerCaption = 4, sourceId) => {
    const s = get();
    const sources = new Set(s.clips.filter(c => !sourceId || c.id === sourceId).map(c => c.id));
    const active = s.transcriptWords.filter(w => !w.deleted && sources.has(w.clipId))
      .sort((a, b) => a.clipId.localeCompare(b.clipId) || a.startMs - b.startMs);
    if (active.length === 0) {
      s.pushToast('Run Groq Subtitles first to generate captions.', 'info');
      return;
    }

    // Recordme-grade smart phrase/pause/punctuation grouping (supports English, Hindi '।', Hinglish, Lyrics)
    const maxW = Math.max(2, Math.min(8, Math.round(maxWordsPerCaption)));
    const style = CAPTION_PRESETS[preset];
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
      const last = bucket[bucket.length - 1];
      const endMs = Math.max(startMs + 280, last.endMs);
      const text = bucket
        .map((w) => w.word)
        .join(' ')
        .replace(/\s+([,.;!?।])/g, '$1')
        .trim();
      if (text) {
        rawCues.push({
          sourceId: bucket[0].clipId,
          startMs,
          endMs,
          text,
          words: bucket.map((w) => ({
            word: w.word,
            startMs: w.startMs,
            endMs: Math.max(w.startMs + 80, w.endMs),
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
      const prevHasClauseBreak = prev ? /[,;:]$/.test(prev.word) && bucket.length >= 3 : false;

      if (
        bucket.length > 0 &&
        (prev?.clipId !== cur.clipId || bucket.length >= maxW ||
          gapMs > 480 ||
          spanMs > 3400 ||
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
      const nextCue = rawCues[idx + 1];
      const clampedEnd =
        nextCue && nextCue.sourceId === cue.sourceId && nextCue.startMs > cue.startMs + 160
          ? Math.min(cue.endMs, nextCue.startMs - 20)
          : cue.endMs;
      const durationMs = Math.max(240, clampedEnd - cue.startMs);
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
        textStyle: { ...style, text: cue.text, words: cue.words },
      };
    });

    const refreshed = new Set(active.map(w => w.clipId));
    const kept = s.clips.filter(c => !c.captionSourceId || !refreshed.has(c.captionSourceId)
      || c.captionOriginalText !== c.textStyle?.text || c.disabled || s.tracks.some(t => t.id === c.trackId && (t.locked || t.hidden)));
    let tracks = s.tracks;
    const protectedCues = kept.filter(c => c.captionSourceId);
    const placed: string[] = [];
    for (const cue of captionClips) {
      if (protectedCues.some(c => c.captionSourceId === cue.captionSourceId && c.timelineStartMs < cue.timelineStartMs + cue.durationMs
          && c.timelineStartMs + c.durationMs > cue.timelineStartMs)) continue;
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
      ...(sourceId ? {} : pushUndoSnapshot(s)),
      tracks, clips: kept, selectedClipId: placed[0] ?? null, selectedClipIds: placed,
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
      isPlaying: false,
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
        transcriptWords: words,
        projectName: parsed.name || 'Imported Project',
        aspectRatio: loadedAspect,
        nativeWidth: loadedNativeW,
        nativeHeight: loadedNativeH,
        fps: parsed.fps || 30,
        bgColor: parsed.bgColor || '#08090B',
        pasteAttributesModalOpen: false,
        assets: (parsed.assets || []).map((a) => ({
          ...a,
          filmstripDataUrls: a.filmstripDataUrls || (a.thumbnailDataUrl ? [a.thumbnailDataUrl] : []),
        })),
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
