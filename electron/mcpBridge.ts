import { app, BrowserWindow, ipcMain } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { McpBridgeActivity, McpBridgeStatus, McpRpcResponse } from '../shared/types';
import { getWorkspaceInfo, listWorkspaceProjects } from './workspace';
import { detectCapabilities } from './mediaProbe';

const DEFAULT_MCP_PORT = 47821;
const MAX_BODY_BYTES = 16 * 1024 * 1024; // 16 MB

interface PendingRpc {
  resolve: (res: McpRpcResponse) => void;
  timer: NodeJS.Timeout;
  startedAt: number;
  method: string;
}

let server: http.Server | null = null;
let startingBridge: Promise<void> | null = null;
let activePort = DEFAULT_MCP_PORT;
let activeToken = '';
let mcpEnabled = true;
let requestCount = 0;
const recentActivity: McpBridgeActivity[] = [];
const pendingMap = new Map<string, PendingRpc>();
let getWindowFn: () => BrowserWindow | null = () => null;
let ipcRegistered = false;

function getConfigDir(): string {
  const dir = app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getPrefsPath(): string {
  return path.join(getConfigDir(), 'mcp-prefs.json');
}

export function getBridgeInfoPath(): string {
  return path.join(getConfigDir(), 'mcp-bridge.json');
}

function resolveMcpScriptPath(): string {
  // Packaged app: unpacked inside app.asar.unpacked/dist-electron/shutdacut-mcp.cjs
  const unpacked = path.join(
    process.resourcesPath || '',
    'app.asar.unpacked',
    'dist-electron',
    'shutdacut-mcp.cjs'
  );
  if (fs.existsSync(unpacked)) return unpacked;
  // Dev / local build: sibling to dist-electron/main.cjs
  return path.join(__dirname, 'shutdacut-mcp.cjs');
}

function loadMcpEnabledPref(): boolean {
  try {
    const raw = fs.readFileSync(getPrefsPath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (typeof parsed?.enabled === 'boolean') return parsed.enabled;
  } catch {
    // default enabled
  }
  return true;
}

function saveMcpEnabledPref(enabled: boolean): void {
  try {
    fs.writeFileSync(getPrefsPath(), JSON.stringify({ enabled }, null, 2), 'utf8');
  } catch {
    // ignore
  }
}

function writeBridgeFile(port: number, token: string): void {
  const bridgePath = getBridgeInfoPath();
  const temporaryPath = `${bridgePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const payload = {
    host: '127.0.0.1',
    port,
    token,
    pid: process.pid,
    version: app.getVersion(),
    startedAt: Date.now(),
  };
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(payload, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(temporaryPath, bridgePath);
  } catch (error) {
    try {
      fs.rmSync(temporaryPath, { force: true });
    } catch {
      // Preserve the publication error.
    }
    throw error;
  }
}

function ownsBridgeFile(bridgePath: string, token: string): boolean {
  if (!token) return false;
  try {
    const info = JSON.parse(fs.readFileSync(bridgePath, 'utf8'));
    return info?.pid === process.pid && info?.token === token;
  } catch {
    return false;
  }
}

function removeBridgeFile(token: string): void {
  try {
    const bridgePath = getBridgeInfoPath();
    if (ownsBridgeFile(bridgePath, token)) fs.unlinkSync(bridgePath);
  } catch {
    // The descriptor may already have been removed.
  }
}

function recordActivity(method: string, ok: boolean, elapsedMs: number, summary?: string): void {
  requestCount += 1;
  recentActivity.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    method,
    ok,
    elapsedMs,
    at: Date.now(),
    summary,
  });
  if (recentActivity.length > 20) recentActivity.length = 20;
}

function isAuthorized(req: http.IncomingMessage): boolean {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return false;
  const supplied = auth.slice(7).trim();
  if (!supplied || !activeToken) return false;
  const a = Buffer.from(supplied, 'utf8');
  const b = Buffer.from(activeToken, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(raw),
    'Cache-Control': 'no-store',
  });
  res.end(raw);
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Request payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text ? (JSON.parse(text) as Record<string, unknown>) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function dispatchToRenderer(method: string, params: Record<string, unknown>): Promise<McpRpcResponse> {
  const win = getWindowFn();
  if (!win || win.isDestroyed()) {
    return Promise.resolve({
      reqId: '',
      ok: false,
      error: 'ShutDaCut window is not ready yet. Please open the app window and retry.',
    });
  }

  const reqId = `mcp-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const isLongOp =
    method === 'export_video' ||
    method === 'transcribe_and_caption' ||
    method === 'remove_silence' ||
    method === 'load_sample_kit' ||
    method === 'inspect_media_frames';
  const timeoutMs = isLongOp ? 600_000 : 45_000;

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingMap.delete(reqId);
      resolve({
        reqId,
        ok: false,
        error: method === 'export_video' ? 'Export timed out. Check get_render_history before starting another render.' : `Timed out waiting for ShutDaCut studio to finish "${method}" (${Math.round(timeoutMs / 1000)}s).`,
      });
    }, timeoutMs);

    pendingMap.set(reqId, { resolve, timer, startedAt: Date.now(), method });
    win.webContents.send('sdc:mcp-request', { reqId, method, params });
  });
}

