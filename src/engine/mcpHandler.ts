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
  type SplitScreenPresetId,
  type TrackRole,
  type TrackType,
  type TransitionTypeId,
} from '../../shared/types';
import { getTitleTemplate, supportsTitleWordAccent, supportsTitleWrapping, TITLE_TEMPLATES } from '../../shared/titles';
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
      role: t.role,
      muted: t.muted,
      solo: Boolean(t.solo),
      hidden: t.hidden,
      locked: t.locked,
      volume: t.volume ?? 1,
      pan: t.pan ?? 0,
      color: t.color,
      autoDuck: Boolean(t.autoDuck),
    })),
    masterAudio: s.masterAudio,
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
      wrapHeadline: c.textStyle?.wrapHeadline,
      accentHeadline: c.textStyle?.accentHeadline,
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

function requestCanvasCapture(
  timeMs?: number
): Promise<{ dataUrl: string; width: number; height: number; blank?: boolean } | null> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, 3500);
    window.dispatchEvent(
      new CustomEvent('shutdacut:mcp-capture-frame', {
        detail: {
          timeMs,
          resolve: (val: { dataUrl: string; width: number; height: number; blank?: boolean } | null) => {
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
      const beforeIds = new Set(useEditorStore.getState().clips.map((c) => c.id));
      s.addAssetToTimeline(assetId, trackId, startMs);
      const afterClips = useEditorStore.getState().clips;
      const added = afterClips.find((c) => !beforeIds.has(c.id));
      if (added) {
        const patch: Record<string, unknown> = {};
        const spd = typeof p.speed === 'number' ? Math.max(0.25, Math.min(8, p.speed)) : added.speed;
        if (typeof p.speed === 'number') patch.speed = spd;
        if (typeof p.sourceInMs === 'number') {
          patch.sourceStartMs = Math.max(0, Math.round(p.sourceInMs));
        }
        if (typeof p.sourceOutMs === 'number') {
          const srcIn = typeof p.sourceInMs === 'number' ? Math.max(0, Math.round(p.sourceInMs)) : added.sourceStartMs;
          const srcSpan = Math.max(50, Math.round(p.sourceOutMs) - srcIn);
          patch.durationMs = Math.max(50, Math.round(srcSpan / spd));
        } else if (typeof p.durationMs === 'number') {
          patch.durationMs = Math.max(50, Math.round(p.durationMs));
        }
        if (Object.keys(patch).length > 0) {
          useEditorStore.getState().updateClip(added.id, patch, false);
        }
      }
      return { data: summarizeTimeline(), summary: `Added asset ${assetId} to timeline` };
    }

    case 'edit_clip': {
      const clipId = typeof p.clipId === 'string' ? p.clipId : s.selectedClipId || '';
      const target = s.clips.find((c) => c.id === clipId);
      if (!target) throw new Error(`Clip not found: ${clipId || '(none selected)'}`);

      const titleId = target.textStyle?.titleTemplate;
      const engine = titleId ? getTitleTemplate(titleId).engine : undefined;
      if (typeof p.wrapHeadline === 'boolean' && (!engine || !supportsTitleWrapping(engine))) {
        throw new Error('Headline wrapping is unavailable for this clip.');
      }
      if (typeof p.accentHeadline === 'boolean' && (!engine || !supportsTitleWordAccent(engine))) {
        throw new Error('Word accents are unavailable for this clip.');
      }

      s.commitHistorySnapshot();

      if (typeof p.startMs === 'number' || typeof p.trackId === 'string') {
        s.moveClip(
          target.id,
          typeof p.startMs === 'number' ? Math.max(0, p.startMs) : target.timelineStartMs,
          typeof p.trackId === 'string' ? p.trackId : target.trackId,
          false
        );
      }

      // Direct sourceInMs / sourceOutMs decouples speed from durationMs so clips never shrink unexpectedly!
      const clipPatch: Record<string, unknown> = {};
      const nextSpeed = typeof p.speed === 'number' ? Math.max(0.25, Math.min(8, p.speed)) : target.speed;
      if (typeof p.speed === 'number') clipPatch.speed = nextSpeed;
      if (typeof p.pitchLock === 'boolean') clipPatch.pitchLock = p.pitchLock;
      if (typeof p.sourceInMs === 'number') {
        clipPatch.sourceStartMs = Math.max(0, Math.round(p.sourceInMs));
      }
      if (typeof p.sourceOutMs === 'number') {
        const srcIn = typeof p.sourceInMs === 'number' ? Math.max(0, Math.round(p.sourceInMs)) : target.sourceStartMs;
        const srcSpan = Math.max(50, Math.round(p.sourceOutMs) - srcIn);
        clipPatch.durationMs = Math.max(50, Math.round(srcSpan / nextSpeed));
      } else {
        if (typeof p.trimLeftStartMs === 'number') {
          s.trimClipLeft(target.id, Math.max(0, p.trimLeftStartMs), false);
        }
        if (typeof p.durationMs === 'number') {
          clipPatch.durationMs = Math.max(50, Math.round(p.durationMs));
        }
      }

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
      const textPatch = {
        ...(typeof p.text === 'string' ? { text: p.text } : {}),
        ...(typeof p.subtitle === 'string' ? { subtitle: p.subtitle } : {}),
        ...(typeof p.wrapHeadline === 'boolean' ? { wrapHeadline: p.wrapHeadline } : {}),
        ...(typeof p.accentHeadline === 'boolean' ? { accentHeadline: p.accentHeadline } : {}),
      };
      if (Object.keys(textPatch).length > 0) {
        s.updateClipTextStyle(target.id, textPatch);
      }

      s.selectClip(target.id, 'replace');
      s.pushToast(`MCP: Updated clip "${target.name}"`, 'info');
      return { data: summarizeTimeline(), summary: `Edited clip "${target.name}"` };
    }

    case 'add_track': {
      const type = (p.type === 'video' || p.type === 'text' || p.type === 'audio' ? p.type : 'audio') as TrackType;
      const validRoles: TrackRole[] = ['video', 'overlay', 'text', 'dialogue', 'music', 'sfx'];
      const role = typeof p.role === 'string' && validRoles.includes(p.role as TrackRole) ? (p.role as TrackRole) : undefined;
      const name = typeof p.name === 'string' ? p.name : undefined;
      const trackId = s.addTrack(type, role, name);
      return { data: { trackId, timeline: summarizeTimeline() }, summary: `Added ${role || type} track ${trackId}` };
    }

    case 'remove_track': {
      const trackId = typeof p.trackId === 'string' ? p.trackId : '';
      if (!trackId) throw new Error('trackId is required');
      s.removeTrack(trackId);
      return { data: summarizeTimeline(), summary: `Removed track ${trackId}` };
    }

    case 'reorder_tracks': {
      const fromIndex = typeof p.fromIndex === 'number' ? Math.round(p.fromIndex) : -1;
      const toIndex = typeof p.toIndex === 'number' ? Math.round(p.toIndex) : -1;
      if (fromIndex < 0 || toIndex < 0) throw new Error('fromIndex and toIndex are required');
      s.reorderTracks(fromIndex, toIndex);
      return { data: summarizeTimeline(), summary: `Reordered track ${fromIndex} → ${toIndex}` };
    }

    case 'analyze_audio': {
      if (!window.shutdacut) throw new Error('Electron bridge unavailable');
      const clipId =
        typeof p.clipId === 'string' && p.clipId
          ? p.clipId
          : s.selectedClipId || s.clips.find((c) => c.kind === 'audio' || c.kind === 'video')?.id || '';
      const clip = s.clips.find((c) => c.id === clipId);
      if (!clip || !clip.assetId) throw new Error('Audio or video clip not found');
      const asset = s.assets.find((a) => a.id === clip.assetId);
      if (!asset) throw new Error('Media asset not found');

      const [beats, silence] = await Promise.all([
        window.shutdacut.detectBeats({
          filePath: asset.filePath,
          startSec: clip.sourceStartMs / 1000,
          durationSec: (clip.durationMs * clip.speed) / 1000,
          sensitivity: typeof p.sensitivity === 'number' ? p.sensitivity : 0.55,
        }),
        window.shutdacut.detectSilence(asset.filePath, {
          thresholdDb: typeof p.thresholdDb === 'number' ? p.thresholdDb : -35,
          minSilenceMs: typeof p.minSilenceMs === 'number' ? p.minSilenceMs : 500,
          paddingMs: 100,
        }),
      ]);

      const beatTimesMs = (beats.ok ? beats.beatTimesMs : []).map((t) => Math.round(clip.timelineStartMs + t / clip.speed));
      const downbeatTimesMs = beatTimesMs.filter((_, idx) => idx % 4 === 0);
      const peaks = asset.waveformPeaks || [];
      const bucketCount = Math.min(32, Math.max(1, peaks.length));
      const loudnessCurve: Array<{ timeMs: number; level: number }> = [];
      for (let i = 0; i < bucketCount; i++) {
        const idx = Math.floor((i / bucketCount) * peaks.length);
        loudnessCurve.push({
          timeMs: Math.round(clip.timelineStartMs + (i / bucketCount) * clip.durationMs),
          level: Number((peaks[idx] || 0).toFixed(3)),
        });
      }

      return {
        data: {
          clipId: clip.id,
          bpm: beats.ok ? beats.bpm : 0,
          beatCount: beatTimesMs.length,
          beatTimesMs,
          downbeatTimesMs,
          silenceRanges: silence.ranges || [],
          totalSilentMs: silence.totalSilentMs || 0,
          loudnessCurve,
        },
        summary: `Analyzed audio: ${beats.ok ? beats.bpm : 0} BPM, ${beatTimesMs.length} beats, ${silence.ranges?.length || 0} pauses`,
      };
    }

    case 'set_grid_layout': {
      const preset = (
        ['2_side', '2_stack', '3_triptych', '3_grid', '4_grid', 'pip_br', 'pip_tr'].includes(String(p.preset))
          ? String(p.preset)
          : '3_triptych'
      ) as SplitScreenPresetId;
      const clipIds = Array.isArray(p.clipIds)
        ? p.clipIds.filter((x): x is string => typeof x === 'string')
        : [];
      if (clipIds.length > 0) {
        s.selectClipIds(clipIds);
      }
      useEditorStore.getState().applySplitScreenLayout(preset, {
        faceAwareBias: p.faceAwareBias !== false,
        borderWidth: typeof p.borderWidth === 'number' ? p.borderWidth : 4,
        borderColor: typeof p.borderColor === 'string' ? p.borderColor : '#0C0D0F',
      });
      return { data: summarizeTimeline(), summary: `Applied ${preset} grid layout` };
    }

    case 'batch_edit_timeline': {
      const ops = Array.isArray(p.operations) ? (p.operations as Array<Record<string, unknown>>) : [];
      if (ops.length === 0) throw new Error('operations array is required');
      const collisionMode =
        p.collisionMode === 'ripple' || p.collisionMode === 'shift' ? p.collisionMode : 'overwrite';

      s.commitHistorySnapshot();
      let applied = 0;

      // Apply all operations atomically directly against store state with zero magnetic drift
      useEditorStore.setState((prev) => {
        let nextClips = [...prev.clips];

        for (const op of ops) {
          const cid = typeof op.clipId === 'string' ? op.clipId : '';
          const idx = nextClips.findIndex((c) => c.id === cid);
          if (idx < 0) continue;
          const cur = nextClips[idx];
          const next = { ...cur };

          if (typeof op.trackId === 'string') next.trackId = op.trackId;
          if (typeof op.startMs === 'number') next.timelineStartMs = Math.max(0, Math.round(op.startMs));
          if (typeof op.speed === 'number') next.speed = Math.max(0.25, Math.min(8, op.speed));
          if (typeof op.pitchLock === 'boolean') next.pitchLock = op.pitchLock;
          if (typeof op.sourceInMs === 'number') next.sourceStartMs = Math.max(0, Math.round(op.sourceInMs));
          if (typeof op.sourceOutMs === 'number') {
            const srcSpan = Math.max(50, Math.round(op.sourceOutMs) - next.sourceStartMs);
            next.durationMs = Math.max(50, Math.round(srcSpan / next.speed));
          } else if (typeof op.durationMs === 'number') {
            next.durationMs = Math.max(50, Math.round(op.durationMs));
          }
          if (typeof op.volume === 'number') next.volume = Math.max(0, Math.min(2, op.volume));
          if (typeof op.disabled === 'boolean') next.disabled = op.disabled;
          if (typeof op.fadeInMs === 'number') next.fadeInMs = Math.max(0, Math.round(op.fadeInMs));
          if (typeof op.fadeOutMs === 'number') next.fadeOutMs = Math.max(0, Math.round(op.fadeOutMs));
          if (op.transform && typeof op.transform === 'object') {
            next.transform = { ...next.transform, ...(op.transform as Partial<ClipTransform>) };
          }
          nextClips[idx] = next;
          applied++;

          // Optional shift/ripple collision resolution on the same track
          if (collisionMode === 'shift' || collisionMode === 'ripple') {
            const myEnd = next.timelineStartMs + next.durationMs;
            nextClips = nextClips.map((other) => {
              if (other.id === next.id || other.trackId !== next.trackId) return other;
              if (other.timelineStartMs >= next.timelineStartMs && other.timelineStartMs < myEnd) {
                return { ...other, timelineStartMs: myEnd };
              }
              return other;
            });
          }
        }
        return { clips: nextClips };
      });

      useEditorStore.getState().pushToast(`MCP: Batch-updated ${applied} clip(s) (${collisionMode})`, 'success');
      return { data: { applied, timeline: summarizeTimeline() }, summary: `Batch edited ${applied} clips` };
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

      let captured = await requestCanvasCapture(targetMs);

      // Fast 1-frame FFmpeg fallback whenever the ShutDaCut window is minimized/occluded or canvas returned blank!
      if ((!captured || captured.blank) && window.shutdacut?.renderFrameFallbackFfmpeg) {
        const activeVid = s.clips.find(
          (c) =>
            c.kind === 'video' &&
            !c.disabled &&
            c.assetId &&
            targetMs >= c.timelineStartMs &&
            targetMs < c.timelineStartMs + c.durationMs
        );
        const asset = activeVid?.assetId ? s.assets.find((a) => a.id === activeVid.assetId) : null;
        if (activeVid && asset) {
          const dims = ASPECT_RATIO_DIMENSIONS[s.aspectRatio];
          const srcSec = (activeVid.sourceStartMs + (targetMs - activeVid.timelineStartMs) * activeVid.speed) / 1000;
          const ff = await window.shutdacut.renderFrameFallbackFfmpeg({
            filePath: asset.filePath,
            timeSec: srcSec,
            width: dims.width,
            height: dims.height,
          });
          if (ff.ok && ff.dataUrl) {
            captured = {
              dataUrl: ff.dataUrl,
              width: ff.width || dims.width,
              height: ff.height || dims.height,
              blank: false,
            };
          }
        }
      }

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
