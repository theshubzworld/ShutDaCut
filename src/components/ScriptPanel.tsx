import { currentProjectRef } from '../engine/projectRef';
import React, { useEffect, useMemo, useState } from 'react';
import {
  Captions,
  Download,
  KeyRound,
  Languages,
  Loader2,
  Music2,
  Plus,
  Scissors,
  Search,
  Sparkles,
} from 'lucide-react';
import type { CaptionPresetId, GroqWhisperModel } from '../../shared/types';
import { getPlayheadMs, subscribePlayhead } from '../engine/playheadClock';
import { CAPTION_PRESETS, useEditorStore } from '../store/editorStore';

function formatBracketTime(ms: number): string {
  const s = Math.max(0, ms / 1000);
  const m = Math.floor(s / 60);
  const rem = (s % 60).toFixed(2);
  return `${String(m).padStart(2, '0')}:${rem.padStart(5, '0')}`;
}

export const ScriptPanel: React.FC<{ width: number }> = ({ width }) => {
  const {
    projectName,
    assets,
    tracks,
    clips,
    selectedClipId,
    transcriptWords,
    setTranscriptWordsFromGroq,
    applyTranslatedCaptions,
    buildSrtContent,
    toggleTranscriptWordDeleted,
    markAllFillerWordsDeleted,
    applyTranscriptCuts,
    generateCaptionsFromTranscript,
    updateClipTextStyle,
    deleteClip,
    selectClip,
    addTextClip,
    setPlayheadMs,
    pushToast,
  } = useEditorStore();

  const [tab, setTab] = useState<'script' | 'words' | 'captions'>('script');
  const [search, setSearch] = useState('');
  const [captionPreset, setCaptionPreset] = useState<CaptionPresetId>('minimal');
  const [wordsPerLine, setWordsPerLine] = useState(4);
  const [quickTitle, setQuickTitle] = useState('The blend of speed and control.');
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);

  // Groq Whisper Subtitles & Lyrics state (Recordme-grade controls)
  const [provider, setProvider] = useState<'local' | 'groq'>('local');
  const [groqKey, setGroqKey] = useState('');
  const [showKeyInput, setShowKeyInput] = useState(false);
  const [groqModel, setGroqModel] = useState<GroqWhisperModel>('whisper-large-v3-turbo');
  const [groqLanguage, setGroqLanguage] = useState<string>('auto');
  const [groqMode, setGroqMode] = useState<'speech' | 'lyrics'>('speech');
  const [promptHint, setPromptHint] = useState('');
  const [transcribing, setTranscribing] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [translateTarget, setTranslateTarget] = useState<string>('Hinglish (Romanized Hindi)');
  const [groqStatus, setGroqStatus] = useState('');

  useEffect(() => {
    window.shutdacut?.getGroqKey().then((k) => {
      if (k) setGroqKey(k);
    });
  }, []);

  // Prefer live T1 caption clips (inline-editable!), falling back to transcript word blocks
  const captionClips = useMemo(() => {
    const q = search.trim().toLowerCase();
    return clips
      .filter(c => c.kind === 'text' && !c.disabled && !c.textStyle?.titleTemplate && c.textStyle?.text.trim()
        && tracks.some(t => t.id === c.trackId && !t.hidden))
      .sort((a, b) => a.timelineStartMs - b.timelineStartMs)
      .filter((c) => (!q ? true : c.textStyle!.text.toLowerCase().includes(q)));
  }, [clips, tracks, search]);

  const blocks = useMemo(() => {
    if (clips.some(c => c.kind === 'text' && !c.textStyle?.titleTemplate)) {
      return captionClips.map((c) => ({
        id: c.id,
        clipId: c.id,
        startMs: c.timelineStartMs,
        endMs: c.timelineStartMs + c.durationMs,
        text: c.textStyle!.text,
      }));
    }
    const out: Array<{
      id: string;
      clipId?: string;
      startMs: number;
      endMs: number;
      text: string;
    }> = [];
    for (let i = 0; i < transcriptWords.length; i += 6) {
      const slice = transcriptWords.slice(i, i + 6);
      if (slice.length === 0) continue;
      out.push({
        id: slice[0].id,
        startMs: slice[0].startMs,
        endMs: slice[slice.length - 1].endMs,
        text: slice.map((w) => w.word).join(' '),
      });
    }
    const q = search.trim().toLowerCase();
    return q ? out.filter((b) => b.text.toLowerCase().includes(q)) : out;
  }, [captionClips, clips, transcriptWords, search]);

  // Only re-render when the active script paragraph actually changes (0 re-renders per frame!)
  useEffect(() => {
    const syncBlock = (ms: number) => {
      const hit = blocks.find((b) => ms >= b.startMs && ms < b.endMs)?.id ?? null;
      setActiveBlockId((prev) => (prev === hit ? prev : hit));
    };
    syncBlock(getPlayheadMs());
    return subscribePlayhead(syncBlock);
  }, [blocks]);

  const deletedCount = transcriptWords.filter((w) => w.deleted).length;

  const findTargetAudioClip = () =>
    clips.find((c) => c.id === selectedClipId && (c.kind === 'video' || c.kind === 'audio')) ||
    clips.find((c) => c.kind === 'video' || c.kind === 'audio');

  const handleGroqTranscribe = async () => {
    const target = findTargetAudioClip();
    if (!target || !target.assetId) {
      pushToast('Add a video or audio clip to the timeline first', 'info');
      return;
    }
    const asset = assets.find((a) => a.id === target.assetId);
    if (!asset || !asset.hasAudio) {
      pushToast('Selected clip has no audio stream to transcribe', 'info');
      return;
    }
    if (!window.shutdacut) {
      pushToast('Groq Whisper runs inside the Electron desktop app', 'info');
      return;
    }
    if (provider === 'groq' && !groqKey.trim()) {
      setShowKeyInput(true);
      pushToast('Enter a Groq key or select Local only.', 'info');
      return;
    }
    setTranscribing(true);
    setGroqStatus(
      provider === 'groq'
        ? 'Extracting audio & transcribing (Groq + offline fallback)…'
        : 'Extracting audio & running offline local Whisper…'
    );
    try {
      if (provider === 'groq' && groqKey.trim()) {
        await window.shutdacut.saveGroqKey(groqKey.trim());
      }
      const res = await window.shutdacut.transcribeGroq({
        filePath: asset.filePath,
        provider,
        apiKey: provider === 'groq' ? groqKey.trim() : undefined,
        sourceStartMs: target.sourceStartMs,
        sourceDurationMs: target.durationMs * target.speed,
        model: groqModel,
        mode: groqMode,
        language: groqLanguage,
        promptHint: promptHint.trim() || undefined,
      });
      if (!res.ok) {
        setGroqStatus(res.error || 'Transcription failed');
        pushToast(res.error || 'Transcription failed', 'error');
        return;
      }
      if (res.words.length === 0) {
        setGroqStatus('No speech or vocals detected in this clip');
        pushToast('No speech or vocals detected in this clip', 'info');
        return;
      }
      const chosenPreset: CaptionPresetId = groqMode === 'lyrics' ? 'hormozi' : captionPreset;
      if (!useEditorStore.getState().clips.includes(target)) {
        setGroqStatus('The clip changed during transcription. Please retry.');
        return;
      }
      setTranscriptWordsFromGroq(target.id, res.words.map(w => ({ ...w, startMs: w.startMs + target.sourceStartMs, endMs: w.endMs + target.sourceStartMs })), chosenPreset, wordsPerLine);
      const sec = res.elapsedMs ? `${(res.elapsedMs / 1000).toFixed(1)}s` : '';
      const langTag = res.language ? ` · ${res.language}` : '';
      const cueCount = useEditorStore.getState().clips.filter(c => c.captionSourceId === target.id).length;
      setGroqStatus(`${cueCount} synced lines${sec ? ` in ${sec}` : ''}${langTag}`);
    } catch (err) {
      setGroqStatus(`Transcription error: ${String(err)}`);
      pushToast(`Transcription error: ${String(err)}`, 'error');
    } finally {
      setTranscribing(false);
    }
  };

  const handleExportSrt = async () => {
    const srt = buildSrtContent();
    if (!srt.trim()) {
      pushToast('Generate subtitles or captions first before exporting .SRT', 'info');
      return;
    }
    if (window.shutdacut) {
      const saved = await window.shutdacut.exportSrtFile(srt, projectName, currentProjectRef());
      if (saved) pushToast('Exported .SRT subtitles!', 'success');
    }
  };

  return (
    <aside
      style={{ width }}
      className="h-full shrink-0 studio-panel flex flex-col"
    >
      {/* Tabs Header */}
      <div className="h-9 px-2 border-b border-[var(--hairline)] flex items-center justify-between shrink-0">
        <div className="flex items-center gap-0.5 h-full">
          {(
            [
              { id: 'script', label: 'Script' },
              { id: 'words', label: 'Cut Words' },
              { id: 'captions', label: 'Captions' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`relative h-full px-2 text-[11px] font-medium transition-colors ${
                tab === t.id ? 'text-[#F1F3F5]' : 'text-[#636976] hover:text-[#9AA0AC]'
              }`}
            >
              {t.label}
              {tab === t.id && <span className="absolute bottom-0 inset-x-1.5 h-[2px] bg-signal-500" />}
            </button>
          ))}
        </div>

        <button
          onClick={() => setShowKeyInput((v) => !v)}
          className={`p-1 rounded transition-colors ${
            groqKey ? 'text-emerald-500 hover:bg-carbon-750' : 'text-signal-500 hover:bg-carbon-750'
          }`}
          title={groqKey ? 'Groq API Key configured (click to edit)' : 'Add free Groq API Key'}
        >
          <KeyRound className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Groq Subtitles & Lyrics Controls */}
      {tab !== 'captions' && (
        <div className="p-2.5 border-b border-[var(--hairline)] space-y-2 shrink-0 bg-carbon-900/40">
          <label className="flex items-center justify-between gap-2 text-xs">
            Transcription
            <select className="rounded bg-carbon-850 px-2 py-1" value={provider} disabled={transcribing}
              onChange={e => { setProvider(e.target.value as 'local' | 'groq'); setGroqStatus(''); }}>
              <option value="local">Local only</option>
              <option value="groq">Groq cloud</option>
            </select>
          </label>
          <p className="text-[11px] text-[#A9AFBC] break-words">
            {provider === 'local' ? 'Uses an installed Whisper model. Audio stays on this device.'
              : `Sends the selected audio to Groq (${((findTargetAudioClip()?.durationMs ?? 0) * (findTargetAudioClip()?.speed ?? 1) / 1000).toFixed(1)}s). Translation also uses Groq.`}
          </p>
          {showKeyInput && (
            <div className="space-y-1 p-2 rounded bg-carbon-900 border border-signal-500/40">
              <div className="flex items-center justify-between text-[10px]">
                <span className="font-semibold text-[#F1F3F5]">Groq API Key</span>
                <span className="text-[#636976]">console.groq.com/keys</span>
              </div>
              <input
                type="password"
                value={groqKey}
                onChange={(e) => setGroqKey(e.target.value)}
                onBlur={() => window.shutdacut?.saveGroqKey(groqKey.trim())}
                placeholder="gsk_…"
                className="w-full h-6 px-2 rounded bg-carbon-850 border border-[var(--hairline-strong)] text-[11px] font-mono text-[#F1F3F5] outline-none"
              />
            </div>
          )}

          {showKeyInput && <button type="button" className="text-xs text-signal-400"
            onClick={async () => { await window.shutdacut?.saveGroqKey(''); setGroqKey(''); setProvider('local'); }}>
            Remove saved key
          </button>}
          {/* Speech vs Song Lyrics Mode */}
          <div className="grid grid-cols-2 gap-1">
            <button
              onClick={() => {
                setGroqMode('speech');
                setGroqModel('whisper-large-v3-turbo');
              }}
              className={`h-6 rounded text-[10px] font-semibold border flex items-center justify-center gap-1 ${
                groqMode === 'speech'
                  ? 'bg-carbon-750 text-[#F1F3F5] border-signal-500/60'
                  : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)]'
              }`}
            >
              <Captions className="w-3 h-3 text-signal-500" /> Subtitles
            </button>
            <button
              onClick={() => {
                setGroqMode('lyrics');
                setGroqModel('whisper-large-v3');
              }}
              className={`h-6 rounded text-[10px] font-semibold border flex items-center justify-center gap-1 ${
                groqMode === 'lyrics'
                  ? 'bg-carbon-750 text-[#F1F3F5] border-signal-500/60'
                  : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)]'
              }`}
            >
              <Music2 className="w-3 h-3 text-signal-500" /> Song Lyrics
            </button>
          </div>

          <div className="grid grid-cols-3 gap-1 min-w-0">
            <select disabled={provider === 'local'}
              value={provider === 'local' ? 'local' : groqModel}
              onChange={(e) => setGroqModel(e.target.value as GroqWhisperModel)}
              className="w-full min-w-0 h-6 px-1 rounded bg-carbon-900 border border-[var(--hairline)] text-[10px] font-mono text-[#F1F3F5] outline-none truncate"
              title="Groq Whisper model (large-v3 is best for songs, Hindi, Punjabi, Hinglish)"
            >
              {provider === 'local' && <option value="local">Local</option>}
              <option value="whisper-large-v3-turbo">v3-turbo</option>
              <option value="whisper-large-v3">large-v3</option>
            </select>

            <select
              value={groqLanguage}
              onChange={(e) => setGroqLanguage(e.target.value)}
              className="w-full min-w-0 h-6 px-1 rounded bg-carbon-900 border border-[var(--hairline)] text-[10px] text-[#F1F3F5] outline-none truncate"
              title="Spoken / sung language"
            >
              <option value="auto">Auto Lang</option>
              <option value="en">English</option>
              <option value="hi">Hindi</option>
              <option value="ur">Urdu</option>
              <option value="pa">Punjabi</option>
              <option value="es">Spanish</option>
              <option value="fr">French</option>
              <option value="de">German</option>
            </select>

            <select
              value={wordsPerLine}
              onChange={(e) => setWordsPerLine(Number(e.target.value))}
              className="w-full min-w-0 h-6 px-1 rounded bg-carbon-900 border border-[var(--hairline)] text-[10px] font-mono text-[#F1F3F5] outline-none truncate"
              title="Max words per subtitle line"
            >
              <option value={2}>2 w/line</option>
              <option value={3}>3 w/line</option>
              <option value={4}>4 w/line</option>
              <option value={5}>5 w/line</option>
              <option value={6}>6 w/line</option>
            </select>
          </div>

          <input
            type="text"
            value={promptHint}
            onChange={(e) => setPromptHint(e.target.value)}
            placeholder="Optional hint (e.g. Romanized Hinglish lyrics…)"
            className="w-full h-6 px-2 rounded bg-carbon-900 border border-[var(--hairline)] text-[10px] text-[#F1F3F5] placeholder-[#636976] outline-none"
          />

          <div className="flex items-center gap-1.5">
            <button
              onClick={handleGroqTranscribe}
              disabled={transcribing}
              className="flex-1 h-7 rounded bg-signal-500 hover:bg-signal-400 disabled:opacity-50 text-[#0C0D0F] text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors"
            >
              {transcribing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>
                {transcribing
                  ? 'Transcribing…'
                  : groqMode === 'lyrics'
                    ? 'Generate Lyrics'
                    : 'Generate Subtitles'}
              </span>
            </button>

            <button
              onClick={handleExportSrt}
              className="h-7 px-2.5 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline)] text-[10px] font-mono text-[#9AA0AC] hover:text-[#F1F3F5] flex items-center gap-1"
              title="Export .SRT subtitle file"
            >
              <Download className="w-3 h-3" /> SRT
            </button>
          </div>

          {/* 1-Click AI Subtitle Translation (reuses saved Groq key, preserves exact T1 timestamps) */}
          {provider === 'groq' && captionClips.length > 0 && (
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1.5">
              <select
                disabled={translating}
                value={translateTarget}
                onChange={(e) => setTranslateTarget(e.target.value)}
                className="w-full min-w-0 h-6 px-1.5 rounded bg-carbon-900 border border-[var(--hairline)] text-[10px] text-[#F1F3F5] outline-none truncate"
                title="Target language for AI Subtitle Translation"
              >
                <option value="Hinglish (Romanized Hindi)">Hinglish (Roman)</option>
                <option value="English">English</option>
                <option value="Hindi (Devanagari)">Hindi (हिन्दी)</option>
                <option value="Spanish">Spanish</option>
                <option value="French">French</option>
                <option value="German">German</option>
                <option value="Urdu">Urdu</option>
                <option value="Punjabi">Punjabi</option>
                <option value="Arabic">Arabic</option>
                <option value="Japanese">Japanese</option>
              </select>
              <button
                type="button"
                disabled={translating}
                onClick={async () => {
                  if (!window.shutdacut) {
                    pushToast('AI Translate runs inside the ShutDaCut desktop app', 'info');
                    return;
                  }
                  const targets = captionClips.filter(c => tracks.some(t => t.id === c.trackId && !t.locked));
                  const lines = targets.map((c) => ({
                    id: c.id,
                    text: c.textStyle?.text || '',
                  }));
                  if (!lines.length) return pushToast('Unlock a caption track first.', 'info');
                  setTranslating(true);
                  setGroqStatus(`Translating ${lines.length} lines → ${translateTarget}…`);
                  try {
                    const res = await window.shutdacut.translateCaptionsGroq({
                      lines,
                      targetLanguage: translateTarget,
                      apiKey: groqKey.trim() || undefined,
                    });
                    if (res.ok && res.translations.length > 0) {
                      const live = new Set(useEditorStore.getState().clips);
                      if (!targets.every(c => live.has(c))) {
                        setGroqStatus('Captions changed during translation. Please retry.');
                        return;
                      }
                      const allowed = new Set(targets.map(c => c.id));
                      applyTranslatedCaptions(res.translations.filter(t => allowed.has(t.id)), translateTarget);
                      setGroqStatus(
                        `Translated ${res.translations.length} lines in ${((res.elapsedMs || 0) / 1000).toFixed(1)}s`
                      );
                    } else {
                      setGroqStatus('');
                      pushToast(res.error || 'Translation failed', 'error');
                    }
                  } finally {
                    setTranslating(false);
                  }
                }}
                className="h-6 px-2 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[10px] font-semibold text-[#F1F3F5] flex items-center gap-1 disabled:opacity-40"
                title="Translate visible, unlocked captions matching the search"
              >
                {translating ? (
                  <Loader2 className="w-3 h-3 animate-spin text-signal-500" />
                ) : (
                  <Languages className="w-3 h-3 text-signal-500" />
                )}
                <span>Translate</span>
              </button>
            </div>
          )}

          {groqStatus && (
            <div className="px-2 py-1 rounded bg-carbon-900 border border-[var(--hairline)] text-[10px] font-mono text-signal-500 truncate">
              {groqStatus}
            </div>
          )}

          <div className="relative">
            <Search className="w-3 h-3 text-[#636976] absolute left-2 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search transcript…"
              className="w-full h-6 pl-6 pr-2 rounded bg-carbon-900 border border-[var(--hairline)] focus:border-signal-500/60 text-[10px] text-[#F1F3F5] placeholder-[#636976] outline-none"
            />
          </div>
        </div>
      )}

      {/* Body */}
      <div className="flex-1 overflow-y-auto sidebar-scroll p-2.5">
        {tab === 'script' && (
          <div className="space-y-2">
            {blocks.length === 0 ? (
              <div className="min-h-[112px] rounded border border-dashed border-[var(--hairline-strong)] bg-carbon-900/40 p-3 flex flex-col items-center justify-center text-center gap-1">
                <p className="text-[11px] font-medium text-[#9AA0AC]">Subtitles &amp; Lyrics</p>
                <p className="text-[10px] text-[#636976] leading-relaxed">
                  {provider === 'local' ? 'Select an audio or video clip and transcribe it with an installed Whisper model.'
                    : 'Select a clip and enter a Groq key to transcribe its audio in the cloud.'}
                </p>
              </div>
            ) : (
              <>
                {blocks.map((block) => {
                  const isActive = activeBlockId === block.id;
                  return (
                    <div
                      key={block.id}
                      className={`w-full p-2 rounded border transition-all ${
                        isActive
                          ? 'bg-signal-500/15 border-signal-500/50 text-[#F1F3F5]'
                          : 'bg-carbon-900/60 border-[var(--hairline)] hover:border-[var(--hairline-strong)] text-[#9AA0AC]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <button
                          onClick={() => {
                            setPlayheadMs(block.startMs);
                            if (block.clipId) selectClip(block.clipId);
                          }}
                          className="text-[9px] font-mono font-semibold text-signal-500 hover:underline tabular-nums"
                          title="Jump playhead to this subtitle"
                        >
                          {formatBracketTime(block.startMs)} – {formatBracketTime(block.endMs)}
                        </button>
                        {block.clipId && (
                          <button
                            onClick={() => deleteClip(block.clipId!)}
                            className="text-[10px] text-[#636976] hover:text-rose-500 px-1"
                            title="Delete this subtitle line"
                          >
                            ×
                          </button>
                        )}
                      </div>
                      {block.clipId ? (
                        <input
                          type="text"
                          value={block.text}
                          onChange={(e) => updateClipTextStyle(block.clipId!, { text: e.target.value })}
                          className="w-full bg-transparent text-[11px] leading-relaxed text-[#F1F3F5] outline-none focus:bg-carbon-850 rounded px-1 -mx-1"
                        />
                      ) : (
                        <p className="text-[11px] leading-relaxed text-[#F1F3F5]">{block.text}</p>
                      )}
                    </div>
                  );
                })}
                <button
                  onClick={() => generateCaptionsFromTranscript(captionPreset, wordsPerLine)}
                  className="w-full h-7 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[11px] font-semibold text-signal-500 flex items-center justify-center gap-1.5"
                >
                  <Captions className="w-3.5 h-3.5" /> Re-Sync Captions
                </button>
              </>
            )}
          </div>
        )}

        {tab === 'words' && (
          <div className="space-y-3">
            {transcriptWords.length === 0 ? (
              <div className="text-center text-[11px] text-[#636976] py-10">
                Click <strong>Generate Subtitles</strong> first to cut individual words &amp; fillers.
              </div>
            ) : (
              <>
                <div className="flex flex-wrap gap-1">
                  {transcriptWords.map((w) => (
                    <button
                      key={w.id}
                      onClick={() => {
                        setPlayheadMs(w.startMs);
                        toggleTranscriptWordDeleted(w.id);
                      }}
                      className={`px-1.5 py-0.5 rounded text-[11px] transition-colors ${
                        w.deleted
                          ? 'bg-rose-500/20 text-rose-500 line-through'
                          : w.isFiller
                            ? 'bg-signal-500/20 text-signal-500 border border-signal-500/40'
                            : 'bg-carbon-800 hover:bg-carbon-750 text-[#F1F3F5]'
                      }`}
                    >
                      {w.word}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-1.5 pt-2 border-t border-[var(--hairline)]">
                  <button
                    onClick={() => {
                      const n = markAllFillerWordsDeleted();
                      pushToast(n > 0 ? `Marked ${n} filler words` : 'No fillers left', 'info');
                    }}
                    className="h-7 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[11px] font-medium text-signal-500"
                  >
                    Mark Fillers
                  </button>
                  <button
                    disabled={deletedCount === 0}
                    onClick={() => {
                      const removed = applyTranscriptCuts();
                      pushToast(
                        removed > 0
                          ? `Cut ${deletedCount} words (${(removed / 1000).toFixed(2)}s)`
                          : 'Word cuts applied',
                        'success'
                      );
                    }}
                    className="h-7 rounded bg-signal-500 hover:bg-signal-400 disabled:opacity-35 text-[#0C0D0F] text-[11px] font-bold flex items-center justify-center gap-1"
                  >
                    <Scissors className="w-3 h-3" /> Cut ({deletedCount})
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {tab === 'captions' && (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <label className="text-[10px] font-semibold uppercase tracking-wider text-[#636976]">
                Add Title / Caption
              </label>
              <textarea
                rows={2}
                value={quickTitle}
                onChange={(e) => setQuickTitle(e.target.value)}
                className="w-full rounded bg-carbon-900 border border-[var(--hairline-strong)] focus:border-signal-500/60 px-2 py-1.5 text-xs text-[#F1F3F5] outline-none resize-none"
              />
              <button
                onClick={() => {
                  addTextClip(quickTitle.trim() || 'Caption', captionPreset);
                  pushToast('Added caption on T1', 'success');
                }}
                className="w-full h-7 rounded bg-signal-500 hover:bg-signal-400 text-[#0C0D0F] text-[11px] font-bold flex items-center justify-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" /> Place at Playhead
              </button>
            </div>

            <div className="space-y-1">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#636976]">
                Caption Preset
              </div>
              {(Object.keys(CAPTION_PRESETS) as CaptionPresetId[]).map((pid) => (
                <button
                  key={pid}
                  onClick={() => setCaptionPreset(pid)}
                  className={`w-full px-2.5 py-1.5 rounded border text-left flex items-center justify-between text-[11px] transition-colors ${
                    captionPreset === pid
                      ? 'bg-carbon-750 border-signal-500/60 text-[#F1F3F5]'
                      : 'bg-carbon-900/50 border-[var(--hairline)] text-[#9AA0AC] hover:border-[var(--hairline-strong)]'
                  }`}
                >
                  <span className="capitalize font-medium">{pid}</span>
                  <span className="text-[10px] font-mono text-[#636976]">
                    {CAPTION_PRESETS[pid].fontSize}px
                  </span>
                </button>
              ))}
            </div>

            <button
              onClick={() => generateCaptionsFromTranscript(captionPreset, wordsPerLine)}
              className="w-full h-7 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[11px] font-medium text-[#F1F3F5] flex items-center justify-center gap-1.5"
            >
              <Captions className="w-3.5 h-3.5 text-signal-500" /> Apply Preset to Captions
            </button>
          </div>
        )}
      </div>
    </aside>
  );
};
