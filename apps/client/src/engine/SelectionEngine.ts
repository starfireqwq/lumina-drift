import { BufferImageSource, CanvasSource, Container, Graphics, Sprite, Texture } from 'pixi.js';
import {
  buildSelectionMaskBuffer, computeAntsDashPx, computeSelectionMaskWindow, resolveAntsStepIntervalMs,
  SelectionAntsFilter, shouldAnimateSelectionAnts, shouldRebuildSelectionWindow,
  type SelectionBounds, type SelectionMaskWindow,
} from './selectionAntsFilter';
import { smoothMaskBuffer } from './selectionAdvanced';
import { selectionMorphPool, SELECTION_MORPH_WORKER_MIN_PIXELS, type SelectionMorphOp } from './selectionMorphPool';
import {
  getEffectiveLassoRopeRadius,
  getLassoStabilizerConfig,
  stabilizeLassoPath,
  type LassoPoint,
  type LassoStabilizerConfig,
} from '../services/lassoStabilizer';
import {
  compressTileBuffer,
  contractSelectionMask,
  SPARSE_MASK_PIXEL_THRESHOLD, SparseSelectionMask, sparseMaskData,
  selectionMaskView, getSelectionMaskAlpha, sparseSnapshot,
  expandSelectionMask,
  floodFillMagicWand,
  offsetPolygon,
  rasterizeLassoMask,
  type SelectionMaskData,
  type SelectionSnapshot,
} from '@atelier/shared';
import {
  applyMaskRectPatch,
  applySelectionPostProcess,
  computeMaskBoundsAndCount,
  computeMaskBoundsAndCountInRect,
  computeMarqueeRect,
  featherMaskBuffer,
  rasterizeEllipseMask,
  rasterizeRectMask,
  readMaskSubRect,
  combineSelectionMasks,
  expandSelectionSnapshot,
  type SelectionCombineOpMode,
} from './selectionMaskOps';

export type SelectionCombineMode = SelectionCombineOpMode;
export type SelectionCreateOptions = { antialias?: boolean; featherRadius?: number };

export interface SelectionArea {
  type: 'lasso' | 'wand' | 'rect' | 'ellipse' | 'polygon';
  points: Array<{ x: number; y: number }>;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  tolerance?: number;
  contiguous?: boolean;
}

export class SelectionEngine {
  public rootContainer: Container;
  private selectionGraphic: Graphics;
  private selectionOverlaySprite: Sprite;
  private antsFilter: SelectionAntsFilter | null = null;
  private maskGraphic: Graphics;

  private activeSelection: SelectionArea | null = null;
  private maskMutationSeq = 0;
  private currentMask: SelectionMaskData | null = null;
  private get activeMaskData() { return this.currentMask; }
  private set activeMaskData(mask: SelectionMaskData | null) {
    this.maskMutationSeq++;
    this.currentMask = mask;
  }
  private quickMaskMode = false;
  private quickMaskBuf: Uint8Array | SparseSelectionMask | null = null;
  private quickMaskBefore: SelectionSnapshot | null = null;
  private quickMaskLast: { x: number; y: number; r: number } | null = null;
  private quickMaskAntiAlias = true;
  private quickMaskAdds = true;
  private quickMaskHardness = 0.85;
  private quickMaskOpacity = 1;
  // Persistent Quick Mask canvas + GPU texture for zero-alloc, dirty-rect 60fps brushing
  private qmCanvas: HTMLCanvasElement | null = null;
  private qmCtx: CanvasRenderingContext2D | null = null;
  private qmImgData: ImageData | null = null;
  private qmTexture: Texture | null = null;
  private qmStride = 1;
  private qmW = 0;
  private qmH = 0;
  private qmDirtyRect: { x0: number; y0: number; x1: number; y1: number } | null = null;
  private qmRafId: number | null = null;
  private qmActiveCount = 0;
  private qmMinX = 0;
  private qmMinY = 0;
  private qmMaxX = -1;
  private qmMaxY = -1;

  private isSelecting: boolean = false;
  private currentPoints: Array<{ x: number; y: number }> = [];
  /** The lasso as drawn; currentPoints is it after stabilization (防抖) */
  private rawLassoPoints: LassoPoint[] = [];
  private lassoStabilizerConfig: LassoStabilizerConfig = getLassoStabilizerConfig();
  private lassoCursor: { x: number; y: number } | null = null;
  private marquee: {
    kind: 'rect' | 'ellipse';
    start: { x: number; y: number };
    rect: ReturnType<typeof computeMarqueeRect>;
    /** Set when the marquee follows a perspective plane: the closed outline replaces the box */
    outline?: Array<{ x: number; y: number }> | null;
  } | null = null;
  private polygonPoints: Array<{ x: number; y: number }> = [];
  private polygonHover: { x: number; y: number } | null = null;

  // Animated marching ants state
  private animFrameId: number | null = null;
  private antPhase = 0;
  private lastAntFrame = 0;
  private displayResolution = 1;
  private viewportBounds: SelectionBounds | null = null;
  private cachedWindow: SelectionMaskWindow | null = null;
  private antsEnabled = true;
  private interactionTimer: ReturnType<typeof setTimeout> | null = null;
  private windowFocused = typeof document === 'undefined' || (document.hasFocus?.() ?? true);
  private readonly motionQuery = typeof window === 'undefined' ? null : window.matchMedia?.('(prefers-reduced-motion: reduce)');
  private readonly onFocus = () => {
    this.windowFocused = true;
    this.syncAntsAnimation();
  };
  private readonly onBlur = () => {
    this.windowFocused = false;
    this.syncAntsAnimation();
  };
  private onStageChange: (() => void) | null = null;

  private canvasWidth: number = 2048;
  private canvasHeight: number = 2048;

  constructor(width: number = 2048, height: number = 2048) {
    this.canvasWidth = width;
    this.canvasHeight = height;

    this.rootContainer = new Container();
    this.selectionGraphic = new Graphics();
    this.selectionOverlaySprite = new Sprite(Texture.EMPTY);
    this.selectionOverlaySprite.visible = false;
    this.maskGraphic = new Graphics();
    this.maskGraphic.containsPoint = (point: { x: number; y: number }) => this.isPointSelected(point.x, point.y);

    this.rootContainer.addChild(this.selectionOverlaySprite);
    this.rootContainer.addChild(this.selectionGraphic);
    if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', this.syncAntsAnimation);
    if (typeof window !== 'undefined') {
      window.addEventListener?.('focus', this.onFocus);
      window.addEventListener?.('blur', this.onBlur);
    }
    if (this.motionQuery?.addEventListener) this.motionQuery.addEventListener('change', this.syncAntsAnimation);
    else this.motionQuery?.addListener?.(this.syncAntsAnimation);
  }

  public setOnStageChange(cb: (() => void) | null) {
    this.onStageChange = cb;
  }

  public setCanvasDimensions(width: number, height: number) {
    if (width !== this.canvasWidth || height !== this.canvasHeight) this.maskMutationSeq++;
    this.canvasWidth = width;
    this.canvasHeight = height;
  }

  public getSelection(): SelectionArea | null {
    return this.activeSelection;
  }

  public getMaskData(): SelectionMaskData | null {
    return this.activeMaskData;
  }

  public getMaskArray(): Uint8Array | null {
    return this.activeMaskData ? selectionMaskView(this.activeMaskData) : null;
  }

  public hasSelection(): boolean {
    return this.activeMaskData !== null && this.activeMaskData.activePixelCount > 0;
  }

  public isPointSelected(x: number, y: number): boolean {
    const mask = this.activeMaskData;
    if (!mask || !mask.activePixelCount) return false;
    const px = Math.floor(x);
    const py = Math.floor(y);
    if (px < 0 || py < 0 || px >= mask.width || py >= mask.height) return false;
    return getSelectionMaskAlpha(mask, px, py) > 0;
  }

  public getMaskGraphic(): Graphics | null {
    return this.hasSelection() ? this.maskGraphic : null;
  }

