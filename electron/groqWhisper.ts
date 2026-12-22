import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  GroqTranscribeRequest,
  GroqTranscribeResult,
  GroqTranscribeWord,
  GroqTranslateRequest,
  GroqTranslateResult,
} from '../shared/types';
import { resolveFfmpegPath } from './mediaProbe';
import { cleanLyrics, isCredit, mergeReview, musicTag, planReview, reviewLanguage } from './lyricReview';
import {
  buildLyricsPromptHint,
  buildVocalEnvelope20ms,
  buildVocalFocusFilter,
  detectLanguageFromText,
  filterPromptEchoWords,
  isRepeatedWordLoop,
  planVocalChunks,
  probeMediaLyricsMeta,
  refineLyricTimings,
  type RawTimedWord,
} from './lyricAlign';

const execFileAsync = promisify(execFile);
const GROQ_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';
const MAX_UPLOAD_BYTES = 24 * 1024 * 1024;

function getSettingsPath(): string {
  const appData = process.env.APPDATA || path.join(os.homedir(), '.config');
  const dir = path.join(appData, 'shutdacut');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'settings.json');
}

function readEnvGroqKey(): string {
  if (process.env.GROQ_API_KEY) return process.env.GROQ_API_KEY.trim();
  const candidates = [path.join(process.cwd(), '.env')];
  for (const p of candidates) {
    try {
      if (!fs.existsSync(p)) continue;
      const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const m = line.match(/^\s*GROQ_API_KEY\s*=\s*(.+)\s*$/);
        if (m) return m[1].replace(/^['"]|['"]$/g, '').trim();
      }
    } catch {
      // ignore
    }
  }
  return '';
}

export function loadSavedGroqKey(): string {
  try {
    const p = getSettingsPath();
    if (fs.existsSync(p)) {
      const data = JSON.parse(fs.readFileSync(p, 'utf8')) as { groqApiKey?: string };
      if (data.groqApiKey?.trim()) return data.groqApiKey.trim();
    }
  } catch {
    // ignore
  }
  return readEnvGroqKey();
}

export function saveGroqKey(key: string): void {
  const p = getSettingsPath();
  let current: Record<string, unknown> = {};
  try {
    if (fs.existsSync(p)) current = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    current = {};
  }
  if (key.trim()) current.groqApiKey = key.trim();
  else delete current.groqApiKey;
  fs.writeFileSync(p, JSON.stringify(current, null, 2), 'utf8');
}

async function extractAudio(req: GroqTranscribeRequest, format: 'flac' | 64 | 32, focusVoice = false): Promise<string> {
  const ffmpeg = resolveFfmpegPath();
  const output = path.join(os.tmpdir(), 'shutdacut-groq-' + randomUUID() + (format === 'flac' ? '.flac' : '.mp3'));
  const durSec = req.sourceDurationMs ? req.sourceDurationMs / 1000 : undefined;
  await execFileAsync(
    ffmpeg,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      ...(req.sourceStartMs ? ['-ss', (req.sourceStartMs / 1000).toFixed(6)] : []),
      '-i',
      req.filePath,
      '-vn',
      // Emphasize centre vocal presence while compensating ~33ms dialoguenhance FFT latency.
      ...(focusVoice ? ['-af', buildVocalFocusFilter()] : []),
      '-ac',
      '1',
      '-ar',
      '16000',
      ...(durSec ? ['-t', durSec.toFixed(6)] : []),
      '-c:a',
      ...(format === 'flac' ? ['flac', '-sample_fmt', 's16'] : ['libmp3lame', '-b:a', format + 'k']),
      output,
    ],
    { timeout: 60000, windowsHide: true }
  ).catch(error => {
    fs.rmSync(output, { force: true });
    throw error;
  });
  return output;
}

function spawnFfmpegPcm(ffmpeg: string, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let errText = '';
    const timer = setTimeout(() => {
      try { proc.kill(); } catch { /* ignore */ }
      reject(new Error('Audio decode timed out'));
    }, 90_000);
    proc.stdout.on('data', (c: Buffer) => chunks.push(c));
    proc.stderr.on('data', (c: Buffer) => { errText = (errText + c.toString()).slice(-1024); });
    proc.once('error', (err) => { clearTimeout(timer); reject(err); });
    proc.once('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && chunks.length > 0) resolve(Buffer.concat(chunks));
      else reject(new Error(errText.trim() || 'Could not extract audio stream'));
    });
  });
}

