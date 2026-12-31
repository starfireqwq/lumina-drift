import { noteStrokeTime } from '../services/frameMonitor';
import { startHoldTimer } from './holdTimer';
import { BrushProperties, BrushRenderer } from './BrushRenderer';
import { CanvasViewport } from './Viewport';
import {
  applyPostCorrection,
  applyUnifiedEndingTaper,
  computeLargeBrushGuardSpacing,
  DEFAULT_STABILIZER_FAST_LEVEL,
  DynamicSpringSolver,
  isStrokeTaperActive,
  normalizeStrokeEndingStyle,
  normalizeStrokeTaper,
  resolveStrokeFinishing,
  type PulledStringState,
  type StrokeEndingStyle,
  type StrokeFinishingPlan,
  type StrokeInputDevice,
  type TileCoord,
  type TileData,
  usesStrokeSensors,
} from '@atelier/shared';
import { getBrushExperienceState } from './brushExperiencePrefs';
import { dabsPerStep } from './dabScatter';
import { strokeBlendMode } from './strokeBlendOptions';
import { LayerManager, type BrushTarget, type StrokeInk } from './LayerManager';
import { FLOATS_PER_DAB, RawPoint, StrokeWorkerEngine, type WorkerBrushConfig } from '../workers/stroke.worker';
import { penTwist } from './input/androidNativeBridge';
import { RulerManager } from './RulerManager';
import { isAndroidInputHost, startTabletStroke, type TabletMotion, type TabletPoint, type TabletStroke } from './tabletInput';
import {
  DEFAULT_SIMULATED_PRESSURE_SETTINGS,
  applySimulatedReleaseTaper,
  getGlobalStrokeEndingStyle,
  getMouseLiveTaper,
  getQuickShapeDelayMs,
  getQuickShapeEnabled,
  getQuickShapeOptions,
  getTouchLiveTaper,
  quickShapeRecognizeOptions,
} from './inputPreferences';
import { adjustQuickShapeByPointer, buildQuickShapeDabs, isClosedQuickShapeKind, quickShapeCandidates, sampleQuickShapePoints,
  type QuickShapeCandidate, type QuickShapeKind, type QuickShapePoint } from './quickShape';
import { getWrappedStampPoints } from './wrapAround';
import {
  filterPredictedSamples,
  getPredictedStrokeEnabled,
  MAX_PREDICTION_STABILIZER_LEVEL,
  readPredictedEvents,
  type PredictedStrokeOverlay,
} from './predictedStroke';
import { DoubleBufferedDabScratch } from './dabScratchBuffer';

/** When the pen was there (same clock as performance.now); some synthetic events report 0 */
/** The airbrush counts as resting once it stayed within this many screen pixels for this long */
const SPRAY_REST_PX = 1.5;
const SPRAY_REST_MS = 60;
const SPRAY_DABS_PER_SECOND = 120;

const eventTime = (e: { timeStamp?: number }) => (e.timeStamp && e.timeStamp > 0 ? e.timeStamp : performance.now());
const maxFrameDabFloats = 500 * FLOATS_PER_DAB;

type UnifiedReleaseTaper = {
  device: StrokeInputDevice;
  style: StrokeEndingStyle;
  startLengthPx: number;
  endLengthPx: number;
  minSizeRatio: number;
  releasePressure?: number;
};
type SimulatedLeadOut = { simulatedLeadOutCanvasPx: number; releasePressure: number };
/** Shortest width at the ends of a simulated stroke, as a share of the tip */
const SIMULATED_TIP = 0.04;
type PipelineFinishingPlan = StrokeFinishingPlan & { unifiedTaper?: UnifiedReleaseTaper; simulatedLeadOut?: SimulatedLeadOut };

type StrokePoint = { x: number; y: number; pressure: number };

export interface StrokeCommitData {
  brush: 'CustomBrush' | 'StandardBrush';
  color: string;
  size: number;
  opacity: number;
  flow: number;
  hardness: number;
  spacing: number;
  isEraser: boolean;
  pointsCount: number;
  samplePoints: StrokePoint[];
  allPoints?: StrokePoint[];
  /** The layer the stroke was painted on (another one may be selected by the time it ends) */
  layerId?: string;
  quickShapeKind?: QuickShapeKind;
  quickShapePreviewId?: number;
  originalTiles?: TileCoord[];
  originalPoints?: StrokePoint[];
  wrapAround?: boolean;
  /** Redrawn at pen-up (end taper / post-correction): originalTiles / originalPoints hold the live stroke */
  redrawn?: boolean;
}

export interface StrokePipelineCallbacks {
  coalesceTouch?: boolean;
  onEmitPreviewDabs?: (
    dabs: StrokePoint[], isEraser: boolean, quickShapePreviewId?: number, layerId?: string,
  ) => void;
  onCommitStroke?: (strokeData: StrokeCommitData, inkTiles?: Promise<TileData[]>) => void;
  onQuickShapeChange?: (shape: QuickShapeCandidate | null, info?: QuickShapeEditInfo) => void;
  onPulledStringChange?: (state: PulledStringState | null) => void;
}

/** What the candidate bar and the edit overlay show while a snapped shape is live */
export interface QuickShapeEditInfo {
  /** Alternatives for this stroke; the first is what it was recognised as */
  candidates: QuickShapeCandidate[];
  /** Which candidate the current shape came from (-1 once it has been edited away from all of them) */
  index: number;
  /** The pen has lifted and the shape waits for edits or a commit */
  editing: boolean;
}

export class StrokePipeline {
  private engine = new StrokeWorkerEngine();
  private brushRenderer: BrushRenderer;
  private layerManager: LayerManager;
  private viewport: CanvasViewport;
  private callbacks: StrokePipelineCallbacks;

  private isDrawing: boolean = false;
  private strokeId = 0;
  private cancelledThroughStrokeId = 0;
  private activeLayerId: string | null = null;
  /** Selected while a stroke was under way: the stroke stays on its layer, this one is next */
  private nextLayer?: { id: string | null };
  private wrapAroundEnabled = false;
  private strokeWrapAroundEnabled = false;
  private currentStrokePoints: StrokePoint[] = [];
  private lastValidPoint: RawPoint | null = null;
  private tabletStroke: TabletStroke | null = null;
  private motionPending = false;
  private touchMotion: TabletPoint[] = [];
  private onNeedsRender: (() => void) | null = null;

  public setOnNeedsRender(cb: (() => void) | null) {
    this.onNeedsRender = cb;
  }

  public setWrapAround(enabled: boolean): void {
    this.wrapAroundEnabled = enabled;
  }

  public isStrokeWrapped(): boolean {
    return this.strokeWrapAroundEnabled;
  }

  public hasPendingWork(): boolean {
    return this.motionPending || this.touchMotion.length > 0 || this.frameDabs.length > 0 ||
      Boolean(this.quickShapeCurrent && this.callbacks.onEmitPreviewDabs && this.pendingPreviewDabs.length);
  }
  private readonly frameDabs = new DoubleBufferedDabScratch();
  private pendingRelease?: PointerEvent;
  private releaseTimer?: ReturnType<typeof setTimeout>;
  private eraserProps?: BrushProperties;
  private strokeInk?: StrokeInk;
  private liftedAt = 0;
  private captureInkForStroke = false;
  private rawQuickShapePoints: QuickShapePoint[] = [];
  private quickShapeTimer?: ReturnType<typeof setTimeout>;
  private quickShapeHoldPoint?: QuickShapePoint;
  private quickShapeInitial?: QuickShapeCandidate;
  private quickShapeCurrent?: QuickShapeCandidate;
  private quickShapeAnchor?: QuickShapePoint;
  private quickShapePointer?: { point: QuickShapePoint; shift: boolean };
  private quickShapeShift = false;
  private quickShapeAvgPressure = 0.7;
  private quickShapeDabStyle?: { size: number; pressure: number; alpha: number };
  /** Size and alpha of every dab drawn so far: what the snapped shape has to look like */
  private quickShapeDrawnDabs: Array<{ size: number; pressure: number; alpha: number }> = [];
  private quickShapePreviewId?: number;
  private quickShapeOriginalTiles: TileCoord[] = [];
  private quickShapeOriginalPoints: StrokePoint[] = [];
  private quickShapeAllowed = false;
  private quickShapeCandidates: QuickShapeCandidate[] = [];
  private quickShapeCandidateIndex = 0;
  /** The pen lifted with a snapped shape: it stays uncommitted until commitQuickShapeEdit */
  private quickShapeEditing = false;
  /** The stroke as drawn up to the snap, to put it back (Esc) */
  private quickShapeRawStroke: RawPoint[] = [];
  private strokeProps?: BrushProperties;
  private springSolver: DynamicSpringSolver | null = null;
  private lastEventTime = 0;
  private strokePeakPressure = 0;
  private prevPositivePressure = 0;
  private inTailTaper = false;
  private taperLowPressure = 1;
  private taperLowTime = 0;
  private pendingSpikePoints: RawPoint[] = [];
  private activeInputDevice: StrokeInputDevice = 'pen';
  /** Every point fed to the stroke engine, so the finished stroke can be redrawn (taper / post-correction) */
  private strokeRawPoints: RawPoint[] = [];
  private strokeEngineConfig?: WorkerBrushConfig;
  /** The stroke was split by a contact gap: its segments are not redrawn as one path */
  private strokeHadGap = false;
  /** Simulated pressure whose ends the engine points along the line: their lengths in screen px */
  private simulatedEnds: { start: number; end: number } | undefined;
  private sprayTimer: ReturnType<typeof setInterval> | undefined;
  /** Where the airbrush came to rest and since when */
  private sprayRest = { x: 0, y: 0, since: 0 };
  /** Paint was added while resting: a redraw from the recorded path would lose it */
  private sprayed = false;
  /** While redrawing a finished stroke: its dabs are not streamed to the room again */
  private redrawingStroke = false;
  private redrawOriginal?: { tiles: TileCoord[]; points: StrokePoint[] };

