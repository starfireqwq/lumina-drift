import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import { initializeCanvas, readPsd } from 'ag-psd';
import { compressTileBuffer, decompressTileBuffer, type CanvasModel, type LayerModel, type TileData } from '@atelier/shared';
import { LuminaProjectEngine, detectProjectSaveFormat, projectFilename, type LuminaProjectProgress } from '../src/engine/LuminaProjectEngine.ts';
import { LayerManager } from '../src/engine/LayerManager.ts';
import { LayerContextRecovery } from '../src/engine/LayerContextRecovery.ts';
import { decodeLayerTilesBinary, encodeLayerTilesBinary } from '../src/engine/luminaTilePack.ts';
import { exportPhotoshopPsdFromTiles } from '../src/engine/psdTileExporter.ts';
import { unpackPsdProject, unpackSupportedProject } from '../src/engine/ExternalProjectImporter.ts';
import { detachTileBytes, OfflineSessionStore } from '../src/services/offlineStore.ts';
import {
  AUTOSAVE_MAX_MINUTES,
  AUTOSAVE_MIN_MINUTES,
  DEFAULT_AUTOSAVE_SETTINGS,
  buildAutoSaveFilename,
  clampAutoSaveMinutes,
  getAutoSaveSettings,
  normalizeAutoSaveSettings,
  resetAutoSaveSettings,
  setAutoSaveSettings,
  subscribeAutoSaveSettings,
} from '../src/services/autosaveSettings.ts';
import { findOpenCanvasByFilePath, normalizeProjectFilePath } from '../src/utils/projectOpenGuard.ts';
import { filterVisibleOfflineCanvases } from '../src/utils/roomJoinGuard.ts';

test('normalizes project paths while preserving roots and POSIX case', () => {
  assert.equal(normalizeProjectFilePath(undefined), null);
  assert.equal(normalizeProjectFilePath(null), null);
  assert.equal(normalizeProjectFilePath('  '), null);
  assert.equal(normalizeProjectFilePath('  C:\\Users\\KHUser/Downloads\\fido.lumina//  '), 'c:/users/khuser/downloads/fido.lumina');
  assert.equal(normalizeProjectFilePath('C:\\\\'), 'c:/');
  assert.equal(normalizeProjectFilePath('/'), '/');
  assert.equal(normalizeProjectFilePath('\\\\Server\\Share\\Fido.psd\\'), '//server/share/fido.psd');
  assert.equal(normalizeProjectFilePath('/Projects/Fido.kra/'), '/Projects/Fido.kra');
});

test('matches open Lumina, PSD and KRA tabs by path and ignores closed tabs', () => {
  const formats = ['lumina', 'psd', 'kra'];
  const canvases = formats.map((format) => ({ id: `local_${format}`, format }));
  const paths = new Map(canvases.map(({ id, format }) => [id, `C:\\Users\\KHUser\\Downloads\\fido.${format}`]));
  const getCanvasPath = (id: string) => paths.get(id);
  const openCanvases = filterVisibleOfflineCanvases(canvases, new Set(['local_psd']));

  for (const canvas of canvases) {
    const path = `c:/users/khuser/downloads/fido.${canvas.format}`;
    assert.equal(findOpenCanvasByFilePath(canvases, path, getCanvasPath), canvas);
    assert.equal(findOpenCanvasByFilePath(openCanvases, path, getCanvasPath), canvas.id === 'local_psd' ? null : canvas);
    assert.equal(findOpenCanvasByFilePath(canvases, `c:/other/fido.${canvas.format}`, getCanvasPath), null);
  }
  assert.equal(findOpenCanvasByFilePath(canvases, undefined, getCanvasPath), null);
});

