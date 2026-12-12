import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveFfmpegPath } from './mediaProbe';

interface TitleEncodeSession {
  id: string;
  filePath: string;
  proc: ChildProcess;
  stderr: string;
  closed: Promise<{ ok: boolean; error?: string }>;
}

const sessions = new Map<string, TitleEncodeSession>();

export function beginTitleOverlayEncode(req: {
  clipId: string;
  width: number;
  height: number;
  fps: number;
}): { ok: boolean; sessionId?: string; filePath?: string; error?: string } {
  try {
    const ffmpeg = resolveFfmpegPath();
    const w = Math.max(2, req.width - (req.width % 2));
    const h = Math.max(2, req.height - (req.height % 2));
    const fps = Math.max(1, Math.round(req.fps || 30));
    const safeId = req.clipId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'title';
    const sessionId = `${safeId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const filePath = path.join(os.tmpdir(), `shutdacut-title-${sessionId}.mkv`);

    const proc = spawn(
      ffmpeg,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgba',
        '-s',
        `${w}x${h}`,
        '-r',
        String(fps),
        '-i',
        'pipe:0',
        '-c:v',
        'utvideo',
        '-pix_fmt',
        'rgba',
        filePath,
      ],
      { stdio: ['pipe', 'ignore', 'pipe'] }
    );

    const session: TitleEncodeSession = {
      id: sessionId,
      filePath,
      proc,
      stderr: '',
      closed: Promise.resolve({ ok: false }),
    };

    proc.stdin?.on('error', err => { session.stderr = err.message; });
    proc.stderr?.on('data', (chunk: Buffer) => {
      session.stderr = (session.stderr + chunk.toString()).slice(-1500);
    });

    session.closed = new Promise((resolve) => {
      proc.on('error', (err) => {
        sessions.delete(sessionId);
        resolve({ ok: false, error: err.message });
      });
      proc.on('close', (code) => {
        sessions.delete(sessionId);
        if (code === 0 && fs.existsSync(filePath) && fs.statSync(filePath).size > 0) {
          resolve({ ok: true });
        } else {
          cleanupTitleOverlays([filePath]);
          resolve({
            ok: false,
            error: session.stderr.trim() || `Title overlay encoder exited with code ${code}`,
          });
        }
      });
    });

    sessions.set(sessionId, session);
    return { ok: true, sessionId, filePath };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

export async function writeTitleOverlayFrame(req: {
  sessionId: string;
  rgba: Uint8Array;
  repeat?: number;
}): Promise<{ ok: boolean; error?: string }> {
  const session = sessions.get(req.sessionId);
  if (!session || !session.proc.stdin || session.proc.stdin.destroyed) {
    return { ok: false, error: 'Title overlay session not active' };
  }
  const buf = Buffer.from(req.rgba.buffer, req.rgba.byteOffset, req.rgba.byteLength);
  const count = Math.max(1, Math.min(3600, Math.round(req.repeat ?? 1)));

  try {
    for (let i = 0; i < count; i++) {
      if (session.proc.stdin.destroyed) {
        return { ok: false, error: 'Title overlay pipe closed early' };
      }
      const canContinue = session.proc.stdin.write(buf);
      if (!canContinue) {
        const stream = session.proc.stdin;
        await new Promise<void>((resolve, reject) => {
          const done = () => { cleanup(); resolve(); };
          const closed = () => { cleanup(); reject(new Error('Title encoder stopped during frame write')); };
          const cleanup = () => {
            stream.off('drain', done);
            stream.off('close', closed);
            stream.off('error', closed);
          };
          stream.once('drain', done);
          stream.once('close', closed);
          stream.once('error', closed);
        });
      }
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

export async function endTitleOverlayEncode(req: {
  sessionId: string;
}): Promise<{ ok: boolean; filePath?: string; error?: string }> {
  const session = sessions.get(req.sessionId);
  if (!session) return { ok: false, error: 'Session not found' };
  try {
    if (session.proc.stdin && !session.proc.stdin.destroyed) {
      session.proc.stdin.end();
    }
    const res = await session.closed;
    return res.ok ? { ok: true, filePath: session.filePath } : { ok: false, error: res.error };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

export function cleanupTitleOverlays(filePaths: string[]): void {
  for (const p of filePaths) {
    if (!p) continue;
    try {
      fs.rmSync(p, { force: true });
    } catch {
      // ignore
    }
  }
}
