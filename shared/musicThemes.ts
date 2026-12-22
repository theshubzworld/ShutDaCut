import { sourceOffsetMs } from './speedCurves';
import type {
  CaptionPresetId,
  ClipBackdropConfig,
  MediaAsset,
  MusicBackdropThemeId,
  MusicThemeCategory,
  TimelineClip,
} from './types';

export interface MusicBackdropPalette {
  id: string;
  name: string;
  primary: string;
  secondary: string;
  accent: string;
}

export interface MusicThemeSpec {
  id: MusicBackdropThemeId;
  name: string;
  category: MusicThemeCategory;
  shortDesc: string;
  mood: string;
  pairedLyricPreset: CaptionPresetId;
  pairedLyricLabel: string;
  defaultPaletteId: string;
  palettes: MusicBackdropPalette[];
  defaultSpeed: number;
  defaultIntensity: number;
  defaultDimForLyrics: number;
  defaultAudioReactive: boolean;
  previewCss: string;
}

export const MUSIC_THEME_CATEGORIES: Array<{ id: 'all' | MusicThemeCategory; label: string }> = [
  { id: 'all', label: 'All (16)' },
  { id: 'visualizer', label: 'Visualizer' },
  { id: 'romantic', label: 'Romantic' },
  { id: 'lofi', label: 'Lo-Fi' },
  { id: 'stage', label: 'Stage' },
  { id: 'devotional', label: 'Devotional' },
];

export const RICH_LYRIC_PRESETS: ReadonlySet<CaptionPresetId> = new Set<CaptionPresetId>([
  'apple_live',
  'active_pill',
  'poetry_serif',
  'glass_card',
  'word_reveal',
  'beat_pop',
]);

export function isRichLyricPreset(preset?: CaptionPresetId): boolean {
  return Boolean(preset && RICH_LYRIC_PRESETS.has(preset));
}

export const MUSIC_LYRIC_STYLE_LIST: Array<{
  id: CaptionPresetId;
  label: string;
  shortDesc: string;
  badge?: string;
}> = [
  { id: 'apple_live', label: 'Apple Live', shortDesc: 'Dimmed upcoming words that glow bright as sung', badge: 'Music' },
  { id: 'active_pill', label: 'Active Pill', shortDesc: 'Glowing accent pill highlights the active word', badge: 'Music' },
  { id: 'poetry_serif', label: 'Poetry Serif', shortDesc: 'Wide-tracked warm cinema serif with soft bloom', badge: 'Music' },
  { id: 'glass_card', label: 'Glass Card', shortDesc: 'Frosted translucent dark card with gold accent', badge: 'Music' },
  { id: 'word_reveal', label: 'Word Reveal', shortDesc: 'Words appear one-by-one right on vocal cue', badge: 'Music' },
  { id: 'beat_pop', label: 'Beat Pop', shortDesc: 'Bold neon display text with punchy active pop', badge: 'Music' },
  { id: 'minimal', label: 'Minimal', shortDesc: 'Clean dark bar subtitle' },
  { id: 'hormozi', label: 'Bold', shortDesc: 'High-impact uppercase reel captions' },
  { id: 'karaoke', label: 'Karaoke', shortDesc: 'Classic highlighted sweep bar' },
  { id: 'neon', label: 'Neon', shortDesc: 'Bright cyan outline glow' },
  { id: 'cinema', label: 'Cinema', shortDesc: 'Classic understated film subtitle' },
];

