import { ProjectFilesDialog } from './ProjectFilesDialog';
import { currentProjectRef } from '../engine/projectRef';
import React, { useEffect, useRef, useState } from 'react';
import {
  Captions,
  ChevronDown,
  Clock,
  Cpu,
  Download,
  ExternalLink,
  Film,
  FolderCog,
  FolderOpen,
  HelpCircle,
  Home,
  Minus,
  Palette,
  PanelLeft,
  PanelRight,
  Plus,
  RotateCcw,
  Save,
  Scissors,
  Square,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import type { WorkspaceInfo, WorkspaceMode } from '../../shared/types';
import { importMediaPathsBatched } from '../engine/batchImport';
import { useEditorStore } from '../store/editorStore';
import { BrandMark } from './BrandMark';
import {
  DuotoneBolt,
  DuotoneCpu,
  DuotoneDownload,
  DuotoneGuide,
  DuotoneHome,
  DuotoneScissors,
  DuotoneSwatches,
} from './StudioIcons';

const MODE_TABS: Array<{
  id: WorkspaceMode;
  label: string;
  tip: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'edit', label: 'Edit', tip: 'Main cutting room: Media Pool, Monitor, Color/Audio Inspector & Timeline', icon: DuotoneScissors },
  { id: 'script', label: 'Captions & Lyrics', tip: 'AI Subtitles, Song Lyrics (Hindi / Hinglish / English), Translation & SRT/LRC', icon: Captions },
];

