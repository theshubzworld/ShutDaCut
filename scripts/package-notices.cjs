// Run after electron-builder has assembled the Windows resources.
const fs = require('node:fs');
const path = require('node:path');

const bundledDev = new Set(['electron', 'react', 'react-dom', 'scheduler']);
const noticeFile = /^(licen[sc]e|copying|notice)([.-]|$)/i;

function dependencyNotices(root) {
  const inventory = ['ShutDaCut third-party notices', 'See THIRD_PARTY.md for scope and separate runtime credits.'];
  const { packages } = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  for (const [key, entry] of Object.entries(packages)) {
    if (!key || (entry.dev && !bundledDev.has(key.slice('node_modules/'.length)))) continue;
    const dir = path.join(root, key);
    if (entry.optional && !fs.existsSync(dir)) continue;
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    if (pkg.version !== entry.version) throw new Error('Lockfile mismatch for ' + key);
    const names = fs.readdirSync(dir, { withFileTypes: true })
      .filter(file => file.isFile() && noticeFile.test(file.name))
      .map(file => file.name).sort();
    // The older proxy packages embed the MIT notice in the README.
    if (!names.length && ['agent-base', 'https-proxy-agent'].includes(pkg.name)) {
      const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
      if (readme.includes('Permission is hereby granted')) names.push('README.md');
    }
    if (!names.length) throw new Error('Missing license text for ' + key);
    inventory.push('='.repeat(72), pkg.name + ' ' + pkg.version);
    for (const name of names) inventory.push(name, fs.readFileSync(path.join(dir, name), 'utf8'));
  }
  return inventory.join('\n\n') + '\n';
}

module.exports = async function packageNotices({ appOutDir, electronPlatformName }) {
  if (electronPlatformName !== 'win32') return;
  const root = path.resolve(__dirname, '..');
  const dest = path.join(appOutDir, 'resources', 'legal');
  fs.mkdirSync(path.join(dest, 'LICENSES'), { recursive: true });
  for (const file of ['LICENSE', 'NOTICE', 'LICENSES/Apache-2.0.txt', 'THIRD_PARTY.md', 'TRADEMARKS.md']) {
    fs.copyFileSync(path.join(root, file), path.join(dest, file));
  }
  const ffmpeg = path.join(root, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe');
  fs.copyFileSync(ffmpeg + '.LICENSE', path.join(dest, 'FFmpeg-GPL-3.0.txt'));
  fs.copyFileSync(ffmpeg + '.README', path.join(dest, 'FFmpeg-build.txt'));
  fs.writeFileSync(path.join(dest, 'THIRD_PARTY_NOTICES.txt'), dependencyNotices(root));
};
