import {
  cameraFromVanishingPoints,
  PERSPECTIVE_GRID_OPACITY,
  PERSPECTIVE_GRID_SPACING,
  type CameraFloorPlace,
  type CameraFromPointsError,
  ActiveRulerMode,
  CanvasGuide,
  CanvasGuideAxis,
  type CameraPerspectiveConfig,
  createDefaultCameraConfig,
  deriveCameraLegacyPoints,
  normalizeCameraConfig,
  computeSymmetryPoints,
  ConcentricConfig,
  createDefaultCurveRuler,
  CurveAnchorPoint,
  CurveRulerConfig,
  evaluateCurveSegment,
  GuidesConfig,
  LayerModel as Layer,
  LayerRulerMeta,
  LayerRulerScope,
  ParallelConfig,
  PerspEllipseConfig,
  perspEllipseMajorRadius,
  PerspectiveConfig,
  PerspectiveGridConfig,
  perspectivePlaneAxes,
  perspectivePlaneEllipseSizeForPoint,
  perspectivePlaneFitCenter,
  Point2D,
  RadialLineConfig,
  resolveActiveLayerRuler,
  RulerMode,
  snapConcentricPoint,
  snapCurveRulerPoint,
  snapParallelPoint,
  snapPerspEllipsePoint,
  snapPerspectivePoint,
  snapPointToPerspectivePlaneEllipse,
  snapRadialLinePoint,
  SymmetryConfig,
  movedRulers,
} from '@atelier/shared';
import { saveCanvasRuler, type CanvasRuler } from './canvasRuler';
import { lensPresetOf } from './lensPresets';
import { DEFAULT_CANVAS_GRID, normalizeCanvasGrid, saveCanvasGrid, type CanvasGridConfig } from './canvasGrid';

export interface BoundLayerRulerSource {
  ownerLayerId: string;
  ownerLayerName: string;
  scope: LayerRulerScope;
  enabled: boolean;
  editable: boolean;
}

export interface RulerState {
  mode: RulerMode;
  /** Global snap toggle: when false, rulers stay visible as visual guides while brushes draw freely */
  snapEnabled: boolean;
  symmetry: SymmetryConfig;
  perspective: PerspectiveConfig & { grid: PerspectiveGridConfig };
  parallel: ParallelConfig;
  concentric: ConcentricConfig;
  perspEllipse: PerspEllipseConfig;
  radialLine: RadialLineConfig;
  curve: CurveRulerConfig;
  guides: GuidesConfig;
  /** 方格／六角網格, kept per canvas (not a ruler mode: shows alongside any ruler) */
  canvasGrid: CanvasGridConfig;
  boundSource: BoundLayerRulerSource | null;
}

export type RulerChangeListener = (state: RulerState) => void;

/** The canvas's own ruler, every mode with its settings */
export type RulerSettings = Omit<RulerState, 'guides' | 'canvasGrid' | 'boundSource' | 'snapEnabled'>;
type PerspectiveGridUpdate = Partial<Omit<PerspectiveGridConfig, 'planes'>> & {
  planes?: Partial<PerspectiveGridConfig['planes']>;
};
type LayerContextOptions = {
  canEditLayer?: (layer: Layer) => boolean;
  /** `quiet`: only the camera shared with the 3D scene turned, which has its own undo step */
  onCommitLayerRuler?: (layerId: string, ruler: LayerRulerMeta | null, quiet?: boolean) => void;
  includeHiddenOwner?: boolean;
};

/** The 3D scenes that look through the same camera as a camera ruler (see reference3d/rulerLink.ts) */
export interface RulerCameraLink {
  /** What a ruler of this layer (null: the canvas's own) has to show; null when no 3D scene goes with it */
  lensFor(owner: string | null): CameraPerspectiveConfig | null;
  /** The 3D camera placement (x, z, height, quarter) linked to this ruler owner, if any. */
  placeFor?(owner: string | null): CameraFloorPlace | null;
  /** The painter begins to change a ruler: 3D scenes that follow it change in one undo step, whose id this returns */
  started(): string;
  /** The painter turned the ruler's camera */
  turned(camera: CameraPerspectiveConfig): void;
  /** The ruler became a camera, or shows another one */
  shown(): void;
}

/** A pause this long ends a change of the ruler, once no finger, pen or button is down */
const SETTLE_MS = 350;

const rulerConfigByMode = {
  symmetry: 'symmetry',
  perspective: 'perspective',
  parallel: 'parallel',
  concentric: 'concentric',
  persp_ellipse: 'perspEllipse',
  radial_line: 'radialLine',
  curve: 'curve',
} as const satisfies Record<ActiveRulerMode, keyof Omit<RulerSettings, 'mode'>>;

const defaultPerspectiveGrid: PerspectiveGridConfig = {
  enabled: false,
  planes: { xy: false, xz: true, yz: false },
  spacing: 80,
  opacity: 0.35,
};

