import assert from 'node:assert/strict';
import { randomFillSync } from 'node:crypto';
import { createRequire } from 'node:module';
import { test, type TestContext } from 'node:test';
import JSZip from 'jszip';
import { compressTileBuffer, decompressTileBuffer, type LayerModel } from '@atelier/shared';
import { unpackKraProject, unpackSupportedProject } from '../src/engine/ExternalProjectImporter.ts';
import { LuminaProjectEngine } from '../src/engine/LuminaProjectEngine.ts';
import { assertSafeZipEntryPath, inspectZipArchive, loadSafeZipArchive, ZipSafetyError, type ZipSafetyErrorCode } from '../src/engine/zipSafeGuard.ts';
import { ClipboardStoreImpl, type LayerClipboard } from '../src/services/clipboardStore.ts';
import { isQuotaExceededError, OfflineSessionStore } from '../src/services/offlineStore.ts';

const isZipError = (code: ZipSafetyErrorCode) => (error: unknown) => error instanceof ZipSafetyError && error.code === code;

test('ZIP validates original paths before JSZip can normalize files or directories', async () => {
  for (const name of ['../evil.txt', '/etc/passwd', 'C:\\Windows\\foo', 'layers/../../x', '', 'bad\0name', '\\server\\share']) {
    assert.throws(() => assertSafeZipEntryPath(name), isZipError('ZIP_SLIP'));
  }
  for (const name of ['layers/raster..png', 'project.json', 'layers\\hierarchy.json']) assertSafeZipEntryPath(name);
  const zip = new JSZip();
  zip.file('layers/../project.json', '{}', { createFolders: false });
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  const parsed = await JSZip.loadAsync(bytes);
  assert.ok(parsed.file('project.json'));
  assert.throws(() => inspectZipArchive(parsed), isZipError('ZIP_SLIP'));
  await assert.rejects(loadSafeZipArchive(bytes), isZipError('ZIP_SLIP'));
  await assert.rejects(LuminaProjectEngine.unpackProject(bytes), isZipError('ZIP_SLIP'));
  await assert.rejects(unpackKraProject(bytes), isZipError('ZIP_SLIP'));
  await assert.rejects(unpackSupportedProject(bytes, 'project.bin'), isZipError('ZIP_SLIP'));

  const directory = new JSZip().file('../', '', { dir: true, createFolders: false });
  await assert.rejects(loadSafeZipArchive(await directory.generateAsync({ type: 'uint8array' })), isZipError('ZIP_SLIP'));
});

test('ZIP rejects too many entries and checks declared decompressed size before reading', async () => {
  const zip = new JSZip().file('first.txt', 'a'.repeat(60_000)).file('second.txt', 'b'.repeat(60_000));
  const compressed = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', streamFiles: true });
  assert.ok(compressed.length < 1000);
  assert.throws(() => inspectZipArchive(zip, { maxEntries: 1 }), isZipError('ZIP_TOO_MANY_ENTRIES'));
  await assert.rejects(loadSafeZipArchive(compressed, { maxEntries: 1 }), isZipError('ZIP_TOO_MANY_ENTRIES'));
  await assert.rejects(loadSafeZipArchive(compressed, { maxSingleFileBytes: 59_999 }), isZipError('ZIP_FILE_TOO_LARGE'));
  await assert.rejects(loadSafeZipArchive(compressed, { maxSingleFileBytes: 60_000, maxTotalBytes: 119_999 }), isZipError('ZIP_TOTAL_TOO_LARGE'));

  const { zip: parsed, budget } = await loadSafeZipArchive(compressed, { maxTotalBytes: 120_000 });
  const entry = parsed.file('first.txt')!;
  await Promise.all([budget.readString(entry), budget.readBase64(entry)]);
  assert.equal(budget.totalBytesRead, 120_000);
  await assert.rejects(budget.readUint8Array(entry), isZipError('ZIP_TOTAL_TOO_LARGE'));
});

