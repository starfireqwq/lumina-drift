import { Server as SocketIOServer, Socket } from 'socket.io';
import * as socketParser from 'socket.io-parser';
import { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import {
  addRoomSwatch,
  ADJUSTMENT_PIXEL_WRITE_ERROR,
  applyRoomPollVote,
  applyRoomTimerAction,
  tileSocketParser,
  AtelierPacket,
  calculatePainterLevel,
  canEditRoomCollab,
  canManageRoomCollab,
  canUserPerformLayerAction,
  normalizeRoom3DMessage,
  type Room3DAnswer,
  ROOM_SCENE3D_MAX_CHARS,
  CanvasGridConfig,
  CanvasModel,
  CanvasRole,
  CanvasSticker,
  claimGridSlot,
  closeRoomPoll,
  ConcurrentTileMerger,
  createRoomPoll,
  CursorPacket,
  decodePacket,
  DRAW_OP_TYPES,
  DRAW_TIME_MAX_GAP_MS,
  encodePacket,
  FollowStatePacket,
  isPixelOrVectorOp,
  LayerAction,
  LayerModel,
  MAX_ROOM_REFERENCE_ITEMS,
  MemberPresence,
  MemberToolUpdatePacket,
  MemberViewportPacket,
  normalizeGridConfig,
  normalizeReferenceItem,
  OpBroadcastPacket,
  OpCommitPacket,
  OpRejectedPacket,
  PresenceUpdatePacket,
  PreviewDabPacket,
  releaseGridSlot,
  removeRoomSwatch,
  resolveRoomPollState,
  resolveRoomTimerState,
  RoomCollabActorRole,
  RoomCollabStateSnapshot,
  RoomMemberInfo,
  RoomKnockRequest,
  RoomPollClosePayload,
  RoomPollCreatePayload,
  RoomPollState,
  RoomPollVotePayload,
  RoomReferenceItem,
  RoomStatePacket,
  RoomTimerState,
  RoomTimerUpdatePayload,
  sanitizeViewportCamera,
  type CanvasMode,
  INFINITE_TILE_COORD_LIMIT,
  isValidTileCoord,
  TileBase,
  TileData,
  TilePatchPacket,
  unpackTileBase,
  UserPayload,
  ViewportCameraState,
  normalizeChatAttachment,
  normalizeLaserPointerPacket,
  CHAT_ATTACHMENT_MAX_BYTES,
  CHAT_TEXT_MAX,
} from '@atelier/shared';
import { answerRoom3D, readRoomScene3D, saveRoomScene3D } from '../services/room-3d.service';
import {
  ensureMemberPersonalLayer, getCanvasById, getCanvasMembership, incrementCanvasSeq,
  isUserBannedFromCanvas, updateCanvasMemberRole,
} from '../services/canvas.service';
import {
  claimLayer,
  getAclLayer,
  getLayerById,
  getLayerPermissionForUser,
  getLayersByCanvasId,
  releaseLayer,
  reorderLayer,
  reorderLayersList,
  transferLayer,
} from '../services/layer.service';
import { db, sqlite } from '../db';
import { canvasOps } from '../db/schema';
import { corsOptionsForOrigin, type CorsAllowlist } from '../utils/cors';
import { SlidingWindowRateLimiter, TokenBucketRateLimiter } from '../utils/rate-limiter';
import { createCheckpointInBackground } from '../services/snapshot.service';
import { listCanvasRoster, addMemberDrawTime, getMemberDrawTime, loadStrokeTotals, touchMembersLastSeen } from '../services/presence.service';
import {
  getCanvasCollabState,
  saveCanvasGridConfig,
  saveCanvasReferenceBoard,
  saveCanvasRoomSwatches,
} from '../services/collab-room.service';
import {
  authorizeCanvasRoomJoin,
  enforceCanvasRoomAccess,
  evictUserFromCanvasRoom,
  isSocketCanvasReadOnly,
  isUserCanvasAdmin,
  resolveCollabActorRole,
  setupRoomAuthMiddleware,
  syncRoomMemberRole,
} from './room-access';
import {
  broadcastCanvasCreatedEvent,
  broadcastCanvasFollowState,
  broadcastCanvasLayersSync,
  broadcastCanvasLayerUpdated,
  broadcastCanvasResizedEvent,
  broadcastCanvasRoomState,
  broadcastCanvasUpdatedEvent,
  buildCanvasFollowersByTarget,
  emitCanvasOpBroadcast,
} from './room-broadcast';

/** Connected members' last-seen time is refreshed this often, so a crashed server loses at most this much */
const LAST_SEEN_REFRESH_MS = 60_000;

const PALETTE = [
  '#FF5722',
  '#4CAF50',
  '#2196F3',
  '#9C27B0',
  '#FF9800',
  '#00BCD4',
  '#E91E63',
  '#3F51B5',
  '#009688',
  '#795548',
];

/** A busy receiver's previews are gathered this long, then sent as one message */
const PREVIEW_COALESCE_MS = 16;
/** Packets still unsent on a receiver's link above which its previews slow down further (ops are never held) */
const PREVIEW_BACKLOG_LIMIT = 24;
const PREVIEW_CONGESTED_MS = 80;
/** Per stroke, the most preview dabs held for a congested receiver (the newest are kept) */
const PREVIEW_MAX_HELD_DABS = 600;

const LAYER_MANAGE_EVENTS = new Set([
  'release_layer',
  'claim_layer',
  'transfer_layer',
  'reorder_layer',
  'reorder_layers',
]);

const MAX_BINARY_PACKET_BYTES = 32 * 1024 * 1024;
const MAX_GUEST_BINARY_PACKET_BYTES = 256 * 1024;
/** Anonymous guests may share smaller layer pictures than signed-in painters */
const MAX_GUEST_CHAT_ATTACHMENT_BYTES = 256 * 1024;

function normalizeScene3DUpdate(data: unknown): { canvasId: string; scene: Record<string, unknown> } | null {
  if (!data || typeof data !== 'object') return null;
  const { canvasId, scene } = data as { canvasId?: unknown; scene?: unknown };
  if (typeof canvasId !== 'string' || !canvasId || canvasId.length > 128) return null;
  if (!scene || typeof scene !== 'object' || Array.isArray(scene)) return null;
  const objects = (scene as { objects?: unknown }).objects;
  if (!Array.isArray(objects) || objects.length > 200) return null;
  try {
    if (JSON.stringify(scene).length > ROOM_SCENE3D_MAX_CHARS) return null;
  } catch {
    return null;
  }
  return { canvasId, scene: scene as Record<string, unknown> };
}

export class RealtimeRoomManager {
  private io: SocketIOServer;
  private socketLimits = new Map<string, {
    binary: TokenBucketRateLimiter;
    join: SlidingWindowRateLimiter;
    collabAction: SlidingWindowRateLimiter;
    chatAttachment: SlidingWindowRateLimiter;
    laser: TokenBucketRateLimiter;
    scene3d: TokenBucketRateLimiter;
    room3d: TokenBucketRateLimiter;
    nextBinaryWarningAt: number;
  }>();
  // canvasId -> Map<socketId, RoomMemberInfo>
  private pendingKnocks = new Map<string, Map<string, RoomKnockRequest>>();
  private knockSockets = new Map<RoomKnockRequest, Set<string>>();
  private approvedKnockUsers = new Map<string, Set<string>>();
  private readonly highDepthRooms = new Set<string>();
  private roomMembers = new Map<string, Map<string, RoomMemberInfo>>();
  // canvasId -> the room's shared 3D reference scene (objects, camera, light; never model files)
  // canvasId -> Map<stickerId, CanvasSticker>
  private canvasStickers = new Map<string, Map<string, CanvasSticker>>();
  // canvasId -> Set<socketId> of users currently in WebRTC Voice Room
  private readonly tileMerger = new ConcurrentTileMerger(64 * 1024 * 1024);
  private voiceRooms = new Map<string, Map<string, { isMuted: boolean; isSpeaking: boolean }>>();
  // canvasId -> Map<followerSocketId, targetUserId>
  private roomFollowTargets = new Map<string, Map<string, string>>();
  // canvasId -> Map<userId, ViewportCameraState>
  private roomLatestCameras = new Map<string, Map<string, ViewportCameraState>>();
  // Phase 3.1: in-memory room drawing timer & live poll per canvas
  private roomTimers = new Map<string, RoomTimerState>();
  private roomPolls = new Map<string, RoomPollState>();
  // userId -> stroke count
  private userStrokes = new Map<string, number>();
  // canvasId -> total strokes count
  private canvasTotalStrokes = new Map<string, number>();
  // `${canvasId}|${userId}` -> drawing time: each gap of at most DRAW_TIME_MAX_GAP_MS between two
  // of the user's drawing ops is credited, so a long pause (or an open but idle tab) adds nothing
  private drawClocks = new Map<string, { lastOpAt: number; drawTimeMs: number }>();

  constructor(server: FastifyInstance, corsAllowlist: CorsAllowlist) {
    this.restoreStrokeTotals();
    this.io = new SocketIOServer(server.server, {
      cors: (request, callback) => callback(null, {
        ...corsOptionsForOrigin(request.headers.origin, corsAllowlist),
        methods: ['GET', 'POST'],
      }),
      allowRequest: (request, callback) => {
        const origin = request.headers.origin;
        // WebSocket upgrades also need an origin check because browsers apply CORS to polling.
        callback(null, !origin || corsOptionsForOrigin(origin, corsAllowlist).origin !== false);
      },
      parser: tileSocketParser(socketParser), // more than 10 tiles per op, see tileSocketParser
      // A message over this limit also drops the connection: a full repaint of a 2048px canvas
      // is up to 16MB of tiles before compression
      maxHttpBufferSize: MAX_BINARY_PACKET_BYTES,
      // Live previews and room state are repetitive JSON: compressed with the connection's running
      // dictionary they shrink several times (what decides whether a weak 4G link keeps up)
      // Level 1 and more parallel zlib jobs: the default level and limit of 10 queued previews (+20 ms on a LAN)
      perMessageDeflate: { threshold: 256, zlibDeflateOptions: { level: 1 }, concurrencyLimit: 64 },
    });

    this.setupAuthMiddleware(server);
    this.setupConnectionHandlers();
    const lastSeenTimer = setInterval(() => this.refreshLastSeen(), LAST_SEEN_REFRESH_MS).unref();
    server.addHook('preClose', async () => { this.io.engine.close(); });
    server.addHook('onClose', async () => clearInterval(lastSeenTimer));
  }

  private restoreStrokeTotals() {
    this.userStrokes.clear();
    this.canvasTotalStrokes.clear();
    for (const { canvasId, userId, count } of loadStrokeTotals()) {
      this.userStrokes.set(userId, (this.userStrokes.get(userId) ?? 0) + count);
      this.canvasTotalStrokes.set(canvasId, (this.canvasTotalStrokes.get(canvasId) ?? 0) + count);
    }
  }

  private drawClock(canvasId: string, userId: string) {
    const key = `${canvasId}|${userId}`;
    let clock = this.drawClocks.get(key);
    if (!clock) {
      clock = { lastOpAt: 0, drawTimeMs: getMemberDrawTime(canvasId, userId) ?? 0 };
      this.drawClocks.set(key, clock);
    }
    return clock;
  }

  private refreshLastSeen() {
    try {
      for (const [canvasId, members] of this.roomMembers) {
        const ids = new Set<string>();
        for (const m of members.values()) if (!m.isGuest) ids.add(m.userId);
        if (ids.size) touchMembersLastSeen(canvasId, ids);
      }
    } catch (err) {
      console.error('[Presence] Failed to refresh last-seen times:', err);
    }
  }

  /** The client reports its own activity: idle after a while without input, online on the next input */
  private handlePresence(socket: Socket, data: { canvasId: string; presence: MemberPresence }) {
    if (data.presence !== 'online' && data.presence !== 'idle') return;
    const member = this.roomMembers.get(data.canvasId)?.get(socket.id);
    if (!member || member.presence === data.presence) return;
    member.presence = data.presence;
    const packet: PresenceUpdatePacket = {
      canvasId: data.canvasId,
      socketId: socket.id,
      userId: member.userId,
      presence: data.presence,
    };
    this.io.to(`canvas_${data.canvasId}`).emit('presence_update', packet);
  }

  private setupAuthMiddleware(server: FastifyInstance) {
    setupRoomAuthMiddleware(this.io, server);
  }

  private setupConnectionHandlers() {
    this.io.on('connection', (socket: Socket) => {
      this.socketLimits.set(socket.id, {
        binary: new TokenBucketRateLimiter({ capacity: 120, refillPerSecond: 120 }),
        join: new SlidingWindowRateLimiter({ windowMs: 60_000, max: 20, maxKeys: 1 }),
        collabAction: new SlidingWindowRateLimiter({ windowMs: 10_000, max: 20, maxKeys: 1 }),
        chatAttachment: new SlidingWindowRateLimiter({ windowMs: 60_000, max: 6, maxKeys: 1 }),
        laser: new TokenBucketRateLimiter({ capacity: 40, refillPerSecond: 30 }),
        scene3d: new TokenBucketRateLimiter({ capacity: 30, refillPerSecond: 15 }),
        room3d: new TokenBucketRateLimiter({ capacity: 160, refillPerSecond: 40 }),
        nextBinaryWarningAt: 0,
      });
      const user = socket.data.user as UserPayload;
      const isGuest = Boolean(socket.data.isGuest);
      const color = PALETTE[Math.floor(Math.random() * PALETTE.length)];
      socket.data.color = color;

      // Send initial auth ack
      socket.emit('auth_ack', {
        user,
        isGuest,
      });

      // One gate for every canvas-scoped event: the socket must have passed join_canvas (and its
      // room password) first, and anonymous guests stay view-only for layer ownership/ordering.
      // Checked at dispatch time, not in socket.use: middleware runs before the handler of a
      // join_canvas sent just ahead of the event, and would drop it.
      const allowed = (event: string, data: unknown): boolean => {
        if (!data || typeof data !== 'object') return false; // every handler dereferences its payload
        if (event === 'leave_canvas') return true;

        const canvasId = (data as { canvasId?: unknown }).canvasId;
        const inRoom = typeof canvasId === 'string' && socket.rooms.has(`canvas_${canvasId}`);
        // Chat outside any real canvas is the lobby channel and needs no room
        const isLobbyChat = event === 'chat_message' && (typeof canvasId !== 'string' || !getCanvasById(canvasId));
        if (!inRoom && !isLobbyChat) {
          if (event !== 'cursor' && event !== 'preview_dab' && event !== 'viewport_sync') {
            socket.emit('error', { code: 'NOT_IN_ROOM', message: '尚未加入此畫布房間，操作已忽略' });
          }
          return false;
        }
        if (isGuest && LAYER_MANAGE_EVENTS.has(event)) {
          socket.emit('error', { code: 'PERMISSION_DENIED', message: '訪客無法接管、釋放或排序圖層，請先登入帳號' });
          return false;
        }
        return true;
      };
      const on = <T>(event: string, handler: (data: T) => void) =>
        socket.on(event, (data: T) => {
          if (allowed(event, data)) handler(data);
        });

      // Clock sync (not a canvas event): clients put previews' sentAt on the server clock, so a
      // receiver's "now − sentAt" is the real delay even when two devices' clocks disagree
      socket.on('time_sync', (_data: unknown, ack?: (serverNow: number) => void) => {
        if (typeof ack === 'function') ack(Date.now());
      });

      // Join Canvas handler
      socket.on('join_canvas', async (data: { canvasId: string; password?: string; supportsRgba16f?: boolean }) => {
        await this.handleJoinCanvas(socket, data?.canvasId, data?.password, data?.supportsRgba16f);
      });

      // Leave Canvas handler
      on('leave_canvas', (data: { canvasId: string }) => {
        this.handleLeaveCanvas(socket, data.canvasId);
      });

      on('presence', (data: { canvasId: string; presence: MemberPresence }) => {
        this.handlePresence(socket, data);
      });

      // Transient Cursor stream
      on('cursor', (data: { canvasId: string; x: number; y: number; pressure?: number; isDrawing?: boolean; brushSize?: number; shotId?: string | null }) => {
        this.handleCursor(socket, data);
      });

      // Transient Preview Brush Dabs stream
      on('preview_dab', (data: Omit<PreviewDabPacket, 'type' | 'userId' | 'socketId'>) => {
        this.handlePreviewDab(socket, data);
      });

      // Authoritative Op Commit
      on('op_commit', (data: { canvasId: string; layerId: string; opType: string; payload: unknown; clientSeq?: number }) => {
        this.handleOpCommit(socket, data);
      });

      // Tile Patch (Incremental Tile Diff / Scoped Undo-Redo)
      on('tile_patch', (data: TilePatchPacket) => {
        this.handleTilePatch(socket, data);
      });

      // Layer Permission Management Handlers
      on('release_layer', (data: { canvasId: string; layerId: string }) => {
        this.handleReleaseLayer(socket, data);
      });

      on('claim_layer', (data: { canvasId: string; layerId: string; force?: boolean }) => {
        this.handleClaimLayer(socket, data);
      });

      on('reorder_layer', (data: { canvasId: string; layerId: string; newSortOrder: number }) => {
        this.handleReorderLayer(socket, data);
      });

      on('transfer_layer', (data: { canvasId: string; layerId: string; targetUserId: string }) => {
        this.handleTransferLayer(socket, data);
      });

      on('reorder_layers', (data: { canvasId: string; layerIds: string[] }) => {
        this.handleReorderLayers(socket, data);
      });

      // Generic Binary MessagePack Packet Handler
      socket.on('binary_packet', (rawBuffer: unknown) => {
        this.handleBinaryPacket(socket, rawBuffer);
      });

      // WebRTC Voice Signaling Handlers
      on('voice_join', (data: { canvasId: string }) => {
        this.handleVoiceJoin(socket, data.canvasId);
      });

      on('voice_leave', (data: { canvasId: string }) => {
        this.handleVoiceLeave(socket, data.canvasId);
      });

      on(
        'voice_signal',
        (data: {
          canvasId: string;
          targetSocketId?: string;
          targetUserId?: string;
          signalType: string;
          signalData?: any;
        }) => {
          this.handleVoiceSignal(socket, data);
        }
      );

      on(
        'voice_state',
        (data: { canvasId: string; isMuted: boolean; isSpeaking: boolean }) => {
          this.handleVoiceState(socket, data);
        }
      );

      // Admin Voice Controls: Force Mute & Kick from Voice Room
      on(
        'admin_voice_force_mute',
        (data: { canvasId: string; targetSocketId?: string; targetUserId?: string }) => {
          const user = socket.data.user as UserPayload;
          if (!user) return;
          const isAdmin = this.isCanvasAdmin(data.canvasId, user);
          if (!isAdmin) {
            socket.emit('error', { message: '您不是管理員或房主，無權強制閉麥' });
            return;
          }
          const target = data.targetSocketId && this.io.sockets.sockets.get(data.targetSocketId);
          if (target && this.voiceRooms.get(data.canvasId)?.has(target.id)) {
            this.io.to(target.id).emit('voice_force_muted', {
              canvasId: data.canvasId,
              byDisplayName: user.displayName,
            });
            this.handleVoiceState(target, { canvasId: data.canvasId, isMuted: true, isSpeaking: false });
          }
        }
      );

      on(
        'admin_voice_kick',
        (data: { canvasId: string; targetSocketId?: string; targetUserId?: string }) => {
          const user = socket.data.user as UserPayload;
          if (!user) return;
          const isAdmin = this.isCanvasAdmin(data.canvasId, user);
          if (!isAdmin) {
            socket.emit('error', { message: '您不是管理員或房主，無權踢出語音' });
            return;
          }
          if (data.targetSocketId && this.roomMembers.get(data.canvasId)?.has(data.targetSocketId)) {
            const targetSocket = this.io.sockets.sockets.get(data.targetSocketId);
            if (targetSocket) {
              this.handleVoiceLeave(targetSocket, data.canvasId);
            }
            this.io.to(data.targetSocketId).emit('voice_kicked', {
              canvasId: data.canvasId,
              byDisplayName: user.displayName,
            });
          }
        }
      );

      // WebRTC DataChannel P2P Tile Offload Signaling Handlers
      on(
        'p2p_signal',
        (data: { canvasId: string; targetSocketId?: string; signal: any }) => {
          const payload = {
            canvasId: data.canvasId,
            senderSocketId: socket.id,
            targetSocketId: data.targetSocketId,
            signal: data.signal,
          };
          if (data.targetSocketId) {
            this.io.to(data.targetSocketId).emit('p2p_signal', payload);
          } else {
            socket.to(`canvas_${data.canvasId}`).emit('p2p_signal', payload);
          }
        }
      );

      // Canvas Floating Stickers / Reference Pins Handlers
      on(
        'sticker_add',
        (data: { canvasId: string; sticker: CanvasSticker }) => {
          this.handleStickerAdd(socket, data);
        }
      );

      on(
        'sticker_update',
        (data: { canvasId: string; stickerId: string; updates: Partial<CanvasSticker> }) => {
          this.handleStickerUpdate(socket, data);
        }
      );

      on(
        'sticker_remove',
        (data: { canvasId: string; stickerId: string }) => {
          this.handleStickerRemove(socket, data);
        }
      );

      // Phase 5 (Collab 2.0): Follow Camera, Tool Presence, Grid Slots, Room Swatches & Reference Board
      on(
        'viewport_sync',
        (data: { canvasId: string; camera: Partial<ViewportCameraState>; activeTool?: string }) => {
          this.handleViewportSync(socket, data);
        }
      );

      on('member_tool', (data: { canvasId: string; activeTool: string }) => {
        this.handleMemberTool(socket, data);
      });

      on('follow_target', (data: { canvasId: string; targetUserId: string | null }) => {
        this.handleFollowTarget(socket, data);
      });

      on(
        'grid_config_update',
        (data: { canvasId: string; enabled?: boolean; rows?: number; cols?: number; showLabels?: boolean; clearSlots?: boolean }) => {
          this.handleGridConfigUpdate(socket, data);
        }
      );

      on(
        'grid_slot_claim',
        (data: { canvasId: string; slotIndex: number; label?: string; force?: boolean }) => {
          this.handleGridSlotClaim(socket, data);
        }
      );

      on('grid_slot_release', (data: { canvasId: string; slotIndex: number }) => {
        this.handleGridSlotRelease(socket, data);
      });

      on('room_swatch_add', (data: { canvasId: string; hex: string; name?: string }) => {
        this.handleRoomSwatchAdd(socket, data);
      });

      on('room_swatch_remove', (data: { canvasId: string; swatchId: string }) => {
        this.handleRoomSwatchRemove(socket, data);
      });

      on(
        'room_ref_add',
        (data: {
          canvasId: string;
          title?: string;
          imageDataUrl: string;
          x?: number;
          y?: number;
          width?: number;
          height?: number;
          scale?: number;
          rotation?: number;
          opacity?: number;
        }) => {
          this.handleRoomRefAdd(socket, data);
        }
      );

      on(
        'room_ref_update',
        (data: { canvasId: string; itemId: string; updates: Partial<RoomReferenceItem> }) => {
          this.handleRoomRefUpdate(socket, data);
        }
      );

      on('room_ref_remove', (data: { canvasId: string; itemId: string }) => {
        this.handleRoomRefRemove(socket, data);
      });

      on('room_ref_lock', (data: { canvasId: string; lockedByAdmin: boolean }) => {
        this.handleRoomRefLock(socket, data);
      });

      // Phase 3.1: Room Floating Timer & Live Poll
      on('room_timer_update', (data: RoomTimerUpdatePayload) => {
        this.handleRoomTimerUpdate(socket, data);
      });

      on('room_poll_create', (data: RoomPollCreatePayload) => {
        this.handleRoomPollCreate(socket, data);
      });

      on('room_poll_vote', (data: RoomPollVotePayload) => {
        this.handleRoomPollVote(socket, data);
      });

      on('room_poll_close', (data: RoomPollClosePayload) => {
        this.handleRoomPollClose(socket, data);
      });

      // Realtime Canvas Text Chat Message handler
      on('chat_message', (data: { canvasId?: string; text?: string; id?: string; attachment?: unknown }) => {
        const text = typeof data?.text === 'string' ? data.text.trim().slice(0, CHAT_TEXT_MAX) : '';
        let attachment = null;
        if (data?.attachment != null) {
          // Layer pictures belong to a real room: never the lobby, never from view-only members
          const realRoom = typeof data.canvasId === 'string' && Boolean(getCanvasById(data.canvasId));
          if (!realRoom || this.isCanvasReadOnly(socket, data.canvasId as string)) {
            socket.emit('error', { code: 'PERMISSION_DENIED', message: '目前的權限無法傳送圖層圖片到聊天室' });
            return;
          }
          attachment = normalizeChatAttachment(data.attachment, isGuest ? MAX_GUEST_CHAT_ATTACHMENT_BYTES : CHAT_ATTACHMENT_MAX_BYTES);
          if (!attachment) {
            socket.emit('error', { code: 'CHAT_ATTACHMENT_INVALID', message: '圖層圖片格式不支援或檔案過大' });
            return;
          }
          if (!this.socketLimits.get(socket.id)?.chatAttachment.consume(socket.id).allowed) {
            socket.emit('error', { code: 'RATE_LIMITED', message: '傳送圖層圖片太頻繁，請稍後再試' });
            return;
          }
        }
        if (!text && !attachment) return;
        const targetCanvasId = data.canvasId || 'default';
        const roomName = `canvas_${targetCanvasId}`;
        if (!socket.rooms.has(roomName)) {
          socket.join(roomName);
        }
        const user = socket.data.user as UserPayload;
        const chatItem = {
          id: data.id || Math.random().toString(36).substring(2, 10),
          canvasId: targetCanvasId,
          userId: user?.id || `guest_${socket.id.slice(0, 5)}`,
          displayName: user?.displayName || socket.handshake.auth?.displayName || '訪客畫師',
          avatarUrl: user?.avatarUrl || null,
          color: socket.data.color || '#6366F1',
          text,
          timestamp: Date.now(),
          ...(attachment ? { attachment } : {}),
        };
        this.io.to(roomName).emit('chat_message', chatItem);
      });

      // 3D reference scene: last writer wins; each painter normalizes it on arrival
      on('scene3d_update', (data: unknown) => {
        const packet = normalizeScene3DUpdate(data);
        if (!packet || !socket.rooms.has(`canvas_${packet.canvasId}`)) return;
        if (this.isCanvasReadOnly(socket, packet.canvasId)) return;
        if (!this.socketLimits.get(socket.id)?.scene3d.consume()) return;
        saveRoomScene3D(packet.canvasId, packet.scene);
        socket.to(`canvas_${packet.canvasId}`).emit('scene3d_state', { canvasId: packet.canvasId, scene: packet.scene });
      });

      // 3D layers and paint on 3D objects (room-3d.ts): the answer tells the painter what became of it
      socket.on('room_3d', (data: { canvasId: string; msg: unknown }, ack?: (answer: Room3DAnswer) => void) => {
        if (typeof ack !== 'function') return;
        const msg = data && typeof data === 'object' && typeof data.canvasId === 'string' && socket.rooms.has(`canvas_${data.canvasId}`)
          ? normalizeRoom3DMessage(data.msg) : null;
        if (!msg) return ack({ ok: false, why: 'denied' });
        const cost = msg.t === 'paint' ? 1 + msg.data.length / 65_536 : msg.t === 'get' ? 4 : 1;
        if (!this.socketLimits.get(socket.id)?.room3d.consume(cost)) return ack({ ok: false, why: 'later' });
        try {
          const changes = msg.t === 'layer' || msg.t === 'paint';
          if (changes && !this.mayEdit3D(socket, data.canvasId, msg.layerId)) return ack({ ok: false, why: 'denied' });
          const answer = answerRoom3D(data.canvasId, msg);
          if (changes && answer.ok) socket.to(`canvas_${data.canvasId}`).emit('room_3d', { canvasId: data.canvasId, msg });
          ack(answer);
        } catch (err) {
          console.error('[Room 3D] message failed:', err);
          ack({ ok: false, why: 'denied' });
        }
      });

      // M2 laser pointer: a fading trail other painters see; never stored, never part of undo
      on('laser_pointer', (data: unknown) => {
        const packet = normalizeLaserPointerPacket(data);
        if (!packet) return;
        if (!this.socketLimits.get(socket.id)?.laser.consume()) return;
        const user = socket.data.user as UserPayload;
        socket.to(`canvas_${packet.canvasId}`).volatile.emit('laser_pointer', {
          ...packet,
          userId: user?.id || `guest_${socket.id.slice(0, 5)}`,
          displayName: user?.displayName || socket.handshake.auth?.displayName || '訪客畫師',
          color: socket.data.color || packet.color,
        });
      });

      // Disconnect cleanup
      socket.on('disconnect', () => {
        this.socketLimits.delete(socket.id);
        const out = this.previewOutbox.get(socket.id);
        if (out?.timer) clearTimeout(out.timer);
        this.previewOutbox.delete(socket.id);
        this.handleDisconnect(socket);
      });

      // A reconnecting client names its canvas in the handshake. Join it now, before any event
      // is dispatched: socket.io flushes the ops it buffered while offline ahead of the client's
      // own join_canvas, and the room gate above would drop them.
      const handshakeCanvasId = socket.handshake.auth?.canvasId;
      if (typeof handshakeCanvasId === 'string') {
        void this.handleJoinCanvas(socket, handshakeCanvasId, socket.handshake.auth?.password, socket.handshake.auth?.supportsRgba16f);
      }
    });
  }

  private async handleJoinCanvas(socket: Socket, canvasId: string, password?: string, supportsRgba16f?: boolean) {
    const limit = this.socketLimits.get(socket.id)?.join.consume(socket.id);
    if (!limit) return;
    if (!limit.allowed) {
      socket.emit('error', {
        code: 'RATE_LIMITED',
        message: '加入畫布的嘗試次數過多，請稍後再試',
        retryAfterSeconds: limit.retryAfterSeconds,
      });
      return;
    }
    const user = socket.data.user as UserPayload;
    const isGuest = Boolean(socket.data.isGuest);
    const authMaybe = authorizeCanvasRoomJoin({
      canvasId, user, isGuest, password, currentOnlineUserIds: this.getOnlineUserIds(canvasId),
      approvedUserIds: this.approvedKnockUsers.get(canvasId),
      refreshOnline: password ? () => this.getOnlineUserIds(canvasId) : undefined,
    });
    const authResult = authMaybe instanceof Promise ? await authMaybe : authMaybe;
    if (!socket.connected) return;
    if (!authResult.ok) {
      if (authResult.error.code === 'APPROVAL_REQUIRED') {
        this.recordKnock(canvasId, user, isGuest, socket);
      }
      socket.emit('error', authResult.error);
      return;
    }
    const { canvas } = authResult;
    let { membership } = authResult;
    if (canvas.visibility === 'public' && !isGuest && user.id !== canvas.ownerId && user.serverRole !== 'admin') {
      membership ??= updateCanvasMemberRole(canvasId, user.id,
        user.serverRole === 'guest' ? 'viewer' : canvas.defaultGuestRole ?? 'editor');
      if (membership.role === 'editor' && user.serverRole !== 'guest') {
        const layer = ensureMemberPersonalLayer(canvasId, user.id, user.displayName);
        if (layer) {
          this.io.to(`canvas_${canvasId}`).emit('layer_created', { canvasId, layer });
          this.broadcastLayers(canvasId);
          socket.emit('layer_created', { canvasId, layer });
        }
      }
    }
    const roomName = `canvas_${canvasId}`;
    socket.join(roomName);

    const userStrokeCount = this.userStrokes.get(user.id) || 0;
    const userLevel = calculatePainterLevel(userStrokeCount).level;
    // A socket joins twice per connection (handshake, then join_canvas): keep the presence it reported
    const previous = this.roomMembers.get(canvasId)?.get(socket.id);
    if (!isGuest) {
      try {
        touchMembersLastSeen(canvasId, [user.id]);
      } catch (err) {
        console.error('[Presence] Failed to record join:', err);
      }
    }

    if (canvas.colorDepth === 16) this.highDepthRooms.add(canvasId);
    const memberInfo: RoomMemberInfo = {
      supportsRgba16f: supportsRgba16f ?? previous?.supportsRgba16f ?? true,
      socketId: socket.id,
      userId: user.id,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      serverRole: isGuest ? 'guest' : user.serverRole,
      canvasRole: isGuest && canvas.visibility === 'public' ? 'viewer'
        : membership?.role || (canvas.ownerId === user.id ? 'owner' : undefined),
      isGuest,
      color: socket.data.color,
      joinedAt: Date.now(),
      strokeCount: userStrokeCount,
      level: userLevel,
      presence: previous?.presence ?? 'online',
      drawTimeMs: isGuest ? undefined : this.drawClock(canvasId, user.id).drawTimeMs,
      activeTool: previous?.activeTool ?? 'brush',
    };

    if (!this.roomMembers.has(canvasId)) {
      this.roomMembers.set(canvasId, new Map());
    }
    this.roomMembers.get(canvasId)!.set(socket.id, memberInfo);

    // Track which canvases this socket joined
    if (!socket.data.joinedCanvases) {
      socket.data.joinedCanvases = new Set<string>();
    }
    (socket.data.joinedCanvases as Set<string>).add(canvasId);

    // Broadcast room members to all sockets in this canvas
    this.broadcastRoomState(canvasId);

    // Sync persisted + realtime Collab 2.0 room state (grid, swatches, reference board, follow state, cached cameras)
    try {
      const persisted = getCanvasCollabState(canvasId);
      const latestCamerasMap = this.roomLatestCameras.get(canvasId);
      const latestCameras: Record<string, ViewportCameraState> = {};
      if (latestCamerasMap) {
        for (const [uid, cam] of latestCamerasMap.entries()) {
          latestCameras[uid] = cam;
        }
      }
      const collabSnapshot: RoomCollabStateSnapshot = {
        canvasId,
        grid: persisted.grid,
        swatches: persisted.swatches,
        referenceBoard: persisted.referenceBoard,
        followersByTarget: this.buildFollowersByTarget(canvasId),
        latestCameras,
      };
      socket.emit('collab_state_sync', collabSnapshot);
    } catch (err) {
      console.error('[Collab] Failed to sync room collab state on join:', err);
    }

    // The room's 3D reference scene (null: none yet, the joiner's own scene seeds it)
    socket.emit('scene3d_state', { canvasId, scene: readRoomScene3D(canvasId) });

    // Sync active stickers for this canvas
    const stickersMap = this.canvasStickers.get(canvasId);
    if (stickersMap && stickersMap.size > 0) {
      socket.emit('sticker_sync', {
        canvasId,
        stickers: Array.from(stickersMap.values()),
      });
    }

    // Sync active voice members
    const voiceUsers = this.getVoiceUsers(canvasId, socket.id);
    if (voiceUsers.length > 0) socket.emit('voice_room_users', { canvasId, users: voiceUsers });

    // Phase 3.1: Sync active room timer & poll to newly joined member
    const activeTimer = resolveRoomTimerState(this.roomTimers.get(canvasId));
    if (activeTimer) {
      this.roomTimers.set(canvasId, activeTimer);
      socket.emit('room_timer_state', { canvasId, timer: activeTimer });
    }
    const activePoll = resolveRoomPollState(this.roomPolls.get(canvasId));
    if (activePoll) {
      this.roomPolls.set(canvasId, activePoll);
      socket.emit('room_poll_state', { canvasId, poll: activePoll });
    }
  }

  private handleLeaveCanvas(socket: Socket, canvasId: string) {
    this.handleVoiceLeave(socket, canvasId);

    const user = socket.data.user as UserPayload;
    if (user?.id) {
      this.io.to(`canvas_${canvasId}`).emit('cursor_remove', {
        canvasId,
        userId: user.id,
      });
    }

    const roomName = `canvas_${canvasId}`;
    socket.leave(roomName);

    const members = this.roomMembers.get(canvasId);
    let followChanged = false;
    const followMap = this.roomFollowTargets.get(canvasId);
    if (followMap?.delete(socket.id)) {
      followChanged = true;
    }
    if (members) {
      const left = members.get(socket.id);
      members.delete(socket.id);
      const stillHasOtherTab = left ? [...members.values()].some((m) => m.userId === left.userId) : false;
      // Their last tab on this canvas: that is when they were last online
      if (left && !stillHasOtherTab) {
        if (!left.isGuest) {
          try {
            touchMembersLastSeen(canvasId, [left.userId]);
          } catch (err) {
            console.error('[Presence] Failed to record leave:', err);
          }
          this.drawClocks.delete(`${canvasId}|${left.userId}`);
        }
        this.roomLatestCameras.get(canvasId)?.delete(left.userId);
        if (followMap) {
          for (const [followerSockId, targetUid] of followMap.entries()) {
            if (targetUid === left.userId) {
              followMap.delete(followerSockId);
              followChanged = true;
            }
          }
        }
      }
      if (members.size === 0) {
        this.highDepthRooms.delete(canvasId);
        this.roomMembers.delete(canvasId);
        this.roomFollowTargets.delete(canvasId);
        this.roomLatestCameras.delete(canvasId);
      } else {
        if (followChanged) this.broadcastFollowState(canvasId);
        this.broadcastRoomState(canvasId);
      }
    }

    if (socket.data.joinedCanvases) {
      (socket.data.joinedCanvases as Set<string>).delete(canvasId);
    }
  }

  private handleCursor(
    socket: Socket,
    data: { canvasId: string; x: number; y: number; pressure?: number; isDrawing?: boolean; brushSize?: number; shotId?: string | null }
  ) {
    const user = socket.data.user as UserPayload;
    const isGuest = Boolean(socket.data.isGuest);

    const cursorPacket: CursorPacket = {
      type: 'CURSOR',
      canvasId: data.canvasId,
      userId: user.id,
      displayName: user.displayName,
      // No avatarUrl: it is a data URL (~10 KB) and cursors go out 30 times a second to everyone;
      // clients take it from room_state's member list instead
      x: data.x,
      y: data.y,
      pressure: data.pressure,
      color: socket.data.color,
      brushSize: data.brushSize || 8,
      isDrawing: isGuest ? false : data.isDrawing, // Guests cannot draw
      // 多鏡頭: which shot this painter is on (a short id only)
      ...(typeof data.shotId === 'string' && data.shotId.length <= 80 ? { shotId: data.shotId } : {}),
    };

    // Transient: volatile, so a congested receiver skips stale positions instead of queueing them
    socket.to(`canvas_${data.canvasId}`).volatile.emit('cursor', cursorPacket);
  }

  private handlePreviewDab(
    socket: Socket,
    data: Omit<PreviewDabPacket, 'type' | 'userId' | 'socketId'>
  ) {
    const isGuest = Boolean(socket.data.isGuest);
    if (isGuest) {
      // Guests are view-only, cannot emit preview brush strokes
      return;
    }
    if (!data || !Array.isArray(data.dabs) || data.dabs.length > 512) return;

    const user = socket.data.user as UserPayload;
    if (!user) return;
    // Viewer role is immediately read-only (bypass previewAcl cache so demotion takes effect with zero delay)
    const roomMember = this.roomMembers.get(data.canvasId)?.get(socket.id);
    if (user.serverRole !== 'admin' && roomMember?.canvasRole === 'viewer') {
      return;
    }
    // Previews arrive ~40 times a second per painter: the permission answer is reused for a
    // second (three DB reads per packet otherwise). Committed ops are always checked in full.
    const cacheKey = `${data.canvasId}:${data.layerId}:${data.isEraser ? 'e' : 'd'}`;
    const cached = socket.data.previewAcl as { key: string; allowed: boolean; at: number } | undefined;
    if (cached && cached.key === cacheKey && Date.now() - cached.at < 1000) {
      if (cached.allowed) this.forwardPreview(socket, user, data);
      return;
    }
    const layer = getLayerById(data.layerId);
    if (!layer || layer.canvasId !== data.canvasId) return;

    const canvasMember = getCanvasMembership(data.canvasId, user.id);
    const aclLayer = getAclLayer(layer);
    const layerPerm = getLayerPermissionForUser(aclLayer.id, user.id);

    const check = canUserPerformLayerAction(
      {
        user,
        canvasMember,
        layer: aclLayer,
        layerPermission: layerPerm,
      },
      data.isEraser ? 'erase' : 'draw'
    );

    socket.data.previewAcl = { key: cacheKey, allowed: check.allowed, at: Date.now() };
    if (check.allowed) this.forwardPreview(socket, user, data);
  }

  private forwardPreview(
    socket: Socket,
    user: UserPayload,
    data: Omit<PreviewDabPacket, 'type' | 'userId' | 'socketId'>
  ) {
    const packet: PreviewDabPacket = {
      type: 'PREVIEW_DAB',
      canvasId: data.canvasId,
      userId: user.id,
      socketId: socket.id,
      sentAt: typeof data.sentAt === 'number' ? data.sentAt : undefined,
      layerId: data.layerId,
      color: data.color,
      brushSize: data.brushSize,
      opacity: data.opacity,
      isEraser: data.isEraser,
      quickShapePreviewId: Number.isFinite(data.quickShapePreviewId) ? data.quickShapePreviewId : undefined,
      dabs: data.dabs,
    };
    // Not volatile: under load that dropped about a quarter of previews (gaps in live strokes).
    // Not one broadcast per packet either: every message is deflated separately per receiver, and
    // 15 painters × 40 previews/s saturated zlib's thread pool (~1 s of queueing on one PC).
    const room = this.io.sockets.adapter.rooms.get(`canvas_${data.canvasId}`);
    for (const id of room ?? []) {
      if (id === socket.id) continue;
      const target = this.io.sockets.sockets.get(id);
      if (target) this.sendPreview(target, packet);
    }
  }

  /** Previews waiting for a busy receiver, merged (receiver socket id → packets in arrival order) */
  private previewOutbox = new Map<string, { packets: PreviewDabPacket[]; timer: NodeJS.Timeout | null }>();

  /**
   * An idle link gets the preview now; a busy one (a message still being compressed / written)
   * gets everything that piled up as one `preview_batch` a moment later, consecutive packets of a
   * painter merged into one. A receiver whose write buffer keeps growing is sent previews less
   * often still. Only previews: ops never wait here and are never thinned.
   */
  private sendPreview(target: Socket, packet: PreviewDabPacket) {
    const conn = target.conn as unknown as { writeBuffer?: unknown[]; transport?: { writable?: boolean } };
    let out = this.previewOutbox.get(target.id);
    const roomSize = this.io.sockets.adapter.rooms.get(`canvas_${packet.canvasId}`)?.size ?? 1;
    const busy = roomSize > 3 || (conn.writeBuffer?.length ?? 0) > 0 || conn.transport?.writable === false;
    if (!busy && !out?.packets.length) {
      target.emit('preview_dab', packet);
      return;
    }
    if (!out) this.previewOutbox.set(target.id, (out = { packets: [], timer: null }));
    const last = out.packets[out.packets.length - 1];
    if (packet.quickShapePreviewId !== undefined) {
      // A snapshot supersedes queued brush dabs and earlier snapshots from this painter.
      out.packets = out.packets.filter(p => p.socketId !== packet.socketId || p.layerId !== packet.layerId);
      out.packets.push(packet);
    } else if (last && last.quickShapePreviewId === undefined
      && last.socketId === packet.socketId && last.layerId === packet.layerId && last.color === packet.color
      && last.brushSize === packet.brushSize && last.opacity === packet.opacity && last.isEraser === packet.isEraser) {
      // Same stroke: one packet; the oldest sentAt stays, so the receiver's latency figure is honest
      last.dabs = last.dabs.concat(packet.dabs);
    } else {
      out.packets.push({ ...packet, dabs: packet.dabs.slice() });
    }
    if (!out.timer) out.timer = setTimeout(() => this.flushPreviews(target.id), PREVIEW_COALESCE_MS);
  }

  private flushPreviews(socketId: string) {
    const out = this.previewOutbox.get(socketId);
    if (!out) return;
    out.timer = null;
    const target = this.io.sockets.sockets.get(socketId);
    if (!target) {
      this.previewOutbox.delete(socketId);
      return;
    }
    const backlog = (target.conn as unknown as { writeBuffer?: unknown[] }).writeBuffer?.length ?? 0;
    if (backlog > PREVIEW_BACKLOG_LIMIT) {
      // Congested link: wait longer, and keep only each stroke's newest dabs (its op replaces the preview anyway)
      for (const p of out.packets) if (p.dabs.length > PREVIEW_MAX_HELD_DABS) p.dabs = p.dabs.slice(-PREVIEW_MAX_HELD_DABS);
      out.timer = setTimeout(() => this.flushPreviews(socketId), PREVIEW_CONGESTED_MS);
      return;
    }
    const packets = out.packets;
    out.packets = [];
    if (packets.length) target.emit('preview_batch', packets);
  }

  private isCanvasAdmin(canvasId: string, user: UserPayload): boolean {
    return isUserCanvasAdmin(canvasId, user);
  }

  private isCanvasReadOnly(socket: Socket, canvasId: string): boolean {
    return isSocketCanvasReadOnly(socket, canvasId);
  }

  /** The canvas's own 3D scene is open to every painter, a 3D layer to those who may draw on it */
  private mayEdit3D(socket: Socket, canvasId: string, layerId: string | null): boolean {
    if (this.isCanvasReadOnly(socket, canvasId)) return false;
    if (layerId === null) return true;
    const layer = getLayerById(layerId);
    if (!layer || layer.canvasId !== canvasId || layer.layerType !== 'scene3d') return false;
    const user = socket.data.user as UserPayload;
    return canUserPerformLayerAction({ user, canvasMember: getCanvasMembership(canvasId, user.id), layer,
      layerPermission: getLayerPermissionForUser(layer.id, user.id) }, 'draw').allowed;
  }

  private handleReleaseLayer(socket: Socket, data: { canvasId: string; layerId: string }) {
    const user = socket.data.user as UserPayload;
    if (!user) {
      socket.emit('error', { code: 'PERMISSION_DENIED', message: '無效的使用者身分' });
      return;
    }
    if (this.isCanvasReadOnly(socket, data.canvasId)) {
      socket.emit('error', { code: 'PERMISSION_DENIED', message: '你在本畫布中為僅檢視權限，無法編輯圖層。' });
      return;
    }
    const isAdmin = this.isCanvasAdmin(data.canvasId, user);
    try {
      const updated = releaseLayer(data.canvasId, data.layerId, user.id, isAdmin);
      this.io.to(`canvas_${data.canvasId}`).emit('layer_updated', {
        canvasId: data.canvasId,
        layer: updated,
        action: 'release',
        byUser: user.displayName,
      });
      const allLayers = getLayersByCanvasId(data.canvasId);
      this.io.to(`canvas_${data.canvasId}`).emit('layers_sync', {
        canvasId: data.canvasId,
        layers: allLayers,
      });
    } catch (err: any) {
      socket.emit('error', { code: 'LAYER_ERROR', message: err.message });
    }
  }

  private handleClaimLayer(socket: Socket, data: { canvasId: string; layerId: string; force?: boolean }) {
    const user = socket.data.user as UserPayload;
    if (!user) {
      socket.emit('error', { code: 'PERMISSION_DENIED', message: '無效的使用者身分' });
      return;
    }
    if (this.isCanvasReadOnly(socket, data.canvasId)) {
      socket.emit('error', { code: 'PERMISSION_DENIED', message: '你在本畫布中為僅檢視權限，無法接管圖層。' });
      return;
    }
    const isAdmin = this.isCanvasAdmin(data.canvasId, user);
    const force = Boolean(data.force);

    if (force && !isAdmin) {
      socket.emit('error', { code: 'PERMISSION_DENIED', message: '只有管理員或房主可強制接管圖層' });
      return;
    }

    try {
      const updated = claimLayer(data.canvasId, data.layerId, user.id, force, isAdmin);
      this.io.to(`canvas_${data.canvasId}`).emit('layer_updated', {
        canvasId: data.canvasId,
        layer: updated,
        action: force ? 'force_claim' : 'claim',
        byUser: user.displayName,
      });
      const allLayers = getLayersByCanvasId(data.canvasId);
      this.io.to(`canvas_${data.canvasId}`).emit('layers_sync', {
        canvasId: data.canvasId,
        layers: allLayers,
      });
    } catch (err: any) {
      socket.emit('error', { code: 'LAYER_ERROR', message: err.message });
    }
  }

  private handleTransferLayer(socket: Socket, data: { canvasId: string; layerId: string; targetUserId: string }) {
    const user = socket.data.user as UserPayload;
    if (!user) {
      socket.emit('error', { code: 'PERMISSION_DENIED', message: '無效的使用者身分' });
      return;
    }
    if (this.isCanvasReadOnly(socket, data.canvasId)) {
      socket.emit('error', { code: 'PERMISSION_DENIED', message: '你在本畫布中為僅檢視權限，無法轉移圖層。' });
      return;
    }
    const isAdmin = this.isCanvasAdmin(data.canvasId, user);
    try {
      const updated = transferLayer(data.canvasId, data.layerId, data.targetUserId, user.id, isAdmin);
      this.io.to(`canvas_${data.canvasId}`).emit('layer_updated', {
        canvasId: data.canvasId,
        layer: updated,
        action: 'transfer',
        byUser: user.displayName,
      });
      const allLayers = getLayersByCanvasId(data.canvasId);
      this.io.to(`canvas_${data.canvasId}`).emit('layers_sync', {
        canvasId: data.canvasId,
        layers: allLayers,
      });
    } catch (err: any) {
      socket.emit('error', { code: 'LAYER_ERROR', message: err.message });
    }
  }

  private handleReorderLayer(socket: Socket, data: { canvasId: string; layerId: string; newSortOrder: number }) {
    const user = socket.data.user as UserPayload;
    if (!user) {
      socket.emit('error', { code: 'PERMISSION_DENIED', message: '無效的使用者身分' });
      return;
    }
    if (this.isCanvasReadOnly(socket, data.canvasId)) {
      socket.emit('error', { code: 'PERMISSION_DENIED', message: '你在本畫布中為僅檢視權限，無法排序圖層。' });
      return;
    }
    const isAdmin = this.isCanvasAdmin(data.canvasId, user);

    try {
      const updated = reorderLayer(data.canvasId, data.layerId, data.newSortOrder, user.id, isAdmin);
      const allLayers = getLayersByCanvasId(data.canvasId);
      this.io.to(`canvas_${data.canvasId}`).emit('layers_sync', {
        canvasId: data.canvasId,
        layers: allLayers,
      });
    } catch (err: any) {
      socket.emit('error', { code: 'LAYER_ERROR', message: err.message });
    }
  }

  private handleReorderLayers(socket: Socket, data: { canvasId: string; layerIds: string[] }) {
    const user = socket.data.user as UserPayload;
    if (!user) {
      socket.emit('error', { code: 'PERMISSION_DENIED', message: '無效的使用者身分' });
      return;
    }
    const isAdmin = this.isCanvasAdmin(data.canvasId, user);

    try {
      if (!Array.isArray(data.layerIds)) throw new Error('layerIds 必須為陣列');
      const allLayers = reorderLayersList(data.canvasId, data.layerIds, user.id, isAdmin);
      this.io.to(`canvas_${data.canvasId}`).emit('layers_sync', {
        canvasId: data.canvasId,
        layers: allLayers,
      });
    } catch (err: any) {
      socket.emit('error', { code: 'LAYER_ERROR', message: err.message });
    }
  }

  private handleOpCommit(
    socket: Socket,
    data: { canvasId: string; layerId: string; opType: string; payload: unknown; clientSeq?: number }
  ) {
    this.commitOp(
      {
        user: socket.data.user as UserPayload,
        isGuest: Boolean(socket.data.isGuest),
        socketId: socket.id,
        reject: (rejected, guest) => {
          socket.emit('op_rejected', rejected);
          if (guest) socket.emit('error', { code: 'PERMISSION_DENIED', message: rejected.reason });
        },
      },
      data
    );
  }

  /**
   * Checks, sequences, stores and broadcasts one op. Sockets and REST (capsule restore writing
   * pixels into a new canvas) go through here alike. Returns the seq, or null when rejected.
   */
  public commitOp(
    origin: { user: UserPayload; isGuest?: boolean; socketId?: string; reject: (rejected: OpRejectedPacket, guest?: boolean) => void },
    data: { canvasId: string; layerId: string; opType: string; payload: unknown; clientSeq?: number }
  ): number | null {
    const { isGuest, user } = origin;
    if (!data || typeof data.layerId !== 'string' || typeof data.opType !== 'string') return null;
    const sentId = (data.payload as { clientOpId?: unknown } | null | undefined)?.clientOpId;
    const clientOpId = typeof sentId === 'string' ? sentId : undefined;

    // 1. Guest check
    if (isGuest) {
      const rejected: OpRejectedPacket = {
        type: 'OP_REJECTED',
        canvasId: data.canvasId,
        clientSeq: data.clientSeq,
        layerId: data.layerId,
        clientOpId,
        reason: '訪客（匿名用戶）僅具備即時檢視畫布權限，無法進行繪圖或編輯，請先登入帳號。',
      };
      origin.reject(rejected, true);
      return null;
    }

    // 2. Fetch layer
    const layer = getLayerById(data.layerId);
    if (!layer || layer.canvasId !== data.canvasId) {
      origin.reject({
        type: 'OP_REJECTED',
        canvasId: data.canvasId,
        clientSeq: data.clientSeq,
        layerId: data.layerId,
        clientOpId,
        reason: '目標圖層不存在或與當前畫布不匹配。',
      });
      return null;
    }
    if (layer.layerType === 'adjustment' && isPixelOrVectorOp(data.opType, data.payload)) {
      origin.reject({
        type: 'OP_REJECTED',
        canvasId: data.canvasId,
        clientSeq: data.clientSeq,
        layerId: data.layerId,
        clientOpId,
        reason: ADJUSTMENT_PIXEL_WRITE_ERROR,
      });
      return null;
    }

    // 3. Map opType to action
    let action: LayerAction = 'draw';
    const upperOp = data.opType.toUpperCase();
    if (this.highDepthRooms.has(data.canvasId) &&
        ['STROKE', 'ERASE', 'TILE_PATCH', 'SMART_FILL', 'LASSO', 'FILTER'].includes(upperOp) &&
        !this.highDepthEditable(data.canvasId)) {
      origin.reject({
        type: 'OP_REJECTED', canvasId: data.canvasId, clientSeq: data.clientSeq, layerId: data.layerId, clientOpId,
        reason: '16-bit 房間需全員支援 RGBA16F 才可編輯；目前有成員不支援，已暫時鎖定編輯。',
      });
      return null;
    }
    if (upperOp === 'ERASE') action = 'erase';
    else if (upperOp === 'FILTER' || upperOp === 'LIQUIFY') action = 'filter';
    else if (upperOp === 'LAYER_OP' || upperOp === 'RENAME' || upperOp === 'BLEND_MODE') action = 'modify_props';
    else if (upperOp === 'TILE_PATCH') action = (data.payload as any)?.isEraser ? 'erase' : 'draw';

    // 4. ACL Check
    const canvasMember = getCanvasMembership(data.canvasId, user.id);
    const aclLayer = getAclLayer(layer);
    const layerPerm = getLayerPermissionForUser(aclLayer.id, user.id);

    const check = canUserPerformLayerAction(
      {
        user,
        canvasMember,
        layer: aclLayer,
        layerPermission: layerPerm,
      },
      action
    );

    if (!check.allowed) {
      const rejected: OpRejectedPacket = {
        type: 'OP_REJECTED',
        canvasId: data.canvasId,
        clientSeq: data.clientSeq,
        layerId: data.layerId,
        clientOpId,
        reason: check.reason || '無權限在該圖層執行操作。',
      };
      origin.reject(rejected);
      return null;
    }

    let payload = data.payload;
    const patchData = payload as (Partial<TilePatchPacket> & { tileBases?: TileBase[]; inkTiles?: TileData[] }) | null;
    // Ordinary fixed-room coordinates are valid in both modes, so avoid a DB read on that path.
    let infinite: boolean | undefined;
    const invalid = (tile: Pick<TileData, 'col' | 'row'>) => {
      if (!tile || !Number.isInteger(tile.col) || !Number.isInteger(tile.row)) return true;
      if (isValidTileCoord(tile.col, tile.row, INFINITE_TILE_COORD_LIMIT, INFINITE_TILE_COORD_LIMIT)) return false;
      infinite ??= getCanvasById(data.canvasId)?.canvasMode === 'infinite';
      // REST historically accepts all nonnegative integer coordinates on fixed canvases.
      const limit = origin.socketId ? 0x10000 : Infinity;
      return !isValidTileCoord(tile.col, tile.row, limit, limit, infinite);
    };
    if ([patchData?.tiles, patchData?.inkTiles, patchData?.tileBases].some(group => Array.isArray(group) && group.some(invalid)) ||
        (Array.isArray(patchData?.historyTiles) && patchData.historyTiles.some(pair => !pair || invalid(pair.from) || invalid(pair.to)))) {
      origin.reject({
        type: 'OP_REJECTED', canvasId: data.canvasId, layerId: data.layerId,
        clientSeq: data.clientSeq, clientOpId, reason: '圖塊座標超出畫布允許範圍。',
      });
      return null;
    }
    if (upperOp === 'TILE_PATCH' && payload && typeof payload === 'object') {
      const patch = payload as TilePatchPacket;
      if (patch.historyTiles !== undefined) {
        const target = patch.targetOpSeq;
        const source = typeof target === 'number' && Number.isInteger(target) && target > 0 &&
          (patch.actionDesc === 'UNDO' || patch.actionDesc === 'REDO')
          ? db.select({ opType: canvasOps.opType }).from(canvasOps).where(and(
            eq(canvasOps.canvasId, data.canvasId),
            eq(canvasOps.layerId, data.layerId),
            eq(canvasOps.userId, user.id),
            eq(canvasOps.seq, target),
          )).get()
          : undefined;
        if ((source?.opType !== 'STROKE' && source?.opType !== 'ERASE' && source?.opType !== 'TILE_PATCH') ||
          !Array.isArray(patch.historyTiles)) {
          const { historyTiles: _history, ...visiblePatch } = patch;
          payload = visiblePatch;
        }
      }
    }

    if (layer.layerType === 'mask' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
      payload = { ...(payload as Record<string, unknown>), layerType: 'mask' };
    }

    const now = Date.now();
    let tilesMerged = false;
    let seq: number;
    try {
      // 5. Sequence + persist atomically, so a failed insert never burns a seq that replay would miss
      seq = sqlite.transaction(() => {
        const nextSeq = incrementCanvasSeq(data.canvasId);
        ({ payload, merged: tilesMerged } = this.orderTiles(data.layerId, origin.socketId ?? user.id, nextSeq, upperOp, payload));
        // 6. Encode payload as binary MessagePack blob for SQLite canvas_ops table
        const payloadBytes = Buffer.from(encodePacket({
          type: 'OP_COMMIT',
          canvasId: data.canvasId,
          layerId: data.layerId,
          opType: data.opType,
          payload,
          clientSeq: data.clientSeq,
        } as any));
        db.insert(canvasOps).values({
          canvasId: data.canvasId,
          seq: nextSeq,
          userId: user.id,
          layerId: data.layerId,
          opType: data.opType,
          payloadBlob: payloadBytes,
          createdAt: now,
        }).run();
        return nextSeq;
      })();
    } catch (err) {
      this.tileMerger.forgetLayer(data.layerId);
      throw err;
    }

    // 7. Authoritative Broadcast to all room participants
    const broadcastPacket: OpBroadcastPacket = {
      type: 'OP_BROADCAST',
      canvasId: data.canvasId,
      seq,
      userId: user.id,
      socketId: origin.socketId ?? '',
      displayName: user.displayName,
      layerId: data.layerId,
      opType: data.opType,
      payload,
      timestamp: now,
      ...(tilesMerged ? { tilesMerged } : {}),
    };

    emitCanvasOpBroadcast(this.io, broadcastPacket);

    // Track stroke counts & gamification level for all brush, eraser, lasso, and fill operations
    const isCountableStroke = DRAW_OP_TYPES.includes(data.opType.toUpperCase());

    if (isCountableStroke) {
      const userCount = (this.userStrokes.get(user.id) || 0) + 1;
      this.userStrokes.set(user.id, userCount);

      const canvasTotal = (this.canvasTotalStrokes.get(data.canvasId) || 0) + 1;
      this.canvasTotalStrokes.set(data.canvasId, canvasTotal);

      // Drawing time: only ops painted live (a socket), not REST bulk writes such as a capsule restore
      let drawTimeMs: number | undefined;
      if (origin.socketId) {
        const clock = this.drawClock(data.canvasId, user.id);
        const gap = now - clock.lastOpAt;
        if (clock.lastOpAt > 0 && gap > 0 && gap <= DRAW_TIME_MAX_GAP_MS) {
          clock.drawTimeMs += gap;
          try {
            addMemberDrawTime(data.canvasId, user.id, gap);
          } catch (err) {
            console.error('[Presence] Failed to store drawing time:', err);
          }
        }
        clock.lastOpAt = now;
        drawTimeMs = clock.drawTimeMs;
      }

      const memberMap = this.roomMembers.get(data.canvasId);
      if (memberMap && origin.socketId && memberMap.has(origin.socketId)) {
        const mem = memberMap.get(origin.socketId)!;
        mem.strokeCount = userCount;
        mem.level = calculatePainterLevel(userCount).level;
      }
      if (memberMap && drawTimeMs !== undefined) {
        for (const mem of memberMap.values()) if (mem.userId === user.id) mem.drawTimeMs = drawTimeMs;
      }

      this.io.to(`canvas_${data.canvasId}`).emit('stroke_stats_update', {
        canvasId: data.canvasId,
        userId: user.id,
        strokeCount: userCount,
        level: calculatePainterLevel(userCount).level,
        totalCanvasStrokes: canvasTotal,
        drawTimeMs,
      });
    }

    // 8. Every 50 ops, fold the op log into a real checkpoint so loading stays bounded. The fold
    // runs in a worker thread (snapshot.service), so it never holds up previews or later ops.
    if (seq > 0 && seq % 50 === 0) setImmediate(async () => {
      try {
        const snap = await createCheckpointInBackground(data.canvasId, seq);
        if (snap) {
          this.io.to(`canvas_${data.canvasId}`).emit('checkpoint_created', {
            canvasId: data.canvasId,
            seq,
            snapshotId: snap.id,
            timestamp: now,
          });
        }
      } catch (snapErr) {
        console.error(`[Checkpoint] Failed to auto-generate snapshot for canvas ${data.canvasId}:`, snapErr);
      }
    });
    return seq;
  }

  /**
   * Tiles as they are after this op. When someone else changed the same tiles without the painter having seen it,
   * `tileBases` (their tiles before the edit) tell what the op itself changed. Clients that send none (older
   * versions) replace the tile, as they always did.
   */
  private orderTiles(layerId: string, sender: string, seq: number, opType: string, payload: unknown): { payload: unknown; merged: boolean } {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { payload, merged: false };
    const { tileBases, ...rest } = payload as {
      tileBases?: unknown; tiles?: unknown; baseSeq?: unknown; isUndo?: unknown; clearFirst?: unknown; [key: string]: unknown;
    };
    const hasTiles = Array.isArray(rest.tiles) && rest.tiles.length > 0;
    if (rest.clearFirst || (!hasTiles && isPixelOrVectorOp(opType, payload))) this.tileMerger.forgetLayer(layerId);
    if (!hasTiles) return { payload: rest, merged: false };
    const bases = new Map((Array.isArray(tileBases) ? tileBases as TileBase[] : []).map((base) => [`${base?.col}_${base?.row}`, base]));
    try {
      const { tiles, merged } = this.tileMerger.order({
        layerId,
        sender,
        seq,
        baseSeq: typeof rest.baseSeq === 'number' ? rest.baseSeq : Infinity,
        tiles: rest.tiles as TileData[],
        baseOf: (tile, after) => unpackTileBase(bases.get(`${tile.col}_${tile.row}`), after),
        isUndo: rest.isUndo === true,
      });
      return { payload: { ...rest, tiles }, merged };
    } catch (err) {
      console.warn('[Collab] Tiles stored without merging:', err);
      this.tileMerger.forgetLayer(layerId);
      return { payload: rest, merged: false };
    }
  }

  private handleTilePatch(socket: Socket, data: TilePatchPacket) {
    this.handleOpCommit(socket, {
      canvasId: data.canvasId,
      layerId: data.layerId,
      opType: 'TILE_PATCH',
      payload: data,
      clientSeq: data.clientSeq,
    });
  }

  private handleBinaryPacket(socket: Socket, rawBuffer: unknown) {
    if (!(rawBuffer instanceof Uint8Array)) {
      socket.emit('error', { code: 'INVALID_PACKET', message: '二進位封包格式無效' });
      return;
    }
    const maxBytes = socket.data.isGuest ? MAX_GUEST_BINARY_PACKET_BYTES : MAX_BINARY_PACKET_BYTES;
    if (rawBuffer.byteLength > maxBytes) {
      socket.emit('error', { code: 'PACKET_TOO_LARGE', message: '二進位封包超過大小上限' });
      return;
    }
    const limits = this.socketLimits.get(socket.id);
    if (!limits) return;
    const now = Date.now();
    if (!limits.binary.consume(1, now)) {
      if (now >= limits.nextBinaryWarningAt) {
        limits.nextBinaryWarningAt = now + 1000;
        socket.emit('error', { code: 'RATE_LIMITED', message: '二進位封包傳送太快，請稍後再試' });
      }
      return;
    }
    try {
      const packet = decodePacket(rawBuffer) as AtelierPacket;

      // Binary packets dispatch separately from the room event handlers.
      const canvasId = (packet as { canvasId?: string }).canvasId;
      if (packet.type !== 'JOIN_CANVAS' && !socket.rooms.has(`canvas_${canvasId}`)) return;

      switch (packet.type) {
        case 'JOIN_CANVAS':
          void this.handleJoinCanvas(socket, packet.canvasId, packet.roomPassword, packet.supportsRgba16f);
          break;
        case 'LEAVE_CANVAS':
          this.handleLeaveCanvas(socket, packet.canvasId);
          break;
        case 'CURSOR':
          this.handleCursor(socket, packet);
          break;
        case 'PREVIEW_DAB':
          this.handlePreviewDab(socket, packet);
          break;
        case 'OP_COMMIT':
          this.handleOpCommit(socket, packet);
          break;
        case 'TILE_PATCH':
          this.handleTilePatch(socket, packet);
          break;
        default:
          console.warn(`[Socket.io] Unhandled binary packet type: ${(packet as any).type}`);
      }
    } catch (err) {
      console.error('[Socket.io] Failed to decode binary packet:', err);
    }
  }

  private handleDisconnect(socket: Socket) {
    const userId = socket.data.user.id;
    for (const [canvasId, pending] of this.pendingKnocks) {
      const knock = pending.get(userId);
      if (!knock) continue;
      const sockets = this.knockSockets.get(knock);
      if (sockets?.delete(socket.id) && !sockets.size) this.clearKnock(knock);
    }
    if (socket.data.isGuest) {
      for (const [id, approved] of this.approvedKnockUsers) {
        approved.delete(userId);
        if (!approved.size) this.approvedKnockUsers.delete(id);
      }
    }
    if (socket.data.joinedCanvases) {
      for (const canvasId of (socket.data.joinedCanvases as Set<string>)) {
        this.handleLeaveCanvas(socket, canvasId);
      }
    }
  }

  private getVoiceUsers(canvasId: string, ownSocketId: string) {
    const members = this.roomMembers.get(canvasId);
    return Array.from(this.voiceRooms.get(canvasId) ?? []).flatMap(([socketId, state]) => {
      const member = members?.get(socketId);
      if (socketId === ownSocketId || !member) return [];
      return [{ socketId, userId: member.userId, displayName: member.displayName, ...state }];
    });
  }

  private handleVoiceJoin(socket: Socket, canvasId: string) {
    if (!this.voiceRooms.has(canvasId)) {
      this.voiceRooms.set(canvasId, new Map());
    }
    const voice = this.voiceRooms.get(canvasId)!;
    if (voice.has(socket.id)) return;
    const state = { isMuted: false, isSpeaking: false };
    voice.set(socket.id, state);
    socket.join(`voice_${canvasId}`);

    const user = socket.data.user as UserPayload;
    socket.to(`canvas_${canvasId}`).emit('voice_user_joined', {
      canvasId,
      socketId: socket.id,
      userId: user.id,
      displayName: user.displayName,
      ...state,
    });

    socket.emit('voice_room_users', {
      canvasId,
      users: this.getVoiceUsers(canvasId, socket.id),
    });
  }

  private handleVoiceLeave(socket: Socket, canvasId: string) {
    const voice = this.voiceRooms.get(canvasId);
    if (voice?.delete(socket.id)) {
      if (voice.size === 0) this.voiceRooms.delete(canvasId);
      socket.leave(`voice_${canvasId}`);
      const user = socket.data.user as UserPayload;
      this.io.to(`canvas_${canvasId}`).emit('voice_user_left', {
        canvasId,
        socketId: socket.id,
        userId: user?.id,
      });
    }
  }

  private handleVoiceSignal(
    socket: Socket,
    data: {
      canvasId: string;
      targetSocketId?: string;
      targetUserId?: string;
      signalType: string;
      signalData?: any;
    }
  ) {
    const user = socket.data.user as UserPayload;
    const payload = {
      canvasId: data.canvasId,
      fromSocketId: socket.id,
      fromUserId: user.id,
      fromDisplayName: user.displayName,
      signalType: data.signalType,
      signalData: data.signalData,
    };

    if (data.targetSocketId) {
      this.io.to(data.targetSocketId).emit('voice_signal', payload);
    } else {
      socket.to(`canvas_${data.canvasId}`).emit('voice_signal', payload);
    }
  }

  private handleVoiceState(
    socket: Socket,
    data: { canvasId: string; isMuted: boolean; isSpeaking: boolean }
  ) {
    const state = this.voiceRooms.get(data.canvasId)?.get(socket.id);
    if (!state) return;
    state.isMuted = data.isMuted === true;
    state.isSpeaking = !state.isMuted && data.isSpeaking === true;
    const user = socket.data.user as UserPayload;
    this.io.to(`canvas_${data.canvasId}`).emit('voice_state', {
      canvasId: data.canvasId,
      socketId: socket.id,
      userId: user.id,
      displayName: user.displayName,
      ...state,
      inVoice: true,
    });
  }

  private handleStickerAdd(
    socket: Socket,
    data: { canvasId: string; sticker: CanvasSticker }
  ) {
    if (!data?.canvasId || !data.sticker?.id) return;
    if (this.isCanvasReadOnly(socket, data.canvasId)) {
      socket.emit('error', { code: 'PERMISSION_DENIED', message: '你在本畫布中為僅檢視權限，無法新增貼紙。' });
      return;
    }
    if (!this.canvasStickers.has(data.canvasId)) {
      this.canvasStickers.set(data.canvasId, new Map());
    }
    const map = this.canvasStickers.get(data.canvasId)!;
    map.set(data.sticker.id, data.sticker);

    // Broadcast to room
    this.io.to(`canvas_${data.canvasId}`).emit('sticker_added', {
      canvasId: data.canvasId,
      sticker: data.sticker,
    });
  }

  private handleStickerUpdate(
    socket: Socket,
    data: { canvasId: string; stickerId: string; updates: Partial<CanvasSticker> }
  ) {
    if (!data?.canvasId || !data.stickerId) return;
    if (this.isCanvasReadOnly(socket, data.canvasId)) {
      socket.emit('error', { code: 'PERMISSION_DENIED', message: '你在本畫布中為僅檢視權限，無法編輯貼紙。' });
      return;
    }
    const map = this.canvasStickers.get(data.canvasId);
    if (map && map.has(data.stickerId)) {
      const existing = map.get(data.stickerId)!;
      const updated = { ...existing, ...data.updates };
      map.set(data.stickerId, updated);

      this.io.to(`canvas_${data.canvasId}`).emit('sticker_updated', {
        canvasId: data.canvasId,
        stickerId: data.stickerId,
        updates: data.updates,
      });
    }
  }

  private handleStickerRemove(
    socket: Socket,
    data: { canvasId: string; stickerId: string }
  ) {
    if (!data?.canvasId || !data.stickerId) return;
    if (this.isCanvasReadOnly(socket, data.canvasId)) {
      socket.emit('error', { code: 'PERMISSION_DENIED', message: '你在本畫布中為僅檢視權限，無法刪除貼紙。' });
      return;
    }
    const map = this.canvasStickers.get(data.canvasId);
    if (map) {
      map.delete(data.stickerId);
      this.io.to(`canvas_${data.canvasId}`).emit('sticker_removed', {
        canvasId: data.canvasId,
        stickerId: data.stickerId,
      });
    }
  }

  public getOnlineUserCountByCanvas(): Map<string, number> {
    const result = new Map<string, number>();
    for (const id of this.roomMembers.keys()) result.set(id, this.getOnlineUserIds(id).size);
    return result;
  }

  private notifyModerators(canvasId: string, event: string, data: unknown) {
    const ownerId = getCanvasById(canvasId)?.ownerId;
    for (const [id, member] of this.roomMembers.get(canvasId) ?? []) {
      if (member.userId === ownerId || member.serverRole === 'admin') this.io.to(id).emit(event, data);
    }
  }

  public recordKnock(canvasId: string, user: UserPayload, isGuest: boolean, socket?: Socket) {
    const pending = this.pendingKnocks.get(canvasId) ?? new Map<string, RoomKnockRequest>();
    const existing = pending.get(user.id);
    const knock = existing ?? { canvasId, userId: user.id, displayName: user.displayName,
      avatarUrl: user.avatarUrl, isGuest, requestedAt: Date.now() };
    pending.set(user.id, knock);
    this.pendingKnocks.set(canvasId, pending);
    if (socket) {
      const waiting = this.knockSockets.get(knock) ?? new Set<string>();
      waiting.add(socket.id);
      this.knockSockets.set(knock, waiting);
      socket.emit('room_knock_pending', knock);
    }
    if (!existing) this.notifyModerators(canvasId, 'room_knock_request', knock);
  }

  public listPendingKnocks(canvasId: string): RoomKnockRequest[] {
    return Array.from(this.pendingKnocks.get(canvasId)?.values() ?? []);
  }

  private clearKnock(knock: RoomKnockRequest) {
    const { canvasId, userId } = knock;
    this.knockSockets.delete(knock);
    const pending = this.pendingKnocks.get(canvasId);
    pending?.delete(userId);
    if (!pending?.size) this.pendingKnocks.delete(canvasId);
    this.notifyModerators(canvasId, 'room_knocks_updated', { canvasId, knocks: this.listPendingKnocks(canvasId) });
  }

  public resolveKnock(canvasId: string, targetUserId: string, approve: boolean): { resolved: boolean; role?: CanvasRole } {
    const knock = this.pendingKnocks.get(canvasId)?.get(targetUserId);
    const canvas = getCanvasById(canvasId);
    if (!knock || !canvas) return { resolved: false };
    let role: CanvasRole | undefined;
    if (approve && !isUserBannedFromCanvas(canvas, targetUserId)) {
      if (!knock.isGuest) {
        role = (getCanvasMembership(canvasId, targetUserId) ??
          updateCanvasMemberRole(canvasId, targetUserId, canvas.defaultGuestRole ?? 'editor')).role;
      }
      const approved = this.approvedKnockUsers.get(canvasId) ?? new Set<string>();
      approved.add(targetUserId);
      this.approvedKnockUsers.set(canvasId, approved);
    } else approve = false;
    for (const id of this.knockSockets.get(knock) ?? []) {
      this.io.to(id).emit('room_knock_resolved', { canvasId, approved: approve });
    }
    this.clearKnock(knock);
    return { resolved: true, role };
  }

  public kickAndDisconnectUserFromCanvas(canvasId: string, targetUserId: string, reasonCode: string, message: string) {
    this.approvedKnockUsers.get(canvasId)?.delete(targetUserId);
    this.resolveKnock(canvasId, targetUserId, false);
    for (const [id, member] of this.roomMembers.get(canvasId) ?? []) {
      if (member.userId !== targetUserId || member.serverRole === 'admin') continue;
      const socket = this.io.sockets.sockets.get(id);
      if (!socket) continue;
      socket.emit('room_kicked', { canvasId, code: reasonCode, message });
      this.handleLeaveCanvas(socket, canvasId);
    }
  }

  public broadcastLayersPurged(canvasId: string, layerIds: string[], targetUserId: string) {
    for (const layerId of layerIds) {
      this.tileMerger.forgetLayer(layerId);
      this.io.to(`canvas_${canvasId}`).emit('layer_deleted', { canvasId, layerId, targetUserId });
    }
    this.broadcastLayers(canvasId);
  }

  public getOnlineUserIds(canvasId: string): Set<string> {
    const ids = new Set<string>();
    const membersMap = this.roomMembers.get(canvasId);
    if (membersMap) {
      for (const m of membersMap.values()) ids.add(m.userId);
    }
    return ids;
  }

  /**
   * Immediately reflects a canvas member role change on all online sockets (including multi-tab)
   * of that user, invalidates cached preview ACLs, and broadcasts the updated room state.
   */
  public syncMemberRole(canvasId: string, userId: string, role: CanvasRole): void {
    syncRoomMemberRole(this.io, this.roomMembers, canvasId, userId, role);
    this.broadcastRoomState(canvasId);
  }

  private highDepthEditable(canvasId: string) {
    return Array.from(this.roomMembers.get(canvasId)?.values() ?? []).every(m => m.supportsRgba16f !== false);
  }

  private broadcastRoomState(canvasId: string) {
    if (this.highDepthRooms.has(canvasId)) {
      const canvas = getCanvasById(canvasId);
      if (!canvas) return;
      const followers = this.buildFollowersByTarget(canvasId);
      const following = this.roomFollowTargets.get(canvasId);
      const members = Array.from(this.roomMembers.get(canvasId)?.values() ?? [], member => {
        const strokeCount = this.userStrokes.get(member.userId) ?? 0;
        return {
          ...member, strokeCount, level: calculatePainterLevel(strokeCount).level,
          followingUserId: following?.get(member.socketId) ?? null,
          followerCount: followers[member.userId]?.length ?? 0,
        };
      });
      const online = new Set(members.map(m => m.userId));
      const state: RoomStatePacket & { totalCanvasStrokes: number } = {
        type: 'ROOM_STATE', canvasId, latestSeq: canvas.latestSeq, members, mergesTiles: true,
        totalCanvasStrokes: this.canvasTotalStrokes.get(canvasId) ?? 0,
        colorDepth: 16, highColorDepthEditable: this.highDepthEditable(canvasId),
        offlineMembers: [],
      };
      try {
        state.offlineMembers = listCanvasRoster(canvasId, canvas.accessMode === 'invite' && !canvas.roomPassHash)
          .filter(m => !online.has(m.userId));
      } catch (err) {
        console.error('[Presence] Failed to list canvas members:', err);
      }
      this.io.to(`canvas_${canvasId}`).emit('room_state', state);
      return;
    }
    broadcastCanvasRoomState(
      this.io,
      {
        roomMembers: this.roomMembers,
        roomFollowTargets: this.roomFollowTargets,
        userStrokes: this.userStrokes,
        canvasTotalStrokes: this.canvasTotalStrokes,
      },
      canvasId,
    );
  }

  /**
   * Pushes the layer stack to a room after a REST mutation; sockets only hear about socket-side
   * changes otherwise, and ops on a layer a client has never heard of are silently dropped there.
   */
  public broadcastLayers(canvasId: string) {
    broadcastCanvasLayersSync(this.io, canvasId);
  }

  public broadcastLayerUpdated(layer: LayerModel, action: 'create' | 'update', byUser: string) {
    broadcastCanvasLayerUpdated(this.io, layer, action, byUser);
  }

  public broadcastCanvasCreated(canvas: CanvasModel, byUser: string) {
    broadcastCanvasCreatedEvent(this.io, canvas, byUser);
  }

  public broadcastCanvasUpdated(
    canvas: Pick<CanvasModel, 'id' | 'title' | 'bgColor' | 'accessMode' | 'updatedAt' |
      'visibility' | 'tags' | 'maxMembers' | 'defaultGuestRole' | 'requireApproval'>,
    byUser: string,
    includeRoomSettings = false
  ) {
    broadcastCanvasUpdatedEvent(this.io, canvas, byUser, includeRoomSettings);
  }

  public enforceRoomAccess(canvas: CanvasModel) {
    if (enforceCanvasRoomAccess(this.io, this.roomMembers, canvas)) {
      this.broadcastRoomState(canvas.id);
    }
  }

  public evictUserFromRoom(canvasId: string, targetUserId: string, code: string, message: string) {
    if (evictUserFromCanvasRoom(this.io, this.roomMembers, canvasId, targetUserId, code, message)) {
      this.broadcastRoomState(canvasId);
    }
  }

  /** Tells everyone in the room (the resizer's other tabs too) to rebuild the canvas at its new size */
  public broadcastCanvasResized(canvasId: string, width: number, height: number, shifted: boolean = false, offset?: { x: number; y: number }, canvasMode?: CanvasMode) {
    for (const layer of getLayersByCanvasId(canvasId)) this.tileMerger.forgetLayer(layer.id);
    if (canvasMode) {
      this.io.to(`canvas_${canvasId}`).emit('canvas_resized', {
        canvasId, width, height, canvasMode,
        ...(shifted ? { shifted: true } : {}),
        ...(offset && (offset.x || offset.y) ? { offsetX: offset.x, offsetY: offset.y } : {}),
      });
      return;
    }
    broadcastCanvasResizedEvent(this.io, canvasId, width, height, shifted, offset);
  }

  /** Drops all realtime state of a deleted canvas */
  public closeRoom(canvasId: string) {
    for (const knock of this.listPendingKnocks(canvasId)) this.knockSockets.delete(knock);
    this.pendingKnocks.delete(canvasId);
    this.approvedKnockUsers.delete(canvasId);
    this.io.emit('canvas_deleted', { canvasId });
    this.io.in(`canvas_${canvasId}`).socketsLeave(`canvas_${canvasId}`);
    this.highDepthRooms.delete(canvasId);
    this.roomMembers.delete(canvasId);
    this.canvasStickers.delete(canvasId);
    this.voiceRooms.delete(canvasId);
    this.roomFollowTargets.delete(canvasId);
    this.roomLatestCameras.delete(canvasId);
    this.roomTimers.delete(canvasId);
    this.roomPolls.delete(canvasId);
    this.restoreStrokeTotals();
    for (const key of this.drawClocks.keys()) if (key.startsWith(`${canvasId}|`)) this.drawClocks.delete(key);
  }

  // ============================================================================
  // Phase 5 (Collab 2.0): Follow Camera, Tool Presence, Grid Slots, Room Swatches & Reference Board
  // ============================================================================

  private getCollabActorRole(canvasId: string, socket: Socket): RoomCollabActorRole {
    return resolveCollabActorRole(canvasId, socket);
  }

  private buildFollowersByTarget(canvasId: string): Record<string, string[]> {
    return buildCanvasFollowersByTarget(this.roomFollowTargets, this.roomMembers, canvasId);
  }

  private broadcastFollowState(canvasId: string): void {
    broadcastCanvasFollowState(this.io, this.roomFollowTargets, this.roomMembers, canvasId);
  }

  private handleViewportSync(
    socket: Socket,
    data: { canvasId: string; camera: Partial<ViewportCameraState>; activeTool?: string }
  ): void {
    const user = socket.data.user as UserPayload | undefined;
    if (!user?.id || !data?.canvasId) return;
    const camera = sanitizeViewportCamera(data.camera);
    if (!camera) return;

    let cameras = this.roomLatestCameras.get(data.canvasId);
    if (!cameras) {
      cameras = new Map();
      this.roomLatestCameras.set(data.canvasId, cameras);
    }
    cameras.set(user.id, camera);

    const activeTool =
      typeof data.activeTool === 'string' && data.activeTool.trim()
        ? data.activeTool.trim().slice(0, 48)
        : undefined;
    if (activeTool) {
      const member = this.roomMembers.get(data.canvasId)?.get(socket.id);
      if (member && member.activeTool !== activeTool) {
        member.activeTool = activeTool;
        const toolPacket: MemberToolUpdatePacket = {
          canvasId: data.canvasId,
          socketId: socket.id,
          userId: user.id,
          activeTool,
        };
        this.io.to(`canvas_${data.canvasId}`).emit('member_tool_update', toolPacket);
      }
    }

    const packet: MemberViewportPacket = {
      canvasId: data.canvasId,
      userId: user.id,
      socketId: socket.id,
      camera,
      ...(activeTool ? { activeTool } : {}),
    };
    socket.to(`canvas_${data.canvasId}`).emit('member_viewport', packet);
  }

  private handleMemberTool(socket: Socket, data: { canvasId: string; activeTool: string }): void {
    const user = socket.data.user as UserPayload | undefined;
    if (!user?.id || !data?.canvasId || typeof data.activeTool !== 'string') return;
    const activeTool = data.activeTool.trim().slice(0, 48);
    if (!activeTool) return;
    const member = this.roomMembers.get(data.canvasId)?.get(socket.id);
    if (!member || member.activeTool === activeTool) return;
    member.activeTool = activeTool;
    const packet: MemberToolUpdatePacket = {
      canvasId: data.canvasId,
      socketId: socket.id,
      userId: user.id,
      activeTool,
    };
    this.io.to(`canvas_${data.canvasId}`).emit('member_tool_update', packet);
  }

  private handleFollowTarget(socket: Socket, data: { canvasId: string; targetUserId: string | null }): void {
    const user = socket.data.user as UserPayload | undefined;
    if (!user?.id || !data?.canvasId) return;
    let followMap = this.roomFollowTargets.get(data.canvasId);
    if (!followMap) {
      followMap = new Map();
      this.roomFollowTargets.set(data.canvasId, followMap);
    }

    const target = typeof data.targetUserId === 'string' && data.targetUserId.trim() ? data.targetUserId.trim() : null;
    if (!target || target === user.id) {
      followMap.delete(socket.id);
      this.broadcastFollowState(data.canvasId);
      return;
    }

    const membersMap = this.roomMembers.get(data.canvasId);
    const targetMember = membersMap ? [...membersMap.values()].find((m) => m.userId === target) : undefined;
    if (!targetMember) {
      followMap.delete(socket.id);
      this.broadcastFollowState(data.canvasId);
      return;
    }

    followMap.set(socket.id, target);
    this.broadcastFollowState(data.canvasId);

    const latestCamera = this.roomLatestCameras.get(data.canvasId)?.get(target);
    if (latestCamera) {
      const snapPacket: MemberViewportPacket = {
        canvasId: data.canvasId,
        userId: target,
        socketId: targetMember.socketId,
        camera: latestCamera,
        activeTool: targetMember.activeTool,
      };
      socket.emit('member_viewport', snapPacket);
    }
  }

  private handleGridConfigUpdate(
    socket: Socket,
    data: { canvasId: string; enabled?: boolean; rows?: number; cols?: number; showLabels?: boolean; clearSlots?: boolean }
  ): void {
    const role = this.getCollabActorRole(data.canvasId, socket);
    if (!canManageRoomCollab(role)) {
      socket.emit('collab_error', { code: 'PERMISSION_DENIED', scope: 'grid', message: '僅房主或管理員可設定分格模式' });
      return;
    }
    const current = getCanvasCollabState(data.canvasId).grid;
    const nextGrid: CanvasGridConfig = normalizeGridConfig({
      ...current,
      enabled: data.enabled !== undefined ? Boolean(data.enabled) : current.enabled,
      rows: data.rows !== undefined ? Number(data.rows) : current.rows,
      cols: data.cols !== undefined ? Number(data.cols) : current.cols,
      showLabels: data.showLabels !== undefined ? Boolean(data.showLabels) : current.showLabels,
      slots: data.clearSlots ? [] : current.slots,
      updatedAt: Date.now(),
    });
    const saved = saveCanvasGridConfig(data.canvasId, nextGrid);
    this.io.to(`canvas_${data.canvasId}`).emit('grid_state_updated', {
      canvasId: data.canvasId,
      grid: saved,
    });
  }

  private handleGridSlotClaim(
    socket: Socket,
    data: { canvasId: string; slotIndex: number; label?: string; force?: boolean }
  ): void {
    const user = socket.data.user as UserPayload | undefined;
    const role = this.getCollabActorRole(data.canvasId, socket);
    if (!user?.id || !canEditRoomCollab(role)) {
      socket.emit('collab_error', { code: 'PERMISSION_DENIED', scope: 'grid', message: '目前身分無法認領分格' });
      return;
    }
    const current = getCanvasCollabState(data.canvasId).grid;
    const result = claimGridSlot(
      current,
      Math.floor(Number(data.slotIndex)),
      {
        userId: user.id,
        displayName: user.displayName,
        color: socket.data.color || '#6366F1',
        label: data.label,
      },
      { force: Boolean(data.force) && canManageRoomCollab(role) }
    );
    if (!result.ok) {
      socket.emit('collab_error', {
        code: result.reason?.toUpperCase() || 'CLAIM_FAILED',
        scope: 'grid',
        message: result.reason === 'already_claimed' ? '此分格已被其他成員認領' : '無法認領此分格',
      });
      return;
    }
    const saved = saveCanvasGridConfig(data.canvasId, result.config);
    this.io.to(`canvas_${data.canvasId}`).emit('grid_state_updated', {
      canvasId: data.canvasId,
      grid: saved,
    });
  }

  private handleGridSlotRelease(socket: Socket, data: { canvasId: string; slotIndex: number }): void {
    const user = socket.data.user as UserPayload | undefined;
    const role = this.getCollabActorRole(data.canvasId, socket);
    if (!user?.id || !canEditRoomCollab(role)) {
      socket.emit('collab_error', { code: 'PERMISSION_DENIED', scope: 'grid', message: '目前身分無法釋放分格' });
      return;
    }
    const current = getCanvasCollabState(data.canvasId).grid;
    const result = releaseGridSlot(current, Math.floor(Number(data.slotIndex)), {
      userId: user.id,
      canForce: canManageRoomCollab(role),
    });
    if (!result.ok) {
      socket.emit('collab_error', {
        code: result.reason?.toUpperCase() || 'RELEASE_FAILED',
        scope: 'grid',
        message: result.reason === 'not_owner' ? '僅認領者本人或管理員可釋放此分格' : '無法釋放此分格',
      });
      return;
    }
    const saved = saveCanvasGridConfig(data.canvasId, result.config);
    this.io.to(`canvas_${data.canvasId}`).emit('grid_state_updated', {
      canvasId: data.canvasId,
      grid: saved,
    });
  }

  private handleRoomSwatchAdd(socket: Socket, data: { canvasId: string; hex: string; name?: string }): void {
    const user = socket.data.user as UserPayload | undefined;
    const role = this.getCollabActorRole(data.canvasId, socket);
    if (!user?.id || !canEditRoomCollab(role)) {
      socket.emit('collab_error', { code: 'PERMISSION_DENIED', scope: 'swatches', message: '目前身分無法新增房間色票' });
      return;
    }
    const current = getCanvasCollabState(data.canvasId).swatches;
    const result = addRoomSwatch(current, {
      id: nanoid(10),
      hex: data.hex,
      name: data.name,
      addedBy: user.id,
      addedByName: user.displayName,
    });
    if (!result.ok) {
      socket.emit('collab_error', {
        code: result.reason?.toUpperCase() || 'SWATCH_ADD_FAILED',
        scope: 'swatches',
        message: result.reason === 'duplicate' ? '房間色票已存在相同顏色' : '無法新增房間色票',
      });
      return;
    }
    const saved = saveCanvasRoomSwatches(data.canvasId, result.swatches);
    this.io.to(`canvas_${data.canvasId}`).emit('room_swatches_updated', {
      canvasId: data.canvasId,
      swatches: saved,
    });
  }

  private handleRoomSwatchRemove(socket: Socket, data: { canvasId: string; swatchId: string }): void {
    const user = socket.data.user as UserPayload | undefined;
    const role = this.getCollabActorRole(data.canvasId, socket);
    if (!user?.id || !canEditRoomCollab(role)) {
      socket.emit('collab_error', { code: 'PERMISSION_DENIED', scope: 'swatches', message: '目前身分無法刪除房間色票' });
      return;
    }
    const current = getCanvasCollabState(data.canvasId).swatches;
    const result = removeRoomSwatch(current, data.swatchId, {
      userId: user.id,
      canForce: canManageRoomCollab(role),
    });
    if (!result.ok) {
      socket.emit('collab_error', {
        code: result.reason?.toUpperCase() || 'SWATCH_REMOVE_FAILED',
        scope: 'swatches',
        message: result.reason === 'forbidden' ? '僅新增者或管理員可刪除此色票' : '找不到指定色票',
      });
      return;
    }
    const saved = saveCanvasRoomSwatches(data.canvasId, result.swatches);
    this.io.to(`canvas_${data.canvasId}`).emit('room_swatches_updated', {
      canvasId: data.canvasId,
      swatches: saved,
    });
  }

  private handleRoomRefAdd(
    socket: Socket,
    data: {
      canvasId: string;
      title?: string;
      imageDataUrl: string;
      x?: number;
      y?: number;
      width?: number;
      height?: number;
      scale?: number;
      rotation?: number;
      opacity?: number;
    }
  ): void {
    const user = socket.data.user as UserPayload | undefined;
    const role = this.getCollabActorRole(data.canvasId, socket);
    const canManage = canManageRoomCollab(role);
    if (!user?.id || !canEditRoomCollab(role)) {
      socket.emit('collab_error', { code: 'PERMISSION_DENIED', scope: 'referenceBoard', message: '目前身分無法新增共用參考圖' });
      return;
    }
    const board = getCanvasCollabState(data.canvasId).referenceBoard;
    if (board.lockedByAdmin && !canManage) {
      socket.emit('collab_error', { code: 'BOARD_LOCKED', scope: 'referenceBoard', message: '管理員已鎖定共用參考圖板' });
      return;
    }
    if (board.items.length >= MAX_ROOM_REFERENCE_ITEMS) {
      socket.emit('collab_error', { code: 'LIMIT_REACHED', scope: 'referenceBoard', message: '共用參考圖已達數量上限' });
      return;
    }
    const maxZ = board.items.reduce((acc, it) => Math.max(acc, it.zIndex), 0);
    const item = normalizeReferenceItem({
      id: nanoid(10),
      title: data.title,
      imageDataUrl: data.imageDataUrl,
      x: data.x ?? 16 + (board.items.length % 4) * 24,
      y: data.y ?? 16 + (board.items.length % 4) * 24,
      width: data.width ?? 240,
      height: data.height ?? 180,
      scale: data.scale ?? 1,
      rotation: data.rotation ?? 0,
      opacity: data.opacity ?? 1,
      zIndex: maxZ + 1,
      locked: false,
      addedBy: user.id,
      addedByName: user.displayName,
      updatedAt: Date.now(),
    });
    if (!item) {
      socket.emit('collab_error', { code: 'INVALID_IMAGE', scope: 'referenceBoard', message: '參考圖格式不支援或超過檔案大小上限' });
      return;
    }
    const saved = saveCanvasReferenceBoard(data.canvasId, {
      ...board,
      items: [...board.items, item],
      updatedAt: Date.now(),
    });
    this.io.to(`canvas_${data.canvasId}`).emit('room_ref_board_updated', {
      canvasId: data.canvasId,
      board: saved,
    });
  }

  private handleRoomRefUpdate(
    socket: Socket,
    data: { canvasId: string; itemId: string; updates: Partial<RoomReferenceItem> }
  ): void {
    const user = socket.data.user as UserPayload | undefined;
    const role = this.getCollabActorRole(data.canvasId, socket);
    const canManage = canManageRoomCollab(role);
    if (!user?.id || !canEditRoomCollab(role)) {
      socket.emit('collab_error', { code: 'PERMISSION_DENIED', scope: 'referenceBoard', message: '目前身分無法編輯共用參考圖' });
      return;
    }
    const board = getCanvasCollabState(data.canvasId).referenceBoard;
    if (board.lockedByAdmin && !canManage) {
      socket.emit('collab_error', { code: 'BOARD_LOCKED', scope: 'referenceBoard', message: '管理員已鎖定共用參考圖板' });
      return;
    }
    const existing = board.items.find((it) => it.id === data.itemId);
    if (!existing) return;
    if (existing.locked && !canManage) {
      socket.emit('collab_error', { code: 'ITEM_LOCKED', scope: 'referenceBoard', message: '此參考圖已被鎖定' });
      return;
    }
    const u = data.updates || {};
    const merged = normalizeReferenceItem({
      ...existing,
      title: u.title !== undefined ? u.title : existing.title,
      x: u.x !== undefined ? u.x : existing.x,
      y: u.y !== undefined ? u.y : existing.y,
      width: u.width !== undefined ? u.width : existing.width,
      height: u.height !== undefined ? u.height : existing.height,
      scale: u.scale !== undefined ? u.scale : existing.scale,
      rotation: u.rotation !== undefined ? u.rotation : existing.rotation,
      opacity: u.opacity !== undefined ? u.opacity : existing.opacity,
      zIndex: u.zIndex !== undefined ? u.zIndex : existing.zIndex,
      locked: canManage && u.locked !== undefined ? Boolean(u.locked) : existing.locked,
      updatedAt: Date.now(),
    });
    if (!merged) return;
    const saved = saveCanvasReferenceBoard(data.canvasId, {
      ...board,
      items: board.items.map((it) => (it.id === existing.id ? merged : it)),
      updatedAt: Date.now(),
    });
    this.io.to(`canvas_${data.canvasId}`).emit('room_ref_board_updated', {
      canvasId: data.canvasId,
      board: saved,
    });
  }

  private handleRoomRefRemove(socket: Socket, data: { canvasId: string; itemId: string }): void {
    const user = socket.data.user as UserPayload | undefined;
    const role = this.getCollabActorRole(data.canvasId, socket);
    const canManage = canManageRoomCollab(role);
    if (!user?.id || !canEditRoomCollab(role)) {
      socket.emit('collab_error', { code: 'PERMISSION_DENIED', scope: 'referenceBoard', message: '目前身分無法刪除共用參考圖' });
      return;
    }
    const board = getCanvasCollabState(data.canvasId).referenceBoard;
    if (board.lockedByAdmin && !canManage) {
      socket.emit('collab_error', { code: 'BOARD_LOCKED', scope: 'referenceBoard', message: '管理員已鎖定共用參考圖板' });
      return;
    }
    const existing = board.items.find((it) => it.id === data.itemId);
    if (!existing) return;
    if (existing.addedBy !== user.id && !canManage) {
      socket.emit('collab_error', { code: 'FORBIDDEN', scope: 'referenceBoard', message: '僅新增者或管理員可刪除此參考圖' });
      return;
    }
    const saved = saveCanvasReferenceBoard(data.canvasId, {
      ...board,
      items: board.items.filter((it) => it.id !== existing.id),
      updatedAt: Date.now(),
    });
    this.io.to(`canvas_${data.canvasId}`).emit('room_ref_board_updated', {
      canvasId: data.canvasId,
      board: saved,
    });
  }

  private handleRoomRefLock(socket: Socket, data: { canvasId: string; lockedByAdmin: boolean }): void {
    const role = this.getCollabActorRole(data.canvasId, socket);
    if (!canManageRoomCollab(role)) {
      socket.emit('collab_error', { code: 'PERMISSION_DENIED', scope: 'referenceBoard', message: '僅房主或管理員可切換參考圖板鎖定' });
      return;
    }
    const board = getCanvasCollabState(data.canvasId).referenceBoard;
    const saved = saveCanvasReferenceBoard(data.canvasId, {
      ...board,
      lockedByAdmin: Boolean(data.lockedByAdmin),
      updatedAt: Date.now(),
    });
    this.io.to(`canvas_${data.canvasId}`).emit('room_ref_board_updated', {
      canvasId: data.canvasId,
      board: saved,
    });
  }

  // ============================================================================
  // Phase 3.1: Room Floating Timer & Live Poll
  // ============================================================================

  private consumeCollabActionLimit(socket: Socket, scope: 'timer' | 'poll'): boolean {
    const limit = this.socketLimits.get(socket.id)?.collabAction.consume(socket.id);
    if (!limit) return false;
    if (!limit.allowed) {
      socket.emit('collab_error', {
        code: 'RATE_LIMITED',
        scope,
        message: '操作過於頻繁，請稍後再試',
        retryAfterSeconds: limit.retryAfterSeconds,
      });
      return false;
    }
    return true;
  }

  private handleRoomTimerUpdate(socket: Socket, data: RoomTimerUpdatePayload): void {
    if (!this.consumeCollabActionLimit(socket, 'timer')) return;
    const user = socket.data.user as UserPayload | undefined;
    const role = this.getCollabActorRole(data.canvasId, socket);
    const canEdit = Boolean(user?.id) && canEditRoomCollab(role);
    const canManage = canManageRoomCollab(role);
    const current = this.roomTimers.get(data.canvasId) ?? null;

    const result = applyRoomTimerAction({
      current,
      action: data.action,
      actor: {
        userId: user?.id || '',
        displayName: user?.displayName || '畫師',
      },
      canEdit,
      canManage,
      title: data.title,
      durationSec: data.durationSec,
      soundEnabled: data.soundEnabled,
      idGen: () => `timer_${nanoid(8)}`,
    });

    if (!result.ok) {
      socket.emit('collab_error', {
        code: result.errorCode || 'TIMER_ERROR',
        scope: 'timer',
        message: result.errorMessage || '無法更新房間計時器',
      });
      return;
    }

    if (result.state) {
      this.roomTimers.set(data.canvasId, result.state);
    } else {
      this.roomTimers.delete(data.canvasId);
    }

    this.io.to(`canvas_${data.canvasId}`).emit('room_timer_state', {
      canvasId: data.canvasId,
      timer: result.state,
    });
  }

  private handleRoomPollCreate(socket: Socket, data: RoomPollCreatePayload): void {
    if (!this.consumeCollabActionLimit(socket, 'poll')) return;
    const user = socket.data.user as UserPayload | undefined;
    const role = this.getCollabActorRole(data.canvasId, socket);
    const canEdit = Boolean(user?.id) && canEditRoomCollab(role);
    const canManage = canManageRoomCollab(role);
    const current = this.roomPolls.get(data.canvasId) ?? null;

    const result = createRoomPoll({
      current,
      question: data.question,
      options: data.options,
      multiSelect: data.multiSelect,
      anonymous: data.anonymous,
      durationSec: data.durationSec,
      actor: {
        userId: user?.id || '',
        displayName: user?.displayName || '畫師',
      },
      canEdit,
      canManage,
      idGen: () => `poll_${nanoid(8)}`,
    });

    if (!result.ok || !result.state) {
      socket.emit('collab_error', {
        code: result.errorCode || 'POLL_CREATE_ERROR',
        scope: 'poll',
        message: result.errorMessage || '無法發起投票',
      });
      return;
    }

    this.roomPolls.set(data.canvasId, result.state);
    this.io.to(`canvas_${data.canvasId}`).emit('room_poll_state', {
      canvasId: data.canvasId,
      poll: result.state,
    });
  }

  private handleRoomPollVote(socket: Socket, data: RoomPollVotePayload): void {
    if (!this.consumeCollabActionLimit(socket, 'poll')) return;
    const user = socket.data.user as UserPayload | undefined;
    const role = this.getCollabActorRole(data.canvasId, socket);
    const canVote = Boolean(user?.id) && canEditRoomCollab(role);
    const current = this.roomPolls.get(data.canvasId) ?? null;

    const result = applyRoomPollVote({
      current,
      pollId: data.pollId,
      voterId: user?.id || '',
      optionIds: data.optionIds,
      canVote,
    });

    if (!result.ok) {
      if (result.state && current && result.state.status === 'closed' && current.status === 'open') {
        this.roomPolls.set(data.canvasId, result.state);
        this.io.to(`canvas_${data.canvasId}`).emit('room_poll_state', {
          canvasId: data.canvasId,
          poll: result.state,
        });
      }
      socket.emit('collab_error', {
        code: result.errorCode || 'POLL_VOTE_ERROR',
        scope: 'poll',
        message: result.errorMessage || '無法投票',
      });
      return;
    }

    if (result.state) {
      this.roomPolls.set(data.canvasId, result.state);
      this.io.to(`canvas_${data.canvasId}`).emit('room_poll_state', {
        canvasId: data.canvasId,
        poll: result.state,
      });
    }
  }

  private handleRoomPollClose(socket: Socket, data: RoomPollClosePayload): void {
    if (!this.consumeCollabActionLimit(socket, 'poll')) return;
    const user = socket.data.user as UserPayload | undefined;
    const role = this.getCollabActorRole(data.canvasId, socket);
    const canManage = canManageRoomCollab(role);
    const current = this.roomPolls.get(data.canvasId) ?? null;

    const result = closeRoomPoll({
      current,
      pollId: data.pollId,
      actorUserId: user?.id || '',
      canManage,
    });

    if (!result.ok || !result.state) {
      socket.emit('collab_error', {
        code: result.errorCode || 'POLL_CLOSE_ERROR',
        scope: 'poll',
        message: result.errorMessage || '無法結束投票',
      });
      return;
    }

    this.roomPolls.set(data.canvasId, result.state);
    this.io.to(`canvas_${data.canvasId}`).emit('room_poll_state', {
      canvasId: data.canvasId,
      poll: result.state,
    });
  }

  public disconnectUser(userId: string): void {
    for (const socket of this.io.sockets.sockets.values()) {
      if (socket.data.user?.id === userId) socket.disconnect(true);
    }
  }

  public getConnectedClientsCount(): number {
    return this.io.engine.clientsCount;
  }
}
