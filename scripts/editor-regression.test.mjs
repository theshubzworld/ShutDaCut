import { EventEmitter } from 'node:events';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdc-regression-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
process.env.APPDATA = dir;
process.env.GROQ_API_KEY = 'fixture-only';
globalThis.window = {};
const require = createRequire(import.meta.url);
const bundle = await build({
  stdin: {
    contents: `export * from './src/store/editorStore';
      export * from './shared/speedCurves';
      export * from './shared/titles';
      export * from './src/engine/titleRenderer';
      export * from './src/engine/exportPresets';
      export * from './src/engine/playbackMeter';
      export * from './electron/dialogue';
      export * from './src/engine/mcpHandler';
      export * from './electron/workspace';
      export * from './electron/projectFiles';
      export * from './electron/projectCatalog';
      export * from './electron/exportSafety';
      export * from './electron/renderHistory';
      export * from './electron/renderIpc';
      export * from './electron/exporter';
      export * from './electron/renderTiming';
      export * from './shared/exportAi';
      export * from './electron/mediaProbe';
      export * from './electron/groqWhisper';`,
    resolveDir: process.cwd(),
  },
  write: false, platform: 'node', format: 'cjs', bundle: true,
  external: ['electron', 'ffmpeg-static', 'ffprobe-static'],
  plugins: [{ name: 'fixture', setup(b) {
    b.onLoad({ filter: /mcpHandler\.ts$/ }, input => ({
      loader: 'ts',
      contents: fs.readFileSync(input.path, 'utf8')
        .replace('async function executeMcpMethod', 'export async function executeMcpMethod'),
    }));
    // Keep all speech inference offline and avoid requiring a model in CI.
    b.onLoad({ filter: /groqWhisper\.ts$/ }, input => ({
      loader: 'ts',
      contents: fs.readFileSync(input.path, 'utf8').replace(
        'await transcribeLocalWhisperFallback(mp3Path, req, t0)',
        '{ok:true, words:[], fullText:"local fixture"}'),
    }));
  } }],
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', '__dirname', bundle.outputFiles[0].text)(
  mod, mod.exports, name => name === 'electron' ? { app: { getPath: () => dir } } : require(name), dir);
const api = mod.exports;
const store = api.useEditorStore;
const get = store.getState;
const src = path.join(dir, 'fixture.mp4');
const opts = { width: 320, height: 180, fps: 30, encoder: 'x264', codec: 'h264', quality: 'fast',
  outputPath: path.join(dir, 'out.mp4') };
function begin() {
  get().startNewProject('Example', '16:9', 30);
  store.setState({ pushToast() {} });
  get().addAssets([{ id: 'media', kind: 'video', name: 'Example', durationMs: 8000,
    width: 320, height: 180, fps: 30, codec: 'h264', filePath: src, hasAudio: true }]);
  get().addAssetToTimeline('media', 'track-v1', 0);
  return get().clips[0].id;
}
function speak(id, word) {
  get().setTranscriptWordsFromGroq(id, [{word, startMs: 100, endMs: 600}]);
}
test('Undo and Redo restore media records with their clips', () => {
  begin();
  get().removeAsset('media');
  get().undo();
  assert.equal(get().clips[0].assetId, get().assets[0].id);
  get().redo();
  assert.equal(get().assets.length, 0);
});
test('an import undoes independently and background proxies survive undo', () => {
  const id = begin();
  get().splitClipAtTime(id,3000);
  get().addAssets([{...get().assets[0],id:'new',filePath:path.join(dir,'second.mp4')}]);
  get().updateAssetPreviewUrl('media','proxy.mp4');
  get().undo();
  assert.equal(get().assets.length,1);
  assert.equal(get().clips.length,2);
  assert.equal(get().assets[0].previewUrl,'proxy.mp4');
  get().redo();
  assert.equal(get().assets.length,2);
});
test('Undo restores the canvas and valid selection', () => {
  const id = begin();
  get().smartReframeProject('9:16');
  get().undo();
  assert.equal(get().aspectRatio, '16:9');
  get().splitClipAtTime(id, 3000);
  get().undo();
  assert.ok(get().selectedClipIds.every(x => x === id));
});
test('portrait reframe survives a save and reopen', () => {
  begin();
  store.setState({assets:[{...get().assets[0], width:1080, height:1920}]});
  get().smartReframeProject('4:5');
  get().loadProjectJson(JSON.stringify(get().getProjectPayload()));
  assert.deepEqual([get().nativeWidth, get().nativeHeight], [1080, 1350]);
});
test('independent captions retain titles and manual corrections', () => {
  const id = begin();
  get().addTitleClip(api.TITLE_TEMPLATES[0].id, 0);
  get().addAssetToTimeline('media', 'track-v1', 8000);
  const second = get().clips.find(c => c.timelineStartMs === 8000).id;
  speak(id, 'One');
  speak(second, 'Two');
  const first = get().clips.find(c => c.captionSourceId === id);
  get().updateClipTextStyle(first.id, {text:'Corrected'});
  speak(id, 'Replacement');
  assert.ok(get().clips.some(c => c.textStyle?.titleTemplate));
  assert.match(get().buildSrtContent(), /Corrected/);
  assert.match(get().buildSrtContent(), /Two/);
  assert.doesNotMatch(get().buildSrtContent(), /Replacement/);
});
test('opening projects restores their own words and resets legacy transcripts', () => {
  speak(begin(), 'One');
  const saved = get().getProjectPayload();
  speak(begin(), 'Other');
  get().loadProjectJson(JSON.stringify(saved));
  assert.deepEqual(get().transcriptWords.map(w => w.word), ['One']);
  get().loadProjectJson(JSON.stringify({...saved, transcriptWords:undefined}));
  assert.equal(get().transcriptWords.length, 0);
});
test('SRT excludes motion titles, disabled captions and hidden tracks', () => {
  const id = begin();
  get().addTitleClip(api.TITLE_TEMPLATES[0].id, 0);
  assert.equal(get().buildSrtContent(), '');
  speak(id, 'Hidden');
  const cue = get().clips.find(c => c.captionSourceId);
  get().toggleTrackFlag(cue.trackId, 'hidden');
  assert.equal(get().buildSrtContent(), '');
  get().toggleTrackFlag(cue.trackId, 'hidden');
  get().updateClip(cue.id, {disabled:true});
  assert.equal(get().buildSrtContent(), '');
});
test('all speed presets preserve source mapping when split or trimmed', () => {
  for (const {id: speedCurve} of api.SPEED_CURVE_PRESETS) {
    const id = begin();
    get().updateClip(id, {speedCurve});
    const before = get().clips[0];
    get().splitClipAtTime(id, 4000);
    for (const c of get().clips) {
      for (const t of [0, 500, 2333, 4000]) {
        assert.ok(Math.abs(c.sourceStartMs + api.sourceOffsetMs(c,t) -
          api.sourceOffsetMs(before, c.timelineStartMs + t)) < 0.01);
      }
    }
    get().undo();
    get().trimClipLeft(id, 1000);
    get().trimClipRight(id, 2000);
    const trimmed = get().clips[0];
    assert.ok(Math.abs(trimmed.sourceStartMs + api.sourceOffsetMs(trimmed, 1500) - api.sourceOffsetMs(before, 2500)) < 0.01);
  }
});
test('MCP rejects missing and locked edits without changing ripple mode', async () => {
  const clipId = begin();
  get().setRippleMode(true);
  get().toggleTrackFlag('track-v1', 'locked');
  await assert.rejects(api.executeMcpMethod('split_clip', {clipId,timeMs:2000}), /locked/);
  await assert.rejects(api.executeMcpMethod('edit_clip', {clipId,volume:0}), /locked/);
  await assert.rejects(api.executeMcpMethod('batch_edit_timeline', {operations:[{clipId, volume:0}]}), /locked/);
  await assert.rejects(api.executeMcpMethod('delete_clips', {clipIds:['missing']}), /not found/);
  get().toggleTrackFlag('track-v1', 'locked');
  await api.executeMcpMethod('delete_clips', {clipIds:[clipId],ripple:false});
  assert.equal(get().clips.length,0);
  assert.equal(get().rippleMode,true);
});
test('the hub indexes all projects and recovery keeps three snapshots per project', () => {
  begin();
  const {projectsDir} = api.getWorkspaceInfo();
  const p = get().getProjectPayload();
  for(let i=0;i<45;i++) api.saveProjectAtomic(path.join(projectsDir, i+'.sdcproj'), JSON.stringify({...p,name:'Project '+i}));
  assert.equal(api.listWorkspaceProjects().length,45);
  for(const name of ['A','B']) for(let i=0;i<4;i++) api.writeProjectAutosave(JSON.stringify({...p,projectId:name,name,revision:i}));
  const copies = fs.readdirSync(path.join(projectsDir,'Recovery'));
  assert.equal(copies.length,6);
  assert.equal(api.listWorkspaceProjects().length,45);
  const latest = api.readProjectAutosave();
  fs.writeFileSync(latest.filePath, '{');
  assert.ok(api.readProjectAutosave()?.json);
  const target = path.join(projectsDir, '0.sdcproj');
  const before = fs.readFileSync(target,'utf8');
  assert.throws(() => api.saveProjectAtomic(target, '{'));
  assert.equal(fs.readFileSync(target,'utf8'), before);
});

const bin = api.resolveFfmpegPath();
execFileSync(bin, ['-v','error','-f','lavfi','-i','color=c=black:s=320x180:r=30:d=4,drawbox=color=white:t=fill:enable=between(t\\,2.5\\,2.7)','-f','lavfi','-i','sine=f=880:d=4:r=48000,volume=0:enable=not(between(t\\,2.5\\,2.7))','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',src]);
function project() {
  const id = begin();
  get().trimClipRight(id, 4000);
  const p = structuredClone(get().getProjectPayload());
  p.assets[0].durationMs = p.clips[0].sourceDurationMs = 4000;
  return p;
}
test('flexible titles draw multiline word accents and preserve older literal text', () => {
  const flexible=api.TITLE_TEMPLATES.filter(t=>api.supportsTitleWordAccent(t.engine));
  assert.ok(flexible.length>10);
  assert.equal(api.supportsTitleWordAccent('marker_highlighter'),false);
  for (const t of flexible) {
    const clip=api.makePreviewTitleClip(t.id,{text:'Start *one*\n*two* end',subtitle:'Below'});
    Object.assign(clip.textStyle,{letterSpacing:0,accentColor:'#fc1377',uppercase:false});
    const paint=[];
    const ctx=new Proxy({
      font:'20px Arial',fillStyle:'#fff',globalAlpha:1,
      measureText(text){return {width:text.length*parseInt(this.font.match(/(\d+)px/)[1])*0.6};},
      createLinearGradient(){return {addColorStop(){}};},
      fillText(text,x,y){paint.push({text,x,y,color:this.fillStyle});},
    },{get:(obj,k)=>obj[k]??(()=>{})});
    const draw=()=>api.drawTitleClip(ctx,1080,1920,clip,clip.durationMs/2);
    const rect=draw();
    assert.ok(rect.h>0 && rect.w>0);
    const first=paint.find(p=>p.text==='one'), second=paint.find(p=>p.text==='two');
    assert.equal(first?.color,'#fc1377',t.id);
    assert.equal(second?.color,'#fc1377',t.id);
    assert.ok(first.y<second.y && paint.some(p=>p.text.startsWith('B') && p.y>second.y),t.id);
    assert.ok(!paint.some(p=>p.text.includes('*')));
    paint.length=0;
    clip.textStyle.wrapHeadline=undefined;
    clip.textStyle.accentHeadline=undefined;
    clip.textStyle.text='Keep *literal*';
    draw();
    assert.ok(paint.some(p=>p.text==='Keep *literal*'),t.id);
  }
  console.log('Templates with word accents',flexible.length,'with wrapping',api.TITLE_TEMPLATES.filter(t=>api.supportsTitleWrapping(t.engine)).length);
});

test('saved export settings validate AI support, exclude project data and scope sample history', () => {
  const settings={...opts,preset:'source',encoder:'auto',rateControl:'vbr',targetBitrateMbps:20,
    maxBitrateMbps:25,gopFrames:60,audioSampleRate:48000,audioBitrateKbps:256,audioVoicePolish:true,
    audioDuckMusic:false,aiEnhance:'dlssg_60',titleOverlayPaths:{a:'private'},useInOutRange:true,job:{id:'private'}};
  const parsed=api.readPresets(JSON.stringify([{name:'Film',settings},{name:'bad',settings:{...settings,width:0}}]));
  assert.equal(parsed.length,1);
  const clean=parsed[0].settings;
  for(const k of ['outputPath','job','titleOverlayPaths','useInOutRange'])assert.ok(!(k in clean));
  assert.equal(api.readPresets('broken').length,0);
  assert.ok(!api.aiReady(clean.aiEnhance,{available:true,vsrAvailable:true}));
  assert.ok(api.aiReady(clean.aiEnhance,{available:true,dlssgAvailable:true}));
  const key=api.sampleKey(clean,'GPU',6000,'a');
  const original=globalThis.localStorage;
  const memory=new Map();
  globalThis.localStorage={getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v)};
  try {
    api.rememberPass(key);
    assert.ok(api.lastPassed(key)>0);
    assert.equal(api.lastPassed(api.sampleKey(clean,'other',6000,'a')),undefined);
    assert.equal(api.lastPassed(api.sampleKey({...clean,width:640},'GPU',6000,'a')),undefined);
    assert.equal(api.sampleKey({...clean,aiEnhance:'none'}),'');
  } finally {if(original===undefined)delete globalThis.localStorage;else globalThis.localStorage=original;}
});