function createDefaultRulerSettings(): RulerSettings {
  return {
    mode: 'off',
    symmetry: {
      mode: '2-axis',
      axesCount: 6,
      centerX: 1024,
      centerY: 1024,
      kaleidoscope: false,
    },
    perspective: {
      mode: '2-point',
      horizonY: 1024,
      vp1: { x: 200, y: 1024 },
      vp2: { x: 1848, y: 1024 },
      vp3: { x: 1024, y: 2200 },
      snapThreshold: 40,
      vpLocked: false,
      lockedAxis: 'auto',
      grid: structuredClone(defaultPerspectiveGrid),
      camera: createDefaultCameraConfig(2048, 2048),
    },
    parallel: {
      angleDeg: 30,
      snapThreshold: 30,
    },
    concentric: {
      centerX: 1024,
      centerY: 1024,
      stepRadius: 50,
    },
    perspEllipse: {
      centerX: 1024,
      centerY: 1024,
      angleDeg: 0,
      minorRatio: 0.45,
      stepRadius: 64,
      showTangentBox: true,
    },
    radialLine: { centerX: 1024, centerY: 1024, rayCount: 24, innerRadius: 0 },
    curve: createDefaultCurveRuler(2048, 2048),
  };
}

function createDetachedRulerState(settings: RulerSettings): RulerState {
  return {
    ...structuredClone(settings),
    snapEnabled: true,
    guides: { visible: true, items: [], selectedIds: [] },
    canvasGrid: { ...DEFAULT_CANVAS_GRID },
    boundSource: null,
  };
}

function resizeRulerSettings(settings: RulerSettings, width: number, height: number): Partial<RulerSettings> {
  const cx = Math.round(width / 2);
  const cy = Math.round(height / 2);
  const { perspective } = settings;
  const placed = {
    horizonY: cy,
    vp1: { x: perspective.mode === '1-point' ? cx : Math.round(width * 0.1), y: cy },
    vp2: { x: Math.round(width * 0.9), y: cy },
    vp3: { x: cx, y: Math.round(height * 1.5) },
  };
  return {
    symmetry: { ...settings.symmetry, centerX: cx, centerY: cy },
    perspective: withCameraLegacy({
      ...perspective,
      ...placed,
      ...(perspective.manual ? { manual: placed } : {}),
      grid: { ...perspective.grid, gridOrigin: { x: cx, y: Math.round(height * 0.78) } },
      camera: { ...(perspective.camera ?? createDefaultCameraConfig(width, height)), center: { x: cx, y: cy }, frameWidth: Math.max(16, Math.round(width)) },
    }),
    concentric: { ...settings.concentric, centerX: cx, centerY: cy },
    perspEllipse: { ...settings.perspEllipse, centerX: cx, centerY: cy },
    radialLine: { ...settings.radialLine, centerX: cx, centerY: cy },
    curve: createDefaultCurveRuler(width, height),
  };
}

/** Keeps vp1/vp2/vp3/horizonY in step with the camera so older tools see the same scene. */
function withCameraLegacy<T extends PerspectiveConfig>(perspective: T): T {
  if (perspective.mode !== 'camera') return perspective;
  const camera = normalizeCameraConfig(perspective.camera) ?? createDefaultCameraConfig(2048, 2048);
  return { ...perspective, camera, ...deriveCameraLegacyPoints(camera) };
}

const pointsOf = ({ horizonY, vp1, vp2, vp3 }: PerspectiveConfig) => ({ horizonY, vp1, vp2, vp3 });

/** Another perspective mode: points placed by hand step aside for the camera's, and come back after it */
function switchPerspectiveMode<T extends PerspectiveConfig>(previous: PerspectiveConfig, next: T): T {
  if ((previous.mode === 'camera') === (next.mode === 'camera')) return next;
  if (next.mode === 'camera') return { ...next, manual: pointsOf(previous) };
  const { manual, ...rest } = next;
  return { ...rest, ...manual } as T;
}

/** Nothing but the camera differs between two rulers of a layer */
export const onlyCameraTurned = (a: LayerRulerMeta | null | undefined, b: LayerRulerMeta | null | undefined) => {
  if (!a?.perspective || !b?.perspective) return false;
  const plain = (r: LayerRulerMeta) => ({ ...r, perspective: { ...r.perspective, camera: null, horizonY: 0, vp1: null, vp2: null, vp3: null } });
  return equalRulerValues(plain(a), plain(b));
};

/** The ruler shows a camera's perspective right now */
export const isCameraRuler = (state: Pick<RulerState, 'mode' | 'perspective' | 'boundSource'>) =>
  state.mode === 'perspective' && state.perspective.mode === 'camera' && state.boundSource?.enabled !== false;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function mergePerspectiveGrid(previous: PerspectiveGridConfig, partial: PerspectiveGridUpdate = {}): PerspectiveGridConfig {
  return {
    ...previous,
    ...partial,
    planes: { ...previous.planes, ...partial.planes },
    spacing: clamp(partial.spacing ?? previous.spacing, ...PERSPECTIVE_GRID_SPACING),
    opacity: clamp(partial.opacity ?? previous.opacity ?? 0.35, ...PERSPECTIVE_GRID_OPACITY),
  };
}

function equalRulerValues(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  return Object.keys({ ...a, ...b }).every((key) => equalRulerValues(a[key], b[key]));
}

export class RulerManager {
  private static instance: RulerManager | null = null;

  private detachedState = createDefaultRulerSettings();
  public state = createDetachedRulerState(this.detachedState);
  private layerContext: LayerContextOptions = {};

