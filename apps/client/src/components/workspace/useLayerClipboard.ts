import { useEffect, useRef, useState, type ComponentProps, type RefObject } from 'react';
import { soloFoldersOf } from '@atelier/shared';
import type { LayerModel, LayerPropsSnapshot, TileData, UserPayload, VectorStroke } from '@atelier/shared';
import { autoActionRecorder, AutoActionStepError } from '../../engine/ActionRecorder';
import { celOfLayer, isAnimationFolder } from '../../engine/AnimationEngine';
import type { LayerManager, PixiLayerItem } from '../../engine/LayerManager';
import type { ScopedUndoManager } from '../../engine/ScopedUndoManager';
import type { SelectionEngine } from '../../engine/SelectionEngine';
import type { TileEngine } from '../../engine/TileEngine';
import type { Translations } from '../../locales';
import { canvasBusyLock } from '../../services/canvasBusyLock';
import { ClipboardStore, type CopiedLayer, type LayerClipboard } from '../../services/clipboardStore';
import type { CanvasWorkspace } from '../CanvasWorkspace';
import type { useSelectionTools } from './tools/useSelectionTools';

interface LayerClipboardDeps extends Pick<ComponentProps<typeof CanvasWorkspace>,
  'canvas' | 'onCreateLayer' | 'onUpdateLayerProps' | 'onReorderLayer' | 'onSelectLayer'
> {
  layersRef: RefObject<LayerModel[]>;
  activeLayerRef: RefObject<LayerModel | null>;
  layerManagerRef: RefObject<LayerManager | null>;
  tileEngineRef: RefObject<TileEngine | null>;
  scopedUndoRef: RefObject<ScopedUndoManager>;
  userRef: RefObject<UserPayload | null>;
  user: UserPayload | null;
  autoActionBusyRef: RefObject<boolean>;
  selectionEngineRef: RefObject<SelectionEngine | null>;
  selection: Pick<ReturnType<typeof useSelectionTools>, 'cutSelection' | 'copySelection' | 'copyMerged'>;
  t: Translations;
  isGuest: boolean;
  isCanvasViewer: boolean;
  warn: (message: string, ms?: number) => void;
  snapshotLayerContent: (layer: LayerModel) => Promise<Omit<CopiedLayer, 'children'>>;
  recordLayerCreation: (created: LayerModel, afterTiles?: TileData[], opts?: { strokes?: VectorStroke[] }) => void;
  applyLayerProps: (layerId: string, props: LayerPropsSnapshot) => Promise<boolean>;
  waitForLayerItem: (layerId: string) => Promise<PixiLayerItem | null>;
  applyVectorPayload: (layerId: string, payload: { tiles: TileData[]; vectorRemovedIds: string[]; vectorAdded: VectorStroke[] }) => void;
  commitOp: (layerId: string, opType: string, payload: unknown) => void;
  commitTilePatch: (layerId: string, tiles: TileData[], isUndo: boolean, actionDesc: string) => void;
  updateUndoRedoState: () => void;
  trackAutoActionEdit: <T>(work: Promise<T>) => Promise<T>;
  rejectAdjustmentPixels: (layer: LayerModel | null) => boolean;
  readonly clearActiveLayerWithUndo: () => void;
  pasteClipboard: () => Promise<boolean>;
}

const KEEP_CLIPBOARD_KEY = 'atelier_keep_layer_clipboard';
const keepsLayerClipboard = () => {
  try {
    return localStorage.getItem(KEEP_CLIPBOARD_KEY) === '1';
  } catch {
    return false;
  }
};

