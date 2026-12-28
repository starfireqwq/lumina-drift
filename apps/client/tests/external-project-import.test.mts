import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, mock, test, type TestContext } from 'node:test';
import { inflateSync } from 'node:zlib';
import { decompressTileBuffer, type LayerModel, type TileData } from '@atelier/shared';
import type { PixelData } from 'ag-psd';
import JSZip from 'jszip';
import {
  clampImportedCanvasDimensions,
  convertKraTileToRgba8,
  decompressLzf,
  delinearizeBytes,
  detectProjectFormatFromName,
  isSupportedProjectFileName,
  linearizeBytes,
  mapHexToKraColorLabel,
  mapKraBlendMode,
  mapKraColorLabelToHex,
  mapPsdBlendMode,
  parseKraKeyframesXml,
  parseKraTileStream,
} from '../src/engine/kraDecoder.ts';
import {
  extractPsdLayerTiles,
  extractPsdMaskTiles,
  pixelDataToRgba8Byte,
  renderPsdPreviewDataUrl,
} from '../src/engine/psdTileDecoder.ts';
import {
  exportPhotoshopPsdFromTiles,
  mapHexToPsdLayerColor,
  mapPsdLayerColorToHex,
} from '../src/engine/psdTileExporter.ts';
import { celEntriesOf } from '../src/engine/AnimationEngine.ts';
import { LuminaProjectEngine } from '../src/engine/LuminaProjectEngine.ts';
import { ExportEngine } from '../src/engine/ExportEngine.ts';
import { encodeKraTileStream } from '../src/engine/kraEncoder.ts';
import { ApiService } from '../src/services/api.ts';
import { OfflineSessionStore } from '../src/services/offlineStore.ts';

// Keep the real parser and observe its output before the importer consumes it.
const require = createRequire(import.meta.url);
const agPsd = require('ag-psd') as typeof import('ag-psd');
const { initializeCanvas, writePsdBuffer, readPsd } = agPsd;
const trackedReadPsd = mock.method(agPsd, 'readPsd');
after(() => trackedReadPsd.mock.restore());
const { unpackKraProject, unpackPsdProject } = await import('../src/engine/ExternalProjectImporter.ts');

function encodeAscii(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function tilePixel(tile: TileData, x: number, y: number): number[] {
  const pixels = decompressTileBuffer(tile.data as Uint8Array, tile.compression, tile.width * tile.height * 4);
  const index = (y * tile.width + x) * 4;
  return Array.from(pixels.subarray(index, index + 4));
}

function imageBytes(width: number, height: number): PixelData & { data: Uint8ClampedArray } {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

function installKraXmlParser(t: TestContext) {
  const { DOMParser } = createRequire(require.resolve('pixi.js'))('@xmldom/xmldom') as { DOMParser: typeof globalThis.DOMParser };
  const wrap = (element: Element) => ({
    tagName: element.tagName,
    getAttribute: (name: string) => element.hasAttribute(name) ? element.getAttribute(name) : null,
    children: Array.from(element.childNodes).filter((child): child is Element => child.nodeType === 1).map(wrap),
  });
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
  });
  Object.defineProperty(globalThis, 'DOMParser', {
    configurable: true,
    value: class {
      parseFromString(source: string, type: DOMParserSupportedType) {
        const image = new DOMParser().parseFromString(source, type).getElementsByTagName('IMAGE')[0];
        return { querySelector: (tag: string) => tag === 'IMAGE' && image ? wrap(image) : null };
      }
    },
  });
}

function kraLayer(id: string, attrs: Partial<LayerModel> = {}): LayerModel {
  return {
    id, name: id, canvasId: 'test', parentId: null, ownerId: 'artist', ownerDisplayName: 'Artist',
    layerType: 'raster', blendMode: 'normal', opacity: 1, sortOrder: 10,
    isVisible: true, isLocked: false, alphaLocked: false, clipToBelow: false,
    aclMode: 'owner_only', isPublic: true, createdAt: 0, updatedAt: 0, ...attrs,
  };
}

function onePixelCrop(left: number, top: number, rgba: number[]) {
  return { left, top, right: left + 1, bottom: top + 1, width: 1, height: 1, data: Uint8ClampedArray.from(rgba) };
}

function readKraPng(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  assert.equal(view.getUint32(0), 0x89504e47);
  const width = view.getUint32(16), height = view.getUint32(20);
  const chunks: Uint8Array[] = [];
  for (let offset = 8; offset < png.length;) {
    const size = view.getUint32(offset);
    if (view.getUint32(offset + 4) === 0x49444154) chunks.push(png.subarray(offset + 8, offset + 8 + size));
    offset += 12 + size;
  }
  const pixels = inflateSync(Buffer.concat(chunks));
  assert.equal(pixels.length, (width * 4 + 1) * height);
  return {
    width, height,
    pixel(x: number, y: number) {
      const row = y * (width * 4 + 1);
      assert.equal(pixels[row], 0);
      return [...pixels.subarray(row + x * 4 + 1, row + x * 4 + 5)];
    },
  };
}

test('project format detection accepts every supported extension case-insensitively', () => {
  assert.equal(isSupportedProjectFileName('art.psd'), true);
  assert.equal(isSupportedProjectFileName('art.PSD'), true);
  assert.equal(isSupportedProjectFileName('sketch.kra'), true);
  assert.equal(isSupportedProjectFileName('draft.lumina'), true);
  assert.equal(isSupportedProjectFileName('draft.CLIP'), true);
  assert.equal(isSupportedProjectFileName('draft.SVG'), true);
  assert.equal(isSupportedProjectFileName('draft.OrA'), true);
  assert.equal(isSupportedProjectFileName('draft.PROCREATE'), true);
  assert.equal(isSupportedProjectFileName('photo.png'), false);
  assert.equal(isSupportedProjectFileName('draft.procreate.zip'), false);
  assert.equal(detectProjectFormatFromName('C:\\dir\\painting.PSD'), 'psd');
  assert.equal(detectProjectFormatFromName('painting.kra'), 'kra');
  assert.equal(detectProjectFormatFromName('painting.lumina'), 'lumina');
  assert.equal(detectProjectFormatFromName('painting.CLIP'), 'clip');
  assert.equal(detectProjectFormatFromName('painting.SVG'), 'svg');
  assert.equal(detectProjectFormatFromName('painting.OrA'), 'ora');
  assert.equal(detectProjectFormatFromName('painting.PROCREATE'), 'procreate');
  assert.equal(detectProjectFormatFromName('painting.ora.zip'), null);
  assert.equal(detectProjectFormatFromName('painting.jpg'), null);
});

test('KRA layer alpha-inheritance attributes map to clipToBelow', async (t) => {
  const cases = [
    { name: 'Enabled', attributes: { inheritsalpha: '1' }, clipped: true },
    { name: 'Disabled', attributes: { inheritsalpha: '0' }, clipped: false },
    { name: 'Missing', attributes: {}, clipped: false },
    { name: 'Legacy lowercase', attributes: { inheritalpha: '1' }, clipped: true },
    { name: 'Legacy camel case', attributes: { inheritAlpha: '1' }, clipped: true },
  ];
  interface XmlElement {
    tagName: string;
    getAttribute(key: string): string | null;
    children: XmlElement[];
  }
  function element(tagName: string, attributes: Record<string, string | undefined>, children: XmlElement[] = []): XmlElement {
    return { tagName, getAttribute: (key: string) => attributes[key] ?? null, children };
  }
  const layers = cases.map(({ name, attributes }) => element('layer', { name, ...attributes }));
  const image = element('IMAGE', { width: '64', height: '64' }, [element('layers', {}, layers)]);
  const xmlLayers = cases.map(({ name, attributes }) => {
    const flags = Object.entries(attributes).map(([key, value]) => ` ${key}="${value}"`).join('');
    return `<layer name="${name}"${flags}/>`;
  }).join('');
  const xml = `<DOC><IMAGE width="64" height="64"><layers>${xmlLayers}</layers></IMAGE></DOC>`;
  const zip = new JSZip();
  zip.file('maindoc.xml', xml);

  const previousParser = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  t.after(() => {
    if (previousParser) Object.defineProperty(globalThis, 'DOMParser', previousParser);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
  });
  Object.defineProperty(globalThis, 'DOMParser', {
    configurable: true,
    value: class {
      parseFromString(source: string, mime: string) {
        assert.equal(source, xml);
        assert.equal(mime, 'application/xml');
        return { querySelector: (tag: string) => tag === 'IMAGE' ? image : null };
      }
    },
  });

  const project = await unpackKraProject(await zip.generateAsync({ type: 'uint8array' }));
  assert.deepEqual(
    Object.fromEntries(project.layers.map(({ name, clipToBelow }) => [name, clipToBelow])),
    Object.fromEntries(cases.map(({ name, clipped }) => [name, clipped])),
  );
});