test('ZIP bounds actual output when the declared size is missing or incorrect', async () => {
  const zip = new JSZip().file('first.txt', 'a'.repeat(40_000));
  const compressed = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const parsed = await JSZip.loadAsync(compressed);
  const entry = parsed.file('first.txt')! as JSZip.JSZipObject & { _data: { uncompressedSize: number } };
  entry._data.uncompressedSize = 1;
  const budget = inspectZipArchive(parsed, { maxSingleFileBytes: 6000 });
  await assert.rejects(budget.readUint8Array(entry), isZipError('ZIP_FILE_TOO_LARGE'));
  const totalBudget = inspectZipArchive(parsed, { maxSingleFileBytes: 50_000, maxTotalBytes: 6000 });
  await assert.rejects(totalBudget.readString(entry), isZipError('ZIP_TOTAL_TOO_LARGE'));
  assert.equal(budget.totalBytesRead, 0);
});

function setGlobal(t: TestContext, key: string, value: unknown) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  });
}

test('valid Lumina and Krita archives pass magic-byte detection with guarded reads', async (t) => {
  const lumina = new JSZip().file('project.json', '{"canvas":{"title":"ZIP 測試"}}')
    .file('layers/hierarchy.json', '[]').file('vectors.json', '{}').file('preview.png', new Uint8Array([1, 2, 3, 4]));
  const luminaBytes = await lumina.generateAsync({ type: 'uint8array' });
  const result = await unpackSupportedProject(new Blob([luminaBytes]), 'project.bin');
  assert.equal(result.format, 'lumina');
  assert.equal(result.project.meta.canvas.title, 'ZIP 測試');
  assert.equal(result.project.previewDataUrl, 'data:image/png;base64,AQIDBA==');

  const require = createRequire(import.meta.url);
  const { DOMParser } = createRequire(require.resolve('pixi.js'))('@xmldom/xmldom') as { DOMParser: typeof globalThis.DOMParser };
  setGlobal(t, 'DOMParser', class {
    parseFromString(source: string, type: DOMParserSupportedType) {
      const image = new DOMParser().parseFromString(source, type).getElementsByTagName('IMAGE')[0];
      assert.ok(image);
      return { querySelector: () => ({ children: [], getAttribute: (name: string) => image.getAttribute(name) }) };
    }
  });
  const kra = new JSZip().file('mimetype', 'application/x-krita').file('maindoc.xml', '<DOC><IMAGE name="ZIP" width="64" height="64"/></DOC>')
    .file('mergedimage.png', new Uint8Array([1, 2, 3, 4]));
  const kraResult = await unpackSupportedProject(await kra.generateAsync({ type: 'arraybuffer' }), 'project.bin');
  assert.equal(kraResult.format, 'kra');
  assert.equal(kraResult.project.meta.canvas.title, 'project.bin');
  assert.ok(kraResult.project.previewDataUrl?.endsWith('AQIDBA=='));
});

