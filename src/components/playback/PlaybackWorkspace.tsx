import { convertFileSrc } from '@tauri-apps/api/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  createPhaseTwoDemoShow,
  missingAssets,
  type PlaybackEvent,
  type ProjectTrack,
  type ZhowProject,
  validateProject,
} from '../../domain/project';
import { updateProjectTrack } from '../../domain/timeline';
import { inspectMediaAsset } from '../../projects/mediaImport';
import { sendPlaybackCommand } from '../../engine/engineClient';
import { useRulerScrub } from '../../hooks/useRulerScrub';
import {
  formatTick,
  PROJECT_TICKS_PER_SECOND,
  type AudioStatus,
  type PlaybackCommand,
  type PlaybackMode,
  type VideoStatus,
} from '../../protocol/engine';
import { useEngineStore } from '../../store/engineStore';
import { ContextMenu, type ContextMenuState } from '../common/ContextMenu';

interface PlaybackWorkspaceProps {
  project: ZhowProject;
  onProjectChange: (project: ZhowProject) => void;
  onMessage: (message: string) => void;
  onOpenAudioSetup: () => void;
}

interface Diagnostic {
  severity: 'info' | 'warning' | 'blocking';
  label: string;
  detail: string;
}

export function PlaybackWorkspace({
  project,
  onProjectChange,
  onMessage,
  onOpenAudioSetup,
}: PlaybackWorkspaceProps) {
  const connection = useEngineStore((state) => state.connection);
  const snapshot = useEngineStore((state) => state.snapshot);
  const lastCommandResult = useEngineStore((state) => state.lastCommandResult);
  const sequence = useRef(0n);
  const firstEvent = project.eventGroups.flatMap((group) => group.events)[0] ?? null;
  const [activeGroupId, setActiveGroupId] = useState(project.eventGroups[0]?.id ?? null);
  const [inspectedEventId, setInspectedEventId] = useState<string | null>(firstEvent?.id ?? null);
  const [inspectionTick, setInspectionTick] = useState(0n);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  useEffect(() => {
    const reported = BigInt(snapshot?.lastCommandSequence ?? '0');
    if (reported > sequence.current) sequence.current = reported;
  }, [snapshot?.lastCommandSequence]);

  useEffect(() => {
    if (!lastCommandResult) return;
    onMessage(
      lastCommandResult.accepted
        ? lastCommandResult.message
        : `Playback blocked · ${lastCommandResult.message}`,
    );
  }, [lastCommandResult, onMessage]);

  const diagnostics = useMemo(
    () =>
      buildDiagnostics(
        project,
        connection,
        snapshot?.devices ?? [],
        snapshot?.audio ?? null,
        snapshot?.video ?? null,
      ),
    [connection, project, snapshot?.audio, snapshot?.devices, snapshot?.video],
  );
  const hasBlocking = diagnostics.some((item) => item.severity === 'blocking');
  const activeGroup =
    project.eventGroups.find((group) => group.id === activeGroupId) ?? project.eventGroups[0];
  const live = findEvent(project, snapshot?.liveEventId ?? null);
  const staged = findEvent(project, snapshot?.stagedEventId ?? null);
  const inspected = findEvent(project, inspectedEventId) ?? staged ?? live ?? firstEvent;

  const command = useCallback(
    async (input: Omit<PlaybackCommand, 'commandId' | 'sequence'>) => {
      sequence.current += 1n;
      const fullCommand: PlaybackCommand = {
        ...input,
        commandId: crypto.randomUUID(),
        sequence: sequence.current.toString(),
      };
      try {
        await sendPlaybackCommand(fullCommand);
      } catch (error) {
        onMessage(error instanceof Error ? error.message : 'Playback command failed');
      }
    },
    [onMessage],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const isEditing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable);
      if (isEditing || event.repeat) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        void command({ action: 'go' });
      } else if (event.code === 'Space' && snapshot?.playbackMode === 'rehearsal') {
        event.preventDefault();
        if (snapshot.transportState === 'playing') void command({ action: 'pause' });
        if (snapshot.transportState === 'paused') void command({ action: 'resume' });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [command, snapshot?.playbackMode, snapshot?.transportState]);

  const setMode = (mode: PlaybackMode) => {
    if (mode === 'live' && hasBlocking) {
      onMessage('Resolve blocking diagnostics before entering Live mode');
      return;
    }
    void command({ action: 'setMode', mode });
  };

  const createDemoShow = async () => {
    let demo = createPhaseTwoDemoShow(project);
    let attachedSamples = 0;
    if (window.__TAURI_INTERNALS__) {
      const candidates = [
        { path: '.test-media/audio/The Line - Piano (main).wav', kind: 'audio' as const, index: 0 },
        { path: '.test-media/audio/The Line - Piano (soft).wav', kind: 'audio' as const, index: 1 },
        { path: '.test-media/video/wisuduh2026.mp4', kind: 'video' as const, index: 0 },
      ];
      const inspected = await Promise.allSettled(
        candidates.map(async (candidate) => ({
          candidate,
          info: await inspectMediaAsset(candidate.path),
        })),
      );
      for (const result of inspected) {
        if (result.status !== 'fulfilled') continue;
        const matching = demo.assets.filter((asset) => asset.kind === result.value.candidate.kind);
        const target = matching[result.value.candidate.index];
        if (!target) continue;
        const info = result.value.info;
        demo = {
          ...demo,
          assets: demo.assets.map((asset) =>
            asset.id === target.id
              ? {
                  ...asset,
                  displayName: info.displayName,
                  absolutePathHint: info.canonicalPath,
                  byteLength: info.byteLength,
                  ...(info.durationTick ? { durationTick: info.durationTick } : {}),
                }
              : asset,
          ),
        };
        attachedSamples += 1;
      }
    }
    onProjectChange(demo);
    onMessage(
      attachedSamples > 0
        ? `Demo show created with ${attachedSamples} local test-media sample(s)`
        : 'Demo show created; import or relink media to test decoded waveforms and filmstrips',
    );
  };

  if (project.eventGroups.every((group) => group.events.length === 0)) {
    return (
      <section className="playback-empty">
        <div>
          <span>PLAYBACK WORKSPACE</span>
          <strong>No events in this project</strong>
          <p>
            Create a deterministic demo show with audio routing, staging, transport, and every
            next-action. Audio hardware opens only after ARM OUTPUTS.
          </p>
          <button type="button" className="primary-button" onClick={() => void createDemoShow()}>
            Create Demo Show
          </button>
        </div>
      </section>
    );
  }

  const transportEvent = live ?? staged ?? inspected;
  const transportTick = live ? BigInt(snapshot?.eventElapsedTick ?? '0') : inspectionTick;

  return (
    <section className="playback-workspace playback-layout-v2">
      <div className="group-tabs" role="tablist" aria-label="Event groups">
        {project.eventGroups.map((group) => (
          <button
            type="button"
            role="tab"
            aria-selected={group.id === activeGroup?.id}
            key={group.id}
            style={{ '--group-color': group.color } as React.CSSProperties}
            onClick={() => setActiveGroupId(group.id)}
          >
            {group.name}
            <span>{group.events.length}</span>
          </button>
        ))}
        <span className="toolbar-spacer" />
        <span>
          {project.eventGroups.reduce((total, group) => total + group.events.length, 0)} events
        </span>
      </div>

      <div className="event-chain" aria-label={`${activeGroup?.name ?? 'Show'} events`}>
        {activeGroup?.events.map((event, index) => (
          <EventCard
            event={event}
            index={index}
            key={event.id}
            isLive={event.id === snapshot?.liveEventId}
            isStaged={event.id === snapshot?.stagedEventId}
            isInspected={event.id === inspected?.id}
            elapsedTick={snapshot?.eventElapsedTick ?? '0'}
            actionLabel={
              snapshot?.playbackMode === 'live'
                ? snapshot.stagedEventId === event.id
                  ? 'GO'
                  : 'STAGE'
                : event.id === snapshot?.liveEventId
                  ? 'RESTART'
                  : 'PLAY'
            }
            onPlay={() => {
              if (snapshot?.playbackMode !== 'live') {
                void command({ action: 'playEvent', eventId: event.id });
              } else if (snapshot?.stagedEventId === event.id) {
                void command({ action: 'go' });
              } else {
                void command({ action: 'stage', eventId: event.id });
              }
            }}
            onInspect={() => {
              setInspectedEventId(event.id);
              setInspectionTick(0n);
            }}
            onContext={(pointer) => {
              pointer.preventDefault();
              pointer.stopPropagation();
              setContextMenu({
                x: pointer.clientX,
                y: pointer.clientY,
                label: event.name,
                items: [
                  {
                    id: 'inspect',
                    label: 'Inspect event',
                    onSelect: () => {
                      setInspectedEventId(event.id);
                      setInspectionTick(0n);
                    },
                  },
                  {
                    id: 'stage',
                    label:
                      snapshot?.stagedEventId === event.id ? 'Already staged' : 'Stage for next GO',
                    disabled:
                      snapshot?.playbackMode === 'live' || snapshot?.stagedEventId === event.id,
                    detail:
                      snapshot?.playbackMode === 'live'
                        ? 'Unavailable from context menus in Live Mode'
                        : undefined,
                    onSelect: () => void command({ action: 'stage', eventId: event.id }),
                  },
                ],
              });
            }}
          />
        ))}
      </div>

      <section className="playback-transport-band" aria-label="Playback control and telemetry">
        <div className="playback-controls">
          <div className="transport-buttons" aria-label="Playback transport">
            <button
              type="button"
              title="Stage previous event"
              onClick={() => void command({ action: 'previous' })}
            >
              ◀ PREV
            </button>
            <button
              type="button"
              className="go-button"
              aria-label="GO"
              disabled={!snapshot?.stagedEventId && snapshot?.transportState !== 'paused'}
              onClick={() => void command({ action: 'go' })}
            >
              GO <kbd>Enter</kbd>
            </button>
            <button
              type="button"
              disabled={!snapshot || !['playing', 'paused'].includes(snapshot.transportState)}
              onClick={() =>
                void command({
                  action: snapshot?.transportState === 'paused' ? 'resume' : 'pause',
                })
              }
            >
              {snapshot?.transportState === 'paused' ? '▶ RESUME' : 'Ⅱ PAUSE'}
            </button>
            <button type="button" onClick={() => void command({ action: 'stop' })}>
              ■ STOP
            </button>
          </div>

          <div className="transport-readout">
            <strong>{formatTick(snapshot?.eventElapsedTick ?? '0')}</strong>
            <span>/ {formatTick(snapshot?.eventDurationTick ?? '0')}</span>
            <span className={`transport-badge state-${snapshot?.transportState ?? 'stopped'}`}>
              {snapshot?.transportState ?? 'stopped'}
            </span>
            <span className="transport-event-name">
              {live
                ? `LIVE · ${live.name}`
                : staged
                  ? `STAGED · ${staged.name}`
                  : 'NO EVENT STAGED'}
            </span>
          </div>

          <div className="mode-controls">
            <label>
              SAFETY MODE
              <select
                value={snapshot?.playbackMode ?? 'edit'}
                onChange={(event) => setMode(event.target.value as PlaybackMode)}
              >
                <option value="edit">Edit</option>
                <option value="rehearsal">Rehearsal</option>
                <option value="live" disabled={hasBlocking}>
                  Live
                </option>
              </select>
            </label>
            <button
              type="button"
              className={snapshot?.outputsArmed ? 'arm-button armed' : 'arm-button'}
              disabled={hasBlocking || connection !== 'connected'}
              onClick={() => void command({ action: 'setArmed', armed: !snapshot?.outputsArmed })}
            >
              {snapshot?.outputsArmed ? '● ARMED' : '○ ARM OUTPUTS'}
            </button>
            <button type="button" onClick={onOpenAudioSetup}>
              AUDIO SETUP
            </button>
          </div>
        </div>

        <ActiveEventRuler
          event={transportEvent}
          tick={transportTick}
          live={Boolean(live)}
          inspectionTick={inspectionTick}
          onInspectTick={(tick) => {
            if (live) setInspectedEventId(live.id);
            setInspectionTick(tick);
          }}
        />
      </section>

      <section className="playback-lower-area">
        <section className="playback-event-detail">
          <EventInspector
            title={inspected?.id === live?.id ? 'LIVE EVENT' : 'INSPECTED EVENT'}
            event={inspected}
            liveEvent={live}
          />
          <EventMixer
            event={inspected}
            liveEvent={live}
            project={project}
            audio={snapshot?.audio ?? null}
            onProjectChange={onProjectChange}
            onMessage={onMessage}
            onFollowLive={() => {
              if (live) setInspectedEventId(live.id);
            }}
          />
        </section>

        <aside className="playback-viewer-column">
          <PlaybackViewer
            identity="PROGRAM / LIVE"
            event={live}
            project={project}
            tick={BigInt(snapshot?.eventElapsedTick ?? '0')}
            playing={snapshot?.transportState === 'playing'}
            telemetry={snapshot?.video ?? null}
          />
          <PlaybackViewer
            identity="PREVIEW / INSPECT"
            event={inspected}
            project={project}
            tick={inspectionTick}
            playing={false}
            telemetry={null}
          />
        </aside>
      </section>
      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </section>
  );
}

