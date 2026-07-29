import type { NewProjectInput, ZhowProject } from '../domain/project';
import {
  createProject,
  markProjectModified,
  parseProject,
  serializeProject,
  validateProject,
} from '../domain/project';

const RECENT_KEY = 'zhowtime.phase1.recents';
const PROJECTS_KEY = 'zhowtime.phase1.projects';
const RECOVERY_KEY = 'zhowtime.phase1.recovery';

export interface RecentProject {
  path: string;
  title: string;
  lastOpenedAt: string;
  lastModifiedAt: string;
  pinned: boolean;
  schemaVersion: number;
  assetCount: number;
  missingAssetCount: number;
  available: boolean;
}

export interface OpenProject {
  path: string;
  project: ZhowProject;
  dirty: boolean;
  recovered: boolean;
}

export interface RecoveryCandidate {
  path: string;
  title: string;
  autosavedAt: string;
  projectModifiedAt: string;
}

export interface ProjectRepository {
  listRecent(): Promise<RecentProject[]>;
  create(path: string, input: NewProjectInput): Promise<OpenProject>;
  importSource(path: string, source: string): Promise<OpenProject>;
  open(path: string): Promise<OpenProject>;
  save(openProject: OpenProject): Promise<OpenProject>;
  autosave(openProject: OpenProject): Promise<void>;
  listRecoveries(): Promise<RecoveryCandidate[]>;
  recover(path: string): Promise<OpenProject>;
  discardRecovery(path: string): Promise<void>;
  togglePinned(path: string): Promise<void>;
  removeRecent(path: string): Promise<void>;
  exportPackage(projectPath: string, outputPath: string): Promise<void>;
  importPackage(packagePath: string, destinationRoot: string): Promise<OpenProject>;
}

export class BrowserProjectRepository implements ProjectRepository {
  constructor(private readonly storage: Storage = window.localStorage) {}

  listRecent(): Promise<RecentProject[]> {
    return Promise.resolve(
      this.readRecents().sort((left, right) => {
        if (left.pinned !== right.pinned) {
          return left.pinned ? -1 : 1;
        }
        return right.lastOpenedAt.localeCompare(left.lastOpenedAt);
      }),
    );
  }

  create(path: string, input: NewProjectInput): Promise<OpenProject> {
    const project = createProject(input);
    return this.importSource(
      normalizeProjectPath(path, project.meta.title),
      serializeProject(project),
    );
  }

  importSource(path: string, source: string): Promise<OpenProject> {
    return Promise.resolve().then(() => {
      const project = parseProject(source);
      const projects = this.readProjectFiles();
      projects[path] = serializeProject(project);
      this.writeJson(PROJECTS_KEY, projects);
      this.touchRecent(path, project);
      return { path, project, dirty: false, recovered: false };
    });
  }

  open(path: string): Promise<OpenProject> {
    return Promise.resolve().then(() => {
      const source = this.readProjectFiles()[path];
      if (!source) {
        this.markUnavailable(path);
        throw new Error(`Project is not available at ${path}`);
      }
      const project = parseProject(source);
      this.touchRecent(path, project);
      return { path, project, dirty: false, recovered: false };
    });
  }

  save(openProject: OpenProject): Promise<OpenProject> {
    return Promise.resolve().then(() => {
      const project = markProjectModified(openProject.project);
      const issues = validateProject(project);
      if (issues.length > 0) {
        throw new Error(issues.map((issue) => `${issue.path}: ${issue.message}`).join('\n'));
      }

      const projects = this.readProjectFiles();
      projects[openProject.path] = serializeProject(project);
      this.writeJson(PROJECTS_KEY, projects);

      const recoveries = this.readRecoveries();
      delete recoveries[openProject.path];
      this.writeJson(RECOVERY_KEY, recoveries);
      this.touchRecent(openProject.path, project);

      return {
        path: openProject.path,
        project,
        dirty: false,
        recovered: false,
      };
    });
  }

  autosave(openProject: OpenProject): Promise<void> {
    const recoveries = this.readRecoveries();
    recoveries[openProject.path] = {
      source: serializeProject(openProject.project),
      autosavedAt: new Date().toISOString(),
    };
    this.writeJson(RECOVERY_KEY, recoveries);
    return Promise.resolve();
  }

  listRecoveries(): Promise<RecoveryCandidate[]> {
    return Promise.resolve(
      Object.entries(this.readRecoveries())
        .map(([path, recovery]) => {
          const project = parseProject(recovery.source);
          return {
            path,
            title: project.meta.title,
            autosavedAt: recovery.autosavedAt,
            projectModifiedAt: project.meta.modifiedAt,
          };
        })
        .sort((left, right) => right.autosavedAt.localeCompare(left.autosavedAt)),
    );
  }

  recover(path: string): Promise<OpenProject> {
    return Promise.resolve().then(() => {
      const recovery = this.readRecoveries()[path];
      if (!recovery) {
        throw new Error(`No recovery data exists for ${path}`);
      }
      return {
        path,
        project: parseProject(recovery.source),
        dirty: true,
        recovered: true,
      };
    });
  }

