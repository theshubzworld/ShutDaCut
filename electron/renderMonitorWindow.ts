import { BrowserWindow } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ExportProgressEvent, GpuTelemetry } from '../shared/types';

interface RenderLogEntry {
  at: string;
  stage: string;
  percent: number;
  message: string;
  detail?: string;
}

const MAX_LOGS = 250;
let monitorWin: BrowserWindow | null = null;
let monitorReady = false;
let pollTimer: NodeJS.Timeout | null = null;
let pollInFlight = false;
let isPinnedOnTop = false;

let latestProgress: ExportProgressEvent | null = null;
let latestGpu: GpuTelemetry | null = null;
let lastLogSignature = '';
let lastLogAtMs = 0;
const logEntries: RenderLogEntry[] = [];

function formatTimeNow(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function execFileText(cmd: string, args: string[], timeoutMs = 1800): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
      if (err || !stdout) resolve(null);
      else resolve(stdout.toString());
    });
  });
}

export async function queryGpuTelemetry(): Promise<GpuTelemetry | null> {
  try {
    const [qOut, dmonOut] = await Promise.all([
      execFileText('nvidia-smi', [
        '--query-gpu=name,utilization.gpu,utilization.memory,memory.used,memory.total,temperature.gpu,power.draw',
        '--format=csv,noheader,nounits',
      ]),
      execFileText('nvidia-smi', ['dmon', '-c', '1', '-s', 'u']),
    ]);
    if (!qOut) return null;
    const firstLine = qOut
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    if (!firstLine) return null;
    const cols = firstLine.split(',').map((s) => s.trim());
    if (cols.length < 6) return null;

    let encUtil = 0;
    let decUtil = 0;
    if (dmonOut) {
      const dataLine = dmonOut
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith('#'));
      if (dataLine) {
        const parts = dataLine.split(/\s+/);
        // idx sm mem enc dec jpg ofa
        if (parts.length >= 5) {
          const e = Number(parts[3]);
          const d = Number(parts[4]);
          if (Number.isFinite(e)) encUtil = e;
          if (Number.isFinite(d)) decUtil = d;
        }
      }
    }

    const num = (v: string | undefined) => {
      const n = Number(v);
      return Number.isFinite(n) ? n : 0;
    };

    const telemetry: GpuTelemetry = {
      gpuName: cols[0] || 'NVIDIA GPU',
      gpuUtilPct: Math.round(num(cols[1])),
      memUtilPct: Math.round(num(cols[2])),
      encUtilPct: Math.round(encUtil),
      decUtilPct: Math.round(decUtil),
      vramUsedMb: Math.round(num(cols[3])),
      vramTotalMb: Math.round(num(cols[4])),
      tempC: Math.round(num(cols[5]) * 10) / 10,
      powerW: cols[6] ? Math.round(num(cols[6]) * 10) / 10 : undefined,
      timestamp: Date.now(),
    };
    latestGpu = telemetry;
    return telemetry;
  } catch {
    return null;
  }
}

function pushStateToWindow(): void {
  if (!monitorWin || monitorWin.isDestroyed() || !monitorReady) return;
  const payload = {
    progress: latestProgress,
    gpu: latestGpu,
    logs: logEntries,
    pinned: isPinnedOnTop,
  };
  const js = `window.__sdcRenderMonitorUpdate && window.__sdcRenderMonitorUpdate(${JSON.stringify(payload)});`;
  monitorWin.webContents.executeJavaScript(js).catch(() => {});
}