function EventCard({
  event,
  index,
  isLive,
  isStaged,
  isInspected,
  elapsedTick,
  actionLabel,
  onPlay,
  onInspect,
  onContext,
}: {
  event: PlaybackEvent;
  index: number;
  isLive: boolean;
  isStaged: boolean;
  isInspected: boolean;
  elapsedTick: string;
  actionLabel: 'PLAY' | 'RESTART' | 'STAGE' | 'GO';
  onPlay: () => void;
  onInspect: () => void;
  onContext: (pointer: React.MouseEvent) => void;
}) {
  const progress = isLive
    ? Math.min(100, Number((BigInt(elapsedTick) * 1000n) / BigInt(event.durationTick)) / 10)
    : 0;
  return (
    <article
      className={`event-card${isLive ? ' live' : ''}${isStaged ? ' staged' : ''}${isInspected ? ' inspected' : ''}`}
      onContextMenu={onContext}
    >
      <button
        type="button"
        className="event-card-play"
        aria-label={`${actionLabel} ${event.name}`}
        onClick={onPlay}
      >
        <span className="event-number">EVENT {String(index + 1).padStart(2, '0')}</span>
        <span className="event-card-action">{actionLabel}</span>
        <strong>{event.name}</strong>
        <span className="event-duration">{formatTick(event.durationTick)}</span>
        <div className="event-track-chips">
          {event.tracks
            .filter((track) => track.type === 'tempo' || track.enabled)
            .map((track) => (
              <i key={track.id}>{track.type}</i>
            ))}
        </div>
        <span className="event-next">{formatNextAction(event.nextAction)}</span>
        <span className="event-progress" style={{ width: `${progress}%` }} />
        {(isLive || isStaged) && (
          <span
            className="event-state-indicator"
            aria-label={isLive ? 'Live event' : 'Staged event'}
            role="img"
          />
        )}
      </button>
      <button
        type="button"
        className="event-card-inspect"
        aria-pressed={isInspected}
        onClick={onInspect}
      >
        {isInspected ? 'INSPECTING' : 'INSPECT'}
      </button>
    </article>
  );
}

