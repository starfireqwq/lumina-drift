import assert from 'node:assert/strict';
import test from 'node:test';
import { buildStoryboardCsv, buildStoryboardPrintableHtml, computeStoryboardTiming, createStoryboardCut, filterStoryboardCuts, normalizeStoryboardDocument, type LayerModel, type StoryboardDocument } from '@atelier/shared';
import { buildImagePdf } from '../src/engine/imagePdf';
import {
  STORYBOARD_ASPECT_PRESETS, clampStoryboardAspect, formatStoryboardAspectLabel, normalizeStoryboardAspectSpec,
  parseStoryboardAspectInput, resolveStoryboardAspect, storyboardAspectKey,
} from '@atelier/shared';
import { computeStoryboardPdfLayout, planStoryboardSheets, STORYBOARD_SHEET_ROWS } from '../src/engine/storyboardPdf';
import { createInitialCropRect, moveCropRect, resizeCropRectFromCorner } from '../src/engine/storyboardCapture';
import { estimateScopedUndoOpBytes, ScopedUndoManager } from '../src/engine/ScopedUndoManager';
import {
  clearStoryboardAspectHistory, loadStoryboardAspectHistory, recordStoryboardAspectHistory,
  removeStoryboardAspectHistory, STORYBOARD_ASPECT_HISTORY_KEY, type StorageLike,
} from '../src/services/storyboardAspectHistory';
import { layerToPaintIn } from '../src/engine/shotEntry';
import { planStoryboardPictures } from '../src/components/workspace/useStoryboardPictures';

const docOf = (...frames: number[]): StoryboardDocument => ({
  id: 'doc', title: '', fps: 24, updatedAt: 0,
  cuts: frames.map((durationFrames, i) => ({ ...createStoryboardCut({ durationFrames, cutNumber: `C${i + 1}` }, i), id: `cut${i + 1}` })),
});
const layer = (id: string, parentId: string | null, sortOrder: number, extra: Partial<LayerModel> = {}): LayerModel =>
  ({ id, name: id, parentId, sortOrder, layerType: 'raster', isVisible: true, opacity: 1, blendMode: 'normal', ...extra }) as LayerModel;
const track = (id: string, parentId: string | null, length = 0, holdLast = false, sortOrder = 5) =>
  layer(id, parentId, sortOrder, { layerType: 'group', meta: { animation: { fps: 24, holdLast, ...(length ? { length } : {}) } } as LayerModel['meta'] });
const cel = (id: string, parentId: string, sortOrder: number, hold: number, extra: Partial<LayerModel> = {}) =>
  layer(id, parentId, sortOrder, { meta: { cel: { hold } } as LayerModel['meta'], ...extra });
const plan = (doc: StoryboardDocument, layers: LayerModel[], drawn: string[], links: Record<string, string> = {}) =>
  planStoryboardPictures(layers, computeStoryboardTiming(doc.cuts, doc.fps).entries, links, (id) => drawn.includes(id));