  private listeners: Set<RulerChangeListener> = new Set();
  private lockedConcentricRadius: number | null = null;
  private strokeAnchorPoint: Point2D | null = null;
  private radialLineAnchor: Point2D | null = null;
  private perspectiveAxis: string | undefined;
  private canvasGridOwner: string | null = null;
  private canvasId: string | null = null;
  private link: RulerCameraLink | null = null;
  /** Changes not yet written to the layer or the undo list; `before` is the canvas's own ruler as it was */
  private pending: { owner: string | null; before: RulerSettings; stepId?: string } | null = null;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private pointersDown = new Set<number>();
  /** One finished change of the canvas's own ruler, for the undo list */
  public onStep: ((before: RulerSettings, after: RulerSettings, stepId?: string) => void) | null = null;
  /** Something tried to move the camera or a vanishing point while they are locked */
  public onLocked: (() => void) | null = null;

  private constructor() {
    if (typeof window === 'undefined' || !window.addEventListener) return;
    const released = (e: PointerEvent) => { if (this.pointersDown.delete(e.pointerId) && this.pending) this.settleSoon(40); };
    window.addEventListener('pointerdown', (e) => { this.pointersDown.add(e.pointerId); }, true);
    window.addEventListener('pointerup', released, true);
    window.addEventListener('pointercancel', released, true);
    window.addEventListener('pointermove', (e) => { if (!e.buttons && this.pointersDown.size) released(e); }, true);
  }

  public static getInstance(): RulerManager {
    if (!RulerManager.instance) {
      RulerManager.instance = new RulerManager();
    }
    return RulerManager.instance;
  }

