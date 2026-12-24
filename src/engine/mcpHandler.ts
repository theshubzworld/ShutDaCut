import { transcriptionTargets, transcribeSelection } from './transcription';
import { sourceOffsetMs, timelineOffsetMs } from '../../shared/speedCurves';
import { currentProjectRef } from '../engine/projectRef';
import {
  ASPECT_RATIO_DIMENSIONS,
  DEFAULT_AUDIO_FX,
  type AspectRatioId,
  type CaptionPresetId,
  type ClipAnimation,
  type ClipAudioFx,
  type ClipChromaKey,
  type ClipColor,
  type ClipKeyframes,
  type ClipMask,
  type ClipTextStyle,
  type ClipTransform,
  type ClipVideoFx,
  type ExportConfig,
  type ExportPresetId,
  type GroqWhisperModel,
  type KeyframeEasing,
  type KeyframeProperty,
  type MasterAudioConfig,
  type McpRpcRequest,
  type McpRpcResponse,
  type ReviewFlagType,
  type SpeedCurveId,
  type SplitScreenPresetId,
  type TimelineClip,
  type Track,
  type TrackRole,
  type TrackType,
  type TransitionTypeId,
} from '../../shared/types';
import { detectAudioCrossfades, isMusicTrack } from '../../shared/audioMix';
import { isRichLyricPreset } from '../../shared/musicThemes';
import {
  BUILTIN_LUTS,
  BUILTIN_LUT_PREFIX,
  getBuiltinLutSpec,
  isBuiltinLutPath,
  serializeBuiltinCubeLut,
  type LutRecipe,
} from '../../shared/builtinLuts';
import { getTitleTemplate, supportsTitleWordAccent, supportsTitleWrapping, TITLE_TEMPLATES } from '../../shared/titles';
import { computeAutoBalancePatch, type ExposureStats } from './videoScopes';
import {
  CLIP_FINISH_RESET_COLOR,
  useEditorStore,
  captureMaskTarget,
  type CornerStyleMode,
  type IconPackMode,
  type LayoutFeelMode,
  type StudioThemeId,
} from '../store/editorStore';
import { applyBatch, previewBatch } from './batchEdits';
import { cacheParsedCubeLut, getOrRequestCubeLut, parseCubeLut } from './lut3d';
import { getPlayheadMs } from './playheadClock';
import { renderTitleOverlaysForExport } from './titleExporter';

const KEYFRAME_PROPS: readonly KeyframeProperty[] = [
  'scale',
  'x',
  'y',
  'rotation',
  'opacity',
  'volume',
  'maskX',
  'maskY',
  'maskWidth',
  'maskHeight',
  'maskRotation',
];
const VALID_EASINGS: ReadonlySet<string> = new Set(['linear', 'easeInOut', 'easeIn', 'easeOut', 'bounce']);
const VALID_SPEED_CURVES: ReadonlySet<string> = new Set([
  'none',
  'montage',
  'hero',
  'bullet',
  'jump_cut',
  'flash_in',
  'flash_out',
  'custom',
]);
const VALID_TRANSITIONS: ReadonlySet<string> = new Set([
  'none',
  'dissolve',
  'film_dissolve',
  'additive_dissolve',
  'dip_black',
  'dip_white',
  'light_burn',
  'fade',
  'wipeleft',
  'wiperight',
  'slideleft',
  'slideright',
  'whip_left',
  'whip_right',
  'zoomin',
  'cross_zoom',
  'glitch_cut',
  'split_open',
  'circleopen',
]);
const ALPHA_STANDALONE_TRANSITIONS: ReadonlySet<string> = new Set([
  'fade',
  'dissolve',
  'film_dissolve',
  'dip_black',
]);

function shouldReturnTimeline(p: Record<string, unknown>, defaultFull: boolean): boolean {
  if (p.summaryOnly === true || p.returnTimeline === false) return false;
  if (p.returnTimeline === true || p.summaryOnly === false) return true;
  return defaultFull;
}

function summarizeClip(c: TimelineClip) {
  return {
    id: c.id,
    name: c.name,
    kind: c.kind,
    trackId: c.trackId,
    assetId: c.assetId,
    startMs: c.timelineStartMs,
    durationMs: c.durationMs,
    endMs: c.timelineStartMs + c.durationMs,
    sourceStartMs: c.sourceStartMs,
    sourceDurationMs: c.sourceDurationMs,
    speed: c.speed,
    ...(c.speedCurve && c.speedCurve !== 'none' ? { speedCurve: c.speedCurve } : {}),
    ...(c.speedCurvePoints ? { speedCurvePoints: c.speedCurvePoints } : {}),
    ...(c.smoothSlowMo ? { smoothSlowMo: true } : {}),
    volume: c.volume,
    muted: Boolean(c.muted),
    disabled: Boolean(c.disabled),
    ...(c.reviewFlag ? { reviewFlag: c.reviewFlag } : {}),
    ...(c.reviewNote ? { reviewNote: c.reviewNote } : {}),
    fadeInMs: c.fadeInMs,
    fadeOutMs: c.fadeOutMs,
    isAdjustmentLayer: c.kind === 'adjustment',
    text: c.textStyle?.text,
    subtitle: c.textStyle?.subtitle,
    titleTemplate: c.textStyle?.titleTemplate,
    wrapHeadline: c.textStyle?.wrapHeadline,
    accentHeadline: c.textStyle?.accentHeadline,
    captionPreset: c.textStyle?.preset,
    ...(c.textStyle ? { textStyle: c.textStyle } : {}),
    colorLook: c.color?.look,
    lutName: c.color?.lutName,
    color: c.color,
    audioFx: c.audioFx,
    ...(c.voiceEnhance ? { voiceEnhance: true } : {}),
    transitionIn: c.transitionIn,
    ...(c.animation ? { animation: c.animation } : {}),
    ...(c.keyframes ? { keyframes: c.keyframes } : {}),
    ...(c.mask && c.mask.shape !== 'none' ? { mask: c.mask } : {}),
    ...(c.chromaKey?.enabled ? { chromaKey: c.chromaKey } : {}),
    transform: { ...c.transform },
    videoFx: c.videoFx,
  };
}

function summarizeTimeline(options?: {
  includeAssets?: boolean;
  includeClips?: boolean;
  includeMarkers?: boolean;
  trackId?: string;
  clipIds?: string[];
  startMs?: number;
  endMs?: number;
  flaggedOnly?: boolean;
  flagType?: ReviewFlagType;
}) {
  const s = useEditorStore.getState();
  const includeAssets = options?.includeAssets !== false;
  const includeClips = options?.includeClips !== false;
  const includeMarkers = options?.includeMarkers !== false;
  const clipIdFilter = options?.clipIds?.length ? new Set(options.clipIds) : null;
  const rangeStart = typeof options?.startMs === 'number' && Number.isFinite(options.startMs) ? options.startMs : undefined;
  const rangeEnd = typeof options?.endMs === 'number' && Number.isFinite(options.endMs) ? options.endMs : undefined;
  const flaggedOnly = Boolean(options?.flaggedOnly);
  const flagType = options?.flagType;
  const filteredClips = includeClips
    ? s.clips.filter((c) => {
        if (options?.trackId && c.trackId !== options.trackId) return false;
        if (clipIdFilter && !clipIdFilter.has(c.id)) return false;
        if (flaggedOnly && !c.reviewFlag) return false;
        if (flagType && c.reviewFlag !== flagType) return false;
        const cStart = c.timelineStartMs;
        const cEnd = c.timelineStartMs + c.durationMs;
        if (rangeStart !== undefined && cEnd <= rangeStart) return false;
        if (rangeEnd !== undefined && cStart >= rangeEnd) return false;
        return true;
      })
    : [];
  const filteredAssets = includeAssets
    ? s.assets.filter((a) => {
        if (flaggedOnly && !a.reviewFlag) return false;
        if (flagType && a.reviewFlag !== flagType) return false;
        return true;
      })
    : [];
  return {
    appView: s.appView,
    projectName: s.projectName,
    currentProjectPath: s.currentProjectPath,
    aspectRatio: s.aspectRatio,
    fps: s.fps,
    nativeWidth: s.nativeWidth,
    nativeHeight: s.nativeHeight,
    durationMs: s.getTimelineDurationMs(),
    playheadMs: Math.round(getPlayheadMs()),
    inPointMs: s.inPointMs,
    outPointMs: s.outPointMs,
    selectedClipIds: s.selectedClipIds,
    clipCount: s.clips.length,
    assetCount: s.assets.length,
    markerCount: s.markers.length,
    theme: s.theme,
    iconPack: s.iconPack,
    layoutMode: s.layoutMode,
    cornerStyle: s.cornerStyle,
    tracks: s.tracks.map((t) => ({
      id: t.id,
      name: t.name,
      shortLabel: t.shortLabel,
      type: t.type,
      role: t.role,
      muted: t.muted,
      solo: Boolean(t.solo),
      hidden: t.hidden,
      locked: t.locked,
      volume: t.volume ?? 1,
      pan: t.pan ?? 0,
      color: t.color,
      autoDuck: Boolean(t.autoDuck),
      duckAmountDb: t.duckAmountDb ?? -10,
    })),
    masterAudio: s.masterAudio,
    ...(includeAssets
      ? {
          assets: filteredAssets.map((a) => ({
            id: a.id,
            name: a.name,
            kind: a.kind,
            filePath: a.filePath,
            durationMs: a.durationMs,
            width: a.width,
            height: a.height,
            fps: a.fps,
            hasAudio: a.hasAudio,
            ...(a.reviewFlag ? { reviewFlag: a.reviewFlag } : {}),
            ...(a.reviewNote ? { reviewNote: a.reviewNote } : {}),
          })),
        }
      : {}),
    ...(includeClips ? { clips: filteredClips.map(summarizeClip) } : {}),
    ...(includeMarkers ? { markers: s.markers } : {}),
  };
}

function compactMeta() {
  const s = useEditorStore.getState();
  return {
    clipCount: s.clips.length,
    assetCount: s.assets.length,
    markerCount: s.markers.length,
    durationMs: s.getTimelineDurationMs(),
  };
}

async function prepareColorPatch(raw: Record<string, unknown>): Promise<Partial<ClipColor>> {
  const patch: Partial<ClipColor> = { ...(raw as Partial<ClipColor>) };
  if (patch.enabled === undefined) patch.enabled = true;

  if ('lutPath' in raw) {
    const rawLut = raw.lutPath;
    if (rawLut === null || rawLut === '') {
      patch.lutPath = undefined;
      patch.lutName = undefined;
    } else if (typeof rawLut === 'string') {
      const trimmed = rawLut.trim();
      if (isBuiltinLutPath(trimmed)) {
        const spec = getBuiltinLutSpec(trimmed);
        if (!spec) {
          throw new Error(`Unknown built-in LUT "${trimmed}". Call list_luts to see available LUTs.`);
        }
        patch.lutPath = trimmed;
        if (!patch.lutName) patch.lutName = spec.name;
        if (raw.look === undefined) patch.look = 'none';
        getOrRequestCubeLut(trimmed);
      } else {
        patch.lutPath = trimmed;
        if (window.shutdacut?.readLutFile) {
          const text = await window.shutdacut.readLutFile(trimmed);
          if (!text) {
            throw new Error(`Could not read .cube LUT file at: ${trimmed}`);
          }
          const parsed = parseCubeLut(text, typeof patch.lutName === 'string' ? patch.lutName : undefined);
          if (!parsed) {
            throw new Error(`Invalid Adobe .CUBE 3D LUT format: ${trimmed}`);
          }
          cacheParsedCubeLut(trimmed, parsed);
          if (!patch.lutName) {
            patch.lutName = trimmed.split(/[\\/]/).pop()?.replace(/\.cube$/i, '') || parsed.title || '3D LUT';
          }
        } else if (!patch.lutName) {
          patch.lutName = trimmed.split(/[\\/]/).pop()?.replace(/\.cube$/i, '') || '3D LUT';
        }
        if (raw.look === undefined) patch.look = 'none';
      }
    }
  }
  return patch;
}

function normalizeKeyframesInput(
  raw: Record<string, unknown>,
  clipDurationMs: number
): ClipKeyframes {
  const out: ClipKeyframes = {};
  for (const prop of KEYFRAME_PROPS) {
    const pts = raw[prop];
    if (!Array.isArray(pts)) continue;
    out[prop] = pts
      .filter((pt): pt is Record<string, unknown> => Boolean(pt && typeof pt === 'object'))
      .map((pt, idx) => {
        const timeMs = Number(pt.timeMs);
        const value = Number(pt.value);
        if (!Number.isFinite(timeMs) || !Number.isFinite(value)) {
          throw new Error(`Invalid keyframe point for "${prop}" at index ${idx}`);
        }
        const easing =
          typeof pt.easing === 'string' && VALID_EASINGS.has(pt.easing)
            ? (pt.easing as KeyframeEasing)
            : 'easeInOut';
        return {
          id: typeof pt.id === 'string' && pt.id ? pt.id : `kf-${prop}-${idx}-${Date.now().toString(36)}`,
          timeMs: Math.max(0, Math.min(clipDurationMs, Math.round(timeMs))),
          value: prop === 'opacity' ? Math.max(0, Math.min(1, value)) : prop === 'volume' ? Math.max(0, Math.min(2, value)) : value,
          easing,
        };
      })
      .sort((a, b) => a.timeMs - b.timeMs);
  }
  return out;
}

function normalizeSpeedCurvePoints(raw: unknown): Array<[number, number]> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const pts = raw
    .filter((pt): pt is [number, number] => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1]))
    .map(([u, v]) => [Math.max(0, Math.min(1, u)), Math.max(0.1, Math.min(8, v))] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  if (pts.length < 2) throw new Error('speedCurvePoints requires at least 2 [progress 0..1, speedMultiplier] pairs');
  return pts;
}

function extractTextStylePatch(p: Record<string, unknown>): Partial<ClipTextStyle> {
  const nested =
    (p.textStyle && typeof p.textStyle === 'object' ? (p.textStyle as Record<string, unknown>) : null) ||
    (p.style && typeof p.style === 'object' ? (p.style as Record<string, unknown>) : null) ||
    {};
  const merged: Record<string, unknown> = { ...nested };
  const topLevelKeys = [
    'text',
    'subtitle',
    'wrapHeadline',
    'accentHeadline',
    'fontSize',
    'xPos',
    'yPos',
    'color',
    'bgColor',
    'accentColor',
    'fontFamily',
    'fontFilePath',
    'subtitleFontFamily',
    'subtitleFontFilePath',
    'subtitleFontSize',
    'subtitleLetterSpacing',
    'subtitleColor',
    'subtitleUppercase',
    'maxWidth',
    'uppercase',
    'bold',
    'align',
    'letterSpacing',
    'motionInMs',
    'motionOutMs',
    'anchorX',
    'anchorY',
    'autoFit',
    'lineHeight',
    'gradientText',
    'shadowBlur',
    'textShadowBlur',
    'shadowOpacity',
    'textShadowOpacity',
    'shadowOffsetY',
    'shadowColor',
    'strokeWidth',
    'strokeColor',
    'backdropEnabled',
    'backdropColor',
    'backdropOpacity',
    'backdropRadius',
    'backdropPadding',
    'backdropScrim',
    'backdropScrimOpacity',
    'backdropScrimColor',
    'backdropScrimHeight',
  ];
  for (const key of topLevelKeys) {
    if (p[key] !== undefined) merged[key] = p[key];
  }
  const out: Partial<ClipTextStyle> = {};
  if (typeof merged.text === 'string') out.text = merged.text;
  if (typeof merged.subtitle === 'string') out.subtitle = merged.subtitle;
  if (typeof merged.wrapHeadline === 'boolean') out.wrapHeadline = merged.wrapHeadline;
  if (typeof merged.accentHeadline === 'boolean') out.accentHeadline = merged.accentHeadline;
  if (typeof merged.fontSize === 'number' && Number.isFinite(merged.fontSize)) out.fontSize = Math.max(12, Math.min(260, Math.round(merged.fontSize)));
  if (typeof merged.xPos === 'number' && Number.isFinite(merged.xPos)) out.xPos = Math.max(0.04, Math.min(0.96, merged.xPos));
  if (typeof merged.yPos === 'number' && Number.isFinite(merged.yPos)) out.yPos = Math.max(0.04, Math.min(0.96, merged.yPos));
  if (typeof merged.color === 'string') out.color = merged.color;
  if (typeof merged.bgColor === 'string') out.bgColor = merged.bgColor;
  if (typeof merged.accentColor === 'string') out.accentColor = merged.accentColor;
  if (typeof merged.fontFamily === 'string') out.fontFamily = merged.fontFamily;
  if (typeof merged.fontFilePath === 'string') out.fontFilePath = merged.fontFilePath;
  if (typeof merged.subtitleFontFamily === 'string') out.subtitleFontFamily = merged.subtitleFontFamily;
  if (typeof merged.subtitleFontFilePath === 'string') out.subtitleFontFilePath = merged.subtitleFontFilePath;
  if (typeof merged.subtitleFontSize === 'number' && Number.isFinite(merged.subtitleFontSize)) {
    out.subtitleFontSize = Math.max(10, Math.min(180, Math.round(merged.subtitleFontSize)));
  }
  if (typeof merged.subtitleLetterSpacing === 'number' && Number.isFinite(merged.subtitleLetterSpacing)) {
    out.subtitleLetterSpacing = Math.max(0, Math.min(0.8, merged.subtitleLetterSpacing));
  }
  if (typeof merged.subtitleColor === 'string') out.subtitleColor = merged.subtitleColor;
  if (typeof merged.subtitleUppercase === 'boolean') out.subtitleUppercase = merged.subtitleUppercase;
  if (typeof merged.maxWidth === 'number' && Number.isFinite(merged.maxWidth)) {
    out.maxWidth = Math.max(0.4, Math.min(0.96, merged.maxWidth));
  }
  if (typeof merged.uppercase === 'boolean') out.uppercase = merged.uppercase;
  if (typeof merged.bold === 'boolean') out.bold = merged.bold;
  if (merged.align === 'left' || merged.align === 'center' || merged.align === 'right') out.align = merged.align;
  if (typeof merged.letterSpacing === 'number' && Number.isFinite(merged.letterSpacing)) out.letterSpacing = Math.max(0, Math.min(0.6, merged.letterSpacing));
  if (typeof merged.motionInMs === 'number' && Number.isFinite(merged.motionInMs)) out.motionInMs = Math.max(0, Math.min(3000, Math.round(merged.motionInMs)));
  if (typeof merged.motionOutMs === 'number' && Number.isFinite(merged.motionOutMs)) out.motionOutMs = Math.max(0, Math.min(3000, Math.round(merged.motionOutMs)));
  if (merged.anchorX === 'left' || merged.anchorX === 'center' || merged.anchorX === 'right') out.anchorX = merged.anchorX;
  if (merged.anchorY === 'top' || merged.anchorY === 'middle' || merged.anchorY === 'bottom') out.anchorY = merged.anchorY;
  if (typeof merged.autoFit === 'boolean') out.autoFit = merged.autoFit;
  if (typeof merged.lineHeight === 'number' && Number.isFinite(merged.lineHeight)) out.lineHeight = Math.max(0.8, Math.min(2.2, merged.lineHeight));
  if (typeof merged.gradientText === 'boolean') out.gradientText = merged.gradientText;
  const effShadowBlur = merged.shadowBlur ?? merged.textShadowBlur;
  if (typeof effShadowBlur === 'number' && Number.isFinite(effShadowBlur)) out.shadowBlur = Math.max(0, Math.min(40, effShadowBlur));
  const effShadowOpacity = merged.shadowOpacity ?? merged.textShadowOpacity;
  if (typeof effShadowOpacity === 'number' && Number.isFinite(effShadowOpacity)) out.shadowOpacity = Math.max(0, Math.min(1, effShadowOpacity));
  if (typeof merged.shadowOffsetY === 'number' && Number.isFinite(merged.shadowOffsetY)) out.shadowOffsetY = Math.max(-20, Math.min(20, merged.shadowOffsetY));
  if (typeof merged.shadowColor === 'string') out.shadowColor = merged.shadowColor;
  if (typeof merged.strokeWidth === 'number' && Number.isFinite(merged.strokeWidth)) out.strokeWidth = Math.max(0, Math.min(12, merged.strokeWidth));
  if (typeof merged.strokeColor === 'string') out.strokeColor = merged.strokeColor;
  if (typeof merged.backdropEnabled === 'boolean') out.backdropEnabled = merged.backdropEnabled;
  if (typeof merged.backdropColor === 'string') out.backdropColor = merged.backdropColor;
  if (typeof merged.backdropOpacity === 'number' && Number.isFinite(merged.backdropOpacity)) out.backdropOpacity = Math.max(0, Math.min(1, merged.backdropOpacity));
  if (typeof merged.backdropRadius === 'number' && Number.isFinite(merged.backdropRadius)) out.backdropRadius = Math.max(0, Math.min(48, merged.backdropRadius));
  if (typeof merged.backdropPadding === 'number' && Number.isFinite(merged.backdropPadding)) out.backdropPadding = Math.max(4, Math.min(48, merged.backdropPadding));
  if (
    merged.backdropScrim === 'none' ||
    merged.backdropScrim === 'bottom_soft' ||
    merged.backdropScrim === 'top_soft' ||
    merged.backdropScrim === 'radial_soft'
  ) {
    out.backdropScrim = merged.backdropScrim;
  }
  if (typeof merged.backdropScrimOpacity === 'number' && Number.isFinite(merged.backdropScrimOpacity)) {
    out.backdropScrimOpacity = Math.max(0, Math.min(1, merged.backdropScrimOpacity));
  }
  if (typeof merged.backdropScrimColor === 'string') out.backdropScrimColor = merged.backdropScrimColor;
  if (typeof merged.backdropScrimHeight === 'number' && Number.isFinite(merged.backdropScrimHeight)) {
    out.backdropScrimHeight = Math.max(0.15, Math.min(0.85, merged.backdropScrimHeight));
  }
  return out;
}