function ActiveEventRuler({
  event,
  tick,
  live,
  inspectionTick,
  onInspectTick,
}: {
  event: PlaybackEvent | null;
  tick: bigint;
  live: boolean;
  inspectionTick: bigint;
  onInspectTick: (tick: bigint) => void;
}) {
  const duration = BigInt(event?.durationTick ?? '1');
  const position = Math.min(100, Math.max(0, percent(tick, duration)));
  const inspectPosition = Math.min(100, Math.max(0, percent(inspectionTick, duration)));
  const scrub = useRulerScrub({
    durationTick: duration,
    enabled: Boolean(event),
    onScrub: onInspectTick,
  });
  return (
    <div className="active-event-ruler-wrap">
      <div className="active-ruler-label">
        <strong>{event?.name ?? 'No active event'}</strong>
        <span>{scrub.scrubbing ? 'SCRUBBING INSPECT' : live ? 'LIVE + INSPECT' : 'PREVIEW'}</span>
        <span>{event?.markers?.length ?? 0} MARKERS</span>
        <span>{event?.loop ? 'LOOP ACTIVE' : 'NO LOOP'}</span>
      </div>
      <button
        type="button"
        className={`active-event-ruler${scrub.scrubbing ? ' scrubbing' : ''}`}
        aria-label={live ? 'Live event inspection ruler' : 'Preview event ruler'}
        aria-valuemin={0}
        aria-valuemax={Number(duration)}
        aria-valuenow={Number(live ? inspectionTick : tick)}
        disabled={!event}
        {...scrub.scrubProps}
      >
        {event?.loop && (
          <i
            className="active-loop"
            style={{
              left: `${percent(BigInt(event.loop.startTick), duration)}%`,
              width: `${percent(BigInt(event.loop.endTick) - BigInt(event.loop.startTick), duration)}%`,
            }}
          />
        )}
        {event?.markers?.map((marker) => (
          <i
            className="active-marker"
            key={marker.id}
            style={
              {
                left: `${percent(BigInt(marker.tick), duration)}%`,
                '--marker-color': marker.color,
              } as React.CSSProperties
            }
            title={`${marker.name} · ${formatTick(marker.tick)}`}
          >
            <span>{marker.name}</span>
          </i>
        ))}
        {Array.from({ length: 9 }, (_, index) => (
          <span key={index} style={{ left: `${index * 12.5}%` }}>
            {formatTick(((duration * BigInt(index)) / 8n).toString()).slice(3, 8)}
          </span>
        ))}
        {live && <i className="inspection-cursor" style={{ left: `${inspectPosition}%` }} />}
        <i
          className={live ? 'live-ruler-playhead' : 'preview-ruler-playhead'}
          style={{ left: `${position}%` }}
          aria-hidden="true"
        />
      </button>
    </div>
  );
}

