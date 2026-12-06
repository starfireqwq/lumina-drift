import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { LayerModel } from '@atelier/shared';
import {
  applyBoxNumber,
  boxAabb,
  boxToNumbers,
  buildSnapLines,
  flipBox,
  snapBoxMove,
} from '../src/utils/transformSnap.ts';
import { paintCoverage, selectionStrokeMask, smoothMaskBuffer } from '../src/engine/selectionAdvanced.ts';
import {
  SELECTION_SLOT_LIMIT,
  deleteSelectionSlot,
  loadSelectionSlots,
  saveSelectionSlot,
} from '../src/utils/selectionSlots.ts';
import { writePngBlobToSystemClipboard } from '../src/utils/clipboardImage.ts';
import { ClipboardStoreImpl, type CopiedLayer, type LayerClipboard } from '../src/services/clipboardStore.ts';
import { DEFAULT_SHORTCUTS } from '../src/engine/ShortcutManager.ts';
import { translations } from '../src/locales/all.ts';

function setGlobal(t: TestContext, key: string, value: unknown) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  });
}

const memoryStorage = () => {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => { map.set(k, String(v)); },
    removeItem: (k: string) => { map.delete(k); },
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
  } as unknown as Storage & { map: Map<string, string> };
};

// ---------- T2 smart guides + numeric bar ----------

test('smart guides snap a moved box onto the canvas centre and thirds within the threshold', () => {
  const lines = buildSnapLines(900, 600);
  // Box centre at (453, 297): 3px from the canvas centre on both axes
  const box = { x: 403, y: 257, width: 100, height: 80, rotation: 0 };
  const { box: snapped, guides } = snapBoxMove(box, lines, 6);
  assert.equal(snapped.x + snapped.width / 2, 450);
  assert.equal(snapped.y + snapped.height / 2, 300);
  assert.ok(guides.some((g) => g.axis === 'x' && g.value === 450 && g.kind === 'center'));
  assert.ok(guides.some((g) => g.axis === 'y' && g.value === 300 && g.kind === 'center'));
  // Left edge 2px from the first third (300): pulled onto it
  const third = snapBoxMove({ x: 302, y: 10, width: 40, height: 40, rotation: 0 }, lines, 6);
  assert.equal(third.box.x, 300);
  assert.ok(third.guides.some((g) => g.kind === 'third' && g.value === 300));
  // Beyond the threshold: untouched, no guides
  const far = snapBoxMove({ x: 120, y: 120, width: 40, height: 40, rotation: 0 }, lines, 6);
  assert.deepEqual(far.box, { x: 120, y: 120, width: 40, height: 40, rotation: 0 });
  assert.equal(far.guides.length, 0);
});

test('smart guides snap to other layers\' edges and centres, using the rotated frame', () => {
  const lines = buildSnapLines(1000, 1000, [{ x: 600, y: 100, w: 200, h: 100 }]);
  const right = snapBoxMove({ x: 497, y: 400, width: 100, height: 100, rotation: 0 }, lines, 5);
  assert.equal(right.box.x + right.box.width, 600); // its right edge meets the layer's left edge
  assert.ok(right.guides.some((g) => g.kind === 'layer' && g.value === 600));
  const rotated = { x: 0, y: 0, width: 100, height: 100, rotation: Math.PI / 4 };
  const frame = boxAabb(rotated);
  assert.ok(Math.abs(frame.w - 100 * Math.SQRT2) < 1e-9);
  assert.ok(Math.abs(frame.x - (50 - 50 * Math.SQRT2)) < 1e-9);
});

test('numeric bar reads and writes X / Y / W / H / angle, W·H locked together, flips keep the centre', () => {
  const box = { x: 10, y: 20, width: 200, height: 100, rotation: Math.PI / 2 };
  assert.deepEqual(boxToNumbers(box), { x: 10, y: 20, w: 200, h: 100, angle: 90 });
  assert.equal(boxToNumbers({ ...box, rotation: (-190 * Math.PI) / 180 }).angle, 170);
  const moved = applyBoxNumber(box, 'x', 50);
  assert.equal(moved.x, 50);
  const locked = applyBoxNumber(box, 'w', 100, true);
  assert.equal(locked.width, 100);
  assert.equal(locked.height, 50);
  assert.equal(locked.x + locked.width / 2, 110); // centre kept
  assert.equal(locked.y + locked.height / 2, 70);
  const free = applyBoxNumber(box, 'h', 40, false);
  assert.equal(free.width, 200);
  assert.equal(free.height, 40);
  assert.equal(applyBoxNumber(box, 'angle', -45).rotation, -Math.PI / 4);
  assert.equal(applyBoxNumber(box, 'w', Number.NaN), box);
  const flipped = flipBox(box, 'h');
  assert.equal(flipped.width, -200);
  assert.equal(flipped.x + flipped.width / 2, 110);
  assert.deepEqual(boxToNumbers(flipped), boxToNumbers(box)); // the frame on screen is the same
  const twice = flipBox(flipBox(box, 'v'), 'v');
  assert.equal(twice.height, 100);
  assert.equal(twice.y, 20);
});

