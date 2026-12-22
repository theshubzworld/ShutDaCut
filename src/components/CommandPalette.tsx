import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioWaveform,
  Bookmark,
  Captions,
  Columns2,
  Download,
  FileText,
  Film,
  FolderOpen,
  Palette,
  RefreshCw,
  Scissors,
  Search,
  Sparkles,
  Type,
} from 'lucide-react';
import type { AspectRatioId, ColorLookId } from '../../shared/types';
import { detectSilenceRanges } from '../engine/silenceCut';
import { useEditorStore } from '../store/editorStore';

interface CommandAction {
  id: string;
  label: string;
  hint: string;
  keywords: string;
  icon: React.FC<{ className?: string }>;
  run: () => void | Promise<void>;
}

export const CommandPalette: React.FC = () => {
  const { commandPaletteOpen, setCommandPaletteOpen } = useEditorStore();
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (commandPaletteOpen) {
      setQuery('');
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [commandPaletteOpen]);

  const actions = useMemo<CommandAction[]>(() => {
    const applyLook = (look: ColorLookId, name: string) => {
      const s = useEditorStore.getState();
      const target =
        s.clips.find((c) => c.id === s.selectedClipId && (c.kind === 'video' || c.kind === 'image')) ||
        s.clips.find((c) => c.kind === 'video' || c.kind === 'image');
      if (!target) {
        s.pushToast('Select or add a video clip first', 'info');
        return;
      }
      s.commitHistorySnapshot();
      s.updateClipColor(target.id, { enabled: true, look, intensity: 0.85 });
      s.setInspectorTab('color');
      s.pushToast(`Applied ${name} grade`, 'success');
    };

    const switchRatio = (ar: AspectRatioId) => {
      const s = useEditorStore.getState();
      s.setAspectRatio(ar);
      s.pushToast(`Canvas switched to ${ar}`, 'info');
    };

    return [
      {
        id: 'remove-silence',
        label: 'Remove Silence (Cut Da Silence)',
        hint: 'Auto-cut dead air via FFmpeg',
        keywords: 'silence dead air pauses trim cut audio',
        icon: AudioWaveform,
        run: async () => {
          const s = useEditorStore.getState();
          const target =
            s.clips.find((c) => c.id === s.selectedClipId && (c.kind === 'video' || c.kind === 'audio')) ||
            s.clips.find((c) => c.kind === 'video' || c.kind === 'audio');
          if (!target || !target.assetId) {
            s.pushToast('Add a video or audio clip first', 'info');
            return;
          }
          const asset = s.assets.find((a) => a.id === target.assetId);
          if (!asset || !asset.hasAudio) {
            s.pushToast('Selected clip has no audio stream', 'info');
            return;
          }
          s.pushToast('Scanning waveform for dead air…', 'info');
          const res = window.shutdacut
            ? await window.shutdacut.detectSilence(asset.filePath, {
                thresholdDb: -35,
                minSilenceMs: 550,
                paddingMs: 110,
              })
            : await detectSilenceRanges(asset.previewUrl || asset.mediaUrl, {
                thresholdDb: -35,
                minSilenceMs: 550,
                paddingMs: 110,
              });
          if (res.ranges.length === 0) {
            s.pushToast('No silent stretches detected at -35 dB', 'info');
          } else {
            const removed = s.applySilenceCutsToClip(target.id, res.ranges);
            if (removed <= 0) {
              s.pushToast('No silent stretches fell inside the trimmed clip range', 'info');
            } else {
              s.pushToast(`Removed ${(removed / 1000).toFixed(2)}s across ${res.ranges.length} pauses`, 'success');
            }
          }
        },
      },
      {
        id: 'transcribe',
        label: 'Open Captions & Lyrics Panel',
        hint: 'AI Subtitles, Hindi/Hinglish Song Lyrics, Translate & SRT/LRC',
        keywords: 'script transcript words text edit filler groq lyrics subtitles',
        icon: FileText,
        run: () => {
          useEditorStore.getState().setWorkspaceMode('script');
        },
      },
      {
        id: 'add-captions',
        label: 'Sync Captions from Script to T1',
        hint: 'Places transcript captions on T1',
        keywords: 'captions subtitles text auto',
        icon: Captions,
        run: () => {
          const s = useEditorStore.getState();
          if (s.transcriptWords.length === 0) {
            s.setWorkspaceMode('script');
            s.pushToast('Click Generate Lyrics or Subtitles in Captions & Lyrics first', 'info');
            return;
          }
          s.generateCaptionsFromTranscript();
        },
      },
      {
        id: 'add-adjustment-layer',
        label: 'Add Adjustment Layer',
        hint: 'Grade multiple clips at once on V2/V3',
        keywords: 'adjustment layer color grade lut vignette film grain glow',
        icon: Sparkles,
        run: () => {
          useEditorStore.getState().addAdjustmentLayer();
        },
      },
      {
        id: 'detect-beats',
        label: 'Detect Beats (Auto Markers)',
        hint: 'Place snap-able beat markers along music',
        keywords: 'beat beats rhythm bpm music markers snap sync',
        icon: AudioWaveform,
        run: async () => {
          await useEditorStore.getState().detectBeatsOnClip();
        },
      },
      {
        id: 'add-title',
        label: 'Add Title / Hook Overlay',
        hint: 'Insert on T1 at playhead',
        keywords: 'title text hook overlay caption',
        icon: Type,
        run: () => useEditorStore.getState().addTextClip('New Headline', 'hormozi'),
      },
      {
        id: 'sync-audio-waveform',
        label: 'Sync Selected Clips by Audio Waveform',
        hint: 'Auto-align 2+ takes / music tracks peak-for-peak',
        keywords: 'sync synchronize align audio waveform multicam music beat match',
        icon: AudioWaveform,
        run: () => {
          void useEditorStore.getState().syncSelectedClipsByAudio();
        },
      },
      {
        id: 'extract-audio',
        label: 'Extract Audio from Video Clip',
        hint: 'Shortcut: Ctrl+Shift+A',
        keywords: 'extract detach separate audio voice video track a1',
        icon: AudioWaveform,
        run: () => useEditorStore.getState().extractAudioFromClips(),
      },
      {
        id: 'ripple-trim-start',
        label: 'Ripple Trim Clip Start to Playhead',
        hint: 'Shortcut: Q',
        keywords: 'ripple trim start q cut before playhead',
        icon: Scissors,
        run: () => useEditorStore.getState().rippleTrimStartToPlayhead(),
      },
      {
        id: 'ripple-trim-end',
        label: 'Ripple Trim Clip End to Playhead',
        hint: 'Shortcut: W',
        keywords: 'ripple trim end w cut after playhead',
        icon: Scissors,
        run: () => useEditorStore.getState().rippleTrimEndToPlayhead(),
      },
      {
        id: 'toggle-disable-clip',
        label: 'Enable / Disable Selected Clip(s)',
        hint: 'Shortcut: E',
        keywords: 'disable enable mute hide clip toggle e',
        icon: Film,
        run: () => useEditorStore.getState().toggleSelectedClipsDisabled(),
      },
      {
        id: 'copy-attributes',
        label: 'Copy Clip Attributes (Color / Audio / Transform)',
        hint: 'Shortcut: Ctrl+Shift+C',
        keywords: 'copy attributes grade color eq transform style',
        icon: Palette,
        run: () => useEditorStore.getState().copyClipAttributes(),
      },
      {
        id: 'paste-attributes',
        label: 'Paste Clip Attributes (Selective Checklist…)',
        hint: 'Shortcut: Ctrl+Shift+V',
        keywords: 'paste attributes selective grade color eq transform mask chroma key style',
        icon: Palette,
        run: () => useEditorStore.getState().openPasteAttributesModal(),
      },
      {
        id: 'group-clips',
        label: 'Group Selected Clips Together',
        hint: 'Shortcut: Ctrl+G',
        keywords: 'group link clips lock move together sync',
        icon: Film,
        run: () => useEditorStore.getState().groupSelectedClips(),
      },
      {
        id: 'ungroup-clips',
        label: 'Ungroup Selected Clips',
        hint: 'Shortcut: Ctrl+Shift+G',
        keywords: 'ungroup unlink separate clips',
        icon: Film,
        run: () => useEditorStore.getState().ungroupSelectedClips(),
      },
      {
        id: 'smart-reframe-9-16-blur',
        label: 'Smart Reframe Timeline → 9:16 (Blurred BG)',
        hint: 'Auto-fit landscape clips for Reels & Shorts',
        keywords: 'smart reframe vertical 9:16 reels shorts blur background tiktok',
        icon: Sparkles,
        run: () => useEditorStore.getState().smartReframeProject('9:16', true),
      },
      {
        id: 'smart-reframe-9-16-crop',
        label: 'Smart Reframe Timeline → 9:16 (Fill Crop)',
        hint: 'Edge-to-edge vertical punch-in',
        keywords: 'smart reframe vertical 9:16 crop fill reels shorts',
        icon: Sparkles,
        run: () => useEditorStore.getState().smartReframeProject('9:16', false),
      },
      {
        id: 'link-asset-pack',
        label: 'Link / Change Local Asset Pack Folder…',
        hint: 'Custom .CUBE LUTs, Overlays, Stickers, SFX & Music',
        keywords: 'import assets pack folder luts overlays stickers sfx music fonts link',
        icon: FolderOpen,
        run: async () => {
          const s = useEditorStore.getState();
          if (!window.shutdacut) {
            s.pushToast('Run inside ShutDaCut desktop app to link local asset packs.', 'info');
            return;
          }
          const res = await window.shutdacut.chooseEffectsPackFolder();
          if (res.ok) {
            if (!s.showMediaPool) s.togglePanel('media');
            if (s.workspaceMode !== 'edit') s.setWorkspaceMode('edit');
            window.dispatchEvent(new CustomEvent('shutdacut:open-assets-tab'));
            window.dispatchEvent(new CustomEvent('shutdacut:assets-pack-updated', { detail: res }));
            s.pushToast(
              `Linked asset pack (${res.counts.lut} LUTs, ${res.counts.overlay} overlays, ${res.counts.sticker} stickers, ${res.counts.audio} audio)`,
              'success'
            );
          } else if (res.error && res.error !== 'Cancelled') {
            s.pushToast(res.error, 'error');
          }
        },
      },
      {
        id: 'open-assets-library',
        label: 'Open Assets Library (LUTs, Overlays, Stickers, SFX)',
        hint: 'Jump to the Assets sidebar tab',
        keywords: 'assets pack library luts overlays stickers sfx music custom',
        icon: FolderOpen,
        run: () => {
          const s = useEditorStore.getState();
          if (!s.showMediaPool) s.togglePanel('media');
          if (s.workspaceMode !== 'edit') s.setWorkspaceMode('edit');
          window.dispatchEvent(new CustomEvent('shutdacut:open-assets-tab'));
        },
      },
      {
        id: 'rescan-asset-pack',
        label: 'Rescan Local Asset Pack Folder',
        hint: 'Refresh newly added LUTs, overlays, stickers & audio',
        keywords: 'rescan refresh reload asset pack folder luts overlays stickers sfx',
        icon: RefreshCw,
        run: () => {
          const s = useEditorStore.getState();
          if (!s.showMediaPool) s.togglePanel('media');
          if (s.workspaceMode !== 'edit') s.setWorkspaceMode('edit');
          window.dispatchEvent(new CustomEvent('shutdacut:open-assets-tab'));
          setTimeout(() => {
            window.dispatchEvent(new CustomEvent('shutdacut:assets-pack-rescan'));
          }, 60);
        },
      },
      {
        id: 'open-help-guide',
        label: 'Open How to Use & Studio Workflows Guide',
        hint: 'Shortcut: ?',
        keywords: 'help guide how to use tutorial workflows use cases shortcuts manual',
        icon: FileText,
        run: () => useEditorStore.getState().setHelpModalOpen(true),
      },
      {
        id: 'split-playhead',
        label: 'Split Clip at Playhead',
        hint: 'Shortcut: C',
        keywords: 'split cut slice blade razor',
        icon: Scissors,
        run: () => useEditorStore.getState().splitAtPlayhead(),
      },
      {
        id: 'toggle-before-after',
        label: 'Toggle Before / After Split Wipe',
        hint: 'Compare raw vs graded preview',
        keywords: 'before after compare wipe split color',
        icon: Columns2,
        run: () => {
          const s = useEditorStore.getState();
          s.setBeforeAfterEnabled(!s.beforeAfterEnabled);
        },
      },
      {
        id: 'grade-cinema',
        label: 'Grade: Cinema Look',
        hint: 'High contrast, filmic saturation',
        keywords: 'color grade cinema lut look',
        icon: Palette,
        run: () => applyLook('cinema', 'Cinema'),
      },
      {
        id: 'grade-moody',
        label: 'Grade: Moody Look',
        hint: 'Deep shadows, desaturated tone',
        keywords: 'color grade moody dark look',
        icon: Palette,
        run: () => applyLook('moody', 'Moody'),
      },
      {
        id: 'grade-vivid',
        label: 'Grade: Vivid Creator Look',
        hint: 'Punchy color & contrast',
        keywords: 'color grade vivid bright pop',
        icon: Palette,
        run: () => applyLook('vivid', 'Vivid'),
      },
      {
        id: 'grade-bw',
        label: 'Grade: Monochrome B&W',
        hint: 'Crisp black & white',
        keywords: 'color grade bw monochrome black white',
        icon: Palette,
        run: () => applyLook('bw', 'Monochrome'),
      },
      {
        id: 'add-marker',
        label: 'Add Chapter Marker at Playhead',
        hint: 'Shortcut: M',
        keywords: 'marker chapter pin bookmark',
        icon: Bookmark,
        run: () => useEditorStore.getState().addMarker(),
      },
      {
        id: 'ratio-9-16',
        label: 'Switch Canvas to 9:16 (Reels / Shorts)',
        hint: '1080×1920 vertical',
        keywords: 'aspect ratio vertical reels shorts tiktok 9:16',
        icon: Film,
        run: () => switchRatio('9:16'),
      },
      {
        id: 'ratio-16-9',
        label: 'Switch Canvas to 16:9 (YouTube)',
        hint: '1920×1080 landscape',
        keywords: 'aspect ratio landscape youtube widescreen 16:9',
        icon: Film,
        run: () => switchRatio('16:9'),
      },
      {
        id: 'sample-kit',
        label: 'Load Sample Kit (Video + B-Roll + Beat)',
        hint: 'Synthesizes demo clips via FFmpeg',
        keywords: 'sample demo test footage',
        icon: Sparkles,
        run: async () => {
          if (!window.shutdacut) return;
          const s = useEditorStore.getState();
          s.pushToast('Generating Sample Kit…', 'info');
          const samples = await window.shutdacut.generateSampleMedia();
          s.addAssets(samples);
          const hook = samples.find((m) => m.name.includes('Hook'));
          const broll = samples.find((m) => m.name.includes('Broll'));
          const beat = samples.find((m) => m.kind === 'audio');
          if (hook) s.addAssetToTimeline(hook.id, 'track-v1', 0);
          if (broll) s.addAssetToTimeline(broll.id, 'track-v2', 2400);
          if (beat) s.addAssetToTimeline(beat.id, 'track-a2', 0);
          s.addTextClip('The blend of speed and control.', 'minimal', 400, 2600);
          s.pushToast('Sample Kit ready', 'success');
        },
      },
      {
        id: 'mcp-server-connect',
        label: 'Connect AI Agent (ShutDaCut MCP Server)',
        hint: 'Live localhost bridge · 22 editing, vision & NVENC tools',
        keywords: 'mcp ai agent claude antigravity cursor bridge connect automation',
        icon: Sparkles,
        run: () => useEditorStore.getState().setMcpModalOpen(true),
      },
      {
        id: 'appearance-studio',
        label: 'Open Appearance Studio (8 Design Systems & Icon Packs)',
        hint: 'Nixtio Bento, Liquid Glass, Alabaster, Obsidian & more',
        keywords: 'theme appearance skin design system icons layout glass bento light dark',
        icon: Palette,
        run: () => useEditorStore.getState().setAppearanceModalOpen(true),
      },
      {
        id: 'export',
        label: 'Export MP4 Video',
        hint: 'Shortcut: Ctrl+E',
        keywords: 'export render mp4 nvenc save video',
        icon: Download,
        run: () => useEditorStore.getState().setExportModalOpen(true),
      },
    ];
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) => a.label.toLowerCase().includes(q) || a.keywords.toLowerCase().includes(q) || a.hint.toLowerCase().includes(q)
    );
  }, [actions, query]);

  if (!commandPaletteOpen) return null;

  const execute = (action: CommandAction) => {
    setCommandPaletteOpen(false);
    Promise.resolve(action.run()).catch((err) => {
      useEditorStore.getState().pushToast(`Action failed: ${String(err)}`, 'error');
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[2px] flex items-start justify-center pt-16 px-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setCommandPaletteOpen(false);
      }}
    >
      <div className="w-full max-w-lg rounded-md bg-carbon-850 border border-[var(--hairline-strong)] shadow-2xl overflow-hidden">
        <div className="h-11 px-3 border-b border-[var(--hairline)] flex items-center gap-2.5">
          <Search className="w-4 h-4 text-signal-500 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setCommandPaletteOpen(false);
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIdx((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIdx((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && filtered[activeIdx]) {
                e.preventDefault();
                execute(filtered[activeIdx]);
              }
            }}
            placeholder='Type a command… ("remove silence", "grade cinema", "captions")'
            className="flex-1 bg-transparent text-xs text-[#F1F3F5] placeholder-[#636976] outline-none"
          />
          <kbd className="px-1.5 py-0.5 rounded bg-carbon-800 border border-[var(--hairline)] text-[10px] font-mono text-[#9AA0AC]">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto py-1">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-[#636976]">No matching command</div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const active = idx === activeIdx;
              return (
                <button
                  key={item.id}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => execute(item)}
                  className={`w-full px-3 py-2 flex items-center justify-between gap-3 text-left transition-colors ${
                    active ? 'bg-carbon-750 text-[#F1F3F5]' : 'text-[#9AA0AC]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-signal-500' : 'text-[#636976]'}`} />
                    <span className="text-xs font-medium truncate">{item.label}</span>
                  </span>
                  <span className="text-[10px] font-mono text-[#636976] shrink-0">{item.hint}</span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
