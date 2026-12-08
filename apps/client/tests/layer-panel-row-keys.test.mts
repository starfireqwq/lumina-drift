import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = readFileSync(fileURLToPath(new URL('../src/components/LayerPanel.tsx', import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

/** Keys of the JSX elements in the block between two markers. */
function keysBetween(start: string, end: string): string[] {
  const from = src.indexOf(start);
  const to = src.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `block ${start} not found`);
  return [...src.slice(from, to).matchAll(/\n\s*key=\{([^\n]+)\}\n/g)].map((m) => m[1].trim());
}

test('layer properties row gives every keyed control its own key', () => {
  // Two siblings sharing key={active?.id} made React keep the old palette button on every layer switch,
  // until a row of color dropdowns pushed the opacity bar off the panel.
  const keys = keysBetween('{/* Row 1: Blend mode', '{/* Row 2:');
  assert.ok(keys.length >= 2, `expected the palette and opacity controls to be keyed, got ${keys.join(', ')}`);
  assert.equal(new Set(keys).size, keys.length, `duplicate sibling keys: ${keys.join(', ')}`);
  assert.ok(keys.some((k) => k.includes('palette-')), 'palette control key is namespaced');
  assert.ok(keys.some((k) => k.includes('opacity-')), 'opacity stepper key is namespaced');
});
