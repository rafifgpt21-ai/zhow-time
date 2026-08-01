import { convertFileSrc } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';

import { formatTick, PROJECT_TICKS_PER_SECOND, type PlaybackCommand } from '../../protocol/engine';
import {
  addContentTrack,
  addMarker,
  addPlaybackEvent,
  availableVideoOutputTargets,
  clearLoopRange,
  duplicateMediaClip,
  importAndPlaceMedia,
  removeMediaClip,
  removeMediaClips,
  removeMarker,
  snapTimelineTick,
  splitClipAtPlayhead,
  setLoopRange,
  updateMediaClip,
  updatePlaybackEvent,
  updateProjectTrack,
  type TimelineSelection,
} from '../../domain/timeline';
import type {
  MediaClip,
  PlaybackEvent,
  ProjectAsset,
  ProjectTrack,
  ZhowProject,
} from '../../domain/project';
import { sendPlaybackCommand } from '../../engine/engineClient';
import { usePreviewTransport } from '../../engine/previewTransport';
import { useSmoothPlayhead } from '../../engine/transportClock';
import { inspectMediaAsset } from '../../projects/mediaImport';
import { pickMediaPaths } from '../../projects/projectPickers';
import { useEngineStore } from '../../store/engineStore';
import { useTransportKeyboard } from '../../hooks/useTransportKeyboard';
import { useRulerScrub } from '../../hooks/useRulerScrub';
import { ContextMenu, type ContextMenuState } from '../common/ContextMenu';
import { MediaClipContent } from './MediaClipContent';

interface EventTimelineWorkspaceProps {
  project: ZhowProject;
  onProjectChange: (project: ZhowProject) => void;
  onMessage: (message: string) => void;
  onOpenAudioSetup: () => void;
}

type DragMode = 'move' | 'trimStart' | 'trimEnd';

