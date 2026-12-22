import {
  MAX_CANVAS_PAINT3D_BYTES, PAINT3D_MASK, packPaint3D, unpackPaint3D,
  type Paint3DHead, type Paint3DRecord, type Room3DAnswer, type Room3DMessage,
} from '@atelier/shared';
import { sqlite } from '../db';

type Kind = 'scene' | 'layer' | 'paint';

const readPart = (canvasId: string, kind: Kind, id: string): string | null =>
  (sqlite.prepare('SELECT data FROM canvas_3d WHERE canvas_id = ? AND kind = ? AND id = ?').get(canvasId, kind, id) as { data: string } | undefined)?.data ?? null;

const savePart = (canvasId: string, kind: Kind, id: string, data: unknown): void => {
  sqlite.prepare('INSERT OR REPLACE INTO canvas_3d (canvas_id, kind, id, data, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(canvasId, kind, id, JSON.stringify(data), Date.now());
};

export function readRoomScene3D(canvasId: string): unknown {
  const data = readPart(canvasId, 'scene', '');
  return data ? JSON.parse(data) : null;
}
export const saveRoomScene3D = (canvasId: string, scene: unknown): void => savePart(canvasId, 'scene', '', scene);

const usedBytes = (canvasId: string): number =>
  (sqlite.prepare('SELECT COALESCE(SUM(LENGTH(data)), 0) AS total FROM canvas_3d_squares WHERE canvas_id = ?').get(canvasId) as { total: number }).total;

function dropPaint(canvasId: string, objId: string): void {
  sqlite.prepare('DELETE FROM canvas_3d_squares WHERE canvas_id = ? AND object_id = ?').run(canvasId, objId);
  sqlite.prepare("DELETE FROM canvas_3d WHERE canvas_id = ? AND kind = 'paint' AND id = ?").run(canvasId, objId);
}

/** Paint of objects that are in no scene any more goes when its place is needed */
function dropUnused(canvasId: string, keep: string): void {
  const rows = sqlite.prepare('SELECT kind, id, data FROM canvas_3d WHERE canvas_id = ?').all(canvasId) as Array<{ kind: Kind; id: string; data: string }>;
  const scenes = rows.filter((row) => row.kind !== 'paint').map((row) => row.data);
  for (const { kind, id } of rows) {
    if (kind === 'paint' && id !== keep && !scenes.some((scene) => scene.includes(JSON.stringify(id)))) dropPaint(canvasId, id);
  }
}

function takePaint(canvasId: string, msg: Extract<Room3DMessage, { t: 'paint' }>): Room3DAnswer {
  const { head, whole } = msg, { objId } = head;
  const records = unpackPaint3D(msg.data, head.size);
  if (!records) return { ok: false, why: 'denied' };
  const had = readPart(canvasId, 'paint', objId), known = had ? (JSON.parse(had) as Paint3DHead) : null;
  if (whole === 'first' && known) return { ok: false, why: 'exists' };
  if (!whole && known?.size !== head.size) return { ok: false, why: 'whole' };
  if (usedBytes(canvasId) + msg.data.length > MAX_CANVAS_PAINT3D_BYTES) {
    dropUnused(canvasId, objId);
    if (usedBytes(canvasId) + msg.data.length > MAX_CANVAS_PAINT3D_BYTES) return { ok: false, why: 'full' };
  }
  sqlite.transaction(() => {
    if (whole) dropPaint(canvasId, objId);
    savePart(canvasId, 'paint', objId, whole ? head : { ...head, fill: { ...head.fill, ...known!.fill } });
    const put = sqlite.prepare('INSERT OR REPLACE INTO canvas_3d_squares (canvas_id, object_id, square, data) VALUES (?, ?, ?, ?)');
    for (const [key, bytes] of records) if (key % 8 !== PAINT3D_MASK) put.run(canvasId, objId, key, bytes);
  })();
  return { ok: true };
}

function givePaint(canvasId: string, objId: string): { head: Paint3DHead; data: Uint8Array } | null {
  const head = readPart(canvasId, 'paint', objId);
  if (!head) return null;
  const rows = sqlite.prepare('SELECT square, data FROM canvas_3d_squares WHERE canvas_id = ? AND object_id = ?').all(canvasId, objId) as Array<{ square: number; data: Buffer }>;
  return { head: JSON.parse(head) as Paint3DHead, data: packPaint3D(rows.map((row): Paint3DRecord => [row.square, row.data])) };
}

/** Whether the painter may send this is checked by the caller */
export function answerRoom3D(canvasId: string, msg: Room3DMessage): Room3DAnswer {
  if (msg.t === 'get') return { ok: true, paint: givePaint(canvasId, msg.objId) };
  if (msg.t === 'paint') return takePaint(canvasId, msg);
  if (msg.t === 'layer') {
    savePart(canvasId, 'layer', msg.layerId, msg.scene);
    return { ok: true };
  }
  const rows = sqlite.prepare("SELECT kind, id, data FROM canvas_3d WHERE canvas_id = ? AND kind IN ('layer', 'paint')").all(canvasId) as Array<{ kind: Kind; id: string; data: string }>;
  return {
    ok: true,
    layers: Object.fromEntries(rows.filter((row) => row.kind === 'layer').map((row) => [row.id, JSON.parse(row.data)])),
    paints: rows.filter((row) => row.kind === 'paint').map((row) => row.id),
  };
}
