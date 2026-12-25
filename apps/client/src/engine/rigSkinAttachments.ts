/**
 * Client-side cache & builders for A3.2 Skeleton Skinning binary attachments (`LSKN`).
 * Uses `layerAttachments` so skinning meshes and painted weights persist in `.lumina` files
 * and sync cleanly across server & P2P rooms.
 */
import {
  type RigBone,
  type RigSkinAttachmentData,
  SKIN_INFLUENCES_PER_VERTEX,
  computeAutoSkinWeights,
  computeBoundsSignatureFromAlpha,
  packRigSkinAttachment,
  unpackRigSkinAttachment,
} from '@atelier/shared';
import { layerAttachments } from '../services/layerAttachments';
import { buildPuppetMeshFromAlpha } from './PuppetWarpEngine';

const cache = new Map<string, RigSkinAttachmentData>();
const inflight = new Map<string, Promise<RigSkinAttachmentData | null>>();
const MAX_CACHE_ENTRIES = 64;

function remember(hash: string, data: RigSkinAttachmentData): void {
  cache.delete(hash);
  cache.set(hash, data);
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function getCachedRigSkin(hash: string | null | undefined): RigSkinAttachmentData | null {
  if (!hash) return null;
  return cache.get(hash) ?? null;
}

export async function loadRigSkin(hash: string, waitMs = 4000): Promise<RigSkinAttachmentData | null> {
  if (!hash) return null;
  const hit = cache.get(hash);
  if (hit) return hit;
  const pending = inflight.get(hash);
  if (pending) return pending;

  const job = layerAttachments
    .waitFor(hash, waitMs)
    .then((bytes) => {
      const unpacked = unpackRigSkinAttachment(bytes);
      if (unpacked) remember(hash, unpacked);
      return unpacked;
    })
    .catch(() => null)
    .finally(() => {
      inflight.delete(hash);
    });
  inflight.set(hash, job);
  return job;
}

export async function storeRigSkin(data: RigSkinAttachmentData): Promise<string> {
  const bytes = packRigSkinAttachment(data);
  const hash = await layerAttachments.put(bytes);
  remember(hash, data);
  return hash;
}

/**
 * Generates a skinning mesh + automatic Gaussian/Laplacian bone weights from a layer's RGBA pixels.
 */
export async function buildAndStoreRigSkin(opts: {
  rgba: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
  bones: ReadonlyArray<RigBone>;
  density?: 'coarse' | 'normal' | 'dense';
}): Promise<{ skinHash: string; data: RigSkinAttachmentData }> {
  const { rgba, width, height, bones, density = 'normal' } = opts;
  const cw = Math.max(1, width);
  const ch = Math.max(1, height);
  const pm = buildPuppetMeshFromAlpha(rgba, cw, ch, { density });
  const uvs = new Float32Array(pm.vertexCount * 2);
  for (let i = 0; i < pm.vertexCount; i++) {
    uvs[i * 2] = pm.vertices[i * 2] / cw;
    uvs[i * 2 + 1] = pm.vertices[i * 2 + 1] / ch;
  }
  const auto = computeAutoSkinWeights(pm.vertices, pm.triangles, bones);
  const data: RigSkinAttachmentData = {
    vertexCount: pm.vertexCount,
    triangleCount: pm.triangleCount,
    boneIds: auto.boneIds,
    restPositions: pm.vertices,
    uvs,
    indices: pm.triangles,
    boneIndices: auto.boneIndices,
    boneWeights: auto.boneWeights,
  };
  const skinHash = await storeRigSkin(data);
  return { skinHash, data };
}

/**
 * Recomputes automatic bone weights on an existing skinning mesh topology.
 */
export async function recomputeAndStoreRigSkinWeights(
  prev: RigSkinAttachmentData,
  bones: ReadonlyArray<RigBone>
): Promise<{ skinHash: string; data: RigSkinAttachmentData }> {
  const auto = computeAutoSkinWeights(prev.restPositions, prev.indices, bones);
  const data: RigSkinAttachmentData = {
    ...prev,
    boneIds: auto.boneIds,
    boneIndices: auto.boneIndices,
    boneWeights: auto.boneWeights,
  };
  const skinHash = await storeRigSkin(data);
  return { skinHash, data };
}

/**
 * Paints bone weight onto a `RigSkinAttachmentData` in place (returns a cloned object).
 * Used by the interactive weight brush in `SkeletonRigOverlay`.
 */
export function paintRigSkinWeight(
  skin: RigSkinAttachmentData,
  boneId: string,
  cx: number,
  cy: number,
  radius: number,
  strength: number,
  mode: 'add' | 'sub' | 'smooth'
): RigSkinAttachmentData {
  const bSlot = skin.boneIds.indexOf(boneId);
  if (bSlot < 0 || radius <= 0 || strength <= 0) return skin;

  const nextIndices = new Uint16Array(skin.boneIndices);
  const nextWeights = new Float32Array(skin.boneWeights);
  const rSq = radius * radius;
  const vCount = skin.vertexCount;
  const k = SKIN_INFLUENCES_PER_VERTEX;

  const getWeight = (v: number, slot: number): number => {
    const base = v * k;
    for (let i = 0; i < k; i++) {
      if (nextIndices[base + i] === slot && nextWeights[base + i] > 0) return nextWeights[base + i];
    }
    return 0;
  };

  const setWeight = (v: number, slot: number, targetW: number): void => {
    const base = v * k;
    const clamped = Math.max(0, Math.min(1, targetW));
    let found = -1;
    let minSlot = 0;
    let minW = Infinity;
    for (let i = 0; i < k; i++) {
      if (nextIndices[base + i] === slot) {
        found = i;
        break;
      }
      if (nextWeights[base + i] < minW) {
        minW = nextWeights[base + i];
        minSlot = i;
      }
    }
    if (found < 0) found = minSlot;
    const othersOld = Math.max(0, 1 - nextWeights[base + found]);
    nextIndices[base + found] = slot;
    nextWeights[base + found] = clamped;
    const remain = 1 - clamped;
    if (othersOld > 1e-5) {
      const scale = remain / othersOld;
      for (let i = 0; i < k; i++) {
        if (i !== found) nextWeights[base + i] *= scale;
      }
    } else if (remain > 1e-5) {
      // Distribute residual to remaining slots equally when pulling weight down from 1.0
      const share = remain / Math.max(1, k - 1);
      for (let i = 0; i < k; i++) {
        if (i !== found) nextWeights[base + i] = share;
      }
    }
  };

  for (let v = 0; v < vCount; v++) {
    const vx = skin.restPositions[v * 2];
    const vy = skin.restPositions[v * 2 + 1];
    const dSq = (vx - cx) * (vx - cx) + (vy - cy) * (vy - cy);
    if (dSq > rSq) continue;
    const falloff = 1 - Math.sqrt(dSq) / radius;
    const delta = falloff * Math.min(1, strength) * 0.45;
    const cur = getWeight(v, bSlot);
    if (mode === 'add') {
      setWeight(v, bSlot, cur + delta);
    } else if (mode === 'sub') {
      setWeight(v, bSlot, cur - delta);
    } else {
      // Local radial average smoothing
      let sum = 0;
      let count = 0;
      for (let u = 0; u < vCount; u++) {
        const ux = skin.restPositions[u * 2];
        const uy = skin.restPositions[u * 2 + 1];
        if ((ux - vx) * (ux - vx) + (uy - vy) * (uy - vy) <= rSq * 0.5) {
          sum += getWeight(u, bSlot);
          count++;
        }
      }
      if (count > 0) {
        const avg = sum / count;
        setWeight(v, bSlot, cur + (avg - cur) * Math.min(1, falloff * strength));
      }
    }
  }

  return {
    ...skin,
    boneIndices: nextIndices,
    boneWeights: nextWeights,
  };
}

export function getRigSkinWeightForBone(skin: RigSkinAttachmentData, vertexIdx: number, boneId: string): number {
  const bSlot = skin.boneIds.indexOf(boneId);
  if (bSlot < 0 || vertexIdx < 0 || vertexIdx >= skin.vertexCount) return 0;
  const base = vertexIdx * SKIN_INFLUENCES_PER_VERTEX;
  for (let i = 0; i < SKIN_INFLUENCES_PER_VERTEX; i++) {
    if (skin.boneIndices[base + i] === bSlot) return skin.boneWeights[base + i];
  }
  return 0;
}

export function estimateBoundsFromRgba(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number) {
  return computeBoundsSignatureFromAlpha(rgba, width, height).bounds;
}
