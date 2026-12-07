import type { ClipColor, ClipTextStyle, ClipVideoFx } from '../../shared/types';

export interface SavedTitlePreset {
  id: string;
  name: string;
  savedAt: number;
  defaultX: number;
  textStyle: ClipTextStyle;
}

export interface SavedLookPreset {
  id: string;
  name: string;
  savedAt: number;
  color: ClipColor;
  videoFx?: ClipVideoFx;
}

const MY_TITLES_KEY = 'shutdacut-my-title-presets-v1';
const MY_LOOKS_KEY = 'shutdacut-my-look-presets-v1';

const listeners = new Set<() => void>();
function notify() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

export function subscribeCustomPresets(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function loadSavedTitlePresets(): SavedTitlePreset[] {
  try {
    const raw = localStorage.getItem(MY_TITLES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCustomTitlePreset(name: string, textStyle: ClipTextStyle, defaultX = 0): SavedTitlePreset {
  const list = loadSavedTitlePresets();
  const item: SavedTitlePreset = {
    id: `my-title-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim() || 'My Title',
    savedAt: Date.now(),
    defaultX,
    textStyle: { ...textStyle },
  };
  const next = [item, ...list].slice(0, 60);
  localStorage.setItem(MY_TITLES_KEY, JSON.stringify(next));
  notify();
  return item;
}

export function deleteCustomTitlePreset(id: string): void {
  const next = loadSavedTitlePresets().filter((p) => p.id !== id);
  localStorage.setItem(MY_TITLES_KEY, JSON.stringify(next));
  notify();
}

export function loadSavedLookPresets(): SavedLookPreset[] {
  try {
    const raw = localStorage.getItem(MY_LOOKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCustomLookPreset(name: string, color: ClipColor, videoFx?: ClipVideoFx): SavedLookPreset {
  const list = loadSavedLookPresets();
  const item: SavedLookPreset = {
    id: `my-look-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim() || 'My Look',
    savedAt: Date.now(),
    color: { ...color },
    videoFx: videoFx ? { ...videoFx } : undefined,
  };
  const next = [item, ...list].slice(0, 60);
  localStorage.setItem(MY_LOOKS_KEY, JSON.stringify(next));
  notify();
  return item;
}

export function deleteCustomLookPreset(id: string): void {
  const next = loadSavedLookPresets().filter((p) => p.id !== id);
  localStorage.setItem(MY_LOOKS_KEY, JSON.stringify(next));
  notify();
}
