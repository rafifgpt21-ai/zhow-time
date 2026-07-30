export async function pickProjectPath(): Promise<string | null> {
  if (!window.__TAURI_INTERNALS__) {
    return null;
  }
  const { open } = await import('@tauri-apps/plugin-dialog');
  const result = await open({
    multiple: false,
    directory: false,
    filters: [{ name: 'ZhowTime project', extensions: ['zhow'] }],
  });
  return typeof result === 'string' ? result : null;
}

export async function pickPackagePath(): Promise<string | null> {
  if (!window.__TAURI_INTERNALS__) {
    return null;
  }
  const { open } = await import('@tauri-apps/plugin-dialog');
  const result = await open({
    multiple: false,
    directory: false,
    filters: [{ name: 'ZhowTime package', extensions: ['zhowpkg'] }],
  });
  return typeof result === 'string' ? result : null;
}

export async function pickPackageImportDirectory(): Promise<string | null> {
  if (!window.__TAURI_INTERNALS__) {
    return null;
  }
  const { open } = await import('@tauri-apps/plugin-dialog');
  const result = await open({
    multiple: false,
    directory: true,
    title: 'Choose package import location',
  });
  return typeof result === 'string' ? result : null;
}

export async function pickPackageExportPath(defaultName: string): Promise<string | null> {
  if (!window.__TAURI_INTERNALS__) {
    return null;
  }
  const { save } = await import('@tauri-apps/plugin-dialog');
  return save({
    defaultPath: `${sanitizeName(defaultName)}.zhowpkg`,
    filters: [{ name: 'ZhowTime package', extensions: ['zhowpkg'] }],
  });
}

export async function pickNewProjectPath(defaultName: string): Promise<string | null> {
  if (!window.__TAURI_INTERNALS__) {
    return null;
  }
  const { save } = await import('@tauri-apps/plugin-dialog');
  return save({
    defaultPath: `${sanitizeName(defaultName)}.zhow`,
    filters: [{ name: 'ZhowTime project', extensions: ['zhow'] }],
  });
}

export async function pickAssetPath(): Promise<string | null> {
  if (!window.__TAURI_INTERNALS__) {
    return null;
  }
  const { open } = await import('@tauri-apps/plugin-dialog');
  const result = await open({
    multiple: false,
    directory: false,
  });
  return typeof result === 'string' ? result : null;
}

export async function pickMediaPaths(): Promise<string[]> {
  if (!window.__TAURI_INTERNALS__) {
    return [];
  }
  const { open } = await import('@tauri-apps/plugin-dialog');
  const result = await open({
    multiple: true,
    directory: false,
    title: 'Import audio or video',
    filters: [
      {
        name: 'Audio and video',
        extensions: [
          'wav',
          'wave',
          'flac',
          'mp3',
          'aac',
          'm4a',
          'ogg',
          'oga',
          'opus',
          'aiff',
          'aif',
          'mp4',
          'mov',
          'mkv',
          'webm',
          'avi',
          'm4v',
          'mpeg',
          'mpg',
          'wmv',
        ],
      },
    ],
  });
  if (Array.isArray(result)) return result;
  return typeof result === 'string' ? [result] : [];
}

function sanitizeName(value: string): string {
  return value.replace(/[<>:"/\\|?*]/g, '_').trim() || 'Untitled Show';
}
