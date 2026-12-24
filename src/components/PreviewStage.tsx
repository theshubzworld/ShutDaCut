import { AudioFollower, PreviewTransport } from '../engine/previewTiming';
import {PlaybackMeter} from '../engine/playbackMeter';
import {PlaybackStats} from './PlaybackStats';
import { currentProjectRef } from '../engine/projectRef';
import { registerMonitorPosterCanvas } from '../engine/posterCapture';
import {
  analyzeCanvasExposure,
  drawZebrasOverlay,
  type ExposureStats,
} from '../engine/videoScopes';
import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  AlignCenter,
  AlignLeft,
  AlignRight,
  Camera,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Copy,
  Frame,
  Grid3x3,
  Loader2,
  Maximize,
  Minimize,
  MoveHorizontal,
  Pause,
  Play,
  Repeat,
  SkipBack,
  SkipForward,
  Trash2,
  Type,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  dbToLinear,
  detectAudioCrossfades,
  evaluateAudioCrossfadeGain,
  evaluateSpeechActivityAt,
} from '../../shared/audioMix';
import { evaluateClipVolume } from '../../shared/keyframes';
import { getSpeedCurveRate, mapTimelineToSourceProgress } from '../../shared/speedCurves';
import { findAdjacentPrevClip, findOutgoingTransitionTail, isContinuousBladeSeam } from '../../shared/transitions';
import {
  ASPECT_RATIO_DIMENSIONS,
  DEFAULT_AUDIO_FX,
  type AspectRatioId,
  type CaptionPresetId,
  type TimelineClip,
} from '../../shared/types';
import { TITLE_TEMPLATES } from '../../shared/titles';
import { clearLiveAudioTelemetry, pushLiveAudioTelemetry } from '../engine/audioMeterBus';
import { renderCompositeFrame, type ClipOverlayRect } from '../engine/compositor';
import { getHoverPreview, subscribeHoverPreview } from '../engine/hoverPreview';
import { getPlayheadMs, setPlayheadClock, subscribePlayhead } from '../engine/playheadClock';
import {
  getCaptionStyleLook,
  useEditorStore,
  type MonitorQualityMode,
  type MonitorZoomMode,
} from '../store/editorStore';

