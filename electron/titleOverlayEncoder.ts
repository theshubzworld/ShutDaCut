import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveFfmpegPath } from './mediaProbe';

export const SDCT_MAGIC = 'SDCT';
export const SDCT_VERSION = 1;
export const SDCT_HEADER_BYTES = 40;
export const SDCT_ENTRY_BYTES = 40;

interface SdctEntryRecord {
  startFrame: number;
  endFrame: number;
  cropX: number;
  cropY: number;
  cropW: number;
  cropH: number;
  compBytes: number;
  dataOffset: number;
}

interface MkvTitleEncodeSession {
  kind: 'mkv';
  id: string;
  filePath: string;
  proc: ChildProcess;
  stderr: string;
  closed: Promise<{ ok: boolean; error?: string }>;
}

interface SdctTitleEncodeSession {
  kind: 'sdctitle';
  id: string;
  filePath: string;
  fd: number;
  canvasW: number;
  canvasH: number;
  fps: number;
  totalFrames: number;
  writeOffset: number;
  entries: SdctEntryRecord[];
}

type TitleEncodeSession = MkvTitleEncodeSession | SdctTitleEncodeSession;

const sessions = new Map<string, TitleEncodeSession>();

/**
 * Ultra-fast lossless Zero-Skip RGBA RLE encoder (32-bit pixel granularity).
 * Packet header (uint16 LE):
 *  - bit 15 == 0: transparent zero-alpha run of `(hdr & 0x7FFF) + 1` pixels (2 bytes total)
 *  - bit 15 == 1: literal RGBA run of `(hdr & 0x7FFF) + 1` pixels followed by `count * 4` bytes
 */
export function encodeRgbaZeroRle(rgba: Uint8Array): Buffer {
  const pixelCount = rgba.byteLength >>> 2;
  if (pixelCount === 0) return Buffer.alloc(0);

  const srcBuf = Buffer.from(rgba.buffer, rgba.byteOffset, pixelCount * 4);
  const aligned = (rgba.byteOffset & 3) === 0;
  const u32 = aligned
    ? new Uint32Array(rgba.buffer, rgba.byteOffset, pixelCount)
    : new Uint32Array(srcBuf.buffer, srcBuf.byteOffset, pixelCount);

  const maxOut = pixelCount * 4 + 4 + Math.ceil(pixelCount / 32768) * 2;
  const out = Buffer.allocUnsafe(maxOut);
  let outPos = 0;
  let i = 0;

  while (i < pixelCount) {
    if ((u32[i] & 0xff000000) === 0) {
      let run = 1;
      const limit = Math.min(pixelCount - i, 32768);
      while (run < limit && (u32[i + run] & 0xff000000) === 0) {
        run++;
      }
      out.writeUInt16LE(run - 1, outPos);
      outPos += 2;
      i += run;
    } else {
      let run = 1;
      const limit = Math.min(pixelCount - i, 32768);
      while (run < limit && (u32[i + run] & 0xff000000) !== 0) {
        run++;
      }
      out.writeUInt16LE(0x8000 | (run - 1), outPos);
      outPos += 2;
      const byteStart = i * 4;
      const byteLen = run * 4;
      srcBuf.copy(out, outPos, byteStart, byteStart + byteLen);
      outPos += byteLen;
      i += run;
    }
  }

  return out.subarray(0, outPos);
}

/**
 * Decodes a Zero-Skip RGBA RLE buffer into `outRgba` (must be at least `pixelCount * 4` bytes).
 */
export function decodeRgbaZeroRle(comp: Uint8Array, pixelCount: number, outRgba: Uint8Array): boolean {
  if (outRgba.byteLength < pixelCount * 4) return false;
  const compBuf = Buffer.from(comp.buffer, comp.byteOffset, comp.byteLength);
  let inPos = 0;
  let pxOut = 0;

  while (pxOut < pixelCount) {
    if (inPos + 2 > compBuf.length) return false;
    const hdr = compBuf.readUInt16LE(inPos);
    inPos += 2;
    const count = (hdr & 0x7fff) + 1;
    if (pxOut + count > pixelCount) return false;

    if ((hdr & 0x8000) === 0) {
      outRgba.fill(0, pxOut * 4, (pxOut + count) * 4);
    } else {
      const byteLen = count * 4;
      if (inPos + byteLen > compBuf.length) return false;
      outRgba.set(compBuf.subarray(inPos, inPos + byteLen), pxOut * 4);
      inPos += byteLen;
    }
    pxOut += count;
  }

  return pxOut === pixelCount;
}

