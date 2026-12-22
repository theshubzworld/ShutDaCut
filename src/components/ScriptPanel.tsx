import { transcriptionTargets, transcribeSelection } from '../engine/transcription';
import { currentProjectRef } from '../engine/projectRef';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Captions,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Languages,
  Loader2,
  Merge,
  Music2,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Upload,
} from 'lucide-react';
import { MUSIC_LYRIC_STYLE_LIST, MUSIC_THEMES } from '../../shared/musicThemes';
import type { CaptionPresetId, GroqWhisperModel } from '../../shared/types';
import { clearHoverPreview, scheduleHoverPreview } from '../engine/hoverPreview';
import { getPlayheadMs, subscribePlayhead } from '../engine/playheadClock';
import { useEditorStore } from '../store/editorStore';

function formatBracketTime(ms: number): string {
  const s = Math.max(0, ms / 1000);
  const m = Math.floor(s / 60);
  const rem = (s % 60).toFixed(2);
  return `${String(m).padStart(2, '0')}:${rem.padStart(5, '0')}`;
}

const STYLE_PILLS = MUSIC_LYRIC_STYLE_LIST;

export const ScriptPanel: React.FC<{ width: number }> = ({ width }) => {
  const {
    projectName,
    assets,
    tracks,
    clips,
    selectedClipIds,
    transcriptWords,
    applyTranslatedCaptions,
    applyCaptionStyleToAll,
    applyMusicTheme,
    nudgeAllCaptionsMs,
    mergeCaptionWithNext,
    importSubtitlesText,
    buildSrtContent,
    generateCaptionsFromTranscript,
    updateClipTextStyle,
    deleteClip,
    selectClip,
    selectClipIds,
    addTextClip,
    setPlayheadMs,
    pushToast,
  } = useEditorStore();

  const [search, setSearch] = useState('');
  const [captionPreset, setCaptionPreset] = useState<CaptionPresetId>('hormozi');
  const [wordsPerLine, setWordsPerLine] = useState(4);
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);
  const [editingClipId, setEditingClipId] = useState<string | null>(null);

  // Generator state
  const [provider, setProvider] = useState<'local' | 'groq'>('groq');
  const [groqKey, setGroqKey] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [generatorOpen, setGeneratorOpen] = useState(true);
  const [groqModel, setGroqModel] = useState<GroqWhisperModel>('whisper-large-v3');
  const [groqLanguage, setGroqLanguage] = useState<string>('auto');
  const [groqMode, setGroqMode] = useState<'speech' | 'lyrics'>('lyrics');
  const [showPasteLyrics, setShowPasteLyrics] = useState(false);
  const [promptHint, setPromptHint] = useState('');
  const [transcribing, setTranscribing] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [translateTarget, setTranslateTarget] = useState<string>('Hinglish (Romanized Hindi)');
  const [groqStatus, setGroqStatus] = useState('');
  const manualModeOverrideRef = useRef(false);

  useEffect(() => {
    window.shutdacut?.getGroqKey().then((k) => {
      if (k) setGroqKey(k);
    });
  }, []);

  // Live editable caption clips on visible tracks (keep currently-edited/selected empty caption mounted!)
  const allCaptionClips = useMemo(() => {
    return clips
      .filter(
        (c) =>
          c.kind === 'text' &&
          !c.disabled &&
          !c.textStyle?.titleTemplate &&
          Boolean(c.textStyle) &&
          (c.textStyle!.text.trim().length > 0 || c.id === editingClipId || selectedClipIds.includes(c.id)) &&
          tracks.some((t) => t.id === c.trackId && !t.hidden)
      )
      .sort((a, b) => a.timelineStartMs - b.timelineStartMs);
  }, [clips, tracks, editingClipId, selectedClipIds]);

  const captionClips = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q
      ? allCaptionClips.filter((c) => c.textStyle!.text.toLowerCase().includes(q))
      : allCaptionClips;
  }, [allCaptionClips, search]);

  // Active style pill derived from first live caption clip if present
  const activeStylePreset = allCaptionClips[0]?.textStyle?.preset ?? captionPreset;

  const targets = useMemo(
    () => transcriptionTargets(clips, assets, selectedClipIds),
    [clips, assets, selectedClipIds]
  );
  const selectedSeconds =
    targets.reduce((sum, { clip }) => sum + clip.durationMs * clip.speed, 0) / 1000;

  // Auto-select Song Lyrics vs Subtitles based on selected clip type unless user explicitly toggled mode
  useEffect(() => {
    if (manualModeOverrideRef.current || targets.length === 0) return;
    const allAudioOnly = targets.every(({ clip }) => clip.kind === 'audio');
    const nextMode: 'speech' | 'lyrics' = allAudioOnly ? 'lyrics' : 'speech';
    setGroqMode(nextMode);
    setGroqModel(nextMode === 'lyrics' ? 'whisper-large-v3' : 'whisper-large-v3-turbo');
  }, [targets]);

  // Allow Timeline context menu ("Generate Lyrics / Subtitles…") to open the generator drawer directly
  useEffect(() => {
    const onOpenLyrics = (ev: Event) => {
      const detail = (ev as CustomEvent<{ mode?: 'speech' | 'lyrics' }>).detail;
      setGeneratorOpen(true);
      if (detail?.mode) {
        manualModeOverrideRef.current = true;
        setGroqMode(detail.mode);
        setGroqModel(detail.mode === 'lyrics' ? 'whisper-large-v3' : 'whisper-large-v3-turbo');
      }
    };
    window.addEventListener('shutdacut:open-lyrics', onOpenLyrics);
    return () => window.removeEventListener('shutdacut:open-lyrics', onOpenLyrics);
  }, []);

  // Auto-expand generator when there are no captions yet
  useEffect(() => {
    if (allCaptionClips.length === 0) setGeneratorOpen(true);
  }, [allCaptionClips.length]);

  const blocks = useMemo(() => {
    return captionClips.map((c) => ({
      id: c.id,
      trackId: c.trackId,
      startMs: c.timelineStartMs,
      endMs: c.timelineStartMs + c.durationMs,
      text: c.textStyle!.text,
    }));
  }, [captionClips]);

  // Only re-render when the active line actually changes (0 re-renders per frame)
  useEffect(() => {
    const syncBlock = (ms: number) => {
      const hit = blocks.find((b) => ms >= b.startMs && ms < b.endMs)?.id ?? null;
      setActiveBlockId((prev) => (prev === hit ? prev : hit));
    };
    syncBlock(getPlayheadMs());
    return subscribePlayhead(syncBlock);
  }, [blocks]);

  // Precompute which lines have a next sibling on the same unlocked track for Merge ↓
  const mergeableIds = useMemo(() => {
    const set = new Set<string>();
    const byTrack = new Map<string, typeof allCaptionClips>();
    for (const c of allCaptionClips) {
      if (tracks.some((t) => t.id === c.trackId && t.locked)) continue;
      const arr = byTrack.get(c.trackId) ?? [];
      arr.push(c);
      byTrack.set(c.trackId, arr);
    }
    for (const arr of byTrack.values()) {
      for (let i = 0; i + 1 < arr.length; i++) set.add(arr[i].id);
    }
    return set;
  }, [allCaptionClips, tracks]);

  const handleGroqTranscribe = async () => {
    if (!targets.length) {
      pushToast('Select one or more audio or video clips on the timeline first.', 'info');
      return;
    }
    if (!window.shutdacut) {
      pushToast('AI transcription runs inside the ShutDaCut desktop app', 'info');
      return;
    }
    if (provider === 'groq' && !groqKey.trim()) {
      setShowSettings(true);
      pushToast('Enter your free Groq API key (in Settings) or switch to Local only.', 'info');
      return;
    }
    setTranscribing(true);
    setGroqStatus('Preparing audio…');
    try {
      if (provider === 'groq') await window.shutdacut.saveGroqKey(groqKey.trim());
      const usePreset = groqMode === 'lyrics' && captionPreset === 'minimal' ? 'hormozi' : captionPreset;
      const result = await transcribeSelection(
        targets,
        {
          provider,
          apiKey: provider === 'groq' ? groqKey.trim() : undefined,
          model: groqModel,
          mode: groqMode,
          language: groqLanguage,
          promptHint: promptHint.trim() || undefined,
        },
        usePreset,
        wordsPerLine,
        setGroqStatus
      );
      const summary = `${result.processed}/${targets.length} clips · ${result.captionCount} lines`;
      setGroqStatus([summary, ...result.issues, ...result.notices].join(' | '));
      if (result.issues.length) {
        pushToast(`${summary}. ${result.issues[0]}`, result.processed ? 'info' : 'error');
      } else if (result.captionCount > 0) {
        setGeneratorOpen(false);
      }
    } catch (err) {
      setGroqStatus(`Transcription error: ${String(err)}`);
      pushToast(`Transcription error: ${String(err)}`, 'error');
    } finally {
      setTranscribing(false);
    }
  };

  const handleImportSubtitles = async () => {
    if (!window.shutdacut?.importSubtitlesFile) {
      pushToast('Subtitle import runs inside the ShutDaCut desktop app', 'info');
      return;
    }
    const picked = await window.shutdacut.importSubtitlesFile();
    if (!picked) return;
    const count = importSubtitlesText(picked.content, activeStylePreset, picked.name);
    if (count > 0) setGeneratorOpen(false);
  };

  const handleExportSrt = async () => {
    const srt = buildSrtContent();
    if (!srt.trim()) {
      pushToast('Generate or import captions first before exporting .SRT', 'info');
      return;
    }
    if (window.shutdacut) {
      const saved = await window.shutdacut.exportSrtFile(srt, projectName, currentProjectRef());
      if (saved) pushToast('Exported .SRT subtitles!', 'success');
    }
  };

  const handleNudge = (baseDeltaMs: number, shiftKey: boolean) => {
    const delta = shiftKey ? baseDeltaMs * 4 : baseDeltaMs;
    const moved = nudgeAllCaptionsMs(delta);
    if (moved > 0) {
      setGroqStatus(`Shifted ${moved} line${moved > 1 ? 's' : ''} ${delta > 0 ? '+' : ''}${delta}ms`);
    }
  };

  return (
    <aside style={{ width }} className="h-full shrink-0 studio-panel flex flex-col">
      {/* Clean Single Header (No confusing inner tabs) */}
      <div className="h-9 px-2.5 border-b border-[var(--hairline)] flex items-center justify-between gap-1.5 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <Captions className="w-3.5 h-3.5 text-signal-500 shrink-0" />
          <span className="text-[11px] font-semibold text-[#F1F3F5] truncate">Captions &amp; Lyrics</span>
          {allCaptionClips.length > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-carbon-800 border border-[var(--hairline)] text-[9px] font-mono text-[#9AA0AC] tabular-nums">
              {allCaptionClips.length}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleImportSubtitles}
            className="h-6 px-1.5 rounded bg-carbon-850 hover:bg-carbon-750 border border-[var(--hairline)] text-[10px] text-[#9AA0AC] hover:text-[#F1F3F5] flex items-center gap-1"
            title="Import synced .SRT or .LRC lyrics file"
          >
            <Upload className="w-3 h-3" />
            <span>Import</span>
          </button>
          <button
            type="button"
            onClick={handleExportSrt}
            className="h-6 px-1.5 rounded bg-carbon-850 hover:bg-carbon-750 border border-[var(--hairline)] text-[10px] font-mono text-[#9AA0AC] hover:text-[#F1F3F5] flex items-center gap-1"
            title="Export .SRT subtitle file"
          >
            <Download className="w-3 h-3" />
            <span>SRT</span>
          </button>
          <button
            type="button"
            onClick={() => setShowSettings((v) => !v)}
            className={`relative p-1 rounded transition-colors ${
              showSettings
                ? 'bg-carbon-750 text-signal-500'
                : 'text-[#9AA0AC] hover:text-[#F1F3F5] hover:bg-carbon-750'
            }`}
            title={
              provider === 'local'
                ? 'Transcription Settings (Local Whisper)'
                : groqKey
                  ? 'Transcription Settings (Groq Key Ready)'
                  : 'Transcription Settings (Add Free Groq API Key)'
            }
          >
            <Settings2 className="w-3.5 h-3.5" />
            <span
              className={`absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full ${
                provider === 'local' || groqKey ? 'bg-emerald-500' : 'bg-signal-500'
              }`}
            />
          </button>
        </div>
      </div>

      {/* Collapsible Provider / Model / API Key Settings Drawer */}
      {showSettings && (
        <div className="p-2.5 border-b border-[var(--hairline)] space-y-2 shrink-0 bg-carbon-900/75 text-[10px]">
          <div className="grid grid-cols-2 gap-1.5">
            <label className="space-y-0.5">
              <span className="text-[9.5px] uppercase tracking-wider text-[#636976] font-semibold">Engine</span>
              <select
                className="w-full h-6 px-1.5 rounded bg-carbon-850 border border-[var(--hairline)] text-[10px] text-[#F1F3F5] outline-none"
                value={provider}
                disabled={transcribing}
                onChange={(e) => {
                  setProvider(e.target.value as 'local' | 'groq');
                  setGroqStatus('');
                }}
              >
                <option value="groq">Groq Cloud (Fast)</option>
                <option value="local">Local Whisper</option>
              </select>
            </label>
            <label className="space-y-0.5">
              <span className="text-[9.5px] uppercase tracking-wider text-[#636976] font-semibold">Model</span>
              <select
                disabled={provider === 'local' || transcribing}
                value={provider === 'local' ? 'local' : groqModel}
                onChange={(e) => setGroqModel(e.target.value as GroqWhisperModel)}
                className="w-full h-6 px-1.5 rounded bg-carbon-850 border border-[var(--hairline)] text-[10px] font-mono text-[#F1F3F5] outline-none disabled:opacity-50"
                title="large-v3 is best for songs, Hindi, Punjabi, Hinglish"
              >
                {provider === 'local' && <option value="local">Local</option>}
                <option value="whisper-large-v3">large-v3 (Songs/Hindi)</option>
                <option value="whisper-large-v3-turbo">v3-turbo (Fast Speech)</option>
              </select>
            </label>
          </div>

          {provider === 'groq' && (
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[#F1F3F5]">Groq API Key</span>
                <span className="text-[#636976]">console.groq.com/keys</span>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="password"
                  value={groqKey}
                  onChange={(e) => setGroqKey(e.target.value)}
                  onBlur={() => window.shutdacut?.saveGroqKey(groqKey.trim())}
                  placeholder="gsk_…"
                  className="flex-1 h-6 px-2 rounded bg-carbon-850 border border-[var(--hairline-strong)] text-[11px] font-mono text-[#F1F3F5] outline-none"
                />
                {groqKey && (
                  <button
                    type="button"
                    className="h-6 px-2 rounded bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline)] text-[10px] text-rose-400"
                    onClick={async () => {
                      await window.shutdacut?.saveGroqKey('');
                      setGroqKey('');
                      setProvider('local');
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Generator Section (auto-collapses once lyrics/captions are generated) */}
      <div className="border-b border-[var(--hairline)] shrink-0 bg-carbon-900/40">
        {allCaptionClips.length > 0 && (
          <button
            type="button"
            onClick={() => setGeneratorOpen((v) => !v)}
            className="w-full px-2.5 py-1.5 flex items-center justify-between text-[10px] font-semibold text-[#9AA0AC] hover:text-[#F1F3F5] transition-colors"
          >
            <span className="flex items-center gap-1.5">
              <Sparkles className="w-3 h-3 text-signal-500" />
              <span>{generatorOpen ? 'Hide AI Generator' : 'Generate / Re-transcribe…'}</span>
            </span>
            <ChevronDown
              className={`w-3.5 h-3.5 transition-transform ${generatorOpen ? 'rotate-180' : ''}`}
            />
          </button>
        )}

        {generatorOpen && (
          <div className="px-2.5 pb-2.5 pt-2 space-y-2">
            {/* Mode Switch: Subtitles vs Song Lyrics */}
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() => {
                  manualModeOverrideRef.current = true;
                  setGroqMode('speech');
                  setGroqModel('whisper-large-v3-turbo');
                }}
                className={`h-6 rounded text-[10px] font-semibold border flex items-center justify-center gap-1 transition-colors ${
                  groqMode === 'speech'
                    ? 'bg-carbon-750 text-[#F1F3F5] border-signal-500/60'
                    : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
                }`}
              >
                <Captions className="w-3 h-3 text-signal-500" /> Subtitles
              </button>
              <button
                type="button"
                onClick={() => {
                  manualModeOverrideRef.current = true;
                  setGroqMode('lyrics');
                  setGroqModel('whisper-large-v3');
                }}
                className={`h-6 rounded text-[10px] font-semibold border flex items-center justify-center gap-1 transition-colors ${
                  groqMode === 'lyrics'
                    ? 'bg-carbon-750 text-[#F1F3F5] border-signal-500/60'
                    : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
                }`}
              >
                <Music2 className="w-3 h-3 text-signal-500" /> Song Lyrics
              </button>
            </div>

            <p className="text-[10px] text-[#9AA0AC] leading-snug break-words">
              {targets.length > 0 ? (
                <>
                  <strong className="text-[#F1F3F5]">{targets.length}</strong> selected{' '}
                  {targets.length === 1 ? 'clip' : 'clips'} ({selectedSeconds.toFixed(1)}s) ·{' '}
                  {provider === 'groq' ? 'Groq Cloud' : 'Local Whisper'}
                </>
              ) : (
                'Select audio or video clip(s) on the timeline (Ctrl+Click for multiple).'
              )}
            </p>

            {/* Language + Words per line */}
            <div className="grid grid-cols-2 gap-1.5">
              <select
                value={groqLanguage}
                onChange={(e) => setGroqLanguage(e.target.value)}
                className="w-full h-6 px-1.5 rounded bg-carbon-900 border border-[var(--hairline)] text-[10px] text-[#F1F3F5] outline-none"
                title="Spoken / sung language"
              >
                <option value="auto">Auto Language</option>
                <option value="hi">Hindi (हिन्दी)</option>
                <option value="en">English</option>
                <option value="ur">Urdu</option>
                <option value="pa">Punjabi</option>
                <option value="es">Spanish</option>
                <option value="fr">French</option>
                <option value="de">German</option>
              </select>

              <select
                value={wordsPerLine}
                onChange={(e) => setWordsPerLine(Number(e.target.value))}
                className="w-full h-6 px-1.5 rounded bg-carbon-900 border border-[var(--hairline)] text-[10px] font-mono text-[#F1F3F5] outline-none"
                title="Max words per caption line"
              >
                <option value={2}>2 words / line</option>
                <option value={3}>3 words / line</option>
                <option value={4}>4 words / line</option>
                <option value={5}>5 words / line</option>
                <option value={6}>6 words / line</option>
              </select>
            </div>

            {/* Optional Paste Lyrics / Spelling Hint */}
            {groqMode === 'lyrics' ? (
              <div className="space-y-1">
                <button
                  type="button"
                  onClick={() => setShowPasteLyrics((v) => !v)}
                  className="text-[10px] text-signal-400 hover:text-signal-300 flex items-center gap-1"
                >
                  <span>
                    {showPasteLyrics
                      ? '▾ Hide pasted lyrics'
                      : promptHint.trim()
                        ? '▸ Using pasted lyrics hint (click to edit)'
                        : '▸ Paste known lyrics (optional — auto-reads MP3 tags)'}
                  </span>
                </button>
                {showPasteLyrics && (
                  <textarea
                    rows={3}
                    value={promptHint}
                    onChange={(e) => setPromptHint(e.target.value)}
                    placeholder="Paste exact Hindi / Hinglish / English lyrics here for 100% accurate spelling…"
                    className="w-full p-1.5 rounded bg-carbon-900 border border-[var(--hairline)] focus:border-signal-500/60 text-[10px] text-[#F1F3F5] placeholder-[#636976] outline-none resize-none"
                  />
                )}
              </div>
            ) : (
              <input
                type="text"
                value={promptHint}
                onChange={(e) => setPromptHint(e.target.value)}
                placeholder="Optional spelling hint (names, brand terms…)"
                className="w-full h-6 px-2 rounded bg-carbon-900 border border-[var(--hairline)] text-[10px] text-[#F1F3F5] placeholder-[#636976] outline-none"
              />
            )}

            <button
              type="button"
              onClick={handleGroqTranscribe}
              disabled={transcribing || targets.length === 0}
              className="w-full h-7 rounded bg-signal-500 hover:bg-signal-400 disabled:opacity-45 text-[#0C0D0F] text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors"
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
          </div>
        )}
      </div>

      {/* Style, Global Timing Nudge, Translate & Search (when captions exist) */}
      {allCaptionClips.length > 0 && (
        <div className="p-2.5 border-b border-[var(--hairline)] space-y-2 shrink-0 bg-carbon-900/25">
          {/* 1-Click In-Place Style Strip (Music Lyric Styles + Classic Subtitles) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[9.5px]">
              <span className="uppercase tracking-wider font-semibold text-[#636976]">Lyric Style All</span>
              <button
                type="button"
                onClick={() => {
                  selectClipIds(allCaptionClips.map((c) => c.id));
                  pushToast(`Selected all ${allCaptionClips.length} captions — edit font/color in Inspector`, 'info');
                }}
                className="text-signal-400 hover:text-signal-300 font-medium"
                title="Select all visible captions for batch styling in Inspector"
              >
                Select All ({allCaptionClips.length})
              </button>
            </div>
            <div className="grid grid-cols-3 gap-1">
              {STYLE_PILLS.filter((p) => p.badge === 'Music').map((p) => (
                <button
                  key={p.id}
                  type="button"
                  title={p.shortDesc}
                  onClick={() => {
                    setCaptionPreset(p.id);
                    applyCaptionStyleToAll(p.id);
                  }}
                  className={`h-6 rounded text-[9.5px] font-semibold border transition-colors truncate px-1 ${
                    activeStylePreset === p.id
                      ? 'bg-signal-500 text-[#0C0D0F] border-signal-400'
                      : 'bg-carbon-900 text-[#D5D9E2] border-[var(--hairline-strong)] hover:border-signal-500/60'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-5 gap-1">
              {STYLE_PILLS.filter((p) => !p.badge).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  title={p.shortDesc}
                  onClick={() => {
                    setCaptionPreset(p.id);
                    applyCaptionStyleToAll(p.id);
                  }}
                  className={`h-5 rounded text-[9px] font-semibold border transition-colors ${
                    activeStylePreset === p.id
                      ? 'bg-signal-500 text-[#0C0D0F] border-signal-400'
                      : 'bg-carbon-900 text-[#9AA0AC] border-[var(--hairline)] hover:text-[#F1F3F5]'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* 1-Click Animated Music Backdrop Strip */}
          <div className="space-y-1 pt-1 border-t border-[var(--hairline)]">
            <div className="flex items-center justify-between text-[9.5px]">
              <span className="uppercase tracking-wider font-semibold text-[#636976]">1-Click Music Backdrop</span>
              <span className="text-[9px] text-[#636976]">Hover to preview</span>
            </div>
            <div className="grid grid-cols-4 gap-1 max-h-[126px] overflow-y-auto sidebar-scroll pr-0.5">
              {MUSIC_THEMES.map((theme) => {
                const isActive = clips.some((c) => c.kind === 'backdrop' && c.backdrop?.themeId === theme.id);
                return (
                  <button
                    key={theme.id}
                    type="button"
                    title={`${theme.name}: ${theme.shortDesc} (1-click adds backdrop + matches ${theme.pairedLyricLabel} lyrics)`}
                    onMouseEnter={() =>
                      scheduleHoverPreview(
                        { kind: 'musicTheme', label: theme.name, themeId: theme.id, styleLyrics: true },
                        50
                      )
                    }
                    onMouseLeave={clearHoverPreview}
                    onClick={() => {
                      clearHoverPreview();
                      applyMusicTheme(theme.id, { styleLyrics: true });
                    }}
                    className={`h-7 rounded border relative overflow-hidden text-left transition-all ${
                      isActive
                        ? 'border-signal-500 ring-1 ring-signal-500/40'
                        : 'border-[var(--hairline)] hover:border-signal-500/60'
                    }`}
                    style={{ background: theme.previewCss }}
                  >
                    <span className="absolute inset-x-0 bottom-0 px-1 py-0.5 bg-black/60 text-[8px] font-semibold text-white truncate">
                      {theme.name.split(' ')[0]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Global Timing Nudge */}
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[9.5px] uppercase tracking-wider font-semibold text-[#636976]">
              Timing
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={(e) => handleNudge(-50, e.shiftKey)}
                className="h-6 px-2 rounded bg-carbon-850 hover:bg-carbon-750 border border-[var(--hairline)] text-[10px] font-mono text-[#F1F3F5] flex items-center gap-0.5"
                title="Shift all captions 50ms earlier (Shift+Click for -200ms)"
              >
                <ChevronLeft className="w-3 h-3 text-signal-500" />
                <span>50ms</span>
              </button>
              <button
                type="button"
                onClick={(e) => handleNudge(50, e.shiftKey)}
                className="h-6 px-2 rounded bg-carbon-850 hover:bg-carbon-750 border border-[var(--hairline)] text-[10px] font-mono text-[#F1F3F5] flex items-center gap-0.5"
                title="Shift all captions 50ms later (Shift+Click for +200ms)"
              >
                <span>50ms</span>
                <ChevronRight className="w-3 h-3 text-signal-500" />
              </button>
            </div>
          </div>

          {/* AI Translate Bar */}
          {provider === 'groq' && (
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1.5">
              <select
                disabled={translating}
                value={translateTarget}
                onChange={(e) => setTranslateTarget(e.target.value)}
                className="w-full min-w-0 h-6 px-1.5 rounded bg-carbon-900 border border-[var(--hairline)] text-[10px] text-[#F1F3F5] outline-none truncate"
                title="Target language for AI Translation"
              >
                <option value="Hinglish (Romanized Hindi)">Hinglish (Roman)</option>
                <option value="English">English</option>
                <option value="Hindi (Devanagari)">Hindi (हिन्दी)</option>
                <option value="Punjabi">Punjabi</option>
                <option value="Urdu">Urdu</option>
                <option value="Spanish">Spanish</option>
                <option value="French">French</option>
                <option value="German">German</option>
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
                  const editable = captionClips.filter((c) =>
                    tracks.some((t) => t.id === c.trackId && !t.locked)
                  );
                  const lines = editable.map((c) => ({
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
                      if (!editable.every((c) => live.has(c))) {
                        setGroqStatus('Captions changed during translation. Please retry.');
                        return;
                      }
                      const allowed = new Set(editable.map((c) => c.id));
                      applyTranslatedCaptions(
                        res.translations.filter((t) => allowed.has(t.id)),
                        translateTarget
                      );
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

          {/* Search */}
          <div className="relative">
            <Search className="w-3 h-3 text-[#636976] absolute left-2 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search lyrics & captions…"
              className="w-full h-6 pl-6 pr-2 rounded bg-carbon-900 border border-[var(--hairline)] focus:border-signal-500/60 text-[10px] text-[#F1F3F5] placeholder-[#636976] outline-none"
            />
          </div>
        </div>
      )}

      {groqStatus && (
        <div className="mx-2.5 mt-2 px-2 py-1 rounded bg-carbon-900 border border-[var(--hairline)] text-[10px] font-mono text-signal-500 break-words max-h-20 overflow-y-auto shrink-0">
          {groqStatus}
        </div>
      )}

      {/* Editable Timed Lines List */}
      <div className="flex-1 overflow-y-auto sidebar-scroll p-2.5 space-y-1.5">
        {blocks.length === 0 ? (
          <div className="min-h-[120px] rounded border border-dashed border-[var(--hairline-strong)] bg-carbon-900/40 p-3 flex flex-col items-center justify-center text-center gap-1.5">
            <Music2 className="w-4 h-4 text-signal-500/70" />
            <p className="text-[11px] font-medium text-[#9AA0AC]">No Captions or Lyrics Yet</p>
            <p className="text-[10px] text-[#636976] leading-relaxed">
              Select a music or video clip on the timeline and click <strong>Generate</strong>, or{' '}
              <strong>Import</strong> an .SRT / .LRC file.
            </p>
          </div>
        ) : (
          blocks.map((block) => {
            const isActive = activeBlockId === block.id;
            const canMerge = mergeableIds.has(block.id);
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
                    type="button"
                    onClick={() => {
                      setPlayheadMs(block.startMs);
                      selectClip(block.id);
                    }}
                    className="text-[9.5px] font-mono font-semibold text-signal-500 hover:underline tabular-nums"
                    title="Jump playhead to this line"
                  >
                    {formatBracketTime(block.startMs)} – {formatBracketTime(block.endMs)}
                  </button>
                  <div className="flex items-center gap-0.5">
                    {canMerge && (
                      <button
                        type="button"
                        onClick={() => mergeCaptionWithNext(block.id)}
                        className="p-0.5 rounded text-[#636976] hover:text-signal-400 hover:bg-carbon-800"
                        title="Merge with next line"
                      >
                        <Merge className="w-3 h-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => deleteClip(block.id)}
                      className="text-[11px] leading-none text-[#636976] hover:text-rose-500 px-1"
                      title="Delete this line"
                    >
                      ×
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  value={block.text}
                  onFocus={() => setEditingClipId(block.id)}
                  onBlur={() => setEditingClipId((cur) => (cur === block.id ? null : cur))}
                  onChange={(e) => updateClipTextStyle(block.id, { text: e.target.value })}
                  className="w-full bg-transparent text-[11px] leading-relaxed text-[#F1F3F5] outline-none focus:bg-carbon-850 rounded px-1 -mx-1"
                />
              </div>
            );
          })
        )}
      </div>

      {/* Compact Footer Actions */}
      <div className="p-2 border-t border-[var(--hairline)] flex items-center gap-1.5 shrink-0 bg-carbon-900/40">
        <button
          type="button"
          onClick={() => {
            addTextClip('New line', activeStylePreset);
            pushToast('Added caption line at playhead', 'success');
          }}
          className="flex-1 h-7 rounded bg-carbon-850 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[10.5px] font-medium text-[#F1F3F5] flex items-center justify-center gap-1"
        >
          <Plus className="w-3 h-3 text-signal-500" /> Add Line at Playhead
        </button>
        {transcriptWords.length > 0 && (
          <button
            type="button"
            onClick={() => generateCaptionsFromTranscript(undefined, wordsPerLine)}
            className="h-7 px-2.5 rounded bg-carbon-850 hover:bg-carbon-750 border border-[var(--hairline)] text-[10px] font-medium text-[#9AA0AC] hover:text-[#F1F3F5]"
            title={`Re-wrap generated lines to ${wordsPerLine} words/line`}
          >
            Re-wrap ({wordsPerLine}w)
          </button>
        )}
      </div>
    </aside>
  );
};
