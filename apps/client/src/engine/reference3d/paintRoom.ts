/**
 * Paint on 3D objects in a shared room: each finished stroke sends only the squares it changed, and
 * others' squares are laid in without touching what was painted here meanwhile. The room (server or
 * host) decides the order; where two people paint the same spot, the later one stays.
 *
 * An object's paint is fetched when it is first drawn here, so joining a room with many painted
 * objects costs nothing until they are looked at.
 */
import { PAINT3D_CHUNK_BYTES, unpackPaint3D, type Paint3DHead, type Paint3DPart, type Paint3DRecord, type Room3DAnswer, type Room3DMessage } from '@atelier/shared';
import type { PaintStep } from './canvasHistory';
import { compact, encodeMask, encodeSquare, expand, fitPatch, maskKey, partKey, readPatch, slices, texelsOf, toChunks, type Patch } from './paintPatch';
import { mayEditLayer3D, tellLayer3DDenied, room3d } from './room3d';
import { scene3dStore } from './scene3dStore';
import { emitSurfacePaintChange } from './surfacePaintBus';
import { surfacePaint3d } from './surfacePaint3d';

type PaintMessage = Extract<Room3DMessage, { t: 'paint' }>;
type Changes = Map<number, { mask: Uint8Array; parts: Set<Paint3DPart> }>;

interface ObjectSync {
  /** Painted here and not sent yet, and on its way */
  waiting: Changes;
  flying: Changes;
  /** All of it is on its way */
  flyingWhole: boolean;
  /** Squares someone else painted in while they were on their way: they go once more, so that the room has both */
  mixed: Set<number>;
  /** Something besides squares changed (cleared, another foil) */
  headChanged: boolean;
  /** All of it has to go: 'seed' only when the room has none */
  whole: 'first' | 'replace' | 'seed' | null;
  /** Here is what the room has */
  synced: boolean;
  asking: boolean;
  retryAt: number;
  /** Work on this object, one after the other */
  queue: Promise<unknown>;
}

const objects = new Map<string, ObjectSync>();
const syncOf = (objId: string): ObjectSync => {
  let o = objects.get(objId);
  if (!o) objects.set(objId, (o = { waiting: new Map(), flying: new Map(), flyingWhole: false, mixed: new Set(), headChanged: false, whole: null, synced: false, asking: false, retryAt: 0, queue: Promise.resolve() }));
  return o;
};
const hasWork = (o: ObjectSync) => o.waiting.size > 0 || o.headChanged || o.whole !== null;
const inTurn = <T,>(o: ObjectSync, work: () => Promise<T>): Promise<T> => {
  const done = o.queue.then(work, work);
  o.queue = done.catch((error) => console.warn('[3d room]', error));
  return done;
};
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Nobody waits for someone else's stroke to end: their paint is laid in right after it */
const untilIdle = async (objId: string) => { while (surfacePaint3d.busy(objId)) await wait(40); };
const inRoom = () => room3d.canvasId !== null && scene3dStore.getCanvasId() === room3d.canvasId;

function add(to: Changes, id: number, mask: Uint8Array, parts: Iterable<Paint3DPart>) {
  const have = to.get(id);
  if (!have) { to.set(id, { mask: mask.slice(), parts: new Set(parts) }); return; }
  for (let i = 0; i < mask.length; i++) if (mask[i]) have.mask[i] = 1;
  for (const part of parts) have.parts.add(part);
}

type Masks = ReadonlyMap<number, Uint8Array>;
/** Texels painted here that come after what the others sent: not sent yet, or (`sent`) on their way when theirs came */
const keepOf = (o: ObjectSync, sent: Masks) => (id: number): Uint8Array | null => {
  const a = o.waiting.get(id)?.mask, b = sent.get(id);
  return a && b ? a.map((v, i) => v | b[i]) : a ?? b ?? null;
};
const nothing: Masks = new Map();

/** The room has the object at another size: what was painted here and not sent goes over to that one */
function carry(objId: string, o: ObjectSync): (size: number) => void {
  const about = surfacePaint3d.about(objId), mine: Patch = new Map();
  if (!about) return () => undefined;
  for (const [id, { mask, parts }] of o.waiting) {
    mine.set(id, { mask, parts: Object.fromEntries([...parts].flatMap((part) => { const square = surfacePaint3d.square(objId, id, part); return square ? [[part, square]] : []; })) });
  }
  o.waiting.clear();
  return (size) => {
    if (!mine.size) return;
    surfacePaint3d.receive(objId, { ...about, blank: false }, mine, () => null, true);
    for (const [id, { mask, parts }] of fitPatch(mine, about.size, size)) if (mask) add(o.waiting, id, mask, Object.keys(parts) as Paint3DPart[]);
  };
}
const layWhole = (objId: string, o: ObjectSync, head: Paint3DHead, patch: Patch, sent: Masks): boolean => {
  const back = surfacePaint3d.about(objId)?.size === head.size ? null : carry(objId, o);
  const done = surfacePaint3d.receiveWhole(objId, head, patch, keepOf(o, sent));
  if (done && !surfacePaint3d.about(objId)?.coarse) back?.(head.size);
  return done;
};

