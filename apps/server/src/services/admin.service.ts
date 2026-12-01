import { eq, desc, isNull } from 'drizzle-orm';
import { db, sqlite } from '../db';
import { users } from '../db/schema';
import { hashPassword, isTemporaryGuest } from './auth.service';
import { ServerRole } from '@atelier/shared';

export interface AdminUserListItem {
  id: string;
  username: string;
  displayName: string;
  serverRole: ServerRole;
  isActive: boolean;
  isTemporaryGuest: boolean;
  ownedCanvasCount: number;
  ownedLayerCount: number;
  opCount: number;
  isEmptyShell: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AdminDeleteUserResult {
  id: string;
  username: string;
  displayName: string;
  transferredCanvases: number;
  releasedLayers: number;
  transferredOps: number;
}

export interface AdminPurgeEmptyResult {
  deletedCount: number;
  deletedUsers: Array<{ id: string; username: string; displayName: string }>;
}

export function listAllUsers(): AdminUserListItem[] {
  const rows = db.select({
    id: users.id,
    username: users.username,
    displayName: users.displayName,
    serverRole: users.serverRole,
    passwordHash: users.passwordHash,
    isActive: users.isActive,
    createdAt: users.createdAt,
    updatedAt: users.updatedAt,
  })
    .from(users)
    .where(isNull(users.guestRemovedAt))
    .orderBy(desc(users.createdAt))
    .all();

  const canvasCounts = new Map<string, number>();
  for (const row of sqlite
    .prepare('SELECT owner_id AS uid, COUNT(*) AS cnt FROM canvases GROUP BY owner_id')
    .all() as Array<{ uid: string; cnt: number }>) {
    canvasCounts.set(row.uid, Number(row.cnt) || 0);
  }

  const groupCounts = new Map<string, number>();
  for (const row of sqlite
    .prepare('SELECT owner_id AS uid, COUNT(*) AS cnt FROM canvas_groups GROUP BY owner_id')
    .all() as Array<{ uid: string; cnt: number }>) {
    groupCounts.set(row.uid, Number(row.cnt) || 0);
  }

  const layerCounts = new Map<string, number>();
  for (const row of sqlite
    .prepare('SELECT owner_id AS uid, COUNT(*) AS cnt FROM layers WHERE owner_id IS NOT NULL GROUP BY owner_id')
    .all() as Array<{ uid: string; cnt: number }>) {
    layerCounts.set(row.uid, Number(row.cnt) || 0);
  }

  const opCounts = new Map<string, number>();
  for (const row of sqlite
    .prepare('SELECT user_id AS uid, COUNT(*) AS cnt FROM canvas_ops GROUP BY user_id')
    .all() as Array<{ uid: string; cnt: number }>) {
    opCounts.set(row.uid, Number(row.cnt) || 0);
  }

  return rows.map((r) => {
    const ownedCanvasCount = canvasCounts.get(r.id) ?? 0;
    const ownedGroupCount = groupCounts.get(r.id) ?? 0;
    const ownedLayerCount = layerCounts.get(r.id) ?? 0;
    const opCount = opCounts.get(r.id) ?? 0;
    const serverRole = r.serverRole as ServerRole;
    return {
      id: r.id,
      username: r.username,
      displayName: r.displayName,
      serverRole,
      isActive: Boolean(r.isActive),
      isTemporaryGuest: isTemporaryGuest(r),
      ownedCanvasCount,
      ownedLayerCount,
      opCount,
      isEmptyShell:
        serverRole !== 'admin' &&
        ownedCanvasCount === 0 &&
        ownedGroupCount === 0 &&
        ownedLayerCount === 0 &&
        opCount === 0,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  });
}

export async function adminResetUserPassword(userId: string, newPassword: string):Promise<{ id: string; username: string }> {
  if (!newPassword || newPassword.length < 6) {
    throw new Error('新密碼長度至少需 6 個字元');
  }

  const user = db.select().from(users).where(eq(users.id, userId)).get();
  if (!user || user.guestRemovedAt) {
    throw new Error('查無此使用者');
  }

  const passwordHash = await hashPassword(newPassword);
  db.update(users)
    .set({
      passwordHash,
      updatedAt: Date.now(),
    })
    .where(eq(users.id, userId))
    .run();

  return { id: user.id, username: user.username };
}

export async function adminResetPasswordByUsername(username: string, newPassword: string): Promise<{ id: string; username: string }> {
  if (!newPassword || newPassword.length < 6) {
    throw new Error('新密碼長度至少需 6 個字元');
  }

  const normalized = username.trim().toLowerCase();
  const user = db.select().from(users).where(eq(users.username, normalized)).get();
  if (!user || user.guestRemovedAt) {
    throw new Error(`查無使用者帳號 '${username}'`);
  }

  const passwordHash = await hashPassword(newPassword);
  db.update(users)
    .set({
      passwordHash,
      updatedAt: Date.now(),
    })
    .where(eq(users.id, user.id))
    .run();

  return { id: user.id, username: user.username };
}

export function adminUpdateUserRole(userId: string, newRole: ServerRole): void {
  const user = db.select().from(users).where(eq(users.id, userId)).get();
  if (!user || user.guestRemovedAt) throw new Error('查無此使用者');

  db.update(users)
    .set({ serverRole: newRole, updatedAt: Date.now() })
    .where(eq(users.id, userId))
    .run();
}

export function adminToggleUserStatus(userId: string, isActive: boolean): void {
  const user = db.select().from(users).where(eq(users.id, userId)).get();
  if (!user || user.guestRemovedAt) throw new Error('查無此使用者');

  db.update(users)
    .set({ isActive: isActive ? 1 : 0, updatedAt: Date.now() })
    .where(eq(users.id, userId))
    .run();
}

export function adminDeleteUser(targetUserId: string, actingAdminId: string): AdminDeleteUserResult {
  if (!targetUserId || targetUserId === actingAdminId) {
    throw new Error('無法刪除自己的帳號');
  }

  const tx = sqlite.transaction((): AdminDeleteUserResult => {
    const actor = sqlite
      .prepare('SELECT id, server_role, is_active, guest_removed_at FROM users WHERE id = ?')
      .get(actingAdminId) as { id: string; server_role: string; is_active: number; guest_removed_at: number | null } | undefined;
    if (!actor || actor.server_role !== 'admin' || !actor.is_active || actor.guest_removed_at) {
      throw new Error('執行刪除的管理員帳號無效');
    }

    const target = sqlite
      .prepare('SELECT id, username, display_name, server_role, is_active, guest_removed_at FROM users WHERE id = ?')
      .get(targetUserId) as
      | { id: string; username: string; display_name: string; server_role: string; is_active: number; guest_removed_at: number | null }
      | undefined;
    if (!target || target.guest_removed_at) {
      throw new Error('查無此使用者');
    }

    if (target.server_role === 'admin' && target.is_active) {
      const activeAdmins = sqlite
        .prepare("SELECT COUNT(*) AS cnt FROM users WHERE server_role = 'admin' AND is_active = 1 AND guest_removed_at IS NULL")
        .get() as { cnt: number };
      if ((Number(activeAdmins?.cnt) || 0) <= 1) {
        throw new Error('無法刪除系統最後一位啟用中的管理員');
      }
    }

    const now = Date.now();
    const ownedCanvases = sqlite
      .prepare('SELECT id FROM canvases WHERE owner_id = ?')
      .all(targetUserId) as Array<{ id: string }>;
    if (ownedCanvases.length > 0) {
      sqlite
        .prepare('UPDATE canvases SET owner_id = ?, updated_at = ? WHERE owner_id = ?')
        .run(actingAdminId, now, targetUserId);
      const ensureOwnerMember = sqlite.prepare(`
        INSERT INTO canvas_members (canvas_id, user_id, role, can_create_layer, can_delete_other_layer, can_export, can_manage_members, joined_at)
        VALUES (?, ?, 'owner', 1, 1, 1, 1, ?)
        ON CONFLICT(canvas_id, user_id) DO UPDATE SET
          role = 'owner',
          can_create_layer = 1,
          can_delete_other_layer = 1,
          can_export = 1,
          can_manage_members = 1
      `);
      for (const row of ownedCanvases) {
        ensureOwnerMember.run(row.id, actingAdminId, now);
      }
    }

    const ownedGroups = sqlite
      .prepare('SELECT id FROM canvas_groups WHERE owner_id = ?')
      .all(targetUserId) as Array<{ id: string }>;
    if (ownedGroups.length > 0) {
      sqlite
        .prepare('UPDATE canvas_groups SET owner_id = ? WHERE owner_id = ?')
        .run(actingAdminId, targetUserId);
      const ensureGroupMember = sqlite.prepare(
        'INSERT OR IGNORE INTO canvas_group_members (group_id, user_id) VALUES (?, ?)'
      );
      for (const row of ownedGroups) {
        ensureGroupMember.run(row.id, actingAdminId);
      }
    }

    const opTransfer = sqlite
      .prepare('UPDATE canvas_ops SET user_id = ? WHERE user_id = ?')
      .run(actingAdminId, targetUserId);

    const layerRelease = sqlite
      .prepare(
        `UPDATE layers
         SET owner_id = NULL,
             acl_mode = CASE WHEN acl_mode = 'owner_only' THEN 'shared_all' ELSE acl_mode END,
             updated_at = ?
         WHERE owner_id = ?`
      )
      .run(now, targetUserId);

    sqlite.prepare('DELETE FROM users WHERE id = ?').run(targetUserId);

    return {
      id: target.id,
      username: target.username,
      displayName: target.display_name,
      transferredCanvases: ownedCanvases.length,
      releasedLayers: Number(layerRelease.changes) || 0,
      transferredOps: Number(opTransfer.changes) || 0,
    };
  });

  return tx();
}

export function adminPurgeEmptyShellUsers(
  actingAdminId: string,
  options: { includeInactive?: boolean } = {}
): AdminPurgeEmptyResult {
  const includeInactive = options.includeInactive !== false;
  const tx = sqlite.transaction((): AdminPurgeEmptyResult => {
    const activeClause = includeInactive ? '' : 'AND u.is_active = 1';
    const candidates = sqlite
      .prepare(
        `SELECT u.id, u.username, u.display_name
         FROM users u
         WHERE u.id != ?
           AND u.server_role != 'admin'
           AND u.guest_removed_at IS NULL
           ${activeClause}
           AND NOT EXISTS (SELECT 1 FROM canvases c WHERE c.owner_id = u.id)
           AND NOT EXISTS (SELECT 1 FROM canvas_groups g WHERE g.owner_id = u.id)
           AND NOT EXISTS (SELECT 1 FROM layers l WHERE l.owner_id = u.id)
           AND NOT EXISTS (SELECT 1 FROM canvas_ops o WHERE o.user_id = u.id)
         ORDER BY u.created_at ASC`
      )
      .all(actingAdminId) as Array<{ id: string; username: string; display_name: string }>;

    const del = sqlite.prepare('DELETE FROM users WHERE id = ?');
    for (const candidate of candidates) {
      del.run(candidate.id);
    }

    return {
      deletedCount: candidates.length,
      deletedUsers: candidates.map((c) => ({
        id: c.id,
        username: c.username,
        displayName: c.display_name,
      })),
    };
  });

  return tx();
}
