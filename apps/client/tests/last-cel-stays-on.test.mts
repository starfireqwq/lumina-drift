import assert from 'node:assert/strict';
import test from 'node:test';
import {
  animationDisplay, buildXSheetRows, celEntriesOf, celHeldByHand, celInsertAt, celLayerOf, entryIndexAt, exportSegments, onionNeighbour,
  placeEntries, planRepeatCels, planTrimTrackClip, shownEntries, trackClipsOf, trackLength,
} from '../src/engine/AnimationEngine';
import { trackDrawings } from '../src/engine/compositeExport/plan';
import { exportTracksToXdts } from '../src/engine/xdtsCodec';

const layer = (id: string, sortOrder: number, extra: object = {}) =>
  ({ id, name: id, parentId: null, layerType: 'raster', sortOrder, isVisible: true, opacity: 1, blendMode: 'normal', ownerId: 'u1', ...extra }) as never;
const track = (holdLast: boolean, cels: Array<[string, object?]>, folder = 'f', length?: number) => [
  layer(folder, 100, { layerType: 'group', meta: { animation: { fps: 24, ...(holdLast ? { holdLast: true } : {}), ...(length ? { length } : {}) } } }),
  ...cels.map(([id, cel], i) => layer(id, i, { parentId: folder, ...(cel ? { meta: { cel } } : {}) })),
] as never[];
const shownAt = (layers: never[], t: number, folder = 'f') => {
  const entries = celEntriesOf(layers, folder);
  return celLayerOf(entries[entryIndexAt(entries, t)]);
};

test('a track without the mark (older files, imports) ends where its last hold ends', () => {
  const layers = track(false, [['a', { hold: 2 }], ['b']]);
  assert.deepEqual([0, 1, 2, 3, 20].map((t) => shownAt(layers, t)), ['a', 'a', 'b', null, null]);
  assert.equal(celEntriesOf(layers, 'f').some((e) => 'open' in e), false);
  assert.deepEqual(exportSegments(layers, 0, 5, null, 10, 10), [{ time: 0, hold: 2 }, { time: 2, hold: 1 }, { time: 3, hold: 3 }]);
});

test('the last cel stays on: playback, export, onion skin, sheet and exchange files agree', () => {
  const layers = track(true, [['a', { hold: 2 }], ['b']]);
  const entries = celEntriesOf(layers, 'f');
  assert.deepEqual([0, 1, 2, 3, 20].map((t) => shownAt(layers, t)), ['a', 'a', 'b', 'b', 'b']);
  assert.equal(trackLength(entries), 3, 'it does not make an automatic timeline longer');
  assert.deepEqual(exportSegments(layers, 0, 9, null, 10, 10), [{ time: 0, hold: 2 }, { time: 2, hold: 8 }]);
  const visible = animationDisplay(layers, { time: 8, activeFolderId: null, onion: null }).filter((l) => (l as { parentId?: string }).parentId && l.isVisible).map((l) => l.id);
  assert.deepEqual(visible, ['b']);
  assert.equal(onionNeighbour(entries, 8, -1), 'a');
  assert.deepEqual(trackDrawings(layers, 'f', 6).perFrame, [1, 1, 2, 2, 2, 2]);
  const tracks = [{ folderId: 'f', name: 'f', ownerId: null, shared: false, entries }] as never;
  assert.deepEqual(buildXSheetRows(tracks, 5, 24).map((r) => r.cells[0].kind), ['start', 'hold', 'start', 'hold', 'hold']);
  const same = [{ folderId: 'f', name: 'f', ownerId: null, shared: false, entries: shownEntries(entries, 8) }] as never;
  assert.deepEqual(exportTracksToXdts(tracks, 8, { fps: 24 } as never), exportTracksToXdts(same, 8, { fps: 24 } as never));
  const spelled = track(false, [['a', { hold: 2 }], ['b', { hold: 6 }]]);
  assert.deepEqual(exportTracksToXdts(tracks, 8, { fps: 24 } as never),
    exportTracksToXdts([{ folderId: 'f', name: 'f', ownerId: null, shared: false, entries: celEntriesOf(spelled, 'f') }] as never, 8, { fps: 24 } as never));
});

test('a blank frame at the end keeps the track empty to the end', () => {
  const layers = track(true, [['a', { hold: 2 }], ['x', { ref: '' }]]);
  assert.deepEqual([1, 2, 30].map((t) => shownAt(layers, t)), ['a', null, null]);
});

test('shown on the timeline up to its end, once however often it is asked', () => {
  const entries = celEntriesOf(track(true, [['a', { hold: 2 }], ['b', { gapBefore: 1 }]]), 'f');
  const shown = shownEntries(entries, 24);
  assert.equal(shown[1].hold, 21);
  assert.equal(shown[1].ownHold, 1);
  assert.deepEqual(shownEntries(shown, 24), shown);
  assert.equal(shownEntries(shown, 10)[1].hold, 7);
  assert.equal(trackClipsOf(shown).at(-1)!.endFrame, 24);
});