function headOf(objId: string): Paint3DHead | null {
  const about = surfacePaint3d.about(objId);
  return about && { objId, size: about.size, blank: about.blank, ...(about.foil ? { foil: about.foil } : {}), fill: {} };
}

/** Everything of an object; squares of the most common colour are left out and named in `fill` */
async function wholeOf(objId: string): Promise<{ head: Paint3DHead; records: Paint3DRecord[] } | null> {
  const head = headOf(objId), about = surfacePaint3d.about(objId);
  if (!head || !about) return null;
  const records: Paint3DRecord[] = [], rest = slices(), count = (head.size / 64) ** 2;
  for (const part of about.parts) {
    const plain = new Map<number, number>(), squares: Array<Uint8ClampedArray | null> = [];
    for (let id = 0; id < count; id++) {
      const square = surfacePaint3d.square(objId, id, part);
      squares[id] = square && compact(square);
      if (squares[id]?.length === 4) { const v = texelsOf(squares[id]!)[0]; plain.set(v, (plain.get(v) ?? 0) + 1); }
      await rest();
    }
    const most = [...plain].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (most !== undefined) head.fill[part] = [...new Uint8Array(new Uint32Array([most]).buffer)];
    for (let id = 0; id < count; id++) {
      const square = squares[id];
      if (square && !(square.length === 4 && texelsOf(square)[0] === most)) records.push([partKey(id, part), encodeSquare(square)]);
      await rest();
    }
  }
  return { head, records };
}

async function changedSquares(objId: string, changes: Changes): Promise<Paint3DRecord[]> {
  const records: Paint3DRecord[] = [], rest = slices();
  for (const [id, { mask, parts }] of changes) {
    if (mask.some((v) => !v)) records.push([maskKey(id), encodeMask(mask)]);
    for (const part of parts) {
      const square = surfacePaint3d.square(objId, id, part);
      if (square) records.push([partKey(id, part), encodeSquare(compact(square))]);
    }
    await rest();
  }
  return records;
}

/** Gets the room's paint for an object; what was painted here and not sent yet stays on top */
async function fetchPaint(objId: string, o: ObjectSync): Promise<boolean> {
  const { link } = room3d;
  if (!link) return false;
  o.asking = true;
  try {
    const answer = await link.ask({ t: 'get', objId });
    if (link !== room3d.link) return false;
    if (!answer?.ok) { o.retryAt = Date.now() + 2000; return false; }
    // From here on others' strokes come one by one, after this
    o.asking = false;
    o.synced = true;
    if (!answer.paint) { room3d.paints.delete(objId); return true; }
    const { head, data } = answer.paint, patch = await readPatch(data, head.size);
    if (!patch) return false;
    await surfacePaint3d.load(objId, scene3dStore.paintFileOf(objId));
    await untilIdle(objId);
    return layWhole(objId, o, head, patch, nothing);
  } finally {
    o.asking = false;
  }
}

/** The room does not take it. Someone else's layer: the paint goes back to what everyone sees */
async function refuse(objId: string, o: ObjectSync, why: 'full' | 'size' | 'denied', seed: boolean) {
  o.waiting.clear();
  if (!seed) { if (why === 'denied') tellLayer3DDenied(); else room3d.onRefused?.(why); }
  if (why !== 'denied' || room3d.link?.role === 'host') return;
  o.synced = false;
  if (room3d.paints.has(objId)) await fetchPaint(objId, o);
  else if (!seed) surfacePaint3d.receive(objId, { size: surfacePaint3d.about(objId)?.size ?? 1024, blank: true }, new Map(), () => null);
}

