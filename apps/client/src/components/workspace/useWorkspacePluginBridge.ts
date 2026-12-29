import { useEffect, useLayoutEffect, useRef, type ComponentProps, type RefObject } from 'react';
import { clampDpi, DEFAULT_TILE_SIZE, getCanvasRoleCapabilities, type CanvasModel, type CanvasRole, type LayerEffectsMeta, type LayerModel, type TileData, type ToolType, type UserPayload } from '@atelier/shared';
import { isAnimationFolder, type AnimationEngine } from '../../engine/AnimationEngine';
import type { BrushProperties } from '../../engine/BrushRenderer';
import type { LayerManager, PixiLayerItem } from '../../engine/LayerManager';
import type { ScopedUndoManager } from '../../engine/ScopedUndoManager';
import type { SelectionEngine } from '../../engine/SelectionEngine';
import type { TileEngine } from '../../engine/TileEngine';
import type { PluginManifestModern } from '../../plugins/pluginApi';
import {
  PluginCanvasTransaction,
  type PluginBrushPatch,
  type PluginBrushState,
  type PluginCanvasHostAdapter,
  type PluginTimelineBridge,
} from '../../plugins/pluginCanvasBridge';
import type { PluginV2Result } from '../../plugins/pluginRpc';
import { createSelectionEngineBridge } from '../../plugins/pluginSelectionBridge';
import { createPluginV3RpcHandler, executeMcpCanvasTool, getDesktopPluginV3, killAllPluginV3Bridges } from '../../plugins/pluginV3Client';
import { OfflineSessionStore } from '../../services/offlineStore';
import type { CanvasPluginAccess, CanvasWorkspace } from '../CanvasWorkspace';
import type { diffTilesAsync } from './tools/asyncTiles';
import type { useSelectionTools } from './tools/useSelectionTools';
import { workspaceRuntimeStore } from './workspaceRuntimeStore';

interface WorkspacePluginBridgeDeps extends Pick<ComponentProps<typeof CanvasWorkspace>,
  'onCreateLayer' | 'onSelectLayer' | 'onDeleteLayer' | 'onReorderLayer' | 'onUpdateLayerProps' | 'onRegisterPluginAccess'
> {
  onUndo?: () => void | Promise<void>;
  onRedo?: () => void | Promise<void>;
  canvas: CanvasModel | null;
  layerManagerRef: RefObject<LayerManager | null>;
  tileEngineRef: RefObject<TileEngine | null>;
  transformLayerIdRef: RefObject<string | null>;
  readonly textEdit: object | null;
  importingRef: RefObject<boolean>;
  currentTool: ToolType;
  handleBrushPropsChange: (props: Partial<BrushProperties>) => void;
  isGuest: boolean;
  isCanvasViewer: boolean;
  waitForLayerItem: (layerId: string) => Promise<PixiLayerItem | null>;
  stampImportedImage: (layer: LayerModel, source: HTMLCanvasElement, x: number, y: number) => ReturnType<typeof diffTilesAsync>;
  layersRef: RefObject<LayerModel[]>;
  resolveCurrentCanvasRole: () => CanvasRole | undefined;
  userRef: RefObject<UserPayload | null>;
  user: UserPayload | null;
  animEngineRef: RefObject<AnimationEngine | null>;
  animFolder: LayerModel | null;
  animTimelineLength: number;
  brushPropsRef: RefObject<BrushProperties | null>;
  brushProps: BrushProperties;
  activeLayerRef: RefObject<LayerModel | null>;
  recreateLayer: (model: LayerModel, tiles: TileData[], mask?: { model: LayerModel; tiles: TileData[] }, aboveId?: string) => Promise<LayerModel | null>;
  requestRenderRef: RefObject<() => void>;
  commitTilePatch: (layerId: string, tiles: TileData[], isUndo: boolean, actionDesc: string, alreadySynced: boolean, beforeTiles: TileData[]) => void;
  scopedUndoRef: RefObject<ScopedUndoManager>;
  updateUndoRedoState: () => void;
  selectionEngineRef: RefObject<SelectionEngine | null>;
  selection: Pick<ReturnType<typeof useSelectionTools>, 'refreshSelection'>;
  selectPluginTool: CanvasPluginAccess['selectPluginTool'];
  clearPluginTool: CanvasPluginAccess['clearPluginTool'];
  isEngineReady: boolean;
  isCanvasPresented: boolean;
}