function EventInspector({
  title,
  event,
  liveEvent,
}: {
  title: string;
  event: PlaybackEvent | null;
  liveEvent: PlaybackEvent | null;
}) {
  return (
    <div className="event-inspector playback-event-inspector">
      <span>{title}</span>
      <strong>{event?.name ?? '—'}</strong>
      {event && liveEvent && event.id !== liveEvent.id && (
        <b className="inspect-live-reference">LIVE: {liveEvent.name}</b>
      )}
      <dl>
        <dt>Duration</dt>
        <dd>{event ? formatTick(event.durationTick) : '—'}</dd>
        <dt>Next</dt>
        <dd>{event ? formatNextAction(event.nextAction) : '—'}</dd>
      </dl>
    </div>
  );
}

function EventMixer({
  event,
  liveEvent,
  project,
  audio,
  onProjectChange,
  onMessage,
  onFollowLive,
}: {
  event: PlaybackEvent | null;
  liveEvent: PlaybackEvent | null;
  project: ZhowProject;
  audio: AudioStatus | null;
  onProjectChange: (project: ZhowProject) => void;
  onMessage: (message: string) => void;
  onFollowLive: () => void;
}) {
  const tracks = event?.tracks.filter((track) => track.type === 'audio') ?? [];
  const trackPeaks = new Map(audio?.trackPeaks.map((value) => [value.trackId, value.peak]) ?? []);
  const patchTrack = (track: ProjectTrack, patch: Parameters<typeof updateProjectTrack>[3]) => {
    if (!event) return;
    try {
      onProjectChange(updateProjectTrack(project, event.id, track.id, patch));
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Track update failed');
    }
  };
  return (
    <section className="event-mixer" aria-label={`${event?.name ?? 'Empty'} event mixer`}>
      <header>
        <div>
          <span>EVENT MIXER</span>
          <strong>{event?.name ?? 'No event inspected'}</strong>
        </div>
        {event && liveEvent && event.id !== liveEvent.id && (
          <button type="button" onClick={onFollowLive}>
            FOLLOW LIVE · {liveEvent.name}
          </button>
        )}
        <span>{tracks.length} EVENT CHANNELS</span>
      </header>
      <div className="mixer-body">
        <div className="event-channel-scroll">
          {tracks.map((track) => (
            <EventChannelStrip
              key={track.id}
              track={track}
              peak={trackPeaks.get(track.id) ?? 0}
              outputChannelCount={Math.max(
                2,
                audio?.channels ?? 0,
                ...(track.audio?.outputChannels ?? [0]),
              )}
              onPatch={(patch) => patchTrack(track, patch)}
            />
          ))}
          {tracks.length === 0 && (
            <div className="mixer-empty">This event has no audio channels</div>
          )}
        </div>
        <MasterChannel project={project} audio={audio} onProjectChange={onProjectChange} />
      </div>
    </section>
  );
}