export function EventTimelineWorkspace({
  project,
  onProjectChange,
  onMessage,
  onOpenAudioSetup,
}: EventTimelineWorkspaceProps) {
  const liveEventId = useEngineStore((state) => state.snapshot?.liveEventId ?? null);
  const stagedEventId = useEngineStore((state) => state.snapshot?.stagedEventId ?? null);
  const outputsArmed = useEngineStore((state) => state.snapshot?.outputsArmed ?? false);
  const lastCommandSequence = useEngineStore((state) => state.snapshot?.lastCommandSequence ?? '0');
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
  const [followMode, setFollowMode] = useState<'off' | 'page' | 'continuous'>('page');
  const [videoTargetId, setVideoTargetId] = useState('display-1');
  const [cueInTick, setCueInTick] = useState<bigint | null>(null);
  const [cueOutTick, setCueOutTick] = useState<bigint | null>(null);
  const [shuttleState, setShuttleState] = useState<{
    direction: -1 | 1;
    speed: 1 | 2 | 4 | 8;
  } | null>(null);
  const [importing, setImporting] = useState(false);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const sequence = useRef(0n);
  const timelineScrollRef = useRef<HTMLDivElement>(null);
  const event =
    findEvent(project, eventId) ?? project.eventGroups.flatMap((group) => group.events)[0] ?? null;
  const selected = selection ? findClip(project, selection) : null;
  const duration = BigInt(event?.durationTick ?? '1');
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

  useEffect(() => {
    const reported = BigInt(lastCommandSequence);
    if (reported > sequence.current) sequence.current = reported;
  }, [lastCommandSequence]);

  const command = async (input: Omit<PlaybackCommand, 'commandId' | 'sequence'>) => {
    sequence.current += 1n;
    await sendPlaybackCommand({
      ...input,
      commandId: crypto.randomUUID(),
      sequence: sequence.current.toString(),
    });
  };

  const commitProject = (nextProject: ZhowProject) => {
    if (nextProject === project) return;
    setHistory((current) => ({
      past: [...current.past, project].slice(-50),
      future: [],
    }));
    onProjectChange(nextProject);
  };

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
      setShuttleState({ direction, speed });
      preview.shuttle(direction * speed);
      onMessage(`Muted preview ${direction < 0 ? 'reverse' : 'forward'} ${speed}x`);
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
      const frameDuration =
        (PROJECT_TICKS_PER_SECOND * BigInt(project.meta.frameRate.denominator)) /
        BigInt(project.meta.frameRate.numerator);
      preview.seek(clamp(playheadTick + BigInt(direction) * frameDuration, 0n, duration));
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

  if (!event) {
    return (
      <section className="timeline-empty">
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

  const commitDrag = (track: ProjectTrack, clip: MediaClip, mode: DragMode, deltaTick: bigint) => {
    const draggedSelection = { eventId: event.id, trackId: track.id, clipId: clip.id };
    const start = BigInt(clip.startTick);
    const clipDuration = BigInt(clip.durationTick);
    try {
      let patch: Partial<MediaClip>;
      if (mode === 'move') {
        const requested = clamp(start + deltaTick, 0n, duration - clipDuration);
        patch = { startTick: snapTimelineTick(event, track, requested).toString() };
      } else if (mode === 'trimEnd') {
        const requestedEnd = clamp(start + clipDuration + deltaTick, start + 1n, duration);
        const snappedEnd = snapTimelineTick(event, track, requestedEnd);
        patch = { durationTick: (snappedEnd > start ? snappedEnd - start : 1n).toString() };
      } else {
        const requestedStart = clamp(start + deltaTick, 0n, start + clipDuration - 1n);
        const snappedStart = snapTimelineTick(event, track, requestedStart);
        const appliedStart = clamp(snappedStart, 0n, start + clipDuration - 1n);
        const movedBy = appliedStart - start;
        patch = {
          startTick: appliedStart.toString(),
          durationTick: (clipDuration - movedBy).toString(),
          sourceInTick: (BigInt(clip.sourceInTick) + movedBy).toString(),
        };
      }
      commitProject(updateMediaClip(project, draggedSelection, patch));
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Clip edit failed');
    }
  };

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
          onSelect: () => preview.seek(tick),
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

  const renderTrack = (track: ProjectTrack) => (
    <TimelineTrack
      analysisAllowed={!outputsArmed}
      assets={project.assets}
      durationTick={duration}
      key={track.id}
      selectedClipIds={selectedClipIds}
      track={track}
      onSelect={(clipId, additive) => {
        setSelection({ eventId: event.id, trackId: track.id, clipId });
        setSelectedClipIds((current) => {
          const next = additive ? new Set(current) : new Set<string>();
          if (additive && next.has(clipId)) next.delete(clipId);
          else next.add(clipId);
          return next;
        });
      }}
      onDrag={(clip, mode, delta) => {
        setSelection({ eventId: event.id, trackId: track.id, clipId: clip.id });
        setSelectedClipIds(new Set([clip.id]));
        commitDrag(track, clip, mode, delta);
      }}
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
    <section className="timeline-workspace">
      <div className="timeline-toolbar">
        <button type="button" className="primary-button" onClick={() => void importMedia()}>
          {importing ? 'IMPORTING…' : '+ IMPORT MEDIA'}
        </button>
        <button
          type="button"
          onClick={() => {
            const groupId = project.eventGroups.find((group) =>
              group.events.some((candidate) => candidate.id === event.id),
            )?.id;
            const added = addPlaybackEvent(project, groupId);
            commitProject(added.project);
            setEventId(added.eventId);
            setSelection(null);
            setSelectedClipIds(new Set());
          }}
        >
          + EVENT
        </button>
        <button
          type="button"
          disabled={availableVideoTargets.length === 0}
          onClick={() =>
            commitProject(
              addContentTrack(project, event.id, 'video', undefined, selectedVideoTargetId),
            )
          }
        >
          + VIDEO ·{' '}
          {availableVideoTargets.find((target) => target.id === selectedVideoTargetId)?.label ??
            'NO OUTPUT'}
        </button>
        {availableVideoTargets.length > 0 && (
          <select
            aria-label="Video output target"
            value={selectedVideoTargetId}
            onChange={(input) => setVideoTargetId(input.target.value)}
          >
            {availableVideoTargets.map((target) => (
              <option key={target.id} value={target.id}>
                {target.label}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          onClick={() => commitProject(addContentTrack(project, event.id, 'audio'))}
        >
          + AUDIO TRACK
        </button>
        <button type="button" disabled={history.past.length === 0} onClick={undo}>
          UNDO
        </button>
        <button type="button" disabled={history.future.length === 0} onClick={redo}>
          REDO
        </button>
        <button
          type="button"
          onClick={() => commitProject(addMarker(project, event.id, playheadTick))}
        >
          + MARKER
        </button>
        <button
          type="button"
          onClick={() => {
            if (event.loop) {
              commitProject(clearLoopRange(project, event.id));
            } else {
              commitProject(
                setLoopRange(project, event.id, cueInTick ?? 0n, cueOutTick ?? duration),
              );
            }
          }}
        >
          {event.loop ? 'CLEAR LOOP' : 'SET LOOP'}
        </button>
        <span className="toolbar-divider" />
        <button
          type="button"
          className={preview.state === 'playing' ? 'preview-button active' : 'preview-button'}
          onClick={preview.toggle}
        >
          {preview.state === 'playing' ? 'Ⅱ PAUSE PREVIEW' : '▶ PREVIEW'}
        </button>
        <button type="button" onClick={preview.stop}>
          ■ STOP PREVIEW
        </button>
        <span className="toolbar-divider" />
        <button type="button" onClick={() => void command({ action: 'stage', eventId: event.id })}>
          STAGE
        </button>
        <button
          type="button"
          disabled={stagedEventId !== event.id && liveEventId !== event.id}
          onClick={() => void command({ action: 'go' })}
        >
          GO LIVE
        </button>
        <button type="button" onClick={() => void command({ action: 'stop' })}>
          ■ STOP LIVE
        </button>
        <button
          type="button"
          className={outputsArmed ? 'arm-button armed' : 'arm-button'}
          onClick={() => void command({ action: 'setArmed', armed: !outputsArmed })}
        >
          {outputsArmed ? '● ARMED' : '○ ARM'}
        </button>
        <button type="button" onClick={onOpenAudioSetup}>
          AUDIO SETUP
        </button>
        <span className="transport-cue-readout">
          IN {cueInTick === null ? '—' : formatTick(cueInTick.toString()).slice(3)} · OUT{' '}
          {cueOutTick === null ? '—' : formatTick(cueOutTick.toString()).slice(3)}
        </span>
        {shuttleState && (
          <span className="transport-shuttle-readout">
            {shuttleState.direction < 0 ? 'J' : 'L'} {shuttleState.speed}x
          </span>
        )}
        <span className="toolbar-spacer" />
        <label className="follow-control">
          FOLLOW
          <select
            aria-label="Timeline follow mode"
            value={followMode}
            onChange={(input) => setFollowMode(input.target.value as typeof followMode)}
          >
            <option value="off">Off</option>
            <option value="page">Page</option>
            <option value="continuous">Continuous</option>
          </select>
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
        <label className="zoom-control">
          ZOOM
          <input
            aria-label="Timeline zoom"
            type="range"
            min="1"
            max="12"
            step="0.25"
            value={zoom}
            onChange={(input) => zoomTimeline(Number(input.target.value))}
          />
        </label>
        <output className="timeline-preview-readout">
          <span>{isScrubbing ? 'SCRUB' : 'PREVIEW'}</span> {formatTick(playheadTick.toString())}
        </output>
      </div>

      <aside className="timeline-events">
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
      </aside>

      <section className="timeline-editor">
        <div className="timeline-event-heading">
          <strong>{event.name}</strong>
          <span>{event.tracks.length} tracks</span>
          <span>{formatTick(event.durationTick)}</span>
          <span>{event.markers?.length ?? 0} markers</span>
          <span>{event.loop ? 'LOOP ACTIVE' : 'NO LOOP'}</span>
          <span>
            {event.tracks[0]?.type === 'tempo'
              ? `${event.tracks[0].tempo?.clips.length ?? 0} tempo region(s)`
              : 'TIME GRID'}
          </span>
        </div>
        <div
          className="timeline-scroll"
          ref={timelineScrollRef}
          onWheel={(wheel) => {
            if (wheel.ctrlKey) {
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
              loop={event.loop}
              markers={event.markers}
              tick={playheadTick}
              onSeek={preview.seek}
              onScrubStateChange={(active) => {
                setIsScrubbing(active);
                if (active && preview.state === 'playing') preview.pause();
              }}
              onContext={openRulerContext}
            />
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
              {tempoTracks.map(renderTrack)}
              {audioTracks.length > 0 ? (
                audioTracks.map(renderTrack)
              ) : (
                <div className="timeline-section-empty">No audio tracks assigned</div>
              )}
              {auxiliaryTracks.map(renderTrack)}
            </div>
            <div className="timeline-playhead-axis" aria-hidden="true">
              <i
                className="timeline-edit-cursor"
                style={{ left: `${percent(playheadTick, duration)}%` }}
              >
                <span>PREVIEW</span>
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
        <VideoPreview
          event={event}
          project={project}
          tick={playheadTick}
          eventIsLive={liveEventId === event.id}
          playing={preview.state === 'playing'}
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
      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </section>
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
  loop,
  markers,
  tick,
  onSeek,
  onScrubStateChange,
  onContext,
}: {
  durationTick: bigint;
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
      <i
        className="timeline-ruler-playhead"
        style={{ left: `${percent(tick, durationTick)}%` }}
        aria-hidden="true"
      >
        <span>{scrub.scrubbing ? 'SCRUB' : 'PREVIEW'}</span>
      </i>
    </button>
  );
}

function TimelineTrack({
  track,
  assets,
  analysisAllowed,
  durationTick,
  selectedClipIds,
  onSelect,
  onDrag,
  onClipContext,
  onTrackContext,
  onTrackPatch,
}: {
  track: ProjectTrack;
  assets: ProjectAsset[];
  analysisAllowed: boolean;
  durationTick: bigint;
  selectedClipIds: Set<string>;
  onSelect: (clipId: string, additive: boolean) => void;
  onDrag: (clip: MediaClip, mode: DragMode, deltaTick: bigint) => void;
  onClipContext: (pointer: React.MouseEvent, clip: MediaClip) => void;
  onTrackContext: (pointer: React.MouseEvent) => void;
  onTrackPatch: (patch: Parameters<typeof updateProjectTrack>[3]) => void;
}) {
  return (
    <div className={`timeline-track track-${track.type}`}>
      <header onContextMenu={onTrackContext}>
        <span>{track.type.toUpperCase()}</span>
        <strong>{track.name}</strong>
        {track.type === 'video' && (
          <small className="video-output-binding">
            OUT · {track.video?.outputTargetId ?? 'UNASSIGNED'}
          </small>
        )}
        {track.type === 'audio' && track.audio && (
          <div className="audio-track-controls">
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
            <input
              aria-label={`${track.name} volume`}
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
            <span>{track.audio.gainDb.toFixed(1)} dB</span>
            <select
              aria-label={`${track.name} output bus`}
              value={track.audio.outputChannels[0] ?? 1}
              disabled
              title="Configure audio output buses in Audio Setup"
            >
              {track.audio.outputChannels.map((channel) => (
                <option key={channel} value={channel}>
                  Bus {channel}
                </option>
              ))}
            </select>
            <i className="track-db-meter" aria-label="Audio level meter" />
          </div>
        )}
        {track.type !== 'tempo' && (
          <>
            <b>{track.muted ? 'M' : 'ON'}</b>
            <b>{track.locked ? 'L' : ''}</b>
          </>
        )}
      </header>
      <div className="timeline-lane">
        {track.type === 'tempo'
          ? track.tempo?.clips.map((clip) => (
              <div
                className="tempo-region"
                key={clip.id}
                style={{
                  left: `${percent(BigInt(clip.startTick), durationTick)}%`,
                  width: `${percent(BigInt(clip.durationTick), durationTick)}%`,
                }}
              >
                <strong>{Math.round(60_000_000 / clip.microsecondsPerQuarter)} BPM</strong>
                <span>
                  {clip.timeSignatureNumerator}/{clip.timeSignatureDenominator}
                </span>
              </div>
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
                  onDrag={(mode, delta) => onDrag(clip, mode, delta)}
                  onContext={(pointer) => onClipContext(pointer, clip)}
                />
              );
            })}
      </div>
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
  onDrag,
  onContext,
}: {
  clip: MediaClip;
  asset: ProjectAsset | undefined;
  analysisAllowed: boolean;
  durationTick: bigint;
  selected: boolean;
  onSelect: (additive: boolean) => void;
  onDrag: (mode: DragMode, deltaTick: bigint) => void;
  onContext: (pointer: React.MouseEvent) => void;
}) {
  const feedbackRef = useRef<HTMLOutputElement>(null);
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
    let moved = false;
    let latestDelta = 0n;
    clipElement.setPointerCapture(pointerId);

    const resetVisual = () => {
      clipElement.classList.remove('dragging', `drag-${mode}`);
      clipElement.style.removeProperty('transform');
      clipElement.style.removeProperty('width');
      if (feedbackRef.current) feedbackRef.current.textContent = '';
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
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
      if (feedbackRef.current) {
        const sign = latestDelta >= 0n ? '+' : '−';
        const absolute = latestDelta >= 0n ? latestDelta : -latestDelta;
        feedbackRef.current.textContent = `${modeLabel(mode)} ${sign}${formatTick(absolute.toString())}`;
      }
    };
    const onUp = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return;
      cleanup();
      if (moved) onDrag(mode, latestDelta);
    };
    const onKeyDown = (key: KeyboardEvent) => {
      if (key.key !== 'Escape') return;
      key.preventDefault();
      cleanup();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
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
        key={`${asset?.id ?? 'missing'}:${analysisAllowed}`}
        asset={asset}
        clip={clip}
        analysisAllowed={analysisAllowed}
      />
      <output className="clip-drag-feedback" ref={feedbackRef} />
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

function VideoPreview({
  project,
  event,
  tick,
  eventIsLive,
  playing,
}: {
  project: ZhowProject;
  event: PlaybackEvent;
  tick: bigint;
  eventIsLive: boolean;
  playing: boolean;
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

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !active) return;
    const localTick = tick - BigInt(active.clip.startTick) + BigInt(active.clip.sourceInTick);
    const seconds = Number(localTick) / Number(PROJECT_TICKS_PER_SECOND);
    if (Math.abs(video.currentTime - seconds) > 0.12) video.currentTime = Math.max(0, seconds);
    video.playbackRate = active.clip.playbackRate;
    if (playing) {
      void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  }, [active, playing, tick]);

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
      <span className="preview-badge">MUTED PREVIEW</span>
      {eventIsLive && <span className="preview-live-badge">LIVE EVENT · PREVIEW IS ISOLATED</span>}
    </div>
  );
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
