import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

// File dialogs, format badges and the four languages name formats by their extension, never by another product
const root = join(import.meta.dirname, '..');
const NAMES = /photoshop|adobe|krita|clip ?studio|\bcsp\b|procreate|illustrator|\bgimp\b/i;
// Extensions, MIME types and identifiers are part of a file format
const FORMAT_WORDS = /\.procreate|image\/vnd\.[a-z.]+|application\/x-[a-z]+|\b(format|procreate\w*)\b\s*[:=]/gi;

function shownNames(file: string, line: RegExp): string[] {
  return readFileSync(join(root, file), 'utf8').split(/\r?\n/)
    .filter((text) => line.test(text) && !/^\s*(\/\/|\*|\/\*)/.test(text))
    .map((text) => text.replace(/extensions: \[[^\]]*\]/g, ''))
    .filter((text) => (text.match(/(['"`])(?:(?!\1).)*\1/g) ?? []).some((s) => NAMES.test(s.replace(FORMAT_WORDS, ''))));
}

test('file dialogs and export badges show no other product name', () => {
  assert.deepEqual(shownNames('electron/main.ts', /name:\s*['"`]|title:/), []);
  assert.deepEqual(shownNames('src/components/ExportModal.tsx', /badge:|title:|desc:|label:/), []);
  assert.deepEqual(shownNames('src/services/projectFileHandles.ts', /description:/), []);
});

test('the four languages show no other product name', () => {
  for (const file of readdirSync(join(root, 'src/locales')).filter((name) => /^[a-z]{2}-[A-Z]{2}\.ts$/.test(name))) {
    assert.deepEqual(shownNames(`src/locales/${file}`, /./), [], file);
  }
});
