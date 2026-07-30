import { convertFileSrc } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';

import { formatTick, PROJECT_TICKS_PER_SECOND, type PlaybackCommand } from '../../protocol/engine';
import {
  addContentTrack,
  addPlaybackEvent,
  importAndPlaceMedia,
  removeMediaClip,
  snapTimelineTick,
  updateMediaClip,
  updatePlaybackEvent,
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
import { useSmoothPlayhead } from '../../engine/transportClock';
import { inspectMediaAsset } from '../../projects/mediaImport';
import { pickMediaPaths } from '../../projects/projectPickers';
import { useEngineStore } from '../../store/engineStore';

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
  const transportState = useEngineStore((state) => state.snapshot?.transportState ?? 'stopped');
  const outputsArmed = useEngineStore((state) => state.snapshot?.outputsArmed ?? false);
  const lastCommandSequence = useEngineStore((state) => state.snapshot?.lastCommandSequence ?? '0');
  const [eventId, setEventId] = useState(
    project.eventGroups.flatMap((group) => group.events)[0]?.id ?? '',
  );
  const [selection, setSelection] = useState<TimelineSelection | null>(null);
  const [playheadTick, setPlayheadTick] = useState(0n);
  const [zoom, setZoom] = useState(1);
  const [importing, setImporting] = useState(false);
  const sequence = useRef(0n);
  const event =
    findEvent(project, eventId) ?? project.eventGroups.flatMap((group) => group.events)[0] ?? null;
  const selected = selection ? findClip(project, selection) : null;
  const duration = BigInt(event?.durationTick ?? '1');
  const {
    playheadRef: smoothPlayheadRef,
    readoutRef: smoothReadoutRef,
    currentTick: smoothCurrentTick,
  } = useSmoothPlayhead({
    eventId: event?.id ?? '',
    durationTick: duration,
    editTick: playheadTick,
  });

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

  const importMedia = async () => {
    if (!event) return;
    setImporting(true);
    try {
      const paths = await pickMediaPaths();
      let nextProject = project;
      let nextSelection: TimelineSelection | null = null;
      let cursor = smoothCurrentTick.current ?? playheadTick;
      for (const path of paths) {
        const info = await inspectMediaAsset(path);
        const placed = importAndPlaceMedia(nextProject, event.id, info, cursor);
        nextProject = placed.project;
        nextSelection = placed.selection;
        cursor += BigInt(info.durationTick ?? (PROJECT_TICKS_PER_SECOND * 10n).toString());
      }
      if (paths.length > 0) {
        onProjectChange(nextProject);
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
            onProjectChange(added.project);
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
      onProjectChange(updateMediaClip(project, draggedSelection, patch));
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Clip edit failed');
    }
  };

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
            onProjectChange(added.project);
            setEventId(added.eventId);
            setSelection(null);
          }}
        >
          + EVENT
        </button>
        <button
          type="button"
          onClick={() => onProjectChange(addContentTrack(project, event.id, 'video'))}
        >
          + VIDEO TRACK
        </button>
        <button
          type="button"
          onClick={() => onProjectChange(addContentTrack(project, event.id, 'audio'))}
        >
          + AUDIO TRACK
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
          ▶ PLAY
        </button>
        <button type="button" onClick={() => void command({ action: 'stop' })}>
          ■ STOP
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
        <span className="toolbar-spacer" />
        <label className="zoom-control">
          ZOOM
          <input
            aria-label="Timeline zoom"
            type="range"
            min="1"
            max="6"
            step="0.25"
            value={zoom}
            onChange={(input) => setZoom(Number(input.target.value))}
          />
        </label>
        <output ref={smoothReadoutRef}>{formatTick(playheadTick.toString())}</output>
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
                  setPlayheadTick(0n);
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
          <span>
            {event.tracks[0]?.type === 'tempo'
              ? `${event.tracks[0].tempo?.clips.length ?? 0} tempo region(s)`
              : 'TIME GRID'}
          </span>
        </div>
        <div className="timeline-scroll">
          <div className="timeline-surface" style={{ width: `${zoom * 100}%` }}>
            <TimelineRuler durationTick={duration} onSeek={setPlayheadTick} />
            {event.tracks.map((track) => (
              <TimelineTrack
                assets={project.assets}
                durationTick={duration}
                key={track.id}
                selectedClipId={selection?.clipId ?? null}
                track={track}
                onSelect={(clipId) =>
                  setSelection({ eventId: event.id, trackId: track.id, clipId })
                }
                onDrag={(clip, mode, delta) => {
                  setSelection({ eventId: event.id, trackId: track.id, clipId: clip.id });
                  commitDrag(track, clip, mode, delta);
                }}
              />
            ))}
            <div className="timeline-playhead-axis" aria-hidden="true">
              <i className="timeline-playhead" ref={smoothPlayheadRef}>
                <span />
              </i>
            </div>
          </div>
        </div>
      </section>

      <aside className="timeline-inspector">
        <VideoPreview
          event={event}
          project={project}
          editTick={playheadTick}
          eventIsLive={liveEventId === event.id}
          playing={liveEventId === event.id && transportState === 'playing'}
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
                onProjectChange(updateMediaClip(project, selection, patch));
              } catch (error) {
                onMessage(error instanceof Error ? error.message : 'Clip edit failed');
              }
            }}
            onDelete={() => {
              if (!selection) return;
              onProjectChange(removeMediaClip(project, selection));
              setSelection(null);
            }}
          />
        ) : (
          <EventSettings
            event={event}
            onPatch={(patch) => {
              try {
                onProjectChange(updatePlaybackEvent(project, event.id, patch));
              } catch (error) {
                onMessage(error instanceof Error ? error.message : 'Event edit failed');
              }
            }}
          />
        )}
      </aside>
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
  onSeek,
}: {
  durationTick: bigint;
  onSeek: (tick: bigint) => void;
}) {
  return (
    <button
      type="button"
      className="timeline-ruler"
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        const ratio = clampNumber((event.clientX - rect.left) / rect.width, 0, 1);
        onSeek(BigInt(Math.round(Number(durationTick) * ratio)));
      }}
    >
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
  durationTick,
  selectedClipId,
  onSelect,
  onDrag,
}: {
  track: ProjectTrack;
  assets: ProjectAsset[];
  durationTick: bigint;
  selectedClipId: string | null;
  onSelect: (clipId: string) => void;
  onDrag: (clip: MediaClip, mode: DragMode, deltaTick: bigint) => void;
}) {
  return (
    <div className={`timeline-track track-${track.type}`}>
      <header>
        <span>{track.type.toUpperCase()}</span>
        <strong>{track.name}</strong>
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
                  asset={asset}
                  clip={clip}
                  durationTick={durationTick}
                  key={clip.id}
                  selected={clip.id === selectedClipId}
                  onSelect={() => onSelect(clip.id)}
                  onDrag={(mode, delta) => onDrag(clip, mode, delta)}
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
  durationTick,
  selected,
  onSelect,
  onDrag,
}: {
  clip: MediaClip;
  asset: ProjectAsset | undefined;
  durationTick: bigint;
  selected: boolean;
  onSelect: () => void;
  onDrag: (mode: DragMode, deltaTick: bigint) => void;
}) {
  const begin = (event: React.PointerEvent, mode: DragMode) => {
    event.preventDefault();
    event.stopPropagation();
    onSelect();
    const lane = event.currentTarget.closest('.timeline-lane');
    if (!(lane instanceof HTMLElement)) return;
    const startX = event.clientX;
    const width = lane.getBoundingClientRect().width;
    const onUp = (pointer: PointerEvent) => {
      const delta = BigInt(Math.round(((pointer.clientX - startX) / width) * Number(durationTick)));
      onDrag(mode, delta);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointerup', onUp, { once: true });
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
    >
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
  editTick,
  eventIsLive,
  playing,
}: {
  project: ZhowProject;
  event: PlaybackEvent;
  editTick: bigint;
  eventIsLive: boolean;
  playing: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const liveTick = useEngineStore((state) => state.snapshot?.eventElapsedTick ?? '0');
  const tick = eventIsLive ? BigInt(liveTick) : editTick;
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
