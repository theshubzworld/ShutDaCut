import { SavedPresets } from './SavedPresets';
import {lastPassed, rememberPass, sampleKey, type DeliverySettings} from '../engine/exportPresets';
import { currentProjectRef } from '../engine/projectRef';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RenderHistoryPanel } from './RenderHistoryPanel';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Cpu,
  Download,
  Film,
  FolderOpen,
  Gauge,
  HardDrive,
  Layers,
  Loader2,
  Music2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Target,
  Timer,
  Volume2,
  X,
  Zap,
} from 'lucide-react';
import {
  ASPECT_RATIO_DIMENSIONS,
  type ExportAiEnhanceId,
  type ExportAudioFormat,
  type ExportConfig,
  type ExportPresetId,
  type ExportProgressEvent,
  type ExportSizeProbeResult,
  type ProjectPayload,
  type UpscaleCapabilities,
} from '../../shared/types';
import { planExportAi } from '../../shared/exportAi';
import { renderTitleOverlaysForExport } from '../engine/titleExporter';
import { useEditorStore } from '../store/editorStore';

interface PresetSpec {
  id: ExportPresetId;
  label: string;
  badge: string;
  desc: string;
  width: number;
  height: number;
  fps: number;
  rateControl: 'cq' | 'vbr';
  targetBitrateMbps: number;
  maxBitrateMbps: number;
  gopFrames: number;
  audioSampleRate: 44100 | 48000;
  audioBitrateKbps: 128 | 192 | 256 | 320;
  quality: 'fast' | 'balanced' | 'high';
}

interface AudioFormatSpec {
  id: ExportAudioFormat;
  label: string;
  ext: string;
  badge: string;
  desc: string;
  lossless: boolean;
  fixedSampleRate?: 48000;
}

const AUDIO_FORMAT_CARDS: AudioFormatSpec[] = [
  { id: 'mp3', label: 'MP3', ext: '.mp3', badge: 'UNIVERSAL', desc: 'Studio MP3 · ID3v2.3', lossless: false },
  { id: 'wav', label: 'WAV 16-bit', ext: '.wav', badge: 'CD LOSSLESS', desc: 'Uncompressed PCM', lossless: true },
  { id: 'wav24', label: 'WAV 24-bit', ext: '.wav', badge: 'MASTER PCM', desc: '24-bit Studio Master', lossless: true },
  { id: 'flac', label: 'FLAC', ext: '.flac', badge: 'LOSSLESS', desc: 'Compressed Lossless', lossless: true },
  { id: 'opus', label: 'Opus', ext: '.opus', badge: 'HI-FI WEB', desc: '48 kHz Modern Codec', lossless: false, fixedSampleRate: 48000 },
  { id: 'm4a', label: 'M4A (AAC)', ext: '.m4a', badge: 'APPLE / PRO', desc: 'AAC +faststart', lossless: false },
];

function formatClock(sec?: number | null): string {
  if (sec === undefined || sec === null || !Number.isFinite(sec) || sec < 0) return '—';
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function playCompletionChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + i * 0.09;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.09, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.32);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.35);
    });
  } catch {
    // ignore audio chime errors
  }
}

