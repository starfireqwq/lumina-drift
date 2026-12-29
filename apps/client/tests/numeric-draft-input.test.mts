import assert from 'node:assert/strict';
import test from 'node:test';
import { commitNumericDraft } from '../src/components/NumericDraftInput.tsx';

const dimensions = { min: 64, max: 8192, integer: true, step: 8 };

test('clearing or entering invalid text restores the last committed value', () => {
  for (const draft of ['', '   ', '-', '.', 'abc', '12px', '1.2.3', 'Infinity', '9'.repeat(400)]) {
    assert.equal(commitNumericDraft(draft, 1920, dimensions), 1920);
  }
});

test('commit clamps dimensions and rounds integers without snapping to arrow increments', () => {
  for (const draft of ['1', '19', '-200']) {
    assert.equal(commitNumericDraft(draft, 1920, dimensions), 64);
  }
  assert.equal(commitNumericDraft('9999', 1920, dimensions), 8192);
  assert.equal(commitNumericDraft('1080.5', 1920, dimensions), 1081);
  assert.equal(commitNumericDraft('1080.4', 1920, dimensions), 1080);
});

test('decimal fields accept signed and incomplete decimal notation', () => {
  assert.equal(commitNumericDraft('0.5', 3, { min: 0, max: 10, step: 0.5 }), 0.5);
  assert.equal(commitNumericDraft('-12.5', 0, { step: 5 }), -12.5);
  assert.equal(commitNumericDraft('-.25', 0, {}), -0.25);
  assert.equal(commitNumericDraft('12.', 0, {}), 12);
  assert.equal(commitNumericDraft('0', 3, { min: 0 }), 0);
});

test('backspace from 1920 to empty and retype 1080 before committing once', () => {
  let draft = '1920';
  const displayed = [draft];
  while (draft.length) {
    draft = draft.slice(0, -1);
    displayed.push(draft);
  }
  for (const digit of '1080') {
    draft += digit;
    displayed.push(draft);
  }
  assert.deepEqual(displayed, ['1920', '192', '19', '1', '', '1', '10', '108', '1080']);
  assert.equal(commitNumericDraft(draft, 1920, dimensions), 1080);
});
