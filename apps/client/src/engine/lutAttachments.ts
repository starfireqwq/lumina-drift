/**
 * Client-side loader/importer for 3D `.cube` LUT adjustment layer attachments.
 * Stores binary-packed LUTs via `layerAttachments` so `.lumina` files, server rooms,
 * and P2P rooms all share the exact same attachment seamlessly.
 */
import {
  hasLutData,
  packCubeLutBinary,
  parseCubeLut,
  provideLutData,
  unpackCubeLutBinary,
  type CubeLutParseResult,
  type LayerModel,
  type LutAdjustmentParams,
} from '@atelier/shared';
import { layerAttachments } from '../services/layerAttachments';

const loading = new Map<string, Promise<boolean>>();

/** Parses and stores a `.cube` file as a layer attachment, returning normalized LUT params or a line-numbered parse error. */
export async function importCubeLutFile(
  rawText: string,
  fallbackTitle = '',
): Promise<{ ok: true; params: LutAdjustmentParams } | Extract<CubeLutParseResult, { ok: false }>> {
  const parsed = parseCubeLut(rawText);
  if (!parsed.ok) return parsed;
  const lut = parsed.lut;
  const title = (lut.title || fallbackTitle).slice(0, 120);
  const packed = packCubeLutBinary(lut);
  const hash = await layerAttachments.put(packed);
  provideLutData(hash, { ...lut, title });
  return { ok: true, params: { hash, size: lut.size, title, strength: 100 } };
}

/** Loads a LUT attachment into the shared runtime registry. Returns false if unavailable within `ms`. */
export async function loadLayerLut(hash: string, title = '', ms = Infinity): Promise<boolean> {
  if (!hash) return false;
  if (hasLutData(hash)) return true;
  const key = `${hash}|${ms}`;
  let job = loading.get(key);
  if (!job) {
    job = layerAttachments.waitFor(hash, ms).then((bytes) => {
      const lut = bytes ? unpackCubeLutBinary(bytes, title) : null;
      if (lut && !hasLutData(hash)) provideLutData(hash, lut);
      return Boolean(lut);
    }).finally(() => loading.delete(key));
    loading.set(key, job);
  }
  return job;
}

/** Preloads all `.cube` LUT attachments referenced by the given layers (before merge/export). */
export async function readyLayerLuts(layers: readonly Pick<LayerModel, 'meta'>[], ms?: number): Promise<void> {
  const jobs: Promise<boolean>[] = [];
  for (const layer of layers) {
    const adj = layer.meta?.adjustment as { kind?: unknown; params?: Partial<LutAdjustmentParams> } | undefined;
    if (adj?.kind === 'lut' && typeof adj.params?.hash === 'string' && adj.params.hash) {
      jobs.push(loadLayerLut(adj.params.hash, adj.params.title ?? '', ms));
    }
  }
  if (jobs.length) await Promise.all(jobs);
}
