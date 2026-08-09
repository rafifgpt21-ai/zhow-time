import { useMemo, useState } from 'react';

import {
  createAssetBin,
  deleteAssetBin,
  descendantBinIds,
  moveAssetToBin,
  renameAssetBin,
} from '../../domain/assets';
import type { AssetBin, ProjectAsset, ZhowProject } from '../../domain/project';

export const MEDIA_POOL_ASSET_TYPE = 'application/x-zhowtime-asset';

type PoolFilter = 'all' | 'audio' | 'video' | 'missing' | 'unused' | `bin:${string}`;

export function MediaPool({
  project,
  selectedAssetId,
  compact = false,
  busy = false,
  onSelectAsset,
  onProjectChange,
  onImport,
  onAssetContext,
}: {
  project: ZhowProject;
  selectedAssetId: string | null;
  compact?: boolean;
  busy?: boolean;
  onSelectAsset: (assetId: string) => void;
  onProjectChange: (project: ZhowProject) => void;
  onImport: (binId?: string) => void;
  onAssetContext?: (pointer: React.MouseEvent, asset: ProjectAsset) => void;
}) {
  const [filter, setFilter] = useState<PoolFilter>('all');
  const [search, setSearch] = useState('');
  const [view, setView] = useState<'list' | 'grid'>(compact ? 'list' : 'grid');
  const [sort, setSort] = useState<'name' | 'type' | 'used'>('name');
  const [editingBin, setEditingBin] = useState<{ id?: string; name: string } | null>(null);
  const bins = useMemo(() => project.assetBins ?? [], [project.assetBins]);
  const selectedBinId = filter.startsWith('bin:') ? filter.slice(4) : undefined;
  const usage = useMemo(() => assetUsage(project), [project]);
  const visibleAssets = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    const includedBins = selectedBinId ? descendantBinIds(bins, selectedBinId) : null;
    return project.assets
      .filter((asset) => {
        if (filter === 'audio' && asset.kind !== 'audio') return false;
        if (filter === 'video' && asset.kind !== 'video') return false;
        if (filter === 'missing' && (asset.absolutePathHint || asset.relativePath)) return false;
        if (filter === 'unused' && (usage.get(asset.id) ?? 0) > 0) return false;
        if (includedBins && (!asset.binId || !includedBins.has(asset.binId))) return false;
        return (
          !query ||
          asset.displayName.toLocaleLowerCase().includes(query) ||
          asset.keywords?.some((keyword) => keyword.toLocaleLowerCase().includes(query))
        );
      })
      .sort((left, right) => {
        if (sort === 'type') return left.kind.localeCompare(right.kind) || nameSort(left, right);
        if (sort === 'used')
          return (usage.get(right.id) ?? 0) - (usage.get(left.id) ?? 0) || nameSort(left, right);
        return nameSort(left, right);
      });
  }, [bins, filter, project.assets, search, selectedBinId, sort, usage]);

  const commitBinName = () => {
    if (!editingBin) return;
    try {
      onProjectChange(
        editingBin.id
          ? renameAssetBin(project, editingBin.id, editingBin.name)
          : createAssetBin(project, editingBin.name, selectedBinId),
      );
      setEditingBin(null);
    } catch {
      // Keep the inline editor open so the user can correct the value.
    }
  };

  const renderBin = (bin: AssetBin, depth: number): React.ReactNode => {
    const children = bins.filter((candidate) => candidate.parentId === bin.id);
    const active = selectedBinId === bin.id;
    return (
      <div className="media-bin-branch" key={bin.id}>
        <button
          type="button"
          className={active ? 'active' : ''}
          style={{ paddingLeft: `${10 + depth * 12}px` }}
          onClick={() => setFilter(`bin:${bin.id}`)}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes(MEDIA_POOL_ASSET_TYPE)) event.preventDefault();
          }}
          onDrop={(event) => {
            const assetId = event.dataTransfer.getData(MEDIA_POOL_ASSET_TYPE);
            if (!assetId) return;
            event.preventDefault();
            onProjectChange(moveAssetToBin(project, assetId, bin.id));
            setFilter(`bin:${bin.id}`);
          }}
        >
          <span aria-hidden="true">▸</span>
          <span>{bin.name}</span>
          <small>{project.assets.filter((asset) => asset.binId === bin.id).length}</small>
        </button>
        {children.map((child) => renderBin(child, depth + 1))}
      </div>
    );
  };

  return (
    <section
      className={`media-pool${compact ? ' compact' : ''}`}
      aria-label="Media Pool"
      data-media-drop-zone
      data-media-drop-label="Import to Media Pool"
    >
      <header className="media-pool-toolbar">
        <strong>MEDIA POOL</strong>
        <span>{visibleAssets.length}</span>
        <span className="toolbar-spacer" />
        <button type="button" onClick={() => setEditingBin({ name: 'New Bin' })}>
          + BIN
        </button>
        <button type="button" disabled={busy} onClick={() => onImport(selectedBinId)}>
          + MEDIA
        </button>
      </header>
      <div className="media-pool-body">
        <aside className="media-bin-list" aria-label="Media bins">
          <span>PROJECT</span>
          <button
            type="button"
            className={filter === 'all' ? 'active' : ''}
            onClick={() => setFilter('all')}
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes(MEDIA_POOL_ASSET_TYPE)) event.preventDefault();
            }}
            onDrop={(event) => {
              const assetId = event.dataTransfer.getData(MEDIA_POOL_ASSET_TYPE);
              if (assetId) onProjectChange(moveAssetToBin(project, assetId));
            }}
          >
            <span aria-hidden="true">⌂</span>
            <span>Master</span>
            <small>{project.assets.length}</small>
          </button>
          {bins.filter((bin) => !bin.parentId).map((bin) => renderBin(bin, 0))}
          {editingBin && (
            <form
              className="media-bin-editor"
              onSubmit={(event) => {
                event.preventDefault();
                commitBinName();
              }}
            >
              <input
                aria-label="Asset bin name"
                autoFocus
                maxLength={200}
                value={editingBin.name}
                onBlur={commitBinName}
                onChange={(event) => setEditingBin({ ...editingBin, name: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setEditingBin(null);
                }}
              />
            </form>
          )}
          <span>SMART BINS</span>
          {(
            [
              ['audio', 'Audio', project.assets.filter((asset) => asset.kind === 'audio').length],
              ['video', 'Video', project.assets.filter((asset) => asset.kind === 'video').length],
              [
                'missing',
                'Missing',
                project.assets.filter((asset) => !asset.absolutePathHint && !asset.relativePath)
                  .length,
              ],
              [
                'unused',
                'Unused',
                project.assets.filter((asset) => (usage.get(asset.id) ?? 0) === 0).length,
              ],
            ] as const
          ).map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              className={filter === id ? 'active' : ''}
              onClick={() => setFilter(id)}
            >
              <span aria-hidden="true">◇</span>
              <span>{label}</span>
              <small>{count}</small>
            </button>
          ))}
          {selectedBinId && (
            <div className="media-bin-actions">
              <button
                type="button"
                onClick={() => {
                  const bin = bins.find((candidate) => candidate.id === selectedBinId);
                  if (bin) setEditingBin({ id: bin.id, name: bin.name });
                }}
              >
                RENAME
              </button>
              <button
                type="button"
                onClick={() => {
                  onProjectChange(deleteAssetBin(project, selectedBinId));
                  setFilter('all');
                }}
              >
                DELETE
              </button>
            </div>
          )}
        </aside>
        <div className="media-pool-content">
          <div className="media-pool-filterbar">
            <input
              aria-label="Search Media Pool"
              placeholder="Search clips or keywords"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <select
              aria-label="Sort Media Pool"
              value={sort}
              onChange={(event) => setSort(event.target.value as typeof sort)}
            >
              <option value="name">Name</option>
              <option value="type">Type</option>
              <option value="used">Usage</option>
            </select>
            <button
              type="button"
              className={view === 'list' ? 'active' : ''}
              aria-label="Media Pool list view"
              onClick={() => setView('list')}
            >
              ☷
            </button>
            <button
              type="button"
              className={view === 'grid' ? 'active' : ''}
              aria-label="Media Pool grid view"
              onClick={() => setView('grid')}
            >
              ▦
            </button>
          </div>
          <div className={`media-pool-items ${view}`} role="list" aria-label="Media Pool clips">
            {visibleAssets.map((asset) => (
              <button
                type="button"
                role="listitem"
                draggable={asset.kind === 'audio' || asset.kind === 'video'}
                className={
                  selectedAssetId === asset.id ? 'media-pool-item selected' : 'media-pool-item'
                }
                key={asset.id}
                onClick={() => onSelectAsset(asset.id)}
                onContextMenu={(event) => onAssetContext?.(event, asset)}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = 'copyMove';
                  event.dataTransfer.setData(MEDIA_POOL_ASSET_TYPE, asset.id);
                  event.dataTransfer.setData('text/plain', asset.displayName);
                  onSelectAsset(asset.id);
                }}
              >
                <span className={`media-pool-icon kind-${asset.kind}`}>
                  {asset.kind === 'audio' ? '≈' : asset.kind === 'video' ? '▶' : '◆'}
                </span>
                <span className="media-pool-item-name">
                  <strong>{asset.displayName}</strong>
                  <small>
                    {asset.kind.toUpperCase()} · {usage.get(asset.id) ?? 0} use
                  </small>
                </span>
                <span
                  className={
                    asset.absolutePathHint || asset.relativePath ? 'status-ok' : 'status-fault'
                  }
                >
                  {asset.absolutePathHint || asset.relativePath ? 'READY' : 'MISSING'}
                </span>
              </button>
            ))}
            {visibleAssets.length === 0 && (
              <div className="media-pool-empty">
                <strong>No clips</strong>
                <span>Asset indexing is ready for imported media references.</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function assetUsage(project: ZhowProject): Map<string, number> {
  const usage = new Map<string, number>();
  for (const event of project.eventGroups.flatMap((group) => group.events)) {
    for (const track of event.tracks) {
      for (const clip of track.clips ?? [])
        usage.set(clip.assetId, (usage.get(clip.assetId) ?? 0) + 1);
    }
  }
  return usage;
}

function nameSort(left: ProjectAsset, right: ProjectAsset): number {
  return left.displayName.localeCompare(right.displayName, undefined, { numeric: true });
}
