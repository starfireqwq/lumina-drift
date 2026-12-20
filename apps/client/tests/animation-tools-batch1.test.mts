import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AnimationEngine, adjacentDrawingFrame, evenOnionFades, markPlaybackRange, onionFadeAt, sameOnionConfig,
} from '../src/engine/AnimationEngine.ts';
import { placeOnPath, textPathMapper, textPathPolyline } from '../src/engine/textPath.ts';
import { ShortcutManager, ANIMATION_SHORTCUT_PRESET } from '../src/engine/ShortcutManager.ts';
import { normalizeTextMeta } from '@atelier/shared';

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

test('onion: per-drawing strengths, falling back to the even fade', () => {
  near(onionFadeAt(undefined, 1, 5), 1);
  near(onionFadeAt(undefined, 3, 5), 0.6);
  near(onionFadeAt([0.5, 0.2], 2, 5), 0.2);
  near(onionFadeAt([0.5, 0.2], 3, 5), 0.6, 1e-9); // past the saved values: the even fade
  near(onionFadeAt([2, -1], 1, 2), 1);
  near(onionFadeAt([2, -1], 2, 2), 0);
  assert.deepEqual(evenOnionFades(4), [1, 0.75, 0.5, 0.25]);
  assert.equal(evenOnionFades(40).length, 10);
});

test('onion: settings keep cleaned per-drawing strengths, and compare by value', () => {
  const engine = new AnimationEngine();
  engine.setOnionSkinConfig({ prevFades: [1, 0.5, 9, Number.NaN, ...Array(12).fill(0.3)] as number[], nextFades: [] });
  const c = engine.getOnionSkinConfig();
  assert.deepEqual(c.prevFades?.slice(0, 4), [1, 0.5, 1, 1]);
  assert.equal(c.prevFades?.length, 10);
  assert.equal(c.nextFades, undefined, 'an empty list means the even fade');
  assert.ok(sameOnionConfig(c, { ...c, prevFades: [...c.prevFades!] }));
  assert.ok(!sameOnionConfig(c, { ...c, prevFades: [0.9] }));
  engine.setOnionSkinConfig({ prevFades: undefined });
  assert.equal(engine.getOnionSkinConfig().prevFades, undefined);
  engine.destroy();
});

test('drawing steps: next / previous drawing start, held drawings and key drawings only', () => {
  // drawings at frames 0 (hold 3), 3 (hold 2, key), 7 after a gap of 2 (hold 4), 11 (key)
  const entries = [
    { hold: 3 },
    { hold: 2, mark: 'key' as const },
    { hold: 4, gapBefore: 2 },
    { hold: 1, mark: 'key' as const },
  ];
  assert.equal(adjacentDrawingFrame(entries, 0, 1), 3);
  assert.equal(adjacentDrawingFrame(entries, 4, 1), 7);
  assert.equal(adjacentDrawingFrame(entries, 11, 1), null);
  assert.equal(adjacentDrawingFrame(entries, 8, -1), 7, 'inside a held drawing: back to its first frame');
  assert.equal(adjacentDrawingFrame(entries, 7, -1), 3);
  assert.equal(adjacentDrawingFrame(entries, 0, -1), null);
  assert.equal(adjacentDrawingFrame(entries, 0, 1, true), 3);
  assert.equal(adjacentDrawingFrame(entries, 3, 1, true), 11);
  assert.equal(adjacentDrawingFrame(entries, 10, -1, true), 3);
});

test('playback panel: in / out points never cross', () => {
  assert.deepEqual(markPlaybackRange(null, 5, 'in', 20), { start: 5, end: 19 });
  assert.deepEqual(markPlaybackRange(null, 5, 'out', 20), { start: 0, end: 5 });
  assert.deepEqual(markPlaybackRange({ start: 2, end: 8 }, 12, 'in', 20), { start: 12, end: 12 });
  assert.deepEqual(markPlaybackRange({ start: 10, end: 15 }, 4, 'out', 20), { start: 4, end: 4 });
  assert.deepEqual(markPlaybackRange(null, 99, 'out', 20), { start: 0, end: 19 });
});