  // Throttled preview dab buffer for socket streaming
  private pendingPreviewDabs: StrokePoint[] = [];
  private lastPreviewEmitTime: number = 0;
  private previewIntervalMs: number = 24; // ~40Hz streaming for smooth live preview

  /** Local-only getPredictedEvents() overlay (never stamped into tiles or sent to other painters) */
  private predictedOverlay: PredictedStrokeOverlay | null = null;
  /** Diameter of the latest emitted dab: the predicted overlay continues the stroke at that width */
  private lastDabSize = 0;

  constructor(
    brushRenderer: BrushRenderer,
    layerManager: LayerManager,
    viewport: CanvasViewport,
    callbacks: StrokePipelineCallbacks = {}
  ) {
    this.brushRenderer = brushRenderer;
    this.layerManager = layerManager;
    this.viewport = viewport;
    this.callbacks = callbacks;
  }

  public setPredictedOverlay(overlay: PredictedStrokeOverlay | null) {
    this.predictedOverlay?.clear();
    this.predictedOverlay = overlay;
  }

  /**
   * Draws up to two getPredictedEvents() samples ahead of the latest real contact sample.
   * Skipped for erasers, stabilized mouse/touch input, strong pen stabilization, ruler snapping
   * and wrap-around painting, where the committed stroke does not follow the raw pointer.
   */
  private updatePrediction(event: PointerEvent, motion: TabletMotion) {
    const overlay = this.predictedOverlay;
    if (!overlay) return;
    const props = this.strokeProps;
    const stabilizerLevel = props?.stabilizerLevel ?? 0;
    const predictionLevelLimit = this.tabletStroke?.isPen ? MAX_PREDICTION_STABILIZER_LEVEL : 0;
    const last = motion.runs.at(-1)?.at(-1);
    const ruler = RulerManager.getInstance().state;
    const rulerSnaps = props?.snapToRuler !== false && ruler.mode !== 'off' && ruler.mode !== 'symmetry' &&
      ruler.boundSource?.enabled !== false;
    if (!last || motion.lifted || !props || props.isEraser || this.eraserProps || this.strokeWrapAroundEnabled ||
        stabilizerLevel > predictionLevelLimit || rulerSnaps || !getPredictedStrokeEnabled()) {
      overlay.clear();
      return;
    }
    const predicted = filterPredictedSamples(last, readPredictedEvents(event));
    if (!predicted.length) {
      overlay.clear();
      return;
    }
    const from = this.viewport.screenToCanvas(last.clientX, last.clientY);
    overlay.show(from, predicted.map((p) => this.viewport.screenToCanvas(p.clientX, p.clientY)), {
      color: props.color,
      size: this.lastDabSize > 0 ? this.lastDabSize : props.size,
      opacity: props.opacity,
    });
  }

  public setActiveLayer(layerId: string | null) {
    this.nextLayer = undefined;
    if (this.activeLayerId !== layerId) {
      this.predictedOverlay?.clear();
      if (this.isDrawing && this.activeLayerId && !this.quickShapeCurrent) {
        this.nextLayer = { id: layerId };
        return;
      }
      if (this.quickShapeEditing) {
        this.commitQuickShapeEdit();
      } else if (this.quickShapeCurrent && this.activeLayerId) {
        this.layerManager.revertToPingPong(this.activeLayerId);
        this.cancelStroke();
      } else {
        this.flushFrameDabs();
        this.quickShapeAllowed = false;
        clearTimeout(this.quickShapeTimer);
      }
    }
    this.activeLayerId = layerId;
    this.brushRenderer.setMixerTileReader(
      layerId ? (col, row) => this.layerManager.readTileSync(layerId, col, row, 'after') : null
    );
  }

  private takeNextLayer() {
    const next = this.nextLayer;
    if (next) this.setActiveLayer(next.id);
  }

  public setCallbacks(callbacks: StrokePipelineCallbacks) {
    this.callbacks = callbacks;
  }

  public renderFrame() {
    this.flushTouchMotion();
    if (this.motionPending && this.tabletStroke) {
      this.motionPending = false;
      const motion = this.tabletStroke.consumeMotion();
      if (motion) this.applyMotion(this.tabletStroke, motion);
    }
    this.flushFrameDabs();
    if (this.quickShapeCurrent) this.emitQuickShapePreview();
  }

  /** 停住持續噴: while the airbrush rests, paint keeps coming at a steady rate */
  private startSpray(amount: number) {
    clearInterval(this.sprayTimer);
    this.sprayTimer = undefined;
    this.sprayed = false;
    if (amount <= 0) return;
    this.sprayRest = { x: NaN, y: NaN, since: performance.now() };
    let last = performance.now();
    let owed = 0;
    this.sprayTimer = setInterval(() => {
      const now = performance.now();
      const elapsed = Math.min(100, now - last);
      last = now;
      if (!this.isDrawing || !this.activeLayerId) {
        clearInterval(this.sprayTimer);
        this.sprayTimer = undefined;
        return;
      }
      if (!this.lastValidPoint || now - this.sprayRest.since < SPRAY_REST_MS) {
        owed = 0;
        return;
      }
      owed += (elapsed / 1000) * amount * SPRAY_DABS_PER_SECOND;
      const steps = Math.floor(owed);
      if (steps === 0) return;
      owed -= steps;
      this.sprayed = true;
      this.queueFrameDabs(this.engine.dwell(steps));
    }, 16);
  }

  private noteSprayMovement(point: { x: number; y: number }) {
    if (!this.sprayTimer) return;
    const moved = Math.hypot(point.x - this.sprayRest.x, point.y - this.sprayRest.y) * this.viewport.getState().zoom;
    if (!(moved <= SPRAY_REST_PX)) this.sprayRest = { x: point.x, y: point.y, since: performance.now() };
  }

  private queueFrameDabs(dabs: Float32Array) {
    if (!dabs.length) return;
    if (this.frameDabs.length + dabs.length > maxFrameDabFloats) this.flushFrameDabs();
    if (dabs.length >= maxFrameDabFloats || this.eraserProps || !this.brushRenderer.canBatchStrokeDabs() ||
      RulerManager.getInstance().state.mode === 'symmetry') {
      this.flushFrameDabs();
      this.emitDabs(dabs, this.strokeId, false, false);
      return;
    }
    this.frameDabs.append(dabs);
    this.onNeedsRender?.();
  }

  private flushFrameDabs() {
    if (!this.frameDabs.length) return;
    this.emitDabs(this.frameDabs.flush(), this.strokeId, false, false);
  }

