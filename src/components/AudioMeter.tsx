import React, { useEffect, useRef } from 'react';
import { getPlayheadMs } from '../engine/playheadClock';
import { useEditorStore } from '../store/editorStore';

const DB_TICKS = ['0', '-6', '-12', '-24', '-36', '-48'];

/**
 * Zero-rerender live stereo audio VU meter driven directly via DOM refs.
 */
export const AudioMeter: React.FC = () => {
  const barLRef = useRef<HTMLDivElement | null>(null);
  const barRRef = useRef<HTMLDivElement | null>(null);
  const peakLRef = useRef<HTMLDivElement | null>(null);
  const peakRRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let raf = 0;
    let peakL = 0;
    let peakR = 0;
    let smoothL = 0;
    let smoothR = 0;

    const tick = () => {
      const s = useEditorStore.getState();
      const tMs = getPlayheadMs();
      let targetL = 0;
      let targetR = 0;

      if (s.isPlaying) {
        const assetMap = new Map(s.assets.map((a) => [a.id, a]));
        const trackMap = new Map(s.tracks.map((tr) => [tr.id, tr]));
        const anySolo = s.tracks.some((tr) => tr.type !== 'text' && tr.solo);

        for (const clip of s.clips) {
          if (clip.kind === 'text' || clip.kind === 'image' || clip.muted || clip.disabled) continue;
          const tr = trackMap.get(clip.trackId);
          if (!tr || tr.muted) continue;
          if (anySolo && !tr.solo) continue;
          if (tMs < clip.timelineStartMs || tMs >= clip.timelineStartMs + clip.durationMs) continue;
          if (!clip.assetId) continue;
          const asset = assetMap.get(clip.assetId);
          if (!asset || !asset.hasAudio || asset.waveformPeaks.length === 0) continue;

          const localMs = tMs - clip.timelineStartMs;
          const srcMs = clip.sourceStartMs + localMs * clip.speed;
          const idx = Math.min(
            asset.waveformPeaks.length - 1,
            Math.max(0, Math.floor((srcMs / Math.max(1, asset.durationMs)) * asset.waveformPeaks.length))
          );
          const rawPeak = asset.waveformPeaks[idx] || 0;
          let fade = 1;
          if (clip.fadeInMs > 10 && localMs < clip.fadeInMs) fade = Math.min(fade, localMs / clip.fadeInMs);
          if (clip.fadeOutMs > 10 && clip.durationMs - localMs < clip.fadeOutMs) {
            fade = Math.min(fade, (clip.durationMs - localMs) / clip.fadeOutMs);
          }
          const pan = clip.audioFx?.pan || 0;
          const panL = Math.min(1, 1 - pan);
          const panR = Math.min(1, 1 + pan);
          const energy = Math.min(1, rawPeak * clip.volume * fade);
          const jitter = 0.94 + Math.sin(tMs * 0.04) * 0.06;
          targetL = Math.min(1, targetL + energy * panL * jitter);
          targetR = Math.min(1, targetR + energy * panR * (1.88 - jitter));
        }
      }

      smoothL = targetL > smoothL ? smoothL * 0.4 + targetL * 0.6 : smoothL * 0.84;
      smoothR = targetR > smoothR ? smoothR * 0.4 + targetR * 0.6 : smoothR * 0.84;
      peakL = Math.max(smoothL, peakL - 0.007);
      peakR = Math.max(smoothR, peakR - 0.007);

      if (barLRef.current) barLRef.current.style.height = `${Math.round(smoothL * 100)}%`;
      if (barRRef.current) barRRef.current.style.height = `${Math.round(smoothR * 100)}%`;
      if (peakLRef.current) {
        peakLRef.current.style.bottom = `${Math.round(peakL * 100)}%`;
        peakLRef.current.style.opacity = peakL > 0.02 ? '1' : '0';
      }
      if (peakRRef.current) {
        peakRRef.current.style.bottom = `${Math.round(peakR * 100)}%`;
        peakRRef.current.style.opacity = peakR > 0.02 ? '1' : '0';
      }

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className="w-[54px] shrink-0 h-full bg-carbon-900 border-l border-[var(--hairline)] flex flex-col px-1.5 py-2 select-none">
      <div className="text-[9px] font-mono uppercase tracking-wider text-[#636976] text-center mb-1.5">
        dB
      </div>
      <div className="flex-1 flex gap-1 min-h-0">
        <div className="flex-1 flex gap-1 h-full">
          {[
            { bar: barLRef, peak: peakLRef },
            { bar: barRRef, peak: peakRRef },
          ].map((refs, ch) => (
            <div
              key={ch}
              className="flex-1 h-full rounded-[2px] bg-carbon-950 border border-[var(--hairline)] relative overflow-hidden"
            >
              <div
                ref={refs.bar}
                className="absolute inset-x-0 bottom-0"
                style={{
                  height: '0%',
                  background:
                    'linear-gradient(to top, #16A34A 0%, #22C55E 62%, #F28C28 84%, #EF4444 100%)',
                }}
              />
              <div
                ref={refs.peak}
                className="absolute inset-x-0 h-[1.5px] bg-[#F1F3F5]/85 opacity-0"
                style={{ bottom: '0%' }}
              />
            </div>
          ))}
        </div>

        <div className="w-4 flex flex-col justify-between text-[8px] font-mono text-[#636976] text-right tabular-nums leading-none">
          {DB_TICKS.map((t) => (
            <span key={t}>{t}</span>
          ))}
        </div>
      </div>

      <div className="flex justify-around text-[9px] font-mono text-[#636976] mt-1 pr-4">
        <span>L</span>
        <span>R</span>
      </div>
    </div>
  );
};
