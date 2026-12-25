/**
 * Unified Material Library Panel (Materials / Assets):
 * Left sidebar: folder tree + category & tag filters (with create/delete custom folder).
 * Right grid: searchable thumbnail cards (images, textures, material brushes, gradients, 3D models/poses, panoramas).
 * Supports double-click / button / drag-to-canvas apply and one-click registration of current layer, brush, or 3D pose.
 */
import { pickable } from '../utils/webApp';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Brush,
  Folder,
  FolderPlus,
  Grid2x2,
  Image as ImageIcon,
  Layers,
  Palette,
  PersonStanding,
  Plus,
  Search,
  Sparkles,
  Sun,
  Tag,
  Trash2,
  Upload,
} from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import {
  MATERIAL_DRAG_MIME,
  filterMaterialItems,
  materialLibraryStore,
  useMaterialLibrary,
  type MaterialCategory,
  type MaterialItem,
} from '../services/materialLibrary';
import { MODEL_MAX_BYTES, putModel } from '../engine/reference3d/scene3dStore';

interface Props {
  onApplyMaterial: (item: MaterialItem) => Promise<void> | void;
  onRegisterCurrentLayer?: () => Promise<void> | void;
  onRegisterCurrentBrush?: () => Promise<void> | void;
  onRegisterCurrent3DPose?: () => Promise<void> | void;
}

const CATEGORY_ICON: Record<MaterialCategory, React.ReactNode> = {
  image: <ImageIcon className="h-3 w-3" />,
  texture: <Layers className="h-3 w-3" />,
  brush: <Brush className="h-3 w-3" />,
  gradient: <Palette className="h-3 w-3" />,
  model3d: <Box className="h-3 w-3" />,
  pose3d: <PersonStanding className="h-3 w-3" />,
  panorama: <Sun className="h-3 w-3" />,
};

