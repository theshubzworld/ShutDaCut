import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Download,
  FolderOpen,
  Loader2,
  X,
  Zap,
} from 'lucide-react';
import {
  ASPECT_RATIO_DIMENSIONS,
  type ExportAiEnhanceId,
  type ExportConfig,
  type ExportPresetId,
  type ExportProgressEvent,
  type UpscaleCapabilities,
} from '../../shared/types';
import { renderTitleOverlaysForExport } from '../engine/titleExporter';
import { useEditorStore } from '../store/editorStore';

const PRESET_CARDS: Array<{
  id: ExportPresetId;
  label: string;
  desc: string;
  width: number;
  height: number;
  fps: number;
}> = [
  { id: 'reels', label: 'Reels / Shorts', desc: '1080×1920 · 30fps', width: 1080, height: 1920, fps: 30 },
  { id: 'youtube_1080', label: 'YouTube 1080p', desc: '1920×1080 · 30fps', width: 1920, height: 1080, fps: 30 },
  { id: 'youtube_4k', label: 'YouTube 4K', desc: '3840×2160 · 60fps', width: 3840, height: 2160, fps: 60 },
  { id: 'square', label: 'Square 1:1', desc: '1080×1080 · 30fps', width: 1080, height: 1080, fps: 30 },
  { id: 'compact', label: 'Compact 720p', desc: '720×1280 · Fast', width: 720, height: 1280, fps: 30 },
];

