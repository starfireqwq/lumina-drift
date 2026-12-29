import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import { and, eq, gt, sql } from 'drizzle-orm';
import { db, sqlite } from '../db';
import { config } from '../config';
import { canvases, canvasGroups, canvasGroupMembers, canvasMembers, layers, canvasOps, canvasSnapshots, users } from '../db/schema';
import {
  AccessMode,
  PublicRoomSummary,
  RoomBannedUserInfo,
  RoomVisibility,
  AssignableCanvasRole,
  CanvasMemberInfo,
  CanvasMemberModel,
  CanvasModel,
  CanvasRole,
  CanvasSnapshotBundle,
  clampDpi,
  CreateCanvasDto,
  CANVAS_MIN_DIMENSION,
  CANVAS_MAX_DIMENSION,
  DEFAULT_TILE_SIZE,
  getCanvasRoleCapabilities,
  normalizeHexColor,
  ServerRole,
  UpdateCanvasDto,
  restoreCanvasCut,
  takeCanvasCut,
  type CanvasCut,
} from '@atelier/shared';
import { hashPassword, verifyPassword } from './auth.service';
import { foldLayerTiles, loadLatestBundle } from './checkpoint-fold';
import { createLayer, getLayersByCanvasId } from './layer.service';
import { saveSnapshot } from './snapshot.service';
import {
  listSnapshotRowsDesc,
  shiftLayerSnapshot,
  shiftLegacyOpsSince,
  moveLayersMeta,
} from './canvas-resize';

export function sanitizeRoomTags(raw: unknown): string[] {
  const tags = new Set<string>();
  if (Array.isArray(raw)) for (const value of raw) {
    if (typeof value !== 'string') continue;
    const tag = Array.from(value.replace(/\p{Cc}/gu, '').trim()).slice(0, 20).join('').trim();
    if (tag) tags.add(tag);
    if (tags.size === 5) break;
  }
  return [...tags];
}

export function clampMaxMembers(value: unknown, fallback = 6): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(32, Math.max(2, Math.trunc(n)));
}

export function resolveVisibility(visibility: unknown, accessMode: AccessMode): RoomVisibility {
  if (visibility === 'public' || visibility === 'unlisted' || visibility === 'whitelist') return visibility;
  return accessMode === 'whitelist' ? 'whitelist' : 'unlisted';
}

function readArray(raw: string): unknown[] {
  try {
    const value = JSON.parse(raw);
    if (Array.isArray(value)) return value;
  } catch { /* Legacy or malformed metadata. */ }
  return [];
}

const selectCanvases = () => db.select({ canvas: canvases, group: canvasGroups }).from(canvases)
  .leftJoin(canvasGroups, eq(canvases.groupId, canvasGroups.id));

const toCanvasModel = ({ canvas, group }: {
  canvas: typeof canvases.$inferSelect;
  group: typeof canvasGroups.$inferSelect | null;
}): CanvasModel => {
  const { groupId: _groupId, ...record } = canvas;
  const visibility = canvas.accessMode === 'whitelist' ? 'whitelist' : resolveVisibility(canvas.visibility, 'invite');
  const roomPassHash = group ? group.roomPassHash : canvas.roomPassHash;
  return {
    ...record,
    colorDepth: canvas.colorDepth === 16 ? 16 : 8,
    colorSpace: canvas.colorSpace === 'display-p3' ? 'display-p3' : 'srgb',
    canvasMode: canvas.canvasMode === 'infinite' ? 'infinite' : 'fixed',
    visibility,
    accessMode: visibility === 'whitelist' ? 'whitelist' : roomPassHash ? 'password' : 'invite',
    roomPassHash,
    tags: sanitizeRoomTags(readArray(canvas.tags)),
    maxMembers: clampMaxMembers(canvas.maxMembers),
    defaultGuestRole: canvas.defaultGuestRole === 'viewer' ? 'viewer' : 'editor',
    requireApproval: canvas.requireApproval === 1,
    bannedUsers: readArray(canvas.bannedUsers).filter((entry): entry is RoomBannedUserInfo =>
      !!entry && typeof entry === 'object' && 'userId' in entry && typeof entry.userId === 'string' &&
      'bannedAt' in entry && typeof entry.bannedAt === 'number'),
    ...(group ? { group: { id: group.id, title: group.title, ownerId: group.ownerId } } : {}),
  };
};

