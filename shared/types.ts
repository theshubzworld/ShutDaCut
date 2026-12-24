export type AspectRatioId = '9:16' | '16:9' | '1:1' | '4:5';
export type MediaKind = 'video' | 'audio' | 'image';
export type TrackType = 'video' | 'text' | 'audio';
export type TrackRole = 'video' | 'overlay' | 'text' | 'dialogue' | 'music' | 'sfx';

export const TRACK_COLOR_PALETTE = [
  '#F28C28', // Amber / Signal
  '#38BDF8', // Sky / Video
  '#22C55E', // Emerald / Music
  '#A855F7', // Violet / SFX
  '#F43F5E', // Rose / Dialogue
  '#EAB308', // Gold / Accent
  '#14B8A6', // Teal
  '#94A3B8', // Slate
] as const;

export interface MasterAudioConfig {
  enabled: boolean;
  normalizeLufs: boolean; // -14 LUFS loudness normalization
  targetLufs: number; // -24..-8 (default -14)
  truePeakLimiter: boolean; // -1 dBTP limiter
  eqSubBass: number; // -12..12 dB (60Hz lowshelf)
  eqPresence: number; // -12..12 dB (3kHz peaking)
  eqAir: number; // -12..12 dB (12kHz highshelf)
  masterVolume: number; // 0..2 (default 1)
}

export interface DialogueSample {
  filePath:string;
  startMs:number;
  durationMs:number;
  denoise:number;
}

export interface StemSplitRequest {
  filePath: string;
  mode?: 'ai_or_dsp' | 'fast_dsp';
}

export interface StemSplitResult {
  ok: boolean;
  vocalsAsset?: MediaAsset;
  instrumentalAsset?: MediaAsset;
  engineLabel?: string;
  error?: string;
}
export type WorkspaceMode = 'edit' | 'script';
export type TimelineTool = 'select' | 'blade' | 'slip';
export type KeyframeProperty =
  | 'scale'
  | 'x'
  | 'y'
  | 'rotation'
  | 'opacity'
  | 'volume'
  | 'maskX'
  | 'maskY'
  | 'maskWidth'
  | 'maskHeight'
  | 'maskRotation';
export type KeyframeEasing = 'linear' | 'easeInOut' | 'easeIn' | 'easeOut' | 'bounce';
export type MaskShapeId = 'none' | 'circle' | 'rectangle' | 'linear' | 'matte';
export type SmartMaskEngineId = 'sam2_tiny' | 'ben3' | 'rvm' | 'sam3_text';

export interface SmartMaskPoint {
  x: number; // 0..1 normalized frame X
  y: number; // 0..1 normalized frame Y
  label: 1 | 0; // 1 = include (+), 0 = exclude (-)
}

export interface ClipMask {
  shape: MaskShapeId;
  x: number; // -0.5..0.5 center offset
  y: number; // -0.5..0.5 center offset
  width: number; // 0.1..1.25 normalized
  height: number; // 0.1..1.25 normalized
  feather: number; // 0..0.4 (for matte: 0..0.4 maps to 0..32px GPU soft feather)
  rotation: number; // -180..180 deg
  invert: boolean;
  /** Local filesystem path to a grayscale/alpha Track Matte video (.mp4) or image (.png). */
  mattePath?: string;
  /** Preview media URL (`sdc-media://local/...`) for synced real-time matte playback. */
  matteMediaUrl?: string;
  /** Shrink (-1) or expand (+1) matte edges to eliminate halos/spill around subjects. */
  choke?: number;
  /** Matte time at the start of this timeline segment, in milliseconds. */
  matteOffsetMs?: number;
  /** Preview-only Ruby-Lith (translucent pink) mask overlay on the Cinema Monitor. */
  overlayPreview?: boolean;
  /** Preview-only alignment helper while lining up V2 AI clips over V1 original clips. */
  alignBlendMode?: 'none' | 'onion' | 'difference';
  /** Matte channel extraction mode (default 'luma'). */
  maskMode?: 'luma' | 'alpha';
  /** Optional metadata of the Smart Mask engine/prompt used to generate this matte. */
  smartMaskEngine?: SmartMaskEngineId;
  smartMaskPrompt?: string;
}

export interface SmartMaskModelStatus {
  id: SmartMaskEngineId;
  label: string;
  description: string;
  installed: boolean;
  sizeMb: number;
  license: string;
  modelPath?: string;
  supportsPoints: boolean;
  supportsTextPrompt: boolean;
  autoCutout: boolean;
}

export interface SmartMaskCapabilities {
  pythonAvailable: boolean;
  pythonPath?: string;
  onnxRuntimeAvailable: boolean;
  directMlAvailable: boolean;
  cudaAvailable: boolean;
  deviceLabel: string;
  models: SmartMaskModelStatus[];
}

export interface SmartMaskPreviewRequest {
  filePath: string;
  timeSec: number;
  engine: SmartMaskEngineId;
  points?: SmartMaskPoint[];
  prompt?: string;
  threshold?: number;
}

export interface SmartMaskPreviewResult {
  ok: boolean;
  maskDataUrl?: string; // grayscale PNG data URL for instant Ruby-Lith preview
  width?: number;
  height?: number;
  elapsedMs?: number;
  error?: string;
}

export interface SmartMaskTrackRequest {
  clipId: string;
  filePath: string;
  sourceStartSec: number;
  durationSec: number;
  speed?: number;
  speedCurve?: SpeedCurveId;
  speedCurvePoints?: Array<[number, number]>;
  curveWindow?: [number, number];
  anchorSec?: number;
  fps?: number;
  engine: SmartMaskEngineId;
  points?: SmartMaskPoint[];
  prompt?: string;
  trackFps?: number; // default 12 fps for blazing speed on 6GB GPUs
  workSize?: number; // default 512 px
  threshold?: number;
  featherPx?: number;
}

export interface SmartMaskTrackResult {
  ok: boolean;
  mattePath?: string;
  matteMediaUrl?: string;
  durationMs?: number;
  elapsedMs?: number;
  engineLabel?: string;
  error?: string;
}

export interface SmartMaskProgressEvent {
  phase: 'downloading' | 'loading' | 'tracking' | 'encoding' | 'done' | 'error';
  percent: number;
  message: string;
  engine?: SmartMaskEngineId;
}

