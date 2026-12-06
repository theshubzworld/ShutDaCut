import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AudioWaveform,
  Bookmark,
  Camera,
  ClipboardPaste,
  Copy,
  Eye,
  EyeOff,
  Lock,
  Magnet,
  Maximize2,
  Minus,
  MousePointer2,
  MoveHorizontal,
  Plus,
  Redo2,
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
import { getAllKeyframeTimes } from '../../shared/keyframes';
import type { MediaAsset, TimelineClip, Track } from '../../shared/types';
import { getPlayheadMs, subscribePlayhead } from '../engine/playheadClock';
import { useEditorStore } from '../store/editorStore';
import { AudioMeter } from './AudioMeter';

const TRACK_HEADER_W = 216;
const TRACK_ROW_H = 56;
const ZOOM_MIN_PX = 18;
const ZOOM_MAX_PX = 260;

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
  origStartMs: number;
  origDurMs: number;
  origSourceStartMs: number;
  origSpeed: number;
  origTrackIdx: number;
  origFadeInMs: number;
  origFadeOutMs: number;
  snapshotCommitted: boolean;
  wasAlreadyMultiSelected: boolean;
  groupItems: Array<{ clipId: string; origStartMs: number; origTrackIdx: number }>;
  minGroupStartMs: number;
}

