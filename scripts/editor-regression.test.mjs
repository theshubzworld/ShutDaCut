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
      export * from './shared/keyframes';
      export * from './shared/titles';
      export * from './src/engine/titleRenderer';
      export { drawTextClip } from './src/engine/compositor';
      export * from './src/engine/exportPresets';
      export * from './src/engine/playbackMeter';
      export * from './electron/dialogue';
      export * from './src/engine/mcpHandler';
      export * from './src/engine/transcription';
      export * from './electron/workspace';
      export * from './electron/projectFiles';
      export * from './electron/projectCatalog';
      export * from './electron/exportSafety';
      export * from './electron/renderHistory';
      export * from './electron/renderIpc';
      export * from './electron/exporter';
      export * from './electron/titleOverlayEncoder';
      export * from './electron/renderTiming';
      export * from './shared/exportAi';
      export * from './electron/mediaProbe';
      export * from './electron/audioSyncWorker';
      export * from './electron/beatDetect';
      export * from './electron/lyricReview';
      export * from './electron/lyricAlign';
      export * from './src/engine/subtitleImport';
      export * from './src/engine/previewTiming';
      export * from './src/engine/syncPlacement';
      export * from './shared/audioMix';
      export * from './shared/musicThemes';
      export * from './electron/groqWhisper';
      export * from './src/engine/videoScopes';`,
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
        'await transcribeLocalWhisperFallback(audioPath, req, t0)',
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
test('Audio sync finds a late short overlap in either direction and rejects silence and repeated material', () => {
  let seed = 47;
  const rand = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 2 ** 32;
  function audio(seconds) {
    const pcm = new Int16Array(seconds * 4000);
    let gain;
    for (let i = 0; i < pcm.length; i++) {
      if (i % 120 === 0) gain = 20000 * rand();
      pcm[i] = gain * (rand() - 0.5);
    }
    return pcm;
  }
  const a = audio(120), b = audio(96);
  assert.equal(api.matchAudio(a, b).ok, false);
  const offset = 109078 * 4 + 1;
  b.set(a.subarray(offset));
  assert.equal(api.matchAudio(a, b).offsetMs, 109078);
  assert.equal(api.matchAudio(b, a).offsetMs, -109078);
  assert.equal(api.matchAudio(a, b, 2).offsetMs, 54539);
  assert.equal(api.matchAudio(a, new Int16Array(40000)).ok, false);
  const sparse = new Int16Array(60 * 4000);
  sparse.set(audio(3), 8 * 4000);
  sparse.set(audio(3), 39 * 4000);
  assert.equal(api.matchAudio(sparse, sparse.slice(3 * 4000)).offsetMs, 3000);
  const short = audio(45);
  short.set(a.subarray(117 * 4000));
  assert.equal(api.matchAudio(a, short).offsetMs, 117000);
  const loop = audio(6), repeated = new Int16Array(loop.length * 2);
  repeated.set(loop); repeated.set(loop, loop.length);
  assert.equal(api.matchAudio(repeated, loop).ok, false);
});

test('Audio sync leaves weak or stale results untouched and applies timeline offsets once', async () => {
  begin();
  const clip = { ...get().clips[0], kind: 'audio', speed: 2 };
  const ref = { ...clip, id: 'ref', timelineStartMs: 1000 };
  const prev = window.shutdacut;
  store.setState({ clips: [clip, ref], selectedClipIds: [ref.id, clip.id] });
  try {
    window.shutdacut = { syncAudioClips: async () => ({ ok: true, offsetMs: 250, confidence: 0.42 }) };
    assert.equal(await get().syncSelectedClipsByAudio(), false);
    assert.equal(get().clips[0].timelineStartMs, 0);
    window.shutdacut.syncAudioClips = async () => ({ ok: true, offsetMs: 250, confidence: 0.91 });
    const pending = get().syncSelectedClipsByAudio();
    store.setState({ clips: [{ ...clip, timelineStartMs: 200 }, ref] });
    assert.equal(await pending, false);
    assert.equal(get().clips[0].timelineStartMs, 200);
    assert.equal(await get().syncSelectedClipsByAudio(), true);
    assert.equal(get().clips[0].timelineStartMs, 1250);
    get().undo();
    assert.equal(get().clips[0].timelineStartMs, 200);
  } finally { window.shutdacut = prev; }
});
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
function lyricFixture(audio = true) {
  const id = begin();
  get().trimClipRight(id,4000);
  if (audio) store.setState({clips:[{...get().clips[0],trackId:'track-a1',kind:'audio'}]});
  get().setTranscriptWordsFromGroq(id,[
    {word:'ONE',startMs:500,endMs:900},{word:'TWO',startMs:1200,endMs:1800}
  ],'hormozi',4);
  return id;
}
const lyrics = () => get().clips.filter(c => c.captionSourceId).sort((a,b)=>a.timelineStartMs-b.timelineStartMs);
const timings = words => words.map(w=>[w.startMs,w.endMs]);

test('moving audio or a group shifts cues, transcript, word highlights and SRT exactly once', () => {
  const id=lyricFixture();
  get().moveClip(id,2000,undefined,true);
  const cue = lyrics()[0];
  assert.equal(cue.timelineStartMs,2500);
  assert.deepEqual(timings(cue.textStyle.words),[[2500,2900],[3200,3800]]);
  assert.deepEqual(timings(get().transcriptWords),timings(cue.textStyle.words));
  assert.match(get().buildSrtContent(),/00:00:02,500 --> 00:00:03,800/);
  get().undo();
  assert.equal(lyrics()[0].timelineStartMs,500);
  get().moveClipsBatch([{clipId:id,newStartMs:2000},{clipId:cue.id,newStartMs:2500}]);
  assert.deepEqual(timings(lyrics()[0].textStyle.words),[[2500,2900],[3200,3800]]);
  get().moveClip(cue.id,3000);
  assert.deepEqual(timings(lyrics()[0].textStyle.words),[[3000,3400],[3700,4300]]);
  get().loadProjectJson(JSON.stringify(get().getProjectPayload()));
  get().generateCaptionsFromTranscript();
  assert.equal(lyrics()[0].textStyle.preset,'hormozi');
  assert.deepEqual(timings(lyrics()[0].textStyle.words),[[2500,2900],[3200,3800]]);
});

test('source trims can reverse during a drag and deletion removes only linked words', () => {
  const id=lyricFixture();
  const initial=get();
  get().trimClipLeft(id,2000,false,initial);
  assert.equal(lyrics().length,0);
  assert.equal(get().transcriptWords.length,0);
  get().trimClipLeft(id,1000,false,initial);
  assert.equal(lyrics()[0].textStyle.text,'TWO');
  assert.equal(lyrics()[0].timelineStartMs,1200);
  get().trimClipLeft(id,0,false,initial);
  assert.equal(lyrics()[0].textStyle.text,'ONE TWO');
  get().trimClipRight(id,800,true);
  assert.equal(lyrics()[0].textStyle.text,'ONE');
  assert.deepEqual(timings(get().transcriptWords),[[500,800]]);
  get().deleteClip(id,false);
  assert.equal(lyrics().length,0);
  assert.equal(get().buildSrtContent(),'');
  get().undo();
  get().selectClip(id);
  get().deleteSelectedClips(false);
  assert.equal(lyrics().length,0);
  assert.equal(get().transcriptWords.length,0);
});

test('blade and playhead splits assign each line and word to its own source', () => {
  for (const all of [false,true]) {
    const id=lyricFixture();
    if (all) {
      get().clearSelection();
      get().setPlayheadMs(1000);
      get().splitAtPlayhead();
    } else get().splitClipAtTime(id,1000);
    const second = get().clips.find(c=>c.kind==='audio' && c.id!==id);
    assert.ok(second);
    assert.deepEqual(lyrics().map(c=>[c.captionSourceId,c.textStyle.text]),[[id,'ONE'],[second.id,'TWO']]);
    assert.deepEqual(get().transcriptWords.map(w=>w.clipId),[id,second.id]);
    get().moveClip(second.id,3000);
    assert.deepEqual(lyrics().map(c=>c.timelineStartMs),[500,3200]);
    get().deleteClip(id,false);
    assert.deepEqual(lyrics().map(c=>c.textStyle.text),['TWO']);
  }
});

test('corrections and translations use the original word edges across edits and re-sync', () => {
  lyricFixture();
  const id=lyrics()[0].id;
  get().updateClipTextStyle(id,{text:''});
  get().updateClipTextStyle(id,{text:'WON TWO'});
  const original=[[500,900],[1200,1800]];
  assert.deepEqual(timings(lyrics()[0].textStyle.words),original);
  get().applyTranslatedCaptions([{id,text:'A B C D'}],'example');
  assert.deepEqual(timings(lyrics()[0].textStyle.words),[[500,700],[700,900],[1200,1500],[1500,1800]]);
  get().applyTranslatedCaptions([{id,text:'First second'}],'example');
  get().generateCaptionsFromTranscript();
  assert.equal(lyrics().length,1);
  assert.equal(lyrics()[0].textStyle.text,'First second');
  assert.deepEqual(timings(lyrics()[0].textStyle.words),original);
});

test('speed ramps and slips project the source timestamps without double retiming', () => {
  const id=lyricFixture();
  get().updateClip(id,{speed:2});
  assert.deepEqual(timings(lyrics()[0].textStyle.words),[[250,450],[600,900]]);
  get().slipClipSource(id,200);
  assert.deepEqual(timings(lyrics()[0].textStyle.words),[[150,350],[500,800]]);
  get().updateClip(id,{speedCurve:'montage'});
  const source=get().clips.find(c=>c.id===id);
  const at = ms=>Math.round(api.timelineOffsetMs(source,ms-200));
  assert.deepEqual(timings(lyrics()[0].textStyle.words),[[at(500),at(900)],[at(1200),at(1800)]]);
  get().generateCaptionsFromTranscript();
  assert.deepEqual(timings(get().transcriptWords),[[at(500),at(900)],[at(1200),at(1800)]]);
});

test('duplicated and pasted lyrics bind to the copy, with independent words and timing', () => {
  for (const mode of ['cut','duplicate']) {
    const id=lyricFixture();
    get().selectClip(id);
    if (mode==='cut') {
      get().cutSelectedClips();
      get().setPlayheadMs(4000);
      get().pasteClipsAtPlayhead();
    } else {
      get().duplicateSelectedClip();
      get().deleteClip(id,false);
    }
    const copy=get().clips.find(c=>c.kind==='audio');
    assert.notEqual(copy.id,id);
    assert.deepEqual(lyrics().map(c=>c.captionSourceId),[copy.id]);
    assert.deepEqual(timings(lyrics()[0].textStyle.words),[[4500,4900],[5200,5800]]);
    assert.deepEqual(timings(get().transcriptWords),timings(lyrics()[0].textStyle.words));
  }
});

test('a locked caption prevents a partial edit, and overlapping songs get separate lyric rows', () => {
  const id=lyricFixture();
  const row=lyrics()[0].trackId;
  get().toggleTrackFlag(row,'locked');
  get().moveClip(id,2000);
  get().deleteClip(id,false);
  assert.equal(get().clips.find(c=>c.id===id).timelineStartMs,0);
  assert.equal(lyrics()[0].timelineStartMs,500);
  get().toggleTrackFlag(row,'locked');
  const other={...get().clips.find(c=>c.id===id),id:'other',trackId:'track-a2',timelineStartMs:4000};
  store.setState({clips:[...get().clips,other]});
  get().setTranscriptWordsFromGroq('other',[{word:'other',startMs:500,endMs:900}],'hormozi');
  get().moveClip('other',0);
  assert.equal(lyrics().length,2);
  assert.deepEqual(lyrics().map(c=>c.timelineStartMs),[500,500]);
  assert.notEqual(lyrics()[0].trackId,lyrics()[1].trackId);
  assert.notEqual(lyrics()[0].textStyle.yPos,lyrics()[1].textStyle.yPos);
});

test('lyric preview and actual x264 exports light only the current word, including mid-cue In points', async () => {
  lyricFixture(false);
  const cue=lyrics()[0];
  const payload=get().getProjectPayload();
  for (const offset of [0,600]) {
    const result=await api.runProjectExport({...payload,inPointMs:offset,outPointMs:2000},
      {...opts,width:640,height:360,useInOutRange:true},()=>{});
    assert.ok(result.ok,result.error);
    for(const [ms,expected] of [[700,[true,false]],[1050,[false,false]],[1450,[false,true]]]){
      const preview=[];
      const ctx=new Proxy({measureText:()=>({width:60}),fillText(){preview.push(this.fillStyle==='#F28C28');}},
        {get:(obj,k)=>obj[k]??(()=>{})});
      api.drawTextClip(ctx,640,360,cue,ms);
      assert.deepEqual(preview,expected);
      const rgb=execFileSync(bin,['-v','error','-ss',String((ms-offset)/1000),'-i',opts.outputPath,
        '-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','-']);
      const orange=[0,0],white=[0,0];
      for(let i=0;i<rgb.length;i+=3){
        const side=(i/3)%640<320?0:1;
        if(rgb[i]>160 && rgb[i]-rgb[i+1]>55 && rgb[i+1]-rgb[i+2]>35) orange[side]++;
        if(rgb[i]>175 && rgb[i+1]>175 && rgb[i+2]>175) white[side]++;
      }
      assert.deepEqual(orange.map(x=>x>60),expected,JSON.stringify({ms,offset,orange}));
      assert.deepEqual(white.map(x=>x>60),expected.map(x=>!x),JSON.stringify({ms,offset,white}));
    }
  }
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

test('Groq lyrics recover uncovered lines, reject weak non-vocal segments and preserve confident singing', async t => {
  const request = { filePath:src, mode:'lyrics', sourceStartMs:0, sourceDurationMs:4000,
    provider:'groq', apiKey:'dummy', language:'hi' };
  t.mock.method(globalThis, 'fetch', async (_url, req) => {
    const audio = req.body.get('file');
    assert.equal(Buffer.from(await audio.arrayBuffer()).subarray(0,4).toString(), 'fLaC');
    assert.equal(req.body.get('model'), 'whisper-large-v3');
    assert.equal(req.body.get('language'), 'hi');
    return Response.json({
      text:'unfiltered text',
      words:[{word:'♪',start:0,end:0.2},{word:'invented',start:0.3,end:0.7},
        {word:'गाना',start:0.85,end:1.6},{word:'outside',start:4.2,end:5}],
      segments:[
        {start:0,end:0.25,text:'[Music]'},
        {start:0.25,end:1,text:'invented',no_speech_prob:0.92,avg_logprob:-1.5},
        {start:1.1,end:1.7,text:'गाना',no_speech_prob:0.91,avg_logprob:-0.2},
        {start:2,end:2.5,text:'(instrumental)'},
        {start:3,end:4,text:'तेरा मेरा'},
      ],
    });
  });
  const res = await api.transcribeWithGroq(request);
  assert.ok(res.ok, res.error);
  assert.equal(res.fullText, 'गाना तेरा मेरा');
  assert.deepEqual(res.words.map(w => [w.startMs,w.endMs]),[[1100,1600],[3000,3500],[3500,4000]]);
});

test('lyrics reject split credits and review only the end of the selected range', async t => {
  const song = path.join(dir,'सुन रहा है क्या तू.wav');
  execFileSync(bin,['-v','error','-f','lavfi','-i','sine=f=400:r=16000:d=96','-ac','2',song]);
  const calls = [];
  t.mock.method(globalThis,'fetch',async (_url, req) => {
    calls.push(req.body.get('language'));
    if (calls.length === 1) return Response.json({language:'Turkish', words:[
      {word:'İzlediğiniz',start:0,end:3.42},{word:'için',start:3.42,end:3.5},
      {word:'teşekkür',start:3.44,end:3.52},{word:'ederim.',start:3.46,end:29.14},
      {word:'Altyazı',start:57.4,end:57.48},{word:'M.K.',start:57.42,end:57.5},
      {word:'Altyazı',start:60,end:72.92},{word:'M.K.',start:72.92,end:73.38},
    ]});
    const bytes = Buffer.from(await req.body.get('file').arrayBuffer());
    const pcm = execFileSync(bin,['-v','error','-i','pipe:0','-f','s16le','-'],{input:bytes});
    assert.ok(Math.abs(pcm.length/32000 - 28) < 0.05);
    return Response.json({language:'Hindi',segments:[{start:1.4,end:5.4,text:'सुन रहा है क्या तू'}]});
  });
  const request = {filePath:song, provider:'groq',mode:'lyrics',language:'auto',apiKey:'fixture',
    sourceStartMs:10000,sourceDurationMs:83108};
  const res = await api.transcribeWithGroq(request);
  assert.equal(res.ok,true,res.error);
  assert.deepEqual(calls,[null,'hi']);
  assert.equal(res.fullText,'सुन रहा है क्या तू');
  assert.equal(res.words[0].startMs,56508);
  assert.equal(res.language,'Hindi');
  calls.length=0;
  const off = await api.transcribeWithGroq({...request,reviewLyrics:false});
  assert.equal(off.ok,false);
  assert.deepEqual(calls,[null]);
  assert.equal(api.reviewLanguage({...request,language:'pa'}),'pa');
});

test('lyric review recovers a confirmed refrain once without copying it across instrumental gaps', () => {
  const w = (word,startMs,endMs)=>({word,startMs,endMs});
  const original=[w('साजन',70820,75040),w('आजा,',75040,76640),w('करते',92000,93540),w('हैं',93540,93620)];
  const plan=api.planReview(original,96240,false);
  assert.deepEqual(plan.window,{startMs:68240,endMs:96240});
  assert.deepEqual(plan.words,original.slice(0,2));
  const recovered=api.mergeReview(plan.words,[w('साजन',5500,7100),w('आजा',7100,10160),
    w('साजन',10900,12100),w('आजा',12100,17100),w('करते',24000,25400),w('हैं',25400,25600)],plan.window);
  assert.equal(recovered.map(v=>v.word).join(' '),'साजन आजा, साजन आजा');
  assert.equal(recovered[2].startMs,79140);
  assert.equal(recovered[0].startMs,73740);
  assert.equal(recovered[1].endMs,78400);
  assert.deepEqual(api.mergeReview(plan.words,[],plan.window),plan.words);
  assert.equal(api.planReview([w('प्रस्तुति',0,3500),w('प्रस्तुति',3500,3580),
    w('आउ',30000,33740),w('आउ',33760,35100),w('आउ',35100,37020),
    w('खो',59980,62160)],83108,false).words[0].word,'खो');
});

test('lyricAlign builds clean Hindi prompt hints, splits at acoustic valleys, drops prompt echoes and snaps vocal onsets', () => {
  // 1. Prompt cleaning, humming strip, script detection & proportional trim
  const rawLyrics = '[Verse]\nहम्म हम्म हम्म हम्म\n[Chorus]\nसुन रहा है क्या तू\nखो रही हूँ मैं\nदिल क्या दिया\nरो रही हूँ मैं\n[Bridge]\nतुझको पाने की ज़िद से अड़े\nदिल मेरा संभलता नहीं\nखोए रहने का है अब नशा\nतेरी नादानियाँ बेवजह';
  assert.equal(api.detectLanguageFromText(rawLyrics), 'hi');
  const trimmedHint = api.buildLyricsPromptHint(rawLyrics, 0, 60_000, 140_000);
  assert.ok(!trimmedHint.includes('हम्म'), 'humming lines should be excluded');
  assert.ok(!trimmedHint.includes('[Chorus]'), 'section headers should be excluded');
  assert.ok(trimmedHint.includes('सुन रहा है क्या तू'));
  assert.ok(!trimmedHint.includes('बेवजह'), 'trimmed-off bridge should not pollute early clip prompt');

  // 2. Valley chunking trims quiet intro/outro and splits at quiet valley
  const env = new Float32Array(3000); // 60s @ 20ms/frame
  env.fill(-12);
  for (let i = 0; i < 300; i++) env[i] = -32;       // 0-6s quiet intro
  for (let i = 1150; i < 1250; i++) env[i] = -30;  // 23-25s quiet valley
  for (let i = 2650; i < 3000; i++) env[i] = -32;  // 53-60s quiet outro
  const chunks = api.planVocalChunks(env, 60_000);
  assert.equal(chunks.length, 2);
  assert.ok(chunks[0].startMs >= 5000 && chunks[0].startMs <= 6200, 'intro trimmed: ' + chunks[0].startMs);
  assert.ok(chunks[0].endMs >= 23000 && chunks[0].endMs <= 25200, 'split inside valley: ' + chunks[0].endMs);
  assert.ok(chunks[1].endMs <= 54500, 'outro trimmed: ' + chunks[1].endMs);

  // 3. Prompt-echo burst & >8s stretched collapse rejection
  const echoed = api.filterPromptEchoWords([
    { word: 'अब', startMs: 1200, endMs: 19200, rawDurMs: 18000 },
    { word: 'नशा', startMs: 19200, endMs: 19280, rawDurMs: 0 },
    { word: 'तेरी', startMs: 19220, endMs: 19300, rawDurMs: 0 },
  ], 25000);
  assert.equal(echoed.length, 0);
  const edgeEcho = api.filterPromptEchoWords([
    { word: 'है', startMs: 16500, endMs: 16900, rawDurMs: 400 },
    { word: 'अब', startMs: 17000, endMs: 18200, rawDurMs: 1200 },
    { word: 'तेरे', startMs: 18280, endMs: 18360, rawDurMs: 0 },
    { word: 'ना', startMs: 18300, endMs: 18380, rawDurMs: 0 },
  ], 18350);
  assert.deepEqual(edgeEcho.map(w => w.word), ['है', 'अब']);

  // 4. Vocal-onset & offset refinement tightens leading/trailing silence and drops quiet intro hallucinations
  const songEnv = new Float32Array(500); // 10s @ 20ms
  songEnv.fill(-28); // quiet floor
  for (let i = 200; i < 240; i++) songEnv[i] = -12; // vocal 1: 4.0s - 4.8s
  for (let i = 310; i < 360; i++) songEnv[i] = -12; // vocal 2: 6.2s - 7.2s
  const refined = api.refineLyricTimings([
    { word: 'प्रच्ट', startMs: 200, endMs: 1200 },    // quiet intro hallucination
    { word: 'सुन', startMs: 2000, endMs: 4800 },      // 2.0s early before 4.0s onset
    { word: 'खो', startMs: 6200, endMs: 9200 },       // 2.0s trailing silence after 7.2s
  ], songEnv);
  assert.deepEqual(refined.map(w => w.word), ['सुन', 'खो']);
  assert.ok(refined[0].startMs >= 3880 && refined[0].startMs <= 4040, 'leading silence trimmed: ' + refined[0].startMs);
  assert.ok(refined[1].startMs === 6200, 'held vocal start preserved: ' + refined[1].startMs);
  assert.ok(refined[1].endMs >= 7200 && refined[1].endMs <= 7400, 'trailing silence trimmed: ' + refined[1].endMs);
});

test('SRT/LRC import, in-place style all, global timing nudge, and merge with next preserve word timing and undo cleanly', () => {
  begin();
  // 1. Parse and import .LRC with offset and multi-timestamp lines
  const lrc = '[ti:Test]\n[offset:100]\n[00:01.10]सुन रहा है\n[00:03.60]खो रही हूँ\n[00:06.10]\n';
  const imported = get().importSubtitlesText(lrc, 'hormozi', 'song.lrc');
  assert.equal(imported, 2);
  let cues = get().clips.filter(c => c.kind === 'text').sort((a, b) => a.timelineStartMs - b.timelineStartMs);
  assert.equal(cues[0].timelineStartMs, 1000);
  assert.equal(cues[0].durationMs, 2500);
  assert.equal(cues[1].timelineStartMs, 3500);

  // 2. Apply style to all in-place without losing text or word timings
  const wordsBefore = cues[0].textStyle.words.map(w => [w.startMs, w.endMs]);
  assert.equal(get().applyCaptionStyleToAll('karaoke'), 2);
  cues = get().clips.filter(c => c.kind === 'text').sort((a, b) => a.timelineStartMs - b.timelineStartMs);
  assert.equal(cues[0].textStyle.preset, 'karaoke');
  assert.deepEqual(cues[0].textStyle.words.map(w => [w.startMs, w.endMs]), wordsBefore);

  // 3. Global timing nudge shifts both clip start and word timestamps
  assert.equal(get().nudgeAllCaptionsMs(-200), 2);
  cues = get().clips.filter(c => c.kind === 'text').sort((a, b) => a.timelineStartMs - b.timelineStartMs);
  assert.equal(cues[0].timelineStartMs, 800);
  assert.equal(cues[0].textStyle.words[0].startMs, 800);
  assert.equal(cues[1].timelineStartMs, 3300);

  // 4. Merge with next combines text, duration, and words
  assert.equal(get().mergeCaptionWithNext(cues[0].id), true);
  cues = get().clips.filter(c => c.kind === 'text').sort((a, b) => a.timelineStartMs - b.timelineStartMs);
  assert.equal(cues.length, 1);
  assert.equal(cues[0].textStyle.text, 'सुन रहा है खो रही हूँ');
  assert.equal(cues[0].textStyle.words.length, 6);

  // 5. SRT parser check
  const srtCues = api.parseSubtitleFile('1\n00:00:01,500 --> 00:00:03,000\nHello world\n');
  assert.equal(srtCues.length, 1);
  assert.equal(srtCues[0].startMs, 1500);
  assert.equal(srtCues[0].endMs, 3000);
});

test('audio-only export renders real MP3, WAV, WAV24, FLAC, Opus, and M4A masters and probes real size', async () => {
  const ffprobe = require('ffprobe-static').path;
  begin();
  const payload = get().getProjectPayload();
  const formats = [
    ['mp3', '.mp3', 'mp3'],
    ['wav', '.wav', 'pcm_s16le'],
    ['wav24', '.wav', 'pcm_s24le'],
    ['flac', '.flac', 'flac'],
    ['opus', '.opus', 'opus'],
    ['m4a', '.m4a', 'aac'],
  ];
  for (const [audioFormat, ext, expectedCodec] of formats) {
    const outPath = path.join(dir, `music-master-${audioFormat}${ext}`);
    const cfg = {
      outputPath: outPath,
      audioOnly: true,
      audioFormat,
      width: 1920,
      height: 1080,
      fps: 30,
      preset: 'source',
      encoder: 'auto',
      quality: 'high',
      audioSampleRate: 48000,
      audioBitrateKbps: 256,
      audioVoicePolish: false,
      audioDuckMusic: false,
    };
    const res = await api.runProjectExport(payload, cfg, () => {});
    assert.equal(res.ok, true, `${audioFormat} failed: ${res.error}`);
    assert.ok(fs.existsSync(outPath) && fs.statSync(outPath).size > 500, `${audioFormat} output missing/empty`);
    const probed = JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', outPath], { encoding: 'utf8' }));
    assert.equal(probed.streams.length, 1, `${audioFormat} should have audio stream only`);
    assert.equal(probed.streams[0].codec_type, 'audio');
    assert.equal(probed.streams[0].codec_name, expectedCodec);
  }
  const sizeProbe = await api.probeRealExportSize(payload, {
    outputPath: '',
    audioOnly: true,
    audioFormat: 'opus',
    width: 1920,
    height: 1080,
    fps: 30,
    preset: 'source',
    encoder: 'auto',
    quality: 'high',
    audioSampleRate: 48000,
    audioBitrateKbps: 192,
    audioVoicePolish: false,
    audioDuckMusic: false,
  });
  assert.equal(sizeProbe.ok, true, sizeProbe.error);
  assert.ok(sizeProbe.measuredTotalBytes > 500);
  assert.equal(sizeProbe.encoderUsed, 'libopus');
});

test('sticker drop onto adjustment layer carves cleanly without teleporting, adjustment layers move tracks & export with blend/transform/loop parity', async () => {
  begin();
  // 1. Add full-length Adjustment Layer on V2 (0..8000ms)
  const adjId = get().addAdjustmentLayer(0, 8000, 'track-v2');
  // 2. Add a 2s sticker on V3 (2000..4000ms)
  get().addAssets([{ id: 'stk-asset', kind: 'image', name: 'Star Sticker', durationMs: 2000,
    width: 128, height: 128, fps: 30, codec: 'png', filePath: path.join(dir, 'star-sticker.png'), hasAudio: false }]);
  get().addTrack('video', 'overlay');
  const v3 = get().tracks.find((t) => t.type === 'video' && t.id !== 'track-v1' && t.id !== 'track-v2');
  assert.ok(v3);
  get().addAssetToTimeline('stk-asset', v3.id, 2000);
  const stk = get().clips.find((c) => c.assetId === 'stk-asset');
  assert.ok(stk);
  // Drag sticker from V3 onto V2 at 2000ms (overlapping Adjustment Layer) and drop
  get().moveClip(stk.id, 2000, 'track-v2', false);
  const midDragStk = get().clips.find((c) => c.id === stk.id);
  assert.equal(midDragStk.timelineStartMs, 2000, 'sticker must never teleport to end of Adjustment Layer');
  assert.equal(midDragStk.trackId, 'track-v2');
  get().finalizeClipDrop([stk.id]);
  const v2Clips = get().clips
    .filter((c) => c.trackId === 'track-v2')
    .sort((a, b) => a.timelineStartMs - b.timelineStartMs);
  assert.equal(v2Clips.length, 3, 'Adjustment Layer should split cleanly around dropped sticker');
  assert.equal(v2Clips[0].kind, 'adjustment');
  assert.equal(v2Clips[0].timelineStartMs, 0);
  assert.equal(v2Clips[0].durationMs, 2000);
  assert.equal(v2Clips[1].id, stk.id);
  assert.equal(v2Clips[1].timelineStartMs, 2000);
  assert.equal(v2Clips[2].kind, 'adjustment');
  assert.equal(v2Clips[2].timelineStartMs, 4000);
  assert.equal(v2Clips[2].durationMs, 4000);

  // 3. Adjustment Layer moves vertically across video tracks & spawns a new track
  const spawnedId = get().spawnTrackAndMoveClip(v2Clips[0].id, 0, 'video', false);
  assert.ok(spawnedId, 'Adjustment Layer must be able to spawn and move to a new video track');
  assert.equal(get().clips.find((c) => c.id === v2Clips[0].id).trackId, spawnedId);

  // 4. Adjustment Layer transform/opacity/blendMode updates & smart inspector tab switching
  get().setInspectorTab('audio');
  get().selectClip(v2Clips[0].id, 'replace');
  assert.equal(get().inspectorTab, 'color', 'Selecting Adjustment Layer from Audio tab switches to Color');
  get().updateSelectedTransform({ opacity: 0.65, scale: 1.15, blendMode: 'soft-light' });
  const updatedAdj = get().clips.find((c) => c.id === v2Clips[0].id);
  assert.equal(updatedAdj.transform.opacity, 0.65);
  assert.equal(updatedAdj.transform.scale, 1.15);
  assert.equal(updatedAdj.transform.blendMode, 'soft-light');

  // 5. Trim right stops at neighbor on same track & Loop allows video clip extension past sourceDurationMs
  get().trimClipRight(stk.id, 9000);
  assert.equal(get().clips.find((c) => c.id === stk.id).durationMs, 2000, 'trimClipRight must stop at adjacent clip');
  const v1Clip = get().clips.find((c) => c.trackId === 'track-v1');
  get().updateClip(v1Clip.id, { loop: true }, false);
  get().selectClip(v1Clip.id, 'replace');
  get().setSelectedClipsDuration(12000, false);
  assert.equal(get().clips.find((c) => c.id === v1Clip.id).durationMs, 12000, 'Looped video extends past sourceDurationMs');

  // 6. Export parity: Adjustment Layer with soft-light + scale + opacity + fade exports cleanly via FFmpeg
  get().startNewProject('AdjExport', '16:9', 30);
  store.setState({ pushToast() {} });
  get().addAssets([{ id: 'vid1', kind: 'video', name: 'Base', durationMs: 2000,
    width: 320, height: 180, fps: 30, codec: 'h264', filePath: src, hasAudio: false }]);
  get().addAssetToTimeline('vid1', 'track-v1', 0);
  const v1 = get().clips[0];
  get().updateClip(v1.id, { durationMs: 1500, loop: true }, false);
  const adj2 = get().addAdjustmentLayer(0, 1500, 'track-v2');
  get().selectClip(adj2, 'replace');
  get().updateSelectedTransform({ opacity: 0.75, scale: 1.12, blendMode: 'soft-light' });
  get().updateSelectedClips({ fadeInMs: 250 }, false);
  const expOut = path.join(dir, 'adj-softlight-loop.mp4');
  const payload = get().getProjectPayload();
  const canGpu = await api.canUseNativeGpuExport(payload, { ...opts, outputPath: expOut, encoder: 'auto' });
  assert.equal(canGpu, false, 'Soft-light/transformed Adjustment Layer + looped video must route to FFmpeg for 1:1 parity');
  const expRes = await api.runProjectExport(payload, { ...opts, outputPath: expOut }, () => {});
  assert.equal(expRes.ok, true, `Adjustment export failed: ${expRes.error}`);
  assert.ok(fs.existsSync(expOut) && fs.statSync(expOut).size > 500);
});

test('Exact Duration handles multi-clip same-track ripple, non-ripple clamp, Retime Speed, fade/transition clamping, and auto-loop/unloop clamp', () => {
  get().startNewProject('ExactDur', '16:9', 30);
  store.setState({ pushToast() {} });
  // 1. Short .webm sticker added from Media Pool auto-enables loop
  get().addAssets([{ id: 'webm-stk', kind: 'video', name: 'Cyan.webm', durationMs: 1980,
    width: 256, height: 256, fps: 30, codec: 'vp9', filePath: path.join(dir, '004191_Cyan.webm'), hasAudio: false }]);
  get().addAssetToTimeline('webm-stk', 'track-v2', 0);
  const stk = get().clips[0];
  assert.equal(stk.loop, true, 'short .webm sticker from Media Pool should auto-enable Seamless Loop');
  const applied5s = get().setSelectedClipsDuration(5000, false, 'trim');
  assert.equal(applied5s, 5000);
  assert.equal(get().clips[0].durationMs, 5000);

  // Disabling loop clamps stretched duration back to 1980ms (no dead frozen tail)
  get().updateSelectedClips({ loop: false });
  assert.equal(get().clips[0].durationMs, 1980, 'disabling loop must clamp duration back to sourceDurationMs');

  // Trying to extend unlooped clip returns clamped 1980ms and pushes no empty undo entry
  const undoBefore = get().undoStack.length;
  const clampedRet = get().setSelectedClipsDuration(5000, false, 'trim');
  assert.equal(clampedRet, 1980);
  assert.equal(get().undoStack.length, undoBefore, 'no-op clamped duration must not push an empty undo snapshot');

  // 2. Retime Speed mode fits 1980ms clip into 3960ms at 0.5x
  const retimed = get().setSelectedClipsDuration(3960, false, 'retime');
  assert.equal(retimed, 3960);
  assert.equal(get().clips[0].speed, 0.5);
  assert.equal(get().clips[0].durationMs, 3960);

  // 3. Shortening clamps fades and transitionIn
  get().updateSelectedClips({ fadeInMs: 1500, fadeOutMs: 1500 }, false);
  get().setSelectedClipTransition('dissolve', 1200);
  get().setSelectedClipsDuration(600, false, 'trim');
  const shortened = get().clips[0];
  assert.equal(shortened.durationMs, 600);
  assert.ok(shortened.fadeInMs <= 300 && shortened.fadeOutMs <= 300, 'fades must clamp to <= 50% of new duration');
  assert.ok((shortened.transitionIn?.durationMs ?? 0) <= 480, 'transitionIn must clamp to <= 80% of new duration');

  // 4. Multi-select consecutive clips on SAME track: Ripple ON shifts all following clips including selected ones cleanly
  get().startNewProject('MultiDur', '16:9', 30);
  store.setState({ pushToast() {} });
  get().addAssets([
    { id: 'imgA', kind: 'image', name: 'A.png', durationMs: 2000, width: 320, height: 180, fps: 30, codec: 'png', filePath: path.join(dir, 'a.png'), hasAudio: false },
    { id: 'imgB', kind: 'image', name: 'B.png', durationMs: 2000, width: 320, height: 180, fps: 30, codec: 'png', filePath: path.join(dir, 'b.png'), hasAudio: false },
    { id: 'imgC', kind: 'image', name: 'C.png', durationMs: 2000, width: 320, height: 180, fps: 30, codec: 'png', filePath: path.join(dir, 'c.png'), hasAudio: false },
  ]);
  get().addAssetToTimeline('imgA', 'track-v1', 0);
  get().addAssetToTimeline('imgB', 'track-v1', 2000);
  get().addAssetToTimeline('imgC', 'track-v1', 4000);
  const [cA, cB, cC] = get().clips;

  // Ripple OFF: extending A & B to 3000ms stops A at B (2000ms) and B at C (2000ms) — zero overlap!
  get().selectClipIds([cA.id, cB.id]);
  get().setSelectedClipsDuration(3000, false, 'trim');
  assert.equal(get().clips.find((c) => c.id === cA.id).durationMs, 2000, 'non-ripple multi-select must not overlap next selected clip');
  assert.equal(get().clips.find((c) => c.id === cB.id).durationMs, 2000);

  // Ripple ON: extending A & B to 3000ms shifts B to 3000..6000 and C to 6000..8000!
  get().setSelectedClipsDuration(3000, true, 'trim');
  const afterA = get().clips.find((c) => c.id === cA.id);
  const afterB = get().clips.find((c) => c.id === cB.id);
  const afterC = get().clips.find((c) => c.id === cC.id);
  assert.equal(afterA.timelineStartMs, 0);
  assert.equal(afterA.durationMs, 3000);
  assert.equal(afterB.timelineStartMs, 3000);
  assert.equal(afterB.durationMs, 3000);
  assert.equal(afterC.timelineStartMs, 6000);
  assert.equal(afterC.durationMs, 2000);
});

test('song lines keep held notes, coincident and short captions use a single track', () => {
  const clipId=begin();
  const words=[{word:'साजन',startMs:0,endMs:1360},{word:'आजा',startMs:1360,endMs:5120},
    {word:'one',startMs:5120,endMs:5200,lineStart:true},{word:'two',startMs:5160,endMs:5240,lineStart:true},
    {word:'three',startMs:5160,endMs:5700,lineStart:true}];
  get().setTranscriptBatch([{clipId,words,lyric:true}],'minimal',4);
  for (let i=0;i<2;i++) {
    const cues=lyrics();
    assert.deepEqual(cues.map(c=>c.textStyle.text),['साजन आजा','one','two three']);
    assert.equal(new Set(cues.map(c=>c.trackId)).size,1);
    assert.equal(cues[1].durationMs,40);
    assert.equal(cues[1].textStyle.words[0].endMs,5160);
    get().generateCaptionsFromTranscript();
  }
});

test('a Groq failure is reported instead of silently substituting the local model', async t => {
  t.mock.method(globalThis,'fetch', async () => new Response('quota',{status:429}));
  const res = await api.transcribeWithGroq({ filePath:src, mode:'lyrics', provider:'groq',apiKey:'dummy',sourceDurationMs:1000 });
  assert.equal(res.ok,false);
  assert.match(res.error,/429/);
});

function selectedSongs() {
  begin();
  const base = get().clips[0];
  const first = {...base,id:'first',name:'Song A',kind:'audio',trackId:'track-a1',sourceStartMs:500,durationMs:4000};
  const second = {...base,id:'second',name:'Song B',kind:'audio',trackId:'track-a2',assetId:'song',
    sourceStartMs:2000,durationMs:2000,timelineStartMs:2000,speed:2};
  store.setState({ clips:[base,second,first], assets:[...get().assets,{...get().assets[0],id:'song',filePath:'song.mp3'}],
    selectedClipId:second.id,selectedClipIds:[second.id,first.id] });
  return api.transcriptionTargets(get().clips,get().assets,get().selectedClipIds);
}

test('two selected songs use their own trims and speed, share a matching line and undo together', async t => {
  const targets = selectedSongs();
  assert.deepEqual(api.transcriptionTargets(get().clips,get().assets,[]),[]);
  const calls = [];
  const original = window.shutdacut;
  t.after(() => {window.shutdacut = original;});
  window.shutdacut = { getGroqKey:async () => 'dummy', transcribeGroq:async request => {
    calls.push([request.filePath,request.sourceStartMs,request.sourceDurationMs,request.model]);
    return {ok:true, words: request.filePath === src
      ? [{word:'first',startMs:100,endMs:500},{word:'bridge',startMs:2100,endMs:2500}]
      : [{word:'bridge',startMs:200,endMs:1000},{word:'last',startMs:3000,endMs:3800}]};
  }};
  const result = await api.executeMcpMethod('transcribe_and_caption',{provider:'groq',mode:'lyrics'});
  assert.deepEqual(calls,[[src,500,4000,'whisper-large-v3'],['song.mp3',2000,4000,'whisper-large-v3']]);
  assert.equal(result.data.processed,2);
  assert.equal(result.data.captionCount,3);
  assert.deepEqual(get().transcriptWords.map(w=>w.startMs),[100,2100,2100,3500]);
  assert.equal(get().clips.find(c=>c.captionOriginalText==='last').captionSourceId,'second');
  get().undo();
  assert.equal(get().transcriptWords.length,0);
  assert.equal(get().clips.length,3);
  assert.deepEqual(get().selectedClipIds,targets.map(t=>t.clip.id).reverse());
});

test('different simultaneous lines occupy separate rows and stop at the source boundary', () => {
  selectedSongs();
  get().setTranscriptBatch([
    {clipId:'first', words:[{word:'A',startMs:4400,endMs:4500}]},
    {clipId:'second', words:[{word:'B',startMs:5800,endMs:6000}]},
  ], 'hormozi', 4);
  const cues = get().clips.filter(c=>c.captionSourceId);
  assert.equal(cues.length,2);
  assert.notEqual(cues[0].textStyle.yPos,cues[1].textStyle.yPos);
  assert.notEqual(cues[0].trackId,cues[1].trackId);
  assert.ok(cues.every(c=>c.timelineStartMs+c.durationMs===4000));
});

test('partial transcription keeps prior captions for a failed clip and ignores stale results', async t => {
  const targets = selectedSongs();
  speak('first','old');
  const original = window.shutdacut;
  t.after(() => {window.shutdacut = original;});
  window.shutdacut = {transcribeGroq:async ({filePath}) => {
    if (filePath === src) throw new Error('quota');
    return {ok:true,words:[{word:'new',startMs:100,endMs:500}]};
  }};
  const result = await api.transcribeSelection(targets,{provider:'groq'},'minimal',4);
  assert.equal(result.processed,1);
  assert.match(result.issues[0],/Song A.*quota/);
  assert.deepEqual(get().transcriptWords.map(w=>w.word),['old','new']);
  window.shutdacut.transcribeGroq = async () => {
    store.setState({clips:get().clips.map(c=>c.id==='second'?{...c,sourceStartMs:1000}:c)});
    return {ok:true,words:[{word:'stale',startMs:100,endMs:500}]};
  };
  const stale = await api.transcribeSelection(targets.slice(1),{provider:'groq'},'minimal',4);
  assert.equal(stale.processed,0);
  assert.deepEqual(get().transcriptWords.map(w=>w.word),['old','new']);
});

test('MCP add_clip_to_timeline and edit_clip do not double-divide durationMs when speed != 1 and support up to 8x', async () => {
  begin();
  get().clearTimeline();
  // 3816ms source span at 0.65x should be Math.round(3816 / 0.65) = 5871ms (NOT 9032ms!)
  const added = await api.executeMcpMethod('add_clip_to_timeline', {
    assetId: 'media',
    trackId: 'track-v1',
    startMs: 0,
    sourceInMs: 1000,
    sourceOutMs: 4816,
    speed: 0.65,
    summaryOnly: true,
  });
  assert.equal(added.data.assets, undefined);
  assert.equal(added.data.clip.speed, 0.65);
  assert.equal(added.data.clip.sourceStartMs, 1000);
  assert.equal(added.data.clip.durationMs, Math.round(3816 / 0.65));

  // edit_clip with explicit sourceInMs + sourceOutMs + speed also avoids double-division
  const edited = await api.executeMcpMethod('edit_clip', {
    clipId: added.data.clipId,
    sourceInMs: 500,
    sourceOutMs: 3500,
    speed: 0.5,
    summaryOnly: true,
  });
  assert.equal(edited.data.clip.durationMs, 6000);

  // speed-only edit without durationMs still retimes cleanly and supports >4x up to 8x
  await api.executeMcpMethod('edit_clip', { clipId: added.data.clipId, speed: 6, summaryOnly: true });
  const fast = get().clips.find((c) => c.id === added.data.clipId);
  assert.equal(fast.speed, 6);
  assert.equal(fast.durationMs, 500);
});

test('MCP batch_add_clips, batch_apply_color_and_fx, and batch_apply_transition are atomic and compact', async () => {
  begin();
  get().clearTimeline();
  const undoBefore = get().undoStack.length;

  const batchAdd = await api.executeMcpMethod('batch_add_clips', {
    clips: Array.from({ length: 12 }, (_, i) => ({
      assetId: 'media',
      trackId: 'track-v1',
      sourceInMs: i * 200,
      sourceOutMs: i * 200 + 1000,
      speed: 0.5,
    })),
  });
  assert.equal(batchAdd.data.addedCount, 12);
  assert.equal(batchAdd.data.timeline, undefined);
  assert.equal(batchAdd.data.clips[0].durationMs, 2000);
  assert.equal(batchAdd.data.clips[1].startMs, 2000);
  assert.equal(get().undoStack.length, undoBefore + 1);

  // Batch grade all clips on track-v1 with highlights, shadows, tint, fadedFilm, vibrance, sharpen, 3-way wheels & builtin LUT
  const graded = await api.executeMcpMethod('batch_apply_color_and_fx', {
    trackId: 'track-v1',
    color: {
      highlights: -0.25,
      shadows: 0.2,
      tint: -0.18,
      fadedFilm: 0.15,
      vibrance: 0.22,
      sharpen: 0.3,
      liftB: 0.08,
      gammaG: -0.05,
      gainR: 0.1,
      lutPath: 'builtin://lut/eterna_soft_35',
    },
    videoFx: { filmGrain: 0.2 },
  });
  assert.equal(graded.data.updatedCount, 12);
  assert.equal(graded.data.timeline, undefined);
  const c0 = get().clips[0];
  assert.equal(c0.color.highlights, -0.25);
  assert.equal(c0.color.tint, -0.18);
  assert.equal(c0.color.fadedFilm, 0.15);
  assert.equal(c0.color.liftB, 0.08);
  assert.equal(c0.color.lutPath, 'builtin://lut/eterna_soft_35');
  assert.equal(c0.color.lutName, 'Eterna Soft 35');
  assert.equal(c0.videoFx.filmGrain, 0.2);

  // Batch transitions on track-v1 skipping first clip
  const trans = await api.executeMcpMethod('batch_apply_transition', {
    trackId: 'track-v1',
    type: 'film_dissolve',
    durationMs: 400,
    skipFirst: true,
  });
  assert.equal(trans.data.updatedCount, 11);
  assert.equal(get().clips[0].transitionIn, undefined);
  assert.equal(get().clips[1].transitionIn.type, 'film_dissolve');
  assert.equal(get().clips[1].transitionIn.durationMs, 400);

  // Single undo reverts all 11 transitions at once
  get().undo();
  assert.equal(get().clips[1].transitionIn, undefined);
});

test('MCP adjustment layer trackId, filtered get_timeline_state, custom LUT, keyframes, audio crossfade, master audio, titles, markers, and clear/rename', async () => {
  const clipId = begin();

  // Filtered get_timeline_state omits assets[]
  const lightState = await api.executeMcpMethod('get_timeline_state', { includeAssets: false, trackId: 'track-v1' });
  assert.equal(lightState.data.assets, undefined);
  assert.equal(lightState.data.clips.length, 1);

  // Adjustment layer on explicit trackId
  const adj = await api.executeMcpMethod('apply_color_and_fx', {
    createAdjustmentLayer: true,
    trackId: 'track-v2',
    startMs: 0,
    durationMs: 8000,
    color: { tint: -0.12, fadedFilm: 0.2 },
    summaryOnly: true,
  });
  assert.equal(adj.data.trackId, 'track-v2');
  assert.equal(get().clips.find((c) => c.id === adj.data.clipId).kind, 'adjustment');

  // Keyframes (multi-property Ken Burns + opacity)
  const kf = await api.executeMcpMethod('set_keyframes', {
    clipId,
    keyframes: {
      scale: [
        { timeMs: 0, value: 1.0, easing: 'easeInOut' },
        { timeMs: 8000, value: 1.15, easing: 'easeOut' },
      ],
      opacity: [
        { timeMs: 0, value: 0, easing: 'linear' },
        { timeMs: 1000, value: 1, easing: 'linear' },
      ],
    },
  });
  assert.equal(kf.data.updatedCount, 1);
  assert.equal(get().clips.find((c) => c.id === clipId).keyframes.scale.length, 2);

  // Custom speed curve points + full transform crop/flip/borderRadius + audioFx
  await api.executeMcpMethod('edit_clip', {
    clipId,
    speedCurve: 'custom',
    speedCurvePoints: [[0, 2.5], [0.4, 2.5], [0.5, 0.5], [1, 0.5]],
    transform: { cropTop: 0.1, cropBottom: 0.1, borderRadius: 24, flipH: true, blendMode: 'screen' },
    audioFx: { eqBass: 3, eqMid: -2, eqTreble: 2, compressor: true, denoiseStrength: 0.4, pan: -0.2 },
    summaryOnly: true,
  });
  const updatedClip = get().clips.find((c) => c.id === clipId);
  assert.equal(updatedClip.speedCurve, 'custom');
  assert.equal(updatedClip.speedCurvePoints.length, 4);
  assert.equal(updatedClip.transform.cropTop, 0.1);
  assert.equal(updatedClip.transform.borderRadius, 24);
  assert.equal(updatedClip.transform.flipH, true);
  assert.equal(updatedClip.transform.blendMode, 'screen');
  assert.equal(updatedClip.audioFx.compressor, true);
  assert.equal(updatedClip.audioFx.eqBass, 3);
  // Verify custom curve maps source progress monotonically 0 -> 1
  assert.equal(api.sourceOffsetMs(updatedClip, 0), 0);
  assert.ok(Math.abs(api.sourceOffsetMs(updatedClip, updatedClip.durationMs) - updatedClip.durationMs * updatedClip.speed) < 0.01);

  // Equal-power audio crossfade between two music clips
  get().addAssets([
    { id: 'song1', kind: 'audio', name: 'Song 1', durationMs: 10000, width: 0, height: 0, fps: 0, codec: 'aac', filePath: path.join(dir, 's1.mp3'), hasAudio: true },
    { id: 'song2', kind: 'audio', name: 'Song 2', durationMs: 10000, width: 0, height: 0, fps: 0, codec: 'aac', filePath: path.join(dir, 's2.mp3'), hasAudio: true },
  ]);
  const addedAudio = await api.executeMcpMethod('batch_add_clips', {
    clips: [
      { assetId: 'song1', trackId: 'track-a2', startMs: 0, durationMs: 6000 },
      { assetId: 'song2', trackId: 'track-a2', startMs: 6000, durationMs: 6000 },
    ],
  });
  const xfade = await api.executeMcpMethod('apply_audio_crossfade', {
    outClipId: addedAudio.data.clips[0].id,
    inClipId: addedAudio.data.clips[1].id,
    durationMs: 2000,
  });
  assert.ok(xfade.data.crossfade);
  assert.equal(xfade.data.crossfade.durationMs, 2000);
  assert.equal(get().clips.find((c) => c.id === addedAudio.data.clips[1].id).timelineStartMs, 4000);

  // Master audio + track update
  const master = await api.executeMcpMethod('set_master_audio', {
    normalizeLufs: true,
    targetLufs: -14,
    eqSubBass: 2,
    eqPresence: 1.5,
    eqAir: 2.5,
  });
  assert.equal(master.data.masterAudio.normalizeLufs, true);
  assert.equal(master.data.masterAudio.eqAir, 2.5);

  const tr = await api.executeMcpMethod('update_track', { trackId: 'track-a2', volume: 0.75, autoDuck: true, duckAmountDb: -12 });
  assert.equal(tr.data.track.volume, 0.75);
  assert.equal(tr.data.track.autoDuck, true);

  // Title styling overrides
  const titled = await api.executeMcpMethod('add_title', {
    text: 'SHUBAM & PRIYA',
    preset: 'cinema',
    startMs: 1000,
    durationMs: 3000,
    fontSize: 84,
    yPos: 0.5,
    color: '#FFF7E8',
    accentColor: '#D4AF37',
    fontFamily: 'Playfair Display',
    motionInMs: 650,
    motionOutMs: 500,
    summaryOnly: true,
  });
  assert.equal(titled.data.clip.textStyle.fontSize, 84);
  assert.equal(titled.data.clip.textStyle.yPos, 0.5);
  assert.equal(titled.data.clip.textStyle.accentColor, '#D4AF37');
  assert.equal(titled.data.clip.textStyle.motionInMs, 650);

  // Markers batch add, filtered clear, delete
  await api.executeMcpMethod('add_marker', {
    markers: [
      { timeMs: 0, label: 'Act I: Teaser', color: '#F28C28' },
      { timeMs: 2500, label: 'Beat 1', color: '#22C55E' },
      { timeMs: 5000, label: 'Act II: Entry', color: '#F28C28' },
    ],
  });
  assert.equal(get().markers.length, 3);
  const clearedBeats = await api.executeMcpMethod('clear_markers', { color: '#22C55E' });
  assert.equal(clearedBeats.data.removedCount, 1);
  assert.equal(get().markers.length, 2);
  await api.executeMcpMethod('delete_markers', { markerIds: [get().markers[0].id] });
  assert.equal(get().markers.length, 1);

  // list_luts & create_custom_lut
  const luts = await api.executeMcpMethod('list_luts', { category: 'film' });
  assert.ok(luts.data.builtinCount >= 3);
  const savedBridge = window.shutdacut;
  window.shutdacut = {
    saveCustomCubeLut: async ({ name, cubeText }) => {
      const fp = path.join(dir, `${name.replace(/\s+/g, '_')}.cube`);
      fs.writeFileSync(fp, cubeText, 'utf8');
      return { ok: true, filePath: fp, name };
    },
  };
  try {
    const customLut = await api.executeMcpMethod('create_custom_lut', {
      name: 'Wedding Skin Guard',
      recipe: { toe: 0.03, skinProtect: 0.85, hueShift: { green: 14 }, hueSat: { green: 0.7 } },
      size: 17,
      clipId,
    });
    assert.ok(fs.existsSync(customLut.data.lutPath));
    assert.match(fs.readFileSync(customLut.data.lutPath, 'utf8'), /LUT_3D_SIZE 17/);
    assert.equal(get().clips.find((c) => c.id === clipId).color.lutPath, customLut.data.lutPath);
  } finally {
    window.shutdacut = savedBridge;
  }

  // rename_project & clear_timeline (keeps Media Pool assets)
  await api.executeMcpMethod('rename_project', { name: 'Reception Master Cut' });
  assert.equal(get().projectName, 'Reception Master Cut');
  const cleared = await api.executeMcpMethod('clear_timeline', { clearMarkers: true });
  assert.ok(cleared.data.removedClips > 0);
  assert.equal(get().clips.length, 0);
  assert.equal(get().markers.length, 0);
  assert.ok(get().assets.length > 0);
});

test('extractMediaFrames generates labeled contact sheet and individual frames from video', async () => {
  const sheet = await api.extractMediaFrames({
    filePath: src,
    mode: 'contact_sheet',
    count: 4,
    cols: 2,
    tileWidth: 200,
    detectScenes: true,
    saveToDisk: true,
    saveDir: dir,
  });
  assert.equal(sheet.ok, true, sheet.error);
  assert.equal(sheet.frameTimestampsMs.length, 4);
  assert.ok(sheet.contactSheetBase64 && sheet.contactSheetBase64.length > 1000);
  assert.ok(sheet.savedPath && fs.existsSync(sheet.savedPath));
  assert.ok(Array.isArray(sheet.sceneChangeMs));

  const frames = await api.extractMediaFrames({
    filePath: src,
    mode: 'frames',
    timestampsMs: [200, 1500],
    tileWidth: 200,
  });
  assert.equal(frames.ok, true, frames.error);
  assert.equal(frames.frames.length, 2);
  const jpgBytes = Buffer.from(frames.frames[0].base64, 'base64');
  assert.ok(jpgBytes.length > 100 && jpgBytes[0] === 0xff && jpgBytes[1] === 0xd8);
});

test('V2 typography: independent subtitle font, universal subtitle auto-fit, feathered scrim, lt_doc_gold left anchor + xPos, and list_fonts', async () => {
  begin();
  // 1. Add wedding_romance with independent script headline + serif subtitle + feathered scrim + shadow aliases
  const rom = await api.executeMcpMethod('add_title', {
    templateId: 'wedding_romance',
    text: 'Shubam & Priya',
    subtitle: 'FOREVER BEGINS · THANK YOU FOR CELEBRATING WITH US TONIGHT UNDER THE STARS',
    fontFamily: 'Great Vibes',
    fontSize: 84,
    uppercase: false,
    subtitleFontFamily: 'Marcellus SC',
    subtitleFontSize: 28,
    subtitleLetterSpacing: 0.28,
    subtitleColor: '#F5E6C8',
    subtitleUppercase: true,
    maxWidth: 0.88,
    yPos: 0.82,
    textShadowBlur: 14,
    textShadowOpacity: 0.72,
    backdropScrim: 'bottom_soft',
    backdropScrimOpacity: 0.52,
    summaryOnly: true,
  });
  const romClip = get().clips.find((c) => c.id === rom.data.clipId);
  assert.equal(romClip.textStyle.fontFamily, 'Great Vibes');
  assert.equal(romClip.textStyle.subtitleFontFamily, 'Marcellus SC');
  assert.equal(romClip.textStyle.subtitleUppercase, true);
  assert.equal(romClip.textStyle.shadowBlur, 14);
  assert.equal(romClip.textStyle.shadowOpacity, 0.72);
  assert.equal(romClip.textStyle.backdropScrim, 'bottom_soft');

  // Verify titleRenderer draws with both fonts, invokes feathered gradient scrim, and clamps subtitle width <= 0.88 * 1920
  const usedFonts = [];
  const usedFills = [];
  let linearGrads = 0;
  let maxSubSpanPx = 0;
  const makeMockCtx = () => {
    let curFont = '';
    let curFill = '';
    const ctx = {
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      scale() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      arcTo() {},
      closePath() {},
      rect() {},
      clip() {},
      fill() {},
      stroke() {},
      fillRect() {},
      strokeText() {},
      createLinearGradient() {
        linearGrads++;
        return { addColorStop() {} };
      },
      createRadialGradient() {
        return { addColorStop() {} };
      },
      get font() { return curFont; },
      set font(v) { curFont = v; usedFonts.push(v); },
      get fillStyle() { return curFill; },
      set fillStyle(v) { curFill = v; },
      measureText(txt) {
        const m = curFont.match(/(\d+(?:\.\d+)?)px/);
        const sz = m ? Number(m[1]) : 24;
        return { width: txt.length * sz * 0.65 };
      },
      fillText(txt, x) {
        usedFills.push({ txt, x, font: curFont, fill: curFill });
        if (curFont.includes('Marcellus SC')) {
          maxSubSpanPx = Math.max(maxSubSpanPx, Math.abs(x) * 2);
        }
      },
    };
    return ctx;
  };
  api.drawTitleClip(makeMockCtx(), 1920, 1080, romClip, romClip.timelineStartMs + 1500);
  assert.ok(usedFonts.some((f) => f.includes('Great Vibes')), 'headline should use Great Vibes');
  assert.ok(usedFonts.some((f) => f.includes('Marcellus SC')), 'subtitle should use Marcellus SC');
  assert.ok(linearGrads >= 2, 'bottom_soft scrim should create a linear gradient');
  assert.ok(maxSubSpanPx <= 1920 * 0.9, `subtitle should stay within canvas safe margin, got ${maxSubSpanPx}`);

  // 2. lt_doc_gold defaults to 8% left safe margin (-0.84) and stays anchored regardless of letterSpacing
  const lt = await api.executeMcpMethod('add_title', {
    templateId: 'lt_doc_gold',
    text: 'SHUBAM & PRIYA',
    subtitle: 'RECEPTION · GRAND ENTRY',
    letterSpacing: 0.06,
    summaryOnly: true,
  });
  const ltClip = get().clips.find((c) => c.id === lt.data.clipId);
  assert.equal(ltClip.transform.x, -0.84);
  const captureTranslateX = (clip) => {
    const xs = [];
    const ctx = makeMockCtx();
    ctx.translate = (x) => xs.push(x);
    api.drawTitleClip(ctx, 1920, 1080, clip, clip.timelineStartMs + 1500);
    return xs[0];
  };
  const xNarrow = captureTranslateX(ltClip);
  await api.executeMcpMethod('edit_clip', { clipId: ltClip.id, letterSpacing: 0.35, summaryOnly: true });
  const xWide = captureTranslateX(get().clips.find((c) => c.id === ltClip.id));
  assert.ok(Math.abs(xNarrow - 1920 * 0.08) < 1, `expected 8% left margin, got ${xNarrow}`);
  assert.equal(xNarrow, xWide, 'left anchor must not drift when letterSpacing changes');

  // xPos override moves horizontal anchor cleanly
  await api.executeMcpMethod('edit_clip', { clipId: ltClip.id, xPos: 0.12, transform: { x: 0 }, summaryOnly: true });
  const xCustom = captureTranslateX(get().clips.find((c) => c.id === ltClip.id));
  assert.ok(Math.abs(xCustom - 1920 * 0.12) < 1, `expected xPos 0.12, got ${xCustom}`);

  // 3. list_fonts returns bundled fonts (and respects query filter)
  const fonts = await api.executeMcpMethod('list_fonts', { query: 'grotesk' });
  assert.ok(fonts.data.bundled.includes('Space Grotesk'));
});

test('Native D3D11 GPU renderer handles split-screen borderWidth + faceCropBias without Vulkan fallback', async () => {
  const p = project();
  p.clips[0].transform = {
    ...p.clips[0].transform,
    x: -0.5,
    boxScaleX: 0.5,
    boxScaleY: 1,
    borderWidth: 4,
    borderColor: '#D4AF37',
    faceCropBias: 0.18,
  };
  const outMp4 = path.join(dir, 'gpu-split-test.mp4');
  const engines = [];
  const res = await api.runProjectExport(
    p,
    { ...opts, encoder: 'auto', outputPath: outMp4 },
    (ev) => { if (ev.engineLabel) engines.push(ev.engineLabel); }
  );
  assert.ok(res.ok, res.error);
  assert.ok(fs.existsSync(outMp4) && fs.statSync(outMp4).size > 1000);
  // On machines with NVENC + shutdacut-gpu-render.exe, verify it stayed on Hardware GPU (never fell back to Vulkan+NVENC!)
  const caps = await api.detectCapabilities();
  if (caps.nvencAvailable) {
    assert.ok(engines.includes('Hardware GPU'), `expected Hardware GPU, got: ${JSON.stringify(engines)}`);
    assert.ok(!engines.includes('Vulkan+NVENC'), `unexpected Vulkan fallback: ${JSON.stringify(engines)}`);
  }
});

test('.sdctitle Zero-Skip RGBA RLE round-trip, static-hold compaction & Native D3D11 GPU overlay render', async () => {
  // 1. Pure RLE round-trip with >32768 transparent pixel run + opaque pixels + trailing transparency
  const pxCount = 40000;
  const rgba = new Uint8Array(pxCount * 4);
  // Leave first 35000 pixels transparent (tests multi-packet >32768 zero run!)
  for (let i = 35000; i < 35250; i++) {
    rgba[i * 4 + 0] = (i * 7) & 255;
    rgba[i * 4 + 1] = (i * 13) & 255;
    rgba[i * 4 + 2] = (i * 29) & 255;
    rgba[i * 4 + 3] = 255;
  }
  const comp = api.encodeRgbaZeroRle(rgba);
  assert.ok(comp.length < 2500, `expected high RLE compression (<2500 B), got ${comp.length}`);
  const decoded = new Uint8Array(pxCount * 4);
  assert.equal(api.decodeRgbaZeroRle(comp, pxCount, decoded), true);
  assert.deepEqual(decoded, rgba);

  // 2. Write a compact .sdctitle session (empty intro + 60-frame static gold banner hold + empty outro)
  const started = api.beginTitleOverlayEncode({
    clipId: 'title-sdct-test',
    width: 320,
    height: 180,
    fps: 30,
    format: 'sdctitle',
  });
  assert.equal(started.ok, true, started.error);
  assert.ok(started.filePath.endsWith('.sdctitle'));

  // Empty intro frames (coalesced into 1 entry!)
  await api.writeTitleOverlayFrame({ sessionId: started.sessionId, rgba: new Uint8Array(0), repeat: 5, x: 0, y: 0, w: 0, h: 0 });
  await api.writeTitleOverlayFrame({ sessionId: started.sessionId, rgba: new Uint8Array(0), repeat: 5, x: 0, y: 0, w: 0, h: 0 });
  // Cropped 120x24 gold banner repeated 50 frames as ONE static hold entry
  const cropW = 120, cropH = 24;
  const banner = new Uint8Array(cropW * cropH * 4);
  for (let p = 0; p < cropW * cropH; p++) {
    banner[p * 4 + 0] = 242;
    banner[p * 4 + 1] = 180;
    banner[p * 4 + 2] = 60;
    banner[p * 4 + 3] = 255;
  }
  const wr = await api.writeTitleOverlayFrame({
    sessionId: started.sessionId,
    rgba: banner,
    repeat: 50,
    x: 100,
    y: 78,
    w: cropW,
    h: cropH,
  });
  assert.equal(wr.ok, true, wr.error);
  const finished = await api.endTitleOverlayEncode({ sessionId: started.sessionId });
  assert.equal(finished.ok, true, finished.error);
  assert.equal(api.isSdctitleFile(finished.filePath), true);
  // 60 full 320x180 RGBA frames uncompressed = 13.8 MB; .sdctitle should be < 20 KB!
  const fileSize = fs.statSync(finished.filePath).size;
  assert.ok(fileSize < 20_000, `expected compact .sdctitle (<20KB), got ${fileSize}`);

  // 3. Real Native D3D11 Hardware GPU render with .sdctitle overlay (zero FFmpeg title pipe!)
  const p = project();
  p.tracks.push({ id: 'track-t1', name: 'T1', type: 'text', muted: false, solo: false, locked: false, hidden: false, volume: 1 });
  p.clips.push({
    id: 'title-sdct-test',
    trackId: 'track-t1',
    assetId: null,
    kind: 'text',
    name: 'Gold Title',
    timelineStartMs: 0,
    durationMs: 2000,
    sourceStartMs: 0,
    sourceDurationMs: 2000,
    speed: 1,
    volume: 1,
    muted: false,
    fadeInMs: 0,
    fadeOutMs: 0,
    voiceEnhance: false,
    audioFx: { pan: 0, eqBass: 0, eqMid: 0, eqTreble: 0, denoiseStrength: 0, compressor: false },
    transform: { ...p.clips[0].transform },
    color: { ...p.clips[0].color },
    textStyle: {
      text: 'Gold Title',
      titleTemplate: 'wedding_romance',
      fontSize: 48,
      color: '#FFFFFF',
      bgColor: 'transparent',
      accentColor: '#F28C28',
      preset: 'clean',
      yPos: 0.5,
      uppercase: false,
      bold: true,
      align: 'center',
    },
  });

  const caps = await api.detectCapabilities();
  const nativeOk = await api.canUseNativeGpuExport(p, { ...opts, encoder: 'auto' });
  if (caps.nvencAvailable) {
    assert.equal(nativeOk, true, 'canUseNativeGpuExport should be true for project with motion title');
  }

  const outMp4 = path.join(dir, 'gpu-sdctitle-test.mp4');
  const engines = [];
  const res = await api.runProjectExport(
    p,
    { ...opts, encoder: 'auto', outputPath: outMp4, titleOverlayPaths: { 'title-sdct-test': finished.filePath } },
    (ev) => { if (ev.engineLabel) engines.push(ev.engineLabel); }
  );
  api.cleanupTitleOverlays([finished.filePath]);
  assert.ok(res.ok, res.error);
  assert.ok(fs.existsSync(outMp4) && fs.statSync(outMp4).size > 1000);
  if (caps.nvencAvailable) {
    assert.ok(engines.includes('Hardware GPU'), `expected Hardware GPU for .sdctitle render, got: ${JSON.stringify(engines)}`);
    assert.ok(!engines.includes('Vulkan+NVENC'), `unexpected Vulkan fallback: ${JSON.stringify(engines)}`);
  }
});

test('Slow preview frames keep both music tracks continuous, with explicit seeks and loops still immediate', () => {
  const clock = new api.PreviewTransport();
  const tracks = [0, 82935].map(start => ({
    start, follower: new api.AudioFollower(), seeks: 0, time: (99641 - start) / 1000,
    get currentTime() { return this.time; }, set currentTime(v) { this.time = v; this.seeks++; },
    paused: false, playbackRate: 1, readyState: 4, duration: 150,
  }));
  let t = 99641, now = 0;
  function frame(dt, loop) {
    now += dt;
    const step = clock.advance(now, t, 1, 179175, loop);
    t = step.time;
    for (const track of tracks) {
      track.time += dt / 1000 * track.playbackRate;
      track.follower.drive(track, (t - track.start) / 1000, 1, now, step.jump);
      assert.equal(track.playbackRate, 1);
    }
  }
  frame(0);
  for (let i = 1; i <= 160; i++) frame(i % 20 === 0 ? 245 : 16);
  assert.equal(t, 99641 + 4392);
  assert.deepEqual(tracks.map(x => x.seeks), [0, 0]);
  t = 89000;
  frame(16);
  assert.deepEqual(tracks.map(x => x.seeks), [1, 1]);
  frame(1050, [88000, 90000]);
  assert.equal(t, 88050);
  assert.deepEqual(tracks.map(x => x.seeks), [2, 2]);
  clock.reset();
  assert.equal(clock.advance(now + 10000, t, 1, 179175).time, t);
  assert.equal(clock.advance(now + 10001, 100, -1, 200, [50, 150]).time, 100);
  assert.equal(clock.advance(now + 10065, 100, -1, 200, [50, 150]).time, 136);
});

test('Slow decoder startup is allowed to finish and repeated corrections are bounded', () => {
  const follower = new api.AudioFollower();
  let seeks = 0;
  const audio = { paused: true, seeking: false, readyState: 2, playbackRate: 1, duration: 120,
    get currentTime() { return 0; }, set currentTime(v) { this.seeking = true; seeks++; },
    async play() { this.paused = false; },
  };
  follower.drive(audio, 20, 1, 0, false);
  follower.drive(audio, 20.3, 1, 300, false);
  audio.seeking = false;
  follower.drive(audio, 20.4, 1, 400, false);
  assert.equal(audio.paused, false);
  for (let now = 420; now < 1200; now += 20) follower.drive(audio, 20 + now / 1000, 1, now, false);
  assert.equal(seeks, 1);
  follower.drive(audio, 21.3, 1, 1300, false);
  assert.equal(seeks, 2);
});

test('Beat detection reads beyond three minutes and respects trims', async () => {
  const wav = path.join(dir, 'late-beats.wav');
  execFileSync(require('ffmpeg-static'), ['-v','error','-f','lavfi','-i',
    'aevalsrc=if(lt(mod(t\\,0.5)\\,0.05)\\,0.75*sin(2*PI*100*t)\\,0):s=8000:d=184', wav]);
  const full = await api.detectAudioBeats({ filePath: wav, durationSec: 184 });
  assert.equal(full.ok, true, full.error);
  assert.equal(full.bpm, 120);
  assert.ok(full.beatTimesMs.at(-1) > 183000);
  const slice = await api.detectAudioBeats({ filePath: wav, startSec: 181, durationSec: 1.2 });
  assert.deepEqual(slice.beatTimesMs, [500, 1000]);
});

test('Beat refresh preserves green chapters, other clips and maps a speed ramp in both entry points', async () => {
  const id = begin();
  const clip = { ...get().clips[0], speedCurve: 'hero', sourceStartMs: 1000, timelineStartMs: 600, durationMs: 4000 };
  const markers = [{ id: 'green', label: 'Chapter', color: '#22C55E', timeMs: 0 },
    { id: 'beat-other', beatSourceId: 'elsewhere', label: 'Other', color: '#22C55E', timeMs: 25 }];
  store.setState({ clips: [clip], markers });
  const prev = window.shutdacut;
  window.shutdacut = {
    detectBeats: async () => ({ ok: true, bpm: 120, beatTimesMs: [1000, 2000, 4300] }),
    detectSilence: async () => ({ ranges: [{ startMs: 500, endMs: 2000 }, {startMs: 6000, endMs: 7000}] }),
  };
  try {
    assert.equal(await get().detectBeatsOnClip('missing'), 0);
    assert.equal(await get().detectBeatsOnClip(id), 2);
    assert.equal(await get().detectBeatsOnClip(id), 2);
    assert.deepEqual(get().markers.slice(0, 2), markers);
    const expected = [1000, 2000].map(t => Math.round(600 + api.timelineOffsetMs(clip, t)));
    assert.deepEqual(get().markers.slice(2).map(m => m.timeMs), expected);
    const { data } = await api.executeMcpMethod('analyze_audio', {clipId: id});
    assert.deepEqual(data.beatTimesMs, expected);
    assert.deepEqual(data.silenceRanges, [{startMs: 600, endMs: expected[0]}]);
    const pending = get().detectBeatsOnClip(id);
    get().updateClip(id, { timelineStartMs: 850 });
    assert.equal(await pending, 0);
  } finally { window.shutdacut = prev; }
});

test('Extracted audio inherits ramp, volume automation and pitch settings, and respects locks', () => {
  const id = begin();
  const patch = { speedCurve:'custom', speedCurvePoints:[[0,1],[1,2]], curveWindow:[0.2,0.9],
    pitchLock:false, keyframes:{volume:[{timeMs:0,value:0.4}] } };
  get().updateClip(id, patch);
  get().toggleTrackFlag('track-v1','locked');
  assert.equal(get().extractAudioFromClips([id]), 0);
  get().toggleTrackFlag('track-v1','locked');
  assert.equal(get().extractAudioFromClips([id]), 1);
  const audio = get().clips.find(c => c.kind === 'audio');
  for (const key of Object.keys(patch)) assert.deepEqual(audio[key],patch[key]);
  assert.equal(get().extractAudioFromClips([id]), 0);
  get().undo();
  assert.equal(get().clips.length,1);
});

test('Sync moves captions, words, linked clips and beats together and rejects conflicts', () => {
  const word = { startMs: 4200, endMs: 4650, clipId: 'a' };
  const state = { tracks: [], clips: [
    {id:'a', timelineStartMs:4000, groupId:'g', kind:'audio'},
    {id:'v', timelineStartMs:3950, groupId:'g', trackId:'v1', durationMs:3000},
    {id:'cap', timelineStartMs:4200, captionSourceId:'a', trackId:'t1', durationMs:500, textStyle:{words:[word]}},
    {id:'ref', timelineStartMs:0, kind:'audio'}],
    transcriptWords:[word], markers:[{beatSourceId:'a',timeMs:4250},{timeMs:600}] };
  const starts = new Map([['a',-250],['ref',0]]);
  const moved = api.planSyncPlacement(state,starts);
  assert.deepEqual(moved.clips.map(c => c.timelineStartMs), [50,0,250,300]);
  assert.equal(moved.clips[2].textStyle.words[0].startMs,250);
  assert.equal(moved.transcriptWords[0].endMs,700);
  assert.deepEqual(moved.markers.map(m => m.timeMs),[300,600]);
  assert.throws(()=>api.planSyncPlacement(state,new Map([...starts,['v',1000]])), /Ungroup/);
  state.tracks.push({id:'t1',locked:true});
  assert.throws(()=>api.planSyncPlacement(state,starts), /locked/);
});

test('Crossfade planning validates audible overlap before editing and respects solo', async () => {
  begin();
  const a = {...get().clips[0], id:'left',kind:'audio',trackId:'track-a2',muted:false};
  const b = {...a,id:'right',timelineStartMs:8000,muted:true};
  store.setState({clips:[a,b]});
  const args = {outClipId:a.id, inClipId:b.id, durationMs:1000};
  await assert.rejects(api.executeMcpMethod('apply_audio_crossfade',args), /audible/);
  assert.equal(get().clips[1].timelineStartMs,8000);
  get().updateClip(b.id,{muted:false});
  const { data } = await api.executeMcpMethod('apply_audio_crossfade',args);
  assert.equal(data.crossfade.durationMs,1000);
  const gains = [a,b].map(c => api.evaluateAudioCrossfadeGain(c.id,7500,[data.crossfade]));
  assert.ok(Math.abs(gains[0]**2 + gains[1]**2 - 1) < 1e-6);
  get().toggleTrackFlag('track-a1','solo');
  assert.equal(api.detectAudioCrossfades(get().clips,get().tracks).length,0);
});

test('Audit Phase A-D store invariants: aspect/history/undo, safe paste, deleted-track drop, 4_grid scale=1, silence cuts', () => {
  const id = begin();
  const origW = get().nativeWidth;
  const origH = get().nativeHeight;
  // 1. setAspectRatio updates nativeWidth/nativeHeight and pushes undo
  get().setAspectRatio('9:16');
  assert.equal(get().nativeWidth, 1080);
  assert.equal(get().nativeHeight, 1920);
  get().undo();
  assert.equal(get().aspectRatio, '16:9');
  assert.equal(get().nativeWidth, origW);
  assert.equal(get().nativeHeight, origH);

  // 2. masterAudio and fps survive undo/redo via HistorySnapshot
  get().updateMasterAudio({ normalizeLufs: true, targetLufs: -12 }, true);
  assert.equal(get().masterAudio.targetLufs, -12);
  get().undo();
  assert.equal(get().masterAudio.normalizeLufs, false);
  assert.equal(get().masterAudio.targetLufs, -14);

  // 3. 4_grid uses scale=1 (no 0.25x GPU double-scale) and smartReframe clears boxScaleX/Y
  get().selectClip(id);
  get().applySplitScreenLayout('4_grid');
  const gridded = get().clips.find((c) => c.id === id);
  assert.equal(gridded.transform.scale, 1);
  assert.equal(gridded.transform.boxScaleX, 0.5);
  assert.equal(gridded.transform.boxScaleY, 0.5);
  get().smartReframeProject('9:16', false);
  const reframed = get().clips.find((c) => c.id === id);
  assert.equal(reframed.transform.boxScaleX, undefined);
  assert.equal(reframed.transform.boxScaleY, undefined);

  // 4. applySilenceCutsToClip strips transitionIn on tail segments and clamps fades/keyframes
  get().updateClip(id, {
    timelineStartMs: 0,
    durationMs: 4000,
    sourceStartMs: 0,
    sourceDurationMs: 4000,
    transitionIn: { type: 'dissolve', durationMs: 500 },
    fadeInMs: 400,
    fadeOutMs: 400,
  });
  const removed = get().applySilenceCutsToClip(id, [{ startMs: 1200, endMs: 2200 }]);
  assert.ok(removed >= 900, `expected >=900ms silence cut, got ${removed}`);
  const segs = get().clips.filter((c) => c.kind === 'video').sort((a, b) => a.timelineStartMs - b.timelineStartMs);
  assert.equal(segs.length, 2);
  assert.ok(segs[0].transitionIn, 'first segment keeps transitionIn');
  assert.equal(segs[1].transitionIn, undefined, 'tail segment must not duplicate transitionIn');
  assert.equal(segs[0].fadeOutMs, 0);
  assert.equal(segs[1].fadeInMs, 0);

  // 5. pasteClipsAtPlayhead handles deleted assets without throwing & spawns a track when all tracks are locked
  const assetId = segs[0].assetId;
  get().selectClipIds([segs[0].id, segs[1].id]);
  get().copySelectedClips();
  // Lock all video tracks, delete second segment, paste -> should spawn new unlocked video track cleanly
  for (const tr of get().tracks.filter((t) => t.type === 'video')) {
    if (!tr.locked) get().toggleTrackFlag(tr.id, 'locked');
  }
  get().pasteClipsAtPlayhead();
  assert.ok(get().tracks.some((t) => t.type === 'video' && !t.locked), 'paste must spawn unlocked track when all locked');

  // 6. addAssetToTimeline recovers when requested trackId does not exist
  const beforeCount = get().clips.length;
  get().addAssetToTimeline(assetId, 'track-nonexistent-99', 5000);
  assert.equal(get().clips.length, beforeCount + 1);
  const dropped = get().clips[get().clips.length - 1];
  assert.ok(get().tracks.some((t) => t.id === dropped.trackId), 'clip must land on a real track');
});

test('Audit Phase B-D real FFmpeg export: rgba minimal caption, soft-light+pop_in, borderRadius+mask+lumakey, varispeed+voiceFX', async () => {
  const p = project();
  const vClip = p.clips[0];
  vClip.durationMs = 1200;
  vClip.speed = 1.25;
  vClip.pitchLock = false;
  vClip.audioFx = { ...vClip.audioFx, voiceChanger: 'deep' };
  vClip.transform = {
    ...vClip.transform,
    blendMode: 'soft-light',
    borderRadius: 80,
    opacity: 0.85,
  };
  vClip.animation = { inType: 'pop_in', inDurMs: 350, outType: 'none', outDurMs: 300, comboType: 'none', comboIntensity: 0.5 };
  vClip.mask = { shape: 'circle', x: 0, y: 0, width: 0.8, height: 0.8, feather: 0, rotation: 0, invert: false };
  vClip.chromaKey = { enabled: true, mode: 'luma_dark', keyColor: '#000000', similarity: 0.08, smoothness: 0.05, spillSuppress: 0 };
  vClip.videoFx = { impactShake: 0.5, whipBlur: 0.4, mosaic: 0.25 };

  // Add default minimal caption (rgba bgColor) + fadeIn/fadeOut
  p.tracks.push({ id: 'track-t1', name: 'T1', shortLabel: 'T1', type: 'text', muted: false, solo: false, locked: false, hidden: false, volume: 1 });
  p.clips.push({
    id: 'cap-minimal-rgba',
    trackId: 'track-t1',
    assetId: null,
    kind: 'text',
    name: 'Minimal',
    timelineStartMs: 0,
    durationMs: 1000,
    sourceStartMs: 0,
    sourceDurationMs: 1000,
    speed: 1,
    volume: 1,
    muted: true,
    fadeInMs: 150,
    fadeOutMs: 150,
    voiceEnhance: false,
    audioFx: { pan: 0, eqBass: 0, eqMid: 0, eqTreble: 0, denoiseStrength: 0, compressor: false },
    transform: { ...vClip.transform, blendMode: 'normal', borderRadius: 0, opacity: 1, x: 0, y: 0, scale: 1 },
    color: { ...vClip.color, enabled: false },
    textStyle: {
      text: 'Hello World',
      preset: 'minimal',
      fontSize: 44,
      color: '#F1F3F5',
      accentColor: '#F28C28',
      bgColor: 'rgba(11,12,14,0.78)',
      bold: false,
      uppercase: false,
      yPos: 0.82,
      align: 'center',
    },
  });

  const outMp4 = path.join(dir, 'audit-parity-export.mp4');
  const canGpu = await api.canUseNativeGpuExport(p, { ...opts, outputPath: outMp4, encoder: 'auto' });
  assert.equal(canGpu, false, 'soft-light + chromaKey + borderRadius + rgba caption must route to FFmpeg');
  const res = await api.runProjectExport(p, { ...opts, outputPath: outMp4 }, () => {});
  assert.equal(res.ok, true, `FFmpeg parity export failed: ${res.error}`);
  assert.ok(fs.existsSync(outMp4) && fs.statSync(outMp4).size > 1000);
});

test('1-Click Music Themes: 16 animated backdrops, 6 music lyric styles, in-place swap, exportSafety & baked MP4 export', async () => {
  assert.equal(api.MUSIC_THEMES.length, 16);
  for (const theme of api.MUSIC_THEMES) {
    assert.ok(theme.palettes.length === 4, `${theme.id} must have 4 palettes`);
    assert.ok(theme.category, `${theme.id} must have a category`);
  }
  assert.equal(api.isRichLyricPreset('apple_live'), true);
  assert.equal(api.isRichLyricPreset('active_pill'), true);
  assert.equal(api.isRichLyricPreset('poetry_serif'), true);
  assert.equal(api.isRichLyricPreset('glass_card'), true);
  assert.equal(api.isRichLyricPreset('word_reveal'), true);
  assert.equal(api.isRichLyricPreset('beat_pop'), true);
  assert.equal(api.isRichLyricPreset('minimal'), false);

  // Start fresh audio+lyrics timeline (music-only project)
  get().resetProject();
  store.setState({ pushToast() {} });
  get().addAssets([{ id: 'song-1', kind: 'audio', name: 'Song', durationMs: 3000, filePath: src, hasAudio: true, waveformPeaks: [0.2, 0.8, 0.5, 0.9] }]);
  get().addAssetToTimeline('song-1', 'track-a2', 0);
  const capId = get().addTextClip('Dil Ki Baatein', 'minimal', 200, 2000);

  // 1-click apply Apple Aurora -> adds backdrop matching full song & styles lyrics to apple_live
  const bgId = get().applyMusicTheme('apple_aurora', { styleLyrics: true });
  const bg1 = get().clips.find((c) => c.id === bgId);
  assert.ok(bg1 && bg1.kind === 'backdrop');
  assert.equal(bg1.durationMs, 3000);
  assert.equal(bg1.backdrop.themeId, 'apple_aurora');
  assert.equal(get().clips.find((c) => c.id === capId).textStyle.preset, 'apple_live');

  // 1-click switch to Bass Halo -> swaps in-place (still 1 backdrop clip!) & updates lyrics to beat_pop
  get().applyMusicTheme('bass_halo', { styleLyrics: true });
  const backdrops = get().clips.filter((c) => c.kind === 'backdrop');
  assert.equal(backdrops.length, 1);
  assert.equal(backdrops[0].backdrop.themeId, 'bass_halo');
  assert.equal(get().clips.find((c) => c.id === capId).textStyle.preset, 'beat_pop');

  // Undo restores Apple Aurora + apple_live cleanly
  get().undo();
  assert.equal(get().clips.find((c) => c.id === bgId).backdrop.themeId, 'apple_aurora');
  assert.equal(get().clips.find((c) => c.id === capId).textStyle.preset, 'apple_live');

  // Inspector transform edits (opacity/blendMode) also apply to backdrop clips
  get().selectClip(bgId);
  get().updateSelectedTransform({ opacity: 0.75 });
  assert.equal(get().clips.find((c) => c.id === bgId).transform.opacity, 0.75);
  get().updateSelectedTransform({ opacity: 1 });

  // checkExportInputs accepts backdrop clip without false missing-asset error
  const payload = get().getProjectPayload();
  const outMp4 = path.join(dir, 'music-theme-export.mp4');
  assert.equal(api.checkExportInputs(payload, { ...opts, outputPath: outMp4 }), undefined);

  // Bake a tiny H.264 backdrop loop with zero-reencode loopToDurationSec remux (stays Hardware GPU eligible!)
  const enc = api.beginTitleOverlayEncode({ clipId: bgId, width: 160, height: 90, fps: 15, format: 'mp4' });
  assert.equal(enc.ok, true, enc.error);
  const rgbaFrame = new Uint8Array(160 * 90 * 4).fill(180);
  const wf = await api.writeTitleOverlayFrame({ sessionId: enc.sessionId, rgba: rgbaFrame, repeat: 15 });
  assert.equal(wf.ok, true, wf.error);
  const done = await api.endTitleOverlayEncode({ sessionId: enc.sessionId, loopToDurationSec: 3.1 });
  assert.equal(done.ok, true, done.error);
  assert.ok(/-loop\.mp4$/i.test(done.filePath), 'expected zero-reencode remuxed loop mp4');
  assert.ok(fs.existsSync(done.filePath) && fs.statSync(done.filePath).size > 300);

  const backdropCfg = {
    ...opts,
    outputPath: outMp4,
    backdropMediaPaths: {
      [bgId]: { filePath: done.filePath, width: 160, height: 90, fps: 15, durationMs: 3000, loop: false },
    },
  };
  const expRes = await api.runProjectExport(payload, backdropCfg, () => {});
  assert.equal(expRes.ok, true, `Music theme export failed: ${expRes.error}`);
  assert.ok(fs.existsSync(outMp4) && fs.statSync(outMp4).size > 1000);

  // Verify Hardware GPU eligibility on fadedFilm + borderRadius + chromaKey + minimal rgba caption + remuxed Music Theme
  const pHw = project();
  pHw.clips[0].color = { ...pHw.clips[0].color, enabled: true, fadedFilm: 0.35 };
  pHw.clips[0].transform = { ...pHw.clips[0].transform, borderRadius: 24 };
  pHw.clips[0].chromaKey = { enabled: true, mode: 'luma_dark', keyColor: '#000000', similarity: 0.1, smoothness: 0.05, spillSuppress: 0 };
  pHw.tracks.push({ id: 'track-t1', name: 'T1', shortLabel: 'T1', type: 'text', muted: false, solo: false, locked: false, hidden: false, volume: 1 });
  pHw.clips.push({
    ...pHw.clips[0],
    id: 'cap-hw-min',
    trackId: 'track-t1',
    assetId: null,
    kind: 'text',
    fadeInMs: 120,
    fadeOutMs: 120,
    chromaKey: undefined,
    transform: { ...pHw.clips[0].transform, borderRadius: 0 },
    color: { ...pHw.clips[0].color, enabled: false },
    textStyle: { text: 'GPU Fast', preset: 'minimal', fontSize: 44, color: '#FFFFFF', bgColor: 'rgba(11,12,14,0.78)', accentColor: '#F28C28', bold: false, uppercase: false, yPos: 0.84, align: 'center' },
  });
  const caps = await api.detectCapabilities();
  if (caps.nvencAvailable) {
    assert.equal(
      await api.canUseNativeGpuExport(pHw, { ...opts, outputPath: outMp4, encoder: 'auto' }),
      true,
      'fadedFilm + borderRadius + chromaKey + minimal caption must stay on Hardware GPU'
    );
    assert.equal(
      await api.canUseNativeGpuExport(payload, { ...backdropCfg, encoder: 'auto' }),
      true,
      'remuxed looped Music Theme + rich music lyrics must stay on Hardware GPU'
    );
  }
  api.cleanupTitleOverlays([done.filePath]);
});

test('MCP v4 features: ripple_delete_range, audit_timeline_health, videoFx pruning/resetClipFinish, and transition none ergonomics', async () => {
  // 1. Setup multi-track timeline: V1 (3 clips), V2 (adjustment spanning all), A2 (music spanning all), T1 (title at 5000ms), markers
  get().startNewProject('MCPv4Test', '16:9', 30);
  store.setState({ pushToast() {} });
  get().addAssets([
    { id: 'vid1', kind: 'video', name: 'ClipA', durationMs: 4000, width: 320, height: 180, fps: 25, codec: 'h264', filePath: src, hasAudio: true },
    { id: 'song1', kind: 'audio', name: 'Music1', durationMs: 12000, width: 0, height: 0, fps: 0, codec: 'aac', filePath: src, hasAudio: true },
  ]);
  get().addAssetToTimeline('vid1', 'track-v1', 0);
  get().addAssetToTimeline('vid1', 'track-v1', 4000);
  get().addAssetToTimeline('vid1', 'track-v1', 8000);
  const v1Ids = get().clips.filter((c) => c.trackId === 'track-v1').map((c) => c.id);
  get().addAssetToTimeline('song1', 'track-a2', 0);
  const musId = get().clips.find((c) => c.trackId === 'track-a2').id;
  const adjId = get().addAdjustmentLayer(0, 12000);
  const titleId = get().addTextClip('Title', 'minimal', 9000, 1500);
  get().addMarker('InRange', 5000);
  get().addMarker('AfterRange', 10000);

  // Test ripple_delete_range [4000, 8000]: deletes middle V1 clip, shifts 3rd V1 clip + title + AfterRange marker by -4000ms,
  // trims spanning music & adjustment layer by -4000ms, deletes InRange marker, all in 1 atomic Undo step!
  const ripRes = await api.executeMcpMethod('ripple_delete_range', { startMs: 4000, endMs: 8000 });
  assert.equal(ripRes.data.cutMs, 4000);
  assert.equal(ripRes.data.removedCount, 1);
  assert.equal(ripRes.data.shiftedCount, 2); // 3rd V1 clip + title
  assert.equal(ripRes.data.trimmedCount, 2); // music + adjustment
  assert.equal(ripRes.data.removedMarkerCount, 1);
  assert.equal(ripRes.data.shiftedMarkerCount, 1);
  assert.equal(get().clips.find((c) => c.id === v1Ids[1]), undefined);
  assert.equal(get().clips.find((c) => c.id === v1Ids[2]).timelineStartMs, 4000);
  assert.equal(get().clips.find((c) => c.id === titleId).timelineStartMs, 5000);
  assert.equal(get().clips.find((c) => c.id === musId).durationMs, 8000);
  assert.equal(get().clips.find((c) => c.id === adjId).durationMs, 8000);
  assert.deepEqual(get().markers.map((m) => [m.label, m.timeMs]), [['AfterRange', 6000]]);

  // Single atomic Undo restores the entire timeline
  get().undo();
  assert.equal(get().clips.filter((c) => c.trackId === 'track-v1').length, 3);
  assert.equal(get().clips.find((c) => c.id === musId).durationMs, 12000);
  assert.equal(get().clips.find((c) => c.id === titleId).timelineStartMs, 9000);
  assert.equal(get().markers.length, 2);

  // 2. Test videoFx pruning + clearVideoFx + resetClipFinish on apply_color_and_fx & batch_apply_color_and_fx
  await api.executeMcpMethod('apply_color_and_fx', {
    clipId: v1Ids[0],
    color: { look: 'cinema', fadedFilm: 0.25, vignette: 0.3, sharpen: 0.2, brightness: 0.05 },
    videoFx: { vhsRetro: 0.4, oldFilm: 0.3, dreamGlow: 0.15 },
    summaryOnly: true,
  });
  let c0 = get().clips.find((c) => c.id === v1Ids[0]);
  assert.equal(c0.videoFx.vhsRetro, 0.4);
  assert.equal(c0.videoFx.oldFilm, 0.3);
  await api.executeMcpMethod('batch_apply_color_and_fx', {
    clipIds: [v1Ids[0]],
    videoFx: { vhsRetro: 0 },
    clearVideoFx: ['oldFilm'],
    resetClipFinish: true,
    color: { brightness: -0.04 },
  });
  c0 = get().clips.find((c) => c.id === v1Ids[0]);
  assert.equal('vhsRetro' in (c0.videoFx || {}), false, '0-valued videoFx key must be pruned');
  assert.equal('oldFilm' in (c0.videoFx || {}), false, 'clearVideoFx key must be deleted');
  assert.equal(c0.videoFx.dreamGlow, 0.15);
  assert.equal(c0.color.look, 'none');
  assert.equal(c0.color.fadedFilm, 0);
  assert.equal(c0.color.vignette, 0);
  assert.equal(c0.color.sharpen, 0);
  assert.equal(c0.color.brightness, -0.04);

  // Clearing the last videoFx key sets videoFx to undefined
  await api.executeMcpMethod('apply_color_and_fx', {
    clipId: v1Ids[0],
    clearVideoFx: ['dreamGlow'],
    summaryOnly: true,
  });
  assert.equal(get().clips.find((c) => c.id === v1Ids[0]).videoFx, undefined);

  // 3. Test apply_transition & batch_apply_transition with type:'none' and omitted / 0 durationMs
  await api.executeMcpMethod('apply_transition', { clipId: v1Ids[1], type: 'dissolve', durationMs: 400, summaryOnly: true });
  assert.equal(get().clips.find((c) => c.id === v1Ids[1]).transitionIn.type, 'dissolve');
  await api.executeMcpMethod('apply_transition', { clipId: v1Ids[1], type: 'none', durationMs: 0, summaryOnly: true });
  assert.equal(get().clips.find((c) => c.id === v1Ids[1]).transitionIn, undefined);
  await api.executeMcpMethod('batch_apply_transition', { clipIds: [v1Ids[1], v1Ids[2]], type: 'film_dissolve', durationMs: 300 });
  assert.equal(get().clips.find((c) => c.id === v1Ids[2]).transitionIn.type, 'film_dissolve');
  await api.executeMcpMethod('batch_apply_transition', { operations: [{ clipId: v1Ids[1], type: 'none' }, { clipId: v1Ids[2], type: 'none', durationMs: 0 }] });
  assert.equal(get().clips.find((c) => c.id === v1Ids[1]).transitionIn, undefined);
  assert.equal(get().clips.find((c) => c.id === v1Ids[2]).transitionIn, undefined);

  // 4. Test audit_timeline_health catching double-stack, invalid/overlong transition, legacy grid double-scale, choppy slow-mo, unmuted video over music, V1 gap, flags
  store.setState({
    clips: get().clips.map((c) => {
      if (c.id === adjId) return { ...c, color: { ...c.color, enabled: true, fadedFilm: 0.15, vignette: 0.2 } };
      if (c.id === v1Ids[0]) {
        return {
          ...c,
          speed: 0.6,
          smoothSlowMo: false,
          muted: false,
          volume: 1,
          reviewFlag: 'replace',
          color: { ...c.color, enabled: true, fadedFilm: 0.2 },
          transform: { ...c.transform, scale: 0.5, boxScaleX: 0.5, boxScaleY: 0.5 },
          transitionIn: { type: 'cross_dissolve', durationMs: 500 },
        };
      }
      if (c.id === v1Ids[1]) return { ...c, timelineStartMs: 4500, transitionIn: { type: 'dissolve', durationMs: 2200 } };
      return c;
    }),
  });
  const audit = await api.executeMcpMethod('audit_timeline_health', {});
  assert.equal(audit.data.healthy, false);
  assert.ok(audit.data.doubleStackedFx.some((x) => x.effect === 'fadedFilm'));
  assert.equal(audit.data.invalidOrOverlongTransitions.length, 2);
  assert.equal(audit.data.legacyGridDoubleScale.length, 1);
  assert.equal(audit.data.choppySlowMoWithoutOpticalFlow.length, 1);
  assert.ok(audit.data.unmutedVideoOverMusic.length >= 1);
  assert.equal(audit.data.v1GapsAndOverlaps.gaps.length, 1);
  assert.equal(audit.data.unresolvedFlagCount, 1);
});

test('Native Hardware GPU supports smoothSlowMo, mid-stack Adjustment Layers (clips stacked above LUT), and standalone fade/dissolve', async () => {
  const p = project();
  // Add an Adjustment Layer on a middle track AND a video/overlay clip stacked ABOVE it,
  // plus smoothSlowMo + standalone fade/film_dissolve on clips with no predecessor!
  p.tracks = [
    { id: 'track-top-logo', name: 'Top Overlay', shortLabel: 'V3', type: 'video', role: 'overlay', muted: false, hidden: false, locked: false, volume: 1 },
    { id: 'track-adj', name: 'Master LUT', shortLabel: 'V2', type: 'video', role: 'overlay', muted: false, hidden: false, locked: false, volume: 1 },
    ...p.tracks,
  ];
  p.clips[0].smoothSlowMo = true;
  p.clips[0].speed = 0.65;
  p.clips[0].transitionIn = { type: 'fade', durationMs: 500 }; // standalone opening fade
  p.clips.push(
    {
      ...p.clips[0],
      id: 'adj-mid-lut',
      trackId: 'track-adj',
      assetId: null,
      kind: 'adjustment',
      smoothSlowMo: false,
      speed: 1,
      transitionIn: undefined,
      color: { ...p.clips[0].color, enabled: true, contrast: 0.08, vignette: 0.15 },
    },
    {
      ...p.clips[0],
      id: 'top-above-adj',
      trackId: 'track-top-logo',
      smoothSlowMo: false,
      speed: 1,
      transitionIn: { type: 'film_dissolve', durationMs: 400 }, // standalone dissolve above LUT
      transform: { ...p.clips[0].transform, scale: 0.25, x: 0.7, y: 0.7 },
    }
  );
  const caps = await api.detectCapabilities();
  if (caps.nvencAvailable) {
    assert.equal(
      await api.canUseNativeGpuExport(p, { ...opts, outputPath: path.join(dir, 'gpu-zorder-slowmo.mp4'), encoder: 'auto' }),
      true,
      'smoothSlowMo + clip stacked above Adjustment Layer + standalone fade/film_dissolve must stay 100% on Native Hardware GPU'
    );
  }
});

test('transcribed lyric clips can be manually stretched earlier and longer on the timeline without losing word timings', () => {
  lyricFixture();
  const cueId = lyrics()[0].id;
  // Original cue spans [500, 1800] (duration 1300) with words ONE [500..900] and TWO [1200..1800]
  assert.equal(lyrics()[0].timelineStartMs, 500);
  assert.equal(lyrics()[0].durationMs, 1300);

  // Stretch right edge outward to 2800ms (duration 2300ms)
  get().trimClipRight(cueId, 2300, true);
  assert.equal(lyrics()[0].timelineStartMs, 500);
  assert.equal(lyrics()[0].durationMs, 2300);
  assert.deepEqual(timings(lyrics()[0].textStyle.words), [[500, 900], [1200, 1800]]);
  assert.match(get().buildSrtContent(), /00:00:00,500 --> 00:00:02,800/);

  // Stretch left edge earlier to 200ms (span [200, 2800], duration 2600ms)
  get().trimClipLeft(cueId, 200, true);
  assert.equal(lyrics()[0].timelineStartMs, 200);
  assert.equal(lyrics()[0].durationMs, 2600);
  assert.deepEqual(timings(lyrics()[0].textStyle.words), [[500, 900], [1200, 1800]]);
  assert.match(get().buildSrtContent(), /00:00:00,200 --> 00:00:02,800/);

  // Move stretched lyric clip forward by +400ms -> span [600, 3200], words shift by +400ms
  get().moveClip(cueId, 600, undefined, true);
  assert.equal(lyrics()[0].timelineStartMs, 600);
  assert.equal(lyrics()[0].durationMs, 2600);
  assert.deepEqual(timings(lyrics()[0].textStyle.words), [[900, 1300], [1600, 2200]]);

  // Trim right edge inward past second word -> drops TWO, preserves left extension
  get().trimClipRight(cueId, 800, true);
  assert.equal(lyrics()[0].textStyle.text, 'ONE');
  assert.equal(lyrics()[0].timelineStartMs, 600);
  assert.deepEqual(timings(lyrics()[0].textStyle.words), [[900, 1300]]);

  // Undo restores full stretched cue cleanly
  get().undo();
  assert.equal(lyrics()[0].textStyle.text, 'ONE TWO');
  assert.equal(lyrics()[0].durationMs, 2600);
});

test('v0.8.38: Native GPU supports curveWindow + custom speed ramps + Halation/Prism/Anamorphic shaders, mediaUrl auto-hydration, QC v5 warnings, Photo Freeze Snap, Act-Locked Ripple & Audio Boundary/Preview', async () => {
  // 1. Native GPU eligibility for windowed & custom speed curves + 3 new luxury HLSL shaders
  const p = project();
  p.clips[0].speedCurve = 'hero';
  p.clips[0].curveWindow = [0.37, 0.86];
  p.clips[0].videoFx = { halation: 0.45, prismEdge: 0.35, anamorphicFlare: 0.4 };
  const caps = await api.detectCapabilities();
  if (caps.nvencAvailable) {
    assert.equal(
      await api.canUseNativeGpuExport(p, { ...opts, outputPath: path.join(dir, 'gpu-v0838-win.mp4'), encoder: 'auto' }),
      true,
      'curveWindow speed ramp + halation/prismEdge/anamorphicFlare must stay 100% on Native Hardware GPU'
    );
    p.clips[0].speedCurve = 'custom';
    p.clips[0].speedCurvePoints = [[0, 1.8], [0.5, 0.4], [1, 1.8]];
    assert.equal(
      await api.canUseNativeGpuExport(p, { ...opts, outputPath: path.join(dir, 'gpu-v0838-custom.mp4'), encoder: 'auto' }),
      true,
      'custom speedCurvePoints must stay 100% on Native Hardware GPU'
    );
  }

  // 2. loadProjectJson auto-hydrates missing mediaUrl & previewUrl from filePath
  const rawPayload = {
    name: 'Hydrate Test',
    aspectRatio: '16:9',
    fps: 30,
    bgColor: '#000000',
    assets: [{ id: 'a-hyd', name: 'Clip', filePath: src, kind: 'video', durationMs: 4000, width: 320, height: 180, fps: 30, hasAudio: true, codec: 'h264', sizeBytes: 100, thumbnailDataUrl: null, filmstripDataUrls: [], waveformPeaks: [] }],
    tracks: p.tracks,
    clips: [],
    markers: [],
    inPointMs: null,
    outPointMs: null,
  };
  assert.equal(get().loadProjectJson(JSON.stringify(rawPayload)), true);
  const hydAsset = get().assets.find((a) => a.id === 'a-hyd');
  assert.ok(hydAsset.mediaUrl.startsWith('sdc-media://local/?path='), 'mediaUrl should auto-hydrate');
  assert.equal(hydAsset.previewUrl, hydAsset.mediaUrl, 'previewUrl should auto-hydrate');

  // 3. Mastering QC v5: contrastStackingWarnings & hotGlowWarnings + computeAutoBalancePatch LUT-safety
  begin();
  const vClipId = get().clips[0].id;
  get().addAdjustmentLayer();
  const adjId = get().clips.find((c) => c.kind === 'adjustment').id;
  store.setState({
    clips: get().clips.map((c) => {
      if (c.id === adjId) return { ...c, color: { ...c.color, enabled: true, look: 'cinema', contrast: 0.12 } };
      if (c.id === vClipId) {
        return {
          ...c,
          color: { ...c.color, enabled: true, contrast: 0.12, brightness: 0.08, highlights: 0.06 },
          videoFx: { dreamGlow: 0.35, halation: 0.3 },
        };
      }
      return c;
    }),
  });
  const qc = await api.executeMcpMethod('audit_timeline_health', {});
  assert.equal(qc.data.contrastStackingWarnings.length, 1);
  assert.equal(qc.data.hotGlowWarnings.length, 1);
  assert.equal(qc.data.hardwareGpuCheck.eligible, true);

  const balancedPatch = api.computeAutoBalancePatch(
    { meanLuma: 180, p5: 12, p50: 175, p95: 244, spread: 232, pctClippedHigh: 8.5, pctCrushedLow: 5.5, lumaBins: [], rBins: [], gBins: [], bBins: [], sampleWidth: 160, sampleHeight: 90 },
    true,
    { brightness: 0.05, contrast: 0.1, highlights: 0.04, shadows: -0.05 }
  );
  assert.ok(balancedPatch.contrast <= 0, 'LUT-safe Auto-Balance must never stack positive contrast');
  assert.ok(balancedPatch.highlights < 0, 'Auto-Balance must roll off clipped highlights');
  assert.ok(balancedPatch.shadows > 0, 'Auto-Balance must lift crushed shadows');

  // 4. 1-Click Photo Freeze Snap (add_photo_snap) & Act-Scoped Music-Locked Ripple Delete
  const savedBridge = window.shutdacut;
  window.shutdacut = {
    generateImpactSfx: async () => ({
      ok: true,
      asset: {
        id: 'sfx-flash-test',
        name: 'Camera Shutter Flash',
        filePath: src,
        mediaUrl: `sdc-media://local/?path=${encodeURIComponent(src)}`,
        kind: 'audio',
        durationMs: 350,
        width: 0,
        height: 0,
        fps: 0,
        hasAudio: true,
        codec: 'aac',
        sizeBytes: 1000,
        thumbnailDataUrl: null,
        filmstripDataUrls: [],
        waveformPeaks: [],
      },
    }),
  };
  try {
    const snap = await api.executeMcpMethod('add_photo_snap', {
      clipId: vClipId,
      flashMs: 240,
      kenBurnsIntensity: 0.4,
      borderPx: 4,
    });
    assert.equal(snap.data.ok, true);
    assert.ok(snap.data.sfxClipId);
    const snapped = get().clips.find((c) => c.id === vClipId);
    assert.equal(snapped.transitionIn.type, 'dip_white');
    assert.equal(snapped.transitionIn.durationMs, 240);
    assert.equal(snapped.animation.comboType, 'ken_burns_in');
    assert.equal(snapped.transform.borderWidth, 4);
  } finally {
    window.shutdacut = savedBridge;
  }

  // Test preserveDownstreamMarkers + autoTrimActMusic in rippleDeleteRange
  get().addMarker('Act II Locked', 6000, '#F28C28');
  const ripRes = get().rippleDeleteRange({
    startMs: 1000,
    endMs: 2000,
    autoTrimActMusic: true,
    preserveDownstreamMarkers: true,
  });
  assert.equal(ripRes.cutMs, 1000);
  assert.equal(ripRes.shiftedMarkerCount, 0);
  assert.equal(get().markers.find((m) => m.label === 'Act II Locked').timeMs, 6000);

  // 5. Audio segment preview & song-boundary detector on fixture media
  const seg = await api.extractAudioSegmentPreview({
    filePath: src,
    startSec: 0,
    durationSec: 2,
    savePath: path.join(dir, 'audition_test.mp3'),
  });
  assert.equal(seg.ok, true, seg.error);
  assert.ok(fs.existsSync(seg.filePath));
  assert.equal(seg.energyProfile.length, 16);

  const bnd = await api.detectAudioSongBoundaries({ filePath: src, startSec: 0, durationSec: 4 });
  assert.equal(bnd.ok, true, bnd.error);
  assert.ok(Array.isArray(bnd.boundaries));
});

