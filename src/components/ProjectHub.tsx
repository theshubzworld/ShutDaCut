import { ProjectFilesDialog } from './ProjectFilesDialog';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Clock,
  FolderCog,
  Minus,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type { AspectRatioId, RecentProjectEntry, WorkspaceInfo } from '../../shared/types';
import { useEditorStore } from '../store/editorStore';
import { BrandMark } from './BrandMark';
import {
  DuotoneBolt,
  DuotoneCoffee,
  DuotoneCopy,
  DuotoneCpu,
  DuotoneEffects,
  DuotoneFilm,
  DuotoneFolder,
  DuotoneGuide,
  DuotonePlay,
  DuotonePlus,
  DuotoneSwatches,
} from './StudioIcons';

const ASPECT_CARDS: Array<{
  id: AspectRatioId;
  title: string;
  tag: string;
  dims: string;
  ratioClass: string;
}> = [
  { id: '16:9', title: '16:9 Wide', tag: 'YouTube · Cinema', dims: '1920×1080', ratioClass: 'w-7 h-4' },
  { id: '9:16', title: '9:16 Vertical', tag: 'Reels · Shorts', dims: '1080×1920', ratioClass: 'w-4 h-6' },
  { id: '1:1', title: '1:1 Square', tag: 'Feed · Promo', dims: '1080×1080', ratioClass: 'w-5 h-5' },
  { id: '4:5', title: '4:5 Portrait', tag: 'Instagram', dims: '1080×1350', ratioClass: 'w-4 h-5' },
];

const CARD_GRADIENTS = [
  'from-[#1E3A5F] via-[#131926] to-[#0B0D12]',
  'from-[#3E1F54] via-[#1A1424] to-[#0B0D12]',
  'from-[#113D37] via-[#111E20] to-[#0B0D12]',
  'from-[#4A2512] via-[#1F1512] to-[#0B0D12]',
];

const PROJECT_GRID_GAP = 16;
const PROJECT_CARD_MIN_WIDTH = 300;
const PROJECT_CARD_MIN_HEIGHT = 212;

function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return '00:00';
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatRelativeTime(ts?: number): string {
  if (!ts) return '';
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  if (diffDay === 1) return 'Yesterday';
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(ts).toLocaleDateString();
}

interface ProjectHubProps {
  onReplayIntro: () => void;
}