  private emitDabs(dabsArray: Float32Array, strokeId: number, isStart: boolean, isFinish: boolean) {
    if (strokeId <= this.cancelledThroughStrokeId) return;

    this.brushRenderer.setStrokeSensors?.(this.engine.strokeSensors());
    const count = Math.floor(dabsArray.length / FLOATS_PER_DAB);
    const props = this.strokeProps ?? this.eraserProps ?? this.brushRenderer.getProperties();
    const eraseOverride = props.transparentErase ? true : undefined;
    if (count > 0) this.lastDabSize = dabsArray[(count - 1) * FLOATS_PER_DAB + 2];
    else if (isStart) this.lastDabSize = 0;
    if (this.quickShapeAllowed && !this.quickShapeCurrent && this.quickShapeDrawnDabs.length < 8192) {
      for (let i = 0; i < count; i++) {
        const o = i * FLOATS_PER_DAB;
        this.quickShapeDrawnDabs.push({ size: dabsArray[o + 2], pressure: dabsArray[o + 3], alpha: dabsArray[o + 4] });
      }
    }

    if (count > 0 && this.activeLayerId) {
      const layerItem = this.layerManager.getLayerItem(this.activeLayerId);
      if (layerItem) {
        const isAlphaLocked = Boolean(layerItem.model.alphaLocked);

        // Local zero-latency GPU rendering onto active layer: into the tiles the dabs touch (a sparse
        // layer never becomes one 305 MB texture for a stroke), unless the brush needs the whole layer
        const target = this.layerManager.drawTarget(this.activeLayerId, {
          whole: this.brushRenderer.needsWholeLayer(), ink: this.strokeInk,
        });
        if (target) {
          // Soft brushes blend this stroke in a float copy of the layer (no collaborative ink capture)
          this.brushRenderer.setStrokeShadow?.(this.strokeInk ? null : this.activeLayerId);
          if (this.strokeWrapAroundEnabled) {
            this.stampWrappedDabs(target, dabsArray, count, isAlphaLocked, props);
          } else {
            this.brushRenderer.stampDabs(target, dabsArray, count, undefined, eraseOverride, isAlphaLocked, this.eraserProps);
            this.onNeedsRender?.();

            // Collect points for preview streaming and final Op commit
            const rulerMgr = RulerManager.getInstance();
            const shouldSnap = props.snapToRuler !== false;
            const isSymmetry = shouldSnap && rulerMgr.state.mode === 'symmetry';

            if (isSymmetry) {
              // stampDabs above already drew every symmetric copy; here they are only collected for
              // preview streaming and the op. Stamping them again drew each mirror twice and turned a
              // 3×3 tile array into 5×5.
              for (let i = 0; i < count; i++) {
                const offset = i * FLOATS_PER_DAB;
                const origPt = {
                  x: Math.round(dabsArray[offset] * 10) / 10,
                  y: Math.round(dabsArray[offset + 1] * 10) / 10,
                  pressure: Math.round(dabsArray[offset + 3] * 100) / 100,
                };
                this.currentStrokePoints.push(origPt);
                if (this.callbacks.onEmitPreviewDabs && !this.redrawingStroke) this.pendingPreviewDabs.push(origPt);

                const symPts = rulerMgr.getSymmetryPoints(origPt);
                // symPts[0] is the original point; subsequent entries are mirrored counterparts
                for (let s = 1; s < symPts.length; s++) {
                  const sp = symPts[s];
                  const symDab = { x: sp.x, y: sp.y, pressure: origPt.pressure };
                  this.currentStrokePoints.push(symDab);
                  if (this.callbacks.onEmitPreviewDabs && !this.redrawingStroke) this.pendingPreviewDabs.push(symDab);
                }
              }
            } else {
              for (let i = 0; i < count; i++) {
                const offset = i * FLOATS_PER_DAB;
                const pt = {
                  x: Math.round(dabsArray[offset] * 10) / 10,
                  y: Math.round(dabsArray[offset + 1] * 10) / 10,
                  pressure: Math.round(dabsArray[offset + 3] * 100) / 100,
                };
                this.currentStrokePoints.push(pt);
                if (this.callbacks.onEmitPreviewDabs && !this.redrawingStroke) this.pendingPreviewDabs.push(pt);
              }
            }
          }

          // Check throttled preview dab emission
          const now = this.callbacks.onEmitPreviewDabs ? performance.now() : 0;
          if (
            !this.quickShapeCurrent && this.callbacks.onEmitPreviewDabs &&
            this.pendingPreviewDabs.length > 0 &&
            (now - this.lastPreviewEmitTime >= this.previewIntervalMs || isStart || isFinish)
          ) {
            this.emitFreehandPreview(props.isEraser, now);
          }
          this.brushRenderer.setStrokeShadow?.(null);
        }
      }
    }

    if (isFinish) {
      this.brushRenderer.endStrokeShadow?.();
      if (this.strokeWrapAroundEnabled && !this.quickShapeCurrent && this.pendingPreviewDabs.length) {
        this.emitFreehandPreview(props.isEraser, performance.now());
      }
      // Finalize stroke Op
      if (this.callbacks.onCommitStroke && this.currentStrokePoints.length > 0) {
        const commit = this.callbacks.onCommitStroke;
        const stroke: StrokeCommitData = {
          brush: props.customBrushUrl ? 'CustomBrush' : 'StandardBrush',
          layerId: this.activeLayerId ?? undefined,
          color: props.color,
          size: props.size,
          opacity: props.opacity,
          flow: props.flow,
          hardness: props.hardness,
          spacing: props.spacing,
          isEraser: props.isEraser,
          pointsCount: this.currentStrokePoints.length,
          // Spread over the whole stroke (not its first 200 points): others use it as the stroke's footprint
          samplePoints: this.currentStrokePoints.filter((_, i, all) => i % Math.ceil(all.length / 400) === 0 || i === all.length - 1),
          allPoints: [...this.currentStrokePoints],
          ...(this.strokeWrapAroundEnabled && { wrapAround: true }),
          ...(this.redrawOriginal && {
            redrawn: true,
            originalTiles: this.redrawOriginal.tiles,
            originalPoints: this.redrawOriginal.points,
          }),
          ...(this.quickShapeCurrent && {
            quickShapeKind: this.quickShapeCurrent.kind,
            quickShapePreviewId: this.quickShapePreviewId,
            originalTiles: this.quickShapeOriginalTiles,
            originalPoints: this.quickShapeOriginalPoints,
          }),
        };
        const ink = this.strokeInk;
        this.strokeInk = undefined;
        const finish = (cancelled: boolean) => {
          if (cancelled) {
            if (ink) this.layerManager.releaseStrokeInk(ink);
            return;
          }
          commit(stroke, ink && this.layerManager.readStrokeInk(ink));
        };
        if (!stroke.layerId || !this.layerManager.deferDiskCommit?.(stroke.layerId, finish)) finish(false);
      } else if (this.strokeInk) {
        this.layerManager.releaseStrokeInk(this.strokeInk);
        this.strokeInk = undefined;
      }
      if (this.liftedAt) noteStrokeTime(performance.now() - this.liftedAt);
      this.liftedAt = 0;
      this.currentStrokePoints = [];
      this.pendingPreviewDabs = [];
      this.lastValidPoint = null;
      this.isDrawing = false;
      this.eraserProps = undefined;
      this.springSolver = null;
      this.clearQuickShape();
      this.takeNextLayer();
    }
  }

  private emitFreehandPreview(isEraser: boolean, now: number) {
    const points = this.pendingPreviewDabs;
    const chunkSize = this.strokeWrapAroundEnabled ? 512 : points.length;
    for (let i = 0; i < points.length; i += chunkSize) {
      this.callbacks.onEmitPreviewDabs?.(points.slice(i, i + chunkSize), isEraser);
    }
    this.pendingPreviewDabs = [];
    this.lastPreviewEmitTime = now;
  }

  private stampWrappedDabs(target: BrushTarget, dabs: Float32Array, count: number,
    isAlphaLocked: boolean, props: BrushProperties,
  ) {
    const { width, height } = this.layerManager.getCanvasDimensions();
    const ruler = RulerManager.getInstance();
    const symmetry = props.snapToRuler !== false && ruler.state.mode === 'symmetry';
    const instances: Array<Array<{ x: number; y: number }>> = [];
    const baseDabs: number[] = [];
    for (let i = 0; i < count; i++) {
      const offset = i * FLOATS_PER_DAB;
      const point = { x: dabs[offset], y: dabs[offset + 1] };
      const size = dabs[offset + 2];
      const pressure = Math.round(dabs[offset + 3] * 100) / 100;
      const tiltScale = 1 + (props.tiltSize ?? 0) * dabs[offset + 6] * 1.5;
      const radius = Math.max(size * 0.65, size * tiltScale * (props.customBrushUrl ? 0.71 : 0.65) + 1);
      for (const { x, y } of symmetry ? ruler.getSymmetryPoints(point) : [point]) {
        const copies = getWrappedStampPoints(x, y, radius, width, height);
        if (!copies.length) continue;
        instances.push(copies);
        baseDabs.push(copies[0].x, copies[0].y, size, dabs[offset + 3], dabs[offset + 4], dabs[offset + 5], dabs[offset + 6]);
        for (const copy of copies) {
          const preview = { x: copy.x, y: copy.y, pressure };
          this.currentStrokePoints.push(preview);
          if (this.callbacks.onEmitPreviewDabs) this.pendingPreviewDabs.push(preview);
        }
      }
    }
    this.brushRenderer.stampDabs(target, Float32Array.from(baseDabs), instances.length,
      undefined, props.transparentErase ? true : undefined, isAlphaLocked, this.eraserProps, instances);
    this.onNeedsRender?.();
  }

  private trackQuickShapePoint(point: QuickShapePoint) {
    if (!this.quickShapeAllowed || !getQuickShapeEnabled()) return;
    const mode = RulerManager.getInstance().state.mode;
    if (mode !== 'off' && mode !== 'symmetry') {
      this.quickShapeAllowed = false;
      return;
    }
    const previous = this.rawQuickShapePoints.at(-1);
    if (!previous || Math.hypot(point.x - previous.x, point.y - previous.y) >= 0.5) {
      this.rawQuickShapePoints.push(point);
    }
    const hold = this.quickShapeHoldPoint;
    const tolerance = Math.max(5, 6 / Math.max(0.1, this.viewport.getState().zoom));
    if (hold && Math.hypot(point.x - hold.x, point.y - hold.y) <= tolerance) return;
    this.quickShapeHoldPoint = point;
    clearTimeout(this.quickShapeTimer);
    startHoldTimer(getQuickShapeDelayMs(), () => {
      const timer = this.quickShapeTimer;
      if (!this.isDrawing || this.pendingRelease || timer === undefined) return;
      // Coalesced or native samples can be waiting for the next frame when the hold expires.
      this.renderFrame();
      if (!this.isDrawing || this.quickShapeTimer !== timer) return;
      this.quickShapeTimer = undefined;
      const currentMode = RulerManager.getInstance().state.mode;
      if (!this.quickShapeAllowed || !getQuickShapeEnabled() || (currentMode !== 'off' && currentMode !== 'symmetry')) return;
      const { primary: candidate, candidates } = quickShapeCandidates(this.rawQuickShapePoints, quickShapeRecognizeOptions());
      if (!candidate || !this.activeLayerId) return;
      this.quickShapeCandidates = candidates;
      this.quickShapeCandidateIndex = Math.max(0, candidates.findIndex(c => c.kind === candidate.kind));
      this.quickShapeRawStroke = [...this.strokeRawPoints];
      let weightedPressure = 0;
      let length = 0;
      for (let i = 1; i < this.rawQuickShapePoints.length; i++) {
        const a = this.rawQuickShapePoints[i - 1];
        const b = this.rawQuickShapePoints[i];
        const step = Math.hypot(b.x - a.x, b.y - a.y);
        weightedPressure += step * ((a.pressure ?? 0.7) + (b.pressure ?? 0.7)) / 2;
        length += step;
      }
      this.quickShapeAvgPressure = length ? weightedPressure / length : 0.7;
      this.quickShapeAnchor = this.rawQuickShapePoints.at(-1)!;
      this.quickShapeInitial = candidate;
      this.quickShapePreviewId = performance.timeOrigin + performance.now();
      this.quickShapeOriginalTiles = this.layerManager.editedSparseTiles(this.activeLayerId) ?? [];
      this.quickShapeOriginalPoints = this.currentStrokePoints;
      this.quickShapeDabStyle = this.typicalDab(this.quickShapeAnchor);
      this.renderSnappedQuickShape(candidate);
    }, (timer) => { this.quickShapeTimer = timer; });
  }