export const MUSIC_THEMES: MusicThemeSpec[] = [
  {
    id: 'apple_aurora',
    name: 'Apple Aurora',
    category: 'romantic',
    shortDesc: 'Silky drifting color mesh behind glowing sing-along lyrics',
    mood: 'Pop · Romantic · Hindi',
    pairedLyricPreset: 'apple_live',
    pairedLyricLabel: 'Apple Live',
    defaultPaletteId: 'midnight_berry',
    palettes: [
      { id: 'midnight_berry', name: 'Midnight Berry', primary: '#1E1148', secondary: '#7C2AE8', accent: '#FF4D8D' },
      { id: 'sunset_amber', name: 'Sunset Amber', primary: '#240E1A', secondary: '#C2410C', accent: '#F59E0B' },
      { id: 'ocean_emerald', name: 'Ocean Emerald', primary: '#081F2C', secondary: '#0F766E', accent: '#38BDF8' },
      { id: 'rose_gold', name: 'Rose Gold', primary: '#22101B', secondary: '#9D174D', accent: '#FBBF24' },
    ],
    defaultSpeed: 1.0,
    defaultIntensity: 0.9,
    defaultDimForLyrics: 0.22,
    defaultAudioReactive: true,
    previewCss:
      'radial-gradient(circle at 22% 28%, #7C2AE8 0%, transparent 58%), radial-gradient(circle at 78% 72%, #FF4D8D 0%, transparent 56%), linear-gradient(135deg, #0D0824 0%, #1E1148 100%)',
  },
  {
    id: 'spotify_vinyl',
    name: 'Spotify Vinyl',
    category: 'lofi',
    shortDesc: 'Blurred cover canvas with spinning vinyl record & kinetic pill lyrics',
    mood: 'Songs · Singles · Reels',
    pairedLyricPreset: 'active_pill',
    pairedLyricLabel: 'Active Pill',
    defaultPaletteId: 'amber_vinyl',
    palettes: [
      { id: 'amber_vinyl', name: 'Amber Sleeve', primary: '#1A110A', secondary: '#92400E', accent: '#F28C28' },
      { id: 'crimson_soul', name: 'Crimson Soul', primary: '#1F0911', secondary: '#9F1239', accent: '#FB7185' },
      { id: 'emerald_lo', name: 'Emerald Lo-Fi', primary: '#081B18', secondary: '#065F46', accent: '#34D399' },
      { id: 'cobalt_club', name: 'Cobalt Club', primary: '#091026', secondary: '#1D4ED8', accent: '#60A5FA' },
    ],
    defaultSpeed: 1.0,
    defaultIntensity: 0.85,
    defaultDimForLyrics: 0.26,
    defaultAudioReactive: true,
    previewCss:
      'radial-gradient(circle at 50% 42%, #18181B 0%, #18181B 22%, #F28C28 24%, #27272A 26%, #111318 42%, transparent 44%), radial-gradient(circle at 50% 42%, rgba(242,140,40,0.45) 0%, #1A110A 78%)',
  },
  {
    id: 'golden_bokeh',
    name: 'Golden Bokeh',
    category: 'romantic',
    shortDesc: 'Warm out-of-focus bokeh orbs & drifting film dust for poetry',
    mood: 'Sufi · Acoustic · Slow-Reverb',
    pairedLyricPreset: 'poetry_serif',
    pairedLyricLabel: 'Poetry Serif',
    defaultPaletteId: 'bollywood_gold',
    palettes: [
      { id: 'bollywood_gold', name: 'Bollywood Gold', primary: '#140D06', secondary: '#78350F', accent: '#FBBF24' },
      { id: 'champagne_rose', name: 'Champagne Rose', primary: '#180C12', secondary: '#831843', accent: '#FDBA74' },
      { id: 'candle_ember', name: 'Candle Ember', primary: '#140908', secondary: '#9A3412', accent: '#FB923C' },
      { id: 'moonlit_silver', name: 'Moonlit Silver', primary: '#0B1120', secondary: '#334155', accent: '#E2E8F0' },
    ],
    defaultSpeed: 0.85,
    defaultIntensity: 0.9,
    defaultDimForLyrics: 0.24,
    defaultAudioReactive: true,
    previewCss:
      'radial-gradient(circle at 24% 35%, rgba(251,191,36,0.55) 0%, transparent 26%), radial-gradient(circle at 75% 28%, rgba(245,158,11,0.4) 0%, transparent 32%), radial-gradient(circle at 60% 78%, rgba(253,186,116,0.38) 0%, transparent 28%), linear-gradient(160deg, #140D06 0%, #2B1707 100%)',
  },
  {
    id: 'bass_halo',
    name: 'Bass Halo',
    category: 'visualizer',
    shortDesc: 'Audio-reactive spectrum ring & energy wave synced to every beat',
    mood: 'EDM · Punjabi · Hip-Hop',
    pairedLyricPreset: 'beat_pop',
    pairedLyricLabel: 'Beat Pop',
    defaultPaletteId: 'cyber_orange',
    palettes: [
      { id: 'cyber_orange', name: 'Signal Flame', primary: '#090B12', secondary: '#EA580C', accent: '#38BDF8' },
      { id: 'electric_violet', name: 'Electric Violet', primary: '#0A0716', secondary: '#9333EA', accent: '#22D3EE' },
      { id: 'acid_emerald', name: 'Acid Emerald', primary: '#051210', secondary: '#10B981', accent: '#FACC15' },
      { id: 'crimson_bass', name: 'Crimson Bass', primary: '#12060B', secondary: '#E11D48', accent: '#F97316' },
    ],
    defaultSpeed: 1.1,
    defaultIntensity: 1.0,
    defaultDimForLyrics: 0.2,
    defaultAudioReactive: true,
    previewCss:
      'radial-gradient(circle at 50% 44%, transparent 22%, rgba(56,189,248,0.85) 25%, rgba(234,88,12,0.7) 30%, transparent 45%), linear-gradient(160deg, #090B12 0%, #161026 100%)',
  },
  {
    id: 'rainy_night',
    name: 'Rainy Night',
    category: 'lofi',
    shortDesc: 'Soft neon city window bokeh with animated falling rain streaks',
    mood: 'Lo-Fi · Sad · Late Night',
    pairedLyricPreset: 'glass_card',
    pairedLyricLabel: 'Glass Card',
    defaultPaletteId: 'monsoon_neon',
    palettes: [
      { id: 'monsoon_neon', name: 'Monsoon Neon', primary: '#09101D', secondary: '#1D4ED8', accent: '#F59E0B' },
      { id: 'tokyo_rain', name: 'Tokyo Rain', primary: '#0E0B1A', secondary: '#BE185D', accent: '#38BDF8' },
      { id: 'teal_storm', name: 'Teal Storm', primary: '#071419', secondary: '#0F766E', accent: '#FDBA74' },
      { id: 'noir_drizzle', name: 'Noir Drizzle', primary: '#0B0D12', secondary: '#334155', accent: '#94A3B8' },
    ],
    defaultSpeed: 1.0,
    defaultIntensity: 0.9,
    defaultDimForLyrics: 0.26,
    defaultAudioReactive: true,
    previewCss:
      'radial-gradient(circle at 28% 42%, rgba(245,158,11,0.45) 0%, transparent 28%), radial-gradient(circle at 74% 52%, rgba(56,189,248,0.4) 0%, transparent 32%), repeating-linear-gradient(108deg, rgba(255,255,255,0.12) 0px, rgba(255,255,255,0.12) 1px, transparent 1px, transparent 14px), linear-gradient(180deg, #09101D 0%, #101A2F 100%)',
  },
  {
    id: 'synthwave_grid',
    name: 'Synthwave Grid',
    category: 'stage',
    shortDesc: 'Retro perspective neon horizon grid & glowing synth sun',
    mood: 'Phonk · Retro · Synth',
    pairedLyricPreset: 'beat_pop',
    pairedLyricLabel: 'Beat Pop',
    defaultPaletteId: 'outrun_pink',
    palettes: [
      { id: 'outrun_pink', name: 'Outrun Pink', primary: '#120624', secondary: '#EC4899', accent: '#22D3EE' },
      { id: 'laser_gold', name: 'Laser Gold', primary: '#13081C', secondary: '#F97316', accent: '#FACC15' },
      { id: 'matrix_cyan', name: 'Cyber Cyan', primary: '#05111B', secondary: '#06B6D4', accent: '#A855F7' },
      { id: 'crimson_arcade', name: 'Crimson Arcade', primary: '#180512', secondary: '#F43F5E', accent: '#38BDF8' },
    ],
    defaultSpeed: 1.0,
    defaultIntensity: 0.95,
    defaultDimForLyrics: 0.24,
    defaultAudioReactive: true,
    previewCss:
      'radial-gradient(circle at 50% 42%, #FACC15 0%, #EC4899 24%, transparent 34%), linear-gradient(180deg, #120624 0%, #2C0B4B 52%, #0C0518 53%, #1A0836 100%)',
  },
  {
    id: 'deep_nebula',
    name: 'Deep Nebula',
    category: 'devotional',
    shortDesc: 'Parallax twinkling starfield drifting through glowing cosmic mist',
    mood: 'Ambient · Devotional · Quotes',
    pairedLyricPreset: 'apple_live',
    pairedLyricLabel: 'Apple Live',
    defaultPaletteId: 'cosmos_indigo',
    palettes: [
      { id: 'cosmos_indigo', name: 'Cosmos Indigo', primary: '#050816', secondary: '#4338CA', accent: '#38BDF8' },
      { id: 'andromeda_rose', name: 'Andromeda Rose', primary: '#0B0617', secondary: '#9333EA', accent: '#F472B6' },
      { id: 'emerald_aurora', name: 'Emerald Space', primary: '#040F14', secondary: '#0D9488', accent: '#A7F3D0' },
      { id: 'solar_dust', name: 'Solar Dust', primary: '#0E0908', secondary: '#B45309', accent: '#FDE68A' },
    ],
    defaultSpeed: 0.85,
    defaultIntensity: 0.9,
    defaultDimForLyrics: 0.18,
    defaultAudioReactive: true,
    previewCss:
      'radial-gradient(circle at 30% 35%, rgba(67,56,202,0.55) 0%, transparent 50%), radial-gradient(circle at 72% 65%, rgba(56,189,248,0.42) 0%, transparent 48%), linear-gradient(155deg, #050816 0%, #0F172A 100%)',
  },
  {
    id: 'silk_waves',
    name: 'Silk Waves',
    category: 'stage',
    shortDesc: 'Layered translucent glowing silk ribbons with word-by-word reveal',
    mood: 'Chill · Storytelling · Minimal',
    pairedLyricPreset: 'word_reveal',
    pairedLyricLabel: 'Word Reveal',
    defaultPaletteId: 'ocean_silk',
    palettes: [
      { id: 'ocean_silk', name: 'Ocean Silk', primary: '#07111F', secondary: '#0284C7', accent: '#2DD4BF' },
      { id: 'velvet_plum', name: 'Velvet Plum', primary: '#130A1E', secondary: '#7E22CE', accent: '#FB7185' },
      { id: 'warm_sand', name: 'Warm Gold', primary: '#14100C', secondary: '#D97706', accent: '#FDE68A' },
      { id: 'slate_mono', name: 'Slate Mono', primary: '#0A0D12', secondary: '#475569', accent: '#E2E8F0' },
    ],
    defaultSpeed: 1.0,
    defaultIntensity: 0.9,
    defaultDimForLyrics: 0.22,
    defaultAudioReactive: true,
    previewCss:
      'linear-gradient(150deg, #07111F 0%, #0C253E 45%, rgba(45,212,191,0.35) 68%, #07111F 100%)',
  },
  {
    id: 'cassette_deck',
    name: 'Cassette Deck',
    category: 'lofi',
    shortDesc: 'Retro spinning dual-spool cassette tape with warm analog haze',
    mood: '90s · Lo-Fi · Nostalgic',
    pairedLyricPreset: 'glass_card',
    pairedLyricLabel: 'Glass Card',
    defaultPaletteId: 'retro_amber',
    palettes: [
      { id: 'retro_amber', name: 'Retro Amber', primary: '#160F0A', secondary: '#B45309', accent: '#F59E0B' },
      { id: 'midnight_tape', name: 'Midnight Tape', primary: '#0B1020', secondary: '#2563EB', accent: '#38BDF8' },
      { id: 'cherry_90s', name: '90s Cherry', primary: '#1C0A12', secondary: '#BE123C', accent: '#FDA4AF' },
      { id: 'mint_walkman', name: 'Mint Walkman', primary: '#071715', secondary: '#0D9488', accent: '#5EEAD4' },
    ],
    defaultSpeed: 1.0,
    defaultIntensity: 0.9,
    defaultDimForLyrics: 0.24,
    defaultAudioReactive: true,
    previewCss:
      'radial-gradient(circle at 34% 46%, #0B0D12 0%, #0B0D12 8%, #F59E0B 10%, transparent 13%), radial-gradient(circle at 66% 46%, #0B0D12 0%, #0B0D12 8%, #F59E0B 10%, transparent 13%), linear-gradient(155deg, #160F0A 0%, #2C1A0E 55%, #120B07 100%)',
  },
  {
    id: 'soundwave_bars',
    name: 'Soundwave Bars',
    category: 'visualizer',
    shortDesc: 'Symmetrical floating equalizer bars with glowing reflection floor',
    mood: 'Punjabi · Rap · Audiogram',
    pairedLyricPreset: 'active_pill',
    pairedLyricLabel: 'Active Pill',
    defaultPaletteId: 'signal_wave',
    palettes: [
      { id: 'signal_wave', name: 'Signal Wave', primary: '#0A0B12', secondary: '#F28C28', accent: '#38BDF8' },
      { id: 'neon_magenta', name: 'Neon Magenta', primary: '#120718', secondary: '#DB2777', accent: '#A855F7' },
      { id: 'emerald_pulse', name: 'Emerald Pulse', primary: '#061411', secondary: '#10B981', accent: '#A3E635' },
      { id: 'ice_chrome', name: 'Ice Chrome', primary: '#080D16', secondary: '#3B82F6', accent: '#E2E8F0' },
    ],
    defaultSpeed: 1.0,
    defaultIntensity: 1.0,
    defaultDimForLyrics: 0.18,
    defaultAudioReactive: true,
    previewCss:
      'repeating-linear-gradient(90deg, transparent 0px, transparent 5px, rgba(56,189,248,0.65) 5px, rgba(242,140,40,0.75) 8px, transparent 8px, transparent 13px), linear-gradient(180deg, #0A0B12 0%, #161829 50%, #0A0B12 100%)',
  },
  {
    id: 'firefly_night',
    name: 'Firefly Night',
    category: 'romantic',
    shortDesc: 'Moonlit twilight haze with drifting glowing fireflies & light shafts',
    mood: 'Sufi · Acoustic · Unplugged',
    pairedLyricPreset: 'poetry_serif',
    pairedLyricLabel: 'Poetry Serif',
    defaultPaletteId: 'twilight_gold',
    palettes: [
      { id: 'twilight_gold', name: 'Twilight Gold', primary: '#07111A', secondary: '#1E3A5F', accent: '#FDE047' },
      { id: 'emerald_forest', name: 'Forest Mist', primary: '#061412', secondary: '#115E59', accent: '#BEF264' },
      { id: 'indigo_moon', name: 'Indigo Moon', primary: '#090A1C', secondary: '#3730A3', accent: '#FDBA74' },
      { id: 'velvet_dusk', name: 'Velvet Dusk', primary: '#140B16', secondary: '#581C87', accent: '#FDE68A' },
    ],
    defaultSpeed: 0.9,
    defaultIntensity: 0.92,
    defaultDimForLyrics: 0.22,
    defaultAudioReactive: true,
    previewCss:
      'radial-gradient(circle at 26% 36%, rgba(253,224,71,0.75) 0%, transparent 10%), radial-gradient(circle at 68% 48%, rgba(253,224,71,0.65) 0%, transparent 9%), radial-gradient(circle at 46% 72%, rgba(253,224,71,0.55) 0%, transparent 11%), linear-gradient(165deg, #07111A 0%, #10253B 100%)',
  },
  {
    id: 'prism_tunnel',
    name: 'Prism Tunnel',
    category: 'visualizer',
    shortDesc: 'Infinite 3D neon hexagonal rings zooming forward to every bass hit',
    mood: 'EDM · Phonk · Club',
    pairedLyricPreset: 'beat_pop',
    pairedLyricLabel: 'Beat Pop',
    defaultPaletteId: 'cyber_prism',
    palettes: [
      { id: 'cyber_prism', name: 'Cyber Prism', primary: '#090516', secondary: '#A855F7', accent: '#22D3EE' },
      { id: 'hyper_crimson', name: 'Hyper Crimson', primary: '#13050B', secondary: '#F43F5E', accent: '#FB923C' },
      { id: 'toxic_laser', name: 'Laser Acid', primary: '#06120B', secondary: '#10B981', accent: '#FACC15' },
      { id: 'gold_vault', name: 'Gold Vault', primary: '#110D06', secondary: '#D97706', accent: '#FEF08A' },
    ],
    defaultSpeed: 1.1,
    defaultIntensity: 1.0,
    defaultDimForLyrics: 0.22,
    defaultAudioReactive: true,
    previewCss:
      'repeating-radial-gradient(circle at 50% 48%, transparent 0px, transparent 9px, rgba(34,211,238,0.45) 10px, rgba(168,85,247,0.55) 12px, transparent 13px), linear-gradient(160deg, #090516 0%, #190B33 100%)',
  },
  {
    id: 'sakura_drift',
    name: 'Sakura Drift',
    category: 'romantic',
    shortDesc: 'Dreamy pastel twilight sky with softly tumbling petals & sunlit bokeh',
    mood: 'Romantic · Soft Pop · Anime',
    pairedLyricPreset: 'apple_live',
    pairedLyricLabel: 'Apple Live',
    defaultPaletteId: 'blossom_dusk',
    palettes: [
      { id: 'blossom_dusk', name: 'Blossom Dusk', primary: '#1D0E1D', secondary: '#9D174D', accent: '#FBCFE8' },
      { id: 'peach_sunset', name: 'Peach Sunset', primary: '#211014', secondary: '#C2410C', accent: '#FED7AA' },
      { id: 'lavender_sky', name: 'Lavender Sky', primary: '#130E24', secondary: '#6D28D9', accent: '#DDD6FE' },
      { id: 'moon_ivory', name: 'Moon Ivory', primary: '#0F1524', secondary: '#334155', accent: '#F8FAFC' },
    ],
    defaultSpeed: 0.9,
    defaultIntensity: 0.92,
    defaultDimForLyrics: 0.22,
    defaultAudioReactive: true,
    previewCss:
      'radial-gradient(ellipse at 32% 35%, rgba(251,207,232,0.55) 0%, transparent 18%), radial-gradient(ellipse at 70% 58%, rgba(244,114,182,0.48) 0%, transparent 22%), linear-gradient(155deg, #1D0E1D 0%, #4A1538 55%, #180A1C 100%)',
  },
  {
    id: 'stage_beams',
    name: 'Stage Beams',
    category: 'stage',
    shortDesc: 'Volumetric concert spotlights sweeping through atmospheric stage haze',
    mood: 'Concert · Ballad · Dramatic',
    pairedLyricPreset: 'apple_live',
    pairedLyricLabel: 'Apple Live',
    defaultPaletteId: 'arena_gold',
    palettes: [
      { id: 'arena_gold', name: 'Arena Gold', primary: '#090B11', secondary: '#D97706', accent: '#FEF08A' },
      { id: 'royal_blue', name: 'Royal Stage', primary: '#070D1B', secondary: '#2563EB', accent: '#7DD3FC' },
      { id: 'crimson_show', name: 'Crimson Show', primary: '#14070D', secondary: '#E11D48', accent: '#FDBA74' },
      { id: 'violet_live', name: 'Violet Live', primary: '#0D0819', secondary: '#9333EA', accent: '#F0ABFC' },
    ],
    defaultSpeed: 1.0,
    defaultIntensity: 0.95,
    defaultDimForLyrics: 0.24,
    defaultAudioReactive: true,
    previewCss:
      'conic-gradient(from 165deg at 20% 0%, transparent 0deg, rgba(254,240,138,0.42) 14deg, transparent 28deg), conic-gradient(from 195deg at 80% 0%, transparent 0deg, rgba(217,119,6,0.45) 14deg, transparent 28deg), linear-gradient(180deg, #090B11 0%, #171B26 100%)',
  },
  {
    id: 'pulse_ripples',
    name: 'Pulse Ripples',
    category: 'lofi',
    shortDesc: 'Concentric dark water sonar ripples radiating outward on every beat',
    mood: 'Sad · Slow-Reverb · Minimal',
    pairedLyricPreset: 'word_reveal',
    pairedLyricLabel: 'Word Reveal',
    defaultPaletteId: 'midnight_ripple',
    palettes: [
      { id: 'midnight_ripple', name: 'Midnight Pool', primary: '#070D17', secondary: '#0284C7', accent: '#7DD3FC' },
      { id: 'heartbreak_rose', name: 'Heartbreak Rose', primary: '#140911', secondary: '#BE185D', accent: '#FDA4AF' },
      { id: 'obsidian_gold', name: 'Obsidian Gold', primary: '#0D0B09', secondary: '#B45309', accent: '#FDE68A' },
      { id: 'silver_mist', name: 'Silver Mist', primary: '#0A0D12', secondary: '#475569', accent: '#E2E8F0' },
    ],
    defaultSpeed: 0.9,
    defaultIntensity: 0.92,
    defaultDimForLyrics: 0.2,
    defaultAudioReactive: true,
    previewCss:
      'radial-gradient(circle at 50% 48%, rgba(125,211,252,0.22) 0%, transparent 18%, rgba(2,132,199,0.4) 24%, transparent 27%, rgba(125,211,252,0.3) 38%, transparent 41%, #070D17 75%)',
  },
  {
    id: 'sacred_embers',
    name: 'Sacred Mandala',
    category: 'devotional',
    shortDesc: 'Slowly rotating golden temple mandala halo with rising diya embers',
    mood: 'Bhajan · Devotional · Festive',
    pairedLyricPreset: 'poetry_serif',
    pairedLyricLabel: 'Poetry Serif',
    defaultPaletteId: 'temple_saffron',
    palettes: [
      { id: 'temple_saffron', name: 'Temple Saffron', primary: '#1A0B05', secondary: '#EA580C', accent: '#FDE047' },
      { id: 'divine_lotus', name: 'Divine Lotus', primary: '#1B0914', secondary: '#BE185D', accent: '#FDBA74' },
      { id: 'krishna_peacock', name: 'Peacock Blue', primary: '#071420', secondary: '#0E7490', accent: '#FACC15' },
      { id: 'shiva_indigo', name: 'Rudra Indigo', primary: '#0A0A1B', secondary: '#4338CA', accent: '#F59E0B' },
    ],
    defaultSpeed: 0.75,
    defaultIntensity: 0.95,
    defaultDimForLyrics: 0.22,
    defaultAudioReactive: true,
    previewCss:
      'radial-gradient(circle at 50% 44%, rgba(253,224,71,0.55) 0%, rgba(234,88,12,0.38) 26%, transparent 52%), linear-gradient(180deg, #1A0B05 0%, #2E1206 100%)',
  },
];

