import React, { useEffect, useMemo, useRef } from 'react';

const STUDIO_WHISPERS = [
  'One cut. Pure precision.',
  'Cut the noise. Keep the magic.',
  'Take a breath. Let’s make cinema.',
  'Warm frames. Sharp cuts. Good vibes.',
  'No watermarks. No rush. Just flow.',
  'Every great story starts with one cut.',
  'Your timeline. Your rules.',
  'Slow down. Trust the cut.',
];

interface StartupSplashProps {
  onComplete: () => void;
  playSound?: boolean;
  /** True once startup background probes (GPU/FFmpeg capabilities) have finished */
  ready?: boolean;
  /** Short hardware/studio status readout shown in the cinema HUD */
  statusLabel?: string;
}

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const easeOutCubic = (t: number) => 1 - Math.pow(1 - clamp(t), 3);
const easeInOutCubic = (t: number) => {
  const c = clamp(t);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
};
const easeOutQuint = (t: number) => 1 - Math.pow(1 - clamp(t), 5);
const easeInOutQuint = (t: number) => {
  const c = clamp(t);
  return c < 0.5 ? 16 * c * c * c * c * c : 1 - Math.pow(-2 * c + 2, 5) / 2;
};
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

function formatSmpte(sec: number): string {
  const clamped = Math.max(0, sec);
  const totalFrames = Math.floor(clamped * 24);
  const ff = totalFrames % 24;
  const totalSec = Math.floor(clamped);
  const ss = totalSec % 60;
  const mm = Math.floor(totalSec / 60) % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `00:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
}

export const StartupSplash: React.FC<StartupSplashProps> = ({
  onComplete,
  playSound = false,
  ready = true,
  statusLabel = 'STUDIO READY',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const doneRef = useRef(false);
  const skipAtRef = useRef<number | null>(null);

  // Keep reactive props in refs so store updates NEVER restart the intro
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  const readyRef = useRef(ready);
  readyRef.current = ready;
  const statusLabelRef = useRef(statusLabel);
  statusLabelRef.current = statusLabel;
  const playSoundRef = useRef(playSound);
  playSoundRef.current = playSound;

  const whisper = useMemo(
    () => STUDIO_WHISPERS[Math.floor(Math.random() * STUDIO_WHISPERS.length)],
    []
  );
  const whisperRef = useRef(whisper);
  whisperRef.current = whisper;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Hardware-decoded cinema video (no crossOrigin on local file:// to avoid Electron CORS blocks)
    const video = document.createElement('video');
    video.src = './intro/shutdacut-intro.mp4';
    video.playsInline = true;
    video.preload = 'auto';
    video.muted = false;
    video.volume = playSoundRef.current ? 0.9 : 0.62;

    let videoReady = false;
    let videoEnded = false;
    let videoEndedAtMs: number | null = null;
    let videoFailed = false;

    const tryPlay = () => {
      const p = video.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          video.muted = true;
          video.play().catch(() => {
            videoFailed = true;
          });
        });
      }
    };

    const onCanPlay = () => {
      videoReady = true;
      if (video.paused && !videoEnded && skipAtRef.current === null) {
        tryPlay();
      }
    };
    const onEnded = () => {
      videoEnded = true;
      videoEndedAtMs = performance.now();
    };
    const onError = () => {
      videoFailed = true;
    };

    video.addEventListener('loadeddata', onCanPlay);
    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('ended', onEnded);
    video.addEventListener('error', onError);
    video.load();
    tryPlay();

    const triggerSkip = () => {
      if (skipAtRef.current === null) {
        skipAtRef.current = performance.now();
        try {
          video.pause();
        } catch {
          // ignore
        }
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        triggerSkip();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    // Offscreen text buffer for crisp metallic specular glint compositing
    const textBuf = document.createElement('canvas');
    const tbCtx = textBuf.getContext('2d');

    // 60fps foreground rain streaks for parallax cinema depth over the 24fps footage
    const fgRain = Array.from({ length: 72 }, (_, i) => ({
      x: ((i * 73 + 17) % 1000) / 1000,
      y: ((i * 197 + 43) % 1000) / 1000,
      len: 22 + (i % 5) * 10,
      spd: 760 + (i % 6) * 140,
      a: 0.06 + (i % 4) * 0.04,
    }));

    // 68 glowing steel-amber sparks & ember trails erupting right off the real golden katana!
    const embers = Array.from({ length: 68 }, (_, i) => {
      const seed = (i * 9301 + 49297) % 233280;
      const rnd = seed / 233280;
      const ang = rnd * Math.PI * 2;
      const speed = 110 + (i % 9) * 58;
      return {
        u: ((i * 37 + 11) % 100) / 100,
        tOff: (i % 8) * 0.028,
        vx: Math.cos(ang) * speed,
        vy: Math.sin(ang) * speed - 65,
        r: 1.4 + (i % 4) * 1.05,
        warm: i % 4 !== 0,
        streak: i % 3 === 0,
      };
    });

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

    const drawVideoCover = () => {
      if (videoReady && !videoFailed && video.videoWidth > 0 && video.videoHeight > 0) {
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        const scale = Math.max(W / vw, H / vh);
        const dw = vw * scale;
        const dh = vh * scale;
        const dx = (W - dw) * 0.5;
        const dy = (H - dh) * 0.5;
        ctx.drawImage(video, dx, dy, dw, dh);
      } else {
        const bg = ctx.createRadialGradient(W * 0.5, H * 0.45, 20, W * 0.5, H * 0.5, W * 0.65);
        bg.addColorStop(0, '#0d1624');
        bg.addColorStop(1, '#040509');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, W, H);
      }
    };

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
      ctx.translate(44 + lerp(0, -4.5, splitAmt), 64 + lerp(0, -3.2, splitAmt));
      ctx.rotate(lerp(0, (-4.2 * Math.PI) / 180, splitAmt));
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
      ctx.translate(84 + lerp(0, 5.2, splitAmt), 64 + lerp(0, 4.0, splitAmt));
      ctx.rotate(lerp(0, (4.2 * Math.PI) / 180, splitAmt));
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

      if (bladeDrop > 0.01) {
        ctx.save();
        ctx.translate(0, lerp(-58, 0, easeOutCubic(bladeDrop)));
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

    const drawT1AWordmark = (t: number, rev: number, cy: number, alpha: number) => {
      if (!tbCtx || rev <= 0.005) return;
      const fs = Math.max(42, Math.min(70, Math.round(W * 0.052)));
      const bw = Math.min(820, W - 48);
      const bh = Math.round(fs * 2.2);
      const pw = Math.round(bw * DPR);
      const ph = Math.round(bh * DPR);
      if (textBuf.width !== pw || textBuf.height !== ph) {
        textBuf.width = pw;
        textBuf.height = ph;
      }
      tbCtx.setTransform(DPR, 0, 0, DPR, 0, 0);
      tbCtx.clearRect(0, 0, bw, bh);

      const bladeDrop = easeOutBack(clamp((t - 3.46) / 0.42));
      const recoil = easeOutCubic(clamp((t - 3.56) / 0.36));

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

      tbCtx.font = fShut;
      let g = tbCtx.createLinearGradient(0, midY - fs / 2, 0, midY + fs / 2);
      g.addColorStop(0, '#FFFFFF');
      g.addColorStop(0.55, '#FAF5EA');
      g.addColorStop(1, '#B8C0CF');
      tbCtx.fillStyle = g;
      tbCtx.fillText('SHUT', sx - recoil * 2.5, midY - recoil * 1.6);

      tbCtx.font = fDa;
      tbCtx.fillStyle = '#DCBE9F';
      tbCtx.fillText('DA', sx + wShut + gap1 - recoil * 2.5, midY - recoil * 1.6);

      const cutX = sx + wShut + gap1 + wDa + bladeGap;
      tbCtx.font = fCut;
      g = tbCtx.createLinearGradient(cutX, midY - fs / 2, cutX + wCut, midY + fs / 2);
      g.addColorStop(0, '#FFE8B0');
      g.addColorStop(0.45, '#F28C28');
      g.addColorStop(1, '#FF5428');
      tbCtx.fillStyle = g;
      tbCtx.fillText('CUT', cutX, midY + recoil * 3);

      // Sweeping metallic specular glint right across the wordmark
      const glintT = clamp((t - 3.74) / 0.8);
      if (glintT > 0 && glintT < 1) {
        tbCtx.save();
        tbCtx.globalCompositeOperation = 'source-atop';
        const gx = lerp(-95, bw + 95, easeInOutCubic(glintT));
        const sg = tbCtx.createLinearGradient(gx - 78, 0, gx + 78, bh);
        sg.addColorStop(0, 'transparent');
        sg.addColorStop(0.5, 'rgba(255,255,255,0.95)');
        sg.addColorStop(1, 'transparent');
        tbCtx.fillStyle = sg;
        tbCtx.fillRect(0, 0, bw, bh);
        tbCtx.restore();
      }

      ctx.save();
      ctx.globalAlpha = rev * alpha;
      ctx.shadowColor = 'rgba(255, 110, 40, 0.62)';
      ctx.shadowBlur = 28;
      ctx.drawImage(textBuf, W / 2 - bw / 2, cy - bh / 2, bw, bh);

      if (bladeDrop > 0.02) {
        const seamX = W / 2 - bw / 2 + sx + wShut + gap1 + wDa + bladeGap * 0.5;
        const sc = fs / 44;
        const dy = lerp(-36 * sc, 0, bladeDrop);
        ctx.save();
        ctx.translate(seamX, cy + 4 + dy);
        ctx.scale(sc, sc);
        ctx.shadowColor = '#FF6B35';
        ctx.shadowBlur = 18;
        ctx.strokeStyle = '#FF6B35';
        ctx.lineWidth = 3.4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(5.5, -24);
        ctx.lineTo(-5.5, 25);
        ctx.stroke();
        ctx.strokeStyle = '#FFE3B0';
        ctx.lineWidth = 1.2;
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

    // Exact diagonal angle of the real golden katana in shutdacut-intro.mp4
    const SLASH_AT = 3.12;
    const getKatanaAngle = () => Math.atan2(0.87 * H, -0.67 * W);

    const drawCameraHud = (t: number, alpha: number, barH: number) => {
      if (alpha <= 0.01) return;
      const padX = Math.max(32, Math.round(W * 0.036));
      const padY = barH + 18;
      const arm = 18;

      ctx.save();
      ctx.globalAlpha = alpha;

      // Crisp cinema camera viewfinder registration corners (Arri / RED monitor aesthetic)
      ctx.strokeStyle = 'rgba(235, 224, 210, 0.42)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(padX, padY + arm); ctx.lineTo(padX, padY); ctx.lineTo(padX + arm, padY);
      ctx.moveTo(W - padX - arm, padY); ctx.lineTo(W - padX, padY); ctx.lineTo(W - padX, padY + arm);
      ctx.moveTo(padX, H - padY - arm); ctx.lineTo(padX, H - padY); ctx.lineTo(padX + arm, H - padY);
      ctx.moveTo(W - padX - arm, H - padY); ctx.lineTo(W - padX, H - padY); ctx.lineTo(W - padX, H - padY - arm);
      ctx.stroke();

      // Top-left pulsing REC + 4K60 D3D11 badge
      const recPulse = 0.55 + 0.45 * Math.sin(t * 7);
      ctx.fillStyle = `rgba(255, 82, 56, ${recPulse})`;
      ctx.beginPath();
      ctx.arc(padX + 14, padY + 14, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = '700 11px "JetBrains Mono", Consolas, monospace';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(245, 238, 228, 0.82)';
      ctx.fillText('REC  ·  4K60  HARDWARE GPU', padX + 25, padY + 14.5);

      // Top-right camera lens telemetry
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(205, 218, 238, 0.68)';
      ctx.fillText('35MM ANAMORPHIC  ·  f/1.4  ·  24FPS', W - padX - 10, padY + 14.5);

      // Live glowing mini-timeline scrubber racing along bottom inside the frame!
      const tlW = Math.min(460, W * 0.42);
      const tlX = W * 0.5 - tlW * 0.5;
      const tlY = H - padY - 14;
      const prog = clamp(t / 4.67);

      // Track rail
      roundRect(ctx, tlX, tlY - 2, tlW, 4, 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.fill();
      // Filled Signal Amber progress playhead bar
      roundRect(ctx, tlX, tlY - 2, tlW * prog, 4, 2);
      const tg = ctx.createLinearGradient(tlX, 0, tlX + tlW, 0);
      tg.addColorStop(0, '#F28C28');
      tg.addColorStop(1, '#FFE4A8');
      ctx.fillStyle = tg;
      ctx.fill();
      // Cut seam diamond marker right at the katana slash timestamp (3.12 / 4.67 = 0.668)!
      const cutX = tlX + tlW * (SLASH_AT / 4.67);
      ctx.fillStyle = t >= SLASH_AT ? '#FFE4A8' : 'rgba(255, 107, 53, 0.85)';
      ctx.beginPath();
      ctx.moveTo(cutX, tlY - 7); ctx.lineTo(cutX + 4.5, tlY); ctx.lineTo(cutX, tlY + 7); ctx.lineTo(cutX - 4.5, tlY);
      ctx.closePath();
      ctx.fill();
      // Live playhead needle
      const phX = tlX + tlW * prog;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(phX, tlY - 9); ctx.lineTo(phX, tlY + 9);
      ctx.stroke();

      ctx.restore();
    };

    const renderSceneHalf = (t: number, exitT: number, isUpperLeft: boolean) => {
      const katanaAng = getKatanaAngle(); // top-right -> bottom-left (~143 deg)
      const nx = -Math.sin(katanaAng);
      const ny = Math.cos(katanaAng);

      // REAL PHYSICAL ANIME/CINEMA SCREEN SHEAR right on katana impact (3.12s -> 3.65s) + full diagonal exit!
      const impactShear =
        t >= SLASH_AT
          ? easeOutQuint(clamp((t - SLASH_AT) / 0.22)) * (1 - easeInOutCubic(clamp((t - 3.62) / 0.6)) * 0.45) * 16
          : 0;
      const exitSlide = easeInOutQuint(exitT) * Math.hypot(W, H) * 0.6;
      const totalSplit = impactShear + exitSlide;

      // Damped kinetic camera recoil right on the katana slash!
      const shakeP = t >= SLASH_AT ? clamp((t - SLASH_AT) / 0.28) : 1;
      const shakeX = t >= SLASH_AT && shakeP < 1 ? Math.sin(shakeP * 38) * (1 - shakeP) * 9 : 0;
      const shakeY = t >= SLASH_AT && shakeP < 1 ? Math.cos(shakeP * 31) * (1 - shakeP) * 6 : 0;

      const isSplitActive = totalSplit > 0.25;
      const dir = isUpperLeft ? -1 : 1;

      ctx.save();
      if (isSplitActive) {
        ctx.translate(nx * totalSplit * dir, ny * totalSplit * dir);
        ctx.save();
        ctx.translate(W * 0.5, H * 0.5);
        ctx.rotate(katanaAng);
        const big = Math.hypot(W, H) * 1.4;
        ctx.beginPath();
        if (isUpperLeft) ctx.rect(-big, 0, big * 2, big);
        else ctx.rect(-big, -big, big * 2, big);
        ctx.restore();
        ctx.clip();
      } else if (!isUpperLeft) {
        ctx.restore();
        return;
      }

      ctx.translate(shakeX, shakeY);

      // 1. Hardware-decoded cinema footage
      drawVideoCover();

      // Subtle opening fade-in from pure black (0.0 -> 0.24s)
      if (t < 0.24) {
        ctx.fillStyle = `rgba(4, 5, 9, ${1 - easeOutCubic(t / 0.24)})`;
        ctx.fillRect(0, 0, W, H);
      }

      // 2. 60fps Foreground Wind-Swept Rain Streaks for silky depth over the 24fps film
      const rainFade = t >= SLASH_AT ? lerp(1, 0.35, clamp((t - SLASH_AT) / 0.9)) : 1;
      ctx.save();
      ctx.strokeStyle = 'rgba(215, 232, 255, 1)';
      ctx.lineWidth = 1.1;
      fgRain.forEach((r) => {
        const rx = ((r.x * W - t * r.spd * 0.24) % (W + 100) + (W + 100)) % (W + 100) - 50;
        const ry = (r.y * H + t * r.spd) % (H + 80);
        ctx.globalAlpha = r.a * rainFade;
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.lineTo(rx - r.len * 0.24, ry + r.len);
        ctx.stroke();
      });
      ctx.restore();

      // Gentle atmospheric vignette
      const vig = ctx.createRadialGradient(W * 0.5, H * 0.48, H * 0.22, W * 0.5, H * 0.5, W * 0.72);
      vig.addColorStop(0, 'transparent');
      vig.addColorStop(1, 'rgba(2, 4, 9, 0.56)');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, W, H);

      // Post-slash dramatic contrast veil so the forged logo pops like a movie title card
      if (t >= SLASH_AT) {
        const dim = easeOutCubic(clamp((t - SLASH_AT) / 0.55)) * 0.36;
        ctx.fillStyle = `rgba(3, 5, 10, ${dim})`;
        ctx.fillRect(0, 0, W, H);
      }

      // 3. 2.39:1 Cinema Letterbox Bars (tucked neatly at top & bottom, gliding off on exit)
      const restBar = Math.max(28, Math.round(H * 0.062));
      const barH = exitT > 0 ? lerp(restBar, 0, easeInOutCubic(exitT)) : restBar;
      if (barH > 0.5) {
        ctx.fillStyle = '#020204';
        ctx.fillRect(-16, -16, W + 32, barH + 16);
        ctx.fillRect(-16, H - barH, W + 32, barH + 16);
      }

      // 4. Glowing molten katana edge along the sheared/splitting cut seam!
      if (isSplitActive && exitT < 0.94) {
        const edgeA = exitT > 0 ? (1 - exitT) * 0.95 : clamp(1 - (t - SLASH_AT) / 1.45, 0.25, 0.95);
        ctx.save();
        ctx.translate(W * 0.5, H * 0.5);
        ctx.rotate(katanaAng);
        const big = Math.hypot(W, H);
        ctx.strokeStyle = `rgba(255, 160, 56, ${edgeA})`;
        ctx.lineWidth = exitT > 0 ? 3.2 : 4.5;
        ctx.shadowColor = '#FF6B28';
        ctx.shadowBlur = 18;
        ctx.beginPath();
        ctx.moveTo(-big, 0);
        ctx.lineTo(big, 0);
        ctx.stroke();
        ctx.restore();
      }

      ctx.restore();
    };

    // Unclipped top-layer VFX (Camera Monitor HUD, Molten Katana Plasma Tear, Sparks, Impact Flash, and Hero Forged Logo!)
    const renderTopVfxAndLogo = (t: number, exitT: number) => {
      const katanaAng = getKatanaAngle();
      const logoFade = exitT > 0 ? 1 - easeInOutCubic(clamp(exitT * 1.45)) : 1;
      const restBar = Math.max(28, Math.round(H * 0.062));
      const barH = exitT > 0 ? lerp(restBar, 0, easeInOutCubic(exitT)) : restBar;

      // Crisp unclipped Cinema Monitor HUD (fades cleanly out on katana impact so it never shears or crowds the logo)
      const hudAlpha =
        easeOutCubic(clamp((t - 0.25) / 0.45)) *
        (t >= SLASH_AT - 0.12 ? 1 - easeOutCubic(clamp((t - (SLASH_AT - 0.12)) / 0.28)) : 1) *
        logoFade;
      drawCameraHud(t, hudAlpha, barH);

      // Quiet bottom-bar SMPTE timecode + real Hardware GPU readiness
      const barHudA = easeOutCubic(clamp((t - 0.25) / 0.45)) * 0.72 * logoFade;
      if (barHudA > 0.01 && barH > 14) {
        const padX = Math.max(32, Math.round(W * 0.036));
        const hudY = H - restBar * 0.5;
        ctx.save();
        ctx.globalAlpha = barHudA;
        ctx.font = '600 11px "JetBrains Mono", Consolas, monospace';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.fillStyle = '#D2C4B2';
        ctx.fillText(`TC  ${formatSmpte(t)}`, padX, hudY);

        const isReady = readyRef.current;
        const label = (isReady ? statusLabelRef.current : 'INITIALIZING STUDIO...').toUpperCase();
        ctx.textAlign = 'right';
        ctx.fillStyle = isReady ? '#A7F3D0' : '#FCD34D';
        ctx.fillText(label, W - padX, hudY);
        const tw = ctx.measureText(label).width;
        ctx.beginPath();
        ctx.arc(W - padX - tw - 10, hudY, 3, 0, Math.PI * 2);
        ctx.fillStyle = isReady ? '#34D399' : '#F59E0B';
        ctx.fill();
        ctx.restore();
      }

      // 1. Crisp 2-frame molten impact flash right at t = SLASH_AT (3.12s)
      const flashP = clamp((t - SLASH_AT) / 0.22);
      if (t >= SLASH_AT && flashP < 1) {
        const fa = Math.sin(flashP * Math.PI) * (1 - flashP * 0.5);
        ctx.fillStyle = `rgba(255, 200, 118, ${0.28 * fa})`;
        ctx.fillRect(0, 0, W, H);
      }

      // 2. Blazing Molten Katana Energy Tear slicing straight across the real golden blade!
      const tearP = clamp((t - (SLASH_AT - 0.04)) / 0.78);
      if (tearP > 0 && tearP < 1) {
        const drawL = easeOutQuint(clamp(tearP / 0.22));
        const fade = 1 - easeInOutCubic(clamp((tearP - 0.22) / 0.78));
        ctx.save();
        ctx.translate(W * 0.5, H * 0.5);
        ctx.rotate(katanaAng);
        const span = Math.hypot(W, H) * 0.62 * drawL;
        // Outer amber plasma glow
        ctx.shadowColor = '#FF6B28';
        ctx.shadowBlur = 34;
        ctx.strokeStyle = `rgba(255, 130, 38, ${0.95 * fade})`;
        ctx.lineWidth = lerp(22, 3, tearP);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-span, 0);
        ctx.lineTo(span, 0);
        ctx.stroke();
        // Razor white-hot steel core
        ctx.strokeStyle = `rgba(255, 250, 232, ${fade})`;
        ctx.lineWidth = lerp(7.5, 1.2, tearP);
        ctx.beginPath();
        ctx.moveTo(-span, 0);
        ctx.lineTo(span, 0);
        ctx.stroke();
        ctx.restore();
      }

      // 3. 68 Glowing Steel-Amber Sparks & Ember Streaks erupting off the blade!
      if (t >= SLASH_AT && t < 4.95 && logoFade > 0.01) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        embers.forEach((e) => {
          const ep = clamp((t - SLASH_AT - e.tOff) / 1.35);
          if (ep > 0 && ep < 1) {
            const bx = lerp(W * 0.80, W * 0.14, e.u);
            const by = lerp(H * 0.06, H * 0.92, e.u);
            const easeP = easeOutQuint(ep);
            const ex = bx + e.vx * easeP;
            const ey = by + e.vy * easeP + ep * ep * 68;
            const a = (1 - ep) * logoFade;
            if (e.streak) {
              const px = bx + e.vx * easeOutQuint(Math.max(0, ep - 0.04));
              const py = by + e.vy * easeOutQuint(Math.max(0, ep - 0.04)) + Math.max(0, ep - 0.04) ** 2 * 68;
              ctx.strokeStyle = e.warm ? `rgba(255, 170, 68, ${a * 0.95})` : `rgba(255, 245, 215, ${a * 0.9})`;
              ctx.lineWidth = e.r * 0.85;
              ctx.lineCap = 'round';
              ctx.beginPath();
              ctx.moveTo(px, py);
              ctx.lineTo(ex, ey);
              ctx.stroke();
            } else {
              ctx.fillStyle = e.warm ? `rgba(255, 178, 78, ${a})` : `rgba(255, 246, 222, ${a})`;
              ctx.beginPath();
              ctx.arc(ex, ey, e.r * (1 - ep * 0.45), 0, Math.PI * 2);
              ctx.fill();
            }
          }
        });
        ctx.restore();
      }

      // 4. FORGED SHUTDACUT HERO LOCKUP emerging cleanly out of the katana slash! (t = 3.26s+)
      const logoRev = easeOutQuint(clamp((t - 3.26) / 0.62));
      const markSplit = easeOutBack(clamp((t - 3.38) / 0.52));
      const wordRev = easeOutQuint(clamp((t - 3.40) / 0.58));

      if (logoRev > 0.005 && logoFade > 0.005) {
        const push = exitT > 0 ? lerp(1, 1.08, easeInOutCubic(exitT)) : 1;
        ctx.save();
        ctx.translate(W * 0.5, H * 0.5);
        ctx.scale(push, push);
        ctx.translate(-W * 0.5, -H * 0.5);

        // Volumetric warm amber studio backlight behind the forged mark
        const breath = 1 + Math.sin(t * 2.5) * 0.06;
        const halo = ctx.createRadialGradient(W * 0.5, H * 0.48, 12, W * 0.5, H * 0.48, W * 0.36);
        halo.addColorStop(0, `rgba(255, 146, 42, ${0.32 * logoRev * breath * logoFade})`);
        halo.addColorStop(0.55, `rgba(20, 50, 82, ${0.14 * logoRev * logoFade})`);
        halo.addColorStop(1, 'transparent');
        ctx.fillStyle = halo;
        ctx.fillRect(0, 0, W, H);

        const markSize = Math.max(96, Math.min(134, Math.round(H * 0.155)));
        const blurPx = Math.max(0, (1 - logoRev) * 7);
        ctx.save();
        if (blurPx > 0.3) ctx.filter = `blur(${blurPx.toFixed(1)}px)`;
        drawBrandMark(
          W * 0.5,
          H * 0.5 - markSize * 0.56,
          lerp(markSize * 0.82, markSize, logoRev),
          clamp(markSplit, 0, 1.14),
          logoRev,
          logoRev * logoFade
        );
        ctx.restore();

        drawT1AWordmark(t, wordRev, H * 0.5 + markSize * 0.42, logoFade);

        // Razor-thin molten amber horizon line
        const lineY = H * 0.5 + markSize * 0.92;
        const lp = easeInOutCubic(clamp((t - 3.68) / 0.62));
        if (lp > 0.01) {
          const half = lerp(0, Math.min(200, W * 0.25), lp);
          const lg = ctx.createLinearGradient(W * 0.5 - half, 0, W * 0.5 + half, 0);
          lg.addColorStop(0, 'transparent');
          lg.addColorStop(0.25, 'rgba(242, 140, 40, 0.82)');
          lg.addColorStop(0.5, '#FFE8BA');
          lg.addColorStop(0.75, 'rgba(242, 140, 40, 0.82)');
          lg.addColorStop(1, 'transparent');
          ctx.fillStyle = lg;
          ctx.fillRect(W * 0.5 - half, lineY, half * 2, 1.8);
        }

        // Studio Whisper
        const qP = easeOutCubic(clamp((t - 3.88) / 0.48));
        if (qP > 0.01) {
          ctx.save();
          ctx.globalAlpha = qP * 0.88 * logoFade;
          ctx.fillStyle = '#EFE3D2';
          ctx.font = `italic 400 ${Math.max(14, Math.min(17, Math.round(W * 0.0125)))}px Georgia, "Times New Roman", serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(whisperRef.current, W * 0.5, lineY + 30 + (1 - qP) * 6);
          ctx.restore();
        }

        ctx.restore();
      }
    };

    const startTs = performance.now();
    const MIN_HOLD_SEC = 5.05;
    const MAX_WAIT_SEC = 6.5;
    const EXIT_DUR_SEC = 0.72;
    let exitStartTs: number | null = null;
    let rafId = 0;

    const frame = (now: number) => {
      let t: number;
      if (videoReady && !videoFailed) {
        if (videoEnded && videoEndedAtMs !== null) {
          const baseDur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 4.667;
          t = baseDur + (now - videoEndedAtMs) / 1000;
        } else {
          t = video.currentTime;
        }
      } else {
        t = (now - startTs) / 1000;
      }

      let exitT = 0;
      if (skipAtRef.current !== null) {
        exitT = clamp((now - skipAtRef.current) / 280);
      } else {
        const wallElapsed = (now - startTs) / 1000;
        if (
          exitStartTs === null &&
          (t >= MIN_HOLD_SEC || wallElapsed >= MAX_WAIT_SEC) &&
          (readyRef.current || wallElapsed >= MAX_WAIT_SEC)
        ) {
          exitStartTs = now;
        }
        if (exitStartTs !== null) {
          exitT = clamp((now - exitStartTs) / (EXIT_DUR_SEC * 1000));
        }
      }

      if (exitT >= 1) {
        if (!doneRef.current) {
          doneRef.current = true;
          try {
            video.pause();
          } catch {
            // ignore
          }
          onCompleteRef.current();
        }
        return;
      }

      ctx.save();
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      ctx.clearRect(0, 0, W, H);

      renderSceneHalf(t, exitT, true);
      renderSceneHalf(t, exitT, false);
      renderTopVfxAndLogo(t, exitT);

      ctx.restore();
      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('keydown', onKeyDown);
      video.removeEventListener('loadeddata', onCanPlay);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('error', onError);
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {
        // ignore
      }
    };
  }, []);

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