test('KRA cropped export round-trips grouped paint, masks, empty layers and premultiplied tiles', async (t) => {
  installKraXmlParser(t);
  const layers = [
    kraLayer('Group & Paint', { layerType: 'group', opacity: 0.625, blendMode: 'multiply' }),
    kraLayer('Paint', { parentId: 'Group & Paint', opacity: 0.67, alphaLocked: true, isLocked: true }),
    kraLayer('Clipped vector', { parentId: 'Group & Paint', layerType: 'vector', clipToBelow: true, sortOrder: 20, isVisible: false }),
    kraLayer('Mask', { parentId: 'Paint', layerType: 'mask' }),
    kraLayer('Inverted', { parentId: 'Group & Paint', layerType: 'mask', isVisible: false, meta: { maskInverted: true } }),
    kraLayer('Empty layer', { sortOrder: 30 }),
    kraLayer('Empty inverted', { parentId: 'Empty layer', layerType: 'mask', meta: { maskInverted: true } }),
    kraLayer('Adjustment', { layerType: 'adjustment', sortOrder: 40 }),
  ];
  const crop = {
    left: 255, top: 63, right: 257, bottom: 65, width: 2, height: 2,
    data: Uint8ClampedArray.of(200, 100, 50, 128, 10, 20, 30, 255, 255, 255, 255, 0, 5, 15, 25, 255),
  };
  const crops = new Map([
    ['Paint', crop],
    ['Clipped vector', onePixelCrop(63, 64, [40, 80, 120, 255])],
    ['Mask', onePixelCrop(255, 63, [128, 128, 128, 128])],
    ['Inverted', onePixelCrop(256, 64, [224, 224, 224, 255])],
  ]);
  const blob = await ExportEngine.exportKritaFromTiles({
    layers, width: 257, height: 91, bgColor: null, title: 'Tiles', dpi: 144,
    readLayerCropped: async (id) => crops.get(id) ?? null,
  });
  assert.equal(blob.type, 'application/x-krita');
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const [merged, preview] = await Promise.all(['mergedimage.png', 'preview.png'].map(async (name) =>
    readKraPng(await zip.file(name)!.async('uint8array'))));
  assert.deepEqual([merged.width, merged.height, preview.width, preview.height], [257, 91, 256, 91]);
  assert.deepEqual(merged.pixel(255, 63), [200, 100, 50, 14]);

  const project = await unpackKraProject(blob, 'Tiles.kra');
  assert.equal(project.meta.canvas.dpi, 144);
  assert.deepEqual(project.layerPngDataUrls, {});
  assert.match(project.previewDataUrl!, /^data:image\/png;base64,/);
  const byName = new Map(project.layers.map((layer) => [layer.name, layer]));
  assert.equal(byName.size, 7);
  const group = byName.get('Group & Paint')!;
  const paint = byName.get('Paint')!;
  const clipped = byName.get('Clipped vector')!;
  const mask = byName.get('Mask')!;
  const inverted = byName.get('Inverted')!;
  const empty = byName.get('Empty layer')!;
  const emptyMask = byName.get('Empty inverted')!;
  assert.equal(group.parentId, null);
  assert.equal(group.layerType, 'group');
  assert.equal(group.opacity, 0.625);
  assert.equal(group.blendMode, 'multiply');
  assert.equal(paint.parentId, group.id);
  assert.equal(paint.opacity, 0.67);
  assert.equal(paint.alphaLocked, true);
  assert.equal(paint.isLocked, true);
  assert.equal(clipped.parentId, group.id);
  assert.equal(clipped.clipToBelow, true);
  assert.equal(clipped.isVisible, false);
  assert.equal(mask.parentId, paint.id);
  assert.equal(mask.layerType, 'mask');
  assert.equal(inverted.parentId, group.id);
  assert.equal(inverted.meta?.maskInverted, true);
  assert.equal(inverted.isVisible, false);
  assert.equal(emptyMask.parentId, empty.id);
  assert.equal(emptyMask.meta?.maskInverted, true);
  const providers = project.layerTileProviders!;
  const [paintTiles, clippedTiles, maskTiles, invertedTiles, emptyTiles, emptyMaskTiles] =
    await Promise.all([paint, clipped, mask, inverted, empty, emptyMask].map(({ id }) => providers[id]()));
  assert.deepEqual(paintTiles.map(({ col, row, width, height }) => [col, row, width, height]), [[0, 0, 256, 91], [1, 0, 1, 91]]);
  assert.deepEqual(tilePixel(paintTiles[0], 255, 63), [100, 50, 25, 128]);
  assert.deepEqual(tilePixel(paintTiles[0], 255, 64), [0, 0, 0, 0]);
  assert.deepEqual(tilePixel(paintTiles[1], 0, 63), [10, 20, 30, 255]);
  assert.deepEqual(tilePixel(paintTiles[1], 0, 64), [5, 15, 25, 255]);
  assert.deepEqual(tilePixel(clippedTiles[0], 63, 64), [40, 80, 120, 255]);
  assert.deepEqual(tilePixel(maskTiles[0], 255, 63), [64, 64, 64, 255]);
  assert.deepEqual(tilePixel(maskTiles[1], 0, 63), [0, 0, 0, 255]);
  assert.deepEqual(tilePixel(invertedTiles[1], 0, 64), [224, 224, 224, 255]);
  assert.deepEqual(tilePixel(invertedTiles[1], 0, 63), [0, 0, 0, 255]);
  assert.deepEqual(emptyTiles, []);
  assert.deepEqual(tilePixel(emptyMaskTiles[0], 0, 0), [0, 0, 0, 255]);
  const buffers = new Set<ArrayBufferLike>();
  for (const tile of [...paintTiles, ...clippedTiles, ...maskTiles, ...invertedTiles, ...emptyMaskTiles]) {
    assert.equal(tile.compression, 'lz4');
    assert.ok(tile.data instanceof Uint8Array);
    assert.equal(tile.data.byteOffset, 0);
    assert.equal(tile.data.byteLength, tile.data.buffer.byteLength);
    assert.equal(buffers.has(tile.data.buffer), false);
    buffers.add(tile.data.buffer);
  }

  t.mock.method(OfflineSessionStore, 'persistRecordNow', async () => {});
  const created = await OfflineSessionStore.createCanvas(project.meta.canvas);
  t.after(() => OfflineSessionStore.deleteCanvas(created.canvas.id));
  t.mock.method(ApiService, 'createCanvas', async () => created);
  const write = t.mock.method(ApiService, 'writeLayerTiles', async () => 0);
  await LuminaProjectEngine.restoreToCanvas(project);
  const restored = (await OfflineSessionStore.listLayers(created.canvas.id)).find((layer) => layer.name === paint.name)!;
  const restoredTiles = write.mock.calls.find(({ arguments: args }) => args[1] === restored.id)!.arguments[2];
  assert.deepEqual(tilePixel(restoredTiles[0], 255, 63), [100, 50, 25, 128]);
});