export function getMusicTheme(themeId?: MusicBackdropThemeId | string): MusicThemeSpec {
  return MUSIC_THEMES.find((t) => t.id === themeId) ?? MUSIC_THEMES[0];
}

export function buildDefaultBackdropConfig(
  themeId: MusicBackdropThemeId,
  options?: { coverAssetId?: string | null; audioReactive?: boolean }
): ClipBackdropConfig {
  const spec = getMusicTheme(themeId);
  const pal = spec.palettes.find((p) => p.id === spec.defaultPaletteId) ?? spec.palettes[0];
  return {
    themeId: spec.id,
    paletteId: pal.id,
    primaryColor: pal.primary,
    secondaryColor: pal.secondary,
    accentColor: pal.accent,
    speed: spec.defaultSpeed,
    intensity: spec.defaultIntensity,
    dimForLyrics: spec.defaultDimForLyrics,
    audioReactive: options?.audioReactive ?? spec.defaultAudioReactive,
    coverAssetId: options?.coverAssetId ?? null,
    vinylSpin: spec.id === 'spotify_vinyl',
  };
}

/**
 * Deterministic timeline audio energy sampler (0..1) from active audio/video waveformPeaks.
 * Identical in 60fps live preview, scrubbing, and frame-by-frame export!
 */
