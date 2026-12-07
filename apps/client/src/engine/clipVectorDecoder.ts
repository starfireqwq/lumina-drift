import { computeStrokeBounds, type SqliteRow, type VectorAnchor, type VectorStroke } from '@atelier/shared';
import { externalIdFromSqliteValue, readClipExternalChunk, type ClipContainer } from './clipContainer';

export type ClipVectorFallbackReason = 'protected' | 'unsupported_brush' | 'unsupported_vector_feature' | 'missing_data' | 'corrupt_data';

export interface ClipVectorDecodeOptions {
  layerId: string;
  scale?: number;
  offsetX?: number;
  offsetY?: number;
  brushStylesByMainId?: ReadonlyMap<number, SqliteRow>;
  brushStyleProtected?: boolean;
  hasUnsupportedLayerVectorFeature?: boolean;
  createdAt?: number;
}

export interface ClipVectorDecodeResult {
  ok: boolean;
  strokes: VectorStroke[];
  fallbackReason?: ClipVectorFallbackReason;
  detail?: string;
}

interface ClipVectorPoint {
  x: number;
  y: number;
  pressure: number;
  widthScale: number;
  isCorner: boolean;
  tangent?: { x: number; y: number; length: number };
}

const MIN_STROKE_HEADER_SIZE = 80;
const MAX_HANDLE_CHORD_RATIO = 0.45;

export function isBrushStyleUnsupportedForVector(style: SqliteRow | undefined): { unsupported: boolean; reason?: string } {
  if (!style) return { unsupported: false };
  if (Number(style.PatternStyle) > 0) return { unsupported: true, reason: 'pattern_tip' };
  if (Number(style.TexturePattern) > 0 || Number(style.TextureFlag) > 0) return { unsupported: true, reason: 'texture' };
  if (Number(style.UseWaterColor) > 0 || Number(style.WaterEdgeFlag) > 0) return { unsupported: true, reason: 'watercolor' };
  if (Number(style.SprayFlag) > 0 || Number(style.FixedSpray) > 0) return { unsupported: true, reason: 'spray' };
  if (Number(style.BlurKind) > 0 || Number(style.BlurBase) > 0) return { unsupported: true, reason: 'blur' };
  if (Number(style.CompositeMode) > 0) return { unsupported: true, reason: 'composite_mode' };
  return { unsupported: false };
}

function fallback(fallbackReason: ClipVectorFallbackReason, detail?: string): ClipVectorDecodeResult {
  return { ok: false, strokes: [], fallbackReason, detail };
}

function layerFallback(options: ClipVectorDecodeOptions): ClipVectorDecodeResult | undefined {
  if (options.brushStyleProtected) return fallback('protected', 'brush_style_protected');
  if (options.hasUnsupportedLayerVectorFeature) {
    return fallback('unsupported_vector_feature', 'unsupported_layer_vector_feature');
  }
}

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function readPointTangent(view: DataView, offset: number): ClipVectorPoint['tangent'] {
  const length = view.getFloat32(offset + 0x40);
  const x = view.getFloat32(offset + 0x44);
  const y = view.getFloat32(offset + 0x48);
  const magnitude = Math.hypot(x, y);
  if (Number.isFinite(length) && length > 0 && Number.isFinite(magnitude) && magnitude > 0) {
    return { x: x / magnitude, y: y / magnitude, length };
  }
}

function setBezierHandles(
  anchor: VectorAnchor,
  point: ClipVectorPoint,
  previous: VectorAnchor | undefined,
  next: VectorAnchor | undefined,
  scale: number,
): void {
  let dx: number;
  let dy: number;
  if (point.tangent) {
    const length = point.tangent.length * scale;
    dx = point.tangent.x * length;
    dy = point.tangent.y * length;
    const refX = previous && next ? next.x - previous.x : next ? next.x - anchor.x : previous ? anchor.x - previous.x : 0;
    const refY = previous && next ? next.y - previous.y : next ? next.y - anchor.y : previous ? anchor.y - previous.y : 0;
    if (dx * refX + dy * refY < 0) {
      dx = -dx;
      dy = -dy;
    }
  } else {
    if (point.isCorner || !previous || !next) return;
    dx = (next.x - previous.x) / 6;
    dy = (next.y - previous.y) / 6;
  }

  const length = Math.hypot(dx, dy);
  if (!Number.isFinite(length) || length === 0) return;
  if (previous) {
    const limit = Math.hypot(anchor.x - previous.x, anchor.y - previous.y) * MAX_HANDLE_CHORD_RATIO;
    const factor = Math.min(1, limit / length);
    if (factor > 0) {
      anchor.cp1x = anchor.x - dx * factor;
      anchor.cp1y = anchor.y - dy * factor;
    }
  }
  if (next) {
    const limit = Math.hypot(next.x - anchor.x, next.y - anchor.y) * MAX_HANDLE_CHORD_RATIO;
    const factor = Math.min(1, limit / length);
    if (factor > 0) {
      anchor.cp2x = anchor.x + dx * factor;
      anchor.cp2y = anchor.y + dy * factor;
    }
  }
}

