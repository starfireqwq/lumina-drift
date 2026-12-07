import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { tileToRgba } from '@atelier/shared';
import { initializeCanvas, readPsd } from 'ag-psd';
import JSZip from 'jszip';
import {
  BLANK_CEL_NAME, buildXSheetRows, celEntriesOf, type AnimationTrack, type CelEntry,
} from '../src/engine/AnimationEngine.ts';
import {
  buildAnimationInteropBundleZip, buildInteropReadmeText,
  type AnimationInteropBundleOptions, type AnimationInteropCelDescriptor,
} from '../src/engine/animationInteropBundle.ts';
import { crc32 } from '../src/engine/color/iccEmbed.ts';
import { unpackSupportedProject } from '../src/engine/ExternalProjectImporter.ts';
import type { UnpackedLuminaProject } from '../src/engine/LuminaProjectEngine.ts';
import { parseXdts, unpackXdtsArchiveZip } from '../src/engine/xdtsCodec.ts';

initializeCanvas(
  () => { throw new Error('Animation interop tests must not create a canvas'); },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) as ImageData,
);

function cel(id: string, label: string, hold = 1, extra?: Partial<CelEntry>): CelEntry {
  return { id, label, hold, ownerId: null, isGroup: false, ...extra };
}

function track(folderId: string, name: string, entries: CelEntry[], paletteColor?: string): AnimationTrack {
  return { folderId, name, entries, paletteColor, ownerId: null, shared: false };
}

function descriptors(tracks: AnimationTrack[]): AnimationInteropCelDescriptor[] {
  return tracks.flatMap(folder => folder.entries
    .filter(entry => entry.ref === undefined && !entry.blank)
    .map(entry => ({ folderId: folder.folderId, folderName: folder.name, celId: entry.id, celName: entry.label })));
}

function pngPixel(rgba: Uint8ClampedArray): Uint8Array {
  function chunk(type: string, body: Buffer): Buffer {
    const bytes = Buffer.alloc(12 + body.length);
    bytes.writeUInt32BE(body.length);
    bytes.write(type, 4, 'ascii');
    body.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes, 4, 8 + body.length), 8 + body.length);
    return bytes;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header.set([8, 6], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.of(0, ...rgba))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const rgba = Uint8ClampedArray.of(50, 100, 150, 255);
const png = pngPixel(rgba);
const sampleTracks = [
  track('a', 'Ink', [
    cel('a1', '1', 2, { gapBefore: 1, mark: 'key' }),
    cel('blank', BLANK_CEL_NAME, 1, { blank: true, ref: '' }),
    cel('a1-ref', '1', 1, { ref: 'a1' }),
    cel('a2', '2', 2),
  ], '#EF4444'),
  track('b', 'Color', [cel('b1', '1', 2)], '#4ADE80'),
  track('empty', 'Notes', [], '#FACC15'),
];

function bundleOptions(assetMode: AnimationInteropBundleOptions['assetMode']): AnimationInteropBundleOptions {
  return {
    tracks: sampleTracks,
    totalFrames: 7,
    fps: 12,
    width: 1,
    height: 1,
    projectName: 'Shot A',
    assetMode,
    cels: descriptors(sampleTracks).map(cel => ({ ...cel, paletteColor: '#38BDF8' })),
    loadCel: () => ({ pngBytes: png, rgba, width: 1, height: 1 }),
  };
}

function compareRows(project: UnpackedLuminaProject): void {
  const rebuilt = project.layers.filter(layer => layer.meta?.animation).map(folder => {
    assert.deepEqual(folder.meta?.animation, { fps: 12, length: 7 });
    return track(folder.id, folder.name, celEntriesOf(project.layers, folder.id));
  });
  const rows = (tracks: AnimationTrack[]) => buildXSheetRows(tracks, 7, 12).map(row => ({
    ...row,
    cells: row.cells.map(({ kind, label, mark, hold, isRef }) => ({ kind, label, mark, hold, isRef })),
  }));
  assert.deepEqual(rows(rebuilt), rows(sampleTracks));
  assert.deepEqual(rebuilt.map(folder => folder.name), ['Ink', 'Color', 'Notes']);
}