test('package.json description stays safely under Windows 260-char IShellLink INFOTIP limit (prevents NSIS Start Menu icon corruption)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
  assert.equal(typeof pkg.description, 'string');
  assert.ok(
    pkg.description.length > 0 && pkg.description.length <= 200,
    `package.json description length (${pkg.description.length}) must stay <= 200 chars so NSIS CreateShortCut never overflows IShellLink and corrupts the Windows Start Menu icon`
  );
  assert.ok(/^[\x20-\x7E]+$/.test(pkg.description), 'package.json description must stay plain ASCII for NSIS ANSI/Unicode shortcut safety');
});

test('v0.8.40: Subtractive 35mm Film Color Density works on Hardware GPU eligibility, Adjustment Layers & FFmpeg export parity', async () => {
  const p = project();
  p.clips[0].durationMs = 1000;
  p.clips[0].color = { ...p.clips[0].color, enabled: true, colorDensity: 0.65 };

  // 1. Hardware GPU stays eligible with Color Density on clips & Adjustment Layers
  const caps = await api.detectCapabilities();
  const gpuOut = path.join(dir, 'color-density-gpu.mp4');
  if (caps.nvencAvailable) {
    assert.equal(
      await api.canUseNativeGpuExport(p, { ...opts, outputPath: gpuOut, encoder: 'auto' }),
      true,
      'colorDensity must run natively in HLSL without falling back to FFmpeg/Vulkan'
    );
  }

  // 2. Real FFmpeg fallback export (encoder: 'x264') succeeds with colorDensity geq filter
  const ffOut = path.join(dir, 'color-density-x264.mp4');
  const res = await api.runProjectExport(p, { ...opts, outputPath: ffOut, encoder: 'x264' }, () => {});
  assert.equal(res.ok, true, `Color Density FFmpeg export failed: ${res.error}`);
  assert.ok(fs.existsSync(ffOut) && fs.statSync(ffOut).size > 1000);
});

