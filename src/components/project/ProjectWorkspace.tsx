import { useEffect, useRef, useState } from 'react';

import { createProjectPackage } from '../../domain/projectPackage';
import { clearMediaVisualCache } from '../../media/mediaVisualCache';
import { configureAudio, loadAudioSettings, loadPlaybackPlan } from '../../engine/engineClient';
import { importMediaPaths } from '../../projects/mediaImport';
import {
  pickAssetPath,
  pickMediaPaths,
  pickPackageExportPath,
} from '../../projects/projectPickers';
import {
  relinkAsset,
  type OpenProject,
  type ProjectRepository,
} from '../../projects/projectRepository';
import { PlaybackWorkspace } from '../playback/PlaybackWorkspace';
import { EventTimelineWorkspace } from '../timeline/EventTimelineWorkspace';
import { useEngineStore } from '../../store/engineStore';
import { AudioSetupDialog } from '../audio/AudioSetupDialog';
import { ContextMenu, type ContextMenuState } from '../common/ContextMenu';
import { MediaPool } from '../assets/MediaPool';
import type { ProjectWorkspaceName } from '../window/AppTitleBar';
import { useNativeMediaDrop } from '../../hooks/useNativeMediaDrop';

interface ProjectWorkspaceProps {
  openProject: OpenProject;
  repository: ProjectRepository;
  workspace: ProjectWorkspaceName;
  onWorkspaceChange: (workspace: ProjectWorkspaceName) => void;
  onChange: (project: OpenProject) => void;
  onClose: () => void;
}

