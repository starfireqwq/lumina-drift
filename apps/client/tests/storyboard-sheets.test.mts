import assert from 'node:assert/strict';
import test from 'node:test';
import { buildStoryboardCsv, buildStoryboardPrintableHtml, computeStoryboardTiming, createStoryboardCut, filterStoryboardCuts, normalizeStoryboardDocument, type LayerModel, type StoryboardDocument } from '@atelier/shared';
import { buildImagePdf } from '../src/engine/imagePdf';
import { planStoryboardSheets, STORYBOARD_SHEET_ROWS } from '../src/engine/storyboardPdf';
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
