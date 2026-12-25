import type { LayerMeta, LayerType } from '../types/models';
import { normalizeCameraConfig } from './camera-perspective';
import type {
  ConcentricConfig,
  CurveAnchorPoint,
  CurveRulerConfig,
  ParallelConfig,
  PerspEllipseConfig,
  PerspectiveConfig,
  PerspectiveGridConfig,
  Point2D,
  RadialLineConfig,
  RulerMode,
  SymmetryConfig,
} from './ruler-math';
import { SYMMETRY_MAX_AXES, symmetryArrayLayout } from './ruler-math';

export type LayerRulerScope = 'all_layers' | 'same_folder' | 'target_layer';
export type ActiveRulerMode = Exclude<RulerMode, 'off'>;

export interface LayerRulerMeta {
  enabled: boolean;
  scope: LayerRulerScope;
  mode: ActiveRulerMode;
  symmetry?: SymmetryConfig;
  perspective?: PerspectiveConfig;
  parallel?: ParallelConfig;
  concentric?: ConcentricConfig;
  perspEllipse?: PerspEllipseConfig;
  radialLine?: RadialLineConfig;
  curve?: CurveRulerConfig;
}

function asRecord(input: unknown): Record<string, unknown> | null {
  return input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isOptionalNumber(value: unknown): value is number | undefined {
  return value === undefined || isFiniteNumber(value);
}

/** Least and most, everywhere the perspective grid is set or read: pixels, and 0 to 1 */
export const PERSPECTIVE_GRID_SPACING = [20, 300] as const;
export const PERSPECTIVE_GRID_OPACITY = [0.1, 1] as const;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clampCoordinate(value: number): number {
  return clamp(value, -1_000_000, 1_000_000);
}

function normalizeAngle(value: number): number {
  return (value % 360 + 360) % 360;
}

function normalizePoint(input: unknown): Point2D | null {
  const point = asRecord(input);
  if (!point || !isFiniteNumber(point.x) || !isFiniteNumber(point.y)) return null;
  return { x: clampCoordinate(point.x), y: clampCoordinate(point.y) };
}

function normalizeSymmetry(input: unknown): SymmetryConfig | null {
  const config = asRecord(input);
  if (!config) return null;
  const { mode, axesCount, centerX, centerY, angleDeg, kaleidoscope, arrayGapX, arrayGapY, arrayCols, arrayRows } = config;
  if ((mode !== '2-axis' && mode !== 'radial' && mode !== 'bilateral' && mode !== 'array') ||
      !isFiniteNumber(axesCount) || !isFiniteNumber(centerX) || !isFiniteNumber(centerY) ||
      !isOptionalNumber(angleDeg) || (kaleidoscope !== undefined && typeof kaleidoscope !== 'boolean') ||
      !isOptionalNumber(arrayGapX) || !isOptionalNumber(arrayGapY) || !isOptionalNumber(arrayCols) || !isOptionalNumber(arrayRows)) return null;
  const hasArray = arrayGapX !== undefined || arrayGapY !== undefined || arrayCols !== undefined || arrayRows !== undefined;
  const array = hasArray ? symmetryArrayLayout({ arrayGapX, arrayGapY, arrayCols, arrayRows }) : null;
  return {
    mode,
    axesCount: Math.floor(clamp(axesCount, 2, SYMMETRY_MAX_AXES)),
    centerX: clampCoordinate(centerX),
    centerY: clampCoordinate(centerY),
    ...(angleDeg === undefined ? {} : { angleDeg: normalizeAngle(angleDeg) }),
    ...(kaleidoscope === undefined ? {} : { kaleidoscope }),
    ...(array ? { arrayGapX: array.gapX, arrayGapY: array.gapY, arrayCols: array.cols, arrayRows: array.rows } : {}),
  };
}

function normalizeGrid(input: unknown): PerspectiveGridConfig | null {
  const config = asRecord(input);
  if (!config) return null;
  const { enabled, spacing, opacity, gridOrigin, alignFloor3D, floorSpacingMeters } = config;
  const planes = asRecord(config.planes);
  if (typeof enabled !== 'boolean' || !isFiniteNumber(spacing) || !isOptionalNumber(opacity) ||
      !planes || typeof planes.xy !== 'boolean' || typeof planes.xz !== 'boolean' || typeof planes.yz !== 'boolean') return null;
  const origin = normalizePoint(gridOrigin);
  if (gridOrigin !== undefined && !origin) return null;
  return {
    enabled,
    planes: { xy: planes.xy, xz: planes.xz, yz: planes.yz },
    spacing: clamp(spacing, ...PERSPECTIVE_GRID_SPACING),
    ...(origin ? { gridOrigin: origin } : {}),
    ...(opacity === undefined ? {} : { opacity: clamp(opacity, ...PERSPECTIVE_GRID_OPACITY) }),
    ...(typeof alignFloor3D === 'boolean' ? { alignFloor3D } : {}),
    ...(isFiniteNumber(floorSpacingMeters) ? { floorSpacingMeters: clamp(floorSpacingMeters, 0.25, 5) } : {}),
  };
}

/**
 * Up to 1.8 a perspective could be a 'fisheye': a circle of vision, 180° across. That is a camera looking
 * straight ahead through a stereographic lens, so it is read as one and draws the same lines.
 */
function cameraFromOldFisheye(config: Record<string, unknown>): Record<string, unknown> {
  const { fisheye, ...rest } = config;
  const circle = asRecord(fisheye);
  const [vp1, vp2] = [normalizePoint(config.vp1), normalizePoint(config.vp2)];
  const stored = circle && normalizePoint(circle.center);
  const center = stored ?? { x: ((vp1?.x ?? 0) + (vp2?.x ?? 0)) / 2, y: config.horizonY };
  const radius = Math.max(40, stored && isFiniteNumber(circle!.radius) ? circle!.radius : Math.abs((vp2?.x ?? 0) - (vp1?.x ?? 0)) / 2);
  const axis = { VP1: 'VP2', VP2: 'VP2', Horizontal: 'VP2', Vertical: 'VP3', VP3: 'VP1', Center: 'VP1' }[String(config.lockedAxis)];
  const grid = asRecord(config.grid);
  return {
    ...rest, mode: 'camera', lockedAxis: axis ?? 'auto',
    camera: { center, frameWidth: radius * 2, fov: 180, yaw: 0, pitch: 0, roll: 0, projection: 'stereographic' },
    manual: { horizonY: config.horizonY, vp1: config.vp1, vp2: config.vp2, vp3: config.vp3 },
    // It never showed the grid
    ...(grid ? { grid: { ...grid, enabled: false } } : {}),
  };
}

function normalizePerspective(input: unknown): PerspectiveConfig | null {
  const config = asRecord(input);
  if (!config) return null;
  if (config.mode === 'fisheye') return normalizePerspective(cameraFromOldFisheye(config));
  const { mode, horizonY, snapThreshold, vpLocked, lockedAxis } = config;
  if ((mode !== '1-point' && mode !== '2-point' && mode !== '3-point' && mode !== 'isometric' && mode !== 'camera') ||
      !isFiniteNumber(horizonY) || !isOptionalNumber(snapThreshold)) return null;
  const vp1 = normalizePoint(config.vp1);
  const vp2 = normalizePoint(config.vp2);
  const vp3 = normalizePoint(config.vp3);
  const grid = normalizeGrid(config.grid);
  if (!vp1 || !vp2 || !vp3 || (config.grid !== undefined && !grid)) return null;
  const camera = normalizeCameraConfig(config.camera);
  const byHand = asRecord(config.manual);
  const [m1, m2, m3] = [byHand?.vp1, byHand?.vp2, byHand?.vp3].map(normalizePoint);
  const manual = byHand && m1 && m2 && m3 && isFiniteNumber(byHand.horizonY)
    ? { horizonY: clampCoordinate(byHand.horizonY), vp1: m1, vp2: m2, vp3: m3 }
    : null;
  const validLockedAxis =
    lockedAxis === 'auto' || lockedAxis === 'VP1' || lockedAxis === 'VP2' || lockedAxis === 'VP3' || lockedAxis === 'Vertical' ||
    lockedAxis === 'Horizontal' || lockedAxis === 'Center'
      ? lockedAxis
      : undefined;
  return {
    mode, horizonY: clampCoordinate(horizonY), vp1, vp2, vp3,
    ...(snapThreshold === undefined ? {} : { snapThreshold: clamp(snapThreshold, 0, 200) }),
    ...(typeof vpLocked === 'boolean' ? { vpLocked } : {}),
    ...(validLockedAxis ? { lockedAxis: validLockedAxis } : {}),
    ...(grid ? { grid } : {}),
    ...(config.camera !== undefined && camera ? { camera } : {}),
    ...(manual ? { manual } : {}),
  };
}

function normalizeParallel(input: unknown): ParallelConfig | null {
  const config = asRecord(input);
  if (!config || !isFiniteNumber(config.angleDeg) || !isOptionalNumber(config.snapThreshold)) return null;
  return {
    angleDeg: normalizeAngle(config.angleDeg),
    ...(config.snapThreshold === undefined ? {} : { snapThreshold: clamp(config.snapThreshold, 0, 200) }),
  };
}

function normalizeConcentric(input: unknown): ConcentricConfig | null {
  const config = asRecord(input);
  if (!config) return null;
  const { centerX, centerY, stepRadius } = config;
  if (!isFiniteNumber(centerX) || !isFiniteNumber(centerY) || !isOptionalNumber(stepRadius)) return null;
  return {
    centerX: clampCoordinate(centerX),
    centerY: clampCoordinate(centerY),
    ...(stepRadius === undefined ? {} : { stepRadius: clamp(stepRadius, 1, 4000) }),
  };
}

function normalizePerspEllipse(input: unknown): PerspEllipseConfig | null {
  const config = asRecord(input);
  if (!config) return null;
  const { centerX, centerY, angleDeg, minorRatio, stepRadius, showTangentBox, snapToPerspective, plane } = config;
  if (!isFiniteNumber(centerX) || !isFiniteNumber(centerY)) return null;
  const validPlane = plane === 'ground' || plane === 'left' || plane === 'right' ? plane : undefined;
  return {
    centerX: clampCoordinate(centerX),
    centerY: clampCoordinate(centerY),
    angleDeg: isFiniteNumber(angleDeg) ? clamp(angleDeg, -180, 180) : 0,
    minorRatio: isFiniteNumber(minorRatio) ? clamp(minorRatio, 0.08, 1) : 0.45,
    ...(isFiniteNumber(stepRadius) ? { stepRadius: clamp(stepRadius, 10, 4000) } : {}),
    ...(typeof showTangentBox === 'boolean' ? { showTangentBox } : {}),
    ...(typeof snapToPerspective === 'boolean' ? { snapToPerspective } : {}),
    ...(validPlane ? { plane: validPlane } : {}),
  };
}

function normalizeRadialLine(input: unknown): RadialLineConfig | null {
  const config = asRecord(input);
  if (!config) return null;
  const { centerX, centerY, rayCount, innerRadius, snapThreshold } = config;
  if (!isFiniteNumber(centerX) || !isFiniteNumber(centerY) || !isOptionalNumber(rayCount) ||
      !isOptionalNumber(innerRadius) || !isOptionalNumber(snapThreshold)) return null;
  return {
    centerX: clampCoordinate(centerX),
    centerY: clampCoordinate(centerY),
    ...(rayCount === undefined ? {} : { rayCount: Math.floor(clamp(rayCount, 4, 72)) }),
    ...(innerRadius === undefined ? {} : { innerRadius: clamp(innerRadius, 0, 4000) }),
    ...(snapThreshold === undefined ? {} : { snapThreshold: clamp(snapThreshold, 0, 200) }),
  };
}

function normalizeCurve(input: unknown): CurveRulerConfig | null {
  const config = asRecord(input);
  if (!config) return null;
  const { curveType, closed, anchors, snapSamplesPerSegment } = config;
  if ((curveType !== 'bezier' && curveType !== 'quadratic' && curveType !== 'spline') ||
      typeof closed !== 'boolean' || !Array.isArray(anchors) || anchors.length < 2 || anchors.length > 64 ||
      !isOptionalNumber(snapSamplesPerSegment)) return null;

  const normalizedAnchors: CurveAnchorPoint[] = [];
  for (const inputAnchor of anchors) {
    const anchor = asRecord(inputAnchor);
    const point = normalizePoint(anchor);
    if (!point || !anchor || typeof anchor.id !== 'string' || !anchor.id.trim()) return null;
    const handleIn = normalizePoint(anchor.handleIn);
    const handleOut = normalizePoint(anchor.handleOut);
    if ((anchor.handleIn !== undefined && !handleIn) || (anchor.handleOut !== undefined && !handleOut)) return null;
    normalizedAnchors.push({
      id: anchor.id, ...point,
      ...(handleIn ? { handleIn } : {}),
      ...(handleOut ? { handleOut } : {}),
    });
  }
  return {
    curveType, closed, anchors: normalizedAnchors,
    ...(snapSamplesPerSegment === undefined ? {} : { snapSamplesPerSegment: Math.floor(clamp(snapSamplesPerSegment, 2, 256)) }),
  };
}

export function normalizeLayerRulerMeta(input: unknown): LayerRulerMeta | null {
  const ruler = asRecord(input);
  if (!ruler) return null;
  const { enabled = true, scope = 'same_folder', mode } = ruler;
  if (typeof enabled !== 'boolean' || (scope !== 'all_layers' && scope !== 'same_folder' && scope !== 'target_layer')) return null;
  const common = { enabled, scope } satisfies Pick<LayerRulerMeta, 'enabled' | 'scope'>;

  switch (mode) {
    case 'symmetry': {
      const symmetry = normalizeSymmetry(ruler.symmetry);
      return symmetry ? { ...common, mode, symmetry } : null;
    }
    case 'perspective': {
      const perspective = normalizePerspective(ruler.perspective);
      return perspective ? { ...common, mode, perspective } : null;
    }
    case 'parallel': {
      const parallel = normalizeParallel(ruler.parallel);
      return parallel ? { ...common, mode, parallel } : null;
    }
    case 'concentric': {
      const concentric = normalizeConcentric(ruler.concentric);
      return concentric ? { ...common, mode, concentric } : null;
    }
    case 'persp_ellipse': {
      const perspEllipse = normalizePerspEllipse(ruler.perspEllipse);
      return perspEllipse ? { ...common, mode, perspEllipse } : null;
    }
    case 'radial_line': {
      const radialLine = normalizeRadialLine(ruler.radialLine);
      return radialLine ? { ...common, mode, radialLine } : null;
    }
    case 'curve': {
      const curve = normalizeCurve(ruler.curve);
      return curve ? { ...common, mode, curve } : null;
    }
    default: return null;
  }
}

export interface LayerRulerNode {
  id: string;
  parentId?: string | null;
  layerType?: LayerType;
  isVisible?: boolean;
  orderIndex?: number;
  meta?: LayerMeta | null;
}

function* ancestorIds(layer: LayerRulerNode, layersById: ReadonlyMap<string, LayerRulerNode>): Iterable<string> {
  const visited = new Set([layer.id]);
  for (let id = layer.parentId; id && !visited.has(id); id = layersById.get(id)?.parentId) {
    visited.add(id);
    yield id;
  }
}

export function isLayerRulerEffectiveForLayer(
  ownerLayer: LayerRulerNode,
  activeLayerId: string | null,
  layersById: ReadonlyMap<string, LayerRulerNode>,
  opts?: { includeHiddenOwner?: boolean },
): boolean {
  const ruler = ownerLayer.meta?.ruler;
  if (!ruler?.enabled || !activeLayerId) return false;
  if (!opts?.includeHiddenOwner) {
    if (ownerLayer.isVisible === false) return false;
    for (const id of ancestorIds(ownerLayer, layersById)) {
      if (layersById.get(id)?.isVisible === false) return false;
    }
  }
  if (ruler.scope === 'all_layers') return true;
  if (ruler.scope === 'target_layer') return activeLayerId === ownerLayer.id;

  const active = activeLayerId === ownerLayer.id ? ownerLayer : layersById.get(activeLayerId);
  if (!active) return false;
  const folderId = ownerLayer.layerType === 'group' ? ownerLayer.id : ownerLayer.parentId ?? null;
  if (folderId === null) return active.parentId == null;
  if (active.id === folderId) return true;
  for (const id of ancestorIds(active, layersById)) {
    if (id === folderId) return true;
  }
  return false;
}

/** A canvas kept on this device, or someone with an older version, can still hold the old fisheye */
const withoutOldFisheye = (ruler: LayerRulerMeta): LayerRulerMeta =>
  ((ruler.perspective?.mode as string | undefined) === 'fisheye' ? normalizeLayerRulerMeta(ruler) ?? ruler : ruler);

export function resolveActiveLayerRuler<T extends LayerRulerNode>(
  activeLayerId: string | null,
  layers: readonly T[],
  opts?: { includeHiddenOwner?: boolean },
): { ownerLayerId: string; ownerLayer: T; ruler: LayerRulerMeta } | null {
  if (!activeLayerId) return null;
  const layersById = new Map(layers.map((layer) => [layer.id, layer]));
  const active = layersById.get(activeLayerId);
  const effective = (ownerLayer: T) => {
    const ruler = ownerLayer.meta?.ruler;
    return ruler && isLayerRulerEffectiveForLayer(ownerLayer, activeLayerId, layersById, opts)
      ? { ownerLayerId: ownerLayer.id, ownerLayer, ruler: withoutOldFisheye(ruler) }
      : null;
  };

  if (active) {
    const own = effective(active);
    if (own) return own;
    for (const id of ancestorIds(active, layersById)) {
      const ancestor = layersById.get(id);
      if (ancestor?.layerType !== 'group') continue;
      const inherited = effective(ancestor);
      if (inherited) return inherited;
    }
  }

  const ordered = layers.map((layer, index) => ({ layer, index }))
    .sort((a, b) => (b.layer.orderIndex ?? b.index) - (a.layer.orderIndex ?? a.index) || b.index - a.index);
  if (active) {
    for (const { layer } of ordered) {
      if (layer.id === active.id || layer.meta?.ruler?.scope !== 'same_folder' ||
          (layer.parentId ?? null) !== (active.parentId ?? null)) continue;
      const sibling = effective(layer);
      if (sibling) return sibling;
    }
  }
  for (const { layer } of ordered) {
    if (layer.meta?.ruler?.scope !== 'all_layers') continue;
    const global = effective(layer);
    if (global) return global;
  }
  return null;
}
