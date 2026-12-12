// Run with node --test scripts/export-ai.test.mjs. The GPU and ffprobe are stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const bundle = await build({
  stdin: {
    contents: `export * from './electron/exportAi'; export * from './shared/exportAi';
      export { setMode } from './electron/upscaler';`,
    resolveDir: process.cwd(),
  },
  write: false, bundle: true, platform: 'node', format: 'esm',
  plugins: [{
    name: 'simulated-ngx',
    setup(ctx) {
      ctx.onResolve({ filter: /upscaler$|mediaProbe$/ }, ({ path }) => ({ path: path.split('/').pop(), namespace: 'fake' }));
      ctx.onLoad({ filter: /upscaler$/, namespace: 'fake' }, () => ({ contents: `
        import fs from 'node:fs';
        let mode;
        export function setMode(value) { mode = value; }
        export async function runAiUpscale(req, progress) {
          fs.writeFileSync(req.outputPath, mode);
          if (mode === 'throw') throw new Error('0xBAD00002');
          if (mode === 'cancel') return {ok: false, error: 'Upscale cancelled'};
          if (mode === 'partial') return {ok: false, error: 'GPU failure'};
          return {ok: true, tag: 'DLSS'};
        }` }));
      ctx.onLoad({ filter: /mediaProbe$/, namespace: 'fake' }, () => ({
        contents: 'export const resolveFfprobePath = () => process.execPath'
      }));
      ctx.onResolve({ filter: /^node:child_process$/ }, () => ({ path: 'probe', namespace: 'fake' }));
      ctx.onLoad({ filter: /probe/, namespace: 'fake' }, () => ({ contents: `
        import fs from 'node:fs';
        export function execFile(exe, args, options, cb) {
          const mode = fs.readFileSync(args.at(-1), 'utf8');
          const streams = [{codec_type:'video', width:1920, height:1080,
            duration:mode === 'short' ? '1' : '2', avg_frame_rate:mode === 'rate' ? '30/1' : '60/1'}];
          if (mode !== 'silent') streams.push({codec_type:'audio'});
          cb(null, {stdout: JSON.stringify({streams})});
        }` }));
    }
  }]
});
const { planExportAi, finishAiExport, setMode } = await import('data:text/javascript;base64,' +
  Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

test('plans the actual post-pass and flags redundant interpolation', () => {
  assert.equal(planExportAi('none', 1920, 1080, 30), null);
  assert.ok(planExportAi('dlssg_60', 1920, 1080, 60).problem);
  assert.equal(planExportAi('vsr_4x', 960, 540, 30).width, 3840);
  assert.equal(planExportAi('dlssg_120', 1920, 1080, 30).fps, 120);
});

for (const mode of ['success', 'partial', 'throw', 'short', 'silent', 'rate', 'cancel', 'locked']) {
  test('publishing the AI render: ' + mode, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdc-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const master = path.join(dir, 'original.mp4');
    const dest = path.join(dir, 'final.mp4');
    fs.writeFileSync(master, 'original');
    if (mode === 'locked') fs.mkdirSync(dest);
    else fs.writeFileSync(dest, 'previous');
    setMode(mode);
    const plan = planExportAi('dlssg_60', 1920, 1080, 30);
    const result = await finishAiExport(plan, master, dest, 2, true, () => false, () => {});
    if (mode === 'locked') {
      assert.equal(result.ok, false);
      assert.ok(result.error.includes(master));
      assert.equal(fs.readFileSync(master, 'utf8'), 'original');
    } else if (mode === 'cancel') {
      assert.equal(result.error, 'Export cancelled');
      assert.equal(fs.readFileSync(dest, 'utf8'), 'previous');
    } else {
      assert.equal(result.ok, true);
      assert.equal(Boolean(result.warning), mode !== 'success');
      assert.equal(fs.readFileSync(dest, 'utf8'), mode === 'success' ? 'success' : 'original');
    }
  });
}
