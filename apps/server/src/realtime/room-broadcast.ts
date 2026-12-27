import { Server as SocketIOServer } from 'socket.io';
import {
  calculatePainterLevel,
  CanvasModel,
  FollowStatePacket,
  LayerModel,
  OpBroadcastPacket,
  RoomMemberInfo,
  RoomStatePacket,
} from '@atelier/shared';
import { getCanvasById } from '../services/canvas.service';
import { getLayersByCanvasId } from '../services/layer.service';
import { listCanvasRoster } from '../services/presence.service';

export interface RoomBroadcastState {
  roomMembers: Map<string, Map<string, RoomMemberInfo>>;
  roomFollowTargets: Map<string, Map<string, string>>;
  userStrokes: Map<string, number>;
  canvasTotalStrokes: Map<string, number>;
}

export function buildCanvasFollowersByTarget(
  roomFollowTargets: Map<string, Map<string, string>>,
  roomMembers: Map<string, Map<string, RoomMemberInfo>>,
  canvasId: string,
): Record<string, string[]> {
  const followMap = roomFollowTargets.get(canvasId);
  const membersMap = roomMembers.get(canvasId);
  const result: Record<string, string[]> = {};
  if (!followMap || !membersMap) return result;
  const sets = new Map<string, Set<string>>();
  for (const [followerSockId, targetUserId] of followMap.entries()) {
    const follower = membersMap.get(followerSockId);
    if (!follower || follower.userId === targetUserId) continue;
    let set = sets.get(targetUserId);
    if (!set) {
      set = new Set<string>();
      sets.set(targetUserId, set);
    }
    set.add(follower.userId);
  }
  for (const [targetUserId, set] of sets.entries()) {
    if (set.size > 0) result[targetUserId] = Array.from(set);
  }
  return result;
}

export function broadcastCanvasFollowState(
  io: SocketIOServer,
  roomFollowTargets: Map<string, Map<string, string>>,
  roomMembers: Map<string, Map<string, RoomMemberInfo>>,
  canvasId: string,
): void {
  const followersByTarget = buildCanvasFollowersByTarget(roomFollowTargets, roomMembers, canvasId);
  const followMap = roomFollowTargets.get(canvasId);
  const membersMap = roomMembers.get(canvasId);
  if (membersMap) {
    for (const member of membersMap.values()) {
      member.followingUserId = followMap?.get(member.socketId) ?? null;
      member.followerCount = followersByTarget[member.userId]?.length ?? 0;
    }
  }
  const packet: FollowStatePacket = { canvasId, followersByTarget };
  io.to(`canvas_${canvasId}`).emit('follow_state', packet);
}

export function broadcastCanvasRoomState(
  io: SocketIOServer,
  state: RoomBroadcastState,
  canvasId: string,
): void {
  const membersMap = state.roomMembers.get(canvasId);
  const followMap = state.roomFollowTargets.get(canvasId);
  const followersByTarget = buildCanvasFollowersByTarget(
    state.roomFollowTargets,
    state.roomMembers,
    canvasId,
  );
  const members = Array.from(membersMap?.values() ?? [], (member) => {
    const strokeCount = state.userStrokes.get(member.userId) ?? 0;
    return {
      ...member,
      strokeCount,
      level: calculatePainterLevel(strokeCount).level,
      followingUserId: followMap?.get(member.socketId) ?? null,
      followerCount: followersByTarget[member.userId]?.length ?? 0,
    };
  });
  const canvas = getCanvasById(canvasId);
  const onlineIds = new Set(members.map((m) => m.userId));
  let offlineMembers: RoomStatePacket['offlineMembers'] = [];
  try {
    const publicRoom = canvas?.accessMode === 'invite' && !canvas.roomPassHash;
    offlineMembers = listCanvasRoster(canvasId, publicRoom).filter((m) => !onlineIds.has(m.userId));
  } catch (err) {
    console.error('[Presence] Failed to list canvas members:', err);
  }

  const roomState: RoomStatePacket & { totalCanvasStrokes: number } = {
    type: 'ROOM_STATE',
    canvasId,
    latestSeq: canvas ? canvas.latestSeq : 0,
    members,
    offlineMembers,
    mergesTiles: true,
    totalCanvasStrokes: state.canvasTotalStrokes.get(canvasId) || 0,
  };

  io.to(`canvas_${canvasId}`).emit('room_state', roomState);
}

/**
 * Pushes the full layer stack to a room after a REST or import mutation so every client stays aligned.
 */
export function broadcastCanvasLayersSync(io: SocketIOServer, canvasId: string): void {
  io.to(`canvas_${canvasId}`).emit('layers_sync', {
    canvasId,
    layers: getLayersByCanvasId(canvasId),
  });
}

export function broadcastCanvasLayerUpdated(
  io: SocketIOServer,
  layer: LayerModel,
  action: 'create' | 'update',
  byUser: string,
): void {
  io.to(`canvas_${layer.canvasId}`).emit('layer_updated', {
    canvasId: layer.canvasId,
    layer,
    action,
    byUser,
  });
}

export function broadcastCanvasCreatedEvent(
  io: SocketIOServer,
  canvas: CanvasModel,
  byUser: string,
): void {
  io.emit('canvas_created', { canvas, byUser });
}

export function broadcastCanvasUpdatedEvent(
  io: SocketIOServer,
  canvas: Pick<CanvasModel, 'id' | 'title' | 'bgColor' | 'accessMode' | 'updatedAt' |
      'visibility' | 'tags' | 'maxMembers' | 'defaultGuestRole' | 'requireApproval'>,
  byUser: string,
  includeRoomSettings = false,
): void {
  io.emit('canvas_updated', {
    canvasId: canvas.id,
    title: canvas.title,
    bgColor: canvas.bgColor,
    accessMode: canvas.accessMode,
    ...(includeRoomSettings ? {
      visibility: canvas.visibility,
      tags: canvas.tags,
      maxMembers: canvas.maxMembers,
      defaultGuestRole: canvas.defaultGuestRole,
      requireApproval: canvas.requireApproval,
    } : {}),
    updatedAt: canvas.updatedAt,
    byUser,
  });
}

export function broadcastCanvasResizedEvent(
  io: SocketIOServer,
  canvasId: string,
  width: number,
  height: number,
  shifted = false,
  offset: { x: number; y: number } = { x: 0, y: 0 },
): void {
  io.to(`canvas_${canvasId}`).emit(
    'canvas_resized',
    { canvasId, width, height, ...(shifted ? { shifted: true } : {}), ...(offset.x || offset.y ? { offsetX: offset.x, offsetY: offset.y } : {}) },
  );
}

export function emitCanvasOpBroadcast(io: SocketIOServer, packet: OpBroadcastPacket): void {
  io.to(`canvas_${packet.canvasId}`).emit('op_broadcast', packet);
}
