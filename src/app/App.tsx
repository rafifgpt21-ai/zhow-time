import { useEffect } from 'react';

import { subscribeToEngine } from '../engine/engineClient';
import { formatTick } from '../protocol/engine';
import { useEngineStore } from '../store/engineStore';

export function App() {
  const connection = useEngineStore((state) => state.connection);
  const connectionMessage = useEngineStore((state) => state.connectionMessage);
  const snapshot = useEngineStore((state) => state.snapshot);
  const applyEvent = useEngineStore((state) => state.applyEvent);

  useEffect(() => {
    let dispose: (() => void) | undefined;
    let cancelled = false;

    void subscribeToEngine(applyEvent)
      .then((unsubscribe) => {
        if (cancelled) {
          unsubscribe();
        } else {
          dispose = unsubscribe;
        }
      })
      .catch((error: unknown) => {
        applyEvent({
          type: 'connection',
          status: 'degraded',
          message: error instanceof Error ? error.message : 'Engine connection failed',
        });
      });

    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [applyEvent]);

  return (
    <main className="app-shell">
      <header className="topbar">
        <div>
          <p className="eyebrow">Unified show control</p>
          <h1>ZhowTime</h1>
        </div>
        <div className={`connection-pill connection-${connection}`} role="status">
          <span className="status-dot" aria-hidden="true" />
          <span>{connection}</span>
        </div>
      </header>

      <section className="hero-grid">
        <article className="clock-card">
          <div className="card-heading">
            <div>
              <p className="eyebrow">Phase 0 engine clock</p>
              <h2>{snapshot ? formatTick(snapshot.tick) : '00:00:00.000'}</h2>
            </div>
            <span className="mode-badge">SIMULATION</span>
          </div>

          <div className="timeline" aria-hidden="true">
            <div className="timeline-progress" />
            <div className="playhead" />
          </div>

          <dl className="telemetry-grid">
            <Telemetry label="Clock source" value={snapshot?.clockSource ?? 'Waiting for engine'} />
            <Telemetry label="Plan revision" value={snapshot?.revision ?? '—'} />
            <Telemetry label="Protocol" value={snapshot ? `v${snapshot.protocolVersion}` : '—'} />
            <Telemetry
              label="Session"
              value={snapshot?.engineSessionId.slice(0, 18) ?? 'Not connected'}
            />
          </dl>
        </article>

        <aside className="status-card">
          <div className="card-heading">
            <div>
              <p className="eyebrow">Connection</p>
              <h2>Engine status</h2>
            </div>
          </div>
          <p className="connection-copy">{connectionMessage}</p>

          <div className="device-list">
            {(snapshot?.devices ?? []).map((device) => (
              <div className="device-row" key={device.id}>
                <span className={`device-icon device-${device.kind}`} aria-hidden="true">
                  {device.kind.slice(0, 1).toUpperCase()}
                </span>
                <div>
                  <strong>{device.name}</strong>
                  <span>{device.detail}</span>
                </div>
                <span className={device.online ? 'device-online' : 'device-offline'}>
                  {device.online ? 'Ready' : 'Offline'}
                </span>
              </div>
            ))}
            {!snapshot && <p className="empty-state">Waiting for the first engine snapshot…</p>}
          </div>
        </aside>
      </section>

      <section className="foundation-card">
        <div>
          <p className="eyebrow">Foundation milestone</p>
          <h2>Playback is isolated from the editor.</h2>
        </div>
        <p>
          The native engine owns the authoritative clock. Reloading this interface reconnects to the
          same engine session and requests current state.
        </p>
      </section>
    </main>
  );
}

interface TelemetryProps {
  label: string;
  value: string;
}

function Telemetry({ label, value }: TelemetryProps) {
  return (
    <div>
      <dt>{label}</dt>
      <dd title={value}>{value}</dd>
    </div>
  );
}
