import type { ProjectAsset, ZhowProject } from '../domain/project';

export interface MediaImportInfo {
  canonicalPath: string;
  displayName: string;
  kind: 'audio' | 'video';
  byteLength: string;
  durationTick: string | null;
  detail: string;
}

export async function inspectMediaAsset(path: string): Promise<MediaImportInfo> {
  if (!window.__TAURI_INTERNALS__) {
    throw new Error('Native media import is available in the desktop app');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<MediaImportInfo>('inspect_media_asset', { path });
}

export function mediaInfoToAsset(info: MediaImportInfo, id = crypto.randomUUID()): ProjectAsset {
  return {
    id,
    kind: info.kind,
    displayName: info.displayName,
    ...(info.durationTick ? { durationTick: info.durationTick } : {}),
    absolutePathHint: info.canonicalPath,
    byteLength: info.byteLength,
  };
}

export async function importMediaPaths(
  project: ZhowProject,
  paths: string[],
  binId?: string,
): Promise<{ project: ZhowProject; imported: ProjectAsset[]; skipped: number; failed: number }> {
  const knownPaths = new Set(
    project.assets
      .map((asset) => asset.absolutePathHint?.toLocaleLowerCase())
      .filter((path): path is string => Boolean(path)),
  );
  const imported: ProjectAsset[] = [];
  let skipped = 0;
  let failed = 0;

  for (const path of paths) {
    try {
      const info = await inspectMediaAsset(path);
      const canonical = info.canonicalPath.toLocaleLowerCase();
      if (knownPaths.has(canonical)) {
        skipped += 1;
        continue;
      }
      knownPaths.add(canonical);
      imported.push({ ...mediaInfoToAsset(info), ...(binId ? { binId } : {}) });
    } catch {
      failed += 1;
    }
  }

  return {
    project:
      imported.length > 0 ? { ...project, assets: [...project.assets, ...imported] } : project,
    imported,
    skipped,
    failed,
  };
}