test('v0.9.0: Keyframeable Shape Masks & Native D3D11 GPU Luma Track Matte export parity', async () => {
  const { evaluateClipMask } = api;
  assert.equal(typeof evaluateClipMask, 'function');

  // 1. Keyframeable shape mask interpolation (maskX, maskY, maskWidth, maskHeight, maskRotation)
  const p = project();
  p.clips[0].durationMs = 1200;
  p.clips[0].mask = {
    shape: 'circle',
    x: -0.2,
    y: 0,
    width: 0.4,
    height: 0.4,
    feather: 0.08,
    rotation: 0,
    invert: false,
  };
  p.clips[0].keyframes = {
    maskX: [
      { id: 'mk1', timeMs: 0, value: -0.2, easing: 'linear' },
      { id: 'mk2', timeMs: 1200, value: 0.2, easing: 'linear' },
    ],
    maskWidth: [
      { id: 'mw1', timeMs: 0, value: 0.3, easing: 'linear' },
      { id: 'mw2', timeMs: 1200, value: 0.7, easing: 'linear' },
    ],
  };
  const midMask = evaluateClipMask(p.clips[0], p.clips[0].timelineStartMs + 600);
  assert.ok(Math.abs(midMask.x - 0) < 0.005, `expected maskX ~0 at midpoint, got ${midMask.x}`);
  assert.ok(Math.abs(midMask.width - 0.5) < 0.005, `expected maskWidth ~0.5 at midpoint, got ${midMask.width}`);

  // 2. Real Native D3D11 GPU Track Matte export using a grayscale matte MP4 (t7/t8 HLSL shader!)
  const matteMp4 = path.join(dir, 'synth_luma_matte.mp4');
  execFileSync(
    api.resolveFfmpegPath(),
    [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=30:d=1.2,drawbox=x=96:y=24:w=128:h=132:color=white:t=fill',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', matteMp4,
    ],
    { windowsHide: true }
  );
  assert.ok(fs.existsSync(matteMp4));

  p.clips[0].keyframes = undefined;
  p.clips[0].mask = {
    shape: 'matte',
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    feather: 0.05,
    rotation: 0,
    invert: false,
    mattePath: matteMp4,
    choke: 0.1,
    matteOffsetMs: 0,
    maskMode: 'luma',
  };

  const caps = await api.detectCapabilities();
  const gpuMatteOut = path.join(dir, 'track-matte-gpu.mp4');
  if (caps.nvencAvailable) {
    assert.equal(
      await api.canUseNativeGpuExport(p, { ...opts, outputPath: gpuMatteOut, encoder: 'auto' }),
      true,
      'Track Matte (shape: matte) must stay 100% eligible for Native D3D11 GPU Export'
    );
    const gpuRes = await api.runProjectExport(p, { ...opts, outputPath: gpuMatteOut, encoder: 'auto' }, () => {});
    assert.equal(gpuRes.ok, true, `Native GPU Track Matte export failed: ${gpuRes.error}`);
    assert.ok(fs.existsSync(gpuMatteOut) && fs.statSync(gpuMatteOut).size > 2000);
  }
});

