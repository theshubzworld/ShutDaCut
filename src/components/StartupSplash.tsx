import React, { useEffect, useMemo, useRef } from 'react';

const STUDIO_WHISPERS = [
  'Take a breath. Let’s make cinema.',
  'Cut the noise. Keep the magic.',
  'Warm frames. Sharp cuts. Good vibes.',
  'No watermarks. No rush. Just flow.',
  'Chill pace. Cinema grade.',
  'Every great story starts with one cut.',
  'Drop the footage. Find the rhythm.',
  'Your timeline. Your rules.',
  'Slow down. Trust the cut.',
  'Make something worth rewatching.',
];

interface StartupSplashProps {
  onComplete: () => void;
  playSound?: boolean;
}

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const easeOutCubic = (t: number) => 1 - Math.pow(1 - clamp(t), 3);
const easeInOutCubic = (t: number) => {
  const c = clamp(t);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
};
const easeOutQuint = (t: number) => 1 - Math.pow(1 - clamp(t), 5);
const easeOutBack = (t: number) => {
  const c = clamp(t);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(c - 1, 3) + c1 * Math.pow(c - 1, 2);
};

function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rad = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + rad, y);
  c.arcTo(x + w, y, x + w, y + h, rad);
  c.arcTo(x + w, y + h, x, y + h, rad);
  c.arcTo(x, y + h, x, y, rad);
  c.arcTo(x, y, x + w, y, rad);
  c.closePath();
}

function playCinemaSwell() {
  try {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ac = new AC();
    if (ac.state === 'suspended') void ac.resume();
    const now = ac.currentTime;

    const osc1 = ac.createOscillator();
    const osc2 = ac.createOscillator();
    const filter = ac.createBiquadFilter();
    const gain = ac.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(52, now);
    osc1.frequency.exponentialRampToValueAtTime(65, now + 1.3);
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(104, now);
    osc2.frequency.exponentialRampToValueAtTime(130, now + 1.3);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(135, now);
    filter.frequency.exponentialRampToValueAtTime(420, now + 1.0);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.14, now + 0.55);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 2.0);
    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(gain);
    gain.connect(ac.destination);
    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 2.05);
    osc2.stop(now + 2.05);

    const ping = ac.createOscillator();
    const pGain = ac.createGain();
    ping.type = 'sine';
    ping.frequency.setValueAtTime(523.25, now + 0.45);
    pGain.gain.setValueAtTime(0.0001, now + 0.45);
    pGain.gain.linearRampToValueAtTime(0.03, now + 0.52);
    pGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.45);
    ping.connect(pGain);
    pGain.connect(ac.destination);
    ping.start(now + 0.45);
    ping.stop(now + 1.5);
    window.setTimeout(() => {
      ac.close().catch(() => {});
    }, 2300);
  } catch {
    // Ignore autoplay blocks gracefully
  }
}

