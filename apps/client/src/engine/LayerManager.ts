import { INFINITE_MIN_TILE_COORD, INFINITE_MAX_TILE_COORD, isValidTileCoord } from '@atelier/shared';
import { assertSafeCanvasSize } from './imageExportMetadata';
import {
  AlphaFilter,
  BufferImageSource,
  CanvasSource,
  Container,
  type Filter,
  Graphics,
  MaskFilter,
  Matrix,
  Mesh,
  MeshGeometry,
  Particle,
  ParticleContainer,
  Rectangle,
  type Renderer,
  RenderTexture,
  Sprite,
  Texture,
  TilingSprite,
  type TextureSource,
} from 'pixi.js';
import { eyedropperSampleLayers, type EyedropperSampleOverrides } from './color/eyedropperSample';
import { ADVANCED_BLEND_FILTERS, createGroupBlendFilter, createScreentoneFilter, isFilterBlendMode, mapPixiBlendMode, ScreentoneFilter } from './layerManager/blendFilters';
import {
  createLiveFilterMaskStack,
  DepthBlurFilter,
  filterMasksCacheKey,
  hasActiveFilterMasks,
  type LiveLayerFilterMaskFilter,
} from './layerManager/filterMaskFilters';
import { TangentNormal25DFilter } from './layerManager/normalLightingFilter';
import type { NormalPreviewState } from './normalPreviewStore';
import {
  compressTileBuffer,
  computeRecommendedGpuTileBudget,
  DEFAULT_TILE_SIZE,
  type Affine2D,
  type BlendMode,
  type LayerModel,
  type TileCoord,
  type TileData,
} from '@atelier/shared';
import { compileAdjustment, hasLutData, normalizeAdjustment, type LayerAdjustment } from '@atelier/shared';
import { loadLayerLut } from './lutAttachments';
import { loadDeformMesh } from './deformMeshAttachments';
import { loadRigSkin } from './rigSkinAttachments';
import { MotionBlurFilter } from './layerManager/motionBlurFilter';
import type { RenderDeformPayload, RenderGhostCopy, RenderMotionBlurPayload } from './deformRender';
import { DEFAULT_LAYER_SUB_COLOR, resolveEffectiveLayerColor, type LayerColorMeta } from '@atelier/shared';
import { computeLayerEffectsPadding, filterMasksReach, hasActiveLayerEffects, layerEffectsKey, resolveFolderBorders, type LayerEffectsMeta } from '@atelier/shared';
import { AdjustmentFilter } from './adjustmentFilter';
import { LayerColorFilter } from './layerColorFilter';
import { findStaticBaseCutoff } from './foilCard';
import { LayerEffectsFilter, releaseFoilTiltCache, retainFoilTiltCache, withTurnedFoil } from './layerEffectsFilter';
import { LayerHierarchy } from './layerHierarchy';
import { solveLayerMergePixels, type LayerMergePlan } from '../components/workspace/layerMergePlan';
import { canvasCompositeOp } from './layerComposite';
import {
  adjustmentScopeIsFresh,
  adjustmentScopeKey,
  adjustmentScopeRenderResolution,
  type AdjustmentView,
  type ScopeDependencyState,
} from './adjustmentView';
import { normalizeTileBytes, readFloatRegion16, isFloatRenderTexture } from './TileEngine';
import { bytesLEToRgba16, rgba8ToRgba16, rgba16ToBytesLE, isLTile16Data } from '@atelier/shared';
import { detectRgba16fSupport, ditherRgba16ToRgba8, rgba16ToHalfBuffer } from './color/highColorDepth';
import { applyMagFilter, ATLAS_MIP_LEVELS, computeAtlasLowWaterRatio, GUTTER, PITCH, TileAtlas, type MagFilter, type Slot } from './TileAtlas';
import { computeProportionalThumbSize } from './layerThumb';
import { fullMipLevels, MipmapView } from './MipmapView';
import { compressTiles, decodeSnapshotTiles, decodeTiles, hasCommitWorkers, sampleTiles } from './commitWorkers';
import { composeTileSample, sampleTile, type TileSample, type TileSampleView } from './tileSample';
import { PaperTextureOverlay } from './paperTexture';
import type { CanvasPaperTexture } from '@atelier/shared';
import { canAllocateFullCanvasTexture, computeSafeTextureScale, detectConstrainedDevice, queryMaxTextureSize } from './gpuProfile';
import { LayerContextRecovery, type LayerContextRecoverySnapshot } from './LayerContextRecovery';
import { LayerThumbnailService } from './LayerThumbnailService';
import {
  computeColdTileRamBudgetBytes,
  getColdTileRamBytes,
  isSwappedColdTile,
  type ColdTileSwapStats,
  type TileSwapBackend,
} from './ColdTileDiskSwap';
import { computeRemoteActiveTileQuota } from './RemoteStrokeCoalescer';
import {
  SandwichCacheController,
  sortOffscreenEvictionCandidates,
} from './layerManager/SandwichCacheController';
import { AnimationCelController } from './layerManager/AnimationCelController';
import { parseCssColorRgba } from './layerManager/cssColor';
import { forEachGutterTile, planTileGutters, type GutterWrite } from './layerManager/gutterPlan';
import {
  getGroupCompositeVersion,
  getVisibleCompositeVersion,
  groupDependencies,
  isGroup,
  isGroupEmpty,
} from './layerManager/layerStateQueries';
import {
  assembleCroppedLayerPixels,
  createExportTile,
  createSnapshotCpuTile,
  getTileAlphaBounds,
  type ExportTile,
} from './layerManager/snapshotTiles';
import {
  decodeTile as decodePixelTile,
  getEmptyLz4Tile,
  isEmpty,
  keyOf,
  mergePixels3Way,
  overlayActivePixels,
  packCpuTile,
  putPremultipliedPixels,
  SCRATCH,
  createSolidTileFill,
  type CpuTile,
} from './layerManager/tilePixelCodec';
export type { LayerContextRecoverySnapshot } from './LayerContextRecovery';
import { classifyColdTileAccess, collectPrefetchTileCoords, PendingDiskPatchQueue, type ReheatTileStatus } from './layerManager/coldTileSafety';
import { computeAdaptiveHydrateBudgetMs, computeDiskRestoreConcurrency, HydrateFrameTracker, sortHydrateTilesByPriority } from './layerManager/hydrateBudget';
export type { ColdTileSwapStats } from './ColdTileDiskSwap';
export type RenderPipelineMode = 'local' | 'multiplayer';

const decodeTile = decodePixelTile.bind(null, normalizeTileBytes);
const HIGH_DEPTH = { bitDepth: 16 as const };
const depthTag = (depth?: 8 | 16) => depth === 16 ? HIGH_DEPTH : undefined;

function previewPixels(raw: Uint8Array, w: number, h: number) {
  return raw.length === w * h * 8 ? ditherRgba16ToRgba8(bytesLEToRgba16(raw), w, h) : raw;
}

function snapshotCpu(t: TileData, now: number) {
  const cpu = createSnapshotCpuTile(t, now, normalizeTileBytes);
  if (t.bitDepth === 16 || (cpu.compression === 'ltile' && isLTile16Data(cpu.data)) ||
      (cpu.compression === 'raw' && cpu.data.length === cpu.w * cpu.h * 8)) cpu.bitDepth = 16;
  return cpu;
}

export interface PixiLayerItem {
  model: LayerModel;
  readonly version: number;
  /** The whole layer as one texture. Reading it makes a sparse layer resident again (see LayerItem) */
  renderTexture: RenderTexture;
  /** That texture if the layer has it right now, just for looking at: unlike renderTexture, asking changes nothing */
  readonly rt: RenderTexture | null;
  /** FBO ping-pong buffer: the layer as of the last sync. Created on first use (most layers are never drawn on here) */
  pingPongTexture: RenderTexture;
  sprite: Sprite;
  /** What is drawn for the layer (its sprite or its tile sprites, previews above them); blend, opacity and filters are set here */
  display: Container;
  screentoneFilter?: Filter | null;
  onionFilter?: Filter | null;
  /** Onion skin / light table: seen on the canvas, but not part of the picture */
  guideOnly?: boolean;
  /** Layer masks / clipping as MaskFilters, keyed by the sprite they sample */
  maskFilters?: Map<string, MaskFilter>;
}

/** Something a brush draws into: given the batch's box, it renders the batch where it lands */
export interface DrawTarget {
  draw(container: Container, x: number, y: number, w: number, h: number, regions?: readonly Rect[]): void;
  /**
   * Copies the layer's premultiplied pixels in the canvas rect (x, y, w, h) into `dest` at (0, 0),
   * clearing the rest. False when some of them are not on the GPU yet (the copy is then unusable).
   */
  copyTo?(dest: RenderTexture, x: number, y: number, w: number, h: number): boolean;
}
/** A whole layer texture (resident layer), or a sparse layer drawn tile by tile */
export type BrushTarget = RenderTexture | DrawTarget;
export type StrokeInk = Map<string, { col: number; row: number; slot?: Slot; cpu?: CpuTile }>;
export type Rect = { x: number; y: number; w: number; h: number };

type GroupSample = { target: RenderTexture; sprite: Sprite; key: string };
type GroupView = {
  container: Container;
  opacity: AlphaFilter;
  masks: Map<string, MaskFilter>;
  screentoneFilter?: ScreentoneFilter | null;
  filterMaskFilters?: LiveLayerFilterMaskFilter[];
  filterMaskKey?: string;
  effects?: LayerEffectsFilter;
  effectsKey?: string;
  blend?: { mode: string; filter: Filter };
  sample?: GroupSample;
};

/** GPU read-back (TileEngine.readRegionsAsync): the copies are queued in order with the drawing */
export type RegionReader = (texture: RenderTexture, rects: Rect[]) => Promise<Uint8Array[]>;
/** Context passed when applying remote tiles concurrently with recent/active local edits on the same layer */
export interface TileConcurrencyContext {
  /** Pre-edit state of tiles touched locally after the remote op's baseSeq (`col_row` -> tile) */
  baseTiles?: Map<string, TileData>;
  /** Returns true when the incoming remote op is newer than the latest local commit on `(col, row)` */
  remoteIsNewer?: (col: number, row: number) => boolean;
}

const TS = DEFAULT_TILE_SIZE;
/** An unpinned layer nobody touched for this long goes back to sparse tiles */
const PARK_AFTER_MS = 3000;
/** Big canvases drop an idle layer's before-state copy (it is rebuilt before the layer is used again) */
const PINGPONG_IDLE_MS = 8000;
const BIG_CANVAS_PX = 4096 * 4096;
/** The composite texture (canvas-sized, for fills and exports) is freed after this long unused */
const SCRATCH_IDLE_MS = 10000;
/** Zoomed back to 100 % or more for this long: the zoomed-out mip levels' memory is freed */
const MIP_IDLE_MS = 30000;
const SHARP_MIP_IDLE_MS = 180;
const MIP_FRAME_BUDGET_MS = 4;
const GUTTER_TILES_PER_FRAME = 32;
const GUTTER_TILES_PER_DRAW_FRAME = 4;
const NAVIGATOR_STROKE_READ_INTERVAL_MS = 250;
/** Main-thread time one background step (parking / freezing a layer) may take */
const STEP_BUDGET_MS = 6;
const HYDRATE_BATCH_SIZE = 48;
/** How long after memory was asked back nothing is loaded ahead: as long as the low-memory notice stays quiet */
const LOAD_AHEAD_PAUSE_MS = 15 * 60_000;
const HYDRATE_DRAW_DELAY_MS = 250;
const HYDRATE_STALL_MS = 1500;
const FULL_COMPOSITE_COLD_LIMIT = 2400;
const TILE_LABEL = 'layer-tile';
const NO_COLD_TILES: Map<string, CpuTile> = new Map();
/** Textures kept for a video object: what is on screen while other moments are drawn for the playback cache */
const KEPT_PICTURES = 3;

/** GPU memory for tiles of layers that are not on screen (animation frames, hidden layers): over it, the least recently shown go to the CPU */
const HIDDEN_TILE_BUDGET = (() => {
  if (typeof navigator === 'undefined') return 384 * 1048576;
  const gb = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  // Phones and tablets share RAM with the GPU: keep less there
  return Math.min(gb ? Math.max(96, gb * 48) : 384, coarse ? 192 : 512) * 1048576;
})();

/** Soft budget of active GPU tiles across visible warm layers before offscreen tiles spill to CPU LRU */
const SOFT_GPU_TILE_LIMIT = { constrained: 768, moderate: 4096, desktop: 8192 };

/** Large cold layer tile count threshold above which thaw only uploads tiles intersecting the viewport */
const VIEW_THAW_TILE_THRESHOLD = 192;

/** Layers whose low-resolution preview is decoded at the same time */
const SPARSE_LOADS_AT_ONCE = 3;
/** Tiles shrunk together before they leave the GPU */
const EVICTION_SAMPLE_BATCH = 192;
/** Tiles shrunk between two checks that the navigator picture is still wanted */
const NAVIGATOR_SAMPLE_BATCH = 96;

/** A warm tile: its pixels in an atlas slot, shown by a sprite at its canvas position */
interface GpuTile { item: LayerItem; col: number; row: number; slot: Slot; sprite: Sprite; w: number; h: number; lastSeenMs?: number; remoteActiveUntilMs?: number; mixedAlpha: boolean }
/** Memory for the small copies of layers that are not on the GPU while a foil view is open */
const FOIL_VIEW_BYTES = { constrained: 256 * 1048576, usual: 1536 * 1048576 };
const HIDDEN_MASK_PARK_AFTER_MS = 2000;
export interface CroppedLayerPixels {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  data: Uint8ClampedArray;
  /** The pixels before the layer's filter masks, which layers clipped to it are cut to */
  clipPixels?: CroppedLayerPixels;
}

interface CanvasThumbnailOptions {
  mimeType?: 'image/jpeg' | 'image/png' | 'image/webp';
  quality?: number;
  /** Also draw what is asleep outside the view (a picture of the whole canvas that nobody has looked at) */
  coldTiles?: boolean;
}

/** How the preview proxy shows what is under the layers (see renderNavigatorPreview) */
type NavigatorPaperMode = 'asIs' | 'on' | 'off';
interface NavigatorSlot {
  canvas: HTMLCanvasElement | null;
  key: string;
  complete: boolean;
  buildEpoch: number;
  buildKey: string;
}

/** What a video object shows at one moment: drawn at canvas pixels, its corner at x, y */
export interface LayerPicture {
  canvas: HTMLCanvasElement;
  x: number;
  y: number;
  /** Another key = the canvas has another picture on it */
  key: string;
}

export interface NavigatorPreviewOptions {
  /** true: paper on, false: no paper or checkerboard (transparent); left out: as the main view shows it */
  paper?: boolean;
}

/**
 * A layer in one of three forms, so GPU memory goes to what is on screen and being drawn:
 * - resident: one canvas-sized RenderTexture (+ the ping-pong copy). Tools that read or write the
 *   whole layer (fill, liquify, transform…) work on this.
 * - warm (sparse): only the 256 px tiles that have pixels, in atlas slots. The active layer stays
 *   like this: the brush draws into the tiles it touches (drawTarget), and the before-state is a
 *   copy of each tile taken the first time a stroke writes to it (`bak`).
 * - cold: those tiles LZ4-compressed on the CPU, nothing on the GPU (hidden layers, animation
 *   frames not on screen).
 * Reading `renderTexture` / `pingPongTexture` makes it resident; layers nobody pinned or touched
 * for PARK_AFTER_MS go back to warm in the background.
 */
type ThumbSize = ReturnType<typeof computeProportionalThumbSize>;
type ThumbVersion = ThumbSize & { version: number };

type DiskDraw = { sprite: Sprite; target: RenderTexture; ink?: StrokeInk };
type DiskPatch = DiskDraw | { x: number; y: number; w: number; h: number; pixels: Uint8Array | null };
type DiskEdit = { cpu: CpuTile; lastDraw?: DiskDraw };

class LayerItem implements PixiLayerItem {
  diskEdits?: Map<string, DiskEdit>;
  diskCommit?: (cancelled: boolean) => void;
  readonly display = new Container();
  readonly sprite = new Sprite();
  /** Holds the sprites of its pixels: the display, or a container nobody sees while a video picture stands in */
  pixels: Container = this.display;
  /** A video object: the picture of this moment, shown instead of the stored pixels */
  picture: { sprite: Sprite; drawn: Map<HTMLCanvasElement, { texture: Texture; key: string }> } | null = null;
  rt: RenderTexture | null = null;
  /** True while `rt` is freshly cleared with zero non-empty pixels uploaded yet */
  rtBlank = false;
  pp: RenderTexture | null = null;
  /** pp equals rt as of the last sync, and nothing read rt since */
  ppClean = true;
  /** pp was freed while idle: it is copied back before rt is handed out again */
  ppReleased = false;
  gpu: Map<string, GpuTile> | null = null;
  cpu: Map<string, CpuTile> | null = new Map(); // a new layer is empty and cold
  /** Offscreen tiles evicted from an active warm layer under viewport/VRAM budget */
  coldTiles: Map<string, CpuTile> = new Map();
  /** Clean compressed payload for warm GPU tiles untouched since thaw/upload (zero-readPixels eviction) */
  cleanCache: Map<string, CpuTile> = new Map();
  /** Warm layer being edited: each tile's pixels before its first write since the last sync (null = it did not exist) */
  bak: Map<string, Slot | null> | null = null;
  bakClean: Map<string, CpuTile | null> | null = null;
  /** The atlas page this layer last got a slot from: its next tiles go there first (fewer textures per layer) */
  lastPage = -1;
  /** Its cold tiles are being decoded in a worker (prefetch) */
  decoding: Promise<void> | null = null;
  lastUsed = performance.now();
  lastShown = 0;
  /** Bumps on anything that may change the pixels (thumbnail cache, background jobs) */
  version = 0;
  stackRevision = 0;
  shown = false;
  hasAnimatedTransform = false;
  destroyed = false;
  thumb: (ThumbVersion & { url: string }) | null = null;
  thumbPending: ThumbVersion | null = null;
  screentoneFilter?: ScreentoneFilter | null;
  filterMaskFilters?: LiveLayerFilterMaskFilter[];
  filterMaskKey?: string;
  depthBlurFilter?: DepthBlurFilter | null;
  motionBlurFilter?: MotionBlurFilter | null;
  ghostContainer?: Container | null;
  layerColorFilter?: LayerColorFilter | null;
  layerColorKey?: string;
  layerEffectsFilter?: LayerEffectsFilter | null;
  layerEffectsKey?: string;
  deformMesh: Mesh | null = null;
  deformMeshGeom: MeshGeometry | null = null;
  deformMeshHash?: string;
  deformMeshKey?: string;
  deformVertexCount = 0;
  deformIndexCount = 0;
  /** Layer opacity for a layer with effects: they are drawn around its full-strength pixels, then all of it fades */
  effectsOpacity?: AlphaFilter | null;
  onionFilter?: Filter | null;
  /** Onion skin / light table: seen on the canvas, but not part of the picture */
  guideOnly?: boolean;
  maskFilters?: Map<string, MaskFilter>;
  /** On a layer with filters, the filter that does its blend mode (see syncLayers) */
  blendFilter: { mode: string; filter: Filter } | null = null;
  /** On an adjustment layer (no pixels): the quad its filter recolours through, and its scope texture */
  adjust: AdjustmentView | null = null;

  constructor(public model: LayerModel, private host: LayerManager) {}

  get renderTexture(): RenderTexture {
    return this.host.use(this);
  }
  set renderTexture(rt: RenderTexture) {
    this.rt = rt;
  }
  /** Unallocated means "same as renderTexture", so creating it copies the layer */
  get pingPongTexture(): RenderTexture {
    const rt = this.host.use(this);
    if (this.host.isContextLost()) return rt;
    if (!this.pp) this.pp = this.host.copyTexture(rt);
    return this.pp;
  }
  set pingPongTexture(rt: RenderTexture) {
    this.pp = rt;
  }
  get hasPingPong() {
    return this.pp !== null;
  }
}

type Job =
  | { kind: 'park'; item: LayerItem; version: number; next: number; tiles: Map<string, GpuTile>; reading?: boolean }
  | { kind: 'freeze'; item: LayerItem; version: number; next: number; keys: string[]; tiles: Map<string, CpuTile>; reading?: boolean };

type HydrateTile = TileCoord & { item: LayerItem; key: string; cpu: CpuTile };
type TilePreview = { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D };
type SparsePreview = TilePreview & { sprite: Sprite; version: number; tiles: Map<string, CpuTile>; dirty: boolean };
type FoilFrame = {
  preparing?: HTMLCanvasElement;
  reuse?: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; image: ImageData };
  base?: {
    target: RenderTexture;
    sprite: Sprite;
    below: Container[];
    above: Container[];
    items: Set<LayerItem>;
    groups: Set<string>;
    baked: boolean;
  };
};

/** `kept`: for a view drawn again and again, the layer as it is on the GPU, and which of its tiles were left out of it */
type NavigatorLayerPreview = TilePreview & { image: ImageData; keys: Set<string>; kept?: { texture: Texture; without: string } };

export const MIP_ENTER_SCALE = 0.80;
export const MIP_EXIT_SCALE = 0.85;

export function resolveMipmapHysteresis(scale: number, wasUsingMips: boolean, navDraftActive: boolean): boolean {
  return (navDraftActive && scale <= 1) || scale < (wasUsingMips ? MIP_EXIT_SCALE : MIP_ENTER_SCALE);
}

export class LayerManager {
  public rootContainer: Container;
  public layersContainer: Container;
  public previewContainer: Container;
  public backgroundGraphic: Graphics;
  /** A thumbnail that had to wait (a cold layer's tiles are decoded when the page is idle) */
  public onThumbnail: ((layerId: string, url: string) => void) | null = null;
  /** Called when visible stage contents or layer textures change so an on-demand renderer can present a frame */
  public onStageChange: (() => void) | null = null;
  public onNavigatorChange: (() => void) | null = null;

  private renderer: Renderer;
  private canvasWidth: number;
  private canvasHeight: number;
  private cols: number;
  private rows: number;
  private lastBgColor: string = '#FFFFFF';
  private paperVisible = true;
  /** 用紙紋理: the grain over the picture on the main view only (never part of the layer composite) */
  private paperTextureOverlay: PaperTextureOverlay | null = null;
  private paperCheckerGraphic: TilingSprite | null = null;
  private localLayerColors: Record<string, LayerColorMeta | null> = {};
  private layersMap = new Map<string, LayerItem>();
  private backupLayers?: Set<LayerItem>;
  private emptyContainer = new Container();
  private atlas: TileAtlas;
  public readonly maxTextureSize: number;
  public readonly deviceProfile: ReturnType<typeof detectConstrainedDevice>;
  private fullTexturesSupported: boolean;
  private infinite = false;
  public get infiniteMode() { return this.infinite; }
  public get allowFullCanvasTextures() { return !this.infinite && this.fullTexturesSupported; }
  private get minTile() { return this.infinite ? INFINITE_MIN_TILE_COORD : 0; }
  private get maxCol() { return this.infinite ? INFINITE_MAX_TILE_COORD : this.cols - 1; }
  private get maxRow() { return this.infinite ? INFINITE_MAX_TILE_COORD : this.rows - 1; }
  private get minPixel() { return this.minTile * TS; }
  private get worldRight() { return this.infinite ? (this.maxCol + 1) * TS : this.canvasWidth; }
  private get worldBottom() { return this.infinite ? (this.maxRow + 1) * TS : this.canvasHeight; }
  private gridVisible = true;
  private gridScale = 1;
  private grid?: Graphics;
  private gridKey = '';

  public isInfiniteMode() { return this.infinite; }

  public setInfiniteMode(enabled: boolean) {
    if (this.infinite === enabled) return;
    this.deactivateStackCache();
    this.abortJob();
    if (enabled) {
      this.setWrapAround(false);
      this.flushPendingReads();
      // Preserve resident pixels before switching the layer to sparse storage.
      for (const item of this.layersMap.values()) {
        this.dropSparsePreview(item);
        if (!item.rt) continue;
        const cold = new Map<string, CpuTile>();
        if (!item.rtBlank) for (let row = 0; row < this.rows; row++) {
          for (let col = 0; col < this.cols; col++) {
            const { w, h } = this.tileSize(col, row);
            const raw = this.read(item.rt, col * TS, row * TS, w, h);
            if (isEmpty(raw)) continue;
            const padded = new Uint8Array(TS * TS * this.pixelBytes);
            for (let y = 0; y < h; y++) padded.set(raw.subarray(y * w * this.pixelBytes, (y + 1) * w * this.pixelBytes), y * TS * this.pixelBytes);
            cold.set(keyOf(col, row), packCpuTile(padded, TS, TS));
          }
        }
        this.finishPark({ kind: 'park', item, version: item.version, next: this.rows, tiles: new Map() });
        item.coldTiles = cold;
      }
    }
    this.resetNavigatorSlots();
    this.exportTileCache = new WeakMap();
    for (const item of this.layersMap.values()) {
      if (!item.adjust) continue;
      this.releaseAdjustmentScope(item.adjust);
      item.adjust.quad.position.set(0, 0);
      item.adjust.quad.width = this.canvasWidth;
      item.adjust.quad.height = this.canvasHeight;
    }
    this.infinite = enabled;
    this.lastViewGridKey = '';
    this.setViewportBounds(this.viewportBounds);
    this.updateBackground();
  }

  private isValidTile(col: number, row: number) {
    return isValidTileCoord(col, row, this.cols, this.rows, this.infinite);
  }

  public getContentBounds(opts?: { includeHidden?: boolean; layerId?: string }) {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const [id, item] of this.layersMap) {
      if (item.destroyed || (opts?.layerId !== undefined ? id !== opts.layerId : !opts?.includeHidden && !item.shown)) continue;
      if (item.rt && !item.rtBlank) {
        left = top = 0;
        right = this.cols - 1;
        bottom = this.rows - 1;
        break;
      }
      for (const map of [item.gpu, item.coldTiles, item.cpu]) {
        if (!map) continue;
        for (const key of map.keys()) {
          const [col, row] = key.split('_').map(Number);
          if (!this.isValidTile(col, row)) continue;
          left = Math.min(left, col);
          top = Math.min(top, row);
          right = Math.max(right, col);
          bottom = Math.max(bottom, row);
        }
      }
    }
    return left === Infinity ? null : { x: left * TS, y: top * TS, width: (right - left + 1) * TS, height: (bottom - top + 1) * TS };
  }

  public setInfiniteGridVisible(visible: boolean) {
    this.gridVisible = visible;
    this.refreshInfiniteGrid();
    this.onStageChange?.();
  }

  private refreshInfiniteGrid() {
    if (!this.infinite || !this.gridVisible || !this.viewBounds) {
      if (this.grid) this.grid.visible = false;
      return;
    }
    // A sibling of layersContainer, excluded from composite reads and exports.
    const grid = this.grid ??= this.rootContainer.addChildAt(new Graphics(), this.rootContainer.getChildIndex(this.backgroundGraphic) + 1);
    grid.visible = true;
    const { x0, y0, x1, y1 } = this.viewBounds;
    const unit = 1 / this.gridScale;
    const step = 2 ** Math.ceil(Math.log2(Math.max(32, 24 * unit, (x1 - x0) / 96, (y1 - y0) / 96)));
    const left = Math.floor(x0 / step), top = Math.floor(y0 / step);
    const right = Math.ceil(x1 / step), bottom = Math.ceil(y1 / step);
    if (![left, top, right, bottom].every(Number.isSafeInteger)) { grid.visible = false; return; }
    const key = [left, top, right, bottom, step, unit].join(',');
    if (this.gridKey === key) return;
    this.gridKey = key;
    grid.clear();
    for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) grid.circle(x * step, y * step, unit);
    grid.fill({ color: 0x788699, alpha: 0.28 });
    grid.moveTo(-9 * unit, 0).lineTo(9 * unit, 0).moveTo(0, -9 * unit).lineTo(0, 9 * unit)
      .stroke({ color: 0x71849b, alpha: 0.65, width: 1.5 * unit });
  }
  private readonly maxScopePixels: number;
  private mips: MipmapView;
  private lastUseMips = false;
  /** A layer's own texture while it is shown beside its filter preview (before | after split) */
  comparedTexture: RenderTexture | null = null;
  private reader: RegionReader | null = null;
  private onFlushReads?: () => void;
  private pendingReadCount = 0;
  private pendingBakReads = new Map<string, number>();
  private heldBakSlots = new Map<string, Set<Slot>>();
  /**
   * The last save's compressed tiles of each GPU-held layer, by pixel version: a save reads back and
   * compresses only the layers changed since the one before (a whole 6000×8500 layer is ~200 MB to read).
   */
  private exportTileCache = new WeakMap<LayerItem, { version: number; width: number; height: number; tiles: TileData[] }>();
  private pendingAfterSlots = new Map<string, Map<Slot, number>>();
  private heldAfterSlots = new Map<string, Set<Slot>>();
  /** The layer being edited: kept warm (never frozen to the CPU), drawn into tile by tile */
  private activeId: string | null = null;
  /** Layers that must stay resident: a transform in progress, … (reason → id) */
  private pins = new Map<string, { ids: readonly string[]; whole: boolean }>();
  /** Masks, clipping bases and screentone layers: sampled by filters as one whole texture */
  private structuralPins = new Set<string>();
  private deformPending = new Set<string>();
  private job: Job | null = null;
  private jobTimer: ReturnType<typeof setTimeout> | null = null;
  private tickTimer: ReturnType<typeof setInterval>;
  private readonly thumbnailService: LayerThumbnailService;
  private readonly contextRecovery = new LayerContextRecovery();
  private lastLocalDrawAt = 0;
  private lastInteractionAt = 0;

  public markInteractive() {
    this.lastInteractionAt = performance.now();
  }

  /** Live previews (other painters' strokes in progress, text being typed): sparse like a layer */
  private preview: LayerItem;
  private previewPainters = new Map<string, { container: ParticleContainer<Particle>; lastAt: number }>();
  private previewParticlePool: Particle[] = [];
  private wrapAroundEnabled = false;
  private wrapAroundContainer: Container | null = null;
  private wrapRT: RenderTexture | null = null;
  private wrapShapeOverlay: Container | null = null;
  private wrapShapeGraphic: Graphics | null = null;
  private viewportBounds: LayerManager['viewBounds'] = null;
  private viewBounds: { x0: number; y0: number; x1: number; y1: number } | null = null;
  private cullSuspended = 0;
  private tileStructureVersion = 0;
  private lastViewGridKey = '';
  private hydrateEpoch = 0;
  private hydrateInFlight = false;
  /** True during bulk initial snapshot/op replay: defers mipmaps, sparse previews, hydrate ticks, and navigator readbacks */
  private replaying = false;
  private hydrateProgressAt = 0;
  private hydrateUpload: FrameRequestCallback | null = null;
  private readonly hydrateFrames = new HydrateFrameTracker();
  private hydrateFocus?: { col: number; row: number; dx: number; dy: number };
  private hydrateLayerOffset = 0;
  private hydrateRaf = 0;
  private hydrateTimer: ReturnType<typeof setTimeout> | null = null;
  private cleanWritebackInFlight = false;
  private sharpMipTimer: ReturnType<typeof setTimeout> | null = null;
  private stackCacheSuspended = 0;
  private stackFilterRevision = 0;
  private evictingOffscreen = false;
  private destroyed = false;
  private readonly hiddenTileBudget: number;
  private softGpuTileLimit: number;
  private softGpuByteLimit: number;
  private lruCleanEvictions = 0;
  private lruDirtyEvictions = 0;
  private lruReheatHits = 0;
  private readonly viewThawThreshold: number;
  private readonly prefetchLayers: number;
  private readonly scratchIdleMs: number;
  private readonly visiblePages = new Set<number>();
  private readonly sandwichCache: SandwichCacheController;
  private readonly animCel = new AnimationCelController();
  private activeMaskIds = new Set<string>();

  // Imported tiles can be wider than the document, including on an 8-bit device.
  private hasWideTiles = false;
  readonly requestedColorDepth: 8 | 16;
  readonly effectiveColorDepth: 8 | 16;
  readonly is16BitDegraded: boolean;
  private get pixelBytes(): 4 | 8 { return this.effectiveColorDepth === 16 ? 8 : 4; }
  private get layerFormat(): 'rgba16float' | 'rgba8unorm' { return this.effectiveColorDepth === 16 ? 'rgba16float' : 'rgba8unorm'; }

  public getColorDepthInfo() {
    return { requested: this.requestedColorDepth, effective: this.effectiveColorDepth, degraded: this.is16BitDegraded };
  }

  private decodeNative(cpu: CpuTile) {
    const raw = decodeTile(cpu);
    return raw && this.nativePixels(raw, cpu.w, cpu.h);
  }

  private nativePixels(raw: Uint8Array, w: number, h: number) {
    if (raw.length === w * h * this.pixelBytes) return raw;
    return this.effectiveColorDepth === 16 ? rgba16ToBytesLE(rgba8ToRgba16(raw)) : previewPixels(raw, w, h);
  }

  constructor(renderer: Renderer, width: number, height: number, bgColor: string = '#FFFFFF', solo = false, infiniteMode = false, colorDepth: 8 | 16 = 8) {
    this.requestedColorDepth = colorDepth;
    this.hasWideTiles = colorDepth === 16;
    this.is16BitDegraded = colorDepth === 16 && !detectRgba16fSupport(renderer).supported;
    this.effectiveColorDepth = this.is16BitDegraded ? 8 : colorDepth;
    this.renderer = renderer;
    this.canvasWidth = width;
    this.canvasHeight = height;
    this.cols = Math.ceil(width / TS);
    this.rows = Math.ceil(height / TS);
    this.lastBgColor = bgColor || '#FFFFFF';
    this.maxTextureSize = queryMaxTextureSize(renderer);
    this.deviceProfile = detectConstrainedDevice();
    const memory = this.deviceProfile.deviceMemoryGb;
    const constrained = this.deviceProfile.isConstrained;
    this.infinite = infiniteMode;
    this.fullTexturesSupported = canAllocateFullCanvasTexture(width, height, this.maxTextureSize, constrained);
    this.maxScopePixels = constrained ? 4_194_304 : 16_777_216;
    const is8K = width * height >= 64_000_000;
    const hiddenMiB = constrained ? Math.max(12, Math.min(memory * 8, 32)) : 48;
    const recBudget = computeRecommendedGpuTileBudget(width, height, memory, this.deviceProfile.isMobileOrTablet);
    const slotsPerRow = Math.max(1, Math.min(constrained ? 4 : 8, Math.floor(this.maxTextureSize / PITCH)));
    this.hiddenTileBudget = Math.min(HIDDEN_TILE_BUDGET, hiddenMiB * 1048576);
    this.softGpuTileLimit = constrained
      ? Math.min(SOFT_GPU_TILE_LIMIT.constrained, recBudget.maxTiles, Math.max(128, Math.min(512, Math.floor(memory * 96))))
      : memory >= 8 ? SOFT_GPU_TILE_LIMIT.desktop : SOFT_GPU_TILE_LIMIT.moderate;
    const atlasBytes = Math.ceil(this.softGpuTileLimit / slotsPerRow ** 2) * (PITCH * slotsPerRow) ** 2 * this.pixelBytes;
    this.softGpuByteLimit = constrained
      ? Math.min((is8K ? 128 : 160) * 1048576, recBudget.maxBytes)
      : Math.max(recBudget.maxBytes, atlasBytes);
    this.viewThawThreshold = constrained ? 16 : solo ? 64 : is8K ? 96 : VIEW_THAW_TILE_THRESHOLD;
    this.prefetchLayers = constrained ? 1 : solo ? 2 : is8K ? 3 : Infinity;
    this.mips = new MipmapView(renderer);
    this.atlas = new TileAtlas(
      renderer,
      this.mips,
      slotsPerRow,
      constrained ? 1 : recBudget.maxPooledAtlasPages,
      this.effectiveColorDepth,
    );
    this.scratchIdleMs = constrained ? 3000 : SCRATCH_IDLE_MS;
    this.sandwichCache = new SandwichCacheController({
      renderPipelineMode: solo ? 'local' : 'multiplayer',
      remoteActiveTileQuota: computeRemoteActiveTileQuota(this.softGpuTileLimit, constrained),
      coldTileRamBudgetBytes: computeColdTileRamBudgetBytes(this.deviceProfile),
    });

    this.rootContainer = new Container();

    // 1. Paper (the checkerboard is inserted below it when paper is hidden)
    this.backgroundGraphic = new Graphics();
    this.rootContainer.addChild(this.backgroundGraphic);
    this.updateBackground(this.lastBgColor);

    // 2. Layers Container
    this.layersContainer = new Container();
    this.layersContainer.sortableChildren = true;
    this.rootContainer.addChild(this.layersContainer);

    // 3. Transient preview (tiles allocated where something is drawn)
    this.preview = new LayerItem({ id: '__preview__' } as LayerModel, this);
    this.preview.cpu = null;
    this.preview.gpu = new Map();
    this.previewContainer = new Container();
    this.previewContainer.alpha = 0.85;
    this.previewContainer.addChild(this.preview.display);
    this.rootContainer.addChild(this.previewContainer);
    this.thumbnailService = new LayerThumbnailService({
      getCanvasSize: () => ({ width: this.canvasWidth, height: this.canvasHeight }),
      getLayersMap: () => this.layersMap,
      getActiveLayerId: () => this.activeId,
      getRenderer: () => this.renderer,
      getReader: () => this.reader,
      decodeTile: (tile, scratch) => {
        const raw = decodeTile(tile, scratch);
        return raw && previewPixels(raw, tile.w, tile.h);
      },
      getScratchBuffer: () => SCRATCH,
      isDestroyed: () => this.destroyed,
      isContextLost: () => this.isContextLost(),
      isActivelyDrawing: (windowMs) => this.isActivelyDrawing(windowMs),
      getActivityTimestamps: () => ({ lastLocalDrawAt: this.lastLocalDrawAt, lastInteractionAt: this.lastInteractionAt }),
      getPendingReadCount: () => this.pendingReadCount,
      isHydrating: () => this.isHydrating(),
      hasHydrateBudget: () => this.hasHydrateBudget(),
      isLoadingPreviews: () => this.isLoadingSparsePreviews(),
      getColdPicture: (item) => this.completeSparsePreview(item as LayerItem)?.canvas ?? null,
      emitThumbnail: (layerId, url) => this.onThumbnail?.(layerId, url),
      restoreColdTiles: async (tiles) => {
        if (tiles.some(isSwappedColdTile)) await this.sandwichCache.getColdTileSwap().restoreTiles(tiles);
      },
    });

    // Register custom WebGL blend mode for Alpha-Lock (source-atop)
    try {
      const gl = (this.renderer as any).gl;
      const glState = (this.renderer as any).stateSystem || (this.renderer as any).state;
      if (gl && glState?.blendModesMap) {
        glState.blendModesMap['source-atop'] = [
          gl.DST_ALPHA,
          gl.ONE_MINUS_SRC_ALPHA,
          gl.ZERO,
          gl.ONE,
        ];
      }
    } catch (e) {
      console.warn('Register source-atop blend mode failed:', e);
    }

    this.tickTimer = setInterval(this.tick, 500);
  }

  /** How readAsync / readTilesAsync read the GPU (set once by the workspace, TileEngine.readRegionsAsync) */
  public setReader(reader: RegionReader, flushReads?: () => void) {
    this.reader = reader;
    this.onFlushReads = flushReads;
  }

  private flushPendingReads() {
    if (this.isContextLost()) return;
    if (this.pendingReadCount > 0) this.onFlushReads?.();
  }

  public setPaperVisible(visible: boolean): void {
    if (visible !== this.paperVisible) this.updateBackground(undefined, visible);
  }

  public isPaperVisible(): boolean {
    return this.paperVisible;
  }

  /**
   * The paper texture's own container. The workspace adds it to the viewport right above
   * `rootContainer`, so composites read from `rootContainer` (colour picking, thumbnails, the
   * navigator, exports) never include the grain.
   */
  public get paperTextureContainer(): Container {
    this.paperTextureOverlay ??= new PaperTextureOverlay();
    this.paperTextureOverlay.container.visible = this.paperVisible;
    return this.paperTextureOverlay.container;
  }

  /** Shows / updates / hides the non-destructive paper texture over the whole canvas */
  public setPaperTexture(settings: Partial<CanvasPaperTexture>): void {
    if (this.destroyed || this.isContextLost()) return;
    this.paperTextureOverlay ??= new PaperTextureOverlay();
    const changed = this.paperTextureOverlay.apply(settings, this.canvasWidth, this.canvasHeight);
    this.paperTextureOverlay.container.visible = this.paperVisible;
    if (changed) this.onStageChange?.();
  }

  public getPaperTexture(): CanvasPaperTexture | null {
    return this.paperTextureOverlay?.visible ? { ...this.paperTextureOverlay.settings } : null;
  }

  public updateBackground(bgColor?: string, visible = this.paperVisible, notify = true) {
    if (this.isContextLost()) return;
    const color = bgColor && bgColor.trim() !== '' ? bgColor : this.lastBgColor;
    this.lastBgColor = color;
    this.paperVisible = visible;
    if (this.paperTextureOverlay) this.paperTextureOverlay.container.visible = this.paperVisible;
    this.backgroundGraphic.visible = visible;
    this.backgroundGraphic.clear();

    // Crisp edge-free paper rectangle (no dark border rim or stroke around canvas perimeter)
    const view = this.infinite && this.viewBounds;
    const x = view ? Math.floor(view.x0) - 2048 : 0;
    const y = view ? Math.floor(view.y0) - 2048 : 0;
    const w = view ? Math.ceil(view.x1) + 2048 - x : this.canvasWidth;
    const h = view ? Math.ceil(view.y1) + 2048 - y : this.canvasHeight;
    this.refreshInfiniteGrid();
    this.backgroundGraphic
      .rect(x, y, w, h)
      .fill({ color });

    if (!visible && !this.paperCheckerGraphic) {
      const size = 16;
      const pixels = new Uint8Array(size * size * 4);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const shade = (x < size / 2) === (y < size / 2) ? 224 : 192;
          pixels.set([shade, shade, shade, 255], (y * size + x) * 4);
        }
      }
      const source = new BufferImageSource({
        resource: pixels, width: size, height: size, format: 'rgba8unorm', addressMode: 'repeat', scaleMode: 'nearest',
      });
      const checker = new TilingSprite({ texture: new Texture({ source }), width: this.canvasWidth, height: this.canvasHeight });
      checker.eventMode = 'none';
      this.paperCheckerGraphic = this.rootContainer.addChildAt(checker, this.rootContainer.getChildIndex(this.backgroundGraphic));
    }
    if (this.paperCheckerGraphic) {
      this.paperCheckerGraphic.position.set(x, y);
      this.paperCheckerGraphic.width = w;
      this.paperCheckerGraphic.height = h;
      this.paperCheckerGraphic.visible = !visible;
    }
    if (notify) this.onStageChange?.();
  }

  public setLocalLayerColors(overrides: Record<string, LayerColorMeta | null>): void {
    const entries = Object.entries(overrides);
    if (entries.length === Object.keys(this.localLayerColors).length && entries.every(([id, config]) => {
      if (!Object.hasOwn(this.localLayerColors, id)) return false;
      const prev = this.localLayerColors[id];
      return prev?.enabled === config?.enabled && prev?.mainColor === config?.mainColor && prev?.subColor === config?.subColor;
    })) return;
    this.localLayerColors = Object.fromEntries(entries.map(([id, config]) => [id, config && { ...config }]));
    if (this.lastSyncedLayers) this.syncLayers(this.lastSyncedLayers);
  }

  /** Live Layer Effects preview map (shown on this screen only while dragging sliders in the fx popover) */
  private layerEffectsPreviews = new Map<string, LayerEffectsMeta>();
  private normalPreviewState: NormalPreviewState | null = null;
  private normalPreviewActiveLayerId: string | null = null;
  private normalPreviewFilter: TangentNormal25DFilter | null = null;
  private normalPreviewKey = '';

  public setNormalLightingPreview(state: NormalPreviewState | null, activeLayerId: string | null): void {
    const next = state && state.enabled ? state : null;
    // Called on every redraw of the interface: without a change the layers must stay as they are, or
    // caches are thrown away and a merge under way believes the picture has changed
    const key = next ? JSON.stringify([activeLayerId, next]) : '';
    if (key === this.normalPreviewKey) return;
    this.normalPreviewKey = key;
    this.normalPreviewState = next;
    this.normalPreviewActiveLayerId = activeLayerId;
    if (this.normalPreviewState) {
      if (!this.normalPreviewFilter) {
        this.normalPreviewFilter = new TangentNormal25DFilter(this.normalPreviewState);
      } else {
        this.normalPreviewFilter.syncFromState(this.normalPreviewState);
      }
    } else if (this.normalPreviewFilter) {
      this.normalPreviewFilter.destroy();
      this.normalPreviewFilter = null;
    }
    if (this.lastSyncedLayers) this.syncLayers(this.lastSyncedLayers);
  }
  private hierarchy = new LayerHierarchy([]);
  private isolatedGroups = new Map<string, GroupView>();
  private groupSampleOrder: string[] = [];
  private groupDependencyCache = new Map<string, ReadonlySet<string>>();
  private activeMasks = new Map<string, LayerModel>();

  /** Layers whose effects are not simply their own: a folder's border handed to each layer inside */
  private folderBorders = new Map<string, LayerEffectsMeta | null>();
  /** What a layer is drawn with: the panel's live preview, folder borders, else its own effects */
  private effectsOf(layer: LayerModel): LayerEffectsMeta | null | undefined {
    return this.folderBorders.has(layer.id) ? this.folderBorders.get(layer.id) : this.layerEffectsPreviews.get(layer.id) ?? layer.meta?.effects;
  }

  public setLayerEffectsPreview(layerId: string, effects: LayerEffectsMeta | null): void {
    this.setLayerEffectsPreviews([[layerId, effects]]);
  }

  /** Effects shown while a setting is dragged, not saved yet; null: back to the layer's own */
  public setLayerEffectsPreviews(previews: Iterable<readonly [string, LayerEffectsMeta | null]>): void {
    for (const [layerId, effects] of previews) {
      if (effects) this.layerEffectsPreviews.set(layerId, effects);
      else this.layerEffectsPreviews.delete(layerId);
    }
    if (this.lastSyncedLayers) this.syncLayers(this.lastSyncedLayers);
  }

  public syncLayers(layers: LayerModel[]) {
    if (this.isContextLost()) return;
    this.deactivateStackCache();
    this.stackFilterRevision++;
    this.lastSyncedLayers = layers;
    const existingIds = new Set(this.layersMap.keys());
    const sorted = Array.from(new Map(layers.map((layer) => [layer.id, layer])).values())
      .sort((a, b) => a.sortOrder - b.sortOrder);
    const byId = new Map(sorted.map((l) => [l.id, l]));
    const hierarchy = this.hierarchy = new LayerHierarchy(sorted);
    this.groupDependencyCache.clear();
    const maskOf = this.activeMasks = new Map<string, LayerModel>();
    for (const layer of sorted) {
      if (layer.layerType === 'mask' && layer.parentId && layer.isVisible) maskOf.set(layer.parentId, layer);
    }
    this.folderBorders = resolveFolderBorders(sorted, (layer) => this.layerEffectsPreviews.get(layer.id) ?? layer.meta?.effects);
    const effectsFor = (group: LayerModel) => this.effectsOf(group);
    const isolatedIds = hierarchy.isolatedGroups(
      new Set(maskOf.keys()),
      (group) =>
        hasActiveLayerEffects(effectsFor(group)) ||
        Boolean(group.screentoneEnabled) ||
        hasActiveFilterMasks(group.meta?.filterMasks),
    );
    const layerPlacement = (model: LayerModel): { parent: Container; alpha: number; masks: LayerModel[] } => {
      let alpha = Math.max(0, Math.min(1, model.opacity));
      const own = maskOf.get(model.id);
      const masks = own ? [own] : [];
      for (const ancestor of hierarchy.ancestors(model)) {
        const isolated = this.isolatedGroups.get(ancestor.id);
        if (isolated && isolatedIds.has(ancestor.id)) return { parent: isolated.container, alpha, masks };
        alpha *= Math.max(0, Math.min(1, ancestor.opacity));
        const mask = maskOf.get(ancestor.id);
        if (mask) masks.push(mask);
      }
      return { parent: this.layersContainer, alpha, masks };
    };
    const order = new Map<string, number>();
    this.groupSampleOrder = [];
    const visit = (parentId: string | null) => {
      for (const model of hierarchy.childrenOf(parentId)) {
        order.set(model.id, order.size);
        if (model.layerType !== 'group') continue;
        if (isolatedIds.has(model.id)) {
          let entry = this.isolatedGroups.get(model.id);
          if (!entry) {
            const container = new Container({ label: 'group:' + model.id, sortableChildren: true });
            entry = { container, opacity: new AlphaFilter({ alpha: 1 }), masks: new Map() };
            this.isolatedGroups.set(model.id, entry);
          }
          const { parent, alpha } = layerPlacement(model);
          if (entry.container.parent !== parent) parent.addChild(entry.container);
          entry.container.visible = hierarchy.visible(model);
          entry.container.zIndex = order.get(model.id)!;
          // Pixi propagates Container.alpha to every child. Apply folder opacity to the combined pixels.
          entry.opacity.alpha = alpha;
          if (hierarchy.baseIds.has(model.id)) this.ensureGroupSample(entry);
        }
        visit(model.id);
        if (hierarchy.baseIds.has(model.id)) this.groupSampleOrder.push(model.id);
      }
    };
    visit(null);
    const drawable = sorted.filter((layer) => layer.layerType !== 'group');
    const incomingIds = new Set(drawable.map((l) => l.id));

    // Remove deleted layers
    for (const id of existingIds) {
      if (!incomingIds.has(id)) {
        const item = this.layersMap.get(id);
        if (item) this.destroyItem(item);
        this.layersMap.delete(id);
      }
    }

    const now = performance.now();
    // Create or update layers (bottom to top)
    let visibleCount = 0;
    for (const model of drawable) {
      let item = this.layersMap.get(model.id);

      if (!item) {
        item = new LayerItem(model, this);
        this.layersMap.set(model.id, item);
        this.layersContainer.addChild(item.display);
      } else {
        item.model = model;
      }

      const { config } = resolveEffectiveLayerColor(model.id, byId, this.localLayerColors);
      if (config) {
        const { mainColor, subColor = DEFAULT_LAYER_SUB_COLOR } = config;
        const key = `${mainColor}|${subColor}`;
        if (!item.layerColorFilter) item.layerColorFilter = new LayerColorFilter(mainColor, subColor);
        else if (item.layerColorKey !== key) item.layerColorFilter.setColors(mainColor, subColor);
        item.layerColorKey = key;
      } else if (item.layerColorFilter) {
        item.layerColorFilter.destroy();
        item.layerColorFilter = null;
        item.layerColorKey = undefined;
      }

      // Non-destructive Layer Effects on drawable layers
      const ownEffects = model.layerType !== 'mask' && model.layerType !== 'adjustment'
        ? (this.effectsOf(model) ?? null)
        : null;
      if (hasActiveLayerEffects(ownEffects) && ownEffects) {
        const fxKey = layerEffectsKey(ownEffects);
        if (!item.layerEffectsFilter) {
          item.layerEffectsFilter = new LayerEffectsFilter(ownEffects, this.canvasWidth, this.canvasHeight, this.layersContainer);
        } else if (item.layerEffectsKey !== fxKey) {
          item.layerEffectsFilter.setEffects(ownEffects);
        }
        item.layerEffectsKey = fxKey;
      } else if (item.layerEffectsFilter) {
        item.layerEffectsFilter.destroy();
        item.layerEffectsFilter = null;
        item.layerEffectsKey = undefined;
      }

      const isMask = model.layerType === 'mask';
      const effectiveVisible = !isMask && hierarchy.visible(model);
      const { parent, alpha: effectiveAlpha } = isMask
        ? { parent: this.layersContainer, alpha: 1 } : layerPlacement(model);
      if (item.display.parent !== parent) parent.addChild(item.display);

      // Onion skin (display only): the neighbouring frame in one flat colour, or shaded by its own lights and darks
      const { onionTint, onionMode, guideOnly } = model as LayerModel & { onionTint?: number; onionMode?: 'shade'; guideOnly?: boolean };
      item.guideOnly = guideOnly;
      item.onionFilter = onionTint === undefined ? null : this.getOnionFilter(onionTint, onionMode === 'shade');

      item.shown = effectiveVisible && model.layerType !== 'mask';
      if (item.shown && model.layerType !== 'adjustment') visibleCount++;
      if (item.shown) item.lastShown = now;
      item.display.visible = effectiveVisible;
      if (item.layerEffectsFilter) {
        item.effectsOpacity ??= new AlphaFilter({ alpha: 1 });
        item.effectsOpacity.alpha = effectiveAlpha;
      } else if (item.effectsOpacity) {
        item.effectsOpacity.destroy();
        item.effectsOpacity = null;
      }
      item.display.alpha = item.effectsOpacity ? 1 : effectiveAlpha;
      item.display.zIndex = order.get(model.id) ?? -1;
      item.sprite.visible = true;
      if (model.layerType === 'adjustment' && !item.adjust) this.createAdjustmentView(item);
      // An adjustment layer acts on the canvas as it is: it never moves
      const rt = model.layerType === 'adjustment' ? undefined : (model as LayerModel & { renderTransform?: Affine2D }).renderTransform;
      if (rt && !rt.isIdentity) {
        item.display.setFromMatrix(new Matrix(rt.a, rt.b, rt.c, rt.d, rt.tx, rt.ty));
        item.hasAnimatedTransform = true;
      } else if (this.transformPreview?.has(model.id)) {
        item.display.setFromMatrix(this.transformPreview.get(model.id)!);
      } else if (item.hasAnimatedTransform) {
        item.display.position.set(0, 0);
        item.display.scale.set(1, 1);
        item.display.rotation = 0;
        item.display.skew.set(0, 0);
        item.hasAnimatedTransform = false;
      }
      const frame = (model as LayerModel & { renderShapeFrame?: number }).renderShapeFrame;
      const pose = frame !== undefined && effectiveVisible && model.layerType === 'vector'
        ? this.vectorPictureFor?.(model, frame) : null;
      this.showPicture(item, pose ?? (model.meta?.live ? this.pictureFor?.(model) ?? null : null));
      const rd = model.layerType === 'adjustment' || model.layerType === 'group' || model.layerType === 'mask'
        ? undefined
        : (model as LayerModel & { renderDeform?: RenderDeformPayload }).renderDeform;
      this.syncDeformMesh(item, effectiveVisible ? rd : undefined);
      const rgh = model.layerType === 'adjustment' || model.layerType === 'group' || model.layerType === 'mask'
        ? undefined
        : (model as LayerModel & { renderGhosts?: RenderGhostCopy[] }).renderGhosts;
      this.syncGhostCopies(item, effectiveVisible ? rgh : undefined, parent, effectiveAlpha);
    }

    for (const [id, entry] of this.isolatedGroups) {
      if (!isolatedIds.has(id)) {
        this.destroyGroupView(entry);
        this.isolatedGroups.delete(id);
      } else if (!hierarchy.baseIds.has(id)) {
        this.dropGroupSample(entry);
      }
    }
    const masksFor = (model: LayerModel) => layerPlacement(model).masks;
    /** A scope composite is drawn from its members, their masks, and the clip bases (with masks) they use */
    const adjustmentDependencies = (memberIds: readonly string[]): string[] => {
      const ids = new Set<string>();
      for (const id of memberIds) {
        const member = byId.get(id);
        if (!member) continue;
        ids.add(id);
        for (const m of masksFor(member)) ids.add(m.id);
        const base = hierarchy.clipBase(member);
        if (!base) continue;
        ids.add(base.id);
        if (base.layerType === 'group') {
          for (const child of hierarchy.visibleGroupLayers(base.id)) ids.add(child.id);
        }
        const own = maskOf.get(base.id);
        if (own) ids.add(own.id);
      }
      return [...ids];
    };
    this.adjustmentOrder = drawable.filter((m) => m.layerType === 'adjustment').map((m) => m.id);
    for (const id of [...this.adjustmentPreviews.keys()]) if (!byId.has(id)) this.adjustmentPreviews.delete(id);

    // Filters sample masks and clipping bases as whole textures, and screentone works in canvas
    // pixels: those stay resident ONLY while actively referenced by visible layers/cels or being edited.
    // Phase 2.2: Hidden animation cel masks are no longer pinned, allowing them to hibernate into
    // LZ4 cold storage (and disk swap) just like hidden cels so hundreds of masked cels do not exhaust VRAM.
    this.structuralPins.clear();
    this.activeMaskIds.clear();
    for (const model of sorted) {
      if (model.layerType === 'mask') {
        if (model.id === this.activeId) this.activeMaskIds.add(model.id);
        continue;
      }
      if (!hierarchy.visible(model)) continue;
      for (const m of masksFor(model)) this.activeMaskIds.add(m.id);
      const ownMask = maskOf.get(model.id);
      if (ownMask) this.activeMaskIds.add(ownMask.id);
      const base = hierarchy.clipBase(model);
      if (base) {
        const baseMask = maskOf.get(base.id);
        if (baseMask) this.activeMaskIds.add(baseMask.id);
      }
    }
    for (const pin of this.pins.values()) {
      for (const id of pin.ids) {
        if (byId.get(id)?.layerType === 'mask') this.activeMaskIds.add(id);
      }
    }
    for (const model of sorted) {
      const item = this.layersMap.get(model.id);
      if (model.layerType === 'mask') {
        if (this.activeMaskIds.has(model.id)) {
          this.structuralPins.add(model.id);
          if (item) item.lastShown = now;
        }
      } else if (item?.shown && (model.screentoneEnabled || (model as LayerModel & { renderDeform?: RenderDeformPayload; renderGhosts?: RenderGhostCopy[] }).renderDeform || (model as LayerModel & { renderGhosts?: RenderGhostCopy[] }).renderGhosts?.length) && !item.adjust) {
        this.structuralPins.add(model.id);
      }
      const base = hierarchy.clipBase(model);
      if (base && base.layerType !== 'adjustment' && hierarchy.visible(model)) this.structuralPins.add(base.id);
    }
    if (!this.allowFullCanvasTextures) this.refreshSparseMaskSamples();
    let pendingThaw = 0;
    for (const item of this.layersMap.values()) {
      const needsWarm = item.shown || this.keepWarm(item) || this.activeMaskIds.has(item.model.id);
      if (!item.rt && !item.gpu && !this.isPinned(item) && needsWarm) {
        pendingThaw += item.cpu?.size ?? 0;
      }
    }
    for (const item of this.layersMap.values()) {
      const needsWarm = item.shown || this.keepWarm(item) || this.activeMaskIds.has(item.model.id);
      if (this.isPinned(item, true)) this.makeResident(item);
      else if (needsWarm && !item.rt && !item.gpu) {
        if (pendingThaw > 256 || (item.cpu?.size ?? 0) > this.viewThawThreshold) this.stageColdLayer(item);
        else this.thaw(item);
      }
    }
    this.startProgressiveHydrate();

    for (const m of drawable) {
      const maskItem = m.layerType === 'mask' ? this.layersMap.get(m.id) : undefined;
      if (!maskItem) continue;
      const maskActive = this.activeMaskIds.has(m.id);
      maskItem.display.visible = maskActive; // active masks keep transforms current; hidden cel masks hibernate
      maskItem.sprite.renderable = false;
      maskItem.display.filters = null;
    }

    const makeMaskFilters = (existing: Map<string, MaskFilter> | undefined, used: Map<string, MaskFilter>) =>
      (key: string, sprite: Sprite, inverse = false, channel: 'red' | 'alpha' = 'red') => {
        let filter = existing?.get(key);
        if (!filter) filter = new MaskFilter({ sprite, inverse, channel, resolution: 'inherit' });
        else if (filter.sprite !== sprite) filter.setSprite(sprite);
        filter.inverse = inverse;
        filter.clipToViewport = true;
        used.set(key, filter);
        return filter;
      };
    const maskFiltersOf = (masks: LayerModel[], create: ReturnType<typeof makeMaskFilters>) => masks.flatMap((mask) => {
      const item = this.layersMap.get(mask.id);
      return item ? [create('mask:' + mask.id, this.maskSample(item), Boolean(mask.meta?.maskInverted))] : [];
    });
    const clipFiltersOf = (model: LayerModel, create: ReturnType<typeof makeMaskFilters>): Filter[] => {
      const base = hierarchy.clipBase(model);
      if (!base) return [];
      const group = this.isolatedGroups.get(base.id)?.sample;
      if (group) return [create('clip:' + base.id, group.sprite, false, 'alpha')];
      const item = this.layersMap.get(base.id);
      if (!item) return [];
      const own = maskOf.get(base.id);
      const ownItem = own && this.layersMap.get(own.id);
      return [
        ...(item.adjust ? [] : [create('clip:' + base.id, this.maskSample(item), false, 'alpha')]),
        ...(ownItem ? [create('clipmask:' + own!.id, this.maskSample(ownItem), Boolean(own!.meta?.maskInverted))] : []),
      ];
    };

    for (const model of drawable) {
      const item = this.layersMap.get(model.id)!;
      if (model.layerType === 'mask') continue;
      item.sprite.renderable = true;
      item.sprite.mask = null;
      const used = new Map<string, MaskFilter>();
      const maskFilter = makeMaskFilters(item.maskFilters, used);
      const masks = masksFor(model);

      // Adjustment layer: its quad through its own / group masks (the coverage), then the adjustment
      if (item.adjust) {
        const view = item.adjust;
        const adjustment = normalizeAdjustment(this.adjustmentPreviews.get(model.id) ?? model.meta?.adjustment);
        const compiled = adjustment ? compileAdjustment(adjustment) : null;
        const scope = hierarchy.adjustmentScope(model);
        const active = Boolean(compiled && !compiled.identity && scope.kind !== 'none');
        view.scope = scope;
        view.dependencyIds = active && (scope.kind === 'clip' || scope.kind === 'group') ? adjustmentDependencies(scope.memberIds) : [];
        if (active) {
          if (adjustment?.kind === 'lut' && adjustment.params.hash && !hasLutData(adjustment.params.hash)) {
            void loadLayerLut(adjustment.params.hash, adjustment.params.title ?? '').then((ok) => {
              if (ok) {
                view.paramsKey = '';
                this.onStageChange?.();
              }
            });
          }
          const key = `${JSON.stringify(adjustment)}|${hasLutData(adjustment?.kind === 'lut' ? adjustment.params.hash : undefined) ? 1 : 0}|${model.blendMode}|${scope.kind}`;
          if (key !== view.paramsKey) {
            view.filter.setAdjustment(compiled!, model.blendMode, scope.kind !== 'root');
            view.paramsKey = key;
          }
          view.filter.scopeSprite = scope.kind === 'root' ? null : view.scopeSprite;
        } else {
          view.paramsKey = '';
        }
        if (!active || scope.kind === 'root') this.releaseAdjustmentScope(view);
        const maskList = active ? maskFiltersOf(masks, maskFilter) : [];
        // Everything below is redrawn through this layer: masks at screen resolution, cut to the view
        for (const f of maskList) {
          f.resolution = 'inherit';
          f.clipToViewport = true;
        }
        if (item.maskFilters?.size) {
          for (const [key, f] of item.maskFilters) if (!used?.has(key)) f.destroy();
        }
        item.maskFilters = used.size ? used : undefined;
        if (item.screentoneFilter) {
          item.screentoneFilter.destroy();
          item.screentoneFilter = null;
        }
        if (item.blendFilter) {
          item.blendFilter.filter.destroy();
          item.blendFilter = null;
        }
        if (item.display.blendMode !== 'normal') item.display.blendMode = 'normal';
        // Never draw the white quad without its filter
        item.display.renderable = active;
        const filters: Filter[] = active ? [...maskList, view.filter] : [];
        const prev = item.display.filters;
        if (!filters.length) {
          if (prev !== null) item.display.filters = null;
        } else if (!(prev && prev.length === filters.length && filters.every((f, idx) => prev[idx] === f))) {
          item.display.filters = filters;
        }
        continue;
      }

      const clip = clipFiltersOf(model, maskFilter);

      // Comic screentone
      if (model.screentoneEnabled) {
        try {
          const density = model.screentoneLpi ?? 40;
          const angleRad = ((model.screentoneAngle ?? 45) * Math.PI) / 180;
          const dotScale = model.screentoneDotScale ?? 1.0;
          if (!item.screentoneFilter) {
            item.screentoneFilter = this.createScreentoneFilter(density, angleRad, dotScale);
          } else {
            item.screentoneFilter.setParams(density, angleRad, dotScale, this.canvasWidth, this.canvasHeight);
          }
        } catch (err) {
          console.warn('Screentone filter creation:', err);
          item.screentoneFilter?.destroy();
          item.screentoneFilter = null;
        }
      } else if (item.screentoneFilter) {
        item.screentoneFilter.destroy();
        item.screentoneFilter = null;
      }

      // Non-destructive filter masks on normal layers
      const fmKey = filterMasksCacheKey(model.meta?.filterMasks);
      if (fmKey) {
        if (item.filterMaskKey !== fmKey) {
          item.filterMaskFilters?.forEach((f) => f.destroy());
          item.filterMaskFilters = createLiveFilterMaskStack(
            model.meta?.filterMasks,
            this.canvasWidth,
            this.canvasHeight,
            item.display,
            () => { this.onStageChange?.(); },
          );
          item.filterMaskKey = fmKey;
        }
      } else if (item.filterMaskFilters?.length) {
        item.filterMaskFilters.forEach((f) => f.destroy());
        item.filterMaskFilters = undefined;
        item.filterMaskKey = undefined;
      }

      // Multiplane Depth-of-Field Gaussian blur (shares exact blurFrag kernel with CPU export)
      const depthBlurMeta = model as LayerModel & { renderDepthBlur?: number; renderDepthLowRes?: boolean };
      const depthBlurR = typeof depthBlurMeta.renderDepthBlur === 'number' && depthBlurMeta.renderDepthBlur >= 0.35
        ? Math.min(32, depthBlurMeta.renderDepthBlur)
        : 0;
      if (depthBlurR > 0) {
        if (!item.depthBlurFilter) {
          item.depthBlurFilter = new DepthBlurFilter(depthBlurR, this.canvasWidth, this.canvasHeight, item.display);
        } else {
          item.depthBlurFilter.setParams(depthBlurR, this.canvasWidth, this.canvasHeight, item.display);
        }
        item.depthBlurFilter.setPreviewScale(depthBlurMeta.renderDepthLowRes ? 0.5 : 1);
      } else if (item.depthBlurFilter) {
        item.depthBlurFilter.destroy();
        item.depthBlurFilter = null;
      }

      // A3.3 GPU Motion Blur (only attached when velocity > 0; zero cost on still frames)
      const mbPayload = (model as LayerModel & { renderMotionBlur?: RenderMotionBlurPayload }).renderMotionBlur;
      if (mbPayload && (Math.hypot(mbPayload.vx, mbPayload.vy) >= 0.05 || Math.abs(mbPayload.angularDelta) >= 0.0005)) {
        if (!item.motionBlurFilter) {
          item.motionBlurFilter = new MotionBlurFilter(mbPayload, this.canvasWidth, this.canvasHeight, item.display);
        } else {
          item.motionBlurFilter.setParams(mbPayload, this.canvasWidth, this.canvasHeight, item.display);
        }
      } else if (item.motionBlurFilter) {
        item.motionBlurFilter.destroy();
        item.motionBlurFilter = null;
      }

      // Filter masks act on the layer's own pixels (what baking them writes), then screentone, colour, masks and clip, layer effects, depth blur, motion blur, onion skin and blend.
      const fmList = item.filterMaskFilters ?? [];
      const normalTargetId = this.normalPreviewState
        ? (this.normalPreviewState.layerId ?? this.normalPreviewActiveLayerId)
        : null;
      const useNormalPreview = Boolean(this.normalPreviewFilter && normalTargetId && model.id === normalTargetId);
      const hasAnyFilter = Boolean(item.screentoneFilter || item.layerColorFilter || fmList.length || clip.length || masks.length || item.layerEffectsFilter || item.depthBlurFilter || item.motionBlurFilter || useNormalPreview || item.onionFilter);
      const activeFilters: Filter[] = hasAnyFilter
        ? [
            ...fmList,
            ...(item.screentoneFilter ? [item.screentoneFilter] : []),
            ...(item.layerColorFilter ? [item.layerColorFilter] : []),
            ...maskFiltersOf(masks, maskFilter),
            ...clip,
            ...(item.layerEffectsFilter ? [item.layerEffectsFilter] : []),
            ...(item.depthBlurFilter ? [item.depthBlurFilter] : []),
            ...(item.motionBlurFilter ? [item.motionBlurFilter] : []),
            ...(item.effectsOpacity ? [item.effectsOpacity] : []),
            ...(useNormalPreview && this.normalPreviewFilter ? [this.normalPreviewFilter] : []),
            ...(item.onionFilter ? [item.onionFilter] : []),
          ]
        : [];
      if (item.maskFilters?.size) {
        for (const [key, f] of item.maskFilters) if (!used?.has(key)) f.destroy();
      }
      item.maskFilters = used.size ? used : undefined;

      // A container's blend mode is applied to its children, and with filters those are drawn into
      // the filters' own empty buffer first: multiply over transparent = black (蒙版＋色彩增值變黑).
      // So with filters the blend goes on the filters' output, as one more filter at the end.
      const mode = this.mapPixiBlendMode(model.blendMode);
      // Inside an isolated folder the layer is drawn into the folder's empty buffer: GL multiply
      // ignores the backdrop's alpha there and turns the layer black (圖層組內色彩增值變黑), so it
      // blends through a filter that does (multiply over transparent = the layer itself).
      // All non-hardware blend modes (color-dodge, color-burn, overlay, hard/soft/vivid/linear/pin
      // light, hard-mix, difference, exclusion, subtract, divide, darker/lighter-color, hue,
      // saturation, color, luminosity) MUST also run as a single container-level BlendModeFilter so
      // PixiJS 8 never propagates advanced blends onto individual 256x256 sparse tile sprites.
      const inIsolatedGroup = layerPlacement(model).parent !== this.layersContainer;
      const needsFilterBlend = isFilterBlendMode(mode) || (inIsolatedGroup && mode === 'multiply');
      if ((activeFilters.length > 0 || needsFilterBlend) && mode !== 'normal') {
        activeFilters.push(this.blendFilterFor(item, mode, needsFilterBlend || inIsolatedGroup));
        if (item.display.blendMode !== 'normal') item.display.blendMode = 'normal';
      } else {
        if (item.blendFilter) {
          item.blendFilter.filter.destroy();
          item.blendFilter = null;
        }
        if (item.display.blendMode !== mode) item.display.blendMode = mode;
      }
      if (activeFilters.length > 0) {
        const prev = item.display.filters;
        const same = prev && prev.length === activeFilters.length && activeFilters.every((f, idx) => prev[idx] === f);
        if (!same) item.display.filters = activeFilters;
      } else if (item.display.filters !== null) {
        item.display.filters = null;
      }
    }
    this.onStageChange?.();
    for (const id of isolatedIds) {
      const model = byId.get(id)!;
      const entry = this.isolatedGroups.get(id)!;
      const used = new Map<string, MaskFilter>();
      const create = makeMaskFilters(entry.masks, used);
      const filters: Filter[] = [...maskFiltersOf(masksFor(model), create), ...clipFiltersOf(model, create)];
      for (const [key, filter] of entry.masks) if (!used.has(key)) filter.destroy();
      entry.masks = used;
      // Folder-level screentone
      if (model.screentoneEnabled) {
        try {
          const density = model.screentoneLpi ?? 40;
          const angleRad = ((model.screentoneAngle ?? 45) * Math.PI) / 180;
          const dotScale = model.screentoneDotScale ?? 1.0;
          if (!entry.screentoneFilter) {
            entry.screentoneFilter = this.createScreentoneFilter(density, angleRad, dotScale);
          } else {
            entry.screentoneFilter.setParams(density, angleRad, dotScale, this.canvasWidth, this.canvasHeight);
          }
          filters.push(entry.screentoneFilter);
        } catch (err) {
          console.warn('Group screentone filter creation:', err);
          entry.screentoneFilter?.destroy();
          entry.screentoneFilter = null;
        }
      } else if (entry.screentoneFilter) {
        entry.screentoneFilter.destroy();
        entry.screentoneFilter = null;
      }
      // Folder-level non-destructive filter masks
      const groupFmKey = filterMasksCacheKey(model.meta?.filterMasks);
      if (groupFmKey) {
        if (entry.filterMaskKey !== groupFmKey) {
          entry.filterMaskFilters?.forEach((f) => f.destroy());
          entry.filterMaskFilters = createLiveFilterMaskStack(
            model.meta?.filterMasks,
            this.canvasWidth,
            this.canvasHeight,
            this.layersContainer,
            () => { this.onStageChange?.(); },
          );
          entry.filterMaskKey = groupFmKey;
        }
        // On the folder's merged content, before its own mask and clipping (as on a layer)
        if (entry.filterMaskFilters?.length) filters.unshift(...entry.filterMaskFilters);
      } else if (entry.filterMaskFilters?.length) {
        entry.filterMaskFilters.forEach((f) => f.destroy());
        entry.filterMaskFilters = undefined;
        entry.filterMaskKey = undefined;
      }
      const effects = effectsFor(model);
      if (effects && hasActiveLayerEffects(effects)) {
        const key = layerEffectsKey(effects);
        if (!entry.effects) entry.effects = new LayerEffectsFilter(effects, this.canvasWidth, this.canvasHeight, this.layersContainer);
        else if (entry.effectsKey !== key) entry.effects.setEffects(effects);
        entry.effectsKey = key;
        filters.push(entry.effects);
      } else if (entry.effects) {
        entry.effects.destroy();
        entry.effects = undefined;
        entry.effectsKey = undefined;
      }
      filters.push(entry.opacity);
      const mode = this.mapPixiBlendMode(model.blendMode);
      if (entry.blend?.mode !== mode) {
        entry.blend?.filter.destroy();
        entry.blend = mode === 'normal' ? undefined : { mode, filter: this.createBlendFilter(mode, true) };
      }
      if (entry.blend) filters.push(entry.blend.filter);
      for (const filter of filters) {
        filter.clipToViewport = true;
        filter.resolution = 'inherit';
      }
      const previous = entry.container.filters;
      if (!previous || previous.length !== filters.length || filters.some((filter, i) => filter !== previous[i])) {
        entry.container.filters = filters;
      }
      entry.container.sortChildren();
    }
    this.layersContainer.sortChildren();
    this.sandwichCache.setVisibleLayerCount(visibleCount);
  }

  /** The last filter of a filtered layer: composites the filtered pixels with the layer's blend mode */
  private blendFilterFor(item: LayerItem, mode: string, isolate = false): Filter {
    const key = isolate ? mode + ':isolated' : mode;
    if (item.blendFilter?.mode === key) return item.blendFilter.filter;
    item.blendFilter?.filter.destroy();
    const filter = this.createBlendFilter(mode, isolate);
    item.blendFilter = { mode: key, filter };
    return filter;
  }

  /**
   * A filter that draws its input with blend mode `mode` (a mapPixiBlendMode result). Put it last in
   * a filter list instead of setting blendMode on something that has filters (merge-down does too).
   */
  public createBlendFilter(mode: string, isolate = false): Filter {
    const customFilter = (isolate || isFilterBlendMode(mode)) ? createGroupBlendFilter(mode) : undefined;
    if (customFilter) return customFilter;
    const Advanced = ADVANCED_BLEND_FILTERS[mode];
    if (Advanced) {
      const f = new Advanced();
      f.clipToViewport = true;
      f.resolution = 'inherit';
      return f;
    }
    const filter = new AlphaFilter({ alpha: 1 }); // pass-through drawn with a GL blend (multiply, screen, add, erase)
    filter.blendMode = mode as Filter['blendMode'];
    filter.clipToViewport = true;
    filter.resolution = 'inherit';
    return filter;
  }

  /* ---------- Adjustment layers (調整圖層) ---------- */

  /** Edit-dialog previews: parameters shown instead of the layer's own, on this screen only */
  private adjustmentPreviews = new Map<string, LayerAdjustment>();
  /** Adjustment layers bottom to top (their scope composites are refreshed in this order) */
  private adjustmentOrder: string[] = [];
  private lastSyncedLayers: LayerModel[] | null = null;

  private createAdjustmentView(item: LayerItem) {
    const quad = new Sprite(Texture.WHITE);
    quad.label = 'adjustment-quad';
    quad.width = this.canvasWidth;
    quad.height = this.canvasHeight;
    item.display.addChild(quad);
    item.adjust = {
      quad,
      filter: new AdjustmentFilter(),
      paramsKey: '',
      scope: { kind: 'root' },
      dependencyIds: [],
      scopeRT: null,
      scopeSprite: null,
      scopeKey: '',
      scopeMode: '',
    };
  }

  private releaseAdjustmentScope(view: AdjustmentView) {
    // Unbound first: a texture destroyed while bound to the shader warns (and may be sampled once more)
    view.filter.clearScope();
    if (view.scopeSprite) {
      view.scopeSprite.parent?.removeChild(view.scopeSprite);
      view.scopeSprite.destroy();
    }
    view.scopeRT?.destroy(true);
    view.scopeRT = null;
    view.scopeSprite = null;
    view.scopeKey = '';
    view.scopeMode = '';
  }

  /**
   * Shows `adjustment` instead of the layer's own parameters (the edit dialog's live preview, on
   * this screen only — nothing is saved or sent); null goes back to the layer's parameters.
   */
  public setAdjustmentPreview(layerId: string, adjustment: LayerAdjustment | null) {
    if (this.isContextLost()) return;
    const normalized = adjustment ? normalizeAdjustment(adjustment) : null;
    if (normalized) this.adjustmentPreviews.set(layerId, normalized);
    else if (!this.adjustmentPreviews.delete(layerId)) return;
    const item = this.layersMap.get(layerId);
    if (!item?.adjust || !this.lastSyncedLayers) return;
    // Same scope, new parameters: only the filter changes (a slider drag stays cheap)
    const view = item.adjust;
    const shown = normalizeAdjustment(normalized ?? item.model.meta?.adjustment);
    const compiled = shown ? compileAdjustment(shown) : null;
    const active = Boolean(compiled && !compiled.identity && view.scope.kind !== 'none');
    if (active && view.paramsKey) {
      const key = `${JSON.stringify(shown)}|${item.model.blendMode}|${view.scope.kind}`;
      if (key !== view.paramsKey) {
        view.filter.setAdjustment(compiled!, item.model.blendMode, view.scope.kind !== 'root');
        view.paramsKey = key;
      }
      this.onStageChange?.();
      return;
    }
    this.syncLayers(this.lastSyncedLayers);
  }

  /** What a scope composite is drawn from, as one string (see adjustmentScopeIsFresh) */
  private adjustmentScopeFingerprint(view: AdjustmentView, drawing: boolean): string {
    const deps: ScopeDependencyState[] = [];
    for (const id of view.dependencyIds) {
      const dep = this.layersMap.get(id);
      if (!dep) continue;
      const d = dep.display;
      const extra = [
        dep.adjust ? `${dep.adjust.paramsKey}#${dep.adjust.scopeKey}` : '',
        dep.model.meta?.maskInverted ? 'inv' : '',
        (dep.model as LayerModel & { onionTint?: number }).onionTint ?? '',
        dep.model.screentoneEnabled ? `st${dep.model.screentoneLpi},${dep.model.screentoneAngle},${dep.model.screentoneDotScale}` : '',
        dep.layerColorKey ?? '',
        dep.layerEffectsKey ?? '',
        // A resident layer drawn on as a whole texture does not bump its version per dab
        drawing && id === this.activeId ? performance.now() : '',
      ].join(';');
      deps.push({
        id,
        version: dep.version,
        visible: d.visible,
        renderable: d.renderable,
        alpha: d.alpha * (dep.effectsOpacity?.alpha ?? 1),
        blendMode: dep.model.blendMode,
        clipToBelow: dep.model.clipToBelow,
        sortOrder: dep.model.sortOrder,
        updatedAt: dep.model.updatedAt,
        transform: [d.x, d.y, d.scale.x, d.scale.y, d.rotation, d.skew.x, d.skew.y],
        extra,
      });
    }
    return adjustmentScopeKey(view.scope.kind, deps);
  }

  /**
   * Renders the clip / group scope composites that are out of date, bottom to top (a nested
   * adjustment's own scope first). `full` = for a whole-canvas composite (readbacks, exports):
   * every tile, cold ones too; otherwise what the current view needs.
   */
  public updateAdjustmentScopes(full = false, region?: Rect): boolean {
    if (this.isContextLost()) return false;
    if (full || this.adjustmentOrder.length > 0) this.deactivateStackCache();
    if (this.adjustmentOrder.length === 0) return false;
    const bounds = this.infinite && this.viewBounds;
    const area = this.infinite && (region ?? (bounds ? {
      x: Math.floor(bounds.x0), y: Math.floor(bounds.y0),
      w: Math.max(1, Math.ceil(bounds.x1) - Math.floor(bounds.x0)),
      h: Math.max(1, Math.ceil(bounds.y1) - Math.floor(bounds.y0)),
    } : { x: 0, y: 0, w: TS, h: TS }));
    const mode = area ? `region:${full}:${area.x},${area.y},${area.w},${area.h}` : full ? 'full' : `view:${this.lastViewGridKey}`;
    const drawing = this.isActivelyDrawing();
    let rendered = false;
    for (const id of this.adjustmentOrder) {
      const item = this.layersMap.get(id);
      const view = item?.adjust;
      if (view && area) {
        view.quad.position.set(area.x, area.y);
        view.quad.width = area.w;
        view.quad.height = area.h;
      }
      if (!item || !view || !view.paramsKey || (view.scope.kind !== 'clip' && view.scope.kind !== 'group')) continue;
      if (!item.display.visible || !item.display.renderable) continue;
      const key = `${this.stackFilterRevision}:${this.adjustmentScopeFingerprint(view, drawing)}`;
      if (adjustmentScopeIsFresh(view.scopeKey, view.scopeMode, key, mode)) continue;
      this.renderAdjustmentScope(item, view, view.scope.memberIds, full, area || undefined);
      view.scopeKey = key;
      view.scopeMode = mode;
      rendered = true;
    }
    return rendered;
  }

  /** The scope's layers alone, on transparent, in canvas space (everything else is left out) */
  private renderAdjustmentScope(item: LayerItem, view: AdjustmentView, memberIds: readonly string[], full: boolean, region?: Rect) {
    const { x, y, w, h } = region ?? { x: 0, y: 0, w: this.canvasWidth, h: this.canvasHeight };
    const resolution = adjustmentScopeRenderResolution(w, h, this.maxTextureSize, this.maxScopePixels);
    if (!view.scopeRT || view.scopeRT.source.resolution !== resolution || view.scopeRT.width !== w || view.scopeRT.height !== h) {
      this.releaseAdjustmentScope(view);
      view.scopeRT = RenderTexture.create({ format: this.layerFormat, width: w, height: h, resolution });
      const sprite = new Sprite(view.scopeRT);
      sprite.label = 'adjustment-scope';
      sprite.renderable = false; // only sampled by the filter
      item.display.addChild(sprite);
      view.scopeSprite = sprite;
    }
    view.scopeSprite?.position.set(x, y);
    view.filter.scopeSprite = view.scopeSprite;
    const draw = () => this.renderer.render({ container: this.layersContainer, target: view.scopeRT!, transform: region ? new Matrix().translate(-x, -y) : undefined, clear: true, clearColor: [0, 0, 0, 0] });
    this.withAdjustmentScopeSource(item, memberIds, () => {
      if (full && !this.allowFullCanvasTextures) {
        this.renderCompositeChunk(view.scopeRT!, { x, y, w, h }, false, undefined, false);
      } else if (full) this.withAllTilesVisible(draw, true);
      else draw();
    });
  }

  private withAdjustmentScopeSource(item: LayerItem, memberIds: readonly string[], draw: () => void) {
    const members = new Set(memberIds);
    const left: Container[] = [];
    for (const other of this.layersMap.values()) {
      // Masks stay: their (unrendered) sprites are sampled by the members' mask filters
      if (other.model.layerType === 'mask' || members.has(other.model.id) || !other.display.renderable) continue;
      other.display.renderable = false;
      left.push(other.display);
    }
    const overlay = this.filterOverlaySprite;
    const overlayRenderable = overlay?.renderable ?? false;
    if (overlay) overlay.renderable = false;
    try {
      const boundary = [...this.hierarchy.ancestors(item.model)].find(({ id }) => this.isolatedGroups.has(id));
      if (boundary) this.withGroupSource(boundary.id, draw, 'adjustment');
      else draw();
    } finally {
      for (const d of left) d.renderable = true;
      if (overlay) overlay.renderable = overlayRenderable;
    }
  }

  /* ---------- Residency ---------- */

  /**
   * The layer being edited. It is not made resident (a 10000×8000 layer is 305 MB, twice with its
   * before-state): it stays sparse, the brush draws into its tiles, and it is never frozen to the CPU.
   */
  private magFilter: MagFilter = 'linear';
  private dirtyGutters?: Set<GpuTile>;
  /** Whether the canvas is zoomed in far enough to show sharp pixels (see setPixelated) */
  public get pixelated() {
    return this.magFilter === 'nearest';
  }
  /**
   * Zoomed in far (CSP / Krita): canvas pixels shown as sharp squares instead of bilinear blur.
   * Applies to the atlas pages (warm tiles, previews, masks) and resident layer textures.
   */
  public setPixelated(on: boolean, notify = true) {
    if (this.isContextLost()) return;
    const mode: MagFilter = on ? 'nearest' : 'linear';
    if (this.magFilter === mode) return;
    this.magFilter = mode;
    if (mode === 'nearest') this.lastUseMips = false;
    this.atlas.setMagFilter(mode);
    if (this.wrapRT) applyMagFilter(this.wrapRT, mode);
    for (const item of this.layersMap.values()) {
      if (item.rt) applyMagFilter(item.rt, mode);
      for (const { texture } of item.picture?.drawn.values() ?? []) {
        texture.source.style.magFilter = mode;
        texture.source.style.update();
      }
    }
    if (notify) this.onStageChange?.();
  }

  /**
   * Before a frame. Shown smaller than 1:1 (`scale`: screen pixels per canvas pixel), layer
   * textures are sampled from mip levels that average every canvas pixel under a screen pixel
   * (bilinear alone skips some, so thin lines turn jagged zoomed out). Only textures on screen get
   * levels; they are rebuilt after writes and freed a while after zooming back in.
   */
  public prepareView(scale: number) {
    if (this.isContextLost() || this.replaying) return;
    if (this.infinite && scale > 0 && Number.isFinite(scale) && scale !== this.gridScale) {
      this.gridScale = scale;
      this.refreshInfiniteGrid();
    }
    const drawing = this.isActivelyDrawing(0);
    const hydrating = Boolean(this.hydrateInFlight || this.hydrateRaf || this.hydrateTimer);
    if (this.magFilter !== 'nearest') this.flushTileGutters(drawing);
    this.refreshSparsePreviews(hydrating && this.hasHydrateBudget());
    if (this.filterOverlayLayerId) this.setFilterUnderlayVisible(false);
    this.refreshSparseMaskSamples();
    this.refreshViewGroupSamples();
    if (this.updateAdjustmentScopes(false)) this.refreshViewGroupSamples(true);
    const now = performance.now();
    if (drawing && this.sandwichCache.isNavigationDraftActiveRaw()) {
      this.setNavigationDraftActive(false, false);
    }
    const navDraftActive = !drawing && this.sandwichCache.isNavigationDraftActive(this.canvasWidth, this.canvasHeight, false);
    const useMips = this.mips.supported && this.magFilter !== 'nearest'
      && resolveMipmapHysteresis(scale, this.lastUseMips, navDraftActive);
    this.lastUseMips = useMips;
    const sharpDelay = Math.max(
      SHARP_MIP_IDLE_MS - (now - this.lastInteractionAt),
      SHARP_MIP_IDLE_MS - (now - this.lastLocalDrawAt),
    );
    const fastMip = drawing || navDraftActive || hydrating || sharpDelay > 0;
    if (this.sharpMipTimer) {
      clearTimeout(this.sharpMipTimer);
      this.sharpMipTimer = null;
    }
    if (useMips && fastMip) {
      this.sharpMipTimer = setTimeout(() => {
        this.sharpMipTimer = null;
        if (!this.destroyed) this.onStageChange?.();
      }, drawing || hydrating ? SHARP_MIP_IDLE_MS : sharpDelay);
    } else if (!useMips) {
      this.mips.suspend();
      this.mips.releaseIdle(MIP_IDLE_MS);
    }
    if (useMips) {
      const live = [...this.layersMap.values()].filter((item) => item.shown);
      if (this.previewContainer.visible) live.push(this.preview);
      if (!this.ensureViewMips(live, fastMip)) {
        this.deactivateStackCache();
        this.onStageChange?.(); // The workspace schedules the next animation frame.
        return;
      }
    }
    this.syncStackCache(useMips, fastMip, drawing);
  }

  private flushTileGutters(drawing: boolean) {
    const dirty = this.dirtyGutters;
    if (!dirty?.size) return;
    const writes: GutterWrite[] = [];
    const updated = new Set<LayerItem>();
    const processed: GpuTile[] = [];
    const budget = drawing ? GUTTER_TILES_PER_DRAW_FRAME : GUTTER_TILES_PER_FRAME;
    for (const tile of dirty) {
      if (processed.length >= budget) break;
      processed.push(tile);
      const { item, col, row } = tile;
      const gpu = item.gpu;
      if (item.destroyed || item.rt || !gpu || gpu.get(keyOf(col, row)) !== tile) continue;
      const plan = planTileGutters(tile, this.cols, this.rows, GUTTER, (c, r) => {
        const key = keyOf(c, r);
        return gpu.get(key) ?? (item.coldTiles.has(key) ? 'cold' : undefined);
      }, this.infinite);
      // Canvas-edge gutters keep their existing clamp. Cold neighbors requeue the region
      // when uploaded or removed, so waiting on CPU/disk tiles doesn't keep the render loop awake.
      for (const direction of plan) {
        if (direction.kind === 'copy' || direction.kind === 'clear') {
          writes.push(...direction.writes);
          updated.add(item);
        }
      }
    }
    if (writes.length) {
      this.atlas.syncGutters(writes);
      for (const item of updated) {
        item.stackRevision++;
        const maskSample = this.sparseMaskSamples.get(item);
        if (maskSample) maskSample.version = -1;
      }
    }
    for (const tile of processed) dirty.delete(tile);
    if (dirty.size) this.onStageChange?.();
  }

  private ensureViewMips(items: readonly LayerItem[], fastMip: boolean): boolean {
    const pages = this.visiblePages;
    pages.clear();
    for (const item of items) {
      for (const tile of item.gpu?.values() ?? []) {
        if (tile.sprite.visible && this.isTileInView(tile.col, tile.row)) pages.add(tile.slot.page);
      }
    }
    const targets: Array<{ source: TextureSource; levels: number; slotPitch: number }> = [];
    for (const item of items) {
      if (item.rt && item.sprite.parent === item.display && item.sprite.visible && item.display.visible) {
        const source = item.sprite.texture.source;
        targets.push({ source, levels: fullMipLevels(source.pixelWidth, source.pixelHeight), slotPitch: 0 });
        // The untouched side of a filter's before | after split, else it looks rougher than the filtered one
        const own = item.rt.source;
        if (item.rt === this.comparedTexture && own !== source) {
          targets.push({ source: own, levels: fullMipLevels(own.pixelWidth, own.pixelHeight), slotPitch: 0 });
        }
      }
    }
    for (const rt of this.atlas.pageTextures(pages)) {
      targets.push({ source: rt.source, levels: ATLAS_MIP_LEVELS, slotPitch: PITCH });
    }
    if (!targets.length) return true;

    // Pass 1: Ensure every visible dirty/disabled texture has an enabled mip chain before screen draw.
    // Leaving a page clamped to TEXTURE_MAX_LEVEL = 0 on zoomed-out multi-page atlases (especially
    // Android's 4x4 pages) makes thin lines shatter into aliased dots and flash between frames.
    if (fastMip) {
      for (const t of targets) {
        this.mips.ensure(t.source, t.levels, t.slotPitch, true, Infinity);
      }
      return true;
    }

    if (typeof this.mips.hasReadyMips === 'function') {
      for (const t of targets) {
        if (!this.mips.hasReadyMips(t.source, t.slotPitch)) {
          this.mips.ensure(t.source, t.levels, t.slotPitch, true, Infinity);
        }
      }
    }

    // Pass 2: Progressively upgrade already-mipmapped textures to sharp 4-tap mips within frame budget.
    const deadline = performance.now() + MIP_FRAME_BUDGET_MS;
    for (const t of targets) {
      if (!this.mips.ensure(t.source, t.levels, t.slotPitch, false, deadline)) return false;
    }
    return true;
  }

  private deactivateStackCache() {
    this.sandwichCache.deactivate();
  }

  private releaseStackCache() {
    this.sandwichCache.release(this.isContextLost());
  }

  public getStackCacheStats() {
    return this.sandwichCache.getStats();
  }

  /** Phase 2.1: Switches between Local Mode (lossless Sandwich Cache) and Multiplayer Mode (remote-isolated pipeline). */
  public setRenderPipelineMode(mode: RenderPipelineMode) {
    this.sandwichCache.setRenderPipelineMode(mode);
  }

  public getRenderPipelineMode(): RenderPipelineMode {
    return this.sandwichCache.getRenderPipelineMode();
  }

  public setSandwichCacheEnabled(enabled: boolean) {
    this.sandwichCache.setSandwichCacheEnabled(enabled);
  }

  /** Phase 2.1 Track B: Marks remote painter activity on a layer/tiles for multiplayer VRAM quota & cache bypass. */
  public markRemoteActivity(layerId: string, tiles?: ReadonlyArray<{ col: number; row: number }>) {
    this.sandwichCache.markRemoteActivity(layerId, this.layersMap.get(layerId), tiles, keyOf);
  }

  /** The optional navigation draft applies to large canvases and deep visible stacks. */
  public isLargeCanvasForNavigationDraft(): boolean {
    return this.sandwichCache.isLargeCanvasForNavigationDraft(this.canvasWidth, this.canvasHeight);
  }

  /** Phase 2.5: Enables/disables the opt-in rapid navigation draft preview (default OFF). Never affects drawing. */
  public setNavigationDraftEnabled(enabled: boolean) {
    this.sandwichCache.setNavigationDraftEnabled(
      enabled,
      this.canvasWidth,
      this.canvasHeight,
      this.isActivelyDrawing(0),
      () => this.snapBackNavigationDraft(true),
    );
  }

  public isNavigationDraftEnabled(): boolean {
    return this.sandwichCache.isNavigationDraftEnabled();
  }

  public isNavigationDraftActive(): boolean {
    return this.sandwichCache.isNavigationDraftActive(
      this.canvasWidth,
      this.canvasHeight,
      this.isActivelyDrawing(0),
    );
  }

  private snapBackNavigationDraft(notify: boolean) {
    if (!this.destroyed && !this.isContextLost()) {
      this.scheduleHydrate();
      if (notify) this.onStageChange?.();
    }
  }

  public setNavigationDraftActive(active: boolean, notify = true) {
    this.sandwichCache.setNavigationDraftActive(
      active,
      this.canvasWidth,
      this.canvasHeight,
      this.isActivelyDrawing(0),
      () => this.snapBackNavigationDraft(notify),
    );
  }

  /** Phase 2.5: Pulses opt-in rapid navigation draft during continuous pan/zoom and snaps back to 1:1 when idle. */
  public pulseNavigationDraft(idleMs = 140) {
    this.sandwichCache.pulseNavigationDraft(
      idleMs,
      this.canvasWidth,
      this.canvasHeight,
      () => this.isActivelyDrawing(0),
      () => this.snapBackNavigationDraft(true),
    );
  }

  public getRenderPipelineStats() {
    return this.sandwichCache.getRenderPipelineStats(
      this.layersMap,
      this.canvasWidth,
      this.canvasHeight,
      this.isActivelyDrawing(0),
    );
  }

  private syncStackCache(useMips: boolean, fastMip: boolean, drawing: boolean) {
    this.sandwichCache.sync(
      {
        renderer: this.renderer,
        rootContainer: this.rootContainer,
        layersContainer: this.layersContainer,
        previewContainer: this.previewContainer,
        backgroundGraphic: this.backgroundGraphic,
        paperCheckerGraphic: this.paperCheckerGraphic,
        layersMap: this.layersMap,
        activeId: this.activeId,
        destroyed: this.destroyed,
        wrapAroundEnabled: this.wrapAroundEnabled,
        stackCacheSuspended: this.stackCacheSuspended,
        adjustmentCount: this.adjustmentOrder.length,
        hasFilterOverlay: Boolean(this.filterOverlaySprite) || this.transformPreview !== null,
        hasIsolatedGroups: this.isolatedGroups.size > 0,
        isConstrainedDevice: this.deviceProfile.isConstrained,
        canvasWidth: this.canvasWidth,
        canvasHeight: this.canvasHeight,
        infinite: this.infinite,
        wideColor: this.effectiveColorDepth === 16,
        drawing: drawing || performance.now() - this.lastLocalDrawAt < 140,
        hasCompletePreview: id => Boolean(this.completeSparsePreview(this.layersMap.get(id)!)),
        maxTextureSize: this.maxTextureSize,
        magFilter: this.magFilter,
        lastBgColor: this.lastBgColor,
        paperVisible: this.paperVisible,
        stackFilterRevision: this.stackFilterRevision,
        isContextLost: () => this.isContextLost(),
        onStageChange: () => {
          this.onStageChange?.();
        },
      },
      useMips,
      fastMip,
    );
  }

  public setActiveLayer(layerId: string | null) {
    if (this.isContextLost()) return;
    if (this.activeId !== layerId) this.deactivateStackCache();
    this.activeId = layerId;
    const item = layerId ? this.layersMap.get(layerId) : undefined;
    if (item && item.model.layerType === 'mask') {
      this.activeMaskIds.add(layerId!);
      this.structuralPins.add(layerId!);
      item.display.visible = true;
      item.lastShown = performance.now();
      if (this.allowFullCanvasTextures && !item.rt) this.makeResident(item);
      else if (!item.rt && !item.gpu) this.stageColdLayer(item);
    } else if (item && !item.rt && !item.gpu) {
      this.stageColdLayer(item);
    }
    if (item?.coldTiles.size) this.scheduleHydrate();
  }

  /** Keeps layers in GPU storage until pinned to null. A single ID also requests a whole texture. */
  public pin(reason: string, ids: string | readonly string[] | null) {
    if (this.isContextLost()) return;
    if (ids === null) {
      this.pins.delete(reason);
      return;
    }
    const whole = typeof ids === 'string';
    const layerIds = whole ? [ids] : ids;
    this.pins.set(reason, { ids: layerIds, whole });
    for (const id of layerIds) {
      const item = this.layersMap.get(id);
      if (!item || item.adjust) continue;
      if (whole) this.makeResident(item);
      else if (!item.rt && !item.gpu) this.stageColdLayer(item);
    }
  }

  private isPinned(item: LayerItem, whole = false) {
    if (this.allowFullCanvasTextures && this.structuralPins.has(item.model.id)) return true;
    for (const pin of this.pins.values()) {
      if ((!whole || pin.whole) && pin.ids.includes(item.model.id)) return true;
    }
    return false;
  }

  private keepWarm(item: LayerItem) {
    // An adjustment layer is an empty warm layer for good: nothing to freeze, never resident
    return item.model.id === this.activeId || item.adjust !== null || this.activeMaskIds.has(item.model.id);
  }

  /** @internal Every outside read of a layer's texture: resident from now, possibly written */
  use(item: LayerItem): RenderTexture {
    if (this.isContextLost()) return this.inactiveTexture();
    if (!this.allowFullCanvasTextures) throw new RangeError('This layer requires a sparse drawing target');
    this.flushPendingReads();
    item.lastUsed = performance.now();
    item.version++;
    if (!item.rt) {
      this.makeResident(item);
      // A tool is about to edit the whole texture: its before-state is the layer as of now (or the
      // backed-up tiles of an edit in progress, which makeResident turned into pp). Taken lazily
      // later, it would copy the tool's own edit and undo / cancel would change nothing.
      if (!item.pp && item.rt) item.pp = this.copyTexture(item.rt);
    }
    item.rtBlank = false;
    item.ppClean = false;
    item.cleanCache.clear();
    if (item.ppReleased) {
      item.pp = this.copyTexture(item.rt!);
      item.ppReleased = false;
    }
    return item.rt!;
  }

  /* ---------- Sparse tiles ---------- */

  private tileSize(col: number, row: number) {
    if (this.infinite) return { w: TS, h: TS };
    return { w: Math.min(TS, this.canvasWidth - col * TS), h: Math.min(TS, this.canvasHeight - row * TS) };
  }

  /** A tile with the slot's pixels shown at its canvas position (pixels are written by the caller) */
  private isTileInView(col: number, row: number): boolean {
    if (!this.viewBounds) return true;
    const x0 = this.viewBounds.x0 - TS;
    const y0 = this.viewBounds.y0 - TS;
    const x1 = this.viewBounds.x1 + TS;
    const y1 = this.viewBounds.y1 + TS;
    return (col + 1) * TS >= x0 && col * TS <= x1 && (row + 1) * TS >= y0 && row * TS <= y1;
  }

  /**
   * Updates the active canvas viewport rectangle so offscreen layer tiles are culled from Pixi's
   * scene traversal and cold offscreen tiles reheat smoothly within a per-frame time budget.
   */
  public setViewportBounds(viewportBounds: LayerManager['viewBounds']) {
    if (this.isContextLost()) return;
    this.viewportBounds = viewportBounds;
    const bounds = this.wrapAroundEnabled
      ? { x0: 0, y0: 0, x1: this.canvasWidth, y1: this.canvasHeight }
      : viewportBounds;
    this.viewBounds = bounds;
    if (this.infinite) {
      if (bounds && ![bounds.x0, bounds.y0, bounds.x1, bounds.y1].every(Number.isFinite)) this.viewBounds = null;
      this.updateBackground(undefined, this.paperVisible, false);
    }
    const now = performance.now();
    this.lastInteractionAt = now;
    const c0 = bounds ? Math.max(this.minTile, Math.ceil((bounds.x0 - TS) / TS) - 1) : this.minTile;
    const c1 = bounds ? Math.min(this.maxCol, Math.floor((bounds.x1 + TS) / TS)) : this.maxCol;
    const r0 = bounds ? Math.max(this.minTile, Math.ceil((bounds.y0 - TS) / TS) - 1) : this.minTile;
    const r1 = bounds ? Math.min(this.maxRow, Math.floor((bounds.y1 + TS) / TS)) : this.maxRow;
    const gridKey = bounds ? `${c0},${r0},${c1},${r1}:${this.cullSuspended}:${this.tileStructureVersion}` : `all:${this.cullSuspended}:${this.tileStructureVersion}`;
    if (this.lastViewGridKey === gridKey) {
      if (!this.hydrateInFlight && !this.hydrateRaf && this.hydrateTimer === null) {
        const global = this.hasGlobalHydrateBudget();
        for (const item of this.layersMap.values()) {
          if (item.gpu && item.coldTiles.size && (item.shown || this.keepWarm(item)) &&
              (global || !this.coldTilesInView(item, TS).next().done)) {
            this.scheduleHydrate();
            break;
          }
        }
      }
      return;
    }
    this.lastViewGridKey = gridKey;
    let anyColdInView = false;
    for (const item of this.layersMap.values()) {
      if (item.gpu) {
        for (const t of item.gpu.values()) {
          const inView = this.cullSuspended > 0 || !bounds || (t.col >= c0 && t.col <= c1 && t.row >= r0 && t.row <= r1);
          if (t.sprite.visible !== inView) t.sprite.visible = inView;
          if (inView) t.lastSeenMs = now;
        }
      }
      if (item.coldTiles.size > 0 && (item.shown || this.keepWarm(item))) {
        anyColdInView = true;
      }
    }
    if (anyColdInView) this.scheduleHydrate();
  }

  public getCanvasDimensions(): { width: number; height: number } {
    return { width: this.canvasWidth, height: this.canvasHeight };
  }

  public isWrapAroundEnabled(): boolean {
    return this.wrapAroundEnabled;
  }

  public setWrapAround(enabled: boolean): void {
    if (enabled && this.infinite) return;
    if (this.isContextLost()) return;
    if (this.wrapAroundEnabled === enabled) return;
    this.deactivateStackCache();
    this.wrapAroundEnabled = enabled;
    if (!enabled) this.releaseWrapAroundView();
    this.lastViewGridKey = '';
    this.setViewportBounds(this.viewportBounds);
    this.onStageChange?.();
  }

  public getWrapAroundShapePreview(): Graphics | null {
    if (!this.wrapAroundEnabled) return null;
    if (!this.wrapShapeGraphic) {
      const overlay = new Container();
      const mask = new Graphics().rect(0, 0, this.canvasWidth, this.canvasHeight).fill(0xffffff);
      this.wrapShapeGraphic = overlay.addChild(new Graphics());
      overlay.addChild(mask);
      overlay.mask = mask;
      const index = this.wrapAroundContainer ? this.rootContainer.getChildIndex(this.wrapAroundContainer) : this.rootContainer.children.length;
      this.rootContainer.addChildAt(overlay, index);
      this.wrapShapeOverlay = overlay;
    }
    return this.wrapShapeGraphic;
  }

  public clearWrapAroundShapePreview(): void {
    this.wrapShapeGraphic?.clear();
  }

  public refreshWrapAroundView(): void {
    if (this.isContextLost()) return;
    if (!this.wrapAroundEnabled) return;
    this.deactivateStackCache();
    const width = this.canvasWidth;
    const height = this.canvasHeight;
    if (!this.wrapAroundContainer || !this.wrapRT) {
      const container = new Container();
      container.eventMode = 'none';
      const size = computeSafeTextureScale(width, height, this.maxTextureSize, this.maxScopePixels);
      const texture = RenderTexture.create({ width: size.width, height: size.height, resolution: 1 });
      applyMagFilter(texture, this.magFilter);
      for (let row = -1; row <= 1; row++) {
        for (let col = -1; col <= 1; col++) {
          if (row === 0 && col === 0) continue;
          const sprite = new Sprite(texture);
          sprite.position.set(col * width, row * height);
          sprite.width = width;
          sprite.height = height;
          container.addChild(sprite);
        }
      }

      const frame = new Graphics();
      const dash = Math.max(4, Math.max(width, height) / 600);
      for (let x = 0; x < width; x += dash * 2) {
        const end = Math.min(width, x + dash);
        frame.moveTo(x, 0).lineTo(end, 0).moveTo(x, height).lineTo(end, height);
      }
      for (let y = 0; y < height; y += dash * 2) {
        const end = Math.min(height, y + dash);
        frame.moveTo(0, y).lineTo(0, end).moveTo(width, y).lineTo(width, end);
      }
      frame.stroke({ color: 0x808080, alpha: 0.65, pixelLine: true });
      container.addChild(frame);
      this.wrapAroundContainer = this.rootContainer.addChild(container);
      this.wrapRT = texture;
    }

    // Exclude the repeats from the capture to avoid reading and writing the same texture.
    this.wrapAroundContainer.visible = false;
    try {
      this.renderer.render({ container: this.rootContainer, target: this.wrapRT, clear: true, clearColor: [0, 0, 0, 0],
        transform: new Matrix().scale(this.wrapRT.width / width, this.wrapRT.height / height) });
    } finally {
      this.wrapAroundContainer.visible = true;
    }
  }

  private releaseWrapAroundView(): void {
    this.wrapAroundContainer?.destroy({ children: true });
    this.wrapAroundContainer = null;
    this.wrapRT?.destroy(true);
    this.wrapRT = null;
    this.wrapShapeOverlay?.destroy({ children: true });
    this.wrapShapeOverlay = null;
    this.wrapShapeGraphic = null;
  }

  public setReplaying(replaying: boolean) {
    if (this.replaying === replaying) return;
    this.replaying = replaying;
    if (!replaying && !this.destroyed && !this.isContextLost()) {
      this.startProgressiveHydrate();
      this.onStageChange?.();
      this.onNavigatorChange?.();
    }
  }

  public isResident(layerId: string): boolean {
    return Boolean(this.layersMap.get(layerId)?.rt);
  }

  /** Its pixels are still compressed (or on disk): showing it now means decoding it on the spot */
  public isColdLayer(layerId: string): boolean {
    const item = this.layersMap.get(layerId);
    return Boolean(item && !item.rt && !item.gpu && item.cpu?.size);
  }

  public isBlankResident(layerId: string): boolean {
    const item = this.layersMap.get(layerId);
    return Boolean(item?.rt && item.rtBlank);
  }

  public startProgressiveHydrate() {
    if (this.destroyed || this.isContextLost() || this.replaying) return;
    for (const item of this.layersMap.values()) {
      if (!item.rt && !item.gpu && (item.shown || this.keepWarm(item))) this.stageColdLayer(item);
    }
    this.scheduleHydrate();
  }

  /** Returns the number of visible/mask in-viewport cold tiles not yet uploaded to the GPU. */
  public getVisibleColdTileCount(): number {
    let total = 0;
    for (const item of this.layersMap.values()) {
      if (item.rt || !item.coldTiles.size) continue;
      if (!item.shown && !(item.model.layerType === 'mask' && this.keepWarm(item))) continue;
      for (const _ of this.coldTilesInView(item, 0)) total++;
    }
    return total;
  }

  /**
   * Synchronously (awaitably) hydrates all visible in-viewport cold tiles before presenting the canvas,
   * using pipelined multi-worker decoding so the user never enters drawing with missing tile blocks.
   */
  public async hydrateViewportNow(onProgress?: (done: number, total: number) => void): Promise<void> {
    if (this.destroyed || this.isContextLost()) return;
    for (const item of this.layersMap.values()) {
      if (!item.rt && !item.gpu && (item.shown || this.keepWarm(item))) this.stageColdLayer(item);
    }

    const queue: HydrateTile[] = [];
    const items = [...this.layersMap.values()]
      .filter((item) => item.gpu && item.coldTiles.size && (item.shown || (item.model.layerType === 'mask' && this.keepWarm(item))))
      .sort((a, b) => b.display.zIndex - a.display.zIndex);
    for (const item of items) {
      for (const tile of this.coldTilesInView(item, 0)) {
        queue.push(tile);
      }
    }
    if (queue.length === 0) {
      this.scheduleHydrate();
      return;
    }

    this.clearHydrateSchedule();
    const epoch = ++this.hydrateEpoch;
    this.hydrateInFlight = true;
    this.hydrateUpload = null;
    this.hydrateProgressAt = performance.now();
    const current = () => !this.destroyed && !this.isContextLost() && epoch === this.hydrateEpoch;
    const BATCH = this.deviceProfile.isConstrained ? 64 : 192;
    let done = 0;
    let maskUpdated = false;

    const decodeSlice = async (slice: HydrateTile[]) => {
      if (slice.some(({ cpu }) => isSwappedColdTile(cpu))) {
        await this.sandwichCache.getColdTileSwap().restoreTiles(slice.map(({ cpu }) => cpu));
      }
      if (!current()) return null;
      if (this.hasWideTiles) return slice.map(({ cpu }) => decodeTile(cpu));
      return decodeSnapshotTiles(slice.map(({ cpu }) => cpu));
    };

    const solidPixels = createSolidTileFill();

    try {
      const slices: HydrateTile[][] = [];
      for (let i = 0; i < queue.length; i += BATCH) {
        slices.push(queue.slice(i, i + BATCH));
      }
      // A few batches are being decoded while one uploads, or the page would sit waiting for the workers
      const AHEAD = this.deviceProfile.isConstrained ? 1 : 4;
      const decoding: Array<ReturnType<typeof decodeSlice>> = [];
      for (let s = 0; s < slices.length; s++) {
        while (decoding.length <= Math.min(s + AHEAD, slices.length - 1)) {
          const job = decodeSlice(slices[decoding.length]);
          job.catch(() => {}); // the loop may stop before it gets there
          decoding.push(job);
        }
        const decoded = await decoding[s];
        decoding[s] = Promise.resolve(null);
        if (!current() || !decoded) return;
        const slice = slices[s];
        this.hydrateProgressAt = performance.now();
        let budgetExhausted = false;
        for (let i = 0; i < slice.length; i++) {
          const { item, key, cpu, col, row } = slice[i];
          const entry = decoded[i];
          if (item.destroyed || this.layersMap.get(item.model.id) !== item || !item.gpu || item.coldTiles.get(key) !== cpu) {
            continue;
          }
          if (isSwappedColdTile(cpu) || item.diskEdits?.has(key)) continue;
          if (entry !== null && entry !== undefined) {
            if (!this.hasHydrateBudget()) {
              budgetExhausted = true;
              break;
            }
            const raw = typeof entry === 'number' ? solidPixels(cpu.w * cpu.h * 4, entry) : entry;
            if (!this.uploadColdTile(item, key, col, row, cpu, raw)) continue;
            if (item.model.layerType === 'mask') {
              item.version++;
              maskUpdated = true;
            }
          }
          this.removeColdTile(item, key, col, row, cpu);
        }
        done += slice.length;
        onProgress?.(done, queue.length);
        if (budgetExhausted) break;
      }
      if (maskUpdated && !this.allowFullCanvasTextures) this.refreshSparseMaskSamples();
      this.onStageChange?.();
    } finally {
      if (epoch === this.hydrateEpoch) {
        this.hydrateInFlight = false;
        this.hydrateUpload = null;
        this.scheduleHydrate();
      }
    }
  }

  public resumeViewHydration() {
    if (this.destroyed || this.isContextLost()) return;
    this.clearHydrateSchedule();
    if (this.hydrateInFlight && performance.now() - this.hydrateProgressAt >= HYDRATE_STALL_MS) {
      this.hydrateEpoch++;
      this.hydrateInFlight = false;
      this.hydrateUpload = null;
    }
    if (this.hydrateUpload) this.hydrateRaf = requestAnimationFrame(this.hydrateUpload);
    this.lastViewGridKey = '';
    this.setViewportBounds(this.viewportBounds);
    this.startProgressiveHydrate();
    this.onStageChange?.();
  }

  private clearHydrateSchedule() {
    if (this.hydrateRaf) cancelAnimationFrame(this.hydrateRaf);
    if (this.hydrateTimer !== null) clearTimeout(this.hydrateTimer);
    this.hydrateRaf = 0;
    this.hydrateTimer = null;
  }

  private stageColdLayer(item: LayerItem) {
    // Transfer ownership of the compressed map without walking its entries.
    item.coldTiles = item.cpu ?? new Map();
    item.cpu = null;
    item.gpu = new Map();
    item.cleanCache.clear();
    this.rebuildDisplay(item);
  }

  private scheduleHydrate() {
    if (
      this.destroyed || this.isContextLost() || this.hydrateInFlight || this.hydrateRaf || this.hydrateTimer !== null ||
      typeof requestAnimationFrame !== 'function'
    ) return;
    if (!this.deferHydrateWhileDrawing(this.pumpHydrate)) {
      this.hydrateRaf = requestAnimationFrame(this.pumpHydrate);
    }
  }

  private deferHydrateWhileDrawing(resume: FrameRequestCallback): boolean {
    if (!this.isActivelyDrawing(HYDRATE_DRAW_DELAY_MS) && !this.isNavigationDraftActive()) return false;
    this.hydrateTimer = setTimeout(() => {
      this.hydrateTimer = null;
      this.hydrateRaf = requestAnimationFrame(resume);
    }, HYDRATE_DRAW_DELAY_MS);
    return true;
  }

  private *coldTilesInView(item: LayerItem, margin: number, prioritize = false): Generator<HydrateTile> {
    if (!item.coldTiles.size) return;
    const bounds = this.viewBounds;
    const c0 = bounds ? Math.max(this.minTile, Math.ceil((bounds.x0 - margin) / TS) - 1) : this.minTile;
    const c1 = bounds ? Math.min(this.maxCol, Math.floor((bounds.x1 + margin) / TS)) : this.maxCol;
    const r0 = bounds ? Math.max(this.minTile, Math.ceil((bounds.y0 - margin) / TS) - 1) : this.minTile;
    const r1 = bounds ? Math.min(this.maxRow, Math.floor((bounds.y1 + margin) / TS)) : this.maxRow;
    if (c0 > c1 || r0 > r1) return;
    const area = (c1 - c0 + 1) * (r1 - r0 + 1);
    if (prioritize && (margin === 0 || margin === TS)) {
      const focus = this.hydrateFocus;
      const near = focus && focus.col >= c0 - 0.5 && focus.col <= c1 + 0.5 &&
        focus.row >= r0 - 0.5 && focus.row <= r1 + 0.5;
      const x = near ? focus.col : (c0 + c1) / 2;
      const y = near ? focus.row : (r0 + r1) / 2;
      const ordered = (tiles: HydrateTile[]) =>
        sortHydrateTilesByPriority(tiles, x, y, near ? focus.dx : 0, near ? focus.dy : 0);
      // A dense viewport can fill the batch locally without scanning the whole layer.
      const radius = area > 256 && item.coldTiles.size > HYDRATE_BATCH_SIZE ? 6 : 0;
      const close: HydrateTile[] = [];
      if (radius) {
        for (let row = Math.max(r0, Math.ceil(y - radius)); row <= Math.min(r1, y + radius); row++) {
          for (let col = Math.max(c0, Math.ceil(x - radius)); col <= Math.min(c1, x + radius); col++) {
            if ((col - x) ** 2 + (row - y) ** 2 > radius ** 2) continue;
            const key = keyOf(col, row);
            const cpu = item.coldTiles.get(key);
            if (cpu) close.push({ item, key, cpu, col, row });
          }
        }
        yield* ordered(close);
      }
      const rest: HydrateTile[] = [];
      for (const tile of this.coldTilesInView(item, margin)) {
        if (!radius || (tile.col - x) ** 2 + (tile.row - y) ** 2 > radius ** 2) rest.push(tile);
      }
      yield* ordered(rest);
      return;
    }
    if (item.coldTiles.size <= area) {
      for (const [key, cpu] of item.coldTiles) {
        const [col, row] = key.split('_').map(Number);
        if (col >= c0 && col <= c1 && row >= r0 && row <= r1) yield { item, key, cpu, col, row };
      }
    } else {
      for (let row = r0; row <= r1; row++) {
        for (let col = c0; col <= c1; col++) {
          const key = keyOf(col, row);
          const cpu = item.coldTiles.get(key);
          if (cpu) yield { item, key, cpu, col, row };
        }
      }
    }
  }

  private *globalColdTiles(item: LayerItem): Generator<HydrateTile> {
    for (const [key, cpu] of item.coldTiles) {
      const [col, row] = key.split('_').map(Number);
      if (!this.isValidTile(col, row)) continue;
      yield { item, key, cpu, col, row };
    }
  }

  private collectHydrateBatch(): { tiles: HydrateTile[]; isGlobal: boolean } {
    const batch: HydrateTile[] = [];
    const now = performance.now();
    this.sandwichCache.pruneExpiredRemoteLayers(now);
    const items = [...this.layersMap.values()].filter((item) => item.gpu && item.coldTiles.size);
    const visible = items.filter((item) => item.shown).sort((a, b) => {
      if (this.sandwichCache.getRenderPipelineMode() === 'multiplayer') {
        const aPrio = (a.model.id === this.activeId ? 2 : 0) + (this.sandwichCache.isLayerRemoteActive(a.model.id) ? 1 : 0);
        const bPrio = (b.model.id === this.activeId ? 2 : 0) + (this.sandwichCache.isLayerRemoteActive(b.model.id) ? 1 : 0);
        if (aPrio !== bPrio) return bPrio - aPrio;
      }
      return b.display.zIndex - a.display.zIndex;
    });
    const hidden = items.filter((item) => !item.shown && this.keepWarm(item));
    for (const margin of [0, TS, null]) {
      if (margin === TS && !this.viewBounds) continue;
      const isGlobal = margin === null;
      if (isGlobal && !this.hasGlobalHydrateBudget()) break;
      for (const layers of isGlobal ? [[...visible, ...hidden]] : [visible, hidden]) {
        if (!layers.length) continue;
        const start = this.hydrateLayerOffset % layers.length;
        const order = [...layers.slice(start), ...layers.slice(0, start)];
        let pending = order.map((item, index) => ({
          index, tiles: isGlobal ? this.globalColdTiles(item) : this.coldTilesInView(item, margin, true),
        }));
        while (pending.length) {
          const nextRound: typeof pending = [];
          for (const entry of pending) {
            const tile = entry.tiles.next();
            if (tile.done) continue;
            const { item, key, cpu } = tile.value;
            if (item.diskEdits?.has(key) || (isSwappedColdTile(cpu) &&
              this.sandwichCache.getColdTileSwap().getTileSwapState(cpu) === 'failed')) {
              nextRound.push(entry);
              continue;
            }
            batch.push(tile.value);
            if (batch.length === HYDRATE_BATCH_SIZE) {
              this.hydrateLayerOffset = (start + entry.index + 1) % layers.length;
              return { tiles: batch, isGlobal };
            }
            nextRound.push(entry);
          }
          pending = nextRound;
        }
        if (batch.length) return { tiles: batch, isGlobal };
      }
    }
    return { tiles: batch, isGlobal: false };
  }

  private hasHydrateBudget() {
    return this.hasTileBudget(this.deviceProfile.isConstrained ? 0.8 : 1);
  }

  private hasGlobalHydrateBudget(): boolean {
    return !this.deviceProfile.isConstrained && performance.now() >= this.loadAheadPausedUntil && this.hasTileBudget(0.82);
  }

  private pumpHydrate = (now: number) => {
    this.hydrateRaf = 0;
    if (this.destroyed || this.isContextLost() || this.deferHydrateWhileDrawing(this.pumpHydrate)) return;
    const interval = this.hydrateFrames.record(now);
    const { tiles: batch, isGlobal } = this.collectHydrateBatch();
    if (!batch.length) return;
    if (!isGlobal && !this.hasHydrateBudget()) {
      if (!this.evictingOffscreen) this.evictOffscreenGpuTiles(16);
      if (!this.hasHydrateBudget()) return;
    }
    const epoch = ++this.hydrateEpoch;
    const viewGridAtDecode = this.lastViewGridKey;
    const current = () => !this.destroyed && !this.isContextLost() && epoch === this.hydrateEpoch;
    this.hydrateInFlight = true;
    this.hydrateProgressAt = performance.now();
    const finishBatch = () => {
      this.hydrateInFlight = false;
      this.hydrateUpload = null;
    };
    const restoreSwapped = batch.some(({ cpu }) => isSwappedColdTile(cpu))
      ? this.sandwichCache.getColdTileSwap().restoreTiles(batch.map(({ cpu }) => cpu),
        computeDiskRestoreConcurrency(this.deviceProfile.isConstrained, interval))
      : Promise.resolve(0);
    void restoreSwapped
      .then(() => {
        if (!current()) return null;
        if (this.hasWideTiles) return batch.map(({ cpu }) => decodeTile(cpu));
        return decodeTiles(batch.map(({ cpu }) => cpu));
      })
      .then((raws) => {
      if (!current() || !raws) return;
      this.hydrateProgressAt = performance.now();
      let index = 0;
      const upload = (frameTime: number) => {
        if (!current()) return;
        this.hydrateRaf = 0;
        if (this.deferHydrateWhileDrawing(upload)) return;
        this.hydrateProgressAt = performance.now();
        const atlas = this.atlas.stats();
        const deadline = this.hydrateProgressAt + computeAdaptiveHydrateBudgetMs({
          frameIntervalMs: this.hydrateFrames.record(frameTime),
          isConstrained: this.deviceProfile.isConstrained,
          isActivelyDrawing: this.isActivelyDrawing(),
          gpuPressureRatio: Math.max(atlas.slots / this.softGpuTileLimit, atlas.activeBytes / this.softGpuByteLimit),
        });
        let changed = false;
        let maskUpdated = false;
        do {
          const { item, key, cpu, col, row } = batch[index];
          const raw = raws[index++];
          if (
            item.destroyed || this.layersMap.get(item.model.id) !== item || !item.gpu ||
            (!item.shown && !this.keepWarm(item)) ||
            item.coldTiles.get(key) !== cpu || isSwappedColdTile(cpu) || item.diskEdits?.has(key)
          ) continue;
          const inView = this.isTileInView(col, row);
          if (raw && !(inView ? this.hasHydrateBudget() : this.hasGlobalHydrateBudget())) {
            finishBatch();
            // Recheck local priorities on the next frame, including after a move during decode.
            if (!isGlobal || inView || viewGridAtDecode !== this.lastViewGridKey) this.scheduleHydrate();
            if (changed) this.onStageChange?.();
            return;
          }
          const hadPreview = this.sparsePreviews.has(item);
          if (raw) {
            if (!this.uploadColdTile(item, key, col, row, cpu, raw)) continue;
            if (item.model.layerType === 'mask') {
              item.version++;
              maskUpdated = true;
            }
          }
          this.removeColdTile(item, key, col, row, cpu);
          changed ||= inView && (item.shown || item.model.layerType === 'mask') && (raw !== null || hadPreview);
        } while (index < batch.length && performance.now() < deadline);
        if (maskUpdated && !this.allowFullCanvasTextures) this.refreshSparseMaskSamples();
        if (index < batch.length) {
          this.hydrateRaf = requestAnimationFrame(upload);
        } else {
          finishBatch();
          this.scheduleHydrate();
        }
        if (changed) this.onStageChange?.();
      };
      this.hydrateUpload = upload;
      this.hydrateRaf = requestAnimationFrame(upload);
    }).catch((error) => {
      if (current()) {
        finishBatch();
        console.warn('[LayerManager] Cold tile decode failed:', error);
      }
    });
  };

  private readonly diskPatches = new PendingDiskPatchQueue<DiskPatch>();

  public prefetchColdTilesNear(layerId: string, worldX: number, worldY: number, radiusPx = 512): void {
    const item = this.layersMap.get(layerId);
    if (!item || item.rt || this.destroyed || item.destroyed) return;
    const col = worldX / TS - 0.5, row = worldY / TS - 0.5;
    const prev = this.hydrateFocus;
    if (!prev || col !== prev.col || row !== prev.row) {
      this.hydrateFocus = { col, row, dx: prev ? col - prev.col : 0, dy: prev ? row - prev.row : 0 };
    }
    const cold = item.gpu ? item.coldTiles : item.cpu;
    if (!cold?.size) return;
    const coords = collectPrefetchTileCoords(Math.floor(worldX / TS), Math.floor(worldY / TS),
      Math.min(2, Math.max(1, Math.ceil(radiusPx / TS))), (c, r) => this.isValidTile(c, r),
      (c, r) => isSwappedColdTile(cold.get(keyOf(c, r))));
    const swap = this.sandwichCache.getColdTileSwap();
    for (const { col, row } of coords) void swap.restoreTile(cold.get(keyOf(col, row)));
  }

  private reheatTile(item: LayerItem, col: number, row: number): GpuTile | undefined {
    return this.reheatTileStatus(item, col, row).tile;
  }

  private reheatTileStatus(item: LayerItem, col: number, row: number): { status: ReheatTileStatus; tile?: GpuTile } {
    if (!this.isValidTile(col, row) || this.isContextLost()) return { status: 'failed' };
    const key = keyOf(col, row);
    const existing = item.gpu?.get(key);
    if (existing) {
      existing.lastSeenMs = performance.now();
      return { status: 'hit', tile: existing };
    }
    const cpu = item.coldTiles.get(key);
    const pending = item.diskEdits?.get(key);
    if (pending && pending.cpu === cpu) return { status: 'pending_disk' };
    if (pending) this.clearDiskEdits(item, key);
    if (!cpu) return { status: 'empty' };
    if (isSwappedColdTile(cpu)) {
      const swap = this.sandwichCache.getColdTileSwap();
      const status = classifyColdTileAccess(false, cpu, swap.getTileSwapState(cpu));
      if (status !== 'pending_disk') return { status: 'failed' };
      const edit: DiskEdit = { cpu };
      (item.diskEdits ??= new Map()).set(key, edit);
      void swap.restoreTile(cpu).then((ok) => {
        if (item.diskEdits?.get(key) !== edit) return;
        const live = !this.destroyed && !item.destroyed && this.layersMap.get(item.model.id) === item;
        const replay = live && ok && item.coldTiles.get(key) === cpu && !isSwappedColdTile(cpu) && !this.isContextLost();
        this.finishDiskEdit(item, key, edit, replay ? { col, row } : undefined);
        if (live && !this.isContextLost()) {
          if (ok) this.scheduleHydrate();
          this.onStageChange?.();
        }
      });
      return { status };
    }
    cpu.lastAccessMs = performance.now();
    const raw = decodeTile(cpu, SCRATCH);
    if (!raw) return { status: 'failed' };
    const tile = this.uploadColdTile(item, key, col, row, cpu, raw);
    if (!tile || this.isContextLost()) return { status: 'failed' };
    this.removeColdTile(item, key, col, row, cpu);
    return { status: 'hit', tile };
  }

  private previewDiskDraw(item: LayerItem, key: string, container: Container, col: number, row: number, ink?: StrokeInk) {
    const edit = item.diskEdits!.get(key)!;
    let draw = edit.lastDraw;
    // Erase and alpha-lock need coverage on transparent scratch, then their original blend on the base.
    const mode = container.children[0]?.blendMode;
    const coverage = mode !== undefined && (mode === 'erase' || String(mode) === 'source-atop') &&
      container.children.every(c => c.blendMode === mode);
    const blend = coverage ? mode : 'normal';
    const clear = !draw || draw.ink !== ink || draw.sprite.blendMode !== blend;
    if (!draw || clear) {
      const { w, h } = this.tileSize(col, row);
      const target = RenderTexture.create({ format: this.layerFormat, width: w, height: h, resolution: 1 });
      const sprite = new Sprite(target);
      sprite.position.set(col * TS, row * TS);
      sprite.blendMode = blend;
      item.pixels.addChild(sprite);
      draw = edit.lastDraw = { sprite, target, ink };
      this.diskPatches.enqueue(item.model.id, key, edit.cpu, draw);
    }
    if (coverage) for (const child of container.children) child.blendMode = 'normal';
    try {
      this.renderer.render({ container, target: draw.target, clear, clearColor: [0, 0, 0, 0],
        transform: new Matrix().translate(-col * TS, -row * TS) });
    } finally {
      if (coverage) for (const child of container.children) child.blendMode = mode;
    }
  }

  private finishDiskEdit(item: LayerItem, key: string, edit: DiskEdit, replay?: TileCoord) {
    item.diskEdits!.delete(key);
    const patches = this.diskPatches.takeIfMatching(item.model.id, key, edit.cpu);
    try {
      if (!replay || !patches.length) return;
      const { col, row } = replay;
      const tile = this.reheatTile(item, col, row);
      if (!tile) return;
      this.detachIfPendingAfter(item, tile);
      this.backup(item, key, tile);
      if (!item.bak?.has(key)) return;
      item.cleanCache.delete(key);
      for (const patch of patches) {
        if ('pixels' in patch) {
          this.writeTilePixels(tile, patch.pixels, patch.x, patch.y, patch.w, patch.h);
        } else {
          patch.sprite.removeFromParent();
          const holder = new Container();
          holder.addChild(patch.sprite);
          try {
            this.atlas.draw(tile.slot, holder, col * TS, row * TS);
            tile.mixedAlpha = true;
            if (patch.ink) this.drawStrokeInk(patch.ink, holder, col, row);
          } finally { holder.destroy(); }
        }
      }
      this.markGutterNeighbors(item, col, row, tile);
    } finally {
      for (const patch of patches) {
        if ('sprite' in patch) {
          patch.sprite.destroy();
          patch.target.destroy(true);
        }
      }
      if (!item.diskEdits?.size && item.diskCommit) {
        // Finish any synchronous remote replacement before reading stroke coordinates.
        const commit = item.diskCommit;
        queueMicrotask(() => {
          if (item.diskCommit === commit && !item.diskEdits?.size) {
            this.finishDiskCommit(item, this.destroyed || item.destroyed || this.layersMap.get(item.model.id) !== item);
          }
        });
      }
    }
  }

  private clearDiskEdits(item: LayerItem, key?: string) {
    if (key === undefined) this.finishDiskCommit(item, true);
    if (!item.diskEdits?.size) return;
    if (key !== undefined) {
      const edit = item.diskEdits.get(key);
      if (edit) this.finishDiskEdit(item, key, edit);
      return;
    }
    for (const [k, edit] of item.diskEdits) this.finishDiskEdit(item, k, edit);
    this.diskPatches.clearLayer(item.model.id);
  }

  // A commit reads its sparse coordinates and frees backups synchronously.
  public deferDiskCommit(layerId: string, finish: (cancelled: boolean) => void): boolean {
    const item = this.layersMap.get(layerId);
    if (!item?.diskEdits?.size || !this.diskPatches.hasPending(layerId)) return false;
    item.diskCommit = finish;
    return true;
  }

  private finishDiskCommit(item: LayerItem, cancelled: boolean) {
    const finish = item.diskCommit;
    item.diskCommit = undefined;
    finish?.(cancelled);
  }

  private uploadColdTile(item: LayerItem, key: string, col: number, row: number, cpu: CpuTile, raw: Uint8Array) {
    const { w, h } = this.tileSize(col, row);
    const tile = this.addTile(item, col, row, cpu.w < w || cpu.h < h);
    if (!tile) return undefined;
    this.writeTilePixels(tile, raw, 0, 0, cpu.w, cpu.h);
    if (cpu.w === w && cpu.h === h) item.cleanCache.set(key, cpu);
    item.stackRevision++;
    this.lruReheatHits++;
    return tile;
  }

  private removeColdTile(item: LayerItem, key: string, col: number, row: number, cpu: CpuTile) {
    item.coldTiles.delete(key);
    if (!item.gpu?.has(key)) {
      this.markGutterNeighbors(item, col, row);
      if (this.magFilter !== 'nearest' && this.dirtyGutters?.size) this.onStageChange?.();
    }
    if (!item.coldTiles.size) {
      this.dropSparsePreview(item);
      return;
    }
    const entry = this.sparsePreviews.get(item);
    if (!entry) return;
    this.clearTilePreview(entry, col, row, cpu.w, cpu.h);
    entry.tiles.delete(key);
    entry.dirty = true;
  }

  /**
   * Temporarily unhides all tile sprites (and optionally rehears visible layers' coldTiles within
   * safety limits) for full-canvas composites, flood-fills, or exports.
   */
  private withAllTilesVisible<T>(fn: () => T, includeColdTiles = false): T {
    this.deactivateStackCache();
    this.stackCacheSuspended++;
    try {
      return this.renderWithAllTilesVisible(fn, includeColdTiles);
    } finally {
      this.stackCacheSuspended--;
    }
  }

  private renderWithAllTilesVisible<T>(fn: () => T, includeColdTiles: boolean): T {
    this.cullSuspended++;
    const tempCold: Array<{ item: LayerItem; key: string; tile: GpuTile }> = [];
    const hiddenProxies: Sprite[] = [];
    for (const item of this.layersMap.values()) {
      if (item.gpu) {
        for (const t of item.gpu.values()) {
          if (!t.sprite.visible) t.sprite.visible = true;
        }
      }
    }
    const repeats = this.wrapAroundContainer;
    const shapeOverlay = this.wrapShapeOverlay;
    const checker = this.paperCheckerGraphic;
    const repeatsVisible = repeats?.visible ?? false;
    const shapeVisible = shapeOverlay?.visible ?? false;
    const checkerVisible = checker?.visible ?? false;
    if (repeats) repeats.visible = false;
    if (shapeOverlay) shapeOverlay.visible = false;
    if (checker) checker.visible = false;
    try {
      if (includeColdTiles) {
        let totalCold = 0;
        for (const item of this.layersMap.values()) {
          if (item.shown || item.model.layerType === 'mask') totalCold += item.coldTiles.size;
        }
        // Cap temporary atlas allocations for exact full-canvas composites.
        if (totalCold > 0 && totalCold <= FULL_COMPOSITE_COLD_LIMIT) {
          for (const item of this.layersMap.values()) {
            if ((!item.shown && item.model.layerType !== 'mask') || !item.gpu || !item.coldTiles.size) continue;
            const proxy = this.sparsePreviews.get(item)?.sprite;
            if (proxy?.visible) {
              proxy.visible = false;
              hiddenProxies.push(proxy);
            }
            for (const [key, cpu] of item.coldTiles) {
              if (item.gpu.has(key)) continue;
              const raw = decodeTile(cpu, SCRATCH);
              if (!raw || isEmpty(raw)) continue;
              const [col, row] = key.split('_').map(Number);
              const tile = this.uploadColdTile(item, key, col, row, cpu, raw);
              if (tile) tempCold.push({ item, key, tile });
            }
          }
        }
      }
      return fn();
    } finally {
      if (repeats) repeats.visible = repeatsVisible;
      if (shapeOverlay) shapeOverlay.visible = shapeVisible;
      if (checker) checker.visible = checkerVisible;
      for (const proxy of hiddenProxies) proxy.visible = true;
      for (let i = tempCold.length - 1; i >= 0; i--) {
        const { item, key, tile } = tempCold[i];
        if (item.gpu?.get(key) === tile) {
          item.cleanCache.delete(key);
          this.freeTile(tile);
          item.gpu.delete(key);
        }
      }
      this.cullSuspended = Math.max(0, this.cullSuspended - 1);
      if (this.cullSuspended === 0 && this.viewBounds) {
        for (const item of this.layersMap.values()) {
          if (!item.gpu) continue;
          for (const t of item.gpu.values()) {
            t.sprite.visible = this.isTileInView(t.col, t.row);
          }
        }
      }
    }
  }

  private makeTile(item: LayerItem, col: number, row: number, slot?: Slot): GpuTile | undefined {
    if (!this.isValidTile(col, row)) return undefined;
    this.tileStructureVersion++;
    const { w, h } = this.tileSize(col, row);
    const s = slot ?? this.atlas.alloc(item.lastPage >= 0 ? [item.lastPage] : undefined);
    if (!s) return undefined;
    item.lastPage = s.page;
    const sprite = new Sprite(this.atlas.view(s, w, h));
    sprite.renderable = item.model.layerType !== 'mask';
    sprite.position.set(col * TS, row * TS);
    sprite.label = TILE_LABEL;
    sprite.cullable = true;
    sprite.visible = this.cullSuspended > 0 || !this.viewBounds || this.isTileInView(col, row);
    return { item, col, row, slot: s, sprite, w, h, mixedAlpha: true, lastSeenMs: performance.now() };
  }

  private markGutterNeighbors(item: LayerItem, col: number, row: number, tile?: GpuTile) {
    if (!this.isValidTile(col, row)) return;
    if (item === this.preview || item.rt || item.destroyed) return;
    const gpu = item.gpu;
    if (!tile && !gpu?.size) return;
    const dirty = this.dirtyGutters ??= new Set<GpuTile>();
    // Thaw can write new tiles before publishing their GPU map.
    if (tile) dirty.add(tile);
    if (gpu) forEachGutterTile(col, row, this.cols, this.rows, (c, r) => {
      const neighbor = gpu.get(keyOf(c, r));
      if (neighbor) dirty.add(neighbor);
    }, this.infinite);
  }

  private writeTilePixels(tile: GpuTile, pixels: Uint8Array | null, x: number, y: number, w: number, h: number) {
    // Classify CPU uploads once. Treat GPU edits as unknown to avoid readbacks.
    if (this.deviceProfile?.isConstrained && this.effectiveColorDepth === 8) {
      if (!x && !y && w === tile.w && h === tile.h) tile.mixedAlpha = false;
      if (pixels && !tile.mixedAlpha) for (let i = 3; i < w * h * 4; i += 4) {
        if (pixels[i] !== 0 && pixels[i] !== 255) { tile.mixedAlpha = true; break; }
      }
    }
    this.atlas.writePixels(tile.slot, pixels, x, y, w, h, tile.w, tile.h);
    this.markGutterNeighbors(tile.item, tile.col, tile.row, tile);
  }

  private freeTile(t: GpuTile, refreshNeighbors = true) {
    this.tileStructureVersion++;
    this.flushPendingReads();
    t.sprite.texture.destroy(false);
    t.sprite.destroy();
    this.atlas.free(t.slot);
    if (refreshNeighbors) this.markGutterNeighbors(t.item, t.col, t.row);
    this.dirtyGutters?.delete(t);
  }

  /** A new, transparent tile in a warm layer, shown below any previews in its display */
  private addTile(item: LayerItem, col: number, row: number, clear = true): GpuTile | undefined {
    if (!this.isValidTile(col, row)) return undefined;
    const t = this.makeTile(item, col, row);
    if (!t) return undefined;
    if (clear) this.writeTilePixels(t, null, 0, 0, t.w, t.h);
    item.gpu!.set(keyOf(col, row), t);
    item.pixels.addChildAt(t.sprite, 0);
    return t;
  }

  private hasTileBudget(ratio = 1) {
    const atlas = this.atlas.stats();
    const byteBudget = this.softGpuByteLimit * ratio;
    return atlas.slots < this.softGpuTileLimit * ratio && atlas.activeBytes <= byteBudget &&
      (atlas.slots < atlas.capacitySlots ||
        atlas.bytes + (atlas.pooledPages > 0 ? 0 : atlas.pageBytes) <= byteBudget);
  }

  private spillDrawnTile(item: LayerItem, key: string, tile: GpuTile) {
    const raw = this.read(this.atlas.texture(tile.slot), tile.slot.x, tile.slot.y, tile.w, tile.h);
    if (!isEmpty(raw)) {
      item.coldTiles.set(key, packCpuTile(raw, tile.w, tile.h));
    }
    item.cleanCache.delete(key);
    this.freeTile(tile);
    item.gpu!.delete(key);
  }

  /** Something is about to change a warm layer's pixels */
  private touch(item: LayerItem) {
    item.version++;
    item.lastUsed = performance.now();
    item.cpu = null; // the compressed copy (if any) is no longer the layer
  }

  /** Copy-on-first-write: the tile's pixels before this edit, kept until the next sync */
  private backup(item: LayerItem, key: string, tile: GpuTile | undefined) {
    if (item === this.preview) return;
    const bak = item.bak ?? (item.bak = new Map());
    if (bak.has(key)) return;
    (this.backupLayers ??= new Set()).add(item);
    const bakClean = item.bakClean ?? (item.bakClean = new Map());
    if (!tile) {
      bak.set(key, null);
      bakClean.set(key, null);
      return;
    }
    const clean = item.cleanCache.get(key);
    if (!this.allowFullCanvasTextures && (clean || !this.hasTileBudget(0.9))) {
      const data = clean ?? packCpuTile(this.read(this.atlas.texture(tile.slot), tile.slot.x, tile.slot.y, tile.w, tile.h), tile.w, tile.h);
      bak.set(key, null);
      bakClean.set(key, data);
      return;
    }
    const s = this.atlas.alloc([tile.slot.page]);
    if (!s) return;
    this.atlas.copy(tile.slot, s);
    bak.set(key, s);
    if (clean) bakClean.set(key, clean);
  }

  private dropBackups(item: LayerItem) {
    this.backupLayers?.delete(item);
    this.clearDiskEdits(item);
    const bak = item.bak;
    item.bak = null;
    item.bakClean = null;
    if (!bak?.size) return;
    const id = item.model.id;
    const hold = !this.destroyed && (this.pendingBakReads.get(id) ?? 0) > 0;
    let held = hold ? this.heldBakSlots.get(id) : undefined;
    if (hold && !held) {
      held = new Set();
      this.heldBakSlots.set(id, held);
    }
    for (const s of bak.values()) {
      if (!s) continue;
      if (held) held.add(s);
      else this.atlas.free(s);
    }
  }

  /** Back to the before-state: the backed-up slots become the tiles again, tiles new since then go */
  private restoreBackups(item: LayerItem) {
    this.backupLayers?.delete(item);
    const bak = item.bak;
    const bakClean = item.bakClean;
    item.bak = null;
    item.bakClean = null;
    if (!bak?.size) return;
    this.flushPendingReads();
    item.version++;
    item.stackRevision++;
    const gpu = item.gpu ?? (item.gpu = new Map());
    let restoredCold = false;
    for (const [key, s] of bak) {
      item.cleanCache.delete(key);
      let t = gpu.get(key);
      if (!s) {
        const clean = bakClean?.get(key);
        if (clean) {
          // Rewrite an already-resident GPU tile in-place from its clean backup instead of demoting
          // it to coldTiles (which falls back to the low-res 384px sparse preview and turns existing
          // strokes blurry/jagged when QuickShape snaps, adjusts, or reverts on the same layer).
          if (!isSwappedColdTile(clean)) {
            const raw = decodeTile(clean, SCRATCH);
            if (raw) {
              if (isEmpty(raw)) {
                if (t) {
                  this.freeTile(t);
                  gpu.delete(key);
                }
                item.coldTiles.delete(key);
                continue;
              }
              const [col, row] = key.split('_').map(Number);
              const target = t ?? (this.hasTileBudget() ? this.addTile(item, col, row, false) : undefined);
              if (target) {
                item.coldTiles.delete(key);
                if (clean.w < target.w || clean.h < target.h) this.writeTilePixels(target, null, 0, 0, target.w, target.h);
                this.writeTilePixels(target, raw, 0, 0, clean.w, clean.h);
                if (clean.w === target.w && clean.h === target.h) item.cleanCache.set(key, clean);
                continue;
              }
            }
          }
          if (t) {
            this.freeTile(t);
            gpu.delete(key);
          }
          item.coldTiles.set(key, clean);
          restoredCold = true;
          continue;
        }
        if (t) {
          this.freeTile(t);
          gpu.delete(key);
        } else if (item.coldTiles.delete(key)) {
          const [col, row] = key.split('_').map(Number);
          this.markGutterNeighbors(item, col, row);
        }
        continue;
      }
      item.coldTiles.delete(key);
      if (t) {
        this.atlas.free(t.slot);
        t.slot = s;
        t.sprite.texture.destroy(false);
        t.sprite.texture = this.atlas.view(s, t.w, t.h);
      } else {
        const [col, row] = key.split('_').map(Number);
        t = this.makeTile(item, col, row, s);
        if (!t) return;
        gpu.set(key, t);
        item.pixels.addChildAt(t.sprite, 0);
      }
      this.markGutterNeighbors(item, t.col, t.row, t);
      const clean = bakClean?.get(key);
      if (clean) item.cleanCache.set(key, clean);
    }
    if (!item.coldTiles.size) {
      this.dropSparsePreview(item);
    } else if (restoredCold && (item.shown || this.keepWarm(item))) {
      this.scheduleHydrate();
    }
  }

  private acquireAfterSlots(layerId: string, slots: Iterable<Slot>) {
    let map = this.pendingAfterSlots.get(layerId);
    if (!map) {
      map = new Map();
      this.pendingAfterSlots.set(layerId, map);
    }
    for (const s of slots) map.set(s, (map.get(s) ?? 0) + 1);
  }

  private releaseAfterSlots(layerId: string, slots: Iterable<Slot>) {
    const map = this.pendingAfterSlots.get(layerId);
    const held = this.heldAfterSlots.get(layerId);
    for (const s of slots) {
      if (map) {
        const next = (map.get(s) ?? 1) - 1;
        if (next <= 0) {
          map.delete(s);
          if (held?.delete(s) && !this.destroyed) this.atlas.free(s);
        } else {
          map.set(s, next);
        }
      } else if (held?.delete(s) && !this.destroyed) {
        this.atlas.free(s);
      }
    }
    if (map && map.size === 0) this.pendingAfterSlots.delete(layerId);
    if (held && held.size === 0) this.heldAfterSlots.delete(layerId);
  }

  /** Detach a live tile slot before mutating it when a pending GPU read still references it */
  private detachIfPendingAfter(item: LayerItem, t: GpuTile) {
    const id = item.model.id;
    const pending = this.pendingAfterSlots.get(id);
    if (!pending?.has(t.slot)) return;
    const oldSlot = t.slot;
    const fresh = this.atlas.alloc([oldSlot.page]);
    if (!fresh) return;
    this.atlas.copy(oldSlot, fresh);
    let held = this.heldAfterSlots.get(id);
    if (!held) {
      held = new Set();
      this.heldAfterSlots.set(id, held);
    }
    held.add(oldSlot);
    t.slot = fresh;
    t.sprite.texture.destroy(false);
    t.sprite.texture = this.atlas.view(fresh, t.w, t.h);
  }

  /**
   * Draws `container` (canvas coordinates) onto a sparse layer: into every tile its box (x, y, w, h)
   * covers, making tiles where there were none. Each tile is backed up the first time.
   */
  private drawSparse(item: LayerItem, container: Container, x: number, y: number, w: number, h: number,
    ink?: StrokeInk, regions?: readonly Rect[],
  ) {
    if (this.isContextLost()) return;
    const x0 = Math.max(this.minPixel, Math.floor(x));
    const y0 = Math.max(this.minPixel, Math.floor(y));
    const x1 = Math.min(this.worldRight, Math.ceil(x + w));
    const y1 = Math.min(this.worldBottom, Math.ceil(y + h));
    if (x1 <= x0 || y1 <= y0) return;
    const gpu = item.gpu ?? (item.gpu = new Map());
    this.touch(item);
    // A gutter's width more on each side: a tile's gutter mirrors its neighbour's edge
    const c0 = Math.max(this.minTile, Math.floor((x0 - GUTTER) / TS));
    const c1 = Math.min(this.maxCol, Math.floor((x1 + GUTTER - 1) / TS));
    const r0 = Math.max(this.minTile, Math.floor((y0 - GUTTER) / TS));
    const r1 = Math.min(this.maxRow, Math.floor((y1 + GUTTER - 1) / TS));
    const covered = regions && new Map<string | number, boolean>();
    if (covered) {
      for (const rect of regions!) {
        const left = Math.max(this.minPixel, Math.floor(rect.x));
        const top = Math.max(this.minPixel, Math.floor(rect.y));
        const right = Math.min(this.worldRight, Math.ceil(rect.x + rect.w));
        const bottom = Math.min(this.worldBottom, Math.ceil(rect.y + rect.h));
        if (left >= right || top >= bottom) continue;
        for (let r = Math.max(r0, Math.floor((top - GUTTER) / TS)); r <= Math.min(r1, Math.floor((bottom + GUTTER - 1) / TS)); r++) {
          for (let c = Math.max(c0, Math.floor((left - GUTTER) / TS)); c <= Math.min(c1, Math.floor((right + GUTTER - 1) / TS)); c++) {
            const tile = this.infinite ? keyOf(c, r) : r * this.cols + c;
            const overlaps = left < (c + 1) * TS && right > c * TS && top < (r + 1) * TS && bottom > r * TS;
            covered.set(tile, covered.get(tile) || overlaps);
          }
        }
      }
    }
    for (let row = r0; row <= r1; row++) {
      for (let col = c0; col <= c1; col++) {
        const coveredTile = covered?.get(this.infinite ? keyOf(col, row) : row * this.cols + col);
        if (covered && coveredTile === undefined) continue;
        const tx = col * TS;
        const ty = row * TS;
        const overlaps = coveredTile ?? (x0 < tx + TS && x1 > tx && y0 < ty + TS && y1 > ty);
        const key = keyOf(col, row);
        let t = gpu.get(key);
        if (!t && item.coldTiles.has(key) && overlaps) {
          const access = this.reheatTileStatus(item, col, row);
          if (access.status === 'pending_disk') {
            this.previewDiskDraw(item, key, container, col, row, ink);
            continue;
          }
          if (access.status === 'failed') continue;
          t = access.tile;
        }
        if (!t) {
          if (!overlaps) continue; // only its gutter: no tile for that
          this.backup(item, key, undefined);
          t = this.addTile(item, col, row);
          if (!t) return;
        } else {
          if (item !== this.preview) this.detachIfPendingAfter(item, t);
          this.backup(item, key, t);
        }
        t.lastSeenMs = performance.now();
        item.cleanCache.delete(key);
        this.atlas.draw(t.slot, container, tx, ty);
        t.mixedAlpha = true;
        this.markGutterNeighbors(item, col, row, t);
        if (ink) this.drawStrokeInk(ink, container, col, row);
        if (!this.allowFullCanvasTextures && item !== this.preview && !this.hasTileBudget()) {
          if (!this.evictingOffscreen) this.evictOffscreenGpuTiles(16);
          if (!this.hasTileBudget() && !this.isTileInView(col, row)) {
            this.spillDrawnTile(item, key, t);
          }
        }
      }
    }
    if (item.shown || item === this.preview) this.onStageChange?.();
  }

  /**
   * Where a brush draws on this layer: its whole texture if it is resident (or `whole` is asked:
   * a mixer brush reading under the dabs, a selection mask), otherwise tile by tile.
   */
  public drawTarget(layerId: string, opts?: { whole?: boolean; ink?: StrokeInk }): BrushTarget | null {
    if (this.isContextLost()) return null;
    const item = this.layersMap.get(layerId);
    // Adjustment layers have no pixels to draw on (their mask layer does)
    if (!item || item.adjust) return null;
    this.lastLocalDrawAt = performance.now();
    const ink = opts?.ink;
    if (item.rt || (opts?.whole && this.allowFullCanvasTextures)) {
      const target = this.use(item);
      // The stroke pipeline supplies the ink option even when ink capture is off.
      if (opts && 'ink' in opts) this.navigatorResidentStrokeId = layerId;
      if (!ink) return target;
      return {
        draw: (container, x, y, w, h) => {
          this.renderer.render({ container, target, clear: false });
          for (let row = Math.max(this.minTile, Math.floor(y / TS)); row <= Math.min(this.maxRow, Math.ceil((y + h) / TS) - 1); row++) {
            for (let col = Math.max(this.minTile, Math.floor(x / TS)); col <= Math.min(this.maxCol, Math.ceil((x + w) / TS) - 1); col++) {
              this.drawStrokeInk(ink, container, col, row);
            }
          }
        },
      };
    }
    if (!item.gpu) this.stageColdLayer(item);
    return {
      draw: (c, x, y, w, h, regions) => {
        this.lastLocalDrawAt = performance.now();
        this.drawSparse(item, c, x, y, w, h, ink, regions);
      },
      copyTo: (dest, x, y, w, h) => this.copySparse(item, dest, x, y, w, h),
    };
  }

  /** DrawTarget.copyTo for a sparse layer: its tiles in the rect, drawn into `dest` (0, 0 = x, y). */
  private copySparse(item: LayerItem, dest: RenderTexture, x: number, y: number, w: number, h: number): boolean {
    if (this.isContextLost()) return false;
    const holder = new Container();
    const views: Texture[] = [];
    let complete = true;
    try {
      const c0 = Math.max(this.minTile, Math.floor(x / TS));
      const c1 = Math.min(this.maxCol, Math.floor((x + w - 1) / TS));
      const r0 = Math.max(this.minTile, Math.floor(y / TS));
      const r1 = Math.min(this.maxRow, Math.floor((y + h - 1) / TS));
      for (let row = r0; row <= r1 && complete; row++) {
        for (let col = c0; col <= c1; col++) {
          const key = keyOf(col, row);
          const t = item.gpu?.get(key) ?? (item.coldTiles.has(key) ? this.reheatTile(item, col, row) : undefined);
          if (!t) {
            // A cold tile still on its way back (swapped out) holds pixels we cannot see yet
            if (item.coldTiles.has(key)) { complete = false; break; }
            continue;
          }
          const { w: tw, h: th } = this.tileSize(col, row);
          const view = this.atlas.view(t.slot, tw, th);
          views.push(view);
          const sprite = new Sprite(view);
          sprite.position.set(col * TS - x, row * TS - y);
          sprite.blendMode = 'none';
          holder.addChild(sprite);
        }
      }
      if (complete) this.renderer.render({ container: holder, target: dest, clear: true, clearColor: [0, 0, 0, 0] });
      return complete;
    } finally {
      holder.destroy({ children: true });
      for (const view of views) view.destroy(false);
    }
  }

  /** Rasterize the same batch over transparency, including coverage that a tile diff cannot see. */
  private drawStrokeInk(ink: StrokeInk, container: Container, col: number, row: number) {
    const key = keyOf(col, row);
    const tile: { col: number; row: number; slot?: Slot; cpu?: CpuTile } = ink.get(key) ?? { col, row };
    const { w, h } = this.tileSize(col, row);
    if (!tile.slot) {
      const slot = this.atlas.alloc();
      if (!slot) return;
      tile.slot = slot;
      this.atlas.writePixels(tile.slot, tile.cpu ? decodeTile(tile.cpu, SCRATCH) : null, 0, 0, w, h);
      tile.cpu = undefined;
    }
    this.atlas.draw(tile.slot, container, col * TS, row * TS);
    if (!this.allowFullCanvasTextures && !this.hasTileBudget(0.9)) {
      tile.cpu = packCpuTile(this.read(this.atlas.texture(tile.slot), tile.slot.x, tile.slot.y, w, h), w, h);
      this.atlas.free(tile.slot);
      tile.slot = undefined;
    }
    ink.set(key, tile);
  }

  public releaseStrokeInk(ink: StrokeInk) {
    for (const { slot } of ink.values()) if (slot) this.atlas.free(slot);
    ink.clear();
  }

  public async readStrokeInk(ink: StrokeInk): Promise<TileData[]> {
    if (this.isContextLost()) return [];
    const reader = this.reader;
    try {
      if (!reader) return [];
      const pages = new Map<RenderTexture, Array<{ col: number; row: number; rect: Rect }>>();
      const cold: TileData[] = [];
      for (const { col, row, slot, cpu } of ink.values()) {
        if (!slot) {
          if (cpu) cold.push({ ...depthTag(cpu.bitDepth), col, row, width: cpu.w, height: cpu.h, data: cpu.data, compression: cpu.compression, byteLength: cpu.data.byteLength });
          continue;
        }
        const rt = this.atlas.texture(slot);
        const { w, h } = this.tileSize(col, row);
        const group = pages.get(rt) ?? [];
        group.push({ col, row, rect: { x: slot.x, y: slot.y, w, h } });
        pages.set(rt, group);
      }
      const tiles = await Promise.all([...pages].map(async ([rt, group]) => {
        const pixels = await reader(rt, group.map(tile => tile.rect));
        return group.flatMap(({ col, row, rect }, index): TileData[] => {
          const data = pixels[index];
          return data.some(Boolean)
            ? [{ ...depthTag(this.effectiveColorDepth), col, row, width: rect.w, height: rect.h, data, compression: 'raw', byteLength: data.byteLength }]
            : [];
        });
      }));
      return cold.concat(...tiles);
    } finally {
      this.releaseStrokeInk(ink);
    }
  }

  /**
   * Reads rectangles of a layer without making it resident or stalling (the copies are queued
   * with the drawing: they hold the pixels as of this call). `before` reads the pre-edit state.
   */
  public readAsync(layerId: string, rects: Rect[], which: 'after' | 'before' = 'after'): Promise<Uint8Array[]> {
    // Legacy tools consume RGBA8. Tile persistence and GPU merges use native precision.
    const job = this.readNativeAsync(layerId, rects, which);
    if (this.effectiveColorDepth !== 16) return job;
    return job.then(rows => rows.map((raw, i) => previewPixels(raw, rects[i].w, rects[i].h)));
  }

  private readNativeAsync(layerId: string, rects: Rect[], which: 'after' | 'before' = 'after'): Promise<Uint8Array[]> {
    if (this.isContextLost()) return Promise.resolve(rects.map(() => new Uint8Array(0)));
    const item = this.layersMap.get(layerId);
    const bytes = rects.reduce((sum, r) => sum + Math.max(0, r.w * r.h * this.pixelBytes), 0);
    if (bytes > (this.deviceProfile.isConstrained ? 64 : 512) * 1048576) {
      return Promise.reject(new RangeError('圖層讀取範圍過大，請分區讀取。'));
    }
    const reader = this.reader;
    if (!item || !reader) return Promise.resolve(rects.map((r) => new Uint8Array(Math.max(0, r.w * r.h * this.pixelBytes))));
    if (item.rt) {
      const tex = which === 'before' ? item.pingPongTexture : item.rt;
      this.pendingReadCount++;
      return reader(tex, rects).finally(() => {
        this.pendingReadCount = Math.max(0, this.pendingReadCount - 1);
      });
    }
    return this.readTiles(item, rects, which, reader);
  }

  private readTiles(item: LayerItem, rects: Rect[], which: 'after' | 'before', reader: RegionReader): Promise<Uint8Array[]> {
    const out: Uint8Array[] = rects.map((r) => new Uint8Array(Math.max(0, r.w * r.h * this.pixelBytes)));
    const groups = new Map<RenderTexture, Array<{ ri: number; dx: number; dy: number; rect: Rect }>>();
    const liveSlots = new Set<Slot>();
    const diskReads: Promise<void>[] = [];
    let readsBackup = false;
    rects.forEach((r, ri) => {
      if (r.w <= 0 || r.h <= 0) return;
      for (let row = Math.max(this.minTile, Math.floor(r.y / TS)); row <= Math.min(this.maxRow, Math.floor((r.y + r.h - 1) / TS)); row++) {
        for (let col = Math.max(this.minTile, Math.floor(r.x / TS)); col <= Math.min(this.maxCol, Math.floor((r.x + r.w - 1) / TS)); col++) {
          const key = keyOf(col, row);
          const hasBak = which === 'before' && item.bak?.has(key);
           const clean = which === 'before' ? (hasBak ? item.bakClean?.get(key) : item.cleanCache.get(key)) : undefined;
           const slot = clean ? null : hasBak ? item.bak!.get(key) : item.gpu?.get(key)?.slot;
          const tx = col * TS;
          const ty = row * TS;
          const ix0 = Math.max(r.x, tx);
          const iy0 = Math.max(r.y, ty);
          const ix1 = Math.min(r.x + r.w, tx + TS);
          const iy1 = Math.min(r.y + r.h, ty + TS);
          if (!slot) {
            const cold = hasBak ? clean : clean ?? item.coldTiles.get(key) ?? (!item.gpu ? item.cpu?.get(key) : undefined);
            if (!cold) continue;
            const sw = Math.min(ix1, tx + cold.w) - ix0;
            const sh = Math.min(iy1, ty + cold.h) - iy0;
            if (sw <= 0 || sh <= 0) continue;
            const copy = (src: Uint8Array) => {
              src = this.nativePixels(src, cold.w, cold.h);
              const dst = out[ri];
              if (ix0 === tx && iy0 === ty && ix0 === r.x && iy0 === r.y &&
                  sw === r.w && sh === r.h && sw === cold.w && sh === cold.h) {
                dst.set(src.subarray(0, dst.length));
                return;
              }
              for (let y = 0; y < sh; y++) {
                const srcOff = ((iy0 - ty + y) * cold.w + (ix0 - tx)) * this.pixelBytes;
                dst.set(src.subarray(srcOff, srcOff + sw * this.pixelBytes), ((iy0 - r.y + y) * r.w + (ix0 - r.x)) * this.pixelBytes);
              }
            };
            if (isSwappedColdTile(cold)) {
              diskReads.push(this.sandwichCache.getColdTileSwap().restoreTile(cold).then(ok => {
                const src = ok && !isSwappedColdTile(cold) && decodeTile(cold);
                if (!src) throw new Error('Cold tile read failed: ' + key);
                copy(src);
              }));
            } else {
              const src = decodeTile(cold);
              if (src) copy(src);
              else diskReads.push(Promise.reject(new Error('Invalid cold tile: ' + key)));
            }
            continue;
          }
          if (hasBak) readsBackup = true;
          else liveSlots.add(slot);
          const tex = this.atlas.texture(slot);
          const list = groups.get(tex) ?? [];
          list.push({ ri, dx: ix0 - r.x, dy: iy0 - r.y, rect: { x: slot.x + ix0 - tx, y: slot.y + iy0 - ty, w: ix1 - ix0, h: iy1 - iy0 } });
          groups.set(tex, list);
        }
      }
    });
    if (groups.size === 0) return diskReads.length ? Promise.all(diskReads).then(() => out) : Promise.resolve(out);
    const id = item.model.id;
    this.pendingReadCount++;
    if (readsBackup) {
      this.pendingBakReads.set(id, (this.pendingBakReads.get(id) ?? 0) + 1);
    }
    if (liveSlots.size > 0) this.acquireAfterSlots(id, liveSlots);
    // Every read is queued now (before anything frees or reuses these slots), then awaited
    const reads = [...groups].map(([tex, parts]) => reader(tex, parts.map((p) => p.rect)).then((pxs) => ({ parts, pxs })));
    const gpuRead = Promise.all(reads).then((results) => {
      for (const { parts, pxs } of results) {
        parts.forEach((p, i) => {
          const rw = rects[p.ri].w;
          const src = pxs[i];
          // A whole tile read for a whole-tile rect (commits): the read buffer is the answer, no copy
          if (p.dx === 0 && p.dy === 0 && p.rect.w === rw && p.rect.h === rects[p.ri].h) {
            out[p.ri] = src;
            return;
          }
          const dst = out[p.ri];
          for (let y = 0; y < p.rect.h; y++) {
            dst.set(src.subarray(y * p.rect.w * this.pixelBytes, (y + 1) * p.rect.w * this.pixelBytes), ((p.dy + y) * rw + p.dx) * this.pixelBytes);
          }
        });
      }
      return out;
    }).finally(() => {
      this.pendingReadCount = Math.max(0, this.pendingReadCount - 1);
      if (readsBackup) {
        const left = (this.pendingBakReads.get(id) ?? 1) - 1;
        if (left <= 0) {
          this.pendingBakReads.delete(id);
          const held = this.heldBakSlots.get(id);
          if (held) {
            this.heldBakSlots.delete(id);
            if (!this.destroyed) {
              for (const s of held) this.atlas.free(s);
            }
          }
        } else {
          this.pendingBakReads.set(id, left);
        }
      }
      if (liveSlots.size > 0) this.releaseAfterSlots(id, liveSlots);
    });
    return diskReads.length ? Promise.all([gpuRead, ...diskReads]).then(() => out) : gpuRead;
  }

  /**
   * Actual writes since the last sync, including mirrored and expanded brush tips.
   * A resident layer requires the caller's geometric bounds.
   */
  public editedSparseTiles(layerId: string): TileCoord[] | null {
    const item = this.layersMap.get(layerId);
    if (!item || item.rt) return null;
    return Array.from(item.bak?.keys() ?? [], (key) => {
      const [col, row] = key.split('_').map(Number);
      return { col, row };
    });
  }

  /**
   * The tiles a layer may have pixels in: a sparse layer knows them (warm slots / cold tiles); a
   * resident one does not (null: use every tile). Whole-layer copies read only these.
   */
  public occupiedTiles(layerId: string): TileCoord[] | null {
    const item = this.layersMap.get(layerId);
    if (!item || item.rt) return null;
    const keySet = new Set<string>();
    if (item.gpu) {
      for (const k of item.gpu.keys()) keySet.add(k);
    } else if (item.cpu) {
      for (const k of item.cpu.keys()) keySet.add(k);
    }
    for (const k of item.coldTiles.keys()) keySet.add(k);
    return [...keySet].map((k) => {
      const [col, row] = k.split('_').map(Number);
      return { col, row };
    });
  }

  /** True only when an unchanged CPU snapshot proves the current tile still matches. */
  public matchesCachedTile(layerId: string, tile: TileData): boolean {
    const item = this.layersMap.get(layerId);
    if (!item || item.rt) return false;
    const key = keyOf(tile.col, tile.row);
    if (item.bak?.has(key)) return false;
    const cached = item.gpu
      ? item.cleanCache.get(key) ?? item.coldTiles.get(key)
      : item.cpu?.get(key);
    if (!cached || isSwappedColdTile(cached) || !cached.data.byteLength || cached.w !== tile.width || cached.h !== tile.height || cached.compression !== tile.compression) return false;
    const bytes = normalizeTileBytes(tile.data);
    return cached.data.length === bytes.length && cached.data.every((value, index) => value === bytes[index]);
  }

  public takeBackupCleanTiles(layerId: string, coords: TileCoord[]): { cached: Map<string, TileData>; missing: TileCoord[] } {
    const cached = new Map<string, TileData>();
    const item = this.layersMap.get(layerId);
    if (!item || item.rt) return { cached, missing: coords };
    const missing: TileCoord[] = [];
    for (const { col, row } of coords) {
      if (!this.isValidTile(col, row)) continue;
      const key = keyOf(col, row);
      let clean = item.bakClean?.get(key);
      if (clean === undefined && !item.bak?.has(key)) {
        clean = item.cleanCache.get(key) ?? item.coldTiles.get(key);
        if (clean === undefined && !item.gpu?.has(key) && !item.cpu?.has(key)) clean = null;
      }
      if (clean === undefined || isSwappedColdTile(clean) || (clean && !clean.data.byteLength)) {
        missing.push({ col, row });
      } else if (clean === null) {
        const { w, h } = this.tileSize(col, row);
        const { data, compression } = this.effectiveColorDepth === 16
          ? packCpuTile(new Uint8Array(w * h * 8), w, h, 16) : getEmptyLz4Tile(w, h);
        cached.set(key, { ...depthTag(this.effectiveColorDepth), col, row, width: w, height: h, data, compression, byteLength: data.byteLength });
      } else {
        const { data, compression, w, h } = clean;
        cached.set(key, { ...depthTag(clean.bitDepth), col, row, width: w, height: h, data, compression, byteLength: data.byteLength });
      }
    }
    return { cached, missing };
  }

  public getLayerVersion(layerId: string): number {
    return this.layersMap.get(layerId)?.version ?? 0;
  }

  public recordCleanTiles(layerId: string, tiles: TileData[], expectedVersion?: number): void {
    const item = this.layersMap.get(layerId);
    if (!item || item.destroyed || item.rt || !item.gpu) return;
    if (expectedVersion !== undefined && item.version !== expectedVersion) return;
    for (const t of tiles) {
      if ((t.compression !== 'lz4' && t.compression !== 'ltile') || t.width <= 0 || t.height <= 0) continue;
      const key = keyOf(t.col, t.row);
      const live = item.gpu.get(key);
      if (!live || live.w !== t.width || live.h !== t.height || item.bak?.has(key)) continue;
      item.cleanCache.set(key, { ...depthTag(t.bitDepth), data: normalizeTileBytes(t.data), compression: t.compression, w: t.width, h: t.height });
    }
  }

  /** Raw tiles (premultiplied) of a layer, read without stalling; `before` = as of the last sync */
  public readTilesAsync(layerId: string, coords: TileCoord[], which: 'after' | 'before' = 'after'): Promise<TileData[]> {
    if (this.isContextLost()) return Promise.resolve([]);
    const sizes = coords.map((c) => this.isValidTile(c.col, c.row) ? this.tileSize(c.col, c.row) : { w: 0, h: 0 });
    const rects = coords.map((c, i) => ({ x: c.col * TS, y: c.row * TS, w: sizes[i].w, h: sizes[i].h }));
    const item = this.layersMap.get(layerId);
    const version = item?.version;
    const writingBack = which === 'after' && this.reader && item?.gpu && item.bak?.size && coords.length <= HYDRATE_BATCH_SIZE;
    return this.readNativeAsync(layerId, rects, which).then((pxs) => {
      const tiles = coords.map((c, i) => ({
        col: c.col, row: c.row, width: sizes[i].w, height: sizes[i].h,
        ...depthTag(this.effectiveColorDepth), compression: 'raw' as const, data: pxs[i], byteLength: pxs[i].byteLength,
      }));
      if (this.isContextLost()) return [];
      if (!this.hasWideTiles && writingBack && !this.cleanWritebackInFlight && item.version === version && !item.bak && !item.destroyed) {
        // The caller owns the returned buffers and may transfer them to its commit worker.
        const copy = tiles.filter((t) => item.gpu?.has(keyOf(t.col, t.row)) && !item.cleanCache.has(keyOf(t.col, t.row)))
          .map((t) => ({ ...t, data: t.data.slice() }));
        if (copy.length) {
          this.cleanWritebackInFlight = true;
          void compressTiles(copy).then((compressed) => {
            if (this.layersMap.get(layerId) === item) this.recordCleanTiles(layerId, compressed, version);
          }).catch((error) => {
            console.warn('[LayerManager] Clean tile writeback failed:', error);
          }).finally(() => { this.cleanWritebackInFlight = false; });
        }
      }
      return tiles;
    });
  }

  /**
   * Synchronously reads a single untouched or live tile (used once per tile to cache clean
   * snapshots without making huge sparse layers resident). Returns null when tile is empty.
   */
  public readTileSync(layerId: string, col: number, row: number, which: 'after' | 'before' = 'before'): Uint8Array | null {
    if (this.isContextLost()) return null;
    if (!this.isValidTile(col, row)) return null;
    const item = this.layersMap.get(layerId);
    if (!item) return null;
    const { w, h } = this.tileSize(col, row);
    if (item.rt) {
      const tex = which === 'before' && item.pingPongTexture ? item.pingPongTexture : item.rt;
      return this.read(tex, col * TS, row * TS, w, h);
    }
    const key = keyOf(col, row);
    const hasBak = which === 'before' && item.bak?.has(key);
    const clean = which === 'before' ? (hasBak ? item.bakClean?.get(key) : item.cleanCache.get(key)) : undefined;
    if (clean) {
      const raw = decodeTile(clean);
      return raw ? this.nativePixels(raw, clean.w, clean.h).slice() : null;
    }
    const slot = hasBak ? item.bak!.get(key) : item.gpu?.get(key)?.slot;
    if (!slot) {
      if (hasBak) return null;
      const cold = item.coldTiles.get(key) ?? (!item.gpu ? item.cpu?.get(key) : undefined);
      if (!cold) return null;
      const decoded = decodeTile(cold);
      if (!decoded) return null;
      const raw = this.nativePixels(decoded, cold.w, cold.h);
      if (cold.w === w && cold.h === h) return raw.slice(0, w * h * this.pixelBytes);
      const out = new Uint8Array(w * h * this.pixelBytes);
      const copyBytes = Math.min(cold.w, w) * this.pixelBytes;
      for (let y = 0; y < Math.min(cold.h, h); y++) {
        const src = y * cold.w * this.pixelBytes;
        out.set(raw.subarray(src, src + copyBytes), y * w * this.pixelBytes);
      }
      return out;
    }
    return this.read(this.atlas.texture(slot), slot.x, slot.y, w, h);
  }

  /** Replaces a rectangle of a layer with premultiplied RGBA (no blending), whichever form it is in */
  public writeRegion(layerId: string, x: number, y: number, w: number, h: number, px: Uint8Array) {
    const item = this.layersMap.get(layerId);
    if (item && !item.adjust) this.writeInto(item, x, y, w, h, px);
  }

  /** Puts premultiplied pixels on a texture of the caller's own (a filter preview), with no blending */
  public paintTexture(target: RenderTexture, rect: Rect, px: Uint8Array) {
    this.upload(target, [{ ...rect, raw: px }]);
  }

  /** Replaces a layer with a canvas-sized texture on the GPU alone; false = not here (write the pixels instead) */
  public writeLayerFromTexture(layerId: string, source: RenderTexture): boolean {
    const item = this.layersMap.get(layerId);
    if (!item?.rt || item.adjust || item === this.preview || this.isContextLost() || source.destroyed ||
      source.width !== item.rt.width || source.height !== item.rt.height) return false;
    this.copyInto(source, this.use(item));
    if (item.shown) this.onStageChange?.();
    return true;
  }

  public clearLayerRegion(layerId: string, x: number, y: number, w: number, h: number): void {
    const item = this.layersMap.get(layerId);
    const rect = this.clipCompositeRect({ x, y, w, h });
    if (!item || item.adjust || !rect.w || !rect.h) return;
    for (const part of this.compositeChunks(rect, TS)) this.writeInto(item, part.x, part.y, part.w, part.h, null);
  }

  public stampCanvasOnLayer(layerId: string, source: HTMLCanvasElement, x: number, y: number): boolean {
    if (this.isContextLost()) return false;
    const item = this.layersMap.get(layerId);
    if (!item || item.adjust || this.destroyed) return false;
    this.stampCanvas(item, source, x, y);
    return true;
  }

  public async mergeSparseLayerTiles(
    sourceId: string, targetId: string, coords: TileCoord[],
    render: (source: RenderTexture, target: RenderTexture, mask?: RenderTexture, clip?: RenderTexture) => void,
    maskId?: string, clip = false,
  ): Promise<boolean> {
    const layers = [sourceId, targetId, ...(maskId ? [maskId] : [])].map((id) => ({ id, item: this.layersMap.get(id) }));
    if (layers.some(({ item }) => !item)) return false;
    const versions = layers.map(({ item }) => item!.version);
    const current = () => !this.destroyed && !this.isContextLost() && layers.every(({ id, item }, index) =>
      this.layersMap.get(id) === item && item!.version === versions[index]);
    const create = () => RenderTexture.create({ format: this.layerFormat, width: TS, height: TS, resolution: 1 });
    const source = create();
    const target = create();
    const mask = maskId ? create() : undefined;
    const clipTarget = clip ? create() : undefined;
    const surfaces = [source, target, mask, clipTarget].filter((texture): texture is RenderTexture => Boolean(texture));
    const tiles: TileData[] = [];
    let bytes = 0;
    try {
      for (let i = 0; i < coords.length; i += 8) {
        const batch = coords.slice(i, i + 8);
        const rects = batch.map(({ col, row }) => ({ x: col * TS, y: row * TS, ...this.tileSize(col, row) }));
        const pixels = await Promise.all(layers.map(({ id }) => this.readNativeAsync(id, rects)));
        if (!current()) return false;
        for (let j = 0; j < rects.length; j++) {
          const { w, h } = rects[j];
          for (const surface of surfaces) if (surface.width !== w || surface.height !== h) surface.resize(w, h);
          const write = (surface: RenderTexture, raw: Uint8Array) => this.upload(surface, [{ x: 0, y: 0, w, h, raw }], true);
          write(source, pixels[0][j]);
          write(target, pixels[1][j]);
          if (mask) write(mask, pixels[2][j]);
          if (clipTarget) write(clipTarget, pixels[1][j]);
          render(source, target, mask, clipTarget);
          const [raw] = this.reader ? await this.reader(target, [{ x: 0, y: 0, w, h }]) : [this.read(target, 0, 0, w, h)];
          if (!current()) return false;
          const data = compressTileBuffer(raw);
          bytes += data.data.byteLength;
          if (bytes > (this.deviceProfile.isConstrained ? 96 : 384) * 1048576) return false;
          tiles.push({ ...depthTag(this.effectiveColorDepth), ...batch[j], ...data, width: w, height: h, byteLength: data.data.byteLength });
        }
      }
      this.applyTiles(targetId, tiles);
      return true;
    } finally {
      surfaces.forEach((surface) => surface.destroy(true));
    }
  }

  private writeInto(item: LayerItem, x: number, y: number, w: number, h: number, px: Uint8Array | null) {
    if (this.isContextLost()) return;
    if (w <= 0 || h <= 0) return;
    if (item.rt && item !== this.preview) {
      this.upload(this.use(item), [{ x, y, w, h, raw: px ?? new Uint8Array(w * h * 4) }]);
      if (item.shown) this.onStageChange?.();
      return;
    }
    if (!item.gpu) this.stageColdLayer(item);
    this.touch(item);
    for (let row = Math.max(this.minTile, Math.floor(y / TS)); row <= Math.min(this.maxRow, Math.floor((y + h - 1) / TS)); row++) {
      for (let col = Math.max(this.minTile, Math.floor(x / TS)); col <= Math.min(this.maxCol, Math.floor((x + w - 1) / TS)); col++) {
        const tx = col * TS;
        const ty = row * TS;
        const ix0 = Math.max(x, tx);
        const iy0 = Math.max(y, ty);
        const sw = Math.min(x + w, tx + TS) - ix0;
        const sh = Math.min(y + h, ty + TS) - iy0;
        let sub: Uint8Array | null = null;
        if (px) {
          const stride = px.length === w * h * 8 ? 8 : 4;
          sub = new Uint8Array(sw * sh * stride);
          for (let r = 0; r < sh; r++) sub.set(px.subarray(((iy0 - y + r) * w + (ix0 - x)) * stride, ((iy0 - y + r) * w + (ix0 - x) + sw) * stride), r * sw * stride);
          if (isEmpty(sub)) sub = null;
        }
        const key = keyOf(col, row);
        const access = this.reheatTileStatus(item, col, row);
        if (access.status === 'pending_disk') {
          const edit = item.diskEdits!.get(key)!;
          edit.lastDraw = undefined;
          this.diskPatches.enqueue(item.model.id, key, edit.cpu,
            { x: ix0 - tx, y: iy0 - ty, w: sw, h: sh, pixels: sub?.slice() ?? null });
          continue;
        }
        if (access.status === 'failed') continue;
        let t = access.tile;
        if (!t) {
          if (!sub) continue; // transparent onto nothing
          this.backup(item, key, undefined);
          t = this.addTile(item, col, row);
          if (!t) return;
        } else {
          if (item !== this.preview) this.detachIfPendingAfter(item, t);
          this.backup(item, key, t);
        }
        item.cleanCache.delete(key);
        t.lastSeenMs = performance.now();
        this.writeTilePixels(t, sub, ix0 - tx, iy0 - ty, sw, sh);
        if (!this.allowFullCanvasTextures && item !== this.preview && !this.hasTileBudget()) {
          if (!this.evictingOffscreen) this.evictOffscreenGpuTiles(16);
          if (!this.hasTileBudget() && !this.isTileInView(col, row)) {
            this.spillDrawnTile(item, key, t);
          }
        }
      }
    }
    if (item.shown || item === this.preview) this.onStageChange?.();
  }

  /* ---------- Forms ---------- */

  /** Replaces rectangles of a texture with premultiplied RGBA (no blending) */
  private upload(
    target: RenderTexture,
    parts: Array<{ x: number; y: number; w: number; h: number; raw?: Uint8Array; solid?: number }>,
    clear = false,
  ) {
    if (this.isContextLost()) return;
    if (!parts.length && !clear) return;
    if (clear) this.clearTexture(target);
    if (!parts.length) return;
    const expandSolid = (w: number, h: number, color: number): Uint8Array => {
      const buf = new Uint8Array(w * h * 4);
      const r0 = color & 255;
      const g0 = (color >>> 8) & 255;
      const b0 = (color >>> 16) & 255;
      const a0 = (color >>> 24) & 255;
      for (let i = 0; i < buf.length; i += 4) {
        buf[i] = r0;
        buf[i + 1] = g0;
        buf[i + 2] = b0;
        buf[i + 3] = a0;
      }
      return buf;
    };
    const r = this.renderer as unknown as {
      gl?: WebGLRenderingContext;
      renderTarget?: { bind?: (surface: RenderTexture, clear?: boolean) => void };
      resetState?: () => void;
      texture?: {
        bindSource?: (s: TextureSource, loc?: number) => void;
        _activateLocation?: (loc: number) => void;
        _activeTextureLocation?: number;
        _premultiplyAlpha?: boolean;
      };
    };
    const texSys = r.texture;
    const bindSource = texSys?.bindSource;
    // Direct texSubImage2D keeps 1:1 uploads bit-exact (a linear-sampled quad drifts ±1 across >2048px canvases).
    if (r.gl && texSys && bindSource) {
      const gl = r.gl;
      const solidParts: Array<{ x: number; y: number; w: number; h: number; solid: number }> = [];
      const pixelParts: Array<{ x: number; y: number; w: number; h: number; raw: Uint8Array }> = [];
      for (const p of parts) {
        if (p.w <= 0 || p.h <= 0) continue;
        if (p.solid !== undefined) {
          if (r.renderTarget?.bind) solidParts.push({ x: p.x, y: p.y, w: p.w, h: p.h, solid: p.solid });
          else pixelParts.push({ x: p.x, y: p.y, w: p.w, h: p.h, raw: expandSolid(p.w, p.h, p.solid) });
        } else if (p.raw) {
          pixelParts.push({ x: p.x, y: p.y, w: p.w, h: p.h, raw: p.raw });
        }
      }
      if (solidParts.length > 0 && r.renderTarget?.bind) {
        r.renderTarget.bind(target, false);
        gl.enable(gl.SCISSOR_TEST);
        gl.colorMask(true, true, true, true);
        let lastColor = -1;
        for (const p of solidParts) {
          if (p.solid !== lastColor) {
            gl.clearColor(
              (p.solid & 255) / 255,
              ((p.solid >>> 8) & 255) / 255,
              ((p.solid >>> 16) & 255) / 255,
              ((p.solid >>> 24) & 255) / 255,
            );
            lastColor = p.solid;
          }
          gl.scissor(p.x, p.y, p.w, p.h);
          gl.clear(gl.COLOR_BUFFER_BIT);
        }
        gl.disable(gl.SCISSOR_TEST);
        gl.clearColor(0, 0, 0, 0);
        r.resetState?.();
      }
      if (pixelParts.length > 0) {
        bindSource.call(texSys, target.source, 0);
        if (texSys._activateLocation) texSys._activateLocation(0);
        else {
          gl.activeTexture(gl.TEXTURE0);
          if (texSys._activeTextureLocation !== undefined) texSys._activeTextureLocation = 0;
        }
        if (texSys._premultiplyAlpha) {
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
          texSys._premultiplyAlpha = false;
        }
        for (const p of pixelParts) {
          const expected = p.w * p.h * 4;
          if (p.raw.byteLength < expected) continue;
          if (isFloatRenderTexture(target)) {
            const words = p.raw.length === expected * 2 ? bytesLEToRgba16(p.raw) : rgba8ToRgba16(p.raw);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, p.x, p.y, p.w, p.h, gl.RGBA, (gl as WebGL2RenderingContext).HALF_FLOAT, rgba16ToHalfBuffer(words));
            continue;
          }
          if (p.raw.length === expected * 2) p.raw = previewPixels(p.raw, p.w, p.h);
          const bytes = p.raw.byteLength === expected ? p.raw : p.raw.subarray(0, expected);
          gl.texSubImage2D(gl.TEXTURE_2D, 0, p.x, p.y, p.w, p.h, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
        }
      }
      this.mips.markDirty(target.source);
      return;
    }
    const holder = new Container();
    const textures: Texture[] = [];
    for (const p of parts) {
      const raw = p.raw ?? (p.solid !== undefined ? expandSolid(p.w, p.h, p.solid) : null);
      if (!raw) continue;
      const high = isFloatRenderTexture(target) && raw.length === p.w * p.h * 8;
      const resource = high ? Float32Array.from(bytesLEToRgba16(raw), v => v / 65535) : previewPixels(raw, p.w, p.h);
      const tex = new Texture({
        source: new BufferImageSource({ resource, width: p.w, height: p.h, format: high ? 'rgba32float' : 'rgba8unorm', alphaMode: 'premultiplied-alpha', scaleMode: 'nearest' }),
      });
      textures.push(tex);
      const s = new Sprite(tex);
      s.position.set(p.x, p.y);
      s.blendMode = 'none'; // only honoured below a root container
      holder.addChild(s);
    }
    this.renderer.render({ container: holder, target, clear: false });
    textures.forEach((t) => t.destroy(true));
    holder.destroy({ children: true });
  }

  private read(texture: RenderTexture, x: number, y: number, w: number, h: number): Uint8Array {
    if (this.isContextLost()) return new Uint8Array(0);
    if (isFloatRenderTexture(texture)) return readFloatRegion16(this.renderer, texture, x, y, w, h);
    const view = new Texture({ source: texture.source, frame: new Rectangle(x, y, w, h) });
    const { pixels } = this.renderer.extract.pixels({ target: view });
    view.destroy(false);
    return new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  }

  private dropGpuTiles(item: LayerItem) {
    for (const t of item.gpu?.values() ?? []) this.freeTile(t, false);
    item.gpu = null;
    item.cleanCache.clear();
    this.dropBackups(item);
  }

  /** The display holds the full sprite (resident) or the tile sprites (warm); other children (previews) stay */
  private rebuildDisplay(item: LayerItem) {
    item.stackRevision++;
    const d = item.pixels;
    for (const c of [...d.children]) if (c === item.sprite || c.label === TILE_LABEL) d.removeChild(c);
    if (item.rt) d.addChildAt(item.sprite, 0);
    else if (item.gpu) {
      let i = 0;
      for (const t of item.gpu.values()) d.addChildAt(t.sprite, i++);
    }
    if (item.deformMesh) {
      item.sprite.visible = false;
      item.deformMesh.texture = item.picture?.sprite.texture ?? item.rt ?? Texture.EMPTY;
      const host = item.picture ? item.display : d;
      if (item.deformMesh.parent !== host) host.addChild(item.deformMesh);
    } else {
      item.sprite.visible = true;
    }
    if (item.shown || item === this.preview) this.onStageChange?.();
  }

  /** Sparse → one canvas-sized texture (GPU copy of the tiles, or decoded from the CPU) */
  private makeResident(item: LayerItem) {
    if (item.rt || item.destroyed || this.isContextLost()) return;
    if (!this.allowFullCanvasTextures) {
      if (!item.gpu) this.stageColdLayer(item);
      return;
    }
    this.flushPendingReads();
    const hadPixels = Boolean(item.gpu?.size || item.coldTiles.size || item.cpu?.size);
    const rt = RenderTexture.create({ format: this.layerFormat, width: this.canvasWidth, height: this.canvasHeight, resolution: 1 });
    if (item.gpu?.size || item.coldTiles.size) {
      const holder = new Container();
      for (const t of item.gpu?.values() ?? []) {
        const s = new Sprite(t.sprite.texture);
        s.position.copyFrom(t.sprite.position);
        s.blendMode = 'none';
        holder.addChild(s);
      }
      this.renderer.render({ container: holder, target: rt, clear: true, clearColor: [0, 0, 0, 0] });
      holder.destroy({ children: true });
      if (item.coldTiles.size > 0) {
        const parts: Array<{ x: number; y: number; w: number; h: number; raw: Uint8Array }> = [];
        for (const [key, t] of item.coldTiles) {
          const raw = decodeTile(t);
          if (!raw) continue;
          const [col, row] = key.split('_').map(Number);
          parts.push({ x: col * TS, y: row * TS, w: t.w, h: t.h, raw });
          if (parts.length >= 64) this.upload(rt, parts.splice(0));
        }
        this.upload(rt, parts);
      }
    } else {
      this.clearTexture(rt);
      const parts: Array<{ x: number; y: number; w: number; h: number; raw: Uint8Array }> = [];
      for (const [key, t] of item.cpu ?? []) {
        const raw = decodeTile(t);
        if (!raw) continue;
        const [col, row] = key.split('_').map(Number);
        parts.push({ x: col * TS, y: row * TS, w: t.w, h: t.h, raw });
        if (parts.length >= 64) this.upload(rt, parts.splice(0));
      }
      this.upload(rt, parts);
    }
    // An edit in progress on the tiles: its before-state becomes the ping-pong copy
    let pp: RenderTexture | null = null;
    if (item.bak?.size) {
      pp = this.copyTexture(rt);
      const holder = new Container();
      const zeros: Array<{ x: number; y: number; w: number; h: number; raw: Uint8Array }> = [];
      for (const [key, s] of item.bak) {
        const [col, row] = key.split('_').map(Number);
        const { w, h } = this.tileSize(col, row);
        if (!s) {
          zeros.push({ x: col * TS, y: row * TS, w, h, raw: new Uint8Array(w * h * 4) });
          continue;
        }
        const sp = new Sprite(this.atlas.view(s, w, h));
        sp.position.set(col * TS, row * TS);
        sp.blendMode = 'none';
        holder.addChild(sp);
      }
      this.renderer.render({ container: holder, target: pp, clear: false });
      holder.children.forEach((c) => (c as Sprite).texture.destroy(false));
      holder.destroy({ children: true });
      this.upload(pp, zeros);
    }
    const preservedMaskCpu = item.model.layerType === 'mask' && !item.gpu?.size && !item.coldTiles.size && !item.bak?.size
      ? (item.cpu ?? new Map<string, CpuTile>())
      : null;
    if (this.job?.item === item) this.abortJob();
    this.dropGpuTiles(item);
    this.dropSparsePreview(item);
    item.coldTiles.clear();
    item.cpu = null;
    if (preservedMaskCpu) {
      item.cleanCache.clear();
      for (const [k, v] of preservedMaskCpu) item.cleanCache.set(k, v);
    }
    if (this.magFilter !== 'linear') applyMagFilter(rt, this.magFilter);
    item.rt = rt;
    item.rtBlank = !hadPixels;
    item.pp = pp;
    item.ppClean = !pp;
    item.ppReleased = false;
    item.sprite.texture = rt;
    this.rebuildDisplay(item);
  }

  /** Puts decoded tiles of a cold layer on the GPU (warm); raws[i] belongs to entries[i], null = empty */
  private warmFrom(item: LayerItem, entries: Array<[string, CpuTile]>, raws: Array<Uint8Array | null>) {
    this.dropSparsePreview(item);
    item.coldTiles.clear();
    item.cleanCache.clear();
    const gpu = new Map<string, GpuTile>();
    const now = performance.now();
    const viewCullWarm = this.shouldThawByViewport(item, entries.length);
    entries.forEach(([key, t], i) => {
      const [col, row] = key.split('_').map(Number);
      if (!this.isValidTile(col, row)) return;
      if (isSwappedColdTile(t) || (!this.allowFullCanvasTextures && !this.hasTileBudget(0.8)) || (viewCullWarm && !this.isTileInView(col, row))) {
        item.coldTiles.set(key, t);
        return;
      }
      const raw = raws[i] ?? (viewCullWarm ? decodeTile(t, SCRATCH) : null);
      if (!raw || isEmpty(raw)) return;
      const tile = this.makeTile(item, col, row);
      if (!tile) return;
      tile.lastSeenMs = now;
      this.writeTilePixels(tile, raw, 0, 0, t.w, t.h);
      gpu.set(key, tile);
      item.cleanCache.set(key, t);
    });
    if (this.job?.item === item) this.abortJob();
    item.gpu = gpu;
    this.tileStructureVersion++;
    // item.cpu stays: an exact copy while the tiles are not edited, so going cold again costs nothing
    this.rebuildDisplay(item);
  }

  private shouldThawByViewport(item: LayerItem, tileCount: number) {
    const transform = (item.model as LayerModel & { renderTransform?: Affine2D }).renderTransform;
    return this.viewBounds !== null && tileCount > this.viewThawThreshold && (!transform || transform.isIdentity);
  }

  /** Cold → warm now (a layer that comes on screen; prefetch() does this ahead, off the main thread) */
  private thaw(item: LayerItem) {
    this.dropSparsePreview(item);
    item.coldTiles.clear();
    item.cleanCache.clear();
    const gpu = new Map<string, GpuTile>();
    const now = performance.now();
    const viewCullThaw = this.shouldThawByViewport(item, item.cpu?.size ?? 0);
    let hasSwappedTiles = false;
    for (const [key, t] of item.cpu ?? []) {
      const [col, row] = key.split('_').map(Number);
      if (!this.isValidTile(col, row)) continue;
      if (isSwappedColdTile(t) || (!this.allowFullCanvasTextures && !this.hasTileBudget(0.8)) || (viewCullThaw && !this.isTileInView(col, row))) {
        item.coldTiles.set(key, t);
        if (isSwappedColdTile(t)) hasSwappedTiles = true;
        continue;
      }
      t.lastAccessMs = now;
      const raw = decodeTile(t, SCRATCH); // uploaded right away (writePixels renders before the next decode)
      if (!raw || isEmpty(raw)) continue;
      const tile = this.makeTile(item, col, row);
      if (!tile) return;
      tile.lastSeenMs = now;
      this.writeTilePixels(tile, raw, 0, 0, t.w, t.h);
      gpu.set(key, tile);
      item.cleanCache.set(key, t);
    }
    if (this.job?.item === item) this.abortJob();
    item.gpu = gpu;
    this.tileStructureVersion++;
    this.rebuildDisplay(item);
    if (hasSwappedTiles) this.scheduleHydrate();
  }

  /**
   * Decodes cold layers in the worker pool and puts them on the GPU before they are needed (the
   * next animation frames). A layer shown before its decode lands is thawed on the spot instead.
   */
  public prefetch(layerIds: string[]) {
    if (this.isContextLost()) return;
    let available = this.prefetchLayers;
    for (const item of this.layersMap.values()) if (item.decoding) available--;
    for (const id of layerIds) {
      if (available <= 0) break;
      const item = this.layersMap.get(id);
      if (!item || item.rt || item.gpu || item.decoding || !item.cpu?.size) continue;
      available--;
      void this.warmInWorkers(item);
    }
  }

  /**
   * Decodes these layers off the main thread before they are shown; null when nothing has to be
   * waited for (all on the GPU already, or no workers: showing them decodes on the spot as before).
   */
  public prepareToShow(layerIds: Iterable<string>): Promise<void> | null {
    if (this.destroyed || this.isContextLost() || !hasCommitWorkers()) return null;
    const waits: Promise<void>[] = [];
    for (const id of layerIds) {
      const item = this.layersMap.get(id);
      if (!item || item.rt || item.gpu || !item.cpu?.size) continue;
      waits.push(item.decoding ?? this.warmInWorkers(item));
    }
    return waits.length ? Promise.all(waits).then(() => undefined) : null;
  }

  private warmInWorkers(item: LayerItem): Promise<void> {
    const version = item.version;
    const entries = [...item.cpu ?? []];
    const byViewport = this.shouldThawByViewport(item, entries.length);
    const selected = byViewport ? entries.filter(([key]) => {
      const [col, row] = key.split('_').map(Number);
      return this.isTileInView(col, row);
    }) : entries;
    const stale = () => item.destroyed || this.isContextLost() || item.rt || item.gpu || item.version !== version;
    const work = async () => {
      try {
        if (selected.some(([, t]) => isSwappedColdTile(t))) await this.sandwichCache.getColdTileSwap().restoreTiles(selected.map(([, t]) => t));
        if (stale()) return;
        const raws = this.hasWideTiles ? selected.map(([, t]) => decodeTile(t)) : await decodeTiles(selected.map(([, t]) => ({ data: t.data, compression: t.compression, w: t.w, h: t.h })));
        if (stale()) return;
        if (byViewport) {
          const decoded = new Map(selected.map(([key], index) => [key, raws[index]]));
          this.warmFrom(item, entries, entries.map(([key]) => decoded.get(key) ?? null));
        } else {
          this.warmFrom(item, entries, raws);
        }
        item.lastShown = performance.now(); // just fetched: not the first to go back to the CPU
      } catch {
        // Showing the layer decodes it on the spot instead
      } finally {
        item.decoding = null;
      }
    };
    // Set before the work starts: it may finish without waiting for anything
    let started!: () => void;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    item.decoding = ready.then(work);
    started();
    return item.decoding;
  }

  public ingestSnapshotTiles(
    layerId: string,
    tiles: TileData[],
    predecoded?: WeakMap<TileData, Uint8Array | number | null>,
    skipEmpty = false,
  ) {
    if (this.isContextLost()) return;
    const item = this.layersMap.get(layerId);
    if (!item || item.adjust || !tiles?.length) return;
    if (item.rt || item.gpu?.size || item.bak?.size) {
      this.applyTiles(layerId, tiles, undefined, predecoded, skipEmpty);
      // Keep clean compressed copies for unedited resident masks so animation cel switches hibernate with zero GPU readPixels
      if (item.model.layerType === 'mask' && item.rt && item.ppClean && !item.bak?.size) {
        const now = performance.now();
        for (const t of tiles) {
          if (!t || t.width <= 0 || t.height <= 0 || !this.isValidTile(t.col, t.row)) continue;
          const { w, h } = this.tileSize(t.col, t.row);
          if (!Number.isInteger(t.col) || !Number.isInteger(t.row) || t.width > w || t.height > h) continue;
          item.cleanCache.set(keyOf(t.col, t.row), snapshotCpu(t, now));
        }
      }
      return;
    }
    item.version++;
    const now = performance.now();
    const cold = item.gpu ? item.coldTiles : (item.cpu ??= new Map());
    if (item.gpu) item.cpu = null;
    for (const t of tiles) {
      if (!t || t.width <= 0 || t.height <= 0 || !this.isValidTile(t.col, t.row)) continue;
      const key = keyOf(t.col, t.row);
      const { w, h } = this.tileSize(t.col, t.row);
      if (!Number.isInteger(t.col) || !Number.isInteger(t.row) || t.width > w || t.height > h) continue;
      this.clearDiskEdits(item, key);
      const prev = cold.get(key);
      if (prev?.swapKey) this.sandwichCache.getColdTileSwap().forgetTile(prev);
      if (this.infinite && t.compression === 'raw' && isEmpty(normalizeTileBytes(t.data))) cold.delete(key);
      else {
        const cpu = snapshotCpu(t, now);
        if (cpu.bitDepth === 16) this.hasWideTiles = true;
        cold.set(key, cpu);
      }
      item.cleanCache.delete(key);
    }
    if (!this.replaying && item.gpu && (item.shown || this.keepWarm(item))) this.scheduleHydrate();
    this.checkColdTileRamSoon();
  }

  /**
   * Pixels that arrived from the server or another painter. Sparse layers merge concurrently against
   * any local un-seen commits (`concurrency`) and any in-progress stroke (`item.bak`) so overlapping
   * 256×256 tiles never punch blank cutouts or erase local strokes.
   */
  public applyTiles(
    layerId: string,
    tiles: TileData[],
    concurrency?: TileConcurrencyContext,
    predecoded?: WeakMap<TileData, Uint8Array | number | null>,
    skipEmpty = false,
  ) {
    if (this.isContextLost()) return;
    const item = this.layersMap.get(layerId);
    if (!item || item.adjust || !tiles?.length) return;
    // Checkpoint and replay callers use applyTiles too. A full tile can replace the cold
    // payload directly until there are live pixels or a local edit to merge against.
    if (tiles.length > this.viewThawThreshold && !item.rt && !item.gpu?.size && !item.bak?.size && !concurrency && !predecoded &&
        tiles.every((t) => {
          if (!t || (t.compression !== 'raw' && t.compression !== 'lz4' && t.compression !== 'ltile')) return false;
          const { w, h } = this.tileSize(t.col, t.row);
          return t.width === w && t.height === h;
        })) {
      this.ingestSnapshotTiles(layerId, tiles);
      return;
    }
    item.version++;
    const valid = tiles.filter(t => {
      if (!t || !this.isValidTile(t.col, t.row) || !(t.width > 0 && t.height > 0)) return false;
      const { w, h } = this.tileSize(t.col, t.row);
      if (t.bitDepth === 16 || (t.compression === 'ltile' && t.data instanceof Uint8Array && isLTile16Data(t.data))) {
        this.hasWideTiles = true;
      }
      return t.width <= w && t.height <= h;
    });
    const baseTiles = concurrency?.baseTiles;
    const expandSolid = (len: number, color: number, scratch?: Uint8Array): Uint8Array => {
      const dst = scratch && scratch.length >= len ? (len === scratch.length ? scratch : scratch.subarray(0, len)) : new Uint8Array(len);
      if (dst.byteOffset % 4 === 0 && (len & 3) === 0) {
        new Uint32Array(dst.buffer, dst.byteOffset, len >>> 2).fill(color >>> 0);
        return dst;
      }
      const r0 = color & 255;
      const g0 = (color >>> 8) & 255;
      const b0 = (color >>> 16) & 255;
      const a0 = (color >>> 24) & 255;
      for (let i = 0; i < len; i += 4) {
        dst[i] = r0;
        dst[i + 1] = g0;
        dst[i + 2] = b0;
        dst[i + 3] = a0;
      }
      return dst;
    };
    const resolveRaw = (t: TileData, scratch?: Uint8Array): Uint8Array | null => {
      if (this.hasWideTiles) {
        const raw = decodeTile(t, scratch);
        return raw && this.nativePixels(raw, t.width, t.height);
      }
      if (predecoded?.has(t)) {
        const pre = predecoded.get(t);
        if (pre instanceof Uint8Array) return pre;
        const len = Math.max(0, t.width * t.height * 4);
        if (typeof pre === 'number') return expandSolid(len, pre, scratch);
        if (!scratch) return new Uint8Array(len);
        scratch.fill(0, 0, len);
        return len === scratch.length ? scratch : scratch.subarray(0, len);
      }
      return decodeTile(t, scratch);
    };
    const decodeBase = (key: string, len: number): Uint8Array | null => {
      const bt = baseTiles?.get(key);
      if (!bt) return null;
      const raw = decodeTile(bt);
      return raw ? this.nativePixels(raw, bt.width, bt.height) : new Uint8Array(len);
    };

    if (item.rt || item.gpu) this.flushPendingReads();
    if (item.rt) {
      const editingResident = Boolean(item.pp && !item.ppClean);
      const canSkipEmpty = Boolean(skipEmpty || item.rtBlank) && !editingResident && !baseTiles;
      const canUseSolidClear = !editingResident && !baseTiles;
      let uploadedAny = false;
      const rtParts: Array<{ x: number; y: number; w: number; h: number; raw?: Uint8Array; solid?: number }> = [];
      const ppParts: Array<{ x: number; y: number; w: number; h: number; raw: Uint8Array }> = [];
      const flushParts = () => {
        if (rtParts.length) {
          this.upload(item.rt!, rtParts);
          rtParts.length = 0;
          uploadedAny = true;
        }
        if (ppParts.length && item.pp) {
          this.upload(item.pp, ppParts);
          ppParts.length = 0;
        }
      };
      let pixelCount = 0;
      for (const t of valid) {
        const pre = !this.hasWideTiles && predecoded?.has(t) ? predecoded.get(t) : undefined;
        if (canSkipEmpty && pre === null) continue;
        const x = t.col * TS;
        const y = t.row * TS;
        if (canUseSolidClear && typeof pre === 'number') {
          rtParts.push({ x, y, w: t.width, h: t.height, solid: pre });
          continue;
        }
        const raw = resolveRaw(t);
        if (!raw) continue;
        if (canSkipEmpty && !predecoded?.has(t) && isEmpty(raw)) continue;
        const key = keyOf(t.col, t.row);
        const common = decodeBase(key, raw.length);
        const remoteWins = concurrency?.remoteIsNewer ? concurrency.remoteIsNewer(t.col, t.row) : true;
        if (editingResident && item.pp) {
          const beforeStroke = this.read(item.pp, x, y, t.width, t.height);
          const currRaw = this.read(item.rt, x, y, t.width, t.height);
          const mergedBak = common ? mergePixels3Way(common, beforeStroke, raw, remoteWins, this.pixelBytes) : raw;
          const mergedCurr = overlayActivePixels(beforeStroke, currRaw, mergedBak, this.pixelBytes);
          ppParts.push({ x, y, w: t.width, h: t.height, raw: mergedBak });
          rtParts.push({ x, y, w: t.width, h: t.height, raw: mergedCurr });
        } else if (common) {
          const currRaw = this.read(item.rt, x, y, t.width, t.height);
          const merged = mergePixels3Way(common, currRaw, raw, remoteWins, this.pixelBytes);
          rtParts.push({ x, y, w: t.width, h: t.height, raw: merged });
        } else {
          rtParts.push({ x, y, w: t.width, h: t.height, raw });
        }
        pixelCount++;
        if (pixelCount >= 64) {
          flushParts();
          pixelCount = 0;
        }
      }
      flushParts();
      if (uploadedAny) item.rtBlank = false;
      if (!this.replaying && item.shown) this.onStageChange?.();
      return;
    }

    if (item.gpu) {
      item.cpu = null;
      for (const t of valid) {
        const key = keyOf(t.col, t.row);
        const common = decodeBase(key, t.width * t.height * this.pixelBytes);
        const remoteWins = concurrency?.remoteIsNewer ? concurrency.remoteIsNewer(t.col, t.row) : true;
        const activeBak = item.bak?.has(key) ?? false;
        const raw = resolveRaw(t, !common && !activeBak ? SCRATCH : undefined);
        if (!raw) continue;

        this.clearDiskEdits(item, key);
        let tile = item.gpu.get(key);
        const coldBefore = !tile ? item.coldTiles.get(key) : undefined;
        let finalRaw: Uint8Array = raw;

        if (activeBak && item.bak) {
          const { w, h } = this.tileSize(t.col, t.row);
          const currRaw = tile
            ? this.read(this.atlas.texture(tile.slot), tile.slot.x, tile.slot.y, w, h)
            : (coldBefore ? this.decodeNative(coldBefore) : null) ?? new Uint8Array(w * h * this.pixelBytes);
          const bakSlot = item.bak.get(key) ?? null;
          const cleanBackup = item.bakClean?.get(key);
          const beforeStroke = (cleanBackup && this.decodeNative(cleanBackup)) ??
            (bakSlot ? this.read(this.atlas.texture(bakSlot), bakSlot.x, bakSlot.y, w, h) : new Uint8Array(w * h * this.pixelBytes));
          const mergedBak = common ? mergePixels3Way(common, beforeStroke, raw, remoteWins, this.pixelBytes) : raw;
          const bakClean = item.bakClean ?? (item.bakClean = new Map());
          if (isEmpty(mergedBak)) {
            if (bakSlot) {
              this.atlas.free(bakSlot);
              item.bak.set(key, null);
            }
            bakClean.set(key, null);
          } else if (!bakSlot && !this.allowFullCanvasTextures) {
            const full = new Uint8Array(w * h * this.pixelBytes);
            for (let row = 0; row < t.height; row++) {
              full.set(mergedBak.subarray(row * t.width * this.pixelBytes, (row + 1) * t.width * this.pixelBytes), row * w * this.pixelBytes);
            }
            bakClean.set(key, packCpuTile(full, w, h));
          } else {
            let nextBak = bakSlot;
            if (!nextBak) {
              nextBak = this.atlas.alloc(tile ? [tile.slot.page] : item.lastPage >= 0 ? [item.lastPage] : undefined);
              if (!nextBak) return;
              item.bak.set(key, nextBak);
              if (t.width < w || t.height < h) {
                this.atlas.writePixels(nextBak, null, 0, 0, w, h, w, h);
              }
            }
            this.atlas.writePixels(nextBak, mergedBak, 0, 0, t.width, t.height, w, h);
            if (!common && t.width === w && t.height === h && (t.compression === 'lz4' || t.compression === 'raw' || t.compression === 'ltile')) {
              bakClean.set(key, { ...depthTag(t.bitDepth), data: normalizeTileBytes(t.data).slice(), compression: t.compression, w, h });
            } else {
              bakClean.delete(key);
            }
          }
          finalRaw = overlayActivePixels(beforeStroke, currRaw, mergedBak, this.pixelBytes);
        } else if (common) {
          const currRaw = tile
            ? this.read(this.atlas.texture(tile.slot), tile.slot.x, tile.slot.y, tile.w, tile.h)
            : (coldBefore ? this.decodeNative(coldBefore) : null) ?? new Uint8Array(t.width * t.height * this.pixelBytes);
          finalRaw = mergePixels3Way(common, currRaw, raw, remoteWins, this.pixelBytes);
        }

        item.cleanCache.delete(key);

        if (isEmpty(finalRaw)) {
          const wasCold = item.coldTiles.delete(key);
          if (tile) {
            this.freeTile(tile);
            item.gpu.delete(key);
          } else if (wasCold) {
            this.markGutterNeighbors(item, t.col, t.row);
          }
          continue;
        }
        const canKeepColdOffscreen =
          !tile &&
          t.width === this.tileSize(t.col, t.row).w && t.height === this.tileSize(t.col, t.row).h &&
          ((!this.allowFullCanvasTextures && !this.hasTileBudget(0.8)) ||
            (!activeBak && this.viewBounds !== null && !this.isTileInView(t.col, t.row) &&
              item.gpu.size + item.coldTiles.size > this.viewThawThreshold));
        if (canKeepColdOffscreen) {
          if (!common && !activeBak && (t.compression === 'lz4' || t.compression === 'raw' || t.compression === 'ltile')) {
            const bytes = normalizeTileBytes(t.data);
            item.coldTiles.set(key, {
              ...depthTag(t.bitDepth), data: bytes.slice(),
              compression: t.compression,
              w: t.width,
              h: t.height,
            });
          } else {
            const compressed = compressTileBuffer(finalRaw, 'lz4');
            item.coldTiles.set(key, {
              ...depthTag(this.effectiveColorDepth), data: compressed.data,
              compression: compressed.compression === 'raw' ? 'raw' : 'lz4',
              w: t.width,
              h: t.height,
            });
          }
          continue;
        }
        item.coldTiles.delete(key);
        const created = !tile;
        if (!tile) tile = this.addTile(item, t.col, t.row, false);
        if (!tile) return;
        if (created && (t.width < tile.w || t.height < tile.h)) {
          this.writeTilePixels(tile, null, 0, 0, tile.w, tile.h);
        }
        this.writeTilePixels(tile, finalRaw, 0, 0, t.width, t.height);
        if (!common && !activeBak && ((t.bitDepth === 16 && t.compression === 'raw') || t.compression === 'lz4' || t.compression === 'ltile') && t.width === tile.w && t.height === tile.h) {
          item.cleanCache.set(key, {
            ...depthTag(t.bitDepth), data: normalizeTileBytes(t.data).slice(),
            compression: t.compression,
            w: t.width,
            h: t.height,
          });
        }
        tile.lastSeenMs = performance.now();
      }
      if (item.shown) this.onStageChange?.();
      return;
    }

    this.clearDiskEdits(item);
    item.coldTiles.clear();
    item.cleanCache.clear();
    const cpu = item.cpu ?? (item.cpu = new Map());
    for (const t of valid) {
      const key = keyOf(t.col, t.row);
      const common = decodeBase(key, t.width * t.height * this.pixelBytes);
      if (common) {
        const remote = resolveRaw(t);
        if (!remote) continue;
        const prevCpu = cpu.get(key);
        const currRaw = (prevCpu ? this.decodeNative(prevCpu) : null) ?? new Uint8Array(t.width * t.height * this.pixelBytes);
        const remoteWins = concurrency?.remoteIsNewer ? concurrency.remoteIsNewer(t.col, t.row) : true;
        const merged = mergePixels3Way(common, currRaw, remote, remoteWins, this.pixelBytes);
        if (isEmpty(merged)) cpu.delete(key);
        else {
          const compressed = compressTileBuffer(merged, 'lz4');
          cpu.set(key, { ...depthTag(this.effectiveColorDepth), data: compressed.data, compression: compressed.compression === 'lz4' ? 'lz4' : 'raw', w: t.width, h: t.height });
        }
      } else {
        cpu.set(key, { ...depthTag(t.bitDepth), data: normalizeTileBytes(t.data), compression: t.compression === 'ltile' ? 'ltile' : t.compression === 'lz4' ? 'lz4' : 'raw', w: t.width, h: t.height });
      }
    }
  }

  private tick = () => {
    if (this.isContextLost()) return;
    const now = performance.now();
    this.sandwichCache.releaseIfIdle(now, SCRATCH_IDLE_MS, this.isContextLost());
    if (this.compositeRT && !this.pendingReadCount && now - this.compositeUsed > this.scratchIdleMs) {
      this.compositeRT.destroy(true);
      this.compositeRT = null;
    }
    // Defer heavy GPU->CPU park/freeze readbacks and texture teardown while actively drawing, panning, or zooming.
    if (this.isActivelyDrawing() || now - this.lastInteractionAt < 1200) return;
    const big = this.canvasWidth * this.canvasHeight >= BIG_CANVAS_PX;
    for (const item of this.layersMap.values()) {
      if (big && item.pp && item.ppClean && now - item.lastUsed > PINGPONG_IDLE_MS) {
        this.flushPendingReads();
        item.pp.destroy(true);
        item.pp = null;
        item.ppReleased = true;
      }
    }
    if (this.job) return;

    // Park the layer untouched the longest (a dirty before-state means a tool may still be busy
    // with it). Hidden animation cel masks park much faster so hundreds of masked cels hibernate cleanly.
    let park: LayerItem | null = null;
    for (const item of this.layersMap.values()) {
      if (!item.rt || this.isPinned(item)) continue;
      const idle = now - item.lastUsed;
      const parkThreshold = item.model.layerType === 'mask' && !this.activeMaskIds.has(item.model.id)
        ? HIDDEN_MASK_PARK_AFTER_MS
        : PARK_AFTER_MS;
      if (idle < parkThreshold || (item.pp && !item.ppClean && idle < 15000)) continue;
      if (!park || item.lastUsed < park.lastUsed) park = item;
    }
    if (park) {
      this.job = { kind: 'park', item: park, version: park.version, next: 0, tiles: new Map() };
      this.pump();
      return;
    }

    // Too many off-screen tiles on the GPU: the least recently shown layer goes to the CPU
    let hiddenBytes = 0;
    let freeze: LayerItem | null = null;
    const frozen = (item: LayerItem) => item.gpu && !item.shown && !item.bak?.size && !this.isPinned(item) && !this.keepWarm(item);
    for (const item of this.layersMap.values()) {
      if (!frozen(item)) continue;
      for (const t of item.gpu!.values()) hiddenBytes += t.w * t.h * this.pixelBytes;
      if (!freeze || item.lastShown < freeze.lastShown) freeze = item;
    }
    if (freeze && hiddenBytes > this.hiddenTileBudget) {
      // Unedited since it came from the CPU (animation playback): just let the GPU copy go
      if (freeze.cpu) {
        // …and the next least recently shown ones too while over budget, as long as they are as cheap
        for (const item of [...this.layersMap.values()].filter((i) => frozen(i) && i.cpu).sort((a, b) => a.lastShown - b.lastShown)) {
          if (hiddenBytes <= this.hiddenTileBudget) break;
          for (const t of item.gpu!.values()) hiddenBytes -= t.w * t.h * this.pixelBytes;
          this.dropGpuTiles(item);
          this.rebuildDisplay(item);
        }
        return;
      }
      this.job = { kind: 'freeze', item: freeze, version: freeze.version, next: 0, keys: [...freeze.gpu!.keys()], tiles: new Map() };
      this.pump();
      return;
    }

    // Active visible layers exceeding the soft GPU tile/VRAM limit spill oldest offscreen tiles to CPU LRU
    if (!this.wrapAroundEnabled && !this.evictingOffscreen && this.viewBounds && !this.isActivelyDrawing()) {
      this.enforceTileLruBudgetNow(false);
    }
    // Trim idle pooled atlas pages after 15s so VRAM stays bounded when zoomed in or idle
    this.atlas.trimPool(15000, 1);
    // Phase 2.3: Spill oldest compressed cold tiles to OPFS/IndexedDB if cold-tile RAM exceeds budget
    void this.enforceColdTileRamBudgetNow();
  };

  /** Phase 2.2: Immediately parks/freezes hidden animation cel masks when under memory pressure. */
  public hibernateHiddenMasksNow(): number {
    if (this.destroyed || this.isContextLost()) return 0;
    return this.animCel.hibernateHiddenMasks({
      layers: this.layersMap.values(),
      activeMaskIds: this.activeMaskIds,
      isPinned: (item) => this.isPinned(item),
      keepWarm: (item) => this.keepWarm(item),
      dropGpuTiles: (item) => this.dropGpuTiles(item),
      dropSparseMaskSample: (item) => this.dropSparseMaskSample(item),
      rebuildDisplay: (item) => this.rebuildDisplay(item),
    });
  }

  /** Phase 2.3: Configures cold-tile RAM ceiling before LRU spill to OPFS / IndexedDB. */
  public setColdTileSwapBudget(ramBudgetBytes: number) {
    this.sandwichCache.setColdTileSwapBudget(ramBudgetBytes);
  }

  /** Phase 2.3: Injects a custom backend (e.g. InMemoryTileSwapBackend) for tests & benchmarks. */
  public setColdTileSwapBackendForTesting(backend: TileSwapBackend, ramBudgetBytes?: number) {
    this.sandwichCache.setColdTileSwapBackendForTesting(backend, ramBudgetBytes);
  }

  /** Phase 2.3: Returns current cold-tile disk swap telemetry. */
  public getColdTileSwapStats(): ColdTileSwapStats {
    return this.sandwichCache.getColdTileSwapStats();
  }

  private coldRamTimer: ReturnType<typeof setTimeout> | null = null;

  /** One look at all cold tiles for many layers arriving together (looking after each made opening 3000 layers quadratic) */
  private checkColdTileRamSoon() {
    if (this.coldRamTimer !== null || this.destroyed) return;
    this.coldRamTimer = setTimeout(() => {
      this.coldRamTimer = null;
      void this.enforceColdTileRamBudgetNow();
    }, 60);
  }

  /** Phase 2.3: Evaluates cold-tile RAM usage and spills LRU tiles to OPFS/IndexedDB asynchronously. */
  public async enforceColdTileRamBudgetNow(force = false): Promise<number> {
    if (this.destroyed) return 0;
    return this.sandwichCache.enforceColdTileRamBudget(
      this.layersMap.values(),
      (item) => item.shown || this.keepWarm(item as LayerItem) || this.activeMaskIds.has(item.model.id),
      force,
    );
  }

  /** Phase 2.3: Losslessly restores any disk-swapped cold tiles of `layerId` back into RAM. */
  public async ensureLayerColdTilesResident(layerId: string): Promise<number> {
    return this.sandwichCache.ensureLayerColdTilesResident(this.layersMap.get(layerId));
  }

  /** Phase 6.3: Dynamically updates GPU tile/VRAM LRU ceiling and atlas pool retention */
  public setGpuTileBudget(patch: { maxTiles?: number; maxMegabytes?: number; maxPooledAtlasPages?: number }) {
    if (patch.maxTiles !== undefined && Number.isFinite(patch.maxTiles)) {
      this.softGpuTileLimit = Math.max(16, Math.round(patch.maxTiles));
      this.sandwichCache.setRemoteActiveTileQuota(
        computeRemoteActiveTileQuota(this.softGpuTileLimit, this.deviceProfile.isConstrained),
      );
    }
    if (patch.maxMegabytes !== undefined && Number.isFinite(patch.maxMegabytes)) {
      this.softGpuByteLimit = Math.max(8, patch.maxMegabytes) * 1048576;
    }
    if (patch.maxPooledAtlasPages !== undefined && Number.isFinite(patch.maxPooledAtlasPages)) {
      this.atlas.setMaxPooledPages(patch.maxPooledAtlasPages);
    }
  }

  /**
   * Phase 6.3: Evaluates GPU tile count & atlas VRAM byte budget and evicts least-recently-viewed
   * offscreen tiles down to 85% low-water target (clean-first, zero-readPixels prioritized).
   */
  public enforceTileLruBudgetNow(trimAllPooledPages = true): number {
    if (this.destroyed || this.isContextLost() || this.wrapAroundEnabled || this.evictingOffscreen || !this.viewBounds) return 0;
    let totalGpuTiles = 0;
    for (const item of this.layersMap.values()) totalGpuTiles += item.gpu?.size ?? 0;
    const atlasStats = this.atlas.stats();
    const atlasBytes = atlasStats.activeBytes;
    const overTiles = totalGpuTiles > this.softGpuTileLimit;
    const overBytes = atlasBytes > this.softGpuByteLimit;
    if (!overTiles && !overBytes) {
      if (trimAllPooledPages) this.atlas.trimPool(0, 0);
      return 0;
    }
    const lowWater = computeAtlasLowWaterRatio(atlasStats);
    const targetTiles = Math.floor(this.softGpuTileLimit * lowWater);
    const excessByTiles = Math.max(0, totalGpuTiles - targetTiles);
    const excessByBytes = overBytes
      ? Math.ceil((atlasBytes - this.softGpuByteLimit * lowWater) / (TS * TS * this.pixelBytes))
      : 0;
    const excess = Math.max(excessByTiles, excessByBytes);
    const evictedClean = this.evictOffscreenGpuTiles(excess);
    if (trimAllPooledPages) this.atlas.trimPool(0, 0);
    return evictedClean;
  }

  /** Lets go of the graphics memory of everything that is not on screen; it comes back when it is shown */
  public async releaseUnseenTiles(): Promise<void> {
    this.loadAheadPausedUntil = performance.now() + LOAD_AHEAD_PAUSE_MS;
    if (this.releasingUnseen) return;
    this.releasingUnseen = true;
    const held = () => [...this.layersMap.values()].reduce((n, item) => n + (item.gpu?.size ?? 0), 0);
    try {
      // They go in small groups: each leaves a small copy for the zoomed-out view, made in the background
      for (let before = Infinity, now = held(); now < before; now = held()) {
        if (this.destroyed || this.isContextLost() || this.wrapAroundEnabled) return;
        before = now;
        if (!this.evictingOffscreen) this.evictOffscreenGpuTiles(Number.MAX_SAFE_INTEGER);
        do await new Promise((resolve) => setTimeout(resolve, 16));
        while (this.samplingForEviction || this.evictingOffscreen);
      }
    } finally {
      this.releasingUnseen = false;
      if (!this.destroyed && !this.isContextLost()) this.atlas.trimPool(0, 0);
    }
  }

  /** Evicts least-recently-viewed offscreen tiles from warm layers into `coldTiles` without blocking */
  private evictOffscreenGpuTiles(excess: number): number {
    if (this.isContextLost()) return 0;
    if (excess <= 0 || !this.viewBounds) return 0;
    const now = performance.now();
    const candidates: Array<{ item: LayerItem; key: string; tile: GpuTile; lastSeen: number; clean: boolean; remoteProtected: boolean }> = [];
    let remoteProtectedKept = 0;
    const isMultiplayer = this.sandwichCache.getRenderPipelineMode() === 'multiplayer';
    const remoteQuota = this.sandwichCache.getRemoteActiveTileQuota();
    for (const item of this.layersMap.values()) {
      if (!item.gpu || item.rt || this.isPinned(item) || (this.pendingBakReads.get(item.model.id) ?? 0) > 0) continue;
      const pendingAfter = this.pendingAfterSlots.get(item.model.id);
      for (const [key, tile] of item.gpu) {
        if (item.bak?.has(key) || pendingAfter?.has(tile.slot)) continue;
        if ((item.shown || this.keepWarm(item)) && this.isTileInView(tile.col, tile.row)) continue;
        const isRemoteActive = isMultiplayer && (tile.remoteActiveUntilMs ?? 0) > now;
        if (isRemoteActive && remoteProtectedKept < remoteQuota) {
          remoteProtectedKept++;
          candidates.push({
            item,
            key,
            tile,
            lastSeen: tile.lastSeenMs ?? 0,
            clean: item.cleanCache.has(key),
            remoteProtected: true,
          });
          continue;
        }
        candidates.push({
          item,
          key,
          tile,
          lastSeen: tile.lastSeenMs ?? 0,
          clean: item.cleanCache.has(key),
          remoteProtected: false,
        });
      }
    }
    if (!candidates.length) return 0;
    sortOffscreenEvictionCandidates(candidates);

    const dirtyBatchCap = excess > this.softGpuTileLimit * 0.25 ? 16 : 12;
    let remaining = excess;
    let evictedClean = 0;
    const dirtyBatch: Array<{ item: LayerItem; version: number; key: string; tile: GpuTile; slot: Slot }> = [];
    const unsampled: HydrateTile[] = [];
    for (const c of candidates) {
      if (remaining <= 0) break;
      const clean = c.item.cleanCache.get(c.key);
      if (clean && c.item.shown && !this.tileSamples.has(clean) && c.item.model.layerType !== 'mask' && hasCommitWorkers()) {
        if (unsampled.length >= EVICTION_SAMPLE_BATCH) continue;
        unsampled.push({ item: c.item, key: c.key, cpu: clean, col: c.tile.col, row: c.tile.row });
        remaining--;
      } else if (clean) {
        c.item.cleanCache.delete(c.key);
        c.item.coldTiles.set(c.key, clean);
        this.freeTile(c.tile);
        c.item.gpu!.delete(c.key);
        remaining--;
        evictedClean++;
        this.lruCleanEvictions++;
      } else if (dirtyBatch.length < dirtyBatchCap) {
        dirtyBatch.push({ item: c.item, version: c.item.version, key: c.key, tile: c.tile, slot: c.tile.slot });
      }
    }
    this.sampleBeforeEviction(unsampled, unsampled.length);
    if (!dirtyBatch.length || !this.reader) return evictedClean;

    this.evictingOffscreen = true;
    const byTex = new Map<RenderTexture, Array<(typeof dirtyBatch)[number] & { rect: Rect }>>();
    for (const b of dirtyBatch) {
      this.acquireAfterSlots(b.item.model.id, [b.slot]);
      const tex = this.atlas.texture(b.slot);
      const list = byTex.get(tex) ?? [];
      list.push({ ...b, rect: { x: b.slot.x, y: b.slot.y, w: b.tile.w, h: b.tile.h } });
      byTex.set(tex, list);
    }
    const reader = this.reader;
    const jobs = [...byTex].map(([tex, parts]) => reader(tex, parts.map((p) => p.rect)).then((pxs) => ({ parts, pxs })));
    void Promise.all(jobs)
      .then((results) => {
        for (const { parts, pxs } of results) {
          parts.forEach((p, idx) => {
            const raw = pxs[idx];
            if (
              this.destroyed || this.isContextLost() ||
              p.item.destroyed ||
              p.item.rt ||
              !p.item.gpu ||
              p.item.version !== p.version ||
              p.item.bak?.has(p.key) ||
              p.item.gpu.get(p.key) !== p.tile ||
              p.tile.slot !== p.slot
            ) {
              return;
            }
            if ((p.item.shown || this.keepWarm(p.item)) && this.isTileInView(p.tile.col, p.tile.row)) return;
            if (raw && !isEmpty(raw)) {
              const compressed = compressTileBuffer(raw, 'lz4');
              const cpu: CpuTile = {
                ...depthTag(this.effectiveColorDepth), data: compressed.data,
                compression: compressed.compression === 'raw' ? 'raw' : 'lz4',
                w: p.tile.w,
                h: p.tile.h,
              };
              if (p.item.shown && p.item.model.layerType !== 'mask') this.rememberSample(p.tile.col, p.tile.row, cpu, raw);
              p.item.coldTiles.set(p.key, cpu);
            }
            p.item.cleanCache.delete(p.key);
            this.freeTile(p.tile);
            p.item.gpu.delete(p.key);
            this.lruDirtyEvictions++;
          });
        }
      })
      .finally(() => {
        for (const b of dirtyBatch) {
          this.releaseAfterSlots(b.item.model.id, [b.slot]);
        }
        this.evictingOffscreen = false;
        if (this.hasHydrateBudget()) this.scheduleHydrate();
      });
    return evictedClean;
  }

  private pump = () => {
    this.jobTimer = null;
    const job = this.job;
    if (!job || this.destroyed || this.isContextLost()) return;
    if (job.reading) return;
    if (this.isActivelyDrawing() || performance.now() - this.lastInteractionAt < 1200) {
      this.jobTimer = setTimeout(this.pump, 350);
      return;
    }
    if (job.kind === 'park') this.stepPark(job);
    else this.stepFreeze(job);
    if (this.job && !this.job.reading) this.jobTimer = setTimeout(this.pump, 16);
  };

  private abortJob() {
    const job = this.job;
    this.job = null;
    if (this.jobTimer) clearTimeout(this.jobTimer);
    this.jobTimer = null;
    if (job?.kind === 'park' && !this.isContextLost()) {
      for (const t of job.tiles.values()) this.freeTile(t, false);
    }
  }

  private finishPark(job: Extract<Job, { kind: 'park' }>) {
    const { item } = job;
    this.flushPendingReads();
    this.job = null;
    item.rt!.destroy(true);
    item.pp?.destroy(true);
    item.rt = null;
    item.pp = null;
    item.ppReleased = false;
    item.ppClean = true;
    item.sprite.texture = Texture.EMPTY;
    item.gpu = job.tiles;
    item.cpu = null;
    this.rebuildDisplay(item);
    // The row-by-row atlas writes are private until the resident texture is replaced.
    if (job.tiles.size) {
      const dirty = this.dirtyGutters ??= new Set<GpuTile>();
      for (const tile of job.tiles.values()) dirty.add(tile);
      if (this.magFilter !== 'nearest') this.onStageChange?.();
    }
  }

  /** Resident → warm, a tile row per step: read back asynchronously via PBO and pack into atlas slots */
  private stepPark(job: Extract<Job, { kind: 'park' }>) {
    const { item } = job;
    const W = this.canvasWidth;
    const H = this.canvasHeight;
    if (this.reader) {
      if (job.reading) return;
      if (job.next < this.rows) {
        if (item.destroyed || item.version !== job.version || !item.rt || this.isPinned(item)) return this.abortJob();
        const row = job.next;
        const version = job.version;
        const y = row * TS;
        const h = Math.min(TS, H - y);
        const chunkCols = 8; // <= 2048px wide (<= 2MB) per PBO read chunk
        const rects: Rect[] = [];
        for (let c = 0; c < this.cols; c += chunkCols) {
          const x = c * TS;
          const cw = Math.min(chunkCols * TS, W - x);
          if (cw > 0) rects.push({ x, y, w: cw, h });
        }
        job.reading = true;
        this.pendingReadCount++;
        let settled = false;
        const settleRead = () => {
          if (settled) return;
          settled = true;
          job.reading = false;
          this.pendingReadCount = Math.max(0, this.pendingReadCount - 1);
        };
        void this.reader(item.rt, rects)
          .then((chunks) => {
            settleRead();
            if (this.destroyed || this.job !== job || item.destroyed || item.version !== version || !item.rt || this.isPinned(item)) {
              if (this.job === job) this.abortJob();
              return;
            }
            for (let ci = 0; ci < rects.length; ci++) {
              const strip = chunks[ci];
              const chunkW = rects[ci].w;
              const startCol = ci * chunkCols;
              const endCol = Math.min(this.cols, startCol + chunkCols);
              for (let col = startCol; col < endCol; col++) {
                const localX = (col - startCol) * TS;
                const w = Math.min(TS, chunkW - localX);
                if (this.emptyStrip(strip, chunkW, localX, w, h)) continue;
                const tile = this.makeTile(item, col, row);
                if (!tile) return;
                let tileBuf: Uint8Array;
                if (w === chunkW) {
                  tileBuf = strip;
                } else {
                  tileBuf = this.effectiveColorDepth === 16 ? new Uint8Array(w * h * 8) : SCRATCH.subarray(0, w * h * this.pixelBytes);
                  const rowBytes = w * this.pixelBytes;
                  const srcStrideBytes = chunkW * this.pixelBytes;
                  for (let ry = 0; ry < h; ry++) {
                    const srcOff = ry * srcStrideBytes + localX * this.pixelBytes;
                    tileBuf.set(strip.subarray(srcOff, srcOff + rowBytes), ry * rowBytes);
                  }
                }
                this.atlas.writePixels(tile.slot, tileBuf, 0, 0, w, h, w, h);
                job.tiles.set(keyOf(col, row), tile);
              }
            }
            job.next++;
            if (job.next >= this.rows) {
              this.finishPark(job);
            } else if (!this.jobTimer) {
              const busy = this.isActivelyDrawing() || performance.now() - this.lastInteractionAt < 1200;
              this.jobTimer = setTimeout(this.pump, busy ? 350 : 16);
            }
          })
          .catch(() => {
            settleRead();
            if (this.job === job) this.abortJob();
          });
        return;
      }
      this.finishPark(job);
      return;
    }

    const t0 = performance.now();
    while (job.next < this.rows && performance.now() - t0 < STEP_BUDGET_MS) {
      if (item.destroyed || item.version !== job.version || !item.rt || this.isPinned(item)) return this.abortJob();
      const y = job.next * TS;
      const h = Math.min(TS, H - y);
      const strip = this.read(item.rt, 0, y, W, h);
      for (let col = 0; col < this.cols; col++) {
        const x = col * TS;
        const w = Math.min(TS, W - x);
        if (this.emptyStrip(strip, W, x, w, h)) continue;
        const tile = this.makeTile(item, col, job.next);
        if (!tile) return;
        const view = new Texture({ source: item.rt.source, frame: new Rectangle(x, y, w, h) });
        this.atlas.write(tile.slot, view, 0, 0, w, h, w, h);
        view.destroy(false);
        job.tiles.set(keyOf(col, job.next), tile);
      }
      job.next++;
    }
    if (job.next < this.rows) return;
    this.finishPark(job);
  }

  private finishFreeze(job: Extract<Job, { kind: 'freeze' }>) {
    const { item } = job;
    for (const [key, t] of item.coldTiles) {
      if (!job.tiles.has(key)) job.tiles.set(key, t);
    }
    item.coldTiles.clear();
    this.job = null;
    this.dropGpuTiles(item);
    item.cpu = job.tiles;
    this.rebuildDisplay(item);
  }

  /** Warm and off screen → cold: tiles read back and LZ4-compressed, slots freed */
  private stepFreeze(job: Extract<Job, { kind: 'freeze' }>) {
    const { item } = job;
    if (this.reader) {
      if (job.reading) return;
      const dirtyBatch: Array<{ key: string; tile: GpuTile; slot: Slot }> = [];
      const t0 = performance.now();
      while (job.next < job.keys.length && dirtyBatch.length < 4 && (dirtyBatch.length > 0 || performance.now() - t0 < STEP_BUDGET_MS)) {
        if (item.destroyed || item.version !== job.version || !item.gpu || item.shown || this.isPinned(item) || this.keepWarm(item)) return this.abortJob();
        const key = job.keys[job.next++];
        const t = item.gpu.get(key);
        if (!t) continue;
        const clean = item.cleanCache.get(key);
        if (clean) {
          job.tiles.set(key, clean);
        } else {
          dirtyBatch.push({ key, tile: t, slot: t.slot });
        }
      }
      if (dirtyBatch.length > 0) {
        const version = job.version;
        const id = item.model.id;
        const byTex = new Map<RenderTexture, Array<(typeof dirtyBatch)[number] & { rect: Rect }>>();
        for (const b of dirtyBatch) {
          this.acquireAfterSlots(id, [b.slot]);
          const tex = this.atlas.texture(b.slot);
          const list = byTex.get(tex) ?? [];
          list.push({ ...b, rect: { x: b.slot.x, y: b.slot.y, w: b.tile.w, h: b.tile.h } });
          byTex.set(tex, list);
        }
        job.reading = true;
        this.pendingReadCount++;
        let settled = false;
        const settleRead = () => {
          if (settled) return;
          settled = true;
          job.reading = false;
          this.pendingReadCount = Math.max(0, this.pendingReadCount - 1);
          for (const b of dirtyBatch) this.releaseAfterSlots(id, [b.slot]);
        };
        const reader = this.reader;
        const reads = [...byTex].map(([tex, parts]) => reader(tex, parts.map((p) => p.rect)).then((pxs) => ({ parts, pxs })));
        void Promise.all(reads)
          .then((results) => {
            settleRead();
            if (this.destroyed || this.job !== job || item.destroyed || item.version !== version || !item.gpu || item.shown || this.isPinned(item) || this.keepWarm(item)) {
              if (this.job === job) this.abortJob();
              return;
            }
            for (const { parts, pxs } of results) {
              parts.forEach((p, idx) => {
                const raw = pxs[idx];
                if (raw && !isEmpty(raw)) {
                  if (this.effectiveColorDepth === 16) job.tiles.set(p.key, packCpuTile(raw, p.tile.w, p.tile.h, 16));
                  else job.tiles.set(p.key, {
                    data: compressTileBuffer(raw, 'lz4').data,
                    compression: 'lz4',
                    w: p.tile.w,
                    h: p.tile.h,
                  });
                }
              });
            }
            if (job.next >= job.keys.length) {
              this.finishFreeze(job);
            } else if (!this.jobTimer) {
              const busy = this.isActivelyDrawing() || performance.now() - this.lastInteractionAt < 1200;
              this.jobTimer = setTimeout(this.pump, busy ? 350 : 16);
            }
          })
          .catch(() => {
            settleRead();
            if (this.job === job) this.abortJob();
          });
        return;
      }
      if (job.next < job.keys.length) return;
      this.finishFreeze(job);
      return;
    }

    const t0 = performance.now();
    while (job.next < job.keys.length && performance.now() - t0 < STEP_BUDGET_MS) {
      if (item.destroyed || item.version !== job.version || !item.gpu || item.shown || this.isPinned(item) || this.keepWarm(item)) return this.abortJob();
      const key = job.keys[job.next++];
      const t = item.gpu.get(key);
      if (!t) continue;
      const clean = item.cleanCache.get(key);
      if (clean) {
        job.tiles.set(key, clean);
      } else {
        const raw = this.read(this.atlas.texture(t.slot), t.slot.x, t.slot.y, t.w, t.h);
        if (this.effectiveColorDepth === 16) job.tiles.set(key, packCpuTile(raw, t.w, t.h, 16));
        else job.tiles.set(key, { data: compressTileBuffer(raw.slice(), 'lz4').data, compression: 'lz4', w: t.w, h: t.h });
      }
    }
    if (job.next < job.keys.length) return;
    this.finishFreeze(job);
  }

  /** Copies every pixel of `src` into same-sized `dst` without linear sampling drift on large canvases */
  private copyInto(src: RenderTexture, dst: RenderTexture) {
    if (this.isContextLost()) return;
    const r = this.renderer as unknown as {
      gl?: WebGLRenderingContext;
      texture?: { _activateLocation?: (loc: number) => void; _activeTextureLocation?: number };
      renderTarget?: {
        copyToTexture?: (
          source: RenderTexture,
          dest: RenderTexture,
          originSrc: { x: number; y: number },
          size: { width: number; height: number },
          originDest: { x: number; y: number }
        ) => void;
        resetState?: () => void;
      };
    };
    if (r.renderTarget?.copyToTexture) {
      if (r.texture?._activateLocation) r.texture._activateLocation(0);
      else if (r.gl) {
        r.gl.activeTexture(r.gl.TEXTURE0);
        if (r.texture && r.texture._activeTextureLocation !== undefined) r.texture._activeTextureLocation = 0;
      }
      r.renderTarget.copyToTexture(src, dst, { x: 0, y: 0 }, { width: src.width, height: src.height }, { x: 0, y: 0 });
      r.renderTarget.resetState?.();
      this.mips.markDirty(dst.source);
      return;
    }
    const prevMag = src.source.magFilter;
    const prevMin = src.source.minFilter;
    const prevMip = src.source.mipmapFilter;
    src.source.magFilter = 'nearest';
    src.source.minFilter = 'nearest';
    src.source.mipmapFilter = 'nearest';
    src.source.style.update();
    const blit = new Sprite(src);
    this.renderer.render({ container: blit, target: dst, clear: true, clearColor: [0, 0, 0, 0] });
    blit.destroy();
    src.source.magFilter = prevMag;
    src.source.minFilter = prevMin;
    src.source.mipmapFilter = prevMip;
    src.source.style.update();
  }

  /** A new texture holding a copy of src */
  /** @internal */
  copyTexture(src: RenderTexture): RenderTexture {
    if (this.isContextLost()) return this.inactiveTexture();
    const rt = RenderTexture.create({ format: src.source.format, width: src.width, height: src.height, resolution: 1 });
    this.copyInto(src, rt);
    return rt;
  }

  /** GPU memory held by layer textures (and CPU memory of cold layers), for tests and the developer panel */
  public getTextureStats() {
    const full = this.canvasWidth * this.canvasHeight * this.pixelBytes;
    let resident = 0;
    let pingPong = 0;
    let warm = 0;
    let tiles = 0;
    let cold = 0;
    let coldTiles = 0;
    let backups = 0;
    let cpuBytes = 0;
    for (const item of this.layersMap.values()) {
      if (item.rt) resident++;
      if (item.pp) pingPong++;
      if (item.gpu) {
        warm++;
        tiles += item.gpu.size;
      } else if (!item.rt) cold++;
      coldTiles += item.coldTiles.size;
      for (const s of item.bak?.values() ?? []) if (s) backups++;
      for (const t of item.cpu?.values() ?? []) cpuBytes += getColdTileRamBytes(t);
      for (const t of item.coldTiles.values()) cpuBytes += getColdTileRamBytes(t);
    }
    let hibernatedMasks = 0;
    let activeMasks = 0;
    for (const item of this.layersMap.values()) {
      if (item.model.layerType !== 'mask') continue;
      if (this.activeMaskIds.has(item.model.id)) activeMasks++;
      else if (!item.rt && !item.gpu) hibernatedMasks++;
    }
    const coldSwap = this.sandwichCache.getColdTileSwapStats();
    const scratch = this.compositeRT ? 1 : 0;
    const atlas = this.atlas.stats();
    const mipBytes = this.mips.bytes();
    const compositeBytes = this.compositeRT ? this.compositeRT.width * this.compositeRT.height * this.pixelBytes : 0;
    const gpuBytes = (resident + pingPong) * full + compositeBytes + atlas.bytes + mipBytes;
    const mb = (b: number) => Math.round(b / 1048576);
    return {
      layers: this.layersMap.size,
      maxTextureSize: this.maxTextureSize,
      allowFullCanvasTextures: this.allowFullCanvasTextures,
      constrained: this.deviceProfile.isConstrained,
      /** canvas-sized textures (resident layers, their ping-pong copies, the composite) */
      textures: resident + pingPong + scratch,
      gpuBytes,
      megabytes: mb(gpuBytes),
      resident,
      pingPong,
      warm,
      tiles,
      cold,
      coldTiles,
      scratch,
      /** atlas pages (64 tiles each, 17 MB) holding warm tiles, backups and previews */
      atlasPages: atlas.pages,
      atlasBytes: atlas.activeBytes,
      atlasMegabytes: mb(atlas.activeBytes),
      atlasPooledPages: atlas.pooledPages,
      atlasPooledMegabytes: mb(atlas.pooledBytes),
      atlasPoolHits: atlas.poolHits,
      atlasPoolMisses: atlas.poolMisses,
      atlasFragmentation: atlas.fragmentationRatio,
      /** mip levels of layer textures shown zoomed out (freed a few seconds after zooming back in) */
      mipMegabytes: mb(mipBytes),
      spareBytes: atlas.pooledBytes,
      cpuBytes,
      /** tiles copied before their first write in the stroke being drawn */
      backups,
      previewTiles: this.preview.gpu?.size ?? 0,
      cpuMegabytes: mb(cpuBytes),
      lruBudgetTiles: this.softGpuTileLimit,
      lruBudgetBytes: this.softGpuByteLimit,
      lruBudgetMegabytes: mb(this.softGpuByteLimit),
      lruEvictions: this.lruCleanEvictions + this.lruDirtyEvictions,
      lruCleanEvictions: this.lruCleanEvictions,
      lruDirtyEvictions: this.lruDirtyEvictions,
      lruReheatHits: this.lruReheatHits,
      coldSwapBackend: coldSwap.backendKind,
      coldSwappedTiles: coldSwap.diskSwappedTiles,
      coldSwappedMegabytes: mb(coldSwap.diskSwappedBytes),
      coldRamBudgetMegabytes: mb(coldSwap.ramBudgetBytes),
      activeMasks,
      hibernatedMasks,
    };
  }

  public getOnionFilter(tint: number, shade: boolean | 'ink'): Filter {
    return this.animCel.getOnionFilter(tint, shade);
  }

  public getLayerItem(layerId: string): PixiLayerItem | undefined {
    if (this.isContextLost()) return undefined;
    return this.layersMap.get(layerId);
  }

  /**
   * Pick a layer on the canvas (Ctrl+Shift+click): the topmost shown pixel layer with ink at a canvas point.
   * Reads one pixel of every candidate at once (queued with the drawing, never stalls) and walks them in
   * display order, top first. Layers at 0 % opacity, masks, folders and adjustment layers never match.
   */
  public async pickLayerAt(x: number, y: number, alphaMin = 16): Promise<string | null> {
    return (await this.pickLayersAt(x, y, alphaMin))[0] ?? null;
  }

  private objectCandidates() {
    return [...this.layersMap.values()]
      .filter(item => item.shown && !item.destroyed && item.display.alpha > 0 && item.model.opacity > 0
        && (item.effectsOpacity?.alpha ?? 1) > 0
        && !['group', 'adjustment', 'mask', 'scene3d'].includes(item.model.layerType ?? ''))
      .sort((a, b) => b.display.zIndex - a.display.zIndex);
  }

  public async pickLayersAt(x: number, y: number, alphaMin = 16): Promise<string[]> {
    const px = Math.floor(x), py = Math.floor(y);
    if (this.isContextLost() || px < this.minPixel || py < this.minPixel || px >= this.worldRight || py >= this.worldBottom) return [];
    const rect = { x: px, y: py, w: 1, h: 1 };
    const candidates = this.objectCandidates();
    const pixels = await Promise.all(candidates.map(item => this.readNativeAsync(item.model.id, [rect]).then(([p]) => p, () => null)));
    return candidates.filter((item, i) => !item.destroyed && item.shown &&
      (pixels[i]?.[this.pixelBytes - 1] ?? 0) * item.display.alpha * (item.effectsOpacity?.alpha ?? 1) >= alphaMin)
      .map(item => item.model.id);
  }

  private readonly objectBounds = new WeakMap<LayerItem, {
    version: number; bounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
  }>();

  /** Refine the initial tile envelope once per revision, outside the pointer move path. */
  public async refineObjectBounds(layerId: string, cancelled: () => boolean) {
    const item = this.layersMap.get(layerId);
    if (!item || this.objectBounds.get(item)?.version === item.version) return;
    const version = item.version;
    const tiles = this.occupiedTiles(layerId) ?? Array.from({ length: this.cols * this.rows }, (_, i) =>
      ({ col: i % this.cols, row: Math.floor(i / this.cols) }));
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < tiles.length; i += 16) {
      if (cancelled() || item.destroyed || version !== item.version || this.isContextLost()) return;
      const regions = tiles.slice(i, i + 16).map(({ col, row }) =>
        ({ x: col * TS, y: row * TS, ...this.tileSize(col, row) }))
        .filter(r => r.x < minX || r.y < minY || r.x + r.w > maxX || r.y + r.h > maxY);
      if (!regions.length) continue;
      const parts = await this.readNativeAsync(layerId, regions);
      parts.forEach((bytes, j) => {
        const { x, y, w } = regions[j];
        const stride = this.pixelBytes;
        for (let row = 0; row < regions[j].h; row++) {
          const alpha = (row * w + 1) * stride - 1;
          let left = 0, right = w - 1;
          while (left < w && !bytes[alpha + left * stride]) left++;
          if (left === w) continue;
          while (right > left && !bytes[alpha + right * stride]) right--;
          minX = Math.min(minX, x + left);
          minY = Math.min(minY, y + row);
          maxX = Math.max(maxX, x + right + 1);
          maxY = Math.max(maxY, y + row + 1);
        }
      });
    }
    if (!cancelled() && !item.destroyed && version === item.version && !this.isContextLost()) {
      this.objectBounds.set(item, { version, bounds: minX === Infinity ? null : { minX, minY, maxX, maxY } });
    }
  }

  public getLayerContentBoundsFast(layerId: string) {
    const item = this.layersMap.get(layerId);
    if (!item || item.destroyed) return null;
    const cached = this.objectBounds.get(item);
    if (cached?.version === item.version) return cached.bounds;
    const b = this.getContentBounds({ layerId });
    return b && { minX: b.x, minY: b.y, maxX: Math.min(this.worldRight, b.x + b.width), maxY: Math.min(this.worldBottom, b.y + b.height) };
  }

  public async pickLayersInRect(rect: { minX: number; minY: number; maxX: number; maxY: number }, alphaMin = 16): Promise<string[]> {
    const hits: string[] = [];
    if (this.isContextLost() || rect.maxX <= rect.minX || rect.maxY <= rect.minY) return hits;
    for (const item of this.objectCandidates()) {
      const id = item.model.id, b = this.getLayerContentBoundsFast(id);
      if (!b) continue;
      const x = Math.max(b.minX, Math.floor(rect.minX)), y = Math.max(b.minY, Math.floor(rect.minY));
      const right = Math.min(b.maxX, Math.ceil(rect.maxX)), bottom = Math.min(b.maxY, Math.ceil(rect.maxY));
      if (x >= right || y >= bottom) continue;
      const threshold = alphaMin / (item.display.alpha * (item.effectsOpacity?.alpha ?? 1));
      if (threshold > 255) continue;
      const regions: Rect[] = [];
      const add = (tx: number, ty: number) => {
        const ox = Math.max(x, tx), oy = Math.max(y, ty);
        const w = Math.min(right, tx + TS) - ox, h = Math.min(bottom, ty + TS) - oy;
        if (w > 0 && h > 0) regions.push({ x: ox, y: oy, w, h });
      };
      const tiles = this.occupiedTiles(id);
      if (tiles) for (const { col, row } of tiles) add(col * TS, row * TS);
      else for (let ty = y; ty < bottom; ty += TS) for (let tx = x; tx < right; tx += TS) add(tx, ty);
      // Bound readback memory and stop at the first hit without skipping thin strokes.
      for (let i = 0; i < regions.length; i += 16) {
        if (item.destroyed || !item.shown || this.isContextLost()) break;
        const parts = await this.readNativeAsync(id, regions.slice(i, i + 16));
        if (parts.some(bytes => {
          for (let j = this.pixelBytes - 1; j < bytes.length; j += this.pixelBytes) if (bytes[j] >= threshold) return true;
          return false;
        })) {
          if (!item.destroyed && item.shown) hits.push(id);
          break;
        }
      }
    }
    return hits;
  }

  /** Stage native-depth translated tiles before changing any layer in a multi-layer move. */
  public async prepareObjectTranslation(id: string, dx: number, dy: number) {
    if (!this.reader || this.isContextLost()) throw new Error('Layer reader unavailable');
    const occupied = this.occupiedTiles(id);
    const coords = new Map<string, TileCoord>();
    const add = (col: number, row: number) => {
      if (this.isValidTile(col, row)) coords.set(keyOf(col, row), { col, row });
    };
    if (occupied) {
      for (const { col, row } of occupied) {
        add(col, row);
        for (let y = Math.floor(dy / TS); y <= Math.ceil(dy / TS); y++)
          for (let x = Math.floor(dx / TS); x <= Math.ceil(dx / TS); x++) add(col + x, row + y);
      }
    } else {
      for (let row = 0; row < this.rows; row++) for (let col = 0; col < this.cols; col++) add(col, row);
    }
    const beforeTiles: TileData[] = [], afterTiles: TileData[] = [];
    const all = [...coords.values()];
    for (let i = 0; i < all.length; i += 16) {
      const batch = all.slice(i, i + 16);
      const before = await this.readTilesAsync(id, batch);
      if (before.length !== batch.length) throw new Error('Layer read interrupted');
      const sources = before.map(({ col, row, width, height }) => {
        const sx = col * TS - dx, sy = row * TS - dy;
        const x = Math.max(this.minPixel, sx), y = Math.max(this.minPixel, sy);
        return { x, y, w: Math.max(0, Math.min(this.worldRight, sx + width) - x),
          h: Math.max(0, Math.min(this.worldBottom, sy + height) - y), ox: x - sx, oy: y - sy };
      });
      const reads = sources.filter(r => r.w && r.h);
      const pixels = reads.length ? await this.readNativeAsync(id, reads) : [];
      let index = 0;
      const after = before.map((tile, j) => {
        const { w, h, ox, oy } = sources[j];
        const data = new Uint8Array(tile.width * tile.height * this.pixelBytes);
        if (w && h) {
          const src = pixels[index++], stride = w * this.pixelBytes;
          for (let y = 0; y < h; y++) data.set(src.subarray(y * stride, (y + 1) * stride), ((y + oy) * tile.width + ox) * this.pixelBytes);
        }
        return { ...tile, data };
      });
      const [oldTiles, newTiles] = await Promise.all([compressTiles(before), compressTiles(after)]);
      // The compression worker returns the payload and dimensions only.
      if (this.pixelBytes === 8) {
        for (const tile of [...oldTiles, ...newTiles]) tile.bitDepth = 16;
      }
      beforeTiles.push(...oldTiles);
      afterTiles.push(...newTiles);
    }
    return { layerId: id, beforeTiles, afterTiles };
  }

  /** Effective model visibility, including ancestor groups, independent of render caches. */
  public isLayerShown(layerId: string): boolean {
    return this.layersMap.get(layerId)?.shown === true;
  }

  public getLayers(): PixiLayerItem[] {
    return Array.from(this.layersMap.values());
  }

  /* ---------- Live preview ---------- */

  /** Where live previews are drawn (other painters' dabs): sparse, tiles appear where something is drawn */
  public getPreviewTarget(): DrawTarget {
    return { draw: (c, x, y, w, h) => this.drawSparse(this.preview, c, x, y, w, h) };
  }

  /** Draws a 2D canvas (straight alpha) into the preview at (x, y): text being typed */
  public drawPreviewCanvas(canvas: HTMLCanvasElement, x: number, y: number) {
    this.stampCanvas(this.preview, canvas, x, y);
  }

  private stampCanvas(item: LayerItem, canvas: HTMLCanvasElement, x: number, y: number) {
    if (this.isContextLost()) return;
    const rect = this.clipCompositeRect({ x, y, w: canvas.width, h: canvas.height });
    if (!rect.w || !rect.h) return;
    if (!item.rt && !item.gpu) this.stageColdLayer(item);
    const target = item.rt ? this.use(item) : null;
    const side = Math.min(1024, this.maxTextureSize);
    const needsSplit = canvas.width > side || canvas.height > side;
    const canvasPart = needsSplit ? document.createElement('canvas') : canvas;
    for (const part of this.compositeChunks(rect, side)) {
      if (needsSplit) {
        canvasPart.width = part.w;
        canvasPart.height = part.h;
        canvasPart.getContext('2d')!.drawImage(canvas, x - part.x, y - part.y);
      }
      const texture = new Texture({ source: new CanvasSource({ resource: canvasPart }) });
      const holder = new Container();
      const sprite = new Sprite(texture);
      sprite.position.set(needsSplit ? part.x : x, needsSplit ? part.y : y);
      holder.addChild(sprite);
      try {
        if (target) this.renderer.render({ container: holder, target, clear: false });
        else this.drawSparse(item, holder, part.x, part.y, part.w, part.h);
      } finally {
        holder.destroy({ children: true });
        texture.destroy(true);
      }
    }
    if (needsSplit) canvasPart.width = canvasPart.height = 0;
  }

  /** Clears a rectangle of the preview (a painter's stroke was committed); emptied tiles are freed */
  public clearPreviewRegion(x: number, y: number, w: number, h: number) {
    const gpu = this.preview.gpu;
    if (!gpu || this.isContextLost()) return;
    for (const [key, t] of [...gpu]) {
      const tx = t.sprite.x;
      const ty = t.sprite.y;
      const ix0 = Math.max(x, tx);
      const iy0 = Math.max(y, ty);
      const ix1 = Math.min(x + w, tx + t.w);
      const iy1 = Math.min(y + h, ty + t.h);
      if (ix1 <= ix0 || iy1 <= iy0) continue;
      if (ix0 === tx && iy0 === ty && ix1 === tx + t.w && iy1 === ty + t.h) {
        this.freeTile(t);
        gpu.delete(key);
      } else {
        this.atlas.writePixels(t.slot, null, ix0 - tx, iy0 - ty, ix1 - ix0, iy1 - iy0, t.w, t.h);
      }
    }
    this.onStageChange?.();
  }

  private recyclePreviewParticles(particles: Particle[]) {
    for (const p of particles) {
      if (this.previewParticlePool.length < 4000) this.previewParticlePool.push(p);
    }
  }

  /** Appends pooled dab particles for a remote painter into one batched ParticleContainer per painter (no scene-graph Sprite bloat) */
  public addPreviewDabs(
    key: string,
    dabs: Array<{ x: number; y: number; size: number; alpha: number; color: string }>,
    tipTexture: Texture
  ) {
    if (!dabs.length) return;
    let entry = this.previewPainters.get(key);
    if (!entry) {
      const container = new ParticleContainer<Particle>({
        texture: tipTexture,
        dynamicProperties: { position: false, rotation: false, vertex: false, uvs: false, color: false },
      });
      container.blendMode = 'normal';
      this.preview.display.addChild(container);
      entry = { container, lastAt: 0 };
      this.previewPainters.set(key, entry);
    } else if (entry.container.texture !== tipTexture) {
      entry.container.texture = tipTexture;
    }
    entry.lastAt = performance.now();
    const list = dabs.length > 4000 ? dabs.slice(-4000) : dabs;
    const overflow = entry.container.particleChildren.length + list.length - 4000;
    if (overflow > 0) {
      const removed = entry.container.removeParticles(0, Math.min(overflow, entry.container.particleChildren.length));
      this.recyclePreviewParticles(removed);
    }
    const tw = tipTexture.width || 1;
    const th = tipTexture.height || 1;
    const added: Particle[] = new Array(list.length);
    for (let i = 0; i < list.length; i++) {
      const d = list[i];
      let p = this.previewParticlePool.pop();
      if (!p) {
        p = new Particle({
          texture: tipTexture,
          x: d.x,
          y: d.y,
          scaleX: d.size / tw,
          scaleY: d.size / th,
          anchorX: 0.5,
          anchorY: 0.5,
          tint: d.color,
          alpha: Math.max(0.01, Math.min(1, d.alpha)),
        });
      } else {
        p.texture = tipTexture;
        p.anchorX = 0.5;
        p.anchorY = 0.5;
        p.x = d.x;
        p.y = d.y;
        p.scaleX = d.size / tw;
        p.scaleY = d.size / th;
        p.rotation = 0;
        p.tint = d.color;
        p.alpha = Math.max(0.01, Math.min(1, d.alpha));
      }
      added[i] = p;
    }
    entry.container.addParticle(...added);
    this.onStageChange?.();
  }

  /** Removes one painter's preview particles when their stroke commits (O(1), never touches other painters) */
  public dropPreviewPainter(key: string) {
    const entry = this.previewPainters.get(key);
    const now = performance.now();
    if (entry) {
      this.previewPainters.delete(key);
      this.recyclePreviewParticles(entry.container.particleChildren.splice(0));
      entry.container.removeFromParent();
      entry.container.destroy();
    }
    for (const [k, e] of this.previewPainters) {
      if (now - e.lastAt > 8000) {
        this.previewPainters.delete(k);
        this.recyclePreviewParticles(e.container.particleChildren.splice(0));
        e.container.removeFromParent();
        e.container.destroy();
      }
    }
    this.onStageChange?.();
  }

  public clearPreview() {
    for (const e of this.previewPainters.values()) {
      this.recyclePreviewParticles(e.container.particleChildren.splice(0));
      e.container.removeFromParent();
      e.container.destroy();
    }
    this.previewPainters.clear();
    if (this.preview.gpu) {
      for (const t of this.preview.gpu.values()) this.freeTile(t);
      this.preview.gpu.clear();
    }
    this.onStageChange?.();
  }

  /**
   * Clears a texture to transparent. Never use renderer.clear({ target }) for this: Pixi does
   * not bind the target there, it clears whichever framebuffer was bound last, which silently
   * wiped unrelated layers (and left this one untouched). Rendering nothing with clear binds first.
   */
  private clearTexture(target: RenderTexture) {
    this.renderer.render({ container: this.emptyContainer, target, clear: true, clearColor: [0, 0, 0, 0] });
  }

  /**
   * Makes the before-state equal the layer now. A sparse layer just lets go of the tiles it backed
   * up during the edit (nothing is copied: only tiles changed since are ever copied, on first write).
   */
  public syncPingPong(layerId: string) {
    if (this.isContextLost()) return;
    const item = this.layersMap.get(layerId);
    if (!item) return;
    this.finishDiskCommit(item, false);
    if (!item.rt) {
      this.dropBackups(item);
    } else if (!item.pp) {
      void item.pingPongTexture; // allocating copies the layer: that is the sync
      item.ppClean = true;
    } else {
      this.flushPendingReads();
      this.copyInto(item.renderTexture, item.pp);
      item.ppClean = true;
    }
    this.finishNavigatorEdit(item);
  }

  /** After an edit that is already final (remote op, reload): resync only an idle resident before-state */
  public refreshPingPong(layerId: string) {
    const item = this.layersMap.get(layerId);
    if (item?.rt && item.pp && item.ppClean) this.syncPingPong(layerId);
  }

  /** The layer about to be drawn on needs its before-state buffer (fill / transform read it after editing) */
  public ensurePingPong(layerId: string) {
    const item = this.layersMap.get(layerId);
    if (item?.rt && !item.pp) this.syncPingPong(layerId);
  }

  /** Back to the state of the last sync (a cancelled stroke or transform) */
  public revertToPingPong(layerId: string) {
    if (this.isContextLost()) return;
    const item = this.layersMap.get(layerId);
    if (!item) return;
    this.clearDiskEdits(item);
    if (!item.rt) {
      this.restoreBackups(item);
    } else {
      if (!item.pp) return; // never allocated = nothing changed since the last sync
      this.flushPendingReads();
      this.copyInto(item.pp, item.rt);
      item.rtBlank = false;
      // The pixel version stays (see finishNavigatorEdit), so a save's copy taken meanwhile is dropped
      this.exportTileCache?.delete(item);
    }
    if (item.shown) this.onStageChange?.();
    this.finishNavigatorEdit(item, true);
  }

  private navigatorRT: RenderTexture | null = null;
  private splitRegionRT: RenderTexture | null = null;
  /**
   * Low-res composite proxies shared by the navigator and the New View panel, one cache per paper
   * mode: 'asIs' = the paper / checkerboard as the main view shows them, 'on' / 'off' = paper forced
   * on / everything under the layers left transparent. Consumers asking for the same mode share one
   * render (a smaller request is scaled down from the cached frame).
   */
  private navigatorSlots = new Map<NavigatorPaperMode, NavigatorSlot>();
  private navigatorLastTarget = new WeakMap<HTMLCanvasElement, string>();
  private navigatorResidentStrokeId: string | null = null;
  private navigatorLastReadAt = -Infinity;
  private navigatorRefreshPending = false;
  private navigatorTrailingTimer: ReturnType<typeof setTimeout> | null = null;
  private navigatorRevision = 0;
  /** Minimum proxy sizes asked for by open views (the largest one wins, see retainPreviewResolution) */
  private previewSideHolds = new Map<number, number>();
  private previewSideHoldSeq = 0;

  private navigatorSlot(mode: NavigatorPaperMode): NavigatorSlot {
    let slot = this.navigatorSlots.get(mode);
    if (!slot) {
      slot = { canvas: null, key: '', complete: false, buildEpoch: 0, buildKey: '' };
      this.navigatorSlots.set(mode, slot);
    }
    return slot;
  }

  private resetNavigatorSlots() {
    for (const slot of this.navigatorSlots.values()) {
      if (slot.canvas) slot.canvas.width = slot.canvas.height = 0;
      slot.canvas = null;
      slot.key = '';
      slot.complete = false;
      slot.buildEpoch++;
      slot.buildKey = '';
    }
  }

  /**
   * Keeps the shared preview proxy at least `maxSide` pixels on its long side while the returned
   * release function is not called (the New View panel needs more pixels than the navigator).
   */
  public retainPreviewResolution(maxSide: number): () => void {
    if (!Number.isFinite(maxSide) || maxSide < 1) return () => {};
    const id = ++this.previewSideHoldSeq;
    this.previewSideHolds.set(id, Math.round(maxSide));
    return () => { this.previewSideHolds.delete(id); };
  }

  private compositeRT: RenderTexture | null = null;
  private compositeScale = 1;
  private compositeUsed = 0;
  /** Temporary overlay sprite shown during "Apply Filter to New Layer" live preview */
  private filterOverlaySprite: Sprite | null = null;
  private filterUnderlay = new Set<Container>();
  private sparsePreviews = new Map<LayerItem, SparsePreview>();
  private sparseMaskSamples = new Map<LayerItem, { sprite: Sprite; target: RenderTexture; version: number }>();

  /** Asked for every live layer on each sync: the picture a video object shows right now (null = its stored pixels) */
  public vectorPictureFor: ((model: LayerModel, frame: number) => LayerPicture | null) | null = null;
  public pictureFor: ((model: LayerModel) => LayerPicture | null) | null = null;

  /** Shows `next` in place of the layer's pixels, which stay as they are for tools, files and rooms */
  private showPicture(item: LayerItem, next: LayerPicture | null) {
    if (!next) {
      if (item.picture) this.dropPicture(item);
      return;
    }
    if (!item.picture) {
      const sprite = new Sprite();
      sprite.label = TILE_LABEL;
      const hidden = new Container();
      for (const child of [...item.display.children]) {
        if (child === item.sprite || child.label === TILE_LABEL || child === this.sparsePreviews.get(item)?.sprite) hidden.addChild(child);
      }
      item.pixels = hidden;
      item.display.addChildAt(sprite, 0);
      item.picture = { sprite, drawn: new Map() };
    }
    const { sprite, drawn } = item.picture;
    let one = drawn.get(next.canvas);
    const { width, height } = next.canvas;
    if (one?.key === next.key && sprite.texture === one.texture && sprite.x === next.x && sprite.y === next.y) return;
    if (!one) {
      const source = new CanvasSource({ resource: next.canvas, autoGenerateMipmaps: true, scaleMode: 'linear' });
      source.style.magFilter = this.magFilter;
      one = { texture: new Texture({ source }), key: next.key };
    } else if (one.key !== next.key) {
      const { source } = one.texture;
      if (source.pixelWidth !== width || source.pixelHeight !== height) source.resize(width, height, 1);
      source.update();
      one.key = next.key;
    }
    drawn.delete(next.canvas);
    drawn.set(next.canvas, one);
    sprite.texture = one.texture;
    sprite.position.set(next.x, next.y);
    for (const [canvas, { texture }] of drawn) {
      if (drawn.size <= KEPT_PICTURES) break;
      drawn.delete(canvas);
      texture.destroy(true);
    }
    item.stackRevision++;
    if (item.shown) this.onStageChange?.();
  }

  private dropPicture(item: LayerItem) {
    const { picture, pixels } = item;
    if (!picture) return;
    item.picture = null;
    item.pixels = item.display;
    picture.sprite.destroy();
    for (const { texture } of picture.drawn.values()) texture.destroy(true);
    [...pixels.children].forEach((child, i) => item.display.addChildAt(child, i));
    pixels.destroy();
    item.stackRevision++;
    if (item.shown) this.onStageChange?.();
  }

  private maskSample(item: LayerItem): Sprite {
    if (item.picture) return item.picture.sprite;
    if (this.allowFullCanvasTextures) return item.sprite;
    return this.sparseMaskSamples.get(item)?.sprite ?? item.sprite;
  }

  private ensureGroupSample(entry: GroupView): GroupSample {
    if (!entry.sample) {
      const target = RenderTexture.create({ width: 1, height: 1, resolution: 1 });
      const sprite = new Sprite(target);
      sprite.renderable = false;
      this.layersContainer.addChild(sprite);
      entry.sample = { target, sprite, key: '' };
    }
    return entry.sample;
  }

  private dropGroupSample(entry: GroupView) {
    entry.sample?.sprite.destroy();
    entry.sample?.target.destroy(true);
    entry.sample = undefined;
  }

  private destroyGroupView(entry: GroupView) {
    entry.container.filters = null;
    entry.opacity.destroy();
    entry.screentoneFilter?.destroy();
    entry.screentoneFilter = null;
    entry.filterMaskFilters?.forEach((f) => f.destroy());
    entry.filterMaskFilters = undefined;
    entry.filterMaskKey = undefined;
    entry.effects?.destroy();
    entry.blend?.filter.destroy();
    for (const filter of entry.masks.values()) filter.destroy();
    this.dropGroupSample(entry);
    entry.container.destroy();
  }

  private withGroupSource<T>(id: string, draw: () => T, mode: 'reference' | 'silhouette' | 'adjustment' = 'reference'): T {
    const group = this.hierarchy.byId.get(id)!;
    const body = this.isolatedGroups.get(id);
    const ancestors = new Set([...this.hierarchy.ancestors(group)].map((layer) => layer.id));
    const restore: (() => void)[] = [];
    // Draw in canvas space so the mask sprites of clipped siblings retain their transforms.
    for (const [groupId, entry] of this.isolatedGroups) {
      const filters = entry.container.filters;
      if (filters?.length && (ancestors.has(groupId) || (mode === 'adjustment' && groupId === id))) {
        entry.container.filters = null;
        restore.push(() => { entry.container.filters = [...filters]; });
      } else if (mode === 'silhouette' && groupId === id && body?.blend && filters) {
        entry.container.filters = filters.filter((filter) => filter !== body.blend!.filter);
        restore.push(() => { entry.container.filters = [...filters]; });
      }
    }
    const members = new Set([...this.hierarchy.descendants(id)].map((layer) => layer.id));
    for (const [layerId, item] of this.layersMap) {
      if (members.has(layerId) || item.model.layerType === 'mask' || !item.display.renderable) continue;
      item.display.renderable = false;
      restore.push(() => { item.display.renderable = true; });
    }
    const overlay = this.filterOverlaySprite;
    if (overlay?.renderable) {
      overlay.renderable = false;
      restore.push(() => { overlay.renderable = true; });
    }
    try {
      return draw();
    } finally {
      for (const reset of restore.reverse()) reset();
    }
  }

  private refreshGroupSamples(rect?: Rect, scale = 1, force = false, only?: ReadonlySet<string>) {
    if (!this.groupSampleOrder.length) return;
    const region = rect ?? { x: 0, y: 0, w: this.canvasWidth, h: this.canvasHeight };
    if (!rect) {
      const side = this.deviceProfile.isConstrained ? 1024 : this.allowFullCanvasTextures ? this.maxTextureSize : 2048;
      scale = computeSafeTextureScale(region.w, region.h, Math.min(side, this.maxTextureSize), this.maxScopePixels).scale;
    }
    const width = Math.max(1, Math.round(region.w * scale));
    const height = Math.max(1, Math.round(region.h * scale));
    const transform = new Matrix().translate(-region.x, -region.y).scale(width / region.w, height / region.h);
    const view = rect ? 'offscreen' : this.lastViewGridKey;
    for (const id of this.groupSampleOrder) {
      const entry = this.isolatedGroups.get(id)!;
      if ((only && !only.has(id)) || !entry.container.visible || !this.structuralPins.has(id)) continue;
      const sample = entry.sample!;
      const key = force ? '' : `${view}:${region.x},${region.y},${width},${height}:${this.getGroupCompositeVersion(id, true)}`;
      if (!force && sample.key === key) continue;
      if (sample.target.width !== width || sample.target.height !== height) sample.target.resize(width, height);
      sample.sprite.position.set(region.x, region.y);
      sample.sprite.width = region.w;
      sample.sprite.height = region.h;
      this.withGroupSource(id, () => {
        this.renderer.render({ container: this.layersContainer, target: sample.target, clear: true, clearColor: [0, 0, 0, 0], transform });
      }, 'silhouette');
      sample.key = key;
    }
  }

  private refreshViewGroupSamples(force = false) {
    const bounds = this.viewBounds;
    if (!this.groupSampleOrder.length || !bounds) {
      this.refreshGroupSamples(undefined, 1, force);
      return;
    }
    const x = Math.floor(bounds.x0 / TS) * TS - TS;
    const y = Math.floor(bounds.y0 / TS) * TS - TS;
    const rect = this.clipCompositeRect({
      x, y, w: Math.ceil(bounds.x1 / TS) * TS + TS - x, h: Math.ceil(bounds.y1 / TS) * TS + TS - y,
    });
    if (rect.w === 0 || rect.h === 0) return;
    const { scale } = computeSafeTextureScale(rect.w, rect.h, this.maxTextureSize, this.maxScopePixels);
    this.refreshGroupSamples(rect, scale, force);
  }

  private dropSparseMaskSample(item: LayerItem) {
    const entry = this.sparseMaskSamples.get(item);
    if (!entry) return;
    this.sparseMaskSamples.delete(item);
    entry.sprite.destroy();
    entry.target.destroy(true);
  }

  private refreshSparseMaskSamples() {
    if (this.allowFullCanvasTextures) return;
    for (const item of this.sparseMaskSamples.keys()) {
      if (!this.structuralPins.has(item.model.id)) this.dropSparseMaskSample(item);
    }
    for (const id of this.structuralPins) {
      const item = this.layersMap.get(id);
      if (!item) continue;
      let entry = this.sparseMaskSamples.get(item);
      if (entry?.version === item.version) continue;
      if (!entry) {
        const side = this.deviceProfile.isConstrained ? 512 : 1024;
        const size = computeSafeTextureScale(this.canvasWidth, this.canvasHeight, Math.min(side, this.maxTextureSize));
        const target = RenderTexture.create({ width: size.width, height: size.height, resolution: 1 });
        const sprite = new Sprite(target);
        sprite.renderable = false;
        sprite.width = this.canvasWidth;
        sprite.height = this.canvasHeight;
        item.display.addChild(sprite);
        entry = { sprite, target, version: -1 };
        this.sparseMaskSamples.set(item, entry);
      }
      this.drawThumb(item, entry.target, entry.target.width, entry.target.height);
      entry.version = item.version;
    }
  }

  private dropSparsePreview(item: LayerItem) {
    const entry = this.sparsePreviews.get(item);
    if (!entry) return;
    this.sparsePreviews.delete(item);
    this.filterUnderlay.delete(entry.sprite);
    entry.sprite.destroy({ texture: true, textureSource: true });
    entry.canvas.width = entry.canvas.height = 0;
    item.stackRevision++;
  }

  /** Layers whose low-resolution tiles are being decoded */
  private sparseLoading = new Set<LayerItem>();
  /** Layers still waiting for their turn */
  private sparseWaiting = 0;

  /** Shrunk copies of stored tiles, so one that leaves the GPU is never blank for a moment */
  private tileSamples = new WeakMap<CpuTile, TileSample | null>();
  private sampleSize: { width: number; height: number } | null = null;
  private samplingForEviction = false;
  private releasingUnseen = false;
  /** Until then only what is on screen and next to it is loaded: memory was asked back */
  private loadAheadPausedUntil = 0;

  /**
   * A bounded fallback for visible tiles waiting for atlas space at low zoom. Tiles shrunk before are
   * placed at once; the rest is decoded off the main thread, and until it arrives the preview keeps
   * what it has. `placeOnly`: while tiles still stream in there is no need to decode them twice.
   */
  private refreshSparsePreviews(placeOnly = false) {
    // These fixed-origin previews would incorrectly project tiles outside the paper.
    if (this.infinite) return;
    const wanted: Array<{ item: LayerItem; tiles: HydrateTile[] }> = [];
    for (const item of this.layersMap.values()) {
      const cold = this.getColdPreviewTiles(item);
      if (!item.shown || item.adjust || item.model.layerType === 'mask' || !cold?.size) {
        this.dropSparsePreview(item);
        continue;
      }
      const entry = this.sparsePreviews.get(item);
      if (!entry || entry.version !== item.version || cold.size > entry.tiles.size) {
        const missing = this.placeKnownSamples(item, entry, cold);
        if (missing.length && !this.sparseLoading.has(item)) wanted.push({ item, tiles: missing });
      }
      const placed = this.sparsePreviews.get(item);
      if (placed?.dirty) {
        placed.sprite.texture.source.update();
        item.stackRevision++;
        placed.dirty = false;
      }
    }
    this.sparseWaiting = placeOnly ? 0 : Math.max(0, wanted.length - SPARSE_LOADS_AT_ONCE);
    if (placeOnly || !wanted.length) return;
    // Top layers first: they cover what is under them
    wanted.sort((a, b) => b.item.display.zIndex - a.item.display.zIndex);
    for (const { item, tiles } of wanted) {
      if (this.sparseLoading.size >= SPARSE_LOADS_AT_ONCE) break;
      this.loadSparsePreview(item, tiles);
    }
  }

  /** Brings the layer's preview in line with its stored tiles; returns the ones not shrunk yet */
  private placeKnownSamples(item: LayerItem, entry: SparsePreview | undefined, cold: Map<string, CpuTile>): HydrateTile[] {
    if (entry) {
      entry.version = item.version;
      for (const [key, cpu] of entry.tiles) {
        if (cold.get(key) === cpu) continue;
        const [col, row] = key.split('_').map(Number);
        this.clearTilePreview(entry, col, row, cpu.w, cpu.h);
        entry.tiles.delete(key);
        entry.dirty = true;
      }
    }
    const missing: HydrateTile[] = [];
    const known: HydrateTile[] = [];
    for (const [key, cpu] of cold) {
      if (entry?.tiles.has(key)) continue;
      const [col, row] = key.split('_').map(Number);
      (this.tileSamples.has(cpu) ? known : missing).push({ item, key, cpu, col, row });
    }
    if (known.length) this.placeSparseSamples(item, known);
    return missing;
  }

  private isLoadingSparsePreviews(): boolean {
    return this.sparseLoading.size > 0 || (this.sparseWaiting > 0 && !this.isHydrating());
  }

  /** The layer's low-resolution preview, when every stored tile is in it */
  private completeSparsePreview(item: LayerItem): SparsePreview | null {
    const entry = this.sparsePreviews.get(item);
    return entry && entry.version === item.version && entry.tiles.size === this.getColdPreviewTiles(item).size ? entry : null;
  }

  /** As sharp as the memory set aside for these previews allows with this many layers */
  private sparsePreviewSize() {
    let shown = 1;
    for (const item of this.layersMap.values()) if (item.shown && !item.adjust) shown++;
    const pixels = (this.deviceProfile.isConstrained ? 32 : 160) * 1048576 / 4 / shown;
    const longest = Math.max(this.canvasWidth, this.canvasHeight);
    const side = Math.sqrt(pixels * longest / Math.min(this.canvasWidth, this.canvasHeight));
    return computeSafeTextureScale(this.canvasWidth, this.canvasHeight, Math.min(this.maxTextureSize, Math.max(384, Math.min(1024, Math.floor(side)))));
  }

  /** The layout every preview shares, so a tile's shrunk copy fits whenever it is needed */
  private sparseView(): TileSampleView {
    if (!this.sampleSize) this.sampleSize = this.sparsePreviewSize();
    return this.thumbnailService.sampleView(this.sampleSize.width, this.sampleSize.height);
  }

  /** Shrinks stored tiles and remembers the result; false if the canvas changed meanwhile */
  private async sampleStoredTiles(tiles: HydrateTile[]): Promise<boolean> {
    const view = this.sparseView();
    const cpus = tiles.map(({ cpu }) => cpu);
    if (cpus.some(isSwappedColdTile)) await this.sandwichCache.getColdTileSwap().restoreTiles(cpus);
    if (this.hasWideTiles) {
      for (const { cpu, col, row } of tiles) {
        const raw = decodeTile(cpu, SCRATCH);
        if (raw) this.rememberSample(col, row, cpu, raw);
      }
      return true;
    }
    const samples = await sampleTiles(tiles.map(({ cpu, col, row }) => ({ ...cpu, col, row })), view, true);
    if (this.destroyed || this.isContextLost() || view.canvasWidth !== this.canvasWidth || view.canvasHeight !== this.canvasHeight) return false;
    cpus.forEach((cpu, i) => this.tileSamples.set(cpu, samples[i]));
    return true;
  }

  private rememberSample(col: number, row: number, cpu: CpuTile, raw: Uint8Array) {
    this.tileSamples.set(cpu, sampleTile(this.sparseView(), { col, row, w: cpu.w, h: cpu.h }, previewPixels(raw, cpu.w, cpu.h)));
  }

  private loadSparsePreview(item: LayerItem, tiles: HydrateTile[]) {
    if (!hasCommitWorkers()) {
      for (const { cpu, col, row } of tiles) {
        const raw = decodeTile(cpu, SCRATCH);
        if (raw) this.rememberSample(col, row, cpu, raw);
        else this.tileSamples.set(cpu, null);
      }
      this.placeSparseSamples(item, tiles);
      return;
    }
    this.sparseLoading.add(item);
    void this.sampleStoredTiles(tiles)
      .then((ok) => {
        if (ok && !item.destroyed && this.layersMap.get(item.model.id) === item) this.placeSparseSamples(item, tiles);
      })
      .catch((error) => console.warn('[LayerManager] Low-resolution preview failed:', error))
      .finally(() => {
        this.sparseLoading.delete(item);
        if (!this.destroyed) this.onStageChange?.();
      });
  }

  private placeSparseSamples(item: LayerItem, tiles: HydrateTile[]) {
    const cold = this.getColdPreviewTiles(item);
    if (!item.shown || !cold.size) return;
    let entry = this.sparsePreviews.get(item);
    if (!entry) {
      const { width, height } = this.sparseView();
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      const sprite = new Sprite(new Texture({ source: new CanvasSource({ resource: canvas }) }));
      sprite.width = this.canvasWidth;
      sprite.height = this.canvasHeight;
      item.pixels.addChildAt(sprite, 0);
      entry = { sprite, canvas, ctx, version: item.version, tiles: new Map(), dirty: false };
      this.sparsePreviews.set(item, entry);
      item.stackRevision++;
    }
    for (const { key, cpu } of tiles) {
      // Warmed up, repainted or gone while it was decoding
      if (cold.get(key) !== cpu) continue;
      entry.tiles.set(key, cpu);
      const sample = this.tileSamples.get(cpu);
      if (!sample) continue;
      const image = entry.ctx.createImageData(sample.width, sample.height);
      image.data.set(sample.px);
      entry.ctx.putImageData(image, sample.left, sample.top);
      entry.dirty = true;
    }
  }

  /** Shrinks tiles about to leave the GPU, then gives them back */
  private sampleBeforeEviction(tiles: HydrateTile[], excess: number) {
    if (this.samplingForEviction || !tiles.length) return;
    this.samplingForEviction = true;
    void this.sampleStoredTiles(tiles)
      .catch((error) => {
        console.warn('[LayerManager] Low-resolution copies failed:', error);
        // Free the memory anyway: the preview catches up later
        for (const { cpu } of tiles) this.tileSamples.set(cpu, this.tileSamples.get(cpu) ?? null);
      })
      .finally(() => {
        this.samplingForEviction = false;
        if (this.destroyed || this.isContextLost()) return;
        // Over the limit this goes on until enough is given back; otherwise it was making room for these
        if (!this.enforceTileLruBudgetNow(false) && !this.evictingOffscreen) this.evictOffscreenGpuTiles(excess);
        if (this.hasHydrateBudget()) this.scheduleHydrate();
        this.onStageChange?.();
      });
  }

  /** The sprite showing an overlay filter preview (for the before | after split), if any */
  public getFilterOverlaySprite(): Sprite | null {
    return this.filterOverlaySprite && !this.filterOverlaySprite.destroyed ? this.filterOverlaySprite : null;
  }

  public setFilterOverlay(texture: RenderTexture | null, zIndex = 1e6, replaceLayerId?: string) {
    if (this.isContextLost()) return;
    this.deactivateStackCache();
    this.setFilterUnderlayVisible(true);
    if (!texture) {
      if (this.filterOverlaySprite) {
        this.filterOverlaySprite.parent?.removeChild(this.filterOverlaySprite);
        this.filterOverlaySprite.destroy();
        this.filterOverlaySprite = null;
        this.filterOverlayLayerId = undefined;
        this.onStageChange?.();
      }
      return;
    }
    if (!this.filterOverlaySprite) {
      this.filterOverlaySprite = new Sprite(texture);
      this.layersContainer.addChild(this.filterOverlaySprite);
    } else if (this.filterOverlaySprite.texture !== texture) {
      this.filterOverlaySprite.texture = texture;
    }
    this.filterOverlayLayerId = replaceLayerId;
    const parent = (replaceLayerId && this.layersMap.get(replaceLayerId)?.display) || this.layersContainer;
    if (this.filterOverlaySprite.parent !== parent) parent.addChild(this.filterOverlaySprite);
    this.filterOverlaySprite.visible = true;
    this.filterOverlaySprite.zIndex = zIndex;
    this.filterOverlaySprite.width = this.canvasWidth;
    this.filterOverlaySprite.height = this.canvasHeight;
    this.setFilterUnderlayVisible(false);
    this.layersContainer.sortChildren();
    this.onStageChange?.();
  }

  private filterOverlayLayerId?: string;

  /** Layers drawn moved in place while a free transform is open (see setTransformPreview) */
  private transformPreview: ReadonlyMap<string, Matrix> | null = null;

  /** Whether these layers can be previewed by moving their displays (no animated transform, not adjustments) */
  public canPreviewTransformInPlace(ids: readonly string[]): boolean {
    return ids.every((id) => {
      const item = this.layersMap.get(id);
      return Boolean(item && !item.adjust && !item.hasAnimatedTransform);
    });
  }

  /**
   * Free-transform preview: each layer is drawn through its matrix where it is in the stack, so
   * stacking, clipping, masks and blending show as they will after the transform. Their pixels are
   * untouched; null puts them back.
   */
  public setTransformPreview(places: ReadonlyMap<string, Matrix> | null) {
    if (this.destroyed) return;
    const next = new Map([...(places ?? [])].map(([id, matrix]) => [id, matrix.clone()]));
    for (const id of this.transformPreview?.keys() ?? []) {
      const item = this.layersMap.get(id);
      if (!item || next.has(id) || item.hasAnimatedTransform) continue;
      item.display.position.set(0, 0);
      item.display.scale.set(1, 1);
      item.display.rotation = 0;
      item.display.skew.set(0, 0);
      item.stackRevision++;
    }
    this.transformPreview = next.size ? next : null;
    for (const [id, matrix] of next) {
      const item = this.layersMap.get(id);
      if (!item || item.hasAnimatedTransform) continue;
      item.display.setFromMatrix(matrix);
      item.stackRevision++;
    }
    this.deactivateStackCache();
    this.onStageChange?.();
  }

  private setFilterUnderlayVisible(visible: boolean) {
    if (visible) {
      for (const child of this.filterUnderlay) if (!child.destroyed) child.renderable = true;
      this.filterUnderlay.clear();
      return;
    }
    const item = this.filterOverlayLayerId ? this.layersMap.get(this.filterOverlayLayerId) : undefined;
    if(!item && this.filterOverlayLayerId && this.isGroup(this.filterOverlayLayerId)) {
      for(const l of this.hierarchy.descendants(this.filterOverlayLayerId)) {
        const display=this.layersMap.get(l.id)?.display;
        if(display?.renderable && l.layerType!=='mask') {
          display.renderable=false;
          this.filterUnderlay.add(display);
        }
      }
    }
    if (!item) return;
    for (const child of item.display.children) {
      if (!child.renderable || (child !== item.sprite && child.label !== TILE_LABEL &&
          child !== this.sparsePreviews.get(item)?.sprite)) continue;
      child.renderable = false;
      this.filterUnderlay.add(child);
    }
  }

  // ── RAM Proxy (播放預快取) ─────────────────────────────────────────────────────────────────────

  public getPlaybackProxyContextKey(): string {
    return this.animCel.buildPlaybackProxyContextKey({
      canvasWidth: this.canvasWidth,
      canvasHeight: this.canvasHeight,
      lastBgColor: this.lastBgColor,
      paperVisible: this.paperVisible,
      localLayerColors: this.localLayerColors,
      layerEffectsPreviewIds: this.layerEffectsPreviews.keys(),
    });
  }

  public renderPlaybackProxy(width: number, height: number, paperVisible = this.paperVisible): RenderTexture | null {
    if (this.destroyed || this.isContextLost()) return null;
    return this.animCel.renderPlaybackProxy({
      width,
      height,
      maxTextureSize: this.maxTextureSize,
      canvasWidth: this.canvasWidth,
      canvasHeight: this.canvasHeight,
      paperVisible,
      updateAdjustmentScopes: (force) => {
        this.updateAdjustmentScopes(force);
      },
      renderCompositeChunk: (rt, rect, includePaper) => {
        this.renderCompositeChunk(rt, rect, includePaper);
      },
    });
  }

  /** Extracts compact RGBA bytes from a playback proxy RenderTexture before disposal (for disk spill). */
  public extractPlaybackProxyPixels(
    rt: RenderTexture,
  ): { width: number; height: number; rgba: Uint8Array } | null {
    if (this.destroyed || this.isContextLost() || rt.destroyed) return null;
    try {
      const res = this.renderer.extract.pixels({ target: rt });
      const w = Math.max(1, Math.round(rt.width));
      const h = Math.max(1, Math.round(rt.height));
      const raw = res.pixels instanceof Uint8Array
        ? res.pixels
        : new Uint8Array(res.pixels.buffer, res.pixels.byteOffset, res.pixels.byteLength);
      if (raw.byteLength !== w * h * 4) return null;
      return { width: w, height: h, rgba: raw.slice() };
    } catch {
      return null;
    }
  }

  /** Restores a compressed RGBA frame from disk back into a GPU RenderTexture. */
  public createPlaybackProxyFromPixels(
    width: number,
    height: number,
    rgba: Uint8Array,
  ): RenderTexture | null {
    if (this.destroyed || this.isContextLost()) return null;
    const w = Math.max(1, Math.min(this.maxTextureSize, Math.round(width)));
    const h = Math.max(1, Math.min(this.maxTextureSize, Math.round(height)));
    if (rgba.byteLength !== w * h * 4) return null;
    try {
      const tex = Texture.from({
        resource: rgba.slice(),
        width: w,
        height: h,
        format: 'rgba8unorm',
        alphaMode: 'premultiplied-alpha',
      });
      const rt = RenderTexture.create({ width: w, height: h, resolution: 1 });
      const sprite = new Sprite(tex);
      this.renderer.render({ container: sprite, target: rt, clear: true });
      sprite.destroy();
      tex.destroy(true);
      return rt;
    } catch {
      return null;
    }
  }

  public setPlaybackProxy(texture: Texture | null) {
    if (this.destroyed) return;
    this.animCel.setPlaybackProxy({
      texture,
      canvasWidth: this.canvasWidth,
      canvasHeight: this.canvasHeight,
      rootContainer: this.rootContainer,
      layersContainer: this.layersContainer,
      onStageChange: this.onStageChange,
    });
  }

  public releasePlaybackProxyTexture(texture: Texture) {
    this.animCel.releasePlaybackProxyTexture(texture, this.onStageChange);
  }

  public isPlaybackProxyShown(): boolean {
    return this.animCel.isPlaybackProxyShown();
  }

  public presentPlaybackProxy(): (() => void) | null {
    return this.animCel.presentPlaybackProxy({
      layersContainer: this.layersContainer,
      backgroundGraphic: this.backgroundGraphic,
      paperVisible: this.paperVisible,
    });
  }

  /** Lightweight fingerprint of all visible layers' pixel versions & display props, for filter source caching */
  public getVisibleCompositeVersion(): string {
    const prefix = `${this.canvasWidth}x${this.canvasHeight}:${this.lastBgColor}:${this.paperVisible}:${this.stackFilterRevision}`;
    return getVisibleCompositeVersion(prefix, this.layersMap.values(), this.isolatedGroups, this.hierarchy.byId);
  }

  public isGroup(layerId: string): boolean {
    return isGroup(this.hierarchy.byId, layerId);
  }

  public isGroupEmpty(groupId: string): boolean {
    return isGroupEmpty(this.hierarchy.visibleGroupLayers(groupId), (id) => this.occupiedTiles(id));
  }

  private groupDependencies(group: LayerModel): ReadonlySet<string> {
    const cached = this.groupDependencyCache.get(group.id);
    if (cached) return cached;
    const ids = groupDependencies(group, this.hierarchy, this.activeMasks);
    this.groupDependencyCache.set(group.id, ids);
    return ids;
  }

  public getGroupCompositeVersion(groupId: string, includeResidency = false): string {
    const group = this.hierarchy.byId.get(groupId);
    if (group?.layerType !== 'group') return '';
    const ids = this.groupDependencies(group);
    return getGroupCompositeVersion(groupId, this.stackFilterRevision, ids, this.layersMap, includeResidency);
  }

  private parseCssColorRgba(color: string): [number, number, number, number] {
    return parseCssColorRgba(color);
  }

  /**
   * Reads all visible layers composited into a single premultiplied RGBA Uint8Array, without
   * creating redundant full-size 2D canvas copies when WebGL PBO readback is available.
   */
  public async readVisibleCompositeAsync(includeBackground = false, releaseCompositeAfter = false): Promise<Uint8Array> {
    if (this.isContextLost()) return new Uint8Array(0);
    const canReadWhole = this.allowFullCanvasTextures && !this.isolatedGroups.size && this.reader &&
      [...this.layersMap.values()].reduce((total, item) =>
        total + (item.shown || item.model.layerType === 'mask' ? item.coldTiles.size : 0), 0) <= FULL_COMPOSITE_COLD_LIMIT;
    const rect = { x: 0, y: 0, w: this.canvasWidth, h: this.canvasHeight };
    if (!canReadWhole) {
      const [pixels] = await this.readCompositeRegionsAsync([rect], includeBackground);
      return pixels;
    }
    this.updateAdjustmentScopes(true);
    const rt = this.ensureComposite();
    const overlay = this.filterOverlaySprite;
    const overlayVisible = overlay?.visible ?? false;
    if (overlay) overlay.visible = false;
    this.pendingReadCount++;
    try {
      const clearColor = includeBackground ? this.parseCssColorRgba(this.lastBgColor) : [0, 0, 0, 0];
      this.withAllTilesVisible(() => {
        this.renderer.render({ container: this.layersContainer, target: rt, clear: true, clearColor });
      }, true);
      const [pixels] = await this.reader!(rt, [rect]);
      return previewPixels(pixels, rect.w, rect.h);
    } finally {
      if (overlay) overlay.visible = overlayVisible;
      this.pendingReadCount = Math.max(0, this.pendingReadCount - 1);
      if (releaseCompositeAfter && this.compositeRT === rt) {
        rt.destroy(true);
        this.compositeRT = null;
      }
    }
  }

  private ensureComposite(): RenderTexture {
    const { width: w, height: h, scale } = this.allowFullCanvasTextures
      ? { width: this.canvasWidth, height: this.canvasHeight, scale: 1 }
      : computeSafeTextureScale(this.canvasWidth, this.canvasHeight, this.maxTextureSize, this.maxScopePixels);
    this.compositeScale = scale;
    this.compositeUsed = performance.now();
    if (!this.compositeRT || this.compositeRT.width !== w || this.compositeRT.height !== h) {
      this.compositeRT?.destroy(true);
      this.compositeRT = RenderTexture.create({ format: this.layerFormat, width: w, height: h, resolution: 1 });
    }
    return this.compositeRT;
  }

  /**
   * All visible layers composited into one canvas-sized texture, for flood fill / color picking
   * (freed when idle). Live previews are not part of it.
   */
  public getCompositeTexture(includeBackground = false): RenderTexture {
    if (this.isContextLost()) return this.inactiveTexture();
    this.updateAdjustmentScopes(true); // whole-canvas scope composites for adjustment layers
    const target = this.ensureComposite();
    if (this.infinite || this.compositeScale < 1 || this.isolatedGroups.size) {
      this.renderCompositeChunk(target, { x: 0, y: 0, w: this.canvasWidth, h: this.canvasHeight }, includeBackground);
      return target;
    }
    const previewVisible = this.previewContainer.visible;
    const overlayVisible = this.filterOverlaySprite?.visible ?? false;
    this.previewContainer.visible = false;
    if (this.filterOverlaySprite) this.filterOverlaySprite.visible = false;
    let totalCold = 0;
    for (const item of this.layersMap.values()) if (item.shown) totalCold += item.coldTiles.size;
    try {
      if (totalCold > FULL_COMPOSITE_COLD_LIMIT && !this.adjustmentOrder.length && !this.isolatedGroups.size) {
        this.withAllTilesVisible(() => this.renderLargeComposite(target, includeBackground));
      } else {
        this.withAllTilesVisible(() => {
          this.renderer.render({
            container: includeBackground ? this.rootContainer : this.layersContainer,
            target,
            clear: true,
            clearColor: [0, 0, 0, 0],
          });
        }, true);
      }
    } finally {
      this.previewContainer.visible = previewVisible;
      if (this.filterOverlaySprite) this.filterOverlaySprite.visible = overlayVisible;
    }
    return target;
  }

  private clipCompositeRect({ x, y, w, h }: Rect): Rect {
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return { x: 0, y: 0, w: 0, h: 0 };
    const left = Math.max(this.minPixel, Math.min(this.worldRight, Math.floor(x)));
    const top = Math.max(this.minPixel, Math.min(this.worldBottom, Math.floor(y)));
    return { x: left, y: top, w: Math.max(0, Math.min(this.worldRight, Math.ceil(x + w)) - left),
      h: Math.max(0, Math.min(this.worldBottom, Math.ceil(y + h)) - top) };
  }

  private *compositeChunks(rect: Rect, side = Math.min(2048, this.maxTextureSize)): Generator<Rect, void> {
    for (let y = rect.y; y < rect.y + rect.h; y += side) {
      for (let x = rect.x; x < rect.x + rect.w; x += side) {
        yield { x, y, w: Math.min(side, rect.x + rect.w - x), h: Math.min(side, rect.y + rect.h - y) };
      }
    }
  }

  /** Temporarily sample the loaded tiles at the same resolution as an offscreen composite. */
  private sampleSparseMaskRegion(item: LayerItem, rect: Rect, width: number, height: number): () => void {
    const sample = this.sparseMaskSamples.get(item)!;
    const { sprite } = sample;
    const texture = sprite.texture;
    const size = { width: sprite.width, height: sprite.height };
    const target = RenderTexture.create({ width, height, resolution: 1 });
    const holder = new Container();
    item.display.updateLocalTransform();
    holder.setFromMatrix(item.display.localTransform);
    try {
      for (const child of item.display.children) {
        if (!(child instanceof Sprite) || !child.visible || (child !== item.sprite && child.label !== TILE_LABEL)) continue;
        if (child.texture === Texture.EMPTY) continue;
        const tile = new Sprite(child.texture);
        child.updateLocalTransform();
        tile.setFromMatrix(child.localTransform);
        holder.addChild(tile);
      }
      const transform = new Matrix().translate(-rect.x, -rect.y).scale(width / rect.w, height / rect.h);
      // Keep the layer transform on a child since render() supplies the root transform.
      const root = new Container();
      root.addChild(holder);
      try {
        this.renderer.render({ container: root, target, clear: true, clearColor: [0, 0, 0, 0], transform });
      } finally {
        root.destroy({ children: true });
      }
    } catch (error) {
      if (!holder.destroyed) holder.destroy({ children: true });
      target.destroy(true);
      throw error;
    }
    this.layersContainer.addChild(sprite);
    sprite.texture = target;
    sprite.position.set(rect.x, rect.y);
    sprite.width = rect.w;
    sprite.height = rect.h;
    return () => {
      sprite.texture = texture;
      sprite.position.set(0, 0);
      sprite.width = size.width;
      sprite.height = size.height;
      item.display.addChild(sprite);
      target.destroy(true);
    };
  }

  private renderCompositeChunk(target: RenderTexture, rect: Rect, includeBackground: boolean, groupId?: string, refreshGroups = true,
    draw?: (render: () => void) => void) {
    if (this.infinite && refreshGroups && this.adjustmentOrder.length) this.updateAdjustmentScopes(true, rect);
    // Screen-space effects need adjoining pixels when a full-resolution read crosses chunk edges.
    const effects = (model: LayerModel) => computeLayerEffectsPadding(this.effectsOf(model)) + filterMasksReach(model.meta?.filterMasks);
    let padding = 0;
    if ((draw || this.isolatedGroups.size) && target.width === rect.w && target.height === rect.h) {
      for (const layer of this.hierarchy.byId.values()) {
        let total = effects(layer);
        for (const ancestor of this.hierarchy.ancestors(layer)) total += effects(ancestor);
        padding = Math.max(padding, total);
      }
      padding = Math.max(0, Math.min(Math.ceil(padding), Math.floor((this.maxTextureSize - Math.max(rect.w, rect.h)) / 2)));
    }
    const expanded = this.clipCompositeRect({
      x: rect.x - padding, y: rect.y - padding, w: rect.w + 2 * padding, h: rect.h + 2 * padding,
    });
    if (expanded.w === rect.w && expanded.h === rect.h) {
      this.renderCompositeRegion(target, rect, includeBackground, groupId, refreshGroups, draw);
      return;
    }
    const padded = RenderTexture.create({ format: this.layerFormat, width: expanded.w, height: expanded.h, resolution: 1 });
    const holder = new Container();
    const sprite = new Sprite(padded);
    holder.addChild(sprite);
    sprite.position.set(expanded.x - rect.x, expanded.y - rect.y);
    try {
      this.renderCompositeRegion(padded, expanded, includeBackground, groupId, refreshGroups, draw);
      this.renderer.render({ container: holder, target, clear: true, clearColor: [0, 0, 0, 0] });
    } finally {
      holder.destroy({ children: true });
      padded.destroy(true);
    }
  }

  private renderCompositeRegion(target: RenderTexture, rect: Rect, includeBackground: boolean, groupId: string | undefined, refreshGroups: boolean,
    draw?: (render: () => void) => void) {
    if (groupId && !this.isGroup(groupId)) {
      this.clearTexture(target);
      return;
    }
    this.deactivateStackCache();
    this.refreshSparseMaskSamples();
    const clearColor = includeBackground ? this.parseCssColorRgba(this.lastBgColor) : [0, 0, 0, 0];
    const transform = new Matrix().translate(-rect.x, -rect.y).scale(target.width / rect.w, target.height / rect.h);
    const overlay = this.filterOverlaySprite;
    const overlayVisible = overlay?.visible ?? false;
    if (overlayVisible) {
      overlay!.visible = false;
      this.setFilterUnderlayVisible(true);
    }
    const dependencies = groupId ? this.groupDependencies(this.hierarchy.byId.get(groupId)!) : undefined;
    const items = dependencies
      ? [...dependencies].flatMap((id) => {
        const item = this.layersMap.get(id);
        return item ? [item] : [];
      })
      : [...this.layersMap.values()];
    const proxies = [...this.sparsePreviews.values()].filter(({ sprite }) => sprite.visible);
    for (const { sprite } of proxies) sprite.visible = false;
    const layers = items.filter((item) => item.shown && item.display.renderable);
    const masks = items.filter((item) => item.model.layerType === 'mask');
    const render = (clear: boolean) => this.renderer.render({ container: this.layersContainer, target, clear, clearColor, transform });
    const temporary: Array<() => void> = [];
    const load = (item: LayerItem) => {
      if (item.picture) return () => {};
      item.display.updateLocalTransform();
      const affine = item.display.localTransform;
      const inverse = affine.clone().invert();
      const corners = [inverse.apply({ x: rect.x, y: rect.y }), inverse.apply({ x: rect.x + rect.w, y: rect.y }),
        inverse.apply({ x: rect.x, y: rect.y + rect.h }), inverse.apply({ x: rect.x + rect.w, y: rect.y + rect.h })];
      const pad = Math.max(TS, ...(item.display.filters ?? []).map((filter) => Math.ceil(filter.padding)));
      const left = Math.max(this.minTile, Math.floor((Math.min(...corners.map((p) => p.x)) - pad) / TS));
      const top = Math.max(this.minTile, Math.floor((Math.min(...corners.map((p) => p.y)) - pad) / TS));
      const right = Math.min(this.maxCol, Math.floor((Math.max(...corners.map((p) => p.x)) + pad) / TS));
      const bottom = Math.min(this.maxRow, Math.floor((Math.max(...corners.map((p) => p.y)) + pad) / TS));
      const cold = item.gpu ? item.coldTiles : item.cpu ?? item.coldTiles;
      const start = temporary.length;
      if (target.source.pixelWidth < rect.w && rect.x === 0 && rect.y === 0 && rect.w === this.canvasWidth && rect.h === this.canvasHeight && cold.size > 64) {
        const canvas = this.rasterizeCpuTilesToCanvas(cold, target.source.pixelWidth, target.source.pixelHeight);
        if (canvas) {
          const texture = new Texture({ source: new CanvasSource({ resource: canvas }) });
          const sprite = new Sprite(texture);
          sprite.width = rect.w;
          sprite.height = rect.h;
          sprite.renderable = item.model.layerType !== 'mask';
          item.display.addChildAt(sprite, 0);
          temporary.push(() => { sprite.destroy(); texture.destroy(true); canvas.width = canvas.height = 0; });
          for (const tile of item.gpu?.values() ?? []) {
            if (tile.sprite.visible) continue;
            tile.sprite.visible = true;
            temporary.push(() => { tile.sprite.visible = false; });
          }
          return () => { while (temporary.length > start) temporary.pop()!(); };
        }
      }
      if (left <= right && top <= bottom) {
        // A zoomed-out overview can span millions of empty cells.
        const sparse = this.infinite && (right - left + 1) * (bottom - top + 1) > 4096;
        const loadCell = (col: number, row: number) => {
          const key = keyOf(col, row);
          const tile = item.gpu?.get(key);
          if (tile) {
            if (!tile.sprite.visible) {
              tile.sprite.visible = true;
              temporary.push(() => { tile.sprite.visible = false; });
            }
            return;
          }
          const cpu = cold.get(key);
          if (!cpu) return;
          if (isSwappedColdTile(cpu)) throw new Error('圖塊尚未載入記憶體，請載入後再匯出。');
          const raw = decodeTile(cpu, SCRATCH);
          if (!raw || isEmpty(raw)) return;
          const slot = this.atlas.alloc();
          if (!slot) throw new RangeError('圖塊顯示記憶體不足，請縮小輸出範圍。');
          this.atlas.writePixels(slot, raw, 0, 0, cpu.w, cpu.h);
          const sprite = new Sprite(this.atlas.view(slot, cpu.w, cpu.h));
          sprite.label = TILE_LABEL;
          sprite.position.set(col * TS, row * TS);
          sprite.renderable = item.model.layerType !== 'mask';
          item.display.addChild(sprite);
          temporary.push(() => {
            sprite.texture.destroy(false);
            sprite.destroy();
            this.atlas.free(slot);
          });
        };
        if (sparse) {
          for (const { col, row } of this.occupiedTiles(item.model.id) ?? []) {
            if (col >= left && col <= right && row >= top && row <= bottom) loadCell(col, row);
          }
        } else {
          for (let row = top; row <= bottom; row++) for (let col = left; col <= right; col++) loadCell(col, row);
        }
      }
      return () => { while (temporary.length > start) temporary.pop()!(); };
    };
    try {
      // Normal layers can stream over the same framebuffer without keeping every cold tile uploaded.
      if (!draw && !groupId && !this.isolatedGroups.size && layers.every((item) => !item.adjust && !item.maskFilters?.size &&
          !item.display.filters?.length && item.display.blendMode === 'normal')) {
        for (const item of layers) item.display.renderable = false;
        render(true);
        for (const item of layers.sort((a, b) => a.display.zIndex - b.display.zIndex)) {
          item.display.renderable = true;
          const unload = load(item);
          try { render(false); } finally { unload(); item.display.renderable = false; }
        }
      } else {
        for (const item of [...layers, ...masks]) load(item);
        if (!this.allowFullCanvasTextures && (target.width >= rect.w || groupId)) {
          for (const item of [...layers, ...masks]) {
            if (this.sparseMaskSamples.has(item)) {
              temporary.push(this.sampleSparseMaskRegion(item, rect, target.width, target.height));
            }
          }
        }
        if (refreshGroups) this.refreshGroupSamples(rect, target.width / rect.w, true, dependencies);
        if (draw) draw(() => render(true));
        else if (groupId) this.withGroupSource(groupId, () => render(true));
        else render(true);
      }
    } finally {
      while (temporary.length) temporary.pop()!();
      for (const item of layers) item.display.renderable = true;
      for (const { sprite } of proxies) sprite.visible = true;
      if (overlayVisible) {
        overlay!.visible = true;
        this.setFilterUnderlayVisible(false);
      }
    }
  }

  public async readLayerMergeTiles(
    plan: Extract<LayerMergePlan, { kind: 'flatten' }>,
    allCoords: readonly TileCoord[],
    preserveTargetGroupBlend = false,
  ): Promise<TileData[] | null> {
    const anchor = this.hierarchy.byId.get(plan.anchorId);
    if (!anchor || (anchor.parentId ?? null) !== plan.parentId || this.isContextLost()) return null;
    if ([...plan.removedIds].some((id) => !this.hierarchy.byId.has(id))) return null;
    if (plan.parentId && resolveEffectiveLayerColor(plan.parentId, this.hierarchy.byId, this.localLayerColors).config) return null;
    const ancestors = [...this.hierarchy.ancestors(anchor)];
    let opacity = 1;
    const scope = ancestors.find((ancestor) => this.isolatedGroups.has(ancestor.id));
    for (const ancestor of ancestors) {
      if (ancestor === scope) break;
      // A pass-through mask would be applied a second time to the replacement raster.
      if (this.activeMasks.has(ancestor.id)) return null;
      opacity *= Math.max(0, Math.min(1, ancestor.opacity));
    }

    const ordered = [...this.hierarchy.descendants(scope?.id ?? null)];
    const cutoff = ordered.indexOf(anchor) + 1 + [...this.hierarchy.descendants(anchor.id)].length;
    const through = new Set(ordered.slice(0, cutoff).map(({ id }) => id));
    const remaining = new Set([...through].filter((id) => !plan.removedIds.has(id)));
    const outer = new Set(ancestors.map(({ id }) => id));
    const withCut = (allowed: ReadonlySet<string>, stripTargetGroupBlend = false) => (render: () => void) => {
      const hidden: Container[] = [];
      const filters: Array<[Container, NonNullable<Container['filters']>]> = [];
      const hide = (display: Container) => {
        if (display.renderable) {
          display.renderable = false;
          hidden.push(display);
        }
      };
      try {
        for (const [id, item] of this.layersMap) {
          if (!allowed.has(id) && item.model.layerType !== 'mask') hide(item.display);
        }
        for (const [id, entry] of this.isolatedGroups) {
          const { container } = entry;
          if (outer.has(id)) {
            const previous = container.filters;
            if (previous?.length) {
              filters.push([container, previous]);
              container.filters = null;
            }
          } else if (stripTargetGroupBlend && id === plan.target.id && entry.blend) {
            const previous = container.filters;
            if (previous?.length) {
              filters.push([container, previous]);
              const withoutBlend = previous.filter((f) => f !== entry.blend!.filter);
              container.filters = withoutBlend.length ? withoutBlend : null;
            }
          } else if (!allowed.has(id)) hide(container);
        }
        render();
      } finally {
        for (const display of hidden) display.renderable = true;
        for (const [container, previous] of filters) container.filters = [...previous];
      }
    };
    const originalCut = withCut(through);
    const backdropCut = withCut(remaining);
    const ownCut = withCut(plan.removedIds, preserveTargetGroupBlend);
    const selectedCut = plan.normalRun ? ownCut : undefined;
    const hasBackdrop = [...remaining].some((id) => this.layersMap.get(id)?.shown);
    const usePaper = !preserveTargetGroupBlend && !scope && this.paperVisible && [...through].some((id) => this.hierarchy.byId.get(id)?.blendMode !== 'normal');
    const revision = this.getVisibleCompositeVersion();
    const current = () => !this.destroyed && !this.isContextLost() && this.getVisibleCompositeVersion() === revision;
    const occupied = new Map<string, TileCoord>();
    let needsAll = false;
    for (const id of through) {
      const item = this.layersMap.get(id);
      const model = this.hierarchy.byId.get(id)!;
      // Effects, screentone, or filter masks can spill into nearby tiles, including a surviving group whose input is changing.
      if (
        this.layerEffectsPreviews.has(id) ||
        hasActiveLayerEffects(this.effectsOf(model)) ||
        Boolean(model.screentoneEnabled) ||
        hasActiveFilterMasks(model.meta?.filterMasks)
      ) needsAll = true;
      if (!plan.removedIds.has(id) || !item?.shown) continue;
      const coords = item.hasAnimatedTransform ? null : this.occupiedTiles(id);
      if (!coords) needsAll = true;
      else for (const coord of coords) occupied.set(keyOf(coord.col, coord.row), coord);
    }
    const tiles: TileData[] = [];
    let bytes = 0;
    const budget = (this.deviceProfile.isConstrained ? 96 : 384) * 1048576;
    this.refreshGroupSamples();
    this.updateAdjustmentScopes(true);
    // Large blocks: drawing and reading back tile by tile takes a minute on a large canvas
    const across = Math.max(1, Math.floor(Math.min(this.deviceProfile.isConstrained ? 1024 : 2048, this.maxTextureSize) / TS));
    const blocks = new Map<string, TileCoord[]>();
    for (const coord of needsAll ? allCoords : occupied.values()) {
      const key = keyOf(Math.floor(coord.col / across), Math.floor(coord.row / across));
      const block = blocks.get(key);
      if (block) block.push(coord);
      else blocks.set(key, [coord]);
    }
    const targets: RenderTexture[] = [];
    this.pendingReadCount++;
    try {
      let busySince = performance.now();
      for (const coords of blocks.values()) {
        if (!current()) return null;
        const left = Math.min(...coords.map(({ col }) => col)), top = Math.min(...coords.map(({ row }) => row));
        const rect = this.clipCompositeRect({ x: left * TS, y: top * TS,
          w: (Math.max(...coords.map(({ col }) => col)) + 1 - left) * TS, h: (Math.max(...coords.map(({ row }) => row)) + 1 - top) * TS });
        if (!rect.w || !rect.h) continue;
        const strips: Rect[] = [];
        for (let y = 0; y < rect.h; y += TS) strips.push({ x: 0, y, w: rect.w, h: Math.min(TS, rect.h - y) });
        // Each cut has its own texture, so all of a block's reads can be under way together
        const readCut = async (slot: number, draw: (render: () => void) => void, includePaper = false): Promise<Uint8Array[]> => {
          const target = targets[slot] ??= RenderTexture.create({ format: this.layerFormat, width: rect.w, height: rect.h, resolution: 1 });
          if (target.width !== rect.w || target.height !== rect.h) target.resize(rect.w, rect.h);
          this.renderCompositeChunk(target, rect, includePaper, undefined, true, draw);
          const rows = this.reader ? await this.reader(target, strips) : strips.map((strip) => this.read(target, strip.x, strip.y, strip.w, strip.h));
          return this.effectiveColorDepth === 16 ? rows.map((raw, i) => previewPixels(raw, strips[i].w, strips[i].h)) : rows;
        };
        const [desired, backdrop, preferred, onPaper, paperBackdrop] = await Promise.all(preserveTargetGroupBlend
          // Single group with its own blend mode: flatten its children (keeping masks/effects/opacity)
          // and apply the group's blend mode onto the newly created raster layer.
          ? [readCut(0, ownCut)]
          : [
            readCut(0, originalCut),
            hasBackdrop ? readCut(1, backdropCut) : undefined,
            selectedCut && hasBackdrop ? readCut(2, selectedCut) : undefined,
            usePaper ? readCut(3, originalCut, true) : undefined,
            usePaper ? readCut(4, backdropCut, true) : undefined,
          ]);
        if (!current()) return null;
        if ([desired, backdrop, preferred, onPaper, paperBackdrop].some((read) =>
          read && (read.length !== strips.length || read.some((data, index) => data.length !== rect.w * strips[index].h * 4)))) return null;
        let own = preferred;
        for (const { col, row } of coords) {
          const { w, h } = this.tileSize(col, row);
          if (w <= 0 || h <= 0) continue;
          const tileOf = (read: Uint8Array[]): Uint8Array => {
            const strip = read[row - top], start = (col - left) * TS * 4;
            const out = new Uint8Array(w * h * 4);
            for (let y = 0; y < h; y++) out.set(strip.subarray(y * rect.w * 4 + start, y * rect.w * 4 + start + w * 4), y * w * 4);
            return out;
          };
          let pixels: Uint8Array | null;
          const wanted = tileOf(desired!);
          if (preserveTargetGroupBlend) {
            pixels = opacity >= 0.999 ? wanted : solveLayerMergePixels(wanted, new Uint8Array(wanted.length), opacity) ?? wanted;
          } else {
            pixels = solveLayerMergePixels(wanted, backdrop ? tileOf(backdrop) : new Uint8Array(wanted.length), opacity, preferred && tileOf(preferred));
            if (onPaper && paperBackdrop) {
              // A non-normal blend can see the paper. Keep the transparent raster where it also
              // reproduces the displayed color, and bake the paper-dependent contribution elsewhere.
              const effective = pixels && opacity !== 1 ? pixels.map((value) => Math.round(value * opacity)) : pixels;
              pixels = solveLayerMergePixels(tileOf(onPaper), tileOf(paperBackdrop), opacity, effective ?? undefined);
            }
            if (!pixels) {
              // When non-normal blend modes or 8-bit rounding cannot be algebraically inverted against
              // the backdrop as a single normal-blend raster, fall back to flattening the selected
              // layers/groups directly together instead of blocking the user from merging.
              own ??= await readCut(2, ownCut);
              if (!current() || own.length !== strips.length || own.some((data, index) => data.length !== rect.w * strips[index].h * 4)) return null;
              pixels = tileOf(own);
            }
          }
          if (!isEmpty(pixels)) {
            const packed = compressTileBuffer(this.nativePixels(pixels, w, h), 'lz4');
            bytes += packed.data.byteLength;
            if (bytes > budget) return null;
            tiles.push({ ...depthTag(this.effectiveColorDepth), col, row, width: w, height: h, ...packed, byteLength: packed.data.byteLength });
          }
          // Leave time for the screen
          if (performance.now() - busySince > 12) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            if (!current()) return null;
            busySince = performance.now();
          }
        }
      }
      return tiles;
    } finally {
      this.pendingReadCount = Math.max(0, this.pendingReadCount - 1);
      if (!this.isContextLost()) for (const target of targets) target?.destroy(true);
    }
  }

  public readGroupRegionsAsync(groupId: string, rects: readonly Rect[]): Promise<Uint8Array[]> {
    return this.readStackRegions(rects, false, groupId);
  }

  /** Sample an off-frame group cel without advancing the playhead. Restore the
   * displayed exposure before each asynchronous readback yields to the UI. */
  public async readCleanupCel(groupId:string, models:readonly LayerModel[], rect:Rect, stale:()=>boolean,
    width=rect.w,height=rect.h) {
    const original=new Map(models.map(l=>[l.id,l]));
    const output=new Uint8Array(width*height*4);
    for(const part of this.compositeChunks(rect)) {
      const shown=this.lastSyncedLayers;
      if(!shown || stale()) throw new Error('Cel unavailable');
      const ancestors=new Set([groupId]);
      for(const a of this.hierarchy.ancestors(original.get(groupId)!)) ancestors.add(a.id);
      const inside=new Set([...this.hierarchy.descendants(groupId)].map(l=>l.id));
      // A faded draft track is a viewing aid. Trace the native cel ink,
      // preserving relative child opacities and the displayed stack below.
      const sampled=shown.map(l=>ancestors.has(l.id)?{...(original.get(l.id) ?? l),isVisible:true,opacity:1}:
        inside.has(l.id)?original.get(l.id) ?? l:l);
      let read:Promise<Uint8Array[]>;
      try {
        this.syncLayers(sampled);
        read=this.readGroupRegionsAsync(groupId,[part]);
      } finally { this.syncLayers(shown); }
      const [pixels]=await read;
      if(pixels.length!==part.w*part.h*4 || stale()) throw new Error('Cel changed');
      if(width===rect.w && height===rect.h) {
        for(let row=0;row<part.h;row++) output.set(pixels.subarray(row*part.w*4,(row+1)*part.w*4),
          ((part.y-rect.y+row)*rect.w+part.x-rect.x)*4);
      } else {
        // Keep fine ink in the bounded preview while streaming full-resolution chunks.
        const src=new Uint32Array(pixels.buffer,pixels.byteOffset,part.w*part.h);
        const dst=new Uint32Array(output.buffer);
        for(let y=0;y<part.h;y++) {
          const row=Math.floor((part.y-rect.y+y)*height/rect.h)*width;
          for(let x=0;x<part.w;x++) {
            const i=y*part.w+x, j=row+Math.floor((part.x-rect.x+x)*width/rect.w);
            const ink=pixels[i*4+3]*4-pixels[i*4]-2*pixels[i*4+1]-pixels[i*4+2];
            const best=output[j*4+3]*4-output[j*4]-2*output[j*4+1]-output[j*4+2];
            if(ink>best || (ink===best && pixels[i*4+3]>output[j*4+3])) dst[j]=src[i];
          }
        }
      }
    }
    return output;
  }

  public readCompositeRegionsAsync(rects: readonly Rect[], includeBackground = false): Promise<Uint8Array[]> {
    return this.readStackRegions(rects, includeBackground);
  }

  /**
   * The eyedropper's composite read, optionally with every layer drawn as Normal and/or at 100%
   * opacity (吸色忽略混合模式／不透明度). The stage is switched for the one synchronous render of
   * the sample and switched back before this returns, so the screen never shows it. Only for
   * small regions (one composite chunk, drawn before the read is awaited).
   */
  public readCompositeSampleAsync(rect: Rect, includeBackground: boolean, overrides: EyedropperSampleOverrides): Promise<Uint8Array> {
    const layers = this.lastSyncedLayers;
    const sampled = layers && rect.w <= 2048 && rect.h <= 2048 ? eyedropperSampleLayers(layers, overrides) : null;
    if (!layers || !sampled) return this.readStackRegions([rect], includeBackground, undefined, true).then(([px]) => px);
    this.syncLayers(sampled);
    let read: Promise<Uint8Array[]>;
    try {
      read = this.readStackRegions([rect], includeBackground, undefined, true);
    } finally {
      this.syncLayers(layers);
    }
    return read.then(([px]) => px);
  }

  private async readStackRegions(rects: readonly Rect[], includeBackground: boolean, groupId?: string, withGuides = false): Promise<Uint8Array[]> {
    if (this.isContextLost()) return rects.map(() => new Uint8Array(0));
    const clipped = rects.map((rect) => this.clipCompositeRect(rect));
    const bytes = clipped.reduce((sum, rect) => sum + rect.w * rect.h * 4, 0);
    if (bytes > (this.deviceProfile.isConstrained ? 64 : 512) * 1048576) {
      throw new RangeError('Composite read exceeds the pixel buffer budget; request smaller regions');
    }
    if (groupId && this.isGroupEmpty(groupId)) {
      return clipped.map(({ w, h }) => new Uint8Array(w * h * 4));
    }
    this.refreshGroupSamples();
    this.updateAdjustmentScopes(true);
    const result: Uint8Array[] = [];
    for (const rect of clipped) {
      const chunks = [...this.compositeChunks(rect)];
      const first = chunks[0];
      if (!first) { result.push(new Uint8Array(0)); continue; }
      const single = first.w === rect.w && first.h === rect.h;
      const output = single ? null : new Uint8Array(rect.w * rect.h * 4);
      const target = RenderTexture.create({ format: this.layerFormat, width: first.w, height: first.h, resolution: 1 });
      this.pendingReadCount++;
      try {
        for (const part of chunks) {
          if (this.destroyed || this.isContextLost()) return rects.map(() => new Uint8Array(0));
          if (target.width !== part.w || target.height !== part.h) target.resize(part.w, part.h);
          const draw = () => this.renderCompositeChunk(target, part, includeBackground, groupId);
          if (withGuides) draw(); else this.withoutGuides(draw);
          const local = { x: 0, y: 0, w: part.w, h: part.h };
          const raw = this.reader ? (await this.reader(target, [local]))[0] : this.read(target, 0, 0, part.w, part.h);
          const pixels = previewPixels(raw, part.w, part.h);
          if (this.isContextLost()) return rects.map(() => new Uint8Array(0));
          if (!output) { result.push(pixels); break; }
          for (let row = 0; row < part.h; row++) {
            const offset = ((part.y - rect.y + row) * rect.w + part.x - rect.x) * 4;
            output.set(pixels.subarray(row * part.w * 4, (row + 1) * part.w * 4), offset);
          }
        }
      } finally {
        this.pendingReadCount = Math.max(0, this.pendingReadCount - 1);
        if (!this.isContextLost()) target.destroy(true);
      }
      if (output) result.push(output);
      else if (this.destroyed) return [];
    }
    return result;
  }

  /** Stream cold tiles one layer at a time into a full-resolution composite. */
  private renderLargeComposite(target: RenderTexture, includeBackground: boolean) {
    const items = [...this.layersMap.values()].filter((item) => item.shown && item.display.renderable);
    items.sort((a, b) => a.display.zIndex - b.display.zIndex);
    const backgroundRenderable = this.backgroundGraphic.renderable;
    for (const item of items) item.display.renderable = false;
    try {
      this.renderer.render({
        container: includeBackground ? this.rootContainer : this.layersContainer,
        target, clear: true, clearColor: [0, 0, 0, 0],
      });
      this.backgroundGraphic.renderable = false;
      for (const item of items) {
        const temporary: Array<[string, CpuTile, GpuTile]> = [];
        const proxy = this.sparsePreviews.get(item)?.sprite;
        const proxyVisible = proxy?.visible ?? false;
        item.display.renderable = true;
        if (proxy) proxy.visible = false;
        try {
          for (const [key, cpu] of item.coldTiles) {
            const [col, row] = key.split('_').map(Number);
            const raw = decodeTile(cpu, SCRATCH);
            if (!raw || isEmpty(raw)) continue;
            const tile = this.uploadColdTile(item, key, col, row, cpu, raw);
            if (tile) temporary.push([key, cpu, tile]);
          }
          this.renderer.render({ container: includeBackground ? this.rootContainer : this.layersContainer, target, clear: false });
        } finally {
          item.display.renderable = false;
          if (proxy) proxy.visible = proxyVisible;
          for (const [key, cpu, tile] of temporary) {
            if (item.cleanCache.get(key) === cpu) item.cleanCache.delete(key);
            item.gpu?.delete(key);
            this.freeTile(tile);
          }
        }
      }
    } finally {
      this.backgroundGraphic.renderable = backgroundRenderable;
      for (const item of items) item.display.renderable = true;
    }
  }

  /** True while the local user has an active stroke or drew within the last 650ms */
  public isActivelyDrawing(recentMs = 650): boolean {
    if (this.lastLocalDrawAt > 0 && performance.now() - this.lastLocalDrawAt < recentMs) return true;
    if (!this.backupLayers) return false;
    for (const l of this.backupLayers) {
      if (l.bak?.size && this.layersMap.get(l.model.id) === l) return true;
    }
    return false;
  }

  /**
   * A small preview of one layer as a data URL. Cached until the layer's pixels change; a cold
   * layer (tiles only on the CPU) is decoded when the page is idle and reported via onThumbnail.
   */
  public getLayerThumbnail(layerId: string, maxSide = 64, fromRemote = false, inPanel = false): string | null {
    return this.thumbnailService.getLayerThumbnail(layerId, maxSide, fromRemote, inPanel);
  }

  /** Shown at about this many pixels from now on (64: the usual small one) */
  public wantThumbnail(layerId: string, side: number): string | null {
    return this.thumbnailService.wantThumbnail(layerId, side);
  }

  /** Pauses background layer thumbnail generation (e.g., while playing an animation) to keep frame times flat */
  public setThumbnailsPaused(paused: boolean) {
    this.thumbnailService.setThumbnailsPaused(paused);
  }

  private populateThumbContainer(
    item: LayerItem,
    holder: Container,
    temporary: Texture[],
    thumbWidth: number,
    thumbHeight: number,
  ) {
    this.thumbnailService.populateThumbContainer(item, holder, temporary, thumbWidth, thumbHeight);
  }

  private drawThumb(item: LayerItem, target: RenderTexture, thumbWidth: number, thumbHeight: number) {
    this.thumbnailService.drawThumb(item, target, thumbWidth, thumbHeight);
  }

  /** Pure CPU 2D thumbnail rasterizer for CPU tiles: 0 texImage2D, 0 readPixels */
  private rasterizeCpuTilesToCanvas(
    entries: Iterable<[string, CpuTile]>,
    thumbWidth: number,
    thumbHeight: number,
    fit = false,
  ): HTMLCanvasElement | null {
    return this.thumbnailService.rasterizeCpuTilesToCanvas(entries, thumbWidth, thumbHeight, fit);
  }

  private clearTilePreview(preview: TilePreview, col: number, row: number, w: number, h: number) {
    this.thumbnailService.clearTilePreview(preview, col, row, w, h);
  }

  /** The picture shown in place of a layer's pixels (a video object) as a whole canvas; null = its own pixels are shown */
  public shownPicture(layerId: string): HTMLCanvasElement | null {
    const picture = this.layersMap.get(layerId)?.picture;
    if (!picture) return null;
    const { sprite, drawn } = picture;
    const shown = [...drawn].find(([, one]) => one.texture === sprite.texture)?.[0];
    if (!shown) return null;
    assertSafeCanvasSize(this.canvasWidth, this.canvasHeight);
    const canvas = document.createElement('canvas');
    canvas.width = this.canvasWidth;
    canvas.height = this.canvasHeight;
    canvas.getContext('2d')!.drawImage(shown, sprite.x, sprite.y);
    return canvas;
  }

  /**
   * The whole layer as a 2D canvas (straight alpha) for export, without making a sparse layer
   * resident: ten sparse 10000×8000 layers exported one by one never need ten full textures.
   */
  public layerToCanvas(layerId: string, rect?: Rect): HTMLCanvasElement | null {
    if (this.isContextLost()) return null;
    const item = this.layersMap.get(layerId);
    if (!item || item.adjust) return null;
    const area = rect ?? { x: 0, y: 0, w: this.canvasWidth, h: this.canvasHeight };
    assertSafeCanvasSize(area.w, area.h);
    const canvas = document.createElement('canvas');
    canvas.width = area.w;
    canvas.height = area.h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const put = (x: number, y: number, w: number, h: number, px: Uint8Array) => {
      if (x + w <= area.x || y + h <= area.y || x >= area.x + area.w || y >= area.y + area.h) return;
      putPremultipliedPixels(ctx, { x: x - area.x, y: y - area.y, w, h }, previewPixels(px, w, h));
    };
    if (item.rt) {
      for (let y = 0; y < this.canvasHeight; y += TS) {
        const h = Math.min(TS, this.canvasHeight - y);
        put(0, y, this.canvasWidth, h, this.read(item.rt, 0, y, this.canvasWidth, h));
      }
    } else if (item.gpu) {
      for (const [key, t] of item.coldTiles) {
        const raw = decodeTile(t);
        if (!raw || isEmpty(raw)) continue;
        const [col, row] = key.split('_').map(Number);
        put(col * TS, row * TS, t.w, t.h, raw);
      }
      for (const [key, t] of item.gpu) {
        const clean = !item.bak?.has(key) ? item.cleanCache.get(key) : undefined;
        const raw = clean && clean.w === t.w && clean.h === t.h ? decodeTile(clean) : null;
        put(t.sprite.x, t.sprite.y, t.w, t.h, raw ?? this.read(this.atlas.texture(t.slot), t.slot.x, t.slot.y, t.w, t.h));
      }
    } else {
      for (const [key, t] of item.cpu ?? []) {
        const raw = decodeTile(t);
        if (!raw || isEmpty(raw)) continue;
        const [col, row] = key.split('_').map(Number);
        put(col * TS, row * TS, t.w, t.h, raw);
      }
    }
    return canvas;
  }

  /** Read only stored tiles, yielding bounded batches of newly read pixels. */
  private exportStored(col: number, row: number, cpu: CpuTile): ExportTile {
    const { w, h, data, compression } = cpu;
    const tile = createExportTile(col, row, w, h, data, compression);
    if (cpu.bitDepth === 16 || (compression === 'ltile' && isLTile16Data(data)) ||
        (compression === 'raw' && data.length === w * h * 8)) tile.bitDepth = 16;
    else if (this.effectiveColorDepth === 16) {
      const raw = decodeTile(cpu);
      if (!raw) throw new Error('Invalid tile during 16-bit export');
      tile.data = this.nativePixels(raw, w, h);
      tile.byteLength = tile.data.length;
      tile.compression = 'raw';
      tile.bitDepth = 16;
    }
    return tile;
  }

  private emptyStrip(strip: Uint8Array, stride: number, x: number, w: number, h: number) {
    const scale = this.pixelBytes / 4;
    return isEmpty(strip, stride * scale, x * scale, w * scale, h);
  }

  private async *readExportTileBatches(item: LayerItem): AsyncGenerator<{
    stored: ExportTile[]; raw: ExportTile[];
  }> {
    const id = item.model.id;
    const version = item.version;
    const canvasWidth = this.canvasWidth;
    const canvasHeight = this.canvasHeight;
    const cols = this.cols;
    const rows = this.rows;
    const checkCurrent = () => {
      if (this.destroyed || this.isContextLost() || this.layersMap.get(id) !== item || item.version !== version ||
          this.canvasWidth !== canvasWidth || this.canvasHeight !== canvasHeight) {
        throw new Error('Layer changed while its pixels were being exported');
      }
    };
    const reader: RegionReader = this.reader ?? (async (texture, rects) =>
      rects.map(({ x, y, w, h }) => this.read(texture, x, y, w, h)));
    const tile = (col: number, row: number, w: number, h: number, data: Uint8Array,
      compression: ExportTile['compression'] = 'raw'): ExportTile =>
      createExportTile(col, row, w, h, data, compression);
    const coords: TileCoord[] = [];
    if (item.rt) {
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) coords.push({ col, row });
      }
    } else {
      for (const key of new Set([...this.getColdPreviewTiles(item).keys(), ...(item.gpu?.keys() ?? [])])) {
        const [col, row] = key.split('_').map(Number);
        if (this.isValidTile(col, row)) coords.push({ col, row });
      }
    }

    for (let i = 0; i < coords.length;) {
      checkCurrent();
      const stored: ExportTile[] = [];
      const raw: ExportTile[] = [];
      if (item.rt) {
        const first = coords[i];
        let end = i + 1;
        while (end < coords.length && end - i < 32 && coords[end].row === first.row &&
            coords[end].col === first.col + end - i) end++;
        const x = first.col * TS;
        const y = first.row * TS;
        const { h } = this.tileSize(first.col, first.row);
        const w = (end - i - 1) * TS + this.tileSize(coords[end - 1].col, first.row).w;
        this.pendingReadCount++;
        let strip: Uint8Array;
        try {
          [strip] = await reader(item.rt, [{ x, y, w, h }]);
        } finally {
          this.pendingReadCount = Math.max(0, this.pendingReadCount - 1);
        }
        for (let j = i; j < end; j++) {
          const { col, row } = coords[j];
          const { w: tileWidth } = this.tileSize(col, row);
          const offset = (col - first.col) * TS;
          if (this.emptyStrip(strip, w, offset, tileWidth, h)) continue;
          const data = end === i + 1 ? strip : new Uint8Array(tileWidth * h * this.pixelBytes);
          if (data !== strip) {
            for (let line = 0; line < h; line++) {
              const start = (line * w + offset) * this.pixelBytes;
              data.set(strip.subarray(start, start + tileWidth * this.pixelBytes), line * tileWidth * this.pixelBytes);
            }
          }
          raw.push(tile(col, row, tileWidth, h, data));
        }
        i = end;
      } else {
        const resident: Rect[] = [];
        const cold = this.getColdPreviewTiles(item);
        for (const { col, row } of coords.slice(i, i + 32)) {
          const key = keyOf(col, row);
          const gpu = item.gpu?.get(key);
          const cpu = cold.get(key);
          const clean = !item.bak?.has(key) ? item.cleanCache.get(key) : undefined;
          if (gpu && clean && clean.w === gpu.w && clean.h === gpu.h) {
            stored.push(this.exportStored(col, row, clean));
          } else if (gpu) {
            resident.push({ x: col * TS, y: row * TS, w: gpu.w, h: gpu.h });
          } else if (cpu) {
            if (isSwappedColdTile(cpu)) {
              await this.sandwichCache.getColdTileSwap().restoreTiles([cpu]);
              checkCurrent();
              if (isSwappedColdTile(cpu)) throw new Error('無法載入離線圖塊，已停止匯出。');
            }
            stored.push(this.exportStored(col, row, cpu));
          }
        }
        if (resident.length) {
          const pixels = await this.readTiles(item, resident, 'after', reader);
          for (const [index, { x, y, w, h }] of resident.entries()) {
            const data = pixels[index];
            if (!isEmpty(data)) raw.push(tile(x / TS, y / TS, w, h, data));
          }
        }
        i += 32;
      }
      checkCurrent();
      if (this.effectiveColorDepth === 16) for (const t of raw) t.bitDepth = 16;
      yield { stored, raw };
    }
    checkCurrent();
  }

  /**
   * Seeds the export tile cache for an unmodified resident whole-texture layer right after snapshot
   * restore so the first Ctrl+S skips full-canvas GPU readPixels + recompression on untouched layers.
   */
  public seedExportTileCache(layerId: string, tiles: TileData[]): void {
    const item = this.layersMap.get(layerId);
    if (!item || !item.rt || item.destroyed || !tiles.length) return;
    const valid: TileData[] = [];
    for (const t of tiles) {
      if (!t || t.width <= 0 || t.height <= 0 || !this.isValidTile(t.col, t.row)) continue;
      const compression = t.compression === 'ltile' ? 'ltile' : t.compression === 'lz4' ? 'lz4' : 'raw';
      const data = normalizeTileBytes(t.data);
      if (!data.byteLength) continue;
      if (this.hasWideTiles) valid.push(this.exportStored(t.col, t.row, snapshotCpu(t, performance.now())));
      else valid.push({ col: t.col, row: t.row, width: t.width, height: t.height, compression, data, byteLength: data.byteLength });
    }
    this.exportTileCache?.set(item, {
      version: item.version,
      width: this.canvasWidth,
      height: this.canvasHeight,
      tiles: valid,
    });
  }

  /** Returns current mutation version per pixel layer ID (used for incremental `.lumina` saves). */
  public getLayerVersions(): Record<string, number> {
    const out: Record<string, number> = Object.create(null);
    for (const [id, item] of this.layersMap) {
      if (item.model.layerType === 'group' || item.model.layerType === 'adjustment') continue;
      out[id] = item.version;
    }
    return out;
  }

  public async exportLayerTilesAsync(layerId: string): Promise<TileData[]> {
    if (this.isContextLost()) return [];
    const item = this.layersMap.get(layerId);
    if (!item || item.model.layerType === 'adjustment' || item.model.layerType === 'group') return [];
    if (!item.rt && !item.gpu && this.requestedColorDepth === 8) {
      return Array.from(this.getColdPreviewTiles(item), ([key, cpu]) => {
        const [col, row] = key.split('_').map(Number);
        return this.exportStored(col, row, cpu);
      });
    }
    // Only whole-texture layers: the tiled ones already keep compressed copies of their clean tiles
    const resident = Boolean(item.rt);
    const cached = resident ? this.exportTileCache?.get(item) : undefined;
    if (cached && cached.version === item.version && cached.width === this.canvasWidth && cached.height === this.canvasHeight) {
      return [...cached.tiles];
    }
    const version = item.version;
    const width = this.canvasWidth;
    const height = this.canvasHeight;
    const tiles: TileData[] = [];
    for await (const { stored, raw } of this.readExportTileBatches(item)) {
      tiles.push(...stored);
      if (this.effectiveColorDepth === 16) tiles.push(...raw);
      else if (raw.length) tiles.push(...await compressTiles(raw));
    }
    // readExportTileBatches throws when the layer changes midway; the version check covers the last batch
    if (resident && item.version === version && this.layersMap.get(layerId) === item) {
      this.exportTileCache?.set(item, { version, width, height, tiles: [...tiles] });
    }
    return tiles;
  }

  public async readLayerCroppedPixelsAsync(layerId: string): Promise<CroppedLayerPixels | null> {
    if (this.isContextLost()) return null;
    const item = this.layersMap.get(layerId);
    if (!item || item.model.layerType === 'adjustment' || item.model.layerType === 'group') return null;
    const tiles: ExportTile[] = [];
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    const include = (tile: ExportTile, data: Uint8Array) => {
      const { col, row } = tile;
      const x0 = col * TS, y0 = row * TS;
      data = previewPixels(data, tile.width, tile.height);
      const bounds = getTileAlphaBounds(tile, data);
      if (!bounds) return;
      const { tileLeft, tileTop, tileRight, tileBottom } = bounds;
      left = Math.min(left, x0 + tileLeft);
      top = Math.min(top, y0 + tileTop);
      right = Math.max(right, x0 + tileRight);
      bottom = Math.max(bottom, y0 + tileBottom);
      if ((right - left) * (bottom - top) > 268_435_456) throw new RangeError('圖層像素範圍過大，請分區匯出。');
      tiles.push({ ...tile, data, compression: 'raw' });
    };
    for await (const { stored, raw } of this.readExportTileBatches(item)) {
      for (const tile of raw) include(tile, tile.data);
      if (!stored.length) continue;
      const decoded = this.hasWideTiles ? stored.map(t => decodeTile(t)) : await decodeTiles(stored.map(({ data, compression, width: w, height: h }) =>
        ({ data, compression, w, h })));
      decoded.forEach((data, index) => { if (data) include(stored[index], data); });
    }
    return assembleCroppedLayerPixels(tiles, left, top, right, bottom);
  }

  public clearLayer(layerId: string) {
    if (this.isContextLost()) return;
    const item = this.layersMap.get(layerId);
    if (!item) return;
    this.clearDiskEdits(item);
    this.flushPendingReads();
    item.version++;
    if (item.rt) {
      this.clearTexture(item.rt);
      item.rtBlank = true;
      if (item.pp) this.clearTexture(item.pp);
      if (item.shown) this.onStageChange?.();
      return;
    }
    this.dropGpuTiles(item);
    item.coldTiles.clear();
    item.cpu = new Map();
    if (item.shown || this.keepWarm(item)) this.thaw(item);
    else this.rebuildDisplay(item);
  }

  /**
   * getCanvasThumbnail read back without stalling the page (the synchronous extract waited for the
   * GPU to finish all queued work: a long frame a second after each stroke on a big canvas)
   */
  public isHydrating(): boolean {
    return this.hydrateInFlight || this.hydrateRaf !== 0 || this.hydrateTimer !== null;
  }

  public async getCanvasThumbnailAsync(
    maxSide = 480, options: CanvasThumbnailOptions = {},
  ): Promise<string | null> {
    const startVersion = this.getVisibleCompositeVersion();
    const current = () => !this.destroyed && !this.isContextLost() && this.getVisibleCompositeVersion() === startVersion;
    if (!current() || typeof document === 'undefined' || !Number.isFinite(maxSide) || maxSide < 1) return null;
    if (this.infinite) return this.getCanvasThumbnail(maxSide, options);
    const { mimeType = 'image/jpeg', quality = 0.82 } = options;
    const w = this.canvasWidth;
    const h = this.canvasHeight;
    const scale = Math.min(1, maxSide / Math.max(w, h));
    const tw = Math.max(1, Math.round(w * scale));
    const th = Math.max(1, Math.round(h * scale));
    const reader = this.reader;
    let small: RenderTexture | null = null;
    let canvas: HTMLCanvasElement | null = null;
    try {
      if (this.hasVisibleColdTiles()) {
        canvas = await this.buildColdPreview(tw, th, scale, current);
        return canvas && current() ? canvas.toDataURL(mimeType, quality) : null;
      }
      if (!reader) return this.getCanvasThumbnail(maxSide, options);
      this.updateAdjustmentScopes(true);
      small = RenderTexture.create({ width: tw, height: th, resolution: 1 });
      const previewVisible = this.previewContainer.visible;
      try {
        this.previewContainer.visible = false;
        this.withoutGuides(() => this.withAllTilesVisible(() => {
          this.refreshGroupSamples({ x: 0, y: 0, w, h }, scale, true);
          this.renderer.render({ container: this.rootContainer, target: small!, clear: true, clearColor: [0, 0, 0, 0], transform: new Matrix().scale(scale, scale) });
        }));
      } finally {
        this.previewContainer.visible = previewVisible;
      }
      const [px] = await reader(small, [{ x: 0, y: 0, w: tw, h: th }]);
      if (!current()) return null;
      canvas = document.createElement('canvas');
      canvas.width = tw;
      canvas.height = th;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      putPremultipliedPixels(ctx, { x: 0, y: 0, w: tw, h: th }, px);
      return canvas.toDataURL(mimeType, quality);
    } catch (err) {
      if (current()) console.warn('[LayerManager] Canvas thumbnail failed:', err);
      return null;
    } finally {
      if (small && !small.destroyed && !this.isContextLost()) small.destroy(true);
      if (canvas) canvas.width = canvas.height = 0;
    }
  }

  /** The neighbouring frames shown as onion skin or on the light table are not part of the picture */
  private withoutGuides<T>(draw: () => T): T {
    const guides = [...this.layersMap.values()].filter((item) => item.guideOnly && item.display.renderable);
    for (const item of guides) item.display.renderable = false;
    const grid = this.grid;
    const visible = grid?.visible;
    if (grid) grid.visible = false;
    try { return draw(); } finally {
      if (grid) grid.visible = !!visible;
      for (const item of guides) item.display.renderable = true;
    }
  }

  private getColdPreviewTiles(item: LayerItem): Map<string, CpuTile> {
    if (item.picture) return NO_COLD_TILES;
    return (!item.rt && !item.gpu ? item.cpu : null) ?? item.coldTiles;
  }

  private hasVisibleColdTiles(): boolean {
    for (const item of this.layersMap.values()) {
      if ((item.shown || item.model.layerType === 'mask') &&
          (item.coldTiles.size || (!item.rt && !item.gpu && item.cpu?.size))) return true;
    }
    return false;
  }

  /** Copies a cached proxy frame into a consumer's canvas, scaled down to `width` × `height` when smaller */
  private copyNavigatorFrame(
    target: HTMLCanvasElement, source: HTMLCanvasElement, key: string,
    width = source.width, height = source.height,
  ): boolean {
    const targetKey = `${key}@${width}x${height}`;
    if (target.width === width && target.height === height && this.navigatorLastTarget.get(target) === targetKey) return true;
    const ctx = target.getContext('2d');
    if (!ctx) return false;
    if (target.width !== width) target.width = width;
    if (target.height !== height) target.height = height;
    ctx.clearRect(0, 0, target.width, target.height);
    if (width === source.width && height === source.height) ctx.drawImage(source, 0, 0);
    else ctx.drawImage(source, 0, 0, width, height);
    this.navigatorLastTarget.set(target, targetKey);
    return true;
  }

  private storeNavigatorFrame(slot: NavigatorSlot, frame: HTMLCanvasElement, key: string, complete: boolean) {
    const cache = slot.canvas ??= document.createElement('canvas');
    if (!this.copyNavigatorFrame(cache, frame, key)) throw new Error('Navigator preview requires a 2D canvas context');
    slot.key = key;
    slot.complete = complete;
  }

  private isNavigatorDrawing(): boolean {
    // Sparse edits keep tile backups. Resident brush targets use a whole-layer before-state.
    const resident = this.navigatorResidentStrokeId === null ? undefined : this.layersMap.get(this.navigatorResidentStrokeId);
    return this.isActivelyDrawing(NAVIGATOR_STROKE_READ_INTERVAL_MS) || Boolean(resident?.rt && !resident.ppClean);
  }

  private canReadNavigator(): boolean {
    const now = performance.now();
    if (now - this.navigatorLastReadAt < NAVIGATOR_STROKE_READ_INTERVAL_MS && this.isNavigatorDrawing()) {
      this.navigatorRefreshPending = true;
      // Trailing refresh: the last frame of a stroke must still reach the navigator once drawing pauses.
      if (this.navigatorTrailingTimer === null) {
        this.navigatorTrailingTimer = setTimeout(() => {
          this.navigatorTrailingTimer = null;
          if (this.destroyed || !this.navigatorRefreshPending) return;
          this.navigatorRefreshPending = false;
          this.onNavigatorChange?.();
        }, NAVIGATOR_STROKE_READ_INTERVAL_MS);
      }
      return false;
    }
    return true;
  }

  private finishNavigatorEdit(item: LayerItem, reverted = false) {
    if (this.navigatorResidentStrokeId === item.model.id) {
      this.navigatorResidentStrokeId = null;
      if (reverted && item.rt) {
        // Restoring a resident before-state does not change the layer's pixel version.
        this.navigatorRevision++;
        this.navigatorRefreshPending = true;
      }
    }
    if (this.navigatorRefreshPending && !this.isNavigatorDrawing()) {
      // Syncing the backups need not bump the composite version, so notify preview consumers here.
      this.navigatorRefreshPending = false;
      this.onNavigatorChange?.();
    }
  }

  private async buildColdPreview(
    tw: number, th: number, scale: number, current: () => boolean, paper: NavigatorPaperMode = 'asIs',
    forNavigator = false, keep?: Map<LayerItem, NavigatorLayerPreview>, foil?: FoilFrame,
  ): Promise<HTMLCanvasElement | null> {
    const previews = keep ?? new Map<LayerItem, NavigatorLayerPreview>();
    const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const view = this.thumbnailService.sampleView(tw, th);
    const previewOf = (item: LayerItem) => {
      let preview = previews.get(item);
      if (!preview) {
        const canvas = document.createElement('canvas');
        canvas.width = tw;
        canvas.height = th;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('Navigator layer preview requires a 2D canvas context');
        preview = { canvas, ctx, image: ctx.createImageData(tw, th), keys: new Set() };
        previews.set(item, preview);
      }
      return preview;
    };
    try {
      let readyToRender = false;
      while (current()) {
        // The canvas is about to have these layers small already: reuse that instead of decoding twice
        while (this.isLoadingSparsePreviews() && current()) await nextFrame();
        let shrinkUntil = performance.now() + STEP_BUDGET_MS;
        for (const item of this.layersMap.values()) {
          const sparse = item.shown && !previews.has(item) ? this.completeSparsePreview(item) : null;
          if (!sparse || sparse.canvas.width < tw * 0.9) continue;
          const preview = previewOf(item);
          preview.ctx.imageSmoothingQuality = 'high';
          preview.ctx.drawImage(sparse.canvas, 0, 0, tw, th);
          preview.image = preview.ctx.getImageData(0, 0, tw, th);
          for (const key of sparse.tiles.keys()) preview.keys.add(key);
          if (performance.now() < shrinkUntil) continue;
          await nextFrame();
          if (!current()) return null;
          shrinkUntil = performance.now() + STEP_BUDGET_MS;
        }
        const pending: HydrateTile[] = [];
        for (const item of this.layersMap.values()) {
          if (!item.shown && item.model.layerType !== 'mask') continue;
          const preview = previews.get(item);
          for (const [key, cpu] of this.getColdPreviewTiles(item)) {
            if (preview?.keys.has(key)) continue;
            const [col, row] = key.split('_').map(Number);
            pending.push({ item, key, cpu, col, row });
          }
        }
        if (!pending.length && readyToRender) {
          if (!forNavigator || this.canReadNavigator()) {
            const frame = () => this.renderNavigatorFrame(tw, th, scale, true, previews, paper, forNavigator, Boolean(keep), foil);
            return forNavigator ? frame() : this.withoutGuides(frame);
          }
          await nextFrame();
          continue;
        }
        let deadline = performance.now() + STEP_BUDGET_MS;
        const step = hasCommitWorkers() ? NAVIGATOR_SAMPLE_BATCH : HYDRATE_BATCH_SIZE;
        for (let i = 0; i < pending.length; i += step) {
          const batch = pending.slice(i, i + step);
          const samples = await sampleTiles(batch.map(({ cpu, col, row }) => ({ ...cpu, col, row })), view);
          if (!current()) return null;
          batch.forEach(({ item, key }, index) => {
            const preview = previewOf(item);
            preview.keys.add(key);
            const sample = samples[index];
            if (sample) composeTileSample(preview.image, sample);
          });
          if (performance.now() >= deadline) {
            await nextFrame();
            if (!current()) return null;
            deadline = performance.now() + STEP_BUDGET_MS;
          }
        }
        // Recheck cold residency on the render frame, since a tile may have moved in either direction.
        await nextFrame();
        readyToRender = true;
      }
      return null;
    } finally {
      if (!keep) for (const { canvas } of previews.values()) canvas.width = canvas.height = 0;
    }
  }

  private navigatorKey(mode: NavigatorPaperMode, tw: number, th: number) {
    return `${mode}:${tw}x${th}:${this.navigatorRevision}:${this.getVisibleCompositeVersion()}`;
  }

  private scheduleNavigatorFullBuild(mode: NavigatorPaperMode, key: string, tw: number, th: number, scale: number) {
    const slot = this.navigatorSlot(mode);
    const epoch = ++slot.buildEpoch;
    slot.buildKey = key;
    const current = () => !this.destroyed && !this.isContextLost() && epoch === slot.buildEpoch &&
      key === this.navigatorKey(mode, tw, th);
    void this.buildColdPreview(tw, th, scale, current, mode, true).then((frame) => {
      if (!frame) return;
      try {
        if (!current()) return;
        this.storeNavigatorFrame(slot, frame, key, true);
        this.onNavigatorChange?.();
      } finally {
        frame.width = frame.height = 0;
      }
    }).catch((error) => {
      if (current()) console.warn('[LayerManager] Navigator preview failed:', error);
    }).finally(() => {
      if (epoch === slot.buildEpoch) slot.buildKey = '';
    });
  }

  private prepareNavigatorMaskSamples(
    tw: number, th: number, coldSprites: Map<LayerItem, Sprite>, restore: (() => void)[], dynamic?: FoilFrame['base'],
  ) {
    const groups = dynamic
      ? [...this.isolatedGroups].filter(([id]) => dynamic.groups.has(id)).map(([, entry]) => entry)
      : [...this.isolatedGroups.values()];
    const filters = [
      ...[...(dynamic?.items ?? this.layersMap.values())].flatMap((item) => [...(item.maskFilters?.values() ?? [])]),
      ...groups.flatMap((entry) => [...entry.masks.values()]),
    ];
    const sources = new Set(filters.map((filter) => filter.sprite));
    const samples = new Map<Sprite, Sprite>();
    const newSample = (source: Sprite, parent: Container) => {
      const target = RenderTexture.create({ width: tw, height: th, resolution: 1 });
      const sprite = new Sprite(target);
      restore.push(() => {
        sprite.destroy();
        target.destroy(true);
      });
      sprite.renderable = false;
      sprite.width = this.canvasWidth;
      sprite.height = this.canvasHeight;
      parent.addChild(sprite);
      samples.set(source, sprite);
      return { target, sprite };
    };
    for (const entry of groups) {
      const original = entry.sample;
      if (!original) continue;
      entry.sample = { ...newSample(original.sprite, this.layersContainer), key: '' };
      restore.push(() => { entry.sample = original; });
    }
    for (const item of dynamic?.items ?? this.layersMap.values()) {
      const source = this.maskSample(item);
      if (item.rt || !sources.has(source)) continue;
      const { target } = newSample(source, item.display);
      const holder = new Container();
      try {
        const cold = coldSprites.get(item);
        if (cold) holder.addChild(new Sprite({ texture: cold.texture, width: cold.width, height: cold.height }));
        for (const { sprite } of item.gpu?.values() ?? []) {
          const tile = new Sprite(sprite.texture);
          tile.position.copyFrom(sprite.position);
          holder.addChild(tile);
        }
        this.renderer.render({
          container: holder, target, clear: true, clearColor: [0, 0, 0, 0],
          transform: new Matrix().scale(tw / this.canvasWidth, th / this.canvasHeight),
        });
      } finally {
        holder.destroy({ children: true });
      }
    }
    for (const filter of filters) {
      const original = filter.sprite;
      const sample = samples.get(original);
      if (!sample) continue;
      restore.push(() => filter.setSprite(original));
      filter.setSprite(sample);
    }
  }

  private renderNavigatorFrame(
    tw: number, th: number, scale: number, complete: boolean, previews?: Map<LayerItem, NavigatorLayerPreview>,
    paper: NavigatorPaperMode = 'asIs', forNavigator = false, keepTextures = false, foil?: FoilFrame,
  ): HTMLCanvasElement {
    if (this.navigatorRT?.width !== tw || this.navigatorRT.height !== th) {
      this.navigatorRT?.destroy(true);
      this.navigatorRT = RenderTexture.create({ width: tw, height: th, resolution: 1 });
    }
    const restore: (() => void)[] = [];
    const coldSprites = new Map<LayerItem, Sprite>();
    const base = foil?.base;
    // A dynamic view needs only its static prefix prepared before the first requested pose.
    if (foil?.preparing && !base) return foil.preparing;
    const dynamic = base?.baked ? base : undefined;
    const transform = new Matrix().scale(tw / this.canvasWidth, th / this.canvasHeight);
    const rect = { x: 0, y: 0, w: this.canvasWidth, h: this.canvasHeight };
    try {
      for (const display of [this.previewContainer, this.filterOverlaySprite, this.wrapAroundContainer,
        this.wrapShapeOverlay, ...this.sandwichCache.getOverlaySprites()]) {
        if (!display?.visible) continue;
        display.visible = false;
        restore.push(() => { display.visible = true; });
      }
      // A view that shows the paper its own way: the paper rectangle forced on, or nothing under the layers
      if (paper !== 'asIs') {
        const setShown = (display: { visible: boolean } | null | undefined, shown: boolean) => {
          if (!display || display.visible === shown) return;
          display.visible = shown;
          restore.push(() => { display.visible = !shown; });
        };
        setShown(this.backgroundGraphic, paper === 'on');
        setShown(this.paperCheckerGraphic, false);
      }
      // The stack cache is tied to the main viewport. Render its source layers directly.
      for (const display of [...this.sandwichCache.getStackHidden(), ...this.filterUnderlay]) {
        if (display.destroyed || display.renderable) continue;
        display.renderable = true;
        restore.push(() => { display.renderable = false; });
      }
      for (const item of dynamic?.items ?? this.layersMap.values()) {
        if (!item.shown && item.model.layerType !== 'mask') continue;
        for (const { sprite } of item.gpu?.values() ?? []) {
          if (sprite.visible) continue;
          sprite.visible = true;
          restore.push(() => { sprite.visible = false; });
        }
        if (!complete) continue;
        const sparse = this.sparsePreviews.get(item)?.sprite;
        if (sparse?.visible) {
          sparse.visible = false;
          restore.push(() => { sparse.visible = true; });
        }
        const preview = previews?.get(item);
        const cold = this.getColdPreviewTiles(item);
        if (!preview || !cold.size) continue;
        const warm = [...preview.keys].filter((key) => !cold.has(key)), without = warm.join();
        let texture = preview.kept?.without === without ? preview.kept.texture : null;
        if (!texture) {
          preview.kept?.texture.destroy(true);
          preview.kept = undefined;
          if (preview.canvas.width !== tw || preview.canvas.height !== th) {
            preview.canvas.width = tw;
            preview.canvas.height = th;
          }
          preview.ctx.putImageData(preview.image, 0, 0);
          for (const key of warm) {
            const [col, row] = key.split('_').map(Number);
            const { w, h } = this.tileSize(col, row);
            this.clearTilePreview(preview, col, row, w, h);
          }
          texture = new Texture({ source: new CanvasSource({ resource: preview.canvas, autoGarbageCollect: !keepTextures }) });
          if (keepTextures) {
            // On the GPU from here on: the copy in the canvas can go
            this.renderer.texture.initSource(texture.source);
            preview.canvas.width = preview.canvas.height = 0;
            preview.kept = { texture, without };
          }
        }
        const sprite = new Sprite(texture);
        restore.push(() => sprite.destroy(keepTextures ? undefined : { texture: true, textureSource: true }));
        sprite.width = this.canvasWidth;
        sprite.height = this.canvasHeight;
        sprite.renderable = item.model.layerType !== 'mask';
        item.display.addChildAt(sprite, 0);
        coldSprites.set(item, sprite);
      }
      if (complete) {
        this.prepareNavigatorMaskSamples(tw, th, coldSprites, restore, dynamic);
        this.refreshGroupSamples(rect, scale, true, dynamic?.groups);
        let updatedScopes = false;
        for (const id of this.adjustmentOrder) {
          const item = this.layersMap.get(id);
          const view = item?.adjust;
          if (dynamic && item && !dynamic.items.has(item)) continue;
          if (!item?.shown || !view?.paramsKey || (view.scope.kind !== 'clip' && view.scope.kind !== 'group')) continue;
          const target = RenderTexture.create({ width: tw, height: th, resolution: 1 });
          const sprite = new Sprite(target);
          const previous = view.filter.scopeSprite;
          restore.push(() => {
            view.filter.clearScope();
            view.filter.scopeSprite = previous;
            sprite.destroy();
            target.destroy(true);
          });
          sprite.renderable = false;
          sprite.width = this.canvasWidth;
          sprite.height = this.canvasHeight;
          item.display.addChild(sprite);
          view.filter.scopeSprite = sprite;
          this.withAdjustmentScopeSource(item, view.scope.memberIds, () => {
            this.renderer.render({ container: this.layersContainer, target, clear: true, clearColor: [0, 0, 0, 0], transform });
          });
          updatedScopes = true;
        }
        if (updatedScopes) this.refreshGroupSamples(rect, scale, true, dynamic?.groups);
      }
      if (base) {
        // Sample masks and scoped adjustments before replacing the bottom of the stack.
        if (!base.baked) {
          const visible = base.above.filter(node => node.visible);
          try {
            for (const node of visible) node.visible = false;
            this.renderer.render({ container: this.rootContainer, target: base.target, clear: true, clearColor: [0, 0, 0, 0], transform });
            base.baked = true;
          } finally {
            for (const node of visible) node.visible = true;
          }
        }
        if (foil?.preparing) return foil.preparing;
        for (const node of [this.backgroundGraphic, this.paperCheckerGraphic, ...base.below]) {
          if (!node?.visible) continue;
          node.visible = false;
          restore.push(() => { node.visible = true; });
        }
        this.rootContainer.addChildAt(base.sprite, this.rootContainer.getChildIndex(this.layersContainer));
        restore.push(() => { base.sprite.removeFromParent(); });
      }
      this.renderer.render({
        container: this.rootContainer, target: this.navigatorRT, clear: true, clearColor: [0, 0, 0, 0], transform,
      });
      if (foil?.reuse) {
        const { canvas, ctx, image } = foil.reuse;
        image.data.set(this.renderer.extract.pixels({ target: this.navigatorRT }).pixels);
        ctx.putImageData(image, 0, 0);
        return canvas;
      }
      if (forNavigator) this.navigatorLastReadAt = performance.now();
      return this.renderer.extract.canvas({ target: this.navigatorRT }) as HTMLCanvasElement;
    } finally {
      while (restore.length) restore.pop()!();
    }
  }

  /**
   * Draws the low-res composite proxy into `targetCanvas` (long side `maxSide`). The frame is cached per
   * paper mode and only re-rendered when the visible layers change; it is built at the largest size an
   * open view holds (retainPreviewResolution), so the navigator and the New View share one render.
   */
  public renderNavigatorPreview(targetCanvas: HTMLCanvasElement, maxSide = 280, options: NavigatorPreviewOptions = {}): boolean {
    if (this.destroyed || this.isContextLost() || this.replaying || !Number.isFinite(maxSide) || maxSide < 1) return false;
    try {
      if (this.infinite) {
        const paper = options.paper ?? this.paperVisible;
        const key = `infinite:${this.getVisibleCompositeVersion()}:${maxSide}:${paper}`;
        const slot = this.navigatorSlot(paper ? 'on' : 'off');
        if (slot.canvas && slot.key === key) return this.copyNavigatorFrame(targetCanvas, slot.canvas, key);
        const frame = this.infinitePreview(maxSide, paper);
        if (!frame) return false;
        this.storeNavigatorFrame(slot, frame, key, true);
        return this.copyNavigatorFrame(targetCanvas, frame, key);
      }
      const longSide = Math.max(this.canvasWidth, this.canvasHeight);
      const fit = (side: number) => {
        const s = Math.min(1, side / longSide);
        return { scale: s, w: Math.max(1, Math.round(this.canvasWidth * s)), h: Math.max(1, Math.round(this.canvasHeight * s)) };
      };
      let buildSide = maxSide;
      for (const held of this.previewSideHolds.values()) buildSide = Math.max(buildSide, held);
      const { scale, w: tw, h: th } = fit(buildSide);
      const out = fit(maxSide);
      const mode: NavigatorPaperMode = options.paper === undefined
        ? 'asIs'
        : options.paper ? (this.paperVisible ? 'asIs' : 'on') : 'off';
      const slot = this.navigatorSlot(mode);
      const key = this.navigatorKey(mode, tw, th);
      const copy = (source: HTMLCanvasElement, frameKey: string) => this.copyNavigatorFrame(targetCanvas, source, frameKey, out.w, out.h);
      if (slot.buildKey && slot.buildKey !== key) {
        slot.buildEpoch++;
        slot.buildKey = '';
      }
      if (slot.canvas && slot.complete && slot.key === key) return copy(slot.canvas, key);
      if (!this.hasVisibleColdTiles()) {
        if (!this.canReadNavigator()) return slot.canvas ? copy(slot.canvas, slot.key) : false;
        if (slot.buildKey) {
          slot.buildEpoch++;
          slot.buildKey = '';
        }
        this.storeNavigatorFrame(slot, this.renderNavigatorFrame(tw, th, scale, true, undefined, mode, true), key, true);
        return copy(slot.canvas!, key);
      }
      if (!slot.buildKey) this.scheduleNavigatorFullBuild(mode, key, tw, th, scale);
      const cache = slot.canvas;
      if (cache?.width === tw && cache.height === th && slot.complete) return copy(cache, slot.key);
      const partialKey = `partial:${key}`;
      if (slot.key !== partialKey) {
        if (!this.canReadNavigator()) return cache ? copy(cache, slot.key) : false;
        this.storeNavigatorFrame(slot, this.renderNavigatorFrame(tw, th, scale, false, undefined, mode, true), partialKey, false);
      }
      return copy(slot.canvas!, partialKey);
    } catch {
      return false;
    }
  }

  /**
   * The whole picture, small, for looking at its foil from different sides: `draw` gives it as a card
   * leaning `x` to the right and `y` up (-1 to 1) shows it. null: the picture changed meanwhile.
   */
  /** The longest side a foil view can have here: each layer that is not on the GPU needs two copies of its own (pixels and texture) */
  public foilViewLimit(): number {
    let cold = 0;
    for (const item of this.layersMap.values()) if ((item.shown || item.model.layerType === 'mask') && this.getColdPreviewTiles(item).size) cold++;
    const constrained = this.deviceProfile.isConstrained, long = Math.max(this.canvasWidth, this.canvasHeight), short = Math.min(this.canvasWidth, this.canvasHeight);
    const pixels = FOIL_VIEW_BYTES[constrained ? 'constrained' : 'usual'] / 8 / Math.max(1, cold);
    return Math.floor(Math.min(this.maxTextureSize, constrained ? 1920 : 3840, Math.sqrt(pixels * (long / short))));
  }

  private foilBase(tw: number, th: number): FoilFrame['base'] | null {
    this.layersContainer.sortChildren();
    const nodes = [...this.layersContainer.children];
    const indices = new Map<Container, number>(nodes.map((node, i) => [node, i]));
    const byId = new Map<string, number>();
    const descriptors = nodes.map(() => ({ children: [] as { effects: LayerEffectsMeta | null | undefined }[], clipToBelow: false }));
    const register = (model: LayerModel, display: Container) => {
      let top = display;
      while (top.parent && top.parent !== this.layersContainer) top = top.parent;
      const index = indices.get(top);
      if (index === undefined) return;
      byId.set(model.id, index);
      descriptors[index].children.push({ effects: this.effectsOf(model) });
      if (top === display && model.clipToBelow) descriptors[index].clipToBelow = true;
    };
    for (const item of this.layersMap.values()) register(item.model, item.display);
    for (const [id, group] of this.isolatedGroups) {
      const model = this.hierarchy.byId.get(id);
      if (model) register(model, group.container);
    }
    let cut = findStaticBaseCutoff(descriptors);
    if (cut < 0) return null; // No foil: keep the first extracted canvas.
    // A clip base need not be adjacent (mask and sample sprites can intervene).
    // Scoped adjustments render individual members; whole-stack ones read the merged target.
    let before: number;
    do {
      before = cut;
      for (const [id, index] of byId) {
        if (index < cut) continue;
        const model = this.hierarchy.byId.get(id);
        const clip = model && this.hierarchy.clipBase(model);
        if (clip) cut = Math.min(cut, byId.get(clip.id) ?? 0);
        for (const dep of this.layersMap.get(id)?.adjust?.dependencyIds ?? []) {
          cut = Math.min(cut, byId.get(dep) ?? 0);
        }
      }
    } while (cut !== before && cut >= 2);
    if (cut < 2) return undefined;
    const target = RenderTexture.create({ width: tw, height: th, resolution: 1 });
    const sprite = new Sprite(target);
    sprite.width = this.canvasWidth;
    sprite.height = this.canvasHeight;
    const items = new Set([...this.layersMap.values()].filter(item =>
      item.model.layerType === 'mask' || (byId.get(item.model.id) ?? cut) >= cut));
    const groups = new Set([...this.isolatedGroups.keys()].filter(id => (byId.get(id) ?? cut) >= cut));
    return { target, sprite, below: nodes.slice(0, cut), above: nodes.slice(cut), items, groups, baked: false };
  }

  public async openFoilView(maxSide: number, wanted: () => boolean = () => true, options: { reuse?: boolean } = {}): Promise<{ version: string; draw: (x: number, y: number) => HTMLCanvasElement | null; close: () => void } | null> {
    if (this.destroyed || this.isContextLost() || this.replaying) return null;
    const scale = Math.min(1, maxSide / Math.max(this.canvasWidth, this.canvasHeight));
    const tw = Math.max(1, Math.round(this.canvasWidth * scale)), th = Math.max(1, Math.round(this.canvasHeight * scale));
    const version = this.getVisibleCompositeVersion(), previews = new Map<LayerItem, NavigatorLayerPreview>();
    const foil: FoilFrame = {};
    const session = retainFoilTiltCache();
    let closed = false, still: HTMLCanvasElement | null = null;
    const close = () => {
      if (closed) return;
      closed = true;
      releaseFoilTiltCache(session);
      foil.base?.sprite.destroy();
      foil.base?.target.destroy(true);
      const output = still ?? foil.reuse?.canvas;
      if (output) output.width = output.height = 0;
      for (const { canvas, kept } of previews.values()) {
        kept?.texture.destroy(true);
        canvas.width = canvas.height = 0;
      }
      previews.clear();
    };
    const usable = () => !closed && !this.destroyed && !this.isContextLost() && !this.replaying &&
      version === this.getVisibleCompositeVersion();
    try {
      const base = this.foilBase(tw, th);
      if (base) foil.base = base;
      if (options.reuse) {
        const canvas = document.createElement('canvas');
        canvas.width = tw;
        canvas.height = th;
        const ctx = canvas.getContext('2d')!;
        foil.reuse = { canvas, ctx, image: ctx.createImageData(tw, th) };
      }
      if (base !== null) foil.preparing = foil.reuse?.canvas ?? document.createElement('canvas');
      const first = await this.buildColdPreview(tw, th, scale, () => wanted() && usable(), 'asIs', false, previews, foil);
      if (!first) {
        close();
        return null;
      }
      foil.preparing = undefined;
      // Baked pixels no longer need per-layer CPU images or uploaded cold tiles.
      for (const [item, preview] of previews) {
        if (base === undefined || base?.items.has(item)) continue;
        preview.kept?.texture.destroy(true);
        preview.canvas.width = preview.canvas.height = 0;
        previews.delete(item);
      }
      if (base === null) still = first;
      else if (!options.reuse) first.width = first.height = 0;
      return {
        version, close,
        draw: (x, y) => {
          if (!usable()) {
            close();
            return null;
          }
          if (still) {
            if (options.reuse) return still;
            const copy = still.cloneNode(false) as HTMLCanvasElement;
            copy.getContext('2d')!.drawImage(still, 0, 0);
            return copy;
          }
          return withTurnedFoil(x, y, () => this.withoutGuides(() =>
            this.renderNavigatorFrame(tw, th, scale, true, previews, 'asIs', false, true, foil)), session);
        },
      };
    } catch (error) {
      close();
      throw error;
    }
  }

  /**
   * 局部高解析即時渲染（供分割副視口使用）：直接以目標像素尺寸渲染可視區域，
   * 無論畫布多大或放大倍率多高皆保持銳利，且可選擇即時包含筆刷預覽。
   */
  public renderViewportRegion(
    targetCanvas: HTMLCanvasElement,
    region: { x: number; y: number; w: number; h: number },
    options: { paper?: boolean; includePreview?: boolean } = {},
  ): boolean {
    if (this.destroyed || this.isContextLost() || this.replaying) return false;
    const tw = Math.max(1, Math.min(this.maxTextureSize, Math.round(targetCanvas.width)));
    const th = Math.max(1, Math.min(this.maxTextureSize, Math.round(targetCanvas.height)));
    const rw = Math.max(1, region.w);
    const rh = Math.max(1, region.h);
    if (!Number.isFinite(region.x) || !Number.isFinite(region.y) || !Number.isFinite(rw) || !Number.isFinite(rh)) return false;

    try {
      if (this.splitRegionRT?.width !== tw || this.splitRegionRT.height !== th) {
        this.splitRegionRT?.destroy(true);
        this.splitRegionRT = RenderTexture.create({ width: tw, height: th, resolution: 1 });
      }
      const restore: (() => void)[] = [];
      const includePreview = options.includePreview !== false;
      const hiddenDisplays = includePreview
        ? [this.filterOverlaySprite, this.wrapAroundContainer, this.wrapShapeOverlay, ...this.sandwichCache.getOverlaySprites()]
        : [this.previewContainer, this.filterOverlaySprite, this.wrapAroundContainer, this.wrapShapeOverlay, ...this.sandwichCache.getOverlaySprites()];
      try {
        for (const display of hiddenDisplays) {
          if (!display?.visible) continue;
          display.visible = false;
          restore.push(() => { display.visible = true; });
        }
        if (options.paper !== undefined) {
          const wantPaper = options.paper;
          if (this.backgroundGraphic && this.backgroundGraphic.visible !== wantPaper) {
            const prev = this.backgroundGraphic.visible;
            this.backgroundGraphic.visible = wantPaper;
            restore.push(() => { this.backgroundGraphic!.visible = prev; });
          }
          if (this.paperCheckerGraphic && this.paperCheckerGraphic.visible) {
            this.paperCheckerGraphic.visible = false;
            restore.push(() => { this.paperCheckerGraphic!.visible = true; });
          }
        }
        for (const display of [...this.sandwichCache.getStackHidden(), ...this.filterUnderlay]) {
          if (display.destroyed || display.renderable) continue;
          display.renderable = true;
          restore.push(() => { display.renderable = false; });
        }
        for (const item of this.layersMap.values()) {
          if (!item.shown && item.model.layerType !== 'mask') continue;
          for (const { sprite } of item.gpu?.values() ?? []) {
            if (sprite.visible) continue;
            sprite.visible = true;
            restore.push(() => { sprite.visible = false; });
          }
        }

        const scaleX = tw / rw;
        const scaleY = th / rh;
        this.refreshGroupSamples({ x: region.x, y: region.y, w: rw, h: rh }, Math.min(scaleX, scaleY), true);
        const transform = new Matrix().translate(-region.x, -region.y).scale(scaleX, scaleY);
        this.renderer.render({
          container: this.rootContainer,
          target: this.splitRegionRT,
          clear: true,
          clearColor: [0, 0, 0, 0],
          transform,
        });
        const extracted = this.renderer.extract.canvas({ target: this.splitRegionRT }) as HTMLCanvasElement;
        const ctx = targetCanvas.getContext('2d');
        if (!ctx) return false;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(extracted, 0, 0, targetCanvas.width, targetCanvas.height);
        ctx.restore();
        return true;
      } finally {
        while (restore.length) restore.pop()!();
      }
    } catch {
      return false;
    }
  }

  private infinitePreview(maxSide: number, paper: boolean): HTMLCanvasElement | null {
    const bounds = this.getContentBounds();
    if (!bounds) return null;
    const { x, y, width: w, height: h } = bounds;
    const scale = Math.min(1, maxSide / Math.max(w, h));
    const target = RenderTexture.create({ width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)), resolution: 1 });
    try {
      this.withoutGuides(() => this.renderCompositeChunk(target, { x, y, w, h }, paper));
      return this.renderer.extract.canvas({ target }) as HTMLCanvasElement;
    } finally { target.destroy(true); }
  }

  /** Small JPEG of the whole canvas (background + visible layers) for the canvas switcher. */
  public getCanvasThumbnail(maxSide = 480, options: CanvasThumbnailOptions = {}): string | null {
    if (this.isContextLost()) return null;
    this.updateAdjustmentScopes(true); // whole-canvas scope composites for adjustment layers
    const previewVisible = this.previewContainer.visible;
    try {
      if (this.infinite) return this.infinitePreview(maxSide, this.paperVisible)?.toDataURL(options.mimeType ?? 'image/jpeg', options.quality ?? 0.82) ?? null;
      const w = this.canvasWidth;
      const h = this.canvasHeight;
      const scale = Math.min(1, maxSide / Math.max(w, h));
      const tw = Math.max(1, Math.round(w * scale));
      const th = Math.max(1, Math.round(h * scale));
      // Drawn straight at thumbnail size: a canvas-sized intermediate is 305 MB at 10000×8000
      const small = RenderTexture.create({ width: tw, height: th, resolution: 1 });
      // Live remote-stroke previews are not part of the picture
      this.previewContainer.visible = false;
      this.withoutGuides(() => this.withAllTilesVisible(() => {
        this.refreshGroupSamples({ x: 0, y: 0, w, h }, scale, true);
        this.renderer.render({ container: this.rootContainer, target: small, clear: true, clearColor: [0, 0, 0, 0], transform: new Matrix().scale(scale, scale) });
      }, options.coldTiles));
      const out = this.renderer.extract.canvas({ target: small }) as HTMLCanvasElement;
      const url = out.toDataURL(options.mimeType ?? 'image/jpeg', options.quality ?? 0.82);
      small.destroy(true);
      return url;
    } catch (err) {
      console.warn('[LayerManager] Canvas thumbnail failed:', err);
      return null;
    } finally {
      this.previewContainer.visible = previewVisible;
    }
  }

  /**
   * Low-resolution premultiplied RGBA pixels of either one layer or the visible composite,
   * drawn directly at thumbnail scale (<= 96×96 ≈ 36 KB) so the Filter Library never allocates
   * a full-canvas buffer even on 10000×8000 canvases.
   */
  public async readFilterThumbnailPixels(
    layerId: string | null,
    includeBackground = false,
    maxSide = 96,
  ): Promise<{ pixels: Uint8Array; width: number; height: number; origWidth: number; origHeight: number } | null> {
    if (this.isContextLost()) return null;
    this.updateAdjustmentScopes(true);
    const w = this.canvasWidth;
    const h = this.canvasHeight;
    if (w <= 0 || h <= 0) return null;
    const { width: tw, height: th } = computeSafeTextureScale(w, h, Math.min(maxSide, this.maxTextureSize), this.maxScopePixels);
    const small = RenderTexture.create({ width: tw, height: th, resolution: 1 });
    const previewVisible = this.previewContainer.visible;
    const overlayVisible = this.filterOverlaySprite?.visible ?? false;
    this.previewContainer.visible = false;
    if (this.filterOverlaySprite) this.filterOverlaySprite.visible = false;
    try {
      const clearColor = includeBackground ? this.parseCssColorRgba(this.lastBgColor) : [0, 0, 0, 0];
      const item = layerId ? this.layersMap.get(layerId) : null;
      if (item) {
        const holder = new Container();
        const temporary: Texture[] = [];
        this.populateThumbContainer(item, holder, temporary, tw, th);
        this.renderer.render({ container: holder, target: small, clear: true, clearColor });
        holder.destroy({ children: true });
        temporary.forEach((t) => t.destroy(true));
      } else this.renderCompositeChunk(small, { x: 0, y: 0, w, h }, includeBackground);
      if (this.reader) {
        const [pixels] = await this.reader(small, [{ x: 0, y: 0, w: tw, h: th }]);
        return { pixels, width: tw, height: th, origWidth: w, origHeight: h };
      }
      const extracted = this.renderer.extract.canvas({ target: small }) as HTMLCanvasElement;
      const ctx = extracted.getContext('2d');
      if (!ctx) return null;
      const raw = ctx.getImageData(0, 0, tw, th).data;
      const premul = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i += 4) {
        const a = raw[i + 3];
        if (!a) continue;
        if (a === 255) {
          premul[i] = raw[i]; premul[i + 1] = raw[i + 1]; premul[i + 2] = raw[i + 2]; premul[i + 3] = 255;
        } else {
          premul[i] = ((raw[i] * a + 127) / 255) | 0;
          premul[i + 1] = ((raw[i + 1] * a + 127) / 255) | 0;
          premul[i + 2] = ((raw[i + 2] * a + 127) / 255) | 0;
          premul[i + 3] = a;
        }
      }
      return { pixels: premul, width: tw, height: th, origWidth: w, origHeight: h };
    } catch (err) {
      console.warn('[LayerManager] Filter thumbnail read failed:', err);
      return null;
    } finally {
      this.previewContainer.visible = previewVisible;
      if (this.filterOverlaySprite) this.filterOverlaySprite.visible = overlayVisible;
      small.destroy(true);
    }
  }

  /** Full-size picture as shown (background, masks, current animation frames), for GIF / video / sequence / cel export */
  public renderCompositeCanvas(options?: { transparent?: boolean; rect?: Rect; padding?: number }): HTMLCanvasElement {
    if (this.isContextLost()) throw new Error('繪圖裝置已中斷，請恢復後再匯出。');
    const bounds = this.infinite && !options?.rect ? this.getContentBounds() : null;
    const padding = options?.padding ?? 0;
    if (!Number.isSafeInteger(padding) || padding < 0) throw new RangeError('留白必須是非負整數像素。');
    const { x, y, w, h } = options?.rect ?? (bounds ? {
      x: bounds.x - padding, y: bounds.y - padding, w: bounds.width + padding * 2, h: bounds.height + padding * 2,
    } : { x: 0, y: 0, w: this.canvasWidth, h: this.canvasHeight });
    assertSafeCanvasSize(w, h);
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x < this.minPixel || y < this.minPixel ||
        x + w > this.worldRight || y + h > this.worldBottom) throw new RangeError('輸出框超出畫布座標範圍。');
    if (this.deviceProfile.isConstrained && w * h > 16_777_216) {
      throw new RangeError('Composite export exceeds the canvas pixel budget on this device');
    }
    this.refreshGroupSamples();
    this.updateAdjustmentScopes(true); // whole-canvas scope composites for adjustment layers
    let totalCold = 0;
    for (const item of this.layersMap.values()) {
      if (item.shown || item.model.layerType === 'mask') totalCold += item.coldTiles.size;
    }
    const savedDepthScales: Array<{ filter: DepthBlurFilter; lowRes: boolean }> = [];
    for (const item of this.layersMap.values()) {
      if (item.depthBlurFilter && (item.model as LayerModel & { renderDepthLowRes?: boolean }).renderDepthLowRes) {
        savedDepthScales.push({ filter: item.depthBlurFilter, lowRes: true });
        item.depthBlurFilter.setPreviewScale(1);
      }
    }
    const restoreDepthScales = () => {
      for (const s of savedDepthScales) s.filter.setPreviewScale(s.lowRes ? 0.5 : 1);
    };
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const ctx = out.getContext('2d');
    if (!ctx || ctx.isContextLost?.()) {
      restoreDepthScales();
      throw new Error('無法配置匯出畫布，請縮小輸出框或分區匯出。');
    }
    if (options?.rect || !this.allowFullCanvasTextures || this.isolatedGroups.size || totalCold > FULL_COMPOSITE_COLD_LIMIT) {
      const target = RenderTexture.create({ width: 1, height: 1, resolution: 1 });
      try {
        for (const part of this.compositeChunks({ x, y, w, h })) {
          target.resize(part.w, part.h);
          this.renderCompositeChunk(target, part, !options?.transparent);
          putPremultipliedPixels(ctx, { ...part, x: part.x - x, y: part.y - y }, this.read(target, 0, 0, part.w, part.h));
        }
      } finally {
        target.destroy(true);
        restoreDepthScales();
      }
      return out;
    }

    const rt = this.ensureComposite();
    const overlay = this.filterOverlaySprite;
    const overlayVisible = overlay?.visible ?? false;
    if (overlay) overlay.visible = false;
    try {
      const clearColor = options?.transparent ? [0, 0, 0, 0] : this.parseCssColorRgba(this.lastBgColor);
      this.withAllTilesVisible(() => {
        this.renderer.render({ container: this.layersContainer, target: rt, clear: true, clearColor });
      }, true);
      for (let y = 0; y < h; y += TS) {
        const rows = Math.min(TS, h - y);
        putPremultipliedPixels(ctx, { x: 0, y, w, h: rows }, previewPixels(this.read(rt, 0, y, w, rows), w, rows));
      }
      return out;
    } finally {
      if (overlay) overlay.visible = overlayVisible;
      restoreDepthScales();
    }
  }

  private destroyItem(item: LayerItem) {
    this.clearDiskEdits(item);
    this.flushPendingReads();
    this.dropPicture(item);
    if (this.filterOverlayLayerId === item.model.id) this.setFilterOverlay(null);
    this.dropSparsePreview(item);
    this.dropSparseMaskSample(item);
    if (this.job?.item === item) this.abortJob();
    item.destroyed = true;
    this.sandwichCache.getColdTileSwap().forgetMap(item.coldTiles);
    this.sandwichCache.getColdTileSwap().forgetMap(item.cpu);
    item.coldTiles.clear();
    item.cleanCache.clear();
    item.display.parent?.removeChild(item.display);
    item.maskFilters?.forEach((f) => f.destroy());
    item.screentoneFilter?.destroy();
    item.filterMaskFilters?.forEach((f) => f.destroy());
    item.filterMaskFilters = undefined;
    item.filterMaskKey = undefined;
    item.depthBlurFilter?.destroy();
    item.depthBlurFilter = null;
    item.motionBlurFilter?.destroy();
    item.motionBlurFilter = null;
    this.dropGhostCopies(item);
    item.layerColorFilter?.destroy();
    item.layerEffectsFilter?.destroy();
    item.effectsOpacity?.destroy();
    item.effectsOpacity = null;
    item.blendFilter?.filter.destroy();
    if (item.adjust) {
      item.display.filters = null;
      this.releaseAdjustmentScope(item.adjust);
      item.adjust.filter.destroy();
      item.adjust = null;
    }
    item.rt?.destroy(true);
    item.pp?.destroy(true);
    item.rt = null;
    item.pp = null;
    this.dropGpuTiles(item);
    const held = this.heldBakSlots.get(item.model.id);
    if (held) {
      for (const s of held) this.atlas.free(s);
      this.heldBakSlots.delete(item.model.id);
    }
    this.pendingBakReads.delete(item.model.id);
    const heldAfter = this.heldAfterSlots.get(item.model.id);
    if (heldAfter) {
      for (const s of heldAfter) this.atlas.free(s);
      this.heldAfterSlots.delete(item.model.id);
    }
    this.pendingAfterSlots.delete(item.model.id);
    item.cpu = null;
    this.dropDeformMesh(item);
    item.display.destroy({ children: true });
  }

  private dropDeformMesh(item: LayerItem) {
    if (item.deformMesh) {
      item.deformMesh.parent?.removeChild(item.deformMesh);
      item.deformMesh.destroy();
      item.deformMesh = null;
    }
    if (item.deformMeshGeom) {
      item.deformMeshGeom.destroy(true);
      item.deformMeshGeom = null;
    }
    item.deformMeshHash = undefined;
    item.deformMeshKey = undefined;
    item.deformVertexCount = 0;
    item.deformIndexCount = 0;
    if (item.picture) item.picture.sprite.visible = true;
    item.sprite.visible = true;
  }

  public onMeshReady: (() => void) | null = null;

  private syncDeformMesh(item: LayerItem, rd: RenderDeformPayload | undefined) {
    if (!rd) {
      if (item.deformMesh || item.deformMeshGeom) this.dropDeformMesh(item);
      return;
    }
    if (!rd.positions || !rd.uvs || !rd.indices) {
      if (!this.deformPending.has(rd.hash)) {
        this.deformPending.add(rd.hash);
        const loader = rd.kind === 'skin' ? loadRigSkin(rd.hash) : loadDeformMesh(rd.hash);
        void loader.then(mesh => {
          this.deformPending.delete(rd.hash);
          if (this.destroyed || !mesh) return;
          this.onMeshReady?.();
          this.onStageChange?.();
        }, () => this.deformPending.delete(rd.hash));
      }
      return;
    }
    if (this.isContextLost() || !this.allowFullCanvasTextures) return;
    const rt = item.picture?.sprite.texture ?? item.renderTexture;
    const vCount = rd.positions.length / 2;
    const iCount = rd.indices.length;
    if (vCount < 3 || iCount < 3) {
      this.dropDeformMesh(item);
      return;
    }
    if (
      !item.deformMesh ||
      !item.deformMeshGeom ||
      item.deformMeshHash !== rd.hash ||
      item.deformVertexCount !== vCount ||
      item.deformIndexCount !== iCount
    ) {
      this.dropDeformMesh(item);
      const geom = new MeshGeometry({
        positions: new Float32Array(rd.positions),
        uvs: new Float32Array(rd.uvs),
        indices: new Uint32Array(rd.indices),
      });
      const mesh = new Mesh({ geometry: geom, texture: rt });
      mesh.label = 'lumina-deform-mesh';
      mesh.state.culling = false;
      item.deformMeshGeom = geom;
      item.deformMesh = mesh;
      item.deformMeshHash = rd.hash;
      item.deformVertexCount = vCount;
      item.deformIndexCount = iCount;
      item.deformMeshKey = rd.key;
      (item.picture ? item.display : item.pixels).addChild(mesh);
    } else if (item.deformMeshKey !== rd.key) {
      const posBuf = item.deformMeshGeom.getBuffer('aPosition');
      if (posBuf && posBuf.data.length === rd.positions.length) {
        (posBuf.data as Float32Array).set(rd.positions);
        posBuf.update();
      } else {
        item.deformMeshGeom.positions = new Float32Array(rd.positions);
      }
      item.deformMeshKey = rd.key;
    }
    if (item.deformMesh.texture !== rt) item.deformMesh.texture = rt;
    if (item.picture) item.picture.sprite.visible = false;
    item.deformMesh.visible = true;
    item.sprite.visible = false;
    item.stackRevision++;
  }

  private dropGhostCopies(item: LayerItem) {
    if (!item.ghostContainer) return;
    item.ghostContainer.parent?.removeChild(item.ghostContainer);
    for (const child of item.ghostContainer.children) {
      if (child instanceof Mesh) {
        child.geometry.destroy(true);
      }
    }
    item.ghostContainer.destroy({ children: true });
    item.ghostContainer = null;
  }

  private syncGhostCopies(
    item: LayerItem,
    ghosts: ReadonlyArray<RenderGhostCopy> | undefined,
    parent: Container,
    layerAlpha: number
  ) {
    if (!ghosts || ghosts.length === 0 || this.isContextLost() || !this.allowFullCanvasTextures) {
      this.dropGhostCopies(item);
      return;
    }
    const tex = item.rt ?? (item.model.layerType !== 'group' ? item.renderTexture : null);
    if (!tex) {
      this.dropGhostCopies(item);
      return;
    }
    // Rebuild lightweight references (zero texture copy; shares `item.rt`)
    this.dropGhostCopies(item);
    const holder = new Container();
    holder.label = 'lumina-ghost-copies';
    holder.zIndex = item.display.zIndex - 0.001;
    // Draw oldest ghosts first so newer ones appear on top
    for (let i = ghosts.length - 1; i >= 0; i--) {
      const g = ghosts[i];
      if (g.deformPositions && g.deformUvs && g.deformIndices) {
        const geom = new MeshGeometry({
          positions: new Float32Array(g.deformPositions),
          uvs: new Float32Array(g.deformUvs),
          indices: new Uint32Array(g.deformIndices),
        });
        const mesh = new Mesh({ geometry: geom, texture: tex });
        mesh.state.culling = false;
        mesh.alpha = Math.max(0, Math.min(1, g.opacity * layerAlpha));
        if (g.tintColor !== undefined) mesh.tint = g.tintColor;
        if (g.transform && !g.transform.isIdentity) {
          mesh.setFromMatrix(new Matrix(g.transform.a, g.transform.b, g.transform.c, g.transform.d, g.transform.tx, g.transform.ty));
        }
        holder.addChild(mesh);
      } else {
        const sp = new Sprite(tex);
        sp.alpha = Math.max(0, Math.min(1, g.opacity * layerAlpha));
        if (g.tintColor !== undefined) sp.tint = g.tintColor;
        if (g.transform && !g.transform.isIdentity) {
          sp.setFromMatrix(new Matrix(g.transform.a, g.transform.b, g.transform.c, g.transform.d, g.transform.tx, g.transform.ty));
        }
        holder.addChild(sp);
      }
    }
    parent.addChild(holder);
    item.ghostContainer = holder;
  }

  public isContextLost(): boolean {
    return this.contextRecovery.isContextLost(this.renderer);
  }

  // Some texture getters are non-nullable. This placeholder is never submitted to the retired renderer.
  private inactiveTexture(): RenderTexture {
    return this.contextRecovery.inactiveTexture();
  }

  private stopBackgroundWork() {
    this.backupLayers?.clear();
    this.hydrateEpoch++;
    this.clearHydrateSchedule();
    this.hydrateUpload = null;
    this.hydrateInFlight = false;
    if (this.sharpMipTimer !== null) clearTimeout(this.sharpMipTimer);
    if (this.coldRamTimer !== null) clearTimeout(this.coldRamTimer);
    this.sharpMipTimer = null;
    this.sandwichCache.clearNavigationDraftTimer();
    clearInterval(this.tickTimer);
    this.thumbnailService.stop();
    this.navigatorResidentStrokeId = null;
    this.navigatorRefreshPending = false;
    for (const slot of this.navigatorSlots.values()) {
      slot.buildEpoch++;
      slot.buildKey = '';
    }
    this.abortJob();
  }

  public handleContextLost(): LayerContextRecoverySnapshot {
    return this.contextRecovery.captureAndRelease(this.layersMap, this.preview, {
      stopBackgroundWork: () => this.stopBackgroundWork(),
      releaseStackCache: () => this.releaseStackCache(),
      onMipsLost: () => this.mips.handleContextLost(),
      onAtlasLost: () => {
        this.dirtyGutters?.clear();
        this.atlas.handleContextLost();
      },
    });
  }

  public destroy() {
    if (this.destroyed) return;
    try { this.paperTextureOverlay?.destroy(); } catch {}
    this.paperTextureOverlay = null;
    if (!this.contextRecovery.lost && this.isContextLost()) this.handleContextLost();
    this.flushPendingReads();
    this.destroyed = true;
    for (const item of this.layersMap.values()) this.clearDiskEdits(item);
    this.stopBackgroundWork();
    this.thumbnailService.destroy(this.contextRecovery.lost);
    if (this.contextRecovery.lost) {
      this.animCel.resetOnDestroy();
      void this.sandwichCache.disposeSwap();
      this.layersMap.clear();
      this.isolatedGroups.clear();
      this.sparseMaskSamples.clear();
      this.sparsePreviews.clear();
      this.previewPainters.clear();
      this.previewParticlePool = [];
      this.filterUnderlay.clear();
      this.heldBakSlots.clear();
      this.pendingBakReads.clear();
      this.heldAfterSlots.clear();
      this.pendingAfterSlots.clear();
      this.pendingReadCount = 0;
      this.reader = null;
      this.onFlushReads = undefined;
      this.onThumbnail = this.onStageChange = this.onNavigatorChange = null;
      this.compositeRT = this.navigatorRT = this.splitRegionRT = this.wrapRT = null;
      this.contextRecovery.resetOnDestroy();
      this.filterOverlaySprite = this.paperCheckerGraphic = null;
      this.resetNavigatorSlots();
      try { this.rootContainer.destroy({ children: true }); } catch {}
      return;
    }
    this.releaseStackCache();
    this.releaseWrapAroundView();
    this.setFilterOverlay(null);
    this.compositeRT?.destroy(true);
    this.compositeRT = null;
    this.navigatorRT?.destroy(true);
    this.navigatorRT = null;
    this.splitRegionRT?.destroy(true);
    this.splitRegionRT = null;
    this.resetNavigatorSlots();
    this.onNavigatorChange = null;
    for (const item of this.layersMap.values()) this.destroyItem(item);
    this.layersMap.clear();
    this.animCel.resetOnDestroy();
    void this.sandwichCache.disposeSwap();
    for (const entry of this.isolatedGroups.values()) this.destroyGroupView(entry);
    this.isolatedGroups.clear();
    this.previewParticlePool = [];
    for (const e of this.previewPainters.values()) {
      e.container.particleChildren.length = 0;
      e.container.destroy();
    }
    this.previewPainters.clear();
    this.dropGpuTiles(this.preview);
    this.heldBakSlots.clear();
    this.pendingBakReads.clear();
    this.heldAfterSlots.clear();
    this.pendingAfterSlots.clear();
    this.pendingReadCount = 0;
    this.mips.destroy();
    this.atlas.destroy();
    this.paperCheckerGraphic?.destroy({ texture: true, textureSource: true });
    this.paperCheckerGraphic = null;
    this.rootContainer.destroy({ children: true });
  }

  private createScreentoneFilter(density: number, angleRad: number, dotScale: number): ScreentoneFilter {
    return createScreentoneFilter(density, angleRad, dotScale, this.canvasWidth, this.canvasHeight, this.layersContainer);
  }

  public mapPixiBlendMode(blendMode: BlendMode): any {
    return mapPixiBlendMode(blendMode);
  }
}
