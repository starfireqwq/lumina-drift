import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

// Tailwind makes no style for an opacity outside its scale (bg-neutral-950/98), and the panel ends up see-through
const root = join(import.meta.dirname, '../src');

test('colour classes use opacities and shades that exist', () => {
  const bad: string[] = [];
  for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((name) => /\.tsx?$/.test(name))) {
    const text = readFileSync(join(root, file), 'utf8');
    for (const [name, shade, opacity] of text.matchAll(/\b(?:bg|border|text|from|via|to|ring|fill|stroke|divide)-(?:[a-z]+)(?:-(\d{2,3}))?\/(\d{1,3})\b(?![\w/.])/g)) {
      if (Number(opacity) % 5 || Number(opacity) > 100 || (shade && !/^(50|[1-9]00|950)$/.test(shade))) bad.push(`${file}: ${name}`);
    }
  }
  assert.deepEqual(bad, []);
});