test('KRA sparse 5100 x 8500 export round-trips a local stroke and 92 empty layers', async (t) => {
  installKraXmlParser(t);
  const width = 5100, height = 8500;
  const layers = [
    kraLayer('Stroke'),
    ...Array.from({ length: 92 }, (_, i) => kraLayer(`Empty ${i}`, { sortOrder: 20 + 10 * i })),
  ];
  const crop = {
    left: width - 32, top: height - 32, right: width, bottom: height, width: 32, height: 32,
    data: new Uint8ClampedArray(32 * 32 * 4),
  };
  for (let i = 0; i < crop.data.length; i += 4) crop.data.set([48, 96, 192, 255], i);
  const reads = new Set<string>();
  const blob = await ExportEngine.exportKritaFromTiles({
    layers, width, height, bgColor: '#FFFFFF', title: 'Large sparse', dpi: 300,
    readLayerCropped: async (id) => {
      assert.equal(reads.has(id), false);
      reads.add(id);
      return id === 'Stroke' ? crop : null;
    },
  });
  assert.equal(reads.size, layers.length);
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const merged = readKraPng(await zip.file('mergedimage.png')!.async('uint8array'));
  assert.deepEqual([merged.width, merged.height], [width, height]);
  assert.deepEqual(merged.pixel(width - 1, height - 1), [48, 96, 192, 255]);
  const preview = readKraPng(await zip.file('preview.png')!.async('uint8array'));
  assert.deepEqual([preview.width, preview.height], [154, 256]);
  assert.deepEqual(preview.pixel(0, 0), [255, 255, 255, 255]);
  assert.ok(preview.pixel(153, 255)[0] < 80);
  assert.equal(parseKraTileStream(await zip.file('Lumina/layers/layer1')!.async('uint8array')).tiles.length, 1);
  assert.equal(parseKraTileStream(await zip.file('Lumina/layers/layer93')!.async('uint8array')).tiles.length, 0);

  const project = await unpackKraProject(blob);
  assert.equal(project.layers.length, 93);
  assert.deepEqual([project.meta.canvas.width, project.meta.canvas.height], [width, height]);
  const stroke = project.layers.find(({ name }) => name === 'Stroke')!;
  const [tile] = await project.layerTileProviders![stroke.id]();
  assert.deepEqual([tile.col, tile.row, tile.width, tile.height], [19, 33, 236, 52]);
  assert.deepEqual(tilePixel(tile, 235, 51), [48, 96, 192, 255]);
  const empty = project.layers.find(({ name }) => name === 'Empty 91')!;
  assert.deepEqual(await project.layerTileProviders![empty.id](), []);
});

test('KRA native tiles preserve offset and premultiplied coverage while scaling an oversized canvas', async (t) => {
  installKraXmlParser(t);
  const zip = new JSZip();
  zip.file('maindoc.xml', '<DOC><IMAGE name="Native" width="65536" height="128"><layers><layer name="Offset" filename="layer" x="-1" y="1"/></layers></IMAGE></DOC>');
  zip.file('Native/layers/layer', encodeKraTileStream({
    width: 65536, height: 128, pixelSize: 4, defaultPixel: new Uint8Array(4),
    cropped: onePixelCrop(64, 63, [200, 100, 40, 128]),
  }));
  const project = await unpackKraProject(await zip.generateAsync({ type: 'uint8array' }));
  assert.deepEqual([project.meta.canvas.width, project.meta.canvas.height], [32768, 64]);
  const [tile] = await project.layerTileProviders![project.layers[0].id]();
  assert.deepEqual(tilePixel(tile, 31, 32), [25, 13, 5, 32]);
  assert.deepEqual(tilePixel(tile, 32, 32), [0, 0, 0, 0]);
});