function requestCanvasCapture(
  timeMs?: number,
  options?: { skipPng?: boolean }
): Promise<{
  dataUrl: string;
  width: number;
  height: number;
  blank?: boolean;
  exposure?: ExposureStats | null;
} | null> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, 3500);
    window.dispatchEvent(
      new CustomEvent('shutdacut:mcp-capture-frame', {
        detail: {
          timeMs,
          skipPng: options?.skipPng,
          resolve: (
            val: {
              dataUrl: string;
              width: number;
              height: number;
              blank?: boolean;
              exposure?: ExposureStats | null;
            } | null
          ) => {
            if (!settled) {
              settled = true;
              window.clearTimeout(timer);
              resolve(val);
            }
          },
        },
      })
    );
  });
}

async function executeMcpMethod(
  method: string,
  p: Record<string, unknown>
): Promise<{ data: unknown; summary?: string }> {
  const s = useEditorStore.getState();

  const assertTrack = (id: string) => {
    const track = s.tracks.find(t => t.id === id);
    if (!track) throw new Error(`Track not found: ${id}`);
    if (track.locked) throw new Error(`Track ${track.shortLabel} is locked`);
  };
  const assertEditable = (id: string, destination?: unknown) => {
    const clip = s.clips.find(c => c.id === id);
    if (!clip) throw new Error(`Clip not found: ${id}`);
    assertTrack(clip.trackId);
    if (typeof destination === 'string') assertTrack(destination);
  };
  switch (method) {
    case 'get_studio_status': {
      const ws = window.shutdacut ? await window.shutdacut.getWorkspaceInfo() : null;
      return {
        data: {
          appView: s.appView,
          projectName: s.projectName,
          currentProjectPath: s.currentProjectPath,
          aspectRatio: s.aspectRatio,
          fps: s.fps,
          clipCount: s.clips.length,
          assetCount: s.assets.length,
          durationMs: s.getTimelineDurationMs(),
          playheadMs: Math.round(getPlayheadMs()),
          capabilities: s.capabilities,
          appearance: {
            theme: s.theme,
            iconPack: s.iconPack,
            layoutMode: s.layoutMode,
            cornerStyle: s.cornerStyle,
          },
          workspace: ws,
        },
        summary: `${s.appView} · ${s.projectName} (${s.clips.length} clips)`,
      };
    }

    case 'get_timeline_state': {
      const validFlags: ReadonlySet<string> = new Set(['remove', 'replace', 'ai_edit', 'review', 'keep']);
      const flagType =
        typeof p.flagType === 'string' && validFlags.has(p.flagType) ? (p.flagType as ReviewFlagType) : undefined;
      const state = summarizeTimeline({
        includeAssets: p.includeAssets !== false,
        includeClips: p.includeClips !== false,
        includeMarkers: p.includeMarkers !== false,
        trackId: typeof p.trackId === 'string' && p.trackId ? p.trackId : undefined,
        clipIds: Array.isArray(p.clipIds) ? p.clipIds.filter((x): x is string => typeof x === 'string') : undefined,
        startMs: typeof p.startMs === 'number' && Number.isFinite(p.startMs) ? Math.max(0, p.startMs) : undefined,
        endMs: typeof p.endMs === 'number' && Number.isFinite(p.endMs) ? Math.max(0, p.endMs) : undefined,
        flaggedOnly: p.flaggedOnly === true,
        flagType,
      });
      return { data: state, summary: `${state.clipCount} clips · ${(state.durationMs / 1000).toFixed(1)}s` };
    }

    case 'rename_project': {
      const name = typeof p.name === 'string' ? p.name.trim() : '';
      if (!name) throw new Error('name is required');
      s.setProjectName(name);
      s.pushToast(`MCP: Renamed project to "${name}"`, 'info');
      return {
        data: {
          projectName: name,
          ...compactMeta(),
          ...(shouldReturnTimeline(p, false) ? { timeline: summarizeTimeline() } : {}),
        },
        summary: `Renamed project to "${name}"`,
      };
    }

    case 'clear_timeline': {
      const trackIds = Array.isArray(p.trackIds)
        ? p.trackIds.filter((x): x is string => typeof x === 'string' && x.length > 0)
        : undefined;
      if (trackIds) {
        for (const tid of trackIds) assertTrack(tid);
      } else {
        for (const tr of s.tracks) {
          if (tr.locked && s.clips.some((c) => c.trackId === tr.id)) {
            throw new Error(`Track ${tr.shortLabel} is locked`);
          }
        }
      }
      const res = s.clearTimeline({
        trackIds,
        clearMarkers: Boolean(p.clearMarkers),
        clearAssets: Boolean(p.clearAssets),
      });
      s.pushToast(`MCP: Cleared ${res.removedClips} clip(s)`, 'info');
      return {
        data: {
          ...res,
          ...compactMeta(),
          ...(shouldReturnTimeline(p, false) ? { timeline: summarizeTimeline() } : {}),
        },
        summary: `Cleared ${res.removedClips} clip(s)`,
      };
    }

    case 'create_project': {
      const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'AI Studio Cut';
      const aspectRatio = (['16:9', '9:16', '1:1', '4:5'].includes(String(p.aspectRatio))
        ? String(p.aspectRatio)
        : '16:9') as AspectRatioId;
      const fps = Number(p.fps) === 60 ? 60 : 30;
      s.startNewProject(name, aspectRatio, fps);
      s.pushToast(`MCP: Created "${name}" (${aspectRatio} · ${fps}fps)`, 'success');
      return {
        data: summarizeTimeline(),
        summary: `Created "${name}" (${aspectRatio} · ${fps}fps)`,
      };
    }

    case 'open_project': {
      const filePath = typeof p.filePath === 'string' ? p.filePath.trim() : '';
      if (!filePath || !window.shutdacut) throw new Error('filePath is required');
      const res = await window.shutdacut.openProjectFile(filePath);
      if (!res || !s.loadProjectJson(res.json)) {
        throw new Error(`Could not open project at: ${filePath}`);
      }
      s.setCurrentProjectPath(res.filePath);
      s.setAppView('editor');
      s.setLastSavedText('Opened via MCP');
      s.pushToast(`MCP: Opened ${res.filePath.split(/[\\/]/).pop()}`, 'success');
      return {
        data: summarizeTimeline(),
        summary: `Opened ${res.filePath.split(/[\\/]/).pop()}`,
      };
    }

    case 'save_project': {
      if (!window.shutdacut) throw new Error('Electron bridge unavailable');
      const explicitPath = typeof p.filePath === 'string' && p.filePath.trim() ? p.filePath.trim() : undefined;
      const payload = JSON.stringify(s.getProjectPayload(), null, 2);
      const savedPath = await window.shutdacut.saveProjectDirect(
        payload,
        s.projectName,
        explicitPath || s.currentProjectPath || undefined
      );
      s.setCurrentProjectPath(savedPath);
      s.setLastSavedText('Saved via MCP');
      s.pushToast(`MCP: Saved project to ${savedPath.split(/[\\/]/).pop()}`, 'success');
      return { data: { savedPath }, summary: `Saved ${savedPath.split(/[\\/]/).pop()}` };
    }

    case 'import_media': {
      if (!window.shutdacut) throw new Error('Electron bridge unavailable');
      const paths = Array.isArray(p.filePaths)
        ? p.filePaths.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : typeof p.filePath === 'string' && p.filePath.trim()
          ? [p.filePath.trim()]
          : [];
      if (paths.length === 0) throw new Error('Provide filePaths (array of local media file paths)');
      if (s.appView === 'hub') s.setAppView('editor');

      const probed = [];
      const lightweight = paths.length > 12;
      for (const fp of paths) {
        const asset = await window.shutdacut.probeMediaFile(fp, { lightweight });
        probed.push(asset);
      }
      useEditorStore.getState().addAssets(probed);

      const addToTimeline = p.addToTimeline !== false;
      const preferredTrackId = typeof p.trackId === 'string' ? p.trackId : undefined;
      let cursorMs = typeof p.startMs === 'number' ? Math.max(0, p.startMs) : undefined;
      if (addToTimeline) {
        for (const asset of probed) {
          useEditorStore.getState().addAssetToTimeline(asset.id, preferredTrackId, cursorMs);
          if (cursorMs !== undefined) cursorMs += asset.durationMs;
        }
      }
      useEditorStore.getState().pushToast(`MCP: Imported ${probed.length} media file(s)`, 'success');
      return {
        data: {
          importedAssets: probed.map((a) => ({
            id: a.id,
            name: a.name,
            kind: a.kind,
            durationMs: a.durationMs,
            width: a.width,
            height: a.height,
          })),
          ...compactMeta(),
          ...(shouldReturnTimeline(p, true) ? { timeline: summarizeTimeline() } : {}),
        },
        summary: `Imported ${probed.length} file(s)${addToTimeline ? ' onto timeline' : ''}`,
      };
    }

    case 'load_sample_kit': {
      if (!window.shutdacut) throw new Error('Electron bridge unavailable');
      if (s.appView === 'hub') s.startNewProject('MCP Sample Studio', '16:9', 30);
      const samples = await window.shutdacut.generateSampleMedia();
      const st = useEditorStore.getState();
      st.addAssets(samples);
      const hook = samples.find((m) => m.name.includes('Hook'));
      const broll = samples.find((m) => m.name.includes('Broll'));
      const beat = samples.find((m) => m.kind === 'audio');
      if (hook) st.addAssetToTimeline(hook.id, 'track-v1', 0);
      if (broll) st.addAssetToTimeline(broll.id, 'track-v2', 2400);
      if (beat) st.addAssetToTimeline(beat.id, 'track-a2', 0);
      st.addTextClip('Built with ShutDaCut MCP.', 'minimal', 400, 2600);
      st.pushToast('MCP: Loaded sample reel kit', 'success');
      return { data: summarizeTimeline(), summary: 'Loaded sample kit on timeline' };
    }

    case 'add_clip_to_timeline': {
      const assetId = typeof p.assetId === 'string' ? p.assetId : '';
      if (!assetId) throw new Error('assetId is required');
      if (s.appView === 'hub') s.setAppView('editor');
      const trackId = typeof p.trackId === 'string' ? p.trackId : undefined;
      const startMs = typeof p.startMs === 'number' ? Math.max(0, p.startMs) : undefined;
      const beforeIds = new Set(useEditorStore.getState().clips.map((c) => c.id));
      const asset = s.assets.find((a) => a.id === assetId);
      if (!asset) throw new Error('Asset not found');
      assertTrack(trackId || (asset.kind === 'audio' ? 'track-a2' : asset.kind === 'image' ? 'track-v2' : 'track-v1'));
      s.addAssetToTimeline(assetId, trackId, startMs);
      const afterClips = useEditorStore.getState().clips;
      const added = afterClips.find((c) => !beforeIds.has(c.id));
      if (added) {
        const patch: Partial<TimelineClip> = {};
        const spd = typeof p.speed === 'number' ? Math.max(0.25, Math.min(8, p.speed)) : added.speed;
        if (typeof p.speed === 'number') patch.speed = spd;
        if (typeof p.pitchLock === 'boolean') patch.pitchLock = p.pitchLock;
        if (typeof p.speedCurve === 'string' && VALID_SPEED_CURVES.has(p.speedCurve)) {
          patch.speedCurve = p.speedCurve as SpeedCurveId;
        }
        if (p.speedCurvePoints !== undefined) {
          patch.speedCurvePoints = normalizeSpeedCurvePoints(p.speedCurvePoints);
          if (!patch.speedCurve) patch.speedCurve = 'custom';
        }
        if (typeof p.smoothSlowMo === 'boolean') patch.smoothSlowMo = p.smoothSlowMo;
        if (typeof p.volume === 'number') patch.volume = Math.max(0, Math.min(2, p.volume));
        if (typeof p.muted === 'boolean') patch.muted = p.muted;
        if (typeof p.fadeInMs === 'number') patch.fadeInMs = Math.max(0, Math.round(p.fadeInMs));
        if (typeof p.fadeOutMs === 'number') patch.fadeOutMs = Math.max(0, Math.round(p.fadeOutMs));
        if (typeof p.name === 'string' && p.name.trim()) patch.name = p.name.trim();
        if (typeof p.sourceInMs === 'number') {
          patch.sourceStartMs = Math.max(0, Math.round(p.sourceInMs));
        }
        if (typeof p.sourceOutMs === 'number') {
          const srcIn = typeof p.sourceInMs === 'number' ? Math.max(0, Math.round(p.sourceInMs)) : added.sourceStartMs;
          const srcSpan = Math.max(50, Math.round(p.sourceOutMs) - srcIn);
          patch.durationMs = Math.max(50, Math.round(srcSpan / spd));
        } else if (typeof p.durationMs === 'number') {
          patch.durationMs = Math.max(50, Math.round(p.durationMs));
        }
        if (Object.keys(patch).length > 0) {
          useEditorStore.getState().updateClip(added.id, patch, false);
        }
        if (p.transform && typeof p.transform === 'object') {
          useEditorStore.getState().updateClipTransform(added.id, p.transform as Partial<ClipTransform>);
        }
      }
      const finalClip = added ? useEditorStore.getState().clips.find((c) => c.id === added.id) : undefined;
      if (!shouldReturnTimeline(p, true)) {
        return {
          data: {
            clipId: finalClip?.id,
            clip: finalClip ? summarizeClip(finalClip) : undefined,
            ...compactMeta(),
          },
          summary: `Added asset ${assetId} to timeline`,
        };
      }
      return { data: summarizeTimeline(), summary: `Added asset ${assetId} to timeline` };
    }

    case 'batch_add_clips': {
      const rawClips = Array.isArray(p.clips) ? (p.clips as Record<string, unknown>[]) : [];
      if (rawClips.length === 0) throw new Error('clips array is required and must not be empty');
      if (s.appView === 'hub') s.setAppView('editor');

      const preparedSpecs: Parameters<typeof s.addClipsBatch>[0] = [];
      for (let i = 0; i < rawClips.length; i++) {
        const item = rawClips[i];
        const assetId = typeof item.assetId === 'string' ? item.assetId : '';
        if (!assetId) throw new Error(`clips[${i}].assetId is required`);
        const asset = s.assets.find((a) => a.id === assetId);
        if (!asset) throw new Error(`Asset not found at clips[${i}]: ${assetId}`);
        const speed = typeof item.speed === 'number' ? Math.max(0.25, Math.min(8, item.speed)) : 1;
        const sourceStartMs = typeof item.sourceInMs === 'number' ? Math.max(0, Math.round(item.sourceInMs)) : 0;
        let durationMs: number | undefined;
        if (typeof item.sourceOutMs === 'number') {
          const srcSpan = Math.max(50, Math.round(item.sourceOutMs) - sourceStartMs);
          durationMs = Math.max(50, Math.round(srcSpan / speed));
        } else if (typeof item.durationMs === 'number') {
          durationMs = Math.max(50, Math.round(item.durationMs));
        }
        const effectiveDur = durationMs ?? Math.max(50, Math.round(Math.max(50, asset.durationMs - sourceStartMs) / speed));
        const speedCurvePoints =
          item.speedCurvePoints !== undefined ? normalizeSpeedCurvePoints(item.speedCurvePoints) : undefined;
        const speedCurve =
          typeof item.speedCurve === 'string' && VALID_SPEED_CURVES.has(item.speedCurve)
            ? (item.speedCurve as SpeedCurveId)
            : speedCurvePoints
              ? ('custom' as SpeedCurveId)
              : undefined;
        const color =
          item.color && typeof item.color === 'object'
            ? await prepareColorPatch(item.color as Record<string, unknown>)
            : undefined;
        const keyframes =
          item.keyframes && typeof item.keyframes === 'object'
            ? normalizeKeyframesInput(item.keyframes as Record<string, unknown>, effectiveDur)
            : undefined;
        const transitionIn =
          item.transitionIn && typeof item.transitionIn === 'object'
            ? {
                type: String((item.transitionIn as Record<string, unknown>).type || 'dissolve') as TransitionTypeId,
                durationMs: Number((item.transitionIn as Record<string, unknown>).durationMs ?? 500),
              }
            : undefined;

        preparedSpecs.push({
          assetId,
          trackId: typeof item.trackId === 'string' ? item.trackId : undefined,
          startMs: typeof item.startMs === 'number' ? Math.max(0, Math.round(item.startMs)) : undefined,
          sourceStartMs,
          durationMs,
          speed,
          pitchLock: typeof item.pitchLock === 'boolean' ? item.pitchLock : undefined,
          speedCurve,
          speedCurvePoints,
          smoothSlowMo: typeof item.smoothSlowMo === 'boolean' ? item.smoothSlowMo : undefined,
          volume: typeof item.volume === 'number' ? item.volume : undefined,
          muted: typeof item.muted === 'boolean' ? item.muted : undefined,
          disabled: typeof item.disabled === 'boolean' ? item.disabled : undefined,
          fadeInMs: typeof item.fadeInMs === 'number' ? item.fadeInMs : undefined,
          fadeOutMs: typeof item.fadeOutMs === 'number' ? item.fadeOutMs : undefined,
          name: typeof item.name === 'string' ? item.name : undefined,
          transform: item.transform && typeof item.transform === 'object' ? (item.transform as Partial<ClipTransform>) : undefined,
          color,
          videoFx: item.videoFx && typeof item.videoFx === 'object' ? (item.videoFx as Partial<ClipVideoFx>) : undefined,
          audioFx: item.audioFx && typeof item.audioFx === 'object' ? (item.audioFx as Partial<ClipAudioFx>) : undefined,
          transitionIn,
          animation: item.animation && typeof item.animation === 'object' ? (item.animation as Partial<ClipAnimation>) : undefined,
          keyframes,
          mask: item.mask && typeof item.mask === 'object' ? (item.mask as Partial<ClipMask>) : undefined,
          chromaKey: item.chromaKey && typeof item.chromaKey === 'object' ? (item.chromaKey as Partial<ClipChromaKey>) : undefined,
        });
      }

      const added = useEditorStore.getState().addClipsBatch(preparedSpecs);
      useEditorStore.getState().pushToast(`MCP: Added ${added.length} clip(s) in batch`, 'success');
      return {
        data: {
          addedCount: added.length,
          clips: added.map((c) => ({
            id: c.id,
            name: c.name,
            assetId: c.assetId,
            trackId: c.trackId,
            startMs: c.timelineStartMs,
            durationMs: c.durationMs,
            endMs: c.timelineStartMs + c.durationMs,
            speed: c.speed,
          })),
          ...compactMeta(),
          ...(shouldReturnTimeline(p, false) ? { timeline: summarizeTimeline() } : {}),
        },
        summary: `Batch added ${added.length} clip(s)`,
      };
    }

    case 'edit_clip': {
      const clipId = typeof p.clipId === 'string' ? p.clipId : s.selectedClipId || '';
      const target = s.clips.find((c) => c.id === clipId);
      if (!target) throw new Error(`Clip not found: ${clipId || '(none selected)'}`);

      assertEditable(target.id, p.trackId);
      const titleId = target.textStyle?.titleTemplate;
      const engine = titleId ? getTitleTemplate(titleId).engine : undefined;
      if (typeof p.wrapHeadline === 'boolean' && (!engine || !supportsTitleWrapping(engine))) {
        throw new Error('Headline wrapping is unavailable for this clip.');
      }
      if (typeof p.accentHeadline === 'boolean' && (!engine || !supportsTitleWordAccent(engine))) {
        throw new Error('Word accents are unavailable for this clip.');
      }

      const speedCurvePoints =
        p.speedCurvePoints !== undefined ? normalizeSpeedCurvePoints(p.speedCurvePoints) : undefined;
      const clipPatch: Partial<TimelineClip> = {};
      if (typeof p.assetId === 'string' && p.assetId.trim()) {
        if (target.kind === 'text' || target.kind === 'adjustment') {
          throw new Error(`Cannot swap media asset on a ${target.kind} clip (${target.name})`);
        }
        const nextAsset = s.assets.find((a) => a.id === p.assetId);
        if (!nextAsset) throw new Error(`Asset not found: ${p.assetId}`);
        const targetIsAudio = target.kind === 'audio';
        const assetIsAudio = nextAsset.kind === 'audio';
        if (targetIsAudio !== assetIsAudio) {
          throw new Error(`Incompatible asset kind "${nextAsset.kind}" for ${target.kind} clip "${target.name}"`);
        }
        clipPatch.assetId = nextAsset.id;
        clipPatch.kind = nextAsset.kind;
        clipPatch.sourceDurationMs = nextAsset.durationMs;
        if (typeof p.sourceInMs !== 'number' && nextAsset.kind !== 'image') {
          const maxStart = Math.max(0, nextAsset.durationMs - 50);
          if (target.sourceStartMs > maxStart) {
            clipPatch.sourceStartMs = 0;
          }
        }
      }
      const nextSpeed = typeof p.speed === 'number' ? Math.max(0.25, Math.min(8, p.speed)) : target.speed;
      if (typeof p.speed === 'number') clipPatch.speed = nextSpeed;
      if (typeof p.pitchLock === 'boolean') clipPatch.pitchLock = p.pitchLock;
      if (typeof p.speedCurve === 'string') {
        if (!VALID_SPEED_CURVES.has(p.speedCurve)) throw new Error(`Invalid speedCurve: ${p.speedCurve}`);
        clipPatch.speedCurve = p.speedCurve as SpeedCurveId;
      }
      if (speedCurvePoints) {
        clipPatch.speedCurvePoints = speedCurvePoints;
        if (!clipPatch.speedCurve) clipPatch.speedCurve = 'custom';
      }
      if (typeof p.smoothSlowMo === 'boolean') clipPatch.smoothSlowMo = p.smoothSlowMo;
      if (typeof p.sourceInMs === 'number') {
        clipPatch.sourceStartMs = Math.max(0, Math.round(p.sourceInMs));
      }
      if (typeof p.sourceOutMs === 'number') {
        const srcIn =
          typeof p.sourceInMs === 'number'
            ? Math.max(0, Math.round(p.sourceInMs))
            : (clipPatch.sourceStartMs ?? target.sourceStartMs);
        const srcSpan = Math.max(50, Math.round(p.sourceOutMs) - srcIn);
        clipPatch.durationMs = Math.max(50, Math.round(srcSpan / nextSpeed));
      } else if (typeof p.durationMs === 'number') {
        clipPatch.durationMs = Math.max(50, Math.round(p.durationMs));
      }
      if (typeof p.volume === 'number') clipPatch.volume = Math.max(0, Math.min(2, p.volume));
      if (typeof p.muted === 'boolean') clipPatch.muted = p.muted;
      if (typeof p.disabled === 'boolean') clipPatch.disabled = p.disabled;
      if (p.reviewFlag === null) {
        clipPatch.reviewFlag = undefined;
        if (p.reviewNote === undefined) clipPatch.reviewNote = undefined;
      } else if (typeof p.reviewFlag === 'string' && ['remove', 'replace', 'ai_edit', 'review', 'keep'].includes(p.reviewFlag)) {
        clipPatch.reviewFlag = p.reviewFlag as ReviewFlagType;
      }
      if (p.reviewNote === null) {
        clipPatch.reviewNote = undefined;
      } else if (typeof p.reviewNote === 'string') {
        clipPatch.reviewNote = p.reviewNote.trim() || undefined;
      }
      if (typeof p.voiceEnhance === 'boolean') clipPatch.voiceEnhance = p.voiceEnhance;
      if (typeof p.fadeInMs === 'number') clipPatch.fadeInMs = Math.max(0, Math.round(p.fadeInMs));
      if (typeof p.fadeOutMs === 'number') clipPatch.fadeOutMs = Math.max(0, Math.round(p.fadeOutMs));
      if (typeof p.name === 'string' && p.name.trim()) clipPatch.name = p.name.trim();
      if (p.animation && typeof p.animation === 'object') {
        clipPatch.animation = { ...(target.animation || {}), ...(p.animation as Partial<ClipAnimation>) };
      }
      if (p.mask && typeof p.mask === 'object') {
        clipPatch.mask = { ...(target.mask || { shape: 'none', x: 0, y: 0, width: 0.65, height: 0.65, feather: 0.08, rotation: 0, invert: false }), ...(p.mask as Partial<ClipMask>) };
        if (clipPatch.mask.mattePath !== target.mask?.mattePath) {
          delete clipPatch.mask.matteMediaUrl;
          clipPatch.mask.matteOffsetMs = (p.mask as Partial<ClipMask>).matteOffsetMs ?? 0;
        }
      }
      if (p.chromaKey && typeof p.chromaKey === 'object') {
        clipPatch.chromaKey = { ...(target.chromaKey || { enabled: false, mode: 'chroma', keyColor: '#00D146', similarity: 0.28, smoothness: 0.12, spillSuppress: 0.55 }), ...(p.chromaKey as Partial<ClipChromaKey>) };
      }

      const effectiveDuration = clipPatch.durationMs ?? target.durationMs;
      if (p.keyframes && typeof p.keyframes === 'object') {
        const kf = normalizeKeyframesInput(p.keyframes as Record<string, unknown>, effectiveDuration);
        clipPatch.keyframes = { ...(target.keyframes || {}), ...kf };
      }

      s.commitHistorySnapshot();

      if (typeof p.startMs === 'number' || typeof p.trackId === 'string') {
        s.moveClip(
          target.id,
          typeof p.startMs === 'number' ? Math.max(0, p.startMs) : target.timelineStartMs,
          typeof p.trackId === 'string' ? p.trackId : target.trackId,
          false
        );
      }

      if (typeof p.sourceOutMs !== 'number' && typeof p.trimLeftStartMs === 'number') {
        s.trimClipLeft(target.id, Math.max(0, p.trimLeftStartMs), false);
      }

      if (Object.keys(clipPatch).length > 0) {
        s.updateClip(target.id, clipPatch, false);
      }

      if (p.transform && typeof p.transform === 'object') {
        s.updateClipTransform(target.id, p.transform as Partial<ClipTransform>);
      }
      if (p.audioFx && typeof p.audioFx === 'object') {
        s.updateClipAudioFx(target.id, p.audioFx as Partial<ClipAudioFx>);
      }
      const textPatch = extractTextStylePatch(p);
      if (Object.keys(textPatch).length > 0) {
        s.updateClipTextStyle(target.id, textPatch);
      }

      s.selectClip(target.id, 'replace');
      s.pushToast(`MCP: Updated clip "${target.name}"`, 'info');
      const updated = useEditorStore.getState().clips.find((c) => c.id === target.id);
      if (!shouldReturnTimeline(p, true)) {
        return {
          data: {
            clipId: target.id,
            clip: updated ? summarizeClip(updated) : undefined,
            ...compactMeta(),
          },
          summary: `Edited clip "${target.name}"`,
        };
      }
      return { data: summarizeTimeline(), summary: `Edited clip "${target.name}"` };
    }

    case 'add_track': {
      const type = (p.type === 'video' || p.type === 'text' || p.type === 'audio' ? p.type : 'audio') as TrackType;
      const validRoles: TrackRole[] = ['video', 'overlay', 'text', 'dialogue', 'music', 'sfx'];
      const role = typeof p.role === 'string' && validRoles.includes(p.role as TrackRole) ? (p.role as TrackRole) : undefined;
      const name = typeof p.name === 'string' ? p.name : undefined;
      const trackId = s.addTrack(type, role, name);
      return {
        data: {
          trackId,
          ...compactMeta(),
          ...(shouldReturnTimeline(p, true) ? { timeline: summarizeTimeline() } : {}),
        },
        summary: `Added ${role || type} track ${trackId}`,
      };
    }

    case 'update_track': {
      const trackId = typeof p.trackId === 'string' ? p.trackId : '';
      const existing = s.tracks.find((t) => t.id === trackId);
      if (!existing) throw new Error(`Track not found: ${trackId}`);
      const patch: Partial<Track> = {};
      if (typeof p.name === 'string' && p.name.trim()) patch.name = p.name.trim();
      if (typeof p.volume === 'number' && Number.isFinite(p.volume)) patch.volume = Math.max(0, Math.min(2, p.volume));
      if (typeof p.pan === 'number' && Number.isFinite(p.pan)) patch.pan = Math.max(-1, Math.min(1, p.pan));
      if (typeof p.muted === 'boolean') patch.muted = p.muted;
      if (typeof p.solo === 'boolean') patch.solo = p.solo;
      if (typeof p.hidden === 'boolean') patch.hidden = p.hidden;
      if (typeof p.locked === 'boolean') patch.locked = p.locked;
      if (typeof p.autoDuck === 'boolean') patch.autoDuck = p.autoDuck;
      if (typeof p.duckAmountDb === 'number' && Number.isFinite(p.duckAmountDb)) {
        patch.duckAmountDb = Math.max(-36, Math.min(0, p.duckAmountDb));
      }
      if (typeof p.color === 'string' && p.color.trim()) patch.color = p.color.trim();
      s.updateTrack(trackId, patch, true);
      const nextTrack = useEditorStore.getState().tracks.find((t) => t.id === trackId);
      return {
        data: {
          track: nextTrack,
          ...compactMeta(),
          ...(shouldReturnTimeline(p, false) ? { timeline: summarizeTimeline() } : {}),
        },
        summary: `Updated track ${existing.shortLabel}`,
      };
    }

    case 'remove_track': {
      const trackId = typeof p.trackId === 'string' ? p.trackId : '';
      if (!trackId) throw new Error('trackId is required');
      assertTrack(trackId);
      s.removeTrack(trackId);
      if (useEditorStore.getState().tracks.some((t) => t.id === trackId)) throw new Error('This track cannot be removed');
      if (!shouldReturnTimeline(p, true)) {
        return { data: { removedTrackId: trackId, ...compactMeta() }, summary: `Removed track ${trackId}` };
      }
      return { data: summarizeTimeline(), summary: `Removed track ${trackId}` };
    }

    case 'reorder_tracks': {
      const fromIndex = typeof p.fromIndex === 'number' ? Math.round(p.fromIndex) : -1;
      const toIndex = typeof p.toIndex === 'number' ? Math.round(p.toIndex) : -1;
      if (fromIndex < 0 || toIndex < 0) throw new Error('fromIndex and toIndex are required');
      s.reorderTracks(fromIndex, toIndex);
      if (!shouldReturnTimeline(p, true)) {
        return {
          data: {
            tracks: useEditorStore.getState().tracks.map((t, idx) => ({ index: idx, id: t.id, shortLabel: t.shortLabel, name: t.name })),
            ...compactMeta(),
          },
          summary: `Reordered track ${fromIndex} → ${toIndex}`,
        };
      }
      return { data: summarizeTimeline(), summary: `Reordered track ${fromIndex} → ${toIndex}` };
    }

    case 'analyze_audio': {
      if (!window.shutdacut) throw new Error('Electron bridge unavailable');
      const clipId =
        typeof p.clipId === 'string' && p.clipId
          ? p.clipId
          : s.selectedClipId || s.clips.find((c) => c.kind === 'audio' || c.kind === 'video')?.id || '';
      const clip = s.clips.find((c) => c.id === clipId);
      if (!clip || !clip.assetId) throw new Error('Audio or video clip not found');
      const asset = s.assets.find((a) => a.id === clip.assetId);
      if (!asset) throw new Error('Media asset not found');

      const detectBoundaries = Boolean(p.detectBoundaries);
      const [beats, silence, boundaryRes] = await Promise.all([
        window.shutdacut.detectBeats({
          filePath: asset.filePath,
          startSec: clip.sourceStartMs / 1000,
          durationSec: (clip.durationMs * clip.speed) / 1000,
          sensitivity: typeof p.sensitivity === 'number' ? p.sensitivity : 0.55,
        }),
        window.shutdacut.detectSilence(asset.filePath, {
          thresholdDb: typeof p.thresholdDb === 'number' ? p.thresholdDb : -35,
          minSilenceMs: typeof p.minSilenceMs === 'number' ? p.minSilenceMs : 500,
          paddingMs: 100,
        }),
        detectBoundaries && window.shutdacut.detectAudioBoundaries
          ? window.shutdacut.detectAudioBoundaries({
              filePath: asset.filePath,
              startSec: clip.sourceStartMs / 1000,
              durationSec: (clip.durationMs * clip.speed) / 1000,
              minGapSec: typeof p.minBoundaryGapSec === 'number' ? p.minBoundaryGapSec : 15,
              dipThresholdDb: typeof p.boundaryDipDb === 'number' ? p.boundaryDipDb : 11,
            })
          : Promise.resolve(null),
      ]);

      if (!beats.ok) throw new Error(beats.error || 'Beat analysis failed');
      const at = (ms: number) => Math.round(clip.timelineStartMs + timelineOffsetMs(clip, ms));
      const span = clip.durationMs * clip.speed;
      const beatTimesMs = beats.beatTimesMs.filter(t => t >= 0 && t < span).map(at);
      const downbeatTimesMs = beatTimesMs.filter((_, idx) => idx % 4 === 0);
      const bpm = Math.round(beats.bpm * clip.speed);
      const silenceRanges = silence.ranges.map(r => ({
        startMs: at(Math.max(0, r.startMs - clip.sourceStartMs)),
        endMs: at(Math.min(span, r.endMs - clip.sourceStartMs)),
      })).filter(r => r.endMs > r.startMs);
      const totalSilentMs = silenceRanges.reduce((sum, r) => sum + r.endMs - r.startMs, 0);
      const songBoundaries = boundaryRes?.ok
        ? boundaryRes.boundaries.map((b) => ({
            ...b,
            timelineMs: at(b.timeMs),
            sourceMs: Math.round(clip.sourceStartMs + b.timeMs),
          }))
        : undefined;
      const peaks = asset.waveformPeaks || [];
      const bucketCount = Math.min(32, peaks.length);
      const loudnessCurve: Array<{ timeMs: number; level: number }> = [];
      for (let i = 0; i < bucketCount; i++) {
        const local = (i / bucketCount) * clip.durationMs;
        const source = clip.sourceStartMs + sourceOffsetMs(clip, local);
        const idx = Math.min(peaks.length - 1, Math.floor(source * peaks.length / Math.max(1, asset.durationMs)));
        loudnessCurve.push({ timeMs: Math.round(clip.timelineStartMs + local), level: Number(peaks[idx].toFixed(3)) });
      }
      return {
        data: {
          clipId: clip.id, bpm, beatCount: beatTimesMs.length, beatTimesMs,
          downbeatTimesMs, silenceRanges, totalSilentMs, loudnessCurve,
          ...(songBoundaries ? { songBoundaries } : {}),
        },
        summary: `Analyzed audio: ${bpm} BPM, ${beatTimesMs.length} beats, ${silenceRanges.length} pauses${songBoundaries ? `, ${songBoundaries.length} song boundaries` : ''}`,
      };
    }

    case 'preview_audio_segment': {
      if (!window.shutdacut?.previewAudioSegment) {
        throw new Error('Audio segment preview bridge unavailable');
      }
      const clipId = typeof p.clipId === 'string' && p.clipId ? p.clipId : undefined;
      const assetId = typeof p.assetId === 'string' && p.assetId ? p.assetId : undefined;
      let filePath = typeof p.filePath === 'string' && p.filePath ? p.filePath : '';
      let defaultStartSec = 0;
      if (clipId) {
        const clip = s.clips.find((c) => c.id === clipId);
        if (!clip || !clip.assetId) throw new Error(`Clip not found: ${clipId}`);
        const asset = s.assets.find((a) => a.id === clip.assetId);
        if (!asset) throw new Error(`Asset not found for clip: ${clipId}`);
        filePath = asset.filePath;
        defaultStartSec = clip.sourceStartMs / 1000;
      } else if (assetId) {
        const asset = s.assets.find((a) => a.id === assetId);
        if (!asset) throw new Error(`Asset not found: ${assetId}`);
        filePath = asset.filePath;
      }
      if (!filePath) throw new Error('Provide clipId, assetId, or filePath');
      const startSec =
        typeof p.startMs === 'number' && Number.isFinite(p.startMs)
          ? Math.max(0, p.startMs / 1000)
          : defaultStartSec;
      const durationSec =
        typeof p.durationMs === 'number' && Number.isFinite(p.durationMs)
          ? Math.max(1, Math.min(30, p.durationMs / 1000))
          : 8;
      const res = await window.shutdacut.previewAudioSegment({
        filePath,
        startSec,
        durationSec,
        savePath: typeof p.savePath === 'string' && p.savePath ? p.savePath : undefined,
      });
      if (!res.ok) throw new Error(res.error || 'Failed to extract audio segment');
      return {
        data: res,
        summary: `Auditioned ${res.durationSec.toFixed(1)}s @ ${res.startSec.toFixed(1)}s (Mean ${res.meanDb} dB, Peak ${res.peakDb} dB, Silence ${res.silencePct}%)`,
      };
    }

    case 'add_photo_snap': {
      const clipId = typeof p.clipId === 'string' && p.clipId ? p.clipId : s.selectedClipId || '';
      if (!clipId) throw new Error('clipId is required');
      assertEditable(clipId);
      const res = await s.applyPhotoFreezeSnap(clipId, {
        flashMs: typeof p.flashMs === 'number' ? p.flashMs : undefined,
        kenBurnsIntensity: typeof p.kenBurnsIntensity === 'number' ? p.kenBurnsIntensity : undefined,
        addShutterSfx: p.addShutterSfx !== false,
        borderPx: typeof p.borderPx === 'number' ? p.borderPx : undefined,
      });
      if (!res.ok) throw new Error(res.error || 'Failed to apply Photo Freeze Snap');
      useEditorStore.getState().pushToast('MCP: Applied Wedding Photo Freeze Snap', 'success');
      return {
        data: {
          ...res,
          ...compactMeta(),
          ...(shouldReturnTimeline(p, false) ? { timeline: summarizeTimeline() } : {}),
        },
        summary: `Applied Photo Freeze Snap to ${clipId}${res.sfxClipId ? ` + Shutter SFX (${res.sfxClipId})` : ''}`,
      };
    }

    case 'set_grid_layout': {
      const preset = (
        ['2_side', '2_stack', '3_triptych', '3_grid', '4_grid', 'pip_br', 'pip_tr'].includes(String(p.preset))
          ? String(p.preset)
          : '3_triptych'
      ) as SplitScreenPresetId;
      const clipIds = Array.isArray(p.clipIds)
        ? p.clipIds.filter((x): x is string => typeof x === 'string')
        : [];
      for (const id of clipIds.length ? clipIds : s.selectedClipIds) assertEditable(id);
      if (clipIds.length > 0) {
        s.selectClipIds(clipIds);
      }
      useEditorStore.getState().applySplitScreenLayout(preset, {
        faceAwareBias: p.faceAwareBias !== false,
        borderWidth: typeof p.borderWidth === 'number' ? p.borderWidth : 4,
        borderColor: typeof p.borderColor === 'string' ? p.borderColor : '#0C0D0F',
      });
      if (!shouldReturnTimeline(p, true)) {
        return { data: { preset, ...compactMeta() }, summary: `Applied ${preset} grid layout` };
      }
      return { data: summarizeTimeline(), summary: `Applied ${preset} grid layout` };
    }

    case 'preview_timeline_edits': {
      const data = previewBatch(p);
      if (!s.mcpModalOpen) s.pushToast('Edit preview ready. Open MCP to review the changes.', 'info');
      return { data, summary: `Preview · ${data.changes.length} changes · ${data.skipped.length} skipped` };
    }
    case 'batch_edit_timeline': {
      const data = applyBatch(p);
      const summary = `Batch edited ${data.applied} clips, skipped ${data.skipped.length}`;
      if (data.applied) s.pushToast(summary, 'success');
      return {
        data: {
          ...data,
          ...compactMeta(),
          ...(shouldReturnTimeline(p, true) ? { timeline: summarizeTimeline() } : {}),
        },
        summary,
      };
    }

    case 'split_clip': {
      const timeMs = typeof p.timeMs === 'number' ? Math.max(0, p.timeMs) : getPlayheadMs();
      const clipId = typeof p.clipId === 'string' ? p.clipId : undefined;
      if (clipId) assertEditable(clipId);
      const before = s.clips.length;
      const beforeIds = new Set(s.clips.map((c) => c.id));
      s.setPlayheadMs(timeMs);
      if (clipId) {
        s.splitClipAtTime(clipId, timeMs);
      } else {
        s.splitAtPlayhead();
      }
      const afterClips = useEditorStore.getState().clips;
      if (afterClips.length <= before) throw new Error('No editable clip could be split at that time.');
      s.pushToast(`MCP: Split at ${(timeMs / 1000).toFixed(2)}s`, 'info');
      if (!shouldReturnTimeline(p, true)) {
        const createdIds = afterClips.filter((c) => !beforeIds.has(c.id)).map((c) => c.id);
        return { data: { splitTimeMs: timeMs, createdClipIds: createdIds, ...compactMeta() }, summary: `Split at ${(timeMs / 1000).toFixed(2)}s` };
      }
      return { data: summarizeTimeline(), summary: `Split at ${(timeMs / 1000).toFixed(2)}s` };
    }

    case 'delete_clips': {
      const ids = Array.isArray(p.clipIds)
        ? p.clipIds.filter((x): x is string => typeof x === 'string')
        : typeof p.clipId === 'string'
          ? [p.clipId]
          : [];
      if (ids.length === 0) throw new Error('Provide clipIds to delete');
      const unique = [...new Set(ids)];
      for (const id of unique) assertEditable(id);
      s.selectClipIds(unique);
      s.deleteSelectedClips(Boolean(p.ripple));
      const remaining = new Set(useEditorStore.getState().clips.map((c) => c.id));
      const deleted = unique.filter((id) => !remaining.has(id));
      if (!deleted.length) throw new Error('No clips were deleted.');
      if (!shouldReturnTimeline(p, true)) {
        return { data: { deleted, deletedCount: deleted.length, ...compactMeta() }, summary: `Deleted ${deleted.length} clip(s)` };
      }
      return { data: { ...summarizeTimeline(), deleted }, summary: `Deleted ${deleted.length} clip(s)` };
    }

    case 'remove_silence': {
      if (!window.shutdacut) throw new Error('Electron bridge unavailable');
      const clipId = typeof p.clipId === 'string' ? p.clipId : undefined;
      const target =
        (clipId ? s.clips.find((c) => c.id === clipId) : null) ||
        s.clips.find((c) => c.id === s.selectedClipId && (c.kind === 'video' || c.kind === 'audio')) ||
        s.clips.find((c) => c.kind === 'video' || c.kind === 'audio');
      if (!target || !target.assetId) throw new Error('No video or audio clip found on timeline');
      const asset = s.assets.find((a) => a.id === target.assetId);
      if (!asset || !asset.hasAudio) throw new Error('Selected clip has no audio stream');

      assertEditable(clipId || target.id);
      const thresholdDb = typeof p.thresholdDb === 'number' ? p.thresholdDb : -35;
      const minSilenceMs = typeof p.minSilenceMs === 'number' ? p.minSilenceMs : 550;
      const paddingMs = typeof p.paddingMs === 'number' ? p.paddingMs : 110;
      const res = await window.shutdacut.detectSilence(asset.filePath, {
        thresholdDb,
        minSilenceMs,
        paddingMs,
      });
      if (res.ranges.length === 0) {
        return {
          data: { removedMs: 0, pauseCount: 0, message: `No silent pauses found below ${thresholdDb} dB` },
          summary: 'No silent pauses found',
        };
      }
      const removedMs = useEditorStore.getState().applySilenceCutsToClip(target.id, res.ranges);
      useEditorStore
        .getState()
        .pushToast(`MCP: Removed ${(removedMs / 1000).toFixed(2)}s across ${res.ranges.length} pauses`, 'success');
      return {
        data: { removedMs, pauseCount: res.ranges.length, timeline: summarizeTimeline() },
        summary: `Cut ${(removedMs / 1000).toFixed(2)}s (${res.ranges.length} pauses)`,
      };
    }

    case 'transcribe_and_caption': {
      if (!window.shutdacut) throw new Error('Electron bridge unavailable');
      const clipId = typeof p.clipId === 'string' ? p.clipId : undefined;
      const targets = transcriptionTargets(s.clips, s.assets, clipId ? [clipId] : s.selectedClipIds);
      if (!targets.length) throw new Error('Select clips with audio or provide a valid clipId.');
      const provider = p.provider === 'groq' ? 'groq' : 'local';
      const apiKey = provider === 'groq' ? (await window.shutdacut.getGroqKey()).trim() : undefined;
      if (provider === 'groq' && !apiKey) throw new Error('Set a Groq key or choose local transcription.');

      const mode = p.mode === 'lyrics' ? 'lyrics' : 'speech';
      const model: GroqWhisperModel = p.model === 'whisper-large-v3' || p.model === 'whisper-large-v3-turbo'
        ? p.model : mode === 'lyrics' ? 'whisper-large-v3' : 'whisper-large-v3-turbo';
      const language = typeof p.language === 'string' ? p.language : 'auto';
      const preset = (['hormozi', 'karaoke', 'minimal', 'neon', 'cinema'].includes(String(p.preset))
        ? String(p.preset)
        : mode === 'lyrics'
          ? 'hormozi'
          : 'karaoke') as CaptionPresetId;
      const wordsPerLine = typeof p.wordsPerLine === 'number' ? Math.max(1, Math.min(8, p.wordsPerLine)) : 4;

      const data = await transcribeSelection(targets, { provider, apiKey, model, mode, language, reviewLyrics: p.reviewLyrics !== false }, preset, wordsPerLine);
      if (!data.processed) throw new Error(data.issues.join(' | '));
      const summary = data.processed + '/' + targets.length + ' clips, ' + data.captionCount + ' captions';
      return { data, summary: [summary, ...data.issues, ...data.notices].join(' | ') };
    }

    case 'detect_beats': {
      const clipId = typeof p.clipId === 'string' ? p.clipId : undefined;
      const sensitivity = typeof p.sensitivity === 'number' ? p.sensitivity : 0.55;
      const count = await s.detectBeatsOnClip(clipId, sensitivity);
      return {
        data: { beatMarkerCount: count, markers: useEditorStore.getState().markers },
        summary: `Placed ${count} beat markers`,
      };
    }

    case 'list_title_templates': {
      const category = typeof p.category === 'string' ? p.category.toLowerCase() : 'all';
      const query = typeof p.query === 'string' ? p.query.toLowerCase().trim() : '';
      const limit = typeof p.limit === 'number' ? Math.max(1, Math.min(100, p.limit)) : 30;
      const filtered = TITLE_TEMPLATES.filter((t) => {
        if (category && category !== 'all' && t.category !== category) return false;
        if (query && !`${t.id} ${t.name} ${t.desc} ${t.category}`.toLowerCase().includes(query)) return false;
        return true;
      });
      return {
        data: {
          totalAvailable: TITLE_TEMPLATES.length,
          matched: filtered.length,
          templates: filtered.slice(0, limit).map((t) => ({
            id: t.id,
            name: t.name,
            category: t.category,
            desc: t.desc,
            supportsWordAccent: supportsTitleWordAccent(t.engine),
            supportsWrapping: supportsTitleWrapping(t.engine),
            defaultText: t.defaults.text,
            defaultSubtitle: t.defaults.subtitle,
            defaultDurationMs: t.defaultDurationMs,
          })),
        },
        summary: `${filtered.length} title templates matched`,
      };
    }

    case 'list_fonts': {
      const query = typeof p.query === 'string' ? p.query.toLowerCase().trim() : '';
      const source = typeof p.source === 'string' ? p.source.toLowerCase() : 'all';
      const limit = typeof p.limit === 'number' ? Math.max(1, Math.min(500, Math.round(p.limit))) : 150;
      const raw = window.shutdacut?.listAvailableFonts
        ? await window.shutdacut.listAvailableFonts()
        : {
            bundled: [
              { family: 'Plus Jakarta Sans', source: 'bundled' as const },
              { family: 'Space Grotesk', source: 'bundled' as const },
              { family: 'JetBrains Mono', source: 'bundled' as const },
              { family: 'Inter', source: 'bundled' as const },
            ],
            effectsPack: [],
            system: [],
          };
      const match = (s: string) => !query || s.toLowerCase().includes(query);
      const bundled = source === 'all' || source === 'bundled' ? raw.bundled.filter((f) => match(f.family)) : [];
      const effectsPack =
        source === 'all' || source === 'effects_pack'
          ? raw.effectsPack.filter((f) => match(`${f.family} ${f.name}`))
          : [];
      const system = source === 'all' || source === 'system' ? raw.system.filter((f) => match(f.family)) : [];
      return {
        data: {
          bundledCount: bundled.length,
          effectsPackCount: effectsPack.length,
          systemCount: system.length,
          bundled: bundled.map((f) => f.family),
          effectsPack,
          system: system.slice(0, limit).map((f) => f.family),
        },
        summary: `${bundled.length} bundled · ${effectsPack.length} pack · ${system.length} system fonts`,
      };
    }

    case 'add_title': {
      if (s.appView === 'hub') s.setAppView('editor');
      const startMs = typeof p.startMs === 'number' ? Math.max(0, p.startMs) : getPlayheadMs();
      const durationMs = typeof p.durationMs === 'number' ? Math.max(300, p.durationMs) : undefined;
      const templateId = typeof p.templateId === 'string' && p.templateId.trim() ? p.templateId.trim() : '';
      const trackId = typeof p.trackId === 'string' && p.trackId.trim() ? p.trackId.trim() : undefined;
      const textPatch = extractTextStylePatch(p);

      let createdId = '';
      let summaryLabel = '';
      if (templateId) {
        const exists = TITLE_TEMPLATES.find((t) => t.id === templateId);
        if (!exists) throw new Error(`Unknown title templateId "${templateId}". Call list_title_templates first.`);
        if (typeof textPatch.wrapHeadline === 'boolean' && !supportsTitleWrapping(exists.engine)) {
          throw new Error(`Headline wrapping is unavailable for template "${templateId}".`);
        }
        if (typeof textPatch.accentHeadline === 'boolean' && !supportsTitleWordAccent(exists.engine)) {
          throw new Error(`Word accents are unavailable for template "${templateId}".`);
        }
        createdId = s.addTitleClip(templateId, startMs, trackId);
        if (createdId) {
          if (Object.keys(textPatch).length > 0) {
            useEditorStore.getState().updateClipTextStyle(createdId, textPatch);
          }
          if (durationMs !== undefined) {
            useEditorStore.getState().trimClipRight(createdId, durationMs, false);
          }
          if (p.transform && typeof p.transform === 'object') {
            useEditorStore.getState().updateClipTransform(createdId, p.transform as Partial<ClipTransform>);
          }
        }
        summaryLabel = `Added motion title "${exists.name}"`;
        useEditorStore.getState().pushToast(`MCP: Added "${exists.name}" title`, 'success');
      } else {
        const preset = (['hormozi', 'karaoke', 'minimal', 'neon', 'cinema'].includes(String(p.preset))
          ? String(p.preset)
          : 'hormozi') as CaptionPresetId;
        const text = typeof textPatch.text === 'string' ? textPatch.text : 'New Headline';
        createdId = s.addTextClip(text, preset, startMs, durationMs || 2600, trackId);
        const restStyle = { ...textPatch };
        delete restStyle.text;
        if (createdId && Object.keys(restStyle).length > 0) {
          useEditorStore.getState().updateClipTextStyle(createdId, restStyle);
        }
        if (createdId && p.transform && typeof p.transform === 'object') {
          useEditorStore.getState().updateClipTransform(createdId, p.transform as Partial<ClipTransform>);
        }
        summaryLabel = `Added ${preset} title`;
        useEditorStore.getState().pushToast(`MCP: Added "${text}" title`, 'success');
      }
      const created = useEditorStore.getState().clips.find((c) => c.id === createdId);
      if (!shouldReturnTimeline(p, true)) {
        return {
          data: {
            clipId: createdId,
            clip: created ? summarizeClip(created) : undefined,
            ...compactMeta(),
          },
          summary: summaryLabel,
        };
      }
      return { data: summarizeTimeline(), summary: summaryLabel };
    }

    case 'apply_color_and_fx': {
      if (typeof p.clipId === 'string' && !p.createAdjustmentLayer) assertEditable(p.clipId);
      const preparedColor =
        p.color && typeof p.color === 'object'
          ? await prepareColorPatch(p.color as Record<string, unknown>)
          : undefined;
      const resetClipFinish = p.resetClipFinish === true;
      const clearVideoFx = Array.isArray(p.clearVideoFx)
        ? p.clearVideoFx.filter((k): k is string => typeof k === 'string' && k.length > 0)
        : undefined;
      const videoFxPatch =
        p.videoFx && typeof p.videoFx === 'object' ? (p.videoFx as Partial<ClipVideoFx>) : undefined;

      let createdAdjId: string | undefined;
      if (p.createAdjustmentLayer) {
        const startMs = typeof p.startMs === 'number' ? Math.max(0, p.startMs) : 0;
        const durationMs =
          typeof p.durationMs === 'number'
            ? Math.max(500, p.durationMs)
            : Math.max(3000, s.getTimelineDurationMs());
        const preferredTrackId = typeof p.trackId === 'string' && p.trackId.trim() ? p.trackId.trim() : undefined;
        createdAdjId = s.addAdjustmentLayer(startMs, durationMs, preferredTrackId);
      }

      const st = useEditorStore.getState();
      const clipId = createdAdjId || (typeof p.clipId === 'string' ? p.clipId : st.selectedClipId || undefined);
      const target =
        (clipId ? st.clips.find((c) => c.id === clipId) : null) ||
        st.clips.find((c) => c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment');
      if (!target) throw new Error('No visual clip or adjustment layer found to grade');

      if (st.tracks.find((t) => t.id === target.trackId)?.locked) throw new Error('Target track is locked');
      st.selectClip(target.id, 'replace');
      let pushedHistory = Boolean(createdAdjId);
      if (preparedColor || resetClipFinish) {
        if (!pushedHistory) {
          st.commitHistorySnapshot();
          pushedHistory = true;
        }
        const mergedColor: Partial<ClipColor> = {
          ...(resetClipFinish ? CLIP_FINISH_RESET_COLOR : {}),
          ...(preparedColor || {}),
        };
        st.updateClipColor(target.id, mergedColor);
      }
      if (videoFxPatch || (clearVideoFx && clearVideoFx.length > 0)) {
        if (!pushedHistory) {
          st.commitHistorySnapshot();
          pushedHistory = true;
        }
        st.updateSelectedVideoFx(videoFxPatch || {}, clearVideoFx);
      }
      st.pushToast(`MCP: Applied Color/FX to "${target.name}"`, 'success');
      const finalTarget = useEditorStore.getState().clips.find((c) => c.id === target.id);
      if (!shouldReturnTimeline(p, true)) {
        return {
          data: {
            clipId: target.id,
            trackId: finalTarget?.trackId,
            clip: finalTarget ? summarizeClip(finalTarget) : undefined,
            ...compactMeta(),
          },
          summary: `Graded "${target.name}"`,
        };
      }
      return { data: summarizeTimeline(), summary: `Graded "${target.name}"` };
    }

    case 'batch_apply_color_and_fx': {
      const updates: Array<{
        clipId: string;
        color?: Partial<ClipColor>;
        videoFx?: Partial<ClipVideoFx>;
        clearVideoFx?: string[];
        resetClipFinish?: boolean;
      }> = [];

      if (Array.isArray(p.operations) && p.operations.length > 0) {
        for (const rawOp of p.operations as Record<string, unknown>[]) {
          const cid = typeof rawOp?.clipId === 'string' ? rawOp.clipId : '';
          if (!cid) throw new Error('Each operation in batch_apply_color_and_fx requires clipId');
          assertEditable(cid);
          const color =
            rawOp.color && typeof rawOp.color === 'object'
              ? await prepareColorPatch(rawOp.color as Record<string, unknown>)
              : undefined;
          const videoFx =
            rawOp.videoFx && typeof rawOp.videoFx === 'object'
              ? (rawOp.videoFx as Partial<ClipVideoFx>)
              : undefined;
          const clearVideoFx = Array.isArray(rawOp.clearVideoFx)
            ? rawOp.clearVideoFx.filter((k): k is string => typeof k === 'string' && k.length > 0)
            : undefined;
          const resetClipFinish = rawOp.resetClipFinish === true ? true : undefined;
          updates.push({ clipId: cid, color, videoFx, clearVideoFx, resetClipFinish });
        }
      } else {
        let targetIds: string[] = [];
        if (Array.isArray(p.clipIds) && p.clipIds.length > 0) {
          targetIds = p.clipIds.filter((x): x is string => typeof x === 'string' && x.length > 0);
        } else if (typeof p.trackId === 'string' && p.trackId) {
          assertTrack(p.trackId);
          targetIds = s.clips
            .filter((c) => c.trackId === p.trackId && (c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment'))
            .map((c) => c.id);
        } else {
          throw new Error('Provide operations[], clipIds[], or trackId for batch_apply_color_and_fx');
        }
        if (targetIds.length === 0) throw new Error('No matching visual clips found to grade');
        for (const cid of targetIds) assertEditable(cid);
        const sharedColor =
          p.color && typeof p.color === 'object'
            ? await prepareColorPatch(p.color as Record<string, unknown>)
            : undefined;
        const sharedFx =
          p.videoFx && typeof p.videoFx === 'object' ? (p.videoFx as Partial<ClipVideoFx>) : undefined;
        const sharedClearFx = Array.isArray(p.clearVideoFx)
          ? p.clearVideoFx.filter((k): k is string => typeof k === 'string' && k.length > 0)
          : undefined;
        const sharedResetFinish = p.resetClipFinish === true ? true : undefined;
        if (!sharedColor && !sharedFx && !(sharedClearFx && sharedClearFx.length > 0) && !sharedResetFinish) {
          throw new Error('Provide color, videoFx, clearVideoFx, and/or resetClipFinish to apply');
        }
        for (const cid of targetIds) {
          updates.push({
            clipId: cid,
            color: sharedColor,
            videoFx: sharedFx,
            clearVideoFx: sharedClearFx,
            resetClipFinish: sharedResetFinish,
          });
        }
      }

      const updatedClipIds = useEditorStore.getState().applyColorAndFxBatch(updates);
      useEditorStore.getState().pushToast(`MCP: Graded ${updatedClipIds.length} clip(s) in batch`, 'success');
      return {
        data: {
          updatedCount: updatedClipIds.length,
          updatedClipIds,
          ...compactMeta(),
          ...(shouldReturnTimeline(p, false) ? { timeline: summarizeTimeline() } : {}),
        },
        summary: `Batch graded ${updatedClipIds.length} clip(s)`,
      };
    }

    case 'apply_transition': {
      const clipId = typeof p.clipId === 'string' ? p.clipId : s.selectedClipId || '';
      const target = s.clips.find((c) => c.id === clipId);
      if (!target) throw new Error('Specify a valid clipId for the transition');
      assertEditable(target.id);
      const type = (typeof p.type === 'string' ? p.type : 'dissolve') as TransitionTypeId;
      const durationMs =
        type === 'none'
          ? 0
          : typeof p.durationMs === 'number'
            ? Math.max(100, Math.min(2500, Math.round(p.durationMs)))
            : 500;
      s.selectClip(target.id, 'replace');
      s.setSelectedClipTransition(type, type === 'none' ? 500 : durationMs);
      const label = type === 'none' ? 'Cleared transition' : `Transition ${type} (${durationMs}ms)`;
      s.pushToast(`MCP: ${label}`, 'success');
      if (!shouldReturnTimeline(p, true)) {
        const updated = useEditorStore.getState().clips.find((c) => c.id === target.id);
        return {
          data: {
            clipId: target.id,
            transitionIn: updated?.transitionIn ?? null,
            ...compactMeta(),
          },
          summary: label,
        };
      }
      return { data: summarizeTimeline(), summary: label };
    }

    case 'batch_apply_transition': {
      const updates: Array<{ clipId: string; type: TransitionTypeId; durationMs?: number }> = [];
      if (Array.isArray(p.operations) && p.operations.length > 0) {
        for (const rawOp of p.operations as Record<string, unknown>[]) {
          const cid = typeof rawOp?.clipId === 'string' ? rawOp.clipId : '';
          if (!cid) throw new Error('Each operation in batch_apply_transition requires clipId');
          assertEditable(cid);
          const type = (typeof rawOp.type === 'string' ? rawOp.type : 'dissolve') as TransitionTypeId;
          const durationMs =
            type === 'none'
              ? undefined
              : typeof rawOp.durationMs === 'number'
                ? Math.max(100, Math.min(2500, Math.round(rawOp.durationMs)))
                : 500;
          updates.push({ clipId: cid, type, durationMs });
        }
      } else {
        const type = (typeof p.type === 'string' ? p.type : 'dissolve') as TransitionTypeId;
        const durationMs =
          type === 'none'
            ? undefined
            : typeof p.durationMs === 'number'
              ? Math.max(100, Math.min(2500, Math.round(p.durationMs)))
              : 500;
        let targetClips: TimelineClip[] = [];
        if (Array.isArray(p.clipIds) && p.clipIds.length > 0) {
          const idSet = new Set(p.clipIds.filter((x): x is string => typeof x === 'string'));
          targetClips = s.clips.filter((c) => idSet.has(c.id));
          for (const cid of idSet) assertEditable(cid);
        } else if (typeof p.trackId === 'string' && p.trackId) {
          assertTrack(p.trackId);
          targetClips = s.clips
            .filter((c) => c.trackId === p.trackId && (c.kind === 'video' || c.kind === 'image'))
            .sort((a, b) => a.timelineStartMs - b.timelineStartMs);
          const skipFirst = p.skipFirst !== false;
          if (skipFirst && targetClips.length > 0) {
            targetClips = targetClips.slice(1);
          }
        } else {
          throw new Error('Provide operations[], clipIds[], or trackId for batch_apply_transition');
        }
        for (const c of targetClips) {
          updates.push({ clipId: c.id, type, durationMs });
        }
      }

      const updatedClipIds = useEditorStore.getState().applyTransitionBatch(updates);
      useEditorStore.getState().pushToast(`MCP: Applied transitions to ${updatedClipIds.length} clip(s)`, 'success');
      return {
        data: {
          updatedCount: updatedClipIds.length,
          updatedClipIds,
          ...compactMeta(),
          ...(shouldReturnTimeline(p, false) ? { timeline: summarizeTimeline() } : {}),
        },
        summary: `Batch applied transitions to ${updatedClipIds.length} clip(s)`,
      };
    }

    case 'ripple_delete_range': {
      const startMs = typeof p.startMs === 'number' ? p.startMs : Number.NaN;
      const endMs = typeof p.endMs === 'number' ? p.endMs : Number.NaN;
      const trimSpanningTracks = Array.isArray(p.trimSpanningTracks)
        ? p.trimSpanningTracks.filter((x): x is string => typeof x === 'string' && x.length > 0)
        : undefined;
      const excludeTrackIds = Array.isArray(p.excludeTrackIds)
        ? p.excludeTrackIds.filter((x): x is string => typeof x === 'string' && x.length > 0)
        : undefined;
      const autoTrimActMusic = Boolean(p.autoTrimActMusic);
      const preserveDownstreamMarkers = Boolean(p.preserveDownstreamMarkers);
      const res = s.rippleDeleteRange({
        startMs,
        endMs,
        trimSpanningTracks,
        excludeTrackIds,
        autoTrimActMusic,
        preserveDownstreamMarkers,
      });
      useEditorStore.getState().pushToast(`MCP: Ripple deleted ${(res.cutMs / 1000).toFixed(2)}s range`, 'success');
      return {
        data: {
          startMs: Math.max(0, Math.round(startMs)),
          endMs: Math.round(endMs),
          ...res,
          ...compactMeta(),
          ...(shouldReturnTimeline(p, false) ? { timeline: summarizeTimeline() } : {}),
        },
        summary: `Ripple deleted ${res.cutMs}ms (${res.removedCount} removed, ${res.shiftedCount} shifted, ${res.trimmedCount} trimmed, ${res.splicedCount} spliced)`,
      };
    }

    case 'audit_timeline_health': {
      const trackMap = new Map(s.tracks.map((t, idx) => [t.id, { track: t, order: idx }]));
      const assetMap = new Map(s.assets.map((a) => [a.id, a]));
      const activeClips = s.clips.filter((c) => {
        if (c.disabled) return false;
        const tInfo = trackMap.get(c.trackId);
        if (!tInfo) return false;
        if (tInfo.track.hidden && c.kind !== 'audio') return false;
        return c.durationMs > 30;
      });
      const visualClips = activeClips.filter(
        (c) => c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment'
      );
      const adjClips = visualClips.filter((c) => c.kind === 'adjustment');
      const mediaVisualClips = visualClips.filter((c) => c.kind === 'video' || c.kind === 'image');

      // 1. Double-stacked FX / Looks / LUTs
      const stackedMap = new Map<string, { clipIds: Set<string>; adjIds: Set<string>; reason: string }>();
      const recordStack = (key: string, clipId: string, adjId: string | null, reason: string) => {
        let entry = stackedMap.get(key);
        if (!entry) {
          entry = { clipIds: new Set(), adjIds: new Set(), reason };
          stackedMap.set(key, entry);
        }
        entry.clipIds.add(clipId);
        if (adjId) entry.adjIds.add(adjId);
      };
      const fxKeysToCheck: Array<keyof ClipVideoFx> = [
        'filmGrain',
        'dreamGlow',
        'vhsRetro',
        'oldFilm',
        'lightLeak',
        'halation',
        'prismEdge',
        'anamorphicFlare',
        'rgbSplit',
        'cinemaBars',
      ];
      for (const c of mediaVisualClips) {
        if (c.color?.enabled && c.color.lutPath && c.color.look && c.color.look !== 'none') {
          recordStack(
            'competingLookAndLut',
            c.id,
            null,
            `Clip applies both 3D LUT and built-in look "${c.color.look}" simultaneously`
          );
        }
        const cOrder = trackMap.get(c.trackId)?.order ?? 999;
        for (const adj of adjClips) {
          const adjOrder = trackMap.get(adj.trackId)?.order ?? 999;
          if (adjOrder >= cOrder) continue; // only adjustment layers ABOVE this clip affect it
          const overlaps =
            c.timelineStartMs < adj.timelineStartMs + adj.durationMs &&
            c.timelineStartMs + c.durationMs > adj.timelineStartMs;
          if (!overlaps) continue;
          if (c.color?.enabled && adj.color?.enabled) {
            if (c.color.lutPath && adj.color.lutPath) {
              recordStack('lut3d', c.id, adj.id, '3D LUT stacked on both clip and Adjustment Layer');
            }
            if (c.color.look && c.color.look !== 'none' && (adj.color.lutPath || (adj.color.look && adj.color.look !== 'none'))) {
              recordStack('colorLook', c.id, adj.id, 'Built-in clip look stacked under Adjustment Layer LUT/look');
            }
            if ((c.color.fadedFilm ?? 0) > 0.01 && (adj.color.fadedFilm ?? 0) > 0.01) {
              recordStack('fadedFilm', c.id, adj.id, 'fadedFilm stacked on both clip and Adjustment Layer');
            }
            if ((c.color.vignette ?? 0) > 0.01 && (adj.color.vignette ?? 0) > 0.01) {
              recordStack('vignette', c.id, adj.id, 'vignette stacked on both clip and Adjustment Layer');
            }
            if ((c.color.sharpen ?? 0) > 0.01 && (adj.color.sharpen ?? 0) > 0.01) {
              recordStack('sharpen', c.id, adj.id, 'sharpen stacked on both clip and Adjustment Layer');
            }
          }
          for (const fk of fxKeysToCheck) {
            const cv = Number(c.videoFx?.[fk] ?? 0);
            const av = Number(adj.videoFx?.[fk] ?? 0);
            if (cv > 0.01 && av > 0.01) {
              recordStack(String(fk), c.id, adj.id, `${String(fk)} stacked on both clip and Adjustment Layer`);
            }
          }
        }
      }
      const doubleStackedFx = Array.from(stackedMap.entries()).map(([effect, v]) => ({
        effect,
        clipCount: v.clipIds.size,
        sampleClipIds: Array.from(v.clipIds).slice(0, 8),
        adjustmentClipIds: Array.from(v.adjIds),
        reason: v.reason,
      }));

      // 2. Invalid or overlong transitions
      const invalidOrOverlongTransitions: Array<{
        clipId: string;
        name: string;
        startMs: number;
        type: string;
        durationMs: number;
        clipDurationMs: number;
        reason: string;
      }> = [];
      for (const c of mediaVisualClips) {
        const tr = c.transitionIn;
        if (!tr || tr.type === 'none') continue;
        if (!VALID_TRANSITIONS.has(String(tr.type))) {
          invalidOrOverlongTransitions.push({
            clipId: c.id,
            name: c.name,
            startMs: c.timelineStartMs,
            type: String(tr.type),
            durationMs: tr.durationMs,
            clipDurationMs: c.durationMs,
            reason: `Invalid/legacy transition type "${String(tr.type)}"`,
          });
        } else if (tr.durationMs < 100) {
          invalidOrOverlongTransitions.push({
            clipId: c.id,
            name: c.name,
            startMs: c.timelineStartMs,
            type: tr.type,
            durationMs: tr.durationMs,
            clipDurationMs: c.durationMs,
            reason: `Transition duration ${tr.durationMs}ms is below minimum 100ms`,
          });
        } else if (tr.durationMs > Math.round(c.durationMs * 0.45)) {
          invalidOrOverlongTransitions.push({
            clipId: c.id,
            name: c.name,
            startMs: c.timelineStartMs,
            type: tr.type,
            durationMs: tr.durationMs,
            clipDurationMs: c.durationMs,
            reason: `${tr.durationMs}ms transition exceeds 45% of ${c.durationMs}ms clip duration`,
          });
        }
      }

      // 3. Legacy grid double-scaling (scale < 0.85 alongside boxScaleX/Y < 0.99)
      const legacyGridDoubleScale = mediaVisualClips
        .filter((c) => {
          const bx = c.transform?.boxScaleX;
          const by = c.transform?.boxScaleY;
          const hasBox = (typeof bx === 'number' && bx < 0.99) || (typeof by === 'number' && by < 0.99);
          return hasBox && (c.transform?.scale ?? 1) < 0.85;
        })
        .map((c) => ({
          clipId: c.id,
          name: c.name,
          startMs: c.timelineStartMs,
          scale: c.transform.scale,
          boxScaleX: c.transform.boxScaleX,
          boxScaleY: c.transform.boxScaleY,
          reason: 'Legacy split-screen double-scale (transform.scale < 0.85 combined with boxScaleX/Y)',
        }));

      // 4. Choppy slow-mo without smoothSlowMo
      const minEffectiveFps =
        typeof p.minEffectiveFps === 'number' && p.minEffectiveFps > 0
          ? p.minEffectiveFps
          : Math.min(s.fps || 30, 24);
      const choppySlowMoWithoutOpticalFlow: Array<{
        clipId: string;
        name: string;
        startMs: number;
        speed: number;
        sourceFps: number;
        effectiveFps: number;
        reason: string;
      }> = [];
      for (const c of mediaVisualClips) {
        if (c.kind !== 'video' || c.smoothSlowMo || c.speed >= 0.85) continue;
        const asset = c.assetId ? assetMap.get(c.assetId) : undefined;
        const sourceFps = asset?.fps && asset.fps > 1 ? asset.fps : 30;
        const effectiveFps = Number((sourceFps * c.speed).toFixed(1));
        if (effectiveFps < minEffectiveFps) {
          choppySlowMoWithoutOpticalFlow.push({
            clipId: c.id,
            name: c.name,
            startMs: c.timelineStartMs,
            speed: c.speed,
            sourceFps,
            effectiveFps,
            reason: `${c.speed}x on ${sourceFps}fps source yields ${effectiveFps}fps (< ${minEffectiveFps}fps) without smoothSlowMo`,
          });
        }
      }

      // 5. Unmuted camera video overlapping active music tracks
      const activeMusicClips = activeClips.filter((c) => {
        if (c.kind !== 'audio' || c.muted || c.volume <= 0.01) return false;
        const tInfo = trackMap.get(c.trackId);
        return Boolean(tInfo && !tInfo.track.muted && isMusicTrack(tInfo.track));
      });
      const unmutedVideoOverMusic: Array<{
        clipId: string;
        name: string;
        trackId: string;
        startMs: number;
        volume: number;
        overlappingMusicClipIds: string[];
      }> = [];
      if (activeMusicClips.length > 0) {
        for (const c of mediaVisualClips) {
          if (c.kind !== 'video' || c.muted || c.volume <= 0.01) continue;
          const tInfo = trackMap.get(c.trackId);
          if (tInfo?.track.muted) continue;
          const asset = c.assetId ? assetMap.get(c.assetId) : undefined;
          if (asset && asset.hasAudio === false) continue;
          const overlappingMusicClipIds = activeMusicClips
            .filter(
              (m) =>
                c.timelineStartMs < m.timelineStartMs + m.durationMs &&
                c.timelineStartMs + c.durationMs > m.timelineStartMs
            )
            .map((m) => m.id);
          if (overlappingMusicClipIds.length > 0) {
            unmutedVideoOverMusic.push({
              clipId: c.id,
              name: c.name,
              trackId: c.trackId,
              startMs: c.timelineStartMs,
              volume: c.volume,
              overlappingMusicClipIds,
            });
          }
        }
      }

      // 6. V1 Gaps and Overlaps
      const primaryVideoTrack =
        s.tracks.find((t) => t.id === 'track-v1') ||
        [...s.tracks].reverse().find((t) => t.type === 'video');
      const v1Gaps: Array<{ startMs: number; endMs: number; gapMs: number; betweenClipIds: [string, string] }> = [];
      const v1Overlaps: Array<{ startMs: number; endMs: number; overlapMs: number; clipIds: [string, string] }> = [];
      if (primaryVideoTrack) {
        const v1Clips = activeClips
          .filter((c) => c.trackId === primaryVideoTrack.id && (c.kind === 'video' || c.kind === 'image'))
          .sort((a, b) => a.timelineStartMs - b.timelineStartMs);
        for (let i = 1; i < v1Clips.length; i++) {
          const prev = v1Clips[i - 1];
          const curr = v1Clips[i];
          const prevEnd = prev.timelineStartMs + prev.durationMs;
          const diff = curr.timelineStartMs - prevEnd;
          if (diff > 20) {
            v1Gaps.push({
              startMs: prevEnd,
              endMs: curr.timelineStartMs,
              gapMs: Math.round(diff),
              betweenClipIds: [prev.id, curr.id],
            });
          } else if (diff < -20) {
            v1Overlaps.push({
              startMs: curr.timelineStartMs,
              endMs: prevEnd,
              overlapMs: Math.round(-diff),
              clipIds: [prev.id, curr.id],
            });
          }
        }
      }

      // 7. Review flags
      const flaggedClips = s.clips
        .filter((c) => Boolean(c.reviewFlag))
        .map((c) => ({
          clipId: c.id,
          name: c.name,
          trackId: c.trackId,
          startMs: c.timelineStartMs,
          reviewFlag: c.reviewFlag!,
          ...(c.reviewNote ? { reviewNote: c.reviewNote } : {}),
        }));
      const unresolvedFlagCount = flaggedClips.filter((c) => c.reviewFlag !== 'keep').length;
      const flaggedAssetsCount = s.assets.filter((a) => Boolean(a.reviewFlag)).length;

      // 7b. Contrast-stacking & hot-glow mastering QC warnings (v5)
      const contrastStackingWarnings: Array<{
        clipId: string;
        name: string;
        startMs: number;
        contrast: number;
        shadows: number;
        adjustmentClipId: string;
        reason: string;
      }> = [];
      const hotGlowWarnings: Array<{
        clipId: string;
        name: string;
        startMs: number;
        brightness: number;
        highlights: number;
        dreamGlow: number;
        lightLeak: number;
        reason: string;
      }> = [];
      for (const c of mediaVisualClips) {
        const cOrder = trackMap.get(c.trackId)?.order ?? 999;
        if (c.color?.enabled) {
          const ct = c.color.contrast ?? 0;
          const sh = c.color.shadows ?? 0;
          if (ct > 0.04 || sh < -0.04) {
            for (const adj of adjClips) {
              const adjOrder = trackMap.get(adj.trackId)?.order ?? 999;
              if (adjOrder >= cOrder) continue;
              const overlaps =
                c.timelineStartMs < adj.timelineStartMs + adj.durationMs &&
                c.timelineStartMs + c.durationMs > adj.timelineStartMs;
              if (!overlaps || !adj.color?.enabled) continue;
              const adjHasContrastLook = Boolean(
                adj.color.lutPath ||
                  (adj.color.look && adj.color.look !== 'none') ||
                  (adj.color.contrast ?? 0) > 0.03
              );
              if (adjHasContrastLook) {
                contrastStackingWarnings.push({
                  clipId: c.id,
                  name: c.name,
                  startMs: c.timelineStartMs,
                  contrast: ct,
                  shadows: sh,
                  adjustmentClipId: adj.id,
                  reason: `Per-clip contrast (${ct.toFixed(2)}) / shadows (${sh.toFixed(2)}) stacked under Master LUT/grade "${adj.name}"`,
                });
                break;
              }
            }
          }
        }
        const dg = c.videoFx?.dreamGlow ?? 0;
        const ll = c.videoFx?.lightLeak ?? 0;
        const br = c.color?.enabled ? (c.color.brightness ?? 0) : 0;
        const hi = c.color?.enabled ? (c.color.highlights ?? 0) : 0;
        if ((dg > 0.15 || ll > 0.15) && (br > 0.03 || hi > 0.04)) {
          hotGlowWarnings.push({
            clipId: c.id,
            name: c.name,
            startMs: c.timelineStartMs,
            brightness: br,
            highlights: hi,
            dreamGlow: dg,
            lightLeak: ll,
            reason: `Bloom FX (dreamGlow ${dg.toFixed(2)}, lightLeak ${ll.toFixed(2)}) applied on bright/pushed exposure (brightness ${br.toFixed(2)}, highlights ${hi.toFixed(2)})`,
          });
        }
      }

      // 8. Native Direct3D 11 Hardware GPU render eligibility check
      const hardwareGpuBlockers: Array<{ clipId: string; name: string; reason: string }> = [];
      const masked = activeClips.filter(c => c.kind !== 'audio' && c.mask?.shape === 'matte');
      const paths = [...new Set(masked.map(c => c.mask?.mattePath).filter((p): p is string => Boolean(p)))];
      const offline = new Set(paths.length ? await window.shutdacut?.checkMissingMedia?.(paths) ?? paths : []);
      const missingMattes = masked.filter(c => !c.mask?.mattePath || offline.has(c.mask.mattePath))
        .map(c => ({ clipId: c.id, name: c.name, reason: 'Missing or unverified track matte', path: c.mask?.mattePath }));
      hardwareGpuBlockers.push(...missingMattes);
      for (const c of visualClips) {
        if (c.videoFx?.denoise || c.videoFx?.deflicker) {
          hardwareGpuBlockers.push({ clipId: c.id, name: c.name, reason: 'Temporal CPU denoise/deflicker' });
        }
        if ((c.videoFx?.impactShake ?? 0) > 0.02 || (c.videoFx?.whipBlur ?? 0) > 0.02) {
          hardwareGpuBlockers.push({ clipId: c.id, name: c.name, reason: 'Impact Shake / Whip Blur FX' });
        }
        if (c.kind === 'adjustment') {
          if (c.transform.opacity < 0.99 || (c.fadeInMs || 0) > 30 || (c.fadeOutMs || 0) > 30) {
            hardwareGpuBlockers.push({ clipId: c.id, name: c.name, reason: 'Adjustment Layer opacity/fade' });
          }
          if (c.keyframes?.opacity && c.keyframes.opacity.length > 0) {
            hardwareGpuBlockers.push({ clipId: c.id, name: c.name, reason: 'Adjustment Layer opacity keyframes' });
          }
          if (c.mask && c.mask.shape !== 'none') {
            hardwareGpuBlockers.push({ clipId: c.id, name: c.name, reason: 'Adjustment Layer mask' });
          }
          if (c.transform.blendMode && c.transform.blendMode !== 'normal') {
            hardwareGpuBlockers.push({ clipId: c.id, name: c.name, reason: `Adjustment Layer blendMode "${c.transform.blendMode}"` });
          }
          const tr = c.transform;
          const hasAdjCrop = (tr.cropTop || 0) + (tr.cropBottom || 0) + (tr.cropLeft || 0) + (tr.cropRight || 0) > 0.002;
          const hasAdjSpatialKf = Boolean(
            (c.keyframes?.scale && c.keyframes.scale.length > 0) ||
              (c.keyframes?.x && c.keyframes.x.length > 0) ||
              (c.keyframes?.y && c.keyframes.y.length > 0) ||
              (c.keyframes?.rotation && c.keyframes.rotation.length > 0)
          );
          if (
            Math.abs(tr.scale - 1) > 0.005 ||
            Math.abs(tr.x) > 0.002 ||
            Math.abs(tr.y) > 0.002 ||
            Math.abs(tr.rotation) > 0.1 ||
            Boolean(tr.flipH) ||
            Boolean(tr.flipV) ||
            hasAdjCrop ||
            hasAdjSpatialKf
          ) {
            hardwareGpuBlockers.push({ clipId: c.id, name: c.name, reason: 'Adjustment Layer spatial transform' });
          }
          continue;
        }
        const asset = c.assetId ? assetMap.get(c.assetId) : undefined;
        if (c.loop && c.kind === 'video') {
          hardwareGpuBlockers.push({ clipId: c.id, name: c.name, reason: 'Seamless looping video clip' });
        }
        if (asset?.isHdr) {
          hardwareGpuBlockers.push({ clipId: c.id, name: c.name, reason: 'HDR tone-mapping' });
        }
        if (c.transform.blendMode === 'soft-light') {
          hardwareGpuBlockers.push({ clipId: c.id, name: c.name, reason: 'Soft-Light blend mode' });
        }
        if (c.transitionIn && c.transitionIn.type !== 'none' && c.transitionIn.durationMs > 30) {
          const hasAdjPrev = mediaVisualClips.some(
            (prev) =>
              prev.id !== c.id &&
              prev.trackId === c.trackId &&
              Math.abs(prev.timelineStartMs + prev.durationMs - c.timelineStartMs) <= 80
          );
          if (!hasAdjPrev && !ALPHA_STANDALONE_TRANSITIONS.has(String(c.transitionIn.type))) {
            hardwareGpuBlockers.push({
              clipId: c.id,
              name: c.name,
              reason: `Standalone geometric transition "${c.transitionIn.type}" without adjacent predecessor`,
            });
          }
        }
        if (c.keyframes) {
          const hasNonDefaultEasing = Object.values(c.keyframes).some(
            (pts) => Array.isArray(pts) && pts.some((pt) => pt.easing && pt.easing !== 'easeInOut')
          );
          if (hasNonDefaultEasing) {
            hardwareGpuBlockers.push({ clipId: c.id, name: c.name, reason: 'Custom keyframe easing (non-easeInOut)' });
          }
        }
      }
      for (const tc of activeClips) {
        if (tc.kind !== 'text') continue;
        const st = tc.textStyle;
        if (st?.titleTemplate || isRichLyricPreset(st?.preset)) continue;
        const hasTextAnim = Boolean(
          tc.animation &&
            ((tc.animation.inType && tc.animation.inType !== 'none') ||
              (tc.animation.outType && tc.animation.outType !== 'none') ||
              (tc.animation.comboType && tc.animation.comboType !== 'none'))
        );
        const hasTextKf = Boolean(
          tc.keyframes && Object.values(tc.keyframes).some((pts) => Array.isArray(pts) && pts.length > 0)
        );
        if (
          Math.abs(tc.transform.rotation || 0) > 0.1 ||
          (tc.transform.opacity ?? 1) < 0.99 ||
          hasTextAnim ||
          hasTextKf ||
          (st &&
            (st.backdropEnabled ||
              st.gradientText ||
              (st.strokeWidth ?? 0) > 0.2 ||
              st.shadowBlur !== undefined ||
              st.shadowOpacity !== undefined ||
              (st.lineHeight !== undefined && Math.abs(st.lineHeight - 1.28) > 0.05)))
        ) {
          hardwareGpuBlockers.push({ clipId: tc.id, name: tc.name, reason: 'Styled caption effect (routes to FFmpeg)' });
        }
      }

      const issueCount =
        missingMattes.length +
        doubleStackedFx.length +
        invalidOrOverlongTransitions.length +
        legacyGridDoubleScale.length +
        choppySlowMoWithoutOpticalFlow.length +
        unmutedVideoOverMusic.length +
        v1Gaps.length +
        v1Overlaps.length +
        unresolvedFlagCount;

      const advisoryWarningCount = contrastStackingWarnings.length + hotGlowWarnings.length;

      return {
        data: {
          healthy: issueCount === 0,
          missingMattes,
          issueCount,
          advisoryWarningCount,
          doubleStackedFx,
          contrastStackingWarnings,
          hotGlowWarnings,
          invalidOrOverlongTransitions,
          legacyGridDoubleScale,
          choppySlowMoWithoutOpticalFlow,
          unmutedVideoOverMusic,
          v1GapsAndOverlaps: {
            trackId: primaryVideoTrack?.id ?? null,
            gaps: v1Gaps,
            overlaps: v1Overlaps,
          },
          flaggedClipsCount: flaggedClips.length,
          unresolvedFlagCount,
          flaggedAssetsCount,
          flaggedClips,
          hardwareGpuCheck: {
            eligible: hardwareGpuBlockers.length === 0,
            blockerCount: hardwareGpuBlockers.length,
            blockers: hardwareGpuBlockers.slice(0, 20),
          },
          ...compactMeta(),
        },
        summary:
          issueCount === 0
            ? `Timeline healthy (0 issues${advisoryWarningCount > 0 ? `, ${advisoryWarningCount} mastering warning(s)` : ''}, Hardware GPU ${hardwareGpuBlockers.length === 0 ? 'ready' : `${hardwareGpuBlockers.length} blocker(s)`})`
            : `Audit found ${issueCount} issue(s)${advisoryWarningCount > 0 ? ` + ${advisoryWarningCount} warning(s)` : ''} · Hardware GPU ${hardwareGpuBlockers.length === 0 ? 'ready' : `${hardwareGpuBlockers.length} blocker(s)`}`,
      };
    }

    case 'analyze_clip_exposure': {
      if (s.appView === 'hub') {
        throw new Error('ShutDaCut is currently on Project Hub. Open a project first to measure clip exposure.');
      }
      const clipId = typeof p.clipId === 'string' && p.clipId ? p.clipId : undefined;
      const targetClip = clipId ? s.clips.find((c) => c.id === clipId) : undefined;
      if (clipId && !targetClip) throw new Error(`Clip not found: ${clipId}`);
      const targetMs =
        typeof p.timeMs === 'number'
          ? Math.max(0, p.timeMs)
          : targetClip
            ? Math.round(targetClip.timelineStartMs + targetClip.durationMs * 0.5)
            : getPlayheadMs();

      s.setIsPlaying(false);
      s.setPlayheadMs(targetMs);
      const captured = await requestCanvasCapture(targetMs, { skipPng: true });
      if (!captured || !captured.exposure) {
        throw new Error('Could not measure live Cinema Monitor exposure at requested timestamp');
      }
      const ex = captured.exposure;
      const trackOrder = new Map(s.tracks.map((t, idx) => [t.id, idx]));
      const activeVisualClip =
        targetClip ||
        s.clips.find(
          (c) =>
            (c.kind === 'video' || c.kind === 'image') &&
            !c.disabled &&
            targetMs >= c.timelineStartMs &&
            targetMs < c.timelineStartMs + c.durationMs
        );
      const clipIdx = activeVisualClip ? (trackOrder.get(activeVisualClip.trackId) ?? 999) : 999;
      const underMasterLut = s.clips.some((adj) => {
        if (adj.kind !== 'adjustment' || adj.disabled) return false;
        const adjIdx = trackOrder.get(adj.trackId) ?? 999;
        if (adjIdx >= clipIdx) return false;
        return (
          targetMs >= adj.timelineStartMs &&
          targetMs < adj.timelineStartMs + adj.durationMs &&
          adj.color?.enabled &&
          Boolean(adj.color.lutPath || (adj.color.look && adj.color.look !== 'none'))
        );
      });
      const recommendedPatch = computeAutoBalancePatch(ex, underMasterLut, activeVisualClip?.color);
      return {
        data: {
          timeMs: targetMs,
          clipId: activeVisualClip?.id ?? null,
          clipName: activeVisualClip?.name ?? null,
          meanLuma: ex.meanLuma,
          p5: ex.p5,
          p50: ex.p50,
          p95: ex.p95,
          spread: ex.spread,
          pctClippedHigh: ex.pctClippedHigh,
          pctCrushedLow: ex.pctCrushedLow,
          underMasterLut,
          recommendedPatch,
          blank: Boolean(captured.blank),
        },
        summary: `Exposure @ ${(targetMs / 1000).toFixed(2)}s: Mean ${ex.meanLuma}, P5 ${ex.p5}, P95 ${ex.p95}, Clip ${ex.pctClippedHigh}%, Crush ${ex.pctCrushedLow}%`,
      };
    }

    case 'apply_audio_crossfade': {
      const outClipId = typeof p.outClipId === 'string' ? p.outClipId : '';
      const inClipId = typeof p.inClipId === 'string' ? p.inClipId : '';
      if (!outClipId || !inClipId) throw new Error('outClipId and inClipId are required');
      if (outClipId === inClipId) throw new Error('outClipId and inClipId must be different clips');
      assertEditable(outClipId);
      assertEditable(inClipId);

      const outClip = s.clips.find((c) => c.id === outClipId)!;
      const inClip = s.clips.find((c) => c.id === inClipId)!;
      if (outClip.kind !== 'audio' || inClip.kind !== 'audio') {
        throw new Error('apply_audio_crossfade requires two audio clips');
      }
      const trOut = s.tracks.find((t) => t.id === outClip.trackId);
      const trIn = s.tracks.find((t) => t.id === inClip.trackId);
      const sameTrack = outClip.trackId === inClip.trackId;
      const bothMusic = isMusicTrack(trOut) && isMusicTrack(trIn);
      if (!sameTrack && !bothMusic) {
        throw new Error('Audio crossfade requires both clips on the same audio track or on two Music tracks');
      }

      const maxAllowed = Math.floor(Math.min(outClip.durationMs, inClip.durationMs) * 0.75);
      const requestedDur = typeof p.durationMs === 'number' ? Math.round(p.durationMs) : 1500;
      const xfadeMs = Math.max(80, Math.min(maxAllowed, requestedDur));
      const alignMode =
        p.alignMode === 'extend_out_right' || p.alignMode === 'center_overlap'
          ? p.alignMode
          : 'shift_in_left';
      const clearLinearFades = p.clearLinearFades !== false;

      let nextOutDur = outClip.durationMs;
      let nextInStart = inClip.timelineStartMs;
      const outEnd = outClip.timelineStartMs + outClip.durationMs;

      if (alignMode === 'shift_in_left') {
        nextInStart = Math.max(outClip.timelineStartMs + 50, outEnd - xfadeMs);
      } else if (alignMode === 'extend_out_right') {
        const targetEnd = inClip.timelineStartMs + xfadeMs;
        const maxSourceDur = Math.max(50, Math.round((outClip.sourceDurationMs - outClip.sourceStartMs) / outClip.speed));
        const neededDur = targetEnd - outClip.timelineStartMs;
        if (neededDur > maxSourceDur) {
          nextOutDur = maxSourceDur;
          nextInStart = Math.max(outClip.timelineStartMs + 50, outClip.timelineStartMs + nextOutDur - xfadeMs);
        } else {
          nextOutDur = Math.max(50, neededDur);
        }
      } else {
        const midpoint = Math.round((outEnd + inClip.timelineStartMs) / 2);
        const half = Math.round(xfadeMs / 2);
        const maxSourceDur = Math.max(50, Math.round((outClip.sourceDurationMs - outClip.sourceStartMs) / outClip.speed));
        nextOutDur = Math.min(maxSourceDur, Math.max(50, midpoint + half - outClip.timelineStartMs));
        nextInStart = Math.max(outClip.timelineStartMs + 50, outClip.timelineStartMs + nextOutDur - xfadeMs);
      }

      const planned = s.clips.map((c) => {
        if (c.id === outClipId) {
          return { ...c, durationMs: nextOutDur, ...(clearLinearFades ? { fadeOutMs: 0 } : {}) };
        }
        if (c.id === inClipId) {
          return { ...c, timelineStartMs: nextInStart, ...(clearLinearFades ? { fadeInMs: 0 } : {}) };
        }
        return c;
      });
      const activeOverlap = detectAudioCrossfades(planned, s.tracks)
        .find(o => o.outClipId === outClipId && o.inClipId === inClipId);
      if (!activeOverlap) throw new Error('Cannot create an audible crossfade. Check clip lengths, mute and solo settings.');
      s.applyPlannedClips(planned);
      s.pushToast(`MCP: Equal-power audio crossfade (${activeOverlap.durationMs}ms)`, 'success');
      return {
        data: {
          outClipId,
          inClipId,
          crossfade: activeOverlap,
          ...compactMeta(),
          ...(shouldReturnTimeline(p, false) ? { timeline: summarizeTimeline() } : {}),
        },
        summary: `Equal-power audio crossfade (${activeOverlap.durationMs}ms)`,
      };
    }

    case 'set_keyframes': {
      const updates: Array<{ clipId: string; keyframes: ClipKeyframes | undefined; mode?: 'replace' | 'merge' }> = [];
      if (Array.isArray(p.operations) && p.operations.length > 0) {
        for (const rawOp of p.operations as Record<string, unknown>[]) {
          const cid = typeof rawOp?.clipId === 'string' ? rawOp.clipId : '';
          if (!cid) throw new Error('Each operation in set_keyframes requires clipId');
          assertEditable(cid);
          const clip = s.clips.find((c) => c.id === cid)!;
          const kfRaw = (rawOp.keyframes && typeof rawOp.keyframes === 'object' ? rawOp.keyframes : {}) as Record<string, unknown>;
          const normalized = normalizeKeyframesInput(kfRaw, clip.durationMs);
          updates.push({
            clipId: cid,
            keyframes: normalized,
            mode: rawOp.mode === 'merge' ? 'merge' : 'replace',
          });
        }
      } else {
        const cid = typeof p.clipId === 'string' ? p.clipId : s.selectedClipId || '';
        if (!cid) throw new Error('clipId is required');
        assertEditable(cid);
        const clip = s.clips.find((c) => c.id === cid)!;
        const kfRaw =
          p.keyframes && typeof p.keyframes === 'object'
            ? (p.keyframes as Record<string, unknown>)
            : typeof p.property === 'string' && Array.isArray(p.points)
              ? { [p.property]: p.points }
              : null;
        if (!kfRaw) throw new Error('Provide keyframes map (e.g. { scale: [...], opacity: [...] }) or property + points');
        const normalized = normalizeKeyframesInput(kfRaw, clip.durationMs);
        updates.push({
          clipId: cid,
          keyframes: normalized,
          mode: p.mode === 'merge' ? 'merge' : 'replace',
        });
      }

      const updatedClipIds = s.setClipKeyframesBatch(updates);
      s.pushToast(`MCP: Updated keyframes on ${updatedClipIds.length} clip(s)`, 'success');
      return {
        data: {
          updatedCount: updatedClipIds.length,
          updatedClipIds,
          clips: updatedClipIds.map((id) => {
            const c = useEditorStore.getState().clips.find((cl) => cl.id === id);
            return { clipId: id, keyframes: c?.keyframes ?? {} };
          }),
          ...compactMeta(),
          ...(shouldReturnTimeline(p, false) ? { timeline: summarizeTimeline() } : {}),
        },
        summary: `Set keyframes on ${updatedClipIds.length} clip(s)`,
      };
    }

    case 'clear_keyframes': {
      const cid = typeof p.clipId === 'string' ? p.clipId : s.selectedClipId || '';
      if (!cid) throw new Error('clipId is required');
      assertEditable(cid);
      const props = Array.isArray(p.properties)
        ? (p.properties.filter((x): x is KeyframeProperty => typeof x === 'string' && KEYFRAME_PROPS.includes(x as KeyframeProperty)))
        : [];
      if (props.length === 0) {
        s.clearAllClipKeyframes(cid);
      } else {
        const clip = s.clips.find((c) => c.id === cid)!;
        const remaining: ClipKeyframes = { ...(clip.keyframes || {}) };
        for (const prop of props) delete remaining[prop];
        s.setClipKeyframesBatch([{ clipId: cid, keyframes: remaining, mode: 'replace' }]);
      }
      return {
        data: {
          clipId: cid,
          clearedProperties: props.length > 0 ? props : 'all',
          ...compactMeta(),
          ...(shouldReturnTimeline(p, false) ? { timeline: summarizeTimeline() } : {}),
        },
        summary: `Cleared keyframes on ${cid}`,
      };
    }

    case 'set_master_audio': {
      const patch: Partial<MasterAudioConfig> = {};
      if (typeof p.enabled === 'boolean') patch.enabled = p.enabled;
      if (typeof p.normalizeLufs === 'boolean') patch.normalizeLufs = p.normalizeLufs;
      if (typeof p.targetLufs === 'number' && Number.isFinite(p.targetLufs)) {
        patch.targetLufs = Math.max(-24, Math.min(-8, p.targetLufs));
      }
      if (typeof p.truePeakLimiter === 'boolean') patch.truePeakLimiter = p.truePeakLimiter;
      if (typeof p.eqSubBass === 'number' && Number.isFinite(p.eqSubBass)) {
        patch.eqSubBass = Math.max(-12, Math.min(12, p.eqSubBass));
      }
      if (typeof p.eqPresence === 'number' && Number.isFinite(p.eqPresence)) {
        patch.eqPresence = Math.max(-12, Math.min(12, p.eqPresence));
      }
      if (typeof p.eqAir === 'number' && Number.isFinite(p.eqAir)) {
        patch.eqAir = Math.max(-12, Math.min(12, p.eqAir));
      }
      if (typeof p.masterVolume === 'number' && Number.isFinite(p.masterVolume)) {
        patch.masterVolume = Math.max(0, Math.min(2, p.masterVolume));
      }
      s.updateMasterAudio(patch, true);
      const nextMaster = useEditorStore.getState().masterAudio;
      s.pushToast('MCP: Updated Master Audio Bus', 'success');
      return {
        data: {
          masterAudio: nextMaster,
          ...compactMeta(),
          ...(shouldReturnTimeline(p, false) ? { timeline: summarizeTimeline() } : {}),
        },
        summary: `Master Audio (${nextMaster.normalizeLufs ? `${nextMaster.targetLufs} LUFS` : 'custom EQ'})`,
      };
    }

    case 'list_luts': {
      const category = typeof p.category === 'string' ? p.category.toLowerCase() : 'all';
      const query = typeof p.query === 'string' ? p.query.toLowerCase().trim() : '';
      const builtin = BUILTIN_LUTS.filter((l) => {
        if (category && category !== 'all' && l.category !== category) return false;
        if (query && !`${l.id} ${l.name} ${l.desc} ${l.category}`.toLowerCase().includes(query)) return false;
        return true;
      }).map((l) => ({
        id: l.id,
        name: l.name,
        category: l.category,
        desc: l.desc,
        lutPath: `${BUILTIN_LUT_PREFIX}${l.id}`,
        source: 'builtin',
      }));

      let localLuts: Array<{ name: string; lutPath: string; group?: string; source: 'local' }> = [];
      if (window.shutdacut?.scanEffectsPack) {
        try {
          const scan = await window.shutdacut.scanEffectsPack();
          if (scan?.ok) {
            localLuts = scan.items
              .filter((item) => item.category === 'lut')
              .filter((item) => !query || `${item.name} ${item.group || ''}`.toLowerCase().includes(query))
              .map((item) => ({
                name: item.name,
                lutPath: item.filePath,
                group: item.group,
                source: 'local' as const,
              }));
          }
        } catch {
          // Local effects pack optional
        }
      }
      return {
        data: {
          builtinCount: builtin.length,
          localCount: localLuts.length,
          builtinLuts: builtin,
          localLuts,
        },
        summary: `${builtin.length} built-in + ${localLuts.length} local LUTs`,
      };
    }

    case 'create_custom_lut': {
      const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'Custom Studio LUT';
      const recipe = (p.recipe && typeof p.recipe === 'object' ? p.recipe : {}) as LutRecipe;
      const size = typeof p.size === 'number' && p.size >= 17 && p.size <= 65 ? Math.round(p.size) : 33;
      const cubeText = serializeBuiltinCubeLut(
        { id: 'custom', name, category: 'cinema', desc: 'Custom MCP LUT', recipe },
        size
      );
      if (!window.shutdacut?.saveCustomCubeLut) {
        throw new Error('Electron bridge unavailable for saving custom .cube LUT');
      }
      const saved = await window.shutdacut.saveCustomCubeLut({
        name,
        cubeText,
        outputPath: typeof p.outputPath === 'string' && p.outputPath.trim() ? p.outputPath.trim() : undefined,
        ref: currentProjectRef(),
      });
      if (!saved.ok || !saved.filePath) {
        throw new Error(saved.error || 'Could not save custom .cube LUT');
      }
      const parsed = parseCubeLut(cubeText, name);
      if (parsed) cacheParsedCubeLut(saved.filePath, parsed);

      const appliedTo: string[] = [];
      const intensity = typeof p.intensity === 'number' ? Math.max(0, Math.min(1, p.intensity)) : 1;
      const targetIds: string[] = [];
      if (typeof p.clipId === 'string' && p.clipId) targetIds.push(p.clipId);
      if (Array.isArray(p.clipIds)) {
        for (const id of p.clipIds) {
          if (typeof id === 'string' && id) targetIds.push(id);
        }
      }
      if (typeof p.trackId === 'string' && p.trackId) {
        assertTrack(p.trackId);
        for (const c of s.clips) {
          if (c.trackId === p.trackId && (c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment')) {
            targetIds.push(c.id);
          }
        }
      }
      const uniqueTargets = [...new Set(targetIds)];
      if (uniqueTargets.length > 0) {
        for (const cid of uniqueTargets) assertEditable(cid);
        const ids = s.applyColorAndFxBatch(
          uniqueTargets.map((clipId) => ({
            clipId,
            color: { enabled: true, look: 'none', lutPath: saved.filePath, lutName: name, intensity },
          }))
        );
        appliedTo.push(...ids);
      }

      s.pushToast(`MCP: Created 3D LUT "${name}"`, 'success');
      return {
        data: {
          name,
          lutPath: saved.filePath,
          size,
          appliedClipIds: appliedTo,
          ...compactMeta(),
        },
        summary: `Created 3D LUT "${name}" (${size}³)${appliedTo.length ? ` → ${appliedTo.length} clip(s)` : ''}`,
      };
    }

    case 'add_marker': {
      if (Array.isArray(p.markers) && p.markers.length > 0) {
        const incoming = (p.markers as Record<string, unknown>[]).map((m, idx) => ({
          timeMs: typeof m.timeMs === 'number' && Number.isFinite(m.timeMs) ? Math.max(0, Math.round(m.timeMs)) : 0,
          label: typeof m.label === 'string' && m.label.trim() ? m.label.trim() : `Chapter ${idx + 1}`,
          color: typeof m.color === 'string' && m.color.trim() ? m.color.trim() : '#F28C28',
        }));
        const created = s.addMarkersBatch(incoming, Boolean(p.replaceExisting));
        s.pushToast(`MCP: Added ${created.length} marker(s)`, 'info');
        return {
          data: {
            addedCount: created.length,
            markers: created,
            totalMarkers: useEditorStore.getState().markers.length,
          },
          summary: `Added ${created.length} marker(s)`,
        };
      }
      const timeMs = typeof p.timeMs === 'number' && Number.isFinite(p.timeMs) ? Math.max(0, p.timeMs) : getPlayheadMs();
      const label = typeof p.label === 'string' && p.label.trim() ? p.label.trim() : undefined;
      const color = typeof p.color === 'string' && p.color.trim() ? p.color.trim() : undefined;
      const marker = s.addMarker(label, timeMs, color);
      return {
        data: {
          marker,
          totalMarkers: useEditorStore.getState().markers.length,
        },
        summary: `Added marker "${marker.label}" @ ${(marker.timeMs / 1000).toFixed(2)}s`,
      };
    }

    case 'delete_markers': {
      const markerIds = Array.isArray(p.markerIds)
        ? p.markerIds.filter((x): x is string => typeof x === 'string' && x.length > 0)
        : typeof p.markerId === 'string' && p.markerId
          ? [p.markerId]
          : [];
      if (markerIds.length === 0) throw new Error('Provide markerIds[] to delete');
      const deleted = s.deleteMarkers(markerIds);
      return {
        data: {
          deletedCount: deleted.length,
          deletedMarkerIds: deleted,
          totalMarkers: useEditorStore.getState().markers.length,
        },
        summary: `Deleted ${deleted.length} marker(s)`,
      };
    }

    case 'clear_markers': {
      const color = typeof p.color === 'string' && p.color.trim() ? p.color.trim() : undefined;
      const labelPrefix = typeof p.labelPrefix === 'string' && p.labelPrefix.trim() ? p.labelPrefix.trim() : undefined;
      const removedCount = s.clearMarkers(color || labelPrefix ? { color, labelPrefix } : undefined);
      return {
        data: {
          removedCount,
          totalMarkers: useEditorStore.getState().markers.length,
        },
        summary: `Cleared ${removedCount} marker(s)`,
      };
    }

    case 'inspect_media_frames': {
      if (!window.shutdacut?.extractMediaFrames) {
        throw new Error('Electron bridge unavailable for media frame inspection');
      }
      let filePath = typeof p.filePath === 'string' ? p.filePath.trim() : '';
      let assetId: string | undefined;
      let assetName: string | undefined;
      if (typeof p.assetId === 'string' && p.assetId.trim()) {
        const asset = s.assets.find((a) => a.id === p.assetId);
        if (!asset) throw new Error(`Asset not found: ${p.assetId}`);
        filePath = asset.filePath;
        assetId = asset.id;
        assetName = asset.name;
      }
      if (!filePath) throw new Error('Provide assetId or filePath for inspect_media_frames');

      const res = await window.shutdacut.extractMediaFrames({
        filePath,
        mode: p.mode === 'frames' ? 'frames' : 'contact_sheet',
        count: typeof p.count === 'number' ? p.count : undefined,
        cols: typeof p.cols === 'number' ? p.cols : undefined,
        startMs: typeof p.startMs === 'number' ? p.startMs : undefined,
        endMs: typeof p.endMs === 'number' ? p.endMs : undefined,
        timestampsMs: Array.isArray(p.timestampsMs)
          ? p.timestampsMs.filter((t): t is number => typeof t === 'number' && Number.isFinite(t))
          : undefined,
        tileWidth: typeof p.tileWidth === 'number' ? p.tileWidth : undefined,
        burnTimestamps: p.burnTimestamps !== false,
        detectScenes: Boolean(p.detectScenes),
        sceneThreshold: typeof p.sceneThreshold === 'number' ? p.sceneThreshold : undefined,
        saveToDisk: Boolean(p.saveToDisk),
      });
      if (!res.ok) throw new Error(res.error || 'Failed to inspect media frames');
      return {
        data: {
          ...res,
          ...(assetId ? { assetId, assetName } : {}),
        },
        summary: `Inspected ${res.frameTimestampsMs.length} frame(s) of ${assetName || filePath.split(/[\\/]/).pop()}`,
      };
    }

    case 'smart_reframe': {
      const targetAspect = (['9:16', '16:9', '1:1', '4:5'].includes(String(p.aspectRatio))
        ? String(p.aspectRatio)
        : '9:16') as AspectRatioId;
      const blurredBg = p.blurredBg !== false;
      s.smartReframeProject(targetAspect, blurredBg);
      if (!shouldReturnTimeline(p, true)) {
        return {
          data: { aspectRatio: targetAspect, blurredBg, ...compactMeta() },
          summary: `Smart Reframe → ${targetAspect}${blurredBg ? ' (Blurred BG)' : ' (Fill)'}`,
        };
      }
      return {
        data: summarizeTimeline(),
        summary: `Smart Reframe → ${targetAspect}${blurredBg ? ' (Blurred BG)' : ' (Fill)'}`,
      };
    }

    case 'set_appearance': {
      const validThemes: StudioThemeId[] = [
        'nixtio',
        'liquid',
        'alabaster',
        'obsidian',
        'dark',
        'espresso',
        'paper',
        'matcha',
      ];
      const validIcons: IconPackMode[] = ['auto', 'fill', 'duotone', 'regular', 'bold'];
      const validLayouts: LayoutFeelMode[] = ['auto', 'floating', 'docked'];
      const validCorners: CornerStyleMode[] = ['auto', 'sharp', 'modern', 'pill'];

      if (typeof p.theme === 'string' && validThemes.includes(p.theme as StudioThemeId)) {
        s.setTheme(p.theme as StudioThemeId);
      }
      if (typeof p.iconPack === 'string' && validIcons.includes(p.iconPack as IconPackMode)) {
        s.setIconPack(p.iconPack as IconPackMode);
      }
      if (typeof p.layoutMode === 'string' && validLayouts.includes(p.layoutMode as LayoutFeelMode)) {
        s.setLayoutMode(p.layoutMode as LayoutFeelMode);
      }
      if (typeof p.cornerStyle === 'string' && validCorners.includes(p.cornerStyle as CornerStyleMode)) {
        s.setCornerStyle(p.cornerStyle as CornerStyleMode);
      }
      const next = useEditorStore.getState();
      next.pushToast(`MCP: Appearance → ${next.theme} (${next.iconPack} icons)`, 'info');
      return {
        data: {
          theme: next.theme,
          iconPack: next.iconPack,
          layoutMode: next.layoutMode,
          cornerStyle: next.cornerStyle,
        },
        summary: `Theme ${next.theme}`,
      };
    }

    case 'seek_playhead': {
      const timeMs = typeof p.timeMs === 'number' ? Math.max(0, p.timeMs) : 0;
      s.setIsPlaying(false);
      s.setPlayheadMs(timeMs);
      return { data: { playheadMs: timeMs }, summary: `Playhead → ${(timeMs / 1000).toFixed(2)}s` };
    }

    case 'capture_monitor_frame': {
      if (s.appView === 'hub') {
        throw new Error('ShutDaCut is currently on Project Hub. Create or open a project first to inspect a frame.');
      }
      s.setIsPlaying(false);
      const targetMs = typeof p.timeMs === 'number' ? Math.max(0, p.timeMs) : getPlayheadMs();
      s.setPlayheadMs(targetMs);

      let captured = await requestCanvasCapture(targetMs);

      // Fast 1-frame FFmpeg fallback whenever the ShutDaCut window is minimized/occluded or canvas returned blank!
      if ((!captured || captured.blank) && window.shutdacut?.renderFrameFallbackFfmpeg) {
        const activeVid = s.clips.find(
          (c) =>
            c.kind === 'video' &&
            !c.disabled &&
            c.assetId &&
            targetMs >= c.timelineStartMs &&
            targetMs < c.timelineStartMs + c.durationMs
        );
        const asset = activeVid?.assetId ? s.assets.find((a) => a.id === activeVid.assetId) : null;
        if (activeVid && asset) {
          const dims = ASPECT_RATIO_DIMENSIONS[s.aspectRatio];
          const srcSec = (activeVid.sourceStartMs + (targetMs - activeVid.timelineStartMs) * activeVid.speed) / 1000;
          const ff = await window.shutdacut.renderFrameFallbackFfmpeg({
            filePath: asset.filePath,
            timeSec: srcSec,
            width: dims.width,
            height: dims.height,
          });
          if (ff.ok && ff.dataUrl) {
            captured = {
              dataUrl: ff.dataUrl,
              width: ff.width || dims.width,
              height: ff.height || dims.height,
              blank: false,
            };
          }
        }
      }

      if (!captured) {
        throw new Error('Could not capture Cinema Monitor canvas (make sure a project is open in the editor).');
      }

      const saveToDisk = p.saveToDisk !== false;
      let savedPath: string | null = null;
      if (saveToDisk && window.shutdacut) {
        const safeName = `${(s.projectName || 'ShutDaCut').replace(/[^a-zA-Z0-9-_]/g, '_')}_${Math.round(targetMs)}ms`;
        savedPath = await window.shutdacut.saveSnapshotDirect(captured.dataUrl, safeName, currentProjectRef());
      }
      const base64Png = captured.dataUrl.replace(/^data:image\/\w+;base64,/, '');
      return {
        data: {
          timeMs: Math.round(targetMs),
          width: captured.width,
          height: captured.height,
          savedPath,
          base64Png,
          mimeType: 'image/png',
        },
        summary: `Captured ${captured.width}×${captured.height} @ ${(targetMs / 1000).toFixed(2)}s`,
      };
    }

    case 'get_render_history': {
      if (!window.shutdacut) throw new Error('Electron bridge unavailable');
      const id = typeof p.jobId === 'string' ? p.jobId : undefined;
      const rows = await window.shutdacut.getRenderHistory(s.projectId, s.currentProjectPath, id);
      const jobs = rows.slice(0, typeof p.limit === 'number' ? p.limit : 10).map(job => {
        const { steps, ...info } = job;
        return { ...info, latest:steps[steps.length - 1], ...(id ? {steps} : {}) };
      });
      return { data:{ jobs }, summary:`${jobs.length} render jobs for ${s.projectName}` };
    }

    case 'export_video': {
      if (!window.shutdacut) throw new Error('Electron bridge unavailable');
      const payload = s.getProjectPayload();
      if (payload.clips.length === 0) throw new Error('Timeline is empty — add clips before exporting');

      const explicitPath = typeof p.outputPath === 'string' ? p.outputPath.trim() : '';
      const exportsDir = explicitPath ? '' : await window.shutdacut.projectExportDir(currentProjectRef(),p.previewOnly===true);
      const preset = (['source', 'reels', 'youtube_1080', 'youtube_4k', 'square', 'compact'].includes(
        String(p.preset)
      )
        ? String(p.preset)
        : 'source') as ExportPresetId;

      const dims = ASPECT_RATIO_DIMENSIONS[payload.aspectRatio];
      let width = s.nativeWidth - (s.nativeWidth % 2) || dims.width;
      let height = s.nativeHeight - (s.nativeHeight % 2) || dims.height;
      let fps = payload.fps || 30;
      if (preset === 'reels') {
        width = 1080;
        height = 1920;
      } else if (preset === 'youtube_1080') {
        width = 1920;
        height = 1080;
      } else if (preset === 'youtube_4k') {
        width = 3840;
        height = 2160;
        fps = 60;
      } else if (preset === 'square') {
        width = 1080;
        height = 1080;
      } else if (preset === 'compact') {
        width = 720;
        height = 1280;
      }
      if (typeof p.fps === 'number' && (p.fps === 30 || p.fps === 60)) fps = p.fps;

      const safeBase =
        (payload.name || 'ShutDaCut-Export').replace(/[^a-zA-Z0-9-_ ]/g, '').trim().replace(/\s+/g, '_') ||
        'ShutDaCut_Export';
      const outputPath = explicitPath || `${exportsDir}\\${safeBase}_${Date.now()}.mp4`;

      const cfg: ExportConfig = {
        outputPath,
        width,
        height,
        fps,
        preset,
        encoder: p.encoder === 'nvenc' || p.encoder === 'x264' ? p.encoder : 'auto',
        quality: p.quality === 'fast' || p.quality === 'high' ? p.quality : 'balanced',
        audioVoicePolish: Boolean(p.audioVoicePolish),
        audioDuckMusic: Boolean(p.audioDuckMusic),
      };

      if (p.previewOnly === true) {
        const check = await window.shutdacut.previewRender(payload, cfg);
        return { data:{ ...check, outputPath, width, height, fps, previewOnly:true },
          summary:check.error || `Preview · ${width}×${height} at ${fps} fps` };
      }

      const jobId = crypto.randomUUID();
      cfg.job = {id:jobId, source:'mcp', projectPath:s.currentProjectPath};
      const startedAt = Date.now();

      let createdTitleFiles: string[] = [];
      const editor = useEditorStore.getState();
      if (editor.isExporting || editor.exportModalOpen) throw new Error('Another export is open. Finish or cancel it first.');
      editor.pushToast(`MCP: Exporting ${width}x${height} MP4 · #${jobId.slice(0,8)}`, 'info');
      editor.setIsPlaying(false);
      editor.setIsExporting(true);
      try {
        const check = await window.shutdacut.checkExportAi(payload, cfg);
        if (!check.ok) throw new Error(check.error || 'Check the source files and export destination.');
        const renderedTitles = await renderTitleOverlaysForExport(payload, cfg, () => {});
        createdTitleFiles = renderedTitles.createdFiles;
        if (Object.keys(renderedTitles.titleOverlayPaths).length > 0) {
          cfg.titleOverlayPaths = renderedTitles.titleOverlayPaths;
        }
        await new Promise((r) => window.setTimeout(r, 90));
        const res = await window.shutdacut.startExport(payload, cfg);
        if (!res.ok) throw new Error(res.error || 'Export failed');
        const elapsedSec = Number(((Date.now() - startedAt) / 1000).toFixed(1));
        useEditorStore.getState().pushToast(`MCP: Export complete (${elapsedSec}s)`, 'success');
        return {
          data: {
            ok: true, jobId,
            outputPath: res.outputPath || outputPath,
            width,
            height,
            fps,
            elapsedSec,
          },
          summary: `Exported ${width}×${height} MP4 in ${elapsedSec}s`,
        };
      } catch (error) {
        await window.shutdacut.endRenderPreparation(jobId, String(error), false).catch(() => {});
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`${reason} (render job ${jobId})`);
      } finally {
        useEditorStore.getState().setIsExporting(false);
        if (createdTitleFiles.length > 0) {
          window.shutdacut.cleanupTitleOverlays?.(createdTitleFiles).catch(() => {});
        }
      }
    }

    case 'generate_smart_mask': {
      const cid = typeof p.clipId === 'string' ? p.clipId : s.selectedClipId || '';
      if (!cid) throw new Error('clipId is required');
      assertEditable(cid);
      const clip = s.clips.find((c) => c.id === cid);
      if (!clip || !clip.assetId) throw new Error(`Clip not found or has no media asset: ${cid}`);
      const asset = s.assets.find((a) => a.id === clip.assetId);
      if (!asset?.filePath) throw new Error('Clip media filePath not available');
      if (!window.shutdacut?.trackSmartMaskClip) {
        throw new Error('Smart Mask IPC bridge unavailable');
      }
      const engine = (p.engine === 'ben3' || p.engine === 'sam3_text' ? p.engine : 'sam2_tiny') as 'sam2_tiny' | 'ben3' | 'sam3_text';
      const points = Array.isArray(p.points) ? (p.points as Array<{ x: number; y: number; label: 1 | 0 }>) : undefined;
      if (clip.kind !== 'video' && clip.kind !== 'image') throw new Error('Select an image or video clip.');
      const applyMask = captureMaskTarget(clip);
      const res = await window.shutdacut.trackSmartMaskClip(
        {
          clipId: clip.id,
          filePath: asset.filePath,
          sourceStartSec: (clip.sourceStartMs || 0) / 1000,
          durationSec: clip.durationMs / 1000,
          speed: clip.speed || 1,
          speedCurve: clip.speedCurve,
          curveWindow: clip.curveWindow,
          speedCurvePoints: clip.speedCurvePoints,
          fps: s.fps || 30,
          engine,
          points,
          prompt: typeof p.prompt === 'string' ? p.prompt : undefined,
          trackFps: typeof p.trackFps === 'number' ? p.trackFps : 12,
          workSize: typeof p.workSize === 'number' ? p.workSize : 512,
        },
        currentProjectRef()
      );
      if (!res.ok || !res.mattePath) {
        throw new Error(res.error || 'Smart Mask tracking failed');
      }
      if (!applyMask({
        shape: 'matte',
        mattePath: res.mattePath,
        matteMediaUrl: res.matteMediaUrl,
        feather: typeof p.feather === 'number' ? p.feather : 0.04,
        choke: typeof p.choke === 'number' ? p.choke : 0,
        invert: p.invert === true,
        smartMaskEngine: engine,
        smartMaskPrompt: typeof p.prompt === 'string' ? p.prompt : undefined,
      })) throw new Error('The target clip changed during tracking. The matte was not applied.');
      return {
        data: {
          clipId: clip.id,
          mattePath: res.mattePath,
          engineLabel: res.engineLabel,
          elapsedMs: res.elapsedMs,
          ...compactMeta(),
          ...(shouldReturnTimeline(p, false) ? { timeline: summarizeTimeline() } : {}),
        },
        summary: `Applied AI Smart Matte (${res.engineLabel || engine}) to ${clip.name}`,
      };
    }

    case 'undo': {
      s.undo();
      return {
        data: shouldReturnTimeline(p, true) ? summarizeTimeline() : { undone: true, ...compactMeta() },
        summary: 'Undo',
      };
    }

    case 'redo': {
      s.redo();
      return {
        data: shouldReturnTimeline(p, true) ? summarizeTimeline() : { redone: true, ...compactMeta() },
        summary: 'Redo',
      };
    }

    default:
      throw new Error(`Unknown ShutDaCut MCP method: "${method}"`);
  }
}

export function installMcpRendererBridge(): () => void {
  if (!window.shutdacut?.onMcpRequest) return () => {};
  return window.shutdacut.onMcpRequest(async (req: McpRpcRequest) => {
    const response: McpRpcResponse = { reqId: req.reqId, ok: false };
    try {
      const out = await executeMcpMethod(req.method, req.params || {});
      response.ok = true;
      response.data = out.data;
      response.summary = out.summary;
    } catch (err) {
      response.ok = false;
      response.error = err instanceof Error ? err.message : String(err);
    }
    window.shutdacut?.sendMcpResponse(response);
  });
}
