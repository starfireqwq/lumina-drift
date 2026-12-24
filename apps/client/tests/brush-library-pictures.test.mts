import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AtelierBrushPreset } from '@atelier/shared';

/** Just enough IndexedDB for the brush library: one store, answers after the current task */
const stored = new Map<string, unknown>();
let reads: string[] = [];
type Request = { result?: unknown; error?: unknown; onsuccess?: () => void; onerror?: () => void; onupgradeneeded?: () => void };
class Transaction {
  oncomplete?: () => void;
  onabort?: () => void;
  error: unknown = null;
  private waiting = 0;
  private draft = new Map(stored);
  constructor() { setImmediate(() => this.settle()); }
  private settle() {
    if (this.waiting) return;
    stored.clear();
    for (const [key, value] of this.draft) stored.set(key, value);
    this.oncomplete?.();
  }
  private answer(result: unknown): Request {
    const request: Request = { result };
    this.waiting++;
    setImmediate(() => { this.waiting--; request.onsuccess?.(); if (!this.waiting) setImmediate(() => this.settle()); });
    return request;
  }
  abort() { this.draft = new Map(stored); this.onabort?.(); }
  objectStore() {
    return {
      get: (key: string) => { reads.push(key); return this.answer(structuredClone(this.draft.get(key))); },
      put: (value: unknown, key: string) => { this.draft.set(key, structuredClone(value)); return this.answer(key); },
      delete: (key: string) => { this.draft.delete(key); return this.answer(undefined); },
      openCursor: (range: { from: string; to: string }) => {
        const keys = [...this.draft.keys()].filter((key) => key >= range.from && key < range.to).sort();
        const request: Request = {};
        let at = 0;
        const step = () => {
          this.waiting++;
          setImmediate(() => {
            this.waiting--;
            const key = keys[at++];
            request.result = key === undefined ? null : { value: structuredClone(this.draft.get(key)), continue: step };
            request.onsuccess?.();
            if (!this.waiting) setImmediate(() => this.settle());
          });
        };
        step();
        return request;
      },
    };
  }
}
Object.assign(globalThis, {
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  IDBKeyRange: { bound: (from: string, to: string) => ({ from, to }) },
  indexedDB: { open: () => { const request: Request = { result: { transaction: () => new Transaction(), createObjectStore() {} } }; setImmediate(() => request.onsuccess?.()); return request; } },
});

const picture = (n: number, length = 5000) => `data:image/png;base64,${String(n).repeat(length)}`;
const brush = (n: number, extra: Partial<AtelierBrushPreset> = {}): AtelierBrushPreset => ({
  id: `b${n}`, name: `筆刷 ${n}`, category: '測試', version: '2.0', createdAt: 0,
  properties: { size: 10 + n, opacity: 1, hardness: 1, spacing: 0.1 }, tipDataUrl: picture(n), textureDataUrl: picture(9), ...extra,
} as AtelierBrushPreset);
const assets = () => [...stored.keys()].filter((key) => key.startsWith('asset/'));

test('a library keeps references to its pictures and reads them only when asked', async () => {
  // As 1.7 and older stored it: everything in one value
  stored.set('presets', { brushes: [brush(1), brush(2), brush(3, { tipDataUrl: 'data:tiny' })], groups: ['測試'] });
  const lib = await import('../src/services/brushLibrary.ts');
  await lib.updateBrushLibrary((library) => ({ ...library }));
  const own = () => lib.getBrushLibrary().brushes.filter((item) => /^b\d/.test(item.id));
  assert.equal(assets().length, 3); // tips 1 and 2, and the texture they share
  assert.ok(own()[0].tipDataUrl!.startsWith('lumina-asset:'));
  assert.equal(own()[2].tipDataUrl, 'data:tiny');

  reads = [];
  await lib.updateBrushLibrary((library) => ({ ...library, brushes: library.brushes.map((item) => item.id === 'b1' ? { ...item, name: '改名' } : item) }));
  assert.deepEqual(reads.filter((key) => key.startsWith('asset/')), []); // renaming needs no picture
  assert.equal(assets().length, 3);

  const whole = await lib.wholeBrush(own()[0]);
  assert.equal(whole.name, '改名');
  assert.equal(whole.tipDataUrl, picture(1));
  assert.equal(whole.textureDataUrl, picture(9));

  // At hand now: applied at once, so what follows a pick sees the new brush
  let at = 0;
  lib.withBrushPictures(own()[0], (ready) => { at = ready.properties.size as number; });
  assert.equal(at, 11);
  assert.equal(lib.brushPictureNow(own()[0].tipDataUrl!), picture(1));
  assert.equal(lib.brushPictureNow(picture(5)), picture(5));

  // Not at hand: read first, once for two askers
  assert.equal(lib.brushPictureNow(own()[1].tipDataUrl!), undefined);
  reads = [];
  const [a, b] = await Promise.all([lib.loadBrushPicture(own()[1].tipDataUrl!), lib.loadBrushPicture(own()[1].tipDataUrl!)]);
  assert.equal(a, picture(2));
  assert.equal(b, picture(2));
  assert.equal(reads.length, 1);
});

test('copies share pictures, saving over a brush replaces them, deleting drops the ones left over', async () => {
  const lib = await import('../src/services/brushLibrary.ts');
  const find = (id: string) => lib.getBrushLibrary().brushes.find((item) => item.id === id)!;
  await lib.updateBrushLibrary((library) => ({ ...library, brushes: [...library.brushes, { ...find('b1'), id: 'copy' }] }));
  assert.equal(assets().length, 3);
  assert.equal((await lib.wholeBrush(find('copy'))).tipDataUrl, picture(1));

  await lib.updateBrushLibrary((library) => ({ ...library, brushes: library.brushes.map((item) => item.id === 'b1' ? brush(1, { tipDataUrl: picture(7) }) : item) }));
  assert.equal(assets().length, 4); // the copy still uses tip 1
  assert.ok(find('b1').tipDataUrl!.startsWith('lumina-asset:'));

  await lib.updateBrushLibrary((library) => ({ ...library, brushes: library.brushes.filter((item) => item.id !== 'copy') }));
  assert.equal(assets().length, 3);
  assert.equal((await lib.wholeBrush(find('b1'))).tipDataUrl, picture(7));
  assert.equal((await lib.wholeBrush(find('b2'))).textureDataUrl, picture(9));
});

test('a picture that cannot be read is left out when painting and stops an export', async () => {
  const lib = await import('../src/services/brushLibrary.ts');
  const lost = brush(4, { tipDataUrl: 'lumina-asset:gone', textureDataUrl: null });
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal((await lib.wholeBrush(lost)).tipDataUrl, '');
    assert.equal(await lib.loadBrushPicture('lumina-asset:gone'), '');
    await assert.rejects(lib.wholeBrushes([lost]));
  } finally { console.warn = warn; }
});

test('the pictures kept at hand stay within their limit, the last one always included', async () => {
  const lib = await import('../src/services/brushLibrary.ts');
  const large = [1, 2, 3, 4].map((n) => brush(n, { id: `large${n}`, tipDataUrl: picture(n, 9_000_000), textureDataUrl: null }));
  await lib.updateBrushLibrary((library) => ({ ...library, brushes: [...library.brushes, ...large] }));
  const tips = large.map(({ id }) => lib.getBrushLibrary().brushes.find((item) => item.id === id)!.tipDataUrl!);
  for (const tip of tips) assert.equal((await lib.loadBrushPicture(tip)).length, 9_000_022);
  assert.deepEqual(tips.map((tip) => lib.brushPictureNow(tip) !== undefined), [false, false, true, true]);
});
