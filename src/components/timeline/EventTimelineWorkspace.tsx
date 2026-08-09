import { convertFileSrc } from '@tauri-apps/api/core';
import { useCallback, useEffect, useRef, useState } from 'react';

import { formatTick, PROJECT_TICKS_PER_SECOND } from '../../protocol/engine';
import {
  addContentTrack,
  addMarker,
  addTempoClip,
  addTempoTrack,
  addPlaybackEvent,
  availableVideoOutputTargets,
  clearLoopRange,
  duplicateMediaClip,
  importAndPlaceMedia,
  mediaClipDragPatch,
  moveMediaClipToTrack,
  placeAssetOnNewTrack,
  placeAssetOnTrack,
  removeMediaClip,
  removeMediaClips,
  removeMarker,
  removeTempoClip,
  splitClipAtPlayhead,
  setLoopRange,
  updateMediaClip,
  updatePlaybackEvent,
  updateProjectTrack,
  updateTempoClip,
  type TimelineSelection,
} from '../../domain/timeline';
import {
  bpmFromTempoClip,
  buildTempoGridLines,
  microsecondsPerQuarterFromBpm,
  snapToTempoGrid,
  type TempoGridLine,
} from '../../domain/tempoGrid';
import type {
  MediaClip,
  PlaybackEvent,
  ProjectAsset,
  ProjectTrack,
  TempoClip,
  ZhowProject,
} from '../../domain/project';
import { usePreviewTransport } from '../../engine/previewTransport';
import { useSmoothPlayhead } from '../../engine/transportClock';
import { importMediaPaths, inspectMediaAsset, mediaInfoToAsset } from '../../projects/mediaImport';
import { pickMediaPaths } from '../../projects/projectPickers';
import { useEngineStore } from '../../store/engineStore';
import { useTransportKeyboard } from '../../hooks/useTransportKeyboard';
import { useRulerScrub } from '../../hooks/useRulerScrub';
import { ContextMenu, type ContextMenuState } from '../common/ContextMenu';
import { MEDIA_POOL_ASSET_TYPE, MediaPool } from '../assets/MediaPool';
import { MediaClipContent } from './MediaClipContent';
import type { NativeMediaDrop } from '../../hooks/useNativeMediaDrop';

interface EventTimelineWorkspaceProps {
  project: ZhowProject;
  onProjectChange: (project: ZhowProject) => void;
  onMessage: (message: string) => void;
  onOpenAudioSetup: () => void;
}

type DragMode = 'move' | 'trimStart' | 'trimEnd';
type ContentTrackType = 'video' | 'audio' | 'dmx' | 'command';
type TempoDragMode = 'move' | 'trimStart' | 'trimEnd';

interface ClipDragPreview {
  deltaTick: bigint;
  targetTrackId: string;
  valid: boolean;
  message: string;
}

interface TempoDialogState {
  trackId: string;
  clipId?: string;
  startTick: string;
  durationTick: string;
  bpm: number;
  timeSignatureNumerator: number;
  timeSignatureDenominator: TempoClip['timeSignatureDenominator'];
}

type ResizeTarget =
  | { kind: 'events'; startX: number; initial: number }
  | { kind: 'inspector'; startX: number; initial: number }
  | { kind: 'track-header'; startX: number; initial: number }
  | { kind: 'track'; trackId: string; startY: number; initial: number }
  | { kind: 'preview'; startY: number; initial: number };

