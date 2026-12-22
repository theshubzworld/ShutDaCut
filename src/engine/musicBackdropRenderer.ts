import { getMusicTheme } from '../../shared/musicThemes';
import type { ClipBackdropConfig } from '../../shared/types';

function hexToRgb(hex: string): [number, number, number] {
  const clean = (hex || '#1E1148').replace('#', '').trim();
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }
  return [30, 17, 72];
}

function rgba(rgb: [number, number, number], a: number): string {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
}

// Deterministic pseudo-random helper (0..1) so Preview & Export match identically
function hash01(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

export interface BackdropAudioInput {
  energy: number; // 0..1
  bands: number[]; // 32 values in 0..1
}

/**
 * Renders one frame of any of the 8 procedural Animated Music Backdrops at 60fps.
 * Uses pure periodic trig functions over `loopPeriodSec = 8` when `!audioReactive`
 * so non-reactive exports can bake a single seamless 8-second loop!
 */
export function drawMusicBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  cfg: ClipBackdropConfig,
  localTimeSec: number,
  audio: BackdropAudioInput,
  coverImage?: HTMLImageElement | HTMLCanvasElement | null
): void {
  const theme = getMusicTheme(cfg.themeId);
  const speed = Math.max(0.25, Math.min(2.5, cfg.speed || theme.defaultSpeed));
  const intensity = Math.max(0.2, Math.min(1.6, cfg.intensity ?? theme.defaultIntensity));
  const dim = Math.max(0, Math.min(0.75, cfg.dimForLyrics ?? theme.defaultDimForLyrics));
  const reactive = cfg.audioReactive !== false;
  const pulse = reactive ? Math.min(1, audio.energy * 1.25) : 0;

  const pRgb = hexToRgb(cfg.primaryColor);
  const sRgb = hexToRgb(cfg.secondaryColor);
  const aRgb = hexToRgb(cfg.accentColor);

  // Use exact 8s base angular frequency so t=0 and t=8/speed match seamlessly
  const tau = Math.PI * 2;
  const phase = (localTimeSec * speed / 8) * tau;
  const minDim = Math.min(w, h);
  const maxDim = Math.max(w, h);

  ctx.save();

  // Base dark backdrop fill
  const baseGrad = ctx.createLinearGradient(0, 0, w * 0.4, h);
  baseGrad.addColorStop(0, rgba(pRgb, 1));
  baseGrad.addColorStop(1, `rgb(${Math.max(4, pRgb[0] >> 1)},${Math.max(4, pRgb[1] >> 1)},${Math.max(6, pRgb[2] >> 1)})`);
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, w, h);

  switch (cfg.themeId) {
    case 'apple_aurora': {
      // Silky Apple Music liquid multi-orb color mesh
      const orbs = [
        { cx: 0.25 + 0.22 * Math.cos(phase), cy: 0.28 + 0.18 * Math.sin(phase), r: 0.62, rgb: sRgb, a: 0.72 },
        { cx: 0.75 + 0.2 * Math.sin(phase + 1.4), cy: 0.72 + 0.18 * Math.cos(phase + 0.8), r: 0.64, rgb: aRgb, a: 0.62 },
        { cx: 0.52 + 0.26 * Math.cos(phase * 2 + 2.3), cy: 0.45 + 0.24 * Math.sin(phase + 2.1), r: 0.54, rgb: sRgb, a: 0.48 },
        { cx: 0.18 + 0.24 * Math.sin(phase + 3.7), cy: 0.78 + 0.16 * Math.cos(phase * 2), r: 0.52, rgb: aRgb, a: 0.45 },
      ];
      ctx.globalCompositeOperation = 'screen';
      for (const orb of orbs) {
        const ox = orb.cx * w;
        const oy = orb.cy * h;
        const rad = maxDim * orb.r * (0.94 + pulse * 0.18 * intensity);
        const g = ctx.createRadialGradient(ox, oy, 0, ox, oy, rad);
        g.addColorStop(0, rgba(orb.rgb, Math.min(0.95, orb.a * intensity * (0.9 + pulse * 0.25))));
        g.addColorStop(0.55, rgba(orb.rgb, orb.a * 0.32 * intensity));
        g.addColorStop(1, rgba(orb.rgb, 0));
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }
      ctx.globalCompositeOperation = 'source-over';
      // Subtle silk sheen band
      const sheenY = h * (0.48 + 0.12 * Math.sin(phase));
      const sheen = ctx.createRadialGradient(w * 0.5, sheenY, minDim * 0.05, w * 0.5, sheenY, maxDim * 0.7);
      sheen.addColorStop(0, rgba(aRgb, 0.14 * intensity * (1 + pulse * 0.5)));
      sheen.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = sheen;
      ctx.fillRect(0, 0, w, h);
      break;
    }

    case 'spotify_vinyl': {
      // Blurred drifting cover-art canvas (or rich dual-color aurora fallback) + spinning vinyl record
      if (coverImage) {
        const imgW = coverImage instanceof HTMLImageElement ? coverImage.naturalWidth : coverImage.width;
        const imgH = coverImage instanceof HTMLImageElement ? coverImage.naturalHeight : coverImage.height;
        if (imgW > 0 && imgH > 0) {
          ctx.save();
          const driftX = Math.cos(phase) * w * 0.04;
          const driftY = Math.sin(phase) * h * 0.04;
          const scale = Math.max(w / imgW, h / imgH) * (1.28 + pulse * 0.05);
          ctx.filter = `blur(${Math.round(minDim * 0.055)}px) saturate(1.35) brightness(0.68)`;
          ctx.translate(w / 2 + driftX, h / 2 + driftY);
          ctx.drawImage(coverImage, (-imgW * scale) / 2, (-imgH * scale) / 2, imgW * scale, imgH * scale);
          ctx.filter = 'none';
          ctx.restore();
        }
      } else {
        ctx.globalCompositeOperation = 'screen';
        const g1 = ctx.createRadialGradient(w * (0.3 + 0.14 * Math.cos(phase)), h * 0.3, 0, w * 0.3, h * 0.3, maxDim * 0.72);
        g1.addColorStop(0, rgba(sRgb, 0.72 * intensity));
        g1.addColorStop(1, rgba(sRgb, 0));
        ctx.fillStyle = g1;
        ctx.fillRect(0, 0, w, h);
        const g2 = ctx.createRadialGradient(w * (0.72 + 0.12 * Math.sin(phase)), h * 0.72, 0, w * 0.7, h * 0.7, maxDim * 0.65);
        g2.addColorStop(0, rgba(aRgb, 0.52 * intensity));
        g2.addColorStop(1, rgba(aRgb, 0));
        ctx.fillStyle = g2;
        ctx.fillRect(0, 0, w, h);
        ctx.globalCompositeOperation = 'source-over';
      }

      // Centered spinning vinyl disc in upper-middle so lower third stays open for lyrics
      const discCx = w * 0.5;
      const discCy = h < w ? h * 0.44 : h * 0.38;
      const discR = minDim * (h < w ? 0.31 : 0.34) * (1 + pulse * 0.055 * intensity);

      // Soft ambient halo behind vinyl
      const halo = ctx.createRadialGradient(discCx, discCy, discR * 0.75, discCx, discCy, discR * 1.55);
      halo.addColorStop(0, rgba(aRgb, (0.38 + pulse * 0.32) * intensity));
      halo.addColorStop(1, rgba(aRgb, 0));
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(discCx, discCy, discR * 1.55, 0, tau);
      ctx.fill();

      // Vinyl body + grooves
      ctx.save();
      ctx.translate(discCx, discCy);
      if (cfg.vinylSpin !== false) {
        ctx.rotate(phase * 2);
      }

      // Drop shadow
      ctx.shadowColor = 'rgba(0,0,0,0.65)';
      ctx.shadowBlur = discR * 0.25;
      ctx.fillStyle = '#0D0E12';
      ctx.beginPath();
      ctx.arc(0, 0, discR, 0, tau);
      ctx.fill();
      ctx.shadowBlur = 0;

      // Subtle vinyl grooves
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.lineWidth = Math.max(1, minDim * 0.0018);
      for (let r = 0.44; r <= 0.94; r += 0.055) {
        ctx.beginPath();
        ctx.arc(0, 0, discR * r, 0, tau);
        ctx.stroke();
      }

      // Specular light sheen wedge across vinyl
      const sheenGrad = ctx.createLinearGradient(-discR, -discR, discR, discR);
      sheenGrad.addColorStop(0, 'rgba(255,255,255,0)');
      sheenGrad.addColorStop(0.42, 'rgba(255,255,255,0.09)');
      sheenGrad.addColorStop(0.5, 'rgba(255,255,255,0.16)');
      sheenGrad.addColorStop(0.58, 'rgba(255,255,255,0.04)');
      sheenGrad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = sheenGrad;
      ctx.beginPath();
      ctx.arc(0, 0, discR * 0.98, 0, tau);
      ctx.fill();

      // Center label (uses coverImage clipped to circle if provided!)
      const lblR = discR * 0.38;
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, lblR, 0, tau);
      ctx.clip();
      if (coverImage) {
        const imgW = coverImage instanceof HTMLImageElement ? coverImage.naturalWidth : coverImage.width;
        const imgH = coverImage instanceof HTMLImageElement ? coverImage.naturalHeight : coverImage.height;
        const sc = Math.max((lblR * 2) / Math.max(1, imgW), (lblR * 2) / Math.max(1, imgH));
        ctx.drawImage(coverImage, (-imgW * sc) / 2, (-imgH * sc) / 2, imgW * sc, imgH * sc);
      } else {
        const lblGrad = ctx.createLinearGradient(-lblR, -lblR, lblR, lblR);
        lblGrad.addColorStop(0, cfg.accentColor);
        lblGrad.addColorStop(1, cfg.secondaryColor);
        ctx.fillStyle = lblGrad;
        ctx.fillRect(-lblR, -lblR, lblR * 2, lblR * 2);
      }
      ctx.restore();

      // Label rim & spindle hole
      ctx.strokeStyle = rgba(aRgb, 0.75);
      ctx.lineWidth = Math.max(1.5, discR * 0.014);
      ctx.beginPath();
      ctx.arc(0, 0, lblR, 0, tau);
      ctx.stroke();

      ctx.fillStyle = '#090A0D';
      ctx.beginPath();
      ctx.arc(0, 0, discR * 0.055, 0, tau);
      ctx.fill();
      ctx.restore();
      break;
    }

    case 'golden_bokeh': {
      // Warm cinematic glow + 26 soft out-of-focus bokeh circles + drifting golden dust motes
      const warmBg = ctx.createRadialGradient(w * 0.5, h * 0.45, 0, w * 0.5, h * 0.5, maxDim * 0.85);
      warmBg.addColorStop(0, rgba(sRgb, 0.55 * intensity));
      warmBg.addColorStop(1, rgba(pRgb, 0.95));
      ctx.fillStyle = warmBg;
      ctx.fillRect(0, 0, w, h);

      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < 24; i++) {
        const bx0 = hash01(i * 3.1 + 1);
        const by0 = hash01(i * 5.7 + 2);
        const sz = 0.035 + hash01(i * 7.3 + 4) * 0.11;
        const freq = i % 3 === 0 ? 1 : i % 3 === 1 ? 2 : 1;
        const bx = ((bx0 + 0.06 * Math.sin(phase * freq + i)) % 1 + 1) % 1;
        const by = ((by0 - (localTimeSec * speed * (0.025 + hash01(i * 2.9) * 0.025))) % 1 + 1) % 1;
        const rad = minDim * sz * (0.95 + pulse * 0.16 * intensity);
        const shimmer = 0.55 + 0.45 * Math.sin(phase * 2 + i * 1.9);
        const rgb = i % 3 === 0 ? sRgb : aRgb;
        const alpha = (0.14 + 0.24 * shimmer) * intensity;

        const g = ctx.createRadialGradient(bx * w, by * h, rad * 0.12, bx * w, by * h, rad);
        g.addColorStop(0, rgba(rgb, alpha * 0.7));
        g.addColorStop(0.75, rgba(rgb, alpha));
        g.addColorStop(1, rgba(rgb, 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(bx * w, by * h, rad, 0, tau);
        ctx.fill();
      }

      // Fine floating golden dust motes
      for (let i = 0; i < 42; i++) {
        const dx0 = hash01(i * 11.3 + 19);
        const dy0 = hash01(i * 17.7 + 31);
        const px = ((dx0 + 0.03 * Math.cos(phase + i * 2.3)) % 1 + 1) % 1;
        const py = ((dy0 - localTimeSec * speed * (0.04 + (i % 5) * 0.012)) % 1 + 1) % 1;
        const r = Math.max(1.2, minDim * (0.002 + hash01(i * 4.1) * 0.0035));
        const a = (0.35 + 0.5 * Math.abs(Math.sin(phase * 2 + i))) * Math.min(1, intensity);
        ctx.fillStyle = rgba(aRgb, a);
        ctx.beginPath();
        ctx.arc(px * w, py * h, r, 0, tau);
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
      break;
    }

    case 'bass_halo': {
      // Audio-reactive circular spectrum halo + pulsing stage bloom + bottom mirrored bars
      const cx = w * 0.5;
      const cy = h < w ? h * 0.46 : h * 0.39;
      const baseR = minDim * (h < w ? 0.22 : 0.25) * (1 + pulse * 0.09 * intensity);

      ctx.globalCompositeOperation = 'screen';
      const stageGlow = ctx.createRadialGradient(cx, cy, baseR * 0.2, cx, cy, maxDim * 0.65);
      stageGlow.addColorStop(0, rgba(sRgb, (0.42 + pulse * 0.35) * intensity));
      stageGlow.addColorStop(0.45, rgba(aRgb, (0.16 + pulse * 0.2) * intensity));
      stageGlow.addColorStop(1, rgba(pRgb, 0));
      ctx.fillStyle = stageGlow;
      ctx.fillRect(0, 0, w, h);

      // 64 radial mirrored spectrum bars
      const bars = 64;
      const maxBarLen = minDim * 0.19 * intensity;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.lineCap = 'round';
      for (let i = 0; i < bars; i++) {
        const ang = (i / bars) * tau - Math.PI / 2;
        // Mirror around vertical axis for symmetrical NCS / Trap Nation aesthetics
        const mirrorIdx = i < bars / 2 ? i : bars - 1 - i;
        const bandVal = reactive
          ? audio.bands[mirrorIdx % audio.bands.length] ?? pulse
          : 0.28 + 0.22 * Math.sin(phase * 2 + mirrorIdx * 0.45) + 0.14 * Math.cos(phase * 3 - mirrorIdx * 0.3);
        const len = Math.max(minDim * 0.012, bandVal * maxBarLen);
        const x1 = Math.cos(ang) * baseR;
        const y1 = Math.sin(ang) * baseR;
        const x2 = Math.cos(ang) * (baseR + len);
        const y2 = Math.sin(ang) * (baseR + len);

        const mix = mirrorIdx / (bars / 2);
        const barRgb: [number, number, number] = [
          Math.round(sRgb[0] * (1 - mix) + aRgb[0] * mix),
          Math.round(sRgb[1] * (1 - mix) + aRgb[1] * mix),
          Math.round(sRgb[2] * (1 - mix) + aRgb[2] * mix),
        ];
        ctx.strokeStyle = rgba(barRgb, 0.72 + bandVal * 0.28);
        ctx.lineWidth = Math.max(2, (tau * baseR) / (bars * 2.1));
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }

      // Glowing inner ring
      ctx.strokeStyle = rgba(aRgb, 0.85);
      ctx.lineWidth = Math.max(2.5, minDim * 0.0055);
      ctx.shadowColor = cfg.accentColor;
      ctx.shadowBlur = minDim * 0.03 * (1 + pulse);
      ctx.beginPath();
      ctx.arc(0, 0, baseR * 0.96, 0, tau);
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.restore();

      // Subtle bottom equalizer ribbon
      const eqCount = 32;
      const eqW = w * 0.76;
      const eqLeft = (w - eqW) / 2;
      const eqBaseY = h * 0.94;
      const step = eqW / eqCount;
      for (let i = 0; i < eqCount; i++) {
        const v = reactive
          ? audio.bands[i] ?? pulse
          : 0.25 + 0.2 * Math.sin(phase * 2 + i * 0.5);
        const bh = Math.max(4, v * h * 0.08 * intensity);
        ctx.fillStyle = rgba(i % 2 === 0 ? aRgb : sRgb, 0.35 + v * 0.45);
        ctx.fillRect(eqLeft + i * step + step * 0.2, eqBaseY - bh, Math.max(2, step * 0.6), bh);
      }
      ctx.globalCompositeOperation = 'source-over';
      break;
    }

    case 'rainy_night': {
      // Soft blurred neon city bokeh behind falling diagonal rain streaks
      ctx.globalCompositeOperation = 'screen';
      const cityLights = [
        { x: 0.16, y: 0.32, r: 0.22, rgb: aRgb },
        { x: 0.38, y: 0.48, r: 0.26, rgb: sRgb },
        { x: 0.68, y: 0.38, r: 0.24, rgb: aRgb },
        { x: 0.84, y: 0.56, r: 0.22, rgb: sRgb },
        { x: 0.52, y: 0.68, r: 0.28, rgb: sRgb },
        { x: 0.22, y: 0.74, r: 0.2, rgb: aRgb },
      ];
      for (let i = 0; i < cityLights.length; i++) {
        const lt = cityLights[i];
        const flicker = 0.8 + 0.2 * Math.sin(phase * 2 + i * 1.7);
        const rad = minDim * lt.r * (0.95 + pulse * 0.14);
        const g = ctx.createRadialGradient(lt.x * w, lt.y * h, 0, lt.x * w, lt.y * h, rad);
        g.addColorStop(0, rgba(lt.rgb, 0.45 * flicker * intensity));
        g.addColorStop(0.55, rgba(lt.rgb, 0.18 * flicker * intensity));
        g.addColorStop(1, rgba(lt.rgb, 0));
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }
      ctx.globalCompositeOperation = 'source-over';

      // Animated diagonal falling rain streaks (2 depth layers)
      const drops = 95;
      ctx.lineCap = 'round';
      for (let i = 0; i < drops; i++) {
        const depth = i < 40 ? 1 : 0.55;
        const speedMul = (0.85 + hash01(i * 9.1) * 0.75) * depth;
        const progress = ((hash01(i * 4.3 + 2) + localTimeSec * speed * speedMul * 0.9) % 1 + 1) % 1;
        const startX = hash01(i * 6.7 + 5) * (w * 1.25) - w * 0.1;
        const y = progress * (h + 120) - 60;
        const x = startX - progress * w * 0.16;
        const len = (24 + hash01(i * 3.7) * 44) * depth * (h / 1080);
        const dx = -len * 0.16;

        ctx.strokeStyle = `rgba(210, 228, 255, ${(0.12 + 0.24 * depth) * Math.min(1.2, intensity)})`;
        ctx.lineWidth = Math.max(1, (1.1 + depth * 0.9) * (minDim / 1080));
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + dx, y + len);
        ctx.stroke();
      }
      break;
    }

    case 'synthwave_grid': {
      // Twilight horizon sky + striped neon sun + scrolling perspective 3D grid
      const horizonY = h * 0.52;
      const sky = ctx.createLinearGradient(0, 0, 0, horizonY);
      sky.addColorStop(0, rgba(pRgb, 1));
      sky.addColorStop(0.65, rgba(sRgb, 0.55 * intensity));
      sky.addColorStop(1, rgba(aRgb, 0.35 * intensity));
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, horizonY);

      // Retro striped neon sun
      const sunR = minDim * 0.2 * (1 + pulse * 0.08 * intensity);
      const sunX = w * 0.5;
      const sunY = horizonY - sunR * 0.38;
      ctx.save();
      ctx.beginPath();
      ctx.arc(sunX, sunY, sunR, 0, tau);
      ctx.clip();
      const sunGrad = ctx.createLinearGradient(sunX, sunY - sunR, sunX, sunY + sunR);
      sunGrad.addColorStop(0, '#FDE047');
      sunGrad.addColorStop(0.55, cfg.secondaryColor);
      sunGrad.addColorStop(1, cfg.primaryColor);
      ctx.fillStyle = sunGrad;
      ctx.fillRect(sunX - sunR, sunY - sunR, sunR * 2, sunR * 2);
      // Horizontal retro cutout bands in lower half of sun
      ctx.fillStyle = rgba(pRgb, 0.85);
      for (let b = 0; b < 6; b++) {
        const yOff = sunY + sunR * (0.06 + b * 0.15);
        const bh = sunR * (0.025 + b * 0.015);
        ctx.fillRect(sunX - sunR, yOff, sunR * 2, bh);
      }
      ctx.restore();

      // Ground plane
      const ground = ctx.createLinearGradient(0, horizonY, 0, h);
      ground.addColorStop(0, rgba(sRgb, 0.32 * intensity));
      ground.addColorStop(0.25, rgba(pRgb, 0.96));
      ground.addColorStop(1, '#05020B');
      ctx.fillStyle = ground;
      ctx.fillRect(0, horizonY, w, h - horizonY);

      // Scrolling horizontal perspective lines
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, horizonY, w, h - horizonY);
      ctx.clip();
      const scroll = ((localTimeSec * speed * 0.75) % 1 + 1) % 1;
      ctx.strokeStyle = rgba(aRgb, (0.55 + pulse * 0.35) * Math.min(1, intensity));
      ctx.lineWidth = Math.max(1.2, minDim * 0.0022);
      const hLines = 14;
      for (let i = 0; i < hLines; i++) {
        const u = (i + scroll) / hLines;
        const y = horizonY + Math.pow(u, 2.35) * (h - horizonY);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      // Radiating vertical perspective lines
      const vLines = 16;
      ctx.strokeStyle = rgba(sRgb, (0.5 + pulse * 0.3) * Math.min(1, intensity));
      for (let i = -vLines; i <= vLines; i++) {
        const topX = w * 0.5 + i * (w * 0.045);
        const botX = w * 0.5 + i * (w * 0.24);
        ctx.beginPath();
        ctx.moveTo(topX, horizonY);
        ctx.lineTo(botX, h);
        ctx.stroke();
      }
      ctx.restore();

      // Glowing horizon flare line
      ctx.strokeStyle = rgba(aRgb, 0.9);
      ctx.lineWidth = Math.max(2, minDim * 0.004);
      ctx.shadowColor = cfg.accentColor;
      ctx.shadowBlur = minDim * 0.025;
      ctx.beginPath();
      ctx.moveTo(0, horizonY);
      ctx.lineTo(w, horizonY);
      ctx.stroke();
      ctx.shadowBlur = 0;
      break;
    }

    case 'deep_nebula': {
      // Swirling cosmic nebula clouds + 3-layer parallax twinkling starfield
      ctx.globalCompositeOperation = 'screen';
      const clouds = [
        { x: 0.32 + 0.14 * Math.cos(phase), y: 0.36 + 0.12 * Math.sin(phase), r: 0.58, rgb: sRgb, a: 0.55 },
        { x: 0.7 + 0.16 * Math.sin(phase + 1.1), y: 0.62 + 0.12 * Math.cos(phase + 0.9), r: 0.56, rgb: aRgb, a: 0.45 },
        { x: 0.48 + 0.12 * Math.cos(phase * 2 + 2.5), y: 0.52 + 0.15 * Math.sin(phase + 2.2), r: 0.44, rgb: sRgb, a: 0.38 },
      ];
      for (const c of clouds) {
        const rad = maxDim * c.r * (0.95 + pulse * 0.15);
        const g = ctx.createRadialGradient(c.x * w, c.y * h, 0, c.x * w, c.y * h, rad);
        g.addColorStop(0, rgba(c.rgb, c.a * intensity));
        g.addColorStop(0.55, rgba(c.rgb, c.a * 0.25 * intensity));
        g.addColorStop(1, rgba(c.rgb, 0));
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }

      // Parallax stars
      const starCount = 110;
      for (let i = 0; i < starCount; i++) {
        const layer = (i % 3) + 1; // 1..3
        const sx0 = hash01(i * 13.7 + 3);
        const sy0 = hash01(i * 29.3 + 7);
        const sx = ((sx0 + localTimeSec * speed * 0.008 * layer) % 1 + 1) % 1;
        const sy = ((sy0 - localTimeSec * speed * 0.005 * layer) % 1 + 1) % 1;
        const twinkle = 0.45 + 0.55 * Math.sin(phase * (layer + 1) + i * 2.1);
        const r = Math.max(0.9, (0.8 + layer * 0.65) * (minDim / 1080));
        ctx.fillStyle = i % 7 === 0 ? rgba(aRgb, twinkle * 0.95) : `rgba(245,248,255,${(twinkle * 0.9).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sx * w, sy * h, r, 0, tau);
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
      break;
    }

    case 'silk_waves': {
      // Flowing multi-layer translucent glowing silk ribbons
      ctx.globalCompositeOperation = 'screen';
      const ribbonCount = 5;
      for (let r = 0; r < ribbonCount; r++) {
        const yCenter = h * (0.28 + (r / (ribbonCount - 1)) * 0.46);
        const amp = h * (0.065 + (r % 2) * 0.03) * intensity * (1 + pulse * 0.42);
        const thickness = h * (0.09 + (r % 3) * 0.035);
        const freq = 1.6 + r * 0.35;
        const dir = r % 2 === 0 ? 1 : -1;

        ctx.beginPath();
        const steps = 36;
        for (let i = 0; i <= steps; i++) {
          const u = i / steps;
          const x = u * w;
          const y =
            yCenter +
            Math.sin(u * tau * freq + phase * dir + r * 1.1) * amp +
            Math.cos(u * tau * (freq * 0.5) - phase + r) * (amp * 0.4);
          if (i === 0) ctx.moveTo(x, y - thickness * 0.5);
          else ctx.lineTo(x, y - thickness * 0.5);
        }
        for (let i = steps; i >= 0; i--) {
          const u = i / steps;
          const x = u * w;
          const y =
            yCenter +
            Math.sin(u * tau * freq + phase * dir + r * 1.1) * amp +
            Math.cos(u * tau * (freq * 0.5) - phase + r) * (amp * 0.4);
          ctx.lineTo(x, y + thickness * 0.5);
        }
        ctx.closePath();

        const rgb = r % 2 === 0 ? sRgb : aRgb;
        const g = ctx.createLinearGradient(0, yCenter - amp - thickness, w, yCenter + amp + thickness);
        g.addColorStop(0, rgba(rgb, 0.06 * intensity));
        g.addColorStop(0.5, rgba(rgb, (0.28 + pulse * 0.14) * intensity));
        g.addColorStop(1, rgba(rgb, 0.06 * intensity));
        ctx.fillStyle = g;
        ctx.fill();

        // Crisp glowing silk ridge
        ctx.strokeStyle = rgba(rgb, (0.45 + pulse * 0.3) * Math.min(1, intensity));
        ctx.lineWidth = Math.max(1.2, minDim * 0.0024);
        ctx.stroke();
      }
      ctx.globalCompositeOperation = 'source-over';
      break;
    }

    case 'cassette_deck': {
      // Optional blurred cover-art ambient wash + retro dual-spool spinning cassette shell
      if (coverImage) {
        const imgW = coverImage instanceof HTMLImageElement ? coverImage.naturalWidth : coverImage.width;
        const imgH = coverImage instanceof HTMLImageElement ? coverImage.naturalHeight : coverImage.height;
        if (imgW > 0 && imgH > 0) {
          ctx.save();
          const scale = Math.max(w / imgW, h / imgH) * 1.24;
          ctx.filter = `blur(${Math.round(minDim * 0.05)}px) saturate(1.25) brightness(0.55)`;
          ctx.translate(w * 0.5 + Math.cos(phase) * w * 0.025, h * 0.5 + Math.sin(phase) * h * 0.025);
          ctx.drawImage(coverImage, (-imgW * scale) / 2, (-imgH * scale) / 2, imgW * scale, imgH * scale);
          ctx.filter = 'none';
          ctx.restore();
        }
      }
      ctx.globalCompositeOperation = 'screen';
      const amb = ctx.createRadialGradient(w * 0.5, h * 0.44, 0, w * 0.5, h * 0.44, maxDim * 0.65);
      amb.addColorStop(0, rgba(sRgb, (0.42 + pulse * 0.25) * intensity));
      amb.addColorStop(0.55, rgba(aRgb, (0.14 + pulse * 0.12) * intensity));
      amb.addColorStop(1, rgba(pRgb, 0));
      ctx.fillStyle = amb;
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';

      // Cassette body centered in upper-middle so lyrics sit cleanly underneath
      const cy = h < w ? h * 0.46 : h * 0.39;
      const deckW = minDim * (h < w ? 0.62 : 0.72);
      const deckH = deckW * 0.63;
      const dx = (w - deckW) / 2;
      const dy = cy - deckH / 2;
      const rCorner = deckW * 0.055;

      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.65)';
      ctx.shadowBlur = minDim * 0.045;
      ctx.fillStyle = 'rgba(18,19,24,0.88)';
      ctx.strokeStyle = rgba(aRgb, 0.55 + pulse * 0.3);
      ctx.lineWidth = Math.max(1.5, deckW * 0.006);
      ctx.beginPath();
      ctx.roundRect(dx, dy, deckW, deckH, rCorner);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.stroke();

      // Inner colored label strip
      const lblX = dx + deckW * 0.075;
      const lblY = dy + deckH * 0.1;
      const lblW = deckW * 0.85;
      const lblH = deckH * 0.56;
      const lblGrad = ctx.createLinearGradient(lblX, lblY, lblX + lblW, lblY + lblH);
      lblGrad.addColorStop(0, rgba(sRgb, 0.55));
      lblGrad.addColorStop(0.5, rgba(pRgb, 0.85));
      lblGrad.addColorStop(1, rgba(aRgb, 0.45));
      ctx.fillStyle = lblGrad;
      ctx.beginPath();
      ctx.roundRect(lblX, lblY, lblW, lblH, rCorner * 0.45);
      ctx.fill();

      // Accent top stripe on cassette label
      ctx.fillStyle = rgba(aRgb, 0.82);
      ctx.fillRect(lblX, lblY + lblH * 0.14, lblW, lblH * 0.06);

      // Transparent tape window in center
      const winW = deckW * 0.52;
      const winH = deckH * 0.25;
      const winX = w * 0.5 - winW / 2;
      const winY = dy + deckH * 0.31;
      ctx.fillStyle = 'rgba(7,8,12,0.92)';
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.lineWidth = Math.max(1, deckW * 0.003);
      ctx.beginPath();
      ctx.roundRect(winX, winY, winW, winH, winH * 0.24);
      ctx.fill();
      ctx.stroke();

      // Dual spinning cassette tape spools (exact integer turns per 8s loop!)
      const spoolR = winH * 0.39;
      const spoolY = winY + winH * 0.5;
      const spoolXs = [w * 0.5 - winW * 0.27, w * 0.5 + winW * 0.27];
      const spinAngle = phase * 3;
      for (let s = 0; s < 2; s++) {
        const sx = spoolXs[s];
        // Outer magnetic tape pack
        const packR = spoolR * (s === 0 ? 1.48 : 1.24);
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(winX, winY, winW, winH, winH * 0.24);
        ctx.clip();
        ctx.fillStyle = 'rgba(34,26,22,0.95)';
        ctx.beginPath();
        ctx.arc(sx, spoolY, packR, 0, tau);
        ctx.fill();
        ctx.restore();

        // Spinning hub + 6 teeth
        ctx.save();
        ctx.translate(sx, spoolY);
        ctx.rotate(spinAngle + s * 0.5);
        ctx.fillStyle = '#E5E7EB';
        ctx.beginPath();
        ctx.arc(0, 0, spoolR, 0, tau);
        ctx.fill();
        ctx.fillStyle = '#11131A';
        ctx.beginPath();
        ctx.arc(0, 0, spoolR * 0.62, 0, tau);
        ctx.fill();
        ctx.strokeStyle = rgba(aRgb, 0.92);
        ctx.lineWidth = Math.max(1.5, spoolR * 0.18);
        for (let t = 0; t < 6; t++) {
          const ang = (t / 6) * tau;
          ctx.beginPath();
          ctx.moveTo(Math.cos(ang) * spoolR * 0.42, Math.sin(ang) * spoolR * 0.42);
          ctx.lineTo(Math.cos(ang) * spoolR * 0.78, Math.sin(ang) * spoolR * 0.78);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Bottom trapezoid bridge + glowing VU bar
      const vuW = deckW * 0.56;
      const vuH = Math.max(4, deckH * 0.045);
      const vuX = w * 0.5 - vuW / 2;
      const vuY = dy + deckH * 0.78;
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.beginPath();
      ctx.roundRect(vuX, vuY, vuW, vuH, vuH * 0.5);
      ctx.fill();
      const vuLevel = reactive ? Math.min(1, 0.18 + pulse * 0.82) : 0.45 + 0.3 * Math.sin(phase * 2);
      ctx.fillStyle = rgba(aRgb, 0.9);
      ctx.beginPath();
      ctx.roundRect(vuX, vuY, vuW * vuLevel, vuH, vuH * 0.5);
      ctx.fill();
      ctx.restore();
      break;
    }

    case 'soundwave_bars': {
      // Symmetrical floating audio-reactive equalizer bars with mirror reflection floor
      const midY = h < w ? h * 0.5 : h * 0.44;
      ctx.globalCompositeOperation = 'screen';
      const glow = ctx.createRadialGradient(w * 0.5, midY, 0, w * 0.5, midY, maxDim * 0.62);
      glow.addColorStop(0, rgba(sRgb, (0.36 + pulse * 0.3) * intensity));
      glow.addColorStop(0.5, rgba(aRgb, (0.14 + pulse * 0.16) * intensity));
      glow.addColorStop(1, rgba(pRgb, 0));
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);

      const barCount = 48;
      const spanW = w * 0.82;
      const leftX = (w - spanW) / 2;
      const step = spanW / barCount;
      const barW = Math.max(2.5, step * 0.54);
      const maxHalfH = minDim * (h < w ? 0.24 : 0.22) * intensity;

      for (let i = 0; i < barCount; i++) {
        const distFromCenter = Math.abs(i - (barCount - 1) / 2) / (barCount / 2);
        const envelope = Math.pow(Math.max(0.12, 1 - distFromCenter * 0.78), 1.35);
        const bandIdx = Math.min(31, Math.floor(distFromCenter * 31));
        const rawVal = reactive
          ? (audio.bands[bandIdx] ?? pulse)
          : 0.34 + 0.28 * Math.sin(phase * 2 + i * 0.38) + 0.18 * Math.cos(phase * 3 - i * 0.24);
        const bh = Math.max(minDim * 0.012, rawVal * envelope * maxHalfH * (1 + pulse * 0.25));
        const x = leftX + i * step + (step - barW) / 2;

        const mix = distFromCenter;
        const barRgb: [number, number, number] = [
          Math.round(sRgb[0] * (1 - mix) + aRgb[0] * mix),
          Math.round(sRgb[1] * (1 - mix) + aRgb[1] * mix),
          Math.round(sRgb[2] * (1 - mix) + aRgb[2] * mix),
        ];

        // Main glowing bar (mirrored vertically around midY)
        const gBar = ctx.createLinearGradient(0, midY - bh, 0, midY + bh);
        gBar.addColorStop(0, rgba(aRgb, 0.95));
        gBar.addColorStop(0.5, rgba(barRgb, 0.88));
        gBar.addColorStop(1, rgba(aRgb, 0.95));
        ctx.fillStyle = gBar;
        ctx.beginPath();
        ctx.roundRect(x, midY - bh, barW, bh * 2, barW * 0.5);
        ctx.fill();

        // Soft floor reflection below
        const refY = midY + maxHalfH * 1.18;
        const refH = bh * 0.55;
        const gRef = ctx.createLinearGradient(0, refY, 0, refY + refH);
        gRef.addColorStop(0, rgba(barRgb, 0.26 * intensity));
        gRef.addColorStop(1, rgba(barRgb, 0));
        ctx.fillStyle = gRef;
        ctx.fillRect(x, refY, barW, refH);
      }

      // Crisp horizon line
      ctx.strokeStyle = rgba(aRgb, 0.28 + pulse * 0.25);
      ctx.lineWidth = Math.max(1, minDim * 0.002);
      ctx.beginPath();
      ctx.moveTo(leftX, midY);
      ctx.lineTo(leftX + spanW, midY);
      ctx.stroke();
      ctx.globalCompositeOperation = 'source-over';
      break;
    }

    case 'firefly_night': {
      // Moonlit twilight mist + diagonal soft moonbeams + glowing fireflies with gentle trails
      ctx.globalCompositeOperation = 'screen';
      // Soft moonlight bloom top-right
      const moon = ctx.createRadialGradient(w * 0.78, h * 0.16, 0, w * 0.78, h * 0.16, maxDim * 0.65);
      moon.addColorStop(0, rgba(sRgb, 0.55 * intensity));
      moon.addColorStop(0.5, rgba(sRgb, 0.18 * intensity));
      moon.addColorStop(1, rgba(pRgb, 0));
      ctx.fillStyle = moon;
      ctx.fillRect(0, 0, w, h);

      // Gentle diagonal volumetric moonbeam shafts
      for (let b = 0; b < 3; b++) {
        const bx = w * (0.22 + b * 0.28 + 0.04 * Math.sin(phase + b * 1.8));
        const bw = w * 0.18;
        const beamGrad = ctx.createLinearGradient(bx, 0, bx - w * 0.18, h * 0.9);
        beamGrad.addColorStop(0, rgba(sRgb, (0.14 + pulse * 0.08) * intensity));
        beamGrad.addColorStop(0.65, rgba(sRgb, 0.04 * intensity));
        beamGrad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = beamGrad;
        ctx.beginPath();
        ctx.moveTo(bx, 0);
        ctx.lineTo(bx + bw, 0);
        ctx.lineTo(bx + bw - w * 0.22, h);
        ctx.lineTo(bx - w * 0.22, h);
        ctx.closePath();
        ctx.fill();
      }

      // 38 glowing fireflies drifting smoothly on periodic Lissajous paths
      const flyCount = 38;
      for (let i = 0; i < flyCount; i++) {
        const fx0 = hash01(i * 4.7 + 1.3);
        const fy0 = hash01(i * 8.3 + 2.9);
        const rx = 0.05 + hash01(i * 6.1) * 0.09;
        const ry = 0.04 + hash01(i * 9.7) * 0.08;
        const freqX = (i % 2) + 1;
        const freqY = ((i + 1) % 2) + 1;
        const phOff = hash01(i * 3.3) * tau;
        const fx = (fx0 + rx * Math.sin(phase * freqX + phOff)) * w;
        const fy = (fy0 + ry * Math.cos(phase * freqY + phOff * 1.3)) * h;
        const blink = 0.35 + 0.65 * Math.pow(Math.sin(phase * 2 + i * 1.7) * 0.5 + 0.5, 1.5);
        const glowR = minDim * (0.014 + hash01(i * 2.1) * 0.024) * (1 + pulse * 0.35 * intensity);

        const g = ctx.createRadialGradient(fx, fy, 0, fx, fy, glowR);
        g.addColorStop(0, `rgba(255,255,235,${(0.95 * blink).toFixed(3)})`);
        g.addColorStop(0.28, rgba(aRgb, 0.72 * blink * intensity));
        g.addColorStop(1, rgba(aRgb, 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(fx, fy, glowR, 0, tau);
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
      break;
    }

    case 'prism_tunnel': {
      // Infinite 3D hexagonal neon rings zooming toward camera, rotating & pulsing on beats
      const cx = w * 0.5;
      const cy = h * 0.48;
      ctx.globalCompositeOperation = 'screen';
      const coreGlow = ctx.createRadialGradient(cx, cy, 0, cx, cy, maxDim * 0.55);
      coreGlow.addColorStop(0, rgba(aRgb, (0.35 + pulse * 0.4) * intensity));
      coreGlow.addColorStop(0.45, rgba(sRgb, (0.18 + pulse * 0.2) * intensity));
      coreGlow.addColorStop(1, rgba(pRgb, 0));
      ctx.fillStyle = coreGlow;
      ctx.fillRect(0, 0, w, h);

      const ringCount = 14;
      const travel = ((localTimeSec * speed * 0.5) % 1 + 1) % 1; // 4 exact cycles per 8s loop
      const maxR = maxDim * 0.85;
      const sides = 6;

      for (let i = 0; i < ringCount; i++) {
        const z = ((i + travel) / ringCount); // 0 (far) -> 1 (near)
        const rad = Math.pow(z, 2.2) * maxR * (1 + pulse * 0.08 * intensity);
        if (rad < 4) continue;
        const rot = phase * 0.5 + (1 - z) * 0.9;
        const alpha = Math.sin(z * Math.PI) * (0.65 + pulse * 0.35) * Math.min(1.2, intensity);
        const rgb = i % 2 === 0 ? aRgb : sRgb;

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(rot);
        ctx.strokeStyle = rgba(rgb, alpha);
        ctx.lineWidth = Math.max(1.2, (1.2 + z * 5.2) * (minDim / 1080));
        ctx.shadowColor = i % 2 === 0 ? cfg.accentColor : cfg.secondaryColor;
        ctx.shadowBlur = minDim * 0.018 * z * (1 + pulse * 0.8);
        ctx.beginPath();
        for (let s = 0; s <= sides; s++) {
          const ang = (s / sides) * tau;
          const px = Math.cos(ang) * rad;
          const py = Math.sin(ang) * rad;
          if (s === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.stroke();
        ctx.restore();
      }
      ctx.shadowBlur = 0;
      ctx.globalCompositeOperation = 'source-over';
      break;
    }

    case 'sakura_drift': {
      // Pastel dusk atmosphere + softly tumbling 3D-shaded sakura petals & warm bokeh
      ctx.globalCompositeOperation = 'screen';
      const sunGlow = ctx.createRadialGradient(w * 0.25, h * 0.22, 0, w * 0.25, h * 0.22, maxDim * 0.72);
      sunGlow.addColorStop(0, rgba(sRgb, (0.52 + pulse * 0.18) * intensity));
      sunGlow.addColorStop(0.5, rgba(aRgb, 0.2 * intensity));
      sunGlow.addColorStop(1, rgba(pRgb, 0));
      ctx.fillStyle = sunGlow;
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';

      const petalCount = 44;
      const cycle = ((localTimeSec * speed) / 8); // exact integer wrap every 8s/speed
      for (let i = 0; i < petalCount; i++) {
        const depth = i < 16 ? 1 : i < 32 ? 0.68 : 0.42;
        const wraps = i < 16 ? 2 : 1;
        const u = ((hash01(i * 5.1 + 1) + cycle * wraps) % 1 + 1) % 1;
        const startX = hash01(i * 7.9 + 3);
        const x = (((startX + u * 0.45 + 0.04 * Math.sin(phase * 2 + i * 1.4)) % 1.15) - 0.075) * w;
        const y = (u * 1.18 - 0.09) * h;
        const sz = minDim * (0.011 + hash01(i * 3.7) * 0.015) * depth * (1 + pulse * 0.1);
        const spin = phase * (i % 2 === 0 ? 2 : -2) + hash01(i * 9.1) * tau;
        const flutter = 0.45 + 0.55 * Math.abs(Math.cos(phase * 3 + i * 1.7));

        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(spin);
        ctx.scale(1, flutter);
        const pg = ctx.createLinearGradient(-sz, 0, sz, 0);
        pg.addColorStop(0, rgba(aRgb, (0.48 + 0.42 * depth) * Math.min(1.1, intensity)));
        pg.addColorStop(1, rgba(sRgb, (0.35 + 0.4 * depth) * Math.min(1.1, intensity)));
        ctx.fillStyle = pg;
        ctx.beginPath();
        ctx.moveTo(-sz, 0);
        ctx.bezierCurveTo(-sz * 0.4, -sz * 0.72, sz * 0.7, -sz * 0.58, sz, 0);
        ctx.bezierCurveTo(sz * 0.7, sz * 0.58, -sz * 0.4, sz * 0.72, -sz, 0);
        ctx.fill();
        ctx.restore();
      }
      break;
    }

    case 'stage_beams': {
      // Volumetric concert spotlights sweeping smoothly through atmospheric haze + dust motes
      ctx.globalCompositeOperation = 'screen';
      const beamSpecs = [
        { ox: 0.12, baseDeg: 24, ampDeg: 18, rgb: aRgb, ph: 0 },
        { ox: 0.36, baseDeg: 8, ampDeg: 16, rgb: sRgb, ph: 1.5 },
        { ox: 0.64, baseDeg: -8, ampDeg: 16, rgb: sRgb, ph: 3.1 },
        { ox: 0.88, baseDeg: -24, ampDeg: 18, rgb: aRgb, ph: 4.7 },
      ];
      const beamLen = Math.hypot(w, h) * 1.15;
      for (const bm of beamSpecs) {
        const angRad = ((90 + bm.baseDeg + Math.sin(phase + bm.ph) * bm.ampDeg) * Math.PI) / 180;
        const spread = 0.14 + pulse * 0.04 * intensity;
        const sx = bm.ox * w;
        const sy = -h * 0.05;
        const x1 = sx + Math.cos(angRad - spread) * beamLen;
        const y1 = sy + Math.sin(angRad - spread) * beamLen;
        const x2 = sx + Math.cos(angRad + spread) * beamLen;
        const y2 = sy + Math.sin(angRad + spread) * beamLen;
        const g = ctx.createLinearGradient(sx, sy, sx + Math.cos(angRad) * beamLen * 0.85, sy + Math.sin(angRad) * beamLen * 0.85);
        g.addColorStop(0, rgba(bm.rgb, (0.48 + pulse * 0.32) * intensity));
        g.addColorStop(0.45, rgba(bm.rgb, (0.16 + pulse * 0.16) * intensity));
        g.addColorStop(1, rgba(bm.rgb, 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.closePath();
        ctx.fill();
      }

      // Rising atmospheric concert haze + illuminated air particles
      const haze = ctx.createRadialGradient(w * 0.5, h * 0.88, 0, w * 0.5, h * 0.88, maxDim * 0.65);
      haze.addColorStop(0, rgba(sRgb, (0.28 + pulse * 0.22) * intensity));
      haze.addColorStop(1, rgba(pRgb, 0));
      ctx.fillStyle = haze;
      ctx.fillRect(0, 0, w, h);

      const cycle = (localTimeSec * speed) / 8;
      for (let i = 0; i < 40; i++) {
        const px = ((hash01(i * 6.3 + 2) + 0.04 * Math.sin(phase + i)) % 1 + 1) % 1;
        const py = ((hash01(i * 11.7 + 5) - cycle * ((i % 2) + 1)) % 1 + 1) % 1;
        const r = Math.max(1.2, minDim * (0.0018 + hash01(i * 4.1) * 0.003));
        const a = (0.22 + 0.45 * Math.abs(Math.sin(phase * 2 + i))) * (0.7 + pulse * 0.6);
        ctx.fillStyle = rgba(aRgb, a);
        ctx.beginPath();
        ctx.arc(px * w, py * h, r, 0, tau);
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
      break;
    }

    case 'pulse_ripples': {
      // Minimalist dark water-surface concentric sonar/heartbeat ripples expanding outward on every beat
      const cx = w * 0.5;
      const cy = h < w ? h * 0.48 : h * 0.42;
      ctx.globalCompositeOperation = 'screen';

      const centerOrb = ctx.createRadialGradient(cx, cy, 0, cx, cy, maxDim * 0.52);
      centerOrb.addColorStop(0, rgba(aRgb, (0.38 + pulse * 0.42) * intensity));
      centerOrb.addColorStop(0.35, rgba(sRgb, (0.18 + pulse * 0.2) * intensity));
      centerOrb.addColorStop(1, rgba(pRgb, 0));
      ctx.fillStyle = centerOrb;
      ctx.fillRect(0, 0, w, h);

      const rippleCount = 8;
      const maxR = maxDim * 0.72;
      const cycle = ((localTimeSec * speed) / 4) % 1; // 2 exact cycles per 8s loop
      for (let i = 0; i < rippleCount; i++) {
        const u = ((i / rippleCount) + cycle) % 1;
        const r = u * maxR;
        const fade = Math.pow(1 - u, 1.45) * Math.min(1, u * 6);
        const rgb = i % 2 === 0 ? aRgb : sRgb;
        ctx.strokeStyle = rgba(rgb, fade * (0.65 + pulse * 0.45) * intensity);
        ctx.lineWidth = Math.max(1.2, (1.4 + (1 - u) * 3.8 + pulse * 2.5) * (minDim / 1080));
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, tau);
        ctx.stroke();
      }

      // Soft pulsing core dot
      const coreR = minDim * (0.022 + pulse * 0.018 * intensity);
      ctx.fillStyle = rgba(aRgb, 0.85);
      ctx.shadowColor = cfg.accentColor;
      ctx.shadowBlur = minDim * 0.035 * (1 + pulse);
      ctx.beginPath();
      ctx.arc(cx, cy, coreR, 0, tau);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.globalCompositeOperation = 'source-over';
      break;
    }

    case 'sacred_embers': {
      // Slowly rotating golden sacred mandala halo + rising warm diya flame embers
      const cx = w * 0.5;
      const cy = h < w ? h * 0.47 : h * 0.41;
      ctx.globalCompositeOperation = 'screen';

      const aura = ctx.createRadialGradient(cx, cy, 0, cx, cy, maxDim * 0.65);
      aura.addColorStop(0, rgba(aRgb, (0.45 + pulse * 0.3) * intensity));
      aura.addColorStop(0.42, rgba(sRgb, (0.28 + pulse * 0.18) * intensity));
      aura.addColorStop(1, rgba(pRgb, 0));
      ctx.fillStyle = aura;
      ctx.fillRect(0, 0, w, h);

      // Layered counter-rotating lotus mandala geometry
      const mandalaR = minDim * (h < w ? 0.33 : 0.36) * (1 + pulse * 0.05 * intensity);
      const drawLotusRing = (radius: number, petals: number, rot: number, rgb: [number, number, number], alpha: number) => {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(rot);
        ctx.strokeStyle = rgba(rgb, alpha * intensity);
        ctx.lineWidth = Math.max(1.2, minDim * 0.0024);
        for (let p = 0; p < petals; p++) {
          const ang = (p / petals) * tau;
          ctx.save();
          ctx.rotate(ang);
          ctx.beginPath();
          ctx.moveTo(0, -radius * 0.32);
          ctx.quadraticCurveTo(radius * 0.22, -radius * 0.68, 0, -radius);
          ctx.quadraticCurveTo(-radius * 0.22, -radius * 0.68, 0, -radius * 0.32);
          ctx.stroke();
          ctx.restore();
        }
        ctx.beginPath();
        ctx.arc(0, 0, radius * 0.98, 0, tau);
        ctx.stroke();
        ctx.restore();
      };

      drawLotusRing(mandalaR, 16, phase * 0.25, aRgb, 0.42 + pulse * 0.2);
      drawLotusRing(mandalaR * 0.72, 12, -phase * 0.5, sRgb, 0.5 + pulse * 0.22);
      drawLotusRing(mandalaR * 0.44, 8, phase * 0.5, aRgb, 0.58 + pulse * 0.25);

      // Rising warm golden diya embers
      const cycle = (localTimeSec * speed) / 8;
      for (let i = 0; i < 48; i++) {
        const wraps = (i % 2) + 1;
        const u = ((hash01(i * 7.3 + 4) + cycle * wraps) % 1 + 1) % 1;
        const x = (hash01(i * 13.1 + 1) + 0.045 * Math.sin(phase * 2 + i * 1.9)) * w;
        const y = (1.06 - u * 1.14) * h;
        const r = Math.max(1.2, minDim * (0.002 + hash01(i * 5.7) * 0.0042) * (1 - u * 0.5));
        const flicker = Math.sin(u * Math.PI) * (0.55 + 0.45 * Math.sin(phase * 3 + i * 2.3));
        const g = ctx.createRadialGradient(x, y, 0, x, y, r * 3.5);
        g.addColorStop(0, `rgba(255,250,210,${(flicker * 0.95).toFixed(3)})`);
        g.addColorStop(0.4, rgba(i % 2 === 0 ? aRgb : sRgb, flicker * 0.75 * intensity));
        g.addColorStop(1, rgba(sRgb, 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r * 3.5, 0, tau);
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
      break;
    }
  }

  // Soft cinematic edge vignette + lyric readability dim scrim
  const vig = ctx.createRadialGradient(w * 0.5, h * 0.5, minDim * 0.25, w * 0.5, h * 0.5, maxDim * 0.78);
  vig.addColorStop(0, `rgba(0,0,0,${(dim * 0.45).toFixed(3)})`);
  vig.addColorStop(1, `rgba(0,0,0,${Math.min(0.86, 0.26 + dim * 0.78).toFixed(3)})`);
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, w, h);

  ctx.restore();
}
