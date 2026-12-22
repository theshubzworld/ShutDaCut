import React, { useState } from 'react';
import { Check, ClipboardPaste, X } from 'lucide-react';
import type { PasteAttributesOptions } from '../../shared/types';
import { useEditorStore } from '../store/editorStore';

const ITEMS: Array<{ key: keyof PasteAttributesOptions; label: string; desc: string }> = [
  { key: 'color', label: 'Color Grade, 3D LUT & Wheels', desc: 'Exposure, Look, .CUBE LUT, Lift/Gamma/Gain' },
  { key: 'videoFx', label: 'Video FX Shaders', desc: 'Dream Glow, 35mm Grain, RGB Split, VHS, Blur BG' },
  { key: 'transform', label: 'Transform & Crop', desc: 'Scale, Position, Rotation, Opacity, Blend Mode' },
  { key: 'mask', label: 'Feathered Mask', desc: 'Circle / Rect / Linear mask shape & feather' },
  { key: 'chromaKey', label: 'Chroma & Luma Key', desc: 'Green/Blue screen & black/white BG removal' },
  { key: 'animation', label: 'Animations & Transitions', desc: 'In / Out / Combo animations & Clip Transition' },
  { key: 'audioFx', label: 'Audio FX & Volume', desc: 'Volume, 3-Band EQ, De-Noise, Voice Changer, Fades' },
  { key: 'textStyle', label: 'Title / Caption Style', desc: 'Template, Font, Size, Tracking & Colors' },
];

export const PasteAttributesModal: React.FC = () => {
  const {
    pasteAttributesModalOpen,
    setPasteAttributesModalOpen,
    copiedAttributes,
    clips,
    selectedClipIds,
    selectedClipId,
    pasteClipAttributes,
  } = useEditorStore();

  const [opts, setOpts] = useState<PasteAttributesOptions>({
    color: true,
    videoFx: true,
    transform: false,
    mask: true,
    chromaKey: true,
    animation: true,
    audioFx: true,
    textStyle: true,
  });

  if (!pasteAttributesModalOpen || !copiedAttributes) return null;

  const targetIds = selectedClipIds.length > 0 ? selectedClipIds : selectedClipId ? [selectedClipId] : [];
  const targetClips = clips.filter((c) => targetIds.includes(c.id));
  const targetCount = targetIds.length;
  const isApplicable = (key: keyof PasteAttributesOptions): boolean => {
    if (targetClips.length === 0) return true;
    switch (key) {
      case 'color':
      case 'videoFx':
      case 'mask':
        return targetClips.some((c) => c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment');
      case 'transform':
        return targetClips.some((c) => c.kind !== 'audio');
      case 'chromaKey':
      case 'animation':
        return targetClips.some((c) => c.kind === 'video' || c.kind === 'image');
      case 'audioFx':
        return targetClips.some((c) => c.kind === 'video' || c.kind === 'audio');
      case 'textStyle':
        return targetClips.some((c) => c.kind === 'text');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={() => setPasteAttributesModalOpen(false)}
    >
      <div
        className="w-full max-w-sm rounded-md bg-carbon-850 border border-[var(--hairline-strong)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-2.5 border-b border-[var(--hairline)] flex items-center justify-between">
          <div className="flex items-center gap-2 min-w-0">
            <ClipboardPaste className="w-3.5 h-3.5 text-signal-500 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-xs font-bold uppercase tracking-wider text-[#F1F3F5]">
                Paste Attributes
              </h2>
              <p className="text-[10px] text-[#636976] truncate">
                From “{copiedAttributes.sourceName}” → {targetCount} selected clip{targetCount === 1 ? '' : 's'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setPasteAttributesModalOpen(false)}
            className="p-1 rounded hover:bg-carbon-750 text-[#9AA0AC]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="p-3 space-y-1.5">
          {ITEMS.map((item) => {
            const applicable = isApplicable(item.key);
            const checked = applicable && opts[item.key];
            return (
              <button
                key={item.key}
                type="button"
                disabled={!applicable}
                onClick={() => setOpts((prev) => ({ ...prev, [item.key]: !prev[item.key] }))}
                className={`w-full px-2.5 py-1.5 rounded border text-left flex items-center gap-2.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                  checked
                    ? 'bg-signal-500/12 border-signal-500/50 text-[#F1F3F5]'
                    : 'bg-carbon-900 border-[var(--hairline)] text-[#9AA0AC] hover:text-[#F1F3F5]'
                }`}
              >
                <div
                  className={`w-4 h-4 rounded-sm flex items-center justify-center border shrink-0 ${
                    checked ? 'bg-signal-500 border-signal-400 text-[#0C0D0F]' : 'border-white/25'
                  }`}
                >
                  {checked && <Check className="w-3 h-3 stroke-[3]" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-semibold leading-tight flex items-center justify-between gap-2">
                    <span>{item.label}</span>
                    {!applicable && <span className="text-[8.5px] font-mono text-[#636976]">N/A</span>}
                  </div>
                  <div className="text-[9.5px] text-[#636976] truncate">{item.desc}</div>
                </div>
              </button>
            );
          })}
        </div>

        <div className="px-3 py-2.5 border-t border-[var(--hairline)] flex items-center justify-between gap-2 bg-carbon-900/60">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                setOpts({
                  color: true,
                  videoFx: true,
                  transform: true,
                  mask: true,
                  chromaKey: true,
                  animation: true,
                  audioFx: true,
                  textStyle: true,
                })
              }
              className="text-[10px] text-signal-400 hover:underline"
            >
              All
            </button>
            <span className="text-[#636976]">·</span>
            <button
              type="button"
              onClick={() =>
                setOpts({
                  color: false,
                  videoFx: false,
                  transform: false,
                  mask: false,
                  chromaKey: false,
                  animation: false,
                  audioFx: false,
                  textStyle: false,
                })
              }
              className="text-[10px] text-[#9AA0AC] hover:underline"
            >
              None
            </button>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPasteAttributesModalOpen(false)}
              className="h-7 px-3 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline)] text-[11px] text-[#9AA0AC]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => pasteClipAttributes(opts)}
              className="h-7 px-3.5 rounded bg-signal-500 hover:bg-signal-400 text-[#0C0D0F] text-[11px] font-bold"
            >
              Paste to {targetCount} Clip{targetCount === 1 ? '' : 's'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
