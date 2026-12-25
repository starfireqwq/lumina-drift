/**
 * Layer attachments (圖層附件): binary data that belongs to a layer but is too big for its `meta`.
 * The bytes are kept under their own SHA-256; `meta` holds only that hash. The same bytes are
 * therefore stored once, a copied layer needs no copying, and undo finds the old data again.
 */
import type { LayerModel } from '../types/models';

/** The most one attachment may take, in bytes as stored */
export const MAX_ATTACHMENT_BYTES = 6 * 1024 * 1024;
/** The most the attachments of one canvas may take on a server */
export const MAX_CANVAS_ATTACHMENT_BYTES = 128 * 1024 * 1024;

export const isAttachmentHash = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

/** The attachments a layer refers to */
export function layerAttachmentHashes(layer: Pick<LayerModel, 'meta'>): string[] {
  const masks = layer.meta?.filterMasks;
  const live = layer.meta?.live as { kind?: unknown; params?: { parts?: unknown; preview?: unknown; params?: Record<string, unknown> } } | undefined;
  const file = live?.kind === 'file' ? [live.params?.parts, live.params?.preview] : [];
  const patternFillHash = live?.kind === 'fill' && typeof live.params?.params?.patternHash === 'string'
    ? live.params.params.patternHash
    : undefined;
  const adj = layer.meta?.adjustment as { kind?: unknown; params?: { hash?: unknown } } | undefined;
  const lutHash = adj?.kind === 'lut' ? adj.params?.hash : undefined;
  const deformHash = layer.meta?.deformAnim?.meshHash;
  const rigBindings = layer.meta?.rig?.bindings;
  const skinHashes = Array.isArray(rigBindings)
    ? rigBindings.map((b) => b?.skinHash)
    : [];
  return [
    ...(Array.isArray(masks) ? masks.map((mask) => mask?.image?.hash) : []),
    layer.meta?.effects?.patternOverlay?.image?.hash,
    patternFillHash,
    lutHash,
    deformHash,
    ...skinHashes,
    ...file.flatMap((parts) => (Array.isArray(parts) ? parts : [])),
  ].filter(isAttachmentHash);
}

/** Every attachment a set of layers refers to, once each */
export const attachmentHashesOf = (layers: readonly Pick<LayerModel, 'meta'>[]): string[] =>
  [...new Set(layers.flatMap(layerAttachmentHashes))];
