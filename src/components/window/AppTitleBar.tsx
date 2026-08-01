import { getCurrentWindow } from '@tauri-apps/api/window';

import type { EngineConnection, PlaybackMode } from '../../protocol/engine';

export type ProjectWorkspaceName = 'playback' | 'timeline' | 'assets';

interface AppTitleBarProps {
  projectTitle: string | null;
  dirty: boolean;
  workspace: ProjectWorkspaceName;
  assetCount: number;
  connection: EngineConnection;
  playbackMode: PlaybackMode | null;
  outputsArmed: boolean;
  readyDeviceCount: number;
  onWorkspaceChange: (workspace: ProjectWorkspaceName) => void;
}

export function AppTitleBar({
  projectTitle,
  dirty,
  workspace,
  assetCount,
  connection,
  playbackMode,
  outputsArmed,
  readyDeviceCount,
  onWorkspaceChange,
}: AppTitleBarProps) {
  const nativeWindow = Boolean(window.__TAURI_INTERNALS__);
  const runWindowAction = (action: 'minimize' | 'toggleMaximize' | 'close') => {
    if (!nativeWindow) return;
    void getCurrentWindow()[action]();
  };

  return (
    <header
      className="app-titlebar"
      data-tauri-drag-region
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest('button, input, select, a')) return;
        runWindowAction('toggleMaximize');
      }}
    >
      <div className="titlebar-project" data-tauri-drag-region>
        <strong>ZhowTime</strong>
        <span title={projectTitle ?? 'Project Launcher'}>{projectTitle ?? 'Project Launcher'}</span>
        {projectTitle && (
          <i
            className={dirty ? 'titlebar-dirty' : 'titlebar-saved'}
            aria-label={dirty ? 'Modified' : 'Saved'}
          >
            {dirty ? 'MODIFIED' : 'SAVED'}
          </i>
        )}
      </div>

      <nav className="titlebar-workspaces" aria-label="Primary workspaces">
        {(['playback', 'timeline', 'assets'] as const).map((candidate) => (
          <button
            type="button"
            aria-pressed={projectTitle ? workspace === candidate : false}
            disabled={!projectTitle}
            key={candidate}
            title={`${candidate[0]?.toUpperCase()}${candidate.slice(1)} workspace (${candidate === 'playback' ? 'F5 / Ctrl+1' : candidate === 'timeline' ? 'F6 / Ctrl+2' : 'F7 / Ctrl+3'})`}
            onClick={() => onWorkspaceChange(candidate)}
          >
            {candidate.toUpperCase()}
            {candidate === 'assets' && projectTitle ? <span>{assetCount}</span> : null}
          </button>
        ))}
      </nav>

      <div className="titlebar-runtime">
        <span className={`titlebar-mode mode-${playbackMode ?? 'offline'}`}>
          {playbackMode?.toUpperCase() ?? 'NO MODE'}
        </span>
        <span className={outputsArmed ? 'titlebar-output armed' : 'titlebar-output'}>
          {outputsArmed ? 'OUTPUTS ARMED' : 'OUTPUTS SAFE'}
        </span>
        <span className={`engine-state engine-${connection}`}>
          <i aria-hidden="true" />
          {connection}
        </span>
        <span>{readyDeviceCount} devices ready</span>
      </div>

      {nativeWindow && (
        <div className="window-controls" aria-label="Window controls">
          <button
            type="button"
            aria-label="Minimize window"
            onClick={() => runWindowAction('minimize')}
          >
            <span aria-hidden="true">—</span>
          </button>
          <button
            type="button"
            aria-label="Maximize or restore window"
            onClick={() => runWindowAction('toggleMaximize')}
          >
            <span aria-hidden="true">□</span>
          </button>
          <button
            type="button"
            className="window-close"
            aria-label="Close window"
            onClick={() => runWindowAction('close')}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
      )}
    </header>
  );
}
