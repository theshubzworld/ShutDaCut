#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { version } from '../package.json';

interface BridgeInfo {
  host: string;
  port: number;
  token: string;
  pid?: number;
  version?: string;
}

function candidateBridgePaths(): string[] {
  const list: string[] = [];
  if (process.env.SHUTDACUT_BRIDGE_FILE) {
    list.push(process.env.SHUTDACUT_BRIDGE_FILE);
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    list.push(path.join(appData, 'ShutDaCut', 'mcp-bridge.json'));
    list.push(path.join(appData, 'shutdacut', 'mcp-bridge.json'));
  } else if (process.platform === 'darwin') {
    list.push(path.join(os.homedir(), 'Library', 'Application Support', 'ShutDaCut', 'mcp-bridge.json'));
    list.push(path.join(os.homedir(), 'Library', 'Application Support', 'shutdacut', 'mcp-bridge.json'));
  } else {
    const cfg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
    list.push(path.join(cfg, 'ShutDaCut', 'mcp-bridge.json'));
    list.push(path.join(cfg, 'shutdacut', 'mcp-bridge.json'));
  }
  return list;
}

function loadBridgeInfo(): BridgeInfo {
  for (const p of candidateBridgePaths()) {
    try {
      if (fs.existsSync(p)) {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as Partial<BridgeInfo>;
        if (parsed.port && parsed.token) {
          return {
            host: parsed.host || '127.0.0.1',
            port: parsed.port,
            token: parsed.token,
            pid: parsed.pid,
            version: parsed.version,
          };
        }
      }
    } catch {
      // try next path
    }
  }
  throw new Error(
    'ShutDaCut is not running (or the MCP Bridge is paused). Launch ShutDaCut on your desktop and make sure the MCP status dot in the top bar is enabled.'
  );
}

let lastSeenBridgeVersion: string | null = null;
let mcpConnected = false;

function observeBridgeVersion(bridgeVersion?: string): void {
  if (!bridgeVersion) return;
  if (lastSeenBridgeVersion !== null && lastSeenBridgeVersion !== bridgeVersion) {
    lastSeenBridgeVersion = bridgeVersion;
    if (mcpConnected) {
      try {
        server.sendToolListChanged();
      } catch {
        // Ignore if client does not support list_changed notifications
      }
    }
    return;
  }
  if (lastSeenBridgeVersion === null) {
    lastSeenBridgeVersion = bridgeVersion;
  }
}

function callBridge(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
  const info = loadBridgeInfo();
  const payload = JSON.stringify({ method, params });

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: info.host,
        port: info.port,
        path: '/rpc',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(payload),
          Authorization: `Bearer ${info.token}`,
        },
        timeout:
          method === 'export_video' || method === 'transcribe_and_caption'
            ? 600_000
            : method === 'inspect_media_frames'
              ? 120_000
              : 60_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          try {
            const parsed = JSON.parse(text) as { ok?: boolean; data?: unknown; error?: string };
            if (!parsed.ok) {
              reject(new Error(parsed.error || `ShutDaCut returned HTTP ${res.statusCode}`));
              return;
            }
            observeBridgeVersion(info.version);
            resolve(parsed.data);
          } catch {
            reject(new Error(`Invalid response from ShutDaCut (HTTP ${res.statusCode}): ${text.slice(0, 200)}`));
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(method === 'export_video' ? 'Export timed out. Check get_render_history before starting another render.' : `Timed out waiting for ShutDaCut to finish "${method}".`));
    });
    req.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ECONNREFUSED') {
        reject(
          new Error(
            'Could not connect to ShutDaCut live bridge (ECONNREFUSED). Launch ShutDaCut on your desktop and verify MCP Bridge is enabled.'
          )
        );
        return;
      }
      reject(err);
    });
    req.write(payload);
    req.end();
  });
}

function jsonText(data: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errorResult(err: unknown) {
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: `ShutDaCut MCP error: ${err instanceof Error ? err.message : String(err)}`,
      },
    ],
  };
}

const server = new McpServer({
  name: 'shutdacut-studio',
  version,
});

