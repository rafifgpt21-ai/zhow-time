import { useEffect, useState } from 'react';

import {
  configureAudio,
  loadAudioSettings,
  openAudioControlPanel,
  requestAudioDevices,
  saveAudioSettings,
  sendAudioTestTone,
} from '../../engine/engineClient';
import type {
  AudioBackend,
  AudioDeviceDescriptor,
  AudioProfile,
  AudioStreamOption,
} from '../../protocol/engine';
import { useEngineStore } from '../../store/engineStore';

interface AudioSetupDialogProps {
  projectSampleRate: number;
  onClose: () => void;
  onMessage: (message: string) => void;
}

const SAMPLE_RATES = [44_100, 48_000, 88_200, 96_000, 176_400, 192_000];
const BUFFER_SIZES = [32, 64, 128, 256, 512, 1024, 2048, 4096];

export function AudioSetupDialog({ projectSampleRate, onClose, onMessage }: AudioSetupDialogProps) {
  const inventory = useEngineStore((state) => state.audioInventory);
  const configurationResult = useEngineStore((state) => state.audioConfigurationResult);
  const testResult = useEngineStore((state) => state.audioTestToneResult);
  const controlPanelResult = useEngineStore((state) => state.audioControlPanelResult);
  const audio = useEngineStore((state) => state.snapshot?.audio ?? null);
  const transportState = useEngineStore((state) => state.snapshot?.transportState ?? 'stopped');
  const outputsArmed = useEngineStore((state) => state.snapshot?.outputsArmed ?? false);
  const [draft, setDraft] = useState<AudioProfile | null>(null);
  const [backend, setBackend] = useState<AudioBackend>('asio');
  const [pendingRequest, setPendingRequest] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [pendingControlPanel, setPendingControlPanel] = useState<string | null>(null);

  useEffect(() => {
    void loadAudioSettings().then((profile) => {
      if (profile) {
        setBackend(profile.backend);
        setDraft(profile);
      }
    });
    void requestAudioDevices(false);
  }, []);

  useEffect(() => {
    if (!inventory || inventory.devices.length === 0) return;
    const savedProfileIsAvailable = draft
      ? inventory.devices.some(
          (device) =>
            device.id === draft.deviceId && device.backend === draft.backend && device.isAvailable,
        )
      : false;
    if (savedProfileIsAvailable) return;
    const profile = defaultProfile(inventory.devices, projectSampleRate, inventory.asioCompiled);
    if (!profile) return;
    const timer = window.setTimeout(() => {
      setBackend(profile.backend);
      setDraft(profile);
    });
    return () => window.clearTimeout(timer);
  }, [draft, inventory, projectSampleRate]);

  useEffect(() => {
    if (!configurationResult || configurationResult.requestId !== pendingRequest) return;
    const timer = window.setTimeout(() => {
      setPendingRequest(null);
      onMessage(configurationResult.message);
      if (configurationResult.accepted && configurationResult.activeProfile) {
        setDraft(configurationResult.activeProfile);
        void saveAudioSettings(configurationResult.activeProfile);
      }
    });
    return () => window.clearTimeout(timer);
  }, [configurationResult, onMessage, pendingRequest]);

  useEffect(() => {
    if (testResult) onMessage(testResult.message);
  }, [onMessage, testResult]);

  useEffect(() => {
    if (!controlPanelResult || controlPanelResult.requestId !== pendingControlPanel) return;
    const timer = window.setTimeout(() => {
      setPendingControlPanel(null);
      onMessage(controlPanelResult.message);
      if (controlPanelResult.accepted) {
        setRefreshing(true);
        void requestAudioDevices(true).finally(() => setRefreshing(false));
      }
    });
    return () => window.clearTimeout(timer);
  }, [controlPanelResult, onMessage, pendingControlPanel]);

  const devices = inventory?.devices.filter((device) => device.backend === backend) ?? [];
  const availableDevices = devices.filter((device) => device.isAvailable);
  const asioDevices = inventory?.devices.filter((device) => device.backend === 'asio') ?? [];
  const asioAvailableDevices = asioDevices.filter((device) => device.isAvailable);
  const selectedDevice =
    devices.find((device) => device.id === draft?.deviceId && device.isAvailable) ??
    availableDevices[0] ??
    null;
  const streamOptions = uniqueStreamOptions(selectedDevice?.streamOptions ?? []);
  const selectedOption =
    streamOptions.find(
      (option) =>
        option.channels === draft?.channels && option.sampleFormat === draft?.sampleFormat,
    ) ??
    streamOptions.find((option) => option.isDefault) ??
    streamOptions[0] ??
    null;
  const sampleRates = selectedOption
    ? supportedSampleRates(selectedOption, projectSampleRate, selectedDevice?.defaultSampleRate)
    : [];
  const bufferSizes = selectedOption ? supportedBufferSizes(selectedOption) : [];
  const canChange = transportState === 'stopped' && !outputsArmed;
  const browserSimulation = audio?.backend === 'Browser simulation';
  const selectedAsioIsActive =
    backend === 'asio' &&
    Boolean(draft?.deviceId) &&
    audio?.profileBackend === 'asio' &&
    audio.profileDeviceId === draft?.deviceId;
  const latency =
    draft?.bufferFrames && draft.sampleRate
      ? `${((draft.bufferFrames / draft.sampleRate) * 1000).toFixed(2)} ms`
      : 'Device managed';

  const chooseDevice = (device: AudioDeviceDescriptor) => {
    if (!device.isAvailable) return;
    const option =
      device.streamOptions.find((candidate) => candidate.isDefault) ?? device.streamOptions[0];
    if (!option) return;
    const sampleRate = chooseSampleRate(option, projectSampleRate, device.defaultSampleRate);
    setDraft({
      backend: device.backend as AudioBackend,
      deviceId: device.id,
      sampleRate,
      channels: option.channels,
      sampleFormat: option.sampleFormat,
      bufferFrames: null,
    });
  };

  const apply = async () => {
    if (!draft) return;
    try {
      setPendingRequest(await configureAudio(draft));
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Audio profile could not be applied');
    }
  };

  const resetToDefault = () => {
    const profile = defaultProfile(
      inventory?.devices ?? [],
      projectSampleRate,
      inventory?.asioCompiled ?? false,
    );
    if (!profile) {
      onMessage('No ASIO or WASAPI output is available');
      return;
    }
    setBackend(profile.backend);
    setDraft(profile);
  };

  const refreshDevices = async () => {
    setRefreshing(true);
    try {
      await requestAudioDevices(true);
    } finally {
      setRefreshing(false);
    }
  };

  const openHardwareSetup = async () => {
    if (!draft || backend !== 'asio') return;
    try {
      setPendingControlPanel(await openAudioControlPanel(draft.deviceId));
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'ASIO Hardware Setup could not be opened');
    }
  };

  const meterChannels = Math.max(1, Math.min(audio?.channels ?? draft?.channels ?? 2, 64));

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <section
        className="audio-setup-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="audio-setup-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <div>
            <span>AUDIO HARDWARE PROFILE</span>
            <strong id="audio-setup-title">Audio Setup</strong>
          </div>
          <b className={audio?.online ? 'status-ok' : 'status-fault'}>
            {audio?.online ? (audio.playing ? 'PLAYING' : 'ONLINE') : 'OFFLINE'}
          </b>
          <button type="button" onClick={onClose} aria-label="Close audio setup">
            ×
          </button>
        </header>

        <div className="audio-setup-body">
          {browserSimulation && (
            <output className="audio-fault">
              Browser simulation is active. Real ASIO drivers are available only in the native
              desktop build; run <code>pnpm tauri:dev:asio</code> to enumerate Windows drivers.
            </output>
          )}
          <section className="audio-device-config">
            <div className="compact-pane-title">
              {backend === 'asio' ? 'ASIO DRIVER PROFILE' : 'DRIVER AND DEVICE'}
            </div>
            <label>
              PRIMARY AUDIO SYSTEM
              <select
                value={backend}
                onChange={(event) => {
                  const next = event.target.value as AudioBackend;
                  setBackend(next);
                  const device = inventory?.devices.find(
                    (candidate) => candidate.backend === next && candidate.isAvailable,
                  );
                  if (device) chooseDevice(device);
                }}
                disabled={!canChange}
              >
                <option value="asio" disabled={!inventory?.asioCompiled}>
                  ASIO · LOW LATENCY
                </option>
                <option value="wasapi">WASAPI · COMPATIBILITY</option>
              </select>
            </label>
            <label>
              {backend === 'asio' ? 'ASIO DRIVER' : 'OUTPUT DEVICE'}
              <select
                value={selectedDevice?.id ?? ''}
                onChange={(event) => {
                  const device = devices.find((candidate) => candidate.id === event.target.value);
                  if (device) chooseDevice(device);
                }}
                disabled={!canChange || devices.length === 0}
              >
                {devices.map((device) => (
                  <option value={device.id} key={device.id} disabled={!device.isAvailable}>
                    {device.name}
                    {device.isDefault ? ' (System Default)' : ''}
                    {!device.isAvailable ? ' · UNAVAILABLE' : ''}
                  </option>
                ))}
              </select>
            </label>
            {backend === 'asio' && (
              <div className="asio-driver-actions">
                <div>
                  <strong>{selectedDevice?.name ?? 'NO ASIO DRIVER SELECTED'}</strong>
                  <span>
                    {selectedAsioIsActive
                      ? 'ACTIVE DRIVER · HARDWARE SETTINGS AVAILABLE'
                      : 'APPLY THIS DRIVER BEFORE OPENING HARDWARE SETUP'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void openHardwareSetup()}
                  disabled={!canChange || !selectedAsioIsActive || pendingControlPanel !== null}
                  title={
                    selectedAsioIsActive
                      ? 'Open the vendor ASIO control panel'
                      : 'Apply the selected ASIO driver first'
                  }
                >
                  {pendingControlPanel ? 'OPENING…' : 'HARDWARE SETUP'}
                </button>
              </div>
            )}
            <label>
              CHANNEL CONFIGURATION
              <select
                value={
                  selectedOption ? `${selectedOption.channels}:${selectedOption.sampleFormat}` : ''
                }
                onChange={(event) => {
                  const option = streamOptions.find(
                    (candidate) =>
                      `${candidate.channels}:${candidate.sampleFormat}` === event.target.value,
                  );
                  if (!option || !draft || !selectedDevice) return;
                  setDraft({
                    ...draft,
                    channels: option.channels,
                    sampleFormat: option.sampleFormat,
                    sampleRate: chooseSampleRate(
                      option,
                      projectSampleRate,
                      selectedDevice.defaultSampleRate,
                    ),
                    bufferFrames: null,
                  });
                }}
                disabled={!canChange || streamOptions.length === 0}
              >
                {streamOptions.map((option) => (
                  <option
                    value={`${option.channels}:${option.sampleFormat}`}
                    key={`${option.channels}:${option.sampleFormat}`}
                  >
                    {option.channels} channels · {option.sampleFormat.toUpperCase()}
                  </option>
                ))}
              </select>
            </label>
            <div className="audio-config-row">
              <label>
                SAMPLE RATE
                <select
                  value={draft?.sampleRate ?? 0}
                  onChange={(event) =>
                    setDraft((current) =>
                      current ? { ...current, sampleRate: Number(event.target.value) } : current,
                    )
                  }
                  disabled={!canChange || sampleRates.length === 0}
                >
                  {sampleRates.map((rate) => (
                    <option value={rate} key={rate}>
                      {rate} Hz
                    </option>
                  ))}
                </select>
              </label>
              <label>
                BUFFER
                <select
                  value={draft?.bufferFrames ?? 'default'}
                  onChange={(event) =>
                    setDraft((current) =>
                      current
                        ? {
                            ...current,
                            bufferFrames:
                              event.target.value === 'default' ? null : Number(event.target.value),
                          }
                        : current,
                    )
                  }
                  disabled={!canChange}
                >
                  <option value="default">
                    {backend === 'asio' ? 'Driver Preferred' : 'Device Default'}
                  </option>
                  {bufferSizes.map((frames) => (
                    <option value={frames} key={frames}>
                      {frames} frames
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <dl className="audio-profile-summary">
              <dt>EST. BUFFER LATENCY</dt>
              <dd>{latency}</dd>
              <dt>PROJECT RATE</dt>
              <dd>{projectSampleRate} Hz</dd>
              <dt>PROFILE</dt>
              <dd>{draft ? `${draft.backend.toUpperCase()} · ${draft.deviceId}` : 'None'}</dd>
              <dt>MONITOR</dt>
              <dd>{audio?.monitoring ? 'OPEN · SILENT WHEN STOPPED' : 'OPENS ON EDIT PLAY'}</dd>
            </dl>

            {inventory?.error && <output className="audio-fault">{inventory.error}</output>}
            {inventory?.asioCompiled && asioDevices.length > 0 && backend === 'asio' && (
              <p className="audio-setup-note">
                ASIO is the preferred low-latency path for multichannel interfaces. The selected
                driver owns its sample rate and buffer; stop transport and disarm outputs before
                switching drivers.
              </p>
            )}
            {inventory?.asioCompiled &&
              asioDevices.length > asioAvailableDevices.length &&
              backend === 'asio' && (
                <p className="audio-setup-note">
                  {asioDevices.length - asioAvailableDevices.length} registered ASIO driver(s) could
                  not be opened for output and are shown as unavailable. Close other audio hosts or
                  reconnect the interface, then refresh devices.
                </p>
              )}
            {inventory?.asioCompiled && asioDevices.length === 0 && (
              <p className="audio-setup-note">
                No ASIO driver is currently available. Install the interface vendor driver, then
                refresh devices or use WASAPI compatibility mode.
              </p>
            )}
            {!inventory?.asioCompiled && (
              <p className="audio-setup-note">
                ASIO is unavailable in this native build. Run <code>pnpm tauri:dev:asio</code> after
                installing LLVM/Clang to enable the ASIO engine; WASAPI compatibility mode is active
                here.
              </p>
            )}
          </section>

          <section className="audio-channel-test">
            <div className="compact-pane-title">PHYSICAL OUTPUT TEST · 1 kHz / −20 dBFS / 2 s</div>
            <div className="audio-channel-grid">
              {Array.from({ length: meterChannels }, (_, index) => {
                const peak = audio?.peaks[index] ?? 0;
                return (
                  <button
                    type="button"
                    key={index}
                    disabled={!canChange || !audio?.online}
                    onClick={() => void sendAudioTestTone(index + 1)}
                    title={`Test physical output ${index + 1}`}
                  >
                    <span>OUT {index + 1}</span>
                    <i>
                      <b style={{ height: `${Math.min(100, Math.max(0, peak * 100))}%` }} />
                    </i>
                    <small>{peak > 0 ? `${(20 * Math.log10(peak)).toFixed(1)} dB` : '−∞'}</small>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className="danger-button"
              disabled={!canChange}
              onClick={() => void sendAudioTestTone(0, true)}
            >
              STOP TEST
            </button>
          </section>

          <section className="audio-live-telemetry">
            <div className="compact-pane-title">REAL-TIME STATUS</div>
            <dl>
              <dt>BACKEND</dt>
              <dd>{audio?.backend ?? '—'}</dd>
              <dt>ACTIVE FORMAT</dt>
              <dd>{audio ? `${audio.sampleRate} Hz · ${audio.channels} ch` : '—'}</dd>
              <dt>BUFFER</dt>
              <dd>{audio?.bufferFrames ? `${audio.bufferFrames} frames` : 'Device default'}</dd>
              <dt>CALLBACK LOAD</dt>
              <dd>{audio ? `${(audio.callbackLoad * 100).toFixed(1)}%` : '—'}</dd>
              <dt>QUEUE</dt>
              <dd>{audio?.queueDepthFrames ?? '—'} frames</dd>
              <dt>UNDERFLOW / ERROR</dt>
              <dd className={audio?.underflows !== '0' ? 'status-fault' : ''}>
                {audio ? `${audio.underflows} / ${audio.streamErrors}` : '—'}
              </dd>
              <dt>CLOCK POSITION</dt>
              <dd>{audio?.samplePosition ?? '—'} samples</dd>
            </dl>
            {audio?.fault && <output className="audio-fault">{audio.fault}</output>}
          </section>
        </div>

        <footer>
          <span>
            {outputsArmed
              ? 'Disarm outputs before changing hardware'
              : transportState !== 'stopped'
                ? 'Stop transport before changing hardware'
                : 'Ready to configure'}
          </span>
          <button
            type="button"
            onClick={() => void refreshDevices()}
            disabled={!canChange || refreshing}
          >
            {refreshing ? 'REFRESHING…' : 'REFRESH DEVICES'}
          </button>
          <button type="button" onClick={resetToDefault} disabled={!canChange}>
            {inventory?.asioCompiled &&
            inventory.devices.some((device) => device.backend === 'asio' && device.isAvailable)
              ? 'USE DEFAULT ASIO'
              : 'USE DEFAULT WASAPI'}
          </button>
          <span className="toolbar-spacer" />
          <button type="button" onClick={onClose}>
            CANCEL
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={!canChange || !draft || pendingRequest !== null}
            onClick={() => void apply()}
          >
            {pendingRequest ? 'APPLYING…' : 'APPLY'}
          </button>
        </footer>
      </section>
    </div>
  );
}

function defaultProfile(
  devices: AudioDeviceDescriptor[],
  projectSampleRate: number,
  asioCompiled: boolean,
): AudioProfile | null {
  const device =
    (asioCompiled
      ? devices.find((candidate) => candidate.backend === 'asio' && candidate.isAvailable)
      : undefined) ??
    devices.find(
      (candidate) => candidate.backend === 'wasapi' && candidate.isDefault && candidate.isAvailable,
    ) ??
    devices.find((candidate) => candidate.backend === 'wasapi' && candidate.isAvailable) ??
    devices.find((candidate) => candidate.isAvailable);
  if (!device) return null;
  const option =
    device.streamOptions.find((candidate) => candidate.isDefault) ?? device.streamOptions[0];
  if (!option) return null;
  return {
    backend: device.backend as AudioBackend,
    deviceId: device.id,
    sampleRate: chooseSampleRate(option, projectSampleRate, device.defaultSampleRate),
    channels: option.channels,
    sampleFormat: option.sampleFormat,
    bufferFrames: null,
  };
}

function chooseSampleRate(
  option: AudioStreamOption,
  projectSampleRate: number,
  deviceDefault = 48_000,
): number {
  if (
    projectSampleRate >= option.minimumSampleRate &&
    projectSampleRate <= option.maximumSampleRate
  ) {
    return projectSampleRate;
  }
  return Math.min(option.maximumSampleRate, Math.max(option.minimumSampleRate, deviceDefault));
}

function supportedSampleRates(
  option: AudioStreamOption,
  projectSampleRate: number,
  deviceDefault = 48_000,
): number[] {
  return Array.from(new Set([projectSampleRate, deviceDefault, ...SAMPLE_RATES]))
    .filter((rate) => rate >= option.minimumSampleRate && rate <= option.maximumSampleRate)
    .sort((left, right) => left - right);
}

function supportedBufferSizes(option: AudioStreamOption): number[] {
  if (option.minimumBufferFrames === 0 && option.maximumBufferFrames === 0) {
    return BUFFER_SIZES;
  }
  return BUFFER_SIZES.filter(
    (frames) => frames >= option.minimumBufferFrames && frames <= option.maximumBufferFrames,
  );
}

function uniqueStreamOptions(options: AudioStreamOption[]): AudioStreamOption[] {
  const unique = new Map<string, AudioStreamOption>();
  for (const option of options) {
    const key = `${option.channels}:${option.sampleFormat}`;
    const existing = unique.get(key);
    if (!existing || option.isDefault) unique.set(key, option);
  }
  return Array.from(unique.values()).sort(
    (left, right) =>
      left.channels - right.channels || left.sampleFormat.localeCompare(right.sampleFormat),
  );
}