export const StartupSplash: React.FC<StartupSplashProps> = ({ onComplete, playSound = false }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const doneRef = useRef(false);
  const skipAtRef = useRef<number | null>(null);
  const whisper = useMemo(
    () => STUDIO_WHISPERS[Math.floor(Math.random() * STUDIO_WHISPERS.length)],
    []
  );

  useEffect(() => {
    if (playSound) playCinemaSwell();
  }, [playSound]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const triggerSkip = () => {
      if (skipAtRef.current === null) {
        skipAtRef.current = performance.now();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        triggerSkip();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    // Procedural subtle 35mm grain tile
    const grainCanvas = document.createElement('canvas');
    grainCanvas.width = 96;
    grainCanvas.height = 96;
    const gctx = grainCanvas.getContext('2d');
    if (gctx) {
      const gimg = gctx.createImageData(96, 96);
      for (let i = 0; i < gimg.data.length; i += 4) {
        const v = (Math.sin(i * 12.9898) * 43758.5453) % 1;
        const n = Math.floor(Math.abs(v) * 255);
        gimg.data[i] = n;
        gimg.data[i + 1] = n;
        gimg.data[i + 2] = n;
        gimg.data[i + 3] = 15;
      }
      gctx.putImageData(gimg, 0, 0);
    }

    // Offscreen text buffer for crisp metallic glint compositing
    const textBuf = document.createElement('canvas');
    const tbCtx = textBuf.getContext('2d');

    const motes = Array.from({ length: 36 }, (_, i) => ({
      x: ((i * 59 + 17) % 100) / 100,
      y: ((i * 37 + 11) % 100) / 100,
      r: 1.4 + (i % 5) * 1.5,
      vx: (((i * 31) % 100) / 100 - 0.5) * 22,
      vy: -8 - (i % 5) * 6,
      a: 0.12 + (i % 4) * 0.09,
      cool: i % 4 === 0,
    }));

    let W = window.innerWidth;
    let H = window.innerHeight;
    let DPR = Math.min(2, window.devicePixelRatio || 1);

    const resize = () => {
      W = Math.max(320, window.innerWidth);
      H = Math.max(240, window.innerHeight);
      DPR = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(W * DPR);
      canvas.height = Math.round(H * DPR);
    };
    window.addEventListener('resize', resize);
    resize();

    const drawBrandMark = (
      cx: number,
      cy: number,
      size: number,
      splitAmt: number,
      bladeDrop: number,
      alpha: number
    ) => {
      ctx.save();
      ctx.globalAlpha = clamp(alpha);
      ctx.translate(cx, cy);
      const s = size / 128;
      ctx.scale(s, s);
      ctx.translate(-64, -64);

      // Left ivory film half
      ctx.save();
      ctx.translate(44 + lerp(0, -4, splitAmt), 64 + lerp(0, -3, splitAmt));
      ctx.rotate(lerp(0, (-4 * Math.PI) / 180, splitAmt));
      ctx.translate(-44, -64);
      ctx.beginPath();
      ctx.moveTo(22, 34);
      ctx.lineTo(62, 34);
      ctx.lineTo(52, 98);
      ctx.lineTo(22, 98);
      ctx.quadraticCurveTo(12, 98, 12, 88);
      ctx.lineTo(12, 44);
      ctx.quadraticCurveTo(12, 34, 22, 34);
      ctx.closePath();
      ctx.fillStyle = '#FAF5EA';
      ctx.fill();
      ctx.strokeStyle = '#181920';
      ctx.lineWidth = 6.5;
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.fillStyle = '#181920';
      [45, 61, 77].forEach((py) => {
        roundRect(ctx, 20, py, 9, 8, 2.5);
        ctx.fill();
      });
      roundRect(ctx, 35, 48, 17, 34, 4);
      ctx.fillStyle = '#F28C28';
      ctx.fill();
      ctx.lineWidth = 4.5;
      ctx.stroke();
      ctx.restore();

      // Right charcoal film half
      ctx.save();
      ctx.translate(84 + lerp(0, 5, splitAmt), 64 + lerp(0, 4, splitAmt));
      ctx.rotate(lerp(0, (4 * Math.PI) / 180, splitAmt));
      ctx.translate(-84, -64);
      ctx.beginPath();
      ctx.moveTo(76, 34);
      ctx.lineTo(106, 34);
      ctx.quadraticCurveTo(116, 34, 116, 44);
      ctx.lineTo(116, 88);
      ctx.quadraticCurveTo(116, 98, 106, 98);
      ctx.lineTo(66, 98);
      ctx.closePath();
      ctx.fillStyle = '#2A2D3A';
      ctx.fill();
      ctx.strokeStyle = '#181920';
      ctx.lineWidth = 6.5;
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.fillStyle = '#FAF5EA';
      [45, 61, 77].forEach((py) => {
        roundRect(ctx, 97, py, 9, 8, 2.5);
        ctx.fill();
      });
      ctx.beginPath();
      ctx.moveTo(77, 56);
      ctx.lineTo(91, 65);
      ctx.lineTo(77, 74);
      ctx.closePath();
      ctx.fillStyle = '#FF6B35';
      ctx.fill();
      ctx.strokeStyle = '#FAF5EA';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.restore();

      // Playhead blade + amber cap
      if (bladeDrop > 0.01) {
        ctx.save();
        ctx.translate(0, lerp(-56, 0, easeOutCubic(bladeDrop)));
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(71, 22);
        ctx.lineTo(57, 112);
        ctx.strokeStyle = '#181920';
        ctx.lineWidth = 13;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(71, 22);
        ctx.lineTo(57, 112);
        ctx.strokeStyle = '#FF6B35';
        ctx.lineWidth = 6.5;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(58, 14);
        ctx.lineTo(84, 14);
        ctx.lineTo(80, 28);
        ctx.lineTo(71, 34);
        ctx.lineTo(62, 28);
        ctx.closePath();
        ctx.fillStyle = '#F28C28';
        ctx.fill();
        ctx.strokeStyle = '#181920';
        ctx.lineWidth = 5.5;
        ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    };

    const drawT1AWordmark = (t: number, rev: number, cy: number) => {
      if (!tbCtx) return;
      const fs = Math.max(38, Math.min(62, Math.round(W * 0.046)));
      const bw = Math.min(740, W - 48);
      const bh = Math.round(fs * 2.2);
      const pw = Math.round(bw * DPR);
      const ph = Math.round(bh * DPR);
      if (textBuf.width !== pw || textBuf.height !== ph) {
        textBuf.width = pw;
        textBuf.height = ph;
      }
      tbCtx.setTransform(DPR, 0, 0, DPR, 0, 0);
      tbCtx.clearRect(0, 0, bw, bh);

      const bladeDrop = easeOutBack(clamp((t - 0.46) / 0.42));
      const recoil = easeOutCubic(clamp((t - 0.56) / 0.36));

      const fShut = `900 ${fs}px "Segoe UI", system-ui, sans-serif`;
      const fDa = `300 ${fs}px "Segoe UI", system-ui, sans-serif`;
      const fCut = `900 ${fs}px "Segoe UI", system-ui, sans-serif`;

      tbCtx.font = fShut;
      const wShut = tbCtx.measureText('SHUT').width;
      tbCtx.font = fDa;
      const wDa = tbCtx.measureText('DA').width;
      tbCtx.font = fCut;
      const wCut = tbCtx.measureText('CUT').width;

      const gap1 = Math.round(fs * 0.11);
      const bladeGap = lerp(fs * 0.18, fs * 0.52, recoil);
      const totalW = wShut + gap1 + wDa + bladeGap + wCut;
      const sx = bw / 2 - totalW / 2;
      const midY = bh / 2 + 4;

      tbCtx.textAlign = 'left';
      tbCtx.textBaseline = 'middle';

      // SHUT (sculpted platinum-ivory)
      tbCtx.font = fShut;
      let g = tbCtx.createLinearGradient(0, midY - fs / 2, 0, midY + fs / 2);
      g.addColorStop(0, '#FFFFFF');
      g.addColorStop(0.55, '#FAF5EA');
      g.addColorStop(1, '#AEB5C4');
      tbCtx.fillStyle = g;
      tbCtx.fillText('SHUT', sx - recoil * 2.5, midY - recoil * 1.6);

      // DA (sleek light warm champagne)
      tbCtx.font = fDa;
      tbCtx.fillStyle = '#C4A88B';
      tbCtx.fillText('DA', sx + wShut + gap1 - recoil * 2.5, midY - recoil * 1.6);

      // CUT (molten amber-coral recoiling down-right)
      const cutX = sx + wShut + gap1 + wDa + bladeGap;
      tbCtx.font = fCut;
      g = tbCtx.createLinearGradient(cutX, midY - fs / 2, cutX + wCut, midY + fs / 2);
      g.addColorStop(0, '#FFE09E');
      g.addColorStop(0.45, '#F28C28');
      g.addColorStop(1, '#FF5428');
      tbCtx.fillStyle = g;
      tbCtx.fillText('CUT', cutX, midY + recoil * 3);

      // Sweeping metallic specular glint
      const glintT = clamp((t - 0.65) / 1.05);
      if (glintT > 0 && glintT < 1) {
        tbCtx.save();
        tbCtx.globalCompositeOperation = 'source-atop';
        const gx = lerp(-90, bw + 90, easeInOutCubic(glintT));
        const sg = tbCtx.createLinearGradient(gx - 65, 0, gx + 65, bh);
        sg.addColorStop(0, 'transparent');
        sg.addColorStop(0.5, 'rgba(255,255,255,0.88)');
        sg.addColorStop(1, 'transparent');
        tbCtx.fillStyle = sg;
        tbCtx.fillRect(0, 0, bw, bh);
        tbCtx.restore();
      }

      ctx.save();
      ctx.globalAlpha = rev;
      ctx.shadowColor = 'rgba(255,95,40,0.52)';
      ctx.shadowBlur = 24;
      ctx.drawImage(textBuf, W / 2 - bw / 2, cy - bh / 2, bw, bh);

      // Signature angled playhead blade + Signal Amber cap in the DA / CUT seam
      if (bladeDrop > 0.02) {
        const seamX = W / 2 - bw / 2 + sx + wShut + gap1 + wDa + bladeGap * 0.5;
        const sc = fs / 44;
        const dy = lerp(-36 * sc, 0, bladeDrop);
        ctx.save();
        ctx.translate(seamX, cy + 4 + dy);
        ctx.scale(sc, sc);
        ctx.shadowColor = '#FF6B35';
        ctx.shadowBlur = 16;
        ctx.strokeStyle = '#FF6B35';
        ctx.lineWidth = 3.2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(5.5, -24);
        ctx.lineTo(-5.5, 25);
        ctx.stroke();
        ctx.strokeStyle = '#FFE3B0';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(5.5, -24);
        ctx.lineTo(-5.5, 25);
        ctx.stroke();
        ctx.fillStyle = '#F28C28';
        ctx.beginPath();
        ctx.moveTo(-1, -30);
        ctx.lineTo(12, -30);
        ctx.lineTo(10, -23.5);
        ctx.lineTo(5.5, -19.5);
        ctx.lineTo(1, -23.5);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
    };

    const startTs = performance.now();
    const HOLD_END_SEC = 2.15;
    const EXIT_DUR_SEC = 0.65;
    let rafId = 0;

    const frame = (now: number) => {
      const elapsed = (now - startTs) / 1000;
      let exitT = 0;

      if (skipAtRef.current !== null) {
        exitT = clamp((now - skipAtRef.current) / 320);
      } else if (elapsed > HOLD_END_SEC) {
        exitT = clamp((elapsed - HOLD_END_SEC) / EXIT_DUR_SEC);
      }

      if (exitT >= 1) {
        if (!doneRef.current) {
          doneRef.current = true;
          onComplete();
        }
        return;
      }

      const masterAlpha = 1 - easeInOutCubic(exitT);
      const t = elapsed;

      ctx.save();
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      ctx.clearRect(0, 0, W, H);

      // Background + pure cinema layers fade out cleanly so real Project Hub appears underneath!
      ctx.save();
      ctx.globalAlpha = masterAlpha;

      ctx.fillStyle = '#040407';
      ctx.fillRect(0, 0, W, H);

      // Deep ambient cinema glow
      const glowA = easeOutCubic(t / 0.8);
      const bg = ctx.createRadialGradient(W / 2, H / 2, 12, W / 2, H / 2, W * 0.54);
      bg.addColorStop(0, `rgba(245,128,38,${0.21 * glowA})`);
      bg.addColorStop(0.5, `rgba(28,70,115,${0.08 * glowA})`);
      bg.addColorStop(1, 'transparent');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);

      // Subtle 70mm sprockets drifting quietly at the far outer edges
      const sprA = easeOutCubic(t / 0.55) * 0.12;
      ctx.save();
      ctx.globalAlpha = sprA * masterAlpha;
      ctx.fillStyle = '#F6D8B0';
      const off = (t * 42) % 44;
      for (let y = -44 + off; y < H + 44; y += 44) {
        roundRect(ctx, 18, y, 12, 18, 3);
        ctx.fill();
        roundRect(ctx, W - 30, y, 12, 18, 3);
        ctx.fill();
      }
      ctx.restore();

      // Organic warm Kodak film burn igniting razor anamorphic lens flare
      const burnT = clamp((t - 0.08) / 1.2);
      if (burnT > 0 && burnT < 1) {
        const ba = Math.sin(burnT * Math.PI);
        const bx = lerp(W * 0.06, W * 0.94, easeInOutCubic(burnT));
        const g1 = ctx.createRadialGradient(bx, H * 0.5, 8, bx, H * 0.5, W * 0.36);
        g1.addColorStop(0, `rgba(255,225,155,${0.56 * ba})`);
        g1.addColorStop(0.38, `rgba(242,108,35,${0.36 * ba})`);
        g1.addColorStop(0.75, `rgba(195,38,28,${0.18 * ba})`);
        g1.addColorStop(1, 'transparent');
        ctx.fillStyle = g1;
        ctx.fillRect(0, 0, W, H);

        const fg = ctx.createLinearGradient(bx - 360, 0, bx + 360, 0);
        fg.addColorStop(0, 'transparent');
        fg.addColorStop(0.5, `rgba(255,180,92,${0.92 * ba})`);
        fg.addColorStop(1, 'transparent');
        ctx.fillStyle = fg;
        ctx.fillRect(bx - 360, H / 2 - 2, 720, 4);

        const cx = lerp(W * 0.92, W * 0.08, easeInOutCubic(burnT));
        const cg = ctx.createLinearGradient(cx - 240, 0, cx + 240, 0);
        cg.addColorStop(0, 'transparent');
        cg.addColorStop(0.5, `rgba(110,195,255,${0.26 * ba})`);
        cg.addColorStop(1, 'transparent');
        ctx.fillStyle = cg;
        ctx.fillRect(cx - 240, H / 2 - 52, 480, 2);
      }

      // Floating warm bokeh motes
      motes.forEach((m) => {
        const mx = ((m.x * W + m.vx * t) % W + W) % W;
        const my = ((m.y * H + m.vy * t) % H + H) % H;
        const g = ctx.createRadialGradient(mx, my, 0.2, mx, my, m.r * 2.8);
        g.addColorStop(
          0,
          m.cool
            ? `rgba(125,205,255,${m.a * 0.6 * glowA})`
            : `rgba(255,190,105,${m.a * glowA})`
        );
        g.addColorStop(1, 'transparent');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(mx, my, m.r * 2.8, 0, Math.PI * 2);
        ctx.fill();
      });

      // Hero ShutDaCut Brand Mark + T1-A Playhead Cap Wordmark
      const markSize = Math.max(92, Math.min(126, Math.round(H * 0.145)));
      const rev = easeOutQuint((t - 0.26) / 0.78);
      if (rev > 0) {
        const blurPx = Math.max(0, (1 - rev) * 8);
        ctx.save();
        if (blurPx > 0.3) ctx.filter = `blur(${blurPx.toFixed(1)}px)`;
        drawBrandMark(W / 2, H / 2 - markSize * 0.56, lerp(markSize * 0.84, markSize, rev), rev, rev, rev);
        drawT1AWordmark(t, rev, H / 2 + markSize * 0.42);
        ctx.restore();
      }

      // Thin pure amber light line
      const lineY = H / 2 + markSize * 0.9;
      const lp = easeInOutCubic(clamp((t - 0.55) / 1.1));
      if (lp > 0.01) {
        const half = lerp(0, Math.min(175, W * 0.22), lp);
        const lg = ctx.createLinearGradient(W / 2 - half, 0, W / 2 + half, 0);
        lg.addColorStop(0, 'transparent');
        lg.addColorStop(0.25, 'rgba(242,140,40,0.75)');
        lg.addColorStop(0.5, '#FFE4B5');
        lg.addColorStop(0.75, 'rgba(242,140,40,0.75)');
        lg.addColorStop(1, 'transparent');
        ctx.fillStyle = lg;
        ctx.fillRect(W / 2 - half, lineY, half * 2, 1.5);
      }

      // Rotating chill studio whisper beneath the amber light line
      const qP = easeOutCubic(clamp((t - 0.82) / 0.55));
      if (qP > 0.01) {
        ctx.save();
        ctx.globalAlpha = qP * 0.72 * masterAlpha;
        ctx.fillStyle = '#D7C7B2';
        ctx.font = `italic 400 ${Math.max(13, Math.min(16, Math.round(W * 0.011)))}px Georgia, "Times New Roman", serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(whisper, W / 2, lineY + 28 + (1 - qP) * 6);
        ctx.restore();
      }

      // Subtle 35mm grain
      ctx.save();
      ctx.globalAlpha = 0.34 * masterAlpha;
      const ox = Math.floor((t * 160) % 96);
      const oy = Math.floor((t * 110) % 96);
      for (let x = -ox; x < W; x += 96) {
        for (let y = -oy; y < H; y += 96) {
          ctx.drawImage(grainCanvas, x, y);
        }
      }
      ctx.restore();

      ctx.restore(); // end masterAlpha fade

      // Subtle warm gate glint during exit handoff
      if (exitT > 0) {
        const glint = Math.sin(exitT * Math.PI) * 0.18;
        if (glint > 0.01) {
          ctx.fillStyle = `rgba(255,155,70,${glint})`;
          ctx.fillRect(0, 0, W, H);
        }
      }

      // 2.39:1 Cinema letterbox bars open cleanly on entry, then peel wide open on exit
      const open1 = easeInOutCubic(t / 0.5);
      const restBar = Math.max(36, Math.round(H * 0.075));
      const barH = exitT > 0 ? lerp(restBar, 0, easeInOutCubic(exitT)) : lerp(H * 0.49, restBar, open1);
      if (barH > 0.5) {
        ctx.fillStyle = '#020204';
        ctx.fillRect(0, 0, W, barH);
        ctx.fillRect(0, H - barH, W, barH);
      }

      ctx.restore();
      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onComplete, whisper]);

  return (
    <div
      onClick={() => {
        if (skipAtRef.current === null) skipAtRef.current = performance.now();
      }}
      className="fixed inset-0 z-[100] cursor-pointer select-none"
      title="Click or press Esc to skip intro"
    >
      <canvas ref={canvasRef} className="w-full h-full block" />
    </div>
  );
};