test('KRA uses the live PNG preview and keeps the merged fallback for an empty native file', async (t) => {
  installKraXmlParser(t);
  const previewBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aE1sAAAAASUVORK5CYII=';
  const renderPreviewDataUrl = t.mock.fn(async () => `data:image/png;base64,${previewBase64}`);
  const blob = await ExportEngine.exportKritaFromTiles({
    layers: [kraLayer('Empty')], width: 64, height: 64, bgColor: '#FFFFFF', title: 'Untitled', dpi: 300,
    readLayerCropped: async () => null, renderPreviewDataUrl,
  });
  assert.deepEqual(renderPreviewDataUrl.mock.calls[0].arguments, [256]);
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  assert.equal(await zip.file('preview.png')!.async('base64'), previewBase64);

  const xml = await zip.file('maindoc.xml')!.async('string');
  zip.file('maindoc.xml', xml.replace(/ lumina-opacity="[^"]*"/g, ''));
  zip.remove('preview.png');
  const project = await unpackKraProject(await zip.generateAsync({ type: 'uint8array' }));
  const [empty, fallback] = project.layers;
  assert.equal(empty.name, 'Empty');
  assert.deepEqual(await project.layerTileProviders![empty.id](), []);
  assert.equal(fallback.layerType, 'raster');
  assert.equal(project.layerPngDataUrls[fallback.id], project.previewDataUrl);
  assert.ok(project.previewDataUrl);
});

test('clampImportedCanvasDimensions enforces [64, 32768] bounds cleanly', () => {
  assert.deepEqual(clampImportedCanvasDimensions(1920, 1080), { width: 1920, height: 1080, scale: 1 });
  assert.deepEqual(clampImportedCanvasDimensions(32, 48), { width: 64, height: 64, scale: 1 });
  const big = clampImportedCanvasDimensions(65536, 32768);
  assert.equal(big.width, 32768);
  assert.equal(big.height, 16384);
  assert.equal(big.scale, 0.5);
});

test('decompressLzf decodes literal runs and overlapping RLE back-references', () => {
  // Literal 2 bytes: [0x01, 0xAA, 0xBB]
  // Back-reference len=4 (ctrl=(2<<5)|0 = 0x40, dist=1 -> offset byte 0x01): repeats AA, BB, AA, BB
  const compressed = new Uint8Array([0x01, 0xaa, 0xbb, 0x40, 0x01]);
  const out = decompressLzf(compressed, 6);
  assert.deepEqual([...out], [0xaa, 0xbb, 0xaa, 0xbb, 0xaa, 0xbb]);
});

test('linearizeBytes and delinearizeBytes round-trip Krita planar tiles', () => {
  // 4 pixels of BGRA (pixelSize = 4)
  const interleaved = new Uint8Array([
    10, 20, 30, 255,
    40, 50, 60, 200,
    70, 80, 90, 128,
    100, 110, 120, 0,
  ]);
  const planar = linearizeBytes(interleaved, 4, 4);
  assert.deepEqual([...planar.subarray(0, 4)], [10, 40, 70, 100]); // B plane
  assert.deepEqual([...planar.subarray(4, 8)], [20, 50, 80, 110]); // G plane
  assert.deepEqual([...planar.subarray(8, 12)], [30, 60, 90, 120]); // R plane
  assert.deepEqual([...planar.subarray(12, 16)], [255, 200, 128, 0]); // A plane
  const restored = delinearizeBytes(planar, 4, 4);
  assert.deepEqual([...restored], [...interleaved]);
});

test('parseKraTileStream decodes VERSION 2 uncompressed (flag=0) and LZF planar (flag=1) tiles + BGRA->RGBA', () => {
  // 2x2 tile, pixelSize=4 (16 bytes)
  // Pixel 0: B=10, G=20, R=30, A=255 -> RGBA should be (30, 20, 10, 255)
  const tile0 = new Uint8Array([
    10, 20, 30, 255,
    10, 20, 30, 255,
    10, 20, 30, 255,
    10, 20, 30, 255,
  ]);
  const payload0 = concatBytes([new Uint8Array([0]), tile0]); // flag=0 uncompressed

  // Tile 1: planar bytes compressed with LZF literal run (ctrl=15 -> 16 literal bytes)
  const tile1 = new Uint8Array([
    5, 15, 25, 128,
    50, 60, 70, 255,
    0, 0, 0, 0,
    255, 128, 64, 200,
  ]);
  const planar1 = linearizeBytes(tile1, 4, 4);
  const lzf1 = concatBytes([new Uint8Array([15]), planar1]); // single literal run of 16 bytes
  const payload1 = concatBytes([new Uint8Array([1]), lzf1]); // flag=1 LZF compressed

  const stream = concatBytes([
    encodeAscii('VERSION 2\nTILEWIDTH 2\nTILEHEIGHT 2\nPIXELSIZE 4\nDATA 2\n'),
    encodeAscii(`0,0,LZF,${payload0.length}\n`),
    payload0,
    encodeAscii(`-2,2,LZF,${payload1.length}\n`),
    payload1,
  ]);

  const parsed = parseKraTileStream(stream);
  assert.equal(parsed.tileWidth, 2);
  assert.equal(parsed.tileHeight, 2);
  assert.equal(parsed.pixelSize, 4);
  assert.equal(parsed.tiles.length, 2);

  assert.equal(parsed.tiles[0].left, 0);
  assert.equal(parsed.tiles[0].top, 0);
  const rgba0 = convertKraTileToRgba8(parsed.tiles[0].raw, 4, 4, 'RGBA');
  assert.deepEqual([...rgba0.subarray(0, 4)], [30, 20, 10, 255]);

  assert.equal(parsed.tiles[1].left, -2);
  assert.equal(parsed.tiles[1].top, 2);
  const rgba1 = convertKraTileToRgba8(parsed.tiles[1].raw, 4, 4, 'RGBA');
  assert.deepEqual([...rgba1.subarray(0, 4)], [25, 15, 5, 128]);
  assert.deepEqual([...rgba1.subarray(4, 8)], [70, 60, 50, 255]);
  assert.deepEqual([...rgba1.subarray(12, 16)], [64, 128, 255, 200]);

  // Verify ALPHA mask conversion -> opaque greyscale RGBA
  const maskRgba = convertKraTileToRgba8(new Uint8Array([0, 128, 255, 64]), 4, 1, 'ALPHA', true);
  assert.deepEqual([...maskRgba.subarray(0, 8)], [0, 0, 0, 255, 128, 128, 128, 255]);
});

test('PSD and KRA blend modes map accurately to Lumina Drift blend modes', () => {
  assert.equal(mapPsdBlendMode('pass through'), 'normal');
  assert.equal(mapPsdBlendMode('multiply'), 'multiply');
  assert.equal(mapPsdBlendMode('linear dodge'), 'add');
  assert.equal(mapPsdBlendMode('color dodge'), 'color_dodge');
  assert.equal(mapPsdBlendMode('soft light'), 'soft_light');

  assert.equal(mapKraBlendMode('normal'), 'normal');
  assert.equal(mapKraBlendMode('multiply'), 'multiply');
  assert.equal(mapKraBlendMode('dodge'), 'color_dodge');
  assert.equal(mapKraBlendMode('soft_light_svg'), 'soft_light');
  assert.equal(mapKraBlendMode('diff'), 'difference');
  assert.equal(mapKraBlendMode('addition'), 'add');
});

test('ag-psd round-trips layered PSD with group, blend mode, clipping, and opacity', () => {
  initializeCanvas(
    (w, h) => ({ width: w, height: h }) as any,
    (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }) as any
  );
  const buf = writePsdBuffer({
    width: 64,
    height: 64,
    children: [
      {
        name: 'Base',
        opacity: 1,
        blendMode: 'normal',
        left: 0,
        top: 0,
        right: 2,
        bottom: 2,
        imageData: {
          width: 2,
          height: 2,
          data: new Uint8ClampedArray([
            255, 0, 0, 255, 0, 255, 0, 255,
            0, 0, 255, 255, 255, 255, 255, 255,
          ]),
        },
      },
      {
        name: 'Folder A',
        opened: true,
        blendMode: 'pass through',
        children: [
          {
            name: 'Multiply Shade',
            opacity: 0.5,
            blendMode: 'multiply',
            clipping: true,
            hidden: false,
            left: 1,
            top: 1,
            right: 2,
            bottom: 2,
            imageData: {
              width: 1,
              height: 1,
              data: new Uint8ClampedArray([100, 120, 140, 255]),
            },
          },
        ],
      },
    ],
  });

  const parsed = readPsd(buf, { useImageData: true, skipThumbnail: true });
  assert.equal(parsed.width, 64);
  assert.equal(parsed.height, 64);
  assert.equal(parsed.children?.length, 2);
  assert.equal(parsed.children?.[0].name, 'Base');
  const folder = parsed.children?.[1];
  assert.equal(folder?.name, 'Folder A');
  assert.equal(Array.isArray(folder?.children), true);
  assert.equal(folder?.children?.[0].name, 'Multiply Shade');
  assert.equal(mapPsdBlendMode(folder?.children?.[0].blendMode), 'multiply');
  assert.equal(Boolean(folder?.children?.[0].clipping), true);
});

test('PSD raster tiles clip oversized bounds, retain edge dimensions, and skip transparent tiles', async () => {
  const pixels = imageBytes(8, 8);
  const setPixel = (x: number, y: number, rgba: number[]) => pixels.data.set(rgba, (y * pixels.width + x) * 4);
  setPixel(1, 2, [255, 255, 255, 255]); // Left of the canvas
  setPixel(2, 2, [201, 151, 51, 128]);
  setPixel(6, 4, [40, 20, 10, 255]);
  setPixel(7, 4, [255, 255, 255, 255]); // Right of the canvas
  setPixel(2, 7, [255, 255, 255, 255]); // Below the canvas
  const opts = { left: -2, top: -2, canvasWidth: 5, canvasHeight: 3, scale: 1, tileSize: 2 };

  const tiles = await extractPsdLayerTiles(pixels, opts);
  assert.deepEqual(tiles.map(({ col, row, width, height }) => [col, row, width, height]), [
    [0, 0, 2, 2], [2, 1, 1, 1],
  ]);
  assert.equal(tiles[0].compression, 'lz4');
  assert.deepEqual(tilePixel(tiles[0], 0, 0), [101, 76, 26, 128]);
  assert.deepEqual(tilePixel(tiles[0], 1, 1), [0, 0, 0, 0]);
  assert.deepEqual(tilePixel(tiles[1], 0, 0), [40, 20, 10, 255]);
  assert.deepEqual(await extractPsdLayerTiles(pixels, { ...opts, left: -8 }), []);
});

test('PSD raster tiles convert 8-, 16-, and 32-bit samples before premultiplying', async () => {
  const opts = { left: 0, top: 0, canvasWidth: 1, canvasHeight: 1, scale: 1 };
  const integer = new Uint16Array([0xffff, 0x8001, 0x01ff, 0x80ff]);
  const linear = new Float32Array([0.25, 2, -1, 0.5]);
  const [tile16] = await extractPsdLayerTiles({ width: 1, height: 1, data: integer }, opts);
  const [tile32] = await extractPsdLayerTiles({ width: 1, height: 1, data: linear }, opts);
  assert.deepEqual(tilePixel(tile16, 0, 0), [128, 64, 1, 128]);
  assert.deepEqual(tilePixel(tile32, 0, 0), [68, 128, 0, 128]);
  assert.equal(pixelDataToRgba8Byte(Uint8Array.of(173), 0, false), 173);
  assert.equal(pixelDataToRgba8Byte(Uint8ClampedArray.of(190), 0, true), 190);
});

