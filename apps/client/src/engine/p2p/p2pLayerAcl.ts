import type { LayerModel } from '@atelier/shared';
import { LOCAL_ARTIST_USER_ID } from '../../utils/roomJoinGuard';
import type { P2PUpdateLayerRequest } from './p2pStarProtocol';

/**
 * M0 P2P layer ownership (the host checks every request; members check before a stroke starts).
 * Mirrors the server rooms: a locked layer takes no edits, and a layer someone claimed (not public,
 * with an owner) only takes edits from that owner. Masks follow the layer they belong to.
 */
export type P2PLayerDenyReason = 'missing' | 'locked' | 'owned' | 'not_allowed' | 'bad_target';
export type P2PLayerAclAction = 'claim' | 'release' | 'transfer' | 'lock' | 'unlock';
export type P2PLayerCheck = { ok: true } | { ok: false; reason: P2PLayerDenyReason };

const deny = (reason: P2PLayerDenyReason): P2PLayerCheck => ({ ok: false, reason });

/** The layer whose permissions apply (a mask uses its parent's) */
export function aclSubject(layers: LayerModel[], layer: LayerModel): LayerModel {
  if (layer.layerType !== 'mask' || !layer.parentId) return layer;
  return layers.find((l) => l.id === layer.parentId) ?? layer;
}

export function ownedByOther(layer: LayerModel, userId: string): boolean {
  return !layer.isPublic && Boolean(layer.ownerId) && layer.ownerId !== userId;
}

/** Did `userId` make this layer? The host also made what was on the canvas before the room opened */
export const madeInRoomBy = (layer: Pick<LayerModel, 'ownerId'>, userId: string, isHost: boolean): boolean =>
  layer.ownerId === userId || (isHost && (!layer.ownerId || layer.ownerId === LOCAL_ARTIST_USER_ID));

/** May `userId` put layers into this folder? In a direct room what nobody claimed is everyone's */
export const mayUseP2PFolder = (folder: LayerModel, userId: string): boolean => !folder.isLocked && !ownedByOther(folder, userId);

/** May `userId` paint tiles on this layer? */
export function canP2PPaintLayer(layers: LayerModel[], layerId: string, userId: string): P2PLayerCheck {
  const layer = layers.find((l) => l.id === layerId);
  if (!layer) return deny('missing');
  const subject = aclSubject(layers, layer);
  if (layer.isLocked || subject.isLocked) return deny('locked');
  if (ownedByOther(subject, userId)) return deny('owned');
  return { ok: true };
}

const ALWAYS_ON_LOCKED = new Set(['isVisible']);

/** May `userId` apply this property patch? (Lock / ownership changes go through the ACL request.) */
export function canP2PUpdateLayer(layers: LayerModel[], request: P2PUpdateLayerRequest, userId: string, isHost: boolean): P2PLayerCheck {
  const layer = layers.find((l) => l.id === request.layerId);
  if (!layer) return deny('missing');
  const subject = aclSubject(layers, layer);
  if (ownedByOther(subject, userId) && !isHost) return deny('owned');
  const keys = Object.keys(request.patch ?? {});
  if (layer.isLocked && keys.some((k) => k !== 'isLocked' && !ALWAYS_ON_LOCKED.has(k))) return deny('locked');
  if ('isLocked' in (request.patch ?? {}) && !isHost && layer.ownerId && layer.ownerId !== userId) return deny('not_allowed');
  return { ok: true };
}

export function canP2PDeleteLayer(layers: LayerModel[], layerId: string, userId: string, isHost: boolean): P2PLayerCheck {
  const layer = layers.find((l) => l.id === layerId);
  if (!layer) return deny('missing');
  if (layer.isLocked) return deny('locked');
  if (ownedByOther(aclSubject(layers, layer), userId) && !isHost) return deny('owned');
  // Deleting a folder deletes what is inside: every child must be deletable too
  const children = layers.filter((l) => l.parentId === layerId);
  for (const child of children) {
    const sub = canP2PDeleteLayer(layers, child.id, userId, isHost);
    if (!sub.ok && sub.reason !== 'missing') return sub;
  }
  return { ok: true };
}

/**
 * claim: take a public / unowned layer (the host may take any layer: force takeover)
 * release: give it back to everyone (owner or host)
 * transfer: hand it to another member (owner or host)
 * lock / unlock: owner, anyone on a public layer, or the host
 */
export function resolveP2PLayerAcl(
  layer: LayerModel | undefined,
  action: P2PLayerAclAction,
  actor: { userId: string; isHost: boolean },
  options: { targetUserId?: string; memberUserIds?: string[] } = {},
): { ok: true; patch: Partial<Pick<LayerModel, 'ownerId' | 'isPublic' | 'isLocked'>> } | { ok: false; reason: P2PLayerDenyReason } {
  if (!layer) return { ok: false, reason: 'missing' };
  const isOwner = layer.ownerId === actor.userId;
  const othersLayer = ownedByOther(layer, actor.userId);
  switch (action) {
    case 'claim':
      if (othersLayer && !actor.isHost) return { ok: false, reason: 'owned' };
      return { ok: true, patch: { ownerId: actor.userId, isPublic: false } };
    case 'release':
      if (layer.ownerId && !isOwner && !actor.isHost) return { ok: false, reason: 'not_allowed' };
      return { ok: true, patch: { ownerId: null, isPublic: true } };
    case 'transfer': {
      const target = options.targetUserId;
      if (!target || (options.memberUserIds && !options.memberUserIds.includes(target))) return { ok: false, reason: 'bad_target' };
      if (layer.ownerId && !isOwner && !actor.isHost) return { ok: false, reason: 'not_allowed' };
      return { ok: true, patch: { ownerId: target, isPublic: false } };
    }
    case 'lock':
    case 'unlock':
      if (othersLayer && !actor.isHost) return { ok: false, reason: 'owned' };
      return { ok: true, patch: { isLocked: action === 'lock' } };
    default:
      return { ok: false, reason: 'not_allowed' };
  }
}