export function ProjectWorkspace({
  openProject,
  repository,
  workspace,
  onWorkspaceChange,
  onChange,
  onClose,
}: ProjectWorkspaceProps) {
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(
    openProject.project.assets[0]?.id ?? null,
  );
  const [message, setMessage] = useState<string | null>(
    openProject.recovered ? 'Recovered autosave is open. Save to replace the project.' : null,
  );
  const [busy, setBusy] = useState(false);
  const [audioSetupOpen, setAudioSetupOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const transportState = useEngineStore((state) => state.snapshot?.transportState ?? 'stopped');
  const outputsArmed = useEngineStore((state) => state.snapshot?.outputsArmed ?? false);
  const connection = useEngineStore((state) => state.connection);
  const audioConfigurationResult = useEngineStore((state) => state.audioConfigurationResult);
  const loadedOnce = useRef(false);
  const restoredAudioSettings = useRef(false);

  useEffect(() => {
    if (loadedOnce.current && transportState !== 'stopped') {
      return;
    }
    const delay = loadedOnce.current ? 150 : 0;
    const timer = window.setTimeout(() => {
      void loadPlaybackPlan(openProject.project, openProject.path)
        .then(() => {
          loadedOnce.current = true;
        })
        .catch((error: unknown) => {
          setMessage(error instanceof Error ? error.message : 'Playback plan failed to load');
        });
    }, delay);
    return () => window.clearTimeout(timer);
  }, [openProject.path, openProject.project, transportState]);

  useEffect(() => {
    if (connection !== 'connected') {
      restoredAudioSettings.current = false;
      return;
    }
    if (restoredAudioSettings.current || transportState !== 'stopped' || outputsArmed) {
      return;
    }
    restoredAudioSettings.current = true;
    void loadAudioSettings()
      .then((profile) => (profile ? configureAudio(profile) : null))
      .catch((error: unknown) => {
        restoredAudioSettings.current = false;
        setMessage(error instanceof Error ? error.message : 'Audio settings could not be restored');
      });
  }, [connection, outputsArmed, transportState]);

  useEffect(() => {
    if (audioConfigurationResult && !audioConfigurationResult.accepted) {
      const timer = window.setTimeout(() => setMessage(audioConfigurationResult.message));
      return () => window.clearTimeout(timer);
    }
  }, [audioConfigurationResult]);

  useEffect(() => {
    if (!openProject.dirty) return;
    const timer = window.setTimeout(() => {
      void repository.autosave(openProject).then(() => setMessage('Recovery autosave updated'));
    }, 800);
    return () => window.clearTimeout(timer);
  }, [openProject, repository]);

  const save = async () => {
    setBusy(true);
    try {
      onChange(await repository.save(openProject));
      setMessage('Project saved atomically');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  };

  const relink = async (assetId = selectedAssetId) => {
    if (!assetId) return;
    const asset = openProject.project.assets.find((candidate) => candidate.id === assetId);
    if (!asset) return;
    const path = window.__TAURI_INTERNALS__
      ? await pickAssetPath()
      : window.prompt(`New path for ${asset.displayName}`, asset.absolutePathHint ?? '');
    if (!path) return;
    onChange({
      ...openProject,
      dirty: true,
      project: relinkAsset(openProject.project, assetId, path),
    });
    setMessage(`Relinked ${asset.displayName}`);
  };

  const exportPackage = async () => {
    setBusy(true);
    try {
      if (window.__TAURI_INTERNALS__) {
        const outputPath = await pickPackageExportPath(openProject.project.meta.title);
        if (!outputPath) return;
        await repository.exportPackage(openProject.path, outputPath);
      } else {
        const bytes = await createProjectPackage(openProject.project, new Map());
        const buffer = new ArrayBuffer(bytes.byteLength);
        new Uint8Array(buffer).set(bytes);
        const url = URL.createObjectURL(new Blob([buffer], { type: 'application/zip' }));
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `${openProject.project.meta.title}.zhowpkg`;
        anchor.click();
        URL.revokeObjectURL(url);
      }
      setMessage('Portable package created');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Package export failed');
    } finally {
      setBusy(false);
    }
  };

  const importToLibrary = async (binId?: string, droppedPaths?: string[]) => {
    setBusy(true);
    try {
      const paths = droppedPaths ?? (await pickMediaPaths());
      if (paths.length === 0) return;
      const result = await importMediaPaths(openProject.project, paths, binId);
      if (result.imported.length === 0) {
        setMessage(
          result.skipped > 0
            ? 'All dropped media is already in the Media Pool'
            : 'No media imported',
        );
        return;
      }
      onChange({
        ...openProject,
        dirty: true,
        recovered: false,
        project: result.project,
      });
      setSelectedAssetId(result.imported[0]?.id ?? selectedAssetId);
      setMessage(
        `Imported ${result.imported.length} media asset(s)${result.skipped ? ` · ${result.skipped} already present` : ''}${result.failed ? ` · ${result.failed} unsupported` : ''}`,
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Media import failed');
    } finally {
      setBusy(false);
    }
  };
  const nativeMediaDrag = useNativeMediaDrop((drop) => {
    if (workspace === 'timeline') {
      window.dispatchEvent(new CustomEvent('zhow:native-media-drop', { detail: drop }));
      return;
    }
    void importToLibrary(undefined, drop.paths);
  });

  const effectiveSelectedAssetId = openProject.project.assets.some(
    (asset) => asset.id === selectedAssetId,
  )
    ? selectedAssetId
    : (openProject.project.assets[0]?.id ?? null);
  const selectedAsset =
    openProject.project.assets.find((asset) => asset.id === effectiveSelectedAssetId) ?? null;

  const openAssetContext = (
    pointer: React.MouseEvent,
    asset: NonNullable<typeof selectedAsset>,
  ) => {
    pointer.preventDefault();
    pointer.stopPropagation();
    setSelectedAssetId(asset.id);
    const sourcePath = asset.absolutePathHint ?? asset.relativePath;
    setContextMenu({
      x: pointer.clientX,
      y: pointer.clientY,
      label: asset.displayName,
      items: [
        { id: 'inspect', label: 'Show in inspector', onSelect: () => setSelectedAssetId(asset.id) },
        { id: 'relink', label: 'Relink media…', onSelect: () => void relink(asset.id) },
        {
          id: 'copy-path',
          label: 'Copy source path',
          disabled: !sourcePath,
          onSelect: () => {
            if (sourcePath) void navigator.clipboard.writeText(sourcePath);
          },
        },
        {
          id: 'rebuild-cache',
          label: 'Rebuild waveform / filmstrip cache',
          separatorBefore: true,
          onSelect: () => {
            clearMediaVisualCache();
            setMessage('Media visual cache cleared; visible assets will rebuild');
          },
        },
      ],
    });
  };

  return (
    <section className="project-workspace">
      <div className="workspace-content">
        {workspace === 'timeline' ? (
          <EventTimelineWorkspace
            project={openProject.project}
            onMessage={setMessage}
            onOpenAudioSetup={() => setAudioSetupOpen(true)}
            onProjectChange={(project) =>
              onChange({ ...openProject, project, dirty: true, recovered: false })
            }
          />
        ) : workspace === 'playback' ? (
          <PlaybackWorkspace
            project={openProject.project}
            onMessage={setMessage}
            onOpenAudioSetup={() => setAudioSetupOpen(true)}
            onProjectChange={(project) =>
              onChange({ ...openProject, project, dirty: true, recovered: false })
            }
          />
        ) : (
          <section className="asset-workspace">
            <MediaPool
              project={openProject.project}
              selectedAssetId={effectiveSelectedAssetId}
              busy={busy}
              onSelectAsset={setSelectedAssetId}
              onProjectChange={(project) =>
                onChange({ ...openProject, project, dirty: true, recovered: false })
              }
              onImport={(binId) => void importToLibrary(binId)}
              onAssetContext={openAssetContext}
            />
            <aside className="inspector-pane">
              <div className="pane-heading">
                <div>
                  <span>Inspector</span>
                  <strong>{selectedAsset?.displayName ?? openProject.project.meta.title}</strong>
                </div>
              </div>
              <dl className="details-grid">
                {selectedAsset ? (
                  <>
                    <dt>Kind</dt>
                    <dd>{selectedAsset.kind}</dd>
                    <dt>Relative</dt>
                    <dd>{selectedAsset.relativePath ?? '—'}</dd>
                    <dt>Absolute hint</dt>
                    <dd>{selectedAsset.absolutePathHint ?? '—'}</dd>
                    <dt>Checksum</dt>
                    <dd>{selectedAsset.sha256 ?? 'Not indexed'}</dd>
                    <dt>Keywords</dt>
                    <dd>{selectedAsset.keywords?.join(', ') || '—'}</dd>
                  </>
                ) : (
                  <>
                    <dt>Project path</dt>
                    <dd>{openProject.path}</dd>
                    <dt>Frame rate</dt>
                    <dd>
                      {openProject.project.meta.frameRate.numerator /
                        openProject.project.meta.frameRate.denominator}{' '}
                      fps
                    </dd>
                    <dt>Audio</dt>
                    <dd>{openProject.project.meta.sampleRate / 1000} kHz</dd>
                    <dt>Canvas</dt>
                    <dd>
                      {openProject.project.meta.canvas.width} ×{' '}
                      {openProject.project.meta.canvas.height}
                    </dd>
                  </>
                )}
              </dl>
            </aside>
          </section>
        )}
      </div>

      <div className="workspace-commandbar">
        <button type="button" onClick={onClose}>
          Close Project
        </button>
        <button
          type="button"
          onClick={() => onWorkspaceChange(workspace === 'playback' ? 'timeline' : 'playback')}
        >
          {workspace === 'playback' ? 'Open Timeline' : 'Open Playback'}
        </button>
        <span className="toolbar-spacer" />
        {message && <output>{message}</output>}
        <button
          type="button"
          disabled={
            busy ||
            openProject.dirty ||
            (!window.__TAURI_INTERNALS__ && openProject.project.assets.length > 0)
          }
          onClick={() => void exportPackage()}
        >
          Export Package
        </button>
        <button
          type="button"
          className="primary-button"
          disabled={busy || !openProject.dirty}
          onClick={() => void save()}
        >
          {busy ? 'Working…' : 'Save Project'}
        </button>
      </div>
      {nativeMediaDrag.active && (
        <div className="native-media-drop-overlay" aria-live="polite">
          <div
            className="native-media-drop-card"
            style={{ left: nativeMediaDrag.clientX, top: nativeMediaDrag.clientY }}
          >
            <span aria-hidden="true">+</span>
            <strong>{nativeMediaDrag.label}</strong>
            <small>Release to import audio or video</small>
          </div>
        </div>
      )}
      {audioSetupOpen && (
        <AudioSetupDialog
          projectSampleRate={openProject.project.meta.sampleRate}
          onClose={() => setAudioSetupOpen(false)}
          onMessage={(nextMessage) => setMessage(nextMessage)}
        />
      )}
      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </section>
  );
}
