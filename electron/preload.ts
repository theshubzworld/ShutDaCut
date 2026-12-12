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
  splitAudioStems: (req) => ipcRenderer.invoke('sdc:split-audio-stems', req),
  generateImpactSfx: (sfxId) => ipcRenderer.invoke('sdc:generate-impact-sfx', sfxId),
  stabilizeVideoClip: (req) => ipcRenderer.invoke('sdc:stabilize-video', req),
  transcribeGroq: (req) => ipcRenderer.invoke('sdc:transcribe-groq', req),
  translateCaptionsGroq: (req) => ipcRenderer.invoke('sdc:translate-groq', req),
  getGroqKey: () => ipcRenderer.invoke('sdc:get-groq-key'),
  saveGroqKey: (key) => ipcRenderer.invoke('sdc:save-groq-key', key),
  exportSrtFile: (srtContent, defaultName) =>
    ipcRenderer.invoke('sdc:export-srt', srtContent, defaultName),
  saveSnapshotPng: (dataUrl, defaultName) =>
    ipcRenderer.invoke('sdc:save-snapshot-png', dataUrl, defaultName),
  extractFreezeFrame: (filePath, timeSec) =>
    ipcRenderer.invoke('sdc:extract-freeze-frame', filePath, timeSec),
  getUpscaleCapabilities: () => ipcRenderer.invoke('sdc:upscale-capabilities'),
  runAiUpscale: (req: AiUpscaleRequest) => ipcRenderer.invoke('sdc:run-ai-upscale', req),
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
  pickExportPath: (defaultFileName: string) => ipcRenderer.invoke('sdc:pick-export-path', defaultFileName),
  pickExportFolder: () => ipcRenderer.invoke('sdc:pick-export-folder'),
  probeExportSize: (project: ProjectPayload, config: ExportConfig) =>
    ipcRenderer.invoke('sdc:probe-export-size', project, config),
  checkExportAi: (project, config) => ipcRenderer.invoke('sdc:check-export-ai', project, config),
  startExport: (project: ProjectPayload, config: ExportConfig) =>
    ipcRenderer.invoke('sdc:start-export', project, config),
  cancelExport: () => ipcRenderer.invoke('sdc:cancel-export'),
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
  pickCubeLutFile: () => ipcRenderer.invoke('sdc:pick-cube-lut'),
  readLutFile: (filePath: string) => ipcRenderer.invoke('sdc:read-lut-file', filePath),
  saveProjectFile: (
    json: string,
    defaultName: string,
    existingFilePath?: string | null,
    forceSaveAs?: boolean
  ) => ipcRenderer.invoke('sdc:save-project', json, defaultName, existingFilePath, forceSaveAs),
  openProjectFile: (specificFilePath?: string) =>
    ipcRenderer.invoke('sdc:open-project', specificFilePath),
  listProjects: () => ipcRenderer.invoke('sdc:list-projects'),
  duplicateProjectFile: (filePath: string) => ipcRenderer.invoke('sdc:duplicate-project', filePath),
  deleteProjectFile: (filePath: string) => ipcRenderer.invoke('sdc:delete-project', filePath),
  getWorkspaceInfo: () => ipcRenderer.invoke('sdc:workspace-info'),
  chooseWorkspaceFolder: () => ipcRenderer.invoke('sdc:workspace-choose'),
  resetWorkspaceFolder: () => ipcRenderer.invoke('sdc:workspace-reset'),
  openWorkspaceFolder: (subfolder?: 'root' | 'projects' | 'exports' | 'upscaled' | 'snapshots') =>
    ipcRenderer.invoke('sdc:workspace-open', subfolder),
  writeAutosave: (json: string) => ipcRenderer.invoke('sdc:autosave-write', json),
  readAutosave: () => ipcRenderer.invoke('sdc:autosave-read'),
  clearAutosave: () => ipcRenderer.invoke('sdc:autosave-clear'),
  saveSnapshotDirect: (dataUrl: string, fileName?: string) =>
    ipcRenderer.invoke('sdc:save-snapshot-direct', dataUrl, fileName),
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
