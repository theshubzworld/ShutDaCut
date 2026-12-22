import type { CaptionWord, ClipTextStyle, TimelineClip, TranscriptWord } from '../../shared/types';
import { sourceOffsetMs, timelineOffsetMs } from '../../shared/speedCurves';

const endOf = (clip: TimelineClip) => clip.timelineStartMs + clip.durationMs;
const media = (clip: TimelineClip) => clip.kind === 'audio' || clip.kind === 'video';
const shift = <T extends CaptionWord>(word: T, by: number): T =>
  ({ ...word, startMs: word.startMs + by, endMs: word.endMs + by });

function retokenize(tokens: string[], anchors: CaptionWord[]): CaptionWord[] {
  // Keep exact positions for spelling edits and one-for-one translations.
  if (tokens.length === anchors.length) return anchors.map((w,i) => ({ ...w, word: tokens[i] }));
  // Preserve unchanged words around an insertion/deletion. Interpolate only
  // the changed span, using the actual word edges instead of the cue length.
  let head = 0, tail = 0;
  const max = Math.min(tokens.length, anchors.length);
  while (head < max && tokens[head] === anchors[head].word) head++;
  while (tail < max - head && tokens.at(-1-tail) === anchors.at(-1-tail)!.word) tail++;
  if (head + tail === anchors.length) {
    if (head) head--;
    else tail--;
  }
  const from = anchors.slice(head, anchors.length - tail);
  const count = tokens.length - head - tail;
  const result = anchors.slice(0, head);
  // When a translation expands, split individual words without turning a
  // pause between them into a sustained highlight.
  if (count > from.length) {
    for (const [i, anchor] of from.entries()) {
      const first = Math.round(i * count / from.length);
      const last = Math.round((i + 1) * count / from.length);
      const step = (anchor.endMs - anchor.startMs) / (last - first);
      for (let j = first; j < last; j++) {
        const startMs = Math.round(anchor.startMs + (j - first) * step);
        const endMs = Math.round(anchor.startMs + (j + 1 - first) * step);
        result.push({ word: tokens[head + j], startMs, endMs: Math.max(startMs + 1, endMs) });
      }
    }
    return result.concat(anchors.slice(anchors.length - tail));
  }
  const edge = (index: number, end: boolean) => {
    const offset = index * from.length / count;
    const i = end ? Math.ceil(offset) - 1 : Math.floor(offset);
    const w = from[i];
    return Math.round(w.startMs + (offset - i) * (w.endMs - w.startMs));
  };
  for (let i = 0; i < count; i++) {
    const startMs = edge(i, false);
    result.push({ word: tokens[head + i], startMs, endMs: Math.max(startMs + 1, edge(i + 1, true)) });
  }
  return result.concat(anchors.slice(anchors.length - tail));
}

export function editCaption(clip: TimelineClip, patch: Partial<ClipTextStyle>): TimelineClip {
  if (!clip.textStyle) return clip;
  const textStyle = { ...clip.textStyle, ...patch };
  if (patch.text === undefined) return { ...clip, textStyle };
  const name = patch.text.slice(0, 28) || 'Caption';
  if (patch.words) return { ...clip, name, textStyle, captionTiming: undefined };
  const timing = clip.captionTiming ?? clip.textStyle.words?.map(w => shift(w, -clip.timelineStartMs));
  if (timing?.length) {
    const tokens = patch.text.trim().split(/\s+/).filter(Boolean);
    textStyle.words = retokenize(tokens, timing).map(w => shift(w, clip.timelineStartMs));
  }
  return { ...clip, name, textStyle, captionTiming: timing };
}

function sourceTime(clip: TimelineClip, ms: number) {
  return clip.sourceStartMs + sourceOffsetMs(clip, ms - clip.timelineStartMs);
}

function timelineTime(clip: TimelineClip, sourceMs: number) {
  return Math.round(clip.timelineStartMs + timelineOffsetMs(clip, sourceMs - clip.sourceStartMs));
}

