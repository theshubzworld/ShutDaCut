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

  const targetCount = selectedClipIds.length > 0 ? selectedClipIds.length : selectedClipId ? 1 : 0;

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
            const checked = opts[item.key];
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setOpts((prev) => ({ ...prev, [item.key]: !prev[item.key] }))}
                className={`w-full px-2.5 py-1.5 rounded border text-left flex items-center gap-2.5 transition-colors ${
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
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold leading-tight">{item.label}</div>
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
