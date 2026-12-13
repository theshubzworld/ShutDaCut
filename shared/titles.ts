import type { ClipTextStyle, TitleCategory, TitleTemplateId } from './types';

export type TitleEngineId =
  | 'minimal_cinema'
  | 'wide_film'
  | 'focus_pull_cinema'
  | 'typewriter_dossier'
  | 'chapter_divider_bg'
  | 'gold_luxury_serif'
  | 'bold_kinetic'
  | 'line_reveal'
  | 'chapter_presents'
  | 'gradient_editorial'
  | 'neon_cyber'
  | 'retro_vhs_title'
  | 'redacted_bars'
  | 'clapper_slate'
  | 'polaroid_frame'
  | 'marker_highlighter'
  | 'staggered_stack'
  | 'big_stat_slam'
  | 'glitch_slice'
  | 'stamp_classified'
  | 'outline_knockout'
  | 'split_tone_hook'
  | 'tape_strip_title'
  | 'comic_pop_burst'
  | 'countdown_reveal'
  | 'warning_hazard'
  | 'lt_accent_bar'
  | 'lt_glass_pill'
  | 'lt_split_box'
  | 'lt_broadcast_tag'
  | 'lt_minimal_underline'
  | 'lt_creator_handle'
  | 'lt_location_pin'
  | 'lt_dual_ribbon'
  | 'lt_editorial_serif'
  | 'lt_corner_bracket'
  | 'ui_glass_notif'
  | 'ui_pointer_callout'
  | 'ui_now_playing'
  | 'ui_camera_hud'
  | 'ui_vs_split'
  | 'ui_search_bar'
  | 'ui_chat_bubble'
  | 'ui_progress_step'
  | 'ui_rating_stars'
  | 'ui_scoreboard'
  | 'ui_price_tag'
  | 'social_subscribe'
  | 'social_follow_card'
  | 'callout_quote'
  | 'callout_chapter_tag'
  | 'editorial_newspaper'
  | 'podcast_badge'
  | 'credits_roll'
  | 'end_minimal_card'
  | 'credits_cast_grid'
  | 'end_up_next'
  | 'kinetic_reveal_box'
  | 'split_shutter_opener'
  | 'geometric_frame_opener'
  | 'callout_spec_pill'
  | 'specular_light_sweep'
  | 'broadcast_stripe_lt';

export interface TitleTemplateSpec {
  id: TitleTemplateId;
  name: string;
  category: TitleCategory;
  desc: string;
  engine: TitleEngineId;
  variant?: string;
  defaultDurationMs: number;
  defaultX: number; // normalized transform.x (-1..1, 0 = center)
  continuousMotion?: boolean;
  defaults: {
    text: string;
    subtitle: string;
    fontFamily?: string;
    fontSize: number;
    letterSpacing: number; // em
    color: string;
    accentColor: string;
    bgColor: string;
    yPos: number;
    uppercase: boolean;
    bold: boolean;
    align: 'left' | 'center' | 'right';
    motionInMs: number;
    motionOutMs: number;
  };
}

export const TITLE_CATEGORIES: Array<{ id: 'all' | TitleCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'cinema', label: 'Cinema' },
  { id: 'hooks', label: 'Hooks' },
  { id: 'lower_third', label: 'Lower 3rd' },
  { id: 'ui_hud', label: 'UI & HUD' },
  { id: 'social', label: 'Social' },
  { id: 'credits', label: 'Credits' },
];

type RawTitleDef = [
  id: string,
  name: string,
  category: TitleCategory,
  engine: TitleEngineId,
  desc: string,
  text: string,
  subtitle: string,
  opts?: Partial<TitleTemplateSpec['defaults']> & {
    defaultDurationMs?: number;
    defaultX?: number;
    continuousMotion?: boolean;
    variant?: string;
  },
];

function buildCatalog(rows: RawTitleDef[]): TitleTemplateSpec[] {
  return rows.map(([id, name, category, engine, desc, text, subtitle, opts = {}]) => {
    const isLowerThird = category === 'lower_third';
    return {
      id,
      name,
      category,
      engine,
      desc,
      variant: opts.variant,
      defaultDurationMs: opts.defaultDurationMs ?? (isLowerThird ? 4400 : 4000),
      defaultX: opts.defaultX ?? (isLowerThird ? -0.58 : 0),
      continuousMotion: opts.continuousMotion,
      defaults: {
        text,
        subtitle,
        fontFamily: opts.fontFamily ?? 'Segoe UI',
        fontSize: opts.fontSize ?? (isLowerThird ? 44 : 70),
        letterSpacing: opts.letterSpacing ?? (isLowerThird ? 0.06 : 0.12),
        color: opts.color ?? '#FFFFFF',
        accentColor: opts.accentColor ?? '#F28C28',
        bgColor: opts.bgColor ?? (isLowerThird ? 'rgba(12, 14, 18, 0.78)' : 'transparent'),
        yPos: opts.yPos ?? (isLowerThird ? 0.82 : 0.5),
        uppercase: opts.uppercase ?? true,
        bold: opts.bold ?? true,
        align: opts.align ?? (isLowerThird ? 'left' : 'center'),
        motionInMs: opts.motionInMs ?? 680,
        motionOutMs: opts.motionOutMs ?? 480,
      },
    };
  });
}

