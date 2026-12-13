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
        timeout: method === 'export_video' || method === 'transcribe_and_caption' ? 600_000 : 60_000,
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
  'Inspect the live timeline: project metadata, playhead position, tracks (V/T/A), imported media assets, all clips (timing, text, color, FX, transitions, transforms), and beat/chapter markers.',
  {},
  async () => {
    try {
      return jsonText(await callBridge('get_timeline_state'));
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

// 3. Media & Timeline Assembly
server.tool(
  'import_media',
  'Import one or more local video, audio, or image files into ShutDaCut via FFprobe and optionally place them directly onto the timeline.',
  {
    filePaths: z.array(z.string().min(1)).min(1).describe('Absolute local file paths to import'),
    addToTimeline: z.boolean().default(true).describe('Also place imported clips onto the timeline immediately'),
    trackId: z.string().optional().describe('Optional target track ID (e.g. "track-v1", "track-v2", "track-a2")'),
    startMs: z.number().min(0).optional().describe('Optional starting timestamp in milliseconds'),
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
  'Place an already-imported Media Pool asset onto a specific track and timestamp.',
  {
    assetId: z.string().min(1).describe('Asset ID from get_timeline_state or import_media'),
    trackId: z.string().optional().describe('Target track ID (e.g. "track-v1", "track-a2")'),
    startMs: z.number().min(0).optional().describe('Start time on timeline in milliseconds'),
    sourceInMs: z.number().min(0).optional().describe('Direct source trim in-point (ms)'),
    sourceOutMs: z.number().min(50).optional().describe('Direct source trim out-point (ms)'),
    durationMs: z.number().min(50).optional().describe('Optional explicit timeline duration (ms)'),
    speed: z.number().min(0.25).max(8).optional().describe('Optional playback speed multiplier'),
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
  'edit_clip',
  'Modify a clip’s position, track, trim duration, speed, volume, fades, text/subtitle, disabled flag, or on-screen transform (x, y, scale, rotation, opacity, fit, blendMode). Full Undo supported.',
  {
    clipId: z.string().min(1).describe('Clip ID from get_timeline_state'),
    startMs: z.number().min(0).optional().describe('Move clip to this timeline start time (ms)'),
    trackId: z.string().optional().describe('Move clip to this track ID'),
    trimLeftStartMs: z.number().min(0).optional().describe('Trim left edge to this timeline timestamp (ms)'),
    sourceInMs: z.number().min(0).optional().describe('Direct source trim in-point (ms)'),
    sourceOutMs: z.number().min(50).optional().describe('Direct source trim out-point (ms)'),
    durationMs: z.number().min(50).optional().describe('Set new clip duration by trimming right edge (ms)'),
    speed: z.number().min(0.25).max(8).optional().describe('Playback speed multiplier (e.g. 1.25, 0.5)'),
    pitchLock: z.boolean().optional().describe('Keep audio pitch locked when speed != 1 (default true)'),
    volume: z.number().min(0).max(2).optional().describe('Audio gain multiplier (0..2, 1 = 100%)'),
    fadeInMs: z.number().min(0).optional().describe('Fade-in duration (ms)'),
    fadeOutMs: z.number().min(0).optional().describe('Fade-out duration (ms)'),
    disabled: z.boolean().optional().describe('Mute/hide clip without deleting'),
    text: z.string().optional().describe('Updated primary text (for text/title clips)'),
    subtitle: z.string().optional().describe('Updated subtitle line (for motion title clips)'),
    wrapHeadline: z.boolean().optional().describe('Enable or disable headline wrapping on supported motion titles'),
    accentHeadline: z.boolean().optional().describe('Render *selected words* in the accent color on titles with supportsWordAccent. See list_title_templates.'),
    transform: z
      .object({
        x: z.number().min(-1).max(1).optional(),
        y: z.number().min(-1).max(1).optional(),
        scale: z.number().min(0.1).max(4).optional(),
        rotation: z.number().min(-360).max(360).optional(),
        opacity: z.number().min(0).max(1).optional(),
        fit: z.enum(['cover', 'contain']).optional(),
        blendMode: z.enum(['normal', 'screen', 'add', 'multiply', 'overlay', 'lighten']).optional(),
      })
      .optional()
      .describe('Optional visual transform overrides'),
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
  'Transcribe the selected segment with installed local Whisper by default. Explicit groq mode sends audio to Groq.',
  {
    provider: z.enum(['local', 'groq']).default('local'),
    clipId: z.string().optional().describe('Target video/audio clip ID'),
    preset: z.enum(['hormozi', 'karaoke', 'minimal', 'neon', 'cinema']).default('karaoke'),
    mode: z.enum(['speech', 'lyrics']).default('speech'),
    model: z.enum(['whisper-large-v3-turbo', 'whisper-large-v3']).default('whisper-large-v3-turbo'),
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
  'add_title',
  'Add a styled caption or any of the 100 native animated motion titles onto the timeline.',
  {
    text: z.string().optional().describe('Headline text. Bold Kinetic and Big Stat support *selected words* in the accent color.'),
    subtitle: z.string().optional().describe('Optional secondary subtitle (for motion templates)'),
    templateId: z.string().optional().describe('Optional native motion title templateId from list_title_templates'),
    preset: z.enum(['hormozi', 'karaoke', 'minimal', 'neon', 'cinema']).default('hormozi'),
    startMs: z.number().min(0).optional().describe('Start timestamp on timeline (ms; defaults to playhead)'),
    durationMs: z.number().min(300).optional().describe('Duration on timeline (ms)'),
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
  'Apply color grading (look presets, exposure/contrast/saturation/temperature/vignette/wash) and/or built-in Video FX shaders (Dream Glow, Optical Light Leak, 35mm Film Grain, Vintage 8mm, Tilt-Shift Bokeh, RGB Split, VHS Retro, Pixel Mosaic, Cinema Bars, Impact Shake, Whip Blur, Blurred BG) to a clip — or create a global Adjustment Layer spanning the whole edit.',
  {
    clipId: z.string().optional().describe('Target clip ID (ignored if createAdjustmentLayer is true)'),
    createAdjustmentLayer: z.boolean().default(false).describe('Create a new global Adjustment Layer above the timeline'),
    startMs: z.number().min(0).optional().describe('Adjustment Layer start time (ms)'),
    durationMs: z.number().min(500).optional().describe('Adjustment Layer duration (ms)'),
    color: z
      .object({
        look: z.enum(['none', 'cinema', 'vivid', 'moody', 'warm', 'teal_orange', 'film_fade', 'bw']).optional(),
        intensity: z.number().min(0).max(1).optional(),
        brightness: z.number().min(-0.5).max(0.5).optional(),
        contrast: z.number().min(-0.5).max(0.5).optional(),
        saturation: z.number().min(-1).max(1).optional(),
        temperature: z.number().min(-1).max(1).optional(),
        vignette: z.number().min(0).max(1).optional(),
        gradientOverlay: z.enum(['none', 'sunset', 'teal_cinema', 'noir_bottom', 'amber_glow']).optional(),
        gradientOpacity: z.number().min(0).max(1).optional(),
      })
      .optional(),
    videoFx: z
      .object({
        filmGrain: z.number().min(0).max(1).optional(),
        dreamGlow: z.number().min(0).max(1).optional(),
        rgbSplit: z.number().min(0).max(1).optional(),
        vhsRetro: z.number().min(0).max(1).optional(),
        cinemaBars: z.number().min(0).max(1).optional(),
        mosaic: z.number().min(0).max(1).optional(),
        tiltShift: z.number().min(0).max(1).optional(),
        oldFilm: z.number().min(0).max(1).optional(),
        lightLeak: z.number().min(0).max(1).optional(),
        impactShake: z.number().min(0).max(1).optional(),
        whipBlur: z.number().min(0).max(1).optional(),
        blurBg: z.boolean().optional(),
        denoise: z.boolean().optional(),
        deflicker: z.boolean().optional(),
      })
      .optional(),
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
  'apply_transition',
  'Add a true A→B cut-seam transition (Cross Dissolve, Film Dissolve, Dip to Black, Wipe, Slide, Zoom, Iris) to the start of a clip.',
  {
    clipId: z.string().min(1).describe('Clip ID receiving the incoming transition'),
    type: z
      .enum([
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
      ])
      .default('dissolve'),
    durationMs: z.number().min(100).max(2500).default(500),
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
  'smart_reframe',
  'Auto-reframe the entire timeline to a new aspect ratio (e.g. 16:9 → 9:16 Reels/Shorts) with optional blurred video background.',
  {
    aspectRatio: z.enum(['9:16', '16:9', '1:1', '4:5']).default('9:16'),
    blurredBg: z.boolean().default(true).describe('Keep full landscape frame with blurred background fill (true) or crop-fill (false)'),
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
  'remove_track',
  'Remove an extra track (and its clips) from the timeline with full Undo support.',
  {
    trackId: z.string().min(1).describe('Track ID from get_timeline_state'),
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
  'Analyze a clip’s audio to return BPM, beat timestamps, downbeats, silence ranges, and a loudness envelope curve.',
  {
    clipId: z.string().optional().describe('Target audio or video clip ID'),
    sensitivity: z.number().min(0.2).max(1).default(0.55),
    thresholdDb: z.number().min(-60).max(-10).default(-35),
    minSilenceMs: z.number().min(150).max(5000).default(500),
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
  'set_grid_layout',
  'Arrange selected or specified video clips into a gapless 2-Up Split, 3-Up 9:16 Triptych, 4-Up Quad, or PiP layout.',
  {
    preset: z.enum(['2_side', '2_stack', '3_triptych', '3_grid', '4_grid', 'pip_br', 'pip_tr']).default('3_triptych'),
    clipIds: z.array(z.string()).optional().describe('Optional clip IDs to include in the grid'),
    faceAwareBias: z.boolean().default(true).describe('Shift vertical crop upward toward faces/eyes'),
    borderWidth: z.number().min(0).max(24).optional().describe('Divider/border stroke width in px'),
    borderColor: z.string().optional().describe('Divider/border hex color'),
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
          trackId: z.string().optional(),
          startMs: z.number().min(0).optional(),
          sourceInMs: z.number().min(0).optional(),
          sourceOutMs: z.number().min(50).optional(),
          durationMs: z.number().min(50).optional(),
          speed: z.number().min(0.25).max(8).optional(),
          pitchLock: z.boolean().optional(),
          volume: z.number().min(0).max(2).optional(),
          disabled: z.boolean().optional(),
          fadeInMs: z.number().min(0).optional(),
          fadeOutMs: z.number().min(0).optional(),
          transform: z
            .object({
              x: z.number().optional(),
              y: z.number().optional(),
              scale: z.number().optional(),
              rotation: z.number().optional(),
              opacity: z.number().optional(),
            })
            .optional(),
        })
      )
      .min(1);

server.tool(
  'preview_timeline_edits',
  'Review a batch without editing the timeline. Returns affected clips, locked skips, timing and overlap warnings. Only the latest preview is valid. To accept, call batch_edit_timeline with previewId alone.',
  { collisionMode: batchMode.optional(), operations: batchOperations },
  async args => {
    try { return jsonText(await callBridge('preview_timeline_edits', args)); }
    catch (err) { return errorResult(err); }
  }
);

server.tool(
  'batch_edit_timeline',
  'Apply a reviewed previewId alone, or pass operations for a direct batch. Direct batches reject locked tracks. All changes undo together.',
  { previewId: z.string().min(1).optional(), operations: batchOperations.optional(), collisionMode: batchMode.optional() },
  async (args) => {
    try {
      return jsonText(await callBridge('batch_edit_timeline', args));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'undo',
  'Undo the most recent timeline edit in ShutDaCut.',
  {},
  async () => {
    try {
      return jsonText(await callBridge('undo'));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  'redo',
  'Redo the last undone timeline edit in ShutDaCut.',
  {},
  async () => {
    try {
      return jsonText(await callBridge('redo'));
    } catch (err) {
      return errorResult(err);
    }
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`ShutDaCut MCP fatal error: ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
