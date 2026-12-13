/**
 * ShutDaCut Original Studio 3D LUT Synthesizer
 * 100% clean-room, mathematically synthesized Adobe .CUBE 3D LUTs.
 * Shared between renderer (WebGL2 TEXTURE_3D live preview) and Electron main
 * (cached 33^3 .CUBE files for Native D3D11 GPU & FFmpeg trilinear parity).
 */

export const BUILTIN_LUT_PREFIX = 'builtin://lut/';

export type BuiltinLutCategory =
  | 'cinema'
  | 'film'
  | 'mood'
  | 'portrait'
  | 'vivid'
  | 'mono';

export const BUILTIN_LUT_CATEGORIES: Array<{ id: 'all' | BuiltinLutCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'cinema', label: 'Cinema' },
  { id: 'film', label: '35mm Film' },
  { id: 'mood', label: 'Mood' },
  { id: 'portrait', label: 'Portrait' },
  { id: 'vivid', label: 'Vivid' },
  { id: 'mono', label: 'B&W' },
];

export interface LutRecipe {
  /** Black floor lift [0..0.16] */
  toe?: number;
  /** Highlight ceiling roll-off [0.85..1.0] */
  shoulder?: number;
  /** Filmic S-curve contrast strength [-0.3..0.6] */
  contrast?: number;
  /** Midtone pivot [0.35..0.65] */
  pivot?: number;
  /** Exposure / gamma lift [-0.2..0.2] */
  exposure?: number;
  /** Global saturation multiplier [0..1.5] */
  saturation?: number;
  /** Vibrance boost on low-sat pixels [-0.3..0.5] */
  vibrance?: number;
  /** 3-way RGB split-toning offsets [-0.25..0.25] */
  shadows?: [number, number, number];
  midtones?: [number, number, number];
  highlights?: [number, number, number];
  /** Cylindrical HSL hue shifts in degrees & saturation multipliers */
  hueShift?: {
    red?: number;
    orange?: number;
    yellow?: number;
    green?: number;
    cyan?: number;
    blue?: number;
  };
  hueSat?: {
    red?: number;
    orange?: number;
    yellow?: number;
    green?: number;
    cyan?: number;
    blue?: number;
  };
  /** Protect skin-tone vector (~15-38 deg) from heavy color casts [0..1] */
  skinProtect?: number;
  /** Optional Monochrome B&W channel mixer weights + paper tint */
  mono?: {
    weights: [number, number, number];
    shadowTint?: [number, number, number];
    highlightTint?: [number, number, number];
  };
}

export interface BuiltinLutSpec {
  id: string;
  name: string;
  category: BuiltinLutCategory;
  desc: string;
  recipe: LutRecipe;
}