// 100 Studio Animated Motion Titles (20 Cinema + 20 Hooks + 20 Lower 3rd + 16 UI & HUD + 14 Social + 10 Credits)
export const TITLE_TEMPLATES: TitleTemplateSpec[] = buildCatalog([
  // ═══════════════════════════════════════════════════════════════════════════
  // 1. CINEMA & FILM TITLES (20)
  // ═══════════════════════════════════════════════════════════════════════════
  ['minimal_cinema', 'Minimal Cinema', 'cinema', 'minimal_cinema', 'Crisp masked rise with delicate studio subtitle', 'THE UNTOLD STORY', 'A VISUAL ESSAY', { fontSize: 74, letterSpacing: 0.14, motionInMs: 750 }],
  ['wide_film', 'Wide-Track Film', 'cinema', 'wide_film', 'A24-style expanding letter spacing with cinema rule', 'MIDNIGHT HORIZON', 'DIRECTED BY STUDIO', { fontFamily: 'Georgia', fontSize: 64, letterSpacing: 0.34, bold: false, accentColor: '#E2E8F0', motionInMs: 950 }],
  ['focus_pull_cinema', 'Focus-Pull Bokeh', 'cinema', 'focus_pull_cinema', 'Netflix-style smooth bokeh de-blur into sharp serif', 'SHADOWS OF WINTER', 'AN ORIGINAL FILM', { fontFamily: 'Georgia', fontSize: 70, letterSpacing: 0.24, bold: false, motionInMs: 1050 }],
  ['typewriter_dossier', 'Typewriter Dossier', 'cinema', 'typewriter_dossier', 'Monospace character-by-character typing + blinking cursor', 'NOVEMBER 14 · 02:18 AM', 'CASE FILE 04 // ARCHIVE', { fontFamily: 'Consolas', fontSize: 52, bgColor: 'rgba(8,10,14,0.62)', continuousMotion: true, motionInMs: 1400 }],
  ['chapter_divider_bg', 'Full-Screen Chapter', 'cinema', 'chapter_divider_bg', 'Dark matte wash with oversized faint chapter numeral', 'THE AWAKENING', '01', { fontFamily: 'Georgia', fontSize: 68, letterSpacing: 0.22, bold: false, bgColor: 'rgba(6,8,12,0.72)' }],
  ['gold_luxury_serif', 'Gold Luxury Serif', 'cinema', 'gold_luxury_serif', 'Champagne-gold metallic gradient serif + double rules', 'LUMIÈRE', 'AUTUMN COLLECTION · PARIS', { fontFamily: 'Georgia', fontSize: 82, letterSpacing: 0.28, bold: false, color: '#FEF3C7', accentColor: '#D4AF37' }],
  ['bold_kinetic', 'Bold Kinetic', 'cinema', 'bold_kinetic', 'Heavy punch-in headline with sweeping accent underline', 'BREAK THE RULES', '2026 EDITION', { fontFamily: 'Impact', fontSize: 92, letterSpacing: 0.04 }],
  ['line_reveal', 'Center Split Reveal', 'cinema', 'line_reveal', 'Center rule expands while title & subtitle unmask apart', 'BEYOND MOTION', 'EPISODE 01 · ORIGINS', { fontSize: 72, letterSpacing: 0.12 }],
  ['chapter_presents', 'Chapter / Presents', 'cinema', 'chapter_presents', 'Framed viewfinder title card with corner brackets', 'CHAPTER ONE', 'THE BEGINNING OF EVERYTHING', { fontSize: 66, letterSpacing: 0.22, bgColor: 'rgba(10,12,16,0.55)' }],
  ['gradient_editorial', 'Gradient Editorial', 'cinema', 'gradient_editorial', 'Warm sunset gradient headline over a sleek dark badge', 'CREATOR STUDIO', 'CRAFTED IN REAL TIME', { fontSize: 80, letterSpacing: 0.06, bgColor: 'rgba(12,14,18,0.72)' }],
  ['neon_cyber', 'Neon Cyber Glow', 'cinema', 'neon_cyber', 'Electric dual-bloom cyan neon with tube flicker', 'NIGHT CITY', 'SYNTHWAVE · 4K MASTER', { fontSize: 78, letterSpacing: 0.16, accentColor: '#38BDF8' }],
  ['retro_vhs_title', 'Retro VHS Title', 'cinema', 'retro_vhs_title', 'Chromatic RGB split title with CRT scanlines', 'REC // ARCHIVE 98', 'PLAY ▶  SP 00:04:12', { fontFamily: 'Consolas', fontSize: 64, accentColor: '#F43F5E', bgColor: 'rgba(0,0,0,0.45)', continuousMotion: true }],
  ['noir_thriller', 'Noir Crimson Thriller', 'cinema', 'focus_pull_cinema', 'Blood-crimson suspense title emerging from deep shadow', 'THE SILENT WITNESS', 'A TRUE CRIME DOCUMENTARY', { fontFamily: 'Georgia', fontSize: 72, letterSpacing: 0.26, color: '#F8FAFC', accentColor: '#DC2626', motionInMs: 1100 }],
  ['sci_fi_hologram', 'Sci-Fi Hologram', 'cinema', 'neon_cyber', 'Glowing electric teal HUD title with futuristic tracking', 'SECTOR 09 · ORBIT', 'INITIATING SEQUENCE', { fontFamily: 'Consolas', fontSize: 68, letterSpacing: 0.24, color: '#E0F2FE', accentColor: '#06B6D4' }],
  ['redacted_bars', 'Redacted Mystery', 'cinema', 'redacted_bars', 'Classified black censor bars wipe open to expose the title', 'OPERATION ECLIPSE', 'DECLASSIFIED FILE #409', { fontFamily: 'Consolas', fontSize: 64, letterSpacing: 0.14, color: '#FFFFFF', accentColor: '#EF4444', bgColor: '#090A0D' }],
  ['clapper_slate', 'Film Clapper Slate', 'cinema', 'clapper_slate', 'Studio production slate with striped clapper header bar', 'SCENE 12 · TAKE 04', 'DIRECTOR · SHUBZ WORLD', { fontFamily: 'Consolas', fontSize: 54, letterSpacing: 0.1, color: '#F8FAFC', accentColor: '#F28C28', bgColor: 'rgba(12,14,18,0.9)' }],
  ['polaroid_frame', 'Polaroid Memory', 'cinema', 'polaroid_frame', 'Instant-film white border caption card for travel & vlogs', 'SUMMER IN THE ALPS', 'AUGUST 2026 · 35MM', { fontFamily: 'Georgia', fontSize: 50, letterSpacing: 0.06, uppercase: false, bold: false, color: '#111827', accentColor: '#F28C28', bgColor: '#FAF8F5' }],
  ['wedding_romance', 'Ivory Wedding Serif', 'cinema', 'gold_luxury_serif', 'Soft champagne italic serif with fine bridal divider', 'Aarav & Meera', 'FOREVER BEGINS TODAY', { fontFamily: 'Georgia', fontSize: 78, letterSpacing: 0.14, uppercase: false, bold: false, color: '#FFFBEB', accentColor: '#FDE68A' }],
  ['apple_keynote', 'Minimal Keynote', 'cinema', 'minimal_cinema', 'Ultra-clean monochrome product launch hero typography', 'Reimagined.', 'DESIGNED FOR CREATORS', { fontFamily: 'Segoe UI', fontSize: 88, letterSpacing: 0.02, uppercase: false, color: '#FFFFFF', accentColor: '#94A3B8' }],
  ['vaporwave_chrome', 'Vaporwave Synth', 'cinema', 'gradient_editorial', 'Magenta-to-cyan 80s retro neon gradient headline', 'ELECTRIC DREAMS', 'OUTRUN · 1986', { fontFamily: 'Impact', fontSize: 86, letterSpacing: 0.12, color: '#F472B6', accentColor: '#38BDF8', bgColor: 'rgba(18,10,36,0.72)' }],
  ['split_shutter_opener', 'Split Shutter Opener', 'cinema', 'split_shutter_opener', 'Center laser hairline expands while twin shutter masks reveal title & sub', 'BEYOND THE FRAME', 'A STUDIO ORIGINAL · 2026', { fontFamily: 'Space Grotesk', fontSize: 74, letterSpacing: 0.16, accentColor: '#F28C28', motionInMs: 900 }],
  ['split_shutter_emerald', 'Emerald Shutter Card', 'cinema', 'split_shutter_opener', 'Crisp documentary split-shutter opener with emerald divider bar', 'THE DEEP WILD', 'EPISODE 03 · EXPEDITION', { fontFamily: 'Space Grotesk', fontSize: 70, letterSpacing: 0.18, accentColor: '#22C55E', motionInMs: 900 }],
  ['geometric_frame_opener', 'Geometric Frame Draw', 'cinema', 'geometric_frame_opener', 'Animated continuous vector frame drawing cleanly around hero typography', 'MODERN CINEMA', 'DIRECTED BY SHUBZ', { fontFamily: 'Plus Jakarta Sans', fontSize: 66, letterSpacing: 0.2, accentColor: '#F28C28', bgColor: 'rgba(10,12,18,0.48)', motionInMs: 980 }],
  ['gold_frame_premiere', 'Gold Frame Premiere', 'cinema', 'geometric_frame_opener', 'Champagne-gold drawn perimeter border for weddings & luxury films', 'ETERNAL MOMENTS', 'FEATURE HIGHLIGHTS', { fontFamily: 'Georgia', fontSize: 68, letterSpacing: 0.22, bold: false, color: '#FEF3C7', accentColor: '#D4AF37', bgColor: 'rgba(12,10,8,0.45)', motionInMs: 1020 }],
  ['specular_light_sweep', 'Specular Light Sweep', 'cinema', 'specular_light_sweep', 'Luxury cinema title with animated diagonal light sheen across letterforms', 'SILENT HORIZON', '4K DIRECTOR’S CUT', { fontFamily: 'Georgia', fontSize: 80, letterSpacing: 0.24, bold: false, color: '#F8FAFC', accentColor: '#FDE68A', continuousMotion: true, motionInMs: 900 }],
  ['platinum_sheen_title', 'Platinum Sheen Title', 'cinema', 'specular_light_sweep', 'Cool chrome-platinum typography with sweeping cyan studio highlight', 'FUTURE ENGINE', 'NEXT-GEN WORKFLOW', { fontFamily: 'Space Grotesk', fontSize: 78, letterSpacing: 0.18, color: '#E2E8F0', accentColor: '#38BDF8', continuousMotion: true, motionInMs: 900 }],

  // ═══════════════════════════════════════════════════════════════════════════
  // 2. VIRAL HOOKS & KINETIC TYPOGRAPHY (20)
  // ═══════════════════════════════════════════════════════════════════════════
  ['marker_highlighter', 'Marker Highlighter', 'hooks', 'marker_highlighter', 'Vox-style animated yellow highlighter sweep behind headline', 'WHY IT ACTUALLY WORKS', 'THE HIDDEN MECHANISM', { fontSize: 66, letterSpacing: 0.03, color: '#0C0D0F', accentColor: '#FACC15' }],
  ['staggered_stack', 'Staggered Stack Hook', 'hooks', 'staggered_stack', 'Bold multi-line vertical stack punching in line-by-line', 'STOP\nSCROLLING\nWATCH THIS', '30-SECOND BREAKDOWN', { fontFamily: 'Impact', fontSize: 88, letterSpacing: 0.04 }],
  ['big_stat_slam', 'Big Stat / Metric', 'hooks', 'big_stat_slam', 'Oversized hero number/stat slam with crisp caption pill', '10X FASTER', 'ZERO WATERMARK · LOCAL GPU', { fontFamily: 'Impact', fontSize: 112, letterSpacing: 0.03, color: '#F28C28', accentColor: '#FFFFFF', bgColor: 'rgba(10,12,16,0.82)' }],
  ['glitch_slice', 'Glitch Slice Impact', 'hooks', 'glitch_slice', 'Horizontal RGB-offset glitch bursts slamming into frame', 'SYSTEM OVERRIDE', 'HIGH ENERGY INTRO', { fontFamily: 'Impact', fontSize: 86, letterSpacing: 0.08, accentColor: '#EC4899', continuousMotion: true }],
  ['stamp_classified', 'Rubber Stamp Slam', 'hooks', 'stamp_classified', 'Distressed crimson ink stamp slamming down at a tilt', 'TOP SECRET', 'DECLASSIFIED · 2026', { fontFamily: 'Impact', fontSize: 86, letterSpacing: 0.12, color: '#EF4444', accentColor: '#EF4444', bgColor: 'rgba(239,68,68,0.12)' }],
  ['outline_knockout', 'Hollow Outline Echo', 'hooks', 'outline_knockout', 'Solid hero headline framed by echoing hollow outline layers', 'UNSTOPPABLE', 'VISUAL STORYTELLING', { fontFamily: 'Impact', fontSize: 96, letterSpacing: 0.08 }],
  ['split_tone_hook', 'Split-Tone Viral Hook', 'hooks', 'split_tone_hook', 'Alternating white & amber emphasis words for Reels hooks', 'THE SECRET NOBODY TELLS YOU', 'PART 01', { fontSize: 72, letterSpacing: 0.02, bgColor: 'rgba(10,12,16,0.72)' }],
  ['tape_strip_title', 'Gaffer Tape Strip', 'hooks', 'tape_strip_title', 'Tilted matte gaffer-tape banner with bold studio ink', 'DAY 01 · BEHIND THE SCENES', 'RAW FOOTAGE', { fontSize: 54, letterSpacing: 0.06, color: '#0C0D0F', accentColor: '#F8FAFC', bgColor: '#F8FAFC' }],
  ['comic_pop_burst', 'Comic Pop Sticker', 'hooks', 'comic_pop_burst', 'Neo-brutalist hard-shadow sticker bouncing in with punch', 'WAIT FOR IT!', 'PLOT TWIST AHEAD', { fontFamily: 'Impact', fontSize: 78, letterSpacing: 0.05, color: '#0C0D0F', accentColor: '#FACC15', bgColor: '#0C0D0F' }],
  ['countdown_reveal', '3-2-1 Countdown', 'hooks', 'countdown_reveal', 'Animated 3 · 2 · 1 countdown ring leading into your title', 'LET’S GO!', 'GET READY', { fontFamily: 'Impact', fontSize: 96, letterSpacing: 0.06, bgColor: 'rgba(10,12,16,0.55)', continuousMotion: true }],
  ['warning_hazard', 'Hazard Alert Banner', 'hooks', 'warning_hazard', 'Diagonal yellow-and-black caution stripes + urgent alert', 'DO NOT MAKE THIS MISTAKE', 'CRITICAL WARNING', { fontFamily: 'Impact', fontSize: 66, letterSpacing: 0.06, color: '#FACC15', accentColor: '#FACC15', bgColor: '#0B0C10' }],
  ['marker_mint', 'Emerald Highlight', 'hooks', 'marker_highlighter', 'Clean neon-mint marker swipe for finance & growth reels', 'HOW TO SAVE 10 HOURS', 'PRO WORKFLOW TIP', { fontSize: 64, letterSpacing: 0.03, color: '#062016', accentColor: '#34D399' }],
  ['marker_rose', 'Hot Pink Highlight', 'hooks', 'marker_highlighter', 'Vibrant magenta marker sweep for lifestyle & creator hooks', '3 TRICKS EDITORS LOVE', 'SAVE THIS FOR LATER', { fontSize: 64, letterSpacing: 0.03, color: '#FFFFFF', accentColor: '#EC4899' }],
  ['stamp_verified', 'Approved Green Stamp', 'hooks', 'stamp_classified', 'Tilted emerald ink stamp for reviews & fact-checks', 'MYTH BUSTED', '100% VERIFIED', { fontFamily: 'Impact', fontSize: 84, letterSpacing: 0.1, color: '#22C55E', accentColor: '#22C55E', bgColor: 'rgba(34,197,94,0.12)' }],
  ['big_money_stat', 'Revenue / Money Pop', 'hooks', 'big_stat_slam', 'Emerald green giant metric slam for business & finance', '$100,000', 'IN 30 DAYS · CASE STUDY', { fontFamily: 'Impact', fontSize: 110, letterSpacing: 0.02, color: '#22C55E', accentColor: '#FFFFFF', bgColor: 'rgba(8,14,12,0.85)' }],
  ['staggered_list', '3-Point Hook List', 'hooks', 'staggered_stack', 'Punchy numbered 3-step opener stacking cleanly on screen', '1. SHOOT RAW\n2. GRADE FAST\n3. SHIP DAILY', 'THE CREATOR FORMULA', { fontFamily: 'Segoe UI', fontSize: 68, letterSpacing: 0.04, accentColor: '#38BDF8' }],
  ['comic_red_boom', 'Red Alert Pop', 'hooks', 'comic_pop_burst', 'High-contrast crimson pop sticker for dramatic reveals', 'NO WAY!!', 'WATCH UNTIL THE END', { fontFamily: 'Impact', fontSize: 82, letterSpacing: 0.06, color: '#FFFFFF', accentColor: '#EF4444', bgColor: '#09090D' }],
  ['outline_cyber_echo', 'Cyber Cyan Echo', 'hooks', 'outline_knockout', 'Electric cyan hollow echo layers for tech & gaming drops', 'NEXT GEN', 'LEVEL UP YOUR EDIT', { fontFamily: 'Impact', fontSize: 96, letterSpacing: 0.1, color: '#F8FAFC', accentColor: '#38BDF8' }],
  ['tape_yellow_studio', 'Amber Tape Label', 'hooks', 'tape_strip_title', 'Tilted warm-amber studio tape strip for vlog chapters', 'PART 02 · THE REVEAL', 'UNSCRIPTED', { fontSize: 54, letterSpacing: 0.06, color: '#0C0D0F', accentColor: '#F59E0B', bgColor: '#F59E0B' }],
  ['split_tone_cyan', 'Tech Split-Tone Hook', 'hooks', 'split_tone_hook', 'Electric blue alternating emphasis words for tech shorts', 'THIS AI TOOL CHANGES EVERYTHING', 'WATCH CLOSELY', { fontSize: 70, letterSpacing: 0.02, accentColor: '#38BDF8', bgColor: 'rgba(8,12,20,0.78)' }],
  ['kinetic_reveal_box', 'Kinetic Wipe Block', 'hooks', 'kinetic_reveal_box', 'Solid accent block sweeps in and retracts to unmask bold opener typography', 'CREATE WITHOUT LIMITS', 'STUDIO EDITION · 2026', { fontFamily: 'Space Grotesk', fontSize: 74, letterSpacing: 0.08, accentColor: '#F28C28', motionInMs: 920 }],
  ['crimson_wipe_block', 'Crimson Wipe Block', 'hooks', 'kinetic_reveal_box', 'High-impact crimson wipe block reveal for trailers & dramatic hooks', 'THE FINAL CHAPTER', 'WATCH TILL THE END', { fontFamily: 'Impact', fontSize: 84, letterSpacing: 0.06, accentColor: '#EF4444', motionInMs: 880 }],

  // ═══════════════════════════════════════════════════════════════════════════
  // 3. LOWER THIRDS (20)
  // ═══════════════════════════════════════════════════════════════════════════
  ['lt_accent_bar', 'Accent Bar Left', 'lower_third', 'lt_accent_bar', 'Signature Premiere-style vertical accent bar + masked slide', 'ALEX MERCER', 'Creative Director · Studio', { fontSize: 48, accentColor: '#F28C28', bgColor: 'rgba(10,12,16,0.72)' }],
  ['lt_glass_pill', 'Frosted Glass Pill', 'lower_third', 'lt_glass_pill', 'Modern translucent dark glass card with glowing dot', 'Shubham Verma', 'Filmmaker & Colorist', { uppercase: false, accentColor: '#22C55E', bgColor: 'rgba(16,19,25,0.78)' }],
  ['lt_split_box', 'Split Box Reveal', 'lower_third', 'lt_split_box', 'Bold yellow headline block + contrasting dark sub-strip', 'BREAKING STORY', 'BEHIND THE SCENES EXCLUSIVE', { color: '#0C0D0F', accentColor: '#FACC15', bgColor: '#0E1015' }],
  ['lt_broadcast_tag', 'Broadcast / Live Tag', 'lower_third', 'lt_broadcast_tag', 'Pulsing LIVE badge with crisp dark news lower-third strip', 'LIVE FROM THE STUDIO', 'NEW FEATURE LAUNCH · 2026', { fontSize: 42, accentColor: '#EF4444', bgColor: 'rgba(12,14,18,0.88)', continuousMotion: true, yPos: 0.84 }],
  ['lt_minimal_underline', 'Minimal Underline', 'lower_third', 'lt_minimal_underline', 'Documentary-clean serif divided by sweeping hairline', 'MAYA CHEN', 'Lead Cinematographer', { fontFamily: 'Georgia', fontSize: 48, bold: false, bgColor: 'transparent' }],
  ['lt_creator_handle', 'Creator Handle', 'lower_third', 'lt_creator_handle', 'Avatar monogram circle + creator name & social @handle', 'SHUBZ WORLD', '@theshubzworld', { fontSize: 42, uppercase: false, bgColor: 'rgba(15,17,22,0.86)' }],
  ['lt_location_pin', 'Location / GPS Pin', 'lower_third', 'lt_location_pin', 'Pulsing radar map-pin icon + city & GPS coordinates', 'KYOTO, JAPAN', '35.0116° N · 135.7681° E', { accentColor: '#38BDF8', bgColor: 'rgba(10,14,22,0.78)', continuousMotion: true }],
  ['lt_dual_ribbon', 'Dual Angled Ribbon', 'lower_third', 'lt_dual_ribbon', 'Sleek slanted parallelogram accent + dark broadcast ribbon', 'INTERVIEW GUEST', 'FOUNDER & ARCHITECT', { bgColor: 'rgba(14,16,22,0.9)' }],
  ['lt_editorial_serif', 'Editorial Magazine', 'lower_third', 'lt_editorial_serif', 'High-fashion ivory card with classic serif name & role', 'Elena Vance', 'ART DIRECTOR · MILAN', { fontFamily: 'Georgia', fontSize: 48, uppercase: false, bold: false, color: '#0C0D0F', bgColor: 'rgba(250,249,246,0.94)' }],
  ['lt_corner_bracket', 'Tech Bracket Tag', 'lower_third', 'lt_corner_bracket', 'Minimalist [ ] sci-fi / tech review lower third', 'RTX 4050 WORKFLOW', 'BENCHMARK · 1080P 60FPS', { fontFamily: 'Consolas', fontSize: 42, accentColor: '#22C55E', bgColor: 'rgba(9,13,18,0.78)' }],
  ['lt_accent_cyan', 'Tech Cyan Bar', 'lower_third', 'lt_accent_bar', 'Electric blue vertical accent bar for software & SaaS', 'DAVID PARK', 'Principal Engineer', { fontSize: 46, accentColor: '#38BDF8', bgColor: 'rgba(8,14,24,0.8)' }],
  ['lt_accent_crimson', 'News Red Bar', 'lower_third', 'lt_accent_bar', 'Sharp broadcast crimson bar for documentary interviews', 'DR. SARA PATEL', 'Lead Investigator', { fontSize: 46, accentColor: '#EF4444', bgColor: 'rgba(14,10,12,0.82)' }],
  ['lt_glass_amber', 'Warm Studio Glass', 'lower_third', 'lt_glass_pill', 'Dark amber-lit glass pill for podcasts & creator vlogs', 'Studio Host', 'Ep. 18 · Behind the Cut', { uppercase: false, accentColor: '#F28C28', bgColor: 'rgba(18,16,14,0.82)' }],
  ['lt_split_crimson', 'Urgent Red Split Box', 'lower_third', 'lt_split_box', 'Bold red alert headline block + crisp white sub-banner', 'EXCLUSIVE REPORT', 'DEVELOPING UPDATE', { color: '#FFFFFF', accentColor: '#DC2626', bgColor: '#0F1117' }],
  ['lt_split_emerald', 'Finance Green Split', 'lower_third', 'lt_split_box', 'Clean emerald headline block for business & market clips', 'MARKET INSIGHT', 'Q4 GROWTH ANALYSIS', { color: '#052E16', accentColor: '#22C55E', bgColor: '#0B1210' }],
  ['lt_doc_gold', 'Documentary Gold Line', 'lower_third', 'lt_minimal_underline', 'Prestige gold hairline documentary speaker credit', 'PROF. ARTHUR COLE', 'Historian · Oxford', { fontFamily: 'Georgia', fontSize: 46, bold: false, accentColor: '#D4AF37', bgColor: 'transparent' }],
  ['lt_creator_violet', 'Streamer / Gamer Tag', 'lower_third', 'lt_creator_handle', 'Purple neon monogram badge for gaming & Twitch clips', 'NEON VORTEX', 'twitch.tv/neonvortex', { fontSize: 42, uppercase: false, accentColor: '#A855F7', bgColor: 'rgba(16,12,28,0.88)' }],
  ['lt_location_amber', 'Travel Stamp Amber', 'lower_third', 'lt_location_pin', 'Warm golden GPS pin for outdoor & cinematic travel', 'LADAKH, INDIA', '34.1526° N · ALT 3,500M', { accentColor: '#F28C28', bgColor: 'rgba(16,14,12,0.78)', continuousMotion: true }],
  ['lt_ribbon_cobalt', 'Sports Blue Ribbon', 'lower_third', 'lt_dual_ribbon', 'Dynamic angled blue sports highlight lower third', 'PLAYER SPOTLIGHT', 'MVP · SEASON FINALS', { accentColor: '#3B82F6', bgColor: 'rgba(10,15,28,0.9)' }],
  ['lt_bracket_amber', 'Cinema Spec Bracket', 'lower_third', 'lt_corner_bracket', 'Amber monospace [ ] bracket tag for camera & LUT callouts', 'KODAK 2383 LUT', 'SHOT ON SONY FX3 · S-LOG3', { fontFamily: 'Consolas', fontSize: 40, accentColor: '#F28C28', bgColor: 'rgba(12,12,14,0.8)' }],
  ['broadcast_stripe_lt', 'Multi-Stripe Lower Third', 'lower_third', 'broadcast_stripe_lt', 'Triple staggered skewed accent ribbons wiping behind crisp broadcast text', 'SHUBZ STUDIO', 'FILMMAKER · AI WORKFLOWS', { fontFamily: 'Plus Jakarta Sans', fontSize: 46, accentColor: '#F28C28', bgColor: 'rgba(12,14,20,0.9)', motionInMs: 820 }],
  ['sports_dynamic_bar', 'Sports Dynamic Bar', 'lower_third', 'broadcast_stripe_lt', 'High-energy electric cyan triple-stripe lower third for action & tech', 'LIVE REPLAY', '4K 60FPS HARDWARE ENGINE', { fontFamily: 'Space Grotesk', fontSize: 46, accentColor: '#38BDF8', bgColor: 'rgba(10,16,28,0.92)', motionInMs: 780 }],

  // ═══════════════════════════════════════════════════════════════════════════
  // 4. UI, TECH & FILMMAKER HUD (16)
  // ═══════════════════════════════════════════════════════════════════════════
  ['ui_glass_notif', 'Glass Notification', 'ui_hud', 'ui_glass_notif', 'Top-drop frosted iOS notification banner with app icon', 'New Message · Studio', '“Did you see the final cut? Export looks insane!”', { fontSize: 34, uppercase: false, accentColor: '#38BDF8', bgColor: 'rgba(20,24,34,0.88)', yPos: 0.16 }],
  ['ui_pointer_callout', 'Pointer Callout Line', 'ui_hud', 'ui_pointer_callout', 'Animated target dot + angled elbow line to crisp label', 'KEY DETAIL HERE', 'LOOK CLOSELY AT THIS AREA', { fontSize: 36, bgColor: 'rgba(12,14,18,0.88)', yPos: 0.45 }],
  ['ui_now_playing', 'Now Playing EQ', 'ui_hud', 'ui_now_playing', 'Animated dancing equalizer bars + Song Title & Artist', 'Midnight Rain', 'NOW PLAYING · LOFI STUDIO', { fontSize: 38, uppercase: false, accentColor: '#22C55E', bgColor: 'rgba(12,15,20,0.84)', defaultX: -0.58, yPos: 0.84, align: 'left', continuousMotion: true }],
  ['ui_camera_hud', 'Camera EXIF HUD', 'ui_hud', 'ui_camera_hud', 'Minimal filmmaker spec bar with pulsing REC dot', '4K 60FPS · 24MM · F/1.8', 'ISO 400 · SHUTTER 1/120 · RAW', { fontFamily: 'Consolas', fontSize: 32, accentColor: '#EF4444', bgColor: 'rgba(8,10,14,0.7)', defaultX: -0.56, yPos: 0.12, align: 'left', continuousMotion: true }],
  ['ui_vs_split', 'Before / After Split', 'ui_hud', 'ui_vs_split', 'Side-by-side dual comparison badge (Headline vs Subtitle)', 'BEFORE', 'AFTER', { fontSize: 42, bgColor: 'rgba(12,14,18,0.84)', yPos: 0.14 }],
  ['ui_search_bar', 'Search Bar Typing', 'ui_hud', 'ui_search_bar', 'Clean white browser search pill typing your query live', 'How to color grade like cinema?', 'SEARCH', { fontSize: 40, uppercase: false, bold: false, color: '#0F172A', bgColor: 'rgba(255,255,255,0.95)', continuousMotion: true, motionInMs: 1400 }],
  ['ui_chat_bubble', 'Chat Message Pop', 'ui_hud', 'ui_chat_bubble', 'Modern blue iMessage-style bubble popping in with sender', 'Wait… you edited this in 5 minutes?!', 'ALEX · JUST NOW', { fontSize: 38, uppercase: false, accentColor: '#3B82F6', bgColor: '#2563EB', yPos: 0.72 }],
  ['ui_progress_step', 'Step / Tip Counter', 'ui_hud', 'ui_progress_step', 'Numbered tutorial step pill with animated progress fill', 'STEP 01 · ROUGH CUT', 'REMOVE DEAD AIR FIRST', { fontSize: 36, bgColor: 'rgba(12,14,18,0.86)', defaultX: -0.58, yPos: 0.14, align: 'left' }],
  ['ui_rating_stars', '5-Star Review Card', 'ui_hud', 'ui_rating_stars', 'Animated golden 5-star review badge for product videos', '9.5 / 10 · EDITOR’S CHOICE', 'VERDICT · HIGHLY RECOMMENDED', { fontSize: 40, accentColor: '#FACC15', bgColor: 'rgba(12,14,18,0.88)', yPos: 0.8 }],
  ['ui_scoreboard', 'Sports Scoreboard', 'ui_hud', 'ui_scoreboard', 'Crisp live match score bug (Headline = Score, Sub = Teams)', 'IND 2  —  1 AUS', 'FINAL QUARTER · 04:12', { fontFamily: 'Impact', fontSize: 42, accentColor: '#F28C28', bgColor: 'rgba(10,12,18,0.9)', yPos: 0.12 }],
  ['ui_price_tag', 'Price / Deal Callout', 'ui_hud', 'ui_price_tag', 'Sleek product / real-estate price badge with accent tag', '$299 · PRO EDITION', 'LIMITED TIME LAUNCH OFFER', { fontSize: 44, accentColor: '#22C55E', bgColor: 'rgba(10,14,16,0.88)', yPos: 0.8 }],
  ['ui_notif_alert', 'Urgent Alert Toast', 'ui_hud', 'ui_glass_notif', 'Red-accented breaking alert notification banner', 'System Alert · Warning', 'Battery critical — switch to backup camera!', { fontSize: 34, uppercase: false, accentColor: '#EF4444', bgColor: 'rgba(28,12,14,0.9)', yPos: 0.16 }],
  ['ui_chat_reply', 'Dark Reply Bubble', 'ui_hud', 'ui_chat_bubble', 'Sleek dark-mode incoming chat reply bubble', 'Send me the preset pack right now!', 'MAYA · 1M AGO', { fontSize: 38, uppercase: false, accentColor: '#22C55E', bgColor: 'rgba(24,28,36,0.94)', yPos: 0.72 }],
  ['ui_pointer_cyan', 'Tech Pointer Cyan', 'ui_hud', 'ui_pointer_callout', 'Cyan blueprint pointer callout for gear & UI walkthroughs', 'GPU ACCELERATED', '100% LOCAL NVENC PIPELINE', { fontSize: 36, accentColor: '#38BDF8', bgColor: 'rgba(8,14,24,0.88)', yPos: 0.45 }],
  ['ui_now_playing_amber', 'Vinyl Track Tag', 'ui_hud', 'ui_now_playing', 'Warm amber animated EQ bars for cinematic music credits', 'Golden Hour', 'SOUNDTRACK · STUDIO SESSIONS', { fontSize: 38, uppercase: false, accentColor: '#F28C28', bgColor: 'rgba(16,14,12,0.84)', defaultX: -0.58, yPos: 0.84, align: 'left', continuousMotion: true }],
  ['ui_vs_pro_con', 'PRO vs CON Split', 'ui_hud', 'ui_vs_split', 'Green vs Red side-by-side comparison header for reviews', 'PROS', 'CONS', { fontSize: 42, accentColor: '#22C55E', bgColor: 'rgba(12,14,18,0.86)', yPos: 0.14 }],
  ['callout_spec_pill', 'Callout Spec Badge', 'ui_hud', 'callout_spec_pill', 'Pulsing target dot + angled leader vector + crisp frosted spec pill', 'PRECISION TRACKING', '4K ZERO-COPY PIPELINE', { fontFamily: 'Plus Jakarta Sans', fontSize: 36, accentColor: '#F28C28', bgColor: 'rgba(12,14,20,0.88)', yPos: 0.44, continuousMotion: true, motionInMs: 820 }],
  ['camera_spec_callout', 'Camera Gear Callout', 'ui_hud', 'callout_spec_pill', 'Electric cyan pointer callout pill for lens, gear & UI feature callouts', '24MM F/1.4 GM', 'ISO 800 · 1/120S · RAW', { fontFamily: 'JetBrains Mono', fontSize: 34, accentColor: '#38BDF8', bgColor: 'rgba(8,14,24,0.9)', yPos: 0.44, continuousMotion: true, motionInMs: 820 }],

  // ═══════════════════════════════════════════════════════════════════════════
  // 5. EDITORIAL & SOCIAL (14)
  // ═══════════════════════════════════════════════════════════════════════════
  ['social_subscribe', 'Subscribe Pill', 'social', 'social_subscribe', 'Animated crimson Subscribe CTA pill with play icon', 'SUBSCRIBE', 'TURN ON NOTIFICATIONS', { fontSize: 44, accentColor: '#EF4444', bgColor: 'rgba(12,14,18,0.85)', yPos: 0.83 }],
  ['social_follow_card', 'Follow / Handle Card', 'social', 'social_follow_card', 'Gradient-bordered social promo card for Reels & Shorts', 'FOLLOW FOR MORE', '@theshubzworld', { fontSize: 42, accentColor: '#EC4899', bgColor: 'rgba(14,16,22,0.88)', yPos: 0.82 }],
  ['callout_quote', 'Editorial Pull Quote', 'social', 'callout_quote', 'Oversized accent quotation mark + italic serif quote', 'Great stories are built in the edit.', '— STUDIO MANIFESTO', { fontFamily: 'Georgia', fontSize: 50, uppercase: false, bold: false, bgColor: 'rgba(10,12,16,0.72)' }],
  ['callout_chapter_tag', 'Chapter / Topic Tag', 'social', 'callout_chapter_tag', 'Sleek top-corner section badge for tutorials & docs', '01 · THE SETUP', 'LIGHTING & CAMERA', { fontSize: 36, bgColor: 'rgba(12,14,18,0.84)', defaultX: -0.6, yPos: 0.14, align: 'left' }],
  ['editorial_newspaper', 'Newspaper Cutout', 'social', 'editorial_newspaper', 'Vintage documentary paper strip with animated red underline', 'MYSTERY DEEPENS IN THE NORTH', 'THE DAILY CHRONICLE · ARCHIVE', { fontFamily: 'Georgia', fontSize: 50, color: '#111827', accentColor: '#DC2626', bgColor: '#F5EFE2' }],
  ['podcast_badge', 'Podcast / Episode Card', 'social', 'podcast_badge', 'Audio-show episode banner with wave icon & episode title', 'EPISODE 42 · CREATIVE FLOW', 'THE CREATOR PODCAST', { fontSize: 44, accentColor: '#A855F7', bgColor: 'rgba(15,13,26,0.88)', yPos: 0.8 }],
  ['social_like_bell', 'Like & Bell CTA', 'social', 'social_subscribe', 'Warm amber Like & Save pill for YouTube & Reels', 'LIKE & SAVE', 'SHARE WITH A CREATOR', { fontSize: 42, accentColor: '#F28C28', bgColor: 'rgba(12,14,18,0.86)', yPos: 0.83 }],
  ['social_instagram', 'Instagram Follow Pill', 'social', 'social_follow_card', 'Instagram sunset-gradient border handle card', 'INSTAGRAM', '@yourhandle', { fontSize: 42, accentColor: '#F97316', bgColor: 'rgba(14,14,20,0.9)', yPos: 0.82 }],
  ['social_tiktok', 'TikTok Follow Pill', 'social', 'social_follow_card', 'Electric cyan/pink neon border card for TikTok', 'TIKTOK', '@yourhandle', { fontSize: 42, accentColor: '#06B6D4', bgColor: 'rgba(10,12,18,0.9)', yPos: 0.82 }],
  ['social_comment_cta', 'Comment Prompt Pill', 'social', 'social_subscribe', 'Cobalt blue engagement CTA driving comments below', 'COMMENT BELOW', 'WHAT DO YOU THINK?', { fontSize: 40, accentColor: '#3B82F6', bgColor: 'rgba(12,14,18,0.86)', yPos: 0.83 }],
  ['callout_quote_light', 'Light Paper Quote', 'social', 'callout_quote', 'Clean off-white editorial book quote card', 'Simplicity is the ultimate sophistication.', '— EDITORIAL NOTE', { fontFamily: 'Georgia', fontSize: 48, uppercase: false, bold: false, color: '#111827', accentColor: '#F28C28', bgColor: 'rgba(250,248,244,0.94)' }],
  ['newspaper_breaking', 'Breaking Press Strip', 'social', 'editorial_newspaper', 'High-contrast dark tabloid headline cutout with amber rule', 'THE NIGHT EVERYTHING CHANGED', 'SPECIAL EDITION · 1999', { fontFamily: 'Georgia', fontSize: 48, color: '#F8FAFC', accentColor: '#F59E0B', bgColor: '#111318' }],
  ['callout_tip_green', 'Pro Tip Badge', 'social', 'callout_chapter_tag', 'Emerald corner tip pill for educational & how-to edits', 'PRO TIP', 'PRESS SHIFT+Z TO FIT TIMELINE', { fontSize: 34, accentColor: '#22C55E', bgColor: 'rgba(10,16,14,0.86)', defaultX: -0.6, yPos: 0.14, align: 'left' }],
  ['podcast_amber', 'Studio Talk Banner', 'social', 'podcast_badge', 'Warm amber-gold podcast highlight banner', 'CLIP #08 · FILMMAKING', 'SHUBZ STUDIO TALKS', { fontSize: 42, accentColor: '#F28C28', bgColor: 'rgba(18,14,10,0.88)', yPos: 0.8 }],

  // ═══════════════════════════════════════════════════════════════════════════
  // 6. END SCREENS & CREDITS (10)
  // ═══════════════════════════════════════════════════════════════════════════
  ['credits_roll', 'Rolling Film Credits', 'credits', 'credits_roll', 'Classic smooth bottom-to-top cinema end credits roll', 'DIRECTED BY\nShubz World\n\nEDITED IN\nShutDaCut Studio\n\nCINEMATOGRAPHY\nVisual Craft Unit\n\nMUSIC & SOUND\nLocal Studio Pack', 'THANKS FOR WATCHING', { fontSize: 44, uppercase: false, defaultDurationMs: 8000, continuousMotion: true }],
  ['end_minimal_card', 'Minimal End Card', 'credits', 'end_minimal_card', 'Clean cinema outro with expanding hairline & CTA', 'THANKS FOR WATCHING', 'LIKE · COMMENT · SUBSCRIBE', { fontSize: 64, letterSpacing: 0.18, bgColor: 'rgba(8,10,14,0.58)', defaultDurationMs: 4800 }],
  ['credits_cast_grid', 'Cast & Crew Card', 'credits', 'credits_cast_grid', 'Two-column studio role-and-name end slate ("Role : Name")', 'DIRECTOR : SHUBZ WORLD\nEDITOR : SHUTDACUT STUDIO\nCOLORIST : VISUAL LAB\nSOUND : AUDIO UNIT', 'PRODUCTION CREDITS', { fontSize: 38, bgColor: 'rgba(8,10,14,0.74)', defaultDurationMs: 5500 }],
  ['end_up_next', 'Up Next / Watch Card', 'credits', 'end_up_next', 'YouTube end-screen "UP NEXT" card with live progress bar', 'HOW WE BUILT THIS SCENE', 'UP NEXT · WATCH NOW', { fontSize: 46, bgColor: 'rgba(12,14,18,0.88)', yPos: 0.76, defaultDurationMs: 5000, continuousMotion: true }],
  ['credits_roll_serif', 'Festival Serif Roll', 'credits', 'credits_roll', 'Classic gold-accented film festival rolling serif credits', 'A FILM BY\nShubz World\n\nPRODUCED BY\nStudio Collective\n\nCOLOR & FINISHING\nShutDaCut Studio', 'FIN', { fontFamily: 'Georgia', fontSize: 44, uppercase: false, bold: false, accentColor: '#D4AF37', defaultDurationMs: 8000, continuousMotion: true }],
  ['end_to_be_continued', 'To Be Continued…', 'credits', 'wide_film', 'Dramatic wide-tracked cliffhanger outro card', 'TO BE CONTINUED…', 'EPISODE 02 COMING SOON', { fontFamily: 'Georgia', fontSize: 62, letterSpacing: 0.28, bold: false, accentColor: '#F28C28', defaultDurationMs: 4600 }],
  ['end_fin_gold', 'FIN · Gold Cinema', 'credits', 'gold_luxury_serif', 'Classic prestige cinema "FIN" closing card in gold', 'FIN', 'MMXXVI · ALL RIGHTS RESERVED', { fontFamily: 'Georgia', fontSize: 96, letterSpacing: 0.35, bold: false, color: '#FEF3C7', accentColor: '#D4AF37', defaultDurationMs: 4600 }],
  ['end_links_outro', 'Links in Description', 'credits', 'end_minimal_card', 'Clean creator outro pointing viewers to links below', 'GET THE FREE PACK', 'LINK IN DESCRIPTION BELOW', { fontSize: 58, letterSpacing: 0.14, accentColor: '#38BDF8', bgColor: 'rgba(8,12,20,0.68)', defaultDurationMs: 4600 }],
  ['end_up_next_red', 'Next Episode Red', 'credits', 'end_up_next', 'Netflix-style crimson "NEXT EPISODE" countdown card', 'EPISODE 02 · THE RETURN', 'PLAYING NEXT · 5 SECONDS', { fontSize: 44, accentColor: '#EF4444', bgColor: 'rgba(14,10,12,0.9)', yPos: 0.76, defaultDurationMs: 5000, continuousMotion: true }],
  ['credits_music_ack', 'Music & Gear Credits', 'credits', 'credits_cast_grid', 'Clean two-column camera gear & music attribution outro', 'CAMERA : SONY FX3\nLENS : 24MM F/1.4 GM\nMUSIC : STUDIO AUDIO PACK\nEDITED : SHUTDACUT STUDIO', 'GEAR & ATTRIBUTION', { fontSize: 36, accentColor: '#38BDF8', bgColor: 'rgba(8,12,20,0.78)', defaultDurationMs: 5500 }],
]);

