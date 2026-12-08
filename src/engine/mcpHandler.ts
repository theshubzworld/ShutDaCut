import {
  ASPECT_RATIO_DIMENSIONS,
  type AspectRatioId,
  type CaptionPresetId,
  type ClipColor,
  type ClipTransform,
  type ClipVideoFx,
  type ExportConfig,
  type ExportPresetId,
  type GroqWhisperModel,
  type McpRpcRequest,
  type McpRpcResponse,
  type TransitionTypeId,
} from '../../shared/types';
import { TITLE_TEMPLATES } from '../../shared/titles';
import {
  useEditorStore,
  type CornerStyleMode,
  type IconPackMode,
  type LayoutFeelMode,
  type StudioThemeId,
} from '../store/editorStore';
import { getPlayheadMs } from './playheadClock';
import { renderTitleOverlaysForExport } from './titleExporter';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function summarizeTimeline() {
  const s = useEditorStore.getState();
  return {
    appView: s.appView,
    projectName: s.projectName,
    currentProjectPath: s.currentProjectPath,
    aspectRatio: s.aspectRatio,
    fps: s.fps,
    nativeWidth: s.nativeWidth,
    nativeHeight: s.nativeHeight,
    durationMs: s.getTimelineDurationMs(),
    playheadMs: Math.round(getPlayheadMs()),
    inPointMs: s.inPointMs,
    outPointMs: s.outPointMs,
    selectedClipIds: s.selectedClipIds,
    theme: s.theme,
    iconPack: s.iconPack,
    layoutMode: s.layoutMode,
    cornerStyle: s.cornerStyle,
    tracks: s.tracks.map((t) => ({
      id: t.id,
      name: t.name,
      shortLabel: t.shortLabel,
      type: t.type,
      muted: t.muted,
      hidden: t.hidden,
      locked: t.locked,
    })),
    assets: s.assets.map((a) => ({
      id: a.id,
      name: a.name,
      kind: a.kind,
      filePath: a.filePath,
      durationMs: a.durationMs,
      width: a.width,
      height: a.height,
      fps: a.fps,
      hasAudio: a.hasAudio,
    })),
    clips: s.clips.map((c) => ({
      id: c.id,
      name: c.name,
      kind: c.kind,
      trackId: c.trackId,
      assetId: c.assetId,
      startMs: c.timelineStartMs,
      durationMs: c.durationMs,
      endMs: c.timelineStartMs + c.durationMs,
      speed: c.speed,
      volume: c.volume,
      disabled: Boolean(c.disabled),
      isAdjustmentLayer: c.kind === 'adjustment',
      text: c.textStyle?.text,
      subtitle: c.textStyle?.subtitle,
      titleTemplate: c.textStyle?.titleTemplate,
      captionPreset: c.textStyle?.preset,
      colorLook: c.color?.look,
      lutName: c.color?.lutName,
      transitionIn: c.transitionIn,
      transform: {
        x: c.transform.x,
        y: c.transform.y,
        scale: c.transform.scale,
        rotation: c.transform.rotation,
        opacity: c.transform.opacity,
        fit: c.transform.fit,
      },
      videoFx: c.videoFx,
    })),
    markers: s.markers,
  };
}

function requestCanvasCapture(): Promise<{ dataUrl: string; width: number; height: number } | null> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, 3000);
    window.dispatchEvent(
      new CustomEvent('shutdacut:mcp-capture-frame', {
        detail: {
          resolve: (val: { dataUrl: string; width: number; height: number } | null) => {
            if (!settled) {
              settled = true;
              window.clearTimeout(timer);
              resolve(val);
            }
          },
        },
      })
    );
  });
}