export interface ClipChromaKey {
  enabled: boolean;
  mode: 'chroma' | 'luma_dark' | 'luma_light';
  keyColor: string; // e.g. '#00D146' (green) or '#0047FF' (blue)
  similarity: number; // 0.05..0.65
  smoothness: number; // 0..0.4
  spillSuppress: number; // 0..1
}

export interface PasteAttributesOptions {
  transform: boolean;
  color: boolean;
  videoFx: boolean;
  animation: boolean;
  audioFx: boolean;
  mask: boolean;
  chromaKey: boolean;
  textStyle: boolean;
}

export interface KeyframePoint {
  id: string;
  timeMs: number; // local offset from clip.timelineStartMs (0..clip.durationMs)
  value: number;
  easing?: KeyframeEasing;
}

export type ClipKeyframes = Partial<Record<KeyframeProperty, KeyframePoint[]>>;
export type CaptionPresetId =
  | 'hormozi'
  | 'karaoke'
  | 'minimal'
  | 'neon'
  | 'cinema'
  | 'apple_live'
  | 'active_pill'
  | 'poetry_serif'
  | 'glass_card'
  | 'word_reveal'
  | 'beat_pop';

export type MusicBackdropThemeId =
  | 'apple_aurora'
  | 'spotify_vinyl'
  | 'golden_bokeh'
  | 'bass_halo'
  | 'rainy_night'
  | 'synthwave_grid'
  | 'deep_nebula'
  | 'silk_waves'
  | 'cassette_deck'
  | 'soundwave_bars'
  | 'firefly_night'
  | 'prism_tunnel'
  | 'sakura_drift'
  | 'stage_beams'
  | 'pulse_ripples'
  | 'sacred_embers';

export type MusicThemeCategory = 'visualizer' | 'romantic' | 'lofi' | 'stage' | 'devotional';

export interface ClipBackdropConfig {
  themeId: MusicBackdropThemeId;
  paletteId: string;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  speed: number; // 0.25..2.0 (default 1)
  intensity: number; // 0.2..1.5 (default 0.85)
  dimForLyrics: number; // 0..0.72 (default 0.24)
  audioReactive: boolean;
  coverAssetId?: string | null; // Optional cover art image for Spotify Vinyl / Aurora tint
  vinylSpin?: boolean;
}
export type TitleCategory = 'cinema' | 'hooks' | 'lower_third' | 'ui_hud' | 'social' | 'credits';
export type TitleTemplateId = string;
export type ColorLookId =
  | 'none'
  | 'cinema'
  | 'vivid'
  | 'moody'
  | 'warm'
  | 'teal_orange'
  | 'film_fade'
  | 'bw';
export type GradientOverlayId = 'none' | 'sunset' | 'teal_cinema' | 'noir_bottom' | 'amber_glow';
export type BlendModeId = 'normal' | 'screen' | 'add' | 'multiply' | 'overlay' | 'soft-light' | 'lighten';
export type TransitionTypeId =
  | 'none'
  | 'dissolve'
  | 'film_dissolve'
  | 'additive_dissolve'
  | 'dip_black'
  | 'dip_white'
  | 'light_burn'
  | 'fade'
  | 'wipeleft'
  | 'wiperight'
  | 'slideleft'
  | 'slideright'
  | 'whip_left'
  | 'whip_right'
  | 'zoomin'
  | 'cross_zoom'
  | 'glitch_cut'
  | 'split_open'
  | 'circleopen';
export type SplitScreenPresetId = '2_side' | '2_stack' | '3_triptych' | '3_grid' | '4_grid' | 'pip_br' | 'pip_tr';
export type ImpactSfxId = 'whoosh' | 'riser' | 'sub_drop' | 'camera_flash' | 'impact_hit';
export type LocalEffectCategory = 'lut' | 'overlay' | 'sticker' | 'audio';
export type SpeedCurveId = 'none' | 'montage' | 'hero' | 'bullet' | 'jump_cut' | 'flash_in' | 'flash_out' | 'custom';
export type VoiceChangerId = 'none' | 'deep' | 'chipmunk' | 'radio' | 'robot' | 'echo_hall' | 'lofi';
export type ClipAnimationInId = 'none' | 'pop_in' | 'slide_up' | 'slide_down' | 'focus_pull' | 'spin_in';
export type ClipAnimationOutId = 'none' | 'fade_out' | 'zoom_out' | 'slide_down' | 'blur_out';
export type ClipAnimationComboId =
  | 'none'
  | 'ken_burns_in'
  | 'ken_burns_out'
  | 'pendulum'
  | 'beat_pulse'
  | 'handheld';

export interface ClipVideoFx {
  denoise?: boolean; // FFmpeg hqdn3d 3D video denoiser
  deflicker?: boolean; // FFmpeg deflicker LED/timelapse flicker removal
  blurBg?: boolean; // Live blurred video background fill (great for 16:9 inside 9:16!)
  blurBgStrength?: number; // 0.2..1.0 (default 0.65)
  // Built-in Creative Video FX Shaders (0..1 intensity — live preview + 1:1 GPU & FFmpeg export)
  filmGrain?: number; // 35mm organic film grain
  dreamGlow?: number; // Soft cinematic halation / highlight bloom
  rgbSplit?: number; // Chromatic aberration / RGB channel offset
  vhsRetro?: number; // Retro VHS scanlines + analog color drift
  cinemaBars?: number; // 2.39:1 widescreen cinematic letterbox bars
  mosaic?: number; // Procedural pixel mosaic / censor block quantization
  tiltShift?: number; // Miniature tilt-shift selective focus bokeh blur
  oldFilm?: number; // Vintage 8mm archival sepia, scratches & gate flicker
  lightLeak?: number; // Procedural warm anamorphic edge light leak flare
  halation?: number; // True ruby-orange thresholded film halation on extreme specular highlights (>0.82 luma)
  prismEdge?: number; // Optical glass prism edge refraction & ghosting (preserves sharp center)
  anamorphicFlare?: number; // Horizontal warm champagne anamorphic highlight streak flares
  impactShake?: number; // Beat-synced damped camera shake (0..1)
  whipBlur?: number; // Directional whip-pan motion blur on entry (0..1)
}

