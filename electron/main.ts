import { app, BrowserWindow, dialog, ipcMain, protocol, shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import type {
  AiUpscaleRequest,
  AudioBoundaryDetectRequest,
  AudioSegmentPreviewRequest,
  AudioSyncRequest,
  BeatDetectRequest,
  ExportConfig,
  ExportProgressEvent,
  ExtractMediaFramesRequest,
  GroqTranscribeRequest,
  GroqTranslateRequest,
  ImpactSfxId,
  ProjectPayload, ProjectRef,
  SaveCustomLutRequest,
  StabilizeVideoRequest,
  StemSplitRequest, DialogueSample,
} from '../shared/types';
import { exportInfo, folders, listProjectFiles } from './projectFiles';
import { importRenderLog, linkVideos, rememberProject, safeName as cleanName, trackFile, unlinkVideo } from './projectCatalog';
import { syncAudioClipsOffset } from './audioSync';
import { detectAudioBeats, detectAudioSongBoundaries, extractAudioSegmentPreview } from './beatDetect';
import { generateImpactSfxAsset } from './impactSfx';
import { dialogueSample } from './dialogue';
import { splitAudioStems } from './stemSplitter';
import { stabilizeVideoClip } from './videoStabilize';
import { registerRenderIpc } from './renderIpc';
import { cancelActiveExport, probeRealExportSize } from './exporter';
import {
  closeRenderMonitorWindow,
  openRenderMonitorWindow,
  queryGpuTelemetry,
  recordRenderMonitorProgress,
  setRenderMonitorAlwaysOnTop,
} from './renderMonitorWindow';
import {
  beginTitleOverlayEncode,
  cleanupTitleOverlays,
  endTitleOverlayEncode,
  writeTitleOverlayFrame,
} from './titleOverlayEncoder';
import {
  listAvailableFonts,
  loadEffectsPackFolder,
  readCubeLutFile,
  saveEffectsPackFolder,
  scanLocalEffectsFolder,
} from './effectsPack';
import {
  clearProjectAutosave,
  saveProjectAtomic,
  archiveProjectFile,
  deleteProjectFile,
  duplicateProjectFile,
  getWorkspaceInfo,
  listWorkspaceProjects,
  readProjectAutosave,
  recordRecentProject,
  resetWorkspaceFolder,
  setCustomWorkspaceFolder,
  writeProjectAutosave,
} from './workspace';
import {
  loadSavedGroqKey,
  saveGroqKey,
  transcribeWithGroq,
  translateCaptionsWithGroq,
} from './groqWhisper';
import {
  cancelActiveUpscale,
  cancelNgxDownload,
  downloadNgxEngine,
  getUpscaleCapabilities,
  importNgxEngineFromZip,
  linkNgxEngineFolder,
  runAiUpscale,
} from './upscaler';
import {
  cancelSmartMask,
  downloadSmartMaskModel,
  getSmartMaskCapabilities,
  previewSmartMaskFrame,
  trackSmartMaskClip,
} from './smartMask';
import { initMcpBridge, stopMcpBridge } from './mcpBridge';
import {
  createPreviewProxy,
  prepareTimelinePreviewProxy,
  detectCapabilities,
  detectSilenceWithFfmpeg,
  extractFreezeFrame,
  extractMediaFrames,
  generateSampleMediaFiles,
  probeMediaFile,
} from './mediaProbe';

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'sdc-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
      bypassCSP: true,
    },
  },
]);

if (process.platform === 'win32') {
  app.commandLine.appendSwitch('log-level', '3');
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
  app.setAppUserModelId('com.shutdacut.studio');
}

let mainWindow: BrowserWindow | null = null;

function mimeForExt(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.mov': 'video/quicktime',
    '.webm': 'video/webm',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.m4a': 'audio/mp4',
    '.aac': 'audio/aac',
    '.ogg': 'audio/ogg',
    '.opus': 'audio/opus',
    '.flac': 'audio/flac',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
  };
  return map[ext] || 'application/octet-stream';
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, Content-Type',
  'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
};

