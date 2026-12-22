import React, { useCallback, useEffect, useState } from 'react';
import { IconContext } from '@phosphor-icons/react';
import { AppearanceModal } from './components/AppearanceModal';
import { CommandPalette } from './components/CommandPalette';
import { ExportModal } from './components/ExportModal';
import { HelpModal } from './components/HelpModal';
import { InspectorPanel } from './components/InspectorPanel';
import { McpModal } from './components/McpModal';
import { MediaPool } from './components/MediaPool';
import { PasteAttributesModal } from './components/PasteAttributesModal';
import { PreviewStage } from './components/PreviewStage';
import { ProjectHub } from './components/ProjectHub';
import { ScriptPanel } from './components/ScriptPanel';
import { StartupSplash } from './components/StartupSplash';
import { resolveIconWeight } from './components/StudioIcons';
import { TimelineDock } from './components/TimelineDock';
import { TopBar } from './components/TopBar';
import { installMcpRendererBridge } from './engine/mcpHandler';
import { getPlayheadMs } from './engine/playheadClock';
import { projectPayload, useEditorStore } from './store/editorStore';

export default function App() {
  const {
    appView,
    theme,
    iconPack,
    previewTheme,
    previewIconPack,
    showMediaPool,
    showScriptPanel,
    showInspector,
    capabilities,
    setCapabilities,
    toasts,
    dismissToast,
  } = useEditorStore();

  // Startup cinema motion ident (Precision Cut · ~3.15s ready-aware)
  const [splashKey, setSplashKey] = useState(0);
  const [splashVisible, setSplashVisible] = useState(true);
  const [splashPlaySound, setSplashPlaySound] = useState(false);
  const [capabilitiesReady, setCapabilitiesReady] = useState(false);

  const handleSplashComplete = useCallback(() => {
    setSplashVisible(false);
  }, []);

  // Resizable panel dimensions
  const [mediaW, setMediaW] = useState(264);
  const [scriptW, setScriptW] = useState(282);
  const [inspectorW, setInspectorW] = useState(314);
  const [timelineH, setTimelineH] = useState(314);

  // Apply saved theme, layout & corner attributes on mount & detect FFmpeg / NVENC capabilities
  useEffect(() => {
    const st = useEditorStore.getState();
    document.documentElement.setAttribute('data-theme', st.theme);
    if (st.layoutMode === 'auto') document.documentElement.removeAttribute('data-layout');
    else document.documentElement.setAttribute('data-layout', st.layoutMode);
    if (st.cornerStyle === 'auto') document.documentElement.removeAttribute('data-corners');
    else document.documentElement.setAttribute('data-corners', st.cornerStyle);
    if (window.shutdacut) {
      window.shutdacut
        .getCapabilities()
        .then((caps) => {
          setCapabilities(caps);
        })
        .catch(() => {})
        .finally(() => {
          setCapabilitiesReady(true);
        });
    } else {
      setCapabilities({
        ffmpegAvailable: false,
        ffprobeAvailable: false,
        nvencAvailable: false,
        encoderLabel: 'Browser Preview',
      });
      setCapabilitiesReady(true);
    }
    const disposeMcp = installMcpRendererBridge();
    return () => {
      disposeMcp();
    };
  }, [setCapabilities]);

  // Global pro NLE keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const ctrl = e.ctrlKey || e.metaKey;
      const s = useEditorStore.getState();

      // While on Project Hub, only allow ? (Help Guide) and Esc
      if (s.appView === 'hub') {
        const targetHub = e.target as HTMLElement | null;
        const inHubInput =
          targetHub &&
          (targetHub.tagName === 'INPUT' || targetHub.tagName === 'TEXTAREA' || targetHub.isContentEditable);
        if (e.key === 'Escape' && s.mcpModalOpen) {
          s.setMcpModalOpen(false);
        } else if (e.key === 'Escape' && s.appearanceModalOpen) {
          s.setAppearanceModalOpen(false);
        } else if (e.key === 'Escape' && s.helpModalOpen) {
          s.setHelpModalOpen(false);
        } else if (!inHubInput && e.key === '?' && !ctrl) {
          e.preventDefault();
          s.setHelpModalOpen(!s.helpModalOpen);
        }
        return;
      }

      // Allow Escape to close ExportModal cleanly when not actively encoding
      if (s.exportModalOpen) {
        if (e.key === 'Escape' && !s.isExporting) {
          e.preventDefault();
          s.setExportModalOpen(false);
        }
        return;
      }
      if (s.isExporting) return;

      // Command palette works even while focused inside an input (never during export!)
      if (ctrl && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        s.setCommandPaletteOpen(!s.commandPaletteOpen);
        return;
      }

      if (s.commandPaletteOpen && e.key !== 'Escape') return;

      // Block destructive timeline shortcuts whenever a modal overlay is open (Escape still closes it!)
      const anyModalOpen =
        s.helpModalOpen ||
        s.appearanceModalOpen ||
        s.mcpModalOpen ||
        s.pasteAttributesModalOpen;
      if (anyModalOpen && e.key !== 'Escape') return;

      const target = e.target as HTMLElement | null;
      const inputType = target?.tagName === 'INPUT' ? ((target as HTMLInputElement).type || 'text').toLowerCase() : '';
      const isNonTypingControl =
        target?.tagName === 'INPUT' &&
        ['range', 'checkbox', 'radio', 'button', 'submit', 'color'].includes(inputType);
      const inTextInput =
        Boolean(target) &&
        !isNonTypingControl &&
        (target!.tagName === 'INPUT' ||
          target!.tagName === 'TEXTAREA' ||
          target!.isContentEditable);
      const inSelect = target?.tagName === 'SELECT';
      const key = e.key.toLowerCase();

      // Always allow Ctrl+S / Ctrl+O / Ctrl+E inside text inputs; inside <select> allow all Ctrl shortcuts + Space (blurring the dropdown)
      if (inTextInput && !(ctrl && (key === 's' || key === 'o' || key === 'e'))) {
        if (e.key === 'Escape') {
          target?.blur();
        }
        return;
      }
      if (inSelect && !ctrl && e.code !== 'Space') {
        if (e.key === 'Escape') {
          target?.blur();
        }
        return;
      }
      if ((isNonTypingControl || inSelect) && e.code === 'Space') {
        target?.blur();
      }
      if (e.code === 'Space') {
        e.preventDefault();
        s.togglePlay();
      } else if (key === 'v' && !ctrl) {
        s.setActiveTool('select');
      } else if (key === 'b' && !ctrl) {
        s.setActiveTool(s.activeTool === 'blade' ? 'select' : 'blade');
      } else if (key === 'y' && !ctrl) {
        s.setActiveTool(s.activeTool === 'slip' ? 'select' : 'slip');
      } else if (key === 'z' && e.shiftKey && !ctrl) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('shutdacut:fit-timeline'));
      } else if ((e.key === '=' || e.key === '+') && !ctrl) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('shutdacut:zoom-timeline', { detail: 1.35 }));
      } else if (e.key === '-' && !ctrl) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('shutdacut:zoom-timeline', { detail: 1 / 1.35 }));
      } else if (key === 'c' && !ctrl) {
        e.preventDefault();
        s.splitAtPlayhead();
      } else if (key === 'q' && !ctrl) {
        e.preventDefault();
        s.rippleTrimStartToPlayhead();
      } else if (key === 'w' && !ctrl) {
        e.preventDefault();
        s.rippleTrimEndToPlayhead();
      } else if (key === 'e' && !ctrl) {
        e.preventDefault();
        s.toggleSelectedClipsDisabled();
      } else if (key === 'n' && !ctrl) {
        s.setSnapEnabled(!s.snapEnabled);
      } else if (key === 'r' && !ctrl) {
        s.setRippleMode(!s.rippleMode);
      } else if (key === 'm' && !ctrl) {
        s.addMarker();
      } else if (key === 'i' && !ctrl) {
        s.setInPoint();
      } else if (key === 'o' && !ctrl) {
        s.setOutPoint();
      } else if (e.key === '?' && !ctrl) {
        e.preventDefault();
        s.setHelpModalOpen(!s.helpModalOpen);
      } else if (e.key === '[' && !ctrl) {
        s.togglePanel('media');
      } else if (e.key === ']' && !ctrl) {
        s.togglePanel('inspector');
      } else if (ctrl && e.shiftKey && key === 'a') {
        e.preventDefault();
        s.extractAudioFromClips();
      } else if (ctrl && key === 'a') {
        e.preventDefault();
        s.selectAllClips();
      } else if (ctrl && e.shiftKey && key === 'c') {
        e.preventDefault();
        s.copyClipAttributes();
      } else if (ctrl && e.shiftKey && key === 'v') {
        e.preventDefault();
        s.openPasteAttributesModal();
      } else if (ctrl && e.altKey && key === 'v') {
        e.preventDefault();
        s.openPasteAttributesModal();
      } else if (ctrl && e.shiftKey && key === 'g') {
        e.preventDefault();
        s.ungroupSelectedClips();
      } else if (ctrl && !e.shiftKey && key === 'g') {
        e.preventDefault();
        s.groupSelectedClips();
      } else if (ctrl && key === 'c') {
        e.preventDefault();
        s.copySelectedClips();
      } else if (ctrl && key === 'x') {
        e.preventDefault();
        s.cutSelectedClips();
      } else if (ctrl && key === 'v') {
        e.preventDefault();
        s.pasteClipsAtPlayhead();
      } else if (e.key === 'Escape') {
        if (s.mcpModalOpen) {
          s.setMcpModalOpen(false);
        } else if (s.appearanceModalOpen) {
          s.setAppearanceModalOpen(false);
        } else if (s.pasteAttributesModalOpen) {
          s.setPasteAttributesModalOpen(false);
        } else if (s.helpModalOpen) {
          s.setHelpModalOpen(false);
        } else if (s.commandPaletteOpen) {
          s.setCommandPaletteOpen(false);
        } else if (!s.exportModalOpen) {
          s.clearSelection();
        }
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selectedClipIds.length > 0) {
        e.preventDefault();
        s.deleteSelectedClips();
      } else if (ctrl && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) s.redo();
        else s.undo();
      } else if (ctrl && key === 'y') {
        e.preventDefault();
        s.redo();
      } else if (key === 'd' && e.shiftKey && !ctrl) {
        e.preventDefault();
        const cur = s.clips.find((c) => c.id === s.selectedClipId);
        if (cur && (cur.kind === 'video' || cur.kind === 'image')) {
          const hasTr = Boolean(cur.transitionIn && cur.transitionIn.type !== 'none');
          s.setSelectedClipTransition(hasTr ? 'none' : 'dissolve', 500);
        }
      } else if (ctrl && key === 'd') {
        e.preventDefault();
        s.duplicateSelectedClip();
      } else if (ctrl && key === 'e') {
        e.preventDefault();
        s.setExportModalOpen(true);
      } else if (ctrl && key === 's') {
        e.preventDefault();
        const payload = JSON.stringify(s.getProjectPayload(), null, 2);
        if (window.shutdacut) {
          const forceSaveAs = e.shiftKey;
          window.shutdacut
            .saveProjectFile(payload, s.projectName, s.currentProjectPath, forceSaveAs)
            .then((saved) => {
              if (saved) {
                s.setCurrentProjectPath(saved);
                const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                s.setLastSavedText(`Saved ${t}`);
                s.pushToast(
                  forceSaveAs || !s.currentProjectPath
                    ? `Saved to ${saved.split(/[\\/]/).slice(-2).join('/')}`
                    : 'Project saved',
                  'success'
                );
              }
            }).catch(() => s.pushToast('Could not save. Check disk space or try Save As.', 'error'));
        } else {
          localStorage.setItem('shutdacut-project', payload);
          s.setLastSavedText('Saved locally');
          s.pushToast('Project saved locally', 'success');
        }
      } else if (ctrl && key === 'o') {
        e.preventDefault();
        if (window.shutdacut) {
          window.shutdacut
            .openProjectFile()
            .then((res) => {
              if (!res) return;
              if (s.loadProjectJson(res.json)) {
                s.setCurrentProjectPath(res.filePath);
                s.setLastSavedText('Opened');
                s.pushToast(`Opened ${res.filePath.split(/[\\/]/).pop()}`, 'success');
              } else {
                s.pushToast('Could not open project — file is invalid or corrupted.', 'error');
              }
            })
            .catch(() => s.pushToast('Could not read the selected project file.', 'error'));
        }
      } else if (e.key === 'Home') {
        e.preventDefault();
        s.setIsPlaying(false);
        s.setPlayheadMs(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        s.setIsPlaying(false);
        s.setPlayheadMs(s.getTimelineDurationMs());
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const frameMs = 1000 / Math.max(1, s.fps || 30);
        s.setPlayheadMs(Math.max(0, getPlayheadMs() - (e.shiftKey ? frameMs * 5 : frameMs)));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        const frameMs = 1000 / Math.max(1, s.fps || 30);
        s.setPlayheadMs(getPlayheadMs() + (e.shiftKey ? frameMs * 5 : frameMs));
      } else if (key === 'k' && !ctrl) {
        s.setIsPlaying(false);
        s.setPlaybackRate(1);
      } else if (key === 'l' && !ctrl) {
        s.setIsPlaying(true);
        s.setPlaybackRate(s.isPlaying ? Math.min(4, s.playbackRate * 2) : 1);
      } else if (key === 'j' && !ctrl) {
        s.setIsPlaying(false);
        s.setPlayheadMs(Math.max(0, getPlayheadMs() - 1000));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Snapshot the outgoing project even when the user switches before the timer fires.
  useEffect(() => {
    const bridge = window.shutdacut;
    if (!bridge) return;
    type State = ReturnType<typeof useEditorStore.getState>;
    let lastSaved = '';
    const serialize = (s: State) => {
      if (!s.assets.length && !s.clips.length && !s.markers.length && !s.undoStack.length) return '';
      return JSON.stringify(projectPayload(s));
    };
    const backup = (s: State) => {
      const json = serialize(s);
      if (!json || json === lastSaved) return;
      bridge.writeAutosave(json, s.currentProjectPath)
        .then(() => { lastSaved = json; })
        .catch(() => s.pushToast('Recovery backup failed. Save a copy before closing.', 'error'));
    };
    const unsubscribe = useEditorStore.subscribe((next, prev) => {
      if (
        next.projectId !== prev.projectId ||
        next.currentProjectPath !== prev.currentProjectPath ||
        (prev.appView === 'editor' && next.appView === 'hub')
      ) {
        backup(prev);
      }
    });
    const close = () => {
      const s = useEditorStore.getState();
      const json = serialize(s);
      if (!json || json === lastSaved) return;
      try {
        bridge.writeExitAutosave(json, s.currentProjectPath);
      } catch {
        // Never trap the Electron window unclosable via window.confirm inside beforeunload
      }
    };
    const timer = window.setInterval(() => backup(useEditorStore.getState()), 45_000);
    window.addEventListener('beforeunload', close);
    return () => { unsubscribe(); window.clearInterval(timer); window.removeEventListener('beforeunload', close); };
  }, []);

  // Smooth RAF-coalesced splitter drag helper (zero text-selection jitter)
  const startSplitter = (
    axis: 'x' | 'y',
    startVal: number,
    dir: 1 | -1,
    min: number,
    max: number,
    setter: (v: number) => void
  ) => (e: React.PointerEvent) => {
    e.preventDefault();
    const startPos = axis === 'x' ? e.clientX : e.clientY;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = axis === 'x' ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';
    let rafId: number | null = null;
    let latestPos = startPos;

    const onMove = (ev: PointerEvent) => {
      latestPos = axis === 'x' ? ev.clientX : ev.clientY;
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        const next = Math.max(min, Math.min(max, startVal + (latestPos - startPos) * dir));
        setter(Math.round(next));
      });
    };
    const onUp = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const replayIntroWithSound = () => {
    setSplashPlaySound(true);
    setSplashKey((k) => k + 1);
    setSplashVisible(true);
  };

  const resolvedIconWeight = resolveIconWeight(previewTheme ?? theme, previewIconPack ?? iconPack);

  return (
    <IconContext.Provider value={{ weight: resolvedIconWeight }}>
      <div
        className={`w-screen h-screen flex flex-col overflow-hidden text-ink ${
          appView === 'editor' ? 'studio-shell' : 'bg-carbon-900'
        }`}
      >
        {appView === 'hub' ? (
          <ProjectHub onReplayIntro={replayIntroWithSound} />
        ) : (
          <>
            <TopBar />

            {/* Resizable Upper Workspace */}
            <div className="flex-1 min-h-0 flex overflow-hidden">
              {showMediaPool && (
                <>
                  <MediaPool width={mediaW} />
                  <div
                    className="splitter-v"
                    onPointerDown={startSplitter('x', mediaW, 1, 220, 420, setMediaW)}
                    title="Drag to resize Media Pool"
                  />
                </>
              )}

              {showScriptPanel && (
                <>
                  <ScriptPanel width={scriptW} />
                  <div
                    className="splitter-v"
                    onPointerDown={startSplitter('x', scriptW, 1, 210, 440, setScriptW)}
                    title="Drag to resize Script Panel"
                  />
                </>
              )}

              <PreviewStage />

              {showInspector && (
                <>
                  <div
                    className="splitter-v"
                    onPointerDown={startSplitter('x', inspectorW, -1, 270, 420, setInspectorW)}
                    title="Drag to resize Inspector"
                  />
                  <InspectorPanel width={inspectorW} />
                </>
              )}
            </div>

            {/* Horizontal Splitter between Monitor & Timeline */}
            <div
              className="splitter-h"
              onPointerDown={startSplitter('y', timelineH, -1, 200, 520, setTimelineH)}
              title="Drag to resize Timeline"
            />

            {/* Bottom Pro Multi-Track Timeline + Stereo Audio VU Meter */}
            <TimelineDock height={timelineH} />

            <CommandPalette />
            <ExportModal />
            <PasteAttributesModal />
          </>
        )}

        <AppearanceModal />
        <McpModal />
        <HelpModal />

        {splashVisible && (
          <StartupSplash
            key={splashKey}
            playSound={splashPlaySound}
            ready={capabilitiesReady}
            statusLabel={
              capabilities.nvencAvailable
                ? 'Hardware GPU Ready'
                : capabilities.ffmpegAvailable
                  ? 'Studio Engine Ready'
                  : 'Studio Ready'
            }
            onComplete={handleSplashComplete}
          />
        )}

        {/* Subtle Toast Notifications */}
        {toasts.length > 0 && (
          <div className="fixed bottom-4 right-16 z-50 flex flex-col gap-1.5 pointer-events-none">
            {toasts.map((t) => (
              <button
                key={t.id}
                onClick={() => dismissToast(t.id)}
                className={`pointer-events-auto px-3 py-1.5 rounded text-xs font-medium shadow-xl border text-left ${
                  t.tone === 'success'
                    ? 'bg-carbon-800 border-emerald-500/50 text-emerald-300'
                    : t.tone === 'error'
                      ? 'bg-carbon-800 border-rose-500/50 text-rose-300'
                      : 'bg-carbon-800 border-[var(--hairline-strong)] text-[#F1F3F5]'
                }`}
              >
                {t.message}
              </button>
            ))}
          </div>
        )}
      </div>
    </IconContext.Provider>
  );
}