test('aspect presets, parsing, bounds, labels and stable keys', () => {
  assert.deepEqual(STORYBOARD_ASPECT_PRESETS.map(p => p.id),
    ['canvas', '16:9', '21:9', '9:16', '4:3', '2.39:1', '2.35:1', '1.85:1', '1.66:1', '1:1', '4:5']);
  const [canvas, wide] = STORYBOARD_ASPECT_PRESETS;
  assert.equal(formatStoryboardAspectLabel(canvas, '畫布'), '畫布');
  assert.equal(storyboardAspectKey(canvas), 'canvas');
  assert.equal(storyboardAspectKey(wide), 'preset:16:9');
  assert.equal(resolveStoryboardAspect(canvas, 400, 500), 0.8);
  assert.equal(resolveStoryboardAspect(wide, 400, 500), 16 / 9);
  assert.equal(resolveStoryboardAspect(undefined, 900, 100), 4.5);
  assert.equal(clampStoryboardAspect(NaN, 1), 1);
  assert.equal(clampStoryboardAspect(0.1), 0.25);
  for (const [input, mode, width, height] of [
    ['16:9', 'ratio', 16, 9], ['7:3', 'ratio', 7, 3], ['7 / 3', 'ratio', 7, 3],
    ['2.39:1', 'ratio', 2.39, 1], ['2.39', 'ratio', 2.39, 1], ['.25', 'ratio', 0.25, 1],
    ['4.5:1', 'ratio', 4.5, 1], ['1920x1080', 'pixels', 1920, 1080],
    ['2048×858', 'pixels', 2048, 858], ['1080*1920', 'pixels', 1080, 1920],
    ['1920 X 1080', 'pixels', 1920, 1080],
  ] as const) assert.deepEqual(parseStoryboardAspectInput(input), { mode, width, height });
  for (const input of ['', '0:1', '1:0', '1:5', '4.51', '-1:2', '16:9abc', '800x100']) {
    assert.equal(parseStoryboardAspectInput(input), null);
  }
  assert.deepEqual(normalizeStoryboardAspectSpec({ mode: 'pixels', width: 33000, height: 16000.6 }),
    { mode: 'pixels', width: 32768, height: 16001 });
  for (const raw of [null, { mode: 'other', width: 1, height: 1 }, { mode: 'ratio', width: Infinity, height: 1 },
    { mode: 'pixels', width: 1, height: 0 }]) assert.equal(normalizeStoryboardAspectSpec(raw), undefined);
  const pixels = parseStoryboardAspectInput('2048×858')!;
  assert.equal(formatStoryboardAspectLabel(pixels), '2048×858 (2.39:1)');
  assert.equal(storyboardAspectKey(pixels), 'pixels:2048x858');
  assert.equal(storyboardAspectKey(parseStoryboardAspectInput('2.390:1')!), 'ratio:2.39:1');
});

test('legacy documents omit new fields and capture settings survive serialization', () => {
  const legacy = normalizeStoryboardDocument(docOf(24))!;
  assert.ok(!('aspectSpec' in legacy) && !('pdfImageFitMode' in legacy) && !('captureAspect' in legacy.cuts[0]));
  const aspectSpec = { ...parseStoryboardAspectInput('7:3')!, label: 'Wide' };
  const doc = { ...legacy, aspectSpec, pdfImageFitMode: 'perCut', cuts: [{ ...legacy.cuts[0], captureAspect: 0.8 }] };
  assert.deepEqual(normalizeStoryboardDocument(JSON.parse(JSON.stringify(doc))), doc);
  assert.ok(!('captureAspect' in createStoryboardCut({ captureAspect: 9 })));
});

test('history persists newest first, deduplicates, trims, removes and handles storage failures', () => {
  const data = new Map<string, string>();
  const storage: StorageLike = {
    getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k),
  };
  const record = (s: string) => recordStoryboardAspectHistory(parseStoryboardAspectInput(s)!, storage);
  record('7:3');
  record('2048x858');
  record('7.0:3');
  recordStoryboardAspectHistory(STORYBOARD_ASPECT_PRESETS[0], storage);
  assert.deepEqual(loadStoryboardAspectHistory(storage).map(storyboardAspectKey), ['ratio:7:3', 'pixels:2048x858']);
  for (let i = 1; i <= 13; i++) record(`${100 + i}x100`);
  const list = loadStoryboardAspectHistory(storage);
  assert.equal(list.length, 12);
  assert.equal(list[11].width, 102);
  assert.equal(removeStoryboardAspectHistory('pixels:113x100', storage)[0].width, 112);
  clearStoryboardAspectHistory(storage);
  assert.ok(!data.has(STORYBOARD_ASPECT_HISTORY_KEY));
  data.set(STORYBOARD_ASPECT_HISTORY_KEY, '{');
  assert.deepEqual(loadStoryboardAspectHistory(storage), []);
  const fail = (): never => { throw new Error('disabled'); };
  const blocked = { getItem: fail, setItem: fail, removeItem: fail };
  assert.equal(recordStoryboardAspectHistory(STORYBOARD_ASPECT_PRESETS[1], blocked).length, 1);
  clearStoryboardAspectHistory(blocked);
});