  discardRecovery(path: string): Promise<void> {
    const recoveries = this.readRecoveries();
    delete recoveries[path];
    this.writeJson(RECOVERY_KEY, recoveries);
    return Promise.resolve();
  }

  togglePinned(path: string): Promise<void> {
    const recents = this.readRecents();
    const recent = recents.find((item) => item.path === path);
    if (recent) {
      recent.pinned = !recent.pinned;
      this.writeJson(RECENT_KEY, recents);
    }
    return Promise.resolve();
  }

  removeRecent(path: string): Promise<void> {
    this.writeJson(
      RECENT_KEY,
      this.readRecents().filter((item) => item.path !== path),
    );
    return Promise.resolve();
  }

  exportPackage(): Promise<void> {
    return Promise.reject(new Error('Native package export is not available in browser preview'));
  }

  importPackage(): Promise<OpenProject> {
    return Promise.reject(new Error('Native package import is not available in browser preview'));
  }

  private touchRecent(path: string, project: ZhowProject): void {
    const recents = this.readRecents();
    const existing = recents.find((item) => item.path === path);
    const updated: RecentProject = {
      path,
      title: project.meta.title,
      lastOpenedAt: new Date().toISOString(),
      lastModifiedAt: project.meta.modifiedAt,
      pinned: existing?.pinned ?? false,
      schemaVersion: project.schemaVersion,
      assetCount: project.assets.length,
      missingAssetCount: project.assets.filter(
        (asset) => !asset.relativePath && !asset.absolutePathHint,
      ).length,
      available: true,
    };

    this.writeJson(
      RECENT_KEY,
      [updated, ...recents.filter((item) => item.path !== path)].slice(0, 50),
    );
  }

  private markUnavailable(path: string): void {
    const recents = this.readRecents();
    const recent = recents.find((item) => item.path === path);
    if (recent) {
      recent.available = false;
      this.writeJson(RECENT_KEY, recents);
    }
  }

  private readRecents(): RecentProject[] {
    return this.readJson<RecentProject[]>(RECENT_KEY, []);
  }

  private readProjectFiles(): Record<string, string> {
    return this.readJson<Record<string, string>>(PROJECTS_KEY, {});
  }

  private readRecoveries(): Record<string, { source: string; autosavedAt: string }> {
    return this.readJson<Record<string, { source: string; autosavedAt: string }>>(RECOVERY_KEY, {});
  }

  private readJson<T>(key: string, fallback: T): T {
    const source = this.storage.getItem(key);
    return source ? (JSON.parse(source) as T) : fallback;
  }

  private writeJson(key: string, value: unknown): void {
    this.storage.setItem(key, JSON.stringify(value));
  }
}

export class TauriProjectRepository implements ProjectRepository {
  async listRecent(): Promise<RecentProject[]> {
    return this.invoke('list_recent_projects');
  }

  async create(path: string, input: NewProjectInput): Promise<OpenProject> {
    return this.invoke('create_project', { path, input });
  }

  async importSource(path: string, source: string): Promise<OpenProject> {
    return this.invoke('import_project_source', { path, source });
  }

  async open(path: string): Promise<OpenProject> {
    return this.invoke('open_project', { path });
  }

  async save(openProject: OpenProject): Promise<OpenProject> {
    return this.invoke('save_project', { openProject });
  }

  async autosave(openProject: OpenProject): Promise<void> {
    return this.invoke('autosave_project', { openProject });
  }

  async listRecoveries(): Promise<RecoveryCandidate[]> {
    return this.invoke('list_project_recoveries');
  }

  async recover(path: string): Promise<OpenProject> {
    return this.invoke('recover_project', { path });
  }

  async discardRecovery(path: string): Promise<void> {
    return this.invoke('discard_project_recovery', { path });
  }

  async togglePinned(path: string): Promise<void> {
    return this.invoke('toggle_recent_project_pinned', { path });
  }

  async removeRecent(path: string): Promise<void> {
    return this.invoke('remove_recent_project', { path });
  }

  async exportPackage(projectPath: string, outputPath: string): Promise<void> {
    return this.invoke('export_project_package', { projectPath, outputPath });
  }

  async importPackage(packagePath: string, destinationRoot: string): Promise<OpenProject> {
    return this.invoke('import_project_package', { packagePath, destinationRoot });
  }

  private async invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<T>(command, args);
  }
}

export function createProjectRepository(): ProjectRepository {
  return window.__TAURI_INTERNALS__ ? new TauriProjectRepository() : new BrowserProjectRepository();
}

export function relinkAsset(project: ZhowProject, assetId: string, path: string): ZhowProject {
  const assets = project.assets.map((asset) =>
    asset.id === assetId
      ? {
          ...asset,
          absolutePathHint: path,
        }
      : asset,
  );
  return markProjectModified({ ...project, assets });
}

function normalizeProjectPath(path: string, title: string): string {
  const trimmed = path.trim() || `${title.trim() || 'Untitled Show'}.zhow`;
  return trimmed.toLowerCase().endsWith('.zhow') ? trimmed : `${trimmed}.zhow`;
}