const TEMPLATE_MAP = new Map<TitleTemplateId, TitleTemplateSpec>(
  TITLE_TEMPLATES.map((t) => [t.id, t])
);

export function getTitleTemplate(id: TitleTemplateId): TitleTemplateSpec {
  return TEMPLATE_MAP.get(id) ?? TITLE_TEMPLATES[0];
}

export const BUNDLED_TITLE_FONTS = ['Space Grotesk', 'Plus Jakarta Sans', 'JetBrains Mono'] as const;

const titleFontUpgrades = new Map<TitleTemplateId, string>([
  ['marker_highlighter', 'Plus Jakarta Sans'],
  ['lt_accent_bar', 'Plus Jakarta Sans'],
  ['end_minimal_card', 'Space Grotesk'],
  ['lt_corner_bracket', 'JetBrains Mono'],
  ['kinetic_reveal_box', 'Space Grotesk'],
  ['split_shutter_opener', 'Space Grotesk'],
  ['geometric_frame_opener', 'Plus Jakarta Sans'],
  ['broadcast_stripe_lt', 'Plus Jakarta Sans'],
  ['callout_spec_pill', 'Plus Jakarta Sans'],
  ['camera_spec_callout', 'JetBrains Mono'],
]);

// Only layouts whose masks, decorations and subtitle positions follow the headline.
const flexibleTitles = new Set<TitleEngineId>([
  'bold_kinetic','big_stat_slam','lt_accent_bar','end_minimal_card',
  'minimal_cinema','wide_film','line_reveal','focus_pull_cinema','gold_luxury_serif','neon_cyber',
]);

