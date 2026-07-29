import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

import { parseProject, serializeProject, type ProjectAsset, type ZhowProject } from './project';

const PACKAGE_FORMAT_VERSION = 1;
const MAX_PACKAGE_BYTES = 512 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_PACKAGE_FILES = 10_000;

interface PackageManifest {
  formatVersion: number;
  projectId: string;
  createdAt?: string;
  files: Array<{
    path: string;
    byteLength: string;
    sha256: string;
  }>;
}

export interface ImportedProjectPackage {
  project: ZhowProject;
  assets: Map<string, Uint8Array>;
}

export async function createProjectPackage(
  project: ZhowProject,
  assetContents: ReadonlyMap<string, Uint8Array>,
  now = new Date(),
): Promise<Uint8Array> {
  const entries: Record<string, Uint8Array> = {
    'manifest.zhow': strToU8(serializeProject(project)),
  };

  for (const asset of project.assets) {
    const contents = assetContents.get(asset.id);
    if (!contents) {
      throw new Error(`Asset ${asset.displayName} is missing from the package input`);
    }
    entries[assetPackagePath(asset)] = contents;
  }

  const fileRecords = await Promise.all(
    Object.entries(entries).map(async ([path, contents]) => ({
      path,
      byteLength: contents.byteLength.toString(),
      sha256: await sha256(contents),
    })),
  );

  const packageManifest: PackageManifest = {
    formatVersion: PACKAGE_FORMAT_VERSION,
    projectId: project.projectId,
    createdAt: now.toISOString(),
    files: fileRecords,
  };

  entries['package-manifest.json'] = strToU8(`${JSON.stringify(packageManifest, null, 2)}\n`);
  entries['checksums.sha256'] = strToU8(
    `${fileRecords.map((file) => `${file.sha256}  ${file.path}`).join('\n')}\n`,
  );

  return zipSync(entries, { level: 6 });
}

export async function importProjectPackage(bytes: Uint8Array): Promise<ImportedProjectPackage> {
  if (bytes.byteLength > MAX_PACKAGE_BYTES) {
    throw new Error('Package exceeds the compressed size limit');
  }

  const entries = unzipSync(bytes);
  const paths = Object.keys(entries);
  if (paths.length > MAX_PACKAGE_FILES) {
    throw new Error('Package contains too many files');
  }

  let expandedBytes = 0;
  for (const [path, contents] of Object.entries(entries)) {
    assertSafePackagePath(path);
    expandedBytes += contents.byteLength;
    if (expandedBytes > MAX_EXPANDED_BYTES) {
      throw new Error('Package exceeds the expanded size limit');
    }
  }

  const manifestBytes = entries['manifest.zhow'];
  const packageManifestBytes = entries['package-manifest.json'];
  if (!manifestBytes || !packageManifestBytes) {
    throw new Error('Package does not contain required manifests');
  }

  const packageManifest = parsePackageManifest(strFromU8(packageManifestBytes));
  if (packageManifest.formatVersion !== PACKAGE_FORMAT_VERSION) {
    throw new Error(`Unsupported package format ${packageManifest.formatVersion}`);
  }

  const declaredPaths = new Set<string>();
  for (const file of packageManifest.files) {
    assertSafePackagePath(file.path);
    if (declaredPaths.has(file.path)) {
      throw new Error(`Package manifest declares ${file.path} more than once`);
    }
    declaredPaths.add(file.path);
    const contents = entries[file.path];
    if (!contents) {
      throw new Error(`Package entry ${file.path} is missing`);
    }
    if (contents.byteLength.toString() !== file.byteLength) {
      throw new Error(`Package entry ${file.path} has an invalid size`);
    }
    if ((await sha256(contents)) !== file.sha256) {
      throw new Error(`Package entry ${file.path} failed checksum verification`);
    }
  }

  const project = parseProject(strFromU8(manifestBytes));
  if (project.projectId !== packageManifest.projectId) {
    throw new Error('Project and package identifiers do not match');
  }

  const assets = new Map<string, Uint8Array>();
  for (const asset of project.assets) {
    const path = assetPackagePath(asset);
    const contents = entries[path];
    if (!contents) {
      throw new Error(`Packaged asset ${asset.displayName} is missing`);
    }
    assets.set(asset.id, contents);
  }

  return { project, assets };
}

function assetPackagePath(asset: ProjectAsset): string {
  return `assets/${asset.id}/${sanitizeFileName(asset.displayName)}`;
}

function sanitizeFileName(value: string): string {
  const withoutControls = Array.from(value, (character) =>
    /\p{Cc}/u.test(character) ? '_' : character,
  ).join('');
  const sanitized = Array.from(withoutControls.replace(/[<>:"/\\|?*]/g, '_').replace(/[. ]+$/g, ''))
    .slice(0, 160)
    .join('');
  return sanitized || 'asset';
}

function assertSafePackagePath(path: string): void {
  if (
    path.length === 0 ||
    path.includes('\0') ||
    path.startsWith('/') ||
    path.startsWith('\\') ||
    /^[a-zA-Z]:/.test(path) ||
    path.split(/[\\/]/).some((segment) => segment === '..')
  ) {
    throw new Error(`Unsafe package path: ${path}`);
  }
}

function parsePackageManifest(source: string): PackageManifest {
  const value: unknown = JSON.parse(source);
  if (typeof value !== 'object' || value === null) {
    throw new Error('Package manifest has an invalid structure');
  }

  const manifest = value as Record<string, unknown>;
  const { formatVersion, projectId, files: rawFiles } = manifest;
  if (
    typeof formatVersion !== 'number' ||
    typeof projectId !== 'string' ||
    !Array.isArray(rawFiles)
  ) {
    throw new Error('Package manifest has an invalid structure');
  }

  const files: PackageManifest['files'] = [];
  for (const value of rawFiles as unknown[]) {
    if (typeof value !== 'object' || value === null) {
      throw new Error('Package manifest contains an invalid file record');
    }
    const file = value as Record<string, unknown>;
    const { path, byteLength, sha256: checksum } = file;
    if (
      typeof path !== 'string' ||
      typeof byteLength !== 'string' ||
      !/^[0-9]{1,20}$/.test(byteLength) ||
      typeof checksum !== 'string' ||
      !/^[a-f0-9]{64}$/.test(checksum)
    ) {
      throw new Error('Package manifest contains an invalid file record');
    }
    files.push({ path, byteLength, sha256: checksum });
  }

  return { formatVersion, projectId, files };
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