async function handleRpc(method: string, params: Record<string, unknown>): Promise<McpRpcResponse> {
  const startedAt = Date.now();

  // Fast main-process direct methods (work even while renderer is on Hub)
  if (method === 'list_projects') {
    const projects = listWorkspaceProjects().map((p) => ({
      name: p.name,
      filePath: p.filePath,
      updatedAt: p.updatedAt,
      aspectRatio: p.aspectRatio,
      fps: p.fps,
      durationMs: p.durationMs,
      clipCount: p.clipCount,
    }));
    recordActivity(method, true, Date.now() - startedAt, `${projects.length} projects`);
    return { reqId: '', ok: true, data: { projects, workspace: getWorkspaceInfo().projectsDir } };
  }

  if (method === 'get_workspace_info') {
    const ws = getWorkspaceInfo();
    recordActivity(method, true, Date.now() - startedAt, ws.rootDir);
    return { reqId: '', ok: true, data: ws };
  }

  if (method === 'get_capabilities') {
    const caps = await detectCapabilities();
    recordActivity(method, true, Date.now() - startedAt, caps.encoderLabel);
    return { reqId: '', ok: true, data: caps };
  }

  // Forward all timeline / monitor / editor / export actions into the live renderer
  const res = await dispatchToRenderer(method, params);
  recordActivity(method, res.ok, Date.now() - startedAt, res.summary || res.error);
  return res;
}

function listenOnPort(srv: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      srv.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      srv.removeListener('error', onError);
      const addr = srv.address();
      resolve(typeof addr === 'object' && addr ? addr.port : port);
    };
    srv.once('error', onError);
    srv.once('listening', onListening);
    srv.listen(port, '127.0.0.1');
  });
}

export function startMcpBridge(): Promise<void> {
  if (server) return Promise.resolve();
  if (startingBridge) return startingBridge;

  const token = crypto.randomBytes(32).toString('hex');
  activeToken = token;
  const startup = openMcpBridge(token).finally(() => {
    if (startingBridge === startup) startingBridge = null;
  });
  startingBridge = startup;
  return startup;
}

async function openMcpBridge(token: string): Promise<void> {
  const srv = http.createServer(async (req, res) => {
    try {
      if (token !== activeToken || !isAuthorized(req)) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized MCP bridge token' });
        return;
      }

      const urlPath = (req.url || '/').split('?')[0];
      if (req.method === 'GET' && urlPath === '/health') {
        const win = getWindowFn();
        sendJson(res, 200, {
          ok: true,
          version: app.getVersion(),
          pid: process.pid,
          hasWindow: Boolean(win && !win.isDestroyed()),
          workspace: getWorkspaceInfo().rootDir,
        });
        return;
      }

      if (req.method === 'POST' && urlPath === '/rpc') {
        const body = await readJsonBody(req);
        const method = typeof body.method === 'string' ? body.method : '';
        const params =
          body.params && typeof body.params === 'object' && !Array.isArray(body.params)
            ? (body.params as Record<string, unknown>)
            : {};
        if (!method) {
          sendJson(res, 400, { ok: false, error: 'Missing RPC method name' });
          return;
        }
        const rpcRes = await handleRpc(method, params);
        sendJson(res, rpcRes.ok ? 200 : 400, rpcRes);
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: String(err) });
    }
  });

  try {
    let port: number;
    try {
      port = await listenOnPort(srv, DEFAULT_MCP_PORT);
    } catch (error) {
      if (token !== activeToken) return;
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
      port = await listenOnPort(srv, 0);
    }
    if (token !== activeToken) {
      srv.close();
      return;
    }

    writeBridgeFile(port, token);
    activePort = port;
    server = srv;
  } catch (error) {
    if (srv.listening) srv.close();
    if (token !== activeToken) return;
    activeToken = '';
    throw error;
  }
}

export function stopMcpBridge(): void {
  const token = activeToken;
  activeToken = '';
  startingBridge = null;
  for (const [id, pending] of pendingMap.entries()) {
    clearTimeout(pending.timer);
    pending.resolve({ reqId: id, ok: false, error: 'ShutDaCut MCP bridge stopped' });
  }
  pendingMap.clear();
  if (server) {
    try {
      server.close();
    } catch {
      // ignore
    }
    server = null;
  }
  removeBridgeFile(token);
}

export function getMcpBridgeStatus(): McpBridgeStatus {
  const scriptPath = resolveMcpScriptPath();
  const bridgeFilePath = getBridgeInfoPath();
  return {
    enabled: mcpEnabled,
    running: Boolean(server && ownsBridgeFile(bridgeFilePath, activeToken)),
    port: activePort,
    host: '127.0.0.1',
    bridgeFilePath,
    mcpScriptPath: scriptPath,
    nodeCommand: 'node',
    electronCommand: process.execPath,
    requestCount,
    recentActivity: [...recentActivity],
  };
}

export async function initMcpBridge(windowGetter: () => BrowserWindow | null): Promise<void> {
  getWindowFn = windowGetter;
  mcpEnabled = loadMcpEnabledPref();

  if (!ipcRegistered) {
    ipcRegistered = true;
    ipcMain.on('sdc:mcp-response', (_ev, res: McpRpcResponse) => {
      if (!res?.reqId) return;
      const pending = pendingMap.get(res.reqId);
      if (!pending) return;
      clearTimeout(pending.timer);
      pendingMap.delete(res.reqId);
      pending.resolve(res);
    });

    ipcMain.handle('sdc:mcp-status', () => getMcpBridgeStatus());
    ipcMain.handle('sdc:mcp-set-enabled', async (_ev, enabled: boolean) => {
      mcpEnabled = Boolean(enabled);
      saveMcpEnabledPref(mcpEnabled);
      if (mcpEnabled) {
        await startMcpBridge();
      } else {
        stopMcpBridge();
      }
      return getMcpBridgeStatus();
    });
  }

  if (mcpEnabled) {
    await startMcpBridge();
  }
}