export const ExportModal: React.FC = () => {
  const {
    exportModalOpen,
    setExportModalOpen,
    projectName,
    aspectRatio,
    nativeWidth,
    nativeHeight,
    fps: projectFps,
    inPointMs,
    outPointMs,
    capabilities,
    getProjectPayload,
    pushToast,
  } = useEditorStore();

  const sourceW = nativeWidth - (nativeWidth % 2) || ASPECT_RATIO_DIMENSIONS[aspectRatio].width;
  const sourceH = nativeHeight - (nativeHeight % 2) || ASPECT_RATIO_DIMENSIONS[aspectRatio].height;

  const presetCards = [
    {
      id: 'source' as ExportPresetId,
      label: 'Match Source',
      desc: `${sourceW}×${sourceH} · ${projectFps}fps`,
      width: sourceW,
      height: sourceH,
      fps: projectFps,
    },
    ...PRESET_CARDS,
  ];

  const [preset, setPreset] = useState<ExportPresetId>('source');
  const [width, setWidth] = useState(sourceW);
  const [height, setHeight] = useState(sourceH);
  const [fps, setFps] = useState(projectFps || 30);
  const [encoder, setEncoder] = useState<'auto' | 'nvenc' | 'x264'>('auto');
  const [quality, setQuality] = useState<'fast' | 'balanced' | 'high'>('balanced');
  const [audioVoicePolish, setAudioVoicePolish] = useState(false);
  const [audioDuckMusic, setAudioDuckMusic] = useState(true);
  const [useInOutRange, setUseInOutRange] = useState(false);
  const [aiEnhance, setAiEnhance] = useState<ExportAiEnhanceId>('none');
  const [ngxCaps, setNgxCaps] = useState<UpscaleCapabilities | null>(null);
  const [progress, setProgress] = useState<ExportProgressEvent | null>(null);
  const [exporting, setExporting] = useState(false);

  const hasValidRange = inPointMs !== null && outPointMs !== null && outPointMs > inPointMs;

  useEffect(() => {
    if (!exportModalOpen) return;
    setWidth(sourceW);
    setHeight(sourceH);
    setFps(projectFps || 30);
    setPreset('source');
    setUseInOutRange(hasValidRange);
    setProgress(null);
    window.shutdacut?.getUpscaleCapabilities().then(setNgxCaps).catch(() => {});
  }, [exportModalOpen, sourceW, sourceH, projectFps, hasValidRange]);

  useEffect(() => {
    if (!window.shutdacut) return;
    return window.shutdacut.onExportProgress((ev) => {
      setProgress(ev);
      if (ev.stage === 'done' || ev.stage === 'error' || ev.stage === 'cancelled') {
        setExporting(false);
      }
    });
  }, []);

  if (!exportModalOpen) return null;

  const applyPreset = (id: ExportPresetId) => {
    const p = presetCards.find((c) => c.id === id);
    if (!p) return;
    setPreset(id);
    setWidth(p.width);
    setHeight(p.height);
    setFps(p.fps);
  };

  const handleStartExport = async () => {
    if (!window.shutdacut) {
      pushToast('FFmpeg export runs inside Electron desktop', 'info');
      return;
    }
    const payload = getProjectPayload();
    if (payload.clips.length === 0) {
      pushToast('Timeline is empty — add a clip first', 'info');
      return;
    }
    const safeBase = projectName.replace(/[^a-zA-Z0-9-_ ]/g, '').trim() || 'ShutDaCut-Export';
    const outputPath = await window.shutdacut.pickExportPath(`${safeBase}.mp4`);
    if (!outputPath) return;

    const cfg: ExportConfig = {
      outputPath,
      width,
      height,
      fps,
      preset,
      encoder,
      quality,
      audioVoicePolish,
      audioDuckMusic,
      useInOutRange: hasValidRange && useInOutRange,
      aiEnhance,
    };

    setExporting(true);
    setProgress({ stage: 'preparing', percent: 2, message: 'Preparing Motion Titles & FFmpeg…' });
    let createdTitleFiles: string[] = [];
    try {
      const renderedTitles = await renderTitleOverlaysForExport(payload, cfg, (msg, pct) => {
        setProgress({ stage: 'preparing', percent: pct, message: msg });
      });
      createdTitleFiles = renderedTitles.createdFiles;
      if (Object.keys(renderedTitles.titleOverlayPaths).length > 0) {
        cfg.titleOverlayPaths = renderedTitles.titleOverlayPaths;
      }

      const res = await window.shutdacut.startExport(payload, cfg);
      setExporting(false);
      if (res.ok) {
        pushToast('MP4 exported successfully', 'success');
      } else if (res.error && res.error !== 'Export cancelled') {
        pushToast(`Export failed: ${res.error}`, 'error');
      }
    } finally {
      setExporting(false);
      if (createdTitleFiles.length > 0) {
        window.shutdacut.cleanupTitleOverlays?.(createdTitleFiles).catch(() => {});
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div className="w-full max-w-lg max-h-[90vh] flex flex-col rounded-md bg-carbon-850 border border-[var(--hairline-strong)] shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--hairline)] flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-xs font-bold uppercase tracking-wider text-[#F1F3F5]">Export Master MP4</h2>
            <p className="text-[11px] text-[#636976]">
              Renders from original source footage via local FFmpeg — zero watermark.
            </p>
          </div>
          <button
            onClick={() => !exporting && setExportModalOpen(false)}
            disabled={exporting}
            className="p-1 rounded hover:bg-carbon-750 text-[#9AA0AC] disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto sidebar-scroll p-4 space-y-4">
          <div className="space-y-1.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[#636976]">
              Delivery Preset
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {presetCards.map((p) => (
                <button
                  key={p.id}
                  disabled={exporting}
                  onClick={() => applyPreset(p.id)}
                  className={`p-2 rounded border text-left transition-colors ${
                    preset === p.id
                      ? 'bg-carbon-750 border-signal-500 text-[#F1F3F5]'
                      : 'bg-carbon-900 border-[var(--hairline)] text-[#9AA0AC] hover:border-[var(--hairline-strong)]'
                  }`}
                >
                  <div className="text-[11px] font-semibold">{p.label}</div>
                  <div className="text-[10px] font-mono text-[#636976] mt-0.5">{p.desc}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div className="space-y-1">
              <label className="text-[10px] font-semibold uppercase tracking-wider text-[#636976]">
                Encoder
              </label>
              <select
                disabled={exporting}
                value={encoder}
                onChange={(e) => setEncoder(e.target.value as 'auto' | 'nvenc' | 'x264')}
                className="w-full h-7 px-2 rounded bg-carbon-900 border border-[var(--hairline-strong)] text-xs text-[#F1F3F5] outline-none"
              >
                <option value="auto">Auto ({capabilities.nvencAvailable ? 'NVENC' : 'x264'})</option>
                {capabilities.nvencAvailable && <option value="nvenc">NVIDIA NVENC</option>}
                <option value="x264">libx264 CPU</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-[10px] font-semibold uppercase tracking-wider text-[#636976]">
                Quality
              </label>
              <select
                disabled={exporting}
                value={quality}
                onChange={(e) => setQuality(e.target.value as 'fast' | 'balanced' | 'high')}
                className="w-full h-7 px-2 rounded bg-carbon-900 border border-[var(--hairline-strong)] text-xs text-[#F1F3F5] outline-none"
              >
                <option value="fast">Fast Draft</option>
                <option value="balanced">Balanced</option>
                <option value="high">Master</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-[10px] font-semibold uppercase tracking-wider text-[#636976]">
                Frame Rate
              </label>
              <select
                disabled={exporting}
                value={fps}
                onChange={(e) => setFps(Number(e.target.value))}
                className="w-full h-7 px-2 rounded bg-carbon-900 border border-[var(--hairline-strong)] text-xs text-[#F1F3F5] outline-none"
              >
                <option value={24}>24 fps</option>
                <option value={30}>30 fps</option>
                <option value={60}>60 fps</option>
              </select>
            </div>
          </div>

          <div className="rounded bg-carbon-900 border border-[var(--hairline)] p-3 space-y-2">
            {hasValidRange && (
              <label className="flex items-center justify-between cursor-pointer pb-2 border-b border-[var(--hairline)]">
                <div>
                  <div className="text-xs font-medium text-signal-400">Export Marked In / Out Range Only</div>
                  <div className="text-[10px] font-mono text-[#636976]">
                    {(inPointMs! / 1000).toFixed(2)}s → {(outPointMs! / 1000).toFixed(2)}s
                  </div>
                </div>
                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => setUseInOutRange(!useInOutRange)}
                  className={`pro-switch ${useInOutRange ? 'is-on' : ''}`}
                >
                  <span className="pro-switch-thumb" />
                </button>
              </label>
            )}

            <label className="flex items-center justify-between cursor-pointer">
              <div>
                <div className="text-xs font-medium text-[#F1F3F5]">Auto-Duck Music Track (A2)</div>
                <div className="text-[10px] text-[#636976]">Attenuates music bed beneath dialogue</div>
              </div>
              <button
                type="button"
                disabled={exporting}
                onClick={() => setAudioDuckMusic(!audioDuckMusic)}
                className={`pro-switch ${audioDuckMusic ? 'is-on' : ''}`}
              >
                <span className="pro-switch-thumb" />
              </button>
            </label>

            <label className="flex items-center justify-between cursor-pointer pt-2 border-t border-[var(--hairline)]">
              <div>
                <div className="text-xs font-medium text-[#F1F3F5]">Dialogue Voice Polish (A1)</div>
                <div className="text-[10px] text-[#636976]">FFmpeg highpass + FFT denoise + normalize</div>
              </div>
              <button
                type="button"
                disabled={exporting}
                onClick={() => setAudioVoicePolish(!audioVoicePolish)}
                className={`pro-switch ${audioVoicePolish ? 'is-on' : ''}`}
              >
                <span className="pro-switch-thumb" />
              </button>
            </label>

            {ngxCaps?.available ? (
              <div className="pt-2 border-t border-[var(--hairline)] flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-signal-500">AI GPU Post-Enhance (NGX)</div>
                  <div className="text-[10px] text-[#636976]">
                    Optional Stage 2 RTX VSR / DLSS-FG / DLSS 5 pass
                  </div>
                </div>
                <select
                  disabled={exporting}
                  value={aiEnhance}
                  onChange={(e) => setAiEnhance(e.target.value as ExportAiEnhanceId)}
                  className="h-7 px-2 rounded bg-carbon-850 border border-[var(--hairline-strong)] text-[11px] text-[#F1F3F5] outline-none"
                >
                  <option value="none">Off (Direct NVENC)</option>
                  {ngxCaps.vsrAvailable && <option value="vsr_2x">RTX VSR 2× Upscale</option>}
                  {ngxCaps.vsrAvailable && <option value="vsr_4x">RTX VSR 4× Upscale</option>}
                  {ngxCaps.dlssgAvailable && <option value="dlssg_60">DLSS Frame Gen 60fps</option>}
                  {ngxCaps.dlssgAvailable && <option value="dlssg_120">DLSS Frame Gen 120fps</option>}
                  {ngxCaps.dlssgAvailable && <option value="dlssg_240">DLSS Frame Gen 240fps</option>}
                  {ngxCaps.nrAvailable && <option value="dlss5_natural">DLSS 5 Natural Remaster</option>}
                  {ngxCaps.nrAvailable && <option value="dlss5_cinematic">DLSS 5 Cinematic Remaster</option>}
                </select>
              </div>
            ) : (
              <div className="pt-2 border-t border-[var(--hairline)] flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-[#9AA0AC]">AI GPU Post-Enhance (NGX)</div>
                  <div className="text-[10px] text-[#636976]">
                    Install the optional RTX NGX Pack in Inspector → AI Upscale to unlock Stage 2 GPU upscaling
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded bg-carbon-850 border border-[var(--hairline)] text-[10px] font-mono text-[#636976] shrink-0">
                  Add-on
                </span>
              </div>
            )}
          </div>

          {progress && (
            <div className="rounded bg-carbon-900 border border-[var(--hairline)] p-3 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium flex items-center gap-1.5">
                  {progress.stage === 'done' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  ) : progress.stage === 'error' ? (
                    <X className="w-4 h-4 text-rose-400" />
                  ) : (
                    <Loader2 className="w-4 h-4 animate-spin text-signal-500" />
                  )}
                  <span>{progress.message}</span>
                </span>
                <span className="font-mono text-signal-400 tabular-nums">{progress.percent}%</span>
              </div>
              <div className="h-1.5 rounded bg-carbon-700 overflow-hidden">
                <div
                  className={`h-full transition-all duration-200 ${
                    progress.stage === 'done'
                      ? 'bg-emerald-500'
                      : progress.stage === 'error'
                        ? 'bg-rose-500'
                        : 'bg-signal-500'
                  }`}
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
              {progress.error && (
                <p className="text-[10px] font-mono text-rose-400 break-all">{progress.error}</p>
              )}
              {progress.stage === 'done' && progress.outputPath && (
                <button
                  onClick={() => window.shutdacut?.revealInFolder(progress.outputPath!)}
                  className="flex items-center gap-1.5 text-xs font-semibold text-emerald-400 hover:underline"
                >
                  <FolderOpen className="w-3.5 h-3.5" /> Show MP4 in Explorer
                </button>
              )}
            </div>
          )}
        </div>

        <div className="px-4 py-3 border-t border-[var(--hairline)] bg-carbon-900 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-1.5 text-[11px] font-mono text-[#636976]">
            {capabilities.nvencAvailable ? (
              <Zap className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <Cpu className="w-3.5 h-3.5" />
            )}
            <span>
              {width}×{height} · {fps}fps
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                if (exporting && window.shutdacut) window.shutdacut.cancelExport();
                else setExportModalOpen(false);
              }}
              className="h-7 px-3 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-xs font-medium text-[#F1F3F5]"
            >
              {exporting ? 'Cancel' : 'Close'}
            </button>
            <button
              onClick={handleStartExport}
              disabled={exporting}
              className="h-7 px-4 rounded bg-signal-500 hover:bg-signal-400 disabled:opacity-50 text-[#0C0D0F] text-xs font-bold flex items-center gap-1.5"
            >
              {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              <span>{exporting ? 'Rendering…' : 'Export MP4'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