export function listPublicRooms(onlineCountByCanvas: ReadonlyMap<string, number>, filters: {
  query?: string; tag?: string; availableOnly?: boolean; noPasswordOnly?: boolean;
} = {}): PublicRoomSummary[] {
  const rows = db.select({ canvas: canvases, group: canvasGroups, ownerName: users.displayName })
    .from(canvases).innerJoin(users, eq(users.id, canvases.ownerId))
    .leftJoin(canvasGroups, eq(canvases.groupId, canvasGroups.id))
    .where(eq(canvases.visibility, 'public')).all();
  const query = filters.query?.trim().toLowerCase();
  const rooms: PublicRoomSummary[] = [];
  for (const row of rows) {
    const canvas = toCanvasModel(row);
    if (canvas.visibility !== 'public') continue;
    const { id, title, ownerId, width, height, tags = [], maxMembers = 6, updatedAt, inviteCode } = canvas;
    const onlineCount = onlineCountByCanvas.get(id) ?? 0;
    const hasPassword = Boolean(canvas.roomPassHash);
    const ownerName = row.ownerName;
    if (filters.availableOnly && onlineCount >= maxMembers || filters.noPasswordOnly && hasPassword) continue;
    if (filters.tag && !tags.includes(filters.tag)) continue;
    if (query && ![title, ownerName, ...tags].some(v => v.toLowerCase().includes(query))) continue;
    rooms.push({ id, mode: 'server', title, ownerId, ownerName, width, height, tags, maxMembers,
      onlineCount, hasPassword, updatedAt, inviteCode, requireApproval: !!canvas.requireApproval,
      defaultGuestRole: canvas.defaultGuestRole ?? 'editor' });
  }
  return rooms.sort((a, b) => b.onlineCount - a.onlineCount || b.updatedAt - a.updatedAt);
}

export function isUserBannedFromCanvas(canvas: CanvasModel, userId: string): boolean {
  return userId !== canvas.ownerId && !!canvas.bannedUsers?.some(entry => entry.userId === userId);
}

function changeBan(canvasId: string, userId: string, ban?: RoomBannedUserInfo): CanvasModel {
  return sqlite.transaction(() => {
    const canvas = getCanvasById(canvasId);
    if (!canvas || canvas.ownerId === userId) throw new Error('無法對房主執行此操作');
    const entries = (canvas.bannedUsers ?? []).filter(entry => entry.userId !== userId);
    if (ban) {
      removeCanvasMember(canvasId, userId);
      entries.push(ban);
    }
    db.update(canvases).set({ bannedUsers: JSON.stringify(entries), updatedAt: Date.now() })
      .where(eq(canvases.id, canvasId)).run();
    return getCanvasById(canvasId)!;
  })();
}

export function banCanvasUser(canvasId: string, targetUserId: string, actorUserId: string, targetDisplayName?: string) {
  return changeBan(canvasId, targetUserId, { userId: targetUserId, displayName: targetDisplayName,
    bannedAt: Date.now(), bannedBy: actorUserId });
}

export function unbanCanvasUser(canvasId: string, targetUserId: string) {
  return changeBan(canvasId, targetUserId);
}

export function purgeCanvasMemberLayers(canvasId: string, targetUserId: string): string[] {
  return sqlite.transaction(() => {
    const canvas = getCanvasById(canvasId);
    if (!canvas || targetUserId === canvas.ownerId) throw new Error('不可清除房主圖層');
    return db.delete(layers).where(and(eq(layers.canvasId, canvasId), eq(layers.ownerId, targetUserId)))
      .returning({ id: layers.id }).all().map(row => row.id);
  })();
}

export function ensureMemberPersonalLayer(canvasId: string, userId: string, displayName: string) {
  const canvas = getCanvasById(canvasId);
  if (canvas?.visibility !== 'public' || canvas.defaultGuestRole !== 'editor' ||
      getCanvasMembership(canvasId, userId)?.role !== 'editor') return;
  if (db.select({ id: layers.id }).from(layers).where(and(eq(layers.canvasId, canvasId), eq(layers.ownerId, userId))).get()) return;
  return createLayer(canvasId, userId, { name: displayName, aclMode: 'owner_only' });
}

export function listCanvases(): CanvasModel[] {
  return selectCanvases().orderBy(canvases.createdAt).all().map(toCanvasModel);
}

export function getCanvasById(canvasId: string): CanvasModel | null {
  const row = selectCanvases().where(eq(canvases.id, canvasId)).get();
  return row ? toCanvasModel(row) : null;
}

export function hasCanvasGroupAccess(groupId: string | undefined, userId: string): boolean {
  if (!groupId) return false;
  return Boolean(db.select({ groupId: canvasGroupMembers.groupId }).from(canvasGroupMembers)
    .where(and(eq(canvasGroupMembers.groupId, groupId), eq(canvasGroupMembers.userId, userId))).get());
}