test('diagnostics exclude preroll, pauses, inactive clips and decoder resets', () => {
  const meter=new api.PlaybackMeter();
  const media={id:'a',name:'original.mp4',mediaUrl:'full',previewUrl:'small'};
  const v={dataset:{src:'full'},videoWidth:1920,videoHeight:1080,currentTime:1,readyState:4};
  function tick(now,total,drop){
    meter.begin(now);meter.measureDraw(4);
    v.getVideoPlaybackQuality=()=>({totalVideoFrames:total,droppedVideoFrames:drop});
    meter.sample(v,media,1.05,now);
  }
  tick(0,100,10);v.seeking=true;tick(20,103,11);v.seeking=false;tick(40,104,11);
  assert.equal(meter.report().fps,50);
  meter.pause();
  tick(6000,500,21);
  tick(6020,1,0);
  meter.begin(6040);
  tick(6060,80,6);
  const r=meter.report();
  assert.equal(r.rows[0].dropped,1);assert.equal(r.rows[0].total,4);
  assert.equal(r.rows[0].waitMs,20);assert.equal(r.rows[0].driftMs,50);
  assert.equal(r.averageMs,4);
  v.dataset.src='small';tick(6080,90,8);
  assert.equal(meter.report().rows.length,2);
  assert.equal(meter.report().rows[0].proxy,true);
  assert.equal(meter.report().rows[0].dropped,0);
});