function EventChannelStrip({
  track,
  peak,
  outputChannelCount,
  onPatch,
}: {
  track: ProjectTrack;
  peak: number;
  outputChannelCount: number;
  onPatch: (patch: Parameters<typeof updateProjectTrack>[3]) => void;
}) {
  const audio = track.audio;
  if (!audio) return null;
  const routes = buildMixerOutputRoutes(outputChannelCount, audio.outputChannels);
  return (
    <section className={`event-channel${track.muted ? ' muted' : ''}`}>
      <header className="mixer-strip-header">
        <strong title={track.name}>{track.name}</strong>
        <select
          value={audio.outputChannels.join(',')}
          aria-label={`${track.name} mixer output`}
          disabled={track.locked}
          onChange={(change) =>
            onPatch({
              audio: {
                ...audio,
                outputChannels: change.currentTarget.value
                  .split(',')
                  .map((channel) => Number(channel)),
              },
            })
          }
        >
          {routes.map((route) => (
            <option value={route.value} key={route.value}>
              {route.label}
            </option>
          ))}
        </select>
      </header>
      <div className="channel-fader-stage">
        <div className="mixer-channel-meter" aria-label={`${track.name} peak meter`}>
          <i style={{ height: `${Math.min(100, Math.max(0, peak * 100))}%` }} />
        </div>
        <label className="vertical-fader">
          <span>GAIN</span>
          <input
            type="range"
            min="-96"
            max="12"
            step="0.5"
            value={audio.gainDb}
            disabled={track.locked}
            aria-label={`${track.name} channel gain`}
            aria-orientation="vertical"
            onChange={(input) =>
              onPatch({ audio: { ...audio, gainDb: Number(input.target.value) } })
            }
          />
        </label>
      </div>
      <output>{audio.gainDb.toFixed(1)} dB</output>
      <label className="channel-pan">
        <span title={formatPan(audio.pan)}>{formatPan(audio.pan)}</span>
        <input
          type="range"
          min="-1"
          max="1"
          step="0.05"
          value={audio.pan}
          disabled={track.locked}
          onChange={(input) => onPatch({ audio: { ...audio, pan: Number(input.target.value) } })}
        />
      </label>
      <div className="channel-buttons">
        <button
          type="button"
          aria-pressed={Boolean(track.muted)}
          disabled={track.locked}
          onClick={() => onPatch({ muted: !track.muted })}
        >
          M
        </button>
        <button type="button" disabled title="Solo engine routing is not available yet">
          S
        </button>
        <button
          type="button"
          aria-pressed={Boolean(track.locked)}
          onClick={() => onPatch({ locked: !track.locked })}
        >
          L
        </button>
      </div>
    </section>
  );
}

