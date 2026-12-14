import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  PlugsConnected,
  TerminalWindow,
  X,
} from '@phosphor-icons/react';
import { applyBatch, currentPreview, discardPreview, subscribePreview } from '../engine/batchEdits';
import type { McpBridgeStatus } from '../../shared/types';
import { useEditorStore } from '../store/editorStore';

export const McpModal: React.FC = () => {
  const preview = React.useSyncExternalStore(subscribePreview, currentPreview);
  const plan = preview?.result.summary;
  const isExporting = useEditorStore(s => s.isExporting);
  const { mcpModalOpen, setMcpModalOpen, pushToast } = useEditorStore();
  const [status, setStatus] = useState<McpBridgeStatus | null>(null);
  const [configMode, setConfigMode] = useState<'node' | 'bundled'>('node');
  const [copied, setCopied] = useState(false);
  const [toggling, setToggling] = useState(false);

  const refreshStatus = useCallback(async () => {
    if (!window.shutdacut?.getMcpStatus) return;
    try {
      const st = await window.shutdacut.getMcpStatus();
      setStatus(st);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!mcpModalOpen) return;
    void refreshStatus();
    const timer = window.setInterval(() => {
      void refreshStatus();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [mcpModalOpen, refreshStatus]);

  if (!mcpModalOpen) return null;

  const scriptPath = status?.mcpScriptPath || 'dist-electron/shutdacut-mcp.cjs';
  const electronPath = status?.electronCommand || 'ShutDaCut.exe';

  const configObject =
    configMode === 'node'
      ? {
          mcpServers: {
            shutdacut: {
              command: 'node',
              args: [scriptPath],
            },
          },
        }
      : {
          mcpServers: {
            shutdacut: {
              command: electronPath,
              args: [scriptPath],
              env: {
                ELECTRON_RUN_AS_NODE: '1',
              },
            },
          },
        };

  const configJson = JSON.stringify(configObject, null, 2);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(configJson);
      setCopied(true);
      pushToast('Copied ShutDaCut MCP JSON config!', 'success');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      pushToast('Could not copy to clipboard', 'error');
    }
  };

  const handleToggleEnabled = async () => {
    if (!window.shutdacut?.setMcpEnabled || !status || toggling) return;
    setToggling(true);
    try {
      const next = await window.shutdacut.setMcpEnabled(!status.enabled);
      setStatus(next);
      pushToast(next.running ? 'MCP Bridge enabled' : 'MCP Bridge paused', 'info');
    } finally {
      setToggling(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[3px] flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setMcpModalOpen(false);
      }}
    >
      <div className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl bg-carbon-850 border border-[var(--hairline-strong)] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 bg-carbon-900/90 border-b border-[var(--hairline)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-400 grid place-items-center shrink-0">
              <PlugsConnected className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="font-display text-sm font-bold text-ink">ShutDaCut MCP Server</h2>
                <span
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold border ${
                    status?.running
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                      : 'bg-carbon-800 border-[var(--hairline)] text-ink-muted'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      status?.running ? 'bg-emerald-400 animate-pulse' : 'bg-ink-muted'
                    }`}
                  />
                  {status?.running ? `Live · 127.0.0.1:${status.port}` : 'Paused'}
                </span>
              </div>
              <p className="text-[11px] text-ink-2 truncate">
                Let Antigravity, Claude Desktop, or Cursor drive your live timeline with 50 tools, Vision frame inspect &amp; NVENC export.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setMcpModalOpen(false)}
            className="w-7 h-7 rounded-lg bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline)] text-ink-2 hover:text-ink grid place-items-center shrink-0 transition-colors"
            title="Close (Esc)"
          >
            <X weight="bold" className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto sidebar-scroll p-5 space-y-4">
          {preview && plan ? (
            <section className="p-4 rounded-xl bg-carbon-900 border border-signal-500/40 text-xs space-y-3">
              <h3 className="font-semibold text-ink">Review edits · {plan.changes.length} changed · {plan.skipped.length} skipped</h3>
              <p className="text-[#9AA0AC]">Timeline {(plan.beforeDurationMs/1000).toFixed(3)}s → {(plan.expectedDurationMs/1000).toFixed(3)}s · {plan.collisionMode} · No files written</p>
              <div className="max-h-48 overflow-y-auto sidebar-scroll space-y-2 break-words">
                {plan.warnings.map((w,i) => <p key={i} className="text-amber-400">{w}</p>)}
                {plan.skipped.map((clip,i) => <p key={i} className="text-amber-400">{clip.name} · Skipped · {clip.reason}</p>)}
                {plan.changes.map(clip => <div key={clip.clipId}>
                  <p className="font-medium text-ink">{clip.name} {clip.indirect && '· Shifted'} <span className="text-[#9AA0AC]">#{clip.clipId.slice(-6)}</span></p>
                  {clip.fields.map(f => <div key={f.field} className="text-[#9AA0AC]">
                    {f.field.replace('transform.', '').replace(/([A-Z])/g, ' $1').toLowerCase()} · {String(f.before)} → {String(f.after)}
                  </div>)}
                </div>)}
              </div>
              <div className="flex gap-2 items-center justify-end">
                <button className="px-3 py-2 rounded-lg hover:bg-carbon-750 text-ink" onClick={() => discardPreview(preview.id)}>Discard</button>
                <button disabled={isExporting || !plan.changes.length}
                  className="px-3 py-2 rounded-lg bg-signal-500 text-black font-semibold disabled:opacity-40"
                  onClick={() => {
                    try {
                      const result = applyBatch({previewId:preview.id});
                      pushToast(`Updated ${result.applied} clips. Undo once to revert.`, 'success');
                    } catch (err) { pushToast(String(err), 'error'); }
                  }}>Apply edits</button>
              </div>
            </section>
          ) : <p className="text-xs text-[#9AA0AC]">Ask your agent to run <code className="text-signal-400">preview_timeline_edits</code> and wait. Review and apply the proposed edits here.</p>}
          {/* Local Bridge Toggle */}
          <div className="p-3.5 rounded-xl bg-carbon-900/80 border border-[var(--hairline)] flex items-center justify-between gap-3">
            <div className="space-y-0.5 min-w-0">
              <div className="text-xs font-semibold text-ink">Localhost Live Studio Bridge</div>
              <p className="text-[11px] text-ink-2 leading-snug">
                Bound strictly to <code className="font-mono text-ink">127.0.0.1</code> with an ephemeral Bearer token stored only in your Windows user profile. Every AI edit supports full <code className="font-mono text-ink">Ctrl+Z</code> Undo.
              </p>
            </div>
            <button
              type="button"
              disabled={toggling || !status}
              onClick={() => void handleToggleEnabled()}
              className={`pro-switch ${status?.enabled ? 'is-on' : ''}`}
              aria-pressed={Boolean(status?.enabled)}
              title="Enable or pause local MCP bridge"
            >
              <span className="pro-switch-thumb" />
            </button>
          </div>

          {/* 1-Click Client Config */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <TerminalWindow className="w-3.5 h-3.5 text-signal-500" />
                <span className="text-[10.5px] font-mono uppercase tracking-wider text-ink-muted font-semibold">
                  MCP Client Configuration (Antigravity / Claude Desktop / Cursor)
                </span>
              </div>
              <div className="flex items-center bg-carbon-900 border border-[var(--hairline)] rounded-lg p-0.5 text-[10.5px]">
                <button
                  type="button"
                  onClick={() => setConfigMode('node')}
                  className={`px-2 py-0.5 rounded-md font-medium transition-colors ${
                    configMode === 'node' ? 'bg-signal-500/20 text-signal-500 font-semibold' : 'text-ink-2 hover:text-ink'
                  }`}
                >
                  Node.js
                </button>
                <button
                  type="button"
                  onClick={() => setConfigMode('bundled')}
                  className={`px-2 py-0.5 rounded-md font-medium transition-colors ${
                    configMode === 'bundled'
                      ? 'bg-signal-500/20 text-signal-500 font-semibold'
                      : 'text-ink-2 hover:text-ink'
                  }`}
                >
                  Zero-Node (Built-in)
                </button>
              </div>
            </div>

            <div className="relative rounded-xl bg-carbon-950 border border-[var(--hairline)] overflow-hidden">
              <pre className="p-3.5 text-[11px] font-mono text-ink overflow-x-auto leading-relaxed select-text">
                {configJson}
              </pre>
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="absolute top-2.5 right-2.5 h-7 px-2.5 rounded-lg bg-carbon-800 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[11px] font-medium text-ink flex items-center gap-1.5 transition-colors"
              >
                {copied ? (
                  <>
                    <Check weight="bold" className="w-3.5 h-3.5 text-emerald-400" />
                    <span className="text-emerald-400">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy JSON</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* 22 Capabilities Summary */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[11px]">
            <div className="p-3 rounded-xl bg-carbon-900/70 border border-[var(--hairline)] space-y-1">
              <div className="font-display font-bold text-ink">Timeline &amp; AI Tools</div>
              <p className="text-ink-2 leading-snug">
                <span className="font-mono text-[10px]">import_media</span>,{' '}
                <span className="font-mono text-[10px]">edit_clip</span>,{' '}
                <span className="font-mono text-[10px]">split_clip</span>,{' '}
                <span className="font-mono text-[10px]">remove_silence</span>,{' '}
                <span className="font-mono text-[10px]">detect_beats</span>,{' '}
                <span className="font-mono text-[10px]">transcribe_and_caption</span>,{' '}
                <span className="font-mono text-[10px]">smart_reframe</span>
              </p>
            </div>
            <div className="p-3 rounded-xl bg-carbon-900/70 border border-[var(--hairline)] space-y-1">
              <div className="font-display font-bold text-ink">Vision Feedback &amp; NVENC Render</div>
              <p className="text-ink-2 leading-snug">
                <span className="font-mono text-[10px]">capture_monitor_frame</span> lets your AI inspect live PNG frames before calling{' '}
                <span className="font-mono text-[10px]">add_title</span> (100 templates),{' '}
                <span className="font-mono text-[10px]">apply_color_and_fx</span> &amp;{' '}
                <span className="font-mono text-[10px]">export_video</span>.
              </p>
            </div>
          </div>

          {/* Live Recent Activity */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[10.5px] font-mono uppercase tracking-wider text-ink-muted font-semibold">
              <span>Live MCP Activity</span>
              <span>{status?.requestCount ?? 0} calls this session</span>
            </div>
            {!status || status.recentActivity.length === 0 ? (
              <div className="p-3 rounded-xl bg-carbon-900/60 border border-dashed border-[var(--hairline)] text-[11px] text-ink-muted text-center">
                No AI agent calls yet — paste the JSON config above into your MCP client and ask it to inspect or edit your timeline!
              </div>
            ) : (
              <div className="rounded-xl bg-carbon-900/80 border border-[var(--hairline)] divide-y divide-[var(--hairline)] max-h-36 overflow-y-auto sidebar-scroll">
                {status.recentActivity.map((item) => (
                  <div key={item.id} className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          item.ok ? 'bg-emerald-400' : 'bg-rose-400'
                        }`}
                      />
                      <span className="font-mono font-semibold text-ink shrink-0">{item.method}</span>
                      {item.summary && <span className="text-ink-2 truncate">{item.summary}</span>}
                    </div>
                    <span className="text-[10px] font-mono text-ink-muted shrink-0">{item.elapsedMs}ms</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-carbon-900/90 border-t border-[var(--hairline)] flex items-center justify-between gap-3 shrink-0">
          <span className="text-[10.5px] font-mono text-ink-muted truncate" title={status?.bridgeFilePath}>
            Bridge discovery: {status?.bridgeFilePath || '%APPDATA%\\ShutDaCut\\mcp-bridge.json'}
          </span>
          <button
            type="button"
            onClick={() => setMcpModalOpen(false)}
            className="h-8 px-4 studio-cta font-display text-xs font-bold shrink-0 hover:opacity-90 transition-opacity"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