export function EventTimelineWorkspace({
  project,
  onProjectChange,
  onMessage,
  onOpenAudioSetup,
}: EventTimelineWorkspaceProps) {
  const liveEventId = useEngineStore((state) => state.snapshot?.liveEventId ?? null);
  const outputsArmed = useEngineStore((state) => state.snapshot?.outputsArmed ?? false);
  const audioStatus = useEngineStore((state) => state.snapshot?.audio ?? null);
  const [eventId, setEventId] = useState(
    project.eventGroups.flatMap((group) => group.events)[0]?.id ?? '',
  );
  const [selection, setSelection] = useState<TimelineSelection | null>(null);
  const [selectedClipIds, setSelectedClipIds] = useState<Set<string>>(new Set());
  const [history, setHistory] = useState<{ past: ZhowProject[]; future: ZhowProject[] }>({
    past: [],
    future: [],
  });
  const [zoom, setZoom] = useState(1);
  const [trackZoom, setTrackZoom] = useState(1);
  const [eventsPaneWidth, setEventsPaneWidth] = useState(310);
  const [inspectorPaneWidth, setInspectorPaneWidth] = useState(250);
  const [eventsPaneCollapsed, setEventsPaneCollapsed] = useState(false);
  const [inspectorPaneCollapsed, setInspectorPaneCollapsed] = useState(false);
  const [previewPaneHeight, setPreviewPaneHeight] = useState(141);
  const [trackHeaderWidth, setTrackHeaderWidth] = useState(166);
  const [trackHeights, setTrackHeights] = useState<Record<string, number>>({});
  const [followMode, setFollowMode] = useState<'off' | 'page' | 'continuous'>('page');
  const [videoTargetId, setVideoTargetId] = useState('display-1');
  const [cueInTick, setCueInTick] = useState<bigint | null>(null);
  const [cueOutTick, setCueOutTick] = useState<bigint | null>(null);
  const [importing, setImporting] = useState(false);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [selectedTempoClipId, setSelectedTempoClipId] = useState<string | null>(null);
  const [tempoDialog, setTempoDialog] = useState<TempoDialogState | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [addTrackDialogOpen, setAddTrackDialogOpen] = useState(false);
  const [addTrackName, setAddTrackName] = useState('Audio Track');
  const [addTrackType, setAddTrackType] = useState<ContentTrackType>('audio');
  const [leftDockTab, setLeftDockTab] = useState<'media' | 'events'>('media');
  const [selectedPoolAssetId, setSelectedPoolAssetId] = useState<string | null>(
    project.assets[0]?.id ?? null,
  );
  const timelineScrollRef = useRef<HTMLDivElement>(null);
  const resizeRef = useRef<ResizeTarget | null>(null);
  const event =
    findEvent(project, eventId) ?? project.eventGroups.flatMap((group) => group.events)[0] ?? null;
  const selected = selection ? findClip(project, selection) : null;
  const duration = BigInt(event?.durationTick ?? '1');
  const frameDurationTick =
    (PROJECT_TICKS_PER_SECOND * BigInt(project.meta.frameRate.denominator)) /
    BigInt(project.meta.frameRate.numerator);
  const preview = usePreviewTransport({ durationTick: duration, loop: event?.loop });
  const playheadTick = preview.tick;
  const availableVideoTargets = event ? availableVideoOutputTargets(event) : [];
  const selectedVideoTargetId = availableVideoTargets.some((target) => target.id === videoTargetId)
    ? videoTargetId
    : (availableVideoTargets[0]?.id ?? '');
  const { playheadRef: smoothPlayheadRef } = useSmoothPlayhead({
    eventId: event?.id ?? '',
    durationTick: duration,
    editTick: playheadTick,
  });

  const zoomTimeline = (nextZoom: number, anchorClientX?: number) => {
    const scroller = timelineScrollRef.current;
    const clampedZoom = Math.min(12, Math.max(1, nextZoom));
    if (!scroller) {
      setZoom(clampedZoom);
      return;
    }
    const rect = scroller.getBoundingClientRect();
    const anchorX = anchorClientX === undefined ? rect.left + rect.width / 2 : anchorClientX;
    const contentX = scroller.scrollLeft + anchorX - rect.left;
    const ratio = scroller.scrollWidth > 0 ? contentX / scroller.scrollWidth : 0;
    setZoom(clampedZoom);
    window.requestAnimationFrame(() => {
      const current = timelineScrollRef.current;
      if (!current) return;
      current.scrollLeft = ratio * current.scrollWidth - (anchorX - rect.left);
    });
  };

  const beginResize = (target: ResizeTarget, pointer: React.PointerEvent) => {
    if (pointer.button !== 0) return;
    pointer.preventDefault();
    pointer.stopPropagation();
    resizeRef.current = target;
  };

  const beginPaneResize = (kind: 'events' | 'inspector', pointer: React.PointerEvent) => {
    const initial =
      kind === 'events'
        ? eventsPaneCollapsed
          ? 28
          : eventsPaneWidth
        : inspectorPaneCollapsed
          ? 28
          : inspectorPaneWidth;
    if (kind === 'events') setEventsPaneCollapsed(false);
    else setInspectorPaneCollapsed(false);
    beginResize({ kind, startX: pointer.clientX, initial }, pointer);
  };

  const beginTrackResize = (track: ProjectTrack, pointer: React.PointerEvent) => {
    const minimum = track.type === 'tempo' ? 43 : 58;
    const initial = (trackHeights[track.id] ?? minimum) * trackZoom;
    beginResize({ kind: 'track', trackId: track.id, startY: pointer.clientY, initial }, pointer);
  };

  const beginTrackHeaderResize = (pointer: React.PointerEvent) => {
    beginResize(
      { kind: 'track-header', startX: pointer.clientX, initial: trackHeaderWidth },
      pointer,
    );
  };

  const beginPreviewResize = (pointer: React.PointerEvent) => {
    beginResize({ kind: 'preview', startY: pointer.clientY, initial: previewPaneHeight }, pointer);
  };

  useEffect(() => {
    const handleMove = (pointer: PointerEvent) => {
      const target = resizeRef.current;
      if (!target) return;
      if (target.kind === 'events') {
        setEventsPaneWidth(clampNumber(target.initial + pointer.clientX - target.startX, 136, 360));
      } else if (target.kind === 'inspector') {
        setInspectorPaneWidth(
          clampNumber(target.initial - (pointer.clientX - target.startX), 220, 420),
        );
      } else if (target.kind === 'preview') {
        setPreviewPaneHeight(
          clampNumber(target.initial + pointer.clientY - target.startY, 90, 420),
        );
      } else if (target.kind === 'track-header') {
        setTrackHeaderWidth(
          clampNumber(target.initial + pointer.clientX - target.startX, 120, 320),
        );
      } else {
        const nextHeight = clampNumber(target.initial + pointer.clientY - target.startY, 38, 320);
        setTrackHeights((current) => ({
          ...current,
          [target.trackId]: nextHeight / trackZoom,
        }));
      }
    };
    const finishResize = () => {
      resizeRef.current = null;
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', finishResize);
    window.addEventListener('pointercancel', finishResize);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', finishResize);
      window.removeEventListener('pointercancel', finishResize);
    };
  }, [trackZoom]);

  useEffect(() => {
    const scroller = timelineScrollRef.current;
    if (!scroller || preview.state !== 'playing' || followMode === 'off') return;
    const x = (percent(playheadTick, duration) / 100) * scroller.scrollWidth;
    if (followMode === 'continuous') {
      scroller.scrollLeft = Math.max(0, x - scroller.clientWidth * 0.35);
    } else if (x > scroller.scrollLeft + scroller.clientWidth * 0.85 || x < scroller.scrollLeft) {
      scroller.scrollLeft = Math.max(0, x - scroller.clientWidth * 0.1);
    }
  }, [duration, followMode, playheadTick, preview.state]);

  const commitProject = useCallback(
    (nextProject: ZhowProject) => {
      if (nextProject === project) return;
      setHistory((current) => ({
        past: [...current.past, project].slice(-50),
        future: [],
      }));
      onProjectChange(nextProject);
    },
    [onProjectChange, project],
  );

  const undo = () => {
    const previous = history.past.at(-1);
    if (!previous) return;
    setHistory((current) => ({
      past: current.past.slice(0, -1),
      future: [project, ...current.future].slice(0, 50),
    }));
    onProjectChange(previous);
  };

  const redo = () => {
    const next = history.future[0];
    if (!next) return;
    setHistory((current) => ({
      past: [...current.past, project].slice(-50),
      future: current.future.slice(1),
    }));
    onProjectChange(next);
  };

  useTransportKeyboard({
    enabled: Boolean(event),
    onTogglePlay: preview.toggle,
    onShuttle: (direction, speed) => {
      preview.shuttle(direction * speed);
    },
    onPause: preview.pause,
    onSetCueIn: () => {
      setCueInTick(playheadTick);
      onMessage(`Cue IN set at ${formatTick(playheadTick.toString())}`);
    },
    onSetCueOut: () => {
      setCueOutTick(playheadTick);
      onMessage(`Cue OUT set at ${formatTick(playheadTick.toString())}`);
    },
    onStepFrame: (direction) => {
      preview.seek(clamp(playheadTick + BigInt(direction) * frameDurationTick, 0n, duration));
    },
    onJumpCut: (direction) => {
      if (!event) return;
      const cuts = event.tracks.flatMap((track) =>
        (track.clips ?? []).flatMap((clip) => [
          BigInt(clip.startTick),
          BigInt(clip.startTick) + BigInt(clip.durationTick),
        ]),
      );
      const next = cuts
        .filter((cut) => (direction < 0 ? cut < playheadTick : cut > playheadTick))
        .sort((left, right) => (direction < 0 ? Number(right - left) : Number(left - right)))[0];
      if (next !== undefined) preview.seek(clamp(next, 0n, duration));
    },
    onSplit: () => {
      if (!selection) {
        onMessage('Select a clip before splitting');
        return;
      }
      try {
        commitProject(splitClipAtPlayhead(project, selection, playheadTick));
      } catch (error) {
        onMessage(error instanceof Error ? error.message : 'Clip split failed');
      }
    },
    onUndo: undo,
    onRedo: redo,
  });

  const importMedia = async () => {
    if (!event) return;
    setImporting(true);
    try {
      const paths = await pickMediaPaths();
      let nextProject = project;
      let nextSelection: TimelineSelection | null = null;
      let cursor = playheadTick;
      for (const path of paths) {
        const info = await inspectMediaAsset(path);
        const placed = importAndPlaceMedia(nextProject, event.id, info, cursor);
        nextProject = placed.project;
        nextSelection = placed.selection;
        cursor += BigInt(info.durationTick ?? (PROJECT_TICKS_PER_SECOND * 10n).toString());
      }
      if (paths.length > 0) {
        commitProject(nextProject);
        setSelection(nextSelection);
        onMessage(`Imported ${paths.length} media file(s) and placed them on the timeline`);
      }
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Media import failed');
    } finally {
      setImporting(false);
    }
  };

  const importToMediaPool = async (binId?: string) => {
    setImporting(true);
    try {
      const paths = await pickMediaPaths();
      const result = await importMediaPaths(project, paths, binId);
      if (result.imported.length > 0) {
        commitProject(result.project);
        setSelectedPoolAssetId(result.imported[0]?.id ?? null);
      }
      onMessage(
        result.imported.length > 0
          ? `Imported ${result.imported.length} Media Pool clip(s)${result.skipped ? ` · ${result.skipped} already present` : ''}${result.failed ? ` · ${result.failed} unsupported` : ''}`
          : 'All selected media is already in the Media Pool',
      );
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Media Pool import failed');
    } finally {
      setImporting(false);
    }
  };

  useEffect(() => {
    const receiveNativeDrop = (event: Event) => {
      const drop = (event as CustomEvent<NativeMediaDrop>).detail;
      const activeEvent = findEvent(project, eventId);
      if (!drop?.paths.length) return;
      const target = document
        .elementFromPoint(drop.clientX, drop.clientY)
        ?.closest<HTMLElement>('[data-media-drop-zone]');
      if (!target?.closest('.timeline-workspace, .timeline-empty')) return;
      const targetTrackId = target.dataset.mediaDropTrackId;

      void (async () => {
        setImporting(true);
        try {
          if (!activeEvent || !targetTrackId) {
            const result = await importMediaPaths(project, drop.paths);
            if (result.imported.length > 0) commitProject(result.project);
            setSelectedPoolAssetId(result.imported[0]?.id ?? null);
            onMessage(
              result.imported.length > 0
                ? `Dropped ${result.imported.length} file(s) into the Media Pool${result.failed ? ` · ${result.failed} unsupported` : ''}`
                : 'Dropped media is already in the Media Pool',
            );
            return;
          }

          const rect = target.getBoundingClientRect();
          const ratio = clampNumber((drop.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
          let nextProject = project;
          let cursor = snapToTempoGrid(
            activeEvent,
            BigInt(Math.round(Number(BigInt(activeEvent.durationTick)) * ratio)),
            'beat',
          );
          let nextSelection: TimelineSelection | null = null;
          let placedCount = 0;
          let poolOnlyCount = 0;

          for (const path of drop.paths) {
            const info = await inspectMediaAsset(path);
            if (targetTrackId === 'new') {
              const placed = importAndPlaceMedia(nextProject, activeEvent.id, info, cursor);
              nextProject = placed.project;
              nextSelection = placed.selection;
              cursor += BigInt(info.durationTick ?? (PROJECT_TICKS_PER_SECOND * 10n).toString());
              placedCount += 1;
              continue;
            }

            const destination = activeEvent.tracks.find((track) => track.id === targetTrackId);
            const existing = nextProject.assets.find(
              (asset) =>
                asset.absolutePathHint?.toLocaleLowerCase() ===
                info.canonicalPath.toLocaleLowerCase(),
            );
            const asset = existing ?? mediaInfoToAsset(info);
            if (!existing) nextProject = { ...nextProject, assets: [...nextProject.assets, asset] };
            if (destination?.type !== info.kind) {
              poolOnlyCount += 1;
              continue;
            }
            const placed = placeAssetOnTrack(
              nextProject,
              activeEvent.id,
              destination.id,
              asset.id,
              cursor,
            );
            nextProject = placed.project;
            nextSelection = placed.selection;
            cursor += BigInt(info.durationTick ?? (PROJECT_TICKS_PER_SECOND * 10n).toString());
            placedCount += 1;
          }

          commitProject(nextProject);
          if (nextSelection) {
            setSelection(nextSelection);
            setSelectedClipIds(new Set([nextSelection.clipId]));
          }
          onMessage(
            `${placedCount} file(s) placed on the timeline${poolOnlyCount ? ` · ${poolOnlyCount} incompatible file(s) kept in Media Pool` : ''}`,
          );
        } catch (error) {
          onMessage(error instanceof Error ? error.message : 'Dropped media could not be imported');
        } finally {
          setImporting(false);
        }
      })();
    };
    window.addEventListener('zhow:native-media-drop', receiveNativeDrop);
    return () => window.removeEventListener('zhow:native-media-drop', receiveNativeDrop);
  }, [commitProject, eventId, onMessage, project]);

  if (!event) {
    return (
      <section
        className="timeline-empty"
        data-media-drop-zone
        data-media-drop-label="Import to Media Pool"
      >
        <strong>No event to edit</strong>
        <span>Create the demo show or add an event before opening the timeline.</span>
        <button
          type="button"
          className="primary-button"
          onClick={() => {
            const added = addPlaybackEvent(project);
            commitProject(added.project);
            setEventId(added.eventId);
          }}
        >
          + CREATE EVENT
        </button>
      </section>
    );
  }

  const previewClipDrag = (
    track: ProjectTrack,
    clip: MediaClip,
    mode: DragMode,
    deltaTick: bigint,
    requestedTrackId = track.id,
  ): ClipDragPreview => {
    const target =
      mode === 'move'
        ? (event.tracks.find((candidate) => candidate.id === requestedTrackId) ?? track)
        : track;
    const draggedSelection = { eventId: event.id, trackId: track.id, clipId: clip.id };
    try {
      const patch = mediaClipDragPatch(event, target, clip, mode, deltaTick);
      if (target.id === track.id) updateMediaClip(project, draggedSelection, patch);
      else
        moveMediaClipToTrack(
          project,
          draggedSelection,
          target.id,
          BigInt(patch.startTick ?? clip.startTick),
        );
      const appliedDelta =
        mode === 'move' || mode === 'trimStart'
          ? BigInt(patch.startTick ?? clip.startTick) - BigInt(clip.startTick)
          : BigInt(patch.durationTick ?? clip.durationTick) - BigInt(clip.durationTick);
      return {
        deltaTick: appliedDelta,
        targetTrackId: target.id,
        valid: true,
        message: `${target.name} · ${formatTick(BigInt(patch.startTick ?? clip.startTick).toString())}`,
      };
    } catch (error) {
      return {
        deltaTick,
        targetTrackId: target.id,
        valid: false,
        message: error instanceof Error ? error.message : 'Clip edit is not valid',
      };
    }
  };

  const commitDrag = (
    track: ProjectTrack,
    clip: MediaClip,
    mode: DragMode,
    deltaTick: bigint,
    targetTrackId = track.id,
  ) => {
    const previewResult = previewClipDrag(track, clip, mode, deltaTick, targetTrackId);
    if (!previewResult.valid) {
      onMessage(previewResult.message);
      return;
    }
    const draggedSelection = { eventId: event.id, trackId: track.id, clipId: clip.id };
    try {
      const target =
        event.tracks.find((candidate) => candidate.id === previewResult.targetTrackId) ?? track;
      const patch = mediaClipDragPatch(event, target, clip, mode, previewResult.deltaTick);
      if (mode === 'move' && target.id !== track.id) {
        const moved = moveMediaClipToTrack(
          project,
          draggedSelection,
          target.id,
          BigInt(patch.startTick ?? clip.startTick),
        );
        commitProject(moved.project);
        setSelection(moved.selection);
      } else {
        commitProject(updateMediaClip(project, draggedSelection, patch));
      }
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Clip edit failed');
    }
  };

  const placePoolAsset = (
    assetId: string,
    targetTrack: ProjectTrack | null,
    clientX: number,
    rect: DOMRect,
  ) => {
    const ratio = clampNumber((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const requested = snapToTempoGrid(event, BigInt(Math.round(Number(duration) * ratio)), 'beat');
    try {
      const placed = targetTrack
        ? placeAssetOnTrack(project, event.id, targetTrack.id, assetId, requested)
        : placeAssetOnNewTrack(project, event.id, assetId, requested);
      commitProject(placed.project);
      setSelection(placed.selection);
      setSelectedClipIds(new Set([placed.selection.clipId]));
      onMessage(`Placed Media Pool clip at ${formatTick(requested.toString())}`);
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Media Pool drop failed');
    }
  };

  const openTempoDialog = (
    track: ProjectTrack,
    clip?: TempoClip,
    requestedStart = playheadTick,
  ) => {
    const start = clip
      ? BigInt(clip.startTick)
      : snapToTempoGrid(event, clamp(requestedStart, 0n, duration - 1n), 'bar');
    const bpm = clip ? bpmFromTempoClip(clip) : 120;
    const numerator = clip?.timeSignatureNumerator ?? 4;
    const denominator = clip?.timeSignatureDenominator ?? 4;
    setSelectedTempoClipId(clip?.id ?? null);
    setTempoDialog({
      trackId: track.id,
      clipId: clip?.id,
      startTick: start.toString(),
      durationTick:
        clip?.durationTick ?? defaultTempoDuration(duration, start, bpm, numerator, denominator),
      bpm,
      timeSignatureNumerator: numerator,
      timeSignatureDenominator: denominator,
    });
  };

  const commitTempoDrag = (
    track: ProjectTrack,
    clip: TempoClip,
    mode: TempoDragMode,
    deltaTick: bigint,
  ) => {
    const clips = (track.tempo?.clips ?? [])
      .slice()
      .sort((left, right) => Number(BigInt(left.startTick) - BigInt(right.startTick)));
    const index = clips.findIndex((candidate) => candidate.id === clip.id);
    const previous = index > 0 ? clips[index - 1] : undefined;
    const next = index >= 0 && index + 1 < clips.length ? clips[index + 1] : undefined;
    const start = BigInt(clip.startTick);
    const end = start + BigInt(clip.durationTick);
    const previousEnd = previous ? BigInt(previous.startTick) + BigInt(previous.durationTick) : 0n;
    const nextStart = next ? BigInt(next.startTick) : duration;
    try {
      let patch: Parameters<typeof updateTempoClip>[4];
      if (mode === 'move') {
        const requested = snapToTempoGrid(event, clamp(start + deltaTick, 0n, duration), 'beat');
        const latestStart = nextStart - BigInt(clip.durationTick);
        patch = { startTick: clamp(requested, previousEnd, latestStart).toString() };
      } else if (mode === 'trimEnd') {
        const requested = snapToTempoGrid(
          event,
          clamp(end + deltaTick, start + 1n, duration),
          'beat',
        );
        const appliedEnd = clamp(requested, start + 1n, nextStart);
        patch = { durationTick: (appliedEnd - start).toString() };
      } else {
        const requested = snapToTempoGrid(event, clamp(start + deltaTick, 0n, end - 1n), 'beat');
        const appliedStart = clamp(requested, previousEnd, end - 1n);
        patch = {
          startTick: appliedStart.toString(),
          durationTick: (end - appliedStart).toString(),
        };
      }
      commitProject(updateTempoClip(project, event.id, track.id, clip.id, patch));
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Tempo block edit failed');
    }
  };

  const openTempoContext = (pointer: React.MouseEvent, track: ProjectTrack, clip: TempoClip) => {
    pointer.preventDefault();
    pointer.stopPropagation();
    setSelectedTempoClipId(clip.id);
    setContextMenu({
      x: pointer.clientX,
      y: pointer.clientY,
      label: `${bpmFromTempoClip(clip)} BPM · ${clip.timeSignatureNumerator}/${clip.timeSignatureDenominator}`,
      items: [
        {
          id: 'edit-tempo',
          label: 'Edit tempo block…',
          disabled: track.locked,
          onSelect: () => openTempoDialog(track, clip),
        },
        {
          id: 'add-tempo',
          label: 'Add tempo block here…',
          separatorBefore: true,
          disabled: track.locked,
          onSelect: () => openTempoDialog(track, undefined, playheadTick),
        },
        {
          id: 'delete-tempo',
          label: 'Delete tempo block',
          danger: true,
          separatorBefore: true,
          disabled: track.locked,
          onSelect: () => {
            commitProject(removeTempoClip(project, event.id, track.id, clip.id));
            setSelectedTempoClipId(null);
          },
        },
      ],
    });
  };

  const saveTempoDialog = () => {
    if (!tempoDialog) return;
    try {
      const startTick = BigInt(tempoDialog.startTick);
      const durationTick = BigInt(tempoDialog.durationTick);
      const patch = {
        startTick: startTick.toString(),
        durationTick: durationTick.toString(),
        microsecondsPerQuarter: microsecondsPerQuarterFromBpm(tempoDialog.bpm),
        timeSignatureNumerator: tempoDialog.timeSignatureNumerator,
        timeSignatureDenominator: tempoDialog.timeSignatureDenominator,
      } satisfies Parameters<typeof updateTempoClip>[4];
      const nextProject = tempoDialog.clipId
        ? updateTempoClip(project, event.id, tempoDialog.trackId, tempoDialog.clipId, patch)
        : addTempoClip(project, event.id, tempoDialog.trackId, {
            startTick,
            durationTick,
            bpm: tempoDialog.bpm,
            timeSignatureNumerator: tempoDialog.timeSignatureNumerator,
            timeSignatureDenominator: tempoDialog.timeSignatureDenominator,
          });
      commitProject(nextProject);
      setTempoDialog(null);
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Tempo block could not be saved');
    }
  };

  const tempoGridLines = buildTempoGridLines(event, 'sixteenth');

  const openClipContext = (pointer: React.MouseEvent, track: ProjectTrack, clip: MediaClip) => {
    pointer.preventDefault();
    pointer.stopPropagation();
    const clipSelection = { eventId: event.id, trackId: track.id, clipId: clip.id };
    const selectedIds = selectedClipIds.has(clip.id)
      ? new Set(selectedClipIds)
      : new Set([clip.id]);
    if (!selectedClipIds.has(clip.id)) {
      setSelection(clipSelection);
      setSelectedClipIds(selectedIds);
    }
    const start = BigInt(clip.startTick);
    const end = start + BigInt(clip.durationTick);
    setContextMenu({
      x: pointer.clientX,
      y: pointer.clientY,
      label: selectedIds.size > 1 ? `${selectedIds.size} selected clips` : 'Clip',
      items: [
        {
          id: 'cursor-start',
          label: 'Move preview cursor to start',
          detail: formatTick(start.toString()),
          onSelect: () => preview.seek(start),
        },
        {
          id: 'cursor-end',
          label: 'Move preview cursor to end',
          detail: formatTick(end.toString()),
          onSelect: () => preview.seek(end),
        },
        {
          id: 'split',
          label: 'Split at preview cursor',
          disabled: playheadTick <= start || playheadTick >= end || selectedIds.size > 1,
          detail: 'S',
          onSelect: () => commitProject(splitClipAtPlayhead(project, clipSelection, playheadTick)),
        },
        {
          id: 'duplicate',
          label: 'Duplicate after clip',
          disabled: selectedIds.size > 1 || track.locked,
          onSelect: () => {
            try {
              const duplicated = duplicateMediaClip(project, clipSelection);
              commitProject(duplicated.project);
              setSelection(duplicated.selection);
              setSelectedClipIds(new Set([duplicated.selection.clipId]));
            } catch (error) {
              onMessage(error instanceof Error ? error.message : 'Clip duplication failed');
            }
          },
        },
        {
          id: 'delete',
          label: selectedIds.size > 1 ? `Delete ${selectedIds.size} selected clips` : 'Delete clip',
          danger: true,
          separatorBefore: true,
          disabled: track.locked,
          onSelect: () => {
            commitProject(removeMediaClips(project, event.id, selectedIds));
            setSelection(null);
            setSelectedClipIds(new Set());
          },
        },
      ],
    });
  };

  const openTrackContext = (pointer: React.MouseEvent, track: ProjectTrack) => {
    pointer.preventDefault();
    pointer.stopPropagation();
    if (track.type === 'tempo') {
      setContextMenu({
        x: pointer.clientX,
        y: pointer.clientY,
        label: `${event.name} tempo`,
        items: [
          {
            id: 'add-tempo',
            label: 'Add tempo block here…',
            disabled: track.locked,
            onSelect: () => openTempoDialog(track, undefined, playheadTick),
          },
        ],
      });
      return;
    }
    const editSnapEnabled = Boolean(track.gridPolicy?.editSnap);
    setContextMenu({
      x: pointer.clientX,
      y: pointer.clientY,
      label: track.name,
      items: [
        {
          id: 'mute',
          label: track.muted ? 'Unmute track' : 'Mute track',
          disabled: track.locked,
          onSelect: () =>
            commitProject(updateProjectTrack(project, event.id, track.id, { muted: !track.muted })),
        },
        {
          id: 'enable',
          label: track.enabled === false ? 'Enable track' : 'Disable track',
          disabled: track.locked,
          onSelect: () =>
            commitProject(
              updateProjectTrack(project, event.id, track.id, { enabled: track.enabled === false }),
            ),
        },
        {
          id: 'lock',
          label: track.locked ? 'Unlock track' : 'Lock track',
          separatorBefore: true,
          onSelect: () =>
            commitProject(
              updateProjectTrack(project, event.id, track.id, { locked: !track.locked }),
            ),
        },
        {
          id: 'edit-snap',
          label: editSnapEnabled ? 'Disable beat snap' : 'Enable beat snap',
          detail: track.gridPolicy?.division ?? 'beat',
          separatorBefore: true,
          disabled: track.locked,
          onSelect: () =>
            commitProject(
              updateProjectTrack(project, event.id, track.id, {
                gridPolicy: {
                  ...(track.gridPolicy ?? defaultGridPolicy()),
                  editSnap: !editSnapEnabled,
                },
              }),
            ),
        },
        {
          id: 'add-track',
          label: 'Add track…',
          detail: 'Name · type · output',
          separatorBefore: true,
          onSelect: () => {
            setAddTrackName(defaultTrackName(addTrackType));
            setAddTrackDialogOpen(true);
          },
        },
      ],
    });
  };

  const openRulerContext = (
    pointer: React.MouseEvent,
    tick: bigint,
    marker?: NonNullable<PlaybackEvent['markers']>[number],
  ) => {
    pointer.preventDefault();
    pointer.stopPropagation();
    setContextMenu({
      x: pointer.clientX,
      y: pointer.clientY,
      label: marker ? marker.name : `Ruler · ${formatTick(tick.toString())}`,
      items: [
        {
          id: 'seek',
          label: 'Move preview cursor here',
          onSelect: () => preview.seek(snapToTempoGrid(event, tick, 'beat')),
        },
        {
          id: 'marker',
          label: 'Add marker here',
          disabled: Boolean(marker),
          onSelect: () => commitProject(addMarker(project, event.id, tick)),
        },
        {
          id: 'in',
          label: 'Set preview IN here',
          onSelect: () => setCueInTick(tick),
        },
        {
          id: 'out',
          label: 'Set preview OUT here',
          onSelect: () => setCueOutTick(tick),
        },
        {
          id: 'delete-marker',
          label: 'Delete marker',
          danger: true,
          separatorBefore: true,
          disabled: !marker,
          onSelect: () => {
            if (marker) commitProject(removeMarker(project, event.id, marker.id));
          },
        },
      ],
    });
  };

  const openTimelineContext = (pointer: React.MouseEvent) => {
    pointer.preventDefault();
    const tempoTrack = event.tracks.find((track) => track.type === 'tempo');
    setContextMenu({
      x: pointer.clientX,
      y: pointer.clientY,
      label: 'Timeline',
      items: [
        {
          id: 'import-media',
          label: importing ? 'Importing media…' : 'Import media',
          detail: 'File picker',
          disabled: importing,
          onSelect: () => void importMedia(),
        },
        {
          id: 'add-event',
          label: 'Add event',
          onSelect: () => {
            const groupId = project.eventGroups.find((group) =>
              group.events.some((candidate) => candidate.id === event.id),
            )?.id;
            const added = addPlaybackEvent(project, groupId);
            commitProject(added.project);
            setEventId(added.eventId);
            setSelection(null);
            setSelectedClipIds(new Set());
          },
        },
        {
          id: 'add-track',
          label: 'Add track…',
          detail: 'Name · type · output',
          separatorBefore: true,
          onSelect: () => {
            setAddTrackName(defaultTrackName(addTrackType));
            setAddTrackDialogOpen(true);
          },
        },
        {
          id: tempoTrack ? 'add-tempo-block' : 'add-tempo-track',
          label: tempoTrack ? 'Add tempo block here…' : 'Add Tempo Track',
          detail: tempoTrack ? 'BPM · meter · range' : 'Pinned above content',
          onSelect: () => {
            if (tempoTrack) openTempoDialog(tempoTrack, undefined, playheadTick);
            else {
              try {
                commitProject(addTempoTrack(project, event.id));
              } catch (error) {
                onMessage(error instanceof Error ? error.message : 'Tempo Track creation failed');
              }
            }
          },
        },
        {
          id: 'marker',
          label: 'Add marker at preview cursor',
          onSelect: () => commitProject(addMarker(project, event.id, playheadTick)),
        },
        {
          id: 'loop',
          label: event.loop ? 'Clear loop' : 'Set loop from preview range',
          onSelect: () => {
            if (event.loop) commitProject(clearLoopRange(project, event.id));
            else
              commitProject(
                setLoopRange(project, event.id, cueInTick ?? 0n, cueOutTick ?? duration),
              );
          },
        },
        {
          id: 'preview',
          label: preview.state === 'playing' ? 'Pause preview' : 'Play preview',
          detail: 'Space',
          separatorBefore: true,
          onSelect: preview.toggle,
        },
        {
          id: 'stop-preview',
          label: 'Stop preview',
          onSelect: preview.stop,
        },
        {
          id: 'fit',
          label: 'Fit timeline',
          detail: 'Reset zoom',
          onSelect: () => {
            setZoom(1);
            if (timelineScrollRef.current) timelineScrollRef.current.scrollLeft = 0;
          },
        },
        {
          id: 'undo',
          label: 'Undo',
          detail: 'Ctrl+Z',
          separatorBefore: true,
          disabled: history.past.length === 0,
          onSelect: undo,
        },
        {
          id: 'redo',
          label: 'Redo',
          detail: 'Ctrl+Shift+Z',
          disabled: history.future.length === 0,
          onSelect: redo,
        },
        {
          id: 'audio-setup',
          label: 'Audio setup',
          separatorBefore: true,
          onSelect: onOpenAudioSetup,
        },
      ],
    });
  };

  const addTrack = () => {
    const name = addTrackName.trim();
    const outputTarget = addTrackType === 'video' ? selectedVideoTargetId : undefined;
    if (!name) {
      onMessage('Track name cannot be empty');
      return;
    }
    if (addTrackType === 'video' && !outputTarget) {
      onMessage('A video output target is required');
      return;
    }
    try {
      commitProject(
        addContentTrack(project, event.id, addTrackType, undefined, outputTarget, name),
      );
      setAddTrackDialogOpen(false);
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Track creation failed');
    }
  };

  const renderTrack = (track: ProjectTrack) => (
    <TimelineTrack
      analysisAllowed={!outputsArmed}
      assets={project.assets}
      durationTick={duration}
      gridLines={tempoGridLines}
      key={track.id}
      selectedClipIds={selectedClipIds}
      selectedTempoClipId={selectedTempoClipId}
      track={track}
      audioOutputChannels={Math.max(
        2,
        audioStatus?.channels ?? 0,
        ...(track.audio?.outputChannels ?? [0]),
      )}
      audioPeak={audioStatus?.trackPeaks.find((value) => value.trackId === track.id)?.peak ?? 0}
      trackHeight={(trackHeights[track.id] ?? (track.type === 'tempo' ? 43 : 58)) * trackZoom}
      onTrackResizeStart={(pointer) => beginTrackResize(track, pointer)}
      onTrackHeaderResizeStart={beginTrackHeaderResize}
      onTempoSelect={(clipId) => setSelectedTempoClipId(clipId)}
      onTempoDrag={(clip, mode, delta) => commitTempoDrag(track, clip, mode, delta)}
      onTempoContext={(pointer, clip) => openTempoContext(pointer, track, clip)}
      onSelect={(clipId, additive) => {
        setSelection({ eventId: event.id, trackId: track.id, clipId });
        setSelectedClipIds((current) => {
          const next = additive ? new Set(current) : new Set<string>();
          if (additive && next.has(clipId)) next.delete(clipId);
          else next.add(clipId);
          return next;
        });
      }}
      onDragPreview={(clip, mode, delta, targetTrackId) =>
        previewClipDrag(track, clip, mode, delta, targetTrackId)
      }
      onDrag={(clip, mode, delta, targetTrackId) => {
        setSelection({ eventId: event.id, trackId: track.id, clipId: clip.id });
        setSelectedClipIds(new Set([clip.id]));
        commitDrag(track, clip, mode, delta, targetTrackId);
      }}
      onAssetDrop={(assetId, clientX, rect) => placePoolAsset(assetId, track, clientX, rect)}
      onClipContext={(pointer, clip) => openClipContext(pointer, track, clip)}
      onTrackContext={(pointer) => openTrackContext(pointer, track)}
      onTrackPatch={(patch) =>
        commitProject(updateProjectTrack(project, event.id, track.id, patch))
      }
    />
  );
  const videoTracks = event.tracks.filter((track) => track.type === 'video');
  const audioTracks = event.tracks.filter((track) => track.type === 'audio');
  const tempoTracks = event.tracks.filter((track) => track.type === 'tempo');
  const auxiliaryTracks = event.tracks.filter(
    (track) => !['tempo', 'video', 'audio'].includes(track.type),
  );

  return (
    <section
      className={`timeline-workspace${eventsPaneCollapsed ? ' events-pane-collapsed' : ''}${inspectorPaneCollapsed ? ' inspector-pane-collapsed' : ''}`}
      data-media-drop-zone
      data-media-drop-label="Import to Media Pool"
      style={
        {
          '--events-pane-width': `${eventsPaneCollapsed ? 28 : eventsPaneWidth}px`,
          '--inspector-pane-width': `${inspectorPaneCollapsed ? 28 : inspectorPaneWidth}px`,
          '--timeline-preview-height': `${previewPaneHeight}px`,
          '--track-header-width': `${trackHeaderWidth}px`,
        } as React.CSSProperties
      }
    >
      <div className="timeline-toolbar" role="toolbar" aria-label="Timeline editing tools">
        <button
          type="button"
          className={preview.state === 'playing' ? 'preview-button active' : 'preview-button'}
          aria-label={preview.state === 'playing' ? 'Pause preview' : 'Play preview'}
          onClick={preview.toggle}
        >
          {preview.state === 'playing' ? 'Ⅱ PAUSE' : '▶ PLAY'}
        </button>
        <button
          type="button"
          aria-label="Stop preview and return to preview in"
          onClick={() => {
            preview.stop();
            preview.seek(cueInTick ?? 0n);
          }}
        >
          ■ STOP
        </button>
        <button
          type="button"
          aria-label="Previous frame"
          onClick={() => preview.seek(clamp(playheadTick - frameDurationTick, 0n, duration))}
        >
          ◀|
        </button>
        <button
          type="button"
          aria-label="Next frame"
          onClick={() => preview.seek(clamp(playheadTick + frameDurationTick, 0n, duration))}
        >
          |▶
        </button>
        <output className="timeline-preview-readout" aria-label="Preview playhead time">
          <strong>{formatTick(playheadTick.toString())}</strong>
          <span> PREVIEW</span>
        </output>
        <span className="transport-shuttle-readout">
          {preview.rate === 1 ? '1×' : `${preview.rate.toFixed(1)}×`}
        </span>
        <i className="toolbar-divider" />
        <button type="button" disabled={importing} onClick={() => void importMedia()}>
          + IMPORT & PLACE
        </button>
        <button
          type="button"
          onClick={() => {
            setAddTrackName(defaultTrackName(addTrackType));
            setAddTrackDialogOpen(true);
          }}
        >
          + TRACK
        </button>
        <button
          type="button"
          aria-pressed="true"
          title="Timeline edits snap to the active tempo grid"
        >
          SNAP · BEAT
        </button>
        <i className="toolbar-divider" />
        <label className="follow-control">
          FOLLOW
          <select
            value={followMode}
            onChange={(change) => setFollowMode(change.currentTarget.value as typeof followMode)}
          >
            <option value="off">Off</option>
            <option value="page">Page</option>
            <option value="continuous">Continuous</option>
          </select>
        </label>
        <label className="zoom-control">
          ZOOM
          <input
            type="range"
            min="1"
            max="12"
            step="0.1"
            value={zoom}
            onChange={(change) => zoomTimeline(Number(change.currentTarget.value))}
          />
        </label>
        <button
          type="button"
          onClick={() => {
            setZoom(1);
            if (timelineScrollRef.current) timelineScrollRef.current.scrollLeft = 0;
          }}
        >
          FIT
        </button>
        <span className="toolbar-spacer" />
        <button type="button" disabled={history.past.length === 0} onClick={undo}>
          UNDO
        </button>
        <button type="button" disabled={history.future.length === 0} onClick={redo}>
          REDO
        </button>
      </div>
      <aside className="timeline-events">
        <div className="timeline-left-tabs">
          <button
            type="button"
            className={leftDockTab === 'media' ? 'active' : ''}
            onClick={() => setLeftDockTab('media')}
          >
            MEDIA
          </button>
          <button
            type="button"
            className={leftDockTab === 'events' ? 'active' : ''}
            onClick={() => setLeftDockTab('events')}
          >
            EVENTS
          </button>
        </div>
        {leftDockTab === 'media' ? (
          <MediaPool
            compact
            project={project}
            selectedAssetId={selectedPoolAssetId}
            busy={importing}
            onSelectAsset={setSelectedPoolAssetId}
            onProjectChange={commitProject}
            onImport={(binId) => void importToMediaPool(binId)}
          />
        ) : (
          <div className="timeline-event-list">
            <div className="compact-pane-title">EVENTS</div>
            {project.eventGroups.map((group) => (
              <div key={group.id}>
                <strong style={{ '--group-color': group.color } as React.CSSProperties}>
                  {group.name}
                </strong>
                {group.events.map((candidate) => (
                  <button
                    type="button"
                    className={candidate.id === event.id ? 'selected' : ''}
                    key={candidate.id}
                    onClick={() => {
                      setEventId(candidate.id);
                      setSelection(null);
                      setSelectedClipIds(new Set());
                      setSelectedTempoClipId(null);
                      setTempoDialog(null);
                      preview.stop();
                      preview.seek(0n);
                    }}
                  >
                    <span>{candidate.name}</span>
                    <small>{formatTick(candidate.durationTick)}</small>
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}
      </aside>

      <button
        type="button"
        className="timeline-splitter timeline-events-splitter"
        aria-label="Resize or collapse event list"
        title="Drag to resize · Double-click to collapse"
        onPointerDown={(pointer) => beginPaneResize('events', pointer)}
        onDoubleClick={() => setEventsPaneCollapsed((current) => !current)}
      />

      <section className="timeline-editor">
        <div className="timeline-event-heading">
          <strong>{event.name}</strong>
          <span>{formatTick(event.durationTick)}</span>
          {event.loop && <span className="event-loop-state">LOOP</span>}
        </div>
        <div
          className="timeline-scroll"
          ref={timelineScrollRef}
          onContextMenu={openTimelineContext}
          onWheel={(wheel) => {
            if (wheel.ctrlKey && wheel.shiftKey) {
              wheel.preventDefault();
              setTrackZoom((current) =>
                clampNumber(current * (wheel.deltaY < 0 ? 1.12 : 1 / 1.12), 0.65, 1.8),
              );
              setFollowMode('off');
            } else if (wheel.ctrlKey) {
              wheel.preventDefault();
              zoomTimeline(zoom * (wheel.deltaY < 0 ? 1.2 : 1 / 1.2), wheel.clientX);
            } else if (Math.abs(wheel.deltaX) > 0 || wheel.shiftKey) {
              setFollowMode('off');
            }
          }}
          onPointerDown={() => {
            if (preview.state === 'playing') setFollowMode('off');
          }}
        >
          <div className="timeline-surface" style={{ width: `${zoom * 100}%` }}>
            <TimelineRuler
              durationTick={duration}
              gridLines={tempoGridLines}
              loop={event.loop}
              markers={event.markers}
              tick={playheadTick}
              onSeek={(tick) => preview.seek(snapToTempoGrid(event, tick, 'beat'))}
              onScrubStateChange={(active) => {
                setIsScrubbing(active);
                if (active && preview.state === 'playing') preview.pause();
              }}
              onContext={openRulerContext}
            />
            {tempoTracks.map(renderTrack)}
            <div className="timeline-track-section video-track-section">
              <div className="timeline-section-heading">VIDEO OUTPUTS · ONE TRACK PER TARGET</div>
              {videoTracks.length > 0 ? (
                videoTracks.map(renderTrack)
              ) : (
                <div className="timeline-section-empty">No video outputs assigned</div>
              )}
            </div>
            <div className="timeline-track-section audio-track-section">
              <div className="timeline-section-heading">
                DAW AUDIO TRACKS · ROUTING / GAIN / PAN
              </div>
              {audioTracks.length > 0 ? (
                audioTracks.map(renderTrack)
              ) : (
                <div className="timeline-section-empty">No audio tracks assigned</div>
              )}
              {auxiliaryTracks.map(renderTrack)}
            </div>
            <div
              className="timeline-new-track-drop"
              data-media-drop-zone
              data-media-drop-track-id="new"
              data-media-drop-label="Create matching track at this time"
              onDragEnter={(drag) => {
                if (drag.dataTransfer.types.includes(MEDIA_POOL_ASSET_TYPE)) {
                  drag.currentTarget.classList.add('active');
                }
              }}
              onDragLeave={(drag) => drag.currentTarget.classList.remove('active')}
              onDragOver={(drag) => {
                if (!drag.dataTransfer.types.includes(MEDIA_POOL_ASSET_TYPE)) return;
                drag.preventDefault();
                drag.dataTransfer.dropEffect = 'copy';
              }}
              onDrop={(drag) => {
                drag.preventDefault();
                drag.currentTarget.classList.remove('active');
                const assetId = drag.dataTransfer.getData(MEDIA_POOL_ASSET_TYPE);
                if (assetId) {
                  placePoolAsset(
                    assetId,
                    null,
                    drag.clientX,
                    drag.currentTarget.getBoundingClientRect(),
                  );
                }
              }}
            >
              <span>DROP MEDIA HERE TO CREATE A MATCHING TRACK</span>
            </div>
            <div className="timeline-playhead-axis" aria-hidden="true">
              <i
                className="timeline-edit-cursor"
                style={{ left: `${percent(playheadTick, duration)}%` }}
              >
                <span>{isScrubbing ? 'SCRUB' : 'PREVIEW'}</span>
              </i>
              {liveEventId === event.id && (
                <i className="timeline-playhead" ref={smoothPlayheadRef}>
                  <span />
                </i>
              )}
            </div>
          </div>
        </div>
      </section>

      <aside className="timeline-inspector">
        <TimelineMediaMonitor
          event={event}
          project={project}
          tick={playheadTick}
          eventIsLive={liveEventId === event.id}
          playing={preview.state === 'playing'}
          rate={preview.rate}
        />
        <button
          type="button"
          className="timeline-preview-splitter"
          aria-label="Resize video preview"
          title="Drag to resize preview"
          onPointerDown={beginPreviewResize}
        />
        <div className="compact-pane-title">CLIP INSPECTOR</div>
        {selected ? (
          <ClipInspector
            asset={selected.asset}
            clip={selected.clip}
            track={selected.track}
            onPatch={(patch) => {
              if (!selection) return;
              try {
                commitProject(updateMediaClip(project, selection, patch));
              } catch (error) {
                onMessage(error instanceof Error ? error.message : 'Clip edit failed');
              }
            }}
            onDelete={() => {
              if (!selection) return;
              commitProject(removeMediaClip(project, selection));
              setSelection(null);
            }}
          />
        ) : (
          <EventSettings
            event={event}
            onPatch={(patch) => {
              try {
                commitProject(updatePlaybackEvent(project, event.id, patch));
              } catch (error) {
                onMessage(error instanceof Error ? error.message : 'Event edit failed');
              }
            }}
          />
        )}
      </aside>
      <button
        type="button"
        className="timeline-splitter timeline-inspector-splitter"
        aria-label="Resize or collapse inspector"
        title="Drag to resize · Double-click to collapse"
        onPointerDown={(pointer) => beginPaneResize('inspector', pointer)}
        onDoubleClick={() => setInspectorPaneCollapsed((current) => !current)}
      />
      <AddTrackDialog
        open={addTrackDialogOpen}
        name={addTrackName}
        type={addTrackType}
        videoTargets={availableVideoTargets}
        videoTargetId={selectedVideoTargetId}
        onNameChange={setAddTrackName}
        onTypeChange={(type) => {
          setAddTrackType(type);
          setAddTrackName(defaultTrackName(type));
        }}
        onVideoTargetChange={setVideoTargetId}
        onCancel={() => setAddTrackDialogOpen(false)}
        onCreate={addTrack}
      />
      <TempoClipDialog
        state={tempoDialog}
        onChange={setTempoDialog}
        onCancel={() => setTempoDialog(null)}
        onSave={saveTempoDialog}
      />
      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </section>
  );
}

function TempoClipDialog({
  state,
  onChange,
  onCancel,
  onSave,
}: {
  state: TempoDialogState | null;
  onChange: (state: TempoDialogState) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  if (!state) return null;
  return (
    <div className="dialog-backdrop tempo-dialog-backdrop" role="presentation">
      <form
        className="tempo-clip-dialog"
        onSubmit={(event) => {
          event.preventDefault();
          onSave();
        }}
      >
        <header>
          <div>
            <span>TEMPO CLIP</span>
            <strong>{state.clipId ? 'Edit musical region' : 'Add musical region'}</strong>
          </div>
          <button type="button" aria-label="Close tempo dialog" onClick={onCancel}>
            ×
          </button>
        </header>
        <div className="tempo-dialog-grid">
          <label>
            START
            <TickInput
              value={state.startTick}
              onCommit={(startTick) => onChange({ ...state, startTick })}
            />
          </label>
          <label>
            DURATION
            <TickInput
              value={state.durationTick}
              minimum={1 / Number(PROJECT_TICKS_PER_SECOND)}
              onCommit={(durationTick) => onChange({ ...state, durationTick })}
            />
          </label>
          <label>
            BPM
            <input
              type="number"
              min="1"
              max="6000"
              step="1"
              value={state.bpm}
              onChange={(event) => onChange({ ...state, bpm: Number(event.target.value) })}
            />
          </label>
          <label>
            BEATS / BAR
            <select
              value={state.timeSignatureNumerator}
              onChange={(event) =>
                onChange({ ...state, timeSignatureNumerator: Number(event.target.value) })
              }
            >
              {Array.from({ length: 16 }, (_, index) => index + 1).map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <label>
            BEAT VALUE
            <select
              value={state.timeSignatureDenominator}
              onChange={(event) =>
                onChange({
                  ...state,
                  timeSignatureDenominator: Number(
                    event.target.value,
                  ) as TempoClip['timeSignatureDenominator'],
                })
              }
            >
              {[1, 2, 4, 8, 16, 32].map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p>Tempo blocks define the musical grid beneath their range. Gaps remain absolute time.</p>
        <footer>
          <button type="button" onClick={onCancel}>
            CANCEL
          </button>
          <button type="submit" className="primary-button">
            SAVE TEMPO
          </button>
        </footer>
      </form>
    </div>
  );
}

function AddTrackDialog({
  open,
  name,
  type,
  videoTargets,
  videoTargetId,
  onNameChange,
  onTypeChange,
  onVideoTargetChange,
  onCancel,
  onCreate,
}: {
  open: boolean;
  name: string;
  type: ContentTrackType;
  videoTargets: Array<{ id: string; label: string }>;
  videoTargetId: string;
  onNameChange: (name: string) => void;
  onTypeChange: (type: ContentTrackType) => void;
  onVideoTargetChange: (targetId: string) => void;
  onCancel: () => void;
  onCreate: () => void;
}) {
  if (!open) return null;
  const videoUnavailable = type === 'video' && videoTargets.length === 0;
  return (
    <div className="dialog-backdrop add-track-backdrop" role="presentation">
      <form
        className="add-track-dialog"
        onSubmit={(event) => {
          event.preventDefault();
          if (!videoUnavailable) onCreate();
        }}
      >
        <header>
          <div>
            <span>NEW TRACK</span>
            <strong>Add to timeline</strong>
          </div>
          <button type="button" aria-label="Close add track dialog" onClick={onCancel}>
            ×
          </button>
        </header>
        <label>
          TRACK NAME
          <input
            autoFocus
            value={name}
            maxLength={200}
            onChange={(event) => onNameChange(event.currentTarget.value)}
          />
        </label>
        <label>
          TYPE
          <select
            value={type}
            onChange={(event) => onTypeChange(event.target.value as ContentTrackType)}
          >
            <option value="video">Video</option>
            <option value="audio">Audio</option>
            <option value="dmx">DMX</option>
            <option value="command">Command</option>
          </select>
        </label>
        <label>
          OUTPUT TARGET
          {type === 'video' ? (
            <select
              value={videoTargetId}
              disabled={videoUnavailable}
              onChange={(event) => onVideoTargetChange(event.target.value)}
            >
              {videoTargets.map((target) => (
                <option key={target.id} value={target.id}>
                  {target.label}
                </option>
              ))}
              {videoUnavailable && <option value="">No available target</option>}
            </select>
          ) : (
            <select value="default" disabled aria-label="Default routing">
              <option value="default">Default routing</option>
            </select>
          )}
        </label>
        <p>
          {videoUnavailable
            ? 'Add or free a video output before creating this track.'
            : 'Routing can be refined from the track controls.'}
        </p>
        <footer>
          <button type="button" onClick={onCancel}>
            CANCEL
          </button>
          <button type="submit" className="primary-button" disabled={videoUnavailable}>
            ADD TRACK
          </button>
        </footer>
      </form>
    </div>
  );
}

function EventSettings({
  event,
  onPatch,
}: {
  event: PlaybackEvent;
  onPatch: (patch: Partial<Pick<PlaybackEvent, 'name' | 'durationTick' | 'nextAction'>>) => void;
}) {
  return (
    <div className="clip-inspector event-settings">
      <strong>{event.name}</strong>
      <span>EVENT SETTINGS · select a clip for clip controls</span>
      <label>
        NAME
        <input
          key={event.name}
          defaultValue={event.name}
          maxLength={200}
          onBlur={(input) => {
            const value = input.currentTarget.value.trim();
            if (value && value !== event.name) onPatch({ name: value });
          }}
        />
      </label>
      <label>
        DURATION
        <TickInput
          value={event.durationTick}
          minimum={1 / Number(PROJECT_TICKS_PER_SECOND)}
          onCommit={(durationTick) => onPatch({ durationTick })}
        />
      </label>
      <label>
        NEXT
        <select
          value={event.nextAction}
          onChange={(input) =>
            onPatch({ nextAction: input.target.value as PlaybackEvent['nextAction'] })
          }
        >
          <option value="waitForGo">Wait for GO</option>
          <option value="autoAdvance">Auto advance</option>
          <option value="loopEvent">Loop event</option>
          <option value="stop">Stop</option>
        </select>
      </label>
    </div>
  );
}

function TimelineRuler({
  durationTick,
  gridLines,
  loop,
  markers,
  tick,
  onSeek,
  onScrubStateChange,
  onContext,
}: {
  durationTick: bigint;
  gridLines: TempoGridLine[];
  loop?: PlaybackEvent['loop'];
  markers?: PlaybackEvent['markers'];
  tick: bigint;
  onSeek: (tick: bigint) => void;
  onScrubStateChange: (active: boolean) => void;
  onContext: (
    pointer: React.MouseEvent,
    tick: bigint,
    marker?: NonNullable<PlaybackEvent['markers']>[number],
  ) => void;
}) {
  const tickAtPointer = (pointer: React.MouseEvent<HTMLElement>) => {
    const rect = pointer.currentTarget.getBoundingClientRect();
    const ratio = clampNumber((pointer.clientX - rect.left) / rect.width, 0, 1);
    return BigInt(Math.round(Number(durationTick) * ratio));
  };
  const scrub = useRulerScrub({
    durationTick,
    onScrub: onSeek,
    onScrubStart: () => onScrubStateChange(true),
    onScrubEnd: () => onScrubStateChange(false),
  });
  return (
    <button
      type="button"
      className={`timeline-ruler${scrub.scrubbing ? ' scrubbing' : ''}`}
      aria-label="Timeline ruler and preview playhead"
      aria-valuemin={0}
      aria-valuemax={Number(durationTick)}
      aria-valuenow={Number(tick)}
      {...scrub.scrubProps}
      onContextMenu={(event) => onContext(event, tickAtPointer(event))}
    >
      {loop && (
        <i
          className="timeline-loop-range"
          style={{
            left: `${percent(BigInt(loop.startTick), durationTick)}%`,
            width: `${percent(BigInt(loop.endTick) - BigInt(loop.startTick), durationTick)}%`,
          }}
        />
      )}
      {gridLines.map((line) => (
        <i
          className={`timeline-ruler-grid-line grid-${line.kind}`}
          key={`${line.clipId}:${line.tick.toString()}`}
          style={{ left: `${percent(line.tick, durationTick)}%` }}
          title={line.kind === 'bar' ? `Bar ${line.barNumber}` : undefined}
        >
          {line.kind === 'bar' && <span>{line.barNumber}</span>}
        </i>
      ))}
      {markers?.map((marker) => (
        <i
          className="timeline-marker"
          key={marker.id}
          style={
            {
              left: `${percent(BigInt(marker.tick), durationTick)}%`,
              '--marker-color': marker.color,
            } as React.CSSProperties
          }
          title={`${marker.name} · ${formatTick(marker.tick)}`}
          onContextMenu={(pointer) => onContext(pointer, BigInt(marker.tick), marker)}
        >
          <span>{marker.name}</span>
        </i>
      ))}
      {Array.from({ length: 11 }, (_, index) => (
        <span key={index} style={{ left: `${index * 10}%` }}>
          {formatTick(((durationTick * BigInt(index)) / 10n).toString()).slice(3, 8)}
        </span>
      ))}
    </button>
  );
}

function TimelineTrack({
  track,
  assets,
  analysisAllowed,
  durationTick,
  gridLines,
  selectedClipIds,
  selectedTempoClipId,
  trackHeight,
  onSelect,
  onDragPreview,
  onDrag,
  onAssetDrop,
  onClipContext,
  onTrackContext,
  onTrackResizeStart,
  onTrackHeaderResizeStart,
  onTempoSelect,
  onTempoDrag,
  onTempoContext,
  onTrackPatch,
  audioOutputChannels,
  audioPeak,
}: {
  track: ProjectTrack;
  assets: ProjectAsset[];
  analysisAllowed: boolean;
  durationTick: bigint;
  gridLines: TempoGridLine[];
  selectedClipIds: Set<string>;
  selectedTempoClipId: string | null;
  trackHeight: number;
  onSelect: (clipId: string, additive: boolean) => void;
  onDragPreview: (
    clip: MediaClip,
    mode: DragMode,
    deltaTick: bigint,
    targetTrackId: string,
  ) => ClipDragPreview;
  onDrag: (clip: MediaClip, mode: DragMode, deltaTick: bigint, targetTrackId: string) => void;
  onAssetDrop: (assetId: string, clientX: number, rect: DOMRect) => void;
  onClipContext: (pointer: React.MouseEvent, clip: MediaClip) => void;
  onTrackContext: (pointer: React.MouseEvent) => void;
  onTrackResizeStart: (pointer: React.PointerEvent) => void;
  onTrackHeaderResizeStart: (pointer: React.PointerEvent) => void;
  onTempoSelect: (clipId: string) => void;
  onTempoDrag: (clip: TempoClip, mode: TempoDragMode, deltaTick: bigint) => void;
  onTempoContext: (pointer: React.MouseEvent, clip: TempoClip) => void;
  onTrackPatch: (patch: Parameters<typeof updateProjectTrack>[3]) => void;
  audioOutputChannels: number;
  audioPeak: number;
}) {
  const audioRoutes = track.audio
    ? buildAudioOutputRoutes(audioOutputChannels, track.audio.outputChannels)
    : [];
  return (
    <div
      className={`timeline-track track-${track.type}`}
      data-timeline-track-id={track.id}
      data-timeline-track-type={track.type}
      style={{ '--track-height': `${trackHeight}px` } as React.CSSProperties}
    >
      <header onContextMenu={onTrackContext}>
        <button
          type="button"
          className="timeline-track-header-resizer"
          aria-label="Resize track control column"
          title="Drag to resize track controls"
          onPointerDown={onTrackHeaderResizeStart}
        />
        <span>{track.type === 'tempo' ? 'TEMPO /' : track.type.toUpperCase()}</span>
        <strong>{track.name}</strong>
        {track.type === 'video' && (
          <small className="video-output-binding">
            OUT · {track.video?.outputTargetId ?? 'UNASSIGNED'}
          </small>
        )}
        {track.type === 'audio' && track.audio && (
          <div className="audio-track-controls">
            <input
              aria-label={`${track.name} gain`}
              className="track-gain"
              type="range"
              min="-96"
              max="12"
              step="0.1"
              value={track.audio.gainDb}
              disabled={track.locked}
              onChange={(change) =>
                onTrackPatch({
                  audio: { ...track.audio!, gainDb: Number(change.currentTarget.value) },
                })
              }
            />
            <input
              aria-label={`${track.name} pan`}
              className="track-pan"
              type="range"
              min="-1"
              max="1"
              step="0.01"
              value={track.audio.pan}
              disabled={track.locked}
              onChange={(change) =>
                onTrackPatch({
                  audio: { ...track.audio!, pan: Number(change.currentTarget.value) },
                })
              }
            />
            <span>{track.audio.gainDb.toFixed(1)} dB</span>
            <select
              aria-label={`${track.name} output bus`}
              value={track.audio.outputChannels.join(',')}
              disabled={track.locked}
              title="Route this track to physical outputs on the active audio interface"
              onChange={(change) =>
                onTrackPatch({
                  audio: {
                    ...track.audio!,
                    outputChannels: change.currentTarget.value
                      .split(',')
                      .map((channel) => Number(channel)),
                  },
                })
              }
            >
              {audioRoutes.map((route) => (
                <option key={route.value} value={route.value}>
                  {route.label}
                </option>
              ))}
            </select>
            <i className="track-db-meter" aria-label={`${track.name} audio level meter`}>
              <b style={{ width: `${Math.min(100, Math.max(0, audioPeak * 100))}%` }} />
            </i>
          </div>
        )}
        {track.type !== 'tempo' && (
          <div className="track-quick-controls">
            <button
              type="button"
              aria-label={`Mute ${track.name}`}
              className={track.muted ? 'active' : ''}
              aria-pressed={Boolean(track.muted)}
              disabled={track.locked}
              onClick={() => onTrackPatch({ muted: !track.muted })}
            >
              M
            </button>
            <button
              type="button"
              aria-label={`Solo ${track.name}`}
              disabled
              title="Solo is reserved until deterministic solo-bus routing is implemented"
            >
              S
            </button>
            {track.locked && <b>L</b>}
          </div>
        )}
      </header>
      <button
        type="button"
        className="timeline-track-resizer"
        aria-label={`Resize ${track.name} track`}
        title="Drag to resize track"
        onPointerDown={onTrackResizeStart}
      />
      <div
        className="timeline-lane"
        data-media-drop-zone
        data-media-drop-track-id={
          track.type === 'audio' || track.type === 'video' ? track.id : undefined
        }
        data-media-drop-label={
          track.type === 'audio' || track.type === 'video'
            ? `Place on ${track.name}`
            : 'Import to Media Pool'
        }
        onDragEnter={(drag) => {
          if (drag.dataTransfer.types.includes(MEDIA_POOL_ASSET_TYPE)) {
            drag.currentTarget.classList.add('asset-drop-target');
          }
        }}
        onDragLeave={(drag) => drag.currentTarget.classList.remove('asset-drop-target')}
        onDragOver={(drag) => {
          if (!drag.dataTransfer.types.includes(MEDIA_POOL_ASSET_TYPE)) return;
          drag.preventDefault();
          drag.dataTransfer.dropEffect = 'copy';
        }}
        onDrop={(drag) => {
          drag.preventDefault();
          drag.stopPropagation();
          drag.currentTarget.classList.remove('asset-drop-target');
          const assetId = drag.dataTransfer.getData(MEDIA_POOL_ASSET_TYPE);
          if (assetId)
            onAssetDrop(assetId, drag.clientX, drag.currentTarget.getBoundingClientRect());
        }}
      >
        <TempoGridOverlay durationTick={durationTick} lines={gridLines} />
        {track.type === 'tempo'
          ? track.tempo?.clips.map((clip) => (
              <TempoClipView
                clip={clip}
                durationTick={durationTick}
                selected={selectedTempoClipId === clip.id}
                key={clip.id}
                onSelect={() => onTempoSelect(clip.id)}
                onDrag={(mode, delta) => onTempoDrag(clip, mode, delta)}
                onContext={(pointer) => onTempoContext(pointer, clip)}
              />
            ))
          : track.clips?.map((clip) => {
              const asset = assets.find((candidate) => candidate.id === clip.assetId);
              return (
                <MediaClipView
                  analysisAllowed={analysisAllowed}
                  asset={asset}
                  clip={clip}
                  durationTick={durationTick}
                  key={clip.id}
                  selected={selectedClipIds.has(clip.id)}
                  onSelect={(additive) => onSelect(clip.id, additive)}
                  onDragPreview={(mode, delta, targetTrackId) =>
                    onDragPreview(clip, mode, delta, targetTrackId)
                  }
                  onDrag={(mode, delta, targetTrackId) => onDrag(clip, mode, delta, targetTrackId)}
                  onContext={(pointer) => onClipContext(pointer, clip)}
                />
              );
            })}
      </div>
    </div>
  );
}

function buildAudioOutputRoutes(channelCount: number, current: number[]) {
  const routes = new Map<string, { value: string; label: string }>();
  const currentValue = current.join(',');
  routes.set(currentValue, {
    value: currentValue,
    label: current.length === 1 ? `OUT ${current[0]}` : `OUT ${current.join(' / ')}`,
  });
  for (let channel = 1; channel <= channelCount; channel += 1) {
    routes.set(String(channel), { value: String(channel), label: `MONO ${channel}` });
  }
  for (let channel = 1; channel < channelCount; channel += 2) {
    const value = `${channel},${channel + 1}`;
    routes.set(value, { value, label: `ST ${channel} / ${channel + 1}` });
  }
  return Array.from(routes.values());
}

function TempoGridOverlay({
  durationTick,
  lines,
}: {
  durationTick: bigint;
  lines: TempoGridLine[];
}) {
  return (
    <div className="timeline-musical-grid" aria-hidden="true">
      {lines.map((line) => (
        <i
          className={`timeline-grid-line grid-${line.kind}`}
          key={`${line.clipId}:${line.tick.toString()}`}
          style={{ left: `${percent(line.tick, durationTick)}%` }}
        />
      ))}
    </div>
  );
}

function TempoClipView({
  clip,
  durationTick,
  selected,
  onSelect,
  onDrag,
  onContext,
}: {
  clip: TempoClip;
  durationTick: bigint;
  selected: boolean;
  onSelect: () => void;
  onDrag: (mode: TempoDragMode, deltaTick: bigint) => void;
  onContext: (pointer: React.MouseEvent) => void;
}) {
  const begin = (event: React.PointerEvent, mode: TempoDragMode) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    onSelect();
    const lane = event.currentTarget.closest('.timeline-lane');
    const clipElement = event.currentTarget.closest('.tempo-region');
    if (!(lane instanceof HTMLElement) || !(clipElement instanceof HTMLElement)) return;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const width = lane.getBoundingClientRect().width;
    const originalWidth = clipElement.getBoundingClientRect().width;
    let moved = false;
    let latestDelta = 0n;
    clipElement.setPointerCapture(pointerId);

    const resetVisual = () => {
      clipElement.classList.remove('dragging', `drag-${mode}`);
      clipElement.style.removeProperty('transform');
      clipElement.style.removeProperty('width');
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKeyDown);
      resetVisual();
      if (clipElement.hasPointerCapture(pointerId)) clipElement.releasePointerCapture(pointerId);
    };
    const onMove = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return;
      const deltaPx = pointer.clientX - startX;
      if (!moved && Math.abs(deltaPx) < 3) return;
      moved = true;
      latestDelta = BigInt(Math.round((deltaPx / width) * Number(durationTick)));
      clipElement.classList.add('dragging', `drag-${mode}`);
      if (mode === 'move') {
        clipElement.style.transform = `translate3d(${deltaPx}px, 0, 0)`;
      } else if (mode === 'trimEnd') {
        clipElement.style.width = `${Math.max(8, originalWidth + deltaPx)}px`;
      } else {
        const appliedPx = Math.min(originalWidth - 8, deltaPx);
        clipElement.style.transform = `translate3d(${appliedPx}px, 0, 0)`;
        clipElement.style.width = `${Math.max(8, originalWidth - appliedPx)}px`;
      }
    };
    const onUp = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return;
      cleanup();
      if (moved) onDrag(mode, latestDelta);
    };
    const onCancel = (pointer: PointerEvent) => {
      if (pointer.pointerId === pointerId) cleanup();
    };
    const onKeyDown = (key: KeyboardEvent) => {
      if (key.key !== 'Escape') return;
      key.preventDefault();
      cleanup();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKeyDown);
  };

  return (
    <div
      className={`tempo-region${selected ? ' selected' : ''}`}
      role="button"
      tabIndex={0}
      style={{
        left: `${percent(BigInt(clip.startTick), durationTick)}%`,
        width: `${percent(BigInt(clip.durationTick), durationTick)}%`,
      }}
      aria-label={`${bpmFromTempoClip(clip)} BPM, ${clip.timeSignatureNumerator}/${clip.timeSignatureDenominator}`}
      onPointerDown={(event) => begin(event, 'move')}
      onContextMenu={onContext}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') onSelect();
      }}
    >
      <i
        className="tempo-handle handle-start"
        onPointerDown={(event) => begin(event, 'trimStart')}
      />
      <strong>{bpmFromTempoClip(clip)} BPM</strong>
      <span>
        {clip.timeSignatureNumerator}/{clip.timeSignatureDenominator}
      </span>
      <i className="tempo-handle handle-end" onPointerDown={(event) => begin(event, 'trimEnd')} />
    </div>
  );
}

function MediaClipView({
  clip,
  asset,
  analysisAllowed,
  durationTick,
  selected,
  onSelect,
  onDragPreview,
  onDrag,
  onContext,
}: {
  clip: MediaClip;
  asset: ProjectAsset | undefined;
  analysisAllowed: boolean;
  durationTick: bigint;
  selected: boolean;
  onSelect: (additive: boolean) => void;
  onDragPreview: (mode: DragMode, deltaTick: bigint, targetTrackId: string) => ClipDragPreview;
  onDrag: (mode: DragMode, deltaTick: bigint, targetTrackId: string) => void;
  onContext: (pointer: React.MouseEvent) => void;
}) {
  const begin = (event: React.PointerEvent, mode: DragMode) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    onSelect(event.shiftKey || event.ctrlKey || event.metaKey);
    const lane = event.currentTarget.closest('.timeline-lane');
    const clipElement = event.currentTarget.closest('.media-clip');
    if (!(lane instanceof HTMLElement) || !(clipElement instanceof HTMLElement)) return;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const width = lane.getBoundingClientRect().width;
    const originalWidth = clipElement.getBoundingClientRect().width;
    const sourceLaneTop = lane.getBoundingClientRect().top;
    const sourceTrackId =
      clipElement.closest<HTMLElement>('[data-timeline-track-id]')?.dataset.timelineTrackId ?? '';
    const scroller = clipElement.closest<HTMLElement>('.timeline-scroll');
    let moved = false;
    let latestPreview: ClipDragPreview = {
      deltaTick: 0n,
      targetTrackId: sourceTrackId,
      valid: true,
      message: '',
    };
    let ghost: HTMLElement | null = null;
    let highlightedLane: HTMLElement | null = null;
    clipElement.setPointerCapture(pointerId);

    const resetVisual = () => {
      clipElement.classList.remove('dragging-source');
      highlightedLane?.classList.remove('clip-drop-target', 'invalid');
      ghost?.remove();
      ghost = null;
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKeyDown);
      resetVisual();
      if (clipElement.hasPointerCapture(pointerId)) clipElement.releasePointerCapture(pointerId);
    };
    const onMove = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return;
      const deltaPx = pointer.clientX - startX;
      if (!moved && Math.abs(deltaPx) < 3) return;
      if (!moved) {
        ghost = clipElement.cloneNode(true) as HTMLElement;
        ghost.classList.remove('selected');
        ghost.classList.add('clip-drag-ghost', `drag-${mode}`);
        ghost.removeAttribute('tabindex');
        ghost.setAttribute('aria-hidden', 'true');
        lane.appendChild(ghost);
        clipElement.classList.add('dragging-source');
      }
      moved = true;
      const rawDelta = BigInt(Math.round((deltaPx / width) * Number(durationTick)));
      const targetTrack =
        mode === 'move'
          ? document
              .elementsFromPoint(pointer.clientX, pointer.clientY)
              .map((element) => element.closest<HTMLElement>('[data-timeline-track-id]'))
              .find(Boolean)
          : clipElement.closest<HTMLElement>('[data-timeline-track-id]');
      const targetTrackId = targetTrack?.dataset.timelineTrackId ?? sourceTrackId;
      latestPreview = onDragPreview(mode, rawDelta, targetTrackId);
      const targetLane = targetTrack?.querySelector<HTMLElement>('.timeline-lane') ?? lane;
      if (highlightedLane !== targetLane) {
        highlightedLane?.classList.remove('clip-drop-target', 'invalid');
        highlightedLane = targetLane;
      }
      highlightedLane.classList.add('clip-drop-target');
      highlightedLane.classList.toggle('invalid', !latestPreview.valid);
      ghost?.classList.toggle('invalid', !latestPreview.valid);
      const appliedPx = (Number(latestPreview.deltaTick) / Number(durationTick)) * width;
      if (mode === 'move') {
        const targetTop = targetLane.getBoundingClientRect().top;
        if (ghost) {
          ghost.style.transform = `translate3d(${appliedPx}px, ${targetTop - sourceLaneTop}px, 0)`;
        }
      } else if (mode === 'trimEnd') {
        if (ghost) ghost.style.width = `${Math.max(8, originalWidth + appliedPx)}px`;
      } else {
        const clampedPx = Math.min(originalWidth - 8, appliedPx);
        if (ghost) {
          ghost.style.transform = `translate3d(${clampedPx}px, 0, 0)`;
          ghost.style.width = `${Math.max(8, originalWidth - clampedPx)}px`;
        }
      }
      const feedback = ghost?.querySelector<HTMLOutputElement>('.clip-drag-feedback');
      if (feedback) {
        const sign = latestPreview.deltaTick >= 0n ? '+' : '−';
        const absolute =
          latestPreview.deltaTick >= 0n ? latestPreview.deltaTick : -latestPreview.deltaTick;
        feedback.textContent = latestPreview.valid
          ? `${modeLabel(mode)} ${sign}${formatTick(absolute.toString())} · ${latestPreview.message}`
          : `BLOCKED · ${latestPreview.message}`;
      }
      if (scroller) {
        const rect = scroller.getBoundingClientRect();
        if (pointer.clientX < rect.left + 32) scroller.scrollLeft -= 12;
        else if (pointer.clientX > rect.right - 32) scroller.scrollLeft += 12;
      }
    };
    const onUp = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return;
      cleanup();
      if (moved && latestPreview.valid) {
        onDrag(mode, latestPreview.deltaTick, latestPreview.targetTrackId);
      }
    };
    const onCancel = (pointer: PointerEvent) => {
      if (pointer.pointerId === pointerId) cleanup();
    };
    const onKeyDown = (key: KeyboardEvent) => {
      if (key.key !== 'Escape') return;
      key.preventDefault();
      cleanup();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKeyDown);
  };
  return (
    <button
      type="button"
      className={`media-clip${selected ? ' selected' : ''}`}
      style={{
        left: `${percent(BigInt(clip.startTick), durationTick)}%`,
        width: `${percent(BigInt(clip.durationTick), durationTick)}%`,
      }}
      onPointerDown={(event) => begin(event, 'move')}
      onContextMenu={onContext}
    >
      <MediaClipContent
        key={asset?.id ?? 'missing'}
        asset={asset}
        clip={clip}
        analysisAllowed={analysisAllowed}
      />
      <output className="clip-drag-feedback" />
      <i
        className="clip-handle handle-start"
        onPointerDown={(event) => begin(event, 'trimStart')}
      />
      <strong>{asset?.displayName ?? 'Missing asset'}</strong>
      <span>
        {formatTick(clip.durationTick)} · {clip.playbackRate.toFixed(2)}×
      </span>
      <i className="clip-handle handle-end" onPointerDown={(event) => begin(event, 'trimEnd')} />
    </button>
  );
}

function ClipInspector({
  clip,
  track,
  asset,
  onPatch,
  onDelete,
}: {
  clip: MediaClip;
  track: ProjectTrack;
  asset: ProjectAsset;
  onPatch: (patch: Partial<MediaClip>) => void;
  onDelete: () => void;
}) {
  return (
    <div className="clip-inspector">
      <strong>{asset.displayName}</strong>
      <span>{track.name}</span>
      {track.type === 'video' && (
        <span className="inspector-binding">
          DIRECT OUTPUT · {track.video?.outputTargetId ?? 'UNASSIGNED'}
        </span>
      )}
      <label>
        START
        <TickInput value={clip.startTick} onCommit={(value) => onPatch({ startTick: value })} />
      </label>
      <label>
        DURATION
        <TickInput
          value={clip.durationTick}
          minimum={1 / Number(PROJECT_TICKS_PER_SECOND)}
          onCommit={(value) => onPatch({ durationTick: value })}
        />
      </label>
      <label>
        SOURCE IN
        <TickInput
          value={clip.sourceInTick}
          onCommit={(value) => onPatch({ sourceInTick: value })}
        />
      </label>
      <label>
        RATE
        <input
          type="number"
          min="0.05"
          max="8"
          step="0.05"
          value={clip.playbackRate}
          onChange={(event) => onPatch({ playbackRate: Number(event.target.value) })}
        />
      </label>
      <label>
        FADE IN
        <TickInput value={clip.fadeInTick} onCommit={(value) => onPatch({ fadeInTick: value })} />
      </label>
      <label>
        FADE OUT
        <TickInput value={clip.fadeOutTick} onCommit={(value) => onPatch({ fadeOutTick: value })} />
      </label>
      <button type="button" className="danger-button" onClick={onDelete}>
        DELETE CLIP
      </button>
    </div>
  );
}

function TickInput({
  value,
  minimum = 0,
  onCommit,
}: {
  value: string;
  minimum?: number;
  onCommit: (value: string) => void;
}) {
  return (
    <input
      type="number"
      min={minimum}
      step="0.01"
      value={Number(BigInt(value)) / Number(PROJECT_TICKS_PER_SECOND)}
      onChange={(event) => {
        const seconds = Number(event.target.value);
        if (Number.isFinite(seconds) && seconds >= minimum) {
          onCommit(BigInt(Math.round(seconds * Number(PROJECT_TICKS_PER_SECOND))).toString());
        }
      }}
    />
  );
}

function TimelineMediaMonitor({
  project,
  event,
  tick,
  eventIsLive,
  playing,
  rate,
}: {
  project: ZhowProject;
  event: PlaybackEvent;
  tick: bigint;
  eventIsLive: boolean;
  playing: boolean;
  rate: number;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const active = (() => {
    for (const track of event.tracks) {
      if (track.type !== 'video' || !track.enabled || track.muted) continue;
      const clip = track.clips?.find((candidate) => {
        const start = BigInt(candidate.startTick);
        return tick >= start && tick < start + BigInt(candidate.durationTick);
      });
      if (!clip) continue;
      const asset = project.assets.find((candidate) => candidate.id === clip.assetId);
      if (asset?.absolutePathHint || asset?.relativePath) return { clip, asset };
    }
    return null;
  })();
  const path = active?.asset.absolutePathHint;
  const source = path && window.__TAURI_INTERNALS__ ? convertFileSrc(path) : '';
  const activeAudio = event.tracks.flatMap((track) => {
    if (track.type !== 'audio' || !track.enabled || track.muted) return [];
    return (track.clips ?? []).flatMap((clip) => {
      const start = BigInt(clip.startTick);
      if (tick < start || tick >= start + BigInt(clip.durationTick)) return [];
      const asset = project.assets.find((candidate) => candidate.id === clip.assetId);
      return asset?.absolutePathHint && window.__TAURI_INTERNALS__ ? [{ clip, asset, track }] : [];
    });
  });

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !active) return;
    const timelineOffset = tick - BigInt(active.clip.startTick);
    const localTick =
      BigInt(active.clip.sourceInTick) +
      BigInt(Math.round(Number(timelineOffset) * active.clip.playbackRate));
    const seconds = Number(localTick) / Number(PROJECT_TICKS_PER_SECOND);
    if (Math.abs(video.currentTime - seconds) > 0.12) video.currentTime = Math.max(0, seconds);
    const effectiveRate = rate * active.clip.playbackRate;
    video.playbackRate = clampNumber(Math.abs(effectiveRate), 0.25, 4);
    if (playing && effectiveRate > 0) {
      if (video.paused) void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  }, [active, playing, rate, tick]);

  return (
    <div className="video-preview">
      {source ? (
        <video ref={videoRef} src={source} muted playsInline />
      ) : (
        <div>
          <strong>STAGE PREVIEW</strong>
          <span>{active ? 'Desktop media path unavailable' : 'No video at playhead'}</span>
        </div>
      )}
      {activeAudio.map(({ clip, asset, track }) => (
        <SynchronizedAudio
          key={clip.id}
          source={convertFileSrc(asset.absolutePathHint!)}
          clip={clip}
          tick={tick}
          playing={playing}
          rate={rate}
          volume={
            project.settings.masterVolume *
            Math.min(1, Math.pow(10, (track.audio?.gainDb ?? 0) / 20))
          }
        />
      ))}
      <span className="preview-badge">
        {activeAudio.length > 0 ? `${activeAudio.length} AUDIO ACTIVE` : 'EDITOR MONITOR'}
      </span>
      {eventIsLive && <span className="preview-live-badge">LIVE EVENT · PREVIEW IS ISOLATED</span>}
    </div>
  );
}

function SynchronizedAudio({
  source,
  clip,
  tick,
  playing,
  rate,
  volume,
}: {
  source: string;
  clip: MediaClip;
  tick: bigint;
  playing: boolean;
  rate: number;
  volume: number;
}) {
  const audioRef = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const timelineOffset = tick - BigInt(clip.startTick);
    const sourceTick =
      BigInt(clip.sourceInTick) + BigInt(Math.round(Number(timelineOffset) * clip.playbackRate));
    const seconds = Math.max(0, Number(sourceTick) / Number(PROJECT_TICKS_PER_SECOND));
    const bounded = Number.isFinite(audio.duration)
      ? Math.min(seconds, Math.max(0, audio.duration - 0.001))
      : seconds;
    if (Math.abs(audio.currentTime - bounded) > (playing ? 0.08 : 0.015)) {
      audio.currentTime = bounded;
    }
    audio.volume = clampNumber(volume, 0, 1);
    const effectiveRate = rate * clip.playbackRate;
    if (playing && effectiveRate > 0) {
      audio.playbackRate = clampNumber(effectiveRate, 0.25, 4);
      if (audio.paused) void audio.play().catch(() => undefined);
    } else {
      audio.pause();
    }
  }, [clip, playing, rate, tick, volume]);
  return <audio ref={audioRef} src={source} preload="auto" />;
}

function findEvent(project: ZhowProject, eventId: string): PlaybackEvent | null {
  for (const group of project.eventGroups) {
    const event = group.events.find((candidate) => candidate.id === eventId);
    if (event) return event;
  }
  return null;
}

function findClip(
  project: ZhowProject,
  selection: TimelineSelection,
): { clip: MediaClip; track: ProjectTrack; asset: ProjectAsset } | null {
  const event = findEvent(project, selection.eventId);
  const track = event?.tracks.find((candidate) => candidate.id === selection.trackId);
  const clip = track?.clips?.find((candidate) => candidate.id === selection.clipId);
  const asset = clip && project.assets.find((candidate) => candidate.id === clip.assetId);
  return clip && track && asset ? { clip, track, asset } : null;
}

function percent(value: bigint, total: bigint): number {
  if (total <= 0n) return 0;
  return Number((value * 100_000n) / total) / 1000;
}

function clamp(value: bigint, minimum: bigint, maximum: bigint): bigint {
  return value < minimum ? minimum : value > maximum ? maximum : value;
}

function clampNumber(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function modeLabel(mode: DragMode): string {
  return {
    move: 'MOVE',
    trimStart: 'TRIM IN',
    trimEnd: 'TRIM OUT',
  }[mode];
}

function defaultTempoDuration(
  eventDuration: bigint,
  start: bigint,
  bpm: number,
  numerator: number,
  denominator: TempoClip['timeSignatureDenominator'],
): string {
  const microseconds = BigInt(Math.round(60_000_000 / Math.max(1, bpm)));
  const quarterTicks = (PROJECT_TICKS_PER_SECOND * microseconds) / 1_000_000n;
  const beatTicks = (quarterTicks * 4n) / BigInt(denominator);
  const barTicks = beatTicks * BigInt(numerator);
  const remaining = eventDuration - start;
  return clamp(barTicks * 4n, 1n, remaining).toString();
}

function defaultGridPolicy(): NonNullable<ProjectTrack['gridPolicy']> {
  return {
    division: 'beat',
    editSnap: false,
    runtimeQuantize: false,
    musicalLockDefault: false,
  };
}

function defaultTrackName(type: ContentTrackType): string {
  return {
    video: 'Video Track',
    audio: 'Audio Track',
    dmx: 'DMX Track',
    command: 'Command Track',
  }[type];
}