export interface BeatDetectRequest {
  filePath: string;
  startSec?: number;
  durationSec?: number;
  sensitivity?: number; // 0.2..1.0 (default 0.55)
}

export interface BeatDetectResult {
  ok: boolean;
  bpm: number;
  beatTimesMs: number[]; // relative to clip startSec (0..durationMs)
  error?: string;
}

export interface AudioBoundaryPoint {
  timeMs: number; // relative to startSec (0..durationMs)
  dipDb: number; // dB drop below local average or peak
  durationMs: number;
  confidence: number; // 0..1
  kind: 'silence_gap' | 'energy_dip' | 'regime_shift';
}

export interface AudioBoundaryDetectRequest {
  filePath: string;
  startSec?: number;
  durationSec?: number;
  minGapSec?: number; // minimum spacing between song transitions (default 15s)
  dipThresholdDb?: number; // minimum dB dip below local moving average (default 11 dB)
}

export interface AudioBoundaryDetectResult {
  ok: boolean;
  boundaries: AudioBoundaryPoint[];
  analyzedDurationMs: number;
  error?: string;
}

export interface AudioSegmentPreviewRequest {
  filePath: string;
  startSec: number;
  durationSec?: number; // clamped 1..30s (default 8s)
  savePath?: string;
}

export interface AudioSegmentPreviewResult {
  ok: boolean;
  filePath?: string;
  startSec: number;
  durationSec: number;
  meanDb: number;
  peakDb: number;
  silencePct: number;
  energyProfile: number[]; // 16 normalized RMS buckets (0..1)
  error?: string;
}

export interface ClipAnimation {
  inType?: ClipAnimationInId;
  inDurMs?: number; // default 450ms
  outType?: ClipAnimationOutId;
  outDurMs?: number; // default 450ms
  comboType?: ClipAnimationComboId;
  comboIntensity?: number; // 0.2..1.0 (default 0.65)
}

export interface StabilizeVideoRequest {
  filePath: string;
  smoothing?: number; // 6..30 (default 12)
}

export interface StabilizeVideoResult {
  ok: boolean;
  asset?: MediaAsset;
  error?: string;
}

export interface ClipTransition {
  type: TransitionTypeId;
  durationMs: number;
}

export interface LocalFontItem {
  id: string;
  name: string;
  family: string;
  filePath: string;
  mediaUrl: string;
}

export interface LocalEffectItem {
  id: string;
  name: string;
  category: LocalEffectCategory;
  group?: string; // Auto-detected subfolder / pack name (e.g. 'Our Packs · Cinema', 'Screen', 'SFX')
  subLabel?: string; // e.g. 'SFX', 'Music', 'Screen', 'Multiply'
  filePath: string;
  mediaUrl: string;
  thumbnailUrl?: string | null;
  blendMode?: BlendModeId;
  sizeBytes?: number;
}

export interface ProjectRef {
  name: string;
  projectId?: string;
  projectPath: string | null;
}
export type FileGroup = 'exports' | 'generated' | 'subtitles' | 'sources' | 'backups' | 'project';
export interface ProjectFile {
  filePath: string;
  group: FileGroup;
  updatedAt: number;
  size: number;
  missing: boolean;
  linked?: boolean;
}
export interface ExportInfo {
  width?: number;
  height?: number;
  fps?: number;
  thumbnail?: string | null;
}

export interface RecentProjectEntry {
  projectId?: string;
  exportPaths?: string[];
  latestExport?: string;
  name: string;
  filePath: string;
  updatedAt: number;
  aspectRatio?: AspectRatioId;
  fps?: number;
  durationMs?: number;
  clipCount?: number;
  thumbnailDataUrl?: string | null;
  archived?: boolean;
}

export interface WorkspaceInfo {
  rootDir: string;
  projectsDir: string;
  exportsDir: string;
  upscaledDir: string;
  snapshotsDir: string;
  isCustom: boolean;
  createdSubfolder?: boolean;
  recentProjects: RecentProjectEntry[];
  hasAutosave?: boolean;
  autosaveUpdatedAt?: number;
}

export interface LocalEffectsScanResult {
  ok: boolean;
  folderPath: string;
  items: LocalEffectItem[];
  fonts?: LocalFontItem[];
  fontsDir?: string | null;
  counts: Record<LocalEffectCategory, number>;
  error?: string;
}
export type ExportPresetId =
  | 'source'
  | 'youtube_4k'
  | 'youtube_1080'
  | 'reels'
  | 'instagram_feed'
  | 'twitter_hd'
  | 'vimeo_4k'
  | 'square'
  | 'compact';
export type GroqWhisperModel = 'whisper-large-v3-turbo' | 'whisper-large-v3';
export type AiUpscaleTask =
  | 'studio_sharp'
  | 'ngx_vsr'
  | 'dlssg'
  | 'nr'
  | 'combined_vsr_fps'
  | 'combined_nr_vsr';
export type ExportAiEnhanceId =
  | 'none'
  | 'vsr_2x'
  | 'vsr_4x'
  | 'dlssg_60'
  | 'dlssg_120'
  | 'dlssg_240'
  | 'dlss5_natural'
  | 'dlss5_cinematic';

export type ReviewFlagType = 'remove' | 'replace' | 'ai_edit' | 'review' | 'keep';

export interface MediaAsset {
  id: string;
  name: string;
  filePath: string;
  mediaUrl: string;
  previewUrl?: string;
  isProxied?: boolean;
  kind: MediaKind;
  durationMs: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  codec: string;
  pixFmt?: string;
  isHdr?: boolean; // True for HDR10 (PQ/smpte2084), HLG (arib-std-b67), or BT.2020 Dolby Vision clips
  colorTransfer?: string;
  sizeBytes: number;
  thumbnailDataUrl: string | null;
  filmstripDataUrls: string[];
  waveformPeaks: number[];
  reviewFlag?: ReviewFlagType;
  reviewNote?: string;
}

export interface Track {
  id: string;
  name: string;
  shortLabel: string;
  type: TrackType;
  role?: TrackRole;
  muted: boolean;
  solo?: boolean;
  hidden: boolean;
  locked: boolean;
  volume?: number; // 0..2 (default 1 = 100%)
  pan?: number; // -1 (L) .. 0 (C) .. 1 (R)
  color?: string; // Hex swatch label
  autoDuck?: boolean; // Sidechain auto-ducking whenever Dialogue/Speech is active
  duckAmountDb?: number; // Default -10 dB
}