export function useWorkspacePluginBridge(deps: WorkspacePluginBridgeDeps) {
  const {
    canvas, layerManagerRef, tileEngineRef, transformLayerIdRef, importingRef, currentTool,
    handleBrushPropsChange, isGuest, isCanvasViewer, onCreateLayer, waitForLayerItem, stampImportedImage,
    layersRef, resolveCurrentCanvasRole, userRef, user, animEngineRef, animFolder, animTimelineLength,
    brushPropsRef, brushProps, activeLayerRef, onSelectLayer, onUpdateLayerProps, onReorderLayer,
    onDeleteLayer, recreateLayer, requestRenderRef, commitTilePatch, scopedUndoRef, updateUndoRedoState,
    selectionEngineRef, selection, selectPluginTool, clearPluginTool, isEngineReady, isCanvasPresented,
    onRegisterPluginAccess,
  } = deps;

  const applyPluginAction: CanvasPluginAccess['apply'] = async (action) => {
    const manager = layerManagerRef.current;
    if (!canvas || !manager || transformLayerIdRef.current || deps.textEdit || importingRef.current) return false;
    if (action.kind === 'brush') {
      if (currentTool !== 'brush' && currentTool !== 'pencil' && currentTool !== 'eraser') return false;
      handleBrushPropsChange({
        ...(action.color === undefined ? {} : { color: action.color }),
        ...(action.size === undefined ? {} : { size: action.size }),
      });
      return true;
    }
    if (isGuest || isCanvasViewer || !onCreateLayer) return false;
    if (action.kind === 'layer') return Boolean(await onCreateLayer(action.name, 'normal', 'raster'));

    const source = document.createElement('canvas');
    source.width = action.width;
    source.height = action.height;
    const ctx = source.getContext('2d');
    if (!ctx || source.width > canvas.width || source.height > canvas.height) return false;
    for (const shape of action.shapes) {
      ctx.fillStyle = shape.color;
      if (shape.kind === 'rect') {
        ctx.fillRect(shape.x, shape.y, shape.width, shape.height);
      } else {
        ctx.beginPath();
        ctx.ellipse(shape.x + shape.width / 2, shape.y + shape.height / 2, shape.width / 2, shape.height / 2, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    const layer = await onCreateLayer(action.name, 'normal', 'raster');
    const item = layer && await waitForLayerItem(layer.id);
    if (!layer || !item || layerManagerRef.current !== manager) return false;
    await stampImportedImage(layer, source, Math.floor((canvas.width - source.width) / 2), Math.floor((canvas.height - source.height) / 2));
    return true;
  };
  const pluginActionRef = useRef(applyPluginAction);
  pluginActionRef.current = applyPluginAction;

  const createPluginHostAdapter = (): { adapter: PluginCanvasHostAdapter; manager: LayerManager } => {
    const manager = layerManagerRef.current;
    const tileEngine = tileEngineRef.current;
    if (!canvas || !manager || !tileEngine || transformLayerIdRef.current || deps.textEdit || importingRef.current) {
      throw new Error('Canvas is busy or unavailable.');
    }

    // Snapshot-augmented layer view so multi-step create/update/reorder/delete within a single run
    // sees immediate changes even before React commits state updates.
    const liveOverlay = new Map<string, LayerModel>();
    const deletedOverlay = new Set<string>();
    const getOverlayLayers = (): LayerModel[] => {
      const merged = new Map<string, LayerModel>();
      for (const l of layersRef.current) {
        if (!deletedOverlay.has(l.id)) merged.set(l.id, l);
      }
      for (const [id, l] of liveOverlay.entries()) {
        if (!deletedOverlay.has(id)) merged.set(id, l);
      }
      return [...merged.values()];
    };

    const validRole = resolveCurrentCanvasRole();
    const caps = validRole ? getCanvasRoleCapabilities(validRole) : null;
    const canvasMember = validRole && caps && userRef.current
      ? {
          canvasId: canvas.id,
          userId: userRef.current.id,
          role: validRole,
          ...caps,
          joinedAt: 0,
        }
      : null;

    const timelineBridge: PluginTimelineBridge = {
      getFps: () => animEngineRef.current?.getFps() ?? animFolder?.meta?.animation?.fps ?? 12,
      getLength: () => animEngineRef.current?.getLength() ?? animTimelineLength,
      getCurrentFrame: () => animEngineRef.current?.getTime() ?? workspaceRuntimeStore.getAnimFrame(),
      getIsPlaying: () => animEngineRef.current?.getIsPlaying() ?? workspaceRuntimeStore.getAnimPlaying(),
      getLoop: () => animEngineRef.current?.getLoop() ?? true,
      getRange: () => animEngineRef.current?.getRange() ?? null,
      setCurrentFrame: (frame) => {
        const engine = animEngineRef.current;
        if (engine) {
          engine.goTo(frame);
        } else {
          workspaceRuntimeStore.setAnimFrame(frame);
        }
      },
      setLoop: (loop) => {
        animEngineRef.current?.setLoop(loop);
      },
      setRange: (range) => {
        animEngineRef.current?.setRange(range);
      },
    };

    const readBrushState = (): PluginBrushState => {
      const b = brushPropsRef.current ?? brushProps;
      return {
        color: b.color,
        ...(b.secondaryColor !== undefined ? { secondaryColor: b.secondaryColor } : {}),
        size: b.size,
        minSize: b.minSize,
        opacity: b.opacity,
        flow: b.flow,
        hardness: b.hardness,
        spacing: b.spacing,
        scatter: b.scatter,
        ...(b.dabCount !== undefined ? { dabCount: b.dabCount } : {}),
        ...(b.scatterBoth !== undefined ? { scatterBoth: b.scatterBoth } : {}),
        ...(b.flipX !== undefined ? { flipX: b.flipX } : {}),
        ...(b.flipY !== undefined ? { flipY: b.flipY } : {}),
        ...(b.roundness !== undefined ? { roundness: b.roundness } : {}),
        ...(b.tipAngle !== undefined ? { tipAngle: b.tipAngle } : {}),
        ...(b.angleMode !== undefined ? { angleMode: b.angleMode } : {}),
        ...(b.tiltSize !== undefined ? { tiltSize: b.tiltSize } : {}),
        isEraser: b.isEraser,
        ...(b.mixMode !== undefined ? { mixMode: b.mixMode } : {}),
        ...(b.colorMixing !== undefined ? { colorMixing: b.colorMixing } : {}),
        ...(b.paintAmount !== undefined ? { paintAmount: b.paintAmount } : {}),
        ...(b.colorStretch !== undefined ? { colorStretch: b.colorStretch } : {}),
        ...(b.fgBgMix !== undefined ? { fgBgMix: b.fgBgMix } : {}),
        ...(b.wetEdges !== undefined ? { wetEdges: b.wetEdges } : {}),
        ...(b.wetEdgeStrength !== undefined ? { wetEdgeStrength: b.wetEdgeStrength } : {}),
        ...(b.wetEdgeWidth !== undefined ? { wetEdgeWidth: b.wetEdgeWidth } : {}),
        ...(b.wetEdgeDarkness !== undefined ? { wetEdgeDarkness: b.wetEdgeDarkness } : {}),
        ...(b.pigmentBlendMode !== undefined ? { pigmentBlendMode: b.pigmentBlendMode } : {}),
        ...(b.pigmentStrength !== undefined ? { pigmentStrength: b.pigmentStrength } : {}),
        ...(b.chargeDepletion !== undefined ? { chargeDepletion: b.chargeDepletion } : {}),
        ...(b.hueJitter !== undefined ? { hueJitter: b.hueJitter } : {}),
        ...(b.satJitter !== undefined ? { satJitter: b.satJitter } : {}),
        ...(b.valJitter !== undefined ? { valJitter: b.valJitter } : {}),
        ...(b.colorDynamics !== undefined ? { colorDynamics: { ...b.colorDynamics } } : {}),
        ...(b.textureDensity !== undefined ? { textureDensity: b.textureDensity } : {}),
        ...(b.textureScale !== undefined ? { textureScale: b.textureScale } : {}),
        ...(b.textureMovement !== undefined ? { textureMovement: b.textureMovement } : {}),
        ...(b.textureInvert !== undefined ? { textureInvert: b.textureInvert } : {}),
        ...(b.textureBlendMode !== undefined ? { textureBlendMode: b.textureBlendMode } : {}),
        ...(b.dualBrush !== undefined ? { dualBrush: b.dualBrush } : {}),
        ...(b.dualSize !== undefined ? { dualSize: b.dualSize } : {}),
        ...(b.dualSpacing !== undefined ? { dualSpacing: b.dualSpacing } : {}),
        ...(b.dualScatter !== undefined ? { dualScatter: b.dualScatter } : {}),
        ...(b.dualBlendMode !== undefined ? { dualBlendMode: b.dualBlendMode } : {}),
        ...(b.dualTipShape !== undefined ? { dualTipShape: b.dualTipShape } : {}),
        ...(b.tipUrls != null ? { tipUrls: [...b.tipUrls] } : {}),
        ...(b.tipPlayMode !== undefined ? { tipPlayMode: b.tipPlayMode } : {}),
        ...(b.dynamics !== undefined ? { dynamics: structuredClone(b.dynamics) } : {}),
      };
    };

    const applyBrushPatch = (patch: PluginBrushPatch) => {
      const safePatch: Partial<BrushProperties> = { ...patch };
      delete (safePatch as Partial<BrushProperties>).stabilizerLevel;
      handleBrushPropsChange(safePatch);
    };

    const adapter: PluginCanvasHostAdapter = {
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      tileSize: DEFAULT_TILE_SIZE,
      acl: {
        user: userRef.current ?? user ?? null,
        isGuest,
        canvasMember,
      },
      getLayers: getOverlayLayers,
      getActiveLayerId: () => activeLayerRef.current?.id ?? null,
      setActiveLayer: (layerId) => {
        onSelectLayer?.(layerId);
      },
      getBrush: readBrushState,
      setBrush: applyBrushPatch,
      createLayer: async (opts) => {
        if (!onCreateLayer) return null;
        const created = await onCreateLayer(
          opts.name,
          opts.blendMode,
          opts.layerType,
          opts.aboveLayerId,
          opts.parentId,
          { select: opts.select },
        );
        if (!created) return null;
        const withProps: LayerModel = { ...created, opacity: opts.opacity };
        if (opts.opacity !== 1) {
          await onUpdateLayerProps?.(created.id, { opacity: opts.opacity });
        }
        liveOverlay.set(created.id, withProps);
        deletedOverlay.delete(created.id);
        await waitForLayerItem(created.id);
        return withProps;
      },
      updateLayerProps: async (layerId, patch) => {
        await onUpdateLayerProps?.(layerId, patch);
        const existing = getOverlayLayers().find((l) => l.id === layerId);
        if (existing) liveOverlay.set(layerId, { ...existing, ...patch });
      },
      reorderLayers: async (layerId, ascendingIds, parentIdPatch) => {
        if (parentIdPatch !== undefined) {
          await onUpdateLayerProps?.(layerId, { parentId: parentIdPatch });
          const existing = getOverlayLayers().find((l) => l.id === layerId);
          if (existing) liveOverlay.set(layerId, { ...existing, parentId: parentIdPatch });
        }
        await onReorderLayer?.(layerId, 0, ascendingIds);
        ascendingIds.forEach((id, idx) => {
          const existing = getOverlayLayers().find((l) => l.id === id);
          if (existing) liveOverlay.set(id, { ...existing, sortOrder: (idx + 1) * 10 });
        });
      },
      deleteLayer: async (layerId, opts) => {
        const res = await onDeleteLayer?.(layerId, opts);
        if (res === false) return false;
        deletedOverlay.add(layerId);
        liveOverlay.delete(layerId);
        return true;
      },
      restoreDeletedLayer: async (model, tiles, belowId) => {
        const restored = await recreateLayer(model, tiles, undefined, belowId ?? undefined);
        if (restored) {
          deletedOverlay.delete(restored.id);
          liveOverlay.set(restored.id, restored);
        }
        return restored;
      },
      getOccupiedTiles: (layerId) => manager.occupiedTiles(layerId),
      readLayerTile: async (layerId, col, row) => {
        const tx = col * DEFAULT_TILE_SIZE;
        const ty = row * DEFAULT_TILE_SIZE;
        const w = Math.min(DEFAULT_TILE_SIZE, canvas.width - tx);
        const h = Math.min(DEFAULT_TILE_SIZE, canvas.height - ty);
        const [buf] = await manager.readAsync(layerId, [{ x: tx, y: ty, w, h }], 'after');
        return buf ?? new Uint8Array(w * h * 4);
      },
      readLayerRect: async (layerId, rect) => {
        const [buf] = await manager.readAsync(layerId, [{ x: rect.x, y: rect.y, w: rect.width, h: rect.height }], 'after');
        return buf ?? new Uint8Array(rect.width * rect.height * 4);
      },
      readCompositeRect: async (rect, includeBackground) => {
        const [buf] = await manager.readCompositeRegionsAsync([{ x: rect.x, y: rect.y, w: rect.width, h: rect.height }], includeBackground);
        return buf ?? new Uint8Array(rect.width * rect.height * 4);
      },
      applyLayerTiles: (layerId, tiles) => {
        manager.applyTiles(layerId, tiles);
        requestRenderRef.current();
      },
      commitTilePatch: (layerId, tiles, desc, beforeTiles) => {
        commitTilePatch(layerId, tiles, false, desc, false, beforeTiles);
      },
      pushUndoOp: (op) => {
        scopedUndoRef.current.push(op);
      },
      onTransactionCommitted: () => {
        updateUndoRedoState();
        requestRenderRef.current();
      },
      selection: selectionEngineRef.current
        ? createSelectionEngineBridge(selectionEngineRef.current, () => selection.refreshSelection())
        : undefined,
      timeline: timelineBridge,
    };

    return { adapter, manager };
  };

  const runPluginV2 = async (
    plugin: PluginManifestModern,
    invocation:
      | { kind: 'command'; commandId: string }
      | { kind: 'panel'; panelId: string; actionId: string; values: Record<string, unknown> },
    options?: { onSlowStart?: () => void; signal?: AbortSignal },
  ): Promise<PluginV2Result> => {
    const { adapter, manager } = createPluginHostAdapter();

    const tx = new PluginCanvasTransaction(adapter, { pluginId: plugin.id });
    const { startPluginCommandV2, startPluginPanelActionV2 } = await import('../../plugins/runPlugin');
    const ctx = {
      width: canvas!.width,
      height: canvas!.height,
      dpi: clampDpi(canvas!.dpi ?? 300),
      tileSize: DEFAULT_TILE_SIZE,
    };

    const isCollaborativeRoom = !OfflineSessionStore.isOfflineCanvas(canvas?.id);
    const v3Handler = createPluginV3RpcHandler({
      manifest: plugin,
      isCollaborativeRoom,
      signal: options?.signal,
    });
    const rpcHandler = tx.createRpcHandler(v3Handler);

    const handle = invocation.kind === 'command'
      ? startPluginCommandV2(plugin, invocation.commandId, ctx, rpcHandler, options)
      : startPluginPanelActionV2(plugin, invocation.panelId, invocation.actionId, invocation.values, ctx, rpcHandler, options);

    try {
      const result = await handle.promise;
      if (layerManagerRef.current !== manager) {
        await tx.rollback();
        throw new Error('Canvas changed during plugin execution.');
      }
      tx.commit(`Plugin: ${plugin.name}`);
      return result;
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  };
  const runPluginV2Ref = useRef(runPluginV2);
  runPluginV2Ref.current = runPluginV2;
  const createPluginHostAdapterRef = useRef(createPluginHostAdapter);
  createPluginHostAdapterRef.current = createPluginHostAdapter;
  const selectPluginToolRef = useRef(selectPluginTool);
  selectPluginToolRef.current = selectPluginTool;
  const clearPluginToolRef = useRef(clearPluginTool);
  clearPluginToolRef.current = clearPluginTool;

  const history = useRef({ undo: deps.onUndo, redo: deps.onRedo });
  history.current = { undo: deps.onUndo, redo: deps.onRedo };
  const mcpBusy = useRef(false);

  // Plugin API v3.0: auto-stop any active bridge/MCP when entering a collaborative room,
  // and handle authorized local MCP Server canvas tool calls through PluginCanvasTransaction.
  useEffect(() => {
    const isCollaborativeRoom = !OfflineSessionStore.isOfflineCanvas(canvas?.id);
    if (canvas?.id && isCollaborativeRoom) {
      void killAllPluginV3Bridges();
    }
    const desktopV3 = getDesktopPluginV3();
    if (!desktopV3) return;
    let disposed = false;
    const requestHistory = (action: 'undo' | 'redo') => {
      const callback = history.current[action];
      if (callback) return callback();
      // Use the same guarded workspace handler as the keyboard. Popping the stack alone
      // would skip applying layer, tile and selection changes.
      if (!isCanvasPresented) throw new Error('Canvas is not focused.');
      const event = new KeyboardEvent('keydown', {
        key: 'z', code: 'KeyZ', ctrlKey: true, shiftKey: action === 'redo', cancelable: true, bubbles: true,
      });
      if (window.dispatchEvent(event)) throw new Error('Workspace history unavailable.');
    };
    const unsubscribe = desktopV3.mcpServer.onCanvasRequest((req) => {
      if (mcpBusy.current) {
        desktopV3.mcpServer.sendCanvasResponse({ requestId: req.requestId, ok: false, error: 'Canvas is busy. Retry after the current tool finishes.' });
        return;
      }
      mcpBusy.current = true;
      void (async () => {
        if (!canvas?.id || !isEngineReady || !layerManagerRef.current) {
          desktopV3.mcpServer.sendCanvasResponse({
            requestId: req.requestId,
            ok: false,
            error: 'No active local canvas.',
          });
          return;
        }
        const collabNow = !OfflineSessionStore.isOfflineCanvas(canvas.id);
        if (collabNow) {
          desktopV3.mcpServer.sendCanvasResponse({
            requestId: req.requestId,
            ok: false,
            error: 'Local MCP is disabled in collaborative rooms.',
          });
          return;
        }
        const { adapter, manager } = createPluginHostAdapterRef.current();
        const tx = new PluginCanvasTransaction(adapter, { pluginId: 'local-mcp-server' });
        // Layer callbacks may record history themselves. Keep their entries with this transaction.
        const group = req.allowWrite && /^(layers\.(create|duplicate|update|reorder|delete|set_effects)|timeline\.configure|keyframes\.(set|remove|clear)|animation\.(inbetween|auto_color|create_folder|add_cel)|camera\.set)$/.test(req.toolName)
          ? scopedUndoRef.current : null;
        group?.beginGroup(tx.groupId);
        const hostExtras = {
          createAnimationFolder: async ({ name, celCount = 1 }: { name?: string; celCount?: number }) => {
            const fps = animEngineRef.current?.getFps() ?? animFolder?.meta?.animation?.fps ?? 12;
            const folder = await onCreateLayer?.(name || 'Animation Folder', 'normal', 'group', null, null, {
              meta: { animation: { fps, holdLast: true } },
              select: false,
            });
            if (!folder) throw new Error('Failed to create animation folder.');
            const celIds: string[] = [];
            let prevId: string = folder.id;
            for (let i = 0; i < celCount; i++) {
              const cel = await onCreateLayer?.(`${i + 1}`, 'normal', 'raster', prevId, folder.id, { select: false });
              if (cel) {
                celIds.push(cel.id);
                prevId = cel.id;
              }
            }
            return { folderId: folder.id, celIds };
          },
          addAnimationCel: async ({ folderId, name, frame, hold }: { folderId: string; name?: string; frame?: number; hold?: number }) => {
            const folder = layersRef.current.find((l) => l.id === folderId);
            if (!folder || !isAnimationFolder(folder)) throw new Error('Animation folder not found.');
            const existing = layersRef.current.filter((l) => l.parentId === folderId && l.layerType !== 'mask');
            const afterId = existing[existing.length - 1]?.id ?? folderId;
            const cel = await onCreateLayer?.(name || String(existing.length + 1), 'normal', 'raster', afterId, folderId, {
              ...(hold ? { meta: { cel: { hold } } } : {}),
              select: false,
            });
            if (!cel) throw new Error('Failed to create animation cel.');
            const targetFrame = frame ?? animEngineRef.current?.getTime() ?? workspaceRuntimeStore.getAnimFrame();
            return { layerId: cel.id, folderId, frame: targetFrame };
          },
          getCameraState: () => {
            const cameras = layersRef.current
              .filter((l) => Boolean(l.meta?.camera))
              .map((l) => ({ id: l.id, name: l.name, isVisible: l.isVisible, camera: l.meta?.camera ?? null }));
            const currentFrame = animEngineRef.current?.getTime() ?? workspaceRuntimeStore.getAnimFrame();
            return { enabled: cameras.length > 0, currentFrame, cameras };
          },
          setCameraState: async (input: Record<string, unknown>) => {
            let camLayer = layersRef.current.find((l) => Boolean(l.meta?.camera));
            if (!camLayer) {
              if (input.enabled === false) return { enabled: false };
              const initialW = typeof input.width === 'number' && Number.isFinite(input.width) ? Math.max(8, Math.round(input.width)) : canvas.width;
              const initialH = typeof input.height === 'number' && Number.isFinite(input.height) ? Math.max(8, Math.round(input.height)) : canvas.height;
              camLayer = (await onCreateLayer?.('2D Camera', 'normal', 'group', null, null, {
                meta: { camera: { width: initialW, height: initialH } },
                select: false,
              })) ?? undefined;
              if (!camLayer) throw new Error('Failed to create 2D camera layer.');
            }
            const prevCam = camLayer.meta?.camera ?? { width: canvas.width, height: canvas.height };
            const nextCam = {
              ...prevCam,
              width: typeof input.width === 'number' && Number.isFinite(input.width) ? Math.max(8, Math.round(input.width)) : prevCam.width,
              height: typeof input.height === 'number' && Number.isFinite(input.height) ? Math.max(8, Math.round(input.height)) : prevCam.height,
              ...(typeof input.x === 'number' && Number.isFinite(input.x) ? { x: input.x } : {}),
              ...(typeof input.y === 'number' && Number.isFinite(input.y) ? { y: input.y } : {}),
              ...(typeof input.scale === 'number' && Number.isFinite(input.scale) ? { scale: Math.max(0.05, Math.min(20, input.scale)) } : {}),
              ...(typeof input.rotation === 'number' && Number.isFinite(input.rotation) ? { rotation: input.rotation } : {}),
            };
            const nextMeta = { ...(camLayer.meta ?? {}), camera: nextCam };
            await onUpdateLayerProps?.(camLayer.id, {
              ...(typeof input.enabled === 'boolean' ? { isVisible: input.enabled } : {}),
              meta: nextMeta,
            });
            return { layerId: camLayer.id, camera: nextCam, enabled: input.enabled !== false };
          },
          setLayerEffects: async (targetLayerId: string, effects: LayerEffectsMeta | null) => {
            const target = layersRef.current.find((l) => l.id === targetLayerId);
            if (!target) throw new Error('Layer not found.');
            if (target.isLocked) throw new Error('Layer is locked.');
            const nextMeta = { ...(target.meta ?? {}), effects };
            await onUpdateLayerProps?.(targetLayerId, { meta: nextMeta });
            return { layerId: targetLayerId, effects };
          },
        };
        try {
          const { result, mutated } = await executeMcpCanvasTool({
            tx,
            hostExtras,
            canvasInfo: {
              width: canvas.width,
              height: canvas.height,
              dpi: clampDpi(canvas.dpi ?? 300),
              tileSize: DEFAULT_TILE_SIZE,
            },
            toolName: req.toolName,
            args: req.args,
            allowWrite: req.allowWrite,
            isCollaborativeRoom: collabNow,
            onUndo: () => requestHistory('undo'),
            onRedo: () => requestHistory('redo'),
          });
          if (disposed || layerManagerRef.current !== manager || !OfflineSessionStore.isOfflineCanvas(canvas.id)) {
            throw new Error('Canvas changed during MCP execution.');
          }
          if (mutated) {
            tx.commit(`MCP: ${req.toolName}`);
          } else {
            await tx.rollback();
          }
          desktopV3.mcpServer.sendCanvasResponse({
            requestId: req.requestId,
            ok: true,
            result,
          });
        } catch (err) {
          await tx.rollback();
          desktopV3.mcpServer.sendCanvasResponse({
            requestId: req.requestId,
            ok: false,
            error: err instanceof Error ? err.message : 'MCP canvas tool failed.',
          });
        } finally {
          group?.endGroup();
        }
      })().catch(error => {
        desktopV3.mcpServer.sendCanvasResponse({ requestId: req.requestId, ok: false, error: String(error) });
      }).finally(() => { mcpBusy.current = false; });
    });
    return () => { disposed = true; unsubscribe(); };
  }, [canvas?.id, canvas?.width, canvas?.height, canvas?.dpi, isEngineReady, isCanvasPresented]);

  useLayoutEffect(() => {
    if (!canvas?.id || !isCanvasPresented || !isEngineReady || !onRegisterPluginAccess) return;
    onRegisterPluginAccess({
      canvasId: canvas.id,
      apply: (action) => pluginActionRef.current(action),
      runV2Command: (plugin, commandId, options) =>
        runPluginV2Ref.current(plugin, { kind: 'command', commandId }, options),
      runV2PanelAction: (plugin, panelId, actionId, values, options) =>
        runPluginV2Ref.current(plugin, { kind: 'panel', panelId, actionId, values }, options),
      selectPluginTool: (pluginId, toolId) => selectPluginToolRef.current(pluginId, toolId),
      clearPluginTool: () => clearPluginToolRef.current(),
    });
    return () => onRegisterPluginAccess(null);
  }, [canvas?.id, isCanvasPresented, isEngineReady, onRegisterPluginAccess]);

  return { createPluginHostAdapter };
}