export function recordRenderMonitorProgress(ev: ExportProgressEvent): void {
  latestProgress = ev;

  const now = Date.now();
  const isTerminal = ev.stage === 'done' || ev.stage === 'error' || ev.stage === 'cancelled';
  const sig = `${ev.stage}|${ev.message}|${Math.floor((ev.percent || 0) / 5)}`;
  if (isTerminal || sig !== lastLogSignature || now - lastLogAtMs >= 3000) {
    lastLogSignature = sig;
    lastLogAtMs = now;
    const detailParts: string[] = [];
    if (ev.engineLabel) detailParts.push(ev.engineLabel);
    if (ev.speed) detailParts.push(ev.speed);
    if (ev.fps && ev.fps > 0) detailParts.push(`${ev.fps} fps`);
    if (ev.writtenBytes && ev.writtenBytes > 0) {
      detailParts.push(`${(ev.writtenBytes / (1024 * 1024)).toFixed(1)} MB`);
    }
    if (ev.outputBytes && ev.outputBytes > 0) {
      detailParts.push(`Final ${(ev.outputBytes / (1024 * 1024)).toFixed(1)} MB`);
    }
    if (ev.error) detailParts.push(ev.error);

    logEntries.push({
      at: formatTimeNow(),
      stage: ev.stage,
      percent: Math.round(ev.percent || 0),
      message: ev.message || ev.stage,
      detail: detailParts.length > 0 ? detailParts.join(' · ') : undefined,
    });
    if (logEntries.length > MAX_LOGS) {
      logEntries.splice(0, logEntries.length - MAX_LOGS);
    }
  }

  pushStateToWindow();
}

function startPolling(): void {
  if (pollTimer) return;
  const tick = async () => {
    if (pollInFlight || !monitorWin || monitorWin.isDestroyed()) return;
    pollInFlight = true;
    try {
      await queryGpuTelemetry();
      pushStateToWindow();
    } finally {
      pollInFlight = false;
    }
  };
  void tick();
  pollTimer = setInterval(() => {
    void tick();
  }, 1500);
}