  /**
   * The tip a snapped shape is drawn with: the usual dab of the stroke as drawn. The first dab of a
   * stroke is no guide, a start taper or size by speed makes it the thinnest one.
   */
  private typicalDab(anchor: QuickShapePoint): { size: number; pressure: number; alpha: number } {
    const drawn = this.quickShapeDrawnDabs.filter(d => d.size > 0).sort((a, b) => a.size - b.size);
    const usual = drawn[drawn.length >> 1];
    const config = this.strokeEngineConfig;
    const hasTaper = Boolean(config?.taper);
    if (usual && !hasTaper) return usual;
    // Tapered: the lead-in may be most of a short stroke, so ask for the same pressure without it
    const point = { ...this.lastValidPoint!, ...anchor, pressure: this.quickShapeAvgPressure };
    const dab = config ? this.engine.initStroke({ ...config, taper: undefined, dabCount: 1, scatterBoth: false }, point) : this.engine.startSegment(point);
    const full = { size: dab[2], pressure: dab[3], alpha: dab[4] };
    return usual && usual.size > full.size ? usual : full;
  }

  private renderSnappedQuickShape(candidate: QuickShapeCandidate) {
    if (!this.activeLayerId || !this.strokeProps || !this.quickShapeDabStyle) return;
    const props = this.strokeProps;
    const { size, pressure } = this.quickShapeDabStyle;
    // A shape stamps each spot once: give it the density the brush's piled-up stamps would have had
    const piled = props.scatter > 0 ? 1 : dabsPerStep(props.dabCount,
      props.dynamics?.count && { ...props.dynamics.count, random: 0 }, { pressure, tilt: 0, velocity: 0, rand: 0 });
    this.layerManager.revertToPingPong(this.activeLayerId);
    if (this.strokeInk) this.layerManager.releaseStrokeInk(this.strokeInk);
    this.strokeInk = this.captureInkForStroke ? new Map() : undefined;
    this.brushRenderer.resetStrokeState();
    this.quickShapeCurrent = candidate;
    this.currentStrokePoints = [];
    this.pendingPreviewDabs = [];
    const wanted = this.engine.stampSpacing(size);
    const points = sampleQuickShapePoints(candidate, wanted, pressure);
    // The sampler has its own limits (1 px, a most number of points): wider steps need stronger stamps
    let length = 0;
    for (let i = 1; i < points.length; i++) length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    const wider = Math.max(1, length / Math.max(1, points.length - 1) / wanted);
    const alpha = 1 - Math.pow(1 - this.quickShapeDabStyle.alpha, piled * wider);
    const closed = isClosedQuickShapeKind(candidate.kind);
    const dabs = buildQuickShapeDabs(points, size, alpha, props.angleMode === 'fixed' ? 0 : undefined);
    // The closing sample supplies the seam tangent. Stamp that position once.
    const limit = closed ? dabs.length - FLOATS_PER_DAB : dabs.length;
    for (let i = 0; i < limit; i += maxFrameDabFloats) {
      this.emitDabs(dabs.subarray(i, Math.min(i + maxFrameDabFloats, limit)), this.strokeId, false, false);
    }
    this.emitQuickShapePreview();
    this.onNeedsRender?.();
    this.notifyQuickShape();
  }

  private notifyQuickShape() {
    const shape = this.quickShapeCurrent;
    this.callbacks.onQuickShapeChange?.(shape ?? null, shape ? {
      candidates: this.quickShapeCandidates, index: this.quickShapeCandidateIndex, editing: this.quickShapeEditing,
    } : undefined);
  }

  private emitQuickShapePreview(force = false) {
    const now = performance.now();
    if (this.pendingPreviewDabs.length && (force || now - this.lastPreviewEmitTime >= this.previewIntervalMs)) {
      const points = this.pendingPreviewDabs;
      // The room accepts at most 512 dabs per preview packet. Keep its full footprint.
      const preview = points.length <= 512 ? points : Array.from({ length: 512 }, (_, i) =>
        points[Math.round(i * (points.length - 1) / 511)]);
      this.callbacks.onEmitPreviewDabs?.(
        preview, Boolean(this.strokeProps?.isEraser), this.quickShapePreviewId, this.activeLayerId ?? undefined,
      );
      this.pendingPreviewDabs = [];
      this.lastPreviewEmitTime = now;
    }
  }

  private adjustQuickShape(clientX: number, clientY: number) {
    if (!this.quickShapeInitial || !this.quickShapeAnchor) return;
    const point = this.viewport.screenToCanvas(clientX, clientY);
    const previous = this.quickShapePointer;
    if (previous?.point.x === point.x && previous.point.y === point.y && previous.shift === this.quickShapeShift) return;
    this.quickShapePointer = { point, shift: this.quickShapeShift };
    this.renderSnappedQuickShape(adjustQuickShapeByPointer(this.quickShapeInitial, this.quickShapeAnchor, point, this.quickShapeShift));
  }

  private clearQuickShape(cancelled = false) {
    clearTimeout(this.quickShapeTimer);
    this.quickShapeTimer = undefined;
    if (cancelled && this.quickShapeCurrent) {
      this.callbacks.onEmitPreviewDabs?.(
        [], Boolean(this.strokeProps?.isEraser), this.quickShapePreviewId, this.activeLayerId ?? undefined,
      );
    }
    this.captureInkForStroke = false;
    this.quickShapeAllowed = false;
    this.rawQuickShapePoints = [];
    this.quickShapeHoldPoint = undefined;
    this.quickShapeInitial = undefined;
    this.quickShapeCurrent = undefined;
    this.quickShapeAnchor = undefined;
    this.quickShapePointer = undefined;
    this.quickShapeDabStyle = undefined;
    this.quickShapeDrawnDabs = [];
    this.quickShapePreviewId = undefined;
    this.quickShapeOriginalTiles = [];
    this.quickShapeOriginalPoints = [];
    this.quickShapeCandidates = [];
    this.quickShapeCandidateIndex = 0;
    this.quickShapeEditing = false;
    this.quickShapeRawStroke = [];
    this.callbacks.onQuickShapeChange?.(null);
  }

  /**
   * Handle pointer down event
   */
  public handlePointerDown(e: React.PointerEvent<HTMLCanvasElement> | PointerEvent, eraserProps?: BrushProperties, captureInk = false) {
    if (!this.activeLayerId || this.isDrawing) return;
    this.predictedOverlay?.clear();
    this.commitQuickShapeEdit();

    const tablet = startTabletStroke(e);
    this.tabletStroke = tablet;
    this.eraserProps = eraserProps;
    const baseProps = eraserProps ?? this.brushRenderer.getProperties();
    const expState = getBrushExperienceState();
    const transparentErase = !eraserProps && !baseProps.isEraser && expState.brushEraseMode;
    this.captureInkForStroke = captureInk && !eraserProps && !transparentErase && !baseProps.colorMixing && strokeBlendMode(baseProps) === 'normal';
    if (this.captureInkForStroke) this.strokeInk = new Map();
    const spray = !eraserProps && !baseProps.isEraser && !transparentErase && baseProps.brushType === 'airbrush'
      ? Math.max(0, Math.min(1, baseProps.airbrushBuildUp ?? 0)) : 0;
    this.startSpray(spray);
    // Holding still sprays, so it cannot also ask for a neat shape
    this.quickShapeAllowed = getQuickShapeEnabled() && spray === 0;
    this.quickShapeDrawnDabs = [];
    this.quickShapeShift = e.shiftKey;
    this.strokeId++;
    this.strokeWrapAroundEnabled = this.wrapAroundEnabled;
    this.isDrawing = true;
    this.layerManager.markInteractive();
    this.currentStrokePoints = [];
    this.lastValidPoint = null;
    this.pendingPreviewDabs = [];
    this.lastPreviewEmitTime = performance.now();

    this.brushRenderer.resetStrokeState();

    this.strokeProps = transparentErase
      ? { ...baseProps, isEraser: true, transparentErase: true }
      : { ...baseProps };
    if (!tablet.awaitingNativeStart) this.beginStroke(tablet, tablet.initialPoint);
    tablet.onMotionAvailable = () => {
      this.motionPending = true;
      this.onNeedsRender?.();
    };
    this.motionPending = tablet.hasNativeMotion;
    if (this.motionPending) this.onNeedsRender?.();
  }

  private resolveInputDevice(tablet: TabletStroke, initial: TabletPoint): StrokeInputDevice {
    if (tablet.isPen) return 'pen';
    if (initial.pointerType === 'touch' || tablet.isTouchSimulated) return 'touch';
    return 'mouse';
  }

  public getPulledStringState(): PulledStringState | null {
    if (!this.isDrawing) return null;
    const state = this.engine.getPulledStringState();
    return state.active ? state : null;
  }

