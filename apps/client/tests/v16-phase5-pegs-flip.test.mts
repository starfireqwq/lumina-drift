import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAffinePoint } from '@atelier/shared';
import {
  AnimationEngine,
  FLIP_SCRUB_SPAN,
  FLIP_SCRUB_STEP_PX,
  animationDisplay,
  drawingStops,
  onionNeighbour,
  scrubStopIndex,
  type AnimLayer,
  type CelEntry,
  type OnionSkinConfig,
} from '../src/engine/AnimationEngine.ts';
import {
  MAX_PEG_OFFSETS,
  cleanLightTable,
  emptyLightTable,
  getPegOffset,
  movePegPivot,
  pegCount,
  pegOffsetToAffine,
  pegPivot,
  pegTransformsFor,
  pegsOf,
  resetAllPegs,
  setPegOffset,
  setPegsEnabled,
} from '../src/engine/lightTable.ts';
import { ShortcutManager } from '../src/engine/ShortcutManager.ts';
import { getHelpTopics } from '../src/components/help/helpContent.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';

const close = (a: number, b: number, eps = 1e-6, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} ≈ ${b}`);
const W = 1000;
const H = 800;

test('Out-of-Pegs math: rotate / scale about the pivot, then offset', () => {
  const rest = pegOffsetToAffine(getPegOffset(emptyLightTable(), 'c1'), W, H);
  assert.equal(rest.isIdentity, true, 'on its pegs = identity');
  const offset = { x: 30, y: -20, rotation: 90, scale: 2, pivotX: 200, pivotY: 300 };
  const m = pegOffsetToAffine(offset, W, H);
  // The pivot only moves by the offset
  const p = applyAffinePoint(m, 200, 300);
  close(p.x, 230);
  close(p.y, 280);
  // A point 10 px right of the pivot turns 90° (down on screen) and doubles its distance
  const q = applyAffinePoint(m, 210, 300);
  close(q.x, 230);
  close(q.y, 300);
  // No pivot of its own: the canvas centre
  assert.deepEqual(pegPivot({ ...offset, pivotX: null, pivotY: null }, W, H), { x: 500, y: 400 });
  const centred = pegOffsetToAffine({ ...offset, pivotX: null, pivotY: null }, W, H);
  const c = applyAffinePoint(centred, 500, 400);
  close(c.x, 530);
  close(c.y, 380);
});

test('Out-of-Pegs pivot: moving the pivot never moves the drawing', () => {
  const offset = { x: 12, y: 40, rotation: 33, scale: 1.4, pivotX: null, pivotY: null };
  const before = pegOffsetToAffine(offset, W, H);
  const moved = movePegPivot(offset, { x: 120, y: 650 }, W, H);
  assert.deepEqual([moved.pivotX, moved.pivotY], [120, 650]);
  const after = pegOffsetToAffine(moved, W, H);
  for (const k of ['a', 'b', 'c', 'd', 'tx', 'ty'] as const) close(after[k], before[k], 1e-6, k);
  // The new pivot shows at pivot + offset (where its handle is drawn)
  const shown = applyAffinePoint(after, 120, 650);
  close(shown.x, 120 + moved.x);
  close(shown.y, 650 + moved.y);
  // A rotation about the new pivot keeps that point still
  const turned = pegOffsetToAffine({ ...moved, rotation: moved.rotation + 40 }, W, H);
  const still = applyAffinePoint(turned, 120, 650);
  close(still.x, shown.x, 1e-6);
  close(still.y, shown.y, 1e-6);
});

test('Out-of-Pegs state: offsets per cel, Toggle Pegs keeps them, reset clears, cleaned on load', () => {
  let s = emptyLightTable();
  assert.equal(pegCount(s), 0);
  s = setPegOffset(s, 'c1', { x: 15, rotation: 10 });
  s = setPegOffset(s, 'c3', { scale: 0.5, pivotX: 10, pivotY: 20 });
  assert.equal(pegCount(s), 2);
  assert.equal(pegTransformsFor(s, W, H).size, 2);
  // Back at rest: dropped
  s = setPegOffset(s, 'c3', { scale: 1 });
  assert.equal(pegCount(s), 1, 'an offset back on its pegs is gone (pivot alone moves nothing)');
  // Toggle Pegs: nothing shown, values kept; on again: same transform
  const m1 = pegTransformsFor(s, W, H).get('c1')!;
  s = setPegsEnabled(s, false);
  assert.equal(pegTransformsFor(s, W, H).size, 0);
  assert.equal(getPegOffset(s, 'c1').x, 15, 'paused, not zeroed');
  s = setPegsEnabled(s, true);
  assert.deepEqual(pegTransformsFor(s, W, H).get('c1'), m1);
  // Clamped and capped
  s = setPegOffset(s, 'c9', { rotation: 270, scale: 99, x: 1e9 });
  assert.deepEqual([getPegOffset(s, 'c9').rotation, getPegOffset(s, 'c9').scale, getPegOffset(s, 'c9').x], [-90, 5, 16384]);
  let many = emptyLightTable();
  for (let i = 0; i < MAX_PEG_OFFSETS + 5; i++) many = setPegOffset(many, `cel${i}`, { x: i + 1 });
  assert.equal(pegCount(many), MAX_PEG_OFFSETS);
  // Saved and loaded (localStorage JSON): kept; junk cleaned; none = no field at all
  const loaded = cleanLightTable(JSON.parse(JSON.stringify(setPegsEnabled(s, false))));
  assert.equal(pegsOf(loaded).enabled, false);
  assert.equal(getPegOffset(loaded, 'c1').x, 15);
  assert.equal('pegs' in cleanLightTable(JSON.parse(JSON.stringify(emptyLightTable()))), false);
  const junk = cleanLightTable({ pegs: { enabled: 'yes', offsets: { a: { x: 'NaN', scale: -3 }, b: 7, '': { x: 5 } } } });
  assert.equal(pegCount(junk), 1);
  assert.equal(getPegOffset(junk, 'a').scale, 0.1);
  assert.equal(getPegOffset(junk, 'a').x, 0);
  // Back on pegs: every offset gone
  s = resetAllPegs(s);
  assert.equal(pegCount(s), 0);
  assert.equal(s.pegs, undefined);
});

const onion: OnionSkinConfig = {
  enabled: true, prevColor: '#ef4444', nextColor: '#10b981', opacity: 0.35, prevFramesCount: 1, nextFramesCount: 1, mode: 'tint',
} as OnionSkinConfig;

const layers = (): AnimLayer[] => [
  { id: 'F', parentId: null, layerType: 'group', sortOrder: 0, isVisible: true, opacity: 1, meta: { animation: { fps: 12 } } },
  { id: 'c1', parentId: 'F', layerType: 'raster', sortOrder: 0, isVisible: true, opacity: 1, meta: { cel: { hold: 1 } } },
  { id: 'c2', parentId: 'F', layerType: 'raster', sortOrder: 1, isVisible: true, opacity: 1, meta: { cel: { hold: 1 } } },
  { id: 'c3', parentId: 'F', layerType: 'raster', sortOrder: 2, isVisible: true, opacity: 1, meta: { cel: { hold: 1 } } },
] as unknown as AnimLayer[];

test('animationDisplay: an offset moves a drawing only while it is onion skin', () => {
  const pegs = pegTransformsFor(setPegOffset(emptyLightTable(), 'c1', { x: 40, y: 10 }), W, H);
  const at = (time: number, withOnion = true) => {
    const out = animationDisplay(layers(), { time, activeFolderId: 'F', onion: withOnion ? onion : null, pegs }, W, H);
    return new Map(out.map((l) => [l.id, l]));
  };
  const f1 = at(1);
  assert.equal(f1.get('c1')!.isVisible, true, 'previous drawing shown as onion skin');
  assert.ok(f1.get('c1')!.opacity < 1);
  const m = f1.get('c1')!.renderTransform!;
  assert.ok(m && !m.isIdentity, 'moved off its pegs');
  close(m.tx, 40);
  close(m.ty, 10);
  assert.equal(f1.get('c2')!.renderTransform, undefined, 'the drawing being made stays put');
  assert.equal(f1.get('c3')!.renderTransform, undefined, 'no offset of its own');
  // On its own frame it is on its pegs
  assert.equal(at(0).get('c1')!.renderTransform, undefined);
  // Playback / export (no onion skin): never moved, not even shown
  const play = at(1, false);
  assert.equal(play.get('c1')!.isVisible, false);
  assert.equal(play.get('c1')!.renderTransform, undefined);
});

const entry = (id: string, hold = 1, ref?: string): CelEntry => ({ id, label: id, hold, ref, ownerId: null, isGroup: false, ...(ref === '' ? { blank: true } : {}) });

test('fast flip stops: drawings only (holds, blanks and repeats in a row skipped), ±3 around the frame', () => {
  // frames: A A A | blank | B | B(ref) | C C | D | E | F | G
  const entries = [entry('A', 3), entry('x', 1, ''), entry('B'), entry('b2', 1, 'B'), entry('C', 2), entry('D'), entry('E'), entry('F'), entry('G')];
  const fromD = drawingStops(entries, 8);
  assert.deepEqual(fromD.frames, [0, 4, 6, 8, 9, 10, 11], 'A, B, C, D, E, F, G starts (B repeated once)');
  assert.equal(fromD.frames[fromD.origin], 8);
  assert.equal(FLIP_SCRUB_SPAN, 3);
  const fromA = drawingStops(entries, 1);
  assert.deepEqual(fromA.frames, [0, 4, 6, 8]);
  assert.equal(fromA.origin, 0);
  // On a blank frame: the drawing before it
  assert.equal(drawingStops(entries, 3).frames[drawingStops(entries, 3).origin], 0);
  // Past the end: the last drawing
  const end = drawingStops(entries, 40);
  assert.equal(end.frames[end.origin], 11, 'G starts on frame 11');
  assert.deepEqual(drawingStops([entry('x', 2, '')], 0), { frames: [], origin: -1 });
  // Pointer travel: one drawing per step, clamped at both ends
  assert.equal(scrubStopIndex(3, 0, 7), 3);
  assert.equal(scrubStopIndex(3, FLIP_SCRUB_STEP_PX - 1, 7), 3);
  assert.equal(scrubStopIndex(3, FLIP_SCRUB_STEP_PX * 2, 7), 5);
  assert.equal(scrubStopIndex(3, -FLIP_SCRUB_STEP_PX * 9, 7), 0);
  assert.equal(scrubStopIndex(3, FLIP_SCRUB_STEP_PX * 9, 7), 6);
  // The first onion skin on each side (the moved drawing of Out-of-Pegs)
  assert.equal(onionNeighbour(entries, 8, -1), 'C');
  assert.equal(onionNeighbour(entries, 8, 1), 'E');
  assert.equal(onionNeighbour(entries, 5, -1), 'A', 'B and its repeat are the same drawing');
  assert.equal(onionNeighbour(entries, 0, -1), null);
});

test('engine flipTo: stops playback and the flip loop, endFlip returns to the frame flipping began on', () => {
  const engine = new AnimationEngine();
  engine.setLength(20);
  engine.goTo(8);
  engine.startFlipLoop();
  assert.equal(engine.isFlipping(), true);
  engine.flipTo(14);
  assert.equal(engine.getTime(), 14);
  assert.equal(engine.getFlipOrigin(), 8);
  const t = engine.getTime();
  return new Promise<void>((resolve) => setTimeout(() => {
    assert.equal(engine.getTime(), t, 'the loop timer stopped');
    engine.flipTo(2);
    engine.endFlip();
    assert.equal(engine.getTime(), 8);
    assert.equal(engine.isFlipping(), false);
    engine.play();
    engine.flipTo(5);
    assert.equal(engine.getIsPlaying(), false, 'flipping pauses playback');
    engine.endFlip();
    engine.destroy();
    resolve();
  }, 220));
});

test('shortcuts: fast flip (Shift+`) and Toggle Pegs (Shift+O), no id or key collides', () => {
  const all = ShortcutManager.getInstance().getShortcuts();
  const flip = all.find((s) => s.id === 'action_anim_flip_scrub');
  const pegs = all.find((s) => s.id === 'action_anim_toggle_pegs');
  assert.equal(flip?.defaultCombo, 'Shift+Backquote');
  assert.equal(pegs?.defaultCombo, 'Shift+KeyO');
  const ids = new Set<string>();
  const combos = new Map<string, string>();
  for (const s of all) {
    assert.equal(ids.has(s.id), false, `duplicate id ${s.id}`);
    ids.add(s.id);
    if (!s.defaultCombo) continue;
    assert.equal(combos.has(s.defaultCombo), false, `duplicate key ${s.defaultCombo}: ${combos.get(s.defaultCombo)} / ${s.id}`);
    combos.set(s.defaultCombo, s.id);
  }
  const ev = (code: string, shiftKey: boolean) => ({ code, shiftKey, ctrlKey: false, altKey: false, metaKey: false } as KeyboardEvent);
  assert.equal(ShortcutManager.eventToCombo(ev('Backquote', true)), 'Shift+Backquote');
  // The onion toggle (O) and the flip loop (`) are not fired by the shifted keys
  const mgr = ShortcutManager.getInstance();
  assert.equal(mgr.matchesEvent('KeyO', ev('KeyO', true)), false);
  assert.equal(mgr.matchesEvent('Backquote', ev('Backquote', true)), false);
});

test('four languages: Out-of-Pegs and fast flip strings, help topics with their keys', () => {
  for (const t of [zhTW, zhCN, enUS, jaJP]) {
    const p = t.animPro.pegs;
    for (const s of [p.title, p.edit, p.editTooltip, p.target, p.prev, p.next, p.apply, p.applyTooltip, p.resetAll, p.none, p.noNeighbour, p.on, p.off, p.pivot, p.handles]) {
      assert.ok(s.trim());
    }
    assert.ok(p.count.includes('{count}'));
    assert.ok(t.animPro.flipScrub.tooltip.trim() && t.animPro.flipScrub.none.trim());
    const topics = getHelpTopics(t);
    const pegsTopic = topics.find((x) => x.id === 'anim-out-of-pegs');
    const flipTopic = topics.find((x) => x.id === 'anim-fast-flip');
    assert.ok(pegsTopic && flipTopic);
    assert.equal(pegsTopic!.keys?.[0].action, 'action_anim_toggle_pegs');
    assert.equal(flipTopic!.keys?.[0].action, 'action_anim_flip_scrub');
    assert.ok(flipTopic!.summary.includes('Shift+`'));
  }
});
