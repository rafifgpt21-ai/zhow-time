import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  createPhaseTwoDemoShow,
  missingAssets,
  type PlaybackEvent,
  type ZhowProject,
  validateProject,
} from '../../domain/project';
import { sendPlaybackCommand } from '../../engine/engineClient';
import {
  formatTick,
  type AudioStatus,
  type PlaybackCommand,
  type PlaybackMode,
  type VideoStatus,
} from '../../protocol/engine';
import { useEngineStore } from '../../store/engineStore';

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
  const [activeGroupId, setActiveGroupId] = useState(project.eventGroups[0]?.id ?? null);

  useEffect(() => {
    const reported = BigInt(snapshot?.lastCommandSequence ?? '0');
    if (reported > sequence.current) sequence.current = reported;
  }, [snapshot?.lastCommandSequence]);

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
      if (event.code === 'Space' && !isEditing && !event.repeat) {
        event.preventDefault();
        void command({ action: 'go' });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [command]);

  const setMode = (mode: PlaybackMode) => {
    if (mode === 'live' && hasBlocking) {
      onMessage('Resolve blocking preflight diagnostics before entering Live mode');
      return;
    }
    void command({ action: 'setMode', mode });
  };

  if (project.eventGroups.every((group) => group.events.length === 0)) {
    return (
      <section className="playback-empty">
        <div>
          <span>PHASE 4 AUDIO / VIDEO PLAYBACK</span>
          <strong>No events in this project</strong>
          <p>
            Create a deterministic demo show with audio routing, staging, transport, and every
            next-action. Audio hardware opens only after ARM OUTPUTS.
          </p>
          <button
            type="button"
            className="primary-button"
            onClick={() => {
              onProjectChange(createPhaseTwoDemoShow(project));
              onMessage(
                'Demo show created with routed audio and simulated video, DMX, and commands',
              );
            }}
          >
            Create Demo Show
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="playback-workspace">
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
            GO <kbd>Space</kbd>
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
        </div>

        <div className="mode-controls">
          <label>
            MODE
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
            elapsedTick={snapshot?.eventElapsedTick ?? '0'}
            onStage={() => void command({ action: 'stage', eventId: event.id })}
          />
        ))}
      </div>

      <section className="playback-inspector">
        <EventInspector title="NOW PLAYING" event={live} readonly />
        <EventInspector title="INSPECT / STAGING" event={staged} />
        <div className="output-monitor">
          <AudioMonitor audio={snapshot?.audio ?? null} armed={snapshot?.outputsArmed ?? false} />
          <VideoMonitor video={snapshot?.video ?? null} />
          <div className="simulated-output-strip">
            {(['dmx', 'control'] as const).map((kind) => {
              const device = snapshot?.devices.find((item) => item.kind === kind);
              return (
                <div key={kind}>
                  <span>{kind === 'dmx' ? 'DMX · VIRTUAL' : kind}</span>
                  <i className={device?.online ? 'sink-online' : 'sink-offline'} />
                  <small>{device?.online ? 'SIM' : 'OFF'}</small>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <aside className="preflight-pane">
        <div className="preflight-heading">
          <div>
            <span>PREFLIGHT</span>
            <strong>{hasBlocking ? 'NOT READY' : 'A/V READY'}</strong>
          </div>
          <b className={hasBlocking ? 'preflight-blocked' : 'preflight-ready'}>
            {diagnostics.filter((item) => item.severity === 'blocking').length} BLOCK
          </b>
        </div>
        <div className="diagnostic-list">
          {diagnostics.map((item) => (
            <div className={`diagnostic diagnostic-${item.severity}`} key={item.label}>
              <i aria-hidden="true" />
              <div>
                <strong>{item.label}</strong>
                <span>{item.detail}</span>
              </div>
            </div>
          ))}
        </div>
        <div className="command-result">
          <span>LAST COMMAND</span>
          <strong
            className={
              lastCommandResult && !lastCommandResult.accepted ? 'status-fault' : 'status-ok'
            }
          >
            {lastCommandResult?.message ?? 'No operator command'}
          </strong>
          <small>
            {lastCommandResult
              ? `#${lastCommandResult.sequence}${lastCommandResult.duplicate ? ' · duplicate ignored' : ''}`
              : 'Commands use stable IDs and monotonic sequence numbers'}
          </small>
        </div>
      </aside>
    </section>
  );
}

function EventCard({
  event,
  index,
  isLive,
  isStaged,
  elapsedTick,
  onStage,
}: {
  event: PlaybackEvent;
  index: number;
  isLive: boolean;
  isStaged: boolean;
  elapsedTick: string;
  onStage: () => void;
}) {
  const progress = isLive
    ? Math.min(100, Number((BigInt(elapsedTick) * 1000n) / BigInt(event.durationTick)) / 10)
    : 0;
  return (
    <button
      type="button"
      className={`event-card${isLive ? ' live' : ''}${isStaged ? ' staged' : ''}`}
      onClick={onStage}
    >
      <span className="event-number">EVENT {String(index + 1).padStart(2, '0')}</span>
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
        <b className="event-state-label">{isLive ? 'PLAYING' : 'STAGED NEXT'}</b>
      )}
    </button>
  );
}