  public subscribe(fn: RulerChangeListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  public setCameraLink(link: RulerCameraLink) {
    this.link = link;
  }

  /** Returns the linked 3D camera placement for the active ruler (null when not linked). */
  public getLinkedFloorPlace(): CameraFloorPlace | null {
    return this.link?.placeFor?.(this.state.boundSource?.ownerLayerId ?? null) ?? null;
  }

  /** Shows the camera of the 3D scene. Not a change by the painter, so nothing is written or undone */
  public showCamera(camera: CameraPerspectiveConfig) {
    if (this.state.perspective.mode !== 'camera' || equalRulerValues(this.state.perspective.camera, camera)) return;
    const perspective = withCameraLegacy({ ...this.state.perspective, camera: structuredClone(camera) });
    if (!this.state.boundSource) this.detachedState = { ...this.detachedState, perspective };
    this.state = { ...this.state, perspective };
    this.notify();
  }

  private settleSoon(ms = SETTLE_MS) {
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      if (this.pointersDown.size === 0) this.settle();
    }, ms);
  }

  /** Writes the changes made since the last time: into the layer's ruler, or as the canvas's own with one undo step */
  public settle(record = true) {
    const { pending } = this;
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = null;
    this.pending = null;
    if (!pending) return;
    if (pending.owner) {
      if (this.state.boundSource?.ownerLayerId === pending.owner) this.commitBoundLayerRuler();
      return;
    }
    if (equalRulerValues(pending.before, this.detachedState)) return;
    this.saveOwn();
    // A turn of the camera shared with the 3D scene is a step of that scene
    const shared = isCameraRuler({ ...this.detachedState, boundSource: null }) && this.link?.lensFor(null);
    const plain = ({ perspective, ...rest }: RulerSettings) => ({
      ...rest, perspective: shared && perspective.mode === 'camera' ? { ...perspective, camera: null, ...pointsOf(this.detachedState.perspective) } : perspective,
    });
    if (record && !equalRulerValues(plain(pending.before), plain(this.detachedState))) this.onStep?.(pending.before, this.detachedState, pending.stepId);
  }

  private saveOwn() {
    if (!this.canvasId) return;
    const { mode } = this.detachedState;
    saveCanvasRuler(this.canvasId, mode === 'off' ? { mode } : { mode, [rulerConfigByMode[mode]]: this.detachedState[rulerConfigByMode[mode]] });
  }

  /** Puts the canvas's own ruler back as it was: undo, redo */
  public restoreOwn(settings: RulerSettings) {
    this.settle();
    this.takeOwn(settings);
    this.saveOwn();
  }

  private takeOwn(settings: RulerSettings) {
    this.detachedState = this.withSharedCamera(settings, null);
    if (!this.state.boundSource) this.state = { ...this.state, ...structuredClone(this.detachedState) };
    this.notify();
    if (!this.state.boundSource && isCameraRuler(this.state)) this.link?.shown();
  }

  /** The ruler of the canvas just opened (null: that canvas has none of its own, the present one stays) */
  public loadCanvasRuler(canvasId: string, saved: CanvasRuler | null) {
    this.canvasId = canvasId;
    if (!saved) return;
    const { mode } = saved;
    if (mode === 'off') { this.takeOwn({ ...this.detachedState, mode }); return; }
    const key = rulerConfigByMode[mode];
    const config = key === 'perspective' && saved.perspective
      ? { ...saved.perspective, grid: mergePerspectiveGrid(defaultPerspectiveGrid, saved.perspective.grid) }
      : saved[key];
    if (config) this.takeOwn({ ...this.detachedState, mode, [key]: structuredClone(config) });
  }

  private withSharedCamera(settings: RulerSettings, owner: string | null): RulerSettings {
    if (settings.mode !== 'perspective' || settings.perspective.mode !== 'camera') return settings;
    const camera = this.link?.lensFor(owner);
    return camera ? { ...settings, perspective: withCameraLegacy({ ...settings.perspective, camera: structuredClone(camera) }) } : settings;
  }

  private notify() {
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  public syncLayerContext(activeLayerId: string | null, layers: readonly Layer[], opts?: LayerContextOptions) {
    const resolved = resolveActiveLayerRuler(activeLayerId, layers, { includeHiddenOwner: opts?.includeHiddenOwner });
    const owner = resolved?.ownerLayerId ?? null;
    // What is being changed goes to its own layer first; the same layer's older ruler must not take its place
    if (this.pending && this.pending.owner !== owner) this.settle();
    this.layerContext = opts ?? {};
    if (this.pending?.owner) return;
    if (!resolved) {
      if (!this.state.boundSource) return;
      this.detachedState = this.withSharedCamera(this.detachedState, null);
      this.state = { ...this.state, ...structuredClone(this.detachedState), boundSource: null };
      this.notify();
      if (isCameraRuler(this.state)) this.link?.shown();
      return;
    }

    const { ownerLayerId, ownerLayer, ruler } = resolved;
    const boundSource: BoundLayerRulerSource = {
      ownerLayerId,
      ownerLayerName: ownerLayer.name,
      scope: ruler.scope,
      enabled: ruler.enabled,
      editable: opts?.canEditLayer ? Boolean(opts.canEditLayer(ownerLayer)) : true,
    };
    const key = rulerConfigByMode[ruler.mode];
    const { perspective } = this.withSharedCamera(
      { ...this.detachedState, mode: ruler.enabled ? ruler.mode : 'off', ...(ruler.perspective ? { perspective: ruler.perspective as RulerSettings['perspective'] } : {}) }, ownerLayerId);
    const config: Partial<RulerSettings> = key === 'perspective'
      ? { perspective: { ...perspective, grid: mergePerspectiveGrid(defaultPerspectiveGrid, perspective.grid) } }
      : { [key]: ruler[key] ?? this.detachedState[key] };

    if (this.state.mode === ruler.mode && equalRulerValues(this.state[key], config[key]) &&
        equalRulerValues(this.state.boundSource, boundSource)) return;

    this.state = { ...this.state, ...structuredClone(config), mode: ruler.mode, boundSource };
    this.notify();
  }

  private canEditRuler(): boolean {
    return this.state.boundSource?.editable ?? true;
  }

  /** A change by the painter. `turned`: of the camera itself */
  private updateRulerSettings(partial: Partial<RulerSettings>, turned = false) {
    if (!this.canEditRuler()) return;
    const owner = this.state.boundSource?.ownerLayerId ?? null;
    let next = { ...this.state, ...structuredClone(partial) };
    const becomesCamera = isCameraRuler(next) && !isCameraRuler(this.state);
    if (becomesCamera && !turned) next = { ...next, ...this.withSharedCamera(next, owner) };
    if (equalRulerValues(this.state, next)) return;
    if (this.pending && this.pending.owner !== owner) this.settle();
    if (!this.pending) {
      this.pending = { owner, before: this.detachedState, stepId: this.link?.started() };
    }
    if (!next.boundSource) {
      const { guides: _g, canvasGrid: _c, boundSource: _b, snapEnabled: _s, ...own } = next;
      this.detachedState = structuredClone(own);
    }
    this.state = next;
    this.notify();
    if (isCameraRuler(next) && next.perspective.camera) {
      if (turned) this.link?.turned(next.perspective.camera);
      else if (becomesCamera) this.link?.shown();
    }
    this.settleSoon();
  }

  public setMode(mode: RulerMode) {
    this.updateRulerSettings({ mode });
  }

  public updateSymmetry(partial: Partial<SymmetryConfig>) {
    this.updateRulerSettings({ symmetry: { ...this.state.symmetry, ...partial } });
  }

  public updatePerspective(partial: Partial<PerspectiveConfig>) {
    const previous = this.state.perspective;
    const isLocked = partial.vpLocked ?? previous.vpLocked ?? false;
    // When VP position is locked, ignore coordinate drags on vp1/vp2/vp3/horizonY
    const allowVpMove = !isLocked || partial.vpLocked === false;
    const horizonY = allowVpMove
      ? (partial.horizonY ?? partial.vp1?.y ?? partial.vp2?.y ?? previous.horizonY)
      : previous.horizonY;
    const perspective = {
      ...previous,
      ...partial,
      horizonY,
      vp1: allowVpMove ? { x: partial.vp1?.x ?? previous.vp1.x, y: horizonY } : previous.vp1,
      vp2: allowVpMove ? { x: partial.vp2?.x ?? previous.vp2.x, y: horizonY } : previous.vp2,
      vp3: allowVpMove ? (partial.vp3 ?? previous.vp3) : previous.vp3,
      vpLocked: isLocked,
      lockedAxis: partial.lockedAxis ?? previous.lockedAxis ?? 'auto',
      grid: mergePerspectiveGrid(previous.grid, partial.grid),
    };
    this.updateRulerSettings({ perspective: withCameraLegacy(switchPerspectiveMode(previous, perspective)) }, Boolean(partial.camera));
  }

  /** Change the wide-angle camera (field of view, yaw, pitch, roll, centre, projection). */
  public updateCamera(partial: Partial<CameraPerspectiveConfig>) {
    const previous = this.state.perspective;
    if (previous.vpLocked) { this.onLocked?.(); return; }
    const base = previous.camera ?? createDefaultCameraConfig(previous.horizonY * 2 || 2048, previous.horizonY * 2 || 2048);
    const camera = normalizeCameraConfig({ ...base, ...partial, center: { ...base.center, ...partial.center } }, base);
    if (!camera) return;
    this.updateRulerSettings({ perspective: withCameraLegacy({ ...previous, camera }) }, true);
  }

  public updatePerspectiveGrid(partial: PerspectiveGridUpdate) {
    const previous = this.state.perspective;
    const grid = mergePerspectiveGrid(previous.grid, partial);
    this.updateRulerSettings({ perspective: { ...previous, grid } });
  }

  public updateParallel(partial: Partial<ParallelConfig>) {
    this.updateRulerSettings({ parallel: { ...this.state.parallel, ...partial } });
  }

  public updateConcentric(partial: Partial<ConcentricConfig>) {
    this.updateRulerSettings({ concentric: { ...this.state.concentric, ...partial } });
  }

  public updatePerspEllipse(partial: Partial<PerspEllipseConfig>) {
    const next: PerspEllipseConfig = { ...this.state.perspEllipse, ...partial };
    next.angleDeg = clamp(next.angleDeg, -180, 180);
    next.minorRatio = clamp(next.minorRatio, 0.08, 1);
    if (next.stepRadius !== undefined) next.stepRadius = clamp(next.stepRadius, 12, 400);
    // Keep the ellipse off the plane's vanishing line (e.g. ground ellipse at horizonY collapses to a flat line)
    if (
      next.snapToPerspective
      && (partial.snapToPerspective === true || partial.plane !== undefined)
      && perspectivePlaneAxes(this.state.perspective)
    ) {
      const plane = next.plane ?? 'ground';
      const fitted = perspectivePlaneFitCenter(
        this.state.perspective,
        plane,
        { x: next.centerX, y: next.centerY },
        (next.stepRadius ?? 64) * 3.5,
      );
      next.centerX = fitted.x;
      next.centerY = fitted.y;
    }
    this.updateRulerSettings({ perspEllipse: next });
  }

  public updateRadialLine(partial: Partial<RadialLineConfig>) {
    const radialLine = { ...this.state.radialLine, ...partial };
    if (radialLine.rayCount !== undefined) radialLine.rayCount = Math.floor(clamp(radialLine.rayCount, 4, 72));
    if (radialLine.innerRadius !== undefined) radialLine.innerRadius = Math.max(0, radialLine.innerRadius);
    this.updateRulerSettings({ radialLine });
  }

  public updateCurve(partial: Partial<CurveRulerConfig>) {
    if (partial.anchors && (partial.anchors.length < 2 || partial.anchors.length > 64)) return;
    this.updateRulerSettings({ curve: { ...this.state.curve, ...partial } });
  }

  public updateCurveAnchor(anchorId: string, partial: Partial<Omit<CurveAnchorPoint, 'id'>>) {
    const anchors = this.state.curve.anchors.map((anchor) =>
      anchor.id === anchorId ? { ...anchor, ...partial, id: anchor.id } : anchor);
    this.updateCurve({ anchors });
  }

  public addCurveAnchor(pt?: Point2D, afterIndex?: number): CurveAnchorPoint | null {
    const curve = this.state.curve;
    const { anchors, closed } = curve;
    if (!this.canEditRuler() || anchors.length >= 64) return null;

    const lastIndex = anchors.length - 1;
    const index = afterIndex === undefined || !Number.isFinite(afterIndex)
      ? (pt || closed ? lastIndex : lastIndex - 1)
      : clamp(Math.trunc(afterIndex), -1, lastIndex);
    const hasSegment = index >= 0 && (index < lastIndex || closed);
    const before = anchors[index];
    const after = anchors[index + 1];
    const neighbor = before ?? after ?? { x: this.state.radialLine.centerX, y: this.state.radialLine.centerY };
    const point = pt ?? (hasSegment ? evaluateCurveSegment(curve, index, 0.5)
      : { x: neighbor.x + (before ? 48 : -48), y: neighbor.y });
    const start = hasSegment ? evaluateCurveSegment(curve, index, 0.4) : before ?? point;
    const end = hasSegment ? evaluateCurveSegment(curve, index, 0.6) : after ?? point;
    const tangent = { x: (end.x - start.x) / 2, y: (end.y - start.y) / 2 };
    const handle = Math.hypot(tangent.x, tangent.y) > 1e-3 ? tangent : { x: 24, y: 0 };

    const ids = new Set(anchors.map(({ id }) => id));
    let nextId = anchors.length + 1;
    while (ids.has(`c${nextId}`)) nextId++;
    const anchor: CurveAnchorPoint = {
      id: `c${nextId}`,
      x: point.x,
      y: point.y,
      handleIn: { x: point.x - handle.x, y: point.y - handle.y },
      handleOut: { x: point.x + handle.x, y: point.y + handle.y },
    };
    this.updateCurve({ anchors: [...anchors.slice(0, index + 1), anchor, ...anchors.slice(index + 1)] });
    return anchor;
  }

  public removeCurveAnchor(anchorId: string): boolean {
    const { anchors } = this.state.curve;
    if (!this.canEditRuler() || anchors.length <= 2) return false;
    const next = anchors.filter((anchor) => anchor.id !== anchorId);
    if (next.length < 2 || next.length === anchors.length) return false;
    this.updateCurve({ anchors: next });
    return true;
  }

  public resetCurveToCanvas(width: number, height: number) {
    this.updateRulerSettings({ curve: createDefaultCurveRuler(width, height) });
  }

  public initDimensions(width: number, height: number, opts?: { forceBound?: boolean }) {
    if (opts?.forceBound) {
      this.updateRulerSettings(resizeRulerSettings(this.state, width, height), isCameraRuler(this.state));
      return;
    }
    this.settle(false);
    this.detachedState = { ...this.detachedState, ...resizeRulerSettings(this.detachedState, width, height) };
    const settings = this.state.boundSource
      ? {}
      : structuredClone(this.detachedState);
    const previousGuides = this.state.guides;
    const guides = previousGuides.items.length === 0 ? previousGuides : {
      ...previousGuides,
      items: previousGuides.items.map((g) => ({
        ...g,
        position: Math.max(0, Math.min(g.axis === 'x' ? width : height, Math.round(g.position))),
      })),
    };
    const next = { ...this.state, ...settings, guides };
    if (equalRulerValues(this.state, next)) return;
    this.state = next;
    this.notify();
  }

  public exportCurrentAsLayerRuler(scope: LayerRulerScope = 'same_folder', enabled = true): LayerRulerMeta | null {
    const { mode } = this.state;
    if (mode === 'off') return null;
    const key = rulerConfigByMode[mode];
    return { mode, scope, enabled, [key]: structuredClone(this.state[key]) };
  }

  /** Clears the detached canvas ruler mode after transferring it onto a layer/folder. */
  public clearDetachedMode() {
    this.detachedState = { ...this.detachedState, mode: 'off' };
    if (!this.state.boundSource && this.state.mode !== 'off') {
      this.state = { ...this.state, mode: 'off' };
      this.notify();
    }
  }

  public commitBoundLayerRuler(override?: Partial<Pick<LayerRulerMeta, 'scope' | 'enabled'>>): boolean {
    const { boundSource } = this.state;
    const { onCommitLayerRuler } = this.layerContext;
    if (!boundSource?.editable || !onCommitLayerRuler) return false;
    if (this.pending?.owner === boundSource.ownerLayerId) this.pending = null;

    const scope = override?.scope ?? boundSource.scope;
    const enabled = override?.enabled ?? boundSource.enabled;
    const ruler = this.exportCurrentAsLayerRuler(scope, enabled);
    onCommitLayerRuler(boundSource.ownerLayerId, ruler, isCameraRuler(this.state) && this.link?.lensFor(boundSource.ownerLayerId) != null);
    if (ruler && this.state.boundSource === boundSource && (scope !== boundSource.scope || enabled !== boundSource.enabled)) {
      this.state = { ...this.state, boundSource: { ...boundSource, scope, enabled } };
      this.notify();
    }
    return true;
  }

  public resetState(width = 2048, height = 2048) {
    this.settle(false);
    this.canvasId = null;
    this.detachedState = createDefaultRulerSettings();
    if (width !== 2048 || height !== 2048) {
      this.detachedState = { ...this.detachedState, ...resizeRulerSettings(this.detachedState, width, height) };
    }
    const { canvasGrid } = this.state;
    this.state = { ...createDetachedRulerState(this.detachedState), canvasGrid };
    this.layerContext = {};
    this.onStrokeEnd();
    this.notify();
  }

  /** The grid of the canvas just opened (null: that canvas has none yet) */
  public loadCanvasGrid(canvasId: string, config: CanvasGridConfig | null) {
    this.canvasGridOwner = canvasId;
    this.state = { ...this.state, canvasGrid: normalizeCanvasGrid(config ?? DEFAULT_CANVAS_GRID) };
    this.notify();
  }

  public updateCanvasGrid(partial: Partial<CanvasGridConfig>) {
    const next = normalizeCanvasGrid({ ...this.state.canvasGrid, ...partial });
    if (equalRulerValues(this.state.canvasGrid, next)) return;
    this.state = { ...this.state, canvasGrid: next };
    if (this.canvasGridOwner) saveCanvasGrid(this.canvasGridOwner, next);
    this.notify();
  }

  public toggleCanvasGrid() {
    this.updateCanvasGrid({ enabled: !this.state.canvasGrid.enabled });
  }

  public setGuidesVisible(visible: boolean) {
    if (this.state.guides.visible === visible) return;
    this.state.guides = { ...this.state.guides, visible };
    this.notify();
  }

  public addGuide(axis: CanvasGuideAxis, position: number): CanvasGuide {
    const guide: CanvasGuide = {
      id: `guide_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      axis,
      position: Math.round(position),
      locked: false,
    };
    this.state.guides = {
      ...this.state.guides,
      visible: true,
      items: [...this.state.guides.items, guide],
    };
    this.notify();
    return guide;
  }

  public updateGuide(id: string, partial: Partial<Pick<CanvasGuide, 'position' | 'locked'>>) {
    let changed = false;
    const nextItems = this.state.guides.items.map((g) => {
      if (g.id !== id) return g;
      changed = true;
      return {
        ...g,
        ...(partial.position !== undefined ? { position: Math.round(partial.position) } : {}),
        ...(partial.locked !== undefined ? { locked: partial.locked } : {}),
      };
    });
    if (!changed) return;
    this.state.guides = { ...this.state.guides, items: nextItems };
    this.notify();
  }

  public removeGuide(id: string) {
    const nextItems = this.state.guides.items.filter((g) => g.id !== id);
    if (nextItems.length === this.state.guides.items.length) return;
    this.state.guides = {
      ...this.state.guides,
      items: nextItems,
      selectedIds: this.state.guides.selectedIds.filter((sid) => sid !== id),
    };
    this.notify();
  }

  public clearGuides() {
    if (this.state.guides.items.length === 0 && this.state.guides.selectedIds.length === 0) return;
    this.state.guides = {
      ...this.state.guides,
      items: [],
      selectedIds: [],
    };
    this.notify();
  }

  public setSelectedGuides(ids: string[]) {
    const valid = new Set(this.state.guides.items.map((g) => g.id));
    const next = [...new Set(ids.filter((id) => valid.has(id)))];
    this.state.guides = { ...this.state.guides, selectedIds: next };
    this.notify();
  }

  public toggleGuideSelected(id: string, additive = false) {
    if (!this.state.guides.items.some((g) => g.id === id)) return;
    const prev = this.state.guides.selectedIds;
    const exists = prev.includes(id);
    const next = additive
      ? (exists ? prev.filter((sid) => sid !== id) : [...prev, id])
      : (exists && prev.length === 1 ? [] : [id]);
    this.state.guides = { ...this.state.guides, selectedIds: next };
    this.notify();
  }

  public getActiveGuides(): CanvasGuide[] {
    if (!this.state.guides.visible) return [];
    return this.state.guides.items;
  }

  /**
   * Called when a stroke begins to lock snapping anchors and concentric radius
   */
  public onStrokeStart(pt: Point2D) {
    this.strokeAnchorPoint = { ...pt };
    this.radialLineAnchor = null;
    this.perspectiveAxis = undefined;

    if (this.state.mode === 'concentric') {
      const dx = pt.x - this.state.concentric.centerX;
      const dy = pt.y - this.state.concentric.centerY;
      this.lockedConcentricRadius = Math.hypot(dx, dy);
    } else if (this.state.mode === 'persp_ellipse') {
      const pe = this.state.perspEllipse;
      if (pe.snapToPerspective && perspectivePlaneAxes(this.state.perspective)) {
        const plane = pe.plane ?? 'ground';
        const solved = perspectivePlaneEllipseSizeForPoint(pt, this.state.perspective, plane, { x: pe.centerX, y: pe.centerY });
        this.lockedConcentricRadius = solved ?? perspEllipseMajorRadius(pt, pe);
      } else {
        this.lockedConcentricRadius = perspEllipseMajorRadius(pt, pe);
      }
    } else {
      this.lockedConcentricRadius = null;
    }
  }

  /**
   * Called when a stroke ends
   */
  public onStrokeEnd() {
    this.strokeAnchorPoint = null;
    this.radialLineAnchor = null;
    this.perspectiveAxis = undefined;
    this.lockedConcentricRadius = null;
  }

  public setSnapEnabled(enabled: boolean) {
    if (this.state.snapEnabled === enabled) return;
    this.state = { ...this.state, snapEnabled: enabled };
    this.notify();
  }

  public toggleSnapEnabled() {
    this.setSnapEnabled(!this.state.snapEnabled);
  }

  /** The canvas grew or was cut: its own ruler moves with the pixels */
  public moveOwn(dx: number, dy: number) {
    if (!dx && !dy) return;
    this.settle();
    this.takeOwn(movedRulers(this.detachedState, dx, dy));
    if (this.detachedState.mode !== 'off') this.saveOwn();
  }

  /** The ruler becomes a camera with a ready-made lens, its grid shown. False while the vanishing points are locked */
  public useLensPreset(id: string): boolean {
    const preset = lensPresetOf(id);
    if (!preset) return false;
    if (this.state.perspective.vpLocked) { this.onLocked?.(); return false; }
    this.setMode('perspective');
    this.updatePerspective({ mode: 'camera', grid: { ...this.state.perspective.grid, enabled: true } });
    this.updateCamera(preset.lens);
    return true;
  }

  /** Hand-placed vanishing points become the camera that sees them. Says why not, the ruler left as it is */
  public turnIntoCamera(width: number, height: number): CameraFromPointsError | 'locked' | null {
    const { perspective } = this.state;
    if (perspective.vpLocked) { this.onLocked?.(); return 'locked'; }
    const before = perspective.camera;
    const made = cameraFromVanishingPoints(perspective, width, height, before?.projection === 'rectilinear' ? before.fov : undefined);
    if ('error' in made) return made.error;
    this.updatePerspective({ mode: 'camera', camera: made.camera, lockedAxis: 'auto' });
    return null;
  }

  /** Activate a ruler preset directly from the left-toolbar Ruler category sub-tools */
  public activateRulerSubTool(subToolId: string) {
    switch (subToolId) {
      case 'ruler_symmetry':
        this.setMode('symmetry');
        break;
      case 'ruler_guides':
        this.setGuidesVisible(true);
        if (!this.state.canvasGrid.enabled && this.state.guides.items.length === 0) {
          this.updateCanvasGrid({ enabled: true });
        }
        break;
      case 'ruler_1pt':
        this.setMode('perspective');
        this.updatePerspective({ mode: '1-point', grid: { ...this.state.perspective.grid, enabled: true } });
        break;
      case 'ruler_2pt':
        this.setMode('perspective');
        this.updatePerspective({ mode: '2-point', grid: { ...this.state.perspective.grid, enabled: true } });
        break;
      case 'ruler_3pt':
        this.setMode('perspective');
        this.updatePerspective({ mode: '3-point', grid: { ...this.state.perspective.grid, enabled: true } });
        break;
      case 'ruler_wide':
        this.useLensPreset('wide');
        break;
      case 'ruler_fisheye':
        this.useLensPreset('fisheye');
        break;
      case 'ruler_planet':
        this.useLensPreset('planet');
        break;
      case 'ruler_concentric':
        this.setMode('concentric');
        break;
      case 'ruler_persp_ellipse':
        this.setMode('persp_ellipse');
        break;
      case 'ruler_parallel':
        this.setMode('parallel');
        break;
      case 'ruler_curve':
        this.setMode('curve');
        break;
      default:
        break;
    }
  }

  /**
   * Transforms input stroke point to snapped point based on active ruler
   */
  public snapPoint(currentPt: Point2D): { point: Point2D; snapped: boolean; axisLabel?: string } {
    if (!this.state.snapEnabled || this.state.mode === 'off' || this.state.mode === 'symmetry' || this.state.boundSource?.enabled === false) {
      return { point: currentPt, snapped: false };
    }

    const anchor = this.strokeAnchorPoint || currentPt;

    if (this.state.mode === 'perspective') {
      const snapped = snapPerspectivePoint(currentPt, anchor, this.state.perspective, this.perspectiveAxis);
      this.perspectiveAxis ??= snapped.axisLabel;
      return snapped.snapped ? snapped : { point: anchor, snapped: false };
    }

    if (this.state.mode === 'parallel') {
      const snapped = snapParallelPoint(currentPt, anchor, this.state.parallel.angleDeg);
      return { point: snapped, snapped: true, axisLabel: `${this.state.parallel.angleDeg}°` };
    }

    if (this.state.mode === 'concentric') {
      const { point, radius } = snapConcentricPoint(
        currentPt,
        { x: this.state.concentric.centerX, y: this.state.concentric.centerY },
        this.lockedConcentricRadius
      );
      return { point, snapped: true, axisLabel: `R=${Math.round(radius)}` };
    }

    if (this.state.mode === 'persp_ellipse') {
      const pe = this.state.perspEllipse;
      if (pe.snapToPerspective && perspectivePlaneAxes(this.state.perspective)) {
        const plane = pe.plane ?? 'ground';
        const snappedPlane = snapPointToPerspectivePlaneEllipse(
          currentPt,
          this.state.perspective,
          plane,
          { x: pe.centerX, y: pe.centerY },
          this.lockedConcentricRadius,
        );
        if (snappedPlane) {
          return {
            point: snappedPlane.point,
            snapped: true,
            axisLabel: `${plane.toUpperCase()} (${Math.round(snappedPlane.size)} px)`,
          };
        }
      }
      const { point, majorRadius } = snapPerspEllipsePoint(
        currentPt,
        pe,
        this.lockedConcentricRadius,
      );
      return {
        point,
        snapped: true,
        axisLabel: `${Math.round(pe.angleDeg)}° / ${Math.round(pe.minorRatio * 100)}% (R=${Math.round(majorRadius)})`,
      };
    }

    if (this.state.mode === 'radial_line') {
      const config = this.state.radialLine;
      const { point, snapped, angleDeg } = snapRadialLinePoint(currentPt, this.radialLineAnchor ?? anchor, config);
      if (snapped && this.strokeAnchorPoint && !this.radialLineAnchor) {
        // A stroke that starts at the center gets its direction from the first usable sample.
        const atCenter = Math.hypot(anchor.x - config.centerX, anchor.y - config.centerY) < 1e-3;
        this.radialLineAnchor = atCenter ? { ...currentPt } : anchor;
      }
      return { point, snapped, axisLabel: angleDeg !== undefined ? `${Math.round(angleDeg)}°` : undefined };
    }

    if (this.state.mode === 'curve') {
      const { point, snapped } = snapCurveRulerPoint(currentPt, this.state.curve);
      return { point, snapped, axisLabel: snapped ? 'Curve' : undefined };
    }

    return { point: currentPt, snapped: false };
  }

  /**
   * If symmetry ruler is active, returns all mirrored counterpart points for stamping
   */
  public getSymmetryPoints(pt: Point2D): Point2D[] {
    if (!this.state.snapEnabled || this.state.mode !== 'symmetry' || this.state.boundSource?.enabled === false) {
      return [pt];
    }
    return computeSymmetryPoints(pt, this.state.symmetry);
  }
}
