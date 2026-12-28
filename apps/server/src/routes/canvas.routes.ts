import { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { findUserById, findUserByUsername, promoteGuestToMember, verifyPassword } from '../services/auth.service';
import {
  AddCanvasMemberDto,
  canManageCanvasMemberRole,
  CanvasModel,
  CanvasSnapshotBundle,
  CreateCanvasDto,
  encodePacket,
  isAssignableCanvasRole,
  JoinCanvasDto,
  MemberRoleManageDenialReason,
  optimizeTileForStream,
  UpdateCanvasDto,
  UpdateCanvasMemberRoleDto,
  UserPayload,
} from '@atelier/shared';
import {
  banCanvasUser,
  isUserBannedFromCanvas,
  listPublicRooms,
  purgeCanvasMemberLayers,
  RoomAdmissionError,
  unbanCanvasUser,
  createCanvas,
  deleteCanvas,
  getCanvasById,
  getCanvasMembership,
  hasCanvasGroupAccess,
  InvalidRoomPasswordError,
  joinCanvas,
  listCanvasMembers,
  listCanvases,
  removeCanvasMember,
  resizeCanvasWithShift,
  updateCanvas,
  updateCanvasMemberRole,
  WhitelistRequiredError,
} from '../services/canvas.service';
import { getLayersByCanvasId } from '../services/layer.service';
import { getCanvasCollabState } from '../services/collab-room.service';
import {
  autoCreateCheckpoint,
  getCanvasOpParticipants,
  getLatestSnapshot,
  getOpsPage,
  getOpsSince,
  saveSnapshot,
} from '../services/snapshot.service';
import { SlidingWindowRateLimiter } from '../utils/rate-limiter';
import { getClientIp, sendRateLimit } from '../utils/http-rate-limit';

// Clients only need to know a room is locked, never the password hash itself
const toPublic = ({ bannedUsers, ...c }: CanvasModel) => ({ ...c, roomPassHash: null, hasPassword: Boolean(c.roomPassHash) });
const ROOM_BANNED = { code: 'ROOM_BANNED', error: '您已被此房間封鎖，無法進入' };
const ROOM_LOCKED = { error: '此畫布已設有房間密碼，請先輸入密碼', code: 'PASSWORD_REQUIRED' };
const ROOM_WHITELIST = { error: '此畫布僅限白名單成員進入', code: 'WHITELIST_REQUIRED' };

/**
 * Reads of a restricted room's content (layers, snapshot, ops):
 * - Whitelist room: only its owner, a server admin, or a listed canvas member.
 * - Password room: its owner, a server admin, a member, or anyone sending the room password in `X-Room-Password`.
 */
export async function canReadCanvas(
  fastify: FastifyInstance, request: FastifyRequest, reply: FastifyReply, canvas: CanvasModel, allowMetadata = false,
): Promise<boolean> {
  const isWhitelist = canvas.accessMode === 'whitelist';
  const hasPasswordLock = Boolean(canvas.roomPassHash) || canvas.accessMode === 'password';
  if (!isWhitelist && !hasPasswordLock && !canvas.requireApproval) return true;
  const auth = request.headers.authorization;
  if (auth) {
    try {
      const { id } = fastify.jwt.verify<UserPayload>(auth.replace('Bearer ', ''));
      // Re-read the account like `authenticate`: a frozen or demoted user loses access at once
      const user = findUserById(id);
      if (user?.isActive && (user.serverRole === 'admin' || canvas.ownerId === user.id ||
        getCanvasMembership(canvas.id, user.id) || (!isWhitelist && hasCanvasGroupAccess(canvas.group?.id, user.id)))) {
        return true;
      }
    } catch {
      // bad token: fall through to the password header
    }
  }
  if (canvas.requireApproval && !isWhitelist) {
    if (!allowMetadata) reply.code(403).send({ code: 'APPROVAL_REQUIRED', error: '此房間需要房主核准才能進入' });
    return false;
  }
  if (isWhitelist) {
    if (!allowMetadata) reply.code(403).send(ROOM_WHITELIST);
    return false;
  }
  const header = request.headers['x-room-password'];
  const limiter = fastify.roomPasswordLimiter;
  const key = `${getClientIp(request)}:${canvas.id}`;
  const limit = limiter.check(key);
  if (!limit.allowed) {
    sendRateLimit(reply, limit.retryAfterSeconds);
    return false;
  }

  if (typeof header === 'string') {
    const attempt = limiter.reserve(key);
    if (!attempt.allowed) {
      sendRateLimit(reply, attempt.retryAfterSeconds);
      return false;
    }
    try {
      let password = header;
      try {
        password = decodeURIComponent(header);
      } catch {
        // Use the original password when it is not URI-encoded.
      }
      if (canvas.roomPassHash && await verifyPassword(password, canvas.roomPassHash)) {
        limiter.clear(key);
        return true;
      }
      limiter.record(key);
    } finally {
      attempt.release();
    }
  }
  if (!allowMetadata) reply.code(403).send(ROOM_LOCKED);
  return false;
}

// Register the lobby alongside the existing prefixed canvas routes, including the
// shared access guard for sibling layer endpoints registered by the application.
export const canvasRoutes: FastifyPluginAsync<{ prefix?: string }> = async (app, options) => {
  const limiter = new SlidingWindowRateLimiter({ windowMs: 60_000, max: 60 });
  app.get('/api/rooms/public', async (request, reply) => {
    const limit = limiter.consume(getClientIp(request));
    if (!limit.allowed) return sendRateLimit(reply, limit.retryAfterSeconds);
    const { q, tag, availableOnly, noPasswordOnly } = request.query as Record<string, unknown>;
    return { rooms: listPublicRooms(app.roomManager.getOnlineUserCountByCanvas(), {
      query: typeof q === 'string' ? q : undefined, tag: typeof tag === 'string' ? tag : undefined,
      availableOnly: availableOnly === 'true' || availableOnly === '1',
      noPasswordOnly: noPasswordOnly === 'true' || noPasswordOnly === '1',
    }) };
  });

  app.addHook('onRequest', async (request, reply) => {
    const route = request.routeOptions.url;
    if (!route?.startsWith('/api/canvases/:id') || !request.headers.authorization) return;
    const { id } = request.params as { id: string };
    let payload: UserPayload;
    try {
      payload = app.jwt.verify<UserPayload>(request.headers.authorization.replace(/^Bearer\s+/i, ''));
    } catch { return; }
    const canvas = getCanvasById(id);
    if (!canvas || payload.id === canvas.ownerId) return;
    const layerWrite = route.includes('/:id/layers') && request.method !== 'GET';
    const banned = isUserBannedFromCanvas(canvas, payload.id);
    if (!banned && !layerWrite) return;
    if (findUserById(payload.id)?.serverRole === 'admin') return;
    if (banned) return reply.code(403).send(ROOM_BANNED);
    const member = getCanvasMembership(id, payload.id);
    if (member?.role === 'viewer' || (!member && (canvas.visibility === 'public' || canvas.requireApproval))) {
      return reply.code(403).send({ error: '請先取得畫布編輯權限' });
    }
  });
  await app.register(canvasEndpoints, { prefix: options.prefix });
};
Object.defineProperty(canvasRoutes, Symbol.for('skip-override'), { value: true });

const canvasEndpoints: FastifyPluginAsync = async (fastify) => {
  type Target = { id: string; userId: string };
  const governance = {
    preHandler: [fastify.authenticate, async (request: FastifyRequest, reply: FastifyReply) => {
      const { id } = request.params as { id: string };
      const actor = request.user as UserPayload;
      const canvas = getCanvasById(id);
      if (!canvas) return reply.code(404).send({ error: '畫布不存在' });
      if (actor.id !== canvas.ownerId && actor.serverRole !== 'admin') {
        return reply.code(403).send({ error: '僅房主或伺服器管理員可執行此操作' });
      }
    }],
  };

  fastify.post<{ Params: { id: string }; Body: { userId: string; displayName?: string } }>(
    '/:id/ban', governance, async (request, reply) => {
      const { id } = request.params;
      const { userId, displayName } = request.body ?? {};
      if (typeof userId !== 'string' || !userId.trim()) return reply.code(400).send({ error: '請指定成員' });
      const target = findUserById(userId);
      if (userId === getCanvasById(id)?.ownerId || target?.serverRole === 'admin') {
        return reply.code(403).send({ error: '不可封鎖房主或伺服器管理員' });
      }
      const updated = banCanvasUser(id, userId, (request.user as UserPayload).id,
        target?.displayName ?? (typeof displayName === 'string' ? displayName.slice(0, 80) : undefined));
      fastify.roomManager.kickAndDisconnectUserFromCanvas(id, userId, ROOM_BANNED.code, ROOM_BANNED.error);
      return { success: true, bannedUsers: updated.bannedUsers };
    });

  fastify.delete<{ Params: Target }>('/:id/ban/:userId', governance, async (request, reply) => {
    const { id, userId } = request.params;
    if (userId === getCanvasById(id)?.ownerId) return reply.code(403).send({ error: '不可對房主操作' });
    return { success: true, bannedUsers: unbanCanvasUser(id, userId).bannedUsers };
  });

  fastify.post<{ Params: Target }>('/:id/members/:userId/purge-layers', governance, async (request, reply) => {
    const { id, userId } = request.params;
    if (userId === getCanvasById(id)?.ownerId) return reply.code(403).send({ error: '不可清除房主圖層' });
    const deletedLayerIds = purgeCanvasMemberLayers(id, userId);
    fastify.roomManager.broadcastLayersPurged(id, deletedLayerIds, userId);
    return { deletedLayerIds };
  });

  fastify.get<{ Params: { id: string } }>('/:id/knocks', governance, async request =>
    ({ knocks: fastify.roomManager.listPendingKnocks(request.params.id) }));
  fastify.post<{ Params: Target; Body: { approve: boolean } }>('/:id/knocks/:userId/resolve', governance,
    async (request, reply) => {
      if (typeof request.body?.approve !== 'boolean') return reply.code(400).send({ error: '請指定是否核准' });
      return fastify.roomManager.resolveKnock(request.params.id, request.params.userId, request.body.approve);
    });


  // GET /api/canvases - List all canvases (accessible by everyone or guests)
  fastify.get('/', async () => {
    return { canvases: listCanvases().map(toPublic) };
  });

  // POST /api/canvases - Create a new canvas (creator automatically becomes room owner/admin)
  const createOptions = {
    preHandler: [fastify.authenticate],
    handler: async (request: FastifyRequest<{ Body: CreateCanvasDto }>, reply: FastifyReply) => {
      let user = request.user as UserPayload;
      const dto: CreateCanvasDto = request.body || { title: '未命名畫布' };

      try {
        let promotedToken: string | undefined;
        if (user.serverRole === 'guest') {
          const promoted = promoteGuestToMember(user.id);
          if (promoted) {
            user = promoted;
            promotedToken = fastify.jwt.sign({
              id: user.id,
              username: user.username,
              displayName: user.displayName,
              serverRole: user.serverRole,
            });
          }
        }
        const canvas = await createCanvas(user.id, {
          ...dto,
          colorDepth: dto.colorDepth === 16 ? 16 : 8,
          colorSpace: dto.colorSpace === 'display-p3' ? 'display-p3' : 'srgb',
        });
        const layers = getLayersByCanvasId(canvas.id);
        const membership = getCanvasMembership(canvas.id, user.id);
        const publicCanvas = toPublic(canvas);
        fastify.roomManager.broadcastCanvasCreated(publicCanvas, user.id);
        return reply.code(201).send({
          canvas: publicCanvas,
          layers,
          myMembership: membership,
          ...(promotedToken ? { token: promotedToken, user } : {}),
        });
      } catch (err: any) {
        return reply.code(400).send({ error: err.message });
      }
    },
  };
  fastify.post<{ Body: CreateCanvasDto }>('/', createOptions);
  fastify.post<{ Body: CreateCanvasDto }>('/grouped', createOptions);

  // GET /api/canvases/:id - Get canvas details and layer list
  fastify.get<{ Params: { id: string } }>('/:id', async (request, reply) => {
    const { id } = request.params;
    const canvas = getCanvasById(id);
    if (!canvas) {
      return reply.code(404).send({ error: '畫布不存在' });
    }

    // A locked room's details stay public (title, size, hasPassword), its layers do not
    const canRead = await canReadCanvas(fastify, request, reply, canvas, true);
    if (reply.sent) return reply;
    const layers = canRead ? getLayersByCanvasId(id) : [];

    // Optional user membership check if authorization header is present
    let myMembership = null;
    let hasGroupAccess = false;
    const authHeader = request.headers.authorization;
    if (authHeader) {
      try {
        const token = authHeader.replace('Bearer ', '');
        const decoded = fastify.jwt.verify<UserPayload>(token);
        const user = findUserById(decoded.id);
        if (user?.isActive) {
          myMembership = getCanvasMembership(id, user.id);
          hasGroupAccess = hasCanvasGroupAccess(canvas.group?.id, user.id);
        }
      } catch {
        // Ignore token errors for public view
      }
    }

    return reply.send({
      canvas: { ...toPublic(canvas), ...(myMembership?.role === 'owner' ? { bannedUsers: canvas.bannedUsers } : {}) },
      layers,
      myMembership,
      hasGroupAccess,
    });
  });

  // PATCH /api/canvases/:id - Rename or update canvas (requires owner or admin)
  fastify.patch<{ Params: { id: string }; Body: UpdateCanvasDto }>('/:id', {
    preHandler: [fastify.authenticate],
    handler: async (request, reply) => {
      const { id } = request.params;
      const user = request.user as UserPayload;
      const canvas = getCanvasById(id);
      if (!canvas) return reply.code(404).send({ error: '畫布不存在' });

      const body = request.body || {};
      const membership = getCanvasMembership(id, user.id);
      const isOwnerOrServerAdmin =
        user.serverRole === 'admin' ||
        canvas.ownerId === user.id ||
        (membership && membership.role === 'owner');
      const modifiesPrivacy = body.accessMode !== undefined || body.roomPassword !== undefined ||
        body.visibility !== undefined || body.tags !== undefined || body.requireApproval !== undefined ||
        body.maxMembers !== undefined || body.defaultGuestRole !== undefined;
      const isAllowed = modifiesPrivacy
        ? isOwnerOrServerAdmin
        : (isOwnerOrServerAdmin || (membership && membership.role === 'admin'));

      if (!isAllowed) {
        return reply.code(403).send({
          error: modifiesPrivacy
            ? '僅畫布房主或伺服器管理員可調整房間公開／私人與存取設定'
            : '僅畫布擁有者或系統管理員可修改畫布設定',
        });
      }

      try {
        const updated = await updateCanvas(id, body);
        const publicUpdated = toPublic(updated);
        fastify.roomManager.broadcastCanvasUpdated(publicUpdated, user.id, modifiesPrivacy);
        if (updated.accessMode !== canvas.accessMode || updated.roomPassHash !== canvas.roomPassHash) {
          fastify.roomManager.enforceRoomAccess(updated);
        }
        return reply.send({ canvas: publicUpdated });
      } catch (err: any) {
        return reply.code(400).send({ error: err.message });
      }
    },
  });

  // DELETE /api/canvases/:id - Delete canvas (requires owner or admin)
  fastify.delete<{ Params: { id: string } }>('/:id', {
    preHandler: [fastify.authenticate],
    handler: async (request, reply) => {
      const { id } = request.params;
      const user = request.user as UserPayload;
      const canvas = getCanvasById(id);
      if (!canvas) return reply.code(404).send({ error: '畫布不存在' });

      const membership = getCanvasMembership(id, user.id);
      const isAllowed =
        user.serverRole === 'admin' ||
        canvas.ownerId === user.id ||
        (membership && membership.role === 'owner');

      if (!isAllowed) {
        return reply.code(403).send({ error: '僅畫布擁有者或系統管理員可刪除畫布' });
      }

      deleteCanvas(id);
      fastify.roomManager.closeRoom(id);
      return reply.send({ success: true, message: '畫布已成功刪除' });
    },
  });

  // POST /api/canvases/join - Join canvas by invite code or password
  fastify.post<{ Body: JoinCanvasDto }>('/join', {
    preHandler: [fastify.authenticate],
    handler: async (request, reply) => {
      const user = request.user as UserPayload;
      const { canvasId, inviteCode, roomPassword } = request.body || ({} as JoinCanvasDto);

      let targetCanvasId = canvasId;

      if (!targetCanvasId && typeof inviteCode === 'string') {
        const all = listCanvases();
        const found = all.find((c) => c.inviteCode === inviteCode.trim());
        if (!found) {
          return reply.code(404).send({ error: '無效的畫布邀請代碼' });
        }
        targetCanvasId = found.id;
      }

      if (typeof targetCanvasId !== 'string' || !targetCanvasId) {
        return reply.code(400).send({ error: '請提供畫布 ID 或邀請碼' });
      }

      const target = getCanvasById(targetCanvasId);
      if (target && user.serverRole !== 'admin' && isUserBannedFromCanvas(target, user.id)) {
        return reply.code(403).send(ROOM_BANNED);
      }
      const checksPassword = target?.roomPassHash && !getCanvasMembership(target.id, user.id) &&
        !hasCanvasGroupAccess(target.group?.id, user.id);
      const key = `${getClientIp(request)}:${targetCanvasId}`;
      const limiter = fastify.roomPasswordLimiter;
      const attempt = checksPassword ? limiter.reserve(key) : null;
      if (attempt && !attempt.allowed) return sendRateLimit(reply, attempt.retryAfterSeconds);

      try {
        const member = await joinCanvas(targetCanvasId, user.id, roomPassword,
          () => fastify.roomManager.getOnlineUserIds(targetCanvasId));
        if (attempt) limiter.clear(key);
        const canvas = getCanvasById(targetCanvasId)!;
        const layers = getLayersByCanvasId(targetCanvasId);
        return reply.send({ canvas: toPublic(canvas), layers, myMembership: member });
      } catch (err: any) {
        if (err instanceof RoomAdmissionError) {
          if (err.code === 'APPROVAL_REQUIRED') fastify.roomManager.recordKnock(targetCanvasId, user, false);
          return reply.code(403).send({ error: err.message, code: err.code });
        }
        if (err instanceof WhitelistRequiredError) {
          return reply.code(403).send({ error: err.message, code: 'WHITELIST_REQUIRED' });
        }
        if (attempt && err instanceof InvalidRoomPasswordError) limiter.record(key);
        return reply.code(400).send({ error: err.message });
      } finally {
        attempt?.release();
      }
    },
  });

  // GET /api/canvases/:id/snapshot - Download latest canvas checkpoint snapshot (JSON or binary MessagePack)
  fastify.get<{ Params: { id: string }; Querystring: { format?: string } }>('/:id/snapshot', async (request, reply) => {
    const { id } = request.params;
    const canvas = getCanvasById(id);
    if (!canvas) return reply.code(404).send({ error: '畫布不存在' });
    if (!(await canReadCanvas(fastify, request, reply, canvas))) return reply;

    let latest = getLatestSnapshot(id);
    // Canvases that predate folded checkpoints (or fell 50+ ops behind) get one on first load,
    // so a client never has to replay the whole history
    if (canvas.latestSeq - (latest?.model.seq ?? 0) >= 50 && autoCreateCheckpoint(id)) {
      latest = getLatestSnapshot(id);
    }
    const useMsgpack =
      request.query?.format === 'msgpack' ||
      String(request.headers.accept || '').includes('application/x-msgpack');
    if (!latest) {
      const emptyPayload = { snapshot: null, bundle: null };
      if (useMsgpack) {
        return reply.type('application/x-msgpack').send(Buffer.from(encodePacket(emptyPayload as any)));
      }
      return reply.send(emptyPayload);
    }
    if (useMsgpack) {
      const packedBundle = {
        ...latest.bundle,
        layers: (latest.bundle.layers || []).map((layer) => ({
          ...layer,
          tiles: (layer.tiles || []).map((t) => optimizeTileForStream(t, true)),
        })),
      };
      return reply
        .type('application/x-msgpack')
        .send(Buffer.from(encodePacket({ snapshot: latest.model, bundle: packedBundle } as any)));
    }
    return reply.send({ snapshot: latest.model, bundle: latest.bundle });
  });

  // GET /api/canvases/:id/snapshot/manifest - Phase 2.6: Lightweight manifest for chunked large-canvas streaming
  fastify.get<{ Params: { id: string } }>('/:id/snapshot/manifest', async (request, reply) => {
    const { id } = request.params;
    const canvas = getCanvasById(id);
    if (!canvas) return reply.code(404).send({ error: '畫布不存在' });
    if (!(await canReadCanvas(fastify, request, reply, canvas))) return reply;

    let latest = getLatestSnapshot(id);
    if (canvas.latestSeq - (latest?.model.seq ?? 0) >= 50 && autoCreateCheckpoint(id)) {
      latest = getLatestSnapshot(id);
    }
    if (!latest) {
      return reply.send({ snapshot: null, seq: 0, layers: [] });
    }
    return reply.send({
      snapshot: latest.model,
      seq: latest.bundle.seq ?? latest.model.seq,
      layers: (latest.bundle.layers || []).map((layer) => ({
        layerId: layer.layerId,
        tileCount: layer.tiles?.length ?? 0,
        vectorStrokes: layer.vectorStrokes ?? [],
      })),
    });
  });

  // GET /api/canvases/:id/snapshot/chunk - Phase 2.6: Paginated binary tile chunk streaming per layer
  fastify.get<{
    Params: { id: string };
    Querystring: { layerId?: string; offset?: string; limit?: string; format?: string };
  }>('/:id/snapshot/chunk', async (request, reply) => {
    const { id } = request.params;
    const canvas = getCanvasById(id);
    if (!canvas) return reply.code(404).send({ error: '畫布不存在' });
    if (!(await canReadCanvas(fastify, request, reply, canvas))) return reply;

    const latest = getLatestSnapshot(id);
    if (!latest) return reply.code(404).send({ error: '尚無快照' });

    const layerId = String(request.query?.layerId || '');
    const layer = (latest.bundle.layers || []).find((l) => l.layerId === layerId);
    if (!layer) return reply.code(404).send({ error: '快照圖層不存在' });

    const allTiles = layer.tiles || [];
    const offset = Math.max(0, Number.parseInt(String(request.query?.offset ?? '0'), 10) || 0);
    const rawLimit = Number.parseInt(String(request.query?.limit ?? '64'), 10) || 64;
    const limit = Math.max(1, Math.min(256, rawLimit));
    const slice = allTiles.slice(offset, offset + limit).map((t) => optimizeTileForStream(t, true));
    const payload = {
      layerId,
      seq: latest.bundle.seq ?? latest.model.seq,
      offset,
      limit,
      total: allTiles.length,
      hasMore: offset + slice.length < allTiles.length,
      tiles: slice,
    };
    const useMsgpack =
      request.query?.format === 'msgpack' ||
      String(request.headers.accept || '').includes('application/x-msgpack');
    if (useMsgpack) {
      return reply.type('application/x-msgpack').send(Buffer.from(encodePacket(payload as any)));
    }
    return reply.send(payload);
  });

  // POST /api/canvases/:id/snapshot - Create/save a checkpoint snapshot
  fastify.post<{ Params: { id: string }; Body: { bundle: CanvasSnapshotBundle; seq?: number } }>(
    '/:id/snapshot',
    {
      preHandler: [fastify.authenticate],
      handler: async (request, reply) => {
        const { id } = request.params;
        const user = request.user as UserPayload;
        const canvas = getCanvasById(id);
        if (!canvas) return reply.code(404).send({ error: '畫布不存在' });

        const membership = getCanvasMembership(id, user.id);
        const isAllowed =
          user.serverRole === 'admin' ||
          canvas.ownerId === user.id ||
          (membership && (membership.role === 'owner' || membership.role === 'admin' || membership.role === 'editor'));

        if (!isAllowed) {
          return reply.code(403).send({ error: '無權限建立快照' });
        }

        const { bundle, seq } = request.body || ({} as { bundle?: CanvasSnapshotBundle; seq?: number });
        if (!bundle || !Array.isArray(bundle.layers)) {
          return reply.code(400).send({ error: '未提供快照資料 bundle' });
        }

        // seq names the file on disk and tells clients which ops to skip on load,
        // so it must be an integer that has really been committed
        const snapshotSeq = seq !== undefined ? seq : canvas.latestSeq;
        if (!Number.isInteger(snapshotSeq) || snapshotSeq < 0 || snapshotSeq > canvas.latestSeq) {
          return reply.code(400).send({ error: '快照序號無效' });
        }
        const saved = saveSnapshot(id, snapshotSeq, bundle);
        return reply.code(201).send({ snapshot: saved });
      },
    }
  );

  // GET /api/canvases/:id/ops - Incremental ops replay since a given sequence number
  fastify.get<{
    Params: { id: string };
    Querystring: {
      sinceSeq?: string;
      since?: string;
      limit?: string;
      view?: string;
      format?: string;
      includeParticipants?: string;
    };
  }>(
    '/:id/ops',
    async (request, reply) => {
      const { id } = request.params;
      const canvas = getCanvasById(id);
      if (!canvas) return reply.code(404).send({ error: '畫布不存在' });
      if (!(await canReadCanvas(fastify, request, reply, canvas))) return reply;

      // `since` is what shipped clients send; ignoring it silently replayed the entire history
      const parsed = parseInt(request.query.sinceSeq ?? request.query.since ?? '0', 10);
      const sinceSeq = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;

      const hasPagination =
        request.query.limit !== undefined ||
        request.query.view === 'timelapse' ||
        request.query.format === 'msgpack';

      if (!hasPagination) {
        const ops = getOpsSince(id, sinceSeq);
        return reply.send({ canvasId: id, sinceSeq, latestSeq: canvas.latestSeq, ops });
      }

      const view = request.query.view === 'timelapse' ? 'timelapse' : 'full';
      const format = request.query.format === 'msgpack' ? 'msgpack' : 'json';
      const parsedLimit = parseInt(request.query.limit ?? '300', 10);
      const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 1000) : 300;
      const page = getOpsPage(id, {
        sinceSeq,
        limit,
        view,
        tileFormat: format === 'msgpack' ? 'raw' : 'base64',
      });
      const includeParticipants =
        view === 'timelapse' && (sinceSeq === 0 || request.query.includeParticipants === '1');
      const participants = includeParticipants ? getCanvasOpParticipants(id) : undefined;

      const payload = {
        canvasId: id,
        sinceSeq,
        latestSeq: canvas.latestSeq,
        ops: page.ops,
        hasMore: page.hasMore,
        nextSeq: page.nextSeq,
        totalRemaining: page.totalRemaining,
        ...(participants ? { participants } : {}),
      };

      if (format === 'msgpack') {
        return reply.type('application/x-msgpack').send(Buffer.from(encodePacket(payload as any)));
      }
      return reply.send(payload);
    }
  );

  // PATCH or POST /api/canvases/:id/resize - Resize canvas dimensions (with optional content offset anchor and DPI)
  fastify.route<{
    Params: { id: string };
    Body: {
      width: number; height: number; convertToFixed?: boolean; offsetX?: number; offsetY?: number;
      dpi?: number; restore?: { cutId: string; ids?: Record<string, string> };
    };
  }>(
    {
      method: ['PATCH', 'POST'],
      url: '/:id/resize',
      preHandler: [fastify.authenticate],
      handler: async (request, reply) => {
        const { id } = request.params;
        const user = request.user as UserPayload;
        const canvas = getCanvasById(id);
        if (!canvas) return reply.code(404).send({ error: '畫布不存在' });

        const membership = getCanvasMembership(id, user.id);
        const isAllowed =
          user.serverRole === 'admin' ||
          canvas.ownerId === user.id ||
          (membership && (membership.role === 'owner' || membership.role === 'admin'));

        if (!isAllowed) {
          return reply.code(403).send({ error: '僅擁有者或管理員可調整畫布尺寸' });
        }

        const { width, height, offsetX = 0, offsetY = 0, dpi, restore, convertToFixed } = request.body || {};
        if (!width || !height) {
          return reply.code(400).send({ error: '必須提供寬度與高度' });
        }
        if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY)) {
          return reply.code(400).send({ error: '無效的畫布錨定偏移量' });
        }

        try {
          const { canvas: updated, contentShifted, metaMoved, cutId } = resizeCanvasWithShift(id, width, height, offsetX, offsetY, dpi,
            typeof restore?.cutId === 'string' ? restore : undefined, convertToFixed);
          if (metaMoved) {
            fastify.roomManager.broadcastLayers(id);
          }
          fastify.roomManager.broadcastCanvasResized(id, updated.width, updated.height, contentShifted, { x: offsetX, y: offsetY },
            canvas.canvasMode !== updated.canvasMode ? updated.canvasMode : undefined);
          return reply.send({ canvas: toPublic(updated), shifted: contentShifted, ...(cutId ? { cutId } : {}) });
        } catch (err: any) {
          return reply.code(400).send({ error: err.message });
        }
      },
    }
  );

  // GET /api/canvases/:id/members - List canvas members (including owner and registered public-room visitors)
  fastify.get<{ Params: { id: string } }>('/:id/members', async (request, reply) => {
    const { id } = request.params;
    const canvas = getCanvasById(id);
    if (!canvas) return reply.code(404).send({ error: '畫布不存在' });
    if (!(await canReadCanvas(fastify, request, reply, canvas))) return reply;

    const onlineIds = fastify.roomManager.getOnlineUserIds(id);
    const members = listCanvasMembers(id, onlineIds);
    return reply.send({ canvasId: id, ownerId: canvas.ownerId, members });
  });

  // GET /api/canvases/:id/collab-state - Persisted grid slots, room swatches, and reference board
  fastify.get<{ Params: { id: string } }>('/:id/collab-state', async (request, reply) => {
    const { id } = request.params;
    const canvas = getCanvasById(id);
    if (!canvas) return reply.code(404).send({ error: '畫布不存在' });
    if (!(await canReadCanvas(fastify, request, reply, canvas))) return reply;

    const state = getCanvasCollabState(id);
    return reply.send({ canvasId: id, ...state });
  });

  // PATCH /api/canvases/:id/members/:userId/role - Update a member's room role (UPSERT for public-room accounts)
  const ROLE_DENIAL_MESSAGE: Record<MemberRoleManageDenialReason, string> = {
    cannot_modify_self: '無法變更自己的房間角色',
    cannot_modify_guest: '無法變更訪客角色',
    cannot_modify_owner: '無法變更房主的角色',
    cannot_modify_server_admin: '無法變更伺服器管理員的房間角色',
    cannot_modify_canvas_admin: '僅房主或伺服器管理員可變更房間管理員的角色',
    insufficient_permission: '你沒有權限變更該成員的角色',
    invalid_target_role: '無效的目標角色',
  };

  fastify.patch<{ Params: { id: string; userId: string }; Body: UpdateCanvasMemberRoleDto }>(
    '/:id/members/:userId/role',
    {
      preHandler: [fastify.authenticate],
      handler: async (request, reply) => {
        const { id, userId: targetUserId } = request.params;
        const actor = request.user as UserPayload;
        const canvas = getCanvasById(id);
        if (!canvas) return reply.code(404).send({ error: '畫布不存在' });

        const nextRole = request.body?.role;
        if (!isAssignableCanvasRole(nextRole)) {
          return reply.code(400).send({ error: ROLE_DENIAL_MESSAGE.invalid_target_role });
        }

        if (targetUserId.startsWith('guest_')) {
          return reply.code(403).send({ error: ROLE_DENIAL_MESSAGE.cannot_modify_guest });
        }

        const targetUser = findUserById(targetUserId);
        if (!targetUser || !targetUser.isActive) {
          return reply.code(404).send({ error: '找不到目標使用者' });
        }

        const actorMembership = getCanvasMembership(id, actor.id);
        const targetMembership = getCanvasMembership(id, targetUser.id);
        const check = canManageCanvasMemberRole(
          {
            userId: actor.id,
            serverRole: actor.serverRole,
            canvasRole: actorMembership?.role ?? (canvas.ownerId === actor.id ? 'owner' : undefined),
            isCanvasOwner: canvas.ownerId === actor.id,
          },
          {
            userId: targetUser.id,
            serverRole: targetUser.serverRole,
            canvasRole: targetMembership?.role ?? (canvas.ownerId === targetUser.id ? 'owner' : undefined),
            isCanvasOwner: canvas.ownerId === targetUser.id,
            isGuest: targetUser.serverRole === 'guest',
          },
          nextRole
        );

        if (!check.allowed) {
          const reason = check.reason ?? 'insufficient_permission';
          const status = reason === 'invalid_target_role' ? 400 : 403;
          return reply.code(status).send({ error: ROLE_DENIAL_MESSAGE[reason], code: reason });
        }

        const member = updateCanvasMemberRole(id, targetUser.id, nextRole);
        fastify.roomManager.syncMemberRole(id, targetUser.id, member.role);
        return reply.send({ member });
      },
    }
  );

  // POST /api/canvases/:id/members - Add a registered user to room members / whitelist (owner or server admin only)
  fastify.post<{ Params: { id: string }; Body: AddCanvasMemberDto }>(
    '/:id/members',
    {
      preHandler: [fastify.authenticate],
      handler: async (request, reply) => {
        const { id } = request.params;
        const actor = request.user as UserPayload;
        const canvas = getCanvasById(id);
        if (!canvas) return reply.code(404).send({ error: '畫布不存在' });

        const actorMembership = getCanvasMembership(id, actor.id);
        const isOwnerOrServerAdmin =
          actor.serverRole === 'admin' ||
          canvas.ownerId === actor.id ||
          actorMembership?.role === 'owner';
        if (!isOwnerOrServerAdmin) {
          return reply.code(403).send({ error: '僅畫布房主或伺服器管理員可管理白名單成員' });
        }

        const { username, userId, role } = request.body || {};
        const nextRole = role ?? 'editor';
        if (!isAssignableCanvasRole(nextRole)) {
          return reply.code(400).send({ error: '無效的目標角色' });
        }

        const targetUser = userId
          ? findUserById(userId)
          : (typeof username === 'string' && username.trim() ? findUserByUsername(username.trim()) : null);
        if (!targetUser || !targetUser.isActive || targetUser.serverRole === 'guest') {
          return reply.code(404).send({ error: '找不到該註冊帳號' });
        }
        if (targetUser.id === canvas.ownerId) {
          return reply.send({ member: getCanvasMembership(id, targetUser.id) });
        }

        const member = updateCanvasMemberRole(id, targetUser.id, nextRole);
        fastify.roomManager.syncMemberRole(id, targetUser.id, member.role);
        return reply.code(201).send({ member });
      },
    }
  );

  // DELETE /api/canvases/:id/members/:userId - Remove a user from room members / whitelist (owner or server admin only)
  fastify.delete<{ Params: { id: string; userId: string } }>(
    '/:id/members/:userId',
    {
      preHandler: [fastify.authenticate],
      handler: async (request, reply) => {
        const { id, userId: targetUserId } = request.params;
        const actor = request.user as UserPayload;
        const canvas = getCanvasById(id);
        if (!canvas) return reply.code(404).send({ error: '畫布不存在' });

        const actorMembership = getCanvasMembership(id, actor.id);
        const isOwnerOrServerAdmin =
          actor.serverRole === 'admin' ||
          canvas.ownerId === actor.id ||
          actorMembership?.role === 'owner';
        if (!isOwnerOrServerAdmin) {
          return reply.code(403).send({ error: '僅畫布房主或伺服器管理員可移除白名單成員' });
        }
        if (targetUserId === canvas.ownerId) {
          return reply.code(403).send({ error: '無法移除畫布房主' });
        }

        const removed = removeCanvasMember(id, targetUserId);
        if (canvas.accessMode === 'whitelist' || canvas.accessMode === 'password' || Boolean(canvas.roomPassHash)) {
          fastify.roomManager.evictUserFromRoom(
            id,
            targetUserId,
            canvas.accessMode === 'whitelist' ? 'WHITELIST_REQUIRED' : 'PASSWORD_REQUIRED',
            canvas.accessMode === 'whitelist' ? '您已不再於此畫布的白名單中' : '您的房間存取權限已變更，請重新驗證'
          );
        }
        return reply.send({ success: true, removed });
      },
    }
  );
};