test('picture occupies the exact first cell and pagination fits above the footer', () => {
  for (const [aspect, rows] of [[16 / 9, 5], [2.39, 6], [1, 5], [9 / 16, 3], [7 / 3, 6],
    [2048 / 858, 6], [0.25, 2], [0.3, 2], [0.8, 4], [4.5, 7]]) {
    const layout = computeStoryboardPdfLayout(aspect);
    assert.deepEqual(layout.columns.map(c => c.key), ['picture', 'cut', 'action', 'dialogue', 'specialTech', 'audio', 'time']);
    assert.equal(layout.pictureColIndex, 0);
    assert.equal(layout.columns[0].x, layout.margin);
    assert.equal(layout.columns[0].width, layout.pictureWidth);
    assert.equal(layout.pictureHeight, layout.rowH);
    assert.equal(layout.rowsPerPage, rows);
    assert.equal(layout.aspect, aspect);
    assert.ok(Math.abs(layout.pictureWidth / layout.pictureHeight - aspect) / aspect < 0.001);
    assert.ok(Math.abs(layout.pictureWidth - layout.rowH * aspect) < 0.5);
    assert.equal(layout.columns.reduce((sum, c) => sum + c.width, 0), layout.pageWidth - 2 * layout.margin);
    assert.ok(layout.columns.every(c => c.width > 0));
    assert.ok(layout.tableBottom <= layout.pageHeight - layout.margin - 44);
    assert.deepEqual(planStoryboardSheets(docOf(...Array(rows + 1).fill(1)), rows).map(p => p.entries.length), [rows, 1]);
  }
});

test('crop fits the canvas or clipped camera and moves without changing size', () => {
  assert.deepEqual(createInitialCropRect(1600, 900, 16 / 9), { x: 0, y: 0, width: 1600, height: 900 });
  const rect = createInitialCropRect(800, 600, 2, { x: -20, y: 100, width: 420, height: 400 });
  assert.deepEqual(rect, { x: 0, y: 200, width: 400, height: 200 });
  assert.deepEqual(moveCropRect(rect, 999, -999, 800, 600), { ...rect, x: 400, y: 0 });
  assert.deepEqual(moveCropRect(rect, -999, 999, 800, 600), { ...rect, x: 0, y: 400 });
});

test('corner drags preserve the opposite anchor, ratio, minimum size and canvas bounds', () => {
  const rect = { x: 200, y: 200, width: 400, height: 200 };
  for (const corner of ['nw', 'ne', 'sw', 'se'] as const) {
    const west = corner.endsWith('w'), north = corner.startsWith('n');
    const ax = west ? 600 : 200, ay = north ? 400 : 200;
    for (const d of [1, 150, 2000]) {
      const r = resizeCropRectFromCorner(rect, corner, ax + (west ? -d : d), ay + (north ? -d : d), 2.39, 800, 600);
      assert.ok(Math.abs(r.width / r.height - 2.39) < 1e-10);
      assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= 800 && r.y + r.height <= 600);
      assert.ok(Math.min(r.width, r.height) >= 32);
      assert.equal(r.x + (west ? r.width : 0), ax);
      assert.equal(r.y + (north ? r.height : 0), ay);
    }
  }
});

test('one storyboard operation accounts for both snapshots and undoes and redoes once', () => {
  const manager = new ScopedUndoManager(10, 1024 * 1024);
  const before = docOf(10), after = docOf(20);
  const base = { opId: 'sb', userId: 'local', opType: 'storyboard', layerId: '', timestamp: 1, beforeTiles: [], afterTiles: [] };
  const op = { ...base, storyboard: { before, after } };
  assert.equal(estimateScopedUndoOpBytes(op) - estimateScopedUndoOpBytes(base),
    (JSON.stringify(before).length + JSON.stringify(after).length) * 2);
  manager.push(op);
  assert.deepEqual(manager.undo()?.storyboard?.before, before);
  assert.equal(manager.undo(), null);
  assert.deepEqual(manager.redo()?.storyboard?.after, after);
});