export const ProjectHub: React.FC<ProjectHubProps> = ({ onReplayIntro }) => {
  const {
    capabilities,
    appearanceModalOpen,
    setAppearanceModalOpen,
    mcpModalOpen,
    setMcpModalOpen,
    setHelpModalOpen,
    setAppView,
    startNewProject,
    loadProjectJson,
    setCurrentProjectPath,
    setLastSavedText,
    addAssets,
    addAssetToTimeline,
    addTextClip,
    pushToast,
    clips,
    projectName: activeProjectName,
  } = useEditorStore();

  const [newName, setNewName] = useState('Untitled Cut');
  const [newAspect, setNewAspect] = useState<AspectRatioId>('16:9');
  const [newFps, setNewFps] = useState<30 | 60>(60);
  const [projects, setProjects] = useState<RecentProjectEntry[]>([]);
  const [workspaceInfo, setWorkspaceInfo] = useState<WorkspaceInfo | null>(null);
  const [viewFiles,setViewFiles] = useState<RecentProjectEntry>();
  const [query, setQuery] = useState('');
  const [hubTab, setHubTab] = useState<'active' | 'archived'>('active');
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);
  const [projectOffset, setProjectOffset] = useState(0);
  const [projectArea, setProjectArea] = useState({ width: 0, height: 0 });
  const projectAreaRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const area = projectAreaRef.current;
    if (!area) return;
    const measure = () => {
      const width = area.clientWidth;
      const height = area.clientHeight;
      setProjectArea((previous) => previous.width === width && previous.height === height ? previous : { width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    return () => observer.disconnect();
  }, []);

  const refreshHubData = useCallback(async () => {
    if (!window.shutdacut) return;
    setLoadingProjects(true);
    try {
      const [ws, list] = await Promise.all([
        window.shutdacut.getWorkspaceInfo(),
        window.shutdacut.listProjects(),
      ]);
      setWorkspaceInfo(ws);
      setProjects(list);
    } catch {
      // ignore
    } finally {
      setLoadingProjects(false);
    }
  }, []);

  useEffect(() => {
    void refreshHubData();
  }, [refreshHubData]);

  const activeCount = useMemo(() => projects.filter((p) => !p.archived).length, [projects]);
  const archivedCount = useMemo(() => projects.filter((p) => Boolean(p.archived)).length, [projects]);

  const filteredProjects = useMemo(() => {
    const inTab = projects.filter((p) => (hubTab === 'archived' ? Boolean(p.archived) : !p.archived));
    const q = query.trim().toLowerCase();
    if (!q) return inTab;
    return inTab.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.aspectRatio || '').toLowerCase().includes(q) ||
        p.filePath.toLowerCase().includes(q) || p.exportPaths?.some(f=>f.toLowerCase().includes(q))
    );
  }, [projects, query, hubTab]);

  const columns = Math.max(1, Math.floor((projectArea.width + PROJECT_GRID_GAP) / (PROJECT_CARD_MIN_WIDTH + PROJECT_GRID_GAP)));
  const rows = Math.max(1, Math.floor((projectArea.height + PROJECT_GRID_GAP) / (PROJECT_CARD_MIN_HEIGHT + PROJECT_GRID_GAP)));
  const pageSize = columns * rows;
  const pageCount = Math.max(1, Math.ceil(filteredProjects.length / pageSize));
  const pageIndex = Math.min(pageCount - 1, Math.floor(projectOffset / pageSize));
  const firstProject = pageIndex * pageSize;
  const pageProjects = filteredProjects.slice(firstProject, firstProject + pageSize);
  const availableRowHeight = Math.floor((projectArea.height - (rows - 1) * PROJECT_GRID_GAP) / rows);
  const cardHeight = Math.max(0, Math.min(264, availableRowHeight));

  const showProjectPage = (index: number) => {
    setConfirmDeletePath(null);
    setProjectOffset(index * pageSize);
  };

  const handleCreateNew = () => {
    startNewProject(newName.trim() || 'Untitled Cut', newAspect, newFps);
    pushToast(`Created ${newName.trim() || 'Untitled Cut'} (${newAspect} · ${newFps}fps)`, 'success');
  };

  const handleOpenFile = async (specificPath?: string) => {
    if (!window.shutdacut) {
      const raw = localStorage.getItem('shutdacut-project');
      if (raw && loadProjectJson(raw)) {
        setAppView('editor');
        pushToast('Loaded local project', 'success');
      }
      return;
    }
    const res = await window.shutdacut.openProjectFile(specificPath);
    if (res && loadProjectJson(res.json)) {
      setCurrentProjectPath(res.filePath);
      setLastSavedText('Opened');
      setAppView('editor');
      pushToast(`Opened ${res.filePath.split(/[\\/]/).pop()}`, 'success');
    } else if (res) {
      pushToast('Could not open project file — file may be invalid or corrupted', 'error');
    } else if (specificPath) {
      pushToast('Could not open project file (it may have moved)', 'error');
      void refreshHubData();
    }
  };

  const handleRecoverAutosave = async () => {
    if (!window.shutdacut) return;
    const auto = await window.shutdacut.readAutosave(true);
    if (!auto) return;
    if (auto && loadProjectJson(auto.json)) {
      setCurrentProjectPath(null);
      setLastSavedText('Recovered autosave');
      setAppView('editor');
      pushToast('Recovered project snapshot', 'success');
    } else {
      pushToast('No autosave backup found', 'info');
    }
  };

  const handleSampleKit = async () => {
    if (!window.shutdacut) {
      startNewProject('Sample Studio Cut', '9:16', 30);
      addTextClip('The blend of speed and control.', 'minimal', 400, 2600);
      return;
    }
    startNewProject('Sample Studio Cut', '9:16', 30);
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
      pushToast('Sample Kit ready on timeline', 'success');
    } catch (err) {
      pushToast(`Sample kit failed: ${String(err)}`, 'error');
    }
  };

  const handleDuplicate = async (e: React.MouseEvent, filePath: string) => {
    e.stopPropagation();
    if (!window.shutdacut) return;
    const copy = await window.shutdacut.duplicateProjectFile(filePath);
    if (copy) {
      pushToast(`Duplicated "${copy.name}"`, 'success');
      void refreshHubData();
    }
  };

  const handleArchiveToggle = async (e: React.MouseEvent, proj: RecentProjectEntry) => {
    e.stopPropagation();
    if (!window.shutdacut?.archiveProjectFile) return;
    const nextArchived = !proj.archived;
    const res = await window.shutdacut.archiveProjectFile(proj.filePath, nextArchived);
    if (res.ok) {
      const openPath = useEditorStore.getState().currentProjectPath;
      if (openPath && openPath.toLowerCase() === proj.filePath.toLowerCase() && res.newPath) {
        setCurrentProjectPath(res.newPath);
      }
      pushToast(nextArchived ? `Archived "${proj.name}"` : `Restored "${proj.name}" from Archive`, 'info');
      void refreshHubData();
    } else {
      pushToast(res.error || 'Could not move project', 'error');
    }
  };

  const handleDelete = async (e: React.MouseEvent, filePath: string) => {
    e.stopPropagation();
    if (confirmDeletePath !== filePath) {
      setConfirmDeletePath(filePath);
      return;
    }
    if (!window.shutdacut) return;
    const ok = await window.shutdacut.deleteProjectFile(filePath);
    setConfirmDeletePath(null);
    if (ok) {
      pushToast('Moved project to Recycle Bin', 'info');
      void refreshHubData();
    }
  };

  const handleChangeWorkspace = async () => {
    if (!window.shutdacut) return;
    const info = await window.shutdacut.chooseWorkspaceFolder();
    if (info) {
      setWorkspaceInfo(info);
      setProjectOffset(0);
      setConfirmDeletePath(null);
      pushToast(`Workspace set to ${info.rootDir}`, 'success');
      void refreshHubData();
    }
  };

  return (
    <div className="w-screen h-screen flex flex-col overflow-hidden studio-shell text-ink select-none">
      {viewFiles && <ProjectFilesDialog target={{name:viewFiles.name,projectPath:viewFiles.filePath,projectId:viewFiles.projectId}}
        filter={viewFiles.exportPaths?.some(f=>f.toLowerCase().includes(query.trim().toLowerCase()))?query:''}
        onClose={()=>{setViewFiles(undefined);void refreshHubData();}}/>}
      {/* Frameless Top Studio Bar */}
      <header className="h-12 shrink-0 studio-panel-bar px-4 flex items-center justify-between gap-3 app-drag">
        <div className="flex items-center gap-2.5 app-no-drag">
          <BrandMark size={26} />
          <div className="flex items-baseline gap-2">
            <span className="font-display text-[15px] font-bold tracking-tight text-ink">
              SHUT<span className="font-normal text-ink-2">DA</span>
              <span className="text-signal-500">CUT</span>
            </span>
            <span className="text-[10px] font-mono uppercase tracking-widest text-ink-muted">
              Project Hub
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 app-no-drag">
          <div
            className={`hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded text-[10px] font-mono border ${
              capabilities.nvencAvailable
                ? 'bg-emerald-500/12 text-emerald-400 border-emerald-500/30'
                : 'bg-carbon-850 text-ink-2 border-[var(--hairline)]'
            }`}
            title="Hardware export encoder readiness"
          >
            {capabilities.nvencAvailable ? <DuotoneBolt className="w-3.5 h-3.5" /> : <DuotoneCpu className="w-3.5 h-3.5" />}
            <span>{capabilities.nvencAvailable ? 'NVENC GPU READY' : 'x264 READY'}</span>
          </div>

          <button
            onClick={onReplayIntro}
            className="h-7 px-2.5 rounded bg-carbon-850 hover:bg-carbon-800 border border-[var(--hairline)] text-ink-2 hover:text-signal-500 transition-colors flex items-center gap-1.5 text-[11px] font-medium"
            title="Replay ShutDaCut Cinema Intro"
          >
            <DuotoneEffects className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Intro</span>
          </button>

          <button
            onClick={() => setHelpModalOpen(true)}
            className="h-7 px-2.5 rounded bg-carbon-850 hover:bg-carbon-800 border border-[var(--hairline)] text-ink-2 hover:text-signal-500 transition-colors flex items-center gap-1.5 text-[11px] font-medium"
            title="How to Use & Studio Workflows (?)"
          >
            <DuotoneGuide className="w-3.5 h-3.5" />
            <span>Guide</span>
          </button>

          <button
            onClick={() => setAppearanceModalOpen(!appearanceModalOpen)}
            className={`h-7 px-2.5 rounded border transition-colors flex items-center gap-1.5 text-[11px] font-medium ${
              appearanceModalOpen
                ? 'bg-signal-500/15 border-signal-500/60 text-signal-500'
                : 'bg-carbon-850 hover:bg-carbon-800 border-[var(--hairline)] text-ink-2 hover:text-signal-500'
            }`}
            title="Appearance Studio — Live Hover Preview for 8 Design Systems & Icon Packs"
          >
            <DuotoneSwatches className="w-3.5 h-3.5" />
            <span>Appearance</span>
          </button>

          {window.shutdacut && (
            <button
              onClick={() => setMcpModalOpen(!mcpModalOpen)}
              className={`h-7 px-2.5 rounded border transition-colors flex items-center gap-1.5 text-[11px] font-mono font-semibold ${
                mcpModalOpen
                  ? 'bg-emerald-500/15 border-emerald-500/60 text-emerald-400'
                  : 'bg-carbon-850 hover:bg-carbon-800 border-[var(--hairline)] text-ink-2 hover:text-emerald-400'
              }`}
              title="ShutDaCut MCP Server — Connect AI Agents (Antigravity / Claude / Cursor)"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              <span>MCP</span>
            </button>
          )}

          {window.shutdacut && (
            <div className="flex items-center ml-1 pl-2 border-l border-[var(--hairline)]">
              <button
                onClick={() => window.shutdacut?.windowControl('minimize')}
                className="w-7 h-7 grid place-items-center rounded text-ink-2 hover:bg-carbon-800 hover:text-ink"
                title="Minimize"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => window.shutdacut?.windowControl('maximize')}
                className="w-7 h-7 grid place-items-center rounded text-ink-2 hover:bg-carbon-800 hover:text-ink"
                title="Restore / Maximize"
              >
                <Square className="w-3 h-3" />
              </button>
              <button
                onClick={() => window.shutdacut?.windowControl('close')}
                className="w-7 h-7 grid place-items-center rounded text-ink-2 hover:bg-rose-600 hover:text-white transition-colors"
                title="Close"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      </header>

      <main className="flex-1 min-h-0 min-w-0 flex flex-col gap-3 overflow-hidden px-4 py-3 sm:px-6">
        {/* Active Session Resume Banner (when user returns Home from an active edit) */}
        {clips.length > 0 && (
          <div className="shrink-0 p-2.5 rounded-lg bg-signal-500/12 border border-signal-500/40 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-md bg-signal-500/20 border border-signal-500/40 grid place-items-center shrink-0">
                <DuotonePlay className="w-4 h-4 text-signal-500" />
              </div>
              <div className="min-w-0">
                <div className="font-display text-xs font-bold text-ink truncate">
                  Active Timeline: {activeProjectName}
                </div>
                <div className="text-[11px] text-ink-2">
                  {clips.length} clip{clips.length > 1 ? 's' : ''} currently open in your session
                </div>
              </div>
            </div>
            <button
              onClick={() => setAppView('editor')}
              className="h-8 px-4 studio-cta hover:opacity-90 text-xs font-bold flex items-center gap-1.5 transition-opacity shrink-0"
            >
              <span>Resume Editing</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Hero Section: New Project Creator + Quick Actions */}
        <section className="shrink-0 grid grid-cols-1 lg:grid-cols-12 gap-3">
          {/* Create New Project Card */}
          <div className="lg:col-span-8 p-3.5 studio-panel studio-panel-glow space-y-2.5 [@media(max-height:760px)]:p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-baseline gap-2.5">
                <h1 className="font-display text-base font-bold tracking-tight text-ink">Start a New Cut</h1>
                <p className="hidden md:inline text-[11px] text-ink-muted [@media(max-height:760px)]:hidden">
                  Pick a canvas format &amp; frame rate
                </p>
              </div>
              <div className="flex items-center bg-carbon-850 border border-[var(--hairline)] rounded-md p-0.5 text-[11px] font-mono">
                {([30, 60] as const).map((fpsOpt) => (
                  <button
                    key={fpsOpt}
                    onClick={() => setNewFps(fpsOpt)}
                    className={`px-2.5 py-0.5 rounded transition-colors ${
                      newFps === fpsOpt
                        ? 'bg-signal-500 text-signal-fg font-bold'
                        : 'text-ink-2 hover:text-ink'
                    }`}
                  >
                    {fpsOpt} fps
                  </button>
                ))}
              </div>
            </div>

            {/* Aspect Ratio Selector Grid — Compact Horizontal Format Pills */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {ASPECT_CARDS.map((card) => {
                const active = newAspect === card.id;
                return (
                  <button
                    key={card.id}
                    onClick={() => setNewAspect(card.id)}
                    className={`px-3 py-2 rounded-lg border text-left transition-all flex items-center gap-2.5 ${
                      active
                        ? 'bg-signal-500/14 border-signal-500/75 ring-1 ring-signal-500/30'
                        : 'bg-carbon-850/90 border-[var(--hairline)] hover:border-[var(--hairline-strong)] hover:bg-carbon-800'
                    }`}
                  >
                    <div className="w-7 h-6 grid place-items-center shrink-0">
                      <div
                        className={`${card.ratioClass} rounded-[3px] border-2 transition-colors ${
                          active ? 'border-signal-500 bg-signal-500/25' : 'border-ink-muted/80 bg-carbon-900'
                        }`}
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="font-display text-xs font-bold text-ink leading-tight truncate">{card.title}</div>
                      <div className="text-[10px] font-mono text-ink-muted leading-tight mt-0.5 truncate">{card.dims}</div>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Project Name + Create CTA */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-0.5">
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleCreateNew();
                }}
                placeholder="Project name (e.g. Documentary Ep. 04)"
                className="flex-1 h-9 px-3 rounded-lg bg-carbon-850 border border-[var(--hairline-strong)] focus:border-signal-500 outline-none text-xs text-ink placeholder:text-ink-muted"
              />
              <button
                onClick={handleCreateNew}
                className="h-9 px-5 rounded-lg bg-signal-500 hover:brightness-110 text-signal-fg font-display text-xs font-bold flex items-center justify-center gap-1.5 transition-all shrink-0 shadow-md"
              >
                <DuotonePlus className="w-3.5 h-3.5" />
                <span>Create Project</span>
              </button>
            </div>
          </div>

          {/* Quick Start Actions Column — Unified Panel Surfaces */}
          <div className="lg:col-span-4 grid grid-cols-3 lg:flex lg:flex-col gap-2">
            <button
              onClick={() => void handleOpenFile()}
              className="min-w-0 flex-1 px-3 py-2 studio-panel hover:border-[var(--hairline-strong)] transition-colors flex items-center gap-2.5 text-left"
            >
              <div className="w-8 h-8 rounded-lg bg-carbon-850 border border-[var(--hairline)] grid place-items-center shrink-0">
                <DuotoneFolder className="w-4 h-4 text-signal-500" />
              </div>
              <div className="min-w-0">
                <div className="font-display text-xs font-semibold text-ink leading-tight">Open Project File</div>
                <div className="text-[10.5px] text-ink-muted truncate mt-0.5">Browse any .sdcproj on your PC</div>
              </div>
            </button>

            <button
              onClick={() => void handleRecoverAutosave()}
              disabled={!workspaceInfo?.hasAutosave}
              className={`min-w-0 flex-1 px-3 py-2 studio-panel transition-colors flex items-center gap-2.5 text-left ${
                workspaceInfo?.hasAutosave
                  ? 'hover:border-amber-500/45'
                  : 'opacity-45 cursor-not-allowed'
              }`}
            >
              <div className="w-8 h-8 rounded-lg bg-amber-500/12 border border-amber-500/25 grid place-items-center shrink-0">
                <RotateCcw className="w-3.5 h-3.5 text-amber-400" />
              </div>
              <div className="min-w-0">
                <div className="font-display text-xs font-semibold text-ink leading-tight">Browse Recovery</div>
                <div className="text-[10.5px] text-ink-muted truncate mt-0.5">
                  {workspaceInfo?.hasAutosave
                    ? `Last backup ${formatRelativeTime(workspaceInfo.autosaveUpdatedAt)}`
                    : 'No autosave backup yet'}
                </div>
              </div>
            </button>

            <button
              onClick={() => void handleSampleKit()}
              className="min-w-0 flex-1 px-3 py-2 studio-panel hover:border-[var(--hairline-strong)] transition-colors flex items-center gap-2.5 text-left"
            >
              <div className="w-8 h-8 rounded-lg bg-carbon-850 border border-[var(--hairline)] grid place-items-center shrink-0">
                <DuotoneFilm className="w-4 h-4 text-sky-400" />
              </div>
              <div className="min-w-0">
                <div className="font-display text-xs font-semibold text-ink leading-tight">Load Sample Reel Kit</div>
                <div className="text-[10.5px] text-ink-muted truncate mt-0.5">Demo video + B-roll + beat + title</div>
              </div>
            </button>
          </div>
        </section>

        {/* Recent & Workspace Projects Grid */}
        <section aria-labelledby="project-hub-heading" className="min-h-0 flex-1 flex flex-col gap-3">
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Clock className="w-4 h-4 text-signal-500" />
              <h2 id="project-hub-heading" className="font-display text-sm font-bold text-ink">Your Projects</h2>
              <div className="flex items-center rounded-md bg-carbon-900 border border-[var(--hairline)] p-0.5 text-[10.5px] font-mono">
                <button
                  type="button"
                  onClick={() => {
                    setHubTab('active');
                    showProjectPage(0);
                  }}
                  className={`px-2 py-0.5 rounded transition-colors ${
                    hubTab === 'active'
                      ? 'bg-signal-500 text-signal-fg font-bold'
                      : 'text-ink-2 hover:text-ink'
                  }`}
                >
                  Active ({activeCount})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setHubTab('archived');
                    showProjectPage(0);
                  }}
                  className={`px-2 py-0.5 rounded transition-colors flex items-center gap-1 ${
                    hubTab === 'archived'
                      ? 'bg-signal-500 text-signal-fg font-bold'
                      : 'text-ink-2 hover:text-ink'
                  }`}
                >
                  <Archive className="w-3 h-3" />
                  Archived ({archivedCount})
                </button>
              </div>
              {pageCount > 1 && (
                <nav aria-label="Project pages" className="flex items-center gap-1.5">
                  <button
                    type="button"
                    title="Previous project page"
                    aria-label="Previous project page"
                    disabled={pageIndex === 0}
                    onClick={() => showProjectPage(pageIndex - 1)}
                    className="h-7 w-7 grid place-items-center rounded bg-carbon-900 border border-[var(--hairline)] text-ink-2 enabled:hover:text-ink enabled:hover:bg-carbon-850 disabled:opacity-40"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <span aria-live="polite" className="text-[10px] font-mono text-ink-2 whitespace-nowrap">
                    Page {pageIndex + 1} of {pageCount}
                  </span>
                  <button
                    type="button"
                    title="Next project page"
                    aria-label="Next project page"
                    disabled={pageIndex + 1 === pageCount}
                    onClick={() => showProjectPage(pageIndex + 1)}
                    className="h-7 w-7 grid place-items-center rounded bg-carbon-900 border border-[var(--hairline)] text-ink-2 enabled:hover:text-ink enabled:hover:bg-carbon-850 disabled:opacity-40"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </nav>
              )}
            </div>

            <div className="flex items-center gap-2">
              {projects.length > 0 && (
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    value={query}
                    aria-label="Search projects and exports"
                    onChange={(e) => {
                      setQuery(e.target.value);
                      showProjectPage(0);
                    }}
                    placeholder="Projects or exports"
                    className="h-7 w-44 pl-8 pr-2.5 rounded bg-carbon-900 border border-[var(--hairline)] focus:border-signal-500 outline-none text-[11px] text-ink placeholder:text-ink-muted"
                  />
                </div>
              )}
              <button
                onClick={() => void refreshHubData()}
                className="h-7 px-2.5 rounded bg-carbon-900 hover:bg-carbon-850 border border-[var(--hairline)] text-[11px] text-ink-2 hover:text-ink flex items-center gap-1.5"
                title="Refresh project list"
              >
                <RefreshCw className={`w-3 h-3 ${loadingProjects ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
              {window.shutdacut && (
                <button
                  onClick={() => window.shutdacut?.openWorkspaceFolder('projects')}
                  className="h-7 px-2.5 rounded bg-carbon-900 hover:bg-carbon-850 border border-[var(--hairline)] text-[11px] text-ink-2 hover:text-ink flex items-center gap-1.5"
                  title="Open Projects folder in Windows Explorer"
                >
                  <DuotoneFolder className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Projects Folder</span>
                </button>
              )}
            </div>
          </div>

          <div ref={projectAreaRef} className="min-h-0 min-w-0 flex-1 overflow-hidden">
            {filteredProjects.length === 0 ? (
              <div className="p-10 rounded-xl bg-carbon-900/70 border border-dashed border-[var(--hairline-strong)] text-center space-y-2">
                <DuotoneFilm className="w-8 h-8 text-ink-muted mx-auto" />
                <div className="font-display text-xs font-semibold text-ink">
                  {projects.length === 0
                    ? 'No saved projects yet'
                    : `No projects matching "${query}"`}
                </div>
                <p className="text-[11px] text-ink-2 max-w-md mx-auto">
                  {projects.length === 0
                    ? 'Click "Create Project" above to start your first timeline — press Ctrl+S inside the editor and your projects will appear here with visual thumbnails.'
                    : 'Try clearing your search filter to see all saved projects.'}
                </p>
              </div>
            ) : (
              <div
                className="grid content-start"
                style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridAutoRows: cardHeight, gap: PROJECT_GRID_GAP }}
              >
                {pageProjects.map((proj, idx) => {
                  const isConfirming = confirmDeletePath === proj.filePath;
                  return (
                    <article
                      key={proj.filePath}
                      onMouseLeave={() => {
                        if (isConfirming) setConfirmDeletePath(null);
                      }}
                      onBlur={(e) => {
                        if (isConfirming && !e.currentTarget.contains(e.relatedTarget)) setConfirmDeletePath(null);
                      }}
                      className="relative group rounded-xl bg-carbon-900 border border-[var(--hairline)] hover:border-signal-500/60 hover:shadow-[0_12px_28px_-12px_rgba(0,0,0,0.7)] overflow-hidden transition-all flex flex-col min-w-0"
                    >
                      <button
                        type="button"
                        aria-label={`Open ${proj.name}`}
                        onClick={() => void handleOpenFile(proj.filePath)}
                        className="absolute inset-0 z-10 rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-signal-500"
                      />
                      {/* Project Thumbnail Area */}
                      <div className="relative flex-1 min-h-0 bg-[#0B0D12] overflow-hidden">
                        {proj.thumbnailDataUrl ? (
                          <img
                            src={proj.thumbnailDataUrl}
                            alt=""
                            className="w-full h-full object-cover object-[50%_20%] group-hover:scale-[1.03] transition-transform duration-300"
                          />
                        ) : (
                          <div
                            className={`w-full h-full bg-gradient-to-br ${CARD_GRADIENTS[(firstProject + idx) % CARD_GRADIENTS.length]} flex flex-col items-center justify-center gap-1.5`}
                          >
                            <BrandMark size={38} className="opacity-85" />
                            <span className="text-[10px] font-mono uppercase tracking-widest text-white/70">
                              {proj.aspectRatio || '16:9'} Timeline
                            </span>
                          </div>
                        )}

                        <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/20 pointer-events-none" />

                        {/* Combined Frosted Format Pill (Top-Left) */}
                        <div className="absolute top-2 left-2 flex items-center gap-1 px-2 py-0.5 rounded-md bg-black/65 backdrop-blur-md border border-white/10 text-[10px] font-mono text-white/95">
                          <span>{proj.aspectRatio || '16:9'}</span>
                          {proj.fps && (
                            <>
                              <span className="text-white/35">·</span>
                              <span className="text-white/80">{proj.fps}fps</span>
                            </>
                          )}
                        </div>

                        {/* Bottom-right Duration Badge */}
                        <div className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded-md bg-black/65 backdrop-blur-md border border-white/10 text-[10px] font-mono text-white/95">
                          {formatDuration(proj.durationMs)}
                        </div>

                        {/* Hover Quick Actions */}
                        <div className="absolute z-20 top-2 right-2 flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                          <button
                            onClick={(e) => void handleArchiveToggle(e, proj)}
                            className="p-1.5 rounded-md bg-black/70 backdrop-blur-md border border-white/10 hover:bg-amber-500 text-white hover:text-[#0C0D0F] transition-colors"
                            title={proj.archived ? 'Restore from Archive' : 'Move to Archive'}
                          >
                            {proj.archived ? <ArchiveRestore className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            onClick={(e) => void handleDuplicate(e, proj.filePath)}
                            className="p-1.5 rounded-md bg-black/70 backdrop-blur-md border border-white/10 hover:bg-signal-500 text-white hover:text-signal-fg transition-colors"
                            title="Duplicate Project"
                          >
                            <DuotoneCopy className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              window.shutdacut?.revealInFolder(proj.filePath);
                            }}
                            className="p-1.5 rounded-md bg-black/70 backdrop-blur-md border border-white/10 hover:bg-carbon-700 text-white transition-colors"
                            title="Show in Explorer"
                          >
                            <DuotoneFolder className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={(e) => void handleDelete(e, proj.filePath)}
                            className={`p-1.5 rounded-md border border-white/10 transition-colors ${
                              isConfirming
                                ? 'bg-rose-600 text-white px-2 text-[10px] font-bold'
                                : 'bg-black/70 backdrop-blur-md hover:bg-rose-600 text-white'
                            }`}
                            title={isConfirming ? 'Click again to move to Recycle Bin' : 'Delete Project'}
                          >
                            {isConfirming ? 'Confirm?' : <Trash2 className="w-3 h-3" />}
                          </button>
                        </div>
                      </div>

                      {/* Card Footer Metadata — Full-Width Title + Clean Meta Row */}
                      <div className="shrink-0 px-3 py-2.5 space-y-1">
                        <div
                          className="font-display text-[13px] font-semibold text-ink truncate group-hover:text-signal-500 transition-colors leading-snug"
                          title={proj.name}
                        >
                          {proj.name}
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[10.5px] text-ink-muted">
                          <div className="flex items-center gap-1.5 min-w-0 truncate">
                            <span className="truncate">
                              {proj.clipCount ?? 0} clips
                              {proj.exportPaths && proj.exportPaths.length > 0
                                ? ` · ${proj.exportPaths.length} export${proj.exportPaths.length > 1 ? 's' : ''}`
                                : ''}
                            </span>
                            <span className="text-ink-muted/40">·</span>
                            <span className="shrink-0">{formatRelativeTime(proj.updatedAt)}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setViewFiles(proj)}
                            className="relative z-20 shrink-0 px-1.5 py-0.5 rounded bg-carbon-850 hover:bg-signal-500/15 border border-[var(--hairline)] hover:border-signal-500/40 text-[10px] font-medium text-ink-2 hover:text-signal-500 transition-colors"
                            aria-label={'Files and exports for ' + proj.name}
                          >
                            Files &amp; Exports
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </main>

      {/* Bottom Workspace Footer */}
      <footer className="h-10 shrink-0 studio-panel px-4 flex items-center justify-between gap-3 text-[11px] text-ink-2 mt-[var(--shell-gap)]">
        <div className="flex items-center gap-2 min-w-0">
          <FolderCog className="w-3.5 h-3.5 text-signal-500 shrink-0" />
          <span className="truncate font-mono text-[10.5px]">
            Workspace: {workspaceInfo?.rootDir || 'Videos\\ShutDaCut'}
          </span>
          {window.shutdacut && (
            <button
              onClick={() => void handleChangeWorkspace()}
              className="px-2 py-0.5 rounded bg-carbon-850 hover:bg-carbon-800 border border-[var(--hairline)] text-[10px] text-ink-2 hover:text-ink shrink-0"
            >
              Change
            </button>
          )}
        </div>

        <a
          href="https://buymeacoffee.com/shubzworld"
          target="_blank"
          rel="noopener noreferrer"
          className="h-6 px-2.5 rounded-md bg-carbon-850 hover:bg-carbon-800 border border-[var(--hairline)] hover:border-amber-400/40 text-ink-2 hover:text-amber-300 text-[10.5px] font-medium inline-flex items-center gap-1.5 transition-colors shrink-0"
        >
          <DuotoneCoffee className="w-3.5 h-3.5 text-amber-400" />
          <span>Support ShutDaCut</span>
        </a>
      </footer>
    </div>
  );
};