export interface ClipTransform {
  x: number; // -1..1 relative to canvas width
  y: number; // -1..1 relative to canvas height
  scale: number; // 0.1..4
  boxScaleX?: number; // Optional independent width ratio (used by gapless split-screen presets)
  boxScaleY?: number; // Optional independent height ratio (used by gapless split-screen presets)
  rotation: number; // degrees
  fit: 'cover' | 'contain';
  flipH: boolean;
  flipV: boolean;
  cropTop: number; // 0..0.45
  cropBottom: number; // 0..0.45
  cropLeft: number; // 0..0.45
  cropRight: number; // 0..0.45
  borderRadius: number; // px at 1080 reference
  borderWidth?: number; // 0..24 px border/divider stroke
  borderColor?: string; // hex border stroke color
  faceCropBias?: number; // -0.35..0.35 vertical crop bias (positive shifts upward toward faces/eyes)
  opacity: number; // 0..1
  blendMode?: BlendModeId;
}

export interface ClipColor {
  enabled: boolean;
  brightness: number; // Exposure: -0.5..0.5
  contrast: number; // -0.5..0.5
  highlights: number; // -0.5..0.5
  shadows: number; // -0.5..0.5
  saturation: number; // -1..1
  vibrance: number; // -0.5..0.5
  colorDensity?: number; // Subtractive film saturation (-0.5..1.0): deepens saturated hues like 35mm cinema print without neon glare
  temperature: number; // -1..1 (cool..warm)
  tint: number; // -1..1 (green..magenta)
  fadedFilm: number; // 0..1
  sharpen: number; // 0..1
  vignette: number; // 0..1
  look: ColorLookId;
  intensity: number; // 0..1
  gradientOverlay: GradientOverlayId;
  gradientOpacity: number; // 0..1
  lutPath?: string; // Local .CUBE 3D LUT file path
  lutName?: string;
  // 3-Way Color Wheels (Shadows/Lift, Midtones/Gamma, Highlights/Gain: -0.5..0.5)
  liftR?: number;
  liftG?: number;
  liftB?: number;
  gammaR?: number;
  gammaG?: number;
  gammaB?: number;
  gainR?: number;
  gainG?: number;
  gainB?: number;
}

export interface ClipAudioFx {
  pan: number; // -1 (L) .. 0 (C) .. 1 (R)
  eqBass: number; // -12..12 dB (100Hz)
  eqMid: number; // -12..12 dB (1kHz)
  eqTreble: number; // -12..12 dB (8kHz)
  denoiseStrength: number; // 0..1
  compressor: boolean;
  voiceChanger?: VoiceChangerId;
}

export interface CaptionWord {
  word: string;
  startMs: number;
  endMs: number;
}

export type BackdropScrimId = 'none' | 'bottom_soft' | 'top_soft' | 'radial_soft';

export interface ClipTextStyle {
  text: string;
  subtitle?: string; // Secondary line / role / @handle for Title & Lower Third templates
  titleTemplate?: TitleTemplateId; // When set, renders via Native Motion Graphics Title Engine
  wrapHeadline?: boolean; // Fit a short headline across up to two automatically wrapped lines
  accentHeadline?: boolean; // Render *selected words* in the headline accent color
  letterSpacing?: number; // Extra tracking in em (0..0.6)
  motionInMs?: number; // Title entrance motion duration (ms)
  motionOutMs?: number; // Title exit motion duration (ms)
  words?: CaptionWord[]; // Exact per-word Groq timestamps (timeline ms) for true karaoke sync
  fontFamily?: string; // Built-in or custom .TTF/.OTF family name
  fontFilePath?: string; // Local .TTF/.OTF file path for live FontFace + FFmpeg ASS fontsdir export
  // Independent subtitle typography (allows e.g. calligraphy script headline + crisp serif subtitle)
  subtitleFontFamily?: string;
  subtitleFontFilePath?: string;
  subtitleFontSize?: number; // px at 1080 width ref (defaults to mainFontSize * 0.38)
  subtitleLetterSpacing?: number; // em (0..0.8)
  subtitleColor?: string; // Optional override for subtitle fill color
  subtitleUppercase?: boolean; // Independent casing toggle for subtitle (defaults to uppercase)
  maxWidth?: number; // 0.4..0.96 normalized max canvas width for auto-fit (default 0.88)
  fontSize: number; // px at 1080 width ref
  color: string;
  bgColor: string;
  accentColor: string;
  preset: CaptionPresetId;
  xPos?: number; // Optional normalized horizontal anchor (0.04..0.96)
  yPos: number; // 0.08..0.92
  uppercase: boolean;
  bold: boolean;
  align: 'left' | 'center' | 'right';
  // P1 Universal Typography, Alignment & Readability Toolkit (works across all 100 templates + captions)
  anchorX?: 'left' | 'center' | 'right';
  anchorY?: 'top' | 'middle' | 'bottom';
  autoFit?: boolean; // Default true: scales down long headlines & subtitles so text never clips off canvas edges
  lineHeight?: number; // 0.9..2.0 (default 1.25)
  gradientText?: boolean; // Primary -> Accent horizontal gradient headline fill
  shadowBlur?: number; // 0..40 px at 1080 ref
  shadowOpacity?: number; // 0..1
  shadowOffsetY?: number; // -20..20 px
  shadowColor?: string;
  strokeWidth?: number; // 0..12 px text outline
  strokeColor?: string;
  backdropEnabled?: boolean; // Universal frosted glass / pill backdrop card
  backdropColor?: string;
  backdropOpacity?: number; // 0..1
  backdropRadius?: number; // 0..48 px
  backdropPadding?: number; // 4..48 px
  // Soft feathered gradient scrim behind title (no hard box edges)
  backdropScrim?: BackdropScrimId;
  backdropScrimOpacity?: number; // 0..1 (default 0.48)
  backdropScrimColor?: string; // hex (default '#000000')
  backdropScrimHeight?: number; // 0.15..0.85 normalized coverage (default 0.38)
}

