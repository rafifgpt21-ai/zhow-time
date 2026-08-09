import type { ProjectAsset } from '../domain/project';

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