export const BUILTIN_LUTS: BuiltinLutSpec[] = [
  // ── 1. CINEMA (5) ──────────────────────────────────────────────────────────
  {
    id: 'cinema_slate',
    name: 'Cinema Slate',
    category: 'cinema',
    desc: 'Cool slate shadows, lifted blue-teal mids, soft highlight shoulder & protected skin',
    recipe: {
      toe: 0.008,
      shoulder: 0.955,
      contrast: 0.24,
      pivot: 0.48,
      exposure: 0.02,
      saturation: 0.94,
      vibrance: 0.12,
      shadows: [-0.028, -0.006, 0.032],
      midtones: [-0.035, 0.012, 0.072],
      highlights: [-0.015, 0.004, 0.022],
      hueShift: { green: 14, cyan: -8, blue: -6, yellow: -6 },
      hueSat: { green: 0.78, cyan: 1.15, blue: 1.12, orange: 1.04 },
      skinProtect: 0.78,
    },
  },
  {
    id: 'copper_nocturne',
    name: 'Copper Nocturne',
    category: 'cinema',
    desc: 'Deep sapphire night blacks with burnished copper midtones and warm skin glow',
    recipe: {
      toe: 0.004,
      shoulder: 0.96,
      contrast: 0.34,
      pivot: 0.46,
      exposure: -0.02,
      saturation: 0.96,
      vibrance: 0.1,
      shadows: [-0.036, -0.014, 0.052],
      midtones: [0.058, 0.008, -0.048],
      highlights: [0.045, 0.018, -0.028],
      hueShift: { yellow: -14, green: 24, blue: -8 },
      hueSat: { orange: 1.22, red: 1.1, green: 0.52, blue: 1.08 },
      skinProtect: 0.6,
    },
  },
  {
    id: 'teal_amber',
    name: 'Teal & Amber',
    category: 'cinema',
    desc: 'Classic theatrical complementary split-tone with rich teal shadows and warm highlights',
    recipe: {
      toe: 0.02,
      shoulder: 0.975,
      contrast: 0.28,
      pivot: 0.5,
      saturation: 1.06,
      vibrance: 0.14,
      shadows: [-0.045, 0.018, 0.042],
      midtones: [0.025, 0.004, -0.022],
      highlights: [0.042, 0.016, -0.036],
      hueShift: { blue: -16, cyan: -6, yellow: -10, green: 18 },
      hueSat: { orange: 1.18, cyan: 1.22, green: 0.72 },
      skinProtect: 0.72,
    },
  },
  {
    id: 'obsidian_noir',
    name: 'Obsidian Noir',
    category: 'cinema',
    desc: 'Low-key thriller grade with crushed shadows, muted greens, and crisp silver highlights',
    recipe: {
      toe: 0.0,
      shoulder: 0.93,
      contrast: 0.42,
      pivot: 0.53,
      exposure: -0.06,
      saturation: 0.72,
      shadows: [-0.024, 0.006, 0.028],
      midtones: [-0.018, 0.004, 0.016],
      highlights: [0.01, 0.006, -0.012],
      hueShift: { green: 22, yellow: -8 },
      hueSat: { green: 0.45, yellow: 0.62, red: 1.08 },
      skinProtect: 0.65,
    },
  },
  {
    id: 'blockbuster_steel',
    name: 'Blockbuster Steel',
    category: 'cinema',
    desc: 'High-clarity desaturated steel shadows with neutral skin and punchy action contrast',
    recipe: {
      toe: 0.012,
      shoulder: 0.95,
      contrast: 0.3,
      pivot: 0.48,
      saturation: 0.84,
      vibrance: 0.08,
      shadows: [-0.02, 0.005, 0.035],
      midtones: [-0.01, 0.002, 0.02],
      highlights: [0.018, 0.012, -0.008],
      hueShift: { blue: -10, cyan: -5 },
      hueSat: { green: 0.62, blue: 0.95, orange: 1.08 },
      skinProtect: 0.8,
    },
  },

  // ── 2. 35MM FILM STOCK (4) ─────────────────────────────────────────────────
  {
    id: 'cineprint_2383',
    name: 'CinePrint 2383',
    category: 'film',
    desc: '35mm cinema print emulation: deep S-curve, warm ivory whites, cyan shadow toe & rich reds',
    recipe: {
      toe: 0.014,
      shoulder: 0.965,
      contrast: 0.32,
      pivot: 0.49,
      exposure: 0.01,
      saturation: 1.04,
      vibrance: 0.08,
      shadows: [-0.016, 0.008, 0.022],
      midtones: [0.022, 0.004, -0.016],
      highlights: [0.028, 0.02, -0.028],
      hueShift: { red: 4, yellow: -8, green: 10, blue: -10 },
      hueSat: { red: 1.14, orange: 1.08, green: 0.88, blue: 0.94 },
      skinProtect: 0.75,
    },
  },
  {
    id: 'eterna_soft_35',
    name: 'Eterna Soft 35',
    category: 'film',
    desc: 'Low-contrast cinema negative with velvety highlight roll-off and organic natural foliage',
    recipe: {
      toe: 0.026,
      shoulder: 0.945,
      contrast: 0.12,
      pivot: 0.5,
      exposure: 0.02,
      saturation: 0.88,
      vibrance: 0.1,
      shadows: [-0.008, 0.01, 0.014],
      midtones: [0.012, 0.004, -0.008],
      highlights: [0.015, 0.018, -0.024],
      hueShift: { green: 8, cyan: -6 },
      hueSat: { green: 0.85, yellow: 0.9, orange: 1.02 },
      skinProtect: 0.85,
    },
  },
  {
    id: 'warm_analog_400',
    name: 'Warm Analog 400',
    category: 'film',
    desc: 'Nostalgic 35mm color negative with lifted matte blacks and sun-drenched golden midtones',
    recipe: {
      toe: 0.055,
      shoulder: 0.96,
      contrast: 0.18,
      pivot: 0.48,
      exposure: 0.03,
      saturation: 0.95,
      shadows: [0.022, 0.006, 0.028],
      midtones: [0.055, 0.016, -0.052],
      highlights: [0.048, 0.03, -0.045],
      hueShift: { yellow: -10, green: 12 },
      hueSat: { yellow: 1.12, orange: 1.1, blue: 0.82 },
      skinProtect: 0.65,
    },
  },
  {
    id: 'cross_process_98',
    name: 'Cross-Process 98',
    category: 'film',
    desc: 'Experimental 90s slide cross-processing with emerald-teal shadows and warm creamy highs',
    recipe: {
      toe: 0.032,
      shoulder: 0.97,
      contrast: 0.26,
      pivot: 0.49,
      saturation: 1.02,
      shadows: [-0.035, 0.036, 0.024],
      midtones: [0.014, 0.01, -0.022],
      highlights: [0.044, 0.022, -0.04],
      hueShift: { blue: -18, green: -12, red: 6 },
      hueSat: { cyan: 1.18, yellow: 1.12, green: 0.92 },
      skinProtect: 0.68,
    },
  },

  // ── 3. MOOD & TONE (4) ─────────────────────────────────────────────────────
  {
    id: 'golden_hour',
    name: 'Golden Hour',
    category: 'mood',
    desc: 'Warm late-afternoon sun wash with amber midtones, honey highlights, and soft violet shadows',
    recipe: {
      toe: 0.028,
      shoulder: 0.975,
      contrast: 0.16,
      pivot: 0.47,
      exposure: 0.04,
      saturation: 1.08,
      vibrance: 0.14,
      shadows: [0.028, -0.004, -0.018],
      midtones: [0.072, 0.026, -0.068],
      highlights: [0.064, 0.042, -0.058],
      hueShift: { yellow: -12, green: -8 },
      hueSat: { orange: 1.2, yellow: 1.15, blue: 0.84 },
      skinProtect: 0.55,
    },
  },
  {
    id: 'arctic_haze',
    name: 'Arctic Haze',
    category: 'mood',
    desc: 'Crisp winter glacier tone with cool ice-blue shadows and clean bright highlights',
    recipe: {
      toe: 0.018,
      shoulder: 0.985,
      contrast: 0.22,
      pivot: 0.51,
      exposure: 0.01,
      saturation: 0.88,
      shadows: [-0.048, 0.006, 0.068],
      midtones: [-0.04, 0.008, 0.056],
      highlights: [-0.012, 0.006, 0.028],
      hueShift: { cyan: 6, blue: -4 },
      hueSat: { blue: 1.14, cyan: 1.1, yellow: 0.72 },
      skinProtect: 0.72,
    },
  },
  {
    id: 'velvet_moody',
    name: 'Velvet Moody',
    category: 'mood',
    desc: 'Editorial dark-and-moody matte curve with desaturated greens and rich contrast',
    recipe: {
      toe: 0.038,
      shoulder: 0.925,
      contrast: 0.34,
      pivot: 0.52,
      exposure: -0.04,
      saturation: 0.8,
      vibrance: 0.06,
      shadows: [-0.012, 0.004, 0.022],
      midtones: [0.016, 0.002, -0.014],
      highlights: [0.014, 0.008, -0.012],
      hueShift: { green: 26, yellow: -14 },
      hueSat: { green: 0.42, yellow: 0.65, orange: 1.08, blue: 0.78 },
      skinProtect: 0.82,
    },
  },
  {
    id: 'desert_ochre',
    name: 'Desert Ochre',
    category: 'mood',
    desc: 'Cinematic dune warmth with sculpted terracotta earth tones and deep cobalt skies',
    recipe: {
      toe: 0.016,
      shoulder: 0.96,
      contrast: 0.26,
      pivot: 0.49,
      saturation: 1.0,
      shadows: [-0.016, -0.004, 0.018],
      midtones: [0.044, 0.012, -0.042],
      highlights: [0.036, 0.02, -0.034],
      hueShift: { yellow: -16, green: -14, blue: -8 },
      hueSat: { orange: 1.18, yellow: 1.1, green: 0.65, blue: 1.06 },
      skinProtect: 0.68,
    },
  },

  // ── 4. PORTRAIT & WEDDING (4) ──────────────────────────────────────────────
  {
    id: 'ivory_romance',
    name: 'Ivory Romance',
    category: 'portrait',
    desc: 'Airy wedding & lifestyle film look with lifted blacks, champagne highlights, and soft skin',
    recipe: {
      toe: 0.052,
      shoulder: 0.97,
      contrast: 0.14,
      pivot: 0.46,
      exposure: 0.05,
      saturation: 0.92,
      vibrance: 0.12,
      shadows: [0.014, 0.008, 0.024],
      midtones: [0.024, 0.01, -0.014],
      highlights: [0.028, 0.02, -0.018],
      hueShift: { green: 14, yellow: -6 },
      hueSat: { green: 0.74, orange: 1.05, red: 0.94 },
      skinProtect: 0.9,
    },
  },
  {
    id: 'porcelain_skin',
    name: 'Porcelain Skin',
    category: 'portrait',
    desc: 'Clean commercial studio portrait grade with gentle highlight compression and natural tones',
    recipe: {
      toe: 0.032,
      shoulder: 0.98,
      contrast: 0.16,
      pivot: 0.47,
      exposure: 0.04,
      saturation: 0.96,
      vibrance: 0.1,
      shadows: [0.004, 0.004, 0.014],
      midtones: [0.014, 0.004, -0.006],
      highlights: [0.008, 0.006, 0.0],
      hueShift: { red: 3, orange: 2 },
      hueSat: { red: 0.92, orange: 1.04, yellow: 0.9 },
      skinProtect: 0.92,
    },
  },
  {
    id: 'editorial_glow',
    name: 'Editorial Glow',
    category: 'portrait',
    desc: 'High-fashion magazine finish with crisp micro-contrast and warm cream highlights',
    recipe: {
      toe: 0.022,
      shoulder: 0.965,
      contrast: 0.28,
      pivot: 0.49,
      exposure: 0.01,
      saturation: 0.94,
      vibrance: 0.12,
      shadows: [-0.01, 0.002, 0.018],
      midtones: [0.016, 0.006, -0.01],
      highlights: [0.024, 0.016, -0.018],
      hueShift: { green: 10 },
      hueSat: { green: 0.78, blue: 0.92, orange: 1.06 },
      skinProtect: 0.86,
    },
  },
  {
    id: 'candlelight_warm',
    name: 'Candlelight Warm',
    category: 'portrait',
    desc: 'Intimate amber tungsten warmth for evening ceremonies, interviews, and cozy interiors',
    recipe: {
      toe: 0.018,
      shoulder: 0.955,
      contrast: 0.24,
      pivot: 0.47,
      exposure: 0.02,
      saturation: 1.02,
      shadows: [0.018, 0.004, -0.014],
      midtones: [0.052, 0.018, -0.046],
      highlights: [0.042, 0.026, -0.032],
      hueShift: { yellow: -8 },
      hueSat: { orange: 1.12, yellow: 1.06, blue: 0.8 },
      skinProtect: 0.72,
    },
  },

  // ── 5. VIVID & TRAVEL (3) ──────────────────────────────────────────────────
  {
    id: 'coastal_aqua',
    name: 'Coastal Aqua',
    category: 'vivid',
    desc: 'Travel & lifestyle pop with turquoise skies, sunlit warmth, and crisp open shadows',
    recipe: {
      toe: 0.01,
      shoulder: 0.99,
      contrast: 0.22,
      pivot: 0.48,
      exposure: 0.02,
      saturation: 1.14,
      vibrance: 0.2,
      shadows: [-0.018, 0.014, 0.024],
      midtones: [0.012, 0.008, -0.006],
      highlights: [0.022, 0.012, -0.014],
      hueShift: { blue: -14, cyan: -6, green: 6 },
      hueSat: { cyan: 1.25, blue: 1.15, orange: 1.14 },
      skinProtect: 0.8,
    },
  },
  {
    id: 'emerald_valley',
    name: 'Emerald Valley',
    category: 'vivid',
    desc: 'Lush cinematic nature grade with deep forest emeralds and golden highlight pop',
    recipe: {
      toe: 0.012,
      shoulder: 0.975,
      contrast: 0.26,
      pivot: 0.49,
      saturation: 1.1,
      vibrance: 0.16,
      shadows: [-0.016, 0.016, 0.008],
      midtones: [-0.006, 0.014, -0.01],
      highlights: [0.026, 0.018, -0.022],
      hueShift: { green: 14, yellow: 8 },
      hueSat: { green: 1.16, yellow: 0.95, blue: 1.08 },
      skinProtect: 0.82,
    },
  },
  {
    id: 'neon_cyber',
    name: 'Neon Cyber',
    category: 'vivid',
    desc: 'Night-city electric cyan shadows and vivid magenta-amber highlights for tech & reels',
    recipe: {
      toe: 0.006,
      shoulder: 0.985,
      contrast: 0.36,
      pivot: 0.48,
      saturation: 1.2,
      vibrance: 0.22,
      shadows: [-0.042, 0.018, 0.064],
      midtones: [0.018, -0.014, 0.036],
      highlights: [0.048, -0.012, 0.034],
      hueShift: { blue: -12, red: -10, cyan: -6 },
      hueSat: { cyan: 1.32, blue: 1.24, red: 1.22, green: 0.65 },
      skinProtect: 0.55,
    },
  },

  // ── 6. MONOCHROME B&W (4) ──────────────────────────────────────────────────
  {
    id: 'silver_gelatin',
    name: 'Silver Gelatin',
    category: 'mono',
    desc: 'Classic darkroom monochrome with dramatic red-filter skies and crisp tonal punch',
    recipe: {
      toe: 0.012,
      shoulder: 0.965,
      contrast: 0.38,
      pivot: 0.5,
      mono: {
        weights: [0.42, 0.44, 0.14],
        shadowTint: [0.0, 0.0, 0.008],
        highlightTint: [0.01, 0.008, 0.0],
      },
    },
  },
  {
    id: 'selenium_print',
    name: 'Selenium Print',
    category: 'mono',
    desc: 'Fine-art gallery black & white with subtle plum-silver shadow split-toning',
    recipe: {
      toe: 0.035,
      shoulder: 0.955,
      contrast: 0.3,
      pivot: 0.49,
      mono: {
        weights: [0.3, 0.55, 0.15],
        shadowTint: [0.012, 0.0, 0.026],
        highlightTint: [0.018, 0.012, -0.006],
      },
    },
  },
  {
    id: 'sepia_archival',
    name: 'Sepia Archival',
    category: 'mono',
    desc: 'Warm vintage darkroom print with lifted matte blacks and rich amber-brown midtones',
    recipe: {
      toe: 0.05,
      shoulder: 0.945,
      contrast: 0.22,
      pivot: 0.48,
      mono: {
        weights: [0.34, 0.52, 0.14],
        shadowTint: [0.032, 0.014, -0.012],
        highlightTint: [0.052, 0.028, -0.036],
      },
    },
  },
  {
    id: 'street_trix',
    name: 'Street Tri-X',
    category: 'mono',
    desc: 'Gritty documentary high-contrast monochrome with deep shadow toe and luminous mids',
    recipe: {
      toe: 0.005,
      shoulder: 0.975,
      contrast: 0.48,
      pivot: 0.51,
      exposure: 0.02,
      mono: {
        weights: [0.36, 0.5, 0.14],
        shadowTint: [-0.004, 0.0, 0.006],
        highlightTint: [0.008, 0.008, 0.002],
      },
    },
  },
];

