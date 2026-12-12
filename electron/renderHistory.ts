import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { planExportAi } from '../shared/exportAi';
import type { ExportConfig, ExportProgressEvent, ExportResult, ProjectPayload, RenderJob } from '../shared/types';
import { checkExportInputs } from './exportSafety';

export function previewRender(project: ProjectPayload, config: ExportConfig) {
  const visible = new Set(project.tracks.filter(t => !t.hidden).map(t => t.id));
  const durationMs = project.clips.reduce((n, c) =>
    c.disabled || c.durationMs <= 30 || (!visible.has(c.trackId) && c.kind !== 'audio')
      ? n : Math.max(n, c.timelineStartMs + c.durationMs), 0);
  const error = checkExportInputs(project, config);
  return { error, exists: fs.existsSync(config.outputPath), durationMs: Math.max(500, durationMs) };
}

// The desktop app has one encoder session. Journal top-level jobs, never its
// internal size estimates, AI samples or individual video chunks.
export class RenderHistory {
  private jobs: RenderJob[] = [];
  private lastWrite = 0;
  private active?: RenderJob;
  private file: string;

  constructor(dir: string) {
    this.file = path.join(dir, 'render-history.json');
    try {
      const rows = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!Array.isArray(rows)) return;
      this.jobs = rows.filter(j => j && typeof j.id === 'string' && Array.isArray(j.steps) && j.steps.length);
      let interrupted = false;
      for (const j of this.jobs) {
        if (j.finishedAt) continue;
        interrupted = true;
        j.finishedAt = Date.now();
        j.steps.push({ at:j.finishedAt, stage:'error', percent:j.steps.at(-1)?.percent ?? 0, message:'Render interrupted before completion.' });
      }
      if (interrupted) this.persist();
    } catch { /* first start or unreadable journal */ }
  }

  private persist() {
    const temp = this.file + '.' + randomUUID() + '.tmp';
    try {
      fs.mkdirSync(path.dirname(this.file), {recursive:true});
      fs.writeFileSync(temp, JSON.stringify(this.jobs), 'utf8');
      fs.renameSync(temp, this.file);
      this.lastWrite = Date.now();
    } catch (error) {
      // A history write failure must never turn a successful export into a failure.
      console.warn('Cannot persist render history', error);
      try { fs.unlinkSync(temp); } catch { /* no temporary file */ }
    }
  }

  begin(project: ProjectPayload, config: ExportConfig) {
    if (this.active) throw new Error('A render is already running. Finish or cancel it first.');
    const request = config.job ?? {id:randomUUID(), source:'studio' as const, projectPath:null};
    if (this.jobs.some(j => j.id === request.id)) throw new Error('This render ID is already in use.');
    const now = Date.now();
    this.active = {
      ...request, projectName:project.name, projectId:project.projectId, startedAt:now,
      requestedPath:config.outputPath, width:config.width, height:config.height, fps:config.fps,
      steps:[{at:now, stage:'preparing', percent:0, message:'Checking export settings'}],
    };
    this.jobs = [this.active, ...this.jobs.slice(0,99)];
    this.persist();
    return request.id;
  }

  owns(id: string) { return this.active?.id === id; }

  record(id: string, event: ExportProgressEvent) {
    const job = this.active;
    if (!job || job.id !== id || job.finishedAt) return;
    const previous = job.steps[job.steps.length-1];
    const percent = Math.max(previous.percent, Math.min(100, Math.floor(event.percent)));
    const terminal = ['done','error','cancelled'].includes(event.stage);
    if (!terminal && event.stage === previous.stage && percent === previous.percent) return;
    const at = Date.now();
    job.steps.push({at, stage:event.stage, percent, message:(event.error || event.message).slice(0,1000)});
    if (job.steps.length > 120) job.steps.splice(1, job.steps.length-120);
    if (terminal) {
      job.finishedAt = at;
      job.warning = event.warning;
      if (event.stage === 'done') job.outputPath = event.outputPath;
      this.active = undefined;
    }
    if (terminal || at - this.lastWrite > 5000) this.persist();
  }

  finish(id: string, config: ExportConfig, result: ExportResult) {
    if (!this.owns(id)) return;
    if (!result.ok) return this.fail(id, result.error || 'Render failed', result.error === 'Export cancelled');
    const plan = planExportAi(config.aiEnhance, config.width, config.height, config.fps);
    if (plan && !result.warning) Object.assign(this.active!, {width:plan.width, height:plan.height, fps:plan.fps});
    this.record(id, {stage:'done', percent:100, message:result.warning || 'Export complete',
      outputPath:result.outputPath || config.outputPath, warning:result.warning});
  }

  fail(id: string, error: string, cancelled = false) {
    this.record(id, {stage:cancelled ? 'cancelled' : 'error', percent:0, message:error});
  }

  list(projectId: string, projectPath: string | null, id?: string) {
    const normalized = projectPath && path.resolve(projectPath).toLowerCase();
    return this.jobs.filter(job => (!id || job.id === id) &&
      (job.projectPath ? normalized === path.resolve(job.projectPath).toLowerCase()
        : Boolean(projectId && projectId === job.projectId)))
      .map(j => ({ ...j, available:!!j.outputPath && fs.existsSync(j.outputPath) }));
  }
}