export function getCanvasMembership(canvasId: string, userId: string): CanvasMemberModel | null {
  const r = db
    .select()
    .from(canvasMembers)
    .where(and(eq(canvasMembers.canvasId, canvasId), eq(canvasMembers.userId, userId)))
    .get();
  if (!r) return null;
  return {
    canvasId: r.canvasId,
    userId: r.userId,
    role: r.role as any,
    canCreateLayer: Boolean(r.canCreateLayer),
    canDeleteOtherLayer: Boolean(r.canDeleteOtherLayer),
    canExport: Boolean(r.canExport),
    canManageMembers: Boolean(r.canManageMembers),
    joinedAt: r.joinedAt,
  };
}

export async function createCanvas(userId: string, dto: CreateCanvasDto): Promise<CanvasModel> {
  const canvasId = crypto.randomUUID();
  const now = Date.now();
  const inviteCode = 'ATELIER-' + nanoid(6).toUpperCase();

  const groupTitle = dto.newGroupTitle?.trim();
  if (dto.newGroupTitle !== undefined && (!groupTitle || groupTitle.length > 80 || dto.groupId)) {
    throw new Error('請輸入 1～80 字的畫布組名稱');
  }
  if (dto.groupId && dto.roomPassword) throw new Error('組內畫布沿用畫布組的密碼');

  const VALID_ACCESS_MODES = new Set(['invite', 'password', 'whitelist']);
  if (dto.accessMode !== undefined && !VALID_ACCESS_MODES.has(dto.accessMode)) {
    throw new Error('無效的房間存取模式');
  }

  let roomPassHash: string | null = null;
  if (dto.roomPassword && dto.roomPassword.trim()) {
    roomPassHash = await hashPassword(dto.roomPassword.trim());
  }
  const visibility = resolveVisibility(dto.visibility, dto.accessMode ?? 'invite');
  const resolvedAccessMode = visibility === 'whitelist' ? 'whitelist'
    : roomPassHash || dto.accessMode === 'password' ? 'password' : 'invite';
  if (resolvedAccessMode === 'password' && !roomPassHash && !dto.groupId) {
    throw new Error('密碼房間必須設定房間密碼');
  }

  const width = dto.width || 2048;
  const height = dto.height || 2048;
  assertCanvasSize(width, height);

  const groupId = groupTitle ? crypto.randomUUID() : dto.groupId;
  return sqlite.transaction(() => {
    if (groupTitle && groupId) {
      db.insert(canvasGroups).values({ id: groupId, ownerId: userId, title: groupTitle, roomPassHash }).run();
    } else if (groupId) {
      const group = db.select({ ownerId: canvasGroups.ownerId }).from(canvasGroups).where(eq(canvasGroups.id, groupId)).get();
      if (group?.ownerId !== userId) throw new Error('只有畫布組的建立者可以在組內新增畫布');
    }

    const newCanvas = {
      id: canvasId,
      ownerId: userId,
      title: (typeof dto.title === 'string' && dto.title.trim()) || '未命名畫布',
      width,
      height,
      colorDepth: dto.colorDepth === 16 ? 16 : 8,
      colorSpace: dto.colorSpace === 'display-p3' ? 'display-p3' : 'srgb',
      canvasMode: dto.canvasMode === 'infinite' ? 'infinite' : 'fixed',
      dpi: clampDpi(dto.dpi),
      bgColor: dto.bgColor || '#FFFFFF',
      accessMode: resolvedAccessMode,
      visibility,
      tags: JSON.stringify(sanitizeRoomTags(dto.tags)),
      maxMembers: clampMaxMembers(dto.maxMembers),
      defaultGuestRole: dto.defaultGuestRole === 'viewer' ? 'viewer' : 'editor',
      requireApproval: dto.requireApproval === true ? 1 : 0,
      inviteCode,
      roomPassHash: groupId ? null : (resolvedAccessMode === 'password' ? roomPassHash : null),
      groupId,
      latestSeq: 0,
      createdAt: now,
      updatedAt: now,
    };

    db.insert(canvases).values(newCanvas).run();

    // Add creator as owner
    db.insert(canvasMembers).values({
      canvasId,
      userId,
      role: 'owner',
      canCreateLayer: 1,
      canDeleteOtherLayer: 1,
      canExport: 1,
      canManageMembers: 1,
      joinedAt: now,
    }).run();

    // Create default Background Layer
    const bgLayerId = crypto.randomUUID();
    db.insert(layers).values({
      id: bgLayerId,
      canvasId,
      ownerId: userId,
      name: '背景層 (Background)',
      layerType: 'raster',
      blendMode: 'normal',
      opacity: 1.0,
      isVisible: 1,
      isLocked: 1,
      alphaLocked: 0,
      clipToBelow: 0,
      sortOrder: 0,
      aclMode: 'shared_all',
      createdAt: now,
      updatedAt: now,
    }).run();

    // Create default Layer 1
    const layer1Id = crypto.randomUUID();
    db.insert(layers).values({
      id: layer1Id,
      canvasId,
      ownerId: userId,
      name: '圖層 1 (Layer 1)',
      layerType: 'raster',
      blendMode: 'normal',
      opacity: 1.0,
      isVisible: 1,
      isLocked: 0,
      alphaLocked: 0,
      clipToBelow: 0,
      sortOrder: 1,
      aclMode: 'shared_all',
      createdAt: now,
      updatedAt: now,
    }).run();

    return getCanvasById(canvasId)!;
  })();
}

