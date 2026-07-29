import { useEffect, useState } from 'react';

import { createProjectPackage } from '../../domain/projectPackage';
import { pickAssetPath, pickPackageExportPath } from '../../projects/projectPickers';
import {
  relinkAsset,
  type OpenProject,
  type ProjectRepository,
} from '../../projects/projectRepository';
import { PlaybackWorkspace } from '../playback/PlaybackWorkspace';

interface ProjectWorkspaceProps {
  openProject: OpenProject;
  repository: ProjectRepository;
  onChange: (project: OpenProject) => void;
  onClose: () => void;
}

export function ProjectWorkspace({
  openProject,
  repository,
  onChange,
  onClose,
}: ProjectWorkspaceProps) {
  const [workspace, setWorkspace] = useState<'playback' | 'assets'>('playback');
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(
    openProject.project.assets[0]?.id ?? null,
  );
  const [message, setMessage] = useState<string | null>(
    openProject.recovered ? 'Recovered autosave is open. Save to replace the project.' : null,
  );
  const [busy, setBusy] = useState(false);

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

  const relink = async () => {
    if (!selectedAssetId) return;
    const asset = openProject.project.assets.find((candidate) => candidate.id === selectedAssetId);
    if (!asset) return;
    const path = window.__TAURI_INTERNALS__
      ? await pickAssetPath()
      : window.prompt(`New path for ${asset.displayName}`, asset.absolutePathHint ?? '');
    if (!path) return;
    onChange({
      ...openProject,
      dirty: true,
      project: relinkAsset(openProject.project, selectedAssetId, path),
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

  const selectedAsset =
    openProject.project.assets.find((asset) => asset.id === selectedAssetId) ?? null;

  return (
    <section className="project-workspace">
      <nav className="workspace-tabs" aria-label="Project workspaces">
        <button
          type="button"
          className={workspace === 'playback' ? 'active' : ''}
          onClick={() => setWorkspace('playback')}
        >
          PLAYBACK
        </button>
        <button
          type="button"
          className={workspace === 'assets' ? 'active' : ''}
          onClick={() => setWorkspace('assets')}
        >
          ASSETS <span>{openProject.project.assets.length}</span>
        </button>
        <span className="toolbar-spacer" />
        <span>Phase 3 · real audio / simulated video + DMX</span>
      </nav>

      <div className="workspace-content">
        {workspace === 'playback' ? (
          <PlaybackWorkspace
            project={openProject.project}
            projectPath={openProject.path}
            onMessage={setMessage}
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
    </section>
  );
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${(value / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}
