import path from 'node:path';
import type { GroqTranscribeRequest, GroqTranscribeWord as Word } from '../shared/types';

export const musicTag = /^(?:[♪♫♬♩🎵🎶\s]+|[[(]\s*(?:music|instrumental|intro|outro|interlude|applause|संगीत)\s*[\])])$/iu;
const credit = /^(?:i\u0307?zlediğiniz için teşekkür(?:ler| ederim| ederiz)|altyaz[ıi] m k|thanks? for watching|thank you for watching|subtitles? (?:by|provided by) .+|subtitles? (?:created )?by the amara org community|देखने के लिए धन्यवाद)$/u;
const normalize = (s: string) => s.normalize().toLowerCase().replace(/[\p{P}\s]+/gu, ' ').trim();
export const isCredit = (text: string) => credit.test(normalize(text));

// Filename hints are used only for a failed auto-detection. Devanagari alone
// is shared by several languages. Never override an explicit language.
export function reviewLanguage(req: GroqTranscribeRequest, detected?: string) {
  if (req.language && req.language !== 'auto') return req.language;
  const title = path.parse(req.filePath).name.replace(/[_-]+/g, ' ');
  const codes: Record<string, string> = { hindi:'hi', punjabi:'pa', urdu:'ur', english:'en', spanish:'es', french:'fr', german:'de' };
  if (detected && Object.hasOwn(codes, detected.toLowerCase())) return codes[detected.toLowerCase()];
  if (/[\u0900-\u097f]/u.test(title) && /(?:^|\s)(?:है|हैं|हूँ|क्या|तेरे|मेरा|तुम|मुझे|तू)(?:\s|$)/u.test(title)) return 'hi';
  return 'auto';
}

// Whisper may return a credit as several tokens, each in a different segment.
// Match complete phrases and leave unrelated words on the same line alone.
export function cleanLyrics(input: Word[]) {
  const words: Word[] = [];
  for (let i = 0; i < input.length;) {
    const w = input[i];
    let skip = 0;
    for (let n = 1; n <= 7 && i + n <= input.length; n++) {
      if (n > 1 && input[i+n-1].startMs - input[i+n-2].endMs > 1500) break;
      const phrase = input.slice(i, i+n).map(item => item.word).join(' ');
      if (isCredit(phrase)) { skip = n; break; }
    }
    if (skip) { i += skip; continue; }
    i++;
    if (musicTag.test(w.word) || w.endMs <= w.startMs) continue;
    // A token stretched over an instrumental must not remain on screen.
    words.push({ ...w, endMs: Math.min(w.endMs, w.startMs + 6000) });
  }
  return words;
}

type Window = { startMs: number; endMs: number };
type Review = { words: Word[]; window?: Window; suspicious: boolean };