async function extractVocalPcm16k(filePath: string, sourceStartMs = 0, sourceDurationMs?: number): Promise<Buffer> {
  const ffmpeg = resolveFfmpegPath();
  const durSec = sourceDurationMs && sourceDurationMs > 0 ? sourceDurationMs / 1000 : undefined;
  const inputArgs = [
    '-hide_banner',
    '-loglevel',
    'error',
    ...(sourceStartMs > 0 ? ['-ss', (sourceStartMs / 1000).toFixed(6)] : []),
    '-i',
    filePath,
    '-vn',
  ];
  try {
    return await spawnFfmpegPcm(ffmpeg, [
      ...inputArgs,
      '-af',
      buildVocalFocusFilter(),
      '-ac',
      '1',
      '-ar',
      '16000',
      ...(durSec ? ['-t', durSec.toFixed(6)] : []),
      '-f',
      's16le',
      'pipe:1',
    ]);
  } catch {
    // Fallback if stream fails dialoguenhance: clean vocal bandpass without changing timebase
    return await spawnFfmpegPcm(ffmpeg, [
      ...inputArgs,
      '-af',
      'highpass=f=125,lowpass=f=6800',
      '-ac',
      '1',
      '-ar',
      '16000',
      ...(durSec ? ['-t', durSec.toFixed(6)] : []),
      '-f',
      's16le',
      'pipe:1',
    ]);
  }
}

async function encodePcmSliceToFile(
  pcmBuf: Buffer,
  startMs: number,
  endMs: number,
  format: 'flac' | 64 | 32
): Promise<string> {
  const ffmpeg = resolveFfmpegPath();
  const b0 = Math.max(0, Math.floor(startMs * 16) * 2);
  const b1 = Math.min(pcmBuf.length, Math.floor(endMs * 16) * 2);
  const slice = pcmBuf.subarray(b0, b1);
  const output = path.join(os.tmpdir(), 'shutdacut-groq-' + randomUUID() + (format === 'flac' ? '.flac' : '.mp3'));

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      ffmpeg,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        's16le',
        '-ar',
        '16000',
        '-ac',
        '1',
        '-i',
        'pipe:0',
        '-c:a',
        ...(format === 'flac' ? ['flac', '-sample_fmt', 's16'] : ['libmp3lame', '-b:a', format + 'k']),
        output,
      ],
      { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] }
    );
    let errText = '';
    const timer = setTimeout(() => {
      try { proc.kill(); } catch { /* ignore */ }
      reject(new Error('Audio encode timed out'));
    }, 60_000);
    proc.stderr.on('data', (c: Buffer) => { errText = (errText + c.toString()).slice(-1024); });
    proc.once('error', (err) => { clearTimeout(timer); reject(err); });
    proc.once('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(errText.trim() || 'Audio encode failed'));
    });
    proc.stdin.on('error', () => { /* ignore EPIPE if ffmpeg exits early */ });
    proc.stdin.end(slice);
  }).catch((err) => {
    fs.rmSync(output, { force: true });
    throw err;
  });

  return output;
}

interface GroqVerboseJson {
  text?: string;
  language?: string;
  words?: Array<{ word?: string; start?: number; end?: number }>;
  segments?: Array<{ start?: number; end?: number; text?: string; no_speech_prob?: number; avg_logprob?: number }>;
  error?: { message?: string };
}