// Reproject using source coordinates. Older projects have only timeline times,
// so capture the source position before their first edit.
export function projectWord(word: TranscriptWord, before: TimelineClip, after: TimelineClip): TranscriptWord | null {
  const sourceStartMs = Math.max(after.sourceStartMs, word.sourceStartMs ?? sourceTime(before, word.startMs));
  const sourceEndMs = Math.min(after.sourceStartMs + after.durationMs * after.speed,
    word.sourceEndMs ?? sourceTime(before, word.endMs));
  if (sourceEndMs <= sourceStartMs) return null;
  const startMs = timelineTime(after, sourceStartMs);
  const endMs = timelineTime(after, sourceEndMs);
  if (endMs <= startMs) return null;
  return { ...word, clipId: after.id, startMs, endMs, sourceStartMs, sourceEndMs };
}

function sliceCue(
  cue: TimelineClip,
  next: TimelineClip,
  mapTime: (ms: number) => number,
  lo: number,
  hi: number,
  allowExtend = false
) {
  const style = cue.textStyle!;
  const mappedStart = mapTime(cue.timelineStartMs);
  const mappedEnd = mapTime(endOf(cue));
  const start = allowExtend ? lo : Math.max(lo, mappedStart);
  const end = allowExtend ? hi : Math.min(hi, mappedEnd);
  if (end <= start) return null;
  const project = (w: CaptionWord) => ({
    ...w, startMs: Math.max(start, mapTime(w.startMs)), endMs: Math.min(end, mapTime(w.endMs)),
  });
  const words = style.words?.map(project).filter(w => w.endMs > w.startMs);
  if (style.words?.length && !words?.length) return null;
  const reduced = Boolean(words && words.length !== style.words?.length);
  const text = reduced ? words!.map(w => w.word).join(' ').replace(/\s+([,.;!?।])/gu, '$1') : style.text;
  const timelineStartMs =
    reduced && words?.length && (!allowExtend || start > mappedStart) ? words[0].startMs : start;
  const finalEnd =
    reduced && words?.length && (!allowExtend || end < mappedEnd) ? words.at(-1)!.endMs : end;
  const durationMs = Math.max(35, finalEnd - timelineStartMs);
  const timing = cue.captionTiming?.map(w => project(shift(w, cue.timelineStartMs)))
    .filter(w => w.endMs > w.startMs).map(w => shift(w, -timelineStartMs));
  return {
    ...next, timelineStartMs, durationMs, sourceDurationMs: durationMs,
    name: reduced ? text.slice(0, 28) : next.name,
    captionOriginalText: cue.captionOriginalText === style.text ? text : cue.captionOriginalText,
    captionTiming: timing?.length ? timing : undefined,
    textStyle: { ...next.textStyle!, text, words },
  };
}

export type Pieces = Map<string, TimelineClip[]>;

// Duplicate/paste creates fresh objects in source order. Never leave the
// copy bound to the original song, even when only a caption was copied.
export function bindCopiedCaptions(
  originals: TimelineClip[], copies: TimelineClip[], transcript: TranscriptWord[], makeId: (prefix: string) => string
) {
  const mapping = new Map(originals.map((c,i) => [c.id, {
    id: copies[i].id, delta: copies[i].timelineStartMs - c.timelineStartMs,
  }]));
  for (const [i, copy] of copies.entries()) {
    if (copy.captionSourceId) copy.captionSourceId = mapping.get(copy.captionSourceId)?.id;
    if (copy.textStyle?.words) {
      const delta = copy.timelineStartMs - originals[i].timelineStartMs;
      copy.textStyle.words = copy.textStyle.words.map(w => shift(w, delta));
    }
  }
  return transcript.flatMap(w => {
    const dest = mapping.get(w.clipId);
    return dest ? [{ ...shift(w,dest.delta), id: makeId('gw'), clipId: dest.id }] : [];
  });
}

type Before = { clips: TimelineClip[]; transcriptWords: TranscriptWord[]; syncCaptionsWithSpeed: boolean };