  /**
   * True when (x, y) lies on the selection outline, within radius canvas px of it: somewhere in that
   * square both a selected and an unselected pixel (or the canvas edge) is found. Large radii (a zoomed
   * out view) are sampled on a grid so a hover check stays cheap.
   */
  public isNearSelectionEdge(x: number, y: number, radius: number): boolean {
    const mask = this.activeMaskData;
    if (!mask || !mask.activePixelCount) return false;
    // In Quick Mask mode, dragging anywhere on the painted red mask moves the Quick Mask with live preview
    if (this.quickMaskMode) {
      return this.isPointSelected(x, y);
    }
    const r = Math.max(1, Math.min(512, radius));
    const { bounds } = mask;
    if (x < bounds.minX - r || x > bounds.maxX + 1 + r || y < bounds.minY - r || y > bounds.maxY + 1 + r) return false;
    const step = Math.max(1, Math.floor(r / 12));
    let inside = false;
    let outside = false;
    for (let dy = -r; dy <= r; dy += step) {
      const py = Math.floor(y + dy);
      for (let dx = -r; dx <= r; dx += step) {
        const px = Math.floor(x + dx);
        const selected = px >= 0 && py >= 0 && px < mask.width && py < mask.height && getSelectionMaskAlpha(mask, px, py) > 0;
        if (selected) inside = true;
        else outside = true;
        if (inside && outside) return true;
      }
    }
    return false;
  }

  /** While the outline is dragged: draws it shifted by (dx, dy) canvas px without touching the mask. */
  public previewOffset(dx: number, dy: number) {
    this.rootContainer.position.set(Math.round(dx), Math.round(dy));
    this.onStageChange?.();
  }

  /** Temporarily hide/show the selection overlay (e.g. while TransformOverlay renders the live Quick Mask preview). */
  public setOverlayHidden(hidden: boolean) {
    this.rootContainer.visible = !hidden;
    this.syncAntsAnimation();
    this.onStageChange?.();
  }

  /**
   * Moves the selection (the outline only, not the pixels) by whole canvas px. The part pushed past
   * the canvas edge is dropped, as when a selection is drawn there.
   */
  public offsetSelection(dx: number, dy: number) {
    this.rootContainer.position.set(0, 0);
    const mask = this.activeMaskData;
    const ox = Math.round(dx);
    const oy = Math.round(dy);
    if (!mask || !mask.activePixelCount || (!ox && !oy)) {
      this.onStageChange?.();
      return;
    }
    const { width, height, data, bounds } = mask;
    if (mask.sparse) {
      const prev = this.activeSelection;
      const shifted = sparseMaskData(mask.sparse.translated(ox, oy));
      if (!shifted.activePixelCount) return this.clearSelection();
      this.activeMaskData = shifted;
      this.activeSelection = prev
        ? { ...prev, points: prev.points.map(p => ({ x: p.x + ox, y: p.y + oy })), bounds: shifted.bounds }
        : { type: 'lasso', points: [], bounds: shifted.bounds };
      this.renderActiveSelection();
      return;
    }
    const next = new Uint8Array(width * height);
    const minX = Math.max(0, bounds.minX + ox);
    const maxX = Math.min(width - 1, bounds.maxX + ox);
    const minY = Math.max(0, bounds.minY + oy);
    const maxY = Math.min(height - 1, bounds.maxY + oy);
    let count = 0;
    let nMinX = width, nMinY = height, nMaxX = -1, nMaxY = -1;
    if (minX <= maxX && minY <= maxY) {
      for (let y = minY; y <= maxY; y++) {
        const src = (y - oy) * width;
        const dst = y * width;
        for (let x = minX; x <= maxX; x++) {
          const v = data[src + x - ox];
          if (!v) continue;
          next[dst + x] = v;
          count++;
          if (x < nMinX) nMinX = x;
          if (x > nMaxX) nMaxX = x;
          if (y < nMinY) nMinY = y;
          if (y > nMaxY) nMaxY = y;
        }
      }
    }
    if (!count) {
      this.clearSelection();
      return;
    }
    const nextBounds = { minX: nMinX, minY: nMinY, maxX: nMaxX, maxY: nMaxY };
    this.activeMaskData = { width, height, data: next, bounds: nextBounds, activePixelCount: count };
    const prev = this.activeSelection;
    this.activeSelection = prev
      ? { ...prev, points: prev.points.map((p) => ({ x: p.x + ox, y: p.y + oy })), bounds: nextBounds }
      : { type: 'lasso', points: [], bounds: nextBounds };
    this.renderActiveSelection();
  }

  private thinLassoDraft = false;

  public startLasso(x: number, y: number, thinDraft = false) {
    this.thinLassoDraft = thinDraft;
    this.isSelecting = true;
    this.lassoStabilizerConfig = getLassoStabilizerConfig();
    const now = performance.now();
    this.lassoCursor = { x, y };
    this.rawLassoPoints = [{ x, y, time: now }];
    this.currentPoints = [{ x, y }];
    this.renderDraftLasso();
  }

  public addLassoPoint(x: number, y: number) {
    if (!this.isSelecting) return;
    this.lassoCursor = { x, y };
    const raw: LassoPoint[] = this.rawLassoPoints.length
      ? this.rawLassoPoints
      : this.currentPoints.map((pt) => ({ x: pt.x, y: pt.y }));
    const last = raw[raw.length - 1];
    if (Math.hypot(x - last.x, y - last.y) > 1.5) {
      raw.push({ x, y, time: performance.now() });
      this.rawLassoPoints = raw;
      this.currentPoints = this.lassoStabilizerConfig.strength > 0
        ? stabilizeLassoPath(raw, this.lassoStabilizerConfig)
        : raw.map((pt) => ({ x: pt.x, y: pt.y }));
      this.renderDraftLasso();
    }
  }

  public finishLasso(mode: SelectionCombineMode = 'replace', options?: SelectionCreateOptions): SelectionArea | null {
    if (!this.isSelecting || this.currentPoints.length < 3) {
      this.isSelecting = false;
      this.currentPoints = [];
      if (mode === 'replace') {
        // Left-clicking blank space with Lasso cancels any existing selection
        this.clearSelection();
        return null;
      }
      this.renderActiveSelection();
      return this.activeSelection;
    }
    this.isSelecting = false;

    const next = rasterizeLassoMask(this.currentPoints, this.canvasWidth, this.canvasHeight, options?.antialias);
    const mask = this.combine(applySelectionPostProcess(next, options?.featherRadius ?? 0), mode);
    if (mask.activePixelCount === 0) {
      this.currentPoints = [];
      this.clearSelection();
      return null;
    }
    this.activeMaskData = mask;

    this.activeSelection = {
      type: 'lasso',
      // A combined selection is no longer this one polygon
      points: mode === 'replace' ? [...this.currentPoints] : [],
      bounds: mask.bounds,
    };

    this.renderActiveSelection();
    return this.activeSelection;
  }

  /** Merges a new mask into the active one */
  private combine(next: SelectionMaskData, mode: SelectionCombineMode): SelectionMaskData {
    return combineSelectionMasks(this.activeMaskData, next, mode);
  }

  /**
   * Magic Wand Selection based on layer pixels, tolerance, and contiguous setting
   */
  public selectWand(
    layerPixels: Uint8Array | Uint8ClampedArray,
    x: number,
    y: number,
    tolerance: number = 32,
    contiguous: boolean = true,
    mode: SelectionCombineMode = 'replace',
    options?: SelectionCreateOptions,
  ): SelectionArea | null {
    const rawMask = floodFillMagicWand(
      layerPixels,
      this.canvasWidth,
      this.canvasHeight,
      x,
      y,
      tolerance,
      contiguous,
      this.largeCanvas,
    );
    return this.applyWandMask(rawMask, tolerance, contiguous, mode, options);
  }

  /**
   * Applies a magic wand mask (canvas-sized). Transparent areas are selectable like any colour;
   * Ctrl+D (or a click with another tool) still clears the selection.
   */
  public applyWandMask(
    rawMask: SelectionMaskData,
    tolerance: number,
    contiguous: boolean,
    mode: SelectionCombineMode = 'replace',
    options?: SelectionCreateOptions,
  ): SelectionArea | null {
    const mask = this.combine(applySelectionPostProcess(rawMask, options?.featherRadius ?? 0), mode);
    if (mask.activePixelCount === 0) {
      if (mode === 'replace') {
        this.clearSelection();
        return null;
      }
    }

    this.activeMaskData = mask;

    this.activeSelection = {
      type: 'wand',
      points: [],
      bounds: mask.bounds,
      tolerance,
      contiguous,
    };

    this.renderActiveSelection();
    return this.activeSelection;
  }

