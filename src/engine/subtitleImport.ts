import type { CaptionWord } from '../../shared/types';

export interface ParsedSubtitleCue {
  startMs: number;
  endMs: number;
  text: string;
  words: CaptionWord[];
}

function buildInterpolatedWords(text: string, startMs: number, endMs: number): CaptionWord[] {
  const parts = text.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return [];
  const dur = Math.max(80, endMs - startMs);
  const step = dur / parts.length;
  return parts.map((word, idx) => {
    const ws = Math.round(startMs + idx * step);
    const we = Math.max(ws + 1, Math.round(startMs + (idx + 1) * step));
    return { word, startMs: ws, endMs: we };
  });
}

function parseSrtTimeMs(h: string, m: string, s: string, ms: string): number {
  const frac = ms.padEnd(3, '0').slice(0, 3);
  return (Number(h) * 3600 + Number(m) * 60 + Number(s)) * 1000 + Number(frac);
}

function parseSrt(raw: string): ParsedSubtitleCue[] {
  const blocks = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split(/\n{2,}/);
  const cues: ParsedSubtitleCue[] = [];
  const timeRe = /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/;

  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;
    const tIdx = lines.findIndex((l) => timeRe.test(l));
    if (tIdx < 0) continue;
    const m = lines[tIdx].match(timeRe);
    if (!m) continue;
    const startMs = parseSrtTimeMs(m[1], m[2], m[3], m[4]);
    const endMs = parseSrtTimeMs(m[5], m[6], m[7], m[8]);
    const text = lines
      .slice(tIdx + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text || endMs <= startMs) continue;
    cues.push({
      startMs,
      endMs,
      text,
      words: buildInterpolatedWords(text, startMs, endMs),
    });
  }
  return cues.sort((a, b) => a.startMs - b.startMs);
}

function parseLrc(raw: string): ParsedSubtitleCue[] {
  const lines = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  let offsetMs = 0;
  const entries: Array<{ startMs: number; text: string }> = [];
  const offsetRe = /^\[offset:\s*([+-]?\d+)\s*\]$/i;
  const stampRe = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const offM = line.match(offsetRe);
    if (offM) {
      offsetMs = Number(offM[1]) || 0;
      continue;
    }
    const stamps: number[] = [];
    let match: RegExpExecArray | null;
    stampRe.lastIndex = 0;
    while ((match = stampRe.exec(line)) !== null) {
      const min = Number(match[1]);
      const sec = Number(match[2]);
      const fracStr = match[3] || '0';
      const ms = fracStr.length === 2 ? Number(fracStr) * 10 : Number(fracStr.padEnd(3, '0').slice(0, 3));
      stamps.push((min * 60 + sec) * 1000 + ms);
    }
    if (stamps.length === 0) continue;
    const text = line.replace(stampRe, '').replace(/\s+/g, ' ').trim();
    for (const st of stamps) {
      entries.push({ startMs: Math.max(0, st - offsetMs), text });
    }
  }

  entries.sort((a, b) => a.startMs - b.startMs);
  const cues: ParsedSubtitleCue[] = [];
  for (let i = 0; i < entries.length; i++) {
    const cur = entries[i];
    if (!cur.text) continue; // blank timestamp lines act as explicit end-of-line markers!
    const next = entries[i + 1];
    const defaultEnd = cur.startMs + Math.max(2200, Math.min(5500, cur.text.split(/\s+/).length * 650));
    const endMs = next && next.startMs > cur.startMs + 120 ? Math.min(next.startMs, cur.startMs + 8000) : defaultEnd;
    cues.push({
      startMs: cur.startMs,
      endMs,
      text: cur.text,
      words: buildInterpolatedWords(cur.text, cur.startMs, endMs),
    });
  }
  return cues;
}

/**
 * Parses SubRip (.srt) or synced LRC (.lrc) lyrics into timed caption cues.
 */
export function parseSubtitleFile(raw: string): ParsedSubtitleCue[] {
  if (!raw || !raw.trim()) return [];
  if (/\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->/.test(raw)) {
    return parseSrt(raw);
  }
  if (/\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/.test(raw)) {
    return parseLrc(raw);
  }
  return [];
}
