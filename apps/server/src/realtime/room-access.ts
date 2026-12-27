import { Server as SocketIOServer, Socket } from 'socket.io';
import { FastifyInstance } from 'fastify';
import {
  CanvasModel,
  CanvasRole,
  RoomCollabActorRole,
  RoomMemberInfo,
  UserPayload,
} from '@atelier/shared';
import {
  checkRoomAdmission,
  isUserBannedFromCanvas,
  getCanvasById,
  getCanvasMembership,
  hasCanvasGroupAccess,
  joinCanvas,
} from '../services/canvas.service';
import { findUserById, verifyPassword } from '../services/auth.service';

export type RoomMembersMap = Map<string, Map<string, RoomMemberInfo>>;

export type JoinRoomAuthResult =
  | {
      ok: true;
      canvas: CanvasModel;
      membership: ReturnType<typeof getCanvasMembership>;
      groupAccess: boolean;
    }
  | {
      ok: false;
      error: { canvasId?: string; code: string; message: string };
    };

/**
 * Installs Socket.IO JWT authentication middleware with guest fallback.
 */
export function setupRoomAuthMiddleware(io: SocketIOServer, server: FastifyInstance): void {
  io.use(async (socket, next) => {
    try {
      const token =
        socket.handshake.auth?.token ||
        socket.handshake.headers?.authorization?.replace('Bearer ', '') ||
        socket.handshake.query?.token;

      if (token && typeof token === 'string') {
        try {
          const decoded = server.jwt.verify<UserPayload>(token);
          const user = findUserById(decoded.id);
          if (user && user.isActive) {
            socket.data.user = {
              id: user.id,
              username: user.username,
              displayName: user.displayName,
              serverRole: user.serverRole,
              avatarUrl: user.avatarUrl,
            };
            socket.data.isGuest = false;
            return next();
          }
        } catch (jwtErr) {
          console.warn(
            `[Socket.io] JWT verification failed for socket ${socket.id}:`,
            (jwtErr as Error).message,
          );
        }
      }

      const guestNick = socket.handshake.auth?.displayName || `訪客 ${socket.id.slice(0, 4)}`;
      socket.data.user = {
        id: `guest_${socket.id}`,
        username: `guest_${socket.id.slice(0, 5)}`,
        displayName: guestNick,
        serverRole: 'member',
        avatarUrl: null,
      };
      socket.data.isGuest = true;
      next();
    } catch (err) {
      next(err as Error);
    }
  });
}

/**
 * Verifies canvas existence, whitelist membership, room password lock, and group auto-join.
 * Preserves synchronous fast-path when no password verification or async group auto-join is needed
 * so immediate back-to-back socket events after `join_canvas` observe membership without a microtask race.
 */
export function authorizeCanvasRoomJoin(params: {
  canvasId: string;
  user: UserPayload;
  isGuest: boolean;
  password?: string;
  currentOnlineUserIds?: Set<string>;
  approvedUserIds?: Set<string>;
  refreshOnline?: () => Set<string>;
}): JoinRoomAuthResult | Promise<JoinRoomAuthResult> {
  const { canvasId, user, isGuest, password } = params;
  const canvas = typeof canvasId === 'string' ? getCanvasById(canvasId) : null;
  if (!canvas) {
    return {
      ok: false,
      error: { code: 'CANVAS_NOT_FOUND', message: '畫布不存在' },
    };
  }

  const privileged = user.id === canvas.ownerId || user.serverRole === 'admin';
  if (!privileged && isUserBannedFromCanvas(canvas, user.id)) {
    return { ok: false, error: { canvasId, code: 'ROOM_BANNED', message: '您已被此房間封鎖，無法進入' } };
  }
  const membership = !isGuest ? getCanvasMembership(canvasId, user.id) : null;
  const groupAccess = !isGuest && hasCanvasGroupAccess(canvas.group?.id, user.id);

  if (
    canvas.accessMode === 'whitelist' &&
    !membership &&
    user.id !== canvas.ownerId &&
    user.serverRole !== 'admin'
  ) {
    return {
      ok: false,
      error: { canvasId, code: 'WHITELIST_REQUIRED', message: '此畫布僅限白名單成員進入' },
    };
  }

  const admit = (): JoinRoomAuthResult | Promise<JoinRoomAuthResult> => {
    const denied = !privileged && checkRoomAdmission(canvas, user.id,
      params.refreshOnline?.() ?? params.currentOnlineUserIds, params.approvedUserIds);
    if (denied) return { ok: false, error: { canvasId, code: denied.code, message: denied.message } };
    if (groupAccess && !membership) {
      return joinCanvas(canvasId, user.id).then(member => ({ ok: true, canvas, membership: member, groupAccess }));
    }
    return { ok: true, canvas, membership, groupAccess };
  };

  if (
    canvas.roomPassHash &&
    !membership &&
    !groupAccess &&
    user.id !== canvas.ownerId &&
    user.serverRole !== 'admin'
  ) {
    if (typeof password !== 'string' || !password) {
      return {
        ok: false,
        error: {
          canvasId,
          code: 'PASSWORD_REQUIRED',
          message: '此畫布已設有房間密碼，請輸入密碼進入',
        },
      };
    }
    return verifyPassword(password, canvas.roomPassHash).then((valid) => {
      if (!valid) {
        return {
          ok: false,
          error: { canvasId, code: 'PASSWORD_INVALID', message: '畫布房間密碼錯誤' },
        };
      }
      const latest = getCanvasById(canvasId);
      if (!latest || latest.updatedAt !== canvas.updatedAt || latest.roomPassHash !== canvas.roomPassHash ||
          isUserBannedFromCanvas(latest, user.id)) return authorizeCanvasRoomJoin(params);
      return admit();
    });
  }

  return admit();
}