test('ended by hand before the timeline does, and back to the end', () => {
  const make = (cel: object) => track(true, [['a', { hold: 2 }], ['b', cel]], 'f', 24);
  let layers = make({ hold: 1, mark: 'key' });
  const at = { setLength: 24, folderIds: ['f'] };
  const ended = celHeldByHand(layers, layers[2], 5, at);
  assert.deepEqual(ended, { hold: 5, mark: 'key', end: 5 });
  layers = make(ended);
  assert.deepEqual([6, 7].map((t) => shownAt(layers, t)), ['b', null]);
  assert.deepEqual(celHeldByHand(layers, layers[2], 22, at), { hold: 22, mark: 'key' });
  // Anything else that changes the hold takes the end back
  layers = make({ ...ended, hold: 6 });
  assert.equal(shownAt(layers, 20), 'b');
  // Not the last cel, or a track without the mark: a hold is only a hold
  assert.deepEqual(celHeldByHand(layers, layers[1], 5, at), { hold: 5 });
  const old = track(false, [['a']]);
  assert.deepEqual(celHeldByHand(old, old[1], 5, at), { hold: 5 });
});

test('automatic length: the end counts against the other tracks', () => {
  const layers = [...track(true, [['a']]), ...track(true, [['p', { hold: 12 }]], 'g')] as never[];
  const at = { setLength: 0, folderIds: ['f', 'g'] };
  assert.deepEqual(celHeldByHand(layers, layers[1], 4, at), { hold: 4, end: 4 });
  assert.deepEqual(celHeldByHand(layers, layers[1], 12, at), { hold: 12 });
  // The only thing that long: it sets the length itself
  assert.deepEqual(celHeldByHand(layers, layers[3], 5, at), { hold: 5 });
});

test('trimming the end works from where the cel is shown to end', () => {
  const shown = shownEntries(celEntriesOf(track(true, [['a', { hold: 2 }], ['b']]), 'f'), 24);
  assert.deepEqual(planTrimTrackClip(shown, 0, 'end', -10)?.entryUpdates, [{ entryId: 'b', hold: 12 }]);
});

test('a cel added on a last cel that stays on never runs out of room', () => {
  const entries = celEntriesOf(track(true, [['a', { hold: 2 }], ['b']]), 'f');
  assert.deepEqual(celInsertAt(entries, 2), { index: 1, keep: 1, hold: 1, start: 3 });
  assert.deepEqual(celInsertAt(entries, 9), { index: 1, keep: 7, hold: 1, start: 9 });
  assert.equal(celInsertAt(celEntriesOf(track(false, [['a']]), 'f'), 0), null);
});

test('repeating uses the holds in the file, not the stretch to the end', () => {
  const shown = shownEntries(celEntriesOf(track(true, [['a', { hold: 2 }], ['b']]), 'f'), 24);
  assert.deepEqual(planRepeatCels(shown, ['a', 'b'], { mode: 'count', count: 2 }).items.map((i) => i.hold), [2, 1]);
});

test('empty frames left by moving a clip stay empty when cels are placed', () => {
  const entries = [{ id: 'a', hold: 2 }, { id: 'b', hold: 2, gapBefore: 3 }];
  // Past the end: the last cel holds on, the gap is untouched
  assert.deepEqual(placeEntries(entries, new Map([['c', 10]]), [{ id: 'c', hold: 1 }]), [
    { id: 'a', start: 0, hold: 2 }, { id: 'b', start: 5, hold: 5, gapBefore: 3 }, { id: 'c', start: 10, hold: 1 },
  ]);
  // Into the gap: it takes one frame of it
  assert.deepEqual(placeEntries(entries, new Map([['c', 2]]), [{ id: 'c', hold: 1 }]), [
    { id: 'a', start: 0, hold: 2 }, { id: 'c', start: 2, hold: 1 }, { id: 'b', start: 5, hold: 2, gapBefore: 2 },
  ]);
  // The cel after the gap moved: the gap grows or shrinks with it
  assert.deepEqual(placeEntries(entries, new Map([['b', 7]])).map((p) => [p.id, p.start, p.hold, p.gapBefore]), [['a', 0, 2, undefined], ['b', 7, 2, 5]]);
  assert.deepEqual(placeEntries(entries, new Map([['b', 1]])).map((p) => [p.id, p.start, p.hold, p.gapBefore]), [['a', 0, 1, undefined], ['b', 1, 2, 0]]);
  // A track that starts late keeps doing so
  assert.deepEqual(placeEntries([{ id: 'a', hold: 1, gapBefore: 4 }], new Map([['c', 8]]), [{ id: 'c', hold: 1 }]), [
    { id: 'a', start: 4, hold: 4, gapBefore: 4 }, { id: 'c', start: 8, hold: 1 },
  ]);
});
