import {
  LayerModel,
  decompressTileBuffer,
  DEFAULT_TILE_SIZE,
  isPaperTextureVisible,
  normalizePaperTexture,
  renderVectorStrokeToCanvas,
  type CanvasPaperTexture,
} from '@atelier/shared';
import { bakePaperTextureIntoCanvas, loadPaperTexture } from './paperTexture';
import { renderVectorBrushStrokeToCanvas } from './vectorBrushRenderer';
import { animationDisplay } from './AnimationEngine';
import { scaledTileRect } from './luminaHistory';
import { replayPlaces, replayResizeOf, settleReplayWithSnapshot, type ReplayPlace } from './replayResize';
import { historyTilesFromWebp } from './luminaHistoryWebp';
import { compositeLayers, type LayerCanvasItem } from './layerComposite';
import { readyFilterMaskImages, withoutFilterMasks, withScaledFilterMasks } from './filterMaskBake';
import { ApiService } from '../services/api';
import { getUserColor } from '../utils/userColors';
import {
  computeSeekReplayPlan,
  extractOpCursorTarget,
  filterTimeLapseOps,
  isMaskTimeLapseOp,
  normalizeReplayTileBytes,
  reconcileTimeLapseOpsWithSnapshot,
  ReplayParticipantInfo,
  resolveTileDimensions,
  unpremultiplyRgba,
} from './timeLapseHelpers';
import {
  buildVideoRecorderCandidates,
  buildWebCodecsCandidates,
  computeFrameDurationUs,
  computeFrameTimestampUs,
  createMediaRecorderForStream,
  createScaledRecordingSurface,
  getVideoBitrateForResolution,
  isWebCodecsVideoEncoderAvailable,
  stopMediaStream,
  unwrapMediaRecorderError,
  type VideoExportFormat,
  type VideoExportResolution,
  type VideoRecorderCandidate,
  type WebCodecsVideoCandidate,
} from './videoExport';
import { androidFileBridge, createVideoBlobTarget } from './androidExport';
import {
  DEFAULT_TIMELAPSE_FINISH,
  computeReplayMemoryBudgetedEdge,
  computeReplayOpsPerSec,
  computeReplayWorkSize,
  createFinishSurface,
  endHoldMs,
  normalizeTimeLapseFinish,
  pacedOpTarget,
  scaleLayerEffectsForWorkScale,
  timeLapseCropRect,
  type TimeLapseFinish,
} from './timeLapseFinish';

export type ReplayStatus =
  | 'idle'
  | 'loading'
  | 'playing'
  | 'paused'
  | 'completed'
  | 'recording'
  | 'error';

export type { ReplayParticipantInfo } from './timeLapseHelpers';

export interface ReplayProgress {
  currentOpIndex: number;
  totalOps: number;
  currentSeq: number;
  progressPercent: number;
  status: ReplayStatus;
  loadedOps?: number;
  expectedTotalOps?: number;
  error?: string | null;
}

export interface ReplayEngineOptions {
  onProgress?: (progress: ReplayProgress) => void;
  onStatusChange?: (status: ReplayStatus) => void;
  onParticipantsChange?: (participants: ReplayParticipantInfo[]) => void;
  showCursors?: boolean;
}

export interface SeedParticipantInput {
  userId: string;
  displayName?: string | null;
  avatarUrl?: string | null;
  color?: string | null;
}

interface ReplayCursorState {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  color: string;
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  brushSize: number;
  brushColor: string;
  isEraser: boolean;
  isDrawing: boolean;
  lastOpIndex: number;
  lastActiveAt: number;
}

const CURSOR_HOLD_MS = 1000;
const CURSOR_FADE_MS = 700;
const CURSOR_WINDOW_OPS = 25;
/** Max long edge for live replay preview working canvases (keeps 6K-8K multi-layer RAM under ~300 MB). */
const REPLAY_PREVIEW_MAX_LONG_EDGE = 1280;

export class TimeLapseEngine {
  private canvasId: string = '';
  private width: number = 2048;
  private height: number = 2048;
  private workWidth: number = 1280;
  private workHeight: number = 1280;
  private workScale: number = 1;
  private bgColor: string = '#FFFFFF';
  private layers: LayerModel[] = [];
  private knownLayerIds: Set<string> = new Set();
  private maskLayerIds: Set<string> = new Set();
  private maskLayersByParent: Map<string, LayerModel> = new Map();
  private maskSnapshotTiles: Map<string, readonly any[]> = new Map();
  private maskCanvases: Map<string, HTMLCanvasElement> = new Map();
  private clipAnchorLayerIds: Set<string> = new Set();
  private scaledLayersCache: { scale: number; layers: LayerModel[] } | null = null;
  private ops: any[] = [];
  /** Dynamic replay state for paper color, paper texture & per-layer visibility/opacity/blendMode */
  private replayBgColor: string = '#FFFFFF';
  private initialReplayBgColor: string = '#FFFFFF';
  private finalPaperTexture: CanvasPaperTexture = normalizePaperTexture(null);
  private initialReplayPaperTexture: CanvasPaperTexture = normalizePaperTexture(null);
  private replayPaperTexture: CanvasPaperTexture = normalizePaperTexture(null);
  private finalLayerState = new Map<string, { isVisible: boolean; opacity: number; blendMode: LayerModel['blendMode'] }>();
  private initialLayerState = new Map<string, { isVisible: boolean; opacity: number; blendMode: LayerModel['blendMode'] }>();
  private replayLayerState = new Map<string, { isVisible: boolean; opacity: number; blendMode: LayerModel['blendMode'] }>();
  private layerParentById = new Map<string, string | null>();
  /** Legacy hidden layers/groups without explicit LAYER_META ops: temporarily shown while drawn so drafts & lineart remain visible */
  private legacyHiddenIds = new Set<string>();
  private legacyRevealedIds = new Set<string>();
  private forceFinalVisibility = false;

  // Rendering canvases
  private previewCanvas: HTMLCanvasElement;
  private previewCtx: CanvasRenderingContext2D;
  private layerCanvases: Map<string, { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D }> = new Map();
  private nonEmptyLayers: Set<string> = new Set();
  private emptyCanvas: HTMLCanvasElement;

  // Tile decode pooling
  private scratchRgba = new Uint8Array(DEFAULT_TILE_SIZE * DEFAULT_TILE_SIZE * 4);
  private imageDataPool: Map<string, ImageData> = new Map();

  // Participants, avatars & active painter cursors
  private seedParticipants: Map<string, SeedParticipantInput> = new Map();
  private participants: Map<string, ReplayParticipantInfo> = new Map();
  private avatarImages: Map<string, HTMLImageElement | 'loading' | 'error'> = new Map();
  private activeCursors: Map<string, ReplayCursorState> = new Map();
  private showCursors: boolean = true;

  // Loading & error state
  private abortController: AbortController | null = null;
  private loadedOps: number = 0;
  private expectedTotalOps: number = 0;
  private errorMessage: string | null = null;

  // Playback state
  private status: ReplayStatus = 'idle';
  private currentOpIndex: number = 0;
  private speed: number = 4;
  private animationFrameId: number | null = null;
  private lastStepTimestamp: number = 0;
  private opCarry: number = 0;

  // Video recording
  private mediaRecorder: MediaRecorder | null = null;
  private recordingStream: MediaStream | null = null;
  private recordingCancelled: boolean = false;
  private previewFlattened = false;

  private options: ReplayEngineOptions;

  constructor(previewCanvas: HTMLCanvasElement, options: ReplayEngineOptions = {}) {
    this.previewCanvas = previewCanvas;
    const ctx = previewCanvas.getContext('2d');
    if (!ctx) throw new Error('Could not get 2D rendering context for preview canvas');
    this.previewCtx = ctx;
    this.options = options;
    this.showCursors = options.showCursors ?? true;
    this.emptyCanvas = document.createElement('canvas');
    this.emptyCanvas.width = 1;
    this.emptyCanvas.height = 1;
  }

  public getStatus(): ReplayStatus {
    return this.status;
  }

  public getOpsCount(): number {
    return this.ops.length;
  }

  public getCurrentOpIndex(): number {
    return this.currentOpIndex;
  }

  public setSpeed(speed: number) {
    this.speed = Math.max(1, speed);
  }

  public getSpeed(): number {
    return this.speed;
  }

  public getError(): string | null {
    return this.errorMessage;
  }

  public getParticipants(): ReplayParticipantInfo[] {
    return Array.from(this.participants.values()).sort(
      (a, b) => (b.opCount ?? 0) - (a.opCount ?? 0)
    );
  }

  public setShowCursors(show: boolean) {
    if (this.showCursors === show) return;
    this.showCursors = show;
    this.compositePreview();
  }

  public setSeedParticipants(entries: SeedParticipantInput[]) {
    this.seedParticipants.clear();
    for (const entry of entries) {
      if (!entry?.userId) continue;
      this.seedParticipants.set(entry.userId, entry);
      const existing = this.participants.get(entry.userId);
      if (existing) {
        if (!existing.displayName || existing.displayName === '畫師') {
          if (entry.displayName) existing.displayName = entry.displayName;
        }
        if (!existing.avatarUrl && entry.avatarUrl) {
          existing.avatarUrl = entry.avatarUrl;
          this.preloadAvatar(entry.userId, entry.avatarUrl);
        }
        if (entry.color) existing.color = entry.color;
      }
    }
    this.options.onParticipantsChange?.(this.getParticipants());
  }