export function decodeClipVectorData(data: Uint8Array, options: ClipVectorDecodeOptions): ClipVectorDecodeResult {
  const blocked = layerFallback(options);
  if (blocked) return blocked;
  if (data.byteLength === 0) return { ok: true, strokes: [] };

  const { layerId, scale = 1, offsetX = 0, offsetY = 0, createdAt = Date.now() } = options;
  const strokes: VectorStroke[] = [];
  // DataView reads big-endian values by default.
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let offset = 0;

  while (offset + MIN_STROKE_HEADER_SIZE <= data.byteLength) {
    const headerSize = view.getUint32(offset);
    const subHeaderSize = view.getUint32(offset + 0x04);
    const pointSize = view.getUint32(offset + 0x08);
    const pointSizeCheck = view.getUint32(offset + 0x0c);
    const pointCount = view.getUint32(offset + 0x10);
    const strokeFlags = view.getUint32(offset + 0x14);
    const pointsOffset = offset + headerSize;
    const strokeEnd = pointsOffset + pointCount * pointSize;
    if (headerSize < MIN_STROKE_HEADER_SIZE || headerSize > 1024 || subHeaderSize > headerSize
      || pointSize < 48 || pointSize > 512 || pointSizeCheck !== pointSize
      || pointCount > 1_000_000 || strokeEnd > data.byteLength) {
      return fallback('corrupt_data', 'invalid_stroke_header');
    }

    const strokeOpacity = view.getFloat64(offset + 0x40);
    if (!Number.isFinite(strokeOpacity) || strokeOpacity < 0 || strokeOpacity > 1.001) {
      return fallback('corrupt_data', 'invalid_stroke_opacity');
    }

    const brushStyle = options.brushStylesByMainId?.get(view.getUint32(offset + 0x4c));
    const brushSupport = isBrushStyleUnsupportedForVector(brushStyle);
    if (brushSupport.unsupported) return fallback('unsupported_brush', brushSupport.reason);

    const styleRadius = Number(brushStyle?.PenRadius);
    let baseDiameter = styleRadius > 0 ? styleRadius * 2 : 2;
    if (headerSize >= 88) {
      const rawRadius = view.getFloat64(offset + 0x50);
      if (!Number.isFinite(rawRadius) || rawRadius <= 0 || rawRadius > 10_000) {
        return fallback('corrupt_data', 'invalid_stroke_radius');
      }
      baseDiameter = rawRadius * 2;
    }
    const scaledDiameter = baseDiameter * scale;
    if (!Number.isFinite(scaledDiameter)) return fallback('corrupt_data', 'invalid_stroke_width');

    if (pointCount === 0) {
      offset = strokeEnd;
      continue;
    }

    const points: ClipVectorPoint[] = [];
    const sizeEffector = brushStyle?.SizeEffector;
    let variesPressure = sizeEffector instanceof Uint8Array && sizeEffector.byteLength > 4;
    let hasExplicitTangent = false;
    let pointOpacitySum = 0;
    for (let i = 0; i < pointCount; i++) {
      const pointOffset = pointsOffset + i * pointSize;
      const rawX = view.getFloat64(pointOffset);
      const rawY = view.getFloat64(pointOffset + 0x08);
      const x = (rawX + offsetX) * scale;
      const y = (rawY + offsetY) * scale;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return fallback('corrupt_data', 'invalid_point_coordinates');

      const pointFlags = view.getUint32(pointOffset + 0x20);
      const rawPressure = view.getFloat32(pointOffset + 0x24);
      const pressure = Number.isFinite(rawPressure) ? clampUnit(rawPressure) : 1;
      const rawWidthScale = pointSize >= 56 ? view.getFloat32(pointOffset + 0x34) : 1;
      const widthScale = Number.isFinite(rawWidthScale) && rawWidthScale > 0
        ? Math.max(0.05, Math.min(20, rawWidthScale))
        : 1;
      const pointOpacity = pointSize >= 60 ? view.getFloat32(pointOffset + 0x38) : 1;
      const tangent = pointSize >= 76 && (pointFlags & 2) !== 0 ? readPointTangent(view, pointOffset) : undefined;

      variesPressure ||= pressure < 0.999;
      hasExplicitTangent ||= tangent !== undefined;
      pointOpacitySum += pointOpacity >= 0 && pointOpacity <= 1 ? pointOpacity : 1;
      points.push({ x, y, pressure, widthScale, isCorner: (pointFlags & 1) !== 0, tangent });
    }

    const first = points[0];
    const last = points[points.length - 1];
    const closureTolerance = Math.max(0.5, 0.5 * scale);
    const endpointDistance = points.length >= 2 ? Math.hypot(first.x - last.x, first.y - last.y) : Infinity;
    const closed = (strokeFlags & 0x0002) !== 0 || (points.length >= 3 && endpointDistance <= closureTolerance);
    if (closed && points.length >= 2) {
      if (endpointDistance > closureTolerance) {
        points.push({ ...first });
      } else {
        // Lumina represents the seam with coincident first and terminal anchors.
        last.x = first.x;
        last.y = first.y;
      }
    }

    const anchors: VectorAnchor[] = points.map(({ x, y, pressure, widthScale }) => ({
      x, y, pressure,
      width: Math.max(0.5, scaledDiameter * (variesPressure ? Math.max(0.05, pressure) : 1) * widthScale),
    }));
    // Honor stored curve tangents even when the polyline bit is set.
    const isPolyline = (strokeFlags & 0x0010) !== 0 && !hasExplicitTangent;
    if (!isPolyline) {
      const wraps = closed && anchors.length >= 3;
      for (let i = 0; i < anchors.length; i++) {
        const previous = i > 0 ? anchors[i - 1] : wraps ? anchors[anchors.length - 2] : undefined;
        const next = i < anchors.length - 1 ? anchors[i + 1] : wraps ? anchors[1] : undefined;
        setBezierHandles(anchors[i], points[i], previous, next, scale);
      }
    }

    const bounds = computeStrokeBounds(anchors);
    if (!Object.values(bounds).every(Number.isFinite)) return fallback('corrupt_data', 'invalid_stroke_bounds');
    const strokeIndex = strokes.length;
    const strokeUid = headerSize >= 92 ? view.getUint32(offset + 0x58) : strokeIndex;
    const color = `#${[data[offset + 0x28], data[offset + 0x2c], data[offset + 0x30]]
      .map(channel => channel.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
    const avgPointOpacity = pointOpacitySum / pointCount;
    strokes.push({
      id: `clip_vec_${layerId}_${strokeIndex}_${strokeUid.toString(16)}`,
      layerId,
      color,
      opacity: clampUnit(clampUnit(strokeOpacity) * avgPointOpacity),
      baseWidth: Math.max(0.5, scaledDiameter),
      anchors,
      bounds,
      closed,
      createdAt,
    });
    offset = strokeEnd;
  }

  if (offset !== data.byteLength) return fallback('corrupt_data', 'truncated_stroke_header');
  return { ok: true, strokes };
}

export function decodeClipVectorLayer(
  container: ClipContainer,
  vectorListRow: SqliteRow | undefined,
  options: ClipVectorDecodeOptions,
): ClipVectorDecodeResult {
  const blocked = layerFallback(options);
  if (blocked) return blocked;
  if (!vectorListRow) return fallback('missing_data', 'missing_vector_object_list');

  const value = vectorListRow.VectorData;
  if (value === null || value === undefined) return { ok: true, strokes: [] };

  // ClipContainer limits external IDs to 512 bytes. Inline strokes can be much larger.
  const isBlob = value instanceof Uint8Array;
  const extId = isBlob && value.byteLength > 512 ? null : externalIdFromSqliteValue(value);
  // The ID helper also converts binary blobs to strings. An inline header starts with NUL bytes.
  if (extId && (!isBlob || /^[ -~]+$/.test(extId) || container.externalChunks.has(extId))) {
    const bytes = readClipExternalChunk(container, extId);
    if (!bytes) return fallback('missing_data', 'missing_vector_external_chunk');
    return decodeClipVectorData(bytes, options);
  }
  if (isBlob) return decodeClipVectorData(value, options);
  return fallback('corrupt_data', 'invalid_vector_data_type');
}