export interface TimelineClip {
  captionSourceId?: string;
  captionOriginalText?: string;
  // Relative word timings retained while editing or translating a caption.
  captionTiming?: CaptionWord[];
  curveWindow?: [number, number];
  id: string;
  trackId: string;
  assetId: string | null;
  kind: 'video' | 'audio' | 'image' | 'text' | 'adjustment' | 'backdrop';
  name: string;
  backdrop?: ClipBackdropConfig;
  timelineStartMs: number;
  durationMs: number;
  sourceStartMs: number;
  sourceDurationMs: number;
  speed: number;
  loop?: boolean; // Seamless loop for animated stickers (.webm/.gif) & video overlays
  pitchLock?: boolean; // Default true: keeps vocal/music pitch locked when speed != 1
  speedCurve?: SpeedCurveId;
  speedCurvePoints?: Array<[number, number]>;
  smoothSlowMo?: boolean;
  volume: number; // 0..2
  muted: boolean;
  disabled?: boolean; // Premiere-style Enable/Disable clip (E)
  reviewFlag?: ReviewFlagType; // Human -> AI review flag (remove/replace/ai_edit/review/keep)
  reviewNote?: string; // Optional short note attached to the review flag
  audioDetached?: boolean; // Set when audio was extracted to an audio track
  originalAssetId?: string; // Saved before AI Upscale / Stabilize so user can 1-click Revert
  aiEnhancedTag?: string; // e.g. 'VSR 2×', 'DLSS-FG 60fps', 'DLSS 5', 'Stabilized'
  fadeInMs: number;
  fadeOutMs: number;
  voiceEnhance: boolean;
  audioFx: ClipAudioFx;
  videoFx?: ClipVideoFx;
  mask?: ClipMask;
  chromaKey?: ClipChromaKey;
  groupId?: string; // Linked clip group (Ctrl+G)
  animation?: ClipAnimation;
  transform: ClipTransform;
  color: ClipColor;
  keyframes?: ClipKeyframes;
  transitionIn?: ClipTransition;
  textStyle?: ClipTextStyle;
}

export interface TimelineMarker {
  beatSourceId?: string;
  id: string;
  timeMs: number;
  label: string;
  color: string;
}

export interface TranscriptWord {
  lyric?: boolean;
  lineStart?: boolean;
  id: string;
  clipId: string;
  // Original media coordinates, independent of clip placement and speed.
  sourceStartMs?: number;
  sourceEndMs?: number;
  word: string;
  startMs: number;
  endMs: number;
  isFiller?: boolean;
  deleted?: boolean;
}

export interface GroqTranscribeRequest {
  /** Recheck a suspect lyric passage within the selected range. */
  reviewLyrics?: boolean;
  provider?: 'local' | 'groq';
  sourceStartMs?: number;
  sourceDurationMs?: number;
  filePath: string;
  apiKey?: string;
  model: GroqWhisperModel;
  mode: 'speech' | 'lyrics';
  language?: string;
  promptHint?: string;
}

export interface GroqTranscribeWord {
  lineStart?: boolean;
  word: string;
  startMs: number;
  endMs: number;
}

export interface GroqTranscribeResult {
  notice?: string;
  ok: boolean;
  words: GroqTranscribeWord[];
  fullText?: string;
  language?: string;
  elapsedMs?: number;
  error?: string;
}

export interface GroqTranslateRequest {
  lines: Array<{ id: string; text: string }>;
  targetLanguage: string;
  apiKey?: string;
}

export interface GroqTranslateResult {
  ok: boolean;
  translations: Array<{ id: string; text: string }>;
  elapsedMs?: number;
  error?: string;
}

export interface ProjectPayload {
  projectId?: string;
  nativeWidth?: number;
  nativeHeight?: number;
  transcriptWords?: TranscriptWord[];
  name: string;
  aspectRatio: AspectRatioId;
  fps: number;
  bgColor: string;
  assets: MediaAsset[];
  tracks: Track[];
  clips: TimelineClip[];
  markers: TimelineMarker[];
  inPointMs: number | null;
  outPointMs: number | null;
  masterAudio?: MasterAudioConfig;
  posterDataUrl?: string | null;
}

export interface RenderRequest {
  id: string;
  source: 'studio' | 'batch' | 'mcp';
  projectPath: string | null;
}

export interface RenderStep {
  at: number;
  stage: ExportProgressEvent['stage'];
  percent: number;
  message: string;
}

export interface RenderJob extends RenderRequest {
  projectId?: string;
  projectName: string;
  startedAt: number;
  finishedAt?: number;
  requestedPath: string;
  outputPath?: string;
  available?: boolean;
  width: number;
  height: number;
  fps: number;
  warning?: string;
  steps: RenderStep[];
}

export type ExportAudioFormat = 'mp3' | 'wav' | 'wav24' | 'flac' | 'opus' | 'm4a';

export interface ExportConfig {
  job?: RenderRequest;
  uniqueOutput?: boolean;
  outputPath: string;
  audioOnly?: boolean;
  audioFormat?: ExportAudioFormat;
  width: number;
  height: number;
  fps: number;
  preset: ExportPresetId;
  encoder: 'auto' | 'nvenc' | 'x264';
  codec?: 'h264' | 'hevc';
  quality: 'fast' | 'balanced' | 'high';
  rateControl?: 'cq' | 'vbr';
  targetBitrateMbps?: number;
  maxBitrateMbps?: number;
  gopFrames?: number;
  audioSampleRate?: 44100 | 48000;
  audioBitrateKbps?: 128 | 192 | 256 | 320;
  audioVoicePolish: boolean;
  audioDuckMusic: boolean;
  useInOutRange?: boolean;
  aiEnhance?: ExportAiEnhanceId;
  performanceMode?: 'smooth' | 'turbo'; // 'smooth' = VRAM-safe (no PC lag), 'turbo' = higher concurrency on >=12GB GPUs
  titleOverlayPaths?: Record<string, string>; // clipId -> lossless RGBA overlay .mov/.mkv/.sdctitle rendered from Canvas2D
  backdropMediaPaths?: Record<
    string,
    { filePath: string; width: number; height: number; fps: number; durationMs: number; loop: boolean }
  >;
}

