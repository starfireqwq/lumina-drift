import type { Layer } from 'ag-psd';
import type { LayerModel, LayerTextMeta } from '@atelier/shared';

function parseHexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0').slice(0, 6);
  const n = parseInt(full, 16);
  if (!Number.isFinite(n)) return { r: 0, g: 0, b: 0 };
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function mapJustification(align?: LayerTextMeta['align']): NonNullable<NonNullable<Layer['text']>['paragraphStyle']>['justification'] {
  switch (align) {
    case 'center':
      return 'center';
    case 'end':
      return 'right';
    case 'justify':
    case 'distribute':
      return 'justify-all';
    case 'start':
    default:
      return 'left';
  }
}

/**
 * Maps Lumina's `LayerTextMeta` into editable PSD `Layer.text` data (`ag-psd` v34 format).
 * The caller keeps the raster fallback pixels on the layer so every viewer displays cleanly.
 */
export function mapLuminaTextToPsd(meta: LayerTextMeta): NonNullable<Layer['text']> {
  const rad = ((meta.rotationDeg ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const fontSize = Math.max(1, meta.fontSize || 24);
  // Shift baseline downward by roughly 0.85em from top-left anchor
  const tx = meta.x ?? 0;
  const ty = (meta.y ?? 0) + (meta.vertical ? 0 : fontSize * 0.85);
  const text = (meta.content ?? '').replace(/\r\n|\n/g, '\r');

  const styleRuns = meta.runs && meta.runs.length > 0
    ? (() => {
      const runs: NonNullable<NonNullable<Layer['text']>['styleRuns']> = [];
      let cursor = 0;
      const sorted = [...meta.runs].sort((a, b) => a.start - b.start);
      for (const r of sorted) {
        const start = Math.max(cursor, Math.min(text.length, r.start));
        const end = Math.max(start, Math.min(text.length, r.end));
        if (start > cursor) {
          runs.push({ length: start - cursor, style: {} });
        }
        if (end > start) {
          runs.push({
            length: end - start,
            style: {
              ...(r.fontSize ? { fontSize: r.fontSize } : {}),
              ...(r.color ? { fillColor: parseHexToRgb(r.color) } : {}),
              ...(r.bold !== undefined ? { fauxBold: r.bold } : {}),
              ...(r.italic !== undefined ? { fauxItalic: r.italic } : {}),
              ...(r.tracking !== undefined ? { tracking: Math.round(r.tracking) } : {}),
            },
          });
        }
        cursor = end;
      }
      if (cursor < text.length) {
        runs.push({ length: text.length - cursor, style: {} });
      }
      return runs;
    })()
    : undefined;

  const boxW = meta.box?.width;
  const boxH = meta.box?.height;
  const hasBox = typeof boxW === 'number' && boxW > 0 && typeof boxH === 'number' && boxH > 0;

  return {
    text,
    transform: [cos, sin, -sin, cos, tx, ty],
    orientation: meta.vertical ? 'vertical' : 'horizontal',
    shapeType: hasBox ? 'box' : 'point',
    ...(hasBox ? { boxBounds: [0, 0, boxH, boxW] } : {}),
    style: {
      font: { name: meta.fontFamily || 'sans-serif' },
      fontSize,
      fillColor: parseHexToRgb(meta.color || '#000000'),
      fauxBold: Boolean(meta.bold),
      fauxItalic: Boolean(meta.italic),
      underline: Boolean(meta.underline),
      strikethrough: Boolean(meta.strikethrough),
      tracking: Math.round(meta.letterSpacing ?? 0),
      leading: Math.round(fontSize * Math.max(0.5, meta.lineHeight || 1.2)),
      autoLeading: false,
      horizontalScale: meta.scaleX ?? 1,
      verticalScale: meta.scaleY ?? 1,
    },
    paragraphStyle: {
      justification: mapJustification(meta.align),
    },
    ...(styleRuns ? { styleRuns } : {}),
  };
}

export type PsdUnsupportedTextFeature =
  | 'shapeBox'
  | 'path'
  | 'warp'
  | 'gradientFill'
  | 'outerStroke'
  | 'background'
  | 'kinsoku';

export interface PsdTextUnsupportedItem {
  layerId: string;
  layerName: string;
  features: PsdUnsupportedTextFeature[];
}

/** Reports text layer features that cannot be represented natively in PSD editable text. */
export function collectPsdTextUnsupportedFeatures(layers: readonly LayerModel[]): PsdTextUnsupportedItem[] {
  const items: PsdTextUnsupportedItem[] = [];
  for (const layer of layers) {
    if (layer.layerType !== 'text' || !layer.meta?.text) continue;
    const t = layer.meta.text;
    const features: PsdUnsupportedTextFeature[] = [];
    if (t.shapeBox) features.push('shapeBox');
    if (t.path) features.push('path');
    if (t.warp && t.warp.style !== 'none') features.push('warp');
    if (t.gradientFill) features.push('gradientFill');
    if ((t.outerStrokeWidth ?? 0) > 0) features.push('outerStroke');
    if (t.background) features.push('background');
    if (t.kinsoku) features.push('kinsoku');
    if (features.length > 0) {
      items.push({ layerId: layer.id, layerName: layer.name, features });
    }
  }
  return items;
}
