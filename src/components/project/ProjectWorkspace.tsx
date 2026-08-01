import { useEffect, useRef, useState } from 'react';

import { createProjectPackage } from '../../domain/projectPackage';
import { clearMediaVisualCache } from '../../media/mediaVisualCache';
import { configureAudio, loadAudioSettings, loadPlaybackPlan } from '../../engine/engineClient';
import { inspectMediaAsset, mediaInfoToAsset } from '../../projects/mediaImport';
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
import type { ProjectWorkspaceName } from '../window/AppTitleBar';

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

  const importToLibrary = async () => {
    setBusy(true);
    try {
      const paths = await pickMediaPaths();
      const imported = [];
      for (const path of paths) imported.push(mediaInfoToAsset(await inspectMediaAsset(path)));
      if (imported.length === 0) return;
      const existingPaths = new Set(
        openProject.project.assets
          .map((asset) => asset.absolutePathHint?.toLocaleLowerCase())
          .filter(Boolean),
      );
      const unique = imported.filter(
        (asset) => !existingPaths.has(asset.absolutePathHint?.toLocaleLowerCase()),
      );
      onChange({
        ...openProject,
        dirty: true,
        recovered: false,
        project: {
          ...openProject.project,
          assets: [...openProject.project.assets, ...unique],
        },
      });
      setSelectedAssetId(unique[0]?.id ?? selectedAssetId);
      setMessage(`Imported ${unique.length} new media asset(s)`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Media import failed');
    } finally {
      setBusy(false);
    }
  };

  const selectedAsset =
    openProject.project.assets.find((asset) => asset.id === selectedAssetId) ?? null;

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
            <section className="asset-pane">
              <div className="pane-toolbar">
                <strong>Assets</strong>
                <span>{openProject.project.assets.length}</span>
                <span className="toolbar-spacer" />
                <button type="button" onClick={() => void importToLibrary()} disabled={busy}>
                  + Import Media
                </button>
                <button type="button" onClick={() => void relink()} disabled={!selectedAssetId}>
                  Relink
                </button>
              </div>
              <div className="asset-table">
                <div className="asset-table-head">
                  <span>Name</span>
                  <span>Type</span>
                  <span>Size</span>
                  <span>Status</span>
                </div>
                {openProject.project.assets.map((asset) => {
                  const ready = Boolean(asset.relativePath || asset.absolutePathHint);
                  return (
                    <button
                      type="button"
                      key={asset.id}
                      className={asset.id === selectedAssetId ? 'asset-row selected' : 'asset-row'}
                      onClick={() => setSelectedAssetId(asset.id)}
                      onContextMenu={(pointer) => {
                        pointer.preventDefault();
                        pointer.stopPropagation();
                        setSelectedAssetId(asset.id);
                        const sourcePath = asset.absolutePathHint ?? asset.relativePath;
                        setContextMenu({
                          x: pointer.clientX,
                          y: pointer.clientY,
                          label: asset.displayName,
                          items: [
                            {
                              id: 'inspect',
                              label: 'Show in inspector',
                              onSelect: () => setSelectedAssetId(asset.id),
                            },
                            {
                              id: 'relink',
                              label: 'Relink media…',
                              onSelect: () => void relink(asset.id),
                            },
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
                                setMessage(
                                  'Media visual cache cleared; visible assets will rebuild',
                                );
                              },
                            },
                          ],
                        });
                      }}
                    >
                      <span>{asset.displayName}</span>
                      <span>{asset.kind}</span>
                      <span>{formatBytes(Number(asset.byteLength))}</span>
                      <span className={ready ? 'status-ok' : 'status-fault'}>
                        {ready ? 'Ready' : 'Missing'}
                      </span>
                    </button>
                  );
                })}
                {openProject.project.assets.length === 0 && (
                  <div className="empty-table compact-empty">
                    <strong>No assets</strong>
                    <span>Asset indexing is ready for imported media references.</span>
                  </div>
                )}
              </div>
            </section>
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

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${(value / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}
