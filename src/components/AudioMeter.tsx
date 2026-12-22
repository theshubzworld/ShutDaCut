import React, { useEffect, useRef } from 'react';
import { evaluateClipVolume } from '../../shared/keyframes';
import {
  readLiveAudioTelemetry,
  resetAudioClipIndicator,
} from '../engine/audioMeterBus';
import { getPlayheadMs } from '../engine/playheadClock';
import { useEditorStore } from '../store/editorStore';

const DB_TICKS = ['0', '-6', '-12', '-24', '-36', '-48'];

function linearToMeterFraction(lin: number): number {
  if (lin <= 0.001) return 0;
  const db = 20 * Math.log10(lin);
  return Math.max(0, Math.min(1, (db + 48) / 48));
}

/**
 * Zero-rerender live stereo VU / LUFS meter with latched red clipping LED
 * driven directly via WebAudio AnalyserNode telemetry (with waveform fallback).
 */
export const AudioMeter: React.FC = () => {
  const barLRef = useRef<HTMLDivElement | null>(null);
  const barRRef = useRef<HTMLDivElement | null>(null);
  const peakLRef = useRef<HTMLDivElement | null>(null);
  const peakRRef = useRef<HTMLDivElement | null>(null);
  const lufsRef = useRef<HTMLDivElement | null>(null);
  const clipLedRef = useRef<HTMLButtonElement | null>(null);
  const fallbackClippedRef = useRef(false);

  const masterAudio = useEditorStore((s) => s.masterAudio);
  const setInspectorTab = useEditorStore((s) => s.setInspectorTab);
  const togglePanel = useEditorStore((s) => s.togglePanel);
  const showInspector = useEditorStore((s) => s.showInspector);

  useEffect(() => {
    let raf = 0;
    let peakL = 0;
    let peakR = 0;
    let smoothL = 0;
    let smoothR = 0;
    let smoothLufs = -60;

    const tick = () => {
      const s = useEditorStore.getState();
      const tMs = getPlayheadMs();
      const live = readLiveAudioTelemetry();
      const useRealAnalyser = live.active && performance.now() - live.updatedAt < 180;

      let targetL = 0;
      let targetR = 0;
      let curLufs = -60;
      let isClipping = live.clipped || fallbackClippedRef.current;

      if (s.isPlaying) {
        if (useRealAnalyser) {
          targetL = linearToMeterFraction(live.peakL);
          targetR = linearToMeterFraction(live.peakR);
          curLufs = live.lufsMomentary;
          if (live.peakL >= 0.99 || live.peakR >= 0.99) isClipping = true;
        } else {
          const assetMap = new Map(s.assets.map((a) => [a.id, a]));
          const trackMap = new Map(s.tracks.map((tr) => [tr.id, tr]));
          const anySolo = s.tracks.some((tr) => tr.type !== 'text' && tr.solo);

          let rawSumL = 0;
          let rawSumR = 0;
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
            const pan = Math.max(-1, Math.min(1, (clip.audioFx?.pan || 0) + (tr.pan || 0)));
            const panL = Math.min(1, 1 - pan);
            const panR = Math.min(1, 1 + pan);
            const dynVol = evaluateClipVolume(clip, tMs);
            const energy = rawPeak * dynVol * (tr.volume ?? 1) * fade;
            const jitter = 0.94 + Math.sin(tMs * 0.04) * 0.06;
            rawSumL += energy * panL * jitter;
            rawSumR += energy * panR * (1.88 - jitter);
          }

          if (rawSumL >= 0.99 || rawSumR >= 0.99) {
            fallbackClippedRef.current = true;
            isClipping = true;
          }
          targetL = linearToMeterFraction(Math.min(1.2, rawSumL));
          targetR = linearToMeterFraction(Math.min(1.2, rawSumR));
          const rmsApprox = (rawSumL + rawSumR) * 0.35;
          curLufs = rmsApprox > 0.001 ? -0.691 + 20 * Math.log10(rmsApprox) : -60;
        }
      } else {
        fallbackClippedRef.current = false;
      }

      smoothL = targetL > smoothL ? smoothL * 0.4 + targetL * 0.6 : smoothL * 0.84;
      smoothR = targetR > smoothR ? smoothR * 0.4 + targetR * 0.6 : smoothR * 0.84;
      peakL = Math.max(smoothL, peakL - 0.007);
      peakR = Math.max(smoothR, peakR - 0.007);
      smoothLufs = s.isPlaying ? smoothLufs * 0.82 + curLufs * 0.18 : -60;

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
      if (lufsRef.current) {
        lufsRef.current.textContent = smoothLufs <= -55 ? '--.-' : `${smoothLufs.toFixed(1)}`;
      }
      if (clipLedRef.current) {
        clipLedRef.current.dataset.clipped = isClipping ? 'true' : 'false';
        clipLedRef.current.style.backgroundColor = isClipping ? '#EF4444' : 'rgba(239,68,68,0.12)';
        clipLedRef.current.style.color = isClipping ? '#FFFFFF' : '#636976';
      }

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const masterActive =
    masterAudio.enabled &&
    (masterAudio.normalizeLufs ||
      masterAudio.truePeakLimiter ||
      Math.abs(masterAudio.eqSubBass) > 0.1 ||
      Math.abs(masterAudio.eqPresence) > 0.1 ||
      Math.abs(masterAudio.eqAir) > 0.1);

  return (
    <div className="w-[62px] shrink-0 h-full bg-carbon-900 border-l border-[var(--hairline)] flex flex-col px-1.5 py-1.5 select-none">
      {/* Latched Red Clipping LED (Click to reset) */}
      <button
        ref={clipLedRef}
        type="button"
        onClick={() => {
          fallbackClippedRef.current = false;
          resetAudioClipIndicator();
        }}
        className="w-full h-4 rounded-[2px] text-[8px] font-mono font-bold tracking-wider border border-[var(--hairline)] mb-1 transition-colors"
        style={{ backgroundColor: 'rgba(239,68,68,0.12)', color: '#636976' }}
        title="Red Clipping Warning LED (triggers >= -0.1 dBFS · Click to reset)"
      >
        CLIP
      </button>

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

        <div className="w-4 flex flex-col justify-between text-[7.5px] font-mono text-[#636976] text-right tabular-nums leading-none">
          {DB_TICKS.map((t) => (
            <span key={t}>{t}</span>
          ))}
        </div>
      </div>

      {/* Live Momentary LUFS Readout */}
      <div className="mt-1 pt-1 border-t border-[var(--hairline)] text-center">
        <div ref={lufsRef} className="text-[9px] font-mono font-semibold text-[#F1F3F5] tabular-nums leading-tight">
          --.-
        </div>
        <div className="text-[7px] font-mono uppercase tracking-wider text-[#636976]">LUFS</div>
      </div>

      {/* Quick Master Mastering Strip Shortcut */}
      <button
        type="button"
        onClick={() => {
          if (!showInspector) togglePanel('inspector');
          setInspectorTab('audio');
        }}
        className={`mt-1 w-full h-4 rounded-[2px] text-[7.5px] font-mono font-semibold border transition-colors ${
          masterActive
            ? 'bg-signal-500/20 border-signal-500/60 text-signal-400'
            : 'bg-carbon-950 border-[var(--hairline)] text-[#636976] hover:text-[#F1F3F5]'
        }`}
        title="Open Master Audio Mastering Strip (-14 LUFS, Limiter, 3-Band Master EQ)"
      >
        {masterAudio.enabled && masterAudio.normalizeLufs ? `${masterAudio.targetLufs}dB` : 'MST'}
      </button>
    </div>
  );
};