function fakeClipboardDb() {
  const rows = new Map<string, { id: string; value: any }>();
  let initialized = false;
  let quotaExceeded = false;
  const db = {
    createObjectStore(name: string, options: { keyPath: string }) {
      assert.equal(name, 'clipboard');
      assert.equal(options.keyPath, 'id');
      initialized = true;
    },
    transaction(name: string, mode: IDBTransactionMode) {
      assert.equal(name, 'clipboard');
      const tx = {
        oncomplete() {},
        onabort() {},
        objectStore(store: string) {
          assert.equal(store, name);
          const run = <T,>(operation: () => T) => {
            const request = { result: undefined as T | undefined, error: null as unknown, onerror() {} };
            queueMicrotask(() => {
              try {
                request.result = structuredClone(operation());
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
            getKey: (id: string) => run(() => rows.has(id) ? id : undefined),
            put: (row: { id: string; value: any }) => {
              assert.equal(mode, 'readwrite');
              return run(() => {
                if (quotaExceeded) throw new DOMException('Full', 'QuotaExceededError');
                rows.set(row.id, structuredClone(row));
                return row.id;
              });
            },
            delete: (id: string) => run(() => rows.delete(id)),
          };
        },
      };
      return tx;
    },
  };
  return { rows, fill() { quotaExceeded = true; }, open(name: string, version: number) {
    assert.equal(name, 'lumina_clipboard_v1');
    assert.equal(version, 1);
    const request = { result: db, onupgradeneeded() {}, onsuccess() {} };
    queueMicrotask(() => {
      if (!initialized) request.onupgradeneeded();
      request.onsuccess();
    });
    return request;
  } };
}

const pixels = Uint8Array.of(1, 2, 3, 4);
const layerTile = { col: 0, row: 0, width: 1, height: 1, compression: 'raw' as const, data: pixels };
const makeLayer = (id: string) => ({ model: { id } as LayerModel, tiles: [layerTile], children: [] });
const layerClip: LayerClipboard = { width: 1, height: 1, items: [makeLayer('first')] };

test('layer clipboard migrates legacy storage, and persists tight LZ4 tiles for layers, masks and children', async (t) => {
  const db = fakeClipboardDb();
  setGlobal(t, 'indexedDB', db);
  const legacy = new Map([['atelier_layer_clipboard', JSON.stringify(layerClip, (_key, value) =>
    value instanceof Uint8Array ? { b64: 'AQIDBA==' } : value)]]);
  setGlobal(t, 'localStorage', { getItem: (key: string) => legacy.get(key), removeItem: (key: string) => legacy.delete(key) });
  const store = new ClipboardStoreImpl();
  assert.deepEqual(await store.loadLayerClipboard(true), layerClip);
  assert.equal(legacy.size, 0);
  assert.equal(await store.hasPersistedLayerClipboard(), true);

  const encoded = compressTileBuffer(pixels, 'lz4').data;
  const backing = new Uint8Array(encoded.length + 30);
  backing.set(encoded, 10);
  const clip = { ...layerClip, items: [{ ...makeLayer('parent'),
    mask: { model: { id: 'mask' } as LayerModel, tiles: [{ ...layerTile, compression: 'lz4' as const, data: backing.subarray(10, 10 + encoded.length) }] },
    children: [makeLayer('child')],
  }] };
  const work = store.saveLayerClipboard(clip, true);
  assert.equal(await store.loadLayerClipboard(false), clip);
  assert.deepEqual(await work, { persisted: true, quotaExceeded: false });
  const reloaded = new ClipboardStoreImpl();
  assert.equal(await reloaded.loadLayerClipboard(false), null);
  const [layer] = (await reloaded.loadLayerClipboard(true))!.items;
  for (const tile of [layer.tiles[0], layer.mask!.tiles[0], layer.children[0].tiles[0]]) {
    assert.equal(tile.compression, 'lz4');
    assert.ok(tile.data instanceof Uint8Array);
    assert.equal(tile.data.byteLength, tile.data.buffer.byteLength);
    assert.deepEqual(decompressTileBuffer(tile.data, 'lz4', pixels.length), pixels);
  }
  await store.saveLayerClipboard(clip, false);
  assert.equal(await store.hasPersistedLayerClipboard(), false);
  assert.equal(await store.loadLayerClipboard(false), clip);
});

test('large selection round-trips through tiled IndexedDB and clears both copies', async (t) => {
  const db = fakeClipboardDb();
  setGlobal(t, 'indexedDB', db);
  const store = new ClipboardStoreImpl();
  const width = 1537;
  const height = 1001;
  const rgba = randomFillSync(new Uint8Array(width * height * 4));
  const selection = { width, height, x: 12, y: -5, rgba };
  const work = store.saveSelectionClipboard(selection);
  assert.equal(await store.loadSelectionClipboard(), selection);
  assert.deepEqual(await work, { persisted: true, quotaExceeded: false });
  const storedTiles = db.rows.get('selection_clipboard')!.value.tiles as Array<{
    width: number; height: number; compression: string; data: Uint8Array;
  }>;
  assert.equal(storedTiles.length, 28);
  assert.ok(storedTiles.every((tile) => tile.compression === 'lz4'));
  assert.ok(storedTiles.reduce((sum, tile) => sum + tile.data.byteLength, 0) > 5 * 1024 * 1024);
  assert.equal(storedTiles.at(-1)?.width, 1);
  assert.equal(storedTiles.at(-1)?.height, 233);
  const reloaded = new ClipboardStoreImpl();
  assert.equal(await reloaded.hasSelectionClipboard(), true);
  assert.deepEqual(await reloaded.loadSelectionClipboard(), selection);
  await reloaded.clearSelectionClipboard();
  assert.equal(await reloaded.loadSelectionClipboard(), null);
  assert.equal(await new ClipboardStoreImpl().hasSelectionClipboard(), false);
});

test('clipboard keeps its current data in memory when IndexedDB is unavailable or over quota', async (t) => {
  const db = fakeClipboardDb();
  setGlobal(t, 'indexedDB', db);
  const store = new ClipboardStoreImpl();
  await store.saveLayerClipboard(layerClip, true);
  db.fill();
  const nextClip = { ...layerClip, items: [makeLayer('replacement')] };
  assert.deepEqual(await store.saveLayerClipboard(nextClip, true), { persisted: false, quotaExceeded: true });
  assert.equal(await store.loadLayerClipboard(true), nextClip);
  assert.equal(await new ClipboardStoreImpl().hasPersistedLayerClipboard(), false);
  const selection = { width: 1, height: 1, x: 0, y: 0, rgba: pixels };
  assert.deepEqual(await store.saveSelectionClipboard(selection), { persisted: false, quotaExceeded: true });
  assert.equal(await store.loadSelectionClipboard(), selection);

  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: undefined });
  const memoryOnly = new ClipboardStoreImpl();
  assert.deepEqual(await memoryOnly.saveLayerClipboard(layerClip, true), { persisted: false, quotaExceeded: false });
  assert.deepEqual(await memoryOnly.saveSelectionClipboard(selection), { persisted: false, quotaExceeded: false });
  assert.equal(await memoryOnly.loadLayerClipboard(true), layerClip);
  assert.equal(await memoryOnly.hasSelectionClipboard(), true);
});

test('storage quota errors include DOMException names and legacy numeric codes', () => {
  assert.ok(isQuotaExceededError(new DOMException('Full', 'QuotaExceededError')));
  assert.ok(isQuotaExceededError({ name: 'NS_ERROR_DOM_QUOTA_REACHED' }));
  assert.ok(isQuotaExceededError({ code: 22 }));
  assert.ok(isQuotaExceededError({ code: 1014 }));
  for (const error of [new DOMException('Denied', 'SecurityError'), new Error('Full'), null, 22, { code: 20 }]) {
    assert.equal(isQuotaExceededError(error), false);
  }
});

test('storage estimates warn at 90% usage or under 50 MiB free', async (t) => {
  let estimate = { quota: 1024 * 1024 * 1024, usage: 0 };
  setGlobal(t, 'navigator', { storage: { estimate: async () => estimate, persisted: async () => true } });
  assert.equal((await OfflineSessionStore.getStorageQuota())?.lowSpace, false);
  estimate.usage = estimate.quota * 0.9;
  assert.deepEqual(await OfflineSessionStore.getStorageQuota(), { ...estimate, ratio: 0.9, lowSpace: true, persisted: true });
  estimate = { quota: 100 * 1024 * 1024, usage: 65 * 1024 * 1024 };
  assert.equal((await OfflineSessionStore.getStorageQuota())?.lowSpace, true);
  estimate = { usage: 0, quota: 0 };
  assert.equal((await OfflineSessionStore.getStorageQuota())?.lowSpace, false);
});
