import type { CaptionPresetId, GroqTranscribeRequest, GroqTranscribeWord, MediaAsset, TimelineClip } from '../../shared/types';
import { useEditorStore } from '../store/editorStore';

type Target = { clip: TimelineClip; filePath: string };

export function transcriptionTargets(clips: TimelineClip[], assets: MediaAsset[], ids: string[]): Target[] {
  const selected = new Set(ids);
  const byId = new Map(assets.map(a => [a.id, a]));
  return clips.flatMap(clip => {
    if (!selected.has(clip.id) || !clip.assetId || (clip.kind !== 'audio' && clip.kind !== 'video')) return [];
    const asset = byId.get(clip.assetId);
    return asset?.hasAudio && asset.filePath ? [{ clip, filePath: asset.filePath }] : [];
  }).sort((a, b) => a.clip.timelineStartMs - b.clip.timelineStartMs);
}

// Freeze the selection at click time. A changed or relinked clip must never
// receive timestamps from a previous edit, even if it has the same ID.
function stillCurrent({ clip, filePath }: Target) {
  const state = useEditorStore.getState();
  return state.clips.includes(clip) && state.assets.some(a => a.id === clip.assetId && a.filePath === filePath);
}

export async function transcribeSelection(
  targets: Target[],
  settings: Omit<GroqTranscribeRequest, 'filePath' | 'sourceStartMs' | 'sourceDurationMs'>,
  preset: CaptionPresetId,
  wordsPerLine: number,
  progress?: (status: string) => void
) {
  const results: { target: Target; words: GroqTranscribeWord[]; language?: string }[] = [];
  const issues: string[] = [];
  const notices: string[] = [];
  for (const [i, target] of targets.entries()) {
    const { clip, filePath } = target;
    progress?.(`Transcribing ${i + 1}/${targets.length} · ${clip.name}`);
    try {
      if (!stillCurrent(target)) throw new Error('Clip changed. Please retry.');
      const sourceDurationMs = clip.durationMs * clip.speed;
      const res = await window.shutdacut!.transcribeGroq({
        ...settings, filePath, sourceStartMs: clip.sourceStartMs, sourceDurationMs,
      });
      if (!res.ok) throw new Error(res.error || 'Transcription failed');
      if (res.notice) notices.push(clip.name + ' · ' + res.notice);
      const words = res.words.filter(w => w.word.trim() && Number.isFinite(w.startMs) && Number.isFinite(w.endMs)
        && w.endMs > w.startMs && w.endMs > 0 && w.startMs < sourceDurationMs)
        .map(w => ({ word: w.word, lineStart: w.lineStart, startMs: clip.sourceStartMs + Math.max(0, w.startMs),
          endMs: clip.sourceStartMs + Math.min(sourceDurationMs, w.endMs) }));
      if (!words.length) throw new Error('No timed vocals or speech detected');
      results.push({ target, words, language: res.language });
    } catch (error) {
      issues.push(`${clip.name} — ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const valid = results.filter(({ target }) => {
    if (stillCurrent(target)) return true;
    issues.push(`${target.clip.name} changed. Please retry.`);
    return false;
  });
  const ids = new Set(valid.map(r => r.target.clip.id));
  if (valid.length) {
    useEditorStore.getState().setTranscriptBatch(valid.map(r => ({ clipId: r.target.clip.id, words: r.words, lyric: settings.mode === 'lyrics' })), preset, wordsPerLine);
  }
  const captionCount = useEditorStore.getState().clips.filter(c => c.captionSourceId && ids.has(c.captionSourceId)).length;
  const words = valid.flatMap(r => r.words);
  return {
    processed: valid.length, issues, notices, captionCount, wordCount: words.length,
    language: valid[0]?.language, fullText: words.map(w => w.word).join(' '),
  };
}