async function send(objId: string, o: ObjectSync): Promise<void> {
  const { link } = room3d;
  if (!link) return;
  const layerId = scene3dStore.layerOf(objId);
  await surfacePaint3d.load(objId, scene3dStore.paintFileOf(objId));
  await untilIdle(objId);
  // Squares painted over an older copy would undo what others did meanwhile
  if (link.role !== 'host' && !o.synced && room3d.paints.has(objId) && o.whole !== 'replace') {
    await fetchPaint(objId, o);
    if (!o.synced) { o.retryAt = Date.now() + 1500; return; }
    await untilIdle(objId);
  }
  if (o.whole === 'seed' && room3d.paints.has(objId)) o.whole = null;
  const seed = o.whole === 'seed';
  let whole: PaintMessage['whole'] = o.whole === 'replace' ? 'replace' : o.whole || !room3d.paints.has(objId) ? 'first' : undefined;
  if (whole === 'replace' && !room3d.paints.has(objId)) whole = 'first';
  const was = o.whole;
  o.whole = null;
  o.headChanged = false;
  o.flying = o.waiting;
  o.waiting = new Map();
  o.flyingWhole = whole !== undefined;
  o.mixed.clear();
  const giveBack = () => {
    for (const [id, { mask, parts }] of o.flying) add(o.waiting, id, mask, parts);
    o.flying = new Map();
    o.flyingWhole = false;
  };
  const all = whole ? await wholeOf(objId) : null;
  const head = all?.head ?? headOf(objId);
  if (!head) {
    // An older version of the scene without paint was put back
    o.flying = new Map();
    o.flyingWhole = false;
    if (was !== 'replace' || !room3d.paints.has(objId)) return;
    await link.ask({ t: 'paint', layerId: scene3dStore.layerOf(objId), head: { objId, size: 1024, blank: true, fill: {} }, whole: 'replace', data: new Uint8Array() });
    return;
  }
  if (!mayEditLayer3D(layerId)) {
    o.flying = new Map();
    o.flyingWhole = false;
    await refuse(objId, o, 'denied', false);
    return;
  }
  const chunks = toChunks(all?.records ?? await changedSquares(objId, o.flying), link.role === 'server' ? PAINT3D_CHUNK_BYTES : 1024 * 1024);
  for (let i = 0; i < chunks.length;) {
    const msg: PaintMessage = { t: 'paint', layerId, head, ...(whole && i === 0 ? { whole } : {}), data: chunks[i].data };
    if (link.role === 'host') { link.tell(msg); i++; continue; }
    const answer = await link.ask(msg);
    if (answer?.ok) {
      room3d.paints.add(objId);
      o.synced = true;
      for (const id of chunks[i].ids) if (!chunks.some((later, k) => k > i && later.ids.has(id))) o.flying.delete(id);
      i++;
      continue;
    }
    if (answer?.why === 'later') { await wait(400); continue; }
    giveBack();
    if (!answer) { if (was) o.whole = was; o.headChanged = true; o.retryAt = Date.now() + 1500; return; }
    if (answer.why === 'exists') {
      room3d.paints.add(objId);
      if (seed) { o.waiting.clear(); o.headChanged = false; }
      if (was !== 'replace') { await fetchPaint(objId, o); return; }
      o.whole = 'replace';
      return;
    }
    if (answer.why === 'whole') {
      // Someone gave it another size, or the room lost it
      if (await fetchPaint(objId, o) && !room3d.paints.has(objId)) o.whole = 'first';
      return;
    }
    o.waiting.clear();
    await refuse(objId, o, answer.why === 'full' || answer.why === 'size' ? answer.why : 'denied', seed);
    return;
  }
  room3d.paints.add(objId);
  o.synced = true;
  for (const [id, parts] of [...o.mixed].map((id) => [id, squareParts(objId)] as const)) add(o.waiting, id, new Uint8Array(64 * 64).fill(whole ? 1 : 0), parts);
  o.mixed.clear();
  o.flying = new Map();
  o.flyingWhole = false;
}
const squareParts = (objId: string): Paint3DPart[] => [...(surfacePaint3d.about(objId)?.parts ?? [])];

let pumping = false, again: ReturnType<typeof setTimeout> | null = null;
async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    for (;;) {
      if (!room3d.link || !room3d.live || !inRoom()) return;
      const next = [...objects].find(([, o]) => hasWork(o) && o.retryAt <= Date.now());
      if (!next) break;
      const [objId, o] = next;
      await inTurn(o, () => send(objId, o)).catch(() => { o.retryAt = Date.now() + 2000; });
    }
  } finally {
    pumping = false;
  }
  if ([...objects.values()].some(hasWork)) {
    if (again) clearTimeout(again);
    again = setTimeout(() => void pump(), 500);
  }
}

/** Lays in what someone else painted */
async function lay(msg: PaintMessage, o: ObjectSync, sent: Masks): Promise<boolean> {
  const { head } = msg, patch = await readPatch(msg.data, head.size);
  if (!patch) return false;
  await untilIdle(head.objId);
  if (msg.whole) return layWhole(head.objId, o, head, patch, sent);
  return surfacePaint3d.receive(head.objId, head, patch, keepOf(o, sent));
}