// Only timeline edits pass here. History, project loading, waveform sync and
// transcription already supply complete snapshots and must not be mapped twice.
export function followCaptionEdits(
  before: Before, edited: TimelineClip[], pieces: Pieces, makeId: (prefix: string) => string
) {
  const old = new Map(before.clips.map(c => [c.id, c]));
  const next = new Map(edited.map(c => [c.id, c]));
  const changed: Pieces = new Map();
  const moves = new Map<string, number>();
  for (const c of before.clips) {
    if (!media(c)) continue;
    const n = next.get(c.id);
    if (pieces.has(c.id)) changed.set(c.id, pieces.get(c.id)!);
    else if (!n) changed.set(c.id, []);
    else if (c !== n) {
      const rateChanged = c.speed !== n.speed || c.speedCurve !== n.speedCurve ||
        c.speedCurvePoints !== n.speedCurvePoints || c.curveWindow !== n.curveWindow;
      const sameRange = c.sourceStartMs === n.sourceStartMs &&
        Math.abs(c.durationMs * c.speed - n.durationMs * n.speed) < 5;
      const moveOnly = c.sourceStartMs === n.sourceStartMs && c.durationMs === n.durationMs && !rateChanged;
      if (moveOnly || (!before.syncCaptionsWithSpeed && rateChanged && sameRange)) {
        if (n.timelineStartMs !== c.timelineStartMs) moves.set(c.id, n.timelineStartMs - c.timelineStartMs);
      } else changed.set(c.id, [n]);
    }
  }

  const transcriptWords = changed.size || moves.size ? before.transcriptWords.flatMap(w => {
    const delta = moves.get(w.clipId);
    if (delta) return [shift(w, delta)];
    const destinations = changed.get(w.clipId);
    if (!destinations) return [w];
    const out: TranscriptWord[] = [];
    for (const part of destinations) {
      const projected = projectWord(w, old.get(w.clipId)!, part);
      if (projected) out.push(out.length ? { ...projected, id: makeId('gw') } : projected);
    }
    return out;
  }).sort((a,b) => a.startMs - b.startMs) : before.transcriptWords;

  const splitText = new Map<string, TimelineClip>();
  for (const [id, parts] of pieces) {
    const original = old.get(id);
    if (original?.kind === 'text') for (const part of parts) splitText.set(part.id, original);
  }
  const clips = edited.flatMap(n => {
    if (n.kind !== 'text' || !n.textStyle || n.textStyle.titleTemplate) return [n];
    const c = splitText.get(n.id) ?? old.get(n.id);
    if (!c?.textStyle) return [n];
    const source = c.captionSourceId && old.get(c.captionSourceId);
    const move = source && moves.get(source.id);
    if (move) {
      const timelineStartMs = Math.max(0, c.timelineStartMs + move);
      return [{ ...n, timelineStartMs, textStyle: { ...n.textStyle,
        words: c.textStyle.words?.map(w => shift(w, timelineStartMs - c.timelineStartMs)) } }];
    }
    const destinations = source && changed.get(source.id);
    if (source && destinations) {
      // The source owns the shift even when both it and its captions are selected.
      if (c.id !== n.id) return [];
      const cues: TimelineClip[] = [];
      for (const part of destinations) {
        const mapTime = (ms: number) => timelineTime(part, sourceTime(source, ms));
        const projected = sliceCue(c, n, mapTime, part.timelineStartMs, endOf(part));
        if (projected) cues.push({ ...projected, id: cues.length ? makeId('cap') : c.id, captionSourceId: part.id });
      }
      return cues;
    }
    if (!c.textStyle.words?.length && !c.captionTiming?.length) return [n];
    if (n.durationMs !== c.durationMs || splitText.has(n.id)) {
      const projected = sliceCue(c, n, ms => ms, n.timelineStartMs, endOf(n), !splitText.has(n.id));
      return projected ? [projected] : [];
    }
    const delta = n.timelineStartMs - c.timelineStartMs;
    return delta ? [{ ...n, textStyle: { ...n.textStyle, words: c.textStyle.words?.map(w => shift(w, delta)) } }] : [n];
  });
  return { clips, transcriptWords };
}