export interface UpscaleCapabilities {
  available: boolean;
  ffmpegAvailable: boolean;
  vsrAvailable: boolean;
  dlssgAvailable: boolean;
  nrAvailable: boolean;
  engineDir: string | null;
  defaultInstallDir: string;
  downloadUrl: string;
}

export interface NgxInstallProgressEvent {
  stage: 'downloading' | 'extracting' | 'verifying' | 'done' | 'error' | 'cancelled';
  percent: number;
  downloadedBytes?: number;
  totalBytes?: number;
  message: string;
  error?: string;
}

export interface NgxInstallResult {
  ok: boolean;
  capabilities?: UpscaleCapabilities;
  error?: string;
}

export interface AiUpscaleRequest {
  filePath: string;
  outputPath?: string; // Optional explicit destination; defaults to Videos/ShutDaCut Upscaled
  task: AiUpscaleTask;
  vsrScale?: number; // 1 | 1.5 | 2 | 3 | 4
  vsrQuality?: number; // 1..4
  vsrHdr?: boolean;
  targetFps?: number; // 60 | 90 | 120 | 144 | 165 | 180 | 240
  nrStyle?: 'Natural' | 'Cinematic';
  nrIntensity?: number; // 0.2..1.0
}

export interface AiUpscaleProgressEvent {
  stage: 'preparing' | 'processing' | 'muxing' | 'probing' | 'done' | 'error' | 'cancelled';
  percent: number;
  message: string;
  outputPath?: string;
  error?: string;
}

export interface AiUpscaleResult {
  ok: boolean;
  outputPath?: string;
  asset?: MediaAsset;
  tag?: string;
  error?: string;
}

export interface ExportResult {
  jobId?: string;
  ok: boolean;
  outputPath?: string;
  error?: string;
  warning?: string;
}

export interface ExportProgressEvent {
  jobId?: string;
  stage: 'preparing' | 'encoding' | 'done' | 'error' | 'cancelled';
  percent: number;
  message: string;
  speed?: string;
  elapsedSec?: number;
  etaSec?: number | null;
  renderedSec?: number;
  totalSec?: number;
  fps?: number;
  engineLabel?: string;
  completedChunks?: number;
  totalChunks?: number;
  writtenBytes?: number;
  outputBytes?: number;
  warning?: string;
  outputPath?: string;
  error?: string;
}

export interface ExportSizeProbeResult {
  ok: boolean;
  measuredTotalBytes: number;
  sampleBytes: number;
  sampleDurationSec: number;
  totalDurationSec: number;
  isExactFullEncode: boolean;
  measuredBitrateKbps: number;
  encoderUsed?: string;
  error?: string;
}

export interface SystemCapabilities {
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  nvencAvailable: boolean;
  libplaceboVulkanAvailable?: boolean;
  gpuName?: string;
  gpuVramMb?: number;
  encoderLabel: string;
}

export interface AudioSyncClipSpec {
  filePath: string;
  sourceStartMs: number;
  /** Active source duration before speed adjustment. */
  durationMs: number;
  speed?: number;
  pitchLock?: boolean;
}

export interface AudioSyncRequest {
  reference: AudioSyncClipSpec;
  target: AudioSyncClipSpec;
}

export interface AudioSyncResult {
  ok: boolean;
  offsetMs: number;
  confidence: number;
  error?: string;
}

export interface SilenceRange {
  startMs: number;
  endMs: number;
}

export const ASPECT_RATIO_DIMENSIONS: Record<AspectRatioId, { width: number; height: number; label: string; tag: string }> = {
  '9:16': { width: 1080, height: 1920, label: '9:16 Vertical', tag: 'Reels / Shorts' },
  '16:9': { width: 1920, height: 1080, label: '16:9 Landscape', tag: 'YouTube' },
  '1:1': { width: 1080, height: 1080, label: '1:1 Square', tag: 'Feed' },
  '4:5': { width: 1080, height: 1350, label: '4:5 Portrait', tag: 'Instagram' },
};

export const DEFAULT_TRANSFORM: ClipTransform = {
  x: 0,
  y: 0,
  scale: 1,
  rotation: 0,
  fit: 'cover',
  flipH: false,
  flipV: false,
  cropTop: 0,
  cropBottom: 0,
  cropLeft: 0,
  cropRight: 0,
  borderRadius: 0,
  opacity: 1,
  blendMode: 'normal',
};

export const DEFAULT_COLOR: ClipColor = {
  enabled: true,
  brightness: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  saturation: 0,
  vibrance: 0,
  colorDensity: 0,
  temperature: 0,
  tint: 0,
  fadedFilm: 0,
  sharpen: 0,
  vignette: 0,
  liftR: 0,
  liftG: 0,
  liftB: 0,
  gammaR: 0,
  gammaG: 0,
  gammaB: 0,
  gainR: 0,
  gainG: 0,
  gainB: 0,
  look: 'none',
  intensity: 1,
  gradientOverlay: 'none',
  gradientOpacity: 0.35,
};

export const DEFAULT_AUDIO_FX: ClipAudioFx = {
  pan: 0,
  eqBass: 0,
  eqMid: 0,
  eqTreble: 0,
  denoiseStrength: 0,
  compressor: false,
};

export const DEFAULT_MASTER_AUDIO: MasterAudioConfig = {
  enabled: true,
  normalizeLufs: false,
  targetLufs: -14,
  truePeakLimiter: true,
  eqSubBass: 0,
  eqPresence: 0,
  eqAir: 0,
  masterVolume: 1,
};

export const DEFAULT_MASK: ClipMask = {
  shape: 'none',
  x: 0,
  y: 0,
  width: 0.65,
  height: 0.65,
  feather: 0.08,
  rotation: 0,
  invert: false,
};

export const DEFAULT_CHROMA_KEY: ClipChromaKey = {
  enabled: false,
  mode: 'chroma',
  keyColor: '#00D146',
  similarity: 0.28,
  smoothness: 0.12,
  spillSuppress: 0.55,
};

export interface McpBridgeActivity {
  id: string;
  method: string;
  ok: boolean;
  elapsedMs: number;
  at: number;
  summary?: string;
}

