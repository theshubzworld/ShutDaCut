import React, { useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { ClipColor } from '../../shared/types';

type ScopeMode = 'waveform' | 'parade' | 'histogram';

const ColorWheel: React.FC<{
  label: string;
  r: number;
  g: number;
  b: number;
  onStart: () => void;
  onChange: (r: number, g: number, b: number) => void;
  onReset: () => void;
}> = ({ label, r, g, b, onStart, onChange, onReset }) => {
  const wheelRef = useRef<HTMLDivElement | null>(null);

  // Project RGB offset (-0.5..0.5) to 2D color wheel puck position (-1..1)
  // Aligns clockwise with CSS conic-gradient(from 90deg): Red=0° (right), Yellow=60°, Green=120° (bottom-left), Cyan=180°, Blue=240° (top-left), Magenta=300°
  const px = r - 0.5 * g - 0.5 * b;
  const py = 0.866 * (g - b);
  const clampedMag = Math.min(1, Math.hypot(px, py) * 2.2);
  const angle = Math.atan2(py, px);
  const puckX = Math.cos(angle) * clampedMag * 44; // % radius
  const puckY = Math.sin(angle) * clampedMag * 44;

  const updateFromClient = (clientX: number, clientY: number) => {
    const el = wheelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const dx = (clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
    const dy = (clientY - (rect.top + rect.height / 2)) / (rect.height / 2);
    const dist = Math.min(1, Math.hypot(dx, dy));
    const ang = Math.atan2(dy, dx);
    const ux = Math.cos(ang) * dist;
    const uy = Math.sin(ang) * dist;
    const scale = 0.42;
    const nr = Math.max(-0.5, Math.min(0.5, ux * scale));
    const ng = Math.max(-0.5, Math.min(0.5, (-0.5 * ux + 0.866 * uy) * scale));
    const nb = Math.max(-0.5, Math.min(0.5, (-0.5 * ux - 0.866 * uy) * scale));
    onChange(Number(nr.toFixed(3)), Number(ng.toFixed(3)), Number(nb.toFixed(3)));
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    onStart();
    updateFromClient(e.clientX, e.clientY);
    const onMove = (ev: PointerEvent) => updateFromClient(ev.clientX, ev.clientY);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const isActive = Math.abs(r) > 0.01 || Math.abs(g) > 0.01 || Math.abs(b) > 0.01;

  return (
    <div className="flex flex-col items-center gap-1">
      <div
        ref={wheelRef}
        onPointerDown={handlePointerDown}
        onDoubleClick={onReset}
        title={`${label} Wheel — drag to tint, double-click to reset`}
        className={`relative w-[70px] h-[70px] rounded-full cursor-crosshair select-none border ${
          isActive ? 'border-signal-500/80' : 'border-white/15'
        }`}
        style={{
          background:
            'radial-gradient(circle, rgba(24,26,32,0.92) 0%, rgba(24,26,32,0.45) 48%, rgba(24,26,32,0.12) 100%), conic-gradient(from 90deg, #ef4444, #facc15, #22c55e, #06b6d4, #3b82f6, #ec4899, #ef4444)',
        }}
      >
        <div className="absolute inset-0 rounded-full border border-black/40 pointer-events-none" />
        {/* Center crosshair */}
        <div className="absolute left-1/2 top-1/2 w-2 h-[1px] -ml-1 bg-white/30 pointer-events-none" />
        <div className="absolute left-1/2 top-1/2 h-2 w-[1px] -mt-1 bg-white/30 pointer-events-none" />
        {/* Draggable puck */}
        <div
          className="absolute w-2.5 h-2.5 -ml-[5px] -mt-[5px] rounded-full bg-white border border-black shadow pointer-events-none"
          style={{
            left: `${50 + puckX}%`,
            top: `${50 + puckY}%`,
          }}
        />
      </div>
      <div className="flex items-center gap-1">
        <span className="text-[9.5px] font-semibold text-[#9AA0AC]">{label}</span>
        {isActive && (
          <button
            type="button"
            onClick={onReset}
            className="text-[#636976] hover:text-signal-500"
            title={`Reset ${label}`}
          >
            <RotateCcw className="w-2.5 h-2.5" />
          </button>
        )}
      </div>
    </div>
  );
};

export const ColorScopesPanel: React.FC<{
  color: ClipColor;
  onStart: () => void;
  onChange: (patch: Partial<ClipColor>) => void;
}> = ({ color, onStart, onChange }) => {
  const [mode, setMode] = useState<ScopeMode>('waveform');
  const scopeRef = useRef<HTMLCanvasElement | null>(null);
  const sampleRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!sampleRef.current) {
      const c = document.createElement('canvas');
      c.width = 128;
      c.height = 72;
      sampleRef.current = c;
    }

    let alive = true;
    const drawScope = () => {
      if (!alive) return;
      const scopeCanvas = scopeRef.current;
      const monitor = document.getElementById('shutdacut-monitor-canvas') as HTMLCanvasElement | null;
      const sampler = sampleRef.current;
      if (!scopeCanvas || !monitor || !sampler || monitor.width === 0 || monitor.height === 0) return;

      const sctx = sampler.getContext('2d', { willReadFrequently: true });
      const ctx = scopeCanvas.getContext('2d');
      if (!sctx || !ctx) return;

      const sw = sampler.width;
      const sh = sampler.height;
      sctx.drawImage(monitor, 0, 0, sw, sh);
      const data = sctx.getImageData(0, 0, sw, sh).data;

      const W = scopeCanvas.width;
      const H = scopeCanvas.height;
      ctx.fillStyle = '#090B10';
      ctx.fillRect(0, 0, W, H);

      // Subtle IRE gridlines (0, 25, 50, 75, 100)
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1;
      for (const frac of [0.25, 0.5, 0.75]) {
        const gy = Math.round(H * frac) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(W, gy);
        ctx.stroke();
      }

      if (mode === 'waveform') {
        ctx.fillStyle = 'rgba(242, 168, 72, 0.28)';
        for (let x = 0; x < sw; x++) {
          const dx = Math.floor((x / sw) * W);
          for (let y = 0; y < sh; y++) {
            const off = (y * sw + x) * 4;
            const luma = (0.299 * data[off] + 0.587 * data[off + 1] + 0.114 * data[off + 2]) / 255;
            const dy = Math.round((1 - luma) * (H - 2));
            ctx.fillRect(dx, dy, 2, 1.5);
          }
        }
      } else if (mode === 'parade') {
        const third = W / 3;
        const cols = ['rgba(244,63,94,0.34)', 'rgba(34,197,94,0.34)', 'rgba(56,189,248,0.34)'];
        for (let ch = 0; ch < 3; ch++) {
          ctx.fillStyle = cols[ch];
          const baseX = ch * third;
          for (let x = 0; x < sw; x += 2) {
            const dx = Math.floor(baseX + (x / sw) * (third - 2));
            for (let y = 0; y < sh; y += 2) {
              const off = (y * sw + x) * 4;
              const v = data[off + ch] / 255;
              const dy = Math.round((1 - v) * (H - 2));
              ctx.fillRect(dx, dy, 1.5, 1.5);
            }
          }
        }
      } else {
        // RGB Histogram
        const binsR = new Uint32Array(64);
        const binsG = new Uint32Array(64);
        const binsB = new Uint32Array(64);
        let maxBin = 1;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i] >> 2;
          const g = data[i + 1] >> 2;
          const b = data[i + 2] >> 2;
          if (++binsR[r] > maxBin) maxBin = binsR[r];
          if (++binsG[g] > maxBin) maxBin = binsG[g];
          if (++binsB[b] > maxBin) maxBin = binsB[b];
        }
        const drawHist = (bins: Uint32Array, fill: string) => {
          ctx.fillStyle = fill;
          ctx.beginPath();
          ctx.moveTo(0, H);
          for (let i = 0; i < 64; i++) {
            const x = (i / 63) * W;
            const h = Math.min(1, bins[i] / (maxBin * 0.7)) * (H - 4);
            ctx.lineTo(x, H - h);
          }
          ctx.lineTo(W, H);
          ctx.closePath();
          ctx.fill();
        };
        ctx.globalCompositeOperation = 'lighter';
        drawHist(binsR, 'rgba(239, 68, 68, 0.45)');
        drawHist(binsG, 'rgba(34, 197, 94, 0.45)');
        drawHist(binsB, 'rgba(59, 130, 246, 0.45)');
        ctx.globalCompositeOperation = 'source-over';
      }
    };

    drawScope();
    const timer = setInterval(drawScope, 150);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [mode]);

  return (
    <div className="space-y-2.5">
      {/* Live Video Scopes */}
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <span className="text-[9.5px] font-semibold uppercase tracking-wider text-[#636976]">
            Live Scope
          </span>
          <div className="flex items-center gap-0.5 bg-carbon-900 p-0.5 rounded border border-[var(--hairline)]">
            {(
              [
                { id: 'waveform', label: 'Wave' },
                { id: 'parade', label: 'Parade' },
                { id: 'histogram', label: 'Hist' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setMode(tab.id)}
                className={`px-1.5 py-0.5 rounded text-[9px] font-semibold transition-colors ${
                  mode === tab.id
                    ? 'bg-signal-500 text-[#0C0D0F]'
                    : 'text-[#9AA0AC] hover:text-[#F1F3F5]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
        <canvas
          ref={scopeRef}
          width={260}
          height={82}
          className="w-full h-[82px] rounded bg-[#090B10] border border-[var(--hairline)] block"
        />
      </div>

      {/* 3-Way Color Wheels (Lift / Gamma / Gain) */}
      <div className="pt-1 border-t border-[var(--hairline)]">
        <div className="flex items-center justify-between mb-2">
          <span className="text-[9.5px] font-semibold uppercase tracking-wider text-[#636976]">
            3-Way Color Wheels
          </span>
          <button
            type="button"
            onClick={() => {
              onStart();
              onChange({
                liftR: 0, liftG: 0, liftB: 0,
                gammaR: 0, gammaG: 0, gammaB: 0,
                gainR: 0, gainG: 0, gainB: 0,
              });
            }}
            className="text-[9.5px] text-[#636976] hover:text-signal-500 flex items-center gap-0.5"
            title="Reset all 3 color wheels"
          >
            <RotateCcw className="w-2.5 h-2.5" /> Reset
          </button>
        </div>
        <div className="grid grid-cols-3 gap-1">
          <ColorWheel
            label="Shadows"
            r={color.liftR || 0}
            g={color.liftG || 0}
            b={color.liftB || 0}
            onStart={onStart}
            onChange={(liftR, liftG, liftB) => onChange({ liftR, liftG, liftB })}
            onReset={() => {
              onStart();
              onChange({ liftR: 0, liftG: 0, liftB: 0 });
            }}
          />
          <ColorWheel
            label="Midtones"
            r={color.gammaR || 0}
            g={color.gammaG || 0}
            b={color.gammaB || 0}
            onStart={onStart}
            onChange={(gammaR, gammaG, gammaB) => onChange({ gammaR, gammaG, gammaB })}
            onReset={() => {
              onStart();
              onChange({ gammaR: 0, gammaG: 0, gammaB: 0 });
            }}
          />
          <ColorWheel
            label="Highlights"
            r={color.gainR || 0}
            g={color.gainG || 0}
            b={color.gainB || 0}
            onStart={onStart}
            onChange={(gainR, gainG, gainB) => onChange({ gainR, gainG, gainB })}
            onReset={() => {
              onStart();
              onChange({ gainR: 0, gainG: 0, gainB: 0 });
            }}
          />
        </div>
      </div>
    </div>
  );
};