export function isSdctitleFile(filePath: string): boolean {
  if (!filePath || !fs.existsSync(filePath)) return false;
  let fd = -1;
  try {
    fd = fs.openSync(filePath, 'r');
    const hdr = Buffer.alloc(4);
    const n = fs.readSync(fd, hdr, 0, 4, 0);
    return n === 4 && hdr.toString('ascii') === SDCT_MAGIC;
  } catch {
    return false;
  } finally {
    if (fd >= 0) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

/**
 * Fallback converter: expands a compact `.sdctitle` binary pack to a utvideo `.mkv`
 * ONLY if the Native D3D11 GPU renderer unexpectedly fails and falls back to FFmpeg.
 */
export async function transcodeSdctitleToMkv(
  sdctPath: string,
  mkvPath: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const raw = fs.readFileSync(sdctPath);
    if (raw.length < SDCT_HEADER_BYTES || raw.subarray(0, 4).toString('ascii') !== SDCT_MAGIC) {
      return { ok: false, error: 'Invalid .sdctitle header' };
    }
    const version = raw.readUInt32LE(4);
    const canvasW = raw.readUInt32LE(8);
    const canvasH = raw.readUInt32LE(12);
    const fps = Math.max(1, raw.readUInt32LE(16));
    const entryCount = raw.readUInt32LE(24);
    const indexOffset = Number(raw.readBigUInt64LE(32));
    if (version !== SDCT_VERSION || canvasW <= 0 || canvasH <= 0 || indexOffset + entryCount * SDCT_ENTRY_BYTES > raw.length) {
      return { ok: false, error: 'Corrupt .sdctitle index' };
    }

    const ffmpeg = resolveFfmpegPath();
    const proc = spawn(
      ffmpeg,
      [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${canvasW}x${canvasH}`, '-r', String(fps), '-i', 'pipe:0',
        '-c:v', 'utvideo', '-pix_fmt', 'rgba', mkvPath,
      ],
      { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true }
    );

    let stderr = '';
    proc.stderr?.on('data', (c: Buffer) => { stderr = (stderr + c.toString()).slice(-1000); });
    const closed = new Promise<{ ok: boolean; error?: string }>((resolve) => {
      proc.on('error', (err) => resolve({ ok: false, error: err.message }));
      proc.on('close', (code) => {
        if (code === 0 && fs.existsSync(mkvPath) && fs.statSync(mkvPath).size > 0) resolve({ ok: true });
        else resolve({ ok: false, error: stderr.trim() || `FFmpeg exited ${code}` });
      });
    });

    const fullFrame = Buffer.alloc(canvasW * canvasH * 4);
    const rowStride = canvasW * 4;
    let prevX = 0, prevY = 0, prevW = 0, prevH = 0;

    for (let i = 0; i < entryCount; i++) {
      const base = indexOffset + i * SDCT_ENTRY_BYTES;
      const startFrame = raw.readUInt32LE(base);
      const endFrame = raw.readUInt32LE(base + 4);
      const cropX = raw.readUInt32LE(base + 8);
      const cropY = raw.readUInt32LE(base + 12);
      const cropW = raw.readUInt32LE(base + 16);
      const cropH = raw.readUInt32LE(base + 20);
      const compBytes = raw.readUInt32LE(base + 24);
      const dataOffset = Number(raw.readBigUInt64LE(base + 32));
      const repeat = Math.max(1, endFrame - startFrame);

      if (prevW > 0 && prevH > 0) {
        for (let r = 0; r < prevH; r++) {
          const rowOff = (prevY + r) * rowStride + prevX * 4;
          fullFrame.fill(0, rowOff, rowOff + prevW * 4);
        }
      }
      if (cropW > 0 && cropH > 0 && compBytes > 0) {
        const cropBuf = new Uint8Array(cropW * cropH * 4);
        const compSlice = raw.subarray(dataOffset, dataOffset + compBytes);
        if (decodeRgbaZeroRle(compSlice, cropW * cropH, cropBuf)) {
          const cropStride = cropW * 4;
          for (let r = 0; r < cropH; r++) {
            const dstOff = (cropY + r) * rowStride + cropX * 4;
            fullFrame.set(cropBuf.subarray(r * cropStride, (r + 1) * cropStride), dstOff);
          }
        }
      }
      prevX = cropX; prevY = cropY; prevW = cropW; prevH = cropH;

      for (let k = 0; k < repeat; k++) {
        if (!proc.stdin || proc.stdin.destroyed) break;
        if (!proc.stdin.write(fullFrame)) {
          await new Promise<void>((resolve) => proc.stdin!.once('drain', resolve));
        }
      }
    }

    if (proc.stdin && !proc.stdin.destroyed) proc.stdin.end();
    return await closed;
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

export function beginTitleOverlayEncode(req: {
  clipId: string;
  width: number;
  height: number;
  fps: number;
  format?: 'sdctitle' | 'mkv' | 'mp4';
}): { ok: boolean; sessionId?: string; filePath?: string; error?: string } {
  try {
    const w = Math.max(2, req.width - (req.width % 2));
    const h = Math.max(2, req.height - (req.height % 2));
    const fps = Math.max(1, Math.round(req.fps || 30));
    const safeId = req.clipId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'title';
    const sessionId = `${safeId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    if (req.format === 'sdctitle') {
      const filePath = path.join(os.tmpdir(), `shutdacut-title-${sessionId}.sdctitle`);
      const fd = fs.openSync(filePath, 'w');
      // Reserve 40-byte header at offset 0 (filled in on endTitleOverlayEncode)
      const placeholder = Buffer.alloc(SDCT_HEADER_BYTES);
      fs.writeSync(fd, placeholder, 0, SDCT_HEADER_BYTES, 0);

      const session: SdctTitleEncodeSession = {
        kind: 'sdctitle',
        id: sessionId,
        filePath,
        fd,
        canvasW: w,
        canvasH: h,
        fps,
        totalFrames: 0,
        writeOffset: SDCT_HEADER_BYTES,
        entries: [],
      };
      sessions.set(sessionId, session);
      return { ok: true, sessionId, filePath };
    }

    const ffmpeg = resolveFfmpegPath();
    const isMp4 = req.format === 'mp4';
    const filePath = path.join(
      os.tmpdir(),
      isMp4 ? `shutdacut-backdrop-${sessionId}.mp4` : `shutdacut-title-${sessionId}.mkv`
    );

    const ffmpegArgs = isMp4
      ? [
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
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '15',
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart',
          filePath,
        ]
      : [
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
        ];

    const proc = spawn(ffmpeg, ffmpegArgs, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });

    const session: MkvTitleEncodeSession = {
      kind: 'mkv',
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
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}): Promise<{ ok: boolean; error?: string }> {
  const session = sessions.get(req.sessionId);
  if (!session) {
    return { ok: false, error: 'Title overlay session not active' };
  }
  const count = Math.max(1, Math.min(36000, Math.round(req.repeat ?? 1)));

  if (session.kind === 'sdctitle') {
    try {
      const cropX = Math.max(0, Math.min(session.canvasW, Math.round(req.x ?? 0)));
      const cropY = Math.max(0, Math.min(session.canvasH, Math.round(req.y ?? 0)));
      const cropW = Math.max(0, Math.min(session.canvasW - cropX, Math.round(req.w ?? session.canvasW)));
      const cropH = Math.max(0, Math.min(session.canvasH - cropY, Math.round(req.h ?? session.canvasH)));
      const startFrame = session.totalFrames;
      const endFrame = startFrame + count;
      session.totalFrames = endFrame;

      // Coalesce consecutive completely empty frames in O(1)
      const prev = session.entries.length > 0 ? session.entries[session.entries.length - 1] : null;
      if ((cropW === 0 || cropH === 0 || req.rgba.byteLength === 0) && prev && prev.cropW === 0 && prev.cropH === 0) {
        prev.endFrame = endFrame;
        return { ok: true };
      }

      if (cropW === 0 || cropH === 0 || req.rgba.byteLength === 0) {
        session.entries.push({
          startFrame,
          endFrame,
          cropX: 0,
          cropY: 0,
          cropW: 0,
          cropH: 0,
          compBytes: 0,
          dataOffset: session.writeOffset,
        });
        return { ok: true };
      }

      const expectedBytes = cropW * cropH * 4;
      const payloadSlice =
        req.rgba.byteLength >= expectedBytes
          ? new Uint8Array(req.rgba.buffer, req.rgba.byteOffset, expectedBytes)
          : req.rgba;
      const comp = encodeRgbaZeroRle(payloadSlice);
      const dataOffset = session.writeOffset;
      if (comp.length > 0) {
        fs.writeSync(session.fd, comp, 0, comp.length, dataOffset);
        session.writeOffset += comp.length;
      }

      session.entries.push({
        startFrame,
        endFrame,
        cropX,
        cropY,
        cropW,
        cropH,
        compBytes: comp.length,
        dataOffset,
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  }

  if (!session.proc.stdin || session.proc.stdin.destroyed) {
    return { ok: false, error: 'Title overlay session not active' };
  }
  const buf = Buffer.from(req.rgba.buffer, req.rgba.byteOffset, req.rgba.byteLength);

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
  loopToDurationSec?: number;
}): Promise<{ ok: boolean; filePath?: string; error?: string }> {
  const session = sessions.get(req.sessionId);
  if (!session) return { ok: false, error: 'Session not found' };

  if (session.kind === 'sdctitle') {
    sessions.delete(req.sessionId);
    try {
      const indexOffset = session.writeOffset;
      const indexBuf = Buffer.alloc(session.entries.length * SDCT_ENTRY_BYTES);
      for (let i = 0; i < session.entries.length; i++) {
        const e = session.entries[i];
        const off = i * SDCT_ENTRY_BYTES;
        indexBuf.writeUInt32LE(e.startFrame, off + 0);
        indexBuf.writeUInt32LE(e.endFrame, off + 4);
        indexBuf.writeUInt32LE(e.cropX, off + 8);
        indexBuf.writeUInt32LE(e.cropY, off + 12);
        indexBuf.writeUInt32LE(e.cropW, off + 16);
        indexBuf.writeUInt32LE(e.cropH, off + 20);
        indexBuf.writeUInt32LE(e.compBytes, off + 24);
        indexBuf.writeUInt32LE(0, off + 28);
        indexBuf.writeBigUInt64LE(BigInt(e.dataOffset), off + 32);
      }
      if (indexBuf.length > 0) {
        fs.writeSync(session.fd, indexBuf, 0, indexBuf.length, indexOffset);
      }

      const headerBuf = Buffer.alloc(SDCT_HEADER_BYTES);
      headerBuf.write(SDCT_MAGIC, 0, 4, 'ascii');
      headerBuf.writeUInt32LE(SDCT_VERSION, 4);
      headerBuf.writeUInt32LE(session.canvasW, 8);
      headerBuf.writeUInt32LE(session.canvasH, 12);
      headerBuf.writeUInt32LE(session.fps, 16);
      headerBuf.writeUInt32LE(session.totalFrames, 20);
      headerBuf.writeUInt32LE(session.entries.length, 24);
      headerBuf.writeUInt32LE(0, 28);
      headerBuf.writeBigUInt64LE(BigInt(indexOffset), 32);
      fs.writeSync(session.fd, headerBuf, 0, SDCT_HEADER_BYTES, 0);
      fs.closeSync(session.fd);

      return { ok: true, filePath: session.filePath };
    } catch (err) {
      try { fs.closeSync(session.fd); } catch { /* ignore */ }
      cleanupTitleOverlays([session.filePath]);
      return { ok: false, error: String(err) };
    }
  }

  try {
    if (session.proc.stdin && !session.proc.stdin.destroyed) {
      session.proc.stdin.end();
    }
    const res = await session.closed;
    if (!res.ok) return { ok: false, error: res.error };

    // Fast zero-reencode stream-copy loop expansion so looped Music Backdrops stay 100% on Native Hardware GPU!
    const targetSec = req.loopToDurationSec && req.loopToDurationSec > 0.25 ? req.loopToDurationSec : 0;
    if (targetSec > 0 && session.filePath.toLowerCase().endsWith('.mp4')) {
      const loopedPath = session.filePath.replace(/\.mp4$/i, '-loop.mp4');
      const ffmpeg = resolveFfmpegPath();
      const remuxOk = await new Promise<boolean>((resolve) => {
        const remuxProc = spawn(
          ffmpeg,
          [
            '-y',
            '-hide_banner',
            '-loglevel',
            'error',
            '-stream_loop',
            '-1',
            '-i',
            session.filePath,
            '-t',
            targetSec.toFixed(3),
            '-c',
            'copy',
            '-movflags',
            '+faststart',
            loopedPath,
          ],
          { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }
        );
        remuxProc.on('error', () => resolve(false));
        remuxProc.on('close', (code) => {
          resolve(code === 0 && fs.existsSync(loopedPath) && fs.statSync(loopedPath).size > 256);
        });
      });
      if (remuxOk) {
        cleanupTitleOverlays([session.filePath]);
        return { ok: true, filePath: loopedPath };
      }
      cleanupTitleOverlays([loopedPath]);
    }

    return { ok: true, filePath: session.filePath };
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