function EventInspector({
  title,
  event,
  readonly = false,
}: {
  title: string;
  event: PlaybackEvent | null;
  readonly?: boolean;
}) {
  return (
    <div className="event-inspector">
      <span>{title}</span>
      <strong>{event?.name ?? '—'}</strong>
      <dl>
        <dt>Duration</dt>
        <dd>{event ? formatTick(event.durationTick) : '—'}</dd>
        <dt>Next</dt>
        <dd>{event ? formatNextAction(event.nextAction) : '—'}</dd>
        <dt>Tracks</dt>
        <dd>{event?.tracks.length ?? 0} · audio routed / other sinks simulated</dd>
        <dt>Policy</dt>
        <dd>{readonly ? 'Engine-owned / read-only' : 'Selection only; GO changes live'}</dd>
      </dl>
    </div>
  );
}

function AudioMonitor({ audio, armed }: { audio: AudioStatus | null; armed: boolean }) {
  const peaks = audio?.peaks.slice(0, 8) ?? [];
  const channelCount = Math.max(2, Math.min(8, audio?.channels ?? 2));
  while (peaks.length < channelCount) peaks.push(0);
  return (
    <section className="audio-monitor" aria-label="Audio engine telemetry">
      <div className="audio-monitor-heading">
        <span>AUDIO ENGINE</span>
        <strong>{audio?.deviceName ?? 'Telemetry unavailable'}</strong>
        <b className={audio?.online ? 'status-ok' : 'status-fault'}>
          {audio?.recovering
            ? 'RECOVERING'
            : armed
              ? audio?.online
                ? 'LIVE OPEN'
                : 'FAULT'
              : audio?.monitoring
                ? 'EDIT MONITOR'
                : 'SAFE'}
        </b>
      </div>
      <div className="audio-meter-bank">
        {peaks.map((peak, index) => (
          <div key={index}>
            <i
              style={
                {
                  '--peak': `${Math.min(100, Math.max(0, peak * 100))}%`,
                } as React.CSSProperties
              }
            />
            <small>{index + 1}</small>
          </div>
        ))}
      </div>
      <dl className="audio-stats">
        <dt>FORMAT</dt>
        <dd>{audio ? `${audio.sampleRate / 1000} kHz / ${audio.channels} ch` : '—'}</dd>
        <dt>BUFFER</dt>
        <dd>{audio?.bufferFrames ? `${audio.bufferFrames} fr` : 'default'}</dd>
        <dt>CALLBACK</dt>
        <dd>{audio ? `${(audio.callbackLoad * 100).toFixed(1)}%` : '—'}</dd>
        <dt>QUEUE</dt>
        <dd>{audio ? `${audio.queueDepthFrames} fr` : '—'}</dd>
        <dt>XRUN / ERR</dt>
        <dd
          className={audio?.underflows !== '0' || audio?.streamErrors !== '0' ? 'status-fault' : ''}
        >
          {audio ? `${audio.underflows} / ${audio.streamErrors}` : '—'}
        </dd>
        <dt>MEDIA</dt>
        <dd>{audio ? `${audio.mediaReady} ready / ${audio.mediaFaults} fault` : '—'}</dd>
      </dl>
      {audio?.fault && <output className="audio-fault">{audio.fault}</output>}
    </section>
  );
}

function VideoMonitor({ video }: { video: VideoStatus | null }) {
  const degraded =
    video &&
    (video.droppedFrames !== '0' ||
      video.lateFrames !== '0' ||
      video.decodeErrors !== '0' ||
      video.gpuUploadErrors !== '0');
  return (
    <section className="video-monitor" aria-label="Video engine telemetry">
      <div>
        <span>VIDEO ENGINE</span>
        <strong>{video?.outputName ?? 'Telemetry unavailable'}</strong>
        <b className={video?.outputOnline ? 'status-ok' : 'status-fault'}>
          {video?.outputOnline ? (degraded ? 'DEGRADED' : 'READY') : 'OFFLINE'}
        </b>
      </div>
      <dl>
        <dt>BACKEND</dt>
        <dd>{video?.backend ?? '—'}</dd>
        <dt>PRE-ROLL</dt>
        <dd>{video?.preRollReady ? 'READY' : 'WAIT'}</dd>
        <dt>QUEUE</dt>
        <dd>{video?.queuedFrames ?? '—'} fr</dd>
        <dt>PRESENT / DROP</dt>
        <dd>{video ? `${video.presentedFrames} / ${video.droppedFrames}` : '—'}</dd>
        <dt>LATE / ERR / GPU</dt>
        <dd>
          {video ? `${video.lateFrames} / ${video.decodeErrors} / ${video.gpuUploadErrors}` : '—'}
        </dd>
        <dt>PREVIEW</dt>
        <dd>
          {video?.previewWidth
            ? `${video.previewWidth}×${video.previewHeight} · #${video.previewFrameNumber}`
            : '—'}
        </dd>
      </dl>
      {video?.fault && <output>{video.fault}</output>}
    </section>
  );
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