test('PSD raster tiles bilinearly sample all four premultiplied pixels when scaling down', async () => {
  const pixels = {
    width: 2, height: 2,
    data: Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 0, 0, 0, 255, 255, 255, 255, 255, 0),
  };
  const [tile] = await extractPsdLayerTiles(pixels, {
    left: 2, top: 0, canvasWidth: 2, canvasHeight: 1, scale: 0.5,
  });
  assert.deepEqual(tilePixel(tile, 0, 0), [0, 0, 0, 0]);
  assert.deepEqual(tilePixel(tile, 1, 0), [64, 0, 64, 128]);
});

test('PSD mask tiles fill their background and store opaque premultiplied luminance in the mask region', async () => {
  const pixels = { width: 1, height: 1, data: Uint8Array.of(200, 100, 50, 128) };
  const opts = { canvasWidth: 6, canvasHeight: 2, scale: 1, tileSize: 2 };
  for (const bg of [0, 255]) {
    const tiles = await extractPsdMaskTiles({ left: 1, top: 1, defaultColor: bg }, pixels, opts);
    assert.deepEqual(tiles.map(({ col, row }) => [col, row]), [[0, 0], [1, 0], [2, 0]]);
    assert.deepEqual(tilePixel(tiles[0], 0, 0), [bg, bg, bg, 255]);
    assert.deepEqual(tilePixel(tiles[0], 1, 1), [62, 62, 62, 255]);
    assert.deepEqual(tilePixel(tiles[1], 1, 1), [bg, bg, bg, 255]);
    assert.equal(tiles[1].data, tiles[2].data);
  }
  const [solid] = await extractPsdMaskTiles({ defaultColor: 255 }, undefined, opts);
  assert.deepEqual(tilePixel(solid, 1, 1), [255, 255, 255, 255]);
  assert.deepEqual(await extractPsdMaskTiles({}, undefined, opts), []);
});

test('PSD preview creates one bounded canvas and composites sampled pixels over white', (t) => {
  const pixels = { width: 2, height: 2, data: Uint8Array.of(
    255, 0, 0, 255, 0, 255, 0, 0, 0, 0, 255, 255, 255, 255, 255, 0,
  ) };
  assert.equal(renderPsdPreviewDataUrl(pixels), null);
  const context = {
    createImageData: imageBytes,
    putImageData(preview: PixelData, x: number, y: number) {
      assert.deepEqual([x, y, preview.width, preview.height], [0, 0, 1, 1]);
      assert.deepEqual(Array.from(preview.data), [191, 128, 191, 255]);
    },
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => context,
    toDataURL(type: string) {
      assert.equal(type, 'image/png');
      assert.deepEqual([this.width, this.height], [1, 1]);
      return 'data:image/png;base64,preview';
    },
  };
  const createElement = t.mock.fn((tag: string) => {
    assert.equal(tag, 'canvas');
    return canvas;
  });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement } });
  t.after(() => Reflect.deleteProperty(globalThis, 'document'));
  assert.equal(renderPsdPreviewDataUrl(pixels, 1), 'data:image/png;base64,preview');
  assert.equal(createElement.mock.callCount(), 1);
});

test('layered PSD imports deferred raster and mask tiles, releasing shared raw data after both providers', async () => {
  initializeCanvas(
    () => { throw new Error('PSD tiles must not create a canvas'); },
    (width, height) => imageBytes(width, height) as ImageData,
  );
  const oversize = imageBytes(70, 70);
  oversize.data.set([255, 255, 255, 255], 0);
  oversize.data.set([200, 100, 50, 128], (3 * 70 + 2) * 4);
  oversize.data.set([10, 20, 30, 255], (66 * 70 + 65) * 4);
  const image = (rgba: number[]) => ({ width: 1, height: 1, data: Uint8ClampedArray.from(rgba) });
  const buf = writePsdBuffer({
    width: 64,
    height: 64,
    children: [{
      name: 'Group',
      blendMode: 'pass through',
      clipping: true,
      mask: { left: 2, top: 0, defaultColor: 0, imageData: image([190, 190, 190, 255]) },
      children: [
        { name: 'Base', imageData: image([80, 90, 100, 255]) },
        {
          name: 'Overflow',
          left: -2, top: -3,
          imageData: oversize,
          blendMode: 'multiply',
          opacity: 0.5, hidden: true, clipping: true,
          protected: { composite: true, transparency: true },
          mask: { left: 1, top: 1, defaultColor: 255, disabled: true, imageData: image([72, 72, 72, 255]) },
        },
        { name: 'Legacy Brightness', adjustment: { type: 'brightness/contrast', brightness: 12, useLegacy: true } },
        { name: 'Unsupported', adjustment: { type: 'invert' } },
      ],
    }],
  });
  const view = Buffer.concat([Buffer.alloc(9), buf, Buffer.alloc(7)]).subarray(9, 9 + buf.length);
  const project = await unpackPsdProject(view, 'large.psd');
  const parse = trackedReadPsd.mock.calls.at(-1)!;
  assert.equal(parse.arguments[0], view);
  assert.deepEqual(parse.arguments[1], { useRawData: true, skipThumbnail: true, skipLinkedFilesData: true });
  const parsed = parse.result!;
  assert.equal(parsed.rawCompositeData, undefined);
  assert.equal(parsed.rawCompositeDataInfo, undefined);

  const byName = new Map(project.layers.map((layer) => [layer.name, layer]));
  const group = byName.get('Group')!;
  const overflow = byName.get('Overflow')!;
  const base = byName.get('Base')!;
  const adjustment = byName.get('Legacy Brightness')!;
  const groupMask = project.layers.find((layer) => layer.parentId === group.id && layer.layerType === 'mask')!;
  const overflowMask = project.layers.find((layer) => layer.parentId === overflow.id && layer.layerType === 'mask')!;
  assert.equal(group.layerType, 'group');
  assert.equal(group.clipToBelow, true);
  assert.equal(overflow.parentId, group.id);
  assert.equal(overflow.blendMode, 'multiply');
  assert.equal(overflow.opacity, 128 / 255);
  assert.equal(overflow.clipToBelow, true);
  assert.equal(overflow.isVisible, false);
  assert.equal(overflow.isLocked, true);
  assert.equal(overflow.alphaLocked, true);
  assert.equal(overflowMask.isVisible, false);
  assert.equal(adjustment.meta?.adjustment?.kind, 'brightness_contrast');
  assert.equal(byName.has('Unsupported'), false);
  assert.match(project.adjustmentNotes!.skipped[0], /^Unsupported/);
  assert.match(project.adjustmentNotes!.partial[0], /^Legacy Brightness/);
  assert.deepEqual(project.layerPngDataUrls, {});

  const providers = project.layerTileProviders!;
  assert.deepEqual(new Set(Object.keys(providers)), new Set([base.id, overflow.id, overflowMask.id, groupMask.id]));
  const rawGroup = parsed.children![0];
  const rawBase = rawGroup.children!.find((layer) => layer.name === 'Base')!;
  const rawOverflow = rawGroup.children!.find((layer) => layer.name === 'Overflow')!;
  assert.ok(rawOverflow.rawData);
  assert.ok(rawBase.rawData);
  assert.ok(rawGroup.rawData);
  assert.ok(rawGroup.children!.filter((layer) => layer.adjustment).every((layer) => !layer.rawData));

  const overflowDecode = providers[overflow.id]();
  assert.equal(providers[overflow.id](), overflowDecode);
  const [overflowTile] = await overflowDecode;
  assert.deepEqual(tilePixel(overflowTile, 0, 0), [100, 50, 25, 128]);
  assert.deepEqual(tilePixel(overflowTile, 63, 63), [10, 20, 30, 255]);
  assert.ok(rawOverflow.rawData);
  const [maskTile] = await providers[overflowMask.id]();
  assert.deepEqual(tilePixel(maskTile, 0, 0), [255, 255, 255, 255]);
  assert.deepEqual(tilePixel(maskTile, 1, 1), [72, 72, 72, 255]);
  assert.equal(rawOverflow.rawData, undefined);
  await assert.rejects(providers[overflow.id](), /已解碼/);

  const [baseTile] = await providers[base.id]();
  const [groupMaskTile] = await providers[groupMask.id]();
  assert.deepEqual(tilePixel(baseTile, 0, 0), [80, 90, 100, 255]);
  assert.deepEqual(tilePixel(groupMaskTile, 2, 0), [190, 190, 190, 255]);
  assert.deepEqual(tilePixel(groupMaskTile, 3, 0), [0, 0, 0, 255]);
  assert.equal(rawBase.rawData, undefined);
  assert.equal(rawGroup.rawData, undefined);
});

