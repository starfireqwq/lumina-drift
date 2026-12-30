export interface VectorAnchor {
  x: number;
  y: number;
  cp1x?: number; // Incoming Bézier tangent control point
  cp1y?: number;
  cp2x?: number; // Outgoing Bézier tangent control point
  cp2y?: number;
  pressure: number; // 0.0 to 1.0
  width: number;    // Stroke width in px at this anchor
}

export interface VectorBoundingBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export type VectorTaperPreset = 'none' | 'both' | 'start' | 'end' | 'bullet' | 'brush';

export type VectorBooleanOp = 'union' | 'subtract' | 'intersect' | 'exclude';

/** Compact deterministic snapshot of a brush's appearance stored on a vector stroke. */
export interface VectorBrushSnapshot {
  hardness?: number;
  spacing?: number;
  scatter?: number;
  scatterBoth?: boolean;
  sizeJitter?: number;
  opacityJitter?: number;
  angleJitter?: number;
  roundness?: number;
  angle?: number;
  angleMode?: 'direction' | 'pen' | 'fixed';
  tipShape?: 'round' | 'flat' | 'bristle' | 'square' | 'diamond';
  grainTextureId?: string | null;
  grainStrength?: number;
  grainScale?: number;
  paintEngine?: string;
  bristleCount?: number;
  edgeDarkening?: number;
  flow?: number;
  dabCount?: number;
}

export interface VectorStrokeBrushMeta {
  brushId: string;
  brushName?: string;
  seed: number;
  snapshot?: VectorBrushSnapshot;
}

export interface VectorBooleanGroupMeta {
  groupId: string;
  op: VectorBooleanOp;
  sources: VectorStroke[];
}

export interface VectorStroke {
  id: string;
  layerId: string;
  color: string;
  opacity: number;
  baseWidth: number;
  anchors: VectorAnchor[];
  bounds: VectorBoundingBox;
  closed?: boolean;
  lineJoin?: 'round' | 'miter' | 'bevel';
  lineCap?: 'round' | 'butt' | 'square';
  miterLimit?: number;
  createdAt: number;
  /** Optional deterministic brush binding (order 20). */
  brush?: VectorStrokeBrushMeta;
  /** Optional start/end taper curve preset applied over baseWidth (order 20). */
  taperPreset?: VectorTaperPreset;
  /** Optional inner cutout contours for closed-path boolean results (order 23). */
  holes?: VectorAnchor[][];
  /** Optional fill color for closed boolean results (order 23). */
  fillColor?: string;
  /** Optional non-destructive boolean source group (order 23). */
  booleanGroup?: VectorBooleanGroupMeta;
}

export type VectorEraserMode = 'intersect' | 'entire' | 'partial';

export type VectorReshapeMode = 'pinch' | 'anchor_drag';

export type VectorWidthMode = 'thicken' | 'thin';