const BUILTIN_LUT_MAP = new Map<string, BuiltinLutSpec>(BUILTIN_LUTS.map((l) => [l.id, l]));

export function makeBuiltinLutPath(id: string): string {
  return `${BUILTIN_LUT_PREFIX}${id}`;
}

export function isBuiltinLutPath(filePath: string | undefined | null): boolean {
  return typeof filePath === 'string' && filePath.startsWith(BUILTIN_LUT_PREFIX);
}

export function getBuiltinLutId(filePath: string | undefined | null): string | null {
  if (!isBuiltinLutPath(filePath)) return null;
  return (filePath as string).slice(BUILTIN_LUT_PREFIX.length);
}

export function getBuiltinLutSpec(idOrPath: string | undefined | null): BuiltinLutSpec | null {
  if (!idOrPath) return null;
  const id = isBuiltinLutPath(idOrPath) ? idOrPath.slice(BUILTIN_LUT_PREFIX.length) : idOrPath;
  return BUILTIN_LUT_MAP.get(id) ?? null;
}

// ── Pure Mathematical Color Science Kernel ────────────────────────────────────

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) * 0.5;
  const d = max - min;
  if (d < 1e-6) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - max - min) : d / Math.max(1e-6, max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;
  return [h, s, l];
}

function hue2rgb(p: number, q: number, t: number): number {
  let tt = t;
  if (tt < 0) tt += 1;
  if (tt > 1) tt -= 1;
  if (tt < 1 / 6) return p + (q - p) * 6 * tt;
  if (tt < 0.5) return q;
  if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
  return p;
}