  /**
   * Initializes and loads all operations for a canvas via paginated MessagePack streaming
   */
  public async loadCanvasHistory(
    canvasId: string,
    width: number,
    height: number,
    bgColor: string,
    layers: LayerModel[],
    seedParticipants: SeedParticipantInput[] = []
  ): Promise<number> {
    this.abortController?.abort();
    const controller = new AbortController();
    this.abortController = controller;

    this.stop();
    this.canvasId = canvasId;
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.bgColor = bgColor || '#FFFFFF';
    this.layers = [...layers]
      .filter((l) => l.layerType !== 'mask')
      .sort((a, b) => a.sortOrder - b.sortOrder);
    this.knownLayerIds = new Set(this.layers.map((l) => l.id));
    this.maskLayerIds = new Set(layers.filter((l) => l.layerType === 'mask').map((l) => l.id));
    this.maskLayersByParent.clear();
    for (const l of layers) {
      if (l.layerType === 'mask' && l.parentId) {
        this.maskLayersByParent.set(l.parentId, l);
      }
    }
    this.maskSnapshotTiles.clear();
    this.scaledLayersCache = null;
    void readyFilterMaskImages(layers);
    this.rebuildClipAnchorSet();
    this.releaseLayerCanvases();
    this.imageDataPool.clear();
    this.activeCursors.clear();
    this.participants.clear();
    this.loadedOps = 0;
    this.expectedTotalOps = 0;
    this.errorMessage = null;
    this.ops = [];

    this.setSeedParticipants(seedParticipants);
    this.configureWorkingSize(this.replayEdge());
    this.clearAll();
    this.setStatus('loading');
    this.emitProgress();

    try {
      const [res, snapRes] = await Promise.all([
        ApiService.getTimeLapseOps(canvasId, {
          signal: controller.signal,
          onProgress: (loaded, total) => {
            if (controller.signal.aborted) return;
            this.loadedOps = loaded;
            this.expectedTotalOps = total;
            this.emitProgress();
          },
        }),
        this.knownLayerIds.size > 0 ? ApiService.getSnapshot(canvasId).catch(() => null) : Promise.resolve(null),
      ]);

      if (controller.signal.aborted) return 0;

      // Capture active mask layer tiles from the canvas snapshot so masked regions stay properly clipped
      // throughout replay & video export without drawing mask strokes as visible raster pixels.
      this.maskSnapshotTiles.clear();
      const snapLayers = snapRes?.bundle?.layers;
      if (Array.isArray(snapLayers) && this.maskLayersByParent.size > 0) {
        const activeMaskIds = new Set(Array.from(this.maskLayersByParent.values()).map((m) => m.id));
        for (const sl of snapLayers) {
          if (sl?.layerId && activeMaskIds.has(sl.layerId) && Array.isArray(sl.tiles) && sl.tiles.length > 0) {
            this.maskSnapshotTiles.set(sl.layerId, sl.tiles);
          }
        }
      }
      this.rebuildMaskCanvases();

      const rawOps = Array.isArray(res?.ops) ? res.ops : [];
      const filtered = filterTimeLapseOps(rawOps, layers);
      const hasWebpTiles = filtered.ops.some((op) =>
        Array.isArray(op?.payload?.tiles) && op.payload.tiles.some((t: any) => t?.compression === 'webp'));
      const decodedOps = hasWebpTiles ? await historyTilesFromWebp(filtered.ops) : filtered.ops;
      if (controller.signal.aborted) return 0;
      const drawnLayerIds = new Set([...this.knownLayerIds].filter((id) => !filtered.maskLayerIds.has(id)));
      const settled = settleReplayWithSnapshot(
        reconcileTimeLapseOpsWithSnapshot(decodedOps, snapRes?.bundle, rawOps), snapLayers, drawnLayerIds, this.width, this.height);
      const places = replayPlaces(settled, this.width, this.height);
      this.ops = settled.map((op, i) => (places[i].epoch > 0 ? { ...op, place: places[i] } : op));
      this.maskLayerIds = filtered.maskLayerIds;
      this.initReplayMetaTimeline();
      this.loadedOps = this.ops.length;
      this.expectedTotalOps = this.ops.length;
      this.buildParticipantsIndex(res?.participants || {});
      this.currentOpIndex = 0;
      this.setStatus(this.ops.length > 0 ? 'paused' : 'idle');
      this.emitProgress();
      return this.ops.length;
    } catch (err: any) {
      if (controller.signal.aborted || err?.name === 'AbortError') {
        return 0;
      }
      console.error('[TimeLapseEngine] Failed to fetch operations history:', err);
      this.ops = [];
      this.errorMessage = err?.message || '載入歷史操作日誌失敗，請稍後重試';
      this.currentOpIndex = 0;
      this.setStatus('error');
      this.emitProgress();
      return 0;
    }
  }

  private buildParticipantsIndex(
    serverParticipants: Record<string, { userId: string; displayName: string; avatarUrl: string | null }>
  ) {
    this.participants.clear();
    const counts = new Map<string, number>();
    for (const op of this.ops) {
      if (!op?.userId) continue;
      counts.set(op.userId, (counts.get(op.userId) ?? 0) + 1);
    }

    const allIds = new Set<string>([
      ...Object.keys(serverParticipants),
      ...counts.keys(),
    ]);

    for (const userId of allIds) {
      const serverInfo = serverParticipants[userId];
      const seedInfo = this.seedParticipants.get(userId);
      const displayName =
        (seedInfo?.displayName && seedInfo.displayName !== '畫師' ? seedInfo.displayName : null) ||
        serverInfo?.displayName ||
        seedInfo?.displayName ||
        '畫師';
      const avatarUrl = serverInfo?.avatarUrl ?? seedInfo?.avatarUrl ?? null;
      const color = seedInfo?.color || getUserColor(userId).hex;
      const info: ReplayParticipantInfo = {
        userId,
        displayName,
        avatarUrl,
        color,
        opCount: counts.get(userId) ?? 0,
      };
      this.participants.set(userId, info);
      if (avatarUrl) {
        this.preloadAvatar(userId, avatarUrl);
      }
    }

    this.options.onParticipantsChange?.(this.getParticipants());
  }

  private resolveParticipant(userId: string, op?: any): ReplayParticipantInfo {
    let info = this.participants.get(userId);
    if (!info) {
      const seed = this.seedParticipants.get(userId);
      info = {
        userId: userId || 'unknown',
        displayName: seed?.displayName || op?.displayName || '畫師',
        avatarUrl: seed?.avatarUrl ?? null,
        color: seed?.color || getUserColor(userId).hex,
        opCount: 0,
      };
      this.participants.set(info.userId, info);
      if (info.avatarUrl) this.preloadAvatar(info.userId, info.avatarUrl);
    }
    return info;
  }

  private preloadAvatar(userId: string, avatarUrl: string) {
    if (typeof Image === 'undefined' || !avatarUrl) return;
    const prev = this.avatarImages.get(userId);
    if (prev && prev !== 'error') {
      if (prev instanceof HTMLImageElement && prev.src === avatarUrl) return;
    }
    this.avatarImages.set(userId, 'loading');
    const img = new Image();
    if (!avatarUrl.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => {
      this.avatarImages.set(userId, img);
      if (this.status === 'paused' || this.status === 'completed') {
        this.compositePreview();
      }
    };
    img.onerror = () => {
      this.avatarImages.set(userId, 'error');
    };
    img.src = avatarUrl;
  }

  private rebuildClipAnchorSet() {
    this.clipAnchorLayerIds.clear();
    // Group siblings by parentId in sortOrder; if any sibling has clipToBelow, preserve its anchor base
    // even while the base has no pixels yet so LayerTree.clipBase never binds to the wrong layer below.
    const byParent = new Map<string, LayerModel[]>();
    for (const l of this.layers) {
      const key = l.parentId ?? '__root__';
      let list = byParent.get(key);
      if (!list) {
        list = [];
        byParent.set(key, list);
      }
      list.push(l);
    }
    for (const siblings of byParent.values()) {
      for (let i = 1; i < siblings.length; i++) {
        if (siblings[i].clipToBelow) {
          let anchor = i - 1;
          while (anchor > 0 && siblings[anchor].clipToBelow) anchor--;
          this.clipAnchorLayerIds.add(siblings[anchor].id);
        }
      }
    }
  }

  private releaseMaskCanvases() {
    for (const canvas of this.maskCanvases.values()) {
      canvas.width = 0;
      canvas.height = 0;
    }
    this.maskCanvases.clear();
  }

  private rebuildMaskCanvases() {
    this.releaseMaskCanvases();
    if (this.maskSnapshotTiles.size === 0 || this.workWidth <= 0 || this.workHeight <= 0) return;
    for (const [maskId, tiles] of this.maskSnapshotTiles.entries()) {
      const c = document.createElement('canvas');
      c.width = this.workWidth;
      c.height = this.workHeight;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        c.width = 0;
        c.height = 0;
        continue;
      }
      for (const t of tiles) {
        this.applyTileToContext(ctx, t);
      }
      this.maskCanvases.set(maskId, c);
    }
  }

  private releaseLayerCanvases() {
    for (const { canvas } of this.layerCanvases.values()) {
      canvas.width = 0;
      canvas.height = 0;
    }
    this.layerCanvases.clear();
    this.nonEmptyLayers.clear();
    this.releaseMaskCanvases();
  }