function timedWords(data: GroqVerboseJson, req: GroqTranscribeRequest, chunkDurationMs?: number): GroqTranscribeWord[] {
  const lyrics = req.mode === 'lyrics';
  const limit = chunkDurationMs ?? req.sourceDurationMs ?? Infinity;
  const segments = (data.segments ?? []).flatMap(seg => {
    const start = Math.max(0, Math.round(Number(seg.start) * 1000));
    const end = Math.round(Number(seg.end) * 1000);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
    const text = (seg.text || '').trim();
    const lp = seg.avg_logprob ?? 0;
    const nsp = seg.no_speech_prob ?? 0;
    const loopHallucination =
      lyrics &&
      isRepeatedWordLoop(text) &&
      (lp < -0.35 || /^\s*प्रश्न(?:\s+प्रश्न)+\s*$/u.test(text));
    // Singing often scores poorly on one metric. Require both signals before dropping text,
    // or clear repeated-word silence loops / music tags / credits.
    const reject = lyrics && (musicTag.test(text) || isCredit(text) || loopHallucination ||
      (nsp >= 0.6 && lp < -1) || (nsp >= 0.85 && lp < -0.5));
    return [{ start, end, text, reject, covered: false }];
  }).sort((a, b) => a.start - b.start);

  const rawList: RawTimedWord[] = [];
  const add = (word: string, startMs: number, endMs: number, rawDurMs: number, lineStart = false) => {
    if (!word || (lyrics && musicTag.test(word)) || startMs >= limit || endMs <= startMs) return;
    rawList.push({
      word,
      startMs,
      endMs: Math.min(endMs, limit),
      rawDurMs,
      ...(lyrics && lineStart ? { lineStart: true } : {}),
    });
  };
  let cursor = 0;
  for (const w of [...(data.words ?? [])].sort((a, b) => Number(a.start) - Number(b.start))) {
    const start = Math.max(0, Math.round(Number(w.start) * 1000));
    const end = Math.round(Number(w.end) * 1000);
    const rawDur = Math.max(0, end - start);
    const word = w.word?.trim();
    if (!word || !Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
    while (cursor < segments.length && segments[cursor].end <= start) cursor++;
    // Word boundaries can straddle a segment boundary. Use the greatest overlap.
    let best: (typeof segments)[number] | undefined;
    let overlap = 0;
    for (let i = cursor; i < segments.length && segments[i].start < Math.max(start + 1, end); i++) {
      const seg = segments[i];
      const span = Math.min(seg.end, Math.max(start + 1, end)) - Math.max(seg.start, start);
      if (span > overlap) { best = seg; overlap = span; }
    }
    if (best?.reject) continue;
    const first = best && !best.covered;
    if (best) best.covered = true;
    // A first word can reach backwards into the preceding instrumental.
    // Use the line boundaries when a lyric timestamp extends outside them.
    if (lyrics && best) {
      const onset = Math.max(start, best.start);
      add(word, onset, Math.min(best.end, Math.max(onset + 80, end)), rawDur, first);
    } else {
      add(word, start, Math.max(start + 80, end), rawDur);
    }
  }
  // Some responses have word timings for only part of the song. Interpolate
  // within each uncovered line, never across a gap between lines.
  for (const seg of segments) {
    if (seg.reject || seg.covered || !seg.text) continue;
    const parts = seg.text.split(/\s+/);
    const step = (seg.end - seg.start) / parts.length;
    parts.forEach((part, i) =>
      add(part, Math.round(seg.start + i * step), Math.round(seg.start + (i + 1) * step), Math.max(80, Math.round(step)), i === 0)
    );
  }
  rawList.sort((a, b) => a.startMs - b.startMs);
  if (lyrics) {
    // Strip multi-word credits (e.g. "İzlediğiniz için teşekkür ederim.") BEFORE dropping >8s stretched tokens,
    // so credit phrases whose last token stretched over silence are still matched as a whole phrase.
    const creditFree: RawTimedWord[] = [];
    for (let i = 0; i < rawList.length; ) {
      let skip = 0;
      for (let n = 1; n <= 7 && i + n <= rawList.length; n++) {
        if (n > 1 && rawList[i + n - 1].startMs - rawList[i + n - 2].endMs > 1500) break;
        const phrase = rawList.slice(i, i + n).map((item) => item.word).join(' ');
        if (isCredit(phrase)) {
          skip = n;
          break;
        }
      }
      if (skip) {
        i += skip;
        continue;
      }
      creditFree.push(rawList[i++]);
    }
    return filterPromptEchoWords(creditFree, Number.isFinite(limit) ? limit : 0);
  }
  return rawList.map(({ word, startMs, endMs }) => ({ word, startMs, endMs }));
}

interface LocalWhisperJson {
  ok?: boolean;
  language?: string;
  text?: string;
  words?: Array<{ word: string; startMs: number; endMs: number }>;
  error?: string;
}

const LOCAL_WHISPER_PY = `
import json, sys, os
audio_path = sys.argv[1]
lang = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] not in ("", "auto") else None
prompt = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] else None

def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False))
    sys.stdout.flush()

try:
    from faster_whisper import WhisperModel
    device = "cpu"
    compute = "int8"
    try:
        import torch
        if torch.cuda.is_available():
            device = "cuda"
            compute = "float16"
    except Exception:
        pass
    model_name = os.environ.get("SHUTDACUT_LOCAL_WHISPER_MODEL", "base")
    try:
        model = WhisperModel(model_name, local_files_only=True, device=device, compute_type=compute)
    except Exception:
        model = WhisperModel(model_name, local_files_only=True, device="cpu", compute_type="int8")
    segments, info = model.transcribe(
        audio_path,
        language=lang,
        initial_prompt=prompt,
        word_timestamps=True,
        vad_filter=True,
    )
    words = []
    texts = []
    for seg in segments:
        if seg.text:
            texts.append(seg.text.strip())
        if getattr(seg, "words", None):
            for w in seg.words:
                txt = (w.word or "").strip()
                if not txt:
                    continue
                s = max(0, int(round(float(w.start or 0) * 1000)))
                e = max(s + 80, int(round(float(w.end or 0) * 1000)))
                words.append({"word": txt, "startMs": s, "endMs": e})
        else:
            parts = (seg.text or "").strip().split()
            if parts:
                s0 = max(0, int(round(float(seg.start or 0) * 1000)))
                e0 = max(s0 + 300, int(round(float(seg.end or 0) * 1000)))
                step = (e0 - s0) / len(parts)
                for i, p in enumerate(parts):
                    ws = int(round(s0 + i * step))
                    we = max(ws + 80, int(round(s0 + (i + 1) * step)))
                    words.append({"word": p, "startMs": ws, "endMs": we})
    emit({
        "ok": True,
        "language": getattr(info, "language", lang or "en"),
        "text": " ".join(texts),
        "words": words,
    })
    sys.exit(0)
except ImportError:
    pass
except Exception as e:
    emit({"ok": False, "error": f"faster-whisper error: {e}"})
    sys.exit(1)

try:
    import whisper
    model_name = os.environ.get("SHUTDACUT_LOCAL_WHISPER_MODEL", "base")
    model_path = model_name if os.path.isfile(model_name) else os.path.join(os.getenv("XDG_CACHE_HOME", os.path.expanduser("~/.cache")), "whisper", model_name + ".pt")
    if not os.path.isfile(model_path):
        raise RuntimeError("Install the local Whisper model first: " + model_path)
    model = whisper.load_model(model_path)
    res = model.transcribe(
        audio_path,
        language=lang,
        initial_prompt=prompt,
        word_timestamps=True,
        temperature=0.0,
    )
    words = []
    for seg in res.get("segments") or []:
        if seg.get("words"):
            for w in seg["words"]:
                txt = str(w.get("word") or "").strip()
                if not txt:
                    continue
                s = max(0, int(round(float(w.get("start") or 0) * 1000)))
                e = max(s + 80, int(round(float(w.get("end") or 0) * 1000)))
                words.append({"word": txt, "startMs": s, "endMs": e})
        else:
            parts = str(seg.get("text") or "").strip().split()
            if parts:
                s0 = max(0, int(round(float(seg.get("start") or 0) * 1000)))
                e0 = max(s0 + 300, int(round(float(seg.get("end") or 0) * 1000)))
                step = (e0 - s0) / len(parts)
                for i, p in enumerate(parts):
                    ws = int(round(s0 + i * step))
                    we = max(ws + 80, int(round(s0 + (i + 1) * step)))
                    words.append({"word": p, "startMs": ws, "endMs": we})
    emit({
        "ok": True,
        "language": res.get("language") or lang or "en",
        "text": str(res.get("text") or "").strip(),
        "words": words,
    })
    sys.exit(0)
except ImportError:
    emit({"ok": False, "error": "Neither faster-whisper nor openai-whisper is installed"})
    sys.exit(2)
except Exception as e:
    emit({"ok": False, "error": f"openai-whisper error: {e}"})
    sys.exit(1)
`.trim();

async function transcribeLocalWhisperFallback(
  audioPath: string,
  req: GroqTranscribeRequest,
  t0: number
): Promise<GroqTranscribeResult> {
  const pythonCandidates = process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python'];
  const langArg = req.language && req.language !== 'auto' ? req.language : 'auto';
  const promptArg = req.promptHint?.trim().slice(0, 600) || '';
  let lastErr = 'Local Whisper not installed (install via: pip install faster-whisper)';

  for (const pyBin of pythonCandidates) {
    try {
      const { stdout } = await execFileAsync(
        pyBin,
        ['-c', LOCAL_WHISPER_PY, audioPath, langArg, promptArg],
        { env: { ...process.env, HF_HUB_OFFLINE: '1' }, timeout: 180_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }
      );
      const trimmed = stdout.trim();
      const jsonStart = trimmed.indexOf('{');
      if (jsonStart >= 0) {
        const parsed = JSON.parse(trimmed.slice(jsonStart)) as LocalWhisperJson;
        if (parsed.ok && Array.isArray(parsed.words)) {
          return {
            ok: true,
            words: parsed.words,
            fullText: parsed.text || parsed.words.map((w) => w.word).join(' '),
            language: parsed.language,
            elapsedMs: Date.now() - t0,
          };
        }
        if (parsed.error) lastErr = parsed.error;
      }
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string; message?: string };
      if (e?.stdout && e.stdout.includes('{')) {
        try {
          const parsed = JSON.parse(e.stdout.slice(e.stdout.indexOf('{'))) as LocalWhisperJson;
          if (parsed.error) lastErr = parsed.error;
        } catch {
          // ignore
        }
      } else if (e?.message) {
        lastErr = e.message.slice(0, 220);
      }
    }
  }

  return {
    ok: false,
    words: [],
    elapsedMs: Date.now() - t0,
    error: lastErr,
  };
}