function hslToRgb(hDeg: number, s: number, l: number): [number, number, number] {
  const h = (((hDeg % 360) + 360) % 360) / 360;
  if (s < 1e-6) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hue2rgb(p, q, h + 1 / 3), hue2rgb(p, q, h), hue2rgb(p, q, h - 1 / 3)];
}

/** Smooth circular bell weight around centerHue (degrees) with half-width sigmaDeg */
function hueBell(hueDeg: number, centerDeg: number, sigmaDeg: number): number {
  let diff = Math.abs(hueDeg - centerDeg) % 360;
  if (diff > 180) diff = 360 - diff;
  const x = diff / sigmaDeg;
  return x >= 2.2 ? 0 : Math.exp(-0.5 * x * x);
}

/** Filmic S-curve + toe + shoulder tone operator */
function applyToneCurve(v: number, recipe: LutRecipe): number {
  let x = clamp01(v);
  const exp = recipe.exposure ?? 0;
  if (Math.abs(exp) > 1e-4) {
    x = clamp01(Math.pow(x, Math.pow(2, -exp * 1.6)));
  }

  const c = recipe.contrast ?? 0;
  const piv = recipe.pivot ?? 0.5;
  if (Math.abs(c) > 1e-4) {
    // Smooth Hermite S-curve centered around pivot
    const s = x * x * (3 - 2 * x);
    const shifted = x < piv
      ? piv * Math.pow(x / Math.max(1e-4, piv), 1 + c * 1.15)
      : 1 - (1 - piv) * Math.pow((1 - x) / Math.max(1e-4, 1 - piv), 1 + c * 1.15);
    x = clamp01(shifted * 0.72 + (x + (s - x) * c * 0.9) * 0.28);
  }

  const toe = recipe.toe ?? 0;
  const shoulder = recipe.shoulder ?? 1;
  // Soft toe compression + highlight shoulder compression
  x = toe + x * (shoulder - toe);
  return clamp01(x);
}

