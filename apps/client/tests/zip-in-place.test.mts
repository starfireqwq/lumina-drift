import assert from 'node:assert/strict';
import { randomFillSync } from 'node:crypto';
import { test } from 'node:test';
import JSZip from 'jszip';
import { ZipInPlace, ZipSafetyError, zipText, type ZipSafetyErrorCode } from '../src/engine/zipSafeGuard.ts';

const isZipError = (code: ZipSafetyErrorCode) => (error: unknown) => error instanceof ZipSafetyError && error.code === code;
const noise = (length: number) => randomFillSync(new Uint8Array(length));
const text = '圖層 😀 '.repeat(5000);

const archive = async (streamFiles = false) => {
  const pixels = noise(300_000);
  const zip = new JSZip();
  zip.file('mimetype', 'application/x-lumina', { compression: 'STORE' });
  zip.file('tiles/layer_a.ltiles', pixels, { compression: 'STORE' });
  zip.file('packed.bin', pixels, { compression: 'DEFLATE' });
  zip.file('中文/名稱.json', zipText(text), { compression: 'DEFLATE' });
  zip.file('empty', '', { compression: 'STORE' });
  return { pixels, bytes: await zip.generateAsync({ type: 'uint8array', streamFiles }) };
};

for (const streamFiles of [false, true]) {
  test(`ZipInPlace reads every file as it was put in${streamFiles ? ' by a streaming writer' : ''}`, async () => {
    const { pixels, bytes } = await archive(streamFiles);
    const zip = new ZipInPlace(bytes);
    assert.deepEqual(zip.names.sort(), ['empty', 'mimetype', 'packed.bin', 'tiles/layer_a.ltiles', '中文/名稱.json'].sort());
    assert.equal(zip.has('中文/'), false);
    const stored = await zip.read('tiles/layer_a.ltiles');
    assert.equal(stored.buffer, bytes.buffer); // not a copy
    assert.deepEqual(Buffer.from(stored), Buffer.from(pixels));
    assert.deepEqual(Buffer.from(await zip.read('packed.bin')), Buffer.from(pixels));
    assert.equal(await zip.readString('中文/名稱.json'), text);
    assert.equal(await zip.readBase64('packed.bin'), Buffer.from(pixels).toString('base64'));
    assert.equal((await zip.read('empty')).length, 0);
    await assert.rejects(zip.read('missing'));
  });
}

test('ZipInPlace reads an archive that starts inside a larger buffer', async () => {
  const { pixels, bytes } = await archive();
  const larger = new Uint8Array(bytes.length + 64);
  larger.set(bytes, 32);
  const zip = new ZipInPlace(larger.subarray(32, 32 + bytes.length));
  assert.deepEqual(Buffer.from(await zip.read('tiles/layer_a.ltiles')), Buffer.from(pixels));
  assert.equal(await zip.readString('中文/名稱.json'), text);
});

test('ZipInPlace works in a browser that cannot inflate by itself', async () => {
  const { pixels, bytes } = await archive();
  const known = globalThis.DecompressionStream;
  try {
    (globalThis as { DecompressionStream?: unknown }).DecompressionStream = undefined;
    const zip = new ZipInPlace(bytes);
    assert.deepEqual(Buffer.from(await zip.read('packed.bin')), Buffer.from(pixels));
    assert.equal(await zip.readString('中文/名稱.json'), text);
  } finally {
    globalThis.DecompressionStream = known;
  }
});

test('ZipInPlace keeps the limits of the other reader', async () => {
  const { bytes } = await archive();
  assert.throws(() => new ZipInPlace(bytes, { maxEntries: 2 }), isZipError('ZIP_TOO_MANY_ENTRIES'));
  assert.throws(() => new ZipInPlace(bytes, { maxSingleFileBytes: 1000 }), isZipError('ZIP_FILE_TOO_LARGE'));
  assert.throws(() => new ZipInPlace(bytes, { maxTotalBytes: 400_000 }), isZipError('ZIP_TOTAL_TOO_LARGE'));
  const outside = new JSZip().file('../evil', 'x', { createFolders: false });
  const evil = await outside.generateAsync({ type: 'uint8array' });
  assert.throws(() => new ZipInPlace(evil), isZipError('ZIP_SLIP'));
});

test('ZipInPlace never gives out more or less than the directory promised, and reports damage', async () => {
  const zip = new JSZip().file('a.txt', 'a'.repeat(50_000), { compression: 'DEFLATE' });
  const good = await zip.generateAsync({ type: 'uint8array' });
  const central = good.findIndex((_, i) => good[i] === 0x50 && good[i + 1] === 0x4b && good[i + 2] === 1 && good[i + 3] === 2);
  for (const claimed of [100, 60_000]) {
    const lying = good.slice();
    new DataView(lying.buffer).setUint32(central + 24, claimed, true);
    await assert.rejects(async () => new ZipInPlace(lying).read('a.txt'));
  }
  const damaged = good.slice();
  damaged.fill(0xff, 40, 60);
  await assert.rejects(async () => new ZipInPlace(damaged).read('a.txt'));
  await assert.rejects(async () => new ZipInPlace(good.subarray(0, good.length - 40)).read('a.txt'));
  await assert.rejects(async () => new ZipInPlace(noise(5000)).read('a.txt'));
});

test('zipText keeps an emoji that lies on a 16,384 character boundary', async () => {
  const name = `${'x'.repeat(16_383)}😀尾`;
  const zip = new JSZip().file('project.json', zipText(name), { compression: 'DEFLATE' });
  assert.equal(await new ZipInPlace(await zip.generateAsync({ type: 'uint8array' })).readString('project.json'), name);
});
