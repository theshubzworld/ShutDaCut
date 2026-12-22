import type {
  BlendModeId,
  ClipAnimation,
  ClipVideoFx,
  ColorLookId,
  MusicBackdropThemeId,
  TitleTemplateId,
  TransitionTypeId,
} from '../../shared/types';
import { getOrRequestCubeLut } from './lut3d';

export type HoverPreviewPayload =
  | {
      kind: 'lut';
      label: string;
      lutPath: string;
      startedAt: number;
    }
  | {
      kind: 'look';
      label: string;
      look: ColorLookId;
      startedAt: number;
    }
  | {
      kind: 'overlay';
      label: string;
      mediaUrl: string;
      filePath: string;
      blendMode: BlendModeId;
      startedAt: number;
    }
  | {
      kind: 'sticker';
      label: string;
      mediaUrl: string;
      filePath: string;
      startedAt: number;
    }
  | {
      kind: 'transition';
      label: string;
      transitionType: TransitionTypeId;
      durationMs: number;
      startedAt: number;
    }
  | {
      kind: 'animation';
      label: string;
      target: 'visual' | 'text';
      slot: 'in' | 'out' | 'combo';
      animation: ClipAnimation;
      startedAt: number;
    }
  | {
      kind: 'videoFx';
      label: string;
      videoFx: Partial<ClipVideoFx>;
      startedAt: number;
    }
  | {
      kind: 'title';
      label: string;
      templateId: TitleTemplateId;
      startedAt: number;
    }
  | {
      kind: 'musicTheme';
      label: string;
      themeId: MusicBackdropThemeId;
      styleLyrics?: boolean;
      startedAt: number;
    };

type HoverPreviewInput =
  | Omit<Extract<HoverPreviewPayload, { kind: 'lut' }>, 'startedAt'>
  | Omit<Extract<HoverPreviewPayload, { kind: 'look' }>, 'startedAt'>
  | Omit<Extract<HoverPreviewPayload, { kind: 'overlay' }>, 'startedAt'>
  | Omit<Extract<HoverPreviewPayload, { kind: 'sticker' }>, 'startedAt'>
  | Omit<Extract<HoverPreviewPayload, { kind: 'transition' }>, 'startedAt'>
  | Omit<Extract<HoverPreviewPayload, { kind: 'animation' }>, 'startedAt'>
  | Omit<Extract<HoverPreviewPayload, { kind: 'videoFx' }>, 'startedAt'>
  | Omit<Extract<HoverPreviewPayload, { kind: 'title' }>, 'startedAt'>
  | Omit<Extract<HoverPreviewPayload, { kind: 'musicTheme' }>, 'startedAt'>;

type Listener = (preview: HoverPreviewPayload | null) => void;

let currentPreview: HoverPreviewPayload | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<Listener>();

function emit(): void {
  for (const fn of listeners) {
    try {
      fn(currentPreview);
    } catch {
      // ignore subscriber error
    }
  }
}

/**
 * Schedules a debounced transient live preview on the Cinema Monitor.
 * Never mutates timeline state or undo history — cleared immediately on mouse leave.
 */
export function scheduleHoverPreview(input: HoverPreviewInput, debounceMs = 65): void {
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  const commit = () => {
    pendingTimer = null;
    const next = { ...input, startedAt: performance.now() } as HoverPreviewPayload;
    if (next.kind === 'lut') {
      // Kick off async 3D .CUBE parse right away so the very next canvas frame paints graded
      getOrRequestCubeLut(next.lutPath);
    }
    currentPreview = next;
    emit();
  };
  if (debounceMs <= 0) {
    commit();
  } else {
    pendingTimer = setTimeout(commit, debounceMs);
  }
}

export function clearHoverPreview(): void {
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  if (currentPreview !== null) {
    currentPreview = null;
    emit();
  }
}

export function getHoverPreview(): HoverPreviewPayload | null {
  return currentPreview;
}

export function subscribeHoverPreview(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
