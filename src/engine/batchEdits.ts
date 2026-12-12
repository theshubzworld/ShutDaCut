import type { TimelineClip } from '../../shared/types';
import { useEditorStore } from '../store/editorStore';

type State = ReturnType<typeof useEditorStore.getState>;
type Args = Record<string, unknown>;
type Mode = 'overwrite' | 'shift' | 'ripple';
const end = (c: TimelineClip) => c.timelineStartMs + c.durationMs;
const duration = (clips: TimelineClip[]) => clips.reduce((last, c) => Math.max(last, end(c)), 0);

function patchClip(c: TimelineClip, op: Args) {
  const next = { ...c };
  const number = (key: string, min: number, max = Number.MAX_SAFE_INTEGER) => {
    const value = op[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
      throw new Error(`Invalid ${key} for ${c.name}`);
    return value;
  };
  if (typeof op.trackId === 'string') next.trackId = op.trackId;
  if (op.startMs !== undefined) next.timelineStartMs = Math.round(number('startMs', 0));
  if (op.speed !== undefined) next.speed = number('speed', 0.25, 8);
  if (op.sourceInMs !== undefined) next.sourceStartMs = Math.round(number('sourceInMs', 0));
  if (op.sourceOutMs !== undefined) {
    const span = Math.round(number('sourceOutMs', 50)) - next.sourceStartMs;
    if (span <= 0) throw new Error(`Source Out must follow In for ${c.name}`);
    next.durationMs = Math.max(50, Math.round(span / next.speed));
  } else if (op.durationMs !== undefined) next.durationMs = Math.round(number('durationMs', 50));
  if (op.volume !== undefined) next.volume = number('volume', 0, 2);
  if (typeof op.pitchLock === 'boolean') next.pitchLock = op.pitchLock;
  if (typeof op.disabled === 'boolean') next.disabled = op.disabled;
  if (op.fadeInMs !== undefined) next.fadeInMs = Math.round(number('fadeInMs', 0));
  if (op.fadeOutMs !== undefined) next.fadeOutMs = Math.round(number('fadeOutMs', 0));
  if (op.transform && typeof op.transform === 'object') {
    next.transform = { ...c.transform };
    for (const field of ['x','y','scale','rotation','opacity'] as const) {
      const value = (op.transform as Args)[field];
      if (value === undefined) continue;
      if (typeof value !== 'number' || !Number.isFinite(value) ||
          (field === 'scale' && value <= 0) || (field === 'opacity' && (value < 0 || value > 1)))
        throw new Error(`Invalid ${field} for ${c.name}`);
      next.transform[field] = value;
    }
  }
  return next;
}

function diff(before: TimelineClip, after: TimelineClip) {
  const fields: { field: string; before: unknown; after: unknown }[] = [];
  function change(field: string, from: unknown, to: unknown) {
    if (from !== to) fields.push({ field, before: from, after: to });
  }
  for (const key of ['trackId','timelineStartMs','durationMs','sourceStartMs','speed','pitchLock','volume','disabled','fadeInMs','fadeOutMs'] as const) {
    const fallback = key === 'pitchLock' ? true : false;
    change(key, before[key] ?? fallback, after[key] ?? fallback);
  }
  for (const key of ['x','y','scale','rotation','opacity'] as const) {
    change('transform.' + key, before.transform[key], after.transform[key]);
  }
  return fields;
}

function plan(s: State, args: Args, skipLocked: boolean) {
  if (!Array.isArray(args.operations) || !args.operations.length) throw new Error('operations array is required');
  const mode: Mode = args.collisionMode === 'shift' || args.collisionMode === 'ripple' ? args.collisionMode : 'overwrite';
  const tracks = new Map(s.tracks.map(t => [t.id, t]));
  const planned = new Map(s.clips.map(c => [c.id, c]));
  const direct = new Set<string>();
  const skipped: {clipId: string; name: string; reason: string}[] = [];
  for (const op of args.operations as Args[]) {
    const clip = planned.get(String(op?.clipId ?? ''));
    if (!clip) throw new Error(`Clip not found: ${op?.clipId}`);
    const from = tracks.get(clip.trackId);
    const to = op.trackId === undefined ? from : tracks.get(String(op.trackId));
    if (!from || !to) throw new Error(`Track not found for ${clip.name}`);
    if (from.locked || to.locked) {
      const reason = `Track ${(from.locked ? from : to).shortLabel} is locked`;
      if (!skipLocked) throw new Error(reason);
      skipped.push({clipId: clip.id, name: clip.name, reason});
      continue;
    }
    const kind = clip.kind === 'text' || clip.kind === 'audio' ? clip.kind : 'video';
    if (from !== to && to.type !== kind) throw new Error(`Incompatible track for ${clip.name}`);
    planned.set(clip.id, patchClip(clip, op));
    direct.add(clip.id);
  }

  // Resolve collisions once, in time order, so a multi-clip move cannot stack all
  // displaced neighbors at the same time. Volume-only edits never move anything.
  const warnings: string[] = [];
  const moved = new Set(s.clips.filter(c => {
    const next = planned.get(c.id)!;
    return c.trackId !== next.trackId || c.timelineStartMs !== next.timelineStartMs || c.durationMs !== next.durationMs;
  }).map(c => c.id));
  const affected = new Set([...moved].map(id => planned.get(id)!.trackId));
  for (const trackId of affected) {
    const row = [...planned.values()].filter(c => c.trackId === trackId)
      .sort((a,b) => a.timelineStartMs - b.timelineStartMs || Number(moved.has(b.id)) - Number(moved.has(a.id)));
    let edge = 0;
    let pushed = 0;
    let active = false;
    for (const clip of row) {
      const changed = moved.has(clip.id);
      const start = clip.timelineStartMs + (mode === 'ripple' ? pushed : 0);
      let next = clip;
      if ((changed || active) && start < edge) {
        if (mode === 'overwrite') warnings.push(`Overlap on ${tracks.get(trackId)?.shortLabel} at ${start} ms near ${clip.name}`);
        else {
          pushed += edge - start;
          next = { ...clip, timelineStartMs: edge };
        }
      } else if (start !== clip.timelineStartMs) next = { ...clip, timelineStartMs: start };
      if (next !== clip) planned.set(clip.id, next);
      active = changed || next !== clip || (active && edge > end(clip));
      edge = Math.max(edge, end(next));
    }
  }
  const changes = s.clips.flatMap(clip => {
    const next = planned.get(clip.id)!;
    if (next === clip) return [];
    const fields = diff(clip, next);
    return fields.length ? [{clipId:clip.id, name:clip.name, indirect:!direct.has(clip.id), fields}] : [];
  });
  const clips = s.clips.map(c => planned.get(c.id)!);
  const summary = { projectName:s.projectName, collisionMode:mode, changes, skipped, warnings,
    beforeDurationMs: duration(s.clips), expectedDurationMs:duration(clips), outputPaths: [] as string[] };
  return { clips, summary };
}

type PreviewState = Pick<State,'projectId'|'tracks'|'clips'|'assets'>;
type Preview = { id: string; base: PreviewState; result: ReturnType<typeof plan> };
let pending: Preview | undefined;
const listeners = new Set<() => void>();

function publish(value?: Preview) {
  pending = value;
  for (const listener of listeners) listener();
}

export function subscribePreview(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const currentPreview = () => pending;
function unchanged(base: PreviewState, live: State) {
  return base.projectId === live.projectId && base.clips === live.clips &&
    base.tracks === live.tracks && base.assets === live.assets;
}
useEditorStore.subscribe(live => {
  if (pending && !unchanged(pending.base, live)) publish();
});

export function previewBatch(args: Args) {
  const s = useEditorStore.getState();
  const result = plan(s, args, true);
  const id = crypto.randomUUID();
  const { projectId, tracks, clips, assets } = s;
  publish({id, base:{projectId, tracks, clips, assets}, result});
  return { previewId:id, ...result.summary };
}

export function discardPreview(id: string) {
  if (pending?.id === id) publish();
}

export function applyBatch(args: Args) {
  const s = useEditorStore.getState();
  if (s.isExporting) throw new Error('Wait for the current render to finish.');
  let result: ReturnType<typeof plan>;
  if (args.previewId !== undefined) {
    if (args.operations !== undefined || args.collisionMode !== undefined)
      throw new Error('Pass previewId alone to apply the reviewed edits.');
    if (!pending || pending.id !== args.previewId || !unchanged(pending.base, s))
      throw new Error('Preview expired or timeline changed. Preview these edits again.');
    result = pending.result;
    publish();
  } else result = plan(s, args, false);
  const applied = result.summary.changes.length;
  if (applied) s.applyPlannedClips(result.clips);
  return { applied, ...result.summary };
}