  /** Exports a compact LZ4-compressed bounding-box snapshot of the selection for Undo/Redo */
  public exportSnapshot(): SelectionSnapshot | null {
    const mask = this.activeMaskData;
    if (!mask || mask.activePixelCount <= 0) return null;
    const { minX, minY, maxX, maxY } = mask.bounds;
    const bw = Math.max(1, maxX - minX + 1);
    const bh = Math.max(1, maxY - minY + 1);
    if (mask.sparse) return sparseSnapshot(mask.sparse);
    const crop = new Uint8Array(bw * bh);
    for (let y = 0; y < bh; y++) {
      const srcOff = (minY + y) * mask.width + minX;
      crop.set(mask.data.subarray(srcOff, srcOff + bw), y * bw);
    }
    const { compression, data } = compressTileBuffer(crop, 'lz4');
    return {
      width: this.canvasWidth,
      height: this.canvasHeight,
      bounds: { ...mask.bounds },
      activePixelCount: mask.activePixelCount,
      compression: compression === 'raw' ? 'raw' : 'lz4',
      data,
    };
  }

  /** Restores a selection saved by exportSnapshot (null clears the selection), or combines it with the current one */
  public restoreSnapshot(snap: SelectionSnapshot | null | undefined, mode: SelectionCombineMode = 'replace') {
    const saved = snap && snap.activePixelCount > 0 ? expandSelectionSnapshot(snap, this.canvasWidth, this.canvasHeight) : null;
    const mask = saved && this.combine(saved, mode);
    if (!mask?.activePixelCount) {
      this.clearSelection();
      return;
    }
    this.activeMaskData = mask;
    this.activeSelection = { type: 'lasso', points: [], bounds: mask.bounds };
    this.renderActiveSelection();
  }

  public importSnapshot(snap: SelectionSnapshot | null, mode: SelectionCombineMode = 'replace') {
    this.restoreSnapshot(snap, mode);
  }

  public selectAll() {
    return this.selectRect(0, 0, this.canvasWidth, this.canvasHeight);
  }

  public setRectSelection(...args: Parameters<SelectionEngine['selectRect']>) { return this.selectRect(...args); }
  public setEllipseSelection(...args: Parameters<SelectionEngine['selectEllipse']>) { return this.selectEllipse(...args); }
  public setLassoSelection(...args: Parameters<SelectionEngine['selectPolygon']>) { return this.selectPolygon(...args); }

  private get largeCanvas() {
    return this.canvasWidth * this.canvasHeight > SPARSE_MASK_PIXEL_THRESHOLD;
  }

  private commitSparse(sparse: SparseSelectionMask, mode: SelectionCombineMode = 'replace') {
    const next = sparseMaskData(sparse);
    const mask = mode === 'replace' ? next : this.combine(next, mode);
    if (!mask.activePixelCount) return this.clearSelection();
    this.activeMaskData = mask;
    this.activeSelection = { type: 'lasso', points: [], bounds: mask.bounds };
    this.renderActiveSelection();
  }

  public async expandSelectionAsync(radius = 3) { return this.filterSelectionAsync('expand', radius); }
  public async contractSelectionAsync(radius = 3) { return this.filterSelectionAsync('contract', radius); }
  public async featherSelectionAsync(radius: number) { return this.filterSelectionAsync('feather', radius); }
  public async smoothSelectionAsync(radius: number) { return this.filterSelectionAsync('smooth', radius); }

  private async filterSelectionAsync(op: SelectionMorphOp, radius: number): Promise<boolean> {
    const mask = this.activeMaskData;
    if (!mask || !mask.activePixelCount) return false;
    const expectedSeq = this.maskMutationSeq;
    const morph = op === 'expand' || op === 'contract';
    const r = Math.min(morph ? 32 : op === 'smooth' ? 64 : Infinity, Math.round(radius));
    if (!morph && r < 1) return false;
    const sync = () => {
      switch (op) {
        case 'expand': this.expandSelection(radius); break;
        case 'contract': this.contractSelection(radius); break;
        case 'feather': this.featherSelection(radius); break;
        case 'smooth': this.smoothSelection(radius); break;
      }
      return true;
    };
    if (r < 1 || !Number.isFinite(r)) return sync();
    const pad = morph ? r + 1 : 3 * r;
    if (mask.sparse) {
      const { out, strips } = mask.sparse.planFilterStrips(pad);
      if (strips.length < 2 || strips.reduce((n, s) => n + s.sw * s.sh, 0) < SELECTION_MORPH_WORKER_MIN_PIXELS) {
        return sync();
      }
      const results = await selectionMorphPool.runStrips(op, r,
        strips.map(s => ({ width: s.sw, height: s.sh, data: s.data })));
      if (this.maskMutationSeq !== expectedSeq || this.activeMaskData !== mask) return false;
      this.commitSparse(mask.sparse.applyFilterStripResults(out, strips, results));
      return true;
    }

    // Horizontal cuts would restart feather's Float32 column sums. Only disk
    // morphology has a finite, exact row halo (one extra row for edge tests).
    const { bounds: b, width, height } = mask;
    if (!morph || !Number.isInteger(radius) || !Object.values(b).every(Number.isInteger) ||
        width !== this.canvasWidth || height !== this.canvasHeight ||
        (b.maxX - b.minX + 1) * (b.maxY - b.minY + 1) <= 1024 * 1024) return sync();
    const first = Math.max(0, b.minY - r), end = Math.min(height, b.maxY + r + 1);
    const step = Math.ceil((end - first) / 8);
    const strips = [];
    for (let y = first; y < end; y += step) {
      const bottom = Math.min(end, y + step);
      const top = Math.max(0, y - pad), limit = Math.min(height, bottom + pad);
      strips.push({ width, height: limit - top, data: mask.data.subarray(top * width, limit * width), y, bottom, top });
    }
    const results = await selectionMorphPool.runStrips(op, r, strips);
    if (this.maskMutationSeq !== expectedSeq || this.activeMaskData !== mask) return false;
    const data = new Uint8Array(width * height);
    strips.forEach(({ y, bottom, top }, i) => {
      data.set(results[i].subarray((y - top) * width, (bottom - top) * width), y * width);
    });
    if (op === 'expand') this.commitExpanded(data, b, radius);
    else this.commitContracted(data, b, radius);
    return true;
  }

  /**
   * Expands the active selection mask outward by radius pixels
   */
  public expandSelection(radius: number = 3) {
    if (!this.activeMaskData || this.activeMaskData.activePixelCount === 0) return;

    if (this.activeMaskData.sparse) return this.commitSparse(this.activeMaskData.sparse.morph(Math.max(0, radius)));
    const b = this.activeMaskData.bounds;
    const expandedData = expandSelectionMask(
      this.activeMaskData.data,
      this.canvasWidth,
      this.canvasHeight,
      radius,
      b
    );

    this.commitExpanded(expandedData, b, radius);
  }

  private commitExpanded(expandedData: Uint8Array, b: SelectionBounds, radius: number) {
    const newBounds = {
      minX: Math.max(0, b.minX - radius),
      minY: Math.max(0, b.minY - radius),
      maxX: Math.min(this.canvasWidth - 1, b.maxX + radius),
      maxY: Math.min(this.canvasHeight - 1, b.maxY + radius),
    };

    // Fast count within bounded region
    let activeCount = 0;
    for (let y = newBounds.minY; y <= newBounds.maxY; y++) {
      const row = y * this.canvasWidth;
      for (let x = newBounds.minX; x <= newBounds.maxX; x++) {
        if (expandedData[row + x] > 0) activeCount++;
      }
    }

    this.activeMaskData = {
      width: this.canvasWidth,
      height: this.canvasHeight,
      data: expandedData,
      bounds: newBounds,
      activePixelCount: activeCount,
    };

    if (this.activeSelection) {
      if (this.activeSelection.points && this.activeSelection.points.length >= 3) {
        this.activeSelection.points = offsetPolygon(this.activeSelection.points, radius);
      }
      this.activeSelection.bounds = newBounds;
    }

    this.renderActiveSelection();
  }

  /**
   * Contracts the active selection mask inward by radius pixels
   */
  public contractSelection(radius: number = 3) {
    if (!this.activeMaskData || this.activeMaskData.activePixelCount === 0) return;

    if (this.activeMaskData.sparse) return this.commitSparse(this.activeMaskData.sparse.morph(-Math.max(0, radius)));
    const b = this.activeMaskData.bounds;
    const contractedData = contractSelectionMask(
      this.activeMaskData.data,
      this.canvasWidth,
      this.canvasHeight,
      radius,
      b
    );
    this.commitContracted(contractedData, b, radius);
  }

