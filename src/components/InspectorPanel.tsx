import { DialogueAudition } from './DialogueAudition';
import { currentProjectRef } from '../engine/projectRef';
import { analyzeCanvasExposure, computeAutoBalancePatch } from '../engine/videoScopes';
import { frameGenAdvice } from '../../shared/exportAi';
import React, { useEffect, useRef, useState } from 'react';
import {
  AudioWaveform,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Columns2,
  Copy,
  Download,
  FlipHorizontal,
  FlipVertical,
  FolderOpen,
  Layers,
  Loader2,
  Package,
  Palette,
  Plus,
  RotateCcw,
  Scissors,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react';
import {
  ANIMATION_COMBO_CATALOG,
  ANIMATION_IN_CATALOG,
  ANIMATION_OUT_CATALOG,
  VOICE_CHANGER_CATALOG,
} from '../../shared/animations';
import {
  evaluateClipMask,
  evaluateClipTransform,
  evaluateClipVolume,
  getKeyframeAtTime,
  hasAnyKeyframes,
} from '../../shared/keyframes';
import {
  getMusicTheme,
  MUSIC_LYRIC_STYLE_LIST,
  MUSIC_THEMES,
} from '../../shared/musicThemes';
import { SPEED_CURVE_PRESETS, sourceOffsetMs } from '../../shared/speedCurves';
import { BUNDLED_TITLE_FONTS, getTitleTemplate, supportsTitleWordAccent, supportsTitleWrapping, TITLE_TEMPLATES } from '../../shared/titles';
import {
  DEFAULT_AUDIO_FX,
  DEFAULT_CHROMA_KEY,
  DEFAULT_COLOR,
  DEFAULT_MASK,
  DEFAULT_MASTER_AUDIO,
  DEFAULT_TRANSFORM,
  type AiUpscaleProgressEvent,
  type AiUpscaleTask,
  type BlendModeId,
  type CaptionPresetId,
  type ClipVideoFx,
  type ColorLookId,
  type GradientOverlayId,
  type KeyframeEasing,
  type KeyframeProperty,
  type LocalFontItem,
  type MaskShapeId,
  type MediaAsset,
  type MusicBackdropThemeId,
  type NgxInstallProgressEvent,
  type SmartMaskCapabilities,
  type SmartMaskEngineId,
  type SmartMaskProgressEvent,
  type TimelineClip,
  type TitleTemplateId,
  type TransitionTypeId,
  type UpscaleCapabilities,
  type VoiceChangerId,
} from '../../shared/types';
import {
  analyzeDrawableColorStats,
  analyzeImageFileColorStats,
  computeColorMatchPatch,
} from '../engine/colorMatch';
import { clearHoverPreview, scheduleHoverPreview } from '../engine/hoverPreview';
import {
  deleteCustomLookPreset,
  loadSavedLookPresets,
  saveCustomLookPreset,
  saveCustomTitlePreset,
  subscribeCustomPresets,
  type SavedLookPreset,
} from '../engine/customPresets';
import { getPlayheadMs, subscribePlayhead } from '../engine/playheadClock';
import { ColorScopesPanel } from './ColorScopesPanel';
import {
  DuotoneAudio,
  DuotoneColor,
  DuotoneSliders,
  DuotoneTitles,
  StudioReframeIcon,
} from './StudioIcons';
import { detectSilenceRanges } from '../engine/silenceCut';
import {
  CAPTION_PRESETS,
  getCaptionStyleLook,
  useEditorStore,
  captureMaskTarget,
  type InspectorTabId,
} from '../store/editorStore';

function fmtSecRange(startMs: number, endMs: number): string {
  const fmt = (ms: number) => {
    const s = Math.max(0, ms / 1000);
    const m = Math.floor(s / 60);
    return `${String(m).padStart(2, '0')}:${(s % 60).toFixed(2).padStart(5, '0')}`;
  };
  return `${fmt(startMs)} – ${fmt(endMs)}`;
}

const Accordion: React.FC<{
  title: string;
  defaultOpen?: boolean;
  forceOpenSignal?: number;
  containerRef?: React.RefObject<HTMLDivElement | null>;
  rightSlot?: React.ReactNode;
  children: React.ReactNode;
}> = ({ title, defaultOpen = true, forceOpenSignal, containerRef, rightSlot, children }) => {
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => {
    if (forceOpenSignal && forceOpenSignal > 0) setOpen(true);
  }, [forceOpenSignal]);
  return (
    <div ref={containerRef} className="border-b border-[var(--hairline)]">
      <div className="pl-3 pr-2.5 py-2 flex items-center justify-between gap-2 hover:bg-carbon-800/60 transition-colors min-w-0">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex items-center gap-1.5 text-[11px] font-semibold text-[#F1F3F5] flex-1 min-w-0 text-left"
        >
          {open ? (
            <ChevronDown className="w-3.5 h-3.5 text-[#636976] shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-[#636976] shrink-0" />
          )}
          <span className="truncate">{title}</span>
        </button>
        {rightSlot}
      </div>
      {open && <div className="pl-3 pr-2.5 pb-3 pt-1 space-y-2.5 min-w-0">{children}</div>}
    </div>
  );
};

const ProSliderRow: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  display?: string;
  onStart?: () => void;
  onChange: (v: number) => void;
  kfClip?: TimelineClip | null;
  kfProp?: KeyframeProperty;
  kfPlayheadMs?: number;
  onToggleKf?: () => void;
  onJumpKf?: (dir: 'prev' | 'next') => void;
}> = ({
  label,
  value,
  min,
  max,
  step = 0.01,
  display,
  onStart,
  onChange,
  kfClip,
  kfProp,
  kfPlayheadMs = 0,
  onToggleKf,
  onJumpKf,
}) => {
  const kfList = kfClip && kfProp ? kfClip.keyframes?.[kfProp] : undefined;
  const hasKfs = Boolean(kfList && kfList.length > 0);
  const localMs = kfClip ? kfPlayheadMs - kfClip.timelineStartMs : 0;
  const onKf = Boolean(kfClip && kfProp && getKeyframeAtTime(kfClip, kfProp, localMs, 65));

  return (
    <div
      className={`grid ${
        kfProp
          ? 'grid-cols-[68px_minmax(0,1fr)_44px_auto]'
          : 'grid-cols-[78px_minmax(0,1fr)_48px]'
      } items-center gap-1.5 min-w-0`}
    >
      <span className="text-[11px] text-[#9AA0AC] whitespace-nowrap truncate">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onPointerDown={onStart}
        onChange={(e) => onChange(Number(e.target.value))}
        className="pro-slider min-w-0"
      />
      <span className="text-[10px] font-mono text-right text-[#F1F3F5] bg-carbon-900 border border-[var(--hairline)] rounded px-1 py-0.5 tabular-nums truncate">
        {display ?? (Number.isInteger(step) ? Math.round(value) : value.toFixed(2))}
      </span>
      {kfProp && onToggleKf && (
        <div className="flex items-center gap-0.5 shrink-0">
          {hasKfs && onJumpKf && (
            <button
              type="button"
              onClick={() => onJumpKf('prev')}
              className="w-3.5 h-5 grid place-items-center text-[#636976] hover:text-[#F1F3F5]"
              title="Previous keyframe"
            >
              <ChevronLeft className="w-3 h-3" />
            </button>
          )}
          <button
            type="button"
            onClick={onToggleKf}
            className={`w-4 h-4 grid place-items-center rounded transition-colors ${
              onKf
                ? 'text-signal-500'
                : hasKfs
                  ? 'text-signal-400/75 hover:text-signal-500'
                  : 'text-[#636976] hover:text-[#F1F3F5]'
            }`}
            title={
              onKf
                ? `Remove ${label} keyframe at playhead`
                : `Add ${label} keyframe at playhead (${kfList?.length || 0} total)`
            }
          >
            <span
              className={`block w-2 h-2 rotate-45 border transition-colors ${
                onKf
                  ? 'bg-signal-500 border-signal-400'
                  : hasKfs
                    ? 'bg-signal-500/35 border-signal-500'
                    : 'bg-transparent border-current'
              }`}
            />
          </button>
          {hasKfs && onJumpKf && (
            <button
              type="button"
              onClick={() => onJumpKf('next')}
              className="w-3.5 h-5 grid place-items-center text-[#636976] hover:text-[#F1F3F5]"
              title="Next keyframe"
            >
              <ChevronRight className="w-3 h-3" />
            </button>
          )}
        </div>
      )}
    </div>
  );
};

const LOOK_OPTIONS: Array<{ id: ColorLookId; label: string }> = [
  { id: 'none', label: 'None (Neutral)' },
  { id: 'cinema', label: 'Cinema' },
  { id: 'vivid', label: 'Vivid Creator' },
  { id: 'moody', label: 'Moody Film' },
  { id: 'warm', label: 'Warm Tungsten' },
  { id: 'teal_orange', label: 'Teal & Orange' },
  { id: 'film_fade', label: 'Faded Vintage' },
  { id: 'bw', label: 'Monochrome B&W' },
];

const GRADIENT_OPTIONS: Array<{ id: GradientOverlayId; label: string }> = [
  { id: 'none', label: 'None' },
  { id: 'noir_bottom', label: 'Noir Bottom (Subtitle Safe)' },
  { id: 'teal_cinema', label: 'Teal & Amber Cinema' },
  { id: 'sunset', label: 'Warm Sunset Wash' },
  { id: 'amber_glow', label: 'Corner Light Leak' },
];

const TEXT_SWATCHES = ['#FFFFFF', '#F28C28', '#FACC15', '#38BDF8', '#22C55E', '#FF6B35', '#0C0D0F'];