export const ExportModal: React.FC = () => {
  const {
    exportModalOpen,
    setExportModalOpen,
    projectName, projectId, currentProjectPath,
    aspectRatio,
    nativeWidth,
    nativeHeight,
    fps: projectFps,
    inPointMs,
    outPointMs,
    clips,
    tracks,
    capabilities,
    setIsPlaying,
    setIsExporting,
    getProjectPayload,
    pushToast,
  } = useEditorStore();

  const sourceW = nativeWidth - (nativeWidth % 2) || ASPECT_RATIO_DIMENSIONS[aspectRatio].width;
  const sourceH = nativeHeight - (nativeHeight % 2) || ASPECT_RATIO_DIMENSIONS[aspectRatio].height;

  // Premiere Pro 2026 .epr-calibrated social & master presets
  const presetCards: PresetSpec[] = useMemo(
    () => [
      {
        id: 'source',
        label: 'Match Source',
        badge: 'NATIVE',
        desc: `${sourceW}×${sourceH} · ${projectFps}fps · CQ Master`,
        width: sourceW,
        height: sourceH,
        fps: projectFps || 30,
        rateControl: 'cq',
        targetBitrateMbps: sourceW >= 3840 ? 45 : 18,
        maxBitrateMbps: sourceW >= 3840 ? 60 : 24,
        gopFrames: Math.max(60, Math.round((projectFps || 30) * 1.5)),
        audioSampleRate: 48000,
        audioBitrateKbps: 320,
        quality: 'high',
      },
      {
        id: 'youtube_4k',
        label: 'YouTube 4K UHD',
        badge: '40 Mbps',
        desc: '3840×2160 · 60fps · 48kHz 320k',
        width: 3840,
        height: 2160,
        fps: 60,
        rateControl: 'vbr',
        targetBitrateMbps: 40,
        maxBitrateMbps: 48,
        gopFrames: 90,
        audioSampleRate: 48000,
        audioBitrateKbps: 320,
        quality: 'high',
      },
      {
        id: 'youtube_1080',
        label: 'YouTube 1080p HD',
        badge: '16 Mbps',
        desc: '1920×1080 · 60fps · 48kHz 320k',
        width: 1920,
        height: 1080,
        fps: 60,
        rateControl: 'vbr',
        targetBitrateMbps: 16,
        maxBitrateMbps: 20,
        gopFrames: 90,
        audioSampleRate: 48000,
        audioBitrateKbps: 320,
        quality: 'balanced',
      },
      {
        id: 'reels',
        label: 'Reels / Shorts / TikTok',
        badge: '9:16',
        desc: '1080×1920 · 60fps · 14M VBR',
        width: 1080,
        height: 1920,
        fps: 60,
        rateControl: 'vbr',
        targetBitrateMbps: 14,
        maxBitrateMbps: 18,
        gopFrames: 60,
        audioSampleRate: 48000,
        audioBitrateKbps: 256,
        quality: 'balanced',
      },
      {
        id: 'instagram_feed',
        label: 'Instagram Feed 4:5',
        badge: '10 Mbps',
        desc: '1080×1350 · 30fps · 48kHz 192k',
        width: 1080,
        height: 1350,
        fps: 30,
        rateControl: 'vbr',
        targetBitrateMbps: 10,
        maxBitrateMbps: 14,
        gopFrames: 60,
        audioSampleRate: 48000,
        audioBitrateKbps: 192,
        quality: 'balanced',
      },
      {
        id: 'twitter_hd',
        label: 'X / Twitter 1080p',
        badge: 'GOP 30',
        desc: '1920×1080 · 30fps · 8M VBR',
        width: 1920,
        height: 1080,
        fps: 30,
        rateControl: 'vbr',
        targetBitrateMbps: 8,
        maxBitrateMbps: 10,
        gopFrames: 30,
        audioSampleRate: 48000,
        audioBitrateKbps: 128,
        quality: 'balanced',
      },
      {
        id: 'vimeo_4k',
        label: 'Vimeo / Master 4K',
        badge: '60 Mbps',
        desc: '3840×2160 · 60fps · 48kHz 320k',
        width: 3840,
        height: 2160,
        fps: 60,
        rateControl: 'vbr',
        targetBitrateMbps: 60,
        maxBitrateMbps: 80,
        gopFrames: 72,
        audioSampleRate: 48000,
        audioBitrateKbps: 320,
        quality: 'high',
      },
      {
        id: 'compact',
        label: 'Compact 720p',
        badge: 'FAST',
        desc: '1280×720 · 30fps · 5M VBR',
        width: 1280,
        height: 720,
        fps: 30,
        rateControl: 'vbr',
        targetBitrateMbps: 5,
        maxBitrateMbps: 7,
        gopFrames: 60,
        audioSampleRate: 44100,
        audioBitrateKbps: 128,
        quality: 'fast',
      },
    ],
    [sourceW, sourceH, projectFps]
  );

  const [exportMode, setExportMode] = useState<'video' | 'audio'>('video');
  const [audioFormat, setAudioFormat] = useState<ExportAudioFormat>('mp3');
  const [preset, setPreset] = useState<ExportPresetId>('source');
  const [width, setWidth] = useState(sourceW);
  const [height, setHeight] = useState(sourceH);
  const [fps, setFps] = useState(projectFps || 30);
  const [codec, setCodec] = useState<'h264' | 'hevc'>('h264');
  const [encoder, setEncoder] = useState<'auto' | 'nvenc' | 'x264'>('auto');
  const [quality, setQuality] = useState<'fast' | 'balanced' | 'high'>('high');
  const [rateControl, setRateControl] = useState<'cq' | 'vbr'>('cq');
  const [targetBitrateMbps, setTargetBitrateMbps] = useState(40);
  const [maxBitrateMbps, setMaxBitrateMbps] = useState(50);
  const [gopFrames, setGopFrames] = useState(90);
  const [audioSampleRate, setAudioSampleRate] = useState<44100 | 48000>(48000);
  const [audioBitrateKbps, setAudioBitrateKbps] = useState<128 | 192 | 256 | 320>(320);
  const [audioVoicePolish, setAudioVoicePolish] = useState(false);
  const [audioDuckMusic, setAudioDuckMusic] = useState(false);
  const [useInOutRange, setUseInOutRange] = useState(false);
  const [aiCheck, setAiCheck] = useState<'idle' | 'checking' | 'passed' | 'failed'>('idle');
  const activeJobId = useRef<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  useEffect(() => { if (!exportModalOpen) setShowHistory(false); }, [exportModalOpen]);
  const cancelRequested = useRef(false);
  const [aiEnhance, setAiEnhance] = useState<ExportAiEnhanceId>('none');
  const [openFolderOnDone, setOpenFolderOnDone] = useState(false);
  const [chimeOnDone, setChimeOnDone] = useState(true);
  const [finishingOpen, setFinishingOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [posterUrl, setPosterUrl] = useState<string | null>(null);
  const [ngxCaps, setNgxCaps] = useState<UpscaleCapabilities | null>(null);
  const [progress, setProgress] = useState<ExportProgressEvent | null>(null);
  const [exporting, setExporting] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [liveWallSec, setLiveWallSec] = useState(0);
  const [finalElapsedSec, setFinalElapsedSec] = useState<number | null>(null);
  const [sizeProbe, setSizeProbe] = useState<ExportSizeProbeResult | null>(null);
  const [probingSize, setProbingSize] = useState(false);
  const [targetSizeMb, setTargetSizeMb] = useState<number | null>(null);
  const [customTargetInput, setCustomTargetInput] = useState('50');
  const [batchStatus, setBatchStatus] = useState<string | null>(null);

  const exportStartRef = useRef<number | null>(null);
  const sizeProbeSeqRef = useRef(0);
  const batchRunningRef = useRef(false);
  const openFolderRef = useRef(openFolderOnDone);
  const chimeRef = useRef(chimeOnDone);
  openFolderRef.current = openFolderOnDone;
  chimeRef.current = chimeOnDone;

  const hasValidRange = inPointMs !== null && outPointMs !== null && outPointMs > inPointMs;

  const activeAudioSpec =
    AUDIO_FORMAT_CARDS.find((f) => f.id === audioFormat) ?? AUDIO_FORMAT_CARDS[0];
  const isAudioOnly = exportMode === 'audio';
  const aiPlan = isAudioOnly
    ? null
    : planExportAi(aiEnhance, Math.max(128, width - width % 2), Math.max(128, height - height % 2), fps, capabilities.gpuVramMb);
  useEffect(() => {
    setAiCheck('idle');
    setProgress(null);
  }, [exportMode, audioFormat, aiEnhance, width, height, fps, codec, encoder, useInOutRange, exportModalOpen]);

  // Compute exact timeline manifest stats
  const manifest = useMemo(() => {
    const trackMap = new Map(tracks.map((t) => [t.id, t]));
    const active = clips.filter((c) => {
      if (c.disabled || c.durationMs <= 30) return false;
      const trk = trackMap.get(c.trackId);
      if (!trk) return false;
      if (trk.hidden && c.kind !== 'audio') return false;
      return true;
    });
    const totalMs = active.length > 0 ? Math.max(500, ...active.map((c) => c.timelineStartMs + c.durationMs)) : 0;
    const startMs = hasValidRange && useInOutRange ? Math.max(0, inPointMs!) : 0;
    const endMs = hasValidRange && useInOutRange ? Math.min(totalMs, outPointMs!) : totalMs;
    const durSec = Math.max(0, (endMs - startMs) / 1000);
    const totalFrames = Math.round(durSec * fps);
    const lutCount = active.filter((c) => c.color?.enabled && c.color.lutPath).length;
    const captionCount = active.filter((c) => c.kind === 'text').length;
    const visualCount = active.filter((c) => c.kind === 'video' || c.kind === 'image' || c.kind === 'backdrop').length;
    const audioCount = active.filter((c) => c.kind === 'audio' || c.kind === 'video').length;
    return { durSec, totalFrames, lutCount, captionCount, visualCount, audioCount, activeCount: active.length };
  }, [clips, tracks, hasValidRange, useInOutRange, inPointMs, outPointMs, fps]);

  useEffect(() => {
    if (!exportModalOpen) return;
    setExportMode(manifest.visualCount === 0 && manifest.audioCount > 0 ? 'audio' : 'video');
    setAudioFormat('mp3');
    setWidth(sourceW);
    setHeight(sourceH);
    setFps(projectFps || 30);
    setPreset('source');
    setAiEnhance('none');
    setRateControl('cq');
    setQuality('high');
    setAudioSampleRate(48000);
    setAudioBitrateKbps(320);
    setUseInOutRange(hasValidRange);
    setProgress(null);
    setLiveWallSec(0);
    setFinalElapsedSec(null);
    setTargetSizeMb(null);
    setBatchStatus(null);
    exportStartRef.current = null;
    window.shutdacut?.getUpscaleCapabilities().then(setNgxCaps).catch(() => {});

    // Grab a crisp live poster frame from the Cinema Monitor canvas for the Output Summary card
    let cancelled = false;
    new Promise<{ dataUrl: string; width: number; height: number } | null>((resolve) => {
      const timeout = window.setTimeout(() => resolve(null), 350);
      window.dispatchEvent(
        new CustomEvent('shutdacut:mcp-capture-frame', {
          detail: {
            resolve: (val: { dataUrl: string; width: number; height: number } | null) => {
              window.clearTimeout(timeout);
              resolve(val);
            },
          },
        })
      );
    }).then((snap) => {
      if (!cancelled) setPosterUrl(snap?.dataUrl || null);
    });
    return () => {
      cancelled = true;
    };
  }, [exportModalOpen, sourceW, sourceH, projectFps, hasValidRange]);

  // Debounced Real Encoded Size Probe (encodes a genuine sample via FFmpeg/NVENC — zero guessed heuristics!)
  useEffect(() => {
    if (!exportModalOpen || exporting || !window.shutdacut?.probeExportSize) {
      return;
    }
    if (manifest.durSec <= 0.1) {
      setSizeProbe(null);
      setProbingSize(false);
      return;
    }
    const seq = ++sizeProbeSeqRef.current;
    setProbingSize(true);
    const timer = window.setTimeout(() => {
      const payload = getProjectPayload();
      const cleanW = Math.max(128, width - (width % 2));
      const cleanH = Math.max(128, height - (height % 2));
      const probeCfg: ExportConfig = {
        outputPath: '',
        audioOnly: isAudioOnly,
        audioFormat: isAudioOnly ? audioFormat : undefined,
        width: cleanW,
        height: cleanH,
        fps,
        preset,
        encoder,
        codec,
        quality,
        rateControl,
        targetBitrateMbps: rateControl === 'vbr' ? targetBitrateMbps : undefined,
        maxBitrateMbps: rateControl === 'vbr' ? Math.max(targetBitrateMbps, maxBitrateMbps) : undefined,
        gopFrames,
        audioSampleRate,
        audioBitrateKbps,
        audioVoicePolish,
        audioDuckMusic,
        useInOutRange: hasValidRange && useInOutRange,
        aiEnhance: 'none',
        performanceMode: 'smooth',
      };
      window.shutdacut!
        .probeExportSize!(payload, probeCfg)
        .then((res) => {
          if (sizeProbeSeqRef.current !== seq) return;
          setSizeProbe(res);
          setProbingSize(false);
        })
        .catch(() => {
          if (sizeProbeSeqRef.current !== seq) return;
          setSizeProbe(null);
          setProbingSize(false);
        });
    }, 550);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    exportModalOpen,
    exporting,
    isAudioOnly,
    audioFormat,
    manifest.durSec,
    width,
    height,
    fps,
    preset,
    encoder,
    codec,
    quality,
    rateControl,
    targetBitrateMbps,
    maxBitrateMbps,
    gopFrames,
    audioSampleRate,
    audioBitrateKbps,
    audioVoicePolish,
    audioDuckMusic,
    hasValidRange,
    useInOutRange,
    getProjectPayload,
  ]);

  // Single monotonic wall-clock ticker for Time Elapsed (never jumps backward!)
  useEffect(() => {
    if (!exporting) return;
    if (!exportStartRef.current) exportStartRef.current = Date.now();
    const timer = window.setInterval(() => {
      if (exportStartRef.current) {
        setLiveWallSec((Date.now() - exportStartRef.current) / 1000);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [exporting]);

  useEffect(() => {
    if (!window.shutdacut) return;
    return window.shutdacut.onExportProgress((ev) => {
      if (ev.jobId && ev.jobId !== activeJobId.current) return;
      setProgress((prev) => {
        if (!prev || ev.stage === 'preparing' || ev.stage === 'cancelled' || ev.stage === 'error') {
          return ev;
        }
        // Preserve telemetry fields across partial events (like 97% muxing) so HUD cards never blink to "—"
        return {
          ...prev,
          ...ev,
          speed: ev.speed ?? prev.speed,
          fps: ev.fps ?? prev.fps,
          etaSec: ev.stage === 'done' ? 0 : ev.etaSec !== undefined ? ev.etaSec : prev.etaSec,
          renderedSec: ev.renderedSec ?? prev.renderedSec,
          totalSec: ev.totalSec ?? prev.totalSec,
          engineLabel: ev.engineLabel ?? prev.engineLabel,
          completedChunks: ev.completedChunks ?? prev.completedChunks,
          totalChunks: ev.totalChunks ?? prev.totalChunks,
          writtenBytes: ev.writtenBytes ?? prev.writtenBytes,
        };
      });
      if (ev.stage === 'done' || ev.stage === 'error' || ev.stage === 'cancelled') {
        if (batchRunningRef.current && ev.stage === 'done') {
          return;
        }
        if (exportStartRef.current) {
          const totalSec = (Date.now() - exportStartRef.current) / 1000;
          setLiveWallSec(totalSec);
          setFinalElapsedSec(totalSec);
        } else if (ev.elapsedSec !== undefined) {
          setFinalElapsedSec(ev.elapsedSec);
        }
        setExporting(false);
        exportStartRef.current = null;
        if (ev.stage === 'done') {
          if (chimeRef.current) playCompletionChime();
          if (openFolderRef.current && ev.outputPath) {
            window.shutdacut?.revealInFolder(ev.outputPath);
          }
        }
      }
    });
  }, []);

  if (!exportModalOpen) return null;
  const settings:DeliverySettings = {
    preset,width:width-width%2,height:height-height%2,fps,codec,encoder,quality,rateControl,targetBitrateMbps,
    maxBitrateMbps,gopFrames,audioSampleRate,audioBitrateKbps,audioVoicePolish,audioDuckMusic,aiEnhance,
  };
  const sampleId = sampleKey(settings,capabilities.gpuName,capabilities.gpuVramMb,ngxCaps?.engineDir);
  const sampledAt = lastPassed(sampleId);
  function restoreSettings(next:DeliverySettings) {
    setPreset(next.preset);
    setWidth(next.width);
    setHeight(next.height);
    setFps(next.fps);
    setCodec(next.codec);
    setEncoder(next.encoder);
    setQuality(next.quality);
    setRateControl(next.rateControl);
    setTargetBitrateMbps(next.targetBitrateMbps);
    setMaxBitrateMbps(next.maxBitrateMbps);
    setGopFrames(next.gopFrames);
    setAudioSampleRate(next.audioSampleRate);
    setAudioBitrateKbps(next.audioBitrateKbps);
    setAudioVoicePolish(next.audioVoicePolish);
    setAudioDuckMusic(next.audioDuckMusic);
    setAiEnhance(next.aiEnhance);
    setTargetSizeMb(null);
    setProgress(null);
    setAiCheck('idle');
  }

  const applyPreset = (id: ExportPresetId) => {
    const p = presetCards.find((c) => c.id === id);
    if (!p) return;
    setTargetSizeMb(null);
    setPreset(id);
    setWidth(p.width);
    setHeight(p.height);
    setFps(p.fps);
    setRateControl(p.rateControl);
    setTargetBitrateMbps(p.targetBitrateMbps);
    setMaxBitrateMbps(p.maxBitrateMbps);
    setGopFrames(p.gopFrames);
    setAudioSampleRate(p.audioSampleRate);
    setAudioBitrateKbps(p.audioBitrateKbps);
    setQuality(p.quality);
  };

  const applyTargetSizeAutoFit = (mb: number) => {
    const cleanMb = Math.max(2, Math.min(4096, Number(mb) || 50));
    const durSec = Math.max(0.5, manifest.durSec);
    // Reserve AAC audio budget + 8% MP4 mux/VBR headroom
    const totalBitsPerSec = (cleanMb * 1024 * 1024 * 8) / durSec;
    const effectiveAudioKbps = cleanMb <= 25 && durSec > 60 ? 128 : audioBitrateKbps;
    if (effectiveAudioKbps !== audioBitrateKbps) {
      setAudioBitrateKbps(effectiveAudioKbps as 128 | 192 | 256 | 320);
    }
    const videoBps = Math.max(350_000, (totalBitsPerSec - effectiveAudioKbps * 1000) * 0.92);
    const vbrMbps = Math.max(0.4, Math.min(180, Math.round((videoBps / 1_000_000) * 10) / 10));
    setTargetSizeMb(cleanMb);
    setCustomTargetInput(String(cleanMb));
    setRateControl('vbr');
    setTargetBitrateMbps(vbrMbps);
    setMaxBitrateMbps(Math.round(vbrMbps * 1.2 * 10) / 10);
  };

  const tightenTargetSizeFit = () => {
    if (!targetSizeMb || !sizeProbe?.ok || sizeProbe.measuredTotalBytes <= 0) return;
    const targetBytes = targetSizeMb * 1024 * 1024;
    const ratio = (targetBytes / sizeProbe.measuredTotalBytes) * 0.92;
    const nextMbps = Math.max(0.35, Math.min(180, Math.round(targetBitrateMbps * ratio * 10) / 10));
    setRateControl('vbr');
    setTargetBitrateMbps(nextMbps);
    setMaxBitrateMbps(Math.round(nextMbps * 1.15 * 10) / 10);
  };

  const buildPayloadForAspect = (basePayload: ProjectPayload, targetW: number, targetH: number): ProjectPayload => {
    const targetAspect = targetW >= targetH ? '16:9' : '9:16';
    const baseIsLandscape = sourceW >= sourceH;
    const targetIsLandscape = targetW >= targetH;
    if (baseIsLandscape === targetIsLandscape) {
      return { ...basePayload, aspectRatio: targetAspect };
    }
    // Companion aspect pass: auto-enable clean contain + blurred-bg framing on mismatched visual clips
    return {
      ...basePayload,
      aspectRatio: targetAspect,
      clips: basePayload.clips.map((c) => {
        if (c.kind !== 'video' && c.kind !== 'image') return c;
        return {
          ...c,
          transform: {
            ...c.transform,
            fit: 'contain',
            x: 0,
            y: 0,
            scale: 1,
          },
          videoFx: {
            ...c.videoFx,
            blurBg: true,
            blurBgStrength: c.videoFx?.blurBgStrength ?? 0.65,
          },
        };
      }),
    };
  };

  const showExportFailure = (err: unknown) => {
    const error = err instanceof Error ? err.message : String(err);
    setProgress(cancelRequested.current || error === 'Export cancelled'
      ? { stage: 'cancelled', percent: 0, message: 'Export cancelled.' }
      : { stage: 'error', percent: 0, message: 'Export stopped', error });
  };

  const handleBatchMultiAspectExport = async () => {
    if (!window.shutdacut?.pickExportFolder) {
      pushToast('Batch Multi-Aspect export runs inside Electron desktop', 'info');
      return;
    }
    const basePayload = getProjectPayload();
    if (basePayload.clips.length === 0) {
      pushToast('Timeline is empty — add a clip first', 'info');
      return;
    }
    setIsPlaying(false);
    const outDir = await window.shutdacut.pickExportFolder(currentProjectRef());
    if (!outDir) return;

    const safeBase = projectName.replace(/[^a-zA-Z0-9-_ ]/g, '').trim() || 'ShutDaCut-Export';
    const sep = outDir.includes('\\') ? '\\' : '/';
    const cleanDir = outDir.replace(/[\\/]+$/, '');
    const passes: Array<{ label: string; w: number; h: number; file: string }> = [
      { label: '16:9 Landscape', w: 1920, h: 1080, file: `${cleanDir}${sep}${safeBase}_16x9.mp4` },
      { label: '9:16 Reels / Shorts', w: 1080, h: 1920, file: `${cleanDir}${sep}${safeBase}_9x16.mp4` },
    ];

    exportStartRef.current = Date.now();
    cancelRequested.current = false;
    batchRunningRef.current = true;
    setLiveWallSec(0);
    setFinalElapsedSec(null);
    setExporting(true);
    setIsExporting(true);

    let exportedCount = 0;
    let lastOutputPath = '';
    try {
      for (let i = 0; i < passes.length; i++) {
        if (cancelRequested.current) throw new Error('Export cancelled');
        const pass = passes[i];
        setBatchStatus(`Batch ${i + 1}/${passes.length}: ${pass.label}`);
        const passPayload = buildPayloadForAspect(basePayload, pass.w, pass.h);
        const cfg: ExportConfig = {
          job: { id: crypto.randomUUID(), source:'batch', projectPath:currentProjectPath },
          outputPath: pass.file,
          uniqueOutput: true,
          width: pass.w,
          height: pass.h,
          fps,
          preset: pass.w >= pass.h ? 'youtube_1080' : 'reels',
          encoder,
          codec,
          quality,
          rateControl,
          targetBitrateMbps: rateControl === 'vbr' ? targetBitrateMbps : undefined,
          maxBitrateMbps: rateControl === 'vbr' ? Math.max(targetBitrateMbps, maxBitrateMbps) : undefined,
          gopFrames,
          audioSampleRate,
          audioBitrateKbps,
          audioVoicePolish,
          audioDuckMusic,
          useInOutRange: hasValidRange && useInOutRange,
          aiEnhance: 'none',
          performanceMode: 'smooth',
        };

        activeJobId.current = cfg.job!.id;
        let createdTitleFiles: string[] = [];
        try {
          const check = await window.shutdacut.checkExportAi(passPayload, cfg);
          if (!check.ok) throw new Error(check.error);
          const renderedTitles = await renderTitleOverlaysForExport(passPayload, cfg, (msg, pct) => {
            setProgress({
              stage: 'preparing', jobId: cfg.job!.id,
              percent: pct,
              elapsedSec: exportStartRef.current ? (Date.now() - exportStartRef.current) / 1000 : 0,
              totalSec: manifest.durSec,
              message: `[${i + 1}/2 ${pass.label}] ${msg}`,
            });
          }, () => cancelRequested.current);
          createdTitleFiles = renderedTitles.createdFiles;
          if (cancelRequested.current) throw new Error('Export cancelled');
          if (Object.keys(renderedTitles.titleOverlayPaths).length > 0) {
            cfg.titleOverlayPaths = renderedTitles.titleOverlayPaths;
          }
          if (Object.keys(renderedTitles.backdropMediaPaths).length > 0) {
            cfg.backdropMediaPaths = renderedTitles.backdropMediaPaths;
          }
          const res = await window.shutdacut.startExport(passPayload, cfg);
          if (!res.ok) {
            if (res.error && res.error !== 'Export cancelled') {
              pushToast(`Batch ${pass.label} failed: ${res.error}`, 'error');
            }
            break;
          }
          exportedCount += 1;
          lastOutputPath = res.outputPath || pass.file;
        } catch (error) {
          await window.shutdacut.endRenderPreparation(cfg.job!.id, String(error), cancelRequested.current).catch(() => {});
          throw error;
        } finally {
          activeJobId.current = null;
          if (createdTitleFiles.length > 0) {
            window.shutdacut.cleanupTitleOverlays?.(createdTitleFiles).catch(() => {});
          }
        }
      }
      if (exportedCount === 2) {
        pushToast('Batch exported 16:9 + 9:16 MP4s!', 'success');
        if (chimeRef.current) playCompletionChime();
        if (lastOutputPath && openFolderRef.current) {
          window.shutdacut.revealInFolder(lastOutputPath);
        }
      }
    } catch (err) {
      showExportFailure(err);
    } finally {
      batchRunningRef.current = false;
      setBatchStatus(null);
      setIsExporting(false);
      setExporting(false);
    }
  };

  const handleStartExport = async () => {
    if (aiPlan?.problem) return;
    if (!window.shutdacut) {
      pushToast('FFmpeg export runs inside Electron desktop', 'info');
      return;
    }
    const payload = getProjectPayload();
    if (payload.clips.length === 0) {
      pushToast('Timeline is empty — add a clip first', 'info');
      return;
    }

    setIsPlaying(false);

    const safeBase = projectName.replace(/[^a-zA-Z0-9-_ ]/g, '').trim() || 'ShutDaCut-Export';
    const defaultExt = isAudioOnly ? activeAudioSpec.ext : '.mp4';
    const outputPath = await window.shutdacut.pickExportPath(
      `${safeBase}${defaultExt}`,
      currentProjectRef(),
      isAudioOnly ? audioFormat : undefined
    );
    if (!outputPath) return;

    const cleanW = Math.max(128, width - (width % 2));
    const cleanH = Math.max(128, height - (height % 2));

    const cfg: ExportConfig = {
      job: { id: crypto.randomUUID(), source:'studio', projectPath:currentProjectPath },
      outputPath,
      audioOnly: isAudioOnly,
      audioFormat: isAudioOnly ? audioFormat : undefined,
      width: cleanW,
      height: cleanH,
      fps,
      preset,
      encoder,
      codec,
      quality,
      rateControl,
      targetBitrateMbps: rateControl === 'vbr' ? targetBitrateMbps : undefined,
      maxBitrateMbps: rateControl === 'vbr' ? Math.max(targetBitrateMbps, maxBitrateMbps) : undefined,
      gopFrames,
      audioSampleRate: isAudioOnly && activeAudioSpec.fixedSampleRate ? activeAudioSpec.fixedSampleRate : audioSampleRate,
      audioBitrateKbps,
      audioVoicePolish,
      audioDuckMusic,
      useInOutRange: hasValidRange && useInOutRange,
      aiEnhance: isAudioOnly ? 'none' : aiEnhance,
      performanceMode: 'smooth',
    };

    exportStartRef.current = Date.now();
    setLiveWallSec(0);
    setFinalElapsedSec(null);
    cancelRequested.current = false;
    setExporting(true);
    setProgress({
      stage: 'preparing', jobId: cfg.job!.id,
      percent: 2,
      elapsedSec: 0,
      totalSec: manifest.durSec,
      message: isAudioOnly
        ? `Mixing & encoding ${activeAudioSpec.label}…`
        : aiPlan
          ? 'Checking AI on the opening frames...'
          : 'Preparing Motion Titles & GPU Pipeline…',
    });

    activeJobId.current = cfg.job!.id;
    let createdTitleFiles: string[] = [];
    try {
      if (!aiPlan) {
        const check = await window.shutdacut.checkExportAi(payload, cfg);
        if (!check.ok) throw new Error(check.error);
      } else {
        setAiCheck('checking');
        setIsExporting(true);
        await new Promise((r) => window.setTimeout(r, 90));
        const check = cancelRequested.current ? { ok: false, error: 'Export cancelled' }
          : await window.shutdacut.checkExportAi(payload, cfg).catch((err: Error) => ({ ok: false, error: err.message }));
        if (!check.ok || cancelRequested.current) {
          const cancelled = cancelRequested.current || check.error === 'Export cancelled';
          setAiCheck(cancelled ? 'idle' : 'failed');
          setProgress(cancelled
            ? { stage: 'cancelled', percent: 0, message: 'Export cancelled.' }
            : { stage: 'error', percent: 0, message: 'AI check failed before rendering', error: check.error });
          exportStartRef.current = null;
          return;
        }
        rememberPass(sampleId);
        setAiCheck('passed');
      }
      if (!isAudioOnly) {
        const renderedTitles = await renderTitleOverlaysForExport(payload, cfg, (msg, pct) => {
          setProgress({
            stage: 'preparing', jobId: cfg.job!.id,
            percent: pct,
            elapsedSec: exportStartRef.current ? (Date.now() - exportStartRef.current) / 1000 : 0,
            totalSec: manifest.durSec,
            message: msg,
          });
        }, () => cancelRequested.current);
        createdTitleFiles = renderedTitles.createdFiles;
        if (Object.keys(renderedTitles.titleOverlayPaths).length > 0) {
          cfg.titleOverlayPaths = renderedTitles.titleOverlayPaths;
        }
        if (Object.keys(renderedTitles.backdropMediaPaths).length > 0) {
          cfg.backdropMediaPaths = renderedTitles.backdropMediaPaths;
        }
      }

      // Release all preview <video> hardware decoders (~2 GB VRAM on 4K timelines) before FFmpeg GPU render starts!
      setIsExporting(true);
      await new Promise((r) => window.setTimeout(r, isAudioOnly ? 30 : 90));

      if (cancelRequested.current) {
        setProgress({ stage: 'cancelled', percent: 0, message: 'Export cancelled.' });
        return;
      }
      const res = await window.shutdacut.startExport(payload, cfg);
      setExporting(false);
      if (res.ok) {
        if (isAudioOnly) pushToast(`${activeAudioSpec.label} exported successfully`, 'success');
        else if (res.warning) pushToast('Original MP4 saved without AI enhancement', 'info');
        else pushToast('MP4 exported successfully', 'success');
      } else if (res.error && res.error !== 'Export cancelled') {
        pushToast(`Export failed: ${res.error}`, 'error');
      }
    } catch (err) {
      await window.shutdacut.endRenderPreparation(cfg.job!.id, String(err), cancelRequested.current).catch(() => {});
      showExportFailure(err);
    } finally {
      if (cancelRequested.current) await window.shutdacut.endRenderPreparation(cfg.job!.id, 'Export cancelled', true).catch(() => {});
      activeJobId.current = null;
      setIsExporting(false);
      setExporting(false);
      if (createdTitleFiles.length > 0) {
        window.shutdacut.cleanupTitleOverlays?.(createdTitleFiles).catch(() => {});
      }
    }
  };

  const handleCopyPath = async () => {
    if (!progress?.outputPath) return;
    try {
      await navigator.clipboard.writeText(progress.outputPath);
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const gpuVramGb = capabilities.gpuVramMb ? (capabilities.gpuVramMb / 1024).toFixed(1) : null;
  const plannedEngine = isAudioOnly
    ? `Audio Master (${activeAudioSpec.label})`
    : encoder === 'x264' || !capabilities.nvencAvailable
      ? codec === 'hevc'
        ? 'Software CPU (x265)'
        : 'Software CPU (x264)'
      : 'Hardware GPU';
  const pixels = width * height;
  const hiFps = fps >= 48;
  const autoBitrateMbps =
    pixels >= 5_000_000
      ? quality === 'high'
        ? hiFps ? 60 : 45
        : quality === 'fast'
          ? hiFps ? 32 : 24
          : hiFps ? 48 : 35
      : pixels >= 3_000_000
        ? quality === 'high' ? 30 : quality === 'fast' ? 16 : 22
        : pixels >= 1_500_000
          ? quality === 'high' ? 22 : quality === 'fast' ? 10 : 16
          : quality === 'high' ? 12 : quality === 'fast' ? 5 : 8;

  const displayedElapsed =
    progress?.stage === 'done' && finalElapsedSec !== null ? finalElapsedSec : liveWallSec;
  const displayedEta =
    progress?.stage === 'done'
      ? 0
      : progress?.etaSec !== undefined && progress.etaSec !== null
        ? progress.etaSec
        : null;

  const finishingSummaryPills = [
    audioDuckMusic ? 'Duck A2' : null,
    audioVoicePolish ? 'Voice Polish' : null,
    openFolderOnDone ? 'Open Folder' : null,
    chimeOnDone ? 'Chime' : null,
    aiEnhance !== 'none' ? `NGX ${aiEnhance.toUpperCase()}` : null,
  ].filter(Boolean) as string[];

  const advancedSummary = [
    encoder === 'x264' ? `CPU ${codec === 'hevc' ? 'x265' : 'x264'}` : 'Hardware GPU',
    rateControl === 'vbr' ? `VBR ${targetBitrateMbps}M` : 'Auto CQ',
    `GOP ${gopFrames}`,
    targetSizeMb !== null ? `≤ ${targetSizeMb} MB` : null,
  ].filter(Boolean).join(' · ');

  const cleanProgressTitle = (() => {
    if (!progress) return 'Ready to render';
    if (progress.stage === 'done') return 'Export complete';
    if (progress.stage === 'error') return 'Export failed';
    if (progress.stage === 'cancelled') return 'Export cancelled';
    const msg = progress.message || '';
    if (/finaliz|mux/i.test(msg)) return 'Finalizing MP4…';
    if (/audio|mix/i.test(msg)) return 'Mixing audio…';
    if (/initializ/i.test(msg)) return 'Initializing encoder…';
    if (/stage 2|ai|ngx|vsr|dlss/i.test(msg)) return 'AI GPU Enhance (Stage 2)…';
    if (progress.stage === 'encoding') return 'Encoding video…';
    if (progress.stage === 'preparing') return 'Preparing timeline…';
    return msg;
  })();

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[3px] flex items-center justify-center p-4 sm:p-6">
      <div className="relative w-[92vw] max-w-[1220px] max-h-[88vh] flex flex-col rounded-xl bg-carbon-850 border border-[var(--hairline-strong)] shadow-2xl overflow-hidden">
        {showHistory && <RenderHistoryPanel projectId={projectId} projectPath={currentProjectPath}
          onClose={() => setShowHistory(false)} />}
        {/* Header */}
        <div className="px-6 py-3 border-b border-[var(--hairline)] flex items-center justify-between shrink-0 bg-carbon-900/60">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-signal-500/15 border border-signal-500/35 flex items-center justify-center text-signal-400">
              <Film className="w-4 h-4" />
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-bold tracking-tight text-[#F1F3F5]">Export Studio</h2>
              <span className="px-2 py-0.5 rounded bg-carbon-800 border border-[var(--hairline)] text-[10px] font-mono text-signal-400">
                {plannedEngine}
              </span>
              {capabilities.gpuName && (
                <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded bg-carbon-800 border border-[var(--hairline)] text-[10px] font-mono text-[#9AA0AC]">
                  {capabilities.gpuName.replace(/^NVIDIA GeForce\s+/i, '')}
                  {gpuVramGb ? ` · ${gpuVramGb} GB` : ''}
                </span>
              )}
            </div>
          </div>
          <div className="ml-auto mr-2 shrink-0 flex items-center gap-1.5">
            {window.shutdacut?.openRenderMonitor && (
              <button
                onClick={() => window.shutdacut?.openRenderMonitor?.()}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs text-signal-400 border border-signal-500/35 bg-signal-500/10 hover:bg-signal-500/20 transition-colors"
                title="Open detached Live GPU Telemetry & Render Log Window"
              >
                <Gauge className="w-3.5 h-3.5" /> Live Logs
              </button>
            )}
            <button onClick={() => setShowHistory(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs text-ink border border-[var(--hairline)] hover:bg-carbon-750">
              <Clock className="w-3.5 h-3.5" /> Render history
            </button>
          </div>
          <button
            onClick={() => !exporting && setExportModalOpen(false)}
            disabled={exporting}
            className="p-1.5 rounded-lg hover:bg-carbon-750 text-[#9AA0AC] disabled:opacity-40 transition-colors"
            title="Close Export Studio"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Main Two-Column Studio Workspace */}
        <div className="flex-1 overflow-y-auto sidebar-scroll grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-[var(--hairline)]">
          {/* LEFT COLUMN (~58%): Presets & Encoding Controls */}
          <div className="lg:col-span-7 p-5 sm:p-6 space-y-4">
            {/* Output Mode Switcher: Video (MP4) vs Audio Only (Music) */}
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-carbon-900 border border-[var(--hairline)]">
              <button
                type="button"
                disabled={exporting}
                onClick={() => setExportMode('video')}
                className={`h-8 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-all ${
                  !isAudioOnly
                    ? 'bg-carbon-750 text-[#F1F3F5] border border-signal-500/50 shadow-sm'
                    : 'text-[#9AA0AC] hover:text-[#F1F3F5] border border-transparent'
                }`}
              >
                <Film className="w-3.5 h-3.5 text-signal-400" />
                <span>Video (MP4)</span>
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => setExportMode('audio')}
                className={`h-8 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-all ${
                  isAudioOnly
                    ? 'bg-carbon-750 text-[#F1F3F5] border border-signal-500/50 shadow-sm'
                    : 'text-[#9AA0AC] hover:text-[#F1F3F5] border border-transparent'
                }`}
              >
                <Music2 className="w-3.5 h-3.5 text-signal-400" />
                <span>Audio Only (Music)</span>
              </button>
            </div>

            {!isAudioOnly && (
              <SavedPresets settings={settings} apply={restoreSettings} disabled={exporting} caps={ngxCaps}/>
            )}

            {isAudioOnly ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-[#636976]">
                    Audio Format
                  </span>
                  <span className="text-[10px] font-mono text-[#636976]">
                    Full timeline mix · EQ · Fades · Crossfades
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {AUDIO_FORMAT_CARDS.map((f) => {
                    const active = audioFormat === f.id;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        disabled={exporting}
                        onClick={() => {
                          setAudioFormat(f.id);
                          if (f.fixedSampleRate) setAudioSampleRate(f.fixedSampleRate);
                        }}
                        className={`px-3 py-2.5 rounded-lg border text-left transition-all ${
                          active
                            ? 'bg-carbon-750 border-signal-500 text-[#F1F3F5] shadow-[0_0_0_1px_rgba(242,140,40,0.25)]'
                            : 'bg-carbon-900 border-[var(--hairline)] text-[#9AA0AC] hover:border-[var(--hairline-strong)] hover:text-[#F1F3F5]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-xs font-semibold truncate">{f.label}</span>
                          <span className="text-[9px] font-mono text-signal-400">{f.ext}</span>
                        </div>
                        <div className="text-[10px] text-[#636976] mt-0.5 truncate">{f.desc}</div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
            /* Platform Delivery Presets — Compact 4-column pills (2 neat rows) */
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#636976]">
                  Delivery Presets
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {presetCards.map((p) => {
                  const active = preset === p.id && width===p.width && height===p.height && fps===p.fps;
                  return (
                    <button
                      key={p.id}
                      disabled={exporting}
                      onClick={() => applyPreset(p.id)}
                      className={`px-2.5 py-2 rounded-lg border text-left transition-all ${
                        active
                          ? 'bg-carbon-750 border-signal-500 text-[#F1F3F5] shadow-[0_0_0_1px_rgba(242,140,40,0.25)]'
                          : 'bg-carbon-900 border-[var(--hairline)] text-[#9AA0AC] hover:border-[var(--hairline-strong)] hover:text-[#F1F3F5]'
                      }`}
                    >
                      <div className="text-[11px] font-semibold truncate">{p.label}</div>
                      <div className="text-[10px] font-mono text-[#636976] mt-0.5 truncate">
                        {p.width}×{p.height} · {p.fps}p
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
            )}

            {/* Video & Audio Encoding Panel */}
            <div className="rounded-xl bg-carbon-900/75 border border-[var(--hairline)] p-4 space-y-3">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#636976]">
                {isAudioOnly ? 'Audio Master Settings' : 'Format & Quality'}
              </div>

              {isAudioOnly ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-[#9AA0AC]">Sample Rate</label>
                    <select
                      disabled={exporting || Boolean(activeAudioSpec.fixedSampleRate)}
                      value={activeAudioSpec.fixedSampleRate ?? audioSampleRate}
                      onChange={(e) => setAudioSampleRate(Number(e.target.value) as 44100 | 48000)}
                      className="w-full h-8 px-2.5 rounded-md bg-carbon-850 border border-[var(--hairline-strong)] text-xs font-mono text-[#F1F3F5] outline-none disabled:opacity-60"
                    >
                      <option value={48000}>48 kHz (Studio / Video Standard)</option>
                      <option value={44100}>44.1 kHz (CD / Music Standard)</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-[#9AA0AC]">
                      {activeAudioSpec.lossless ? 'Bit Depth / Compression' : 'Bitrate'}
                    </label>
                    {activeAudioSpec.lossless ? (
                      <div className="h-8 px-2.5 rounded-md bg-carbon-850/70 border border-[var(--hairline)] text-xs font-mono text-emerald-400 flex items-center">
                        {audioFormat === 'wav24'
                          ? 'Lossless · 24-bit PCM Stereo'
                          : audioFormat === 'wav'
                            ? 'Lossless · 16-bit PCM Stereo'
                            : 'Lossless · FLAC Level 5 Stereo'}
                      </div>
                    ) : (
                      <select
                        disabled={exporting}
                        value={audioBitrateKbps}
                        onChange={(e) => setAudioBitrateKbps(Number(e.target.value) as 128 | 192 | 256 | 320)}
                        className="w-full h-8 px-2.5 rounded-md bg-carbon-850 border border-[var(--hairline-strong)] text-xs font-mono text-[#F1F3F5] outline-none"
                      >
                        <option value={320}>320 kbps (Max Quality)</option>
                        <option value={256}>256 kbps (High Quality)</option>
                        <option value={192}>192 kbps (Standard)</option>
                        <option value={128}>128 kbps (Compact)</option>
                      </select>
                    )}
                  </div>
                </div>
              ) : (
              <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[#9AA0AC]">Width</label>
                  <input
                    type="number"
                    min={128}
                    max={7680}
                    step={2}
                    disabled={exporting}
                    value={width}
                    onChange={(e) => setWidth(Math.max(128, Number(e.target.value) || 1920))}
                    className="w-full h-8 px-2.5 rounded-md bg-carbon-850 border border-[var(--hairline-strong)] text-xs font-mono text-[#F1F3F5] outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[#9AA0AC]">Height</label>
                  <input
                    type="number"
                    min={128}
                    max={4320}
                    step={2}
                    disabled={exporting}
                    value={height}
                    onChange={(e) => setHeight(Math.max(128, Number(e.target.value) || 1080))}
                    className="w-full h-8 px-2.5 rounded-md bg-carbon-850 border border-[var(--hairline-strong)] text-xs font-mono text-[#F1F3F5] outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[#9AA0AC]">Frame Rate</label>
                  <select
                    disabled={exporting}
                    value={fps}
                    onChange={(e) => setFps(Number(e.target.value))}
                    className="w-full h-8 px-2.5 rounded-md bg-carbon-850 border border-[var(--hairline-strong)] text-xs text-[#F1F3F5] outline-none"
                  >
                    {![24,25,30,50,60].includes(fps) && <option value={fps}>{fps} fps</option>}
                    <option value={24}>24 fps</option>
                    <option value={25}>25 fps</option>
                    <option value={30}>30 fps</option>
                    <option value={50}>50 fps</option>
                    <option value={60}>60 fps</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[#9AA0AC]">Codec</label>
                  <select
                    disabled={exporting}
                    value={codec}
                    onChange={(e) => setCodec(e.target.value as 'h264' | 'hevc')}
                    className="w-full h-8 px-2.5 rounded-md bg-carbon-850 border border-[var(--hairline-strong)] text-xs text-[#F1F3F5] outline-none"
                  >
                    <option value="h264">H.264 (MP4)</option>
                    <option value="hevc">H.265 / HEVC</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[#9AA0AC]">Quality Tier</label>
                  <select
                    disabled={exporting}
                    value={quality}
                    onChange={(e) => setQuality(e.target.value as 'fast' | 'balanced' | 'high')}
                    className="w-full h-8 px-2.5 rounded-md bg-carbon-850 border border-[var(--hairline-strong)] text-xs text-[#F1F3F5] outline-none"
                  >
                    <option value="fast">Fast Draft</option>
                    <option value="balanced">Balanced</option>
                    <option value="high">Master Quality</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[#9AA0AC] flex items-center gap-1.5">
                    <Volume2 className="w-3.5 h-3.5 text-signal-400" />
                    <span>Audio (AAC)</span>
                  </label>
                  <select
                    disabled={exporting}
                    value={`${audioSampleRate}-${audioBitrateKbps}`}
                    onChange={(e) => {
                      const [sr, br] = e.target.value.split('-').map(Number);
                      setAudioSampleRate(sr as 44100 | 48000);
                      setAudioBitrateKbps(br as 128 | 192 | 256 | 320);
                    }}
                    className="w-full h-8 px-2.5 rounded-md bg-carbon-850 border border-[var(--hairline-strong)] text-xs font-mono text-[#F1F3F5] outline-none"
                  >
                    <option value="48000-320">48 kHz · 320k (Studio)</option>
                    <option value="48000-256">48 kHz · 256k (Reels)</option>
                    <option value="48000-192">48 kHz · 192k (Standard)</option>
                    <option value="48000-128">48 kHz · 128k (Social)</option>
                    <option value="44100-320">44.1 kHz · 320k (CD Studio)</option>
                    <option value="44100-256">44.1 kHz · 256k (CD High)</option>
                    <option value="44100-192">44.1 kHz · 192k (CD Standard)</option>
                    <option value="44100-128">44.1 kHz · 128k (Compact)</option>
                  </select>
                </div>
              </div>

              {rateControl === 'vbr' && (
                <div className="pt-2.5 border-t border-[var(--hairline)] space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[#9AA0AC]">Target Bitrate (VBR)</span>
                    <span className="font-mono font-semibold text-signal-400">
                      {targetBitrateMbps} Mbps
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={100}
                    step={0.5}
                    disabled={exporting}
                    value={targetBitrateMbps}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setTargetSizeMb(null);
                      setTargetBitrateMbps(v);
                      setMaxBitrateMbps(Math.round(v * 1.25 * 10) / 10);
                    }}
                    className="w-full accent-signal-500"
                  />
                </div>
              )}
              </>
              )}

              {hasValidRange && (
                <label className="flex items-center justify-between cursor-pointer pt-2.5 border-t border-[var(--hairline)]">
                  <div>
                    <div className="text-xs font-medium text-signal-400">Export Marked In / Out Range Only</div>
                    <div className="text-[10px] font-mono text-[#636976]">
                      {formatClock(inPointMs! / 1000)} → {formatClock(outPointMs! / 1000)} ({formatClock((outPointMs! - inPointMs!) / 1000)})
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={exporting}
                    onClick={() => setUseInOutRange(!useInOutRange)}
                    className={`pro-switch ${useInOutRange ? 'is-on' : ''}`}
                  >
                    <span className="pro-switch-thumb" />
                  </button>
                </label>
              )}

              {/* Collapsible Advanced Encoding & Target-Size Auto-Fit Drawer (Video only) */}
              {!isAudioOnly && (
              <div className="pt-2 border-t border-[var(--hairline)]">
                <button
                  type="button"
                  onClick={() => setAdvancedOpen((v) => !v)}
                  className="w-full flex items-center justify-between text-left py-1 group"
                >
                  <span className="flex items-center gap-1.5 text-xs font-medium text-[#9AA0AC] group-hover:text-[#F1F3F5] transition-colors">
                    {advancedOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                    <Target className="w-3.5 h-3.5 text-signal-400" />
                    <span>Advanced Encoding &amp; Target Size</span>
                  </span>
                  {!advancedOpen && (
                    <span className="text-[10px] font-mono text-[#636976] truncate ml-2">
                      {advancedSummary}
                    </span>
                  )}
                </button>

                {advancedOpen && (
                  <div className="pt-3 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-[#9AA0AC]">Encoder</label>
                        <select
                          disabled={exporting}
                          value={encoder === 'x264' ? 'x264' : 'auto'}
                          onChange={(e) => setEncoder(e.target.value as 'auto' | 'x264')}
                          className="w-full h-8 px-2.5 rounded-md bg-carbon-850 border border-[var(--hairline-strong)] text-xs text-[#F1F3F5] outline-none"
                        >
                          {capabilities.nvencAvailable && <option value="auto">Hardware GPU</option>}
                          <option value="x264">Software CPU ({codec === 'hevc' ? 'x265' : 'x264'})</option>
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-[#9AA0AC]">Rate Control</label>
                        <select
                          disabled={exporting}
                          value={rateControl}
                          onChange={(e) => setRateControl(e.target.value as 'cq' | 'vbr')}
                          className="w-full h-8 px-2.5 rounded-md bg-carbon-850 border border-[var(--hairline-strong)] text-xs text-[#F1F3F5] outline-none"
                        >
                          <option value="cq">Auto Quality</option>
                          <option value="vbr">Custom Bitrate (VBR)</option>
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-[#9AA0AC] flex items-center gap-1">
                          <ShieldCheck className="w-3 h-3 text-emerald-400" />
                          <span>Keyframe (GOP)</span>
                        </label>
                        <select
                          disabled={exporting}
                          value={gopFrames}
                          onChange={(e) => setGopFrames(Number(e.target.value))}
                          className="w-full h-8 px-2.5 rounded-md bg-carbon-850 border border-[var(--hairline-strong)] text-xs font-mono text-[#F1F3F5] outline-none"
                        >
                          {![30,60,72,90,120].includes(gopFrames) && <option value={gopFrames}>{gopFrames} frames</option>}
                          <option value={30}>30f (Fast Seek)</option>
                          <option value={60}>60f (Social)</option>
                          <option value={72}>72f (Master)</option>
                          <option value={90}>90f (YouTube 60p)</option>
                          <option value={120}>120f (Compact)</option>
                        </select>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-[#9AA0AC]">Target-Size Auto-Fit</span>
                        {targetSizeMb !== null && (
                          <button
                            type="button"
                            disabled={exporting}
                            onClick={() => {
                              setTargetSizeMb(null);
                              setRateControl('cq');
                            }}
                            className="text-[10px] font-mono text-[#636976] hover:text-[#F1F3F5]"
                          >
                            Reset CQ
                          </button>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {[
                          { mb: 16, label: '16 MB WhatsApp' },
                          { mb: 25, label: '25 MB Discord' },
                          { mb: 50, label: '50 MB Fiverr' },
                          { mb: 100, label: '100 MB' },
                        ].map((opt) => (
                          <button
                            key={opt.mb}
                            type="button"
                            disabled={exporting || manifest.durSec <= 0.1}
                            onClick={() => applyTargetSizeAutoFit(opt.mb)}
                            className={`h-6 px-2 rounded border text-[10px] font-mono transition-colors ${
                              targetSizeMb === opt.mb
                                ? 'bg-signal-500/20 border-signal-500 text-signal-400 font-semibold'
                                : 'bg-carbon-850 border-[var(--hairline-strong)] text-[#9AA0AC] hover:text-[#F1F3F5]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                        <div className="flex items-center gap-1 ml-auto">
                          <input
                            type="number"
                            min={2}
                            max={4096}
                            disabled={exporting}
                            value={customTargetInput}
                            onChange={(e) => setCustomTargetInput(e.target.value)}
                            className="w-14 h-6 px-1.5 rounded bg-carbon-850 border border-[var(--hairline-strong)] text-[10px] font-mono text-[#F1F3F5] outline-none"
                            title="Custom target size in MB"
                          />
                          <button
                            type="button"
                            disabled={exporting || manifest.durSec <= 0.1}
                            onClick={() => applyTargetSizeAutoFit(Number(customTargetInput))}
                            className="h-6 px-2 rounded bg-carbon-800 hover:bg-carbon-750 border border-signal-500/40 text-[10px] font-medium text-signal-400"
                          >
                            Fit MB
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
              )}

              {/* Collapsible Audio Finishing, Post-Actions & AI NGX Drawer */}
              <div className="pt-2 border-t border-[var(--hairline)]">
                <button
                  type="button"
                  onClick={() => setFinishingOpen((v) => !v)}
                  className="w-full flex items-center justify-between text-left py-1 group"
                >
                  <span className="flex items-center gap-1.5 text-xs font-medium text-[#9AA0AC] group-hover:text-[#F1F3F5] transition-colors">
                    {finishingOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                    <SlidersHorizontal className="w-3.5 h-3.5 text-signal-400" />
                    <span>{isAudioOnly ? 'Audio Finishing & Post-Actions' : 'Audio Finishing, Post-Actions & AI Enhance'}</span>
                  </span>
                  {!finishingOpen && finishingSummaryPills.length > 0 && (
                    <span className="text-[10px] font-mono text-[#636976]">
                      {finishingSummaryPills.join(' · ')}
                    </span>
                  )}
                </button>

                {finishingOpen && (
                  <div className="pt-3 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-2.5">
                      <label className="flex items-center justify-between cursor-pointer">
                        <span className="text-xs text-[#F1F3F5]">Auto-Duck Music (A2)</span>
                        <button
                          type="button"
                          disabled={exporting}
                          onClick={() => setAudioDuckMusic(!audioDuckMusic)}
                          className={`pro-switch ${audioDuckMusic ? 'is-on' : ''}`}
                        >
                          <span className="pro-switch-thumb" />
                        </button>
                      </label>

                      <label className="flex items-center justify-between cursor-pointer">
                        <span className="text-xs text-[#F1F3F5]">Dialogue Voice Polish (A1)</span>
                        <button
                          type="button"
                          disabled={exporting}
                          onClick={() => setAudioVoicePolish(!audioVoicePolish)}
                          className={`pro-switch ${audioVoicePolish ? 'is-on' : ''}`}
                        >
                          <span className="pro-switch-thumb" />
                        </button>
                      </label>

                      <label className="flex items-center justify-between cursor-pointer">
                        <span className="text-xs text-[#9AA0AC]">Open Folder When Done</span>
                        <button
                          type="button"
                          disabled={exporting}
                          onClick={() => setOpenFolderOnDone(!openFolderOnDone)}
                          className={`pro-switch ${openFolderOnDone ? 'is-on' : ''}`}
                        >
                          <span className="pro-switch-thumb" />
                        </button>
                      </label>

                      <label className="flex items-center justify-between cursor-pointer">
                        <span className="text-xs text-[#9AA0AC]">Play Completion Chime</span>
                        <button
                          type="button"
                          disabled={exporting}
                          onClick={() => setChimeOnDone(!chimeOnDone)}
                          className={`pro-switch ${chimeOnDone ? 'is-on' : ''}`}
                        >
                          <span className="pro-switch-thumb" />
                        </button>
                      </label>
                    </div>

                    {!isAudioOnly && ngxCaps?.available && (
                      <div className="pt-2.5 border-t border-[var(--hairline)] flex items-center justify-between gap-3">
                        <div className="flex items-center gap-1.5">
                          <Sparkles className="w-3.5 h-3.5 text-signal-400" />
                          <div>
                            <div className="text-xs font-medium text-signal-400">AI GPU Post-Enhance (NGX)</div>
                            <div className="text-[10px] text-[#636976]">Optional Stage 2 RTX VSR / DLSS-FG pass</div>
                          </div>
                        </div>
                        <select
                          disabled={exporting}
                          value={aiEnhance}
                          onChange={(e) => setAiEnhance(e.target.value as ExportAiEnhanceId)}
                          className="h-8 px-2.5 rounded-md bg-carbon-850 border border-[var(--hairline-strong)] text-xs text-[#F1F3F5] outline-none"
                        >
                          <option value="none">Off (Direct GPU)</option>
                          {ngxCaps.vsrAvailable && <option value="vsr_2x">RTX VSR 2× Upscale</option>}
                          {ngxCaps.vsrAvailable && <option value="vsr_4x">RTX VSR 4× Upscale</option>}
                          {ngxCaps.dlssgAvailable && <option value="dlssg_60">DLSS Frame Gen 60fps</option>}
                          {ngxCaps.dlssgAvailable && <option value="dlssg_120">DLSS Frame Gen 120fps</option>}
                          {ngxCaps.dlssgAvailable && <option value="dlssg_240">DLSS Frame Gen 240fps</option>}
                          {ngxCaps.nrAvailable && <option value="dlss5_natural">DLSS 5 Natural</option>}
                          {ngxCaps.nrAvailable && <option value="dlss5_cinematic">DLSS 5 Cinematic</option>}
                        </select>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* RIGHT COLUMN (~42%): Poster Preview, Output Summary & Live Telemetry HUD */}
          <div className="lg:col-span-5 p-5 sm:p-6 flex flex-col gap-4 bg-carbon-900/35">
            {/* Output Summary + Live Poster Frame */}
            <div className="rounded-xl bg-carbon-900 border border-[var(--hairline)] overflow-hidden">
              {!isAudioOnly && posterUrl && (
                <div className="relative w-full aspect-video bg-black border-b border-[var(--hairline)] overflow-hidden">
                  <img
                    src={posterUrl}
                    alt="Current timeline frame"
                    className="w-full h-full object-contain"
                  />
                  <div className="absolute bottom-2 left-2 px-2 py-0.5 rounded bg-black/75 backdrop-blur-sm text-[10px] font-mono text-white/90">
                    {width}×{height} · {fps}fps
                  </div>
                  <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/75 backdrop-blur-sm text-[10px] font-mono text-white/80">
                    {codec === 'hevc' ? 'HEVC' : 'H.264'} · Rec.709
                  </div>
                </div>
              )}

              <div className="p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-sm font-bold text-[#F1F3F5] truncate" title={projectName}>
                    {projectName || 'Untitled Project'}{isAudioOnly ? activeAudioSpec.ext : '.mp4'}
                  </div>
                  <span className="text-[10px] font-mono text-signal-400 uppercase shrink-0">
                    {formatClock(manifest.durSec)}
                  </span>
                </div>

                {aiPlan && !batchStatus && progress?.stage !== 'done' && (
                  <div role="status" className="rounded-lg border border-[var(--hairline-strong)] bg-carbon-850 p-3 text-xs leading-relaxed">
                    <div className="font-semibold text-[#F1F3F5]">AI export check</div>
                    {sampledAt && <p className="text-[10px] text-ink-2">Last GPU sample passed for these settings on {new Date(sampledAt).toLocaleString()}. Each export runs a fresh check.</p>}
                    {aiPlan.problem ? (
                      <p className="text-amber-300">{aiPlan.problem}</p>
                    ) : (
                      <>
                        <p className="text-[#C4C9D2]">Base {aiPlan.base} &rarr; AI {aiPlan.output} (H.264)</p>
                        {aiPlan.warning && aiCheck !== 'passed' && <p className="mt-1 text-amber-300">{aiPlan.warning}</p>}
                        {aiPlan.repeats && <p className="text-amber-300">Above 8×, some output frames may repeat.</p>}
                        {aiCheck === 'failed' ? (
                          <p className="text-amber-300">The sample failed. Your full render hasn't started. Change settings and retry, or turn off AI.</p>
                        ) : aiCheck === 'checking' ? (
                          <p className="text-signal-400">Testing up to 2 seconds of your video on the GPU...</p>
                        ) : (
                          <p className="text-[#A9AFBC]">
                            {aiCheck === 'passed' ? 'Opening sample passed.' : 'We test up to 2 seconds of your video first.'}
                            {' '}If AI fails later, the base MP4 is saved instead.
                          </p>
                        )}
                      </>
                    )}
                    {!exporting && (
                      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 font-semibold text-signal-400">
                        {aiPlan.settings.task === 'dlssg' && (aiPlan.warning || aiPlan.problem || aiCheck === 'failed') && (
                          <>
                            {(fps !== 30 || aiPlan.fps !== 60) && (
                              <button type="button" className="hover:underline"
                                onClick={() => { setFps(30); setAiEnhance('dlssg_60'); }}>
                                Use 30 → 60 fps
                              </button>
                            )}
                            {Math.max(width, height) > 2560 && (
                              <button type="button" className="hover:underline"
                                onClick={() => {
                                  const factor = Math.min(2560 / Math.max(width, height), 1440 / Math.min(width, height));
                                  setWidth(Math.max(128, 2 * Math.round(width * factor / 2)));
                                  setHeight(Math.max(128, 2 * Math.round(height * factor / 2)));
                                }}>
                                Fit within 1440p
                              </button>
                            )}
                            <button type="button" className="hover:underline"
                              onClick={() => { setFps(60); setAiEnhance('none'); }}>
                              Direct 60 fps without AI
                            </button>
                          </>
                        )}
                        <button type="button" className="hover:underline" onClick={() => setAiEnhance('none')}>Turn off AI</button>
                      </div>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="rounded-lg bg-carbon-850 border border-[var(--hairline)] px-2.5 py-2">
                    <div className="text-[10px] text-[#636976]">{isAudioOnly ? 'Audio Spec' : 'Frames & Rate'}</div>
                    <div className="font-mono font-semibold text-[#F1F3F5] mt-0.5 truncate">
                      {isAudioOnly
                        ? `${activeAudioSpec.label} · ${(activeAudioSpec.fixedSampleRate ?? audioSampleRate) / 1000}kHz`
                        : `${manifest.totalFrames.toLocaleString()}f · ${fps}fps`}
                    </div>
                  </div>
                  <div className="rounded-lg bg-carbon-850 border border-[var(--hairline)] px-2.5 py-2">
                    <div className="flex items-center justify-between text-[10px] text-[#636976]">
                      <span>{aiPlan ? 'Base Size' : 'Measured Size'}</span>
                      {probingSize && <Loader2 className="w-2.5 h-2.5 animate-spin text-signal-400" />}
                    </div>
                    <div className="font-mono font-semibold text-[#F1F3F5] mt-0.5 flex items-center justify-between gap-1">
                      <span>
                        {probingSize
                          ? 'Measuring…'
                          : sizeProbe?.ok
                            ? formatBytes(sizeProbe.measuredTotalBytes)
                            : isAudioOnly
                              ? activeAudioSpec.lossless
                                ? 'Lossless PCM/FLAC'
                                : `${audioBitrateKbps} kbps`
                              : rateControl === 'vbr'
                                ? `${targetBitrateMbps}M VBR`
                                : `${autoBitrateMbps}M · ${quality === 'high' ? 'Master' : quality === 'fast' ? 'Draft' : 'Balanced'}`}
                      </span>
                      {!isAudioOnly && targetSizeMb !== null && sizeProbe?.ok && !probingSize && (
                        sizeProbe.measuredTotalBytes <= targetSizeMb * 1024 * 1024 * 1.04 ? (
                          <span className="text-[9px] px-1 rounded bg-emerald-500/20 text-emerald-400">
                            ≤ {targetSizeMb}M
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={tightenTargetSizeFit}
                            className="text-[9px] px-1 rounded bg-amber-500/25 text-amber-300 hover:bg-amber-500/40"
                            title="Measured encode exceeded target MB — click to tighten VBR"
                          >
                            Tighten
                          </button>
                        )
                      )}
                    </div>
                    {sizeProbe?.ok && !probingSize && (
                      <div className="text-[9px] font-mono text-[#636976] truncate mt-0.5">
                        {isAudioOnly
                          ? `${sizeProbe.isExactFullEncode ? 'Exact real encode' : `Real ${sizeProbe.sampleDurationSec.toFixed(1)}s probe`} · ${sizeProbe.measuredBitrateKbps} kbps`
                          : sizeProbe.isExactFullEncode
                            ? `Exact real encode · ${(sizeProbe.measuredBitrateKbps / 1000).toFixed(1)} Mbps`
                            : `Real ${sizeProbe.sampleDurationSec.toFixed(1)}s probe · ${(sizeProbe.measuredBitrateKbps / 1000).toFixed(1)} Mbps`}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {isAudioOnly ? (
                    <>
                      <span className="px-2 py-0.5 rounded bg-carbon-850 border border-[var(--hairline)] text-[10px] font-mono text-[#9AA0AC]">
                        {manifest.audioCount} audio {manifest.audioCount === 1 ? 'clip' : 'clips'}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-carbon-850 border border-[var(--hairline)] text-[10px] font-mono text-[#9AA0AC]">
                        Stereo · {activeAudioSpec.lossless ? 'Lossless' : `${audioBitrateKbps} kbps`}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="px-2 py-0.5 rounded bg-carbon-850 border border-[var(--hairline)] text-[10px] font-mono text-[#9AA0AC]">
                        {manifest.visualCount} clips
                      </span>
                      <span className="px-2 py-0.5 rounded bg-carbon-850 border border-[var(--hairline)] text-[10px] font-mono text-[#9AA0AC]">
                        {audioSampleRate / 1000}kHz · {audioBitrateKbps}k AAC
                      </span>
                      {manifest.lutCount > 0 && (
                        <span className="px-2 py-0.5 rounded bg-signal-500/15 border border-signal-500/30 text-[10px] font-mono text-signal-400">
                          {manifest.lutCount} LUT · 16-bit GPU
                        </span>
                      )}
                      {manifest.captionCount > 0 && (
                        <span className="px-2 py-0.5 rounded bg-carbon-850 border border-[var(--hairline)] text-[10px] font-mono text-[#9AA0AC]">
                          {manifest.captionCount} captions
                        </span>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* LIVE RENDER TELEMETRY HUD */}
            <div className="flex-1 rounded-xl bg-carbon-900 border border-[var(--hairline)] p-4 flex flex-col justify-between gap-3">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-[#636976]">
                    Live Render Telemetry
                  </span>
                  {progress?.engineLabel && (
                    <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-mono text-emerald-400">
                      {progress.engineLabel}
                    </span>
                  )}
                </div>

                {/* Progress Bar & Hero Percent */}
                <div className="space-y-2">
                  <div className="flex items-end justify-between">
                    <div className="flex items-center gap-2 min-w-0">
                      {progress?.stage === 'done' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      ) : progress?.stage === 'error' ? (
                        <X className="w-4 h-4 text-rose-400 shrink-0" />
                      ) : exporting ? (
                        <Loader2 className="w-4 h-4 animate-spin text-signal-500 shrink-0" />
                      ) : (
                        <Zap className="w-4 h-4 text-signal-500 shrink-0" />
                      )}
                      <span className="text-xs font-medium text-[#F1F3F5] truncate" title={progress?.message || ''}>
                        {cleanProgressTitle}
                      </span>
                    </div>
                    <span className="text-xl font-bold font-mono tabular-nums text-signal-400 leading-none shrink-0 ml-2">
                      {progress ? `${progress.percent}%` : '0%'}
                    </span>
                  </div>

                  <div className="h-2 rounded-full bg-carbon-750 overflow-hidden">
                    <div
                      className={`h-full transition-all duration-300 ${
                        progress?.stage === 'done'
                          ? 'bg-emerald-500'
                          : progress?.stage === 'error'
                            ? 'bg-rose-500'
                            : 'bg-signal-500'
                      }`}
                      style={{ width: `${progress?.percent ?? 0}%` }}
                    />
                  </div>
                </div>

                {/* 4 Live Telemetry Metric Cards */}
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-lg bg-carbon-850 border border-[var(--hairline)] p-2.5">
                    <div className="flex items-center gap-1 text-[10px] text-[#636976]">
                      <Clock className="w-3 h-3 text-signal-400" />
                      <span>Time Elapsed</span>
                    </div>
                    <div className="text-base font-bold font-mono tabular-nums text-[#F1F3F5] mt-0.5">
                      {progress ? formatClock(displayedElapsed) : '00:00'}
                    </div>
                  </div>

                  <div className="rounded-lg bg-carbon-850 border border-[var(--hairline)] p-2.5">
                    <div className="flex items-center gap-1 text-[10px] text-[#636976]">
                      <Timer className="w-3 h-3 text-emerald-400" />
                      <span>Est. Remaining</span>
                    </div>
                    <div className="text-base font-bold font-mono tabular-nums text-[#F1F3F5] mt-0.5">
                      {progress?.stage === 'done'
                        ? '00:00'
                        : exporting
                          ? displayedEta !== null
                            ? `~${formatClock(displayedEta)}`
                            : 'Calculating…'
                          : '—'}
                    </div>
                  </div>

                  <div className="rounded-lg bg-carbon-850 border border-[var(--hairline)] p-2.5">
                    <div className="flex items-center gap-1 text-[10px] text-[#636976]">
                      <Gauge className="w-3 h-3 text-signal-400" />
                      <span>Render Speed</span>
                    </div>
                    <div className="text-sm font-bold font-mono tabular-nums text-[#F1F3F5] mt-0.5">
                      {progress?.speed || '—'}
                      {progress?.fps ? (
                        <span className="text-[10px] font-normal text-[#9AA0AC] ml-1.5">
                          {progress.fps.toFixed(0)} fps
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="rounded-lg bg-carbon-850 border border-[var(--hairline)] p-2.5">
                    <div className="flex items-center gap-1 text-[10px] text-[#636976]">
                      <HardDrive className="w-3 h-3 text-emerald-400" />
                      <span>{progress?.stage === 'done' ? 'Final Size' : 'Written to Disk'}</span>
                    </div>
                    <div className="text-sm font-bold font-mono tabular-nums text-[#F1F3F5] mt-0.5">
                      {progress?.stage === 'done' && progress.outputBytes
                        ? formatBytes(progress.outputBytes)
                        : progress?.writtenBytes
                          ? formatBytes(progress.writtenBytes)
                          : '—'}
                    </div>
                  </div>
                </div>

                {/* Live Timeline & Chunk Sub-bar */}
                {progress && (progress.renderedSec !== undefined || progress.totalChunks) && (
                  <div className="flex items-center justify-between text-[10px] font-mono text-[#9AA0AC] px-0.5">
                    <span>
                      Timeline: {formatClock(progress.renderedSec ?? 0)} / {formatClock(progress.totalSec ?? manifest.durSec)}
                    </span>
                    {progress.totalChunks && progress.totalChunks > 1 ? (
                      <span>
                        Chunks: {progress.completedChunks ?? 0}/{progress.totalChunks}
                      </span>
                    ) : null}
                  </div>
                )}

                {progress?.warning && (
                  <p role="status" className="text-xs text-amber-300 break-words bg-amber-500/10 border border-amber-500/25 rounded p-2">
                    {progress.warning}
                  </p>
                )}
                {progress?.error && (
                  <p className="text-[10px] font-mono text-rose-400 break-all bg-rose-500/10 border border-rose-500/25 rounded p-2">
                    {progress.error}
                  </p>
                )}
              </div>

              {/* Completed Output Actions */}
              {progress?.stage === 'done' && progress.outputPath && (
                <div className="pt-2 border-t border-[var(--hairline)] flex items-center gap-2">
                  <button
                    onClick={() => window.shutdacut?.revealInFolder(progress.outputPath!)}
                    className="flex-1 h-8 px-3 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-xs font-semibold text-emerald-400 flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span>Show in Explorer</span>
                  </button>
                  <button
                    onClick={handleCopyPath}
                    className="h-8 px-2.5 rounded-lg bg-carbon-850 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-xs text-[#9AA0AC] hover:text-[#F1F3F5] flex items-center gap-1 transition-colors"
                    title="Copy output file path"
                  >
                    {copiedPath ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedPath ? 'Copied' : 'Path'}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer Action Bar */}
        <div className="px-6 py-3 border-t border-[var(--hairline)] bg-carbon-900 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2 text-[11px] font-mono text-[#9AA0AC]">
            {capabilities.nvencAvailable ? (
              <Zap className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <Cpu className="w-3.5 h-3.5" />
            )}
            <span>
              {exporting
                ? `${progress?.engineLabel || plannedEngine} active`
                : isAudioOnly
                  ? `Audio Master · ${activeAudioSpec.label}`
                  : 'Rec.709 · MP4 +faststart'}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                if (exporting && window.shutdacut) {
                  cancelRequested.current = true;
                  window.shutdacut.cancelExport();
                }
                else setExportModalOpen(false);
              }}
              className="h-8 px-4 rounded-lg bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-xs font-medium text-[#F1F3F5] transition-colors"
            >
              {exporting ? 'Cancel Render' : 'Close'}
            </button>
            {!isAudioOnly && (
              <button
                onClick={handleBatchMultiAspectExport}
                disabled={exporting}
                className="h-8 px-3 rounded-lg bg-carbon-800 hover:bg-carbon-750 disabled:opacity-50 border border-signal-500/45 text-xs font-semibold text-signal-400 flex items-center gap-1.5 transition-colors"
                title="Export both 16:9 Landscape (1920×1080) and 9:16 Reels/Shorts (1080×1920) MP4s in one click"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>{batchStatus || 'Batch 16:9 + 9:16 (no AI)'}</span>
              </button>
            )}
            <button
              onClick={handleStartExport}
              disabled={exporting || Boolean(aiPlan?.problem)}
              className="h-8 px-5 rounded-lg bg-signal-500 hover:bg-signal-400 disabled:opacity-50 text-[#0C0D0F] text-xs font-bold flex items-center gap-1.5 shadow-sm transition-colors"
            >
              {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              <span>
                {exporting
                  ? aiCheck === 'checking'
                    ? 'Testing AI...'
                    : 'Rendering...'
                  : isAudioOnly
                    ? `Export Audio (${activeAudioSpec.ext.toUpperCase()})`
                    : aiPlan
                      ? 'Test AI & Export'
                      : 'Export Master MP4'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