test('flattened PSD exposes its composite as a deferred background layer and releases it after decoding', async () => {
  const buf = writePsdBuffer({
    width: 1,
    height: 1,
    colorMode: 2, // Indexed PSD files have no layer records.
    palette: [{ r: 30, g: 80, b: 140 }],
    imageData: { width: 1, height: 1, data: Uint8ClampedArray.of(30, 80, 140, 255) },
  });
  const project = await unpackPsdProject(buf, 'flat.psd');
  const parsed = trackedReadPsd.mock.calls.at(-1)!.result!;
  assert.ok(!parsed.children?.length);
  assert.ok(parsed.rawCompositeData);
  assert.deepEqual(project.layerPngDataUrls, {});
  assert.equal(project.layers.length, 1);
  const [background] = project.layers;
  assert.equal(background.name, '背景');
  const [tile] = await project.layerTileProviders![background.id]();
  assert.deepEqual(tilePixel(tile, 0, 0), [30, 80, 140, 255]);
  assert.deepEqual(tilePixel(tile, 1, 0), [0, 0, 0, 0]);
  assert.equal(parsed.rawCompositeData, undefined);
  assert.equal(parsed.rawCompositeDataInfo, undefined);
});

test('project restore prefers tile providers, writes 48 tiles per batch, and reports empty providers', async (t) => {
  const buf = writePsdBuffer({
    width: 64,
    height: 64,
    children: [{ name: 'Pixels' }, { name: 'Empty' }],
  });
  const project = await unpackPsdProject(buf);
  const [pixels, empty] = project.layers;
  const tiles = Array.from({ length: 49 }, (_, col): TileData => ({
    col, row: 0, width: 1, height: 1, compression: 'raw', data: Uint8Array.of(0, 0, 0, 255),
  }));
  let yielded = false;
  project.layerPngDataUrls[pixels.id] = 'unused when the tile provider is present';
  project.layerTileProviders = {
    [pixels.id]: async () => {
      setTimeout(() => { yielded = true; }, 0);
      return tiles;
    },
    [empty.id]: async () => {
      assert.equal(yielded, true);
      return [];
    },
  };

  t.mock.method(OfflineSessionStore, 'persistRecordNow', async () => {});
  const created = await OfflineSessionStore.createCanvas(project.meta.canvas);
  t.after(() => OfflineSessionStore.deleteCanvas(created.canvas.id));
  t.mock.method(ApiService, 'createCanvas', async () => created);
  const write = t.mock.method(ApiService, 'writeLayerTiles', async () => 0);
  const progress = t.mock.fn();

  await LuminaProjectEngine.restoreToCanvas(project, progress);
  const target = (await OfflineSessionStore.listLayers(created.canvas.id)).find((layer) => layer.name === pixels.name)!;
  assert.deepEqual(write.mock.calls.map(({ arguments: args }) => args.slice(0, 3)), [
    [created.canvas.id, target.id, tiles.slice(0, 48)],
    [created.canvas.id, target.id, tiles.slice(48)],
  ]);
  assert.deepEqual(progress.mock.calls.map(({ arguments: args }) => args), [[1, 4], [2, 4], [3, 4], [4, 4]]);
});

test('PSD palette maps every named label to its canonical hex and back', () => {
  const palette = [
    ['red', '#EF4444'], ['orange', '#FB923C'], ['yellow', '#FACC15'],
    ['green', '#4ADE80'], ['blue', '#38BDF8'], ['violet', '#C084FC'],
    ['gray', '#9CA3AF'], ['seafoam', '#2DD4BF'], ['indigo', '#818CF8'],
    ['magenta', '#F472B6'], ['fuchsia', '#E879F9'],
  ] as const;
  for (const [label, hex] of palette) {
    const mappedHex = mapPsdLayerColorToHex(label);
    assert.equal(mappedHex, hex, label);
    assert.equal(mapHexToPsdLayerColor(mappedHex), label, hex);
  }
  for (const invalid of ['none', 'unknown', '', null, undefined]) {
    assert.equal(mapPsdLayerColorToHex(invalid), null, String(invalid));
    assert.equal(mapHexToPsdLayerColor(invalid), undefined, String(invalid));
  }
  assert.equal(mapHexToPsdLayerColor('#GGGGGG'), undefined);
  const customColors = [
    ['#FF0000', 'red'], ['#808080', 'gray'], ['#00FF00', 'green'],
    ['#0000FF', 'blue'], ['#FFA500', 'orange'], ['#800080', 'violet'],
  ];
  for (const [hex, label] of customColors) {
    assert.equal(mapHexToPsdLayerColor(hex), label, hex);
  }
});

