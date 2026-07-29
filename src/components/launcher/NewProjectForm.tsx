import { useState, type FormEvent } from 'react';

import type { FrameRate, NewProjectInput } from '../../domain/project';

interface NewProjectFormProps {
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onCreate: (path: string, input: NewProjectInput) => Promise<void>;
}

const frameRates: Array<{ label: string; value: string; rate: FrameRate }> = [
  {
    label: '24 fps',
    value: '24000/1000',
    rate: { numerator: 24000, denominator: 1000, dropFrame: false },
  },
  {
    label: '25 fps',
    value: '25000/1000',
    rate: { numerator: 25000, denominator: 1000, dropFrame: false },
  },
  {
    label: '29.97 DF',
    value: '30000/1001-df',
    rate: { numerator: 30000, denominator: 1001, dropFrame: true },
  },
  {
    label: '30 fps',
    value: '30000/1000',
    rate: { numerator: 30000, denominator: 1000, dropFrame: false },
  },
  {
    label: '50 fps',
    value: '50000/1000',
    rate: { numerator: 50000, denominator: 1000, dropFrame: false },
  },
  {
    label: '59.94 DF',
    value: '60000/1001-df',
    rate: { numerator: 60000, denominator: 1001, dropFrame: true },
  },
  {
    label: '60 fps',
    value: '60000/1000',
    rate: { numerator: 60000, denominator: 1000, dropFrame: false },
  },
];

export function NewProjectForm({ busy, error, onCancel, onCreate }: NewProjectFormProps) {
  const [title, setTitle] = useState('Untitled Show');
  const [path, setPath] = useState('Untitled Show.zhow');
  const [frameRateKey, setFrameRateKey] = useState('60000/1000');
  const [sampleRate, setSampleRate] = useState<44100 | 48000 | 96000>(48000);
  const [canvas, setCanvas] = useState('1920x1080');
  const [bpm, setBpm] = useState(120);
  const [hardwareExpanded, setHardwareExpanded] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const selectedRate = frameRates.find((option) => option.value === frameRateKey)?.rate;
    if (!selectedRate) {
      return;
    }
    const [width, height] = canvas.split('x').map(Number);
    await onCreate(path, {
      title,
      frameRate: selectedRate,
      sampleRate,
      canvasWidth: width ?? 1920,
      canvasHeight: height ?? 1080,
      bpm,
      timeSignatureNumerator: 4,
      timeSignatureDenominator: 4,
    });
  };

  return (
    <form className="new-project-form" onSubmit={(event) => void submit(event)}>
      <div className="pane-heading">
        <div>
          <span>New project</span>
          <strong>Project settings</strong>
        </div>
        <button
          type="button"
          className="icon-button"
          onClick={onCancel}
          aria-label="Close new project"
        >
          ×
        </button>
      </div>

      <div className="property-grid">
        <label htmlFor="project-title">Name</label>
        <input
          id="project-title"
          value={title}
          maxLength={200}
          onChange={(event) => {
            setTitle(event.target.value);
          }}
          required
          autoFocus
        />

        {!window.__TAURI_INTERNALS__ && (
          <>
            <label htmlFor="project-path">Virtual path</label>
            <input
              id="project-path"
              value={path}
              onChange={(event) => {
                setPath(event.target.value);
              }}
              required
            />
          </>
        )}

        <label htmlFor="frame-rate">Frame rate</label>
        <select
          id="frame-rate"
          value={frameRateKey}
          onChange={(event) => {
            setFrameRateKey(event.target.value);
          }}
        >
          {frameRates.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>

        <label htmlFor="sample-rate">Audio</label>
        <select
          id="sample-rate"
          value={sampleRate}
          onChange={(event) => {
            setSampleRate(Number(event.target.value) as 44100 | 48000 | 96000);
          }}
        >
          <option value={44100}>44.1 kHz</option>
          <option value={48000}>48 kHz</option>
          <option value={96000}>96 kHz</option>
        </select>

        <label htmlFor="canvas-size">Canvas</label>
        <select
          id="canvas-size"
          value={canvas}
          onChange={(event) => {
            setCanvas(event.target.value);
          }}
        >
          <option value="1280x720">1280 × 720</option>
          <option value="1920x1080">1920 × 1080</option>
          <option value="3840x2160">3840 × 2160</option>
        </select>

        <label htmlFor="project-bpm">Tempo</label>
        <div className="input-with-unit">
          <input
            id="project-bpm"
            type="number"
            min={1}
            max={999}
            value={bpm}
            onChange={(event) => {
              setBpm(Number(event.target.value));
            }}
          />
          <span>BPM</span>
        </div>
      </div>

      <button
        type="button"
        className="disclosure-button"
        aria-expanded={hardwareExpanded}
        onClick={() => {
          setHardwareExpanded((value) => !value);
        }}
      >
        <span>{hardwareExpanded ? '▾' : '▸'}</span>
        Hardware defaults
      </button>

      {hardwareExpanded && (
        <div className="property-grid hardware-grid">
          <span>Audio device</span>
          <output>Configure after creation</output>
          <span>DMX universes</span>
          <output>None</output>
          <span>Video outputs</span>
          <output>Operator preview only</output>
        </div>
      )}

      {error && <p className="form-error">{error}</p>}

      <div className="form-actions">
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="submit"
          className="primary-button"
          disabled={busy || title.trim().length === 0}
        >
          {busy ? 'Creating…' : 'Create Project'}
        </button>
      </div>
    </form>
  );
}
