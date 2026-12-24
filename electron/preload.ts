import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  AiUpscaleProgressEvent,
  AiUpscaleRequest,
  ExportConfig,
  ExportProgressEvent,
  McpRpcRequest,
  McpRpcResponse,
  NgxInstallProgressEvent,
  ProjectPayload,
  ShutDaCutBridge,
  SmartMaskProgressEvent,
} from '../shared/types';

const api: ShutDaCutBridge = {
  getCapabilities: () => ipcRenderer.invoke('sdc:capabilities'),
  pickMediaFiles: () => ipcRenderer.invoke('sdc:pick-media'),
  probeMediaFile: (filePath: string, options?: { lightweight?: boolean; autoProxy4k?: boolean }) =>
    ipcRenderer.invoke('sdc:probe-media', filePath, options),
  createPreviewProxy: (filePath: string, options?: { isHdr?: boolean; colorTransfer?: string }) =>
    ipcRenderer.invoke('sdc:create-proxy', filePath, options),
  prepareTimelinePreviewProxy: (filePath, sourceStartMs) =>
    ipcRenderer.invoke('sdc:prepare-timeline-proxy', filePath, sourceStartMs),
  checkMissingMedia: (filePaths: string[]) => ipcRenderer.invoke('sdc:check-missing-media', filePaths),
  pickRelinkFile: (missingFilePath: string) => ipcRenderer.invoke('sdc:pick-relink-file', missingFilePath),
  scanFolderForMissing: (missingFilePaths: string[]) =>
    ipcRenderer.invoke('sdc:scan-folder-relink', missingFilePaths),
  detectSilence: (filePath, options) => ipcRenderer.invoke('sdc:detect-silence', filePath, options),
  syncAudioClips: (req) => ipcRenderer.invoke('sdc:sync-audio-clips', req),
  detectBeats: (req) => ipcRenderer.invoke('sdc:detect-beats', req),
  detectAudioBoundaries: (req) => ipcRenderer.invoke('sdc:detect-audio-boundaries', req),
  previewAudioSegment: (req) => ipcRenderer.invoke('sdc:preview-audio-segment', req),
  dialogueSample: req => ipcRenderer.invoke('sdc:dialogue-sample',req),
  splitAudioStems: (req, ref) => ipcRenderer.invoke('sdc:split-audio-stems', req, ref),
  generateImpactSfx: (sfxId, ref) => ipcRenderer.invoke('sdc:generate-impact-sfx', sfxId, ref),
  stabilizeVideoClip: (req, ref) => ipcRenderer.invoke('sdc:stabilize-video', req, ref),
  transcribeGroq: (req) => ipcRenderer.invoke('sdc:transcribe-groq', req),
  translateCaptionsGroq: (req) => ipcRenderer.invoke('sdc:translate-groq', req),
  getGroqKey: () => ipcRenderer.invoke('sdc:get-groq-key'),
  saveGroqKey: (key) => ipcRenderer.invoke('sdc:save-groq-key', key),
  exportSrtFile: (srtContent, defaultName, ref) =>
    ipcRenderer.invoke('sdc:export-srt', srtContent, defaultName, ref),
  importSubtitlesFile: () => ipcRenderer.invoke('sdc:import-subtitles'),
  saveSnapshotPng: (dataUrl, defaultName, ref) =>
    ipcRenderer.invoke('sdc:save-snapshot-png', dataUrl, defaultName, ref),
  extractFreezeFrame: (filePath, timeSec, ref) =>
    ipcRenderer.invoke('sdc:extract-freeze-frame', filePath, timeSec, ref),
  getUpscaleCapabilities: () => ipcRenderer.invoke('sdc:upscale-capabilities'),
  runAiUpscale: (req, ref) => ipcRenderer.invoke('sdc:run-ai-upscale', req, ref),
  cancelAiUpscale: () => ipcRenderer.invoke('sdc:cancel-ai-upscale'),
  onUpscaleProgress: (cb: (event: AiUpscaleProgressEvent) => void) => {
    const handler = (_ev: Electron.IpcRendererEvent, payload: AiUpscaleProgressEvent) => cb(payload);
    ipcRenderer.on('sdc:upscale-progress', handler);
    return () => ipcRenderer.removeListener('sdc:upscale-progress', handler);
  },
  downloadNgxEngine: () => ipcRenderer.invoke('sdc:ngx-download'),
  cancelNgxDownload: () => ipcRenderer.invoke('sdc:ngx-cancel-download'),
  importNgxEngineZip: () => ipcRenderer.invoke('sdc:ngx-import-zip'),
  locateNgxEngineFolder: () => ipcRenderer.invoke('sdc:ngx-locate-folder'),
  onNgxInstallProgress: (cb: (event: NgxInstallProgressEvent) => void) => {
    const handler = (_ev: Electron.IpcRendererEvent, payload: NgxInstallProgressEvent) => cb(payload);
    ipcRenderer.on('sdc:ngx-install-progress', handler);
    return () => ipcRenderer.removeListener('sdc:ngx-install-progress', handler);
  },
  generateSampleMedia: () => ipcRenderer.invoke('sdc:generate-samples'),
  pickExportPath: (defaultFileName: string, ref, audioFormat) =>
    ipcRenderer.invoke('sdc:pick-export-path', defaultFileName, ref, audioFormat),
  pickExportFolder: (ref) => ipcRenderer.invoke('sdc:pick-export-folder', ref),
  probeExportSize: (project: ProjectPayload, config: ExportConfig) =>
    ipcRenderer.invoke('sdc:probe-export-size', project, config),
  getRenderHistory: (projectId, file, jobId) => ipcRenderer.invoke('sdc:render-history', projectId, file, jobId),
  endRenderPreparation: (id, error, cancelled) => ipcRenderer.invoke('sdc:end-preparation', id, error, cancelled),
  previewRender: (project, config) => ipcRenderer.invoke('sdc:preview-render', project, config),
  checkExportAi: (project, config) => ipcRenderer.invoke('sdc:check-export-ai', project, config),
  startExport: (project: ProjectPayload, config: ExportConfig) =>
    ipcRenderer.invoke('sdc:start-export', project, config),
  cancelExport: () => ipcRenderer.invoke('sdc:cancel-export'),
  canUseNativeGpuExport: (project: ProjectPayload, config: ExportConfig) =>
    ipcRenderer.invoke('sdc:can-use-native-gpu', project, config),
  openRenderMonitor: () => ipcRenderer.invoke('sdc:open-render-monitor'),
  setRenderMonitorAlwaysOnTop: (pinned: boolean) => ipcRenderer.invoke('sdc:render-monitor-pin', pinned),
  getGpuTelemetry: () => ipcRenderer.invoke('sdc:gpu-telemetry'),
  reportRenderPrepProgress: (event: ExportProgressEvent) =>
    ipcRenderer.send('sdc:report-render-prep-progress', event),
  beginTitleOverlayEncode: (req) => ipcRenderer.invoke('sdc:title-overlay-begin', req),
  writeTitleOverlayFrame: (req) => ipcRenderer.invoke('sdc:title-overlay-frame', req),
  endTitleOverlayEncode: (req) => ipcRenderer.invoke('sdc:title-overlay-end', req),
  cleanupTitleOverlays: (filePaths) => ipcRenderer.invoke('sdc:title-overlay-cleanup', filePaths),
  onExportProgress: (cb: (event: ExportProgressEvent) => void) => {
    const handler = (_ev: Electron.IpcRendererEvent, payload: ExportProgressEvent) => cb(payload);
    ipcRenderer.on('sdc:export-progress', handler);
    return () => ipcRenderer.removeListener('sdc:export-progress', handler);
  },
  revealInFolder: (filePath: string) => ipcRenderer.invoke('sdc:reveal-file', filePath),
  getEffectsPackFolder: () => ipcRenderer.invoke('sdc:effects-get-folder'),
  chooseEffectsPackFolder: () => ipcRenderer.invoke('sdc:effects-choose-folder'),
  scanEffectsPack: (folderPath?: string) => ipcRenderer.invoke('sdc:effects-scan', folderPath),
  openEffectsPackFolder: (folderPath?: string) => ipcRenderer.invoke('sdc:effects-open-folder', folderPath),
  pickCubeLutFile: () => ipcRenderer.invoke('sdc:pick-cube-lut'),
  pickMatteFile: () => ipcRenderer.invoke('sdc:pick-matte-file'),
  getSmartMaskCapabilities: () => ipcRenderer.invoke('sdc:smart-mask-capabilities'),
  downloadSmartMaskModel: (engine) => ipcRenderer.invoke('sdc:smart-mask-download', engine),
  previewSmartMaskFrame: (req) => ipcRenderer.invoke('sdc:smart-mask-preview', req),
  trackSmartMaskClip: (req, ref) => ipcRenderer.invoke('sdc:smart-mask-track', req, ref),
  cancelSmartMask: () => ipcRenderer.invoke('sdc:smart-mask-cancel'),
  onSmartMaskProgress: (cb: (event: SmartMaskProgressEvent) => void) => {
    const handler = (_ev: Electron.IpcRendererEvent, payload: SmartMaskProgressEvent) => cb(payload);
    ipcRenderer.on('sdc:smart-mask-progress', handler);
    return () => ipcRenderer.removeListener('sdc:smart-mask-progress', handler);
  },
  readLutFile: (filePath: string) => ipcRenderer.invoke('sdc:read-lut-file', filePath),
  saveCustomCubeLut: (req) => ipcRenderer.invoke('sdc:save-custom-lut', req),
  extractMediaFrames: (req) => ipcRenderer.invoke('sdc:extract-media-frames', req),
  listAvailableFonts: () => ipcRenderer.invoke('sdc:list-fonts'),
  saveProjectFile: (
    json: string,
    defaultName: string,
    existingFilePath?: string | null,
    forceSaveAs?: boolean
  ) => ipcRenderer.invoke('sdc:save-project', json, defaultName, existingFilePath, forceSaveAs),
  openProjectFile: (specificFilePath?: string) =>
    ipcRenderer.invoke('sdc:open-project', specificFilePath),
  projectFiles: (ref,sources) => ipcRenderer.invoke('sdc:project-files',ref,sources),
  exportInfo: file => ipcRenderer.invoke('sdc:export-info',file),
  recoverCopy: file => ipcRenderer.invoke('sdc:recover-copy',file),
  linkExports: ref => ipcRenderer.invoke('sdc:link-exports',ref),
  unlinkExport: (ref,file) => ipcRenderer.invoke('sdc:unlink-export',ref,file),
  projectExportDir: (ref,preview) => ipcRenderer.invoke('sdc:project-export-dir',ref,preview),
  listProjects: () => ipcRenderer.invoke('sdc:list-projects'),
  duplicateProjectFile: (filePath: string) => ipcRenderer.invoke('sdc:duplicate-project', filePath),
  deleteProjectFile: (filePath: string) => ipcRenderer.invoke('sdc:delete-project', filePath),
  archiveProjectFile: (filePath: string, archived: boolean) =>
    ipcRenderer.invoke('sdc:archive-project', filePath, archived),
  getWorkspaceInfo: () => ipcRenderer.invoke('sdc:workspace-info'),
  chooseWorkspaceFolder: () => ipcRenderer.invoke('sdc:workspace-choose'),
  resetWorkspaceFolder: () => ipcRenderer.invoke('sdc:workspace-reset'),
  openWorkspaceFolder: (subfolder?: 'root' | 'projects' | 'exports' | 'upscaled' | 'snapshots') =>
    ipcRenderer.invoke('sdc:workspace-open', subfolder),
  writeAutosave: (json, file) => ipcRenderer.invoke('sdc:autosave-write', json, file),
  writeExitAutosave: (json, file) => ipcRenderer.sendSync('sdc:autosave-exit', json, file),
  readAutosave: (choose) => ipcRenderer.invoke('sdc:autosave-read', choose),
  clearAutosave: () => ipcRenderer.invoke('sdc:autosave-clear'),
  saveSnapshotDirect: (dataUrl, fileName, ref) =>
    ipcRenderer.invoke('sdc:save-snapshot-direct', dataUrl, fileName, ref),
  renderFrameFallbackFfmpeg: (req: { filePath: string; timeSec: number; width: number; height: number }) =>
    ipcRenderer.invoke('sdc:render-frame-fallback', req),
  saveProjectDirect: (json: string, projectName: string, explicitPath?: string) =>
    ipcRenderer.invoke('sdc:save-project-direct', json, projectName, explicitPath),
  getMcpStatus: () => ipcRenderer.invoke('sdc:mcp-status'),
  setMcpEnabled: (enabled: boolean) => ipcRenderer.invoke('sdc:mcp-set-enabled', enabled),
  onMcpRequest: (cb: (req: McpRpcRequest) => void) => {
    const handler = (_ev: Electron.IpcRendererEvent, payload: McpRpcRequest) => cb(payload);
    ipcRenderer.on('sdc:mcp-request', handler);
    return () => ipcRenderer.removeListener('sdc:mcp-request', handler);
  },
  sendMcpResponse: (res: McpRpcResponse) => {
    ipcRenderer.send('sdc:mcp-response', res);
  },
  windowControl: (action) => ipcRenderer.invoke('sdc:window-control', action),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
};

contextBridge.exposeInMainWorld('shutdacut', api);