test('PSD binary preserves label colors on groups, raster layers and adjustments', async () => {
  const adjustment = {
    kind: 'hsl', params: { hue: 24, saturation: -18, lightness: 9, colorize: false },
  } as const;
  const layers = [
    kraLayer('Folder', { layerType: 'group', meta: { paletteColor: '#2DD4BF' } }),
    kraLayer('Paint', { parentId: 'Folder', meta: { paletteColor: '#818CF8' } }),
    kraLayer('Hue and Saturation', {
      parentId: 'Folder', layerType: 'adjustment', sortOrder: 20,
      meta: { adjustment, paletteColor: '#E879F9' },
    }),
    kraLayer('Unlabeled', { sortOrder: 20 }),
  ];
  const { uint8 } = await exportPhotoshopPsdFromTiles({
    layers, width: 64, height: 64, bgColor: 'transparent', options: { skipComposite: true },
    readLayerCropped: async (id) => id === 'Paint' || id === 'Unlabeled'
      ? onePixelCrop(2, 2, [35, 100, 210, 255])
      : null,
  });
  const parsed = readPsd(uint8, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
  assert.equal(parsed.children?.length, 2);
  const folder = parsed.children?.find(({ name }) => name === 'Folder');
  const unlabeled = parsed.children?.find(({ name }) => name === 'Unlabeled');
  assert.ok(folder && unlabeled);
  assert.equal(folder.layerColor, 'seafoam');
  assert.equal(folder.children?.length, 2);
  assert.equal(folder.children?.find(({ name }) => name === 'Paint')?.layerColor, 'indigo');
  const hsl = folder.children?.find(({ name }) => name === 'Hue and Saturation');
  assert.ok(hsl);
  assert.equal(hsl.layerColor, 'fuchsia');
  assert.equal(hsl.adjustment?.type, 'hue/saturation');
  assert.equal(unlabeled.layerColor, undefined);

  const project = await unpackPsdProject(uint8, 'Label colors.psd');
  assert.equal(project.layers.length, 4);
  const byName = new Map(project.layers.map((layer) => [layer.name, layer]));
  const importedFolder = byName.get('Folder');
  assert.ok(importedFolder);
  const expectedLayers = [
    ['Folder', null, 'group', '#2DD4BF'],
    ['Hue and Saturation', importedFolder.id, 'adjustment', '#E879F9'],
    ['Paint', importedFolder.id, 'raster', '#818CF8'],
    ['Unlabeled', null, 'raster', undefined],
  ] as const;
  for (const [name, parentId, type, color] of expectedLayers) {
    const layer = byName.get(name);
    assert.ok(layer, name);
    assert.deepEqual([layer.parentId, layer.layerType, layer.meta?.paletteColor], [parentId, type, color], name);
  }
  assert.deepEqual(byName.get('Hue and Saturation')?.meta?.adjustment, adjustment);
});

test('KRA color labels 1 through 8 map to canonical hex and back', () => {
  const palette = [
    '#38BDF8', '#4ADE80', '#FACC15', '#FB923C', '#B45309', '#EF4444', '#C084FC', '#9CA3AF',
  ];
  for (const [index, hex] of palette.entries()) {
    const label = index + 1;
    const mappedHex = mapKraColorLabelToHex(label);
    assert.equal(mappedHex, hex, String(label));
    assert.equal(mapKraColorLabelToHex(String(label)), hex);
    assert.equal(mapHexToKraColorLabel(mappedHex), label, hex);
  }
  for (const invalid of [0, '0', -1, 9, '9', 1.5, '1.5', 'invalid', '', null, undefined]) {
    assert.equal(mapKraColorLabelToHex(invalid), null, String(invalid));
  }
  for (const invalid of ['0', 'none', '#GGGGGG', '', null, undefined]) {
    assert.equal(mapHexToKraColorLabel(invalid), 0, String(invalid));
  }
  for (const gray of ['#808080', '#000000', '#FFFFFF']) {
    assert.equal(mapHexToKraColorLabel(gray), 8, gray);
  }
});

test('KRA keyframe XML reads content only, decodes entities and keeps the last frame at each time', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<keyframes xmlns="http://www.calligra.org/DTD/krita">
  <keyframe time="0" frame="outside-channel"/>
  <channel name="content">
    <keyframe time="7" color-label="0"/>
    <keyframe time="4" frame="superseded" color-label="2"/>
    <!-- <keyframe time="2" frame="comment" color-label="8"/> -->
    <keyframe time="1" frame="early" color-label="1"/>
    <keyframe time="4" frame="A &amp; B &lt; &quot;C&quot;" color-label="3" lumina-note="原畫 &amp; &lt; &quot;1&quot;"/>
  </channel>
  <channel name="opacity">
    <keyframe time="4" frame="opacity" color-label="7"/>
    <keyframe time="6" frame="other-time" color-label="7"/>
  </channel>
  <channel name="transform">
    <keyframe time="3" frame="transform"/>
  </channel>
</keyframes>`;
  assert.deepEqual(parseKraKeyframesXml(xml), [
    { time: 1, frame: 'early', colorLabel: 1, colorHex: '#38BDF8' },
    { time: 4, frame: 'A & B < "C"', colorLabel: 3, colorHex: '#FACC15', note: '原畫 & < "1"' },
    { time: 7, frame: '', colorLabel: 0, colorHex: null },
  ]);
});

test('KRA round-trips labeled nested animation tracks, held cels and flattened group pixels', async (t) => {
  installKraXmlParser(t);
  const animation = { fps: 12, length: 10 };
  const cel1 = kraLayer('cel1', {
    parentId: 'Hero',
    meta: { cel: { gapBefore: 1, hold: 3, mark: 'key', note: '原畫 A & 1' }, paletteColor: '#EF4444' },
  });
  const layers = [
    kraLayer('Scene Folder', { layerType: 'group', meta: { paletteColor: '#C084FC' } }),
    kraLayer('BG', { parentId: 'Scene Folder', meta: { paletteColor: '#9CA3AF' } }),
    kraLayer('FX', {
      parentId: 'Scene Folder', layerType: 'group', sortOrder: 20,
      meta: { animation, paletteColor: '#FB923C' },
    }),
    kraLayer('Spark', { parentId: 'FX', meta: { cel: { hold: 4 } } }),
    kraLayer('Hero', { layerType: 'group', sortOrder: 20, meta: { animation, paletteColor: '#38BDF8' } }),
    cel1,
    kraLayer('celBlank', {
      parentId: 'Hero', layerType: 'group', sortOrder: 20,
      meta: { cel: { ref: '', hold: 2 }, paletteColor: '#9CA3AF' },
    }),
    kraLayer('celGroup', {
      parentId: 'Hero', layerType: 'group', sortOrder: 30,
      meta: { cel: { hold: 2, mark: 'inbetween', clipBreak: true }, paletteColor: '#4ADE80' },
    }),
    kraLayer('Green ink', { parentId: 'celGroup' }),
    kraLayer('Blue ink', { parentId: 'celGroup', sortOrder: 20 }),
    kraLayer('celRef', {
      parentId: 'Hero', layerType: 'group', sortOrder: 40,
      meta: { cel: { ref: cel1.id, hold: 2 }, paletteColor: '#FACC15' },
    }),
  ];
  const crops = new Map([
    ['BG', onePixelCrop(0, 0, [120, 120, 120, 255])],
    ['Spark', onePixelCrop(4, 4, [255, 160, 0, 255])],
    [cel1.id, onePixelCrop(2, 2, [255, 0, 0, 255])],
    ['Green ink', onePixelCrop(1, 1, [0, 255, 0, 255])],
    ['Blue ink', onePixelCrop(3, 3, [0, 0, 255, 255])],
  ]);
  const blob = await ExportEngine.exportKritaFromTiles({
    layers, width: 64, height: 64, bgColor: null, title: 'Labeled timeline', dpi: 72,
    readLayerCropped: async (id) => crops.get(id) ?? null,
  });
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const mainDocEntry = zip.file('maindoc.xml');
  assert.ok(mainDocEntry);
  const mainDoc = await mainDocEntry.async('string');
  const image = new DOMParser().parseFromString(mainDoc, 'application/xml').querySelector('IMAGE');
  assert.ok(image);
  const imageName = image.getAttribute('name');
  assert.ok(imageName);
  const child = (node: Element, tag: string) => Array.from(node.children).find((element) => element.tagName === tag);
  const timeline = child(image, 'animation');
  assert.ok(timeline);
  const range = child(timeline, 'range');
  assert.equal(child(timeline, 'framerate')?.getAttribute('value'), '12');
  assert.equal(range?.getAttribute('from'), '0');
  assert.equal(range?.getAttribute('to'), '9');

  const findXmlLayer = (parent: Element, name: string) => {
    const children = child(parent, 'layers');
    assert.ok(children);
    const layer = Array.from(children.children).find((element) => element.getAttribute('name') === name);
    assert.ok(layer, name);
    return layer;
  };
  const sceneXml = findXmlLayer(image, 'Scene Folder');
  const heroXml = findXmlLayer(image, 'Hero');
  const fxXml = findXmlLayer(sceneXml, 'FX');
  assert.equal(sceneXml.getAttribute('nodetype'), 'grouplayer');
  assert.equal(sceneXml.getAttribute('colorlabel'), '7');
  assert.equal(findXmlLayer(sceneXml, 'BG').getAttribute('colorlabel'), '8');
  assert.equal(heroXml.getAttribute('colorlabel'), '1');
  assert.equal(fxXml.getAttribute('colorlabel'), '4');

  const readTrack = async (layer: Element) => {
    const name = layer.getAttribute('name');
    assert.equal(layer.getAttribute('nodetype'), 'paintlayer', String(name));
    assert.equal(layer.getAttribute('intimeline'), '1', String(name));
    const keyframesPath = layer.getAttribute('keyframes');
    assert.ok(keyframesPath?.endsWith('.keyframes.xml'), String(name));
    const entry = zip.file(`${imageName}/layers/${keyframesPath}`);
    assert.ok(entry, String(name));
    const frames = parseKraKeyframesXml(await entry.async('string'));
    for (const { frame } of frames) {
      assert.ok(frame && zip.file(`${imageName}/layers/${frame}`), `${name} frame ${frame}`);
    }
    return frames;
  };
  const [heroFrames, fxFrames] = await Promise.all([readTrack(heroXml), readTrack(fxXml)]);
  assert.deepEqual(heroFrames.map(({ time, colorLabel, explicitBlank }) => [time, colorLabel, explicitBlank]), [
    [1, 6, false], [4, 8, true], [6, 2, false], [8, 3, false],
  ]);
  assert.equal(heroFrames[3].frame, heroFrames[0].frame);
  assert.notEqual(heroFrames[2].frame, heroFrames[0].frame);
  assert.deepEqual(fxFrames.map(({ time, explicitBlank, trackEndSentinel }) => [time, explicitBlank, trackEndSentinel]), [
    [0, false, undefined], [4, true, true],
  ]);

  const project = await unpackKraProject(blob, 'Labeled timeline.kra');
  assert.equal(project.layers.length, 9);
  const byName = new Map(project.layers.map((layer) => [layer.name, layer]));
  const scene = byName.get('Scene Folder');
  const bg = byName.get('BG');
  const hero = byName.get('Hero');
  const fx = byName.get('FX');
  assert.ok(scene && bg && hero && fx);
  assert.deepEqual([scene.parentId, scene.layerType, scene.meta?.paletteColor], [null, 'group', '#C084FC']);
  assert.equal(scene.meta?.animation, undefined);
  assert.deepEqual([bg.parentId, bg.layerType, bg.meta?.paletteColor], [scene.id, 'raster', '#9CA3AF']);
  assert.deepEqual([hero.parentId, hero.layerType, hero.meta?.paletteColor], [null, 'group', '#38BDF8']);
  assert.deepEqual([fx.parentId, fx.layerType, fx.meta?.paletteColor], [scene.id, 'group', '#FB923C']);
  assert.deepEqual(hero.meta?.animation, { fps: 12, length: 10 });
  assert.deepEqual(fx.meta?.animation, { fps: 12, length: 10 });

  const heroEntries = celEntriesOf(project.layers, hero.id);
  assert.deepEqual(heroEntries.map(({ label, gapBefore, hold, blank, isGroup }) => [label, gapBefore, hold, blank, isGroup]), [
    ['cel1', 1, 3, undefined, false],
    ['celBlank', undefined, 2, true, true],
    ['celGroup', undefined, 2, undefined, false],
    ['celRef', undefined, 2, undefined, true],
  ]);
  const [first, blank, group, repeat] = heroEntries;
  assert.deepEqual([first.ref, blank.ref, group.ref, repeat.ref], [undefined, '', undefined, first.id]);
  assert.equal(first.mark, 'key');
  assert.equal(first.note, '原畫 A & 1');
  assert.equal(group.mark, 'inbetween');
  assert.equal(group.clipBreak, true);
  const byId = new Map(project.layers.map((layer) => [layer.id, layer]));
  assert.deepEqual(heroEntries.map(({ id }) => byId.get(id)?.meta?.paletteColor), ['#EF4444', '#9CA3AF', '#4ADE80', '#FACC15']);
  const fxEntries = celEntriesOf(project.layers, fx.id);
  assert.deepEqual(fxEntries.map(({ label, hold, blank, ref }) => [label, hold, blank, ref]), [['Spark', 4, undefined, undefined]]);

  const providers = project.layerTileProviders;
  assert.ok(providers?.[first.id] && providers[group.id]);
  assert.equal(providers[blank.id], undefined);
  assert.equal(providers[repeat.id], undefined);
  const [firstTiles, groupTiles] = await Promise.all([providers[first.id](), providers[group.id]()]);
  assert.deepEqual(firstTiles.map(({ col, row }) => [col, row]), [[0, 0]]);
  assert.deepEqual(groupTiles.map(({ col, row }) => [col, row]), [[0, 0]]);
  assert.deepEqual(tilePixel(firstTiles[0], 2, 2), [255, 0, 0, 255]);
  assert.deepEqual(tilePixel(groupTiles[0], 1, 1), [0, 255, 0, 255]);
  assert.deepEqual(tilePixel(groupTiles[0], 3, 3), [0, 0, 255, 255]);
  assert.deepEqual(tilePixel(groupTiles[0], 2, 2), [0, 0, 0, 0]);
});

test('native Krita 5 animation imports labeled frames, empty tiles and repeated frame files', async (t) => {
  installKraXmlParser(t);
  const zip = new JSZip();
  zip.file('mimetype', 'application/x-krita', { compression: 'STORE' });
  zip.file('maindoc.xml', `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE DOC PUBLIC '-//KDE//DTD krita 2.0//EN' 'http://www.calligra.org/DTD/krita-2.0.dtd'>
<DOC xmlns="http://www.calligra.org/DTD/krita" syntaxVersion="2.0" editor="Krita" kritaVersion="5.2.2">
  <IMAGE name="Image" mime="application/x-kra" width="64" height="64" x-res="72" y-res="72" colorspacename="RGBA">
    <layers>
      <layer name="Native Track" nodetype="paintlayer" filename="layer1" x="0" y="0" opacity="255" visible="1" colorlabel="6" keyframes="layer1.keyframes.xml" intimeline="1"/>
    </layers>
    <animation><framerate type="value" value="24"/><range type="timerange" from="0" to="7"/><currentTime type="value" value="0"/></animation>
  </IMAGE>
</DOC>`);
  zip.file('Image/layers/layer1.keyframes.xml', `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE keyframes-info>
<keyframes xmlns="http://www.calligra.org/DTD/krita">
  <channel name="content">
    <keyframe time="1" frame="layer1" color-label="1"/>
    <keyframe time="3" frame="layer1.f1" color-label="2"/>
    <keyframe time="5" frame="layer1" color-label="3"/>
    <keyframe time="7" frame="" color-label="0"/>
  </channel>
</keyframes>`);
  const tileInput = { width: 64, height: 64, pixelSize: 4, defaultPixel: new Uint8Array(4) } as const;
  const rgba = [35, 90, 210, 255];
  zip.file('Image/layers/layer1', encodeKraTileStream({ ...tileInput, cropped: onePixelCrop(2, 2, rgba) }));
  const emptyTiles = encodeKraTileStream({ ...tileInput, cropped: null });
  assert.match(new TextDecoder().decode(emptyTiles), /\nDATA 0\n$/);
  zip.file('Image/layers/layer1.f1', emptyTiles);
  for (const filename of ['layer1', 'layer1.f1']) {
    zip.file(`Image/layers/${filename}.defaultpixel`, tileInput.defaultPixel);
  }

  const project = await unpackKraProject(await zip.generateAsync({ type: 'uint8array' }), 'Native animation.kra');
  assert.equal(project.layers.length, 5);
  const track = project.layers.find(({ name }) => name === 'Native Track');
  assert.ok(track);
  assert.deepEqual([track.parentId, track.layerType, track.meta?.paletteColor], [null, 'group', '#EF4444']);
  assert.deepEqual(track.meta?.animation, { fps: 24, length: 8 });

  const entries = celEntriesOf(project.layers, track.id);
  const [first, empty, repeat, missing] = entries;
  assert.ok(first && empty && repeat && missing);
  assert.deepEqual(entries.map(({ gapBefore, hold, blank, ref, isGroup }) => [gapBefore, hold, blank, ref, isGroup]), [
    [1, 2, undefined, undefined, false],
    [undefined, 2, true, '', true],
    [undefined, 2, undefined, first.id, true],
    [undefined, 1, true, '', true],
  ]);
  const byId = new Map(project.layers.map((layer) => [layer.id, layer]));
  assert.deepEqual(entries.map(({ id }) => byId.get(id)?.meta?.paletteColor), ['#38BDF8', '#4ADE80', '#FACC15', undefined]);
  const providers = project.layerTileProviders;
  assert.ok(providers?.[first.id]);
  assert.deepEqual(Object.keys(providers), [first.id]);
  const tiles = await providers[first.id]();
  assert.deepEqual(tiles.map(({ col, row }) => [col, row]), [[0, 0]]);
  assert.deepEqual(tilePixel(tiles[0], 2, 2), rgba);
  assert.deepEqual(tilePixel(tiles[0], 1, 1), [0, 0, 0, 0]);
});