test('PSD mode writes a layered bundle and restores folders, palette colors, pixels and exposure rows', async () => {
  const progress: Array<[number, number]> = [];
  const result = await buildAnimationInteropBundleZip({
    ...bundleOptions('layered-psd'),
    onProgress: (done, total) => progress.push([done, total]),
  });
  assert.equal(result.fileName, 'Shot A-anim-interop.zip');
  assert.equal(result.blob?.type, 'application/zip');
  assert.equal(result.fileCount, 3);
  assert.deepEqual(result.pngPaths, []);
  assert.deepEqual(progress, [[1, 3], [2, 3], [3, 3]]);
  const zip = await JSZip.loadAsync(result.uint8);
  assert.deepEqual(Object.keys(zip.files).sort(), ['README-import.txt', 'Shot A-cels.psd', 'Shot A.xdts']);
  assert.equal(await zip.file(result.xdtsFileName)?.async('string'), result.xdtsText);

  const fromZip = await unpackXdtsArchiveZip(result.uint8, result.fileName);
  const automatic = await unpackSupportedProject(result.uint8, 'generic.bin');
  assert.equal(automatic.format, 'xdts-zip');
  for (const project of [fromZip.project, automatic.project]) {
    assert.equal(project.meta.canvas.title, 'Shot A');
    assert.deepEqual(project.xdtsImportSummary?.missingCels, []);
    compareRows(project);
    const ink = project.layers.find(layer => layer.name === 'Ink');
    assert.equal(ink?.meta?.paletteColor, '#EF4444');
    assert.deepEqual(project.layers.filter(layer => layer.name === 'Notes').map(layer => layer.meta?.paletteColor), ['#FACC15']);
    const first = project.layers.find(layer => layer.parentId === ink?.id && layer.name === '1' && layer.layerType === 'raster');
    assert.equal(first?.meta?.paletteColor, '#38BDF8');
    assert.ok(first);
    const provider = project.layerTileProviders?.[first.id];
    assert.ok(provider);
    const [tile] = await provider();
    assert.deepEqual([...tileToRgba(tile).subarray(0, 4)], [...rgba]);
  }
});

test('PNG mode restores a timeline and its original PNG cel bytes', async () => {
  const result = await buildAnimationInteropBundleZip(bundleOptions('png-cels'));
  const zip = await JSZip.loadAsync(result.uint8);
  assert.equal(result.fileCount, 5);
  assert.deepEqual(result.pngPaths, ['cels/Ink/1.png', 'cels/Ink/2.png', 'cels/Color/1.png']);
  assert.ok(zip.file('Shot A.xdts'));
  assert.ok(zip.file('README-import.txt'));
  assert.equal(zip.file(/\.psd$/i).length, 0);
  assert.deepEqual(Array.from((await zip.file('cels/Ink/1.png')?.async('uint8array')) ?? []), [...png]);
  const { project, summary } = await unpackXdtsArchiveZip(result.uint8, result.fileName);
  assert.equal(summary.matchedCels, 3);
  assert.deepEqual(summary.missingCels, []);
  assert.equal(project.meta.canvas.width, 1);
  assert.equal(project.meta.canvas.height, 1);
  compareRows(project);
  const ink = project.layers.find(layer => layer.name === 'Ink');
  const first = project.layers.find(layer => layer.parentId === ink?.id && layer.name === '1' && layer.layerType === 'raster');
  assert.ok(first);
  assert.equal(project.layerPngDataUrls[first.id], `data:image/png;base64,${Buffer.from(png).toString('base64')}`);
});

