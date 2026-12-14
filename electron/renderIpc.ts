import type { IpcMain } from 'electron';
import type { ExportConfig, ProjectPayload } from '../shared/types';
import { trackFile } from './projectCatalog';
import { previewRender, RenderHistory } from './renderHistory';
import { cancelActiveExport, canUseNativeGpuExport, checkExportAi, runProjectExport } from './exporter';
import { recordRenderMonitorProgress } from './renderMonitorWindow';

export function registerRenderIpc(ipcMain: Pick<IpcMain, 'handle'>, userData: string) {
  const history = new RenderHistory(userData);
  let preparingId: string | undefined;
  let detachPreparation: (() => void) | undefined;
  function releasePreparation(id: string) {
    if (preparingId !== id) return;
    preparingId = undefined;
    detachPreparation?.();
    detachPreparation = undefined;
  }
  ipcMain.handle('sdc:render-history', (_ev, projectId: string, file: string | null, id?: string) =>
    history.list(projectId, file, id));
  ipcMain.handle('sdc:preview-render', (_ev, project: ProjectPayload, config: ExportConfig) =>
    previewRender(project, config));
  ipcMain.handle('sdc:can-use-native-gpu', (_ev, project: ProjectPayload, config: ExportConfig) =>
    canUseNativeGpuExport(project, config));
  ipcMain.handle('sdc:end-preparation', (_ev, id: string, error: string, cancelled: boolean) => {
    if (preparingId === id) {
      history.fail(id, error, cancelled);
      releasePreparation(id);
    }
  });
  ipcMain.handle('sdc:check-export-ai', async (ev, project: ProjectPayload, config: ExportConfig) => {
    if (!config.job) return checkExportAi(project, config);
    const id = history.begin(project, config);
    preparingId = id;
    const interrupted = () => {
      if (preparingId !== id) return;
      cancelActiveExport();
      history.fail(id, 'Editor closed during preparation', true);
      releasePreparation(id);
    };
    ev.sender.once('destroyed', interrupted);
    ev.sender.once('render-process-gone', interrupted);
    const navigating = (event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
      if (event.isMainFrame && !event.isSameDocument) interrupted();
    };
    ev.sender.on('did-start-navigation', navigating);
    detachPreparation = () => {
      ev.sender.removeListener('destroyed', interrupted);
      ev.sender.removeListener('render-process-gone', interrupted);
      ev.sender.removeListener('did-start-navigation', navigating);
    };
    try {
      const result = await checkExportAi(project, config);
      if (!result.ok) {
        history.finish(id, config, result);
        releasePreparation(id);
      } else {
        history.record(id, {stage:'preparing', percent:1, message:'Preparing timeline and titles'});
      }
      return { ...result, jobId:id };
    } catch (error) {
      history.fail(id, String(error));
      releasePreparation(id);
      throw error;
    }
  });
  ipcMain.handle('sdc:start-export', async (ev, project: ProjectPayload, config: ExportConfig) => {
    const id = config.job?.id && preparingId === config.job.id && history.owns(config.job.id)
      ? config.job.id : history.begin(project, config);
    releasePreparation(id);
    try {
      const result = await runProjectExport(project, config, progress => {
        if (progress.stage === 'preparing' || progress.stage === 'encoding') history.record(id, progress);
        const enriched = { ...progress, jobId: id };
        recordRenderMonitorProgress(enriched);
        if (!ev.sender.isDestroyed()) ev.sender.send('sdc:export-progress', enriched);
      });
      history.finish(id, config, result);
      if (result.ok) trackFile({projectPath:config.job?.projectPath ?? null,projectId:project.projectId,
        name:project.name},result.outputPath || config.outputPath,'exports');
      return { ...result, jobId:id };
    } catch (error) {
      history.fail(id, String(error));
      throw error;
    }
  });

  ipcMain.handle('sdc:cancel-export', () => {
    cancelActiveExport();
  });
}
