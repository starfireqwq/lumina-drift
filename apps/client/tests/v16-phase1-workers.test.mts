import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compressTileBuffer,
  computePaintUnfilledAreaMask,
  computeSmartEncloseFillMask,
  tileToRgba,
  type TileData,
} from '@atelier/shared';
import { writePsd } from 'ag-psd';
import {
  decodeKraLayerTilesFromBytes,
  executeProjectIoTask,
} from '../src/engine/projectIoWorkerCore';
import {
  executeGeometryFillTask,
  GEOMETRY_FILL_WORKER_PIXEL_THRESHOLD,
  shouldUseGeometryWorker,
} from '../src/engine/geometryFillWorkerCore';
import {
  computeBucketMaskOffload,
  computePaintUnfilledOffload,
  computeSmartEncloseFillOffload,
} from '../src/engine/geometryFillWorkerClient';
import { decodeLayerTilesBinary, encodeLayerTilesBinary } from '../src/engine/luminaTilePack';
import { extractPsdLayerTiles, extractPsdMaskTiles } from '../src/engine/psdTileDecoder';
import { encodeKraDocument } from '../src/engine/kraEncoder';
import {
  attachPinToMesh,
  buildPuppetMeshFromAlpha,
  rasterizePuppetWarpToRgba,
  solvePuppetWarp,
} from '../src/engine/PuppetWarpEngine';
import { bucketMask } from '../src/engine/rasterToolPixels';
import { loadSafeZipArchive } from '../src/engine/zipSafeGuard';

function makeTestRgba(width: number, height: number): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  // Draw a closed black box border (lineart) so flood fill, enclose fill, and paint-unfilled all find bounded regions
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const onOuter = (x >= 20 && x <= 140 && (y === 20 || y === 140))
        || (y >= 20 && y <= 140 && (x === 20 || x === 140));
      const onInner = (x >= 50 && x <= 110 && (y === 50 || y === 110))
        || (y >= 50 && y <= 110 && (x === 50 || x === 110));
      if (onOuter || onInner) {
        const i = (y * width + x) * 4;
        rgba[i] = 10;
        rgba[i + 1] = 10;
        rgba[i + 2] = 10;
        rgba[i + 3] = 255;
      }
    }
  }
  return rgba;
}

test('shouldUseGeometryWorker strictly routes > 1024x1024 px to worker and <= 1024x1024 to main thread', () => {
  assert.equal(GEOMETRY_FILL_WORKER_PIXEL_THRESHOLD, 1024 * 1024);
  assert.equal(shouldUseGeometryWorker(1024, 1024), false);
  assert.equal(shouldUseGeometryWorker(512, 512), false);
  assert.equal(shouldUseGeometryWorker(1025, 1024), true);
  assert.equal(shouldUseGeometryWorker(2048, 2048), true);
});

test('project-io worker core produces bit-exact .lumina ltiles-v1 encode/decode with independent tight buffers', async () => {
  const raw = new Uint8Array(256 * 256 * 4);
  for (let i = 0; i < raw.length; i += 4) {
    raw[i] = (i >> 2) & 255;
    raw[i + 1] = 128;
    raw[i + 2] = 64;
    raw[i + 3] = 255;
  }
  const compressed = compressTileBuffer(raw, 'lz4');
  const tile: TileData = {
    col: 2,
    row: 3,
    width: 256,
    height: 256,
    compression: compressed.compression,
    data: compressed.data.slice(),
    byteLength: compressed.data.byteLength,
  };

  const syncEncoded = encodeLayerTilesBinary([tile]);
  const workerEncoded = await executeProjectIoTask({ kind: 'lumina-encode-tiles', tiles: [tile] }, { inWorker: true });
  assert.deepEqual(workerEncoded.result, syncEncoded);
  assert.equal(workerEncoded.transfer.length, 1);

  const syncDecoded = decodeLayerTilesBinary(syncEncoded);
  const workerDecoded = await executeProjectIoTask({ kind: 'lumina-decode-tiles', packed: syncEncoded }, { inWorker: true });
  const decodedTiles = workerDecoded.result as TileData[];
  assert.equal(decodedTiles.length, syncDecoded.length);
  assert.deepEqual(tileToRgba(decodedTiles[0]), tileToRgba(syncDecoded[0]));
  // Ensure tight independent ArrayBuffer (238eacc invariant)
  const tileBytes = decodedTiles[0].data as Uint8Array;
  assert.equal(tileBytes.byteOffset, 0);
  assert.equal(tileBytes.byteLength, tileBytes.buffer.byteLength);

  // Full .lumina ZIP pack + AbortSignal cancellation
  const packRes = await executeProjectIoTask({
    kind: 'lumina-pack-zip',
    mimetype: 'application/x-lumina-drift-project',
    layersTiles: [{ layerId: 'layer_1', tiles: [tile] }],
    hierarchyJson: '[]',
    vectorsJson: '{}',
    animationJson: '{"tracks":[]}',
    projectJson: '{"pixelEncoding":"ltiles-v1"}',
  }, { inWorker: true });
  const packedZip = packRes.result as Uint8Array;
  const { zip, budget } = await loadSafeZipArchive(packedZip);
  const entry = zip.file('tiles/layer_layer_1.ltiles');
  assert.ok(entry);
  const restored = decodeLayerTilesBinary(await budget.readUint8Array(entry));
  assert.deepEqual(tileToRgba(restored[0]), raw);

  await assert.rejects(
    executeProjectIoTask({
      kind: 'lumina-pack-zip',
      mimetype: 'application/x-lumina-drift-project',
      layersTiles: [{ layerId: 'layer_1', tiles: [tile] }],
      hierarchyJson: '[]',
      vectorsJson: '{}',
      animationJson: '{"tracks":[]}',
      projectJson: '{}',
    }, { inWorker: true, isCancelled: () => true }),
    (err: any) => err?.name === 'AbortError',
  );
});

