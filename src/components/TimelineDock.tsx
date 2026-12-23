import { currentProjectRef } from '../engine/projectRef';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { importMediaPathsBatched } from '../engine/batchImport';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  AudioWaveform,
  Bookmark,
  Camera,
  ClipboardPaste,
  Copy,
  Eye,
  EyeOff,
  Flag,
  GripVertical,
  Lock,
  Magnet,
  Maximize2,
  Minus,
  MousePointer2,
  MoveHorizontal,
  Pencil,
  Plus,
  Redo2,
  Repeat,
  RotateCcw,
  Scissors,
  Sliders,
  Sparkles,
  Trash2,
  Undo2,
  Unlock,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { detectAudioCrossfades } from '../../shared/audioMix';
import { getAllKeyframeTimes } from '../../shared/keyframes';
import { findAdjacentPrevClip, getTransitionMeta } from '../../shared/transitions';
import type {
  BlendModeId,
  ClipVideoFx,
  LocalEffectCategory,
  MediaAsset,
  ReviewFlagType,
  TimelineClip,
  Track,
  TrackType,
  TransitionTypeId,
} from '../../shared/types';
import {
  clearPendingFrameRequests,
  getCachedTimelineFrame,
  quantizeFrameMs,
  requestTimelineFrame,
  subscribeFrameStripCache,
} from '../engine/frameStripCache';
import { getPlayheadMs, subscribePlayhead } from '../engine/playheadClock';
import { useEditorStore } from '../store/editorStore';
import { AudioMeter } from './AudioMeter';
import {
  StudioBladeIcon,
  StudioMagnetIcon,
  StudioRippleIcon,
  StudioSelectIcon,
  StudioSlipIcon,
  StudioSplitIcon,
} from './StudioIcons';

const TRACK_HEADER_W = 248;
const TRACK_ROW_H = 62;
const ZOOM_MIN_PX = 0.5;
const ZOOM_MAX_PX = 1400;

function pxToZoomSlider(px: number): number {
  const clamped = Math.max(ZOOM_MIN_PX, Math.min(ZOOM_MAX_PX, px));
  return Math.log(clamped / ZOOM_MIN_PX) / Math.log(ZOOM_MAX_PX / ZOOM_MIN_PX);
}

function zoomSliderToPx(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return ZOOM_MIN_PX * Math.pow(ZOOM_MAX_PX / ZOOM_MIN_PX, clamped);
}

type DragMode = 'move' | 'trim-left' | 'trim-right' | 'fade-in' | 'fade-out' | 'slip' | 'slide';

interface ActiveClipDrag {
  clipId: string;
  mode: DragMode;
  startClientX: number;
  startClientY: number;
  startScrollLeft: number;
  origStartMs: number;
  origDurMs: number;
  origSourceStartMs: number;
  origSpeed: number;
  origTrackIdx: number;
  origFadeInMs: number;
  origFadeOutMs: number;
  snapshotCommitted: boolean;
  wasAlreadyMultiSelected: boolean;
  spawnedAutoTrack: boolean;
  clipTrackType: TrackType;
  groupItems: Array<{ clipId: string; origStartMs: number; origTrackIdx: number }>;
  minGroupStartMs: number;
}