export function evaluateBuiltinLutPixel(
  rIn: number,
  gIn: number,
  bIn: number,
  recipe: LutRecipe
): [number, number, number] {
  // 1. Filmic tone curve per channel
  let r = applyToneCurve(rIn, recipe);
  let g = applyToneCurve(gIn, recipe);
  let b = applyToneCurve(bIn, recipe);

  // 2. Monochrome darkroom pipeline (if mono recipe)
  if (recipe.mono) {
    const [wr, wg, wb] = recipe.mono.weights;
    const monoY = clamp01(r * wr + g * wg + b * wb);
    const shW = Math.pow(1 - monoY, 2.0);
    const hiW = Math.pow(monoY, 1.6);
    const st = recipe.mono.shadowTint ?? [0, 0, 0];
    const ht = recipe.mono.highlightTint ?? [0, 0, 0];
    return [
      clamp01(monoY + st[0] * shW + ht[0] * hiW),
      clamp01(monoY + st[1] * shW + ht[1] * hiW),
      clamp01(monoY + st[2] * shW + ht[2] * hiW),
    ];
  }

  // 3. Cylindrical HSL selective hue & saturation sculpting
  const [h0, s0, l0] = rgbToHsl(r, g, b);
  const skinWeight =
    (recipe.skinProtect ?? 0) *
    hueBell(h0, 24, 16) *
    Math.min(1, s0 * 3.0) *
    (1 - Math.abs(l0 - 0.56) * 1.4);
  const skinClamp = clamp01(skinWeight);

  let h = h0;
  let s = s0;
  if (s0 > 0.015) {
    const wRed = hueBell(h0, 0, 26);
    const wOrg = hueBell(h0, 28, 22);
    const wYel = hueBell(h0, 58, 22);
    const wGrn = hueBell(h0, 120, 38);
    const wCyn = hueBell(h0, 185, 28);
    const wBlu = hueBell(h0, 225, 34);

    if (recipe.hueShift) {
      const hs = recipe.hueShift;
      const dH =
        (hs.red ?? 0) * wRed +
        (hs.orange ?? 0) * wOrg +
        (hs.yellow ?? 0) * wYel +
        (hs.green ?? 0) * wGrn +
        (hs.cyan ?? 0) * wCyn +
        (hs.blue ?? 0) * wBlu;
      h += dH * (1 - skinClamp * 0.72);
    }

    if (recipe.hueSat) {
      const hsat = recipe.hueSat;
      let satMul = 1;
      satMul *= 1 + ((hsat.red ?? 1) - 1) * wRed;
      satMul *= 1 + ((hsat.orange ?? 1) - 1) * wOrg;
      satMul *= 1 + ((hsat.yellow ?? 1) - 1) * wYel;
      satMul *= 1 + ((hsat.green ?? 1) - 1) * wGrn;
      satMul *= 1 + ((hsat.cyan ?? 1) - 1) * wCyn;
      satMul *= 1 + ((hsat.blue ?? 1) - 1) * wBlu;
      s *= 1 + (satMul - 1) * (1 - skinClamp * 0.5);
    }
  }

  // Global saturation & vibrance
  const gSat = recipe.saturation ?? 1;
  const vib = recipe.vibrance ?? 0;
  s *= gSat;
  if (Math.abs(vib) > 1e-4) {
    s += vib * (1 - s) * Math.min(1, s * 4.5) * (1 - skinClamp * 0.45);
  }
  s = clamp01(s);

  [r, g, b] = hslToRgb(h, s, l0);

  // 4. 3-Way Luminance-Weighted Split Toning (Shadows / Midtones / Highlights)
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const shW = Math.pow(1 - luma, 2.2);
  const hiW = Math.pow(luma, 2.0);
  const midW = Math.max(0, 1 - Math.abs(luma - 0.5) * 2.0);
  const castGuard = 1 - skinClamp * 0.58;

  const sh = recipe.shadows ?? [0, 0, 0];
  const md = recipe.midtones ?? [0, 0, 0];
  const hi = recipe.highlights ?? [0, 0, 0];

  r = clamp01(r + (sh[0] * shW + md[0] * midW + hi[0] * hiW) * castGuard);
  g = clamp01(g + (sh[1] * shW + md[1] * midW + hi[1] * hiW) * castGuard);
  b = clamp01(b + (sh[2] * shW + md[2] * midW + hi[2] * hiW) * castGuard);

  return [r, g, b];
}