async function sendAudioFileToGroq(
  audioPath: string,
  req: GroqTranscribeRequest,
  apiKey: string,
  chunkDurationMs?: number
): Promise<GroqTranscribeResult & { rejectedCredit?: boolean }> {
  const t0 = Date.now();
  const audioBuf = fs.readFileSync(audioPath);
  const flac = audioPath.endsWith('.flac');
  const form = new FormData();
  const blob = new Blob([audioBuf], { type: flac ? 'audio/flac' : 'audio/mpeg' });
  form.append('file', blob, flac ? 'audio.flac' : 'audio.mp3');
  form.append('model', req.model || (req.mode === 'lyrics' ? 'whisper-large-v3' : 'whisper-large-v3-turbo'));
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'word');
  form.append('timestamp_granularities[]', 'segment');
  form.append('temperature', '0');

  if (req.language && req.language !== 'auto') {
    form.append('language', req.language);
  }
  // Only send prompt when user supplies a hint or embedded lyrics exist so auto-detect never biases toward English
  if (req.promptHint?.trim()) {
    form.append('prompt', req.promptHint.trim().slice(0, 800));
  }

  const resp = await fetch(GROQ_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.timeout(180_000),
  });

  const rawText = await resp.text();
  let data: GroqVerboseJson = {};
  try {
    data = JSON.parse(rawText) as GroqVerboseJson;
  } catch {
    // non-JSON response body
  }

  if (!resp.ok) {
    const apiMsg = data?.error?.message || rawText.slice(0, 220) || `HTTP ${resp.status}`;
    const groqError =
      resp.status === 401
        ? 'Invalid Groq API key (401).'
        : resp.status === 429
          ? `Groq rate limit reached (429): ${apiMsg}`
          : `Groq API error (${resp.status}): ${apiMsg}`;
    return { ok: false, words: [], elapsedMs: Date.now() - t0, error: groqError };
  }

  if (!Array.isArray(data.words) && !Array.isArray(data.segments)) {
    return { ok: false, words: [], elapsedMs: Date.now() - t0, error: 'Groq returned no usable timestamps.' };
  }

  const words = timedWords(data, req, chunkDurationMs);
  return {
    ok: true,
    words,
    ...(req.mode === 'lyrics' ? { rejectedCredit: data.segments?.some(seg => isCredit(seg.text || '')) } : {}),
    fullText: words.map((w) => w.word).join(' '),
    language: data.language,
    elapsedMs: Date.now() - t0,
  };
}

