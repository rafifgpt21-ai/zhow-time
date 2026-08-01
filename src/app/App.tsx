import { useEffect, useMemo, useState } from 'react';

import { ProjectLauncher } from '../components/launcher/ProjectLauncher';
import { ProjectWorkspace } from '../components/project/ProjectWorkspace';
import { AppTitleBar, type ProjectWorkspaceName } from '../components/window/AppTitleBar';
import { subscribeToEngine } from '../engine/engineClient';
import {
  createProjectRepository,
  type OpenProject,
  type ProjectRepository,
} from '../projects/projectRepository';
import { useEngineStore } from '../store/engineStore';

const WORKSPACE_STORAGE_KEY = 'zhowtime.workspace.v1';

function loadWorkspacePreference(): ProjectWorkspaceName {
  try {
    const stored = window.localStorage.getItem(WORKSPACE_STORAGE_KEY);
    return stored === 'timeline' || stored === 'assets' || stored === 'playback'
      ? stored
      : 'playback';
  } catch {
    return 'playback';
  }
}

export function App() {
  const repository = useMemo<ProjectRepository>(() => createProjectRepository(), []);
  const [openProject, setOpenProject] = useState<OpenProject | null>(null);
  const [workspace, setWorkspace] = useState<ProjectWorkspaceName>(loadWorkspacePreference);
  const connection = useEngineStore((state) => state.connection);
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

  useEffect(() => {
    const suppressEmptyBrowserMenu = (event: MouseEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener('contextmenu', suppressEmptyBrowserMenu);
    return () => window.removeEventListener('contextmenu', suppressEmptyBrowserMenu);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(WORKSPACE_STORAGE_KEY, workspace);
    } catch {
      // Workspace persistence is a convenience and must never block show operation.
    }
  }, [workspace]);

  useEffect(() => {
    if (!openProject) return undefined;
    const switchWorkspace = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      const requested =
        event.key === 'F5' || (event.ctrlKey && event.key === '1')
          ? 'playback'
          : event.key === 'F6' || (event.ctrlKey && event.key === '2')
            ? 'timeline'
            : event.key === 'F7' || (event.ctrlKey && event.key === '3')
              ? 'assets'
              : null;
      if (!requested) return;
      event.preventDefault();
      setWorkspace(requested);
    };
    window.addEventListener('keydown', switchWorkspace);
    return () => window.removeEventListener('keydown', switchWorkspace);
  }, [openProject]);

  return (
    <main className="app-frame">
      <AppTitleBar
        projectTitle={openProject?.project.meta.title ?? null}
        dirty={openProject?.dirty ?? false}
        workspace={workspace}
        assetCount={openProject?.project.assets.length ?? 0}
        connection={connection}
        playbackMode={snapshot?.playbackMode ?? null}
        outputsArmed={snapshot?.outputsArmed ?? false}
        readyDeviceCount={snapshot?.devices.filter((device) => device.online).length ?? 0}
        onWorkspaceChange={setWorkspace}
      />

      {openProject ? (
        <ProjectWorkspace
          openProject={openProject}
          repository={repository}
          workspace={workspace}
          onWorkspaceChange={setWorkspace}
          onChange={setOpenProject}
          onClose={() => {
            setOpenProject(null);
            setWorkspace('playback');
          }}
        />
      ) : (
        <ProjectLauncher repository={repository} onOpen={setOpenProject} />
      )}

      <footer className="status-strip">
        <span>ZhowTime 0.1.0 · {workspace.toUpperCase()}</span>
        <span className="status-spacer" />
        <span>
          {openProject
            ? `${openProject.project.eventGroups.reduce((total, group) => total + group.events.length, 0)} events · ${openProject.project.assets.length} assets`
            : 'Local project data'}
        </span>
        <span>
          {snapshot
            ? `Engine rev ${snapshot.revision} · Protocol v${snapshot.protocolVersion}`
            : 'No engine snapshot'}
        </span>
      </footer>
    </main>
  );
}
