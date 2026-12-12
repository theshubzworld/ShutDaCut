import type {MediaAsset} from '../../shared/types';

type SourceStats = {
  key:string; name:string; proxy:boolean; width:number; height:number;
  total:number; dropped:number; waitMs:number; driftMs:number; state:string;
  supported:boolean; last:number;
};
type Baseline = {frame:number;key:string;time:number;total:number;dropped:number;waiting:boolean};
export type PlaybackReport = {
  rows:SourceStats[]; draws:number; averageMs:number; peakMs:number; fps:number; frame:number;
};

// The Chromium counters include preload, scrubbing and previous uses of a pooled element.
// Take differences only for consecutive ticks of the same playing source.
export class PlaybackMeter {
  private rows=new Map<string,SourceStats>();
  private baseline=new WeakMap<HTMLVideoElement,Baseline>();
  private frame=0;
  private previous?:number;
  private elapsed=0;
  private intervals=0;
  private draws=0;
  private cost=0;
  private peak=0;

  get frameCount() {return this.frame;}
  pause() {if(this.previous!==undefined){this.previous=undefined;this.baseline=new WeakMap();}}
  begin(now:number) {
    this.frame++;
    if (this.previous!==undefined && now>this.previous) {
      this.elapsed+=now-this.previous;
      this.intervals++;
    }
    this.previous=now;
  }
  measureDraw(duration:number) {
    this.draws++;
    this.cost+=duration;
    this.peak=Math.max(duration,this.peak);
  }
  sample(vid:HTMLVideoElement,asset:MediaAsset,expected:number,now:number) {
    const proxy=!!asset.previewUrl && asset.previewUrl!==asset.mediaUrl && vid.dataset.src===asset.previewUrl;
    const key=asset.id+(proxy?'/proxy':'/source');
    let row=this.rows.get(key);
    if (!row) {
      row={key,name:asset.name,proxy,width:0,height:0,total:0,dropped:0,waitMs:0,driftMs:0,state:'',supported:false,last:0};
      this.rows.set(key,row);
    }
    const q=vid.getVideoPlaybackQuality?.();
    const total=q?.totalVideoFrames ?? 0, dropped=q?.droppedVideoFrames ?? 0;
    const prev=this.baseline.get(vid);
    const waiting=vid.seeking || vid.readyState<2 || (!vid.paused && vid.readyState<3 && !vid.ended);
    if(prev && prev.key===key && prev.frame===this.frame-1) {
      if(prev.waiting)row.waitMs+=Math.max(0,now-prev.time);
      if(q && total>=prev.total && dropped>=prev.dropped) {
        row.total+=total-prev.total;
        row.dropped+=dropped-prev.dropped;
      }
    }
    this.baseline.set(vid,{key,frame:this.frame,time:now,total,dropped,waiting});
    row.supported=!!q;
    row.last=this.frame;
    row.width=vid.videoWidth;
    row.height=vid.videoHeight;
    row.state=vid.error?'Error':vid.seeking?'Seeking':waiting?'Buffering':vid.ended?'Ended':vid.paused?'Paused':'Playing';
    row.driftMs=Math.round(Math.abs(expected-vid.currentTime)*1000);
  }
  report():PlaybackReport {
    return {frame:this.frame,draws:this.draws,averageMs:this.cost/(this.draws||1),peakMs:this.peak,
      fps:this.elapsed ? 1000*this.intervals/this.elapsed : 0,
      rows:[...this.rows.values()].map(r=>({...r})).sort((a,b)=>b.last-a.last || b.dropped-a.dropped)};
  }
}