function formatTimecode(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const h = Math.floor(clamped / 3600000);
  const m = Math.floor((clamped % 3600000) / 60000);
  const s = Math.floor((clamped % 60000) / 1000);
  const msPart = clamped % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(msPart).padStart(3, '0')}`;
}

function computeFadeGain(clipPosMs: number, durationMs: number, fadeInMs: number, fadeOutMs: number): number {
  let gain = 1;
  if (fadeInMs > 10 && clipPosMs < fadeInMs) gain = Math.min(gain, Math.max(0, clipPosMs / fadeInMs));
  const rem = durationMs - clipPosMs;
  if (fadeOutMs > 10 && rem < fadeOutMs) gain = Math.min(gain, Math.max(0, rem / fadeOutMs));
  return gain;
}

/**
 * Maps each video/audio clip.id to a shared media-element poolKey across continuous
 * blade-split chains on the same track. That way crossing a blade cut NEVER pauses,
 * seeks, or cold-starts a new <video>/<audio> decoder — eliminating the 50–140ms
 * spin-up lag that caused multi-track audio echo/mismatch after a blade cut!
 */
function buildMediaPoolKeyMap(clips: TimelineClip[]): Map<string, string> {
  const keyMap = new Map<string, string>();
  const byTrack = new Map<string, TimelineClip[]>();
  for (const c of clips) {
    if (c.kind !== 'video' && c.kind !== 'audio') continue;
    const list = byTrack.get(c.trackId);
    if (list) list.push(c);
    else byTrack.set(c.trackId, [c]);
  }
  for (const list of byTrack.values()) {
    list.sort((a, b) => a.timelineStartMs - b.timelineStartMs);
    let prev: TimelineClip | null = null;
    let chainKey = '';
    for (const c of list) {
      const noCurve =
        (!prev?.speedCurve || prev.speedCurve === 'none') &&
        (!c.speedCurve || c.speedCurve === 'none');
      if (
        prev &&
        prev.kind === c.kind &&
        noCurve &&
        !c.disabled &&
        !prev.disabled &&
        Math.abs(prev.timelineStartMs + prev.durationMs - c.timelineStartMs) <= 1 &&
        Math.abs(prev.sourceStartMs + prev.durationMs * prev.speed - c.sourceStartMs) <= 2 &&
        isContinuousBladeSeam(prev, c)
      ) {
        keyMap.set(c.id, chainKey);
      } else {
        chainKey = c.id;
        keyMap.set(c.id, chainKey);
      }
      prev = c;
    }
  }
  return keyMap;
}

interface AudioChainNodes {
  source: MediaElementAudioSourceNode;
  bass: BiquadFilterNode;
  mid: BiquadFilterNode;
  treble: BiquadFilterNode;
  vcFilter: BiquadFilterNode;
  delay: DelayNode;
  delayGain: GainNode;
  compressor: DynamicsCompressorNode;
  panner: StereoPannerNode;
  gain: GainNode;
}

interface MasterAudioBus {
  input: GainNode;
  subBass: BiquadFilterNode;
  presence: BiquadFilterNode;
  air: BiquadFilterNode;
  limiter: DynamicsCompressorNode;
  analyserL: AnalyserNode;
  analyserR: AnalyserNode;
  bufL: Float32Array<ArrayBuffer>;
  bufR: Float32Array<ArrayBuffer>;
}

const CAPTION_CYCLE: CaptionPresetId[] = ['minimal', 'hormozi', 'karaoke', 'cinema', 'neon'];

export const PreviewStage: React.FC = () => {
  // Selective subscriptions (NO playheadMs here — zero 60fps React re-renders!)
  const aspectRatio = useEditorStore((s) => s.aspectRatio);
  const projectName = useEditorStore((s) => s.projectName);
  const pushToast = useEditorStore((s) => s.pushToast);
  const setAspectRatio = useEditorStore((s) => s.setAspectRatio);
  const assets = useEditorStore((s) => s.assets);
  const clips = useEditorStore((s) => s.clips);
  const tracks = useEditorStore((s) => s.tracks);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const inPointMs = useEditorStore((s) => s.inPointMs);
  const outPointMs = useEditorStore((s) => s.outPointMs);
  const loopInOut = useEditorStore((s) => s.loopInOut);
  const setLoopInOut = useEditorStore((s) => s.setLoopInOut);
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const isExporting = useEditorStore((s) => s.isExporting);
  const playbackRate = useEditorStore((s) => s.playbackRate);
  const monitorZoom = useEditorStore((s) => s.monitorZoom);
  const setMonitorZoom = useEditorStore((s) => s.setMonitorZoom);
  const monitorQuality = useEditorStore((s) => s.monitorQuality);
  const autoProxy4k = useEditorStore((s) => s.autoProxy4k);
  const setMonitorQuality = useEditorStore((s) => s.setMonitorQuality);
  const nativeWidth = useEditorStore((s) => s.nativeWidth);
  const nativeHeight = useEditorStore((s) => s.nativeHeight);
  const showSafeZones = useEditorStore((s) => s.showSafeZones);
  const setShowSafeZones = useEditorStore((s) => s.setShowSafeZones);
  const showGrid = useEditorStore((s) => s.showGrid);
  const setShowGrid = useEditorStore((s) => s.setShowGrid);
  const showZebras = useEditorStore((s) => s.showZebras);
  const setShowZebras = useEditorStore((s) => s.setShowZebras);
  const showScopes = useEditorStore((s) => s.showScopes);
  const setShowScopes = useEditorStore((s) => s.setShowScopes);
  const smartMaskPickMode = useEditorStore((s) => s.smartMaskPickMode);
  const smartMaskPoints = useEditorStore((s) => s.smartMaskPoints);
  const smartMaskPreviewDataUrl = useEditorStore((s) => s.smartMaskPreviewDataUrl);
  const setSmartMaskPickMode = useEditorStore((s) => s.setSmartMaskPickMode);
  const addSmartMaskPoint = useEditorStore((s) => s.addSmartMaskPoint);
  const clearSmartMaskPoints = useEditorStore((s) => s.clearSmartMaskPoints);
  const [scopeStats, setScopeStats] = useState<ExposureStats | null>(null);
  const [scopeMode, setScopeMode] = useState<'luma' | 'rgb'>('luma');
  const lastScopeSyncRef = useRef<number>(0);
  const beforeAfterEnabled = useEditorStore((s) => s.beforeAfterEnabled);
  const setBeforeAfterEnabled = useEditorStore((s) => s.setBeforeAfterEnabled);
  const beforeAfterPos = useEditorStore((s) => s.beforeAfterPos);
  const setBeforeAfterPos = useEditorStore((s) => s.setBeforeAfterPos);
  const setPlayheadMs = useEditorStore((s) => s.setPlayheadMs);
  const setIsPlaying = useEditorStore((s) => s.setIsPlaying);
  const togglePlay = useEditorStore((s) => s.togglePlay);
  const updateClipTransform = useEditorStore((s) => s.updateClipTransform);
  const updateSelectedTransform = useEditorStore((s) => s.updateSelectedTransform);
  const updateClipTextStyle = useEditorStore((s) => s.updateClipTextStyle);
  const updateSelectedTextStyle = useEditorStore((s) => s.updateSelectedTextStyle);
  const applyTitleTemplateToSelected = useEditorStore((s) => s.applyTitleTemplateToSelected);
  const deleteSelectedClips = useEditorStore((s) => s.deleteSelectedClips);
  const duplicateSelectedClip = useEditorStore((s) => s.duplicateSelectedClip);
  const commitHistorySnapshot = useEditorStore((s) => s.commitHistorySnapshot);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const viewportBoxRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const timecodeRef = useRef<HTMLSpanElement | null>(null);
  const scrubFillRef = useRef<HTMLDivElement | null>(null);
  const scrubThumbRef = useRef<HTMLDivElement | null>(null);

  const meterRef = useRef<PlaybackMeter|null>(null);
  const meterProjectId = useEditorStore(s=>s.projectId);
  const videoPoolRef = useRef<Map<string, HTMLVideoElement>>(new Map());
  const syncPreviewWindowRef = useRef<((timeMs: number, force?: boolean) => void) | null>(null);
  const clipVideoMapRef = useRef<Map<string, HTMLVideoElement>>(new Map());
  const mediaPoolKeyRef = useRef<Map<string, string>>(new Map());
  const frameCacheRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const beforeVideoPoolRef = useRef<Map<string, HTMLVideoElement>>(new Map());
  const beforeFrameCacheRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const audioPoolRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const imagePoolRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const audioCtxRef = useRef<AudioContext | null>(null);
  const masterBusRef = useRef<MasterAudioBus | null>(null);
  const audioNodesRef = useRef<Map<string, AudioChainNodes>>(new Map());
  const duckEnvelopeRef = useRef<number>(0);
  const proxyAttemptedRef = useRef<Set<string>>(new Set());
  const checkedGopRef = useRef<Set<string>>(new Set());
  const pendingProxyRef = useRef(new Map<string, { filePath: string; previewUrl: string }>());
  const snapCrossRef = useRef<{ x: boolean; y: boolean }>({ x: false, y: false });
  const hoverVideoRef = useRef<HTMLVideoElement | null>(null);
  const hoverImageRef = useRef<HTMLImageElement | null>(null);
  const hoverMediaActiveRef = useRef<HTMLVideoElement | HTMLImageElement | null>(null);

  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({ w: 640, h: 360 });
  const [hoverBadge, setHoverBadge] = useState<string | null>(null);
  const [decodeNotice, setDecodeNotice] = useState<{ kind: 'loading' | 'error'; text: string } | null>(null);
  const [selectedRect, setSelectedRect] = useState<ClipOverlayRect | null>(null);
  const [masterMuted, setMasterMuted] = useState(false);
  const monitorMute = useRef(masterMuted);
  useEffect(() => { monitorMute.current = masterMuted; }, [masterMuted]);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [inlineEditClipId, setInlineEditClipId] = useState<string | null>(null);

  useEffect(() => {
    if (inlineEditClipId && inlineEditClipId !== selectedClipId) {
      setInlineEditClipId(null);
    }
  }, [selectedClipId, inlineEditClipId]);

  // Clear stale decode/proxy notices whenever project assets change (e.g. project switch or relink)
  useEffect(() => {
    setDecodeNotice(null);
    proxyAttemptedRef.current.clear();
  }, [assets]);

  useEffect(() => {
    const bridge = window.shutdacut;
    if (!bridge?.prepareTimelinePreviewProxy || !autoProxy4k || isPlaying || isExporting) return;

    let cancelled = false;
    const prepare = async () => {
      const canPrepare = () => {
        const state = useEditorStore.getState();
        return !cancelled && !state.isPlaying && !state.isExporting && state.autoProxy4k;
      };
      const applyPending = () => {
        const state = useEditorStore.getState();
        if (state.appView !== 'editor' || state.isPlaying || state.isExporting || !state.autoProxy4k) return;
        for (const [id, proxy] of pendingProxyRef.current) {
          pendingProxyRef.current.delete(id);
          if (state.assets.some((asset) => asset.id === id && asset.filePath === proxy.filePath && !asset.isProxied)) {
            state.updateAssetPreviewUrl(id, proxy.previewUrl);
          }
        }
      };

      applyPending();
      const assetById = new Map(assets.map((asset) => [asset.id, asset]));
      const playheadMs = getPlayheadMs();
      const distanceFromPlayhead = (clip: TimelineClip) => Math.max(
        clip.timelineStartMs - playheadMs,
        playheadMs - clip.timelineStartMs - clip.durationMs,
        0
      );
      const candidates = clips.filter((clip) => clip.kind === 'video' && !clip.disabled)
        .sort((a, b) => distanceFromPlayhead(a) - distanceFromPlayhead(b));
      const attempted = new Set<string>();

      for (const clip of candidates) {
        if (!canPrepare()) break;
        const asset = clip.assetId ? assetById.get(clip.assetId) : undefined;
        if (!asset || asset.isHdr || (asset.codec && asset.codec.toLowerCase() !== 'h264') || !/\.(mp4|m4v)$/i.test(asset.filePath)) continue;
        const current = useEditorStore.getState().assets.find((item) => item.id === asset.id);
        if (!current || current.filePath !== asset.filePath || current.isProxied || pendingProxyRef.current.has(asset.id)) continue;

        const sample = `${asset.id}:${asset.filePath}:${Math.floor(clip.sourceStartMs / 6_000)}`;
        if (attempted.has(sample) || checkedGopRef.current.has(sample)) continue;
        attempted.add(sample);
        checkedGopRef.current.add(sample);
        try {
          const proxy = await bridge.prepareTimelinePreviewProxy(asset.filePath, clip.sourceStartMs);
          if (proxy) {
            pendingProxyRef.current.set(asset.id, { filePath: asset.filePath, previewUrl: proxy.previewUrl });
            applyPending();
          }
        } catch {
          checkedGopRef.current.delete(sample);
          // A failed probe or proxy leaves original playback available.
        }
      }
    };
    const timer = window.setTimeout(() => { void prepare(); }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [assets, clips, isPlaying, isExporting, autoProxy4k]);

  const dims = ASPECT_RATIO_DIMENSIONS[aspectRatio];
  const totalDurationMs = clips.reduce((m, c) => Math.max(m, c.timelineStartMs + c.durationMs), 0);
  const selectedClip = clips.find((c) => c.id === selectedClipId) ?? null;

  // ResizeObserver so 16:9, 9:16, 1:1, and 4:5 ALWAYS fill ~95% of the monitor cleanly (fixes tiny box!)
  useEffect(() => {
    const el = viewportBoxRef.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      setViewportSize({
        w: Math.max(120, Math.floor(r.width - 24)),
        h: Math.max(120, Math.floor(r.height - 24)),
      });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Live Hover Preview media loader (reuses 1 hidden <video> / <img> — zero timeline mutation!)
  useEffect(() => {
    const stopHoverMedia = () => {
      hoverMediaActiveRef.current = null;
      const hv = hoverVideoRef.current;
      if (hv) {
        hv.pause();
        hv.removeAttribute('src');
        hv.load();
      }
    };

    const unsub = subscribeHoverPreview((preview) => {
      if (!preview) {
        setHoverBadge(null);
        stopHoverMedia();
        return;
      }
      setHoverBadge(preview.label);
      if (preview.kind === 'overlay' || preview.kind === 'sticker') {
        const isVideo = /\.(mp4|mov|webm|mkv|m4v|avi)$/i.test(preview.filePath || preview.mediaUrl);
        if (isVideo) {
          let hv = hoverVideoRef.current;
          if (!hv) {
            hv = document.createElement('video');
            hv.crossOrigin = 'anonymous';
            hv.muted = true;
            hv.loop = true;
            hv.playsInline = true;
            hv.preload = 'auto';
            hoverVideoRef.current = hv;
          }
          if (hv.dataset.src !== preview.mediaUrl) {
            hv.dataset.src = preview.mediaUrl;
            hv.src = preview.mediaUrl;
            hv.currentTime = 0;
            hv.load();
          }
          hv.play().catch(() => {});
          hoverMediaActiveRef.current = hv;
        } else {
          if (hoverVideoRef.current) hoverVideoRef.current.pause();
          let hi = hoverImageRef.current;
          if (!hi) {
            hi = new Image();
            hi.crossOrigin = 'anonymous';
            hoverImageRef.current = hi;
          }
          if (hi.dataset.src !== preview.mediaUrl) {
            hi.dataset.src = preview.mediaUrl;
            hi.src = preview.mediaUrl;
          }
          hoverMediaActiveRef.current = hi;
        }
      } else {
        stopHoverMedia();
      }
    });

    return () => {
      unsub();
      stopHoverMedia();
    };
  }, []);

  // Zero-rerender timecode + scrubber DOM updates
  useEffect(() => {
    return subscribePlayhead((ms) => {
      if (timecodeRef.current) timecodeRef.current.textContent = formatTimecode(ms);
      const dur = useEditorStore.getState().getTimelineDurationMs();
      const pct = dur > 0 ? Math.min(100, (ms / dur) * 100) : 0;
      if (scrubFillRef.current) scrubFillRef.current.style.width = `${pct}%`;
      if (scrubThumbRef.current) scrubThumbRef.current.style.left = `${pct}%`;
    });
  }, []);

  const ensureMasterAudioBus = (ctx: AudioContext): MasterAudioBus => {
    if (masterBusRef.current) return masterBusRef.current;
    const input = ctx.createGain();
    const subBass = ctx.createBiquadFilter();
    subBass.type = 'lowshelf';
    subBass.frequency.value = 60;

    const presence = ctx.createBiquadFilter();
    presence.type = 'peaking';
    presence.frequency.value = 3000;
    presence.Q.value = 1.0;

    const air = ctx.createBiquadFilter();
    air.type = 'highshelf';
    air.frequency.value = 12000;

    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.06;

    const splitter = ctx.createChannelSplitter(2);
    const analyserL = ctx.createAnalyser();
    analyserL.fftSize = 512;
    const analyserR = ctx.createAnalyser();
    analyserR.fftSize = 512;

    input.connect(subBass);
    subBass.connect(presence);
    presence.connect(air);
    air.connect(limiter);
    limiter.connect(ctx.destination);
    limiter.connect(splitter);
    splitter.connect(analyserL, 0);
    splitter.connect(analyserR, 1);

    const bus: MasterAudioBus = {
      input,
      subBass,
      presence,
      air,
      limiter,
      analyserL,
      analyserR,
      bufL: new Float32Array(new ArrayBuffer(analyserL.fftSize * 4)),
      bufR: new Float32Array(new ArrayBuffer(analyserR.fftSize * 4)),
    };
    masterBusRef.current = bus;
    return bus;
  };

  // Helper to attach live WebAudio 3-Band EQ + Stereo Pan + Compressor + Gain routed into Master Mastering Bus
  const ensureWebAudioChain = (clipId: string, mediaEl: HTMLMediaElement): AudioChainNodes | null => {
    const existing = audioNodesRef.current.get(clipId);
    if (existing) return existing;
    try {
      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioContext();
      }
      const ctx = audioCtxRef.current;
      const masterBus = ensureMasterAudioBus(ctx);
      const source = ctx.createMediaElementSource(mediaEl);
      const bass = ctx.createBiquadFilter();
      bass.type = 'lowshelf';
      bass.frequency.value = 100;

      const mid = ctx.createBiquadFilter();
      mid.type = 'peaking';
      mid.frequency.value = 1000;
      mid.Q.value = 1.1;

      const treble = ctx.createBiquadFilter();
      treble.type = 'highshelf';
      treble.frequency.value = 8000;

      const vcFilter = ctx.createBiquadFilter();
      vcFilter.type = 'allpass';
      vcFilter.frequency.value = 1000;

      const delay = ctx.createDelay(0.6);
      delay.delayTime.value = 0.001;
      const delayGain = ctx.createGain();
      delayGain.gain.value = 0;

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -18;
      compressor.ratio.value = 1; // bypassed unless enabled

      const panner = ctx.createStereoPanner();
      const gain = ctx.createGain();
      gain.gain.value = 0;

      source.connect(bass);
      bass.connect(mid);
      mid.connect(treble);
      treble.connect(vcFilter);
      vcFilter.connect(compressor);
      vcFilter.connect(delay);
      delay.connect(delayGain);
      delayGain.connect(compressor);
      compressor.connect(panner);
      panner.connect(gain);
      gain.connect(masterBus.input);

      const chain: AudioChainNodes = {
        source,
        bass,
        mid,
        treble,
        vcFilter,
        delay,
        delayGain,
        compressor,
        panner,
        gain,
      };
      audioNodesRef.current.set(clipId, chain);
      return chain;
    } catch {
      return null;
    }
  };

  // Keep visible video layers and nearby cuts warm, releasing distant decoders.
  useEffect(() => {
    const disposeVideoEl = (el: HTMLMediaElement, poolKey?: string) => {
      el.onerror = null;
      el.onloadedmetadata = null;
      el.onloadeddata = null;
      el.pause();
      el.removeAttribute('src');
      el.load();
      if (poolKey) {
        const prevChain = audioNodesRef.current.get(poolKey);
        if (prevChain) {
          try {
            prevChain.source.disconnect();
            prevChain.gain.disconnect();
          } catch {
            // ignore
          }
          audioNodesRef.current.delete(poolKey);
        }
      }
    };

    const freeCachedCanvas = (map: Map<string, HTMLCanvasElement>, key: string) => {
      const c = map.get(key);
      if (c) {
        c.width = 0;
        c.height = 0;
        map.delete(key);
      }
    };

    // FULL PREVIEW VRAM FLUSH ONLY DURING EXPORT: releases all hardware 4K <video> decoders (~2 GB VRAM!)
    if (isExporting) {
      for (const [key, el] of videoPoolRef.current.entries()) {
        disposeVideoEl(el, key);
      }
      videoPoolRef.current.clear();
      for (const [key, el] of audioPoolRef.current) disposeVideoEl(el, key);
      audioPoolRef.current.clear();
      clipVideoMapRef.current.clear();

      for (const [, el] of beforeVideoPoolRef.current.entries()) {
        disposeVideoEl(el);
      }
      beforeVideoPoolRef.current.clear();

      if (hoverVideoRef.current) {
        disposeVideoEl(hoverVideoRef.current);
        hoverVideoRef.current = null;
        hoverMediaActiveRef.current = null;
      }
      for (const key of Array.from(frameCacheRef.current.keys())) {
        freeCachedCanvas(frameCacheRef.current, key);
      }
      for (const key of Array.from(beforeFrameCacheRef.current.keys())) {
        freeCachedCanvas(beforeFrameCacheRef.current, key);
      }
      return;
    }

    const assetMap = new Map(assets.map((a) => [a.id, a]));
    const poolKeyMap = buildMediaPoolKeyMap(clips);
    mediaPoolKeyRef.current = poolKeyMap;
    const visibleTracks = new Set(tracks.filter((track) => !track.hidden).map((track) => track.id));
    const audioWindows = clips.filter(c => c.kind === 'audio' && !c.disabled && c.assetId && assetMap.has(c.assetId))
      .map(clip => ({ clip, endMs: clip.timelineStartMs + clip.durationMs + (findOutgoingTransitionTail(clip, clips)?.durationMs ?? 0) }));
    const videoWindows = clips.filter((clip) => (
      clip.kind === 'video' && !clip.disabled && visibleTracks.has(clip.trackId) && clip.assetId && assetMap.has(clip.assetId)
    )).map((clip) => ({
      clip,
      endMs: clip.timelineStartMs + clip.durationMs + (findOutgoingTransitionTail(clip, clips)?.durationMs ?? 0),
    })).sort((a, b) => a.clip.timelineStartMs - b.clip.timelineStartMs);
    let lastSyncMs = -Infinity;
    let previousWindow: Set<string> | null = null;

    const syncWindow = (timeMs: number, force = false) => {
      if (!force && Math.abs(timeMs - lastSyncMs) < 50) return;
      lastSyncMs = timeMs;
      const windowIds = new Set<string>();
      const future = useEditorStore.getState().playbackRate >= 0;
      const upcoming: Array<{ clip: TimelineClip; distance: number }> = [];
      for (const { clip, endMs } of videoWindows) {
        if (timeMs >= clip.timelineStartMs && timeMs < endMs) {
          windowIds.add(clip.id);
          continue;
        }
        const distance = future ? clip.timelineStartMs - timeMs : timeMs - endMs;
        if (distance >= 0 && distance <= 1_800) upcoming.push({ clip, distance });
      }
      const warmKeys = new Set<string>();
      for (const { clip } of upcoming.sort((a, b) => a.distance - b.distance)) {
        const key = poolKeyMap.get(clip.id) ?? clip.id;
        if (!warmKeys.has(key) && warmKeys.size >= 4) continue;
        warmKeys.add(key);
        windowIds.add(clip.id);
      }
      // Keep active dialogue and music warm independently of video decoder limits.
      for (const { clip, endMs } of audioWindows) {
        if (clip.timelineStartMs <= timeMs + 1800 && endMs >= timeMs - 500) windowIds.add(clip.id);
      }
      const prior = previousWindow;
      if (prior && prior.size === windowIds.size && [...windowIds].every((id) => prior.has(id))) return;
      previousWindow = windowIds;

      const activeV = new Set<string>();
      const activeBeforeV = new Set<string>();
      const activeA = new Set<string>();
      const nextClipVideoMap = new Map<string, HTMLVideoElement>();

      for (const clip of clips) {
        if (!clip.assetId) continue;
        const asset = assetMap.get(clip.assetId);
        if (!asset) continue;

        if (clip.kind === 'video') {
          if (!windowIds.has(clip.id)) continue;
          const poolKey = poolKeyMap.get(clip.id) ?? clip.id;
          const alreadyAllocatedThisPass = activeV.has(poolKey);
          activeV.add(poolKey);
          // When Before/After Compare is ON for an AI-enhanced MP4, or Auto-Proxy is toggled OFF for a native SDR MP4,
          // use full-res original mediaUrl; otherwise use lightweight 720p proxy when available.
          const isNativePlayableMp4 =
            asset.filePath.toLowerCase().endsWith('.mp4') &&
            !asset.isHdr &&
            ['h264', 'vp8', 'vp9', 'av1'].includes((asset.codec || '').toLowerCase()) &&
            !proxyAttemptedRef.current.has(asset.id);
          const useFullRes =
            (beforeAfterEnabled && Boolean(clip.aiEnhancedTag) && asset.filePath.toLowerCase().endsWith('.mp4') && !proxyAttemptedRef.current.has(asset.id)) ||
            (!autoProxy4k && isNativePlayableMp4);
          const playableUrl = useFullRes ? asset.mediaUrl : asset.previewUrl || asset.mediaUrl;
          let vid = videoPoolRef.current.get(poolKey);
          if (!alreadyAllocatedThisPass && (!vid || vid.dataset.src !== playableUrl)) {
            if (vid) {
              disposeVideoEl(vid, poolKey);
            }
            vid = document.createElement('video');
            vid.crossOrigin = 'anonymous';
            vid.dataset.src = playableUrl;
            vid.preload = 'auto';
            vid.playsInline = true;
            vid.muted = true;

            const pKey = poolKey;
            const cid = clip.id;
            const aid = asset.id;
            const fpath = asset.filePath;
            const aname = asset.name;

            vid.onloadedmetadata = () => {
              const curSt = useEditorStore.getState();
              const cur = curSt.clips.find((c) => c.id === cid);
              if (!cur || !vid) return;
              const localMs = Math.max(0, getPlayheadMs() - cur.timelineStartMs);
              const srcSec = (cur.sourceStartMs + localMs * cur.speed) / 1000;
              const maxDur = Number.isFinite(vid.duration) ? Math.max(0, vid.duration - 0.04) : srcSec;
              try {
                vid.currentTime = Math.min(maxDur, Math.max(0.01, srcSec));
              } catch {
                // ignore
              }
            };
            vid.onloadeddata = () => setDecodeNotice(null);
            vid.onerror = async () => {
              if (!vid || !vid.getAttribute('src') || videoPoolRef.current.get(pKey) !== vid) {
                return;
              }
              if (/\.webm$/i.test(fpath)) {
                setDecodeNotice({ kind: 'error', text: `Could not decode WebM sticker ${aname}` });
                return;
              }
              if (!window.shutdacut || proxyAttemptedRef.current.has(aid)) {
                setDecodeNotice({ kind: 'error', text: `Preview decode error for ${aname}` });
                return;
              }
              proxyAttemptedRef.current.add(aid);
              setDecodeNotice({ kind: 'loading', text: `Building preview proxy for ${aname}…` });
              try {
                const res = await window.shutdacut.createPreviewProxy(fpath);
                useEditorStore.getState().updateAssetPreviewUrl(aid, res.previewUrl);
                setDecodeNotice(null);
              } catch (err) {
                setDecodeNotice({ kind: 'error', text: `Proxy failed: ${String(err)}` });
              }
            };

            vid.src = playableUrl;
            vid.load();
            videoPoolRef.current.set(poolKey, vid);
          }
          if (vid) {
            nextClipVideoMap.set(clip.id, vid);
          }

          // Load synced Original (Before) video element when Before/After Compare is ON for AI-enhanced clips
          if (beforeAfterEnabled && clip.originalAssetId) {
            const origAsset = assetMap.get(clip.originalAssetId);
            if (origAsset) {
              activeBeforeV.add(clip.id);
              const origUrl = origAsset.filePath.toLowerCase().endsWith('.mp4')
                ? origAsset.mediaUrl
                : origAsset.previewUrl || origAsset.mediaUrl;
              let bvid = beforeVideoPoolRef.current.get(clip.id);
              if (!bvid || bvid.dataset.src !== origUrl) {
                if (bvid) {
                  disposeVideoEl(bvid);
                }
                bvid = document.createElement('video');
                bvid.crossOrigin = 'anonymous';
                bvid.dataset.src = origUrl;
                bvid.preload = 'auto';
                bvid.playsInline = true;
                bvid.muted = true;
                const cid = clip.id;
                bvid.onloadedmetadata = () => {
                  const curSt = useEditorStore.getState();
                  const cur = curSt.clips.find((c) => c.id === cid);
                  if (!cur || !bvid) return;
                  const localMs = Math.max(0, getPlayheadMs() - cur.timelineStartMs);
                  const srcSec = (cur.sourceStartMs + localMs * cur.speed) / 1000;
                  const maxDur = Number.isFinite(bvid.duration) ? Math.max(0, bvid.duration - 0.04) : srcSec;
                  try {
                    bvid.currentTime = Math.min(maxDur, Math.max(0.01, srcSec));
                  } catch {
                    // ignore
                  }
                };
                bvid.src = origUrl;
                bvid.load();
                beforeVideoPoolRef.current.set(clip.id, bvid);
              }
            }
          }
        } else if (clip.kind === 'audio') {
          if (!windowIds.has(clip.id)) continue;
          const poolKey = poolKeyMap.get(clip.id) ?? clip.id;
          const alreadyAllocatedThisPass = activeA.has(poolKey);
          activeA.add(poolKey);
          const playableAudioUrl = asset.previewUrl || asset.mediaUrl;
          let aud = audioPoolRef.current.get(poolKey);
          if (!alreadyAllocatedThisPass && (!aud || aud.dataset.src !== playableAudioUrl)) {
            if (aud) disposeVideoEl(aud, poolKey);
            aud = document.createElement('audio');
            aud.crossOrigin = 'anonymous';
            aud.dataset.src = playableAudioUrl;
            aud.preload = 'auto';
            aud.src = playableAudioUrl;
            aud.load();
            audioPoolRef.current.set(poolKey, aud);
            ensureWebAudioChain(poolKey, aud);
          }
        } else if (clip.kind === 'image') {
          if (!imagePoolRef.current.has(asset.id)) {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.src = asset.mediaUrl;
            imagePoolRef.current.set(asset.id, img);
          }
        }
      }

      clipVideoMapRef.current = nextClipVideoMap;

      for (const [id, el] of videoPoolRef.current.entries()) {
        if (!activeV.has(id)) {
          disposeVideoEl(el, id);
          videoPoolRef.current.delete(id);
        }
      }
      for (const id of Array.from(frameCacheRef.current.keys())) {
        if (!windowIds.has(id)) {
          freeCachedCanvas(frameCacheRef.current, id);
        }
      }
      for (const [id, el] of beforeVideoPoolRef.current.entries()) {
        if (!activeBeforeV.has(id)) {
          disposeVideoEl(el);
          beforeVideoPoolRef.current.delete(id);
          freeCachedCanvas(beforeFrameCacheRef.current, id);
        }
      }
      for (const [id, el] of audioPoolRef.current.entries()) {
        if (!activeA.has(id)) {
          disposeVideoEl(el, id);
          audioPoolRef.current.delete(id);
        }
      }
    };

    syncPreviewWindowRef.current = syncWindow;
    syncWindow(getPlayheadMs(), true);
    return () => { syncPreviewWindowRef.current = null; };
  }, [assets, clips, tracks, beforeAfterEnabled, isExporting, autoProxy4k]);

  // Master zero-lag 60fps compositor + hardware-locked playback loop
  useEffect(() => {
    let rafId = 0;
    const transport = new PreviewTransport();
    const followers = new WeakMap<HTMLAudioElement, AudioFollower>();
    const parameters = new WeakMap<AudioParam, number>();
    let blankFrameKey = "";
    let lastCacheSnapshotTs = 0;
    let lastOverlaySync = 0;
    let cachedAssetsRef: typeof assets | null = null;
    let cachedAssetMap = new Map<string, typeof assets[number]>();
    let cachedClipsRef: typeof clips | null = null;
    let cachedTracksRef: ReturnType<typeof useEditorStore.getState>['tracks'] | null = null;
    let cachedTrackMap = new Map<string, ReturnType<typeof useEditorStore.getState>['tracks'][number]>();
    let cachedOutgoingTailMap = new Map<string, ReturnType<typeof findOutgoingTransitionTail>>();
    let cachedAdjacentPrevMap = new Map<string, TimelineClip | null>();
    let cachedAudioCrossfades = detectAudioCrossfades([], []);
    const startupSeeks = new WeakSet<HTMLVideoElement>();
    const lastCorrectionAt = new WeakMap<HTMLVideoElement, number>();

    const setSmoothParam = (param: AudioParam, target: number, tau = 0.012) => {
      if (parameters.get(param) === target) return;
      parameters.set(param, target);
      const ctx = audioCtxRef.current;
      if (ctx && ctx.state === 'running') {
        param.setTargetAtTime(target, ctx.currentTime, tau);
      } else {
        param.value = target;
      }
    };

    const applyAudioNodes = (
      clipId: string,
      clip: typeof clips[number],
      muted: boolean,
      fadeGain: number,
      trackVol: number,
      trackPan: number
    ) => {
      const chain = audioNodesRef.current.get(clipId);
      if (!chain) return;
      const fx = clip.audioFx || DEFAULT_AUDIO_FX;
      const vc = fx.voiceChanger || 'none';
      const targetBass = (fx.eqBass || 0) + (vc === 'deep' ? 9 : vc === 'chipmunk' ? -8 : vc === 'lofi' ? 4 : 0);
      const targetMid = (fx.eqMid || 0) + (vc === 'radio' ? 8 : vc === 'robot' ? 6 : 0);
      const targetTreble = (fx.eqTreble || 0) + (vc === 'deep' ? -7 : vc === 'chipmunk' ? 7 : vc === 'lofi' ? -9 : 0);
      setSmoothParam(chain.bass.gain, targetBass, 0.015);
      setSmoothParam(chain.mid.gain, targetMid, 0.015);
      setSmoothParam(chain.treble.gain, targetTreble, 0.015);

      const wantVcType: BiquadFilterType =
        vc === 'radio' ? 'bandpass' : vc === 'lofi' ? 'lowpass' : vc === 'robot' ? 'peaking' : 'allpass';
      if (chain.vcFilter.type !== wantVcType) {
        chain.vcFilter.type = wantVcType;
      }

      if (vc === 'radio') {
        setSmoothParam(chain.vcFilter.frequency, 1350, 0.015);
        setSmoothParam(chain.vcFilter.Q, 1.6, 0.015);
        setSmoothParam(chain.vcFilter.gain, 0, 0.015);
        setSmoothParam(chain.delayGain.gain, 0, 0.015);
      } else if (vc === 'lofi') {
        setSmoothParam(chain.vcFilter.frequency, 2200, 0.015);
        setSmoothParam(chain.vcFilter.Q, 0.8, 0.015);
        setSmoothParam(chain.vcFilter.gain, 0, 0.015);
        setSmoothParam(chain.delayGain.gain, 0, 0.015);
      } else if (vc === 'robot') {
        setSmoothParam(chain.vcFilter.frequency, 900, 0.015);
        setSmoothParam(chain.vcFilter.Q, 4, 0.015);
        setSmoothParam(chain.vcFilter.gain, 10, 0.015);
        setSmoothParam(chain.delay.delayTime, 0.018, 0.015);
        setSmoothParam(chain.delayGain.gain, 0.65, 0.015);
      } else if (vc === 'echo_hall') {
        setSmoothParam(chain.vcFilter.gain, 0, 0.015);
        setSmoothParam(chain.delay.delayTime, 0.24, 0.015);
        setSmoothParam(chain.delayGain.gain, 0.45, 0.015);
      } else {
        setSmoothParam(chain.vcFilter.gain, 0, 0.015);
        setSmoothParam(chain.delayGain.gain, 0, 0.015);
      }

      setSmoothParam(chain.panner.pan, Math.max(-1, Math.min(1, (fx.pan || 0) + trackPan)), 0.012);
      const wantCompRatio = fx.compressor || clip.voiceEnhance || vc === 'radio' ? 4 : 1;
      setSmoothParam(chain.compressor.ratio, wantCompRatio, 0.02);
      const liveVol = evaluateClipVolume(clip, getPlayheadMs());
      const targetGain = muted ? 0 : Math.max(0, Math.min(4, liveVol * trackVol * fadeGain));
      setSmoothParam(chain.gain.gain, targetGain, 0.01);
    };

    const tick = (now: number) => {
      // rAF's timestamp may predate other expensive frame callbacks.
      now = performance.now();
      const masterMuted = monitorMute.current;
      let st = useEditorStore.getState();
      let jumped = false;

      const meter = st.isPlaying && !st.isExporting ? meterRef.current : null;
      if (meter) meter.begin(now);
      else if (meterRef.current) meterRef.current.pause();

      // Skip all preview GPU compositor work while an export is rendering!
      if (st.isExporting) {
        transport.reset();
        rafId = requestAnimationFrame(tick);
        return;
      }

      let tMs = getPlayheadMs();

      if (cachedAssetsRef !== st.assets) {
        cachedAssetsRef = st.assets;
        cachedAssetMap = new Map(st.assets.map((a) => [a.id, a]));
      }
      if (cachedTracksRef !== st.tracks) {
        cachedTracksRef = st.tracks;
        cachedTrackMap = new Map(st.tracks.map((tr) => [tr.id, tr]));
        cachedAudioCrossfades = detectAudioCrossfades(st.clips, st.tracks);
      }
      if (cachedClipsRef !== st.clips) {
        cachedClipsRef = st.clips;
        const outMap = new Map<string, ReturnType<typeof findOutgoingTransitionTail>>();
        const prevMap = new Map<string, TimelineClip | null>();
        for (const c of st.clips) {
          if (c.kind !== 'video' && c.kind !== 'audio') continue;
          outMap.set(c.id, findOutgoingTransitionTail(c, st.clips));
          prevMap.set(
            c.id,
            c.transitionIn && c.transitionIn.type !== 'none' ? findAdjacentPrevClip(c, st.clips) : null
          );
        }
        cachedOutgoingTailMap = outMap;
        cachedAdjacentPrevMap = prevMap;
        cachedAudioCrossfades = detectAudioCrossfades(st.clips, st.tracks);
      }
      const trackMap = cachedTrackMap;
      const assetMap = cachedAssetMap;
      const audioCrossfades = cachedAudioCrossfades;
      const poolKeyMap = mediaPoolKeyRef.current;

      if (st.isPlaying) {
        if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
          audioCtxRef.current.resume().catch(() => {});
        }
        const loop: [number, number] | undefined = st.loopInOut && st.inPointMs !== null && st.outPointMs !== null
          ? [st.inPointMs, st.outPointMs] : undefined;
        const step = transport.advance(now, tMs, st.playbackRate, st.getTimelineDurationMs(), loop);
        tMs = step.time;
        jumped = step.jump;
        setPlayheadClock(tMs);
        if (step.stop) {
          st.setIsPlaying(false);
          st = useEditorStore.getState();
        }
      } else {
        transport.reset();
      }

      syncPreviewWindowRef.current?.(tMs, jumped);
      const anySoloAudio = st.tracks.some((tr) => tr.type !== 'text' && tr.solo);

      // Update the master bus only when a control changes.
      if (masterBusRef.current) {
        const mb = masterBusRef.current;
        const ma = st.masterAudio;
        const activeMaster = ma && ma.enabled;
        setSmoothParam(mb.input.gain, masterMuted ? 0 : Math.max(0, Math.min(2, activeMaster ? ma.masterVolume : 1)));
        setSmoothParam(mb.subBass.gain, activeMaster ? ma.eqSubBass : 0);
        setSmoothParam(mb.presence.gain, activeMaster ? ma.eqPresence : 0);
        setSmoothParam(mb.air.gain, activeMaster ? ma.eqAir : 0);
        setSmoothParam(mb.limiter.ratio, activeMaster && ma.truePeakLimiter ? 20 : 1);
      }

      // Compute smooth sidechain speech envelope for any track with autoDuck enabled
      const anyDuckTrack = st.tracks.some((tr) => tr.autoDuck && !tr.muted);
      if (st.isPlaying && anyDuckTrack) {
        const rawSpeech = evaluateSpeechActivityAt(tMs, st.clips, st.tracks, assetMap);
        const curEnv = duckEnvelopeRef.current;
        // Fast attack (ducks down quickly when speech starts), gentle musical release
        const coeff = rawSpeech > curEnv ? 0.35 : 0.08;
        duckEnvelopeRef.current = curEnv + (rawSpeech - curEnv) * coeff;
      } else {
        duckEnvelopeRef.current *= 0.85;
      }

      interface ActiveMediaDrive {
        clip: TimelineClip;
        poolKey: string;
        muted: boolean;
        fadeGain: number;
        trackVol: number;
        trackPan: number;
        expectedSrcSec: number;
        targetRate: number;
        inVisualOnlyTail: boolean;
        isMasterClock: boolean;
      }

      const activeVidByPool = new Map<string, ActiveMediaDrive>();
      const upcomingVidByPool = new Map<string, number>();
      const activeAudByPool = new Map<string, ActiveMediaDrive>();
      const upcomingAudByPool = new Map<string, number>();

      for (const clip of st.clips) {
        if (clip.kind !== 'video' && clip.kind !== 'audio') continue;
        const track = trackMap.get(clip.trackId);
        const poolKey = poolKeyMap.get(clip.id) ?? clip.id;
        const outTail = cachedOutgoingTailMap.get(clip.id) ?? null;
        const effEndMs = clip.timelineStartMs + clip.durationMs + (outTail ? outTail.durationMs : 0);
        const inRange = !clip.disabled && tMs >= clip.timelineStartMs && tMs < effEndMs;
        const inVisualOnlyTail = Boolean(outTail && tMs >= clip.timelineStartMs + clip.durationMs && tMs < effEndMs);

        // Pre-warm upcoming non-continuous clips within 1800ms of entering playhead (zero black flash on fast montage cuts)
        if (!inRange && !clip.disabled && st.isPlaying && clip.timelineStartMs > tMs && clip.timelineStartMs - tMs <= 1800) {
          const targetMap = clip.kind === 'video' ? upcomingVidByPool : upcomingAudByPool;
          if (!targetMap.has(poolKey)) {
            targetMap.set(poolKey, Math.max(0, clip.sourceStartMs / 1000));
          }
        }

        if (!inRange && !beforeVideoPoolRef.current.has(clip.id)) continue;
        const bladeSeamOut = Boolean(outTail && isContinuousBladeSeam(clip, outTail.nextClip));
        const prevClip = cachedAdjacentPrevMap.get(clip.id) ?? null;
        const bladeSeamIn = Boolean(prevClip && isContinuousBladeSeam(prevClip, clip));

        const clipPosMs = Math.max(0, tMs - clip.timelineStartMs);
        const hasSpeedCurve = Boolean(clip.speedCurve && clip.speedCurve !== 'none');
        const clipU = clip.durationMs > 0 ? Math.max(0, Math.min(1, clipPosMs / clip.durationMs)) : 0;
        const mappedPosMs = hasSpeedCurve
          ? mapTimelineToSourceProgress(clipU, clip.speedCurve, clip.curveWindow, clip.speedCurvePoints) * clip.durationMs
          : clipPosMs;
        const curveRateMul = hasSpeedCurve
          ? getSpeedCurveRate(clipU, clip.speedCurve, clip.curveWindow, clip.speedCurvePoints)
          : 1;
        const rawSrcMs = clip.sourceStartMs + mappedPosMs * clip.speed;
        const loopSpanMs = Math.max(100, clip.sourceDurationMs || 1000);
        const expectedSrcSec = Math.max(
          0,
          (clip.loop && (clip.kind === 'video' || clip.kind === 'audio') ? rawSrcMs % loopSpanMs : rawSrcMs) / 1000
        );
        const autoIn = clip.kind === 'audio' && audioCrossfades.some(x => x.inClipId === clip.id);
        const autoOut = clip.kind === 'audio' && audioCrossfades.some(x => x.outClipId === clip.id);
        let fadeGain = computeFadeGain(clipPosMs, clip.durationMs, autoIn ? 0 : clip.fadeInMs, autoOut ? 0 : clip.fadeOutMs);
        // Smooth constant-power audio crossfade ONLY between two DIFFERENT clips —
        // on a continuous blade-split seam, hand off audio cleanly with zero overlap/echo/delay!
        if (inVisualOnlyTail && outTail) {
          if (bladeSeamOut) {
            fadeGain = 0;
          } else {
            const u = Math.max(0, Math.min(1, (tMs - (clip.timelineStartMs + clip.durationMs)) / Math.max(1, outTail.durationMs)));
            fadeGain *= Math.cos(u * Math.PI * 0.5);
          }
        } else if (
          !bladeSeamIn &&
          clip.transitionIn &&
          clip.transitionIn.type !== 'none' &&
          clip.transitionIn.durationMs > 30
        ) {
          const trDur = Math.max(40, Math.min(clip.durationMs * 0.85, clip.transitionIn.durationMs));
          if (clipPosMs < trDur) {
            const u = Math.max(0, Math.min(1, clipPosMs / trDur));
            fadeGain *= Math.sin(u * Math.PI * 0.5);
          }
        }
        // Automatic Equal-Power Audio Crossfade when overlapping on same track or across M1/M2
        if (clip.kind === 'audio' && audioCrossfades.length > 0) {
          fadeGain *= evaluateAudioCrossfadeGain(clip.id, tMs, audioCrossfades);
        }
        // Live Sidechain Auto-Ducking when Dialogue / Speech is active
        if (track?.autoDuck && duckEnvelopeRef.current > 0.005) {
          const duckTargetGain = dbToLinear(track.duckAmountDb ?? -10);
          fadeGain *= 1 - (1 - duckTargetGain) * duckEnvelopeRef.current;
        }
        const trackVol = track?.volume ?? 1;
        const trackPan = track?.pan ?? 0;
        const soloBlocked = anySoloAudio && !track?.solo;
        const muted = masterMuted || Boolean(track?.muted || clip.muted || clip.disabled || soloBlocked);
        const targetRate = Math.max(0.25, Math.min(8, clip.speed * curveRateMul * Math.abs(st.playbackRate)));

        if (clip.kind === 'video') {
          if (inRange && !track?.hidden) {
            const existing = activeVidByPool.get(poolKey);
            // Prefer the clip inside its main range over a shared blade-seam sibling's visual-only tail
            if (!existing || (existing.inVisualOnlyTail && !inVisualOnlyTail)) {
              activeVidByPool.set(poolKey, {
                clip,
                poolKey,
                muted,
                fadeGain,
                trackVol,
                trackPan,
                expectedSrcSec,
                targetRate,
                inVisualOnlyTail,
                isMasterClock: false,
              });
            }
          }

          // Keep synced Original (Before) video locked in time during Before/After Compare
          const bvid = beforeVideoPoolRef.current.get(clip.id);
          if (bvid) {
            bvid.muted = true;
            if (Math.abs(bvid.playbackRate - targetRate) > 0.01) bvid.playbackRate = targetRate;
            if (st.beforeAfterEnabled && inRange && !track?.hidden) {
              if (bvid.readyState >= 1) {
                const bClamped = Number.isFinite(bvid.duration)
                  ? Math.min(Math.max(0, bvid.duration - 0.005), expectedSrcSec)
                  : expectedSrcSec;
                const bDrift = Math.abs(bvid.currentTime - bClamped);
                if (bDrift > (st.isPlaying ? 0.14 : 0.004) && !bvid.seeking) {
                  try {
                    bvid.currentTime = bClamped;
                  } catch {
                    // ignore
                  }
                }
              }
              if (st.isPlaying && bvid.paused && bvid.readyState >= 2) bvid.play().catch(() => {});
              else if (!st.isPlaying && !bvid.paused) bvid.pause();
            } else if (!bvid.paused) {
              bvid.pause();
            }
          }
        } else if (clip.kind === 'audio') {
          // Keep muted in-range audio clips silently phase-locked so live Mute/Solo toggles have zero seek dropout!
          if (inRange) {
            const existing = activeAudByPool.get(poolKey);
            if (!existing || (existing.inVisualOnlyTail && !inVisualOnlyTail)) {
              activeAudByPool.set(poolKey, {
                clip,
                poolKey,
                muted,
                fadeGain,
                trackVol,
                trackPan,
                expectedSrcSec,
                targetRate,
                inVisualOnlyTail,
                isMasterClock: false,
              });
            }
          }
        }
      }

      // Drive each unique pooled <video> element ONCE per tick with tight multi-track PLL phase-lock
      for (const [poolKey, vid] of videoPoolRef.current.entries()) {
        const drive = activeVidByPool.get(poolKey);
        if (drive) {
          if (meter && drive.clip.assetId) {
            const source = assetMap.get(drive.clip.assetId);
            if (source) meter.sample(vid,source,drive.expectedSrcSec,now);
          }
          const volume = evaluateClipVolume(drive.clip, tMs) * drive.trackVol * drive.fadeGain;
          const audible = st.isPlaying && !drive.muted && volume > 0 &&
            Boolean(drive.clip.assetId && assetMap.get(drive.clip.assetId)?.hasAudio);
          const hasWebAudio = audioNodesRef.current.has(poolKey) ||
            (audible && Boolean(ensureWebAudioChain(poolKey, vid)));
          const wantPitchLock = drive.clip.pitchLock !== false;
          if ('preservesPitch' in vid && (vid as HTMLVideoElement & { preservesPitch?: boolean }).preservesPitch !== wantPitchLock) {
            (vid as HTMLVideoElement & { preservesPitch?: boolean }).preservesPitch = wantPitchLock;
          }
          const wantLoop = Boolean(drive.clip.loop);
          if (vid.loop !== wantLoop) vid.loop = wantLoop;
          vid.muted = !hasWebAudio && !audible;
          if (!hasWebAudio) vid.volume = Math.max(0, Math.min(1, volume));
          else applyAudioNodes(poolKey, drive.clip, !st.isPlaying || drive.muted, drive.fadeGain, drive.trackVol, drive.trackPan);

          let effectiveRate = drive.targetRate;
          if (vid.readyState >= 1) {
            const clampedSec = Number.isFinite(vid.duration)
              ? Math.min(Math.max(0, vid.duration - 0.005), drive.expectedSrcSec)
              : drive.expectedSrcSec;
            const signedDrift = clampedSec - vid.currentTime;
            const absDrift = Math.abs(signedDrift);

            if (!st.isPlaying || st.playbackRate <= 0 || jumped) {
              startupSeeks.delete(vid);
              lastCorrectionAt.delete(vid);
              // 4ms paused tolerance guarantees instant 1-frame stepping at 24/30/60/120fps
              if (absDrift > 0.004 && !vid.seeking) {
                try {
                  vid.currentTime = clampedSec;
                } catch {
                  // ignore
                }
              }
            } else if (vid.paused) {
              // Give a seek already in flight time to produce a frame. A late start gets one
              // correction before playback can begin, even as the timeline clock moves on.
              if (vid.seeking) startupSeeks.add(vid);
              if (absDrift > 0.12 && !vid.seeking && vid.readyState >= 2 && !startupSeeks.has(vid)) {
                startupSeeks.add(vid);
                lastCorrectionAt.set(vid, now);
                try {
                  vid.currentTime = clampedSec;
                } catch {
                  // ignore
                }
              }
            } else if (!vid.seeking && vid.readyState >= 2) {
              if (absDrift > 0.36 && now - (lastCorrectionAt.get(vid) ?? -Infinity) >= 750) {
                lastCorrectionAt.set(vid, now);
                try {
                  vid.currentTime = clampedSec;
                } catch {
                  // ignore
                }
              } else if (absDrift > 0.02) {
                const pllNudge = Math.max(-0.08, Math.min(0.08, signedDrift * 0.75));
                effectiveRate = Math.max(0.25, Math.min(4, drive.targetRate * (1 + pllNudge)));
              }
            }
          }

          if (Math.abs(vid.playbackRate - effectiveRate) > 0.008) {
            vid.playbackRate = effectiveRate;
          }
          const nearEnd = Number.isFinite(vid.duration) && drive.expectedSrcSec >= vid.duration - 0.025;
          if (st.isPlaying && st.playbackRate > 0 && vid.paused && !vid.ended && !nearEnd && vid.readyState >= 2 && !vid.seeking) {
            lastCorrectionAt.set(vid, now);
            vid.play().catch(() => {});
          } else if ((!st.isPlaying || st.playbackRate < 0) && !vid.paused) {
            vid.pause();
          }
        } else {
          startupSeeks.delete(vid);
          lastCorrectionAt.delete(vid);
          if (!vid.paused) vid.pause();
          const chain = audioNodesRef.current.get(poolKey);
          if (chain) {
            setSmoothParam(chain.gain.gain, 0, 0.008);
          } else {
            vid.muted = true;
          }
          // Pre-park upcoming non-continuous video element so it's warm before playhead arrives
          const upcomingSec = upcomingVidByPool.get(poolKey);
          if (upcomingSec !== undefined && vid.readyState >= 1 && !vid.seeking && Math.abs(vid.currentTime - upcomingSec) > 0.04) {
            try {
              vid.currentTime = upcomingSec;
            } catch {
              // ignore
            }
          }
        }
      }

      // Keep audio playing continuously across slow renders and blade seams.
      for (const [poolKey, aud] of audioPoolRef.current.entries()) {
        const drive = activeAudByPool.get(poolKey);
        const hasWebAudio = audioNodesRef.current.has(poolKey);
        if (drive) {
          const clampedSec =
            aud.readyState >= 1 && Number.isFinite(aud.duration)
              ? Math.min(Math.max(0, aud.duration - 0.001), drive.expectedSrcSec)
              : drive.expectedSrcSec;
          const absDrift = Math.abs(clampedSec - aud.currentTime);

          if (!st.isPlaying || st.playbackRate <= 0) {
            followers.delete(aud);
            if (!aud.paused) aud.pause();
            if (hasWebAudio) {
              const chain = audioNodesRef.current.get(poolKey);
              if (chain) setSmoothParam(chain.gain.gain, 0, 0.008);
            } else {
              aud.muted = true;
            }
            // Keep paused audio pre-seeked to the playhead so hitting Play from anywhere starts immediately in sync!
            if (aud.readyState >= 1 && absDrift > 0.04 && !aud.seeking) {
              try {
                aud.currentTime = clampedSec;
              } catch {
                // ignore
              }
            }
          } else {
            const wantPitchLock = drive.clip.pitchLock !== false;
            if ('preservesPitch' in aud && (aud as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch !== wantPitchLock) {
              (aud as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = wantPitchLock;
            }
            const wantAudLoop = Boolean(drive.clip.loop);
            if (aud.loop !== wantAudLoop) aud.loop = wantAudLoop;
            aud.muted = hasWebAudio ? false : drive.muted;
            if (!hasWebAudio) aud.volume = Math.max(0, Math.min(1, evaluateClipVolume(drive.clip, tMs) * drive.trackVol * drive.fadeGain));
            else applyAudioNodes(poolKey, drive.clip, drive.muted, drive.fadeGain, drive.trackVol, drive.trackPan);

            let follower = followers.get(aud);
            if (!follower) {
              follower = new AudioFollower();
              followers.set(aud, follower);
            }
            follower.drive(aud, clampedSec, drive.targetRate, now, jumped);
          }
        } else {
          followers.delete(aud);
          if (!aud.paused) aud.pause();
          if (hasWebAudio) {
            const chain = audioNodesRef.current.get(poolKey);
            if (chain) setSmoothParam(chain.gain.gain, 0, 0.008);
          } else {
            aud.muted = true;
          }
          const upcomingSec = upcomingAudByPool.get(poolKey);
          if (upcomingSec !== undefined && aud.readyState >= 1 && !aud.seeking && Math.abs(aud.currentTime - upcomingSec) > 0.04) {
            try {
              aud.currentTime = upcomingSec;
            } catch {
              // ignore
            }
          }
        }
      }

      // Push real-time post-master stereo peak/RMS/LUFS telemetry to AudioMeter
      if (st.isPlaying && masterBusRef.current && audioCtxRef.current?.state === 'running') {
        const mb = masterBusRef.current;
        mb.analyserL.getFloatTimeDomainData(mb.bufL);
        mb.analyserR.getFloatTimeDomainData(mb.bufR);
        let pkL = 0;
        let pkR = 0;
        let sqL = 0;
        let sqR = 0;
        const len = mb.bufL.length;
        for (let i = 0; i < len; i++) {
          const sL = mb.bufL[i];
          const sR = mb.bufR[i];
          const aL = Math.abs(sL);
          const aR = Math.abs(sR);
          if (aL > pkL) pkL = aL;
          if (aR > pkR) pkR = aR;
          sqL += sL * sL;
          sqR += sR * sR;
        }
        pushLiveAudioTelemetry(pkL, pkR, Math.sqrt(sqL / len), Math.sqrt(sqR / len));
      } else {
        clearLiveAudioTelemetry();
      }

      const canvas = canvasRef.current;
      // A music-only timeline has a static monitor. Repaint on changes or hover.
      const blankKey = canvas && st.isPlaying && !getHoverPreview() && st.clips.every(c => c.kind === 'audio')
        ? [canvas.width, canvas.height, st.bgColor, st.showSafeZones, st.showGrid, st.aspectRatio].join('|') : '';
      const skipDraw = blankKey && blankKey === blankFrameKey;
      blankFrameKey = blankKey;
      if (canvas && !skipDraw) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          // Only update anti-flicker frame cache while paused or every 300ms (eliminates 60fps double-draw!)
          const shouldCache = !st.isPlaying || now - lastCacheSnapshotTs > 300;
          if (shouldCache) lastCacheSnapshotTs = now;

          const drawStarted = meter ? performance.now() : 0;
          const { selectedRect: rect } = renderCompositeFrame({
            ctx,
            width: canvas.width,
            height: canvas.height,
            bgColor: st.bgColor,
            timeMs: tMs,
            tracks: st.tracks,
            clips: st.clips,
            assets: st.assets,
            selectedClipId: st.selectedClipId,
            showSafeZones: st.showSafeZones,
            showGrid: st.showGrid,
            beforeAfterEnabled: st.beforeAfterEnabled,
            beforeAfterPos: st.beforeAfterPos,
            aspectRatio: st.aspectRatio,
            snapCrosshair: snapCrossRef.current,
            videoElements: clipVideoMapRef.current,
            frameCache: frameCacheRef.current,
            beforeVideoElements: beforeVideoPoolRef.current,
            beforeFrameCache: beforeFrameCacheRef.current,
            imageElements: imagePoolRef.current,
            allowCacheUpdate: shouldCache,
            hoverPreview: getHoverPreview(),
            hoverMediaEl: hoverMediaActiveRef.current,
            nowMs: now,
          });

          if (st.showScopes && now - lastScopeSyncRef.current > 120) {
            lastScopeSyncRef.current = now;
            const measured = analyzeCanvasExposure(canvas);
            if (measured) setScopeStats(measured);
          }
          if (st.showZebras) {
            drawZebrasOverlay(ctx, canvas.width, canvas.height, now);
          }

          if (meter) meter.measureDraw(performance.now() - drawStarted);
          if (!st.isPlaying && now - lastOverlaySync > 80) {
            lastOverlaySync = now;
            setSelectedRect((prev) => {
              if (!rect && !prev) return prev;
              if (
                rect &&
                prev &&
                Math.abs(rect.cx - prev.cx) < 0.002 &&
                Math.abs(rect.cy - prev.cy) < 0.002 &&
                Math.abs(rect.w - prev.w) < 0.002 &&
                Math.abs(rect.h - prev.h) < 0.002 &&
                JSON.stringify(rect.source) === JSON.stringify(prev.source)
              ) {
                return prev;
              }
              return rect;
            });
          }
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      for (const v of videoPoolRef.current.values()) v.pause();
      for (const bv of beforeVideoPoolRef.current.values()) bv.pause();
      for (const a of audioPoolRef.current.values()) a.pause();
    };
  }, []);

  const startMoveOverlay = (e: React.PointerEvent) => {
    if (!selectedClip || selectedClip.kind === 'audio') return;
    e.stopPropagation();
    commitHistorySnapshot();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = selectedClip.transform.x;
    const origY =
      selectedClip.kind === 'text' && selectedClip.textStyle
        ? Math.max(0.04, Math.min(0.96, selectedClip.textStyle.yPos + (selectedClip.transform.y || 0) * 0.5))
        : selectedClip.transform.y;
    const isText = selectedClip.kind === 'text';

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / (rect.width / 2);
      const dy = (ev.clientY - startY) / (rect.height / 2);
      let nx = Math.max(-1.4, Math.min(1.4, origX + dx));
      let snapX = false;
      if (Math.abs(nx) < 0.03) {
        nx = 0;
        snapX = true;
      }

      if (isText) {
        // Magnetic Safe-Zone & Center Guides (x: 0, -0.78, +0.78; yPos: 0.12, 0.50, 0.86)
        if (!snapX && Math.abs(nx + 0.78) < 0.04) {
          nx = -0.78;
          snapX = true;
        } else if (!snapX && Math.abs(nx - 0.78) < 0.04) {
          nx = 0.78;
          snapX = true;
        }
        let ny = Math.max(0.06, Math.min(0.94, origY + dy / 2));
        let snapY = false;
        for (const anchorY of [0.12, 0.5, 0.86]) {
          if (Math.abs(ny - anchorY) < 0.022) {
            ny = anchorY;
            snapY = true;
            break;
          }
        }
        snapCrossRef.current = { x: snapX, y: snapY };
        updateSelectedTransform({ x: nx, y: 0 });
        updateSelectedTextStyle({ yPos: ny });
      } else {
        let ny = Math.max(-1.4, Math.min(1.4, origY + dy));
        let snapY = false;
        if (Math.abs(ny) < 0.03) {
          ny = 0;
          snapY = true;
        }
        snapCrossRef.current = { x: snapX, y: snapY };
        updateSelectedTransform({ x: nx, y: ny });
      }
    };

    const onUp = () => {
      snapCrossRef.current = { x: false, y: false };
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startScaleHandle = (e: React.PointerEvent) => {
    if (!selectedClip || selectedClip.kind === 'audio') return;
    e.stopPropagation();
    commitHistorySnapshot();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cxPx = rect.left + (selectedRect ? selectedRect.cx : 0.5 + selectedClip.transform.x * 0.5) * rect.width;
    const cyPx = rect.top + (selectedRect ? selectedRect.cy : 0.5 + selectedClip.transform.y * 0.5) * rect.height;
    const origDist = Math.max(16, Math.hypot(e.clientX - cxPx, e.clientY - cyPx));
    const origScale = selectedClip.transform.scale;
    const origBoxX = selectedClip.transform.boxScaleX;
    const origBoxY = selectedClip.transform.boxScaleY;

    const onMove = (ev: PointerEvent) => {
      const curDist = Math.max(8, Math.hypot(ev.clientX - cxPx, ev.clientY - cyPx));
      const factor = curDist / origDist;
      const nextScale = Math.max(0.12, Math.min(2.5, Math.round(origScale * factor * 100) / 100));
      if (origBoxX !== undefined || origBoxY !== undefined) {
        const baseX = origBoxX ?? origScale;
        const baseY = origBoxY ?? origScale;
        updateSelectedTransform({
          scale: nextScale,
          boxScaleX: Math.max(0.1, Math.min(2.5, Math.round(baseX * factor * 100) / 100)),
          boxScaleY: Math.max(0.1, Math.min(2.5, Math.round(baseY * factor * 100) / 100)),
        });
      } else {
        updateSelectedTransform({ scale: nextScale });
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Edge Resize Handles (Top-Middle, Bottom-Middle, Left-Middle, Right-Middle) — anchors opposite edge cleanly!
  const startEdgeResizeHandle = (edge: 'top' | 'bottom' | 'left' | 'right') => (e: React.PointerEvent) => {
    if (!selectedClip || (selectedClip.kind !== 'video' && selectedClip.kind !== 'image')) return;
    e.stopPropagation();
    commitHistorySnapshot();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;

    const initW = selectedRect ? selectedRect.w : selectedClip.transform.boxScaleX ?? selectedClip.transform.scale;
    const initH = selectedRect ? selectedRect.h : selectedClip.transform.boxScaleY ?? selectedClip.transform.scale;
    const initCx = selectedRect ? selectedRect.cx : 0.5 + selectedClip.transform.x * 0.5;
    const initCy = selectedRect ? selectedRect.cy : 0.5 + selectedClip.transform.y * 0.5;
    const origTop = initCy - initH / 2;
    const origBot = initCy + initH / 2;
    const origLeft = initCx - initW / 2;
    const origRight = initCx + initW / 2;

    const onMove = (ev: PointerEvent) => {
      const dxNorm = (ev.clientX - startX) / Math.max(1, rect.width);
      const dyNorm = (ev.clientY - startY) / Math.max(1, rect.height);

      if (edge === 'top') {
        const nextTop = Math.max(-0.5, Math.min(origBot - 0.08, origTop + dyNorm));
        const nextH = Math.max(0.08, Math.min(2.5, origBot - nextTop));
        const nextCy = origBot - nextH / 2;
        updateClipTransform(selectedClip.id, {
          fit: 'cover',
          boxScaleX: Math.round(initW * 1000) / 1000,
          boxScaleY: Math.round(nextH * 1000) / 1000,
          y: Math.round((nextCy - 0.5) * 2000) / 1000,
        });
      } else if (edge === 'bottom') {
        const nextBot = Math.min(1.5, Math.max(origTop + 0.08, origBot + dyNorm));
        const nextH = Math.max(0.08, Math.min(2.5, nextBot - origTop));
        const nextCy = origTop + nextH / 2;
        updateClipTransform(selectedClip.id, {
          fit: 'cover',
          boxScaleX: Math.round(initW * 1000) / 1000,
          boxScaleY: Math.round(nextH * 1000) / 1000,
          y: Math.round((nextCy - 0.5) * 2000) / 1000,
        });
      } else if (edge === 'left') {
        const nextLeft = Math.max(-0.5, Math.min(origRight - 0.08, origLeft + dxNorm));
        const nextW = Math.max(0.08, Math.min(2.5, origRight - nextLeft));
        const nextCx = origRight - nextW / 2;
        updateClipTransform(selectedClip.id, {
          fit: 'cover',
          boxScaleX: Math.round(nextW * 1000) / 1000,
          boxScaleY: Math.round(initH * 1000) / 1000,
          x: Math.round((nextCx - 0.5) * 2000) / 1000,
        });
      } else {
        const nextRight = Math.min(1.5, Math.max(origLeft + 0.08, origRight + dxNorm));
        const nextW = Math.max(0.08, Math.min(2.5, nextRight - origLeft));
        const nextCx = origLeft + nextW / 2;
        updateClipTransform(selectedClip.id, {
          fit: 'cover',
          boxScaleX: Math.round(nextW * 1000) / 1000,
          boxScaleY: Math.round(initH * 1000) / 1000,
          x: Math.round((nextCx - 0.5) * 2000) / 1000,
        });
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startWipeDrag = (e: React.PointerEvent) => {
    e.stopPropagation();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const onMove = (ev: PointerEvent) => {
      setBeforeAfterPos((ev.clientX - rect.left) / rect.width);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const toggleFullscreen = () => {
    if (!stageRef.current) return;
    if (!document.fullscreenElement) {
      stageRef.current.requestFullscreen?.().then(() => setIsFullscreen(true)).catch(() => {});
    } else {
      document.exitFullscreen?.().then(() => setIsFullscreen(false)).catch(() => {});
    }
  };

  // Bulletproof ShutDaCut MCP vision capture (`capture_monitor_frame`):
  // Explicitly awaits active <video> `seeked` events + forces a synchronous composite paint commit
  // (eliminating 1-frame seek lag AND background-tab rAF throttling!).
  useEffect(() => {
    const onCapture = async (ev: Event) => {
      const custom = ev as CustomEvent<{
        timeMs?: number;
        skipPng?: boolean;
        resolve: (val: {
          dataUrl: string;
          width: number;
          height: number;
          blank?: boolean;
          exposure?: ExposureStats | null;
        } | null) => void;
      }>;
      const canvas = canvasRef.current;
      if (!canvas) {
        custom.detail?.resolve(null);
        return;
      }

      const st = useEditorStore.getState();
      const targetMs = typeof custom.detail?.timeMs === 'number' ? Math.max(0, custom.detail.timeMs) : getPlayheadMs();
      setPlayheadClock(targetMs);
      syncPreviewWindowRef.current?.(targetMs, true);

      // A distant jump can allocate a new decoder. Wait for metadata and the requested frame.
      const seekFrame = (vid: HTMLVideoElement, expectedSec: number) => new Promise<void>((resolve) => {
        const events = ['loadedmetadata', 'loadeddata', 'seeked'];
        let requested = false;
        const finish = () => {
          window.clearTimeout(timeout);
          for (const event of events) vid.removeEventListener(event, advance);
          vid.removeEventListener('error', finish);
          resolve();
        };
        const advance = () => {
          if (vid.error) return finish();
          if (vid.readyState < 1 || vid.seeking) return;
          const target = Number.isFinite(vid.duration)
            ? Math.min(Math.max(0, vid.duration - 0.005), expectedSec)
            : expectedSec;
          if (!requested && Math.abs(vid.currentTime - target) > 0.008) {
            requested = true;
            try {
              vid.currentTime = target;
            } catch {
              finish();
            }
          } else if (vid.readyState >= 2) {
            finish();
          }
        };
        const timeout = window.setTimeout(finish, 1_200);
        for (const event of events) vid.addEventListener(event, advance);
        vid.addEventListener('error', finish, { once: true });
        advance();
      });
      const seekPromises: Promise<void>[] = [];
      const queuedVideos = new Set<HTMLVideoElement>();
      const queueFrame = (vid: HTMLVideoElement | undefined, expectedSec: number) => {
        if (!vid || queuedVideos.has(vid)) return;
        queuedVideos.add(vid);
        seekPromises.push(seekFrame(vid, expectedSec));
      };
      for (const clip of st.clips) {
        if (clip.kind !== 'video' || clip.disabled) continue;
        if (targetMs < clip.timelineStartMs || targetMs >= clip.timelineStartMs + clip.durationMs) continue;
        const localMs = Math.max(0, targetMs - clip.timelineStartMs);
        const curveTimeMs = clip.speedCurve && clip.speedCurve !== 'none' && clip.durationMs > 0
          ? mapTimelineToSourceProgress(localMs / clip.durationMs, clip.speedCurve, clip.curveWindow, clip.speedCurvePoints) * clip.durationMs
          : localMs;
        const expectedSec = Math.max(0, (clip.sourceStartMs + curveTimeMs * clip.speed) / 1000);
        queueFrame(clipVideoMapRef.current.get(clip.id), expectedSec);
        queueFrame(beforeVideoPoolRef.current.get(clip.id), expectedSec);
      }
      if (seekPromises.length > 0) {
        await Promise.all(seekPromises);
      }

      // Synchronously paint the exact target frame onto the Cinema Monitor canvas
      const ctx = canvas.getContext('2d');
      if (ctx) {
        renderCompositeFrame({
          ctx,
          width: canvas.width,
          height: canvas.height,
          bgColor: st.bgColor,
          timeMs: targetMs,
          tracks: st.tracks,
          clips: st.clips,
          assets: st.assets,
          selectedClipId: null,
          showSafeZones: false,
          showGrid: false,
          beforeAfterEnabled: st.beforeAfterEnabled,
          beforeAfterPos: st.beforeAfterPos,
          aspectRatio: st.aspectRatio,
          snapCrosshair: { x: false, y: false },
          videoElements: clipVideoMapRef.current,
          frameCache: frameCacheRef.current,
          beforeVideoElements: beforeVideoPoolRef.current,
          beforeFrameCache: beforeFrameCacheRef.current,
          imageElements: imagePoolRef.current,
          allowCacheUpdate: true,
          hoverPreview: null,
          hoverMediaEl: null,
          nowMs: performance.now(),
        });
      }

      // Check if canvas pixels are non-blank (detects hidden/minimized GPU surface occlusion)
      let isBlank = false;
      try {
        if (ctx) {
          const sample = ctx.getImageData(
            Math.floor(canvas.width * 0.25),
            Math.floor(canvas.height * 0.25),
            Math.max(4, Math.floor(canvas.width * 0.5)),
            4
          ).data;
          let maxLum = 0;
          for (let i = 0; i < sample.length; i += 16) {
            const lum = sample[i] + sample[i + 1] + sample[i + 2];
            if (lum > maxLum) maxLum = lum;
          }
          isBlank = maxLum < 18 && st.clips.some((c) => c.kind === 'video' && !c.disabled && targetMs >= c.timelineStartMs && targetMs < c.timelineStartMs + c.durationMs);
        }
      } catch {
        // ignore readback errors
      }

      try {
        const exposure = analyzeCanvasExposure(canvas);
        custom.detail?.resolve({
          dataUrl: custom.detail?.skipPng ? '' : canvas.toDataURL('image/png'),
          width: canvas.width,
          height: canvas.height,
          blank: isBlank,
          exposure,
        });
      } catch {
        custom.detail?.resolve(null);
      }
    };
    window.addEventListener('shutdacut:mcp-capture-frame', onCapture);
    return () => window.removeEventListener('shutdacut:mcp-capture-frame', onCapture);
  }, []);

  useEffect(() => {
    registerMonitorPosterCanvas(canvasRef.current);
    return () => registerMonitorPosterCanvas(null);
  }, []);

  const handleSaveSnapshot = async () => {
    const canvas = canvasRef.current;
    if (!canvas || clips.length === 0) {
      pushToast('Add a clip to save a frame snapshot', 'info');
      return;
    }
    try {
      const dataUrl = canvas.toDataURL('image/png');
      const stamp = formatTimecode(getPlayheadMs()).replace(/[:.]/g, '-');
      const base = `${(projectName || 'ShutDaCut').replace(/[^a-zA-Z0-9-_]/g, '_')}_${stamp}`;
      if (window.shutdacut) {
        const saved = await window.shutdacut.saveSnapshotPng(dataUrl, base, currentProjectRef());
        if (saved) pushToast('Saved PNG frame snapshot!', 'success');
      } else {
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = `${base}.png`;
        a.click();
        pushToast('Downloaded PNG snapshot', 'success');
      }
    } catch (err) {
      pushToast(`Snapshot failed: ${String(err)}`, 'error');
    }
  };

  // Compute exact fitted pixel box inside the Cinema Monitor so video ALWAYS fills cleanly!
  const targetRatio = dims.width / dims.height;
  let dispW = viewportSize.w;
  let dispH = dispW / targetRatio;
  if (dispH > viewportSize.h) {
    dispH = viewportSize.h;
    dispW = dispH * targetRatio;
  }
  const zoomMul =
    monitorZoom === 'fit' ? 1 : monitorZoom === '50' ? 0.5 : monitorZoom === '100' ? 1 : 1.5;
  const finalW = Math.max(120, Math.round(dispW * zoomMul));
  const finalH = Math.max(120, Math.round(dispH * zoomMul));

  // Respect user's Playback Quality choice (540p Fast / 1080p HD / 4K Full) & native 4K project dimensions
  const baseW = nativeWidth >= dims.width && Math.abs(nativeWidth / Math.max(1, nativeHeight) - targetRatio) < 0.05 ? nativeWidth : dims.width;
  const baseH = nativeWidth >= dims.width && Math.abs(nativeWidth / Math.max(1, nativeHeight) - targetRatio) < 0.05 ? nativeHeight : dims.height;
  const maxLongEdge =
    monitorQuality === '4k'
      ? 3840
      : monitorQuality === '1080p' || beforeAfterEnabled || monitorZoom === '150'
        ? 1920
        : 960;
  const previewScale = Math.min(1, maxLongEdge / Math.max(baseW, baseH));
  const canvasW = Math.round((baseW * previewScale) / 2) * 2;
  const canvasH = Math.round((baseH * previewScale) / 2) * 2;

  // Dynamic Before/After compare metadata (Original vs AI Upscaled, Raw vs Graded, or No-Diff hint)
  const compareTargetClip =
    (selectedClip && (selectedClip.kind === 'video' || selectedClip.kind === 'image')
      ? selectedClip
      : clips.find((c) => !c.disabled && (c.kind === 'video' || c.kind === 'image'))) ?? null;
  const compareEnhAsset = compareTargetClip?.assetId
    ? assets.find((a) => a.id === compareTargetClip.assetId) ?? null
    : null;
  const compareOrigAsset = compareTargetClip?.originalAssetId
    ? assets.find((a) => a.id === compareTargetClip.originalAssetId) ?? null
    : null;
  const compareHasAi = Boolean(compareTargetClip?.aiEnhancedTag && compareOrigAsset && compareEnhAsset);
  const hasActiveAdjustment = clips.some(
    (c) => !c.disabled && c.kind === 'adjustment' && (c.color.enabled || Boolean(c.videoFx))
  );
  const compareHasColor = Boolean(
    hasActiveAdjustment ||
      (compareTargetClip?.color.enabled &&
        (compareTargetClip.color.look !== 'none' ||
          Boolean(compareTargetClip.color.lutPath) ||
          Math.abs(compareTargetClip.color.brightness) > 0.005 ||
          Math.abs(compareTargetClip.color.contrast) > 0.005 ||
          Math.abs(compareTargetClip.color.saturation) > 0.005 ||
          Math.abs(compareTargetClip.color.temperature) > 0.01 ||
          Math.abs(compareTargetClip.color.tint || 0) > 0.01 ||
          Math.abs(compareTargetClip.color.fadedFilm || 0) > 0.01 ||
          Math.abs(compareTargetClip.color.liftR || 0) > 0.005 ||
          Math.abs(compareTargetClip.color.liftG || 0) > 0.005 ||
          Math.abs(compareTargetClip.color.liftB || 0) > 0.005 ||
          Math.abs(compareTargetClip.color.gammaR || 0) > 0.005 ||
          Math.abs(compareTargetClip.color.gammaG || 0) > 0.005 ||
          Math.abs(compareTargetClip.color.gammaB || 0) > 0.005 ||
          Math.abs(compareTargetClip.color.gainR || 0) > 0.005 ||
          Math.abs(compareTargetClip.color.gainG || 0) > 0.005 ||
          Math.abs(compareTargetClip.color.gainB || 0) > 0.005 ||
          (compareTargetClip.color.vignette || 0) > 0.01 ||
          (compareTargetClip.color.gradientOverlay && compareTargetClip.color.gradientOverlay !== 'none'))) ||
      Boolean(compareTargetClip?.mask && compareTargetClip.mask.shape !== 'none') ||
      Boolean(compareTargetClip?.chromaKey?.enabled) ||
      Boolean(
        compareTargetClip?.videoFx &&
          Object.values(compareTargetClip.videoFx).some((v) => (typeof v === 'number' ? v > 0.01 : Boolean(v)))
      )
  );
  const beforeBadge = compareHasAi
    ? `Before · Original (${compareOrigAsset!.width}×${compareOrigAsset!.height})`
    : 'Before · Raw';
  const afterBadge = compareHasAi
    ? `After · ${compareTargetClip!.aiEnhancedTag} (${compareEnhAsset!.width}×${compareEnhAsset!.height})`
    : compareHasColor
      ? 'After · Graded'
      : 'After';

  return (
    <section
      ref={stageRef}
      className="relative flex-1 min-w-0 h-full studio-panel studio-panel-glow flex flex-col"
    >
      {/* Slim Top Monitor Bezel — exact h-9 (36px) aligned with Media, Script & Inspector headers */}
      <div className="h-9 px-2.5 border-b border-[var(--hairline)] bg-carbon-900 flex items-center justify-between gap-2 shrink-0 overflow-hidden">
        <div className="flex items-center gap-2 min-w-0">
          <PlaybackStats meter={meterRef} projectId={meterProjectId} playing={isPlaying}/>
          <select
            value={monitorZoom}
            onChange={(e) => setMonitorZoom(e.target.value as MonitorZoomMode)}
            className="h-5 px-1.5 rounded bg-carbon-800 border border-[var(--hairline)] text-[10px] font-mono text-[#9AA0AC] outline-none cursor-pointer shrink-0"
            title="Viewport zoom"
          >
            <option value="fit">Fit</option>
            <option value="50">50%</option>
            <option value="100">100%</option>
            <option value="150">150%</option>
          </select>
          <select
            value={monitorQuality}
            onChange={(e) => setMonitorQuality(e.target.value as MonitorQualityMode)}
            className="h-5 px-1.5 rounded bg-carbon-800 border border-[var(--hairline)] text-[10px] font-mono text-[#9AA0AC] outline-none cursor-pointer shrink-0"
            title="Live monitor playback resolution (export always uses full resolution)"
          >
            <option value="540p">540p Fast</option>
            <option value="1080p">1080p HD</option>
            <option value="4k">4K Full</option>
          </select>
          <span className="text-[10px] font-mono text-[#636976] truncate hidden lg:inline">
            {aspectRatio} · {baseW}×{baseH}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={() => setBeforeAfterEnabled(!beforeAfterEnabled)}
            className={`h-5 px-2 rounded text-[10px] font-medium flex items-center gap-1 border transition-colors ${
              beforeAfterEnabled
                ? 'bg-signal-500 text-[#0C0D0F] border-signal-500 font-bold'
                : 'bg-carbon-850 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
            }`}
            title="Compare raw Before vs graded After"
          >
            <Columns2 className="w-3 h-3" />
            <span>Compare</span>
          </button>
          <button
            onClick={() => setShowGrid(!showGrid)}
            className={`h-5 px-1.5 rounded text-[10px] border transition-colors ${
              showGrid
                ? 'bg-carbon-750 text-[#F1F3F5] border-[var(--hairline-strong)]'
                : 'bg-carbon-850 text-[#636976] border-[var(--hairline)] hover:text-[#9AA0AC]'
            }`}
            title="Rule of thirds grid"
          >
            <Grid3x3 className="w-3 h-3" />
          </button>
          <button
            onClick={() => setShowSafeZones(!showSafeZones)}
            className={`h-5 px-2 rounded text-[10px] font-medium flex items-center gap-1 border transition-colors ${
              showSafeZones
                ? 'bg-signal-500 text-[#0C0D0F] border-signal-500 font-bold'
                : 'bg-carbon-850 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
            }`}
            title="Safe zone guide"
          >
            <Frame className="w-3 h-3" />
            <span className="hidden md:inline">Safe</span>
          </button>
          <button
            onClick={() => setShowZebras(!showZebras)}
            className={`h-5 px-1.5 rounded text-[10px] font-medium flex items-center gap-1 border transition-colors ${
              showZebras
                ? 'bg-rose-500/90 text-white border-rose-400 font-bold'
                : 'bg-carbon-850 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
            }`}
            title="Clipping Zebras (Red >95% clipped highlights, Cyan <4% crushed blacks — preview only)"
          >
            <span className="font-mono text-[9px] tracking-tight">ZEB</span>
          </button>
          <button
            onClick={() => setShowScopes(!showScopes)}
            className={`h-5 px-1.5 rounded text-[10px] font-medium flex items-center gap-1 border transition-colors ${
              showScopes
                ? 'bg-sky-500/90 text-[#0C0D0F] border-sky-400 font-bold'
                : 'bg-carbon-850 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
            }`}
            title="Live Luma / RGB Histogram & Exposure Scopes"
          >
            <Activity className="w-3 h-3" />
            <span className="hidden lg:inline">Scopes</span>
          </button>
          <button
            onClick={handleSaveSnapshot}
            className="h-5 px-1.5 rounded text-[10px] border bg-carbon-850 text-[#9AA0AC] border-[var(--hairline)] hover:text-signal-500 transition-colors"
            title="Save current monitor frame as PNG snapshot"
          >
            <Camera className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Cinema Viewport (Always Neutral Dark #08090B + Auto-Fitted via ResizeObserver) */}
      <div
        ref={viewportBoxRef}
        className="flex-1 min-h-0 p-3 flex items-center justify-center overflow-hidden relative bg-[#08090B]"
      >
        {hoverBadge && (
          <div className="pointer-events-none absolute top-2.5 left-1/2 -translate-x-1/2 z-30 px-2.5 py-1 rounded-full bg-[#0C0D0F]/88 border border-signal-500/70 text-[10px] font-medium text-[#F1F3F5] shadow-lg flex items-center gap-1.5 backdrop-blur-sm">
            <span className="w-1.5 h-1.5 rounded-full bg-signal-500 animate-pulse" />
            <span>Preview: <strong className="text-signal-400">{hoverBadge}</strong></span>
            <span className="text-[#9AA0AC] text-[9px]">· Click to apply</span>
          </div>
        )}
        {showScopes && scopeStats && (
          <div className="absolute top-2.5 left-2.5 z-30 w-56 rounded-lg bg-[#0C0D0F]/90 border border-white/15 p-2 shadow-xl backdrop-blur-md select-none">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[9px] font-mono uppercase tracking-wider text-[#9AA0AC]">
                Live Scopes
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setScopeMode('luma')}
                  className={`px-1.5 py-0.5 rounded text-[9px] font-mono ${
                    scopeMode === 'luma'
                      ? 'bg-signal-500 text-[#0C0D0F] font-bold'
                      : 'bg-white/5 text-[#9AA0AC] hover:text-white'
                  }`}
                >
                  Luma
                </button>
                <button
                  type="button"
                  onClick={() => setScopeMode('rgb')}
                  className={`px-1.5 py-0.5 rounded text-[9px] font-mono ${
                    scopeMode === 'rgb'
                      ? 'bg-signal-500 text-[#0C0D0F] font-bold'
                      : 'bg-white/5 text-[#9AA0AC] hover:text-white'
                  }`}
                >
                  RGB
                </button>
              </div>
            </div>
            <div className="h-16 w-full rounded bg-black/75 border border-white/10 p-1 flex items-end gap-[1px] overflow-hidden">
              {scopeMode === 'luma'
                ? scopeStats.lumaBins.map((v, idx) => (
                    <div
                      key={idx}
                      className={`flex-1 rounded-t-[1px] ${
                        idx >= 60 ? 'bg-rose-400/90' : idx <= 2 ? 'bg-sky-400/90' : 'bg-white/75'
                      }`}
                      style={{ height: `${Math.max(2, Math.round(v * 100))}%` }}
                    />
                  ))
                : scopeStats.rBins.map((_, idx) => (
                    <div key={idx} className="flex-1 h-full relative">
                      <div
                        className="absolute bottom-0 inset-x-0 bg-rose-500/60"
                        style={{ height: `${Math.round(scopeStats.rBins[idx] * 100)}%` }}
                      />
                      <div
                        className="absolute bottom-0 inset-x-0 bg-emerald-400/55 mix-blend-screen"
                        style={{ height: `${Math.round(scopeStats.gBins[idx] * 100)}%` }}
                      />
                      <div
                        className="absolute bottom-0 inset-x-0 bg-sky-400/60 mix-blend-screen"
                        style={{ height: `${Math.round(scopeStats.bBins[idx] * 100)}%` }}
                      />
                    </div>
                  ))}
            </div>
            <div className="mt-1.5 grid grid-cols-5 gap-1 text-[9px] font-mono text-center">
              <div className="rounded bg-white/5 py-0.5">
                <div className="text-[#636976] text-[8px]">MEAN</div>
                <div className="text-[#F1F3F5]">{Math.round(scopeStats.meanLuma)}</div>
              </div>
              <div className="rounded bg-white/5 py-0.5">
                <div className="text-[#636976] text-[8px]">P5</div>
                <div className={scopeStats.p5 < 16 ? 'text-sky-400 font-bold' : 'text-[#F1F3F5]'}>
                  {scopeStats.p5}
                </div>
              </div>
              <div className="rounded bg-white/5 py-0.5">
                <div className="text-[#636976] text-[8px]">P95</div>
                <div className={scopeStats.p95 > 225 ? 'text-rose-400 font-bold' : 'text-[#F1F3F5]'}>
                  {scopeStats.p95}
                </div>
              </div>
              <div className="rounded bg-white/5 py-0.5">
                <div className="text-[#636976] text-[8px]">CLIP</div>
                <div className={scopeStats.pctClippedHigh > 2 ? 'text-rose-400 font-bold' : 'text-emerald-400'}>
                  {scopeStats.pctClippedHigh.toFixed(1)}%
                </div>
              </div>
              <div className="rounded bg-white/5 py-0.5">
                <div className="text-[#636976] text-[8px]">CRUSH</div>
                <div className={scopeStats.pctCrushedLow > 5 ? 'text-sky-400 font-bold' : 'text-emerald-400'}>
                  {scopeStats.pctCrushedLow.toFixed(1)}%
                </div>
              </div>
            </div>
          </div>
        )}
        <div
          className="relative flex items-center justify-center ring-1 ring-white/12 shadow-2xl shrink-0"
          style={{ width: finalW, height: finalH }}
        >
          <canvas
            id="shutdacut-monitor-canvas"
            ref={canvasRef}
            width={canvasW}
            height={canvasH}
            onPointerDown={startMoveOverlay}
            className={`w-full h-full block ${
              selectedClip && selectedClip.kind !== 'audio' ? 'cursor-move' : 'cursor-default'
            }`}
          />

          {/* Before / After Wipe */}
          {beforeAfterEnabled && (
            <>
              <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded bg-black/80 border border-white/15 text-[10px] font-medium text-white pointer-events-none z-20">
                {beforeBadge}
              </span>
              <span className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded bg-signal-500 text-[10px] font-bold text-[#0C0D0F] pointer-events-none z-20 shadow">
                {afterBadge}
              </span>
              {compareTargetClip && !compareHasAi && !compareHasColor && (
                <div className="absolute bottom-3 left-1/2 -translate-x-1/2 px-2.5 py-1 rounded bg-black/85 border border-white/15 text-[10px] text-white/85 pointer-events-none whitespace-nowrap z-20">
                  No Color Grade or AI Upscale on this clip yet — apply Color or AI Enhance to see differences
                </div>
              )}
              <div
                onPointerDown={startWipeDrag}
                className="absolute top-0 bottom-0 w-5 -ml-2.5 cursor-ew-resize z-20 flex items-center justify-center"
                style={{ left: `${beforeAfterPos * 100}%` }}
                title="Drag to compare Before / After"
              >
                <div className="w-[1.5px] h-full bg-white/85 shadow" />
                <div className="absolute w-6 h-6 rounded-full bg-white text-[#0C0D0F] shadow-lg grid place-items-center">
                  <MoveHorizontal className="w-3.5 h-3.5" />
                </div>
              </div>
            </>
          )}

          {/* Direct On-Canvas Smart Mask Interactive Click Overlay (+/- points + instant Ruby-Lith preview) */}
          {smartMaskPickMode && selectedRect?.source && selectedClip && (selectedClip.kind === 'video' || selectedClip.kind === 'image') && (
            <div
              onPointerDown={(e) => {
                e.stopPropagation();
                e.preventDefault();
                const rect = e.currentTarget.getBoundingClientRect();
                if (rect.width <= 1 || rect.height <= 1) return;
                const v = selectedRect.source!;
                const dx = e.clientX - rect.left - rect.width * selectedRect.cx;
                const dy = e.clientY - rect.top - rect.height * selectedRect.cy;
                const a = v.rotation * Math.PI / 180;
                const u = 0.5 + (dx*Math.cos(a) + dy*Math.sin(a)) * (v.flipH ? -1 : 1) / (rect.width * selectedRect.w);
                const t = 0.5 + (dy*Math.cos(a) - dx*Math.sin(a)) * (v.flipV ? -1 : 1) / (rect.height * selectedRect.h);
                if (u < 0 || t < 0 || u > 1 || t > 1) return;
                const nx = v.x + v.w * u;
                const ny = v.y + v.h * t;
                const label: 1 | 0 = e.button === 2 || e.altKey ? 0 : 1;
                addSmartMaskPoint({ x: nx, y: ny, label });
              }}
              onContextMenu={(e) => e.preventDefault()}
              className="absolute inset-0 z-30 cursor-crosshair select-none"
            >
              <div className="absolute overflow-hidden pointer-events-none" style={{
                width: `${selectedRect.w * 100}%`, height: `${selectedRect.h * 100}%`,
                left: `${(selectedRect.cx - selectedRect.w / 2) * 100}%`,
                top: `${(selectedRect.cy - selectedRect.h / 2) * 100}%`,
                transform: `rotate(${selectedRect.source.rotation}deg) scale(${selectedRect.source.flipH ? -1 : 1}, ${selectedRect.source.flipV ? -1 : 1})`,
              }}>
              <div className="absolute" style={{
                width: `${100 / selectedRect.source.w}%`, height: `${100 / selectedRect.source.h}%`,
                left: `${-100 * selectedRect.source.x / selectedRect.source.w}%`,
                top: `${-100 * selectedRect.source.y / selectedRect.source.h}%`,
              }}>
              {smartMaskPreviewDataUrl && (
                <div
                  className="absolute inset-0 pointer-events-none"
                  style={{
                    backgroundColor: 'rgba(244, 63, 94, 0.44)',
                    WebkitMaskImage: `url(${smartMaskPreviewDataUrl})`,
                    WebkitMaskSize: '100% 100%',
                    maskImage: `url(${smartMaskPreviewDataUrl})`,
                    maskSize: '100% 100%',
                  }}
                />
              )}
              {smartMaskPoints.map((pt, idx) => (
                <div
                  key={idx}
                  className={`absolute -ml-2.5 -mt-2.5 w-5 h-5 rounded-full border-2 border-white shadow-lg flex items-center justify-center text-[11px] font-bold text-white pointer-events-none ${
                    pt.label === 1 ? 'bg-emerald-500' : 'bg-rose-500'
                  }`}
                  style={{ left: `${pt.x * 100}%`, top: `${pt.y * 100}%` }}
                >
                  {pt.label === 1 ? '+' : '−'}
                </div>
              ))}
              </div>
              </div>
              <div
                onPointerDown={(e) => e.stopPropagation()}
                className="absolute top-2.5 left-1/2 -translate-x-1/2 flex items-center gap-2 px-2.5 py-1 rounded-full bg-[#0C0D0F]/92 border border-signal-400/50 text-[10px] text-[#F1F3F5] shadow-xl backdrop-blur-md whitespace-nowrap"
              >
                <span className="inline-block w-2 h-2 rounded-full bg-emerald-400" />
                <span>Left-click + Include</span>
                <span className="text-[#636976]">·</span>
                <span className="inline-block w-2 h-2 rounded-full bg-rose-400" />
                <span>Right-click − Exclude</span>
                <span className="text-[#636976]">({smartMaskPoints.length})</span>
                {smartMaskPoints.length > 0 && (
                  <button
                    type="button"
                    onClick={() => clearSmartMaskPoints()}
                    className="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[9px] font-semibold"
                  >
                    Clear
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSmartMaskPickMode(false)}
                  className="px-2 py-0.5 rounded bg-signal-500 text-[#0C0D0F] font-bold text-[9px]"
                >
                  Done
                </button>
              </div>
            </div>
          )}

          {/* Direct On-Canvas Bounding Box + Corner Scale Handles + Inline Caption/Title Toolbar */}
          {selectedClip && selectedRect && selectedClip.kind !== 'audio' && !isPlaying && !smartMaskPickMode && (
            <div
              onPointerDown={startMoveOverlay}
              onDoubleClick={(e) => {
                if (selectedClip.kind === 'text' && selectedClip.textStyle) {
                  e.stopPropagation();
                  setInlineEditClipId(selectedClip.id);
                }
              }}
              className="absolute border border-signal-400/90 pointer-events-auto cursor-move z-10"
              style={{
                left: `${(selectedRect.cx - selectedRect.w / 2) * 100}%`,
                top: `${(selectedRect.cy - selectedRect.h / 2) * 100}%`,
                width: `${selectedRect.w * 100}%`,
                height: `${selectedRect.h * 100}%`,
              }}
            >
              {(
                [
                  { pos: '-top-1.5 -left-1.5', cur: 'cursor-nwse-resize' },
                  { pos: '-top-1.5 -right-1.5', cur: 'cursor-nesw-resize' },
                  { pos: '-bottom-1.5 -left-1.5', cur: 'cursor-nesw-resize' },
                  { pos: '-bottom-1.5 -right-1.5', cur: 'cursor-nwse-resize' },
                ] as const
              ).map((h, i) => (
                <div
                  key={i}
                  onPointerDown={startScaleHandle}
                  className={`absolute ${h.pos} w-3 h-3 rounded-full bg-white border-[1.5px] border-signal-500 ${h.cur} shadow z-20`}
                  title="Drag corner outward/inward to scale proportionally"
                />
              ))}

              {/* Edge Resize Handles (Top-Middle, Bottom-Middle, Left-Middle, Right-Middle) for Video/Image */}
              {(selectedClip.kind === 'video' || selectedClip.kind === 'image') && (
                <>
                  <div
                    onPointerDown={startEdgeResizeHandle('top')}
                    className="absolute -top-1 left-1/2 -translate-x-1/2 w-6 h-2 rounded-full bg-white border border-signal-500 cursor-ns-resize shadow z-20"
                    title="Drag top edge to resize height"
                  />
                  <div
                    onPointerDown={startEdgeResizeHandle('bottom')}
                    className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-6 h-2 rounded-full bg-white border border-signal-500 cursor-ns-resize shadow z-20"
                    title="Drag bottom edge to resize height"
                  />
                  <div
                    onPointerDown={startEdgeResizeHandle('left')}
                    className="absolute top-1/2 -left-1 -translate-y-1/2 w-2 h-6 rounded-full bg-white border border-signal-500 cursor-ew-resize shadow z-20"
                    title="Drag left edge to resize width"
                  />
                  <div
                    onPointerDown={startEdgeResizeHandle('right')}
                    className="absolute top-1/2 -right-1 -translate-y-1/2 w-2 h-6 rounded-full bg-white border border-signal-500 cursor-ew-resize shadow z-20"
                    title="Drag right edge to resize width"
                  />
                </>
              )}

              {selectedClip.kind === 'text' && selectedClip.textStyle && (
                <div
                  onPointerDown={(e) => e.stopPropagation()}
                  className="absolute -top-9 left-1/2 -translate-x-1/2 flex items-center gap-0.5 px-1.5 py-1 rounded bg-[#111317]/95 border border-white/15 shadow-xl whitespace-nowrap"
                >
                  <button
                    onClick={() =>
                      updateSelectedTextStyle({
                        uppercase: !selectedClip.textStyle!.uppercase,
                      })
                    }
                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                      selectedClip.textStyle.uppercase
                        ? 'bg-signal-500 text-[#0C0D0F]'
                        : 'text-white hover:bg-white/10'
                    }`}
                    title="Toggle Uppercase"
                  >
                    Aa
                  </button>
                  <button
                    onClick={() => {
                      const order: Array<'left' | 'center' | 'right'> = ['left', 'center', 'right'];
                      const next = order[(order.indexOf(selectedClip.textStyle!.align || 'center') + 1) % 3];
                      updateSelectedTextStyle({ align: next });
                    }}
                    className="p-1 rounded text-white/80 hover:text-white hover:bg-white/10"
                    title="Cycle Alignment"
                  >
                    {selectedClip.textStyle.align === 'left' ? (
                      <AlignLeft className="w-3 h-3" />
                    ) : selectedClip.textStyle.align === 'right' ? (
                      <AlignRight className="w-3 h-3" />
                    ) : (
                      <AlignCenter className="w-3 h-3" />
                    )}
                  </button>
                  <button
                    onClick={() => {
                      if (selectedClip.textStyle?.titleTemplate) {
                        const idx = TITLE_TEMPLATES.findIndex(
                          (t) => t.id === selectedClip.textStyle!.titleTemplate
                        );
                        const next = TITLE_TEMPLATES[(idx + 1) % TITLE_TEMPLATES.length];
                        applyTitleTemplateToSelected(next.id);
                      } else {
                        const nextPreset =
                          CAPTION_CYCLE[
                            (CAPTION_CYCLE.indexOf(selectedClip.textStyle!.preset) + 1) % CAPTION_CYCLE.length
                          ];
                        updateSelectedTextStyle(getCaptionStyleLook(nextPreset));
                      }
                    }}
                    className="p-1 rounded text-white/80 hover:text-signal-400 hover:bg-white/10"
                    title={selectedClip.textStyle.titleTemplate ? 'Cycle Next Title Template' : 'Cycle Caption Style'}
                  >
                    <Type className="w-3 h-3" />
                  </button>
                  <button
                    onClick={() => setInlineEditClipId((cur) => (cur === selectedClip.id ? null : selectedClip.id))}
                    className={`px-1.5 py-0.5 rounded text-[9.5px] font-semibold ${
                      inlineEditClipId === selectedClip.id
                        ? 'bg-signal-500 text-[#0C0D0F]'
                        : 'text-white/85 hover:bg-white/10'
                    }`}
                    title="Quick-edit text directly on canvas (or double-click box)"
                  >
                    Edit
                  </button>
                  <button
                    onClick={duplicateSelectedClip}
                    className="p-1 rounded text-white/80 hover:text-white hover:bg-white/10"
                    title="Duplicate"
                  >
                    <Copy className="w-3 h-3" />
                  </button>
                  <button
                    onClick={() => deleteSelectedClips()}
                    className="p-1 rounded text-white/80 hover:text-rose-400 hover:bg-white/10"
                    title="Delete Caption(s)"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              )}

              {/* Floating Direct On-Canvas Quick Text Editor Popover */}
              {selectedClip.kind === 'text' &&
                selectedClip.textStyle &&
                inlineEditClipId === selectedClip.id && (
                  <div
                    onPointerDown={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setInlineEditClipId(null);
                    }}
                    className="absolute left-1/2 -translate-x-1/2 top-full mt-2 w-64 p-2 rounded-md bg-[#111317]/95 border border-signal-500/60 shadow-2xl z-30 space-y-1.5"
                  >
                    <div className="flex items-center justify-between text-[9.5px] font-bold uppercase tracking-wider text-signal-400">
                      <span>{selectedClip.textStyle.titleTemplate ? 'Edit Motion Title' : 'Edit Caption'}</span>
                      <button
                        type="button"
                        onClick={() => setInlineEditClipId(null)}
                        className="text-white/70 hover:text-white text-[10px] font-semibold"
                      >
                        Done
                      </button>
                    </div>
                    <textarea
                      autoFocus
                      rows={2}
                      value={selectedClip.textStyle.text}
                      onChange={(e) => updateClipTextStyle(selectedClip.id, { text: e.target.value })}
                      className="w-full rounded bg-black/60 border border-white/15 focus:border-signal-500 px-2 py-1 text-xs text-white outline-none resize-none"
                      placeholder="Headline text…"
                    />
                    {selectedClip.textStyle.titleTemplate && (
                      <input
                        type="text"
                        value={selectedClip.textStyle.subtitle ?? ''}
                        onChange={(e) => updateClipTextStyle(selectedClip.id, { subtitle: e.target.value })}
                        className="w-full h-7 rounded bg-black/60 border border-white/15 focus:border-signal-500 px-2 text-xs text-white outline-none"
                        placeholder="Subtitle / role / @handle…"
                      />
                    )}
                  </div>
                )}
            </div>
          )}

          {decodeNotice && (
            <div className="absolute inset-x-3 top-10 px-2.5 py-1.5 rounded bg-black/85 border border-white/15 text-[11px] text-white flex items-center gap-2 z-30">
              {decodeNotice.kind === 'loading' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-signal-400 shrink-0" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              )}
              <span className="truncate">{decodeNotice.text}</span>
            </div>
          )}

          {clips.length === 0 && (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-6 pointer-events-none">
              <div className="text-[10px] font-mono uppercase tracking-widest text-signal-500 mb-1">
                Program Monitor
              </div>
              <p className="text-xs font-medium text-white/60">Import media or press Ctrl+K</p>
            </div>
          )}
        </div>
      </div>

      {/* Zero-Rerender Scrubber Bar */}
      <div className="px-3 pt-1.5 bg-carbon-900 border-t border-[var(--hairline)]">
        <div
          onClick={(e) => {
            if (totalDurationMs <= 0) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            setPlayheadMs(frac * totalDurationMs);
          }}
          className="h-2 flex items-center cursor-pointer group"
        >
          <div className="w-full h-[3px] rounded-full bg-carbon-700 relative">
            <div ref={scrubFillRef} className="h-full bg-playhead rounded-full" style={{ width: '0%' }} />
            <div
              ref={scrubThumbRef}
              className="w-2.5 h-2.5 rounded-full bg-playhead border border-white/80 absolute top-1/2 -translate-y-1/2 -ml-1.5 shadow transition-transform group-hover:scale-125"
              style={{ left: '0%' }}
            />
          </div>
        </div>
      </div>

      {/* Precision Transport Bar */}
      <div className="h-9 shrink-0 px-2.5 bg-carbon-900 flex items-center justify-between gap-2 overflow-hidden">
        <div className="font-mono text-[10.5px] tabular-nums flex items-center gap-1 flex-1 min-w-0">
          <span ref={timecodeRef} className="text-[#F1F3F5] font-medium shrink-0">
            00:00:00.000
          </span>
          <span className="text-[#636976] hidden xl:inline">/</span>
          <span className="text-[#636976] truncate hidden xl:inline">{formatTimecode(totalDurationMs)}</span>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            onClick={() => {
              setIsPlaying(false);
              setPlayheadMs(inPointMs ?? 0);
            }}
            className="p-1 rounded text-[#9AA0AC] hover:text-[#F1F3F5] hover:bg-carbon-800"
            title="Start (Home)"
          >
            <SkipBack className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => {
              const stepMs = 1000 / Math.max(1, useEditorStore.getState().fps || 30);
              setPlayheadMs(Math.max(0, getPlayheadMs() - stepMs));
            }}
            className="p-1 rounded text-[#9AA0AC] hover:text-[#F1F3F5] hover:bg-carbon-800"
            title="Previous frame (←)"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={togglePlay}
            className="w-7 h-7 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-playhead grid place-items-center transition-colors"
            title="Play / Pause (Space)"
          >
            {isPlaying ? (
              <Pause className="w-3.5 h-3.5 fill-current" />
            ) : (
              <Play className="w-3.5 h-3.5 ml-0.5 fill-current" />
            )}
          </button>
          <button
            onClick={() => {
              const stepMs = 1000 / Math.max(1, useEditorStore.getState().fps || 30);
              setPlayheadMs(getPlayheadMs() + stepMs);
            }}
            className="p-1 rounded text-[#9AA0AC] hover:text-[#F1F3F5] hover:bg-carbon-800"
            title="Next frame (→)"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => {
              setIsPlaying(false);
              setPlayheadMs(outPointMs ?? totalDurationMs);
            }}
            className="p-1 rounded text-[#9AA0AC] hover:text-[#F1F3F5] hover:bg-carbon-800"
            title="End (End)"
          >
            <SkipForward className="w-3.5 h-3.5" />
          </button>
          {inPointMs !== null && outPointMs !== null && (
            <button
              onClick={() => setLoopInOut(!loopInOut)}
              className={`p-1 rounded transition-colors ${
                loopInOut ? 'text-signal-500 bg-signal-500/15' : 'text-[#636976] hover:text-[#9AA0AC]'
              }`}
              title="Loop In/Out Range"
            >
              <Repeat className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex-1 min-w-0 flex items-center justify-end gap-1">
          {playbackRate !== 1 && (
            <span className="px-1.5 py-0.5 rounded bg-signal-500 text-[#0C0D0F] font-mono text-[10px] font-bold">
              {playbackRate}×
            </span>
          )}
          <select
            value={aspectRatio}
            onChange={(e) => setAspectRatio(e.target.value as AspectRatioId)}
            className="h-6 px-1.5 rounded bg-carbon-800 border border-[var(--hairline)] text-[11px] font-mono text-[#F1F3F5] outline-none cursor-pointer"
            title="Canvas aspect ratio"
          >
            <option value="16:9">16:9</option>
            <option value="9:16">9:16</option>
            <option value="1:1">1:1</option>
            <option value="4:5">4:5</option>
          </select>
          <button
            onClick={() => setMasterMuted((m) => !m)}
            className={`p-1 rounded hover:bg-carbon-800 ${masterMuted ? 'text-rose-500' : 'text-[#9AA0AC]'}`}
            title={masterMuted ? 'Unmute monitor' : 'Mute monitor'}
          >
            {masterMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>
          <button
            onClick={toggleFullscreen}
            className="p-1 rounded text-[#9AA0AC] hover:text-[#F1F3F5] hover:bg-carbon-800"
            title="Fullscreen monitor"
          >
            {isFullscreen ? <Minimize className="w-3.5 h-3.5" /> : <Maximize className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>
    </section>
  );
};