export const TopBar: React.FC = () => {
  const {
    projectName,
    setProjectName,
    currentProjectPath,
    setCurrentProjectPath,
    lastSavedText,
    setLastSavedText,
    appearanceModalOpen,
    setAppearanceModalOpen,
    mcpModalOpen,
    setMcpModalOpen,
    setAppView,
    setHelpModalOpen,
    workspaceMode,
    setWorkspaceMode,
    showMediaPool,
    showScriptPanel,
    showInspector,
    togglePanel,
    setCommandPaletteOpen,
    capabilities,
    setExportModalOpen,
    getProjectPayload,
    loadProjectJson,
    resetProject,
    addAssets,
    addAssetToTimeline,
    addTextClip,
    pushToast,
  } = useEditorStore();

  const [viewFiles,setViewFiles] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [workspaceInfo, setWorkspaceInfo] = useState<WorkspaceInfo | null>(null);
  const [assetsPackFolder, setAssetsPackFolder] = useState<string>('');
  const menuRef = useRef<HTMLDivElement | null>(null);

  const refreshWorkspaceInfo = () => {
    if (!window.shutdacut) return;
    window.shutdacut
      .getWorkspaceInfo()
      .then((info) => setWorkspaceInfo(info))
      .catch(() => {});
    window.shutdacut
      .getEffectsPackFolder()
      .then((folder) => setAssetsPackFolder(folder || ''))
      .catch(() => {});
  };

  useEffect(() => {
    refreshWorkspaceInfo();
    const onPackUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<{ folderPath?: string } | undefined>).detail;
      if (detail?.folderPath) setAssetsPackFolder(detail.folderPath);
    };
    window.addEventListener('shutdacut:assets-pack-updated', onPackUpdated);
    return () => window.removeEventListener('shutdacut:assets-pack-updated', onPackUpdated);
  }, []);

  useEffect(() => {
    if (menuOpen) refreshWorkspaceInfo();
  }, [menuOpen]);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, []);

  const handleSave = async (forceSaveAs = false) => {
    setMenuOpen(false);
    const payload = JSON.stringify(getProjectPayload(), null, 2);
    if (window.shutdacut) {
      const saved = await window.shutdacut.saveProjectFile(
        payload,
        projectName,
        currentProjectPath,
        forceSaveAs
      ).catch(() => {
        pushToast('Could not save. Check disk space or try Save As.', 'error');
        return null;
      });
      if (saved) {
        const wasNew = !currentProjectPath || forceSaveAs;
        setCurrentProjectPath(saved);
        const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        setLastSavedText(`Saved ${t}`);
        pushToast(
          wasNew ? `Saved to ${saved.split(/[\\/]/).slice(-2).join('/')}` : 'Project saved',
          'success'
        );
        refreshWorkspaceInfo();
      }
    } else {
      localStorage.setItem('shutdacut-project', payload);
      setLastSavedText('Saved locally');
      pushToast('Project saved locally', 'success');
    }
  };

  const handleOpen = async (specificPath?: string) => {
    setMenuOpen(false);
    if (window.shutdacut) {
      try {
        const res = await window.shutdacut.openProjectFile(specificPath);
        if (!res) return;
        if (loadProjectJson(res.json)) {
          setCurrentProjectPath(res.filePath);
          setLastSavedText('Opened');
          pushToast(`Opened ${res.filePath.split(/[\\/]/).pop()}`, 'success');
          refreshWorkspaceInfo();
        } else {
          pushToast('Could not open project — file is invalid or corrupted.', 'error');
        }
      } catch {
        pushToast('Could not read the selected project file.', 'error');
      }
    } else {
      const raw = localStorage.getItem('shutdacut-project');
      if (raw && loadProjectJson(raw)) pushToast('Loaded saved project', 'success');
    }
  };

  const handleRecoverAutosave = async () => {
    setMenuOpen(false);
    if (!window.shutdacut) return;
    const auto = await window.shutdacut.readAutosave();
    if (auto && loadProjectJson(auto.json)) {
      setCurrentProjectPath(null);
      setLastSavedText('Recovered autosave');
      pushToast('Recovered last autosaved timeline', 'success');
    } else {
      pushToast('No autosave backup found', 'info');
    }
  };

  const handleChooseWorkspace = async () => {
    if (!window.shutdacut) return;
    const info = await window.shutdacut.chooseWorkspaceFolder();
    if (info) {
      setWorkspaceInfo(info);
      pushToast(
        info.createdSubfolder
          ? `Created ShutDaCut workspace at ${info.rootDir}`
          : `Workspace set to ${info.rootDir}`,
        'success'
      );
    }
  };

  const handleResetWorkspace = async () => {
    if (!window.shutdacut) return;
    const info = await window.shutdacut.resetWorkspaceFolder();
    setWorkspaceInfo(info);
    pushToast(`Workspace reset to ${info.rootDir}`, 'info');
  };

  const handleLinkAssetPack = async () => {
    setMenuOpen(false);
    if (!window.shutdacut) return;
    try {
      const res = await window.shutdacut.chooseEffectsPackFolder();
      if (res.ok) {
        setAssetsPackFolder(res.folderPath);
        if (!useEditorStore.getState().showMediaPool) togglePanel('media');
        if (workspaceMode !== 'edit') setWorkspaceMode('edit');
        window.dispatchEvent(new CustomEvent('shutdacut:open-assets-tab'));
        window.dispatchEvent(new CustomEvent('shutdacut:assets-pack-updated', { detail: res }));
        pushToast(
          `Linked asset pack (${res.counts.lut} LUTs, ${res.counts.overlay} overlays, ${res.counts.sticker} stickers, ${res.counts.audio} audio)`,
          'success'
        );
      } else if (res.error && res.error !== 'Cancelled') {
        pushToast(res.error, 'error');
      }
    } catch (err) {
      pushToast(`Failed to link asset pack: ${String(err)}`, 'error');
    }
  };

  const handleImport = async () => {
    setMenuOpen(false);
    if (!window.shutdacut) return;
    const paths = await window.shutdacut.pickMediaFiles();
    if (paths.length === 0) return;
    if (paths.length > 12) {
      pushToast(`Importing ${paths.length} files safely in batches…`, 'info');
    }
    let addedFirst = false;
    const res = await importMediaPathsBatched(paths, {
      concurrency: 3,
      onBatchImported: (batch) => {
        if (!addedFirst && useEditorStore.getState().clips.length === 0 && batch[0]) {
          addedFirst = true;
          addAssetToTimeline(batch[0].id);
        }
      },
    });
    pushToast(
      `Imported ${res.imported.length} file${res.imported.length === 1 ? '' : 's'}${res.failed > 0 ? ` (${res.failed} skipped)` : ''}`,
      'success'
    );
  };

  const handleSampleKit = async () => {
    setMenuOpen(false);
    if (!window.shutdacut) return;
    pushToast('Generating sample reel…', 'info');
    try {
      const samples = await window.shutdacut.generateSampleMedia();
      addAssets(samples);
      const hook = samples.find((s) => s.name.includes('Hook'));
      const broll = samples.find((s) => s.name.includes('Broll'));
      const beat = samples.find((s) => s.kind === 'audio');
      if (hook) addAssetToTimeline(hook.id, 'track-v1', 0);
      if (broll) addAssetToTimeline(broll.id, 'track-v2', 2400);
      if (beat) addAssetToTimeline(beat.id, 'track-a2', 0);
      addTextClip('The blend of speed and control.', 'minimal', 400, 2600);
      pushToast('Sample Kit loaded on timeline', 'success');
    } catch (err) {
      pushToast(`Sample kit failed: ${String(err)}`, 'error');
    }
  };

  return (
    <header className="h-11 shrink-0 studio-panel-bar px-3 flex items-center justify-between gap-2.5 app-drag">
      {viewFiles && <ProjectFilesDialog target={currentProjectRef()} sources={useEditorStore.getState().assets.map(a=>a.filePath)}
        onClose={()=>setViewFiles(false)}/>}
      {/* Left: Home + Brand + Menu + Mode Switcher */}
      <div className="flex items-center gap-2 app-no-drag min-w-0">
        <button
          onClick={() => {
            setAppView('hub');
          }}
          className="h-7 px-2 rounded bg-carbon-850 hover:bg-carbon-800 border border-[var(--hairline)] text-[#9AA0AC] hover:text-signal-500 transition-colors flex items-center gap-1 text-[11px] font-medium shrink-0"
          title="Back to Project Hub"
        >
          <DuotoneHome className="w-3.5 h-3.5" />
          <span className="hidden xl:inline">Projects</span>
        </button>

        <div className="relative" ref={menuRef}>
          <button
            onClick={() => setMenuOpen((o) => !o)}
            className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-carbon-800 transition-colors"
            title="Project menu"
          >
            <BrandMark size={22} />
            <span className="font-display text-[13.5px] font-bold tracking-tight text-ink">ShutDaCut</span>
            <ChevronDown className="w-3 h-3 text-ink-muted" />
          </button>

          {menuOpen && (
            <div className="absolute left-0 top-10 z-50 w-72 max-h-[calc(100vh-56px)] overflow-y-auto sidebar-scroll rounded-md bg-carbon-800 border border-[var(--hairline-strong)] shadow-2xl py-1 text-xs">
              <button
                onClick={() => {
                  setMenuOpen(false);
                  resetProject();
                  pushToast('Started new project', 'info');
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-carbon-750 flex items-center gap-2 text-[#F1F3F5]"
              >
                <Plus className="w-3.5 h-3.5 text-[#9AA0AC]" /> New Project
              </button>
              <button
                onClick={() => handleOpen()}
                className="w-full px-3 py-1.5 text-left hover:bg-carbon-750 flex items-center justify-between text-[#F1F3F5]"
              >
                <span className="flex items-center gap-2">
                  <FolderOpen className="w-3.5 h-3.5 text-[#9AA0AC]" /> Open Project…
                </span>
                <span className="text-[10px] font-mono text-[#636976]">Ctrl+O</span>
              </button>
              <button onClick={()=>{setMenuOpen(false);useEditorStore.getState().setIsPlaying(false);setViewFiles(true);}}
                className="w-full px-3 py-1.5 text-left hover:bg-carbon-750 flex items-center gap-2 text-signal-500">
                <FolderOpen className="w-3.5 h-3.5"/> Files &amp; Exports
              </button>
              <button
                onClick={() => handleSave(false)}
                className="w-full px-3 py-1.5 text-left hover:bg-carbon-750 flex items-center justify-between text-[#F1F3F5]"
              >
                <span className="flex items-center gap-2">
                  <Save className="w-3.5 h-3.5 text-[#9AA0AC]" />
                  {currentProjectPath ? 'Save Project' : 'Save Project…'}
                </span>
                <span className="text-[10px] font-mono text-[#636976]">Ctrl+S</span>
              </button>
              <button
                onClick={() => handleSave(true)}
                className="w-full px-3 py-1.5 text-left hover:bg-carbon-750 flex items-center justify-between text-[#F1F3F5]"
              >
                <span className="flex items-center gap-2">
                  <Save className="w-3.5 h-3.5 text-[#636976]" /> Save Project As…
                </span>
                <span className="text-[10px] font-mono text-[#636976]">Ctrl+Shift+S</span>
              </button>

              {workspaceInfo?.hasAutosave && (
                <button
                  onClick={handleRecoverAutosave}
                  className="w-full px-3 py-1.5 text-left hover:bg-carbon-750 flex items-center justify-between text-signal-500"
                >
                  <span className="flex items-center gap-2">
                    <Clock className="w-3.5 h-3.5" /> Recover Last Autosave
                  </span>
                </button>
              )}

              {workspaceInfo && workspaceInfo.recentProjects.length > 0 && (
                <>
                  <div className="my-1 border-t border-[var(--hairline)]" />
                  <div className="px-3 py-1 text-[9px] font-mono uppercase tracking-wider text-[#636976]">
                    Recent Projects
                  </div>
                  {workspaceInfo.recentProjects.slice(0, 4).map((rp) => (
                    <button
                      key={rp.filePath}
                      onClick={() => handleOpen(rp.filePath)}
                      title={rp.filePath}
                      className="w-full px-3 py-1 text-left hover:bg-carbon-750 flex items-center justify-between gap-2 text-[#F1F3F5]"
                    >
                      <span className="truncate text-[11px]">{rp.name}</span>
                      <span className="text-[9px] font-mono text-[#636976] shrink-0">.sdcproj</span>
                    </button>
                  ))}
                </>
              )}

              <div className="my-1 border-t border-[var(--hairline)]" />
              <button
                onClick={handleImport}
                className="w-full px-3 py-1.5 text-left hover:bg-carbon-750 flex items-center gap-2 text-[#F1F3F5]"
              >
                <Upload className="w-3.5 h-3.5 text-signal-500" /> Import Media…
              </button>
              <button
                onClick={handleLinkAssetPack}
                className="w-full px-3 py-1.5 text-left hover:bg-carbon-750 flex items-center gap-2 text-[#F1F3F5]"
              >
                <FolderOpen className="w-3.5 h-3.5 text-signal-500" /> Link Asset Pack…
              </button>
              <button
                onClick={handleSampleKit}
                className="w-full px-3 py-1.5 text-left hover:bg-carbon-750 flex items-center gap-2 text-[#F1F3F5]"
              >
                <Film className="w-3.5 h-3.5 text-signal-500" /> Load Sample Kit
              </button>

              {workspaceInfo && (
                <>
                  <div className="my-1 border-t border-[var(--hairline)]" />
                  <div className="px-3 py-1.5 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[9px] font-mono uppercase tracking-wider text-[#636976]">
                        Universal Workspace
                      </span>
                      {workspaceInfo.isCustom && (
                        <button
                          type="button"
                          onClick={handleResetWorkspace}
                          className="text-[9px] font-mono text-[#9AA0AC] hover:text-signal-500 flex items-center gap-0.5"
                          title="Reset to default Videos/ShutDaCut folder"
                        >
                          <RotateCcw className="w-2.5 h-2.5" /> Reset
                        </button>
                      )}
                    </div>
                    <div
                      className="px-2 py-1 rounded bg-carbon-900 border border-[var(--hairline)] text-[10px] font-mono text-[#F1F3F5] truncate"
                      title={workspaceInfo.rootDir}
                    >
                      {workspaceInfo.rootDir}
                    </div>
                    <div className="text-[9px] text-[#636976] leading-snug">
                      Each new project has its own folder under Projects. Find videos, generated media, subtitles and backups in Files &amp; Exports.
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={handleChooseWorkspace}
                        className="h-6 px-2 rounded bg-carbon-900 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[10px] font-medium text-[#F1F3F5] flex items-center justify-center gap-1"
                      >
                        <FolderCog className="w-3 h-3 text-signal-500" /> Change…
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          window.shutdacut?.openWorkspaceFolder('root');
                        }}
                        className="h-6 px-2 rounded bg-carbon-900 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[10px] font-medium text-[#F1F3F5] flex items-center justify-center gap-1"
                      >
                        <ExternalLink className="w-3 h-3 text-[#9AA0AC]" /> Open Folder
                      </button>
                    </div>
                  </div>
                </>
              )}

              {window.shutdacut && (
                <>
                  <div className="my-1 border-t border-[var(--hairline)]" />
                  <div className="px-3 py-1.5 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[9px] font-mono uppercase tracking-wider text-[#636976]">
                        Local Asset Pack
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          if (!useEditorStore.getState().showMediaPool) togglePanel('media');
                          if (workspaceMode !== 'edit') setWorkspaceMode('edit');
                          window.dispatchEvent(new CustomEvent('shutdacut:open-assets-tab'));
                        }}
                        className="text-[9px] font-mono text-signal-500 hover:text-signal-400"
                      >
                        Browse
                      </button>
                    </div>
                    <div
                      className="px-2 py-1 rounded bg-carbon-900 border border-[var(--hairline)] text-[10px] font-mono text-[#F1F3F5] truncate"
                      title={assetsPackFolder || 'No asset pack linked yet'}
                    >
                      {assetsPackFolder || 'Not linked — LUTs, Overlays, Stickers, SFX'}
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={handleLinkAssetPack}
                        className="h-6 px-2 rounded bg-carbon-900 hover:bg-carbon-750 border border-[var(--hairline-strong)] text-[10px] font-medium text-[#F1F3F5] flex items-center justify-center gap-1"
                      >
                        <FolderCog className="w-3 h-3 text-signal-500" /> {assetsPackFolder ? 'Change…' : 'Link…'}
                      </button>
                      <button
                        type="button"
                        disabled={!assetsPackFolder}
                        onClick={() => {
                          setMenuOpen(false);
                          window.shutdacut?.openEffectsPackFolder?.(assetsPackFolder);
                        }}
                        className="h-6 px-2 rounded bg-carbon-900 hover:bg-carbon-750 disabled:opacity-40 border border-[var(--hairline-strong)] text-[10px] font-medium text-[#F1F3F5] flex items-center justify-center gap-1"
                      >
                        <ExternalLink className="w-3 h-3 text-[#9AA0AC]" /> Open Folder
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        <div className="h-4 w-px bg-[var(--hairline-strong)]" />

        <nav className="flex items-center h-11">
          {MODE_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = workspaceMode === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setWorkspaceMode(tab.id)}
                title={tab.tip}
                className={`relative h-full px-2.5 flex items-center gap-1.5 text-xs font-medium transition-colors ${
                  active ? 'text-[#F1F3F5]' : 'text-[#9AA0AC] hover:text-[#F1F3F5]'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${active ? 'text-signal-500' : 'text-[#636976]'}`} />
                <span>{tab.label}</span>
                {active && (
                  <span className="absolute bottom-0 inset-x-2 h-[2px] bg-signal-500 rounded-t" />
                )}
              </button>
            );
          })}
        </nav>

        <div className="hidden xl:flex items-center gap-1.5 pl-2 border-l border-[var(--hairline)]">
          <input
            type="text"
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
            className="bg-transparent hover:bg-carbon-800 focus:bg-carbon-800 border border-transparent focus:border-signal-500/60 rounded px-1.5 py-0.5 text-xs font-medium w-28 outline-none truncate text-[#F1F3F5]"
            title="Project title"
          />
          <span className="text-[10px] text-[#636976] hidden 2xl:inline">{lastSavedText}</span>
        </div>
      </div>

      {/* Center: Quick Command Bar (Ctrl+K) */}
      <div className="flex-1 min-w-0 max-w-sm mx-1 app-no-drag">
        <button
          onClick={() => setCommandPaletteOpen(true)}
          className="w-full h-7 px-2.5 rounded bg-carbon-850 hover:bg-carbon-800 border border-[var(--hairline-strong)] flex items-center justify-between gap-2 text-left transition-colors group"
          title="Run any editor command (Ctrl+K)"
        >
          <span className="flex items-center gap-2 min-w-0">
            <Zap className="w-3.5 h-3.5 text-signal-500 shrink-0" />
            <span className="text-[11px] text-[#636976] group-hover:text-[#9AA0AC] truncate">
              Command… (&quot;remove silence&quot;, &quot;grade cinema&quot;, &quot;captions&quot;)
            </span>
          </span>
          <kbd className="px-1 py-0.5 rounded bg-carbon-750 border border-[var(--hairline)] text-[9px] font-mono text-[#9AA0AC] shrink-0">
            Ctrl+K
          </kbd>
        </button>
      </div>

      {/* Right: Panel Toggles + Theme + ? Guide + GPU + Export + Window Controls */}
      <div className="flex items-center gap-1.5 app-no-drag">
        <div className="flex items-center bg-carbon-850 border border-[var(--hairline)] rounded p-0.5">
          <button
            onClick={() => togglePanel('media')}
            className={`p-1 rounded transition-colors ${
              showMediaPool ? 'bg-carbon-750 text-[#F1F3F5]' : 'text-[#636976] hover:text-[#9AA0AC]'
            }`}
            title="Toggle Media Pool ([)"
          >
            <PanelLeft className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => togglePanel('script')}
            className={`p-1 rounded transition-colors ${
              showScriptPanel ? 'bg-carbon-750 text-signal-500' : 'text-[#636976] hover:text-[#9AA0AC]'
            }`}
            title="Toggle Captions & Lyrics Panel"
          >
            <Captions className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => togglePanel('inspector')}
            className={`p-1 rounded transition-colors ${
              showInspector ? 'bg-carbon-750 text-[#F1F3F5]' : 'text-[#636976] hover:text-[#9AA0AC]'
            }`}
            title="Toggle Inspector (])"
          >
            <PanelRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <button
          onClick={() => setAppearanceModalOpen(!appearanceModalOpen)}
          className={`h-7 px-2 rounded border transition-colors flex items-center gap-1.5 text-[11px] font-medium ${
            appearanceModalOpen
              ? 'bg-signal-500/15 border-signal-500/60 text-signal-500'
              : 'bg-carbon-850 hover:bg-carbon-800 border-[var(--hairline)] text-ink-2 hover:text-signal-500'
          }`}
          title="Appearance Studio — Live Hover Preview for 8 Design Systems & Icon Packs"
        >
          <DuotoneSwatches className="w-3.5 h-3.5" />
          <span className="hidden lg:inline">Appearance</span>
        </button>

        {window.shutdacut && (
          <button
            onClick={() => setMcpModalOpen(!mcpModalOpen)}
            className={`h-7 px-2 rounded border transition-colors flex items-center gap-1.5 text-[11px] font-mono font-semibold ${
              mcpModalOpen
                ? 'bg-emerald-500/15 border-emerald-500/60 text-emerald-400'
                : 'bg-carbon-850 hover:bg-carbon-800 border-[var(--hairline)] text-ink-2 hover:text-emerald-400'
            }`}
            title="ShutDaCut MCP Server — Connect Antigravity, Claude Desktop or Cursor to edit live"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            <span>MCP</span>
          </button>
        )}

        <button
          onClick={() => setHelpModalOpen(true)}
          className="h-7 px-2 rounded bg-carbon-850 hover:bg-carbon-800 border border-[var(--hairline)] text-ink-2 hover:text-signal-500 transition-colors flex items-center gap-1.5 text-[11px] font-medium"
          title="How to Use, Studio Workflows & Shortcuts (?)"
        >
          <DuotoneGuide className="w-3.5 h-3.5" />
          <span className="hidden lg:inline">Guide</span>
        </button>

        <div
          className={`hidden xl:flex items-center gap-1 px-2 py-1 rounded text-[10px] font-mono border ${
            capabilities.nvencAvailable
              ? 'bg-emerald-500/12 text-emerald-400 border-emerald-500/30'
              : 'bg-carbon-850 text-ink-2 border-[var(--hairline)]'
          }`}
          title="Hardware export encoder"
        >
          {capabilities.nvencAvailable ? <DuotoneBolt className="w-3.5 h-3.5" /> : <DuotoneCpu className="w-3.5 h-3.5" />}
          <span>{capabilities.nvencAvailable ? 'NVENC' : 'x264'}</span>
        </div>

        <button
          onClick={() => setExportModalOpen(true)}
          className="h-7 px-3.5 studio-cta hover:opacity-90 font-display text-xs font-bold flex items-center gap-1.5 transition-opacity"
          title="Export MP4 (Ctrl+E)"
        >
          <DuotoneDownload className="w-3.5 h-3.5" />
          <span>Export</span>
        </button>

        {window.shutdacut && (
          <div className="flex items-center ml-0.5 pl-1.5 border-l border-[var(--hairline)]">
            <button
              onClick={() => window.shutdacut?.windowControl('minimize')}
              className="w-7 h-7 grid place-items-center rounded text-[#9AA0AC] hover:bg-carbon-800 hover:text-[#F1F3F5]"
              title="Minimize"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => window.shutdacut?.windowControl('maximize')}
              className="w-7 h-7 grid place-items-center rounded text-[#9AA0AC] hover:bg-carbon-800 hover:text-[#F1F3F5]"
              title="Maximize"
            >
              <Square className="w-3 h-3" />
            </button>
            <button
              onClick={() => window.shutdacut?.windowControl('close')}
              className="w-7 h-7 grid place-items-center rounded text-[#9AA0AC] hover:bg-rose-600 hover:text-white transition-colors"
              title="Close"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
};
