import assert from 'node:assert/strict';
import test from 'node:test';
import { pickGatewaySaveTarget, waitUntil } from '../src/utils/gatewayCloseSave.ts';

test('pickGatewaySaveTarget prefers the dirty current canvas', () => {
  const dirty = new Set(['a', 'b']);
  assert.equal(pickGatewaySaveTarget('b', ['a', 'b', 'c'], (id) => dirty.has(id)), 'b');
});

test('pickGatewaySaveTarget falls back to the first dirty tab', () => {
  const dirty = new Set(['c']);
  assert.equal(pickGatewaySaveTarget('a', ['a', 'b', 'c'], (id) => dirty.has(id)), 'c');
  assert.equal(pickGatewaySaveTarget(null, ['a', 'c'], (id) => dirty.has(id)), 'c');
});

test('pickGatewaySaveTarget returns null when nothing is unsaved', () => {
  assert.equal(pickGatewaySaveTarget('a', ['a', 'b'], () => false), null);
});

test('waitUntil resolves true once the condition holds', async () => {
  let calls = 0;
  const ok = await waitUntil(() => ++calls >= 3, { intervalMs: 5, timeoutMs: 1000 });
  assert.equal(ok, true);
  assert.equal(calls, 3);
});

test('waitUntil gives up after the timeout and survives a throwing check', async () => {
  const ok = await waitUntil(() => { throw new Error('not ready'); }, { intervalMs: 5, timeoutMs: 30 });
  assert.equal(ok, false);
});