test('the PDF holds every page and its table points at every object', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0x0a, 0x65, 0x6e, 0x64, 0x6f, 0x62, 0x6a, 0xff, 0xd9]);
  const bytes = buildImagePdf([{ jpeg, width: 20, height: 30 }, { jpeg, width: 20, height: 30 }], { title: '分鏡 (1)' });
  const text = Buffer.from(bytes).toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.match(text, /\/Count 2 /);
  assert.ok(text.includes('/Title <FEFF520693E1'));
  const start = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)![1]);
  assert.equal(text.slice(start, start + 5), 'xref\n');
  const rows = text.slice(start).split('\n').slice(3).filter((row) => / 00000 n $/.test(row));
  assert.equal(rows.length, 3 + 2 * 3);
  rows.forEach((row, i) => assert.ok(text.slice(Number(row.slice(0, 10))).startsWith(`${i + 1} 0 obj\n`), `object ${i + 1}`));
  assert.throws(() => buildImagePdf([]));
});

test('five cuts to a sheet, with the time of the page and up to it', () => {
  const pages = planStoryboardSheets(docOf(24, 24, 24, 24, 24, 36));
  assert.equal(STORYBOARD_SHEET_ROWS, 5);
  assert.deepEqual(pages.map((p) => [p.entries.length, p.frames, p.framesSoFar]), [[5, 120, 120], [1, 36, 156]]);
  assert.deepEqual(planStoryboardSheets(docOf()).map((p) => p.entries.length), [0]);
});

test('a drawing without animation stands for the first cut only', () => {
  const doc = docOf(48, 48);
  const layers = [layer('a', null, 1)];
  assert.deepEqual(plan(doc, layers, ['a']), { cut1: { time: 0, shot: null } });
  assert.deepEqual(plan(doc, layers, []), {});
  assert.deepEqual(plan(doc, [layer('a', null, 1, { isVisible: false })], ['a']), {});
  doc.cuts[0].thumbnailDataUrl = 'data:image/png;base64,AA==';
  assert.deepEqual(plan(doc, layers, ['a']), {}, 'a picture of its own stays');
});

test('without shots the cuts run along the timeline', () => {
  const doc = docOf(10, 10, 10);
  const layers = [track('t', null), cel('c1', 't', 1, 4), cel('c2', 't', 2, 10), cel('c3', 't', 3, 4)];
  // Cut 1 starts on a blank cel, cut 2 (from frame 10) is in the middle of c2; the timeline ends before cut 3
  assert.deepEqual(plan(doc, layers, ['c2']), { cut1: { time: 4, shot: null }, cut2: { time: 10, shot: null } });
  assert.deepEqual(plan(doc, layers, ['c3']), { cut2: { time: 14, shot: null } });
  // A last drawing that stays on does so to the end of the timeline, not beyond it
  const held = [track('t', null, 20, true), cel('c1', 't', 1, 4)];
  assert.deepEqual(plan(doc, held, ['c1']), { cut1: { time: 0, shot: null }, cut2: { time: 10, shot: null } });
  // The background goes on while the timeline does
  assert.deepEqual(Object.keys(plan(doc, [layer('bg', null, 0), ...layers], ['bg'])), ['cut1', 'cut2']);
});

test('a cut with a shot shows the first drawn frame of that shot', () => {
  const doc = docOf(24, 24);
  const shot = (id: string, order: number) => layer(id, null, order, { layerType: 'group', meta: { shot: {} } as LayerModel['meta'] });
  const layers = [
    shot('s1', 9), track('t1', 's1', 24, true), cel('c1', 't1', 1, 6), cel('c2', 't1', 2, 6),
    shot('s2', 8), track('t2', 's2', 24, true), cel('d1', 't2', 1, 6, { layerType: 'group' }), layer('d1-line', 'd1', 1),
  ];
  const links = { cut1: 's1', cut2: 's2' };
  assert.deepEqual(plan(doc, layers, ['c2'], links), { cut1: { time: 6, shot: 's1' } });
  assert.deepEqual(plan(doc, layers, ['c1', 'd1-line'], links), { cut1: { time: 0, shot: 's1' }, cut2: { time: 0, shot: 's2' } });
  assert.deepEqual(plan(doc, layers, ['c1'], { cut2: 's2' }), {}, 'another shot is not used for a cut without one');
});

