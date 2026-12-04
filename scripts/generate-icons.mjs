/**
 * Rasterizes public/icons/shutdacut-mark.svg (ShutDaCut's Playhead Slice freeform icon)
 * into crisp transparent multi-resolution PNGs + multi-layer Windows shutdacut.ico
 * using Electron's Chromium vector renderer.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electronBin = require('electron');

const rootDir = process.cwd();
const outDir = path.resolve(rootDir, 'public', 'icons');
const svgPath = path.join(outDir, 'shutdacut-mark.svg');
const runnerPath = path.join(rootDir, 'scripts', '.render-icons-electron.cjs');

const runnerCode = `
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const outDir = ${JSON.stringify(outDir)};
const svgPath = ${JSON.stringify(svgPath)};
const svgText = fs.readFileSync(svgPath, 'utf-8');

function buildICO(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  const dir = Buffer.alloc(16 * entries.length);
  let offset = 6 + dir.length;
  for (let i = 0; i < entries.length; i++) {
    const { size, png } = entries[i];
    const base = i * 16;
    dir[base] = size >= 256 ? 0 : size;
    dir[base + 1] = size >= 256 ? 0 : size;
    dir.writeUInt16LE(1, base + 4);
    dir.writeUInt16LE(32, base + 6);
    dir.writeUInt32LE(png.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += png.length;
  }
  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 300,
    height: 300,
    show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><html><body></body></html>'));

  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const svgDataUrl = 'data:image/svg+xml;base64,' + Buffer.from(svgText, 'utf-8').toString('base64');

  const pngBySize = await win.webContents.executeJavaScript(\`
    (async () => {
      const img = new Image();
      img.src = \${JSON.stringify(svgDataUrl)};
      await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; });
      const out = {};
      for (const size of \${JSON.stringify(sizes)}) {
        const c = document.createElement('canvas');
        c.width = size;
        c.height = size;
        const ctx = c.getContext('2d');
        ctx.clearRect(0, 0, size, size);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, size, size);
        out[size] = c.toDataURL('image/png').split(',')[1];
      }
      return out;
    })()
  \`);

  const icoEntries = [];
  for (const size of sizes) {
    const png = Buffer.from(pngBySize[size], 'base64');
    if ([16, 32, 48, 64, 128, 256].includes(size)) {
      fs.writeFileSync(path.join(outDir, \`shutdacut-\${size}.png\`), png);
    }
    icoEntries.push({ size, png });
  }
  fs.writeFileSync(path.join(outDir, 'shutdacut.ico'), buildICO(icoEntries));
  console.log('Generated ShutDaCut Playhead Slice PNGs (16..256) + multi-size shutdacut.ico (' + icoEntries.length + ' layers)');
  app.quit();
});
`;

fs.writeFileSync(runnerPath, runnerCode, 'utf-8');
try {
  execFileSync(electronBin, [runnerPath], { stdio: 'inherit' });
} finally {
  if (fs.existsSync(runnerPath)) fs.unlinkSync(runnerPath);
}
