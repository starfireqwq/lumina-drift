import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync, inflateSync } from 'node:zlib';
import { tileToRgba } from '@atelier/shared';
import { initializeCanvas, writePsd, type Layer } from 'ag-psd';

initializeCanvas(
  () => { throw new Error('PSD tile tests must not create a canvas'); },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) as ImageData,
);
import JSZip from 'jszip';
import {
  BLANK_CEL_NAME, buildXSheetRows, celEntriesOf, type AnimationTrack, type CelEntry,
} from '../src/engine/AnimationEngine.ts';
import { crc32 } from '../src/engine/color/iccEmbed.ts';
import {
  XDTS_MAGIC_HEADER, XDTS_SYMBOL_HYPHEN, XDTS_SYMBOL_NULL_CELL, XDTS_SYMBOL_TICK_1,
  XDTS_SYMBOL_TICK_2, XDTS_VERSION, buildXdtsDocument, exportTracksToXdts, importXdtsWithAssets,
  isXdtsText, isXdtsZipArchive, matchCelNameCandidate, normalizeXdtsCelLabel, parseXdts,
  serializeXdts, unpackXdtsArchiveZip, type XdtsFrame,
} from '../src/engine/xdtsCodec.ts';

function cel(id: string, label: string, hold = 1, opts?: Partial<CelEntry>): CelEntry {
  return { id, label, hold, ownerId: null, isGroup: false, ...opts };
}

function track(name: string, entries: CelEntry[]): AnimationTrack {
  return { folderId: name, name, ownerId: null, shared: false, entries };
}

function exposed(frame: number, values: string[], options?: string[]): XdtsFrame {
  return { frame, data: [{ id: 0, values, ...(options ? { options } : {}) }] };
}

function psdPixel(name: string, layerColor?: Layer['layerColor']): Layer {
  return {
    name,
    ...(layerColor ? { layerColor } : {}),
    left: 0, top: 0, right: 1, bottom: 1,
    imageData: { width: 1, height: 1, data: Uint8ClampedArray.of(50, 100, 150, 255) },
  };
}

function psdBytes(children: Layer[]): ArrayBuffer {
  return writePsd({ width: 80, height: 72, children }, { noBackground: true });
}

function pngFixture(width: number, height: number): Buffer {
  function chunk(type: string, body: Buffer): Buffer {
    const bytes = Buffer.alloc(12 + body.length);
    bytes.writeUInt32BE(body.length, 0);
    bytes.write(type, 4, 'ascii');
    body.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes, 4, 8 + body.length), 8 + body.length);
    return bytes;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6], 8);
  const pixels = Buffer.alloc((width * 4 + 1) * height);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('XDTS round-trips multiple tracks with holds, gaps, repeat labels, blanks and key marks', () => {
  const first = cel('one', '1', 2, { gapBefore: 2, mark: 'key' });
  const repeat = cel('one-ref', '↻ 1', 2, { ref: first.id, isGroup: true });
  const tracks = [
    track(' A ', [
      first,
      cel('two', '2', 1, { gapBefore: 1 }),
      cel('blank', BLANK_CEL_NAME, 2, { blank: true, ref: '' }),
      repeat,
    ]),
    track('', [
      cel('start-blank', BLANK_CEL_NAME, 1, { blank: true, ref: '' }),
      cel('b', 'B', 11),
      cel('out-of-range', 'late', 1, { gapBefore: 3 }),
    ]),
  ];
  const opts = { name: 'Cut 12', cut: '12', scene: '3' };
  const doc = buildXdtsDocument(tracks, 12, opts);
  assert.deepEqual(doc.timeTables[0].timeTableHeaders[0].names, ['A', 'Track 2']);
  assert.deepEqual(doc.timeTables[0].fields[0].tracks[0].frames.at(-1), exposed(10, [XDTS_SYMBOL_NULL_CELL]));
  assert.deepEqual(doc.timeTables[0].fields[0].tracks[1].frames, [exposed(1, ['B'])]);
  assert.equal(normalizeXdtsCelLabel(repeat), '1');
  assert.equal(normalizeXdtsCelLabel({ ...repeat, label: '↻ old label' }, new Map([[first.id, first]])), '1');

  const text = exportTracksToXdts(tracks, 12, opts);
  assert.equal(text, serializeXdts(doc));
  assert.ok(isXdtsText(text));
  assert.deepEqual(parseXdts(text), {
    version: XDTS_VERSION, name: 'Cut 12', duration: 12, header: { cut: '12', scene: '3' },
    warnings: [],
    tracks: [
      { trackNo: 0, name: 'A', segments: [
        { startFrame: 2, hold: 2, celName: '1', mark: 'key' },
        { startFrame: 4, hold: 1, celName: null },
        { startFrame: 5, hold: 1, celName: '2' },
        { startFrame: 6, hold: 2, celName: null },
        { startFrame: 8, hold: 2, celName: '1' },
      ] },
      { trackNo: 1, name: 'Track 2', segments: [{ startFrame: 1, hold: 11, celName: 'B' }] },
    ],
  });
  const custom = exportTracksToXdts(tracks, 12, {
    resolveCelLabel: (animationTrack, entry) => `${animationTrack.name.trim()}-${normalizeXdtsCelLabel(entry)}`,
  });
  assert.equal(parseXdts(custom).tracks[0].segments[0].celName, 'A-1');
});