async function executeMcpMethod(
  method: string,
  p: Record<string, unknown>
): Promise<{ data: unknown; summary?: string }> {
  const s = useEditorStore.getState();

  switch (method) {
    case 'get_studio_status': {
      const ws = window.shutdacut ? await window.shutdacut.getWorkspaceInfo() : null;
      return {
        data: {
          appView: s.appView,
          projectName: s.projectName,
          currentProjectPath: s.currentProjectPath,
          aspectRatio: s.aspectRatio,
          fps: s.fps,
          clipCount: s.clips.length,
          assetCount: s.assets.length,
          durationMs: s.getTimelineDurationMs(),
          playheadMs: Math.round(getPlayheadMs()),
          capabilities: s.capabilities,
          appearance: {
            theme: s.theme,
            iconPack: s.iconPack,
            layoutMode: s.layoutMode,
            cornerStyle: s.cornerStyle,
          },
          workspace: ws,
        },
        summary: `${s.appView} · ${s.projectName} (${s.clips.length} clips)`,
      };
    }

    case 'get_timeline_state': {
      const state = summarizeTimeline();
      return { data: state, summary: `${state.clips.length} clips · ${(state.durationMs / 1000).toFixed(1)}s` };
    }

    case 'create_project': {
      const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'AI Studio Cut';
      const aspectRatio = (['16:9', '9:16', '1:1', '4:5'].includes(String(p.aspectRatio))
        ? String(p.aspectRatio)
        : '16:9') as AspectRatioId;
      const fps = Number(p.fps) === 60 ? 60 : 30;
      s.startNewProject(name, aspectRatio, fps);
      s.pushToast(`MCP: Created "${name}" (${aspectRatio} · ${fps}fps)`, 'success');
      return {
        data: summarizeTimeline(),
        summary: `Created "${name}" (${aspectRatio} · ${fps}fps)`,
      };
    }

    case 'open_project': {
      const filePath = typeof p.filePath === 'string' ? p.filePath.trim() : '';
      if (!filePath || !window.shutdacut) throw new Error('filePath is required');
      const res = await window.shutdacut.openProjectFile(filePath);
      if (!res || !s.loadProjectJson(res.json)) {
        throw new Error(`Could not open project at: ${filePath}`);
      }
      s.setCurrentProjectPath(res.filePath);
      s.setAppView('editor');
      s.setLastSavedText('Opened via MCP');
      s.pushToast(`MCP: Opened ${res.filePath.split(/[\\/]/).pop()}`, 'success');
      return {
        data: summarizeTimeline(),
        summary: `Opened ${res.filePath.split(/[\\/]/).pop()}`,
      };
    }

    case 'save_project': {
      if (!window.shutdacut) throw new Error('Electron bridge unavailable');
      const explicitPath = typeof p.filePath === 'string' && p.filePath.trim() ? p.filePath.trim() : undefined;
      const payload = JSON.stringify(s.getProjectPayload(), null, 2);
      const savedPath = await window.shutdacut.saveProjectDirect(
        payload,
        s.projectName,
        explicitPath || s.currentProjectPath || undefined
      );
      s.setCurrentProjectPath(savedPath);
      s.setLastSavedText('Saved via MCP');
      s.pushToast(`MCP: Saved project to ${savedPath.split(/[\\/]/).pop()}`, 'success');
      return { data: { savedPath }, summary: `Saved ${savedPath.split(/[\\/]/).pop()}` };
    }

    case 'import_media': {
      if (!window.shutdacut) throw new Error('Electron bridge unavailable');
      const paths = Array.isArray(p.filePaths)
        ? p.filePaths.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : typeof p.filePath === 'string' && p.filePath.trim()
          ? [p.filePath.trim()]
          : [];
      if (paths.length === 0) throw new Error('Provide filePaths (array of local media file paths)');
      if (s.appView === 'hub') s.setAppView('editor');

      const probed = [];
      const lightweight = paths.length > 12;
      for (const fp of paths) {
        const asset = await window.shutdacut.probeMediaFile(fp, { lightweight });
        probed.push(asset);
      }
      useEditorStore.getState().addAssets(probed);

      const addToTimeline = p.addToTimeline !== false;
      const preferredTrackId = typeof p.trackId === 'string' ? p.trackId : undefined;
      let cursorMs = typeof p.startMs === 'number' ? Math.max(0, p.startMs) : undefined;
      if (addToTimeline) {
        for (const asset of probed) {
          useEditorStore.getState().addAssetToTimeline(asset.id, preferredTrackId, cursorMs);
          if (cursorMs !== undefined) cursorMs += asset.durationMs;
        }
      }
      useEditorStore.getState().pushToast(`MCP: Imported ${probed.length} media file(s)`, 'success');
      return {
        data: {
          importedAssets: probed.map((a) => ({
            id: a.id,
            name: a.name,
            kind: a.kind,
            durationMs: a.durationMs,
            width: a.width,
            height: a.height,
          })),
          timeline: summarizeTimeline(),
        },
        summary: `Imported ${probed.length} file(s)${addToTimeline ? ' onto timeline' : ''}`,
      };
    }

    case 'load_sample_kit': {
      if (!window.shutdacut) throw new Error('Electron bridge unavailable');
      if (s.appView === 'hub') s.startNewProject('MCP Sample Studio', '16:9', 30);
      const samples = await window.shutdacut.generateSampleMedia();
      const st = useEditorStore.getState();
      st.addAssets(samples);
      const hook = samples.find((m) => m.name.includes('Hook'));
      const broll = samples.find((m) => m.name.includes('Broll'));
      const beat = samples.find((m) => m.kind === 'audio');
      if (hook) st.addAssetToTimeline(hook.id, 'track-v1', 0);
      if (broll) st.addAssetToTimeline(broll.id, 'track-v2', 2400);
      if (beat) st.addAssetToTimeline(beat.id, 'track-a2', 0);
      st.addTextClip('Built with ShutDaCut MCP.', 'minimal', 400, 2600);
      st.pushToast('MCP: Loaded sample reel kit', 'success');
      return { data: summarizeTimeline(), summary: 'Loaded sample kit on timeline' };
    }

    case 'add_clip_to_timeline': {
      const assetId = typeof p.assetId === 'string' ? p.assetId : '';
      if (!assetId) throw new Error('assetId is required');
      if (s.appView === 'hub') s.setAppView('editor');
      const trackId = typeof p.trackId === 'string' ? p.trackId : undefined;
      const startMs = typeof p.startMs === 'number' ? Math.max(0, p.startMs) : undefined;
      s.addAssetToTimeline(assetId, trackId, startMs);
      return { data: summarizeTimeline(), summary: `Added asset ${assetId} to timeline` };
    }

    case 'edit_clip': {
      const clipId = typeof p.clipId === 'string' ? p.clipId : s.selectedClipId || '';
      const target = s.clips.find((c) => c.id === clipId);
      if (!target) throw new Error(`Clip not found: ${clipId || '(none selected)'}`);

      s.commitHistorySnapshot();

      if (typeof p.startMs === 'number' || typeof p.trackId === 'string') {
        s.moveClip(
          target.id,
          typeof p.startMs === 'number' ? Math.max(0, p.startMs) : target.timelineStartMs,
          typeof p.trackId === 'string' ? p.trackId : target.trackId,
          false
        );
      }
      if (typeof p.trimLeftStartMs === 'number') {
        s.trimClipLeft(target.id, Math.max(0, p.trimLeftStartMs), false);
      }
      if (typeof p.durationMs === 'number') {
        s.trimClipRight(target.id, Math.max(50, p.durationMs), false);
      }

      const clipPatch: Record<string, unknown> = {};
      if (typeof p.speed === 'number') clipPatch.speed = Math.max(0.25, Math.min(8, p.speed));
      if (typeof p.volume === 'number') clipPatch.volume = Math.max(0, Math.min(2, p.volume));
      if (typeof p.disabled === 'boolean') clipPatch.disabled = p.disabled;
      if (typeof p.fadeInMs === 'number') clipPatch.fadeInMs = Math.max(0, p.fadeInMs);
      if (typeof p.fadeOutMs === 'number') clipPatch.fadeOutMs = Math.max(0, p.fadeOutMs);
      if (typeof p.name === 'string') clipPatch.name = p.name;
      if (Object.keys(clipPatch).length > 0) {
        s.updateClip(target.id, clipPatch, false);
      }

      if (p.transform && typeof p.transform === 'object') {
        s.updateClipTransform(target.id, p.transform as Partial<ClipTransform>);
      }
      if (typeof p.text === 'string' || typeof p.subtitle === 'string') {
        const textPatch: Record<string, unknown> = {};
        if (typeof p.text === 'string') textPatch.text = p.text;
        if (typeof p.subtitle === 'string') textPatch.subtitle = p.subtitle;
        s.updateClipTextStyle(target.id, textPatch);
      }

      s.selectClip(target.id, 'replace');
      s.pushToast(`MCP: Updated clip "${target.name}"`, 'info');
      return { data: summarizeTimeline(), summary: `Edited clip "${target.name}"` };
    }

    case 'split_clip': {
      const timeMs = typeof p.timeMs === 'number' ? Math.max(0, p.timeMs) : getPlayheadMs();
      const clipId = typeof p.clipId === 'string' ? p.clipId : undefined;
      s.setPlayheadMs(timeMs);
      if (clipId) {
        s.splitClipAtTime(clipId, timeMs);
      } else {
        s.splitAtPlayhead();
      }
      s.pushToast(`MCP: Split at ${(timeMs / 1000).toFixed(2)}s`, 'info');
      return { data: summarizeTimeline(), summary: `Split at ${(timeMs / 1000).toFixed(2)}s` };
    }

    case 'delete_clips': {
      const ids = Array.isArray(p.clipIds)
        ? p.clipIds.filter((x): x is string => typeof x === 'string')
        : typeof p.clipId === 'string'
          ? [p.clipId]
          : [];
      if (ids.length === 0) throw new Error('Provide clipIds to delete');
      const ripple = Boolean(p.ripple);
      s.selectClipIds(ids);
      s.setRippleMode(ripple);
      s.deleteSelectedClips();
      s.pushToast(`MCP: Deleted ${ids.length} clip(s)`, 'info');
      return { data: summarizeTimeline(), summary: `Deleted ${ids.length} clip(s)` };
    }

    case 'remove_silence': {
      if (!window.shutdacut) throw new Error('Electron bridge unavailable');
      const clipId = typeof p.clipId === 'string' ? p.clipId : undefined;
      const target =
        (clipId ? s.clips.find((c) => c.id === clipId) : null) ||
        s.clips.find((c) => c.id === s.selectedClipId && (c.kind === 'video' || c.kind === 'audio')) ||
        s.clips.find((c) => c.kind === 'video' || c.kind === 'audio');
      if (!target || !target.assetId) throw new Error('No video or audio clip found on timeline');
      const asset = s.assets.find((a) => a.id === target.assetId);
      if (!asset || !asset.hasAudio) throw new Error('Selected clip has no audio stream');

      const thresholdDb = typeof p.thresholdDb === 'number' ? p.thresholdDb : -35;
      const minSilenceMs = typeof p.minSilenceMs === 'number' ? p.minSilenceMs : 550;
      const paddingMs = typeof p.paddingMs === 'number' ? p.paddingMs : 110;
      const res = await window.shutdacut.detectSilence(asset.filePath, {
        thresholdDb,
        minSilenceMs,
        paddingMs,
      });
      if (res.ranges.length === 0) {
        return {
          data: { removedMs: 0, pauseCount: 0, message: `No silent pauses found below ${thresholdDb} dB` },
          summary: 'No silent pauses found',
        };
      }
      const removedMs = useEditorStore.getState().applySilenceCutsToClip(target.id, res.ranges);
      useEditorStore
        .getState()
        .pushToast(`MCP: Removed ${(removedMs / 1000).toFixed(2)}s across ${res.ranges.length} pauses`, 'success');
      return {
        data: { removedMs, pauseCount: res.ranges.length, timeline: summarizeTimeline() },
        summary: `Cut ${(removedMs / 1000).toFixed(2)}s (${res.ranges.length} pauses)`,
      };
    }

    case 'transcribe_and_caption': {
      if (!window.shutdacut) throw new Error('Electron bridge unavailable');
      const clipId = typeof p.clipId === 'string' ? p.clipId : undefined;
      const target =
        (clipId ? s.clips.find((c) => c.id === clipId) : null) ||
        s.clips.find((c) => c.kind === 'video' || c.kind === 'audio');
      if (!target || !target.assetId) throw new Error('No video/audio clip on timeline to transcribe');
      const asset = s.assets.find((a) => a.id === target.assetId);
      if (!asset || !asset.hasAudio) throw new Error('Clip has no audio stream');

      const apiKey = (await window.shutdacut.getGroqKey()).trim();
      if (!apiKey) {
        throw new Error('No Groq API key saved in ShutDaCut. Paste your free Groq key in the Script panel first.');
      }

      const mode = p.mode === 'lyrics' ? 'lyrics' : 'speech';
      const model = (p.model === 'whisper-large-v3' ? 'whisper-large-v3' : 'whisper-large-v3-turbo') as GroqWhisperModel;
      const language = typeof p.language === 'string' ? p.language : 'auto';
      const preset = (['hormozi', 'karaoke', 'minimal', 'neon', 'cinema'].includes(String(p.preset))
        ? String(p.preset)
        : mode === 'lyrics'
          ? 'hormozi'
          : 'karaoke') as CaptionPresetId;
      const wordsPerLine = typeof p.wordsPerLine === 'number' ? Math.max(1, Math.min(8, p.wordsPerLine)) : 4;

      const res = await window.shutdacut.transcribeGroq({
        filePath: asset.filePath,
        apiKey,
        model,
        mode,
        language,
      });
      if (!res.ok) throw new Error(res.error || 'Groq transcription failed');
      useEditorStore.getState().setTranscriptWordsFromGroq(target.id, res.words, preset, wordsPerLine);
      const captionCount = useEditorStore.getState().clips.filter((c) => c.kind === 'text').length;
      useEditorStore.getState().pushToast(`MCP: Added ${captionCount} synced ${preset} captions`, 'success');
      return {
        data: {
          wordCount: res.words.length,
          captionCount,
          language: res.language,
          fullText: res.fullText,
        },
        summary: `${res.words.length} words → ${captionCount} ${preset} captions`,
      };
    }

    case 'detect_beats': {
      const clipId = typeof p.clipId === 'string' ? p.clipId : undefined;
      const sensitivity = typeof p.sensitivity === 'number' ? p.sensitivity : 0.55;
      const count = await s.detectBeatsOnClip(clipId, sensitivity);
      return {
        data: { beatMarkerCount: count, markers: useEditorStore.getState().markers },
        summary: `Placed ${count} beat markers`,
      };
    }

    case 'list_title_templates': {
      const category = typeof p.category === 'string' ? p.category.toLowerCase() : 'all';
      const query = typeof p.query === 'string' ? p.query.toLowerCase().trim() : '';
      const limit = typeof p.limit === 'number' ? Math.max(1, Math.min(100, p.limit)) : 30;
      const filtered = TITLE_TEMPLATES.filter((t) => {
        if (category && category !== 'all' && t.category !== category) return false;
        if (query && !`${t.id} ${t.name} ${t.desc} ${t.category}`.toLowerCase().includes(query)) return false;
        return true;
      });
      return {
        data: {
          totalAvailable: TITLE_TEMPLATES.length,
          matched: filtered.length,
          templates: filtered.slice(0, limit).map((t) => ({
            id: t.id,
            name: t.name,
            category: t.category,
            desc: t.desc,
            defaultText: t.defaults.text,
            defaultSubtitle: t.defaults.subtitle,
            defaultDurationMs: t.defaultDurationMs,
          })),
        },
        summary: `${filtered.length} title templates matched`,
      };
    }

    case 'add_title': {
      if (s.appView === 'hub') s.setAppView('editor');
      const startMs = typeof p.startMs === 'number' ? Math.max(0, p.startMs) : getPlayheadMs();
      const durationMs = typeof p.durationMs === 'number' ? Math.max(300, p.durationMs) : undefined;
      const templateId = typeof p.templateId === 'string' && p.templateId.trim() ? p.templateId.trim() : '';
      const text = typeof p.text === 'string' ? p.text : undefined;
      const subtitle = typeof p.subtitle === 'string' ? p.subtitle : undefined;

      if (templateId) {
        const exists = TITLE_TEMPLATES.find((t) => t.id === templateId);
        if (!exists) throw new Error(`Unknown title templateId "${templateId}". Call list_title_templates first.`);
        s.addTitleClip(templateId, startMs);
        const latest = useEditorStore.getState().selectedClipId;
        if (latest) {
          if (text !== undefined || subtitle !== undefined) {
            useEditorStore.getState().updateClipTextStyle(latest, {
              ...(text !== undefined ? { text } : {}),
              ...(subtitle !== undefined ? { subtitle } : {}),
            });
          }
          if (durationMs !== undefined) {
            useEditorStore.getState().trimClipRight(latest, durationMs, false);
          }
        }
        useEditorStore.getState().pushToast(`MCP: Added "${exists.name}" title`, 'success');
        return { data: summarizeTimeline(), summary: `Added motion title "${exists.name}"` };
      }

      const preset = (['hormozi', 'karaoke', 'minimal', 'neon', 'cinema'].includes(String(p.preset))
        ? String(p.preset)
        : 'hormozi') as CaptionPresetId;
      s.addTextClip(text || 'New Headline', preset, startMs, durationMs || 2600);
      s.pushToast(`MCP: Added "${text || 'New Headline'}" title`, 'success');
      return { data: summarizeTimeline(), summary: `Added ${preset} title` };
    }

    case 'apply_color_and_fx': {
      if (p.createAdjustmentLayer) {
        const startMs = typeof p.startMs === 'number' ? Math.max(0, p.startMs) : 0;
        const durationMs =
          typeof p.durationMs === 'number'
            ? Math.max(500, p.durationMs)
            : Math.max(3000, s.getTimelineDurationMs());
        s.addAdjustmentLayer(startMs, durationMs);
      }

      const st = useEditorStore.getState();
      const clipId = typeof p.clipId === 'string' ? p.clipId : st.selectedClipId || undefined;
      const target =
        (clipId ? st.clips.find((c) => c.id === clipId) : null) ||
        st.clips.find((c) => c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment');
      if (!target) throw new Error('No visual clip or adjustment layer found to grade');

      st.selectClip(target.id, 'replace');
      if (p.color && typeof p.color === 'object') {
        st.commitHistorySnapshot();
        st.updateClipColor(target.id, { enabled: true, ...(p.color as Partial<ClipColor>) });
      }
      if (p.videoFx && typeof p.videoFx === 'object') {
        st.updateSelectedVideoFx(p.videoFx as Partial<ClipVideoFx>);
      }
      st.pushToast(`MCP: Applied Color/FX to "${target.name}"`, 'success');
      return { data: summarizeTimeline(), summary: `Graded "${target.name}"` };
    }

    case 'apply_transition': {
      const clipId = typeof p.clipId === 'string' ? p.clipId : s.selectedClipId || '';
      const target = s.clips.find((c) => c.id === clipId);
      if (!target) throw new Error('Specify a valid clipId for the transition');
      const type = (typeof p.type === 'string' ? p.type : 'dissolve') as TransitionTypeId;
      const durationMs = typeof p.durationMs === 'number' ? Math.max(100, Math.min(2500, p.durationMs)) : 500;
      s.selectClip(target.id, 'replace');
      s.setSelectedClipTransition(type, durationMs);
      s.pushToast(`MCP: Applied ${type} (${durationMs}ms)`, 'success');
      return { data: summarizeTimeline(), summary: `Transition ${type} (${durationMs}ms)` };
    }

    case 'smart_reframe': {
      const targetAspect = (['9:16', '16:9', '1:1', '4:5'].includes(String(p.aspectRatio))
        ? String(p.aspectRatio)
        : '9:16') as AspectRatioId;
      const blurredBg = p.blurredBg !== false;
      s.smartReframeProject(targetAspect, blurredBg);
      return {
        data: summarizeTimeline(),
        summary: `Smart Reframe → ${targetAspect}${blurredBg ? ' (Blurred BG)' : ' (Fill)'}`,
      };
    }

    case 'set_appearance': {
      const validThemes: StudioThemeId[] = [
        'nixtio',
        'liquid',
        'alabaster',
        'obsidian',
        'dark',
        'espresso',
        'paper',
        'matcha',
      ];
      const validIcons: IconPackMode[] = ['auto', 'fill', 'duotone', 'regular', 'bold'];
      const validLayouts: LayoutFeelMode[] = ['auto', 'floating', 'docked'];
      const validCorners: CornerStyleMode[] = ['auto', 'sharp', 'modern', 'pill'];

      if (typeof p.theme === 'string' && validThemes.includes(p.theme as StudioThemeId)) {
        s.setTheme(p.theme as StudioThemeId);
      }
      if (typeof p.iconPack === 'string' && validIcons.includes(p.iconPack as IconPackMode)) {
        s.setIconPack(p.iconPack as IconPackMode);
      }
      if (typeof p.layoutMode === 'string' && validLayouts.includes(p.layoutMode as LayoutFeelMode)) {
        s.setLayoutMode(p.layoutMode as LayoutFeelMode);
      }
      if (typeof p.cornerStyle === 'string' && validCorners.includes(p.cornerStyle as CornerStyleMode)) {
        s.setCornerStyle(p.cornerStyle as CornerStyleMode);
      }
      const next = useEditorStore.getState();
      next.pushToast(`MCP: Appearance → ${next.theme} (${next.iconPack} icons)`, 'info');
      return {
        data: {
          theme: next.theme,
          iconPack: next.iconPack,
          layoutMode: next.layoutMode,
          cornerStyle: next.cornerStyle,
        },
        summary: `Theme ${next.theme}`,
      };
    }

    case 'seek_playhead': {
      const timeMs = typeof p.timeMs === 'number' ? Math.max(0, p.timeMs) : 0;
      s.setIsPlaying(false);
      s.setPlayheadMs(timeMs);
      return { data: { playheadMs: timeMs }, summary: `Playhead → ${(timeMs / 1000).toFixed(2)}s` };
    }

    case 'capture_monitor_frame': {
      if (s.appView === 'hub') {
        throw new Error('ShutDaCut is currently on Project Hub. Create or open a project first to inspect a frame.');
      }
      s.setIsPlaying(false);
      const targetMs = typeof p.timeMs === 'number' ? Math.max(0, p.timeMs) : getPlayheadMs();
      s.setPlayheadMs(targetMs);
      // Let the 60fps composite canvas seek & paint the exact requested frame
      await sleep(220);

      const captured = await requestCanvasCapture();
      if (!captured) {
        throw new Error('Could not capture Cinema Monitor canvas (make sure a project is open in the editor).');
      }

      const saveToDisk = p.saveToDisk !== false;
      let savedPath: string | null = null;
      if (saveToDisk && window.shutdacut) {
        const safeName = `${(s.projectName || 'ShutDaCut').replace(/[^a-zA-Z0-9-_]/g, '_')}_${Math.round(targetMs)}ms`;
        savedPath = await window.shutdacut.saveSnapshotDirect(captured.dataUrl, safeName);
      }
      const base64Png = captured.dataUrl.replace(/^data:image\/\w+;base64,/, '');
      return {
        data: {
          timeMs: Math.round(targetMs),
          width: captured.width,
          height: captured.height,
          savedPath,
          base64Png,
          mimeType: 'image/png',
        },
        summary: `Captured ${captured.width}×${captured.height} @ ${(targetMs / 1000).toFixed(2)}s`,
      };
    }

    case 'export_video': {
      if (!window.shutdacut) throw new Error('Electron bridge unavailable');
      const payload = s.getProjectPayload();
      if (payload.clips.length === 0) throw new Error('Timeline is empty — add clips before exporting');

      const ws = await window.shutdacut.getWorkspaceInfo();
      const preset = (['source', 'reels', 'youtube_1080', 'youtube_4k', 'square', 'compact'].includes(
        String(p.preset)
      )
        ? String(p.preset)
        : 'source') as ExportPresetId;

      const dims = ASPECT_RATIO_DIMENSIONS[payload.aspectRatio];
      let width = s.nativeWidth - (s.nativeWidth % 2) || dims.width;
      let height = s.nativeHeight - (s.nativeHeight % 2) || dims.height;
      let fps = payload.fps || 30;
      if (preset === 'reels') {
        width = 1080;
        height = 1920;
      } else if (preset === 'youtube_1080') {
        width = 1920;
        height = 1080;
      } else if (preset === 'youtube_4k') {
        width = 3840;
        height = 2160;
        fps = 60;
      } else if (preset === 'square') {
        width = 1080;
        height = 1080;
      } else if (preset === 'compact') {
        width = 720;
        height = 1280;
      }
      if (typeof p.fps === 'number' && (p.fps === 30 || p.fps === 60)) fps = p.fps;

      const safeBase =
        (payload.name || 'ShutDaCut-Export').replace(/[^a-zA-Z0-9-_ ]/g, '').trim().replace(/\s+/g, '_') ||
        'ShutDaCut_Export';
      const outputPath =
        typeof p.outputPath === 'string' && p.outputPath.trim()
          ? p.outputPath.trim()
          : `${ws.exportsDir}\\${safeBase}_${Date.now()}.mp4`;

      const cfg: ExportConfig = {
        outputPath,
        width,
        height,
        fps,
        preset,
        encoder: p.encoder === 'nvenc' || p.encoder === 'x264' ? p.encoder : 'auto',
        quality: p.quality === 'fast' || p.quality === 'high' ? p.quality : 'balanced',
        audioVoicePolish: Boolean(p.audioVoicePolish),
        audioDuckMusic: Boolean(p.audioDuckMusic),
      };

      const startedAt = Date.now();
      s.pushToast(`MCP: Exporting ${width}×${height} MP4…`, 'info');

      let createdTitleFiles: string[] = [];
      try {
        const renderedTitles = await renderTitleOverlaysForExport(payload, cfg, () => {});
        createdTitleFiles = renderedTitles.createdFiles;
        if (Object.keys(renderedTitles.titleOverlayPaths).length > 0) {
          cfg.titleOverlayPaths = renderedTitles.titleOverlayPaths;
        }
        useEditorStore.getState().setIsPlaying(false);
        useEditorStore.getState().setIsExporting(true);
        await new Promise((r) => window.setTimeout(r, 90));
        const res = await window.shutdacut.startExport(payload, cfg);
        if (!res.ok) throw new Error(res.error || 'Export failed');
        const elapsedSec = Number(((Date.now() - startedAt) / 1000).toFixed(1));
        useEditorStore.getState().pushToast(`MCP: Export complete (${elapsedSec}s)`, 'success');
        return {
          data: {
            ok: true,
            outputPath: res.outputPath || outputPath,
            width,
            height,
            fps,
            elapsedSec,
          },
          summary: `Exported ${width}×${height} MP4 in ${elapsedSec}s`,
        };
      } finally {
        useEditorStore.getState().setIsExporting(false);
        if (createdTitleFiles.length > 0) {
          window.shutdacut.cleanupTitleOverlays?.(createdTitleFiles).catch(() => {});
        }
      }
    }

    case 'undo': {
      s.undo();
      return { data: summarizeTimeline(), summary: 'Undo' };
    }

    case 'redo': {
      s.redo();
      return { data: summarizeTimeline(), summary: 'Redo' };
    }

    default:
      throw new Error(`Unknown ShutDaCut MCP method: "${method}"`);
  }
}

export function installMcpRendererBridge(): () => void {
  if (!window.shutdacut?.onMcpRequest) return () => {};
  return window.shutdacut.onMcpRequest(async (req: McpRpcRequest) => {
    const response: McpRpcResponse = { reqId: req.reqId, ok: false };
    try {
      const out = await executeMcpMethod(req.method, req.params || {});
      response.ok = true;
      response.data = out.data;
      response.summary = out.summary;
    } catch (err) {
      response.ok = false;
      response.error = err instanceof Error ? err.message : String(err);
    }
    window.shutdacut?.sendMcpResponse(response);
  });
}