  private commitContracted(contractedData: Uint8Array, b: SelectionBounds, radius: number) {
    // Fast count within bounded region
    let activeCount = 0;
    let minX = this.canvasWidth;
    let minY = this.canvasHeight;
    let maxX = 0;
    let maxY = 0;

    for (let y = b.minY; y <= b.maxY; y++) {
      const row = y * this.canvasWidth;
      for (let x = b.minX; x <= b.maxX; x++) {
        if (contractedData[row + x] > 0) {
          activeCount++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (activeCount === 0) {
      this.clearSelection();
      return;
    }

    const newBounds = { minX, minY, maxX, maxY };

    this.activeMaskData = {
      width: this.canvasWidth,
      height: this.canvasHeight,
      data: contractedData,
      bounds: newBounds,
      activePixelCount: activeCount,
    };

    if (this.activeSelection) {
      if (this.activeSelection.points && this.activeSelection.points.length >= 3) {
        this.activeSelection.points = offsetPolygon(this.activeSelection.points, -radius);
      }
      this.activeSelection.bounds = newBounds;
    }

    this.renderActiveSelection();
  }

  /**
   * Selects what was not selected (feathered edges invert too); with nothing selected, selects the
   * whole canvas. An empty result (everything was selected) clears the selection.
   */
  public invertSelection() {
    const w = this.canvasWidth;
    const h = this.canvasHeight;
    if (this.largeCanvas) return this.commitSparse((this.activeMaskData?.sparse ?? new SparseSelectionMask(w, h)).invert());
    const prev = this.activeMaskData?.data;
    const data = new Uint8Array(w * h);
    let count = 0;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const v = 255 - (prev ? prev[i] : 0);
        data[i] = v;
        if (v > 0) {
          count++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (count === 0) {
      this.clearSelection();
      return;
    }
    const bounds = { minX, minY, maxX, maxY };
    this.activeMaskData = { width: w, height: h, data, bounds, activePixelCount: count };
    this.activeSelection = { type: 'lasso', points: [], bounds };
    this.renderActiveSelection();
  }

  /** Replaces / adds to / subtracts from / intersects the selection with a whole-canvas coverage map (0–255 per pixel) */
  public applyMask(data: Uint8Array | SparseSelectionMask, mode: SelectionCombineMode = 'replace') {
    const w = this.canvasWidth;
    const h = this.canvasHeight;
    if (data instanceof SparseSelectionMask) return this.commitSparse(data.clone(), mode);
    if (this.largeCanvas) return this.commitSparse(SparseSelectionMask.fromDense(data, w, h), mode);
    let count = 0;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!data[y * w + x]) continue;
        count++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    const next: SelectionMaskData = {
      width: w, height: h, data, activePixelCount: count,
      bounds: count ? { minX, minY, maxX, maxY } : { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    };
    const mask = this.combine(next, mode);
    if (!mask.activePixelCount) {
      this.clearSelection();
      return;
    }
    this.activeMaskData = mask;
    this.activeSelection = { type: 'lasso', points: [], bounds: mask.bounds };
    this.renderActiveSelection();
  }

  /** Reads a sub-rectangle of the active selection mask (1 byte/px), or null when no selection exists */
  public readMaskRect(x: number, y: number, width: number, height: number): Uint8Array | null {
    return readMaskSubRect(this.activeMaskData, x, y, width, height);
  }

  /** Writes a sub-rectangle mask patch onto the active selection (replace / add / subtract / intersect) */
  public writeMaskRect(
    x: number,
    y: number,
    width: number,
    height: number,
    patch: Uint8Array,
    mode: SelectionCombineMode = 'replace',
  ) {
    const mask = applyMaskRectPatch(
      this.activeMaskData,
      this.canvasWidth,
      this.canvasHeight,
      x,
      y,
      width,
      height,
      patch,
      mode,
    );
    if (!mask.activePixelCount) {
      this.clearSelection();
      return;
    }
    this.activeMaskData = mask;
    this.activeSelection = { type: 'lasso', points: [], bounds: mask.bounds };
    this.renderActiveSelection();
  }

  /** Selects an axis-aligned rectangle combined with the current selection */
  public selectRect(
    x: number,
    y: number,
    width: number,
    height: number,
    mode: SelectionCombineMode = 'replace',
    options?: SelectionCreateOptions,
  ): SelectionArea | null {
    const next = rasterizeRectMask(x, y, width, height, this.canvasWidth, this.canvasHeight);
    return this.commitGeometry(next, 'rect', [], mode, options);
  }

  /** Selects an ellipse inscribed in (x, y, width, height) combined with the current selection */
  public selectEllipse(
    x: number,
    y: number,
    width: number,
    height: number,
    mode: SelectionCombineMode = 'replace',
    options?: SelectionCreateOptions,
  ): SelectionArea | null {
    const next = rasterizeEllipseMask(x, y, width, height, this.canvasWidth, this.canvasHeight, options?.antialias);
    return this.commitGeometry(next, 'ellipse', [], mode, options);
  }

  /** Selects a closed polygon combined with the current selection */
  public selectPolygon(
    points: SelectionArea['points'],
    mode: SelectionCombineMode = 'replace',
    options?: SelectionCreateOptions,
  ): SelectionArea | null {
    const next = rasterizeLassoMask(points, this.canvasWidth, this.canvasHeight, options?.antialias);
    return this.commitGeometry(next, 'polygon', points, mode, options);
  }

  private commitGeometry(
    next: SelectionMaskData,
    type: 'rect' | 'ellipse' | 'polygon',
    points: SelectionArea['points'],
    mode: SelectionCombineMode,
    options?: SelectionCreateOptions,
  ): SelectionArea | null {
    const mask = this.combine(applySelectionPostProcess(next, options?.featherRadius ?? 0), mode);
    if (!mask.activePixelCount) {
      this.clearSelection();
      return null;
    }
    this.activeMaskData = mask;
    this.activeSelection = { type: mode === 'replace' ? type : 'lasso', points: mode === 'replace' ? [...points] : [], bounds: mask.bounds };
    this.renderActiveSelection();
    return this.activeSelection;
  }

  public startMarquee(kind: 'rect' | 'ellipse', x: number, y: number) {
    this.marquee = { kind, start: { x, y }, rect: { x, y, width: 0, height: 0 } };
  }

  public updateMarquee(
    x: number,
    y: number,
    opts?: { square?: boolean; fromCenter?: boolean; outline?: (rect: ReturnType<typeof computeMarqueeRect>, start: { x: number; y: number }) => Array<{ x: number; y: number }> | null },
  ) {
    if (!this.marquee) return;
    this.marquee.rect = computeMarqueeRect(this.marquee.start, { x, y }, opts);
    this.marquee.outline = opts?.outline?.(this.marquee.rect, this.marquee.start) ?? null;
    this.renderDraftMarquee();
  }

  public isMarqueeActive(): boolean {
    return this.marquee !== null;
  }

  public finishMarquee(mode: SelectionCombineMode = 'replace', options?: SelectionCreateOptions): SelectionArea | null {
    const draft = this.marquee;
    if (!draft) return this.activeSelection;
    this.marquee = null;
    const { x, y, width, height } = draft.rect;
    if (width < 1 && height < 1) {
      if (mode === 'replace') this.clearSelection();
      else this.renderActiveSelection();
      return this.activeSelection;
    }
    if (draft.outline && draft.outline.length >= 3) return this.selectPolygon(draft.outline, mode, options);
    return draft.kind === 'rect'
      ? this.selectRect(x, y, width, height, mode, options)
      : this.selectEllipse(x, y, width, height, mode, options);
  }

  public cancelMarquee() {
    if (!this.marquee) return;
    this.marquee = null;
    this.renderActiveSelection();
  }

  public startOrAddPolygonPoint(x: number, y: number): number {
    this.polygonPoints.push({ x, y });
    this.polygonHover = { x, y };
    this.renderDraftPolygon();
    return this.polygonPoints.length;
  }

  public updatePolygonHover(x: number, y: number) {
    if (!this.isPolygonLassoActive()) return;
    this.polygonHover = { x, y };
    this.renderDraftPolygon();
  }

  public undoPolygonPoint(): number {
    this.polygonPoints.pop();
    if (this.polygonPoints.length) this.renderDraftPolygon();
    else this.cancelPolygonLasso();
    return this.polygonPoints.length;
  }

  public getPolygonPointCount(): number {
    return this.polygonPoints.length;
  }

  public isPolygonLassoActive(): boolean {
    return this.polygonPoints.length > 0;
  }

  public getPolygonLastPoint(): { x: number; y: number } | null {
    const last = this.polygonPoints[this.polygonPoints.length - 1];
    return last ? { ...last } : null;
  }

  public getPolygonFirstPoint(): { x: number; y: number } | null {
    const first = this.polygonPoints[0];
    return first ? { ...first } : null;
  }

  public finishPolygonLasso(mode: SelectionCombineMode = 'replace', options?: SelectionCreateOptions): SelectionArea | null {
    const points = this.polygonPoints;
    if (points.length < 3) {
      this.cancelPolygonLasso();
      return this.activeSelection;
    }
    this.polygonPoints = [];
    this.polygonHover = null;
    return this.selectPolygon(points, mode, options);
  }

  public cancelPolygonLasso() {
    if (!this.isPolygonLassoActive() && !this.polygonHover) return;
    this.polygonPoints = [];
    this.polygonHover = null;
    this.renderActiveSelection();
  }

  /** 羽化: softens the edge over `radius` px (three box blurs ≈ a gaussian) */
  public featherSelection(radius: number) {
    const mask = this.activeMaskData;
    const r = Math.round(radius);
    if (!mask || mask.activePixelCount <= 0 || r < 1) return;
    if (mask.sparse) return this.commitSparse(mask.sparse.feather(r));
    const pad = r * 3;
    const data = featherMaskBuffer(mask.data, this.canvasWidth, this.canvasHeight, r, mask.bounds);
    const next = computeMaskBoundsAndCountInRect(data, this.canvasWidth, this.canvasHeight, {
      minX: Math.max(0, mask.bounds.minX - pad),
      minY: Math.max(0, mask.bounds.minY - pad),
      maxX: Math.min(this.canvasWidth - 1, mask.bounds.maxX + pad),
      maxY: Math.min(this.canvasHeight - 1, mask.bounds.maxY + pad),
    });
    if (!next.activePixelCount) {
      this.clearSelection();
      return;
    }
    this.activeMaskData = next;
    this.activeSelection = { type: 'lasso', points: [], bounds: next.bounds };
    this.renderActiveSelection();
  }

  /** 平滑: rounds jagged corners and drops specks smaller than `radius`, keeping a hard edge */
  public smoothSelection(radius: number) {
    const mask = this.activeMaskData;
    const r = Math.round(radius);
    if (!mask || mask.activePixelCount <= 0 || r < 1) return;
    if (mask.sparse) return this.commitSparse(mask.sparse.feather(Math.min(64, r), true));
    const pad = r * 3;
    const data = smoothMaskBuffer(mask.data, this.canvasWidth, this.canvasHeight, r, mask.bounds);
    const next = computeMaskBoundsAndCountInRect(data, this.canvasWidth, this.canvasHeight, {
      minX: Math.max(0, mask.bounds.minX - pad),
      minY: Math.max(0, mask.bounds.minY - pad),
      maxX: Math.min(this.canvasWidth - 1, mask.bounds.maxX + pad),
      maxY: Math.min(this.canvasHeight - 1, mask.bounds.maxY + pad),
    });
    if (!next.activePixelCount) {
      this.clearSelection();
      return;
    }
    this.activeMaskData = next;
    this.activeSelection = { type: 'lasso', points: [], bounds: next.bounds };
    this.renderActiveSelection();
  }

  // 選取筆 / 選取橡皮擦: paint the selection with a round tip, merged in on release
  private brushMask: Uint8Array | SparseSelectionMask | null = null;
  private brushLast: { x: number; y: number } | null = null;
  private brushRadius = 10;
  private brushAdds = true;

  public startBrush(x: number, y: number, radius: number, adds: boolean) {
    this.brushMask = this.largeCanvas ? new SparseSelectionMask(this.canvasWidth, this.canvasHeight) : new Uint8Array(this.canvasWidth * this.canvasHeight);
    this.brushRadius = Math.max(1, radius);
    this.brushAdds = adds;
    this.brushLast = null;
    this.addBrushPoint(x, y);
  }

  public addBrushPoint(x: number, y: number) {
    const mask = this.brushMask;
    if (!mask) return;
    const r = this.brushRadius;
    const from = this.brushLast ?? { x, y };
    const steps = Math.max(1, Math.ceil(Math.hypot(x - from.x, y - from.y) / Math.max(1, r / 3)));
    for (let s = 1; s <= steps; s++) {
      const cx = from.x + ((x - from.x) * s) / steps;
      const cy = from.y + ((y - from.y) * s) / steps;
      for (let py = Math.max(0, Math.floor(cy - r)); py <= Math.min(this.canvasHeight - 1, Math.ceil(cy + r)); py++) {
        for (let px = Math.max(0, Math.floor(cx - r)); px <= Math.min(this.canvasWidth - 1, Math.ceil(cx + r)); px++) {
          if ((px - cx) ** 2 + (py - cy) ** 2 <= r * r) {
            if (mask instanceof SparseSelectionMask) mask.set(px, py, 255);
            else mask[py * this.canvasWidth + px] = 255;
          }
        }
      }
      this.selectionGraphic.circle(cx, cy, r).fill({ color: this.brushAdds ? 0x3b82f6 : 0xef4444, alpha: 0.18 });
    }
    this.brushLast = { x, y };
    this.onStageChange?.();
  }

  public isBrushing() {
    return this.brushMask !== null;
  }

  public finishBrush() {
    const mask = this.brushMask;
    this.brushMask = null;
    this.brushLast = null;
    if (!mask) return;
    this.selectionGraphic.clear();
    this.applyMask(mask, this.brushAdds ? 'add' : 'subtract');
    if (!this.hasSelection()) this.renderActiveSelection();
  }

  // 快速遮色片 (Quick Mask): ruby-red translucent overlay painted directly with brush & eraser
  public isQuickMaskMode(): boolean {
    return this.quickMaskMode;
  }

  public setQuickMaskMode(enabled: boolean): void {
    if (this.quickMaskMode === enabled) return;
    if (!enabled && this.quickMaskBuf) {
      this.finishQuickMaskBrush();
    }
    this.quickMaskMode = enabled;
    this.renderActiveSelection();
  }

  public isQuickMaskBrushing(): boolean {
    return this.quickMaskBuf !== null;
  }

  private ensureQuickMaskSurface(): boolean {
    if (typeof document === 'undefined' || !document.createElement) return false;
    const stride = Math.max(1, Math.ceil(Math.max(this.canvasWidth, this.canvasHeight) / 1536));
    const ovW = Math.max(1, Math.ceil(this.canvasWidth / stride));
    const ovH = Math.max(1, Math.ceil(this.canvasHeight / stride));
    if (this.qmCanvas && this.qmTexture && this.qmW === ovW && this.qmH === ovH && this.qmStride === stride) {
      return true;
    }
    this.disposeQuickMaskSurface();
    const canvas = document.createElement('canvas');
    canvas.width = ovW;
    canvas.height = ovH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    this.qmCanvas = canvas;
    this.qmCtx = ctx;
    this.qmImgData = ctx.createImageData(ovW, ovH);
    this.qmTexture = new Texture({ source: new CanvasSource({ resource: canvas }) });
    this.qmStride = stride;
    this.qmW = ovW;
    this.qmH = ovH;
    return true;
  }

  private disposeQuickMaskSurface(): void {
    if (this.qmRafId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.qmRafId);
      this.qmRafId = null;
    }
    this.qmDirtyRect = null;
    if (this.qmTexture) {
      if (this.selectionOverlaySprite.texture === this.qmTexture) {
        this.selectionOverlaySprite.texture = Texture.EMPTY;
      }
      this.qmTexture.destroy(true);
      this.qmTexture = null;
    }
    this.qmCanvas = null;
    this.qmCtx = null;
    this.qmImgData = null;
    this.qmW = 0;
    this.qmH = 0;
  }

  private syncQuickMaskCanvasRect(buf: Uint8Array | SparseSelectionMask, cx0: number, cy0: number, cx1: number, cy1: number): void {
    if (!this.qmCtx || !this.qmImgData || !this.qmTexture) return;
    const w = this.canvasWidth;
    const h = this.canvasHeight;
    const stride = this.qmStride;
    const ovW = this.qmW;
    const ovH = this.qmH;
    const ox0 = Math.max(0, Math.floor(cx0 / stride));
    const oy0 = Math.max(0, Math.floor(cy0 / stride));
    const ox1 = Math.min(ovW - 1, Math.ceil(cx1 / stride));
    const oy1 = Math.min(ovH - 1, Math.ceil(cy1 / stride));
    if (ox1 < ox0 || oy1 < oy0) return;

    const rgba = this.qmImgData.data;
    for (let oy = oy0; oy <= oy1; oy++) {
      const sy = Math.min(h - 1, oy * stride);
      const srcRow = sy * w;
      const dstRow = oy * ovW * 4;
      for (let ox = ox0; ox <= ox1; ox++) {
        const sx = Math.min(w - 1, ox * stride);
        const cov = buf instanceof SparseSelectionMask ? buf.get(sx, sy) : buf[srcRow + sx];
        const k = dstRow + ox * 4;
        if (cov > 0) {
          const a = Math.max(1, Math.round((cov * 122) / 255));
          rgba[k] = 239;
          rgba[k + 1] = 68;
          rgba[k + 2] = 68;
          rgba[k + 3] = a;
        } else {
          rgba[k] = 0;
          rgba[k + 1] = 0;
          rgba[k + 2] = 0;
          rgba[k + 3] = 0;
        }
      }
    }
    this.qmCtx.putImageData(this.qmImgData, 0, 0, ox0, oy0, ox1 - ox0 + 1, oy1 - oy0 + 1);
    this.qmTexture.source.update();
  }

  private flushQuickMaskDirtyRect(): void {
    this.qmRafId = null;
    const rect = this.qmDirtyRect;
    this.qmDirtyRect = null;
    const buf = this.quickMaskBuf ?? this.activeMaskData?.sparse ?? this.activeMaskData?.data ?? null;
    if (!rect || !buf || !this.qmTexture) return;
    this.syncQuickMaskCanvasRect(buf, rect.x0, rect.y0, rect.x1, rect.y1);
    if (this.selectionOverlaySprite.texture !== this.qmTexture) {
      if (this.selectionOverlaySprite.texture !== Texture.EMPTY) {
        this.selectionOverlaySprite.texture.destroy(true);
      }
      this.selectionOverlaySprite.texture = this.qmTexture;
    }
    this.selectionOverlaySprite.position.set(0, 0);
    this.selectionOverlaySprite.scale.set(this.qmStride);
    this.selectionOverlaySprite.visible = this.qmActiveCount > 0 || Boolean(this.activeMaskData?.activePixelCount);
    this.onStageChange?.();
  }

  public startQuickMaskBrush(
    x: number,
    y: number,
    radius: number,
    adds: boolean,
    hardness = 0.85,
    opacity = 1,
    antiAlias = true,
  ): void {
    this.quickMaskBefore = this.exportSnapshot();
    const total = this.canvasWidth * this.canvasHeight;
    const existing = this.activeMaskData && this.activeMaskData.width === this.canvasWidth && this.activeMaskData.height === this.canvasHeight ? this.activeMaskData : null;
    this.quickMaskBuf = this.largeCanvas
      ? existing?.sparse?.clone() ?? new SparseSelectionMask(this.canvasWidth, this.canvasHeight)
      : existing ? new Uint8Array(existing.data) : new Uint8Array(total);
    this.qmActiveCount = existing ? existing.activePixelCount : 0;
    this.qmMinX = existing ? existing.bounds.minX : this.canvasWidth;
    this.qmMinY = existing ? existing.bounds.minY : this.canvasHeight;
    this.qmMaxX = existing ? existing.bounds.maxX : -1;
    this.qmMaxY = existing ? existing.bounds.maxY : -1;

    this.quickMaskAntiAlias = antiAlias;
    this.quickMaskAdds = adds;
    this.quickMaskHardness = Math.max(0, Math.min(1, hardness));
    this.quickMaskOpacity = Math.max(0.05, Math.min(1, opacity));
    this.quickMaskLast = null;

    if (this.ensureQuickMaskSurface() && this.qmTexture) {
      if (this.selectionOverlaySprite.texture !== this.qmTexture) {
        if (this.selectionOverlaySprite.texture !== Texture.EMPTY) {
          this.selectionOverlaySprite.texture.destroy(true);
        }
        this.syncQuickMaskCanvasRect(this.quickMaskBuf, 0, 0, this.canvasWidth - 1, this.canvasHeight - 1);
        this.selectionOverlaySprite.texture = this.qmTexture;
        this.selectionOverlaySprite.position.set(0, 0);
        this.selectionOverlaySprite.scale.set(this.qmStride);
      }
    }
    this.addQuickMaskBrushPoint(x, y, radius);
  }

  /** `radius` may change from point to point (pen pressure); it runs evenly between two of them */
  public addQuickMaskBrushPoint(x: number, y: number, radius: number): void {
    const buf = this.quickMaskBuf;
    if (!buf) return;
    const w = this.canvasWidth;
    const h = this.canvasHeight;
    const r1 = Math.max(0.5, radius);
    const op = this.quickMaskOpacity;
    const adds = this.quickMaskAdds;
    const from = this.quickMaskLast ?? { x, y, r: r1 };
    const dist = Math.hypot(x - from.x, y - from.y);
    const steps = Math.max(1, Math.ceil(dist / Math.max(0.5, Math.min(from.r, r1) * 0.3)));

    let dirtyX0 = w;
    let dirtyY0 = h;
    let dirtyX1 = -1;
    let dirtyY1 = -1;

    for (let s = 1; s <= steps; s++) {
      const cx = from.x + ((x - from.x) * s) / steps;
      const cy = from.y + ((y - from.y) * s) / steps;
      const size = from.r + ((r1 - from.r) * s) / steps;
      // The edge fades over at least a pixel, so hair-thin and hard-edged lines stay smooth too
      const innerR = this.quickMaskAntiAlias ? Math.max(0, Math.min(size * this.quickMaskHardness, size - 0.5)) : size;
      const r = this.quickMaskAntiAlias ? Math.max(size, innerR + 1) : size;
      const r2 = r * r;
      const innerR2 = innerR * innerR;
      const invSpan = 1 / Math.max(0.5, r - innerR);
      const y0 = Math.max(0, Math.floor(cy - r));
      const y1 = Math.min(h - 1, Math.ceil(cy + r));
      const x0 = Math.max(0, Math.floor(cx - r));
      const x1 = Math.min(w - 1, Math.ceil(cx + r));
      if (x0 < dirtyX0) dirtyX0 = x0;
      if (y0 < dirtyY0) dirtyY0 = y0;
      if (x1 > dirtyX1) dirtyX1 = x1;
      if (y1 > dirtyY1) dirtyY1 = y1;
      for (let py = y0; py <= y1; py++) {
        const dy = py + 0.5 - cy;
        const dy2 = dy * dy;
        const row = py * w;
        for (let px = x0; px <= x1; px++) {
          const dx = px + 0.5 - cx;
          const d2 = dx * dx + dy2;
          if (d2 > r2) continue;
          let strength: number;
          if (d2 <= innerR2) {
            strength = op;
          } else {
            const falloff = Math.max(0, 1 - (Math.sqrt(d2) - innerR) * invSpan);
            strength = falloff * falloff * (3 - 2 * falloff) * op;
          }
          const idx = row + px;
          const cur = buf instanceof SparseSelectionMask ? buf.get(px, py) : buf[idx];
          if (adds) {
            const target = cur + Math.round((255 - cur) * strength);
            const clamped = target > 255 ? 255 : target;
            if (clamped > cur) {
              if (cur === 0) {
                this.qmActiveCount += 1;
                if (px < this.qmMinX) this.qmMinX = px;
                if (px > this.qmMaxX) this.qmMaxX = px;
                if (py < this.qmMinY) this.qmMinY = py;
                if (py > this.qmMaxY) this.qmMaxY = py;
              }
              if (buf instanceof SparseSelectionMask) buf.set(px, py, clamped);
              else buf[idx] = clamped;
            }
          } else if (cur > 0) {
            const target = Math.round(cur * (1 - strength));
            const clamped = target < 0 ? 0 : target;
            if (clamped < cur) {
              if (clamped === 0) this.qmActiveCount = Math.max(0, this.qmActiveCount - 1);
              if (buf instanceof SparseSelectionMask) buf.set(px, py, clamped);
              else buf[idx] = clamped;
            }
          }
        }
      }
    }
    this.quickMaskLast = { x, y, r: r1 };

    if (this.qmActiveCount > 0 && this.qmMaxX >= this.qmMinX && this.qmMaxY >= this.qmMinY) {
      const bounds = { minX: this.qmMinX, minY: this.qmMinY, maxX: this.qmMaxX, maxY: this.qmMaxY };
      this.activeMaskData = { width: w, height: h, bounds, activePixelCount: this.qmActiveCount,
        ...(buf instanceof SparseSelectionMask ? { sparse: buf, data: new Uint8Array(0) } : { data: buf }) };
      this.activeSelection = { type: 'lasso', points: [], bounds };
    } else if (this.qmActiveCount === 0) {
      this.activeMaskData = null;
      this.activeSelection = null;
    }

    if (dirtyX1 >= dirtyX0 && dirtyY1 >= dirtyY0) {
      if (this.qmTexture) {
        if (!this.qmDirtyRect) {
          this.qmDirtyRect = { x0: dirtyX0, y0: dirtyY0, x1: dirtyX1, y1: dirtyY1 };
        } else {
          if (dirtyX0 < this.qmDirtyRect.x0) this.qmDirtyRect.x0 = dirtyX0;
          if (dirtyY0 < this.qmDirtyRect.y0) this.qmDirtyRect.y0 = dirtyY0;
          if (dirtyX1 > this.qmDirtyRect.x1) this.qmDirtyRect.x1 = dirtyX1;
          if (dirtyY1 > this.qmDirtyRect.y1) this.qmDirtyRect.y1 = dirtyY1;
        }
        if (typeof requestAnimationFrame !== 'undefined') {
          if (this.qmRafId === null) {
            this.qmRafId = requestAnimationFrame(() => this.flushQuickMaskDirtyRect());
          }
        } else {
          this.flushQuickMaskDirtyRect();
        }
      } else {
        this.renderActiveSelection();
      }
    }
  }

  public finishQuickMaskBrush(): SelectionSnapshot | null {
    if (this.qmRafId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.qmRafId);
      this.qmRafId = null;
    }
    const buf = this.quickMaskBuf;
    const wasErasing = !this.quickMaskAdds;
    if (this.qmDirtyRect && this.qmTexture) {
      this.flushQuickMaskDirtyRect();
    }
    const before = this.quickMaskBefore;
    this.quickMaskBuf = null;
    this.quickMaskBefore = null;
    this.quickMaskLast = null;
    // Only tighten bounds once at stroke end when erasing (avoids full-canvas scan on every pointermove)
    if (buf instanceof SparseSelectionMask) {
      if (this.activeMaskData) {
        this.activeMaskData = sparseMaskData(buf);
        this.activeSelection = { type: 'lasso', points: [], bounds: this.activeMaskData.bounds };
      }
      if (!this.qmTexture || !this.activeMaskData) this.renderActiveSelection();
      else this.onStageChange?.();
    } else if (buf && wasErasing && this.activeMaskData) {
      const prev = this.activeMaskData.bounds;
      const tightened = computeMaskBoundsAndCountInRect(
        buf,
        this.canvasWidth,
        this.canvasHeight,
        prev,
      );
      if (tightened.activePixelCount > 0) {
        this.activeMaskData = {
          width: this.canvasWidth,
          height: this.canvasHeight,
          data: buf,
          bounds: tightened.bounds,
          activePixelCount: tightened.activePixelCount,
        };
        this.activeSelection = { type: 'lasso', points: [], bounds: tightened.bounds };
      } else {
        this.activeMaskData = null;
        this.activeSelection = null;
        this.selectionOverlaySprite.visible = false;
      }
      this.onStageChange?.();
    } else if (!this.qmTexture) {
      this.renderActiveSelection();
    }
    return before;
  }

  public clearSelection() {
    this.activeSelection = null;
    this.cachedWindow = null;
    this.selectionOverlaySprite.filters = null;
    this.activeMaskData = null;
    this.isSelecting = false;
    this.currentPoints = [];
    this.marquee = null;
    this.polygonPoints = [];
    this.polygonHover = null;
    this.selectionGraphic.clear();
    this.maskGraphic.clear();
    // The quick mask's own texture is kept: the next stroke paints on it again
    if (this.selectionOverlaySprite.texture !== Texture.EMPTY) {
      if (this.selectionOverlaySprite.texture !== this.qmTexture) this.selectionOverlaySprite.texture.destroy(true);
      this.selectionOverlaySprite.texture = Texture.EMPTY;
    }
    this.selectionOverlaySprite.visible = false;
    this.syncAntsAnimation();
    this.onStageChange?.();
  }

  public getCurrentPoints(): Array<{ x: number; y: number }> {
    return [...this.currentPoints];
  }

  public clearDraft() {
    if (!this.isSelecting) return;
    this.isSelecting = false;
    this.currentPoints = [];
    this.renderActiveSelection();
  }

  public cancelSelection() {
    this.clearSelection();
  }

  /** Canvas zoom: outlines are drawn in canvas units, so their widths are divided by it (same on-screen width at any zoom) */
  private viewScale = 1;

  public setViewScale(zoom: number) {
    const s = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
    if (Math.abs(s - this.viewScale) < 1e-6) return;
    this.viewScale = s;
    this.refreshDraft();
  }

  public setDisplayResolution(resolution: number) {
    this.displayResolution = Number.isFinite(resolution) && resolution > 0 ? resolution : 1;
    this.antsFilter?.setDashPx(computeAntsDashPx(this.displayResolution));
    this.refreshDraft();
  }

  private get draftWidth() {
    return 1 / (this.viewScale * this.displayResolution);
  }

  private refreshDraft() {
    if (this.isSelecting) this.renderDraftLasso();
    if (this.marquee) this.renderDraftMarquee();
    if (this.isPolygonLassoActive()) this.renderDraftPolygon();
  }

  private renderDraftMarquee() {
    const draft = this.marquee;
    if (!draft) return;
    const { x, y, width, height } = draft.rect;
    const g = this.selectionGraphic.clear();
    if (draft.outline && draft.outline.length >= 3) g.poly(draft.outline.flatMap((p) => [p.x, p.y]), true);
    else if (draft.kind === 'rect') g.rect(x, y, width, height);
    else g.ellipse(x + width / 2, y + height / 2, width / 2, height / 2);
    g.fill({ color: 0x60a5fa, alpha: 0.18 }).beginPath();

    const corners = [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }, { x, y }];
    const outline = draft.outline && draft.outline.length >= 3 ? [...draft.outline, draft.outline[0]] : draft.kind === 'rect' ? corners : Array.from({ length: 129 }, (_, i) => {
      const angle = i * Math.PI / 64;
      return { x: x + (1 + Math.cos(angle)) * width / 2, y: y + (1 + Math.sin(angle)) * height / 2 };
    });
    const dash = Math.max(6 / this.viewScale, (width + height) / 512);
    let remaining = dash;
    let draw = true;
    for (let i = 1; i < outline.length; i++) {
      const a = outline[i - 1];
      const dx = outline[i].x - a.x;
      const dy = outline[i].y - a.y;
      const length = Math.hypot(dx, dy);
      for (let start = 0; start < length;) {
        const step = Math.min(remaining, length - start);
        const end = start + step;
        if (draw) g.moveTo(a.x + dx * start / length, a.y + dy * start / length)
          .lineTo(a.x + dx * end / length, a.y + dy * end / length);
        remaining -= step;
        if (remaining <= 0) {
          remaining = dash;
          draw = !draw;
        }
        start = end;
      }
    }
    g.stroke({ color: 0x93c5fd, width: this.draftWidth });
    this.onStageChange?.();
  }

  private renderDraftPolygon() {
    const g = this.selectionGraphic.clear();
    const points = this.polygonPoints;
    const first = points[0];
    const hover = this.polygonHover;
    const unit = 1 / this.viewScale;
    const nearFirst = points.length >= 3 && hover && Math.hypot(hover.x - first.x, hover.y - first.y) < 9 * unit;
    const color = 0x93c5fd;
    if (points.length > 1) {
      g.moveTo(first.x, first.y);
      for (const point of points.slice(1)) g.lineTo(point.x, point.y);
      g.stroke({ color, width: this.draftWidth, join: 'round' });
    }
    if (hover) {
      const last = points[points.length - 1];
      const end = nearFirst ? first : hover;
      g.moveTo(last.x, last.y).lineTo(end.x, end.y).stroke({ color, width: this.draftWidth, alpha: 0.65 });
    }
    for (const point of points) g.circle(point.x, point.y, 2.5 * unit);
    g.fill(color);
    if (nearFirst) g.circle(first.x, first.y, 6 * unit).stroke({ color, width: this.draftWidth });
    this.onStageChange?.();
  }

  private renderDraftLasso() {
    this.selectionGraphic.clear();
    if (this.currentPoints.length < 2) {
      this.onStageChange?.();
      return;
    }

    const w = this.draftWidth;
    const halo = (this.thinLassoDraft ? 0.75 : 2) * w;
    for (const [width, color, alpha] of [[w + halo, 0x0b1020, 0.55], [w, 0x93c5fd, 1]] as const) {
      this.selectionGraphic.beginPath();
      this.selectionGraphic.moveTo(this.currentPoints[0].x, this.currentPoints[0].y);
      for (let i = 1; i < this.currentPoints.length; i++) {
        this.selectionGraphic.lineTo(this.currentPoints[i].x, this.currentPoints[i].y);
      }
      this.selectionGraphic.stroke({ width, color, alpha, join: 'round', cap: 'round' });
    }

    // Optional pulled-string delay ring + tether line for lasso stabilizer
    const ropeR = getEffectiveLassoRopeRadius(this.lassoStabilizerConfig);
    if (ropeR > 0.5 && this.lassoCursor) {
      const tip = this.currentPoints[this.currentPoints.length - 1];
      const ringW = this.draftWidth;
      this.selectionGraphic.circle(tip.x, tip.y, ropeR);
      this.selectionGraphic.stroke({ width: ringW, color: 0x38bdf8, alpha: 0.75 });
      this.selectionGraphic.beginPath();
      this.selectionGraphic.moveTo(tip.x, tip.y);
      this.selectionGraphic.lineTo(this.lassoCursor.x, this.lassoCursor.y);
      this.selectionGraphic.stroke({ width: ringW, color: 0xfef08a, alpha: 0.9, cap: 'round' });
    }
    this.onStageChange?.();
  }

  public updateMaskGraphic() {
    this.maskGraphic.clear();
    this.cachedWindow = null;
    this.selectionOverlaySprite.filters = null;
    if (this.selectionOverlaySprite.texture !== Texture.EMPTY && this.selectionOverlaySprite.texture !== this.qmTexture) {
      this.selectionOverlaySprite.texture.destroy(true);
      this.selectionOverlaySprite.texture = Texture.EMPTY;
    }
    this.selectionOverlaySprite.visible = false;
    this.syncAntsAnimation();

    const mask = this.activeMaskData;
    if (!mask || !mask.activePixelCount) return;

    // Fast path for Quick Mask: reuse persistent CanvasSource texture with zero GPU alloc/destroy churn
    if (this.quickMaskMode && this.ensureQuickMaskSurface() && this.qmTexture) {
      this.syncQuickMaskCanvasRect(mask.sparse ?? mask.data, 0, 0, mask.width - 1, mask.height - 1);
      this.selectionOverlaySprite.texture = this.qmTexture;
      this.selectionOverlaySprite.position.set(0, 0);
      this.selectionOverlaySprite.scale.set(this.qmStride);
      this.selectionOverlaySprite.visible = true;
      return;
    }

    const win = computeSelectionMaskWindow(mask.bounds, this.quickMaskMode ? null : this.viewportBounds);
    if (!win) return;
    const buffer = buildSelectionMaskBuffer(mask, mask.width, win, this.quickMaskMode);
    this.selectionOverlaySprite.texture = new Texture({
      source: new BufferImageSource({
        ...buffer,
        format: 'rgba8unorm',
        scaleMode: 'nearest',
        alphaMode: this.quickMaskMode ? 'premultiplied-alpha' : 'no-premultiply-alpha',
      }),
    });
    this.selectionOverlaySprite.position.set(win.minX, win.minY);
    this.selectionOverlaySprite.scale.set(win.stride);
    this.selectionOverlaySprite.visible = true;
    if (this.quickMaskMode) return;
    this.cachedWindow = win;
    // GlProgram probes browser canvas capabilities. Headless mask operations need no GL context.
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      this.antsFilter ??= new SelectionAntsFilter();
      this.antsFilter.setDashPx(computeAntsDashPx(this.displayResolution));
      this.selectionOverlaySprite.filters = [this.antsFilter];
    }
    this.syncAntsAnimation();
  }