interface MarqueeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function formatRulerSec(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `00:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatPillMs(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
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
  if (clip.kind === 'text') {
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
    toggleTrackFlag,
    addMarker,
    deleteMarker,
    moveClip,
    moveClipsBatch,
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
    insertFreezeFrameAsset,
    toggleSelectedClipsDisabled,
    copySelectedClips,
    cutSelectedClips,
    pasteClipsAtPlayhead,
    copyClipAttributes,
    pasteClipAttributes,
    duplicateSelectedClip,
    deleteSelectedClips,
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
  const [scrubbing, setScrubbing] = useState(false);
  const dragRef = useRef<ActiveClipDrag | null>(null);
  const zoomRafRef = useRef<number | null>(null);
  const pendingZoomRef = useRef<{ px: number; anchorClientX?: number } | null>(null);
  const selectedSet = useMemo(() => new Set(selectedClipIds), [selectedClipIds]);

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

  // Zero-rerender 60fps playhead DOM updates + Auto-Scroll Follow Playhead during playback
  useEffect(() => {
    const syncDom = (ms: number) => {
      const x = (ms / 1000) * pxPerSec;
      if (playheadLineRef.current) {
        playheadLineRef.current.style.left = `${TRACK_HEADER_W + x}px`;
      }
      if (playheadPillRef.current) {
        playheadPillRef.current.style.left = `${Math.max(38, x)}px`;
        playheadPillRef.current.textContent = formatPillMs(ms);
      }
      // Follow Playhead auto-scroll when playing
      const scroller = scrollRef.current;
      if (scroller && useEditorStore.getState().isPlaying) {
        const viewW = Math.max(120, scroller.clientWidth - TRACK_HEADER_W);
        if (x > scroller.scrollLeft + viewW - 44) {
          scroller.scrollLeft = Math.max(0, x - 64);
        } else if (x < scroller.scrollLeft) {
          scroller.scrollLeft = Math.max(0, x - 32);
        }
      }
    };
    syncDom(getPlayheadMs());
    return subscribePlayhead(syncDom);
  }, [pxPerSec]);

  useEffect(() => {
    const onFit = () => fitTimelineToView();
    window.addEventListener('shutdacut:fit-timeline', onFit);
    return () => window.removeEventListener('shutdacut:fit-timeline', onFit);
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
      if (Math.abs(newPx - oldPx) < 0.05) return;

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

      setPxPerSec(newPx);
      if (el) {
        el.scrollLeft = Math.max(0, anchorSec * newPx - anchorOffsetPx);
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

  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    setIsPlaying(false);
    setScrubbing(true);
    setPlayheadMs(clientXToMs(e.clientX));
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleRulerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!scrubbing) return;
    setPlayheadMs(clientXToMs(e.clientX));
  };

  const handleRulerPointerUp = () => setScrubbing(false);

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

    dragRef.current = {
      clipId: clip.id,
      mode: resolvedMode,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origStartMs: clip.timelineStartMs,
      origDurMs: clip.durationMs,
      origSourceStartMs: clip.sourceStartMs,
      origSpeed: clip.speed,
      origTrackIdx: trackIdx,
      origFadeInMs: clip.fadeInMs,
      origFadeOutMs: clip.fadeOutMs,
      snapshotCommitted: false,
      wasAlreadyMultiSelected: alreadyInMulti,
      groupItems,
      minGroupStartMs,
    };

    const onMove = (ev: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dxPx = ev.clientX - d.startClientX;
      const dyPx = ev.clientY - d.startClientY;
      if (!d.snapshotCommitted && (Math.abs(dxPx) > 2 || Math.abs(dyPx) > 4)) {
        commitHistorySnapshot();
        d.snapshotCommitted = true;
      }
      if (!d.snapshotCommitted) return;

      const st = useEditorStore.getState();
      const dxMs = (dxPx / st.pxPerSec) * 1000;

      if (d.mode === 'move') {
        if (d.groupItems.length > 1) {
          const snappedLeader = snapMsFresh(Math.max(0, d.origStartMs + dxMs), ignoreSet);
          const rawDelta = snappedLeader - d.origStartMs;
          const clampedDelta = Math.max(-d.minGroupStartMs, rawDelta);
          const rowShift = Math.round(dyPx / TRACK_ROW_H);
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
          const rowShift = Math.round(dyPx / TRACK_ROW_H);
          const targetIdx = Math.max(0, Math.min(st.tracks.length - 1, d.origTrackIdx + rowShift));
          moveClip(d.clipId, snappedStart, st.tracks[targetIdx]?.id, false);
        }
      } else if (d.mode === 'trim-left') {
        const snapped = snapMsFresh(d.origStartMs + dxMs, ignoreSet);
        trimClipLeft(d.clipId, snapped, false);
      } else if (d.mode === 'trim-right') {
        const snappedEnd = snapMsFresh(d.origStartMs + d.origDurMs + dxMs, ignoreSet);
        trimClipRight(d.clipId, Math.max(35, snappedEnd - d.origStartMs), false);
      } else if (d.mode === 'fade-in') {
        const nextFade = Math.max(0, Math.min(d.origDurMs * 0.5, Math.round(d.origFadeInMs + dxMs)));
        updateClip(d.clipId, { fadeInMs: nextFade }, false);
      } else if (d.mode === 'fade-out') {
        const nextFade = Math.max(0, Math.min(d.origDurMs * 0.5, Math.round(d.origFadeOutMs - dxMs)));
        updateClip(d.clipId, { fadeOutMs: nextFade }, false);
      } else if (d.mode === 'slip') {
        // Dragging right shifts source earlier (like pulling film reel under a fixed window)
        const nextSrcStart = d.origSourceStartMs - dxMs * d.origSpeed;
        slipClipSource(d.clipId, nextSrcStart, false);
      } else if (d.mode === 'slide') {
        const snapped = snapMsFresh(Math.max(0, d.origStartMs + dxMs), ignoreSet);
        slideClipBetweenNeighbors(d.clipId, snapped, false);
      }
    };

    const onUp = () => {
      const d = dragRef.current;
      // Plain click (no drag) on an item inside a multi-selection narrows to that single clip
      if (d && d.wasAlreadyMultiSelected && !d.snapshotCommitted) {
        selectClip(d.clipId, 'replace');
      }
      dragRef.current = null;
      setSnapGuideMs(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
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

    const onMove = (ev: PointerEvent) => {
      const curRect = wrap.getBoundingClientRect();
      const curX = ev.clientX - curRect.left;
      const curY = ev.clientY - curRect.top;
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

    const onUp = (ev: PointerEvent) => {
      setMarqueeRect(null);
      if (!dragged) {
        if (!additive) clearSelection();
        setPlayheadMs(clientXToMs(ev.clientX));
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleTrackDrop = async (e: React.DragEvent, track: Track) => {
    e.preventDefault();
    const dropMs = clientXToMs(e.clientX);
    const assetId = e.dataTransfer.getData('application/x-shutdacut-asset');
    if (assetId) {
      addAssetToTimeline(assetId, track.id, dropMs);
      return;
    }
    if (e.dataTransfer.files.length > 0 && window.shutdacut) {
      const paths = Array.from(e.dataTransfer.files)
        .map((f) => window.shutdacut!.getPathForFile(f))
        .filter(Boolean);
      if (paths.length > 0) {
        const probed = await Promise.all(paths.map((p) => window.shutdacut!.probeMediaFile(p)));
        useEditorStore.getState().addAssets(probed);
        probed.forEach((a) => addAssetToTimeline(a.id, track.id, dropMs));
      }
    }
  };

  const tickStepSec = pxPerSec >= 120 ? 1 : pxPerSec >= 60 ? 2 : pxPerSec >= 30 ? 5 : 10;
  const ticks: number[] = [];
  for (let s = 0; s <= totalSec; s += tickStepSec) ticks.push(s);

  const initialPlayheadMs = getPlayheadMs();
  const initialPlayheadX = (initialPlayheadMs / 1000) * pxPerSec;

  return (
    <section
      style={{ height }}
      className="shrink-0 bg-carbon-900 flex flex-col overflow-hidden"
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
                  ? 'bg-carbon-750 text-[#F1F3F5] font-semibold shadow-sm'
                  : 'text-[#636976] hover:text-[#9AA0AC]'
              }`}
              title="Select & Move Tool (V)"
            >
              <MousePointer2 className="w-3 h-3" />
              <span className="hidden sm:inline">Select</span>
              <span className="text-[9px] font-mono opacity-60">V</span>
            </button>
            <button
              onClick={() => setActiveTool(activeTool === 'blade' ? 'select' : 'blade')}
              className={`h-6 px-2 rounded text-[11px] font-medium flex items-center gap-1 transition-colors ${
                activeTool === 'blade'
                  ? 'bg-signal-500 text-[#0C0D0F] font-bold shadow-sm'
                  : 'text-[#636976] hover:text-[#9AA0AC]'
              }`}
              title="Blade Cut Tool (B) — click again to deselect back to Select"
            >
              <Scissors className="w-3 h-3" />
              <span className="hidden sm:inline">Blade</span>
              <span className="text-[9px] font-mono opacity-75">B</span>
            </button>
            <button
              onClick={() => setActiveTool(activeTool === 'slip' ? 'select' : 'slip')}
              className={`h-6 px-2 rounded text-[11px] font-medium flex items-center gap-1 transition-colors ${
                activeTool === 'slip'
                  ? 'bg-signal-500 text-[#0C0D0F] font-bold shadow-sm'
                  : 'text-[#636976] hover:text-[#9AA0AC]'
              }`}
              title="Slip / Slide Tool (Y) — Drag clip to slip source in/out; hold Shift to slide between neighbors"
            >
              <MoveHorizontal className="w-3 h-3" />
              <span className="hidden md:inline">Slip</span>
              <span className="text-[9px] font-mono opacity-75">Y</span>
            </button>
          </div>

          <button
            onClick={splitAtPlayhead}
            className="h-6 px-2 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline)] text-[11px] text-[#9AA0AC] hover:text-[#F1F3F5] transition-colors"
            title="Split at playhead (C)"
          >
            Split <span className="text-[9px] font-mono opacity-60">C</span>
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
            <button
              onClick={clearSelection}
              className="h-6 px-2 rounded bg-signal-500/15 border border-signal-500/40 text-[10px] font-mono font-semibold text-signal-500 hover:bg-signal-500/25 flex items-center gap-1"
              title="Click or press Esc to clear multi-selection"
            >
              <span>{selectedClipIds.length} sel</span>
              <X className="w-2.5 h-2.5" />
            </button>
          )}

          <div className="h-4 w-px bg-[var(--hairline-strong)] mx-1" />

          {/* High-Contrast Snapping & Ripple Toggles (crisp in both Dark & Light themes) */}
          <button
            onClick={() => setSnapEnabled(!snapEnabled)}
            className={`h-6 px-2 rounded text-[11px] font-semibold flex items-center gap-1 border transition-colors ${
              snapEnabled
                ? 'bg-signal-500 text-[#0C0D0F] border-signal-600 shadow-sm'
                : 'bg-carbon-900 text-[#636976] hover:text-[#9AA0AC] border-[var(--hairline)]'
            }`}
            title="Magnetic Snapping (N) — click to toggle"
          >
            <Magnet className="w-3 h-3" />
            <span className="hidden md:inline">Snap</span>
          </button>
          <button
            onClick={() => setRippleMode(!rippleMode)}
            className={`h-6 px-2 rounded text-[11px] font-semibold border transition-colors ${
              rippleMode
                ? 'bg-signal-500 text-[#0C0D0F] border-signal-600 shadow-sm'
                : 'bg-carbon-900 text-[#636976] hover:text-[#9AA0AC] border-[var(--hairline)]'
            }`}
            title="Ripple Delete (R) — click to toggle"
          >
            Ripple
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
            <div className="sticky top-0 z-20 h-9 flex bg-carbon-900 border-b border-[var(--hairline)]">
              <div
                className="sticky left-0 z-30 shrink-0 bg-carbon-900 border-r border-[var(--hairline)] px-2.5 flex items-center justify-between text-[10px] font-mono text-[#636976]"
                style={{ width: TRACK_HEADER_W }}
              >
                <span>TIMELINE</span>
                <span>{tracks.length} TRK</span>
              </div>

              <div
                className="relative flex-1 cursor-ew-resize overflow-hidden"
                onPointerDown={handleRulerPointerDown}
                onPointerMove={handleRulerPointerMove}
                onPointerUp={handleRulerPointerUp}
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

                {/* Ruler Time Ticks */}
                {ticks.map((sec) => (
                  <div
                    key={sec}
                    className="absolute top-0 bottom-0 border-l border-white/10 pl-1.5 pt-1 pointer-events-none"
                    style={{ left: sec * pxPerSec }}
                  >
                    <span className="text-[9px] font-mono text-[#636976] tabular-nums">
                      {formatRulerSec(sec)}
                    </span>
                  </div>
                ))}

                {/* Named Chapter Markers */}
                {markers.map((mk) => (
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
                ))}

                {/* Floating Playhead Timecode Pill (zero-rerender ref, clamped left so it never overlaps 5 TRK) */}
                <div
                  ref={playheadPillRef}
                  className="absolute top-0.5 -translate-x-1/2 px-1.5 py-0.5 rounded-sm bg-playhead text-[#0C0D0F] text-[9px] font-mono font-bold tabular-nums pointer-events-none z-30 shadow"
                  style={{ left: Math.max(38, initialPlayheadX) }}
                >
                  {formatPillMs(initialPlayheadMs)}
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
                    {/* Sticky Track Header — Full Width, Click Badge / Double-Click to Select All Clips on Track */}
                    <div
                      onDoubleClick={(e) => selectTrackClips(track.id, e.shiftKey || e.ctrlKey || e.metaKey)}
                      className="sticky left-0 z-20 shrink-0 bg-carbon-900 border-r border-[var(--hairline)] px-2.5 flex items-center justify-between gap-1.5 group/hdr"
                      style={{ width: TRACK_HEADER_W }}
                      title={`Double-click to select all clips on ${track.shortLabel} ${track.name}`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            selectTrackClips(track.id, e.shiftKey || e.ctrlKey || e.metaKey);
                          }}
                          className="w-6 h-4 rounded-sm bg-carbon-800 hover:bg-signal-500 hover:text-[#0C0D0F] border border-[var(--hairline-strong)] text-[9px] font-mono font-semibold text-[#9AA0AC] grid place-items-center shrink-0 transition-colors"
                          title={`Select all clips on ${track.shortLabel} ${track.name} (Shift+Click to add)`}
                        >
                          {track.shortLabel}
                        </button>
                        <span className="text-[11px] font-medium text-[#F1F3F5] whitespace-nowrap">
                          {track.name}
                        </span>
                      </div>

                      {/* Strict 5-Column Icon Grid: [Eye] [Mute] [Solo S] [Lock] [Delete] — dead-straight across every track */}
                      <div className="grid grid-cols-[20px_20px_18px_20px_18px] items-center justify-items-center shrink-0">
                        {track.type !== 'audio' ? (
                          <button
                            onClick={() => toggleTrackFlag(track.id, 'hidden')}
                            className={`w-5 h-5 grid place-items-center rounded hover:bg-carbon-800 ${
                              track.hidden ? 'text-rose-500' : 'text-[#636976]'
                            }`}
                            title={track.hidden ? 'Show track' : 'Hide track'}
                          >
                            {track.hidden ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                          </button>
                        ) : (
                          <span className="w-5 h-5" aria-hidden="true" />
                        )}

                        {track.type !== 'text' ? (
                          <button
                            onClick={() => toggleTrackFlag(track.id, 'muted')}
                            className={`w-5 h-5 grid place-items-center rounded hover:bg-carbon-800 ${
                              track.muted ? 'text-rose-500' : 'text-[#636976]'
                            }`}
                            title={track.muted ? 'Unmute track' : 'Mute track'}
                          >
                            {track.muted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
                          </button>
                        ) : (
                          <span className="w-5 h-5" aria-hidden="true" />
                        )}

                        {track.type !== 'text' ? (
                          <button
                            onClick={() => toggleTrackFlag(track.id, 'solo')}
                            className={`w-[16px] h-[16px] grid place-items-center rounded text-[9px] font-mono font-bold transition-colors ${
                              track.solo
                                ? 'bg-signal-500 text-[#0C0D0F]'
                                : 'text-[#636976] hover:bg-carbon-800 hover:text-[#F1F3F5]'
                            }`}
                            title={track.solo ? 'Unsolo track audio' : 'Solo track audio (S)'}
                          >
                            S
                          </button>
                        ) : (
                          <span className="w-[18px] h-5" aria-hidden="true" />
                        )}

                        <button
                          onClick={() => toggleTrackFlag(track.id, 'locked')}
                          className={`w-5 h-5 grid place-items-center rounded hover:bg-carbon-800 ${
                            track.locked ? 'text-signal-500' : 'text-[#636976]'
                          }`}
                          title={track.locked ? 'Unlock track' : 'Lock track'}
                        >
                          {track.locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                        </button>

                        {track.type !== 'text' &&
                        tracks.filter((t) => t.type === track.type).length > 1 ? (
                          <button
                            onClick={() => removeTrack(track.id)}
                            className="w-[18px] h-5 grid place-items-center rounded opacity-0 group-hover/hdr:opacity-100 hover:bg-rose-500/20 text-[#636976] hover:text-rose-500 transition-opacity"
                            title={`Delete track ${track.shortLabel}`}
                          >
                            <X className="w-3 h-3" />
                          </button>
                        ) : (
                          <span className="w-[18px] h-5" aria-hidden="true" />
                        )}
                      </div>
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
                        const filmstripCount = Math.max(1, Math.min(12, Math.ceil(widthPx / 56)));

                        return (
                          <div
                            key={clip.id}
                            onPointerDown={(e) => {
                              if (e.button === 0) startClipInteraction(e, clip, trackIdx, 'move');
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              if (!selectedSet.has(clip.id)) selectClip(clip.id, 'replace');
                              const menuW = 228;
                              const menuH = 340;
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
                            className={`absolute top-1 bottom-1 rounded-[4px] border overflow-hidden group ${theme.bg} ${
                              clip.disabled ? 'opacity-40 grayscale' : ''
                            } ${
                              activeTool === 'blade' ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'
                            } ${
                              isSelected
                                ? isPrimary
                                  ? 'border-signal-400 ring-[1.5px] ring-signal-500/85 z-10'
                                  : 'border-signal-500 ring-1 ring-signal-500/60 z-10'
                                : theme.border
                            }`}
                            style={{ left: leftPx, width: widthPx }}
                            title={`${clip.kind === 'text' ? clip.textStyle?.text || clip.name : clip.name} (${(clip.durationMs / 1000).toFixed(2)}s)`}
                          >
                            {/* Continuous Multi-Frame Filmstrip for Video Clips */}
                            {clip.kind === 'video' && asset && asset.filmstripDataUrls.length > 0 && (
                              <div className="absolute inset-0 flex opacity-75 pointer-events-none">
                                {Array.from({ length: filmstripCount }).map((_, idx) => {
                                  const srcIdx = Math.floor(
                                    (idx / filmstripCount) * asset.filmstripDataUrls.length
                                  );
                                  return (
                                    <img
                                      key={idx}
                                      src={asset.filmstripDataUrls[srcIdx]}
                                      alt=""
                                      className="h-full flex-1 object-cover border-r border-black/30 last:border-r-0"
                                    />
                                  );
                                })}
                                <div className="absolute inset-0 bg-gradient-to-b from-black/60 via-transparent to-black/45" />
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

                            {/* Clip Header Label (hidden on micro slivers < 30px so text never mashes) */}
                            {widthPx >= 30 && (
                              <div className="relative px-2 pt-0.5 flex items-center justify-between gap-1 pointer-events-none">
                                <span className={`text-[10px] font-medium truncate drop-shadow flex items-center gap-1 ${theme.label}`}>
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
                                  <span className="truncate">
                                    {clip.kind === 'text' ? `T  ${clip.textStyle?.text || clip.name}` : clip.name}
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

                            {/* Interactive Top-Corner Fade Handles (on Video & Audio) */}
                            {activeTool === 'select' && clip.kind !== 'text' && widthPx > 44 && (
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
                                        }}
                                        style={{ left: kx - 4 }}
                                        className="pointer-events-auto absolute bottom-0 w-2 h-2 rotate-45 bg-signal-400 border border-[#0C0D0F] hover:scale-125 transition-transform shadow"
                                        title={`Keyframe at ${(localMs / 1000).toFixed(2)}s (click to jump)`}
                                      />
                                    );
                                  })}
                                </div>
                              );
                            })()}

                            {/* Left & Right Edge Trim Handles (hidden on micro slivers < 22px so you can still click/delete them) */}
                            {activeTool === 'select' && widthPx >= 22 && (
                              <>
                                <div
                                  onPointerDown={(e) => startClipInteraction(e, clip, trackIdx, 'trim-left')}
                                  className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-signal-500/90 transition-colors z-10"
                                  title="Trim start"
                                />
                                <div
                                  onPointerDown={(e) => startClipInteraction(e, clip, trackIdx, 'trim-right')}
                                  className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-signal-500/90 transition-colors z-10"
                                  title="Trim end"
                                />
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}

              {/* Track Controls Footer inside Track Header Sidebar — Even 4-Column Alignment */}
              <div className="flex h-9 border-b border-[var(--hairline)]">
                <div
                  className="sticky left-0 z-20 shrink-0 bg-carbon-900 border-r border-[var(--hairline)] px-2.5 grid grid-cols-4 items-center gap-1"
                  style={{ width: TRACK_HEADER_W }}
                >
                  <button
                    onClick={() => addTrack('video')}
                    className="h-6 rounded bg-carbon-850 hover:bg-carbon-750 border border-[var(--hairline)] text-[10px] font-mono text-[#9AA0AC] hover:text-[#F1F3F5] flex items-center justify-center gap-0.5"
                    title="Add Video Track"
                  >
                    <Plus className="w-2.5 h-2.5" />V
                  </button>
                  <button
                    onClick={() => removeLastTrackOfType('video')}
                    className="h-6 rounded bg-carbon-850 hover:bg-rose-500/20 border border-[var(--hairline)] text-[10px] font-mono text-[#9AA0AC] hover:text-rose-500 flex items-center justify-center gap-0.5"
                    title="Remove Extra Video Track"
                  >
                    <Minus className="w-2.5 h-2.5" />V
                  </button>
                  <button
                    onClick={() => addTrack('audio')}
                    className="h-6 rounded bg-carbon-850 hover:bg-carbon-750 border border-[var(--hairline)] text-[10px] font-mono text-[#9AA0AC] hover:text-[#F1F3F5] flex items-center justify-center gap-0.5"
                    title="Add Audio Track"
                  >
                    <Plus className="w-2.5 h-2.5" />A
                  </button>
                  <button
                    onClick={() => removeLastTrackOfType('audio')}
                    className="h-6 rounded bg-carbon-850 hover:bg-rose-500/20 border border-[var(--hairline)] text-[10px] font-mono text-[#9AA0AC] hover:text-rose-500 flex items-center justify-center gap-0.5"
                    title="Remove Extra Audio Track"
                  >
                    <Minus className="w-2.5 h-2.5" />A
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

            {/* Playhead Vertical Line (zero-rerender ref) */}
            <div
              ref={playheadLineRef}
              className="absolute top-7 bottom-0 w-[1.5px] bg-playhead z-30 pointer-events-none"
              style={{ left: TRACK_HEADER_W + initialPlayheadX }}
            />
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
            const freezeAsset = await window.shutdacut.extractFreezeFrame(ctxAsset.filePath, srcSec);
            insertFreezeFrameAsset(ctxClip.id, freezeAsset, 2000);
          } catch (err) {
            pushToast(`Freeze frame failed: ${String(err)}`, 'error');
          }
        };

        return (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            style={{ left: contextMenu.x, top: contextMenu.y }}
            className="fixed z-50 w-56 rounded-md bg-carbon-800 border border-[var(--hairline-strong)] shadow-2xl py-1 text-[11px] text-[#F1F3F5] select-none"
          >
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

            <button
              onClick={() => {
                setContextMenu(null);
                rippleTrimStartToPlayhead();
              }}
              className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
            >
              <span className="pl-5">Ripple Trim Start to Playhead</span>
              <span className="text-[9px] font-mono text-[#636976]">Q</span>
            </button>

            <button
              onClick={() => {
                setContextMenu(null);
                rippleTrimEndToPlayhead();
              }}
              className="w-full px-2.5 py-1.5 hover:bg-carbon-750 flex items-center justify-between gap-2 text-left"
            >
              <span className="pl-5">Ripple Trim End to Playhead</span>
              <span className="text-[9px] font-mono text-[#636976]">W</span>
            </button>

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
                pasteClipAttributes();
              }}
              className="w-full px-2.5 py-1.5 hover:bg-carbon-750 disabled:opacity-35 flex items-center justify-between gap-2 text-left"
            >
              <span className="pl-5">Paste Attributes</span>
              <span className="text-[9px] font-mono text-[#636976]">Ctrl+Alt+V</span>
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
                deleteSelectedClips();
              }}
              className="w-full px-2.5 py-1.5 hover:bg-rose-500/20 text-rose-400 flex items-center justify-between gap-2 text-left"
            >
              <span className="flex items-center gap-2">
                <Trash2 className="w-3.5 h-3.5" /> Delete{selectedClipIds.length > 1 ? ` (${selectedClipIds.length})` : ''}
              </span>
              <span className="text-[9px] font-mono opacity-70">Del</span>
            </button>
          </div>
        );
      })()}
    </section>
  );
};