// Shared Reusable Zod Schemas
const transitionTypeSchema = z.enum([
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

const reviewFlagSchema = z.enum(['remove', 'replace', 'ai_edit', 'review', 'keep']);

const speedCurveSchema = z.enum(['none', 'montage', 'hero', 'bullet', 'jump_cut', 'flash_in', 'flash_out', 'custom']);

const speedCurvePointsSchema = z
  .array(z.array(z.number()).min(2).max(2))
  .min(2)
  .describe('Custom speed ramp control points: array of [normalizedProgress 0..1, relativeSpeedMultiplier 0.1..8]');

const transformSchema = z.object({
  x: z.number().min(-1).max(1).optional(),
  y: z.number().min(-1).max(1).optional(),
  scale: z.number().min(0.1).max(4).optional(),
  rotation: z.number().min(-360).max(360).optional(),
  opacity: z.number().min(0).max(1).optional(),
  fit: z.enum(['cover', 'contain']).optional(),
  blendMode: z.enum(['normal', 'screen', 'add', 'multiply', 'overlay', 'lighten']).optional(),
  flipH: z.boolean().optional(),
  flipV: z.boolean().optional(),
  cropTop: z.number().min(0).max(0.45).optional(),
  cropBottom: z.number().min(0).max(0.45).optional(),
  cropLeft: z.number().min(0).max(0.45).optional(),
  cropRight: z.number().min(0).max(0.45).optional(),
  borderRadius: z.number().min(0).max(200).optional(),
  borderWidth: z.number().min(0).max(24).optional(),
  borderColor: z.string().optional(),
  faceCropBias: z.number().min(-0.35).max(0.35).optional(),
});

const colorSchema = z.object({
  enabled: z.boolean().optional(),
  look: z.enum(['none', 'cinema', 'vivid', 'moody', 'warm', 'teal_orange', 'film_fade', 'bw']).optional(),
  intensity: z.number().min(0).max(1).optional(),
  brightness: z.number().min(-0.5).max(0.5).optional().describe('Exposure offset (-0.5..0.5)'),
  contrast: z.number().min(-0.5).max(0.5).optional(),
  highlights: z.number().min(-0.5).max(0.5).optional().describe('Highlight recovery / lift (-0.5..0.5)'),
  shadows: z.number().min(-0.5).max(0.5).optional().describe('Shadow lift / crush (-0.5..0.5)'),
  saturation: z.number().min(-1).max(1).optional(),
  vibrance: z.number().min(-0.5).max(0.5).optional().describe('Smart low-saturation vibrance (-0.5..0.5)'),
  colorDensity: z.number().min(-0.5).max(1).optional().describe('Subtractive 35mm film color density (-0.5..1.0): deepens saturated colors like Kodak 2383 cinema print without neon glare'),
  temperature: z.number().min(-1).max(1).optional().describe('Cool (-1) to Warm (+1)'),
  tint: z.number().min(-1).max(1).optional().describe('Green (-1) to Magenta (+1) cast neutralization'),
  fadedFilm: z.number().min(0).max(1).optional().describe('Matte film black-point lift (0..1)'),
  sharpen: z.number().min(0).max(1).optional().describe('Crispness / unsharp mask (0..1)'),
  vignette: z.number().min(0).max(1).optional(),
  gradientOverlay: z.enum(['none', 'sunset', 'teal_cinema', 'noir_bottom', 'amber_glow']).optional(),
  gradientOpacity: z.number().min(0).max(1).optional(),
  lutPath: z.string().nullable().optional().describe('Absolute path to external .cube 3D LUT file, "builtin://lut/<id>" from list_luts, or null to clear'),
  lutName: z.string().optional().describe('Optional display name for the bound LUT'),
  liftR: z.number().min(-0.5).max(0.5).optional().describe('Shadows Color Wheel Red (-0.5..0.5)'),
  liftG: z.number().min(-0.5).max(0.5).optional().describe('Shadows Color Wheel Green (-0.5..0.5)'),
  liftB: z.number().min(-0.5).max(0.5).optional().describe('Shadows Color Wheel Blue (-0.5..0.5)'),
  gammaR: z.number().min(-0.5).max(0.5).optional().describe('Midtones Color Wheel Red (-0.5..0.5)'),
  gammaG: z.number().min(-0.5).max(0.5).optional().describe('Midtones Color Wheel Green (-0.5..0.5)'),
  gammaB: z.number().min(-0.5).max(0.5).optional().describe('Midtones Color Wheel Blue (-0.5..0.5)'),
  gainR: z.number().min(-0.5).max(0.5).optional().describe('Highlights Color Wheel Red (-0.5..0.5)'),
  gainG: z.number().min(-0.5).max(0.5).optional().describe('Highlights Color Wheel Green (-0.5..0.5)'),
  gainB: z.number().min(-0.5).max(0.5).optional().describe('Highlights Color Wheel Blue (-0.5..0.5)'),
});

const videoFxSchema = z.object({
  filmGrain: z.number().min(0).max(1).optional(),
  dreamGlow: z.number().min(0).max(1).optional(),
  rgbSplit: z.number().min(0).max(1).optional(),
  vhsRetro: z.number().min(0).max(1).optional(),
  cinemaBars: z.number().min(0).max(1).optional(),
  mosaic: z.number().min(0).max(1).optional(),
  tiltShift: z.number().min(0).max(1).optional(),
  oldFilm: z.number().min(0).max(1).optional(),
  lightLeak: z.number().min(0).max(1).optional(),
  halation: z.number().min(0).max(1).optional().describe('True ruby-orange thresholded film halation on extreme highlights (>0.82 luma)'),
  prismEdge: z.number().min(0).max(1).optional().describe('Optical glass prism edge refraction & ghosting (preserves sharp center)'),
  anamorphicFlare: z.number().min(0).max(1).optional().describe('Warm champagne horizontal anamorphic streak flares on bright lights'),
  impactShake: z.number().min(0).max(1).optional(),
  whipBlur: z.number().min(0).max(1).optional(),
  blurBg: z.boolean().optional(),
  blurBgStrength: z.number().min(0.2).max(1).optional(),
  denoise: z.boolean().optional(),
  deflicker: z.boolean().optional(),
});

const audioFxSchema = z.object({
  pan: z.number().min(-1).max(1).optional().describe('Stereo pan (-1 Left .. 0 Center .. +1 Right)'),
  eqBass: z.number().min(-12).max(12).optional().describe('100 Hz bass shelf in dB (-12..12)'),
  eqMid: z.number().min(-12).max(12).optional().describe('1 kHz mid peaking EQ in dB (-12..12)'),
  eqTreble: z.number().min(-12).max(12).optional().describe('8 kHz treble shelf in dB (-12..12)'),
  denoiseStrength: z.number().min(0).max(1).optional().describe('Audio noise reduction strength (0..1)'),
  compressor: z.boolean().optional().describe('Enable dynamics compressor'),
  voiceChanger: z.enum(['none', 'deep', 'chipmunk', 'radio', 'robot', 'echo_hall', 'lofi']).optional(),
});

const animationSchema = z.object({
  inType: z.enum(['none', 'pop_in', 'slide_up', 'slide_down', 'focus_pull', 'spin_in']).optional(),
  inDurMs: z.number().min(100).max(3000).optional(),
  outType: z.enum(['none', 'fade_out', 'zoom_out', 'slide_down', 'blur_out']).optional(),
  outDurMs: z.number().min(100).max(3000).optional(),
  comboType: z.enum(['none', 'ken_burns_in', 'ken_burns_out', 'pendulum', 'beat_pulse', 'handheld']).optional(),
  comboIntensity: z.number().min(0.2).max(1).optional(),
});

const keyframePointSchema = z.object({
  timeMs: z.number().min(0).describe('Local clip offset in ms (0..clip.durationMs)'),
  value: z.number().describe('Target numeric value at this keyframe'),
  easing: z.enum(['linear', 'easeInOut', 'easeIn', 'easeOut', 'bounce']).optional(),
});

const keyframesMapSchema = z.object({
  scale: z.array(keyframePointSchema).optional(),
  x: z.array(keyframePointSchema).optional(),
  y: z.array(keyframePointSchema).optional(),
  rotation: z.array(keyframePointSchema).optional(),
  opacity: z.array(keyframePointSchema).optional(),
  volume: z.array(keyframePointSchema).optional(),
  maskX: z.array(keyframePointSchema).optional(),
  maskY: z.array(keyframePointSchema).optional(),
  maskWidth: z.array(keyframePointSchema).optional(),
  maskHeight: z.array(keyframePointSchema).optional(),
  maskRotation: z.array(keyframePointSchema).optional(),
});

const maskSchema = z.object({
  shape: z.enum(['none', 'circle', 'rectangle', 'linear', 'matte']).optional(),
  x: z.number().min(-0.5).max(0.5).optional(),
  y: z.number().min(-0.5).max(0.5).optional(),
  width: z.number().min(0.1).max(1.25).optional(),
  height: z.number().min(0.1).max(1.25).optional(),
  feather: z.number().min(0).max(0.4).optional(),
  rotation: z.number().min(-180).max(180).optional(),
  invert: z.boolean().optional(),
  mattePath: z.string().optional().describe('Absolute path to a grayscale/alpha Track Matte video (.mp4) or image (.png)'),
  choke: z.number().min(-1).max(1).optional().describe('Shrink (-1) or expand (+1) matte edge'),
  matteOffsetMs: z.number().min(-5000).max(5000).optional().describe('Matte sync offset in ms'),
  overlayPreview: z.boolean().optional().describe('Show Ruby-Lith mask overlay in live preview'),
  alignBlendMode: z.enum(['none', 'onion', 'difference']).optional().describe('Preview-only alignment mode for V2 over V1'),
  maskMode: z.enum(['luma', 'alpha']).optional(),
});

const chromaKeySchema = z.object({
  enabled: z.boolean().optional(),
  mode: z.enum(['chroma', 'luma_dark', 'luma_light']).optional(),
  keyColor: z.string().optional(),
  similarity: z.number().min(0.05).max(0.65).optional(),
  smoothness: z.number().min(0).max(0.4).optional(),
  spillSuppress: z.number().min(0).max(1).optional(),
});

const textStyleOverridesSchema = z.object({
  fontSize: z.number().min(12).max(260).optional(),
  xPos: z.number().min(0.04).max(0.96).optional().describe('Normalized horizontal position (0.04..0.96)'),
  yPos: z.number().min(0.04).max(0.96).optional().describe('Normalized vertical position (0.04..0.96)'),
  color: z.string().optional(),
  bgColor: z.string().optional(),
  accentColor: z.string().optional(),
  fontFamily: z.string().optional(),
  fontFilePath: z.string().optional(),
  subtitleFontFamily: z.string().optional().describe('Independent font family for subtitle line (e.g. serif subtitle under script headline)'),
  subtitleFontFilePath: z.string().optional(),
  subtitleFontSize: z.number().min(10).max(180).optional().describe('Explicit subtitle font size at 1080 ref'),
  subtitleLetterSpacing: z.number().min(0).max(0.8).optional().describe('Subtitle tracking in em (0..0.8)'),
  subtitleColor: z.string().optional().describe('Independent subtitle hex color'),
  subtitleUppercase: z.boolean().optional().describe('Independent uppercase toggle for subtitle'),
  maxWidth: z.number().min(0.4).max(0.96).optional().describe('Max normalized canvas width for auto-fit (default 0.88)'),
  uppercase: z.boolean().optional(),
  bold: z.boolean().optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  letterSpacing: z.number().min(0).max(0.6).optional(),
  motionInMs: z.number().min(0).max(3000).optional(),
  motionOutMs: z.number().min(0).max(3000).optional(),
  wrapHeadline: z.boolean().optional(),
  accentHeadline: z.boolean().optional(),
  anchorX: z.enum(['left', 'center', 'right']).optional(),
  anchorY: z.enum(['top', 'middle', 'bottom']).optional(),
  autoFit: z.boolean().optional(),
  lineHeight: z.number().min(0.8).max(2.2).optional(),
  gradientText: z.boolean().optional(),
  shadowBlur: z.number().min(0).max(40).optional(),
  textShadowBlur: z.number().min(0).max(40).optional().describe('Alias for shadowBlur'),
  shadowOpacity: z.number().min(0).max(1).optional(),
  textShadowOpacity: z.number().min(0).max(1).optional().describe('Alias for shadowOpacity'),
  shadowOffsetY: z.number().min(-20).max(20).optional(),
  shadowColor: z.string().optional(),
  strokeWidth: z.number().min(0).max(12).optional(),
  strokeColor: z.string().optional(),
  backdropEnabled: z.boolean().optional(),
  backdropColor: z.string().optional(),
  backdropOpacity: z.number().min(0).max(1).optional(),
  backdropRadius: z.number().min(0).max(48).optional(),
  backdropPadding: z.number().min(4).max(48).optional(),
  backdropScrim: z.enum(['none', 'bottom_soft', 'top_soft', 'radial_soft']).optional().describe('Soft feathered gradient scrim behind title (no hard box)'),
  backdropScrimOpacity: z.number().min(0).max(1).optional().describe('Feathered scrim opacity (0..1, default 0.48)'),
  backdropScrimColor: z.string().optional().describe('Feathered scrim hex color (default #000000)'),
  backdropScrimHeight: z.number().min(0.15).max(0.85).optional().describe('Feathered scrim coverage fraction (default 0.38)'),
});

const summaryResponseParams = {
  summaryOnly: z.boolean().optional().describe('Set true to return a compact response without dumping the full timeline/assets JSON'),
  returnTimeline: z.boolean().optional().describe('Set false for compact responses (or true on batch tools to include full timeline state)'),
};

// 1. Studio Status & Inspection
server.tool(
  'get_studio_status',
  'Get live ShutDaCut studio status: active view (hub/editor), FFmpeg/NVENC capabilities, workspace folders, active project, and Appearance theme.',
  {},
  async () => {
    try {
      return jsonText(await callBridge('get_studio_status'));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'list_projects',
  'List all saved .sdcproj projects in the ShutDaCut Universal Workspace.',
  {},
  async () => {
    try {
      return jsonText(await callBridge('list_projects'));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'get_timeline_state',
  'Inspect the live timeline: project metadata, playhead, tracks, masterAudio, media assets, clips (timing, color, FX, transitions, keyframes, speed curves, audioFx, transforms, textStyle), and markers. Use includeAssets:false / trackId / clipIds to keep responses lightweight on large projects.',
  {
    includeAssets: z.boolean().optional().describe('Include Media Pool assets[] array (default true; set false to save tokens on large projects)'),
    includeClips: z.boolean().optional().describe('Include clips[] array (default true)'),
    includeMarkers: z.boolean().optional().describe('Include markers[] array (default true)'),
    trackId: z.string().optional().describe('Optional filter: only return clips on this track ID'),
    clipIds: z.array(z.string()).optional().describe('Optional filter: only return clips matching these IDs'),
    startMs: z.number().min(0).optional().describe('Optional time-range filter start (ms): include clips overlapping [startMs, endMs]'),
    endMs: z.number().min(0).optional().describe('Optional time-range filter end (ms): include clips overlapping [startMs, endMs]'),
    flaggedOnly: z.boolean().optional().describe('Only return clips (and assets, if includeAssets is true) that have an AI reviewFlag set'),
    flagType: reviewFlagSchema.optional().describe('Optional filter: only return clips/assets with this specific reviewFlag ("remove" | "replace" | "ai_edit" | "review" | "keep")'),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('get_timeline_state', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

// 2. Project Lifecycle
server.tool(
  'create_project',
  'Create a new empty project and switch ShutDaCut into the live timeline editor.',
  {
    name: z.string().min(1).describe('Project name (e.g. "Vlog Ep 05")'),
    aspectRatio: z.enum(['16:9', '9:16', '1:1', '4:5']).default('16:9').describe('Canvas aspect ratio'),
    fps: z.union([z.literal(30), z.literal(60)]).default(30).describe('Timeline framerate (30 or 60)'),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('create_project', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'open_project',
  'Open an existing .sdcproj project file into the live ShutDaCut timeline.',
  {
    filePath: z.string().min(1).describe('Absolute path to the .sdcproj file'),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('open_project', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'save_project',
  'Save the current timeline directly to disk as a .sdcproj file inside the ShutDaCut workspace (no interactive dialog).',
  {
    filePath: z.string().optional().describe('Optional explicit .sdcproj path; defaults to Workspace/Projects/<name>.sdcproj'),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('save_project', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'rename_project',
  'Rename the active ShutDaCut project.',
  {
    name: z.string().min(1).describe('New project name'),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('rename_project', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'clear_timeline',
  'Clear all clips (or clips on specific tracks) from the timeline in a single Undo step while preserving the Media Pool assets by default.',
  {
    trackIds: z.array(z.string().min(1)).optional().describe('Optional list of track IDs to clear; omit to clear all tracks'),
    clearMarkers: z.boolean().default(false).describe('Also clear all timeline markers'),
    clearAssets: z.boolean().default(false).describe('Also clear imported Media Pool assets (default false)'),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('clear_timeline', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

// 3. Media & Timeline Assembly
server.tool(
  'import_media',
  'Import one or more local video, audio, or image files into ShutDaCut via FFprobe and optionally place them directly onto the timeline.',
  {
    filePaths: z.array(z.string().min(1)).min(1).describe('Absolute local file paths to import'),
    addToTimeline: z.boolean().default(true).describe('Also place imported clips onto the timeline immediately'),
    trackId: z.string().optional().describe('Optional target track ID (e.g. "track-v1", "track-v2", "track-a2")'),
    startMs: z.number().min(0).optional().describe('Optional starting timestamp in milliseconds'),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('import_media', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'load_sample_kit',
  'Generate and load ShutDaCut’s built-in FFmpeg demo reel (Hook clip + B-roll + beat + title) onto the timeline for quick testing or demos.',
  {},
  async () => {
    try {
      return jsonText(await callBridge('load_sample_kit'));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'add_clip_to_timeline',
  'Place an already-imported Media Pool asset onto a specific track and timestamp with optional trim, speed, speed curve, fades, and transform.',
  {
    assetId: z.string().min(1).describe('Asset ID from get_timeline_state or import_media'),
    trackId: z.string().optional().describe('Target track ID (e.g. "track-v1", "track-a2")'),
    startMs: z.number().min(0).optional().describe('Start time on timeline in milliseconds'),
    sourceInMs: z.number().min(0).optional().describe('Direct source trim in-point (ms)'),
    sourceOutMs: z.number().min(50).optional().describe('Direct source trim out-point (ms)'),
    durationMs: z.number().min(50).optional().describe('Optional explicit timeline duration (ms)'),
    speed: z.number().min(0.25).max(8).optional().describe('Optional playback speed multiplier (0.25..8)'),
    pitchLock: z.boolean().optional(),
    speedCurve: speedCurveSchema.optional(),
    speedCurvePoints: speedCurvePointsSchema.optional(),
    smoothSlowMo: z.boolean().optional(),
    volume: z.number().min(0).max(2).optional(),
    muted: z.boolean().optional(),
    fadeInMs: z.number().min(0).optional(),
    fadeOutMs: z.number().min(0).optional(),
    name: z.string().optional(),
    transform: transformSchema.optional(),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('add_clip_to_timeline', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'batch_add_clips',
  'Place dozens or hundreds of Media Pool clips onto the timeline in a single atomic Undo step (with trims, speeds, speed curves, transforms, color, FX, transitions, animations, audioFx, and keyframes). Returns compact clip IDs/timings by default.',
  {
    clips: z
      .array(
        z.object({
          assetId: z.string().min(1),
          trackId: z.string().optional(),
          startMs: z.number().min(0).optional().describe('Timeline start (ms); omits to auto-append sequentially on the track'),
          sourceInMs: z.number().min(0).optional(),
          sourceOutMs: z.number().min(50).optional(),
          durationMs: z.number().min(50).optional(),
          speed: z.number().min(0.25).max(8).optional(),
          pitchLock: z.boolean().optional(),
          speedCurve: speedCurveSchema.optional(),
          speedCurvePoints: speedCurvePointsSchema.optional(),
          smoothSlowMo: z.boolean().optional(),
          volume: z.number().min(0).max(2).optional(),
          muted: z.boolean().optional(),
          disabled: z.boolean().optional(),
      reviewFlag: reviewFlagSchema.nullable().optional(),
      reviewNote: z.string().nullable().optional(),
          fadeInMs: z.number().min(0).optional(),
          fadeOutMs: z.number().min(0).optional(),
          name: z.string().optional(),
          transform: transformSchema.optional(),
          color: colorSchema.optional(),
          videoFx: videoFxSchema.optional(),
          audioFx: audioFxSchema.optional(),
          transitionIn: z
            .object({
              type: transitionTypeSchema,
              durationMs: z.number().min(100).max(2500).default(500),
            })
            .optional(),
          animation: animationSchema.optional(),
          keyframes: keyframesMapSchema.optional(),
          mask: maskSchema.optional(),
          chromaKey: chromaKeySchema.optional(),
        })
      )
      .min(1),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('batch_add_clips', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'edit_clip',
  'Modify a clip’s position, track, trim duration, speed/speedCurve, volume, fades, audioFx, animation, keyframes, mask, chromaKey, text/title typography, disabled/muted flags, or full transform (including crop, borderRadius, flipH/V, blendMode). Full Undo supported.',
  {
    clipId: z.string().min(1).describe('Clip ID from get_timeline_state'),
    assetId: z.string().min(1).optional().describe('Swap the clip’s media source asset in place while preserving timeline position, duration, color grade, transitions, and transform'),
    name: z.string().optional(),
    startMs: z.number().min(0).optional().describe('Move clip to this timeline start time (ms)'),
    trackId: z.string().optional().describe('Move clip to this track ID'),
    trimLeftStartMs: z.number().min(0).optional().describe('Trim left edge to this timeline timestamp (ms)'),
    sourceInMs: z.number().min(0).optional().describe('Direct source trim in-point (ms)'),
    sourceOutMs: z.number().min(50).optional().describe('Direct source trim out-point (ms)'),
    durationMs: z.number().min(50).optional().describe('Set new clip duration by trimming right edge (ms)'),
    speed: z.number().min(0.25).max(8).optional().describe('Playback speed multiplier (0.25..8)'),
    pitchLock: z.boolean().optional().describe('Keep audio pitch locked when speed != 1 (default true)'),
    speedCurve: speedCurveSchema.optional().describe('Variable speed ramp preset or "custom" with speedCurvePoints'),
    speedCurvePoints: speedCurvePointsSchema.optional(),
    smoothSlowMo: z.boolean().optional().describe('Enable optical-flow smooth slow motion on export'),
    volume: z.number().min(0).max(2).optional().describe('Audio gain multiplier (0..2, 1 = 100%)'),
    muted: z.boolean().optional(),
    voiceEnhance: z.boolean().optional(),
    fadeInMs: z.number().min(0).optional().describe('Fade-in duration (ms)'),
    fadeOutMs: z.number().min(0).optional().describe('Fade-out duration (ms)'),
    disabled: z.boolean().optional().describe('Mute/hide clip without deleting'),
    reviewFlag: reviewFlagSchema.nullable().optional().describe('Set or clear (null) the clip’s AI review flag'),
    reviewNote: z.string().nullable().optional().describe('Set or clear (null) the clip’s AI review note'),
    text: z.string().optional().describe('Updated primary text (for text/title clips)'),
    subtitle: z.string().optional().describe('Updated subtitle line (for motion title clips)'),
    wrapHeadline: z.boolean().optional().describe('Enable or disable headline wrapping on supported motion titles'),
    accentHeadline: z.boolean().optional().describe('Render *selected words* in the accent color on titles with supportsWordAccent'),
    fontSize: z.number().min(12).max(260).optional(),
    xPos: z.number().min(0.04).max(0.96).optional(),
    yPos: z.number().min(0.04).max(0.96).optional(),
    align: z.enum(['left', 'center', 'right']).optional(),
    uppercase: z.boolean().optional(),
    bold: z.boolean().optional(),
    letterSpacing: z.number().min(0).max(0.6).optional(),
    color: z.string().optional().describe('Text primary hex color (for text/title clips)'),
    bgColor: z.string().optional(),
    accentColor: z.string().optional(),
    fontFamily: z.string().optional(),
    fontFilePath: z.string().optional(),
    subtitleFontFamily: z.string().optional(),
    subtitleFontFilePath: z.string().optional(),
    subtitleFontSize: z.number().min(10).max(180).optional(),
    subtitleLetterSpacing: z.number().min(0).max(0.8).optional(),
    subtitleColor: z.string().optional(),
    subtitleUppercase: z.boolean().optional(),
    maxWidth: z.number().min(0.4).max(0.96).optional(),
    motionInMs: z.number().min(0).max(3000).optional(),
    motionOutMs: z.number().min(0).max(3000).optional(),
    shadowBlur: z.number().min(0).max(40).optional(),
    textShadowBlur: z.number().min(0).max(40).optional(),
    shadowOpacity: z.number().min(0).max(1).optional(),
    textShadowOpacity: z.number().min(0).max(1).optional(),
    backdropScrim: z.enum(['none', 'bottom_soft', 'top_soft', 'radial_soft']).optional(),
    backdropScrimOpacity: z.number().min(0).max(1).optional(),
    backdropScrimColor: z.string().optional(),
    backdropScrimHeight: z.number().min(0.15).max(0.85).optional(),
    textStyle: textStyleOverridesSchema.optional().describe('Full title/caption typography & backdrop overrides'),
    transform: transformSchema.optional().describe('Visual transform, crop, borderRadius, flip, fit, and blendMode overrides'),
    audioFx: audioFxSchema.optional().describe('Per-clip EQ, pan, compressor, denoise, and voiceChanger'),
    animation: animationSchema.optional().describe('Clip In/Out/Combo motion presets (e.g. ken_burns_in, fade_out)'),
    keyframes: keyframesMapSchema.optional().describe('Keyframe animation tracks (scale, x, y, rotation, opacity, volume)'),
    mask: maskSchema.optional(),
    chromaKey: chromaKeySchema.optional(),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('edit_clip', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'split_clip',
  'Blade-split a clip (or all clips under playhead) at an exact millisecond timestamp.',
  {
    timeMs: z.number().min(0).describe('Timestamp in milliseconds where the cut should occur'),
    clipId: z.string().optional().describe('Optional specific clip ID to split; omit to split at playhead'),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('split_clip', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'delete_clips',
  'Delete one or more clips from the timeline, optionally ripple-closing the gap.',
  {
    clipIds: z.array(z.string().min(1)).min(1).describe('Array of clip IDs to remove'),
    ripple: z.boolean().default(false).describe('If true, ripple-shift following clips left to close gaps'),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('delete_clips', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

// 4. AI & Audio Automation
server.tool(
  'remove_silence',
  'Run local FFmpeg silence detection on a clip and automatically cut dead air pauses out of the timeline.',
  {
    clipId: z.string().optional().describe('Target clip ID (defaults to selected or first video/audio clip)'),
    thresholdDb: z.number().min(-60).max(-10).default(-35).describe('Silence floor in dB (default -35)'),
    minSilenceMs: z.number().min(150).max(5000).default(550).describe('Minimum pause duration to cut (ms)'),
    paddingMs: z.number().min(0).max(400).default(110).describe('Breathing room kept around speech (ms)'),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('remove_silence', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'transcribe_and_caption',
  'Transcribe the specified clip or all selected audio/video clips with installed local Whisper by default. Explicit groq mode sends those ranges to Groq.',
  {
    provider: z.enum(['local', 'groq']).default('local'),
    clipId: z.string().optional().describe('Target video/audio clip ID'),
    preset: z.enum(['hormozi', 'karaoke', 'minimal', 'neon', 'cinema']).default('karaoke'),
    mode: z.enum(['speech', 'lyrics']).default('speech'),
    reviewLyrics: z.boolean().optional().describe('Recheck a suspect section with Groq, up to 28 extra seconds per clip (default true for lyrics)'),
    model: z.enum(['whisper-large-v3-turbo', 'whisper-large-v3']).optional().describe('Defaults to large-v3 for lyrics and turbo for speech'),
    language: z.string().default('auto').describe('Language code ("auto", "en", "hi", "ur", "pa", etc.)'),
    wordsPerLine: z.number().int().min(1).max(8).default(4),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('transcribe_and_caption', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'detect_beats',
  'Run local audio onset beat detection on a music/video clip and drop snap-able emerald beat markers onto the timeline ruler.',
  {
    clipId: z.string().optional().describe('Target audio or video clip ID'),
    sensitivity: z.number().min(0.2).max(1).default(0.55).describe('Beat sensitivity (0.2..1.0)'),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('detect_beats', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

// 5. Titles, Color Grading, Video FX, Transitions & Reframe
server.tool(
  'list_title_templates',
  'Browse or search ShutDaCut’s 100 built-in native motion title templates by category or keyword.',
  {
    category: z.enum(['all', 'cinema', 'hooks', 'lower_third', 'ui_hud', 'social', 'credits']).default('all'),
    query: z.string().optional().describe('Optional search keyword (e.g. "neon", "glitch", "lower", "cinema")'),
    limit: z.number().int().min(1).max(100).default(25),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('list_title_templates', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'list_fonts',
  'Discover fonts available to ShutDaCut’s Canvas/Chromium renderer: bundled studio fonts, local Effects Pack .ttf/.otf fonts, and OS-installed system fonts.',
  {
    query: z.string().optional().describe('Optional case-insensitive filter (e.g. "vibes", "marcellus", "serif", "bodoni")'),
    source: z.enum(['all', 'bundled', 'effects_pack', 'system']).default('all'),
    limit: z.number().int().min(1).max(500).default(150),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('list_fonts', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'add_title',
  'Add a styled caption or any of the 100 native animated motion titles onto the timeline, with full headline & independent subtitle typography, feathered backdrop scrims, color, motion, and placement overrides.',
  {
    text: z.string().optional().describe('Headline text. Bold Kinetic and Big Stat support *selected words* in the accent color.'),
    subtitle: z.string().optional().describe('Optional secondary subtitle (for motion templates)'),
    templateId: z.string().optional().describe('Optional native motion title templateId from list_title_templates'),
    preset: z.enum(['hormozi', 'karaoke', 'minimal', 'neon', 'cinema']).default('hormozi'),
    trackId: z.string().optional().describe('Optional target text track ID'),
    startMs: z.number().min(0).optional().describe('Start timestamp on timeline (ms; defaults to playhead)'),
    durationMs: z.number().min(300).optional().describe('Duration on timeline (ms)'),
    fontSize: z.number().min(12).max(260).optional(),
    xPos: z.number().min(0.04).max(0.96).optional(),
    yPos: z.number().min(0.04).max(0.96).optional(),
    align: z.enum(['left', 'center', 'right']).optional(),
    uppercase: z.boolean().optional(),
    bold: z.boolean().optional(),
    letterSpacing: z.number().min(0).max(0.6).optional(),
    color: z.string().optional(),
    bgColor: z.string().optional(),
    accentColor: z.string().optional(),
    fontFamily: z.string().optional(),
    fontFilePath: z.string().optional(),
    subtitleFontFamily: z.string().optional(),
    subtitleFontFilePath: z.string().optional(),
    subtitleFontSize: z.number().min(10).max(180).optional(),
    subtitleLetterSpacing: z.number().min(0).max(0.8).optional(),
    subtitleColor: z.string().optional(),
    subtitleUppercase: z.boolean().optional(),
    maxWidth: z.number().min(0.4).max(0.96).optional(),
    motionInMs: z.number().min(0).max(3000).optional(),
    motionOutMs: z.number().min(0).max(3000).optional(),
    wrapHeadline: z.boolean().optional(),
    accentHeadline: z.boolean().optional(),
    shadowBlur: z.number().min(0).max(40).optional(),
    textShadowBlur: z.number().min(0).max(40).optional(),
    shadowOpacity: z.number().min(0).max(1).optional(),
    textShadowOpacity: z.number().min(0).max(1).optional(),
    backdropScrim: z.enum(['none', 'bottom_soft', 'top_soft', 'radial_soft']).optional(),
    backdropScrimOpacity: z.number().min(0).max(1).optional(),
    backdropScrimColor: z.string().optional(),
    backdropScrimHeight: z.number().min(0.15).max(0.85).optional(),
    style: textStyleOverridesSchema.optional().describe('Additional typography, shadow, stroke, scrim, and backdrop overrides'),
    transform: transformSchema.optional(),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('add_title', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'apply_color_and_fx',
  'Apply full color grading (exposure, contrast, highlights, shadows, saturation, vibrance, colorDensity, temperature, tint, fadedFilm, sharpen, vignette, 3-way lift/gamma/gain color wheels, external .cube or builtin 3D LUTs) and/or Video FX shaders to a clip — or create an Adjustment Layer on a chosen video track.',
  {
    clipId: z.string().optional().describe('Target clip ID (ignored if createAdjustmentLayer is true)'),
    createAdjustmentLayer: z.boolean().default(false).describe('Create a new Adjustment Layer above the timeline'),
    trackId: z.string().optional().describe('Optional target video track ID when createAdjustmentLayer is true'),
    startMs: z.number().min(0).optional().describe('Adjustment Layer start time (ms)'),
    durationMs: z.number().min(500).optional().describe('Adjustment Layer duration (ms)'),
    color: colorSchema.optional(),
    videoFx: videoFxSchema.optional(),
    clearVideoFx: z
      .array(z.string().min(1))
      .optional()
      .describe('Explicit Video FX keys to remove cleanly from clip.videoFx (e.g. ["vhsRetro", "oldFilm"])'),
    resetClipFinish: z
      .boolean()
      .optional()
      .describe('Reset clip-level look, fadedFilm, vignette, and sharpen before applying color (useful when promoting finish to an Adjustment Layer)'),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('apply_color_and_fx', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'batch_apply_color_and_fx',
  'Grade or apply Video FX / 3D LUTs across many clips in a single atomic Undo step — either uniformly via clipIds[] / trackId or individually via operations[]. Automatically prunes 0/false videoFx keys and supports clearVideoFx[] and resetClipFinish. Compact response by default.',
  {
    clipIds: z.array(z.string().min(1)).optional().describe('Apply shared color/videoFx to these clip IDs'),
    trackId: z.string().optional().describe('Apply shared color/videoFx to all visual/adjustment clips on this track'),
    color: colorSchema.optional(),
    videoFx: videoFxSchema.optional(),
    clearVideoFx: z
      .array(z.string().min(1))
      .optional()
      .describe('Video FX keys to cleanly prune from every targeted clip'),
    resetClipFinish: z
      .boolean()
      .optional()
      .describe('Reset clip-level look, fadedFilm, vignette, and sharpen on every targeted clip before applying color'),
    operations: z
      .array(
        z.object({
          clipId: z.string().min(1),
          color: colorSchema.optional(),
          videoFx: videoFxSchema.optional(),
          clearVideoFx: z.array(z.string().min(1)).optional(),
          resetClipFinish: z.boolean().optional(),
        })
      )
      .optional()
      .describe('Optional per-clip grading operations (overrides clipIds/trackId mode)'),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('batch_apply_color_and_fx', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'list_luts',
  'List all built-in clean-room Studio 3D LUTs (builtin://lut/<id>) plus any local .cube LUT files in the user’s Effects Pack folder.',
  {
    category: z.enum(['all', 'cinema', 'film', 'mood', 'portrait', 'vivid', 'mono']).default('all'),
    query: z.string().optional(),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('list_luts', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'create_custom_lut',
  'Synthesize a real 33³ Adobe .CUBE 3D LUT with cylindrical HSL selective color (per-hue Red/Orange/Yellow/Green/Cyan/Blue shift & saturation), skin-tone protection, filmic tone curve (toe/shoulder/contrast/pivot), and 3-way split-toning. Saves to disk and optionally binds directly to clips/tracks with 1:1 preview & GPU/FFmpeg export parity.',
  {
    name: z.string().min(1).describe('Name for the custom LUT (e.g. "Reception Matte Skin Guard")'),
    recipe: z.object({
      toe: z.number().min(0).max(0.2).optional().describe('Black floor matte lift (0..0.2)'),
      shoulder: z.number().min(0.8).max(1).optional().describe('Highlight shoulder roll-off (0.8..1.0)'),
      contrast: z.number().min(-0.4).max(0.7).optional(),
      pivot: z.number().min(0.3).max(0.7).optional(),
      exposure: z.number().min(-0.3).max(0.3).optional(),
      saturation: z.number().min(0).max(1.8).optional().describe('Global saturation multiplier (1.0 = neutral)'),
      vibrance: z.number().min(-0.4).max(0.6).optional(),
      shadows: z.array(z.number()).min(3).max(3).optional().describe('Shadows RGB split-tone [r, g, b] in [-0.25..0.25]'),
      midtones: z.array(z.number()).min(3).max(3).optional().describe('Midtones RGB split-tone [r, g, b] in [-0.25..0.25]'),
      highlights: z.array(z.number()).min(3).max(3).optional().describe('Highlights RGB split-tone [r, g, b] in [-0.25..0.25]'),
      hueShift: z
        .object({
          red: z.number().min(-45).max(45).optional(),
          orange: z.number().min(-45).max(45).optional(),
          yellow: z.number().min(-45).max(45).optional(),
          green: z.number().min(-45).max(45).optional(),
          cyan: z.number().min(-45).max(45).optional(),
          blue: z.number().min(-45).max(45).optional(),
        })
        .optional()
        .describe('Selective HSL hue shift in degrees per color band'),
      hueSat: z
        .object({
          red: z.number().min(0).max(2).optional(),
          orange: z.number().min(0).max(2).optional(),
          yellow: z.number().min(0).max(2).optional(),
          green: z.number().min(0).max(2).optional(),
          cyan: z.number().min(0).max(2).optional(),
          blue: z.number().min(0).max(2).optional(),
        })
        .optional()
        .describe('Selective HSL saturation multiplier per color band (1.0 = neutral)'),
      skinProtect: z.number().min(0).max(1).optional().describe('Protect skin tones (~15-38 deg) from casts/shifts (0..1)'),
      mono: z
        .object({
          weights: z.array(z.number()).min(3).max(3).describe('RGB luminance weights [r, g, b]'),
          shadowTint: z.array(z.number()).min(3).max(3).optional().describe('Shadow tint RGB [r, g, b]'),
          highlightTint: z.array(z.number()).min(3).max(3).optional().describe('Highlight tint RGB [r, g, b]'),
        })
        .optional(),
    }),
    size: z.number().int().min(17).max(65).default(33),
    outputPath: z.string().optional().describe('Optional explicit .cube destination path'),
    clipId: z.string().optional().describe('Optional single clip/adjustment layer to bind this LUT onto'),
    clipIds: z.array(z.string()).optional().describe('Optional multiple clips to bind this LUT onto'),
    trackId: z.string().optional().describe('Optional track ID to bind this LUT onto all visual clips on that track'),
    intensity: z.number().min(0).max(1).default(1),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('create_custom_lut', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'apply_transition',
  'Add a true A→B cut-seam transition (Cross Dissolve, Film Dissolve, Dip to Black, Wipe, Slide, Zoom, Iris) to the start of a clip, or pass type:"none" to clear it.',
  {
    clipId: z.string().min(1).describe('Clip ID receiving the incoming transition'),
    type: transitionTypeSchema.default('dissolve'),
    durationMs: z
      .number()
      .min(0)
      .max(2500)
      .optional()
      .describe('Transition duration in ms (100..2500, default 500; optional and ignored when type is "none")'),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('apply_transition', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'batch_apply_transition',
  'Apply or clear cut-seam transitions across many clips in a single atomic Undo step — via per-clip operations[] or uniformly across clipIds[] / trackId (with skipFirst:true by default on trackId). Compact response by default.',
  {
    operations: z
      .array(
        z.object({
          clipId: z.string().min(1),
          type: transitionTypeSchema,
          durationMs: z.number().min(0).max(2500).optional(),
        })
      )
      .optional(),
    clipIds: z.array(z.string().min(1)).optional(),
    trackId: z.string().optional(),
    type: transitionTypeSchema.optional(),
    durationMs: z.number().min(0).max(2500).optional(),
    skipFirst: z.boolean().default(true).describe('When using trackId, skip the first clip on the track so the opening clip has no seam transition'),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('batch_apply_transition', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'apply_audio_crossfade',
  'Create a smooth constant-power (cos/sin) audio crossfade between two audio clips on the same audio track or across two Music tracks.',
  {
    outClipId: z.string().min(1).describe('Outgoing (earlier) audio clip ID'),
    inClipId: z.string().min(1).describe('Incoming (later) audio clip ID'),
    durationMs: z.number().min(80).max(15000).default(1500).describe('Equal-power crossfade overlap duration in ms'),
    alignMode: z
      .enum(['shift_in_left', 'extend_out_right', 'center_overlap'])
      .default('shift_in_left')
      .describe('How to align the two clips to create the overlap'),
    clearLinearFades: z.boolean().default(true).describe('Clear outgoing fadeOutMs and incoming fadeInMs so equal-power math is not double-faded'),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('apply_audio_crossfade', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'set_keyframes',
  'Animate scale, x, y, rotation, opacity, or volume keyframes (with linear, easeInOut, easeIn, easeOut, or bounce easing) on one or many clips in a single atomic Undo step. Full 1:1 preview and FFmpeg export parity.',
  {
    clipId: z.string().optional().describe('Single target clip ID (omit when passing operations[])'),
    keyframes: keyframesMapSchema.optional().describe('Map of property -> sorted array of { timeMs, value, easing? }'),
    property: z
      .enum(['scale', 'x', 'y', 'rotation', 'opacity', 'volume', 'maskX', 'maskY', 'maskWidth', 'maskHeight', 'maskRotation'])
      .optional()
      .describe('Optional single-property shorthand paired with points[]'),
    points: z.array(keyframePointSchema).optional(),
    mode: z.enum(['replace', 'merge']).default('replace').describe('replace clears omitted properties; merge preserves existing keyframes on other properties'),
    operations: z
      .array(
        z.object({
          clipId: z.string().min(1),
          keyframes: keyframesMapSchema,
          mode: z.enum(['replace', 'merge']).optional(),
        })
      )
      .optional()
      .describe('Optional batch keyframe operations across multiple clips'),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('set_keyframes', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'clear_keyframes',
  'Clear all keyframes (or specific properties) on a clip.',
  {
    clipId: z.string().min(1),
    properties: z
      .array(z.enum(['scale', 'x', 'y', 'rotation', 'opacity', 'volume', 'maskX', 'maskY', 'maskWidth', 'maskHeight', 'maskRotation']))
      .optional(),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('clear_keyframes', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'set_master_audio',
  'Configure ShutDaCut’s Master Audio Bus: -14 LUFS loudness normalization, true-peak limiter, 3-band mastering EQ (sub-bass/presence/air), and master gain.',
  {
    enabled: z.boolean().optional(),
    normalizeLufs: z.boolean().optional(),
    targetLufs: z.number().min(-24).max(-8).optional(),
    truePeakLimiter: z.boolean().optional(),
    eqSubBass: z.number().min(-12).max(12).optional().describe('60 Hz lowshelf in dB'),
    eqPresence: z.number().min(-12).max(12).optional().describe('3 kHz peaking EQ in dB'),
    eqAir: z.number().min(-12).max(12).optional().describe('12 kHz highshelf in dB'),
    masterVolume: z.number().min(0).max(2).optional(),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('set_master_audio', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'add_marker',
  'Add one or many named timeline Chapter/Beat markers with custom colors in a single Undo step.',
  {
    timeMs: z.number().min(0).optional().describe('Timestamp in ms (for single marker; defaults to playhead)'),
    label: z.string().optional().describe('Marker label (e.g. "Act III: Grand Entry")'),
    color: z.string().optional().describe('Hex swatch color (e.g. "#F28C28", "#22C55E")'),
    markers: z
      .array(
        z.object({
          timeMs: z.number().min(0),
          label: z.string().min(1),
          color: z.string().optional(),
        })
      )
      .optional()
      .describe('Optional batch array of markers to add at once'),
    replaceExisting: z.boolean().default(false).describe('When using markers[], replace all existing timeline markers'),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('add_marker', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'delete_markers',
  'Delete one or more timeline markers by ID.',
  {
    markerIds: z.array(z.string().min(1)).min(1),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('delete_markers', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'clear_markers',
  'Clear all timeline markers, or filter by hex color / label prefix (e.g. clear only beat markers while keeping chapter markers).',
  {
    color: z.string().optional().describe('Optional hex color filter (only remove markers with this color)'),
    labelPrefix: z.string().optional().describe('Optional label prefix filter (case-insensitive)'),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('clear_markers', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'inspect_media_frames',
  'Visually inspect any Media Pool asset (or local video/image file) BEFORE placing it on the timeline by extracting a timestamp-labeled contact sheet or exact sub-second frames, plus optional FFmpeg scene-change detection.',
  {
    assetId: z.string().optional().describe('Media Pool asset ID from get_timeline_state'),
    filePath: z.string().optional().describe('Direct absolute path to a local video/image file'),
    mode: z.enum(['contact_sheet', 'frames']).default('contact_sheet').describe('contact_sheet returns 1 tiled grid image; frames returns individual images'),
    count: z.number().int().min(1).max(20).default(6).describe('Number of evenly spaced frames across [startMs, endMs]'),
    cols: z.number().int().min(1).max(6).optional().describe('Columns for contact_sheet grid'),
    startMs: z.number().min(0).optional().describe('Start of inspection window (ms)'),
    endMs: z.number().min(50).optional().describe('End of inspection window (ms)'),
    timestampsMs: z.array(z.number().min(0)).max(16).optional().describe('Optional explicit timestamps (ms) to extract instead of evenly spaced count'),
    tileWidth: z.number().int().min(160).max(960).optional().describe('Width in px per frame tile (default 420 for sheet, 640 for individual frames)'),
    burnTimestamps: z.boolean().default(true).describe('Burn MM:SS.s labels onto contact sheet tiles'),
    detectScenes: z.boolean().default(false).describe('Also run FFmpeg scene-change detection to return sceneChangeMs[] timestamps'),
    sceneThreshold: z.number().min(0.05).max(0.95).default(0.28),
    saveToDisk: z.boolean().default(false).describe('Save contact sheet JPEG into Workspace/Snapshots'),
  },
  async (args) => {
    try {
      const res = (await callBridge('inspect_media_frames', args)) as {
        assetId?: string;
        assetName?: string;
        filePath: string;
        durationMs: number;
        width: number;
        height: number;
        fps: number;
        frameTimestampsMs: number[];
        sceneChangeMs?: number[];
        contactSheetBase64?: string;
        contactSheetMimeType?: string;
        frames?: Array<{ timeMs: number; base64: string; mimeType: string }>;
        savedPath?: string | null;
      };
      const meta = {
        assetId: res.assetId,
        assetName: res.assetName,
        filePath: res.filePath,
        durationMs: res.durationMs,
        width: res.width,
        height: res.height,
        fps: res.fps,
        frameTimestampsMs: res.frameTimestampsMs,
        ...(res.sceneChangeMs ? { sceneChangeMs: res.sceneChangeMs } : {}),
        ...(res.savedPath ? { savedPath: res.savedPath } : {}),
      };
      const content: Array<
        | { type: 'text'; text: string }
        | { type: 'image'; data: string; mimeType: string }
      > = [{ type: 'text' as const, text: JSON.stringify(meta, null, 2) }];
      if (res.contactSheetBase64) {
        content.push({
          type: 'image' as const,
          data: res.contactSheetBase64,
          mimeType: res.contactSheetMimeType || 'image/jpeg',
        });
      } else if (Array.isArray(res.frames)) {
        for (const f of res.frames) {
          content.push({
            type: 'image' as const,
            data: f.base64,
            mimeType: f.mimeType || 'image/jpeg',
          });
        }
      }
      return { content };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'smart_reframe',
  'Auto-reframe the entire timeline to a new aspect ratio (e.g. 16:9 → 9:16 Reels/Shorts) with optional blurred video background.',
  {
    aspectRatio: z.enum(['9:16', '16:9', '1:1', '4:5']).default('9:16'),
    blurredBg: z.boolean().default(true).describe('Keep full landscape frame with blurred background fill (true) or crop-fill (false)'),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('smart_reframe', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'set_appearance',
  'Switch ShutDaCut’s live Design System, global Icon Pack, panel geometry, or corner style.',
  {
    theme: z.enum(['nixtio', 'liquid', 'alabaster', 'obsidian', 'dark', 'espresso', 'paper', 'matcha']).optional(),
    iconPack: z.enum(['auto', 'fill', 'duotone', 'regular', 'bold']).optional(),
    layoutMode: z.enum(['auto', 'floating', 'docked']).optional(),
    cornerStyle: z.enum(['auto', 'sharp', 'modern', 'pill']).optional(),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('set_appearance', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

// 6. Vision Feedback Loop, Playhead, Undo/Redo & NVENC Export
server.tool(
  'capture_monitor_frame',
  'Seek the live Cinema Monitor to a timestamp and return the actual rendered PNG frame as an image so you can visually inspect framing, titles, captions, and color grading.',
  {
    timeMs: z.number().min(0).optional().describe('Timestamp to inspect in milliseconds (defaults to current playhead)'),
    saveToDisk: z.boolean().default(true).describe('Also save the PNG snapshot inside Workspace/Snapshots'),
  },
  async (args) => {
    try {
      const res = (await callBridge('capture_monitor_frame', args)) as {
        timeMs: number;
        width: number;
        height: number;
        savedPath: string | null;
        base64Png: string;
        mimeType: string;
      };
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(
              {
                timeMs: res.timeMs,
                width: res.width,
                height: res.height,
                savedPath: res.savedPath,
              },
              null,
              2
            ),
          },
          {
            type: 'image' as const,
            data: res.base64Png,
            mimeType: res.mimeType || 'image/png',
          },
        ],
      };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'get_render_history',
  'List current project render jobs, progress, errors and output paths. Pass jobId for the detailed history of one job.',
  { jobId: z.string().optional(), limit: z.number().int().min(1).max(100).optional() },
  async args => {
    try { return jsonText(await callBridge('get_render_history', args)); }
    catch (err) { return errorResult(err); }
  }
);

server.tool(
  'export_video',
  'Render the current timeline to an MP4 file using ShutDaCut’s local FFmpeg + NVIDIA NVENC hardware pipeline (including 1:1 native motion titles).',
  {
    preset: z.enum(['source', 'reels', 'youtube_1080', 'youtube_4k', 'square', 'compact']).default('source'),
    previewOnly: z.boolean().optional().describe('Set true to check inputs, duration and output path without writing files. Reuse the returned outputPath to export.'),
    outputPath: z.string().optional().describe('Optional explicit .mp4 output path; defaults to Workspace/Exports/'),
    fps: z.union([z.literal(30), z.literal(60)]).optional(),
    encoder: z.enum(['auto', 'nvenc', 'x264']).default('auto'),
    quality: z.enum(['fast', 'balanced', 'high']).default('balanced'),
    audioVoicePolish: z.boolean().default(false),
    audioDuckMusic: z.boolean().default(false),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('export_video', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'add_track',
  'Dynamically add a new Video, Text, Music, SFX, or Dialogue track to the timeline.',
  {
    type: z.enum(['video', 'text', 'audio']).default('audio'),
    role: z.enum(['video', 'overlay', 'text', 'dialogue', 'music', 'sfx']).optional(),
    name: z.string().optional().describe('Optional display name for the new track'),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('add_track', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'update_track',
  'Modify a track’s name, volume, stereo pan, mute/solo/hidden/locked flags, auto-ducking, or swatch color.',
  {
    trackId: z.string().min(1),
    name: z.string().optional(),
    volume: z.number().min(0).max(2).optional(),
    pan: z.number().min(-1).max(1).optional(),
    muted: z.boolean().optional(),
    solo: z.boolean().optional(),
    hidden: z.boolean().optional(),
    locked: z.boolean().optional(),
    autoDuck: z.boolean().optional(),
    duckAmountDb: z.number().min(-36).max(0).optional(),
    color: z.string().optional(),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('update_track', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'remove_track',
  'Remove an extra track (and its clips) from the timeline with full Undo support.',
  {
    trackId: z.string().min(1).describe('Track ID from get_timeline_state'),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('remove_track', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'reorder_tracks',
  'Drag-reorder a track up or down to change video layer z-order or audio grouping.',
  {
    fromIndex: z.number().int().min(0),
    toIndex: z.number().int().min(0),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('reorder_tracks', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'analyze_audio',
  'Analyze a clip’s audio to return BPM, beat timestamps, downbeats, silence ranges, a loudness envelope curve, and optional mashup song-boundary transitions.',
  {
    clipId: z.string().optional().describe('Target audio or video clip ID'),
    sensitivity: z.number().min(0.2).max(1).default(0.55),
    thresholdDb: z.number().min(-60).max(-10).default(-35),
    minSilenceMs: z.number().min(150).max(5000).default(500),
    detectBoundaries: z.boolean().optional().describe('Set true to scan long mashup mixes for song transition energy dips/gaps'),
    minBoundaryGapSec: z.number().min(4).max(180).optional().describe('Minimum seconds between detected song boundaries (default 15)'),
    boundaryDipDb: z.number().min(5).max(35).optional().describe('Minimum dB drop below local average to flag a song boundary (default 11)'),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('analyze_audio', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'preview_audio_segment',
  'Extract a short MP3 audition window (1..30s) at an exact source timestamp from a clip, asset, or file path and return its RMS loudness stats (meanDb, peakDb, silencePct, 16-bucket energyProfile) plus output file path to verify mashup cues before cutting.',
  {
    clipId: z.string().min(1).optional().describe('Timeline clip ID to audition (defaults startMs to clip.sourceStartMs)'),
    assetId: z.string().min(1).optional().describe('Media pool asset ID to audition'),
    filePath: z.string().min(1).optional().describe('Absolute path to an audio or video file'),
    startMs: z.number().min(0).optional().describe('Source start offset in ms'),
    durationMs: z.number().min(1000).max(30000).optional().describe('Audition clip duration in ms (1000..30000, default 8000)'),
    savePath: z.string().min(1).optional().describe('Optional explicit MP3 output path (defaults to OS temp dir)'),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('preview_audio_segment', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'add_photo_snap',
  '1-click Wedding Photo Freeze Snap: applies a crisp dip_white flash transition, Ken Burns zoom motion, optional white photo border, and places a synchronized Camera Shutter Flash SFX on an SFX audio track in a single atomic Undo step.',
  {
    clipId: z.string().min(1).describe('Target video or image clip ID'),
    flashMs: z.number().min(120).max(800).optional().describe('White flash transition duration in ms (default 220)'),
    kenBurnsIntensity: z.number().min(0.15).max(1).optional().describe('Ken Burns zoom-in intensity (default 0.34)'),
    addShutterSfx: z.boolean().optional().describe('Place synchronized Camera Shutter Flash SFX at cut seam (default true)'),
    borderPx: z.number().min(0).max(24).optional().describe('Optional white hairline photo border width in px (default 0)'),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('add_photo_snap', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'set_grid_layout',
  'Arrange selected or specified video clips into a gapless 2-Up Split, 3-Up 9:16 Triptych, 4-Up Quad, or PiP layout.',
  {
    preset: z.enum(['2_side', '2_stack', '3_triptych', '3_grid', '4_grid', 'pip_br', 'pip_tr']).default('3_triptych'),
    clipIds: z.array(z.string()).optional().describe('Optional clip IDs to include in the grid'),
    faceAwareBias: z.boolean().default(true).describe('Shift vertical crop upward toward faces/eyes'),
    borderWidth: z.number().min(0).max(24).optional().describe('Divider/border stroke width in px'),
    borderColor: z.string().optional().describe('Divider/border hex color'),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('set_grid_layout', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

const batchMode = z.enum(['overwrite', 'ripple', 'shift']).describe('Overwrite keeps positions and reports overlaps. Shift pushes collisions forward. Ripple also carries the displacement through later clips.');
const batchOperations = z
  .array(
    z.object({
      clipId: z.string().min(1),
      assetId: z.string().min(1).optional(),
      trackId: z.string().optional(),
      name: z.string().optional(),
      startMs: z.number().min(0).optional(),
      sourceInMs: z.number().min(0).optional(),
      sourceOutMs: z.number().min(50).optional(),
      durationMs: z.number().min(50).optional(),
      speed: z.number().min(0.25).max(8).optional(),
      pitchLock: z.boolean().optional(),
      speedCurve: speedCurveSchema.optional(),
      speedCurvePoints: speedCurvePointsSchema.optional(),
      smoothSlowMo: z.boolean().optional(),
      volume: z.number().min(0).max(2).optional(),
      muted: z.boolean().optional(),
      disabled: z.boolean().optional(),
      reviewFlag: reviewFlagSchema.nullable().optional(),
      reviewNote: z.string().nullable().optional(),
      voiceEnhance: z.boolean().optional(),
      fadeInMs: z.number().min(0).optional(),
      fadeOutMs: z.number().min(0).optional(),
      transform: transformSchema.optional(),
      audioFx: audioFxSchema.optional(),
      animation: animationSchema.optional(),
    })
  )
  .min(1);

server.tool(
  'preview_timeline_edits',
  'Review a batch without editing the timeline. Returns affected clips, locked skips, timing and overlap warnings. Only the latest preview is valid. To accept, call batch_edit_timeline with previewId alone.',
  { collisionMode: batchMode.optional(), operations: batchOperations },
  async (args) => {
    try {
      return jsonText(await callBridge('preview_timeline_edits', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'batch_edit_timeline',
  'Apply a reviewed previewId alone, or pass operations for a direct batch. Direct batches reject locked tracks. All changes undo together.',
  {
    previewId: z.string().min(1).optional(),
    operations: batchOperations.optional(),
    collisionMode: batchMode.optional(),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('batch_edit_timeline', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'ripple_delete_range',
  'Premiere-style Sync-Lock Multi-Track Ripple Delete in a single atomic Undo step: deletes clips inside [startMs, endMs], shifts later clips & markers left by -(endMs - startMs) across all synced tracks, trims spanning music/adjustment/overlay layers cleanly without breaking crossfades, and splices spanning video/dialogue clips.',
  {
    startMs: z.number().min(0).describe('Range start time in ms'),
    endMs: z.number().min(10).describe('Range end time in ms (must be > startMs)'),
    trimSpanningTracks: z
      .array(z.string().min(1))
      .optional()
      .describe('Optional track IDs, roles ("music", "overlay"), or clip kinds ("adjustment", "image") whose spanning clips should trim by -cutMs instead of splicing. Defaults to music tracks + adjustment/image/backdrop/text layers.'),
    excludeTrackIds: z
      .array(z.string().min(1))
      .optional()
      .describe('Optional track IDs to leave completely untouched (excluded from sync-lock ripple)'),
    autoTrimActMusic: z
      .boolean()
      .optional()
      .describe('Automatically trim spanning Music tracks by -cutMs instead of splicing so downstream acts stay music-locked'),
    preserveDownstreamMarkers: z
      .boolean()
      .optional()
      .describe('Keep downstream chapter markers pinned at their existing timestamps instead of shifting left'),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('ripple_delete_range', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'audit_timeline_health',
  'One-call Mastering QC & Hardware GPU Readiness audit of the active timeline: detects double-stacked LUTs/looks/FX, contrast-stacking under Master LUTs, hot-glow bloom warnings, invalid or overlong transitions, legacy split-screen double-scaling, choppy slow-mo missing smoothSlowMo, unmuted camera audio clashing with music, V1 gaps/overlaps, unresolved review flags, and any Native Direct3D 11 Hardware GPU render blockers.',
  {
    minEffectiveFps: z
      .number()
      .min(10)
      .max(60)
      .optional()
      .describe('Minimum effective frame rate (sourceFps * speed) below which slow-mo without smoothSlowMo is flagged (defaults to min(projectFps, 24))'),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('audit_timeline_health', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'analyze_clip_exposure',
  'Measures real-time graded luma histogram metrics (meanLuma, p5, p50, p95, spread, pctClippedHigh >95%, pctCrushedLow <4%) directly from the live Cinema Monitor canvas for any clip or timestamp, plus a LUT-safe recommended Auto-Balance color patch.',
  {
    clipId: z.string().min(1).optional().describe('Optional clip ID to inspect at its midpoint'),
    timeMs: z.number().min(0).optional().describe('Optional exact timeline timestamp in ms (overrides clip midpoint)'),
  },
  async (args) => {
    try {
      return jsonText(await callBridge('analyze_clip_exposure', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'generate_smart_mask',
  'Run ShutDaCut local ONNX DirectML AI Smart Mask (SAM 2.1 Tiny Click-to-Track or BEN2 1-Click Auto Subject Cutout) on a clip and attach the resulting Luma Track Matte MP4 directly onto the clip for 100% Native D3D11 GPU compositing.',
  {
    clipId: z.string().min(1).describe('Target video clip ID'),
    engine: z.enum(['sam2_tiny', 'ben3', 'sam3_text']).default('sam2_tiny'),
    points: z
      .array(z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), label: z.union([z.literal(1), z.literal(0)]) }))
      .optional()
      .describe('Normalized (0..1) include (1) / exclude (0) points for sam2_tiny'),
    prompt: z.string().optional().describe('Text prompt for sam3_text mode (e.g. "cream suit:1")'),
    trackFps: z.number().min(6).max(30).default(12),
    workSize: z.number().min(320).max(1024).default(512),
    feather: z.number().min(0).max(0.4).default(0.04),
    choke: z.number().min(-1).max(1).default(0),
    invert: z.boolean().default(false),
    ...summaryResponseParams,
  },
  async (args) => {
    try {
      return jsonText(await callBridge('generate_smart_mask', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'undo',
  'Undo the most recent timeline edit in ShutDaCut.',
  { ...summaryResponseParams },
  async (args) => {
    try {
      return jsonText(await callBridge('undo', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'redo',
  'Redo the last undone timeline edit in ShutDaCut.',
  { ...summaryResponseParams },
  async (args) => {
    try {
      return jsonText(await callBridge('redo', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  mcpConnected = true;
  try {
    observeBridgeVersion(loadBridgeInfo().version);
  } catch {
    // ShutDaCut may not be running yet
  }
  const bridgePoll = setInterval(() => {
    try {
      observeBridgeVersion(loadBridgeInfo().version);
    } catch {
      // Ignore while ShutDaCut is closed or restarting
    }
  }, 15_000);
  bridgePoll.unref();
}

main().catch((err) => {
  process.stderr.write(`ShutDaCut MCP fatal error: ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
