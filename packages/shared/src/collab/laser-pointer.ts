/**
 * M2 laser pointer: a glowing trail other painters see for a moment. It never touches layers,
 * history or saved files; Socket.IO relays it volatile and P2P rooms relay it through the host.
 */
export interface LaserPointerPoint {
  x: number;
  y: number;
}

export interface LaserPointerPacket {
  canvasId: string;
  /** One press of the pointer; points of the same stroke join into one trail */
  strokeId: string;
  points: LaserPointerPoint[];
  color: string;
  /** The press ended */
  done?: boolean;
  userId?: string;
  displayName?: string;
}

/** Each point of the trail fades out over this long */
export const LASER_FADE_MS = 2500;
export const LASER_MAX_POINTS_PER_PACKET = 48;
const COORD_LIMIT = 1_000_000;
const HEX = /^#[0-9a-fA-F]{6}$/;

export function normalizeLaserPointerPacket(raw: unknown): LaserPointerPacket | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const v = raw as Record<string, unknown>;
  if (typeof v.canvasId !== 'string' || !v.canvasId || v.canvasId.length > 128) return null;
  if (typeof v.strokeId !== 'string' || !v.strokeId || v.strokeId.length > 64) return null;
  if (!Array.isArray(v.points) || v.points.length > LASER_MAX_POINTS_PER_PACKET) return null;
  const points: LaserPointerPoint[] = [];
  for (const p of v.points) {
    if (!p || typeof p !== 'object') return null;
    const { x, y } = p as Record<string, unknown>;
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (Math.abs(x) > COORD_LIMIT || Math.abs(y) > COORD_LIMIT) return null;
    points.push({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 });
  }
  if (points.length === 0 && v.done !== true) return null;
  const out: LaserPointerPacket = {
    canvasId: v.canvasId,
    strokeId: v.strokeId,
    points,
    color: typeof v.color === 'string' && HEX.test(v.color) ? v.color : '#ff2d55',
  };
  if (v.done === true) out.done = true;
  if (typeof v.userId === 'string' && v.userId.length <= 128) out.userId = v.userId;
  if (typeof v.displayName === 'string') out.displayName = v.displayName.slice(0, 40);
  return out;
}

/** Opacity of a trail point `age` ms after it arrived: holds briefly, then eases out to 0 */
export function laserTrailAlpha(age: number): number {
  if (age <= 0) return 1;
  if (age >= LASER_FADE_MS) return 0;
  const t = age / LASER_FADE_MS;
  return t < 0.2 ? 1 : 1 - ((t - 0.2) / 0.8) ** 2;
}

export interface LaserTrail {
  strokeId: string;
  userId: string;
  displayName: string;
  color: string;
  points: Array<LaserPointerPoint & { at: number }>;
  done: boolean;
}

/** Folds a packet into the trails map (keyed by user + stroke) and drops points older than the fade */
export function mergeLaserPacket(trails: Map<string, LaserTrail>, packet: LaserPointerPacket, now: number): Map<string, LaserTrail> {
  const userId = packet.userId ?? 'unknown';
  const key = `${userId}:${packet.strokeId}`;
  const trail = trails.get(key) ?? { strokeId: packet.strokeId, userId, displayName: packet.displayName ?? '', color: packet.color, points: [], done: false };
  trail.points.push(...packet.points.map((p) => ({ ...p, at: now })));
  if (trail.points.length > 600) trail.points.splice(0, trail.points.length - 600);
  trail.done = trail.done || Boolean(packet.done);
  trails.set(key, trail);
  return pruneLaserTrails(trails, now);
}

export function pruneLaserTrails(trails: Map<string, LaserTrail>, now: number): Map<string, LaserTrail> {
  for (const [key, trail] of trails) {
    trail.points = trail.points.filter((p) => now - p.at < LASER_FADE_MS);
    if (trail.points.length === 0) trails.delete(key);
  }
  return trails;
}