  private emitPulledStringState(active = this.isDrawing) {
    if (!this.callbacks.onPulledStringChange) return;
    if (!active) {
      this.callbacks.onPulledStringChange(null);
      return;
    }
    const state = this.engine.getPulledStringState();
    this.callbacks.onPulledStringChange(state.active ? state : null);
  }

  private beginStroke(tablet: TabletStroke, initial: TabletPoint) {
    const props = this.strokeProps!;
    const shouldSnap = props.snapToRuler !== false;

    const localPt = this.viewport.screenToCanvas(initial.clientX, initial.clientY);
    const rulerMgr = RulerManager.getInstance();
    if (shouldSnap) rulerMgr.onStrokeStart(localPt);
    const snapped = shouldSnap ? rulerMgr.snapPoint(localPt) : { point: localPt, snapped: false };
    const strokeStartPt = snapped.point;

    const inputDevice = this.resolveInputDevice(tablet, initial);
    this.activeInputDevice = inputDevice;
    const isEraserStroke = Boolean(this.eraserProps || props.isEraser);
    // Simulated pressure on a brush whose width follows the pen: both ends are pointed along the drawn line
    const pathEnds = !isEraserStroke && props.brushType !== 'airbrush' && props.dynamics?.size?.pressure !== false &&
      props.minSize < props.size * 0.9 && props.engineV3?.mode !== 'silhouette' ? tablet.shapeSimulatedEnds() : undefined;
    this.simulatedEnds = pathEnds;
    const pressure = this.eraserProps && !tablet.isPen && !tablet.isTouchSimulated ? 1 : tablet.pressure(initial).normalized;
    const time = eventTime(initial);
    this.lastEventTime = time;

    const initialPoint: RawPoint = {
      x: strokeStartPt.x,
      y: strokeStartPt.y,
      pressure,
      tiltX: initial.tiltX,
      tiltY: initial.tiltY,
      twist: penTwist(initial),
      time,
    };
    if (this.activeLayerId) this.layerManager.prefetchColdTilesNear?.(this.activeLayerId, initialPoint.x, initialPoint.y);
    const springCfg = props.engineV3?.dynamicSpring;
    if (springCfg?.enabled) {
      this.springSolver = new DynamicSpringSolver(springCfg);
      this.springSolver.reset(initialPoint.x, initialPoint.y, time);
    } else {
      this.springSolver = null;
    }
    this.lastValidPoint = initialPoint;
    this.trackQuickShapePoint({ ...localPt, pressure });

    this.resetTailTaperState(initialPoint);
    const deviceLiveTaper = inputDevice === 'mouse'
      ? getMouseLiveTaper()
      : inputDevice === 'touch'
        ? getTouchLiveTaper()
        : null;
    const endingStyle = normalizeStrokeEndingStyle(
      props.strokeEndingStyle ?? (deviceLiveTaper?.enabled ? deviceLiveTaper.style : undefined) ?? getGlobalStrokeEndingStyle(),
      'natural',
    );
    const explicitTaper = !isEraserStroke && isStrokeTaperActive(props.strokeTaper)
      ? normalizeStrokeTaper(props.strokeTaper)
      : undefined;
    // Mouse/touch live start lead-in without double-stacking explicit brush strokeTaper
    const effectiveLiveTaper = explicitTaper
      ? explicitTaper
      : (!isEraserStroke && deviceLiveTaper?.enabled && endingStyle !== 'off' && deviceLiveTaper.startLengthPx > 0
        ? {
            enabled: true,
            taperStartPx: deviceLiveTaper.startLengthPx,
            taperEndPx: 0,
            taperMinSizeRatio: deviceLiveTaper.minSizeRatio,
            taperOpacity: endingStyle === 'soft',
          }
        : pathEnds && pathEnds.start > 0 && endingStyle !== 'off'
          ? {
              enabled: true,
              taperStartPx: Math.max(pathEnds.start / Math.max(0.1, this.viewport.getState().zoom),
                props.size * 3 * pathEnds.start / DEFAULT_SIMULATED_PRESSURE_SETTINGS.leadInLength),
              taperEndPx: 0,
              taperMinSizeRatio: Math.max(SIMULATED_TIP, props.minSize / props.size),
              taperOpacity: false,
            }
          : undefined);
    const viewportZoom = Math.max(0.01, this.viewport.getState().zoom);
    const stabilizerMode = props.stabilizerMode ?? 'weighted';
    const effectiveSpacing = computeLargeBrushGuardSpacing(
      props.size,
      props.spacing,
      getBrushExperienceState().largeBrushGuard,
      props.hardness,
    );

    this.strokeEngineConfig = {
      size: props.size,
      minSize: props.minSize,
      hardness: props.hardness,
      flow: props.flow,
      spacing: effectiveSpacing,
      isEraser: props.isEraser,
      eraserMode: this.eraserProps?.eraserMode,
      opacity: props.opacity,
      stabilizerLevel: props.stabilizerLevel,
      stabilizerMode,
      stabilizerConfig: {
        mode: stabilizerMode,
        ...props.stabilizerConfig,
      },
      viewportZoom,
      stabilizerFastLevel: props.stabilizerSpeedAdaptive ? props.stabilizerFastLevel ?? DEFAULT_STABILIZER_FAST_LEVEL : undefined,
      inputDevice,
      endingStyle,
      liveVelocityTaper: !isEraserStroke && deviceLiveTaper?.enabled ? deviceLiveTaper.liveVelocityTaper : 0,
      sensorMatrix: !isEraserStroke ? props.engineV3?.sensorMatrix : undefined,
      strokeRandom: Math.random(),
      pixelPerfect: props.pixelPerfect,
      // Pen and raw strokes reach the latest sample without a half-packet of spline lag.
      // On Android (including external pen displays under DeX), keep C¹ quadratic midpoint splines
      // when stabilizer > 0 so fast curves stay smooth instead of forming polygonal kinks.
      followSamples: (!isAndroidInputHost() && tablet.isPen) || props.stabilizerLevel === 0,
      lowRateInput: !tablet.isPen,
      scatter: props.scatter,
      dabCount: props.dabCount,
      scatterBoth: props.scatterBoth,
      pressureCurve: tablet.curve ?? props.pressureCurve,
      colorMixing: props.colorMixing,
      paintAmount: props.paintAmount,
      brushType: props.brushType,
      antiAlias: props.antiAlias,
      angleMode: props.angleMode,
      dynamics: props.dynamics,
      // Live drawing applies start taper only; end taper is unified once at finish
      taper: effectiveLiveTaper,
    };
    this.strokeRawPoints = [initialPoint];
    this.strokeHadGap = false;
    const dabs = this.engine.initStroke(this.strokeEngineConfig, initialPoint);
    this.emitDabs(dabs, this.strokeId, true, false);
    this.emitPulledStringState(true);
  }

  /**
   * Handle pointer move event with high-frequency Chromium coalesced events
   */
  public handlePointerMove(e: React.PointerEvent<HTMLCanvasElement> | PointerEvent) {
    const tablet = this.tabletStroke;
    if (!this.isDrawing || !tablet || tablet.pointerId !== e.pointerId) return;

    this.quickShapeShift = e.shiftKey;
    const native = 'nativeEvent' in e ? e.nativeEvent : e;
    // Every contact sample between frames (getCoalescedEvents / pointerrawupdate, pen and touch alike)
    const motion = tablet.contactPoints(native);
    if (this.quickShapeCurrent) {
      this.predictedOverlay?.clear();
      if (motion.lifted) this.finishInterruptedStroke(tablet.pointerId);
      else this.adjustQuickShape(e.clientX, e.clientY);
      return;
    }
    if (this.callbacks.coalesceTouch && e.pointerType === 'touch' && !motion.lifted && motion.runs.length === 1) {
      const samples = motion.runs[0];
      if (this.touchMotion.length + samples.length > 256) this.flushTouchMotion();
      if (samples.length > 256) {
        this.applyMotion(tablet, motion);
      } else if (samples.length > 0) {
        const wasEmpty = this.touchMotion.length === 0;
        this.touchMotion.push(...samples);
        if (wasEmpty) this.onNeedsRender?.();
      }
      this.updatePrediction(native, motion);
      return;
    }
    this.flushTouchMotion();
    this.applyMotion(tablet, motion);
    if (this.isDrawing) this.updatePrediction(native, motion);
    else this.predictedOverlay?.clear();
  }

  private flushTouchMotion() {
    if (!this.touchMotion.length) return;
    const run = this.touchMotion;
    this.touchMotion = [];
    if (this.tabletStroke) this.applyMotion(this.tabletStroke, { runs: [run], lifted: false });
  }