// ---------- T4 selection stroke / smooth / slots ----------

const squareMask = (w: number, h: number, x0: number, y0: number, size: number) => {
  const data = new Uint8Array(w * h);
  for (let y = y0; y < y0 + size; y++) for (let x = x0; x < x0 + size; x++) data[y * w + x] = 255;
  return data;
};

test('selection stroke paints a band outside / inside / centred on the edge', () => {
  const w = 30, h = 30;
  const data = squareMask(w, h, 10, 10, 10); // x,y 10..19
  const bounds = { minX: 10, minY: 10, maxX: 19, maxY: 19 };
  const at = (r: NonNullable<ReturnType<typeof selectionStrokeMask>>, x: number, y: number) => r.coverage[(y - r.y) * r.w + (x - r.x)];
  const outside = selectionStrokeMask(data, w, h, bounds, 2, 'outside')!;
  assert.equal(at(outside, 9, 15), 255);
  assert.equal(at(outside, 8, 15), 255);
  assert.equal(at(outside, 6, 15), 0);
  assert.equal(at(outside, 12, 15), 0); // nothing inside
  const inside = selectionStrokeMask(data, w, h, bounds, 2, 'inside')!;
  assert.equal(at(inside, 10, 15), 255);
  assert.equal(at(inside, 11, 15), 255);
  assert.equal(at(inside, 14, 15), 0);
  assert.equal(at(inside, 9, 15), 0); // nothing outside
  const centre = selectionStrokeMask(data, w, h, bounds, 2, 'center')!;
  assert.equal(at(centre, 9, 15), 255);
  assert.equal(at(centre, 10, 15), 255);
  assert.equal(at(centre, 13, 15), 0);
  assert.equal(at(centre, 6, 15), 0);
  assert.equal(selectionStrokeMask(new Uint8Array(w * h), w, h, bounds, 2, 'outside'), null);
});

test('stroke colour composites source-over onto premultiplied pixels', () => {
  const px = new Uint8Array([0, 0, 255, 255, 0, 0, 0, 0]);
  assert.equal(paintCoverage(px, new Uint8Array([255, 128]), '#ff0000'), true);
  assert.deepEqual([...px.subarray(0, 4)], [255, 0, 0, 255]);
  assert.equal(px[7], 128); // half coverage on transparent → half alpha
  assert.equal(paintCoverage(new Uint8Array(4), new Uint8Array([0]), '#00ff00'), false);
});

test('smooth drops specks and rounds corners but keeps a hard edge', () => {
  const w = 40, h = 40;
  const data = squareMask(w, h, 8, 8, 20);
  data[2 * w + 35] = 255; // a lone speck
  const out = smoothMaskBuffer(data, w, h, 3);
  assert.equal(out[2 * w + 35], 0);
  assert.equal(out[18 * w + 18], 255);
  assert.equal(out[8 * w + 8], 0); // the sharp corner rounds off
  assert.ok(out.every((v) => v === 0 || v === 255));
});