function buildMixerOutputRoutes(channelCount: number, current: number[]) {
  const routes = new Map<string, { value: string; label: string }>();
  const currentValue = current.join(',');
  routes.set(currentValue, {
    value: currentValue,
    label: current.length === 1 ? `OUT ${current[0]}` : `OUT ${current.join('/')}`,
  });
  for (let channel = 1; channel <= channelCount; channel += 1) {
    routes.set(String(channel), { value: String(channel), label: `M ${channel}` });
  }
  for (let channel = 1; channel < channelCount; channel += 2) {
    const value = `${channel},${channel + 1}`;
    routes.set(value, { value, label: `ST ${channel}/${channel + 1}` });
  }
  return Array.from(routes.values());
}

function formatPan(pan: number) {
  if (Math.abs(pan) < 0.01) return 'C';
  return `${pan < 0 ? 'L' : 'R'}${Math.round(Math.abs(pan) * 100)}`;
}

function MasterChannel({
  project,
  audio,
  onProjectChange,
}: {
  project: ZhowProject;
  audio: AudioStatus | null;
  onProjectChange: (project: ZhowProject) => void;
}) {
  const left = audio?.peaks[0] ?? 0;
  const right = audio?.peaks[1] ?? left;
  return (
    <section className="master-channel" aria-label="Persistent global master channel">
      <header className="mixer-strip-header">
        <strong>MASTER</strong>
        <span>GLOBAL · {audio?.deviceName ?? 'NO DEVICE'}</span>
      </header>
      <div className="channel-fader-stage master-fader-stage">
        <div className="master-meters" aria-label="Master stereo peak meter">
          {[left, right].map((peak, index) => (
            <i key={index}>
              <b style={{ height: `${Math.min(100, Math.max(0, peak * 100))}%` }} />
            </i>
          ))}
        </div>
        <label className="vertical-fader master-fader">
          <span>LEVEL</span>
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={project.settings.masterVolume}
            aria-label="Global master level"
            aria-orientation="vertical"
            onChange={(input) =>
              onProjectChange({
                ...project,
                settings: { ...project.settings, masterVolume: Number(input.target.value) },
              })
            }
          />
        </label>
      </div>
      <output>{Math.round(project.settings.masterVolume * 100)}%</output>
      <b className={audio?.online ? 'status-ok' : 'status-fault'}>
        {audio?.online ? 'OUTPUT ONLINE' : 'OUTPUT OFFLINE'}
      </b>
    </section>
  );
}

