import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBrushUsage, recentBrushes, sortBrushes, withBrushUse } from '../src/services/brushUsage.ts';

const brushes = [
  { id: 'a', name: 'Ink 10', createdAt: 3 },
  { id: 'b', name: 'ink 2', createdAt: 1 },
  { id: 'c', name: 'Airbrush', createdAt: 2 },
  { id: 'd', name: 'Pencil' },
];
const nameOf = (b: { name: string }) => b.name;

test('usage counts and recency drive the sort orders', () => {
  let usage = parseBrushUsage(null);
  usage = withBrushUse(usage, 'b', 100);
  usage = withBrushUse(usage, 'c', 200);
  usage = withBrushUse(usage, 'b', 300);
  assert.deepEqual(usage.b, { count: 2, last: 300 });
  const ids = (mode: Parameters<typeof sortBrushes>[1]) => sortBrushes(brushes, mode, usage, nameOf).map((b) => b.id);
  assert.deepEqual(ids('manual'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(ids('name'), ['c', 'b', 'a', 'd']); // numeric-aware, case-insensitive
  assert.deepEqual(ids('recent'), ['b', 'c', 'a', 'd']);
  assert.deepEqual(ids('usage'), ['b', 'c', 'a', 'd']);
  assert.deepEqual(ids('newest'), ['a', 'c', 'b', 'd']);
  assert.deepEqual(recentBrushes(brushes, usage).map((b) => b.id), ['b', 'c']);
  assert.deepEqual(recentBrushes(brushes, usage, 1).map((b) => b.id), ['b']);
});

test('stored usage is validated and capped', () => {
  const parsed = parseBrushUsage({ ok: { count: 2.7, last: 5 }, bad: { count: 'x', last: 1 }, nope: null, inf: { count: Infinity, last: 1 } });
  assert.deepEqual(Object.keys(parsed), ['ok']);
  assert.equal(parsed.ok.count, 2);
  assert.equal(Object.keys(parseBrushUsage([1, 2])).length, 0);
  let usage = parseBrushUsage(null);
  for (let i = 0; i < 230; i++) usage = withBrushUse(usage, `id${i}`, i);
  assert.equal(Object.keys(usage).length, 200);
  assert.ok(usage.id229 && !usage.id0);
});