  private renderActiveSelection() {
    if (!this.marquee && !this.isPolygonLassoActive()) this.selectionGraphic.clear();
    this.updateMaskGraphic();
    this.onStageChange?.();
  }

  public setViewportBounds(bounds: SelectionBounds | null) {
    this.viewportBounds = bounds;
    if (this.interactionTimer === null) this.refreshMaskWindow();
  }

  private refreshMaskWindow() {
    const mask = this.activeMaskData;
    if (!this.quickMaskMode && mask?.activePixelCount
      && shouldRebuildSelectionWindow(this.cachedWindow, mask.bounds, this.viewportBounds)) {
      this.updateMaskGraphic();
      this.onStageChange?.();
    }
  }

  public setAntsAnimationEnabled(enabled: boolean) {
    this.antsEnabled = enabled;
    this.syncAntsAnimation();
  }

  public markInteractive(holdMs = 240) {
    if (this.interactionTimer !== null) clearTimeout(this.interactionTimer);
    this.interactionTimer = setTimeout(() => {
      this.interactionTimer = null;
      this.refreshMaskWindow();
      this.syncAntsAnimation();
    }, holdMs);
    if (this.animFrameId !== null) this.syncAntsAnimation();
  }

  private readonly syncAntsAnimation = () => {
    const animate = shouldAnimateSelectionAnts({
      hasSelection: this.hasSelection() && this.selectionOverlaySprite.visible && this.rootContainer.visible,
      quickMaskMode: this.quickMaskMode,
      enabled: this.antsEnabled && !!this.antsFilter,
      documentHidden: typeof document !== 'undefined' && document.hidden,
      windowFocused: this.windowFocused,
      interacting: this.interactionTimer !== null,
      reducedMotion: this.motionQuery?.matches ?? false,
    });
    if (!animate || typeof requestAnimationFrame === 'undefined') {
      if (this.animFrameId !== null) cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    } else if (this.animFrameId === null) {
      this.lastAntFrame = performance.now();
      this.animFrameId = requestAnimationFrame(this.stepAnts);
    }
  };