test('parses a BOM/CRLF XDTS exchange fixture with continuation, blank and non-cell data', () => {
  const json = JSON.stringify({ version: 5, header: { scene: '4', cut: '20' }, timeTables: [{
    duration: 11,
    timeTableHeaders: [{ fieldId: 0, names: ['A', 'B'] }, { fieldId: 3, names: ['Notes'] }],
    fields: [
      { fieldId: 0, tracks: [{ trackNo: 0, frames: [
        exposed(1, ['a']),
        exposed(2, [XDTS_SYMBOL_TICK_1]),
        exposed(3, [XDTS_SYMBOL_TICK_2]),
        exposed(4, [XDTS_SYMBOL_HYPHEN]),
        exposed(5, [XDTS_SYMBOL_NULL_CELL]),
        exposed(6, []),
        exposed(7, ['b'], ['OPTION_KEYFRAME']),
        exposed(9, ['']),
      ] }] },
      { fieldId: 3, tracks: [{ trackNo: 0, frames: [exposed(0, ['note'])] }] },
    ],
  }] });
  const text = `\uFEFF  \r\n  ${XDTS_MAGIC_HEADER}\r\n\r\n${json}\r\n`;
  const data = new TextEncoder().encode(text);
  assert.ok(isXdtsText(text));
  assert.ok(isXdtsText(json));
  const timeline = parseXdts(data);
  assert.equal(timeline.name, '20');
  assert.deepEqual(timeline.header, { scene: '4', cut: '20' });
  assert.deepEqual(timeline.tracks, [
    { trackNo: 0, name: 'A', segments: [
      { startFrame: 1, hold: 4, celName: 'a' },
      { startFrame: 5, hold: 2, celName: null },
      { startFrame: 7, hold: 2, celName: 'b', mark: 'key' },
    ] },
    { trackNo: 1, name: 'B', segments: [] },
  ]);
  assert.deepEqual(timeline.warnings, ['Skipped XDTS fieldId 3.']);
});

test('ranks exact, case-folded, extensionless, track-prefixed and zero-padded names', () => {
  const scores = ['2a', '2A', '2A.PNG', 'A_2a.png', 'A-002a.png', 'AB_2a.png']
    .map(candidate => matchCelNameCandidate('2a', candidate, 'A'));
  assert.ok(scores.slice(0, -1).every((score, index) => score > scores[index + 1]));
  assert.equal(scores.at(-1), 0);
  assert.equal(matchCelNameCandidate('2a', 'A 2a.PNG', 'a'), scores[3]);
  assert.equal(matchCelNameCandidate('0001', '1'), scores[4]);
  assert.equal(matchCelNameCandidate('2.1', '2.1.png'), scores[2]);
  assert.equal(matchCelNameCandidate('2a', 'A_2a.png', 'B'), 0);
});