function PlaybackViewer({
  identity,
  event,
  project,
  tick,
  playing,
  telemetry,
}: {
  identity: 'PROGRAM / LIVE' | 'PREVIEW / INSPECT';
  event: PlaybackEvent | null;
  project: ZhowProject;
  tick: bigint;
  playing: boolean;
  telemetry: VideoStatus | null;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const active = findActiveVideo(project, event, tick);
  const path = active?.asset.absolutePathHint;
  const source = path && window.__TAURI_INTERNALS__ ? convertFileSrc(path) : '';

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !active) return;
    const timelineOffset = tick - BigInt(active.clip.startTick);
    const localTick =
      BigInt(active.clip.sourceInTick) +
      BigInt(Math.round(Number(timelineOffset) * active.clip.playbackRate));
    const seconds = Number(localTick) / Number(PROJECT_TICKS_PER_SECOND);
    if (Math.abs(video.currentTime - seconds) > 0.12) video.currentTime = Math.max(0, seconds);
    video.playbackRate = active.clip.playbackRate;
    if (playing) {
      if (video.paused) void video.play().catch(() => undefined);
    } else video.pause();
  }, [active, playing, tick]);

  return (
    <section
      className={`playback-viewer ${identity.startsWith('PROGRAM') ? 'program-viewer' : 'preview-viewer'}`}
    >
      <header>
        <strong>{identity}</strong>
        <span>{event?.name ?? 'NO EVENT'}</span>
        <time>{formatTick(tick.toString())}</time>
      </header>
      <div className="viewer-canvas">
        {source ? (
          <video ref={videoRef} src={source} muted playsInline />
        ) : (
          <div>
            <strong>{event?.name ?? 'NO EVENT'}</strong>
            <span>{active ? 'Desktop media path unavailable' : 'No video at this position'}</span>
          </div>
        )}
      </div>
      <footer>
        <span>
          {identity.startsWith('PROGRAM') ? 'ENGINE OWNED · READ ONLY' : 'MUTED INSPECTION'}
        </span>
        {telemetry && (
          <span>
            {telemetry.outputOnline ? 'OUTPUT READY' : 'OUTPUT OFFLINE'} · {telemetry.droppedFrames}{' '}
            DROP
          </span>
        )}
      </footer>
    </section>
  );
}

function findActiveVideo(project: ZhowProject, event: PlaybackEvent | null, tick: bigint) {
  if (!event) return null;
  for (const track of event.tracks) {
    if (track.type !== 'video' || !track.enabled || track.muted) continue;
    const clip = track.clips?.find((candidate) => {
      const start = BigInt(candidate.startTick);
      return tick >= start && tick < start + BigInt(candidate.durationTick);
    });
    if (!clip) continue;
    const asset = project.assets.find((candidate) => candidate.id === clip.assetId);
    if (asset) return { clip, asset };
  }
  return null;
}

