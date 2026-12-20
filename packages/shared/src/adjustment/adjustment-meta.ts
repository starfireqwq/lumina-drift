import { normalizeHexColor, normalizeLayerColorMeta } from '../canvas/layer-color';
import { normalizeLayerEffectsMeta } from '../canvas/layer-effects';
import { normalizeLayerRulerMeta } from '../ruler/layer-ruler';
import type { LayerMeta, LayerType } from '../types/models';
import { DRAW_OP_TYPES } from '../types/protocol';
import { normalizeAdjustment } from './adjustment-layer';
import { normalizeAdjustmentKeys } from './adjustment-keys';
import { normalizeShotMeta } from '../animation/shots';

export function sanitizeLayerMetaForType(
  layerType: LayerType | undefined,
  meta: LayerMeta | null | undefined,
  _opts?: { requireAdjustment?: boolean },
): { ok: true; meta: LayerMeta | null | undefined } | { ok: false; error: string } {
  let sanitized = meta;
  if (layerType === 'adjustment') {
    // The adjustment is required on both creation and metadata replacement.
    const adjustment = normalizeAdjustment(meta?.adjustment);
    if (!adjustment) return { ok: false, error: '調整圖層參數無效' };
    sanitized = { ...meta, adjustment };
    if (Object.hasOwn(sanitized, 'adjustmentKeys') || Object.hasOwn(sanitized, 'adjustmentKeysFrame')) {
      const { adjustmentKeys, adjustmentKeysFrame, ...rest } = sanitized;
      const keys = normalizeAdjustmentKeys(adjustmentKeys);
      const frame = Math.round(Number(adjustmentKeysFrame));
      sanitized = keys.length
        ? { ...rest, adjustmentKeys: keys, adjustmentKeysFrame: Number.isFinite(frame) && frame >= 0 ? frame : keys[0].frame }
        : rest;
    }
  } else if (meta && ['adjustment', 'adjustmentKeys', 'adjustmentKeysFrame'].some((key) => Object.hasOwn(meta, key))) {
    const { adjustment: _, adjustmentKeys: _k, adjustmentKeysFrame: _f, ...rest } = meta;
    sanitized = rest;
  }

  if (sanitized && Object.hasOwn(sanitized, 'ruler')) {
    const { ruler, ...rest } = sanitized;
    sanitized = rest;
    if (ruler != null) {
      const normalized = normalizeLayerRulerMeta(ruler);
      if (!normalized) return { ok: false, error: '圖層尺規參數無效' };
      if (layerType !== 'mask' && layerType !== 'adjustment') sanitized = { ...rest, ruler: normalized };
    }
  }

  if (sanitized && Object.hasOwn(sanitized, 'shot')) {
    const { shot, ...rest } = sanitized;
    const normalized = layerType === 'group' ? normalizeShotMeta(shot) : null;
    sanitized = normalized ? { ...rest, shot: normalized } : rest;
  }

  if (sanitized && Object.hasOwn(sanitized, 'effects')) {
    const { effects, ...rest } = sanitized;
    sanitized = rest;
    if (effects != null) {
      const normalized = normalizeLayerEffectsMeta(effects);
      if (!normalized) return { ok: false, error: '圖層樣式參數無效' };
      if (layerType !== 'mask' && layerType !== 'adjustment') sanitized = { ...rest, effects: normalized };
    }
  }

  if (!sanitized || (!Object.hasOwn(sanitized, 'paletteColor') && !Object.hasOwn(sanitized, 'layerColor'))) {
    return { ok: true, meta: sanitized };
  }
  const { paletteColor, layerColor, ...rest } = sanitized;
  const normalized: LayerMeta = rest;
  if (paletteColor != null && paletteColor !== '') {
    const color = normalizeHexColor(paletteColor);
    if (!color) return { ok: false, error: '圖層標籤色格式無效' };
    normalized.paletteColor = color;
  }
  if (layerType !== 'mask' && layerType !== 'adjustment' && layerColor != null) {
    const config = normalizeLayerColorMeta(layerColor);
    if (!config) return { ok: false, error: '圖層顯示顏色格式無效' };
    normalized.layerColor = config;
  }
  return { ok: true, meta: normalized };
}

export const ADJUSTMENT_PIXEL_WRITE_ERROR = '調整圖層沒有像素，無法直接繪製';

const PIXEL_OP_TYPES = new Set([...DRAW_OP_TYPES, 'FILL', 'LIQUIFY', 'TRANSFORM', 'VECTOR_EDIT', 'PLUGIN_PIXEL_EDIT']);
const PIXEL_PAYLOAD_KEYS = [
  'tiles', 'inkTiles', 'historyTiles', 'vectorStroke', 'vectorAdded', 'vectorRemoved', 'vectorRemovedIds', 'vectorReplaced',
];

export function isPixelOrVectorOp(opType: string, payload: unknown): boolean {
  return PIXEL_OP_TYPES.has(opType.toUpperCase()) ||
    (payload !== null && typeof payload === 'object' && PIXEL_PAYLOAD_KEYS.some((key) => key in payload));
}