// Output file size cannot distinguish a successful composite from an unmasked render.
test('Track matte export checks actual pixels on stacked clips and refuses offline masks', async () => {
  const ff = (...args) => execFileSync(bin, ['-v', 'error', '-y', ...args], { windowsHide: true, maxBuffer: 8e6 });
  const white = path.join(dir, 'matte-top.mp4');
  const matte = path.join(dir, 'matte-half.mp4');
  const alpha = path.join(dir, 'opaque-black.png');
  const gray = path.join(dir, 'gray.png');
  const make = (file, filters) => ff('-f', 'lavfi', '-i', filters, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file);
  make(white, 'color=white:s=320x180:r=30:d=1');
  make(matte, 'color=black:s=320x180:r=30:d=1,drawbox=x=0:y=0:w=160:h=180:color=white:t=fill');
  for (const [file, color] of [[alpha, 'black'], [gray, 'gray']]) {
    ff('-f', 'lavfi', '-i', 'color=' + color + ':s=320x180,format=rgba', '-frames:v', '1', file);
  }
  const p = project();
  p.clips[0].durationMs = 2000;
  p.assets.push({ ...p.assets[0], id: 'white', filePath: white, hasAudio: false, durationMs: 1000 });
  const top = { ...structuredClone(p.clips[0]), id: 'top', trackId: 'track-v2', assetId: 'white',
    durationMs: 1000, sourceDurationMs: 1000, timelineStartMs: 1000 };
  p.clips.push(top);
  const mask = { shape: 'matte', mattePath: matte, maskMode: 'luma', feather: 0, x: 0, y: 0,
    width: 0.25, height: 1, rotation: 0, invert: false };
  let idx = 0;
  const render = async (encoder, patch = {}) => {
    top.mask = { ...mask, ...patch };
    const outputPath = path.join(dir, 'matte-output-' + idx++ + '.mp4');
    const config = { ...opts, encoder, outputPath };
    if (encoder === 'auto') assert.equal(await api.canUseNativeGpuExport(p, config), true);
    const result = await api.runProjectExport(p, config, () => {});
    assert.equal(result.ok, true, result.error);
    const pixels = ff('-i', outputPath, '-pix_fmt', 'gray', '-f', 'rawvideo', '-');
    assert.equal(pixels.length, 320 * 180 * 60);
    return (x, y = 90, t = 45) => pixels[(180 * t + y) * 320 + x];
  };
  const caps = await api.detectCapabilities();
  for (const encoder of caps.nvencAvailable ? ['x264', 'auto'] : ['x264']) {
    top.mask = { ...mask, mattePath: matte + '.missing' };
    const cfg = { ...opts, encoder, outputPath: path.join(dir, 'offline.mp4') };
    assert.equal(await api.canUseNativeGpuExport(p, cfg), false);
    const offline = await api.runProjectExport(p, cfg, () => {});
    assert.equal(offline.ok, false);
    assert.match(offline.error, /missing track matte/i);
    assert.equal(fs.existsSync(cfg.outputPath), false);
    top.mask = mask;
    assert.match(api.checkExportInputs(p, { ...cfg, outputPath: matte }), /protect the original/);
    let at = await render(encoder);
    assert.ok(at(80, 90, 5) < 30 && at(80) > 220 && at(240) < 30, encoder + ' delayed V2');
    at = await render(encoder, { invert: true });
    assert.ok(at(80) < 30 && at(240) > 220, encoder + ' invert');
    at = await render(encoder, { mattePath: alpha, maskMode: 'alpha' });
    assert.ok(at(80) > 220, encoder + ' alpha');
    at = await render(encoder, { mattePath: gray, choke: 1 });
    assert.ok(at(80) > 220, encoder + ' expand');
    at = await render(encoder, { shape: 'linear' });
    assert.ok(at(80, 45) > 220 && at(240, 135) < 30, encoder + ' linear mask direction');
    top.transform.flipH = true;
    at = await render(encoder);
    assert.ok(at(80) < 30 && at(240) > 220, encoder + ' flip');
    top.transform.flipH = false;
    top.keyframes = { maskX: [
      { timeMs: 0, value: -0.25, easing: 'easeInOut', id: 'a' },
      { timeMs: 1000, value: 0.25, easing: 'easeInOut', id: 'b' },
    ] };
    at = await render(encoder, { shape: 'rectangle' });
    assert.ok(at(80, 90, 32) > 220 && at(80, 90, 57) < 30 && at(240, 90, 57) > 220, encoder + ' keyframes');
    top.keyframes = undefined;
  }
});

