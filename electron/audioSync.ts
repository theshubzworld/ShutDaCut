import { Worker } from 'node:worker_threads';
import path from 'node:path';
import type { AudioSyncRequest, AudioSyncResult } from '../shared/types';
import { resolveFfmpegPath } from './mediaProbe';

// Bound concurrent decoders and FFT allocations even for large group selections.
let queue = Promise.resolve();
export function syncAudioClipsOffset(req: AudioSyncRequest): Promise<AudioSyncResult> {
  const task = queue.then(() => new Promise<AudioSyncResult>((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'audioSyncWorker.cjs'), {
      workerData: { req, ffmpeg: resolveFfmpegPath() },
    });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('Audio sync worker stopped before returning a result')));
  })).catch((err): AudioSyncResult => ({
    ok: false, offsetMs: 0, confidence: 0, error: String(err),
  }));
  queue = task.then(() => undefined);
  return task;
}