  private replayEdge(candidate?: { width: number; height: number }) {
    const mobile = Boolean(androidFileBridge());
    const count = this.layers.filter(l =>
      l.layerType !== 'group' && (candidate !== undefined || l.layerType !== 'adjustment')
    ).length;
    return computeReplayMemoryBudgetedEdge(
      this.width, this.height, count + (mobile ? this.maskLayerIds.size : 0),
      candidate ? Math.max(candidate.width, candidate.height) : REPLAY_PREVIEW_MAX_LONG_EDGE,
      candidate ? (mobile ? 256 : 480) : (mobile ? 160 : 300),
      mobile ? 64 : 720,
    );
  }

  private releaseReplayBuffers() {
    this.releaseLayerCanvases();
    this.scaledLayersCache = null;
    if (this.scaledTileCanvas) {
      this.scaledTileCanvas.width = 0;
      this.scaledTileCanvas.height = 0;
      this.scaledTileCanvas = null;
    }
    this.imageDataPool.clear();
    this.activeCursors.clear();
  }

  // Leave the composited frame visible until the user actually resumes replay.
  public prepareForVideoSave() {
    if (!androidFileBridge() || this.previewFlattened) return;
    if (this.status === 'playing') this.pause();
    this.previewFlattened = true;
    this.releaseReplayBuffers();
  }

  private configureWorkingSize(maxLongEdge: number) {
    const next = computeReplayWorkSize(this.width, this.height, maxLongEdge);
    const changed = next.width !== this.workWidth || next.height !== this.workHeight;
    this.workWidth = next.width;
    this.workHeight = next.height;
    this.workScale = next.scale;
    if (changed || this.previewFlattened) {
      this.previewFlattened = false;
      this.scaledLayersCache = null;
      this.releaseLayerCanvases();
      this.rebuildMaskCanvases();
    }
    if (this.previewCanvas.width !== this.workWidth || this.previewCanvas.height !== this.workHeight) {
      this.previewCanvas.width = this.workWidth;
      this.previewCanvas.height = this.workHeight;
    }
  }

  private ensureLayerCanvas(layerId: string): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
    if (this.maskLayerIds.has(layerId)) return null;
    if (this.knownLayerIds.size > 0 && !this.knownLayerIds.has(layerId)) return null;
    const existing = this.layerCanvases.get(layerId);
    if (existing) return existing;

    const c = document.createElement('canvas');
    c.width = this.workWidth;
    c.height = this.workHeight;
    // Software-backed 2D canvas at bounded working resolution avoids Chromium Skia GPU CoW texture bloat
    // when replaying thousands of putImageData + drawImage tiles across 50+ layers.
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const entry = { canvas: c, ctx };
    this.layerCanvases.set(layerId, entry);

    if (!this.knownLayerIds.has(layerId)) {
      this.knownLayerIds.add(layerId);
      const maxOrder = this.layers.reduce((acc, l) => Math.max(acc, l.sortOrder), 0);
      this.layers.push({
        id: layerId,
        canvasId: this.canvasId,
        parentId: null,
        ownerId: null,
        name: '歷史圖層',
        layerType: 'raster',
        blendMode: 'normal',
        opacity: 1,
        isVisible: true,
        isLocked: false,
        alphaLocked: false,
        clipToBelow: false,
        sortOrder: maxOrder + 10,
        aclMode: 'shared_all',
        isPublic: true,
        createdAt: 0,
        updatedAt: 0,
      });
    }