test('Track matte offset survives edits, MCP relink clears stale URL and health checks offline files', async () => {
  const id = begin();
  get().updateSelectedMask({ shape: 'matte', mattePath: 'old.mp4', matteMediaUrl: 'old-url', matteOffsetMs: 60 });
  get().trimClipLeft(id, 1000);
  assert.equal(get().clips[0].mask.matteOffsetMs, 1060);
  get().splitClipAtTime(id, 2500);
  assert.equal(get().clips[1].mask.matteOffsetMs, 2560);
  await api.executeMcpMethod('edit_clip', { clipId: id, mask: { mattePath: 'new.mp4' } });
  assert.equal(get().clips[0].mask.matteMediaUrl, undefined);
  assert.equal(get().clips[0].mask.matteOffsetMs, 0);
  const prev = window.shutdacut;
  try {
    window.shutdacut = { checkMissingMedia: async paths => paths.filter(p => p === 'new.mp4') };
    const audit = await api.executeMcpMethod('audit_timeline_health', {});
    assert.equal(audit.data.healthy, false);
    assert.equal(audit.data.hardwareGpuCheck.eligible, false);
    assert.deepEqual(audit.data.missingMattes.map(m => m.clipId), [id]);
  } finally { window.shutdacut = prev; }
});

test('Smart Mask retains its original target, discards stale edits and resets monitor pins', () => {
  const id = begin();
  const apply = api.captureMaskTarget(get().clips[0]);
  get().setSmartMaskPickMode(true);
  get().addSmartMaskPoint({ x: 0.5, y: 0.5, label: 1 });
  get().addAssetToTimeline('media', 'track-v2', 0);
  const other = get().clips.find(c => c.trackId === 'track-v2').id;
  get().selectClip(other, 'replace');
  assert.equal(get().smartMaskPoints.length, 0);
  assert.equal(apply({ mattePath: 'tracked.mp4' }), true);
  assert.equal(get().selectedClipId, other);
  assert.equal(get().clips.find(c => c.id === other).mask?.mattePath, undefined);
  assert.equal(get().clips.find(c => c.id === id).mask.mattePath, 'tracked.mp4');
  const stale = api.captureMaskTarget(get().clips.find(c => c.id === id));
  get().trimClipLeft(id, 300);
  assert.equal(stale({ mattePath: 'stale.mp4' }), false);
  get().setSmartMaskPickMode(true);
  get().addSmartMaskPoint({ x: 0.1, y: 0.5, label: 0 });
  get().startNewProject('New project', '16:9', 30);
  assert.equal(get().smartMaskPickMode, false);
  assert.equal(get().smartMaskPoints.length, 0);
});
