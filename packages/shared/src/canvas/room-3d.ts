/**
 * 3D layers and the paint on 3D objects in a shared room (3D 上色同步). The same messages go through
 * the server and through a direct room, where the host's program answers them.
 *
 * Paint travels as squares of 64 × 64 texels. A square replaces the one the room had; its mask says
 * which texels the painter changed, so that others keep what they painted beside it meanwhile.
 */

/** A 3D scene as text at most, the same for the canvas's own scene and a layer's */
export const ROOM_SCENE3D_MAX_CHARS = 256 * 1024;
export const PAINT3D_SIZES = [1024, 2048, 4096] as const;
export const PAINT3D_SQUARE = 64;
/** The most one message carries, small enough for guests */
export const PAINT3D_CHUNK_BYTES = 200 * 1024;
/** The most paint one canvas keeps on a server */
export const MAX_CANVAS_PAINT3D_BYTES = 192 * 1024 * 1024;
/** Which part of the paint a square belongs to; MASK: which of its texels changed */
export const PAINT3D_PARTS = ['albedo', 'look', 'relief', 'glow', 'normal', 'glass'] as const;
export type Paint3DPart = (typeof PAINT3D_PARTS)[number];
export const PAINT3D_MASK = 7;
const MAX_SQUARE_BYTES = 17 * 1024;

export interface Paint3DHead {
  objId: string;
  size: number;
  /** No paint: the object looks like itself */
  blank: boolean;
  foil?: { envPreset: string; bands: number; surround?: number };
  /** Per part, the colour (r, g, b, a) of every square that is not sent */
  fill: Partial<Record<Paint3DPart, number[]>>;
}

export type Room3DMessage =
  | { t: 'hello' }
  | { t: 'layer'; layerId: string; scene: Record<string, unknown> }
  /** `whole`: replaces all paint of the object; 'first' only when the room has none yet */
  | { t: 'paint'; layerId: string | null; head: Paint3DHead; whole?: 'first' | 'replace'; data: Uint8Array }
  | { t: 'get'; objId: string };

export type Room3DAnswer =
  | { ok: true; layers?: Record<string, unknown>; paints?: string[]; maxSize?: number; paint?: { head: Paint3DHead; data: Uint8Array } | null }
  /** later: too fast, send again; whole: the room does not have this object at this size; exists: it already has paint; full: no room left */
  | { ok: false; why: 'later' | 'whole' | 'exists' | 'full' | 'denied' | 'size' };

export type Paint3DRecord = [key: number, bytes: Uint8Array];
export const paint3DKey = (square: number, part: number) => square * 8 + part;

export function packPaint3D(records: readonly Paint3DRecord[]): Uint8Array {
  const out = new Uint8Array(records.reduce((sum, [, bytes]) => sum + 8 + bytes.length, 0));
  const view = new DataView(out.buffer);
  let at = 0;
  for (const [key, bytes] of records) {
    view.setUint32(at, key, true);
    view.setUint32(at + 4, bytes.length, true);
    out.set(bytes, at + 8);
    at += 8 + bytes.length;
  }
  return out;
}

/** Null when it is not a list of squares for a texture of this size */
export function unpackPaint3D(data: unknown, size: number): Paint3DRecord[] | null {
  const bytes = data instanceof Uint8Array ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : null;
  if (!bytes) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), squares = (size / PAINT3D_SQUARE) ** 2;
  const out: Paint3DRecord[] = [];
  let at = 0;
  while (at < bytes.length) {
    if (at + 8 > bytes.length) return null;
    const key = view.getUint32(at, true), length = view.getUint32(at + 4, true), part = key % 8;
    if (length < 1 || length > MAX_SQUARE_BYTES || at + 8 + length > bytes.length) return null;
    if (Math.floor(key / 8) >= squares || (part >= PAINT3D_PARTS.length && part !== PAINT3D_MASK)) return null;
    out.push([key, bytes.subarray(at + 8, at + 8 + length)]);
    at += 8 + length;
  }
  return out;
}

const isId = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= 128;

function normalizeHead(raw: unknown): Paint3DHead | null {
  const h = raw as Partial<Paint3DHead> | null;
  if (!h || typeof h !== 'object' || !isId(h.objId) || !(PAINT3D_SIZES as readonly number[]).includes(h.size as number)) return null;
  const fill: Paint3DHead['fill'] = {};
  for (const part of PAINT3D_PARTS) {
    const colour = h.fill?.[part];
    if (Array.isArray(colour) && colour.length === 4 && colour.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)) fill[part] = colour;
  }
  const rawSurround = h.foil && typeof h.foil.surround === 'number' && Number.isFinite(h.foil.surround)
    ? Math.max(0, Math.min(1, h.foil.surround))
    : 0;
  const foil = h.foil && typeof h.foil.envPreset === 'string' && h.foil.envPreset.length <= 40 && Number.isFinite(h.foil.bands)
    ? { envPreset: h.foil.envPreset, bands: Math.max(0.5, Math.min(8, h.foil.bands)), ...(rawSurround > 0 ? { surround: rawSurround } : {}) } : undefined;
  return { objId: h.objId, size: h.size as number, blank: h.blank === true, ...(foil ? { foil } : {}), fill };
}

/** What a painter sent, checked; null when it is not one of these messages */
export function normalizeRoom3DMessage(raw: unknown): Room3DMessage | null {
  const m = raw as Record<string, unknown> | null;
  if (!m || typeof m !== 'object') return null;
  if (m.t === 'hello') return { t: 'hello' };
  if (m.t === 'get') return isId(m.objId) ? { t: 'get', objId: m.objId } : null;
  if (m.t === 'layer') {
    const scene = m.scene as Record<string, unknown> | null;
    if (!isId(m.layerId) || !scene || typeof scene !== 'object' || Array.isArray(scene)) return null;
    if (!Array.isArray(scene.objects) || scene.objects.length > 200) return null;
    try { if (JSON.stringify(scene).length > ROOM_SCENE3D_MAX_CHARS) return null; } catch { return null; }
    return { t: 'layer', layerId: m.layerId, scene };
  }
  if (m.t === 'paint') {
    const head = normalizeHead(m.head);
    if (!head || (m.layerId !== null && !isId(m.layerId))) return null;
    const data = m.data instanceof ArrayBuffer ? new Uint8Array(m.data) : m.data;
    if (!(data instanceof Uint8Array)) return null;
    const whole = m.whole === 'first' || m.whole === 'replace' ? m.whole : undefined;
    return { t: 'paint', layerId: m.layerId, head, ...(whole ? { whole } : {}), data };
  }
  return null;
}