export function useLayerClipboard(deps: LayerClipboardDeps) {
  const {
    canvas, layersRef, activeLayerRef, layerManagerRef, tileEngineRef, scopedUndoRef, userRef, user,
    autoActionBusyRef, selectionEngineRef, selection, t, isGuest, isCanvasViewer, warn,
    onCreateLayer, onUpdateLayerProps, onReorderLayer, onSelectLayer, snapshotLayerContent,
    recordLayerCreation, applyLayerProps, waitForLayerItem, applyVectorPayload, commitOp,
    commitTilePatch, updateUndoRedoState, trackAutoActionEdit, rejectAdjustmentPixels, pasteClipboard,
  } = deps;


  // ---------- Layer copy / paste (kept for this browser tab, so it also pastes into another canvas) ----------
  /** 複製圖層: pixels, properties, mask, text / vector source, and a group's whole content */
  const snapshotCopiedLayers = async (ids: string[]): Promise<LayerClipboard | null> => {
    const ls = layersRef.current;
    const lm = layerManagerRef.current;
    const te = tileEngineRef.current;
    if (!lm || !te || !canvas) return null;
    // Every layer's tiles are read without stalling (queued now: they hold the pixels as of this moment)
    const snap = async (l: LayerModel): Promise<CopiedLayer> => {
      const ls = layersRef.current;
      const base = await snapshotLayerContent(l);
      const children = l.layerType === 'group' ? await Promise.all(ls.filter((c) => c.parentId === l.id && c.layerType !== 'mask').sort((a, b) => a.sortOrder - b.sortOrder).map(snap)) : [];
      return { ...base, children };
    };
    const picked = ls.filter((l) => ids.includes(l.id) && l.layerType !== 'mask');
    // A picked group brings its children: do not copy them twice
    const roots = picked.filter((l) => !picked.some((p) => p.id === l.parentId)).sort((a, b) => a.sortOrder - b.sortOrder);
    if (!roots.length) return null;
    return { items: await Promise.all(roots.map(snap)), width: canvas.width, height: canvas.height };
  };
  const pendingCopyRef = useRef<Promise<LayerClipboard | null> | null>(null);
  const [keepLayerClipboard, setKeepLayerClipboard] = useState(keepsLayerClipboard);
  const [hasLayerClipboard, setHasLayerClipboard] = useState(() => ClipboardStore.hasLayerClipboard());
  const [hasPersistedClipboard, setHasPersistedClipboard] = useState(false);
  const clipboardRevision = useRef(0);
  useEffect(() => {
    if (!keepLayerClipboard) return;
    let active = true;
    const revision = clipboardRevision.current;
    void (async () => {
      let persisted = await ClipboardStore.hasPersistedLayerClipboard();
      if (!active || revision !== clipboardRevision.current) return;
      if (!persisted) {
        await ClipboardStore.loadLayerClipboard(true);
        persisted = await ClipboardStore.hasPersistedLayerClipboard();
      }
      if (active && revision === clipboardRevision.current) {
        setHasLayerClipboard(ClipboardStore.hasLayerClipboard());
        setHasPersistedClipboard(persisted);
      }
    })();
    return () => { active = false; };
  }, [keepLayerClipboard]);

  const updateLayerClipboard = (clip: LayerClipboard | null, keep: boolean, announceCopy = false) => {
    const revision = ++clipboardRevision.current;
    setHasLayerClipboard(Boolean(clip));
    setHasPersistedClipboard(false);
    void ClipboardStore.saveLayerClipboard(clip, keep).then(({ persisted, quotaExceeded }) => {
      if (revision !== clipboardRevision.current) return;
      setHasPersistedClipboard(persisted);
      if (quotaExceeded) warn(t.alerts.clipboardQuotaWarning, 4500);
      else if (announceCopy && clip) {
        const message = persisted ? t.alerts.layersCopiedPersisted : t.alerts.layersCopied;
        warn(message.replace('{count}', String(clip.items.length)), 2500);
      }
    });
  };
  const copyLayers = (ids: string[]) => {
    const work = snapshotCopiedLayers(ids).then((clip) => {
      if (clip && pendingCopyRef.current === work) updateLayerClipboard(clip, keepsLayerClipboard(), true);
      return clip;
    }).catch((err) => {
      console.warn('[layers] Could not copy layers:', err);
      warn(t.alerts.operationFailed);
      return null;
    }).finally(() => {
      if (pendingCopyRef.current === work) pendingCopyRef.current = null;
    });
    pendingCopyRef.current = work;
    return work;
  };
  const toggleKeepLayerClipboard = async () => {
    const next = !keepLayerClipboard;
    try {
      localStorage.setItem(KEEP_CLIPBOARD_KEY, next ? '1' : '0');
    } catch {
      return warn(t.alerts.operationFailed);
    }
    setKeepLayerClipboard(next);
    const revision = ++clipboardRevision.current;
    const clip = await ClipboardStore.loadLayerClipboard(false);
    if (revision === clipboardRevision.current) updateLayerClipboard(clip, next);
  };
  /** 貼上圖層: new layers of this painter, right above the active layer, in its group */
  /** `at`: put the pasted layers there instead of next to the active layer (多鏡頭: a shot imported from a file) */
  const pasteCopiedLayers = async (
    clip: LayerClipboard | null, duplicateAnchor?: LayerModel, at?: { above: string | null; parentId: string | null; keepNames?: boolean },
  ): Promise<string | null> => {
    // The paste ends by selecting what it made, unless the painter picked another layer meanwhile
    const selectedAtStart = activeLayerRef.current?.id ?? null;
    const te = tileEngineRef.current;
    if (!clip || !onCreateLayer || !te || !canvas || isGuest || isCanvasViewer) {
      if (!duplicateAnchor) warn(isGuest ? '訪客不能貼上圖層，請先登入。'
        : isCanvasViewer ? t.collab.viewerReadOnlyWarn : '還沒有複製任何圖層。');
      return null;
    }
    let anchor = duplicateAnchor ?? activeLayerRef.current;
    let insertionAbove: string | undefined;
    if (!duplicateAnchor && anchor?.layerType === 'mask') anchor = layersRef.current.find((l) => l.id === anchor!.parentId) ?? null;
    while (!duplicateAnchor && anchor) {
      const cel = celOfLayer(layersRef.current, anchor.id);
      if (!cel) break;
      anchor = layersRef.current.find((l) => l.id === cel.folderId) ?? null;
    }
    if (!duplicateAnchor && anchor && isAnimationFolder(anchor)) {
      const byId = new Map(layersRef.current.map((l) => [l.id, l]));
      const folder = anchor;
      const lastInFolder = layersRef.current.reduce((last, layer) => {
        if (layer.sortOrder <= last.sortOrder) return last;
        for (let parentId = layer.parentId; parentId; parentId = byId.get(parentId)?.parentId ?? null) {
          if (parentId === folder.id) return layer;
        }
        return last;
      }, folder);
      // The folder and its descendants share one global sort order.
      insertionAbove = lastInFolder.id;
    }
    const resized = clip.width !== canvas.width || clip.height !== canvas.height;
    const fits = (tiles: TileData[]) => (resized ? tiles.filter((t) => t.col * 256 < canvas.width && t.row * 256 < canvas.height) : tiles);
    const idMap = new Map<string, string>();
    const pendingCelRefs: Array<{ newId: string; oldRef: string; meta: NonNullable<LayerModel['meta']> }> = [];
    const paste = async (c: CopiedLayer, above: string | null, parentId: string | null): Promise<string | null> => {
      const m = c.model;
      const name = at?.keepNames || m.layerType === 'group' || m.layerType === 'mask' ? m.name : `${m.name} 複製`;
      // A page pasted into a work without pages is an ordinary folder there
      let meta = m.meta ?? null;
      if (meta?.page && !parentId && !soloFoldersOf(layersRef.current).length) {
        const { page: _page, ...rest } = meta;
        meta = rest;
      }
      const created = await onCreateLayer(name, m.blendMode, m.layerType, above, parentId, { meta, select: false });
      if (!created) {
        if (duplicateAnchor) throw new AutoActionStepError('not_editable');
        return null;
      }
      if (m.id) idMap.set(m.id, created.id);
      if (m.meta?.cel?.ref) {
        pendingCelRefs.push({ newId: created.id, oldRef: m.meta.cel.ref, meta: m.meta });
      }
      const props: LayerPropsSnapshot = {};
      for (const key of ['opacity', 'isVisible', 'clipToBelow', 'alphaLocked'] as const) {
        if (created[key] !== m[key]) Object.assign(props, { [key]: m[key] });
      }
      const tiles = m.layerType === 'adjustment' || m.layerType === 'group' ? [] : fits(c.tiles);
      const strokes = c.strokes?.map((s) => ({ ...s, id: crypto.randomUUID(), layerId: created.id }));
      if (duplicateAnchor) recordLayerCreation({ ...created, ...props }, tiles, { strokes });
      if (Object.keys(props).length) {
        if (duplicateAnchor) {
          if (!await applyLayerProps(created.id, props)) throw new AutoActionStepError('not_editable');
        } else await onUpdateLayerProps?.(created.id, props);
      }
      if (m.layerType === 'group') {
        let prev: string | null = null;
        for (const child of c.children) prev = (await paste(child, prev ?? created.id, created.id)) ?? prev;
        // The group sits above its children, as everywhere else
        if (prev) {
          const asc = [...layersRef.current].sort((a, b) => a.sortOrder - b.sortOrder).map((l) => l.id).filter((id) => id !== created.id);
          asc.splice(asc.indexOf(prev) + 1, 0, created.id);
          await onReorderLayer?.(created.id, 0, asc);
        }
      } else {
        const item = m.layerType === 'adjustment' ? null : await waitForLayerItem(created.id);
        if (duplicateAnchor && !item && m.layerType !== 'adjustment') throw new AutoActionStepError('not_editable');
        if (item && tiles.length) {
          layerManagerRef.current?.applyTiles(created.id, tiles);
          if (strokes?.length) {
            const payload = { tiles, vectorRemovedIds: [], vectorAdded: strokes };
            applyVectorPayload(created.id, payload);
            commitOp(created.id, 'VECTOR_EDIT', payload);
          } else {
            commitTilePatch(created.id, tiles, false, '貼上圖層');
          }
        }
        if (!duplicateAnchor) scopedUndoRef.current.push({
          opId: `op_paste_layer_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          userId: userRef.current?.id || user?.id || 'guest',
          layerId: created.id,
          opType: 'STROKE',
          beforeTiles: [],
          afterTiles: tiles,
          timestamp: Date.now(),
          desc: '貼上圖層',
          layerCreated: { model: created },
        });
        updateUndoRedoState();
      }
      if (c.mask && duplicateAnchor) {
        await paste({ ...c.mask, children: [] }, created.id, created.id);
      } else if (c.mask) {
        const mk = await onCreateLayer(c.mask.model.name, 'normal', 'mask', created.id, created.id, { meta: c.mask.model.meta ?? null, select: false });
        const mItem = mk && (await waitForLayerItem(mk.id));
        if (mk && mItem) {
          layerManagerRef.current?.applyTiles(mk.id, fits(c.mask.tiles));
          commitTilePatch(mk.id, fits(c.mask.tiles), false, '貼上圖層蒙版');
          if (!c.mask.model.isVisible) onUpdateLayerProps?.(mk.id, { isVisible: false });
        }
      }
      return created.id;
    };
    let above = at ? at.above : insertionAbove ?? anchor?.id ?? null;
    let last: string | null = null;
    for (const c of clip.items) {
      last = (await paste(c, above, at ? at.parentId : anchor?.parentId ?? null)) ?? last;
      above = last ?? above;
    }
    // Remap animation cel reuse references (meta.cel.ref) to the newly created layer IDs
    for (const pending of pendingCelRefs) {
      const mappedRef = idMap.get(pending.oldRef);
      if (mappedRef && mappedRef !== pending.oldRef) {
        const nextMeta = { ...pending.meta, cel: { ...pending.meta.cel, ref: mappedRef } };
        if (duplicateAnchor) {
          await applyLayerProps(pending.newId, { meta: nextMeta });
        } else {
          await onUpdateLayerProps?.(pending.newId, { meta: nextMeta });
        }
      }
    }
    if (last && (duplicateAnchor || (activeLayerRef.current?.id ?? null) === selectedAtStart)) onSelectLayer?.(last);
    if (resized) warn('畫布尺寸不同：超出這張畫布的部分沒有貼上。', 3000);
    return last;
  };

  const pasteLayers = () => {
    if (autoActionBusyRef.current) return;
    return trackAutoActionEdit((async () => {
      if (pendingCopyRef.current) await pendingCopyRef.current;
      await pasteCopiedLayers(await ClipboardStore.loadLayerClipboard(keepsLayerClipboard()));
    })());
  };

  const duplicateLayersFromUser = (ids: string[]) => {
    if (autoActionBusyRef.current || canvasBusyLock.isLocked()) return;
    void trackAutoActionEdit((async () => {
      const clip = await copyLayers(ids);
      if (clip && await pasteCopiedLayers(clip)) autoActionRecorder.record({ kind: 'layer.duplicate' });
    })()).catch((err) => console.warn('[layers] Could not duplicate layers:', err));
  };

  const handleTouchCut = () => {
    if (rejectAdjustmentPixels(activeLayerRef.current)) return;
    if (selectionEngineRef.current?.hasSelection()) {
      selection.cutSelection();
      return;
    }
    const layer = activeLayerRef.current;
    if (!layer) return;
    copyLayers([layer.id]);
    const wait = pendingCopyRef.current ?? Promise.resolve();
    void wait.then(() => deps.clearActiveLayerWithUndo());
  };

  const handleTouchCopy = () => {
    if (selectionEngineRef.current?.hasSelection()) {
      void selection.copySelection().then((ok) => {
        if (ok) warn('📋 已複製選取內容', 1600);
      });
      return;
    }
    if (activeLayerRef.current) copyLayers([activeLayerRef.current.id]);
  };

  const handleTouchCopyAll = () => {
    void selection.copyMerged();
  };

  const handleTouchDuplicate = () => {
    if (autoActionBusyRef.current) return;
    if (selectionEngineRef.current?.hasSelection()) {
      void selection.copySelection().then((ok) => {
        if (ok) pasteClipboard();
      });
      return;
    }
    if (activeLayerRef.current) duplicateLayersFromUser([activeLayerRef.current.id]);
  };

  const handleTouchPaste = () => {
    if (autoActionBusyRef.current) return;
    void pasteClipboard().then((pasted) => { if (!pasted) void pasteLayers(); });
  };

  return {
    snapshotCopiedLayers,
    keepLayerClipboard, hasLayerClipboard, hasPersistedClipboard, toggleKeepLayerClipboard,
    copyLayers, pasteCopiedLayers, pasteLayers, duplicateLayersFromUser,
    handleTouchCut, handleTouchCopy, handleTouchCopyAll, handleTouchDuplicate, handleTouchPaste,
  };
}