test('project-io worker core matches sync PSD tile decode/encode and KRA tile decode/encode pixel-for-pixel', async () => {
  const width = 300;
  const height = 280;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 10; y < 270; y++) {
    for (let x = 10; x < 290; x++) {
      const i = (y * width + x) * 4;
      data[i] = (x * 3) & 255;
      data[i + 1] = (y * 5) & 255;
      data[i + 2] = 200;
      data[i + 3] = 220;
    }
  }

  // PSD layer tile extraction parity
  const syncPsdTiles = await extractPsdLayerTiles(
    { width, height, data },
    { left: 0, top: 0, canvasWidth: width, canvasHeight: height, scale: 1, inWorker: true },
  );
  const workerPsdTilesRes = await executeProjectIoTask({
    kind: 'psd-extract-layer-tiles',
    pixelData: { width, height, data },
    left: 0,
    top: 0,
    canvasWidth: width,
    canvasHeight: height,
    scale: 1,
  }, { inWorker: true });
  const workerPsdTiles = workerPsdTilesRes.result as TileData[];
  assert.equal(workerPsdTiles.length, syncPsdTiles.length);
  for (let i = 0; i < syncPsdTiles.length; i++) {
    assert.deepEqual(tileToRgba(workerPsdTiles[i]), tileToRgba(syncPsdTiles[i]));
  }

  // PSD mask tile extraction parity
  const syncMaskTiles = await extractPsdMaskTiles(
    { left: 0, top: 0, defaultColor: 0 },
    { width, height, data },
    { canvasWidth: width, canvasHeight: height, scale: 1, inWorker: true },
  );
  const workerMaskTilesRes = await executeProjectIoTask({
    kind: 'psd-extract-mask-tiles',
    mask: { left: 0, top: 0, defaultColor: 0 },
    maskPixelData: { width, height, data },
    canvasWidth: width,
    canvasHeight: height,
    scale: 1,
  }, { inWorker: true });
  const workerMaskTiles = workerMaskTilesRes.result as TileData[];
  assert.equal(workerMaskTiles.length, syncMaskTiles.length);
  for (let i = 0; i < syncMaskTiles.length; i++) {
    assert.deepEqual(tileToRgba(workerMaskTiles[i]), tileToRgba(syncMaskTiles[i]));
  }

  // PSD write document parity
  const psdDoc = {
    width: 64,
    height: 64,
    children: [{ name: 'Layer 1', left: 0, top: 0, right: 64, bottom: 64, imageData: { width: 64, height: 64, data: new Uint8ClampedArray(64 * 64 * 4).fill(180) } }],
  };
  const syncPsdBytes = new Uint8Array(writePsd(psdDoc, { noBackground: true }));
  const workerPsdWrite = await executeProjectIoTask({
    kind: 'psd-write-document',
    psdDoc,
    noBackground: true,
    generatePreview: false,
  }, { inWorker: true });
  assert.deepEqual((workerPsdWrite.result as { uint8: Uint8Array }).uint8, syncPsdBytes);

  // KRA encode & tile stream decode parity
  const kraWidth = 128;
  const kraHeight = 128;
  const kraRgba = new Uint8ClampedArray(kraWidth * kraHeight * 4);
  for (let i = 0; i < kraRgba.length; i += 4) {
    kraRgba[i] = 240;
    kraRgba[i + 1] = 80;
    kraRgba[i + 2] = 40;
    kraRgba[i + 3] = 255;
  }
  const pngStub = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const kraInput = {
    width: kraWidth,
    height: kraHeight,
    dpi: 300,
    title: 'TestKra',
    bgColor: '#FFFFFF',
    roots: [{
      kind: 'paint' as const,
      name: 'Paint 1',
      opacity: 1,
      visible: true,
      locked: false,
      blendMode: 'normal' as const,
      alphaLocked: false,
      clipToBelow: false,
      cropped: { left: 0, top: 0, width: kraWidth, height: kraHeight, data: kraRgba },
    }],
    mergedPng: pngStub,
    previewPng: pngStub,
  };
  const workerKraBytes = (await executeProjectIoTask({
    kind: 'kra-encode-document',
    ...kraInput,
  }, { inWorker: true })).result as Uint8Array;
  const syncKraBytes = await encodeKraDocument(kraInput);
  assert.ok(workerKraBytes.byteLength > 100);
  // Extract raw tile entry from KRA archive and compare sync vs worker decode
  const { zip: kraZip, budget: kraBudget } = await loadSafeZipArchive(workerKraBytes);
  const { zip: syncKraZip, budget: syncKraBudget } = await loadSafeZipArchive(syncKraBytes);
  const layerFile = Object.keys(kraZip.files).find((k) => /layers\/layer\d+$/.test(k));
  const syncLayerFile = Object.keys(syncKraZip.files).find((k) => /layers\/layer\d+$/.test(k));
  assert.ok(layerFile && syncLayerFile);
  const rawStream = await kraBudget.readUint8Array(kraZip.file(layerFile)!);
  const syncRawStream = await syncKraBudget.readUint8Array(syncKraZip.file(syncLayerFile)!);
  assert.deepEqual(rawStream, syncRawStream);

  const kraDecodeOpts = {
    offsetX: 0,
    offsetY: 0,
    colorSpace: 'RGBA',
    isMask: false,
    inverted: false,
    srcW: kraWidth,
    srcH: kraHeight,
    width: kraWidth,
    height: kraHeight,
    scale: 1,
  };
  const syncKraTiles = decodeKraLayerTilesFromBytes(rawStream, undefined, kraDecodeOpts);
  const workerKraTiles = (await executeProjectIoTask({
    kind: 'kra-decode-layer-tiles',
    rawTileStream: rawStream,
    options: kraDecodeOpts,
  }, { inWorker: true })).result as TileData[];
  assert.equal(workerKraTiles.length, syncKraTiles.length);
  for (let i = 0; i < syncKraTiles.length; i++) {
    assert.deepEqual(tileToRgba(workerKraTiles[i]), tileToRgba(syncKraTiles[i]));
  }
});