test('moves PSD cel subtrees and deferred pixels into the reconstructed tracks', async () => {
  const original = [
    track('A', [
      cel('a1', '1', 2, { gapBefore: 1, mark: 'key' }),
      cel('blank', BLANK_CEL_NAME, 1, { ref: '', blank: true }),
      cel('a1-ref', '1', 2, { ref: 'a1' }),
      cel('a2', '2'),
    ]),
    track('B', [cel('bx', 'x', 2)]),
  ];
  const { project, summary } = await importXdtsWithAssets({
    xdts: exportTracksToXdts(original, 8),
    fps: 12,
    psdFiles: [{ name: 'cels.psd', data: psdBytes([
      psdPixel('Background', 'green'),
      { name: 'a', children: [
        { name: 'A_0001', layerColor: 'blue', children: [psdPixel('Ink')] },
        psdPixel('0002'),
        psdPixel('Notes', 'yellow'),
      ] },
      { name: 'B', children: [psdPixel('x')] },
    ]) }],
  });
  assert.deepEqual(summary, { trackCount: 2, duration: 8, matchedCels: 3, missingCels: [], unmatchedAssets: [], warnings: [] });
  assert.equal(project.xdtsImportSummary, summary);

  const background = project.layers.find(layer => layer.name === 'Background');
  const folders = project.layers.filter(layer => layer.meta?.animation);
  assert.ok(background);
  assert.deepEqual(folders.map(folder => folder.name), ['A', 'B']);
  assert.ok(background.sortOrder < folders[0].sortOrder);
  assert.equal(background.meta?.paletteColor, '#4ADE80');
  assert.equal(typeof project.layerTileProviders?.[background.id], 'function');
  assert.deepEqual(folders[0].meta?.animation, { fps: 12, length: 8 });
  const notes = project.layers.find(layer => layer.name === 'Notes');
  assert.equal(notes?.meta?.paletteColor, '#FACC15');
  const residualGroup = project.layers.find(layer => layer.id === notes?.parentId);
  assert.equal(residualGroup?.name, 'a');
  assert.ok(residualGroup && residualGroup.sortOrder < folders[0].sortOrder);

  const imported = folders.map(folder => ({
    ...track(folder.name, celEntriesOf(project.layers, folder.id)),
    folderId: folder.id,
  }));
  const [first, blank, ref] = imported[0].entries;
  const groupCel = project.layers.find(layer => layer.id === first.id);
  assert.equal(groupCel?.layerType, 'group');
  assert.equal(groupCel?.meta?.paletteColor, '#38BDF8');
  assert.equal(ref.ref, first.id);
  assert.equal(blank.ref, '');
  const ink = project.layers.find(layer => layer.parentId === first.id && layer.name === 'Ink');
  assert.ok(ink);
  const inkProvider = project.layerTileProviders?.[ink.id];
  assert.ok(inkProvider);
  const [tile] = await inkProvider();
  assert.deepEqual([...tileToRgba(tile).subarray(0, 4)], [50, 100, 150, 255]);
  const rows = (tracks: AnimationTrack[]) => buildXSheetRows(tracks, 8, 12).map(row =>
    row.cells.map(({ kind, label, mark, hold, isRef }) => ({ kind, label, mark, hold, isRef })));
  assert.deepEqual(rows(imported), rows(original));
});

test('routes a flat PSD per track by filename and retains paper as an ordinary layer', async () => {
  const { project, summary } = await importXdtsWithAssets({
    xdts: exportTracksToXdts([track('A', [cel('a', '1'), cel('paper', 'Paper')]), track('B', [cel('b', '1')])], 2),
    psdFiles: [
      { name: 'cels/b.PSD', data: psdBytes([psdPixel('1', 'blue')]) },
      { name: 'A.psd', data: psdBytes([psdPixel('1', 'red'), psdPixel('Paper', 'gray')]) },
    ],
  });
  assert.equal(summary.matchedCels, 2);
  assert.deepEqual(summary.missingCels, ['A/Paper']);
  const folders = project.layers.filter(layer => layer.meta?.animation);
  assert.deepEqual(folders.map(folder =>
    project.layers.find(layer => layer.parentId === folder.id && layer.name === '1')?.meta?.paletteColor,
  ), ['#EF4444', '#38BDF8']);
  assert.equal(project.layers.find(layer => layer.parentId === null && layer.name === 'Paper')?.meta?.paletteColor, '#9CA3AF');
  assert.equal(new Set(project.layers.map(layer => layer.id)).size, project.layers.length);
});