export const paintRoom = {
  /** Painted, undone or redone here. `before`: the squares as they were; null: all of it changed */
  changed(objId: string, before: PaintStep['tiles'] | null) {
    if (!inRoom()) return;
    const o = syncOf(objId);
    if (!before) {
      o.whole = 'replace';
      o.waiting.clear();
    } else {
      o.headChanged = true;
      for (const [id, tile] of before) {
        const mask = new Uint8Array(64 * 64), parts = Object.keys(tile) as Paint3DPart[];
        for (const part of parts) {
          const now = surfacePaint3d.square(objId, id, part);
          if (!now) continue;
          const a = texelsOf(expand(tile[part]!)), b = texelsOf(now);
          for (let i = 0; i < mask.length; i++) if (a[i] !== b[i]) mask[i] = 1;
        }
        if (mask.some(Boolean)) add(o.waiting, id, mask, parts);
      }
    }
    setTimeout(() => void pump());
  },
  /** The object is about to be drawn */
  wants(objId: string) {
    if (!room3d.live || !room3d.link || room3d.link.role === 'host' || !room3d.paints.has(objId) || !inRoom()) return;
    const o = syncOf(objId);
    if (o.synced || o.asking || o.retryAt > Date.now()) return;
    o.asking = true;
    void inTurn(o, async () => {
      if (!o.synced) await fetchPaint(objId, o);
      else o.asking = false;
      emitSurfacePaintChange();
    }).catch(() => undefined);
  },
  /** Another room, or the same one again: everything may have changed meanwhile */
  entered(newRoom: boolean) {
    if (newRoom) objects.clear();
    for (const o of objects.values()) { o.synced = false; o.asking = false; o.retryAt = 0; }
  },
  /** The room told what it holds. Paint of this canvas that it does not know goes there */
  ready() {
    if (room3d.link?.role === 'server') {
      for (const s of [scene3dStore.canvasScene(), ...scene3dStore.openLayers().values()]) for (const { id, paintTextureId } of s?.objects ?? []) {
        if (!room3d.paints.has(id) && (paintTextureId || surfacePaint3d.hasPaint(id)) && !syncOf(id).whole) syncOf(id).whole = 'seed';
      }
    }
    emitSurfacePaintChange();
    void pump();
  },
  /** Someone else painted */
  receive(msg: PaintMessage) {
    const { objId } = msg.head, o = syncOf(objId);
    room3d.paints.add(objId);
    // Not looked at yet: all of it is fetched when it is. While that is on its way, it holds this too
    if (!o.synced || o.asking) { emitSurfacePaintChange(); return; }
    const sent = new Map<number, Uint8Array>();
    for (const id of new Set((unpackPaint3D(msg.data, msg.head.size) ?? []).map(([key]) => Math.floor(key / 8)))) {
      const mine = o.flying.get(id);
      if (mine) sent.set(id, mine.mask);
      if (mine || o.flyingWhole) o.mixed.add(id);
    }
    void inTurn(o, () => lay(msg, o, sent)).then((done) => { if (!done) o.synced = false; }, () => { o.synced = false; });
  },
  /** Host: a member painted, or asks for an object */
  async answer(msg: PaintMessage | Extract<Room3DMessage, { t: 'get' }>, from: string | null): Promise<Room3DAnswer> {
    const objId = msg.t === 'get' ? msg.objId : msg.head.objId, o = syncOf(objId);
    return inTurn<Room3DAnswer>(o, async () => {
      const here = await surfacePaint3d.load(objId, scene3dStore.paintFileOf(objId));
      if (msg.t === 'get') {
        await untilIdle(objId);
        const all = here ? await wholeOf(objId) : null;
        return { ok: true, paint: all && { head: all.head, data: toChunks(all.records, Infinity)[0].data } };
      }
      if (msg.head.size > room3d.maxSize) return { ok: false, why: 'size' };
      if (msg.whole === 'first' && here) return { ok: false, why: 'exists' };
      if (!msg.whole && surfacePaint3d.about(objId)?.size !== msg.head.size) return { ok: false, why: 'whole' };
      if (!(await lay(msg, o, nothing))) return { ok: false, why: 'denied' };
      room3d.paints.add(objId);
      room3d.link?.tell(msg, from);
      return { ok: true };
    });
  },
};
room3d.paint = paintRoom;
if (room3d.live) setTimeout(() => paintRoom.ready());