// Bound additional Groq audio to a single short excerpt. Keep all offsets in
// source-relative ms, including when the selected clip starts mid-file.
export function planReview(input: Word[], duration: number, rejectedCredit: boolean): Review {
  let words = cleanLyrics(input);
  // A short repeated presentation credit before a long instrumental is
  // different from a repeated lyric within a verse.
  if (words.length >= 2 && words[0].startMs < 1000 &&
      /^(?:प्रस्तुति|presents)$/u.test(normalize(words[0].word)) &&
      normalize(words[1].word) === normalize(words[0].word) &&
      (words[2]?.startMs ?? duration) - words[1].endMs >= 8000) {
    words = words.slice(2);
  }
  if (words.length >= 3 && words[0].startMs >= 8000 &&
      Array.from(normalize(words[0].word)).length <= 3 &&
      words[2].endMs - words[0].startMs > 5000 &&
      (words[3]?.startMs ?? duration) - words[2].endMs >= 8000 &&
      words.slice(0,3).every(w => normalize(w.word) === normalize(words[0].word))) {
    words = words.slice(3);
  }
  const suspect = rejectedCredit || words.length < input.length;
  if (!Number.isFinite(duration) || duration < 8000) return { words, suspicious: suspect };
  const around = (end: number) => {
    const endMs = Math.min(duration, Math.max(28000, end));
    return { startMs: Math.max(0, endMs - 28000), endMs };
  };
  if (!words.length) return { words, suspicious: true, window: around(duration) };

  // An isolated one- or two-word tail after a long break needs independent
  // confirmation. Leave it out of the timeline if the review is inconclusive.
  let tail = words.length - 1;
  while (tail > 0 && words[tail].startMs - words[tail-1].endMs < 8000) tail--;
  const last = words.at(-1)!;
  if (tail > 0 && words.length - tail <= 2 && duration - last.endMs < 6000 &&
      last.endMs - words[tail].startMs < 3000) {
    return { words: words.slice(0, tail), suspicious: true, window: around(duration) };
  }
  // Long instrumental intros can derail auto-detection, or obscure the
  // beginning of the first verse. Include known words as acoustic context.
  if (words[0].startMs >= 12000) {
    return { words, suspicious: suspect, window: around(words[0].startMs + 14000) };
  }
  if (duration - last.endMs > 12000 || suspect) {
    return { words, suspicious: suspect, window: around(Math.min(duration, last.endMs + 20000)) };
  }
  for (let i = 1; i < words.length; i++) {
    const gap = words[i].startMs - words[i-1].endMs;
    if (gap >= 12000) return { words, suspicious: false, window: around(words[i-1].endMs + 21000) };
  }
  return { words, suspicious: false };
}

// Fill uncovered intervals only. Require a phrase, or a matching pair from
// the song (a repeated hook). A retry must not erase a good neighboring verse.
export function mergeReview(base: Word[], retry: Word[], window: Window): Word[] {
  const shifted = cleanLyrics(retry).map(w => ({ ...w, startMs: w.startMs + window.startMs,
    endMs: Math.min(window.endMs, w.endMs + window.startMs) })).filter(w => w.endMs > w.startMs);
  const key = (w: Word) => normalize(w.word);
  // A stretched first syllable sometimes starts during the previous line.
  // Retiming requires the same two words in order, overlapping the original
  // pair, and a shorter first syllable in the independent transcription.
  const first = base.at(-2), second = base.at(-1);
  if (first && second && first.endMs - first.startMs >= 3000 && second.startMs - first.endMs < 500) {
    const match = shifted.findIndex((w,i) => i + 1 < shifted.length &&
      key(w) === key(first) && key(shifted[i+1]) === key(second) &&
      w.startMs > first.startMs + 500 && w.startMs < first.endMs &&
      w.endMs - w.startMs < first.endMs - first.startMs && shifted[i+1].startMs < second.endMs &&
      shifted[i+1].startMs >= w.endMs && shifted[i+1].endMs >= second.startMs);
    if (match !== -1) {
      base = [...base.slice(0,-2), { ...shifted[match], word:first.word, lineStart:true },
        { ...shifted[match+1], word:second.word, lineStart:false }];
    }
  }
  const recovered: Word[] = [];
  let run: Word[] = [];
  const flush = () => {
    const distinct = new Set(run.map(key).filter(Boolean));
    const hook = run.length === 2 && base.some((w, i) => i && key(base[i-1]) === key(run[0]) && key(w) === key(run[1]));
    if (distinct.size >= 3 || (hook && distinct.size === 2) || (!base.length && distinct.size === 2 && run.length >= 4)) {
      run[0].lineStart = true;
      recovered.push(...run);
    }
    run = [];
  };
  let cursor = 0;
  for (const w of shifted) {
    while (cursor < base.length && base[cursor].endMs <= w.startMs) cursor++;
    if (cursor < base.length && base[cursor].startMs < w.endMs) { flush(); continue; }
    if (run.length && w.startMs - run.at(-1)!.endMs > 1800) flush();
    run.push(w);
  }
  flush();
  return [...base, ...recovered].sort((a,b) => a.startMs - b.startMs);
}