test('selection slots save, load and delete per canvas, newest first, capped', () => {
  const storage = memoryStorage();
  const snapshot = { width: 8, height: 8, bounds: { minX: 1, minY: 1, maxX: 2, maxY: 2 }, activePixelCount: 4, compression: 'raw' as const, data: new Uint8Array([255, 255, 255, 255]) };
  assert.equal(saveSelectionSlot('canvasA', '頭髮', snapshot, storage), 'saved');
  assert.equal(saveSelectionSlot('canvasA', 'x', null, storage), 'empty');
  assert.equal(saveSelectionSlot('canvasA', 'huge', { ...snapshot, data: new Uint8Array(2_000_000) }, storage), 'too_large');
  const [slot] = loadSelectionSlots('canvasA', storage);
  assert.equal(slot.name, '頭髮');
  assert.deepEqual([...slot.snapshot.data], [255, 255, 255, 255]);
  assert.deepEqual(slot.snapshot.bounds, snapshot.bounds);
  assert.equal(loadSelectionSlots('canvasB', storage).length, 0);
  for (let i = 0; i < SELECTION_SLOT_LIMIT + 3; i++) saveSelectionSlot('canvasA', `s${i}`, snapshot, storage);
  const all = loadSelectionSlots('canvasA', storage);
  assert.equal(all.length, SELECTION_SLOT_LIMIT);
  assert.equal(all[0].name, `s${SELECTION_SLOT_LIMIT + 2}`);
  assert.equal(deleteSelectionSlot('canvasA', all[0].id, storage), true);
  assert.equal(loadSelectionSlots('canvasA', storage).length, SELECTION_SLOT_LIMIT - 1);
  storage.setItem('atelier_selection_slots:bad', '{not json');
  assert.deepEqual(loadSelectionSlots('bad', storage), []);
});

// ---------- E2 transparent PNG clipboard + copy merged ----------

test('transparent PNG goes through the desktop nativeImage bridge, else ClipboardItem', async (t) => {
  const blob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: 'image/png' });
  const sent: Uint8Array[] = [];
  setGlobal(t, 'window', { atelierDesktop: { clipboard: { writePng: async (d: Uint8Array) => { sent.push(d); return true; } } } });
  assert.equal(await writePngBlobToSystemClipboard(blob), true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 0x89);

  const written: unknown[] = [];
  class FakeItem { constructor(public items: Record<string, Blob>) {} }
  setGlobal(t, 'window', {});
  setGlobal(t, 'ClipboardItem', FakeItem);
  setGlobal(t, 'navigator', { clipboard: { write: async (items: unknown[]) => { written.push(...items); } } });
  assert.equal(await writePngBlobToSystemClipboard(blob), true);
  assert.equal((written[0] as FakeItem).items['image/png'], blob);

  setGlobal(t, 'navigator', {});
  assert.equal(await writePngBlobToSystemClipboard(blob), false);
  assert.equal(await writePngBlobToSystemClipboard(null), false);
});

test('copy merged has its own Ctrl+Shift+C shortcut and the main process keeps the alpha via nativeImage', () => {
  const item = DEFAULT_SHORTCUTS.find((s) => s.id === 'action_copy_merged');
  assert.equal(item?.defaultCombo, 'Control+Shift+KeyC');
  assert.equal(DEFAULT_SHORTCUTS.filter((s) => s.defaultCombo === 'Control+Shift+KeyC').length, 1);
  const main = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8');
  assert.match(main, /atelier:clipboard-write-png/);
  assert.match(main, /nativeImage\.createFromBuffer/);
  assert.match(main, /isAuthorizedMainSender\(event\)/);
  const tools = readFileSync(new URL('../src/components/workspace/tools/useSelectionTools.ts', import.meta.url), 'utf8');
  assert.equal(tools.match(/writeCanvasToSystemClipboard\(source\)/g)?.length, 2);
});

// ---------- group / animation folder copy → paste on another canvas ----------

function fakeClipboardDb() {
  const rows = new Map<string, { id: string; value: unknown }>();
  let initialized = false;
  const db = {
    createObjectStore() { initialized = true; },
    transaction(_name: string, _mode: IDBTransactionMode) {
      const tx = {
        oncomplete() {},
        onabort() {},
        objectStore() {
          const run = <T,>(op: () => T) => {
            const request = { result: undefined as T | undefined, error: null as unknown, onerror() {} };
            queueMicrotask(() => {
              try {
                request.result = structuredClone(op());
                tx.oncomplete();
              } catch (error) {
                request.error = error;
                request.onerror();
                tx.onabort();
              }
            });
            return request;
          };
          return {
            get: (id: string) => run(() => rows.get(id)),
            getKey: (id: string) => run(() => (rows.has(id) ? id : undefined)),
            put: (row: { id: string; value: unknown }) => run(() => { rows.set(row.id, structuredClone(row)); return row.id; }),
            delete: (id: string) => run(() => rows.delete(id)),
          };
        },
      };
      return tx;
    },
  };
  return {
    open() {
      const request = { result: db, onupgradeneeded() {}, onsuccess() {} };
      queueMicrotask(() => {
        if (!initialized) request.onupgradeneeded();
        request.onsuccess();
      });
      return request;
    },
  };
}