  private readonly stepAnts = (time: number) => {
    this.animFrameId = requestAnimationFrame(this.stepAnts);
    if (time - this.lastAntFrame < resolveAntsStepIntervalMs()) return;
    this.lastAntFrame = time;
    this.antPhase = (this.antPhase + 1) % (2 * computeAntsDashPx(this.displayResolution));
    this.antsFilter?.setPhase(this.antPhase);
    this.onStageChange?.();
  };

  public destroy() {
    this.maskMutationSeq++;
    if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', this.syncAntsAnimation);
    if (typeof window !== 'undefined') {
      window.removeEventListener?.('focus', this.onFocus);
      window.removeEventListener?.('blur', this.onBlur);
    }
    if (this.motionQuery?.removeEventListener) this.motionQuery.removeEventListener('change', this.syncAntsAnimation);
    else this.motionQuery?.removeListener?.(this.syncAntsAnimation);
    if (this.interactionTimer !== null) clearTimeout(this.interactionTimer);
    this.interactionTimer = null;
    this.selectionOverlaySprite.filters = null;
    this.antsFilter?.destroy();
    if (this.animFrameId !== null) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
    this.disposeQuickMaskSurface();
    if (this.selectionOverlaySprite.texture !== Texture.EMPTY) {
      this.selectionOverlaySprite.texture.destroy(true);
    }
    this.selectionOverlaySprite.destroy();
    this.selectionGraphic.destroy();
    this.maskGraphic.destroy();
    this.rootContainer.destroy({ children: true });
  }
}