/**
 * Generates standard Adobe .CUBE RGB float array (R changes fastest, then G, then B).
 */
export function synthesizeBuiltinLutData(spec: BuiltinLutSpec, size = 17): Float32Array {
  const n = Math.max(2, Math.min(65, Math.round(size)));
  const out = new Float32Array(n * n * n * 3);
  const inv = 1 / (n - 1);
  let ptr = 0;
  for (let bi = 0; bi < n; bi++) {
    const b = bi * inv;
    for (let gi = 0; gi < n; gi++) {
      const g = gi * inv;
      for (let ri = 0; ri < n; ri++) {
        const r = ri * inv;
        const [or, og, ob] = evaluateBuiltinLutPixel(r, g, b, spec.recipe);
        out[ptr++] = or;
        out[ptr++] = og;
        out[ptr++] = ob;
      }
    }
  }
  return out;
}

/**
 * Serializes a built-in LUT to standard Adobe .CUBE text (33^3 by default)
 * for 1:1 Native D3D11 Texture3D & FFmpeg trilinear export parity.
 */
export function serializeBuiltinCubeLut(spec: BuiltinLutSpec, size = 33): string {
  const data = synthesizeBuiltinLutData(spec, size);
  const lines: string[] = [
    `# Synthesized by ShutDaCut Studio Color Engine (Original Clean-Room LUT)`,
    `TITLE "ShutDaCut - ${spec.name}"`,
    `LUT_3D_SIZE ${size}`,
    `DOMAIN_MIN 0.0 0.0 0.0`,
    `DOMAIN_MAX 1.0 1.0 1.0`,
  ];
  for (let i = 0; i < data.length; i += 3) {
    lines.push(`${data[i].toFixed(6)} ${data[i + 1].toFixed(6)} ${data[i + 2].toFixed(6)}`);
  }
  return lines.join('\n') + '\n';
}