function makeCanvas(overrides: Partial<CanvasModel> = {}): CanvasModel {
  return {
    id: 'local_test_canvas',
    ownerId: 'local-artist',
    title: 'fido',
    width: 1024,
    height: 1024,
    dpi: 300,
    bgColor: '#FFFFFF',
    accessMode: 'whitelist',
    inviteCode: null,
    roomPassHash: null,
    latestSeq: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makeLayer(id: string, name: string, overrides: Partial<LayerModel> = {}): LayerModel {
  return {
    id,
    canvasId: 'local_test_canvas',
    name,
    parentId: null,
    ownerId: 'local-artist',
    layerType: 'raster',
    blendMode: 'normal',
    opacity: 1,
    isVisible: true,
    isLocked: false,
    alphaLocked: false,
    clipToBelow: false,
    sortOrder: 0,
    aclMode: 'owner_only',
    isPublic: false,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makeSolidTile(col: number, row: number, r: number, g: number, b: number, a = 255, w = 256, h = 256): TileData {
  const raw = new Uint8Array(w * h * 4);
  for (let i = 0; i < raw.length; i += 4) {
    raw[i] = r;
    raw[i + 1] = g;
    raw[i + 2] = b;
    raw[i + 3] = a;
  }
  const compressed = compressTileBuffer(raw);
  return { col, row, width: w, height: h, compression: compressed.compression, byteLength: compressed.data.byteLength, data: compressed.data };
}

test('luminaTilePack encodes and decodes mixed raw/lz4 tiles losslessly', () => {
  const lz4Tile = makeSolidTile(3, 5, 200, 100, 50, 255);
  const rawData = new Uint8Array(16 * 16 * 4).fill(128);
  const rawTile: TileData = { col: 1, row: 2, width: 16, height: 16, compression: 'raw', data: rawData };
  const encoded = encodeLayerTilesBinary([lz4Tile, rawTile]);
  const packed = Buffer.alloc(encoded.length + 2).subarray(1, -1);
  packed.set(encoded);
  const decoded = decodeLayerTilesBinary(packed);
  assert.equal(decoded.length, 2);
  const buffers = new Set<ArrayBufferLike>([packed.buffer]);
  for (const tile of decoded) {
    assert.ok(tile.data instanceof Uint8Array);
    assert.equal(tile.data.byteOffset, 0);
    assert.equal(tile.data.byteLength, tile.data.buffer.byteLength);
    assert.equal(buffers.has(tile.data.buffer), false);
    buffers.add(tile.data.buffer);
  }
  assert.equal(decoded[0].col, 3);
  assert.equal(decoded[0].row, 5);
  assert.equal(decoded[0].compression, lz4Tile.compression);
  const px0 = decompressTileBuffer(decoded[0].data as Uint8Array, decoded[0].compression, 256 * 256 * 4);
  assert.deepEqual([...px0.subarray(0, 4)], [200, 100, 50, 255]);
  assert.equal(decoded[1].compression, 'raw');
  assert.deepEqual(decoded[1].data, rawData);
});

test('offline tile writes and op history keep only the bytes of each tile', async (t) => {
  const backing = new Uint8Array(1024 * 1024);
  const view = backing.subarray(1025, 1029);
  view.set([20, 40, 60, 255]);
  const detached = detachTileBytes(view);
  assert.notEqual(detached.buffer, backing.buffer);
  assert.equal(detached.byteOffset, 0);
  assert.equal(detached.byteLength, detached.buffer.byteLength);
  assert.deepEqual(detached, view);
  assert.equal(detachTileBytes(detached), detached);
  const bufferView = Buffer.from(view.buffer, view.byteOffset, view.byteLength);
  const detachedBuffer = detachTileBytes(bufferView);
  assert.notEqual(detachedBuffer.buffer, bufferView.buffer);
  assert.equal(detachedBuffer.byteOffset, 0);
  assert.equal(detachedBuffer.buffer.byteLength, view.byteLength);

  t.mock.method(OfflineSessionStore, 'persistRecordNow', async () => {});
  const { canvas, layers: [layer] } = await OfflineSessionStore.createCanvas({ title: 'Tile buffers', width: 8, height: 8 });
  t.after(() => OfflineSessionStore.deleteCanvas(canvas.id));
  const tile: TileData = { col: 0, row: 0, width: 1, height: 1, compression: 'raw', byteLength: backing.byteLength, data: view };
  await OfflineSessionStore.writeLayerTiles(canvas.id, layer.id, [tile]);
  OfflineSessionStore.commitLocalOp(canvas.id, layer.id, 'STROKE', { tiles: [{ ...tile, col: 1 }] });
  OfflineSessionStore.commitLocalTilePatch(canvas.id, layer.id, [{ ...tile, col: 2 }]);
  view.fill(0);

  const { bundle } = await OfflineSessionStore.getSnapshot(canvas.id);
  const { ops } = await OfflineSessionStore.getOpsSince(canvas.id);
  assert.equal(bundle.layers[0].tiles.length, 3);
  assert.equal(ops.length, 2);
  for (const stored of [...bundle.layers[0].tiles, ...ops.flatMap((op) => op.payload.tiles as TileData[])]) {
    assert.ok(stored.data instanceof Uint8Array);
    assert.deepEqual(stored.data, detached);
    assert.equal(stored.data.byteOffset, 0);
    assert.equal(stored.data.buffer.byteLength, detached.byteLength);
    assert.equal(stored.byteLength, detached.byteLength);
  }
});

test('LayerManager reuses clean GPU tiles and reads back pixels after the cache is cleared', async () => {
  const w = 4, h = 2;
  const pixels = new Uint8Array(w * h * 4 + 1).subarray(1);
  pixels.set([1, 2, 3, 0, 9, 20, 31, 255, 17, 18, 19, 0]);
  pixels.set([64, 32, 16, 128, 90, 80, 70, 255], (w + 1) * 4);
  const clean = { w, h, data: pixels.slice(), compression: 'raw' as const };
  const slot = { x: 2, y: 2 };
  const item = {
    model: makeLayer('paint', 'Paint'), version: 0,
    gpu: new Map([['0_0', { w, h, slot }]]),
    cleanCache: new Map([['0_0', clean]]),
    coldTiles: new Map(),
  };
  const manager: LayerManager = Object.assign(Object.create(LayerManager.prototype), {
    canvasWidth: w, canvasHeight: h, cols: 1, rows: 1,
    layersMap: new Map([['paint', item]]),
    atlas: { texture: () => ({}) },
    pendingReadCount: 0, pendingAfterSlots: new Map(), heldAfterSlots: new Map(),
    // isContextLost() reads the recovery service (split out in e2a3adc) and the live GL context (cdf976c)
    contextRecovery: new LayerContextRecovery(),
    renderer: { gl: { isContextLost: () => false } },
  });
  let reads = 0;
  manager.setReader(async (_texture, rects) => {
    reads++;
    assert.deepEqual(rects, [{ ...slot, w, h }]);
    return [pixels];
  });

  const [cached] = await manager.exportLayerTilesAsync('paint');
  assert.equal(reads, 0);
  assert.equal(cached.data, clean.data);
  assert.equal(cached.compression, clean.compression);
  const crop = {
    left: 1, top: 0, right: 3, bottom: 2, width: 2, height: 2,
    data: new Uint8ClampedArray([9, 20, 31, 255, 0, 0, 0, 0, 128, 64, 32, 128, 90, 80, 70, 255]),
  };
  assert.deepEqual(await manager.readLayerCroppedPixelsAsync('paint'), crop);
  assert.equal(reads, 0);

  item.cleanCache.clear();
  const [exported] = await manager.exportLayerTilesAsync('paint');
  assert.equal(reads, 1);
  assert.deepEqual(decompressTileBuffer(exported.data as Uint8Array, exported.compression, pixels.length), pixels);
  assert.deepEqual(await manager.readLayerCroppedPixelsAsync('paint'), crop);
  assert.equal(reads, 2);
});

test('LuminaProjectEngine packs ltiles-v2 without full canvases and unpacks deferred tile providers losslessly', async () => {
  const canvas = makeCanvas({ width: 5100, height: 8500 });
  const layers = [
    makeLayer('l1', 'Lineart', { sortOrder: 0 }),
    makeLayer('l2', 'Empty', { sortOrder: 1 }),
    makeLayer('m1', 'Mask', { layerType: 'mask', parentId: 'l1', sortOrder: 0 }),
  ];
  const l1Tiles = [makeSolidTile(2, 3, 255, 0, 0, 255)];
  const m1Tiles = [makeSolidTile(2, 3, 255, 255, 255, 255)];
  const previewPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/XCcAAAAASUVORK5CYII=';
  const progress: LuminaProjectProgress[] = [];

  const packed = await LuminaProjectEngine.packProject(
    canvas,
    layers,
    async () => { throw new Error('must not allocate full-canvas HTMLCanvasElements on fast tile path'); },
    (event) => progress.push(event),
    {
      readLayerTiles: async (id) => (id === 'l1' ? l1Tiles : id === 'm1' ? m1Tiles : []),
      renderPreviewDataUrl: async () => previewPng,
    }
  );
  assert.equal(packed.meta.pixelEncoding, 'ltiles-v2');
  const headers = new DataView(packed.uint8.buffer, packed.uint8.byteOffset, packed.uint8.byteLength);
  const entryName = (offset: number) => {
    assert.equal(headers.getUint32(offset, true), 0x04034b50);
    return new TextDecoder().decode(packed.uint8.subarray(offset + 30, offset + 30 + headers.getUint16(offset + 26, true)));
  };
  assert.equal(entryName(0), 'mimetype');
  const previewOffset = 30 + headers.getUint16(26, true) + headers.getUint16(28, true) + headers.getUint32(18, true);
  assert.equal(entryName(previewOffset), 'preview.png');
  assert.equal(headers.getUint16(previewOffset + 8, true), 0);
  assert.deepEqual(progress.slice(0, 4).map(({ stage, done }) => [stage, done]), [
    ['prepare', 0], ['preview', 0], ['preview', 1], ['layers', 0],
  ]);
  assert.equal(progress.at(-1)?.percent, 100);
  const zip = await JSZip.loadAsync(packed.uint8);
  assert.ok(zip.file('tiles/layer_l1.ltiles'));
  assert.ok(zip.file('tiles/layer_m1.ltiles'));
  assert.equal(zip.file('tiles/layer_l2.ltiles'), null);

  const unpacked = await LuminaProjectEngine.unpackProject(packed.uint8, 'C:\\art\\fido.lumina');
  assert.equal(unpacked.meta.pixelEncoding, 'ltiles-v2');
  assert.equal(unpacked.filePath, 'C:\\art\\fido.lumina');
  assert.equal(unpacked.previewDataUrl, previewPng);
  assert.ok(unpacked.layerTileProviders?.l1);
  assert.ok(unpacked.layerTileProviders?.m1);
  assert.equal(unpacked.layerTileProviders?.l2, undefined);
  const decodedL1 = await unpacked.layerTileProviders!.l1();
  const decodedM1 = await unpacked.layerTileProviders!.m1();
  assert.equal(decodedL1.length, 1);
  assert.equal(decodedM1.length, 1);
  assert.equal(decodedL1[0].compression, 'ltile');
  assert.equal(decodedM1[0].compression, 'ltile');
  assert.deepEqual(
    decompressTileBuffer(decodedL1[0].data as Uint8Array, 'ltile', 256 * 256 * 4),
    decompressTileBuffer(l1Tiles[0].data as Uint8Array, 'lz4', 256 * 256 * 4),
  );
  assert.deepEqual(
    decompressTileBuffer(decodedM1[0].data as Uint8Array, 'ltile', 256 * 256 * 4),
    decompressTileBuffer(m1Tiles[0].data as Uint8Array, 'lz4', 256 * 256 * 4),
  );
});

test('opening a PSD preserves its path and Ctrl+S writes back valid PSD (8BPS) instead of .lumina', async (t) => {
  const canvas = makeCanvas({ id: 'local_psd_roundtrip', title: 'fido', width: 256, height: 256 });
  const layers = [
    makeLayer('bg', 'Base', { sortOrder: 0 }),
    makeLayer('fg', 'Accent', { sortOrder: 1, blendMode: 'multiply', opacity: 0.75, clipToBelow: true }),
  ];
  const makePatch = (left: number, top: number, w: number, h: number, rgba: [number, number, number, number]) => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
    return { left, top, right: left + w, bottom: top + h, width: w, height: h, data };
  };
  const { uint8: psdBytes } = await exportPhotoshopPsdFromTiles({
    layers,
    width: 256,
    height: 256,
    bgColor: '#FFFFFF',
    readLayerCropped: async (id) => (
      id === 'bg' ? makePatch(10, 20, 40, 30, [255, 0, 0, 255]) : makePatch(15, 25, 20, 15, [0, 128, 255, 255])
    ),
  });
  assert.deepEqual([...psdBytes.subarray(0, 4)], [0x38, 0x42, 0x50, 0x53]); // 8BPS

  const imported = await unpackSupportedProject(psdBytes, 'fido.psd', 'C:\\art\\fido.psd');
  assert.equal(imported.format, 'psd');
  assert.equal(imported.project.filePath, 'C:\\art\\fido.psd');
  assert.equal(detectProjectSaveFormat(imported.project.filePath), 'psd');
  assert.equal(projectFilename(canvas, 'psd'), 'fido.psd');
  assert.equal(projectFilename(canvas, 'lumina'), 'fido.lumina');

  const direct = await unpackPsdProject(psdBytes, 'fido.psd', 'C:\\art\\fido.psd');
  assert.equal(direct.filePath, 'C:\\art\\fido.psd');

  // Verify Ctrl+S (saveAs: false) saves back to C:\art\fido.psd with format='psd' and valid 8BPS data
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  t.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  let savedPayload: { defaultName: string; existingFilePath?: string; format?: string; data: Uint8Array } | null = null;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      atelierDesktop: {
        async saveLuminaFile(payload: { defaultName: string; existingFilePath?: string; format?: string; data: Uint8Array }) {
          savedPayload = payload;
          return { saved: true, filePath: payload.existingFilePath };
        },
        async pickProjectSavePath() {
          throw new Error('Ctrl+S with existing PSD path should not open a save-as picker');
        },
      },
    },
  });
  t.mock.method(OfflineSessionStore, 'getCanvasFilePath', () => 'C:\\art\\fido.psd');
  t.mock.method(OfflineSessionStore, 'setCanvasFilePath', () => {});

  const saveRes = await LuminaProjectEngine.saveProject(
    canvas,
    layers,
    async () => { throw new Error('must use fast cropped tile exporter'); },
    {
      saveAs: false,
      fastAccess: {
        readLayerTiles: async () => [],
        readLayerCroppedPixels: async (id) => (
          id === 'bg' ? makePatch(10, 20, 40, 30, [255, 0, 0, 255]) : makePatch(15, 25, 20, 15, [0, 128, 255, 255])
        ),
      },
    }
  );
  assert.equal(saveRes.saved, true);
  assert.equal(saveRes.format, 'psd');
  assert.equal(saveRes.filePath, 'C:\\art\\fido.psd');
  assert.ok(savedPayload);
  assert.equal(savedPayload!.format, 'psd');
  assert.equal(savedPayload!.existingFilePath, 'C:\\art\\fido.psd');
  assert.deepEqual([...savedPayload!.data.subarray(0, 4)], [0x38, 0x42, 0x50, 0x53]);
  const parsedBack = readPsd(savedPayload!.data, {
    skipThumbnail: true,
    skipLayerImageData: true,
    skipCompositeImageData: true,
  });
  assert.equal(parsedBack.width, 256);
  assert.equal(parsedBack.height, 256);
  assert.equal(parsedBack.children?.length, 2);
  assert.equal(parsedBack.children?.[0].left, 10);
  assert.equal(parsedBack.children?.[0].top, 20);
  assert.equal(parsedBack.children?.[1].clipping, true);
  // Also decode pixels back via our streaming PSD tile importer
  initializeCanvas(
    undefined as any,
    ((width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })) as any
  );
  const roundTripped = await unpackPsdProject(savedPayload!.data, 'fido.psd', 'C:\\art\\fido.psd');
  assert.equal(roundTripped.layers.length, 2);
  const bgTiles = await roundTripped.layerTileProviders![roundTripped.layers[0].id]();
  assert.ok(bgTiles.length >= 1);
});