test('opening a shot picks a layer that can be drawn on, not a folder', () => {
  const shot = layer('s1', null, 9, { layerType: 'group', meta: { shot: {} } as LayerModel['meta'] });
  const tracks = [shot, track('t1', 's1'), cel('c1', 't1', 1, 6), cel('c2', 't1', 2, 6)];
  assert.equal(layerToPaintIn(tracks, 's1'), 'c1');
  assert.equal(layerToPaintIn([shot, track('t1', 's1'), cel('c1', 't1', 1, 6, { layerType: 'group' }), layer('line', 'c1', 2), layer('fill', 'c1', 1)], 's1'), 'line');
  assert.equal(layerToPaintIn([shot, track('empty', 's1'), layer('bg', 's1', 1)], 's1'), 'bg');
  assert.equal(layerToPaintIn([shot, layer('top', 's1', 6), track('t1', 's1'), cel('c1', 't1', 1, 6)], 's1'), 'top');
  assert.equal(layerToPaintIn([shot], 's1'), null);
});

test('special tech and music notes round-trip, filter, export, and preserve legacy cuts', () => {
  const cut = createStoryboardCut({
    cutNumber: 'C01',
    sceneNumber: 'S01',
    actionNotes: 'Push in',
    dialogue: 'Go!',
    sfxNotes: 'Door slam',
    specialTechNotes: 'Multiplane DOF + backlight bloom',
    musicNotes: 'Piano intro fades in',
  });
  assert.equal(cut.specialTechNotes, 'Multiplane DOF + backlight bloom');
  assert.equal(cut.musicNotes, 'Piano intro fades in');

  // Legacy cut missing both optional fields normalizes safely to empty strings
  const legacyDoc = normalizeStoryboardDocument({
    version: 1,
    fps: 24,
    cuts: [{ id: 'old1', cutNumber: 'C001', sceneNumber: 'S01', title: '', durationFrames: 24, actionNotes: '', dialogue: '', sfxNotes: 'Wind', cameraHint: 'FIX', updatedAt: 0 }],
    updatedAt: 0,
  });
  assert.ok(legacyDoc);
  assert.equal(legacyDoc!.cuts[0].specialTechNotes, '');
  assert.equal(legacyDoc!.cuts[0].musicNotes, '');

  // Keyword filter matches specialTechNotes and musicNotes
  assert.equal(filterStoryboardCuts([cut, legacyDoc!.cuts[0]], { query: 'multiplane' }).length, 1);
  assert.equal(filterStoryboardCuts([cut, legacyDoc!.cuts[0]], { query: 'piano' }).length, 1);

  const doc: StoryboardDocument = { version: 1, fps: 24, title: 'Tech & Audio', cuts: [cut], updatedAt: 0 };
  const csv = buildStoryboardCsv(doc);
  assert.ok(csv.includes('Special Tech / VFX'));
  assert.ok(csv.includes('Music (BGM)'));
  assert.ok(csv.includes('Multiplane DOF + backlight bloom'));
  assert.ok(csv.includes('Piano intro fades in'));

  const html = buildStoryboardPrintableHtml(doc, { specialTechCol: '特殊技術', audioCol: '音訊', sfxPrefix: 'SE', musicPrefix: 'BGM' });
  assert.ok(html.includes('特殊技術'));
  assert.ok(html.includes('音訊'));
  assert.ok(html.includes('Multiplane DOF + backlight bloom'));
  assert.ok(html.includes('<strong>SE:</strong> Door slam'));
  assert.ok(html.includes('<strong>BGM:</strong> Piano intro fades in'));
});