export function supportsTitleWrapping(engine: TitleEngineId): boolean {
  return flexibleTitles.has(engine) || engine === 'marker_highlighter';
}

export function supportsTitleWordAccent(engine: TitleEngineId): boolean {
  // Marker titles already use the accent color for the background.
  return flexibleTitles.has(engine);
}

export function parseHeadlineAccents(raw: string) {
  const ranges: Array<{ start: number; end: number }> = [];
  let text = '';
  let offset = 0;
  for (const match of raw.matchAll(/\\\*|\*([^\s*](?:[^*\r\n]*[^\s*])?)\*/g)) {
    text += raw.slice(offset, match.index);
    if (match[1]) {
      ranges.push({ start: text.length, end: text.length + match[1].length });
      text += match[1];
    } else {
      text += '*';
    }
    offset = match.index + match[0].length;
  }
  return { text: text + raw.slice(offset), ranges };
}

export function buildTitleTextStyle(
  templateId: TitleTemplateId,
  overrides?: Partial<ClipTextStyle>
): ClipTextStyle {
  const spec = getTitleTemplate(templateId);
  return {
    text: spec.defaults.text,
    subtitle: spec.defaults.subtitle,
    titleTemplate: spec.id,
    letterSpacing: spec.defaults.letterSpacing,
    motionInMs: spec.defaults.motionInMs,
    motionOutMs: spec.defaults.motionOutMs,
    fontFamily: titleFontUpgrades.get(spec.id) ?? spec.defaults.fontFamily,
    wrapHeadline: supportsTitleWrapping(spec.engine) || undefined,
    accentHeadline: supportsTitleWordAccent(spec.engine) || undefined,
    fontSize: spec.defaults.fontSize,
    color: spec.defaults.color,
    accentColor: spec.defaults.accentColor,
    bgColor: spec.defaults.bgColor,
    preset: 'minimal',
    yPos: spec.defaults.yPos,
    uppercase: spec.defaults.uppercase,
    bold: spec.defaults.bold,
    align: spec.defaults.align,
    ...overrides,
  };
}