  private applyMotion(tablet: TabletStroke, { runs, lifted }: TabletMotion, releaseEvent?: PointerEvent) {
    if (this.quickShapeCurrent) {
      if (lifted) this.finishInterruptedStroke(tablet.pointerId);
      else {
        const last = runs.at(-1)?.at(-1);
        if (last) this.adjustQuickShape(last.clientX, last.clientY);
      }
      return;
    }
    // A tablet contact gap is kept as separate painted segments, so it cannot become one shape.
    if (runs.length > 1) this.quickShapeAllowed = false;
    const rulerMgr = RulerManager.getInstance();
    const props = this.strokeProps!;
    const shouldSnap = props.snapToRuler !== false;

    runs.forEach((contactEvents, index) => {
      if (contactEvents.length === 0) return;
      if (!this.lastValidPoint) {
        if (tablet.hasNativeMotion) {
          this.beginStroke(tablet, contactEvents[0]);
          contactEvents = contactEvents.slice(1);
          index = 0;
        } else {
          this.beginStroke(tablet, tablet.initialPoint);
        }
        if (contactEvents.length === 0) return;
      }
      let time = this.lastEventTime;
      const points: RawPoint[] = contactEvents.map((ev) => {
        const local = this.viewport.screenToCanvas(ev.clientX, ev.clientY);
        const snapped = shouldSnap ? rulerMgr.snapPoint(local) : { point: local, snapped: false };
        const pressure = tablet.pressure(ev).normalized;
        this.trackQuickShapePoint({ ...local, pressure });
        const capturedAt = eventTime(ev);
        time = capturedAt > time ? capturedAt : time + 0.5;
        const springPt = this.springSolver
          ? this.springSolver.step(snapped.point.x, snapped.point.y, time)
          : null;
        return {
          x: springPt ? springPt.x : snapped.point.x,
          y: springPt ? springPt.y : snapped.point.y,
          pressure: this.eraserProps && !tablet.isPen && !tablet.isTouchSimulated ? 1 : pressure,
          tiltX: ev.tiltX,
          tiltY: ev.tiltY,
          twist: penTwist(ev),
          time,
        };
      });
      if (index > 0 && tablet.curve) {
        this.engine.setPressureCurve(tablet.curve, tablet.isPen);
      }

      if (index > 0) {
        this.strokeHadGap = true;
        // Finish the last known path without drawing across the location gap. Both runs stay in one undo step.
        this.flushPendingSpikePoints(true);
        this.flushFrameDabs();
        this.emitDabs(this.engine.finishStroke(this.lastValidPoint ?? undefined), this.strokeId, false, false);
        this.emitDabs(this.engine.startSegment(points[0]), this.strokeId, false, false);
        this.lastValidPoint = points[0];
        this.resetTailTaperState(points[0]);
      }
      this.lastEventTime = points[points.length - 1].time ?? this.lastEventTime;
      const incoming = this.filterPenTailPoints(index > 0 ? points.slice(1) : points, tablet.isPen);
      if (incoming.length > 0) {
        this.lastValidPoint = incoming[incoming.length - 1];
        this.recordRawPoints(incoming);
        this.queueFrameDabs(this.engine.addRawPoints(incoming));
        this.noteSprayMovement(this.lastValidPoint);
        this.emitPulledStringState(true);
      }
    });

    // Release ends the stroke at its last recorded contact point.
    if (lifted) {
      const releasePressure = tablet.isSimulatedPressure ? tablet.releasePressure(releaseEvent).normalized : undefined;
      this.finishInterruptedStroke(tablet.pointerId, releasePressure);
    }
  }

  private resetTailTaperState(initialPoint?: RawPoint) {
    const p = initialPoint?.pressure ?? 0;
    this.strokePeakPressure = p;
    this.prevPositivePressure = p > 0 ? p : 0;
    this.inTailTaper = false;
    this.taperLowPressure = 1;
    this.taperLowTime = initialPoint?.time ?? this.lastEventTime;
    this.pendingSpikePoints = [];
  }

  private filterPenTailPoints(points: RawPoint[], isPen: boolean): RawPoint[] {
    if (!isPen) return points;
    const accepted: RawPoint[] = [];
    for (const pt of points) {
      const p = pt.pressure;
      const t = pt.time ?? this.lastEventTime;

      if (this.inTailTaper) {
        const spikeCeiling = Math.max(this.taperLowPressure + 0.035, this.taperLowPressure * 1.35);
        if (p <= spikeCeiling && p < 0.18) {
          if (this.pendingSpikePoints.length > 0) {
            for (const sp of this.pendingSpikePoints) {
              accepted.push({ ...sp, pressure: Math.min(sp.pressure, this.taperLowPressure) });
            }
            this.pendingSpikePoints = [];
          }
          if (p > 0 && p < this.taperLowPressure) {
            this.taperLowPressure = p;
          }
          this.taperLowTime = t;
          if (p > 0) this.prevPositivePressure = p;
          accepted.push(pt);
          continue;
        }

        const dt = t - this.taperLowTime;
        if (this.pendingSpikePoints.length < 2 && dt <= 32) {
          this.pendingSpikePoints.push(pt);
          continue;
        }

        for (const sp of this.pendingSpikePoints) {
          this.strokePeakPressure = Math.max(this.strokePeakPressure, sp.pressure);
          if (sp.pressure > 0) this.prevPositivePressure = sp.pressure;
          accepted.push(sp);
        }
        this.pendingSpikePoints = [];
        if (p > 0 && p < 0.18) {
          this.inTailTaper = true;
          this.taperLowPressure = p;
          this.taperLowTime = t;
        } else {
          this.inTailTaper = false;
          this.taperLowPressure = 1;
        }
        this.strokePeakPressure = Math.max(this.strokePeakPressure, p);
        if (p > 0) this.prevPositivePressure = p;
        accepted.push(pt);
        continue;
      }

      if (
        this.strokePeakPressure >= 0.12 &&
        p > 0 &&
        p < 0.18 &&
        p <= this.strokePeakPressure * 0.65 &&
        p <= this.prevPositivePressure
      ) {
        this.inTailTaper = true;
        this.taperLowPressure = p;
        this.taperLowTime = t;
      } else {
        this.strokePeakPressure = Math.max(this.strokePeakPressure, p);
      }
      if (p > 0) this.prevPositivePressure = p;
      accepted.push(pt);
    }
    return accepted;
  }

  private flushPendingSpikePoints(clamp: boolean) {
    if (this.pendingSpikePoints.length === 0) return;
    const toFlush = clamp
      ? this.pendingSpikePoints.map((sp) => ({
          ...sp,
          pressure: Math.min(sp.pressure, this.taperLowPressure),
        }))
      : this.pendingSpikePoints;
    this.pendingSpikePoints = [];
    this.lastValidPoint = toFlush[toFlush.length - 1];
    this.lastEventTime = this.lastValidPoint.time ?? this.lastEventTime;
    this.recordRawPoints(toFlush);
    this.queueFrameDabs(this.engine.addRawPoints(toFlush));
  }

  public finishInterruptedStroke(pointerId: number, releasePressure?: number) {
    const tablet = this.tabletStroke;
    if (!this.isDrawing || !tablet || tablet.pointerId !== pointerId) return;
    this.predictedOverlay?.clear();
    this.flushTouchMotion();
    this.isDrawing = false;
    this.emitPulledStringState(false);
    this.clearPendingRelease();
    this.motionPending = false;
    this.tabletStroke = null;
    tablet.finish();
    if (this.quickShapeCurrent) {
      if (this.strokeProps?.snapToRuler !== false) RulerManager.getInstance().onStrokeEnd();
      this.emitQuickShapePreview(true);
      if (getQuickShapeOptions().editAfterLift && !(typeof document !== 'undefined' && document.hidden)) {
        // Keep the shape live: the frame, nodes and candidate bar edit it until it is committed
        this.quickShapeEditing = true;
        this.notifyQuickShape();
        return;
      }
      this.emitDabs(new Float32Array(), this.strokeId, false, true);
      return;
    }
    this.flushPendingSpikePoints(true);
    if (!this.lastValidPoint) {
      this.cancelStroke();
      return;
    }
    const props = this.strokeProps!;
    if (props.snapToRuler !== false) RulerManager.getInstance().onStrokeEnd();
    let endPt = tablet.isPen && !tablet.hasNativeMotion && props.brushType !== 'pen' && props.minSize > 0
      ? { ...this.lastValidPoint, pressure: Math.min(this.lastValidPoint.pressure, Math.max(0.04, this.lastValidPoint.pressure * 0.55)) }
      : this.lastValidPoint;
    if (releasePressure !== undefined) endPt = { ...endPt, pressure: releasePressure };
    this.finishStrokeDabs(endPt, tablet, releasePressure);
  }

  /**
   * Handle pointer up event
   */
  public handlePointerUp(e: React.PointerEvent<HTMLCanvasElement> | PointerEvent) {
    const tablet = this.tabletStroke;
    if (!this.isDrawing || !tablet || tablet.pointerId !== e.pointerId) return;
    if (this.quickShapeCurrent) {
      this.finishInterruptedStroke(e.pointerId);
      return;
    }
    this.flushTouchMotion();
    const event = 'nativeEvent' in e ? e.nativeEvent : e;
    if (event.type === 'pointerup' && (tablet.hasNativeMotion || tablet.awaitingNativeStart)) {
      if (this.pendingRelease) return;
      const motion = tablet.contactPoints(event, true);
      this.applyMotion(tablet, { ...motion, lifted: tablet.hasNativeMotion && motion.lifted }, event);
      if (!this.isDrawing) return;
      // Native IPC can arrive just after the terminal DOM event.
      this.pendingRelease = event;
      this.releaseTimer = setTimeout(() => this.finishPendingRelease(), 32);
      return;
    }
    this.completePointerUp(tablet, event);
  }

  public finishPendingRelease() {
    const event = this.pendingRelease;
    const tablet = this.tabletStroke;
    if (event && tablet) this.completePointerUp(tablet, event);
  }

  private clearPendingRelease() {
    clearTimeout(this.releaseTimer);
    this.releaseTimer = undefined;
    this.pendingRelease = undefined;
  }

