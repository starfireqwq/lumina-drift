import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import {
  BRUSH_ASSET_PREFIX,
  brushAssetKey,
  brushAssetReferences,
  externalizeBrushAssets,
  resolveBrushAssets,
  readZipEntries,
  readBrushJson,
  BrushPackageManager,
} from '@atelier/shared';

function zip(files: Record<string, Uint8Array>): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const nameBytes = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

const grain = new Uint8Array(40_000).map((_, i) => (i * 7) % 251);
const archive = zip({
  'Brushset.plist': new TextEncoder().encode('<plist/>'),
  'a/Grain.png': grain,
  'a/QuickLook/Thumbnail.png': new Uint8Array(30_000).fill(9),
});

async function withDecompressionStream(value: unknown, run: () => Promise<void>) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'DecompressionStream');
  Object.defineProperty(globalThis, 'DecompressionStream', { value, configurable: true, writable: true });
  try {
    await run();
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'DecompressionStream', descriptor);
    else delete (globalThis as { DecompressionStream?: unknown }).DecompressionStream;
  }
}

test('readZipEntries only inflates the entries the brush import wants', async () => {
  const entries = await readZipEntries(archive, (name) => !name.includes('QuickLook'));
  assert.deepEqual(Array.from(entries.keys()).sort(), ['Brushset.plist', 'a/Grain.png']);
  assert.deepEqual(entries.get('a/Grain.png'), grain);
});

test('readZipEntries inflates without DecompressionStream (old Android WebViews)', async () => {
  await withDecompressionStream(undefined, async () => {
    const entries = await readZipEntries(archive);
    assert.deepEqual(entries.get('a/Grain.png'), grain);
    assert.equal(entries.get('a/QuickLook/Thumbnail.png')?.length, 30_000);
  });
});

test('readZipEntries inflates when DecompressionStream lacks deflate-raw', async () => {
  class OldDecompressionStream {
    constructor(format: string) {
      if (format === 'deflate-raw') throw new TypeError('Unsupported compression format');
    }
  }
  await withDecompressionStream(OldDecompressionStream, async () => {
    const entries = await readZipEntries(archive, (name) => name.endsWith('Grain.png'));
    assert.deepEqual(entries.get('a/Grain.png'), grain);
  });
});

const texture = `data:image/png;base64,${'A'.repeat(5000)}`;
const tip = `data:image/png;base64,${'B'.repeat(3000)}`;
const smallTip = 'data:image/png;base64,AAAA';

function brush(id: string) {
  return {
    id,
    name: id,
    tipDataUrl: tip,
    textureDataUrl: texture,
    tipUrls: [tip, smallTip],
    properties: { size: 10, customTextureUrl: texture, tipUrls: [tip] },
  };
}

test('externalizeBrushAssets stores each shared image once', () => {
  const keyCache = new Map<string, string>();
  const first = externalizeBrushAssets(brush('a'), keyCache);
  const second = externalizeBrushAssets(brush('b'), keyCache);
  assert.deepEqual(first.keys.sort(), [brushAssetKey(texture), brushAssetKey(tip)].sort());
  assert.equal(first.assets.get(brushAssetKey(texture)), texture);
  assert.equal(first.record.textureDataUrl, BRUSH_ASSET_PREFIX + brushAssetKey(texture));
  assert.equal(first.record.properties.customTextureUrl, first.record.textureDataUrl);
  assert.deepEqual(first.record.tipUrls, [BRUSH_ASSET_PREFIX + brushAssetKey(tip), smallTip]);
  assert.equal(first.record.properties.size, 10);
  assert.equal(keyCache.size, 2);
  assert.deepEqual(second.keys.sort(), first.keys.sort());
  assert.ok(JSON.stringify(first.record).length < 400, 'records hold references, not images');
});

test('externalizeBrushAssets leaves brushes without large images untouched', () => {
  const plain = { id: 'p', name: 'p', tipDataUrl: smallTip, properties: { size: 3 } };
  const out = externalizeBrushAssets(plain);
  assert.equal(out.record, plain);
  assert.equal(out.keys.length, 0);
});

test('resolveBrushAssets restores the original brush and reports missing images', () => {
  const original = brush('a');
  const { record, assets } = externalizeBrushAssets(original);
  assert.deepEqual(brushAssetReferences(record).sort(), Array.from(assets.keys()).sort());
  const resolved = resolveBrushAssets(record, assets);
  assert.deepEqual(resolved.brush, original);
  assert.deepEqual(resolved.missing, []);
  assert.equal(resolved.inline, false);

  const partial = new Map(assets);
  partial.delete(brushAssetKey(tip));
  const broken = resolveBrushAssets(record, partial);
  assert.deepEqual(broken.missing, [brushAssetKey(tip)]);
  assert.equal(broken.brush.tipDataUrl, '');
  assert.equal(broken.brush.textureDataUrl, texture);
});