export function MaterialLibraryPanel({
  onApplyMaterial,
  onRegisterCurrentLayer,
  onRegisterCurrentBrush,
  onRegisterCurrent3DPose,
}: Props) {
  const { t } = useI18n();
  const ml = t.materials;
  const { folders, items, allTags } = useMaterialLibrary();

  const [selectedFolderId, setSelectedFolderId] = useState<string>('all');
  const [selectedCategory, setSelectedCategory] = useState<MaterialCategory | 'all'>('all');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [compactGrid, setCompactGrid] = useState(false);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [tagDraft, setTagDraft] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(
    () =>
      filterMaterialItems(items, folders, {
        folderId: selectedFolderId,
        category: selectedCategory,
        tags: selectedTags,
        search,
      }),
    [items, folders, selectedFolderId, selectedCategory, selectedTags, search],
  );

  const selectedItem = useMemo(
    () => filtered.find((i) => i.id === selectedItemId) ?? items.find((i) => i.id === selectedItemId) ?? null,
    [filtered, items, selectedItemId],
  );
  // The bar for the picked item takes room from the list: opened at once, it would lie under the second click of a double click
  const hasSelection = Boolean(selectedItem), [barOpen, setBarOpen] = useState(false);
  useEffect(() => {
    if (!hasSelection) return setBarOpen(false);
    const timer = setTimeout(() => setBarOpen(true), 300);
    return () => clearTimeout(timer);
  }, [hasSelection]);

  const toggleTag = (tag: string) => {
    setSelectedTags((prev) => (prev.includes(tag) ? prev.filter((x) => x !== tag) : [...prev, tag]));
  };

  const folderLabel = (id: string, fallback: string) => {
    switch (id) {
      case 'all': return ml.folderAll;
      case 'cat_image': return ml.folderImages;
      case 'cat_texture': return ml.folderTextures;
      case 'cat_brush': return ml.folderBrushes;
      case 'cat_gradient': return ml.folderGradients;
      case 'cat_3d': return ml.folder3D;
      case 'cat_panorama': return ml.folderPanoramas;
      case 'user_custom': return ml.folderMyMaterials;
      default: return fallback;
    }
  };

  const categoryLabel = (c: MaterialCategory) => {
    switch (c) {
      case 'image': return ml.catImage;
      case 'texture': return ml.catTexture;
      case 'brush': return ml.catBrush;
      case 'gradient': return ml.catGradient;
      case 'model3d': return ml.cat3DModel;
      case 'pose3d': return ml.cat3DPose;
      case 'panorama': return ml.catPanorama;
    }
  };

  const handleCreateFolder = () => {
    const trimmed = newFolderName.trim();
    if (!trimmed) {
      setCreatingFolder(false);
      return;
    }
    const created = materialLibraryStore.addFolder(trimmed, 'user_custom');
    setSelectedFolderId(created.id);
    setNewFolderName('');
    setCreatingFolder(false);
  };

  const handleImportFiles = async (files: FileList | null) => {
    if (!files || !files.length) return;
    const targetFolder = selectedFolderId === 'all' || selectedFolderId.startsWith('cat_') ? 'user_custom' : selectedFolderId;
    let importedCount = 0;
    for (const file of Array.from(files)) {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.glb') || lower.endsWith('.gltf') || lower.endsWith('.obj')) {
        if (file.size > MODEL_MAX_BYTES) {
          setNotice(ml.fileTooLarge);
          continue;
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const format = lower.endsWith('.obj') ? 'obj' : lower.endsWith('.gltf') ? 'gltf' : 'glb';
        const stored = await putModel(bytes, format, file.name);
        const hash = stored.hash;
        const thumb = `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#18181b"/><polygon points="48,18 76,34 76,66 48,82 20,66 20,34" fill="#312e81" stroke="#818cf8" stroke-width="2.5"/><text x="48" y="54" text-anchor="middle" fill="#e0e7ff" font-size="14" font-family="sans-serif">${format.toUpperCase()}</text></svg>`)}`;
        materialLibraryStore.addItem({
          name: file.name.replace(/\.[^.]+$/, ''),
          category: 'model3d',
          folderId: targetFolder,
          tags: ['3D', format.toUpperCase()],
          thumbnail: thumb,
          payload: { kind: 'model3d', modelHash: hash, modelFormat: format },
        });
        importedCount += 1;
      } else if (file.type.startsWith('image/')) {
        const dataUrl = await new Promise<string | null>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(file);
        });
        if (!dataUrl) continue;
        const isEnv = lower.includes('hdri') || lower.includes('env') || lower.includes('pano') || selectedFolderId === 'cat_panorama';
        materialLibraryStore.addItem({
          name: file.name.replace(/\.[^.]+$/, ''),
          category: isEnv ? 'panorama' : 'image',
          folderId: targetFolder,
          tags: isEnv ? [ml.catPanorama] : [ml.catImage],
          thumbnail: dataUrl,
          payload: isEnv ? { kind: 'panorama', imageDataUrl: dataUrl } : { kind: 'image', dataUrl },
        });
        importedCount += 1;
      }
    }
    if (importedCount > 0 && await materialLibraryStore.settled()) {
      setNotice(ml.importedNotice.replace('{count}', String(importedCount)));
      window.setTimeout(() => setNotice(null), 2600);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-neutral-950/60 text-[11px] text-neutral-200" data-testid="materials-panel">
      {/* Top search & quick register bar */}
      <div className="flex flex-wrap items-center gap-1 border-b border-neutral-800 p-1.5">
        <div className="relative min-w-[110px] flex-1">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-500" />
          <input
            type="text"
            value={search}
            data-testid="materials-search-input"
            onChange={(e) => setSearch(e.target.value)}
            placeholder={ml.searchPlaceholder}
            className="h-7 w-full rounded border border-neutral-800 bg-neutral-900 pl-7 pr-2 text-[11px] text-neutral-100 placeholder:text-neutral-500 focus:border-indigo-500 focus:outline-none"
          />
        </div>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          title={ml.importHint}
          data-testid="materials-import-btn"
          className="flex h-7 items-center gap-1 rounded border border-neutral-700 bg-neutral-800/90 px-2 text-[11px] text-neutral-200 hover:bg-neutral-700"
        >
          <Upload className="h-3.5 w-3.5" />
          <span>{ml.importBtn}</span>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={pickable('image/*,.glb,.gltf,.obj')}
          className="hidden"
          onChange={(e) => { void handleImportFiles(e.target.files); e.target.value = ''; }}
        />
        <button
          type="button"
          onClick={() => setCompactGrid((v) => !v)}
          title={ml.toggleGridSize}
          className="flex h-7 w-7 items-center justify-center rounded border border-neutral-800 bg-neutral-900 text-neutral-400 hover:text-white"
        >
          <Grid2x2 className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Quick register current canvas items */}
      <div className="flex flex-wrap items-center gap-1 border-b border-neutral-800/80 bg-neutral-900/40 px-1.5 py-1">
        <span className="text-[10px] text-neutral-500">{ml.registerCurrent}:</span>
        {onRegisterCurrentLayer && (
          <button
            type="button"
            onClick={() => void onRegisterCurrentLayer()}
            className="flex items-center gap-1 rounded border border-neutral-800 bg-neutral-900 px-1.5 py-0.5 text-[10px] text-neutral-300 hover:border-indigo-500/60 hover:text-indigo-200"
          >
            <Plus className="h-3 w-3" />{ml.registerLayer}
          </button>
        )}
        {onRegisterCurrentBrush && (
          <button
            type="button"
            onClick={() => void onRegisterCurrentBrush()}
            className="flex items-center gap-1 rounded border border-neutral-800 bg-neutral-900 px-1.5 py-0.5 text-[10px] text-neutral-300 hover:border-indigo-500/60 hover:text-indigo-200"
          >
            <Plus className="h-3 w-3" />{ml.registerBrush}
          </button>
        )}
        {onRegisterCurrent3DPose && (
          <button
            type="button"
            onClick={() => void onRegisterCurrent3DPose()}
            className="flex items-center gap-1 rounded border border-neutral-800 bg-neutral-900 px-1.5 py-0.5 text-[10px] text-neutral-300 hover:border-indigo-500/60 hover:text-indigo-200"
          >
            <Plus className="h-3 w-3" />{ml.registerPose}
          </button>
        )}
      </div>

      {notice && (
        <div className="border-b border-indigo-500/30 bg-indigo-500/15 px-2 py-1 text-[10px] text-indigo-200">
          {notice}
        </div>
      )}

      {/* Dual-pane body: left folder/tag sidebar + right thumbnail grid */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left sidebar */}
        <div className="flex w-[124px] shrink-0 flex-col border-r border-neutral-800/90 bg-neutral-950/50">
          <div className="flex items-center justify-between border-b border-neutral-800/70 px-2 py-1">
            <span className="text-[10px] font-medium text-neutral-400">{ml.folders}</span>
            <button
              type="button"
              onClick={() => setCreatingFolder((v) => !v)}
              title={ml.newFolder}
              className="rounded p-0.5 text-neutral-400 hover:bg-neutral-800 hover:text-white"
            >
              <FolderPlus className="h-3.5 w-3.5" />
            </button>
          </div>
          {creatingFolder && (
            <div className="flex items-center gap-1 border-b border-neutral-800 p-1">
              <input
                type="text"
                autoFocus
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleCreateFolder(); if (e.key === 'Escape') setCreatingFolder(false); }}
                placeholder={ml.folderNamePlaceholder}
                className="h-5 min-w-0 flex-1 rounded border border-indigo-500/60 bg-neutral-900 px-1 text-[10px] text-white outline-none"
              />
            </div>
          )}
          <div className="max-h-[48%] space-y-0.5 overflow-y-auto p-1">
            {folders.map((folder) => {
              const active = selectedFolderId === folder.id;
              const indent = folder.parentId ? 'pl-3' : 'pl-1.5';
              return (
                <div key={folder.id} className={`group flex items-center gap-1 rounded pr-1 ${active ? 'bg-indigo-600/30 text-indigo-100' : 'text-neutral-300 hover:bg-neutral-800/70'}`}>
                  <button
                    type="button"
                    onClick={() => { setSelectedFolderId(folder.id); setSelectedCategory('all'); }}
                    className={`flex min-w-0 flex-1 items-center gap-1 py-1 text-left text-[10px] ${indent}`}
                  >
                    <Folder className="h-3 w-3 shrink-0 opacity-75" />
                    <span className="truncate">{folderLabel(folder.id, folder.name)}</span>
                  </button>
                  {!folder.builtin && (
                    <button
                      type="button"
                      onClick={() => {
                        materialLibraryStore.deleteFolder(folder.id);
                        if (selectedFolderId === folder.id) setSelectedFolderId('all');
                      }}
                      className="hidden rounded p-0.5 text-neutral-500 hover:text-rose-400 group-hover:block"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {/* Tag filter section */}
          <div className="flex min-h-0 flex-1 flex-col border-t border-neutral-800/80 p-1.5">
            <div className="mb-1 flex items-center justify-between">
              <span className="flex items-center gap-1 text-[10px] font-medium text-neutral-400">
                <Tag className="h-3 w-3" />{ml.tags}
              </span>
              {selectedTags.length > 0 && (
                <button type="button" onClick={() => setSelectedTags([])} className="text-[9px] text-indigo-300 hover:underline">
                  {ml.clearFilters}
                </button>
              )}
            </div>
            <div className="flex flex-wrap content-start gap-1 overflow-y-auto">
              {allTags.map((tag) => {
                const on = selectedTags.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => toggleTag(tag)}
                    className={`rounded px-1.5 py-0.5 text-[10px] transition ${
                      on ? 'bg-indigo-500/35 text-indigo-100 ring-1 ring-indigo-400/60' : 'bg-neutral-800/80 text-neutral-400 hover:text-neutral-200'
                    }`}
                  >
                    {tag}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right thumbnail grid */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {filtered.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-1.5 text-center text-neutral-500">
                <Sparkles className="h-5 w-5 opacity-60" />
                <span>{ml.empty}</span>
              </div>
            ) : (
              <div className={`grid gap-2 ${compactGrid ? 'grid-cols-3' : 'grid-cols-2'}`} data-testid="materials-grid">
                {filtered.map((item) => {
                  const selected = selectedItem?.id === item.id;
                  return (
                    <div
                      key={item.id}
                      draggable
                      data-testid={`material-card-${item.id}`}
                      onDragStart={(e) => {
                        e.dataTransfer.setData(MATERIAL_DRAG_MIME, item.id);
                        e.dataTransfer.effectAllowed = 'copy';
                      }}
                      onClick={() => setSelectedItemId(item.id)}
                      onDoubleClick={() => void onApplyMaterial(item)}
                      style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 130px' }}
                      className={`group flex cursor-pointer flex-col overflow-hidden rounded-lg border transition ${
                        selected
                          ? 'border-indigo-400 bg-indigo-500/15'
                          : 'border-neutral-800 bg-neutral-900/70 hover:border-neutral-600'
                      }`}
                    >
                      <div className="relative aspect-square w-full overflow-hidden bg-neutral-950">
                        <img
                          src={item.thumbnail}
                          alt={item.name}
                          loading="lazy"
                          decoding="async"
                          className="h-full w-full object-cover"
                          draggable={false}
                        />
                        <span className="absolute left-1 top-1 flex items-center gap-0.5 rounded bg-neutral-950/85 px-1 py-0.5 text-[9px] text-neutral-200 backdrop-blur-sm">
                          {CATEGORY_ICON[item.category]}
                        </span>
                      </div>
                      <div className="truncate px-1.5 py-1 text-[10px] text-neutral-200" title={item.name}>
                        {item.name}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Bottom detail & action bar for selected material */}
          {selectedItem && barOpen && (
            <div className="flex flex-col gap-1.5 border-t border-neutral-800 bg-neutral-900/80 p-2">
              <div className="flex items-center gap-2">
                <img src={selectedItem.thumbnail} alt="" className="h-9 w-9 shrink-0 rounded border border-neutral-700 object-cover" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-neutral-100">{selectedItem.name}</div>
                  <div className="text-[10px] text-neutral-400">{categoryLabel(selectedItem.category)} · {ml.dragOrApplyHint}</div>
                </div>
                <button
                  type="button"
                  data-testid="materials-apply-btn"
                  onClick={() => void onApplyMaterial(selectedItem)}
                  className="shrink-0 rounded-md border border-indigo-400/60 bg-indigo-500/30 px-2.5 py-1 text-[11px] font-medium text-indigo-100 hover:bg-indigo-500/40"
                >
                  {ml.applyBtn}
                </button>
                {!selectedItem.builtin && (
                  <button
                    type="button"
                    onClick={() => {
                      materialLibraryStore.deleteItem(selectedItem.id);
                      setSelectedItemId(null);
                    }}
                    title={t.common.delete}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-neutral-700 text-neutral-400 hover:border-rose-500/50 hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {!selectedItem.builtin && (
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    value={tagDraft}
                    onChange={(e) => setTagDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && tagDraft.trim()) {
                        materialLibraryStore.updateItemTags(selectedItem.id, [...selectedItem.tags, tagDraft.trim()]);
                        setTagDraft('');
                      }
                    }}
                    placeholder={ml.addTagPlaceholder}
                    className="h-6 min-w-0 flex-1 rounded border border-neutral-800 bg-neutral-950 px-1.5 text-[10px] text-neutral-200 outline-none focus:border-indigo-500"
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