test('text path: ellipse and polygon loops start at the top and close', () => {
  const ellipse = textPathPolyline({ kind: 'ellipse', bend: 50, offset: 0, shift: 0, radius: 200, aspect: 0.5 }, 300, 20);
  assert.equal(ellipse.closed, true);
  const xs = ellipse.points.map((p) => p.x);
  const ys = ellipse.points.map((p) => p.y);
  near(Math.max(...xs) - Math.min(...xs), 400, 0.5);
  near(Math.max(...ys) - Math.min(...ys), 200, 0.5);
  near(ellipse.points[0].x, 150, 1e-6); // over the text's middle
  near(ellipse.points[0].y, 20 * 0.85, 1e-6); // on the first line's baseline

  const square = textPathPolyline({ kind: 'polygon', bend: 50, offset: 0, shift: 0, sides: 4, radius: 100 }, 300, 20);
  assert.equal(square.points.length, 6, 'start, 4 corners, back to the start');
  near(square.total, 4 * 100 * Math.SQRT2, 1e-6);
  near(square.points[1].y, square.points[0].y, 1e-6); // a flat side at the top

  // Past the end of a closed path the text carries on from the start
  const a = placeOnPath(square, 10);
  const b = placeOnPath(square, 10 + square.total);
  near(a.x, b.x);
  near(a.y, b.y);

  // Auto size: the outline is the text's width plus one em
  const auto = textPathPolyline({ kind: 'polygon', bend: 50, offset: 0, shift: 0, sides: 6 }, 300, 20);
  near(auto.total, 320, 1e-6);
});

test('text path: inside text starts at the bottom and runs anticlockwise; text is centred on the start', () => {
  const inside = textPathPolyline({ kind: 'circle', bend: -50, offset: 0, shift: 0, radius: 100 }, 200, 20);
  const p0 = inside.points[0];
  const p1 = inside.points[1];
  assert.ok(p1.x > p0.x, 'moves right along the bottom');
  assert.ok(inside.points.every((p) => p.y <= p0.y + 1e-9), 'the start is the lowest point');
  const mapper = textPathMapper({ path: { kind: 'circle', bend: 50, offset: 0, shift: 0, radius: 100 }, fontSize: 20 }, { width: 200, lines: [{ y: 0 }] });
  const middle = mapper.placeAt(100);
  near(middle.x, 100, 1e-6);
  near(middle.angle, 0, 0.03); // the first chord of the sampled circle
});

test('text meta: closed-shape fields are kept and clamped', () => {
  const meta = normalizeTextMeta({ content: 'a', path: { kind: 'polygon', bend: 10, offset: 0, shift: 0, radius: -5, aspect: 99, sides: 40 } });
  assert.equal(meta?.path?.kind, 'polygon');
  assert.equal(meta?.path?.radius, undefined);
  assert.equal(meta?.path?.aspect, 5);
  assert.equal(meta?.path?.sides, 12);
  const e = normalizeTextMeta({ content: 'a', path: { kind: 'ellipse', bend: 10, offset: 0, shift: 0, radius: 120 } });
  assert.equal(e?.path?.kind, 'ellipse');
  assert.equal(e?.path?.radius, 120);
});

test('animation key preset: sets the keys and unbinds whatever used them', () => {
  const mgr = ShortcutManager.getInstance();
  mgr.resetToDefaults();
  const before = new Map(mgr.getShortcuts().map((s) => [s.id, s.currentCombo]));
  const unbound = mgr.applyPreset(ANIMATION_SHORTCUT_PRESET);
  const after = new Map(mgr.getShortcuts().map((s) => [s.id, s.currentCombo]));
  for (const [id, combo] of Object.entries(ANIMATION_SHORTCUT_PRESET)) assert.equal(after.get(id), combo, id);
  assert.ok(unbound.includes('tool_smart_fill'), 'F was smart fill');
  assert.ok(unbound.includes('tool_smudge'), 'R was smudge');
  for (const id of unbound) assert.equal(after.get(id), '');
  // No key does two things
  const used = [...after.values()].filter(Boolean).map((c) => c!.toLowerCase());
  const presetKeys = Object.values(ANIMATION_SHORTCUT_PRESET).map((c) => c.toLowerCase());
  for (const k of presetKeys) assert.equal(used.filter((c) => c === k).length, 1, k);
  // Untouched shortcuts keep their keys
  assert.equal(after.get('action_anim_onion'), before.get('action_anim_onion'));
  mgr.resetToDefaults();
});
