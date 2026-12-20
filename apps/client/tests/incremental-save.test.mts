import test from 'node:test';
import assert from 'node:assert/strict';
import { nextIncrementalName, splitProjectFileName } from '../electron/incrementalSave.ts';

test('save incremental: the next number keeps padding and grows past its digits', () => {
  assert.equal(nextIncrementalName('畫作_001.lumina'), '畫作_002.lumina');
  assert.equal(nextIncrementalName('畫作_009.lumina'), '畫作_010.lumina');
  assert.equal(nextIncrementalName('畫作_099.lumina'), '畫作_100.lumina');
  assert.equal(nextIncrementalName('畫作_999.lumina'), '畫作_1000.lumina');
  assert.equal(nextIncrementalName('scene-v9.psd'), 'scene-v10.psd');
  assert.equal(nextIncrementalName('kiki 07.ora'), 'kiki 08.ora');
});

test('save incremental: a name without a trailing number starts the series at _001', () => {
  assert.equal(nextIncrementalName('畫作.lumina'), '畫作_001.lumina');
  assert.equal(nextIncrementalName('2024 sketch.lumina'), '2024 sketch_001.lumina');
  assert.equal(nextIncrementalName('my.file.name.lumina'), 'my.file.name_001.lumina');
  assert.equal(nextIncrementalName('.lumina'), '.lumina_001');
});

test('save incremental: splitting keeps the last extension only', () => {
  assert.deepEqual(splitProjectFileName('a.b.lumina'), { stem: 'a.b', ext: '.lumina' });
  assert.deepEqual(splitProjectFileName('noext'), { stem: 'noext', ext: '' });
});
