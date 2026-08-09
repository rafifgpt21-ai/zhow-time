import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';

import { importProjectPackage } from '../../domain/projectPackage';
import {
  pickNewProjectPath,
  pickPackageImportDirectory,
  pickPackagePath,
  pickProjectPath,
} from '../../projects/projectPickers';
import type {
  OpenProject,
  ProjectRepository,
  RecentProject,
  RecoveryCandidate,
} from '../../projects/projectRepository';
import { NewProjectForm } from './NewProjectForm';

interface ProjectLauncherProps {
  repository: ProjectRepository;
  onOpen: (project: OpenProject) => void;
}

export function ProjectLauncher({ repository, onOpen }: ProjectLauncherProps) {
  const [recents, setRecents] = useState<RecentProject[]>([]);
  const [recoveries, setRecoveries] = useState<RecoveryCandidate[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [showNew, setShowNew] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const projectInput = useRef<HTMLInputElement>(null);
  const packageInput = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    const [recentProjects, recoveryCandidates] = await Promise.all([
      repository.listRecent(),
      repository.listRecoveries(),
    ]);
    setRecents(recentProjects);
    setRecoveries(recoveryCandidates);
    setSelectedPath((current) => current ?? recentProjects[0]?.path ?? null);
  }, [repository]);

  useEffect(() => {
    let active = true;
    void Promise.all([repository.listRecent(), repository.listRecoveries()])
      .then(([recentProjects, recoveryCandidates]) => {
        if (!active) {
          return;
        }
        setRecents(recentProjects);
        setRecoveries(recoveryCandidates);
        setSelectedPath(recentProjects[0]?.path ?? null);
      })
      .catch((refreshError: unknown) => {
        if (active) {
          setError(messageFrom(refreshError));
        }
      });
    return () => {
      active = false;
    };
  }, [repository]);

  const filteredRecents = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return query
      ? recents.filter(
          (recent) =>
            recent.title.toLocaleLowerCase().includes(query) ||
            recent.path.toLocaleLowerCase().includes(query),
        )
      : recents;
  }, [recents, search]);

  const selected = recents.find((recent) => recent.path === selectedPath) ?? null;
  const selectedRecovery = recoveries.find((recovery) => recovery.path === selectedPath) ?? null;

  const openPath = async (path: string) => {
    setBusy(true);
    setError(null);
    try {
      onOpen(await repository.open(path));
    } catch (openError) {
      setError(messageFrom(openError));
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const chooseProject = async () => {
    if (!window.__TAURI_INTERNALS__) {
      projectInput.current?.click();
      return;
    }
    const path = await pickProjectPath();
    if (path) {
      await openPath(path);
    }
  };

  const choosePackage = async () => {
    if (!window.__TAURI_INTERNALS__) {
      packageInput.current?.click();
      return;
    }

    const packagePath = await pickPackagePath();
    if (!packagePath) {
      return;
    }
    const destinationRoot = await pickPackageImportDirectory();
    if (!destinationRoot) {
      return;
    }

    setBusy(true);
    setError(null);
    try {
      onOpen(await repository.importPackage(packagePath, destinationRoot));
    } catch (importError) {
      setError(messageFrom(importError));
    } finally {
      setBusy(false);
      await refresh();
    }
  };

  const handleProjectFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onOpen(await repository.importSource(file.name, await file.text()));
    } catch (importError) {
      setError(messageFrom(importError));
    } finally {
      setBusy(false);
      event.target.value = '';
      await refresh();
    }
  };

  const handlePackageFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const imported = await importProjectPackage(new Uint8Array(await file.arrayBuffer()));
      const name = `${imported.project.meta.title}.zhow`;
      onOpen(await repository.importSource(name, JSON.stringify(imported.project)));
    } catch (importError) {
      setError(messageFrom(importError));
    } finally {
      setBusy(false);
      event.target.value = '';
      await refresh();
    }
  };

  return (
    <section className="launcher-workspace">
      <aside className="action-rail" aria-label="Project actions">
        <div className="rail-heading">PROJECT LIBRARIES</div>
        <button type="button" className="active project-library-button">
          <span>●</span>
          Local Library
        </button>
        <div className="rail-heading launcher-action-heading">ACTIONS</div>
        <button
          type="button"
          className={showNew ? 'active' : ''}
          onClick={() => {
            setShowNew(true);
            setError(null);
          }}
        >
          <span>＋</span>
          New Project
        </button>
        <button type="button" onClick={() => void chooseProject()}>
          <span>⌁</span>
          Open Project
        </button>
        <button type="button" onClick={() => void choosePackage()}>
          <span>⇩</span>
          Import Package
        </button>

        <input
          ref={projectInput}
          type="file"
          accept=".zhow,application/json"
          hidden
          onChange={(event) => void handleProjectFile(event)}
        />
        <input
          ref={packageInput}
          type="file"
          accept=".zhowpkg,application/zip"
          hidden
          onChange={(event) => void handlePackageFile(event)}
        />
      </aside>

      <section className="recent-pane">
        <div className="pane-toolbar">
          <strong>Project Manager</strong>
          <span>{filteredRecents.length}</span>
          <label className="search-field">
            <span aria-hidden="true">⌕</span>
            <input
              aria-label="Search recent projects"
              placeholder="Search name or path"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
              }}
            />
          </label>
          <button
            type="button"
            className={view === 'grid' ? 'active' : ''}
            aria-label="Project thumbnail view"
            onClick={() => setView('grid')}
          >
            ▦
          </button>
          <button
            type="button"
            className={view === 'list' ? 'active' : ''}
            aria-label="Project list view"
            onClick={() => setView('list')}
          >
            ☷
          </button>
        </div>

        <div className={`recent-table view-${view}`} role="table" aria-label="Recent projects">
          <div className="recent-table-head" role="row">
            <span role="columnheader" aria-label="Pinned" />
            <span role="columnheader">Name</span>
            <span role="columnheader">Modified</span>
            <span role="columnheader">Assets</span>
          </div>

          <div className="recent-table-body">
            {filteredRecents.map((recent) => (
              <button
                type="button"
                role="row"
                aria-selected={recent.path === selectedPath}
                className={`recent-row ${recent.path === selectedPath ? 'selected' : ''}`}
                key={recent.path}
                onClick={() => {
                  setSelectedPath(recent.path);
                  setShowNew(false);
                }}
                onDoubleClick={() => void openPath(recent.path)}
              >
                <span
                  role="cell"
                  className="pin-cell"
                  aria-label={recent.pinned ? 'Pinned' : 'Not pinned'}
                >
                  {recent.pinned ? '●' : '○'}
                </span>
                <span role="cell" className="project-name-cell">
                  <strong>{recent.title}</strong>
                  <small>{recent.path}</small>
                </span>
                <span role="cell">{formatRelativeTime(recent.lastModifiedAt)}</span>
                <span role="cell" className={recent.missingAssetCount > 0 ? 'warning-text' : ''}>
                  {recent.assetCount - recent.missingAssetCount}/{recent.assetCount}
                </span>
              </button>
            ))}

            {filteredRecents.length === 0 && (
              <div className="empty-table">
                <strong>No projects found</strong>
                <span>Create a project or open an existing `.zhow` file.</span>
              </div>
            )}
          </div>
        </div>
      </section>

      <aside className="details-pane">
        {showNew ? (
          <NewProjectForm
            busy={busy}
            error={error}
            onCancel={() => {
              setShowNew(false);
            }}
            onCreate={async (path, input) => {
              setBusy(true);
              setError(null);
              try {
                const destination = window.__TAURI_INTERNALS__
                  ? await pickNewProjectPath(input.title)
                  : path;
                if (destination) {
                  onOpen(await repository.create(destination, input));
                }
              } catch (createError) {
                setError(messageFrom(createError));
              } finally {
                setBusy(false);
                await refresh();
              }
            }}
          />
        ) : (
          <ProjectDetails
            project={selected}
            recovery={selectedRecovery}
            busy={busy}
            error={error}
            onOpen={() => selected && void openPath(selected.path)}
            onPin={async () => {
              if (selected) {
                await repository.togglePinned(selected.path);
                await refresh();
              }
            }}
            onRemove={async () => {
              if (selected) {
                await repository.removeRecent(selected.path);
                setSelectedPath(null);
                await refresh();
              }
            }}
            onRecover={async () => {
              if (selectedRecovery) {
                onOpen(await repository.recover(selectedRecovery.path));
              }
            }}
            onDiscardRecovery={async () => {
              if (selectedRecovery) {
                await repository.discardRecovery(selectedRecovery.path);
                await refresh();
              }
            }}
          />
        )}
      </aside>
    </section>
  );
}