test('imports PNG sequences by path and prefix, infers canvas size, and reports missing cels', async () => {
  const first = pngFixture(82, 73);
  const result = await importXdtsWithAssets({
    xdts: exportTracksToXdts([
      track('A', [cel('a1', '1'), cel('a2', '2'), cel('a3', '3')]),
      track('B', [cel('b1', '1'), cel('b2', '2')]),
    ], 4),
    imageFiles: [
      { name: '0001.png', relativePath: 'A/0001.png', data: first },
      { name: '0002.png', relativePath: 'A/0002.png', data: pngFixture(64, 72) },
      { name: 'B_1.png', relativePath: 'B/B_1.png', data: pngFixture(72, 70) },
      { name: 'B-002.png', data: pngFixture(60, 65) },
      { name: 'unused.png', relativePath: 'Other/unused.png', data: pngFixture(32, 32) },
    ],
  });
  const { project, summary } = result;
  assert.equal(project.meta.canvas.width, 82);
  assert.equal(project.meta.canvas.height, 73);
  assert.equal(summary.matchedCels, 4);
  assert.deepEqual(summary.missingCels, ['A/3']);
  assert.deepEqual(summary.unmatchedAssets, ['Other/unused.png']);
  const missing = project.layers.find(layer => layer.name === '3');
  assert.equal(missing?.layerType, 'raster');
  assert.ok(missing && !(missing.id in project.layerPngDataUrls));
  assert.equal(Object.keys(project.layerPngDataUrls).length, 4);
  assert.ok(Object.values(project.layerPngDataUrls).includes(`data:image/png;base64,${first.toString('base64')}`));
});

test('reads JPEG, all three WebP headers, BMP and TGA without a DOM', async () => {
  const jpeg = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0, 2, 0xff, 0xc2, 0, 11, 8, 0, 41, 0, 37, 1, 1, 0x11, 0, 0xff, 0xd9,
  ]);
  const riff = (tag: string, raw: Buffer) => {
    const file = Buffer.alloc(20 + raw.length + (raw.length % 2));
    file.write('RIFF');
    file.writeUInt32LE(file.length - 8, 4);
    file.write('WEBP' + tag, 8);
    file.writeUInt32LE(raw.length, 16);
    raw.copy(file, 20);
    return file;
  };
  const webpVp8 = riff('VP8 ', Buffer.from([0, 0, 0, 0x9d, 1, 0x2a, 40, 0, 42, 0]));
  const webpVp8l = riff('VP8L', Buffer.from([0x2f, 41, 0x80, 10, 0]));
  const webpVp8x = riff('VP8X', Buffer.from([0, 0, 0, 0, 44, 0, 0, 47, 0, 0]));
  const bmp = Buffer.alloc(54 + 4 * 2);
  bmp.write('BM');
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(1, 18);
  bmp.writeInt32LE(-2, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  const tga = Buffer.alloc(24);
  tga[2] = 2;
  tga.writeUInt16LE(2, 12);
  tga.writeUInt16LE(1, 14);
  tga[16] = 24;
  tga[17] = 0x30;
  tga.set([0, 0, 255, 255, 0, 0], 18);
  const xdts = exportTracksToXdts([track('A', [cel('target', '1')])], 1);
  const fixtures = [
    { name: '1.jpg', data: jpeg, width: 37, height: 41, mime: 'jpeg' },
    { name: '1.webp', data: webpVp8, width: 40, height: 42, mime: 'webp' },
    { name: '1.webp', data: webpVp8l, width: 42, height: 43, mime: 'webp' },
    { name: '1.webp', data: webpVp8x, width: 45, height: 48, mime: 'webp' },
    { name: '1.bmp', data: bmp, width: 1, height: 2, mime: 'bmp' },
    { name: '1.tga', data: tga, width: 2, height: 1, mime: 'png' },
  ];
  for (const { name, data, width, height, mime } of fixtures) {
    const { project, summary } = await importXdtsWithAssets({ xdts, imageFiles: [{ name, data }] });
    assert.equal(summary.matchedCels, 1, name);
    assert.equal(project.meta.canvas.width, width, name);
    assert.equal(project.meta.canvas.height, height, name);
    const [url] = Object.values(project.layerPngDataUrls);
    assert.ok(url?.startsWith(`data:image/${mime};base64,`), name);
    if (name.endsWith('.tga')) {
      const png = Buffer.from(url.split(',')[1], 'base64');
      const dataLength = png.readUInt32BE(33);
      assert.equal(png.toString('ascii', 37, 41), 'IDAT');
      assert.deepEqual(inflateSync(png.subarray(41, 41 + dataLength)), Buffer.from([0, 0, 0, 255, 255, 255, 0, 0, 255]));
    }
  }
});