export interface McpBridgeStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  host: string;
  bridgeFilePath: string;
  mcpScriptPath: string;
  nodeCommand: string;
  electronCommand: string;
  requestCount: number;
  recentActivity: McpBridgeActivity[];
}

export interface McpRpcRequest {
  reqId: string;
  method: string;
  params: Record<string, unknown>;
}

export interface McpRpcResponse {
  reqId: string;
  ok: boolean;
  data?: unknown;
  error?: string;
  summary?: string;
}

export interface ExtractMediaFramesRequest {
  filePath: string;
  mode?: 'contact_sheet' | 'frames';
  count?: number;
  cols?: number;
  startMs?: number;
  endMs?: number;
  timestampsMs?: number[];
  tileWidth?: number;
  burnTimestamps?: boolean;
  detectScenes?: boolean;
  sceneThreshold?: number;
  saveToDisk?: boolean;
  saveDir?: string;
}

export interface ExtractMediaFramesResult {
  ok: boolean;
  filePath: string;
  durationMs: number;
  width: number;
  height: number;
  fps: number;
  frameTimestampsMs: number[];
  sceneChangeMs?: number[];
  contactSheetBase64?: string;
  contactSheetMimeType?: string;
  contactSheetWidth?: number;
  contactSheetHeight?: number;
  frames?: Array<{ timeMs: number; base64: string; mimeType: string }>;
  savedPath?: string | null;
  error?: string;
}

export interface SaveCustomLutRequest {
  name: string;
  cubeText: string;
  outputPath?: string;
  ref?: ProjectRef;
}

export interface SaveCustomLutResult {
  ok: boolean;
  filePath?: string;
  name?: string;
  error?: string;
}

export interface ListFontsResult {
  bundled: Array<{ family: string; source: 'bundled' }>;
  effectsPack: Array<{ family: string; name: string; filePath: string; source: 'effects_pack' }>;
  system: Array<{ family: string; source: 'system' }>;
}

export interface GpuTelemetry {
  gpuName: string;
  gpuUtilPct: number;
  memUtilPct: number;
  encUtilPct: number;
  decUtilPct: number;
  vramUsedMb: number;
  vramTotalMb: number;
  tempC: number;
  powerW?: number;
  timestamp: number;
}

