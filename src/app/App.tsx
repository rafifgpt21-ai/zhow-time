import { useEffect, useMemo, useState } from 'react';

import { ProjectLauncher } from '../components/launcher/ProjectLauncher';
import { ProjectWorkspace } from '../components/project/ProjectWorkspace';
import { subscribeToEngine } from '../engine/engineClient';
import {
  createProjectRepository,
  type OpenProject,
  type ProjectRepository,
} from '../projects/projectRepository';
import { useEngineStore } from '../store/engineStore';

export function App() {
  const repository = useMemo<ProjectRepository>(() => createProjectRepository(), []);
  const [openProject, setOpenProject] = useState<OpenProject | null>(null);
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

  return (
    <main className="app-frame">
      <header className="menu-strip">
        <div className="brand-lockup">
          <strong>ZhowTime</strong>
          <span>{openProject ? openProject.project.meta.title : 'Project Launcher'}</span>
        </div>

        <div className="menu-status">
          {openProject && (
            <span className={openProject.dirty ? 'save-dirty' : 'save-clean'}>
              {openProject.dirty ? 'Modified' : 'Saved'}
            </span>
          )}
          <span className={`engine-state engine-${connection}`}>
            <i aria-hidden="true" />
            Engine {connection}
          </span>
        </div>
      </header>

      <section className="transport-strip" aria-label="Engine transport summary">
        <strong>{snapshot?.transportState?.toUpperCase() ?? 'ENGINE'}</strong>
        <output>{snapshot ? snapshot.playbackMode.toUpperCase() : 'Engine starting'}</output>
        <span className="transport-spacer" />
        <span>{snapshot?.outputsArmed ? 'OUTPUTS ARMED' : 'OUTPUTS SAFE'}</span>
        <span>Protocol {snapshot ? `v${snapshot.protocolVersion}` : '—'}</span>
        <span>{snapshot?.devices.filter((device) => device.online).length ?? 0} devices ready</span>
      </section>

      {openProject ? (
        <ProjectWorkspace
          openProject={openProject}
          repository={repository}
          onChange={setOpenProject}
          onClose={() => {
            setOpenProject(null);
          }}
        />
      ) : (
        <ProjectLauncher repository={repository} onOpen={setOpenProject} />
      )}

      <footer className="status-strip">
        <span>ZhowTime 0.1.0 · Phase 2</span>
        <span className="status-spacer" />
        <span>
          {openProject
            ? `${openProject.project.eventGroups.reduce((total, group) => total + group.events.length, 0)} events · ${openProject.project.assets.length} assets`
            : 'Local project data'}
        </span>
        <span>{snapshot ? `Engine rev ${snapshot.revision}` : 'No engine snapshot'}</span>
      </footer>
    </main>
  );
}
