import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import { initializeCanvas, readPsd } from 'ag-psd';
import { compressTileBuffer, decompressTileBuffer, type CanvasModel, type LayerModel, type TileData } from '@atelier/shared';
import { LuminaProjectEngine, detectProjectSaveFormat, projectFilename } from '../src/engine/LuminaProjectEngine.ts';
import { decodeLayerTilesBinary, encodeLayerTilesBinary } from '../src/engine/luminaTilePack.ts';
import { exportPhotoshopPsdFromTiles } from '../src/engine/psdTileExporter.ts';
import { unpackPsdProject, unpackSupportedProject } from '../src/engine/ExternalProjectImporter.ts';
import { OfflineSessionStore } from '../src/services/offlineStore.ts';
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
  const packed = encodeLayerTilesBinary([lz4Tile, rawTile]);
  const decoded = decodeLayerTilesBinary(packed);
  assert.equal(decoded.length, 2);
  assert.equal(decoded[0].col, 3);
  assert.equal(decoded[0].row, 5);
  assert.equal(decoded[0].compression, lz4Tile.compression);
  const px0 = decompressTileBuffer(decoded[0].data as Uint8Array, decoded[0].compression, 256 * 256 * 4);
  assert.deepEqual([...px0.subarray(0, 4)], [200, 100, 50, 255]);
  assert.equal(decoded[1].compression, 'raw');
  assert.deepEqual(decoded[1].data, rawData);
});

test('LuminaProjectEngine packs ltiles-v1 without full canvases and unpacks deferred tile providers', async () => {
  const canvas = makeCanvas({ width: 5100, height: 8500 });
  const layers = [
    makeLayer('l1', 'Lineart', { sortOrder: 0 }),
    makeLayer('l2', 'Empty', { sortOrder: 1 }),
    makeLayer('m1', 'Mask', { layerType: 'mask', parentId: 'l1', sortOrder: 0 }),
  ];
  const l1Tiles = [makeSolidTile(2, 3, 255, 0, 0, 255)];
  const m1Tiles = [makeSolidTile(2, 3, 255, 255, 255, 255)];
  const previewPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/XCcAAAAASUVORK5CYII=';

  const packed = await LuminaProjectEngine.packProject(
    canvas,
    layers,
    async () => { throw new Error('must not allocate full-canvas HTMLCanvasElements on fast tile path'); },
    undefined,
    {
      readLayerTiles: async (id) => (id === 'l1' ? l1Tiles : id === 'm1' ? m1Tiles : []),
      renderPreviewDataUrl: async () => previewPng,
    }
  );
  assert.equal(packed.meta.pixelEncoding, 'ltiles-v1');
  const zip = await JSZip.loadAsync(packed.uint8);
  assert.ok(zip.file('tiles/layer_l1.ltiles'));
  assert.ok(zip.file('tiles/layer_m1.ltiles'));
  assert.equal(zip.file('tiles/layer_l2.ltiles'), null);

  const unpacked = await LuminaProjectEngine.unpackProject(packed.uint8, 'C:\\art\\fido.lumina');
  assert.equal(unpacked.meta.pixelEncoding, 'ltiles-v1');
  assert.equal(unpacked.filePath, 'C:\\art\\fido.lumina');
  assert.ok(unpacked.layerTileProviders?.l1);
  assert.ok(unpacked.layerTileProviders?.m1);
  assert.equal(unpacked.layerTileProviders?.l2, undefined);
  const restoredL1 = await unpacked.layerTileProviders!.l1();
  assert.equal(restoredL1.length, 1);
  assert.equal(restoredL1[0].col, 2);
  assert.equal(restoredL1[0].row, 3);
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
