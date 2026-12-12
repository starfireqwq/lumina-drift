import { useEffect, useRef, useState, useSyncExternalStore, type ComponentProps, type RefObject } from 'react';
import { normalizeTextMeta, type CanvasRole, type LayerMeta, type LayerModel, type LayerTextMeta, type TileData, type UserPayload } from '@atelier/shared';
import type { BrushProperties } from '../../engine/BrushRenderer';
import type { LayerManager, PixiLayerItem } from '../../engine/LayerManager';
import type { ScopedUndoManager } from '../../engine/ScopedUndoManager';
import { DEFAULT_TEXT, renderText, textBounds } from '../../engine/textLayer';
import type { TileEngine } from '../../engine/TileEngine';
import type { Translations } from '../../locales';
import { getImportedFonts, subscribeFontLibrary } from '../../services/fontLibrary';
import type { CanvasWorkspace } from '../CanvasWorkspace';
import { commitInOrder, diffTilesAsync } from './tools/asyncTiles';

interface WorkspaceTextLayersDeps extends Pick<ComponentProps<typeof CanvasWorkspace>,
  'canvas' | 'onCreateLayer' | 'onSelectLayer' | 'onUpdateLayerProps'
> {
  layersRef: RefObject<LayerModel[]>;
  displayLayersRef: RefObject<LayerModel[]>;
  activeLayerRef: RefObject<LayerModel | null>;
  layerManagerRef: RefObject<LayerManager | null>;
  tileEngineRef: RefObject<TileEngine | null>;
  scopedUndoRef: RefObject<ScopedUndoManager>;
  userRef: RefObject<UserPayload | null>;
  user: UserPayload | null;
  transformLayerIdRef: RefObject<string | null>;
  currentCanvasRole: CanvasRole | undefined;
  isGuest: boolean;
  isCanvasViewer: boolean;
  brushProps: Pick<BrushProperties, 'color'>;
  t: Translations;
  warn: (message: string, ms?: number) => void;
  canEditPixels: (layer: LayerModel) => boolean;
  cancelTransform: () => void;
  waitForLayerItem: (layerId: string) => Promise<PixiLayerItem | null>;
  updateUndoRedoState: () => void;
  commitTilePatch: (layerId: string, tiles: TileData[], isUndo: boolean, actionDesc: string, alreadySynced: boolean, beforeTiles: TileData[]) => void;
}