    return entry;
  }

  /**
   * Initializes replay visibility / opacity / blendMode / paper-color timelines.
   * - Layers with explicit `LAYER_META` ops replay their exact recorded transitions.
   * - Legacy hidden layers/groups (final `isVisible === false` with no recorded visibility ops,
   *   such as hidden drafts or lineart folders) are tracked in `legacyHiddenIds` so they appear
   *   once drawn and stay visible during painting until the final completed artwork showcase.
   */
  private initReplayMetaTimeline() {
    this.finalLayerState.clear();
    this.initialLayerState.clear();
    this.replayLayerState.clear();
    this.layerParentById.clear();
    this.legacyHiddenIds.clear();
    this.legacyRevealedIds.clear();
    this.forceFinalVisibility = false;

    for (const l of this.layers) {
      this.layerParentById.set(l.id, l.parentId ?? null);
      const st = { isVisible: l.isVisible !== false, opacity: l.opacity, blendMode: l.blendMode };
      this.finalLayerState.set(l.id, st);
      this.initialLayerState.set(l.id, { ...st });
    }

    let firstBgSet = false;
    let firstPaperSet = false;
    this.initialReplayBgColor = this.bgColor;
    this.finalPaperTexture = loadPaperTexture(this.canvasId);
    this.initialReplayPaperTexture = { ...this.finalPaperTexture };
    const explicitVisSeen = new Set<string>();
    const explicitOpacitySeen = new Set<string>();
    const explicitBlendSeen = new Set<string>();

    for (const op of this.ops) {
      const opType = (op?.opType || '').toUpperCase();
      if (opType === 'CANVAS_BG' && !firstBgSet) {
        if (typeof op.payload?.prevBgColor === 'string' && op.payload.prevBgColor) {
          this.initialReplayBgColor = op.payload.prevBgColor;
        }
        firstBgSet = true;
      } else if (opType === 'PAPER_TEXTURE' && !firstPaperSet) {
        if (op.payload?.prevPaper && typeof op.payload.prevPaper === 'object') {
          this.initialReplayPaperTexture = normalizePaperTexture(op.payload.prevPaper);
        }
        firstPaperSet = true;
      } else if (opType === 'LAYER_META' && op?.layerId) {
        const init = this.initialLayerState.get(op.layerId);
        if (!init) continue;
        if (typeof op.payload?.isVisible === 'boolean' && !explicitVisSeen.has(op.layerId)) {
          explicitVisSeen.add(op.layerId);
          init.isVisible = typeof op.payload?.prevIsVisible === 'boolean' ? op.payload.prevIsVisible : !op.payload.isVisible;
        }
        if (typeof op.payload?.opacity === 'number' && !explicitOpacitySeen.has(op.layerId)) {
          explicitOpacitySeen.add(op.layerId);
          if (typeof op.payload?.prevOpacity === 'number') init.opacity = op.payload.prevOpacity;
        }
        if (typeof op.payload?.blendMode === 'string' && !explicitBlendSeen.has(op.layerId)) {
          explicitBlendSeen.add(op.layerId);
          if (typeof op.payload?.prevBlendMode === 'string') init.blendMode = op.payload.prevBlendMode as LayerModel['blendMode'];
        }
      }
    }

    for (const l of this.layers) {
      if (l.isVisible === false && !explicitVisSeen.has(l.id)) {
        this.legacyHiddenIds.add(l.id);
      }
    }
    this.resetReplayMetaState();
  }

  private resetReplayMetaState() {
    this.replayBgColor = this.initialReplayBgColor;
    this.replayPaperTexture = { ...this.initialReplayPaperTexture };
    this.replayLayerState.clear();
    for (const [id, st] of this.initialLayerState) {
      this.replayLayerState.set(id, { ...st });
    }
    this.legacyRevealedIds.clear();
    this.forceFinalVisibility = false;
  }

  /** Marks a drawn layer (and any legacy-hidden ancestor group) as visible during active replay. */
  private noteLayerDrawnInReplay(layerId: string) {
    let cur: string | null = layerId;
    let guard = 0;
    while (cur && guard++ < 32) {
      if (this.legacyHiddenIds.has(cur)) {
        this.legacyRevealedIds.add(cur);
      }
      cur = this.layerParentById.get(cur) ?? null;
    }
  }

  /**
   * Clears all layer canvases and draws base canvas
   */
  private clearAll() {
    for (const { ctx } of this.layerCanvases.values()) {
      ctx.clearRect(0, 0, this.workWidth, this.workHeight);
    }
    this.nonEmptyLayers.clear();
    this.activeCursors.clear();
    this.resetReplayMetaState();
    this.compositePreview();
  }

  private getScaledLayersForWorkScale(): LayerModel[] {
    if (this.workScale >= 0.999) return this.layers;
    if (this.scaledLayersCache && this.scaledLayersCache.scale === this.workScale) {
      return this.scaledLayersCache.layers;
    }
    const scaled = this.layers.map((layer) => {
      const fx = layer.meta?.effects;
      if (!fx?.enabled) return layer;
      return {
        ...layer,
        meta: {
          ...layer.meta,
          effects: scaleLayerEffectsForWorkScale(fx, this.workScale) ?? fx,
        },
      };
    });
    this.scaledLayersCache = { scale: this.workScale, layers: scaled };
    return scaled;
  }

  /**
   * Composites all visible layer canvases onto the main preview canvas,
   * followed by active collaborator brush cursors (with avatars & names).
   */
  private compositePreview(now = performance.now()) {
    if (this.previewFlattened) return;
    const baseScaled = this.getScaledLayersForWorkScale();
    const useFinal = this.forceFinalVisibility || (this.ops.length > 0 && this.currentOpIndex >= this.ops.length);
    // Filter masks come with the finished picture: working them out on every replayed frame would stall it
    const activeLayers = baseScaled.map((base) => {
      const layer = useFinal ? withScaledFilterMasks(base, this.workScale) : withScaledFilterMasks(withoutFilterMasks(base), this.workScale);
      const target = useFinal ? this.finalLayerState.get(layer.id) : this.replayLayerState.get(layer.id);
      if (!target) return layer;
      const isVisible = !useFinal && this.legacyRevealedIds.has(layer.id) ? true : target.isVisible;
      if (isVisible === layer.isVisible && target.opacity === layer.opacity && target.blendMode === layer.blendMode) {
        return layer;
      }
      return { ...layer, isVisible, opacity: target.opacity, blendMode: target.blendMode };
    });
    const shown = animationDisplay(activeLayers, null, this.workWidth, this.workHeight);
    const items: LayerCanvasItem[] = [];
    for (const layer of shown) {
      if (layer.layerType === 'mask') continue;
      const isEmptyLeaf =
        layer.layerType !== 'group' &&
        layer.layerType !== 'adjustment' &&
        !this.nonEmptyLayers.has(layer.id) &&
        !this.clipAnchorLayerIds.has(layer.id);
      if (isEmptyLeaf) continue;
      const maskModel = this.maskLayersByParent.get(layer.id);
      const maskCanvas = maskModel ? this.maskCanvases.get(maskModel.id) : undefined;
      items.push({
        layer,
        canvas: this.layerCanvases.get(layer.id)?.canvas ?? this.emptyCanvas,
        ...(maskModel && maskCanvas
          ? {
              mask: {
                id: maskModel.id,
                canvas: maskCanvas,
                enabled: maskModel.isVisible,
                inverted: Boolean(maskModel.meta?.maskInverted),
              },
            }
          : {}),
      });
    }
    const bg = useFinal ? this.bgColor : (this.replayBgColor || this.bgColor);
    compositeLayers(items, this.workWidth, this.workHeight, bg, this.previewCanvas);
    const activePaper = useFinal ? this.finalPaperTexture : this.replayPaperTexture;
    if (isPaperTextureVisible(activePaper)) {
      bakePaperTextureIntoCanvas(this.previewCanvas, {
        ...activePaper,
        scale: Math.max(0.1, activePaper.scale * this.workScale),
      });
    }

    if (this.showCursors && this.activeCursors.size > 0) {
      this.drawPainterCursors(now);
    }
  }

  private updateCursorForOp(op: any, opIndex: number, now: number, instant = false) {
    if (!op?.userId) return;
    const place = op.place as ReplayPlace | undefined;
    const target = extractOpCursorTarget(op, place?.width ?? this.width, place?.height ?? this.height);
    if (target && place) {
      for (const p of [target, ...target.points]) {
        p.x += place.dx;
        p.y += place.dy;
      }
    }
    const info = this.resolveParticipant(op.userId, op);
    const existing = this.activeCursors.get(op.userId);

    if (!target) {
      if (existing) {
        existing.lastOpIndex = opIndex;
        existing.lastActiveAt = now;
      }
      return;
    }

    if (existing) {
      existing.displayName = info.displayName;
      existing.avatarUrl = info.avatarUrl;
      existing.color = info.color;
      if (instant) {
        existing.x = target.x;
        existing.y = target.y;
      } else {
        // Blend cleanly toward the new stroke position so brushes glide naturally
        existing.x = existing.x + (target.x - existing.x) * 0.55;
        existing.y = existing.y + (target.y - existing.y) * 0.55;
      }
      existing.targetX = target.x;
      existing.targetY = target.y;
      existing.brushSize = target.brushSize;
      existing.brushColor = target.brushColor;
      existing.isEraser = target.isEraser;
      existing.isDrawing = true;
      existing.lastOpIndex = opIndex;
      existing.lastActiveAt = now;
    } else {
      const startPt = target.points[0] ?? { x: target.x, y: target.y };
      this.activeCursors.set(op.userId, {
        userId: op.userId,
        displayName: info.displayName,
        avatarUrl: info.avatarUrl,
        color: info.color,
        x: instant ? target.x : startPt.x,
        y: instant ? target.y : startPt.y,
        targetX: target.x,
        targetY: target.y,
        brushSize: target.brushSize,
        brushColor: target.brushColor,
        isEraser: target.isEraser,
        isDrawing: true,
        lastOpIndex: opIndex,
        lastActiveAt: now,
      });
    }
  }

  private stepCursorSmoothing(now: number) {
    const isLivePlayback = this.status === 'playing' || this.status === 'recording';
    for (const [uid, cursor] of this.activeCursors.entries()) {
      cursor.x += (cursor.targetX - cursor.x) * 0.45;
      cursor.y += (cursor.targetY - cursor.y) * 0.45;
      if (isLivePlayback) {
        const ageMs = now - cursor.lastActiveAt;
        if (ageMs > CURSOR_HOLD_MS + CURSOR_FADE_MS && this.currentOpIndex - cursor.lastOpIndex > CURSOR_WINDOW_OPS) {
          this.activeCursors.delete(uid);
        } else {
          cursor.isDrawing = ageMs < 350 || this.currentOpIndex - cursor.lastOpIndex <= 2;
        }
      }
    }
  }

  private drawPainterCursors(now: number) {
    const ctx = this.previewCtx;
    ctx.save();
    if (this.workScale !== 1) ctx.scale(this.workScale, this.workScale);
    const maxDim = Math.max(this.width, this.height);
    const uiScale = Math.max(0.75, Math.min(3.5, maxDim / 1000));
    const isLivePlayback = this.status === 'playing' || this.status === 'recording';

    const cursors = Array.from(this.activeCursors.values()).sort(
      (a, b) => a.lastOpIndex - b.lastOpIndex
    );

    for (const cursor of cursors) {
      let alpha = 1;
      if (isLivePlayback) {
        const ageMs = now - cursor.lastActiveAt;
        if (ageMs > CURSOR_HOLD_MS) {
          alpha = Math.max(0, 1 - (ageMs - CURSOR_HOLD_MS) / CURSOR_FADE_MS);
        }
      }
      if (alpha <= 0.02) continue;

      ctx.save();
      ctx.globalAlpha = alpha;

      // 1. Brush footprint ring
      const ringRadius = Math.max(
        5 * uiScale,
        Math.min(110 * uiScale, (cursor.brushSize || 12) / 2)
      );
      ctx.beginPath();
      ctx.arc(cursor.x, cursor.y, ringRadius, 0, Math.PI * 2);
      ctx.fillStyle = cursor.isEraser ? 'rgba(255,255,255,0.22)' : `${cursor.color}33`;
      ctx.fill();
      ctx.lineWidth = 1.5 * uiScale;
      ctx.setLineDash([4 * uiScale, 3 * uiScale]);
      ctx.strokeStyle = cursor.isEraser ? 'rgba(30,41,59,0.85)' : cursor.color;
      ctx.stroke();
      ctx.setLineDash([]);

      // 2. Pointer arrow tip at (cursor.x, cursor.y)
      ctx.save();
      ctx.translate(cursor.x, cursor.y);
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = 4 * uiScale;
      ctx.shadowOffsetY = 1.5 * uiScale;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, 16 * uiScale);
      ctx.lineTo(4.5 * uiScale, 12.2 * uiScale);
      ctx.lineTo(8.5 * uiScale, 19.5 * uiScale);
      ctx.lineTo(11.2 * uiScale, 18 * uiScale);
      ctx.lineTo(7.2 * uiScale, 11 * uiScale);
      ctx.lineTo(12.5 * uiScale, 10.5 * uiScale);
      ctx.closePath();
      ctx.fillStyle = cursor.color;
      ctx.fill();
      ctx.lineWidth = 1.6 * uiScale;
      ctx.strokeStyle = '#FFFFFF';
      ctx.stroke();
      ctx.restore();

      // 3. Name + Avatar badge pill
      const fontSize = Math.round(11 * uiScale);
      const avatarSize = Math.round(18 * uiScale);
      const padX = Math.round(6 * uiScale);
      const padY = Math.round(4 * uiScale);
      const gap = Math.round(5 * uiScale);
      const label = cursor.displayName || '畫師';
      const toolSuffix = cursor.isEraser ? ' ⌫' : '';

      ctx.font = `700 ${fontSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
      const textWidth = ctx.measureText(label + toolSuffix).width;
      const pillW = padX * 2 + avatarSize + gap + textWidth;
      const pillH = avatarSize + padY * 2;
      const margin = 6 * uiScale;

      let pillX = cursor.x + 12 * uiScale;
      let pillY = cursor.y + 16 * uiScale;
      if (pillX + pillW > this.width - margin) {
        pillX = Math.max(margin, cursor.x - pillW - 8 * uiScale);
      }
      if (pillY + pillH > this.height - margin) {
        pillY = Math.max(margin, cursor.y - pillH - 8 * uiScale);
      }
      pillX = Math.max(margin, Math.min(this.width - pillW - margin, pillX));
      pillY = Math.max(margin, Math.min(this.height - pillH - margin, pillY));

      const radius = pillH / 2;
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = 6 * uiScale;
      ctx.shadowOffsetY = 2 * uiScale;
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, radius);
      ctx.fillStyle = cursor.color;
      ctx.fill();
      ctx.lineWidth = 1.2 * uiScale;
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.stroke();
      ctx.restore();

      // Avatar circle
      const avCx = pillX + padX + avatarSize / 2;
      const avCy = pillY + pillH / 2;
      const avR = avatarSize / 2;
      const imgEntry = this.avatarImages.get(cursor.userId);
      const hasLoadedImg =
        imgEntry instanceof HTMLImageElement && imgEntry.complete && imgEntry.naturalWidth > 0;

      ctx.save();
      ctx.beginPath();
      ctx.arc(avCx, avCy, avR, 0, Math.PI * 2);
      ctx.clip();
      if (hasLoadedImg) {
        const iw = imgEntry.naturalWidth;
        const ih = imgEntry.naturalHeight;
        const side = Math.min(iw, ih);
        const sx = (iw - side) / 2;
        const sy = (ih - side) / 2;
        ctx.drawImage(
          imgEntry,
          sx,
          sy,
          side,
          side,
          avCx - avR,
          avCy - avR,
          avatarSize,
          avatarSize
        );
      } else {
        ctx.fillStyle = 'rgba(0,0,0,0.28)';
        ctx.fillRect(avCx - avR, avCy - avR, avatarSize, avatarSize);
        ctx.fillStyle = '#FFFFFF';
        ctx.font = `800 ${Math.round(fontSize * 0.85)}px system-ui, -apple-system, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label.charAt(0).toUpperCase(), avCx, avCy + 0.5 * uiScale);
      }
      ctx.restore();

      // White ring around avatar
      ctx.beginPath();
      ctx.arc(avCx, avCy, avR, 0, Math.PI * 2);
      ctx.lineWidth = 1.2 * uiScale;
      ctx.strokeStyle = 'rgba(255,255,255,0.75)';
      ctx.stroke();

      // Display name text
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `700 ${fontSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label + toolSuffix, pillX + padX + avatarSize + gap, pillY + pillH / 2 + 0.5 * uiScale);

      ctx.restore();
    }
    ctx.restore();
  }

  /**
   * Starts playback from current position
   */
  public play() {
    if (this.ops.length === 0) return;
    if (this.currentOpIndex >= this.ops.length) {
      this.seek(0);
    } else if (this.previewFlattened) {
      this.seek(this.currentOpIndex);
    }
    this.setStatus('playing');
    this.lastStepTimestamp = performance.now();
    this.opCarry = 0;
    this.scheduleNextStep();
  }

  /**
   * Pauses playback
   */
  public pause() {
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
    if (this.status !== 'loading' && this.status !== 'error') {
      this.setStatus('paused');
    }
    this.emitProgress();
  }

  /**
   * Stops and resets playback to op 0
   */
  public stop() {
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
    if (this.previewFlattened) this.previewCtx.clearRect(0, 0, this.workWidth, this.workHeight);
    else this.clearAll();
    this.currentOpIndex = 0;
    if (this.status !== 'loading' && this.status !== 'error') {
      this.setStatus('paused');
    }
    this.emitProgress();
  }

  /**
   * Seeks to a specific operation index using deduplicated tile replay
   */
  public seek(targetIndex: number) {
    const wasPlaying = this.status === 'playing';
    this.pause();
    if (this.previewFlattened) this.configureWorkingSize(this.replayEdge());

    const clamped = Math.max(0, Math.min(targetIndex, this.ops.length));
    this.clearAll();

    const plan = computeSeekReplayPlan(this.ops, clamped);
    for (const op of plan.sequentialOps) {
      this.executeOp(op);
    }
    for (const entry of plan.latestTiles) {
      const targetLayer = this.ensureLayerCanvas(entry.layerId);
      if (targetLayer) {
        this.applyTileToContext(targetLayer.ctx, entry.tile, entry.place);
        this.nonEmptyLayers.add(entry.layerId);
        this.noteLayerDrawnInReplay(entry.layerId);
      }
    }

    // Reconstruct recent active painter cursors at the target frame
    const now = performance.now();
    const startCursorIdx = Math.max(0, clamped - CURSOR_WINDOW_OPS);
    for (let i = startCursorIdx; i < clamped; i++) {
      this.updateCursorForOp(this.ops[i], i, now, true);
    }

    this.currentOpIndex = clamped;
    this.compositePreview(now);

    if (wasPlaying && clamped < this.ops.length) {
      this.play();
    } else {
      this.setStatus(clamped >= this.ops.length && this.ops.length > 0 ? 'completed' : 'paused');
      this.emitProgress();
    }
  }

  /**
   * Animation frame loop with speed multiplier
   */
  private scheduleNextStep() {
    if (this.status !== 'playing' && this.status !== 'recording') return;

    this.animationFrameId = requestAnimationFrame((timestamp) => {
      if (this.status !== 'playing' && this.status !== 'recording') return;

      const elapsed = Math.min(250, Math.max(0, timestamp - this.lastStepTimestamp));
      this.lastStepTimestamp = timestamp;
      this.opCarry += (elapsed * computeReplayOpsPerSec(this.speed)) / 1000;
      const opsToProcess = Math.min(512, Math.floor(this.opCarry));
      let executedAny = false;

      if (opsToProcess > 0) {
        this.opCarry -= opsToProcess;
        executedAny = this.executeOpBatch(opsToProcess, timestamp);
      }

      this.stepCursorSmoothing(timestamp);
      if (executedAny || (this.showCursors && this.activeCursors.size > 0)) {
        this.compositePreview(timestamp);
      }
      if (executedAny) {
        this.emitProgress();
      }

      if (this.currentOpIndex >= this.ops.length) {
        this.compositePreview(timestamp);
        this.setStatus('completed');
        this.emitProgress();
        return;
      }

      this.scheduleNextStep();
    });
  }

  private getPooledImageData(width: number, height: number): ImageData {
    const key = `${width}x${height}`;
    let imgData = this.imageDataPool.get(key);
    if (!imgData) {
      imgData = new ImageData(width, height);
      this.imageDataPool.set(key, imgData);
    }
    return imgData;
  }

  private scaledTileCanvas: HTMLCanvasElement | null = null;

  /** Draws an unpremultiplied tile buffer onto the working-resolution layer canvas. */
  private blitTileImageData(
    ctx: CanvasRenderingContext2D,
    imgData: ImageData,
    sw: number,
    sh: number,
    fullX: number,
    fullY: number,
    fullW: number,
    fullH: number,
  ) {
    if (this.workScale === 1 && sw === fullW && sh === fullH) {
      ctx.putImageData(imgData, fullX, fullY);
      return;
    }
    const scratch = this.scaledTileCanvas ?? (this.scaledTileCanvas = document.createElement('canvas'));
    if (scratch.width < sw || scratch.height < sh) {
      scratch.width = DEFAULT_TILE_SIZE;
      scratch.height = DEFAULT_TILE_SIZE;
    }
    const sctx = scratch.getContext('2d', { willReadFrequently: true });
    if (!sctx) return;
    sctx.putImageData(imgData, 0, 0);
    const dx0 = Math.floor(fullX * this.workScale);
    const dy0 = Math.floor(fullY * this.workScale);
    // A tile from before a crop may reach past the canvas: it is cut there, not squeezed in
    const right = Math.ceil((fullX + fullW) * this.workScale);
    const bottom = Math.ceil((fullY + fullH) * this.workScale);
    const dx1 = fullX + fullW > this.width ? right : Math.min(this.workWidth, right);
    const dy1 = fullY + fullH > this.height ? bottom : Math.min(this.workHeight, bottom);
    const dw = Math.max(1, dx1 - dx0);
    const dh = Math.max(1, dy1 - dy0);
    ctx.clearRect(dx0, dy0, dw, dh);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';
    ctx.drawImage(scratch, 0, 0, sw, sh, dx0, dy0, dw, dh);
    ctx.restore();
  }

  /** A tile a .lumina file stored scaled down (replay history): decode at its stored size, draw at working size */
  private applyScaledTileToContext(ctx: CanvasRenderingContext2D, t: any, place?: ReplayPlace) {
    const scale = Number(t.scale);
    const full = scaledTileRect(t.col, t.row, place?.width ?? this.width, place?.height ?? this.height, 1);
    const sw = Math.floor(Number(t.width));
    const sh = Math.floor(Number(t.height));
    if (full.w <= 0 || full.h <= 0 || !(sw > 0) || !(sh > 0) || sw > DEFAULT_TILE_SIZE || sh > DEFAULT_TILE_SIZE || !(scale > 0)) return;
    try {
      const bytes = normalizeReplayTileBytes(t.data);
      if (bytes.length === 0) return;
      const expectedLen = sw * sh * 4;
      const scaledComp = t.compression || 'lz4';
      const rawBytes = scaledComp === 'lz4' || scaledComp === 'ltile'
        ? decompressTileBuffer(bytes, scaledComp, expectedLen, this.scratchRgba)
        : bytes.subarray(0, expectedLen);
      if (rawBytes.length < expectedLen) return;
      const imgData = this.getPooledImageData(sw, sh);
      unpremultiplyRgba(rawBytes.subarray(0, expectedLen), imgData.data);
      this.blitTileImageData(ctx, imgData, sw, sh, full.x + (place?.dx ?? 0), full.y + (place?.dy ?? 0), full.w, full.h);
    } catch {
      // Skip corrupt tile
    }
  }

  private applyTileToContext(ctx: CanvasRenderingContext2D, t: any, place?: ReplayPlace) {
    if (!t || !t.data) return;
    if (Number(t.scale) > 0 && Number(t.scale) < 1) {
      this.applyScaledTileToContext(ctx, t, place);
      return;
    }
    const dim = resolveTileDimensions(t, place?.width ?? this.width, place?.height ?? this.height);
    if (!dim) return;

    try {
      const bytes = normalizeReplayTileBytes(t.data);
      if (bytes.length === 0) return;
      const expectedLen = dim.width * dim.height * 4;
      const compression = t.compression || 'lz4';
      const rawBytes =
        compression === 'lz4' || compression === 'ltile'
          ? decompressTileBuffer(bytes, compression, expectedLen, this.scratchRgba)
          : bytes.subarray(0, expectedLen);
      if (rawBytes.length < expectedLen) return;

      const imgData = this.getPooledImageData(dim.width, dim.height);
      unpremultiplyRgba(rawBytes.subarray(0, expectedLen), imgData.data);
      this.blitTileImageData(ctx, imgData, dim.width, dim.height, dim.x + (place?.dx ?? 0), dim.y + (place?.dy ?? 0), dim.width, dim.height);
    } catch {
      // Skip corrupt tile
    }
  }

  /**
   * Executes a batch of operations for a single frame, deduplicating overwritten tiles
   * within the same batch so high-speed playback and video export do not decompress
   * and putImageData the same (layerId, col, row) tile dozens of times in one frame.
   */
  private executeOpBatch(count: number, now: number): boolean {
    if (this.currentOpIndex >= this.ops.length || count <= 0) return false;
    if (count === 1) {
      const op = this.ops[this.currentOpIndex];
      this.executeOp(op);
      this.updateCursorForOp(op, this.currentOpIndex, now);
      this.currentOpIndex++;
      return true;
    }

    const endIdx = Math.min(this.ops.length, this.currentOpIndex + count);
    const pendingTiles = new Map<string, { layerId: string; tile: any; place?: ReplayPlace }>();

    const flushPendingTiles = () => {
      if (pendingTiles.size === 0) return;
      for (const { layerId, tile, place } of pendingTiles.values()) {
        const targetLayer = this.ensureLayerCanvas(layerId);
        if (targetLayer) {
          this.applyTileToContext(targetLayer.ctx, tile, place);
          this.nonEmptyLayers.add(layerId);
          this.noteLayerDrawnInReplay(layerId);
        }
      }
      pendingTiles.clear();
    };

    for (let idx = this.currentOpIndex; idx < endIdx; idx++) {
      const op = this.ops[idx];
      if (!op || !op.layerId || isMaskTimeLapseOp(op, this.maskLayerIds)) {
        this.updateCursorForOp(op, idx, now);
        continue;
      }
      const opType = (op.opType || '').toUpperCase();
      const tiles = op.payload?.tiles;
      if (opType !== 'LAYER_CLEAR' && !op.payload?.resize && Array.isArray(tiles) && tiles.length > 0) {
        for (const t of tiles) {
          if (t && Number.isInteger(t.col) && Number.isInteger(t.row)) {
            pendingTiles.set(`${op.layerId}\0${t.col}_${t.row}`, { layerId: op.layerId, tile: t, place: op.place });
          }
        }
      } else {
        flushPendingTiles();
        this.executeOp(op);
      }
      this.updateCursorForOp(op, idx, now);
    }

    flushPendingTiles();
    this.currentOpIndex = endIdx;
    return true;
  }

  /**
   * Executes a single operation on the designated layer canvas
   */
  private executeOp(op: any) {
    if (!op) return;
    const opType = (op.opType || '').toUpperCase();
    const payload = op.payload;

    if (opType === 'CANVAS_BG') {
      if (typeof payload?.bgColor === 'string' && payload.bgColor) {
        this.replayBgColor = payload.bgColor;
      }
      return;
    }

    if (opType === 'PAPER_TEXTURE') {
      if (payload?.paper && typeof payload.paper === 'object') {
        this.replayPaperTexture = normalizePaperTexture(payload.paper);
      }
      return;
    }

    if (opType === 'LAYER_META' && op.layerId) {
      const st = this.replayLayerState.get(op.layerId);
      if (st) {
        if (typeof payload?.isVisible === 'boolean') st.isVisible = payload.isVisible;
        if (typeof payload?.opacity === 'number') st.opacity = payload.opacity;
        if (typeof payload?.blendMode === 'string') st.blendMode = payload.blendMode as LayerModel['blendMode'];
      }
      return;
    }

    if (!op.layerId || isMaskTimeLapseOp(op, this.maskLayerIds)) return;

    const targetLayer = this.ensureLayerCanvas(op.layerId);
    if (!targetLayer) return;

    const { ctx } = targetLayer;

    if (opType === 'LAYER_CLEAR') {
      ctx.clearRect(0, 0, this.workWidth, this.workHeight);
      this.nonEmptyLayers.delete(op.layerId);
      return;
    }

    if (replayResizeOf(op)) {
      ctx.clearRect(0, 0, this.workWidth, this.workHeight);
      this.nonEmptyLayers.delete(op.layerId);
    }

    // 1. Authoritative pixel-perfect tile restoration whenever tiles are present
    // (Covers modern STROKE, ERASE, TILE_PATCH, SMART_FILL, FILL, FILTER, LIQUIFY, VECTOR_EDIT, UNDO/REDO)
    if (Array.isArray(payload?.tiles) && payload.tiles.length > 0) {
      for (const t of payload.tiles) {
        this.applyTileToContext(ctx, t, op.place);
      }
      this.nonEmptyLayers.add(op.layerId);
      this.noteLayerDrawnInReplay(op.layerId);
      return;
    }

    // 2. Legacy STROKE / ERASE fallback without tiles
    if ((opType === 'STROKE' || opType === 'ERASE') && Array.isArray(payload?.samplePoints) && payload.samplePoints.length > 0) {
      const samplePoints = payload.samplePoints;
      const brushSize = payload?.size || 16;
      const color = payload?.color || '#000000';
      const isEraser = opType === 'ERASE' || Boolean(payload?.isEraser);
      const opacity = payload?.opacity !== undefined ? payload.opacity : 1.0;

      ctx.save();
      if (this.workScale !== 1) ctx.scale(this.workScale, this.workScale);
      if (op.place) ctx.translate(op.place.dx, op.place.dy);
      if (isEraser) {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.strokeStyle = 'rgba(0,0,0,1)';
        ctx.fillStyle = 'rgba(0,0,0,1)';
      } else {
        ctx.globalCompositeOperation = 'source-over';
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.globalAlpha = opacity;
      }

      if (samplePoints.length === 1) {
        const pt = samplePoints[0];
        const rad = Math.max(1, (brushSize * (pt.pressure || 0.5)) / 2);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, rad, 0, Math.PI * 2);
        ctx.fill();
      } else {
        for (let i = 0; i < samplePoints.length - 1; i++) {
          const p1 = samplePoints[i];
          const p2 = samplePoints[i + 1];
          const avgPressure = ((p1.pressure || 0.5) + (p2.pressure || 0.5)) / 2;
          ctx.lineWidth = Math.max(1, brushSize * avgPressure);

          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.stroke();

          const r = ctx.lineWidth / 2;
          ctx.beginPath();
          ctx.arc(p2.x, p2.y, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
      this.nonEmptyLayers.add(op.layerId);
      this.noteLayerDrawnInReplay(op.layerId);
      return;
    }

    // 3. Vector strokes fallback when tiles are absent
    const addedVectors = Array.isArray(payload?.vectorAdded)
      ? payload.vectorAdded
      : payload?.vectorStroke
        ? [payload.vectorStroke]
        : null;
    if (addedVectors && addedVectors.length > 0) {
      ctx.save();
      if (this.workScale !== 1) ctx.scale(this.workScale, this.workScale);
      if (op.place) ctx.translate(op.place.dx, op.place.dy);
      for (const s of addedVectors) {
        try {
          if (s.brush) renderVectorBrushStrokeToCanvas(ctx, s);
          else renderVectorStrokeToCanvas(ctx, s);
        } catch {
          // Skip malformed vector stroke
        }
      }
      ctx.restore();
      this.nonEmptyLayers.add(op.layerId);
      this.noteLayerDrawnInReplay(op.layerId);
    }
  }

  /**
   * Records the entire replay into a WebM, MP4, or MOV short video file
   */
  public async exportTimeLapseVideo(
    format: VideoExportFormat = 'webm',
    onProgress?: (percent: number) => void,
    resolution: VideoExportResolution = '4k',
    finishInput?: Partial<TimeLapseFinish>
  ): Promise<Blob> {
    if (this.ops.length === 0) {
      throw new Error('畫布無操作紀錄可供匯出影片');
    }

    // No options keeps the old behaviour: full canvas, 1 s tail
    const finish = finishInput ? normalizeTimeLapseFinish(finishInput) : { ...DEFAULT_TIMELAPSE_FINISH, endHoldSec: 1 };
    const crop = timeLapseCropRect(this.width, this.height, finish.crop);
    const originalSpeed = this.speed;
    this.recordingCancelled = false;
    let lastError: Error | null = null;

    try {
      // Prefer offline constant-frame-rate WebCodecs + mp4-muxer (fastStart) / webm-muxer:
      // produces smooth 30fps videos with exact total duration and full seek index, faster than real-time.
      if (isWebCodecsVideoEncoderAvailable()) {
        const containerPref: 'mp4' | 'webm' = format === 'webm' ? 'webm' : 'mp4';
        const webCodecsCandidates = buildWebCodecsCandidates(crop.sw, crop.sh, containerPref, resolution);
        for (const candidate of webCodecsCandidates) {
          if (this.recordingCancelled) {
            throw new Error('縮時影片匯出已取消');
          }
          try {
            const blob = await this.encodeTimeLapseOfflineWebCodecs(candidate, onProgress, finish, originalSpeed);
            if (blob) return blob;
          } catch (err) {
            lastError = unwrapMediaRecorderError(err);
            if (this.recordingCancelled) throw lastError;
            console.warn(
              `[TimeLapseEngine] Offline VideoEncoder candidate failed (${candidate.container}/${candidate.webCodecsCodec} ${candidate.width}x${candidate.height}), trying next:`,
              lastError.message
            );
          }
        }
      }

      const candidates = buildVideoRecorderCandidates(crop.sw, crop.sh, format, resolution);
      for (let i = 0; i < candidates.length; i++) {
        if (this.recordingCancelled) {
          throw new Error('縮時影片匯出已取消');
        }
        try {
          return await this.recordTimeLapseAttempt(candidates[i], onProgress, resolution, finish, originalSpeed);
        } catch (err) {
          lastError = unwrapMediaRecorderError(err);
          if (this.recordingCancelled || i === candidates.length - 1) {
            throw lastError;
          }
          console.warn(
            `[TimeLapseEngine] Video candidate failed (${candidates[i].mimeType || 'default'} ${candidates[i].width}x${candidates[i].height}), trying fallback:`,
            lastError.message
          );
        }
      }
      throw lastError ?? new Error('無法初始化視訊編碼器');
    } finally {
      this.speed = originalSpeed;
      if (!this.recordingCancelled) {
        if (androidFileBridge()) {
          this.prepareForVideoSave();
        } else {
          const prevIdx = this.currentOpIndex;
          this.configureWorkingSize(this.replayEdge());
          if (this.ops.length > 0 && prevIdx > 0) this.seek(prevIdx);
        }
      }
    }
  }

  /**
   * Offline constant-30fps WebCodecs encoder. Android MP4 writes its index at EOF.
   * Ensures accurate duration metadata, instant scrubbing/seeking, zero real-time lag spikes,
   * and bounded memory on large multi-layer canvases.
   */
  private async encodeTimeLapseOfflineWebCodecs(
    candidate: WebCodecsVideoCandidate,
    onProgress?: (percent: number) => void,
    finish: Omit<TimeLapseFinish, 'endHoldSec'> & { endHoldSec: number } = DEFAULT_TIMELAPSE_FINISH,
    exportSpeed: number = this.speed,
  ): Promise<Blob | null> {
    const fps = 30;
    const baseConfig: VideoEncoderConfig = {
      codec: candidate.webCodecsCodec,
      width: candidate.width,
      height: candidate.height,
      bitrate: candidate.bitrate,
      framerate: fps,
      ...(candidate.muxerCodec === 'avc' ? { avc: { format: 'avc' as const } } : {}),
    };

    let selectedConfig: VideoEncoderConfig | null = null;
    for (const hw of ['no-preference', 'prefer-software'] as const) {
      const probe: VideoEncoderConfig = { ...baseConfig, hardwareAcceleration: hw };
      try {
        const res = await VideoEncoder.isConfigSupported(probe);
        if (res.supported) {
          selectedConfig = res.config ?? probe;
          break;
        }
      } catch {
        // Ignore unsupported hardware acceleration hint
      }
    }
    if (!selectedConfig) return null;
    if (this.recordingCancelled) throw new Error('縮時影片匯出已取消');

    let addVideoChunk: (chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata) => void;
    const output = androidFileBridge() ? createVideoBlobTarget() : null;
    let finalizeMuxer: () => Blob;

    if (candidate.container === 'mp4') {
      const { Muxer, ArrayBufferTarget, StreamTarget } = await import('mp4-muxer');
      const target = output ? new StreamTarget(output.options) : new ArrayBufferTarget();
      const muxer = new Muxer({
        target,
        video: {
          codec: candidate.muxerCodec === 'vp9' ? 'vp9' : 'avc',
          width: candidate.width,
          height: candidate.height,
          frameRate: fps,
        },
        fastStart: output ? false : 'in-memory',
        firstTimestampBehavior: 'offset',
      });
      addVideoChunk = (chunk, meta) => muxer.addVideoChunk(chunk, meta);
      finalizeMuxer = () => {
        muxer.finalize();
        return target instanceof ArrayBufferTarget
          ? new Blob([target.buffer], { type: candidate.mimeType }) : output!.finish(candidate.mimeType);
      };
    } else {
      const { Muxer, ArrayBufferTarget, StreamTarget } = await import('webm-muxer');
      const target = output ? new StreamTarget(output.options) : new ArrayBufferTarget();
      const muxer = new Muxer({
        target,
        video: {
          codec: candidate.muxerCodec === 'V_VP8' ? 'V_VP8' : 'V_VP9',
          width: candidate.width,
          height: candidate.height,
          frameRate: fps,
        },
        firstTimestampBehavior: 'offset',
      });
      addVideoChunk = (chunk, meta) => muxer.addVideoChunk(chunk, meta);
      finalizeMuxer = () => {
        muxer.finalize();
        return target instanceof ArrayBufferTarget
          ? new Blob([target.buffer], { type: candidate.mimeType }) : output!.finish(candidate.mimeType);
      };
    }

    if (this.recordingCancelled) throw new Error('縮時影片匯出已取消');
    this.pause();
    this.configureWorkingSize(this.replayEdge(candidate));
    this.seek(0);
    this.setStatus('recording');

    const styled = finish.crop !== 'original' || Boolean(finish.watermark.trim()) || finish.endEffect !== 'none';
    const surface = styled
      ? createFinishSurface(this.previewCanvas, candidate.width, candidate.height, finish)
      : createScaledRecordingSurface(this.previewCanvas, candidate.width, candidate.height);
    let prevShowcaseCanvas: HTMLCanvasElement | null = null;
    let disposed = false;
    const disposeSurfaces = () => {
      if (disposed) return;
      disposed = true;
      surface.dispose();
      if (prevShowcaseCanvas) {
        prevShowcaseCanvas.width = 0;
        prevShowcaseCanvas.height = 0;
        prevShowcaseCanvas = null;
      }
    };

    let encoderError: Error | null = null;
    const encoderInit: VideoEncoderInit = {
      output: (chunk, meta) => {
        try {
          addVideoChunk(chunk, meta);
        } catch (err) {
          encoderError = unwrapMediaRecorderError(err);
        }
      },
      error: (err) => {
        encoderError = unwrapMediaRecorderError(err);
      },
    };
    let encoder: VideoEncoder;
    try {
      encoder = new VideoEncoder(encoderInit);
    } catch (error) {
      disposeSurfaces();
      throw error;
    }

    const waitForQueueDrain = async () => {
      if (encoder.encodeQueueSize <= 6) return;
      // A timeout alone is not backpressure on a slow mobile encoder.
      const deadline = performance.now() + 30000;
      do {
        await new Promise<void>((resolve) => {
          const finishDrain = () => {
            clearTimeout(timer);
            encoder.removeEventListener('dequeue', onDequeue);
            resolve();
          };
          const onDequeue = () => {
            if (encoder.encodeQueueSize <= 3) finishDrain();
          };
          const timer = setTimeout(finishDrain, 30);
          encoder.addEventListener('dequeue', onDequeue);
        });
        if (this.recordingCancelled || encoderError) return;
        if (performance.now() > deadline) throw new Error('影片編碼器逾時');
      } while (output && encoder.encodeQueueSize > 6);
    };

    try {
      encoder.configure(selectedConfig);
      this.speed = exportSpeed;
      const replaySec = finish.targetSec > 0
        ? finish.targetSec
        : Math.max(0.5, this.ops.length / computeReplayOpsPerSec(exportSpeed));
      const replayFrames = Math.max(1, Math.round(replaySec * fps));
      const holdFrames = Math.max(1, Math.round((endHoldMs(finish.endHoldSec, finish.endEffect) / 1000) * fps));
      const totalFrames = replayFrames + holdFrames;
      const keyInterval = fps * 2;
      let lastReportedPct = -1;
      let lastYieldAt = performance.now();
      let finalFrameRendered = false;

      for (let f = 0; f < totalFrames; f++) {
        if (this.recordingCancelled) {
          throw new Error('縮時影片匯出已取消');
        }
        if (encoderError) throw encoderError;

        const simTimeMs = (f / fps) * 1000;
        if (f < replayFrames) {
          const want = f === replayFrames - 1
            ? this.ops.length
            : pacedOpTarget(this.ops.length, simTimeMs, replaySec);
          const n = want - this.currentOpIndex;
          if (n > 0) this.executeOpBatch(n, simTimeMs);
          this.stepCursorSmoothing(simTimeMs);
          this.compositePreview(simTimeMs);
          surface.syncFrame();
          if (f === replayFrames - 1 && finish.endEffect !== 'none') {
            prevShowcaseCanvas = document.createElement('canvas');
            prevShowcaseCanvas.width = this.previewCanvas.width;
            prevShowcaseCanvas.height = this.previewCanvas.height;
            prevShowcaseCanvas.getContext('2d')?.drawImage(this.previewCanvas, 0, 0);
          }
        } else {
          if (!finalFrameRendered) {
            // Clear cursors cleanly on final held frame and switch to true final visibility
            this.activeCursors.clear();
            this.forceFinalVisibility = true;
            this.compositePreview(simTimeMs);
            this.prepareForVideoSave();
            finalFrameRendered = true;
          }
          if (finish.endEffect !== 'none' && 'renderEndEffect' in surface && typeof surface.renderEndEffect === 'function') {
            const holdIdx = f - replayFrames;
            const tHold = holdFrames <= 1 ? 1 : holdIdx / (holdFrames - 1);
            surface.renderEndEffect(prevShowcaseCanvas, this.previewCanvas, finish.endEffect, tHold, this.bgColor);
          } else if (f === replayFrames) {
            surface.syncFrame();
          }
        }

        const timestamp = computeFrameTimestampUs(f, fps);
        const duration = computeFrameDurationUs(f, 1, fps);
        const frame = new VideoFrame(surface.canvas, { timestamp, duration });
        try {
          encoder.encode(frame, { keyFrame: f % keyInterval === 0 });
        } finally {
          frame.close();
        }

        await waitForQueueDrain();
        if (encoderError) throw encoderError;

        const pct = Math.min(99, Math.round(((f + 1) / totalFrames) * 99));
        if (pct !== lastReportedPct) {
          lastReportedPct = pct;
          this.emitProgress();
          onProgress?.(pct);
        }

        const wallNow = performance.now();
        if (wallNow - lastYieldAt >= 24) {
          lastYieldAt = wallNow;
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }

      if (this.recordingCancelled) {
        throw new Error('縮時影片匯出已取消');
      }
      disposeSurfaces();
      await encoder.flush();
      if (encoderError) throw encoderError;
      if (this.recordingCancelled) throw new Error('縮時影片匯出已取消');
      encoder.close();
      const blob = finalizeMuxer();
      if (blob.size === 0) {
        throw new Error(`視訊編碼器未輸出有效影像資料 (${candidate.mimeType})`);
      }
      onProgress?.(100);
      this.setStatus('completed');
      this.emitProgress();
      return blob;
    } catch (err) {
      this.setStatus('paused');
      this.emitProgress();
      throw err;
    } finally {
      try {
        if (encoder.state !== 'closed') encoder.close();
      } catch {
        // Ignore close errors
      }
      disposeSurfaces();
    }
  }

  private async recordTimeLapseAttempt(
    candidate: VideoRecorderCandidate,
    onProgress?: (percent: number) => void,
    resolution: VideoExportResolution = '4k',
    finish: Omit<TimeLapseFinish, 'endHoldSec'> & { endHoldSec: number } = DEFAULT_TIMELAPSE_FINISH,
    exportSpeed: number = this.speed,
  ): Promise<Blob> {
    this.pause();
    this.configureWorkingSize(this.replayEdge(candidate));
    this.seek(0);
    this.setStatus('recording');

    const styled = finish.crop !== 'original' || Boolean(finish.watermark.trim()) || finish.endEffect !== 'none';
    const surface = styled
      ? createFinishSurface(this.previewCanvas, candidate.width, candidate.height, finish)
      : createScaledRecordingSurface(this.previewCanvas, candidate.width, candidate.height);
    let stream: MediaStream;
    try {
      surface.syncFrame();
      stream = surface.canvas.captureStream(androidFileBridge() ? 30 : 60);
    } catch (error) {
      surface.dispose();
      throw error;
    }
    const requestStreamFrame = () => {
      try {
        const track = stream.getVideoTracks?.()[0] as { requestFrame?: () => void } | undefined;
        track?.requestFrame?.();
      } catch {
        // Ignore if browser does not expose CanvasCaptureMediaStreamTrack.requestFrame
      }
    };
    requestStreamFrame();
    this.recordingStream = stream;
    const chunks: Blob[] = [];

    let recorder: MediaRecorder;
    try {
      recorder = createMediaRecorderForStream(
        stream,
        candidate.mimeType,
        getVideoBitrateForResolution(resolution)
      );
    } catch (err) {
      surface.dispose();
      stopMediaStream(stream);
      this.recordingStream = null;
      this.setStatus('paused');
      this.emitProgress();
      throw unwrapMediaRecorderError(err);
    }

    this.mediaRecorder = recorder;

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        chunks.push(e.data);
      }
    };

    return new Promise<Blob>((resolve, reject) => {
      let settled = false;
      let rafId: number | null = null;
      let stopTimer: ReturnType<typeof setTimeout> | null = null;
      let prevShowcaseCanvas: HTMLCanvasElement | null = null;

      const cleanup = () => {
        recorder.ondataavailable = recorder.onerror = recorder.onstop = null;
        if (prevShowcaseCanvas) {
          prevShowcaseCanvas.width = prevShowcaseCanvas.height = 0;
          prevShowcaseCanvas = null;
        }
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        if (stopTimer !== null) {
          clearTimeout(stopTimer);
          stopTimer = null;
        }
        stopMediaStream(stream);
        surface.dispose();
        if (this.recordingStream === stream) {
          this.recordingStream = null;
        }
        if (this.mediaRecorder === recorder) {
          this.mediaRecorder = null;
        }
      };

      recorder.onstop = () => {
        if (settled) return;
        settled = true;
        cleanup();
        if (this.recordingCancelled) {
          reject(new Error('縮時影片匯出已取消'));
          return;
        }
        const blobType = recorder.mimeType || candidate.mimeType || 'video/webm';
        let finalBlob: Blob;
        try {
          finalBlob = new Blob(chunks, { type: blobType });
        } catch (error) {
          reject(error);
          return;
        } finally {
          chunks.length = 0;
        }
        if (finalBlob.size === 0) {
          this.setStatus('paused');
          this.emitProgress();
          reject(new Error(`視訊編碼器未輸出有效影像資料 (${blobType})`));
          return;
        }
        this.setStatus('completed');
        this.emitProgress();
        resolve(finalBlob);
      };

      const fail = (e: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        chunks.length = 0;
        this.setStatus('paused');
        this.emitProgress();
        reject(unwrapMediaRecorderError(e));
      };
      recorder.onerror = fail;

      try {
        recorder.start(100);
      } catch (err) {
        fail(err);
        return;
      }

      this.speed = exportSpeed;
      // When targetSec is 0 ("Keep pace"), pace cleanly by the user's chosen speed multiplier so
      // 39,000+ op canvases export in seconds instead of being throttled by a 24-op/frame cap.
      const effectiveTargetSec = finish.targetSec > 0
        ? finish.targetSec
        : Math.max(0.5, this.ops.length / computeReplayOpsPerSec(exportSpeed));
      let lastReportedPct = -1;
      let pacedStart = -1;
      let holdStart = -1;
      let holdDurationMs = 0;
      const checkCompletion = (now: number) => {
        try {
          renderFrame(now);
        } catch (error) {
          fail(error);
        }
      };
      const renderFrame = (now: number) => {
        if (settled || this.recordingCancelled || this.status !== 'recording') {
          return;
        }
        if (this.currentOpIndex < this.ops.length) {
          if (pacedStart < 0) pacedStart = now;
          const want = pacedOpTarget(this.ops.length, now - pacedStart, effectiveTargetSec);
          const n = want - this.currentOpIndex;
          if (n > 0) this.executeOpBatch(n, now);
          this.stepCursorSmoothing(now);
          this.compositePreview(now);
          surface.syncFrame();
          requestStreamFrame();

          const pct = Math.round((this.currentOpIndex / this.ops.length) * 100);
          if (pct !== lastReportedPct) {
            lastReportedPct = pct;
            this.emitProgress();
            if (onProgress) onProgress(pct);
          }

          rafId = requestAnimationFrame(checkCompletion);
        } else {
          if (holdStart < 0) {
            if (finish.endEffect !== 'none') {
              prevShowcaseCanvas = document.createElement('canvas');
              prevShowcaseCanvas.width = this.previewCanvas.width;
              prevShowcaseCanvas.height = this.previewCanvas.height;
              prevShowcaseCanvas.getContext('2d')?.drawImage(this.previewCanvas, 0, 0);
            }
            this.activeCursors.clear();
            this.forceFinalVisibility = true;
            this.compositePreview(now);
            this.prepareForVideoSave();
            holdStart = now;
            holdDurationMs = endHoldMs(finish.endHoldSec, finish.endEffect);
            this.emitProgress();
            if (onProgress) onProgress(100);
          }
          const tHold = holdDurationMs <= 0 ? 1 : Math.min(1, (now - holdStart) / holdDurationMs);
          if (finish.endEffect !== 'none' && 'renderEndEffect' in surface && typeof surface.renderEndEffect === 'function') {
            surface.renderEndEffect(prevShowcaseCanvas, this.previewCanvas, finish.endEffect, tHold, this.bgColor);
          } else {
            surface.syncFrame();
          }
          requestStreamFrame();
          // Keep feeding the finished picture so the hold is in the video, not just silence in time
          if (now - holdStart < holdDurationMs) {
            rafId = requestAnimationFrame(checkCompletion);
            return;
          }
          if (prevShowcaseCanvas) {
            prevShowcaseCanvas.width = 0;
            prevShowcaseCanvas.height = 0;
            prevShowcaseCanvas = null;
          }

          stopTimer = setTimeout(() => {
            if (settled) return;
            if (recorder.state === 'recording') {
              try {
                recorder.requestData();
              } catch {
                // Ignore if requestData is unsupported right before stop
              }
              try {
                recorder.stop();
              } catch (error) {
                fail(error);
              }
            }
          }, 60);
        }
      };

      rafId = requestAnimationFrame(checkCompletion);
    });
  }

  private setStatus(status: ReplayStatus) {
    this.status = status;
    this.options.onStatusChange?.(status);
  }

  private emitProgress() {
    if (this.options.onProgress) {
      const total = this.ops.length;
      const pct = total > 0 ? Math.round((this.currentOpIndex / total) * 100) : 0;
      const currentSeq =
        this.currentOpIndex > 0 && this.ops[this.currentOpIndex - 1]
          ? this.ops[this.currentOpIndex - 1].seq
          : 0;

      this.options.onProgress({
        currentOpIndex: this.currentOpIndex,
        totalOps: total,
        currentSeq,
        progressPercent: pct,
        status: this.status,
        loadedOps: this.loadedOps,
        expectedTotalOps: this.expectedTotalOps,
        error: this.errorMessage,
      });
    }
  }

  public destroy() {
    this.recordingCancelled = true;
    this.abortController?.abort();
    this.abortController = null;
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.stop();
      } catch {
        // Ignore recorder stop failures during teardown
      }
    }
    stopMediaStream(this.recordingStream);
    this.recordingStream = null;
    this.stop();
    this.releaseReplayBuffers();
    this.avatarImages.clear();
  }
}