interface MarqueeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function formatRulerSec(sec: number, fps = 30, showFrames = false): string {
  const safeFps = Math.max(1, Math.round(fps || 30));
  const totalFrames = Math.max(0, Math.round(sec * safeFps));
  const f = totalFrames % safeFps;
  const wholeSec = Math.floor(totalFrames / safeFps);
  const h = Math.floor(wholeSec / 3600);
  const m = Math.floor((wholeSec % 3600) / 60);
  const s = wholeSec % 60;
  if (showFrames) {
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}:${String(f).padStart(2, '0')}`;
  }
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatPillMs(ms: number, fps = 30, frameMode = false): string {
  const clamped = Math.max(0, Math.round(ms));
  if (frameMode) {
    const safeFps = Math.max(1, Math.round(fps || 30));
    const totalFrames = Math.floor((clamped / 1000) * safeFps + 1e-6);
    const f = totalFrames % safeFps;
    const wholeSec = Math.floor(totalFrames / safeFps);
    const m = Math.floor(wholeSec / 60);
    const s = wholeSec % 60;
    return `00:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}:${String(f).padStart(2, '0')}`;
  }
  const m = Math.floor(clamped / 60000);
  const s = Math.floor((clamped % 60000) / 1000);
  const rem = clamped % 1000;
  return `00:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(rem).padStart(3, '0')}`;
}

/**
 * Slices an asset's full waveform array strictly to the clip's trimmed source range
 * so waveforms stay 100% accurate after splitting or trimming!
 */
function sliceWaveformPeaks(asset: MediaAsset | null, clip: TimelineClip, maxBars = 64): number[] {
  if (!asset || asset.waveformPeaks.length === 0) return [];
  const total = asset.waveformPeaks.length;
  const assetDur = Math.max(1, asset.durationMs);
  const startFrac = Math.max(0, Math.min(1, clip.sourceStartMs / assetDur));
  const endFrac = Math.max(startFrac + 0.01, Math.min(1, (clip.sourceStartMs + clip.durationMs * clip.speed) / assetDur));
  const iStart = Math.floor(startFrac * total);
  const iEnd = Math.max(iStart + 1, Math.ceil(endFrac * total));
  const slice = asset.waveformPeaks.slice(iStart, iEnd);
  if (slice.length <= maxBars) return slice;
  const step = slice.length / maxBars;
  const out: number[] = [];
  for (let i = 0; i < maxBars; i++) {
    out.push(slice[Math.min(slice.length - 1, Math.floor(i * step))]);
  }
  return out;
}

function clipTheme(clip: TimelineClip): { bg: string; border: string; wave: string; label: string } {
  if (clip.kind === 'backdrop') {
    return {
      bg: 'bg-[#162338]',
      border: 'border-cyan-400/65',
      wave: '',
      label: 'text-cyan-200',
    };
  }
  if (clip.kind === 'adjustment') {
    return {
      bg: 'bg-[#261B3B]',
      border: 'border-violet-400/65',
      wave: '',
      label: 'text-violet-200',
    };
  }
  if (clip.kind === 'text') {
    if (clip.textStyle?.titleTemplate) {
      return {
        bg: 'bg-[#2C2014]',
        border: 'border-amber-400/70',
        wave: '',
        label: 'text-amber-200',
      };
    }
    return {
      bg: 'bg-[#2A2118]',
      border: 'border-signal-500/50',
      wave: '',
      label: 'text-signal-300',
    };
  }
  if (clip.kind === 'audio') {
    if (clip.trackId === 'track-a1') {
      return {
        bg: 'bg-[#12261C]',
        border: 'border-emerald-500/45',
        wave: 'bg-emerald-400/75',
        label: 'text-emerald-300',
      };
    }
    return {
      bg: 'bg-[#122429]',
      border: 'border-teal-400/45',
      wave: 'bg-teal-400/70',
      label: 'text-teal-300',
    };
  }
  if (clip.trackId === 'track-v2') {
    return {
      bg: 'bg-[#1D2230]',
      border: 'border-sky-400/45',
      wave: 'bg-sky-300/45',
      label: 'text-sky-200',
    };
  }
  return {
    bg: 'bg-[#16202A]',
    border: 'border-sky-400/40',
    wave: 'bg-sky-300/40',
    label: 'text-[#F1F3F5]',
  };
}

export const TimelineDock: React.FC<{ height: number }> = ({ height }) => {
  const {
    assets,
    tracks,
    clips,
    markers,
    selectedClipId,
    selectedClipIds,
    inPointMs,
    outPointMs,
    fps: projectFps,
    isPlaying,
    pxPerSec,
    activeTool,
    snapEnabled,
    rippleMode,
    showAudioMeter,
    undoStack,
    redoStack,
    setPlayheadMs,
    setIsPlaying,
    setPxPerSec,
    setActiveTool,
    setSnapEnabled,
    setRippleMode,
    setInPoint,
    setOutPoint,
    clearInOut,
    togglePanel,
    selectClip,
    selectClipIds,
    selectTrackClips,
    clearSelection,
    addTrack,
    removeTrack,
    removeLastTrackOfType,
    reorderTracks,
    updateTrack,
    cycleTrackColor,
    setVolumeKeyframeNode,
    moveVolumeKeyframeNode,
    deleteVolumeKeyframeNode,
    spawnTrackAndMoveClip,
    toggleTrackFlag,
    addMarker,
    deleteMarker,
    moveClip,
    moveClipsBatch,
    finalizeClipDrop,
    renameClip,
    moveClipTrackByDelta,
    fitClipToTimeline,
    resetClipAttributes,
    applyCubeLutToClip,
    applyVideoFxToClip,
    setClipTransition,
    addAdjustmentLayer,
    addEffectAssetToTimeline,
    trimClipLeft,
    trimClipRight,
    slipClipSource,
    slideClipBetweenNeighbors,
    updateClip,
    commitHistorySnapshot,
    splitAtPlayhead,
    splitClipAtTime,
    rippleTrimStartToPlayhead,
    rippleTrimEndToPlayhead,
    extractAudioFromClips,
    syncSelectedClipsByAudio,
    detectBeatsOnClip,
    autoCutSelectedToBeats,
    insertFreezeFrameAsset,
    toggleSelectedClipsDisabled,
    setClipReviewFlag,
    clearAllReviewFlags,
    copySelectedClips,
    cutSelectedClips,
    pasteClipsAtPlayhead,
    copyClipAttributes,
    openPasteAttributesModal,
    groupSelectedClips,
    ungroupSelectedClips,
    moveClipKeyframesAtTime,
    duplicateSelectedClip,
    deleteSelectedClips,
    setSelectedClipTransition,
    addAssetToTimeline,
    clipboardClips,
    copiedAttributes,
    pushToast,
    undo,
    redo,
    getTimelineDurationMs,
  } = useEditorStore();

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const tracksWrapRef = useRef<HTMLDivElement | null>(null);
  const playheadLineRef = useRef<HTMLDivElement | null>(null);
  const playheadPillRef = useRef<HTMLDivElement | null>(null);
  const [snapGuideMs, setSnapGuideMs] = useState<number | null>(null);
  const [bladeHover, setBladeHover] = useState<{ clipId: string; ms: number } | null>(null);
  const [marqueeRect, setMarqueeRect] = useState<MarqueeRect | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; clipId: string } | null>(null);
  const [flagNoteDraft, setFlagNoteDraft] = useState('');
  const [flagJumpIdx, setFlagJumpIdx] = useState(0);
  const [renamingId, setRenamingId] = useState<string | null>(null);

  const REVIEW_FLAGS: ReadonlyArray<{ id: ReviewFlagType; label: string; short: string; stripe: string; badge: string; btn: string }> = [
    { id: 'remove', label: 'Remove', short: 'REMOVE', stripe: 'bg-rose-500', badge: 'bg-rose-500 text-white', btn: 'bg-rose-500/20 hover:bg-rose-500/35 text-rose-300 border-rose-500/50' },
    { id: 'replace', label: 'Replace', short: 'REPLACE', stripe: 'bg-amber-500', badge: 'bg-amber-400 text-[#0C0D0F]', btn: 'bg-amber-500/20 hover:bg-amber-500/35 text-amber-300 border-amber-500/50' },
    { id: 'ai_edit', label: 'AI Edit', short: 'AI FIX', stripe: 'bg-purple-500', badge: 'bg-purple-400 text-[#0C0D0F]', btn: 'bg-purple-500/20 hover:bg-purple-500/35 text-purple-300 border-purple-500/50' },
    { id: 'review', label: 'Note', short: 'NOTE', stripe: 'bg-yellow-400', badge: 'bg-yellow-300 text-[#0C0D0F]', btn: 'bg-yellow-500/20 hover:bg-yellow-500/35 text-yellow-200 border-yellow-400/50' },
    { id: 'keep', label: 'Keep', short: 'KEEP', stripe: 'bg-emerald-500', badge: 'bg-emerald-400 text-[#0C0D0F]', btn: 'bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-300 border-emerald-500/50' },
  ];
  const flaggedClips = useMemo(
    () => clips.filter((c) => Boolean(c.reviewFlag)).sort((a, b) => a.timelineStartMs - b.timelineStartMs),
    [clips]
  );
  const [renameDraft, setRenameDraft] = useState('');
  const [effectDropClipId, setEffectDropClipId] = useState<string | null>(null);
  const [syncingAudio, setSyncingAudio] = useState(false);
  const [dragTrackIdx, setDragTrackIdx] = useState<number | null>(null);
  const [dropTrackIdx, setDropTrackIdx] = useState<number | null>(null);
  const [volDragTip, setVolDragTip] = useState<{ clipId: string; text: string; xPx: number; yPx: number } | null>(null);
  const scrubbingRef = useRef(false);

  const audioCrossfades = useMemo(() => detectAudioCrossfades(clips, tracks), [clips, tracks]);

  const startDragVolumeNode = (
    e: React.PointerEvent,
    clip: TimelineClip,
    kfId: string,
    clipWidthPx: number,
    envHeightPx: number
  ) => {
    e.stopPropagation();
    e.preventDefault();
    commitHistorySnapshot();
    const targetEl = e.currentTarget as Element;
    const svgEl = targetEl.closest('svg');
    const rect = svgEl?.getBoundingClientRect();
    if (!rect) return;

    const updateFromClient = (clientX: number, clientY: number) => {
      const localX = Math.max(0, Math.min(rect.width, clientX - rect.left));
      const localY = Math.max(0, Math.min(rect.height, clientY - rect.top));
      const newTimeMs = Math.round((localX / Math.max(1, rect.width)) * clip.durationMs);
      const newVal = Math.max(0, Math.min(2, (1 - localY / Math.max(1, rect.height)) * 2));
      moveVolumeKeyframeNode(clip.id, kfId, newTimeMs, newVal);
      const pct = Math.round(newVal * 100);
      const dbStr = newVal <= 0.005 ? '-∞ dB' : `${(20 * Math.log10(newVal)).toFixed(1)} dB`;
      setVolDragTip({
        clipId: clip.id,
        text: `${pct}% (${dbStr})`,
        xPx: (newTimeMs / Math.max(1, clip.durationMs)) * clipWidthPx,
        yPx: (1 - newVal / 2) * envHeightPx,
      });
    };

    updateFromClient(e.clientX, e.clientY);

    const onMove = (ev: PointerEvent) => updateFromClient(ev.clientX, ev.clientY);
    const onUp = () => {
      setVolDragTip(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startDragCrossfadeHandle = (
    e: React.PointerEvent,
    inClip: TimelineClip,
    outClip: TimelineClip
  ) => {
    e.stopPropagation();
    e.preventDefault();
    commitHistorySnapshot();
    const startX = e.clientX;
    const origInStart = inClip.timelineStartMs;
    const outEnd = outClip.timelineStartMs + outClip.durationMs;
    const maxOverlap = Math.round(Math.min(inClip.durationMs, outClip.durationMs) * 0.75);

    const onMove = (ev: PointerEvent) => {
      const dxMs = ((ev.clientX - startX) / Math.max(0.5, pxPerSec)) * 1000;
      const minAllowedStart = Math.max(outClip.timelineStartMs + 40, outEnd - maxOverlap);
      const maxAllowedStart = outEnd - 40;
      const targetStart = Math.max(minAllowedStart, Math.min(maxAllowedStart, Math.round(origInStart + dxMs)));
      moveClip(inClip.id, targetStart, inClip.trackId, false);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };
  const [viewport, setViewport] = useState({ left: 0, width: 1200 });
  const [, setFrameCacheTick] = useState(0);
  const scrollSyncRafRef = useRef<number | null>(null);
  const dragRef = useRef<ActiveClipDrag | null>(null);
  const zoomRafRef = useRef<number | null>(null);
  const pendingZoomRef = useRef<{ px: number; anchorClientX?: number } | null>(null);
  const selectedSet = useMemo(() => new Set(selectedClipIds), [selectedClipIds]);

  const safeFps = Math.max(1, Math.round(projectFps || 30));
  const isFrameZoom = pxPerSec >= 240;
  const oneFramePx = pxPerSec / safeFps;

  // Subscribe to background frame-accurate filmstrip decoder
  useEffect(() => subscribeFrameStripCache(() => setFrameCacheTick((n) => n + 1)), []);

  // Track visible timeline viewport for 60fps ruler & filmstrip virtualization
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const syncViewport = () => {
      setViewport((prev) => {
        const nextLeft = el.scrollLeft;
        const nextW = Math.max(320, el.clientWidth - TRACK_HEADER_W);
        if (Math.abs(prev.left - nextLeft) < 8 && Math.abs(prev.width - nextW) < 8) return prev;
        return { left: nextLeft, width: nextW };
      });
    };
    syncViewport();
    const ro = new ResizeObserver(syncViewport);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const handleTimelineScroll = () => {
    if (scrollSyncRafRef.current !== null) return;
    scrollSyncRafRef.current = requestAnimationFrame(() => {
      scrollSyncRafRef.current = null;
      const el = scrollRef.current;
      if (!el) return;
      setViewport({
        left: el.scrollLeft,
        width: Math.max(320, el.clientWidth - TRACK_HEADER_W),
      });
    });
  };

  // Dismiss clip context menu on click outside or Escape
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  // Zero-rerender 60fps playhead DOM updates + Auto-Scroll Follow Playhead (playback & step/jump)
  useEffect(() => {
    const syncDom = (ms: number, allowAutoFollow: boolean) => {
      const x = (ms / 1000) * pxPerSec;
      if (playheadLineRef.current) {
        playheadLineRef.current.style.left = `${TRACK_HEADER_W + x}px`;
      }
      if (playheadPillRef.current) {
        playheadPillRef.current.style.left = `${Math.max(38, x)}px`;
        playheadPillRef.current.textContent = formatPillMs(ms, safeFps, isFrameZoom);
      }
      const scroller = scrollRef.current;
      if (!scroller || !allowAutoFollow || scrubbingRef.current) return;
      const viewW = Math.max(120, scroller.clientWidth - TRACK_HEADER_W);
      if (useEditorStore.getState().isPlaying) {
        if (x > scroller.scrollLeft + viewW - 44) {
          scroller.scrollLeft = Math.max(0, x - 64);
        } else if (x < scroller.scrollLeft) {
          scroller.scrollLeft = Math.max(0, x - 32);
        }
      } else {
        // Keep playhead in view when stepping frames (← / →), jumping Home/End, or clicking markers
        if (x < scroller.scrollLeft + 8) {
          scroller.scrollLeft = Math.max(0, x - 48);
        } else if (x > scroller.scrollLeft + viewW - 24) {
          scroller.scrollLeft = Math.max(0, x - viewW + 64);
        }
      }
    };
    syncDom(getPlayheadMs(), false);
    return subscribePlayhead((ms) => syncDom(ms, true));
  }, [pxPerSec, safeFps, isFrameZoom]);

  useEffect(() => {
    const onFit = () => fitTimelineToView();
    const onZoom = (ev: Event) => {
      const factor = (ev as CustomEvent<number>).detail || 1.35;
      const cur = pendingZoomRef.current?.px ?? useEditorStore.getState().pxPerSec;
      applySmoothZoom(cur * factor);
    };
    window.addEventListener('shutdacut:fit-timeline', onFit);
    window.addEventListener('shutdacut:zoom-timeline', onZoom);
    return () => {
      window.removeEventListener('shutdacut:fit-timeline', onFit);
      window.removeEventListener('shutdacut:zoom-timeline', onZoom);
    };
  }, [clips, pxPerSec]);

  const assetMap = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);

  const totalSec = Math.max(28, Math.ceil((getTimelineDurationMs() + 12_000) / 1000));
  const timelineWidthPx = Math.max(960, Math.round(totalSec * pxPerSec));

  const snapMsFresh = (candidateMs: number, ignoreClipIds: Set<string>): number => {
    const st = useEditorStore.getState();
    if (!st.snapEnabled) {
      setSnapGuideMs(null);
      return Math.max(0, Math.round(candidateMs));
    }
    const thresholdMs = (10 / st.pxPerSec) * 1000;
    const points: number[] = [0, getPlayheadMs()];
    for (const m of st.markers) points.push(m.timeMs);
    for (const c of st.clips) {
      if (ignoreClipIds.has(c.id)) continue;
      points.push(c.timelineStartMs, c.timelineStartMs + c.durationMs);
    }
    let best = candidateMs;
    let minDiff = thresholdMs;
    let snappedTo: number | null = null;
    for (const p of points) {
      const diff = Math.abs(candidateMs - p);
      if (diff <= minDiff) {
        minDiff = diff;
        best = p;
        snappedTo = p;
      }
    }
    setSnapGuideMs(snappedTo);
    return Math.max(0, Math.round(best));
  };

  const clientXToMs = (clientX: number): number => {
    const el = scrollRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left + el.scrollLeft - TRACK_HEADER_W;
    return Math.max(0, Math.round((x / useEditorStore.getState().pxPerSec) * 1000));
  };

  // Smooth logarithmic, playhead/cursor-anchored timeline zoom coalesced to 1 update per frame
  const applySmoothZoom = (nextPxRaw: number, anchorClientX?: number) => {
    const nextPx = Math.max(ZOOM_MIN_PX, Math.min(ZOOM_MAX_PX, nextPxRaw));
    pendingZoomRef.current = { px: nextPx, anchorClientX };
    if (zoomRafRef.current !== null) return;
    zoomRafRef.current = requestAnimationFrame(() => {
      zoomRafRef.current = null;
      const req = pendingZoomRef.current;
      pendingZoomRef.current = null;
      if (!req) return;

      const el = scrollRef.current;
      const oldPx = useEditorStore.getState().pxPerSec;
      const newPx = req.px;
      if (Math.abs(newPx - oldPx) < 0.002) return;

      let anchorSec = getPlayheadMs() / 1000;
      let anchorOffsetPx = 0;

      if (el) {
        const rect = el.getBoundingClientRect();
        const viewW = Math.max(120, el.clientWidth - TRACK_HEADER_W);
        if (req.anchorClientX !== undefined) {
          anchorOffsetPx = Math.max(0, Math.min(viewW, req.anchorClientX - rect.left - TRACK_HEADER_W));
          anchorSec = (el.scrollLeft + anchorOffsetPx) / oldPx;
        } else {
          const playheadPx = anchorSec * oldPx;
          const playheadInView = playheadPx >= el.scrollLeft && playheadPx <= el.scrollLeft + viewW;
          if (playheadInView) {
            anchorOffsetPx = playheadPx - el.scrollLeft;
          } else {
            anchorOffsetPx = viewW * 0.5;
            anchorSec = (el.scrollLeft + anchorOffsetPx) / oldPx;
          }
        }
      }

      clearPendingFrameRequests();
      setPxPerSec(newPx);
      if (el) {
        const nextLeft = Math.max(0, anchorSec * newPx - anchorOffsetPx);
        el.scrollLeft = nextLeft;
        setViewport({
          left: nextLeft,
          width: Math.max(320, el.clientWidth - TRACK_HEADER_W),
        });
      }
    });
  };

  const fitTimelineToView = () => {
    const el = scrollRef.current;
    const durMs = getTimelineDurationMs();
    if (!el || durMs <= 0) {
      setPxPerSec(72);
      return;
    }
    const availW = Math.max(320, el.clientWidth - TRACK_HEADER_W - 60);
    const ideal = Math.max(ZOOM_MIN_PX, Math.min(220, availW / (durMs / 1000)));
    setPxPerSec(ideal);
    el.scrollLeft = 0;
    setViewport({ left: 0, width: Math.max(320, el.clientWidth - TRACK_HEADER_W) });
  };

  const handleTimelineWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey) {
      e.preventDefault();
      // Continuous proportional wheel zoom anchored directly under the mouse cursor
      const factor = Math.pow(1.0018, -e.deltaY);
      const basePx = pendingZoomRef.current?.px ?? useEditorStore.getState().pxPerSec;
      applySmoothZoom(basePx * factor, e.clientX);
    } else if (e.shiftKey && scrollRef.current) {
      scrollRef.current.scrollLeft += e.deltaY;
    }
  };

  // Premiere Pro-style proportional edge auto-scroll velocity when dragging near/past viewport edges
  const computeEdgeScrollDelta = (clientX: number, scroller: HTMLDivElement, dtSec: number): number => {
    const EDGE_ZONE_PX = 52;
    const rect = scroller.getBoundingClientRect();
    const viewLeft = rect.left + TRACK_HEADER_W;
    const viewRight = rect.right;
    const clampedDt = Math.min(0.05, Math.max(0.004, dtSec));

    if (clientX < viewLeft + EDGE_ZONE_PX && scroller.scrollLeft > 0) {
      const depth = viewLeft + EDGE_ZONE_PX - clientX;
      const norm = Math.min(4.2, depth / EDGE_ZONE_PX);
      const speedPxPerSec = Math.min(8500, 180 + Math.pow(norm, 2.2) * 540);
      return -speedPxPerSec * clampedDt;
    }
    const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    if (clientX > viewRight - EDGE_ZONE_PX && scroller.scrollLeft < maxScroll) {
      const depth = clientX - (viewRight - EDGE_ZONE_PX);
      const norm = Math.min(4.2, depth / EDGE_ZONE_PX);
      const speedPxPerSec = Math.min(8500, 180 + Math.pow(norm, 2.2) * 540);
      return speedPxPerSec * clampedDt;
    }
    return 0;
  };

  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    setIsPlaying(false);
    scrubbingRef.current = true;

    let lastClientX = e.clientX;
    let rafId = 0;
    let lastTs = performance.now();

    const scrubToClientX = (cx: number) => {
      const el = scrollRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const viewW = Math.max(120, el.clientWidth - TRACK_HEADER_W);
      const localX = Math.max(0, Math.min(viewW, cx - (rect.left + TRACK_HEADER_W)));
      const timelineX = el.scrollLeft + localX;
      const ms = Math.max(0, Math.round((timelineX / useEditorStore.getState().pxPerSec) * 1000));
      setPlayheadMs(ms);
    };

    scrubToClientX(lastClientX);

    const tick = (now: number) => {
      if (!scrubbingRef.current) return;
      const dtSec = (now - lastTs) / 1000;
      lastTs = now;
      const el = scrollRef.current;
      if (el) {
        const delta = computeEdgeScrollDelta(lastClientX, el, dtSec);
        if (delta !== 0) {
          const prev = el.scrollLeft;
          el.scrollLeft = Math.max(0, prev + delta);
          if (el.scrollLeft !== prev) {
            scrubToClientX(lastClientX);
          }
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);

    const onMove = (ev: PointerEvent) => {
      lastClientX = ev.clientX;
      scrubToClientX(lastClientX);
    };

    const onUp = () => {
      scrubbingRef.current = false;
      cancelAnimationFrame(rafId);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const startClipInteraction = (
    e: React.PointerEvent,
    clip: TimelineClip,
    trackIdx: number,
    mode: DragMode
  ) => {
    e.stopPropagation();
    const tr = tracks[trackIdx];
    if (tr?.locked) return;

    // Blade tool: single click slices right under the cursor!
    if (activeTool === 'blade' && mode === 'move') {
      const cutMs = clientXToMs(e.clientX);
      splitClipAtTime(clip.id, cutMs);
      setBladeHover(null);
      return;
    }

    // Slip (Y tool or Alt+Drag) & Slide (Shift+Slip or Shift+Alt+Drag)
    let resolvedMode: DragMode = mode;
    if (mode === 'move' && (activeTool === 'slip' || e.altKey)) {
      resolvedMode = e.shiftKey ? 'slide' : 'slip';
    }

    // Ctrl/Cmd+Click toggles individual clip; Shift+Click range-selects from anchor
    if (resolvedMode === 'move') {
      if (e.ctrlKey || e.metaKey) {
        selectClip(clip.id, 'toggle');
        return;
      }
      if (e.shiftKey) {
        selectClip(clip.id, 'range');
        return;
      }
    }

    const stNow = useEditorStore.getState();
    const alreadyInMulti =
      resolvedMode === 'move' &&
      stNow.selectedClipIds.length > 1 &&
      stNow.selectedClipIds.includes(clip.id);

    if (!alreadyInMulti) {
      selectClip(clip.id, 'replace');
    }

    const stAfter = useEditorStore.getState();
    const lockedTrackIds = new Set(stAfter.tracks.filter((t) => t.locked).map((t) => t.id));
    const trackIdxMap = new Map(stAfter.tracks.map((t, idx) => [t.id, idx]));
    const activeGroupIds =
      resolvedMode === 'move' && stAfter.selectedClipIds.length > 1 && stAfter.selectedClipIds.includes(clip.id)
        ? stAfter.selectedClipIds
        : [clip.id];
    const groupItems = stAfter.clips
      .filter((c) => activeGroupIds.includes(c.id) && !lockedTrackIds.has(c.trackId))
      .map((c) => ({
        clipId: c.id,
        origStartMs: c.timelineStartMs,
        origTrackIdx: trackIdxMap.get(c.trackId) ?? 0,
      }));
    const minGroupStartMs =
      groupItems.length > 0 ? Math.min(...groupItems.map((g) => g.origStartMs)) : clip.timelineStartMs;
    const ignoreSet = new Set(groupItems.map((g) => g.clipId));

    const clipTrackType: TrackType =
      clip.kind === 'text' ? 'text' : clip.kind === 'audio' ? 'audio' : 'video';

    dragRef.current = {
      clipId: clip.id,
      mode: resolvedMode,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startScrollLeft: scrollRef.current?.scrollLeft ?? 0,
      origStartMs: clip.timelineStartMs,
      origDurMs: clip.durationMs,
      origSourceStartMs: clip.sourceStartMs,
      origSpeed: clip.speed,
      origTrackIdx: trackIdx,
      origFadeInMs: clip.fadeInMs,
      origFadeOutMs: clip.fadeOutMs,
      snapshotCommitted: false,
      wasAlreadyMultiSelected: alreadyInMulti,
      spawnedAutoTrack: false,
      clipTrackType,
      groupItems,
      minGroupStartMs,
    };

    let lastClientX = e.clientX;
    let lastClientY = e.clientY;
    let dragRafId = 0;
    let lastTs = performance.now();

    const applyDragAt = (clientX: number, clientY: number) => {
      const d = dragRef.current;
      if (!d) return;
      const scrollDelta = (scrollRef.current?.scrollLeft ?? 0) - d.startScrollLeft;
      const dxPx = clientX - d.startClientX + scrollDelta;
      const dyPx = clientY - d.startClientY;
      if (!d.snapshotCommitted && (Math.abs(dxPx) > 2 || Math.abs(dyPx) > 4)) {
        commitHistorySnapshot();
        d.snapshotCommitted = true;
      }
      if (!d.snapshotCommitted) return;

      let st = useEditorStore.getState();
      const dxMs = (dxPx / st.pxPerSec) * 1000;

      if (d.mode === 'move') {
        const rowShift = Math.round(dyPx / TRACK_ROW_H);

        if (d.groupItems.length > 1) {
          const snappedLeader = snapMsFresh(Math.max(0, d.origStartMs + dxMs), ignoreSet);
          const rawDelta = snappedLeader - d.origStartMs;
          const clampedDelta = Math.max(-d.minGroupStartMs, rawDelta);

          // Auto-spawn a new track if a homogeneous multi-selection is dragged past its track-group boundary
          const groupClips = st.clips.filter((c) => ignoreSet.has(c.id));
          const allSameType = groupClips.every((c) => {
            const t: TrackType = c.kind === 'text' ? 'text' : c.kind === 'audio' ? 'audio' : 'video';
            return t === d.clipTrackType;
          });
          if (allSameType && !d.spawnedAutoTrack && rowShift !== 0) {
            const sameIdxs = st.tracks
              .map((t, i) => (t.type === d.clipTrackType ? i : -1))
              .filter((i) => i >= 0);
            const minSame = sameIdxs[0] ?? 0;
            const maxSame = sameIdxs[sameIdxs.length - 1] ?? st.tracks.length - 1;
            const minDesired = Math.min(...d.groupItems.map((g) => g.origTrackIdx + rowShift));
            const maxDesired = Math.max(...d.groupItems.map((g) => g.origTrackIdx + rowShift));
            const shouldSpawnUp = d.clipTrackType !== 'audio' && minDesired < minSame;
            const shouldSpawnDown = d.clipTrackType === 'audio' && maxDesired > maxSame;
            if (shouldSpawnUp || shouldSpawnDown) {
              addTrack(d.clipTrackType);
              d.spawnedAutoTrack = true;
              if (shouldSpawnUp) {
                d.origTrackIdx += 1;
                d.groupItems.forEach((g) => {
                  g.origTrackIdx += 1;
                });
              }
              st = useEditorStore.getState();
            }
          }

          moveClipsBatch(
            d.groupItems.map((item) => {
              const targetIdx = Math.max(0, Math.min(st.tracks.length - 1, item.origTrackIdx + rowShift));
              return {
                clipId: item.clipId,
                newStartMs: item.origStartMs + clampedDelta,
                newTrackId: st.tracks[targetIdx]?.id,
              };
            })
          );
        } else {
          const snappedStart = snapMsFresh(Math.max(0, d.origStartMs + dxMs), ignoreSet);
          const sameIdxs = st.tracks
            .map((t, i) => (t.type === d.clipTrackType ? i : -1))
            .filter((i) => i >= 0);
          const minSame = sameIdxs[0] ?? 0;
          const maxSame = sameIdxs[sameIdxs.length - 1] ?? st.tracks.length - 1;
          const desiredIdx = d.origTrackIdx + rowShift;

          // Premiere/CapCut Drag-to-Spawn:
          // - Drag Video or Caption UP past top-most same-type track -> auto-creates V3 / T2 above!
          // - Drag Audio DOWN past bottom-most audio track -> auto-creates A3 below!
          const spawnAbove = d.clipTrackType !== 'audio' && desiredIdx < minSame;
          const spawnBelow = d.clipTrackType === 'audio' && desiredIdx > maxSame;

          if ((spawnAbove || spawnBelow) && !d.spawnedAutoTrack) {
            const newId = spawnTrackAndMoveClip(d.clipId, snappedStart, d.clipTrackType, false);
            if (newId) {
              d.spawnedAutoTrack = true;
              if (spawnAbove) {
                // New track was inserted above origTrackIdx — shift anchor so dragging back down returns cleanly
                d.origTrackIdx += 1;
              }
            }
          } else {
            const clampedIdx = Math.max(minSame, Math.min(maxSame, desiredIdx));
            moveClip(d.clipId, snappedStart, st.tracks[clampedIdx]?.id, false);
          }
        }
      } else if (d.mode === 'trim-left') {
        const snapped = snapMsFresh(d.origStartMs + dxMs, ignoreSet);
        trimClipLeft(d.clipId, snapped, false, stAfter);
      } else if (d.mode === 'trim-right') {
        const snappedEnd = snapMsFresh(d.origStartMs + d.origDurMs + dxMs, ignoreSet);
        trimClipRight(d.clipId, Math.max(35, snappedEnd - d.origStartMs), false, stAfter);
      } else if (d.mode === 'fade-in') {
        const nextFade = Math.max(0, Math.min(d.origDurMs * 0.5, Math.round(d.origFadeInMs + dxMs)));
        updateClip(d.clipId, { fadeInMs: nextFade }, false);
      } else if (d.mode === 'fade-out') {
        const nextFade = Math.max(0, Math.min(d.origDurMs * 0.5, Math.round(d.origFadeOutMs - dxMs)));
        updateClip(d.clipId, { fadeOutMs: nextFade }, false);
      } else if (d.mode === 'slip') {
        // Dragging right shifts source earlier (like pulling film reel under a fixed window)
        const nextSrcStart = d.origSourceStartMs - dxMs * d.origSpeed;
        slipClipSource(d.clipId, nextSrcStart, false, stAfter);
      } else if (d.mode === 'slide') {
        const snapped = snapMsFresh(Math.max(0, d.origStartMs + dxMs), ignoreSet);
        slideClipBetweenNeighbors(d.clipId, snapped, false, stAfter);
      }
    };

    const allowEdgeScroll =
      resolvedMode === 'move' ||
      resolvedMode === 'trim-left' ||
      resolvedMode === 'trim-right' ||
      resolvedMode === 'slide';

    const dragTick = (now: number) => {
      const d = dragRef.current;
      if (!d) return;
      const dtSec = (now - lastTs) / 1000;
      lastTs = now;
      if (allowEdgeScroll && d.snapshotCommitted) {
        const el = scrollRef.current;
        if (el) {
          const delta = computeEdgeScrollDelta(lastClientX, el, dtSec);
          if (delta !== 0) {
            const prev = el.scrollLeft;
            el.scrollLeft = Math.max(0, prev + delta);
            if (el.scrollLeft !== prev) {
              applyDragAt(lastClientX, lastClientY);
            }
          }
        }
      }
      dragRafId = requestAnimationFrame(dragTick);
    };
    dragRafId = requestAnimationFrame(dragTick);

    const onMove = (ev: PointerEvent) => {
      lastClientX = ev.clientX;
      lastClientY = ev.clientY;
      applyDragAt(lastClientX, lastClientY);
    };

    const onUp = () => {
      const d = dragRef.current;
      // Plain click (no drag) on an item inside a multi-selection narrows to that single clip
      if (d && d.wasAlreadyMultiSelected && !d.snapshotCommitted) {
        selectClip(d.clipId, 'replace');
      } else if (d && d.mode === 'move' && d.snapshotCommitted) {
        finalizeClipDrop(d.groupItems.map((g) => g.clipId));
      }
      dragRef.current = null;
      cancelAnimationFrame(dragRafId);
      setSnapGuideMs(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // Drag-select Marquee Rubber-Band Box on empty track lanes (Select mode)
  const startMarqueeSelection = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.target !== e.currentTarget) return;
    if (activeTool === 'blade') {
      setPlayheadMs(clientXToMs(e.clientX));
      return;
    }
    const wrap = tracksWrapRef.current;
    if (!wrap) return;
    const wrapRect = wrap.getBoundingClientRect();
    const startX = e.clientX - wrapRect.left;
    const startY = e.clientY - wrapRect.top;
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const baseIds = additive ? [...useEditorStore.getState().selectedClipIds] : [];
    let dragged = false;
    let active = true;
    let lastClientX = e.clientX;
    let lastClientY = e.clientY;
    let marqueeRafId = 0;
    let lastTs = performance.now();

    const updateMarquee = (clientX: number, clientY: number) => {
      const curRect = wrap.getBoundingClientRect();
      const curX = clientX - curRect.left;
      const curY = clientY - curRect.top;
      if (!dragged && Math.hypot(curX - startX, curY - startY) < 5) return;
      dragged = true;

      const left = Math.max(TRACK_HEADER_W, Math.min(startX, curX));
      const right = Math.max(TRACK_HEADER_W, Math.max(startX, curX));
      const top = Math.max(0, Math.min(startY, curY));
      const bottom = Math.max(0, Math.max(startY, curY));
      setMarqueeRect({ left, top, width: right - left, height: bottom - top });

      const st = useEditorStore.getState();
      const lockedTrackIds = new Set(st.tracks.filter((t) => t.locked).map((t) => t.id));
      const trackRowMap = new Map(st.tracks.map((t, idx) => [t.id, idx]));
      const hitIds: string[] = [];
      for (const c of st.clips) {
        if (lockedTrackIds.has(c.trackId)) continue;
        const row = trackRowMap.get(c.trackId);
        if (row === undefined) continue;
        const cTop = row * TRACK_ROW_H + 4;
        const cBottom = (row + 1) * TRACK_ROW_H - 4;
        const cLeft = TRACK_HEADER_W + (c.timelineStartMs / 1000) * st.pxPerSec;
        const cRight = cLeft + Math.max(20, (c.durationMs / 1000) * st.pxPerSec);
        if (cLeft < right && cRight > left && cTop < bottom && cBottom > top) {
          hitIds.push(c.id);
        }
      }
      selectClipIds(Array.from(new Set([...baseIds, ...hitIds])), false);
    };

    const marqueeTick = (now: number) => {
      if (!active) return;
      const dtSec = (now - lastTs) / 1000;
      lastTs = now;
      if (dragged) {
        const el = scrollRef.current;
        if (el) {
          const delta = computeEdgeScrollDelta(lastClientX, el, dtSec);
          if (delta !== 0) {
            const prev = el.scrollLeft;
            el.scrollLeft = Math.max(0, prev + delta);
            if (el.scrollLeft !== prev) {
              updateMarquee(lastClientX, lastClientY);
            }
          }
        }
      }
      marqueeRafId = requestAnimationFrame(marqueeTick);
    };
    marqueeRafId = requestAnimationFrame(marqueeTick);

    const onMove = (ev: PointerEvent) => {
      lastClientX = ev.clientX;
      lastClientY = ev.clientY;
      updateMarquee(lastClientX, lastClientY);
    };

    const onUp = (ev: PointerEvent) => {
      active = false;
      cancelAnimationFrame(marqueeRafId);
      setMarqueeRect(null);
      if (!dragged) {
        if (!additive) clearSelection();
        setPlayheadMs(clientXToMs(ev.clientX));
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleClipEffectDrop = async (e: React.DragEvent, targetClip: TimelineClip) => {
    const raw = e.dataTransfer.getData('application/x-shutdacut-effect');
    if (!raw) return;
    e.preventDefault();
    e.stopPropagation();
    setEffectDropClipId(null);
    try {
      const payload = JSON.parse(raw) as
        | { kind: 'lut'; lutPath: string; lutName: string }
        | { kind: 'videoFx'; fxKey: keyof ClipVideoFx; fxVal: number; label: string }
        | { kind: 'transition'; transitionType: TransitionTypeId; durationMs: number }
        | { kind: 'packItem'; filePath: string; category: LocalEffectCategory; blendMode?: BlendModeId; name: string }
        | { kind: 'adjustment' };
      if (payload.kind === 'lut') {
        if (targetClip.kind === 'video' || targetClip.kind === 'image' || targetClip.kind === 'adjustment') {
          applyCubeLutToClip(targetClip.id, payload.lutPath, payload.lutName);
        } else {
          pushToast('Drop LUTs onto a video, image, or Adjustment Layer clip', 'info');
        }
        return;
      }
      if (payload.kind === 'videoFx') {
        if (targetClip.kind === 'video' || targetClip.kind === 'image' || targetClip.kind === 'adjustment') {
          applyVideoFxToClip(targetClip.id, { [payload.fxKey]: payload.fxVal });
        } else {
          pushToast('Drop Video FX onto a video, image, or Adjustment Layer clip', 'info');
        }
        return;
      }
      if (payload.kind === 'transition') {
        setClipTransition(targetClip.id, payload.transitionType, payload.durationMs);
        return;
      }
      if (payload.kind === 'packItem' && payload.category === 'lut') {
        if (targetClip.kind === 'video' || targetClip.kind === 'image' || targetClip.kind === 'adjustment') {
          applyCubeLutToClip(targetClip.id, payload.filePath, payload.name);
        }
        return;
      }
    } catch {
      // ignore malformed drag payload
    }
  };

  const handleTrackDrop = async (e: React.DragEvent, track: Track) => {
    e.preventDefault();
    setEffectDropClipId(null);
    const st = useEditorStore.getState();
    const dropCursorMs = snapMsFresh(clientXToMs(e.clientX), new Set());
    setSnapGuideMs(null);

    const effectRaw = e.dataTransfer.getData('application/x-shutdacut-effect');
    if (effectRaw) {
      try {
        const payload = JSON.parse(effectRaw) as
          | { kind: 'adjustment' }
          | { kind: 'musicTheme'; themeId: import('../../shared/types').MusicBackdropThemeId; styleLyrics?: boolean }
          | { kind: 'lut'; lutPath: string; lutName: string }
          | { kind: 'videoFx'; fxKey: keyof ClipVideoFx; fxVal: number; label: string }
          | { kind: 'transition'; transitionType: TransitionTypeId; durationMs: number }
          | { kind: 'packItem'; filePath: string; category: LocalEffectCategory; blendMode?: BlendModeId; name: string };
        if (payload.kind === 'adjustment') {
          const targetTrackId = track.type === 'video' && !track.locked ? track.id : undefined;
          addAdjustmentLayer(dropCursorMs, 5000, targetTrackId);
          return;
        }
        if (payload.kind === 'musicTheme') {
          useEditorStore.getState().applyMusicTheme(payload.themeId, {
            atMs: dropCursorMs,
            styleLyrics: payload.styleLyrics !== false,
            forceNew: true,
          });
          return;
        }
        if (payload.kind === 'packItem') {
          if (payload.category === 'lut') {
            pushToast('Drop 3D LUTs directly onto a clip or Adjustment Layer', 'info');
            return;
          }
          if (!window.shutdacut) return;
          const probed = await window.shutdacut.probeMediaFile(payload.filePath);
          const isShortAnim = probed.kind === 'video' && (probed.durationMs || 0) <= 6500;
          if (payload.category === 'overlay') {
            addEffectAssetToTimeline(probed, {
              trackId: track.type === 'video' && !track.locked ? track.id : 'track-v2',
              blendMode: payload.blendMode || 'screen',
              scale: 1,
              fit: 'cover',
              atMs: dropCursorMs,
              loop: isShortAnim,
            });
          } else if (payload.category === 'sticker') {
            addEffectAssetToTimeline(probed, {
              trackId: track.type === 'video' && !track.locked ? track.id : 'track-v2',
              blendMode: 'normal',
              scale: 0.55,
              fit: 'contain',
              atMs: dropCursorMs,
              loop: isShortAnim,
            });
          } else {
            addEffectAssetToTimeline(probed, {
              trackId: track.type === 'audio' && !track.locked ? track.id : 'track-a2',
              atMs: dropCursorMs,
            });
          }
          return;
        }
        if (payload.kind === 'lut' || payload.kind === 'videoFx' || payload.kind === 'transition') {
          const hit = st.clips.find(
            (c) =>
              c.trackId === track.id &&
              dropCursorMs >= c.timelineStartMs &&
              dropCursorMs <= c.timelineStartMs + c.durationMs
          );
          if (hit) {
            if (payload.kind === 'lut') applyCubeLutToClip(hit.id, payload.lutPath, payload.lutName);
            else if (payload.kind === 'videoFx') applyVideoFxToClip(hit.id, { [payload.fxKey]: payload.fxVal });
            else setClipTransition(hit.id, payload.transitionType, payload.durationMs);
          } else {
            pushToast('Drop LUTs, Video FX, or Transitions directly onto a clip', 'info');
          }
          return;
        }
      } catch {
        // ignore
      }
      return;
    }

    const resolveCompatibleTrackId = (kind: MediaAsset['kind']): string => {
      if (kind === 'audio' && track.type === 'audio' && !track.locked) return track.id;
      if ((kind === 'video' || kind === 'image') && track.type === 'video' && !track.locked) return track.id;
      if (kind === 'audio') return st.tracks.find((t) => t.type === 'audio' && !t.locked)?.id || 'track-a2';
      return st.tracks.find((t) => t.type === 'video' && !t.locked)?.id || 'track-v1';
    };

    // Place at exact cursor drop position (or 0:00 if dropped near start on an empty lane)
    const resolveDropStartMs = (targetTrackId: string, offsetCursorMs?: number): number => {
      if (offsetCursorMs !== undefined) return Math.max(0, Math.round(offsetCursorMs));
      const existing = useEditorStore.getState().clips.filter((c) => c.trackId === targetTrackId);
      if (existing.length === 0 && dropCursorMs < 250) return 0;
      return Math.max(0, Math.round(dropCursorMs));
    };

    const assetId = e.dataTransfer.getData('application/x-shutdacut-asset');
    if (assetId) {
      const asset = st.assets.find((a) => a.id === assetId);
      if (!asset) return;
      const targetTrackId = resolveCompatibleTrackId(asset.kind);
      const beforeIds = new Set(useEditorStore.getState().clips.map((c) => c.id));
      addAssetToTimeline(assetId, targetTrackId, resolveDropStartMs(targetTrackId));
      const addedIds = useEditorStore
        .getState()
        .clips.filter((c) => !beforeIds.has(c.id))
        .map((c) => c.id);
      if (addedIds.length > 0) finalizeClipDrop(addedIds);
      return;
    }
    if (e.dataTransfer.files.length > 0 && window.shutdacut) {
      const paths = Array.from(e.dataTransfer.files)
        .map((f) => window.shutdacut!.getPathForFile(f))
        .filter(Boolean);
      if (paths.length > 0) {
        if (paths.length > 12) {
          useEditorStore.getState().pushToast(`Importing ${paths.length} dropped files safely in batches…`, 'info');
        }
        let batchCursorMs = dropCursorMs;
        const res = await importMediaPathsBatched(paths, {
          concurrency: 3,
          onBatchImported: (batch) => {
            batch.forEach((a) => {
              const targetTrackId = resolveCompatibleTrackId(a.kind);
              const beforeIds = new Set(useEditorStore.getState().clips.map((c) => c.id));
              addAssetToTimeline(a.id, targetTrackId, resolveDropStartMs(targetTrackId, batchCursorMs));
              const added = useEditorStore.getState().clips.filter((c) => !beforeIds.has(c.id));
              if (added.length > 0) {
                finalizeClipDrop(added.map((c) => c.id));
                batchCursorMs += added[0].durationMs;
              }
            });
          },
        });
        if (res.imported.length > 1) {
          useEditorStore
            .getState()
            .pushToast(`Added ${res.imported.length} files to timeline`, 'success');
        }
      }
    }
  };

  // Adaptive Premiere-style Ruler (virtualized to visible viewport so 1400px/s stays 60fps!)
  const visStartPx = Math.max(0, viewport.left - 240);
  const visEndPx = viewport.left + viewport.width + 240;

  const { majorStepSec, minorStepSec, showFrameLabels } = useMemo(() => {
    if (pxPerSec >= 900) {
      return { majorStepSec: 2 / safeFps, minorStepSec: 1 / safeFps, showFrameLabels: true };
    }
    if (pxPerSec >= 480) {
      return { majorStepSec: 5 / safeFps, minorStepSec: 1 / safeFps, showFrameLabels: true };
    }
    if (pxPerSec >= 240) {
      return { majorStepSec: 0.5, minorStepSec: 5 / safeFps, showFrameLabels: true };
    }
    if (pxPerSec >= 120) {
      return { majorStepSec: 1, minorStepSec: 0.2, showFrameLabels: false };
    }
    if (pxPerSec >= 60) {
      return { majorStepSec: 2, minorStepSec: 0.5, showFrameLabels: false };
    }
    if (pxPerSec >= 30) {
      return { majorStepSec: 5, minorStepSec: 1, showFrameLabels: false };
    }
    if (pxPerSec >= 14) {
      return { majorStepSec: 10, minorStepSec: 2, showFrameLabels: false };
    }
    if (pxPerSec >= 7) {
      return { majorStepSec: 15, minorStepSec: 5, showFrameLabels: false };
    }
    if (pxPerSec >= 3.2) {
      return { majorStepSec: 30, minorStepSec: 10, showFrameLabels: false };
    }
    if (pxPerSec >= 1.5) {
      return { majorStepSec: 60, minorStepSec: 15, showFrameLabels: false };
    }
    if (pxPerSec >= 0.8) {
      return { majorStepSec: 120, minorStepSec: 30, showFrameLabels: false };
    }
    return { majorStepSec: 300, minorStepSec: 60, showFrameLabels: false };
  }, [pxPerSec, safeFps]);

  const rulerTicks = useMemo(() => {
    const out: Array<{ sec: number; major: boolean; key: string }> = [];
    const startSec = Math.max(0, visStartPx / pxPerSec);
    const endSec = Math.min(totalSec, visEndPx / pxPerSec);
    const firstIdx = Math.max(0, Math.floor(startSec / minorStepSec));
    const lastIdx = Math.ceil(endSec / minorStepSec);
    const ratio = Math.max(1, Math.round(majorStepSec / minorStepSec));
    for (let i = firstIdx; i <= lastIdx; i++) {
      const sec = i * minorStepSec;
      if (sec > totalSec + 1e-4) break;
      out.push({ sec, major: i % ratio === 0, key: `${i}` });
    }
    return out;
  }, [visStartPx, visEndPx, pxPerSec, totalSec, majorStepSec, minorStepSec]);

  const initialPlayheadMs = getPlayheadMs();
  const initialPlayheadX = (initialPlayheadMs / 1000) * pxPerSec;

  return (
    <section
      style={{ height }}
      className="shrink-0 studio-panel flex flex-col"
    >
      {/* Compact Pro Timeline Toolbar */}
      <div className="h-9 shrink-0 px-2.5 border-b border-[var(--hairline)] bg-carbon-850 flex items-center justify-between gap-2 overflow-hidden">
        <div className="flex items-center gap-1 min-w-0">
          {/* Undo / Redo */}
          <button
            onClick={undo}
            disabled={undoStack.length === 0}
            className="p-1.5 rounded text-[#9AA0AC] hover:text-[#F1F3F5] hover:bg-carbon-750 disabled:opacity-30"
            title="Undo (Ctrl+Z)"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={redo}
            disabled={redoStack.length === 0}
            className="p-1.5 rounded text-[#9AA0AC] hover:text-[#F1F3F5] hover:bg-carbon-750 disabled:opacity-30"
            title="Redo (Ctrl+Y)"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>

          <div className="h-4 w-px bg-[var(--hairline-strong)] mx-1" />

          {/* Select (V) & Blade (B) Tools — click Blade again to toggle back to Select */}
          <div className="flex items-center bg-carbon-900 border border-[var(--hairline)] rounded p-0.5 gap-0.5">
            <button
              onClick={() => setActiveTool('select')}
              className={`h-6 px-2 rounded text-[11px] font-medium flex items-center gap-1 transition-colors ${
                activeTool === 'select'
                  ? 'bg-carbon-750 text-ink font-semibold shadow-sm'
                  : 'text-ink-muted hover:text-ink-2'
              }`}
              title="Select & Move Tool (V)"
            >
              <StudioSelectIcon className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Select</span>
              <span className="text-[9px] font-mono opacity-60">V</span>
            </button>
            <button
              onClick={() => setActiveTool(activeTool === 'blade' ? 'select' : 'blade')}
              className={`h-6 px-2 rounded text-[11px] font-medium flex items-center gap-1 transition-colors ${
                activeTool === 'blade'
                  ? 'bg-signal-500 text-signal-fg font-bold shadow-sm'
                  : 'text-ink-muted hover:text-ink-2'
              }`}
              title="Blade Cut Tool (B) — click again to deselect back to Select"
            >
              <StudioBladeIcon className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Blade</span>
              <span className="text-[9px] font-mono opacity-75">B</span>
            </button>
            <button
              onClick={() => setActiveTool(activeTool === 'slip' ? 'select' : 'slip')}
              className={`h-6 px-2 rounded text-[11px] font-medium flex items-center gap-1 transition-colors ${
                activeTool === 'slip'
                  ? 'bg-signal-500 text-signal-fg font-bold shadow-sm'
                  : 'text-ink-muted hover:text-ink-2'
              }`}
              title="Slip / Slide Tool (Y) — Drag clip to slip source in/out; hold Shift to slide between neighbors"
            >
              <StudioSlipIcon className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Slip</span>
              <span className="text-[9px] font-mono opacity-75">Y</span>
            </button>
          </div>

          <button
            onClick={splitAtPlayhead}
            className="h-6 px-2 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline)] text-[11px] text-ink-2 hover:text-ink transition-colors flex items-center gap-1"
            title="Split at playhead (C)"
          >
            <StudioSplitIcon className="w-3.5 h-3.5 text-signal-500" />
            <span>Split</span>
            <span className="text-[9px] font-mono opacity-60">C</span>
          </button>

          <button
            disabled={selectedClipIds.length === 0}
            onClick={() => deleteSelectedClips()}
            className="p-1.5 rounded text-[#9AA0AC] hover:text-rose-500 hover:bg-carbon-750 disabled:opacity-30"
            title={
              selectedClipIds.length > 1
                ? `Delete ${selectedClipIds.length} selected clips (Del)`
                : 'Delete selected clip (Del)'
            }
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>

          {selectedClipIds.length > 1 && (
            <>
              <button
                onClick={clearSelection}
                className="h-6 px-2 rounded bg-signal-500/15 border border-signal-500/40 text-[10px] font-mono font-semibold text-signal-500 hover:bg-signal-500/25 flex items-center gap-1"
                title="Click or press Esc to clear multi-selection"
              >
                <span>{selectedClipIds.length} sel</span>
                <X className="w-2.5 h-2.5" />
              </button>
              {(() => {
                const audioSelCount = selectedClipIds.filter((id) => {
                  const c = clips.find((cl) => cl.id === id);
                  if (!c || !c.assetId) return false;
                  const a = assetMap.get(c.assetId);
                  return Boolean(a && (c.kind === 'audio' || (c.kind === 'video' && a.hasAudio)));
                }).length;
                if (audioSelCount < 2) return null;
                return (
                  <button
                    disabled={syncingAudio}
                    onClick={async () => {
                      setSyncingAudio(true);
                      try {
                        await syncSelectedClipsByAudio();
                      } finally {
                        setSyncingAudio(false);
                      }
                    }}
                    className="h-6 px-2 rounded bg-carbon-800 hover:bg-carbon-750 border border-signal-500/50 text-[10px] font-semibold text-signal-400 hover:text-signal-300 flex items-center gap-1 disabled:opacity-50"
                    title="Align by shared audio. The first selected audio clip is the reference, followed by V1 if only videos are selected."
                  >
                    <AudioWaveform className="w-3 h-3" />
                    <span>{syncingAudio ? 'Syncing…' : 'Sync Audio'}</span>
                  </button>
                );
              })()}
            </>
          )}

          <div className="h-4 w-px bg-[var(--hairline-strong)] mx-1" />

          {/* High-Contrast Snapping & Ripple Toggles (crisp in both Dark & Light themes) */}
          <button
            onClick={() => setSnapEnabled(!snapEnabled)}
            className={`h-6 px-2 rounded text-[11px] font-semibold flex items-center gap-1 border transition-colors ${
              snapEnabled
                ? 'bg-signal-500 text-signal-fg border-signal-600 shadow-sm'
                : 'bg-carbon-900 text-ink-muted hover:text-ink-2 border-[var(--hairline)]'
            }`}
            title="Magnetic Snapping (N) — click to toggle"
          >
            <StudioMagnetIcon className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Snap</span>
          </button>
          <button
            onClick={() => setRippleMode(!rippleMode)}
            className={`h-6 px-2 rounded text-[11px] font-semibold flex items-center gap-1 border transition-colors ${
              rippleMode
                ? 'bg-signal-500 text-signal-fg border-signal-600 shadow-sm'
                : 'bg-carbon-900 text-ink-muted hover:text-ink-2 border-[var(--hairline)]'
            }`}
            title="Ripple Delete (R) — click to toggle"
          >
            <StudioRippleIcon className="w-3.5 h-3.5" />
            <span>Ripple</span>
          </button>

          <div className="h-4 w-px bg-[var(--hairline-strong)] mx-1 hidden lg:block" />

          {/* Markers + In/Out Points */}
          <button
            onClick={() => addMarker()}
            className="hidden lg:flex h-6 px-2 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline)] text-[11px] text-[#9AA0AC] hover:text-signal-400 items-center gap-1"
            title="Drop chapter marker at playhead (M)"
          >
            <Bookmark className="w-3 h-3" />
            <span>Marker</span>
          </button>

          {flaggedClips.length > 0 && (
            <button
              onClick={() => {
                const idx = flagJumpIdx % flaggedClips.length;
                const target = flaggedClips[idx];
                if (target) {
                  setPlayheadMs(target.timelineStartMs);
                  selectClip(target.id, 'replace');
                  setFlagJumpIdx((idx + 1) % flaggedClips.length);
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                clearAllReviewFlags();
              }}
              className="flex h-6 px-2 rounded bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/45 text-[10.5px] font-mono text-rose-300 items-center gap-1"
              title="Click to jump to next AI-flagged clip · Right-click to clear all flags"
            >
              <Flag className="w-3 h-3" />
              <span>Flags ({flaggedClips.length})</span>
            </button>
          )}

          {markers.length >= 2 && (
            <button
              onClick={() => autoCutSelectedToBeats(2)}
              onContextMenu={(e) => {
                e.preventDefault();
                autoCutSelectedToBeats(1);
              }}
              className="hidden lg:flex h-6 px-2 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-[10.5px] font-mono text-emerald-300 items-center gap-1"
              title="Auto-Cut selected clips (or V1) onto every 2nd beat marker · Right-click for every 1st beat"
            >
              <span>♩ Auto-Cut</span>
            </button>
          )}

          <div className="hidden xl:flex items-center gap-0.5">
            <button
              onClick={() => setInPoint()}
              className="h-6 px-1.5 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline)] text-[10px] font-mono text-[#9AA0AC] hover:text-[#F1F3F5]"
              title="Mark In (I)"
            >
              [I
            </button>
            <button
              onClick={() => setOutPoint()}
              className="h-6 px-1.5 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline)] text-[10px] font-mono text-[#9AA0AC] hover:text-[#F1F3F5]"
              title="Mark Out (O)"
            >
              O]
            </button>
            {(inPointMs !== null || outPointMs !== null) && (
              <button
                onClick={clearInOut}
                className="h-6 px-1.5 rounded bg-carbon-800 hover:bg-rose-500/20 text-[10px] font-mono text-signal-400"
                title="Clear In/Out range"
              >
                ×
              </button>
            )}
          </div>
        </div>

        {/* Right: Fit + Zoom + VU Meter Toggle (Track +V/-V/+A/-A lives cleanly in track header footer) */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={fitTimelineToView}
            className="p-1 rounded text-[#9AA0AC] hover:text-[#F1F3F5] hover:bg-carbon-750"
            title="Fit timeline to window (Shift+Z)"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>

          <div className="flex items-center gap-1.5">
            <button
              onClick={() => applySmoothZoom(pxPerSec / 1.25)}
              className="p-1 rounded text-[#9AA0AC] hover:text-[#F1F3F5] hover:bg-carbon-750 transition-colors"
              title="Zoom out"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.002}
              value={pxToZoomSlider(pxPerSec)}
              onChange={(e) => applySmoothZoom(zoomSliderToPx(Number(e.target.value)))}
              className="pro-slider !w-28"
              title={`Timeline zoom (${Math.round((pxPerSec / 72) * 100)}%)`}
            />
            <button
              onClick={() => applySmoothZoom(pxPerSec * 1.25)}
              className="p-1 rounded text-[#9AA0AC] hover:text-[#F1F3F5] hover:bg-carbon-750 transition-colors"
              title="Zoom in"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            onClick={() => togglePanel('meter')}
            className={`p-1.5 rounded border transition-colors ${
              showAudioMeter
                ? 'bg-carbon-750 text-emerald-400 border-[var(--hairline-strong)]'
                : 'bg-carbon-900 text-[#636976] border-[var(--hairline)]'
            }`}
            title="Toggle Stereo Audio Meter"
          >
            <Activity className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Main Lower Row: Multi-Track Scrollable Timeline + Slim Stereo Audio Meter */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <div
          ref={scrollRef}
          onWheel={handleTimelineWheel}
          onScroll={handleTimelineScroll}
          className={`flex-1 overflow-auto relative bg-carbon-950 ${
            activeTool === 'blade' ? 'cursor-crosshair' : ''
          }`}
          onClick={(e) => {
            if (e.target === e.currentTarget) selectClip(null);
          }}
        >
          <div
            className="relative"
            style={{ width: TRACK_HEADER_W + timelineWidthPx, minHeight: '100%' }}
          >
            {/* Sticky Ruler + Chapter Markers + In/Out Bracket */}
            <div className="sticky top-0 z-[35] h-9 flex bg-carbon-900 border-b border-[var(--hairline)]">
              <div
                className="sticky left-0 z-40 shrink-0 bg-carbon-900 border-r border-[var(--hairline)] px-2.5 flex items-center justify-between text-[10px] font-mono text-[#636976]"
                style={{ width: TRACK_HEADER_W }}
              >
                <span>TIMELINE</span>
                <span>{tracks.length} TRK</span>
              </div>

              <div
                className="relative flex-1 cursor-ew-resize overflow-hidden"
                onPointerDown={handleRulerPointerDown}
              >
                {/* In/Out Range Highlight */}
                {inPointMs !== null && outPointMs !== null && outPointMs > inPointMs && (
                  <div
                    className="absolute bottom-0 h-1.5 bg-signal-500/45 border-x border-signal-400 pointer-events-none"
                    style={{
                      left: (inPointMs / 1000) * pxPerSec,
                      width: ((outPointMs - inPointMs) / 1000) * pxPerSec,
                    }}
                  />
                )}

                {/* Virtualized Adaptive Premiere-Style Ruler Ticks (Seconds & SMPTE Frames) */}
                {rulerTicks.map((tk) => (
                  <div
                    key={tk.key}
                    className={`absolute bottom-0 pointer-events-none ${
                      tk.major
                        ? 'top-0 border-l border-[var(--hairline-strong)] pl-1 pt-1'
                        : 'h-2.5 border-l border-[var(--hairline)]'
                    }`}
                    style={{ left: tk.sec * pxPerSec }}
                  >
                    {tk.major && (
                      <span className="text-[9px] font-mono text-[#636976] tabular-nums whitespace-nowrap">
                        {formatRulerSec(tk.sec, safeFps, showFrameLabels)}
                      </span>
                    )}
                  </div>
                ))}

                {/* Named Chapter Markers & Compact Emerald Auto-Beat Diamonds */}
                {markers.map((mk) => {
                  const isBeat = Boolean(mk.beatSourceId || mk.id.startsWith('beat-'));
                  if (isBeat) {
                    return (
                      <button
                        key={mk.id}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => setPlayheadMs(mk.timeMs)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          deleteMarker(mk.id);
                        }}
                        className="absolute bottom-1 -translate-x-1/2 w-2.5 h-2.5 flex items-center justify-center z-20 group/beat"
                        style={{ left: (mk.timeMs / 1000) * pxPerSec }}
                        title={`Beat ${mk.label} (${(mk.timeMs / 1000).toFixed(2)}s) — click to jump, right-click to remove`}
                      >
                        <span className="w-1.5 h-1.5 rotate-45 bg-emerald-400 group-hover/beat:scale-125 group-hover/beat:bg-emerald-300 transition-transform shadow-sm" />
                      </button>
                    );
                  }
                  return (
                    <button
                      key={mk.id}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => setPlayheadMs(mk.timeMs)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        deleteMarker(mk.id);
                      }}
                      className="absolute bottom-0.5 flex items-center gap-0.5 -ml-1 px-1 py-0.5 rounded-sm bg-signal-500/20 hover:bg-signal-500/35 border border-signal-500/60 text-[9px] font-mono text-signal-300 z-20"
                      style={{ left: (mk.timeMs / 1000) * pxPerSec }}
                      title={`${mk.label} — click to jump, right-click to remove`}
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-signal-500" />
                      <span>{mk.label}</span>
                    </button>
                  );
                })}

                {/* Floating Playhead Timecode Pill (zero-rerender ref, clamped left so it never overlaps 5 TRK) */}
                <div
                  ref={playheadPillRef}
                  className="absolute top-0.5 -translate-x-1/2 px-1.5 py-0.5 rounded-sm bg-playhead text-[#0C0D0F] text-[9px] font-mono font-bold tabular-nums pointer-events-none z-20 shadow"
                  style={{ left: Math.max(38, initialPlayheadX) }}
                >
                  {formatPillMs(initialPlayheadMs, safeFps, isFrameZoom)}
                </div>
              </div>
            </div>

            {/* Track Rows */}
            <div ref={tracksWrapRef} className="relative select-none">
              {tracks.map((track, trackIdx) => {
                const laneClips = clips.filter((c) => c.trackId === track.id);
                return (
                  <div
                    key={track.id}
                    className="flex border-b border-[var(--hairline)]"
                    style={{ height: TRACK_ROW_H }}
                  >
                    {/* Sticky Track Header — Drag-to-Reorder, Color Label, Mixer Fader, Pan, Auto-Duck, Mute/Solo/Lock */}
                    <div
                      draggable
                      onDragStart={(e) => {
                        const targetEl = e.target as HTMLElement | null;
                        if (targetEl && targetEl.closest('input, button, select')) {
                          e.preventDefault();
                          return;
                        }
                        setDragTrackIdx(trackIdx);
                        e.dataTransfer.setData('text/x-shutdacut-track', String(trackIdx));
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      onDragEnd={() => {
                        setDragTrackIdx(null);
                        setDropTrackIdx(null);
                      }}
                      onDoubleClick={(e) => selectTrackClips(track.id, e.shiftKey || e.ctrlKey || e.metaKey)}
                      onDragOver={(e) => {
                        e.preventDefault();
                        if (dragTrackIdx !== null && dragTrackIdx !== trackIdx) {
                          setDropTrackIdx(trackIdx);
                        }
                      }}
                      onDrop={(e) => {
                        if (dragTrackIdx !== null) {
                          e.preventDefault();
                          if (dragTrackIdx !== trackIdx) {
                            reorderTracks(dragTrackIdx, trackIdx);
                          }
                          setDragTrackIdx(null);
                          setDropTrackIdx(null);
                          return;
                        }
                        handleTrackDrop(e, track);
                      }}
                      className={`sticky left-0 z-30 shrink-0 bg-carbon-900 border-r border-[var(--hairline)] pl-1.5 pr-2 py-1 flex flex-col justify-between group/hdr relative ${
                        dropTrackIdx === trackIdx && dragTrackIdx !== null && dragTrackIdx !== trackIdx
                          ? dragTrackIdx > trackIdx
                            ? 'ring-2 ring-inset ring-signal-500/80 border-t-2 border-t-signal-500'
                            : 'ring-2 ring-inset ring-signal-500/80 border-b-2 border-b-signal-500'
                          : ''
                      }`}
                      style={{
                        width: TRACK_HEADER_W,
                        borderLeft: `3px solid ${track.color || (track.type === 'video' ? '#38BDF8' : track.type === 'text' ? '#F28C28' : '#22C55E')}`,
                      }}
                      title={`Drag grip to reorder track · Double-click to select all clips on ${track.shortLabel} ${track.name}`}
                    >
                      {/* Row 1: Grip + Color Badge + Name + [Eye][M][S][Lock][X] */}
                      <div className="flex items-center justify-between gap-1 min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="text-[#4B515E] hover:text-[#9AA0AC] cursor-grab active:cursor-grabbing shrink-0"
                            title="Drag track up/down to reorder layer z-order"
                          >
                            <GripVertical className="w-3 h-3" />
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (e.altKey) {
                                cycleTrackColor(track.id);
                              } else {
                                selectTrackClips(track.id, e.shiftKey || e.ctrlKey || e.metaKey);
                              }
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              cycleTrackColor(track.id);
                            }}
                            className="min-w-[26px] px-1 h-4 rounded-sm bg-carbon-800 hover:bg-signal-500 hover:text-[#0C0D0F] border border-[var(--hairline-strong)] text-[8.5px] font-mono font-semibold text-[#9AA0AC] grid place-items-center shrink-0 transition-colors"
                            title={`Click: select clips on ${track.shortLabel} · Right-click or Alt+Click: cycle color label`}
                          >
                            {track.shortLabel}
                          </button>
                          <span className="text-[10.5px] font-medium text-[#F1F3F5] truncate">
                            {track.name}
                          </span>
                        </div>

                        <div className="grid grid-cols-[18px_18px_16px_18px_16px] items-center justify-items-center shrink-0">
                          {track.type !== 'audio' ? (
                            <button
                              onClick={() => toggleTrackFlag(track.id, 'hidden')}
                              className={`w-[18px] h-[18px] grid place-items-center rounded hover:bg-carbon-800 ${
                                track.hidden ? 'text-rose-500' : 'text-[#636976]'
                              }`}
                              title={track.hidden ? 'Show track' : 'Hide track'}
                            >
                              {track.hidden ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                            </button>
                          ) : (
                            <span className="w-[18px] h-[18px]" aria-hidden="true" />
                          )}

                          {track.type !== 'text' ? (
                            <button
                              onClick={() => toggleTrackFlag(track.id, 'muted')}
                              className={`w-[18px] h-[18px] grid place-items-center rounded hover:bg-carbon-800 ${
                                track.muted ? 'text-rose-500' : 'text-[#636976]'
                              }`}
                              title={track.muted ? 'Unmute track (M)' : 'Mute track (M)'}
                            >
                              {track.muted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
                            </button>
                          ) : (
                            <span className="w-[18px] h-[18px]" aria-hidden="true" />
                          )}

                          {track.type !== 'text' ? (
                            <button
                              onClick={() => toggleTrackFlag(track.id, 'solo')}
                              className={`w-[15px] h-[15px] grid place-items-center rounded text-[8.5px] font-mono font-bold transition-colors ${
                                track.solo
                                  ? 'bg-signal-500 text-[#0C0D0F]'
                                  : 'text-[#636976] hover:bg-carbon-800 hover:text-[#F1F3F5]'
                              }`}
                              title={track.solo ? 'Unsolo track audio' : 'Solo track audio (S)'}
                            >
                              S
                            </button>
                          ) : (
                            <span className="w-[16px] h-[18px]" aria-hidden="true" />
                          )}

                          <button
                            onClick={() => toggleTrackFlag(track.id, 'locked')}
                            className={`w-[18px] h-[18px] grid place-items-center rounded hover:bg-carbon-800 ${
                              track.locked ? 'text-signal-500' : 'text-[#636976]'
                            }`}
                            title={track.locked ? 'Unlock track' : 'Lock track'}
                          >
                            {track.locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                          </button>

                          {tracks.filter((t) => t.type === track.type).length > 1 ? (
                            <button
                              onClick={() => removeTrack(track.id)}
                              className="w-[16px] h-[18px] grid place-items-center rounded opacity-0 group-hover/hdr:opacity-100 hover:bg-rose-500/20 text-[#636976] hover:text-rose-500 transition-opacity"
                              title={`Delete track ${track.shortLabel}`}
                            >
                              <X className="w-3 h-3" />
                            </button>
                          ) : (
                            <span className="w-[16px] h-[18px]" aria-hidden="true" />
                          )}
                        </div>
                      </div>

                      {/* Row 2: Per-Track Mixer Strip (Volume 0–200%, Pan L/C/R, Sidechain Auto-Duck) */}
                      {track.type !== 'text' ? (
                        <div
                          draggable={false}
                          className="flex items-center gap-1.5 pl-4 pt-0.5"
                          onDragStart={(e) => e.preventDefault()}
                          onPointerDown={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="range"
                            min={0}
                            max={2}
                            step={0.02}
                            value={track.volume ?? 1}
                            onChange={(e) => updateTrack(track.id, { volume: parseFloat(e.target.value) })}
                            onDoubleClick={() => updateTrack(track.id, { volume: 1 }, true)}
                            className="flex-1 h-1 accent-signal-500 cursor-pointer min-w-0"
                            title={`Track Volume: ${Math.round((track.volume ?? 1) * 100)}% (Double-click to reset to 100%)`}
                          />
                          <span className="w-7 text-right text-[8.5px] font-mono text-[#9AA0AC] tabular-nums shrink-0">
                            {Math.round((track.volume ?? 1) * 100)}%
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              const cur = track.pan ?? 0;
                              const next = cur < -0.1 ? 0 : cur > 0.1 ? -0.6 : 0.6;
                              updateTrack(track.id, { pan: next }, true);
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              updateTrack(track.id, { pan: 0 }, true);
                            }}
                            className={`px-1 h-[15px] rounded text-[8px] font-mono border shrink-0 transition-colors ${
                              Math.abs(track.pan ?? 0) > 0.05
                                ? 'bg-sky-500/20 border-sky-400/50 text-sky-300'
                                : 'bg-carbon-850 border-[var(--hairline)] text-[#636976] hover:text-[#F1F3F5]'
                            }`}
                            title="Cycle Track Pan (C → R → L) · Right-click to Center"
                          >
                            {Math.abs(track.pan ?? 0) < 0.05
                              ? 'C'
                              : (track.pan ?? 0) < 0
                                ? `L${Math.round(-(track.pan ?? 0) * 100)}`
                                : `R${Math.round((track.pan ?? 0) * 100)}`}
                          </button>
                          {track.type === 'audio' && track.role !== 'dialogue' && track.id !== 'track-a1' && (
                            <button
                              type="button"
                              onClick={() => toggleTrackFlag(track.id, 'autoDuck')}
                              className={`px-1 h-[15px] rounded text-[8px] font-mono font-bold border shrink-0 transition-colors ${
                                track.autoDuck
                                  ? 'bg-emerald-500/25 border-emerald-400/60 text-emerald-300'
                                  : 'bg-carbon-850 border-[var(--hairline)] text-[#636976] hover:text-[#F1F3F5]'
                              }`}
                              title={
                                track.autoDuck
                                  ? 'Sidechain Auto-Ducking ON (ducks automatically under Dialogue/Speech)'
                                  : 'Enable Sidechain Auto-Ducking under Dialogue/Speech'
                              }
                            >
                              DUCK
                            </button>
                          )}
                        </div>
                      ) : (
                        <div className="flex items-center justify-between pl-4 text-[8.5px] font-mono text-[#636976]">
                          <span>Text / Titles Layer</span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              cycleTrackColor(track.id);
                            }}
                            className="w-2.5 h-2.5 rounded-full border border-white/25"
                            style={{ backgroundColor: track.color || '#F28C28' }}
                            title="Cycle track color label"
                          />
                        </div>
                      )}
                    </div>

                    {/* Track Lane — Supports Drag-Marquee Selection Box */}
                    <div
                      className={`relative flex-1 ${
                        trackIdx % 2 === 0 ? 'bg-carbon-950' : 'bg-carbon-900/55'
                      } ${track.locked ? 'opacity-60' : ''}`}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => handleTrackDrop(e, track)}
                      onPointerDown={startMarqueeSelection}
                    >
                      {laneClips.map((clip) => {
                        const leftPx = (clip.timelineStartMs / 1000) * pxPerSec;
                        const widthPx = Math.max(8, (clip.durationMs / 1000) * pxPerSec);
                        const isSelected = selectedSet.has(clip.id);
                        const isPrimary = clip.id === selectedClipId;
                        const theme = clipTheme(clip);
                        const asset = clip.assetId ? assetMap.get(clip.assetId) ?? null : null;
                        const waveBars = sliceWaveformPeaks(asset, clip, Math.min(80, Math.max(12, Math.floor(widthPx / 4))));
                        const fadeInPx = Math.min(widthPx * 0.45, (clip.fadeInMs / 1000) * pxPerSec);
                        const fadeOutPx = Math.min(widthPx * 0.45, (clip.fadeOutMs / 1000) * pxPerSec);

                        // Virtualized Premiere-style frame-accurate filmstrip tiles for visible clip slice
                        const stripTiles: Array<{ left: number; width: number; src: string; key: number }> = [];
                        if (clip.kind === 'video' && asset && widthPx >= 18) {
                          const clipVisStart = Math.max(0, visStartPx - leftPx);
                          const clipVisEnd = Math.min(widthPx, visEndPx - leftPx);
                          if (clipVisEnd > clipVisStart) {
                            const tileW = pxPerSec >= 900 ? Math.max(42, Math.round(oneFramePx * 2)) : 68;
                            const firstTile = Math.max(0, Math.floor(clipVisStart / tileW));
                            const lastTile = Math.min(Math.ceil(widthPx / tileW) - 1, Math.floor(clipVisEnd / tileW));
                            const mediaSrc = asset.previewUrl || asset.mediaUrl;
                            const probeThumbs = asset.filmstripDataUrls;
                            const quantBucket =
                              pxPerSec >= 500
                                ? Math.round(1000 / safeFps)
                                : Math.max(60, Math.round((tileW / pxPerSec) * 500));

                            for (let tIdx = firstTile; tIdx <= lastTile; tIdx++) {
                              const tLeft = tIdx * tileW;
                              const tW = Math.min(tileW, widthPx - tLeft);
                              if (tW <= 0) continue;
                              const localMs = ((tLeft + tW * 0.5) / pxPerSec) * 1000;
                              const srcMs = Math.max(0, clip.sourceStartMs + localMs * clip.speed);
                              const qMs = quantizeFrameMs(srcMs, quantBucket);
                              let thumbSrc = mediaSrc ? getCachedTimelineFrame(mediaSrc, qMs) : null;
                              if (!thumbSrc) {
                                if (mediaSrc && !isPlaying && pxPerSec >= 110) {
                                  requestTimelineFrame(mediaSrc, qMs);
                                }
                                if (probeThumbs.length > 0) {
                                  const frac = Math.max(0, Math.min(0.999, srcMs / Math.max(1, asset.durationMs)));
                                  thumbSrc = probeThumbs[Math.floor(frac * probeThumbs.length)];
                                } else {
                                  thumbSrc = asset.thumbnailDataUrl;
                                }
                              }
                              if (thumbSrc) {
                                stripTiles.push({ left: tLeft, width: tW, src: thumbSrc, key: tIdx });
                              }
                            }
                          }
                        }

                        return (
                          <div
                            key={clip.id}
                            onPointerDown={(e) => {
                              if (e.button === 0) startClipInteraction(e, clip, trackIdx, 'move');
                            }}
                            onDragOver={(e) => {
                              if (
                                Array.from(e.dataTransfer?.types || []).includes('application/x-shutdacut-effect') &&
                                (clip.kind === 'video' || clip.kind === 'image' || clip.kind === 'adjustment')
                              ) {
                                e.preventDefault();
                                e.stopPropagation();
                                e.dataTransfer.dropEffect = 'copy';
                                if (effectDropClipId !== clip.id) setEffectDropClipId(clip.id);
                              }
                            }}
                            onDragLeave={() => {
                              if (effectDropClipId === clip.id) setEffectDropClipId(null);
                            }}
                            onDrop={(e) => {
                              if (Array.from(e.dataTransfer?.types || []).includes('application/x-shutdacut-effect')) {
                                void handleClipEffectDrop(e, clip);
                              }
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              if (!selectedSet.has(clip.id)) selectClip(clip.id, 'replace');
                              setRenamingId(null);
                              setFlagNoteDraft(clip.reviewNote || '');
                              const menuW = 248;
                              const menuH = 560;
                              const x = Math.min(e.clientX, window.innerWidth - menuW - 8);
                              const y = Math.min(e.clientY, window.innerHeight - menuH - 8);
                              setContextMenu({ x: Math.max(8, x), y: Math.max(8, y), clipId: clip.id });
                            }}
                            onPointerMove={(e) => {
                              if (activeTool === 'blade') {
                                setBladeHover({ clipId: clip.id, ms: clientXToMs(e.clientX) });
                              }
                            }}
                            onPointerLeave={() => {
                              if (bladeHover?.clipId === clip.id) setBladeHover(null);
                            }}
                            className={`absolute top-1 bottom-1 rounded-[5px] overflow-hidden group ${theme.bg} ${
                              clip.disabled ? 'opacity-40 grayscale' : ''
                            } ${
                              activeTool === 'blade' ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'
                            } ${
                              effectDropClipId === clip.id
                                ? 'ring-2 ring-signal-400 brightness-115 z-30'
                                : isSelected
                                  ? isPrimary
                                    ? 'border-2 shadow-md z-20'
                                    : 'border-[1.5px] z-20'
                                  : `border ${theme.border}`
                            }`}
                            style={{
                              left: leftPx,
                              width: widthPx,
                              borderColor: isSelected ? 'var(--clip-frame)' : undefined,
                            }}
                            title={`${clip.kind === 'text' ? clip.textStyle?.text || clip.name : clip.name} (${(clip.durationMs / 1000).toFixed(2)}s)`}
                          >
                            {/* Virtualized Frame-Accurate Filmstrip for Video Clips */}
                            {stripTiles.length > 0 && (
                              <div className="absolute inset-0 opacity-80 pointer-events-none overflow-hidden">
                                {stripTiles.map((tile) => (
                                  <img
                                    key={tile.key}
                                    src={tile.src}
                                    alt=""
                                    draggable={false}
                                    style={{ left: tile.left, width: tile.width }}
                                    className="absolute top-0 bottom-0 h-full object-cover border-r border-black/30"
                                  />
                                ))}
                                <div className="absolute inset-0 bg-gradient-to-b from-black/55 via-transparent to-black/45" />
                              </div>
                            )}

                            {/* Accurately Sliced Waveform for Audio & Video */}
                            {waveBars.length > 0 && (
                              <div
                                className={`absolute inset-x-0.5 bottom-0.5 flex items-end gap-[1px] pointer-events-none ${
                                  clip.kind === 'audio' ? 'top-3.5' : 'h-3.5 opacity-80'
                                }`}
                              >
                                {waveBars.map((p, idx) => (
                                  <div
                                    key={idx}
                                    className={`flex-1 rounded-t-[1px] ${theme.wave}`}
                                    style={{ height: `${Math.max(10, Math.round(p * 100))}%` }}
                                  />
                                ))}
                              </div>
                            )}

                            {/* Interactive Rubber-Band Volume Envelope (Click line to add node · Drag to sculpt · Double-click/Right-click to delete) */}
                            {(clip.kind === 'audio' || (clip.kind === 'video' && asset?.hasAudio)) &&
                              widthPx >= 42 &&
                              activeTool === 'select' &&
                              (() => {
                                const envH = clip.kind === 'audio' ? 38 : 20;
                                const volPts =
                                  clip.keyframes?.volume && clip.keyframes.volume.length > 0
                                    ? [...clip.keyframes.volume].sort((a, b) => a.timeMs - b.timeMs)
                                    : [];
                                const pts =
                                  volPts.length > 0
                                    ? [
                                        ...(volPts[0].timeMs > 0
                                          ? [{ x: 0, y: (1 - volPts[0].value / 2) * envH }]
                                          : []),
                                        ...volPts.map((p) => ({
                                          x: (p.timeMs / Math.max(1, clip.durationMs)) * widthPx,
                                          y: (1 - Math.max(0, Math.min(2, p.value)) / 2) * envH,
                                        })),
                                        ...(volPts[volPts.length - 1].timeMs < clip.durationMs
                                          ? [
                                              {
                                                x: widthPx,
                                                y: (1 - volPts[volPts.length - 1].value / 2) * envH,
                                              },
                                            ]
                                          : []),
                                      ]
                                    : [
                                        { x: 0, y: (1 - Math.max(0, Math.min(2, clip.volume)) / 2) * envH },
                                        { x: widthPx, y: (1 - Math.max(0, Math.min(2, clip.volume)) / 2) * envH },
                                      ];
                                const pathD = pts
                                  .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
                                  .join(' ');
                                return (
                                  <svg
                                    className={`absolute inset-x-0 bottom-0.5 w-full overflow-visible ${
                                      clip.kind === 'audio' ? 'z-20' : 'z-10 opacity-85'
                                    }`}
                                    style={{ height: envH, pointerEvents: 'none' }}
                                    viewBox={`0 0 ${Math.max(1, widthPx)} ${envH}`}
                                    preserveAspectRatio="none"
                                  >
                                    {/* Wide invisible hit stroke so clicking directly on the rubber-band adds a volume node */}
                                    <path
                                      d={pathD}
                                      fill="none"
                                      stroke="transparent"
                                      strokeWidth="9"
                                      style={{ pointerEvents: 'stroke', cursor: 'crosshair' }}
                                      onPointerDown={(ev) => {
                                        if (ev.button !== 0) return;
                                        ev.stopPropagation();
                                        const rect = ev.currentTarget.ownerSVGElement?.getBoundingClientRect();
                                        if (!rect) return;
                                        const localX = Math.max(0, Math.min(rect.width, ev.clientX - rect.left));
                                        const localY = Math.max(0, Math.min(rect.height, ev.clientY - rect.top));
                                        const tMs = Math.round((localX / Math.max(1, rect.width)) * clip.durationMs);
                                        const val = Math.max(0, Math.min(2, (1 - localY / Math.max(1, rect.height)) * 2));
                                        const newId = setVolumeKeyframeNode(clip.id, tMs, val, true);
                                        if (newId) {
                                          startDragVolumeNode(ev, clip, newId, widthPx, envH);
                                        }
                                      }}
                                    />
                                    {/* Visible rubber-band envelope line */}
                                    <path
                                      d={pathD}
                                      fill="none"
                                      stroke={volPts.length > 0 ? '#F28C28' : 'rgba(241,243,245,0.52)'}
                                      strokeWidth={volPts.length > 0 ? '1.6' : '1.1'}
                                      strokeDasharray={volPts.length > 0 ? undefined : '3 2'}
                                    />
                                    {/* Draggable volume keyframe diamonds/dots */}
                                    {volPts.map((pt) => {
                                      const cx = (pt.timeMs / Math.max(1, clip.durationMs)) * widthPx;
                                      const cy = (1 - Math.max(0, Math.min(2, pt.value)) / 2) * envH;
                                      return (
                                        <circle
                                          key={pt.id}
                                          cx={cx}
                                          cy={cy}
                                          r={4}
                                          fill="#F28C28"
                                          stroke="#0C0D0F"
                                          strokeWidth="1.4"
                                          style={{ pointerEvents: 'all', cursor: 'ns-resize' }}
                                          onPointerDown={(ev) => {
                                            if (ev.button !== 0) return;
                                            startDragVolumeNode(ev, clip, pt.id, widthPx, envH);
                                          }}
                                          onDoubleClick={(ev) => {
                                            ev.stopPropagation();
                                            deleteVolumeKeyframeNode(clip.id, pt.id);
                                          }}
                                          onContextMenu={(ev) => {
                                            ev.preventDefault();
                                            ev.stopPropagation();
                                            deleteVolumeKeyframeNode(clip.id, pt.id);
                                          }}
                                        >
                                          <title>{`Volume ${Math.round(pt.value * 100)}% · Drag to sculpt · Double-click or Right-click to delete`}</title>
                                        </circle>
                                      );
                                    })}
                                  </svg>
                                );
                              })()}

                            {volDragTip && volDragTip.clipId === clip.id && (
                              <div
                                className="absolute z-40 px-1.5 py-0.5 rounded bg-carbon-950/95 border border-signal-500 text-[9px] font-mono text-signal-400 pointer-events-none whitespace-nowrap shadow"
                                style={{
                                  left: Math.max(4, Math.min(widthPx - 64, volDragTip.xPx - 28)),
                                  bottom: Math.max(6, 44 - volDragTip.yPx),
                                }}
                              >
                                {volDragTip.text}
                              </div>
                            )}

                            {/* Visual SVG Fade-In / Fade-Out Ramp Overlay */}
                            {(fadeInPx > 2 || fadeOutPx > 2) && (
                              <svg
                                className="absolute inset-0 w-full h-full pointer-events-none"
                                preserveAspectRatio="none"
                                viewBox={`0 0 ${Math.round(widthPx)} 44`}
                              >
                                {fadeInPx > 2 && (
                                  <path
                                    d={`M 0 44 Q ${fadeInPx * 0.45} 6 ${fadeInPx} 0 L 0 0 Z`}
                                    fill="rgba(8,9,11,0.55)"
                                    stroke="rgba(255,255,255,0.65)"
                                    strokeWidth="1"
                                  />
                                )}
                                {fadeOutPx > 2 && (
                                  <path
                                    d={`M ${widthPx - fadeOutPx} 0 Q ${widthPx - fadeOutPx * 0.45} 6 ${widthPx} 44 L ${widthPx} 0 Z`}
                                    fill="rgba(8,9,11,0.55)"
                                    stroke="rgba(255,255,255,0.65)"
                                    strokeWidth="1"
                                  />
                                )}
                              </svg>
                            )}

                            {/* AI Review Flag top stripe (always visible even on narrow clips) */}
                            {clip.reviewFlag && (() => {
                              const fm = REVIEW_FLAGS.find((f) => f.id === clip.reviewFlag);
                              return fm ? (
                                <div
                                  className={`absolute top-0 inset-x-0 h-[3px] z-20 pointer-events-none ${fm.stripe}`}
                                  title={clip.reviewNote ? `[${fm.short}] ${clip.reviewNote}` : fm.label}
                                />
                              ) : null;
                            })()}

                            {/* Clip Header Label (hidden on micro slivers < 30px so text never mashes) */}
                            {widthPx >= 30 && (
                              <div className="relative px-2 pt-0.5 flex items-center justify-between gap-1 pointer-events-none">
                                <span className={`text-[10px] font-medium truncate drop-shadow flex items-center gap-1 ${theme.label}`}>
                                  {clip.reviewFlag && (() => {
                                    const fm = REVIEW_FLAGS.find((f) => f.id === clip.reviewFlag);
                                    return fm ? (
                                      <span
                                        className={`px-1 rounded-sm text-[8px] font-mono font-bold shrink-0 ${fm.badge}`}
                                        title={clip.reviewNote || fm.label}
                                      >
                                        {fm.short}
                                      </span>
                                    ) : null;
                                  })()}
                                  {clip.disabled && (
                                    <span className="px-1 rounded-sm bg-black/75 text-[8px] font-mono uppercase text-rose-400">
                                      OFF
                                    </span>
                                  )}
                                  {clip.audioDetached && (
                                    <VolumeX className="w-2.5 h-2.5 text-white/60 shrink-0" />
                                  )}
                                  {clip.aiEnhancedTag && (
                                    <span className="px-1 rounded-sm bg-signal-500 text-[8px] font-mono font-bold text-[#0C0D0F] shrink-0">
                                      AI
                                    </span>
                                  )}
                                  {clip.groupId && (
                                    <span className="px-1 rounded-sm bg-sky-500/85 text-[8px] font-mono font-bold text-[#0C0D0F] shrink-0">
                                      LINK
                                    </span>
                                  )}
                                  {clip.mask && clip.mask.shape !== 'none' && (
                                    <span className="px-1 rounded-sm bg-purple-400/85 text-[8px] font-mono font-bold text-[#0C0D0F] shrink-0">
                                      MSK
                                    </span>
                                  )}
                                  {clip.chromaKey?.enabled && (
                                    <span className="px-1 rounded-sm bg-emerald-400/85 text-[8px] font-mono font-bold text-[#0C0D0F] shrink-0">
                                      KEY
                                    </span>
                                  )}
                                  {clip.loop && (
                                    <span className="px-1 rounded-sm bg-cyan-400/85 text-[8px] font-mono font-bold text-[#0C0D0F] shrink-0">
                                      LOOP
                                    </span>
                                  )}
                                  {clip.kind === 'backdrop' && (
                                    <span className="px-1 rounded-sm bg-cyan-400/90 text-[8px] font-mono font-bold text-[#0C0D0F] shrink-0">
                                      {clip.backdrop?.audioReactive ? 'PULSE' : 'THEME'}
                                    </span>
                                  )}
                                  {clip.kind === 'adjustment' && clip.color.enabled && (clip.color.lutPath || clip.color.look !== 'none') && (
                                    <span className="px-1 rounded-sm bg-amber-400/85 text-[8px] font-mono font-bold text-[#0C0D0F] shrink-0">
                                      {clip.color.lutPath ? 'LUT' : 'LOOK'}
                                    </span>
                                  )}
                                  {clip.kind === 'adjustment' && clip.videoFx && Object.values(clip.videoFx).some((v) => (typeof v === 'number' ? v > 0.01 : Boolean(v))) && (
                                    <span className="px-1 rounded-sm bg-fuchsia-400/85 text-[8px] font-mono font-bold text-[#0C0D0F] shrink-0">
                                      FX
                                    </span>
                                  )}
                                  {clip.kind === 'adjustment' && clip.transform.blendMode && clip.transform.blendMode !== 'normal' && (
                                    <span className="px-1 rounded-sm bg-sky-400/85 text-[8px] font-mono font-bold text-[#0C0D0F] uppercase shrink-0">
                                      {clip.transform.blendMode}
                                    </span>
                                  )}
                                  {clip.kind === 'adjustment' && clip.transform.opacity < 0.99 && (
                                    <span className="px-1 rounded-sm bg-white/20 text-[8px] font-mono text-white shrink-0">
                                      {Math.round(clip.transform.opacity * 100)}%
                                    </span>
                                  )}
                                  <span className="truncate">
                                    {clip.kind === 'text'
                                      ? clip.textStyle?.titleTemplate
                                        ? `✦ ${clip.textStyle.text.split('\n')[0] || clip.name}`
                                        : `T  ${clip.textStyle?.text || clip.name}`
                                      : clip.name}
                                  </span>
                                </span>
                                {widthPx > 64 && (
                                  <span className="text-[9px] font-mono text-white/75 shrink-0 drop-shadow">
                                    {(clip.durationMs / 1000).toFixed(1)}s
                                    {Math.abs(clip.speed - 1) > 0.02 ? ` · ${clip.speed}×` : ''}
                                  </span>
                                )}
                              </div>
                            )}

                            {/* Live Blade Cut Preview Line */}
                            {activeTool === 'blade' && bladeHover?.clipId === clip.id && (
                              <div
                                className="absolute top-0 bottom-0 w-[1.5px] bg-signal-400 pointer-events-none z-20"
                                style={{
                                  left: ((bladeHover.ms - clip.timelineStartMs) / 1000) * pxPerSec,
                                }}
                              />
                            )}

                            {/* Interactive Top-Corner Fade Handles (on Video, Image, Adjustment, Audio & Text) */}
                            {activeTool === 'select' && widthPx > 44 && (
                              <>
                                <div
                                  onPointerDown={(e) => startClipInteraction(e, clip, trackIdx, 'fade-in')}
                                  className="absolute top-0.5 w-2 h-2 rounded-full bg-white/85 border border-black opacity-0 group-hover:opacity-100 cursor-ew-resize z-20 transition-opacity"
                                  style={{ left: Math.max(2, fadeInPx - 3) }}
                                  title={`Drag fade-in (${clip.fadeInMs}ms)`}
                                />
                                <div
                                  onPointerDown={(e) => startClipInteraction(e, clip, trackIdx, 'fade-out')}
                                  className="absolute top-0.5 w-2 h-2 rounded-full bg-white/85 border border-black opacity-0 group-hover:opacity-100 cursor-ew-resize z-20 transition-opacity"
                                  style={{ right: Math.max(2, fadeOutPx - 3) }}
                                  title={`Drag fade-out (${clip.fadeOutMs}ms)`}
                                />
                              </>
                            )}

                            {/* Keyframe Diamonds along bottom edge of clip */}
                            {(() => {
                              const kfTimes = getAllKeyframeTimes(clip);
                              if (kfTimes.length === 0) return null;
                              return (
                                <div className="absolute inset-x-0 bottom-0.5 h-2.5 pointer-events-none z-20">
                                  {kfTimes.map((localMs) => {
                                    const kx = (localMs / 1000) * pxPerSec;
                                    if (kx < 2 || kx > widthPx - 2) return null;
                                    return (
                                      <button
                                        key={localMs}
                                        type="button"
                                        onPointerDown={(ev) => {
                                          ev.stopPropagation();
                                          selectClip(clip.id, 'replace');
                                          setPlayheadMs(clip.timelineStartMs + localMs);
                                          const startX = ev.clientX;
                                          let lastTime = localMs;
                                          let committed = false;
                                          const onMove = (mv: PointerEvent) => {
                                            const deltaPx = mv.clientX - startX;
                                            if (!committed && Math.abs(deltaPx) > 3) {
                                              commitHistorySnapshot();
                                              committed = true;
                                            }
                                            if (!committed) return;
                                            const nextLocal = Math.max(
                                              0,
                                              Math.min(clip.durationMs, Math.round(localMs + (deltaPx / Math.max(0.5, pxPerSec)) * 1000))
                                            );
                                            if (Math.abs(nextLocal - lastTime) >= 15) {
                                              moveClipKeyframesAtTime(clip.id, lastTime, nextLocal);
                                              lastTime = nextLocal;
                                              setPlayheadMs(clip.timelineStartMs + nextLocal);
                                            }
                                          };
                                          const onUp = () => {
                                            window.removeEventListener('pointermove', onMove);
                                            window.removeEventListener('pointerup', onUp);
                                          };
                                          window.addEventListener('pointermove', onMove);
                                          window.addEventListener('pointerup', onUp);
                                        }}
                                        style={{ left: kx - 4 }}
                                        className="pointer-events-auto absolute bottom-0 w-2.5 h-2.5 rotate-45 bg-signal-400 border border-[#0C0D0F] hover:scale-125 cursor-ew-resize transition-transform shadow"
                                        title={`Keyframe at ${(localMs / 1000).toFixed(2)}s — click to jump or drag left/right to re-time`}
                                      />
                                    );
                                  })}
                                </div>
                              );
                            })()}

                            {/* Premiere-Style Cut-Seam Transition Overlay Bar */}
                            {clip.transitionIn && clip.transitionIn.type !== 'none' && (() => {
                              const trMeta = getTransitionMeta(clip.transitionIn.type);
                              const trDur = Math.min(clip.durationMs * 0.85, clip.transitionIn.durationMs);
                              const trW = Math.max(10, Math.min(widthPx, (trDur / 1000) * pxPerSec));
                              return (
                                <button
                                  type="button"
                                  onPointerDown={(ev) => {
                                    ev.stopPropagation();
                                    selectClip(clip.id, 'replace');
                                  }}
                                  onContextMenu={(ev) => {
                                    ev.preventDefault();
                                    ev.stopPropagation();
                                    selectClip(clip.id, 'replace');
                                    setSelectedClipTransition('none');
                                  }}
                                  style={{ width: trW }}
                                  className="absolute left-0 top-0 bottom-0 bg-signal-500/30 border-r-2 border-signal-400/90 z-10 flex items-end justify-start px-1 pb-0.5 hover:bg-signal-500/45 transition-colors cursor-pointer"
                                  title={`${trMeta?.label || clip.transitionIn.type} (${clip.transitionIn.durationMs}ms) — right-click to remove`}
                                >
                                  {trW >= 34 && (
                                    <span className="text-[8px] font-mono font-bold text-white bg-black/70 px-1 rounded-sm truncate">
                                      {trMeta?.shortLabel || 'Dis'}
                                    </span>
                                  )}
                                </button>
                              );
                            })()}

                            {/* Left & Right Tactile Trim Handles (bold white/accent grip pills when selected!) */}
                            {activeTool === 'select' && widthPx >= 22 && (
                              <>
                                <div
                                  onPointerDown={(e) => startClipInteraction(e, clip, trackIdx, 'trim-left')}
                                  className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize flex items-center justify-center hover:bg-signal-500/80 transition-colors z-10"
                                  title="Trim start"
                                >
                                  {isSelected && widthPx >= 36 && (
                                    <span
                                      className="w-[3px] h-4 rounded-full shadow-sm pointer-events-none"
                                      style={{ backgroundColor: 'var(--clip-frame)' }}
                                    />
                                  )}
                                </div>
                                <div
                                  onPointerDown={(e) => startClipInteraction(e, clip, trackIdx, 'trim-right')}
                                  className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize flex items-center justify-center hover:bg-signal-500/80 transition-colors z-10"
                                  title="Trim end"
                                >
                                  {isSelected && widthPx >= 36 && (
                                    <span
                                      className="w-[3px] h-4 rounded-full shadow-sm pointer-events-none"
                                      style={{ backgroundColor: 'var(--clip-frame)' }}
                                    />
                                  )}
                                </div>
                              </>
                            )}
                          </div>
                        );
                      })}

                      {/* Automatic Equal-Power Audio Crossfade Overlap Zones */}
                      {track.type === 'audio' &&
                        audioCrossfades
                          .filter((ov) => ov.trackId === track.id)
                          .map((ov) => {
                            const leftX = (ov.startMs / 1000) * pxPerSec;
                            const ovW = Math.max(12, (ov.durationMs / 1000) * pxPerSec);
                            const outClip = clips.find((c) => c.id === ov.outClipId);
                            const inClip = clips.find((c) => c.id === ov.inClipId);
                            if (!outClip || !inClip) return null;
                            return (
                              <div
                                key={ov.id}
                                style={{ left: leftX, width: ovW }}
                                className="absolute top-1 bottom-1 z-30 rounded-[3px] border border-signal-400/85 bg-signal-500/20 backdrop-blur-[1px] pointer-events-auto cursor-ew-resize group/xfade"
                                onPointerDown={(ev) => startDragCrossfadeHandle(ev, inClip, outClip)}
                                title={`Equal-Power Audio Crossfade (${(ov.durationMs / 1000).toFixed(2)}s) · Drag horizontally to adjust crossfade length`}
                              >
                                <svg
                                  className="w-full h-full pointer-events-none"
                                  viewBox="0 0 100 44"
                                  preserveAspectRatio="none"
                                >
                                  <path
                                    d="M 0 4 Q 55 8 100 40"
                                    fill="none"
                                    stroke="#F28C28"
                                    strokeWidth="2"
                                  />
                                  <path
                                    d="M 0 40 Q 45 8 100 4"
                                    fill="none"
                                    stroke="#34D399"
                                    strokeWidth="2"
                                  />
                                </svg>
                                {ovW >= 36 && (
                                  <div className="absolute inset-x-0 top-0.5 flex justify-center pointer-events-none">
                                    <span className="px-1 rounded bg-carbon-950/85 text-[8px] font-mono text-signal-300 border border-signal-500/40">
                                      X {(ov.durationMs / 1000).toFixed(1)}s
                                    </span>
                                  </div>
                                )}
                              </div>
                            );
                          })}

                      {/* 1-Click Cut-Seam "+ Cross Dissolve" Hover Buttons between adjacent visual clips */}
                      {track.type === 'video' &&
                        activeTool === 'select' &&
                        laneClips.map((clip) => {
                          if (clip.disabled || (clip.transitionIn && clip.transitionIn.type !== 'none')) {
                            return null;
                          }
                          const prev = findAdjacentPrevClip(clip, laneClips);
                          if (!prev) return null;
                          const seamX = (clip.timelineStartMs / 1000) * pxPerSec;
                          return (
                            <button
                              key={`seam-${clip.id}`}
                              type="button"
                              onPointerDown={(ev) => ev.stopPropagation()}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                selectClip(clip.id, 'replace');
                                setSelectedClipTransition('dissolve', 500);
                              }}
                              style={{ left: seamX - 9 }}
                              className="absolute top-1/2 -translate-y-1/2 w-[18px] h-[18px] rounded-full bg-carbon-900/90 hover:bg-signal-500 border border-signal-500/70 text-signal-400 hover:text-[#0C0D0F] text-[10px] font-bold grid place-items-center opacity-0 hover:opacity-100 focus:opacity-100 transition-opacity z-30 shadow"
                              title="Click to add 0.5s Cross Dissolve across this cut (Shift+D)"
                            >
                              +
                            </button>
                          );
                        })}
                    </div>
                  </div>
                );
              })}

              {/* Track Controls Footer inside Track Header Sidebar — Dynamic +V/-V, +T/-T, +M/-M, +SFX */}
              <div className="flex h-9 border-b border-[var(--hairline)]">
                <div
                  className="sticky left-0 z-30 shrink-0 bg-carbon-900 border-r border-[var(--hairline)] px-1.5 grid grid-cols-7 items-center gap-1"
                  style={{ width: TRACK_HEADER_W }}
                >
                  <button
                    onClick={() => addTrack('video', 'video')}
                    className="h-6 rounded bg-carbon-850 hover:bg-carbon-750 border border-[var(--hairline)] text-[9px] font-mono text-sky-300 hover:text-sky-200 flex items-center justify-center"
                    title="Add Video Track (+V)"
                  >
                    +V
                  </button>
                  <button
                    onClick={() => removeLastTrackOfType('video')}
                    className="h-6 rounded bg-carbon-850 hover:bg-rose-500/20 border border-[var(--hairline)] text-[9px] font-mono text-[#9AA0AC] hover:text-rose-500 flex items-center justify-center"
                    title="Remove Extra Video Track (-V)"
                  >
                    -V
                  </button>
                  <button
                    onClick={() => addTrack('text', 'text')}
                    className="h-6 rounded bg-carbon-850 hover:bg-carbon-750 border border-[var(--hairline)] text-[9px] font-mono text-signal-400 hover:text-signal-300 flex items-center justify-center"
                    title="Add Text / Title Track (+T)"
                  >
                    +T
                  </button>
                  <button
                    onClick={() => removeLastTrackOfType('text')}
                    className="h-6 rounded bg-carbon-850 hover:bg-rose-500/20 border border-[var(--hairline)] text-[9px] font-mono text-[#9AA0AC] hover:text-rose-500 flex items-center justify-center"
                    title="Remove Extra Text Track (-T)"
                  >
                    -T
                  </button>
                  <button
                    onClick={() => addTrack('audio', 'music')}
                    className="h-6 rounded bg-carbon-850 hover:bg-carbon-750 border border-[var(--hairline)] text-[9px] font-mono text-emerald-300 hover:text-emerald-200 flex items-center justify-center"
                    title="Add Music Track (+M) — supports automatic M1/M2 crossfades & sidechain ducking"
                  >
                    +M
                  </button>
                  <button
                    onClick={() => removeLastTrackOfType('audio', 'music')}
                    className="h-6 rounded bg-carbon-850 hover:bg-rose-500/20 border border-[var(--hairline)] text-[9px] font-mono text-[#9AA0AC] hover:text-rose-500 flex items-center justify-center"
                    title="Remove Extra Music / Audio Track (-M)"
                  >
                    -M
                  </button>
                  <button
                    onClick={() => addTrack('audio', 'sfx')}
                    className="h-6 rounded bg-carbon-850 hover:bg-purple-500/20 border border-[var(--hairline)] text-[8.5px] font-mono text-purple-300 hover:text-purple-200 flex items-center justify-center"
                    title="Add Sound Effects Track (+SFX)"
                  >
                    +SFX
                  </button>
                </div>
                <div className="flex-1 bg-carbon-950/60" />
              </div>

              {/* Marquee Rubber-Band Selection Box */}
              {marqueeRect && marqueeRect.width > 2 && marqueeRect.height > 2 && (
                <div
                  className="absolute border border-signal-500 bg-signal-500/18 rounded-[2px] pointer-events-none z-40"
                  style={{
                    left: marqueeRect.left,
                    top: marqueeRect.top,
                    width: marqueeRect.width,
                    height: marqueeRect.height,
                  }}
                />
              )}

              {/* Magnetic Snap Guide Line */}
              {snapGuideMs !== null && (
                <div
                  className="absolute top-0 bottom-0 w-px bg-signal-400 z-30 pointer-events-none"
                  style={{ left: TRACK_HEADER_W + (snapGuideMs / 1000) * pxPerSec }}
                />
              )}
            </div>

            {/* Playhead Vertical Line + Premiere-Style 1-Frame Highlight Bar (zero-rerender ref) */}
            <div
              ref={playheadLineRef}
              className="absolute top-7 bottom-0 z-[25] pointer-events-none"
              style={{ left: TRACK_HEADER_W + initialPlayheadX }}
            >
              <div className="absolute inset-y-0 left-0 w-[1.5px] bg-playhead" />
              {isFrameZoom && (
                <div
                  className="absolute inset-y-0 left-[1.5px] bg-playhead/15 border-r border-playhead/45"
                  style={{ width: Math.max(4, oneFramePx) }}
                />
              )}
            </div>
          </div>
        </div>

        {/* Slim Live Stereo Audio VU Meter */}
        {showAudioMeter && <AudioMeter />}
      </div>

      {/* Premiere-Style Right-Click Clip Context Menu */}
      {contextMenu && (() => {
        const ctxClip = clips.find((c) => c.id === contextMenu.clipId);
        if (!ctxClip) return null;
        const ctxAsset = ctxClip.assetId ? assetMap.get(ctxClip.assetId) ?? null : null;
        const canExtractAudio = selectedClipIds.some((id) => {
          const c = clips.find((cl) => cl.id === id);
          if (!c || c.kind !== 'video' || !c.assetId) return false;
          return Boolean(assetMap.get(c.assetId)?.hasAudio);
        });
        const isDisabled = Boolean(ctxClip.disabled);

        const handleFreezeFrame = async () => {
          setContextMenu(null);
          if (!ctxAsset || ctxClip.kind !== 'video') return;
          if (!window.shutdacut) {
            pushToast('Freeze Frame uses local FFmpeg inside Electron', 'info');
            return;
          }
          const tMs = Math.max(
            ctxClip.timelineStartMs,
            Math.min(ctxClip.timelineStartMs + ctxClip.durationMs, getPlayheadMs())
          );
          const srcSec = (ctxClip.sourceStartMs + (tMs - ctxClip.timelineStartMs) * ctxClip.speed) / 1000;
          pushToast('Extracting full-res freeze frame…', 'info');
          try {
            const freezeAsset = await window.shutdacut.extractFreezeFrame(ctxAsset.filePath, srcSec, currentProjectRef());
            insertFreezeFrameAsset(ctxClip.id, freezeAsset, 2000);
          } catch (err) {
            pushToast(`Freeze frame failed: ${String(err)}`, 'error');
          }
        };

        const targetIdsForFlag = selectedClipIds.includes(ctxClip.id) ? selectedClipIds : [ctxClip.id];
        return createPortal(
          <div
            ref={(el) => {
              if (!el) return;
              const rect = el.getBoundingClientRect();
              const clampedX = Math.max(8, Math.min(contextMenu.x, window.innerWidth - rect.width - 8));
              const clampedY = Math.max(8, Math.min(contextMenu.y, window.innerHeight - rect.height - 8));
              el.style.left = `${clampedX}px`;
              el.style.top = `${clampedY}px`;
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
            style={{ left: contextMenu.x, top: contextMenu.y }}
            className="fixed z-[9999] w-60 max-h-[calc(100vh-16px)] overflow-y-auto sidebar-scroll rounded-md bg-carbon-800 border border-[var(--hairline-strong)] shadow-2xl py-1 text-[11px] text-[#F1F3F5] select-none"
          >
            {/* AI Review Flag Bar */}
            <div className="px-2 py-1.5 border-b border-[var(--hairline)] space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[9.5px] font-mono uppercase tracking-wider text-[#9AA0AC] flex items-center gap-1">
                  <Flag className="w-2.5 h-2.5 text-signal-400" /> Flag for AI{targetIdsForFlag.length > 1 ? ` (${targetIdsForFlag.length})` : ''}
                </span>
                {ctxClip.reviewFlag && (
                  <button
                    onClick={() => {
                      setClipReviewFlag(targetIdsForFlag, undefined);
                      setFlagNoteDraft('');
                      setContextMenu(null);
                    }}
                    className="text-[9.5px] text-[#9AA0AC] hover:text-rose-300"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="grid grid-cols-5 gap-1">
                {REVIEW_FLAGS.map((rf) => {
                  const active = ctxClip.reviewFlag === rf.id;
                  return (
                    <button
                      key={rf.id}
                      onClick={() => {
                        setClipReviewFlag(targetIdsForFlag, active ? undefined : rf.id, flagNoteDraft);
                        if (!active) setContextMenu(null);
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
                value={flagNoteDraft}
                onChange={(e) => setFlagNoteDraft(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') {
                    setClipReviewFlag(targetIdsForFlag, ctxClip.reviewFlag || 'review', flagNoteDraft);
                    setContextMenu(null);
                  }
                }}
                placeholder="Note for AI (Enter to save)…"
                className="w-full h-6 px-2 rounded bg-carbon-900 border border-[var(--hairline)] text-[10px] text-[#F1F3F5] placeholder:text-[#636976] focus:outline-none focus:border-signal-500/70"
              />
            </div>
            {selectedClipIds.filter((id) => {
              const c = clips.find((cl) => cl.id === id);
              if (!c || !c.assetId) return false;
              const a = assetMap.get(c.assetId);
              return Boolean(a && (c.kind === 'audio' || (c.kind === 'video' && a.hasAudio)));
            }).length >= 2 && (
              <button
                onClick={() => {
                  setContextMenu(null);
                  void syncSelectedClipsByAudio();
                }}
                className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
              >
                <span className="flex items-center gap-2 font-medium text-signal-500">
                  <AudioWaveform className="w-3.5 h-3.5" /> Sync Clips by Audio Waveform
                </span>
                <span className="text-[9px] font-mono text-[#636976]">Auto</span>
              </button>
            )}

            {canExtractAudio && (
              <button
                onClick={() => {
                  setContextMenu(null);
                  extractAudioFromClips();
                }}
                className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
              >
                <span className="flex items-center gap-2 font-medium text-signal-500">
                  <AudioWaveform className="w-3.5 h-3.5" /> Extract Audio to Track
                </span>
                <span className="text-[9px] font-mono text-[#636976]">Ctrl+Shift+A</span>
              </button>
            )}

            {(ctxClip.kind === 'video' || ctxClip.kind === 'image') && (
              <button
                onClick={() => {
                  setContextMenu(null);
                  const hasTr = Boolean(ctxClip.transitionIn && ctxClip.transitionIn.type !== 'none');
                  setSelectedClipTransition(hasTr ? 'none' : 'dissolve', 500);
                }}
                className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
              >
                <span className="flex items-center gap-2">
                  <Sparkles className="w-3.5 h-3.5 text-signal-500" />
                  {ctxClip.transitionIn && ctxClip.transitionIn.type !== 'none'
                    ? 'Remove Transition'
                    : 'Add Cross Dissolve (0.5s)'}
                </span>
                <span className="text-[9px] font-mono text-[#636976]">Shift+D</span>
              </button>
            )}

            <button
              onClick={() => {
                setContextMenu(null);
                splitAtPlayhead();
              }}
              className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
            >
              <span className="flex items-center gap-2">
                <Scissors className="w-3.5 h-3.5 text-[#9AA0AC]" /> Split at Playhead
              </span>
              <span className="text-[9px] font-mono text-[#636976]">C</span>
            </button>

            {(() => {
              const ph = getPlayheadMs();
              const phInside = ph > ctxClip.timelineStartMs + 35 && ph < ctxClip.timelineStartMs + ctxClip.durationMs - 35;
              return (
                <>
                  <button
                    disabled={!phInside}
                    onClick={() => {
                      setContextMenu(null);
                      rippleTrimStartToPlayhead();
                    }}
                    className="w-full px-2.5 py-1.5 hover:bg-carbon-750 disabled:opacity-35 flex items-center justify-between gap-2 text-left"
                    title={phInside ? 'Trim start to playhead and ripple shift left (Q)' : 'Move playhead inside this clip first'}
                  >
                    <span className="pl-5">Ripple Trim Start to Playhead</span>
                    <span className="text-[9px] font-mono text-[#636976]">Q</span>
                  </button>

                  <button
                    disabled={!phInside}
                    onClick={() => {
                      setContextMenu(null);
                      rippleTrimEndToPlayhead();
                    }}
                    className="w-full px-2.5 py-1.5 hover:bg-carbon-750 disabled:opacity-35 flex items-center justify-between gap-2 text-left"
                    title={phInside ? 'Trim end to playhead and ripple shift following clips (W)' : 'Move playhead inside this clip first'}
                  >
                    <span className="pl-5">Ripple Trim End to Playhead</span>
                    <span className="text-[9px] font-mono text-[#636976]">W</span>
                  </button>
                </>
              );
            })()}

            <div className="my-1 border-t border-[var(--hairline)]" />

            {renamingId === ctxClip.id ? (
              <div className="px-2 py-1 flex items-center gap-1">
                <input
                  type="text"
                  autoFocus
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') {
                      renameClip(ctxClip.id, renameDraft);
                      setRenamingId(null);
                      setContextMenu(null);
                    } else if (e.key === 'Escape') {
                      setRenamingId(null);
                    }
                  }}
                  className="flex-1 min-w-0 h-6 px-1.5 rounded bg-carbon-950 border border-signal-500/70 text-[10.5px] text-[#F1F3F5] outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    renameClip(ctxClip.id, renameDraft);
                    setRenamingId(null);
                    setContextMenu(null);
                  }}
                  className="h-6 px-2 rounded bg-signal-500 text-[#0C0D0F] text-[10px] font-bold shrink-0"
                >
                  Save
                </button>
              </div>
            ) : (
              <button
                onClick={() => {
                  setRenameDraft(ctxClip.name);
                  setRenamingId(ctxClip.id);
                }}
                className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
              >
                <span className="flex items-center gap-2">
                  <Pencil className="w-3.5 h-3.5 text-[#9AA0AC]" /> Rename Clip…
                </span>
              </button>
            )}

            <div className="grid grid-cols-2 gap-1 px-2 py-1">
              <button
                onClick={() => {
                  setContextMenu(null);
                  moveClipTrackByDelta(ctxClip.id, -1);
                }}
                className="h-6 px-1.5 rounded bg-carbon-900 hover:bg-carbon-750 border border-[var(--hairline)] text-[10px] flex items-center justify-center gap-1"
                title="Move clip one track up (higher visual layer)"
              >
                <ArrowUp className="w-3 h-3 text-signal-400" /> Track Up
              </button>
              <button
                onClick={() => {
                  setContextMenu(null);
                  moveClipTrackByDelta(ctxClip.id, 1);
                }}
                className="h-6 px-1.5 rounded bg-carbon-900 hover:bg-carbon-750 border border-[var(--hairline)] text-[10px] flex items-center justify-center gap-1"
                title="Move clip one track down"
              >
                <ArrowDown className="w-3 h-3 text-[#9AA0AC]" /> Track Down
              </button>
            </div>

            {(ctxClip.kind === 'video' || ctxClip.kind === 'audio') && (
              <button
                onClick={() => {
                  setContextMenu(null);
                  updateClip(ctxClip.id, { loop: !ctxClip.loop }, true);
                  pushToast(
                    !ctxClip.loop
                      ? `Enabled seamless Loop on "${ctxClip.name}" — drag right edge to extend`
                      : `Disabled Loop on "${ctxClip.name}"`,
                    'info'
                  );
                }}
                className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
              >
                <span className="flex items-center gap-2">
                  <Repeat className={`w-3.5 h-3.5 ${ctxClip.loop ? 'text-cyan-400' : 'text-[#9AA0AC]'}`} />
                  {ctxClip.loop ? 'Disable Seamless Loop' : 'Enable Seamless Loop'}
                </span>
                {ctxClip.loop && <span className="text-[9px] font-mono text-cyan-400">ON</span>}
              </button>
            )}

            {(ctxClip.kind === 'adjustment' || ctxClip.kind === 'image' || ctxClip.kind === 'video' || ctxClip.kind === 'backdrop') && (
              <button
                onClick={() => {
                  setContextMenu(null);
                  fitClipToTimeline(ctxClip.id);
                }}
                className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
              >
                <span className="flex items-center gap-2">
                  <Maximize2 className="w-3.5 h-3.5 text-[#9AA0AC]" /> Fit Duration to Timeline
                </span>
              </button>
            )}

            {(ctxClip.kind === 'video' || ctxClip.kind === 'image' || ctxClip.kind === 'adjustment') && (
              <div className="grid grid-cols-2 gap-1 px-2 py-1">
                <button
                  onClick={() => {
                    setContextMenu(null);
                    resetClipAttributes(ctxClip.id, 'transform');
                  }}
                  className="h-6 px-1.5 rounded bg-carbon-900 hover:bg-carbon-750 border border-[var(--hairline)] text-[9.5px] flex items-center justify-center gap-1"
                  title="Reset scale, position, rotation, opacity, mask & fades"
                >
                  <RotateCcw className="w-2.5 h-2.5 text-[#9AA0AC]" /> Reset Motion
                </button>
                <button
                  onClick={() => {
                    setContextMenu(null);
                    resetClipAttributes(ctxClip.id, 'color');
                  }}
                  className="h-6 px-1.5 rounded bg-carbon-900 hover:bg-carbon-750 border border-[var(--hairline)] text-[9.5px] flex items-center justify-center gap-1"
                  title="Reset color grade, LUT & Video FX"
                >
                  <RotateCcw className="w-2.5 h-2.5 text-[#9AA0AC]" /> Reset Color/FX
                </button>
              </div>
            )}

            {(ctxClip.kind === 'audio' || (ctxClip.kind === 'video' && ctxAsset?.hasAudio)) && (
              <>
                <button
                  onClick={() => {
                    setContextMenu(null);
                    useEditorStore.getState().setWorkspaceMode('script');
                    window.dispatchEvent(
                      new CustomEvent('shutdacut:open-lyrics', {
                        detail: { mode: ctxClip.kind === 'audio' ? 'lyrics' : 'speech' },
                      })
                    );
                  }}
                  className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
                >
                  <span className="flex items-center gap-2 font-medium text-signal-400">
                    <Sparkles className="w-3.5 h-3.5" />{' '}
                    {ctxClip.kind === 'audio' ? 'Generate Song Lyrics…' : 'Generate Subtitles…'}
                  </span>
                </button>
                <button
                  onClick={() => {
                    setContextMenu(null);
                    void detectBeatsOnClip(ctxClip.id);
                  }}
                  className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
                >
                  <span className="flex items-center gap-2 font-medium text-emerald-400">
                    <AudioWaveform className="w-3.5 h-3.5" /> Detect Beats (Auto Markers)
                  </span>
                </button>
                {ctxClip.kind === 'audio' && ctxAsset && (
                  <button
                    onClick={async () => {
                      setContextMenu(null);
                      if (!window.shutdacut?.detectAudioBoundaries) return;
                      pushToast('Scanning mashup for song transitions…', 'info');
                      const res = await window.shutdacut.detectAudioBoundaries({
                        filePath: ctxAsset.filePath,
                        startSec: ctxClip.sourceStartMs / 1000,
                        durationSec: (ctxClip.durationMs * ctxClip.speed) / 1000,
                      });
                      if (!res.ok) {
                        pushToast(res.error || 'Boundary scan failed', 'error');
                        return;
                      }
                      if (res.boundaries.length === 0) {
                        pushToast('No song boundary dips found in this clip', 'info');
                        return;
                      }
                      const st = useEditorStore.getState();
                      for (let idx = 0; idx < res.boundaries.length; idx++) {
                        const b = res.boundaries[idx];
                        st.addMarker(
                          `Track Change #${idx + 1} (${b.dipDb}dB)`,
                          Math.round(ctxClip.timelineStartMs + b.timeMs / Math.max(0.25, ctxClip.speed)),
                          '#38BDF8'
                        );
                      }
                      pushToast(`Marked ${res.boundaries.length} song boundary transition(s)`, 'success');
                    }}
                    className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
                  >
                    <span className="flex items-center gap-2 font-medium text-sky-400">
                      <AudioWaveform className="w-3.5 h-3.5" /> Detect Song Boundaries (Mashup)
                    </span>
                  </button>
                )}
              </>
            )}

            {ctxClip.kind === 'video' && ctxAsset && (
              <>
                <button
                  onClick={() => {
                    setContextMenu(null);
                    useEditorStore.getState().setInspectorTab('inspector');
                    if (!useEditorStore.getState().showInspector) {
                      useEditorStore.getState().togglePanel('inspector');
                    }
                    window.dispatchEvent(new CustomEvent('shutdacut:open-ai-upscale'));
                  }}
                  className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
                >
                  <span className="flex items-center gap-2 font-medium text-signal-500">
                    <Sparkles className="w-3.5 h-3.5" /> AI Upscale / Remaster (GPU)
                  </span>
                </button>
                <button
                  onClick={handleFreezeFrame}
                  className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
                >
                  <span className="flex items-center gap-2">
                    <Camera className="w-3.5 h-3.5 text-[#9AA0AC]" /> Insert Freeze Frame (2s)
                  </span>
                </button>
                <button
                  onClick={async () => {
                    setContextMenu(null);
                    const res = await useEditorStore.getState().applyPhotoFreezeSnap(ctxClip.id);
                    if (res.ok) {
                      pushToast(`Applied Wedding Photo Freeze Snap (Flash + Ken Burns + Shutter SFX)`, 'success');
                    } else {
                      pushToast(res.error || 'Could not apply Photo Freeze Snap', 'error');
                    }
                  }}
                  className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
                >
                  <span className="flex items-center gap-2 font-medium text-amber-400">
                    <Sparkles className="w-3.5 h-3.5" /> Wedding Photo Freeze Snap
                  </span>
                </button>
              </>
            )}

            <div className="my-1 border-t border-[var(--hairline)]" />

            <button
              onClick={() => {
                setContextMenu(null);
                copySelectedClips();
              }}
              className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
            >
              <span className="flex items-center gap-2">
                <Copy className="w-3.5 h-3.5 text-[#9AA0AC]" /> Copy
              </span>
              <span className="text-[9px] font-mono text-[#636976]">Ctrl+C</span>
            </button>

            <button
              onClick={() => {
                setContextMenu(null);
                cutSelectedClips();
              }}
              className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
            >
              <span className="pl-5">Cut</span>
              <span className="text-[9px] font-mono text-[#636976]">Ctrl+X</span>
            </button>

            <button
              disabled={clipboardClips.length === 0}
              onClick={() => {
                setContextMenu(null);
                pasteClipsAtPlayhead();
              }}
              className="w-full px-2.5 py-1.5 hover:bg-carbon-750 disabled:opacity-35 flex items-center justify-between gap-2 text-left"
            >
              <span className="flex items-center gap-2">
                <ClipboardPaste className="w-3.5 h-3.5 text-[#9AA0AC]" /> Paste at Playhead
              </span>
              <span className="text-[9px] font-mono text-[#636976]">Ctrl+V</span>
            </button>

            <button
              onClick={() => {
                setContextMenu(null);
                duplicateSelectedClip();
              }}
              className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
            >
              <span className="pl-5">Duplicate</span>
              <span className="text-[9px] font-mono text-[#636976]">Ctrl+D</span>
            </button>

            <div className="my-1 border-t border-[var(--hairline)]" />

            <button
              onClick={() => {
                setContextMenu(null);
                copyClipAttributes();
              }}
              className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
            >
              <span className="flex items-center gap-2">
                <Sliders className="w-3.5 h-3.5 text-[#9AA0AC]" /> Copy Attributes
              </span>
              <span className="text-[9px] font-mono text-[#636976]">Ctrl+Shift+C</span>
            </button>

            <button
              disabled={!copiedAttributes}
              onClick={() => {
                setContextMenu(null);
                openPasteAttributesModal();
              }}
              className="w-full px-2.5 py-1.5 hover:bg-carbon-750 disabled:opacity-35 flex items-center justify-between gap-2 text-left"
            >
              <span className="pl-5">Paste Attributes…</span>
              <span className="text-[9px] font-mono text-[#636976]">Ctrl+Shift+V</span>
            </button>

            <button
              disabled={selectedClipIds.length < 2}
              onClick={() => {
                setContextMenu(null);
                groupSelectedClips();
              }}
              className="w-full px-2.5 py-1.5 hover:bg-carbon-750 disabled:opacity-35 flex items-center justify-between gap-2 text-left"
            >
              <span className="pl-5">Group Clips</span>
              <span className="text-[9px] font-mono text-[#636976]">Ctrl+G</span>
            </button>

            <button
              disabled={!clips.some((c) => selectedClipIds.includes(c.id) && c.groupId)}
              onClick={() => {
                setContextMenu(null);
                ungroupSelectedClips();
              }}
              className="w-full px-2.5 py-1.5 hover:bg-carbon-750 disabled:opacity-35 flex items-center justify-between gap-2 text-left"
            >
              <span className="pl-5">Ungroup Clips</span>
              <span className="text-[9px] font-mono text-[#636976]">Ctrl+Shift+G</span>
            </button>

            <div className="my-1 border-t border-[var(--hairline)]" />

            <button
              onClick={() => {
                setContextMenu(null);
                toggleSelectedClipsDisabled();
              }}
              className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
            >
              <span className="flex items-center gap-2">
                {isDisabled ? (
                  <Eye className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <EyeOff className="w-3.5 h-3.5 text-[#9AA0AC]" />
                )}
                {isDisabled ? 'Enable Clip' : 'Disable Clip'}
              </span>
              <span className="text-[9px] font-mono text-[#636976]">E</span>
            </button>

            <button
              onClick={() => {
                setContextMenu(null);
                deleteSelectedClips(false);
              }}
              className="w-full px-2.5 py-1.5 hover:bg-rose-500/20 text-rose-400 flex items-center justify-between gap-2 text-left"
            >
              <span className="flex items-center gap-2">
                <Trash2 className="w-3.5 h-3.5" /> Delete{selectedClipIds.length > 1 ? ` (${selectedClipIds.length})` : ''}
              </span>
              <span className="text-[9px] font-mono opacity-70">Del</span>
            </button>

            <button
              onClick={() => {
                setContextMenu(null);
                deleteSelectedClips(true);
              }}
              className="w-full px-2.5 py-1.5 hover:bg-rose-500/20 text-rose-300 flex items-center justify-between gap-2 text-left"
            >
              <span className="pl-5">Ripple Delete (Close Gap)</span>
              <span className="text-[9px] font-mono opacity-70">Shift+Del</span>
            </button>

            <button
              onClick={() => {
                setContextMenu(null);
                try {
                  const res = useEditorStore.getState().rippleDeleteRange({
                    startMs: ctxClip.timelineStartMs,
                    endMs: ctxClip.timelineStartMs + ctxClip.durationMs,
                    autoTrimActMusic: true,
                  });
                  pushToast(
                    `Act-Locked Ripple closed ${(res.cutMs / 1000).toFixed(2)}s gap (music trimmed cleanly)`,
                    'success'
                  );
                } catch (err) {
                  pushToast(err instanceof Error ? err.message : 'Ripple delete failed', 'error');
                }
              }}
              className="w-full px-2.5 py-1.5 hover:bg-rose-500/20 text-amber-300 flex items-center justify-between gap-2 text-left"
              title="Close this clip's gap across synced tracks while auto-trimming overlapping act music cleanly"
            >
              <span className="pl-5">Ripple Delete (Auto-Trim Act Music)</span>
            </button>
          </div>,
          document.body
        );
      })()}
    </section>
  );
};