export async function updateCanvas(
  canvasId: string,
  dto: UpdateCanvasDto
): Promise<CanvasModel> {
  const current = getCanvasById(canvasId);
  if (!current) throw new Error('畫布不存在');

  const updates: Record<string, any> = {
    updatedAt: Date.now(),
  };

  if (dto.title !== undefined) updates.title = dto.title.trim();
  if (dto.bgColor !== undefined) {
    const bgColor = normalizeHexColor(dto.bgColor);
    if (!bgColor) throw new Error('背景色格式無效');
    updates.bgColor = bgColor;
  }
  const VALID_ACCESS_MODES = new Set(['invite', 'password', 'whitelist']);
  if (dto.accessMode !== undefined && !VALID_ACCESS_MODES.has(dto.accessMode)) {
    throw new Error('無效的房間存取模式');
  }
  const hasPasswordInput = dto.roomPassword !== undefined;
  const trimmedPass = typeof dto.roomPassword === 'string' ? dto.roomPassword.trim() : dto.roomPassword;
  if (hasPasswordInput && current.group) {
    throw new Error('組內畫布共用畫布組的密碼');
  }

  if (dto.tags !== undefined) updates.tags = JSON.stringify(sanitizeRoomTags(dto.tags));
  if (dto.maxMembers !== undefined) updates.maxMembers = clampMaxMembers(dto.maxMembers, current.maxMembers);
  if (dto.defaultGuestRole !== undefined) {
    if (dto.defaultGuestRole !== 'viewer' && dto.defaultGuestRole !== 'editor') throw new Error('無效的訪客權限');
    updates.defaultGuestRole = dto.defaultGuestRole;
  }
  if (dto.requireApproval !== undefined) {
    if (typeof dto.requireApproval !== 'boolean') throw new Error('無效的核准設定');
    updates.requireApproval = Number(dto.requireApproval);
  }
  if (dto.visibility !== undefined || dto.accessMode !== undefined || hasPasswordInput) {
    const legacyVisibility = dto.accessMode === 'whitelist' ? 'whitelist'
      : current.visibility === 'whitelist' && (dto.accessMode || trimmedPass) ? 'unlisted' : current.visibility;
    const visibility = resolveVisibility(dto.visibility ?? legacyVisibility, dto.accessMode ?? current.accessMode);
    let hash = current.roomPassHash;
    if (!current.group) {
      if (visibility === 'whitelist') hash = null;
      else if (trimmedPass) hash = await hashPassword(trimmedPass);
      else if (hasPasswordInput || dto.accessMode === 'invite') hash = null;
      if (visibility !== 'whitelist' && dto.accessMode === 'password' && !hash) {
        throw new Error('切換為密碼房間時請設定房間密碼');
      }
      updates.roomPassHash = hash;
    }
    updates.visibility = visibility;
    updates.accessMode = visibility === 'whitelist' ? 'whitelist' : hash ? 'password' : 'invite';
  }

  db.update(canvases).set(updates).where(eq(canvases.id, canvasId)).run();
  return getCanvasById(canvasId)!;
}

