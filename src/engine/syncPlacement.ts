import type { TimelineClip, TimelineMarker, Track, TranscriptWord } from '../../shared/types';

interface Timeline {
  clips: TimelineClip[];
  tracks: Track[];
  markers: TimelineMarker[];
  transcriptWords: TranscriptWord[];
}

// Link groups and caption sources form one movement unit. Every requested
// offset in that unit must agree before changing anything in the editor.
export function planSyncPlacement(state: Timeline, starts: Map<string, number>) {
  const group = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  const clips = new Map(state.clips.map(c => [c.id, c]));
  const locked = new Set(state.tracks.filter(t => t.locked).map(t => t.id));
  for (const c of state.clips) {
    if (c.groupId) {
      if (!group.has(c.groupId)) group.set(c.groupId, []);
      group.get(c.groupId)!.push(c.id);
    }
    if (c.captionSourceId) {
      if (!children.has(c.captionSourceId)) children.set(c.captionSourceId, []);
      children.get(c.captionSourceId)!.push(c.id);
    }
  }
  const deltas = new Map<string, number>();
  let earliest = 0;
  for (const [id, start] of starts) {
    const delta = Math.round(start - clips.get(id)!.timelineStartMs);
    const pending = [id];
    while (pending.length) {
      const key = pending.pop()!;
      if (deltas.has(key)) {
        if (deltas.get(key) !== delta) throw new Error('Linked clips need different offsets. Ungroup them before syncing.');
        continue;
      }
      const clip = clips.get(key)!;
      deltas.set(key, delta);
      earliest = Math.min(earliest, clip.timelineStartMs + delta);
      if (clip.groupId) {
        pending.push(...(group.get(clip.groupId) ?? []));
        group.delete(clip.groupId);
      }
      pending.push(...(children.get(key) ?? []));
    }
  }
  const shift = (id: string) => deltas.has(id) ? deltas.get(id)! - earliest : 0;
  const moveWord = <T extends { startMs: number; endMs: number }>(word: T, by: number) =>
    by ? { ...word, startMs: word.startMs + by, endMs: word.endMs + by } : word;
  const next = state.clips.map(c => {
    const by = shift(c.id);
    if (!by) return c;
    if (locked.has(c.trackId)) throw new Error('A linked track is locked. Unlock it before syncing.');
    const moved = { ...c, timelineStartMs: c.timelineStartMs + by };
    if (c.textStyle?.words) moved.textStyle = { ...c.textStyle, words: c.textStyle.words.map(w => moveWord(w, by)) };
    return moved;
  });
  for (const clip of next) {
    if (!shift(clip.id) || clip.kind === 'audio') continue;
    if (next.some(c => c.trackId === clip.trackId && shift(c.id) !== shift(clip.id) &&
        c.timelineStartMs < clip.timelineStartMs + clip.durationMs &&
        clip.timelineStartMs < c.timelineStartMs + c.durationMs)) {
      throw new Error('Sync would overlap clips on a visual track. Move them to separate tracks first.');
    }
  }
  return {
    clips: next,
    transcriptWords: state.transcriptWords.map(w => moveWord(w, shift(w.clipId))).sort((a,b) => a.startMs - b.startMs),
    markers: state.markers.map(m => m.beatSourceId ? { ...m, timeMs: m.timeMs + shift(m.beatSourceId) } : m)
      .sort((a,b) => a.timeMs - b.timeMs),
  };
}