interface ProjectDetailsProps {
  project: RecentProject | null;
  recovery: RecoveryCandidate | null;
  busy: boolean;
  error: string | null;
  onOpen: () => void;
  onPin: () => Promise<void>;
  onRemove: () => Promise<void>;
  onRecover: () => Promise<void>;
  onDiscardRecovery: () => Promise<void>;
}

function ProjectDetails({
  project,
  recovery,
  busy,
  error,
  onOpen,
  onPin,
  onRemove,
  onRecover,
  onDiscardRecovery,
}: ProjectDetailsProps) {
  if (!project) {
    return (
      <div className="details-empty">
        <strong>Project details</strong>
        <span>Select a recent project to inspect it.</span>
        {error && <p className="form-error">{error}</p>}
      </div>
    );
  }

  return (
    <>
      <div className="pane-heading">
        <div>
          <span>Selected project</span>
          <strong>{project.title}</strong>
        </div>
        <span className={project.available ? 'status-ok' : 'status-fault'}>
          {project.available ? 'Available' : 'Missing'}
        </span>
      </div>

      <dl className="details-grid">
        <dt>Location</dt>
        <dd title={project.path}>{project.path}</dd>
        <dt>Modified</dt>
        <dd>{new Date(project.lastModifiedAt).toLocaleString()}</dd>
        <dt>Schema</dt>
        <dd>Version {project.schemaVersion}</dd>
        <dt>Assets</dt>
        <dd>
          {project.assetCount - project.missingAssetCount} ready · {project.missingAssetCount}{' '}
          missing
        </dd>
      </dl>

      {recovery && (
        <section className="recovery-panel">
          <strong>Newer recovery data found</strong>
          <span>Autosaved {new Date(recovery.autosavedAt).toLocaleString()}</span>
          <div>
            <button type="button" className="primary-button" onClick={() => void onRecover()}>
              Recover
            </button>
            <button type="button" onClick={() => void onDiscardRecovery()}>
              Discard
            </button>
          </div>
        </section>
      )}

      {error && <p className="form-error">{error}</p>}

      <div className="details-actions">
        <button
          type="button"
          className="primary-button"
          disabled={busy || !project.available}
          onClick={onOpen}
        >
          Open Project
        </button>
        <button type="button" onClick={() => void onPin()}>
          {project.pinned ? 'Unpin' : 'Pin'}
        </button>
        <button type="button" onClick={() => void onRemove()}>
          Remove from list
        </button>
      </div>
    </>
  );
}

function formatRelativeTime(value: string): string {
  const elapsed = Date.now() - new Date(value).getTime();
  const minutes = Math.max(0, Math.floor(elapsed / 60_000));
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

function messageFrom(error: unknown): string {
  return error instanceof Error ? error.message : 'The operation could not be completed';
}