test('both mode shares safe, unique track and cel names across PSD, PNG and XDTS', async () => {
  const tracks = [
    track('a', 'Ink/Line', [
      cel('a1', '  c:el  '),
      cel('a2', 'c/el'),
      cel('repeat', 'old label', 1, { ref: 'a1' }),
    ]),
    track('b', 'ink_line', [cel('b1', 'README'), cel('b2', 'SYMBOL_NULL_CELL')]),
  ];
  const cels = descriptors(tracks);
  const loaded: string[] = [];
  const result = await buildAnimationInteropBundleZip({
    ...bundleOptions('both'),
    projectName: 'README/Shot',
    tracks,
    cels: [...cels, cels[0]],
    loadCel: (cel) => {
      loaded.push(cel.celId);
      return { rgba, pngBytes: png };
    },
  });
  assert.deepEqual(loaded, ['a1', 'a2', 'b1', 'b2']);
  assert.equal(result.fileCount, 7);
  assert.equal(result.xdtsFileName, 'README_Shot.xdts');
  const zip = await JSZip.loadAsync(result.uint8);
  assert.ok(zip.file('README-import.txt'));
  const sheet = await zip.file(result.xdtsFileName)?.async('string');
  const psd = await zip.file('README_Shot-cels.psd')?.async('arraybuffer');
  assert.ok(sheet);
  assert.ok(psd);
  const groups = readPsd(psd, { skipLayerImageData: true, skipCompositeImageData: true }).children;
  const names = [
    { name: 'Ink_Line', cels: ['c_el', 'c_el_2'] },
    { name: 'ink_line_2', cels: ['README', 'SYMBOL_NULL_CELL_2'] },
  ];
  assert.deepEqual(groups?.map(group => ({
    name: group.name, cels: group.children?.map(cel => cel.name),
  })), names);
  assert.deepEqual(result.pngPaths, names.flatMap(group => group.cels.map(name => `cels/${group.name}/${name}.png`)));
  for (const path of result.pngPaths) assert.ok(zip.file(path));
  assert.deepEqual(parseXdts(sheet).tracks.map(track => ({
    name: track.name, cels: track.segments.map(segment => segment.celName),
  })), [
    { name: 'Ink_Line', cels: ['c_el', 'c_el_2', 'c_el'] },
    names[1],
  ]);
  const automatic = await unpackSupportedProject(result.uint8, result.fileName);
  assert.equal(automatic.format, 'xdts-zip');
  assert.deepEqual(automatic.project.xdtsImportSummary?.missingCels, []);
});

test('PNG matching uses the complete cel stem when a cel name itself ends with .png', async () => {
  const tracks = [track('a', 'Ink', [cel('a1', '01.png'), cel('a2', '01')])];
  const otherPng = pngPixel(Uint8ClampedArray.of(1, 2, 3, 255));
  const result = await buildAnimationInteropBundleZip({
    ...bundleOptions('png-cels'),
    tracks,
    cels: descriptors(tracks),
    loadCel: cel => ({ pngBytes: cel.celId === 'a1' ? png : otherPng }),
  });
  const { project, summary } = await unpackXdtsArchiveZip(result.uint8, result.fileName);
  assert.deepEqual(summary.missingCels, []);
  for (const [name, bytes] of [['01.png', png], ['01', otherPng]] as const) {
    const layer = project.layers.find(layer => layer.name === name);
    assert.ok(layer);
    assert.equal(project.layerPngDataUrls[layer.id], `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`);
  }
});

test('README describes the project, exposure sheet, assets and import steps in all four locales', () => {
  for (const [locale, title, canvas] of [
    ['zh-TW', '動畫互通包', '畫布'],
    ['zh-CN', '动画互通包', '画布'],
    ['en-US', 'Animation Interoperability Bundle', 'Canvas'],
    ['ja-JP', 'アニメーション連携パック', 'キャンバス'],
  ] as const) {
    const readme = buildInteropReadmeText({
      ...bundleOptions('both'),
      xdtsFileName: 'Shot A.xdts',
      psdFileName: 'Shot A-cels.psd',
      pngCount: 3,
      locale,
    });
    assert.ok(readme.startsWith(title));
    assert.ok(readme.includes(`${canvas}  1 × 1`));
    for (const content of ['12 FPS', '7 ', 'Shot A.xdts', 'Shot A-cels.psd', 'Ink', 'Color', 'cels/', 'README-import.txt', 'Lumina Drift']) {
      assert.ok(readme.includes(content), `${locale} is missing ${content}`);
    }
    assert.doesNotMatch(readme, /authorized|certified|endorsed|原廠授權|原厂授权|公式認定/i);
  }
});

test('a pre-aborted export does not load cels', async () => {
  const controller = new AbortController();
  controller.abort('cancel');
  await assert.rejects(buildAnimationInteropBundleZip({
    ...bundleOptions('png-cels'),
    signal: controller.signal,
    loadCel: () => assert.fail('aborted export loaded a cel'),
  }), { name: 'AbortError' });
});

test('aborting while a cel is loading stops progress and subsequent loads', async () => {
  const controller = new AbortController();
  const loaded: string[] = [];
  await assert.rejects(buildAnimationInteropBundleZip({
    ...bundleOptions('both'),
    signal: controller.signal,
    loadCel: async cel => {
      loaded.push(cel.celId);
      await Promise.resolve();
      controller.abort();
      return { pngBytes: png, rgba };
    },
    onProgress: () => assert.fail('aborted cel reported progress'),
  }), { name: 'AbortError' });
  assert.deepEqual(loaded, ['a1']);
});