export function deleteCanvas(canvasId: string): void {
  // Cascade clean-up associated records to prevent foreign key errors or orphans (all or nothing)
  sqlite.transaction(() => {
    db.delete(canvasOps).where(eq(canvasOps.canvasId, canvasId)).run();
    db.delete(canvasSnapshots).where(eq(canvasSnapshots.canvasId, canvasId)).run();
    db.delete(layers).where(eq(layers.canvasId, canvasId)).run();
    db.delete(canvasMembers).where(eq(canvasMembers.canvasId, canvasId)).run();
    db.delete(canvases).where(eq(canvases.id, canvasId)).run();
  })();

  // Snapshot bundles live on disk; the id check keeps the recursive delete inside snapshotsDir
  if (/^[\w-]+$/.test(canvasId)) {
    fs.rmSync(path.join(config.snapshotsDir, canvasId), { recursive: true, force: true });
  }
}

export class InvalidRoomPasswordError extends Error {
  constructor() {
    super('畫布房間密碼錯誤');
  }
}

export class WhitelistRequiredError extends Error {
  constructor() {
    super('此畫布僅限白名單成員進入');
  }
}

export class RoomAdmissionError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

export function checkRoomAdmission(canvas: CanvasModel, userId: string, online?: Set<string>, approved?: Set<string>) {
  if (online && !online.has(userId) && online.size >= (canvas.maxMembers ?? 6)) {
    return new RoomAdmissionError('ROOM_FULL', '此房間人數已達上限');
  }
  if (canvas.requireApproval && !approved?.has(userId) && !getCanvasMembership(canvas.id, userId) &&
      !hasCanvasGroupAccess(canvas.group?.id, userId)) {
    return new RoomAdmissionError('APPROVAL_REQUIRED', '此房間需要房主核准才能進入，已送出敲門請求');
  }
}

export async function joinCanvas(
  canvasId: string,
  userId: string,
  password?: string,
  online?: () => Set<string>
): Promise<CanvasMemberModel> {
  const canvas = getCanvasById(canvasId);
  if (!canvas) throw new Error('畫布不存在');

  const existingMember = getCanvasMembership(canvasId, userId);


  const joiningUser = db.select({ serverRole: users.serverRole }).from(users).where(eq(users.id, userId)).get();
  const canBypassLock = userId === canvas.ownerId || joiningUser?.serverRole === 'admin';

  if (!canBypassLock && isUserBannedFromCanvas(canvas, userId)) {
    throw new RoomAdmissionError('ROOM_BANNED', '您已被此房間封鎖，無法進入');
  }
  if (existingMember) {
    const denied = !canBypassLock && checkRoomAdmission(canvas, userId, online?.());
    if (denied) throw denied;
    return existingMember;
  }
  if (canvas.accessMode === 'whitelist' && !canBypassLock) {
    throw new WhitelistRequiredError();
  }

  if (canvas.roomPassHash && !canBypassLock && !hasCanvasGroupAccess(canvas.group?.id, userId)) {
    if (!password) {
      throw new Error('此畫布房間已設有密碼保護，請輸入房間密碼');
    }
    const valid = await verifyPassword(password, canvas.roomPassHash);
    if (!valid) throw new InvalidRoomPasswordError();
    const latest = getCanvasById(canvasId);
    if (!latest || latest.roomPassHash !== canvas.roomPassHash || latest.updatedAt !== canvas.updatedAt) {
      return joinCanvas(canvasId, userId, password, online);
    }
  }

  const denied = !canBypassLock && checkRoomAdmission(canvas, userId, online?.());
  if (denied) throw denied;
  const role = canvas.visibility === 'public' && !canBypassLock
    ? joiningUser?.serverRole === 'guest' ? 'viewer' : canvas.defaultGuestRole ?? 'editor'
    : 'editor';
  const now = Date.now();
  sqlite.transaction(() => {
    if (canvas.group && canvas.roomPassHash) {
      db.insert(canvasGroupMembers).values({ groupId: canvas.group.id, userId }).onConflictDoNothing().run();
    }
    db.insert(canvasMembers).values({
      canvasId,
      userId,
      role,
      canCreateLayer: role === 'editor' ? 1 : 0,
      canDeleteOtherLayer: 0,
      canExport: 1,
      canManageMembers: 0,
      joinedAt: now,
    }).onConflictDoNothing().run();
  })();

  return getCanvasMembership(canvasId, userId)!;
}

const ROLE_SORT_WEIGHT: Record<CanvasRole, number> = {
  owner: 0,
  admin: 1,
  editor: 2,
  viewer: 3,
};