test('benchmark: 5100x8500 / 93-layer project packs rapidly in both .lumina (ltiles-v1) and .psd (cropped tiles)', async () => {
  const width = 5100;
  const height = 8500;
  const canvas = makeCanvas({ id: 'bench_large', title: 'fido', width, height });
  const layers: LayerModel[] = [];
  for (let i = 0; i < 93; i++) {
    layers.push(makeLayer(`layer_${i}`, `Layer ${i}`, { sortOrder: i }));
  }

  // Simulate realistic 93-layer illustration: ~12% average pixel coverage across layers, pre-compressed LZ4 tiles
  const sampleTilesByLayer = new Map<string, TileData[]>();
  const sampleCropsByLayer = new Map<string, { left: number; top: number; right: number; bottom: number; width: number; height: number; data: Uint8ClampedArray } | null>();
  const tileTemplate = makeSolidTile(0, 0, 180, 120, 90, 255);
  const cropW = 512;
  const cropH = 512;
  const cropBuf = new Uint8ClampedArray(cropW * cropH * 4);
  for (let i = 0; i < cropBuf.length; i += 4) {
    cropBuf[i] = 180;
    cropBuf[i + 1] = 120;
    cropBuf[i + 2] = 90;
    cropBuf[i + 3] = 255;
  }
  for (let i = 0; i < 93; i++) {
    const id = `layer_${i}`;
    if (i % 6 === 0) {
      sampleTilesByLayer.set(id, []);
      sampleCropsByLayer.set(id, null);
    } else {
      const tiles: TileData[] = [];
      for (let t = 0; t < 16; t++) {
        tiles.push({ ...tileTemplate, col: (i + t) % 19, row: (i * 2 + t) % 33 });
      }
      sampleTilesByLayer.set(id, tiles);
      const left = ((i * 193) % (width - cropW));
      const top = ((i * 317) % (height - cropH));
      sampleCropsByLayer.set(id, { left, top, right: left + cropW, bottom: top + cropH, width: cropW, height: cropH, data: cropBuf });
    }
  }

  const t0 = performance.now();
  const luminaPacked = await LuminaProjectEngine.packProject(
    canvas,
    layers,
    async () => { throw new Error('unused'); },
    undefined,
    {
      readLayerTiles: async (id) => sampleTilesByLayer.get(id) ?? [],
      renderPreviewDataUrl: async () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/XCcAAAAASUVORK5CYII=',
    }
  );
  const luminaMs = performance.now() - t0;

  const t1 = performance.now();
  const psdPacked = await exportPhotoshopPsdFromTiles({
    layers,
    width,
    height,
    bgColor: '#FFFFFF',
    readLayerCropped: async (id) => sampleCropsByLayer.get(id) ?? null,
  });
  const psdMs = performance.now() - t1;

  console.log(`[Benchmark 5100x8500 / 93 layers] .lumina=${Math.round(luminaMs)}ms (${(luminaPacked.uint8.byteLength / 1024).toFixed(1)} KB), .psd=${Math.round(psdMs)}ms (${(psdPacked.uint8.byteLength / 1024 / 1024).toFixed(2)} MB)`);
  assert.ok(luminaPacked.uint8.byteLength > 1000);
  assert.deepEqual([...psdPacked.uint8.subarray(0, 4)], [0x38, 0x42, 0x50, 0x53]);
  assert.ok(luminaMs < 10_000, `Expected .lumina fast pack under 10s, got ${luminaMs}ms`);
  assert.ok(psdMs < 30_000, `Expected .psd fast tile export under 30s, got ${psdMs}ms`);
});