const tile = (v: number) => ({ col: 0, row: 0, width: 1, height: 1, compression: 'raw' as const, data: Uint8Array.of(v, v, v, 255) });
const model = (id: string, extra: Partial<LayerModel> = {}) => ({ id, name: id, layerType: 'raster', ...extra } as LayerModel);
const leaf = (id: string, v: number, extra: Partial<LayerModel> = {}): CopiedLayer => ({ model: model(id, extra), tiles: [tile(v)], children: [] });

test('a group holding an animation folder survives copy → reload → paste on another canvas', async (t) => {
  setGlobal(t, 'indexedDB', fakeClipboardDb());
  setGlobal(t, 'localStorage', memoryStorage());
  const anim: CopiedLayer = {
    model: model('anim', { layerType: 'group', meta: { animation: { fps: 12, length: 3, labels: [{ frame: 0, text: 'A' }] } } }),
    tiles: [],
    children: [
      leaf('cel1', 10, { parentId: 'anim', meta: { cel: { hold: 2, mark: 'key' } } }),
      leaf('cel2', 20, { parentId: 'anim', meta: { cel: { hold: 1, mark: 'inbetween', note: '中割' } } }),
    ],
  };
  const group: CopiedLayer = {
    model: model('folder', { layerType: 'group', blendMode: 'multiply', opacity: 0.6 }),
    tiles: [],
    children: [
      anim,
      { ...leaf('ink', 99, { parentId: 'folder' }), mask: { model: model('ink_mask', { layerType: 'mask', parentId: 'ink' }), tiles: [tile(128)] } },
      { model: model('vec', { layerType: 'vector', parentId: 'folder' }), tiles: [], children: [],
        strokes: [{ id: 's1', anchors: [{ x: 1, y: 2 }], baseWidth: 3 } as unknown as NonNullable<CopiedLayer['strokes']>[number]] },
    ],
  };
  const clip: LayerClipboard = { width: 800, height: 600, items: [group] };
  const source = new ClipboardStoreImpl();
  assert.deepEqual(await source.saveLayerClipboard(clip, true), { persisted: true, quotaExceeded: false });

  // Another canvas (a fresh store, as after switching canvases / reloading) reads it back
  const target = new ClipboardStoreImpl();
  const pasted = await target.loadLayerClipboard(true);
  assert.ok(pasted);
  assert.equal(pasted.width, 800);
  const [folder] = pasted.items;
  assert.equal(folder.model.layerType, 'group');
  assert.equal(folder.model.blendMode, 'multiply');
  assert.deepEqual(folder.children.map((c) => c.model.id), ['anim', 'ink', 'vec']);
  const [animOut, inkOut, vecOut] = folder.children;
  assert.deepEqual(animOut.model.meta?.animation, { fps: 12, length: 3, labels: [{ frame: 0, text: 'A' }] });
  assert.deepEqual(animOut.children.map((c) => [c.model.id, c.model.meta?.cel?.hold, c.model.meta?.cel?.mark]), [['cel1', 2, 'key'], ['cel2', 1, 'inbetween']]);
  assert.equal(animOut.children[1].model.meta?.cel?.note, '中割');
  assert.equal(animOut.children[0].tiles[0].compression, 'lz4');
  assert.equal(inkOut.mask?.model.id, 'ink_mask');
  assert.equal(inkOut.mask?.tiles[0].compression, 'lz4');
  assert.equal(vecOut.strokes?.[0].id, 's1');
});

test('batch 1 strings exist in all four locales', () => {
  for (const lang of ['zh-TW', 'zh-CN', 'en-US', 'ja-JP'] as const) {
    const tr = translations[lang];
    for (const key of ['aspect', 'snap', 'snapTitle', 'flipH', 'flipV', 'angle', 'numeric'] as const) assert.ok(tr.transformPlus[key], `${lang} transformPlus.${key}`);
    for (const key of ['stroke', 'inside', 'center', 'outside', 'smooth', 'slots', 'saveSlot', 'loadSlot'] as const) assert.ok(tr.selectionPlus[key], `${lang} selectionPlus.${key}`);
  }
});