export function listCanvasMembers(
  canvasId: string,
  onlineUserIds?: ReadonlySet<string>
): CanvasMemberInfo[] {
  const canvas = getCanvasById(canvasId);
  if (!canvas) return [];

  const includeVisitors = canvas.accessMode === 'invite' && !canvas.roomPassHash;
  const rows = sqlite
    .prepare(
      `WITH roster AS (
         SELECT user_id FROM canvas_members WHERE canvas_id = @canvasId
         UNION
         SELECT user_id FROM canvas_visits WHERE canvas_id = @canvasId AND @includeVisitors
         UNION
         SELECT owner_id AS user_id FROM canvases WHERE id = @canvasId
       )
       SELECT
         r.user_id AS userId,
         u.username AS username,
         u.display_name AS displayName,
         u.avatar_url AS avatarUrl,
         u.server_role AS serverRole,
         m.role AS memberRole,
         m.can_create_layer AS canCreateLayer,
         m.can_delete_other_layer AS canDeleteOtherLayer,
         m.can_export AS canExport,
         m.can_manage_members AS canManageMembers,
         m.joined_at AS joinedAt,
         NULLIF(MAX(COALESCE(m.last_seen_at, 0), COALESCE(v.last_seen_at, 0)), 0) AS lastSeenAt,
         MAX(COALESCE(m.draw_time_ms, 0), COALESCE(v.draw_time_ms, 0)) AS drawTimeMs
       FROM roster r
       JOIN users u ON u.id = r.user_id
       LEFT JOIN canvas_members m ON m.canvas_id = @canvasId AND m.user_id = r.user_id
       LEFT JOIN canvas_visits v ON v.canvas_id = @canvasId AND v.user_id = r.user_id
       WHERE u.is_active = 1 AND u.server_role <> 'guest'`
    )
    .all({ canvasId, includeVisitors: Number(includeVisitors) }) as Array<{
    userId: string;
    username: string;
    displayName: string;
    avatarUrl: string | null;
    serverRole: ServerRole;
    memberRole: CanvasRole | null;
    canCreateLayer: number | null;
    canDeleteOtherLayer: number | null;
    canExport: number | null;
    canManageMembers: number | null;
    joinedAt: number | null;
    lastSeenAt: number | null;
    drawTimeMs: number;
  }>;

  const list: CanvasMemberInfo[] = rows.map((r) => {
    const role: CanvasRole = r.userId === canvas.ownerId ? 'owner' : (r.memberRole ?? 'editor');
    const defaults = getCanvasRoleCapabilities(role);
    return {
      canvasId,
      userId: r.userId,
      username: r.username,
      displayName: r.displayName,
      avatarUrl: r.avatarUrl,
      serverRole: r.serverRole,
      role,
      canCreateLayer: r.canCreateLayer !== null ? Boolean(r.canCreateLayer) : defaults.canCreateLayer,
      canDeleteOtherLayer: r.canDeleteOtherLayer !== null ? Boolean(r.canDeleteOtherLayer) : defaults.canDeleteOtherLayer,
      canExport: r.canExport !== null ? Boolean(r.canExport) : defaults.canExport,
      canManageMembers: r.canManageMembers !== null ? Boolean(r.canManageMembers) : defaults.canManageMembers,
      joinedAt: r.joinedAt ?? r.lastSeenAt ?? canvas.createdAt,
      isOnline: onlineUserIds ? onlineUserIds.has(r.userId) : undefined,
      lastSeenAt: r.lastSeenAt,
      drawTimeMs: r.drawTimeMs,
    };
  });

  list.sort((a, b) => {
    const rw = ROLE_SORT_WEIGHT[a.role] - ROLE_SORT_WEIGHT[b.role];
    if (rw !== 0) return rw;
    const onlineDiff = Number(Boolean(b.isOnline)) - Number(Boolean(a.isOnline));
    if (onlineDiff !== 0) return onlineDiff;
    return (b.lastSeenAt ?? b.joinedAt) - (a.lastSeenAt ?? a.joinedAt);
  });

  return list;
}