export function sampleTimelineAudioEnergy(
  clips: TimelineClip[],
  assetMap: Map<string, MediaAsset>,
  timeMs: number,
  hiddenOrMutedTrackIds?: Set<string>
): { energy: number; bands: number[] } {
  const bandCount = 32;
  const bands = new Array<number>(bandCount).fill(0);
  let maxEnergy = 0;

  for (const clip of clips) {
    if (clip.disabled || clip.muted || clip.volume <= 0.01) continue;
    if (clip.kind !== 'audio' && clip.kind !== 'video') continue;
    if (hiddenOrMutedTrackIds?.has(clip.trackId)) continue;
    if (timeMs < clip.timelineStartMs || timeMs > clip.timelineStartMs + clip.durationMs) continue;
    if (!clip.assetId) continue;

    const asset = assetMap.get(clip.assetId);
    if (!asset || !asset.hasAudio || !asset.waveformPeaks || asset.waveformPeaks.length === 0) continue;

    const localMs = Math.max(0, timeMs - clip.timelineStartMs);
    const rawSrcMs = clip.sourceStartMs + sourceOffsetMs(clip, localMs);
    const srcDurMs = Math.max(1, asset.durationMs || clip.sourceDurationMs || 1);
    const effSrcMs = clip.loop ? rawSrcMs % srcDurMs : Math.min(srcDurMs, rawSrcMs);
    const peaks = asset.waveformPeaks;
    const total = peaks.length;
    const centerIdx = Math.min(total - 1, Math.max(0, Math.floor((effSrcMs / srcDurMs) * total)));

    // Smooth energy over a short ±45ms window so visuals breathe smoothly without jitter
    const halfWin = Math.max(1, Math.min(6, Math.round((45 / srcDurMs) * total)));
    let sum = 0;
    let cnt = 0;
    for (let i = Math.max(0, centerIdx - halfWin); i <= Math.min(total - 1, centerIdx + halfWin); i++) {
      sum += peaks[i] || 0;
      cnt++;
    }
    const localAvg = cnt > 0 ? sum / cnt : 0;
    const scaled = Math.min(1, localAvg * Math.min(1.6, clip.volume));
    if (scaled > maxEnergy) maxEnergy = scaled;

    // Synthesize coherent musical spectrum bands from a temporal neighborhood around centerIdx
    const tSec = timeMs / 1000;
    for (let b = 0; b < bandCount; b++) {
      const sampleOffset = Math.round(((b - bandCount / 2) / bandCount) * Math.max(6, Math.min(28, total * 0.015)));
      const idx = Math.min(total - 1, Math.max(0, centerIdx + sampleOffset));
      const p = peaks[idx] || localAvg;
      // Weight lower bands heavier (bass/kick) and add smooth harmonic motion
      const bassTilt = 1.15 - (b / bandCount) * 0.45;
      const harmonic = 0.72 + 0.28 * Math.sin(tSec * (3.2 + b * 0.43) + b * 0.7);
      const val = Math.min(1, p * bassTilt * harmonic * Math.min(1.5, clip.volume));
      if (val > bands[b]) bands[b] = val;
    }
  }

  return { energy: maxEnergy, bands };
}