function registerMediaProtocol(): void {
  protocol.handle('sdc-media', async (request) => {
    try {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      const url = new URL(request.url);
      // Support both query (?path=...) and legacy pathname formats
      const queryPath = url.searchParams.get('path');
      const rawPath = queryPath || decodeURIComponent(url.pathname.replace(/^\/+/, ''));
      if (!rawPath) {
        return new Response('Missing path', { status: 400, headers: CORS_HEADERS });
      }
      const filePath = path.resolve(rawPath);
      if (!fs.existsSync(filePath)) {
        return new Response('Not found', { status: 404, headers: CORS_HEADERS });
      }

      const stat = fs.statSync(filePath);
      const total = stat.size;
      const contentType = mimeForExt(filePath);
      const rangeHeader = request.headers.get('range');

      if (rangeHeader) {
        const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
        if (match) {
          let start = match[1] ? parseInt(match[1], 10) : 0;
          let end = match[2] ? Math.min(total - 1, parseInt(match[2], 10)) : total - 1;
          if (!match[1] && match[2]) {
            // Suffix range: bytes=-500
            const suffix = parseInt(match[2], 10);
            start = Math.max(0, total - suffix);
            end = total - 1;
          }
          if (Number.isNaN(start) || Number.isNaN(end) || start >= total || start > end) {
            return new Response(null, {
              status: 416,
              headers: {
                ...CORS_HEADERS,
                'Content-Range': `bytes */${total}`,
              },
            });
          }
          const chunkSize = end - start + 1;
          if (request.method === 'HEAD') {
            return new Response(null, {
              status: 206,
              headers: {
                ...CORS_HEADERS,
                'Content-Type': contentType,
                'Content-Length': String(chunkSize),
                'Content-Range': `bytes ${start}-${end}/${total}`,
                'Accept-Ranges': 'bytes',
              },
            });
          }
          const nodeStream = fs.createReadStream(filePath, { start, end });
          const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
          return new Response(webStream, {
            status: 206,
            headers: {
              ...CORS_HEADERS,
              'Content-Type': contentType,
              'Content-Length': String(chunkSize),
              'Content-Range': `bytes ${start}-${end}/${total}`,
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'no-store',
            },
          });
        }
      }

      if (request.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': contentType,
            'Content-Length': String(total),
            'Accept-Ranges': 'bytes',
          },
        });
      }

      const nodeStream = fs.createReadStream(filePath);
      const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
      return new Response(webStream, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          'Content-Type': contentType,
          'Content-Length': String(total),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        },
      });
    } catch (err) {
      return new Response(`Media error: ${String(err)}`, { status: 500, headers: CORS_HEADERS });
    }
  });
}

