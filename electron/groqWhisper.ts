import { execFile } from 'node:child_process';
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

async function extractCompactMp3(req: GroqTranscribeRequest, bitrateKbps: number): Promise<string> {
  const ffmpeg = resolveFfmpegPath();
  const outMp3 = path.join(os.tmpdir(), `shutdacut-groq-${Date.now()}-${bitrateKbps}k.mp3`);
  await execFileAsync(
    ffmpeg,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      req.filePath,
      ...(req.sourceStartMs ? ['-ss', (req.sourceStartMs / 1000).toFixed(6)] : []),
      ...(req.sourceDurationMs ? ['-t', (req.sourceDurationMs / 1000).toFixed(6)] : []),
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'libmp3lame',
      '-b:a',
      `${bitrateKbps}k`,
      outMp3,
    ],
    { timeout: 60000 }
  );
  return outMp3;
}

interface GroqVerboseJson {
  text?: string;
  language?: string;
  words?: Array<{ word?: string; start?: number; end?: number }>;
  segments?: Array<{ start?: number; end?: number; text?: string }>;
  error?: { message?: string };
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

export async function transcribeWithGroq(req: GroqTranscribeRequest): Promise<GroqTranscribeResult> {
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

  let mp3Path = '';
  let groqError = !apiKey
    ? 'No Groq API key configured.'
    : '';
  try {
    mp3Path = await extractCompactMp3(req, 64);
    if (!fs.existsSync(mp3Path) || fs.statSync(mp3Path).size < 256) {
      return {
        ok: false,
        words: [],
        elapsedMs: Date.now() - t0,
        error: 'No audio track found in the selected clip.',
      };
    }

    if (apiKey) {
      try {
        if (fs.statSync(mp3Path).size > MAX_UPLOAD_BYTES) {
          fs.rmSync(mp3Path, { force: true });
          mp3Path = await extractCompactMp3(req, 32);
        }
        const audioBuf = fs.readFileSync(mp3Path);
        if (audioBuf.length > MAX_UPLOAD_BYTES) {
          groqError = 'Extracted audio exceeds Groq 24 MB upload limit.';
        } else {
          const form = new FormData();
          const blob = new Blob([audioBuf], { type: 'audio/mpeg' });
          form.append('file', blob, 'audio.mp3');
          form.append('model', req.model || 'whisper-large-v3-turbo');
          form.append('response_format', 'verbose_json');
          form.append('timestamp_granularities[]', 'word');
          form.append('timestamp_granularities[]', 'segment');
          // Deterministic temperature=0 prevents timestamp drift and lyric hallucinations (Recordme pattern)
          form.append('temperature', '0');

          if (req.language && req.language !== 'auto') {
            form.append('language', req.language);
          }
          // Only send prompt when user supplies a hint so auto-detect never biases toward English
          if (req.promptHint?.trim()) {
            form.append('prompt', req.promptHint.trim().slice(0, 800));
          }

          const resp = await fetch(GROQ_URL, {
            method: 'POST',
            headers: { Authorization: `Bearer ${apiKey}` },
            body: form,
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
            groqError =
              resp.status === 401
                ? 'Invalid Groq API key (401).'
                : resp.status === 429
                  ? `Groq rate limit reached (429): ${apiMsg}`
                  : `Groq API error (${resp.status}): ${apiMsg}`;
          } else {
            let words: GroqTranscribeWord[] = (data.words || [])
              .map((w) => {
                const startMs = Math.max(0, Math.round(Number(w.start || 0) * 1000));
                const endMs = Math.max(startMs + 80, Math.round(Number(w.end || 0) * 1000));
                return {
                  word: String(w.word || '').trim(),
                  startMs,
                  endMs,
                };
              })
              .filter((w) => w.word.length > 0);

            // Fallback to segments if Groq returned segment timings only
            if (words.length === 0 && Array.isArray(data.segments)) {
              const segWords: GroqTranscribeWord[] = [];
              for (const seg of data.segments) {
                const parts = String(seg.text || '')
                  .trim()
                  .split(/\s+/)
                  .filter(Boolean);
                if (parts.length === 0) continue;
                const sMs = Math.max(0, Math.round(Number(seg.start || 0) * 1000));
                const eMs = Math.max(sMs + 400, Math.round(Number(seg.end || 0) * 1000));
                const step = (eMs - sMs) / parts.length;
                parts.forEach((word, i) => {
                  const ws = Math.round(sMs + i * step);
                  const we = Math.max(ws + 80, Math.round(sMs + (i + 1) * step));
                  segWords.push({ word, startMs: ws, endMs: we });
                });
              }
              words = segWords;
            }

            return {
              ok: true,
              words,
              fullText: data.text || words.map((w) => w.word).join(' '),
              language: data.language,
              elapsedMs: Date.now() - t0,
            };
          }
        }
      } catch (err) {
        groqError = `Groq request failed: ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    // Automatic Offline Local Whisper Fallback (faster-whisper / openai-whisper)
    const localRes = await transcribeLocalWhisperFallback(mp3Path, req, t0);
    if (localRes.ok) {
      return localRes;
    }

    return {
      ok: false,
      words: [],
      elapsedMs: Date.now() - t0,
      error: !apiKey ? `Local Whisper unavailable. Install a local model first. ${localRes.error || ''}` : `${groqError} Local offline fallback also failed: ${localRes.error}. Add a Groq key (console.groq.com/keys) or run "pip install faster-whisper" for offline captions.`,
    };
  } catch (err) {
    return {
      ok: false,
      words: [],
      elapsedMs: Date.now() - t0,
      error: `Transcription failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    if (mp3Path) fs.rmSync(mp3Path, { force: true });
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