test('dialogue filters compensate each FFT delay and flush the last voice samples at both export rates',()=>{
  assert.deepEqual(api.dialogueFilters(false,0),[]);
  for (const sr of [44100,48000]) for (const [polish,strength] of [[true,0],[false,0.5],[true,0.5]]) {
    const filters=api.dialogueFilters(polish,strength,sr);
    const sample=sr-250;
    const bytes=execFileSync(bin,['-v','error','-f','lavfi','-i','aevalsrc=0.7*not(n-'+sample+'):s='+sr+':d=1',
      '-af',filters.join(','),'-f','s16le','pipe:1']);
    assert.equal(bytes.length,2*sr);
    let peak=0;
    for(let i=1;i<sr;i++)if(Math.abs(bytes.readInt16LE(i*2))>Math.abs(bytes.readInt16LE(peak*2)))peak=i;
    assert.equal(peak,sample);
  }
});

test('dialogue comparison uses one bounded source range, with aligned dry and processed samples',async()=>{
  const audio=path.join(dir,'dialogue.wav');
  execFileSync(bin,['-v','error','-f','lavfi','-i','sine=f=40:d=8:r=48000','-c:a','pcm_s16le',audio]);
  const before=fs.readFileSync(audio);
  const raw=await api.dialogueSample({filePath:audio,startMs:500,durationMs:15000,denoise:0});
  assert.equal(raw.byteLength,6*48000*4);
  const view=Buffer.from(raw);
  let dry=0,wet=0,diff=0;
  for(let i=0;i<view.length;i+=4) {
    const a=view.readInt16LE(i),b=view.readInt16LE(i+2);
    dry+=Math.abs(a);wet+=Math.abs(b);diff+=Math.abs(a-b);
  }
  assert.ok(dry && wet && diff>dry*0.1);
  const short=await api.dialogueSample({filePath:src,startMs:2400,durationMs:450,denoise:0.5});
  assert.ok(short.byteLength<=0.45*48000*4 && short.byteLength>0);
  const frame=Buffer.from(short);
  const peak=[0,0];
  for(let i=0;i<frame.length;i+=4)for(const channel of [0,1]){
    if(!peak[channel] && Math.abs(frame.readInt16LE(i+2*channel))>200)peak[channel]=i/4;
  }
  assert.ok(peak[0]>3000 && Math.abs(peak[1]-peak[0])<240,JSON.stringify(peak));
  assert.deepEqual(before,fs.readFileSync(audio));
  await assert.rejects(api.dialogueSample({filePath:audio,startMs:-1,durationMs:100}),/Invalid/);
});
test('new projects with identical names use distinct roots and keep pre-save outputs isolated', async () => {
  const {projectsDir}=api.getWorkspaceInfo();
  const a = {projectId:'alpha-folder',name:'Same name',projectPath:null};
  const b = {...a,projectId:'beta-folder'};
  const preview = api.folders(a,true);
  assert.equal(fs.existsSync(preview.exports),false);
  const first=api.folders(a), second=api.folders(b);
  assert.equal(first.exports,preview.exports);
  assert.notEqual(first.exports,second.exports);
  for (const p of Object.values(first)) assert.ok(fs.statSync(p).isDirectory());
  assert.equal(path.dirname(path.dirname(api.folders({...a,name:'../',projectId:'unsafe'}).project)),projectsDir);
  const output=path.join(first.exports,'custom-name.mp4');
  fs.copyFileSync(src,output);
  api.trackFile(a,output,'exports');
  const json=JSON.stringify({...project(),projectId:a.projectId,name:a.name});
  const file=path.join(first.project,'saved.sdcproj');
  api.saveProjectAtomic(file,json);
  api.rememberProject(file,json,projectsDir);
  const saved={...a,projectPath:file};
  assert.deepEqual(api.folders({...saved,name:'Renamed'}),first);
  const copy=api.duplicateProjectFile(file);
  const as=path.join(second.project,'Saved as.sdcproj');
  api.saveProjectAtomic(as,json);
  api.rememberProject(as,json,projectsDir);
  assert.equal(api.outputsFor({...a,projectPath:as}).length,0);
  const cards=api.listWorkspaceProjects();
  assert.equal(cards.find(c=>c.filePath===file).latestExport,output);
  assert.deepEqual(cards.find(c=>c.filePath===file).exportPaths,[output]);
  assert.equal(cards.find(c=>c.filePath===copy.filePath).latestExport,undefined);
  assert.equal(api.outputsFor(b).length,0);
  const rows=await api.listProjectFiles(saved);
  assert.equal(rows.find(f=>f.group==='exports').filePath,output);
  assert.equal(rows.find(f=>f.group==='project').filePath,file);
  assert.equal(rows.find(f=>f.group==='sources').filePath,src);
  fs.unlinkSync(output);
  assert.equal((await api.listProjectFiles(saved)).find(f=>f.group==='exports').missing,true);
  assert.equal(api.listWorkspaceProjects().find(c=>c.filePath===file).latestExport,undefined);
});
test('linked videos retain original bytes and exact measured fractional fps, dimensions and thumbnail', async () => {
  const ref = {name:'FPS',projectId:'linked',projectPath:null};
  const file = path.join(dir,'older & linked #1.mp4');
  execFileSync(bin,['-v','error','-f','lavfi','-i','testsrc2=s=352x198:r=30000/1001:d=1','-c:v','libx264',file]);
  const original=fs.readFileSync(file);
  assert.equal(api.linkVideos(ref,[file,file,path.join(dir,'not-a-video.json')]),1);
  const info=await api.exportInfo(file);
  assert.equal(info.width,352);
  assert.equal(info.height,198);
  assert.ok(Math.abs(info.fps-30000/1001)<0.0001);
  assert.match(info.thumbnail,/^data:image\/jpeg;base64,/);
  const rows = await api.listProjectFiles(ref,[]);
  assert.equal(rows[0].size,original.length);
  assert.ok(rows[0].linked);
  api.unlinkVideo(ref,file);
  assert.equal(api.outputsFor(ref).length,0);
  assert.deepEqual(fs.readFileSync(file),original);
});
test('saved projects keep their own recovery files, generated media, subtitles and current sources', async () => {
  const {projectsDir}=api.getWorkspaceInfo();
  const ref={name:'Saved',projectId:'discrete',projectPath:path.join(projectsDir,'new.sdcproj')};
  const other={...ref,projectPath:path.join(projectsDir,'other.sdcproj')};
  const json=JSON.stringify({...project(),projectId:ref.projectId,name:ref.name});
  api.saveProjectAtomic(ref.projectPath,json);
  api.rememberProject(ref.projectPath,json,projectsDir);
  const folders=api.folders(ref);
  for(let i=0;i<4;i++)api.writeProjectAutosave(json,ref.projectPath);
  api.writeProjectAutosave(json,other.projectPath);
  const png=path.join(folders.generated,'frame.png'), srt=path.join(dir,'custom.srt');
  fs.writeFileSync(png,'snapshot');
  fs.writeFileSync(srt,'subtitles');
  api.trackFile(ref,png,'generated');
  api.trackFile(ref,srt,'subtitles');
  const rows = await api.listProjectFiles(ref,[png,'missing.mp4']);
  const backups=rows.filter(f=>f.group==='backups');
  assert.equal(backups.length,3);
  assert.ok(backups.every(b=>path.dirname(b.filePath)===folders.backups && b.updatedAt>0));
  assert.equal(api.readProjectAutosave(backups[0].filePath).json,json);
  const recovered=api.duplicateProjectFile(backups[0].filePath,true);
  assert.ok(recovered.name.includes('(Recovered)'));
  assert.notEqual(recovered.projectId,ref.projectId);
  assert.notEqual(recovered.filePath,ref.projectPath);
  assert.equal(fs.readFileSync(ref.projectPath,'utf8'),json);
  assert.equal(fs.readFileSync(backups[0].filePath,'utf8'),json);
  assert.deepEqual(JSON.parse(fs.readFileSync(recovered.filePath,'utf8')).clips,JSON.parse(json).clips);
  assert.equal(rows.filter(f=>f.group==='generated').length,1);
  assert.equal(rows.find(f=>f.group==='subtitles').filePath,srt);
  assert.equal(rows.filter(f=>f.group==='sources').length,1);
  assert.equal(rows.find(f=>f.group==='sources').missing,true);
  assert.equal(api.projectBackups(other,projectsDir).length,1);
});
test('import old render log only once and keep only successful renders attributed to their project', () => {
  const a={name:'Same',projectId:'same',projectPath:path.join(dir,'left.sdcproj')};
  const b={...a,projectPath:path.join(dir,'right.sdcproj')};
  const root=path.join(dir,'legacy');
  fs.mkdirSync(root);
  const row={...a,projectName:a.name,outputPath:src,finishedAt:100,steps:[{stage:'done'}]};
  fs.writeFileSync(path.join(root,'render-history.json'),JSON.stringify([row,{...row,...b,steps:[{stage:'error'}]}]));
  api.importRenderLog(root);
  assert.equal(api.outputsFor(a)[0].filePath,src);
  assert.equal(api.outputsFor(b).length,0);
  api.trackFile(b,src,'exports');
  api.importRenderLog(root);
  assert.equal(api.outputsFor(a).length,0);
  assert.equal(api.outputsFor(b)[0].filePath,src);
});
test('MCP preview leaves locked clips and undo alone, then applies the exact plan once', async () => {
  const first = begin();
  get().addAssetToTimeline('media', 'track-v2', 0);
  const second = get().clips.find(c => c.trackId === 'track-v2').id;
  get().toggleTrackFlag('track-v1','locked');
  const before = structuredClone(get().clips);
  const depth = get().undoStack.length;
  const operations = [{clipId:first, disabled:true},{clipId:second,startMs:500, volume:0, transform:{opacity:0.5}}];
  const {data} = await api.executeMcpMethod('preview_timeline_edits',{operations});
  assert.deepEqual(get().clips,before);
  assert.equal(get().undoStack.length,depth);
  assert.equal(data.skipped[0].clipId,first);
  assert.deepEqual(data.changes.map(c=>c.clipId),[second]);
  assert.equal(data.expectedDurationMs,8500);
  assert.deepEqual(data.outputPaths,[]);
  const previewId = data.previewId;
  await assert.rejects(api.executeMcpMethod('batch_edit_timeline',{previewId, operations}),/alone/);
  await api.executeMcpMethod('batch_edit_timeline',{previewId});
  assert.equal(get().undoStack.length,depth+1);
  assert.deepEqual(get().clips.find(c=>c.id===first),before.find(c=>c.id===first));
  assert.equal(get().clips.find(c=>c.id===second).volume,0);
  await assert.rejects(api.executeMcpMethod('batch_edit_timeline',{previewId}),/expired/);
  get().undo();
  assert.deepEqual(get().clips,before);
  get().redo();
  assert.equal(get().clips.find(c=>c.id===second).transform.opacity,0.5);
});
test('new previews replace old plans, changes invalidate plans and invalid batches are atomic', async () => {
  const clipId = begin();
  const args = {operations:[{clipId,volume:0}]};
  const preview = async () => (await api.executeMcpMethod('preview_timeline_edits',args)).data.previewId;
  const a = await preview(), b = await preview();
  await assert.rejects(api.executeMcpMethod('batch_edit_timeline',{previewId:a}),/expired/);
  get().trimClipRight(clipId,3000);
  await assert.rejects(api.executeMcpMethod('batch_edit_timeline',{previewId:b}),/expired/);
  const previous = get().clips, depth = get().undoStack.length;
  for (const trackId of ['track-a1','missing']) {
    await assert.rejects(api.executeMcpMethod('batch_edit_timeline',{operations:[...args.operations,{clipId,trackId}]}),/track/i);
  }
  await api.executeMcpMethod('batch_edit_timeline',{operations:[{clipId,durationMs:3000}]});
  assert.equal(get().clips,previous);
  assert.equal(get().undoStack.length,depth);
});
test('batch collisions distinguish stationary overlaps, cascading shifts and ripple across gaps', async () => {
  const clipId = begin();
  const c = get().clips[0];
  store.setState({clips:[0,1000,2000,5000].map((timelineStartMs,i) =>
    ({...c, id:i?'neighbor'+i:clipId,timelineStartMs,durationMs:1000}))});
  for (const [collisionMode, starts] of [['overwrite',[0,1000,2000,5000]],['shift',[0,1700,2700,5000]],['ripple',[0,1700,2700,5700]]]) {
    const {data} = await api.executeMcpMethod('preview_timeline_edits',{operations:[{clipId,durationMs:1700}],collisionMode});
    assert.equal(data.warnings.length,collisionMode==='overwrite'?1:0);
    assert.equal(data.changes.filter(c=>c.indirect).length,starts.filter((t,i)=>t!==get().clips[i].timelineStartMs).length);
    await api.executeMcpMethod('batch_edit_timeline',{previewId:data.previewId});
    assert.deepEqual(get().clips.map(c=>c.timelineStartMs),starts);
    get().undo();
    assert.deepEqual(get().clips.map(c=>c.timelineStartMs),[0,1000,2000,5000]);
  }
});
test('MCP dry run checks the chosen file and duration without starting a job or overwriting', async () => {
  project();
  const outputPath = path.join(dir,'dry-run.mp4');
  fs.writeFileSync(outputPath,'preserve');
  const saved = window.shutdacut;
  window.shutdacut = {getWorkspaceInfo:()=>({exportsDir:dir}),previewRender:api.previewRender};
  try {
    const {data} = await api.executeMcpMethod('export_video',{previewOnly:true,outputPath,preset:'youtube_4k'});
    assert.equal(data.error,undefined);
    assert.equal(data.exists,true);
    assert.equal(data.width,3840);
    assert.equal(data.durationMs,4000);
    assert.equal(fs.readFileSync(outputPath,'utf8'),'preserve');
    const collision = await api.executeMcpMethod('export_video',{previewOnly:true,outputPath:src});
    assert.match(collision.data.error,/imported/);
  } finally { window.shutdacut = saved; }
});
test('render journal persists actual outputs, reports missing files and isolates projects', async () => {
  const p = project();
  const root = path.join(dir,'journal');
  const history = new api.RenderHistory(root);
  const file = path.join(dir,'saved.sdc');
  const cfg = {...opts, job:{id:'first',source:'studio',projectPath:file}, aiEnhance:'vsr_2x'};
  const id = history.begin(p,cfg);
  assert.throws(()=>history.begin(p,opts), /already running/);
  history.record(id,{stage:'encoding',percent:37,message:'Render'});
  history.record(id,{stage:'encoding',percent:5,message:'Late'});
  const outputPath = path.join(dir,'actual.mp4');
  fs.writeFileSync(outputPath,'render');
  history.finish(id,cfg,{ok:true,outputPath,warning:'AI failed, kept original'});
  const reopened = new api.RenderHistory(root);
  assert.equal(reopened.list(p.projectId,'another.sdc').length,0);
  const [row] = reopened.list('different',file,id);
  assert.equal(row.width,opts.width);
  assert.equal(row.outputPath,outputPath);
  assert.ok(row.available && row.finishedAt && row.warning);
  assert.deepEqual(row.steps.map(s=>s.percent),[0,37,100]);
  fs.unlinkSync(outputPath);
  assert.equal(reopened.list(p.projectId,file)[0].available,false);
  const second = reopened.begin(p,{...cfg,job:{...cfg.job,id:'second'}});
  reopened.finish(second,cfg,{ok:true,outputPath});
  assert.equal(reopened.list(p.projectId,file,second)[0].width,opts.width*2);
});
test('failed, cancelled and interrupted jobs release the renderer and retain diagnostic history', async () => {
  const p = project(), root = path.join(dir,'jobs');
  const history = new api.RenderHistory(root);
  const id = history.begin(p,opts);
  history.fail(id,'Missing media');
  const cancelled = history.begin(p,opts);
  history.finish(cancelled,opts,{ok:false,error:'Export cancelled'});
  history.begin(p,opts);
  const reopened = new api.RenderHistory(root);
  const list = reopened.list(p.projectId,null);
  assert.deepEqual(list.map(j=>j.steps.at(-1).stage),['error','cancelled','error']);
  assert.match(list[0].steps.at(-1).message,/interrupted/);
  const saved = window.shutdacut;
  window.shutdacut = {getRenderHistory:reopened.list.bind(reopened)};
  try {
    const {data} = await api.executeMcpMethod('get_render_history',{jobId:id});
    assert.equal(data.jobs.length,1);
    assert.equal(data.jobs[0].latest.message,'Missing media');
    assert.equal(data.jobs[0].steps.length,2);
  } finally { window.shutdacut = saved; }
  assert.ok(reopened.begin(p,opts));
});
test('MCP to render IPC records FFmpeg output and recovers after preflight failure and renderer reload', async () => {
  const p = project();
  store.setState({nativeWidth:320, nativeHeight:180});
  const root = path.join(dir,'integration'), outputPath = path.join(dir,'real-render.mp4');
  const handlers = new Map(), progress = [];
  api.registerRenderIpc({handle:(key,fn)=>handlers.set(key,fn)}, root);
  const sender = Object.assign(new EventEmitter(),{isDestroyed:()=>false,send:(key,value)=>progress.push(value)});
  const call = name => async (...args) => handlers.get('sdc:'+name)({sender}, ...args);
  const saved = window.shutdacut, oldTimer = window.setTimeout;
  window.setTimeout = setTimeout;
  window.shutdacut = {getWorkspaceInfo:()=>({exportsDir:dir}),
    checkExportAi:call('check-export-ai'), startExport:call('start-export'),
    endRenderPreparation:call('end-preparation'), getRenderHistory:call('render-history')};
  try {
    await assert.rejects(api.executeMcpMethod('export_video',{outputPath:src}),/imported/);
    assert.equal(get().isExporting,false);
    const cfg = {...opts,job:{source:'batch',id:'abandoned',projectPath:null}};
    assert.equal((await call('check-export-ai')(p,cfg)).ok,true);
    sender.emit('did-start-navigation',{isMainFrame:true,isSameDocument:false});
    const {data} = await api.executeMcpMethod('export_video',{outputPath,encoder:'x264',quality:'fast'});
    assert.equal(get().isExporting,false);
    assert.ok(fs.statSync(outputPath).size > 1000);
    const {data:{jobs}} = await api.executeMcpMethod('get_render_history',{});
    assert.deepEqual(jobs.map(j=>j.latest.stage),['done','cancelled','error']);
    assert.equal(jobs[0].id,data.jobId);
    assert.equal(jobs[0].outputPath,outputPath);
    assert.equal(api.outputsFor({projectPath:null,projectId:p.projectId})[0].filePath,outputPath);
    assert.equal(jobs[0].available,true);
    assert.ok(progress.length && progress.every(e=>e.jobId===data.jobId));
    assert.equal(sender.listenerCount('destroyed'),0);
  } finally { window.shutdacut = saved; window.setTimeout = oldTimer; }
});
test('source collisions, missing records, offline files and empty ranges fail before rendering', async () => {
  const p = project();
  const before = fs.readFileSync(src);
  for (const [payload, cfg, reason] of [
    [p, {...opts, outputPath:src}, /imported/],
    [{...p, assets:[]}, opts, /Missing media/],
    [{...p, assets:[{...p.assets[0],filePath:path.join(dir,'offline.mp4')}]}, opts, /Relink/],
    [{...p, inPointMs:5000,outPointMs:5500}, {...opts,useInOutRange:true}, /Empty export range/],
  ]) {
    const res = await api.runProjectExport(payload, cfg, () => {});
    assert.equal(res.ok, false);
    assert.match(res.error, reason);
  }
  assert.deepEqual(fs.readFileSync(src), before);
});
test('cancelling final assembly preserves earlier output and cleans staging', async () => {
  const outputPath = path.join(dir,'previous.mp4');
  fs.writeFileSync(outputPath,'previous');
  const result = await api.runProjectExport(project(), {...opts,outputPath}, e => {
    if (e.stage === 'encoding' && e.percent === 97) api.cancelActiveExport();
  });
  assert.equal(result.ok,false);
  assert.match(result.error,/cancel/i);
  assert.equal(fs.readFileSync(outputPath,'utf8'),'previous');
  assert.ok(!fs.readdirSync(dir).some(name => name.startsWith('ShutDaCut-render-')));
});
test('batch publication keeps earlier exports', () => {
  const target = path.join(dir,'batch.mp4');
  fs.writeFileSync(target,'previous');
  const published = api.publishDirect(src,target,true);
  assert.notEqual(published,target);
  assert.equal(fs.readFileSync(target,'utf8'),'previous');
  assert.deepEqual(fs.readFileSync(published),fs.readFileSync(src));
});
test('Frame Gen protects hard cuts relative to In/Out and skips continuous footage and transitions', () => {
  const base = {kind:'video', trackId:'v1', speed:1, durationMs:1000, sourceStartMs:0};
  const clips = [
    {...base,id:'1',assetId:'a',timelineStartMs:0},
    {...base,id:'2',assetId:'b',timelineStartMs:1000},
    {...base,id:'3',assetId:'b',timelineStartMs:2000,sourceStartMs:1000},
    {...base,id:'4',assetId:'d',timelineStartMs:3000,transitionIn:{type:'dissolve',durationMs:200}},
    {...base,id:'5',assetId:'e',timelineStartMs:4000,fadeInMs:250},
    {...base,id:'6',assetId:'f',timelineStartMs:5000},
    {...base,id:'7',assetId:'g',timelineStartMs:6000,disabled:true},
    {...base,id:'8',assetId:'h',timelineStartMs:6000,trackId:'v2'},
  ];
  assert.deepEqual(api.hardCutFrames(clips,0,7000,30,true),[30,150]);
  assert.deepEqual(api.hardCutFrames([...clips].reverse(),500,4300,30,true),[15]);
  assert.deepEqual(api.hardCutFrames(clips,1000,5000,30,false),[]);
  assert.deepEqual(api.hardCutFrames(clips,330,2000,30,true),[21]);
  assert.deepEqual(api.hardCutFrames(clips,330,2000,30,false),[20]);
});
test('Frame Gen warns on demanding combinations, without blocking valid 4K modes', () => {
  for (const [w,h] of [[3840,2160], [2160,3840]]) {
    const advice = (rate, target) => api.frameGenAdvice(w,h,rate,target,6141);
    assert.equal(advice(30,60).warning,undefined);
    assert.equal(advice(30,120).problem,undefined);
    assert.match(advice(30,120).warning,/4×/);
    assert.match(advice(30,240).warning,/three/);
    assert.match(advice(24,60).warning,/three/);
    assert.ok(advice(24,240).repeats);
    assert.match(advice(60,60).problem,/higher/);
    assert.ok(advice(120,60).problem);
    assert.ok(advice(0,60).problem);
    assert.equal(api.frameGenAdvice(w,h,30,120,12288).warning,undefined);
  }
  assert.equal(api.planExportAi('dlssg_240',2560,1440,30,6141).warning,undefined);
  assert.equal(api.planExportAi('vsr_2x',3840,2160,30,6141).warning,undefined);
});

