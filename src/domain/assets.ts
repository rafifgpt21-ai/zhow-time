import type { AssetBin, ProjectAsset, ZhowProject } from './project';

export function createAssetBin(
  project: ZhowProject,
  name: string,
  parentId?: string,
  id = crypto.randomUUID(),
): ZhowProject {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('Bin name cannot be empty');
  if (trimmed.length > 200) throw new Error('Bin name is too long');
  if (parentId && !(project.assetBins ?? []).some((bin) => bin.id === parentId)) {
    throw new Error('Parent bin does not exist');
  }
  return {
    ...project,
    assetBins: [
      ...(project.assetBins ?? []),
      { id, name: trimmed, ...(parentId ? { parentId } : {}) },
    ],
  };
}

export function renameAssetBin(project: ZhowProject, binId: string, name: string): ZhowProject {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('Bin name cannot be empty');
  let found = false;
  const assetBins = (project.assetBins ?? []).map((bin) => {
    if (bin.id !== binId) return bin;
    found = true;
    return { ...bin, name: trimmed };
  });
  if (!found) throw new Error('Bin does not exist');
  return { ...project, assetBins };
}

export function deleteAssetBin(project: ZhowProject, binId: string): ZhowProject {
  const removed = (project.assetBins ?? []).find((bin) => bin.id === binId);
  if (!removed) return project;
  const assets = project.assets.map((asset) =>
    asset.binId === binId ? withBin(asset, removed.parentId) : asset,
  );
  const assetBins = (project.assetBins ?? [])
    .filter((bin) => bin.id !== binId)
    .map((bin) => (bin.parentId === binId ? withParent(bin, removed.parentId) : bin));
  return { ...project, assets, assetBins };
}

export function moveAssetToBin(project: ZhowProject, assetId: string, binId?: string): ZhowProject {
  if (binId && !(project.assetBins ?? []).some((bin) => bin.id === binId)) {
    throw new Error('Destination bin does not exist');
  }
  let found = false;
  const assets = project.assets.map((asset) => {
    if (asset.id !== assetId) return asset;
    found = true;
    return withBin(asset, binId);
  });
  if (!found) throw new Error('Asset does not exist');
  return { ...project, assets };
}

export function updateAssetMetadata(
  project: ZhowProject,
  assetId: string,
  patch: Pick<Partial<ProjectAsset>, 'displayName' | 'keywords'>,
): ZhowProject {
  let found = false;
  const assets = project.assets.map((asset) => {
    if (asset.id !== assetId) return asset;
    found = true;
    const displayName = patch.displayName?.trim();
    if (patch.displayName !== undefined && !displayName) {
      throw new Error('Asset name cannot be empty');
    }
    const keywords = patch.keywords?.map((keyword) => keyword.trim()).filter(Boolean);
    return {
      ...asset,
      ...(displayName ? { displayName } : {}),
      ...(keywords ? { keywords: Array.from(new Set(keywords)).slice(0, 100) } : {}),
    };
  });
  if (!found) throw new Error('Asset does not exist');
  return { ...project, assets };
}

export function descendantBinIds(bins: AssetBin[], binId: string): Set<string> {
  const result = new Set([binId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const bin of bins) {
      if (bin.parentId && result.has(bin.parentId) && !result.has(bin.id)) {
        result.add(bin.id);
        changed = true;
      }
    }
  }
  return result;
}

function withBin(asset: ProjectAsset, binId?: string): ProjectAsset {
  const next = { ...asset };
  if (binId) next.binId = binId;
  else delete next.binId;
  return next;
}

function withParent(bin: AssetBin, parentId?: string): AssetBin {
  const next = { ...bin };
  if (parentId) next.parentId = parentId;
  else delete next.parentId;
  return next;
}