test('resolveBrushAssets flags records that still keep images inline', () => {
  const resolved = resolveBrushAssets(brush('old'), new Map());
  assert.equal(resolved.inline, true);
  assert.deepEqual(resolved.brush, brush('old'));
});

test('brushAssetKey separates images of the same length', () => {
  const other = `data:image/png;base64,${'A'.repeat(4999)}C`;
  assert.notEqual(brushAssetKey(texture), brushAssetKey(other));
  assert.equal(brushAssetKey(texture), brushAssetKey(`data:image/png;base64,${'A'.repeat(5000)}`));
});

function source(text: string) {
  const bytes = new TextEncoder().encode(text);
  const reads: number[] = [];
  return {
    reads,
    size: bytes.length,
    read: async (start: number, end: number) => {
      reads.push(end - start);
      return bytes.slice(start, end);
    },
  };
}

const legacyPack = {
  name: '好用',
  author: 'Lumina Drift',
  version: '1.0',
  brushes: [
    { ...brush('一號'), description: 'say "data:no" here \\ ok' },
    { ...brush('二號'), note: 'data:short' },
    brush('三號'),
  ],
};

test('readBrushJson matches JSON.parse for every chunk size, holding each image once', async () => {
  const text = JSON.stringify(legacyPack, null, 2);
  for (const chunk of [1, 2, 5, 6, 7, 64, 1000, 4096, text.length + 10]) {
    const parsed = await readBrushJson(source(text), chunk);
    assert.deepEqual(parsed, legacyPack, `chunk ${chunk}`);
  }
});

test('readBrushJson reads in chunks instead of the whole file', async () => {
  const text = JSON.stringify(legacyPack);
  const src = source(text);
  await readBrushJson(src, 1024);
  assert.ok(src.reads.length > 5);
  assert.ok(src.reads.every((n) => n <= 1024));
});

test('readBrushJson falls back to a full parse when an image string has escapes', async () => {
  const odd = { name: 'x', properties: { size: 1 }, tipDataUrl: `data:image/png;base64,${'Q'.repeat(3000)}\\/x` };
  assert.deepEqual(await readBrushJson(source(JSON.stringify(odd)), 512), odd);
});

test('exported packs store each image once and read back to the same brushes', async () => {
  const pack = { name: 'p', author: 'a', version: '1', createdAt: 0, brushes: legacyPack.brushes as never[] };
  const json = BrushPackageManager.exportPackToJson(pack);
  assert.equal(json.split(texture).length - 1, 1, 'texture written once');
  assert.equal(json.split(tip).length - 1, 1, 'tip written once');
  assert.deepEqual(BrushPackageManager.brushesFromJson(JSON.parse(json))?.map((b) => b.name), ['一號', '二號', '三號']);
  const streamed = BrushPackageManager.brushesFromJson(await readBrushJson(source(json), 333));
  const plain = BrushPackageManager.brushesFromJson(JSON.parse(JSON.stringify(legacyPack)));
  assert.deepEqual(streamed, plain);
  const viaBuffer = await BrushPackageManager.parseBrushFile(new TextEncoder().encode(json), 'p.asbrushpack');
  assert.deepEqual(viaBuffer, plain);
});

test('parseBrushBlob reads .asbrushpack files from a Blob', async () => {
  const json = BrushPackageManager.exportPackToJson({ name: 'p', author: 'a', version: '1', createdAt: 0, brushes: legacyPack.brushes as never[] });
  const brushes = await BrushPackageManager.parseBrushBlob(new Blob([json]), 'p.asbrushpack');
  assert.equal(brushes.length, 3);
  assert.equal(brushes[2].textureDataUrl, texture);
  assert.equal((brushes[2].properties as { customTextureUrl?: string }).customTextureUrl, texture);
});
test('readZipEntries reads a file source piece by piece', async () => {
  // An incompressible thumbnail first, so the skipped entry lies outside the directory tail.
  const noise = new Uint8Array(300_000).map(() => Math.floor(Math.random() * 256));
  const big = zip({ 'a/QuickLook/Thumbnail.png': noise, 'a/Grain.png': grain });
  let bytesRead = 0;
  const src = {
    size: big.byteLength,
    read: async (start: number, end: number) => {
      bytesRead += end - start;
      return big.slice(start, end);
    },
  };
  const entries = await readZipEntries(src, (name) => name.endsWith('Grain.png'));
  assert.deepEqual(entries.get('a/Grain.png'), grain);
  assert.equal(entries.size, 1);
  assert.ok(bytesRead < big.byteLength / 2, `read ${bytesRead} of ${big.byteLength} bytes`);
});