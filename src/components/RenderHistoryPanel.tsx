import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Copy, FolderOpen } from 'lucide-react';
import type { RenderJob } from '../../shared/types';

type Props = { projectId: string; projectPath: string | null; onClose: () => void };

export function RenderHistoryPanel({projectId, projectPath, onClose}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<RenderJob[]>();
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState('');
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let stopped = false;
    let timer: number;
    setRows(undefined);
    async function refresh() {
      try {
        const jobs = await window.shutdacut!.getRenderHistory(projectId, projectPath);
        if (stopped) return;
        setRows(jobs);
        setError(false);
        if (jobs.some(j => !j.finishedAt)) timer = window.setTimeout(refresh, 1500);
      } catch { if (!stopped) setError(true); }
    }
    void refresh();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [projectId, projectPath]);

  return <dialog ref={dialog} aria-label="Render history" onCancel={onClose}
    className="m-auto w-[min(800px,92vw)] rounded-xl bg-carbon-850 text-ink border border-[var(--hairline-strong)] shadow-2xl backdrop:bg-black/75">
    <div className="flex flex-col max-h-[80vh] text-xs">
      <header className="flex items-center gap-3 p-4 border-b border-[var(--hairline)]">
        <button onClick={onClose} className="p-2 rounded-lg hover:bg-carbon-750" aria-label="Back to Export Studio">
          <ArrowLeft className="w-4 h-4" />
        </button>
        <div><h2 className="font-semibold text-sm">Render history</h2>
          <p className="text-[#9AA0AC]">This project · Last 100 renders across all projects are kept locally</p>
        </div>
      </header>
      <div className="overflow-y-auto sidebar-scroll p-4 space-y-2">
        {error ? <p role="alert">Could not load render history. Reopen this panel to retry.</p>
          : !rows ? <p>Loading renders…</p> : !rows.length && <p className="p-5 text-center text-[#9AA0AC]">No renders recorded for this project yet.</p>}
        {rows?.map(job => {
          const last = job.steps[job.steps.length - 1];
          const file = job.outputPath || job.requestedPath;
          const color = last.stage === 'error' ? 'text-red-400' : job.warning || last.stage === 'cancelled' ? 'text-amber-400' : 'text-signal-400';
          return <details key={job.id} className="rounded-lg bg-carbon-900 border border-[var(--hairline)]">
            <summary className="cursor-pointer p-3">
              <span className={'capitalize font-semibold ' + color}>{last.stage} {last.percent}%</span>
              <span className="text-[#9AA0AC] ml-3">{new Date(job.startedAt).toLocaleString()} · {job.source === 'mcp' ? 'MCP' : job.source} · {job.width}×{job.height} · {job.fps} fps</span>
              <div className="mt-1 truncate font-medium" title={file}>{file.split(/[\\/]/).pop()}</div>
              {(job.warning || last.stage === 'error') && <div className={'break-words mt-1 ' + color}>{last.message}</div>}
            </summary>
            <div className="p-3 border-t border-[var(--hairline)] space-y-2">
              <p className="break-all">{job.outputPath ? 'Saved to' : 'Requested path'} {file}</p>
              <div className="flex items-center flex-wrap justify-between gap-2">
                <button className="flex items-center gap-2 font-mono text-[#9AA0AC] hover:text-ink" title="Copy job ID"
                  onClick={async () => { try { await navigator.clipboard.writeText(job.id); setCopied(job.id); } catch { setCopied(''); } }}>
                  <Copy className="w-3 h-3" />{job.id} {copied === job.id && 'Copied'}
                </button>
                {job.outputPath && (job.available ?
                  <button className="flex items-center gap-2 text-signal-400" onClick={() => window.shutdacut?.revealInFolder(job.outputPath!)}>
                    <FolderOpen className="w-4 h-4" /> Show in folder
                  </button> : <span className="text-amber-400">Output file unavailable</span>)}
              </div>
              <ol className="max-h-52 overflow-y-auto sidebar-scroll space-y-1 text-[#9AA0AC]">
                {job.steps.slice().reverse().map((step, i) => <li className="flex gap-3" key={i}>
                  <time className="shrink-0 tabular-nums">{new Date(step.at).toLocaleTimeString()}</time>
                  <span className="w-8 shrink-0 text-right tabular-nums">{step.percent}%</span>
                  <span className="break-all">{step.message}</span>
                </li>)}
              </ol>
            </div>
          </details>;
        })}
      </div>
    </div>
  </dialog>;
}
