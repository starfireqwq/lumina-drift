/**
 * Gallery & Project Stacks Manager (M7.3)
 *
 * Upgrades the gateway gallery with:
 * - Instant search & sort (Recent / Name / Resolution)
 * - Project Stacks (create stacks, drag canvases onto stacks or other cards to merge, expand/collapse)
 * - Multi-select batch stack / delete actions
 * - Custom canvas size presets (save current dimensions, apply with one click, remove)
 */

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpDown,
  CheckSquare,
  FolderPlus,
  Layers,
  Palette,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { CanvasModel } from '@atelier/shared';
import {
  addCanvasToStack,
  addCustomCanvasPreset,
  createProjectStack,
  deleteProjectStack,
  getGalleryStacksState,
  removeCanvasFromStack,
  removeCustomCanvasPreset,
  renameProjectStack,
  setGallerySortMode,
  subscribeGalleryStacks,
  type GallerySortMode,
} from '../services/projectStacksStore';
import { BackupNote } from './WebAppNotes';
import { useI18n } from '../context/I18nContext';
import { atelierConfirm } from './atelierDialogStore';
import { clampGalleryMenu, createGalleryLongPress, runGalleryChanges, type GalleryCanvasChange } from '../services/galleryContextMenu';
import { deleteGalleryCanvas, duplicateGalleryCanvas, exportGalleryCanvases, type GalleryExportFormat } from '../services/galleryOfflineActions';

interface GalleryStacksSectionProps {
  canvases: readonly CanvasModel[];
  thumbnails: Record<string, string>;
  /** Asked once for a canvas in view that has no thumbnail yet */
  onNeedThumbnail?: (canvasId: string) => void;
  onOpenCanvas: (canvasId: string) => void;
  onCanvasChange: (change: GalleryCanvasChange) => void;
  onApplyPresetSize: (width: number, height: number, dpi: number) => void;
  currentWidth: number;
  currentHeight: number;
  currentDpi: number;
}

const DRAG_CANVAS_MIME = 'application/x-lumina-gallery-canvas';
const BATCH_BUTTON = 'rounded bg-neutral-800 px-2 py-0.5 text-neutral-100 hover:bg-neutral-700 disabled:opacity-40';
type GalleryMenu = { id: string; x: number; y: number; trigger: HTMLButtonElement };

/** The picture on a card; decoded, and drawn if there is none, only once it can be seen */
const CardPicture: React.FC<{ canvasId: string; src?: string; onNeed?: (canvasId: string) => void; children: React.ReactNode }> = ({ canvasId, src, onNeed, children }) => {
  const place = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (src || !onNeed || !place.current) return;
    if (typeof IntersectionObserver === 'undefined') return onNeed(canvasId);
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      onNeed(canvasId);
    });
    observer.observe(place.current);
    return () => observer.disconnect();
  }, [canvasId, src, onNeed]);
  if (src) return <img className="h-full w-full object-contain object-center" src={src} alt="" loading="lazy" decoding="async" draggable={false} />;
  return <span ref={place}>{children}</span>;
};

