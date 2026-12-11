import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_SHORTCUTS } from '../src/engine/ShortcutManager';
import { projectFileChangedElsewhere, projectFileFingerprint } from '../src/utils/projectOpenGuard';

test('C toggles the transparent colour (as in CLIP STUDIO PAINT); Resize Canvas moves to Ctrl+Alt+R', () => {
  const toggle = DEFAULT_SHORTCUTS.find((s) => s.id === 'action_color_toggle_transparent');
  const resize = DEFAULT_SHORTCUTS.find((s) => s.id === 'tool_resize');
  assert.equal(toggle?.defaultCombo, 'KeyC');
  assert.equal(resize?.defaultCombo, 'Control+Alt+KeyR');
  assert.equal(DEFAULT_SHORTCUTS.filter((s) => s.defaultCombo === 'KeyC').length, 1);
  assert.equal(DEFAULT_SHORTCUTS.filter((s) => s.defaultCombo === 'Control+Alt+KeyR').length, 1);
});

test('a project file fingerprint follows its bytes', async () => {
  const a = await projectFileFingerprint(new Uint8Array([1, 2, 3]));
  const same = await projectFileFingerprint(new Uint8Array([1, 2, 3]).buffer);
  const b = await projectFileFingerprint(new Blob([new Uint8Array([1, 2, 4])]));
  assert.ok(a);
  assert.equal(a, same);
  assert.notEqual(a, b);
});

test('only two known, different fingerprints count as a change made elsewhere', () => {
  assert.equal(projectFileChangedElsewhere('sha256:a', 'sha256:b'), true);
  assert.equal(projectFileChangedElsewhere('sha256:a', 'sha256:a'), false);
  assert.equal(projectFileChangedElsewhere(null, 'sha256:b'), false);
  assert.equal(projectFileChangedElsewhere('sha256:a', null), false);
});