export interface ShutDaCutBridge {
  getCapabilities: () => Promise<SystemCapabilities>;
  pickMediaFiles: () => Promise<string[]>;
  probeMediaFile: (
    filePath: string,
    options?: { lightweight?: boolean; autoProxy4k?: boolean }
  ) => Promise<MediaAsset>;
  createPreviewProxy: (
    filePath: string,
    options?: { isHdr?: boolean; colorTransfer?: string }
  ) => Promise<{ previewUrl: string; proxyPath: string }>;
  prepareTimelinePreviewProxy: (
    filePath: string,
    sourceStartMs: number
  ) => Promise<{ previewUrl: string; proxyPath: string } | null>;
  checkMissingMedia?: (filePaths: string[]) => Promise<string[]>;
  pickRelinkFile?: (missingFilePath: string) => Promise<string | null>;
  scanFolderForMissing?: (missingFilePaths: string[]) => Promise<Record<string, string>>;
  detectSilence: (
    filePath: string,
    options: { thresholdDb: number; minSilenceMs: number; paddingMs?: number }
  ) => Promise<{ ranges: SilenceRange[]; totalSilentMs: number }>;
  syncAudioClips: (req: AudioSyncRequest) => Promise<AudioSyncResult>;
  detectBeats: (req: BeatDetectRequest) => Promise<BeatDetectResult>;
  detectAudioBoundaries?: (req: AudioBoundaryDetectRequest) => Promise<AudioBoundaryDetectResult>;
  previewAudioSegment?: (req: AudioSegmentPreviewRequest) => Promise<AudioSegmentPreviewResult>;
  dialogueSample: (req: DialogueSample) => Promise<Uint8Array>;
  splitAudioStems: (req: StemSplitRequest, ref?: ProjectRef) => Promise<StemSplitResult>;
  generateImpactSfx?: (sfxId: ImpactSfxId, ref?: ProjectRef) => Promise<{ ok: boolean; asset?: MediaAsset; error?: string }>;
  stabilizeVideoClip: (req: StabilizeVideoRequest, ref?: ProjectRef) => Promise<StabilizeVideoResult>;
  transcribeGroq: (req: GroqTranscribeRequest) => Promise<GroqTranscribeResult>;
  translateCaptionsGroq: (req: GroqTranslateRequest) => Promise<GroqTranslateResult>;
  getGroqKey: () => Promise<string>;
  saveGroqKey: (key: string) => Promise<void>;
  exportSrtFile: (srtContent: string, defaultName: string, ref?: ProjectRef) => Promise<string | null>;
  importSubtitlesFile: () => Promise<{ name: string; content: string } | null>;
  saveSnapshotPng: (dataUrl: string, defaultName: string, ref?: ProjectRef) => Promise<string | null>;
  extractFreezeFrame: (filePath: string, timeSec: number, ref?: ProjectRef) => Promise<MediaAsset>;
  getUpscaleCapabilities: () => Promise<UpscaleCapabilities>;
  runAiUpscale: (req: AiUpscaleRequest, ref?: ProjectRef) => Promise<AiUpscaleResult>;
  cancelAiUpscale: () => Promise<void>;
  onUpscaleProgress: (cb: (event: AiUpscaleProgressEvent) => void) => () => void;
  downloadNgxEngine: () => Promise<NgxInstallResult>;
  cancelNgxDownload: () => Promise<void>;
  importNgxEngineZip: () => Promise<NgxInstallResult>;
  locateNgxEngineFolder: () => Promise<NgxInstallResult>;
  onNgxInstallProgress: (cb: (event: NgxInstallProgressEvent) => void) => () => void;
  generateSampleMedia: () => Promise<MediaAsset[]>;
  pickExportPath: (defaultFileName: string, ref?: ProjectRef, audioFormat?: ExportAudioFormat) => Promise<string | null>;
  pickExportFolder?: (ref?: ProjectRef) => Promise<string | null>;
  probeExportSize?: (project: ProjectPayload, config: ExportConfig) => Promise<ExportSizeProbeResult>;
  getRenderHistory: (projectId: string, projectPath: string | null, jobId?: string) => Promise<RenderJob[]>;
  endRenderPreparation: (id: string, error: string, cancelled: boolean) => Promise<void>;
  previewRender: (project: ProjectPayload, config: ExportConfig) => Promise<{error?: string; exists: boolean; durationMs: number}>;
  checkExportAi: (project: ProjectPayload, config: ExportConfig) => Promise<ExportResult>;
  startExport: (project: ProjectPayload, config: ExportConfig) => Promise<ExportResult>;
  cancelExport: () => Promise<void>;
  onExportProgress: (cb: (event: ExportProgressEvent) => void) => () => void;
  canUseNativeGpuExport?: (project: ProjectPayload, config: ExportConfig) => Promise<boolean>;
  openRenderMonitor?: () => Promise<void>;
  setRenderMonitorAlwaysOnTop?: (pinned: boolean) => Promise<boolean>;
  getGpuTelemetry?: () => Promise<GpuTelemetry | null>;
  reportRenderPrepProgress?: (event: ExportProgressEvent) => void;
  beginTitleOverlayEncode?: (req: {
    clipId: string;
    width: number;
    height: number;
    fps: number;
    format?: 'sdctitle' | 'mkv' | 'mp4';
  }) => Promise<{ ok: boolean; sessionId?: string; filePath?: string; error?: string }>;
  writeTitleOverlayFrame?: (req: {
    sessionId: string;
    rgba: Uint8Array;
    repeat?: number;
    x?: number;
    y?: number;
    w?: number;
    h?: number;
  }) => Promise<{ ok: boolean; error?: string }>;
  endTitleOverlayEncode?: (req: {
    sessionId: string;
    loopToDurationSec?: number;
  }) => Promise<{ ok: boolean; filePath?: string; error?: string }>;
  cleanupTitleOverlays?: (filePaths: string[]) => Promise<void>;
  revealInFolder: (filePath: string) => Promise<void>;
  getEffectsPackFolder: () => Promise<string>;
  chooseEffectsPackFolder: () => Promise<LocalEffectsScanResult>;
  scanEffectsPack: (folderPath?: string) => Promise<LocalEffectsScanResult>;
  openEffectsPackFolder?: (folderPath?: string) => Promise<boolean>;
  pickCubeLutFile: () => Promise<{ filePath: string; name: string } | null>;
  pickMatteFile?: () => Promise<{ filePath: string; mediaUrl: string; name: string } | null>;
  getSmartMaskCapabilities?: () => Promise<SmartMaskCapabilities>;
  downloadSmartMaskModel?: (engine: SmartMaskEngineId) => Promise<{ ok: boolean; error?: string; modelPath?: string }>;
  previewSmartMaskFrame?: (req: SmartMaskPreviewRequest) => Promise<SmartMaskPreviewResult>;
  trackSmartMaskClip?: (req: SmartMaskTrackRequest, ref?: ProjectRef) => Promise<SmartMaskTrackResult>;
  cancelSmartMask?: () => Promise<void>;
  onSmartMaskProgress?: (cb: (ev: SmartMaskProgressEvent) => void) => () => void;
  readLutFile: (filePath: string) => Promise<string | null>;
  saveCustomCubeLut?: (req: SaveCustomLutRequest) => Promise<SaveCustomLutResult>;
  extractMediaFrames?: (req: ExtractMediaFramesRequest) => Promise<ExtractMediaFramesResult>;
  listAvailableFonts?: () => Promise<ListFontsResult>;
  saveProjectFile: (
    json: string,
    defaultName: string,
    existingFilePath?: string | null,
    forceSaveAs?: boolean
  ) => Promise<string | null>;
  openProjectFile: (specificFilePath?: string) => Promise<{ filePath: string; json: string } | null>;
  projectFiles: (ref: ProjectRef, liveSources?: string[]) => Promise<ProjectFile[]>;
  exportInfo: (filePath: string) => Promise<ExportInfo>;
  recoverCopy: (filePath:string) => Promise<string>;
  linkExports: (ref: ProjectRef) => Promise<number>;
  unlinkExport: (ref: ProjectRef, filePath: string) => Promise<void>;
  projectExportDir: (ref: ProjectRef, preview: boolean) => Promise<string>;
  listProjects: () => Promise<RecentProjectEntry[]>;
  duplicateProjectFile: (filePath: string) => Promise<RecentProjectEntry | null>;
  deleteProjectFile: (filePath: string) => Promise<boolean>;
  archiveProjectFile: (filePath: string, archived: boolean) => Promise<{ ok: boolean; newPath?: string; error?: string }>;
  getWorkspaceInfo: () => Promise<WorkspaceInfo>;
  chooseWorkspaceFolder: () => Promise<WorkspaceInfo | null>;
  resetWorkspaceFolder: () => Promise<WorkspaceInfo>;
  openWorkspaceFolder: (subfolder?: 'root' | 'projects' | 'exports' | 'upscaled' | 'snapshots') => Promise<void>;
  writeAutosave: (json: string, projectPath?: string | null) => Promise<string>;
  writeExitAutosave: (json: string, projectPath?: string | null) => boolean;
  readAutosave: (choose?: boolean) => Promise<{ filePath: string; json: string; updatedAt: number } | null>;
  clearAutosave: () => Promise<void>;
  saveSnapshotDirect: (dataUrl: string, fileName?: string, ref?: ProjectRef) => Promise<string>;
  renderFrameFallbackFfmpeg?: (req: {
    filePath: string;
    timeSec: number;
    width: number;
    height: number;
  }) => Promise<{ ok: boolean; dataUrl?: string; width?: number; height?: number; error?: string }>;
  saveProjectDirect: (json: string, projectName: string, explicitPath?: string) => Promise<string>;
  getMcpStatus: () => Promise<McpBridgeStatus>;
  setMcpEnabled: (enabled: boolean) => Promise<McpBridgeStatus>;
  onMcpRequest: (cb: (req: McpRpcRequest) => void) => () => void;
  sendMcpResponse: (res: McpRpcResponse) => void;
  windowControl: (action: 'minimize' | 'maximize' | 'close') => Promise<void>;
  getPathForFile: (file: File) => string;
}

declare global {
  interface Window {
    shutdacut?: ShutDaCutBridge;
  }
}