test('geometry-fill worker core matches sync bucket fill, enclose fill, paint unfilled, and puppet warp pixel-for-pixel', async () => {
  const width = 180;
  const height = 180;
  const refPixels = makeTestRgba(width, height);

  // 1. Bucket flood fill parity
  const syncBucket = bucketMask(refPixels, width, height, [{ x: 80, y: 80 }], 32, 1, false);
  const workerBucket = executeGeometryFillTask({
    kind: 'bucket-mask',
    pixels: refPixels,
    width,
    height,
    seeds: [{ x: 80, y: 80 }],
    tolerance: 32,
    expand: 1,
    wrap: false,
  }).result as ReturnType<typeof bucketMask>;
  assert.deepEqual(workerBucket?.bounds, syncBucket?.bounds);
  assert.deepEqual(workerBucket?.data, syncBucket?.data);

  // 2. Smart enclose & fill parity
  const lasso = [{ x: 10, y: 10 }, { x: 155, y: 10 }, { x: 155, y: 155 }, { x: 10, y: 155 }];
  const encloseOpts = { gapClosingRadius: 2, expandRadius: 1, lineThreshold: 180 };
  const syncEnclose = computeSmartEncloseFillMask(lasso, refPixels, width, height, encloseOpts);
  const workerEnclose = executeGeometryFillTask({
    kind: 'smart-enclose-fill',
    lassoPoints: lasso,
    refPixels,
    width,
    height,
    options: encloseOpts,
  }).result as ReturnType<typeof computeSmartEncloseFillMask>;
  assert.equal(workerEnclose.activePixelCount, syncEnclose.activePixelCount);
  assert.deepEqual(workerEnclose.bounds, syncEnclose.bounds);
  assert.deepEqual(workerEnclose.data, syncEnclose.data);

  // 3. Paint unfilled (gap-fill pen) parity
  const stroke = [{ x: 60, y: 80 }, { x: 80, y: 80 }, { x: 100, y: 80 }];
  const unfilledOpts = { brushRadius: 12, gapClosingRadius: 2, expandRadius: 1, lineThreshold: 180 };
  const syncUnfilled = computePaintUnfilledAreaMask(stroke, refPixels, width, height, unfilledOpts);
  const workerUnfilled = executeGeometryFillTask({
    kind: 'paint-unfilled',
    strokePoints: stroke,
    refPixels,
    width,
    height,
    options: unfilledOpts,
  }).result as ReturnType<typeof computePaintUnfilledAreaMask>;
  assert.equal(workerUnfilled.activePixelCount, syncUnfilled.activePixelCount);
  assert.deepEqual(workerUnfilled.bounds, syncUnfilled.bounds);
  assert.deepEqual(workerUnfilled.data, syncUnfilled.data);

  // 4. Puppet warp mesh build, solve, and rasterize parity
  const puppetW = 96;
  const puppetH = 96;
  const puppetRgba = new Uint8ClampedArray(puppetW * puppetH * 4);
  for (let y = 16; y < 80; y++) {
    for (let x = 16; x < 80; x++) {
      const i = (y * puppetW + x) * 4;
      puppetRgba[i] = 200;
      puppetRgba[i + 1] = 100;
      puppetRgba[i + 2] = 50;
      puppetRgba[i + 3] = 255;
    }
  }
  const syncMesh = buildPuppetMeshFromAlpha(puppetRgba, puppetW, puppetH, { density: 'normal' });
  const workerMesh = executeGeometryFillTask({
    kind: 'puppet-mesh',
    rgba: puppetRgba,
    width: puppetW,
    height: puppetH,
    options: { density: 'normal' },
  }).result as ReturnType<typeof buildPuppetMeshFromAlpha>;
  assert.deepEqual(workerMesh.vertices, syncMesh.vertices);
  assert.deepEqual(workerMesh.triangles, syncMesh.triangles);

  const pin1 = attachPinToMesh(syncMesh, 30, 30, 'p1');
  const pin2 = attachPinToMesh(syncMesh, 66, 66, 'p2');
  const pins = [pin1, { ...pin2, x: pin2.restX + 8, y: pin2.restY - 6 }];
  const syncSolved = solvePuppetWarp(syncMesh, pins, 6);
  const workerSolved = executeGeometryFillTask({
    kind: 'puppet-solve',
    mesh: workerMesh,
    pins,
    iterations: 6,
  }).result as Float32Array;
  assert.deepEqual(workerSolved, syncSolved);

  const syncRaster = rasterizePuppetWarpToRgba(puppetRgba, puppetW, puppetH, syncMesh, syncSolved, 2);
  const workerRaster = executeGeometryFillTask({
    kind: 'puppet-rasterize',
    srcRgba: puppetRgba,
    srcWidth: puppetW,
    srcHeight: puppetH,
    mesh: workerMesh,
    deformedVertices: workerSolved,
    paddingPx: 2,
  }).result as ReturnType<typeof rasterizePuppetWarpToRgba>;
  assert.equal(workerRaster.width, syncRaster.width);
  assert.equal(workerRaster.height, syncRaster.height);
  assert.deepEqual(workerRaster.rgba, syncRaster.rgba);

  // 5. Large area (> 1024x1024) offload client parity & AbortSignal check
  const bigW = 1040;
  const bigH = 1040;
  const bigPixels = new Uint8Array(bigW * bigH * 4);
  for (let y = 100; y <= 300; y++) {
    for (let x = 100; x <= 300; x++) {
      if (x === 100 || x === 300 || y === 100 || y === 300) {
        const i = (y * bigW + x) * 4;
        bigPixels[i + 3] = 255;
      }
    }
  }
  const bigSync = bucketMask(bigPixels, bigW, bigH, [{ x: 200, y: 200 }], 24, 0, false);
  const bigOffload = await computeBucketMaskOffload(bigPixels, bigW, bigH, [{ x: 200, y: 200 }], 24, 0, false);
  assert.deepEqual(bigOffload?.bounds, bigSync?.bounds);
  assert.deepEqual(bigOffload?.data, bigSync?.data);

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    computeBucketMaskOffload(bigPixels, bigW, bigH, [{ x: 200, y: 200 }], 24, 0, false, { signal: ac.signal }),
    (err: any) => err?.name === 'AbortError',
  );
  await assert.rejects(
    computeSmartEncloseFillOffload(lasso, refPixels, width, height, encloseOpts, { signal: ac.signal }),
    (err: any) => err?.name === 'AbortError',
  );
  await assert.rejects(
    computePaintUnfilledOffload(stroke, refPixels, width, height, unfilledOpts, { signal: ac.signal }),
    (err: any) => err?.name === 'AbortError',
  );
});
