import type { CaptionWord, ClipTextStyle } from './types';

// Match the native renderer. Progressive styles (karaoke, apple_live, word_reveal)
// light words from startMs onward, while punch/pill styles highlight the active word window.
export function captionWordActive(style: ClipTextStyle, word: CaptionWord, ms: number): boolean {
  if (ms < word.startMs) return false;
  if (style.preset === 'karaoke' || style.preset === 'apple_live' || style.preset === 'word_reveal') {
    return true;
  }
  if (
    style.preset === 'hormozi' ||
    style.preset === 'active_pill' ||
    style.preset === 'poetry_serif' ||
    style.preset === 'glass_card' ||
    style.preset === 'beat_pop'
  ) {
    return ms < word.endMs;
  }
  return false;
}

export function captionAccent(style: ClipTextStyle) {
  return style.preset === 'karaoke' && style.bgColor === style.accentColor ? '#FFFFFF' : style.accentColor;
}