test('one short final packet no longer diverts 4K30 to the three-stage scheduler', () => {
  const probe = file => JSON.parse(execFileSync(api.resolveFfprobePath(), [
    '-v','error','-select_streams','v:0','-show_entries','stream=avg_frame_rate,nb_frames,duration','-of','json',file
  ])).streams[0];
  // Reproduce the clock at small resolution. Keep reordered frames so incorrect DTS handling is visible.
  const ff = args => execFileSync(bin,['-v','error',...args]);
  const hash = file => ff(['-i',file,'-an','-f','hash','-']).toString();
  for (const rate of [24,25,30,50,60]) {
    const raw = path.join(dir,'clock-'+rate+'.mp4');
    const drift = path.join(dir,'drift-'+rate+'.mp4');
    const fixed = path.join(dir,'fixed-'+rate+'.mp4');
    ff(['-f','lavfi','-i','testsrc2=s=160x90:r='+rate+':d=2','-c:v','libx264','-bf','2',
      '-video_track_timescale',String(rate*1000),raw]);
    ff(['-i',raw,'-c','copy','-bsf:v','setts=pts=PTS:dts=DTS:duration=999',drift]);
    if (rate===30) assert.equal(probe(drift).avg_frame_rate,'1800000/59999');
    ff(['-i',drift,'-c','copy',...api.renderMuxTiming(rate,true,false),fixed]);
    const stream = probe(fixed);
    assert.equal(stream.avg_frame_rate,rate+'/1');
    assert.equal(Number(stream.duration),2);
    assert.equal(Number(stream.nb_frames),2*rate);
    assert.equal(hash(fixed),hash(raw));
  }
});