export function isUserCanvasAdmin(canvasId: string, user: UserPayload): boolean {
  if (user.serverRole === 'admin') return true;
  const canvas = getCanvasById(canvasId);
  if (canvas && canvas.ownerId === user.id) return true;
  const membership = getCanvasMembership(canvasId, user.id);
  return Boolean(membership && (membership.role === 'owner' || membership.role === 'admin'));
}

export function isSocketCanvasReadOnly(socket: Socket, canvasId: string): boolean {
  if (socket.data.isGuest) return true;
  const user = socket.data.user as UserPayload | undefined;
  if (!user || user.serverRole === 'guest') return true;
  if (user.serverRole === 'admin') return false;
  const membership = getCanvasMembership(canvasId, user.id);
  return membership?.role === 'viewer';
}

export function resolveCollabActorRole(canvasId: string, socket: Socket): RoomCollabActorRole {
  const user = socket.data.user as UserPayload | undefined;
  const isGuest = Boolean(socket.data.isGuest);
  if (!user || isGuest) {
    return { serverRole: 'guest', isGuest: true };
  }
  const canvas = getCanvasById(canvasId);
  const membership = getCanvasMembership(canvasId, user.id);
  const isOwner = Boolean(canvas && canvas.ownerId === user.id);
  return {
    serverRole: user.serverRole,
    canvasRole: membership?.role ?? (isOwner ? 'owner' : undefined),
    isCanvasOwner: isOwner,
    isGuest: false,
  };
}

export function syncRoomMemberRole(
  io: SocketIOServer,
  roomMembers: RoomMembersMap,
  canvasId: string,
  userId: string,
  role: CanvasRole,
): void {
  const membersMap = roomMembers.get(canvasId);
  if (!membersMap) return;
  for (const [socketId, member] of membersMap.entries()) {
    if (member.userId === userId) {
      member.canvasRole = role;
      const sock = io.sockets.sockets.get(socketId);
      if (sock) {
        sock.data.previewAcl = undefined;
      }
    }
  }
}

export function enforceCanvasRoomAccess(
  io: SocketIOServer,
  roomMembers: RoomMembersMap,
  canvas: CanvasModel,
): boolean {
  const membersMap = roomMembers.get(canvas.id);
  if (!membersMap) return false;
  const roomName = `canvas_${canvas.id}`;
  const isWhitelist = canvas.accessMode === 'whitelist';
  const hasPasswordLock = Boolean(canvas.roomPassHash) || canvas.accessMode === 'password';
  if (!isWhitelist && !hasPasswordLock) return false;

  let changed = false;
  for (const [socketId, info] of Array.from(membersMap.entries())) {
    if (info.userId === canvas.ownerId || info.serverRole === 'admin') continue;
    const membership = !info.isGuest ? getCanvasMembership(canvas.id, info.userId) : null;
    const groupAccess = !info.isGuest && !isWhitelist && hasCanvasGroupAccess(canvas.group?.id, info.userId);
    if (membership || groupAccess) continue;

    const sock = io.sockets.sockets.get(socketId);
    if (sock) {
      sock.leave(roomName);
      const joined = sock.data.joinedCanvases as Set<string> | undefined;
      joined?.delete(canvas.id);
      sock.emit('error', {
        canvasId: canvas.id,
        code: isWhitelist ? 'WHITELIST_REQUIRED' : 'PASSWORD_REQUIRED',
        message: isWhitelist
          ? '此畫布已改為僅限白名單成員進入'
          : '此畫布已設為密碼保護，請輸入房間密碼',
      });
    }
    membersMap.delete(socketId);
    changed = true;
  }
  return changed;
}

export function evictUserFromCanvasRoom(
  io: SocketIOServer,
  roomMembers: RoomMembersMap,
  canvasId: string,
  targetUserId: string,
  code: string,
  message: string,
): boolean {
  const membersMap = roomMembers.get(canvasId);
  if (!membersMap) return false;
  const roomName = `canvas_${canvasId}`;
  let changed = false;
  for (const [socketId, info] of Array.from(membersMap.entries())) {
    if (info.userId !== targetUserId) continue;
    const sock = io.sockets.sockets.get(socketId);
    if (sock) {
      sock.leave(roomName);
      const joined = sock.data.joinedCanvases as Set<string> | undefined;
      joined?.delete(canvasId);
      sock.emit('error', { canvasId, code, message });
    }
    membersMap.delete(socketId);
    changed = true;
  }
  return changed;
}