export const GalleryStacksSection: React.FC<GalleryStacksSectionProps> = ({
  canvases,
  thumbnails,
  onNeedThumbnail,
  onOpenCanvas,
  onCanvasChange,
  onApplyPresetSize,
  currentWidth,
  currentHeight,
  currentDpi,
}) => {
  const { t } = useI18n();
  const m7 = t.m7;
  const gState = useSyncExternalStore(subscribeGalleryStacks, getGalleryStacksState, getGalleryStacksState);

  const [query, setQuery] = useState('');
  const [openStackId, setOpenStackId] = useState<string | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [stackNameDraft, setStackNameDraft] = useState('');
  const [showNewStackInput, setShowNewStackInput] = useState(false);
  const [presetNameDraft, setPresetNameDraft] = useState('');
  /** The open stack's new name while it is being typed */
  const [renameDraft, setRenameDraft] = useState<string | null>(null);
  const [menu, setMenu] = useState<GalleryMenu | null>(null);
  const [longPress] = useState(createGalleryLongPress);
  const menuRef = useRef<HTMLDivElement>(null);
  const heldClick = useRef<string | null>(null);
  const pointerKind = useRef('');
  const busy = useRef(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      longPress.cancel();
      setMenu(null);
    };
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      longPress.cancel();
    };
  }, [longPress]);

  useLayoutEffect(() => {
    const node = menuRef.current;
    if (!menu || !node) return;
    const position = () => {
      const { width, height } = node.getBoundingClientRect();
      const { left, top } = clampGalleryMenu(menu.x, menu.y, width, height, window.innerWidth, window.innerHeight);
      node.style.left = `${left}px`;
      node.style.top = `${top}px`;
    };
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !node.contains(event.target)) setMenu(null);
    };
    position();
    node.querySelector('button')?.focus({ preventScroll: true });
    window.addEventListener('resize', position);
    document.addEventListener('pointerdown', dismissOutside, true);
    return () => {
      window.removeEventListener('resize', position);
      document.removeEventListener('pointerdown', dismissOutside, true);
    };
  }, [menu]);

  const canvasMap = useMemo(() => new Map(canvases.map((c) => [c.id, c])), [canvases]);

  const sortedCanvases = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? canvases.filter((c) => c.title.toLowerCase().includes(q) || `${c.width}x${c.height}`.includes(q))
      : [...canvases];
    if (gState.sortMode === 'name') {
      list.sort((a, b) => a.title.localeCompare(b.title));
    } else if (gState.sortMode === 'size') {
      list.sort((a, b) => b.width * b.height - a.width * a.height);
    }
    return list;
  }, [canvases, query, gState.sortMode]);

  const stackedCanvasIds = useMemo(() => {
    const s = new Set<string>();
    for (const stack of gState.stacks) {
      for (const id of stack.canvasIds) {
        if (canvasMap.has(id)) s.add(id);
      }
    }
    return s;
  }, [gState.stacks, canvasMap]);

  const activeStacks = useMemo(
    () => gState.stacks
      .map((s) => ({ ...s, resolved: s.canvasIds.map((id) => canvasMap.get(id)).filter((x): x is CanvasModel => Boolean(x)) }))
      .filter((s) => s.resolved.length > 0),
    [gState.stacks, canvasMap],
  );

  const looseCanvases = useMemo(
    () => sortedCanvases.filter((c) => !stackedCanvasIds.has(c.id)),
    [sortedCanvases, stackedCanvasIds],
  );

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleCreateStackFromSelection = () => {
    if (selectedIds.length === 0) return;
    const name = stackNameDraft.trim() || `${m7.galleryStackDefault} ${activeStacks.length + 1}`;
    const created = createProjectStack(name, selectedIds);
    setSelectedIds([]);
    setSelectMode(false);
    setShowNewStackInput(false);
    setStackNameDraft('');
    setOpenStackId(created.id);
  };

  const handleDropOnCard = (e: React.DragEvent, targetCanvasId: string) => {
    e.preventDefault();
    const draggedId = e.dataTransfer.getData(DRAG_CANVAS_MIME);
    if (!draggedId || draggedId === targetCanvasId) return;
    createProjectStack(`${m7.galleryStackDefault} ${activeStacks.length + 1}`, [targetCanvasId, draggedId]);
  };

  const handleDropOnStack = (e: React.DragEvent, stackId: string) => {
    e.preventDefault();
    const draggedId = e.dataTransfer.getData(DRAG_CANVAS_MIME);
    if (!draggedId) return;
    addCanvasToStack(stackId, draggedId);
  };

  const finishRename = (stackId: string) => {
    if (renameDraft !== null) renameProjectStack(stackId, renameDraft);
    setRenameDraft(null);
  };

  const openStack = activeStacks.find((s) => s.id === openStackId);
  const selectable = openStack?.resolved ?? sortedCanvases;
  const allSelected = selectable.length > 0 && selectable.every(({ id }) => selectedIds.includes(id));

  const closeMenu = () => {
    menu?.trigger.focus({ preventScroll: true });
    setMenu(null);
  };

  const runAction = async (action: 'duplicate' | 'delete' | GalleryExportFormat, ids: readonly string[]) => {
    const items = ids.map((id) => canvasMap.get(id)).filter((canvas): canvas is CanvasModel => Boolean(canvas));
    if (busy.current || !items.length) return;
    busy.current = true;
    setNotice('');
    try {
      if (action === 'delete') {
        const title = items.length === 1 ? m7.galleryDelete : m7.galleryDeleteCount.replace('{count}', String(items.length));
        const message = items.length === 1 ? m7.galleryDeleteOne.replace('{title}', items[0].title) : m7.galleryDeleteMany;
        if (!await atelierConfirm(message, { title, confirmLabel: m7.galleryDelete, tone: 'danger' })) return;
      }
      const report = (done: number) => setProgress({ done, total: items.length });
      report(0);
      if (action === 'lumina' || action === 'png') {
        if (await exportGalleryCanvases(items.map(({ id }) => id), action, m7.galleryArchiveName, report)) setNotice(m7.galleryExportSaved);
        return;
      }
      const errors = await runGalleryChanges(items, async (canvas) => {
        if (action === 'duplicate') {
          return { added: await duplicateGalleryCanvas(canvas, `${canvas.title}${t.crashRecovery.copySuffix}`, thumbnails[canvas.id]) };
        }
        await deleteGalleryCanvas(canvas.id);
        return { removed: canvas.id };
      }, (change) => {
        onCanvasChange(change);
        if ('removed' in change) setSelectedIds((prev) => prev.filter((id) => id !== change.removed));
      }, report);
      if (errors.length) {
        console.warn('[Gallery] Canvas actions failed:', errors);
        setNotice(m7.galleryActionFailed);
      }
    } catch (error) {
      console.warn('[Gallery] Canvas action failed:', error);
      setNotice(m7.galleryActionFailed);
    } finally {
      busy.current = false;
      setProgress(null);
    }
  };

  const cardEvents = (id: string): React.ButtonHTMLAttributes<HTMLButtonElement> => ({
    'aria-haspopup': 'menu',
    'aria-expanded': menu?.id === id,
    'aria-pressed': selectMode ? selectedIds.includes(id) : undefined,
    onContextMenu: (event) => {
      event.preventDefault();
      const pointerType = (event.nativeEvent as PointerEvent).pointerType || pointerKind.current;
      if (busy.current || pointerType === 'touch' || pointerType === 'pen') return;
      setMenu({ id, x: event.clientX, y: event.clientY, trigger: event.currentTarget });
    },
    onKeyDown: (event) => {
      if (busy.current || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))) return;
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      setMenu({ id, x: rect.left, y: rect.bottom, trigger: event.currentTarget });
    },
    onPointerDown: ({ pointerType, pointerId, clientX, clientY, currentTarget, isPrimary, button }) => {
      if (!isPrimary) return;
      pointerKind.current = pointerType;
      if (button !== 0) return;
      heldClick.current = null;
      if (busy.current || (pointerType !== 'touch' && pointerType !== 'pen')) return;
      longPress.start(pointerId, clientX, clientY, () => {
        heldClick.current = id;
        setMenu({ id, x: clientX, y: clientY, trigger: currentTarget });
        navigator.vibrate?.(15);
      });
    },
    onPointerMove: ({ pointerId, clientX, clientY }) => longPress.move(pointerId, clientX, clientY),
    onPointerLeave: ({ pointerId }) => longPress.cancel(pointerId),
    onPointerUp: ({ pointerId }) => longPress.cancel(pointerId),
    onPointerCancel: ({ pointerId }) => longPress.cancel(pointerId),
    onClick: (event) => {
      if (heldClick.current === id && event.detail > 0) {
        heldClick.current = null;
        event.preventDefault();
        return;
      }
      if (busy.current) return;
      if (selectMode) toggleSelected(id);
      else onOpenCanvas(id);
    },
  });

  const exportButtons = [
    { format: 'lumina', label: m7.galleryExportLumina },
    { format: 'png', label: m7.galleryExportPng },
  ] as const;

  const contextMenu = menu && canvasMap.has(menu.id) && createPortal(
    <div ref={menuRef} role="menu" aria-label={canvasMap.get(menu.id)?.title}
      className="fixed z-[100] max-h-[calc(100dvh-16px)] w-48 max-w-[calc(100vw-16px)] overflow-y-auto rounded-lg border border-neutral-600 bg-neutral-900 p-1 text-xs text-white shadow-xl"
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === 'Escape' || event.key === 'Tab') {
          if (event.key === 'Escape') event.preventDefault();
          event.stopPropagation();
          closeMenu();
        }
        const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const step = event.key === 'ArrowDown' ? 1 : -1;
          buttons[(index + step + buttons.length) % buttons.length]?.focus();
        }
      }}>
      {[
        ...exportButtons.map(({ format, label }) => ({ label, run: () => void runAction(format, [menu.id]) })),
        { label: m7.galleryDuplicate, run: () => void runAction('duplicate', [menu.id]) },
        { label: m7.gallerySelect, run: () => {
          setSelectMode(true);
          setSelectedIds((prev) => prev.includes(menu.id) ? prev : [...prev, menu.id]);
        } },
        { label: m7.galleryDelete, run: () => void runAction('delete', [menu.id]) },
      ].map(({ label, run }) => (
        <button key={label} type="button" role="menuitem" onClick={() => { closeMenu(); run(); }}
          className="block w-full rounded px-2 py-1.5 text-left hover:bg-neutral-700 focus-visible:bg-neutral-700">
          {label}
        </button>
      ))}
    </div>, document.body,
  );

  return (
    <div data-testid="gallery-stacks-section" className="space-y-2.5 border-b border-neutral-700 pb-3"
      onKeyDown={(event) => {
        // The gallery sits in the start form: Enter in one of its fields must not start a new canvas
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
      }}>
      {/* Gallery Header + Search / Sort / Select */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <h2 className="text-xs font-semibold text-neutral-100">{t.gateway.offlineRecentCanvases}</h2>
        <div className="flex items-center gap-1">
          <label className="flex items-center gap-1 rounded-md border border-neutral-700 bg-neutral-900/80 px-1.5 py-0.5 text-[11px] text-neutral-300">
            <ArrowUpDown className="h-3 w-3 text-neutral-400" />
            <select
              data-testid="gallery-sort-select"
              value={gState.sortMode}
              onChange={(e) => setGallerySortMode(e.target.value as GallerySortMode)}
              className="bg-transparent text-[11px] text-neutral-200 focus:outline-none"
            >
              <option value="recent" className="bg-neutral-900">{m7.gallerySortRecent}</option>
              <option value="name" className="bg-neutral-900">{m7.gallerySortName}</option>
              <option value="size" className="bg-neutral-900">{m7.gallerySortSize}</option>
            </select>
          </label>
          {canvases.length > 0 && (
            <button
              type="button"
              data-testid="gallery-select-mode-btn"
              aria-pressed={selectMode}
              disabled={Boolean(progress)}
              onClick={() => { setSelectMode((v) => !v); setSelectedIds([]); setShowNewStackInput(false); }}
              className={`flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] ${
                selectMode ? 'border-cyan-400 bg-cyan-600/25 text-cyan-100' : 'border-neutral-700 bg-neutral-900 text-neutral-300 hover:text-white'
              }`}
            >
              <CheckSquare className="h-3 w-3" />
              <span>{m7.gallerySelect}</span>
            </button>
          )}
        </div>
      </div>

      {/* Search bar */}
      {canvases.length > 0 && (
        <div className="flex items-center gap-1.5 rounded-lg border border-neutral-700/80 bg-neutral-950/60 px-2 py-1">
          <Search className="h-3.5 w-3.5 text-neutral-500" />
          <input
            type="text"
            data-testid="gallery-search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={m7.gallerySearchPlaceholder}
            className="min-w-0 flex-1 bg-transparent text-xs text-neutral-100 placeholder-neutral-500 focus:outline-none"
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} className="text-neutral-400 hover:text-white">
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      )}

      {selectMode && canvases.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-950/30 px-2 py-1.5 text-[11px]">
          <span className="text-cyan-200">{m7.gallerySelectedCount.replace('{count}', String(selectedIds.length))}</span>
          <button type="button" className={BATCH_BUTTON} disabled={Boolean(progress) || !selectable.length || allSelected}
            onClick={() => setSelectedIds((prev) => [...new Set([...prev, ...selectable.map(({ id }) => id)])])}>
            {m7.gallerySelectAll}
          </button>
          <button type="button" className={BATCH_BUTTON} disabled={Boolean(progress) || !selectedIds.length} onClick={() => setSelectedIds([])}>
            {m7.galleryClearSelection}
          </button>
          <button type="button" className={BATCH_BUTTON} disabled={!selectedIds.length || Boolean(progress)} onClick={() => void runAction('duplicate', selectedIds)}>
            {m7.galleryDuplicate}
          </button>
          {exportButtons.map(({ format, label }) => (
            <button key={format} type="button" className={BATCH_BUTTON} disabled={!selectedIds.length || Boolean(progress)} onClick={() => void runAction(format, selectedIds)}>
              {label}
            </button>
          ))}
          <button type="button" className={`${BATCH_BUTTON} text-rose-200`} disabled={!selectedIds.length || Boolean(progress)} onClick={() => void runAction('delete', selectedIds)}>
            {m7.galleryDelete}
          </button>
          {!showNewStackInput ? (
            <button
              type="button"
              data-testid="gallery-create-stack-btn"
              disabled={selectedIds.length === 0 || Boolean(progress)}
              onClick={() => setShowNewStackInput(true)}
              className="ml-auto flex items-center gap-1 rounded bg-cyan-600 px-2 py-0.5 text-white disabled:opacity-40"
            >
              <FolderPlus className="h-3 w-3" />
              <span>{m7.galleryGroupStack}</span>
            </button>
          ) : (
            <div className="ml-auto flex items-center gap-1">
              <input
                type="text"
                data-testid="gallery-stack-name-input"
                disabled={Boolean(progress)}
                value={stackNameDraft}
                onChange={(e) => setStackNameDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) handleCreateStackFromSelection(); }}
                placeholder={m7.galleryStackNamePlaceholder}
                className="w-28 rounded border border-cyan-500/60 bg-neutral-900 px-1.5 py-0.5 text-[11px] text-white"
              />
              <button
                type="button"
                data-testid="gallery-stack-confirm-btn"
                disabled={!selectedIds.length || Boolean(progress)}
                onClick={handleCreateStackFromSelection}
                className="rounded bg-cyan-600 px-2 py-0.5 text-white"
              >
                {t.common.confirm}
              </button>
            </div>
          )}
        </div>
      )}
      {(progress || notice) && (
        <p role="status" className="text-xs text-neutral-300">
          {progress ? m7.galleryWorking.replace('{done}', String(progress.done)).replace('{total}', String(progress.total)) : notice}
        </p>
      )}

      {/* Expanded stack view or main grid */}
      {openStack ? (
        <div data-testid="gallery-open-stack" className="space-y-2 rounded-xl border border-indigo-500/40 bg-indigo-950/20 p-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            {renameDraft === null ? (
              <button
                type="button"
                data-testid="gallery-stack-rename-btn"
                title={m7.galleryRenameStack}
                aria-label={`${m7.galleryRenameStack}: ${openStack.name}`}
                onClick={() => setRenameDraft(openStack.name)}
                className="flex min-w-0 items-center gap-1 rounded px-1 py-1 font-semibold text-indigo-200 hover:bg-indigo-500/20"
              >
                <Layers className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{openStack.name}</span>
                <span className="shrink-0">({openStack.resolved.length})</span>
                <Pencil className="h-3 w-3 shrink-0 text-indigo-300/80" />
              </button>
            ) : (
              <div className="flex min-w-0 flex-1 items-center gap-1">
                <input
                  type="text"
                  autoFocus
                  maxLength={60}
                  data-testid="gallery-stack-rename-input"
                  aria-label={m7.galleryRenameStack}
                  value={renameDraft}
                  onFocus={(event) => event.target.select()}
                  onChange={(event) => setRenameDraft(event.target.value)}
                  onKeyDown={(event) => {
                    // Enter also picks a word in an input method; that one is not for us
                    if (event.nativeEvent.isComposing || (event.key !== 'Escape' && event.key !== 'Enter')) return;
                    event.preventDefault();
                    event.stopPropagation();
                    if (event.key === 'Escape') setRenameDraft(null);
                    else if (renameDraft.trim()) finishRename(openStack.id);
                  }}
                  className="min-w-0 flex-1 rounded border border-indigo-500/60 bg-neutral-900 px-1.5 py-0.5 text-[11px] text-white"
                />
                <button type="button" disabled={!renameDraft.trim()} onClick={() => finishRename(openStack.id)} className="shrink-0 rounded bg-indigo-600 px-2 py-0.5 text-white disabled:opacity-40">
                  {t.common.confirm}
                </button>
              </div>
            )}
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => { deleteProjectStack(openStack.id); setOpenStackId(null); setRenameDraft(null); }}
                className="rounded border border-neutral-700 px-1.5 py-0.5 text-[10px] text-neutral-300 hover:border-rose-400 hover:text-rose-200"
              >
                {m7.galleryUngroupStack}
              </button>
              <button
                type="button"
                data-testid="gallery-stack-back-btn"
                onClick={() => { setOpenStackId(null); setRenameDraft(null); }}
                className="rounded bg-neutral-800 px-2 py-0.5 text-[10px] text-neutral-200 hover:bg-neutral-700"
              >
                {m7.galleryBackToAll}
              </button>
            </div>
          </div>
          <div className="grid max-h-[380px] grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">
            {openStack.resolved.map((canvas) => {
              const thumbnail = thumbnails[canvas.id];
              const highlighted = selectedIds.includes(canvas.id) || menu?.id === canvas.id;
              return (
                <div key={canvas.id} className={`group relative rounded-lg border bg-neutral-800/70 p-2 ${highlighted ? 'border-cyan-400 ring-1 ring-cyan-400' : 'border-neutral-700'}`}>
                  <button
                    type="button"
                    {...cardEvents(canvas.id)}
                    className="w-full select-none text-left [-webkit-touch-callout:none]"
                  >
                    <span className="flex aspect-square w-full items-center justify-center overflow-hidden rounded bg-neutral-900/90 p-1">
                      <CardPicture canvasId={canvas.id} src={thumbnail} onNeed={onNeedThumbnail}><Palette className="h-5 w-5 text-neutral-500" /></CardPicture>
                    </span>
                    <span className="mt-1 block truncate text-xs font-semibold text-neutral-100">{canvas.title}</span>
                    <span className="block text-[11px] text-neutral-400">{canvas.width} × {canvas.height}</span>
                    <BackupNote canvasId={canvas.id} />
                  </button>
                  <button
                    type="button"
                    title={m7.galleryRemoveFromStack}
                    onClick={() => removeCanvasFromStack(canvas.id)}
                    className="absolute right-1.5 top-1.5 rounded bg-neutral-950/80 p-0.5 text-neutral-400 opacity-0 group-hover:opacity-100 hover:text-white"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        canvases.length > 0 && (
          <div className="grid max-h-[420px] grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">
            {/* Project Stack cards */}
            {activeStacks.map((stack) => {
              const cover = thumbnails[stack.resolved[0].id];
              return (
                <button
                  key={stack.id}
                  type="button"
                  data-testid={`gallery-stack-card-${stack.id}`}
                  onClick={() => setOpenStackId(stack.id)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => handleDropOnStack(e, stack.id)}
                  className="atelier-gallery-item relative min-w-0 rounded-lg border border-indigo-500/50 bg-indigo-950/35 p-2 text-left hover:border-indigo-300"
                >
                  <span className="relative flex aspect-square w-full items-center justify-center overflow-hidden rounded bg-neutral-900/90 p-1 ring-1 ring-indigo-400/40">
                    <CardPicture canvasId={stack.resolved[0].id} src={cover} onNeed={onNeedThumbnail}><Layers className="h-5 w-5 text-indigo-300" /></CardPicture>
                    <span className="absolute right-1 top-1 rounded-full bg-indigo-600/90 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      {stack.resolved.length}
                    </span>
                  </span>
                  <span className="mt-1 flex items-center gap-1 truncate text-xs font-semibold text-indigo-100">
                    <Layers className="h-3 w-3 shrink-0 text-indigo-300" />
                    <span className="truncate">{stack.name}</span>
                  </span>
                  <span className="block text-[11px] text-indigo-300/80">{m7.galleryStackBadge}</span>
                </button>
              );
            })}

            {/* Standalone canvas cards */}
            {looseCanvases.map((canvas, index) => {
              const thumbnail = thumbnails[canvas.id];
              const highlighted = selectedIds.includes(canvas.id) || menu?.id === canvas.id;
              return (
                <button
                  type="button"
                  key={canvas.id}
                  {...cardEvents(canvas.id)}
                  draggable={!selectMode && !progress}
                  onDragStart={(e) => {
                    longPress.cancel();
                    if (menu?.id === canvas.id || heldClick.current === canvas.id) e.preventDefault();
                    else e.dataTransfer.setData(DRAG_CANVAS_MIME, canvas.id);
                  }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => handleDropOnCard(e, canvas.id)}
                  style={{ '--i': Math.min(index, 8) } as React.CSSProperties}
                  className={`atelier-gallery-item min-w-0 select-none rounded-lg border p-2 text-left focus-visible:ring-2 focus-visible:ring-cyan-400 [-webkit-touch-callout:none] ${
                    highlighted
                      ? 'border-cyan-400 bg-cyan-950/40 ring-1 ring-cyan-400'
                      : 'border-neutral-700 bg-neutral-800/60 hover:border-cyan-400'
                  }`}
                >
                  <span className="flex aspect-square w-full items-center justify-center overflow-hidden rounded bg-neutral-900/90 p-1">
                    <CardPicture canvasId={canvas.id} src={thumbnail} onNeed={onNeedThumbnail}><Palette className="h-5 w-5 text-neutral-500" aria-hidden="true" /></CardPicture>
                  </span>
                  <span className="mt-1 block truncate text-xs font-semibold text-neutral-100" title={canvas.title}>{canvas.title}</span>
                  <span className="block text-[11px] text-neutral-400">{canvas.width} × {canvas.height}</span>
                  <BackupNote canvasId={canvas.id} />
                </button>
              );
            })}
          </div>
        )
      )}
      {contextMenu}

      {/* Custom Canvas Size Presets Bar */}
      <div data-testid="gallery-custom-presets" className="space-y-1.5 pt-1">
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            data-testid="custom-preset-name-input"
            value={presetNameDraft}
            onChange={(e) => setPresetNameDraft(e.target.value)}
            placeholder={m7.customPresetPlaceholder}
            className="min-w-0 flex-1 rounded-md border border-neutral-700 bg-neutral-950/60 px-2 py-1 text-[11px] text-neutral-100 placeholder-neutral-500"
          />
          <button
            type="button"
            data-testid="custom-preset-save-btn"
            onClick={() => {
              addCustomCanvasPreset({
                name: presetNameDraft.trim() || `${currentWidth}×${currentHeight}`,
                width: currentWidth,
                height: currentHeight,
                dpi: currentDpi,
              });
              setPresetNameDraft('');
            }}
            className="flex shrink-0 items-center gap-1 rounded-md border border-cyan-500/50 bg-cyan-600/20 px-2 py-1 text-[11px] text-cyan-100 hover:bg-cyan-600/35"
          >
            <Plus className="h-3 w-3" />
            <span>{m7.saveSizePreset}</span>
          </button>
        </div>
        {gState.customPresets.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {gState.customPresets.map((preset) => (
              <span
                key={preset.id}
                data-testid={`custom-preset-chip-${preset.id}`}
                className="inline-flex items-center gap-1 rounded-full border border-neutral-700 bg-neutral-800/80 pl-2 pr-1 py-0.5 text-[10px] text-neutral-200"
              >
                <button
                  type="button"
                  onClick={() => onApplyPresetSize(preset.width, preset.height, preset.dpi)}
                  className="hover:text-cyan-300"
                >
                  {preset.name} ({preset.width}×{preset.height})
                </button>
                <button
                  type="button"
                  aria-label={t.common.delete}
                  onClick={() => removeCustomCanvasPreset(preset.id)}
                  className="rounded-full p-0.5 text-neutral-400 hover:bg-rose-600/70 hover:text-white"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