async function transcribeLyricsGroq(req: GroqTranscribeRequest, started: number): Promise<GroqTranscribeResult> {
  const apiKey = req.apiKey?.trim();
  if (!apiKey) {
    return { ok: false, words: [], elapsedMs: 0, error: 'Enter a Groq key or choose Local only.' };
  }
  if ((req.sourceStartMs !== undefined && !(Number.isFinite(req.sourceStartMs) && req.sourceStartMs >= 0)) ||
      (req.sourceDurationMs !== undefined && !(Number.isFinite(req.sourceDurationMs) && req.sourceDurationMs > 0))) {
    return { ok: false, words: [], elapsedMs: 0, error: 'Invalid transcription range.' };
  }
  if (!req.filePath || !fs.existsSync(req.filePath)) {
    return { ok: false, words: [], elapsedMs: Date.now() - started, error: 'Source media file not found.' };
  }

  // Probe embedded ID3/MP4 lyrics metadata once so Whisper gets exact spelling/script hints
  // and Auto Lang can detect Hindi/Punjabi/Urdu before Pass 1.
  const meta = await probeMediaLyricsMeta(req.filePath);
  const autoPrompt = !req.promptHint?.trim()
    ? buildLyricsPromptHint(meta.lyrics, req.sourceStartMs ?? 0, req.sourceDurationMs ?? 0, meta.totalDurationMs)
    : '';
  const effectivePrompt = req.promptHint?.trim() || autoPrompt || undefined;
  const inferredLang =
    (!req.language || req.language === 'auto')
      ? detectLanguageFromText(req.promptHint?.trim() || meta.lyrics)
      : undefined;
  const effectiveReq: GroqTranscribeRequest = {
    ...req,
    language: inferredLang || req.language,
    promptHint: effectivePrompt,
  };

  let pcmBuf: Buffer;
  try {
    pcmBuf = await extractVocalPcm16k(req.filePath, req.sourceStartMs ?? 0, req.sourceDurationMs);
  } catch (err) {
    return {
      ok: false,
      words: [],
      elapsedMs: Date.now() - started,
      error: `Transcription failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (pcmBuf.length < 512) {
    return { ok: false, words: [], elapsedMs: Date.now() - started, error: 'No audio track found in the selected clip.' };
  }

  const actualDurMs = Math.round((pcmBuf.length / 2 / 16000) * 1000);
  const clipDurMs = req.sourceDurationMs ? Math.min(req.sourceDurationMs, actualDurMs + 100) : actualDurMs;
  const env20ms = buildVocalEnvelope20ms(pcmBuf);
  const chunks = planVocalChunks(env20ms, clipDurMs);

  const normalizeWord = (s: string) => s.normalize().toLowerCase().replace(/[\p{P}\s]+/gu, '').trim();
  const mergedWords: GroqTranscribeWord[] = [];
  let language: string | undefined;
  let rejectedCredit = false;
  let lastError = '';

  for (const ch of chunks) {
    let chunkPath = '';
    try {
      const chDurMs = ch.endMs - ch.startMs;
      // Pick FLAC by default for songs; only fall back to MP3 if chunk somehow exceeds 24 MB.
      const initialFmt: 'flac' | 64 = chDurMs > 12 * 60 * 1000 ? 64 : 'flac';
      chunkPath = await encodePcmSliceToFile(pcmBuf, ch.startMs, ch.endMs, initialFmt);
      for (const bitrate of [64, 32] as const) {
        if (fs.statSync(chunkPath).size <= MAX_UPLOAD_BYTES) break;
        if (bitrate === 64 && !chunkPath.endsWith('.flac')) continue;
        fs.rmSync(chunkPath, { force: true });
        chunkPath = await encodePcmSliceToFile(pcmBuf, ch.startMs, ch.endMs, bitrate);
      }
      if (fs.statSync(chunkPath).size > MAX_UPLOAD_BYTES) {
        return {
          ok: false,
          words: [],
          elapsedMs: Date.now() - started,
          error: 'Extracted audio exceeds the 24 MB upload budget. Select a shorter clip.',
        };
      }

      const res = await sendAudioFileToGroq(chunkPath, effectiveReq, apiKey, chDurMs);
      if (!res.ok) {
        // Hard errors (auth / quota / single chunk) fail fast immediately.
        if (chunks.length === 1 || /401|429/.test(res.error || '')) {
          return { ok: false, words: [], elapsedMs: Date.now() - started, error: res.error };
        }
        lastError = res.error || 'Groq chunk failed';
        continue;
      }
      if (!language && res.language) language = res.language;
      if (res.rejectedCredit) rejectedCredit = true;

      for (let i = 0; i < res.words.length; i++) {
        const w = res.words[i];
        const shifted: GroqTranscribeWord = {
          ...w,
          startMs: ch.startMs + w.startMs,
          endMs: Math.min(clipDurMs, ch.startMs + w.endMs),
          ...(i === 0 ? { lineStart: true } : {}),
        };
        if (shifted.endMs <= shifted.startMs) continue;
        // Deduplicate identical word repeated right across a chunk boundary seam.
        const prev = mergedWords.at(-1);
        if (
          i === 0 &&
          prev &&
          shifted.startMs - prev.endMs <= 350 &&
          normalizeWord(prev.word) &&
          normalizeWord(prev.word) === normalizeWord(shifted.word)
        ) {
          // Keep the cleaner, tighter word (usually the new chunk's onset rather than the previous chunk's stretched tail)
          if (shifted.endMs - shifted.startMs < prev.endMs - prev.startMs) {
            mergedWords[mergedWords.length - 1] = shifted;
          }
          continue;
        }
        mergedWords.push(shifted);
      }
    } catch (err) {
      const msg = `Groq request failed: ${err instanceof Error ? err.message : String(err)}`;
      if (chunks.length === 1) {
        return { ok: false, words: [], elapsedMs: Date.now() - started, error: msg };
      }
      lastError = msg;
    } finally {
      if (chunkPath) fs.rmSync(chunkPath, { force: true });
    }
  }

  let words = refineLyricTimings(cleanLyrics(mergedWords), env20ms);
  let notice: string | undefined;

  // Fallback bounded 28s recheck only when single-chunk auto-detection failed or returned empty/credit-only.
  if (chunks.length === 1 || !words.length) {
    const review = planReview(words, clipDurMs, rejectedCredit);
    words = review.words;
    if (review.suspicious) notice = 'Filtered suspect lyrics. Check the intro and outro.';
    if (review.window && effectiveReq.reviewLyrics !== false && (!words.length || chunks.length === 1)) {
      const { startMs, endMs } = review.window;
      const retry = await transcribeRange(
        {
          ...effectiveReq,
          sourceStartMs: (req.sourceStartMs ?? 0) + startMs,
          sourceDurationMs: endMs - startMs,
          language: reviewLanguage(effectiveReq, words.length ? language : undefined),
        },
        true
      );
      const where = (startMs / 1000).toFixed(1) + '–' + (endMs / 1000).toFixed(1) + 's';
      if (retry.ok) {
        const merged = refineLyricTimings(mergeReview(words, retry.words, review.window), env20ms);
        const added = merged.length - words.length;
        if (!words.length && added) language = retry.language;
        words = merged;
        notice = 'Rechecked ' + where + ' in source clip. ' + (added ? 'Recovered ' + added + ' words.' : 'No extra lines confirmed.');
      } else {
        notice = 'Could not recheck ' + where + '. ' + retry.error;
      }
    }
  }

  if (!words.length) {
    return {
      ok: false,
      words: [],
      elapsedMs: Date.now() - started,
      error: lastError || ('No reliable lyrics detected. Choose the sung language or trim to a verse. ' + (notice ?? '')),
    };
  }
  return {
    ok: true,
    words,
    language,
    fullText: words.map((w) => w.word).join(' '),
    notice,
    elapsedMs: Date.now() - started,
  };
}

export async function transcribeWithGroq(req: GroqTranscribeRequest): Promise<GroqTranscribeResult> {
  const started = Date.now();
  if (req.mode === 'lyrics' && req.provider === 'groq') {
    return transcribeLyricsGroq(req, started);
  }
  return transcribeRange(req);
}

async function transcribeRange(req: GroqTranscribeRequest, focusVoice = false): Promise<GroqTranscribeResult & { rejectedCredit?: boolean }> {
  const t0 = Date.now();
  const apiKey = req.provider === 'groq' ? req.apiKey?.trim() : undefined;
  if (req.provider === 'groq' && !apiKey) {
    return { ok: false, words: [], elapsedMs: 0, error: 'Enter a Groq key or choose Local only.' };
  }
  if ((req.sourceStartMs !== undefined && !(Number.isFinite(req.sourceStartMs) && req.sourceStartMs >= 0)) ||
      (req.sourceDurationMs !== undefined && !(Number.isFinite(req.sourceDurationMs) && req.sourceDurationMs > 0))) {
    return { ok: false, words: [], elapsedMs: 0, error: 'Invalid transcription range.' };
  }
  if (!req.filePath || !fs.existsSync(req.filePath)) {
    return { ok: false, words: [], elapsedMs: Date.now() - t0, error: 'Source media file not found.' };
  }

  let audioPath = '';
  let groqError = '';
  try {
    // Avoid an extra lossy encode for songs. Fall back to compact audio for long selections.
    audioPath = await extractAudio(req, apiKey && req.mode === 'lyrics' ? 'flac' : 64, focusVoice);
    if (!fs.existsSync(audioPath) || fs.statSync(audioPath).size < 256) {
      return {
        ok: false,
        words: [],
        elapsedMs: Date.now() - t0,
        error: 'No audio track found in the selected clip.',
      };
    }

    if (apiKey) {
      try {
        for (const bitrate of [64, 32] as const) {
          if (fs.statSync(audioPath).size <= MAX_UPLOAD_BYTES) break;
          if (bitrate === 64 && !audioPath.endsWith('.flac')) continue;
          fs.rmSync(audioPath, { force: true });
          audioPath = await extractAudio(req, bitrate, focusVoice);
        }
        if (fs.statSync(audioPath).size > MAX_UPLOAD_BYTES) {
          groqError = 'Extracted audio exceeds the 24 MB upload budget. Select a shorter clip.';
        } else {
          const sent = await sendAudioFileToGroq(audioPath, req, apiKey);
          if (sent.ok) return sent;
          groqError = sent.error || 'Groq transcription failed.';
        }
      } catch (err) {
        groqError = `Groq request failed: ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    if (apiKey) return { ok: false, words: [], elapsedMs: Date.now() - t0, error: groqError };
    const localRes = await transcribeLocalWhisperFallback(audioPath, req, t0);
    if (localRes.ok) return localRes;
    return {
      ...localRes,
      error: 'Local Whisper unavailable. Install a local model first. ' + (localRes.error || ''),
    };
  } catch (err) {
    return {
      ok: false,
      words: [],
      elapsedMs: Date.now() - t0,
      error: `Transcription failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    if (audioPath) fs.rmSync(audioPath, { force: true });
  }
}

const GROQ_MODELS_URL = 'https://api.groq.com/openai/v1/models';

const PREFERRED_TRANSLATE_MODELS = [
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'qwen/qwen3.8-27b',
  'qwen/qwen3-32b',
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
];

let cachedGroqChatModels: { fetchedAt: number; models: string[] } | null = null;

async function resolveGroqTranslateModels(apiKey: string): Promise<string[]> {
  const now = Date.now();
  if (cachedGroqChatModels && now - cachedGroqChatModels.fetchedAt < 10 * 60 * 1000) {
    return cachedGroqChatModels.models;
  }
  try {
    const resp = await fetch(GROQ_MODELS_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (resp.ok) {
      const data = (await resp.json()) as {
        data?: Array<{ id?: string; active?: boolean }>;
      };
      const liveIds = (data.data || [])
        .filter((m) => m.active !== false && typeof m.id === 'string')
        .map((m) => m.id!)
        .filter(
          (id) =>
            !/whisper|orpheus|guard|safeguard|tts|playai|distil-whisper|embedding/i.test(id)
        );
      if (liveIds.length > 0) {
        const liveSet = new Set(liveIds);
        const ordered: string[] = [];
        for (const pref of PREFERRED_TRANSLATE_MODELS) {
          if (liveSet.has(pref)) ordered.push(pref);
        }
        // Also prioritize any newer gpt-oss / qwen / llama chat models automatically
        for (const id of liveIds) {
          if (!ordered.includes(id) && /gpt-oss|qwen|llama/i.test(id)) ordered.push(id);
        }
        for (const id of liveIds) {
          if (!ordered.includes(id)) ordered.push(id);
        }
        cachedGroqChatModels = { fetchedAt: now, models: ordered };
        return ordered;
      }
    }
  } catch {
    // Fall back to static preference list if /models lookup fails
  }
  return PREFERRED_TRANSLATE_MODELS;
}

function extractTranslationJson(content: string): { translations?: Array<{ id?: string; text?: string }> } {
  // Strip optional <think>...</think> blocks or ```json fences
  const stripped = content
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(stripped) as { translations?: Array<{ id?: string; text?: string }> };
  } catch {
    const start = stripped.indexOf('{');
    const end = stripped.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(stripped.slice(start, end + 1)) as {
        translations?: Array<{ id?: string; text?: string }>;
      };
    }
    throw new Error('Could not parse JSON translation response.');
  }
}

export async function translateCaptionsWithGroq(
  req: GroqTranslateRequest
): Promise<GroqTranslateResult> {
  const t0 = Date.now();
  const apiKey = req.apiKey?.trim();
  if (!apiKey) {
    return {
      ok: false,
      translations: [],
      error: 'Groq API key not set. Add your free key from console.groq.com/keys in the Script panel.',
    };
  }
  if (!req.lines || req.lines.length === 0) {
    return { ok: false, translations: [], error: 'No caption lines on T1 to translate.' };
  }

  try {
    const systemPrompt =
      'You are an expert short-form video subtitle translator. Translate each caption line naturally into the requested target language while keeping lines concise and punchy for on-screen captions. Preserve every item id exactly. Return ONLY valid JSON in the exact shape: {"translations":[{"id":"...","text":"..."}]}.';
    const userPayload = JSON.stringify({
      targetLanguage: req.targetLanguage,
      lines: req.lines,
    });

    const candidateModels = await resolveGroqTranslateModels(apiKey);
    let lastError = 'No compatible Groq chat model available.';

    for (const model of candidateModels.slice(0, 4)) {
      const resp = await fetch(GROQ_CHAT_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          temperature: 0.15,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPayload },
          ],
        }),
      });

      const raw = await resp.text();
      if (!resp.ok) {
        lastError = `Groq translate error (${resp.status} on ${model}): ${raw.slice(0, 200)}`;
        if (resp.status === 401) {
          return {
            ok: false,
            translations: [],
            elapsedMs: Date.now() - t0,
            error: 'Invalid Groq API key (401). Check your key at console.groq.com/keys.',
          };
        }
        // Retry next live model on model_not_found / decommissioned / unsupported response_format
        if (
          resp.status === 404 ||
          resp.status === 400 ||
          /model_not_found|decommissioned|does not exist/i.test(raw)
        ) {
          cachedGroqChatModels = null;
          continue;
        }
        return {
          ok: false,
          translations: [],
          elapsedMs: Date.now() - t0,
          error: lastError,
        };
      }

      const parsed = JSON.parse(raw) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = parsed.choices?.[0]?.message?.content || '{}';
      const inner = extractTranslationJson(content);
      const translations = (inner.translations || [])
        .filter((x) => typeof x.id === 'string' && typeof x.text === 'string' && x.text.trim().length > 0)
        .map((x) => ({ id: x.id!, text: x.text!.trim() }));

      if (translations.length > 0) {
        return {
          ok: true,
          translations,
          elapsedMs: Date.now() - t0,
        };
      }
      lastError = `Groq (${model}) returned empty translation response.`;
    }

    return {
      ok: false,
      translations: [],
      elapsedMs: Date.now() - t0,
      error: lastError,
    };
  } catch (err) {
    return {
      ok: false,
      translations: [],
      elapsedMs: Date.now() - t0,
      error: `Translation failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