test('unpacks XDTS ZIP assets while ignoring README and platform metadata files', async () => {
  const zip = new JSZip();
  zip.file('__MACOSX/scene.xdts', 'invalid');
  zip.file('__MACOSX/cels.psd', 'invalid');
  zip.file('readme-assets.png', 'invalid');
  zip.file('README.txt', 'example');
  zip.file('scene.xdts', exportTracksToXdts([track('A', [cel('a', '1', 2)])], 3));
  zip.file('cels.psd', psdBytes([psdPixel('0001'), psdPixel('Background')]));
  assert.ok(isXdtsZipArchive(zip));
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const { project, timeline, summary } = await unpackXdtsArchiveZip(bytes, 'scene.zip', { title: 'Shot 4', fps: 15 });
  assert.equal(project.meta.canvas.title, 'Shot 4');
  assert.equal(timeline.duration, 3);
  assert.deepEqual(summary, { trackCount: 1, duration: 3, matchedCels: 1, missingCels: [], unmatchedAssets: [], warnings: [] });
  assert.equal(project.xdtsImportSummary, summary);
  assert.deepEqual(project.layers.map(layer => layer.name), ['Background', '1', 'A']);
  assert.deepEqual(project.layers.at(-1)?.meta?.animation, { fps: 15, length: 3 });
});

test('rejects invalid documents and resolves selected tables, duplicate frames and empty tracks', () => {
  assert.equal(isXdtsText('{"timeTables":['), false);
  assert.throws(() => parseXdts('not a time sheet'), /XDTS JSON/);
  assert.throws(() => parseXdts('{"version":5,"timeTables":[]}'), /no time tables/);
  const first = buildXdtsDocument([], 3).timeTables[0];
  const second = {
    duration: 3,
    name: 'Selected',
    timeTableHeaders: [{ fieldId: 0, names: ['A', 'Empty'] }],
    fields: [{ fieldId: 0, tracks: [
      { trackNo: 0, frames: [
        exposed(2, ['last']), exposed(0, ['replaced']), exposed(-1, ['negative']),
        exposed(3, ['overrun']), exposed(0, ['kept']),
      ] },
      { trackNo: 3, frames: [exposed(4, ['out of bounds'])] },
    ] }],
  };
  const text = serializeXdts({ version: 5, timeTables: [first, second] });
  assert.deepEqual(parseXdts(text).tracks, []);
  assert.throws(() => parseXdts(text, { timeTableIndex: 2 }), /time table 2/);
  const data = new TextEncoder().encode(text);
  const timeline = parseXdts(data.buffer, { timeTableIndex: 1 });
  assert.equal(timeline.name, 'Selected');
  assert.deepEqual(timeline.tracks, [
    { name: 'A', trackNo: 0, segments: [
      { celName: 'kept', startFrame: 0, hold: 2 },
      { celName: 'last', startFrame: 2, hold: 1 },
    ] },
    { name: 'Empty', trackNo: 1, segments: [] },
    { name: 'Track 4', trackNo: 3, segments: [] },
  ]);
});

test('observes aborted imports and rejects ZIPs without an XDTS time sheet', async () => {
  const controller = new AbortController();
  controller.abort();
  const signal = controller.signal;
  await assert.rejects(importXdtsWithAssets({ xdts: 'invalid' }, signal), { name: 'AbortError' });
  await assert.rejects(unpackXdtsArchiveZip(new Uint8Array(), undefined, undefined, signal), { name: 'AbortError' });
  const zip = new JSZip();
  zip.file('notes.txt', XDTS_MAGIC_HEADER);
  assert.equal(isXdtsZipArchive(zip), false);
  await assert.rejects(unpackXdtsArchiveZip(await zip.generateAsync({ type: 'uint8array' })), /no XDTS time sheet/);
});