export const InspectorPanel: React.FC<{ width: number }> = ({ width }) => {
  const {
    assets,
    clips,
    capabilities,
    masterAudio,
    updateMasterAudio,
    placeStemAssetsForClip,
    applySplitScreenLayout,
    addEffectAssetToTimeline,
    selectedClipId,
    selectedClipIds,
    inspectorTab,
    setInspectorTab,
    beforeAfterEnabled,
    setBeforeAfterEnabled,
    syncCaptionsWithSpeed,
    setSyncCaptionsWithSpeed,
    updateSelectedClips,
    updateSelectedTransform,
    updateSelectedColor,
    updateSelectedAudioFx,
    updateSelectedVideoFx,
    updateSelectedMask,
    updateSelectedChromaKey,
    updateSelectedAnimation,
    updateClipTextStyle,
    updateSelectedTextStyle,
    extractAudioFromClips,
    swapClipAsset,
    placeEnhancedClipOnCompareTrack,
    revertClipToOriginalAsset,
    addTextClip,
    applyTitleTemplateToSelected,
    addAdjustmentLayer,
    detectBeatsOnClip,
    commitHistorySnapshot,
    deleteSelectedClips,
    duplicateSelectedClip,
    applySilenceCutsToClip,
    toggleKeyframeAtPlayhead,
    clearAllClipKeyframes,
    jumpToAdjacentKeyframe,
    setClipKeyframeEasing,
    smartReframeProject,
    setSelectedClipsDuration,
    fitClipToTimeline,
    autoFitAudioClipToTimeline,
    applyCubeLutToSelected,
    setSelectedClipTransition,
    updateSelectedBackdrop,
    smartMaskPickMode,
    smartMaskPoints,
    setSmartMaskPickMode,
    clearSmartMaskPoints,
    setSmartMaskPreviewDataUrl,
    pushToast,
  } = useEditorStore();

  const [scanningSilence, setScanningSilence] = useState(false);
  const [smartMaskCaps, setSmartMaskCaps] = useState<SmartMaskCapabilities | null>(null);
  const [smartMaskEngine, setSmartMaskEngine] = useState<SmartMaskEngineId>('sam2_tiny');
  const [smartMaskPrompt, setSmartMaskPrompt] = useState('cream suit:1');
  const [smartMaskBusy, setSmartMaskBusy] = useState(false);
  const [smartMaskProg, setSmartMaskProg] = useState<SmartMaskProgressEvent | null>(null);
  const [splittingStems, setSplittingStems] = useState(false);
  const [silenceDb, setSilenceDb] = useState(-35);
  const [minPauseMs, setMinPauseMs] = useState(550);
  const [quickCaptionText, setQuickCaptionText] = useState('New Caption');
  const [livePlayheadMs, setLivePlayheadMs] = useState(() => getPlayheadMs());
  const [durationInputSec, setDurationInputSec] = useState('3.00');
  const [durationRipple, setDurationRipple] = useState(false);
  const [durationMode, setDurationMode] = useState<'trim' | 'retime'>('trim');
  const [colorMatchStrength, setColorMatchStrength] = useState(0.85);
  const [matchedSwatches, setMatchedSwatches] = useState<string[]>([]);
  const [packFonts, setPackFonts] = useState<LocalFontItem[]>([]);
  const [speedTab, setSpeedTab] = useState<'normal' | 'curve'>('normal');
  const [animTab, setAnimTab] = useState<'in' | 'out' | 'combo'>('in');
  const [stabilizing, setStabilizing] = useState(false);
  const [detectingBeats, setDetectingBeats] = useState(false);
  const [savedLooks, setSavedLooks] = useState<SavedLookPreset[]>(() => loadSavedLookPresets());
  const colorMatchInputRef = useRef<HTMLInputElement | null>(null);
  const headlineInputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    return subscribeCustomPresets(() => {
      setSavedLooks(loadSavedLookPresets());
    });
  }, []);

  useEffect(() => {
    if (inspectorTab !== 'text' || !window.shutdacut) return;
    window.shutdacut
      .scanEffectsPack()
      .then((res) => {
        if (res.ok && Array.isArray(res.fonts)) setPackFonts(res.fonts);
      })
      .catch(() => {});
  }, [inspectorTab]);

  useEffect(() => {
    let lastUi = 0;
    return subscribePlayhead((ms) => {
      const now = performance.now();
      if (now - lastUi > 75) {
        lastUi = now;
        setLivePlayheadMs(ms);
      }
    });
  }, []);

  // Standalone NVIDIA NGX AI Upscale & Remaster + Built-in Studio Sharp state
  const [ngxCaps, setNgxCaps] = useState<UpscaleCapabilities | null>(null);
  const [aiTask, setAiTask] = useState<AiUpscaleTask>('studio_sharp');
  const [aiPlacement, setAiPlacement] = useState<'compare_track' | 'replace'>('compare_track');
  const [useOriginalForAi, setUseOriginalForAi] = useState<boolean>(true);
  const [vsrScale, setVsrScale] = useState<number>(2);
  const [vsrQuality, setVsrQuality] = useState<number>(4);
  const [vsrHdr, setVsrHdr] = useState<boolean>(false);
  const [targetFps, setTargetFps] = useState<number>(60);
  const [nrStyle, setNrStyle] = useState<'Natural' | 'Cinematic'>('Natural');
  const [nrIntensity, setNrIntensity] = useState<number>(0.65);
  const [upscaling, setUpscaling] = useState(false);
  const [upscaleProgress, setUpscaleProgress] = useState<AiUpscaleProgressEvent | null>(null);
  const [installingNgx, setInstallingNgx] = useState(false);
  const [ngxInstallProgress, setNgxInstallProgress] = useState<NgxInstallProgressEvent | null>(null);
  const [lastUpscaled, setLastUpscaled] = useState<{ asset: MediaAsset; tag: string } | null>(null);
  const [openUpscaleSignal, setOpenUpscaleSignal] = useState(0);
  const aiUpscaleSectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onOpenAi = () => {
      setOpenUpscaleSignal((n) => n + 1);
      setTimeout(() => {
        aiUpscaleSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 60);
    };
    window.addEventListener('shutdacut:open-ai-upscale', onOpenAi);
    return () => window.removeEventListener('shutdacut:open-ai-upscale', onOpenAi);
  }, []);

  useEffect(() => {
    if (!window.shutdacut) return;
    window.shutdacut
      .getUpscaleCapabilities()
      .then((caps) => {
        setNgxCaps(caps);
        if (caps.vsrAvailable) setAiTask('ngx_vsr');
        else if (caps.dlssgAvailable) setAiTask('dlssg');
        else if (caps.nrAvailable) setAiTask('nr');
        else setAiTask('studio_sharp');
      })
      .catch(() => {});
    const offUpscale = window.shutdacut.onUpscaleProgress((ev) => {
      setUpscaleProgress(ev);
      if (ev.stage === 'done' || ev.stage === 'error' || ev.stage === 'cancelled') {
        setUpscaling(false);
      }
    });
    const offInstall = window.shutdacut.onNgxInstallProgress((ev) => {
      setNgxInstallProgress(ev);
      if (ev.stage === 'done' || ev.stage === 'error' || ev.stage === 'cancelled') {
        setInstallingNgx(false);
      }
    });
    return () => {
      offUpscale();
      offInstall();
    };
  }, []);

  const selectedClips = clips.filter((c) => selectedClipIds.includes(c.id));
  const isMulti = selectedClips.length > 1;
  const primaryClip = clips.find((c) => c.id === selectedClipId) ?? selectedClips[0] ?? null;
  const visualClip =
    primaryClip &&
    (primaryClip.kind === 'video' ||
      primaryClip.kind === 'image' ||
      primaryClip.kind === 'adjustment' ||
      primaryClip.kind === 'backdrop')
      ? primaryClip
      : selectedClips.find(
          (c) => c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment' || c.kind === 'backdrop'
        ) ?? null;

  useEffect(() => {
    setLastUpscaled(null);
  }, [visualClip?.id]);
  const currentMedia = visualClip?.assetId ? assets.find(a => a.id === visualClip.assetId) : undefined;
  const originalMedia = visualClip?.originalAssetId ? assets.find(a => a.id === visualClip.originalAssetId) : undefined;
  const aiSource = (useOriginalForAi && originalMedia) || currentMedia;
  const frameGen = (aiTask === 'dlssg' || aiTask === 'combined_vsr_fps') && aiSource
    ? frameGenAdvice(aiSource.width, aiSource.height, aiSource.fps, targetFps, capabilities.gpuVramMb)
    : undefined;
  const audioClip =
    primaryClip && (primaryClip.kind === 'video' || primaryClip.kind === 'audio')
      ? primaryClip
      : selectedClips.find((c) => c.kind === 'video' || c.kind === 'audio') ?? null;
  const textClip =
    primaryClip && primaryClip.kind === 'text' && primaryClip.textStyle
      ? primaryClip
      : selectedClips.find((c) => c.kind === 'text' && c.textStyle) ?? null;
  const titleId = textClip?.textStyle?.titleTemplate;
  const titleEngine = titleId ? getTitleTemplate(titleId).engine : undefined;
  const selectedPackFont = packFonts.find((font) => font.filePath === textClip?.textStyle?.fontFilePath);

  const toggleHeadlineAccent = () => {
    const input = headlineInputRef.current;
    if (!input || !textClip) return;
    const { value, selectionStart, selectionEnd } = input;
    const selection = value.slice(selectionStart, selectionEnd);
    const words = selection.trim();
    if (!words || /[*\r\n]/.test(words)) {
      input.focus();
      return;
    }
    const start = selectionStart + selection.length - selection.trimStart().length;
    const end = start + words.length;
    const marked = textClip.textStyle?.accentHeadline && value[start - 1] === '*' && value[end] === '*';
    const text = marked
      ? value.slice(0, start - 1) + words + value.slice(end + 1)
      : value.slice(0, start) + `*${words}*` + value.slice(end);

    commitHistorySnapshot();
    updateClipTextStyle(textClip.id, { text, accentHeadline: true });
    requestAnimationFrame(() => {
      if (headlineInputRef.current !== input) return;
      const offset = marked ? -1 : 1;
      input.focus();
      input.setSelectionRange(start + offset, end + offset);
    });
  };

  const selectedVisualCount = selectedClips.filter(
    (c) => c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment'
  ).length;
  const selectedAudioCount = selectedClips.filter((c) => c.kind === 'video' || c.kind === 'audio').length;
  const selectedTextCount = selectedClips.filter((c) => c.kind === 'text').length;

  const clip = primaryClip;
  const asset = clip?.assetId ? assets.find((a) => a.id === clip.assetId) ?? null : null;
  const dialogueAsset = audioClip?.assetId ? assets.find(a=>a.id===audioClip.assetId) : undefined;
  const audioFx = audioClip?.audioFx ?? DEFAULT_AUDIO_FX;
  const evalVisualTransform = visualClip ? evaluateClipTransform(visualClip, livePlayheadMs) : null;
  const evalAudioVol = audioClip ? evaluateClipVolume(audioClip, livePlayheadMs) : 1;

  useEffect(() => {
    if (clip) {
      setDurationInputSec((clip.durationMs / 1000).toFixed(2));
    }
  }, [clip?.id, clip?.durationMs]);

  const multiLabel =
    selectedTextCount === selectedClips.length
      ? `${selectedTextCount} Captions Selected`
      : selectedVisualCount === selectedClips.length
        ? `${selectedVisualCount} Video Clips Selected`
        : selectedAudioCount === selectedClips.length && selectedVisualCount === 0
          ? `${selectedAudioCount} Audio Clips Selected`
          : `${selectedClips.length} Clips Selected`;

  const handleCutSilence = async () => {
    const target =
      (clip && (clip.kind === 'video' || clip.kind === 'audio') ? clip : null) ||
      clips.find((c) => c.kind === 'video' || c.kind === 'audio');
    if (!target || !target.assetId) {
      pushToast('Select a video or audio clip first', 'info');
      return;
    }
    const a = assets.find((m) => m.id === target.assetId);
    if (!a || !a.hasAudio) {
      pushToast('Clip has no audio track to analyze', 'info');
      return;
    }
    setScanningSilence(true);
    try {
      const res = window.shutdacut
        ? await window.shutdacut.detectSilence(a.filePath, {
            thresholdDb: silenceDb,
            minSilenceMs: minPauseMs,
            paddingMs: 110,
          })
        : await detectSilenceRanges(a.previewUrl || a.mediaUrl, {
            thresholdDb: silenceDb,
            minSilenceMs: minPauseMs,
            paddingMs: 110,
          });
      if (res.ranges.length === 0) {
        pushToast('No silent stretches found at this threshold', 'info');
      } else {
        const removed = applySilenceCutsToClip(target.id, res.ranges);
        if (removed <= 0) {
          pushToast('No silent stretches fell inside the trimmed clip range', 'info');
        } else {
          pushToast(`Cut ${(removed / 1000).toFixed(2)}s across ${res.ranges.length} pauses`, 'success');
        }
      }
    } catch (err) {
      pushToast(`Silence scan failed: ${String(err)}`, 'error');
    } finally {
      setScanningSilence(false);
    }
  };

  const tabs: Array<{ id: InspectorTabId; label: string; icon: React.FC<{ className?: string }> }> = [
    { id: 'inspector', label: 'Clip', icon: DuotoneSliders },
    { id: 'color', label: 'Color', icon: DuotoneColor },
    { id: 'audio', label: 'Audio', icon: DuotoneAudio },
    { id: 'text', label: 'Text', icon: DuotoneTitles },
  ];

  return (
    <aside
      style={{ width }}
      className="h-full shrink-0 studio-panel studio-panel-glow flex flex-col"
    >
      {/* Top Tabs */}
      <div className="h-9 px-2 border-b border-[var(--hairline)] flex items-center gap-0.5 shrink-0">
        {tabs.map((t) => {
          const TabIcon = t.icon;
          const active = inspectorTab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setInspectorTab(t.id)}
              className={`relative h-full px-2 text-[11px] font-display font-semibold flex items-center gap-1 transition-colors ${
                active ? 'text-ink' : 'text-ink-muted hover:text-ink-2'
              }`}
            >
              <TabIcon className={`w-3.5 h-3.5 ${active ? 'text-signal-500' : 'opacity-70'}`} />
              <span>{t.label}</span>
              {active && (
                <span className="absolute bottom-0 inset-x-1.5 h-[2px] bg-signal-500 rounded-full" />
              )}
            </button>
          );
        })}
      </div>

      {/* Clip Header Summary */}
      {clip ? (
        <div className="px-3 py-2 border-b border-[var(--hairline)] bg-carbon-900/50 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {isMulti ? (
              <div className="w-9 h-6 rounded-sm bg-signal-500 text-[#0C0D0F] grid place-items-center text-[10px] font-mono font-bold shrink-0">
                {selectedClips.length}×
              </div>
            ) : asset?.thumbnailDataUrl ? (
              <img
                src={asset.thumbnailDataUrl}
                alt=""
                className="w-9 h-6 rounded-sm object-cover border border-[var(--hairline-strong)] shrink-0"
              />
            ) : (
              <div className="w-9 h-6 rounded-sm bg-carbon-800 border border-[var(--hairline)] grid place-items-center text-[9px] font-mono uppercase text-signal-500 shrink-0">
                {clip.kind.slice(0, 3)}
              </div>
            )}
            <div className="min-w-0">
              <div className="text-[11px] font-semibold text-[#F1F3F5] truncate">
                {isMulti ? multiLabel : clip.name}
              </div>
              <div className="text-[10px] font-mono text-[#636976] tabular-nums">
                {isMulti
                  ? 'Batch edit applies to all selected'
                  : fmtSecRange(clip.timelineStartMs, clip.timelineStartMs + clip.durationMs)}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              onClick={duplicateSelectedClip}
              className="p-1 rounded hover:bg-carbon-750 text-[#9AA0AC] hover:text-[#F1F3F5]"
              title={isMulti ? `Duplicate ${selectedClips.length} clips (Ctrl+D)` : 'Duplicate (Ctrl+D)'}
            >
              <Copy className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => deleteSelectedClips()}
              className="p-1 rounded hover:bg-rose-500/20 text-[#9AA0AC] hover:text-rose-500"
              title={isMulti ? `Delete ${selectedClips.length} clips (Del)` : 'Delete (Del)'}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      ) : (
        <div className="px-3 py-2.5 border-b border-[var(--hairline)] space-y-2">
          <div className="text-[11px] text-[#636976]">
            Select one or more clips (Ctrl/Shift+Click or drag box) to inspect &amp; batch edit.
          </div>
          <div className="pt-1.5 border-t border-[var(--hairline)] space-y-1.5">
            <div className="text-[9.5px] font-display font-semibold uppercase tracking-wider text-ink-2 flex items-center gap-1.5">
              <StudioReframeIcon className="w-3.5 h-3.5 text-signal-500" />
              <span>1-Click Smart Reframe</span>
            </div>
            <div className="grid grid-cols-3 gap-1">
              <button
                type="button"
                onClick={() => smartReframeProject('9:16', false)}
                className="h-6 rounded bg-carbon-900 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[9.5px] font-semibold text-[#F1F3F5]"
                title="Convert timeline to 9:16 Reels / Shorts (fill crop)"
              >
                9:16 Crop
              </button>
              <button
                type="button"
                onClick={() => smartReframeProject('9:16', true)}
                className="h-6 rounded bg-carbon-900 hover:bg-carbon-750 border border-signal-500/50 text-[9.5px] font-semibold text-signal-400"
                title="Convert 16:9 timeline to 9:16 with blurred video background"
              >
                9:16 Blur BG
              </button>
              <button
                type="button"
                onClick={() => smartReframeProject('16:9', false)}
                className="h-6 rounded bg-carbon-900 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[9.5px] font-semibold text-[#F1F3F5]"
                title="Reframe timeline to 16:9 YouTube Widescreen"
              >
                16:9 Wide
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Inspector Body */}
      <div className="flex-1 overflow-y-auto overflow-x-hidden sidebar-scroll">
        {inspectorTab === 'inspector' && clip && (
          <>
            {visualClip && (
              <>
                {visualClip.kind === 'backdrop' && visualClip.backdrop && (() => {
                  const bg = visualClip.backdrop;
                  const themeSpec = getMusicTheme(bg.themeId);
                  const imageAssets = assets.filter((a) => a.kind === 'image');
                  return (
                    <Accordion
                      title={`Music Theme · ${themeSpec.name}`}
                      defaultOpen={true}
                      rightSlot={
                        bg.audioReactive ? (
                          <span className="px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300 text-[9px] font-mono font-bold">
                            PULSE
                          </span>
                        ) : null
                      }
                    >
                      <div className="grid grid-cols-[74px_minmax(0,1fr)] items-center gap-2 min-w-0">
                        <span className="text-[11px] text-[#9AA0AC] truncate">Theme</span>
                        <select
                          value={bg.themeId}
                          onChange={(e) => {
                            const nextId = e.target.value as MusicBackdropThemeId;
                            const nextSpec = getMusicTheme(nextId);
                            const pal = nextSpec.palettes[0];
                            updateSelectedBackdrop(
                              {
                                themeId: nextId,
                                paletteId: pal.id,
                                primaryColor: pal.primary,
                                secondaryColor: pal.secondary,
                                accentColor: pal.accent,
                                vinylSpin: nextId === 'spotify_vinyl',
                              },
                              true
                            );
                          }}
                          className="w-full min-w-0 h-7 px-2 rounded bg-carbon-900 border border-[var(--hairline-strong)] text-[11px] text-[#F1F3F5] outline-none truncate"
                        >
                          {MUSIC_THEMES.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name} — {t.mood}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1">
                        <div className="text-[9.5px] font-semibold uppercase tracking-wider text-[#636976]">
                          Color Palettes
                        </div>
                        <div className="grid grid-cols-2 gap-1">
                          {themeSpec.palettes.map((pal) => (
                            <button
                              key={pal.id}
                              type="button"
                              onClick={() =>
                                updateSelectedBackdrop(
                                  {
                                    paletteId: pal.id,
                                    primaryColor: pal.primary,
                                    secondaryColor: pal.secondary,
                                    accentColor: pal.accent,
                                  },
                                  true
                                )
                              }
                              className={`h-6 px-1.5 rounded border text-[9.5px] flex items-center gap-1.5 truncate ${
                                bg.paletteId === pal.id
                                  ? 'bg-carbon-750 border-signal-500 text-[#F1F3F5] font-semibold'
                                  : 'bg-carbon-900 border-[var(--hairline)] text-[#9AA0AC] hover:text-[#F1F3F5]'
                              }`}
                            >
                              <span
                                className="w-3 h-3 rounded-full shrink-0 border border-white/20"
                                style={{
                                  background: `linear-gradient(135deg, ${pal.secondary}, ${pal.accent})`,
                                }}
                              />
                              <span className="truncate">{pal.name}</span>
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            { key: 'primaryColor', label: 'Base' },
                            { key: 'secondaryColor', label: 'Glow' },
                            { key: 'accentColor', label: 'Accent' },
                          ] as const
                        ).map((c) => (
                          <label
                            key={c.key}
                            className="flex items-center justify-between px-1.5 h-6 rounded bg-carbon-900 border border-[var(--hairline)] cursor-pointer"
                          >
                            <span className="text-[9.5px] text-[#9AA0AC]">{c.label}</span>
                            <input
                              type="color"
                              value={bg[c.key]}
                              onChange={(e) =>
                                updateSelectedBackdrop({ paletteId: 'custom', [c.key]: e.target.value }, false)
                              }
                              className="w-4 h-4 bg-transparent border-0 cursor-pointer"
                            />
                          </label>
                        ))}
                      </div>

                      <label className="flex items-center justify-between cursor-pointer pt-0.5">
                        <div>
                          <div className="text-[11px] font-medium text-[#F1F3F5]">Audio Reactive (Bass Pulse)</div>
                          <div className="text-[9.5px] text-[#636976]">Syncs glow &amp; spectrum to timeline music</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => updateSelectedBackdrop({ audioReactive: !bg.audioReactive }, true)}
                          className={`pro-switch ${bg.audioReactive ? 'is-on' : ''}`}
                        >
                          <span className="pro-switch-thumb" />
                        </button>
                      </label>

                      <ProSliderRow
                        label="Motion"
                        value={bg.speed}
                        min={0.25}
                        max={2.0}
                        step={0.05}
                        display={`${bg.speed.toFixed(2)}×`}
                        onStart={commitHistorySnapshot}
                        onChange={(speed) => updateSelectedBackdrop({ speed }, false)}
                      />
                      <ProSliderRow
                        label="Intensity"
                        value={bg.intensity}
                        min={0.25}
                        max={1.5}
                        step={0.05}
                        display={`${Math.round(bg.intensity * 100)}%`}
                        onStart={commitHistorySnapshot}
                        onChange={(intensity) => updateSelectedBackdrop({ intensity }, false)}
                      />
                      <ProSliderRow
                        label="Lyric Dim"
                        value={bg.dimForLyrics}
                        min={0}
                        max={0.7}
                        step={0.02}
                        display={`${Math.round(bg.dimForLyrics * 100)}%`}
                        onStart={commitHistorySnapshot}
                        onChange={(dimForLyrics) => updateSelectedBackdrop({ dimForLyrics }, false)}
                      />

                      {(bg.themeId === 'spotify_vinyl' || bg.themeId === 'cassette_deck') && (
                        <div className="pt-1 border-t border-[var(--hairline)] space-y-1.5">
                          <div className="grid grid-cols-[74px_minmax(0,1fr)] items-center gap-2 min-w-0">
                            <span className="text-[11px] text-[#9AA0AC] truncate">Cover Art</span>
                            <select
                              value={bg.coverAssetId || ''}
                              onChange={(e) =>
                                updateSelectedBackdrop({ coverAssetId: e.target.value || null }, true)
                              }
                              className="w-full min-w-0 h-7 px-2 rounded bg-carbon-900 border border-[var(--hairline-strong)] text-[10.5px] text-[#F1F3F5] outline-none truncate"
                            >
                              <option value="">Auto Gradient Sleeve</option>
                              {imageAssets.map((img) => (
                                <option key={img.id} value={img.id}>
                                  {img.name}
                                </option>
                              ))}
                            </select>
                          </div>
                          {bg.themeId === 'spotify_vinyl' && (
                            <label className="flex items-center justify-between cursor-pointer">
                              <span className="text-[11px] text-[#9AA0AC]">Spinning Vinyl Disc</span>
                              <button
                                type="button"
                                onClick={() => updateSelectedBackdrop({ vinylSpin: !(bg.vinylSpin !== false) }, true)}
                                className={`pro-switch ${bg.vinylSpin !== false ? 'is-on' : ''}`}
                              >
                                <span className="pro-switch-thumb" />
                              </button>
                            </label>
                          )}
                        </div>
                      )}
                    </Accordion>
                  );
                })()}
                <Accordion
                  title="Transform & Keyframes"
                  rightSlot={
                    <div className="flex items-center gap-1.5">
                      {hasAnyKeyframes(visualClip) && (
                        <button
                          onClick={() => clearAllClipKeyframes(visualClip.id)}
                          className="px-1.5 py-0.5 rounded bg-signal-500/15 text-signal-500 hover:bg-signal-500/25 text-[9px] font-mono font-bold"
                          title="Clear all animation keyframes on this clip"
                        >
                          Clear KFs
                        </button>
                      )}
                      <button
                        onClick={() => {
                          commitHistorySnapshot();
                          updateSelectedTransform({
                            ...DEFAULT_TRANSFORM,
                            boxScaleX: undefined,
                            boxScaleY: undefined,
                          });
                        }}
                        className="text-[10px] text-[#636976] hover:text-signal-500 flex items-center gap-1"
                        title="Reset transform & split-screen layout"
                      >
                        <RotateCcw className="w-3 h-3" />
                      </button>
                    </div>
                  }
                >
                  <div className={`grid ${visualClip.kind === 'adjustment' ? 'grid-cols-2' : 'grid-cols-4'} gap-1`}>
                    {visualClip.kind !== 'adjustment' &&
                      (['cover', 'contain'] as const).map((m) => (
                        <button
                          key={m}
                          onClick={() => {
                            commitHistorySnapshot();
                            updateSelectedTransform({
                              fit: m,
                              scale: 1,
                              x: 0,
                              y: 0,
                              boxScaleX: undefined,
                              boxScaleY: undefined,
                            });
                          }}
                          className={`h-6 rounded text-[10px] font-medium border ${
                            visualClip.transform.fit === m &&
                            visualClip.transform.boxScaleX === undefined &&
                            visualClip.transform.boxScaleY === undefined
                              ? 'bg-carbon-750 text-[#F1F3F5] border-signal-500/70'
                              : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
                          }`}
                          title={
                            m === 'cover'
                              ? 'Fill entire frame (edge-to-edge crop, resets scale & box)'
                              : 'Fit full clip inside frame without cropping (resets scale & box)'
                          }
                        >
                          {m === 'cover' ? 'Fill' : 'Fit'}
                        </button>
                      ))}
                    <button
                      onClick={() => {
                        commitHistorySnapshot();
                        updateSelectedTransform({ flipH: !visualClip.transform.flipH });
                      }}
                      className={`h-6 rounded border grid place-items-center ${
                        visualClip.transform.flipH
                          ? 'bg-carbon-750 text-signal-500 border-signal-500/70'
                          : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)]'
                      }`}
                      title="Flip horizontal"
                    >
                      <FlipHorizontal className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => {
                        commitHistorySnapshot();
                        updateSelectedTransform({ flipV: !visualClip.transform.flipV });
                      }}
                      className={`h-6 rounded border grid place-items-center ${
                        visualClip.transform.flipV
                          ? 'bg-carbon-750 text-signal-500 border-signal-500/70'
                          : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)]'
                      }`}
                      title="Flip vertical"
                    >
                      <FlipVertical className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <ProSliderRow
                    label="Scale"
                    value={evalVisualTransform?.scale ?? visualClip.transform.scale}
                    min={0.2}
                    max={2.5}
                    step={0.02}
                    display={`${Math.round((evalVisualTransform?.scale ?? visualClip.transform.scale) * 100)}%`}
                    onStart={commitHistorySnapshot}
                    onChange={(scale) => updateSelectedTransform({ scale })}
                    kfClip={visualClip}
                    kfProp="scale"
                    kfPlayheadMs={livePlayheadMs}
                    onToggleKf={() => toggleKeyframeAtPlayhead(visualClip.id, 'scale')}
                    onJumpKf={(dir) => jumpToAdjacentKeyframe(visualClip.id, 'scale', dir)}
                  />
                  <ProSliderRow
                    label="Pos X"
                    value={evalVisualTransform?.x ?? visualClip.transform.x}
                    min={-1}
                    max={1}
                    step={0.01}
                    display={`${Math.round((evalVisualTransform?.x ?? visualClip.transform.x) * 100)}`}
                    onStart={commitHistorySnapshot}
                    onChange={(x) => updateSelectedTransform({ x })}
                    kfClip={visualClip}
                    kfProp="x"
                    kfPlayheadMs={livePlayheadMs}
                    onToggleKf={() => toggleKeyframeAtPlayhead(visualClip.id, 'x')}
                    onJumpKf={(dir) => jumpToAdjacentKeyframe(visualClip.id, 'x', dir)}
                  />
                  <ProSliderRow
                    label="Pos Y"
                    value={evalVisualTransform?.y ?? visualClip.transform.y}
                    min={-1}
                    max={1}
                    step={0.01}
                    display={`${Math.round((evalVisualTransform?.y ?? visualClip.transform.y) * 100)}`}
                    onStart={commitHistorySnapshot}
                    onChange={(y) => updateSelectedTransform({ y })}
                    kfClip={visualClip}
                    kfProp="y"
                    kfPlayheadMs={livePlayheadMs}
                    onToggleKf={() => toggleKeyframeAtPlayhead(visualClip.id, 'y')}
                    onJumpKf={(dir) => jumpToAdjacentKeyframe(visualClip.id, 'y', dir)}
                  />
                  <ProSliderRow
                    label="Rotation"
                    value={evalVisualTransform?.rotation ?? visualClip.transform.rotation}
                    min={-180}
                    max={180}
                    step={1}
                    display={`${Math.round(evalVisualTransform?.rotation ?? visualClip.transform.rotation)}°`}
                    onStart={commitHistorySnapshot}
                    onChange={(rotation) => updateSelectedTransform({ rotation })}
                    kfClip={visualClip}
                    kfProp="rotation"
                    kfPlayheadMs={livePlayheadMs}
                    onToggleKf={() => toggleKeyframeAtPlayhead(visualClip.id, 'rotation')}
                    onJumpKf={(dir) => jumpToAdjacentKeyframe(visualClip.id, 'rotation', dir)}
                  />
                  <ProSliderRow
                    label="Opacity"
                    value={evalVisualTransform?.opacity ?? visualClip.transform.opacity}
                    min={0.05}
                    max={1}
                    step={0.02}
                    display={`${Math.round((evalVisualTransform?.opacity ?? visualClip.transform.opacity) * 100)}%`}
                    onStart={commitHistorySnapshot}
                    onChange={(opacity) => updateSelectedTransform({ opacity })}
                    kfClip={visualClip}
                    kfProp="opacity"
                    kfPlayheadMs={livePlayheadMs}
                    onToggleKf={() => toggleKeyframeAtPlayhead(visualClip.id, 'opacity')}
                    onJumpKf={(dir) => jumpToAdjacentKeyframe(visualClip.id, 'opacity', dir)}
                  />
                  {visualClip.kind !== 'adjustment' && (
                    <>
                      <ProSliderRow
                        label="Corner Radius"
                        value={visualClip.transform.borderRadius}
                        min={0}
                        max={64}
                        step={1}
                        display={`${Math.round(visualClip.transform.borderRadius)}px`}
                        onStart={commitHistorySnapshot}
                        onChange={(borderRadius) => updateSelectedTransform({ borderRadius })}
                      />
                      <ProSliderRow
                        label="Border Stroke"
                        value={visualClip.transform.borderWidth ?? 0}
                        min={0}
                        max={24}
                        step={1}
                        display={`${Math.round(visualClip.transform.borderWidth ?? 0)}px`}
                        onStart={commitHistorySnapshot}
                        onChange={(borderWidth) => updateSelectedTransform({ borderWidth })}
                      />
                      <ProSliderRow
                        label="Face Bias"
                        value={visualClip.transform.faceCropBias ?? 0}
                        min={-0.35}
                        max={0.35}
                        step={0.02}
                        display={`${Math.round((visualClip.transform.faceCropBias ?? 0) * 100)}%`}
                        onStart={commitHistorySnapshot}
                        onChange={(faceCropBias) => updateSelectedTransform({ faceCropBias })}
                      />
                      <div className="pt-1.5 border-t border-[var(--hairline)] space-y-1">
                        <div className="text-[9.5px] font-semibold uppercase tracking-wider text-[#636976]">
                          1-Click Grid Composer (Face-Aware)
                        </div>
                        <div className="grid grid-cols-3 gap-1">
                          {(
                            [
                              { id: '2_side', label: '2-Up Split' },
                              { id: '3_triptych', label: '3-Up 9:16' },
                              { id: '4_grid', label: '4-Up Quad' },
                              { id: '2_stack', label: '2-Stack' },
                              { id: '3_grid', label: '3-Grid' },
                              { id: 'pip_br', label: 'PiP Corner' },
                            ] as const
                          ).map((g) => (
                            <button
                              key={g.id}
                              type="button"
                              onClick={() =>
                                applySplitScreenLayout(g.id, {
                                  faceAwareBias: true,
                                  borderWidth: 4,
                                  borderColor: '#0C0D0F',
                                })
                              }
                              className="h-6 rounded bg-carbon-900 hover:bg-carbon-800 border border-[var(--hairline)] text-[9.5px] font-mono text-[#D5D9E2]"
                              title={`Arrange selected/stacked clips into ${g.label} with face-aware vertical crop bias`}
                            >
                              {g.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </>
                  )}
                  <div className="grid grid-cols-[74px_minmax(0,1fr)] items-center gap-2 min-w-0">
                    <span className="text-[11px] text-[#9AA0AC] truncate">Blend Mode</span>
                    <select
                      value={visualClip.transform.blendMode || 'normal'}
                      onChange={(e) => {
                        commitHistorySnapshot();
                        updateSelectedTransform({ blendMode: e.target.value as BlendModeId });
                      }}
                      className="w-full min-w-0 h-7 px-2 rounded bg-carbon-900 border border-[var(--hairline-strong)] text-[11px] text-[#F1F3F5] outline-none truncate"
                    >
                      <option value="normal">Normal</option>
                      <option value="screen">Screen (Light Leaks / Glow)</option>
                      <option value="soft-light">Soft Light (Film Halation)</option>
                      <option value="overlay">Overlay (Contrast Blend)</option>
                      <option value="add">Add (Linear Dodge)</option>
                      <option value="lighten">Lighten</option>
                      <option value="multiply">Multiply</option>
                    </select>
                  </div>
                  {visualClip.kind !== 'adjustment' && (
                    <>
                      <div className="grid grid-cols-[74px_minmax(0,1fr)] items-center gap-2 min-w-0">
                        <span className="text-[11px] text-[#9AA0AC] truncate">Transition In</span>
                        <select
                          value={visualClip.transitionIn?.type || 'none'}
                          onChange={(e) =>
                            setSelectedClipTransition(
                              e.target.value as TransitionTypeId,
                              visualClip.transitionIn?.durationMs || 500
                            )
                          }
                          className="w-full min-w-0 h-7 px-2 rounded bg-carbon-900 border border-[var(--hairline-strong)] text-[11px] text-[#F1F3F5] outline-none truncate"
                        >
                          <option value="none">None</option>
                          <optgroup label="Dissolves & Dips">
                            <option value="dissolve">Cross Dissolve (A→B)</option>
                            <option value="film_dissolve">Film Dissolve</option>
                            <option value="additive_dissolve">Additive Dissolve</option>
                            <option value="light_burn">Optical Light Burn</option>
                            <option value="dip_black">Dip to Black</option>
                            <option value="dip_white">Dip to White</option>
                            <option value="fade">Fade In</option>
                          </optgroup>
                          <optgroup label="Wipes & Motion">
                            <option value="slideleft">Push Left</option>
                            <option value="slideright">Push Right</option>
                            <option value="whip_left">Whip Pan Left</option>
                            <option value="whip_right">Whip Pan Right</option>
                            <option value="wipeleft">Wipe Left</option>
                            <option value="wiperight">Wipe Right</option>
                            <option value="split_open">Split Open</option>
                            <option value="zoomin">Zoom Crossfade</option>
                            <option value="cross_zoom">Cross Zoom Blur</option>
                            <option value="glitch_cut">RGB Glitch Cut</option>
                            <option value="circleopen">Iris Open</option>
                          </optgroup>
                        </select>
                      </div>
                      {visualClip.transitionIn && visualClip.transitionIn.type !== 'none' && (
                        <ProSliderRow
                          label="Trans. Len"
                          value={visualClip.transitionIn.durationMs}
                          min={150}
                          max={1800}
                          step={50}
                          display={`${visualClip.transitionIn.durationMs}ms`}
                          onStart={commitHistorySnapshot}
                          onChange={(durationMs) =>
                            setSelectedClipTransition(visualClip.transitionIn!.type, durationMs)
                          }
                        />
                      )}
                    </>
                  )}
                </Accordion>

                <Accordion title="Crop" defaultOpen={false}>
                  <ProSliderRow
                    label="Top"
                    value={visualClip.transform.cropTop}
                    min={0}
                    max={0.42}
                    step={0.01}
                    display={`${Math.round(visualClip.transform.cropTop * 100)}%`}
                    onStart={commitHistorySnapshot}
                    onChange={(cropTop) => updateSelectedTransform({ cropTop })}
                  />
                  <ProSliderRow
                    label="Bottom"
                    value={visualClip.transform.cropBottom}
                    min={0}
                    max={0.42}
                    step={0.01}
                    display={`${Math.round(visualClip.transform.cropBottom * 100)}%`}
                    onStart={commitHistorySnapshot}
                    onChange={(cropBottom) => updateSelectedTransform({ cropBottom })}
                  />
                  <ProSliderRow
                    label="Left"
                    value={visualClip.transform.cropLeft}
                    min={0}
                    max={0.42}
                    step={0.01}
                    display={`${Math.round(visualClip.transform.cropLeft * 100)}%`}
                    onStart={commitHistorySnapshot}
                    onChange={(cropLeft) => updateSelectedTransform({ cropLeft })}
                  />
                  <ProSliderRow
                    label="Right"
                    value={visualClip.transform.cropRight}
                    min={0}
                    max={0.42}
                    step={0.01}
                    display={`${Math.round(visualClip.transform.cropRight * 100)}%`}
                    onStart={commitHistorySnapshot}
                    onChange={(cropRight) => updateSelectedTransform({ cropRight })}
                  />
                </Accordion>

                {/* Keyframe Easing Curve Selector (visible whenever clip has keyframes!) */}
                {hasAnyKeyframes(visualClip) && (
                  <Accordion title="Keyframe Motion Curve" defaultOpen={true}>
                    <div className="grid grid-cols-5 gap-1">
                      {(
                        [
                          { id: 'linear', label: 'Linear' },
                          { id: 'easeInOut', label: 'Smooth' },
                          { id: 'easeIn', label: 'In' },
                          { id: 'easeOut', label: 'Out' },
                          { id: 'bounce', label: 'Bounce' },
                        ] as Array<{ id: KeyframeEasing; label: string }>
                      ).map((eItem) => {
                        const firstKf = Object.values(visualClip.keyframes || {}).find((a) => a && a.length > 0)?.[0];
                        const curEase = firstKf?.easing || 'easeInOut';
                        return (
                          <button
                            key={eItem.id}
                            type="button"
                            onClick={() => setClipKeyframeEasing(visualClip.id, eItem.id)}
                            className={`h-6 rounded text-[9.5px] font-semibold border transition-colors ${
                              curEase === eItem.id
                                ? 'bg-signal-500 text-[#0C0D0F] border-signal-400'
                                : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
                            }`}
                          >
                            {eItem.label}
                          </button>
                        );
                      })}
                    </div>
                    <p className="text-[9.5px] text-[#636976]">
                      Drag amber ◆ diamonds directly on the timeline clip to re-time keyframes.
                    </p>
                  </Accordion>
                )}

                {/* Feathered Masks, Keyframeable Shape Masks, Universal Track Matte & AI Smart Mask */}
                <Accordion
                  title="Mask & AI Smart Matte"
                  defaultOpen={false}
                  rightSlot={
                    visualClip.mask && visualClip.mask.shape !== 'none' ? (
                      <span className="px-1.5 py-0.5 rounded bg-signal-500/20 text-signal-500 text-[9px] font-mono font-bold uppercase">
                        {visualClip.mask.shape === 'matte' ? 'AI MATTE' : visualClip.mask.shape}
                      </span>
                    ) : null
                  }
                >
                  {(() => {
                    const evalMk = evaluateClipMask(visualClip, livePlayheadMs);
                    const mk = { ...DEFAULT_MASK, ...(visualClip.mask || {}), ...(evalMk || {}) };
                    const clipAsset = visualClip.assetId ? assets.find((a) => a.id === visualClip.assetId) : null;
                    const activeModel = smartMaskCaps?.models.find((m) => m.id === smartMaskEngine);
                    const refreshSmartCaps = async () => {
                      const c = await window.shutdacut?.getSmartMaskCapabilities?.();
                      if (c) setSmartMaskCaps(c);
                      return c || null;
                    };
                    const runPreviewPoints = async () => {
                      if (!clipAsset?.filePath || !window.shutdacut?.previewSmartMaskFrame) return;
                      if (smartMaskEngine === 'sam2_tiny' && smartMaskPoints.length === 0) {
                        pushToast('Click on the Monitor to add + Include / − Exclude points first', 'info');
                        return;
                      }
                      const localSec = Math.max(0, (livePlayheadMs - visualClip.timelineStartMs) / 1000);
                      const srcSec = visualClip.kind === 'image' ? 0 :
                        (visualClip.sourceStartMs + sourceOffsetMs(visualClip, localSec * 1000)) / 1000;
                      const initial = useEditorStore.getState();
                      setSmartMaskPickMode(true);
                      setSmartMaskBusy(true);
                      setSmartMaskProg({ phase: 'loading', percent: 35, message: 'Previewing current frame…', engine: smartMaskEngine });
                      try {
                        const res = await window.shutdacut.previewSmartMaskFrame({
                          filePath: clipAsset.filePath,
                          timeSec: srcSec,
                          engine: smartMaskEngine,
                          points: smartMaskPoints,
                          prompt: smartMaskPrompt,
                        });
                        const state = useEditorStore.getState();
                        if (!state.smartMaskPickMode || state.projectId !== initial.projectId ||
                            state.selectedClipId !== visualClip.id || state.smartMaskPoints !== smartMaskPoints) return;
                        if (res.ok && res.maskDataUrl) {
                          setSmartMaskPreviewDataUrl(res.maskDataUrl);
                          pushToast(`Mask preview ready (${res.elapsedMs ?? 0} ms)`, 'success');
                        } else {
                          pushToast(res.error || 'Mask preview failed', 'error');
                        }
                      } finally {
                        setSmartMaskBusy(false);
                        setSmartMaskProg(null);
                      }
                    };
                    const runSmartTrack = async () => {
                      if (!clipAsset?.filePath || !window.shutdacut?.trackSmartMaskClip) {
                        pushToast('Select a video clip on the timeline first', 'info');
                        return;
                      }
                      if (smartMaskEngine === 'sam2_tiny' && smartMaskPoints.length === 0) {
                        setSmartMaskPickMode(true);
                        pushToast('Left-click the subject on the Monitor first, then click Track Clip', 'info');
                        return;
                      }
                      setSmartMaskBusy(true);
                      const off = window.shutdacut.onSmartMaskProgress?.((ev) => setSmartMaskProg(ev));
                      try {
                        const applyMask = captureMaskTarget(visualClip);
                        const res = await window.shutdacut.trackSmartMaskClip(
                          {
                            clipId: visualClip.id,
                            filePath: clipAsset.filePath,
                            sourceStartSec: (visualClip.sourceStartMs || 0) / 1000,
                            durationSec: visualClip.durationMs / 1000,
                            speed: visualClip.speed || 1,
                            speedCurve: visualClip.speedCurve,
                            curveWindow: visualClip.curveWindow,
                            speedCurvePoints: visualClip.speedCurvePoints,
                            anchorSec: Math.max(0, (livePlayheadMs - visualClip.timelineStartMs) / 1000),
                            fps: useEditorStore.getState().fps || 30,
                            engine: smartMaskEngine,
                            points: smartMaskPoints,
                            prompt: smartMaskPrompt,
                            trackFps: smartMaskEngine === 'sam3_text' ? 10 : 12,
                            workSize: 512,
                          },
                          currentProjectRef()
                        );
                        if (res.ok && res.mattePath) {
                          if (!applyMask({
                            shape: 'matte',
                            mattePath: res.mattePath,
                            matteMediaUrl: res.matteMediaUrl,
                            feather: mk.feather ?? 0.04,
                            choke: mk.choke ?? 0,
                            invert: false,
                            smartMaskEngine,
                            smartMaskPrompt: smartMaskEngine === 'sam3_text' ? smartMaskPrompt : undefined,
                          })) {
                            pushToast('The original clip changed. The generated matte was not applied.', 'info');
                            return;
                          }
                          pushToast(
                            `AI Smart Matte applied (${res.engineLabel || smartMaskEngine}${res.elapsedMs ? ` · ${(res.elapsedMs / 1000).toFixed(1)}s` : ''})`,
                            'success'
                          );
                        } else {
                          pushToast(res.error || 'Smart Mask tracking failed', 'error');
                        }
                      } finally {
                        off?.();
                        setSmartMaskBusy(false);
                        setSmartMaskProg(null);
                      }
                    };
                    return (
                      <>
                        <div className="grid grid-cols-5 gap-1">
                          {(
                            [
                              { id: 'none', label: 'None' },
                              { id: 'circle', label: 'Circle' },
                              { id: 'rectangle', label: 'Rect' },
                              { id: 'linear', label: 'Linear' },
                              { id: 'matte', label: 'AI Matte' },
                            ] as Array<{ id: MaskShapeId; label: string }>
                          ).map((sh) => (
                            <button
                              key={sh.id}
                              type="button"
                              onClick={() => {
                                commitHistorySnapshot();
                                updateSelectedMask({ shape: sh.id });
                                if (sh.id === 'matte' && !smartMaskCaps) {
                                  void refreshSmartCaps();
                                }
                                if (sh.id !== 'matte' && smartMaskPickMode) {
                                  setSmartMaskPickMode(false);
                                }
                              }}
                              className={`h-6 rounded text-[9.5px] font-semibold border transition-colors ${
                                mk.shape === sh.id
                                  ? 'bg-signal-500 text-[#0C0D0F] border-signal-400'
                                  : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
                              }`}
                            >
                              {sh.label}
                            </button>
                          ))}
                        </div>

                        {mk.shape === 'matte' && (
                          <div className="space-y-2 pt-1">
                            {/* Track Matte Source (Import external or show generated matte) */}
                            <div className="p-2 rounded bg-carbon-900/90 border border-[var(--hairline)] space-y-1.5">
                              <div className="flex items-center justify-between gap-1.5">
                                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#9AA0AC]">
                                  Track Matte Video / PNG
                                </span>
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      const applyMask = captureMaskTarget(visualClip);
                                      const picked = await window.shutdacut?.pickMatteFile?.();
                                      if (!picked) return;
                                      if (!applyMask({ mattePath: picked.filePath, matteMediaUrl: picked.mediaUrl })) {
                                        pushToast('The clip changed. Import the matte again.', 'info');
                                        return;
                                      }
                                      pushToast(`Loaded Track Matte: ${picked.name}`, 'success');
                                    }}
                                    className="px-2 h-5 rounded bg-carbon-800 hover:bg-carbon-700 border border-[var(--hairline)] text-[10px] text-[#F1F3F5] font-medium"
                                  >
                                    Import Matte…
                                  </button>
                                  {mk.mattePath && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        commitHistorySnapshot();
                                        updateSelectedMask({ mattePath: undefined, matteMediaUrl: undefined });
                                      }}
                                      className="px-1.5 h-5 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-400 text-[10px]"
                                      title="Clear matte source"
                                    >
                                      ×
                                    </button>
                                  )}
                                </div>
                              </div>
                              <div className="text-[10px] font-mono text-[#636976] truncate">
                                {mk.mattePath
                                  ? mk.mattePath.split(/[\\/]/).pop()
                                  : 'No matte linked — import any B&W mask MP4 or generate with AI below'}
                              </div>
                            </div>

                            {/* Built-in AI Smart Mask Generator (ONNX DirectML / Zero ComfyUI) */}
                            <div className="p-2 rounded bg-carbon-900/90 border border-signal-500/25 space-y-2">
                              <div className="flex items-center justify-between">
                                <span className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-signal-400">
                                  <Sparkles className="w-3 h-3" />
                                  AI Smart Mask
                                </span>
                                <span className="text-[9px] font-mono text-[#636976]">
                                  {smartMaskCaps?.deviceLabel || 'ONNX DirectML'}
                                </span>
                              </div>

                              <div className="grid grid-cols-3 gap-1">
                                {(
                                  [
                                    { id: 'sam2_tiny', label: 'Click Object' },
                                    { id: 'ben3', label: 'Auto Subject' },
                                    { id: 'sam3_text', label: 'Text Prompt' },
                                  ] as Array<{ id: SmartMaskEngineId; label: string }>
                                ).map((eng) => (
                                  <button
                                    key={eng.id}
                                    type="button"
                                    onClick={() => {
                                      setSmartMaskEngine(eng.id);
                                      if (!smartMaskCaps) void refreshSmartCaps();
                                      if (eng.id !== 'sam2_tiny' && smartMaskPickMode) setSmartMaskPickMode(false);
                                    }}
                                    className={`h-6 rounded text-[9.5px] font-semibold border transition-colors ${
                                      smartMaskEngine === eng.id
                                        ? 'bg-signal-500/20 text-signal-400 border-signal-500/60'
                                        : 'bg-carbon-950 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
                                    }`}
                                  >
                                    {eng.label}
                                  </button>
                                ))}
                              </div>

                              {smartMaskEngine === 'sam3_text' && (
                                <p className="text-[10px] text-[#AEB4BC]">
                                  Uses your local ComfyUI Python environment and SAM 3.1 checkpoint. No running server needed.
                                </p>
                              )}
                              {activeModel && !activeModel.installed && (
                                <button
                                  type="button"
                                  disabled={smartMaskBusy}
                                  onClick={async () => {
                                    if (!window.shutdacut?.downloadSmartMaskModel) return;
                                    setSmartMaskBusy(true);
                                    const off = window.shutdacut.onSmartMaskProgress?.((ev) => setSmartMaskProg(ev));
                                    try {
                                      const res = await window.shutdacut.downloadSmartMaskModel(smartMaskEngine);
                                      if (res.ok) {
                                        await refreshSmartCaps();
                                        pushToast(`${activeModel.label} downloaded and ready`, 'success');
                                      } else {
                                        pushToast(res.error || 'Model download failed', 'error');
                                      }
                                    } finally {
                                      off?.();
                                      setSmartMaskBusy(false);
                                      setSmartMaskProg(null);
                                    }
                                  }}
                                  className="w-full h-7 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/40 text-amber-300 text-[10px] font-semibold flex items-center justify-center gap-1.5"
                                >
                                  <Download className="w-3 h-3" />
                                  Download {activeModel.label} ({activeModel.sizeMb} MB · {activeModel.license})
                                </button>
                              )}

                              {smartMaskEngine === 'sam2_tiny' && (
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => setSmartMaskPickMode(!smartMaskPickMode)}
                                    className={`flex-1 h-6 rounded text-[10px] font-semibold border transition-colors ${
                                      smartMaskPickMode
                                        ? 'bg-emerald-500 text-[#0C0D0F] border-emerald-400'
                                        : 'bg-carbon-800 text-[#F1F3F5] border-[var(--hairline)] hover:border-signal-400/50'
                                    }`}
                                  >
                                    {smartMaskPickMode
                                      ? `Picking on Monitor (${smartMaskPoints.length})`
                                      : `Pick on Monitor (${smartMaskPoints.length})`}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={smartMaskBusy || smartMaskPoints.length === 0}
                                    onClick={() => void runPreviewPoints()}
                                    className="px-2 h-6 rounded bg-carbon-800 hover:bg-carbon-700 disabled:opacity-40 border border-[var(--hairline)] text-[10px] text-[#F1F3F5]"
                                  >
                                    Preview
                                  </button>
                                  {smartMaskPoints.length > 0 && (
                                    <button
                                      type="button"
                                      onClick={() => clearSmartMaskPoints()}
                                      className="px-1.5 h-6 rounded bg-carbon-800 hover:bg-rose-500/20 text-[#9AA0AC] hover:text-rose-300 text-[10px]"
                                      title="Clear picked points"
                                    >
                                      ×
                                    </button>
                                  )}
                                </div>
                              )}

                              {smartMaskEngine === 'sam3_text' && (
                                <input
                                  type="text"
                                  value={smartMaskPrompt}
                                  onChange={(e) => setSmartMaskPrompt(e.target.value)}
                                  placeholder="e.g. cream suit:1, bride hands"
                                  className="w-full h-7 px-2 rounded bg-carbon-950 border border-[var(--hairline)] text-[11px] text-[#F1F3F5] placeholder:text-[#636976] focus:outline-none focus:border-signal-500"
                                />
                              )}

                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={smartMaskBusy}
                                  onClick={() => void runSmartTrack()}
                                  className="flex-1 h-7 rounded bg-signal-500 hover:bg-signal-400 disabled:opacity-50 text-[#0C0D0F] text-[10.5px] font-bold flex items-center justify-center gap-1.5"
                                >
                                  {smartMaskBusy ? (
                                    <>
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                      {smartMaskProg?.message || 'Processing…'}
                                    </>
                                  ) : smartMaskEngine === 'ben3' ? (
                                    '1-Click Auto Subject Matte'
                                  ) : smartMaskEngine === 'sam3_text' ? (
                                    'Track Prompt (10 fps)'
                                  ) : (
                                    'Track Clip (12 fps)'
                                  )}
                                </button>
                                {smartMaskBusy && (
                                  <button
                                    type="button"
                                    onClick={() => void window.shutdacut?.cancelSmartMask?.()}
                                    className="px-2 h-7 rounded bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-rose-300 text-[10px] font-semibold"
                                  >
                                    Stop
                                  </button>
                                )}
                              </div>

                              {smartMaskProg && smartMaskBusy && (
                                <div className="w-full h-1 rounded-full bg-carbon-950 overflow-hidden">
                                  <div
                                    className="h-full bg-signal-500 transition-all duration-200"
                                    style={{ width: `${Math.max(4, Math.min(100, smartMaskProg.percent))}%` }}
                                  />
                                </div>
                              )}
                            </div>

                            <label className="flex items-center justify-between text-[11px]">
                              Matte channel
                              <select className="bg-carbon-800 rounded px-2 py-1" value={mk.maskMode ?? 'luma'}
                                onChange={e => {
                                  commitHistorySnapshot();
                                  updateSelectedMask({ maskMode: e.target.value === 'alpha' ? 'alpha' : 'luma' });
                                }}>
                                <option value="luma">Luminance</option>
                                <option value="alpha">Alpha</option>
                              </select>
                            </label>
                            {/* Live GPU Matte Refinement Sliders */}
                            <ProSliderRow
                              label="Feather"
                              value={mk.feather}
                              min={0}
                              max={0.4}
                              step={0.01}
                              display={`${Math.round(mk.feather * 80)}px`}
                              onStart={commitHistorySnapshot}
                              onChange={(feather) => updateSelectedMask({ feather })}
                            />
                            <ProSliderRow
                              label="Choke / Exp"
                              value={mk.choke ?? 0}
                              min={-1}
                              max={1}
                              step={0.02}
                              display={`${Math.round((mk.choke ?? 0) * 100)}%`}
                              onStart={commitHistorySnapshot}
                              onChange={(choke) => updateSelectedMask({ choke })}
                            />
                            <ProSliderRow
                              label="Matte Sync"
                              value={mk.matteOffsetMs ?? 0}
                              min={Math.min(-500, Math.floor((mk.matteOffsetMs ?? 0) / 1000) * 1000)}
                              max={Math.max(500, Math.ceil((mk.matteOffsetMs ?? 0) / 1000) * 1000)}
                              step={10}
                              display={`${Math.round(mk.matteOffsetMs ?? 0)}ms`}
                              onStart={commitHistorySnapshot}
                              onChange={(matteOffsetMs) => updateSelectedMask({ matteOffsetMs })}
                            />
                          </div>
                        )}

                        {mk.shape !== 'none' && mk.shape !== 'matte' && (
                          <>
                            <ProSliderRow
                              label="Center X"
                              value={mk.x}
                              min={-0.5}
                              max={0.5}
                              step={0.01}
                              display={`${Math.round(mk.x * 100)}%`}
                              onStart={commitHistorySnapshot}
                              onChange={(x) => updateSelectedMask({ x })}
                              kfClip={visualClip}
                              kfProp="maskX"
                              kfPlayheadMs={livePlayheadMs}
                              onToggleKf={() => toggleKeyframeAtPlayhead(visualClip.id, 'maskX')}
                              onJumpKf={(d) => jumpToAdjacentKeyframe(visualClip.id, 'maskX', d)}
                            />
                            <ProSliderRow
                              label="Center Y"
                              value={mk.y}
                              min={-0.5}
                              max={0.5}
                              step={0.01}
                              display={`${Math.round(mk.y * 100)}%`}
                              onStart={commitHistorySnapshot}
                              onChange={(y) => updateSelectedMask({ y })}
                              kfClip={visualClip}
                              kfProp="maskY"
                              kfPlayheadMs={livePlayheadMs}
                              onToggleKf={() => toggleKeyframeAtPlayhead(visualClip.id, 'maskY')}
                              onJumpKf={(d) => jumpToAdjacentKeyframe(visualClip.id, 'maskY', d)}
                            />
                            {mk.shape !== 'linear' && (
                              <>
                                <ProSliderRow
                                  label="Width"
                                  value={mk.width}
                                  min={0.1}
                                  max={1.25}
                                  step={0.01}
                                  display={`${Math.round(mk.width * 100)}%`}
                                  onStart={commitHistorySnapshot}
                                  onChange={(width) => updateSelectedMask({ width })}
                                  kfClip={visualClip}
                                  kfProp="maskWidth"
                                  kfPlayheadMs={livePlayheadMs}
                                  onToggleKf={() => toggleKeyframeAtPlayhead(visualClip.id, 'maskWidth')}
                                  onJumpKf={(d) => jumpToAdjacentKeyframe(visualClip.id, 'maskWidth', d)}
                                />
                                <ProSliderRow
                                  label="Height"
                                  value={mk.height}
                                  min={0.1}
                                  max={1.25}
                                  step={0.01}
                                  display={`${Math.round(mk.height * 100)}%`}
                                  onStart={commitHistorySnapshot}
                                  onChange={(height) => updateSelectedMask({ height })}
                                  kfClip={visualClip}
                                  kfProp="maskHeight"
                                  kfPlayheadMs={livePlayheadMs}
                                  onToggleKf={() => toggleKeyframeAtPlayhead(visualClip.id, 'maskHeight')}
                                  onJumpKf={(d) => jumpToAdjacentKeyframe(visualClip.id, 'maskHeight', d)}
                                />
                              </>
                            )}
                            <ProSliderRow
                              label="Feather"
                              value={mk.feather}
                              min={0}
                              max={0.4}
                              step={0.01}
                              display={`${Math.round(mk.feather * 250)}%`}
                              onStart={commitHistorySnapshot}
                              onChange={(feather) => updateSelectedMask({ feather })}
                            />
                            <ProSliderRow
                              label="Rotation"
                              value={mk.rotation}
                              min={-180}
                              max={180}
                              step={1}
                              display={`${Math.round(mk.rotation)}°`}
                              onStart={commitHistorySnapshot}
                              onChange={(rotation) => updateSelectedMask({ rotation })}
                              kfClip={visualClip}
                              kfProp="maskRotation"
                              kfPlayheadMs={livePlayheadMs}
                              onToggleKf={() => toggleKeyframeAtPlayhead(visualClip.id, 'maskRotation')}
                              onJumpKf={(d) => jumpToAdjacentKeyframe(visualClip.id, 'maskRotation', d)}
                            />
                          </>
                        )}

                        {mk.shape !== 'none' && (
                          <div className="space-y-1.5 pt-1 border-t border-[var(--hairline)]">
                            <div className="flex items-center justify-between">
                              <span className="text-[11px] text-[#9AA0AC]">Invert Mask</span>
                              <button
                                type="button"
                                onClick={() => {
                                  commitHistorySnapshot();
                                  updateSelectedMask({ invert: !mk.invert });
                                }}
                                className={`pro-switch ${mk.invert ? 'is-on' : ''}`}
                              >
                                <span className="pro-switch-thumb" />
                              </button>
                            </div>
                            <div className="flex items-center justify-between">
                              <span className="text-[11px] text-[#9AA0AC]">Ruby-Lith Overlay</span>
                              <button
                                type="button"
                                onClick={() => updateSelectedMask({ overlayPreview: !mk.overlayPreview })}
                                className={`pro-switch ${mk.overlayPreview ? 'is-on' : ''}`}
                              >
                                <span className="pro-switch-thumb" />
                              </button>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] text-[#9AA0AC]">Align V2/V1</span>
                              <div className="grid grid-cols-3 gap-1">
                                {(
                                  [
                                    { id: 'none', label: 'Off' },
                                    { id: 'onion', label: 'Onion' },
                                    { id: 'difference', label: 'Diff' },
                                  ] as const
                                ).map((m) => (
                                  <button
                                    key={m.id}
                                    type="button"
                                    onClick={() => updateSelectedMask({ alignBlendMode: m.id })}
                                    className={`px-1.5 h-5 rounded text-[9.5px] font-semibold border ${
                                      (mk.alignBlendMode || 'none') === m.id
                                        ? 'bg-signal-500 text-[#0C0D0F] border-signal-400'
                                        : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)]'
                                    }`}
                                  >
                                    {m.label}
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>
                        )}
                      </>
                    );
                  })()}
                </Accordion>

                {/* Chroma Key (Green/Blue Screen) & Luma Key (Remove Black/White BG) */}
                {visualClip.kind !== 'adjustment' && (
                  <Accordion
                    title="Chroma & Luma Key"
                    defaultOpen={false}
                    rightSlot={
                      visualClip.chromaKey?.enabled ? (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 text-[9px] font-mono font-bold">
                          KEYED
                        </span>
                      ) : null
                    }
                  >
                    {(() => {
                      const ck = { ...DEFAULT_CHROMA_KEY, ...(visualClip.chromaKey || {}) };
                      return (
                        <>
                          <div className="flex items-center justify-between">
                            <div>
                              <div className="text-[11px] font-medium text-[#F1F3F5]">Enable Keying</div>
                              <div className="text-[9.5px] text-[#636976]">WebGL2 GPU live + 1:1 FFmpeg export</div>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                commitHistorySnapshot();
                                updateSelectedChromaKey({ enabled: !ck.enabled });
                              }}
                              className={`pro-switch ${ck.enabled ? 'is-on' : ''}`}
                            >
                              <span className="pro-switch-thumb" />
                            </button>
                          </div>
                          {ck.enabled && (
                            <>
                              <div className="grid grid-cols-3 gap-1">
                                {(
                                  [
                                    { id: 'chroma', label: 'Chroma' },
                                    { id: 'luma_dark', label: 'No Black' },
                                    { id: 'luma_light', label: 'No White' },
                                  ] as const
                                ).map((m) => (
                                  <button
                                    key={m.id}
                                    type="button"
                                    onClick={() => {
                                      commitHistorySnapshot();
                                      updateSelectedChromaKey({ mode: m.id });
                                    }}
                                    className={`h-6 rounded text-[9.5px] font-semibold border transition-colors ${
                                      ck.mode === m.id
                                        ? 'bg-emerald-500 text-[#0C0D0F] border-emerald-400'
                                        : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
                                    }`}
                                  >
                                    {m.label}
                                  </button>
                                ))}
                              </div>
                              {ck.mode === 'chroma' && (
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-[11px] text-[#9AA0AC]">Key Color</span>
                                  <div className="flex items-center gap-1.5">
                                    {['#00D146', '#00FF00', '#0047FF', '#00B8D9'].map((hex) => (
                                      <button
                                        key={hex}
                                        type="button"
                                        onClick={() => {
                                          commitHistorySnapshot();
                                          updateSelectedChromaKey({ keyColor: hex });
                                        }}
                                        className={`w-4 h-4 rounded-sm border ${
                                          ck.keyColor.toUpperCase() === hex ? 'border-white scale-110' : 'border-white/25'
                                        }`}
                                        style={{ backgroundColor: hex }}
                                      />
                                    ))}
                                    <input
                                      type="color"
                                      value={ck.keyColor}
                                      onChange={(e) => updateSelectedChromaKey({ keyColor: e.target.value })}
                                      className="w-5 h-5 rounded bg-transparent border border-white/20 cursor-pointer"
                                      title="Pick custom screen color"
                                    />
                                  </div>
                                </div>
                              )}
                              <ProSliderRow
                                label="Tolerance"
                                value={ck.similarity}
                                min={0.05}
                                max={0.65}
                                step={0.01}
                                display={`${Math.round(ck.similarity * 100)}%`}
                                onStart={commitHistorySnapshot}
                                onChange={(similarity) => updateSelectedChromaKey({ similarity })}
                              />
                              <ProSliderRow
                                label="Feather"
                                value={ck.smoothness}
                                min={0.01}
                                max={0.4}
                                step={0.01}
                                display={`${Math.round(ck.smoothness * 100)}%`}
                                onStart={commitHistorySnapshot}
                                onChange={(smoothness) => updateSelectedChromaKey({ smoothness })}
                              />
                              {ck.mode === 'chroma' && (
                                <ProSliderRow
                                  label="Despill"
                                  value={ck.spillSuppress}
                                  min={0}
                                  max={1}
                                  step={0.02}
                                  display={`${Math.round(ck.spillSuppress * 100)}%`}
                                  onStart={commitHistorySnapshot}
                                  onChange={(spillSuppress) => updateSelectedChromaKey({ spillSuppress })}
                                />
                              )}
                            </>
                          )}
                        </>
                      );
                    })()}
                  </Accordion>
                )}

                <Accordion
                  title={visualClip.kind === 'adjustment' ? 'Video FX Shaders' : 'Video FX & Cleanup'}
                  defaultOpen={visualClip.kind === 'adjustment'}
                  rightSlot={
                    visualClip.videoFx?.blurBg ||
                    visualClip.videoFx?.denoise ||
                    visualClip.videoFx?.deflicker ||
                    (visualClip.videoFx?.dreamGlow ?? 0) > 0.01 ||
                    (visualClip.videoFx?.filmGrain ?? 0) > 0.01 ||
                    (visualClip.videoFx?.rgbSplit ?? 0) > 0.01 ||
                    (visualClip.videoFx?.vhsRetro ?? 0) > 0.01 ||
                    (visualClip.videoFx?.cinemaBars ?? 0) > 0.01 ||
                    (visualClip.videoFx?.lightLeak ?? 0) > 0.01 ||
                    (visualClip.videoFx?.halation ?? 0) > 0.01 ||
                    (visualClip.videoFx?.prismEdge ?? 0) > 0.01 ||
                    (visualClip.videoFx?.anamorphicFlare ?? 0) > 0.01 ||
                    (visualClip.videoFx?.tiltShift ?? 0) > 0.01 ||
                    (visualClip.videoFx?.oldFilm ?? 0) > 0.01 ||
                    (visualClip.videoFx?.mosaic ?? 0) > 0.01 ||
                    (visualClip.videoFx?.impactShake ?? 0) > 0.01 ||
                    (visualClip.videoFx?.whipBlur ?? 0) > 0.01 ? (
                      <span className="px-1.5 py-0.5 rounded bg-signal-500/20 text-signal-500 text-[9px] font-mono font-bold">
                        ON
                      </span>
                    ) : null
                  }
                >
                  {visualClip.kind !== 'adjustment' && (
                    <>
                      <label className="flex items-center justify-between cursor-pointer">
                        <div>
                          <div className="text-[11px] font-medium text-[#F1F3F5]">Blurred Video Background</div>
                          <div className="text-[9.5px] text-[#636976]">Fills black bars with soft video blur</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            commitHistorySnapshot();
                            updateSelectedVideoFx({
                              blurBg: !visualClip.videoFx?.blurBg,
                              blurBgStrength: visualClip.videoFx?.blurBgStrength ?? 0.65,
                            });
                          }}
                          className={`pro-switch ${visualClip.videoFx?.blurBg ? 'is-on' : ''}`}
                        >
                          <span className="pro-switch-thumb" />
                        </button>
                      </label>
                      {visualClip.videoFx?.blurBg && (
                        <ProSliderRow
                          label="Blur Amount"
                          value={visualClip.videoFx.blurBgStrength ?? 0.65}
                          min={0.2}
                          max={1}
                          step={0.05}
                          display={`${Math.round((visualClip.videoFx.blurBgStrength ?? 0.65) * 100)}%`}
                          onStart={commitHistorySnapshot}
                          onChange={(blurBgStrength) => updateSelectedVideoFx({ blurBgStrength })}
                        />
                      )}
                    </>
                  )}

                  {visualClip.kind === 'video' && (
                    <>
                      <label className="flex items-center justify-between cursor-pointer">
                        <div>
                          <div className="text-[11px] font-medium text-[#F1F3F5]">Reduce Image Noise</div>
                          <div className="text-[9.5px] text-[#636976]">FFmpeg 3D denoiser for night/grainy shots</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            commitHistorySnapshot();
                            updateSelectedVideoFx({ denoise: !visualClip.videoFx?.denoise });
                          }}
                          className={`pro-switch ${visualClip.videoFx?.denoise ? 'is-on' : ''}`}
                        >
                          <span className="pro-switch-thumb" />
                        </button>
                      </label>

                      <label className="flex items-center justify-between cursor-pointer">
                        <div>
                          <div className="text-[11px] font-medium text-[#F1F3F5]">Remove Flicker</div>
                          <div className="text-[9.5px] text-[#636976]">Smooths indoor LED &amp; timelapse flicker</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            commitHistorySnapshot();
                            updateSelectedVideoFx({ deflicker: !visualClip.videoFx?.deflicker });
                          }}
                          className={`pro-switch ${visualClip.videoFx?.deflicker ? 'is-on' : ''}`}
                        >
                          <span className="pro-switch-thumb" />
                        </button>
                      </label>

                      <div className="pt-1 border-t border-[var(--hairline)] flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={stabilizing}
                          onClick={async () => {
                            if (!window.shutdacut) {
                              pushToast('Video stabilization runs inside the ShutDaCut desktop app', 'info');
                              return;
                            }
                            const srcAsset = visualClip.assetId
                              ? assets.find((a) => a.id === visualClip.assetId)
                              : null;
                            if (!srcAsset) return;
                            setStabilizing(true);
                            pushToast('Running 2-pass vidstab video stabilization…', 'info');
                            try {
                              const res = await window.shutdacut.stabilizeVideoClip({
                                filePath: srcAsset.filePath,
                                smoothing: 12,
                              }, currentProjectRef());
                              if (res.ok && res.asset) {
                                swapClipAsset(visualClip.id, res.asset, 'Stabilized');
                              } else {
                                pushToast(`Stabilize failed: ${res.error || 'Unknown error'}`, 'error');
                              }
                            } finally {
                              setStabilizing(false);
                            }
                          }}
                          className="flex-1 h-7 rounded bg-carbon-800 hover:bg-carbon-750 border border-signal-500/50 text-[10.5px] font-semibold text-[#F1F3F5] flex items-center justify-center gap-1.5 disabled:opacity-50"
                          title="Run 2-pass FFmpeg vidstab stabilization (saves copy with 1-click Revert)"
                        >
                          {stabilizing ? (
                            <Loader2 className="w-3 h-3 animate-spin text-signal-500" />
                          ) : (
                            <Sparkles className="w-3 h-3 text-signal-500" />
                          )}
                          <span>{stabilizing ? 'Stabilizing…' : 'Stabilize Shaky Clip'}</span>
                        </button>
                        {visualClip.originalAssetId && !stabilizing && (
                          <button
                            type="button"
                            onClick={() => revertClipToOriginalAsset(visualClip.id)}
                            className="h-7 px-2 rounded bg-carbon-900 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[10px] text-[#9AA0AC] hover:text-[#F1F3F5]"
                            title="Revert back to original clip"
                          >
                            Revert
                          </button>
                        )}
                      </div>
                    </>
                  )}

                  {/* Built-In Video FX Shaders (Works on Clips & Adjustment Layers — 1:1 FFmpeg Export!) */}
                  <div className="pt-1.5 border-t border-[var(--hairline)] space-y-1.5">
                    <div className="text-[10px] font-semibold text-[#9AA0AC]">Built-In Video FX Shaders</div>
                    <ProSliderRow
                      label="Dream Glow"
                      value={visualClip.videoFx?.dreamGlow ?? 0}
                      min={0}
                      max={1}
                      step={0.05}
                      display={`${Math.round((visualClip.videoFx?.dreamGlow ?? 0) * 100)}%`}
                      onStart={commitHistorySnapshot}
                      onChange={(dreamGlow) => updateSelectedVideoFx({ dreamGlow })}
                    />
                    <ProSliderRow
                      label="Film Grain"
                      value={visualClip.videoFx?.filmGrain ?? 0}
                      min={0}
                      max={1}
                      step={0.05}
                      display={`${Math.round((visualClip.videoFx?.filmGrain ?? 0) * 100)}%`}
                      onStart={commitHistorySnapshot}
                      onChange={(filmGrain) => updateSelectedVideoFx({ filmGrain })}
                    />
                    <ProSliderRow
                      label="RGB Split"
                      value={visualClip.videoFx?.rgbSplit ?? 0}
                      min={0}
                      max={1}
                      step={0.05}
                      display={`${Math.round((visualClip.videoFx?.rgbSplit ?? 0) * 100)}%`}
                      onStart={commitHistorySnapshot}
                      onChange={(rgbSplit) => updateSelectedVideoFx({ rgbSplit })}
                    />
                    <ProSliderRow
                      label="VHS Retro"
                      value={visualClip.videoFx?.vhsRetro ?? 0}
                      min={0}
                      max={1}
                      step={0.05}
                      display={`${Math.round((visualClip.videoFx?.vhsRetro ?? 0) * 100)}%`}
                      onStart={commitHistorySnapshot}
                      onChange={(vhsRetro) => updateSelectedVideoFx({ vhsRetro })}
                    />
                    <ProSliderRow
                      label="Cinema Bars"
                      value={visualClip.videoFx?.cinemaBars ?? 0}
                      min={0}
                      max={1}
                      step={0.05}
                      display={`${Math.round((visualClip.videoFx?.cinemaBars ?? 0) * 100)}%`}
                      onStart={commitHistorySnapshot}
                      onChange={(cinemaBars) => updateSelectedVideoFx({ cinemaBars })}
                    />
                    <ProSliderRow
                      label="Optical Light Leak"
                      value={visualClip.videoFx?.lightLeak ?? 0}
                      min={0}
                      max={1}
                      step={0.05}
                      display={`${Math.round((visualClip.videoFx?.lightLeak ?? 0) * 100)}%`}
                      onStart={commitHistorySnapshot}
                      onChange={(lightLeak) => updateSelectedVideoFx({ lightLeak })}
                    />
                    <ProSliderRow
                      label="Ruby Halation"
                      value={visualClip.videoFx?.halation ?? 0}
                      min={0}
                      max={1}
                      step={0.05}
                      display={`${Math.round((visualClip.videoFx?.halation ?? 0) * 100)}%`}
                      onStart={commitHistorySnapshot}
                      onChange={(halation) => updateSelectedVideoFx({ halation })}
                    />
                    <ProSliderRow
                      label="Glass Prism Edge"
                      value={visualClip.videoFx?.prismEdge ?? 0}
                      min={0}
                      max={1}
                      step={0.05}
                      display={`${Math.round((visualClip.videoFx?.prismEdge ?? 0) * 100)}%`}
                      onStart={commitHistorySnapshot}
                      onChange={(prismEdge) => updateSelectedVideoFx({ prismEdge })}
                    />
                    <ProSliderRow
                      label="Anamorphic Flare"
                      value={visualClip.videoFx?.anamorphicFlare ?? 0}
                      min={0}
                      max={1}
                      step={0.05}
                      display={`${Math.round((visualClip.videoFx?.anamorphicFlare ?? 0) * 100)}%`}
                      onStart={commitHistorySnapshot}
                      onChange={(anamorphicFlare) => updateSelectedVideoFx({ anamorphicFlare })}
                    />
                    <ProSliderRow
                      label="Tilt-Shift Bokeh"
                      value={visualClip.videoFx?.tiltShift ?? 0}
                      min={0}
                      max={1}
                      step={0.05}
                      display={`${Math.round((visualClip.videoFx?.tiltShift ?? 0) * 100)}%`}
                      onStart={commitHistorySnapshot}
                      onChange={(tiltShift) => updateSelectedVideoFx({ tiltShift })}
                    />
                    <ProSliderRow
                      label="Vintage 8mm"
                      value={visualClip.videoFx?.oldFilm ?? 0}
                      min={0}
                      max={1}
                      step={0.05}
                      display={`${Math.round((visualClip.videoFx?.oldFilm ?? 0) * 100)}%`}
                      onStart={commitHistorySnapshot}
                      onChange={(oldFilm) => updateSelectedVideoFx({ oldFilm })}
                    />
                    <ProSliderRow
                      label="Pixel Mosaic"
                      value={visualClip.videoFx?.mosaic ?? 0}
                      min={0}
                      max={1}
                      step={0.05}
                      display={`${Math.round((visualClip.videoFx?.mosaic ?? 0) * 100)}%`}
                      onStart={commitHistorySnapshot}
                      onChange={(mosaic) => updateSelectedVideoFx({ mosaic })}
                    />
                    <ProSliderRow
                      label="Impact Shake"
                      value={visualClip.videoFx?.impactShake ?? 0}
                      min={0}
                      max={1}
                      step={0.05}
                      display={`${Math.round((visualClip.videoFx?.impactShake ?? 0) * 100)}%`}
                      onStart={commitHistorySnapshot}
                      onChange={(impactShake) => updateSelectedVideoFx({ impactShake })}
                    />
                    <ProSliderRow
                      label="Whip Blur"
                      value={visualClip.videoFx?.whipBlur ?? 0}
                      min={0}
                      max={1}
                      step={0.05}
                      display={`${Math.round((visualClip.videoFx?.whipBlur ?? 0) * 100)}%`}
                      onStart={commitHistorySnapshot}
                      onChange={(whipBlur) => updateSelectedVideoFx({ whipBlur })}
                    />
                  </div>
                </Accordion>

                {visualClip.kind !== 'adjustment' && (
                  <Accordion
                    title="Animation (In / Out / Combo)"
                  defaultOpen={false}
                  rightSlot={
                    (visualClip.animation?.inType && visualClip.animation.inType !== 'none') ||
                    (visualClip.animation?.outType && visualClip.animation.outType !== 'none') ||
                    (visualClip.animation?.comboType && visualClip.animation.comboType !== 'none') ? (
                      <span className="px-1.5 py-0.5 rounded bg-signal-500/20 text-signal-500 text-[9px] font-mono font-bold">
                        ANIM
                      </span>
                    ) : null
                  }
                >
                  <div className="grid grid-cols-3 gap-1 bg-carbon-900 p-0.5 rounded border border-[var(--hairline)]">
                    {(['in', 'out', 'combo'] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setAnimTab(t)}
                        className={`h-5 rounded text-[10px] font-semibold uppercase transition-colors ${
                          animTab === t
                            ? 'bg-carbon-750 text-[#F1F3F5]'
                            : 'text-[#9AA0AC] hover:text-[#F1F3F5]'
                        }`}
                      >
                        {t}
                      </button>
                    ))}
                  </div>

                  {animTab === 'in' && (
                    <>
                      <div className="grid grid-cols-2 gap-1">
                        {ANIMATION_IN_CATALOG.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onMouseEnter={() => {
                              if (item.id === 'none') {
                                clearHoverPreview();
                                return;
                              }
                              scheduleHoverPreview({
                                kind: 'animation',
                                label: `${item.label} (In)`,
                                target: 'visual',
                                slot: 'in',
                                animation: {
                                  ...(visualClip.animation || {}),
                                  inType: item.id,
                                  inDurMs: visualClip.animation?.inDurMs ?? 450,
                                },
                              }, 45);
                            }}
                            onMouseLeave={clearHoverPreview}
                            onClick={() => {
                              clearHoverPreview();
                              commitHistorySnapshot();
                              updateSelectedAnimation({
                                inType: item.id,
                                inDurMs: visualClip.animation?.inDurMs ?? 450,
                              });
                            }}
                            className={`h-6 px-1.5 rounded text-[10px] font-medium border truncate ${
                              (visualClip.animation?.inType || 'none') === item.id
                                ? 'bg-signal-500 text-[#0C0D0F] border-signal-400 font-bold'
                                : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
                            }`}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                      {visualClip.animation?.inType && visualClip.animation.inType !== 'none' && (
                        <ProSliderRow
                          label="In Speed"
                          value={visualClip.animation.inDurMs ?? 450}
                          min={150}
                          max={1500}
                          step={50}
                          display={`${visualClip.animation.inDurMs ?? 450}ms`}
                          onStart={commitHistorySnapshot}
                          onChange={(inDurMs) => updateSelectedAnimation({ inDurMs })}
                        />
                      )}
                    </>
                  )}

                  {animTab === 'out' && (
                    <>
                      <div className="grid grid-cols-2 gap-1">
                        {ANIMATION_OUT_CATALOG.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onMouseEnter={() => {
                              if (item.id === 'none') {
                                clearHoverPreview();
                                return;
                              }
                              scheduleHoverPreview({
                                kind: 'animation',
                                label: `${item.label} (Out)`,
                                target: 'visual',
                                slot: 'out',
                                animation: {
                                  ...(visualClip.animation || {}),
                                  outType: item.id,
                                  outDurMs: visualClip.animation?.outDurMs ?? 450,
                                },
                              }, 45);
                            }}
                            onMouseLeave={clearHoverPreview}
                            onClick={() => {
                              clearHoverPreview();
                              commitHistorySnapshot();
                              updateSelectedAnimation({
                                outType: item.id,
                                outDurMs: visualClip.animation?.outDurMs ?? 450,
                              });
                            }}
                            className={`h-6 px-1.5 rounded text-[10px] font-medium border truncate ${
                              (visualClip.animation?.outType || 'none') === item.id
                                ? 'bg-signal-500 text-[#0C0D0F] border-signal-400 font-bold'
                                : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
                            }`}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                      {visualClip.animation?.outType && visualClip.animation.outType !== 'none' && (
                        <ProSliderRow
                          label="Out Speed"
                          value={visualClip.animation.outDurMs ?? 450}
                          min={150}
                          max={1500}
                          step={50}
                          display={`${visualClip.animation.outDurMs ?? 450}ms`}
                          onStart={commitHistorySnapshot}
                          onChange={(outDurMs) => updateSelectedAnimation({ outDurMs })}
                        />
                      )}
                    </>
                  )}

                  {animTab === 'combo' && (
                    <>
                      <div className="grid grid-cols-2 gap-1">
                        {ANIMATION_COMBO_CATALOG.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onMouseEnter={() => {
                              if (item.id === 'none') {
                                clearHoverPreview();
                                return;
                              }
                              scheduleHoverPreview({
                                kind: 'animation',
                                label: `${item.label} (Combo)`,
                                target: 'visual',
                                slot: 'combo',
                                animation: {
                                  ...(visualClip.animation || {}),
                                  comboType: item.id,
                                  comboIntensity: visualClip.animation?.comboIntensity ?? 0.65,
                                },
                              }, 45);
                            }}
                            onMouseLeave={clearHoverPreview}
                            onClick={() => {
                              clearHoverPreview();
                              commitHistorySnapshot();
                              updateSelectedAnimation({
                                comboType: item.id,
                                comboIntensity: visualClip.animation?.comboIntensity ?? 0.65,
                              });
                            }}
                            className={`h-6 px-1.5 rounded text-[10px] font-medium border truncate ${
                              (visualClip.animation?.comboType || 'none') === item.id
                                ? 'bg-signal-500 text-[#0C0D0F] border-signal-400 font-bold'
                                : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
                            }`}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                      {visualClip.animation?.comboType && visualClip.animation.comboType !== 'none' && (
                        <ProSliderRow
                          label="Strength"
                          value={visualClip.animation.comboIntensity ?? 0.65}
                          min={0.2}
                          max={1}
                          step={0.05}
                          display={`${Math.round((visualClip.animation.comboIntensity ?? 0.65) * 100)}%`}
                          onStart={commitHistorySnapshot}
                          onChange={(comboIntensity) => updateSelectedAnimation({ comboIntensity })}
                        />
                      )}
                    </>
                  )}
                </Accordion>
                )}
              </>
            )}

            {/* Exact Duration Control (single or batch selected clips) */}
            {(() => {
              const isMediaDuration = clip.kind === 'video' || clip.kind === 'audio';
              const maxMediaSec =
                isMediaDuration && !clip.loop
                  ? Math.max(0.04, (clip.sourceDurationMs - clip.sourceStartMs) / Math.max(0.1, clip.speed) / 1000)
                  : null;
              const effectiveMode: 'trim' | 'retime' = isMediaDuration ? durationMode : 'trim';
              const applyDurationSec = (sec: number) => {
                if (!Number.isFinite(sec) || sec < 0.04) {
                  setDurationInputSec((clip.durationMs / 1000).toFixed(2));
                  return;
                }
                const appliedMs = setSelectedClipsDuration(sec * 1000, durationRipple, effectiveMode);
                if (appliedMs !== null) {
                  setDurationInputSec((appliedMs / 1000).toFixed(2));
                } else {
                  setDurationInputSec((clip.durationMs / 1000).toFixed(2));
                }
              };
              return (
                <Accordion
                  title={isMulti ? `Exact Duration (${selectedClips.length} clips)` : 'Exact Duration'}
                  defaultOpen={clip.kind === 'image' || clip.kind === 'text'}
                  rightSlot={
                    <span className="text-[10px] font-mono text-[#636976] tabular-nums flex items-center gap-1.5">
                      {isMediaDuration && clip.loop ? (
                        <span className="px-1 rounded bg-cyan-500/20 text-cyan-400 text-[8.5px] font-bold">LOOP</span>
                      ) : maxMediaSec !== null && effectiveMode === 'trim' ? (
                        <span className="text-[9px] text-[#636976]" title="Maximum unlooped source duration at current speed">
                          max {maxMediaSec.toFixed(2)}s
                        </span>
                      ) : null}
                      <span>{(clip.durationMs / 1000).toFixed(2)}s</span>
                    </span>
                  }
                >
                  {isMediaDuration && (
                    <div className="grid grid-cols-2 gap-1 bg-carbon-900 p-0.5 rounded border border-[var(--hairline)]">
                      <button
                        type="button"
                        onClick={() => setDurationMode('trim')}
                        className={`h-5 rounded text-[9.5px] font-semibold transition-colors ${
                          durationMode === 'trim'
                            ? 'bg-carbon-750 text-[#F1F3F5]'
                            : 'text-[#9AA0AC] hover:text-[#F1F3F5]'
                        }`}
                        title="Trim or loop clip edges to target duration (keeps playback speed)"
                      >
                        Trim / Loop
                      </button>
                      <button
                        type="button"
                        onClick={() => setDurationMode('retime')}
                        className={`h-5 rounded text-[9.5px] font-semibold transition-colors ${
                          durationMode === 'retime'
                            ? 'bg-carbon-750 text-[#F1F3F5]'
                            : 'text-[#9AA0AC] hover:text-[#F1F3F5]'
                        }`}
                        title="Auto-adjust playback speed (0.25×–8×) so the whole clip fits the exact duration"
                      >
                        Retime Speed
                      </button>
                    </div>
                  )}
                  <div className="flex items-center gap-1.5">
                    <div className="relative flex-1 min-w-0">
                      <Clock className="w-3 h-3 text-[#636976] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="number"
                        min={0.04}
                        max={36000}
                        step={0.05}
                        value={durationInputSec}
                        onChange={(e) => setDurationInputSec(e.target.value)}
                        onBlur={() => {
                          const sec = parseFloat(durationInputSec);
                          if (!Number.isFinite(sec) || sec < 0.04) {
                            setDurationInputSec((clip.durationMs / 1000).toFixed(2));
                          } else if (Math.abs(sec * 1000 - clip.durationMs) >= 15) {
                            applyDurationSec(sec);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            applyDurationSec(parseFloat(durationInputSec));
                          } else if (e.key === 'Escape') {
                            setDurationInputSec((clip.durationMs / 1000).toFixed(2));
                          }
                        }}
                        className="w-full h-7 pl-6 pr-6 rounded bg-carbon-900 border border-[var(--hairline-strong)] text-[11px] font-mono text-[#F1F3F5] outline-none tabular-nums"
                      />
                      <span className="text-[10px] font-mono text-[#636976] absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none">
                        s
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => applyDurationSec(parseFloat(durationInputSec))}
                      className="h-7 px-2.5 rounded bg-signal-500 hover:bg-signal-400 text-[#0C0D0F] text-[10px] font-bold shrink-0"
                    >
                      Apply
                    </button>
                  </div>
                  <div className="grid grid-cols-5 gap-1">
                    {[0.5, 1, 2, 3, 5].map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => applyDurationSec(sec)}
                        className={`h-6 rounded text-[10px] font-mono border ${
                          Math.abs(clip.durationMs / 1000 - sec) < 0.015
                            ? 'bg-signal-500 text-[#0C0D0F] border-signal-400 font-bold'
                            : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
                        }`}
                      >
                        {sec}s
                      </button>
                    ))}
                  </div>
                  {(clip.kind === 'adjustment' || clip.kind === 'image' || clip.kind === 'video') && !isMulti && (
                    <button
                      type="button"
                      onClick={() => fitClipToTimeline(clip.id)}
                      className="w-full h-6 rounded bg-carbon-900 hover:bg-carbon-800 border border-[var(--hairline)] text-[10px] font-medium text-[#D5D9E2] hover:text-[#F1F3F5] transition-colors"
                      title="Extend or trim this clip to match the full visual timeline length"
                    >
                      Fit to Full Timeline
                    </button>
                  )}
                  <label className="flex items-center justify-between cursor-pointer">
                    <span className="text-[10px] text-[#9AA0AC]">Ripple shift following clips</span>
                    <button
                      type="button"
                      onClick={() => setDurationRipple(!durationRipple)}
                      className={`pro-switch ${durationRipple ? 'is-on' : ''}`}
                    >
                      <span className="pro-switch-thumb" />
                    </button>
                  </label>
                  {isMediaDuration && (
                    <label className="flex items-center justify-between cursor-pointer pt-1 border-t border-[var(--hairline)]">
                      <div>
                        <div className="text-[10.5px] font-medium text-[#F1F3F5]">Seamless Loop</div>
                        <div className="text-[9px] text-[#636976]">
                          {clip.kind === 'audio'
                            ? 'Loop short SFX or beats to any length'
                            : 'Extend stickers & overlays to any length'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => updateSelectedClips({ loop: !clip.loop })}
                        className={`pro-switch ${clip.loop ? 'is-on' : ''}`}
                      >
                        <span className="pro-switch-thumb" />
                      </button>
                    </label>
                  )}
                </Accordion>
              );
            })()}

            {/* Universal Fade In / Fade Out for ALL clip types (Images, Stickers, Adjustment Layers, Text, Video & Audio) */}
            <Accordion
              title="Fade In / Fade Out"
              defaultOpen={clip.fadeInMs > 0 || clip.fadeOutMs > 0 || clip.kind === 'adjustment' || clip.kind === 'image'}
              rightSlot={
                clip.fadeInMs > 0 || clip.fadeOutMs > 0 ? (
                  <span className="text-[9.5px] font-mono text-signal-400 tabular-nums">
                    {(clip.fadeInMs / 1000).toFixed(1)}s / {(clip.fadeOutMs / 1000).toFixed(1)}s
                  </span>
                ) : null
              }
            >
              <ProSliderRow
                label="Fade In"
                value={clip.fadeInMs}
                min={0}
                max={2500}
                step={50}
                display={`${clip.fadeInMs}ms`}
                onStart={commitHistorySnapshot}
                onChange={(fadeInMs) => updateSelectedClips({ fadeInMs }, false)}
              />
              <ProSliderRow
                label="Fade Out"
                value={clip.fadeOutMs}
                min={0}
                max={2500}
                step={50}
                display={`${clip.fadeOutMs}ms`}
                onStart={commitHistorySnapshot}
                onChange={(fadeOutMs) => updateSelectedClips({ fadeOutMs }, false)}
              />
            </Accordion>

            {audioClip && (
              <Accordion
                title="Speed & Timing"
                rightSlot={
                  audioClip.speedCurve && audioClip.speedCurve !== 'none' ? (
                    <span className="px-1.5 py-0.5 rounded bg-signal-500/20 text-signal-500 text-[9px] font-mono font-bold">
                      CURVE
                    </span>
                  ) : null
                }
              >
                <div className="grid grid-cols-2 gap-1 bg-carbon-900 p-0.5 rounded border border-[var(--hairline)]">
                  <button
                    type="button"
                    onClick={() => setSpeedTab('normal')}
                    className={`h-5 rounded text-[10px] font-semibold transition-colors ${
                      speedTab === 'normal'
                        ? 'bg-carbon-750 text-[#F1F3F5]'
                        : 'text-[#9AA0AC] hover:text-[#F1F3F5]'
                    }`}
                  >
                    Normal
                  </button>
                  <button
                    type="button"
                    onClick={() => setSpeedTab('curve')}
                    className={`h-5 rounded text-[10px] font-semibold transition-colors ${
                      speedTab === 'curve'
                        ? 'bg-carbon-750 text-[#F1F3F5]'
                        : 'text-[#9AA0AC] hover:text-[#F1F3F5]'
                    }`}
                  >
                    Speed Curve
                  </button>
                </div>

                {speedTab === 'normal' ? (
                  <>
                    <div className="grid grid-cols-5 gap-1">
                      {[0.5, 1, 1.25, 1.5, 2].map((r) => (
                        <button
                          key={r}
                          onClick={() => updateSelectedClips({ speed: r })}
                          className={`h-6 rounded text-[10px] font-mono border ${
                            Math.abs(audioClip.speed - r) < 0.02
                              ? 'bg-signal-500 text-[#0C0D0F] border-signal-400 font-bold'
                              : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)]'
                          }`}
                        >
                          {r}×
                        </button>
                      ))}
                    </div>
                    <ProSliderRow
                      label="Playback Rate"
                      value={audioClip.speed}
                      min={0.25}
                      max={4}
                      step={0.05}
                      display={`${audioClip.speed.toFixed(2)}×`}
                      onStart={commitHistorySnapshot}
                      onChange={(speed) => updateSelectedClips({ speed }, false)}
                    />
                    <label className="flex items-center justify-between cursor-pointer">
                      <span
                        className="text-[10px] text-[#9AA0AC]"
                        title="Automatically retime captions, karaoke word timestamps & keyframes when changing clip speed"
                      >
                        Sync Captions &amp; Lyrics
                      </span>
                      <button
                        type="button"
                        onClick={() => setSyncCaptionsWithSpeed(!syncCaptionsWithSpeed)}
                        className={`pro-switch ${syncCaptionsWithSpeed ? 'is-on' : ''}`}
                      >
                        <span className="pro-switch-thumb" />
                      </button>
                    </label>
                  </>
                ) : (
                  <div className="grid grid-cols-2 gap-1">
                    {SPEED_CURVE_PRESETS.map((sc) => {
                      const active = (audioClip.speedCurve || 'none') === sc.id;
                      const pathD = sc.points
                        .map(([u, v], idx) => {
                          const x = 3 + u * 34;
                          const y = 16 - Math.min(1, Math.max(0, (v - 0.3) / 2.1)) * 13;
                          return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
                        })
                        .join(' ');
                      return (
                        <button
                          key={sc.id}
                          type="button"
                          onClick={() => updateSelectedClips({ speedCurve: sc.id })}
                          title={sc.desc}
                          className={`px-2 py-1.5 rounded border flex items-center gap-1.5 text-left transition-colors ${
                            active
                              ? 'bg-signal-500/20 border-signal-500 text-signal-500 font-semibold'
                              : 'bg-carbon-900 border-[var(--hairline)] text-[#9AA0AC] hover:text-[#F1F3F5]'
                          }`}
                        >
                          <svg viewBox="0 0 40 18" className="w-7 h-3.5 shrink-0" fill="none">
                            <path
                              d={pathD}
                              stroke="currentColor"
                              strokeWidth="1.8"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                          <span className="text-[10px] truncate">{sc.label}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {audioClip.kind === 'video' && (
                  <label className="flex items-center justify-between cursor-pointer">
                    <span
                      className="text-[10px] text-[#9AA0AC]"
                      title="Uses FFmpeg optical-flow frame interpolation on export when slowing video below 1× or ramping speed"
                    >
                      Smooth Slow-Mo (Optical Flow)
                    </span>
                    <button
                      type="button"
                      onClick={() => updateSelectedClips({ smoothSlowMo: !audioClip.smoothSlowMo })}
                      className={`pro-switch ${audioClip.smoothSlowMo ? 'is-on' : ''}`}
                    >
                      <span className="pro-switch-thumb" />
                    </button>
                  </label>
                )}
              </Accordion>
            )}

            {/* AI Upscale & Remaster (Built-in Studio Sharp + Optional NVIDIA NGX Pack) */}
            {visualClip && visualClip.kind === 'video' && (
              <Accordion
                title="AI Upscale & Remaster"
                defaultOpen={Boolean(visualClip.aiEnhancedTag)}
                forceOpenSignal={openUpscaleSignal}
                containerRef={aiUpscaleSectionRef}
                rightSlot={
                  visualClip.aiEnhancedTag ? (
                    <span className="px-1.5 py-0.5 rounded bg-signal-500/20 text-signal-500 text-[9px] font-mono font-bold">
                      {visualClip.aiEnhancedTag}
                    </span>
                  ) : ngxCaps?.available ? (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 text-[9px] font-mono font-semibold">
                      RTX NGX
                    </span>
                  ) : null
                }
              >
                {!window.shutdacut ? (
                  <p className="text-[10px] text-[#636976] leading-relaxed">
                    Video upscaling runs inside the ShutDaCut Windows desktop app.
                  </p>
                ) : (
                  <>
                    <div className="grid grid-cols-[74px_minmax(0,1fr)] items-center gap-2 min-w-0">
                      <span className="text-[11px] text-[#9AA0AC] truncate">Engine</span>
                      <select
                        disabled={upscaling}
                        value={aiTask}
                        onChange={(e) => setAiTask(e.target.value as AiUpscaleTask)}
                        className="w-full min-w-0 h-7 px-2 rounded bg-carbon-900 border border-[var(--hairline-strong)] text-[11px] text-[#F1F3F5] outline-none truncate"
                      >
                        {ngxCaps?.vsrAvailable && <option value="ngx_vsr">RTX VSR Upscale</option>}
                        {ngxCaps?.nrAvailable && <option value="nr">DLSS 5 Remaster</option>}
                        {ngxCaps?.nrAvailable && ngxCaps?.vsrAvailable && (
                          <option value="combined_nr_vsr">DLSS 5 + RTX VSR</option>
                        )}
                        {ngxCaps?.dlssgAvailable && <option value="dlssg">DLSS Frame Gen</option>}
                        {ngxCaps?.vsrAvailable && ngxCaps?.dlssgAvailable && (
                          <option value="combined_vsr_fps">VSR + Frame Gen</option>
                        )}
                        <option value="studio_sharp">Studio Sharp (FFmpeg)</option>
                      </select>
                    </div>

                    {(() => {
                      const curAsset = currentMedia;
                      const origAsset = originalMedia;
                      const effAsset = aiSource;
                      if (!curAsset) return null;
                      return (
                        <div className="px-2 py-1.5 rounded bg-carbon-900/80 border border-[var(--hairline)] space-y-1">
                          <div className="flex items-center justify-between text-[10px]">
                            <span className="text-[#9AA0AC]">Input Source</span>
                            <span className="font-mono text-[#F1F3F5] tabular-nums">
                              {effAsset ? `${effAsset.width}×${effAsset.height} · ${Number(effAsset.fps?.toFixed(3)) || '?'} fps` : '—'}
                              {useOriginalForAi && origAsset ? ' (Orig)' : ''}
                            </span>
                          </div>
                          {origAsset && (
                            <label className="flex items-center justify-between gap-2 cursor-pointer">
                              <span
                                className="text-[10px] text-[#9AA0AC] truncate"
                                title="Run from original un-upscaled clip at full GPU speed instead of re-processing a 4K/5K clip"
                              >
                                Use Original (Fast GPU)
                              </span>
                              <button
                                type="button"
                                disabled={upscaling}
                                onClick={() => setUseOriginalForAi(!useOriginalForAi)}
                                className={`pro-switch shrink-0 ${useOriginalForAi ? 'is-on' : ''}`}
                              >
                                <span className="pro-switch-thumb" />
                              </button>
                            </label>
                          )}
                        </div>
                      );
                    })()}

                    <div className="grid grid-cols-[74px_minmax(0,1fr)] items-center gap-2 min-w-0">
                      <span className="text-[11px] text-[#9AA0AC] truncate">Placement</span>
                      <div className="grid grid-cols-2 gap-1">
                        <button
                          type="button"
                          disabled={upscaling}
                          onClick={() => setAiPlacement('compare_track')}
                          className={`h-6 rounded text-[10px] font-medium border ${
                            aiPlacement === 'compare_track'
                              ? 'bg-signal-500 text-[#0C0D0F] border-signal-400 font-bold'
                              : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)]'
                          }`}
                          title="Keep original on V1 & add upscaled clip on V2 above it for comparison"
                        >
                          Compare Track
                        </button>
                        <button
                          type="button"
                          disabled={upscaling}
                          onClick={() => setAiPlacement('replace')}
                          className={`h-6 rounded text-[10px] font-medium border ${
                            aiPlacement === 'replace'
                              ? 'bg-signal-500 text-[#0C0D0F] border-signal-400 font-bold'
                              : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)]'
                          }`}
                          title="Replace clip in-place (with 1-click Revert & Compare Wipe)"
                        >
                          Replace Clip
                        </button>
                      </div>
                    </div>

                    {(aiTask === 'studio_sharp' ||
                      aiTask === 'ngx_vsr' ||
                      aiTask === 'combined_vsr_fps' ||
                      aiTask === 'combined_nr_vsr') && (
                      <>
                        <div className="grid grid-cols-5 gap-1">
                          {[1, 1.5, 2, 3, 4].map((sc) => (
                            <button
                              key={sc}
                              disabled={upscaling}
                              onClick={() => setVsrScale(sc)}
                              className={`h-6 rounded text-[10px] font-mono border ${
                                vsrScale === sc
                                  ? 'bg-signal-500 text-[#0C0D0F] border-signal-400 font-bold'
                                  : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)]'
                              }`}
                              title={sc === 1 ? '1× Clean / De-Artifact' : `${sc}× Super Resolution`}
                            >
                              {sc}×
                            </button>
                          ))}
                        </div>
                        <ProSliderRow
                          label={aiTask === 'studio_sharp' ? 'Detail' : 'VSR Quality'}
                          value={vsrQuality}
                          min={1}
                          max={4}
                          step={1}
                          display={vsrQuality === 4 ? 'Ultra' : `Lvl ${vsrQuality}`}
                          onChange={setVsrQuality}
                        />
                        {aiTask !== 'studio_sharp' && (
                          <label className="flex items-center justify-between cursor-pointer">
                            <div>
                              <div className="text-[11px] font-medium text-[#F1F3F5]">RTX TrueHDR (10-bit)</div>
                              <div className="text-[10px] text-[#636976]">SDR → HDR10 H.265 MKV</div>
                            </div>
                            <button
                              type="button"
                              disabled={upscaling}
                              onClick={() => setVsrHdr(!vsrHdr)}
                              className={`pro-switch ${vsrHdr ? 'is-on' : ''}`}
                            >
                              <span className="pro-switch-thumb" />
                            </button>
                          </label>
                        )}
                      </>
                    )}

                    {(aiTask === 'dlssg' || aiTask === 'combined_vsr_fps') && (
                      <div className="grid grid-cols-[74px_minmax(0,1fr)] items-center gap-2 min-w-0">
                        <span className="text-[11px] text-[#9AA0AC] truncate">Target FPS</span>
                        <div className="grid grid-cols-5 gap-1">
                          {[60, 90, 120, 144, 240].map((f) => (
                            <button
                              key={f}
                              disabled={upscaling || f <= (aiSource?.fps ?? 0)}
                              title={f <= (aiSource?.fps ?? 0) ? 'Choose a rate above the source frame rate' : undefined}
                              onClick={() => setTargetFps(f)}
                              className={`h-6 disabled:opacity-50 rounded text-[9px] font-mono border ${
                                targetFps === f
                                  ? 'bg-signal-500 text-[#0C0D0F] border-signal-400 font-bold'
                                  : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)]'
                              }`}
                            >
                              {f}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {(frameGen?.problem || frameGen?.warning || frameGen?.repeats) && (
                      <p role="status" className="text-[11px] text-amber-300 leading-snug">
                        {frameGen.problem || frameGen.warning}
                        {frameGen.repeats && ' Above 8×, some frames may repeat.'}
                      </p>
                    )}

                    {(aiTask === 'nr' || aiTask === 'combined_nr_vsr') && (
                      <>
                        <div className="grid grid-cols-[74px_minmax(0,1fr)] items-center gap-2 min-w-0">
                          <span className="text-[11px] text-[#9AA0AC] truncate">Remaster</span>
                          <div className="grid grid-cols-2 gap-1">
                            {(['Natural', 'Cinematic'] as const).map((st) => (
                              <button
                                key={st}
                                disabled={upscaling}
                                onClick={() => setNrStyle(st)}
                                className={`h-6 rounded text-[10px] font-medium border ${
                                  nrStyle === st
                                    ? 'bg-signal-500 text-[#0C0D0F] border-signal-400 font-bold'
                                    : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)]'
                                }`}
                              >
                                {st}
                              </button>
                            ))}
                          </div>
                        </div>
                        <ProSliderRow
                          label="Intensity"
                          value={nrIntensity}
                          min={0.2}
                          max={1}
                          step={0.05}
                          display={`${Math.round(nrIntensity * 100)}%`}
                          onChange={setNrIntensity}
                        />
                      </>
                    )}

                    {upscaleProgress && (upscaling || upscaleProgress.stage === 'error') && (
                      <div className="p-2 rounded bg-carbon-900 border border-[var(--hairline)] space-y-1">
                        <div className="flex items-center justify-between text-[10px]">
                          <span className="truncate text-[#F1F3F5]">{upscaleProgress.message}</span>
                          <span className="font-mono text-signal-500 tabular-nums shrink-0">
                            {upscaleProgress.percent}%
                          </span>
                        </div>
                        <div className="h-1 rounded bg-carbon-700 overflow-hidden">
                          <div
                            className={`h-full transition-all ${
                              upscaleProgress.stage === 'error' ? 'bg-rose-500' : 'bg-signal-500'
                            }`}
                            style={{ width: `${upscaleProgress.percent}%` }}
                          />
                        </div>
                        {upscaleProgress.error && (
                          <p className="text-[9px] font-mono text-rose-400 break-all">{upscaleProgress.error}</p>
                        )}
                      </div>
                    )}

                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={async () => {
                          if (!window.shutdacut) return;
                          if (upscaling) {
                            await window.shutdacut.cancelAiUpscale();
                            setUpscaling(false);
                            return;
                          }
                          const srcAsset = aiSource;
                          if (!srcAsset) return;
                          setUpscaling(true);
                          setUpscaleProgress({
                            stage: 'preparing',
                            percent: 3,
                            message: 'Initializing NVIDIA NGX…',
                          });
                          const res = await window.shutdacut.runAiUpscale({
                            filePath: srcAsset.filePath,
                            task: aiTask,
                            vsrScale,
                            vsrQuality,
                            vsrHdr: aiTask === 'ngx_vsr' ? vsrHdr : false,
                            targetFps,
                            nrStyle,
                            nrIntensity,
                          }, currentProjectRef());
                          setUpscaling(false);
                          if (res.ok && res.asset) {
                            const tag = res.tag || 'AI Enhanced';
                            setLastUpscaled({ asset: res.asset, tag });
                            if (aiPlacement === 'compare_track') {
                              placeEnhancedClipOnCompareTrack(visualClip.id, res.asset, tag);
                            } else {
                              swapClipAsset(visualClip.id, res.asset, tag);
                            }
                          } else if (res.error && res.error !== 'Upscale cancelled') {
                            pushToast(`AI Enhance failed: ${res.error}`, 'error');
                          }
                        }}
                        disabled={!upscaling && Boolean(frameGen?.problem)}
                        className={`flex-1 disabled:opacity-50 h-7 rounded text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors ${
                          upscaling
                            ? 'bg-rose-600 hover:bg-rose-500 text-white'
                            : 'bg-signal-500 hover:bg-signal-400 text-[#0C0D0F]'
                        }`}
                      >
                        {upscaling ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {upscaling
                            ? 'Cancel Job'
                            : aiTask === 'studio_sharp'
                              ? 'Upscale Clip (Studio Sharp)'
                              : 'Enhance Clip on GPU'}
                        </span>
                      </button>

                      {visualClip.originalAssetId && !upscaling && (
                        <button
                          onClick={() => revertClipToOriginalAsset(visualClip.id)}
                          className="h-7 px-2 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[10px] text-[#9AA0AC] hover:text-[#F1F3F5]"
                          title="Revert clip back to original un-upscaled source"
                        >
                          Revert
                        </button>
                      )}
                    </div>

                    {/* Optional Separate NVIDIA RTX NGX Engine Pack Installer */}
                    {!ngxCaps?.available && (
                      <div className="mt-1 p-2.5 rounded bg-carbon-900 border border-[var(--hairline-strong)] space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-signal-500">
                            <Package className="w-3.5 h-3.5" />
                            <span>NVIDIA RTX NGX Pack</span>
                          </div>
                          <span className="text-[9px] font-mono text-[#636976]">Optional Add-on</span>
                        </div>
                        <p className="text-[10px] text-[#9AA0AC] leading-relaxed">
                          Unlock <strong>RTX VSR 4K</strong>, <strong>DLSS Frame Gen (60–240fps)</strong> &amp;{' '}
                          <strong>DLSS 5 Neural Remaster</strong>. Installs once into AppData and survives updates.
                        </p>

                        {ngxInstallProgress && (installingNgx || ngxInstallProgress.stage === 'error') && (
                          <div className="space-y-1">
                            <div className="flex items-center justify-between text-[10px]">
                              <span className="truncate text-[#F1F3F5]">{ngxInstallProgress.message}</span>
                              <span className="font-mono text-signal-500 tabular-nums shrink-0">
                                {ngxInstallProgress.percent}%
                              </span>
                            </div>
                            <div className="h-1 rounded bg-carbon-700 overflow-hidden">
                              <div
                                className={`h-full transition-all ${
                                  ngxInstallProgress.stage === 'error' ? 'bg-rose-500' : 'bg-signal-500'
                                }`}
                                style={{ width: `${ngxInstallProgress.percent}%` }}
                              />
                            </div>
                            {ngxInstallProgress.error && (
                              <p className="text-[9px] font-mono text-rose-400 break-words">
                                {ngxInstallProgress.error}
                              </p>
                            )}
                          </div>
                        )}

                        <button
                          type="button"
                          onClick={async () => {
                            if (!window.shutdacut) return;
                            if (installingNgx) {
                              await window.shutdacut.cancelNgxDownload();
                              setInstallingNgx(false);
                              return;
                            }
                            setInstallingNgx(true);
                            setNgxInstallProgress({
                              stage: 'downloading',
                              percent: 1,
                              message: 'Starting RTX NGX Pack download…',
                            });
                            const res = await window.shutdacut.downloadNgxEngine();
                            setInstallingNgx(false);
                            if (res.ok && res.capabilities) {
                              setNgxCaps(res.capabilities);
                              if (res.capabilities.vsrAvailable) setAiTask('ngx_vsr');
                              pushToast('NVIDIA RTX NGX engine installed & ready!', 'success');
                            } else if (res.error && res.error !== 'Download cancelled') {
                              pushToast(`NGX install failed: ${res.error}`, 'error');
                            }
                          }}
                          className={`w-full h-7 rounded text-[10px] font-bold flex items-center justify-center gap-1.5 transition-colors ${
                            installingNgx
                              ? 'bg-rose-600 hover:bg-rose-500 text-white'
                              : 'bg-carbon-800 hover:bg-carbon-750 border border-signal-500/60 text-[#F1F3F5]'
                          }`}
                        >
                          {installingNgx ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Download className="w-3.5 h-3.5 text-signal-500" />
                          )}
                          <span>
                            {installingNgx ? 'Cancel Download' : 'Download & Install RTX NGX Pack'}
                          </span>
                        </button>

                        <div className="grid grid-cols-2 gap-1">
                          <button
                            type="button"
                            disabled={installingNgx}
                            onClick={async () => {
                              if (!window.shutdacut) return;
                              setInstallingNgx(true);
                              const res = await window.shutdacut.importNgxEngineZip();
                              setInstallingNgx(false);
                              if (res.ok && res.capabilities) {
                                setNgxCaps(res.capabilities);
                                if (res.capabilities.vsrAvailable) setAiTask('ngx_vsr');
                                pushToast('RTX NGX engine imported from zip!', 'success');
                              } else if (res.error && res.error !== 'Cancelled') {
                                pushToast(res.error, 'error');
                              }
                            }}
                            className="h-6 rounded bg-carbon-850 hover:bg-carbon-750 border border-[var(--hairline)] text-[10px] text-[#9AA0AC] hover:text-[#F1F3F5] flex items-center justify-center gap-1 disabled:opacity-40"
                            title="Install from a manually downloaded ShutDaCut-NGX-Engine.zip"
                          >
                            <Package className="w-3 h-3" />
                            <span>Import .zip</span>
                          </button>
                          <button
                            type="button"
                            disabled={installingNgx}
                            onClick={async () => {
                              if (!window.shutdacut) return;
                              const res = await window.shutdacut.locateNgxEngineFolder();
                              if (res.ok && res.capabilities) {
                                setNgxCaps(res.capabilities);
                                if (res.capabilities.vsrAvailable) setAiTask('ngx_vsr');
                                pushToast('Linked existing NVIDIA NGX folder!', 'success');
                              } else if (res.error && res.error !== 'Cancelled') {
                                pushToast(res.error, 'error');
                              }
                            }}
                            className="h-6 rounded bg-carbon-850 hover:bg-carbon-750 border border-[var(--hairline)] text-[10px] text-[#9AA0AC] hover:text-[#F1F3F5] flex items-center justify-center gap-1 disabled:opacity-40"
                            title="Point to an existing engine/ngx folder on your drive"
                          >
                            <FolderOpen className="w-3 h-3" />
                            <span>Locate Folder</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Post-Upscale Quick Comparison & Timeline Controls */}
                    {(visualClip.aiEnhancedTag || lastUpscaled) && !upscaling && (
                      <div className="grid grid-cols-3 gap-1 pt-0.5">
                        <button
                          type="button"
                          onClick={() => setBeforeAfterEnabled(!beforeAfterEnabled)}
                          className={`h-6 px-1.5 rounded border text-[10px] font-medium flex items-center justify-center gap-1 transition-colors ${
                            beforeAfterEnabled
                              ? 'bg-signal-500 text-[#0C0D0F] border-signal-400 font-bold'
                              : 'bg-carbon-900 border-[var(--hairline-strong)] text-[#9AA0AC] hover:text-[#F1F3F5]'
                          }`}
                          title="Toggle Original vs AI Before/After split wipe on monitor"
                        >
                          <Columns2 className="w-3 h-3" />
                          <span>Compare</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            const enhancedAsset =
                              lastUpscaled?.asset ||
                              (visualClip.assetId ? assets.find((a) => a.id === visualClip.assetId) : null);
                            if (!enhancedAsset) return;
                            placeEnhancedClipOnCompareTrack(
                              visualClip.id,
                              enhancedAsset,
                              lastUpscaled?.tag || visualClip.aiEnhancedTag || 'AI Enhanced'
                            );
                          }}
                          className="h-6 px-1.5 rounded bg-carbon-900 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[10px] font-medium text-[#F1F3F5] flex items-center justify-center gap-1"
                          title="Add upscaled clip onto a Compare track (V2) above this clip"
                        >
                          <Layers className="w-3 h-3 text-signal-500" />
                          <span>+ Track</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            const fp =
                              lastUpscaled?.asset.filePath ||
                              assets.find((a) => a.id === visualClip.assetId)?.filePath;
                            if (fp) window.shutdacut?.revealInFolder(fp);
                          }}
                          className="h-6 px-1.5 rounded bg-carbon-900 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[10px] font-medium text-[#9AA0AC] hover:text-[#F1F3F5] flex items-center justify-center gap-1"
                          title="Open upscaled file in Explorer"
                        >
                          <FolderOpen className="w-3 h-3" />
                          <span>File</span>
                        </button>
                      </div>
                    )}
                  </>
                )}
              </Accordion>
            )}
          </>
        )}

        {/* 1:1 COLOR & GRADIENTS TAB (supports multi-clip batch grading!) */}
        {inspectorTab === 'color' && (
          visualClip ? (
            <>
              <Accordion title="Scopes & 3-Way Color Wheels" defaultOpen={true}>
                <ColorScopesPanel
                  color={visualClip.color}
                  onStart={commitHistorySnapshot}
                  onChange={(patch) => updateSelectedColor({ ...patch, enabled: true })}
                />
              </Accordion>

              <Accordion
                title="My Saved Looks"
                defaultOpen={savedLooks.length > 0}
                rightSlot={
                  <button
                    type="button"
                    onClick={() => {
                      const label =
                        visualClip.color.lutName ||
                        (visualClip.color.look !== 'none' ? `Look · ${visualClip.color.look}` : `My Look #${savedLooks.length + 1}`);
                      saveCustomLookPreset(label, visualClip.color, visualClip.videoFx);
                      pushToast(`Saved "${label}" to My Looks`, 'success');
                    }}
                    className="px-1.5 py-0.5 rounded bg-signal-500/20 hover:bg-signal-500/30 text-signal-400 text-[9.5px] font-bold flex items-center gap-0.5"
                    title="Save current Color Grade + LUT + Video FX as a reusable 1-click preset"
                  >
                    <Star className="w-2.5 h-2.5 fill-signal-400" /> Save Look
                  </button>
                }
              >
                {savedLooks.length === 0 ? (
                  <p className="text-[10px] text-[#636976]">
                    Grade a clip and click <strong>Save Look</strong> to reuse your Color + LUT + Video FX stack in 1 click.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1">
                    {savedLooks.map((lk) => (
                      <div
                        key={lk.id}
                        className="group flex items-center rounded bg-carbon-900 border border-[var(--hairline-strong)] overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            commitHistorySnapshot();
                            updateSelectedColor({
                              ...DEFAULT_COLOR,
                              lutPath: undefined,
                              lutName: undefined,
                              ...lk.color,
                              enabled: true,
                            });
                            const resetFx: ClipVideoFx = {
                              blurBg: false,
                              blurBgStrength: 0.65,
                              denoise: false,
                              deflicker: false,
                              dreamGlow: 0,
                              filmGrain: 0,
                              rgbSplit: 0,
                              vhsRetro: 0,
                              cinemaBars: 0,
                              lightLeak: 0,
                              halation: 0,
                              prismEdge: 0,
                              anamorphicFlare: 0,
                              tiltShift: 0,
                              oldFilm: 0,
                              mosaic: 0,
                              impactShake: 0,
                              whipBlur: 0,
                            };
                            updateSelectedVideoFx(lk.videoFx ? { ...resetFx, ...lk.videoFx } : resetFx);
                            pushToast(`Applied "${lk.name}"`, 'success');
                          }}
                          className="h-6 px-2 text-[10px] font-medium text-[#F1F3F5] hover:text-signal-400 truncate max-w-[150px]"
                        >
                          {lk.name}
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteCustomLookPreset(lk.id)}
                          className="h-6 px-1 text-[#636976] hover:text-rose-400 text-[10px]"
                          title="Delete saved look"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </Accordion>

              <Accordion
                title={selectedVisualCount > 1 ? `Creative Look (${selectedVisualCount} clips)` : 'Creative Look'}
                rightSlot={
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        commitHistorySnapshot();
                        updateSelectedColor({
                          ...DEFAULT_COLOR,
                          lutPath: undefined,
                          lutName: undefined,
                        });
                      }}
                      className="text-[10px] text-[#636976] hover:text-signal-500"
                      title="Reset all color controls & 3D LUT"
                    >
                      <RotateCcw className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => updateSelectedColor({ enabled: !visualClip.color.enabled })}
                      className={`pro-switch ${visualClip.color.enabled ? 'is-on' : ''}`}
                      title="Enable / bypass color grade"
                    >
                      <span className="pro-switch-thumb" />
                    </button>
                  </div>
                }
              >
                <div className="grid grid-cols-[74px_minmax(0,1fr)] items-center gap-2 min-w-0">
                  <span className="text-[11px] text-[#9AA0AC] truncate">Look</span>
                  <select
                    value={visualClip.color.look}
                    onChange={(e) => {
                      commitHistorySnapshot();
                      updateSelectedColor({ look: e.target.value as ColorLookId, enabled: true });
                    }}
                    className="w-full min-w-0 h-7 px-2 rounded bg-carbon-900 border border-[var(--hairline-strong)] text-[11px] text-[#F1F3F5] outline-none truncate"
                  >
                    {LOOK_OPTIONS.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>

                <ProSliderRow
                  label="Intensity"
                  value={visualClip.color.intensity}
                  min={0}
                  max={1}
                  step={0.02}
                  display={`${Math.round(visualClip.color.intensity * 100)}%`}
                  onStart={commitHistorySnapshot}
                  onChange={(intensity) => updateSelectedColor({ intensity, enabled: true })}
                />

                {/* Universal 3D .CUBE LUT loader */}
                <div className="pt-1 border-t border-[var(--hairline)] space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-medium text-[#9AA0AC]">3D LUT (.CUBE)</span>
                    {visualClip.color.lutPath && (
                      <button
                        type="button"
                        onClick={() => applyCubeLutToSelected(null)}
                        className="text-[9px] font-mono text-rose-400 hover:text-rose-300"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!window.shutdacut) return;
                      const picked = await window.shutdacut.pickCubeLutFile();
                      if (picked) {
                        applyCubeLutToSelected(picked.filePath, picked.name);
                      }
                    }}
                    className="w-full h-7 px-2 rounded bg-carbon-900 hover:bg-carbon-800 border border-[var(--hairline-strong)] text-[10px] font-medium text-[#F1F3F5] flex items-center justify-between gap-1.5 transition-colors"
                  >
                    <span className="truncate">
                      {visualClip.color.lutName
                        ? `LUT: ${visualClip.color.lutName}`
                        : 'Load .CUBE 3D LUT…'}
                    </span>
                    <FolderOpen className="w-3 h-3 text-signal-500 shrink-0" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    const monitor = document.getElementById('shutdacut-monitor-canvas') as HTMLCanvasElement | null;
                    const stats = monitor ? analyzeCanvasExposure(monitor) : null;
                    if (!stats) {
                      pushToast('Position playhead over clip to measure live exposure', 'error');
                      return;
                    }
                    const st = useEditorStore.getState();
                    const clipTrackIdx = st.tracks.findIndex((t) => t.id === visualClip.trackId);
                    const underMasterLut =
                      visualClip.kind !== 'adjustment' &&
                      st.clips.some((adj) => {
                        if (adj.kind !== 'adjustment' || adj.disabled) return false;
                        const adjIdx = st.tracks.findIndex((t) => t.id === adj.trackId);
                        if (adjIdx < 0 || (clipTrackIdx >= 0 && adjIdx >= clipTrackIdx)) return false;
                        const overlaps =
                          visualClip.timelineStartMs < adj.timelineStartMs + adj.durationMs &&
                          visualClip.timelineStartMs + visualClip.durationMs > adj.timelineStartMs;
                        return (
                          overlaps &&
                          adj.color?.enabled &&
                          Boolean(adj.color.lutPath || (adj.color.look && adj.color.look !== 'none'))
                        );
                      });
                    const patch = computeAutoBalancePatch(stats, underMasterLut, visualClip.color);
                    commitHistorySnapshot();
                    updateSelectedColor(patch);
                    pushToast(
                      `Auto-balanced (Mean ${Math.round(stats.meanLuma)}, P95 ${stats.p95}${underMasterLut ? ', LUT-safe' : ''})`,
                      'success'
                    );
                  }}
                  className="w-full h-7 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/50 text-[10.5px] font-semibold text-emerald-300 flex items-center justify-center gap-1.5 transition-colors"
                  title="Measure live Cinema Monitor exposure & normalize highlights/shadows safely (protects against Master LUT contrast stacking)"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Auto-Balance Exposure</span>
                </button>
                <button
                  type="button"
                  onClick={() => addAdjustmentLayer()}
                  className="w-full h-7 rounded bg-violet-500/15 hover:bg-violet-500/25 border border-violet-400/50 text-[10.5px] font-semibold text-violet-300 flex items-center justify-center gap-1.5 transition-colors"
                  title="Add an Adjustment Layer above your cuts to grade multiple clips at once"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>+ Add Adjustment Layer</span>
                </button>
                <button
                  onClick={() => setBeforeAfterEnabled(!beforeAfterEnabled)}
                  className={`w-full h-7 rounded border text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors ${
                    beforeAfterEnabled
                      ? 'bg-signal-500/18 border-signal-500/50 text-signal-500'
                      : 'bg-carbon-900 border-[var(--hairline-strong)] text-[#9AA0AC] hover:text-[#F1F3F5]'
                  }`}
                >
                  <Columns2 className="w-3.5 h-3.5" />
                  <span>{beforeAfterEnabled ? 'Hide Before / After Wipe' : 'Compare Before / After'}</span>
                </button>
              </Accordion>

              {/* AI Color Palette — 100% Local Color Match from Reference Still */}
              <Accordion title="AI Color Palette (Match)" defaultOpen={false}>
                <p className="text-[10px] text-[#9AA0AC] leading-relaxed">
                  Pick any movie still or reference image to auto-match exposure, contrast, warmth &amp; saturation locally (1:1 export parity).
                </p>
                <input
                  ref={colorMatchInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file || !visualClip) return;
                    const refStats = await analyzeImageFileColorStats(file);
                    if (!refStats) {
                      pushToast('Could not analyze reference image', 'error');
                      return;
                    }
                    // Analyze current clip's thumbnail (or fallback neutral baseline)
                    const clipAsset = visualClip.assetId
                      ? assets.find((a) => a.id === visualClip.assetId)
                      : null;
                    let clipStats = null;
                    const thumbSrc = clipAsset?.thumbnailDataUrl || (clipAsset?.kind === 'image' ? clipAsset.mediaUrl : null);
                    if (thumbSrc) {
                      try {
                        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
                          const el = new Image();
                          el.crossOrigin = 'anonymous';
                          el.onload = () => resolve(el);
                          el.onerror = () => reject(new Error('thumb load failed'));
                          el.src = thumbSrc;
                        });
                        clipStats = analyzeDrawableColorStats(img);
                      } catch {
                        clipStats = null;
                      }
                    }
                    const baseStats = clipStats || {
                      meanLuma: 0.45,
                      stdLuma: 0.2,
                      meanSat: 0.3,
                      warmBias: 0,
                      tintBias: 0,
                      swatches: [],
                    };
                    const patch = computeColorMatchPatch(baseStats, refStats, colorMatchStrength);
                    commitHistorySnapshot();
                    updateSelectedColor(patch);
                    setMatchedSwatches(refStats.swatches);
                    pushToast(`Matched palette from ${file.name}`, 'success');
                  }}
                />
                <ProSliderRow
                  label="Strength"
                  value={colorMatchStrength}
                  min={0.15}
                  max={1}
                  step={0.05}
                  display={`${Math.round(colorMatchStrength * 100)}%`}
                  onChange={setColorMatchStrength}
                />
                <button
                  type="button"
                  onClick={() => colorMatchInputRef.current?.click()}
                  className="w-full h-7 rounded bg-carbon-800 hover:bg-carbon-750 border border-signal-500/60 text-[11px] font-semibold text-[#F1F3F5] flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Palette className="w-3.5 h-3.5 text-signal-500" />
                  <span>Match Reference Image</span>
                </button>
                {matchedSwatches.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[9px] font-mono uppercase text-[#636976]">Extracted Palette</div>
                    <div className="grid grid-cols-5 gap-1">
                      {matchedSwatches.map((hex, i) => (
                        <div
                          key={`${hex}-${i}`}
                          className="h-5 rounded border border-black/25"
                          style={{ backgroundColor: hex }}
                          title={hex}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </Accordion>

              <Accordion title="Basic Correction">
                <ProSliderRow
                  label="Exposure"
                  value={visualClip.color.brightness}
                  min={-0.4}
                  max={0.4}
                  step={0.02}
                  display={`${visualClip.color.brightness >= 0 ? '+' : ''}${Math.round(visualClip.color.brightness * 100)}`}
                  onStart={commitHistorySnapshot}
                  onChange={(brightness) => updateSelectedColor({ brightness, enabled: true })}
                />
                <ProSliderRow
                  label="Contrast"
                  value={visualClip.color.contrast}
                  min={-0.4}
                  max={0.5}
                  step={0.02}
                  display={`${visualClip.color.contrast >= 0 ? '+' : ''}${Math.round(visualClip.color.contrast * 100)}`}
                  onStart={commitHistorySnapshot}
                  onChange={(contrast) => updateSelectedColor({ contrast, enabled: true })}
                />
                <ProSliderRow
                  label="Temperature"
                  value={visualClip.color.temperature}
                  min={-1}
                  max={1}
                  step={0.04}
                  display={`${visualClip.color.temperature >= 0 ? '+' : ''}${Math.round(visualClip.color.temperature * 100)}`}
                  onStart={commitHistorySnapshot}
                  onChange={(temperature) => updateSelectedColor({ temperature, enabled: true })}
                />
                <ProSliderRow
                  label="Tint"
                  value={visualClip.color.tint || 0}
                  min={-1}
                  max={1}
                  step={0.04}
                  display={`${(visualClip.color.tint || 0) >= 0 ? '+' : ''}${Math.round((visualClip.color.tint || 0) * 100)}`}
                  onStart={commitHistorySnapshot}
                  onChange={(tint) => updateSelectedColor({ tint, enabled: true })}
                />
                <ProSliderRow
                  label="Saturation"
                  value={visualClip.color.saturation}
                  min={-1}
                  max={1}
                  step={0.04}
                  display={`${visualClip.color.saturation >= 0 ? '+' : ''}${Math.round(visualClip.color.saturation * 100)}`}
                  onStart={commitHistorySnapshot}
                  onChange={(saturation) => updateSelectedColor({ saturation, enabled: true })}
                />
                <ProSliderRow
                  label="Color Density"
                  value={visualClip.color.colorDensity ?? 0}
                  min={-0.5}
                  max={1}
                  step={0.02}
                  display={`${(visualClip.color.colorDensity ?? 0) >= 0 ? '+' : ''}${Math.round((visualClip.color.colorDensity ?? 0) * 100)}`}
                  onStart={commitHistorySnapshot}
                  onChange={(colorDensity) => updateSelectedColor({ colorDensity, enabled: true })}
                />
              </Accordion>

              <Accordion title="Gradients & Vignette">
                <div className="grid grid-cols-[74px_minmax(0,1fr)] items-center gap-2 min-w-0">
                  <span className="text-[11px] text-[#9AA0AC] truncate">Gradient</span>
                  <select
                    value={visualClip.color.gradientOverlay || 'none'}
                    onChange={(e) => {
                      commitHistorySnapshot();
                      updateSelectedColor({
                        gradientOverlay: e.target.value as GradientOverlayId,
                        enabled: true,
                      });
                    }}
                    className="w-full min-w-0 h-7 px-2 rounded bg-carbon-900 border border-[var(--hairline-strong)] text-[11px] text-[#F1F3F5] outline-none truncate"
                  >
                    {GRADIENT_OPTIONS.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.label}
                      </option>
                    ))}
                  </select>
                </div>
                {visualClip.color.gradientOverlay && visualClip.color.gradientOverlay !== 'none' && (
                  <ProSliderRow
                    label="Grad Opacity"
                    value={visualClip.color.gradientOpacity ?? 0.35}
                    min={0.05}
                    max={0.9}
                    step={0.02}
                    display={`${Math.round((visualClip.color.gradientOpacity ?? 0.35) * 100)}%`}
                    onStart={commitHistorySnapshot}
                    onChange={(gradientOpacity) =>
                      updateSelectedColor({ gradientOpacity, enabled: true })
                    }
                  />
                )}
                <ProSliderRow
                  label="Vignette"
                  value={visualClip.color.vignette}
                  min={0}
                  max={1}
                  step={0.04}
                  display={`${Math.round(visualClip.color.vignette * 100)}%`}
                  onStart={commitHistorySnapshot}
                  onChange={(vignette) => updateSelectedColor({ vignette, enabled: true })}
                />
              </Accordion>
            </>
          ) : (
            <div className="p-4 text-center text-[11px] text-[#9AA0AC]">
              Select one or more video/image clips on the timeline to grade color &amp; gradients.
            </div>
          )
        )}

        {/* PREMIERE-GRADE AUDIO TAB (supports batch audio editing!) */}
        {inspectorTab === 'audio' && (
          <>
            {audioClip && (
              <>
                <Accordion
                  title={selectedAudioCount > 1 ? `Gain, Pan & Fades (${selectedAudioCount} clips)` : 'Gain, Pan & Fades'}
                  rightSlot={
                    <button
                      onClick={() => updateSelectedClips({ muted: !audioClip.muted })}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                        audioClip.muted
                          ? 'bg-rose-500/20 text-rose-500 border-rose-500/40'
                          : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)]'
                      }`}
                    >
                      {audioClip.muted ? 'MUTED' : 'ACTIVE'}
                    </button>
                  }
                >
                  <ProSliderRow
                    label="Volume"
                    value={evalAudioVol}
                    min={0}
                    max={2}
                    step={0.05}
                    display={`${Math.round(evalAudioVol * 100)}%`}
                    onStart={commitHistorySnapshot}
                    onChange={(volume) => updateSelectedClips({ volume }, false)}
                    kfClip={audioClip}
                    kfProp="volume"
                    kfPlayheadMs={livePlayheadMs}
                    onToggleKf={() => toggleKeyframeAtPlayhead(audioClip.id, 'volume')}
                    onJumpKf={(dir) => jumpToAdjacentKeyframe(audioClip.id, 'volume', dir)}
                  />
                  <ProSliderRow
                    label="Stereo Pan"
                    value={audioFx.pan}
                    min={-1}
                    max={1}
                    step={0.05}
                    display={
                      Math.abs(audioFx.pan) < 0.03
                        ? 'Center'
                        : audioFx.pan < 0
                          ? `L ${Math.round(-audioFx.pan * 100)}`
                          : `R ${Math.round(audioFx.pan * 100)}`
                    }
                    onStart={commitHistorySnapshot}
                    onChange={(pan) => updateSelectedAudioFx({ pan })}
                  />
                  <ProSliderRow
                    label="Fade In"
                    value={audioClip.fadeInMs}
                    min={0}
                    max={2500}
                    step={50}
                    display={`${audioClip.fadeInMs}ms`}
                    onStart={commitHistorySnapshot}
                    onChange={(fadeInMs) => updateSelectedClips({ fadeInMs }, false)}
                  />
                  <ProSliderRow
                    label="Fade Out"
                    value={audioClip.fadeOutMs}
                    min={0}
                    max={2500}
                    step={50}
                    display={`${audioClip.fadeOutMs}ms`}
                    onStart={commitHistorySnapshot}
                    onChange={(fadeOutMs) => updateSelectedClips({ fadeOutMs }, false)}
                  />
                  <div className="pt-1.5 border-t border-[var(--hairline)] space-y-2">
                    <ProSliderRow
                      label="Audio Pace"
                      value={audioClip.speed}
                      min={0.25}
                      max={4}
                      step={0.05}
                      display={`${audioClip.speed.toFixed(2)}×`}
                      onStart={commitHistorySnapshot}
                      onChange={(speed) => {
                        const clamped = Math.max(0.25, Math.min(4, Number(speed.toFixed(2))));
                        updateSelectedClips({ speed: clamped }, false);
                      }}
                    />
                    <label className="flex items-center justify-between cursor-pointer">
                      <div>
                        <div className="text-[11px] font-medium text-[#F1F3F5]">Pitch Lock (Rubberband)</div>
                        <div className="text-[10px] text-[#636976]">
                          Keep voice &amp; music key natural at 0.25×–4×
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => updateSelectedClips({ pitchLock: !(audioClip.pitchLock !== false) })}
                        className={`pro-switch ${audioClip.pitchLock !== false ? 'is-on' : ''}`}
                      >
                        <span className="pro-switch-thumb" />
                      </button>
                    </label>
                  </div>
                  {audioClip.kind === 'audio' && (
                    <div className="pt-1 space-y-1">
                      <div className="text-[10px] font-semibold text-[#9AA0AC]">Audio Stretch / Fit to Timeline</div>
                      <div className="grid grid-cols-2 gap-1">
                        <button
                          type="button"
                          onClick={() => autoFitAudioClipToTimeline(audioClip.id, 'trim_loop')}
                          className="h-7 px-2 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[10px] font-semibold text-[#F1F3F5]"
                          title="Trim or seamlessly loop music track to end right on the last visual frame with smooth fade-out"
                        >
                          Trim / Loop Fit
                        </button>
                        <button
                          type="button"
                          onClick={() => autoFitAudioClipToTimeline(audioClip.id, 'stretch')}
                          className="h-7 px-2 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[10px] font-semibold text-signal-500"
                          title="Gently time-stretch tempo (0.5×–2×) so track lands cleanly on the timeline end"
                        >
                          Stretch to Fit
                        </button>
                      </div>
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={detectingBeats}
                    onClick={async () => {
                      setDetectingBeats(true);
                      try {
                        await detectBeatsOnClip(audioClip.id);
                      } finally {
                        setDetectingBeats(false);
                      }
                    }}
                    className="w-full h-7 mt-1 rounded bg-carbon-800 hover:bg-carbon-750 border border-emerald-500/45 text-[10.5px] font-semibold text-emerald-400 flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                    title="Auto-detect musical kicks & drops and place snap-able beat markers along the timeline ruler"
                  >
                    {detectingBeats ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    <span>{detectingBeats ? 'Detecting Beats…' : 'Detect Beats (Auto Markers)'}</span>
                  </button>
                  {audioClip.kind === 'video' && (
                    <button
                      onClick={() => extractAudioFromClips()}
                      className="w-full h-7 mt-1 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[11px] font-medium text-signal-500 flex items-center justify-center gap-1.5 transition-colors"
                      title="Separate embedded video audio onto an audio track below (Ctrl+Shift+A)"
                    >
                      <AudioWaveform className="w-3.5 h-3.5" />
                      <span>Extract Audio to Track</span>
                    </button>
                  )}
                </Accordion>

                <Accordion
                  title="3-Band EQ & Dynamics"
                  rightSlot={
                    <button
                      onClick={() => {
                        commitHistorySnapshot();
                        updateSelectedAudioFx(DEFAULT_AUDIO_FX);
                      }}
                      className="text-[10px] text-[#636976] hover:text-signal-500"
                      title="Reset Audio FX"
                    >
                      <RotateCcw className="w-3 h-3" />
                    </button>
                  }
                >
                  <ProSliderRow
                    label="Bass (100Hz)"
                    value={audioFx.eqBass}
                    min={-12}
                    max={12}
                    step={0.5}
                    display={`${audioFx.eqBass >= 0 ? '+' : ''}${audioFx.eqBass.toFixed(1)}dB`}
                    onStart={commitHistorySnapshot}
                    onChange={(eqBass) => updateSelectedAudioFx({ eqBass })}
                  />
                  <ProSliderRow
                    label="Mid (1kHz)"
                    value={audioFx.eqMid}
                    min={-12}
                    max={12}
                    step={0.5}
                    display={`${audioFx.eqMid >= 0 ? '+' : ''}${audioFx.eqMid.toFixed(1)}dB`}
                    onStart={commitHistorySnapshot}
                    onChange={(eqMid) => updateSelectedAudioFx({ eqMid })}
                  />
                  <ProSliderRow
                    label="Treble (8kHz)"
                    value={audioFx.eqTreble}
                    min={-12}
                    max={12}
                    step={0.5}
                    display={`${audioFx.eqTreble >= 0 ? '+' : ''}${audioFx.eqTreble.toFixed(1)}dB`}
                    onStart={commitHistorySnapshot}
                    onChange={(eqTreble) => updateSelectedAudioFx({ eqTreble })}
                  />
                  <ProSliderRow
                    label="De-Noise"
                    value={audioFx.denoiseStrength}
                    min={0}
                    max={1}
                    step={0.05}
                    display={`${Math.round(audioFx.denoiseStrength * 100)}%`}
                    onStart={commitHistorySnapshot}
                    onChange={(denoiseStrength) => updateSelectedAudioFx({ denoiseStrength })}
                  />

                  <div className="grid grid-cols-[74px_minmax(0,1fr)] items-center gap-2 min-w-0 pt-0.5">
                    <span className="text-[11px] text-[#9AA0AC] truncate">Voice FX</span>
                    <select
                      value={audioFx.voiceChanger || 'none'}
                      onChange={(e) => {
                        commitHistorySnapshot();
                        updateSelectedAudioFx({ voiceChanger: e.target.value as VoiceChangerId });
                      }}
                      className="w-full min-w-0 h-7 px-2 rounded bg-carbon-900 border border-[var(--hairline-strong)] text-[11px] text-[#F1F3F5] outline-none truncate"
                      title="100% local Voice Changer DSP preset (live preview + FFmpeg export)"
                    >
                      {VOICE_CHANGER_CATALOG.map((vc) => (
                        <option key={vc.id} value={vc.id}>
                          {vc.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <label className="flex items-center justify-between pt-1 cursor-pointer">
                    <div>
                      <div className="text-[11px] font-medium text-[#F1F3F5]">Vocal Compressor</div>
                      <div className="text-[10px] text-[#636976]">Evens loud &amp; quiet speech peaks</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        commitHistorySnapshot();
                        updateSelectedAudioFx({ compressor: !audioFx.compressor });
                      }}
                      className={`pro-switch ${audioFx.compressor ? 'is-on' : ''}`}
                    >
                      <span className="pro-switch-thumb" />
                    </button>
                  </label>

                  <label className="flex items-center justify-between cursor-pointer">
                    <div>
                      <div className="text-[11px] font-medium text-[#F1F3F5]">Studio Voice Polish</div>
                      <div className="text-[10px] text-[#636976]">80Hz rumble cut + FFT denoise + normalize</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => updateSelectedClips({ voiceEnhance: !audioClip.voiceEnhance })}
                      className={`pro-switch ${audioClip.voiceEnhance ? 'is-on' : ''}`}
                    >
                      <span className="pro-switch-thumb" />
                    </button>
                  </label>
                  {selectedAudioCount===1 && !audioClip.audioDetached && dialogueAsset && (dialogueAsset.hasAudio || dialogueAsset.kind==='audio') &&
                    <DialogueAudition clip={audioClip} file={dialogueAsset.filePath}/>}
                </Accordion>
              </>
            )}

            {audioClip && (
              <Accordion title="Vocal / Instrumental Stem Splitter" defaultOpen={false}>
                <div className="text-[10px] text-[#9AA0AC] leading-relaxed">
                  Split any song or dialogue track locally into separate{' '}
                  <span className="text-[#F1F3F5] font-medium">Vocals</span> and{' '}
                  <span className="text-[#F1F3F5] font-medium">Instrumental (NoVocals)</span> tracks right on your timeline.
                </div>
                <button
                  type="button"
                  disabled={splittingStems || !audioClip.assetId}
                  onClick={async () => {
                    const srcAsset = assets.find((a) => a.id === audioClip.assetId);
                    if (!srcAsset || !window.shutdacut?.splitAudioStems) {
                      pushToast('Stem splitter requires a desktop audio/video file', 'error');
                      return;
                    }
                    setSplittingStems(true);
                    pushToast(`Splitting Vocals & Instrumental for "${srcAsset.name}"…`, 'info');
                    try {
                      const res = await window.shutdacut.splitAudioStems({
                        filePath: srcAsset.filePath,
                        mode: 'ai_or_dsp',
                      }, currentProjectRef());
                      if (res.ok && res.vocalsAsset && res.instrumentalAsset) {
                        placeStemAssetsForClip(audioClip.id, res.vocalsAsset, res.instrumentalAsset);
                      } else {
                        pushToast(res.error || 'Stem split failed', 'error');
                      }
                    } catch (err) {
                      pushToast(err instanceof Error ? err.message : 'Stem split error', 'error');
                    } finally {
                      setSplittingStems(false);
                    }
                  }}
                  className="w-full h-7 rounded bg-signal-500 hover:bg-signal-400 disabled:opacity-50 text-[#0C0D0F] text-[11px] font-bold flex items-center justify-center gap-1.5"
                >
                  {splittingStems ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  <span>{splittingStems ? 'Splitting Stems…' : 'Split Vocals / Instrumental'}</span>
                </button>
              </Accordion>
            )}

            <Accordion
              title="Master Audio Mastering Strip"
              defaultOpen={!audioClip}
              rightSlot={
                <button
                  type="button"
                  onClick={() => updateMasterAudio({ enabled: !masterAudio.enabled }, true)}
                  className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono border ${
                    masterAudio.enabled
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                      : 'bg-carbon-900 text-[#636976] border-[var(--hairline)]'
                  }`}
                >
                  {masterAudio.enabled ? 'ON' : 'BYPASS'}
                </button>
              }
            >
              <div className="grid grid-cols-4 gap-1">
                {[
                  {
                    label: '-14 LUFS',
                    apply: () =>
                      updateMasterAudio({
                        enabled: true,
                        normalizeLufs: true,
                        targetLufs: -14,
                        truePeakLimiter: true,
                        eqSubBass: 0,
                        eqPresence: 1.5,
                        eqAir: 1,
                        masterVolume: 1,
                      }, true),
                  },
                  {
                    label: 'Reels',
                    apply: () =>
                      updateMasterAudio({
                        enabled: true,
                        normalizeLufs: true,
                        targetLufs: -12,
                        truePeakLimiter: true,
                        eqSubBass: 2.5,
                        eqPresence: 2,
                        eqAir: 1.5,
                        masterVolume: 1,
                      }, true),
                  },
                  {
                    label: 'Cinema',
                    apply: () =>
                      updateMasterAudio({
                        enabled: true,
                        normalizeLufs: true,
                        targetLufs: -16,
                        truePeakLimiter: true,
                        eqSubBass: 2,
                        eqPresence: 0.5,
                        eqAir: 1,
                        masterVolume: 1,
                      }, true),
                  },
                  {
                    label: 'Flat',
                    apply: () => updateMasterAudio({ ...DEFAULT_MASTER_AUDIO }, true),
                  },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={preset.apply}
                    className="h-6 rounded bg-carbon-900 hover:bg-carbon-800 border border-[var(--hairline)] text-[10px] font-mono text-[#D5D9E2]"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <label className="flex items-center justify-between cursor-pointer pt-1">
                <div>
                  <div className="text-[11px] font-medium text-[#F1F3F5]">Loudness Normalize</div>
                  <div className="text-[10px] text-[#636976]">EBU R128 export target ({masterAudio.targetLufs} LUFS)</div>
                </div>
                <button
                  type="button"
                  onClick={() => updateMasterAudio({ normalizeLufs: !masterAudio.normalizeLufs }, true)}
                  className={`pro-switch ${masterAudio.normalizeLufs ? 'is-on' : ''}`}
                >
                  <span className="pro-switch-thumb" />
                </button>
              </label>

              {masterAudio.normalizeLufs && (
                <ProSliderRow
                  label="Target LUFS"
                  value={masterAudio.targetLufs}
                  min={-22}
                  max={-9}
                  step={1}
                  display={`${masterAudio.targetLufs} LUFS`}
                  onStart={commitHistorySnapshot}
                  onChange={(targetLufs) => updateMasterAudio({ targetLufs })}
                />
              )}

              <label className="flex items-center justify-between cursor-pointer">
                <div>
                  <div className="text-[11px] font-medium text-[#F1F3F5]">True-Peak Limiter (-1 dBTP)</div>
                  <div className="text-[10px] text-[#636976]">Prevents digital clipping on preview &amp; export</div>
                </div>
                <button
                  type="button"
                  onClick={() => updateMasterAudio({ truePeakLimiter: !masterAudio.truePeakLimiter }, true)}
                  className={`pro-switch ${masterAudio.truePeakLimiter ? 'is-on' : ''}`}
                >
                  <span className="pro-switch-thumb" />
                </button>
              </label>

              <ProSliderRow
                label="Sub-Bass"
                value={masterAudio.eqSubBass}
                min={-12}
                max={12}
                step={0.5}
                display={`${masterAudio.eqSubBass >= 0 ? '+' : ''}${masterAudio.eqSubBass.toFixed(1)}dB`}
                onStart={commitHistorySnapshot}
                onChange={(eqSubBass) => updateMasterAudio({ eqSubBass })}
              />
              <ProSliderRow
                label="Presence"
                value={masterAudio.eqPresence}
                min={-12}
                max={12}
                step={0.5}
                display={`${masterAudio.eqPresence >= 0 ? '+' : ''}${masterAudio.eqPresence.toFixed(1)}dB`}
                onStart={commitHistorySnapshot}
                onChange={(eqPresence) => updateMasterAudio({ eqPresence })}
              />
              <ProSliderRow
                label="Air (12kHz)"
                value={masterAudio.eqAir}
                min={-12}
                max={12}
                step={0.5}
                display={`${masterAudio.eqAir >= 0 ? '+' : ''}${masterAudio.eqAir.toFixed(1)}dB`}
                onStart={commitHistorySnapshot}
                onChange={(eqAir) => updateMasterAudio({ eqAir })}
              />
              <ProSliderRow
                label="Master Gain"
                value={masterAudio.masterVolume}
                min={0}
                max={2}
                step={0.05}
                display={`${Math.round(masterAudio.masterVolume * 100)}%`}
                onStart={commitHistorySnapshot}
                onChange={(masterVolume) => updateMasterAudio({ masterVolume })}
              />
            </Accordion>

            <Accordion title="Built-In Impact SFX Generator" defaultOpen={false}>
              <div className="text-[10px] text-[#9AA0AC] leading-relaxed">
                Drop synthesized studio transitions &amp; beat impacts directly at the playhead onto an SFX track.
              </div>
              <div className="grid grid-cols-2 gap-1">
                {(
                  [
                    { id: 'whoosh', label: 'Whoosh' },
                    { id: 'riser', label: 'Cinema Riser' },
                    { id: 'sub_drop', label: '808 Sub Drop' },
                    { id: 'camera_flash', label: 'Camera Flash' },
                    { id: 'impact_hit', label: 'Impact Boom' },
                  ] as const
                ).map((sfx) => (
                  <button
                    key={sfx.id}
                    type="button"
                    onClick={async () => {
                      if (!window.shutdacut?.generateImpactSfx) {
                        pushToast('Impact SFX requires desktop FFmpeg', 'error');
                        return;
                      }
                      const res = await window.shutdacut.generateImpactSfx(sfx.id, currentProjectRef());
                      if (res.ok && res.asset) {
                        const s = useEditorStore.getState();
                        let sfxTrack = s.tracks.find((t) => t.type === 'audio' && (t.role === 'sfx' || t.shortLabel.startsWith('SFX')));
                        const targetTrackId = sfxTrack ? sfxTrack.id : s.addTrack('audio', 'sfx');
                        addEffectAssetToTimeline(res.asset, { trackId: targetTrackId });
                      } else {
                        pushToast(res.error || 'SFX generation failed', 'error');
                      }
                    }}
                    className="h-7 rounded bg-carbon-900 hover:bg-purple-500/20 border border-[var(--hairline)] hover:border-purple-400/50 text-[10.5px] font-medium text-[#F1F3F5]"
                  >
                    + {sfx.label}
                  </button>
                ))}
              </div>
            </Accordion>

            <Accordion title="Cut Da Silence (FFmpeg)" defaultOpen={false}>
              <ProSliderRow
                label="Threshold"
                value={silenceDb}
                min={-55}
                max={-18}
                step={1}
                display={`${silenceDb}dB`}
                onChange={setSilenceDb}
              />
              <ProSliderRow
                label="Min Pause"
                value={minPauseMs}
                min={250}
                max={1800}
                step={50}
                display={`${minPauseMs}ms`}
                onChange={setMinPauseMs}
              />
              <button
                onClick={handleCutSilence}
                disabled={scanningSilence}
                className="w-full h-7 rounded bg-signal-500 hover:bg-signal-400 disabled:opacity-50 text-[#0C0D0F] text-[11px] font-bold flex items-center justify-center gap-1.5"
              >
                {scanningSilence ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Scissors className="w-3.5 h-3.5" />
                )}
                <span>{scanningSilence ? 'Scanning Audio…' : 'Remove Dead Air'}</span>
              </button>
            </Accordion>
          </>
        )}

        {/* TEXT, TITLES & CAPTIONS TAB (supports Motion Graphic Titles + batch styling for T1 subtitles!) */}
        {inspectorTab === 'text' && (
          textClip && textClip.textStyle ? (
            <Accordion
              title={
                textClip.textStyle.titleTemplate
                  ? `Motion Title · ${getTitleTemplate(textClip.textStyle.titleTemplate).name}`
                  : selectedTextCount > 1
                    ? `Caption Style (${selectedTextCount} selected)`
                    : 'Caption & Typography'
              }
              rightSlot={
                <button
                  type="button"
                  onClick={() => {
                    commitHistorySnapshot();
                    if (textClip.textStyle?.titleTemplate) {
                      const spec = getTitleTemplate(textClip.textStyle.titleTemplate);
                      updateSelectedTextStyle({
                        fontSize: spec.defaults.fontSize,
                        letterSpacing: spec.defaults.letterSpacing,
                        yPos: spec.defaults.yPos,
                        align: spec.defaults.align,
                        anchorX: undefined,
                        motionInMs: spec.defaults.motionInMs,
                        motionOutMs: spec.defaults.motionOutMs,
                      });
                      updateSelectedTransform({ x: spec.defaultX, y: 0, scale: 1, rotation: 0 });
                    } else {
                      const pid = textClip.textStyle?.preset || 'minimal';
                      const def = CAPTION_PRESETS[pid];
                      updateSelectedTextStyle({ fontSize: def.fontSize, yPos: def.yPos, align: def.align });
                      updateSelectedTransform({ x: 0, scale: 1 });
                    }
                  }}
                  className="text-[10px] text-[#636976] hover:text-signal-500"
                  title="Reset size, tracking & position to template default"
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
              }
            >
              {selectedTextCount > 1 ? (
                <div className="px-2.5 py-2 rounded bg-signal-500/12 border border-signal-500/40 text-[10px] text-[#F1F3F5] leading-relaxed">
                  Batch-styling <strong>{selectedTextCount} captions</strong> — Preset, Font Size, Y Position, Color, Bold &amp; Uppercase apply to all at once.
                </div>
              ) : (
                <div className="space-y-1.5">
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="text-[9.5px] font-semibold uppercase tracking-wider text-[#636976]">
                        {textClip.textStyle.titleTemplate ? 'Headline Text' : 'Caption Text'}
                      </span>
                      {titleEngine && supportsTitleWordAccent(titleEngine) && (
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={toggleHeadlineAccent}
                          title="Select words to toggle their accent color. You can also type *words* in new titles."
                          className="px-1.5 py-0.5 rounded border border-[var(--hairline-strong)] text-[10px] text-signal-400"
                        >
                          Accent selection
                        </button>
                      )}
                    </div>
                    <textarea
                      ref={headlineInputRef}
                      rows={textClip.textStyle.titleTemplate === 'credits_roll' ? 5 : 2}
                      value={textClip.textStyle.text}
                      onChange={(e) => updateClipTextStyle(textClip.id, { text: e.target.value })}
                      className="w-full rounded bg-carbon-900 border border-[var(--hairline-strong)] focus:border-signal-500/60 px-2 py-1.5 text-xs text-[#F1F3F5] outline-none resize-none"
                    />
                  </div>
                  {textClip.textStyle.titleTemplate && (
                    <div>
                      <div className="text-[9.5px] font-semibold uppercase tracking-wider text-[#636976] mb-1">
                        Subtitle / Tag
                      </div>
                      <input
                        type="text"
                        value={textClip.textStyle.subtitle ?? ''}
                        onChange={(e) => updateClipTextStyle(textClip.id, { subtitle: e.target.value })}
                        placeholder="Optional subtitle, role, or @handle…"
                        className="w-full h-7 rounded bg-carbon-900 border border-[var(--hairline-strong)] focus:border-signal-500/60 px-2 text-xs text-[#F1F3F5] outline-none"
                      />
                    </div>
                  )}
                </div>
              )}

              {textClip.textStyle.titleTemplate ? (
                <div className="grid grid-cols-[74px_minmax(0,1fr)] items-center gap-2 min-w-0">
                  <span className="text-[11px] text-[#9AA0AC] truncate">Template</span>
                  <select
                    value={textClip.textStyle.titleTemplate}
                    onChange={(e) => applyTitleTemplateToSelected(e.target.value as TitleTemplateId)}
                    className="w-full min-w-0 h-7 px-2 rounded bg-carbon-900 border border-[var(--hairline-strong)] text-[11px] text-[#F1F3F5] outline-none truncate"
                  >
                    <optgroup label="Cinema & Film (20)">
                      {TITLE_TEMPLATES.filter((t) => t.category === 'cinema').map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Viral Hooks & Kinetic (20)">
                      {TITLE_TEMPLATES.filter((t) => t.category === 'hooks').map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Lower Thirds (20)">
                      {TITLE_TEMPLATES.filter((t) => t.category === 'lower_third').map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="UI, Tech & HUD (16)">
                      {TITLE_TEMPLATES.filter((t) => t.category === 'ui_hud').map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Editorial & Social (14)">
                      {TITLE_TEMPLATES.filter((t) => t.category === 'social').map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="End Screens & Credits (10)">
                      {TITLE_TEMPLATES.filter((t) => t.category === 'credits').map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <div className="text-[9px] font-semibold uppercase tracking-wider text-[#636976]">
                    Music Lyric Styles
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {MUSIC_LYRIC_STYLE_LIST.filter((p) => p.badge === 'Music').map(({ id: pid, label, shortDesc }) => (
                      <button
                        key={pid}
                        title={shortDesc}
                        onClick={() => {
                          commitHistorySnapshot();
                          updateSelectedTextStyle(getCaptionStyleLook(pid));
                        }}
                        className={`h-6 px-2 rounded text-[10px] font-semibold border transition-colors ${
                          textClip.textStyle?.preset === pid
                            ? 'bg-signal-500 text-[#0C0D0F] border-signal-400'
                            : 'bg-carbon-900 text-[#D5D9E2] border-[var(--hairline-strong)] hover:border-signal-500/60'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="text-[9px] font-semibold uppercase tracking-wider text-[#636976]">
                    Classic Captions
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {MUSIC_LYRIC_STYLE_LIST.filter((p) => !p.badge).map(({ id: pid, label, shortDesc }) => (
                      <button
                        key={pid}
                        title={shortDesc}
                        onClick={() => {
                          commitHistorySnapshot();
                          updateSelectedTextStyle(getCaptionStyleLook(pid));
                        }}
                        className={`h-6 px-2 rounded text-[10px] font-semibold border transition-colors ${
                          textClip.textStyle?.preset === pid
                            ? 'bg-signal-500 text-[#0C0D0F] border-signal-400'
                            : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-[74px_minmax(0,1fr)] items-center gap-2 min-w-0">
                <span className="text-[11px] text-[#9AA0AC] truncate">Font</span>
                <select
                  value={selectedPackFont ? `pack:${selectedPackFont.id}` : textClip.textStyle.fontFamily || ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    const custom = packFonts.find((font) => `pack:${font.id}` === val);
                    commitHistorySnapshot();
                    updateSelectedTextStyle({
                      fontFamily: custom?.family ?? (val || undefined),
                      fontFilePath: custom?.filePath,
                    });
                  }}
                  className="w-full min-w-0 h-7 px-2 rounded bg-carbon-900 border border-[var(--hairline-strong)] text-[11px] text-[#F1F3F5] outline-none truncate"
                >
                  <optgroup label="Built-in Fonts">
                    <option value="">Inter (Default)</option>
                    <option value="Impact">Impact</option>
                    <option value="Segoe UI">Segoe UI</option>
                    <option value="Georgia">Georgia</option>
                    <option value="Consolas">Consolas Mono</option>
                  </optgroup>
                  {titleId && (
                    <optgroup label="Bundled Fonts">
                      {BUNDLED_TITLE_FONTS.map((family) => <option key={family} value={family}>{family}</option>)}
                    </optgroup>
                  )}
                  {packFonts.length > 0 && (
                    <optgroup label={`Local Pack Fonts (${packFonts.length})`}>
                      {packFonts.map((f) => (
                        <option key={f.id} value={`pack:${f.id}`}>
                          {f.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>

              <ProSliderRow
                label="Font Size"
                value={textClip.textStyle.fontSize}
                min={22}
                max={140}
                step={1}
                display={`${Math.round(textClip.textStyle.fontSize)}px`}
                onStart={commitHistorySnapshot}
                onChange={(fontSize) => updateSelectedTextStyle({ fontSize })}
              />
              {textClip.textStyle.titleTemplate && (
                <ProSliderRow
                  label="Tracking"
                  value={textClip.textStyle.letterSpacing ?? 0.08}
                  min={0}
                  max={0.55}
                  step={0.01}
                  display={`${Math.round((textClip.textStyle.letterSpacing ?? 0.08) * 100)}%`}
                  onStart={commitHistorySnapshot}
                  onChange={(letterSpacing) => updateSelectedTextStyle({ letterSpacing })}
                />
              )}
              <ProSliderRow
                label="Y Position"
                value={textClip.textStyle.yPos}
                min={0.08}
                max={0.92}
                step={0.01}
                display={`${Math.round(textClip.textStyle.yPos * 100)}%`}
                onStart={commitHistorySnapshot}
                onChange={(yPos) => {
                  updateSelectedTransform({ y: 0 });
                  updateSelectedTextStyle({ yPos });
                }}
              />

              {/* P1 3×3 Alignment & Anchor Grid (Works on ALL 100 templates + captions!) */}
              <div className="pt-1.5 border-t border-[var(--hairline)] space-y-2">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-[11px] font-medium text-[#F1F3F5]">3×3 Anchor &amp; Alignment</div>
                    <div className="text-[9.5px] text-[#636976]">Snap any template (incl. Lower Thirds) to 9 zones</div>
                  </div>
                  <div className="grid grid-cols-3 gap-0.5 p-0.5 rounded bg-carbon-900 border border-[var(--hairline)]">
                    {(
                      [
                        { ax: 'left', ay: 'top', x: -0.78, y: 0.14, lbl: 'TL' },
                        { ax: 'center', ay: 'top', x: 0, y: 0.14, lbl: 'TC' },
                        { ax: 'right', ay: 'top', x: 0.78, y: 0.14, lbl: 'TR' },
                        { ax: 'left', ay: 'middle', x: -0.78, y: 0.5, lbl: 'ML' },
                        { ax: 'center', ay: 'middle', x: 0, y: 0.5, lbl: 'MC' },
                        { ax: 'right', ay: 'middle', x: 0.78, y: 0.5, lbl: 'MR' },
                        { ax: 'left', ay: 'bottom', x: -0.78, y: 0.84, lbl: 'BL' },
                        { ax: 'center', ay: 'bottom', x: 0, y: 0.84, lbl: 'BC' },
                        { ax: 'right', ay: 'bottom', x: 0.78, y: 0.84, lbl: 'BR' },
                      ] as const
                    ).map((cell) => {
                      const isActive =
                        (textClip.textStyle?.anchorX || textClip.textStyle?.align) === cell.ax &&
                        Math.abs((textClip.textStyle?.yPos ?? 0.5) - cell.y) < 0.08;
                      return (
                        <button
                          key={cell.lbl}
                          type="button"
                          onClick={() => {
                            commitHistorySnapshot();
                            const isMotionTitle = Boolean(textClip.textStyle?.titleTemplate);
                            const safeX = isMotionTitle ? cell.x : cell.x * 0.48;
                            updateSelectedTransform({ x: safeX, y: 0 });
                            updateSelectedTextStyle({
                              align: cell.ax,
                              anchorX: cell.ax,
                              anchorY: cell.ay,
                              yPos: cell.y,
                            });
                          }}
                          className={`w-5 h-4 rounded-[2px] text-[8px] font-mono transition-colors ${
                            isActive
                              ? 'bg-signal-500 text-[#0C0D0F] font-bold'
                              : 'bg-carbon-850 text-[#636976] hover:bg-carbon-750 hover:text-[#F1F3F5]'
                          }`}
                          title={`Snap to ${cell.ay} ${cell.ax}`}
                        >
                          ·
                        </button>
                      );
                    })}
                  </div>
                </div>

                <ProSliderRow
                  label="Line Height"
                  value={textClip.textStyle.lineHeight ?? 1.25}
                  min={0.9}
                  max={2.0}
                  step={0.05}
                  display={`${(textClip.textStyle.lineHeight ?? 1.25).toFixed(2)}×`}
                  onStart={commitHistorySnapshot}
                  onChange={(lineHeight) => updateSelectedTextStyle({ lineHeight })}
                />

                {Boolean(textClip.textStyle.titleTemplate) && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <label className="flex items-center gap-1.5 cursor-pointer text-[10.5px] text-[#D5D9E2]">
                      <input
                        type="checkbox"
                        checked={textClip.textStyle.autoFit !== false}
                        onChange={(e) => updateSelectedTextStyle({ autoFit: e.target.checked })}
                        className="accent-signal-500"
                      />
                      <span>Auto-Fit Overflow</span>
                    </label>
                    {titleEngine && supportsTitleWrapping(titleEngine) && (
                      <label className="flex items-center gap-1.5 cursor-pointer text-[10.5px] text-[#D5D9E2]">
                        <input
                          type="checkbox"
                          checked={textClip.textStyle.wrapHeadline === true}
                          onChange={(e) => {
                            commitHistorySnapshot();
                            updateSelectedTextStyle({ wrapHeadline: e.target.checked });
                          }}
                          className="accent-signal-500"
                        />
                        <span>Wrap headline</span>
                      </label>
                    )}
                    <label className="flex items-center gap-1.5 cursor-pointer text-[10.5px] text-[#D5D9E2]">
                      <input
                        type="checkbox"
                        checked={Boolean(textClip.textStyle.gradientText)}
                        onChange={(e) => updateSelectedTextStyle({ gradientText: e.target.checked })}
                        className="accent-signal-500"
                      />
                      <span>Gradient Fill</span>
                    </label>
                  </div>
                )}

                {/* Readability Toolkit: Outline Stroke, Shadow & Frosted Pill Backdrop */}
                <div className="pt-1.5 border-t border-[var(--hairline)] space-y-1.5">
                  <div className="text-[9.5px] font-semibold uppercase tracking-wider text-[#636976]">
                    Readability Toolkit
                  </div>
                  <ProSliderRow
                    label="Outline"
                    value={textClip.textStyle.strokeWidth ?? 0}
                    min={0}
                    max={10}
                    step={0.5}
                    display={`${(textClip.textStyle.strokeWidth ?? 0).toFixed(1)}px`}
                    onStart={commitHistorySnapshot}
                    onChange={(strokeWidth) => updateSelectedTextStyle({ strokeWidth })}
                  />
                  <ProSliderRow
                    label="Shadow Blur"
                    value={textClip.textStyle.shadowBlur ?? 12}
                    min={0}
                    max={36}
                    step={1}
                    display={`${Math.round(textClip.textStyle.shadowBlur ?? 12)}px`}
                    onStart={commitHistorySnapshot}
                    onChange={(shadowBlur) => updateSelectedTextStyle({ shadowBlur })}
                  />
                  <ProSliderRow
                    label="Shadow Opac."
                    value={textClip.textStyle.shadowOpacity ?? 0.65}
                    min={0}
                    max={1}
                    step={0.05}
                    display={`${Math.round((textClip.textStyle.shadowOpacity ?? 0.65) * 100)}%`}
                    onStart={commitHistorySnapshot}
                    onChange={(shadowOpacity) => updateSelectedTextStyle({ shadowOpacity })}
                  />
                  <label className="flex items-center justify-between cursor-pointer pt-0.5">
                    <div>
                      <div className="text-[11px] font-medium text-[#F1F3F5]">Frosted Backdrop Pill</div>
                      <div className="text-[9.5px] text-[#636976]">High-contrast card behind any title</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => updateSelectedTextStyle({ backdropEnabled: !textClip.textStyle?.backdropEnabled })}
                      className={`pro-switch ${textClip.textStyle.backdropEnabled ? 'is-on' : ''}`}
                    >
                      <span className="pro-switch-thumb" />
                    </button>
                  </label>
                  {textClip.textStyle.backdropEnabled && (
                    <>
                      <ProSliderRow
                        label="Pill Opacity"
                        value={textClip.textStyle.backdropOpacity ?? 0.68}
                        min={0.1}
                        max={1}
                        step={0.05}
                        display={`${Math.round((textClip.textStyle.backdropOpacity ?? 0.68) * 100)}%`}
                        onStart={commitHistorySnapshot}
                        onChange={(backdropOpacity) => updateSelectedTextStyle({ backdropOpacity })}
                      />
                      <ProSliderRow
                        label="Pill Radius"
                        value={textClip.textStyle.backdropRadius ?? 18}
                        min={0}
                        max={48}
                        step={2}
                        display={`${Math.round(textClip.textStyle.backdropRadius ?? 18)}px`}
                        onStart={commitHistorySnapshot}
                        onChange={(backdropRadius) => updateSelectedTextStyle({ backdropRadius })}
                      />
                    </>
                  )}
                </div>
              </div>
              {textClip.textStyle.titleTemplate && (
                <>
                  <ProSliderRow
                    label="Motion In"
                    value={textClip.textStyle.motionInMs ?? 650}
                    min={150}
                    max={1600}
                    step={50}
                    display={`${Math.round(textClip.textStyle.motionInMs ?? 650)}ms`}
                    onStart={commitHistorySnapshot}
                    onChange={(motionInMs) => updateSelectedTextStyle({ motionInMs })}
                  />
                  <ProSliderRow
                    label="Motion Out"
                    value={textClip.textStyle.motionOutMs ?? 500}
                    min={150}
                    max={1600}
                    step={50}
                    display={`${Math.round(textClip.textStyle.motionOutMs ?? 500)}ms`}
                    onStart={commitHistorySnapshot}
                    onChange={(motionOutMs) => updateSelectedTextStyle({ motionOutMs })}
                  />
                </>
              )}

              <div className="flex items-center justify-between">
                <span className="text-[11px] text-[#9AA0AC]">Color</span>
                <div className="flex items-center gap-1">
                  {TEXT_SWATCHES.map((hex) => (
                    <button
                      key={hex}
                      onClick={() => updateSelectedTextStyle({ color: hex })}
                      className={`w-4 h-4 rounded-sm border ${
                        textClip.textStyle?.color === hex ? 'border-signal-400 scale-110' : 'border-white/25'
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </div>
              {textClip.textStyle.titleTemplate && (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-[#9AA0AC]">Accent</span>
                    <div className="flex items-center gap-1">
                      {['#F28C28', '#EF4444', '#38BDF8', '#22C55E', '#FACC15', '#EC4899', '#FFFFFF'].map((hex) => (
                        <button
                          key={hex}
                          onClick={() => updateSelectedTextStyle({ accentColor: hex })}
                          className={`w-4 h-4 rounded-sm border ${
                            textClip.textStyle?.accentColor === hex ? 'border-signal-400 scale-110' : 'border-white/25'
                          }`}
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-[#9AA0AC]">Backdrop</span>
                    <div className="flex items-center gap-1">
                      {[
                        { val: 'transparent', label: 'None', swatch: 'repeating-conic-gradient(#333 0% 25%, #555 0% 50%) 50% / 8px 8px' },
                        { val: 'rgba(10, 12, 16, 0.72)', label: 'Dark Glass', swatch: '#141820' },
                        { val: 'rgba(0, 0, 0, 0.90)', label: 'Solid Black', swatch: '#050608' },
                        { val: 'rgba(242, 140, 40, 0.85)', label: 'Amber', swatch: '#F28C28' },
                      ].map((bg) => (
                        <button
                          key={bg.val}
                          onClick={() => updateSelectedTextStyle({ bgColor: bg.val })}
                          title={bg.label}
                          className={`w-4 h-4 rounded-sm border ${
                            textClip.textStyle?.bgColor === bg.val ? 'border-signal-400 scale-110' : 'border-white/25'
                          }`}
                          style={{ background: bg.swatch }}
                        />
                      ))}
                    </div>
                  </div>
                </>
              )}

              <div className="flex items-center justify-between pt-1">
                <span className="text-[11px] text-[#9AA0AC]">Uppercase</span>
                <button
                  type="button"
                  onClick={() =>
                    updateSelectedTextStyle({ uppercase: !textClip.textStyle!.uppercase })
                  }
                  className={`pro-switch ${textClip.textStyle.uppercase ? 'is-on' : ''}`}
                >
                  <span className="pro-switch-thumb" />
                </button>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-[#9AA0AC]">Bold</span>
                <button
                  type="button"
                  onClick={() => updateSelectedTextStyle({ bold: !textClip.textStyle!.bold })}
                  className={`pro-switch ${textClip.textStyle.bold ? 'is-on' : ''}`}
                >
                  <span className="pro-switch-thumb" />
                </button>
              </div>
              <div className="pt-2 border-t border-[var(--hairline)] space-y-1.5">
                <div className="text-[10px] font-semibold text-[#9AA0AC]">Caption Animation (In / Out)</div>
                <div className="grid grid-cols-3 gap-1">
                  {ANIMATION_IN_CATALOG.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onMouseEnter={() => {
                        if (item.id === 'none') {
                          clearHoverPreview();
                          return;
                        }
                        scheduleHoverPreview({
                          kind: 'animation',
                          label: `${item.label} (Caption)`,
                          target: 'text',
                          slot: 'in',
                          animation: {
                            ...(textClip.animation || {}),
                            inType: item.id,
                            inDurMs: textClip.animation?.inDurMs ?? 350,
                          },
                        }, 45);
                      }}
                      onMouseLeave={clearHoverPreview}
                      onClick={() => {
                        clearHoverPreview();
                        commitHistorySnapshot();
                        updateSelectedAnimation({
                          inType: item.id,
                          inDurMs: textClip.animation?.inDurMs ?? 350,
                        });
                      }}
                      className={`h-6 px-1 rounded text-[9.5px] font-medium border truncate ${
                        (textClip.animation?.inType || 'none') === item.id
                          ? 'bg-signal-500 text-[#0C0D0F] border-signal-400 font-bold'
                          : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
              {textClip.textStyle.titleTemplate && (
                <button
                  type="button"
                  onClick={() => {
                    const label = textClip.textStyle!.text.split('\n')[0].trim().slice(0, 26) || 'My Custom Title';
                    saveCustomTitlePreset(label, textClip.textStyle!, textClip.transform.x);
                    pushToast(`Saved "${label}" to My Titles`, 'success');
                  }}
                  className="w-full h-7 mt-1.5 rounded bg-carbon-800 hover:bg-carbon-750 border border-amber-400/50 text-[10.5px] font-semibold text-amber-300 flex items-center justify-center gap-1.5"
                  title="Save this customized Title (text, font, colors, tracking, motion) to reuse anytime in Titles → My Saved"
                >
                  <Star className="w-3 h-3 fill-amber-300" />
                  <span>Save as “My Title” Preset</span>
                </button>
              )}
            </Accordion>
          ) : (
            <div className="p-3 space-y-2.5">
              <div className="text-[11px] font-semibold text-[#F1F3F5]">Add Title or Caption</div>
              <p className="text-[10px] text-[#636976] leading-relaxed">
                Drop a caption at the current playhead on track <strong>T1</strong>, or switch to the <strong>Script</strong> tab for automatic Groq Whisper subtitles &amp; lyrics.
              </p>
              <textarea
                rows={2}
                value={quickCaptionText}
                onChange={(e) => setQuickCaptionText(e.target.value)}
                className="w-full rounded bg-carbon-900 border border-[var(--hairline-strong)] focus:border-signal-500/60 px-2 py-1.5 text-xs text-[#F1F3F5] outline-none resize-none"
                placeholder="Enter caption text…"
              />
              <button
                onClick={() => {
                  addTextClip(quickCaptionText.trim() || 'New Caption', 'minimal');
                  pushToast('Added caption on T1', 'success');
                }}
                className="w-full h-7 rounded bg-signal-500 hover:bg-signal-400 text-[#0C0D0F] text-[11px] font-bold flex items-center justify-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" /> Add Caption at Playhead
              </button>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('shutdacut:open-titles-tab'))}
                className="w-full h-7 rounded bg-carbon-800 hover:bg-carbon-750 border border-signal-500/45 text-[11px] font-semibold text-signal-400 flex items-center justify-center gap-1.5"
              >
                <Sparkles className="w-3.5 h-3.5" /> Browse {TITLE_TEMPLATES.length} Motion Titles
              </button>
            </div>
          )
        )}
      </div>
    </aside>
  );
};
