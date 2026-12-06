import React from 'react';
import {
  AudioWaveform,
  Coffee,
  FileText,
  HelpCircle,
  Palette,
  Scissors,
  X,
  Zap,
} from 'lucide-react';
import { useEditorStore } from '../store/editorStore';

export const HelpModal: React.FC = () => {
  const { helpModalOpen, setHelpModalOpen } = useEditorStore();
  if (!helpModalOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setHelpModalOpen(false);
      }}
    >
      <div className="w-full max-w-2xl max-h-[84vh] rounded-md bg-carbon-850 border border-[var(--hairline-strong)] shadow-2xl flex flex-col overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--hairline)] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <HelpCircle className="w-4 h-4 text-signal-500" />
            <h2 className="text-xs font-bold uppercase tracking-wider text-[#F1F3F5]">
              ShutDaCut — Quick Guide &amp; Shortcuts
            </h2>
          </div>
          <button
            onClick={() => setHelpModalOpen(false)}
            className="p-1 rounded hover:bg-carbon-750 text-[#9AA0AC]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          {/* 2 Workspace Modes Explained */}
          <div className="space-y-2">
            <div className="text-[10px] font-bold uppercase tracking-wider text-signal-500">
              1. Two Focused Workspaces
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <div className="p-3 rounded bg-carbon-900 border border-[var(--hairline)] space-y-1">
                <div className="font-semibold flex items-center gap-1.5 text-[#F1F3F5]">
                  <Scissors className="w-3.5 h-3.5 text-signal-500" /> Edit
                </div>
                <p className="text-[11px] text-[#9AA0AC] leading-relaxed">
                  Your main cutting &amp; finishing room. Import footage, drag clips to the timeline, slice with Blade (<code>B</code> — click again to deselect), and grade Color, Gradients &amp; Audio EQ right in the Inspector tabs.
                </p>
              </div>
              <div className="p-3 rounded bg-carbon-900 border border-[var(--hairline)] space-y-1">
                <div className="font-semibold flex items-center gap-1.5 text-[#F1F3F5]">
                  <FileText className="w-3.5 h-3.5 text-signal-500" /> Script
                </div>
                <p className="text-[11px] text-[#9AA0AC] leading-relaxed">
                  Descript-style text &amp; lyrics workspace. Use <strong>Groq Whisper</strong> (fast speech or Hindi/Hinglish song lyrics) to auto-place word-synced subtitles on <code>T1</code>, cut filler words, or export <code>.SRT</code>.
                </p>
              </div>
            </div>
          </div>

          {/* Core Tools */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="p-3 rounded bg-carbon-900 border border-[var(--hairline)] space-y-1.5">
              <div className="font-semibold flex items-center gap-1.5 text-[#F1F3F5]">
                <Palette className="w-3.5 h-3.5 text-signal-500" /> 1:1 Color, .CUBE LUTs &amp; Keyframes
              </div>
              <p className="text-[11px] text-[#9AA0AC] leading-relaxed">
                Select a clip for <strong>Keyframes</strong> (click ◆ on Scale, Pos, Rotation, Opacity, Volume), <strong>.CUBE 3D LUTs</strong>, AI Color Palette Match, Blend Modes, and Gradients — all rendered 1:1 in preview and FFmpeg export.
              </p>
            </div>

            <div className="p-3 rounded bg-carbon-900 border border-[var(--hairline)] space-y-1.5">
              <div className="font-semibold flex items-center gap-1.5 text-[#F1F3F5]">
                <AudioWaveform className="w-3.5 h-3.5 text-signal-500" /> Audio Mastering &amp; Silence Cut
              </div>
              <p className="text-[11px] text-[#9AA0AC] leading-relaxed">
                Open the <strong>Audio</strong> tab for Volume, Stereo Pan, 3-Band EQ (Bass/Mid/Treble), De-Noise, Vocal Compressor, Voice Polish, and 1-click FFmpeg <strong>Cut Da Silence</strong>. Drag the white dots on clip corners in the timeline for visual/audio fades.
              </p>
            </div>
          </div>

          {/* Command Bar & Shortcuts */}
          <div className="p-3 rounded bg-carbon-900 border border-[var(--hairline)] space-y-2">
            <div className="font-semibold flex items-center gap-1.5 text-[#F1F3F5]">
              <Zap className="w-3.5 h-3.5 text-signal-500" /> Essential Keyboard Shortcuts
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5 text-[11px] font-mono">
              {[
                ['Space', 'Play / Pause'],
                ['V / B / Y', 'Select / Blade / Slip'],
                ['Q / W', 'Ripple Trim Start / End'],
                ['C', 'Split at Playhead'],
                ['Ctrl+S / Shift+S', 'Save / Save Project As'],
                ['Ctrl+O', 'Open Project'],
                ['Ctrl+Shift+A', 'Extract Audio to Track'],
                ['E', 'Enable / Disable Clip'],
                ['Ctrl+C / X / V', 'Copy / Cut / Paste'],
                ['Ctrl+Shift+C', 'Copy Clip Attributes'],
                ['Ctrl+Alt+V', 'Paste Clip Attributes'],
                ['Shift+Z / = / -', 'Fit / Zoom Frames'],
                ['← / → (Shift)', '1-Frame / 5-Frame Step'],
                ['Shift+D', 'Toggle Cross Dissolve'],
                ['Ctrl+A / Esc', 'Select All / Clear'],
                ['Del', 'Delete Selected'],
                ['N / R', 'Snap / Ripple'],
                ['I / O / M', 'In / Out / Marker'],
                ['Ctrl+K', 'Command Bar'],
                ['Ctrl+E', 'Export MP4'],
              ].map(([k, desc]) => (
                <div key={k} className="flex items-center justify-between gap-2">
                  <span className="text-[#9AA0AC] font-sans truncate">{desc}</span>
                  <kbd className="px-1.5 py-0.5 rounded bg-carbon-800 border border-[var(--hairline-strong)] text-[10px] text-signal-400 shrink-0">
                    {k}
                  </kbd>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="px-4 py-2.5 border-t border-[var(--hairline)] bg-carbon-900 flex items-center justify-between gap-2">
          <a
            href="https://buymeacoffee.com/shubzworld"
            target="_blank"
            rel="noopener noreferrer"
            className="h-7 px-3 rounded bg-[#FFDD00] hover:bg-[#FFD000] text-[#181920] text-[11px] font-bold inline-flex items-center gap-1.5 transition-colors"
            title="Support ShutDaCut development on Buy Me a Coffee"
          >
            <Coffee className="w-3.5 h-3.5" />
            Buy Me a Coffee
          </a>
          <button
            onClick={() => setHelpModalOpen(false)}
            className="h-7 px-4 rounded bg-signal-500 hover:bg-signal-400 text-[#0C0D0F] text-xs font-bold"
          >
            Got It
          </button>
        </div>
      </div>
    </div>
  );
};