function buildDiagnostics(
  project: ZhowProject,
  connection: string,
  devices: Array<{ kind: string; online: boolean }>,
  audio: AudioStatus | null,
  video: VideoStatus | null,
): Diagnostic[] {
  const eventCount = project.eventGroups.reduce((total, group) => total + group.events.length, 0);
  const issues = validateProject(project);
  const missing = missingAssets(project).length;
  const videoAssetCount = project.assets.filter((asset) => asset.kind === 'video').length;
  const simulatedDevices = devices.filter((device) => ['dmx', 'control'].includes(device.kind));
  const offlineSimulated = simulatedDevices.filter((device) => !device.online);
  return [
    {
      severity: connection === 'connected' ? 'info' : 'blocking',
      label: 'Playback engine',
      detail: connection === 'connected' ? 'Telemetry connected' : `Engine ${connection}`,
    },
    {
      severity: audio?.online ? 'info' : 'blocking',
      label: 'Audio output',
      detail: audio?.online
        ? `${audio.backend} · ${audio.sampleRate} Hz · ${audio.channels} channel(s)`
        : audio?.fault || 'No output device is available',
    },
    {
      severity:
        audio && (audio.underflows !== '0' || audio.streamErrors !== '0') ? 'blocking' : 'info',
      label: 'Audio real-time health',
      detail: audio
        ? `${audio.underflows} underflow(s) · ${audio.streamErrors} stream error(s)`
        : 'Waiting for telemetry',
    },
    {
      severity: audio && audio.mediaFaults > 0 ? 'warning' : 'info',
      label: 'Audio media probe',
      detail: audio
        ? `${audio.mediaReady} decoded reference(s) · ${audio.mediaFaults} unresolved`
        : 'Waiting for project scan',
    },
    {
      severity: videoAssetCount === 0 || video?.decoderAvailable ? 'info' : 'blocking',
      label: 'Video decoder',
      detail:
        videoAssetCount === 0
          ? 'No video media required by this project'
          : video?.decoderAvailable
            ? `${video.backend} · ${video.mediaReady} media ready`
            : video?.fault || 'FFmpeg sidecar is unavailable',
    },
    {
      severity:
        videoAssetCount === 0 || (video?.outputOnline && video.preRollReady) ? 'info' : 'blocking',
      label: 'Stage video pre-roll',
      detail:
        videoAssetCount === 0
          ? 'No stage frames required'
          : video?.outputOnline
            ? `${video.queuedFrames} queued · ${video.droppedFrames} dropped`
            : 'Configured stage output is offline',
    },
    {
      severity:
        video && (video.droppedFrames !== '0' || video.decodeErrors !== '0') ? 'warning' : 'info',
      label: 'Video presentation health',
      detail: video
        ? `${video.presentedFrames} presented · ${video.droppedFrames} dropped · ${video.lateFrames} late`
        : 'Waiting for telemetry',
    },
    {
      severity: issues.length === 0 ? 'info' : 'blocking',
      label: 'Project validation',
      detail: issues.length === 0 ? 'Schema and domain checks passed' : `${issues.length} issue(s)`,
    },
    {
      severity: eventCount > 0 ? 'info' : 'blocking',
      label: 'Compiled event plan',
      detail: `${eventCount} event(s) across ${project.eventGroups.length} group(s)`,
    },
    {
      severity: offlineSimulated.length === 0 && simulatedDevices.length > 0 ? 'info' : 'blocking',
      label: 'Control simulations',
      detail: `${simulatedDevices.length - offlineSimulated.length}/${simulatedDevices.length} virtual sinks ready`,
    },
    {
      severity: missing === 0 ? 'info' : 'warning',
      label: 'Asset references',
      detail:
        missing === 0 ? 'No unresolved assets' : `${missing} missing; simulation may continue`,
    },
    {
      severity: 'info',
      label: 'DMX safety boundary',
      detail: 'Virtual universes only · physical integration is Phase 6',
    },
  ];
}

function findEvent(project: ZhowProject, eventId: string | null): PlaybackEvent | null {
  if (!eventId) return null;
  for (const group of project.eventGroups) {
    const event = group.events.find((candidate) => candidate.id === eventId);
    if (event) return event;
  }
  return null;
}

function formatNextAction(action: PlaybackEvent['nextAction']): string {
  return {
    autoAdvance: 'AUTO ADVANCE',
    waitForGo: 'WAIT FOR GO',
    loopEvent: 'LOOP EVENT',
    stop: 'STOP',
  }[action];
}

function percent(value: bigint, total: bigint): number {
  if (total <= 0n) return 0;
  return Number((value * 100_000n) / total) / 1000;
}