function createWindow(): void {
  const iconCandidates = [
    path.join(process.resourcesPath, 'app.asar.unpacked', 'dist', 'icons', 'shutdacut.ico'),
    path.join(__dirname, '../public/icons/shutdacut.ico'),
    path.join(__dirname, '../dist/icons/shutdacut.ico'),
  ];
  const windowIcon = iconCandidates.find((p) => fs.existsSync(p));

  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1120,
    minHeight: 700,
    show: true,
    frame: false,
    backgroundColor: '#040407',
    title: 'ShutDaCut',
    ...(windowIcon ? { icon: windowIcon } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });

  mainWindow.maximize();
  mainWindow.once('ready-to-show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!mainWindow.isMaximized()) mainWindow.maximize();
    mainWindow.show();
    mainWindow.focus();
  });

  const isDev = process.argv.includes('--dev') || Boolean(process.env.VITE_DEV_SERVER_URL);
  const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5178';
  if (isDev && !app.isPackaged) {
    mainWindow.loadURL(devUrl).catch(() => {
      mainWindow?.loadFile(path.join(__dirname, '../dist/index.html'));
    });
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('render-process-gone', (_ev, details) => {
    console.error('[ShutDaCut] Renderer process gone:', details.reason, details.exitCode);
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (details.reason === 'crashed' || details.reason === 'oom') {
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.reload();
        }
      }, 450);
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpc(): void {
  importRenderLog(app.getPath('userData'));
  ipcMain.handle('sdc:project-files', (_ev, ref:ProjectRef, sources?:string[]) => listProjectFiles(ref,sources));
  ipcMain.handle('sdc:export-info', (_ev, file:string) => exportInfo(file));
  ipcMain.handle('sdc:project-export-dir', (_ev, ref:ProjectRef, preview:boolean) => folders(ref,preview).exports);
  ipcMain.handle('sdc:link-exports', async (_ev, ref:ProjectRef) => {
    if (!mainWindow) return 0;
    const selected = await dialog.showOpenDialog(mainWindow, {
      title:'Link existing videos without moving them', defaultPath:getWorkspaceInfo().exportsDir,
      properties:['openFile','multiSelections'], filters:[{name:'Videos',extensions:['mp4','m4v','webm','mov','mkv']}]
    });
    return selected.canceled ? 0 : linkVideos(ref,selected.filePaths);
  });
  ipcMain.handle('sdc:unlink-export', (_ev, ref:ProjectRef,file:string)=>unlinkVideo(ref,file));
  const generatedDir = (ref?:ProjectRef) => ref ? folders(ref).generated : undefined;
  const generated = (ref:ProjectRef|undefined,file?:string) => trackFile(ref,file,'generated');

  ipcMain.handle('sdc:capabilities', () => detectCapabilities());
  ipcMain.handle('sdc:sync-audio-clips', (_ev, req: AudioSyncRequest) => syncAudioClipsOffset(req));
  ipcMain.handle('sdc:detect-beats', (_ev, req: BeatDetectRequest) => detectAudioBeats(req));
  ipcMain.handle('sdc:detect-audio-boundaries', (_ev, req: AudioBoundaryDetectRequest) =>
    detectAudioSongBoundaries(req)
  );
  ipcMain.handle('sdc:preview-audio-segment', (_ev, req: AudioSegmentPreviewRequest) =>
    extractAudioSegmentPreview(req)
  );
  ipcMain.handle('sdc:dialogue-sample', (_ev,req:DialogueSample)=>dialogueSample(req));
  ipcMain.handle('sdc:split-audio-stems', async (_ev, req: StemSplitRequest,ref?:ProjectRef) => {
    const result = await splitAudioStems(req,generatedDir(ref));
    generated(ref,result.vocalsAsset?.filePath);
    generated(ref,result.instrumentalAsset?.filePath);
    return result;
  });
  ipcMain.handle('sdc:generate-impact-sfx', async (_ev, sfxId: ImpactSfxId,ref?:ProjectRef) => {
    const result = await generateImpactSfxAsset(sfxId,generatedDir(ref));
    generated(ref,result.asset?.filePath);
    return result;
  });
  ipcMain.handle(
    'sdc:render-frame-fallback',
    async (_ev, req: { filePath: string; timeSec: number; width: number; height: number }) => {
      if (!req?.filePath || !fs.existsSync(req.filePath)) {
        return { ok: false, error: 'Source file not found' };
      }
      const { resolveFfmpegPath } = await import('./mediaProbe');
      const ffmpeg = resolveFfmpegPath();
      const w = Math.max(160, Math.round((req.width || 1080) / 2) * 2);
      const h = Math.max(160, Math.round((req.height || 1920) / 2) * 2);
      const tSec = Math.max(0, Number(req.timeSec || 0));
      return new Promise((resolve) => {
        const chunks: Buffer[] = [];
        const proc = spawn(
          ffmpeg,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-ss',
            tSec.toFixed(3),
            '-i',
            req.filePath,
            '-frames:v',
            '1',
            '-vf',
            `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`,
            '-f',
            'image2pipe',
            '-vcodec',
            'png',
            'pipe:1',
          ],
          { windowsHide: true }
        );
        const timer = setTimeout(() => {
          try {
            proc.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve({ ok: false, error: 'FFmpeg frame fallback timed out' });
        }, 6000);
        proc.stdout.on('data', (d: Buffer) => chunks.push(d));
        proc.on('error', (err) => {
          clearTimeout(timer);
          resolve({ ok: false, error: err.message });
        });
        proc.on('close', (code) => {
          clearTimeout(timer);
          const buf = Buffer.concat(chunks);
          if (code === 0 && buf.length > 100) {
            resolve({
              ok: true,
              dataUrl: `data:image/png;base64,${buf.toString('base64')}`,
              width: w,
              height: h,
            });
          } else {
            resolve({ ok: false, error: 'FFmpeg fallback produced empty frame' });
          }
        });
      });
    }
  );
  ipcMain.handle('sdc:stabilize-video', async (_ev, req: StabilizeVideoRequest,ref?:ProjectRef) => {
    const result = await stabilizeVideoClip(req,generatedDir(ref));
    generated(ref,result.asset?.filePath);
    return result;
  });

  ipcMain.handle('sdc:pick-media', async () => {
    if (!mainWindow) return [];
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Import Media into ShutDaCut',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: 'All Media (Video, Audio, Image)',
          extensions: ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v', 'mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus', 'png', 'jpg', 'jpeg', 'webp', 'gif'],
        },
        { name: 'Videos', extensions: ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v', 'gif'] },
        { name: 'Audio', extensions: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus'] },
        { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] },
      ],
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle(
    'sdc:probe-media',
    (_ev, filePath: string, options?: { lightweight?: boolean; autoProxy4k?: boolean }) =>
      probeMediaFile(filePath, options)
  );

  ipcMain.handle(
    'sdc:create-proxy',
    (_ev, filePath: string, options?: { isHdr?: boolean; colorTransfer?: string }) =>
      createPreviewProxy(filePath, options)
  );

  ipcMain.handle('sdc:prepare-timeline-proxy', (_ev, filePath: string, sourceStartMs: number) =>
    prepareTimelinePreviewProxy(filePath, sourceStartMs)
  );

  ipcMain.handle('sdc:check-missing-media', (_ev, filePaths: string[]) => {
    const missing: string[] = [];
    for (const p of filePaths || []) {
      if (!p) continue;
      try {
        if (!fs.statSync(p, { throwIfNoEntry: false })?.isFile()) missing.push(p);
      } catch {
        missing.push(p);
      }
    }
    return missing;
  });

  ipcMain.handle('sdc:pick-relink-file', async (_ev, missingFilePath: string) => {
    if (!mainWindow) return null;
    const base = path.basename(missingFilePath || 'media');
    const ext = path.extname(base).replace('.', '').toLowerCase();
    const res = await dialog.showOpenDialog(mainWindow, {
      title: `Locate Missing File: ${base}`,
      properties: ['openFile'],
      filters: [
        ...(ext ? [{ name: `${ext.toUpperCase()} File`, extensions: [ext] }] : []),
        {
          name: 'All Media',
          extensions: ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v', 'mp3', 'wav', 'm4a', 'aac', 'ogg', 'png', 'jpg', 'jpeg', 'webp'],
        },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });

  ipcMain.handle('sdc:scan-folder-relink', async (_ev, missingFilePaths: string[]) => {
    if (!mainWindow || !Array.isArray(missingFilePaths) || missingFilePaths.length === 0) return {};
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Folder to Auto-Relink Missing Media',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return {};
    const rootDir = res.filePaths[0];
    const wantedByLowerName = new Map<string, string[]>();
    for (const mp of missingFilePaths) {
      const key = path.basename(mp).toLowerCase();
      const arr = wantedByLowerName.get(key) || [];
      arr.push(mp);
      wantedByLowerName.set(key, arr);
    }
    const found: Record<string, string> = {};
    const walk = (dir: string, depth: number) => {
      if (depth > 4 || wantedByLowerName.size === 0) return;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
          walk(full, depth + 1);
        } else if (entry.isFile()) {
          const key = entry.name.toLowerCase();
          const matchedMissing = wantedByLowerName.get(key);
          if (matchedMissing) {
            for (const origPath of matchedMissing) {
              found[origPath] = full;
            }
            wantedByLowerName.delete(key);
          }
        }
      }
    };
    walk(rootDir, 0);
    return found;
  });

  ipcMain.handle(
    'sdc:detect-silence',
    (_ev, filePath: string, options: { thresholdDb: number; minSilenceMs: number; paddingMs?: number }) =>
      detectSilenceWithFfmpeg(filePath, options)
  );

  ipcMain.handle('sdc:transcribe-groq', (_ev, req: GroqTranscribeRequest) => transcribeWithGroq(req));
  ipcMain.handle('sdc:translate-groq', (_ev, req: GroqTranslateRequest) => translateCaptionsWithGroq(req));
  ipcMain.handle('sdc:get-groq-key', () => loadSavedGroqKey());
  ipcMain.handle('sdc:save-groq-key', (_ev, key: string) => saveGroqKey(key));
  ipcMain.handle('sdc:export-srt', async (_ev, srtContent: string, defaultName: string, ref?:ProjectRef) => {
    if (!mainWindow) return null;
    const ws = getWorkspaceInfo();
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Export Subtitles (.SRT)',
      defaultPath: path.join(ref ? folders(ref).subtitles : ws.exportsDir, cleanName(defaultName || 'subtitles')+'.srt'),
      filters: [{ name: 'SubRip Subtitles', extensions: ['srt'] }],
    });
    if (res.canceled || !res.filePath) return null;
    fs.writeFileSync(res.filePath, srtContent, 'utf8');
    trackFile(ref,res.filePath,'subtitles');
    return res.filePath;
  });

  ipcMain.handle('sdc:import-subtitles', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Import Subtitles or Synced Lyrics (.SRT / .LRC)',
      properties: ['openFile'],
      filters: [
        { name: 'Subtitles & Lyrics', extensions: ['srt', 'lrc', 'txt'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const filePath = res.filePaths[0];
    const content = fs.readFileSync(filePath, 'utf8');
    return { name: path.basename(filePath), content };
  });

  ipcMain.handle('sdc:save-snapshot-png', async (_ev, dataUrl: string, defaultName: string, ref?:ProjectRef) => {
    if (!mainWindow) return null;
    const ws = getWorkspaceInfo();
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Save Monitor Frame Snapshot (PNG)',
      defaultPath: path.join(generatedDir(ref) ?? ws.snapshotsDir, cleanName(defaultName || 'ShutDaCut-Frame')+'.png'),
      filters: [{ name: 'PNG Image', extensions: ['png'] }],
    });
    if (res.canceled || !res.filePath) return null;
    const base64 = dataUrl.replace(/^data:image\/\w+;base64,/, '');
    fs.writeFileSync(res.filePath, Buffer.from(base64, 'base64'));
    generated(ref,res.filePath);
    return res.filePath;
  });

  ipcMain.handle('sdc:extract-freeze-frame', async (_ev, filePath: string, timeSec: number,ref?:ProjectRef) => {
    const frame = await extractFreezeFrame(filePath,timeSec,generatedDir(ref) ?? getWorkspaceInfo().snapshotsDir);
    generated(ref,frame.filePath);
    return frame;
  });

  ipcMain.handle('sdc:upscale-capabilities', () => getUpscaleCapabilities());
  ipcMain.handle('sdc:run-ai-upscale', async (_ev, req: AiUpscaleRequest,ref?:ProjectRef) => {
    const result = await runAiUpscale(req, (event) => {
      mainWindow?.webContents.send('sdc:upscale-progress', event);
    },false,undefined,[],generatedDir(ref));
    if (result.ok) generated(ref,result.outputPath);
    return result;
  });
  ipcMain.handle('sdc:cancel-ai-upscale', () => {
    cancelActiveUpscale();
  });
  ipcMain.handle('sdc:ngx-download', async () =>
    downloadNgxEngine((event) => {
      mainWindow?.webContents.send('sdc:ngx-install-progress', event);
    })
  );
  ipcMain.handle('sdc:ngx-cancel-download', () => {
    cancelNgxDownload();
  });
  ipcMain.handle('sdc:ngx-import-zip', async () => {
    if (!mainWindow) return { ok: false, error: 'Window unavailable' };
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select ShutDaCut-NGX-Engine.zip',
      properties: ['openFile'],
      filters: [{ name: 'ShutDaCut NGX Engine Archive (.zip)', extensions: ['zip'] }],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { ok: false, error: 'Cancelled' };
    }
    return importNgxEngineFromZip(res.filePaths[0], (event) => {
      mainWindow?.webContents.send('sdc:ngx-install-progress', event);
    });
  });
  ipcMain.handle('sdc:ngx-locate-folder', async () => {
    if (!mainWindow) return { ok: false, error: 'Window unavailable' };
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Locate Existing engine/ngx Folder',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { ok: false, error: 'Cancelled' };
    }
    return linkNgxEngineFolder(res.filePaths[0]);
  });

  ipcMain.handle('sdc:pick-matte-file', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Import Track Matte Video or PNG Mask',
      properties: ['openFile'],
      filters: [
        { name: 'Matte Videos & Images', extensions: ['mp4', 'mov', 'webm', 'mkv', 'png', 'jpg', 'jpeg', 'webp'] },
      ],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const filePath = res.filePaths[0];
    return {
      filePath,
      mediaUrl: `sdc-media://local/?path=${encodeURIComponent(filePath)}`,
      name: path.basename(filePath),
    };
  });
  ipcMain.handle('sdc:smart-mask-capabilities', () => getSmartMaskCapabilities());
  ipcMain.handle('sdc:smart-mask-download', async (_ev, engine) =>
    downloadSmartMaskModel(engine, (event) => {
      mainWindow?.webContents.send('sdc:smart-mask-progress', event);
    })
  );
  ipcMain.handle('sdc:smart-mask-preview', async (_ev, req) => previewSmartMaskFrame(req));
  ipcMain.handle('sdc:smart-mask-track', async (_ev, req, ref?: ProjectRef) =>
    trackSmartMaskClip(req, ref, (event) => {
      mainWindow?.webContents.send('sdc:smart-mask-progress', event);
    })
  );
  ipcMain.handle('sdc:smart-mask-cancel', () => {
    cancelSmartMask();
  });

  ipcMain.handle('sdc:generate-samples', () => generateSampleMediaFiles());

  ipcMain.handle('sdc:pick-export-path', async (_ev, defaultFileName: string, ref?:ProjectRef, audioFormat?: string) => {
    if (!mainWindow) return null;
    const ws = getWorkspaceInfo();
    const audioDialogMap: Record<string, { title: string; name: string; ext: string }> = {
      mp3: { title: 'Export MP3 Audio', name: 'MP3 Audio', ext: 'mp3' },
      wav: { title: 'Export WAV Lossless Audio (16-bit)', name: 'WAV Audio', ext: 'wav' },
      wav24: { title: 'Export WAV Studio Master (24-bit)', name: 'WAV Audio', ext: 'wav' },
      flac: { title: 'Export FLAC Lossless Audio', name: 'FLAC Audio', ext: 'flac' },
      opus: { title: 'Export Opus Audio', name: 'Opus Audio', ext: 'opus' },
      m4a: { title: 'Export M4A / AAC Audio', name: 'M4A Audio', ext: 'm4a' },
    };
    const meta = audioFormat ? audioDialogMap[audioFormat] : undefined;
    const res = await dialog.showSaveDialog(mainWindow, {
      title: meta ? meta.title : 'Export MP4 Video',
      defaultPath: path.join(ref ? folders(ref).exports : ws.exportsDir, path.basename(defaultFileName)),
      filters: meta
        ? [{ name: meta.name, extensions: [meta.ext] }]
        : [{ name: 'MP4 Video (H.264)', extensions: ['mp4'] }],
    });
    return res.canceled ? null : res.filePath || null;
  });

  ipcMain.handle('sdc:pick-export-folder', async (_ev,ref?:ProjectRef) => {
    if (!mainWindow) return null;
    const ws = getWorkspaceInfo();
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose Folder for Batch Multi-Aspect Export (16:9 + 9:16)',
      defaultPath: ref ? folders(ref).exports : ws.exportsDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });

  ipcMain.handle('sdc:probe-export-size', async (_ev, project: ProjectPayload, config: ExportConfig) => {
    return await probeRealExportSize(project, config);
  });

  registerRenderIpc(ipcMain, app.getPath('userData'));

  ipcMain.handle('sdc:open-render-monitor', () => {
    const iconCandidate = app.isPackaged
      ? path.join(process.resourcesPath, 'app.asar.unpacked', 'dist', 'icons', 'shutdacut.ico')
      : path.join(process.cwd(), 'public', 'icons', 'shutdacut.ico');
    openRenderMonitorWindow(iconCandidate);
  });
  ipcMain.handle('sdc:render-monitor-pin', (_ev, pinned: boolean) =>
    setRenderMonitorAlwaysOnTop(pinned)
  );
  ipcMain.handle('sdc:gpu-telemetry', () => queryGpuTelemetry());
  ipcMain.on('sdc:report-render-prep-progress', (_ev, event: ExportProgressEvent) => {
    if (event) recordRenderMonitorProgress(event);
  });

  ipcMain.handle(
    'sdc:title-overlay-begin',
    (_ev, req: { clipId: string; width: number; height: number; fps: number; format?: 'sdctitle' | 'mkv' | 'mp4' }) =>
      beginTitleOverlayEncode(req)
  );
  ipcMain.handle(
    'sdc:title-overlay-frame',
    (_ev, req: { sessionId: string; rgba: Uint8Array; repeat?: number; x?: number; y?: number; w?: number; h?: number }) =>
      writeTitleOverlayFrame(req)
  );
  ipcMain.handle('sdc:title-overlay-end', (_ev, req: { sessionId: string; loopToDurationSec?: number }) =>
    endTitleOverlayEncode(req)
  );
  ipcMain.handle('sdc:title-overlay-cleanup', (_ev, filePaths: string[]) => {
    cleanupTitleOverlays(filePaths);
  });

  ipcMain.handle('sdc:reveal-file', (_ev, filePath: string) => {
    if (filePath && fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
    }
  });

  ipcMain.handle('sdc:effects-get-folder', () => loadEffectsPackFolder());
  ipcMain.handle('sdc:effects-choose-folder', async () => {
    if (!mainWindow) {
      return {
        ok: false,
        folderPath: '',
        items: [],
        counts: { lut: 0, overlay: 0, sticker: 0, audio: 0 },
        error: 'Window unavailable',
      };
    }
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Local Effects / Asset Pack Folder (.cube, .webm, .mp4, .mp3)',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return {
        ok: false,
        folderPath: loadEffectsPackFolder(),
        items: [],
        counts: { lut: 0, overlay: 0, sticker: 0, audio: 0 },
        error: 'Cancelled',
      };
    }
    const chosen = res.filePaths[0];
    saveEffectsPackFolder(chosen);
    return scanLocalEffectsFolder(chosen);
  });
  ipcMain.handle('sdc:effects-scan', (_ev, folderPath?: string) => {
    const target = (folderPath || '').trim() || loadEffectsPackFolder();
    return scanLocalEffectsFolder(target);
  });
  ipcMain.handle('sdc:effects-open-folder', async (_ev, folderPath?: string) => {
    const target = (folderPath || '').trim() || loadEffectsPackFolder();
    if (!target || !fs.existsSync(target)) return false;
    await shell.openPath(target);
    return true;
  });
  ipcMain.handle('sdc:pick-cube-lut', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select 3D LUT (.CUBE)',
      properties: ['openFile'],
      filters: [{ name: '3D LUT (.CUBE)', extensions: ['cube', 'CUBE'] }],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const fp = res.filePaths[0];
    return { filePath: fp, name: path.basename(fp, path.extname(fp)) };
  });
  ipcMain.handle('sdc:read-lut-file', (_ev, filePath: string) => readCubeLutFile(filePath));
  ipcMain.handle('sdc:save-custom-lut', async (_ev, req: SaveCustomLutRequest) => {
    try {
      const safeBase = cleanName(req?.name || 'Custom_LUT').replace(/\s+/g, '_') || 'Custom_LUT';
      const baseDir = req?.outputPath
        ? path.dirname(path.resolve(req.outputPath))
        : generatedDir(req?.ref) ?? path.join(getWorkspaceInfo().rootDir, 'LUTs');
      fs.mkdirSync(baseDir, { recursive: true });
      const targetPath = req?.outputPath
        ? path.resolve(req.outputPath)
        : path.join(baseDir, `${safeBase}.cube`);
      fs.writeFileSync(targetPath, req.cubeText, 'utf8');
      if (req?.ref) generated(req.ref, targetPath);
      return { ok: true, filePath: targetPath, name: req.name || safeBase };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
  ipcMain.handle('sdc:extract-media-frames', async (_ev, req: ExtractMediaFramesRequest) => {
    const saveDir = req.saveDir || getWorkspaceInfo().snapshotsDir;
    return extractMediaFrames({ ...req, saveDir });
  });
  ipcMain.handle('sdc:list-fonts', () => listAvailableFonts());

  ipcMain.handle(
    'sdc:save-project',
    async (
      _ev,
      json: string,
      defaultName: string,
      existingFilePath?: string | null,
      forceSaveAs?: boolean
    ) => {
      if (!mainWindow) return null;
      const ws = getWorkspaceInfo();
      const safeName = cleanName(defaultName || 'Untitled');

      // Instant in-place Ctrl+S when project already has a saved path
      if (existingFilePath && !forceSaveAs) {
        const resolved = path.resolve(existingFilePath);
        fs.mkdirSync(path.dirname(resolved), { recursive: true });
        saveProjectAtomic(resolved, json);
        rememberProject(resolved,json,ws.projectsDir);
        recordRecentProject(resolved, defaultName);
        return resolved;
      }

      const defaultDest =
        existingFilePath && fs.existsSync(path.dirname(existingFilePath))
          ? existingFilePath
          : path.join(folders({name:safeName,projectId:JSON.parse(json).projectId,projectPath:null}).project, safeName+'.sdcproj');

      const res = await dialog.showSaveDialog(mainWindow, {
        title: forceSaveAs ? 'Save ShutDaCut Project As…' : 'Save ShutDaCut Project',
        defaultPath: defaultDest,
        filters: [{ name: 'ShutDaCut Project', extensions: ['sdcproj', 'json'] }],
      });
      if (res.canceled || !res.filePath) return null;
      saveProjectAtomic(res.filePath, json);
      rememberProject(res.filePath,json,ws.projectsDir);
      recordRecentProject(res.filePath, defaultName);
      return res.filePath;
    }
  );

  ipcMain.handle('sdc:open-project', async (_ev, specificFilePath?: string) => {
    if (!mainWindow) return null;
    const ws = getWorkspaceInfo();
    if (specificFilePath) {
      const resolved = path.resolve(specificFilePath);
      if (!fs.existsSync(resolved)) return null;
      const json = fs.readFileSync(resolved, 'utf8');
      recordRecentProject(resolved);
      return { filePath: resolved, json };
    }
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Open ShutDaCut Project',
      defaultPath: ws.projectsDir,
      properties: ['openFile'],
      filters: [{ name: 'ShutDaCut Project', extensions: ['sdcproj', 'json'] }],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const filePath = res.filePaths[0];
    recordRecentProject(filePath);
    return { filePath, json: fs.readFileSync(filePath, 'utf8') };
  });

  ipcMain.handle('sdc:list-projects', () => listWorkspaceProjects());
  ipcMain.handle('sdc:archive-project', (_ev, filePath: string, archived: boolean) =>
    archiveProjectFile(filePath, Boolean(archived))
  );
  ipcMain.handle('sdc:recover-copy', (_ev, file:string) => {
    if (!readProjectAutosave(file)) throw new Error('This backup is missing or unreadable.');
    const copy = duplicateProjectFile(file,true);
    if (!copy) throw new Error('Could not save recovery copy.');
    shell.showItemInFolder(copy.filePath);
    return copy.filePath;
  });
  ipcMain.handle('sdc:duplicate-project', (_ev, filePath: string) => duplicateProjectFile(filePath));
  ipcMain.handle('sdc:delete-project', async (_ev, filePath: string) => {
    const resolved = path.resolve(filePath);
    try {
      if (fs.existsSync(resolved)) {
        await shell.trashItem(resolved);
      }
      deleteProjectFile(resolved);
      return true;
    } catch {
      return deleteProjectFile(resolved);
    }
  });

  ipcMain.handle('sdc:workspace-info', () => getWorkspaceInfo());
  ipcMain.handle('sdc:workspace-choose', async () => {
    if (!mainWindow) return null;
    const current = getWorkspaceInfo();
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose Workspace Location (a "ShutDaCut" folder will be created inside if needed)',
      defaultPath: path.dirname(current.rootDir),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return setCustomWorkspaceFolder(res.filePaths[0]);
  });
  ipcMain.handle('sdc:workspace-reset', () => resetWorkspaceFolder());
  ipcMain.handle(
    'sdc:workspace-open',
    (_ev, subfolder?: 'root' | 'projects' | 'exports' | 'upscaled' | 'snapshots') => {
      const ws = getWorkspaceInfo();
      const map = {
        root: ws.rootDir,
        projects: ws.projectsDir,
        exports: ws.exportsDir,
        upscaled: ws.upscaledDir,
        snapshots: ws.snapshotsDir,
      };
      const target = map[subfolder || 'root'] || ws.rootDir;
      fs.mkdirSync(target, { recursive: true });
      shell.openPath(target);
    }
  );
  ipcMain.handle('sdc:autosave-write', (_ev, json: string, projectPath?: string) => writeProjectAutosave(json, projectPath));
  ipcMain.on('sdc:autosave-exit', (ev, json: string, projectPath?: string) => {
    try { writeProjectAutosave(json, projectPath); ev.returnValue = true; }
    catch { ev.returnValue = false; }
  });
  ipcMain.handle('sdc:autosave-read', async (_ev, choose?: boolean) => {
    const latest = readProjectAutosave();
    if (!latest || !choose || !mainWindow) return latest;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Recover project snapshot', defaultPath: latest.filePath, properties: ['openFile'],
      filters: [{ name: 'Recovery snapshots', extensions: ['sdcproj'] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return readProjectAutosave(result.filePaths[0]);
  });
  ipcMain.handle('sdc:autosave-clear', () => clearProjectAutosave());

  ipcMain.handle('sdc:save-snapshot-direct', (_ev, dataUrl: string, fileName?: string,ref?:ProjectRef) => {
    const ws = getWorkspaceInfo();
    fs.mkdirSync(ws.snapshotsDir, { recursive: true });
    const base = (fileName || `mcp_frame_${Date.now()}`).replace(/[^a-zA-Z0-9-_]/g, '_');
    const finalName = base.endsWith('.png') ? base : `${base}.png`;
    const outPath = path.join(generatedDir(ref) ?? ws.snapshotsDir, finalName);
    const b64 = dataUrl.replace(/^data:image\/\w+;base64,/, '');
    fs.writeFileSync(outPath, Buffer.from(b64, 'base64'));
    generated(ref,outPath);
    return outPath;
  });

  ipcMain.handle(
    'sdc:save-project-direct',
    (_ev, json: string, projectName: string, explicitPath?: string) => {
      const ws = getWorkspaceInfo();
      fs.mkdirSync(ws.projectsDir, { recursive: true });
      const safeName = cleanName(projectName || 'ShutDaCut-Project');
      const targetPath = explicitPath ? path.resolve(explicitPath)
        : path.join(folders({name:safeName,projectId:JSON.parse(json).projectId,projectPath:null}).project, safeName+'.sdcproj');
      if (!explicitPath && fs.existsSync(targetPath)) throw new Error('Choose a different project name or path.');
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      saveProjectAtomic(targetPath, json);
      rememberProject(targetPath,json,ws.projectsDir);
      recordRecentProject(targetPath, projectName);
      return targetPath;
    }
  );

  ipcMain.handle('sdc:window-control', (_ev, action: 'minimize' | 'maximize' | 'close') => {
    if (!mainWindow) return;
    if (action === 'minimize') mainWindow.minimize();
    else if (action === 'maximize') {
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      else mainWindow.maximize();
    } else if (action === 'close') {
      mainWindow.close();
    }
  });
}

function openEditorWindow(): void {
  createWindow();
  void initMcpBridge(() => mainWindow).catch((error) => {
    console.error('ShutDaCut MCP bridge failed to start:', error);
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  void app.whenReady().then(() => {
    registerMediaProtocol();
    registerIpc();
    openEditorWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) openEditorWindow();
    });
  });

  app.on('before-quit', () => {
    closeRenderMonitorWindow();
    stopMcpBridge();
  });
  app.on('window-all-closed', () => {
    cancelActiveExport();
    stopMcpBridge();
    if (process.platform !== 'darwin') app.quit();
  });
}