function stopPolling(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

export function setRenderMonitorAlwaysOnTop(pinned: boolean): boolean {
  isPinnedOnTop = Boolean(pinned);
  if (monitorWin && !monitorWin.isDestroyed()) {
    monitorWin.setAlwaysOnTop(isPinnedOnTop, 'floating');
    pushStateToWindow();
  }
  return isPinnedOnTop;
}

export function closeRenderMonitorWindow(): void {
  stopPolling();
  if (monitorWin && !monitorWin.isDestroyed()) {
    monitorWin.close();
  }
  monitorWin = null;
  monitorReady = false;
}

function buildMonitorHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>ShutDaCut · Live Render Telemetry</title>
<style>
  :root {
    --bg: #0B0D12;
    --card: #12161F;
    --card2: #171C27;
    --border: rgba(255,255,255,0.08);
    --text: #F1F3F5;
    --muted: #8E95A3;
    --accent: #F28C28;
    --ok: #34D399;
    --err: #F87171;
    --cyan: #38BDF8;
    --purple: #A78BFA;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: var(--bg);
    color: var(--text);
    font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, sans-serif;
    font-size: 12px;
    height: 100vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    user-select: text;
  }
  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 16px;
    background: #0F131B;
    border-bottom: 1px solid var(--border);
  }
  .title-wrap { display: flex; align-items: center; gap: 8px; }
  .dot {
    width: 8px; height: 8px; border-radius: 99px;
    background: var(--accent);
    box-shadow: 0 0 8px rgba(242,140,40,0.65);
  }
  .dot.done { background: var(--ok); box-shadow: 0 0 8px rgba(52,211,153,0.65); }
  .dot.err { background: var(--err); box-shadow: 0 0 8px rgba(248,113,113,0.65); }
  .title { font-weight: 700; font-size: 13px; letter-spacing: -0.01em; }
  .badge {
    font-family: Consolas, 'JetBrains Mono', monospace;
    font-size: 10px;
    padding: 2px 7px;
    border-radius: 5px;
    background: rgba(242,140,40,0.14);
    color: var(--accent);
    border: 1px solid rgba(242,140,40,0.3);
  }
  .actions { display: flex; gap: 6px; }
  button {
    background: var(--card2);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 4px 9px;
    font-size: 11px;
    cursor: pointer;
  }
  button:hover { border-color: rgba(255,255,255,0.22); }
  button.active {
    background: rgba(242,140,40,0.18);
    border-color: var(--accent);
    color: var(--accent);
  }
  .body {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 14px 16px;
    overflow: hidden;
  }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 12px 14px;
  }
  .card-title {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 10px;
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
    font-weight: 700;
  }
  .progress-row { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 6px; }
  .stage-msg { font-size: 12px; font-weight: 600; color: var(--text); max-width: 82%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pct { font-family: Consolas, monospace; font-size: 16px; font-weight: 700; color: var(--accent); }
  .bar-track {
    width: 100%; height: 7px; border-radius: 99px;
    background: rgba(255,255,255,0.07);
    overflow: hidden;
    margin-bottom: 10px;
  }
  .bar-fill {
    height: 100%; width: 0%;
    background: linear-gradient(90deg, #F28C28, #FBBF24);
    border-radius: 99px;
    transition: width 0.25s ease;
  }
  .bar-fill.done { background: linear-gradient(90deg, #10B981, #34D399); }
  .bar-fill.err { background: #EF4444; }
  .stats-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 8px;
  }
  .stat {
    background: var(--card2);
    border: 1px solid var(--border);
    border-radius: 7px;
    padding: 7px 9px;
  }
  .stat-k { font-size: 9px; text-transform: uppercase; color: var(--muted); letter-spacing: 0.06em; }
  .stat-v { font-family: Consolas, monospace; font-size: 13px; font-weight: 700; margin-top: 2px; color: var(--text); }
  .meters { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px 14px; }
  .meter-head { display: flex; justify-content: space-between; font-size: 11px; margin-bottom: 4px; }
  .meter-lbl { color: var(--muted); }
  .meter-val { font-family: Consolas, monospace; font-weight: 700; }
  .mtrack { width: 100%; height: 6px; border-radius: 99px; background: rgba(255,255,255,0.07); overflow: hidden; }
  .mfill { height: 100%; border-radius: 99px; transition: width 0.3s ease; }
  .vram-wrap { margin-top: 10px; }
  .logs-card { flex: 1; display: flex; flex-direction: column; min-height: 0; }
  .logs-list {
    flex: 1;
    overflow-y: auto;
    font-family: Consolas, 'JetBrains Mono', monospace;
    font-size: 11px;
    line-height: 1.5;
    background: #080A0F;
    border: 1px solid var(--border);
    border-radius: 7px;
    padding: 8px 10px;
  }
  .log-line { display: flex; gap: 8px; padding: 2px 0; border-bottom: 1px solid rgba(255,255,255,0.03); }
  .log-t { color: #64748B; shrink: 0; }
  .log-m { color: #E2E8F0; flex: 1; word-break: break-word; }
  .log-d { color: #94A3B8; font-size: 10px; }
  .log-line.done .log-m { color: var(--ok); font-weight: 700; }
  .log-line.error .log-m { color: var(--err); font-weight: 700; }
  .empty { color: var(--muted); font-style: italic; padding: 12px 4px; text-align: center; }
</style>
</head>
<body>
  <div class="header">
    <div class="title-wrap">
      <div id="statusDot" class="dot"></div>
      <div class="title">Live Render Telemetry</div>
      <span id="engineBadge" class="badge">Idle</span>
    </div>
    <div class="actions">
      <button id="pinBtn" title="Keep this telemetry window above other windows">Pin on Top</button>
      <button id="copyBtn" title="Copy timestamped render logs to clipboard">Copy Logs</button>
    </div>
  </div>

  <div class="body">
    <div class="card">
      <div class="card-title">
        <span>Export Pipeline</span>
        <span id="elapsedEta">Elapsed 00:00 · ETA —</span>
      </div>
      <div class="progress-row">
        <div id="stageMsg" class="stage-msg">Waiting for export to start…</div>
        <div id="pctText" class="pct">0%</div>
      </div>
      <div class="bar-track"><div id="progBar" class="bar-fill"></div></div>
      <div class="stats-grid">
        <div class="stat"><div class="stat-k">Speed</div><div id="statSpeed" class="stat-v">—</div></div>
        <div class="stat"><div class="stat-k">Render FPS</div><div id="statFps" class="stat-v">—</div></div>
        <div class="stat"><div class="stat-k">Written</div><div id="statWritten" class="stat-v">0.0 MB</div></div>
        <div class="stat"><div class="stat-k">Timeline</div><div id="statTime" class="stat-v">0s / 0s</div></div>
      </div>
    </div>

    <div class="card">
      <div class="card-title">
        <span id="gpuName">GPU Hardware Telemetry</span>
        <span id="gpuThermal">— °C · — W</span>
      </div>
      <div class="meters">
        <div>
          <div class="meter-head"><span class="meter-lbl">GPU 3D Compute</span><span id="m3dVal" class="meter-val">0%</span></div>
          <div class="mtrack"><div id="m3dBar" class="mfill" style="background:#38BDF8;width:0%"></div></div>
        </div>
        <div>
          <div class="meter-head"><span class="meter-lbl">NVENC Encode</span><span id="mEncVal" class="meter-val">0%</span></div>
          <div class="mtrack"><div id="mEncBar" class="mfill" style="background:#F28C28;width:0%"></div></div>
        </div>
        <div>
          <div class="meter-head"><span class="meter-lbl">NVDEC Decode</span><span id="mDecVal" class="meter-val">0%</span></div>
          <div class="mtrack"><div id="mDecBar" class="mfill" style="background:#A78BFA;width:0%"></div></div>
        </div>
        <div>
          <div class="meter-head"><span class="meter-lbl">VRAM Controller</span><span id="mMemVal" class="meter-val">0%</span></div>
          <div class="mtrack"><div id="mMemBar" class="mfill" style="background:#34D399;width:0%"></div></div>
        </div>
      </div>
      <div class="vram-wrap">
        <div class="meter-head"><span class="meter-lbl">Dedicated GPU VRAM</span><span id="vramVal" class="meter-val">— / — MB</span></div>
        <div class="mtrack"><div id="vramBar" class="mfill" style="background:linear-gradient(90deg,#34D399,#38BDF8);width:0%"></div></div>
      </div>
    </div>

    <div class="card logs-card">
      <div class="card-title">
        <span>Live Render Log Stream</span>
        <span id="logCount">0 events</span>
      </div>
      <div id="logsList" class="logs-list"><div class="empty">Start an export in Export Studio to stream live render logs here.</div></div>
    </div>
  </div>

<script>
  let latestLogs = [];
  let isPinned = false;

  function fmtTime(sec) {
    if (sec == null || !isFinite(sec) || sec < 0) return '—';
    const s = Math.round(sec);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0');
  }

  document.getElementById('pinBtn').addEventListener('click', async () => {
    if (window.shutdacut && window.shutdacut.setRenderMonitorAlwaysOnTop) {
      isPinned = await window.shutdacut.setRenderMonitorAlwaysOnTop(!isPinned);
      document.getElementById('pinBtn').classList.toggle('active', isPinned);
    }
  });

  document.getElementById('copyBtn').addEventListener('click', async () => {
    const txt = latestLogs.map(l => '[' + l.at + '] [' + l.percent + '%] ' + l.message + (l.detail ? ' (' + l.detail + ')' : '')).join('\\n');
    try {
      await navigator.clipboard.writeText(txt || 'No render logs recorded yet.');
      const btn = document.getElementById('copyBtn');
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = 'Copy Logs'; }, 1400);
    } catch {}
  });

  window.__sdcRenderMonitorUpdate = function(data) {
    if (typeof data.pinned === 'boolean') {
      isPinned = data.pinned;
      document.getElementById('pinBtn').classList.toggle('active', isPinned);
    }

    const p = data.progress;
    const dot = document.getElementById('statusDot');
    const bar = document.getElementById('progBar');
    if (p) {
      dot.className = 'dot' + (p.stage === 'done' ? ' done' : (p.stage === 'error' || p.stage === 'cancelled' ? ' err' : ''));
      bar.className = 'bar-fill' + (p.stage === 'done' ? ' done' : (p.stage === 'error' || p.stage === 'cancelled' ? ' err' : ''));
      const pct = Math.max(0, Math.min(100, Math.round(p.percent || 0)));
      bar.style.width = pct + '%';
      document.getElementById('pctText').textContent = pct + '%';
      document.getElementById('stageMsg').textContent = p.message || p.stage;
      document.getElementById('engineBadge').textContent = p.engineLabel || (p.stage === 'done' ? 'Complete' : p.stage);
      document.getElementById('statSpeed').textContent = p.speed || '—';
      document.getElementById('statFps').textContent = p.fps ? (p.fps.toFixed(1) + ' fps') : '—';
      const bytes = p.outputBytes || p.writtenBytes || 0;
      document.getElementById('statWritten').textContent = (bytes / (1024 * 1024)).toFixed(1) + ' MB';
      document.getElementById('statTime').textContent =
        (p.renderedSec != null ? p.renderedSec.toFixed(1) + 's' : '0s') +
        ' / ' + (p.totalSec != null ? p.totalSec.toFixed(1) + 's' : '0s');
      document.getElementById('elapsedEta').textContent =
        'Elapsed ' + fmtTime(p.elapsedSec) + ' · ETA ' + (p.stage === 'done' ? '00:00' : fmtTime(p.etaSec));
    }

    const g = data.gpu;
    if (g) {
      document.getElementById('gpuName').textContent = g.gpuName;
      document.getElementById('gpuThermal').textContent =
        g.tempC.toFixed(0) + ' °C' + (g.powerW != null ? (' · ' + g.powerW.toFixed(1) + ' W') : '');
      document.getElementById('m3dVal').textContent = g.gpuUtilPct + '%';
      document.getElementById('m3dBar').style.width = Math.min(100, g.gpuUtilPct) + '%';
      document.getElementById('mEncVal').textContent = g.encUtilPct + '%';
      document.getElementById('mEncBar').style.width = Math.min(100, g.encUtilPct) + '%';
      document.getElementById('mDecVal').textContent = g.decUtilPct + '%';
      document.getElementById('mDecBar').style.width = Math.min(100, g.decUtilPct) + '%';
      document.getElementById('mMemVal').textContent = g.memUtilPct + '%';
      document.getElementById('mMemBar').style.width = Math.min(100, g.memUtilPct) + '%';
      const freeMb = Math.max(0, g.vramTotalMb - g.vramUsedMb);
      const vPct = g.vramTotalMb > 0 ? Math.min(100, (g.vramUsedMb / g.vramTotalMb) * 100) : 0;
      document.getElementById('vramVal').textContent =
        (g.vramUsedMb / 1024).toFixed(2) + ' / ' + (g.vramTotalMb / 1024).toFixed(2) + ' GB (' + (freeMb / 1024).toFixed(2) + ' GB free)';
      document.getElementById('vramBar').style.width = vPct.toFixed(1) + '%';
    }

    if (Array.isArray(data.logs)) {
      latestLogs = data.logs;
      document.getElementById('logCount').textContent = latestLogs.length + ' events';
      const el = document.getElementById('logsList');
      if (latestLogs.length === 0) {
        el.innerHTML = '<div class="empty">Start an export in Export Studio to stream live render logs here.</div>';
      } else {
        const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
        el.innerHTML = latestLogs.map(l => {
          const esc = s => String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
          return '<div class="log-line ' + esc(l.stage) + '">' +
            '<span class="log-t">[' + esc(l.at) + ']</span>' +
            '<span class="log-m">' + esc(l.message) +
            (l.detail ? ' <span class="log-d">(' + esc(l.detail) + ')</span>' : '') +
            '</span></div>';
        }).join('');
        if (atBottom) el.scrollTop = el.scrollHeight;
      }
    }
  };
</script>
</body>
</html>`;
}

export function openRenderMonitorWindow(iconPath?: string): void {
  if (monitorWin && !monitorWin.isDestroyed()) {
    if (monitorWin.isMinimized()) monitorWin.restore();
    monitorWin.focus();
    pushStateToWindow();
    return;
  }

  const preloadPath = path.join(__dirname, 'preload.cjs');
  monitorReady = false;
  monitorWin = new BrowserWindow({
    width: 600,
    height: 680,
    minWidth: 480,
    minHeight: 500,
    title: 'ShutDaCut · Live Render Telemetry',
    backgroundColor: '#0B0D12',
    autoHideMenuBar: true,
    alwaysOnTop: isPinnedOnTop,
    icon: iconPath && fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: fs.existsSync(preloadPath) ? preloadPath : undefined,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  monitorWin.setMenuBarVisibility(false);
  monitorWin.webContents.once('did-finish-load', () => {
    monitorReady = true;
    pushStateToWindow();
    startPolling();
  });
  monitorWin.on('closed', () => {
    stopPolling();
    monitorWin = null;
    monitorReady = false;
  });

  const html = buildMonitorHtml();
  void monitorWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}