export function updateCanvasMemberRole(
  canvasId: string,
  targetUserId: string,
  nextRole: AssignableCanvasRole
): CanvasMemberModel {
  const canvas = getCanvasById(canvasId);
  if (!canvas) throw new Error('畫布不存在');

  const caps = getCanvasRoleCapabilities(nextRole);
  const now = Date.now();
  sqlite
    .prepare(
      `INSERT INTO canvas_members (
         canvas_id, user_id, role,
         can_create_layer, can_delete_other_layer, can_export, can_manage_members,
         joined_at, last_seen_at, draw_time_ms
       ) VALUES (
         @canvasId, @userId, @role,
         @canCreateLayer, @canDeleteOtherLayer, @canExport, @canManageMembers,
         @joinedAt,
         (SELECT last_seen_at FROM canvas_visits WHERE canvas_id = @canvasId AND user_id = @userId),
         COALESCE((SELECT draw_time_ms FROM canvas_visits WHERE canvas_id = @canvasId AND user_id = @userId), 0)
       )
       ON CONFLICT (canvas_id, user_id) DO UPDATE SET
         role = excluded.role,
         can_create_layer = excluded.can_create_layer,
         can_delete_other_layer = excluded.can_delete_other_layer,
         can_export = excluded.can_export,
         can_manage_members = excluded.can_manage_members`
    )
    .run({
      canvasId,
      userId: targetUserId,
      role: nextRole,
      canCreateLayer: caps.canCreateLayer ? 1 : 0,
      canDeleteOtherLayer: caps.canDeleteOtherLayer ? 1 : 0,
      canExport: caps.canExport ? 1 : 0,
      canManageMembers: caps.canManageMembers ? 1 : 0,
      joinedAt: now,
    });

  return getCanvasMembership(canvasId, targetUserId)!;
}

export function removeCanvasMember(canvasId: string, targetUserId: string): boolean {
  const canvas = getCanvasById(canvasId);
  if (!canvas) throw new Error('畫布不存在');
  if (canvas.ownerId === targetUserId) throw new Error('無法移除畫布房主');
  const res = db
    .delete(canvasMembers)
    .where(and(eq(canvasMembers.canvasId, canvasId), eq(canvasMembers.userId, targetUserId)))
    .run();
  return res.changes > 0;
}

export function incrementCanvasSeq(canvasId: string): number {
  db.update(canvases)
    .set({
      latestSeq: sql`${canvases.latestSeq} + 1`,
      updatedAt: Date.now(),
    })
    .where(eq(canvases.id, canvasId))
    .run();

  const c = getCanvasById(canvasId);
  return c ? c.latestSeq : 0;
}

function assertCanvasSize(width: number, height: number) {
  const ok = (n: number) => Number.isInteger(n) && n >= CANVAS_MIN_DIMENSION && n <= CANVAS_MAX_DIMENSION;
  if (!ok(width) || !ok(height)) {
    throw new Error(`畫布尺寸必須介於 ${CANVAS_MIN_DIMENSION}x${CANVAS_MIN_DIMENSION} 至 ${CANVAS_MAX_DIMENSION}x${CANVAS_MAX_DIMENSION} 像素之間`);
  }
}

export interface ResizeCanvasResult {
  canvas: CanvasModel;
  contentShifted: boolean;
  /** The layer list changed: text, rulers, camera frames, … moved with the picture */
  metaMoved: boolean;
  /** What did not fit any more is kept under this id for a while, for undo */
  cutId?: string;
}

const CUT_BUDGET = 128 * 1024 * 1024;
const cuts = new Map<string, { canvasId: string; cut: CanvasCut }>();
function keepCut(canvasId: string, cut: CanvasCut | null): string | undefined {
  if (!cut) return undefined;
  const id = crypto.randomUUID();
  cuts.set(id, { canvasId, cut });
  let bytes = 0;
  for (const entry of cuts.values()) bytes += entry.cut.bytes;
  for (const [old, entry] of cuts) {
    if (bytes <= CUT_BUDGET || old === id) break;
    cuts.delete(old);
    bytes -= entry.cut.bytes;
  }
  return id;
}

