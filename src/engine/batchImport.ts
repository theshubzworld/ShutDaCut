import type { MediaAsset } from '../../shared/types';
import { useEditorStore } from '../store/editorStore';

export interface BatchImportProgress {
  done: number;
  total: number;
  failed: number;
  lightweight: boolean;
}

export interface BatchImportResult {
  imported: MediaAsset[];
  failed: number;
  skippedDuplicates: number;
  cancelled: boolean;
  lightweight: boolean;
}

/**
 * Safely imports small or massive (400+ files / 45 GB+) media batches with:
 * - Path deduplication against existing Media Pool assets
 * - Bounded concurrency (3 workers max) so FFmpeg/IPC/Chromium never OOM
 * - Automatic lightweight mode for >12 files (1 fast thumbnail, lazy timeline proxies)
 * - Streaming store commits every 4 files so clips appear live with progress & cancel support
 */
export async function importMediaPathsBatched(
  rawPaths: string[],
  options?: {
    concurrency?: number;
    signal?: AbortSignal;
    onProgress?: (p: BatchImportProgress) => void;
    onBatchImported?: (assets: MediaAsset[]) => void;
  }
): Promise<BatchImportResult> {
  if (!window.shutdacut || rawPaths.length === 0) {
    return { imported: [], failed: 0, skippedDuplicates: 0, cancelled: false, lightweight: false };
  }

  const existingPaths = new Set(
    useEditorStore
      .getState()
      .assets.map((a) => a.filePath.toLowerCase())
  );
  const seenInBatch = new Set<string>();
  const uniquePaths: string[] = [];
  let skippedDuplicates = 0;

  for (const p of rawPaths) {
    if (!p) continue;
    const key = p.toLowerCase();
    if (existingPaths.has(key) || seenInBatch.has(key)) {
      skippedDuplicates += 1;
      continue;
    }
    seenInBatch.add(key);
    uniquePaths.push(p);
  }

  const total = uniquePaths.length;
  const lightweight = total > 12;
  if (total === 0) {
    return { imported: [], failed: 0, skippedDuplicates, cancelled: false, lightweight };
  }

  const startProjectId = useEditorStore.getState().projectId;
  const concurrency = Math.max(1, Math.min(options?.concurrency ?? 3, total));
  const imported: MediaAsset[] = [];
  let pendingCommit: MediaAsset[] = [];
  let cursor = 0;
  let done = 0;
  let failed = 0;
  let cancelled = false;

  const isStaleOrAborted = () =>
    Boolean(options?.signal?.aborted) || useEditorStore.getState().projectId !== startProjectId;

  const flushPending = () => {
    if (pendingCommit.length === 0) return;
    if (isStaleOrAborted()) {
      pendingCommit = [];
      cancelled = true;
      return;
    }
    const batch = pendingCommit;
    pendingCommit = [];
    useEditorStore.getState().addAssets(batch);
    options?.onBatchImported?.(batch);
  };

  options?.onProgress?.({ done: 0, total, failed: 0, lightweight });

  const worker = async () => {
    while (cursor < total) {
      if (isStaleOrAborted()) {
        cancelled = true;
        return;
      }
      const idx = cursor++;
      const filePath = uniquePaths[idx];
      try {
        const autoProxy4k = useEditorStore.getState().autoProxy4k;
        const asset = await window.shutdacut!.probeMediaFile(filePath, { lightweight, autoProxy4k });
        if (isStaleOrAborted()) {
          cancelled = true;
          return;
        }
        imported.push(asset);
        pendingCommit.push(asset);
        if (pendingCommit.length >= 4) {
          flushPending();
        }
      } catch {
        failed += 1;
      } finally {
        done += 1;
        if (!isStaleOrAborted()) {
          options?.onProgress?.({ done, total, failed, lightweight });
        }
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  flushPending();

  return { imported, failed, skippedDuplicates, cancelled, lightweight };
}
