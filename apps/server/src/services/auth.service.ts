import crypto from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { eq, lt } from 'drizzle-orm';
import { db, sqlite } from '../db';
import { users } from '../db/schema';
import {
  AuthErrorCode,
  RegisterDto,
  UserModel,
  UserPayload,
} from '@atelier/shared';

/** A rejected account request: `code` lets clients show the message in the user's language. */
export class AuthError extends Error {
  constructor(readonly code: AuthErrorCode, message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

/** `{ error, code }` reply body for a thrown error; `code` only when the error carries one. */
export function authErrorBody(err: unknown): { error: string; code?: AuthErrorCode } {
  const error = err instanceof Error ? err.message : String(err);
  return err instanceof AuthError ? { error, code: err.code } : { error };
}

export async function hashPassword(password: string): Promise<string> {
  return hash(password, {
    memoryCost: 19456,
    timeCost: 2,
    outputLen: 32,
    parallelism: 1,
  });
}

export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

export function sanitizeDisplayName(raw: string): string {
  if (typeof raw !== 'string') throw new AuthError('AUTH_DISPLAY_NAME_INVALID', '顯示名稱必須是文字');
  const name = raw.replace(/[\u0000-\u001F\u007F-\u009F]/g, '').trim();
  if (!name || Array.from(name).length > 40) throw new AuthError('AUTH_DISPLAY_NAME_INVALID', '顯示名稱長度須為 1～40 個字元');
  return name;
}

export function validateAvatarUrl(raw: string | null): string | null {
  if (raw === null || raw === '') return null;
  if (typeof raw !== 'string') throw new AuthError('AUTH_AVATAR_INVALID', '頭像網址必須是文字');
  if (raw.length > 256 * 1024) throw new AuthError('AUTH_AVATAR_TOO_LARGE', '頭像網址不可超過 256 KiB');
  if (!/[\s\u0000-\u001F\u007F-\u009F]/u.test(raw)) {
    if (/^https:\/\//i.test(raw)) {
      try {
        if (new URL(raw).protocol === 'https:') return raw;
      } catch {
        // Invalid URL.
      }
    }
    const image = /^data:image\/(?:png|jpeg|webp);base64,([a-z0-9+/]+)(={0,2})$/i.exec(raw);
    if (image) {
      const [, data, padding] = image;
      const remainder = data.length % 4;
      if (remainder !== 1 && (!padding || remainder + padding.length === 4)) return raw;
    }
  }
  throw new AuthError('AUTH_AVATAR_INVALID', '頭像必須使用有效的 HTTPS 網址或 PNG、JPEG、WebP Base64 圖片');
}

export function findUserByUsername(username: string): UserModel | null {
  const row = db.select().from(users).where(eq(users.username, username.trim().toLowerCase())).get();
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    passwordHash: row.passwordHash,
    avatarUrl: row.avatarUrl,
    serverRole: row.serverRole as 'admin' | 'member' | 'guest',
    isActive: Boolean(row.isActive),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function findUserById(id: string): UserModel | null {
  const row = db.select().from(users).where(eq(users.id, id)).get();
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    passwordHash: row.passwordHash,
    avatarUrl: row.avatarUrl,
    serverRole: row.serverRole as 'admin' | 'member' | 'guest',
    isActive: Boolean(row.isActive),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function registerUser(dto: RegisterDto): Promise<UserPayload> {
  const normalizedUsername = dto.username.trim().toLowerCase();
  const displayName = sanitizeDisplayName(dto.displayName);
  const existing = findUserByUsername(normalizedUsername);
  if (existing) {
    throw new AuthError('AUTH_USERNAME_TAKEN', '該使用者帳號已存在，請使用其他帳號');
  }

  const id = crypto.randomUUID();
  const passwordHash = await hashPassword(dto.password);
  const now = Date.now();

  const newUser = {
    id,
    username: normalizedUsername,
    displayName,
    passwordHash,
    avatarUrl: null,
    serverRole: dto.serverRole || 'member',
    isActive: 1,
    createdAt: now,
    updatedAt: now,
  };

  db.insert(users).values(newUser).run();

  return {
    id: newUser.id,
    username: newUser.username,
    displayName: newUser.displayName,
    serverRole: newUser.serverRole as 'admin' | 'member' | 'guest',
    avatarUrl: null,
  };
}

export async function registerGuestUser(displayName?: string): Promise<UserPayload> {
  const id = crypto.randomUUID();
  const shortId = id.substring(0, 6);
  const name = sanitizeDisplayName(displayName === undefined ? `訪客畫師 #${shortId}` : displayName);
  const now = Date.now();
  const dummyHash = await hashPassword(crypto.randomUUID());

  const newUser = {
    id,
    username: `guest_${shortId}`,
    displayName: name,
    passwordHash: dummyHash,
    avatarUrl: null,
    serverRole: 'guest' as const,
    isActive: 1,
    createdAt: now,
    updatedAt: now,
  };

  db.insert(users).values(newUser).run();

  return {
    id: newUser.id,
    username: newUser.username,
    displayName: newUser.displayName,
    serverRole: 'guest',
    avatarUrl: null,
  };
}

export function isTemporaryGuest(user: Pick<typeof users.$inferSelect, 'id' | 'username' | 'serverRole' | 'passwordHash'>): boolean {
  return user.serverRole !== 'admin' &&
    (user.username === `guest_${user.id.slice(0, 6)}` || user.passwordHash === 'guest_hash');
}

/** Delete an unused guest, retaining an inactive identity if its artwork still references it. */
export function removeGuestIdentity(userId: string, keepArtwork = false): boolean {
  const user = db.select().from(users).where(eq(users.id, userId)).get();
  if (!user || user.guestRemovedAt || !isTemporaryGuest(user)) return false;
  try {
    db.delete(users).where(eq(users.id, userId)).run();
  } catch (error) {
    if ((error as { code?: string }).code !== 'SQLITE_CONSTRAINT_FOREIGNKEY') throw error;
    if (!keepArtwork) return false;
    const now = Date.now();
    db.update(users).set({ isActive: 0, guestRemovedAt: now, updatedAt: now }).where(eq(users.id, userId)).run();
  }
  return true;
}

export function cleanupExpiredGuests(maxAgeMs = 24 * 60 * 60 * 1000): number {
  return sqlite.transaction(() => {
    const expired = db.select().from(users).where(lt(users.updatedAt, Date.now() - maxAgeMs)).all()
      .filter((row) => !row.guestRemovedAt && isTemporaryGuest(row));
    if (!expired.length) return 0;

    // SQLite also permits cascading user references. Check those before attempting deletion.
    const quote = (identifier: string) => `"${identifier.replaceAll('"', '""')}"`;
    const references = sqlite.prepare(`
      SELECT s.name AS tableName, fk."from" AS columnName
      FROM sqlite_schema AS s JOIN pragma_foreign_key_list(s.name) AS fk
      WHERE s.type = 'table' AND fk."table" = 'users' AND (fk."to" = 'id' OR fk."to" IS NULL)
    `).all() as { tableName: string; columnName: string }[];
    const checks = references.map(({ tableName, columnName }) => sqlite.prepare(
      `SELECT 1 FROM ${quote(tableName)} WHERE ${quote(columnName)} = ? LIMIT 1`,
    ));
    let deleted = 0;
    for (const guest of expired) {
      if (!checks.some((check) => check.get(guest.id)) && removeGuestIdentity(guest.id, false)) deleted++;
    }
    return deleted;
  }).immediate();
}

export function toUserPayload(user: UserModel): UserPayload {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    serverRole: user.serverRole,
    avatarUrl: user.avatarUrl,
  };
}

export function updateUserProfile(
  userId: string,
  updates: { displayName?: string; avatarUrl?: string | null }
): UserPayload {
  const user = findUserById(userId);
  if (!user) throw new AuthError('AUTH_USER_NOT_FOUND', '使用者不存在');

  const patch: Partial<typeof users.$inferInsert> = { updatedAt: Date.now() };
  if (updates.displayName !== undefined) {
    patch.displayName = sanitizeDisplayName(updates.displayName);
  }
  if (updates.avatarUrl !== undefined) {
    patch.avatarUrl = validateAvatarUrl(updates.avatarUrl);
  }

  db.update(users).set(patch).where(eq(users.id, userId)).run();
  const updated = findUserById(userId)!;
  return toUserPayload(updated);
}

/**
 * Promotes a guest user to 'member' when they create their own room so they have full room-owner capabilities.
 */
export function promoteGuestToMember(userId: string): UserPayload | null {
  const user = findUserById(userId);
  if (!user) return null;
  if (user.serverRole === 'guest') {
    db.update(users)
      .set({ serverRole: 'member', updatedAt: Date.now() })
      .where(eq(users.id, userId))
      .run();
    const updated = findUserById(userId)!;
    return toUserPayload(updated);
  }
  return toUserPayload(user);
}