  private completePointerUp(tablet: TabletStroke, e: PointerEvent) {
    this.liftedAt = performance.now();
    this.predictedOverlay?.clear();
    this.clearPendingRelease();
    const motion = tablet.contactPoints(e);
    if (tablet.hasNativeMotion) {
      this.applyMotion(tablet, motion, e.type === 'pointerup' ? e : undefined);
      return;
    }
    this.applyMotion(tablet, { ...motion, lifted: false });
    if (e.type === 'pointercancel') {
      this.finishInterruptedStroke(e.pointerId);
      return;
    }
    if (!this.lastValidPoint) this.beginStroke(tablet, tablet.initialPoint);
    if (e.pointerType !== 'touch') {
      // Up coordinates can be newer than the last position measured with contact.
      const releasePressure = tablet.isSimulatedPressure ? tablet.releasePressure(e).normalized : undefined;
      this.finishInterruptedStroke(e.pointerId, releasePressure);
      return;
    }
    // Clear synchronously before finishing so trailing hover/duplicate pointerup events cannot re-enter
    this.isDrawing = false;
    this.emitPulledStringState(false);
    this.motionPending = false;
    this.tabletStroke = null;

    const props = this.strokeProps!;
    const shouldSnap = props.snapToRuler !== false;

    const localPt = this.viewport.screenToCanvas(e.clientX, e.clientY);
    const rulerMgr = RulerManager.getInstance();
    const snapped = shouldSnap ? rulerMgr.snapPoint(localPt) : { point: localPt, snapped: false };
    if (shouldSnap) rulerMgr.onStrokeEnd();

    const releasePressure = tablet.isSimulatedPressure ? tablet.releasePressure(e).normalized : undefined;

    let finishPoint: RawPoint | undefined;
    if (this.lastValidPoint) {
      const dist = Math.hypot(snapped.point.x - this.lastValidPoint.x, snapped.point.y - this.lastValidPoint.y);
      // A finger can move on between its last move and the lift. Zoomed out, a few screen pixels are many canvas
      // pixels, so the distance that counts as a stray lift is at least 80 px on screen.
      const maxLiftJump = Math.max(48, (props.size || 24) * 3, 80 / Math.max(0.01, this.viewport.getState().zoom));
      const endPressure = releasePressure !== undefined ? releasePressure : this.lastValidPoint.pressure;
      if (dist > maxLiftJump) {
        finishPoint = {
          ...this.lastValidPoint,
          pressure: endPressure,
          time: Math.max(this.lastEventTime + 1, eventTime(e)),
        };
      } else {
        finishPoint = {
          x: snapped.point.x,
          y: snapped.point.y,
          pressure: endPressure,
          tiltX: e.tiltX,
          tiltY: e.tiltY,
          twist: penTwist(e),
          time: Math.max(this.lastEventTime + 1, eventTime(e)),
        };
      }
    } else {
      finishPoint = {
        x: snapped.point.x,
        y: snapped.point.y,
        pressure: releasePressure ?? tablet.pressure(e).normalized,
        tiltX: e.tiltX,
        tiltY: e.tiltY,
        twist: penTwist(e),
        time: Math.max(this.lastEventTime + 1, eventTime(e)),
      };
    }

    tablet.finish();
    this.finishStrokeDabs(finishPoint, tablet, releasePressure);
  }

  private recordRawPoints(points: RawPoint[]) {
    // A runaway stroke (minutes of scribbling) is not kept for a redraw: it is just committed as drawn
    if (this.strokeRawPoints.length + points.length > 200_000) {
      this.strokeHadGap = true;
      return;
    }
    for (const point of points) this.strokeRawPoints.push(point);
  }

  /** What the finished stroke is redrawn with, or a plan with redraw = false to commit it as drawn */
  private finishingPlan(raw: RawPoint[], unifiedTaper?: UnifiedReleaseTaper, simulatedLeadOut?: SimulatedLeadOut): PipelineFinishingPlan {
    const props = this.strokeProps;
    const none = { taperEndPx: 0, postCorrection: 0, redraw: false };
    if (!props || this.eraserProps || props.isEraser || this.quickShapeCurrent || this.strokeWrapAroundEnabled ||
      this.strokeHadGap || raw.length < 2 || !this.strokeEngineConfig || !this.activeLayerId) return none;
    // Silhouette strokes render as closed vector fills rather than tapered dab redraws
    if (props.engineV3?.mode === 'silhouette') return none;
    const mode = RulerManager.getInstance().state.mode;
    // Smoothing the path again would pull a ruler-snapped line off its guide
    const snapping = props.snapToRuler !== false && mode !== 'off' && mode !== 'symmetry';
    const plan = this.strokeRawPoints.length >= 2
      ? resolveStrokeFinishing(props.strokeTaper, props.postCorrection, { allowPostCorrection: !snapping }) : none;
    if (unifiedTaper && unifiedTaper.style !== 'off' && unifiedTaper.endLengthPx > 0) {
      let distance = 0;
      for (let i = 1; i < raw.length; i++) {
        distance += Math.hypot(raw[i].x - raw[i - 1].x, raw[i].y - raw[i - 1].y);
        if (distance >= 4) {
          // Single unified C² taper: never stack both fixed brush taperEndPx and device lead-out taper
          return {
            taperEndPx: 0,
            postCorrection: plan.postCorrection,
            redraw: true,
            unifiedTaper: {
              ...unifiedTaper,
              endLengthPx: Math.max(unifiedTaper.endLengthPx, plan.taperEndPx),
            },
          };
        }
      }
    }
    if (simulatedLeadOut) {
      let distance = 0;
      for (let i = 1; i < raw.length; i++) {
        distance += Math.hypot(raw[i].x - raw[i - 1].x, raw[i].y - raw[i - 1].y);
        if (distance >= 4) {
          // The engine tapers along the line it draws, so the point has the same shape at any speed
          if (this.simulatedEnds) return { ...plan, taperEndPx: Math.max(plan.taperEndPx, simulatedLeadOut.simulatedLeadOutCanvasPx), redraw: true };
          return { ...plan, redraw: true, simulatedLeadOut };
        }
      }
    }
    return plan;
  }

  /** Ends the engine's stroke and stamps its last dabs, redrawing the whole stroke first if asked */
  private finishStrokeDabs(endPoint: RawPoint | undefined, tablet?: TabletStroke, releasePressure?: number) {
    const props = this.strokeProps;
    const device = this.activeInputDevice;
    const zoom = Math.max(0.1, this.viewport.getState().zoom);
    const simulatedLeadOutCanvasPx = tablet?.isSimulatedPressure && tablet.simulatedLeadOutLength > 0
      ? tablet.simulatedLeadOutLength / zoom : 0;
    let unifiedTaper: UnifiedReleaseTaper | undefined;
    let simulatedLeadOut: SimulatedLeadOut | undefined;
    const devCfg = device === 'pen' ? null : device === 'touch' ? getTouchLiveTaper() : getMouseLiveTaper();
    const simulatedEndStretch = this.simulatedEnds && tablet ? tablet.simulatedLeadOutStretch : 1;
    if (devCfg?.enabled && props && !props.isEraser && !this.eraserProps) {
      const style = normalizeStrokeEndingStyle(props.strokeEndingStyle ?? devCfg.style, 'natural');
      const endLengthPx = Math.max(devCfg.endLengthPx / Math.max(0.5, Math.min(2, zoom)), simulatedLeadOutCanvasPx);
      if (style !== 'off' && endLengthPx > 0) {
        unifiedTaper = {
          device,
          style,
          startLengthPx: devCfg.startLengthPx,
          endLengthPx,
          minSizeRatio: devCfg.minSizeRatio,
          releasePressure,
        };
      }
    } else if (simulatedLeadOutCanvasPx > 0 && releasePressure !== undefined) {
      simulatedLeadOut = { simulatedLeadOutCanvasPx: this.simulatedEnds && props
        ? Math.max(simulatedLeadOutCanvasPx, props.size * 5 * tablet!.simulatedLeadOutLength / DEFAULT_SIMULATED_PRESSURE_SETTINGS.leadOutLength) * simulatedEndStretch
        : simulatedLeadOutCanvasPx, releasePressure };
    }
    let settledEnd = endPoint;
    if (this.springSolver && endPoint) {
      const settled = this.springSolver.settle(endPoint.x, endPoint.y, 5);
      if (settled.length > 0) {
        const tailPts: RawPoint[] = settled.map((s, idx) => ({
          ...endPoint,
          x: s.x,
          y: s.y,
          time: (endPoint.time ?? this.lastEventTime) + (idx + 1) * 6,
        }));
        this.recordRawPoints(tailPts);
        this.queueFrameDabs(this.engine.addRawPoints(tailPts));
        settledEnd = tailPts[tailPts.length - 1];
      }
      this.springSolver = null;
    }
    const raw = settledEnd ? [...this.strokeRawPoints, settledEnd] : this.strokeRawPoints;
    const plan = this.finishingPlan(raw, unifiedTaper, simulatedLeadOut);
    const tail = this.engine.finishStroke(settledEnd);
    this.flushFrameDabs();
    this.strokeRawPoints = [];
    if (this.sprayed || !plan.redraw || !this.redrawFinishedStroke(raw, plan)) {
      this.emitDabs(tail, this.strokeId, false, true);
    }
  }