export function useWorkspaceTextLayers({
  canvas, layersRef, displayLayersRef, activeLayerRef, layerManagerRef, tileEngineRef, scopedUndoRef,
  userRef, user, transformLayerIdRef, currentCanvasRole, isGuest, isCanvasViewer, brushProps, t,
  warn, canEditPixels, cancelTransform, waitForLayerItem, updateUndoRedoState, commitTilePatch,
  onCreateLayer, onSelectLayer, onUpdateLayerProps,
}: WorkspaceTextLayersDeps) {

  // ---------- Text layers ----------
  const [textEdit, setTextEdit] = useState<{
    layerId: string | null;
    meta: LayerTextMeta;
    initial: Pick<LayerTextMeta, 'vertical' | 'fontFamily'>;
  } | null>(null);
  const [defaultTextVertical, setDefaultTextVertical] = useState(() => {
    try {
      return localStorage.getItem('atelier:defaultTextVertical') === 'true';
    } catch {
      return DEFAULT_TEXT.vertical;
    }
  });
  const [defaultTextFontFamily, setDefaultTextFontFamily] = useState(() => {
    try {
      return localStorage.getItem('atelier:defaultTextFont')?.trim() || DEFAULT_TEXT.fontFamily;
    } catch {
      return DEFAULT_TEXT.fontFamily;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('atelier:defaultTextVertical', String(defaultTextVertical));
      localStorage.setItem('atelier:defaultTextFont', defaultTextFontFamily);
    } catch {
      // Restricted storage still allows preferences for the current session.
    }
  }, [defaultTextVertical, defaultTextFontFamily]);
  const changeTextDirection = (vertical: boolean) => {
    setDefaultTextVertical(vertical);
    setTextEdit((edit) => edit ? { ...edit, meta: { ...edit.meta, vertical } } : edit);
  };
  const changeTextFont = (fontFamily: string) => {
    setDefaultTextFontFamily(fontFamily);
    setTextEdit((edit) => edit ? { ...edit, meta: { ...edit.meta, fontFamily } } : edit);
  };
  const importedTextFont = useSyncExternalStore(subscribeFontLibrary,
    () => getImportedFonts().find((font) => font.family === textEdit?.meta.fontFamily));
  const textHitAt = (local: { x: number; y: number }) =>
    [...layersRef.current].sort((a, b) => b.sortOrder - a.sortOrder).find((l) => {
      if (l.layerType !== 'text' || !l.meta?.text || !l.isVisible) return false;
      const b = textBounds(l.meta.text);
      return local.x >= b.x && local.y >= b.y && local.x <= b.x + b.width && local.y <= b.y + b.height;
    });
  const editTextLayer = (layer: LayerModel) => {
    if (!canEditPixels(layer)) {
      warn('這是其他畫友的文字圖層，不能編輯。');
      return;
    }
    const meta = normalizeTextMeta(layer.meta?.text);
    if (!meta) return;
    onSelectLayer?.(layer.id);
    const item = layerManagerRef.current?.getLayerItem(layer.id);
    if (item) item.sprite.visible = false; // the live preview stands in for it while editing
    setTextEdit({ layerId: layer.id, meta, initial: meta });
  };
  /** Text tool click: edit the text layer under it, or start a new text there */
  const handleTextTool = (local: { x: number; y: number }) => {
    if (isGuest) {
      warn('訪客不能新增文字，請先登入。');
      return;
    }
    if (isCanvasViewer) {
      warn(t.collab.viewerReadOnlyWarn);
      return;
    }
    const hit = textHitAt(local);
    if (hit) editTextLayer(hit);
    else {
      const initial = { vertical: defaultTextVertical, fontFamily: defaultTextFontFamily };
      setTextEdit({
        layerId: null,
        initial,
        meta: { ...DEFAULT_TEXT, ...initial, color: brushProps.color, x: Math.round(local.x), y: Math.round(local.y) },
      });
    }
  };
  const previewText = (meta: LayerTextMeta) => {
    const lm = layerManagerRef.current;
    const te = tileEngineRef.current;
    if (!lm || !te) return;
    lm.clearPreview();
    if (!meta.content.trim()) return;
    const r = renderText(meta);
    lm.drawPreviewCanvas(r.canvas, r.x, r.y);
  };
  // The canvas shows the text as it will be while it is typed (this screen only)
  useEffect(() => {
    if (textEdit) previewText(textEdit.meta);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textEdit?.meta, importedTextFont]);
  const endTextEdit = () => {
    setTextEdit(null);
    layerManagerRef.current?.clearPreview();
    layerManagerRef.current?.syncLayers(displayLayersRef.current); // shows the edited layer again
  };

  // Live role-change feedback: when changed online, immediately enter/exit read-only state
  const currentCanvasId = canvas?.id ?? null;
  const prevCanvasRoleRef = useRef<{ canvasId: string | null; role: typeof currentCanvasRole }>({
    canvasId: currentCanvasId,
    role: currentCanvasRole,
  });
  useEffect(() => {
    const prev = prevCanvasRoleRef.current;
    if (prev.canvasId !== currentCanvasId) {
      prevCanvasRoleRef.current = { canvasId: currentCanvasId, role: currentCanvasRole };
      return;
    }
    if (prev.role !== currentCanvasRole) {
      const hadPrev = prev.role !== undefined;
      prevCanvasRoleRef.current = { canvasId: currentCanvasId, role: currentCanvasRole };
      if (!isGuest && user?.serverRole !== 'admin') {
        if (currentCanvasRole === 'viewer') {
          if (textEdit) endTextEdit();
          if (transformLayerIdRef.current) cancelTransform();
          warn(t.collab.roleChangedToViewer, 3500);
        } else if (hadPrev && currentCanvasRole === 'editor') {
          warn(t.collab.roleChangedToEditor, 2800);
        } else if (hadPrev && currentCanvasRole === 'admin') {
          warn(t.collab.roleChangedToAdmin, 2800);
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentCanvasId, currentCanvasRole, isGuest, user?.serverRole]);
  /** The text is drawn into its layer and sent as tiles (every screen shows the same pixels); meta keeps it editable */
  const commitText = async (meta: LayerTextMeta) => {
    const editing = textEdit;
    endTextEdit();
    if (!editing || !canvas) return;
    if (meta.vertical !== editing.initial.vertical) setDefaultTextVertical(meta.vertical);
    if (meta.fontFamily !== editing.initial.fontFamily) setDefaultTextFontFamily(meta.fontFamily);
    let layer = editing.layerId ? layersRef.current.find((l) => l.id === editing.layerId) ?? null : null;
    const metaBefore: LayerMeta | null = layer ? layer.meta ?? null : null;
    const metaAfter: LayerMeta = { ...(layer?.meta ?? {}), text: meta };
    if (layer) {
      onUpdateLayerProps?.(layer.id, { meta: metaAfter });
    } else {
      const name = meta.content.split('\n')[0].trim().slice(0, 16) || '文字';
      layer = (await onCreateLayer?.(name, 'normal', 'text', activeLayerRef.current?.id ?? null, undefined, { meta: metaAfter, autoClip: true })) ?? null;
    }
    const item = layer && (await waitForLayerItem(layer.id));
    const te = tileEngineRef.current;
    if (!layer || !item || !te) return;
    const next = renderText(meta);
    const old = metaBefore?.text ? renderText(metaBefore.text) : null;
    const rects = [next, ...(old ? [old] : [])].map((r) => ({ x: r.x, y: r.y, w: r.canvas.width, h: r.canvas.height }));
    const coordKeys = new Map<string, { col: number; row: number }>();
    for (const r of rects) {
      for (const c of te.getDirtyTilesForBounds(Math.max(0, r.x), Math.max(0, r.y), Math.min(canvas.width, r.x + r.w), Math.min(canvas.height, r.y + r.h))) {
        coordKeys.set(`${c.col}_${c.row}`, c);
      }
    }
    const lm = layerManagerRef.current!;
    const coords = Array.from(coordKeys.values());
    const diff = diffTilesAsync(lm, layer.id, coords, () => {
      // A text layer holds only its text: clear the old block, draw the new one
      for (const r of rects.slice(1)) {
        const x0 = Math.max(0, r.x);
        const y0 = Math.max(0, r.y);
        const x1 = Math.min(canvas.width, r.x + r.w);
        const y1 = Math.min(canvas.height, r.y + r.h);
        if (x1 > x0 && y1 > y0) lm.clearLayerRegion(layer.id, x0, y0, x1 - x0, y1 - y0);
      }
      lm.stampCanvasOnLayer(layer.id, next.canvas, next.x, next.y);
    });
    lm.syncPingPong(layer.id);
    const createdFlag = editing.layerId ? undefined : { model: layer };
    const textLayerId = layer.id;
    commitInOrder(diff, ({ beforeTiles, afterTiles }) => {
      scopedUndoRef.current.push({
        opId: `op_text_${Date.now()}`,
        userId: userRef.current?.id || 'guest',
        layerId: textLayerId,
        opType: 'STROKE',
        beforeTiles,
        afterTiles,
        timestamp: Date.now(),
        desc: '文字',
        metaBefore,
        metaAfter,
        // Undoing a brand-new text removes its layer instead of leaving it empty
        layerCreated: createdFlag,
      });
      updateUndoRedoState();
      commitTilePatch(textLayerId, afterTiles, false, '文字', true, beforeTiles);
    });
  };

  return {
    textEdit, setTextEdit, defaultTextVertical, defaultTextFontFamily, changeTextDirection, changeTextFont,
    textHitAt, editTextLayer, handleTextTool, endTextEdit, commitText,
  };
}
