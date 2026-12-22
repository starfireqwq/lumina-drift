/**
 * Edits sent to a server room that the server has not echoed back yet. Socket.IO resends them after a
 * reconnect, but only while the page lives; edits still waiting after a moment are therefore also kept in
 * IndexedDB, and offered again the next time the room opens after a crash.
 */
import { detachOfflineTile } from './offlineStore';

export interface OutboxScope {
  origin: string;
  userId: string;
  canvasId: string;
}

export interface OutboxRow {
  id: string;
  session: string;
  at: number;
  event: 'op_commit' | 'tile_patch';
  opId: string;
  packet: any;
}

export interface OutboxStorage {
  put(rows: OutboxRow[]): Promise<void>;
  remove(ids: string[]): Promise<void>;
  load(prefix: string): Promise<OutboxRow[]>;
}

/** A healthy connection echoes well within this, so nothing is written to disk */
export const OUTBOX_WAIT_MS = 800;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export const outboxPrefix = (s: OutboxScope) => `${s.origin}\0${s.userId}\0${s.canvasId}\0`;

interface Pending extends OutboxRow {
  canvasId: string;
  stored: boolean;
}

export class UnsyncedOutbox {
  private pending: Pending[] = [];
  private counter = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Storage calls run one after another, so a removal never overtakes the write it belongs to */
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly storage: OutboxStorage,
    private readonly session: string,
    private readonly now: () => number = Date.now
  ) {}

  public get size(): number {
    return this.pending.length;
  }

  public track(scope: OutboxScope, event: OutboxRow['event'], opId: string, packet: any): void {
    const at = this.now();
    const order = `${String(at).padStart(15, '0')}_${String(this.counter++).padStart(8, '0')}`;
    this.pending.push({
      id: outboxPrefix(scope) + order,
      session: this.session,
      at,
      event,
      opId,
      packet,
      canvasId: scope.canvasId,
      stored: false,
    });
    this.arm();
  }

  /** The server handles a room's edits in order, so an echo also settles everything sent before it */
  public ack(canvasId: string, opId: string): void {
    const idx = this.pending.findIndex((p) => p.canvasId === canvasId && p.opId === opId);
    if (idx >= 0) this.settle((p, i) => p.canvasId === canvasId && i <= idx);
  }

  /** A rejection carries no op id: it always answers the oldest edit still waiting */
  public reject(canvasId: string): void {
    const idx = this.pending.findIndex((p) => p.canvasId === canvasId);
    if (idx >= 0) this.settle((_, i) => i === idx);
  }

  /** Writes edits that have waited too long; `all` when the page may be about to go */
  public flush(all = false): Promise<void> {
    const due = this.pending.filter((p) => !p.stored && (all || this.now() - p.at >= OUTBOX_WAIT_MS));
    if (due.length === 0) return this.queue;
    for (const p of due) p.stored = true;
    const rows = due.map(({ canvasId: _canvasId, stored: _stored, ...row }) => row);
    return this.enqueue(async () => {
      try {
        await this.storage.put(rows);
      } catch (err) {
        for (const p of due) p.stored = false;
        throw err;
      }
    });
  }

  /** Edits a dead session left for this room, oldest first */
  public async leftovers(scope: OutboxScope, liveSessions: ReadonlySet<string>): Promise<OutboxRow[]> {
    await this.queue;
    const rows = (await this.storage.load(outboxPrefix(scope))).filter((r) => !liveSessions.has(r.session));
    const tooOld = rows.filter((r) => this.now() - r.at > MAX_AGE_MS);
    if (tooOld.length) await this.discard(tooOld);
    return rows.filter((r) => !tooOld.includes(r)).sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  public discard(rows: OutboxRow[]): Promise<void> {
    return this.enqueue(() => this.storage.remove(rows.map((r) => r.id)));
  }

  private settle(match: (p: Pending, index: number) => boolean): void {
    const done = this.pending.filter(match);
    this.pending = this.pending.filter((p) => !done.includes(p));
    const ids = done.filter((p) => p.stored).map((p) => p.id);
    if (ids.length) void this.enqueue(() => this.storage.remove(ids));
  }

  private enqueue(job: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(job).catch((err) => console.warn('[Outbox] Could not store unsent edits:', err));
    return this.queue;
  }

  private arm(): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
      if (this.pending.some((p) => !p.stored)) this.arm();
    }, OUTBOX_WAIT_MS);
  }
}

const DB_NAME = 'LuminaDrift_Unsynced';
const STORE = 'packets';

/** A tile can be a view into a much larger buffer, which would be stored whole */
function withOwnTiles(row: OutboxRow): OutboxRow {
  const { packet } = row;
  if (Array.isArray(packet?.tiles)) return { ...row, packet: { ...packet, tiles: packet.tiles.map(detachOfflineTile) } };
  if (Array.isArray(packet?.payload?.tiles)) {
    return { ...row, packet: { ...packet, payload: { ...packet.payload, tiles: packet.payload.tiles.map(detachOfflineTile) } } };
  }
  return row;
}

export function indexedDbOutboxStorage(): OutboxStorage {
  let opening: Promise<IDBDatabase> | null = null;
  const open = () => (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB is unavailable.'));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((err) => {
    opening = null;
    throw err;
  }));
  const write = async (work: (store: IDBObjectStore) => void) => {
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      work(tx.objectStore(STORE));
    });
  };
  return {
    put: (rows) => write((store) => rows.forEach((row) => store.put(withOwnTiles(row)))),
    remove: (ids) => write((store) => ids.forEach((id) => store.delete(id))),
    load: async (prefix) => {
      const db = await open();
      return new Promise((resolve, reject) => {
        const req = db.transaction(STORE).objectStore(STORE).getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`));
        req.onsuccess = () => resolve(req.result as OutboxRow[]);
        req.onerror = () => reject(req.error);
      });
    },
  };
}