export function resizeCanvasWithShift(
  canvasId: string,
  width: number,
  height: number,
  offsetX: number = 0,
  offsetY: number = 0,
  dpi?: number,
  restore?: { cutId: string; ids?: Record<string, string> },
  convertToFixed?: boolean,
): ResizeCanvasResult {
  assertCanvasSize(width, height);
  const ox = Math.trunc(offsetX);
  const oy = Math.trunc(offsetY);
  if (!Number.isFinite(ox) || !Number.isFinite(oy)) {
    throw new Error('無效的畫布偏移量');
  }

  const prev = getCanvasById(canvasId);
  if (!prev) throw new Error('畫布不存在');
  const nextDpi = dpi !== undefined && Number.isFinite(dpi) ? clampDpi(dpi) : prev.dpi;

  const now = Date.now();
  const restoring = restore && cuts.get(restore.cutId)?.canvasId === canvasId ? cuts.get(restore.cutId)!.cut : undefined;
  let cutId: string | undefined;
  const converting = convertToFixed === true && prev.canvasMode === 'infinite';
  const resizeValues = { width, height, dpi: nextDpi, updatedAt: now, ...(converting ? { canvasMode: 'fixed' } : {}) };
  const needsContentShift = converting || Boolean(restoring) || ox !== 0 || oy !== 0 || width < prev.width || height < prev.height;
  const metaMoved = moveLayersMeta(canvasId, { dx: ox, dy: oy, from: prev, to: { width, height } });
  let contentShifted = needsContentShift && metaMoved;

  if (needsContentShift && prev.latestSeq > 0) {
    const snapshots = listSnapshotRowsDesc(canvasId);
    const canvasLayers = getLayersByCanvasId(canvasId);
    const foldSrc = {
      snapshots,
      layers: canvasLayers.map((l) => ({ id: l.id, name: l.name })),
      opsSince: (since: number) =>
        db
          .select({ seq: canvasOps.seq, layerId: canvasOps.layerId, payloadBlob: canvasOps.payloadBlob })
          .from(canvasOps)
          .where(and(eq(canvasOps.canvasId, canvasId), gt(canvasOps.seq, since)))
          .orderBy(canvasOps.seq)
          .all(),
    };

    const folded = foldLayerTiles(foldSrc, prev.latestSeq);
    if (folded !== null) {
      const hasContent = Boolean(restoring) || folded.some((l) => (l.tiles?.length ?? 0) > 0 || (l.vectorStrokes?.length ?? 0) > 0);
      if (hasContent) {
        let shiftedLayers = folded.map((l) => shiftLayerSnapshot(l, ox, oy, width, height, DEFAULT_TILE_SIZE));
        if (restoring) {
          const live = new Set(canvasLayers.map((l) => l.id));
          for (const part of restoring.layers) {
            // A layer that was deleted and brought back since has another id
            const id = live.has(part.layerId) ? part.layerId : restore?.ids?.[part.layerId];
            const layer = id ? canvasLayers.find((l) => l.id === id) : undefined;
            if (!layer) continue;
            const now = shiftedLayers.find((l) => l.layerId === layer.id) ?? { layerId: layer.id, name: layer.name, tiles: [] };
            shiftedLayers = [...shiftedLayers.filter((l) => l !== now && l.layerId !== layer.id), restoreCanvasCut(now, part, restoring.kept, width, height)];
          }
        }
        cutId = keepCut(canvasId, takeCanvasCut(folded, prev, { width, height, offsetX: ox, offsetY: oy }));
        const newSeq = sqlite.transaction(() => {
          db.update(canvases).set(resizeValues).where(eq(canvases.id, canvasId)).run();
          return incrementCanvasSeq(canvasId);
        })();
        const bundle: CanvasSnapshotBundle = {
          canvasId,
          seq: newSeq,
          tileSize: DEFAULT_TILE_SIZE,
          width,
          height,
          layers: shiftedLayers,
          createdAt: now,
          authoritative: true,
        };
        saveSnapshot(canvasId, newSeq, bundle);
        contentShifted = true;
      } else {
        db.update(canvases).set(resizeValues).where(eq(canvases.id, canvasId)).run();
      }
    } else {
      // Legacy fallback: canvas contains pre-tile samplePoints ops
      const base = loadLatestBundle(snapshots);
      shiftLegacyOpsSince(canvasId, base ? base.seq : 0, ox, oy, width, height, converting);
      const newSeq = sqlite.transaction(() => {
        db.update(canvases).set(resizeValues).where(eq(canvases.id, canvasId)).run();
        return base ? incrementCanvasSeq(canvasId) : prev.latestSeq;
      })();
      if (base) {
        const shiftedBaseLayers = (base.bundle.layers || []).map((l) =>
          shiftLayerSnapshot(l, ox, oy, width, height, base.bundle.tileSize || DEFAULT_TILE_SIZE)
        );
        saveSnapshot(canvasId, newSeq, {
          canvasId,
          seq: newSeq,
          tileSize: base.bundle.tileSize || DEFAULT_TILE_SIZE,
          width,
          height,
          layers: shiftedBaseLayers,
          createdAt: now,
          authoritative: true,
        });
      }
      contentShifted = true;
    }
  } else {
    db.update(canvases)
      .set(resizeValues)
      .where(eq(canvases.id, canvasId))
      .run();
  }

  const updated = getCanvasById(canvasId);
  if (!updated) throw new Error('畫布不存在');
  if (restore && restoring) cuts.delete(restore.cutId);
  return { canvas: updated, contentShifted, metaMoved, ...(cutId ? { cutId } : {}) };
}

export function resizeCanvas(canvasId: string, width: number, height: number): CanvasModel {
  return resizeCanvasWithShift(canvasId, width, height, 0, 0).canvas;
}
