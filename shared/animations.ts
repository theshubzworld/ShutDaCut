import type {
  ClipAnimation,
  ClipAnimationComboId,
  ClipAnimationInId,
  ClipAnimationOutId,
  VoiceChangerId,
} from './types';

export const ANIMATION_IN_CATALOG: Array<{ id: ClipAnimationInId; label: string }> = [
  { id: 'none', label: 'None' },
  { id: 'pop_in', label: 'Pop In' },
  { id: 'slide_up', label: 'Slide Up' },
  { id: 'slide_down', label: 'Slide Down' },
  { id: 'focus_pull', label: 'Focus Pull' },
  { id: 'spin_in', label: 'Spin In' },
];

export const ANIMATION_OUT_CATALOG: Array<{ id: ClipAnimationOutId; label: string }> = [
  { id: 'none', label: 'None' },
  { id: 'fade_out', label: 'Fade Out' },
  { id: 'zoom_out', label: 'Zoom Out' },
  { id: 'slide_down', label: 'Slide Out' },
  { id: 'blur_out', label: 'Blur Out' },
];

export const ANIMATION_COMBO_CATALOG: Array<{ id: ClipAnimationComboId; label: string }> = [
  { id: 'none', label: 'None' },
  { id: 'ken_burns_in', label: 'Slow Zoom In' },
  { id: 'ken_burns_out', label: 'Slow Zoom Out' },
  { id: 'pendulum', label: 'Pendulum Sway' },
  { id: 'beat_pulse', label: 'Beat Pulse' },
  { id: 'handheld', label: 'Handheld Drift' },
];

export const VOICE_CHANGER_CATALOG: Array<{ id: VoiceChangerId; label: string; desc: string }> = [
  { id: 'none', label: 'Natural (Off)', desc: 'Original unprocessed voice' },
  { id: 'deep', label: 'Deep Voice', desc: 'Lower cinematic baritone pitch' },
  { id: 'chipmunk', label: 'High / Chipmunk', desc: 'Playful pitched-up vocal' },
  { id: 'radio', label: 'Radio / Megaphone', desc: 'Crisp bandpass broadcast EQ' },
  { id: 'robot', label: 'Robot', desc: 'Metallic ring-modulated sci-fi tone' },
  { id: 'echo_hall', label: 'Echo Hall', desc: 'Spacious studio room reverb echo' },
  { id: 'lofi', label: 'Lo-Fi Warm', desc: 'Vintage warm tape low-pass' },
];

export interface EvaluatedClipAnimation {
  dxNorm: number; // fraction of canvasW (-1..1)
  dyNorm: number; // fraction of canvasH (-1..1)
  scaleMul: number;
  rotDeg: number;
  alphaMul: number;
  blurPx: number;
}

function easeOutCubic(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - u, 3);
}

function easeOutBack(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2);
}

export function evaluateClipAnimation(
  anim: ClipAnimation | undefined,
  localMs: number,
  durationMs: number
): EvaluatedClipAnimation {
  const out: EvaluatedClipAnimation = {
    dxNorm: 0,
    dyNorm: 0,
    scaleMul: 1,
    rotDeg: 0,
    alphaMul: 1,
    blurPx: 0,
  };
  if (!anim || durationMs <= 40) return out;

  const clampedLocal = Math.max(0, Math.min(durationMs, localMs));
  const remMs = Math.max(0, durationMs - clampedLocal);

  // 1. IN animation
  if (anim.inType && anim.inType !== 'none') {
    const dur = Math.max(120, Math.min(durationMs * 0.6, anim.inDurMs ?? 450));
    if (clampedLocal < dur) {
      const u = clampedLocal / dur;
      if (anim.inType === 'pop_in') {
        out.scaleMul *= Math.max(0.15, easeOutBack(u));
        out.alphaMul *= Math.min(1, u * 2.4);
      } else if (anim.inType === 'slide_up') {
        out.dyNorm += (1 - easeOutCubic(u)) * 0.28;
        out.alphaMul *= Math.min(1, u * 1.8);
      } else if (anim.inType === 'slide_down') {
        out.dyNorm -= (1 - easeOutCubic(u)) * 0.28;
        out.alphaMul *= Math.min(1, u * 1.8);
      } else if (anim.inType === 'focus_pull') {
        const p = easeOutCubic(u);
        out.blurPx += (1 - p) * 18;
        out.scaleMul *= 1.08 - 0.08 * p;
        out.alphaMul *= Math.min(1, u * 1.6);
      } else if (anim.inType === 'spin_in') {
        const p = easeOutCubic(u);
        out.rotDeg += (1 - p) * -28;
        out.scaleMul *= 0.65 + 0.35 * p;
        out.alphaMul *= Math.min(1, u * 1.8);
      }
    }
  }

  // 2. OUT animation
  if (anim.outType && anim.outType !== 'none') {
    const dur = Math.max(120, Math.min(durationMs * 0.6, anim.outDurMs ?? 450));
    if (remMs < dur) {
      const u = 1 - remMs / dur; // 0 at start of out -> 1 at end
      const p = u * u * (3 - 2 * u);
      if (anim.outType === 'fade_out') {
        out.alphaMul *= Math.max(0, 1 - p);
      } else if (anim.outType === 'zoom_out') {
        out.scaleMul *= Math.max(0.25, 1 - p * 0.45);
        out.alphaMul *= Math.max(0, 1 - p);
      } else if (anim.outType === 'slide_down') {
        out.dyNorm += p * 0.3;
        out.alphaMul *= Math.max(0, 1 - p * 0.9);
      } else if (anim.outType === 'blur_out') {
        out.blurPx += p * 20;
        out.alphaMul *= Math.max(0, 1 - p);
      }
    }
  }

  // 3. COMBO continuous motion
  if (anim.comboType && anim.comboType !== 'none') {
    const k = Math.max(0.15, Math.min(1, anim.comboIntensity ?? 0.65));
    const u = clampedLocal / Math.max(1, durationMs);
    const tSec = clampedLocal / 1000;
    if (anim.comboType === 'ken_burns_in') {
      out.scaleMul *= 1 + u * 0.22 * k;
    } else if (anim.comboType === 'ken_burns_out') {
      out.scaleMul *= 1 + (1 - u) * 0.22 * k;
    } else if (anim.comboType === 'pendulum') {
      out.rotDeg += Math.sin(tSec * 2.4) * 5.5 * k;
      out.scaleMul *= 1 + 0.08 * k; // keep corners cleanly filled during sway
    } else if (anim.comboType === 'beat_pulse') {
      const beat = Math.pow(Math.abs(Math.sin(tSec * Math.PI * 2)), 4);
      out.scaleMul *= 1 + beat * 0.09 * k;
    } else if (anim.comboType === 'handheld') {
      out.dxNorm += (Math.sin(tSec * 1.9) * 0.014 + Math.cos(tSec * 3.3) * 0.008) * k;
      out.dyNorm += (Math.cos(tSec * 1.5) * 0.012 + Math.sin(tSec * 2.9) * 0.007) * k;
      out.rotDeg += Math.sin(tSec * 1.1) * 1.4 * k;
      out.scaleMul *= 1 + 0.06 * k;
    }
  }

  return out;
}
