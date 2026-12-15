import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpringToolKey, sameToolSnapshot } from '../src/components/workspace/springToolKey.ts';

const brush = { tool: 'brush' };
const hand = { tool: 'hand' };
const eraser = { tool: 'eraser', subToolId: 'eraser_hard' };

test('a quick tap switches for good', () => {
  const spring = createSpringToolKey({ holdMs: 250 });
  spring.press('KeyH', 0, brush, hand);
  assert.equal(spring.isActive(), true);
  assert.equal(spring.release('KeyH', 120), null);
  assert.equal(spring.isActive(), false);
});

test('holding past the threshold springs back on release', () => {
  const spring = createSpringToolKey({ holdMs: 250 });
  spring.press('KeyH', 0, brush, hand);
  assert.deepEqual(spring.release('KeyH', 400), { back: brush, target: hand });
});

test('using the tool while held springs back even on a short hold', () => {
  const spring = createSpringToolKey({ holdMs: 250 });
  spring.press('KeyE', 0, brush, eraser);
  spring.markUsed();
  assert.deepEqual(spring.release('KeyE', 90), { back: brush, target: eraser });
});

test('releasing another key does not end the hold', () => {
  const spring = createSpringToolKey({ holdMs: 250 });
  spring.press('KeyH', 0, brush, hand);
  assert.equal(spring.release('ShiftLeft', 500), null);
  assert.equal(spring.isActive(), true);
  assert.deepEqual(spring.release('KeyH', 600), { back: brush, target: hand });
});

test('a second tool key while one is held cancels the spring', () => {
  const spring = createSpringToolKey({ holdMs: 250 });
  spring.press('KeyH', 0, brush, hand);
  spring.press('KeyE', 100, hand, eraser);
  assert.equal(spring.isActive(), false);
  assert.equal(spring.release('KeyH', 600), null);
  assert.equal(spring.release('KeyE', 700), null);
});

test('a key repeat of the held key keeps the original start time', () => {
  const spring = createSpringToolKey({ holdMs: 250 });
  spring.press('KeyH', 0, brush, hand);
  spring.press('KeyH', 200, hand, hand);
  assert.deepEqual(spring.release('KeyH', 260), { back: brush, target: hand });
});

test('no spring when the shortcut did not change the tool', () => {
  const spring = createSpringToolKey({ holdMs: 250 });
  spring.press('KeyH', 0, hand, { tool: 'hand' });
  assert.equal(spring.isActive(), false);
});

test('window blur applies the same rule as a release', () => {
  const long = createSpringToolKey({ holdMs: 250 });
  long.press('KeyH', 0, brush, hand);
  assert.deepEqual(long.blur(300), { back: brush, target: hand });
  const short = createSpringToolKey({ holdMs: 250 });
  short.press('KeyH', 0, brush, hand);
  assert.equal(short.blur(50), null);
  assert.equal(short.isActive(), false);
});

test('sameToolSnapshot compares tool and sub tool', () => {
  assert.equal(sameToolSnapshot({ tool: 'bucket', subToolId: 'a' }, { tool: 'bucket', subToolId: 'a' }), true);
  assert.equal(sameToolSnapshot({ tool: 'bucket', subToolId: 'a' }, { tool: 'bucket', subToolId: 'b' }), false);
  assert.equal(sameToolSnapshot({ tool: 'hand' }, { tool: 'hand', subToolId: undefined }), true);
});