async function render(p) {
  const result = await api.runProjectExport(p, opts, () => {});
  assert.ok(result.ok, result.error);
  const read = args => execFileSync(bin,['-v','error','-i',opts.outputPath,...args,'-']);
  const video = read(['-vf','scale=1:1','-pix_fmt','gray','-f','rawvideo']);
  const audio = read(['-vn','-ar','8000','-ac','1','-f','s16le']);
  return { flash:video.findIndex(x=>x>120)/30,
    tone:new Int16Array(audio.buffer,audio.byteOffset,audio.length/2).findIndex(n=>Math.abs(n)>500)/8000 };
}
test('Montage keeps the flash and tone aligned within two frames', async () => {
  const p = project();
  p.clips[0].speedCurve = 'montage';
  const {flash, tone} = await render(p);
  assert.ok(flash > 1.8 && flash < 2.2 && Math.abs(flash-tone)<2/30, JSON.stringify({flash,tone}));
});
test('one zero volume point mutes the rendered tone', async () => {
  const p = project();
  p.clips[0].keyframes = {volume:[{timeMs:500,id:'pt',value:0,easing:'linear'}]};
  const {tone} = await render(p);
  assert.ok(tone<0);
});
test('saved credentials never opt into the cloud and explicit cloud sends only the selected second', async t => {
  const sizes = [];
  t.mock.method(globalThis,'fetch', async (_url, req) => {
    sizes.push(req.body.get('file').size);
    return new Response(JSON.stringify({words:[{word:'hello',start:0,end:0.5}]}),{status:200});
  });
  api.saveGroqKey('dummy-value');
  const request = {filePath:src, mode:'speech',sourceStartMs:2000,sourceDurationMs:1000};
  for (const provider of [undefined, 'local']) {
    const res = await api.transcribeWithGroq({...request, provider,apiKey:'dummy-value'});
    assert.ok(res.ok,res.error);
  }
  assert.deepEqual(sizes,[]);
  const res = await api.transcribeWithGroq({...request,provider:'groq',apiKey:'dummy-value'});
  assert.ok(res.ok, res.error);
  assert.equal(sizes.length,1);
  assert.ok(sizes[0] > 7000 && sizes[0] < 11000, String(sizes));
});