  /**
   * 筆劃後修正 + 統一 C² 弧長收尾: smooth the recorded path (post-correction) and apply a single
   * unified C² ending envelope before committing — zero double-taper attenuation.
   */
  private redrawFinishedStroke(rawPoints: RawPoint[], plan: PipelineFinishingPlan): boolean {
    const layerId = this.activeLayerId;
    const config = this.strokeEngineConfig;
    if (!layerId || !config || rawPoints.length < 2) return false;
    let points = plan.postCorrection > 0 ? applyPostCorrection(rawPoints, plan.postCorrection) : rawPoints;
    if (plan.unifiedTaper) {
      points = applyUnifiedEndingTaper(points, {
        device: plan.unifiedTaper.device,
        style: plan.unifiedTaper.style,
        brushSize: config.size,
        startLengthPx: plan.unifiedTaper.startLengthPx,
        endLengthPx: plan.unifiedTaper.endLengthPx,
        minSizeRatio: plan.unifiedTaper.minSizeRatio,
        releasePressure: plan.unifiedTaper.releasePressure,
      });
    }
    if (plan.simulatedLeadOut) {
      const { simulatedLeadOutCanvasPx, releasePressure } = plan.simulatedLeadOut;
      points = applySimulatedReleaseTaper(points, simulatedLeadOutCanvasPx, releasePressure);
    }
    if (points.length < 2) return false;
    const measure = new StrokeWorkerEngine();
    measure.initStroke({ ...config, taper: undefined, scatter: 0, dabCount: 1, scatterBoth: false }, points[0]);
    // addRawPoints consumes its input synchronously. Preserve sensor boundaries on playback.
    const batchPoints: RawPoint[] = [];
    const feed = (engine: StrokeWorkerEngine, limit: number, emit?: (dabs: Float32Array) => void) => {
      for (let i = 1; i < points.length - 1;) {
        batchPoints.length = 0;
        const end = Math.min(points.length - 1, i + limit);
        while (i < end) batchPoints.push(points[i++]);
        const dabs = engine.addRawPoints(batchPoints);
        emit?.(dabs);
      }
    };
    feed(measure, 256);
    measure.finishStroke(points[points.length - 1]);
    const totalLength = measure.getPathLength();
    if (!(totalLength > 0.5)) return false;

    // Stream what the room has not seen yet; the redraw itself is not sent again (the commit replaces it)
    const props = this.eraserProps ?? this.brushRenderer.getProperties();
    if (this.pendingPreviewDabs.length && this.callbacks.onEmitPreviewDabs) {
      this.emitFreehandPreview(props.isEraser, performance.now());
    }
    this.redrawOriginal = {
      tiles: this.layerManager.editedSparseTiles(layerId) ?? [],
      points: this.currentStrokePoints,
    };
    this.layerManager.revertToPingPong(layerId);
    if (this.strokeInk) this.layerManager.releaseStrokeInk(this.strokeInk);
    this.strokeInk = this.captureInkForStroke ? new Map() : undefined;
    this.brushRenderer.resetStrokeState();
    this.currentStrokePoints = [];
    this.pendingPreviewDabs = [];
    this.redrawingStroke = true;
    const explicitTaper = isStrokeTaperActive(this.strokeProps?.strokeTaper);
    try {
      // When unifiedTaper already shaped the points, disable worker taper so it never double-attenuates
      const taper = plan.unifiedTaper
        ? undefined
        : this.simulatedEnds
          ? {
              taperStartPx: 0, taperMinSizeRatio: Math.max(SIMULATED_TIP, config.minSize / config.size), taperOpacity: false,
              ...config.taper,
              enabled: true,
              // A short line keeps some body between its two points
              ...(explicitTaper ? {} : { taperStartPx: Math.min(config.taper?.taperStartPx ?? 0, totalLength * 0.35) }),
              taperEndPx: Math.min(plan.taperEndPx, totalLength * 0.65),
              totalLength,
              evenEnd: true,
            }
          : (config.taper ? { ...config.taper, taperEndPx: plan.taperEndPx, totalLength } : undefined);
      const emit = (dabs: Float32Array, isFinish = false) => {
        if (!dabs.length) {
          if (isFinish) this.emitDabs(dabs, this.strokeId, false, true);
          return;
        }
        for (let i = 0; i < dabs.length; i += maxFrameDabFloats) {
          const end = Math.min(i + maxFrameDabFloats, dabs.length);
          this.emitDabs(dabs.subarray(i, end), this.strokeId, false, isFinish && end === dabs.length);
        }
      };
      emit(this.engine.initStroke({ ...config, taper }, points[0]));
      // The renderer reads the pen once per batch: short batches when its sensors shape the stroke
      const batch = usesStrokeSensors(config.sensorMatrix) ? 8 : 256;
      feed(this.engine, batch, emit);
      emit(this.engine.finishStroke(points[points.length - 1]), true);
    } finally {
      this.redrawingStroke = false;
      this.redrawOriginal = undefined;
    }
    return true;
  }

  public cancelStroke() {
    this.brushRenderer.endStrokeShadow?.();
    this.predictedOverlay?.clear();
    this.emitPulledStringState(false);
    this.clearQuickShape(true);
    this.touchMotion.length = 0;
    if (this.strokeInk) this.layerManager.releaseStrokeInk(this.strokeInk);
    this.strokeInk = undefined;
    this.clearPendingRelease();
    this.motionPending = false;
    this.frameDabs.reset();
    this.tabletStroke?.finish();
    this.tabletStroke = null;
    this.cancelledThroughStrokeId = this.strokeId;
    this.isDrawing = false;
    this.currentStrokePoints = [];
    this.pendingPreviewDabs = [];
    this.lastValidPoint = null;
    this.eraserProps = undefined;
    this.strokeRawPoints = [];
    this.strokeHadGap = false;
    this.resetTailTaperState();
    this.takeNextLayer();
  }

  /** Points stamped so far in the stroke being drawn (live outline preview); not a copy */
  public getCurrentPoints(): ReadonlyArray<StrokePoint> {
    return this.currentStrokePoints;
  }

  public getIsDrawing() {
    return this.isDrawing;
  }

  public getIsAdjustingQuickShape() {
    return this.quickShapeCurrent !== undefined && !this.quickShapeEditing;
  }

  /* ---------- 停筆變形: editing after the pen lifts ---------- */

  public isEditingQuickShape() {
    return this.quickShapeEditing;
  }

  public getQuickShapeEditShape(): QuickShapeCandidate | null {
    return this.quickShapeEditing ? this.quickShapeCurrent ?? null : null;
  }

  /** Redraws the live shape (a node or frame drag); index says which candidate it still is, if any */
  public setQuickShapeEditShape(shape: QuickShapeCandidate, index = -1): boolean {
    if (!this.quickShapeEditing || !this.activeLayerId) return false;
    this.quickShapeCandidateIndex = index;
    this.renderSnappedQuickShape(shape);
    this.emitQuickShapePreview();
    return true;
  }

  /** Candidate bar / Tab: switch to another fit of the same stroke (while held or after lifting) */
  public selectQuickShapeCandidate(index: number): boolean {
    const count = this.quickShapeCandidates.length;
    if (!this.quickShapeCurrent || !count) return false;
    const i = ((index % count) + count) % count;
    const candidate = this.quickShapeCandidates[i];
    this.quickShapeCandidateIndex = i;
    this.quickShapeInitial = candidate;
    const pointer = this.quickShapePointer;
    if (this.isDrawing && pointer && this.quickShapeAnchor) {
      this.renderSnappedQuickShape(adjustQuickShapeByPointer(candidate, this.quickShapeAnchor, pointer.point, pointer.shift));
    } else {
      this.renderSnappedQuickShape(candidate);
    }
    this.emitQuickShapePreview(true);
    return true;
  }

  public cycleQuickShapeCandidate(step = 1): boolean {
    const base = this.quickShapeCandidateIndex < 0 ? 0 : this.quickShapeCandidateIndex;
    return this.selectQuickShapeCandidate(base + step);
  }

  /** Writes the edited shape as the stroke (one undo step). Returns false when nothing was waiting. */
  public commitQuickShapeEdit(): boolean {
    if (!this.quickShapeEditing) return false;
    this.quickShapeEditing = false;
    this.emitQuickShapePreview(true);
    this.emitDabs(new Float32Array(), this.strokeId, false, true);
    return true;
  }

  /** Esc: drop the shape and commit the stroke as it was drawn (re-stamped from its recorded points) */
  public revertQuickShapeEdit(): boolean {
    if (!this.quickShapeEditing) return false;
    const layerId = this.activeLayerId;
    const config = this.strokeEngineConfig;
    const raw = this.quickShapeRawStroke;
    if (!layerId || !config || raw.length < 2) return this.commitQuickShapeEdit();
    this.quickShapeEditing = false;
    this.layerManager.revertToPingPong(layerId);
    if (this.strokeInk) this.layerManager.releaseStrokeInk(this.strokeInk);
    this.strokeInk = this.captureInkForStroke ? new Map() : undefined;
    this.brushRenderer.resetStrokeState();
    this.currentStrokePoints = [];
    this.pendingPreviewDabs = [];
    const emit = (dabs: Float32Array, isFinish = false) => {
      if (!dabs.length) {
        if (isFinish) this.emitDabs(dabs, this.strokeId, false, true);
        return;
      }
      for (let i = 0; i < dabs.length; i += maxFrameDabFloats) {
        const end = Math.min(i + maxFrameDabFloats, dabs.length);
        this.emitDabs(dabs.subarray(i, end), this.strokeId, false, isFinish && end === dabs.length);
      }
    };
    emit(this.engine.initStroke(config, raw[0]));
    for (let i = 1; i < raw.length - 1; i += 256) {
      emit(this.engine.addRawPoints(raw.slice(i, Math.min(raw.length - 1, i + 256))));
    }
    this.emitQuickShapePreview(true);
    emit(this.engine.finishStroke(raw[raw.length - 1]), true);
    return true;
  }

  public destroy() {
    this.cancelStroke();
  }
}