test('autosaveSettings normalizes, persists, notifies subscribers, and builds safe filenames', () => {
  const store = new Map<string, string>();
  const originalLs = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    },
  });
  try {
    resetAutoSaveSettings();
    assert.deepEqual(getAutoSaveSettings(), DEFAULT_AUTOSAVE_SETTINGS);
    assert.equal(clampAutoSaveMinutes(-5), AUTOSAVE_MIN_MINUTES);
    assert.equal(clampAutoSaveMinutes(999), AUTOSAVE_MAX_MINUTES);
    assert.deepEqual(
      normalizeAutoSaveSettings({ enabled: false, intervalMinutes: 15, directory: '  D:\\Backups\\Art  ' }),
      { enabled: false, intervalMinutes: 15, directory: 'D:\\Backups\\Art' }
    );
    let notified = 0;
    const unsub = subscribeAutoSaveSettings(() => { notified++; });
    setAutoSaveSettings({ intervalMinutes: 10, directory: 'D:\\AutoSave' });
    assert.equal(notified, 1);
    assert.deepEqual(getAutoSaveSettings(), { enabled: true, intervalMinutes: 10, directory: 'D:\\AutoSave' });
    unsub();
    setAutoSaveSettings({ enabled: false });
    assert.equal(notified, 1);

    const safeName = buildAutoSaveFilename('../evil:name?.psd', 'local_1234567890abcdef');
    assert.ok(!safeName.includes('/') && !safeName.includes('\\') && !safeName.includes(':'));
    assert.ok(safeName.endsWith('.autosave.lumina'));
  } finally {
    if (originalLs) Object.defineProperty(globalThis, 'localStorage', originalLs);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
